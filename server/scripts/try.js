// Smoke-test script: sends three sample Krillion prompts to POST /answer.

const URL = "http://localhost:8000/answer";

const PROMPTS = [
  "Name a living reptile",
  "Name something from the human body that a living person can donate to another person",
  "Name a series with at least three movies (1000+ imdb votes)",
];

for (let i = 0; i < PROMPTS.length; i++) {
  const text = PROMPTS[i];
  const res = await fetch(URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      game: "krillion",
      family: "rarity-trivia",
      direction: "rare",
      prompt: { index: i + 1, total: PROMPTS.length, text },
    }),
  });

  const data = await res.json();
  console.log(`\n=== [${i + 1}/${PROMPTS.length}] ${text} ===`);
  if (!res.ok) {
    console.error(`HTTP ${res.status}:`, data);
    continue;
  }
  console.log("best:", data.best);
  console.log("backups:", data.backups);
  console.log("timings:", data.timingMs, "cached:", data.cached);
}
