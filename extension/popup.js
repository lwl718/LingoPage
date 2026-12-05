const Shared = globalThis.LingoPageShared;
const {
  DEFAULT_PUBLIC_SETTINGS,
  LANGUAGES,
  PROVIDERS,
  TRANSLATION_STYLES,
  BILINGUAL_THEMES,
  toOriginPattern,
  toDomainMatchPatterns,
  isDomainListed,
  sanitizePublicSettings,
  isSettingsReady
} = Shared;

const ids = [
  "backButton", "brandIcon", "headerTitle", "settingsButton",
  "connectionState", "controlView", "settingsView",
  "togglePageButton", "togglePageLabel", "progressSummary", "progressBar",
  "retryFailedButton", "retranslateButton", "sourceLanguage", "targetLanguage",
  "translationStyle", "bilingualTheme", "currentHostname", "autoDomainButton", "blockDomainButton",
  "controlMessage", "settingsForm", "provider", "model", "visionModel", "endpoint", "apiKey", "toggleApiKey",
  "customPrompt", "concurrency", "temperature", "stream", "showFloatingBall",
  "alwaysShowFloatingBall", "autoTranslateImages", "cacheCount", "clearCacheButton", "settingsMessage",
  "testButton", "saveButton"
];
const el = Object.fromEntries(ids.map((id) => [id, document.getElementById(id)]));
const segButtons = Array.from(document.querySelectorAll(".seg-btn"));

let settings = { ...DEFAULT_PUBLIC_SETTINGS };
let savedApiKey = "";
let tabStatus = {
  injectable: false,
  hostname: "",
  active: false,
  displayMode: "bilingual",
  stats: { total: 0, translated: 0, pending: 0, failed: 0, cached: 0 }
};
let busyAction = false;
let inSettingsView = false;
let pollTimer = null;

init();

async function init() {
  populateSelects();
  bindEvents();
  await Promise.all([loadSettings(), refreshTabStatus()]);
  scheduleStatusPoll();
}

function populateSelects() {
  for (const [code, label] of LANGUAGES) {
    el.sourceLanguage.add(new Option(label, code));
    if (code !== "auto") el.targetLanguage.add(new Option(label, code));
  }
  for (const [key, info] of Object.entries(TRANSLATION_STYLES)) {
    el.translationStyle.add(new Option(info.label, key));
  }
  for (const [key, info] of Object.entries(BILINGUAL_THEMES)) {
    el.bilingualTheme.add(new Option(info.label, key));
  }
}

function showView(name) {
  inSettingsView = name === "settings";
  el.controlView.classList.toggle("is-active", !inSettingsView);
  el.settingsView.classList.toggle("is-active", inSettingsView);
  el.backButton.hidden = !inSettingsView;
  el.brandIcon.hidden = inSettingsView;
  el.settingsButton.hidden = inSettingsView;
  el.headerTitle.textContent = inSettingsView ? "API 与设置" : "LingoPage";
  if (inSettingsView) {
    stopStatusPoll();
    loadSettings();
  } else {
    refreshTabStatus().finally(scheduleStatusPoll);
  }
}

async function dispatchTabAction(payload, fallbackError) {
  setMessage(el.controlMessage, "");
  const res = await chrome.runtime.sendMessage({ type: "TAB_ACTION", ...payload })
    .catch((e) => ({ ok: false, error: e?.message }));
  if (!res?.ok) {
    if (fallbackError) setMessage(el.controlMessage, res?.error || fallbackError, "error");
    return;
  }
  applyTabStatus({ ...tabStatus, ...res, injectable: true });
  scheduleStatusPoll();
}

async function savePartialSettings(partial) {
  const res = await chrome.runtime.sendMessage({ type: "SAVE_SETTINGS", settings: partial }).catch(() => null);
  if (res?.ok && res.settings) {
    settings = sanitizePublicSettings(res.settings);
    return true;
  }
  return false;
}

