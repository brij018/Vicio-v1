// Express server entry point: health check and POST /answer trivia endpoint.

import "dotenv/config";
import express from "express";
import cors from "cors";
import { get as cacheGet, set as cacheSet } from "./cache.js";
import { cacheKey, generate } from "./candidates.js";
import { DEFAULT_ANSWER_LIMIT, MAX_ANSWER_LIMIT } from "./config.js";
import { getOutcomeSummary, recordOutcome } from "./outcomes.js";
import { rankCandidates } from "./scorer.js";

const app = express();
const PORT = process.env.PORT || 8000;

app.use(cors());
app.use(express.json());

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

// Health check — used by the extension background service worker to verify connectivity.
app.get("/health", (_req, res) => {
  res.json({ ok: true, name: "Vicio", time: new Date().toISOString() });
});

// Answer endpoint — returns best answer + expanded ranked backups (default 12 total) with SQLite caching.
app.post("/answer", async (req, res) => {
  const tStart = performance.now();
  const body = req.body ?? {};
  const family = typeof body.family === "string" && body.family ? body.family : "rarity-trivia";
  const direction = body.direction === "common" ? "common" : "rare";
  const rareBias = body.rareBias !== false && direction === "rare";
  const rawLimit = body.limit ?? req.query.limit ?? DEFAULT_ANSWER_LIMIT;
  const parsedLimit = Number(rawLimit);
  const limit = Number.isFinite(parsedLimit)
    ? Math.min(MAX_ANSWER_LIMIT, Math.max(1, Math.floor(parsedLimit)))
    : DEFAULT_ANSWER_LIMIT;
  const text = body.prompt?.text;

  if (typeof text !== "string" || text.trim().length === 0 || text.length >= 500) {
    return res
      .status(400)
      .json({ error: "prompt.text must be a non-empty string under 500 chars" });
  }

  const model = process.env.GEMINI_MODEL || "gemini-2.5-flash-lite";
  const key = cacheKey(family, text);
  const hit = cacheGet(key);
  if (hit) {
    const total = Math.round(performance.now() - tStart);
    const backups = Array.isArray(hit.backups) ? hit.backups.slice(0, Math.max(0, limit - 1)) : [];
    console.log(`[Vicio] ${text} -> ${hit.best?.answer ?? "none"} [${model}] (${total}ms, cached)`);
    return res.json({
      best: hit.best,
      backups,
      cached: true,
      timingMs: { total, llm: 0, score: 0 },
    });
  }

  if (!process.env.GEMINI_API_KEY) {
    const total = Math.round(performance.now() - tStart);
    console.log(`[Vicio] ${text} -> error: GEMINI_API_KEY not set [${model}] (${total}ms)`);
    return res.status(503).json({ error: "GEMINI_API_KEY not set" });
  }

  const tLlm = performance.now();
  const candidates = await generate(text, { family });
  const llm = Math.round(performance.now() - tLlm);

  if (candidates.length === 0) {
    const total = Math.round(performance.now() - tStart);
    console.log(`[Vicio] ${text} -> error: no candidates [${model}] (${total}ms)`);
    return res.status(502).json({ error: "Failed to generate candidate answers" });
  }

  const tScore = performance.now();
  const ranked = rankCandidates(candidates, { direction, rareBias }).map(toAnswerItem);
  const score = Math.round(performance.now() - tScore);

  const best = ranked[0];
  const cachedBackups = ranked.slice(1, MAX_ANSWER_LIMIT);
  const backups = cachedBackups.slice(0, Math.max(0, limit - 1));
  const total = Math.round(performance.now() - tStart);

  cacheSet(key, family, { best, backups: cachedBackups });
  console.log(`[Vicio] ${text} -> ${best.answer} (${ranked.length} ranked) [${model}] (${total}ms)`);

  return res.json({
    best,
    backups,
    cached: false,
    timingMs: { total, llm, score },
  });
});

// Outcome ingest endpoint — records landed/rejected/missed/timed_out events for calibration.
app.post("/outcome", (req, res) => {
  const result = recordOutcome(req.body);
  if (!result.ok) {
    return res.status(400).json({ error: result.error });
  }
  return res.json({ ok: true, id: result.id });
});

// Aggregated outcome summary for monitoring and calibration.
app.get("/outcomes/summary", (req, res) => {
  const game = typeof req.query.game === "string" ? req.query.game : undefined;
  const minSamples = req.query.minSamples !== undefined ? Number(req.query.minSamples) : 1;
  return res.json(getOutcomeSummary({ game, minSamples }));
});

app.listen(PORT, () => {
  console.log(`[Vicio] server running at http://localhost:${PORT}`);
});
