import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const EXT_DIR = path.join(ROOT, "extension");

// Load extension modules in exact browser load order (zero-build UMD compatibility check).
const Shared = require(path.join(EXT_DIR, "shared.js"));
const Lang = require(path.join(EXT_DIR, "core/language-detect.js"));
const Protocol = require(path.join(EXT_DIR, "core/protocol.js"));
const Dom = require(path.join(EXT_DIR, "core/dom-scanner.js"));
const Scheduler = require(path.join(EXT_DIR, "core/scheduler.js"));

const results = [];

async function test(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    results.push({ name, ok: false, err });
    console.error(`  [FAIL] ${name}\n         ${err?.stack || err}`);
  }
}

// Minimal deterministic mock DOM for testing Dom.serializeElement & renderTranslatedFragment in Node.
class MockNode {
  constructor(nodeType) {
    this.nodeType = nodeType;
    this.childNodes = [];
    this.parentNode = null;
    this.parentElement = null;
    this.isConnected = true;
  }
  appendChild(child) {
    if (child.nodeType === 11) {
      for (const c of [...child.childNodes]) this.appendChild(c);
      return child;
    }
    child.parentNode = this;
    child.parentElement = this.nodeType === 1 ? this : null;
    this.childNodes.push(child);
    return child;
  }
  remove() {
    if (!this.parentNode) return;
    const idx = this.parentNode.childNodes.indexOf(this);
    if (idx !== -1) this.parentNode.childNodes.splice(idx, 1);
    this.parentNode = null;
    this.parentElement = null;
  }
  get textContent() {
    if (this.nodeType === 3) return this.nodeValue;
    return this.childNodes.map((c) => c.textContent).join("");
  }
}

class MockText extends MockNode {
  constructor(val) {
    super(3);
    this.nodeValue = String(val);
  }
  cloneNode() {
    return new MockText(this.nodeValue);
  }
}

class MockElement extends MockNode {
  constructor(tagName, attrs = {}) {
    super(1);
    this.tagName = tagName.toUpperCase();
    this._attrs = new Map(Object.entries(attrs));
    this._listeners = new Map();
    this.clickedCount = 0;
  }
  get attributes() {
    return Array.from(this._attrs.entries()).map(([name, value]) => ({ name, value }));
  }
  get className() {
    return this._attrs.get("class") || "";
  }
  get classList() {
    const set = new Set(this.className.split(/\s+/).filter(Boolean));
    return {
      length: set.size,
      contains: (c) => set.has(c)
    };
  }
  get children() {
    return this.childNodes.filter((c) => c.nodeType === 1);
  }
  getAttribute(name) {
    return this._attrs.has(name) ? this._attrs.get(name) : null;
  }
  hasAttribute(name) {
    return this._attrs.has(name);
  }
  setAttribute(name, val) {
    this._attrs.set(name, String(val));
  }
  removeAttribute(name) {
    this._attrs.delete(name);
  }
  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(fn);
  }
  dispatchClick(event = { preventDefault() {}, stopPropagation() {} }) {
    for (const fn of this._listeners.get("click") || []) fn(event);
  }
  click() {
    this.clickedCount += 1;
  }
  cloneNode(deep = false) {
    const copy = new MockElement(this.tagName, Object.fromEntries(this._attrs.entries()));
    if (deep) {
      for (const ch of this.childNodes) copy.appendChild(ch.cloneNode(true));
    }
    return copy;
  }
}

const mockDoc = {
  createDocumentFragment() {
    return new MockNode(11);
  },
  createTextNode(text) {
    return new MockText(text);
  },
  createElement(tag) {
    return new MockElement(tag);
  }
};

console.log("=== LingoPage 自动化测试套件 ===");

await test("Shared: 公网 HTTP 携带 Key 强制阻断，本机/内网允许无 Key", () => {
  assert.throws(
    () => Shared.validateSettings({ endpoint: "http://api.example.com/v1/chat/completions", model: "deepseek-chat" }, "sk-test"),
    /HTTPS/
  );
  assert.doesNotThrow(
    () => Shared.validateSettings({ provider: "ollama", endpoint: "http://localhost:11434/v1/chat/completions", model: "qwen2.5:7b" }, "")
  );
  assert.doesNotThrow(
    () => Shared.validateSettings({ provider: "custom", endpoint: "http://192.168.1.50:8000/v1/chat/completions", model: "local-llm" }, "")
  );
  assert.doesNotThrow(
    () => Shared.validateSettings({ provider: "deepseek", endpoint: "https://api.deepseek.com/chat/completions", model: "deepseek-chat" }, "sk-demo-key")
  );
});

