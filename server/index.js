// Express server entry point: health check, POST /answer (with degraded fallback), and outcome endpoints.

import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import cors from "cors";
import { get as cacheGet, set as cacheSet } from "./cache.js";
import {
  PROMPT_VERSION,
  cacheKey,
  generateWithMeta,
  getFallbackCandidates,
  resolveModelChain,
} from "./candidates.js";
import { DEFAULT_ANSWER_LIMIT, MAX_ANSWER_LIMIT } from "./config.js";
import { getOutcomeSummary, recordOutcome } from "./outcomes.js";
import { rankCandidates } from "./scorer.js";
import { solveWordle } from "./wordle.js";
import { solvePoople } from "./poople.js";

const app = express();
const PORT = Number(process.env.PORT) || 8000;
const HOST = process.env.HOST || "0.0.0.0";
const inFlightAnswers = new Map();

const corsOptions = {
  origin: true,
  methods: ["GET", "POST", "OPTIONS"],
  allowedHeaders: ["Content-Type"],
  optionsSuccessStatus: 204,
};

app.use(cors(corsOptions));
app.options("/answer", cors(corsOptions));
app.options("/outcome", cors(corsOptions));
app.use(express.json({ limit: "64kb" }));

function toAnswerItem(scored) {
  return {
    answer: scored.candidate,
    tier: scored.tier,
    points: scored.points,
    pAccepted: scored.pAccepted,
    pEffective: scored.pEffective,
    expected: scored.expected,
    tierSource: scored.tierSource,
  };
}

// Health check — used by the extension background service worker and popup.
app.get("/health", (_req, res) => {
  res.json({ ok: true, name: "Vicio", promptVersion: PROMPT_VERSION, time: new Date().toISOString() });
});

