// Deterministic 5-letter Wordle constraint solver using Norvig count_1w.txt (zero LLM calls).

import fs from "node:fs";
import { fileURLToPath } from "node:url";

const FREQ_PATH = fileURLToPath(new URL("../data/count_1w.txt", import.meta.url));
const MAX_POOL_SIZE = 6000;
const ENTROPY_POOL_THRESHOLD = 250;

const OPENERS = [
  "SALET",
  "CRANE",
  "SLATE",
  "TRACE",
  "RAISE",
  "ROATE",
  "CARTE",
  "SOARE",
  "STARE",
  "AROSE",
  "CRATE",
  "STEAL",
];

function loadWordlePool(filePath, maxSize = MAX_POOL_SIZE) {
  const words = [];
  const ranks = new Map();
  const raw = fs.readFileSync(filePath, "utf8");

  for (const line of raw.split(/\r?\n/)) {
    if (!line) continue;
    const tab = line.indexOf("\t");
    if (tab === -1) continue;
    const w = line.slice(0, tab).trim().toLowerCase();
    if (!/^[a-z]{5}$/.test(w) || ranks.has(w)) continue;
    ranks.set(w, words.length);
    words.push(w);
    if (words.length >= maxSize) break;
  }

  return { words, ranks };
}

const { words: WORD_POOL, ranks: WORD_RANKS } = loadWordlePool(FREQ_PATH);

/**
 * Evaluate exact Wordle 5-tile pattern ("G"=correct, "Y"=present, "B"=absent)
 * using standard two-pass duplicate-letter accounting.
 * @param {string} guess
 * @param {string} target
 * @returns {string}
 */
export function computePattern(guess, target) {
  const g = guess.toLowerCase();
  const t = target.toLowerCase();
  const out = ["B", "B", "B", "B", "B"];
  const remaining = Object.create(null);

  // Pass 1: mark greens and count unmatched target letters.
  for (let i = 0; i < 5; i++) {
    if (g[i] === t[i]) {
      out[i] = "G";
    } else {
      const ch = t[i];
      remaining[ch] = (remaining[ch] || 0) + 1;
    }
  }

  // Pass 2: mark yellows strictly up to remaining count of each letter.
  for (let i = 0; i < 5; i++) {
    if (out[i] === "G") continue;
    const ch = g[i];
    if (remaining[ch] > 0) {
      out[i] = "Y";
      remaining[ch] -= 1;
    }
  }

  return out.join("");
}

/**
 * Return true if candidate word satisfies every (guess, pattern) constraint exactly.
 * @param {string} word
 * @param {Array<{ guess: string, pattern: string }>} constraints
 * @returns {boolean}
 */
export function matchesConstraints(word, constraints) {
  for (const c of constraints) {
    if (computePattern(c.guess, word) !== c.pattern) return false;
  }
  return true;
}

/**
 * Parse Wordle row constraints from a structured array, "GUESS(GYBBB)", or "rows: GUESS=GYBBB,...".
 * @param {string | Array<{ guess: string, pattern: string }>} input
 * @returns {Array<{ guess: string, pattern: string }>}
 */
export function parseWordleConstraints(input) {
  if (Array.isArray(input)) {
    return input
      .map((item) => ({
        guess: String(item?.guess || "").trim().toUpperCase(),
        pattern: String(item?.pattern || "").trim().toUpperCase(),
      }))
      .filter((c) => /^[A-Z]{5}$/.test(c.guess) && /^[GYB]{5}$/.test(c.pattern));
  }

  const text = String(input || "");
  const out = [];
  const seen = new Set();

  // Format 1: "rows: CRANE=BYBBB, SLATE=GGYBB"
  const eqRe = /\b([A-Za-z]{5})\s*=\s*([GYBgyb]{5})\b/g;
  let m;
  while ((m = eqRe.exec(text)) !== null) {
    const guess = m[1].toUpperCase();
    const pattern = m[2].toUpperCase();
    const k = `${guess}=${pattern}`;
    if (!seen.has(k)) {
      seen.add(k);
      out.push({ guess, pattern });
    }
  }

  // Format 2: "CRANE(BYBBB)"
  const parenRe = /\b([A-Za-z]{5})\s*\(\s*([GYBgyb]{5})\s*\)/g;
  while ((m = parenRe.exec(text)) !== null) {
    const guess = m[1].toUpperCase();
    const pattern = m[2].toUpperCase();
    const k = `${guess}=${pattern}`;
    if (!seen.has(k)) {
      seen.add(k);
      out.push({ guess, pattern });
    }
  }

  return out;
}

