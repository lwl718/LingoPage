importScripts(
  "shared.js",
  "core/language-detect.js",
  "core/protocol.js",
  "core/scheduler.js"
);

const Shared = globalThis.LingoPageShared;
const Protocol = globalThis.LingoPageProtocol;
const Scheduler = globalThis.LingoPageScheduler;

const {
  SECRET_STORAGE_KEY,
  SESSION_CACHE_KEY,
  SESSION_PENDING_PERM_KEY,
  DYNAMIC_AUTO_SCRIPT_ID,
  DYNAMIC_ALL_BALL_SCRIPT_ID,
  DEFAULT_PUBLIC_SETTINGS,
  PUBLIC_SETTING_KEYS,
  CACHE_AFFECTING_KEYS,
  normalizeHostname,
  toDomainMatchPatterns,
  isKeyOptionalEndpoint,
  sanitizePublicSettings,
  validateSettings,
  isSettingsReady,
  buildConfigFingerprint
} = Shared;

const L1_CACHE_LIMIT = 2500;
const IMAGE_CACHE_LIMIT = 120;
const IMAGE_MAX_SIDE = 1280;
const IMAGE_MAX_BYTES = 14 * 1024 * 1024;
const IMAGE_TIMEOUT_MS = 60000;
const SESSION_ENTRY_MAX_CHARS = 6000;
const SESSION_TOTAL_MAX_CHARS = 3500000; // Well under Chrome's 10MB session cap.
const SESSION_FLUSH_DELAY_MS = 600;
const FIRST_BYTE_TIMEOUT_MS = 45000;
const STREAM_IDLE_TIMEOUT_MS = 30000;
const MAX_HTTP_RETRIES = 2;
const INJECTABLE_URL_RE = /^https?:/i;
const NO_RECEIVER_RE = /Receiving end does not exist|Could not establish connection/i;

const CONTENT_SCRIPT_FILES = [
  "shared.js",
  "core/language-detect.js",
  "core/protocol.js",
  "core/dom-scanner.js",
  "core/scheduler.js",
  "content.js"
];

const TAB_ACTION_MESSAGES = {
  TOGGLE: "LP_TOGGLE_TRANSLATE",
  SET_MODE: "LP_SET_MODE",
  RETRANSLATE: "LP_RETRANSLATE",
  RETRY_FAILED: "LP_RETRY_FAILED"
};

const PRIVILEGED_MESSAGE_TYPES = new Set([
  "GET_FULL_SETTINGS",
  "SAVE_SETTINGS",
  "TEST_CONNECTION",
  "STAGE_PERMISSION_INTENT",
  "APPLY_PENDING_PERMISSION_INTENT",
  "CLEAR_SESSION_CACHE",
  "TAB_ACTION"
]);

const cache = new Map();
const imageCache = new Map();
const imageInflight = new Map();
const semaphore = new Scheduler.GlobalSemaphore(DEFAULT_PUBLIC_SETTINGS.concurrency);
const imageSemaphore = new Scheduler.GlobalSemaphore(2);
const coordinator = new Scheduler.BatchInflightCoordinator();

let statePromise = null;
let cacheGeneration = 0;
let lastRequestFingerprint = null;
let sessionHydrated = false;
let sessionHydratePromise = null;
let sessionFlushTimer = null;
let pageCssTextCache = null;

chrome.storage?.session?.setAccessLevel?.({ accessLevel: "TRUSTED_CONTEXTS" }).catch(() => {});

function createAbortError() {
  const err = new Error("Aborted");
  err.name = "AbortError";
  return err;
}

function isExtensionPageSender(sender) {
  if (!sender || sender.id !== chrome.runtime.id) return false;
  if (typeof sender.url !== "string" || !sender.url.startsWith(chrome.runtime.getURL(""))) return false;
  return !sender.tab || sender.frameId === 0;
}

function requestFingerprintOf(pub, apiKey) {
  return JSON.stringify([buildConfigFingerprint(pub), Boolean(apiKey), apiKey ? Shared.hashStringFnv1a(apiKey) : "0"]);
}

function invalidateCacheAndInflight() {
  cacheGeneration += 1;
  cache.clear();
  imageCache.clear();
  coordinator.clearAll("设置已更新，请重新翻译");
  if (sessionFlushTimer) {
    clearTimeout(sessionFlushTimer);
    sessionFlushTimer = null;
  }
  sessionHydrated = true;
  sessionHydratePromise = null;
  chrome.storage?.session?.remove(SESSION_CACHE_KEY).catch(() => {});
}

async function ensureSessionCacheHydrated() {
  if (sessionHydrated || !chrome.storage?.session) {
    sessionHydrated = true;
    return;
  }
  if (!sessionHydratePromise) {
    const startGen = cacheGeneration;
    sessionHydratePromise = chrome.storage.session.get(SESSION_CACHE_KEY)
      .then((stored) => {
        if (startGen !== cacheGeneration) return;
        const entries = stored?.[SESSION_CACHE_KEY];
        if (Array.isArray(entries)) {
          for (const item of entries) {
            if (!Array.isArray(item) || item.length !== 2) continue;
            const [k, v] = item;
            if (typeof k !== "string" || typeof v !== "string" || cache.has(k)) continue;
            cache.set(k, v);
            if (cache.size > L1_CACHE_LIMIT) cache.delete(cache.keys().next().value);
          }
        }
        sessionHydrated = true;
      })
      .catch(() => { sessionHydrated = true; })
      .finally(() => { sessionHydratePromise = null; });
  }
  await sessionHydratePromise;
}