await test("Shared: 缓存配置指纹包含全部影响项且不含 apiKey", () => {
  const base = Shared.sanitizePublicSettings({ model: "deepseek-chat", translationStyle: "general", customPrompt: "LLM=大语言模型" });
  const fp1 = Shared.buildConfigFingerprint(base);
  const fp2 = Shared.buildConfigFingerprint({ ...base, translationStyle: "academic" });
  const fp3 = Shared.buildConfigFingerprint({ ...base, customPrompt: "LLM=语言模型" });
  const fp4 = Shared.buildConfigFingerprint({ ...base, model: "deepseek-flash" });

  assert.notEqual(fp1, fp2);
  assert.notEqual(fp1, fp3);
  assert.notEqual(fp1, fp4);
  assert.ok(!fp1.includes("sk-"));
});

await test("Shared: 域名规范化、屏蔽列表互斥与 Chrome Match Pattern 去端口合规性", () => {
  const clean = Shared.sanitizePublicSettings({
    autoTranslateDomains: ["GitHub.com", "docs.python.org", "bad host!!"],
    blockedDomains: ["github.com"]
  });
  assert.deepEqual(clean.blockedDomains, ["github.com"]);
  assert.deepEqual(clean.autoTranslateDomains, ["docs.python.org"]);

  // Chrome permissions.request match patterns forbid ports.
  assert.equal(Shared.toOriginPattern("http://localhost:11434/v1/chat/completions"), "http://localhost/*");
  assert.equal(Shared.toOriginPattern("http://192.168.1.50:8000/v1/chat/completions"), "http://192.168.1.50/*");
  assert.equal(Shared.toOriginPattern("https://api.deepseek.com/chat/completions"), "https://api.deepseek.com/*");
});

await test("Lang: 中文目标语言自动跳过中文，绝不误跳含汉字的日语 (NB5)", () => {
  const zh = Lang.shouldTranslateSegment("这是一个用于测试全屏翻译的简体中文段落，不应该被重复翻译。", "zh-CN");
  assert.equal(zh.shouldTranslate, false);
  assert.equal(zh.reason, "already_target");

  const jaKanjiHeavy = Lang.shouldTranslateSegment("今日は新しい大規模言語モデルを発表します。", "zh-CN");
  assert.equal(jaKanjiHeavy.shouldTranslate, true);
  assert.equal(jaKanjiHeavy.detected, "ja");

  const en = Lang.shouldTranslateSegment("DeepSeek delivers fast streaming translations for web pages.", "zh-CN");
  assert.equal(en.shouldTranslate, true);
});

await test("Lang: 噪音、相对时间、版本号、URL、GitHub 仓库路径与代码标识符跳过，紧凑 UI 按钮放行", () => {
  for (const noise of [
    "2h ago", "5m", "just now", "v1.4.2", "https://example.com/a", "12,345.67",
    "fetchUserData", "MAX_RETRIES", "OK", "@handle",
    "owner/LingoLens", "@scope/pkg-name", "elementalsouls / Claude-BugHunter", "obra / superpowers"
  ]) {
    assert.equal(Lang.shouldTranslateSegment(noise, "zh-CN").shouldTranslate, false, `Should skip noise: ${noise}`);
  }
  assert.equal(Lang.shouldTranslateSegment("Settings", "zh-CN", { isCompactUi: true }).shouldTranslate, true);
  assert.equal(Lang.shouldTranslateSegment("Cloud", "zh-CN", { isCompactUi: true }).shouldTranslate, true);
  assert.equal(Lang.shouldTranslateSegment("Bonjour tout le monde, comment ça va aujourd'hui ?", "en").shouldTranslate, true);
  assert.equal(
    Lang.shouldTranslateSegment("(() => { SML.load([\"1syr-o3nQY\"], 'en-US/', 'auto'); })();", "zh-CN").shouldTranslate,
    false,
    "Should reject inline JS IIFE script blobs"
  );
});

await test("Protocol: 花括号配平扫描器兼容跨 chunk 截断、跨行美化、围栏与一行多对象 (B6)", () => {
  const items = [];
  const extractor = Protocol.createBraceBalancedJsonExtractor((item) => items.push(item));

  const streamPayload = [
    "```jsonl\n",
    "{\n  \"i\": 0,\n  \"t\": \"第一段含花括号 {ok} 与\\\"引号\\\"\"\n}\n",
    "{\"i\":1,\"t\":\"第二段\"}{\"i\":2,\"t\":\"第三段\"}\n",
    "```\n",
    "{\"items\":[{\"i\":3,\"t\":\"包装数组兜底\"}]}"
  ].join("");

  // Push in tiny 3-char chunks to simulate arbitrary TCP/SSE splits.
  for (let p = 0; p < streamPayload.length; p += 3) {
    extractor.push(streamPayload.slice(p, p + 3));
  }

  assert.equal(items.length, 4);
  assert.equal(items[0].i, 0);
  assert.equal(items[0].t, '第一段含花括号 {ok} 与"引号"');
  assert.equal(items[1].t, "第二段");
  assert.equal(items[2].t, "第三段");
  assert.equal(items[3].t, "包装数组兜底");
});

