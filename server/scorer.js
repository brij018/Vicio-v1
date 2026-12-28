// Scorer: ranks answer candidates by P(accepted) x rarity tier points with alias guard.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { distance } from "fastest-levenshtein";
import {
  TIER_POINTS,
  TIER_RANK_THRESHOLDS,
  VALIDITY_PRIOR,
  RARITY_BIAS_MULTIPLIERS,
  FAMILY_RANK_PROFILES,
  ALIAS_GUARD,
} from "./config.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const TIERS_RARE = ["plankton", "schooler", "rare", "deepcut"];
const TIERS_COMMON = [...TIERS_RARE].reverse();

function getFreqCandidates(filePath) {
  if (filePath) return [filePath];
  return [
    process.env.FREQ_FILE,
    path.join(__dirname, "../data/count_1w.txt"),
    path.join(__dirname, "data/count_1w.txt"),
    path.join(process.cwd(), "data/count_1w.txt"),
  ].filter(Boolean);
}

/**
 * Load a tab-separated "word\tcount" file (sorted descending) into a Map<word, rank>.
 * Checks candidate paths in order and returns an empty Map if missing.
 * @param {string} [filePath]
 * @returns {Map<string, number>}
 */
export function loadFrequencies(filePath) {
  const map = new Map();
  const resolvedPath = getFreqCandidates(filePath).find((p) => fs.existsSync(p));

  if (!resolvedPath) {
    console.warn("[Vicio] count_1w.txt not found — continuing with empty frequency map");
    return map;
  }

  let raw;
  try {
    raw = fs.readFileSync(resolvedPath, "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") {
      console.warn("[Vicio] count_1w.txt not found — continuing with empty frequency map");
      return map;
    }
    throw err;
  }

  let rank = 0;

  for (const line of raw.split(/\r?\n/)) {
    if (!line) continue;
    const tab = line.indexOf("\t");
    if (tab === -1) continue;
    const word = line.slice(0, tab).trim().toLowerCase();
    if (!word) continue;
    rank += 1;
    if (!map.has(word)) map.set(word, rank);
  }
  return map;
}

const frequencies = loadFrequencies();

/**
 * Look up the 1-based frequency rank for a single word, or null if absent/multi-word.
 * @param {string} text
 * @returns {number | null}
 */
export function rankOf(text) {
  const normalized = String(text ?? "").trim().toLowerCase();
  if (!normalized || /\s/.test(normalized)) return null;
  return frequencies.get(normalized) ?? null;
}

/**
 * Map a candidate to its scoring tier ("plankton" | "schooler" | "rare" | "deepcut")
 * and whether it was absent from the frequency table.
 * @param {string} text
 * @param {"rare" | "common"} [direction="rare"]
 * @returns {{ tier: string, unknown: boolean }}
 */
export function tierFor(text, direction = "rare") {
  const rank = rankOf(text);
  const unknown = rank === null;

  let idx = 3; // deepcut slot by default (rarer than threshold or unknown)
  if (!unknown) {
    if (rank <= TIER_RANK_THRESHOLDS.plankton) idx = 0;
    else if (rank <= TIER_RANK_THRESHOLDS.schooler) idx = 1;
    else if (rank <= TIER_RANK_THRESHOLDS.rare) idx = 2;
  }

  const order = direction === "common" ? TIERS_COMMON : TIERS_RARE;
  return { tier: order[idx], unknown };
}

function tierFromFamiliarity(familiarity, direction = "rare") {
  let idx = 3; // 1..3 -> deepcut
  if (familiarity >= 8) idx = 0; // 8..10 -> plankton
  else if (familiarity >= 6) idx = 1; // 6..7 -> schooler
  else if (familiarity >= 4) idx = 2; // 4..5 -> rare

  const order = direction === "common" ? TIERS_COMMON : TIERS_RARE;
  return order[idx];
}

/**
 * Penalize near-typos/inflections of common answers while allowing exact matches.
 * @param {string} candidate
 * @param {Array<{ name: string, aliases?: string[] }>} [commonAnswers=[]]
 * @returns {number}
 */
export function aliasGuardFactor(candidate, commonAnswers = []) {
  const cand = String(candidate ?? "").trim().toLowerCase();
  if (!cand || !commonAnswers?.length) return 1;

  const targets = [];
  for (const entry of commonAnswers) {
    if (!entry) continue;
    if (entry.name) targets.push(String(entry.name).trim().toLowerCase());
    if (Array.isArray(entry.aliases)) {
      for (const alias of entry.aliases) {
        if (alias) targets.push(String(alias).trim().toLowerCase());
      }
    }
  }

  // Exact match to any canonical name or alias is allowed without penalty.
  for (const target of targets) {
    if (cand === target) return 1;
  }

  // Near-miss within edit distance threshold is penalized as a likely duplicate/variant.
  for (const target of targets) {
    if (!target) continue;
    const maxDist =
      target.length <= ALIAS_GUARD.shortLength
        ? ALIAS_GUARD.maxDistanceShort
        : ALIAS_GUARD.maxDistanceLong;
    if (distance(cand, target) <= maxDist) return ALIAS_GUARD.penalty;
  }

  return 1;
}

