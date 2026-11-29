// Cache stub: will store and retrieve past prompt→answer results in SQLite.

/**
 * @param {string} prompt - The krillion.io question text.
 * @returns {string[] | null} Cached candidates, or null if not found.
 */
export function getFromCache(prompt) {
  // TODO: implement SQLite-backed cache lookup
  return null;
}

/**
 * @param {string} prompt - The krillion.io question text.
 * @param {string[]} candidates - Candidates to store.
 */
export function saveToCache(prompt, candidates) {
  // TODO: implement SQLite-backed cache write
}