await test("Protocol: SSE 跳过 ': keep-alive' 注释、剥离 <think> 并兼容非流式降级 (B6)", async () => {
  const encoder = new TextEncoder();
  const sseChunks = [
    ": keep-alive\n\n",
    'data: {"choices":[{"delta":{"reasoning_content":"pondering"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"<think>hidden thought</think>{\\"i\\":0,\\"t\\":\\""}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"实时流式译文\\"}\\n{\\"i\\":1,\\"t\\":\\"第二句\\"}"}}]}\n\n',
    "data: [DONE]\n\n"
  ];
  let idx = 0;
  const stream = {
    getReader() {
      return {
        async read() {
          if (idx >= sseChunks.length) return { done: true, value: undefined };
          return { done: false, value: encoder.encode(sseChunks[idx++]) };
        },
        releaseLock() {}
      };
    }
  };

  const out = [];
  let thoughtCount = 0;
  await Protocol.consumeSseBatchStream(stream, {
    onItem: (item) => out.push(item),
    onThinking: () => { thoughtCount += 1; }
  });
  assert.equal(thoughtCount, 1);
  assert.equal(out.length, 2);
  assert.equal(out[0].t, "实时流式译文");
  assert.equal(out[1].t, "第二句");

  // Non-streaming JSON proxy fallback
  let sent = false;
  const plainJsonStream = {
    getReader() {
      return {
        async read() {
          if (sent) return { done: true, value: undefined };
          sent = true;
          return {
            done: false,
            value: encoder.encode(JSON.stringify({
              choices: [{ message: { content: '<think>x</think>{"i":0,"t":"非流式降级成功"}' } }]
            }))
          };
        },
        releaseLock() {}
      };
    }
  };
  const fallbackOut = [];
  await Protocol.consumeSseBatchStream(plainJsonStream, { onItem: (item) => fallbackOut.push(item) });
  assert.equal(fallbackOut.length, 1);
  assert.equal(fallbackOut[0].t, "非流式降级成功");
});

await test("Protocol: 长度比守卫仅对 ≥30 字原文启用，不误杀短 UI 文案 (NB7)", () => {
  assert.equal(Protocol.validateTranslationLengthRatio("OK", "确定", "zh-CN").ok, true);
  assert.equal(Protocol.validateTranslationLengthRatio("Reply", "回复评论内容", "zh-CN").ok, true);

  const longSrc = "This is a detailed paragraph discussing distributed consensus algorithms and streaming translation architectures.";
  assert.equal(Protocol.validateTranslationLengthRatio(longSrc, "好", "zh-CN").ok, false);
  assert.equal(
    Protocol.validateTranslationLengthRatio(longSrc, "重复内容测试".repeat(12), "zh-CN").ok,
    false
  );
  assert.equal(
    Protocol.validateTranslationLengthRatio(longSrc, "这是一段讨论分布式共识算法与流式翻译架构的详细段落。", "zh-CN").ok,
    true
  );
});

await test("Image Translation: 视觉模型智能路由、坐标解析/缩放、对比度保障、无坐标兜底卡片与候选大图筛选", () => {
  // 1. Vision model resolution
  assert.equal(Shared.resolveVisionModel({ provider: "deepseek", model: "deepseek-chat", visionModel: "" }), "deepseek-flash");
  assert.equal(Shared.resolveVisionModel({ provider: "deepseek", model: "deepseek-chat", visionModel: "custom-vl" }), "custom-vl");
  assert.equal(Shared.resolveVisionModel({ provider: "gemini", model: "gemini-2.5-flash", visionModel: "" }), "gemini-2.5-flash");

  // 2. Positioned overlay blocks (including 0..1 float auto-scaling + fence stripping + contrast fallback)
  const overlayRes = Protocol.parseImageTranslationResponse(
    '```json\n{"hasText":true,"blocks":[{"b":[0.15,0.1,0.35,0.9],"t":"如何在 APA 第7版中引用梦境？","bg":"#1a1a1b","fg":"#1c1c1d","align":"left"}]}\n```'
  );
  assert.equal(overlayRes.hasText, true);
  assert.equal(overlayRes.mode, "overlay");
  assert.equal(overlayRes.blocks.length, 1);
  assert.deepEqual(overlayRes.blocks[0].b, [150, 100, 350, 900]);
  assert.equal(overlayRes.blocks[0].fg, "#f3f0ea", "Low-contrast fg on dark bg must auto-upgrade to crisp light color");

  // 3. Fallback card when model returns plain text without coordinates
  const cardRes = Protocol.parseImageTranslationResponse("我男朋友心情差极了，我给他买了炸鸡和啤酒。");
  assert.equal(cardRes.hasText, true);
  assert.equal(cardRes.mode, "card");
  assert.ok(cardRes.fallbackText.includes("炸鸡"));

  // 4. Pure photo with no foreign text
  const noneRes = Protocol.parseImageTranslationResponse('{"hasText":false,"blocks":[]}');
  assert.equal(noneRes.hasText, false);
  assert.equal(noneRes.mode, "none");

  // 5. Candidate image collector skips nav/header/SVG/presentation images and keeps post photos
  const feed = new MockElement("main");
  const nav = new MockElement("nav");
  nav.appendChild(new MockElement("img", { src: "https://example.com/avatar.jpg" }));
  const svgImg = new MockElement("img", { src: "https://example.com/icon.svg" });
  const hiddenImg = new MockElement("img", { src: "https://example.com/blur.jpg", "aria-hidden": "true" });
  const postImg = new MockElement("img", { src: "https://i.redd.it/meme123.jpg" });
  feed.appendChild(nav);
  feed.appendChild(svgImg);
  feed.appendChild(hiddenImg);
  feed.appendChild(postImg);

  const imgs = Dom.collectCandidateImages(feed);
  assert.equal(imgs.length, 1);
  assert.equal(imgs[0], postImg);
});

