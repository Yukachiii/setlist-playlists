// Setlist Playlists API (Cloudflare Worker).
//
//   GET  /health
//   POST /v1/playlists          {eventPath, performanceId} -> shared private Spotify playlist
//   POST /v1/transfers/soundiiz {eventPath, performanceId} -> Soundiiz import link
//
// Event files are read from PUBLIC_DATA_BASE_URL. Both the v1 event format and the
// older v0.3 format are accepted while the published data moves over.

const SPOTIFY_TOKEN_URL = "https://accounts.spotify.com/api/token";
const SPOTIFY_API_URL = "https://api.spotify.com/v1";
const SOUNDIIZ_IMPORT_URL = "https://soundiiz.com/go/import-playlist";

const API_PATHS = new Set(["/v1/playlists", "/v1/transfers/soundiiz"]);
const EVENT_PATH_PATTERN = /^[a-z0-9-]+\/[a-z0-9-]+\.json$/;
const PERFORMANCE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;
const TRACK_ID_PATTERN = /^[A-Za-z0-9]{22}$/;
const TRACK_URI_PATTERN = /^spotify:track:[A-Za-z0-9]{22}$/;
const SOUNDIIZ_SHARE_PATH_PATTERN = /^\/go\/import-playlist\/[A-Za-z0-9_-]+$/;

const MAX_BODY_BYTES = 4096;
const EVENT_CACHE_TTL_SECONDS = 300;
const CLAIM_BUSY_MS = 5 * 60 * 1000;
const BUSY_RETRY_AFTER_SECONDS = "3";
const SPOTIFY_CHUNK_SIZE = 100;
const SOUNDIIZ_MAX_TRACKS = 200;
const PLAYLIST_NAME_MAX = 100;
const PLAYLIST_DESCRIPTION = "Setlist Playlistsで作成したライブセットリスト（共有用）";
const SOUNDIIZ_SOURCE_NAME = "Setlist Playlists";

