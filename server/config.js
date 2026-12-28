// Config: centralises runtime settings, tier point tables, and scoring thresholds.

export const TIER_POINTS = { plankton: 10, schooler: 30, rare: 60, deepcut: 85 };

// UNCALIBRATED: rank cutoffs for Norvig count_1w.txt until calibrated against live Krillion rounds.
export const TIER_RANK_THRESHOLDS = { plankton: 5000, schooler: 30000, rare: 100000 };

// UNCALIBRATED: prior validity multiplier by tier until calibrated against live Krillion acceptance rates.
export const VALIDITY_PRIOR = { plankton: 0.95, schooler: 0.85, rare: 0.70, deepcut: 0.50 };

export const ALIAS_GUARD = {
  maxDistanceShort: 1,
  maxDistanceLong: 2,
  shortLength: 5,
  penalty: 0.2,
};

export const config = {
  port: Number(process.env.PORT) || 8000,
  anthropicApiKey: process.env.ANTHROPIC_API_KEY || "",
};
