// Content script: game-agnostic orchestrator — delegates all DOM reads to the adapter.

(function () {
  // ---------------------------------------------------------------------------
  // 1. Adapter lookup — happens once per page load.
  // ---------------------------------------------------------------------------
  const adapter = window.__vicioGetAdapter(location.href);
  if (!adapter) {
    console.log("[Vicio] no adapter for this site");
    return;
  }

  // Read mode from storage (informational; no action taken yet in this step).
  chrome.storage.local.get("mode", ({ mode = "suggest" }) => {
    console.log("[Vicio] mode:", mode);
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.mode) {
      console.log("[Vicio] mode changed:", changes.mode.oldValue, "->", changes.mode.newValue);
    }
  });

  // Expose everything for manual DevTools testing.
  window.__vicio = {
    adapter,
    getPhase:        adapter.getPhase,
    readProgress:    adapter.readProgress,
    readPrompt:      adapter.readPrompt,
    readTimer:       adapter.readTimer,
    findInput:       adapter.findInput,
    findSubmit:      adapter.findSubmit,
    readReject:      adapter.readReject,
    getFeedbackKind: adapter.getFeedbackKind,
    readResult:      adapter.readResult,
    readCorrection:  adapter.readCorrection,
  };

  // ---------------------------------------------------------------------------
  // 2. Per-prompt state.
  //    lastResultIndex: the readProgress().index for which we already fired a result
  //    event. Using index (not a boolean) means we correctly reset across prompts
  //    even if the phase briefly passes through "pending" between rounds.
  // ---------------------------------------------------------------------------
  let lastPhase         = null;    // last phase value we logged
  let lastPromptKey     = null;    // "${index}|${text}" — deduplicates prompt events
  let lastResultIndex   = null;    // progress index for which result was already fired
  let lastPendingIndex  = null;    // progress index for which "feedback pending" was logged
  let lastCorrection    = null;    // last #answer-correction text we logged

  // Reject deduplication: track the DOM node + whether shake class was re-applied.
  // We want to log the same text twice if the shake restarts (new reject for same word).
  let lastRejectEl      = null;    // the .ds-reject element we last logged
  let lastRejectHadShake = false;  // did it have .ds-reject-shake when we last logged?

  // ---------------------------------------------------------------------------
  // 3. Reject interval — polls every 250 ms while phase is "answering".
  //    Clears itself the moment phase leaves "answering".
  // ---------------------------------------------------------------------------
  let rejectInterval = null;

  function startRejectInterval() {
    if (rejectInterval) return; // already running
    rejectInterval = setInterval(checkReject, 250);
  }

  function stopRejectInterval() {
    if (rejectInterval) {
      clearInterval(rejectInterval);
      rejectInterval = null;
    }
  }

  function checkReject() {
    if (adapter.getPhase() !== "answering") {
      stopRejectInterval();
      return;
    }
    const el = document.querySelector(".ds-reject");
    if (!el) {
      // Element gone — reset so the next appearance fires again.
      lastRejectEl = null;
      lastRejectHadShake = false;
      return;
    }

    const hasShake = el.classList.contains("ds-reject-shake");

    // Fire if: different element, OR same element but shake class was re-applied
    // (meaning the game injected a new reject on the same node).
    if (el !== lastRejectEl || (!lastRejectHadShake && hasShake)) {
      lastRejectEl = el;
      lastRejectHadShake = hasShake;
      console.log("[Vicio] reject", adapter.readReject());
    }

    // Track whether the shake class is currently present so the next tick can
    // detect a re-application (shake removed then re-added → new reject).
    lastRejectHadShake = hasShake;
  }

  // ---------------------------------------------------------------------------
  // 4. Main tick — called (debounced) on every MutationObserver callback.
  // ---------------------------------------------------------------------------
  let debounceTimer = null;

  function handleMutation() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(tick, 50);
  }

  function tick() {
    const phase = adapter.getPhase();

    // --- Log every new phase value (including unknown / "preview"). ---
    if (phase !== lastPhase) {
      lastPhase = phase;
      console.log("[Vicio] phase:", phase);

      // Reset per-prompt answer-phase state whenever we re-enter "answering".
      if (phase === "answering") {
        lastCorrection = null;
        lastRejectEl = null;
        lastRejectHadShake = false;
      }
    }

    // "preview" is a known but passive phase — log it, do nothing else.
    if (phase === "preview") return;

    // --- Answering phase. ---
    if (phase === "answering") {
      startRejectInterval();

      const prompt = adapter.readPrompt();
      if (prompt) {
        const key = `${prompt.index}|${prompt.text}`;
        if (key !== lastPromptKey) {
          lastPromptKey = key;
          console.log("[Vicio] new prompt", prompt, "timer:", adapter.readTimer());
        }
      }

      // Correction from #answer-correction live region.
      const correction = adapter.readCorrection();
      if (correction && correction !== lastCorrection) {
        lastCorrection = correction;
        console.log("[Vicio] correction:", correction);
      }
    } else {
      stopRejectInterval();
    }

    // --- Feedback phase. ---
    if (phase === "feedback") {
      const progress = adapter.readProgress();
      const currentIndex = progress ? progress.index : null;
      const kind = adapter.getFeedbackKind();

      if (kind === "pending") {
        // Log once per prompt index — this may be a timeout or a brief transition frame.
        if (currentIndex !== lastPendingIndex) {
          lastPendingIndex = currentIndex;
          const sadMascot = !!document.querySelector(".ds-mascot img.sad");
          console.log("[Vicio] feedback pending", { sad: sadMascot });
        }
        // Do not fire the result event in pending state.
        return;
      }

      // "landed" or "miss" — fire the result event once per prompt index.
      if (currentIndex !== lastResultIndex) {
        const result = adapter.readResult();
        if (result) {
          lastResultIndex = currentIndex;
          console.log("[Vicio] result", result);
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 5. Attach the main MutationObserver to .ds-root.
  //    Observes: childList + subtree + data-phase attribute only.
  //    Intentionally excludes attributes broadly and characterData — the game
  //    animates inline styles every frame; broad attribute watching would flood.
  // ---------------------------------------------------------------------------
  let mainObserver = null;

  function attachMainObserver(dsRoot) {
    if (mainObserver) mainObserver.disconnect();

    mainObserver = new MutationObserver((mutations) => {
      // If .ds-root itself was removed and replaced, start over.
      for (const m of mutations) {
        for (const removed of m.removedNodes) {
          if (removed === dsRoot || removed.contains?.(dsRoot)) {
            mainObserver.disconnect();
            stopRejectInterval();
            waitForRoot();
            return;
          }
        }
      }
      handleMutation();
    });

    mainObserver.observe(dsRoot, {
      childList:       true,
      subtree:         true,
      attributes:      true,
      attributeFilter: ["data-phase"],
      characterData:   false,
    });

    // Run immediately in case we attached mid-game.
    tick();
  }

  // ---------------------------------------------------------------------------
  // 6. Wait for .ds-root to appear (Next.js SPA; may not exist at document_idle).
  // ---------------------------------------------------------------------------
  function waitForRoot() {
    const existing = document.querySelector(".ds-root");
    if (existing) {
      attachMainObserver(existing);
      return;
    }

    const bodyObserver = new MutationObserver(() => {
      const dsRoot = document.querySelector(".ds-root");
      if (dsRoot) {
        bodyObserver.disconnect();
        attachMainObserver(dsRoot);
      }
    });

    if (document.body) {
      bodyObserver.observe(document.body, { childList: true, subtree: true });
    } else {
      document.addEventListener("DOMContentLoaded", () => {
        const dsRoot = document.querySelector(".ds-root");
        if (dsRoot) {
          attachMainObserver(dsRoot);
        } else {
          bodyObserver.observe(document.body, { childList: true, subtree: true });
        }
      }, { once: true });
    }

    // Give up after 15 s — some Krillion modes may not use .ds-root at all.
    setTimeout(() => {
      if (!document.querySelector(".ds-root")) {
        bodyObserver.disconnect();
        console.log("[Vicio] no .ds-root on", location.pathname);
      }
    }, 15_000);
  }

  console.log("[Vicio] content script loaded — adapter:", adapter.id);
  waitForRoot();
})();
