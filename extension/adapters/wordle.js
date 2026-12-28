// Wordle adapter: read-only DOM board parser for nytimes.com/games/wordle (deterministic solver).

(function () {
  // UNVERIFIED SELECTOR: refine once live HTML snapshots from NYT Wordle are captured.
  const ROW_SELECTORS = [
    '[class*="Row-module_row"]',
    '[role="group"][aria-label*="Row" i]',
    '[class*="Board-module_board"] > div',
  ];
  const TILE_SELECTORS = [
    "[data-state]",
    "[data-status]",
    '[class*="Tile-module_tile"]',
    '[role="img"]',
  ];

  let lastLoggedPrompt = null;

  function parseBgColorState(tile) {
    if (!window.getComputedStyle) return null;
    const bg = window.getComputedStyle(tile).backgroundColor || "";
    const m = bg.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/i);
    if (!m) return null;
    const r = Number(m[1]);
    const g = Number(m[2]);
    const b = Number(m[3]);
    const a = m[4] !== undefined ? Number(m[4]) : 1;
    if (a < 0.25) return null;

    // Green / emerald
    if (g > r + 15 && g > b + 15 && g >= 90) return "G";
    // Yellow / amber / gold
    if (r > 135 && g > 110 && b < 120 && r > b + 35) return "Y";
    // Dark gray / charcoal / black (skip pure transparent/white blanks)
    const spread = Math.max(r, g, b) - Math.min(r, g, b);
    if (spread <= 28 && r >= 25 && r <= 150) return "B";
    return null;
  }

  function parseTileState(tile) {
    const rawState = (
      tile.getAttribute("data-state") ||
      tile.getAttribute("data-status") ||
      ""
    ).toLowerCase();
    if (rawState === "empty" || rawState === "tbd") return null;
    if (rawState === "correct") return "G";
    if (rawState === "present") return "Y";
    if (rawState === "absent") return "B";

    const aria = (tile.getAttribute("aria-label") || "").toLowerCase();
    if (/\bempty\b|\btbd\b/.test(aria)) return null;
    if (/\bcorrect\b/.test(aria)) return "G";
    if (/\bpresent in another position\b|\bpresent\b|\belsewhere\b|\bmisplaced\b/.test(aria)) return "Y";
    if (/\babsent\b|\bnot in word\b|\bwrong\b/.test(aria)) return "B";

    const cls = Array.from(tile.classList || []).join(" ").toLowerCase();
    if (/\b(tbd|empty|pending)\b/.test(cls)) return null;
    if (/\b(correct|green|emerald|hit)\b/.test(cls)) return "G";
    if (/\b(present|yellow|amber|gold|elsewhere|misplaced|almost)\b/.test(cls)) return "Y";
    if (/\b(absent|gray|grey|charcoal|wrong|miss)\b/.test(cls)) return "B";

    return parseBgColorState(tile);
  }

  function parseTileLetter(tile) {
    const txt = String(tile.textContent || "").trim().toUpperCase();
    if (/^[A-Z]$/.test(txt)) return txt;

    const aria = String(tile.getAttribute("aria-label") || "");
    const m =
      aria.match(/(?:letter\s*,\s*|\d+(?:st|nd|rd|th)\s+letter\s*,\s*)([A-Za-z])\s*,/i) ||
      aria.match(/\b([A-Za-z])\s*,\s*(?:correct|present|absent|not in word|elsewhere|misplaced)/i) ||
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

  function buildCluePrompt(rows) {
    const greens = new Map();
    const yellows = new Set();
    const posLetters = new Set();
    const rawAbsents = new Set();

    for (const { guess, pattern } of rows) {
      for (let i = 0; i < 5; i++) {
        const ch = guess[i];
        const st = pattern[i];
        if (st === "G") {
          greens.set(i + 1, ch);
          posLetters.add(ch);
        } else if (st === "Y") {
          yellows.add(`${i + 1}=${ch}`);
          posLetters.add(ch);
        } else {
          rawAbsents.add(ch);
        }
      }
    }

    const absentOnly = [...rawAbsents].filter((ch) => !posLetters.has(ch));
    const parts = [`rows: ${rows.map((r) => `${r.guess}=${r.pattern}`).join(",")}`];
    if (greens.size > 0) {
      const gList = [...greens.entries()].sort((a, b) => a[0] - b[0]).map(([p, c]) => `${p}=${c}`);
      parts.push(`green:${gList.join(",")}`);
    }
    if (yellows.size > 0) {
      parts.push(`yellow:${[...yellows].join(",")}`);
    }
    if (absentOnly.length > 0) {
      parts.push(`absent:${absentOnly.join(",")}`);
    }
    return `Wordle | ${parts.join(" | ")}`;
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
    let text;
    if (rows.length === 0) {
      text = "Wordle — opening move";
    } else if (isSolved(rows)) {
      const win = rows.find((r) => r.pattern === "GGGGG");
      text = `Wordle — solved in ${rows.length}/6: ${win.guess}`;
    } else {
      text = buildCluePrompt(rows);
    }

    if (text !== lastLoggedPrompt) {
      lastLoggedPrompt = text;
      console.log("[Vicio Wordle] parsed:", { rows, prompt: text });
    }

    return {
      index: rows.length === 0 ? 1 : isSolved(rows) ? rows.length : Math.min(6, rows.length + 1),
      total: 6,
      text,
    };
  }

  function getRoot() {
    return document.body || document.documentElement;
  }

  window.__vicioAdapters = window.__vicioAdapters || [];
  if (window.__vicioAdapters.some((a) => a.id === "wordle")) return;
  window.__vicioAdapters.push({
    id: "wordle",
    game: "wordle",
    family: "word-puzzle",
    direction: "exact",
    scoring: { direction: "exact" },

    matches(url) {
      try {
        const { hostname, pathname } = new URL(url);
        const hostOk = hostname === "nytimes.com" || hostname === "www.nytimes.com";
        return hostOk && pathname.toLowerCase().startsWith("/games/wordle");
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
