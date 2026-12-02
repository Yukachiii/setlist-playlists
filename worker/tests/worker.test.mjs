import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { buildPlaylistSpec, handleRequest, playlistFingerprint, trackUri } from "../src/index.js";

const MIGRATION = new URL("../migrations/0001_shared_playlists.sql", import.meta.url);
const WRANGLER = new URL("../wrangler.toml", import.meta.url);

const ORIGIN = "https://example.github.io";
const DATA_BASE = "https://example.github.io/data/";
const EVENT_PATH = "hasunosora/example-live.json";
const PERFORMANCE_ID = "example-live-day-1";
const KEY = `example-live:${PERFORMANCE_ID}`;
const NAME = "Example Live — Day 1";

const id = (n) => `track${String(n).padStart(17, "0")}`; // 22 characters
const uri = (n) => `spotify:track:${id(n)}`;

// ---------------------------------------------------------------------------
// Event documents

/** v1 format. `songs` are [trackNumber, title, artist]; null track = no Spotify. */
function v1Event({ songs = defaultSongs(), label = "Day 1" } = {}) {
  return {
    id: "example-live",
    title: "Example Live",
    series: ["hasunosora"],
    numbered: true,
    performances: [{
      id: PERFORMANCE_ID,
      label,
      date: "2026-05-02",
      setlist: songs.map(([n, title, artist], index) => ({
        marker: `M${String(index + 1).padStart(2, "0")}`,
        title,
        ...(artist ? { artist } : {}),
        ...(n === "unavailable" ? { spotify: "unavailable" }
          : n === null ? {}
          : { spotify: { id: id(n), title: `${title} (Spotify)`, artist: `${artist} (Spotify)` } })
      }))
    }]
  };
}

function defaultSongs() {
  return [
    [1, "First Song", "First Group"],
    [1, "First Song", "First Group"],
    ["unavailable", "Unavailable Song", "Someone"],
    [null, "Unmatched Song", "Someone"],
    [2, "Second Song", "Second Solo"]
  ];
}

/** The same performance in the old v0.3 format. */
function v03Event() {
  const song = (fields) => ({ type: "song", ...fields });
  return {
    id: "example-live",
    title: "Example Live",
    performances: [{
      id: PERFORMANCE_ID,
      label: "Day 1",
      setlist: [
        song({
          marker: "M01",
          recording: { baseTitle: "First Song", displayTitle: "First Song" },
          artistHint: "First Group",
          spotifyMatchPolicy: "exact",
          spotify: { status: "matched", trackId: id(1), uri: uri(1), matchedTitle: "First Song (Spotify)", matchedArtist: "First Group (Spotify)" }
        }),
        { type: "mc", marker: "MC1" },
        song({
          marker: "M02",
          recording: { baseTitle: "First Song", displayTitle: "First Song" },
          artistHint: "First Group",
          spotifyMatchPolicy: "original_fallback",
          spotify: { status: "matched", uri: uri(1) }
        }),
        song({
          marker: "M03",
          recording: { displayTitle: "Unavailable Song" },
          spotifyMatchPolicy: "unavailable",
          spotify: { status: "matched", uri: uri(9) }
        }),
        song({
          marker: "M04",
          recording: { displayTitle: "Skipped Song" },
          spotify: { status: "skipped", uri: uri(8) }
        }),
        song({
          marker: "M05",
          recording: { displayTitle: "Unmatched Song" },
          spotify: { status: "unmatched" }
        }),
        song({
          marker: "M06",
          recording: { baseTitle: "Second Song" },
          artistHint: "Second Solo",
          spotify: { status: "matched", uri: uri(2) }
        })
      ]
    }]
  };
}

// ---------------------------------------------------------------------------
// Fakes

/** D1 on top of Node's built-in in-memory SQLite, created from the real migration. */
class FakeD1 {
  constructor() {
    this.sqlite = new DatabaseSync(":memory:");
    this.sqlite.exec(readFileSync(MIGRATION, "utf8"));
  }

