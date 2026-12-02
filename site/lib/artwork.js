// Album artwork lookup through Spotify's public oEmbed endpoint, used only when
// a song has no saved `spotify.artwork`. Results are cached per track id and
// at most `concurrency` requests run at once.

const TRACK_ID = /^[A-Za-z0-9]{22}$/;

export function oembedUrl(trackId) {
  return `https://open.spotify.com/oembed?url=${encodeURIComponent(`https://open.spotify.com/track/${trackId}`)}`;
}

export function createArtworkLoader({
  fetch: fetchImpl = globalThis.fetch?.bind(globalThis),
  concurrency = 4
} = {}) {
  const cache = new Map();
  const queue = [];
  let active = 0;

  function pump() {
    while (active < concurrency && queue.length) {
      const job = queue.shift();
      active += 1;
      job().finally(() => {
        active -= 1;
        pump();
      });
    }
  }

  async function lookup(trackId) {
    try {
      const response = await fetchImpl(oembedUrl(trackId));
      if (!response.ok) return "";
      const body = await response.json().catch(() => ({}));
      const url = String(body?.thumbnail_url || "").trim();
      return /^https:\/\//.test(url) ? url : "";
    } catch {
      return "";
    }
  }

  /** Resolves to an https image URL, or "" when none is available. */
  function load(trackId) {
    if (!TRACK_ID.test(String(trackId || ""))) return Promise.resolve("");
    if (!cache.has(trackId)) {
      cache.set(trackId, new Promise((resolve) => {
        queue.push(() => lookup(trackId).then(resolve));
        pump();
      }));
    }
    return cache.get(trackId);
  }

  return { load, get pending() { return queue.length + active; } };
}
