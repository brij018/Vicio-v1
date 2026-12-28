// Quizzara adapter: read-only DOM heuristics for quizzara.com (deep-sea 7-prompt rare-answer game).

(function () {
  const H = window.__vicioHeuristics;
  if (!H) return;

  // UNVERIFIED SELECTOR: refine once live HTML snapshots from quizzara.com are captured.
  const PROMPT_SELECTORS = [
    '[data-testid="prompt"]',
    '[class*="prompt" i]',
    '[class*="question" i]',
    'main h1',
    'main h2',
  ];
  const PROGRESS_SELECTORS = ['[data-testid="progress"]', '[class*="prompt-count" i]', '[class*="progress" i]'];
  const TIMER_SELECTORS = ['[data-testid="timer"]', '[role="timer"]', '[class*="timer" i]', '[class*="time" i]'];
  const INPUT_SELECTORS = ['input[data-testid="answer-input"]', 'form input[type="text"]'];
  const SUBMIT_SELECTORS = ['button[data-testid="submit-answer"]', 'form button[type="submit"]'];
  const FEEDBACK_SELECTORS = ['[data-testid="feedback"]', '[class*="result" i]', '[class*="depth" i]', '[class*="tier" i]'];
  const REJECT_SELECTORS = ['[class*="reject" i]', '[class*="error" i][aria-live]'];

  // Depth ladder: Surface -> Trench
  const DEPTH_TABLE = [
    ["hadal", { tier: "deepcut", points: 100 }],
    ["trench", { tier: "deepcut", points: 85 }],
    ["abyss", { tier: "rare", points: 60 }],
    ["midnight", { tier: "rare", points: 60 }],
    ["twilight", { tier: "schooler", points: 30 }],
    ["reef", { tier: "schooler", points: 30 }],
    ["surface", { tier: "plankton", points: 10 }],
  ];

  function getPhase() {
    const root = document.querySelector("[data-phase]");
    if (root) return root.getAttribute("data-phase");
    return H.detectPhase(PROMPT_SELECTORS, INPUT_SELECTORS, FEEDBACK_SELECTORS);
  }

  function readResult() {
    if (getPhase() !== "feedback") return null;
    // UNVERIFIED SELECTOR: depth feedback card parsing for Quizzara.
    const card = H.findFirstVisible(FEEDBACK_SELECTORS);
    if (!card) return null;
    const raw = H.cleanText(card);
    if (!raw) return null;

    const mapped = H.mapTierFromLabel(raw, DEPTH_TABLE);
    const isMiss = /\b(miss|invalid|no match|not accepted|surfaced)\b/i.test(raw);
    const ansEl = card.querySelector('[class*="ans" i], q, blockquote');
    const answerShown = ansEl ? H.stripQuotes(H.cleanText(ansEl)) : "";
    const parsedPts = H.parsePoints(raw);

    return {
      accepted: !isMiss && Boolean(mapped.tier || (parsedPts !== null && parsedPts > 0)),
      tier: isMiss ? "miss" : mapped.tier,
      tierLabel: mapped.tier ? raw.slice(0, 40) : null,
      points: isMiss ? 0 : (mapped.points ?? parsedPts ?? 0),
      answerShown,
      timedOut: isMiss && (answerShown === "—" || answerShown === ""),
    };
  }

  window.__vicioAdapters = window.__vicioAdapters || [];
  if (window.__vicioAdapters.some((a) => a.id === "quizzara")) return;
  window.__vicioAdapters.push({
    id: "quizzara",
    game: "quizzara",
    family: "rarity-trivia",
    direction: "rare",
    scoring: { direction: "rare" },

    matches(url) {
      try {
        const { hostname } = new URL(url);
        return hostname === "quizzara.com" || hostname.endsWith(".quizzara.com");
      } catch {
        return false;
      }
    },

    getRoot: () => document.querySelector("[data-phase]") || document.body,
    getPhase,
    readProgress: () => H.readProgress(PROGRESS_SELECTORS),
    readPrompt: () => (getPhase() === "answering" ? H.readPrompt(PROMPT_SELECTORS) : null),
    readTimer: () => H.readTimer(TIMER_SELECTORS),
    findInput: () => H.findInput(INPUT_SELECTORS),
    findSubmit: () => H.findSubmit(SUBMIT_SELECTORS),
    readReject: () => H.readReject(REJECT_SELECTORS),
    getFeedbackKind: () => {
      if (getPhase() !== "feedback") return null;
      const res = readResult();
      if (!res) return "pending";
      return res.accepted ? "landed" : "miss";
    },
    readResult,
    readCorrection: () => H.readCorrection(),
  });
})();
