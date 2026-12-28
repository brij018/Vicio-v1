// Outcome store and calibration helpers: logs live round outcomes in sql.js and computes metrics.

import { db, get as cacheGet, scheduleFlush } from "./cache.js";
import { PROMPT_VERSION, cacheKey, normalize as normalizePrompt } from "./candidates.js";
import { TIER_RANK_THRESHOLDS, VALIDITY_PRIOR } from "./config.js";
import { rankOf, tierFor } from "./scorer.js";

export const ALLOWED_OUTCOMES = new Set(["landed", "rejected", "missed", "timed_out"]);
export const ALLOWED_SOURCES = new Set(["auto", "suggest", "manual"]);
const TIER_ORDER = ["plankton", "schooler", "rare", "deepcut"];

db.run(`
  CREATE TABLE IF NOT EXISTS outcomes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ts INTEGER NOT NULL,
    game TEXT NOT NULL,
    family TEXT,
    direction TEXT,
    prompt_norm TEXT NOT NULL,
    prompt_version TEXT NOT NULL,
    answer TEXT NOT NULL,
    answer_norm TEXT NOT NULL,
    tier TEXT,
    tier_source TEXT,
    rank_num INTEGER,
    p_accepted REAL,
    p_effective REAL,
    points INTEGER,
    outcome TEXT NOT NULL,
    source TEXT NOT NULL,
    raw_json TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_outcomes_game_tier_outcome ON outcomes (game, tier, outcome);
  CREATE INDEX IF NOT EXISTS idx_outcomes_prompt_answer ON outcomes (prompt_norm, answer_norm);
`);

/**
 * Normalize an answer string for matching and deduplication.
 * @param {string} text
 * @returns {string}
 */
