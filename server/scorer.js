// Scorer: ranks answer candidates by P(accepted) x rarity tier points with alias guard.

import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { distance } from "fastest-levenshtein";
import {
  TIER_POINTS,
  TIER_RANK_THRESHOLDS,
  VALIDITY_PRIOR,
  RARITY_BIAS_MULTIPLIERS,
  ALIAS_GUARD,
} from "./config.js";

const DEFAULT_FREQ_PATH = fileURLToPath(
  new URL("../data/count_1w.txt", import.meta.url)
);

const TIERS_RARE = ["plankton", "schooler", "rare", "deepcut"];
const TIERS_COMMON = [...TIERS_RARE].reverse();

/**
 * Load a tab-separated "word\tcount" file (sorted descending) into a Map<word, rank>.
 * @param {string} filePath
 * @returns {Map<string, number>}
 */
export function loadFrequencies(filePath) {
  const map = new Map();
  const raw = fs.readFileSync(filePath, "utf8");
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

const frequencies = loadFrequencies(DEFAULT_FREQ_PATH);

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

/**
 * Compute the expected score for a candidate answer.
 * @param {string} candidate
 * @param {{ pAccepted: number, direction?: "rare" | "common", commonAnswers?: Array<{ name: string, aliases?: string[] }>, familiarity?: number, rareBias?: boolean }} opts
 */
export function expectedScore(
  candidate,
  { pAccepted, direction = "rare", commonAnswers = [], familiarity, rareBias = false } = {}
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
  const prior = VALIDITY_PRIOR[tier] ?? 1;
  const pEffective = baseP * prior;
  const expected = pEffective * points * guardFactor;

  // Apply ultra-rare ranking bias only to sufficiently confident answers so hallucinations don't win.
  const rarityWeight =
    rareBias && direction === "rare" && pAccepted >= 0.5
      ? (RARITY_BIAS_MULTIPLIERS[tier] ?? 1)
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
 * Score and sort a list of candidate objects descending by rankScore (or expected when rareBias is off).
 * @param {Array<{ answer: string, pAccepted: number, familiarity?: number }>} list
 * @param {{ direction?: "rare" | "common", commonAnswers?: Array<{ name: string, aliases?: string[] }>, rareBias?: boolean }} [opts]
 */
export function rankCandidates(list, opts = {}) {
  return list
    .map((item) =>
      expectedScore(item.answer, {
        ...opts,
        pAccepted: item.pAccepted,
        familiarity: item.familiarity,
      })
    )
    .sort((a, b) => b.rankScore - a.rankScore || b.expected - a.expected);
}
