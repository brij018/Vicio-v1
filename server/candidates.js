// Candidate generator: normalizes prompt keys, queries Gemini REST API with backoff failover, and provides safe fallbacks.

import { DEFAULT_GEMINI_MODEL, DEFAULT_GEMINI_FALLBACK_MODELS } from "./config.js";

export const PROMPT_VERSION = "v4";

const TOTAL_BUDGET_MS = 13_500;
const PER_ATTEMPT_MAX_TIMEOUT_MS = 5_500;
const MIN_REMAINING_MS = 800;
const BACKOFF_BASE_MS = 180;
const BACKOFF_CAP_MS = 750;

const SYSTEM_PROMPT =
  "You list valid answers to trivia prompts. Return ONLY a JSON array, no prose, no markdown fences, no refusal statements.";

const REFUSAL_PATTERNS = [
  /\b(i cannot|i can't|i am unable|i'm sorry|as an ai|cannot provide|no valid answers|unable to generate|not applicable|does not apply)\b/i,
  /^(none|n\/a|na|null|undefined|unknown|nothing|sorry|error)$/i,
];

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRefusalOrMeta(answer) {
  const trimmed = String(answer ?? "").trim();
  if (!trimmed || trimmed.length > 80) return true;
  if (REFUSAL_PATTERNS.some((re) => re.test(trimmed))) return true;
  // Filter full prose/refusal sentences.
  if (trimmed.split(/\s+/).length > 9 || /[.!?]$/.test(trimmed)) return true;
  return false;
}

/**
 * Normalize a prompt string for stable cache-key generation.
 * @param {string} text
 * @returns {string}
 */
export function normalize(text) {
  return String(text ?? "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[?.]+$/, "")
    .trim();
}

/**
 * Build a versioned cache key isolated by game family, normalized prompt, and direction.
 * Rare uses the un-suffixed legacy shape for backwards compatibility; common appends "|common".
 * @param {string} family
 * @param {string} text
 * @param {"rare" | "common"} [direction="rare"]
 * @returns {string}
 */
export function cacheKey(family, text, direction = "rare") {
  const dirSuffix = direction === "common" ? "|common" : "";
  return `${PROMPT_VERSION}|${family}|${normalize(text)}${dirSuffix}`;
}

function clamp(val, min, max) {
  return Math.min(max, Math.max(min, val));
}

function parseCandidates(rawText) {
  const cleaned = String(rawText ?? "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const seen = new Set();
  const results = [];

  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    if (typeof item.answer !== "string") continue;
    const answer = item.answer.trim();
    if (!answer || isRefusalOrMeta(answer)) continue;

    if (
      item.pAccepted === null ||
      item.pAccepted === "" ||
      item.familiarity === null ||
      item.familiarity === ""
    ) {
      continue;
    }

    const pNum = Number(item.pAccepted);
    const fNum = Number(item.familiarity);
    if (!Number.isFinite(pNum) || !Number.isFinite(fNum)) continue;

    const dedupeKey = answer.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    results.push({
      answer,
      pAccepted: clamp(pNum, 0.05, 1),
      familiarity: clamp(fNum, 1, 10),
    });
  }

  return results;
}

/**
 * Resolve deduplicated Gemini model chain with GEMINI_MODEL first followed by fallbacks.
 * @param {string} [primaryEnv]
 * @param {string} [fallbackEnv]
 * @returns {string[]}
 */
export function resolveModelChain(primaryEnv, fallbackEnv) {
  const primary =
    String(primaryEnv ?? process.env.GEMINI_MODEL ?? DEFAULT_GEMINI_MODEL).trim() ||
    DEFAULT_GEMINI_MODEL;
  const fallbackRaw = String(
    fallbackEnv ?? process.env.GEMINI_FALLBACK_MODELS ?? DEFAULT_GEMINI_FALLBACK_MODELS
  );

  const chain = [primary];
  const seen = new Set([primary]);
  for (const part of fallbackRaw.split(",")) {
    const m = part.trim();
    if (!m || seen.has(m)) continue;
    seen.add(m);
    chain.push(m);
  }
  return chain;
}

async function callGemini(url, apiKey, payload, timeoutMs) {
  return fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  });
}

function logUsage(tag, label, data, elapsedMs) {
  const u = data?.usageMetadata ?? {};
  console.log(
    `[Vicio] Gemini ${tag} ${label} (${elapsedMs}ms) usage: prompt=${u.promptTokenCount ?? 0}, candidates=${u.candidatesTokenCount ?? 0}, thoughts=${u.thoughtsTokenCount ?? 0}`
  );
}