function scheduleSessionCacheFlush() {
  if (!chrome.storage?.session) return;
  if (sessionFlushTimer) clearTimeout(sessionFlushTimer);
  const expectedGen = cacheGeneration;
  sessionFlushTimer = setTimeout(() => {
    sessionFlushTimer = null;
    flushSessionCache(expectedGen).catch(() => {});
  }, SESSION_FLUSH_DELAY_MS);
}

async function flushSessionCache(expectedGen) {
  if (expectedGen !== cacheGeneration || !chrome.storage?.session) return;
  const allEntries = Array.from(cache.entries());
  const kept = [];
  let totalChars = 0;

  for (let i = allEntries.length - 1; i >= 0; i -= 1) {
    const [k, v] = allEntries[i];
    const size = k.length + v.length;
    if (size > SESSION_ENTRY_MAX_CHARS) continue;
    if (totalChars + size > SESSION_TOTAL_MAX_CHARS) break;
    kept.push([k, v]);
    totalChars += size;
  }
  kept.reverse();

  try {
    await chrome.storage.session.set({ [SESSION_CACHE_KEY]: kept });
  } catch {
    const trimmed = kept.slice(-Math.max(20, Math.floor(kept.length / 2)));
    await chrome.storage.session.set({ [SESSION_CACHE_KEY]: trimmed }).catch(() => {});
  }
}

function setCacheEntry(cacheKey, translation, generation) {
  if (generation !== cacheGeneration) return;
  cache.delete(cacheKey);
  cache.set(cacheKey, translation);
  while (cache.size > L1_CACHE_LIMIT) cache.delete(cache.keys().next().value);
  scheduleSessionCacheFlush();
}

async function getFullState() {
  if (!statePromise) {
    const loading = chrome.storage.local.get([...PUBLIC_SETTING_KEYS, SECRET_STORAGE_KEY])
      .then((stored) => {
        const publicSettings = sanitizePublicSettings({ ...DEFAULT_PUBLIC_SETTINGS, ...stored });
        const apiKey = typeof stored?.[SECRET_STORAGE_KEY]?.apiKey === "string"
          ? stored[SECRET_STORAGE_KEY].apiKey.trim()
          : "";
        semaphore.setLimit(publicSettings.concurrency);
        if (lastRequestFingerprint === null) {
          lastRequestFingerprint = requestFingerprintOf(publicSettings, apiKey);
        }
        return { publicSettings, apiKey };
      })
      .catch((error) => {
        if (statePromise === loading) statePromise = null;
        throw error;
      });
    statePromise = loading;
  }
  const state = await statePromise;
  return {
    publicSettings: {
      ...state.publicSettings,
      autoTranslateDomains: [...state.publicSettings.autoTranslateDomains],
      blockedDomains: [...state.publicSettings.blockedDomains]
    },
    apiKey: state.apiKey
  };
}

async function saveFullSettings(nextPublic = {}, nextApiKey) {
  const current = await getFullState();
  const mergedPublicRaw = {
    ...current.publicSettings,
    ...(nextPublic && typeof nextPublic === "object" ? nextPublic : {})
  };
  const resolvedApiKey = nextApiKey === undefined ? current.apiKey : String(nextApiKey || "").trim();

  validateSettings(mergedPublicRaw, resolvedApiKey);
  const cleanPublic = sanitizePublicSettings(mergedPublicRaw);

  const prevFp = requestFingerprintOf(current.publicSettings, current.apiKey);
  const nextFp = requestFingerprintOf(cleanPublic, resolvedApiKey);

  await chrome.storage.local.set({ ...cleanPublic, [SECRET_STORAGE_KEY]: { apiKey: resolvedApiKey } });

  statePromise = Promise.resolve({ publicSettings: cleanPublic, apiKey: resolvedApiKey });
  semaphore.setLimit(cleanPublic.concurrency);
  lastRequestFingerprint = nextFp;
  if (prevFp !== nextFp) invalidateCacheAndInflight();

  await syncDynamicContentScripts(cleanPublic);
  return { settings: cleanPublic, hasApiKey: Boolean(resolvedApiKey) };
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  const touchedPublic = Object.keys(changes).some((k) => PUBLIC_SETTING_KEYS.includes(k));
  const touchedSecret = Boolean(changes[SECRET_STORAGE_KEY]);
  if (!touchedPublic && !touchedSecret) return;

  statePromise = null;
  const affectsCache = touchedSecret || CACHE_AFFECTING_KEYS.some(
    (k) => changes[k] && JSON.stringify(changes[k].oldValue) !== JSON.stringify(changes[k].newValue)
  );

  getFullState()
    .then((latest) => {
      semaphore.setLimit(latest.publicSettings.concurrency);
      const nextFp = requestFingerprintOf(latest.publicSettings, latest.apiKey);
      if (affectsCache && (lastRequestFingerprint === null || nextFp !== lastRequestFingerprint)) {
        invalidateCacheAndInflight();
      }
      lastRequestFingerprint = nextFp;
    })
    .catch(() => {
      if (affectsCache) invalidateCacheAndInflight();
    });
});

async function hasHostPermissionForPatterns(patterns) {
  if (!patterns?.length) return false;
  return chrome.permissions.contains({ origins: patterns }).catch(() => false);
}

