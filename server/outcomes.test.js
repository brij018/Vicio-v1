// Unit tests for outcomes.js: normalization, validation, aggregation, and calibration report.

import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeAnswer,
  validateOutcomeInput,
  percentile,
  aggregateOutcomes,
  formatCalibrationReport,
} from "./outcomes.js";

test("normalizeAnswer strips quotes, collapses whitespace, and lowercases", () => {
  assert.equal(normalizeAnswer("  \u201CKomodo   Dragon\u201D "), "komodo dragon");
  assert.equal(normalizeAnswer('"Tuatara"'), "tuatara");
  assert.equal(normalizeAnswer("'Blue-tongued  skink'"), "blue-tongued skink");
});

test("validateOutcomeInput enforces required fields and allowed outcomes", () => {
  assert.equal(validateOutcomeInput(null).ok, false);
  assert.equal(validateOutcomeInput({ game: "krillion" }).ok, false);
  assert.equal(
    validateOutcomeInput({
      game: "krillion",
      prompt: "Name a reptile",
      answer: "Gecko",
      outcome: "invalid_status",
    }).ok,
    false
  );

  const okTimedOut = validateOutcomeInput({
    game: "krillion",
    prompt: { text: "Name a reptile" },
    answer: "",
    outcome: "timed_out",
    source: "auto",
  });
  assert.equal(okTimedOut.ok, true);
  assert.equal(okTimedOut.value.answer, "—");
  assert.equal(okTimedOut.value.source, "auto");

  // Regression: null / "" optional numeric fields must remain null (not coerce to 0).
  const withNulls = validateOutcomeInput({
    game: "krillion",
    prompt: "Name a reptile",
    answer: "Gecko",
    outcome: "landed",
    rankNum: null,
    pAccepted: null,
    pEffective: "",
    points: null,
    ts: null,
  });
  assert.equal(withNulls.ok, true);
  assert.equal(withNulls.value.rankNum, null);
  assert.equal(withNulls.value.pAccepted, null);
  assert.equal(withNulls.value.pEffective, null);
  assert.equal(withNulls.value.points, null);
  assert.ok(withNulls.value.ts > 1_000_000_000_000);
});

test("aggregateOutcomes computes acceptance rate, avg points, and rank percentiles", () => {
  const rows = [
    { answer: "Tuatara", tier: "deepcut", tier_source: "frequency", rank_num: 150000, points: 85, outcome: "landed" },
    { answer: "Woma Python", tier: "deepcut", tier_source: "familiarity", rank_num: null, points: 0, outcome: "rejected" },
    { answer: "Gecko", tier: "schooler", tier_source: "frequency", rank_num: 12000, points: 30, outcome: "landed" },
    { answer: "Shrek", tier: "schooler", tier_source: "frequency", rank_num: 18000, points: 0, outcome: "rejected" },
    { answer: "—", tier: null, tier_source: null, rank_num: null, points: 0, outcome: "timed_out" },
  ];

  const summary = aggregateOutcomes(rows, { minSamples: 2 });
  assert.equal(summary.totalOutcomes, 5);
  assert.equal(summary.counts.landed, 2);
  assert.equal(summary.counts.rejected, 2);
  assert.equal(summary.counts.timed_out, 1);

  assert.equal(summary.byTier.deepcut.decisionCount, 2);
  assert.equal(summary.byTier.deepcut.acceptanceRate, 0.5);
  assert.equal(summary.byTier.deepcut.avgPoints, 85);

  assert.equal(summary.byTier.schooler.acceptanceRate, 0.5);
  assert.equal(summary.byTier.schooler.rankPercentiles.p50, 15000);
  assert.equal(summary.byTierSource.frequency.decisionCount, 3);
  assert.equal(summary.byTierSource.familiarity.decisionCount, 1);
  assert.equal(summary.byTierSource.familiarity.acceptanceRate, null); // gated by minSamples=2
  assert.ok(summary.singleWordCollisions.some((c) => c.answer === "Shrek"));

  assert.equal(percentile([10, 20, 30, 40, 50], 0.5), 30);
  assert.equal(percentile([], 0.5), null);
});

test("formatCalibrationReport handles empty DB cleanly", () => {
  const out = formatCalibrationReport([], { minSamples: 10 });
  assert.match(out, /DRY-RUN/);
  assert.match(out, /No outcomes recorded yet/);
});

test("formatCalibrationReport suggests dry-run adjustments when above minSamples", () => {
  const rows = [];
  for (let i = 0; i < 10; i++) {
    rows.push({
      answer: `word${i}`,
      tier: "rare",
      tier_source: "frequency",
      rank_num: 40000 + i * 500,
      points: i < 9 ? 60 : 0,
      outcome: i < 9 ? "landed" : "rejected",
    });
  }
  const report = formatCalibrationReport(rows, { minSamples: 10 });
  assert.match(report, /VALIDITY_PRIOR\.rare:/);
  assert.match(report, /TIER_RANK_THRESHOLDS\.rare:/);
});