  prepare(sql) {
    const sqlite = this.sqlite;
    const statement = (args) => ({
      bind: (...values) => statement(values),
      first: async () => {
        const row = sqlite.prepare(sql).get(...args);
        return row ? { ...row } : null;
      },
      run: async () => {
        const result = sqlite.prepare(sql).run(...args);
        return { success: true, meta: { changes: Number(result.changes) } };
      }
    });
    return statement([]);
  }

  row(key = KEY) {
    const row = this.sqlite.prepare("SELECT * FROM shared_playlists WHERE playlist_key = ?").get(key);
    return row ? { ...row } : null;
  }

  insert(fields) {
    const now = new Date().toISOString();
    const row = {
      playlist_key: KEY,
      event_path: EVENT_PATH,
      event_id: "example-live",
      performance_id: PERFORMANCE_ID,
      playlist_name: NAME,
      playlist_id: null,
      playlist_url: null,
      track_fingerprint: "",
      track_count: 0,
      status: "ready",
      error: null,
      created_at: now,
      updated_at: now,
      ...fields
    };
    const columns = Object.keys(row);
    this.sqlite.prepare(
      `INSERT INTO shared_playlists (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`
    ).run(...Object.values(row));
  }
}

const jsonResponse = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

/**
 * Fake upstreams: the public data host, Spotify (with real playlist state) and Soundiiz.
 * `fail` maps "METHOD url-suffix" to a status (or {status, times, headers}) to return instead.
 */
function fakeUpstreams({ events = { [EVENT_PATH]: v1Event() }, playlists = {}, fail = {}, soundiiz } = {}) {
  const calls = [];
  const state = { playlists: structuredClone(playlists), nextId: 1 };
  const failures = Object.fromEntries(Object.entries(fail).map(([route, value]) =>
    [route, typeof value === "number" ? { status: value, times: Infinity } : { times: Infinity, ...value }]
  ));

  async function fetchImpl(input, init = {}) {
    const url = String(input);
    const method = init.method || "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    calls.push({ method, url, body, init });

    for (const [route, failure] of Object.entries(failures)) {
      const [routeMethod, suffix] = route.split(" ");
      if (method === routeMethod && url.endsWith(suffix) && failure.times > 0) {
        failure.times -= 1;
        return jsonResponse({ error: { status: failure.status, message: "upstream says no" } }, failure.status, failure.headers);
      }
    }

    if (url.startsWith(DATA_BASE)) {
      const document = events[url.slice(DATA_BASE.length)];
      return document ? jsonResponse(document) : new Response("Not Found", { status: 404 });
    }
    if (url === "https://accounts.spotify.com/api/token") {
      return jsonResponse({ access_token: "access-token", token_type: "Bearer" });
    }
    if (url === "https://api.spotify.com/v1/me/playlists" && method === "POST") {
      const playlistId = `created${state.nextId++}`;
      state.playlists[playlistId] = { name: body.name, public: body.public, description: body.description, uris: [] };
      return jsonResponse({ id: playlistId, external_urls: { spotify: `https://open.spotify.com/playlist/${playlistId}` } }, 201);
    }
    const match = url.match(/^https:\/\/api\.spotify\.com\/v1\/playlists\/([^/]+)(\/items)?$/);
    if (match) {
      const playlist = state.playlists[match[1]];
      if (!playlist) return jsonResponse({ error: { status: 404, message: "Not found" } }, 404);
      if (!match[2] && method === "PUT") {
        Object.assign(playlist, { name: body.name, public: body.public, description: body.description });
        return new Response(null, { status: 200 });
      }
      if (match[2] && method === "PUT") {
        playlist.uris = [...body.uris];
        return jsonResponse({ snapshot_id: "s" });
      }
      if (match[2] && method === "POST") {
        assert.ok(body.uris.length <= 100, "Spotify accepts at most 100 items per request");
        playlist.uris.push(...body.uris);
        return jsonResponse({ snapshot_id: "s" }, 201);
      }
    }
    if (url === "https://soundiiz.com/go/import-playlist" && method === "POST") {
      return soundiiz ? soundiiz(body) : jsonResponse({
        status: "success",
        nbTracks: body.tracklist.length,
        shareUrl: "https://soundiiz.com/go/import-playlist/0123456789abcdef",
        expiresAt: 1782220923
      });
    }
    throw new Error(`Unexpected fetch: ${method} ${url}`);
  }

  const spotifyCalls = () => calls.filter((call) => call.url.includes("spotify.com"));
  return { fetchImpl, calls, spotifyCalls, state };
}

