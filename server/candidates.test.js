// Unit tests for candidates.js & /answer: v4 steering, backoff failover, degraded 200 fallback, and refresh cache bypass.

import test from "node:test";
import assert from "node:assert/strict";
import {
  PROMPT_VERSION,
  cacheKey,
  buildUserMessage,
  resolveModelChain,
  generateWithMeta,
} from "./candidates.js";
import { app } from "./index.js";
import { db } from "./cache.js";

test("PROMPT_VERSION is v4 and cacheKey isolates games by family and direction", () => {
  assert.equal(PROMPT_VERSION, "v4");
  const k1 = cacheKey("rarity-trivia", "Name a treaty?");
  const k2 = cacheKey("mun-trivia", "Name a treaty?");
  const k3 = cacheKey("common-survey", "Name a treaty?", "common");
  const k4 = cacheKey("rarity-trivia", "Name a treaty?", "common");
  assert.equal(k1, "v4|rarity-trivia|name a treaty");
  assert.equal(k2, "v4|mun-trivia|name a treaty");
  assert.equal(k3, "v4|common-survey|name a treaty|common");
  assert.equal(k4, "v4|rarity-trivia|name a treaty|common");
  assert.notEqual(k1, k2);
  assert.notEqual(k1, k4);
  assert.notEqual(k3, k4);
});

