// Unit tests for scorer.js using Node's built-in test runner.

import test from "node:test";
import assert from "node:assert/strict";
import {
  rankOf,
  tierFor,
  aliasGuardFactor,
  expectedScore,
  rankCandidates,
} from "./scorer.js";
import { ALIAS_GUARD, VALIDITY_PRIOR } from "./config.js";

test('"water" is plankton in rare direction', () => {
  const res = tierFor("water");
  assert.equal(res.tier, "plankton");
  assert.equal(res.unknown, false);
});

test("obscure word in frequency list is rare or deepcut", () => {
  // "ombre" is rank 60,000 -> rare; "laidley" is rank 120,000 -> deepcut
  const rareRes = tierFor("ombre");
  assert.equal(rareRes.tier, "rare");
  assert.equal(rareRes.unknown, false);

  const deepRes = tierFor("laidley");
  assert.equal(deepRes.tier, "deepcut");
  assert.equal(deepRes.unknown, false);
});

test("absent word is deepcut with unknown:true", () => {
  const res = tierFor("zzxxyyqq123");
  assert.equal(res.tier, "deepcut");
  assert.equal(res.unknown, true);
  assert.equal(rankOf("zzxxyyqq123"), null);
  assert.equal(rankOf("two words"), null);
});

test('"common" direction reverses "water"', () => {
  const res = tierFor("water", "common");
  assert.equal(res.tier, "deepcut");
  assert.equal(res.unknown, false);

  const absentCommon = tierFor("zzxxyyqq123", "common");
  assert.equal(absentCommon.tier, "plankton");
  assert.equal(absentCommon.unknown, true);
});

test("one edit from an alias is penalized", () => {
  const common = [{ name: "alligator", aliases: ["gator"] }];
  assert.equal(aliasGuardFactor("gators", common), ALIAS_GUARD.penalty);
  assert.equal(aliasGuardFactor("aligator", common), ALIAS_GUARD.penalty);
});

test("exact match to a common answer or alias is not penalized", () => {
  const common = [{ name: "alligator", aliases: ["gator"] }];
  assert.equal(aliasGuardFactor("alligator", common), 1);
  assert.equal(aliasGuardFactor("gator", common), 1);
});

test("rankCandidates prefers a likely Rare answer over an unlikely Deep Cut", () => {
  const ranked = rankCandidates([
    { answer: "laidley", pAccepted: 0.2 }, // deepcut (0.2 * 0.50 * 85 = 8.5)
    { answer: "ombre", pAccepted: 0.9 },   // rare    (0.9 * 0.70 * 60 = 37.8)
  ]);
  assert.equal(ranked[0].candidate, "ombre");
  assert.equal(ranked[1].candidate, "laidley");

  // Also check unknown penalty (pAccepted * 0.5 * VALIDITY_PRIOR) when familiarity is absent
  const unknownScored = expectedScore("zzxxyyqq123", { pAccepted: 0.8 });
  assert.equal(unknownScored.unknown, true);
  assert.equal(unknownScored.tierSource, "frequency");
  assert.equal(unknownScored.pAccepted, 0.8);
  assert.equal(unknownScored.pEffective, 0.8 * 0.5 * VALIDITY_PRIOR.deepcut);
  assert.equal(unknownScored.expected, unknownScored.pEffective * 85);
});

test("expectedScore derives tier from familiarity for multi-word/absent candidates without 0.5 penalty", () => {
  const p = expectedScore("Komodo dragon", { pAccepted: 0.9, familiarity: 9 });
  assert.equal(p.tier, "plankton");
  assert.equal(p.tierSource, "familiarity");
  assert.equal(p.pAccepted, 0.9);
  assert.equal(p.pEffective, 0.9 * VALIDITY_PRIOR.plankton);
  assert.equal(p.expected, p.pEffective * 10);

  const s = expectedScore("Blue-tongued skink", { pAccepted: 0.9, familiarity: 6 });
  assert.equal(s.tier, "schooler");
  assert.equal(s.tierSource, "familiarity");
  assert.equal(s.pEffective, 0.9 * VALIDITY_PRIOR.schooler);

  const r = expectedScore("Gila monster", { pAccepted: 0.85, familiarity: 5 });
  assert.equal(r.tier, "rare");
  assert.equal(r.tierSource, "familiarity");
  assert.equal(r.pEffective, 0.85 * VALIDITY_PRIOR.rare);

  const d = expectedScore("Tuatara lizard", { pAccepted: 0.8, familiarity: 2 });
  assert.equal(d.tier, "deepcut");
  assert.equal(d.tierSource, "familiarity");
  assert.equal(d.pAccepted, 0.8);
  assert.equal(d.pEffective, 0.8 * VALIDITY_PRIOR.deepcut);
  assert.equal(d.expected, d.pEffective * 85);
});

test("expectedScore uses frequency list over familiarity when candidate is in frequency list", () => {
  const res = expectedScore("water", { pAccepted: 0.9, familiarity: 1 });
  assert.equal(res.tier, "plankton");
  assert.equal(res.tierSource, "frequency");
  assert.equal(res.unknown, false);
});

test("rankCandidates passes familiarity through for multi-word answers", () => {
  const ranked = rankCandidates([
    { answer: "Komodo dragon", pAccepted: 1.0, familiarity: 9 }, // 1.0 * 0.95 * 10 = 9.5
    { answer: "Gila monster", pAccepted: 0.9, familiarity: 4 },  // 0.9 * 0.70 * 60 = 37.8
    { answer: "Thorny devil", pAccepted: 0.8, familiarity: 2 },  // 0.8 * 0.50 * 85 = 34.0
  ]);
  assert.equal(ranked[0].candidate, "Gila monster");
  assert.equal(ranked[0].tierSource, "familiarity");
  assert.equal(ranked[1].candidate, "Thorny devil");
  assert.equal(ranked[2].candidate, "Komodo dragon");
});