/** An error that becomes a JSON response as-is. */
class HttpError extends Error {
  constructor(status, code, message, headers = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

/** A failed call to Spotify or Soundiiz. 429 maps to 503, everything else to 502. */
class UpstreamError extends Error {
  constructor(service, status, message, retryAfter = "") {
    super(message);
    this.service = service;
    this.status = status;
    this.retryAfter = retryAfter;
  }
}

function str(value) {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function firstText(...values) {
  for (const value of values) {
    const result = str(value);
    if (result) return result;
  }
  return "";
}

// ---------------------------------------------------------------------------
// Event data (v1 and v0.3)

function isUnavailable(item) {
  const spotify = item.spotify;
  return spotify === "unavailable" ||
    item.spotifyMatchPolicy === "unavailable" ||
    spotify?.status === "unavailable" ||
    spotify?.status === "skipped";
}

/** The Spotify track URI of a setlist item, or "" when it has no usable track. */
export function trackUri(item) {
  if (!item || typeof item !== "object") return "";
  if (item.type && item.type !== "song") return "";
  if (isUnavailable(item)) return "";
  const spotify = item.spotify;
  if (!spotify || typeof spotify !== "object") return "";
  const id = str(spotify.id); // v1
  if (TRACK_ID_PATTERN.test(id)) return `spotify:track:${id}`;
  const uri = str(spotify.uri); // v0.3
  if (TRACK_URI_PATTERN.test(uri)) return uri;
  const trackId = str(spotify.trackId); // v0.3
  return TRACK_ID_PATTERN.test(trackId) ? `spotify:track:${trackId}` : "";
}

function trackTitle(item) {
  const spotify = item.spotify;
  return firstText(
    spotify.title, item.title, // v1
    spotify.matchedTitle, item.recording?.displayTitle, item.recording?.baseTitle // v0.3
  );
}

function trackArtist(item) {
  const spotify = item.spotify;
  return firstText(
    spotify.artist, item.artist, // v1
    spotify.matchedArtist, item.artistHint // v0.3
  );
}

function performanceLabel(performance, index) {
  return firstText(performance.label) ||
    (performance.day ? `Day ${performance.day}` : `公演 ${index + 1}`);
}

function findPerformance(document, performanceId) {
  const events = Array.isArray(document) ? document
    : Array.isArray(document?.events) ? document.events
    : [document];
  for (const event of events) {
    const performances = Array.isArray(event?.performances) ? event.performances : [];
    const index = performances.findIndex((performance) => performance?.id === performanceId);
    if (index >= 0) return { event, performance: performances[index], index };
  }
  return null;
}

/**
 * Everything needed to build a playlist for one performance.
 * @returns {{key: string, eventPath: string, eventId: string, performanceId: string,
 *   name: string, description: string, uris: string[], tracks: {title: string, artist: string}[]}}
 */
export function buildPlaylistSpec(document, eventPath, performanceId) {
  const found = findPerformance(document, performanceId);
  const eventId = str(found?.event?.id);
  const eventTitle = str(found?.event?.title);
  if (!found || !eventId || !eventTitle) {
    throw new HttpError(404, "event_not_found", "指定された公演データが見つかりません。");
  }

  const setlist = Array.isArray(found.performance.setlist) ? found.performance.setlist : [];
  const usable = setlist
    .map((item) => ({ item, uri: trackUri(item) }))
    .filter(({ uri }) => uri);
  if (!usable.length) {
    throw new HttpError(422, "no_available_tracks", "Spotifyへ追加できる曲がありません。");
  }

  return {
    key: `${eventId}:${performanceId}`,
    eventPath,
    eventId,
    performanceId,
    name: `${eventTitle} — ${performanceLabel(found.performance, found.index)}`.slice(0, PLAYLIST_NAME_MAX),
    description: PLAYLIST_DESCRIPTION,
    uris: usable.map(({ uri }) => uri),
    tracks: usable.map(({ item }) => ({ title: trackTitle(item), artist: trackArtist(item) }))
  };
}

export async function playlistFingerprint(spec) {
  const bytes = new TextEncoder().encode(JSON.stringify({ name: spec.name, uris: spec.uris }));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function fetchEventDocument(env, fetchImpl, eventPath) {
  const base = str(env.PUBLIC_DATA_BASE_URL);
  if (!base) {
    throw new HttpError(503, "worker_not_configured", "公演データの取得先が設定されていません。");
  }
  const url = new URL(eventPath, base.endsWith("/") ? base : `${base}/`);
  const response = await fetchImpl(url.toString(), {
    headers: { Accept: "application/json" },
    cf: { cacheEverything: true, cacheTtl: EVENT_CACHE_TTL_SECONDS }
  });
  if (!response.ok) {
    throw new HttpError(
      response.status === 404 ? 404 : 502,
      "event_data_unavailable",
      "公演データを取得できませんでした。"
    );
  }
  try {
    return await response.json();
  } catch {
    throw new HttpError(502, "event_data_unavailable", "公演データを読み込めませんでした。");
  }
}

// ---------------------------------------------------------------------------
// Request input

async function readInput(request) {
  const declaredLength = Number(request.headers.get("Content-Length") || 0);
  if (declaredLength > MAX_BODY_BYTES) {
    throw new HttpError(413, "request_too_large", "リクエストが大きすぎます。");
  }
  const raw = await request.arrayBuffer();
  if (raw.byteLength > MAX_BODY_BYTES) {
    throw new HttpError(413, "request_too_large", "リクエストが大きすぎます。");
  }

  let body = null;
  try {
    body = JSON.parse(new TextDecoder().decode(raw));
  } catch {
    // handled below
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "invalid_json", "リクエストの形式が不正です。");
  }

  const eventPath = typeof body.eventPath === "string" ? body.eventPath.trim() : "";
  if (!EVENT_PATH_PATTERN.test(eventPath)) {
    throw new HttpError(400, "invalid_event_path", "公演データの指定が不正です。");
  }
  const performanceId = typeof body.performanceId === "string" ? body.performanceId.trim() : "";
  if (!PERFORMANCE_ID_PATTERN.test(performanceId)) {
    throw new HttpError(400, "invalid_performance_id", "公演IDの指定が不正です。");
  }
  return { eventPath, performanceId };
}

async function specFromRequest(request, env, fetchImpl) {
  const { eventPath, performanceId } = await readInput(request);
  const document = await fetchEventDocument(env, fetchImpl, eventPath);
  return buildPlaylistSpec(document, eventPath, performanceId);
}

// ---------------------------------------------------------------------------
// Spotify

async function spotifyAccessToken(env, fetchImpl) {
  const clientId = str(env.SPOTIFY_CLIENT_ID);
  const refreshToken = str(env.SPOTIFY_REFRESH_TOKEN);
  if (!clientId || !refreshToken) {
    throw new HttpError(503, "spotify_not_configured", "Spotify作成用アカウントがまだ設定されていません。");
  }
  const response = await fetchImpl(SPOTIFY_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: refreshToken,
      client_id: clientId
    })
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !str(body.access_token)) {
    console.error("Spotify token refresh failed", response.status, body.error);
    throw new HttpError(
      503,
      "spotify_auth_failed",
      body.error === "invalid_grant"
        ? "Spotify作成用アカウントの再認証が必要です。"
        : "Spotify作成用アカウントへ接続できませんでした。"
    );
  }
  return str(body.access_token);
}

function spotifyClient(fetchImpl, accessToken) {
  return async function call(method, path, payload) {
    const response = await fetchImpl(`${SPOTIFY_API_URL}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(payload ? { "Content-Type": "application/json" } : {})
      },
      ...(payload ? { body: JSON.stringify(payload) } : {})
    });
    const body = response.status === 204 ? {} : await response.json().catch(() => ({}));
    if (!response.ok) {
      console.error("Spotify API failed", method, path, response.status, body?.error?.message);
      throw new UpstreamError(
        "spotify",
        response.status,
        response.status === 429
          ? "Spotifyの利用回数制限に達しました。少し待ってからお試しください。"
          : "Spotify APIの呼び出しに失敗しました。",
        response.headers.get("Retry-After") || ""
      );
    }
    return body;
  };
}

function chunks(items, size = SPOTIFY_CHUNK_SIZE) {
  const result = [];
  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size));
  }
  return result;
}

function playlistUrlFor(playlistId) {
  return `https://open.spotify.com/playlist/${encodeURIComponent(playlistId)}`;
}

async function replaceSpotifyPlaylist(spotify, spec, playlistId) {
  const path = `/playlists/${encodeURIComponent(playlistId)}`;
  await spotify("PUT", path, { name: spec.name, public: false, description: spec.description });
  const [first, ...rest] = chunks(spec.uris);
  await spotify("PUT", `${path}/items`, { uris: first });
  for (const chunk of rest) await spotify("POST", `${path}/items`, { uris: chunk });
}

async function createSpotifyPlaylist(spotify, spec, onAllocated) {
  const playlist = await spotify("POST", "/me/playlists", {
    name: spec.name,
    public: false,
    description: spec.description
  });
  const playlistId = str(playlist.id);
  if (!playlistId) {
    throw new UpstreamError("spotify", 502, "Spotifyからプレイリスト情報を取得できませんでした。");
  }
  const playlistUrl = str(playlist.external_urls?.spotify) || playlistUrlFor(playlistId);
  // Remember the playlist before filling it, so a retry updates it instead of making another.
  await onAllocated(playlistId, playlistUrl);
  const path = `/playlists/${encodeURIComponent(playlistId)}/items`;
  for (const chunk of chunks(spec.uris)) await spotify("POST", path, { uris: chunk });
  return { playlistId, playlistUrl };
}

/** Update the playlist the row points at, or create one when there is none (or it was deleted). */
async function syncSpotifyPlaylist(env, fetchImpl, spec, row, onAllocated) {
  const spotify = spotifyClient(fetchImpl, await spotifyAccessToken(env, fetchImpl));
  const existingId = str(row?.playlist_id);
  if (existingId) {
    try {
      await replaceSpotifyPlaylist(spotify, spec, existingId);
      return {
        created: false,
        playlistId: existingId,
        playlistUrl: str(row.playlist_url) || playlistUrlFor(existingId)
      };
    } catch (error) {
      if (!(error instanceof UpstreamError && error.status === 404)) throw error;
    }
  }
  return { created: true, ...(await createSpotifyPlaylist(spotify, spec, onAllocated)) };
}

// ---------------------------------------------------------------------------
// D1: one row per performance, claimed while a request builds the playlist.
//
// Every write after the claim is guarded by the row's updated_at, so a request that
// lost its claim (it took longer than the busy window and was taken over) cannot
// overwrite the newer owner's state.

const ROW_COLUMNS = `playlist_key, event_path, event_id, performance_id, playlist_name,
  playlist_id, playlist_url, track_fingerprint, track_count, status, error, created_at, updated_at`;

function changes(result) {
  return Number(result?.meta?.changes ?? 0);
}

function findRow(db, key) {
  return db.prepare(`SELECT ${ROW_COLUMNS} FROM shared_playlists WHERE playlist_key = ?1`)
    .bind(key).first();
}

/**
 * @returns {Promise<{state: "ready", row: object} | {state: "busy"} |
 *   {state: "claimed", row: object | null, stamp: string}>}
 */
async function claimRow(db, spec, fingerprint, now) {
  const stamp = now.toISOString();
  const inserted = await db.prepare(
    `INSERT OR IGNORE INTO shared_playlists (
       playlist_key, event_path, event_id, performance_id, playlist_name,
       track_fingerprint, track_count, status, created_at, updated_at
     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'creating', ?8, ?8)`
  ).bind(
    spec.key, spec.eventPath, spec.eventId, spec.performanceId, spec.name,
    fingerprint, spec.uris.length, stamp
  ).run();
  if (changes(inserted) > 0) return { state: "claimed", row: null, stamp };

  const row = await findRow(db, spec.key);
  if (!row) {
    throw new HttpError(503, "database_conflict", "作成状態を確認できませんでした。もう一度お試しください。");
  }
  if (row.status === "ready" && row.track_fingerprint === fingerprint && str(row.playlist_url)) {
    return { state: "ready", row };
  }
  const updatedAt = Date.parse(row.updated_at || "");
  if (row.status === "creating" && Number.isFinite(updatedAt) && now.getTime() - updatedAt < CLAIM_BUSY_MS) {
    return { state: "busy" };
  }

  const takenOver = await db.prepare(
    `UPDATE shared_playlists
        SET event_path = ?1, event_id = ?2, performance_id = ?3, playlist_name = ?4,
            track_fingerprint = ?5, track_count = ?6, status = 'creating', error = NULL,
            updated_at = ?7
      WHERE playlist_key = ?8 AND updated_at = ?9`
  ).bind(
    spec.eventPath, spec.eventId, spec.performanceId, spec.name,
    fingerprint, spec.uris.length, stamp, spec.key, row.updated_at
  ).run();
  return changes(takenOver) > 0 ? { state: "claimed", row, stamp } : { state: "busy" };
}

/** Writes made while holding a claim. Each one moves the claim's stamp forward. */
function claimedRow(db, key, stamp) {
  let current = stamp;
  const write = async (assignments, values) => {
    const next = new Date().toISOString();
    const result = await db.prepare(
      `UPDATE shared_playlists SET ${assignments}, updated_at = ?1
        WHERE playlist_key = ?2 AND updated_at = ?3`
    ).bind(next, key, current, ...values).run();
    if (changes(result) > 0) current = next;
  };
  return {
    allocated: (playlistId, playlistUrl) =>
      write("playlist_id = ?4, playlist_url = ?5", [playlistId, playlistUrl]),
    ready: (playlistId, playlistUrl) =>
      write("playlist_id = ?4, playlist_url = ?5, status = 'ready', error = NULL", [playlistId, playlistUrl]),
    failed: (error) =>
      write("status = 'failed', error = ?4", [str(error?.message ?? error).slice(0, 500) || "error"])
  };
}

// ---------------------------------------------------------------------------
// Handlers

async function handlePlaylist(request, env, fetchImpl) {
  if (!env.DB) {
    throw new HttpError(503, "database_not_configured", "プレイリスト保存先が設定されていません。");
  }
  const spec = await specFromRequest(request, env, fetchImpl);
  const fingerprint = await playlistFingerprint(spec);
  const claim = await claimRow(env.DB, spec, fingerprint, new Date());

  if (claim.state === "ready") {
    return [200, {
      ok: true,
      created: false,
      playlistUrl: claim.row.playlist_url,
      trackCount: Number(claim.row.track_count) || spec.uris.length
    }];
  }
  if (claim.state === "busy") {
    throw new HttpError(
      409,
      "playlist_busy",
      "この公演のプレイリストを作成中です。少し待ってからもう一度お試しください。",
      { "Retry-After": BUSY_RETRY_AFTER_SECONDS }
    );
  }

  const row = claimedRow(env.DB, spec.key, claim.stamp);
  try {
    const synced = await syncSpotifyPlaylist(env, fetchImpl, spec, claim.row, row.allocated);
    await row.ready(synced.playlistId, synced.playlistUrl);
    return [201, {
      ok: true,
      created: synced.created,
      playlistUrl: synced.playlistUrl,
      trackCount: spec.uris.length
    }];
  } catch (error) {
    await row.failed(error).catch((dbError) => console.error("could not mark playlist failed", dbError));
    throw error;
  }
}

function validSoundiizShareUrl(value) {
  try {
    const url = new URL(str(value));
    return url.protocol === "https:" &&
      url.hostname === "soundiiz.com" &&
      SOUNDIIZ_SHARE_PATH_PATTERN.test(url.pathname);
  } catch {
    return false;
  }
}

async function handleSoundiiz(request, env, fetchImpl) {
  const spec = await specFromRequest(request, env, fetchImpl);
  const tracklist = spec.tracks
    .filter((track) => track.title)
    .map((track) => (track.artist ? { title: track.title, artists: track.artist } : { title: track.title }));
  if (!tracklist.length) {
    throw new HttpError(422, "no_transferable_tracks", "移行できる曲名がありません。");
  }
  if (tracklist.length > SOUNDIIZ_MAX_TRACKS) {
    throw new HttpError(422, "soundiiz_track_limit", "Soundiizへ一度に送信できるのは200曲までです。");
  }

  const response = await fetchImpl(SOUNDIIZ_IMPORT_URL, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      title: spec.name,
      sourceName: SOUNDIIZ_SOURCE_NAME,
      description: spec.description,
      tracklist
    })
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body?.status !== "success" || !validSoundiizShareUrl(body.shareUrl)) {
    console.error("Soundiiz import failed", response.status, body?.message || body?.error);
    throw new UpstreamError(
      "soundiiz",
      response.status,
      response.status === 429
        ? "Soundiizの利用回数制限に達しました。少し待ってからお試しください。"
        : "Soundiizの移行画面を用意できませんでした。",
      response.headers.get("Retry-After") || ""
    );
  }
  return [201, {
    ok: true,
    shareUrl: str(body.shareUrl),
    expiresAt: body.expiresAt ?? null,
    trackCount: Number(body.nbTracks) || tracklist.length
  }];
}

// ---------------------------------------------------------------------------
// HTTP plumbing

function allowedOrigin(request, env) {
  const origin = str(request.headers.get("Origin"));
  if (!origin) return "";
  const allowed = str(env.ALLOWED_ORIGINS).split(",").map((item) => item.trim()).filter(Boolean);
  return allowed.includes(origin) ? origin : "";
}

function headersFor(origin, extra = {}) {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extra
  });
  if (origin) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    headers.set("Access-Control-Allow-Headers", "Content-Type");
    headers.set("Access-Control-Max-Age", "86400");
    headers.set("Vary", "Origin");
  }
  return headers;
}

