// Noillirk adapter: read-only DOM heuristics for playdaily.org/noillirk (inverse-Krillion common-answer game).

(function () {
  const H = window.__vicioHeuristics;
  if (!H) return;

  // UNVERIFIED SELECTOR: refine once live HTML snapshots from playdaily.org/noillirk are captured.
  // Deliberately exclude bare "main h1" / "main h2" so the page title "Noillirk" is never read as a prompt.
  const PROMPT_SELECTORS = [
    '[data-testid="prompt"]',
    '[class*="prompt" i]',
    '[class*="question" i]',
  ];
  const TITLE_BLACKLIST_RE = /^(noillirk|krillion|play\s*daily|playdaily|daily|unlimited|how to play|stats|leaderboard|settings|results?)$/i;
  const PROGRESS_SELECTORS = ['[data-testid="progress"]', '[class*="prompt-count" i]', '[class*="round" i]'];
  const TIMER_SELECTORS = ['[data-testid="timer"]', '[role="timer"]', '[class*="timer" i]', '[class*="time" i]'];
  const INPUT_SELECTORS = ['input[data-testid="answer-input"]', 'form input[type="text"]'];
  const SUBMIT_SELECTORS = ['button[data-testid="submit-answer"]', 'form button[type="submit"]'];
  const FEEDBACK_SELECTORS = ['[data-testid="feedback"]', '[class*="result" i]', '[class*="tier" i]', '[class*="score" i]'];
  const REJECT_SELECTORS = ['[class*="reject" i]', '[class*="error" i][aria-live]'];

  // Tier ladder (most common scores highest):
  // Sky High 100, Jet Stream 64, Cloud Nine 32, Kite 16, Treetop 8, Grounded 4
  const TIER_TABLE = [
    ["sky high", { tier: "deepcut", points: 100 }],
    ["jet stream", { tier: "deepcut", points: 64 }],
    ["cloud nine", { tier: "rare", points: 32 }],
    ["kite", { tier: "schooler", points: 16 }],
    ["treetop", { tier: "schooler", points: 8 }],
    ["grounded", { tier: "plankton", points: 4 }],
  ];

  function isLikelyPrompt(text) {
    const t = String(text || "").trim();
    if (!t || TITLE_BLACKLIST_RE.test(t)) return false;
    // Real Noillirk prompts are multi-word phrases/questions, never a lone title word.
    if (t.split(/\s+/).length < 2) return false;
    return true;
  }

  function readPrompt() {
    const p = H.readPrompt(PROMPT_SELECTORS);
    if (!p || !isLikelyPrompt(p.text)) return null;
    return p;
  }

  function getPhase() {
    const root = document.querySelector("[data-phase]");
    if (root) return root.getAttribute("data-phase");
    const hasFeedback = Boolean(H.findFirstVisible(FEEDBACK_SELECTORS));
    const hasInput = Boolean(H.findInput(INPUT_SELECTORS));
    const hasPrompt = Boolean(readPrompt());
    if (hasFeedback && !hasInput) return "feedback";
    if (hasPrompt && hasInput) return "answering";
    if (hasPrompt) return "preview";
    return null;
  }

  function readResult() {
    if (getPhase() !== "feedback") return null;
    // UNVERIFIED SELECTOR: feedback tier card parsing for Noillirk.
    const card = H.findFirstVisible(FEEDBACK_SELECTORS);
    if (!card) return null;
    const raw = H.cleanText(card);
    if (!raw) return null;

    const mapped = H.mapTierFromLabel(raw, TIER_TABLE);
    const isMiss = /\b(miss|invalid|no match|not accepted|not on the list)\b/i.test(raw);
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
  if (window.__vicioAdapters.some((a) => a.id === "noillirk")) return;
  window.__vicioAdapters.push({
    id: "noillirk",
    game: "noillirk",
    family: "common-survey",
    direction: "common",
    scoring: { direction: "common" },

    matches(url) {
      try {
        const { hostname, pathname } = new URL(url);
        const hostOk = hostname === "playdaily.org" || hostname === "www.playdaily.org";
        return hostOk && pathname.toLowerCase().startsWith("/noillirk");
      } catch {
        return false;
      }
    },

    getRoot: () => document.querySelector("[data-phase]") || document.body || document.documentElement,
    getPhase,
    readProgress: () => H.readProgress(PROGRESS_SELECTORS),
    readPrompt: () => (getPhase() === "answering" ? readPrompt() : null),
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
