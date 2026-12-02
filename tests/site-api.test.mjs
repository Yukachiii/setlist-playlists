import test from "node:test";
import assert from "node:assert/strict";
import { createApiClient, isSoundiizShareUrl, isSpotifyPlaylistUrl } from "../site/lib/api.js";

const BASE = "https://setlist-playlists-api.ew-project.workers.dev";
const REQUEST = { eventPath: "hasunosora/hasunosora-6th-live.json", performanceId: "hasunosora-6th-live-day-1" };

function reply(status, body, headers = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => headers[name] ?? null },
    json: async () => body
  };
}

function fakeFetch(responses) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next;
  };
  fn.calls = calls;
  return fn;
}

test("URL validators", () => {
  assert.ok(isSpotifyPlaylistUrl("https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M"));
  assert.ok(isSpotifyPlaylistUrl("https://open.spotify.com/playlist/abc?si=1"));
  assert.ok(!isSpotifyPlaylistUrl("https://open.spotify.com/track/abc"));
  assert.ok(!isSpotifyPlaylistUrl("javascript:alert(1)//https://open.spotify.com/playlist/a"));
  assert.ok(isSoundiizShareUrl("https://soundiiz.com/go/import-playlist/AbC_12-x"));
  assert.ok(!isSoundiizShareUrl("https://evil.example/go/import-playlist/x"));
});

test("requestPlaylist posts eventPath and performanceId", async () => {
  const fetch = fakeFetch([reply(200, { ok: true, created: true, playlistUrl: "https://open.spotify.com/playlist/abc", trackCount: 3 })]);
  const client = createApiClient({ baseUrl: `${BASE}/`, fetch });
  const result = await client.requestPlaylist(REQUEST);
  assert.equal(result.trackCount, 3);
  assert.equal(fetch.calls[0].url, `${BASE}/v1/playlists`);
  assert.equal(fetch.calls[0].init.method, "POST");
  assert.deepEqual(fetch.calls[0].body, REQUEST);
});

test("requestPlaylist retries playlist_busy up to 3 times honoring Retry-After", async () => {
  const busy = () => reply(409, { ok: false, code: "playlist_busy", error: "busy" }, { "Retry-After": "2" });
  const fetch = fakeFetch([busy(), busy(), busy(), reply(200, { ok: true, playlistUrl: "https://open.spotify.com/playlist/x" })]);
  const sleeps = [];
  const client = createApiClient({ baseUrl: BASE, fetch, sleep: async (ms) => { sleeps.push(ms); } });
  await client.requestPlaylist(REQUEST);
  assert.equal(fetch.calls.length, 4);
  assert.deepEqual(sleeps, [2000, 2000, 2000]);
});

test("requestPlaylist gives up after 3 retries", async () => {
  const busy = () => reply(409, { ok: false, code: "playlist_busy", error: "混み合っています" });
  const fetch = fakeFetch([busy(), busy(), busy(), busy()]);
  const sleeps = [];
  const client = createApiClient({ baseUrl: BASE, fetch, sleep: async (ms) => { sleeps.push(ms); } });
  await assert.rejects(client.requestPlaylist(REQUEST), (error) => {
    assert.equal(error.code, "playlist_busy");
    assert.match(error.message, /混み合っています/);
    return true;
  });
  assert.equal(fetch.calls.length, 4);
  assert.deepEqual(sleeps, [3000, 3000, 3000]);
});

test("requestPlaylist surfaces Worker errors and rejects bad playlist URLs", async () => {
  const client = createApiClient({
    baseUrl: BASE,
    fetch: fakeFetch([reply(404, { ok: false, code: "event_not_found", error: "公演が見つかりません。" })])
  });
  await assert.rejects(client.requestPlaylist(REQUEST), /公演が見つかりません。 \[event_not_found\]/);

  const bad = createApiClient({
    baseUrl: BASE,
    fetch: fakeFetch([reply(200, { ok: true, playlistUrl: "https://evil.example/playlist/x" })])
  });
  await assert.rejects(bad.requestPlaylist(REQUEST), (error) => error.code === "invalid_response");
});

test("network failure becomes a friendly error", async () => {
  const client = createApiClient({ baseUrl: BASE, fetch: fakeFetch([new TypeError("Failed to fetch")]) });
  await assert.rejects(client.requestPlaylist(REQUEST), (error) => error.code === "network_error");
});

test("requests are validated before any fetch", async () => {
  const fetch = fakeFetch([]);
  const client = createApiClient({ baseUrl: BASE, fetch });
  await assert.rejects(client.requestPlaylist({ eventPath: "../x.json", performanceId: "p" }), /invalid_event_path/);
  await assert.rejects(client.requestPlaylist({ eventPath: "a/b.json", performanceId: "" }), /invalid_performance/);
  const unconfigured = createApiClient({ baseUrl: "", fetch });
  assert.equal(unconfigured.configured, false);
  await assert.rejects(unconfigured.requestPlaylist(REQUEST), /not_configured/);
  assert.equal(createApiClient({ baseUrl: "http://127.0.0.1:8787" }).configured, true);
  assert.equal(createApiClient({ baseUrl: "http://example.com" }).configured, false);
  assert.equal(fetch.calls.length, 0);
});

test("requestSoundiizTransfer posts and validates the share URL", async () => {
  const fetch = fakeFetch([
    reply(200, { ok: true, shareUrl: "https://soundiiz.com/go/import-playlist/abc123", expiresAt: "2026-12-03T00:00:00Z", trackCount: 4 }),
    reply(200, { ok: true, shareUrl: "https://example.com/x" }),
    reply(502, { ok: false, code: "soundiiz_failed", error: "失敗しました" })
  ]);
  const client = createApiClient({ baseUrl: BASE, fetch });
  const result = await client.requestSoundiizTransfer(REQUEST);
  assert.equal(result.trackCount, 4);
  assert.equal(fetch.calls[0].url, `${BASE}/v1/transfers/soundiiz`);
  assert.deepEqual(fetch.calls[0].body, REQUEST);
  await assert.rejects(client.requestSoundiizTransfer(REQUEST), (error) => error.code === "invalid_response");
  await assert.rejects(client.requestSoundiizTransfer(REQUEST), /失敗しました \[soundiiz_failed\]/);
});