async function runAttempt(url, apiKey, payload, tag, timeoutMs, deadline) {
  const t0 = performance.now();
  try {
    let label = "attempt 1";
    let res = await callGemini(url, apiKey, payload, timeoutMs);
    if (!res.ok) {
      const errBody = await res.text();
      if (res.status === 400) {
        const retryRemaining = Math.round(deadline - performance.now());
        if (retryRemaining < MIN_REMAINING_MS) {
          console.warn(`[Vicio] Gemini ${tag} HTTP 400 — skipping retry (budget exhausted)`);
          return { candidates: [], status: res.status };
        }
        label = "attempt 2 (minimal config)";
        res = await callGemini(
          url,
          apiKey,
          {
            ...payload,
            generationConfig: { responseMimeType: "application/json" },
          },
          Math.min(timeoutMs, retryRemaining)
        );
        if (!res.ok) {
          const retryBody = await res.text();
          console.error(`[Vicio] Gemini ${tag} HTTP ${res.status}: ${retryBody}`);
          return { candidates: [], status: res.status };
        }
      } else if (res.status === 503 || res.status === 429) {
        console.warn(
          `[Vicio] Gemini ${tag} HTTP ${res.status} (${errBody.slice(0, 120).replace(/\s+/g, " ")}) — failing over`
        );
        return { candidates: [], status: res.status, failover: true };
      } else {
        console.error(`[Vicio] Gemini ${tag} HTTP ${res.status}: ${errBody.slice(0, 200)}`);
        return { candidates: [], status: res.status };
      }
    }

    const data = await res.json();
    const elapsedMs = Math.round(performance.now() - t0);
    console.log(`[Vicio] Gemini ${tag} succeeded (${label})`);
    logUsage(tag, label, data, elapsedMs);

    const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
    return { candidates: parseCandidates(text), status: res.status };
  } catch (err) {
    const elapsedMs = Math.round(performance.now() - t0);
    const isTimeout = err?.name === "TimeoutError" || err?.name === "AbortError";
    console.warn(
      `[Vicio] Gemini ${tag} ${isTimeout ? "timed out" : "error"} (${elapsedMs}ms): ${err.message}`
    );
    return { candidates: [], status: isTimeout ? "timeout" : "error", failover: true };
  }
}

/**
 * Build the Gemini user message with family-specific max-points rare-answer instructions.
 * @param {string} promptText
 * @param {string} [family="rarity-trivia"]
 * @returns {string}
 */
export function buildUserMessage(promptText, family = "rarity-trivia") {
  if (family === "common-survey") {
    return (
      `${promptText}\n\n` +
      "This is a crowd-consensus survey game (like Family Feud / Noillirk) where the MOST COMMON answers score highest. " +
      "Give 24 different valid answers, strongly prioritizing short, generic, first-instinct everyday answers that the " +
      "largest share of people type immediately (e.g. 'keys' over 'car keys', 'dog' over 'golden retriever'). " +
      "Rank from universally obvious (familiarity 9-10) down to moderately common (familiarity 5-8). " +
      "Avoid obscure deep cuts and near-synonym duplicates. " +
      "For each item return: answer (short canonical noun/phrase), " +
      "pAccepted (0 to 1, how sure you are it ranks high in a crowd survey), " +
      "familiarity (1 to 10, where 10 means almost everyone would type it first). " +
      "Check EVERY condition in the prompt for each answer; never invent answers or return refusal/meta text."
    );
  }

  let familyHint = "";
  if (family === "mun-trivia") {
    familyHint =
      "Focus strictly on authentic United Nations and Model UN answers: principal organs, subsidiary bodies, " +
      "specialized agencies (e.g. UNGA, UNSC, ECOSOC, UNEP, WHO, UNESCO, ICJ, UNCITRAL, UNIDO), treaties, " +
      "conventions, resolutions, diplomatic phrases, rules of procedure, and specific member-state/observer references " +
      "that score highest on MUNillion's Best Delegate / The Gavel tiers. ";
  } else if (family === "geo-trivia") {
    familyHint =
      "Focus strictly on exact sovereign countries, territories, dependencies, islands, regions, capitals, " +
      "rivers, straits, and mountain ranges using standard concise English/atlas names. ";
  } else {
    familyHint =
      "Prioritize verifiable, concise, canonical singular or proper names in the highest-point rare and deepcut tiers. " +
      "Prefer short canonical names over bloated multi-word descriptions that curated trivia lists reject. ";
  }

  return (
    `${promptText}\n\n` +
    familyHint +
    "Give 24 different valid answers, strongly biased toward max-point obscure deep-cut and one-in-a-krillion answers " +
    "(aim for ~15 obscure answers with familiarity 1-3, plus ~6 rare answers with familiarity 4-5, and ~3 high-confidence " +
    "rare/schooler safety fallbacks with familiarity 5-7). Avoid obvious common answers and near-synonym duplicates. " +
    "For each item return: answer (concise canonical spelling), " +
    "pAccepted (0 to 1, how sure you are it is accepted in a curated trivia list), " +
    "familiarity (1 to 10, where 10 means almost everyone would type it and 1 means extremely obscure). " +
    "Check EVERY condition in the prompt for each answer; drop any answer that fails even one. " +
    "Only include real answers documented in standard reference sources (Wikipedia, encyclopedias, dictionaries). " +
    "Never invent names or return refusal/meta text. If uncertain an answer strictly qualifies, omit it or set pAccepted below 0.45."
  );
}

