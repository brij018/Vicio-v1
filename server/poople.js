// Deterministic 4-letter Poople shortest-path word-ladder solver using clean ENABLE1 dictionary words (zero LLM calls).

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_TARGET = "POOP";

function findWordFile(filename) {
  const candidates = [
    path.join(__dirname, "../data", filename),
    path.join(__dirname, "data", filename),
    path.join(process.cwd(), "data", filename),
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function loadFourLetterPool() {
  const words = [];
  const ranks = new Map();
  const dictPath = findWordFile("poople_words.txt");

  if (dictPath) {
    const raw = fs.readFileSync(dictPath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const w = line.trim().toLowerCase();
      if (!/^[a-z]{4}$/.test(w) || ranks.has(w)) continue;
      ranks.set(w, words.length);
      words.push(w);
    }
  } else {
    console.warn("[Vicio] poople_words.txt not found — falling back to count_1w.txt");
    const freqPath = findWordFile("count_1w.txt");
    if (freqPath) {
      const raw = fs.readFileSync(freqPath, "utf8");
      for (const line of raw.split(/\r?\n/)) {
        const tab = line.indexOf("\t");
        if (tab === -1) continue;
        const w = line.slice(0, tab).trim().toLowerCase();
        if (!/^[a-z]{4}$/.test(w) || ranks.has(w)) continue;
        ranks.set(w, words.length);
        words.push(w);
        if (words.length >= 2500) break;
      }
    }
  }

  // Always guarantee the target word "poop" is present.
  if (!ranks.has("poop")) {
    ranks.set("poop", words.length);
    words.push("poop");
  }

  return { words, ranks };
}

function buildBuckets(wordList, ranks) {
  const buckets = new Map();
  for (const raw of wordList) {
    const w = raw.toLowerCase();
    for (let i = 0; i < w.length; i++) {
      const pattern = `${w.slice(0, i)}_${w.slice(i + 1)}`;
      let list = buckets.get(pattern);
      if (!list) {
        list = [];
        buckets.set(pattern, list);
      }
      list.push(w);
    }
  }
  // Keep every neighbor bucket ordered by everyday word frequency (most common real words first).
  if (ranks) {
    for (const list of buckets.values()) {
      list.sort((a, b) => (ranks.get(a) ?? 999999) - (ranks.get(b) ?? 999999));
    }
  }
  return buckets;
}

function getNeighbors(word, buckets, ranks = DEFAULT_RANKS) {
  const out = [];
  const seen = new Set([word]);
  for (let i = 0; i < word.length; i++) {
    const pattern = `${word.slice(0, i)}_${word.slice(i + 1)}`;
    const list = buckets.get(pattern);
    if (!list) continue;
    for (const cand of list) {
      if (!seen.has(cand)) {
        seen.add(cand);
        out.push(cand);
      }
    }
  }
  if (ranks) {
    out.sort((a, b) => (ranks.get(a) ?? 999999) - (ranks.get(b) ?? 999999));
  }
  return out;
}

const { words: DEFAULT_WORDS, ranks: DEFAULT_RANKS } = loadFourLetterPool();
const DEFAULT_BUCKETS = buildBuckets(DEFAULT_WORDS, DEFAULT_RANKS);

/**
 * Parse start/target 4-letter words from either an object or prompt text
 * (e.g. "Poople: GNAT -> POOP" or "GNAT").
 * @param {string | { start?: string, target?: string }} input
 */
export function parsePooplePrompt(input) {
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const start = String(input.start || "").trim().toUpperCase();
    const target = String(input.target || DEFAULT_TARGET).trim().toUpperCase();
    return {
      start: /^[A-Z]{4}$/.test(start) ? start : null,
      target: /^[A-Z]{4}$/.test(target) ? target : DEFAULT_TARGET,
    };
  }

  const text = String(input || "");
  const arrowMatch = text.match(/\b([A-Za-z]{4})\s*(?:->|→|>)\s*([A-Za-z]{4})\b/);
  if (arrowMatch) {
    return {
      start: arrowMatch[1].toUpperCase(),
      target: arrowMatch[2].toUpperCase(),
    };
  }

  const stripped = text.replace(/\bpoople\b/gi, " ");
  const wordMatch = stripped.match(/\b([A-Za-z]{4})\b/);
  return {
    start: wordMatch ? wordMatch[1].toUpperCase() : null,
    target: DEFAULT_TARGET,
  };
}

/**
 * Run Breadth-First Search (BFS) for the exact shortest 1-letter-edit ladder from start to target.
 * @param {string} start
 * @param {string} [target="POOP"]
 * @param {string[]} [wordList]
 * @returns {string[] | null} Uppercase word path including start and target, or null if unreachable.
 */
export function findShortestPath(start, target = DEFAULT_TARGET, wordList) {
  const s = String(start || "").trim().toLowerCase();
  const t = String(target || DEFAULT_TARGET).trim().toLowerCase();
  if (!/^[a-z]{4}$/.test(s) || !/^[a-z]{4}$/.test(t)) return null;
  if (s === t) return [s.toUpperCase()];

  const buckets = wordList ? buildBuckets([...new Set([...wordList.map((w) => w.toLowerCase()), s, t])]) : DEFAULT_BUCKETS;
  const visited = new Set([s]);
  const parent = new Map();
  const queue = [s];
  let head = 0;

  while (head < queue.length) {
    const cur = queue[head++];
    for (const next of getNeighbors(cur, buckets)) {
      if (visited.has(next)) continue;
      visited.add(next);
      parent.set(next, cur);
      if (next === t) {
        const path = [t];
        let node = cur;
        while (node !== undefined) {
          path.push(node);
          node = parent.get(node);
        }
        return path.reverse().map((w) => w.toUpperCase());
      }
      queue.push(next);
    }
  }

  return null;
}

function findAlternateNextMoves(start, target, pathFirstNext, targetDist, buckets, maxAlts = 4) {
  const s = start.toLowerCase();
  const t = target.toLowerCase();
  const distFromTarget = new Map([[t, 0]]);
  const queue = [t];
  let head = 0;

  while (head < queue.length) {
    const cur = queue[head++];
    const d = distFromTarget.get(cur);
    if (d >= targetDist) continue;
    for (const next of getNeighbors(cur, buckets)) {
      if (distFromTarget.has(next)) continue;
      distFromTarget.set(next, d + 1);
      queue.push(next);
    }
  }

  const alts = [];
  for (const cand of getNeighbors(s, buckets)) {
    if (cand.toUpperCase() === pathFirstNext) continue;
    if (distFromTarget.get(cand) === targetDist - 1) {
      alts.push(cand.toUpperCase());
      if (alts.length >= maxAlts) break;
    }
  }
  return alts;
}

/**
 * Solve Poople shortest ladder and format results in Vicio's standard response shape.
 * @param {string | { start?: string, target?: string }} input
 * @param {{ limit?: number, wordList?: string[] }} [opts]
 */
export function solvePoople(input, { limit = 12, wordList } = {}) {
  const safeLimit = Math.max(1, Math.min(20, Math.floor(Number(limit) || 12)));
  const { start, target } = parsePooplePrompt(input);

  if (!start) {
    return {
      best: {
        answer: "ENTER 4-LETTER WORD",
        tier: "candidate",
        points: 0,
        pAccepted: 0,
        pEffective: 0,
        expected: 0,
        tierSource: "solver",
      },
      backups: [],
      path: [],
      moves: null,
      solved: false,
    };
  }

  if (start === target) {
    const best = {
      answer: target,
      tier: "best",
      points: 100,
      pAccepted: 1,
      pEffective: 1,
      expected: 100,
      tierSource: "solver",
      step: 0,
      distanceRemaining: 0,
    };
    return {
      best,
      backups: [],
      path: [target],
      moves: 0,
      steps: 0,
      solved: true,
    };
  }

  const path = findShortestPath(start, target, wordList);
  if (!path) {
    return {
      best: {
        answer: "NO PATH",
        tier: "candidate",
        points: 0,
        pAccepted: 0,
        pEffective: 0,
        expected: 0,
        tierSource: "solver",
      },
      backups: [],
      path: [],
      moves: null,
      solved: false,
    };
  }

  const moves = path.length - 1;
  const buckets = wordList
    ? buildBuckets([...new Set([...wordList.map((w) => w.toLowerCase()), start.toLowerCase(), target.toLowerCase()])])
    : DEFAULT_BUCKETS;
  const altNext = findAlternateNextMoves(start, target, path[1], moves, buckets, 4);

  const items = [];
  // Step 1..moves along the exact shortest path
  for (let i = 1; i < path.length; i++) {
    const remaining = moves - i;
    const isBest = i === 1;
    const pts = Math.max(10, 100 - (i - 1) * 8);
    items.push({
      answer: path[i],
      tier: isBest ? "best" : i === path.length - 1 ? "rare" : "candidate",
      points: pts,
      pAccepted: 1,
      pEffective: 1,
      expected: Number(pts.toFixed(1)),
      tierSource: "solver",
      step: i,
      distanceRemaining: remaining,
    });
  }

  // Alternate optimal first moves (same shortest distance to POOP)
  for (const alt of altNext) {
    items.push({
      answer: alt,
      tier: "rare",
      points: 95,
      pAccepted: 1,
      pEffective: 1,
      expected: 95,
      tierSource: "solver",
      step: 1,
      distanceRemaining: moves - 1,
    });
  }

  const visible = items.slice(0, safeLimit);
  return {
    best: visible[0],
    backups: visible.slice(1),
    path,
    moves,
    steps: moves,
    solved: false,
  };
}