await test("Dom: Reddit 真机回归 — 绝不泄露内联 <script>/<style> 且跳过屏幕阅读器隐藏链接", () => {
  // 1. Container holding inline <script> & <style> must NEVER be collected or serialized!
  const hostDiv = new MockElement("div");
  const scriptEl = new MockElement("script");
  scriptEl.appendChild(new MockText("(() => { SML.load([\"1syr-o3nQY\"], 'en-US/', 'auto'); })();"));
  const styleEl = new MockElement("style");
  styleEl.appendChild(new MockText(".foo { color: red; }"));
  hostDiv.appendChild(scriptEl);
  hostDiv.appendChild(styleEl);

  assert.equal(Dom.collectCandidateBlocks(hostDiv).blocks.length, 0, "Script/style-only container must not be collected");
  assert.equal(Dom.serializeElement(hostDiv).serialized, "", "serializeElement must strip <script> and <style>");

  // 2. Mixed container with visible text + inline <script> only serializes visible text
  const mixedP = new MockElement("p");
  mixedP.appendChild(new MockText("Hello Reddit"));
  mixedP.appendChild(scriptEl.cloneNode(true));
  assert.equal(Dom.serializeElement(mixedP).serialized, "Hello Reddit");

  // 3. Reddit stretched card overlay <a slot="full-post-link"><faceplate-screen-reader-content>Title</faceplate-screen-reader-content></a>
  const postCard = new MockElement("article");
  const overlayLink = new MockElement("a", { slot: "full-post-link", href: "/r/surrealism/1" });
  const srCustom = new MockElement("faceplate-screen-reader-content");
  srCustom.appendChild(new MockText("I miss something I can't quite remember."));
  overlayLink.appendChild(srCustom);

  const srSpanLink = new MockElement("a", { href: "/r/surrealism/1" });
  const srSpan = new MockElement("span", { class: "sr-only" });
  srSpan.appendChild(new MockText("Hidden accessible duplicate title"));
  srSpanLink.appendChild(srSpan);

  const realTitle = new MockElement("a", { slot: "title", href: "/r/surrealism/1" });
  realTitle.appendChild(new MockText("I miss something I can't quite remember."));

  postCard.appendChild(overlayLink);
  postCard.appendChild(srSpanLink);
  postCard.appendChild(realTitle);

  const collected = Dom.collectCandidateBlocks(postCard);
  assert.equal(collected.blocks.length, 1, "Only the visible title link should be collected");
  assert.equal(collected.blocks[0].el, realTitle);
  assert.equal(Dom.serializeElement(overlayLink).serialized, "");
  assert.equal(Dom.serializeElement(srSpanLink).serialized, "");

  // 4. Button with hidden sr-only label + visible label still translates the visible label cleanly
  const iconBtn = new MockElement("button");
  const hiddenHint = new MockElement("span", { class: "visually-hidden" });
  hiddenHint.appendChild(new MockText("Open navigation menu"));
  const visibleLabel = new MockElement("span");
  const visibleLeaf = new MockText("Explore");
  visibleLabel.appendChild(visibleLeaf);
  iconBtn.appendChild(hiddenHint);
  iconBtn.appendChild(visibleLabel);
  const group = Dom.findLeafTextGroup(iconBtn);
  assert.ok(group && group.length === 1 && group[0] === visibleLeaf);
});

