// Unit tests for candidates.js: cache-key family separation and mun-trivia steering.

import test from "node:test";
import assert from "node:assert/strict";
import {
  PROMPT_VERSION,
  cacheKey,
  buildUserMessage,
  resolveModelChain,
  generate,
} from "./candidates.js";

test("cacheKey isolates games with different families for identical prompts", () => {
  const k1 = cacheKey("rarity-trivia", "Name a treaty?");
  const k2 = cacheKey("mun-trivia", "Name a treaty?");
  assert.equal(k1, `${PROMPT_VERSION}|rarity-trivia|name a treaty`);
  assert.equal(k2, `${PROMPT_VERSION}|mun-trivia|name a treaty`);
  assert.notEqual(k1, k2);
});

test("buildUserMessage steers mun-trivia toward UN/MUN terminology", () => {
  const munMsg = buildUserMessage("Name a UN treaty", "mun-trivia");
  const generalMsg = buildUserMessage("Name a living reptile", "rarity-trivia");
  assert.match(munMsg, /United Nations/i);
  assert.match(munMsg, /Model UN/i);
  assert.doesNotMatch(generalMsg, /Model UN/i);
});

test("resolveModelChain deduplicates primary against fallbacks", () => {
  assert.deepEqual(
    resolveModelChain("gemini-3.5-flash-lite", "gemini-2.5-flash-lite, gemini-2.5-flash"),
    ["gemini-3.5-flash-lite", "gemini-2.5-flash-lite", "gemini-2.5-flash"]
  );
  assert.deepEqual(
    resolveModelChain("gemini-2.5-flash-lite", "gemini-2.5-flash-lite, gemini-2.5-flash, gemini-2.5-flash"),
    ["gemini-2.5-flash-lite", "gemini-2.5-flash"]
  );
});

test("generate fails over immediately on primary HTTP 503 to fallback 200", async () => {
  const origFetch = globalThis.fetch;
  const origKey = process.env.GEMINI_API_KEY;
  const origModel = process.env.GEMINI_MODEL;
  const origFallbacks = process.env.GEMINI_FALLBACK_MODELS;

  const calledUrls = [];
  process.env.GEMINI_API_KEY = "test-key";
  process.env.GEMINI_MODEL = "gemini-3.5-flash-lite";
  process.env.GEMINI_FALLBACK_MODELS = "gemini-2.5-flash-lite,gemini-2.5-flash";

  globalThis.fetch = async (url) => {
    calledUrls.push(url);
    if (url.includes("gemini-3.5-flash-lite")) {
      return new Response(JSON.stringify({ error: { message: "Overloaded" } }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("gemini-2.5-flash-lite")) {
      const payload = {
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50, thoughtsTokenCount: 0 },
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify([
                    { answer: "Puttanesca", pAccepted: 0.9, familiarity: 4 },
                    { answer: "Amatriciana", pAccepted: 0.85, familiarity: 3 },
                  ]),
                },
              ],
            },
          },
        ],
      };
      return new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    throw new Error(`Unexpected model call: ${url}`);
  };

  try {
    const out = await generate("Name a pasta sauce", { family: "rarity-trivia" });
    assert.equal(calledUrls.length, 2);
    assert.match(calledUrls[0], /gemini-3\.5-flash-lite:generateContent/);
    assert.match(calledUrls[1], /gemini-2\.5-flash-lite:generateContent/);
    assert.equal(out.length, 2);
    assert.equal(out[0].answer, "Puttanesca");
    assert.equal(out[1].answer, "Amatriciana");
  } finally {
    globalThis.fetch = origFetch;
    if (origKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = origKey;
    if (origModel === undefined) delete process.env.GEMINI_MODEL;
    else process.env.GEMINI_MODEL = origModel;
    if (origFallbacks === undefined) delete process.env.GEMINI_FALLBACK_MODELS;
    else process.env.GEMINI_FALLBACK_MODELS = origFallbacks;
  }
});
