// In-memory TTL cache. Nothing is persisted: restart the server and everything is
// fetched fresh. Concurrent requests for the same key share one upstream call, and if a
// refresh fails we serve the last good value (marked stale) instead of an error.
// `force` reloads before the TTL runs out, keeping the current value if that reload fails.

export function createCache(ttlMs) {
  const entries = new Map(); // key -> { value, at }
  const inflight = new Map(); // key -> Promise

  async function get(key, loader, { force = false } = {}) {
    const hit = entries.get(key);
    if (!force && hit && Date.now() - hit.at < ttlMs) return { value: hit.value, at: hit.at, stale: false };

    if (!inflight.has(key)) {
      inflight.set(
        key,
        loader()
          .then((value) => {
            const at = Date.now();
            entries.set(key, { value, at });
            return { value, at, stale: false };
          })
          .catch((err) => {
            if (hit) return { value: hit.value, at: hit.at, stale: true, error: err.message };
            throw err;
          })
          .finally(() => inflight.delete(key)),
      );
    }
    return inflight.get(key);
  }

  return { get, clear: () => entries.clear() };
}
