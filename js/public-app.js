(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.PublicSetlistApp = api;
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", api.start);
    else api.start();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const SERIES = {
    muse: { label: "μ's", color: "#f05a8a" },
    aqours: { label: "Aqours", color: "#2ba6e9" },
    nijigasaki: { label: "虹ヶ咲", color: "#ef8a33" },
    liella: { label: "Liella!", color: "#9556c9" },
    hasunosora: { label: "蓮ノ空", color: "#4f9d75" },
    "school-idol-musical": { label: "スクールアイドルミュージカル", color: "#ca4f63" },
    yohane: { label: "幻日のヨハネ", color: "#596bb7" },
    ikizulive: { label: "イキヅライブ！", color: "#ef596f" }
  };
  const CATALOG_PAGE_SIZE = 12;

  const state = {
    events: [],
    studyPlaylists: [],
    studySeries: "",
    searchMode: "events",
    eventQuery: "",
    songQuery: "",
    selectedSongKey: "",
    eventSeries: "all",
    songSeries: "all",
    numberedOnly: false,
    visibleCount: CATALOG_PAGE_SIZE,
    catalogScrollY: null,
    selectedEvent: null,
    performanceIndex: 0,
    creatingPlaylist: false,
    creatingTransfer: false,
    creatingStudyPlaylist: false,
    creatingStudyTransfer: false,
    studyResult: null
  };
  const spotifyArtworkRequests = new Map();

  /**
   * @typedef {object} SetlistEvent
   * @property {string} id
   * @property {string} title
   * @property {string[]} [series]
   * @property {object[]} [performances]
   */

  const $ = (selector) => document.querySelector(selector);

  function text(value) {
    return String(value ?? "");
  }

  function normalizeSearch(value) {
    return text(value).normalize("NFKC").toLocaleLowerCase("ja").replace(/\s+/g, " ").trim();
  }

  function seriesInfo(id) {
    return SERIES[id] || { label: id || "その他", color: "#596579" };
  }

  /** @param {SetlistEvent} event */
  function eventSeries(event) {
    return Array.isArray(event?.series) ? event.series.filter(Boolean) : [];
  }

  function isNumberedLive(event) {
    return event?.isNumberedLive === true;
  }

  function eventPerformances(event) {
    return Array.isArray(event?.performances) ? event.performances : [];
  }

  function songs(performance) {
    return (Array.isArray(performance?.setlist) ? performance.setlist : []).filter(
      (item) => !item?.type || item.type === "song"
    );
  }

  function songTitle(item) {
    return text(item?.recording?.displayTitle || item?.recording?.baseTitle || item?.title || item?.spotify?.matchedTitle).trim();
  }

  function songArtist(item) {
    return text(item?.artistHint || item?.spotify?.matchedArtist).trim();
  }

  function songOccurrences(events, queryValue, series = "all", numberedOnly = false) {
    const query = normalizeSearch(queryValue);
    if (!query) return [];
    const matches = [];

    (Array.isArray(events) ? events : []).forEach((event) => {
      if (series !== "all" && !eventSeries(event).includes(series)) return;
      if (numberedOnly && !isNumberedLive(event)) return;
      eventPerformances(event).forEach((performance, performanceIndex) => {
        const seenSongs = new Set();
        songs(performance).forEach((item) => {
          const title = songTitle(item);
          const normalizedTitle = normalizeSearch(title);
          const identity = songIdentity(title, songArtist(item));
          const searchableTitles = [
            title,
            item?.recording?.displayTitle,
            item?.recording?.baseTitle,
            item?.title,
            item?.spotify?.matchedTitle
          ].map(normalizeSearch).filter(Boolean);
          if (!normalizedTitle || seenSongs.has(identity) ||
              !searchableTitles.some((value) => value.includes(query))) return;
          seenSongs.add(identity);
          matches.push({
            event,
            performance,
            performanceIndex,
            item,
            title,
            artist: songArtist(item)
          });
        });
      });
    });

    return matches.sort((a, b) => {
      const rank = (value) => {
        const normalized = normalizeSearch(value);
        if (normalized === query) return 0;
        if (normalized.startsWith(query)) return 1;
        return 2;
      };
      return rank(a.title) - rank(b.title);
    });
  }

  function songIdentity(title, artist) {
    const normalizeIdentityPart = (value) => normalizeSearch(value)
      .replace(/[〜～~]/g, "~")
      .replace(/\s+/g, "");
    return `${normalizeIdentityPart(title)}\u0000${normalizeIdentityPart(artist)}`;
  }

  function songCandidates(events, queryValue, series = "all", numberedOnly = false) {
    const query = normalizeSearch(queryValue);
    const grouped = new Map();
    songOccurrences(events, queryValue, series, numberedOnly).forEach((occurrence) => {
      const key = songIdentity(occurrence.title, occurrence.artist);
      if (!grouped.has(key)) {
        grouped.set(key, {
          key,
          title: occurrence.title,
          artist: occurrence.artist,
          occurrences: []
        });
      }
      grouped.get(key).occurrences.push(occurrence);
    });
    return [...grouped.values()].sort((a, b) => {
      const rank = (value) => {
        const normalized = normalizeSearch(value);
        if (normalized === query) return 0;
        if (normalized.startsWith(query)) return 1;
        return 2;
      };
      return rank(a.title) - rank(b.title) || a.title.localeCompare(b.title, "ja");
    });
  }

  function isSpotifyUnavailable(item) {
    return item?.spotifyMatchPolicy === "unavailable" ||
      item?.spotify?.status === "unavailable" ||
      item?.spotify?.status === "skipped";
  }

  function validSpotifyUri(item) {
    return !isSpotifyUnavailable(item) &&
      /^spotify:track:[A-Za-z0-9]{22}$/.test(text(item?.spotify?.uri));
  }

  function spotifyAvailabilityLabel(item) {
    if (isSpotifyUnavailable(item)) return "未配信";
    return validSpotifyUri(item) ? "Spotify" : "未登録";
  }

  function spotifyTrackId(item) {
    const trackId = text(item?.spotify?.trackId).trim();
    if (/^[A-Za-z0-9]{22}$/.test(trackId)) return trackId;
    const uriMatch = text(item?.spotify?.uri).match(/^spotify:track:([A-Za-z0-9]{22})$/);
    return uriMatch?.[1] || "";
  }

  function spotifyTrackUrl(item) {
    const uriMatch = validSpotifyUri(item)
      ? text(item.spotify.uri).match(/^spotify:track:([A-Za-z0-9]{22})$/)
      : null;
    return uriMatch ? `https://open.spotify.com/track/${uriMatch[1]}` : "";
  }

  // Spotify's official embed player for a single track. The Spotify apps open
  // a track link on its album page, so the embed is how a song is shown alone.
  function spotifyEmbedUrl(item) {
    const trackUrl = spotifyTrackUrl(item);
    return trackUrl ? trackUrl.replace("https://open.spotify.com/track/", "https://open.spotify.com/embed/track/") : "";
  }

  function spotifyArtworkUrl(item) {
    const artworkUrl = text(item?.spotify?.artworkUrl).trim();
    return /^https:\/\//.test(artworkUrl) ? artworkUrl : "";
  }

  async function fetchSpotifyArtwork(trackId) {
    if (!/^[A-Za-z0-9]{22}$/.test(text(trackId))) return "";
    if (spotifyArtworkRequests.has(trackId)) return spotifyArtworkRequests.get(trackId);

    const request = fetch(
      `https://open.spotify.com/oembed?url=${encodeURIComponent(`https://open.spotify.com/track/${trackId}`)}`
    )
      .then(async (response) => {
        if (!response.ok) return "";
        const body = await response.json().catch(() => ({}));
        const thumbnailUrl = text(body.thumbnail_url).trim();
        return /^https:\/\//.test(thumbnailUrl) ? thumbnailUrl : "";
      })
      .catch(() => "");
    spotifyArtworkRequests.set(trackId, request);
    return request;
  }

  function applySetlistArtwork(container, imageUrl, title) {
    if (!container?.isConnected || !imageUrl) return;
    const image = document.createElement("img");
    image.src = imageUrl;
    image.alt = `${title || "楽曲"}のジャケット`;
    image.loading = "lazy";
    image.decoding = "async";
    container.replaceChildren(image);
    container.classList.remove("loading", "placeholder");
    container.removeAttribute("aria-hidden");
  }

  function createSetlistArtwork(item, title, pendingLoads) {
    const artwork = createElement("span", "setlist-artwork placeholder", "♪");
    artwork.setAttribute("aria-hidden", "true");
    if (!validSpotifyUri(item)) return artwork;

    const savedArtwork = spotifyArtworkUrl(item);
    if (savedArtwork) {
      pendingLoads.push({ artwork, imageUrl: savedArtwork, title });
      return artwork;
    }

    const trackId = spotifyTrackId(item);
    if (!trackId) return artwork;
    artwork.classList.add("loading");
    artwork.dataset.spotifyTrackId = trackId;
    pendingLoads.push({ artwork, trackId, title });
    return artwork;
  }

  async function hydrateSetlistArtwork(pendingLoads) {
    const queue = [...pendingLoads];
    const workers = Array.from({ length: Math.min(4, queue.length) }, async () => {
      while (queue.length) {
        const task = queue.shift();
        if (!task?.artwork?.isConnected) continue;
        const imageUrl = task.imageUrl || await fetchSpotifyArtwork(task.trackId);
        if (task.trackId && task.artwork.dataset.spotifyTrackId !== task.trackId) continue;
        task.artwork.classList.remove("loading");
        applySetlistArtwork(task.artwork, imageUrl, task.title);
      }
    });
    await Promise.all(workers);
  }

  function formatDate(value) {
    const match = text(value).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return value || "日程未登録";
    const date = new Date(`${value}T00:00:00`);
    const weekday = ["日", "月", "火", "水", "木", "金", "土"][date.getDay()];
    return `${Number(match[1])}.${Number(match[2])}.${Number(match[3])} (${weekday})`;
  }

  function eventDateRange(event) {
    const dates = eventPerformances(event).map((item) => item?.date).filter(Boolean).sort();
    if (!dates.length) return "日程未登録";
    if (dates[0] === dates[dates.length - 1]) return formatDate(dates[0]);
    return `${formatDate(dates[0])} — ${formatDate(dates[dates.length - 1])}`;
  }

  function latestDate(event) {
    return eventPerformances(event).map((item) => item?.date || "").sort().at(-1) || "";
  }

  function eventSongCount(event) {
    return eventPerformances(event).reduce((total, performance) => total + songs(performance).length, 0);
  }

  function performanceLabel(performance, index) {
    return performance?.label || (performance?.day ? `Day ${performance.day}` : `公演 ${index + 1}`);
  }

  function createElement(tag, className, content) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (content !== undefined) element.textContent = text(content);
    return element;
  }

  function showToast(message, kind = "") {
    const toast = $("#toast");
    toast.textContent = message;
    toast.className = `toast visible${kind ? ` ${kind}` : ""}`;
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => { toast.className = "toast"; }, 4200);
  }

  async function fetchJson(url) {
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) throw new Error(`${url} を読み込めませんでした（${response.status}）`);
    return response.json();
  }

  function normalizeLoadedEvents(value) {
    if (Array.isArray(value)) return value;
    if (Array.isArray(value?.events) && value.events.every((item) => typeof item === "object")) {
      return value.events;
    }
    return value?.id ? [value] : [];
  }

  function localAdminEvents() {
    if (!/^(127\.0\.0\.1|localhost)$/.test(location.hostname)) return [];
    try {
      const database = JSON.parse(localStorage.getItem("setlist_admin_database_v03") || "null");
      return Array.isArray(database?.events) ? database.events : [];
    } catch (_error) {
      return [];
    }
  }

  function normalizeStudyPlaylists(value) {
    return (Array.isArray(value?.playlists) ? value.playlists : [])
      .filter((playlist) => playlist?.series && Array.isArray(playlist?.tracks));
  }

  function localAdminStudyPlaylists() {
    if (!/^(127\.0\.0\.1|localhost)$/.test(location.hostname)) return [];
    try {
      const database = JSON.parse(localStorage.getItem("setlist_admin_database_v03") || "null");
      return database?.studyPlaylists && typeof database.studyPlaylists === "object"
        ? Object.values(database.studyPlaylists)
        : [];
    } catch (_error) {
      return [];
    }
  }

  async function loadEvents() {
    const [manifest, studyDocument] = await Promise.all([
      fetchJson("./data/index.json"),
      fetchJson("./data/study-playlists.json").catch(() => ({ playlists: [] }))
    ]);
    const entries = Array.isArray(manifest?.events) ? manifest.events : [];
    const loaded = await Promise.all(
      entries.map(async (entry) => {
        if (typeof entry === "object") return normalizeLoadedEvents(entry);
        const file = text(entry).replace(/^\.\//, "");
        return normalizeLoadedEvents(await fetchJson(`./data/${file}`)).map((event) => ({
          ...event,
          __dataPath: file
        }));
      })
    );
    const merged = new Map();
    loaded.flat().forEach((event) => {
      if (event?.id && event?.title) merged.set(event.id, event);
    });
    localAdminEvents().forEach((event) => {
      if (!event?.id || !event?.title) return;
      const published = merged.get(event.id);
      merged.set(event.id, { ...event, __dataPath: published?.__dataPath || "" });
    });
    state.events = [...merged.values()];
    state.events.sort((a, b) => latestDate(b).localeCompare(latestDate(a), "ja"));
    const studyBySeries = new Map(
      normalizeStudyPlaylists(studyDocument).map((playlist) => [playlist.series, playlist])
    );
    localAdminStudyPlaylists().forEach((playlist) => {
      if (playlist?.series) studyBySeries.set(playlist.series, playlist);
    });
    state.studyPlaylists = [...studyBySeries.values()];
    renderStats();
    renderStudyPlaylist();
    renderFilters();
    renderCatalog();
    renderRoute();
  }

  function currentStudyPlaylist() {
    return state.studyPlaylists.find((playlist) => playlist.series === state.studySeries) || null;
  }

  function studyTracks(playlist) {
    return (Array.isArray(playlist?.tracks) ? playlist.tracks : []).filter((track) =>
      /^spotify:track:[A-Za-z0-9]{22}$/.test(text(track?.uri))
    );
  }

  function studyTrackRow(track) {
    const row = createElement("li", "study-track-item");
    const artwork = createElement("span", "study-track-artwork", "♪");
    if (/^https:\/\//.test(text(track?.artworkUrl))) {
      const image = document.createElement("img");
      image.src = track.artworkUrl;
      image.alt = "";
      image.loading = "lazy";
      artwork.replaceChildren(image);
    }
    const copy = createElement("a", "study-track-copy");
    copy.href = `https://open.spotify.com/track/${encodeURIComponent(track.trackId || "")}`;
    copy.target = "_blank";
    copy.rel = "noopener noreferrer";
    copy.setAttribute("aria-label", `${track.title || "曲"}をSpotifyで開く`);
    copy.append(
      createElement("strong", "", track.title || "曲名未登録"),
      createElement("span", "", track.artists || track.albumName || "アーティスト未登録")
    );
    row.append(artwork, copy, createElement("time", "study-track-date", track.releaseDate || ""));
    return row;
  }

  function studyReleasePeriod(tracks) {
    const dates = tracks.map((track) => text(track.releaseDate)).filter(Boolean).sort();
    if (!dates.length) return "対象曲なし";
    if (dates[0] === dates.at(-1)) return formatDate(dates[0]);
    return `${formatDate(dates[0])} 〜 ${formatDate(dates.at(-1))}`;
  }

  function renderStudyPlaylist() {
    const section = $("#study-playlist-section");
    section.classList.toggle("hidden", !state.studyPlaylists.length);
    if (!state.studyPlaylists.length) return;
    if (!state.studyPlaylists.some((playlist) => playlist.series === state.studySeries)) {
      state.studySeries = state.studyPlaylists[0].series;
    }
    const select = $("#study-series-select");
    select.replaceChildren(...state.studyPlaylists.map((playlist) => (
      new Option(playlist.seriesLabel || seriesInfo(playlist.series).label, playlist.series)
    )));
    select.value = state.studySeries;

    const playlist = currentStudyPlaylist();
    const tracks = studyTracks(playlist);
    $("#study-cutoff-event").textContent = playlist?.cutoffEventTitle
      ? `${playlist.cutoffEventTitle}（${formatDate(playlist.cutoffDate)}）`
      : formatDate(playlist?.cutoffDate);
    $("#study-release-period").textContent = studyReleasePeriod(tracks);
    $("#study-track-count").textContent = `${tracks.length}曲`;
    $("#study-track-list").replaceChildren(...tracks.map(studyTrackRow));
    $("#study-playlist-note").textContent = tracks.length
      ? `${formatDate(playlist.cutoffDate)}より後に配信された${tracks.length}曲を追加します。`
      : "基準公演以降に配信された新曲はまだありません。";

    const configured = Boolean(window.PublicPlaylistClient?.isConfigured?.());
    const busy = state.creatingStudyPlaylist || state.creatingStudyTransfer;
    const spotifyButton = $("#create-study-playlist-button");
    const transferButton = $("#study-soundiiz-transfer-button");
    spotifyButton.disabled = !tracks.length || !configured || busy;
    transferButton.disabled = !tracks.length || !configured || busy;
    spotifyButton.textContent = state.creatingStudyPlaylist ? "作成しています…" : "Spotifyで作成して開く";
    transferButton.textContent = state.creatingStudyTransfer
      ? "準備しています…"
      : "Apple Music / Amazon Musicで作成して開く";
    const result = $("#study-playlist-result");
    result.replaceChildren();
    if (state.studyResult?.series === state.studySeries) {
      result.append(document.createTextNode(`${state.studyResult.trackCount}曲のプレイリストを用意しました。 `));
      const link = createElement("a", "", "Spotifyで開く ↗");
      link.href = state.studyResult.playlistUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      result.append(link);
      result.classList.remove("hidden");
    } else {
      result.classList.add("hidden");
    }
  }

  function renderStats() {
    $("#event-count").textContent = String(state.events.length);
    $("#performance-count").textContent = String(
      state.events.reduce((total, event) => total + eventPerformances(event).length, 0)
    );
  }

  function availableSeries() {
    return [...new Set(state.events.flatMap(eventSeries))].sort((a, b) => {
      const knownOrder = Object.keys(SERIES);
      const aIndex = knownOrder.indexOf(a);
      const bIndex = knownOrder.indexOf(b);
      if (aIndex === -1 && bIndex === -1) return a.localeCompare(b, "ja");
      if (aIndex === -1) return 1;
      if (bIndex === -1) return -1;
      return aIndex - bIndex;
    });
  }

  function renderFilters() {
    const container = $("#series-filters");
    container.replaceChildren();
    const selectedSeries = state.searchMode === "songs" ? state.songSeries : state.eventSeries;
    const filters = [{ id: "all", label: "すべて" }, ...availableSeries().map((id) => ({ id, label: seriesInfo(id).label }))];
    filters.forEach((filter) => {
      const button = createElement("button", `filter-chip${selectedSeries === filter.id ? " active" : ""}`, filter.label);
      button.type = "button";
      button.dataset.series = filter.id;
      button.setAttribute("aria-pressed", String(selectedSeries === filter.id));
      button.addEventListener("click", () => {
        if (state.searchMode === "songs") state.songSeries = filter.id;
        else state.eventSeries = filter.id;
        resetVisibleCount();
        renderFilters();
        renderCatalog();
      });
      container.append(button);
    });
  }

  function filteredEvents() {
    const query = normalizeSearch(state.eventQuery);
    return state.events.filter((event) => {
      if (state.eventSeries !== "all" && !eventSeries(event).includes(state.eventSeries)) return false;
      if (state.numberedOnly && !isNumberedLive(event)) return false;
      if (!query) return true;
      const searchable = normalizeSearch([
        event.title,
        ...eventSeries(event).map((id) => seriesInfo(id).label),
        ...eventPerformances(event).flatMap((performance) => [performance?.label, performance?.venue?.name, performance?.venue?.city])
      ].join(" "));
      return searchable.includes(query);
    });
  }

  function eventCard(event) {
    const card = createElement("article", "event-card");
    const primarySeries = seriesInfo(eventSeries(event)[0]);
    card.style.setProperty("--card-accent", primarySeries.color);
    const link = createElement("a");
    link.href = `#/event/${encodeURIComponent(event.id)}`;
    link.setAttribute("aria-label", `${event.title}のセットリストを見る`);

    const series = createElement("p", "event-card-series", eventSeries(event).map((id) => seriesInfo(id).label).join(" / ") || "OTHER");
    const titleElement = createElement("h3", "", event.title);
    const meta = createElement("div", "event-card-meta");
    const date = createElement("span");
    date.append(createElement("b", "", "DATE"), document.createTextNode(eventDateRange(event)));
    const venues = [...new Set(eventPerformances(event).map((item) => item?.venue?.name).filter(Boolean))];
    const venue = createElement("span");
    venue.append(createElement("b", "", "VENUE"), document.createTextNode(venues.join(" / ") || "会場未登録"));
    meta.append(date, venue);

    const bottom = createElement("div", "event-card-bottom");
    const performances = eventPerformances(event).length;
    bottom.append(
      createElement("strong", "", `${performances}公演・全${eventSongCount(event)}曲`),
      createElement("i", "", "→")
    );
    link.append(series, titleElement, meta, bottom);
    card.append(link);
    return card;
  }

  function songResultCard(match) {
    const { event, performance, performanceIndex, item, title, artist } = match;
    const card = createElement("article", "event-card song-result-card");
    const primarySeries = seriesInfo(eventSeries(event)[0]);
    card.style.setProperty("--card-accent", primarySeries.color);
    const link = createElement("a");
    link.href = `#/event/${encodeURIComponent(event.id)}/${encodeURIComponent(performance.id)}`;
    link.setAttribute("aria-label", `${title}が披露された${event.title}のセットリストを見る`);

    const series = createElement("p", "event-card-series", eventSeries(event).map((id) => seriesInfo(id).label).join(" / ") || "OTHER");
    const kicker = createElement("span", "song-result-kicker", "PERFORMANCE");
    const titleElement = createElement("h3", "", event.title);
    const song = createElement("p", "song-result-song", title);
    if (artist) song.append(createElement("span", "", artist));
    const meta = createElement("div", "event-card-meta");
    const live = createElement("span");
    live.append(createElement("b", "", "LIVE"), document.createTextNode(performanceLabel(performance, performanceIndex)));
    const date = createElement("span");
    date.append(createElement("b", "", "DATE"), document.createTextNode(formatDate(performance?.date)));
    const venue = createElement("span");
    venue.append(createElement("b", "", "VENUE"), document.createTextNode(performance?.venue?.name || "-"));
    meta.append(live, date, venue);

    const bottom = createElement("div", "event-card-bottom");
    bottom.append(
      createElement("strong", "", item?.marker || "SETLIST"),
      createElement("i", "", "→")
    );
    link.append(series, kicker, titleElement, song, meta, bottom);
    card.append(link);
    return card;
  }

  function renderSongCandidates(candidates) {
    const panel = $("#song-candidates");
    const select = $("#song-candidate-select");
    panel.classList.toggle("hidden", !candidates.length);
    $("#song-candidate-count").textContent = candidates.length ? `${candidates.length}曲` : "";
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = candidates.length > 1 ? "候補曲を選択してください" : "候補曲";
    placeholder.selected = !state.selectedSongKey;
    placeholder.disabled = Boolean(candidates.length);
    const options = candidates.map((candidate, index) => {
      const option = document.createElement("option");
      option.value = String(index);
      option.textContent = `${candidate.title} — ${candidate.artist || "アーティスト未登録"}（${candidate.occurrences.length}公演）`;
      option.selected = candidate.key === state.selectedSongKey;
      return option;
    });
    select.replaceChildren(placeholder, ...options);
    select.onchange = () => {
      const candidate = candidates[Number.parseInt(select.value, 10)];
      state.selectedSongKey = candidate?.key || "";
      resetVisibleCount();
      renderCatalog();
    };
  }

  function visibleItems(items) {
    return items.slice(0, state.visibleCount);
  }

  function resetVisibleCount() {
    state.visibleCount = CATALOG_PAGE_SIZE;
  }

  function renderLoadMore(total, shown) {
    const button = $("#load-more-button");
    const remaining = Math.max(0, total - shown);
    button.classList.toggle("hidden", remaining === 0);
    button.textContent = `もっと見る（残り${remaining}件）`;
  }

  function showMoreResults() {
    const grid = $("#event-grid");
    const firstNewIndex = grid.children.length;
    state.visibleCount += CATALOG_PAGE_SIZE;
    renderCatalog();
    grid.children[firstNewIndex]?.querySelector("a")?.focus();
  }

  function showCatalogEmpty(summary, title, description) {
    const empty = $("#event-empty");
    $("#result-summary").textContent = summary;
    empty.querySelector("h3").textContent = title;
    empty.querySelector("p").textContent = description;
    empty.classList.remove("hidden");
  }

  function selectDefaultSongCandidate(candidates, query) {
    if (candidates.some((candidate) => candidate.key === state.selectedSongKey)) return;
    const exact = candidates.filter((candidate) => normalizeSearch(candidate.title) === query);
    state.selectedSongKey = exact.length === 1
      ? exact[0].key
      : (candidates.length === 1 ? candidates[0].key : "");
  }

  function renderSongCatalog() {
    const grid = $("#event-grid");
    const empty = $("#event-empty");
    const query = normalizeSearch(state.songQuery);
    const candidates = songCandidates(state.events, state.songQuery, state.songSeries, state.numberedOnly);
    selectDefaultSongCandidate(candidates, query);
    renderSongCandidates(query ? candidates : []);
    const selected = candidates.find((candidate) => candidate.key === state.selectedSongKey);
    const occurrences = selected?.occurrences || [];
    const shown = visibleItems(occurrences);
    grid.classList.add("song-results");
    grid.replaceChildren(...shown.map(songResultCard));
    renderLoadMore(occurrences.length, shown.length);

    if (!query) {
      showCatalogEmpty("曲名を入力してください", "曲名から公演を逆引き", "曲名の一部でも検索できます。");
      return;
    }
    if (!candidates.length) {
      showCatalogEmpty("候補曲は0件です", "該当する曲がありません", "曲名やシリーズを変えてお試しください。");
      return;
    }
    if (!selected) {
      showCatalogEmpty(
        `${candidates.length}曲の候補があります`,
        "候補曲を選択してください",
        "曲名とアーティスト名を確認して1曲選んでください。"
      );
      return;
    }
    $("#result-summary").textContent = `${selected.title}：${occurrences.length}公演で披露`;
    empty.classList.add("hidden");
  }

  function renderEventCatalog() {
    const grid = $("#event-grid");
    const empty = $("#event-empty");
    renderSongCandidates([]);
    const events = filteredEvents();
    const shown = visibleItems(events);
    grid.classList.remove("song-results");
    grid.replaceChildren(...shown.map(eventCard));
    renderLoadMore(events.length, shown.length);
    $("#result-summary").textContent = shown.length < events.length
      ? `${events.length}件の公演（新しい順に${shown.length}件を表示）`
      : `${events.length}件の公演`;
    empty.querySelector("h3").textContent = "該当する公演がありません";
    empty.querySelector("p").textContent = "検索語やシリーズを変えてお試しください。";
    empty.classList.toggle("hidden", events.length > 0);
  }

  function renderCatalog() {
    if (state.searchMode === "songs") {
      renderSongCatalog();
      return;
    }
    renderEventCatalog();
  }

  function routeParts() {
    const hash = location.hash || "#/";
    if (!hash.startsWith("#/")) return { view: "catalog", anchor: hash.slice(1) };
    const parts = hash.slice(2).split("/").filter(Boolean).map((part) => decodeURIComponent(part));
    if (parts[0] === "event" && parts[1]) return { view: "event", id: parts[1], performanceId: parts[2] || "" };
    return { view: "catalog", anchor: "" };
  }

  function renderRoute() {
    const route = routeParts();
    const catalogVisible = !$("#catalog-view").classList.contains("hidden");
    const returningFromDetail = !$("#detail-view").classList.contains("hidden");
    if (route.view === "event") {
      if (catalogVisible) state.catalogScrollY = window.scrollY;
      const event = state.events.find((item) => item.id === route.id);
      if (!event) {
        if (state.events.length) showToast("指定された公演が見つかりません。", "error");
        showCatalog();
        return;
      }
      const eventChanged = state.selectedEvent?.id !== event.id;
      const routedPerformanceIndex = route.performanceId
        ? eventPerformances(event).findIndex((performance) => performance?.id === route.performanceId)
        : -1;
      state.selectedEvent = event;
      state.performanceIndex = routedPerformanceIndex >= 0
        ? routedPerformanceIndex
        : (eventChanged
          ? 0
          : Math.min(state.performanceIndex, Math.max(0, eventPerformances(event).length - 1)));
      renderDetail();
      showDetail();
      return;
    }
    showCatalog();
    if (route.anchor) {
      requestAnimationFrame(() => document.getElementById(route.anchor)?.scrollIntoView());
    } else if (returningFromDetail && state.catalogScrollY !== null) {
      const top = state.catalogScrollY;
      requestAnimationFrame(() => window.scrollTo({ top, behavior: "instant" }));
    }
  }

  function showCatalog() {
    $("#catalog-view").classList.remove("hidden");
    $("#detail-view").classList.add("hidden");
    state.selectedEvent = null;
    document.title = "Setlist Playlists";
  }

  function showDetail() {
    $("#catalog-view").classList.add("hidden");
    $("#detail-view").classList.remove("hidden");
    window.scrollTo({ top: 0, behavior: "auto" });
  }

  function renderDetail() {
    const event = state.selectedEvent;
    const performances = eventPerformances(event);
    const performance = performances[state.performanceIndex];
    const primarySeries = eventSeries(event).map((id) => seriesInfo(id).label).join(" / ");
    $("#detail-series").textContent = primarySeries || "OTHER";
    $("#detail-title").textContent = event.title;
    $("#detail-total-count").textContent = String(eventSongCount(event));
    document.title = `${event.title} | Setlist Playlists`;

    const source = Array.isArray(event.sources) ? event.sources.find((item) => item?.url) : null;
    const sourceLink = $("#detail-source");
    sourceLink.classList.toggle("hidden", !source);
    if (source) {
      sourceLink.href = source.url;
      sourceLink.textContent = `${source.name || "情報元"}を見る ↗`;
    }

    renderPerformanceTabs(performances);
    renderPerformance(performance);
  }

  function renderPerformanceTabs(performances) {
    const tabs = $("#performance-tabs");
    const select = $("#performance-select");
    tabs.replaceChildren();
    select.replaceChildren();
    performances.forEach((performance, index) => {
      const label = performanceLabel(performance, index);
      const tab = createElement("button", "performance-tab", label);
      tab.type = "button";
      tab.role = "tab";
      tab.setAttribute("aria-selected", String(index === state.performanceIndex));
      tab.addEventListener("click", () => {
        state.performanceIndex = index;
        history.replaceState(null, "", `#/event/${encodeURIComponent(state.selectedEvent.id)}/${encodeURIComponent(performance.id)}`);
        renderDetail();
      });
      tabs.append(tab);

      const option = document.createElement("option");
      option.value = String(index);
      option.textContent = label;
      option.selected = index === state.performanceIndex;
      select.append(option);
    });
    syncPerformanceTabsHeight();
  }

  function syncPerformanceTabsHeight() {
    window.requestAnimationFrame(() => {
      const tabs = $("#performance-tabs");
      const shouldOffsetPlaylist = window.matchMedia("(min-width: 961px)").matches &&
        window.getComputedStyle(tabs).display !== "none";
      const height = shouldOffsetPlaylist ? Math.ceil(tabs.getBoundingClientRect().height) : 0;
      document.documentElement.style.setProperty("--performance-tabs-height", `${height}px`);
    });
  }

  function setSearchMode(mode) {
    state.searchMode = mode === "songs" ? "songs" : "events";
    const songMode = state.searchMode === "songs";
    $("#search-mode-events").classList.toggle("active", !songMode);
    $("#search-mode-events").setAttribute("aria-pressed", String(!songMode));
    $("#search-mode-songs").classList.toggle("active", songMode);
    $("#search-mode-songs").setAttribute("aria-pressed", String(songMode));
    $("#events-title").textContent = songMode ? "曲名から公演を探す" : "公演を探す";
    $("#events-description").textContent = songMode
      ? "候補曲を1曲選ぶと、その曲が披露された公演を逆引きできます。"
      : "公演名や会場名で検索できます。";
    $("#event-search-box").classList.toggle("hidden", songMode);
    $("#song-search-box").classList.toggle("hidden", !songMode);
    resetVisibleCount();
    renderFilters();
    renderCatalog();
    $(songMode ? "#song-search" : "#event-search").focus();
  }

  function closeSetlistPlayers() {
    const list = $("#setlist-body");
    list.querySelectorAll(".setlist-player").forEach((player) => player.remove());
    list.querySelectorAll(".setlist-item.player-open").forEach((row) => row.classList.remove("player-open"));
    list.querySelectorAll(".setlist-title-button[aria-expanded=\"true\"]").forEach((button) => {
      button.setAttribute("aria-expanded", "false");
      button.removeAttribute("aria-controls");
    });
  }

  function toggleSetlistPlayer(row, button, embedUrl, title, playerId) {
    const wasOpen = row.classList.contains("player-open");
    // Removing the iframe also stops any song that is playing in it.
    closeSetlistPlayers();
    if (wasOpen) return;

    const player = createElement("div", "setlist-player");
    player.id = playerId;
    const frame = document.createElement("iframe");
    frame.src = embedUrl;
    frame.title = `${title}のSpotifyプレーヤー`;
    frame.allow = "autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture";
    frame.loading = "lazy";
    player.append(frame);
    row.append(player);
    row.classList.add("player-open");
    button.setAttribute("aria-expanded", "true");
    button.setAttribute("aria-controls", playerId);
  }

  function createSpotifyWebLink(className, trackUrl, label = "") {
    const link = createElement("a", className, label);
    link.href = trackUrl;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    return link;
  }

  function renderPerformance(performance) {
    const setlist = songs(performance);
    $("#performance-date").textContent = formatDate(performance?.date);
    $("#performance-venue").textContent = [performance?.venue?.name, performance?.venue?.city].filter(Boolean).join(" / ") || "会場未登録";
    $("#track-count").textContent = `${setlist.length}曲`;

    const list = $("#setlist-body");
    const pendingArtworkLoads = [];
    list.replaceChildren(...setlist.map((item, index) => {
      const row = createElement("li", "setlist-item");
      const marker = createElement("span", "setlist-marker", item?.marker || `M${String(index + 1).padStart(2, "0")}`);
      const titleWrap = createElement("div", "setlist-title");
      const recording = item?.recording || {};
      const title = recording.displayTitle || recording.baseTitle || item?.title || "曲名未登録";
      const titleText = createElement("strong", "", title);
      const artistText = item?.artistHint ? createElement("span", "", item.artistHint) : null;
      const artwork = createSetlistArtwork(item, title, pendingArtworkLoads);
      const trackUrl = spotifyTrackUrl(item);
      if (!trackUrl) {
        titleWrap.append(titleText);
        if (artistText) titleWrap.append(artistText);
        const match = createElement("span", "spotify-match unavailable", spotifyAvailabilityLabel(item));
        row.append(marker, artwork, titleWrap, match);
        return row;
      }

      // The title and the artwork open this song's Spotify player under the row;
      // the badge opens the web page. The artwork does the same as the title,
      // so it stays out of the tab order and screen readers.
      const embedUrl = spotifyEmbedUrl(item);
      const playerId = `setlist-player-${index + 1}`;
      const titleButton = createElement("button", "setlist-title-button");
      titleButton.type = "button";
      titleButton.setAttribute("aria-expanded", "false");
      titleButton.setAttribute("aria-label", `${title}をこのページで再生`);
      titleButton.append(titleText);
      titleWrap.append(titleButton);
      if (artistText) titleWrap.append(artistText);
      const artworkButton = createElement("button", "setlist-artwork-button");
      artworkButton.type = "button";
      artworkButton.tabIndex = -1;
      artworkButton.setAttribute("aria-hidden", "true");
      artworkButton.append(artwork);
      for (const button of [titleButton, artworkButton]) {
        button.addEventListener("click", () => toggleSetlistPlayer(row, titleButton, embedUrl, title, playerId));
      }
      const match = createSpotifyWebLink("spotify-match spotify-link", trackUrl, "Spotify");
      match.append(createElement("span", "spotify-link-arrow", "↗"));
      match.title = "Spotifyのウェブ版で開く";
      match.setAttribute("aria-label", `${title}をSpotifyのウェブ版で開く（新しいタブ）`);
      row.append(marker, artworkButton, titleWrap, match);
      return row;
    }));
    hydrateSetlistArtwork(pendingArtworkLoads);
    renderPlaylistPanel(performance);
  }

  function renderPlaylistPanel(performance) {
    const setlist = songs(performance);
    const available = setlist.filter(validSpotifyUri);
    const unavailable = setlist.filter(isSpotifyUnavailable);
    const unregistered = setlist.length - available.length - unavailable.length;
    $("#playlist-available-count").textContent = `${available.length} / ${setlist.length}曲`;

    const note = $("#playlist-note");
    if (!available.length) {
      if (unavailable.length && !unregistered) {
        note.textContent = "この公演の曲はSpotifyで未配信です。";
      } else {
        note.textContent = "この公演にはSpotifyへ追加できる曲がまだ登録されていません。";
      }
    } else if (unavailable.length || unregistered) {
      const excluded = [
        unavailable.length ? `未配信の${unavailable.length}曲` : "",
        unregistered ? `未登録の${unregistered}曲` : ""
      ].filter(Boolean).join("と");
      note.textContent = `${available.length}曲を曲順どおり追加します。${excluded}は除外されます。`;
    } else {
      note.textContent = `全${available.length}曲をセットリストの曲順どおり追加します。`;
    }

    const button = $("#create-playlist-button");
    const transferButton = $("#soundiiz-transfer-button");
    const published = Boolean(state.selectedEvent?.__dataPath && performance?.id);
    const apiConfigured = Boolean(window.PublicPlaylistClient?.isConfigured?.());
    button.disabled = !available.length || !published || !apiConfigured || state.creatingPlaylist || state.creatingTransfer;
    button.textContent = state.creatingPlaylist
      ? "作成しています…"
      : (!published
        ? "GitHub公開後に作成できます"
        : (!apiConfigured ? "プレイリスト作成機能は準備中" : "Spotifyで作成して開く"));
    transferButton.disabled = !available.length || !published || !apiConfigured || state.creatingPlaylist || state.creatingTransfer;
    transferButton.textContent = state.creatingTransfer
      ? "準備しています…"
      : "Apple Music / Amazon Musicで作成して開く";
    $("#playlist-result").classList.add("hidden");
  }

  async function createPlaylist() {
    const event = state.selectedEvent;
    const performance = eventPerformances(event)[state.performanceIndex];
    const setlist = songs(performance);
    const uris = setlist.filter(validSpotifyUri).map((item) => item.spotify.uri);
    if (!uris.length || state.creatingPlaylist || state.creatingTransfer) return;

    state.creatingPlaylist = true;
    renderPlaylistPanel(performance);
    try {
      if (!window.PublicPlaylistClient) throw new Error("プレイリスト作成機能を読み込めませんでした。");
      const playlist = await window.PublicPlaylistClient.requestPlaylist({
        eventPath: event.__dataPath,
        performanceId: performance.id
      });
      const result = $("#playlist-result");
      const action = playlist.created ? "作成しました" : "用意されています";
      result.replaceChildren(document.createTextNode(`${playlist.trackCount || uris.length}曲のプレイリストが${action}。 `));
      const link = createElement("a", "", "Spotifyで開く ↗");
      link.href = playlist.playlistUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      result.append(link);
      result.classList.remove("hidden");
      showToast(playlist.created ? "共有プレイリストを作成しました。" : "作成済みのプレイリストを開けます。");
    } catch (error) {
      showToast(error.message, "error");
    } finally {
      state.creatingPlaylist = false;
      const button = $("#create-playlist-button");
      button.disabled = false;
      button.textContent = "Spotifyで作成して開く";
    }
  }

  async function openSoundiizTransfer() {
    const event = state.selectedEvent;
    const performance = eventPerformances(event)[state.performanceIndex];
    const available = songs(performance).filter(validSpotifyUri);
    if (!available.length || !event?.__dataPath || !performance?.id ||
        state.creatingPlaylist || state.creatingTransfer) return;

    const button = $("#soundiiz-transfer-button");
    state.creatingTransfer = true;
    button.disabled = true;
    button.textContent = "準備しています…";
    try {
      if (!window.PublicPlaylistClient) throw new Error("移行機能を読み込めませんでした。");
      const transfer = await window.PublicPlaylistClient.requestSoundiizTransfer({
        eventPath: event.__dataPath,
        performanceId: performance.id
      });
      showToast(`${transfer.trackCount || available.length}曲のプレイリストを準備しました。`);
      window.location.assign(transfer.shareUrl);
    } catch (error) {
      showToast(error.message, "error");
    } finally {
      state.creatingTransfer = false;
      button.disabled = false;
      button.textContent = "Apple Music / Amazon Musicで作成して開く";
    }
  }

  async function createStudyPlaylist() {
    const playlist = currentStudyPlaylist();
    if (!playlist || !studyTracks(playlist).length || state.creatingStudyPlaylist) return;
    state.creatingStudyPlaylist = true;
    state.studyResult = null;
    renderStudyPlaylist();
    try {
      const result = await window.PublicPlaylistClient.requestStudyPlaylist({ series: playlist.series });
      state.studyResult = {
        series: playlist.series,
        playlistUrl: result.playlistUrl,
        trackCount: result.trackCount || studyTracks(playlist).length
      };
      showToast(result.created ? "予習プレイリストを作成しました。" : "作成済みの予習プレイリストを開けます。");
    } catch (error) {
      showToast(error.message, "error");
    } finally {
      state.creatingStudyPlaylist = false;
      renderStudyPlaylist();
    }
  }

  async function openStudySoundiizTransfer() {
    const playlist = currentStudyPlaylist();
    if (!playlist || !studyTracks(playlist).length || state.creatingStudyTransfer) return;
    state.creatingStudyTransfer = true;
    renderStudyPlaylist();
    try {
      const transfer = await window.PublicPlaylistClient.requestStudySoundiizTransfer({
        series: playlist.series
      });
      showToast(`${transfer.trackCount || studyTracks(playlist).length}曲のプレイリストを準備しました。`);
      window.location.assign(transfer.shareUrl);
    } catch (error) {
      showToast(error.message, "error");
    } finally {
      state.creatingStudyTransfer = false;
      renderStudyPlaylist();
    }
  }

  function bindEvents() {
    $("#search-mode-events").addEventListener("click", () => setSearchMode("events"));
    $("#search-mode-songs").addEventListener("click", () => setSearchMode("songs"));
    $("#event-search").addEventListener("input", (event) => {
      state.eventQuery = event.target.value;
      resetVisibleCount();
      renderCatalog();
    });
    $("#song-search").addEventListener("input", (event) => {
      state.songQuery = event.target.value;
      state.selectedSongKey = "";
      resetVisibleCount();
      renderCatalog();
    });
    $("#numbered-live-only").addEventListener("change", (event) => {
      state.numberedOnly = event.target.checked;
      resetVisibleCount();
      renderCatalog();
    });
    $("#load-more-button").addEventListener("click", showMoreResults);
    $("#create-playlist-button").addEventListener("click", () => {
      createPlaylist().catch((error) => showToast(error.message, "error"));
    });
    $("#soundiiz-transfer-button").addEventListener("click", () => {
      openSoundiizTransfer().catch((error) => showToast(error.message, "error"));
    });
    $("#study-series-select").addEventListener("change", (event) => {
      state.studySeries = event.target.value;
      state.studyResult = null;
      renderStudyPlaylist();
    });
    $("#create-study-playlist-button").addEventListener("click", () => {
      createStudyPlaylist().catch((error) => showToast(error.message, "error"));
    });
    $("#study-soundiiz-transfer-button").addEventListener("click", () => {
      openStudySoundiizTransfer().catch((error) => showToast(error.message, "error"));
    });
    $("#performance-select").addEventListener("change", (event) => {
      const index = Number.parseInt(event.target.value, 10);
      const performances = eventPerformances(state.selectedEvent);
      if (!Number.isInteger(index) || !performances[index] || index === state.performanceIndex) return;
      state.performanceIndex = index;
      history.replaceState(null, "", `#/event/${encodeURIComponent(state.selectedEvent.id)}/${encodeURIComponent(performances[index].id)}`);
      renderDetail();
    });
    window.addEventListener("resize", syncPerformanceTabsHeight);
    window.addEventListener("hashchange", renderRoute);
  }

  async function start() {
    bindEvents();
    try {
      await loadEvents();
    } catch (error) {
      $("#result-summary").textContent = "公演データを読み込めませんでした";
      $("#event-empty").classList.remove("hidden");
      $("#event-empty h3").textContent = "公演データの読込に失敗しました";
      $("#event-empty p").textContent = error.message;
      showToast(error.message, "error");
    }
  }

  return {
    start,
    formatDate,
    eventDateRange,
    normalizeSearch,
    songTitle,
    songOccurrences,
    songCandidates,
    isNumberedLive,
    isSpotifyUnavailable,
    validSpotifyUri,
    spotifyAvailabilityLabel,
    spotifyTrackId,
    spotifyTrackUrl,
    spotifyEmbedUrl,
    spotifyArtworkUrl,
    fetchSpotifyArtwork,
    normalizeLoadedEvents,
    normalizeStudyPlaylists,
    studyReleasePeriod
  };
});