function env(db = new FakeD1(), overrides = {}) {
  return {
    DB: db,
    ALLOWED_ORIGINS: `${ORIGIN},http://127.0.0.1:8767`,
    PUBLIC_DATA_BASE_URL: DATA_BASE,
    SPOTIFY_CLIENT_ID: "client-id",
    SPOTIFY_REFRESH_TOKEN: "refresh-token",
    ...overrides
  };
}

function post(path, body, { origin = ORIGIN, raw } = {}) {
  return new Request(`https://worker.example${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(origin ? { Origin: origin } : {}) },
    body: raw ?? JSON.stringify(body)
  });
}

const playlistRequest = (body = { eventPath: EVENT_PATH, performanceId: PERFORMANCE_ID }, options) =>
  post("/v1/playlists", body, options);
const soundiizRequest = (body = { eventPath: EVENT_PATH, performanceId: PERFORMANCE_ID }, options) =>
  post("/v1/transfers/soundiiz", body, options);

async function call(request, environment, upstreams) {
  const response = await handleRequest(request, environment, upstreams.fetchImpl);
  return { response, status: response.status, body: await response.json().catch(() => null) };
}

async function readyRow(db, spec, playlistId = "existing1") {
  db.insert({
    playlist_id: playlistId,
    playlist_url: `https://open.spotify.com/playlist/${playlistId}`,
    track_fingerprint: await playlistFingerprint(spec),
    track_count: spec.uris.length
  });
}

// ---------------------------------------------------------------------------
// Event formats

test("v1 items: usable when spotify.id is a 22-character track id and not unavailable", () => {
  assert.equal(trackUri({ title: "A", spotify: { id: id(1) } }), uri(1));
  assert.equal(trackUri({ title: "A", spotify: "unavailable" }), "");
  assert.equal(trackUri({ title: "A" }), "");
  assert.equal(trackUri({ title: "A", spotify: { id: "short" } }), "");
  assert.equal(trackUri({ title: "A", spotify: { id: `${id(1)}x` } }), "");
});

test("v0.3 items: usable when spotify.uri is valid and not marked unavailable or skipped", () => {
  assert.equal(trackUri({ type: "song", spotify: { status: "matched", uri: uri(1) } }), uri(1));
  assert.equal(trackUri({ type: "song", spotify: { status: "matched", trackId: id(3) } }), uri(3));
  assert.equal(trackUri({ type: "song", spotifyMatchPolicy: "unavailable", spotify: { uri: uri(1) } }), "");
  assert.equal(trackUri({ type: "song", spotify: { status: "unavailable", uri: uri(1) } }), "");
  assert.equal(trackUri({ type: "song", spotify: { status: "skipped", uri: uri(1) } }), "");
  assert.equal(trackUri({ type: "mc", spotify: { uri: uri(1) } }), "");
  assert.equal(trackUri({ type: "song", spotify: { uri: "spotify:album:0000000000000000000001" } }), "");
});

test("both formats give the same tracks, names and fingerprint for the same performance", async () => {
  const fromV1 = buildPlaylistSpec(v1Event(), EVENT_PATH, PERFORMANCE_ID);
  const fromV03 = buildPlaylistSpec(v03Event(), EVENT_PATH, PERFORMANCE_ID);
  assert.equal(fromV1.key, KEY);
  assert.equal(fromV1.name, NAME);
  assert.deepEqual(fromV1.uris, [uri(1), uri(1), uri(2)]);
  assert.deepEqual(fromV03.uris, fromV1.uris);
  assert.equal(fromV03.key, fromV1.key);
  assert.equal(fromV03.name, fromV1.name);
  assert.equal(await playlistFingerprint(fromV03), await playlistFingerprint(fromV1));
});

