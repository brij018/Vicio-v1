// Candidate generator: normalizes prompt keys and queries Gemini REST API for trivia answers.

const PROMPT_VERSION = "v2";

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

async function callGemini(url, apiKey, payload) {
  return fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(12000),
  });
}

function logUsage(label, data, elapsedMs) {
  const u = data?.usageMetadata ?? {};
  console.log(
    `[Vicio] Gemini ${label} (${elapsedMs}ms) usage: prompt=${u.promptTokenCount ?? 0}, candidates=${u.candidatesTokenCount ?? 0}, thoughts=${u.thoughtsTokenCount ?? 0}`
  );
}

async function runAttempt(url, apiKey, payload, runLabel) {
  const t0 = performance.now();
  try {
    let label = "attempt 1";
    let res = await callGemini(url, apiKey, payload);
    if (!res.ok) {
      const errBody = await res.text();
      if (res.status === 400) {
        label = "attempt 2 (minimal config)";
        res = await callGemini(url, apiKey, {
          ...payload,
          generationConfig: { responseMimeType: "application/json" },
        });
        if (!res.ok) {
          const retryBody = await res.text();
          console.error(`[Vicio] Gemini HTTP ${res.status}: ${retryBody}`);
          return [];
        }
      } else {
        console.error(`[Vicio] Gemini HTTP ${res.status}: ${errBody.slice(0, 200)}`);
        return [];
      }
    }

    const data = await res.json();
    const elapsedMs = Math.round(performance.now() - t0);
    console.log(`[Vicio] Gemini ${label} (${runLabel})`);
    logUsage(label, data, elapsedMs);

    const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
    return parseCandidates(text);
  } catch (err) {
    const elapsedMs = Math.round(performance.now() - t0);
    console.error(`[Vicio] candidate generation error (${runLabel}, ${elapsedMs}ms):`, err.message);
    return [];
  }
}

/**
 * Generate up to 12 candidate answers with acceptance probabilities and familiarity scores.
 * Retries once if the first attempt times out or returns no candidates.
 * @param {string} promptText
 * @returns {Promise<Array<{ answer: string, pAccepted: number, familiarity: number }>>}
 */
export async function generate(promptText) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return [];

  const model = process.env.GEMINI_MODEL || "gemini-2.5-flash-lite";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

  const userMessage =
    `${promptText}\n\n` +
    "Give 12 different answers, from very common to quite obscure. " +
    "Only answers that clearly satisfy the prompt. For each: answer (canonical spelling), " +
    "pAccepted (0 to 1, how sure you are it is a valid answer in a curated list), " +
    "familiarity (1 to 10, where 10 means almost everyone would type it). " +
    "Check EVERY condition in the prompt for each answer; drop any answer that fails one " +
    "(for example 'living person' excludes things donated only after death). " +
    "Only include answers that appear in standard reference sources (Wikipedia, encyclopedias, dictionaries). " +
    "Never invent names. If you are not sure an answer really exists or fits, either leave it out or give pAccepted below 0.5.";

  const payload = {
    systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
    contents: [{ role: "user", parts: [{ text: userMessage }] }],
    generationConfig: {
      temperature: 0.7,
      maxOutputTokens: 900,
      responseMimeType: "application/json",
    },
  };

  let results = await runAttempt(url, apiKey, payload, "run 1");
  if (results.length === 0) {
    results = await runAttempt(url, apiKey, payload, "retry");
  }
  return results;
}
