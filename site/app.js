import {
  availableSeries,
  badgeLabel,
  catalogStats,
  defaultCandidateKey,
  embedUrl,
  eventDateRange,
  eventSeries,
  eventSongCount,
  eventVenues,
  filterEvents,
  formatDate,
  normalizeSearch,
  performanceLabel,
  performanceVenue,
  performances,
  playlistNote,
  playlistSummary,
  savedArtwork,
  seriesInfo,
  seriesLabel,
  songCandidates,
  songDisplayTitle,
  songs,
  sortEvents,
  spotifyState,
  trackId,
  trackUrl
} from "./lib/catalog.js";
import { eventHref, parseRoute, performanceIndexFor } from "./lib/route.js";
import { createApiClient } from "./lib/api.js";
import { createArtworkLoader } from "./lib/artwork.js";

const PAGE_SIZE = 12;
const CATALOG_URL = "./data/catalog.json";

const $ = (selector) => document.querySelector(selector);

const api = createApiClient({
  baseUrl: document.querySelector('meta[name="setlist-playlist-api"]')?.content || ""
});
const artwork = createArtworkLoader({ concurrency: 4 });

const state = {
  events: [],
  loaded: false,
  mode: "events", // "events" | "songs"
  eventQuery: "",
  songQuery: "",
  songKey: "",
  series: "all",
  numberedOnly: false,
  visible: PAGE_SIZE,
  catalogScrollY: null,
  event: null,
  performanceIndex: 0,
  busy: "", // "" | "spotify" | "soundiiz"
  result: null // { performanceId, playlistUrl, trackCount, created }
};

// ---- small DOM helpers ---------------------------------------------------

function el(tag, className = "", content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined && content !== null) node.textContent = String(content);
  return node;
}

