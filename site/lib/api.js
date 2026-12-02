// Client for the playlist Worker. fetch and sleep are injectable for tests.

const MAX_BUSY_RETRIES = 3;

export function isSpotifyPlaylistUrl(value) {
  return /^https:\/\/open\.spotify\.com\/playlist\/[A-Za-z0-9]+(?:[?#].*)?$/.test(String(value || ""));
}

export function isSoundiizShareUrl(value) {
  return /^https:\/\/soundiiz\.com\/go\/import-playlist\/[A-Za-z0-9_-]+(?:[?#].*)?$/.test(String(value || ""));
}

export function isUsableBaseUrl(value) {
  const url = String(value || "");
  return /^https:\/\/[^/\s]+/.test(url) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(url);
}

export class ApiError extends Error {
  constructor(message, code = "", status = 0) {
    super(code ? `${message} [${code}]` : message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
  }
}

function retryDelaySeconds(response) {
  const value = Number(response.headers?.get?.("Retry-After"));
  return Number.isFinite(value) && value > 0 ? Math.min(value, 30) : 3;
}

export function createApiClient({
  baseUrl,
  fetch: fetchImpl = globalThis.fetch?.bind(globalThis),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
} = {}) {
  const base = String(baseUrl || "").trim().replace(/\/+$/, "");
  const configured = isUsableBaseUrl(base);

  function validate({ eventPath, performanceId }) {
    if (!configured) throw new ApiError("プレイリスト作成機能は現在準備中です。", "not_configured");
    if (!/^[a-z0-9-]+\/[a-z0-9-]+\.json$/.test(String(eventPath || ""))) {
      throw new ApiError("この公演はまだプレイリストを作成できません。", "invalid_event_path");
    }
    if (!String(performanceId || "").trim()) throw new ApiError("公演IDがありません。", "invalid_performance");
    return { eventPath, performanceId };
  }

  async function post(path, payload) {
    let response;
    try {
      response = await fetchImpl(`${base}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
    } catch {
      throw new ApiError("通信できませんでした。時間をおいてお試しください。", "network_error");
    }
    const body = await response.json().catch(() => ({}));
    return { response, body: body && typeof body === "object" ? body : {} };
  }

  function failure(response, body, fallback) {
    return new ApiError(
      String(body.error || fallback),
      String(body.code || `http_${response.status || "error"}`),
      response.status
    );
  }

  async function requestPlaylist(request) {
    const payload = validate(request);
    for (let attempt = 0; ; attempt += 1) {
      const { response, body } = await post("/v1/playlists", payload);
      if (response.status === 409 && body.code === "playlist_busy" && attempt < MAX_BUSY_RETRIES) {
        await sleep(retryDelaySeconds(response) * 1000);
        continue;
      }
      if (!response.ok || body.ok === false) {
        throw failure(response, body, "プレイリストを作成できませんでした。");
      }
      if (!isSpotifyPlaylistUrl(body.playlistUrl)) {
        throw new ApiError("SpotifyのプレイリストURLを取得できませんでした。", "invalid_response");
      }
      return body;
    }
  }

  async function requestSoundiizTransfer(request) {
    const payload = validate(request);
    const { response, body } = await post("/v1/transfers/soundiiz", payload);
    if (!response.ok || body.ok === false) {
      throw failure(response, body, "移行画面を用意できませんでした。");
    }
    if (!isSoundiizShareUrl(body.shareUrl)) {
      throw new ApiError("Soundiizの移行URLを取得できませんでした。", "invalid_response");
    }
    return body;
  }

  return { configured, requestPlaylist, requestSoundiizTransfer };
}
