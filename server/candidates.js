// Candidate generator: normalizes prompt keys, queries Gemini REST API with backoff failover, and provides safe fallbacks.

import { DEFAULT_GEMINI_MODEL, DEFAULT_GEMINI_FALLBACK_MODELS } from "./config.js";

export const PROMPT_VERSION = "v5";

const TOTAL_BUDGET_MS = 8_500;
const PER_ATTEMPT_MAX_TIMEOUT_MS = 5_000;
const HEDGE_DELAY_MS = 1_400;
const MIN_REMAINING_MS = 600;
const BACKOFF_BASE_MS = 140;
const BACKOFF_CAP_MS = 450;

const SYSTEM_PROMPT =
  'Return ONLY a compact JSON array of objects with keys {"a":"answer","p":0.9,"f":1}. No prose, no markdown fences, no refusal statements.';

const REFUSAL_PATTERNS = [
  /\b(i cannot|i can't|i am unable|i'm sorry|as an ai|cannot provide|no valid answers|unable to generate|not applicable|does not apply)\b/i,
  /^(none|n\/a|na|null|undefined|unknown|nothing|sorry|error)$/i,
];

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRefusalOrMeta(answer, family = "rarity-trivia") {
  const trimmed = String(answer ?? "").trim();
  const maxLen = family === "mun-trivia" ? 120 : 80;
  const maxWords = family === "mun-trivia" ? 16 : 9;
  if (!trimmed || trimmed.length > maxLen) return true;
  if (REFUSAL_PATTERNS.some((re) => re.test(trimmed))) return true;
  // Filter full prose/refusal sentences.
  if (trimmed.split(/\s+/).length > maxWords || /[.!?]$/.test(trimmed)) return true;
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

function tryParseArrayOrSalvage(cleaned) {
  try {
    const parsed = JSON.parse(cleaned);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && Array.isArray(parsed.answers)) return parsed.answers;
    if (parsed && Array.isArray(parsed.items)) return parsed.items;
    return [];
  } catch {
    // Salvage any complete JSON objects if output was truncated mid-array.
    const salvaged = [];
    const re = /\{[^{}]*\}/g;
    let match;
    while ((match = re.exec(cleaned)) !== null) {
      try {
        salvaged.push(JSON.parse(match[0]));
      } catch {
        // Ignore incomplete fragment.
      }
    }
    return salvaged;
  }
}

function parseCandidates(rawText, family = "rarity-trivia") {
  const cleaned = String(rawText ?? "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  const parsed = tryParseArrayOrSalvage(cleaned);
  if (parsed.length === 0) return [];

  const seen = new Set();
  const results = [];

  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const rawAnswer = item.a ?? item.answer;
    const rawP = item.p ?? item.pAccepted;
    const rawF = item.f ?? item.familiarity;
    if (typeof rawAnswer !== "string") continue;
    const answer = rawAnswer.trim();
    if (!answer || isRefusalOrMeta(answer, family)) continue;

    if (
      rawP === undefined ||
      rawP === null ||
      rawP === "" ||
      rawF === undefined ||
      rawF === null ||
      rawF === ""
    ) {
      continue;
    }

    const pNum = Number(rawP);
    const fNum = Number(rawF);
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

async function callGemini(url, apiKey, payload, timeoutMs, externalSignal) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal =
    externalSignal && typeof AbortSignal.any === "function"
      ? AbortSignal.any([timeoutSignal, externalSignal])
      : externalSignal || timeoutSignal;
  return fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify(payload),
    signal,
  });
}

function logUsage(tag, label, data, elapsedMs) {
  const u = data?.usageMetadata ?? {};
  console.log(
    `[Vicio] Gemini ${tag} ${label} (${elapsedMs}ms) usage: prompt=${u.promptTokenCount ?? 0}, candidates=${u.candidatesTokenCount ?? 0}, thoughts=${u.thoughtsTokenCount ?? 0}`
  );
}