function externalLink(className, href, label) {
  const link = el("a", className, label);
  link.href = href;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

function labeled(label, value) {
  const span = el("span");
  span.append(el("b", "", label), document.createTextNode(value));
  return span;
}

let toastTimer = 0;
function showToast(message, kind = "") {
  const toast = $("#toast");
  toast.textContent = message;
  toast.className = `toast visible${kind ? ` ${kind}` : ""}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.className = "toast"; }, 4200);
}

// ---- catalog -------------------------------------------------------------

function renderStats() {
  const stats = catalogStats(state.events);
  $("#event-count").textContent = String(stats.events);
  $("#performance-count").textContent = String(stats.performances);
}

function renderFilters() {
  const container = $("#series-filters");
  const filters = [{ id: "all", label: "すべて" }, ...availableSeries(state.events).map((id) => ({ id, label: seriesInfo(id).label }))];
  container.replaceChildren(...filters.map((filter) => {
    const active = state.series === filter.id;
    const button = el("button", `filter-chip${active ? " active" : ""}`, filter.label);
    button.type = "button";
    button.setAttribute("aria-pressed", String(active));
    button.addEventListener("click", () => {
      state.series = filter.id;
      state.visible = PAGE_SIZE;
      renderFilters();
      renderCatalog();
    });
    return button;
  }));
}

function eventCard(event) {
  const card = el("article", "event-card");
  card.style.setProperty("--card-accent", seriesInfo(eventSeries(event)[0]).color);
  const link = el("a");
  link.href = eventHref(event.id);
  link.setAttribute("aria-label", `${event.title}のセットリストを見る`);

  const meta = el("div", "event-card-meta");
  meta.append(
    labeled("DATE", eventDateRange(event)),
    labeled("VENUE", eventVenues(event).join(" / ") || "会場未登録")
  );
  const bottom = el("div", "event-card-bottom");
  bottom.append(
    el("strong", "", `${performances(event).length}公演・全${eventSongCount(event)}曲`),
    el("i", "", "→")
  );
  link.append(el("p", "event-card-series", seriesLabel(event) || "OTHER"), el("h3", "", event.title), meta, bottom);
  card.append(link);
  return card;
}

function songResultCard({ event, performance, performanceIndex, item }) {
  const card = el("article", "event-card song-result-card");
  card.style.setProperty("--card-accent", seriesInfo(eventSeries(event)[0]).color);
  const link = el("a");
  link.href = eventHref(event.id, performance.id);
  link.setAttribute("aria-label", `${item.title}が披露された${event.title}のセットリストを見る`);

  const song = el("p", "song-result-song", songDisplayTitle(item));
  if (item.artist) song.append(el("span", "", item.artist));
  const meta = el("div", "event-card-meta");
  meta.append(
    labeled("LIVE", performanceLabel(performance, performanceIndex)),
    labeled("DATE", formatDate(performance.date)),
    labeled("VENUE", performanceVenue(performance) || "-")
  );
  const bottom = el("div", "event-card-bottom");
  bottom.append(el("strong", "", item.marker || "SETLIST"), el("i", "", "→"));
  link.append(
    el("p", "event-card-series", seriesLabel(event) || "OTHER"),
    el("span", "song-result-kicker", "PERFORMANCE"),
    el("h3", "", event.title),
    song,
    meta,
    bottom
  );
  card.append(link);
  return card;
}

function renderResults(items, makeCard) {
  const shown = items.slice(0, state.visible);
  $("#result-grid").replaceChildren(...shown.map(makeCard));
  const remaining = items.length - shown.length;
  $("#load-more").hidden = remaining <= 0;
  $("#load-more-button").textContent = `もっと見る（残り${remaining}件）`;
  return shown.length;
}

function setEmpty(title, description) {
  const empty = $("#empty-state");
  empty.hidden = !title;
  if (title) {
    $("#empty-title").textContent = title;
    $("#empty-text").textContent = description;
  }
}

function renderEventCatalog() {
  $("#song-candidates").hidden = true;
  $("#result-grid").classList.remove("song-results");
  const events = filterEvents(state.events, {
    query: state.eventQuery,
    series: state.series,
    numberedOnly: state.numberedOnly
  });
  const shown = renderResults(events, eventCard);
  $("#result-summary").textContent = shown < events.length
    ? `${events.length}件の公演（新しい順に${shown}件を表示）`
    : `${events.length}件の公演`;
  setEmpty(events.length ? "" : "該当する公演がありません", "検索語やシリーズを変えてお試しください。");
}

function renderCandidates(candidates) {
  const panel = $("#song-candidates");
  const select = $("#song-candidate-select");
  panel.hidden = !candidates.length;
  $("#song-candidate-count").textContent = candidates.length ? `${candidates.length}曲` : "";
  const placeholder = new Option(candidates.length > 1 ? "候補曲を選択してください" : "候補曲", "");
  placeholder.disabled = true;
  placeholder.selected = !state.songKey;
  select.replaceChildren(placeholder, ...candidates.map((candidate) => {
    const title = candidate.version ? `${candidate.title}（${candidate.version}）` : candidate.title;
    const option = new Option(
      `${title} — ${candidate.artist || "アーティスト未登録"}（${candidate.occurrences.length}公演）`,
      candidate.key
    );
    option.selected = candidate.key === state.songKey;
    return option;
  }));
}

function renderSongCatalog() {
  $("#result-grid").classList.add("song-results");
  const filters = { query: state.songQuery, series: state.series, numberedOnly: state.numberedOnly };
  const candidates = songCandidates(state.events, filters);
  state.songKey = defaultCandidateKey(candidates, state.songQuery, state.songKey);
  renderCandidates(candidates);
  const selected = candidates.find((candidate) => candidate.key === state.songKey);
  renderResults(selected?.occurrences || [], songResultCard);

  const summary = $("#result-summary");
  if (!normalizeSearch(state.songQuery)) {
    summary.textContent = "曲名を入力してください";
    setEmpty("曲名から公演を逆引き", "曲名の一部でも検索できます。");
  } else if (!candidates.length) {
    summary.textContent = "候補曲は0件です";
    setEmpty("該当する曲がありません", "曲名やシリーズを変えてお試しください。");
  } else if (!selected) {
    summary.textContent = `${candidates.length}曲の候補があります`;
    setEmpty("候補曲を選択してください", "曲名とアーティスト名を確認して1曲選んでください。");
  } else {
    summary.textContent = `${selected.title}：${selected.occurrences.length}公演で披露`;
    setEmpty("");
  }
}

function renderCatalog() {
  if (!state.loaded) return;
  if (state.mode === "songs") renderSongCatalog();
  else renderEventCatalog();
}

function setMode(mode) {
  state.mode = mode === "songs" ? "songs" : "events";
  const songMode = state.mode === "songs";
  for (const [id, active] of [["#mode-events", !songMode], ["#mode-songs", songMode]]) {
    $(id).classList.toggle("active", active);
    $(id).setAttribute("aria-pressed", String(active));
  }
  $("#events-title").textContent = songMode ? "曲名から公演を探す" : "公演を探す";
  $("#events-description").textContent = songMode
    ? "候補曲を1曲選ぶと、その曲が披露された公演を逆引きできます。"
    : "公演名や会場名で検索できます。";
  const input = $("#search-input");
  input.placeholder = songMode ? "曲名で検索" : "公演名・会場名で検索";
  input.value = songMode ? state.songQuery : state.eventQuery;
  state.visible = PAGE_SIZE;
  renderCatalog();
  input.focus();
}

// ---- event page ------------------------------------------------------------

function currentPerformance() {
  return performances(state.event)[state.performanceIndex] || null;
}

function selectPerformance(index) {
  const performance = performances(state.event)[index];
  if (!performance || index === state.performanceIndex) return;
  state.performanceIndex = index;
  history.replaceState(null, "", eventHref(state.event.id, performance.id));
  renderDetail();
}

function renderDetail() {
  const event = state.event;
  $("#detail-series").textContent = seriesLabel(event) || "OTHER";
  $("#detail-title").textContent = event.title;
  $("#detail-total-count").textContent = String(eventSongCount(event));
  document.title = `${event.title} | Setlist Playlists`;

  const source = $("#detail-source");
  const sourceUrl = String(event.source?.url || "");
  source.hidden = !/^https?:\/\//.test(sourceUrl);
  if (!source.hidden) {
    source.href = sourceUrl;
    source.textContent = `${event.source?.name || "情報元"}を見る ↗`;
  }

  renderPerformanceTabs();
  renderPerformance();
}

function renderPerformanceTabs() {
  const list = performances(state.event);
  const tabs = $("#performance-tabs");
  const select = $("#performance-select");
  tabs.hidden = list.length < 2;
  tabs.replaceChildren(...list.map((performance, index) => {
    const selected = index === state.performanceIndex;
    const tab = el("button", "performance-tab", performanceLabel(performance, index));
    tab.type = "button";
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
    tab.addEventListener("click", () => selectPerformance(index));
    return tab;
  }));
  select.replaceChildren(...list.map((performance, index) => {
    const option = new Option(performanceLabel(performance, index), String(index));
    option.selected = index === state.performanceIndex;
    return option;
  }));
  $(".performance-select-wrap").classList.toggle("single", list.length < 2);
  syncTabsHeight();
}

function syncTabsHeight() {
  requestAnimationFrame(() => {
    const tabs = $("#performance-tabs");
    const visible = !tabs.hidden && getComputedStyle(tabs).display !== "none" && matchMedia("(min-width: 961px)").matches;
    const height = visible ? Math.ceil(tabs.getBoundingClientRect().height) : 0;
    document.documentElement.style.setProperty("--performance-tabs-height", `${height}px`);
  });
}

function artworkElement(item, title) {
  const box = el("span", "setlist-artwork placeholder", "♪");
  box.setAttribute("aria-hidden", "true");
  const id = trackId(item);
  if (!id) return box;

  const show = (url) => {
    if (!url) return;
    const image = document.createElement("img");
    image.src = url;
    image.alt = `${title}のジャケット`;
    image.loading = "lazy";
    image.decoding = "async";
    box.replaceChildren(image);
    box.classList.remove("loading", "placeholder");
  };

  const saved = savedArtwork(item);
  if (saved) {
    show(saved);
  } else {
    box.classList.add("loading");
    artwork.load(id).then((url) => {
      box.classList.remove("loading");
      show(url);
    });
  }
  return box;
}

function closePlayers() {
  const list = $("#setlist");
  list.querySelectorAll(".setlist-player").forEach((player) => player.remove());
  list.querySelectorAll(".setlist-item.player-open").forEach((row) => row.classList.remove("player-open"));
  list.querySelectorAll('.setlist-title-button[aria-expanded="true"]').forEach((button) => {
    button.setAttribute("aria-expanded", "false");
  });
}

function togglePlayer(row, button, item, title, playerId) {
  const wasOpen = row.classList.contains("player-open");
  // Removing the iframe also stops anything that is playing.
  closePlayers();
  if (wasOpen) return;
  const player = el("div", "setlist-player");
  player.id = playerId;
  const frame = document.createElement("iframe");
  frame.src = embedUrl(item);
  frame.title = `${title}のSpotifyプレーヤー`;
  frame.allow = "autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture";
  frame.loading = "lazy";
  player.append(frame);
  row.append(player);
  row.classList.add("player-open");
  button.setAttribute("aria-expanded", "true");
}

function setlistRow(item, index) {
  const row = el("li", "setlist-item");
  const title = songDisplayTitle(item) || "曲名未登録";
  const marker = el("span", "setlist-marker", item.marker || `M${String(index + 1).padStart(2, "0")}`);
  const titleWrap = el("div", "setlist-title");
  const titleText = el("strong", "", item.title || "曲名未登録");
  if (item.version) titleText.append(el("em", "setlist-version", item.version));
  const artist = item.artist ? el("span", "setlist-artist", item.artist) : null;
  const art = artworkElement(item, title);
  const availability = spotifyState(item);

  if (availability !== "available") {
    titleWrap.append(titleText);
    if (artist) titleWrap.append(artist);
    row.append(marker, art, titleWrap, el("span", `spotify-badge ${availability}`, badgeLabel(item)));
    return row;
  }

  // Title and artwork open the inline player; the badge opens Spotify's web page.
  const playerId = `setlist-player-${index + 1}`;
  const titleButton = el("button", "setlist-title-button");
  titleButton.type = "button";
  titleButton.setAttribute("aria-expanded", "false");
  titleButton.setAttribute("aria-controls", playerId);
  titleButton.setAttribute("aria-label", `${title}をこのページで再生`);
  titleButton.append(titleText);
  titleWrap.append(titleButton);
  if (artist) titleWrap.append(artist);

  const artButton = el("button", "setlist-artwork-button");
  artButton.type = "button";
  artButton.tabIndex = -1;
  artButton.setAttribute("aria-hidden", "true");
  artButton.append(art);
  for (const button of [titleButton, artButton]) {
    button.addEventListener("click", () => togglePlayer(row, titleButton, item, title, playerId));
  }

  const badge = externalLink("spotify-badge available", trackUrl(item), "Spotify");
  badge.append(el("span", "spotify-badge-arrow", "↗"));
  badge.title = "Spotifyのウェブ版で開く";
  badge.setAttribute("aria-label", `${title}をSpotifyのウェブ版で開く（新しいタブ）`);
  row.append(marker, artButton, titleWrap, badge);
  return row;
}

function renderPerformance() {
  const performance = currentPerformance();
  const list = songs(performance);
  $("#performance-date").textContent = formatDate(performance?.date);
  $("#performance-venue").textContent = performanceVenue(performance) || "会場未登録";
  $("#track-count").textContent = `${list.length}曲`;
  $("#setlist").replaceChildren(...list.map(setlistRow));
  $("#setlist-empty").hidden = list.length > 0;
  renderPlaylistPanel();
}

function renderPlaylistPanel() {
  const performance = currentPerformance();
  const summary = playlistSummary(performance);
  $("#playlist-available-count").textContent = `${summary.available} / ${summary.total}曲`;
  $("#playlist-note").textContent = api.configured
    ? playlistNote(summary)
    : "プレイリスト作成機能は現在準備中です。";

  const ready = summary.available > 0 && api.configured && Boolean(state.event?.path && performance?.id);
  const spotifyButton = $("#spotify-button");
  const soundiizButton = $("#soundiiz-button");
  spotifyButton.disabled = !ready || Boolean(state.busy);
  soundiizButton.disabled = !ready || Boolean(state.busy);
  spotifyButton.textContent = state.busy === "spotify"
    ? "作成しています…"
    : `Spotifyで作成して開く${summary.available ? `（${summary.available}曲）` : ""}`;
  if (state.busy === "soundiiz") soundiizButton.textContent = "準備しています…";
  else soundiizButton.replaceChildren(el("span", "", "Apple Music / Amazon Music"), el("span", "", "で作成して開く"));

  const result = $("#playlist-result");
  const shown = state.result && state.result.performanceId === performance?.id;
  result.hidden = !shown;
  if (shown) {
    const action = state.result.created ? "作成しました" : "用意されています";
    result.replaceChildren(
      document.createTextNode(`${state.result.trackCount}曲のプレイリストが${action}。 `),
      externalLink("", state.result.playlistUrl, "Spotifyで開く ↗")
    );
  }
}

async function createSpotifyPlaylist() {
  const event = state.event;
  const performance = currentPerformance();
  if (!event || !performance || state.busy) return;
  const expected = playlistSummary(performance).available;
  state.busy = "spotify";
  renderPlaylistPanel();
  try {
    const playlist = await api.requestPlaylist({ eventPath: event.path, performanceId: performance.id });
    state.result = {
      performanceId: performance.id,
      playlistUrl: playlist.playlistUrl,
      trackCount: Number(playlist.trackCount) || expected,
      created: Boolean(playlist.created)
    };
    showToast(playlist.created ? "共有プレイリストを作成しました。" : "作成済みのプレイリストを開けます。");
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    state.busy = "";
    if (state.event === event) renderPlaylistPanel();
  }
}

async function openSoundiizTransfer() {
  const event = state.event;
  const performance = currentPerformance();
  if (!event || !performance || state.busy) return;
  const expected = playlistSummary(performance).available;
  state.busy = "soundiiz";
  renderPlaylistPanel();
  try {
    const transfer = await api.requestSoundiizTransfer({ eventPath: event.path, performanceId: performance.id });
    showToast(`${Number(transfer.trackCount) || expected}曲のプレイリストを準備しました。`);
    window.location.assign(transfer.shareUrl);
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    state.busy = "";
    if (state.event === event) renderPlaylistPanel();
  }
}

// ---- routing -------------------------------------------------------------

function showView(view) {
  $("#catalog-view").hidden = view !== "catalog";
  $("#detail-view").hidden = view !== "detail";
}

function renderRoute() {
  const route = parseRoute(location.hash);
  const fromCatalog = !$("#catalog-view").hidden;

  if (route.view === "event") {
    if (!state.loaded) return;
    const event = state.events.find((item) => item.id === route.eventId);
    if (!event) {
      showToast("指定された公演が見つかりません。", "error");
      history.replaceState(null, "", "#/");
      renderRoute();
      return;
    }
    if (fromCatalog) state.catalogScrollY = window.scrollY;
    const changed = state.event !== event;
    state.event = event;
    state.performanceIndex = performanceIndexFor(event, route.performanceId);
    if (changed) state.result = null;
    renderDetail();
    showView("detail");
    if (changed || fromCatalog) window.scrollTo({ top: 0, behavior: "instant" });
    return;
  }

  const fromDetail = !$("#detail-view").hidden;
  state.event = null;
  document.title = "Setlist Playlists";
  showView("catalog");
  if (route.anchor) {
    requestAnimationFrame(() => document.getElementById(route.anchor)?.scrollIntoView());
  } else if (fromDetail && state.catalogScrollY !== null) {
    const top = state.catalogScrollY;
    requestAnimationFrame(() => window.scrollTo({ top, behavior: "instant" }));
  }
}

// ---- startup -------------------------------------------------------------

function bindEvents() {
  $("#mode-events").addEventListener("click", () => setMode("events"));
  $("#mode-songs").addEventListener("click", () => setMode("songs"));
  $("#search-input").addEventListener("input", (event) => {
    if (state.mode === "songs") {
      state.songQuery = event.target.value;
      state.songKey = "";
    } else {
      state.eventQuery = event.target.value;
    }
    state.visible = PAGE_SIZE;
    renderCatalog();
  });
  $("#numbered-only").addEventListener("change", (event) => {
    state.numberedOnly = event.target.checked;
    state.visible = PAGE_SIZE;
    renderCatalog();
  });
  $("#song-candidate-select").addEventListener("change", (event) => {
    state.songKey = event.target.value;
    state.visible = PAGE_SIZE;
    renderCatalog();
  });
  $("#load-more-button").addEventListener("click", () => {
    const grid = $("#result-grid");
    const firstNew = grid.children.length;
    state.visible += PAGE_SIZE;
    renderCatalog();
    grid.children[firstNew]?.querySelector("a")?.focus({ preventScroll: true });
  });
  $("#performance-select").addEventListener("change", (event) => {
    selectPerformance(Number.parseInt(event.target.value, 10));
  });
  $("#performance-tabs").addEventListener("keydown", (event) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    const count = performances(state.event).length;
    const next = (state.performanceIndex + (event.key === "ArrowRight" ? 1 : -1) + count) % count;
    selectPerformance(next);
    $("#performance-tabs").children[next]?.focus();
  });
  $("#spotify-button").addEventListener("click", createSpotifyPlaylist);
  $("#soundiiz-button").addEventListener("click", openSoundiizTransfer);
  window.addEventListener("hashchange", renderRoute);
  window.addEventListener("resize", syncTabsHeight);
}

async function loadCatalog() {
  const response = await fetch(CATALOG_URL, { cache: "no-cache" });
  if (!response.ok) throw new Error(`公演データを読み込めませんでした（${response.status}）`);
  const body = await response.json();
  return sortEvents(Array.isArray(body?.events) ? body.events : []);
}

async function start() {
  bindEvents();
  renderRoute();
  try {
    state.events = await loadCatalog();
    state.loaded = true;
    renderStats();
    renderFilters();
    renderCatalog();
    renderRoute();
  } catch (error) {
    $("#result-summary").textContent = "公演データを読み込めませんでした";
    setEmpty("公演データの読込に失敗しました", error.message);
    showView("catalog");
    showToast(error.message, "error");
  }
}

start();