test("playlist name is '{event title} — {performance label}', at most 100 characters", () => {
  const event = v1Event({ label: "Bloom Stage（福岡公演） Day.1" });
  assert.equal(buildPlaylistSpec(event, EVENT_PATH, PERFORMANCE_ID).name, "Example Live — Bloom Stage（福岡公演） Day.1");
  event.title = "x".repeat(150);
  assert.equal(buildPlaylistSpec(event, EVENT_PATH, PERFORMANCE_ID).name.length, 100);
});

// ---------------------------------------------------------------------------
// POST /v1/playlists

test("creates a private playlist for a v1 event and stores it as ready", async () => {
  const db = new FakeD1();
  const upstreams = fakeUpstreams();
  const { status, body } = await call(playlistRequest(), env(db), upstreams);

  assert.equal(status, 201);
  assert.deepEqual(body, {
    ok: true,
    created: true,
    playlistUrl: "https://open.spotify.com/playlist/created1",
    trackCount: 3
  });
  assert.deepEqual(upstreams.state.playlists.created1, {
    name: NAME,
    public: false,
    description: "Setlist Playlistsで作成したライブセットリスト（共有用）",
    uris: [uri(1), uri(1), uri(2)]
  });

  const row = db.row();
  assert.equal(row.status, "ready");
  assert.equal(row.event_path, EVENT_PATH);
  assert.equal(row.event_id, "example-live");
  assert.equal(row.performance_id, PERFORMANCE_ID);
  assert.equal(row.playlist_name, NAME);
  assert.equal(row.playlist_id, "created1");
  assert.equal(row.playlist_url, "https://open.spotify.com/playlist/created1");
  assert.equal(row.track_count, 3);
  assert.equal(row.track_fingerprint, await playlistFingerprint(buildPlaylistSpec(v1Event(), EVENT_PATH, PERFORMANCE_ID)));

  const eventCall = upstreams.calls[0];
  assert.equal(eventCall.url, `${DATA_BASE}${EVENT_PATH}`);
  assert.deepEqual(eventCall.init.cf, { cacheEverything: true, cacheTtl: 300 });
  const tokenCall = upstreams.calls.find((c) => c.url.endsWith("/api/token"));
  assert.deepEqual(Object.fromEntries(tokenCall.body), {
    grant_type: "refresh_token",
    refresh_token: "refresh-token",
    client_id: "client-id"
  });
});

test("creates the same playlist from a v0.3 event", async () => {
  const db = new FakeD1();
  const upstreams = fakeUpstreams({ events: { [EVENT_PATH]: v03Event() } });
  const { status, body } = await call(playlistRequest(), env(db), upstreams);
  assert.equal(status, 201);
  assert.equal(body.trackCount, 3);
  assert.deepEqual(upstreams.state.playlists.created1.uris, [uri(1), uri(1), uri(2)]);
  assert.equal(db.row().status, "ready");
});

test("reuses a ready playlist without calling Spotify", async () => {
  const db = new FakeD1();
  await readyRow(db, buildPlaylistSpec(v1Event(), EVENT_PATH, PERFORMANCE_ID));
  const upstreams = fakeUpstreams();
  const { status, body } = await call(playlistRequest(), env(db), upstreams);

  assert.equal(status, 200);
  assert.deepEqual(body, {
    ok: true,
    created: false,
    playlistUrl: "https://open.spotify.com/playlist/existing1",
    trackCount: 3
  });
  assert.deepEqual(upstreams.calls.map((c) => c.url), [`${DATA_BASE}${EVENT_PATH}`]);
});

test("a row made from v0.3 data is reused once the same performance is served as v1", async () => {
  const db = new FakeD1();
  await call(playlistRequest(), env(db), fakeUpstreams({ events: { [EVENT_PATH]: v03Event() } }));
  const upstreams = fakeUpstreams({ events: { [EVENT_PATH]: v1Event() } });
  const { status, body } = await call(playlistRequest(), env(db), upstreams);
  assert.equal(status, 200);
  assert.equal(body.playlistUrl, "https://open.spotify.com/playlist/created1");
  assert.equal(upstreams.spotifyCalls().length, 0);
});