function normalizeForDiversity(text) {
  return String(text ?? "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s]/g, "")
    .replace(/\s+/g, " ")
    .replace(/\b(the|a|an)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function isNearSynonym(a, b) {
  const na = normalizeForDiversity(a);
  const nb = normalizeForDiversity(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  // Treat simple singular/plural variants ("tortoise" / "tortoises") as duplicates.
  if (na + "s" === nb || nb + "s" === na || na + "es" === nb || nb + "es" === na) {
    return true;
  }
  // Ignore items that differ only by trailing numeric IDs (e.g. "Rare Species 1" vs "Rare Species 2").
  if (/\d/.test(na) && /\d/.test(nb) && na.replace(/\d+/g, "").trim() === nb.replace(/\d+/g, "").trim()) {
    return false;
  }
  return distance(na, nb) <= 2 && Math.min(na.length, nb.length) >= 4;
}

/**
 * Compute the expected score for a candidate answer.
 * @param {string} candidate
 * @param {{ pAccepted: number, direction?: "rare" | "common", family?: string, commonAnswers?: Array<{ name: string, aliases?: string[] }>, familiarity?: number, rareBias?: boolean }} opts
 */
export function expectedScore(
  candidate,
  { pAccepted, direction = "rare", family = "rarity-trivia", commonAnswers = [], familiarity, rareBias = false } = {}
) {
  const { tier: freqTier, unknown } = tierFor(candidate, direction);
  const useFamiliarity =
    unknown &&
    familiarity !== undefined &&
    familiarity !== null &&
    Number.isFinite(Number(familiarity));

  const tier = useFamiliarity
    ? tierFromFamiliarity(Number(familiarity), direction)
    : freqTier;
  const tierSource = useFamiliarity ? "familiarity" : "frequency";
  const points = TIER_POINTS[tier];
  const guardFactor = aliasGuardFactor(candidate, commonAnswers);
  // Skip the 0.5 unknown-word penalty when familiarity provides an explicit rarity estimate.
  const baseP = unknown && !useFamiliarity ? pAccepted * 0.5 : pAccepted;
  // Reverse the validity prior in "common" direction so common crowd staples stay high-confidence
  // (the top-scoring slot in common mode is "deepcut" = 85 pts).
  const prior =
    direction === "common"
      ? ({
          deepcut: VALIDITY_PRIOR.plankton,
          rare: VALIDITY_PRIOR.schooler,
          schooler: VALIDITY_PRIOR.rare,
          plankton: VALIDITY_PRIOR.deepcut,
        }[tier] ?? 1)
      : (VALIDITY_PRIOR[tier] ?? 1);
  const pEffective = baseP * prior;
  const expected = pEffective * points * guardFactor;

  const profile = FAMILY_RANK_PROFILES[family];
  const minConf = profile?.minConfidenceForBoost ?? 0.45;
  const multipliers = profile?.multipliers ?? RARITY_BIAS_MULTIPLIERS;

  // Apply ultra-rare ranking bias only to sufficiently confident answers so hallucinations don't win.
  const rarityWeight =
    rareBias && direction === "rare" && pAccepted >= minConf
      ? (multipliers[tier] ?? 1)
      : 1;
  const rankScore = expected * rarityWeight;

  return {
    candidate,
    tier,
    points,
    pAccepted,
    pEffective,
    guardFactor,
    unknown,
    tierSource,
    expected,
    rarityWeight,
    rankScore,
  };
}

/**
 * Score and sort candidate objects descending by rankScore (or expected when rareBias is off).
 * Applies a deterministic diversity guard so #1-#3 aren't near-identical synonyms/plurals.
 * @param {Array<{ answer: string, pAccepted: number, familiarity?: number }>} list
 * @param {{ direction?: "rare" | "common", family?: string, commonAnswers?: Array<{ name: string, aliases?: string[] }>, rareBias?: boolean, diversify?: boolean }} [opts]
 */
export function rankCandidates(list, opts = {}) {
  const scored = list
    .map((item) =>
      expectedScore(item.answer, {
        ...opts,
        pAccepted: item.pAccepted,
        familiarity: item.familiarity,
      })
    )
    .sort((a, b) => b.rankScore - a.rankScore || b.expected - a.expected);

  if (opts.diversify === false || scored.length <= 3) return scored;

  const top = [];
  const deferred = [];
  for (const item of scored) {
    if (top.length < 3 && top.some((picked) => isNearSynonym(picked.candidate, item.candidate))) {
      deferred.push(item);
      continue;
    }
    if (top.length < 3) {
      top.push(item);
    } else {
      deferred.push(item);
    }
  }
  return [...top, ...deferred];
}