async function syncDynamicContentScripts(settingsOverride) {
  if (!chrome.scripting?.registerContentScripts) return;
  const pub = settingsOverride || (await getFullState()).publicSettings;

  await chrome.scripting.unregisterContentScripts({
    ids: [DYNAMIC_AUTO_SCRIPT_ID, DYNAMIC_ALL_BALL_SCRIPT_ID]
  }).catch(() => {});

  const excludeMatches = pub.blockedDomains.flatMap((d) => toDomainMatchPatterns(d));
  const register = (id, matches) => chrome.scripting.registerContentScripts([{
    id,
    matches,
    excludeMatches: excludeMatches.length ? excludeMatches : undefined,
    js: CONTENT_SCRIPT_FILES,
    css: ["page-inject.css"],
    runAt: "document_idle",
    persistAcrossSessions: true
  }]);

  // Optional global floating ball mode (only when user explicitly granted <all_urls>).
  if (pub.alwaysShowFloatingBall && await hasHostPermissionForPatterns(["<all_urls>"])) {
    try {
      await register(DYNAMIC_ALL_BALL_SCRIPT_ID, ["<all_urls>"]);
      return;
    } catch {}
  }

  // Per-domain auto-translate registration (minimal host permissions).
  if (pub.autoTranslateDomains.length > 0) {
    const allowedMatches = [];
    for (const domain of pub.autoTranslateDomains) {
      const patterns = toDomainMatchPatterns(domain);
      if (patterns.length && await hasHostPermissionForPatterns(patterns)) {
        allowedMatches.push(...patterns);
      }
    }
    if (allowedMatches.length > 0) {
      await register(DYNAMIC_AUTO_SCRIPT_ID, allowedMatches).catch(() => {});
    }
  }
}

// NB6: Handle pending permission intents in SW so closing popup during Chrome's prompt never loses follow-up save.
async function processPendingPermissionIntent() {
  if (!chrome.storage?.session) return { applied: false };
  const stored = await chrome.storage.session.get(SESSION_PENDING_PERM_KEY).catch(() => ({}));
  const intent = stored?.[SESSION_PENDING_PERM_KEY];
  if (!intent || typeof intent !== "object") return { applied: false };

  if (Date.now() - Number(intent.createdAt || 0) > 120000) {
    await chrome.storage.session.remove(SESSION_PENDING_PERM_KEY).catch(() => {});
    return { applied: false };
  }

  const origins = Array.isArray(intent.origins) ? intent.origins : [];
  if (origins.length && !(await hasHostPermissionForPatterns(origins))) {
    return { applied: false };
  }

  await chrome.storage.session.remove(SESSION_PENDING_PERM_KEY).catch(() => {});

  if (intent.kind === "ENABLE_AUTO_DOMAIN") {
    const host = normalizeHostname(intent.hostname);
    if (!host) return { applied: false };
    const { publicSettings } = await getFullState();
    const autoSet = new Set(publicSettings.autoTranslateDomains);
    const blockSet = new Set(publicSettings.blockedDomains);
    autoSet.add(host);
    blockSet.delete(host);
    await saveFullSettings({
      autoTranslateDomains: Array.from(autoSet),
      blockedDomains: Array.from(blockSet)
    });
    return { applied: true, kind: intent.kind, hostname: host };
  }

  if (intent.kind === "SAVE_SETTINGS_AFTER_PERM") {
    await saveFullSettings(intent.publicSettings || {}, intent.apiKey);
    return { applied: true, kind: intent.kind };
  }

  return { applied: false };
}

chrome.permissions?.onAdded?.addListener(() => {
  processPendingPermissionIntent().then(() => syncDynamicContentScripts()).catch(() => {});
});
chrome.permissions?.onRemoved?.addListener(() => {
  syncDynamicContentScripts().catch(() => {});
});

chrome.runtime.onInstalled.addListener(async () => {
  try {
    const stored = await chrome.storage.local.get([...PUBLIC_SETTING_KEYS, SECRET_STORAGE_KEY]);
    const missing = {};
    for (const [k, v] of Object.entries(DEFAULT_PUBLIC_SETTINGS)) {
      if (stored[k] === undefined) missing[k] = v;
    }
    if (stored[SECRET_STORAGE_KEY] === undefined) missing[SECRET_STORAGE_KEY] = { apiKey: "" };
    if (Object.keys(missing).length) await chrome.storage.local.set(missing);
  } catch {}

  try {
    chrome.contextMenus.removeAll(() => {
      void chrome.runtime.lastError;
      const items = [
        ["lingopage-toggle", "LingoPage：全屏翻译 / 还原原文", ["page", "frame"]],
        ["lingopage-cycle-mode", "LingoPage：切换双语 / 仅译文模式", ["page", "frame"]],
        ["lingopage-translate-image", "LingoPage：翻译此图片", ["image"]]
      ];
      for (const [id, title, contexts] of items) {
        chrome.contextMenus.create({ id, title, contexts }, () => { void chrome.runtime.lastError; });
      }
    });
  } catch {}

  await syncDynamicContentScripts().catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  syncDynamicContentScripts().catch(() => {});
});

async function getPageInjectCssText() {
  if (pageCssTextCache !== null) return pageCssTextCache;
  try {
    pageCssTextCache = await (await fetch(chrome.runtime.getURL("page-inject.css"))).text();
  } catch {
    pageCssTextCache = "";
  }
  return pageCssTextCache;
}

