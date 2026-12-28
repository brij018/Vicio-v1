// SQLite cache backed by sql.js with debounced persistence to data/vicio.db.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import initSqlJs from "sql.js";

const DB_PATH = fileURLToPath(new URL("../data/vicio.db", import.meta.url));
const SQL = await initSqlJs();

const db = fs.existsSync(DB_PATH)
  ? new SQL.Database(fs.readFileSync(DB_PATH))
  : new SQL.Database();

db.run(
  "CREATE TABLE IF NOT EXISTS answers (key TEXT PRIMARY KEY, family TEXT, payload TEXT, created_at INTEGER)"
);

let dirty = false;
let flushTimer = null;

/** Write the in-memory SQLite database to disk if there are pending changes. */
export function flush() {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (!dirty) return;
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  fs.writeFileSync(DB_PATH, Buffer.from(db.export()));
  dirty = false;
}

function scheduleFlush() {
  dirty = true;
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = null;
    flush();
  }, 1000);
  if (typeof flushTimer.unref === "function") flushTimer.unref();
}

export { db, scheduleFlush, DB_PATH };

process.once("SIGINT", () => {
  flush();
  process.exit(0);
});

/**
 * Retrieve a cached payload object by key, or null on miss.
 * @param {string} key
 * @returns {object | null}
 */
export function get(key) {
  const stmt = db.prepare("SELECT payload FROM answers WHERE key = ?");
  stmt.bind([key]);
  const hasRow = stmt.step();
  const row = hasRow ? stmt.getAsObject() : null;
  stmt.free();
  if (!row?.payload) return null;
  try {
    return JSON.parse(row.payload);
  } catch {
    return null;
  }
}

/**
 * Store a payload object under key and schedule a debounced disk write.
 * @param {string} key
 * @param {string} family
 * @param {object} payloadObject
 */
export function set(key, family, payloadObject) {
  db.run(
    "INSERT OR REPLACE INTO answers (key, family, payload, created_at) VALUES (?, ?, ?, ?)",
    [key, family, JSON.stringify(payloadObject), Date.now()]
  );
  scheduleFlush();
}
