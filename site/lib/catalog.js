// Pure catalog logic: no DOM, no fetch. Shared by app.js and the tests.

export const SERIES = {
  muse: { label: "μ's", color: "#f05a8a" },
  aqours: { label: "Aqours", color: "#2ba6e9" },
  nijigasaki: { label: "虹ヶ咲", color: "#ef8a33" },
  liella: { label: "Liella!", color: "#9556c9" },
  hasunosora: { label: "蓮ノ空", color: "#4f9d75" },
  "school-idol-musical": { label: "スクールアイドルミュージカル", color: "#ca4f63" },
  yohane: { label: "幻日のヨハネ", color: "#596bb7" },
  ikizulive: { label: "イキヅライブ！", color: "#ef596f" }
};

const SERIES_ORDER = Object.keys(SERIES);
const TRACK_ID = /^[A-Za-z0-9]{22}$/;
const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];

const text = (value) => (value == null ? "" : String(value));

export function normalizeSearch(value) {
  return text(value).normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

export function seriesInfo(id) {
  return SERIES[id] || { label: id || "その他", color: "#596579" };
}

export function eventSeries(event) {
  return Array.isArray(event?.series) ? event.series.filter(Boolean) : [];
}

export function seriesLabel(event) {
  return eventSeries(event).map((id) => seriesInfo(id).label).join(" / ");
}

export function performances(event) {
  return Array.isArray(event?.performances) ? event.performances.filter(Boolean) : [];
}

export function songs(performance) {
  return (Array.isArray(performance?.setlist) ? performance.setlist : []).filter(
    (item) => item && text(item.title).trim()
  );
}

export function latestDate(event) {
  return performances(event).map((p) => text(p.date)).sort().at(-1) || "";
}

/**
 * Date used for "newest" ordering: the latest performance that has a setlist, so an
 * upcoming show added ahead of time (empty setlist) doesn't push the event to the top.
 */
export function sortDate(event) {
  const played = performances(event).filter((p) => songs(p).length).map((p) => text(p.date)).sort();
  return played.at(-1) || latestDate(event);
}

/** Newest first by sortDate; ties keep a stable title order. */
export function sortEvents(events) {
  return [...(Array.isArray(events) ? events : [])]
    .filter((event) => event?.id && event?.title)
    .sort((a, b) =>
      sortDate(b).localeCompare(sortDate(a)) || text(a.title).localeCompare(text(b.title), "ja")
    );
}

export function availableSeries(events) {
  return [...new Set(events.flatMap(eventSeries))].sort((a, b) => {
    const ai = SERIES_ORDER.indexOf(a);
    const bi = SERIES_ORDER.indexOf(b);
    if (ai === -1 && bi === -1) return a.localeCompare(b, "ja");
    if (ai === -1) return 1;
    if (bi === -1) return -1;
    return ai - bi;
  });
}

function passesFilters(event, { series = "all", numberedOnly = false } = {}) {
  if (series !== "all" && !eventSeries(event).includes(series)) return false;
  if (numberedOnly && event.numbered !== true) return false;
  return true;
}

export function filterEvents(events, { query = "", series = "all", numberedOnly = false } = {}) {
  const q = normalizeSearch(query);
  return events.filter((event) => {
    if (!passesFilters(event, { series, numberedOnly })) return false;
    if (!q) return true;
    const haystack = normalizeSearch([
      event.title,
      ...eventSeries(event).map((id) => seriesInfo(id).label),
      ...performances(event).flatMap((p) => [p.label, p.venue, p.city])
    ].filter(Boolean).join(" "));
    return haystack.includes(q);
  });
}

// ---- songs -------------------------------------------------------------

export function songArtist(item) {
  return text(item?.artist || (typeof item?.spotify === "object" ? item.spotify?.artist : "")).trim();
}

export function songDisplayTitle(item) {
  const title = text(item?.title).trim();
  const version = text(item?.version).trim();
  return version ? `${title}（${version}）` : title;
}

function identityPart(value) {
  return normalizeSearch(value).replace(/[〜～~]/g, "~").replace(/\s+/g, "");
}

export function songKey(item) {
  return [item?.title, item?.version, songArtist(item)].map(identityPart).join("\u0000");
}

function matchRank(title, q) {
  const normalized = normalizeSearch(title);
  if (normalized === q) return 0;
  if (normalized.startsWith(q)) return 1;
  return 2;
}

/**
 * Songs whose title matches the query, grouped by title + version + artist.
 * Each candidate lists every performance it was played in (once per performance),
 * newest performance first.
 */
export function songCandidates(events, { query = "", series = "all", numberedOnly = false } = {}) {
  const q = normalizeSearch(query);
  if (!q) return [];
  const grouped = new Map();
  for (const event of events) {
    if (!passesFilters(event, { series, numberedOnly })) continue;
    performances(event).forEach((performance, performanceIndex) => {
      const seen = new Set();
      for (const item of songs(performance)) {
        const spotifyTitle = typeof item.spotify === "object" ? item.spotify?.title : "";
        const searchable = [item.title, songDisplayTitle(item), spotifyTitle].map(normalizeSearch);
        if (!searchable.some((value) => value && value.includes(q))) continue;
        const key = songKey(item);
        if (seen.has(key)) continue;
        seen.add(key);
        if (!grouped.has(key)) {
          grouped.set(key, {
            key,
            title: text(item.title).trim(),
            version: text(item.version).trim(),
            artist: songArtist(item),
            occurrences: []
          });
        }
        grouped.get(key).occurrences.push({ event, performance, performanceIndex, item });
      }
    });
  }
  const candidates = [...grouped.values()];
  for (const candidate of candidates) {
    candidate.occurrences.sort((a, b) => text(b.performance.date).localeCompare(text(a.performance.date)));
  }
  return candidates.sort((a, b) =>
    matchRank(a.title, q) - matchRank(b.title, q) ||
    b.occurrences.length - a.occurrences.length ||
    a.title.localeCompare(b.title, "ja")
  );
}

/** Keeps the current pick if still listed; otherwise picks an only/exact match. */
export function defaultCandidateKey(candidates, query, currentKey = "") {
  if (currentKey && candidates.some((c) => c.key === currentKey)) return currentKey;
  if (candidates.length === 1) return candidates[0].key;
  const q = normalizeSearch(query);
  const exact = candidates.filter((c) => normalizeSearch(c.title) === q);
  return exact.length === 1 ? exact[0].key : "";
}

// ---- Spotify -----------------------------------------------------------

/** "available" | "unavailable" | "unregistered" */
export function spotifyState(item) {
  const spotify = item?.spotify;
  if (spotify === "unavailable") return "unavailable";
  if (spotify && typeof spotify === "object" && TRACK_ID.test(text(spotify.id))) return "available";
  return "unregistered";
}

export const BADGE_LABELS = { available: "Spotify", unavailable: "未配信", unregistered: "未登録" };

export function badgeLabel(item) {
  return BADGE_LABELS[spotifyState(item)];
}

export function trackId(item) {
  return spotifyState(item) === "available" ? item.spotify.id : "";
}

export function trackUrl(item) {
  const id = trackId(item);
  return id ? `https://open.spotify.com/track/${id}` : "";
}

export function embedUrl(item) {
  const id = trackId(item);
  return id ? `https://open.spotify.com/embed/track/${id}` : "";
}

export function savedArtwork(item) {
  const url = typeof item?.spotify === "object" ? text(item.spotify?.artwork).trim() : "";
  return /^https:\/\//.test(url) ? url : "";
}

const SPOTIFY_IMAGE = /^(https:\/\/i\.scdn\.co\/image\/ab67616d)(0000b273|00001e02|00004851)([0-9a-f]+)$/;
const IMAGE_SIZES = { large: "0000b273", medium: "00001e02", small: "00004851" };

/** Swaps a Spotify album image URL to 640px (large), 300px (medium) or 64px (small). */
export function artworkSize(url, size = "medium") {
  const match = text(url).match(SPOTIFY_IMAGE);
  return match ? `${match[1]}${IMAGE_SIZES[size] || IMAGE_SIZES.medium}${match[3]}` : text(url);
}

/** Up to `limit` distinct saved artworks of an event, in setlist order. */
export function eventArtworks(event, limit = 4) {
  const found = [];
  for (const performance of performances(event)) {
    for (const item of songs(performance)) {
      const url = savedArtwork(item);
      if (url && !found.includes(url)) found.push(url);
      if (found.length >= limit) return found;
    }
  }
  return found;
}

export function playlistSummary(performance) {
  const list = songs(performance);
  const counts = { total: list.length, available: 0, unavailable: 0, unregistered: 0 };
  for (const item of list) counts[spotifyState(item)] += 1;
  return counts;
}

export function playlistNote({ total, available, unavailable, unregistered }) {
  if (!total) return "この公演のセットリストはまだ登録されていません。";
  if (!available) {
    return unavailable && !unregistered
      ? "この公演の曲はSpotifyで未配信です。"
      : "この公演にはSpotifyへ追加できる曲がまだ登録されていません。";
  }
  if (available === total) return `全${available}曲をセットリストの曲順どおり追加します。`;
  const excluded = [
    unavailable ? `未配信の${unavailable}曲` : "",
    unregistered ? `未登録の${unregistered}曲` : ""
  ].filter(Boolean).join("と");
  return `${available}曲を曲順どおり追加します。${excluded}は除外されます。`;
}

// ---- display helpers ---------------------------------------------------

export function formatDate(value) {
  const match = text(value).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return value ? text(value) : "日程未登録";
  const [, y, m, d] = match.map(Number);
  const weekday = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return `${y}.${m}.${d} (${weekday})`;
}

export function eventDateRange(event) {
  const dates = performances(event).map((p) => text(p.date)).filter(Boolean).sort();
  if (!dates.length) return "日程未登録";
  if (dates[0] === dates.at(-1)) return formatDate(dates[0]);
  return `${formatDate(dates[0])} — ${formatDate(dates.at(-1))}`;
}

export function eventVenues(event) {
  return [...new Set(performances(event).map((p) => text(p.venue).trim()).filter(Boolean))];
}

export function eventSongCount(event) {
  return performances(event).reduce((total, p) => total + songs(p).length, 0);
}

export function performanceLabel(performance, index) {
  return text(performance?.label).trim() || `公演 ${index + 1}`;
}

export function performanceVenue(performance) {
  return [performance?.venue, performance?.city].map((v) => text(v).trim()).filter(Boolean).join(" / ");
}

export function catalogStats(events) {
  return {
    events: events.length,
    performances: events.reduce((total, event) => total + performances(event).length, 0)
  };
}