await test("Dom: 复合工具卡片（<a> 套多 <span> 及 React 插值多 TextNode）自动下钻原位翻译，绝不漏翻", () => {
  // 1. Tailwind/React composite card: <a class="flex border"><svg/><span><span>Title</span><span>Desc</span></span></a>
  const card = new MockElement("a", { href: "/diff-checker" });
  card.appendChild(new MockElement("svg"));
  const col = new MockElement("span");
  const titleSpan = new MockElement("span");
  const titleLeaf = new MockText("Diff Checker");
  titleSpan.appendChild(titleLeaf);
  const descSpan = new MockElement("span");
  const descLeaf = new MockText("Compare text, JSON or code side by side");
  descSpan.appendChild(descLeaf);
  col.appendChild(titleSpan);
  col.appendChild(descSpan);
  card.appendChild(col);

  const collected = Dom.collectCandidateBlocks(card);
  assert.equal(collected.blocks.length, 2, "Composite card must drill down into title + description");
  assert.equal(collected.blocks[0].el, titleSpan);
  assert.equal(collected.blocks[0].inCard, true);
  assert.equal(collected.blocks[1].el, descSpan);
  assert.equal(collected.blocks[1].inCard, true);

  const clsTitle = Dom.classifyBlock({
    el: titleSpan,
    textLength: 12,
    computedStyle: { display: "block" },
    parentStyle: { display: "flex", flexDirection: "column" },
    rect: { width: 220, height: 20 },
    inCard: true
  });
  assert.equal(clsTitle.kind, "B");
  assert.equal(clsTitle.singleTextNode, titleLeaf);

  const clsDesc = Dom.classifyBlock({
    el: descSpan,
    textLength: 40,
    computedStyle: { display: "block" },
    parentStyle: { display: "flex", flexDirection: "column" },
    rect: { width: 220, height: 38 },
    inCard: true
  });
  assert.equal(clsDesc.kind, "B");
  assert.equal(clsDesc.singleTextNode, descLeaf);

  // 2. React interpolated multi-TextNode button: <a><span>"ALL " + "134" + " DEVELOPER TOOLS"</span><svg/></a>
  const allBtn = new MockElement("a", { href: "/tools" });
  const labelSpan = new MockElement("span");
  const t1 = new MockText("ALL ");
  const t2 = new MockText("134");
  const t3 = new MockText(" DEVELOPER TOOLS");
  labelSpan.appendChild(t1);
  labelSpan.appendChild(t2);
  labelSpan.appendChild(t3);
  allBtn.appendChild(labelSpan);
  allBtn.appendChild(new MockElement("svg"));

  const collectedAll = Dom.collectCandidateBlocks(allBtn);
  assert.equal(collectedAll.blocks.length, 1);
  assert.equal(collectedAll.blocks[0].el, allBtn);

  const clsAll = Dom.classifyBlock({
    el: allBtn,
    textLength: 23,
    computedStyle: { display: "flex", flexDirection: "row", flexWrap: "nowrap", borderTopWidth: "1px", borderTopStyle: "solid" },
    parentStyle: { display: "grid" },
    rect: { width: 280, height: 64 }
  });
  assert.equal(clsAll.kind, "B");
  assert.equal(clsAll.textNodes.length, 3);
  assert.equal(clsAll.textNodes.map((n) => n.nodeValue).join(""), "ALL 134 DEVELOPER TOOLS");

  // 3. Generic flex-nowrap div wrapping two spans triggers DRILL instead of silently skipping
  const flexDiv = new MockElement("div");
  const sA = new MockElement("span");
  sA.appendChild(new MockText("SQL Formatter"));
  const sB = new MockElement("span");
  sB.appendChild(new MockText("Format and highlight SQL"));
  flexDiv.appendChild(sA);
  flexDiv.appendChild(sB);
  const clsDrill = Dom.classifyBlock({
    el: flexDiv,
    textLength: 37,
    computedStyle: { display: "flex", flexDirection: "row", flexWrap: "nowrap" },
    parentStyle: { display: "block" },
    rect: { width: 260, height: 60 }
  });
  assert.equal(clsDrill.kind, "DRILL");
});

