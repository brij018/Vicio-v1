// Config: centralises runtime settings, tier point tables, and scoring thresholds.

export const TIER_POINTS = { plankton: 10, schooler: 30, rare: 60, deepcut: 85 };

// UNCALIBRATED: rank cutoffs for Norvig count_1w.txt until calibrated against live Krillion rounds.
export const TIER_RANK_THRESHOLDS = { plankton: 5000, schooler: 30000, rare: 100000 };

// UNCALIBRATED: prior validity multiplier by tier until calibrated against live Krillion acceptance rates.
export const VALIDITY_PRIOR = { plankton: 0.95, schooler: 0.85, rare: 0.70, deepcut: 0.50 };

// UNCALIBRATED: ranking multipliers applied when rareBias is enabled (direction === "rare").
export const RARITY_BIAS_MULTIPLIERS = {
  plankton: 0.45,
  schooler: 0.80,
  rare: 1.20,
  deepcut: 1.75,
};

// UNCALIBRATED: per-family ranking profiles biasing non-Krillion games toward valid max-point tiers.
export const FAMILY_RANK_PROFILES = {
  "rarity-trivia": {
    minConfidenceForBoost: 0.45,
    multipliers: { plankton: 0.45, schooler: 0.80, rare: 1.20, deepcut: 1.75 },
  },
  "mun-trivia": {
    minConfidenceForBoost: 0.45,
    multipliers: { plankton: 0.40, schooler: 0.78, rare: 1.25, deepcut: 1.85 },
  },
  "geo-trivia": {
    minConfidenceForBoost: 0.45,
    multipliers: { plankton: 0.45, schooler: 0.80, rare: 1.20, deepcut: 1.75 },
  },
};

export const DEFAULT_ANSWER_LIMIT = 12;
export const MAX_ANSWER_LIMIT = 20;

export const DEFAULT_GEMINI_MODEL = "gemini-3.1-flash-lite";
export const DEFAULT_GEMINI_FALLBACK_MODELS = "gemini-3.1-flash-lite,gemini-3.5-flash-lite";

export const ALIAS_GUARD = {
  maxDistanceShort: 1,
  maxDistanceLong: 2,
  shortLength: 5,
  penalty: 0.2,
};

export const config = {
  port: Number(process.env.PORT) || 8000,
};