function bindEvents() {
  el.settingsButton.addEventListener("click", () => showView("settings"));
  el.backButton.addEventListener("click", () => showView("control"));

  el.togglePageButton.addEventListener("click", () => dispatchTabAction({ action: "TOGGLE" }, "当前页面无法翻译"));
  el.retranslateButton.addEventListener("click", () => dispatchTabAction({ action: "RETRANSLATE" }, "重译失败"));
  el.retryFailedButton.addEventListener("click", () => dispatchTabAction({ action: "RETRY_FAILED" }, ""));

  for (const btn of segButtons) {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.mode;
      if (mode !== "original") {
        settings.displayMode = mode;
        chrome.storage.local.set({ displayMode: mode }).catch(() => {});
      }
      dispatchTabAction({ action: "SET_MODE", displayMode: mode }, "切换模式失败");
    });
  }

  for (const key of ["sourceLanguage", "targetLanguage", "translationStyle", "bilingualTheme"]) {
    el[key].addEventListener("change", () => {
      settings[key] = el[key].value;
      savePartialSettings({ [key]: el[key].value });
    });
  }

  el.autoDomainButton.addEventListener("click", toggleAutoDomain);
  el.blockDomainButton.addEventListener("click", toggleBlockDomain);

  el.provider.addEventListener("change", () => {
    const preset = PROVIDERS[el.provider.value];
    if (!preset) return;
    el.endpoint.value = preset.endpoint;
    el.model.value = preset.model;
  });

  el.endpoint.addEventListener("input", () => {
    const preset = PROVIDERS[el.provider.value];
    if (preset && el.endpoint.value.trim() !== preset.endpoint) el.provider.value = "custom";
  });

  el.toggleApiKey.addEventListener("click", () => {
    const visible = el.apiKey.type === "text";
    el.apiKey.type = visible ? "password" : "text";
    el.toggleApiKey.textContent = visible ? "显示" : "隐藏";
  });

  el.clearCacheButton.addEventListener("click", async () => {
    const res = await chrome.runtime.sendMessage({ type: "CLEAR_SESSION_CACHE" }).catch(() => null);
    if (res?.ok) {
      el.cacheCount.textContent = "0";
      setMessage(el.settingsMessage, "已清空本会话内存缓存", "success");
    }
  });

  el.testButton.addEventListener("click", testConnection);
  el.settingsForm.addEventListener("submit", saveSettingsFromForm);
  window.addEventListener("unload", stopStatusPoll);
}

async function loadSettings() {
  const res = await chrome.runtime.sendMessage({ type: "GET_FULL_SETTINGS" }).catch(() => null);
  if (!res?.ok) {
    setMessage(el.controlMessage, res?.error || "无法读取配置", "error");
    return;
  }
  settings = sanitizePublicSettings(res.settings);
  savedApiKey = res.apiKey || "";
  el.cacheCount.textContent = String(res.cacheCount || 0);
  renderSettingsToForm();
  renderDomainCard();
}

function renderSettingsToForm() {
  for (const k of ["sourceLanguage", "targetLanguage", "translationStyle", "bilingualTheme", "provider", "model", "visionModel", "endpoint", "customPrompt"]) {
    el[k].value = settings[k];
  }
  el.apiKey.value = savedApiKey;
  el.concurrency.value = String(settings.concurrency);
  el.temperature.value = String(settings.temperature);
  el.stream.checked = settings.stream;
  el.showFloatingBall.checked = settings.showFloatingBall;
  el.alwaysShowFloatingBall.checked = settings.alwaysShowFloatingBall;
  el.autoTranslateImages.checked = settings.autoTranslateImages;

  const ready = isSettingsReady(settings, Boolean(savedApiKey));
  setConnectionBadge(ready ? "ready" : "idle", ready ? "已就绪" : "未配置");
}

function collectDraftSettings() {
  return {
    publicSettings: {
      provider: el.provider.value,
      endpoint: el.endpoint.value.trim(),
      model: el.model.value.trim(),
      visionModel: el.visionModel.value.trim(),
      sourceLanguage: el.sourceLanguage.value,
      targetLanguage: el.targetLanguage.value,
      translationStyle: el.translationStyle.value,
      bilingualTheme: el.bilingualTheme.value,
      customPrompt: el.customPrompt.value.trim(),
      concurrency: Number(el.concurrency.value),
      temperature: Shared.parseTemperature(el.temperature.value, DEFAULT_PUBLIC_SETTINGS.temperature),
      stream: el.stream.checked,
      showFloatingBall: el.showFloatingBall.checked,
      alwaysShowFloatingBall: el.alwaysShowFloatingBall.checked,
      autoTranslateImages: el.autoTranslateImages.checked
    },
    apiKey: el.apiKey.value.trim()
  };
}

async function ensureOriginsPermissionWithIntent(origins, intent) {
  if (!origins?.length) return true;
  if (await chrome.permissions.contains({ origins }).catch(() => false)) return true;

  if (intent) {
    await chrome.runtime.sendMessage({
      type: "STAGE_PERMISSION_INTENT",
      intent: { ...intent, origins }
    }).catch(() => {});
  }

  const granted = await chrome.permissions.request({ origins }).catch(() => false);
  if (granted && intent) {
    await chrome.runtime.sendMessage({ type: "APPLY_PENDING_PERMISSION_INTENT" }).catch(() => {});
  }
  return granted;
}

