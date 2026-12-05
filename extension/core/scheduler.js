(() => {
  if (globalThis.LingoPageScheduler) return;

  const PRIORITY_WEIGHT = Object.freeze({ P0_ACTIVE: 0, P0: 1, P1: 2, P2: 3 });

  function packSegmentsIntoBatches(segments, { priority = "P1", initialFastBatches = 0 } = {}) {
    if (!Array.isArray(segments) || segments.length === 0) return [];
    const batches = [];
    let fastRemaining = priority === "P0" ? Math.max(0, initialFastBatches) : 0;
    let idx = 0;

    while (idx < segments.length) {
      const isFast = fastRemaining > 0;
      const maxItems = isFast ? 4 : priority === "P0" ? 8 : 14;
      const maxChars = isFast ? 600 : priority === "P0" ? 1400 : 2400;
      const batch = [];
      let chars = 0;

      while (idx < segments.length && batch.length < maxItems) {
        const seg = segments[idx];
        const segLen = String(seg.text || seg.s || "").length;
        if (batch.length > 0 && chars + segLen > maxChars) break;
        batch.push(seg);
        chars += segLen;
        idx += 1;
        if (segLen >= maxChars) break;
      }

      if (batch.length > 0) {
        batches.push(batch);
        if (isFast) fastRemaining -= 1;
      }
    }
    return batches;
  }

  function parseRetryAfterMs(headerValue, nowMs = Date.now()) {
    const raw = headerValue === null || headerValue === undefined ? "" : String(headerValue).trim();
    if (!raw) return null;
    const seconds = Number(raw);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.max(500, Math.min(60000, Math.round(seconds * 1000)));
    const parsedDate = Date.parse(raw);
    return Number.isFinite(parsedDate) ? Math.max(500, Math.min(60000, parsedDate - nowMs)) : null;
  }

  function computeBackoffMs(attempt, randomFn = Math.random) {
    const base = Math.min(8000, 1000 * (2 ** Math.max(0, attempt)));
    return Math.max(400, Math.round(base + base * 0.25 * (randomFn() * 2 - 1)));
  }

  const abortError = () => Object.assign(new Error("Aborted"), { name: "AbortError" });

  // B5: SW-level global concurrency semaphore with priority ordering and global pause (429/5xx).
  class GlobalSemaphore {
    constructor(limit = 4) {
      this.limit = Math.max(1, Math.min(6, Math.round(Number(limit) || 4)));
      this.active = 0;
      this.queue = [];
      this.pausedUntil = 0;
      this.pauseTimer = null;
      this.seq = 0;
    }

    setLimit(nextLimit) {
      this.limit = Math.max(1, Math.min(6, Math.round(Number(nextLimit) || 4)));
      this._drain();
    }

    pauseFor(ms) {
      const duration = Math.max(0, Math.round(Number(ms) || 0));
      const target = Date.now() + duration;
      if (duration <= 0 || target <= this.pausedUntil) return;
      this.pausedUntil = target;
      if (this.pauseTimer) clearTimeout(this.pauseTimer);
      this.pauseTimer = setTimeout(() => {
        this.pauseTimer = null;
        this.pausedUntil = 0;
        this._drain();
      }, duration);
    }

    acquire({ priority = "P1", signal } = {}) {
      if (signal?.aborted) return Promise.reject(abortError());
      const weight = Object.prototype.hasOwnProperty.call(PRIORITY_WEIGHT, priority) ? PRIORITY_WEIGHT[priority] : PRIORITY_WEIGHT.P1;

      return new Promise((resolve, reject) => {
        const entry = { weight, seq: ++this.seq, resolve, reject, signal, onAbort: null };
        if (signal) {
          entry.onAbort = () => {
            const pos = this.queue.indexOf(entry);
            if (pos !== -1) this.queue.splice(pos, 1);
            reject(abortError());
          };
          signal.addEventListener("abort", entry.onAbort, { once: true });
        }
        this.queue.push(entry);
        this.queue.sort((a, b) => (a.weight - b.weight) || (a.seq - b.seq));
        this._drain();
      });
    }

    _drain() {
      const now = Date.now();
      if (this.pausedUntil > now) {
        if (!this.pauseTimer) {
          this.pauseTimer = setTimeout(() => {
            this.pauseTimer = null;
            this.pausedUntil = 0;
            this._drain();
          }, this.pausedUntil - now);
        }
        return;
      }

      while (this.active < this.limit && this.queue.length > 0) {
        const next = this.queue.shift();
        if (next.signal?.aborted) continue;
        if (next.signal && next.onAbort) next.signal.removeEventListener("abort", next.onAbort);
        this.active += 1;
        let released = false;
        next.resolve(() => {
          if (released) return;
          released = true;
          this.active = Math.max(0, this.active - 1);
          this._drain();
        });
      }
    }
  }

  // B5 + NB5: Segment-granularity dedup with batch-union refcount abort protection.
  class BatchInflightCoordinator {
    constructor() {
      this.segments = new Map();
      this.batches = new Map();
      this.subIndex = new Map();
      this.batchSeq = 0;
    }

    _linkSub(subId, cacheKey) {
      let keys = this.subIndex.get(subId);
      if (!keys) {
        keys = new Set();
        this.subIndex.set(subId, keys);
      }
      keys.add(cacheKey);
    }

    subscribeExisting(cacheKey, subId, handler) {
      const seg = this.segments.get(cacheKey);
      if (!seg) return false;
      seg.subscribers.set(subId, handler);
      this._linkSub(subId, cacheKey);
      return true;
    }

    registerBatch(entries) {
      const batchId = `b_${++this.batchSeq}`;
      const controller = new AbortController();
      const cacheKeys = new Set();

      for (const { cacheKey, subId, handler } of entries) {
        cacheKeys.add(cacheKey);
        let seg = this.segments.get(cacheKey);
        if (!seg) {
          seg = { subscribers: new Map(), batchId };
          this.segments.set(cacheKey, seg);
        }
        seg.subscribers.set(subId, handler);
        this._linkSub(subId, cacheKey);
      }

      this.batches.set(batchId, { cacheKeys, controller });
      return { batchId, signal: controller.signal };
    }

    _settleSegment(cacheKey, method, payload) {
      const seg = this.segments.get(cacheKey);
      if (!seg) return;
      this.segments.delete(cacheKey);

      for (const [subId, handler] of seg.subscribers.entries()) {
        const keys = this.subIndex.get(subId);
        if (keys) {
          keys.delete(cacheKey);
          if (keys.size === 0) this.subIndex.delete(subId);
        }
        try { handler?.[method]?.(payload); } catch {}
      }
    }

    resolveSegment(cacheKey, resultPayload) {
      this._settleSegment(cacheKey, "onResult", resultPayload);
    }

    failSegment(cacheKey, errorMessage) {
      this._settleSegment(cacheKey, "onError", errorMessage);
    }

    finishBatch(batchId, fallbackError = "翻译未返回该段落结果") {
      const batch = this.batches.get(batchId);
      if (!batch) return;
      this.batches.delete(batchId);
      for (const cacheKey of batch.cacheKeys) {
        if (this.segments.has(cacheKey)) this.failSegment(cacheKey, fallbackError);
      }
    }

    unsubscribe(subId) {
      const keys = this.subIndex.get(subId);
      if (!keys) return [];
      this.subIndex.delete(subId);

      const touchedBatches = new Set();
      for (const cacheKey of keys) {
        const seg = this.segments.get(cacheKey);
        if (!seg) continue;
        seg.subscribers.delete(subId);
        touchedBatches.add(seg.batchId);
      }

      const abortedBatches = [];
      for (const batchId of touchedBatches) {
        const batch = this.batches.get(batchId);
        if (!batch) continue;
        let remaining = 0;
        for (const ck of batch.cacheKeys) remaining += this.segments.get(ck)?.subscribers.size || 0;
        if (remaining === 0) {
          batch.controller.abort();
          abortedBatches.push(batchId);
          for (const ck of batch.cacheKeys) this.segments.delete(ck);
          this.batches.delete(batchId);
        }
      }
      return abortedBatches;
    }

    clearAll(reason = "配置已更新，请求已取消") {
      for (const [batchId, batch] of this.batches.entries()) {
        batch.controller.abort();
        this.batches.delete(batchId);
      }
      for (const cacheKey of Array.from(this.segments.keys())) this.failSegment(cacheKey, reason);
      this.subIndex.clear();
    }
  }

  const api = Object.freeze({
    packSegmentsIntoBatches,
    parseRetryAfterMs,
    computeBackoffMs,
    GlobalSemaphore,
    BatchInflightCoordinator
  });

  globalThis.LingoPageScheduler = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
