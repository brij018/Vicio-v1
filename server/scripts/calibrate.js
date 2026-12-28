// Dry-run calibration report: reads live outcomes from data/vicio.db and compares against config.js.

import fs from "node:fs";
import { fileURLToPath } from "node:url";
import initSqlJs from "sql.js";
import { formatCalibrationReport } from "../outcomes.js";

const DB_PATH = fileURLToPath(new URL("../../data/vicio.db", import.meta.url));

function parseMinSamples(argv) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--min-samples" && argv[i + 1] !== undefined) {
      const n = Number(argv[i + 1]);
      if (Number.isFinite(n) && n >= 1) return Math.floor(n);
    }
    if (arg.startsWith("--min-samples=")) {
      const n = Number(arg.split("=")[1]);
      if (Number.isFinite(n) && n >= 1) return Math.floor(n);
    }
  }
  return 10;
}

async function main() {
  const minSamples = parseMinSamples(process.argv.slice(2));

  if (!fs.existsSync(DB_PATH)) {
    console.log(formatCalibrationReport([], { minSamples }));
    return;
  }

  const SQL = await initSqlJs();
  const db = new SQL.Database(fs.readFileSync(DB_PATH));

  // Gracefully handle DBs created before the `outcomes` table existed.
  const tableCheck = db.exec(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='outcomes'"
  );
  if (!tableCheck.length || !tableCheck[0].values.length) {
    console.log(formatCalibrationReport([], { minSamples }));
    return;
  }

  const stmt = db.prepare("SELECT * FROM outcomes ORDER BY ts DESC");
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();

  console.log(formatCalibrationReport(rows, { minSamples }));
}

main();