async function toggleAutoDomain() {
  const host = tabStatus.hostname;
  if (!host) return;
  const currentlyAuto = isDomainListed(settings.autoTranslateDomains, host);

  if (currentlyAuto) {
    if (await savePartialSettings({ autoTranslateDomains: settings.autoTranslateDomains.filter((d) => d !== host) })) {
      renderDomainCard();
      setMessage(el.controlMessage, `已取消 ${host} 自动翻译`, "success");
    }
    return;
  }

  const granted = await ensureOriginsPermissionWithIntent(toDomainMatchPatterns(host), {
    kind: "ENABLE_AUTO_DOMAIN",
    hostname: host
  });
  if (!granted) {
    setMessage(el.controlMessage, "未授予该域名权限", "error");
    return;
  }

  const ok = await savePartialSettings({
    autoTranslateDomains: [...new Set([...settings.autoTranslateDomains, host])],
    blockedDomains: settings.blockedDomains.filter((d) => d !== host)
  });
  if (ok) {
    renderDomainCard();
    setMessage(el.controlMessage, `已开启 ${host} 自动翻译`, "success");
  }
}

async function toggleBlockDomain() {
  const host = tabStatus.hostname;
  if (!host) return;
  const currentlyBlocked = isDomainListed(settings.blockedDomains, host);
  const ok = await savePartialSettings({
    blockedDomains: currentlyBlocked
      ? settings.blockedDomains.filter((d) => d !== host)
      : [...new Set([...settings.blockedDomains, host])],
    autoTranslateDomains: currentlyBlocked
      ? settings.autoTranslateDomains
      : settings.autoTranslateDomains.filter((d) => d !== host)
  });
  if (ok) {
    renderDomainCard();
    setMessage(el.controlMessage, currentlyBlocked ? `已解除 ${host} 屏蔽` : `已屏蔽 ${host}`, "success");
  }
}

async function saveSettingsFromForm(event) {
  event.preventDefault();
  if (busyAction) return;
  const { publicSettings, apiKey } = collectDraftSettings();

  setBusy(true);
  setMessage(el.settingsMessage, "正在保存…");

  try {
    Shared.validateSettings(publicSettings, apiKey);

    const neededOrigins = [];
    const endpointOrigin = toOriginPattern(publicSettings.endpoint);
    if (endpointOrigin) neededOrigins.push(endpointOrigin);
    if (publicSettings.alwaysShowFloatingBall) neededOrigins.push("<all_urls>");

    if (neededOrigins.length) {
      const granted = await ensureOriginsPermissionWithIntent(neededOrigins, {
        kind: "SAVE_SETTINGS_AFTER_PERM",
        publicSettings,
        apiKey
      });
      if (!granted) {
        if (publicSettings.alwaysShowFloatingBall) {
          publicSettings.alwaysShowFloatingBall = false;
          el.alwaysShowFloatingBall.checked = false;
        }
        setMessage(el.settingsMessage, "部分主机权限未授予，请检查授权后再试", "error");
        return;
      }
    }

    const res = await chrome.runtime.sendMessage({ type: "SAVE_SETTINGS", settings: publicSettings, apiKey });
    if (!res?.ok) {
      setMessage(el.settingsMessage, res?.error || "保存失败", "error");
      return;
    }

    settings = sanitizePublicSettings(res.settings);
    savedApiKey = apiKey;
    renderSettingsToForm();
    setMessage(el.settingsMessage, "已保存", "success");
  } catch (error) {
    setMessage(el.settingsMessage, error?.message || "保存失败", "error");
  } finally {
    setBusy(false);
  }
}

async function testConnection() {
  if (busyAction) return;
  const { publicSettings, apiKey } = collectDraftSettings();

  setBusy(true);
  setMessage(el.settingsMessage, "正在测试连接…");

  try {
    Shared.validateSettings(publicSettings, apiKey);
    const endpointOrigin = toOriginPattern(publicSettings.endpoint);
    if (endpointOrigin && !(await ensureOriginsPermissionWithIntent([endpointOrigin], null))) {
      setMessage(el.settingsMessage, "未授予该 API 域名跨域访问权限", "error");
      return;
    }

    const res = await chrome.runtime.sendMessage({ type: "TEST_CONNECTION", draft: { ...publicSettings, apiKey } });
    if (!res?.ok) {
      setConnectionBadge("error", "连接失败");
      setMessage(el.settingsMessage, res?.error || "连接测试失败", "error");
      return;
    }

    setConnectionBadge("ready", "连接正常");
    setMessage(el.settingsMessage, `测试通过（${res.model}）：${res.sample}`, "success");
  } catch (error) {
    setConnectionBadge("error", "连接失败");
    setMessage(el.settingsMessage, error?.message || "连接测试失败", "error");
  } finally {
    setBusy(false);
  }
}