await test("Dom: GitHub 真机回归 — 横向 Flex 工具栏不合并、嵌套按钮原位替换、更新日志独立链接不漏扫", () => {
  // 1. Horizontal flex toolbar containing two icon+span buttons (Chat Personal + Cloud)
  const toolbar = new MockElement("div");
  const btn1 = new MockElement("button");
  btn1.appendChild(new MockElement("svg"));
  const span1 = new MockElement("span");
  const leaf1 = new MockText("Chat (Personal)");
  span1.appendChild(leaf1);
  btn1.appendChild(span1);

  const btn2 = new MockElement("button");
  btn2.appendChild(new MockElement("svg"));
  const span2 = new MockElement("span");
  const leaf2 = new MockText("Cloud");
  span2.appendChild(leaf2);
  btn2.appendChild(span2);

  toolbar.appendChild(btn1);
  toolbar.appendChild(btn2);

  const collectedToolbar = Dom.collectCandidateBlocks(toolbar);
  assert.equal(collectedToolbar.blocks.length, 2, "Must NOT merge two buttons inside a flex toolbar");
  assert.equal(collectedToolbar.blocks[0].el, btn1);
  assert.equal(collectedToolbar.blocks[1].el, btn2);
  assert.equal(collectedToolbar.blocks[0].inInteractive, true);

  // Nested button with <svg> + <span><span>text</span></span> must classify as Class B targeting the exact leaf TextNode!
  const clsBtn1 = Dom.classifyBlock({
    el: btn1,
    textLength: 15,
    computedStyle: { display: "inline-flex", flexDirection: "row", flexWrap: "nowrap" },
    parentStyle: { display: "flex", flexDirection: "row", flexWrap: "nowrap" },
    rect: { width: 120, height: 28 },
    inInteractive: true
  });
  assert.equal(clsBtn1.kind, "B");
  assert.equal(clsBtn1.singleTextNode, leaf1);

  // 2. Button-styled <a> (e.g. "Go to GitHub Education") must classify as Class B, never append bilingual overflow
  const ctaLink = new MockElement("a", { href: "/education" });
  const ctaSpan = new MockElement("span");
  const ctaLeaf = new MockText("Go to GitHub Education");
  ctaSpan.appendChild(ctaLeaf);
  ctaLink.appendChild(ctaSpan);
  const clsCta = Dom.classifyBlock({
    el: ctaLink,
    textLength: 22,
    computedStyle: { display: "inline-flex", backgroundColor: "rgb(33, 38, 45)", borderTopWidth: "1px", borderTopStyle: "solid" },
    parentStyle: { display: "block" },
    rect: { width: 170, height: 32 }
  });
  assert.equal(clsCta.kind, "B");
  assert.equal(clsCta.singleTextNode, ctaLeaf);

  // 3. Changelog <li><div><time>13h ago</time></div><a>Title...</a></li> must NOT drop the standalone <a>!
  const li = new MockElement("li");
  const metaDiv = new MockElement("div");
  const timeEl = new MockElement("time");
  timeEl.appendChild(new MockText("13 hours ago"));
  metaDiv.appendChild(timeEl);
  const logLink = new MockElement("a", { href: "/changelog/1" });
  logLink.appendChild(new MockText("Deprecating redirect URI fragments for OAuth and GitHub Apps"));
  li.appendChild(metaDiv);
  li.appendChild(logLink);

  const collectedLog = Dom.collectCandidateBlocks(li);
  assert.equal(collectedLog.blocks.length, 1);
  assert.equal(collectedLog.blocks[0].el, logLink);
});

await test("Dom: 保守 B 类白名单精准区分 flex row 单行与 flex column 卡片正文 (B1 + NB4)", () => {
  const btn = new MockElement("button");
  btn.appendChild(new MockText("Submit"));
  assert.equal(
    Dom.classifyBlock({ el: btn, textLength: 6, computedStyle: { display: "inline-flex" }, parentStyle: null, rect: { height: 32 } }).kind,
    "B"
  );

  // Flex column card body with single text node MUST remain Class A!
  const colCardP = new MockElement("p");
  colCardP.appendChild(new MockText("Short summary text"));
  assert.equal(
    Dom.classifyBlock({
      el: colCardP,
      textLength: 18,
      computedStyle: { display: "block", fontSize: "14px", lineHeight: "20px", whiteSpace: "normal" },
      parentStyle: { display: "flex", flexDirection: "column" },
      rect: { height: 22 }
    }).kind,
    "A"
  );

  // Flex row single-line short tag -> Class B
  const rowChip = new MockElement("span");
  rowChip.appendChild(new MockText("Pull requests"));
  assert.equal(
    Dom.classifyBlock({
      el: rowChip,
      textLength: 13,
      computedStyle: { display: "inline", fontSize: "14px", lineHeight: "20px", whiteSpace: "normal" },
      parentStyle: { display: "flex", flexDirection: "row" },
      rect: { height: 20 }
    }).kind,
    "B"
  );
});

