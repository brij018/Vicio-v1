// Adapter registry: resolves the highest-priority registered adapter matching a URL.

// Most-specific matches (path-scoped like munillion) are evaluated before general domains,
// and the optional "generic" fallback is always evaluated last.
const PRIORITY_ORDER = [
  "munillion",
  "noillirk",
  "wordle",
  "wordle-unlimited",
  "poople",
  "krillion",
  "cosmillion",
  "quizzara",
  "generic",
];

function adapterPriority(adapter) {
  const idx = PRIORITY_ORDER.indexOf(adapter?.id);
  return idx === -1 ? PRIORITY_ORDER.length - 1 : idx;
}

function getAdapter(url) {
  const adapters = [...(window.__vicioAdapters || [])].sort(
    (a, b) => adapterPriority(a) - adapterPriority(b)
  );
  for (const adapter of adapters) {
    if (adapter && typeof adapter.matches === "function" && adapter.matches(url)) {
      return adapter;
    }
  }
  return null;
}

// Expose on window so DevTools / content scripts can inspect the registry.
window.__vicioGetAdapter = getAdapter;
