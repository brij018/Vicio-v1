// Poople adapter: read-only DOM board parser for poople.io (4-letter BFS ladder to POOP).

(function () {
  const TARGET = "POOP";

  // UNVERIFIED SELECTOR: refine once live HTML snapshots from poople.io are captured.
  const ROW_SELECTORS = [
    "[data-word]",
    '[data-testid*="row" i]',
    '[data-testid*="word" i]',
    '[aria-label*="word" i]',
    '[class*="row" i]',
    '[class*="rung" i]',
    '[class*="word" i]',
    "main li",
  ];
  const UI_BLACKLIST_RE =
    /^(POOP|UNDO|HINT|LAND|PLAY|MENU|HELP|INFO|DONE|COPY|NEXT|BACK|HOME|EDIT|QUIT|SKIP|MODE|MORE|TIME|BEST|RANK|RATE|NEWS|BLOG|BETA|LIVE|AUTO|DARK|SIZE|GAME|TURN|STEP|MOVE|GOAL|PATH|ZERO|TRUE|SAFE|OPEN|LOAD|SAVE|LIST|TEXT|VIEW|HIDE|SHOW|SHOP|TEAM|INFO|FREE|DAYS|WINS|LOST|HARD|EASY)$/i;

  let lastLoggedWord = null;

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    if (el.closest?.("#vicio-overlay-host")) return false;
    const style = window.getComputedStyle ? window.getComputedStyle(el) : null;
    if (style && (style.display === "none" || style.visibility === "hidden" || style.opacity === "0")) {
      return false;
    }
    const rect = typeof el.getBoundingClientRect === "function" ? el.getBoundingClientRect() : null;
    return !rect || (rect.width > 0 && rect.height > 0);
  }

  function extractFourLetterWord(el) {
    if (!el || !isVisible(el)) return null;
    const dataWord = String(el.getAttribute?.("data-word") || "").trim().toUpperCase();
    if (/^[A-Z]{4}$/.test(dataWord)) return { word: dataWord, explicit: true };

    const tiles = el.querySelectorAll?.('[class*="tile" i], [class*="letter" i], [class*="cell" i], span');
    if (tiles && tiles.length === 4) {
      const joined = Array.from(tiles)
        .map((t) => String(t.textContent || "").trim().toUpperCase())
        .join("");
      if (/^[A-Z]{4}$/.test(joined)) return { word: joined, explicit: false };
    }

    const txt = String(el.textContent || "").replace(/\s+/g, "").trim().toUpperCase();
    if (/^[A-Z]{4}$/.test(txt)) return { word: txt, explicit: false };
    return null;
  }

  function readSubmittedWords() {
    const words = [];

    // 1. Structured tile / row / data-word scan
    for (const sel of ROW_SELECTORS) {
      const nodes = document.querySelectorAll(sel);
      for (const node of nodes) {
        const res = extractFourLetterWord(node);
        if (!res) continue;
        const { word, explicit } = res;
        if (!explicit && UI_BLACKLIST_RE.test(word)) continue;
        if (words[words.length - 1] !== word) words.push(word);
      }
      if (words.length > 0) return words;
    }

    // 2. Fallback: scan visible 4-letter uppercase tokens inside game container
    const container = document.querySelector("main") || document.body;
    if (!container) return words;
    const nodes = container.querySelectorAll("div, span, p, button, li");
    for (const el of nodes) {
      if (!isVisible(el) || el.children.length > 0) continue;
      if (el.tagName === "BUTTON") continue;
      const txt = String(el.textContent || "").trim();
      if (/^[A-Z]{4}$/.test(txt) && !UI_BLACKLIST_RE.test(txt)) {
        if (words[words.length - 1] !== txt) words.push(txt);
      }
    }
    return words;
  }

  function readLatestWord() {
    const words = readSubmittedWords();
    if (words.length === 0) return null;
    const latest = words[words.length - 1];
    if (latest !== lastLoggedWord) {
      lastLoggedWord = latest;
      console.log("[Vicio Poople] word:", latest, { rowCount: words.length, words });
    }
    return latest;
  }

  function getPhase() {
    const latest = readLatestWord();
    if (latest === TARGET) return "results";
    return "answering";
  }

  function readProgress() {
    const words = readSubmittedWords();
    return words.length > 0 ? { index: words.length, total: null } : null;
  }

  function readPrompt() {
    const words = readSubmittedWords();
    if (words.length === 0) return null;
    const latest = readLatestWord();
    if (latest === TARGET) {
      return { index: words.length, total: null, text: `Poople: ${TARGET} -> ${TARGET}` };
    }
    return { index: words.length, total: null, text: `Poople: ${latest} -> ${TARGET}` };
  }

  function getRoot() {
    return document.body || document.documentElement;
  }

  window.__vicioAdapters = window.__vicioAdapters || [];
  if (window.__vicioAdapters.some((a) => a.id === "poople")) return;
  window.__vicioAdapters.push({
    id: "poople",
    game: "poople",
    family: "word-ladder",
    direction: "exact",
    scoring: { direction: "exact" },

    matches(url) {
      try {
        const { hostname } = new URL(url);
        return hostname === "poople.io" || hostname.endsWith(".poople.io");
      } catch {
        return false;
      }
    },

    getRoot,
    getPhase,
    readProgress,
    readPrompt,
    readTimer: () => null,
    findInput: () => null,
    findSubmit: () => null,
    readReject: () => null,
    getFeedbackKind: () => null,
    readResult: () => null,
    readCorrection: () => null,
    readSubmittedWords,
  });
})();
