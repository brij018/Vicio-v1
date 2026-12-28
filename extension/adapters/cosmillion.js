// Cosmillion adapter: read-only DOM adapter for cosmillion.com (verified prompt/progress selectors).

(function () {
  const H = window.__vicioHeuristics;
  if (!H) return;

  // Verified live prompt/progress selectors from cosmillion.com:
  //   <div class="label outline-ink-thin ...">Prompt 02 / 07</div>
  //   <div class="headline outline-ink ...">Name a pasta sauce (like bolognese)</div>
  const PROMPT_VERIFIED_SELECTORS = [".headline.outline-ink", '.headline[class*="outline-ink"]'];
  const PROGRESS_VERIFIED_SELECTOR = ".label.outline-ink-thin";
  const PROGRESS_PROMPT_RE = /Prompt\s*(\d+)\s*\/\s*(\d+)/i;

  // Fallback / still-unverified selectors for non-prompt elements on cosmillion.com.
  const FALLBACK_PROMPT_SELECTORS = [
    '[data-testid="prompt"]',
    '[class*="prompt" i]',
    '[class*="question" i]',
    "main h1",
    "main h2",
  ];
  const PROGRESS_FALLBACK_SELECTORS = [
    '[data-testid="progress"]',
    '[class*="prompt-count" i]',
    '[class*="progress" i]',
  ];
  // UNVERIFIED SELECTOR: timer, input, submit, feedback, and reject selectors pending live HTML.
  const TIMER_SELECTORS = ['[data-testid="timer"]', '[role="timer"]', '[class*="timer" i]', '[class*="time" i]'];
  const INPUT_SELECTORS = ['input[data-testid="answer-input"]', 'form input[type="text"]'];
  const SUBMIT_SELECTORS = ['button[data-testid="submit-answer"]', 'form button[type="submit"]'];
  const FEEDBACK_SELECTORS = ['[data-testid="feedback"]', '[class*="result" i]', '[class*="landed" i]', '[class*="rank" i]'];
  const REJECT_SELECTORS = ['[class*="reject" i]', '[class*="error" i][aria-live]'];

  // Rank ladder: Tourist (+10), Cadet (+30), Astronaut (+60), Deep Space (+85), One in a Galaxy (+100)
  const RANK_TABLE = [
    ["one in a galaxy", { tier: "deepcut", points: 100 }],
    ["deep space", { tier: "deepcut", points: 85 }],
    ["astronaut", { tier: "rare", points: 60 }],
    ["cadet", { tier: "schooler", points: 30 }],
    ["tourist", { tier: "plankton", points: 10 }],
  ];

  function readProgress() {
    const labels = document.querySelectorAll(PROGRESS_VERIFIED_SELECTOR);
    for (const el of labels) {
      if (!H.isVisible(el)) continue;
      const m = H.cleanText(el).match(PROGRESS_PROMPT_RE);
      if (m) return { index: Number(m[1]), total: Number(m[2]) };
    }
    return H.readProgress(PROGRESS_FALLBACK_SELECTORS);
  }

  function readVisiblePrompt() {
    const progress = readProgress();
    for (const sel of PROMPT_VERIFIED_SELECTORS) {
      const nodes = document.querySelectorAll(sel);
      for (const el of nodes) {
        if (!H.isVisible(el)) continue;
        const text = H.cleanText(el);
        if (text) {
          return {
            index: progress ? progress.index : null,
            total: progress ? progress.total : null,
            text,
          };
        }
      }
    }
    return H.readPrompt(FALLBACK_PROMPT_SELECTORS);
  }

  function getPhase() {
    const root = document.querySelector("[data-phase]");
    if (root) return root.getAttribute("data-phase");
    if (readVisiblePrompt()) return "answering";
    return H.detectPhase(FALLBACK_PROMPT_SELECTORS, INPUT_SELECTORS, FEEDBACK_SELECTORS);
  }

  function readPrompt() {
    return getPhase() === "answering" ? readVisiblePrompt() : null;
  }

  function readResult() {
    if (getPhase() !== "feedback") return null;
    // UNVERIFIED SELECTOR: feedback card parsing for Cosmillion.
    const card = H.findFirstVisible(FEEDBACK_SELECTORS);
    if (!card) return null;
    const raw = H.cleanText(card);
    if (!raw) return null;

    const mapped = H.mapTierFromLabel(raw, RANK_TABLE);
    const isMiss = /\b(miss|invalid|no match|not accepted)\b/i.test(raw);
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
  if (window.__vicioAdapters.some((a) => a.id === "cosmillion")) return;
  window.__vicioAdapters.push({
    id: "cosmillion",
    game: "cosmillion",
    family: "rarity-trivia",
    direction: "rare",
    scoring: { direction: "rare" },

    matches(url) {
      try {
        const { hostname } = new URL(url);
        return hostname === "cosmillion.com" || hostname.endsWith(".cosmillion.com");
      } catch {
        return false;
      }
    },

    getRoot: () => document.body || document.documentElement,
    getPhase,
    readProgress,
    readPrompt,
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