async function ensureContentInjected(tab) {
  if (!tab?.id) throw new Error("未找到活动标签页");
  if (tab.url && !INJECTABLE_URL_RE.test(tab.url)) {
    throw new Error("当前浏览器内部页、本地文件或 PDF 页面不支持注入翻译脚本");
  }

  try {
    const pong = await chrome.tabs.sendMessage(tab.id, { type: "LP_PING" });
    if (pong?.ok) return true;
  } catch (error) {
    if (!NO_RECEIVER_RE.test(String(error?.message || error))) {
      throw new Error("当前页面不允许运行扩展脚本");
    }
  }

  await chrome.scripting.insertCSS({ target: { tabId: tab.id }, files: ["page-inject.css"] }).catch(() => {});
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: CONTENT_SCRIPT_FILES });
  } catch {
    throw new Error("当前页面受浏览器保护（如应用商店、系统页或 PDF），无法全屏翻译");
  }
  return true;
}

async function sendTabCommand(tab, message) {
  await ensureContentInjected(tab);
  return chrome.tabs.sendMessage(tab.id, message);
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab?.id) return;
  if (info.menuItemId === "lingopage-translate-image") {
    sendTabCommand(tab, { type: "LP_TRANSLATE_IMAGE_URL", srcUrl: info.srcUrl || "" }).catch(() => {});
    return;
  }
  const type = info.menuItemId === "lingopage-toggle"
    ? "LP_TOGGLE_TRANSLATE"
    : info.menuItemId === "lingopage-cycle-mode" ? "LP_CYCLE_MODE" : "";
  if (type) sendTabCommand(tab, { type }).catch(() => {});
});

chrome.commands.onCommand.addListener(async (command) => {
  const type = command === "toggle-page-translate"
    ? "LP_TOGGLE_TRANSLATE"
    : command === "cycle-display-mode" ? "LP_CYCLE_MODE" : "";
  if (!type) return;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id) await sendTabCommand(tab, { type });
  } catch {}
});

function userFacingError(error) {
  const msg = String(error?.message || error || "未知错误").trim();
  if (/Failed to fetch|NetworkError/i.test(msg)) {
    return "网络连接失败或缺少该 API 域名的主机权限，请检查网络、代理或重新保存配置授权";
  }
  return msg || "请求失败";
}

async function testConnectionDraft(draftRaw = {}) {
  const raw = draftRaw && typeof draftRaw === "object" ? draftRaw : {};
  const draftPublic = sanitizePublicSettings({ ...DEFAULT_PUBLIC_SETTINGS, ...raw, stream: false });
  // Strictly use caller draft apiKey so an empty draft never inherits saved secrets.
  const draftApiKey = typeof raw.apiKey === "string" ? raw.apiKey.trim() : "";

  validateSettings(draftPublic, draftApiKey);
  if (!draftApiKey && !isKeyOptionalEndpoint(draftPublic.endpoint, draftPublic.provider)) {
    throw new Error("请先填写 API 密钥");
  }

  const expectedMap = new Map([[0, "Hello world"]]);
  const received = new Map();
  await executeSingleApiRequest({
    items: [{ i: 0, s: "Hello world" }],
    publicSettings: { ...draftPublic, sourceLanguage: "en", targetLanguage: "zh-CN", stream: false },
    apiKey: draftApiKey,
    signal: new AbortController().signal,
    onItem: (item) => {
      const check = Protocol.validateBatchItem({
        index: item.i,
        translation: item.t,
        expectedItemsMap: expectedMap,
        targetLanguage: "zh-CN"
      });
      if (check.ok) received.set(check.index, check.translation);
    }
  });

  const sample = received.get(0);
  if (!sample) throw new Error("接口返回成功，但未能解析出符合协议的译文");
  return { sample, model: draftPublic.model };
}

async function executeSingleApiRequest({ items, publicSettings, apiKey, signal, onItem, onThinking }) {
  const systemPrompt = Protocol.buildSystemPrompt(publicSettings);
  const userContent = Protocol.buildUserPayload(items);

  const attemptFetch = async (useStream) => {
    const internalController = new AbortController();
    let timedOut = false;
    let timeoutId = null;

    const armTimeout = (ms) => {
      if (timeoutId) clearTimeout(timeoutId);
      timeoutId = setTimeout(() => {
        timedOut = true;
        internalController.abort();
      }, ms);
    };

    const onExternalAbort = () => internalController.abort();
    if (signal) {
      if (signal.aborted) throw createAbortError();
      signal.addEventListener("abort", onExternalAbort, { once: true });
    }

    const headers = { "Content-Type": "application/json" };
    if (useStream) headers.Accept = "text/event-stream, application/json";
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    // B6: Never send response_format: json_object (conflicts with multi-object streaming JSONL).
    const body = {
      model: publicSettings.model,
      temperature: publicSettings.temperature,
      stream: Boolean(useStream),
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userContent }
      ]
    };

    armTimeout(FIRST_BYTE_TIMEOUT_MS);

    try {
      const response = await fetch(publicSettings.endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: internalController.signal
      });
      const contentType = String(response.headers.get("content-type") || "").toLowerCase();

      if (!response.ok) {
        const retryAfterMs = Scheduler.parseRetryAfterMs(response.headers.get("retry-after"));
        const rawErr = await response.text().catch(() => "");
        let errData = {};
        try { errData = rawErr ? JSON.parse(rawErr) : {}; } catch {}
        const err = new Error(`API 请求失败：${errData?.error?.message || errData?.message || `HTTP ${response.status}`}`);
        err.httpStatus = response.status;
        err.retryAfterMs = retryAfterMs;
        throw err;
      }

      if (useStream && response.body && !contentType.includes("application/json")) {
        await Protocol.consumeSseBatchStream(response.body, {
          resetTimeout: () => armTimeout(STREAM_IDLE_TIMEOUT_MS),
          onItem,
          onThinking
        });
        return;
      }

      // Non-streaming JSON response (or proxy ignoring stream:true).
      const raw = await response.text();
      let data;
      try { data = raw ? JSON.parse(raw) : {}; } catch {
        throw new Error(`API 返回了无法解析的内容（HTTP ${response.status}）`);
      }
      if (data?.error?.message) throw new Error(`API 请求失败：${data.error.message}`);
      const content = Protocol.stripThinkFinal(Protocol.extractFinalContent(data));
      if (!content) throw new Error("API 没有返回翻译内容");
      Protocol.createBraceBalancedJsonExtractor((item) => onItem?.(item)).push(content);
    } catch (error) {
      if (error?.name === "AbortError" && timedOut) {
        throw new Error("请求超时，请检查网络或模型响应速度");
      }
      throw error;
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      if (signal) signal.removeEventListener("abort", onExternalAbort);
    }
  };

  try {
    await attemptFetch(Boolean(publicSettings.stream));
  } catch (error) {
    if (
      publicSettings.stream &&
      error?.httpStatus === 400 &&
      /stream/i.test(String(error?.message || "")) &&
      !signal?.aborted
    ) {
      await attemptFetch(false);
      return;
    }
    throw error;
  }
}

