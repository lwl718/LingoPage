(() => {
  if (globalThis.LingoPageDom) return;

  const Protocol = globalThis.LingoPageProtocol || (typeof require === "function" ? require("./protocol.js") : null);

  const NON_VISIBLE_TAGS = new Set([
    "SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "IFRAME", "OBJECT", "EMBED",
    "CANVAS", "VIDEO", "AUDIO", "MAP", "AREA", "HEAD", "META", "LINK", "TITLE",
    "DATALIST", "LINGOPAGE-TRANS", "FACEPLATE-SCREEN-READER-CONTENT"
  ]);
  const SKIP_TAGS = new Set([
    ...NON_VISIBLE_TAGS,
    "SVG", "PRE", "CODE", "KBD", "SAMP", "VAR", "TEXTAREA", "INPUT", "SELECT",
    "OPTION", "OPTGROUP", "MATH", "TIME", "MJX-CONTAINER"
  ]);
  const ATOMIC_INLINE_TAGS = new Set(["CODE", "KBD", "SAMP", "VAR", "IMG", "SVG", "MATH", "BR", "WBR", "INPUT", "SELECT", "TEXTAREA", "MJX-CONTAINER", "TIME"]);
  const LEAF_SKIP_DECOR_TAGS = new Set([...NON_VISIBLE_TAGS, "SVG", "IMG", "KBD"]);
  const LEAF_ABORT_TAGS = new Set(["CODE", "MATH", "MJX-CONTAINER"]);
  const PAIRED_INLINE_TAGS = new Set(["A", "STRONG", "B", "EM", "I", "MARK", "U", "S", "DEL", "INS", "ABBR", "CITE", "Q", "SMALL", "SPAN"]);
  const PROSE_LEAF_TAGS = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE", "FIGCAPTION", "CAPTION", "SUMMARY", "LEGEND", "DT", "DD"]);
  const CONTAINER_CANDIDATE_TAGS = new Set(["LI", "TD", "TH", "DIV", "ARTICLE", "SECTION", "MAIN", "HEADER", "FOOTER", "ASIDE", "LABEL", "SPAN"]);
  const CONTROL_BOUNDARY_TAGS = new Set(["BUTTON", "INPUT", "SELECT", "TEXTAREA", "DETAILS"]);
  const STRUCTURAL_BLOCK_TAGS = new Set([
    "ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "DETAILS", "DIALOG", "DD", "DIV", "DL", "DT",
    "FIELDSET", "FIGCAPTION", "FIGURE", "FOOTER", "FORM", "H1", "H2", "H3", "H4", "H5", "H6",
    "HEADER", "HGROUP", "HR", "LI", "MAIN", "NAV", "OL", "P", "PRE", "SECTION", "TABLE",
    "TBODY", "THEAD", "TFOOT", "TR", "TD", "TH", "UL", "SUMMARY"
  ]);
  const HEADING_TAGS = new Set(["H1", "H2", "H3", "H4", "H5", "H6"]);
  const COMPACT_ROLES = new Set(["button", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option", "switch", "checkbox", "radio"]);
  const SR_ONLY_CLASSES = ["sr-only", "visually-hidden", "screen-reader-text", "screen-reader-only", "assistive-text", "a11y-hidden", "cdk-visually-hidden"];
  const SKIP_CLASSES = ["notranslate", "katex", "MathJax", "MathJax_Display", "highlight", "prism-code", "CodeMirror", "monaco-editor", "ace_editor", ...SR_ONLY_CLASSES];
  const CITATION_SUP_RE = /^[\s[\]().,0-9,\-–—*†‡§a-z]{1,12}$/i;
  const PURE_PUNCT_RE = /^[.,!?;:。，！？；：…]+$/;

  function hasClassIn(el, list) {
    return Boolean(el?.classList?.length && list.some((cls) => el.classList.contains(cls)));
  }

  const hasSkipClass = (el) => hasClassIn(el, SKIP_CLASSES);
  const hasSrOnlyClass = (el) => hasClassIn(el, SR_ONLY_CLASSES);

  function isNonVisibleElement(el, isChildHidden) {
    if (!el || el.nodeType !== 1) return false;
    if (
      NON_VISIBLE_TAGS.has(el.tagName) ||
      el.hasAttribute?.("hidden") ||
      el.getAttribute?.("aria-hidden") === "true" ||
      el.hasAttribute?.("data-lp-ignore") ||
      hasSrOnlyClass(el)
    ) {
      return true;
    }
    return Boolean(isChildHidden && isChildHidden(el));
  }

  function isInteractiveControl(el) {
    if (!el || el.nodeType !== 1) return false;
    return CONTROL_BOUNDARY_TAGS.has(el.tagName) || COMPACT_ROLES.has((el.getAttribute?.("role") || "").toLowerCase());
  }

  function isElementSkipped(el) {
    if (!el || el.nodeType !== 1 || SKIP_TAGS.has(el.tagName) || el.id === "lingopage-extension-host") return true;
    if (
      el.hasAttribute?.("hidden") ||
      el.getAttribute?.("translate") === "no" ||
      el.getAttribute?.("aria-hidden") === "true" ||
      el.hasAttribute?.("data-lp-ignore")
    ) return true;
    const ce = el.getAttribute?.("contenteditable");
    return ce === "" || ce === "true" || ce === "plaintext-only" || hasSkipClass(el);
  }

  function hasTranslatableText(el) {
    const stack = [el];
    while (stack.length) {
      const curr = stack.pop();
      for (const ch of curr.childNodes || []) {
        if (ch.nodeType === 3) {
          if (ch.nodeValue?.trim()) return true;
        } else if (ch.nodeType === 1 && !isElementSkipped(ch)) {
          stack.push(ch);
        }
      }
    }
    return false;
  }

  function isInsidePasswordForm(el) {
    try { return Boolean(el.closest?.("form")?.querySelector?.('input[type="password"]')); } catch { return false; }
  }

  function isAtomicInlineElement(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName;
    if (ATOMIC_INLINE_TAGS.has(tag) || hasSkipClass(el) || el.getAttribute?.("translate") === "no") return true;
    return (tag === "SUP" || tag === "SUB") && CITATION_SUP_RE.test((el.textContent || "").trim());
  }

  function hasNonEmptyDirectText(el) {
    for (const c of el.childNodes) {
      if (c.nodeType === 3 && c.nodeValue?.trim()) return true;
    }
    return false;
  }

  function hasNestedBlockOrControlChild(el) {
    const stack = [...(el.children || [])];
    while (stack.length) {
      const child = stack.pop();
      if (!child || child.tagName === "LINGOPAGE-TRANS") continue;
      if (STRUCTURAL_BLOCK_TAGS.has(child.tagName) || isInteractiveControl(child) || child.tagName === "TIME") return true;
      if (!isAtomicInlineElement(child) && child.children?.length) {
        for (const grand of child.children) stack.push(grand);
      }
    }
    return false;
  }

  function hasMultipleLinksWithoutDirectText(el) {
    if (hasNonEmptyDirectText(el)) return false;
    let linkCount = 0;
    const stack = [...(el.children || [])];
    while (stack.length) {
      const ch = stack.pop();
      if (!ch || ch.tagName === "LINGOPAGE-TRANS") continue;
      if (ch.tagName === "A") {
        if (++linkCount >= 2) return true;
        continue;
      }
      if (!isAtomicInlineElement(ch) && ch.children) {
        for (const grand of ch.children) stack.push(grand);
      }
    }
    return false;
  }

  // Deep leaf text-group finder: supports nested buttons with <svg>/<kbd>/<span> and React interpolated TextNodes.
  function findLeafTextGroup(el, { isChildHidden } = {}) {
    let ownerParent = null;
    const nodes = [];
    let aborted = false;

    const walk = (node) => {
      if (aborted) return;
      for (const child of node.childNodes) {
        if (aborted) return;
        if (child.nodeType === 3) {
          if (child.nodeValue?.trim()) {
            if (ownerParent === null) ownerParent = node;
            else if (ownerParent !== node) { aborted = true; return; }
            nodes.push(child);
          }
          continue;
        }
        if (child.nodeType !== 1 || LEAF_SKIP_DECOR_TAGS.has(child.tagName) || isNonVisibleElement(child, isChildHidden)) continue;
        if (LEAF_ABORT_TAGS.has(child.tagName) || hasSkipClass(child)) { aborted = true; return; }
        walk(child);
      }
    };

    walk(el);
    return aborted || nodes.length === 0 ? null : nodes;
  }

  const isMultiPartCompositeElement = (el) => !hasNonEmptyDirectText(el) && findLeafTextGroup(el) === null;

  function classifyBlock({ el, textLength, computedStyle, parentStyle, rect, inNav = false, inChromeBar = false, inInteractive = false, inCard = false, isChildHidden = null }) {
    const hostDisplay = String(computedStyle?.display || "");
    const hostFlexDir = String(computedStyle?.flexDirection || "row");
    const hostFlexWrap = String(computedStyle?.flexWrap || "nowrap");
    const isHostFlex = hostDisplay.includes("flex");
    const isHostRowNowrapFlex = isHostFlex && (hostFlexDir === "row" || hostFlexDir === "row-reverse") && hostFlexWrap === "nowrap";
    const hostLayout = isHostFlex && hostFlexWrap !== "nowrap" ? "flex" : hostDisplay.includes("grid") ? "grid" : "normal";

    const role = (el.getAttribute?.("role") || "").toLowerCase();
    const isControl = inInteractive || el.tagName === "BUTTON" || COMPACT_ROLES.has(role);

    const fontSize = parseFloat(computedStyle?.fontSize) || 14;
    const parsedLh = parseFloat(computedStyle?.lineHeight);
    const lineHeight = Number.isFinite(parsedLh) && parsedLh > 0 ? parsedLh : fontSize * 1.45;
    const singleLineHeight = Boolean(rect && Number.isFinite(rect.height) && rect.height > 0 && rect.height <= lineHeight * 1.65);

    const bg = String(computedStyle?.backgroundColor || "").trim().toLowerCase();
    const hasBg = Boolean(bg && bg !== "transparent" && bg !== "rgba(0, 0, 0, 0)");
    const hasBorder = (parseFloat(computedStyle?.borderTopWidth) || parseFloat(computedStyle?.borderBottomWidth) || 0) > 0 && computedStyle?.borderTopStyle !== "none";
    const looksLikeButtonLink = el.tagName === "A" && textLength <= 80 && (hostDisplay.includes("inline-") || isHostFlex || hasBg || hasBorder);

    const isNowrapOrTruncated = computedStyle?.whiteSpace === "nowrap" || computedStyle?.textOverflow === "ellipsis" || Boolean(computedStyle?.webkitLineClamp && computedStyle.webkitLineClamp !== "none");

    const parentDisplay = String(parentStyle?.display || "");
    const parentFlexDir = String(parentStyle?.flexDirection || "row");
    const parentIsRowFlex = parentDisplay.includes("flex") && (parentFlexDir === "row" || parentFlexDir === "row-reverse");
    const isCompactRowFlexItem = parentIsRowFlex && textLength <= 55 && (String(parentStyle?.flexWrap || "nowrap") === "nowrap" || singleLineHeight);
    const isNarrowWidget = Boolean(rect && Number.isFinite(rect.width) && rect.width > 0 && rect.width < 150 && textLength <= 42);

    const mustProtectLayout =
      isControl || (inCard && textLength <= 140) || looksLikeButtonLink || isHostRowNowrapFlex ||
      isNowrapOrTruncated || isCompactRowFlexItem || isNarrowWidget || ((inNav || inChromeBar) && textLength <= 60);

    if (mustProtectLayout) {
      const textNodes = findLeafTextGroup(el, { isChildHidden });
      if (textNodes?.length) return { kind: "B", textNodes, singleTextNode: textNodes[0], hostLayout: "normal" };
      if (el.children?.length) return { kind: "DRILL", hostLayout: "normal" };
      if (isControl || isHostRowNowrapFlex || looksLikeButtonLink) return { kind: "SKIP", hostLayout: "normal" };
    }

    return { kind: "A", hostLayout };
  }

  function serializeElement(el, { isChildHidden } = {}) {
    const atoms = new Map();
    const pairs = new Map();
    let atomCounter = 0;
    let pairCounter = 0;

    const walk = (node, depth) => {
      let out = "";
      for (const child of node.childNodes) {
        if (child.nodeType === 3) {
          out += child.nodeValue || "";
          continue;
        }
        if (child.nodeType !== 1 || isNonVisibleElement(child, isChildHidden)) continue;

        if (isAtomicInlineElement(child)) {
          const id = atomCounter++;
          atoms.set(id, child);
          out += `<x${id}/>`;
          continue;
        }

        if (PAIRED_INLINE_TAGS.has(child.tagName) && depth < 2) {
          const inner = walk(child, depth + 1);
          const innerClean = inner.replace(/\s+/g, " ").trim();
          const isPlainOrPunctSpan = child.tagName === "SPAN" && (
            (!child.className && !child.getAttribute?.("style") && !child.getAttribute?.("title")) ||
            PURE_PUNCT_RE.test(innerClean)
          );
          if (!innerClean || isPlainOrPunctSpan) {
            out += inner;
            continue;
          }
          const id = pairCounter++;
          pairs.set(id, child);
          out += `<a${id}>${inner}</a${id}>`;
          continue;
        }

        out += walk(child, depth + 1);
      }
      return out;
    };

    // Collapse HTML source formatting newlines/tabs into single spaces (real line breaks stay as <br> <xN/>).
    const serialized = walk(el, 0).replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
    const plainText = (Protocol ? Protocol.stripPlaceholderTags(serialized) : serialized).trim();
    return { serialized, plainText, tokenMap: { atoms, pairs }, isHeading: HEADING_TAGS.has(el.tagName) };
  }

  function stripUnsafeAttrs(el) {
    if (!el || el.nodeType !== 1 || !el.attributes) return;
    const toRemove = [];
    for (let i = 0; i < el.attributes.length; i += 1) {
      const name = el.attributes[i].name;
      const lower = name.toLowerCase();
      if (lower === "id" || lower === "name" || lower.startsWith("on")) toRemove.push(name);
    }
    for (const name of toRemove) el.removeAttribute(name);
  }

  function sanitizeDeepClone(rootClone) {
    if (!rootClone || rootClone.nodeType !== 1) return rootClone;
    stripUnsafeAttrs(rootClone);
    const stack = [rootClone];
    while (stack.length) {
      const curr = stack.pop();
      for (const ch of Array.from(curr.childNodes || [])) {
        if (ch.nodeType !== 1) continue;
        if (ch.tagName === "SCRIPT" || ch.tagName === "IFRAME" || ch.tagName === "OBJECT") {
          ch.remove();
          continue;
        }
        stripUnsafeAttrs(ch);
        stack.push(ch);
      }
    }
    return rootClone;
  }

  function renderTranslatedFragment(doc, translatedText, tokenMap, { onLinkClickProxy = true } = {}) {
    const frag = doc.createDocumentFragment();
    const atoms = tokenMap?.atoms || new Map();
    const pairs = tokenMap?.pairs || new Map();
    const text = String(translatedText || "");

    const expectedTags = `${Array.from(atoms.keys(), (id) => `<x${id}/>`).join("")}${Array.from(pairs.keys(), (id) => `<a${id}></a${id}>`).join("")}`;
    if ((atoms.size > 0 || pairs.size > 0) && Protocol && !Protocol.checkPlaceholderIntegrity(expectedTags, text)) {
      frag.appendChild(doc.createTextNode(Protocol.stripPlaceholderTags(text)));
      return { fragment: frag, degraded: true };
    }

    const tokenRe = /<x(\d+)\s*\/?>|<a(\d+)>|<\/a(\d+)>/g;
    const containerStack = [frag];
    const openIdStack = [];
    let lastIndex = 0;
    let m;

    const appendText = (str) => {
      if (str) containerStack[containerStack.length - 1].appendChild(doc.createTextNode(str));
    };

    while ((m = tokenRe.exec(text)) !== null) {
      appendText(text.slice(lastIndex, m.index));
      lastIndex = tokenRe.lastIndex;

      if (m[1] !== undefined) {
        const orig = atoms.get(Number(m[1]));
        if (orig) {
          containerStack[containerStack.length - 1].appendChild(
            orig.tagName === "BR" ? doc.createElement("br") : sanitizeDeepClone(orig.cloneNode(true))
          );
        }
      } else if (m[2] !== undefined) {
        const pairId = Number(m[2]);
        const orig = pairs.get(pairId);
        const wrapper = orig ? orig.cloneNode(false) : doc.createElement("span");
        stripUnsafeAttrs(wrapper);
        if (onLinkClickProxy && orig?.tagName === "A") {
          wrapper.addEventListener("click", (event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            if (orig.isConnected) {
              event.preventDefault();
              event.stopPropagation();
              orig.click();
            }
          });
        }
        containerStack[containerStack.length - 1].appendChild(wrapper);
        containerStack.push(wrapper);
        openIdStack.push(pairId);
      } else if (m[3] !== undefined && openIdStack[openIdStack.length - 1] === Number(m[3])) {
        openIdStack.pop();
        containerStack.pop();
      }
    }

    appendText(text.slice(lastIndex));
    return { fragment: frag, degraded: false };
  }

  function collectCandidateBlocks(startNode, { maxBlocks = 1800 } = {}) {
    const blocks = [];
    const shadowRoots = [];
    const seen = new Set();

    const pushCandidate = (el, rootContext, flags) => {
      if (seen.has(el) || blocks.length >= maxBlocks || isInsidePasswordForm(el) || !hasTranslatableText(el)) return;
      seen.add(el);
      blocks.push({ el, root: rootContext, ...flags });
    };

    const visit = (node, rootContext, inNav, inChromeBar, inCard) => {
      if (!node || blocks.length >= maxBlocks) return;
      if (node.nodeType === 9 || node.nodeType === 11) {
        for (const ch of (node.children || [])) visit(ch, rootContext, inNav, inChromeBar, inCard);
        return;
      }
      if (node.nodeType !== 1 || isElementSkipped(node)) return;

      const tag = node.tagName;
      const nextInNav = inNav || tag === "NAV";
      const nextInChrome = inChromeBar || tag === "NAV" || tag === "HEADER" || tag === "FOOTER";

      if (node.shadowRoot?.mode === "open") {
        shadowRoots.push(node.shadowRoot);
        visit(node.shadowRoot, node.shadowRoot, nextInNav, nextInChrome, inCard);
      }

      // Interactive controls & standalone <a>: collect directly when single-part; drill down into multi-part cards.
      const isCtrl = isInteractiveControl(node);
      if (isCtrl || tag === "A") {
        if (!hasNestedBlockOrControlChild(node) && !isMultiPartCompositeElement(node)) {
          pushCandidate(node, rootContext, { inNav: nextInNav, inChromeBar: nextInChrome, inInteractive: isCtrl, inCard });
          return;
        }
        for (const ch of (node.children || [])) visit(ch, rootContext, nextInNav, nextInChrome, true);
        return;
      }

      if (PROSE_LEAF_TAGS.has(tag) && !hasNestedBlockOrControlChild(node)) {
        pushCandidate(node, rootContext, { inNav: nextInNav, inChromeBar: nextInChrome, inInteractive: false, inCard });
        return;
      }

      if (CONTAINER_CANDIDATE_TAGS.has(tag) && !hasNestedBlockOrControlChild(node) && !hasMultipleLinksWithoutDirectText(node)) {
        const singleLinkOnly = !hasNonEmptyDirectText(node) && node.children.length === 1 && node.children[0].tagName === "A";
        if (!singleLinkOnly && !(inCard && isMultiPartCompositeElement(node))) {
          pushCandidate(node, rootContext, { inNav: nextInNav, inChromeBar: nextInChrome, inInteractive: false, inCard });
          return;
        }
      }

      for (const ch of (node.children || [])) visit(ch, rootContext, nextInNav, nextInChrome, inCard);
    };

    visit(startNode, startNode?.getRootNode ? startNode.getRootNode() : startNode, false, false, false);
    return { blocks, shadowRoots };
  }

  const SVG_SRC_RE = /(?:^data:image\/svg|\.svg(?:$|\?|#))/i;
  const IMG_CHROME_ANCESTORS = new Set(["NAV", "HEADER", "FOOTER"]);

  function collectCandidateImages(startNode, { maxImages = 80 } = {}) {
    const images = [];
    const seen = new Set();

    const visit = (node, inChrome) => {
      if (!node || images.length >= maxImages) return;
      if (node.nodeType === 9 || node.nodeType === 11) {
        for (const ch of (node.children || [])) visit(ch, inChrome);
        return;
      }
      if (node.nodeType !== 1 || node.id === "lingopage-extension-host") return;
      if (node.hasAttribute?.("hidden") || node.getAttribute?.("aria-hidden") === "true" || node.hasAttribute?.("data-lp-ignore")) return;

      const tag = node.tagName;
      if (NON_VISIBLE_TAGS.has(tag)) return;
      const nextInChrome = inChrome || IMG_CHROME_ANCESTORS.has(tag);

      if (tag === "IMG") {
        if (!nextInChrome && !seen.has(node) && node.getAttribute?.("role") !== "presentation") {
          const src = String(node.currentSrc || node.getAttribute?.("src") || "").trim();
          if (src && !SVG_SRC_RE.test(src)) {
            seen.add(node);
            images.push(node);
          }
        }
        return;
      }

      if (node.shadowRoot?.mode === "open") visit(node.shadowRoot, nextInChrome);
      for (const ch of (node.children || [])) visit(ch, nextInChrome);
    };

    visit(startNode, false);
    return images;
  }

  const api = Object.freeze({
    SKIP_TAGS,
    isElementSkipped,
    isInteractiveControl,
    findLeafTextGroup,
    classifyBlock,
    serializeElement,
    renderTranslatedFragment,
    collectCandidateBlocks,
    collectCandidateImages
  });

  globalThis.LingoPageDom = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
