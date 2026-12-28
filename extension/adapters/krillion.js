// Krillion.io adapter: reads game state from the DOM; never caches elements.

(function () {
  // ---------------------------------------------------------------------------
  // Root query — always re-query; Next.js can replace .ds-root on navigation.
  // ---------------------------------------------------------------------------
  function root() {
    return document.querySelector(".ds-root");
  }

  // ---------------------------------------------------------------------------
  // getPhase
  // Returns the value of data-phase on .ds-root ("answering", "feedback",
  // "preview", …) or null when .ds-root is absent.
  // Selector: ".ds-root" — game-scoped custom class.
  // Attribute: data-phase — explicit data-* attribute, not a hashed class.
  // ---------------------------------------------------------------------------
  function getPhase() {
    const r = root();
    return r ? r.getAttribute("data-phase") : null;
  }

  // ---------------------------------------------------------------------------
  // readProgress
  // Parses "PROMPT N OF M" from .ds-prompt-count — present in BOTH "answering"
  // and "feedback" phases (the HUD stays visible during the result card).
  // Returns { index, total } or null if the element or pattern is missing.
  // ---------------------------------------------------------------------------
  function readProgress() {
    const countEl = document.querySelector(".ds-prompt-count");
    if (!countEl) return null;
    const match = countEl.textContent.match(/PROMPT\s+(\d+)\s+OF\s+(\d+)/i);
    return match ? { index: Number(match[1]), total: Number(match[2]) } : null;
  }

  // ---------------------------------------------------------------------------
  // readPrompt
  // Only meaningful during "answering" phase.
  // Selector ".ds-card .prompt": .ds-card wraps the question card; .prompt holds
  //   the question text — both are semantic custom classes in the verified HTML.
  // Uses readProgress() for index/total to avoid duplicating the regex.
  // ---------------------------------------------------------------------------
  function readPrompt() {
    if (getPhase() !== "answering") return null;
    const promptEl = document.querySelector(".ds-card .prompt");
    if (!promptEl) return null;
    const progress = readProgress();
    return {
      index: progress ? progress.index : null,
      total: progress ? progress.total : null,
      text: promptEl.textContent.trim(),
    };
  }

  // ---------------------------------------------------------------------------
  // readTimer
  // Selector ".ds-time-digits": the countdown number inside the sonar/fuse widget.
  // parseInt drops any trailing whitespace or sub-second chars safely.
  // ---------------------------------------------------------------------------
  function readTimer() {
    const el = document.querySelector(".ds-time-digits");
    if (!el) return null;
    const n = parseInt(el.textContent, 10);
    return Number.isFinite(n) ? n : null;
  }

  // ---------------------------------------------------------------------------
  // findInput
  // Primary: form.ds-dock input.ds-input — scoped to the submit form.
  // Fallback: aria-label attribute — accessibility-stable.
  // ---------------------------------------------------------------------------
  function findInput() {
    return (
      document.querySelector("form.ds-dock input.ds-input") ||
      document.querySelector('input[aria-label="Your answer"]')
    );
  }

  // ---------------------------------------------------------------------------
  // findSubmit
  // The DIVE button — may be disabled; we return it regardless.
  // Scoped to form.ds-dock to avoid false matches.
  // ---------------------------------------------------------------------------
  function findSubmit() {
    return document.querySelector('form.ds-dock button[type="submit"]');
  }

  // ---------------------------------------------------------------------------
  // readReject
  // Selector ".ds-reject": the inline rejection banner that appears while phase
  //   stays "answering" (the timer keeps running, the input keeps its text).
  //   Verified HTML: <div class="ds-reject ds-reject-shake" aria-live="polite">
  //   "aaaa": no echo. try again</div>
  // Pattern: /^[""](.*)[""]:\s*(.+)$/ captures (answer, reason).
  //   Falls back to { answer: null, reason: rawText } when the pattern doesn't match.
  // Returns null when .ds-reject is absent (not just empty — the element is
  //   inserted/removed by the game, it is not always present).
  // ---------------------------------------------------------------------------
  function readReject() {
    const el = document.querySelector(".ds-reject");
    if (!el) return null;
    const raw = el.textContent.trim();
    // Opening quote: U+201C (") or U+0022 ("); closing: U+201D (") or U+0022
    const match = raw.match(/^[\u201C"](.*)[\u201D"]:\s*(.+)$/s);
    if (match) {
      return { answer: match[1], reason: match[2].trim() };
    }
    return { answer: null, reason: raw };
  }

  // ---------------------------------------------------------------------------
  // getFeedbackKind
  // Only meaningful in "feedback" phase. Classifies the result card:
  //   "miss"    — .ds-landed.miss exists (verified: no img.icon inside).
  //   "landed"  — .ds-landed exists without .miss (a scored tier card).
  //   "pending" — neither; the page is in a transition / mascot-sad state.
  // ---------------------------------------------------------------------------
  function getFeedbackKind() {
    if (getPhase() !== "feedback") return null;
    const landed = document.querySelector(".ds-landed");
    if (!landed) return "pending";
    return landed.classList.contains("miss") ? "miss" : "landed";
  }

  // ---------------------------------------------------------------------------
  // readResult
  // Only meaningful during "feedback" phase.
  //
  // MISS (.ds-landed.miss, no img.icon):
  //   Returns { accepted: false, tier: "miss", tierLabel, points: 0,
  //             answerShown, timedOut }.
  //   timedOut: true when answerShown is "—" (em dash) or empty string
  //             (GUESS — not yet seen; logged but not acted on).
  //
  // LANDED (normal tier card):
  //   Returns { accepted: true, tier, tierLabel, points, answerShown, timedOut: false }.
  //   tier: from img.icon src via /\/tiers\/([a-z0-9_-]+)\.png/; if img absent,
  //         falls back to /--tier-([a-z0-9_-]+)/ on the .ds-landed style attribute.
  //
  // PENDING: returns null (caller checks getFeedbackKind()).
  // ---------------------------------------------------------------------------
  function readResult() {
    if (getPhase() !== "feedback") return null;
    const landed = document.querySelector(".ds-landed");
    if (!landed) return null; // pending state

    const tname = landed.querySelector(".tname");
    const tierLabel = tname ? tname.textContent.trim() : null;

    const tans = landed.querySelector(".tans");
    const rawAnswer = tans ? tans.textContent.trim() : "";
    // Strip surrounding Unicode/ASCII quotation marks
    const answerShown = rawAnswer.replace(
      /^[\u201C\u2018"']+|[\u201D\u2019"']+$/g,
      ""
    );

    const tptsB = landed.querySelector(".tpts b");
    const ptsMatch = tptsB ? tptsB.textContent.match(/\+?(\d+)/) : null;
    const rawPoints = ptsMatch ? Number(ptsMatch[1]) : 0;

    // --- MISS ---
    if (landed.classList.contains("miss")) {
      // timedOut: true when the game shows "—" or an empty answer field.
      // ⚠ GUESS — we have not seen a timed-out miss; treat "—" (U+2014) or "" as timedOut.
      const timedOut = answerShown === "\u2014" || answerShown === "";
      return {
        accepted: false,
        tier: "miss",
        tierLabel,
        points: 0,
        answerShown,
        timedOut,
      };
    }

    // --- LANDED (scored tier) ---
    // Try img.icon src first; fall back to CSS custom property in style attribute.
    const img = landed.querySelector("img.icon");
    let tier = null;
    if (img) {
      const srcMatch = img.getAttribute("src").match(/\/tiers\/([a-z0-9_-]+)\.png/i);
      tier = srcMatch ? srcMatch[1] : null;
    }
    if (!tier) {
      // Fallback: parse "--tier-<slug>" from inline style, e.g. "--tc: var(--tier-deepcut)"
      const styleAttr = landed.getAttribute("style") || "";
      const styleMatch = styleAttr.match(/--tier-([a-z0-9_-]+)/i);
      tier = styleMatch ? styleMatch[1] : null;
    }

    return {
      accepted: true,
      tier,
      tierLabel,
      points: rawPoints,
      answerShown,
      timedOut: false,
    };
  }

  // ---------------------------------------------------------------------------
  // readCorrection
  // Selector "#answer-correction": stable id; role="status" aria-live="polite"
  //   means the game uses it as a live region — unlikely to be removed.
  // Returns trimmed text, or null when empty/absent.
  // ---------------------------------------------------------------------------
  function readCorrection() {
    const el = document.getElementById("answer-correction");
    if (!el) return null;
    const text = el.textContent.trim();
    return text.length > 0 ? text : null;
  }

  // ---------------------------------------------------------------------------
  // Registration
  // ---------------------------------------------------------------------------
  window.__vicioAdapters = window.__vicioAdapters || [];
  if (window.__vicioAdapters.some((a) => a.id === "krillion")) return;
  window.__vicioAdapters.push({
    id: "krillion",
    game: "krillion",
    family: "rarity-trivia",
    direction: "rare",
    scoring: { direction: "rare" },

    matches(url) {
      try {
        const { hostname } = new URL(url);
        return hostname === "krillion.io" || hostname.endsWith(".krillion.io");
      } catch {
        return false;
      }
    },

    getRoot: root,
    isPendingSad: () => Boolean(document.querySelector(".ds-mascot img.sad")),
    getPhase,
    readProgress,
    readPrompt,
    readTimer,
    findInput,
    findSubmit,
    readReject,
    getFeedbackKind,
    readResult,
    readCorrection,
  });
})();
