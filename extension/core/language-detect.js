(() => {
  if (globalThis.LingoPageLang) return;

  const PLACEHOLDER_TAG_RE = /<\/?a\d+>|<x\d+\s*\/?>/g;
  const SKIP_PATTERNS = [
    /^[\s\d.,:%$€£¥₩₹+\-–—/\\()[\]{}#@*~^=|<>°℃℉]+$/, // Pure numbers/symbols
    /^v?\d+(?:\.\d+){1,4}(?:-[0-9a-z.-]+)?(?:\+[0-9a-z.-]+)?$/i, // Semver
    /^(?:just now|now|today|yesterday|tomorrow|\d+\s*(?:s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days|w|wk|wks|week|weeks|mo|mos|month|months|y|yr|yrs|year|years)(?:\s+ago)?|刚刚|\d+\s*(?:秒|分钟|小时|天|周|个月|年)前)$/i,
    /^(?:https?:\/\/\S+|www\.\S+|[\w.+-]+@[\w-]+\.[\w.-]+)$/i, // URL/email
    /^(?:@[a-z0-9_.-]+|#[a-z0-9_.-]+)$/i, // @handle / #tag
    /^@?[A-Za-z0-9_.-]+\s*\/\s*[A-Za-z0-9_.-]+$/, // owner / repo
    /^(?:\(\s*\(\s*\)\s*=>|\(\s*function\s*\(|function\s+\w*\s*\(|(?:window|document|globalThis)\.\w+\s*=|(?:var|let|const)\s+\w+\s*=)[\s\S]*[;})]$/ // Inline JS script blob
  ];
  const CODE_IDENT_RE = /^(?:[a-z_][a-z0-9_]*\.[a-z0-9_.-]+|[a-z]+(?:[A-Z][a-z0-9]+){1,}|[A-Z0-9]+(?:_[A-Z0-9]+){1,}|[a-z0-9]+(?:_[a-z0-9]+){1,}|--?[a-z0-9-]+|\/[\w./-]+|[A-Za-z]:\\[\w.\\-]+|@?[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)+)$/;

  const KANA_RE = /[\u3040-\u309f\u30a0-\u30ff\uff66-\uff9d]/g;
  const HANGUL_RE = /[\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]/g;
  const HAN_RE = /[\u4e00-\u9fff\u3400-\u4dbf]/g;
  const LATIN_RE = /[A-Za-z\u00c0-\u024f]/g;
  const CYRILLIC_RE = /[\u0400-\u04ff]/g;
  const ARABIC_RE = /[\u0600-\u06ff]/g;
  const LETTER_RE = /\p{L}/gu;
  const LATIN_WORD_RE = /[A-Za-z\u00c0-\u024f]{2,}/g;

  const EN_STOPWORDS = new Set([
    "the", "and", "that", "have", "for", "not", "with", "you", "this", "but",
    "his", "from", "they", "say", "her", "she", "will", "one", "all", "would",
    "there", "their", "what", "about", "which", "when", "make", "can", "like",
    "time", "just", "know", "take", "into", "year", "your", "some", "could",
    "them", "other", "than", "then", "now", "only", "come", "its", "over",
    "also", "after", "use", "how", "our", "work", "first", "well", "way",
    "even", "new", "want", "because", "any", "these", "give", "most", "are", "was", "were", "been"
  ]);

  const UNIVERSAL_SHORT_SKIP = new Set([
    "ok", "id", "ui", "ux", "ai", "ml", "js", "ts", "css", "html", "http", "https",
    "api", "sdk", "cli", "gui", "url", "uri", "cpu", "gpu", "ram", "ssd", "os",
    "pr", "ci", "cd", "qa", "db", "sql", "json", "xml", "yaml", "toml", "csv",
    "pdf", "png", "jpg", "svg", "gif", "mp4", "utf-8", "ascii", "github", "npm", "git"
  ]);

  const TARGET_SCRIPT_MAP = Object.freeze({ "zh-CN": "zh", "zh-TW": "zh", ja: "ja", ko: "ko", ru: "ru", ar: "ar" });

  const count = (text, re) => (text.match(re) || []).length;

  function stripPlaceholdersForDetection(text) {
    return String(text || "").replace(PLACEHOLDER_TAG_RE, " ").replace(/\s+/g, " ").trim();
  }

  function isNoiseClean(clean, options = {}) {
    if (!clean || SKIP_PATTERNS.some((re) => re.test(clean))) return true;
    const totalLetters = count(clean, LETTER_RE);
    if (totalLetters === 0 || UNIVERSAL_SHORT_SKIP.has(clean.toLowerCase())) return true;

    const cjkCount = count(clean, HAN_RE) + count(clean, KANA_RE) + count(clean, HANGUL_RE);
    const singleWord = !/\s/.test(clean);

    if (singleWord) {
      if (CODE_IDENT_RE.test(clean)) return true;
      if (cjkCount === 0) {
        if (totalLetters <= 2 || (!options.isCompactUi && totalLetters <= 3 && clean === clean.toUpperCase())) {
          return true;
        }
      } else if (cjkCount === 1 && !options.isCompactUi) {
        return true;
      }
    }

    if (!options.isCompactUi && cjkCount === 0 && !options.isHeading) {
      const latinWords = clean.match(LATIN_WORD_RE) || [];
      if (totalLetters - count(clean, LATIN_RE) === 0 && latinWords.length < 2 && clean.length < 14) {
        return true;
      }
    }
    return false;
  }

  function detectScriptClean(clean) {
    const totalLetters = clean ? count(clean, LETTER_RE) : 0;
    if (totalLetters === 0) return { script: "unknown", totalLetters: 0 };

    const kana = count(clean, KANA_RE);
    const han = count(clean, HAN_RE);
    const latin = count(clean, LATIN_RE);
    // NB5: Kana presence immediately signals Japanese so kanji-heavy Japanese is never mistaken for Chinese.
    if (kana >= 2 || (kana >= 1 && kana / Math.max(1, kana + han + latin) >= 0.05)) {
      return { script: "ja", totalLetters };
    }
    const hangul = count(clean, HANGUL_RE);
    if (hangul >= 2 && hangul / totalLetters >= 0.35) return { script: "ko", totalLetters };

    if (han >= 2 && han / totalLetters >= 0.55) {
      const latinWords = clean.match(LATIN_WORD_RE) || [];
      if (latinWords.length >= 6 && latin / totalLetters >= 0.32) return { script: "mixed", totalLetters };
      return { script: "zh", totalLetters };
    }
    if (count(clean, CYRILLIC_RE) >= 2 && count(clean, CYRILLIC_RE) / totalLetters >= 0.6) return { script: "ru", totalLetters };
    if (count(clean, ARABIC_RE) >= 2 && count(clean, ARABIC_RE) / totalLetters >= 0.6) return { script: "ar", totalLetters };
    if (latin >= 2 && latin / totalLetters >= 0.6) return { script: "latin", totalLetters };
    return { script: "mixed", totalLetters };
  }

  function looksStronglyEnglish(clean) {
    if (/[\u00c0-\u024f]/.test(clean)) return false;
    const words = clean.toLowerCase().match(/[a-z]{2,}/g) || [];
    if (words.length < 5) return false;
    let hits = 0;
    for (const w of words) if (EN_STOPWORDS.has(w)) hits += 1;
    return hits >= 2 && hits / words.length >= 0.22;
  }

  function shouldTranslateSegment(serializedText, targetLanguage, options = {}) {
    const clean = stripPlaceholdersForDetection(serializedText);
    if (isNoiseClean(clean, options)) return { shouldTranslate: false, reason: "noise" };

    const { script } = detectScriptClean(clean);
    if (TARGET_SCRIPT_MAP[targetLanguage] === script) {
      return { shouldTranslate: false, reason: "already_target" };
    }
    if (targetLanguage === "en" && script === "latin" && looksStronglyEnglish(clean)) {
      return { shouldTranslate: false, reason: "already_target" };
    }
    return { shouldTranslate: true, reason: "ok", detected: script };
  }

  const api = Object.freeze({
    stripPlaceholdersForDetection,
    isNoiseOrNonTranslatable: (raw, opts) => isNoiseClean(stripPlaceholdersForDetection(raw), opts),
    detectDominantScript: (raw) => detectScriptClean(stripPlaceholdersForDetection(raw)),
    shouldTranslateSegment
  });

  globalThis.LingoPageLang = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})();