test("updates the existing playlist in place when the track order changes", async () => {
  const db = new FakeD1();
  const previous = buildPlaylistSpec(
    v1Event({ songs: [[2, "Second Song", "Second Solo"], [1, "First Song", "First Group"]] }),
    EVENT_PATH,
    PERFORMANCE_ID
  );
  await readyRow(db, previous);
  const upstreams = fakeUpstreams({
    playlists: { existing1: { name: NAME, public: false, description: "", uris: previous.uris } }
  });
  const { status, body } = await call(playlistRequest(), env(db), upstreams);

  assert.equal(status, 201);
  assert.deepEqual(body, {
    ok: true,
    created: false,
    playlistUrl: "https://open.spotify.com/playlist/existing1",
    trackCount: 3
  });
  assert.deepEqual(upstreams.state.playlists.existing1.uris, [uri(1), uri(1), uri(2)]);
  assert.equal(upstreams.spotifyCalls().some((c) => c.url.endsWith("/me/playlists")), false);
  const row = db.row();
  assert.equal(row.status, "ready");
  assert.equal(row.track_count, 3);
  assert.equal(row.track_fingerprint, await playlistFingerprint(buildPlaylistSpec(v1Event(), EVENT_PATH, PERFORMANCE_ID)));
});

test("a renamed performance renames the playlist too", async () => {
  const db = new FakeD1();
  await readyRow(db, buildPlaylistSpec(v1Event(), EVENT_PATH, PERFORMANCE_ID));
  const upstreams = fakeUpstreams({
    events: { [EVENT_PATH]: v1Event({ label: "Day.1" }) },
    playlists: { existing1: { name: NAME, public: false, description: "", uris: [] } }
  });
  const { status } = await call(playlistRequest(), env(db), upstreams);
  assert.equal(status, 201);
  assert.equal(upstreams.state.playlists.existing1.name, "Example Live — Day.1");
  assert.equal(db.row().playlist_name, "Example Live — Day.1");
});

test("long setlists are sent to Spotify in chunks of 100", async () => {
  const songs = Array.from({ length: 205 }, (_, index) => [index + 1, `Song ${index + 1}`, "Group"]);
  const db = new FakeD1();
  const upstreams = fakeUpstreams({ events: { [EVENT_PATH]: v1Event({ songs }) } });
  const { status, body } = await call(playlistRequest(), env(db), upstreams);
  assert.equal(status, 201);
  assert.equal(body.trackCount, 205);
  const adds = upstreams.spotifyCalls().filter((c) => c.url.endsWith("/items"));
  assert.deepEqual(adds.map((c) => [c.method, c.body.uris.length]), [["POST", 100], ["POST", 100], ["POST", 5]]);
  assert.deepEqual(upstreams.state.playlists.created1.uris, songs.map(([n]) => uri(n)));

  // Reorder: replace the first 100, then append the rest.
  const reversed = fakeUpstreams({
    events: { [EVENT_PATH]: v1Event({ songs: [...songs].reverse() }) },
    playlists: upstreams.state.playlists
  });
  await call(playlistRequest(), env(db), reversed);
  const replaces = reversed.spotifyCalls().filter((c) => c.url.endsWith("/items"));
  assert.deepEqual(replaces.map((c) => [c.method, c.body.uris.length]), [["PUT", 100], ["POST", 100], ["POST", 5]]);
  assert.deepEqual(reversed.state.playlists.created1.uris, [...songs].reverse().map(([n]) => uri(n)));
});

test("makes a new playlist when the stored one was deleted on Spotify", async () => {
  const db = new FakeD1();
  await readyRow(db, buildPlaylistSpec(v1Event({ label: "Old" }), EVENT_PATH, PERFORMANCE_ID), "deleted1");
  const upstreams = fakeUpstreams();
  const { status, body } = await call(playlistRequest(), env(db), upstreams);
  assert.equal(status, 201);
  assert.equal(body.created, true);
  assert.equal(body.playlistUrl, "https://open.spotify.com/playlist/created1");
  assert.equal(db.row().playlist_id, "created1");
});