// Answer endpoint — returns best answer + expanded ranked backups (default 12 total) with SQLite caching.
app.post("/answer", async (req, res) => {
  const tStart = performance.now();
  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};
    const family =
      typeof body.family === "string" && body.family.trim()
        ? body.family.trim()
        : "rarity-trivia";
    const direction =
      body.direction === "common" || (body.direction === undefined && family === "common-survey")
        ? "common"
        : "rare";
    const rareBias = body.rareBias !== false && direction === "rare";
    const rawLimit = body.limit ?? req.query.limit ?? DEFAULT_ANSWER_LIMIT;
    const parsedLimit = Number(rawLimit);
    const limit = Number.isFinite(parsedLimit)
      ? Math.min(MAX_ANSWER_LIMIT, Math.max(1, Math.floor(parsedLimit)))
      : DEFAULT_ANSWER_LIMIT;

    const text =
      typeof body.prompt === "string" ? body.prompt : body.prompt?.text;

    if (typeof text !== "string" || text.trim().length === 0 || text.length >= 500) {
      return res
        .status(400)
        .json({ error: "prompt.text must be a non-empty string under 500 chars" });
    }

    // Deterministic Wordle constraint solver — bypasses Gemini and SQLite trivia cache (<5ms).
    if (family === "word-puzzle") {
      const tScore = performance.now();
      const solved = solveWordle(body.constraints ?? text, { limit });
      const score = Math.round(performance.now() - tScore);
      const total = Math.round(performance.now() - tStart);
      console.log(
        `[Vicio] ${text} -> ${solved.best?.answer ?? "none"} (pool=${solved.remainingCount}) [wordle] (${total}ms)`
      );
      return res.json({
        best: solved.best,
        backups: solved.backups,
        remainingCount: solved.remainingCount,
        solved: solved.solved,
        exhausted: solved.exhausted,
        cached: false,
        degraded: false,
        timingMs: { total, llm: 0, score },
      });
    }

    // Deterministic Poople BFS word-ladder solver — bypasses Gemini and SQLite trivia cache (<5ms).
    if (family === "word-ladder") {
      const tScore = performance.now();
      const solved = solvePoople(body.word ?? text, { limit });
      const score = Math.round(performance.now() - tScore);
      const total = Math.round(performance.now() - tStart);
      console.log(
        `[Vicio] ${text} -> ${solved.best?.answer ?? "none"} (moves=${solved.moves ?? "n/a"}) [poople] (${total}ms)`
      );
      return res.json({
        best: solved.best,
        backups: solved.backups,
        path: solved.path,
        moves: solved.moves,
        steps: solved.steps ?? solved.moves ?? null,
        solved: solved.solved,
        cached: false,
        degraded: false,
        timingMs: { total, llm: 0, score },
      });
    }

    const models = resolveModelChain();
    const refresh = body.refresh === true;
    const key = cacheKey(family, text, direction);
    const hit = refresh ? null : cacheGet(key);
    if (hit) {
      const total = Math.round(performance.now() - tStart);
      const backups = Array.isArray(hit.backups) ? hit.backups.slice(0, Math.max(0, limit - 1)) : [];
      console.log(`[Vicio] ${text} -> ${hit.best?.answer ?? "none"} [${PROMPT_VERSION} cache] (${total}ms)`);
      return res.json({
        best: hit.best,
        backups,
        cached: true,
        degraded: false,
        timingMs: { total, llm: 0, score: 0 },
      });
    }

    // Keep HTTP 503 strictly for missing configuration (no API key).
    if (!process.env.GEMINI_API_KEY) {
      const total = Math.round(performance.now() - tStart);
      console.log(`[Vicio] ${text} -> error: GEMINI_API_KEY not set [${models[0]}] (${total}ms)`);
      return res.status(503).json({ error: "GEMINI_API_KEY not set" });
    }

    const tLlm = performance.now();
    // Coalesce concurrent identical cache-miss requests so bursts never trigger duplicate Gemini calls.
    let genPromise = !refresh ? inFlightAnswers.get(key) : null;
    if (!genPromise) {
      genPromise = generateWithMeta(text, { family }).finally(() => {
        if (inFlightAnswers.get(key) === genPromise) {
          inFlightAnswers.delete(key);
        }
      });
      if (!refresh) inFlightAnswers.set(key, genPromise);
    }
    const gen = await genPromise;
    const llm = Math.round(performance.now() - tLlm);

    // Last-resort deterministic fallback: return HTTP 200 degraded instead of 502 dead-end.
    if (gen.candidates.length === 0) {
      const tScore = performance.now();
      const fallbackRaw = getFallbackCandidates(text, family);
      const fallbackRanked = rankCandidates(fallbackRaw, { direction, rareBias, family }).map(
        toAnswerItem
      );
      const score = Math.round(performance.now() - tScore);
      const total = Math.round(performance.now() - tStart);

      console.warn(
        `[Vicio] ${text} -> DEGRADED fallback (${gen.error}) [${PROMPT_VERSION}] (${total}ms)`
      );
      return res.status(200).json({
        best: fallbackRanked[0],
        backups: fallbackRanked.slice(1, Math.max(0, limit)),
        cached: false,
        degraded: true,
        warning: "LLM overloaded — showing fallback suggestions",
        timingMs: { total, llm, score },
      });
    }

    const tScore = performance.now();
    const ranked = rankCandidates(gen.candidates, { direction, rareBias, family }).map(toAnswerItem);
    const score = Math.round(performance.now() - tScore);

    const best = ranked[0];
    const cachedBackups = ranked.slice(1, MAX_ANSWER_LIMIT);
    const backups = cachedBackups.slice(0, Math.max(0, limit - 1));
    const total = Math.round(performance.now() - tStart);

    cacheSet(key, family, { best, backups: cachedBackups });
    console.log(
      `[Vicio] ${text} -> ${best.answer} (${ranked.length} ranked) [${PROMPT_VERSION} ${gen.model}${refresh ? " refresh" : ""}] (${total}ms)`
    );

    return res.json({
      best,
      backups,
      cached: false,
      degraded: false,
      timingMs: { total, llm, score },
    });
  } catch (err) {
    const total = Math.round(performance.now() - tStart);
    console.error(`[Vicio] /answer unexpected error (${total}ms):`, err);
    return res.status(500).json({ error: err?.message || "Internal server error" });
  }
});

// Outcome ingest endpoint — records landed/rejected/missed/timed_out events for calibration.
app.post("/outcome", (req, res) => {
  try {
    const result = recordOutcome(req.body);
    if (!result.ok) {
      return res.status(400).json({ error: result.error });
    }
    return res.json({ ok: true, id: result.id });
  } catch (err) {
    console.error("[Vicio] /outcome unexpected error:", err);
    return res.status(500).json({ error: err?.message || "Internal server error" });
  }
});

// Aggregated outcome summary for monitoring and calibration.
app.get("/outcomes/summary", (req, res) => {
  try {
    const game = typeof req.query.game === "string" ? req.query.game : undefined;
    const minSamples = req.query.minSamples !== undefined ? Number(req.query.minSamples) : 1;
    return res.json(getOutcomeSummary({ game, minSamples }));
  } catch (err) {
    console.error("[Vicio] /outcomes/summary unexpected error:", err);
    return res.status(500).json({ error: err?.message || "Internal server error" });
  }
});

// Final JSON error handler (e.g., malformed JSON request body).
app.use((err, _req, res, _next) => {
  const status = err?.status || err?.statusCode || 500;
  return res.status(status).json({ error: err?.message || "Internal server error" });
});

export { app };

const isMain =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  app.listen(PORT, HOST, () => {
    const chain = resolveModelChain();
    console.log(`[Vicio] server running at http://localhost:${PORT} (bound ${HOST}:${PORT})`);
    console.log(
      `[Vicio] PROMPT_VERSION=${PROMPT_VERSION} | GEMINI_MODEL=${chain[0]} | fallbacks=${chain.slice(1).join(",") || "none"}`
    );
  });
}