async function runAttempt(url, apiKey, payload, tag, timeoutMs, deadline, family, externalSignal) {
  const t0 = performance.now();
  try {
    let label = "attempt 1";
    let res = await callGemini(url, apiKey, payload, timeoutMs, externalSignal);
    if (!res.ok) {
      const errBody = await res.text();
      if (res.status === 400) {
        const retryRemaining = Math.round(deadline - performance.now());
        if (retryRemaining < MIN_REMAINING_MS || externalSignal?.aborted) {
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
          Math.min(timeoutMs, retryRemaining),
          externalSignal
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
    return { candidates: parseCandidates(text, family), status: res.status };
  } catch (err) {
    if (externalSignal?.aborted) {
      return { candidates: [], status: "cancelled" };
    }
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
      `Prompt: ${promptText}\n` +
      "Game: crowd-consensus survey (Noillirk / Family Feud) — MOST COMMON everyday answers score highest.\n" +
      "List 12 DIFFERENT short, generic, first-instinct answers ordered #1 (most obvious human survey reply) to #12.\n" +
      "Prefer bare everyday nouns people type first (e.g. 'towel', 'sunscreen', 'keys', 'dog') — NEVER obscure words or overly specific variants.\n" +
      "Score truthfully: a=answer, p=0..1 how sure it is a top crowd pick, f=1..10 human survey popularity (10=#1 obvious, 9=top 3, 8=top 5, 6-7=common)."
    );
  }

  let familyHint = "";
  if (family === "mun-trivia") {
    familyHint =
      "Domain: authentic UN/Model UN entities — niche subsidiary bodies, specialized agencies, regional commissions, treaties, conventions, protocols, rules of procedure. Use concise canonical names or standard acronyms (max ~6 words, e.g. 'Basel Convention', 'Minamata Convention', 'UNCITRAL', 'UNIDROIT', 'OHCHR', 'OPCW') instead of full multi-clause legal titles. ";
  } else if (family === "geo-trivia") {
    familyHint =
      "Domain: exact sovereign countries, territories, dependencies, islands, regions, capitals, straits, rivers, mountains. Avoid overplayed trivia staples (Andorra, Bhutan, Burkina Faso, Suriname, Tuvalu, Nauru). ";
  } else {
    familyHint =
      "Prefer concise canonical common English names documented on Wikipedia/dictionaries (avoid Latin binomial scientific names unless requested). Avoid bloated descriptions and avoid overplayed 'first-thought obscure' clichés (e.g. Carbonara/Bolognese/Pesto, Tuatara/Axolotl/Pangolin/Quokka/Capybara/Okapi). ";
  }

  return (
    `Prompt: ${promptText}\n` +
    `${familyHint}\n` +
    "Game: ultra-rare trivia (Krillion/Cosmillion/Quizzara/MUNillion) — the RAREST VERIFIABLY VALID answer scores max points.\n" +
    "List 12 DIFFERENT strictly valid answers: ~9 deep ultra-obscure picks (f=1-2) that ordinary players AND typical trivia nerds would NOT think of, plus ~3 strong rare backups (f=3-4).\n" +
    "Verify EVERY constraint in the prompt before including an answer (e.g. 'living person can donate' STRICTLY EXCLUDES post-mortem organs like cornea, heart, lungs, tendons, ligaments, fascia, meniscus).\n" +
    "Never invent names. Score truthfully: a=answer, p=0..1 strict validity confidence (omit or p<0.45 if arguable), f=1..10 real human trivia familiarity (1=virtually nobody types it, 2=specialist/obscure, 3=rare buff, 5+=well-known/cliché)."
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
      temperature: family === "common-survey" ? 0.35 : 0.75,
      maxOutputTokens: 700,
      responseMimeType: "application/json",
    },
  };

  // Always include at least two attempts: hedge primary against the next distinct model
  // (or retry primary once if no fallback exists) so 503 spikes or slow tails never stall the UI.
  const attemptModels = models.length > 1 ? models : [models[0], models[0]];
  const deadline = performance.now() + TOTAL_BUDGET_MS;
  const failures = [];
  let saw503 = false;
  let saw429 = false;
  let sawTimeout = false;

  const winner = await new Promise((resolve) => {
    let settled = false;
    let nextIdx = 0;
    let activeCount = 0;
    let hedgeTimer = null;
    const controllers = [];

    function cleanup() {
      if (hedgeTimer) {
        clearTimeout(hedgeTimer);
        hedgeTimer = null;
      }
      for (const c of controllers) {
        try {
          c.abort();
        } catch {
          // ignore
        }
      }
    }

    function maybeFinish(result) {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    }

    function launchNext() {
      if (settled || nextIdx >= attemptModels.length) return;
      const remaining = Math.round(deadline - performance.now());
      if (remaining < MIN_REMAINING_MS) {
        if (activeCount === 0) maybeFinish(null);
        return;
      }

      const idx = nextIdx++;
      const model = attemptModels[idx];
      const isRetrySame = idx > 0 && model === attemptModels[idx - 1];
      const tag = isRetrySame
        ? `[${model} retry]`
        : idx > 0
          ? `[${model} hedge]`
          : `[${model}]`;
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
      const attemptTimeout = Math.min(PER_ATTEMPT_MAX_TIMEOUT_MS, remaining);
      const ctrl = new AbortController();
      controllers.push(ctrl);
      activeCount += 1;

      if (nextIdx < attemptModels.length && !hedgeTimer) {
        hedgeTimer = setTimeout(() => {
          hedgeTimer = null;
          launchNext();
        }, HEDGE_DELAY_MS);
        if (typeof hedgeTimer.unref === "function") hedgeTimer.unref();
      }

      runAttempt(url, apiKey, payload, tag, attemptTimeout, deadline, family, ctrl.signal).then(
        async (outcome) => {
          activeCount -= 1;
          if (settled) return;
          if (outcome.candidates.length > 0) {
            maybeFinish({ candidates: outcome.candidates, model, error: null, status: 200 });
            return;
          }
          if (outcome.status === 503) saw503 = true;
          if (outcome.status === 429) saw429 = true;
          if (outcome.status === "timeout") sawTimeout = true;
          if (outcome.status !== "cancelled") {
            failures.push(`${model}: ${outcome.status ?? "empty"}`);
          }

          if (nextIdx < attemptModels.length) {
            if (hedgeTimer) {
              clearTimeout(hedgeTimer);
              hedgeTimer = null;
            }
            if (outcome.status === 429) {
              const remAfter = Math.round(deadline - performance.now());
              const waitMs = Math.min(
                BACKOFF_CAP_MS,
                BACKOFF_BASE_MS + Math.floor(Math.random() * 100),
                Math.max(0, remAfter - MIN_REMAINING_MS)
              );
              if (waitMs > 0) await sleepFn(waitMs);
            }
            launchNext();
          } else if (activeCount === 0) {
            maybeFinish(null);
          }
        }
      );
    }

    launchNext();
  });

  if (winner) return winner;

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
