(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.SpotifyClient = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const CLIENT_ID = "0a891d6707d34424bae951dfa25a9d95";
  const AUTH_URL = "https://accounts.spotify.com/authorize";
  const TOKEN_URL = "https://accounts.spotify.com/api/token";
  const API_URL = "https://api.spotify.com/v1";
  const SCOPES = "user-read-private";
  const AUTH_STORAGE_KEY = "setlist_spotify_auth_v01";
  const PKCE_STORAGE_KEY = "setlist_spotify_pkce_v01";
  const TRACK_CACHE_STORAGE_KEY = "setlist_spotify_track_cache_v01";
  const TRACK_CACHE_LIMIT = 3000;
  const trackCache = new Map();
  let trackCacheLoaded = false;

  /**
   * @typedef {object} TrackSearchRequest
   * @property {string} title
   * @property {string} [version]
   * @property {string} [artistHint]
   * @property {"exact"|"original_fallback"|"unavailable"} [matchPolicy]
   */

  function browserWindow() {
    if (typeof window === "undefined") throw new Error("ブラウザでのみ利用できます。");
    return window;
  }

  function readJson(storage, key) {
    try {
      return JSON.parse(storage.getItem(key) || "null");
    } catch (_error) {
      return null;
    }
  }

  function authStorage() {
    const appWindow = browserWindow();
    return appWindow.localStorage || appWindow.sessionStorage;
  }

  function compactTrack(track) {
    if (!track?.id) return null;
    const artworkUrl = track.album?.images?.find((image) => image?.url)?.url || "";
    return {
      id: String(track.id),
      uri: String(track.uri || `spotify:track:${track.id}`),
      name: String(track.name || ""),
      artists: (track.artists || []).flatMap((artist) => (
        artist?.name
          ? [{ id: String(artist.id || ""), name: String(artist.name) }]
          : []
      )),
      album: {
        name: String(track.album?.name || ""),
        images: artworkUrl ? [{ url: artworkUrl }] : []
      },
      external_ids: track.external_ids?.isrc
        ? { isrc: String(track.external_ids.isrc) }
        : {},
      linked_from: track.linked_from?.id
        ? { id: String(track.linked_from.id) }
        : undefined,
      is_playable: track.is_playable
    };
  }

  function trimTrackCache() {
    while (trackCache.size > TRACK_CACHE_LIMIT) {
      trackCache.delete(trackCache.keys().next().value);
    }
  }

  function addCachedTracks(tracks) {
    (tracks || []).forEach((track) => {
      const compact = compactTrack(track);
      if (compact) trackCache.set(compact.id, compact);
    });
    trimTrackCache();
  }

  // The admin page keeps this cache in a project file (admin/cache/spotify-tracks.json).
  // Without a store (public page, tests) it falls back to localStorage.
  let trackCacheStore = null;
  let trackCacheSaveTimer = null;

  function useTrackCacheStore(store) {
    trackCacheStore = store && typeof store.save === "function" ? store : null;
    trackCache.clear();
    trackCacheLoaded = true;
    addCachedTracks(store?.tracks);
  }

  function loadTrackCache() {
    if (trackCacheLoaded) return;
    trackCacheLoaded = true;
    if (typeof window === "undefined" || !window.localStorage) return;
    const saved = readJson(window.localStorage, TRACK_CACHE_STORAGE_KEY);
    if (Array.isArray(saved?.tracks)) addCachedTracks(saved.tracks);
  }

  function persistTrackCache() {
    if (trackCacheStore) {
      trimTrackCache();
      if (trackCacheSaveTimer) clearTimeout(trackCacheSaveTimer);
      trackCacheSaveTimer = setTimeout(() => {
        trackCacheSaveTimer = null;
        trackCacheStore.save({ version: 1, tracks: [...trackCache.values()] });
      }, 1000);
      return;
    }
    if (typeof window === "undefined" || !window.localStorage) return;
    trimTrackCache();
    try {
      window.localStorage.setItem(TRACK_CACHE_STORAGE_KEY, JSON.stringify({
        version: 1,
        tracks: [...trackCache.values()]
      }));
    } catch (error) {
      console.warn("Spotify曲キャッシュを保存できませんでした。", error);
    }
  }

  function redirectUri() {
    const appWindow = browserWindow();
    const url = new URL(appWindow.location.href);
    let pathname = url.pathname
      .replace(/\/admin\/index\.html$/, "/")
      .replace(/\/admin\/$/, "/");
    if (pathname.endsWith("/index.html")) pathname = pathname.slice(0, -"index.html".length);
    else if (!pathname.endsWith("/")) pathname += "/";
    return url.origin + pathname;
  }

  function randomString(length) {
    const bytes = new Uint8Array(length);
    browserWindow().crypto.getRandomValues(bytes);
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
    return [...bytes].map((value) => alphabet[value % alphabet.length]).join("");
  }

  async function sha256(value) {
    const bytes = new TextEncoder().encode(value);
    return browserWindow().crypto.subtle.digest("SHA-256", bytes);
  }

  function base64UrlEncode(buffer) {
    return btoa(String.fromCharCode(...new Uint8Array(buffer)))
      .replace(/=/g, "")
      .replace(/\+/g, "-")
      .replace(/\//g, "_");
  }

  function storedAuth() {
    const appWindow = browserWindow();
    const storage = authStorage();
    const saved = readJson(storage, AUTH_STORAGE_KEY);
    if (saved) return saved;

    // Keep an already connected session when upgrading from the former
    // tab-only storage to persistent browser storage.
    if (storage !== appWindow.sessionStorage) {
      const legacy = readJson(appWindow.sessionStorage, AUTH_STORAGE_KEY);
      if (legacy) {
        storage.setItem(AUTH_STORAGE_KEY, JSON.stringify(legacy));
        appWindow.sessionStorage.removeItem(AUTH_STORAGE_KEY);
        return legacy;
      }
    }
    return null;
  }

  function saveAuth(value) {
    const appWindow = browserWindow();
    authStorage().setItem(AUTH_STORAGE_KEY, JSON.stringify(value));
    appWindow.sessionStorage.removeItem(AUTH_STORAGE_KEY);
  }

  function clearAuth() {
    const appWindow = browserWindow();
    if (appWindow.localStorage) appWindow.localStorage.removeItem(AUTH_STORAGE_KEY);
    appWindow.sessionStorage.removeItem(AUTH_STORAGE_KEY);
    appWindow.sessionStorage.removeItem(PKCE_STORAGE_KEY);
  }

  async function connect() {
    const appWindow = browserWindow();
    const verifier = randomString(64);
    const state = randomString(32);
    const challenge = base64UrlEncode(await sha256(verifier));
    appWindow.sessionStorage.setItem(
      PKCE_STORAGE_KEY,
      JSON.stringify({ verifier, state })
    );

    const authUrl = new URL(AUTH_URL);
    authUrl.search = new URLSearchParams({
      client_id: CLIENT_ID,
      response_type: "code",
      redirect_uri: redirectUri(),
      scope: SCOPES,
      state,
      code_challenge_method: "S256",
      code_challenge: challenge
    }).toString();
    appWindow.location.assign(authUrl.toString());
  }

  async function tokenRequest(parameters) {
    const response = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(parameters)
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(body.error_description || body.error || "Spotify認証に失敗しました。");
      error.code = body.error || "";
      throw error;
    }
    return body;
  }

  function tokenRecord(token, previous = {}) {
    return {
      accessToken: token.access_token,
      refreshToken: token.refresh_token || previous.refreshToken || null,
      expiresAt: Date.now() + Math.max(0, Number(token.expires_in || 3600) - 60) * 1000,
      scope: token.scope || previous.scope || "",
      profile: previous.profile || null
    };
  }

  async function exchangeAuthorizationCode(code, verifier) {
    const token = await tokenRequest({
      client_id: CLIENT_ID,
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri(),
      code_verifier: verifier
    });
    const auth = tokenRecord(token);
    saveAuth(auth);
    return auth;
  }

  async function refreshAccessToken(auth) {
    if (!auth?.refreshToken) throw new Error("Spotifyへ再接続してください。");
    try {
      const token = await tokenRequest({
        client_id: CLIENT_ID,
        grant_type: "refresh_token",
        refresh_token: auth.refreshToken
      });
      const refreshed = tokenRecord(token, auth);
      saveAuth(refreshed);
      return refreshed;
    } catch (error) {
      if (error?.code === "invalid_grant") {
        clearAuth();
        throw new Error("Spotify接続の有効期限が切れました。もう一度接続してください。");
      }
      throw error;
    }
  }

  function cleanCallbackUrl() {
    const appWindow = browserWindow();
    const url = new URL(appWindow.location.href);
    ["code", "state", "error", "error_description"].forEach((name) => {
      url.searchParams.delete(name);
    });
    appWindow.history.replaceState({}, "", url.pathname + url.search + url.hash);
  }

  async function getAccessToken() {
    let auth = storedAuth();
    if (!auth?.accessToken) throw new Error("Spotifyへ接続してください。");
    if (Date.now() >= Number(auth.expiresAt || 0)) {
      auth = await refreshAccessToken(auth);
    }
    return auth.accessToken;
  }

  async function apiFetch(path, options = {}, allowRefresh = true) {
    const token = await getAccessToken();
    const response = await fetch(API_URL + path, {
      ...options,
      headers: {
        ...(options.headers || {}),
        Authorization: "Bearer " + token
      }
    });

    if (response.status === 401 && allowRefresh) {
      const auth = storedAuth();
      await refreshAccessToken(auth);
      return apiFetch(path, options, false);
    }
    if (response.status === 429) {
      const retryAfter = response.headers.get("Retry-After");
      throw new Error(
        "Spotifyの検索回数制限に達しました。" +
        (retryAfter ? retryAfter + "秒後に再試行してください。" : "少し待って再試行してください。")
      );
    }
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(body.error?.message || "Spotify APIの呼び出しに失敗しました。");
    }
    return body;
  }

  async function initialize() {
    const appWindow = browserWindow();
    const params = new URLSearchParams(appWindow.location.search);
    const authError = params.get("error");
    if (authError) {
      const description = params.get("error_description");
      cleanCallbackUrl();
      throw new Error(description || "Spotify接続がキャンセルされました。");
    }

    const code = params.get("code");
    if (code) {
      const returnedState = params.get("state");
      const pkce = readJson(appWindow.sessionStorage, PKCE_STORAGE_KEY);
      if (!pkce?.verifier || !pkce?.state || pkce.state !== returnedState) {
        cleanCallbackUrl();
        throw new Error("Spotify認証の確認情報が一致しません。もう一度接続してください。");
      }
      await exchangeAuthorizationCode(code, pkce.verifier);
      appWindow.sessionStorage.removeItem(PKCE_STORAGE_KEY);
      cleanCallbackUrl();
    }

    let auth = storedAuth();
    if (!auth?.accessToken) return { connected: false, profile: null };
    if (Date.now() >= Number(auth.expiresAt || 0)) {
      auth = await refreshAccessToken(auth);
    }
    if (!auth.profile) {
      const profile = await apiFetch("/me");
      auth = { ...storedAuth(), profile };
      saveAuth(auth);
    }
    return { connected: true, profile: auth.profile };
  }

  function disconnect() {
    clearAuth();
  }

  function isConnected() {
    return Boolean(storedAuth()?.accessToken);
  }

  function profile() {
    return storedAuth()?.profile || null;
  }

  function normalizeComparable(value) {
    return String(value ?? "")
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[’']/g, "")
      .replace(/[^\p{L}\p{N}]+/gu, "");
  }

  function recordingIdentity(track) {
    const isrc = String(track?.external_ids?.isrc || "").trim().toUpperCase();
    if (isrc) return `isrc:${isrc}`;
    const linkedId = String(track?.linked_from?.id || "").trim();
    return linkedId ? `linked:${linkedId}` : "";
  }

  function uniqueRecordingMatch(matches) {
    if (matches.length === 1) {
      return { track: matches[0], collapsed: false };
    }
    if (matches.length < 2) return null;
    const identities = matches.map(recordingIdentity);
    if (identities.some((identity) => !identity)) return null;
    if (new Set(identities).size !== 1) return null;
    const playable = matches.find((track) => track?.is_playable !== false);
    return { track: playable || matches[0], collapsed: true };
  }

  function matchedTrack(track, candidates, matchKind) {
    return { status: "matched", matchKind, track, candidates };
  }

  function unresolvedTrack(status, candidates = []) {
    return { status, matchKind: null, track: null, candidates };
  }

  function chooseVersionedTrack(uniqueCandidates, exactMatches, versionMatches, request) {
    const versionRecording = uniqueRecordingMatch(versionMatches);
    if (versionRecording) {
      return matchedTrack(versionRecording.track, versionMatches, "version");
    }
    if (versionMatches.length > 1) return unresolvedTrack("ambiguous", versionMatches);

    const exactRecording = uniqueRecordingMatch(exactMatches);
    if (exactRecording) {
      const matchKind = request.matchPolicy === "original_fallback"
        ? "original_fallback"
        : exactRecording.collapsed
          ? "same_recording"
          : "title_unlabeled_version";
      return matchedTrack(exactRecording.track, exactMatches, matchKind);
    }
    if (exactMatches.length > 1) return unresolvedTrack("ambiguous", exactMatches);
    return unresolvedTrack(uniqueCandidates.length ? "manual" : "unmatched", uniqueCandidates);
  }

  function chooseUnversionedTrack(exactMatches) {
    if (!exactMatches.length) {
      return unresolvedTrack("unmatched");
    }
    const exactRecording = uniqueRecordingMatch(exactMatches);
    if (!exactRecording) {
      return unresolvedTrack("ambiguous", exactMatches);
    }
    const matchKind = exactRecording.collapsed ? "same_recording" : "title";
    return matchedTrack(exactRecording.track, exactMatches, matchKind);
  }

  /** @param {object[]} candidates @param {TrackSearchRequest} request */
  function chooseTrackCandidate(candidates, request) {
    const uniqueCandidates = uniqueTracks(candidates);
    const desiredTitle = normalizeComparable(request.title);
    const exactMatches = uniqueCandidates.filter(
      (track) => normalizeComparable(track?.name) === desiredTitle
    );
    if (!request.version) return chooseUnversionedTrack(exactMatches);

    const desiredVersionTitle = normalizeComparable(`${request.title} ${request.version}`);
    const versionMatches = uniqueCandidates.filter(
      (track) => normalizeComparable(track?.name) === desiredVersionTitle
    );
    return chooseVersionedTrack(uniqueCandidates, exactMatches, versionMatches, request);
  }

  function uniqueTracks(tracks) {
    const seen = new Set();
    return (tracks || []).filter((track) => {
      const key = track?.id || track?.uri;
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function releaseDateValue(value) {
    const match = String(value || "").match(/^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/);
    if (!match) return "";
    return `${match[1]}-${match[2] || "01"}-${match[3] || "01"}`;
  }

  async function getTrack(trackId) {
    loadTrackCache();
    if (trackCache.has(trackId)) return trackCache.get(trackId);
    const track = await apiFetch(`/tracks/${encodeURIComponent(trackId)}?market=JP`);
    const compact = compactTrack(track);
    if (compact) trackCache.set(trackId, compact);
    return compact || track;
  }

  async function fetchTrackBatch(trackIds, onTrack) {
    const settled = await Promise.allSettled(trackIds.map((trackId) => getTrack(trackId)));
    settled.forEach((result) => {
      if (result.status === "fulfilled") onTrack(result.value);
    });
    persistTrackCache();
    const failure = settled.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;
  }

  async function getTracks(trackIds, onProgress) {
    loadTrackCache();
    const uniqueIds = [...new Set((trackIds || []).map(String).filter(Boolean))];
    const missingIds = uniqueIds.filter((trackId) => !trackCache.has(trackId));
    const cached = uniqueIds.length - missingIds.length;
    let fetched = 0;
    const reportProgress = () => onProgress?.(cached + fetched, uniqueIds.length, {
      cached,
      fetched,
      fetchTotal: missingIds.length
    });
    reportProgress();
    for (let index = 0; index < missingIds.length; index += 5) {
      const batch = missingIds.slice(index, index + 5);
      await fetchTrackBatch(batch, () => {
        fetched += 1;
        reportProgress();
      });
    }
    return uniqueTracks(uniqueIds.map((trackId) => trackCache.get(trackId)).filter(Boolean));
  }

  async function pagedSpotifyItems(path, pageSize = 50) {
    const items = [];
    for (let offset = 0; ; offset += pageSize) {
      const separator = path.includes("?") ? "&" : "?";
      const body = await apiFetch(`${path}${separator}limit=${pageSize}&offset=${offset}`);
      const page = Array.isArray(body.items) ? body.items : [];
      items.push(...page);
      if (!body.next || page.length < pageSize) return items;
    }
  }

  function getArtistAlbums(artistId) {
    const params = new URLSearchParams({
      include_groups: "album,single,appears_on",
      market: "JP"
    });
    return pagedSpotifyItems(`/artists/${encodeURIComponent(artistId)}/albums?${params}`, 10);
  }

  function getAlbumTracks(albumId) {
    return pagedSpotifyItems(`/albums/${encodeURIComponent(albumId)}/tracks?market=JP`, 50);
  }

  function artistAppearsOnTrack(track, artistIds) {
    return (track?.artists || []).some((artist) => artistIds.has(String(artist?.id || "")));
  }

  async function collectCatalogEntries(artistIds, onProgress) {
    const selectedIds = new Set(artistIds);
    const albums = new Map();
    for (let index = 0; index < artistIds.length; index += 1) {
      onProgress?.(`アーティスト ${index + 1}/${artistIds.length}組の作品を確認中…`);
      const artistAlbums = await getArtistAlbums(artistIds[index]);
      artistAlbums.forEach((album) => {
        if (album?.id && !albums.has(album.id)) albums.set(album.id, album);
      });
    }

    const entries = [];
    const albumValues = [...albums.values()];
    for (let index = 0; index < albumValues.length; index += 1) {
      const album = albumValues[index];
      onProgress?.(`作品 ${index + 1}/${albumValues.length}件の収録曲を確認中…`);
      const tracks = await getAlbumTracks(album.id);
      tracks.filter((track) => artistAppearsOnTrack(track, selectedIds)).forEach((track) => {
        entries.push({
          trackId: track.id,
          releaseDate: releaseDateValue(album.release_date),
          albumName: album.name || "",
          artworkUrl: album.images?.find((image) => image?.url)?.url || ""
        });
      });
    }
    return entries;
  }

  function earliestReleaseEntries(entries, details) {
    const detailById = new Map(details.map((track) => [track.id, track]));
    const earliest = new Map();
    entries.forEach((entry) => {
      const track = detailById.get(entry.trackId);
      if (!track || !entry.releaseDate) return;
      const identity = recordingIdentity(track) || `track:${track.id}`;
      const current = earliest.get(identity);
      if (!current || entry.releaseDate < current.releaseDate) {
        earliest.set(identity, { ...entry, track });
      }
    });
    return [...earliest.values()];
  }

  function publicReleaseTrack(entry) {
    const track = entry.track;
    return {
      trackId: track.id,
      uri: track.uri,
      title: track.name || "",
      artists: (track.artists || []).map((artist) => artist.name).filter(Boolean).join(", "),
      releaseDate: entry.releaseDate,
      artworkUrl: entry.artworkUrl || track.album?.images?.find((image) => image?.url)?.url || "",
      albumName: entry.albumName || track.album?.name || ""
    };
  }

  async function discoverNewReleases(artistIds, cutoffDate, onProgress) {
    const ids = [...new Set((artistIds || []).map(String).filter(Boolean))];
    if (!ids.length) throw new Error("対象のSpotifyアーティストを選択してください。");
    const cutoff = releaseDateValue(cutoffDate);
    if (!cutoff) throw new Error("基準となるナンバリング公演日がありません。");

    const entries = await collectCatalogEntries(ids, onProgress);
    onProgress?.(`Spotify曲 ${new Set(entries.map((entry) => entry.trackId)).size}件を照合中…`);
    const details = await getTracks(entries.map((entry) => entry.trackId), (completed, total, progress) => {
      onProgress?.(progress
        ? `Spotify曲を照合中… 保存済み ${progress.cached}件 / 新規取得 ${progress.fetched}/${progress.fetchTotal}件`
        : `Spotify曲 ${completed}/${total}件を照合中…`);
    });
    const today = new Date().toISOString().slice(0, 10);
    return earliestReleaseEntries(entries, details)
      .filter((entry) => entry.releaseDate > cutoff && entry.releaseDate <= today)
      .sort((a, b) => a.releaseDate.localeCompare(b.releaseDate) ||
        String(a.track?.name || "").localeCompare(String(b.track?.name || ""), "ja"))
      .map(publicReleaseTrack);
  }

  async function searchTracks(query) {
    const normalizedQuery = String(query || "").trim();
    if (!normalizedQuery) return [];
    const params = new URLSearchParams({
      q: normalizedQuery,
      type: "track",
      market: "JP",
      limit: "10"
    });
    const body = await apiFetch("/search?" + params.toString());
    return uniqueTracks(body.tracks?.items || []);
  }

  async function searchBestTrack(request) {
    const results = await searchTracks(request.title);
    const result = chooseTrackCandidate(results, request);
    return { ...result, results };
  }

  return {
    CLIENT_ID,
    redirectUri,
    connect,
    disconnect,
    initialize,
    isConnected,
    profile,
    searchTracks,
    searchBestTrack,
    useTrackCacheStore,
    getTracks,
    getArtistAlbums,
    getAlbumTracks,
    discoverNewReleases,
    chooseTrackCandidate,
    uniqueTracks,
    normalizeComparable,
    recordingIdentity,
    releaseDateValue,
    earliestReleaseEntries
  };
});
