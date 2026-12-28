// Background service worker: bridges content scripts and the Vicio backend.

const BACKEND_URLS = ["http://localhost:8000", "http://127.0.0.1:8000"];
const ANSWER_TIMEOUT_MS = 15_000;
const OUTCOME_TIMEOUT_MS = 5_000;
const OFFLINE_MSG = "Backend offline — run 'npm run dev' in vicio/server/";

function isNetworkFailure(err) {
  const msg = String(err?.message || err || "");
  return /failed to fetch|networkerror|connection refused|load failed/i.test(msg);
}

async function fetchBackend(path, init, signal) {
  let lastErr = null;
  for (const base of BACKEND_URLS) {
    try {
      return await fetch(`${base}${path}`, { ...init, signal });
    } catch (err) {
      lastErr = err;
      if (err?.name === "AbortError") throw err;
      if (!isNetworkFailure(err)) throw err;
      // Retry against 127.0.0.1 if localhost resolution fails on Windows.
    }
  }
  throw lastErr;
}

async function handlePing() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OUTCOME_TIMEOUT_MS);
  try {
    const res = await fetchBackend("/health", { method: "GET" }, controller.signal);
    const data = await res.json().catch(() => null);
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}`, status: res.status };
    return { ok: true, data };
  } catch (err) {
    if (err?.name === "AbortError") {
      return { ok: false, error: "Health check timed out", status: null };
    }
    return {
      ok: false,
      error: isNetworkFailure(err) ? OFFLINE_MSG : err?.message || OFFLINE_MSG,
      status: null,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function handleOutcome(payload) {
  const controller = new AbortController();
  const t0 = performance.now();
  const timer = setTimeout(() => controller.abort(), OUTCOME_TIMEOUT_MS);
  console.log("[Vicio BG] -> POST /outcome", {
    game: payload?.game,
    outcome: payload?.outcome,
    answer: payload?.answer,
  });

  try {
    const res = await fetchBackend(
      "/outcome",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload ?? {}),
      },
      controller.signal
    );
    const elapsedMs = Math.round(performance.now() - t0);
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const errorMsg = data?.error || `HTTP ${res.status}`;
      console.warn(`[Vicio BG] <- /outcome ${res.status} (${elapsedMs}ms)`, errorMsg);
      return { ok: false, error: errorMsg, status: res.status };
    }
    console.log(`[Vicio BG] <- /outcome ${res.status} (${elapsedMs}ms)`, data);
    return { ok: true, data };
  } catch (err) {
    const elapsedMs = Math.round(performance.now() - t0);
    if (err?.name === "AbortError") {
      console.warn(`[Vicio BG] <- /outcome ABORT (${elapsedMs}ms)`);
      return { ok: false, error: "Outcome request timed out (5s)", status: null };
    }
    const msg = isNetworkFailure(err) ? OFFLINE_MSG : err?.message || "Outcome send failed";
    console.warn(`[Vicio BG] <- /outcome ERROR (${elapsedMs}ms)`, msg);
    return { ok: false, error: msg, status: null };
  } finally {
    clearTimeout(timer);
  }
}

async function handleAnswer(payload) {
  const controller = new AbortController();
  const t0 = performance.now();
  const timer = setTimeout(() => controller.abort(), ANSWER_TIMEOUT_MS);
  const promptText =
    typeof payload?.prompt === "string" ? payload.prompt : payload?.prompt?.text ?? "";
  const body = { ...(payload ?? {}), refresh: Boolean(payload?.refresh) };
  console.log("[Vicio BG] -> POST /answer", {
    game: body.game,
    refresh: body.refresh,
    prompt: promptText,
  });

  try {
    const res = await fetchBackend(
      "/answer",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
      controller.signal
    );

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
    const msg = isNetworkFailure(err) ? OFFLINE_MSG : err?.message || OFFLINE_MSG;
    console.warn(`[Vicio BG] <- ERROR (${elapsedMs}ms)`, msg);
    return { ok: false, error: msg, status: null };
  } finally {
    clearTimeout(timer);
  }
}

function dispatchAsync(fn, sendResponse) {
  let responded = false;
  const reply = (payload) => {
    if (responded) return;
    responded = true;
    try {
      sendResponse(payload);
    } catch {
      // Ignore closed message port errors.
    }
  };
  try {
    fn()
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

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== "object") return false;

  if (message.type === "PING") {
    return dispatchAsync(() => handlePing(), sendResponse);
  }
  if (message.type === "ANSWER") {
    return dispatchAsync(() => handleAnswer(message.payload), sendResponse);
  }
  if (message.type === "OUTCOME") {
    return dispatchAsync(() => handleOutcome(message.payload), sendResponse);
  }

  return false;
});