function json(status, body, origin = "", extraHeaders = {}) {
  return new Response(JSON.stringify(body), { status, headers: headersFor(origin, extraHeaders) });
}

function errorResponse(error, origin) {
  if (error instanceof HttpError) {
    return json(error.status, { ok: false, code: error.code, error: error.message }, origin, error.headers);
  }
  if (error instanceof UpstreamError) {
    const limited = error.status === 429;
    return json(
      limited ? 503 : 502,
      { ok: false, code: `${error.service}_error`, error: error.message },
      origin,
      limited && error.retryAfter ? { "Retry-After": error.retryAfter } : {}
    );
  }
  console.error("request failed", error?.stack || error);
  return json(500, { ok: false, code: "internal_error", error: "処理中にエラーが発生しました。" }, origin);
}

const HANDLERS = {
  "/v1/playlists": handlePlaylist,
  "/v1/transfers/soundiiz": handleSoundiiz
};

/**
 * @param {Request} request
 * @param {{DB?: any, ALLOWED_ORIGINS?: string, PUBLIC_DATA_BASE_URL?: string,
 *   SPOTIFY_CLIENT_ID?: string, SPOTIFY_REFRESH_TOKEN?: string}} env
 * @param {typeof fetch} [fetchImpl]
 */
export async function handleRequest(request, env, fetchImpl = (input, init) => fetch(input, init)) {
  const { pathname } = new URL(request.url);
  const origin = allowedOrigin(request, env);

  if (pathname === "/health") {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return json(405, { ok: false, code: "method_not_allowed", error: "Method Not Allowed" }, "", { Allow: "GET" });
    }
    return json(200, { ok: true, service: "setlist-playlist-api" });
  }
  if (!API_PATHS.has(pathname)) {
    return json(404, { ok: false, code: "not_found", error: "Not Found" }, origin);
  }
  if (!origin) {
    return json(403, { ok: false, code: "origin_not_allowed", error: "許可されていないアクセス元です。" });
  }
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: headersFor(origin) });
  }
  if (request.method !== "POST") {
    return json(405, { ok: false, code: "method_not_allowed", error: "Method Not Allowed" }, origin, {
      Allow: "POST, OPTIONS"
    });
  }

  try {
    const [status, body] = await HANDLERS[pathname](request, env, fetchImpl);
    return json(status, body, origin);
  } catch (error) {
    return errorResponse(error, origin);
  }
}

export default {
  fetch(request, env) {
    return handleRequest(request, env);
  }
};