/**
 * Last-resort deterministic starter candidates when all LLM models fail (never cached).
 * @param {string} promptText
 * @param {string} [family="rarity-trivia"]
 * @returns {Array<{ answer: string, pAccepted: number, familiarity: number }>}
 */
export function getFallbackCandidates(promptText, family = "rarity-trivia") {
  const p = normalize(promptText);

  if (family === "common-survey") {
    if (/\b(pasta|sauce)\b/.test(p)) {
      return [
        { answer: "Marinara", pAccepted: 0.96, familiarity: 10 },
        { answer: "Alfredo", pAccepted: 0.95, familiarity: 9 },
        { answer: "Bolognese", pAccepted: 0.94, familiarity: 9 },
        { answer: "Pesto", pAccepted: 0.93, familiarity: 8 },
      ];
    }
    if (/\b(score|sport)\b/.test(p)) {
      return [
        { answer: "Goal", pAccepted: 0.98, familiarity: 10 },
        { answer: "Touchdown", pAccepted: 0.96, familiarity: 9 },
        { answer: "Home run", pAccepted: 0.94, familiarity: 9 },
        { answer: "Basket", pAccepted: 0.90, familiarity: 8 },
      ];
    }
    return [
      { answer: "Water", pAccepted: 0.65, familiarity: 9 },
      { answer: "Phone", pAccepted: 0.60, familiarity: 9 },
      { answer: "Keys", pAccepted: 0.60, familiarity: 9 },
    ];
  }

  if (family === "mun-trivia") {
    return [
      { answer: "UNCITRAL", pAccepted: 0.72, familiarity: 2 },
      { answer: "UNIDROIT", pAccepted: 0.68, familiarity: 2 },
      { answer: "ECOSOC", pAccepted: 0.85, familiarity: 5 },
      { answer: "UNCTAD", pAccepted: 0.78, familiarity: 3 },
      { answer: "UNIDO", pAccepted: 0.78, familiarity: 3 },
      { answer: "OHCHR", pAccepted: 0.80, familiarity: 4 },
      { answer: "UNHCR", pAccepted: 0.88, familiarity: 6 },
      { answer: "ICJ", pAccepted: 0.88, familiarity: 6 },
    ];
  }

  if (family === "geo-trivia") {
    return [
      { answer: "Tuvalu", pAccepted: 0.76, familiarity: 3 },
      { answer: "Vanuatu", pAccepted: 0.78, familiarity: 3 },
      { answer: "Palau", pAccepted: 0.75, familiarity: 3 },
      { answer: "Comoros", pAccepted: 0.74, familiarity: 2 },
      { answer: "Kiribati", pAccepted: 0.74, familiarity: 2 },
      { answer: "Suriname", pAccepted: 0.80, familiarity: 4 },
      { answer: "Liechtenstein", pAccepted: 0.84, familiarity: 5 },
      { answer: "Andorra", pAccepted: 0.84, familiarity: 5 },
    ];
  }

  if (/\b(pasta|sauce)\b/.test(p)) {
    return [
      { answer: "Puttanesca", pAccepted: 0.90, familiarity: 4 },
      { answer: "Amatriciana", pAccepted: 0.86, familiarity: 3 },
      { answer: "Arrabbiata", pAccepted: 0.90, familiarity: 5 },
      { answer: "Cacio e pepe", pAccepted: 0.82, familiarity: 4 },
      { answer: "Carbonara", pAccepted: 0.92, familiarity: 7 },
      { answer: "Pesto", pAccepted: 0.94, familiarity: 8 },
    ];
  }

  if (/\b(reptile|lizard|snake|turtle|tortoise)\b/.test(p)) {
    return [
      { answer: "Tuatara", pAccepted: 0.90, familiarity: 2 },
      { answer: "Gharial", pAccepted: 0.88, familiarity: 2 },
      { answer: "Caiman", pAccepted: 0.90, familiarity: 4 },
      { answer: "Basilisk", pAccepted: 0.84, familiarity: 3 },
      { answer: "Skink", pAccepted: 0.90, familiarity: 5 },
      { answer: "Iguana", pAccepted: 0.95, familiarity: 7 },
    ];
  }

  if (/\b(score|sport)\b/.test(p)) {
    return [
      { answer: "Try", pAccepted: 0.86, familiarity: 5 },
      { answer: "Wicket", pAccepted: 0.75, familiarity: 4 },
      { answer: "Safety", pAccepted: 0.84, familiarity: 5 },
      { answer: "Touchdown", pAccepted: 0.95, familiarity: 8 },
      { answer: "Hole-in-one", pAccepted: 0.86, familiarity: 6 },
      { answer: "Goal", pAccepted: 0.98, familiarity: 9 },
    ];
  }

  if (/\b(donate|organ|body)\b/.test(p)) {
    return [
      { answer: "Platelets", pAccepted: 0.92, familiarity: 4 },
      { answer: "Plasma", pAccepted: 0.94, familiarity: 5 },
      { answer: "Bone marrow", pAccepted: 0.92, familiarity: 5 },
      { answer: "Kidney", pAccepted: 0.98, familiarity: 9 },
      { answer: "Blood", pAccepted: 0.98, familiarity: 9 },
      { answer: "Liver", pAccepted: 0.92, familiarity: 7 },
    ];
  }

  // Generic domain starter fallback when prompt topic isn't matched above.
  return [
    { answer: "Check prompt keywords", pAccepted: 0.45, familiarity: 5 },
  ];
}

