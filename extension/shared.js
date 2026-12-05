(() => {
  if (globalThis.LingoPageShared) return;

  const PROMPT_VERSION = "lp-v2";
  const SECRET_STORAGE_KEY = "lp_secret_credentials_v1";
  const SESSION_CACHE_KEY = "lp_session_cache_v1";
  const SESSION_PENDING_PERM_KEY = "lp_pending_perm_intent_v1";
  const DYNAMIC_AUTO_SCRIPT_ID = "lingopage-auto-domains";
  const DYNAMIC_ALL_BALL_SCRIPT_ID = "lingopage-global-ball";
  const CUSTOM_PROMPT_MAX_LENGTH = 800;

  const DEFAULT_PUBLIC_SETTINGS = Object.freeze({
    provider: "deepseek",
    endpoint: "https://api.deepseek.com/chat/completions",
    model: "deepseek-chat",
    visionModel: "",
    sourceLanguage: "auto",
    targetLanguage: "zh-CN",
    displayMode: "bilingual",
    translationStyle: "general",
    bilingualTheme: "accent-bar",
    customPrompt: "",
    concurrency: 4,
    temperature: 0.2,
    stream: true,
    showFloatingBall: true,
    alwaysShowFloatingBall: false,
    autoTranslateImages: false,
    autoTranslateDomains: Object.freeze([]),
    blockedDomains: Object.freeze([])
  });

  const PUBLIC_SETTING_KEYS = Object.freeze(Object.keys(DEFAULT_PUBLIC_SETTINGS));
  const CACHE_AFFECTING_KEYS = Object.freeze([
    "endpoint", "model", "temperature", "sourceLanguage", "targetLanguage", "translationStyle", "customPrompt"
  ]);

  // [code, label, promptName]
  const LANGUAGES = Object.freeze([
    ["auto", "自动识别", "auto-detected language"],
    ["zh-CN", "简体中文", "Simplified Chinese (简体中文)"],
    ["zh-TW", "繁体中文", "Traditional Chinese (繁體中文)"],
    ["en", "英语", "English"],
    ["ja", "日语", "Japanese"],
    ["ko", "韩语", "Korean"],
    ["fr", "法语", "French"],
    ["de", "德语", "German"],
    ["es", "西班牙语", "Spanish"],
    ["ru", "俄语", "Russian"],
    ["pt", "葡萄牙语", "Portuguese"],
    ["it", "意大利语", "Italian"],
    ["ar", "阿拉伯语", "Arabic"]
  ].map((row) => Object.freeze(row)));

  const LANGUAGE_MAP = Object.freeze(
    Object.fromEntries(LANGUAGES.map(([code, label, promptName]) => [code, Object.freeze({ code, label, promptName })]))
  );

  const PROVIDERS = Object.freeze({
    deepseek: Object.freeze({ endpoint: "https://api.deepseek.com/chat/completions", model: "deepseek-chat" }),
    openai: Object.freeze({ endpoint: "https://api.openai.com/v1/chat/completions", model: "gpt-4o-mini" }),
    gemini: Object.freeze({ endpoint: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", model: "gemini-2.5-flash" }),
    openrouter: Object.freeze({ endpoint: "https://openrouter.ai/api/v1/chat/completions", model: "deepseek/deepseek-chat" }),
    ollama: Object.freeze({ endpoint: "http://localhost:11434/v1/chat/completions", model: "qwen2.5:7b" })
  });

  const TRANSLATION_STYLES = Object.freeze({
    general: Object.freeze({ label: "通用流畅", prompt: "Produce clear, natural, faithful translations suitable for general reading, news, and blogs." }),
    academic: Object.freeze({ label: "学术严谨", prompt: "Use rigorous academic register, accurate domain terminology, objective tone, and standard citation conventions." }),
    technical: Object.freeze({ label: "技术文档", prompt: "Use idiomatic software engineering terminology; keep API identifiers, CLI flags, symbols, and proper product names untouched." }),
    casual: Object.freeze({ label: "社交口语", prompt: "Translate naturally into everyday conversational wording while preserving tone, intent, humor, and brevity." })
  });

  const BILINGUAL_THEMES = Object.freeze({
    "accent-bar": Object.freeze({ label: "左侧细竖线" }),
    soft: Object.freeze({ label: "柔和淡色" }),
    tinted: Object.freeze({ label: "浅底纹高亮" })
  });

  const DISPLAY_MODES = Object.freeze(["bilingual", "only", "original"]);
  const VALID_PROVIDERS = new Set([...Object.keys(PROVIDERS), "custom"]);
  const VALID_STYLES = new Set(Object.keys(TRANSLATION_STYLES));
  const VALID_THEMES = new Set(Object.keys(BILINGUAL_THEMES));
  const VALID_DISPLAY_MODES = new Set(DISPLAY_MODES);

  const IPV4_LOOPBACK_RE = /^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
  const IPV4_PRIVATE_RE = /^(?:10(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}|172\.(?:1[6-9]|2\d|3[0-1])(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){2}|192\.168(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){2})$/;
  const DOMAIN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

  function normalizeText(value) {
    return String(value || "").replace(/\u00a0/g, " ").replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  }

  function parseNumberInRange(value, min, max, fallback) {
    if (value === "" || value === null || value === undefined) return fallback;
    const num = Number(value);
    return Number.isFinite(num) && num >= min && num <= max ? num : NaN;
  }

  const parseTemperature = (value, fallback = DEFAULT_PUBLIC_SETTINGS.temperature) => parseNumberInRange(value, 0, 2, fallback);

  function parseEndpointUrl(endpoint) {
    try {
      const url = new URL(String(endpoint || "").trim());
      return url.protocol === "http:" || url.protocol === "https:" ? url : null;
    } catch {
      return null;
    }
  }

  // Chrome match patterns forbid port numbers in the host component (e.g. localhost:11434 -> localhost).
  function toOriginPattern(endpoint) {
    const url = parseEndpointUrl(endpoint);
    return url ? `${url.protocol}//${url.hostname}/*` : null;
  }

  function normalizeHostname(raw) {
    const str = String(raw || "").trim().toLowerCase().replace(/^\.+|\.+$/g, "");
    return str === "localhost" || DOMAIN_RE.test(str) ? str : "";
  }

  function toDomainMatchPatterns(hostname) {
    const host = normalizeHostname(hostname);
    return host ? [`https://${host}/*`, `http://${host}/*`] : [];
  }

  function sanitizeDomainList(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    for (const item of list) {
      const host = normalizeHostname(item);
      if (host) seen.add(host);
    }
    return Array.from(seen);
  }

  function isPrivateNetworkHost(hostname) {
    const lower = String(hostname || "").toLowerCase();
    const host = lower.startsWith("[") && lower.endsWith("]") ? lower.slice(1, -1) : lower;
    return (
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host.endsWith(".local") ||
      host === "::1" ||
      host === "0.0.0.0" ||
      IPV4_LOOPBACK_RE.test(host) ||
      IPV4_PRIVATE_RE.test(host) ||
      /^f[cd][0-9a-f]{2}:/i.test(host) ||
      /^fe[89ab][0-9a-f]:/i.test(host)
    );
  }

  function isKeyOptionalEndpoint(endpoint, provider) {
    const url = parseEndpointUrl(endpoint);
    return provider === "ollama" || Boolean(url && isPrivateNetworkHost(url.hostname));
  }

  function isInsecurePublicApiKey(endpoint, apiKey) {
    if (!String(apiKey || "").trim()) return false;
    const url = parseEndpointUrl(endpoint);
    return Boolean(url && url.protocol === "http:" && !isPrivateNetworkHost(url.hostname));
  }

  const isValidSourceLanguage = (code) => Boolean(code && Object.prototype.hasOwnProperty.call(LANGUAGE_MAP, code));
  const isValidTargetLanguage = (code) => Boolean(code && code !== "auto" && Object.prototype.hasOwnProperty.call(LANGUAGE_MAP, code));

  function hashStringFnv1a(str) {
    const input = String(str || "");
    let hash = 0x811c9dc5;
    for (let i = 0; i < input.length; i += 1) {
      hash ^= input.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(36);
  }

  function sanitizePublicSettings(raw = {}) {
    const s = raw && typeof raw === "object" ? raw : {};
    const d = DEFAULT_PUBLIC_SETTINGS;
    const parsedConc = parseNumberInRange(s.concurrency, 1, 6, d.concurrency);
    const parsedTemp = parseTemperature(s.temperature, d.temperature);
    const blockedDomains = sanitizeDomainList(s.blockedDomains);
    const blockedSet = new Set(blockedDomains);

    return {
      provider: VALID_PROVIDERS.has(s.provider) ? s.provider : d.provider,
      endpoint: typeof s.endpoint === "string" ? s.endpoint.trim() : d.endpoint,
      model: typeof s.model === "string" ? s.model.trim() : d.model,
      visionModel: typeof s.visionModel === "string" ? s.visionModel.trim().slice(0, 120) : d.visionModel,
      sourceLanguage: isValidSourceLanguage(s.sourceLanguage) ? s.sourceLanguage : d.sourceLanguage,
      targetLanguage: isValidTargetLanguage(s.targetLanguage) ? s.targetLanguage : d.targetLanguage,
      displayMode: VALID_DISPLAY_MODES.has(s.displayMode) ? s.displayMode : d.displayMode,
      translationStyle: VALID_STYLES.has(s.translationStyle) ? s.translationStyle : d.translationStyle,
      bilingualTheme: VALID_THEMES.has(s.bilingualTheme) ? s.bilingualTheme : d.bilingualTheme,
      customPrompt: typeof s.customPrompt === "string" ? s.customPrompt.trim().slice(0, CUSTOM_PROMPT_MAX_LENGTH) : d.customPrompt,
      concurrency: Number.isFinite(parsedConc) ? Math.round(parsedConc) : d.concurrency,
      temperature: Number.isFinite(parsedTemp) ? Math.round(parsedTemp * 100) / 100 : d.temperature,
      stream: s.stream === undefined ? d.stream : Boolean(s.stream),
      showFloatingBall: s.showFloatingBall === undefined ? d.showFloatingBall : Boolean(s.showFloatingBall),
      alwaysShowFloatingBall: s.alwaysShowFloatingBall === undefined ? d.alwaysShowFloatingBall : Boolean(s.alwaysShowFloatingBall),
      autoTranslateImages: s.autoTranslateImages === undefined ? d.autoTranslateImages : Boolean(s.autoTranslateImages),
      autoTranslateDomains: sanitizeDomainList(s.autoTranslateDomains).filter((h) => !blockedSet.has(h)),
      blockedDomains
    };
  }

  function validateSettings(raw = {}, apiKey = "") {
    const s = raw && typeof raw === "object" ? raw : {};
    const endpoint = String(s.endpoint || "").trim();
    if (!parseEndpointUrl(endpoint)) throw new Error("API 地址格式不正确，必须以 http:// 或 https:// 开头");
    if (!String(s.model || "").trim()) throw new Error("请填写模型名称");
    const keyValue = typeof apiKey === "string" ? apiKey.trim() : String(s.apiKey || "").trim();
    if (isInsecurePublicApiKey(endpoint, keyValue)) {
      throw new Error("非本地/内网接口携带 API 密钥时必须使用 HTTPS，以防密钥明文泄露");
    }
    if (!Number.isFinite(parseNumberInRange(s.concurrency, 1, 6, DEFAULT_PUBLIC_SETTINGS.concurrency))) {
      throw new Error("全局并发数应在 1 到 6 之间");
    }
    if (!Number.isFinite(parseTemperature(s.temperature, DEFAULT_PUBLIC_SETTINGS.temperature))) {
      throw new Error("采样温度应在 0 到 2 之间");
    }
    if (s.sourceLanguage !== undefined && !isValidSourceLanguage(s.sourceLanguage)) throw new Error("源语言选项无效");
    if (s.targetLanguage !== undefined && !isValidTargetLanguage(s.targetLanguage)) throw new Error("目标语言选项无效");
    if (s.translationStyle !== undefined && !VALID_STYLES.has(s.translationStyle)) throw new Error("翻译风格选项无效");
    if (s.bilingualTheme !== undefined && !VALID_THEMES.has(s.bilingualTheme)) throw new Error("双语外观主题无效");
    if (typeof s.customPrompt === "string" && s.customPrompt.trim().length > CUSTOM_PROMPT_MAX_LENGTH) {
      throw new Error(`自定义术语/指令最多支持 ${CUSTOM_PROMPT_MAX_LENGTH} 个字符`);
    }
  }

  function isSettingsReady(publicSettings, hasApiKey) {
    if (!publicSettings) return false;
    const endpoint = String(publicSettings.endpoint || "").trim();
    if (!parseEndpointUrl(endpoint) || !String(publicSettings.model || "").trim()) return false;
    if (hasApiKey && isInsecurePublicApiKey(endpoint, "placeholder")) return false;
    return Boolean(hasApiKey || isKeyOptionalEndpoint(endpoint, publicSettings.provider));
  }

  function resolveVisionModel(publicSettings) {
    const s = sanitizePublicSettings(publicSettings || {});
    if (s.visionModel) return s.visionModel;
    // DeepSeek official API supports native vision on deepseek-flash; text-only models auto-route there.
    if (s.provider === "deepseek" && /^(?:deepseek-chat|deepseek-reasoner|deepseek-v4-pro)$/i.test(s.model)) {
      return "deepseek-flash";
    }
    return s.model;
  }

  // Complete cache config fingerprint (never contains apiKey).
  function buildConfigFingerprint(settings, overrides = {}) {
    const c = sanitizePublicSettings({ ...settings, ...overrides });
    return [
      PROMPT_VERSION, c.endpoint, c.model, String(c.temperature),
      c.sourceLanguage, c.targetLanguage, c.translationStyle,
      c.customPrompt ? hashStringFnv1a(c.customPrompt) : "0"
    ].join("|");
  }

  function isDomainListed(list, hostname) {
    const host = normalizeHostname(hostname);
    return Boolean(host && Array.isArray(list) && list.includes(host));
  }

  const api = Object.freeze({
    PROMPT_VERSION,
    SECRET_STORAGE_KEY,
    SESSION_CACHE_KEY,
    SESSION_PENDING_PERM_KEY,
    DYNAMIC_AUTO_SCRIPT_ID,
    DYNAMIC_ALL_BALL_SCRIPT_ID,
    DEFAULT_PUBLIC_SETTINGS,
    PUBLIC_SETTING_KEYS,
    CACHE_AFFECTING_KEYS,
    LANGUAGES,
    LANGUAGE_MAP,
    PROVIDERS,
    TRANSLATION_STYLES,
    BILINGUAL_THEMES,
    DISPLAY_MODES,
    normalizeText,
    parseTemperature,
    toOriginPattern,
    normalizeHostname,
    toDomainMatchPatterns,
    isKeyOptionalEndpoint,
    hashStringFnv1a,
    sanitizePublicSettings,
    validateSettings,
    isSettingsReady,
    resolveVisionModel,
    buildConfigFingerprint,
    isDomainListed
  });

  globalThis.LingoPageShared = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