test("a fresh 'creating' row answers 409 playlist_busy with Retry-After", async () => {
  const db = new FakeD1();
  db.insert({ status: "creating", updated_at: new Date(Date.now() - 60_000).toISOString() });
  const upstreams = fakeUpstreams();
  const { response, status, body } = await call(playlistRequest(), env(db), upstreams);
  assert.equal(status, 409);
  assert.equal(body.ok, false);
  assert.equal(body.code, "playlist_busy");
  assert.equal(response.headers.get("Retry-After"), "3");
  assert.equal(upstreams.spotifyCalls().length, 0);
  assert.equal(db.row().status, "creating");
});

test("a 'creating' row older than 5 minutes is taken over", async () => {
  const db = new FakeD1();
  db.insert({ status: "creating", updated_at: new Date(Date.now() - 10 * 60_000).toISOString() });
  const upstreams = fakeUpstreams();
  const { status, body } = await call(playlistRequest(), env(db), upstreams);
  assert.equal(status, 201);
  assert.equal(body.created, true);
  assert.equal(db.row().status, "ready");
});

test("a failed Spotify call marks the row failed, and the retry fills the playlist already made", async () => {
  const db = new FakeD1();
  const failing = fakeUpstreams({ fail: { "POST /items": 500 } });
  const first = await call(playlistRequest(), env(db), failing);
  assert.equal(first.status, 502);
  assert.equal(first.body.code, "spotify_error");
  assert.equal(db.row().status, "failed");
  assert.equal(db.row().playlist_id, "created1");

  const retry = fakeUpstreams({ playlists: failing.state.playlists });
  const second = await call(playlistRequest(), env(db), retry);
  assert.equal(second.status, 201);
  assert.equal(second.body.playlistUrl, "https://open.spotify.com/playlist/created1");
  assert.equal(retry.spotifyCalls().some((c) => c.url.endsWith("/me/playlists")), false);
  assert.deepEqual(retry.state.playlists.created1.uris, [uri(1), uri(1), uri(2)]);
  assert.equal(db.row().status, "ready");
});

test("Spotify rate limiting becomes 503 and passes Retry-After on", async () => {
  const db = new FakeD1();
  const upstreams = fakeUpstreams({ fail: { "POST /me/playlists": { status: 429, headers: { "Retry-After": "30" } } } });
  const { response, status, body } = await call(playlistRequest(), env(db), upstreams);
  assert.equal(status, 503);
  assert.equal(body.code, "spotify_error");
  assert.equal(response.headers.get("Retry-After"), "30");
  assert.equal(db.row().status, "failed");
});

test("Spotify configuration and auth problems are 503", async () => {
  const notConfigured = await call(playlistRequest(), env(new FakeD1(), { SPOTIFY_REFRESH_TOKEN: "" }), fakeUpstreams());
  assert.equal(notConfigured.status, 503);
  assert.equal(notConfigured.body.code, "spotify_not_configured");

  const badGrant = fakeUpstreams({ fail: { "POST /api/token": 400 } });
  const failed = await call(playlistRequest(), env(new FakeD1()), badGrant);
  assert.equal(failed.status, 503);
  assert.equal(failed.body.code, "spotify_auth_failed");
});

test("without a D1 binding the playlist endpoint answers 503", async () => {
  const { status, body } = await call(playlistRequest(), env(null), fakeUpstreams());
  assert.equal(status, 503);
  assert.equal(body.code, "database_not_configured");
});

// ---------------------------------------------------------------------------
// Validation and CORS