/**
 * Generate candidates along with model/error metadata.
 * Uses exponential backoff with jitter across GEMINI_FALLBACK_MODELS on HTTP 503/429/network/timeout.
 * @param {string} promptText
 * @param {{ family?: string, sleepFn?: (ms: number) => Promise<void> }} [opts]
 * @returns {Promise<{ candidates: Array<{ answer: string, pAccepted: number, familiarity: number }>, model: string | null, error: string | null, status: number | null }>}
 */
export async function generateWithMeta(
  promptText,
  { family = "rarity-trivia", sleepFn = defaultSleep } = {}
) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return { candidates: [], model: null, error: "GEMINI_API_KEY not set", status: 503 };
  }

  const models = resolveModelChain();
  const userMessage = buildUserMessage(promptText, family);

  const payload = {
    systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
    contents: [{ role: "user", parts: [{ text: userMessage }] }],
    generationConfig: {
      temperature: 0.7,
      maxOutputTokens: 2400,
      responseMimeType: "application/json",
    },
  };

  const deadline = performance.now() + TOTAL_BUDGET_MS;
  const failures = [];
  let saw503 = false;
  let saw429 = false;
  let sawTimeout = false;

  for (let i = 0; i < models.length; i++) {
    const remaining = Math.round(deadline - performance.now());
    if (remaining < MIN_REMAINING_MS) {
      failures.push(`budget exhausted (${TOTAL_BUDGET_MS}ms)`);
      break;
    }

    const model = models[i];
    const tag = i > 0 ? `[${model} fallback]` : `[${model}]`;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const attemptTimeout = Math.min(PER_ATTEMPT_MAX_TIMEOUT_MS, remaining);

    const outcome = await runAttempt(url, apiKey, payload, tag, attemptTimeout, deadline);
    if (outcome.candidates.length > 0) {
      return { candidates: outcome.candidates, model, error: null, status: 200 };
    }
    if (outcome.status === 503) saw503 = true;
    if (outcome.status === 429) saw429 = true;
    if (outcome.status === "timeout") sawTimeout = true;
    failures.push(`${model}: ${outcome.status ?? "empty"}`);

    // Exponential backoff with jitter before failing over on transient 503/429 spikes.
    if (i < models.length - 1 && (outcome.status === 503 || outcome.status === 429)) {
      const remAfter = Math.round(deadline - performance.now());
      const base = Math.min(BACKOFF_CAP_MS, BACKOFF_BASE_MS * Math.pow(2, i));
      const jitter = Math.floor(Math.random() * 120);
      const waitMs = Math.min(base + jitter, Math.max(0, remAfter - MIN_REMAINING_MS));
      if (waitMs > 0) {
        await sleepFn(waitMs);
      }
    }
  }

  const summary = failures.join(" | ");
  console.error(
    `[Vicio] All Gemini models failed within ${TOTAL_BUDGET_MS}ms budget — ${summary}`
  );
  const label = saw503
    ? "All Gemini models unavailable (503)"
    : saw429
      ? "All Gemini models rate-limited (429)"
      : sawTimeout
        ? "All Gemini models timed out"
        : "All Gemini models failed";
  const httpStatus = saw503 ? 503 : saw429 ? 429 : sawTimeout ? 504 : 502;
  return { candidates: [], model: null, error: `${label} — ${summary}`, status: httpStatus };
}

/**
 * Generate up to 24 candidate answers biased toward valid max-point deepcut picks.
 * @param {string} promptText
 * @param {{ family?: string }} [opts]
 * @returns {Promise<Array<{ answer: string, pAccepted: number, familiarity: number }>>}
 */
export async function generate(promptText, opts = {}) {
  const res = await generateWithMeta(promptText, opts);
  return res.candidates;
}