test("VALIDITY_PRIOR scales pEffective and preserves raw pAccepted across all tiers", () => {
  const plankton = expectedScore("water", { pAccepted: 1.0 });
  assert.equal(plankton.pAccepted, 1.0);
  assert.equal(plankton.pEffective, VALIDITY_PRIOR.plankton);
  assert.equal(plankton.expected, VALIDITY_PRIOR.plankton * 10);

  const rare = expectedScore("ombre", { pAccepted: 0.8 });
  assert.equal(rare.pAccepted, 0.8);
  assert.ok(Math.abs(rare.pEffective - 0.8 * VALIDITY_PRIOR.rare) < 1e-12);
  assert.ok(Math.abs(rare.expected - rare.pEffective * 60) < 1e-12);

  const guarded = expectedScore("gators", {
    pAccepted: 0.8,
    familiarity: 6, // schooler
    commonAnswers: [{ name: "alligator", aliases: ["gator"] }],
  });
  assert.equal(guarded.pAccepted, 0.8);
  assert.ok(Math.abs(guarded.pEffective - 0.8 * VALIDITY_PRIOR.schooler) < 1e-12);
  assert.ok(
    Math.abs(guarded.expected - guarded.pEffective * 30 * ALIAS_GUARD.penalty) < 1e-12
  );
});

test("rareBias elevates valid deepcut picks while blocking low-confidence hallucinations and guarded aliases", () => {
  const ranked = rankCandidates(
    [
      { answer: "Komodo dragon", pAccepted: 1.0, familiarity: 9 }, // plankton
      { answer: "Gila monster", pAccepted: 0.9, familiarity: 4 },  // rare
      { answer: "Thorny devil", pAccepted: 0.8, familiarity: 2 },  // deepcut, valid
      { answer: "Madeup dragonz", pAccepted: 0.3, familiarity: 1 }, // deepcut, low confidence (no boost)
      { answer: "gators", pAccepted: 0.9, familiarity: 2 },         // guarded near-alias
    ],
    {
      rareBias: true,
      commonAnswers: [{ name: "alligator", aliases: ["gator"] }],
    }
  );

  // Valid deepcut wins #1 with rareBias; honest EV remains uninflated.
  assert.equal(ranked[0].candidate, "Thorny devil");
  assert.equal(ranked[0].tier, "deepcut");
  assert.ok(ranked[0].rarityWeight > 1);
  assert.ok(ranked[0].rankScore > ranked[1].rankScore);
  assert.ok(Math.abs(ranked[0].expected - 0.8 * VALIDITY_PRIOR.deepcut * 85) < 1e-12);

  // Low-confidence deepcut gets NO boost (rarityWeight === 1).
  const sketchy = ranked.find((r) => r.candidate === "Madeup dragonz");
  assert.equal(sketchy.rarityWeight, 1);

  // Alias-guarded near-duplicate stays penalized below valid rare/deepcut picks.
  const guarded = ranked.find((r) => r.candidate === "gators");
  assert.equal(guarded.guardFactor, ALIAS_GUARD.penalty);
  assert.ok(ranked.indexOf(guarded) > 1);
});

test("rankCandidates handles expanded 12+ candidate sets cleanly", () => {
  const input = Array.from({ length: 18 }, (_, i) => ({
    answer: `Rare Species ${i + 1}`,
    pAccepted: 0.85,
    familiarity: i < 10 ? 2 : i < 14 ? 5 : 7,
  }));
  const ranked = rankCandidates(input, { rareBias: true });
  assert.equal(ranked.length, 18);
  assert.equal(ranked[0].tier, "deepcut");
  assert.equal(ranked[9].tier, "deepcut");
  assert.equal(ranked[10].tier, "rare");
  assert.equal(ranked[17].tier, "schooler");
});

test("rankCandidates diversity guard keeps near-duplicate plurals out of top 3", () => {
  const ranked = rankCandidates(
    [
      { answer: "Gharial", pAccepted: 0.9, familiarity: 2 },
      { answer: "Gharials", pAccepted: 0.89, familiarity: 2 },
      { answer: "Tuatara", pAccepted: 0.86, familiarity: 2 },
      { answer: "Basilisk", pAccepted: 0.84, familiarity: 3 },
    ],
    { rareBias: true, family: "rarity-trivia" }
  );

  const top3 = ranked.slice(0, 3).map((r) => r.candidate);
  assert.ok(top3.includes("Gharial"));
  assert.ok(top3.includes("Tuatara"));
  assert.ok(top3.includes("Basilisk"));
  assert.equal(ranked[3].candidate, "Gharials");
});

test("direction 'common' disables rareBias boost and ranks obvious crowd answers #1 with high prior", () => {
  const ranked = rankCandidates(
    [
      { answer: "Tuatara", pAccepted: 0.9, familiarity: 1 },
      { answer: "Water", pAccepted: 0.95, familiarity: 10 },
      { answer: "Keys", pAccepted: 0.92, familiarity: 10 },
    ],
    { direction: "common", rareBias: true, family: "common-survey" }
  );

  // Even when rareBias:true is passed, direction:"common" disables it.
  assert.equal(ranked[0].candidate, "Water");
  assert.equal(ranked[0].rarityWeight, 1);
  assert.equal(ranked[0].tier, "deepcut"); // top slot in common mode = 85 pts
  assert.ok(Math.abs(ranked[0].pEffective - 0.95 * VALIDITY_PRIOR.plankton) < 1e-12); // high 0.95 prior
  assert.equal(ranked[2].candidate, "Tuatara");
  assert.equal(ranked[2].tier, "plankton"); // bottom slot in common mode = 10 pts
});