test("rejects bad input before fetching anything", async () => {
  const cases = [
    [playlistRequest(null, { raw: "{not json" }), 400, "invalid_json"],
    [playlistRequest([1, 2]), 400, "invalid_json"],
    [playlistRequest({ eventPath: "../admin.json", performanceId: PERFORMANCE_ID }), 400, "invalid_event_path"],
    [playlistRequest({ eventPath: "https://attacker.example/x.json", performanceId: PERFORMANCE_ID }), 400, "invalid_event_path"],
    [playlistRequest({ eventPath: "hasunosora/live.txt", performanceId: PERFORMANCE_ID }), 400, "invalid_event_path"],
    [playlistRequest({ eventPath: EVENT_PATH, performanceId: "-bad" }), 400, "invalid_performance_id"],
    [playlistRequest({ eventPath: EVENT_PATH, performanceId: "a".repeat(201) }), 400, "invalid_performance_id"],
    [playlistRequest({ eventPath: EVENT_PATH, performanceId: 5 }), 400, "invalid_performance_id"],
    [playlistRequest({ eventPath: EVENT_PATH, performanceId: PERFORMANCE_ID, pad: "x".repeat(5000) }), 413, "request_too_large"],
    [soundiizRequest({ eventPath: "x", performanceId: PERFORMANCE_ID }), 400, "invalid_event_path"]
  ];
  for (const [request, expectedStatus, expectedCode] of cases) {
    const upstreams = fakeUpstreams();
    const { status, body } = await call(request, env(), upstreams);
    assert.equal(status, expectedStatus, expectedCode);
    assert.deepEqual(Object.keys(body).sort(), ["code", "error", "ok"]);
    assert.equal(body.ok, false);
    assert.equal(body.code, expectedCode);
    assert.equal(upstreams.calls.length, 0, `${expectedCode} must not fetch`);
  }
});

test("unknown events, performances and empty setlists are reported", async () => {
  const missingFile = await call(
    playlistRequest({ eventPath: "hasunosora/missing.json", performanceId: PERFORMANCE_ID }),
    env(),
    fakeUpstreams()
  );
  assert.equal(missingFile.status, 404);
  assert.equal(missingFile.body.code, "event_data_unavailable");

  const missingPerformance = await call(
    playlistRequest({ eventPath: EVENT_PATH, performanceId: "other-day-2" }),
    env(),
    fakeUpstreams()
  );
  assert.equal(missingPerformance.status, 404);
  assert.equal(missingPerformance.body.code, "event_not_found");

  const db = new FakeD1();
  const noTracks = await call(
    playlistRequest(),
    env(db),
    fakeUpstreams({ events: { [EVENT_PATH]: v1Event({ songs: [["unavailable", "A", "B"], [null, "C", "D"]] }) } })
  );
  assert.equal(noTracks.status, 422);
  assert.equal(noTracks.body.code, "no_available_tracks");
  assert.equal(db.row(), null);
});

test("rejects requests from origins that are not allowed", async () => {
  for (const origin of ["https://attacker.example", ""]) {
    const upstreams = fakeUpstreams();
    const { response, status, body } = await call(playlistRequest(undefined, { origin }), env(), upstreams);
    assert.equal(status, 403);
    assert.equal(body.code, "origin_not_allowed");
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), null);
    assert.equal(upstreams.calls.length, 0);
  }
  const preflight = await handleRequest(
    new Request("https://worker.example/v1/playlists", { method: "OPTIONS", headers: { Origin: "https://attacker.example" } }),
    env()
  );
  assert.equal(preflight.status, 403);
});

test("answers preflight and sets CORS headers for allowed origins", async () => {
  const preflight = await handleRequest(
    new Request("https://worker.example/v1/transfers/soundiiz", { method: "OPTIONS", headers: { Origin: "http://127.0.0.1:8767" } }),
    env()
  );
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), "http://127.0.0.1:8767");
  assert.equal(preflight.headers.get("Access-Control-Allow-Methods"), "POST, OPTIONS");
  assert.equal(preflight.headers.get("Access-Control-Allow-Headers"), "Content-Type");
  assert.equal(preflight.headers.get("Vary"), "Origin");

  const { response } = await call(playlistRequest(), env(), fakeUpstreams());
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), ORIGIN);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
});

test("wrangler.toml keeps the local admin origin allowed", () => {
  const toml = readFileSync(WRANGLER, "utf8");
  const origins = toml.match(/^ALLOWED_ORIGINS\s*=\s*"([^"]*)"/m)[1].split(",");
  assert.ok(origins.includes("http://127.0.0.1:8767"));
  assert.ok(origins.includes("https://yukachiii.github.io"));
});

