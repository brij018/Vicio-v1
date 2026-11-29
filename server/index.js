// Express server entry point: health check and future game-answer routes.

import "dotenv/config";
import express from "express";
import cors from "cors";

const app = express();
const PORT = process.env.PORT || 8000;

app.use(cors());
app.use(express.json());

// Health check — used by the extension background service worker to verify connectivity.
app.get("/health", (_req, res) => {
  res.json({ ok: true, name: "Vicio", time: new Date().toISOString() });
});

app.listen(PORT, () => {
  console.log(`[Vicio] server running at http://localhost:${PORT}`);
});
