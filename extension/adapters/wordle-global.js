// Wordle Unlimited adapter: read-only DOM board parser for wordle.global/en/unlimited (reuses Wordle solver).

(function () {
  // UNVERIFIED SELECTOR: refine once live HTML snapshots from wordle.global are captured.
  const ROW_SELECTORS = [
    '[class*="row" i]',
    '[role="group"][aria-label*="row" i]',
    '[data-testid="board"] > div',
  ];
  const TILE_SELECTORS = [
    "[data-state]",
    '[class*="tile" i]',
    '[class*="cell" i]',
    '[role="img"]',
  ];

  function parseTileState(tile) {
    const dataState = (tile.getAttribute("data-state") || "").toLowerCase();
    if (dataState === "correct") return "G";
    if (dataState === "present") return "Y";
    if (dataState === "absent") return "B";

    const aria = (tile.getAttribute("aria-label") || "").toLowerCase();
    if (/\bcorrect\b/.test(aria)) return "G";
    if (/\bpresent\b/.test(aria)) return "Y";
    if (/\babsent\b|\bnot in word\b/.test(aria)) return "B";

    const cls = String(tile.className || "").toLowerCase();
    if (/\b(correct|green|hit)\b/.test(cls)) return "G";
    if (/\b(present|yellow|almost)\b/.test(cls)) return "Y";
    if (/\b(absent|gray|grey|wrong|miss)\b/.test(cls)) return "B";
    return null;
  }

  function parseTileLetter(tile) {
    const txt = String(tile.textContent || "").trim().toUpperCase();
    if (/^[A-Z]$/.test(txt)) return txt;

    const aria = String(tile.getAttribute("aria-label") || "");
    const m =
      aria.match(/\b([A-Za-z])\s*,\s*(?:correct|present|absent)/i) ||
      aria.match(/letter\s+([A-Za-z])\b/i);
    return m ? m[1].toUpperCase() : null;
  }

  function findRows() {
    for (const sel of ROW_SELECTORS) {
      const nodes = document.querySelectorAll(sel);
      if (nodes.length >= 1) return Array.from(nodes);
    }
    return [];
  }

  function readBoard() {
    const rows = findRows();
    const evaluated = [];

    for (const row of rows) {
      let tiles = [];
      for (const sel of TILE_SELECTORS) {
        const found = row.querySelectorAll(sel);
        if (found.length === 5) {
          tiles = Array.from(found);
          break;
        }
      }
      if (tiles.length !== 5) continue;

      let guess = "";
      let pattern = "";
      let complete = true;
      for (const tile of tiles) {
        const letter = parseTileLetter(tile);
        const state = parseTileState(tile);
        if (!letter || !state) {
          complete = false;
          break;
        }
        guess += letter;
        pattern += state;
      }

      if (complete && guess.length === 5 && pattern.length === 5) {
        evaluated.push({ guess, pattern });
      }
    }

    return evaluated;
  }

  function isSolved(rows) {
    return rows.some((r) => r.pattern === "GGGGG");
  }

  function getPhase() {
    const rows = readBoard();
    if (isSolved(rows) || rows.length >= 6) return "results";
    return "answering";
  }

  function readProgress() {
    const rows = readBoard();
    return {
      index: Math.min(6, isSolved(rows) ? rows.length : rows.length + 1),
      total: 6,
    };
  }

  function readPrompt() {
    const rows = readBoard();
    // Fresh board (including after clicking "Play again") cleanly emits the opening prompt.
    if (rows.length === 0) {
      return { index: 1, total: 6, text: "Wordle — opening move" };
    }
    if (isSolved(rows)) {
      const win = rows.find((r) => r.pattern === "GGGGG");
      return {
        index: rows.length,
        total: 6,
        text: `Wordle — solved in ${rows.length}/6: ${win.guess}`,
      };
    }
    const summary = rows.map((r) => `${r.guess}(${r.pattern})`).join(", ");
    return {
      index: Math.min(6, rows.length + 1),
      total: 6,
      text: `Wordle — ${rows.length}/6 guesses: ${summary}`,
    };
  }

  function getRoot() {
    return (
      document.querySelector('[data-testid="board"]') ||
      document.querySelector("main") ||
      document.body ||
      document.documentElement
    );
  }

  window.__vicioAdapters = window.__vicioAdapters || [];
  if (window.__vicioAdapters.some((a) => a.id === "wordle-unlimited")) return;
  window.__vicioAdapters.push({
    id: "wordle-unlimited",
    game: "wordle",
    family: "word-puzzle",
    direction: "exact",
    scoring: { direction: "exact" },

    matches(url) {
      try {
        const { hostname, pathname } = new URL(url);
        const hostOk = hostname === "wordle.global" || hostname.endsWith(".wordle.global");
        return hostOk && pathname.toLowerCase().startsWith("/en/unlimited");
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
    readBoard,
  });
})();
