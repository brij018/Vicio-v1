// Content script (Suggest-only): game-agnostic observer that displays suggestions and logs outcomes.

(function () {
  // Guard against double injection in the same isolated world.
  if (window.__vicio) return;

  // ---------------------------------------------------------------------------
  // 1. Adapter lookup — happens once per page load.
  // ---------------------------------------------------------------------------
  const adapter = window.__vicioGetAdapter?.(location.href);
  if (!adapter) {
    console.log("[Vicio] no adapter for this site");
    return;
  }

  const gameId = adapter.game || adapter.id;
  const gameFamily = adapter.family || "rarity-trivia";
  const gameDirection = adapter.direction || adapter.scoring?.direction || "rare";
  const overlay = window.__vicioOverlay || null;
  overlay?.setGame(adapter.id);

  // Expose read-only helpers for manual DevTools testing.
  window.__vicio = {
    adapter,
    overlay,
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

  console.log(`[Vicio] loaded on ${location.href} (${adapter.id}, Suggest-only)`);

  // Non-blocking warmup ping wakes Render free-tier instances before Round 1 starts.
  try {
    if (typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.id) {
      chrome.runtime.sendMessage({ type: "PING" }, () => {
        try {
          void chrome.runtime.lastError;
        } catch {
          // Ignore errors after context invalidation.
        }
      });
    }
  } catch {
    // Best-effort warmup only.
  }

  // ---------------------------------------------------------------------------
  // 2. Per-prompt state & passive outcome logging.
  // ---------------------------------------------------------------------------
  let lastPhase        = null;    // last phase value we logged
  let lastPromptKey    = null;    // "${index}|${text}" — deduplicates prompt logs
  let lastRequestKey   = null;    // "${index}:${normalizedText}" — deduplicates ANSWER calls
  let activePromptText = null;    // preserved across feedback phase when prompt unmounts
  let activePromptKey  = null;    // "${index}:${normalizedText}" for outcome dedupe
  let latestRequestId  = 0;       // guards against stale async ANSWER responses
  let lastResultIndex  = null;    // progress index for which result was already logged
  let lastPendingIndex = null;    // progress index for which "feedback pending" was logged
  let lastCorrection   = null;    // last correction text we logged
  const sentOutcomes   = new Set(); // "${promptKey}|${answerNorm}|${outcome}"
  const candidateMeta  = new Map(); // answerNorm -> scored item from backend

  function normalizePromptText(text) {
    return String(text ?? "")
      .toLowerCase()
      .trim()
      .replace(/\s+/g, " ")
      .replace(/[?.]+$/, "")
      .trim();
  }

  function normalizeAnswerText(text) {
    return String(text ?? "")
      .trim()
      .replace(/^[\u201C\u2018"']+|[\u201D\u2019"']+$/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  }

  let contextInvalidated = false;
  let activeBodyObserver = null;

  function isContextValid() {
    try {
      return Boolean(typeof chrome !== "undefined" && chrome.runtime && chrome.runtime.id);
    } catch {
      return false;
    }
  }

  function handleInvalidContext() {
    if (contextInvalidated) return;
    contextInvalidated = true;
    clearAnswerSafetyTimer();
    clearTimeout(debounceTimer);
    stopRejectInterval();
    if (mainObserver) {
      mainObserver.disconnect();
      mainObserver = null;
    }
    if (activeBodyObserver) {
      activeBodyObserver.disconnect();
      activeBodyObserver = null;
    }
    try {
      overlay?.error("Vicio was reloaded — refresh this tab (Ctrl+Shift+R)");
    } catch {
      // Ignore errors after extension context invalidation.
    }
  }

  function isInvalidContextError(err) {
    return String(err?.message || err || "").includes("Extension context invalidated");
  }

  function emitOutcome(outcome, answer, extra = {}) {
    if (!isContextValid()) {
      handleInvalidContext();
      return;
    }
    if (!activePromptText || !activePromptKey) return;
    const rawAnswer = String(answer ?? "").trim();
    if (!rawAnswer && outcome !== "timed_out") return;

    const answerNorm = normalizeAnswerText(rawAnswer || "—");
    const dedupeKey = `${activePromptKey}|${answerNorm}|${outcome}`;
    if (sentOutcomes.has(dedupeKey)) return;
    sentOutcomes.add(dedupeKey);

    const meta = candidateMeta.get(answerNorm);
    const payload = {
      game: gameId,
      family: gameFamily,
      direction: gameDirection,
      prompt: activePromptText,
      answer: rawAnswer || "—",
      outcome,
      source: "suggest",
      tier: extra.tier ?? meta?.tier ?? null,
      tierSource: extra.tierSource ?? meta?.tierSource ?? null,
      pAccepted: extra.pAccepted ?? meta?.pAccepted ?? null,
      pEffective: extra.pEffective ?? meta?.pEffective ?? null,
      points: extra.points ?? (outcome === "landed" ? meta?.points ?? null : 0),
    };

    try {
      if (!isContextValid()) {
        handleInvalidContext();
        return;
      }
      chrome.runtime.sendMessage({ type: "OUTCOME", payload }, () => {
        try {
          void chrome.runtime.lastError;
        } catch {
          // Ignore errors after context invalidation.
        }
      });
    } catch (err) {
      if (isInvalidContextError(err)) {
        handleInvalidContext();
      }
      // Fire-and-forget: never block gameplay or UI.
    }
  }

  const ANSWER_SAFETY_TIMEOUT_MS = 18_000;
  let answerSafetyTimer = null;

  function clearAnswerSafetyTimer() {
    if (answerSafetyTimer !== null) {
      clearTimeout(answerSafetyTimer);
      answerSafetyTimer = null;
    }
  }

  function requestAnswer(prompt, { force = false, refresh = false } = {}) {
    if (!isContextValid()) {
      handleInvalidContext();
      return;
    }

    const reqKey =
      gameFamily === "word-puzzle"
        ? normalizePromptText(prompt.text)
        : `${prompt.index ?? ""}:${normalizePromptText(prompt.text)}`;
    if (!force && reqKey === lastRequestKey) return;
    lastRequestKey = reqKey;
    activePromptText = prompt.text;
    activePromptKey = reqKey;
    candidateMeta.clear();

    clearAnswerSafetyTimer();
    const reqId = ++latestRequestId;

    if (!isContextValid()) {
      handleInvalidContext();
      return;
    }

    overlay?.loading(prompt);
    console.log("[Vicio] -> ANSWER", {
      reqId,
      promptKey: reqKey,
      game: gameId,
      refresh: Boolean(refresh),
      prompt: prompt.text,
    });

    answerSafetyTimer = setTimeout(() => {
      answerSafetyTimer = null;
      if (reqId !== latestRequestId || contextInvalidated) return;
      const error = "Request timed out (18s) — click ↻ to retry";
      console.warn("[Vicio] <- ANSWER", { reqId, ok: false, error, count: 0 });
      overlay?.error(error);
    }, ANSWER_SAFETY_TIMEOUT_MS);

    const payload = {
      game: gameId,
      family: gameFamily,
      direction: gameDirection,
      rareBias: true,
      limit: 12,
      refresh: Boolean(refresh),
      prompt,
    };

    try {
      if (!isContextValid()) {
        handleInvalidContext();
        return;
      }
      chrome.runtime.sendMessage({ type: "ANSWER", payload }, (response) => {
        if (reqId !== latestRequestId || contextInvalidated) {
          console.log("[Vicio] <- ANSWER (stale ignored)", { reqId, latestRequestId });
          return;
        }
        clearAnswerSafetyTimer();

        if (!isContextValid()) {
          handleInvalidContext();
          return;
        }

        if (chrome.runtime.lastError) {
          const error = chrome.runtime.lastError.message || "Extension messaging error";
          if (isInvalidContextError(error)) {
            handleInvalidContext();
            return;
          }
          console.warn("[Vicio] <- ANSWER", { reqId, ok: false, error, count: 0 });
          overlay?.error(error);
          return;
        }

        if (!response?.ok || !response.data?.best) {
          const prefix = response?.status ? `Backend ${response.status}: ` : "";
          const error = `${prefix}${response?.error || "Backend offline"}`;
          console.warn("[Vicio] <- ANSWER", { reqId, ok: false, error, count: 0 });
          overlay?.error(error);
          return;
        }

        const { best, backups, cached, degraded, warning, timingMs, path, steps } = response.data;
        const items = [best, ...(Array.isArray(backups) ? backups : [])].filter(Boolean);
        for (const item of items) {
          const norm = normalizeAnswerText(item.answer);
          if (norm && !candidateMeta.has(norm)) candidateMeta.set(norm, item);
        }
        console.log("[Vicio] <- ANSWER", {
          reqId,
          ok: true,
          error: null,
          count: items.length,
          cached: Boolean(cached),
          degraded: Boolean(degraded),
          ms: timingMs?.total ?? null,
        });
        overlay?.show(items, {
          cached,
          degraded: Boolean(degraded),
          warning: warning || null,
          timingMs,
          prompt,
          path: Array.isArray(path) ? path : null,
          steps: Number.isFinite(Number(steps)) ? Number(steps) : null,
          family: gameFamily,
        });
      });
    } catch (err) {
      if (isInvalidContextError(err)) {
        handleInvalidContext();
        return;
      }
      if (reqId !== latestRequestId) return;
      clearAnswerSafetyTimer();
      const error = err?.message || "Extension messaging error";
      console.warn("[Vicio] <- ANSWER", { reqId, ok: false, error, count: 0 });
      overlay?.error(error);
    }
  }

  overlay?.onManualPrompt((text) => {
    const prompt = { index: null, total: null, text };
    console.log("[Vicio] manual prompt", prompt);
    overlay.setPrompt(prompt);
    requestAnswer(prompt, { force: true });
  });

  overlay?.onRefresh(() => {
    if (!isContextValid()) {
      handleInvalidContext();
      return;
    }
    clearAnswerSafetyTimer();
    lastRequestKey = null;

    const livePrompt = adapter.readPrompt?.();
    const prompt =
      livePrompt && livePrompt.text
        ? livePrompt
        : activePromptText
          ? { index: null, total: null, text: activePromptText }
          : null;

    if (!prompt) {
      overlay?.error("No active prompt to refresh");
      return;
    }

    console.log("[Vicio] manual refresh", prompt);
    overlay.setPrompt(prompt);
    requestAnswer(prompt, { force: true, refresh: true });
  });

  // ---------------------------------------------------------------------------
  // 3. Reject watcher — passive logging & outcome ingest via adapter.readReject().
  // ---------------------------------------------------------------------------
  let lastRejectEl = null;
  let lastRejectHadShake = false;
  let lastRejectKey = null;
  let rejectInterval = null;

  function startRejectInterval() {
    if (rejectInterval) return;
    rejectInterval = setInterval(checkReject, 250);
  }

  function stopRejectInterval() {
    if (rejectInterval) {
      clearInterval(rejectInterval);
      rejectInterval = null;
    }
  }

  function checkReject() {
    if (!isContextValid()) {
      handleInvalidContext();
      return;
    }
    if (adapter.getPhase() !== "answering") {
      stopRejectInterval();
      return;
    }

    // Use shake-aware node tracking for adapters with .ds-reject-like nodes,
    // and normalized text deduplication for generic heuristic adapters.
    const el = document.querySelector(".ds-reject");
    if (el) {
      const hasShake = el.classList.contains("ds-reject-shake");
      if (el !== lastRejectEl || (!lastRejectHadShake && hasShake)) {
        lastRejectEl = el;
        lastRejectHadShake = hasShake;
        const rejectInfo = adapter.readReject();
        console.log("[Vicio] reject", rejectInfo);
        if (rejectInfo?.answer) emitOutcome("rejected", rejectInfo.answer);
      }
      lastRejectHadShake = hasShake;
      return;
    }

    lastRejectEl = null;
    lastRejectHadShake = false;
    const rejectInfo = adapter.readReject();
    if (!rejectInfo) {
      lastRejectKey = null;
      return;
    }
    const rKey = `${rejectInfo.answer ?? ""}|${rejectInfo.reason ?? ""}`;
    if (rKey !== lastRejectKey) {
      lastRejectKey = rKey;
      console.log("[Vicio] reject", rejectInfo);
      if (rejectInfo.answer) emitOutcome("rejected", rejectInfo.answer);
    }
  }

  // ---------------------------------------------------------------------------
  // 4. Main tick — called (debounced) on every MutationObserver callback.
  // ---------------------------------------------------------------------------
  let debounceTimer = null;
  let observingBody = false;

  let settleTimers = [];

  function scheduleSettleChecks() {
    for (const id of settleTimers) clearTimeout(id);
    settleTimers = [
      setTimeout(() => {
        if (isContextValid()) tick();
      }, 400),
      setTimeout(() => {
        if (isContextValid()) tick();
      }, 1100),
    ];
  }

  function handleMutation() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(tick, observingBody ? 150 : 50);
    if (gameFamily === "word-puzzle") {
      scheduleSettleChecks();
    }
  }

  function tick() {
    if (!isContextValid()) {
      handleInvalidContext();
      return;
    }
    const phase = adapter.getPhase();

    if (phase !== lastPhase) {
      lastPhase = phase;
      console.log("[Vicio] phase:", phase);

      if (phase === "answering") {
        lastCorrection = null;
        lastRejectEl = null;
        lastRejectHadShake = false;
        lastRejectKey = null;
      }
    }

    // "preview" is a known passive phase — log only.
    if (phase === "preview") return;

    if (phase === "answering") {
      startRejectInterval();

      const prompt = adapter.readPrompt();
      if (prompt) {
        const key =
          gameFamily === "word-puzzle"
            ? normalizePromptText(prompt.text)
            : `${prompt.index}|${prompt.text}`;
        if (key !== lastPromptKey) {
          lastPromptKey = key;
          console.log("[Vicio] new prompt", prompt, "timer:", adapter.readTimer());
          overlay?.setPrompt(prompt);
          requestAnswer(prompt, { force: gameFamily === "word-puzzle" });
        }
      }

      const correction = adapter.readCorrection();
      if (correction && correction !== lastCorrection) {
        lastCorrection = correction;
        console.log("[Vicio] correction:", correction);
      }
    } else {
      stopRejectInterval();
    }

    if (phase === "results" && (gameFamily === "word-puzzle" || gameFamily === "word-ladder")) {
      const prompt = adapter.readPrompt();
      if (prompt) {
        overlay?.setPrompt(prompt);
      }
      overlay?.dim(true);
      return;
    }

    if (phase === "feedback") {
      const progress = adapter.readProgress();
      const currentIndex = progress ? progress.index : null;
      const kind = adapter.getFeedbackKind();

      if (kind === "pending") {
        if (currentIndex !== lastPendingIndex) {
          lastPendingIndex = currentIndex;
          const sadMascot = adapter.isPendingSad ? adapter.isPendingSad() : false;
          console.log("[Vicio] feedback pending", { sad: sadMascot });
        }
        return;
      }

      if (currentIndex !== lastResultIndex) {
        const result = adapter.readResult();
        if (result) {
          lastResultIndex = currentIndex;
          console.log("[Vicio] result", result);

          if (result.accepted) {
            emitOutcome("landed", result.answerShown, {
              tier: result.tier && result.tier !== "miss" ? result.tier : undefined,
              points: result.points,
            });
          } else if (result.timedOut) {
            emitOutcome("timed_out", result.answerShown || "—", { points: 0 });
          } else {
            emitOutcome("missed", result.answerShown, { points: 0 });
          }

          // Keep the last prompt + answers visible (dimmed) until the next prompt.
          overlay?.dim(true);
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 5. Attach the main MutationObserver to the adapter root (or document.body).
  // ---------------------------------------------------------------------------
  let mainObserver = null;

  function getAdapterRoot() {
    return typeof adapter.getRoot === "function" ? adapter.getRoot() : document.body;
  }

  function attachMainObserver(rootEl) {
    if (mainObserver) mainObserver.disconnect();
    observingBody = rootEl === document.body;

    mainObserver = new MutationObserver((mutations) => {
      if (!isContextValid()) {
        handleInvalidContext();
        return;
      }
      if (!observingBody) {
        for (const m of mutations) {
          for (const removed of m.removedNodes) {
            if (removed === rootEl || removed.contains?.(rootEl)) {
              mainObserver.disconnect();
              stopRejectInterval();
              waitForRoot();
              return;
            }
          }
        }
      }
      handleMutation();
    });

    // Delayed re-check after Enter on tile-flip / board games (Wordle, Poople)
    // so tiles that finish animating ~1s later still trigger a fresh read.
    if ((gameFamily === "word-puzzle" || gameFamily === "word-ladder") && !window.__vicioKeyHooked) {
      window.__vicioKeyHooked = true;
      document.addEventListener("keydown", (e) => {
        if (e.key !== "Enter") return;
        if (!isContextValid()) {
          handleInvalidContext();
          return;
        }
        scheduleSettleChecks();
      });
    }

    const opts = observingBody
      ? {
          childList: true,
          subtree: true,
          characterData: true,
          attributes: gameFamily === "word-puzzle" || gameFamily === "word-ladder",
          ...(gameFamily === "word-puzzle" || gameFamily === "word-ladder"
            ? { attributeFilter: ["data-state", "data-status", "aria-label", "class", "data-word"] }
            : {}),
        }
      : {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["data-phase"],
          characterData: false,
        };

    mainObserver.observe(rootEl, opts);
    tick();
  }

  // ---------------------------------------------------------------------------
  // 6. Wait for the adapter root element to mount (Next.js / SPA safe).
  // ---------------------------------------------------------------------------
  function waitForRoot() {
    const existing = getAdapterRoot();
    if (existing) {
      attachMainObserver(existing);
      return;
    }

    const bodyObserver = new MutationObserver(() => {
      if (!isContextValid()) {
        handleInvalidContext();
        return;
      }
      const rootEl = getAdapterRoot();
      if (rootEl) {
        bodyObserver.disconnect();
        activeBodyObserver = null;
        attachMainObserver(rootEl);
      }
    });
    activeBodyObserver = bodyObserver;

    if (document.body) {
      bodyObserver.observe(document.body, { childList: true, subtree: true });
    } else {
      document.addEventListener("DOMContentLoaded", () => {
        const rootEl = getAdapterRoot();
        if (rootEl) {
          attachMainObserver(rootEl);
        } else if (document.body) {
          bodyObserver.observe(document.body, { childList: true, subtree: true });
        }
      }, { once: true });
    }

    setTimeout(() => {
      if (!getAdapterRoot()) {
        console.log("[Vicio] no root element yet on", location.pathname, "(still watching)");
      }
    }, 15_000);
  }

  waitForRoot();
})();