await test("Dom: 段内局部占位符深浅分治零 XSS 还原、公式深克隆与 SPA 链接点击代理 (NB1 + NB2)", () => {
  const p = new MockElement("p");
  const link = new MockElement("a", { href: "/guide", id: "orig-link", onclick: "alert(1)" });
  link.appendChild(new MockText("the guide"));
  const math = new MockElement("span", { class: "katex", id: "eq-1", onclick: "evil()" });
  const mathInner = new MockElement("span", { class: "katex-html", id: "eq-inner" });
  mathInner.appendChild(new MockText("E = mc^2"));
  math.appendChild(mathInner);

  p.appendChild(new MockText("Read "));
  p.appendChild(link);
  p.appendChild(new MockText(" for "));
  p.appendChild(math);
  p.appendChild(new MockText("."));

  const ser = Dom.serializeElement(p);
  assert.equal(ser.serialized, "Read <a0>the guide</a0> for <x0/>.");

  // Valid translation with reordered tags
  const { fragment, degraded } = Dom.renderTranslatedFragment(
    mockDoc,
    "查看公式 <x0/> 请阅读<a0>该指南</a0>。",
    ser.tokenMap
  );
  assert.equal(degraded, false);
  assert.equal(fragment.textContent, "查看公式 E = mc^2 请阅读该指南。");

  // Verify deep clone preserved nested formula text while stripping id & onclick!
  const clonedMath = fragment.childNodes.find((n) => n.nodeType === 1 && n.classList.contains("katex"));
  assert.ok(clonedMath, "Atomic formula node must be deep cloned");
  assert.equal(clonedMath.getAttribute("id"), null);
  assert.equal(clonedMath.getAttribute("onclick"), null);
  assert.equal(clonedMath.children[0].getAttribute("id"), null);
  assert.equal(clonedMath.textContent, "E = mc^2");

  // Verify paired link shallow clone stripped id/onclick and proxies click to original link!
  const clonedLink = fragment.childNodes.find((n) => n.nodeType === 1 && n.tagName === "A");
  assert.ok(clonedLink);
  assert.equal(clonedLink.getAttribute("id"), null);
  assert.equal(clonedLink.getAttribute("onclick"), null);
  clonedLink.dispatchClick();
  assert.equal(link.clickedCount, 1);

  // Verify HTML source indentation newlines are collapsed to spaces (preventing spurious multi-line splits).
  const multilineP = new MockElement("p");
  multilineP.appendChild(new MockText("First sentence.\n      Second sentence."));
  assert.equal(Dom.serializeElement(multilineP).serialized, "First sentence. Second sentence.");

  // Verify pure decorative punctuation <span>.</span> inside headings is merged smoothly (prevents orphaned period line break)
  const heroH1 = new MockElement("h1");
  heroH1.appendChild(new MockText("Everything you need"));
  const dotSpan = new MockElement("span", { class: "accent-dot" });
  dotSpan.appendChild(new MockText("."));
  heroH1.appendChild(dotSpan);
  assert.equal(Dom.serializeElement(heroH1).serialized, "Everything you need.");

  // Verify buttons containing <kbd> shortcut hints (e.g. "Search everything [Ctrl][K]") are NOT skipped
  const kbdBtn = new MockElement("button");
  kbdBtn.appendChild(new MockElement("svg"));
  const kbdLabel = new MockElement("span");
  const kbdText = new MockText("Search everything");
  kbdLabel.appendChild(kbdText);
  const kbd1 = new MockElement("kbd");
  kbd1.appendChild(new MockText("Ctrl"));
  const kbd2 = new MockElement("kbd");
  kbd2.appendChild(new MockText("K"));
  kbdBtn.appendChild(kbdLabel);
  kbdBtn.appendChild(kbd1);
  kbdBtn.appendChild(kbd2);
  const kbdGroup = Dom.findLeafTextGroup(kbdBtn);
  assert.ok(kbdGroup && kbdGroup.length === 1 && kbdGroup[0] === kbdText);

  // Corrupted placeholder fallback must NEVER leak raw <a0>/<x0/>
  const corrupted = Dom.renderTranslatedFragment(mockDoc, "损坏的<a0>译文缺闭合", ser.tokenMap);
  assert.equal(corrupted.degraded, true);
  assert.ok(!corrupted.fragment.textContent.includes("<a0>"));
});

await test("Scheduler: 全局信号量优先级抢占与 429 暂停恢复 (B5)", async () => {
  const sem = new Scheduler.GlobalSemaphore(1);
  const order = [];

  const rel0 = await sem.acquire({ priority: "P1" });
  const p2 = sem.acquire({ priority: "P2" }).then((r) => { order.push("P2"); r(); });
  const p0 = sem.acquire({ priority: "P0_ACTIVE" }).then((r) => { order.push("P0_ACTIVE"); r(); });
  const p1 = sem.acquire({ priority: "P1" }).then((r) => { order.push("P1"); r(); });

  sem.pauseFor(40);
  const t0 = Date.now();
  rel0();
  await Promise.all([p0, p1, p2]);
  assert.deepEqual(order, ["P0_ACTIVE", "P1", "P2"]);
  assert.ok(Date.now() - t0 >= 30);

  assert.equal(Scheduler.parseRetryAfterMs("3"), 3000);
  assert.equal(Scheduler.parseRetryAfterMs("0"), 500);
});