/**
 * Parse optional standalone clues ("green:3=A,4=T | yellow:1=S | absent:C,N,E")
 * used when explicit row patterns are absent.
 */
export function parseExplicitClues(input) {
  const text = String(input || "");
  const greens = [];
  const yellows = [];
  const absents = [];

  const greenBlock = text.match(/\bgreen\s*:\s*([^|]+)/i);
  if (greenBlock) {
    const re = /([1-5])\s*=\s*([A-Za-z])/g;
    let m;
    while ((m = re.exec(greenBlock[1])) !== null) {
      greens.push({ index: Number(m[1]) - 1, ch: m[2].toLowerCase() });
    }
  }

  const yellowBlock = text.match(/\byellow\s*:\s*([^|]+)/i);
  if (yellowBlock) {
    const re = /([1-5])\s*=\s*([A-Za-z])/g;
    let m;
    while ((m = re.exec(yellowBlock[1])) !== null) {
      yellows.push({ index: Number(m[1]) - 1, ch: m[2].toLowerCase() });
    }
  }

  const absentBlock = text.match(/\babsent\s*:\s*([^|]+)/i);
  if (absentBlock) {
    const re = /\b([A-Za-z])\b/g;
    let m;
    while ((m = re.exec(absentBlock[1])) !== null) {
      absents.push(m[1].toLowerCase());
    }
  }

  return { greens, yellows, absents };
}

function matchesExplicitClues(word, clues) {
  for (const g of clues.greens) {
    if (word[g.index] !== g.ch) return false;
  }
  for (const y of clues.yellows) {
    if (!word.includes(y.ch) || word[y.index] === y.ch) return false;
  }
  const required = new Set([
    ...clues.greens.map((g) => g.ch),
    ...clues.yellows.map((y) => y.ch),
  ]);
  for (const ch of clues.absents) {
    if (!required.has(ch) && word.includes(ch)) return false;
  }
  return true;
}

function scoreByLetterFrequency(candidates) {
  const posFreq = Array.from({ length: 5 }, () => Object.create(null));
  const totalFreq = Object.create(null);

  for (const w of candidates) {
    const seen = new Set();
    for (let i = 0; i < 5; i++) {
      const ch = w[i];
      posFreq[i][ch] = (posFreq[i][ch] || 0) + 1;
      if (!seen.has(ch)) {
        seen.add(ch);
        totalFreq[ch] = (totalFreq[ch] || 0) + 1;
      }
    }
  }

  const n = candidates.length || 1;
  return candidates.map((w) => {
    const seen = new Set();
    let score = 0;
    for (let i = 0; i < 5; i++) {
      const ch = w[i];
      score += posFreq[i][ch] / n;
      if (!seen.has(ch)) {
        seen.add(ch);
        score += (totalFreq[ch] / n) * 1.4;
      }
    }
    const rank = WORD_RANKS.get(w) ?? MAX_POOL_SIZE;
    const freqPrior = Math.max(0, 1 - rank / MAX_POOL_SIZE) * 0.35;
    return { word: w, score: score + freqPrior };
  });
}

function scoreByEntropy(candidates) {
  const n = candidates.length;
  return candidates.map((guess) => {
    const buckets = new Map();
    for (const target of candidates) {
      const pat = computePattern(guess, target);
      buckets.set(pat, (buckets.get(pat) || 0) + 1);
    }
    let entropy = 0;
    for (const count of buckets.values()) {
      const p = count / n;
      entropy -= p * Math.log2(p);
    }
    const rank = WORD_RANKS.get(guess) ?? MAX_POOL_SIZE;
    const freqPrior = Math.max(0, 1 - rank / MAX_POOL_SIZE) * 0.08;
    return { word: guess, score: entropy + freqPrior };
  });
}