async function runQueuedApiAttempt({ items, publicSettings, apiKey, priority, signal, onItem }) {
  let lastError = null;
  for (let attempt = 0; attempt <= MAX_HTTP_RETRIES; attempt += 1) {
    if (signal?.aborted) throw createAbortError();

    const release = await semaphore.acquire({ priority, signal });
    try {
      await executeSingleApiRequest({ items, publicSettings, apiKey, signal, onItem });
      return;
    } catch (error) {
      lastError = error;
      if (signal?.aborted || error?.name === "AbortError") throw error;
      const status = error?.httpStatus || 0;
      if ((status === 429 || (status >= 500 && status <= 504)) && attempt < MAX_HTTP_RETRIES) {
        semaphore.pauseFor(error.retryAfterMs || Scheduler.computeBackoffMs(attempt));
        continue;
      }
      throw error;
    } finally {
      release();
    }
  }
  if (lastError) throw lastError;
}

// Execute a registered uncached batch with streaming delivery + B6 grouped-then-single recovery.
async function processUncachedBatch({ batchId, signal, workItems, publicSettings, apiKey, priority, generation }) {
  const resolvedKeys = new Set();

  const runSubset = async (subset) => {
    if (subset.length === 0 || signal.aborted) return;
    const expectedMap = new Map();
    const indexToWork = new Map();
    const payloadItems = subset.map((w, idx) => {
      expectedMap.set(idx, w.text);
      indexToWork.set(idx, w);
      return { i: idx, s: w.text };
    });

    await runQueuedApiAttempt({
      items: payloadItems,
      publicSettings,
      apiKey,
      priority,
      signal,
      onItem: (rawItem) => {
        const checked = Protocol.validateBatchItem({
          index: rawItem.i,
          translation: rawItem.t,
          expectedItemsMap: expectedMap,
          targetLanguage: publicSettings.targetLanguage
        });
        if (!checked.ok) return;
        const work = indexToWork.get(checked.index);
        if (!work || resolvedKeys.has(work.cacheKey)) return;

        resolvedKeys.add(work.cacheKey);
        // NB5: Always cache streamed translations even if some subscribers unsubscribed.
        setCacheEntry(work.cacheKey, checked.translation, generation);
        coordinator.resolveSegment(work.cacheKey, {
          translation: checked.translation,
          cached: false,
          placeholdersIntact: checked.placeholdersIntact,
          model: publicSettings.model
        });
      }
    });
  };

  try {
    await runSubset(workItems);

    const missingAfterPrimary = workItems.filter((w) => !resolvedKeys.has(w.cacheKey));
    if (missingAfterPrimary.length > 0 && workItems.length > 1 && !signal.aborted) {
      try { await runSubset(missingAfterPrimary); } catch (err) {
        if (signal.aborted || err?.name === "AbortError") throw err;
      }
    }

    const stillMissing = workItems.filter((w) => !resolvedKeys.has(w.cacheKey));
    if (stillMissing.length > 0 && stillMissing.length <= 3 && !signal.aborted) {
      for (const item of stillMissing) {
        if (signal.aborted) break;
        try { await runSubset([item]); } catch (err) {
          if (signal.aborted || err?.name === "AbortError") break;
        }
      }
    }

    coordinator.finishBatch(batchId, "模型未返回该段合格译文，可点击重试");
  } catch (error) {
    coordinator.finishBatch(batchId, (signal.aborted || error?.name === "AbortError") ? "已取消" : userFacingError(error));
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "lingopage-stream") return;
  const tabId = port.sender?.tab?.id ?? 0;
  const portSubPrefix = `p${tabId}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const activeSubIds = new Set();
  let disconnected = false;

  const cleanupPortSubs = () => {
    for (const subId of activeSubIds) coordinator.unsubscribe(subId);
    activeSubIds.clear();
  };

  const safePost = (msg) => {
    if (disconnected) return;
    try {
      port.postMessage(msg);
    } catch {
      disconnected = true;
      cleanupPortSubs();
    }
  };

  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    disconnected = true;
    cleanupPortSubs();
  });

  port.onMessage.addListener(async (msg) => {
    if (disconnected || !msg || typeof msg.type !== "string") return;
    if (msg.type === "PING") { safePost({ type: "PONG", ts: Date.now() }); return; }
    if (msg.type === "CANCEL_ALL") { cleanupPortSubs(); return; }
    if (msg.type !== "TRANSLATE_BATCH") return;

    const segments = Array.isArray(msg.segments) ? msg.segments : [];
    if (segments.length === 0) return;

    let state;
    try {
      state = await getFullState();
      validateSettings(state.publicSettings, state.apiKey);
      if (!state.apiKey && !isKeyOptionalEndpoint(state.publicSettings.endpoint, state.publicSettings.provider)) {
        throw new Error("请先在 LingoPage 设置中填写 API 密钥");
      }
    } catch (error) {
      const errText = userFacingError(error);
      for (const seg of segments) safePost({ type: "SEG_ERROR", segId: seg.segId, error: errText, fatalConfig: true });
      return;
    }

    await ensureSessionCacheHydrated();
    if (disconnected) return;

    const { publicSettings, apiKey } = state;
    const generation = cacheGeneration;
    const cfgFp = buildConfigFingerprint(publicSettings);
    const priority = msg.priority === "P0"
      ? (msg.isActiveTab ? "P0_ACTIVE" : "P0")
      : (msg.priority === "P2" ? "P2" : "P1");

    const toBatchMap = new Map();
    for (const seg of segments) {
      const segId = seg.segId;
      const text = String(seg.text || "").trim();
      if (!text) continue;

      const cacheKey = `${cfgFp}\u0000${text}`;
      const bypassCache = seg.bypassCache === true;

      if (!bypassCache && cache.has(cacheKey)) {
        const cachedTranslation = cache.get(cacheKey);
        cache.delete(cacheKey);
        cache.set(cacheKey, cachedTranslation);
        safePost({ type: "SEG_RESULT", segId, translation: cachedTranslation, cached: true, model: publicSettings.model });
        continue;
      }

      const subId = `${portSubPrefix}:${segId}`;
      activeSubIds.add(subId);
      const handler = {
        onResult: (res) => {
          activeSubIds.delete(subId);
          safePost({ type: "SEG_RESULT", segId, translation: res.translation, cached: Boolean(res.cached), model: res.model || publicSettings.model });
        },
        onError: (errText) => {
          activeSubIds.delete(subId);
          safePost({ type: "SEG_ERROR", segId, error: errText });
        }
      };

      if (!bypassCache && coordinator.subscribeExisting(cacheKey, subId, handler)) continue;

      let bucket = toBatchMap.get(cacheKey);
      if (!bucket) {
        bucket = { cacheKey, text, entries: [] };
        toBatchMap.set(cacheKey, bucket);
      }
      bucket.entries.push({ cacheKey, subId, handler });
    }

    if (toBatchMap.size === 0) return;

    const regEntries = [];
    const workItems = [];
    for (const bucket of toBatchMap.values()) {
      workItems.push({ cacheKey: bucket.cacheKey, text: bucket.text });
      for (const entry of bucket.entries) regEntries.push(entry);
    }

    const { batchId, signal } = coordinator.registerBatch(regEntries);
    processUncachedBatch({ batchId, signal, workItems, publicSettings, apiKey, priority, generation });
  });
});

async function blobToDataUrl(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const chunks = [];
  for (let i = 0; i < bytes.length; i += 0x8000) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
  }
  return `data:${blob.type || "image/jpeg"};base64,${btoa(chunks.join(""))}`;
}

async function bitmapToJpegDataUrl(bitmap, sx = 0, sy = 0, sw = bitmap.width, sh = bitmap.height) {
  try {
    const srcW = Math.max(1, Math.min(bitmap.width - sx, Math.round(sw)));
    const srcH = Math.max(1, Math.min(bitmap.height - sy, Math.round(sh)));
    const scale = Math.min(1, IMAGE_MAX_SIDE / Math.max(srcW, srcH));
    const dw = Math.max(1, Math.round(srcW * scale));
    const dh = Math.max(1, Math.round(srcH * scale));
    const canvas = new OffscreenCanvas(dw, dh);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(bitmap, sx, sy, srcW, srcH, 0, 0, dw, dh);
    const outBlob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.84 });
    return await blobToDataUrl(outBlob);
  } finally {
    try { bitmap.close(); } catch {}
  }
}

async function fetchImageAsDataUrl(url) {
  const controller = new AbortController();
  const tid = setTimeout(() => controller.abort(), 12000);
  try {
    const resp = await fetch(url, { credentials: "omit", cache: "force-cache", signal: controller.signal });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const blob = await resp.blob();
    if (!blob.size || blob.size > IMAGE_MAX_BYTES) throw new Error("图片过大或为空");
    if (blob.type && (!blob.type.startsWith("image/") || blob.type.includes("svg"))) {
      throw new Error("非位图图片格式");
    }
    if (typeof createImageBitmap === "function" && typeof OffscreenCanvas === "function") {
      const bitmap = await createImageBitmap(blob);
      return await bitmapToJpegDataUrl(bitmap);
    }
    return await blobToDataUrl(blob);
  } finally {
    clearTimeout(tid);
  }
}

async function captureCroppedImageDataUrl(rectInfo, windowId) {
  if (windowId === undefined || !rectInfo || !chrome.tabs?.captureVisibleTab) return null;
  const { left, top, width, height, vw, vh, dpr = 1 } = rectInfo;
  if (!(width > 0 && height > 0 && vw > 0 && vh > 0)) return null;

  const visLeft = Math.max(0, left);
  const visTop = Math.max(0, top);
  const visRight = Math.min(vw, left + width);
  const visBottom = Math.min(vh, top + height);
  const visW = visRight - visLeft;
  const visH = visBottom - visTop;
  if (visW < 60 || visH < 40) return null;

  const shotDataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: "jpeg", quality: 92 });
  const shotBlob = await (await fetch(shotDataUrl)).blob();
  const bitmap = await createImageBitmap(shotBlob);
  const sx = Math.max(0, Math.round(visLeft * dpr));
  const sy = Math.max(0, Math.round(visTop * dpr));
  const dataUrl = await bitmapToJpegDataUrl(bitmap, sx, sy, visW * dpr, visH * dpr);
  return {
    dataUrl,
    cropNorm: {
      x: (visLeft - left) / width,
      y: (visTop - top) / height,
      w: visW / width,
      h: visH / height
    }
  };
}

async function acquireImageForVision(imageUrl, rectInfo, sender) {
  const url = String(imageUrl || "").trim();
  const fullNorm = { x: 0, y: 0, w: 1, h: 1 };

  if (url.startsWith("data:image/")) {
    try {
      const blob = await (await fetch(url)).blob();
      if (blob.size <= IMAGE_MAX_BYTES && typeof createImageBitmap === "function" && typeof OffscreenCanvas === "function") {
        const bitmap = await createImageBitmap(blob);
        return { dataUrl: await bitmapToJpegDataUrl(bitmap), cropNorm: fullNorm, isFull: true };
      }
      return { dataUrl: url, cropNorm: fullNorm, isFull: true };
    } catch {}
  }

  // Tier 1: Direct SW fetch + OffscreenCanvas resize (full resolution, works even when partially off-screen).
  if (/^https?:/i.test(url)) {
    try {
      const dataUrl = await fetchImageAsDataUrl(url);
      return { dataUrl, cropNorm: fullNorm, isFull: true };
    } catch {}
  }

  // Tier 2: Visible tab capture crop (zero CDN CORS/host-permission issues, works for blob:/auth images).
  try {
    const cropped = await captureCroppedImageDataUrl(rectInfo, sender?.tab?.windowId);
    if (cropped) {
      const isFull = cropped.cropNorm.w >= 0.96 && cropped.cropNorm.h >= 0.96;
      return { ...cropped, isFull };
    }
  } catch {}

  // Tier 3: Public HTTPS URL pass-through to the Vision API directly.
  if (/^https:\/\//i.test(url) && !isKeyOptionalEndpoint(url, "custom")) {
    return { dataUrl: url, cropNorm: fullNorm, isFull: true };
  }

  throw new Error("无法读取该图片（受跨域限制且不在可视区域内），请滚动至图片完整显示后重试");
}

function remapCroppedBlocks(blocks, cropNorm) {
  if (!blocks?.length || (cropNorm.w >= 0.999 && cropNorm.h >= 0.999)) return blocks;
  const clamp = (v) => Math.max(0, Math.min(1000, Math.round(v)));
  return blocks.map((blk) => {
    const [ymin, xmin, ymax, xmax] = blk.b;
    return {
      ...blk,
      b: [
        clamp((cropNorm.y + (ymin / 1000) * cropNorm.h) * 1000),
        clamp((cropNorm.x + (xmin / 1000) * cropNorm.w) * 1000),
        clamp((cropNorm.y + (ymax / 1000) * cropNorm.h) * 1000),
        clamp((cropNorm.x + (xmax / 1000) * cropNorm.w) * 1000)
      ]
    };
  });
}

async function translateImageRequest({ imageUrl, rectInfo, bypassCache = false, priority = "P0" }, sender) {
  const state = await getFullState();
  const { publicSettings, apiKey } = state;
  validateSettings(publicSettings, apiKey);
  if (!apiKey && !isKeyOptionalEndpoint(publicSettings.endpoint, publicSettings.provider)) {
    throw new Error("请先在 LingoPage 设置中填写 API 密钥");
  }

  const visionModel = Shared.resolveVisionModel(publicSettings);
  const generation = cacheGeneration;
  const url = String(imageUrl || "").trim();
  const imgFp = `${buildConfigFingerprint(publicSettings)}|v:${visionModel}`;
  const cacheKey = url ? `${imgFp}\u0000${url}` : "";

  if (cacheKey && !bypassCache && imageCache.has(cacheKey)) {
    const hit = imageCache.get(cacheKey);
    imageCache.delete(cacheKey);
    imageCache.set(cacheKey, hit);
    return { ok: true, ...hit, cached: true };
  }

  if (cacheKey && !bypassCache && imageInflight.has(cacheKey)) {
    return imageInflight.get(cacheKey);
  }

  const runTask = (async () => {
    const acquired = await acquireImageForVision(url, rectInfo, sender);
    const release = await imageSemaphore.acquire({ priority: priority === "P2" ? "P2" : "P0_ACTIVE" });
    const controller = new AbortController();
    const tid = setTimeout(() => controller.abort(), IMAGE_TIMEOUT_MS);

    try {
      const headers = { "Content-Type": "application/json" };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

      const body = {
        model: visionModel,
        temperature: Math.min(0.2, publicSettings.temperature),
        stream: false,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: Protocol.buildImageTranslationPrompt(publicSettings) },
              { type: "image_url", image_url: { url: acquired.dataUrl } }
            ]
          }
        ]
      };

      const response = await fetch(publicSettings.endpoint, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: controller.signal
      });

      const rawText = await response.text().catch(() => "");
      let data = {};
      try { data = rawText ? JSON.parse(rawText) : {}; } catch {}

      if (!response.ok) {
        const detail = data?.error?.message || data?.message || `HTTP ${response.status}`;
        if ((response.status === 400 || response.status === 422) && /image|vision|multimodal|content|type/i.test(detail)) {
          throw new Error(`当前模型（${visionModel}）暂不支持图片识别，请在设置中将「图片视觉模型」设为支持视觉的模型（如 deepseek-flash）`);
        }
        throw new Error(`图片翻译失败：${detail}`);
      }

      if (data?.error?.message) throw new Error(`图片翻译失败：${data.error.message}`);
      const content = Protocol.extractFinalContent(data);
      const parsed = Protocol.parseImageTranslationResponse(content);
      const result = {
        ...parsed,
        blocks: remapCroppedBlocks(parsed.blocks, acquired.cropNorm),
        model: visionModel
      };

      if (cacheKey && acquired.isFull && generation === cacheGeneration) {
        imageCache.delete(cacheKey);
        imageCache.set(cacheKey, result);
        while (imageCache.size > IMAGE_CACHE_LIMIT) imageCache.delete(imageCache.keys().next().value);
      }

      return { ok: true, ...result, cached: false };
    } catch (error) {
      if (error?.name === "AbortError") throw new Error("图片翻译超时，请稍后重试");
      throw error;
    } finally {
      clearTimeout(tid);
      release();
    }
  })();

  if (cacheKey) {
    imageInflight.set(cacheKey, runTask);
    runTask.finally(() => {
      if (imageInflight.get(cacheKey) === runTask) imageInflight.delete(cacheKey);
    }).catch(() => {});
  }
  return runTask;
}

async function emptyTabStatus(injectable, hostname) {
  return {
    ok: true,
    injectable,
    hostname,
    active: false,
    displayMode: (await getFullState()).publicSettings.displayMode,
    stats: { total: 0, translated: 0, pending: 0, failed: 0, cached: 0 }
  };
}

async function handleTabAction(message) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) throw new Error("未找到活动标签页");

  if (message.action === "STATUS") {
    if (!tab.url || !INJECTABLE_URL_RE.test(tab.url)) return emptyTabStatus(false, "");
    let hostname = "";
    try { hostname = normalizeHostname(new URL(tab.url).hostname); } catch {}
    try {
      const res = await chrome.tabs.sendMessage(tab.id, { type: "LP_GET_STATUS" });
      return { ok: true, injectable: true, hostname, ...res };
    } catch {
      return emptyTabStatus(true, hostname);
    }
  }

  const targetType = TAB_ACTION_MESSAGES[message.action];
  if (!targetType) throw new Error("未知标签页指令");
  const payload = message.action === "SET_MODE"
    ? { type: targetType, displayMode: message.displayMode }
    : { type: targetType };
  return { ok: true, ...(await sendTabCommand(tab, payload)) };
}

function replyAsync(sendResponse, fn) {
  Promise.resolve().then(fn)
    .then((res) => sendResponse(res))
    .catch((error) => sendResponse({ ok: false, error: userFacingError(error) }));
  return true;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== "string") return false;
  if (PRIVILEGED_MESSAGE_TYPES.has(message.type) && !isExtensionPageSender(sender)) {
    sendResponse({ ok: false, error: "无权从网页执行该扩展操作" });
    return false;
  }

  switch (message.type) {
    case "GET_PUBLIC_SETTINGS":
      return replyAsync(sendResponse, async () => {
        const { publicSettings, apiKey } = await getFullState();
        return { ok: true, settings: publicSettings, ready: isSettingsReady(publicSettings, Boolean(apiKey)) };
      });
    case "GET_PAGE_CSS_TEXT":
      return replyAsync(sendResponse, async () => ({ ok: true, cssText: await getPageInjectCssText() }));
    case "TRANSLATE_IMAGE":
      if (!sender?.tab?.id) {
        sendResponse({ ok: false, error: "仅支持在网页标签中发起图片翻译" });
        return false;
      }
      return replyAsync(sendResponse, () => translateImageRequest(message, sender));
    case "GET_FULL_SETTINGS":
      return replyAsync(sendResponse, async () => {
        const { publicSettings, apiKey } = await getFullState();
        return { ok: true, settings: publicSettings, apiKey, ready: isSettingsReady(publicSettings, Boolean(apiKey)), cacheCount: cache.size + imageCache.size };
      });
    case "SAVE_SETTINGS":
      return replyAsync(sendResponse, async () => ({ ok: true, ...(await saveFullSettings(message.settings, message.apiKey)) }));
    case "TEST_CONNECTION":
      return replyAsync(sendResponse, async () => ({ ok: true, ...(await testConnectionDraft(message.draft)) }));
    case "STAGE_PERMISSION_INTENT":
      return replyAsync(sendResponse, async () => {
        await chrome.storage.session.set({ [SESSION_PENDING_PERM_KEY]: { ...(message.intent || {}), createdAt: Date.now() } });
        return { ok: true };
      });
    case "APPLY_PENDING_PERMISSION_INTENT":
      return replyAsync(sendResponse, async () => ({ ok: true, ...(await processPendingPermissionIntent()) }));
    case "CLEAR_SESSION_CACHE":
      invalidateCacheAndInflight();
      sendResponse({ ok: true });
      return false;
    case "TAB_ACTION":
      return replyAsync(sendResponse, () => handleTabAction(message));
    default:
      return false;
  }
});