await test("Scheduler: 批次并集引用计数仅在全批订阅归零时 abort (B5 + NB5)", () => {
  const coord = new Scheduler.BatchInflightCoordinator();
  const receivedByB = [];

  const { signal } = coord.registerBatch([
    { cacheKey: "k0", subId: "subA:0", handler: { onResult() {} } },
    { cacheKey: "k1", subId: "subA:1", handler: { onResult() {} } }
  ]);
  assert.equal(coord.subscribeExisting("k0", "subB:0", { onResult: (r) => receivedByB.push(r) }), true);

  // subA cancels both segments; batch MUST NOT abort because subB still subscribes to k0!
  coord.unsubscribe("subA:0");
  coord.unsubscribe("subA:1");
  assert.equal(signal.aborted, false);

  // Result for k0 still delivers to subB!
  coord.resolveSegment("k0", { translation: "共享结果" });
  assert.equal(receivedByB.length, 1);
  assert.equal(receivedByB[0].translation, "共享结果");

  // New batch: cancelling all subscribers immediately aborts upstream signal.
  const b2 = coord.registerBatch([
    { cacheKey: "k2", subId: "subC:0", handler: { onResult() {} } }
  ]);
  coord.unsubscribe("subC:0");
  assert.equal(b2.signal.aborted, true);
});

await test("Static & Security Audit: Manifest 零指纹/最小权限、JS 语法校验与 content.js 密钥隔离", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT_DIR, "manifest.json"), "utf8"));
  assert.equal(manifest.manifest_version, 3);
  assert.ok(Number(manifest.minimum_chrome_version) >= 116);
  assert.equal(manifest.web_accessible_resources, undefined, "NB8: Must not declare web_accessible_resources");
  assert.equal(manifest.content_scripts, undefined, "B3: Must not register static <all_urls> content_scripts");
  assert.deepEqual(manifest.host_permissions, ["https://api.deepseek.com/*"]);
  assert.deepEqual(manifest.optional_host_permissions, ["<all_urls>"]);

  // Verify PNG magic bytes on all 4 icon sizes
  const pngSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  for (const sz of [16, 32, 48, 128]) {
    const iconBuf = fs.readFileSync(path.join(EXT_DIR, "icons", `icon-${sz}.png`));
    assert.ok(iconBuf.subarray(0, 8).equals(pngSig), `icon-${sz}.png must be valid PNG`);
  }

  // Syntax-check every JS file in extension/
  const jsFiles = [
    "shared.js",
    "background.js",
    "content.js",
    "popup.js",
    "core/language-detect.js",
    "core/protocol.js",
    "core/dom-scanner.js",
    "core/scheduler.js"
  ];
  for (const rel of jsFiles) {
    execFileSync(process.execPath, ["--check", path.join(EXT_DIR, rel)]);
  }

  // Guard against ch/em width collapse & Chinese kinsoku punctuation break regressions.
  const pageCss = fs.readFileSync(path.join(EXT_DIR, "page-inject.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.ok(!/font-size\s*:\s*0\b/i.test(pageCss), "page-inject.css must never set font-size:0 (breaks max-w-prose / ch / em layouts)");
  assert.ok(!/white-space\s*:\s*pre-wrap\b/i.test(pageCss), "page-inject.css must not use white-space: pre-wrap");
  assert.ok(!/overflow-wrap\s*:\s*anywhere\b/i.test(pageCss), "page-inject.css must not use overflow-wrap: anywhere (breaks CJK kinsoku)");
  assert.ok(/line-break\s*:\s*strict\b/i.test(pageCss), "page-inject.css must enforce line-break: strict for Chinese punctuation");

  // NB6: Audit content.js strictly never accesses SECRET_STORAGE_KEY or apiKey
  const contentSrc = fs.readFileSync(path.join(EXT_DIR, "content.js"), "utf8");
  assert.ok(!contentSrc.includes("SECRET_STORAGE_KEY"), "content.js must not reference SECRET_STORAGE_KEY");
  assert.ok(!contentSrc.includes("lp_secret_credentials"), "content.js must not read secret key name");
  assert.ok(!contentSrc.includes("apiKey"), "content.js must never handle apiKey");

  // Privacy check: no hardcoded real API key patterns across extension
  const realKeyRe = /\bsk-[a-zA-Z0-9]{20,}\b/;
  for (const rel of jsFiles) {
    const src = fs.readFileSync(path.join(EXT_DIR, rel), "utf8");
    assert.ok(!realKeyRe.test(src), `Potential secret key leak in ${rel}`);
  }
});

const failed = results.filter((r) => !r.ok);
console.log(`\n=== 测试汇总：通过 ${results.length - failed.length} / ${results.length} ===`);
if (failed.length > 0) {
  process.exitCode = 1;
}
