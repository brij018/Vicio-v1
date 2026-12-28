// Express server entry point: health check and POST /answer trivia endpoint.

import "dotenv/config";
import express from "express";
import cors from "cors";
import { get as cacheGet, set as cacheSet } from "./cache.js";
import { cacheKey, generate } from "./candidates.js";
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
    expected: scored.expected,
    tierSource: scored.tierSource,
  };
}

// Health check — used by the extension background service worker to verify connectivity.
app.get("/health", (_req, res) => {
  res.json({ ok: true, name: "Vicio", time: new Date().toISOString() });
});

// Answer endpoint — returns best answer + top 3 backups with SQLite caching.
app.post("/answer", async (req, res) => {
  const tStart = performance.now();
  const body = req.body ?? {};
  const family = typeof body.family === "string" && body.family ? body.family : "rarity-trivia";
  const direction = body.direction === "common" ? "common" : "rare";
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
    console.log(`[Vicio] ${text} -> ${hit.best?.answer ?? "none"} [${model}] (${total}ms, cached)`);
    return res.json({
      best: hit.best,
      backups: hit.backups,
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
  const candidates = await generate(text);
  const llm = Math.round(performance.now() - tLlm);

  if (candidates.length === 0) {
    const total = Math.round(performance.now() - tStart);
    console.log(`[Vicio] ${text} -> error: no candidates [${model}] (${total}ms)`);
    return res.status(502).json({ error: "Failed to generate candidate answers" });
  }

  const tScore = performance.now();
  const ranked = rankCandidates(candidates, { direction }).map(toAnswerItem);
  const score = Math.round(performance.now() - tScore);

  const best = ranked[0];
  const backups = ranked.slice(1, 4);
  const total = Math.round(performance.now() - tStart);

  cacheSet(key, family, { best, backups });
  console.log(`[Vicio] ${text} -> ${best.answer} [${model}] (${total}ms)`);

  return res.json({
    best,
    backups,
    cached: false,
    timingMs: { total, llm, score },
  });
});

app.listen(PORT, () => {
  console.log(`[Vicio] server running at http://localhost:${PORT}`);
});