test("buildUserMessage steers v4 families (mun-trivia, rarity-trivia, geo-trivia, common-survey)", () => {
  const munMsg = buildUserMessage("Name a UN treaty", "mun-trivia");
  const geoMsg = buildUserMessage("Name a strait", "geo-trivia");
  const rareMsg = buildUserMessage("Name a pasta sauce", "rarity-trivia");
  const commonMsg = buildUserMessage("Name something in your pocket", "common-survey");

  assert.match(munMsg, /Give 24 different valid answers/);
  assert.match(munMsg, /MUNillion/i);
  assert.match(munMsg, /United Nations/i);

  assert.match(geoMsg, /territories/i);
  assert.match(geoMsg, /dependencies/i);

  assert.match(rareMsg, /concise, canonical singular or proper names/i);
  assert.doesNotMatch(rareMsg, /MUNillion/i);

  assert.match(commonMsg, /Noillirk/i);
  assert.match(commonMsg, /MOST COMMON answers score highest/i);
  assert.match(commonMsg, /keys/i);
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

test("generateWithMeta applies backoff on HTTP 503, fails over to 200, and strips refusal text", async () => {
  const origFetch = globalThis.fetch;
  const origKey = process.env.GEMINI_API_KEY;
  const origModel = process.env.GEMINI_MODEL;
  const origFallbacks = process.env.GEMINI_FALLBACK_MODELS;

  const calledUrls = [];
  const sleeps = [];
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
                    { answer: "I cannot provide obscure answers", pAccepted: 0.9, familiarity: 2 },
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
    const out = await generateWithMeta("Name a pasta sauce", {
      family: "rarity-trivia",
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
    });
    assert.equal(calledUrls.length, 2);
    assert.equal(sleeps.length, 1);
    assert.ok(sleeps[0] >= 180);
    assert.equal(out.model, "gemini-2.5-flash-lite");
    assert.equal(out.candidates.length, 2);
    assert.equal(out.candidates[0].answer, "Puttanesca");
    assert.equal(out.candidates[1].answer, "Amatriciana");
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

test("generateWithMeta returns descriptive 503 error when all models fail", async () => {
  const origFetch = globalThis.fetch;
  const origKey = process.env.GEMINI_API_KEY;
  const origModel = process.env.GEMINI_MODEL;
  const origFallbacks = process.env.GEMINI_FALLBACK_MODELS;

  process.env.GEMINI_API_KEY = "test-key";
  process.env.GEMINI_MODEL = "model-a";
  process.env.GEMINI_FALLBACK_MODELS = "model-b";

  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: { message: "Overloaded" } }), {
      status: 503,
      headers: { "Content-Type": "application/json" },
    });

  try {
    const res = await generateWithMeta("Name a living reptile", {
      family: "rarity-trivia",
      sleepFn: async () => {},
    });
    assert.equal(res.candidates.length, 0);
    assert.equal(res.status, 503);
    assert.match(res.error, /All Gemini models unavailable \(503\)/);
    assert.match(res.error, /model-a: 503/);
    assert.match(res.error, /model-b: 503/);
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

test("POST /answer returns HTTP 200 degraded fallback (not 502) when all Gemini models fail", async () => {
  const origFetch = globalThis.fetch;
  const origKey = process.env.GEMINI_API_KEY;
  const origModel = process.env.GEMINI_MODEL;
  const origFallbacks = process.env.GEMINI_FALLBACK_MODELS;

  process.env.GEMINI_API_KEY = "test-key";
  process.env.GEMINI_MODEL = "down-model-1";
  process.env.GEMINI_FALLBACK_MODELS = "down-model-2";

  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address();

  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("http://127.0.0.1:")) {
      return origFetch(url, init);
    }
    return new Response(JSON.stringify({ error: { message: "Overloaded" } }), {
      status: 503,
      headers: { "Content-Type": "application/json" },
    });
  };

  try {
    const res = await fetch(`http://127.0.0.1:${port}/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        game: "cosmillion",
        family: "rarity-trivia",
        prompt: { text: "Name a pasta sauce unique v4 fallback check" },
      }),
    });
    const data = await res.json();
    assert.equal(res.status, 200);
    assert.equal(data.degraded, true);
    assert.equal(data.warning, "LLM overloaded — showing fallback suggestions");
    assert.equal(data.cached, false);
    assert.ok(data.best?.answer);
    assert.ok(Array.isArray(data.backups) && data.backups.length >= 1);
  } finally {
    globalThis.fetch = origFetch;
    await new Promise((resolve) => server.close(resolve));
    if (origKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = origKey;
    if (origModel === undefined) delete process.env.GEMINI_MODEL;
    else process.env.GEMINI_MODEL = origModel;
    if (origFallbacks === undefined) delete process.env.GEMINI_FALLBACK_MODELS;
    else process.env.GEMINI_FALLBACK_MODELS = origFallbacks;
  }
});

test("POST /answer refresh:true bypasses cache and overwrites cached entry", async () => {
  const origFetch = globalThis.fetch;
  const origKey = process.env.GEMINI_API_KEY;
  const origModel = process.env.GEMINI_MODEL;
  const origFallbacks = process.env.GEMINI_FALLBACK_MODELS;

  const promptText = "Name a pasta sauce refresh test unique";
  const key = cacheKey("rarity-trivia", promptText, "rare");
  let llmCalls = 0;

  process.env.GEMINI_API_KEY = "test-key";
  process.env.GEMINI_MODEL = "refresh-model";
  process.env.GEMINI_FALLBACK_MODELS = "";

  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address();

  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("http://127.0.0.1:")) {
      return origFetch(url, init);
    }
    llmCalls += 1;
    const answer = llmCalls === 1 ? "Amatriciana" : "Puttanesca";
    return new Response(
      JSON.stringify({
        usageMetadata: { promptTokenCount: 50, candidatesTokenCount: 20, thoughtsTokenCount: 0 },
        candidates: [
          {
            content: {
              parts: [{ text: JSON.stringify([{ answer, pAccepted: 0.9, familiarity: 2 }]) }],
            },
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  };

  try {
    // 1. Cold miss -> populates cache with Amatriciana
    const r1 = await fetch(`http://127.0.0.1:${port}/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ family: "rarity-trivia", prompt: { text: promptText } }),
    });
    const d1 = await r1.json();
    assert.equal(r1.status, 200);
    assert.equal(d1.cached, false);
    assert.equal(d1.best.answer, "Amatriciana");
    assert.equal(llmCalls, 1);

    // 2. Normal repeat -> cache hit (no extra LLM call)
    const r2 = await fetch(`http://127.0.0.1:${port}/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ family: "rarity-trivia", prompt: { text: promptText } }),
    });
    const d2 = await r2.json();
    assert.equal(d2.cached, true);
    assert.equal(d2.best.answer, "Amatriciana");
    assert.equal(llmCalls, 1);

    // 3. refresh:true -> bypasses cache and overwrites with Puttanesca
    const r3 = await fetch(`http://127.0.0.1:${port}/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ family: "rarity-trivia", refresh: true, prompt: { text: promptText } }),
    });
    const d3 = await r3.json();
    assert.equal(r3.status, 200);
    assert.equal(d3.cached, false);
    assert.equal(d3.best.answer, "Puttanesca");
    assert.equal(llmCalls, 2);

    // 4. Subsequent normal read returns the newly refreshed entry
    const r4 = await fetch(`http://127.0.0.1:${port}/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ family: "rarity-trivia", prompt: { text: promptText } }),
    });
    const d4 = await r4.json();
    assert.equal(d4.cached, true);
    assert.equal(d4.best.answer, "Puttanesca");
    assert.equal(llmCalls, 2);
  } finally {
    db.run("DELETE FROM answers WHERE key = ?", [key]);
    globalThis.fetch = origFetch;
    await new Promise((resolve) => server.close(resolve));
    if (origKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = origKey;
    if (origModel === undefined) delete process.env.GEMINI_MODEL;
    else process.env.GEMINI_MODEL = origModel;
    if (origFallbacks === undefined) delete process.env.GEMINI_FALLBACK_MODELS;
    else process.env.GEMINI_FALLBACK_MODELS = origFallbacks;
  }
});
