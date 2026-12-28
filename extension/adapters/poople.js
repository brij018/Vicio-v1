// Poople adapter: read-only DOM board parser for poople.io (4-letter BFS ladder to POOP).

(function () {
  const TARGET = "POOP";

  // UNVERIFIED SELECTOR: refine once live HTML snapshots from poople.io are captured.
  const ROW_SELECTORS = [
    "[data-word]",
    '[class*="row" i]',
    '[class*="word" i]',
    '[class*="rung" i]',
    "main li",
  ];
  const TITLE_SKIP_RE = /^(play|menu|help|info|hint|undo|done|copy|next|back|home|poop)$/i;

  function extractFourLetterWord(el) {
    if (!el) return null;
    const dataWord = String(el.getAttribute?.("data-word") || "").trim().toUpperCase();
    if (/^[A-Z]{4}$/.test(dataWord)) return dataWord;

    const tiles = el.querySelectorAll?.('[class*="tile" i], [class*="letter" i], [class*="cell" i], span');
    if (tiles && tiles.length === 4) {
      const joined = Array.from(tiles)
        .map((t) => String(t.textContent || "").trim().toUpperCase())
        .join("");
      if (/^[A-Z]{4}$/.test(joined)) return joined;
    }

    const txt = String(el.textContent || "").replace(/\s+/g, "").trim().toUpperCase();
    if (/^[A-Z]{4}$/.test(txt)) return txt;
    return null;
  }

  function readSubmittedWords() {
    const words = [];
    for (const sel of ROW_SELECTORS) {
      const nodes = document.querySelectorAll(sel);
      for (const node of nodes) {
        const w = extractFourLetterWord(node);
        if (!w) continue;
        // Skip generic 4-letter button/nav words unless it's actually a data-word attribute.
        if (!node.hasAttribute?.("data-word") && w !== TARGET && TITLE_SKIP_RE.test(w)) continue;
        if (words[words.length - 1] !== w) words.push(w);
      }
      if (words.length > 0) break;
    }
    return words;
  }

  function readLatestWord() {
    const words = readSubmittedWords();
    if (words.length === 0) return null;
    // Ignore a lone "POOP" header/target label if no starting word exists.
    if (words.length === 1 && words[0] === TARGET) return null;
    return words[words.length - 1];
  }

  function getPhase() {
    const latest = readLatestWord();
    if (!latest) return null;
    if (latest === TARGET) return "results";
    return "answering";
  }

  function readProgress() {
    const words = readSubmittedWords();
    return words.length > 0 ? { index: words.length, total: null } : null;
  }

  function readPrompt() {
    const latest = readLatestWord();
    if (!latest) return null;
    const words = readSubmittedWords();
    if (latest === TARGET) {
      return { index: words.length, total: null, text: `Poople: ${TARGET} (solved)` };
    }
    return { index: words.length, total: null, text: `Poople: ${latest} -> ${TARGET}` };
  }

  function getRoot() {
    return (
      document.querySelector('[class*="board" i]') ||
      document.querySelector("main") ||
      document.body ||
      document.documentElement
    );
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
