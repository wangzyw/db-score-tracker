/**
 * Lightweight reversible i18n engine for IIDX.DOG.
 * Loads locale dictionaries on demand from `/locales/<lang>.json` (ja.json, en.json).
 * Preserves original Chinese UI text in WeakMaps so switching languages is 100% lossless.
 */
(function () {
  const STORAGE_KEY = "iidx_lang";
  const SUPPORTED = ["zh", "ja", "en"];
  const LOCALE_VERSION = "20261215_obs2win";

  const SKIP_TAGS = new Set(["SCRIPT", "STYLE", "CODE", "PRE", "NOSCRIPT"]);
  const SKIP_CLASSES = [
    "dbr-card-title",
    "song-title",
    "score-title",
    "lib-song-title",
    "song-artist",
    "dbr-card-artist",
    "no-i18n"
  ];
  const SKIP_IDS = new Set([
    "modal-song-title",
    "display-user-name",
    "prof-dj-name",
    "prof-username",
    "prof-email",
    "prof-iidx-id",
    "prof-api-token",
    "claim-target-name",
    "bingo-js-output"
  ]);

  const origTextMap = new WeakMap();
  const origAttrMap = new WeakMap();
  const localeCache = { zh: { dict: {}, keys: [] } };

  function detectInitialLang() {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved && SUPPORTED.includes(saved)) return saved;
    const nav = (navigator.language || "zh").toLowerCase();
    if (nav.startsWith("ja")) return "ja";
    if (nav.startsWith("zh")) return "zh";
    return "en";
  }

  let currentLang = detectInitialLang();
  let isApplying = false;

  async function ensureLocaleLoaded(lang) {
    if (lang === "zh" || localeCache[lang]) return localeCache[lang];
    try {
      const res = await fetch(`/locales/${lang}.json?v=${LOCALE_VERSION}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const dict = await res.json();
      const keys = Object.keys(dict).sort((a, b) => b.length - a.length);
      localeCache[lang] = { dict, keys };
    } catch (e) {
      console.warn(`Failed to load locale ${lang}:`, e);
      localeCache[lang] = { dict: {}, keys: [] };
    }
    return localeCache[lang];
  }

  function translateString(src, lang) {
    if (!src || lang === "zh") return src;
    const entry = localeCache[lang];
    if (!entry || !entry.keys.length) return src;

    const trimmed = src.trim();
    if (!trimmed) return src;
    if (entry.dict[trimmed]) {
      return src.replace(trimmed, entry.dict[trimmed]);
    }
    if (!/[\u4e00-\u9fff]/.test(src)) return src;

    let out = src;
    const { dict, keys } = entry;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (out.includes(k)) {
        out = out.split(k).join(dict[k]);
      }
    }
    return out;
  }

  function shouldSkipElement(el) {
    if (!el || el.nodeType !== 1) return false;
    if (SKIP_TAGS.has(el.tagName)) return true;
    if (el.id && SKIP_IDS.has(el.id)) return true;
    if (el.hasAttribute("data-no-i18n")) return true;
    if (el.classList && el.classList.length) {
      for (let i = 0; i < SKIP_CLASSES.length; i++) {
        if (el.classList.contains(SKIP_CLASSES[i])) return true;
      }
    }
    return false;
  }

  function applyI18n(root = document.body) {
    if (!root || isApplying) return;
    isApplying = true;
    try {
      document.documentElement.lang = currentLang === "zh" ? "zh-CN" : currentLang;

      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          let p = node.parentElement;
          while (p && p !== root.parentElement) {
            if (shouldSkipElement(p)) return NodeFilter.FILTER_REJECT;
            p = p.parentElement;
          }
          return node.nodeValue && node.nodeValue.trim()
            ? NodeFilter.FILTER_ACCEPT
            : NodeFilter.FILTER_SKIP;
        }
      });

      const textNodes = [];
      let n;
      while ((n = walker.nextNode())) textNodes.push(n);

      for (let i = 0; i < textNodes.length; i++) {
        const node = textNodes[i];
        let orig = origTextMap.get(node);
        if (orig === undefined) {
          orig = node.nodeValue;
          origTextMap.set(node, orig);
        }
        const nextVal = translateString(orig, currentLang);
        if (node.nodeValue !== nextVal) {
          node.nodeValue = nextVal;
        }
      }

      const attrEls = root.querySelectorAll("[placeholder], [title]");
      for (let i = 0; i < attrEls.length; i++) {
        const el = attrEls[i];
        if (shouldSkipElement(el)) continue;
        let saved = origAttrMap.get(el);
        if (!saved) {
          saved = {
            placeholder: el.getAttribute("placeholder"),
            title: el.getAttribute("title")
          };
          origAttrMap.set(el, saved);
        }
        if (saved.placeholder) {
          const nextPh = translateString(saved.placeholder, currentLang);
          if (el.getAttribute("placeholder") !== nextPh) {
            el.setAttribute("placeholder", nextPh);
          }
        }
        if (saved.title) {
          const nextTitle = translateString(saved.title, currentLang);
          if (el.getAttribute("title") !== nextTitle) {
            el.setAttribute("title", nextTitle);
          }
        }
      }

      const sel = document.getElementById("lang-switcher");
      if (sel && sel.value !== currentLang) {
        sel.value = currentLang;
      }
    } finally {
      isApplying = false;
    }
  }

  async function setLang(lang) {
    if (!SUPPORTED.includes(lang)) return;
    currentLang = lang;
    localStorage.setItem(STORAGE_KEY, lang);
    await ensureLocaleLoaded(lang);
    applyI18n(document.body);
  }

  function getLang() {
    return currentLang;
  }

  function t(zhText) {
    return translateString(zhText, currentLang);
  }

  let pendingTimer = null;
  function startObserver() {
    if (!document.body) return;
    const observer = new MutationObserver(() => {
      if (isApplying || currentLang === "zh") return;
      if (pendingTimer) clearTimeout(pendingTimer);
      pendingTimer = setTimeout(() => {
        pendingTimer = null;
        applyI18n(document.body);
      }, 45);
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  window.I18N = { getLang, setLang, t, applyI18n };
  window.setSiteLanguage = setLang;

  document.addEventListener("DOMContentLoaded", async () => {
    await ensureLocaleLoaded(currentLang);
    applyI18n(document.body);
    startObserver();
  });
})();
