// Background service worker: bridges content scripts and the Vicio backend.

const BACKEND_URL = "http://localhost:8000";
const ANSWER_TIMEOUT_MS = 15_000;
const OUTCOME_TIMEOUT_MS = 5_000;

async function handleOutcome(payload) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OUTCOME_TIMEOUT_MS);

  try {
    const res = await fetch(`${BACKEND_URL}/outcome`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload ?? {}),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      return { ok: false, error: data?.error || `HTTP ${res.status}`, status: res.status };
    }
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: err?.message || "Outcome send failed", status: null };
  } finally {
    clearTimeout(timer);
  }
}

async function handleAnswer(payload) {
  const controller = new AbortController();
  const t0 = performance.now();
  const timer = setTimeout(() => controller.abort(), ANSWER_TIMEOUT_MS);
  const promptText = payload?.prompt?.text ?? "";
  console.log("[Vicio BG] -> POST /answer", { game: payload?.game, prompt: promptText });

  try {
    const res = await fetch(`${BACKEND_URL}/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload ?? {}),
      signal: controller.signal,
    });

    const elapsedMs = Math.round(performance.now() - t0);
    const rawText = await res.text();
    let parsed = null;
    try {
      parsed = rawText ? JSON.parse(rawText) : null;
    } catch {
      parsed = null;
    }

    if (!res.ok) {
      const errorMsg =
        parsed?.error ||
        (rawText ? rawText.slice(0, 160) : `HTTP ${res.status}`);
      console.warn(`[Vicio BG] <- ${res.status} (${elapsedMs}ms)`, errorMsg);
      return { ok: false, error: errorMsg, status: res.status };
    }

    if (!parsed) {
      console.warn(`[Vicio BG] <- ${res.status} invalid JSON (${elapsedMs}ms)`);
      return { ok: false, error: "Invalid JSON from backend", status: res.status };
    }

    console.log(`[Vicio BG] <- ${res.status} (${elapsedMs}ms)`, {
      cached: Boolean(parsed.cached),
      best: parsed.best?.answer ?? null,
      count: (parsed.best ? 1 : 0) + (Array.isArray(parsed.backups) ? parsed.backups.length : 0),
    });
    return { ok: true, data: parsed };
  } catch (err) {
    const elapsedMs = Math.round(performance.now() - t0);
    if (err?.name === "AbortError") {
      console.warn(`[Vicio BG] <- ABORT timeout (${elapsedMs}ms)`);
      return { ok: false, error: "Request timed out (15s)", status: null };
    }
    console.warn(`[Vicio BG] <- ERROR (${elapsedMs}ms)`, err?.message || "Backend unreachable");
    return {
      ok: false,
      error: err?.message || "Backend unreachable",
      status: null,
    };
  } finally {
    clearTimeout(timer);
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== "object") return false;

  if (message.type === "PING") {
    fetch(`${BACKEND_URL}/health`)
      .then((res) => res.json())
      .then((data) => sendResponse({ ok: true, data }))
      .catch((err) => sendResponse({ ok: false, error: err.message, status: null }));
    return true;
  }

  if (message.type === "ANSWER") {
    let responded = false;
    const reply = (payload) => {
      if (responded) return;
      responded = true;
      sendResponse(payload);
    };
    try {
      handleAnswer(message.payload)
        .then(reply)
        .catch((err) =>
          reply({
            ok: false,
            error: err?.message || "Unexpected background error",
            status: null,
          })
        );
    } catch (err) {
      reply({
        ok: false,
        error: err?.message || "Unexpected synchronous error",
        status: null,
      });
    }
    return true;
  }

  if (message.type === "OUTCOME") {
    handleOutcome(message.payload).then(sendResponse);
    return true;
  }

  return false;
});
