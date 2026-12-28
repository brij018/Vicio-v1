// Unit test for Wordle readPrompt() parsing and constraint filtering.

import test from "node:test";
import assert from "node:assert/strict";
import { solveWordle } from "./wordle.js";

test('solveWordle parses "Wordle — 1/6 guesses: CRANE(BYBBB)" and filters C,A,N,E with R not in slot 2', () => {
  const res = solveWordle("Wordle — 1/6 guesses: CRANE(BYBBB)", { limit: 12 });
  assert.equal(res.solved, false);
  assert.ok(res.remainingCount > 0);

  const suggestions = [res.best, ...res.backups].map((item) => item.answer);
  assert.ok(suggestions.length >= 1);

  for (const w of suggestions) {
    assert.equal(w.length, 5);
    assert.ok(!w.includes("C"), `${w} must exclude C`);
    assert.ok(!w.includes("A"), `${w} must exclude A`);
    assert.ok(!w.includes("N"), `${w} must exclude N`);
    assert.ok(!w.includes("E"), `${w} must exclude E`);
    assert.ok(w.includes("R"), `${w} must include R`);
    assert.notEqual(w[1], "R", `${w} must not have R in slot 2`);
  }
});