async function refreshTabStatus() {
  const res = await chrome.runtime.sendMessage({ type: "TAB_ACTION", action: "STATUS" }).catch(() => null);
  if (res?.ok) applyTabStatus(res);
}

function stopStatusPoll() {
  if (pollTimer) {
    clearTimeout(pollTimer);
    pollTimer = null;
  }
}

function scheduleStatusPoll() {
  stopStatusPoll();
  if (inSettingsView) return;
  const interval = tabStatus.active && tabStatus.stats.pending > 0 ? 800 : 2500;
  pollTimer = setTimeout(async () => {
    if (!inSettingsView && document.visibilityState === "visible") {
      await refreshTabStatus();
    }
    scheduleStatusPoll();
  }, interval);
}

function applyTabStatus(next) {
  tabStatus = {
    injectable: Boolean(next.injectable),
    hostname: next.hostname || "",
    active: Boolean(next.active),
    displayMode: next.displayMode || settings.displayMode || "bilingual",
    stats: next.stats || { total: 0, translated: 0, pending: 0, failed: 0, cached: 0 }
  };

  el.togglePageButton.disabled = !tabStatus.injectable;
  el.togglePageButton.classList.toggle("is-active", tabStatus.active);
  el.togglePageLabel.textContent = !tabStatus.injectable
    ? "当前页不支持翻译"
    : tabStatus.active ? "还原为原文" : "翻译当前网页";

  const activeMode = tabStatus.active ? tabStatus.displayMode : "original";
  for (const btn of segButtons) {
    btn.disabled = !tabStatus.injectable;
    btn.classList.toggle("is-active", btn.dataset.mode === activeMode);
  }

  const { total, translated, pending, failed, cached } = tabStatus.stats;
  const pct = total > 0 ? Math.min(100, Math.round((translated / total) * 100)) : 0;
  el.progressBar.style.width = `${tabStatus.active ? pct : 0}%`;

  if (!tabStatus.injectable) {
    el.progressSummary.textContent = "浏览器内置页与 PDF 暂不支持";
  } else if (!tabStatus.active) {
    el.progressSummary.textContent = "视口优先 · 边滚边译";
  } else if (pending > 0) {
    el.progressSummary.textContent = `翻译中 ${translated} / ${total}`;
  } else if (failed > 0) {
    el.progressSummary.textContent = `已译 ${translated} 段 · ${failed} 段失败`;
  } else if (total > 0) {
    el.progressSummary.textContent = cached > 0 ? `已译 ${translated} 段 · 缓存命中 ${cached}` : `已完成 ${translated} 段`;
  } else {
    el.progressSummary.textContent = "已开启 · 滚动页面自动翻译";
  }

  el.retryFailedButton.hidden = failed === 0;
  el.retranslateButton.disabled = !tabStatus.injectable;
  renderDomainCard();
}

function renderDomainCard() {
  const host = tabStatus.hostname;
  el.currentHostname.textContent = host || "当前页不可用";
  const enabled = Boolean(host && tabStatus.injectable);
  el.autoDomainButton.disabled = !enabled;
  el.blockDomainButton.disabled = !enabled;

  const isAuto = enabled && isDomainListed(settings.autoTranslateDomains, host);
  const isBlocked = enabled && isDomainListed(settings.blockedDomains, host);

  el.autoDomainButton.classList.toggle("is-on", isAuto);
  el.autoDomainButton.textContent = isAuto ? "已自动翻译" : "自动翻译";
  el.blockDomainButton.classList.toggle("is-blocked", isBlocked);
  el.blockDomainButton.textContent = isBlocked ? "已屏蔽" : "屏蔽";
}

function setBusy(busy) {
  busyAction = busy;
  el.testButton.disabled = busy;
  el.saveButton.disabled = busy;
}

function setConnectionBadge(state, text) {
  const cls = state === "ready" ? " is-ready" : state === "error" ? " is-error" : "";
  el.connectionState.className = `status-pill${cls}`;
  el.connectionState.querySelector("span").textContent = text;
}

function setMessage(node, text, type = "") {
  node.textContent = text;
  node.className = `inline-message${type ? ` is-${type}` : ""}`;
}
