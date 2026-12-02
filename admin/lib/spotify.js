// Spotify login (Authorization Code + PKCE, no client secret) and track search for the admin tool.
// Only the login is kept in the browser (localStorage); everything else lives in project files.

const CLIENT_ID = "0a891d6707d34424bae951dfa25a9d95";
const AUTH_KEY = "setlist_spotify_auth_v01"; // same key as the old admin, so an existing login keeps working
const PKCE_KEY = "setlist_spotify_pkce_v01";
const SCOPE = "user-read-private";

// Spotify returns to the site root (the registered redirect URI); the local server forwards it to /admin/.
export const redirectUri = () => `${location.origin}/`;

function readAuth() {
  try {
    const auth = JSON.parse(localStorage.getItem(AUTH_KEY) || "null");
    return auth?.refreshToken ? auth : null;
  } catch {
    return null;
  }
}

function writeAuth(auth) {
  if (auth) localStorage.setItem(AUTH_KEY, JSON.stringify(auth));
  else localStorage.removeItem(AUTH_KEY);
}

export const isConnected = () => Boolean(readAuth());
export const accountName = () => readAuth()?.profile?.display_name || readAuth()?.profile?.id || "";

function randomString(length) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~";
  return [...crypto.getRandomValues(new Uint8Array(length))].map((value) => alphabet[value % alphabet.length]).join("");
}

async function challengeFor(verifier) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function connect() {
  const verifier = randomString(64);
  const state = randomString(32);
  sessionStorage.setItem(PKCE_KEY, JSON.stringify({ verifier, state }));
  const url = new URL("https://accounts.spotify.com/authorize");
  url.search = new URLSearchParams({
    client_id: CLIENT_ID,
    response_type: "code",
    redirect_uri: redirectUri(),
    scope: SCOPE,
    state,
    code_challenge_method: "S256",
    code_challenge: await challengeFor(verifier),
  });
  location.assign(url);
}

export function disconnect() {
  writeAuth(null);
}

async function tokenRequest(params) {
  const response = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: CLIENT_ID, ...params }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(body.error_description || body.error || `Spotify認証エラー（${response.status}）`);
    error.code = body.error;
    throw error;
  }
  return body;
}

function authFromToken(token, previous = {}) {
  return {
    accessToken: token.access_token,
    refreshToken: token.refresh_token || previous.refreshToken,
    expiresAt: Date.now() + (Number(token.expires_in || 3600) - 60) * 1000,
    scope: token.scope || previous.scope || SCOPE,
    profile: previous.profile || null,
  };
}

/** Finish a login when Spotify sent us back with ?code=…; returns true when a login happened. */
export async function handleRedirect() {
  const params = new URLSearchParams(location.search);
  if (!params.has("code") && !params.has("error")) return false;
  history.replaceState(null, "", location.pathname);
  const pending = JSON.parse(sessionStorage.getItem(PKCE_KEY) || "null");
  sessionStorage.removeItem(PKCE_KEY);
  if (params.get("error")) throw new Error(`Spotifyへの接続がキャンセルされました（${params.get("error")}）`);
  if (!pending || pending.state !== params.get("state")) throw new Error("Spotifyの接続を確認できませんでした。もう一度接続してください。");
  const token = await tokenRequest({
    grant_type: "authorization_code",
    code: params.get("code"),
    redirect_uri: redirectUri(),
    code_verifier: pending.verifier,
  });
  const auth = authFromToken(token);
  writeAuth(auth);
  try {
    auth.profile = await api("/me");
    writeAuth(auth);
  } catch {
    // The display name is optional.
  }
  return true;
}

async function accessToken(forceRefresh = false) {
  const auth = readAuth();
  if (!auth) throw new Error("Spotifyに接続してください。");
  if (!forceRefresh && auth.accessToken && Date.now() < auth.expiresAt) return auth.accessToken;
  try {
    const refreshed = authFromToken(await tokenRequest({ grant_type: "refresh_token", refresh_token: auth.refreshToken }), auth);
    writeAuth(refreshed);
    return refreshed.accessToken;
  } catch (error) {
    if (error.code === "invalid_grant") writeAuth(null);
    throw new Error(error.code === "invalid_grant" ? "Spotifyの接続が切れました。もう一度接続してください。" : error.message);
  }
}

async function api(path, retried = false) {
  const response = await fetch(`https://api.spotify.com/v1${path}`, {
    headers: { Authorization: `Bearer ${await accessToken(retried)}` },
  });
  if (response.status === 401 && !retried) return api(path, true);
  if (response.status === 429) {
    throw new Error(`Spotifyの利用制限中です。${response.headers.get("Retry-After") || "しばらく"}秒ほど待ってから試してください。`);
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error?.message || `Spotify APIエラー（${response.status}）`);
  return body;
}

/** Spotify track -> the small shape the admin uses (also what gets saved, minus album/isrc). */
export function simplifyTrack(track) {
  return {
    id: track.id,
    title: track.name || "",
    artist: (track.artists || []).map((artist) => artist.name).filter(Boolean).join(", "),
    artwork: track.album?.images?.find((image) => image?.url)?.url || "",
    album: track.album?.name || "",
    isrc: track.external_ids?.isrc || "",
    linkedFrom: track.linked_from?.id || "",
    playable: track.is_playable,
  };
}

/** Search by song title only (versions are matched afterwards in match.js). */
export async function searchTracks(query) {
  const params = new URLSearchParams({ q: query, type: "track", market: "JP", limit: "10" });
  const body = await api(`/search?${params}`);
  return (body.tracks?.items || []).filter((track) => track?.id).map(simplifyTrack);
}

/** What gets stored in the event file for a chosen track. */
export function savedTrack(track) {
  const saved = { id: track.id, title: track.title, artist: track.artist };
  if (track.artwork?.startsWith("https://")) saved.artwork = track.artwork;
  return saved;
}