test("health, unknown routes and wrong methods", async () => {
  const health = await handleRequest(new Request("https://worker.example/health"), env());
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true, service: "setlist-playlist-api" });

  const study = await handleRequest(post("/v1/study-playlists", { series: "hasunosora" }), env());
  assert.equal(study.status, 404);

  const get = await handleRequest(new Request("https://worker.example/v1/playlists", { headers: { Origin: ORIGIN } }), env());
  assert.equal(get.status, 405);
});

// ---------------------------------------------------------------------------
// POST /v1/transfers/soundiiz

test("sends Soundiiz the usable tracks in setlist order, duplicates kept (v1)", async () => {
  const upstreams = fakeUpstreams();
  const { status, body } = await call(soundiizRequest(), env(null), upstreams);
  assert.equal(status, 201);
  assert.deepEqual(body, {
    ok: true,
    shareUrl: "https://soundiiz.com/go/import-playlist/0123456789abcdef",
    expiresAt: 1782220923,
    trackCount: 3
  });
  const importCall = upstreams.calls.find((c) => c.url === "https://soundiiz.com/go/import-playlist");
  assert.deepEqual(importCall.body, {
    title: NAME,
    sourceName: "Setlist Playlists",
    description: "Setlist Playlistsで作成したライブセットリスト（共有用）",
    tracklist: [
      { title: "First Song (Spotify)", artists: "First Group (Spotify)" },
      { title: "First Song (Spotify)", artists: "First Group (Spotify)" },
      { title: "Second Song (Spotify)", artists: "Second Solo (Spotify)" }
    ]
  });
  assert.doesNotMatch(importCall.init.body, /spotify:track:/);
});

test("Soundiiz titles and artists fall back through both formats", async () => {
  const v1 = v1Event({ songs: [[1, "Setlist Title", "Setlist Artist"], [2, "No Artist", ""]] });
  v1.performances[0].setlist[0].spotify = { id: id(1) };
  v1.performances[0].setlist[1].spotify = { id: id(2) };
  const v1Upstreams = fakeUpstreams({ events: { [EVENT_PATH]: v1 } });
  await call(soundiizRequest(), env(null), v1Upstreams);
  assert.deepEqual(v1Upstreams.calls.at(-1).body.tracklist, [
    { title: "Setlist Title", artists: "Setlist Artist" },
    { title: "No Artist" }
  ]);

  const oldUpstreams = fakeUpstreams({ events: { [EVENT_PATH]: v03Event() } });
  await call(soundiizRequest(), env(null), oldUpstreams);
  assert.deepEqual(oldUpstreams.calls.at(-1).body.tracklist, [
    { title: "First Song (Spotify)", artists: "First Group (Spotify)" }, // matchedTitle / matchedArtist
    { title: "First Song", artists: "First Group" }, // recording.displayTitle / artistHint
    { title: "Second Song", artists: "Second Solo" } // recording.baseTitle
  ]);
});

test("Soundiiz limits and upstream failures", async () => {
  const songs = Array.from({ length: 201 }, (_, index) => [index + 1, `Song ${index + 1}`, "Group"]);
  const tooMany = fakeUpstreams({ events: { [EVENT_PATH]: v1Event({ songs }) } });
  const limit = await call(soundiizRequest(), env(null), tooMany);
  assert.equal(limit.status, 422);
  assert.equal(limit.body.code, "soundiiz_track_limit");
  assert.equal(tooMany.calls.some((c) => c.url.includes("soundiiz")), false);

  const rateLimited = await call(soundiizRequest(), env(null), fakeUpstreams({ fail: { "POST /go/import-playlist": 429 } }));
  assert.equal(rateLimited.status, 503);
  assert.equal(rateLimited.body.code, "soundiiz_error");

  const badShareUrl = await call(soundiizRequest(), env(null), fakeUpstreams({
    soundiiz: () => jsonResponse({ status: "success", shareUrl: "https://evil.example/go/import-playlist/x" })
  }));
  assert.equal(badShareUrl.status, 502);
  assert.equal(badShareUrl.body.code, "soundiiz_error");

  const errorStatus = await call(soundiizRequest(), env(null), fakeUpstreams({
    soundiiz: () => jsonResponse({ status: "error", message: "nope" })
  }));
  assert.equal(errorStatus.status, 502);
});
