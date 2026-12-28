// Candidate generator: normalizes prompt keys and queries Gemini REST API for trivia answers.

import { DEFAULT_GEMINI_MODEL, DEFAULT_GEMINI_FALLBACK_MODELS } from "./config.js";

export const PROMPT_VERSION = "v3";

const TOTAL_BUDGET_MS = 13_000;
const PER_ATTEMPT_MAX_TIMEOUT_MS = 6_000;
const MIN_REMAINING_MS = 1_000;

const SYSTEM_PROMPT =
  "You list valid answers to trivia prompts. Return ONLY a JSON array, no prose, no markdown fences.";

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
 * Build a versioned cache key from game family and prompt text.
 * @param {string} family
 * @param {string} text
 * @returns {string}
 */
export function cacheKey(family, text) {
  return `${PROMPT_VERSION}|${family}|${normalize(text)}`;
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
    if (!answer) continue;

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
 * Build the Gemini user message, steering domain-specific families (e.g. mun-trivia).
 * @param {string} promptText
 * @param {string} [family="rarity-trivia"]
 * @returns {string}
 */
export function buildUserMessage(promptText, family = "rarity-trivia") {
  const familyHint =
    family === "mun-trivia"
      ? "Focus strictly on valid United Nations member states, UN committees/organs (e.g. UNGA, UNSC, ECOSOC, UNEP, WHO, UNESCO), international treaties, conventions, resolutions, flags, capitals, and authentic Model UN terminology. "
      : "";

  return (
    `${promptText}\n\n` +
    familyHint +
    "Give 20 different valid answers, strongly biased toward obscure deep-cut and one-in-a-krillion answers " +
    "(aim for ~14 obscure answers with familiarity 1-3, plus ~4 rare answers with familiarity 4-5, and ~2 safer " +
    "schooler fallbacks with familiarity 6-7 only as backup). Avoid obvious common answers unless strictly needed. " +
    "For each item return: answer (canonical spelling), " +
    "pAccepted (0 to 1, how sure you are it is accepted in a curated trivia list), " +
    "familiarity (1 to 10, where 10 means almost everyone would type it and 1 means extremely obscure). " +
    "Check EVERY condition in the prompt for each answer; drop any answer that fails even one " +
    "(for example 'living person' excludes things donated only after death). " +
    "Only include real answers documented in standard reference sources (Wikipedia, encyclopedias, dictionaries). " +
    "Never invent or guess names. If you are uncertain an obscure answer exists or strictly qualifies, leave it out or give pAccepted below 0.5."
  );
}

/**
 * Generate up to 20 candidate answers biased toward valid deepcut/one-in-a-krillion picks.
 * Automatically fails over across GEMINI_FALLBACK_MODELS on HTTP 503, 429, or timeout.
 * @param {string} promptText
 * @param {{ family?: string }} [opts]
 * @returns {Promise<Array<{ answer: string, pAccepted: number, familiarity: number }>>}
 */
export async function generate(promptText, { family = "rarity-trivia" } = {}) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return [];

  const models = resolveModelChain();
  const userMessage = buildUserMessage(promptText, family);

  const payload = {
    systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
    contents: [{ role: "user", parts: [{ text: userMessage }] }],
    generationConfig: {
      temperature: 0.7,
      maxOutputTokens: 2000,
      responseMimeType: "application/json",
    },
  };

  const deadline = performance.now() + TOTAL_BUDGET_MS;
  const failures = [];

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
      return outcome.candidates;
    }
    failures.push(`${model}: ${outcome.status ?? "empty"}`);
  }

  console.error(
    `[Vicio] All Gemini models failed within ${TOTAL_BUDGET_MS}ms budget — ${failures.join(" | ")}`
  );
  return [];
}