function toVicioItem(word, idx, totalPool, scoreVal, maxScore) {
  const isBest = idx === 0;
  const prob = totalPool <= 1 ? 1 : Number((1 / totalPool).toFixed(4));
  const scaledExpected =
    totalPool === 1
      ? 100
      : Number(Math.max(1, (scoreVal / (maxScore || 1)) * 99).toFixed(1));

  return {
    answer: word.toUpperCase(),
    tier: isBest ? "best" : "candidate",
    points: Math.round(scaledExpected),
    pAccepted: 1,
    pEffective: prob > 0 ? Math.min(1, Math.max(0.05, prob)) : 0.05,
    expected: scaledExpected,
    tierSource: "solver",
  };
}

/**
 * Solve remaining Wordle candidates and return top-N ranked suggestions in Vicio format.
 * @param {string | Array<{ guess: string, pattern: string }>} input
 * @param {{ limit?: number, pool?: string[] }} [opts]
 */
export function solveWordle(input, { limit = 12, pool = WORD_POOL } = {}) {
  const safeLimit = Math.max(1, Math.min(20, Math.floor(Number(limit) || 12)));
  const constraints = parseWordleConstraints(input);
  const explicitClues = typeof input === "string" ? parseExplicitClues(input) : { greens: [], yellows: [], absents: [] };
  const hasExplicitClues =
    explicitClues.greens.length > 0 ||
    explicitClues.yellows.length > 0 ||
    explicitClues.absents.length > 0;

  // Solved check
  const solvedEntry = constraints.find((c) => c.pattern === "GGGGG");
  if (solvedEntry) {
    const best = {
      answer: solvedEntry.guess,
      tier: "best",
      points: 100,
      pAccepted: 1,
      pEffective: 1,
      expected: 100,
      tierSource: "solver",
    };
    return {
      best,
      backups: [],
      remainingCount: 1,
      solved: true,
      exhausted: false,
    };
  }

  // Opening move — return curated high-information starters ONLY when zero clues exist.
  if (constraints.length === 0 && !hasExplicitClues) {
    const items = OPENERS.slice(0, safeLimit).map((w, idx) => ({
      answer: w,
      tier: idx === 0 ? "best" : "candidate",
      points: 100 - idx,
      pAccepted: 1,
      pEffective: 1,
      expected: Number((99 - idx * 0.9).toFixed(1)),
      tierSource: "solver",
    }));
    return {
      best: items[0],
      backups: items.slice(1),
      remainingCount: pool.length,
      solved: false,
      exhausted: false,
    };
  }

  const remaining = pool.filter((w) => {
    if (constraints.length > 0 && !matchesConstraints(w, constraints)) return false;
    if (constraints.length === 0 && hasExplicitClues && !matchesExplicitClues(w, explicitClues)) {
      return false;
    }
    return true;
  });
  const exhausted = constraints.length >= 6;

  if (remaining.length === 0) {
    return {
      best: {
        answer: "NO MATCH",
        tier: "candidate",
        points: 0,
        pAccepted: 0,
        pEffective: 0,
        expected: 0,
        tierSource: "solver",
      },
      backups: [],
      remainingCount: 0,
      solved: false,
      exhausted,
    };
  }

  const scored = (
    remaining.length <= ENTROPY_POOL_THRESHOLD
      ? scoreByEntropy(remaining)
      : scoreByLetterFrequency(remaining)
  ).sort((a, b) => b.score - a.score);

  const maxScore = scored[0]?.score || 1;
  const items = scored
    .slice(0, safeLimit)
    .map((entry, idx) => toVicioItem(entry.word, idx, remaining.length, entry.score, maxScore));

  return {
    best: items[0],
    backups: items.slice(1),
    remainingCount: remaining.length,
    solved: false,
    exhausted,
  };
}
