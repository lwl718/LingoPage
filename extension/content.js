(() => {
  if (!(document.documentElement instanceof HTMLElement)) return;

  const Shared = globalThis.LingoPageShared;
  const Lang = globalThis.LingoPageLang;
  const Dom = globalThis.LingoPageDom;
  const Scheduler = globalThis.LingoPageScheduler;
  if (!Shared || !Lang || !Dom || !Scheduler) return;

  const previous = window.__lingopageLoaded;
  if (previous?.alive?.() === true) return;
  previous?.dispose?.();

  for (const stale of document.querySelectorAll("#lingopage-extension-host")) {
    try {
      stale.dispatchEvent(new CustomEvent("lingopage:dispose"));
      stale.remove();
    } catch {}
  }

  const HEARTBEAT_MS = 20000;
  const REMOUNT_WINDOW_MS = 10000;
  const REMOUNT_BUDGET = 3;
  const HYDRATION_QUIET_MS = 1000;
  const HYDRATION_MAX_WAIT_MS = 2600;

  // NB8: Embedded Soot (#13110F) warm-carbon minimalist CSS for closed Shadow DOM floating controls.
  const FLOATING_UI_CSS = `
    :host {
      all: initial; color-scheme: dark;
      --lp-bg: rgba(19, 17, 15, 0.94); --lp-surface: #1b1815; --lp-hover: #282521;
      --lp-selected-bg: #f3f0ea; --lp-selected-text: #13110f; --lp-border: #413d38;
      --lp-text: #f3f0ea; --lp-muted: #a8a39c; --lp-accent: #f3f0ea;
      --lp-success: #6bb887; --lp-danger: #df7a70; --lp-shadow: 0 6px 24px rgba(0, 0, 0, 0.55);
      font-family: "Segoe UI", "Microsoft YaHei", Roboto, system-ui, sans-serif;
    }
    * { box-sizing: border-box; }
    [hidden] { display: none !important; }
    .lp-dock {
      position: fixed; top: 46%; right: 0; z-index: 2147483646;
      display: flex; align-items: center; gap: 0;
      pointer-events: none; user-select: none; touch-action: none; transition: opacity 0.18s ease;
    }
    .lp-dock.is-left { right: auto; left: 0; flex-direction: row-reverse; }
    .lp-dock.is-idle { opacity: 0.62; }
    .lp-dock.is-expanded, .lp-dock.is-dragging { opacity: 1; }
    .lp-ball {
      position: relative; display: grid; place-items: center; width: 36px; height: 36px; padding: 0;
      border: 1px solid var(--lp-border); border-right: 0; border-radius: 9999px 0 0 9999px;
      background: var(--lp-bg); color: var(--lp-text); backdrop-filter: blur(12px);
      box-shadow: var(--lp-shadow); pointer-events: auto; cursor: pointer;
      transition: width 0.16s ease, background 0.15s ease, color 0.15s ease;
    }
    .lp-dock.is-left .lp-ball { border-right: 1px solid var(--lp-border); border-left: 0; border-radius: 0 9999px 9999px 0; }
    .lp-ball:hover, .lp-dock.is-expanded .lp-ball { width: 40px; }
    .lp-ball:hover { background: var(--lp-surface); }
    .lp-ball.is-active { color: var(--lp-accent); border-color: rgba(243, 240, 234, 0.36); }
    .lp-ball-dot { position: absolute; top: 6px; right: 6px; width: 6px; height: 6px; border-radius: 50%; background: var(--lp-success); }
    .lp-ball-dot.is-busy { background: var(--lp-accent); animation: lp-blink 0.9s ease-in-out infinite; }
    .lp-ball-dot.is-error { background: var(--lp-danger); }
    /* 6px hover bridge toward the ball so sliding from ball to capsule never drops hover. */
    .lp-capsule-wrap { padding-right: 6px; pointer-events: none; visibility: hidden; }
    .lp-dock.is-left .lp-capsule-wrap { padding-right: 0; padding-left: 6px; }
    .lp-dock.is-expanded .lp-capsule-wrap { pointer-events: auto; visibility: visible; }
    .lp-capsule {
      display: flex; align-items: center; gap: 3px; padding: 4px 7px;
      border: 1px solid var(--lp-border); border-radius: 9999px;
      background: var(--lp-bg); color: var(--lp-text); box-shadow: var(--lp-shadow);
      backdrop-filter: blur(14px); font-size: 11px; white-space: nowrap;
      opacity: 0; transform: translateX(8px); transition: opacity 0.16s ease, transform 0.16s ease;
    }
    .lp-dock.is-left .lp-capsule { transform: translateX(-8px); }
    .lp-dock.is-expanded .lp-capsule { opacity: 1; transform: translateX(0); }
    .lp-cap-btn {
      height: 26px; padding: 0 9px; border: 0; border-radius: 9999px;
      background: transparent; color: var(--lp-muted); font-size: 11px; font-weight: 500;
      cursor: pointer; transition: background 0.14s ease, color 0.14s ease;
    }
    .lp-cap-btn:hover { background: var(--lp-hover); color: var(--lp-text); }
    .lp-cap-btn.is-selected { color: var(--lp-selected-text); background: var(--lp-selected-bg); font-weight: 600; }
    .lp-cap-btn.is-danger { color: var(--lp-danger); }
    .lp-cap-sep { width: 1px; height: 14px; background: var(--lp-border); margin: 0 3px; }
    .lp-cap-progress { padding: 0 6px; color: var(--lp-muted); font-size: 11px; font-variant-numeric: tabular-nums; }
    .lp-toast {
      position: fixed; right: 18px; bottom: 20px; z-index: 2147483647; max-width: 320px;
      padding: 9px 14px; border: 1px solid var(--lp-border); border-radius: 12px;
      background: var(--lp-bg); color: var(--lp-text); box-shadow: var(--lp-shadow);
      backdrop-filter: blur(14px); font-size: 12px; line-height: 1.45;
    }
    .lp-toast.is-error { border-color: rgba(223, 122, 112, 0.42); color: var(--lp-danger); }
    .lp-img-layer { position: fixed; inset: 0; z-index: 2147483644; pointer-events: none; overflow: hidden; }
    .lp-img-hover-btn {
      position: fixed; z-index: 2147483645; pointer-events: auto;
      display: inline-flex; align-items: center; gap: 4px; height: 26px; padding: 0 9px;
      border: 1px solid var(--lp-border); border-radius: 9999px;
      background: var(--lp-bg); color: var(--lp-text); backdrop-filter: blur(10px);
      box-shadow: var(--lp-shadow); font-size: 11px; font-weight: 600; cursor: pointer;
      transition: background 0.14s ease, border-color 0.14s ease;
    }
    .lp-img-hover-btn:hover { background: var(--lp-selected-bg); color: var(--lp-selected-text); border-color: var(--lp-selected-bg); }
    .lp-img-box { position: fixed; pointer-events: none; overflow: hidden; border-radius: 6px; }
    .lp-img-box.is-loading { box-shadow: inset 0 0 0 1px rgba(243, 240, 234, 0.35); }
    .lp-img-toolbar {
      position: absolute; top: 8px; right: 8px; z-index: 3; pointer-events: auto;
      display: inline-flex; align-items: center; gap: 2px; padding: 2px 4px;
      border: 1px solid var(--lp-border); border-radius: 9999px;
      background: var(--lp-bg); color: var(--lp-text); backdrop-filter: blur(10px);
      box-shadow: 0 4px 14px rgba(0, 0, 0, 0.5); font-size: 11px;
    }
    .lp-img-tbtn {
      height: 22px; padding: 0 7px; border: 0; border-radius: 9999px;
      background: transparent; color: var(--lp-muted); font-size: 11px; font-weight: 500; cursor: pointer;
    }
    .lp-img-tbtn:hover { background: var(--lp-hover); color: var(--lp-text); }
    .lp-img-tbtn.is-on { background: var(--lp-selected-bg); color: var(--lp-selected-text); font-weight: 600; }
    .lp-img-tbtn.is-err { color: var(--lp-danger); }
    .lp-img-status { display: inline-flex; align-items: center; gap: 5px; padding: 0 7px; height: 22px; color: var(--lp-text); font-size: 11px; }
    .lp-img-status i { width: 6px; height: 6px; border-radius: 50%; background: var(--lp-accent); animation: lp-blink 0.9s ease-in-out infinite; }
    .lp-img-blk {
      position: absolute; z-index: 1; padding: 3px 6px; border-radius: 5px;
      line-height: 1.32; font-weight: 500; word-break: normal; overflow-wrap: break-word; line-break: strict;
      box-shadow: 0 1px 6px rgba(0, 0, 0, 0.32); pointer-events: none;
    }
    .lp-img-card {
      position: absolute; left: 8px; right: 8px; bottom: 8px; z-index: 2; max-height: 58%;
      overflow-y: auto; padding: 9px 12px; border: 1px solid var(--lp-border); border-radius: 10px;
      background: rgba(19, 17, 15, 0.92); color: var(--lp-text); backdrop-filter: blur(12px);
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.55); font-size: 12.5px; line-height: 1.5;
      white-space: pre-wrap; word-break: normal; overflow-wrap: break-word; line-break: strict;
      pointer-events: auto; user-select: text;
    }
    @keyframes lp-blink { 0%, 100% { opacity: 0.35; } 50% { opacity: 1; } }
  `;

  let disposed = false;
  let settings = { ...Shared.DEFAULT_PUBLIC_SETTINGS };
  let isActive = false;
  let displayMode = Shared.DEFAULT_PUBLIC_SETTINGS.displayMode;
  let pageCssText = "";
  let pageCssSheetPromise = null;
  let settingsReadyPromise = null;

  let port = null;
  let heartbeatTimer = null;
  let reconnectTimer = null;
  let toastTimer = null;
  let hoverCloseTimer = null;
  let mutationDebounceTimer = null;
  let urlWatchTimer = null;
  let flushReadRaf = null;
  let lastHref = location.href;
  let segSeq = 0;
  let initialFastBatchesLeft = 2;

  let intersectionObserver = null;
  let imageIntersectionObserver = null;
  const mutationObservers = new Map(); // rootNode -> MutationObserver
  const observedShadowRoots = new WeakSet();
  const styledShadowRoots = new WeakSet();
  const ownNodes = new WeakSet();

  const blockRecords = new Map();     // Element -> BlockRecord
  const segIdToRecord = new Map();    // segId -> BlockRecord
  const pendingReadQueue = new Map(); // Element -> read item
  const trackedImages = new Set();    // Candidate post <img> elements
  const imageStates = new Map();      // HTMLImageElement -> ImgRecord
  let pendingMutationsBuffer = [];
  let hoveredImg = null;
  let hoverCheckLastMs = 0;
  let imgOverlaySyncRaf = null;

  let ui = null;
  let dragState = null;
  let onStorageChanged = null;
  let onRuntimeMessage = null;

  const bindings = [];
  const bind = (node, type, fn, opts) => {
    node.addEventListener(type, fn, opts);
    bindings.push([node, type, fn, opts]);
  };

  const alive = () => {
    try { return !disposed && Boolean(chrome?.runtime?.id); } catch { return false; }
  };

  function getStats() {
    let total = 0, translated = 0, pending = 0, failed = 0, cached = 0;
    for (const rec of blockRecords.values()) {
      if (!rec.el.isConnected) continue;
      total += 1;
      if (rec.state === "done") {
        translated += 1;
        if (rec.fromCache) cached += 1;
      } else if (rec.state === "loading" || rec.state === "queued") {
        pending += 1;
      } else if (rec.state === "error") {
        failed += 1;
      }
    }
    return { total, translated, pending, failed, cached };
  }

  function hasInflightWork() {
    for (const rec of blockRecords.values()) {
      if (rec.state === "loading" && rec.el.isConnected) return true;
    }
    return false;
  }

  function stopHeartbeat() {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  function ensureHeartbeat() {
    if (!hasInflightWork()) {
      stopHeartbeat();
      return;
    }
    if (!heartbeatTimer && port) {
      heartbeatTimer = setInterval(() => {
        if (!hasInflightWork() || !port) {
          stopHeartbeat();
          return;
        }
        try { port.postMessage({ type: "PING" }); } catch { stopHeartbeat(); }
      }, HEARTBEAT_MS);
    }
  }

  function finishSegmentUpdate() {
    ensureHeartbeat();
    syncFloatingUI();
  }

  async function ensurePageCssText() {
    if (pageCssText) return pageCssText;
    if (!pageCssSheetPromise) {
      pageCssSheetPromise = chrome.runtime.sendMessage({ type: "GET_PAGE_CSS_TEXT" })
        .then((res) => (pageCssText = res?.cssText || ""))
        .catch(() => "");
    }
    return pageCssSheetPromise;
  }

  async function injectShadowRootStyle(shadowRoot) {
    if (!shadowRoot || styledShadowRoots.has(shadowRoot)) return;
    styledShadowRoots.add(shadowRoot);
    const css = await ensurePageCssText();
    if (!css || disposed) return;
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      shadowRoot.adoptedStyleSheets = [...shadowRoot.adoptedStyleSheets, sheet];
    } catch {
      const style = document.createElement("style");
      style.textContent = css;
      ownNodes.add(style);
      shadowRoot.appendChild(style);
    }
  }

  // NB2: Safe observer pause sequence — takeRecords() FIRST so pending framework mutations are never dropped.
  function runWithObserversPaused(writeFn) {
    const activeEntries = [];
    for (const [root, obs] of mutationObservers.entries()) {
      try {
        const queued = obs.takeRecords();
        if (queued.length) pendingMutationsBuffer.push({ root, records: queued });
        obs.disconnect();
        activeEntries.push([root, obs]);
      } catch {}
    }

    try {
      writeFn();
    } finally {
      for (const [root, obs] of activeEntries) {
        try {
          if (root === document || root.isConnected || root.host?.isConnected) {
            obs.observe(root === document ? document.body : root, { childList: true, subtree: true, characterData: true });
          }
        } catch {}
      }
    }

    if (pendingMutationsBuffer.length && !mutationDebounceTimer && isActive) {
      scheduleMutationProcessing();
    }
  }

  function ensureFloatingUI() {
    if (ui || !alive()) return ui;

    const host = document.createElement("div");
    host.id = "lingopage-extension-host";
    host.setAttribute("data-lp-ignore", "1");
    ownNodes.add(host);
    bind(host, "lingopage:dispose", teardown);

    const shadow = host.attachShadow({ mode: "closed" });
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(FLOATING_UI_CSS);
      shadow.adoptedStyleSheets = [sheet];
    } catch {
      const style = document.createElement("style");
      style.textContent = FLOATING_UI_CSS;
      shadow.appendChild(style);
    }

    const root = document.createElement("div");
    root.innerHTML = `
      <div class="lp-dock is-idle" id="lpDock" hidden>
        <div class="lp-capsule-wrap" id="lpCapsuleWrap">
          <div class="lp-capsule" id="lpCapsule" aria-hidden="true">
            <span class="lp-cap-progress" id="lpProgress">就绪</span>
            <span class="lp-cap-sep"></span>
            <button type="button" class="lp-cap-btn" data-mode="bilingual">双语</button>
            <button type="button" class="lp-cap-btn" data-mode="only">仅译</button>
            <button type="button" class="lp-cap-btn" data-mode="original">原文</button>
            <button type="button" class="lp-cap-btn is-danger" id="lpRetryAll" hidden>重试失败</button>
          </div>
        </div>
        <button type="button" class="lp-ball" id="lpBall" title="LingoPage 全屏翻译（Alt+A）" aria-label="LingoPage 全屏翻译">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="m5 8 6 6"/><path d="m4 14 6-6 2-3"/><path d="M2 5h12"/><path d="M7 2h1"/><path d="m22 22-5-10-5 10"/><path d="M14 18h6"/>
          </svg>
          <span class="lp-ball-dot" id="lpDot" hidden></span>
        </button>
      </div>
      <div class="lp-img-layer" id="lpImgLayer"></div>
      <button type="button" class="lp-img-hover-btn" id="lpImgHoverBtn" hidden title="翻译图片文字">译图</button>
      <div class="lp-toast" id="lpToast" hidden role="status"></div>
    `;
    shadow.appendChild(root);
    document.documentElement.appendChild(host);

    const dock = shadow.getElementById("lpDock");
    const capsuleWrap = shadow.getElementById("lpCapsuleWrap");
    const capsule = shadow.getElementById("lpCapsule");
    const ball = shadow.getElementById("lpBall");
    const dot = shadow.getElementById("lpDot");
    const progress = shadow.getElementById("lpProgress");
    const retryAllBtn = shadow.getElementById("lpRetryAll");
    const imgLayer = shadow.getElementById("lpImgLayer");
    const imgHoverBtn = shadow.getElementById("lpImgHoverBtn");
    const toast = shadow.getElementById("lpToast");
    const modeBtns = Array.from(capsule.querySelectorAll("[data-mode]"));

    let expanded = false;
    let pointerInBall = false;
    let pointerInCapsule = false;

    const isPointNearControls = (x, y) => {
      const pad = 10;
      const b = ball.getBoundingClientRect();
      const c = capsuleWrap.getBoundingClientRect();
      return (
        (x >= b.left - pad && x <= b.right + pad && y >= b.top - pad && y <= b.bottom + pad) ||
        (x >= c.left - pad && x <= c.right + pad && y >= c.top - pad && y <= c.bottom + pad)
      );
    };

    const onGlobalPointerMove = (event) => {
      if (!expanded || dragState) return;
      if (!isPointNearControls(event.clientX, event.clientY)) {
        pointerInBall = false;
        pointerInCapsule = false;
        scheduleCloseCapsule(90);
      }
    };
    const onGlobalPointerDown = (event) => {
      if (expanded && !(event.composedPath?.().includes(host))) closeCapsuleNow();
    };
    const onWindowExit = () => { if (expanded) closeCapsuleNow(); };

    const toggleCloseGuards = (attach) => {
      const fn = attach ? "addEventListener" : "removeEventListener";
      window[fn]("pointermove", onGlobalPointerMove, attach ? { passive: true } : undefined);
      window[fn]("blur", onWindowExit);
      document[fn]("pointerdown", onGlobalPointerDown, true);
      document.documentElement[fn]("pointerleave", onWindowExit);
    };

    const openCapsule = () => {
      if (hoverCloseTimer) { clearTimeout(hoverCloseTimer); hoverCloseTimer = null; }
      if (!expanded) { expanded = true; toggleCloseGuards(true); }
      capsule.setAttribute("aria-hidden", "false");
      dock.classList.add("is-expanded");
      dock.classList.remove("is-idle");
    };

    const closeCapsuleNow = () => {
      if (hoverCloseTimer) { clearTimeout(hoverCloseTimer); hoverCloseTimer = null; }
      pointerInBall = false;
      pointerInCapsule = false;
      if (expanded) { expanded = false; toggleCloseGuards(false); }
      capsule.setAttribute("aria-hidden", "true");
      dock.classList.remove("is-expanded");
      if (!isActive) dock.classList.add("is-idle");
    };

    const scheduleCloseCapsule = (delay = 180) => {
      if (hoverCloseTimer) clearTimeout(hoverCloseTimer);
      hoverCloseTimer = setTimeout(() => {
        hoverCloseTimer = null;
        if (!pointerInBall && !pointerInCapsule && !dragState) closeCapsuleNow();
      }, delay);
    };

    ball.addEventListener("pointerenter", () => { pointerInBall = true; openCapsule(); });
    ball.addEventListener("pointerleave", () => { pointerInBall = false; scheduleCloseCapsule(180); });
    capsuleWrap.addEventListener("pointerenter", () => { pointerInCapsule = true; if (expanded) openCapsule(); });
    capsuleWrap.addEventListener("pointerleave", () => { pointerInCapsule = false; scheduleCloseCapsule(160); });
    bind(host, "lingopage:dispose", () => toggleCloseGuards(false));

    ball.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      ball.setPointerCapture?.(event.pointerId);
      dragState = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        moved: false,
        rectTop: dock.getBoundingClientRect().top
      };
    });

    ball.addEventListener("pointermove", (event) => {
      if (!dragState || event.pointerId !== dragState.pointerId) return;
      const dy = event.clientY - dragState.startY;
      if (!dragState.moved && Math.hypot(event.clientX - dragState.startX, dy) > 5) {
        dragState.moved = true;
        dock.classList.add("is-dragging");
      }
      if (!dragState.moved) return;
      const nextTop = Math.max(24, Math.min(window.innerHeight - 64, dragState.rectTop + dy));
      dock.style.top = `${Math.round(nextTop)}px`;
      dock.classList.toggle("is-left", event.clientX < window.innerWidth / 2);
    });

    ball.addEventListener("pointerup", (event) => {
      if (!dragState || event.pointerId !== dragState.pointerId) return;
      const wasMoved = dragState.moved;
      dragState = null;
      dock.classList.remove("is-dragging");
      try { ball.releasePointerCapture?.(event.pointerId); } catch {}
      if (!wasMoved) toggleTranslate();
    });
    ball.addEventListener("pointercancel", () => {
      dragState = null;
      dock.classList.remove("is-dragging");
    });

    capsule.addEventListener("click", (event) => {
      const modeBtn = event.target.closest?.("[data-mode]");
      if (modeBtn) { setDisplayMode(modeBtn.getAttribute("data-mode")); return; }
      if (event.target === retryAllBtn) retryAllFailed();
    });

    imgHoverBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const targetImg = hoveredImg;
      hideHoverImgBtn();
      if (targetImg?.isConnected) translateImageElement(targetImg, { manual: true });
    });

    ui = { host, dock, ball, dot, progress, retryAllBtn, imgLayer, imgHoverBtn, toast, modeBtns };
    syncFloatingUI();
    return ui;
  }

  function showToast(message, isError = false) {
    const view = ensureFloatingUI();
    if (!view) return;
    view.toast.textContent = message;
    view.toast.classList.toggle("is-error", isError);
    view.toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastTimer = null;
      if (ui?.toast) ui.toast.hidden = true;
    }, isError ? 4200 : 2400);
  }

  function syncFloatingUI() {
    if (!ui) return;
    const stats = getStats();
    ui.dock.hidden = !settings.showFloatingBall;
    ui.ball.classList.toggle("is-active", isActive && displayMode !== "original");

    if (!isActive || displayMode === "original") {
      ui.dot.hidden = true;
      ui.progress.textContent = "未开启";
      ui.dock.classList.add("is-idle");
    } else if (stats.pending > 0) {
      ui.dot.hidden = false;
      ui.dot.className = "lp-ball-dot is-busy";
      ui.progress.textContent = `翻译中 ${stats.translated}/${stats.total}`;
      ui.dock.classList.remove("is-idle");
    } else if (stats.failed > 0) {
      ui.dot.hidden = false;
      ui.dot.className = "lp-ball-dot is-error";
      ui.progress.textContent = `已译 ${stats.translated} · 失败 ${stats.failed}`;
    } else {
      ui.dot.hidden = false;
      ui.dot.className = "lp-ball-dot";
      ui.progress.textContent = stats.total > 0 ? `已译 ${stats.translated} 段` : "无待译内容";
    }

    ui.retryAllBtn.hidden = stats.failed === 0;
    const effectiveMode = isActive ? displayMode : "original";
    for (const btn of ui.modeBtns) {
      btn.classList.toggle("is-selected", btn.getAttribute("data-mode") === effectiveMode);
    }
  }

  function connectPort() {
    if (port || disposed || !alive()) return port;
    try {
      const nextPort = chrome.runtime.connect({ name: "lingopage-stream" });
      port = nextPort;

      nextPort.onMessage.addListener((msg) => {
        if (disposed || !msg || typeof msg.type !== "string") return;
        if (msg.type === "SEG_RESULT") handleSegmentResult(msg);
        else if (msg.type === "SEG_ERROR") handleSegmentError(msg);
      });

      // B5: Auto-reconnect & idempotent replay when SW sleeps or port drops mid-translation.
      nextPort.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        if (port === nextPort) port = null;
        stopHeartbeat();
        if (!disposed && isActive && displayMode !== "original" && alive() && hasInflightWork()) {
          scheduleReconnectAndReplay();
        }
      });
    } catch {
      port = null;
    }
    return port;
  }

  function scheduleReconnectAndReplay() {
    if (reconnectTimer || disposed) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (disposed || !isActive || displayMode === "original" || !alive()) return;
      const inflight = [];
      for (const rec of blockRecords.values()) {
        if (rec.state === "loading" && rec.el.isConnected) inflight.push(rec);
      }
      if (inflight.length) dispatchRecords(inflight, "P0", false);
    }, 380);
  }

  function sendPortMessage(payload) {
    const activePort = connectPort();
    if (!activePort) return false;
    try {
      activePort.postMessage(payload);
      return true;
    } catch {
      port = null;
      return false;
    }
  }

  function ensureTransNode(rec, state) {
    if (!rec.transNode || !rec.transNode.isConnected) {
      // Remove any orphaned translation nodes on this element before appending a new one.
      for (const ch of Array.from(rec.el.children)) {
        if (ch.tagName === "LINGOPAGE-TRANS") ch.remove();
      }
      const node = document.createElement("lingopage-trans");
      node.setAttribute("data-lp-theme", settings.bilingualTheme || "accent-bar");
      if (rec.hostLayout === "flex" || rec.hostLayout === "grid") {
        node.setAttribute("data-lp-layout", rec.hostLayout);
      }
      ownNodes.add(node);
      rec.transNode = node;
      rec.el.appendChild(node);
    }
    rec.transNode.setAttribute("data-lp-state", state);
    rec.transNode.textContent = "";
    return rec.transNode;
  }

  function isElementVisuallyHidden(el, styleOverride, rectOverride) {
    if (!el || el.nodeType !== 1) return false;
    if (el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true" || el.hasAttribute("data-lp-ignore")) {
      return true;
    }
    const style = styleOverride || window.getComputedStyle(el);
    if (!style) return false;
    if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") return true;
    if (style.clip && /^rect\(\s*[01]px[\s,]+[01]px[\s,]+[01]px[\s,]+[01]px\s*\)$/i.test(style.clip)) return true;
    if (style.clipPath && /inset\(\s*(?:50|100)%/i.test(style.clipPath)) return true;
    if (Math.abs(parseFloat(style.textIndent) || 0) >= 999) return true;
    const w = rectOverride ? rectOverride.width : parseFloat(style.width);
    const h = rectOverride ? rectOverride.height : parseFloat(style.height);
    if (Number.isFinite(w) && Number.isFinite(h) && w <= 1 && h <= 1) {
      if (
        style.overflow === "hidden" || style.overflowX === "hidden" || style.overflowY === "hidden" ||
        style.position === "absolute" || style.position === "fixed"
      ) {
        return true;
      }
    }
    return false;
  }

  const CHILD_HIDDEN_OPTS = { isChildHidden: (child) => isElementVisuallyHidden(child) };

  function hideDirectRawTextNodes(rec) {
    if (!rec.el?.isConnected || rec.rawTextHidden) return;
    const snaps = [];
    for (const child of rec.el.childNodes) {
      if (child.nodeType === 3 && child.nodeValue && child.nodeValue.trim().length > 0) {
        snaps.push({ node: child, original: child.nodeValue });
        child.nodeValue = "";
      }
    }
    rec.rawTextSnapshots = snaps;
    rec.rawTextHidden = true;
  }

  function restoreDirectRawTextNodes(rec) {
    if (!rec.rawTextHidden) return;
    for (const s of rec.rawTextSnapshots || []) {
      if (s.node.isConnected && s.node.nodeValue === "") s.node.nodeValue = s.original;
    }
    rec.rawTextSnapshots = null;
    rec.rawTextHidden = false;
  }

  function isCompactRecordIntact(rec) {
    const snaps = rec.nodeSnapshots;
    return Boolean(snaps?.length) && snaps.every(
      (s) => s.node.isConnected && (s.node.nodeValue === s.original || (s.applied !== null && s.node.nodeValue === s.applied))
    );
  }

  function restoreCompactRecord(rec) {
    const snaps = rec.nodeSnapshots || [];
    const untouched = snaps.length > 0 &&
      rec.appliedTranslation !== null &&
      snaps.every((s) => s.node.isConnected && s.node.nodeValue === s.applied);
    if (untouched) {
      for (const s of snaps) s.node.nodeValue = s.original;
    }
    rec.appliedTranslation = null;
    for (const s of snaps) s.applied = null;
    rec.el.removeAttribute("data-lp-b-translated");
    if (rec.addedTitleTooltip) {
      rec.el.removeAttribute("title");
      rec.addedTitleTooltip = false;
    }
  }

  // Normalize stray newlines and remove accidental spaces before CJK closing punctuation.
  function normalizeTranslatedTypography(text) {
    return String(text || "")
      .replace(/\r\n?/g, "\n")
      .replace(/([\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])\s*\n+\s*([\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])/g, "$1$2")
      .replace(/\s*\n+\s*/g, " ")
      .replace(/[ \t]{2,}/g, " ")
      .replace(/([^\s])\s+([。，、；：！？）》】」』])/g, "$1$2")
      .trim();
  }

  function applyModeToRecord(rec) {
    if (!rec.el.isConnected) return;

    if (rec.kind === "B") {
      const snaps = rec.nodeSnapshots;
      if (!snaps?.length || snaps.some((s) => !s.node.isConnected)) return;
      if (!isActive || displayMode === "original") {
        restoreCompactRecord(rec);
        return;
      }
      if (rec.state === "done" && rec.translation && isCompactRecordIntact(rec)) {
        const clean = normalizeTranslatedTypography(rec.translation.replace(/<\/?a\d+>|<x\d+\s*\/?>/g, ""));
        if (clean) {
          const lead = /^\s*/.exec(rec.originalText)?.[0] || "";
          const trail = /\s*$/.exec(rec.originalText)?.[0] || "";
          const formatted = `${lead}${clean}${trail}`;
          snaps[0].node.nodeValue = formatted;
          snaps[0].applied = formatted;
          for (let i = 1; i < snaps.length; i += 1) {
            snaps[i].node.nodeValue = "";
            snaps[i].applied = "";
          }
          rec.appliedTranslation = formatted;
          rec.el.setAttribute("data-lp-b-translated", "1");
          if (!rec.el.getAttribute("title")) {
            rec.el.setAttribute("title", rec.originalText.trim());
            rec.addedTitleTooltip = true;
          }
        }
      }
      return;
    }

    // Class A: Layout-preserving mode switching (never sets font-size:0 so ch/em max-width never collapses).
    if (!isActive || displayMode === "original") {
      restoreDirectRawTextNodes(rec);
      rec.el.setAttribute("data-lp-mode", "original");
      return;
    }
    if (rec.transNode) rec.transNode.setAttribute("data-lp-theme", settings.bilingualTheme || "accent-bar");

    if (displayMode === "only" && rec.state === "done") {
      hideDirectRawTextNodes(rec);
      rec.el.setAttribute("data-lp-mode", "only");
    } else {
      restoreDirectRawTextNodes(rec);
      rec.el.setAttribute("data-lp-mode", "bilingual");
    }
  }

  function renderLoadingState(rec) {
    if (rec.kind === "B" || !rec.el.isConnected) return;
    const node = ensureTransNode(rec, "loading");
    const dots = document.createElement("span");
    dots.className = "lp-loading-dots";
    dots.append(document.createElement("i"), document.createElement("i"), document.createElement("i"));
    node.appendChild(dots);
    applyModeToRecord(rec);
  }

  function renderDoneState(rec) {
    if (!rec.el.isConnected) return;
    if (rec.kind === "B") { applyModeToRecord(rec); return; }
    const node = ensureTransNode(rec, "done");
    const { fragment } = Dom.renderTranslatedFragment(document, normalizeTranslatedTypography(rec.translation), rec.tokenMap, {
      onLinkClickProxy: true
    });
    node.appendChild(fragment);
    applyModeToRecord(rec);
  }

  function renderErrorState(rec, errorMessage) {
    if (rec.kind === "B" || !rec.el.isConnected) return;
    const node = ensureTransNode(rec, "error");
    const label = document.createElement("span");
    label.textContent = errorMessage || "该段翻译失败";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "lp-retry-btn";
    btn.textContent = "重试";
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      retrySingleRecord(rec);
    });
    node.append(label, btn);
    applyModeToRecord(rec);
  }

  function invalidateAndRescan(rec) {
    if (rec.kind === "A") {
      runWithObserversPaused(() => {
        restoreDirectRawTextNodes(rec);
        rec.el.removeAttribute("data-lp-mode");
        if (rec.transNode?.isConnected) rec.transNode.remove();
        rec.transNode = null;
      });
    }
    blockRecords.delete(rec.el);
    if (isActive && displayMode !== "original") {
      enqueueElementForClassification(rec.el, rec, "P2", null);
    }
  }

  function handleSegmentResult(msg) {
    const rec = segIdToRecord.get(msg.segId);
    segIdToRecord.delete(msg.segId);
    if (!rec || !rec.el.isConnected) { finishSegmentUpdate(); return; }

    // B2: Verify source text fingerprint is still unchanged before applying async translation.
    if (rec.kind === "A") {
      if (!rec.rawTextHidden && Dom.serializeElement(rec.el, CHILD_HIDDEN_OPTS).serialized !== rec.sourceSerialized) {
        rec.state = "stale";
        invalidateAndRescan(rec);
        finishSegmentUpdate();
        return;
      }
    } else if (!isCompactRecordIntact(rec)) {
      blockRecords.delete(rec.el);
      finishSegmentUpdate();
      return;
    }

    rec.state = "done";
    rec.translation = msg.translation;
    rec.fromCache = Boolean(msg.cached);
    runWithObserversPaused(() => renderDoneState(rec));
    finishSegmentUpdate();
  }

  function handleSegmentError(msg) {
    const rec = segIdToRecord.get(msg.segId);
    segIdToRecord.delete(msg.segId);
    if (!rec || !rec.el.isConnected) { finishSegmentUpdate(); return; }

    rec.state = "error";
    const errorText = msg.error || "翻译失败";
    if (msg.fatalConfig) showToast(errorText, true);
    runWithObserversPaused(() => renderErrorState(rec, errorText));
    finishSegmentUpdate();
  }

  function dispatchRecords(records, priority, bypassCache = false) {
    if (!records.length || !isActive || displayMode === "original") return;
    const isActiveTab = document.visibilityState === "visible";

    const packedInput = [];
    for (const rec of records) {
      if (!rec.el.isConnected) continue;
      const segId = `s${++segSeq}`;
      rec.state = "loading";
      segIdToRecord.set(segId, rec);
      packedInput.push({ segId, text: rec.sourceSerialized, bypassCache, rec });
    }
    if (packedInput.length === 0) return;

    runWithObserversPaused(() => {
      for (const item of packedInput) renderLoadingState(item.rec);
    });

    const useFast = priority === "P0" && initialFastBatchesLeft > 0 ? initialFastBatchesLeft : 0;
    const batches = Scheduler.packSegmentsIntoBatches(packedInput, { priority, initialFastBatches: useFast });
    if (useFast > 0) initialFastBatchesLeft = Math.max(0, initialFastBatchesLeft - batches.length);

    for (const batch of batches) {
      sendPortMessage({
        type: "TRANSLATE_BATCH",
        priority,
        isActiveTab,
        segments: batch.map((item) => ({ segId: item.segId, text: item.text, bypassCache: item.bypassCache }))
      });
    }
    finishSegmentUpdate();
  }

  function retrySingleRecord(rec) {
    if (!rec?.el.isConnected) return;
    if (!isActive) isActive = true;
    if (displayMode === "original") displayMode = "bilingual";
    dispatchRecords([rec], "P0", true);
  }

  function retryAllFailed() {
    const failed = [];
    for (const rec of blockRecords.values()) {
      if (rec.state === "error" && rec.el.isConnected) failed.push(rec);
    }
    if (failed.length) dispatchRecords(failed, "P0", true);
  }

  function enqueueElementForClassification(el, meta, priority, rect) {
    if (!el || !el.isConnected || blockRecords.has(el)) return;
    const existing = pendingReadQueue.get(el);
    if (existing) {
      if (priority === "P0") existing.priority = "P0";
      return;
    }
    pendingReadQueue.set(el, {
      el,
      root: meta?.root || document,
      inNav: Boolean(meta?.inNav),
      inChromeBar: Boolean(meta?.inChromeBar),
      inInteractive: Boolean(meta?.inInteractive),
      inCard: Boolean(meta?.inCard),
      drillDepth: Number(meta?.drillDepth || 0),
      priority,
      rect
    });
    if (!flushReadRaf) flushReadRaf = requestAnimationFrame(flushClassificationBatch);
  }

  // NB3: Batched read-then-write inside rAF to eliminate layout thrashing.
  function flushClassificationBatch() {
    flushReadRaf = null;
    if (disposed || !isActive || displayMode === "original") {
      pendingReadQueue.clear();
      return;
    }

    const items = Array.from(pendingReadQueue.values());
    pendingReadQueue.clear();
    const buckets = { P0: [], P1: [], P2: [] };

    for (const item of items) {
      const { el, root, inNav, inChromeBar, inInteractive, inCard, drillDepth, priority } = item;
      if (!el.isConnected || blockRecords.has(el) || Dom.isElementSkipped(el)) continue;

      const computedStyle = window.getComputedStyle(el);
      const rect = item.rect || el.getBoundingClientRect();
      if ((rect.width === 0 && rect.height === 0) || isElementVisuallyHidden(el, computedStyle, rect)) continue;

      const ser = Dom.serializeElement(el, CHILD_HIDDEN_OPTS);
      if (!ser.serialized || !ser.plainText) continue;

      const parentStyle = el.parentElement ? window.getComputedStyle(el.parentElement) : null;
      const classification = Dom.classifyBlock({
        el, textLength: ser.plainText.length, computedStyle, parentStyle, rect,
        inNav, inChromeBar, inInteractive, inCard,
        isChildHidden: CHILD_HIDDEN_OPTS.isChildHidden
      });

      if (classification.kind === "DRILL") {
        if (drillDepth < 4) {
          for (const child of el.children) {
            if (!Dom.isElementSkipped(child) && child.textContent?.trim()) {
              enqueueElementForClassification(child, {
                root, inNav, inChromeBar,
                inInteractive: inInteractive || Dom.isInteractiveControl(child),
                inCard: true,
                drillDepth: drillDepth + 1
              }, priority, null);
            }
          }
        }
        continue;
      }
      if (classification.kind === "SKIP") continue;

      const bTextNodes = classification.kind === "B" ? (classification.textNodes || []) : null;
      const rawGroupText = bTextNodes?.length ? bTextNodes.map((n) => n.nodeValue || "").join("") : null;
      const sourceSerialized = rawGroupText !== null ? Shared.normalizeText(rawGroupText) : ser.serialized;
      if (!sourceSerialized) continue;

      if (!Lang.shouldTranslateSegment(sourceSerialized, settings.targetLanguage, {
        isCompactUi: classification.kind === "B",
        isHeading: ser.isHeading
      }).shouldTranslate) continue;

      const record = {
        el, root, inNav, inChromeBar, inInteractive, inCard,
        kind: classification.kind,
        nodeSnapshots: bTextNodes ? bTextNodes.map((node) => ({ node, original: node.nodeValue || "", applied: null })) : null,
        hostLayout: classification.hostLayout,
        sourceSerialized,
        originalText: rawGroupText !== null ? rawGroupText : ser.plainText,
        appliedTranslation: null,
        addedTitleTooltip: false,
        tokenMap: ser.tokenMap,
        transNode: null,
        state: "queued",
        translation: "",
        fromCache: false,
        remountTimestamps: [],
        unstable: false
      };

      blockRecords.set(el, record);
      (buckets[priority] || buckets.P1).push(record);
    }

    if (buckets.P0.length) dispatchRecords(buckets.P0, "P0", false);
    if (buckets.P1.length) dispatchRecords(buckets.P1, "P1", false);
    if (buckets.P2.length) dispatchRecords(buckets.P2, "P2", false);
  }

  function ensureIntersectionObserver() {
    if (intersectionObserver) return intersectionObserver;
    intersectionObserver = new IntersectionObserver((entries) => {
      if (disposed || !isActive || displayMode === "original") return;
      const vh = window.innerHeight || 800;
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const el = entry.target;
        intersectionObserver.unobserve(el);
        const meta = el.__lpMeta;
        if (!meta) continue;
        const rect = entry.boundingClientRect;
        enqueueElementForClassification(el, meta, (rect.bottom >= -40 && rect.top <= vh + 40) ? "P0" : "P1", rect);
      }
    }, { rootMargin: "150% 0px 150% 0px", threshold: 0 });
    return intersectionObserver;
  }

  function observeRootMutations(rootNode) {
    if (!rootNode || mutationObservers.has(rootNode)) return;
    const target = rootNode === document ? document.body : rootNode;
    if (!target) return;
    const obs = new MutationObserver((records) => {
      if (disposed || !isActive || displayMode === "original") return;
      pendingMutationsBuffer.push({ root: rootNode, records });
      scheduleMutationProcessing();
    });
    obs.observe(target, { childList: true, subtree: true, characterData: true });
    mutationObservers.set(rootNode, obs);
  }

  function scheduleMutationProcessing() {
    if (mutationDebounceTimer) return;
    mutationDebounceTimer = setTimeout(() => {
      mutationDebounceTimer = null;
      processBufferedMutations();
    }, 140);
  }

  function checkAndRemountIfNeeded(rec) {
    if (!rec || rec.unstable || !rec.el.isConnected || rec.state !== "done") return;

    if (rec.kind === "A") {
      if (rec.rawTextHidden && rec.rawTextSnapshots?.some((s) => s.node.isConnected && s.node.nodeValue !== "")) {
        runWithObserversPaused(() => {
          rec.el.removeAttribute("data-lp-mode");
          if (rec.transNode?.isConnected) rec.transNode.remove();
        });
        rec.rawTextSnapshots = null;
        rec.rawTextHidden = false;
        invalidateAndRescan(rec);
        return;
      }

      if (!rec.transNode || !rec.transNode.isConnected) {
        const now = Date.now();
        rec.remountTimestamps = rec.remountTimestamps.filter((ts) => now - ts < REMOUNT_WINDOW_MS);
        if (rec.remountTimestamps.length >= REMOUNT_BUDGET) {
          rec.unstable = true;
          return;
        }
        if (rec.rawTextHidden || Dom.serializeElement(rec.el, CHILD_HIDDEN_OPTS).serialized === rec.sourceSerialized) {
          rec.remountTimestamps.push(now);
          runWithObserversPaused(() => renderDoneState(rec));
        } else {
          invalidateAndRescan(rec);
        }
      }
      return;
    }

    if (rec.nodeSnapshots?.length && !isCompactRecordIntact(rec)) {
      // B1: Framework updated text content! Never restore stale original; re-translate new value.
      invalidateAndRescan(rec);
    }
  }

  function processBufferedMutations() {
    if (disposed || !isActive || displayMode === "original") {
      pendingMutationsBuffer = [];
      return;
    }

    const batch = pendingMutationsBuffer.splice(0);
    const addedRoots = new Set();
    const touchedBlocks = new Set();

    for (const { records } of batch) {
      for (const m of records) {
        if (m.target && ownNodes.has(m.target)) continue;
        if (m.type === "childList") {
          for (const removed of m.removedNodes) {
            if (ownNodes.has(removed) && m.target && blockRecords.has(m.target)) {
              touchedBlocks.add(blockRecords.get(m.target));
            }
          }
          for (const added of m.addedNodes) {
            if (added.nodeType === 1 && !ownNodes.has(added) && !Dom.isElementSkipped(added)) {
              addedRoots.add(added);
            }
          }
        } else if (m.type === "characterData") {
          const parentEl = m.target?.parentElement;
          if (parentEl && blockRecords.has(parentEl)) touchedBlocks.add(blockRecords.get(parentEl));
        }
      }
    }

    for (const rec of touchedBlocks) checkAndRemountIfNeeded(rec);
    for (const node of addedRoots) {
      if (node.isConnected) scanSubtree(node, true);
    }
  }

  function getRenderedImageBox(img) {
    const rect = img.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0)) return null;
    const style = window.getComputedStyle(img);
    if (style?.objectFit === "contain" && img.naturalWidth > 0 && img.naturalHeight > 0) {
      const scale = Math.min(rect.width / img.naturalWidth, rect.height / img.naturalHeight);
      const w = img.naturalWidth * scale;
      const h = img.naturalHeight * scale;
      return { left: rect.left + (rect.width - w) / 2, top: rect.top + (rect.height - h) / 2, width: w, height: h };
    }
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
  }

  function isTranslatableImg(img, minW = 180, minH = 120) {
    if (!img || img.tagName !== "IMG" || !img.isConnected) return false;
    if (!img.complete || img.naturalWidth < minW || img.naturalHeight < minH) return false;
    const src = String(img.currentSrc || img.src || "").trim();
    if (!src || /(?:^data:image\/svg|\.svg(?:$|\?|#))/i.test(src)) return false;
    const style = window.getComputedStyle(img);
    if (!style || style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity) === 0) return false;
    if (style.filter && style.filter.includes("blur")) return false;
    if (img.getAttribute("aria-hidden") === "true" || img.getAttribute("role") === "presentation") return false;
    const box = getRenderedImageBox(img);
    return Boolean(box && box.width >= minW && box.height >= minH);
  }

  function hideHoverImgBtn() {
    hoveredImg = null;
    if (ui?.imgHoverBtn) ui.imgHoverBtn.hidden = true;
  }

  function positionHoverImgBtn(img) {
    if (!ui?.imgHoverBtn || !img?.isConnected) { hideHoverImgBtn(); return; }
    const box = getRenderedImageBox(img);
    const vh = window.innerHeight || 800;
    const vw = window.innerWidth || 1200;
    if (!box || box.top + box.height <= 0 || box.top >= vh || box.left >= vw || box.left + box.width <= 0) {
      hideHoverImgBtn();
      return;
    }
    ui.imgHoverBtn.hidden = false;
    const btnW = ui.imgHoverBtn.offsetWidth || 44;
    const left = Math.max(8, Math.min(vw - btnW - 8, box.left + box.width - btnW - 8));
    const top = Math.max(8, Math.min(vh - 34, box.top + 8));
    ui.imgHoverBtn.style.left = `${Math.round(left)}px`;
    ui.imgHoverBtn.style.top = `${Math.round(top)}px`;
  }

  function findCandidateImgAtPoint(x, y, event) {
    const path = event.composedPath ? event.composedPath() : [];
    for (const node of path) {
      if (node?.tagName === "IMG" && isTranslatableImg(node)) return node;
    }
    // Fallback for Reddit/X stretched overlay links (<a class="absolute inset-0">) sitting above <img>.
    let best = null;
    let bestArea = Infinity;
    for (const img of trackedImages) {
      if (!img.isConnected) { trackedImages.delete(img); continue; }
      const box = getRenderedImageBox(img);
      if (!box) continue;
      if (x >= box.left && x <= box.left + box.width && y >= box.top && y <= box.top + box.height) {
        const area = box.width * box.height;
        if (area < bestArea && isTranslatableImg(img)) {
          best = img;
          bestArea = area;
        }
      }
    }
    return best;
  }

  function handleImageHoverPointerMove(event) {
    if (disposed || !isActive || displayMode === "original" || dragState) {
      if (hoveredImg) hideHoverImgBtn();
      return;
    }
    const now = Date.now();
    if (now - hoverCheckLastMs < 75) return;
    hoverCheckLastMs = now;

    if (ui?.imgHoverBtn && !ui.imgHoverBtn.hidden) {
      const br = ui.imgHoverBtn.getBoundingClientRect();
      if (event.clientX >= br.left - 8 && event.clientX <= br.right + 8 && event.clientY >= br.top - 8 && event.clientY <= br.bottom + 8) {
        return;
      }
    }

    const hit = findCandidateImgAtPoint(event.clientX, event.clientY, event);
    if (!hit) { hideHoverImgBtn(); return; }
    const existing = imageStates.get(hit);
    if (existing && (existing.state === "loading" || (existing.state === "done" && !existing.hiddenByStop && !existing.dismissed))) {
      hideHoverImgBtn();
      return;
    }
    ensureFloatingUI();
    hoveredImg = hit;
    positionHoverImgBtn(hit);
  }

  function computeOverlayFontSize(boxW, boxH, text) {
    const chars = Math.max(1, String(text || "").length * 1.15);
    const ideal = Math.sqrt((boxW * boxH) / chars) * 0.86;
    const cap = Math.min(26, Math.max(12, boxH * 0.72));
    return Math.max(11, Math.min(cap, Math.round(ideal)));
  }

  function renderImageOverlay(rec) {
    const view = ensureFloatingUI();
    if (!view || !rec.img.isConnected) return;

    if (!rec.dom) {
      rec.dom = document.createElement("div");
      rec.dom.className = "lp-img-box";
      view.imgLayer.appendChild(rec.dom);
    }

    if (rec.dismissed || rec.hiddenByStop || rec.state === "none") {
      rec.dom.hidden = true;
      return;
    }

    const box = getRenderedImageBox(rec.img);
    if (!box) { rec.dom.hidden = true; return; }

    rec.dom.hidden = false;
    rec.dom.classList.toggle("is-loading", rec.state === "loading");
    rec.dom.textContent = "";

    const toolbar = document.createElement("div");
    toolbar.className = "lp-img-toolbar";
    const mkBtn = (label, cls, onClick) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `lp-img-tbtn${cls ? ` ${cls}` : ""}`;
      b.textContent = label;
      b.addEventListener("click", (ev) => { ev.preventDefault(); ev.stopPropagation(); onClick(); });
      return b;
    };

    if (rec.state === "loading") {
      const st = document.createElement("span");
      st.className = "lp-img-status";
      st.append(document.createElement("i"), document.createTextNode("译图中…"));
      toolbar.appendChild(st);
      rec.dom.appendChild(toolbar);
      syncImageOverlayBox(rec);
      return;
    }

    if (rec.state === "error") {
      toolbar.append(
        mkBtn("重试译图", "is-err", () => translateImageElement(rec.img, { manual: true, bypassCache: true })),
        mkBtn("×", "", () => { rec.dismissed = true; renderImageOverlay(rec); })
      );
      rec.dom.appendChild(toolbar);
      syncImageOverlayBox(rec);
      return;
    }

    // Done state: overlay or card or original toggle.
    const showingTranslated = rec.viewMode !== "original";
    toolbar.appendChild(mkBtn(showingTranslated ? "原图" : "译图", showingTranslated ? "" : "is-on", () => {
      rec.viewMode = showingTranslated ? "original" : (rec.blocks.length ? "overlay" : "card");
      renderImageOverlay(rec);
    }));

    if (rec.blocks.length > 0 && showingTranslated) {
      const isCard = rec.viewMode === "card";
      toolbar.appendChild(mkBtn(isCard ? "原位" : "卡片", "", () => {
        rec.viewMode = isCard ? "overlay" : "card";
        renderImageOverlay(rec);
      }));
    }

    if (rec.viewMode === "card" && rec.fallbackText) {
      toolbar.appendChild(mkBtn("复制", "", () => {
        navigator.clipboard?.writeText(rec.fallbackText).then(() => showToast("已复制图片译文")).catch(() => {});
      }));
    }

    toolbar.appendChild(mkBtn("×", "", () => { rec.dismissed = true; renderImageOverlay(rec); }));

    if (rec.viewMode === "overlay" && rec.blocks.length > 0) {
      for (const blk of rec.blocks) {
        const [ymin, xmin, ymax, xmax] = blk.b;
        const wPct = Math.max(4, (xmax - xmin) / 10);
        const hPct = Math.max(3, (ymax - ymin) / 10);
        const div = document.createElement("div");
        div.className = "lp-img-blk";
        div.textContent = blk.t;
        div.style.top = `${ymin / 10}%`;
        div.style.left = `${xmin / 10}%`;
        div.style.width = `${wPct}%`;
        div.style.minHeight = `${hPct}%`;
        div.style.background = `color-mix(in srgb, ${blk.bg} 93%, transparent)`;
        div.style.color = blk.fg;
        div.style.textAlign = blk.align || "left";
        div.style.fontSize = `${computeOverlayFontSize(box.width * (wPct / 100), box.height * (hPct / 100), blk.t)}px`;
        rec.dom.appendChild(div);
      }
    } else if (rec.viewMode === "card" && rec.fallbackText) {
      const card = document.createElement("div");
      card.className = "lp-img-card";
      card.textContent = rec.fallbackText;
      card.addEventListener("click", (ev) => ev.stopPropagation());
      rec.dom.appendChild(card);
    }

    rec.dom.appendChild(toolbar);
    syncImageOverlayBox(rec);
  }

  function syncImageOverlayBox(rec) {
    if (!rec.dom || rec.dom.hidden) return;
    if (!rec.img.isConnected) {
      rec.dom.remove();
      imageStates.delete(rec.img);
      return;
    }
    const box = getRenderedImageBox(rec.img);
    const vh = window.innerHeight || 800;
    const vw = window.innerWidth || 1200;
    if (!box || box.top + box.height <= 0 || box.top >= vh || box.left + box.width <= 0 || box.left >= vw) {
      rec.dom.style.visibility = "hidden";
      return;
    }
    rec.dom.style.visibility = "visible";
    rec.dom.style.left = `${Math.round(box.left)}px`;
    rec.dom.style.top = `${Math.round(box.top)}px`;
    rec.dom.style.width = `${Math.round(box.width)}px`;
    rec.dom.style.height = `${Math.round(box.height)}px`;
  }

  function scheduleImageOverlaySync() {
    if (imgOverlaySyncRaf || (imageStates.size === 0 && !hoveredImg)) return;
    imgOverlaySyncRaf = requestAnimationFrame(() => {
      imgOverlaySyncRaf = null;
      if (disposed) return;
      for (const rec of Array.from(imageStates.values())) syncImageOverlayBox(rec);
      if (hoveredImg) positionHoverImgBtn(hoveredImg);
    });
  }

  async function translateImageElement(img, { manual = true, bypassCache = false } = {}) {
    if (!alive() || !img?.isConnected) return;
    const imageUrl = String(img.currentSrc || img.src || "").trim();
    if (!imageUrl) return;

    let rec = imageStates.get(img);
    if (rec && rec.state === "loading") return;
    if (rec && rec.state === "done" && !bypassCache) {
      rec.dismissed = false;
      rec.hiddenByStop = false;
      if (rec.viewMode === "original") rec.viewMode = rec.blocks.length ? "overlay" : "card";
      renderImageOverlay(rec);
      return;
    }

    if (!rec) {
      rec = { img, state: "loading", viewMode: "overlay", blocks: [], fallbackText: "", dom: null, dismissed: false, hiddenByStop: false };
      imageStates.set(img, rec);
    } else {
      rec.state = "loading";
      rec.dismissed = false;
      rec.hiddenByStop = false;
    }
    renderImageOverlay(rec);

    const box = getRenderedImageBox(img);
    const rectInfo = box ? {
      left: box.left,
      top: box.top,
      width: box.width,
      height: box.height,
      vw: window.innerWidth || 1200,
      vh: window.innerHeight || 800,
      dpr: window.devicePixelRatio || 1
    } : null;

    const res = await chrome.runtime.sendMessage({
      type: "TRANSLATE_IMAGE",
      imageUrl,
      rectInfo,
      bypassCache,
      priority: manual ? "P0" : "P2"
    }).catch((err) => ({ ok: false, error: err?.message || "图片翻译请求失败" }));

    if (disposed || !img.isConnected) return;
    if (!res?.ok) {
      rec.state = "error";
      renderImageOverlay(rec);
      if (manual) showToast(res?.error || "图片翻译失败", true);
      return;
    }

    if (!res.hasText) {
      rec.state = "none";
      renderImageOverlay(rec);
      if (manual) showToast("图片中未检测到需要翻译的外文文字");
      return;
    }

    rec.state = "done";
    rec.blocks = Array.isArray(res.blocks) ? res.blocks : [];
    rec.fallbackText = String(res.fallbackText || "");
    rec.viewMode = res.mode === "overlay" && rec.blocks.length > 0 ? "overlay" : "card";
    renderImageOverlay(rec);
  }

  function translateImageByUrl(srcUrl) {
    const target = String(srcUrl || "").trim();
    if (!target) return;
    const allImgs = Dom.collectCandidateImages(document.body, { maxImages: 200 });
    for (const img of allImgs) trackedImages.add(img);
    const match = allImgs.find((img) => img.currentSrc === target || img.src === target)
      || Array.from(document.querySelectorAll("img")).find((img) => img.currentSrc === target || img.src === target);
    if (!match) {
      showToast("未在当前页面定位到该图片，请重试", true);
      return;
    }
    translateImageElement(match, { manual: true });
  }

  function ensureImageIntersectionObserver() {
    if (imageIntersectionObserver) return imageIntersectionObserver;
    imageIntersectionObserver = new IntersectionObserver((entries) => {
      if (disposed || !isActive || displayMode === "original" || !settings.autoTranslateImages) return;
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const img = entry.target;
        imageIntersectionObserver.unobserve(img);
        if (imageStates.has(img)) continue;
        if (isTranslatableImg(img, 220, 160)) {
          translateImageElement(img, { manual: false });
        }
      }
    }, { rootMargin: "35% 0px 35% 0px", threshold: 0.2 });
    return imageIntersectionObserver;
  }

  function scanCandidateImages(startNode) {
    if (!startNode) return;
    const imgs = Dom.collectCandidateImages(startNode);
    const autoIo = settings.autoTranslateImages && isActive && displayMode !== "original"
      ? ensureImageIntersectionObserver()
      : null;
    for (const img of imgs) {
      trackedImages.add(img);
      if (autoIo && !imageStates.has(img)) {
        if (img.complete) {
          autoIo.observe(img);
        } else {
          img.addEventListener("load", () => {
            if (!disposed && settings.autoTranslateImages && isActive && displayMode !== "original" && !imageStates.has(img)) {
              ensureImageIntersectionObserver().observe(img);
            }
          }, { once: true });
        }
      }
    }
  }

  function clearImageOverlays() {
    hideHoverImgBtn();
    for (const rec of imageStates.values()) {
      try { rec.dom?.remove(); } catch {}
    }
    imageStates.clear();
    trackedImages.clear();
    if (imageIntersectionObserver) {
      imageIntersectionObserver.disconnect();
      imageIntersectionObserver = null;
    }
  }

  function scanSubtree(startNode, isDynamic = false) {
    if (!startNode || !isActive || displayMode === "original") return;
    const io = ensureIntersectionObserver();
    const { blocks, shadowRoots } = Dom.collectCandidateBlocks(startNode);
    scanCandidateImages(startNode);

    for (const sr of shadowRoots) {
      if (!observedShadowRoots.has(sr)) {
        observedShadowRoots.add(sr);
        injectShadowRootStyle(sr);
        observeRootMutations(sr);
      }
    }

    const vh = window.innerHeight || 800;
    for (const item of blocks) {
      if (blockRecords.has(item.el)) continue;
      const meta = {
        root: item.root,
        inNav: Boolean(item.inNav),
        inChromeBar: Boolean(item.inChromeBar),
        inInteractive: Boolean(item.inInteractive),
        inCard: Boolean(item.inCard)
      };
      item.el.__lpMeta = meta;
      if (isDynamic) {
        const rect = item.el.getBoundingClientRect();
        if (rect.bottom >= -vh * 1.5 && rect.top <= vh * 2.5) {
          enqueueElementForClassification(item.el, meta, rect.top <= vh ? "P0" : "P2", rect);
          continue;
        }
      }
      io.observe(item.el);
    }
  }

  function startTranslation({ freshRetranslate = false } = {}) {
    if (!alive()) return getStatusPayload();
    isActive = true;
    if (displayMode === "original") displayMode = settings.displayMode === "only" ? "only" : "bilingual";
    initialFastBatchesLeft = 2;
    ensureFloatingUI();

    if (freshRetranslate) {
      clearAllRenderedState(true);
      isActive = true;
      if (displayMode === "original") displayMode = "bilingual";
    } else {
      runWithObserversPaused(() => {
        for (const rec of blockRecords.values()) {
          if (rec.state === "done") applyModeToRecord(rec);
        }
      });
      for (const rec of imageStates.values()) {
        if (rec.hiddenByStop) {
          rec.hiddenByStop = false;
          renderImageOverlay(rec);
        }
      }
    }

    observeRootMutations(document);
    scanSubtree(document.body, false);
    syncFloatingUI();
    return getStatusPayload();
  }

  function stopToOriginal() {
    isActive = false;
    hideHoverImgBtn();
    for (const rec of imageStates.values()) {
      rec.hiddenByStop = true;
      if (rec.dom) rec.dom.hidden = true;
    }
    pendingReadQueue.clear();
    if (flushReadRaf) { cancelAnimationFrame(flushReadRaf); flushReadRaf = null; }
    sendPortMessage({ type: "CANCEL_ALL" });
    segIdToRecord.clear();
    stopHeartbeat();

    runWithObserversPaused(() => {
      for (const rec of blockRecords.values()) {
        if (rec.state === "loading" || rec.state === "queued") {
          rec.state = "cancelled";
          if (rec.transNode?.isConnected) rec.transNode.remove();
          rec.transNode = null;
        }
        applyModeToRecord(rec);
      }
    });

    for (const [el, rec] of blockRecords.entries()) {
      if (rec.state === "cancelled" || !el.isConnected) blockRecords.delete(el);
    }

    syncFloatingUI();
    return getStatusPayload();
  }

  function clearAllRenderedState(removeNodes = true) {
    pendingReadQueue.clear();
    sendPortMessage({ type: "CANCEL_ALL" });
    segIdToRecord.clear();
    stopHeartbeat();

    runWithObserversPaused(() => {
      for (const rec of blockRecords.values()) {
        if (rec.kind === "B") {
          restoreCompactRecord(rec);
        } else {
          restoreDirectRawTextNodes(rec);
          rec.el.removeAttribute("data-lp-mode");
          if (removeNodes && rec.transNode?.isConnected) rec.transNode.remove();
        }
      }
    });

    blockRecords.clear();
    clearImageOverlays();
    if (intersectionObserver) {
      intersectionObserver.disconnect();
      intersectionObserver = null;
    }
  }

  const toggleTranslate = () => (isActive && displayMode !== "original" ? stopToOriginal() : startTranslation());

  function setDisplayMode(nextMode) {
    if (!Shared.DISPLAY_MODES.includes(nextMode)) return getStatusPayload();
    if (nextMode === "original") { displayMode = "original"; return stopToOriginal(); }
    displayMode = nextMode;
    if (!isActive) return startTranslation();
    runWithObserversPaused(() => {
      for (const rec of blockRecords.values()) applyModeToRecord(rec);
    });
    syncFloatingUI();
    return getStatusPayload();
  }

  function cycleDisplayMode() {
    if (!isActive || displayMode === "original") return setDisplayMode("bilingual");
    return setDisplayMode(displayMode === "bilingual" ? "only" : "original");
  }

  function getStatusPayload() {
    return {
      active: isActive && displayMode !== "original",
      displayMode: isActive ? displayMode : "original",
      stats: getStats()
    };
  }

  // B5: Clear stale P1/P2 queues when SPA navigates to a new URL.
  function handleSpaNavigation() {
    if (location.href === lastHref) return;
    lastHref = location.href;
    if (!isActive || displayMode === "original") return;

    pendingReadQueue.clear();
    sendPortMessage({ type: "CANCEL_ALL" });
    segIdToRecord.clear();
    runWithObserversPaused(() => {
      for (const [el, rec] of blockRecords.entries()) {
        if (!el.isConnected || rec.state === "loading" || rec.state === "queued") {
          if (rec.transNode?.isConnected) rec.transNode.remove();
          blockRecords.delete(el);
        }
      }
    });
    hideHoverImgBtn();
    for (const [img, rec] of imageStates.entries()) {
      if (!img.isConnected) {
        try { rec.dom?.remove(); } catch {}
        imageStates.delete(img);
      }
    }
    initialFastBatchesLeft = 2;
    setTimeout(() => {
      if (!disposed && isActive && displayMode !== "original") scanSubtree(document.body, false);
    }, 260);
  }

  // B2: Wait for load + requestIdleCallback + ~1000ms DOM quiet window before auto-translating SSR/SPA pages.
  function scheduleHydrationSafeAutoTranslate() {
    const startQuietWindow = () => {
      if (disposed || isActive) return;
      const deadline = Date.now() + HYDRATION_MAX_WAIT_MS;
      let quietTimer = null;
      let tempObs = null;

      const triggerNow = () => {
        if (quietTimer) clearTimeout(quietTimer);
        if (tempObs) { tempObs.disconnect(); tempObs = null; }
        if (!disposed && !isActive && document.body) startTranslation();
      };

      const armQuiet = () => {
        if (quietTimer) clearTimeout(quietTimer);
        const remaining = deadline - Date.now();
        if (remaining <= 0) { triggerNow(); return; }
        quietTimer = setTimeout(triggerNow, Math.min(HYDRATION_QUIET_MS, remaining));
      };

      if (document.body) {
        tempObs = new MutationObserver(armQuiet);
        tempObs.observe(document.body, { childList: true, subtree: true });
      }
      armQuiet();
    };

    const afterLoad = () => {
      if (typeof window.requestIdleCallback === "function") window.requestIdleCallback(startQuietWindow, { timeout: 1200 });
      else setTimeout(startQuietWindow, 250);
    };
    if (document.readyState === "complete") afterLoad();
    else window.addEventListener("load", afterLoad, { once: true });
  }

  function teardown() {
    if (disposed) return;
    disposed = true;
    clearAllRenderedState(true);
    stopHeartbeat();
    for (const t of [reconnectTimer, toastTimer, hoverCloseTimer, mutationDebounceTimer]) if (t) clearTimeout(t);
    if (urlWatchTimer) clearInterval(urlWatchTimer);
    if (flushReadRaf) cancelAnimationFrame(flushReadRaf);
    if (imgOverlaySyncRaf) cancelAnimationFrame(imgOverlaySyncRaf);
    for (const obs of mutationObservers.values()) { try { obs.disconnect(); } catch {} }
    mutationObservers.clear();
    if (port) { try { port.disconnect(); } catch {} port = null; }
    for (const [node, type, fn, opts] of bindings.splice(0)) { try { node.removeEventListener(type, fn, opts); } catch {} }
    if (onStorageChanged) { try { chrome.storage.onChanged.removeListener(onStorageChanged); } catch {} onStorageChanged = null; }
    if (onRuntimeMessage) { try { chrome.runtime.onMessage.removeListener(onRuntimeMessage); } catch {} onRuntimeMessage = null; }
    if (ui?.host) { try { ui.host.remove(); } catch {} }
    ui = null;
  }

  function loadPublicSettings() {
    if (!settingsReadyPromise) {
      settingsReadyPromise = chrome.runtime.sendMessage({ type: "GET_PUBLIC_SETTINGS" })
        .then((res) => {
          if (res?.ok && res.settings) {
            settings = Shared.sanitizePublicSettings(res.settings);
            if (!isActive) displayMode = settings.displayMode;
          }
          return settings;
        })
        .catch(() => settings);
    }
    return settingsReadyPromise;
  }

  function registerExtensionListeners() {
    onStorageChanged = (changes, area) => {
      if (disposed || area !== "local") return;
      const updated = {};
      let touched = false;
      for (const k of Shared.PUBLIC_SETTING_KEYS) {
        if (changes[k]) { updated[k] = changes[k].newValue; touched = true; }
      }
      if (!touched) return;
      const prevTheme = settings.bilingualTheme;
      const prevAutoImg = settings.autoTranslateImages;
      settings = Shared.sanitizePublicSettings({ ...settings, ...updated });
      if (ui) syncFloatingUI();
      if (prevTheme !== settings.bilingualTheme && isActive) {
        runWithObserversPaused(() => {
          for (const rec of blockRecords.values()) applyModeToRecord(rec);
        });
      }
      if (!prevAutoImg && settings.autoTranslateImages && isActive && displayMode !== "original") {
        scanCandidateImages(document.body);
      }
    };
    chrome.storage.onChanged.addListener(onStorageChanged);

    // Register synchronously before any async init await so immediate post-injection commands never race.
    const actionHandlers = {
      LP_TOGGLE_TRANSLATE: () => toggleTranslate(),
      LP_CYCLE_MODE: () => cycleDisplayMode(),
      LP_SET_MODE: (msg) => setDisplayMode(msg.displayMode),
      LP_RETRANSLATE: () => startTranslation({ freshRetranslate: true }),
      LP_RETRY_FAILED: () => { retryAllFailed(); return getStatusPayload(); },
      LP_TRANSLATE_IMAGE_URL: (msg) => { translateImageByUrl(msg.srcUrl); return getStatusPayload(); }
    };

    onRuntimeMessage = (msg, _sender, sendResponse) => {
      if (disposed || !msg || typeof msg.type !== "string") return false;
      if (msg.type === "LP_PING") { sendResponse({ ok: true }); return false; }
      if (msg.type === "LP_GET_STATUS") { sendResponse(getStatusPayload()); return false; }

      const handler = actionHandlers[msg.type];
      if (!handler) return false;
      loadPublicSettings()
        .then(() => { if (!disposed) sendResponse(handler(msg)); })
        .catch(() => { if (!disposed) sendResponse(getStatusPayload()); });
      return true;
    };
    chrome.runtime.onMessage.addListener(onRuntimeMessage);
  }

  async function init() {
    registerExtensionListeners();
    await loadPublicSettings();
    if (disposed) return;

    const host = Shared.normalizeHostname(location.hostname);
    const isBlocked = Shared.isDomainListed(settings.blockedDomains, host);
    if (!isBlocked && settings.showFloatingBall) ensureFloatingUI();
    if (!isBlocked && Shared.isDomainListed(settings.autoTranslateDomains, host)) {
      scheduleHydrationSafeAutoTranslate();
    }

    // Disconnect port cleanly before entering bfcache so Chrome never logs a forced channel close.
    bind(window, "pagehide", () => {
      stopHeartbeat();
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
      if (port) {
        const active = port;
        port = null;
        try { active.disconnect(); } catch {}
      }
    });

    bind(window, "pageshow", (event) => {
      if (event.persisted && isActive && displayMode !== "original" && hasInflightWork()) {
        scheduleReconnectAndReplay();
      }
    });
    bind(window, "popstate", handleSpaNavigation);
    bind(window, "hashchange", handleSpaNavigation);
    bind(document, "pointermove", handleImageHoverPointerMove, { passive: true });
    bind(window, "scroll", scheduleImageOverlaySync, { passive: true, capture: true });
    bind(window, "resize", scheduleImageOverlaySync, { passive: true });
    if (window.navigation?.addEventListener) {
      bind(window.navigation, "navigatesuccess", handleSpaNavigation);
    } else {
      urlWatchTimer = setInterval(() => {
        if (isActive && location.href !== lastHref) handleSpaNavigation();
      }, 1000);
    }
  }

  window.__lingopageLoaded = Object.freeze({ alive, dispose: teardown });
  init();
})();