export function normalizeAnswer(text) {
  return String(text ?? "")
    .trim()
    .replace(/^[\u201C\u2018"']+|[\u201D\u2019"']+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function toOptionalNumber(val) {
  if (val === undefined || val === null || val === "") return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

/**
 * Validate a POST /outcome request body and return normalized fields or an error message.
 * @param {object} body
 */
export function validateOutcomeInput(body) {
  if (!body || typeof body !== "object") {
    return { ok: false, error: "Request body must be a JSON object" };
  }

  const game = typeof body.game === "string" ? body.game.trim() : "";
  if (!game) return { ok: false, error: "game must be a non-empty string" };

  const promptRaw =
    typeof body.prompt === "string" ? body.prompt : body.prompt?.text;
  const promptText = typeof promptRaw === "string" ? promptRaw.trim() : "";
  if (!promptText) return { ok: false, error: "prompt must be a non-empty string" };

  const outcome = typeof body.outcome === "string" ? body.outcome.trim() : "";
  if (!ALLOWED_OUTCOMES.has(outcome)) {
    return {
      ok: false,
      error: `outcome must be one of: ${[...ALLOWED_OUTCOMES].join(", ")}`,
    };
  }

  const rawAnswer = typeof body.answer === "string" ? body.answer.trim() : "";
  if (!rawAnswer && outcome !== "timed_out") {
    return { ok: false, error: "answer must be a non-empty string" };
  }
  const answer = rawAnswer || "—";

  const source =
    body.source === undefined || body.source === null || body.source === ""
      ? "manual"
      : String(body.source).trim();
  if (!ALLOWED_SOURCES.has(source)) {
    return {
      ok: false,
      error: `source must be one of: ${[...ALLOWED_SOURCES].join(", ")}`,
    };
  }

  const family =
    typeof body.family === "string" && body.family.trim()
      ? body.family.trim()
      : "rarity-trivia";
  const direction = body.direction === "common" ? "common" : "rare";
  const promptVersion =
    typeof body.promptVersion === "string" && body.promptVersion.trim()
      ? body.promptVersion.trim()
      : PROMPT_VERSION;

  return {
    ok: true,
    value: {
      game,
      family,
      direction,
      promptText,
      promptNorm: normalizePrompt(promptText),
      promptVersion,
      answer,
      answerNorm: normalizeAnswer(answer),
      outcome,
      source,
      tier: typeof body.tier === "string" && body.tier.trim() ? body.tier.trim().toLowerCase() : null,
      tierSource:
        typeof body.tierSource === "string" && body.tierSource.trim()
          ? body.tierSource.trim().toLowerCase()
          : null,
      rankNum: toOptionalNumber(body.rankNum),
      pAccepted: toOptionalNumber(body.pAccepted),
      pEffective: toOptionalNumber(body.pEffective),
      points: (() => {
        const n = toOptionalNumber(body.points);
        return n !== null ? Math.round(n) : null;
      })(),
      ts: (() => {
        const n = toOptionalNumber(body.ts);
        return n !== null ? Math.round(n) : Date.now();
      })(),
      rawJson: JSON.stringify(body),
    },
  };
}

function findCachedCandidate(family, promptText, answerNorm) {
  const hit = cacheGet(cacheKey(family, promptText));
  if (!hit) return null;
  const items = [hit.best, ...(Array.isArray(hit.backups) ? hit.backups : [])].filter(Boolean);
  for (const item of items) {
    if (normalizeAnswer(item.answer) === answerNorm) return item;
  }
  return null;
}

/**
 * Validate, enrich from cache/scorer, and persist a live outcome row.
 * @param {object} body
 * @returns {{ ok: true, id: number } | { ok: false, error: string }}
 */
export function recordOutcome(body) {
  const check = validateOutcomeInput(body);
  if (!check.ok) return check;

  const v = check.value;
  const cachedItem = findCachedCandidate(v.family, v.promptText, v.answerNorm);

  const tier = v.tier ?? cachedItem?.tier ?? null;
  const tierSource = v.tierSource ?? cachedItem?.tierSource ?? null;
  const pAccepted = v.pAccepted ?? (Number.isFinite(cachedItem?.pAccepted) ? cachedItem.pAccepted : null);
  const pEffective = v.pEffective ?? (Number.isFinite(cachedItem?.pEffective) ? cachedItem.pEffective : null);
  const points =
    v.points ??
    (v.outcome === "rejected" || v.outcome === "missed" || v.outcome === "timed_out"
      ? 0
      : Number.isFinite(cachedItem?.points)
        ? Math.round(cachedItem.points)
        : null);

  const rankNum =
    v.rankNum !== null ? v.rankNum : v.outcome === "timed_out" ? null : rankOf(v.answer);

  let finalTier = tier;
  let finalTierSource = tierSource;
  if (!finalTier && rankNum !== null) {
    finalTier = tierFor(v.answer, v.direction).tier;
    if (!finalTierSource) finalTierSource = "frequency";
  }

  db.run(
    `INSERT INTO outcomes (
      ts, game, family, direction, prompt_norm, prompt_version,
      answer, answer_norm, tier, tier_source, rank_num,
      p_accepted, p_effective, points, outcome, source, raw_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      v.ts,
      v.game,
      v.family,
      v.direction,
      v.promptNorm,
      v.promptVersion,
      v.answer,
      v.answerNorm,
      finalTier,
      finalTierSource,
      rankNum,
      pAccepted,
      pEffective,
      points,
      v.outcome,
      v.source,
      v.rawJson,
    ]
  );

  const res = db.exec("SELECT last_insert_rowid() AS id");
  const id = res[0]?.values?.[0]?.[0] ?? null;
  scheduleFlush();

  return { ok: true, id };
}

/**
 * Compute linear-interpolated percentile on a sorted ascending array of numbers.
 * @param {number[]} sorted
 * @param {number} p - fraction in [0, 1]
 * @returns {number | null}
 */
export function percentile(sorted, p) {
  if (!sorted.length) return null;
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return Math.round(sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo));
}

function summarizeBucket(rows, minSamples) {
  const counts = { landed: 0, rejected: 0, missed: 0, timed_out: 0 };
  const landedPoints = [];
  const ranks = [];

  for (const r of rows) {
    if (r.outcome in counts) counts[r.outcome] += 1;
    if (r.outcome === "landed" && Number.isFinite(r.points)) {
      landedPoints.push(Number(r.points));
    }
    if (Number.isFinite(r.rank_num)) {
      ranks.push(Number(r.rank_num));
    }
  }

  ranks.sort((a, b) => a - b);
  const decisionCount = counts.landed + counts.rejected;
  const rawAcceptanceRate =
    decisionCount > 0 ? Number((counts.landed / decisionCount).toFixed(4)) : null;
  const acceptanceRate = decisionCount >= minSamples ? rawAcceptanceRate : null;
  const avgPoints =
    landedPoints.length > 0
      ? Number(
          (landedPoints.reduce((acc, n) => acc + n, 0) / landedPoints.length).toFixed(2)
        )
      : null;

  return {
    total: rows.length,
    ...counts,
    decisionCount,
    acceptanceRate,
    rawAcceptanceRate,
    avgPoints,
    rankPercentiles: {
      count: ranks.length,
      p10: percentile(ranks, 0.1),
      p50: percentile(ranks, 0.5),
      p90: percentile(ranks, 0.9),
    },
  };
}

/**
 * Pure aggregation over an array of outcome row objects.
 * @param {Array<object>} rows
 * @param {{ minSamples?: number }} [opts]
 */
export function aggregateOutcomes(rows, { minSamples = 1 } = {}) {
  const safeMin = Math.max(1, Number.isFinite(Number(minSamples)) ? Math.floor(Number(minSamples)) : 1);
  const counts = { landed: 0, rejected: 0, missed: 0, timed_out: 0 };
  const byTierMap = new Map();
  const byTierSourceMap = new Map();
  const singleWordCollisions = [];

  for (const row of rows) {
    if (row.outcome in counts) counts[row.outcome] += 1;

    const tierKey = row.tier || "unknown";
    if (!byTierMap.has(tierKey)) byTierMap.set(tierKey, []);
    byTierMap.get(tierKey).push(row);

    const srcKey = row.tier_source || "unknown";
    if (!byTierSourceMap.has(srcKey)) byTierSourceMap.set(srcKey, []);
    byTierSourceMap.get(srcKey).push(row);

    const isSingleWord = typeof row.answer === "string" && !/\s/.test(row.answer.trim());
    const looksProper = typeof row.answer === "string" && /^[A-Z]/.test(row.answer.trim());
    if (
      row.tier_source === "frequency" &&
      isSingleWord &&
      row.rank_num !== null &&
      row.rank_num !== undefined &&
      (looksProper || (row.outcome === "rejected" && (row.tier === "plankton" || row.tier === "schooler")))
    ) {
      singleWordCollisions.push({
        answer: row.answer,
        tier: row.tier,
        rank: row.rank_num,
        outcome: row.outcome,
      });
    }
  }

  const byTier = {};
  for (const [key, list] of byTierMap.entries()) {
    byTier[key] = summarizeBucket(list, safeMin);
  }

  const byTierSource = {};
  for (const [key, list] of byTierSourceMap.entries()) {
    byTierSource[key] = summarizeBucket(list, safeMin);
  }

  return {
    totalOutcomes: rows.length,
    minSamples: safeMin,
    counts,
    byTier,
    byTierSource,
    singleWordCollisions,
  };
}

/**
 * Query outcomes from SQLite (optionally filtered by game) and aggregate metrics.
 * @param {{ game?: string, minSamples?: number }} [opts]
 */
export function getOutcomeSummary({ game, minSamples = 1 } = {}) {
  const hasGame = typeof game === "string" && game.trim().length > 0;
  const sql = hasGame
    ? "SELECT * FROM outcomes WHERE game = ? ORDER BY ts DESC"
    : "SELECT * FROM outcomes ORDER BY ts DESC";
  const stmt = db.prepare(sql);
  if (hasGame) stmt.bind([game.trim()]);

  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();

  return {
    game: hasGame ? game.trim() : null,
    ...aggregateOutcomes(rows, { minSamples }),
  };
}

/**
 * Format a human-readable dry-run calibration report from outcome rows.
 * Never mutates config.js.
 * @param {Array<object>} rows
 * @param {{ minSamples?: number, thresholds?: object, priors?: object }} [opts]
 * @returns {string}
 */
export function formatCalibrationReport(
  rows,
  { minSamples = 10, thresholds = TIER_RANK_THRESHOLDS, priors = VALIDITY_PRIOR } = {}
) {
  const lines = [];
  lines.push("Vicio Calibration Report (DRY-RUN — config.js will NOT be modified)");
  lines.push("====================================================================");

  if (!rows || rows.length === 0) {
    lines.push("No outcomes recorded yet in data/vicio.db.");
    lines.push("Play a few Krillion rounds with the backend running to populate `outcomes`,");
    lines.push("then re-run: npm run calibrate");
    return lines.join("\n");
  }

  const summary = aggregateOutcomes(rows, { minSamples });
  lines.push(
    `Total outcomes: ${summary.totalOutcomes} ` +
      `(landed=${summary.counts.landed}, rejected=${summary.counts.rejected}, ` +
      `missed=${summary.counts.missed}, timed_out=${summary.counts.timed_out}) | minSamples=${summary.minSamples}`
  );

  // (a) Per-tier empirical acceptance rate vs current VALIDITY_PRIOR
  lines.push("\n(a) Empirical Acceptance Rate vs VALIDITY_PRIOR");
  lines.push("tier       | n(L+R) | landed | rejected | empirical | prior | delta");
  lines.push("-----------|--------|--------|----------|-----------|-------|------");

  const priorSuggestions = {};
  for (const tier of TIER_ORDER) {
    const b = summary.byTier[tier];
    const prior = priors[tier];
    if (!b || b.decisionCount === 0) {
      lines.push(`${tier.padEnd(10)} | ${"0".padStart(6)} | ${"0".padStart(6)} | ${"0".padStart(8)} | ${"n/a".padStart(9)} | ${prior.toFixed(2).padStart(5)} | n/a`);
      continue;
    }
    const empStr = b.rawAcceptanceRate.toFixed(2);
    const delta = b.rawAcceptanceRate - prior;
    const tag = b.decisionCount >= summary.minSamples ? "" : " *";
    lines.push(
      `${tier.padEnd(10)} | ${String(b.decisionCount).padStart(6)} | ${String(b.landed).padStart(6)} | ` +
        `${String(b.rejected).padStart(8)} | ${(empStr + tag).padStart(9)} | ${prior.toFixed(2).padStart(5)} | ` +
        `${(delta >= 0 ? "+" : "") + delta.toFixed(2)}`
    );
    if (b.decisionCount >= summary.minSamples) {
      // Gentle shrinkage (50/50 blend) toward empirical rate clamped to [0.2, 0.98].
      const suggested = Math.min(0.98, Math.max(0.2, Number(((prior + b.rawAcceptanceRate) / 2).toFixed(2))));
      if (Math.abs(suggested - prior) >= 0.03) {
        priorSuggestions[tier] = { current: prior, empirical: b.rawAcceptanceRate, suggested };
      }
    }
  }
  lines.push("(* below --min-samples threshold; excluded from suggestions)");

  // (b) Observed frequency rank distribution per tier & source comparison
  lines.push("\n(b) Frequency Rank Distribution (p10 / p50 / p90) vs TIER_RANK_THRESHOLDS");
  lines.push("tier       | n(rank) | p10     | p50     | p90     | current max");
  lines.push("-----------|---------|---------|---------|---------|------------");
  const thresholdSuggestions = {};
  for (const tier of TIER_ORDER) {
    const b = summary.byTier[tier];
    const currentMax = thresholds[tier] ?? "inf";
    const rp = b?.rankPercentiles ?? { count: 0, p10: null, p50: null, p90: null };
    lines.push(
      `${tier.padEnd(10)} | ${String(rp.count).padStart(7)} | ${String(rp.p10 ?? "n/a").padStart(7)} | ` +
        `${String(rp.p50 ?? "n/a").padStart(7)} | ${String(rp.p90 ?? "n/a").padStart(7)} | ${String(currentMax).padStart(11)}`
    );
    if (tier !== "deepcut" && rp.count >= summary.minSamples && rp.p90 !== null) {
      const cur = thresholds[tier];
      if (rp.p90 < cur * 0.6 || rp.p90 > cur * 1.3) {
        thresholdSuggestions[tier] = { current: cur, p90: rp.p90, suggested: Math.round(rp.p90 / 500) * 500 || rp.p90 };
      }
    }
  }

  lines.push("\nBy tier_source:");
  for (const [src, b] of Object.entries(summary.byTierSource)) {
    const emp = b.rawAcceptanceRate !== null ? b.rawAcceptanceRate.toFixed(2) : "n/a";
    lines.push(`  - ${src}: total=${b.total}, L=${b.landed}, R=${b.rejected}, emp=${emp}, avgPts=${b.avgPoints ?? "n/a"}`);
  }

  if (summary.singleWordCollisions.length > 0) {
    lines.push(`\nPotential single-word proper-noun/title collisions (${summary.singleWordCollisions.length}):`);
    for (const c of summary.singleWordCollisions.slice(0, 10)) {
      lines.push(`  - "${c.answer}" (tier=${c.tier}, rank=${c.rank}, outcome=${c.outcome})`);
    }
  }

  // (c) Suggested dry-run adjustments
  lines.push("\n(c) Suggested Adjustments (DRY-RUN ONLY — apply manually if verified)");
  const priorKeys = Object.keys(priorSuggestions);
  const thrKeys = Object.keys(thresholdSuggestions);
  if (priorKeys.length === 0 && thrKeys.length === 0) {
    lines.push("  No threshold/prior changes suggested yet (need more samples per tier or values are already close).");
  } else {
    for (const k of priorKeys) {
      const s = priorSuggestions[k];
      lines.push(`  VALIDITY_PRIOR.${k}: ${s.current} -> ${s.suggested} (empirical ${s.empirical})`);
    }
    for (const k of thrKeys) {
      const s = thresholdSuggestions[k];
      lines.push(`  TIER_RANK_THRESHOLDS.${k}: ${s.current} -> ${s.suggested} (observed p90 ${s.p90})`);
    }
  }

  return lines.join("\n");
}
