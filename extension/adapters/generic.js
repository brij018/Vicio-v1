// Generic read-only adapter + shared DOM heuristics for unmapped/new rare-answer trivia sites.

(function () {
  const PROMPT_RE = /\b(?:name|list|give|type|enter|guess)\s+(?:a|an|any|one|something)\b.{4,220}/i;
  const PROGRESS_RE = /\b(?:prompt|question|round|q)\s*(\d{1,2})\s*(?:of|\/)\s*(\d{1,2})\b/i;
  const COMPACT_PROGRESS_RE = /\b(\d{1,2})\s*\/\s*(\d{1,2})\b/;
  const TIMER_SEC_RE = /\b(\d{1,2})\s*s\b/i;
  const BARE_TIMER_RE = /^\s*(\d{1,2})\s*$/;

  function cleanText(el) {
    return el ? String(el.textContent || "").replace(/\s+/g, " ").trim() : "";
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle ? window.getComputedStyle(el) : null;
    if (style && (style.display === "none" || style.visibility === "hidden" || style.opacity === "0")) {
      return false;
    }
    const rect = typeof el.getBoundingClientRect === "function" ? el.getBoundingClientRect() : null;
    return !rect || (rect.width > 0 && rect.height > 0);
  }

  function findFirstVisible(selectors) {
    for (const sel of selectors) {
      const nodes = document.querySelectorAll(sel);
      for (const node of nodes) {
        if (isVisible(node)) return node;
      }
    }
    return null;
  }

  function findInput(extraSelectors = []) {
    // UNVERIFIED SELECTOR: generic text input fallback for unmapped SPA trivia pages.
    return findFirstVisible([
      ...extraSelectors,
      'form input[type="text"]',
      'form input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="submit"]):not([type="button"])',
      'input[aria-label*="answer" i]',
      'input[placeholder*="answer" i]',
      'input[placeholder*="type" i]',
      'input[type="text"]',
    ]);
  }

  function findSubmit(extraSelectors = []) {
    // UNVERIFIED SELECTOR: generic submit button fallback for unmapped SPA trivia pages.
    const direct = findFirstVisible([
      ...extraSelectors,
      'form button[type="submit"]',
      'button[type="submit"]',
      'button[aria-label*="submit" i]',
    ]);
    if (direct) return direct;

    const buttons = document.querySelectorAll("button");
    for (const btn of buttons) {
      if (!isVisible(btn)) continue;
      const label = cleanText(btn);
      if (/^(submit|enter|dive|launch|send|go|gavel|vote|answer)$/i.test(label)) {
        return btn;
      }
    }
    return null;
  }

  function readProgress(extraSelectors = []) {
    // UNVERIFIED SELECTOR: progress counter heuristic ("PROMPT 3 OF 7" / "3 / 7").
    for (const sel of extraSelectors) {
      const el = document.querySelector(sel);
      if (!el || !isVisible(el)) continue;
      const txt = cleanText(el);
      const m = txt.match(PROGRESS_RE) || txt.match(COMPACT_PROGRESS_RE);
      if (m) return { index: Number(m[1]), total: Number(m[2]) };
    }

    const candidates = document.querySelectorAll('[class*="progress" i], [class*="round" i], [class*="prompt-count" i], [class*="count" i], header span, header div');
    for (const el of candidates) {
      if (!isVisible(el) || el.children.length > 2) continue;
      const txt = cleanText(el);
      if (txt.length > 40) continue;
      const m = txt.match(PROGRESS_RE);
      if (m) return { index: Number(m[1]), total: Number(m[2]) };
    }
    return null;
  }

  function readPrompt(extraSelectors = []) {
    // UNVERIFIED SELECTOR: prompt text heuristic preferring explicit selectors, then headings / "Name a ...".
    const progress = readProgress();
    for (const sel of extraSelectors) {
      const el = document.querySelector(sel);
      if (!el || !isVisible(el)) continue;
      const txt = cleanText(el);
      if (txt.length >= 8 && txt.length <= 320) {
        return {
          index: progress ? progress.index : null,
          total: progress ? progress.total : null,
          text: txt,
        };
      }
    }

    const headings = document.querySelectorAll('h1, h2, h3, [role="heading"], [class*="prompt" i], [class*="question" i]');
    for (const el of headings) {
      if (!isVisible(el)) continue;
      const txt = cleanText(el);
      if (txt.length >= 8 && txt.length <= 320 && PROMPT_RE.test(txt)) {
        return {
          index: progress ? progress.index : null,
          total: progress ? progress.total : null,
          text: txt,
        };
      }
    }

    // Broader visible text scan for "Name a ..." prompts if no heading matched.
    const blocks = document.querySelectorAll("main p, main div, section p, section div");
    for (const el of blocks) {
      if (!isVisible(el) || el.children.length > 2) continue;
      const txt = cleanText(el);
      if (txt.length >= 10 && txt.length <= 280 && PROMPT_RE.test(txt)) {
        return {
          index: progress ? progress.index : null,
          total: progress ? progress.total : null,
          text: txt,
        };
      }
    }
    return null;
  }

  function readTimer(extraSelectors = []) {
    // UNVERIFIED SELECTOR: countdown timer heuristic ("25s" or bare digits inside timer-like node).
    for (const sel of extraSelectors) {
      const el = document.querySelector(sel);
      if (!el || !isVisible(el)) continue;
      const txt = cleanText(el);
      const m = txt.match(TIMER_SEC_RE) || txt.match(BARE_TIMER_RE);
      if (m) return Number(m[1]);
    }

    const nodes = document.querySelectorAll('[class*="timer" i], [class*="time" i], [class*="clock" i], [role="timer"]');
    for (const el of nodes) {
      if (!isVisible(el) || el.children.length > 2) continue;
      const txt = cleanText(el);
      if (txt.length > 16) continue;
      const m = txt.match(TIMER_SEC_RE) || txt.match(BARE_TIMER_RE);
      if (m) return Number(m[1]);
    }
    return null;
  }

  function readReject(extraSelectors = []) {
    // UNVERIFIED SELECTOR: inline rejection / live-region heuristic.
    const el = findFirstVisible([
      ...extraSelectors,
      '[class*="reject" i]',
      '[class*="invalid" i]',
      '[class*="error" i][aria-live]',
    ]);
    if (!el) return null;
    const raw = cleanText(el);
    if (!raw) return null;
    const m = raw.match(/^[\u201C"](.*)[\u201D"]:\s*(.+)$/s);
    if (m) return { answer: m[1], reason: m[2].trim() };
    return { answer: null, reason: raw };
  }

  function readCorrection(extraSelectors = []) {
    // UNVERIFIED SELECTOR: correction live-region heuristic.
    const el = findFirstVisible([
      ...extraSelectors,
      "#answer-correction",
      '[class*="correction" i]',
      '[role="status"][aria-live="polite"]',
    ]);
    const txt = cleanText(el);
    return txt.length > 0 ? txt : null;
  }

  function parsePoints(text) {
    const m = String(text || "").match(/\+?\s*(\d{1,3})\s*(?:pts?|points?)?\b/i);
    return m ? Number(m[1]) : null;
  }

  function stripQuotes(text) {
    return String(text || "")
      .trim()
      .replace(/^[\u201C\u2018"']+|[\u201D\u2019"']+$/g, "");
  }

  function detectPhase(promptSelectors = [], inputSelectors = [], feedbackSelectors = []) {
    const hasFeedback = Boolean(findFirstVisible(feedbackSelectors));
    const hasInput = Boolean(findInput(inputSelectors));
    const hasPrompt = Boolean(readPrompt(promptSelectors));
    if (hasFeedback && !hasInput) return "feedback";
    if (hasPrompt && hasInput) return "answering";
    if (hasPrompt) return "preview";
    return null;
  }

  function mapTierFromLabel(label, table) {
    const lower = String(label || "").toLowerCase();
    for (const [needle, info] of table) {
      if (lower.includes(needle)) return info;
    }
    return { tier: null, points: null };
  }

  window.__vicioHeuristics = {
    cleanText,
    isVisible,
    findFirstVisible,
    findInput,
    findSubmit,
    readProgress,
    readPrompt,
    readTimer,
    readReject,
    readCorrection,
    parsePoints,
    stripQuotes,
    detectPhase,
    mapTierFromLabel,
  };

  // Optional fallback adapter for manually configured hostnames (never overrides specific adapters).
  window.__vicioAdapters = window.__vicioAdapters || [];
  if (window.__vicioAdapters.some((a) => a.id === "generic")) return;

  window.__vicioAdapters.push({
    id: "generic",
    game: "generic",
    family: "rarity-trivia",
    direction: "rare",
    scoring: { direction: "rare" },

    matches(url) {
      const configured = Array.isArray(window.__vicioGenericHosts) ? window.__vicioGenericHosts : [];
      if (!configured.length) return false;
      try {
        const { hostname } = new URL(url);
        return configured.some((h) => hostname === h || hostname.endsWith(`.${h}`));
      } catch {
        return false;
      }
    },

    getRoot: () => document.body,
    getPhase: () => detectPhase(),
    readProgress: () => readProgress(),
    readPrompt: () => readPrompt(),
    readTimer: () => readTimer(),
    findInput: () => findInput(),
    findSubmit: () => findSubmit(),
    readReject: () => readReject(),
    getFeedbackKind: () => (detectPhase() === "feedback" ? "pending" : null),
    readResult: () => null,
    readCorrection: () => readCorrection(),
  });
})();
