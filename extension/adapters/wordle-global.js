// Wordle Unlimited adapter: read-only light+shadow DOM parser for wordle.global/en/unlimited.

(function () {
  // UNVERIFIED SELECTOR: resilient multi-strategy heuristics for wordle.global/en/unlimited.
  const ROW_SELECTORS = [
    '[class*="row" i]',
    '[role="group"][aria-label*="row" i]',
    '[data-testid="board"] > div',
    '[class*="grid-cols-5" i]',
    ".grid-cols-5",
  ];
  const TILE_SELECTORS = [
    "[data-state]",
    "[data-status]",
    "[data-testid]",
    '[class*="tile" i]',
    '[class*="cell" i]',
    '[role="img"]',
  ];
  const KEYBOARD_SKIP_RE = /\b(keyboard|keypad|keys|keyrow|toolbar|qwerty)\b/i;

  let lastLoggedSig = null;

  function collectRoots() {
    const roots = [document];
    const seen = new Set([document]);
    const queue = [document.documentElement || document.body].filter(Boolean);
    let inspected = 0;

    while (queue.length > 0 && inspected < 4000) {
      const el = queue.shift();
      inspected += 1;
      if (!el || el.id === "vicio-overlay-host") continue;
      if (el.shadowRoot && !seen.has(el.shadowRoot)) {
        seen.add(el.shadowRoot);
        roots.push(el.shadowRoot);
        for (const child of el.shadowRoot.children || []) queue.push(child);
      }
      for (const child of el.children || []) queue.push(child);
    }
    return roots;
  }

  function isInsideKeyboardOrOverlay(el) {
    if (!el || typeof el.closest !== "function") return false;
    if (el.closest("#vicio-overlay-host")) return true;
    const kb = el.closest('[class*="keyboard" i], [class*="keypad" i], [role="toolbar"], [aria-label*="keyboard" i]');
    if (kb) return true;
    // Skip any row whose ancestor/self contains keyboard-like control buttons (Enter/Backspace/Delete).
    const btns = el.querySelectorAll ? el.querySelectorAll("button") : [];
    if (btns.length >= 5) return true;
    for (const b of btns) {
      const txt = String(b.textContent || "").trim();
      if (/^(enter|del|delete|backspace|↵|⌫)$/i.test(txt)) return true;
    }
    return false;
  }

  function parseRgb(colorStr) {
    const m = String(colorStr || "").match(
      /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/i
    );
    if (!m) return null;
    const a = m[4] !== undefined ? Number(m[4]) : 1;
    if (a < 0.25) return null;
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) };
  }

  function classifyRgb(rgb) {
    if (!rgb) return null;
    const { r, g, b } = rgb;
    // Green / emerald (e.g. #538d4e, #6aaa64, #16a34a, #22c55e, #10b981)
    if (g > r + 15 && g > b + 15 && g >= 90) return "G";
    // Yellow / amber / gold (e.g. #b59f3b, #c9b458, #eab308, #f59e0b)
    if (r > 135 && g > 110 && b < 120 && r > b + 35) return "Y";
    // Dark gray / charcoal / slate (e.g. #3a3a3c, #787c7e, #52525b, #4b5563)
    const spread = Math.max(r, g, b) - Math.min(r, g, b);
    if (spread <= 30 && r >= 30 && r <= 155) return "B";
    return null;
  }

  function parseBgOrBorderState(tile) {
    if (!window.getComputedStyle) return null;
    const style = window.getComputedStyle(tile);
    const bgState = classifyRgb(parseRgb(style.backgroundColor));
    if (bgState) return bgState;
    return classifyRgb(parseRgb(style.borderColor || style.borderTopColor));
  }

  function parseTileState(tile) {
    const attrs = [
      tile.getAttribute?.("data-state") || "",
      tile.getAttribute?.("data-status") || "",
      tile.getAttribute?.("data-testid") || "",
    ]
      .join(" ")
      .toLowerCase();

    const explicitTbd = /\b(empty|tbd|pending|idle|blank)\b/.test(attrs);
    if (explicitTbd) return { state: null, explicitTbd: true };
    if (/\b(correct|green|hit|right)\b/.test(attrs)) return { state: "G", explicitTbd: false };
    if (/\b(present|yellow|amber|gold|elsewhere|misplaced)\b/.test(attrs)) {
      return { state: "Y", explicitTbd: false };
    }
    if (/\b(absent|gray|grey|wrong|miss)\b/.test(attrs)) return { state: "B", explicitTbd: false };

    const aria = String(tile.getAttribute?.("aria-label") || "").toLowerCase();
    if (/\b(empty|tbd|blank)\b/.test(aria)) return { state: null, explicitTbd: true };
    if (/\bcorrect\b|\bright spot\b/.test(aria)) return { state: "G", explicitTbd: false };
    if (/\bwrong position\b|\bpresent\b|\belsewhere\b|\bmisplaced\b/.test(aria)) {
      return { state: "Y", explicitTbd: false };
    }
    if (/\babsent\b|\bnot in word\b|\bwrong\b/.test(aria)) return { state: "B", explicitTbd: false };

    const cls = Array.from(tile.classList || []).join(" ").toLowerCase();
    if (/\b(tbd|empty|pending)\b/.test(cls)) return { state: null, explicitTbd: true };
    if (/\b(correct|green|emerald|hit)\b/.test(cls)) return { state: "G", explicitTbd: false };
    if (/\b(present|yellow|amber|gold|elsewhere|misplaced|almost)\b/.test(cls)) {
      return { state: "Y", explicitTbd: false };
    }
    if (/\b(absent|gray|grey|wrong|miss)\b/.test(cls)) return { state: "B", explicitTbd: false };

    return { state: parseBgOrBorderState(tile), explicitTbd: false };
  }

  function parseTileLetter(tile) {
    const txt = String(tile.textContent || "").trim().toUpperCase();
    if (/^[A-Z]$/.test(txt)) return txt;

    const aria = String(tile.getAttribute?.("aria-label") || "");
    const m =
      aria.match(/(?:letter\s*,\s*|\d+(?:st|nd|rd|th)\s+letter\s*,\s*)([A-Za-z])\s*,/i) ||
      aria.match(/\b([A-Za-z])\s*,\s*(?:correct|present|absent|wrong|not in word|elsewhere|misplaced)/i) ||
      aria.match(/letter\s+([A-Za-z])\b/i);
    return m ? m[1].toUpperCase() : null;
  }

  function getTilesForRow(row) {
    // Prefer direct 5 children when row is a grid/flex container of 5 tiles.
    if (row.children && row.children.length === 5) {
      const kids = Array.from(row.children);
      if (kids.every((k) => k.tagName !== "BUTTON" && String(k.textContent || "").trim().length <= 1)) {
        return kids;
      }
    }
    for (const sel of TILE_SELECTORS) {
      const found = row.querySelectorAll ? row.querySelectorAll(sel) : [];
      if (found.length === 5) return Array.from(found);
    }
    return [];
  }

  function findCandidateRows(root) {
    const results = [];
    const seen = new Set();

    // 1. Semantic row selectors
    for (const sel of ROW_SELECTORS) {
      let nodes = [];
      try {
        nodes = root.querySelectorAll(sel);
      } catch {
        continue;
      }
      for (const node of nodes) {
        if (seen.has(node) || isInsideKeyboardOrOverlay(node)) continue;
        const cls = String(node.className || "");
        if (KEYBOARD_SKIP_RE.test(cls)) continue;
        seen.add(node);
        results.push(node);
      }
    }
    if (results.length > 0) return results;

    // 2. Structural fallback: any container with exactly 5 single-char non-button children
    const scope = root.querySelector?.("main") || root;
    const all = scope.querySelectorAll ? scope.querySelectorAll("div, ul, section") : [];
    for (const el of all) {
      if (seen.has(el) || isInsideKeyboardOrOverlay(el)) continue;
      if (!el.children || el.children.length !== 5) continue;
      const kids = Array.from(el.children);
      if (kids.some((k) => k.tagName === "BUTTON")) continue;
      if (kids.every((k) => String(k.textContent || "").trim().length <= 1)) {
        seen.add(el);
        results.push(el);
      }
    }
    return results;
  }

  function readBoard() {
    const roots = collectRoots();
    const evaluated = [];
    const seenRowKeys = new Set();

    for (const root of roots) {
      const rows = findCandidateRows(root);
      for (const row of rows) {
        const tiles = getTilesForRow(row);
        if (tiles.length !== 5) continue;

        let guess = "";
        const states = [];
        let resolvedCount = 0;
        let hasInvalid = false;

        for (const tile of tiles) {
          const letter = parseTileLetter(tile);
          if (!letter) {
            hasInvalid = true;
            break;
          }
          const { state, explicitTbd } = parseTileState(tile);
          if (explicitTbd) {
            hasInvalid = true;
            break;
          }
          if (state) resolvedCount += 1;
          guess += letter;
          states.push(state);
        }

        // Require 5 letters AND at least 1 non-empty/evaluated state (skip empty/tbd rows).
        if (hasInvalid || guess.length !== 5 || resolvedCount < 1) continue;

        // Treat remaining unstyled tiles in an otherwise-evaluated row as absent ("B").
        const pattern = states.map((s) => s || "B").join("");
        const sig = `${rows.indexOf(row)}:${guess}:${pattern}`;
        if (!seenRowKeys.has(sig)) {
          seenRowKeys.add(sig);
          evaluated.push({ guess, pattern });
        }
      }
      if (evaluated.length > 0) break;
    }

    const signature = evaluated.map((r) => `${r.guess}(${r.pattern})`).join(",");
    if (signature !== lastLoggedSig) {
      lastLoggedSig = signature;
      console.log("[Vicio WordleGlobal] rows:", evaluated);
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
    if (rows.length === 0) {
      return { index: 1, total: 6, text: "Wordle — opening move" };
    }
    const summary = rows.map((r) => `${r.guess}(${r.pattern})`).join(", ");
    return {
      index: Math.min(6, rows.length + 1),
      total: 6,
      text: `Wordle — ${rows.length}/6 guesses: ${summary}`,
    };
  }

  function getRoot() {
    return document.body || document.documentElement;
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
