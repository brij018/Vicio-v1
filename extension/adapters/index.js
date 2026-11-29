// Adapter registry: returns the first registered adapter that matches a given URL.

// NOTE: This file is loaded after all adapters/krillion.js (and any future adapters)
// have already pushed themselves onto window.__vicioAdapters, because manifest.json
// lists them in that order.

function getAdapter(url) {
  const adapters = window.__vicioAdapters || [];
  for (const adapter of adapters) {
    if (adapter.matches(url)) return adapter;
  }
  return null;
}

// Expose on window so DevTools / other scripts can inspect the registry.
window.__vicioGetAdapter = getAdapter;
