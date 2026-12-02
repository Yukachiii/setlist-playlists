import {
  artworkSize,
  availableSeries,
  badgeLabel,
  catalogStats,
  defaultCandidateKey,
  embedUrl,
  eventArtworks,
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
  songs,
  sortEvents,
  spotifyState,
  trackId,
  trackUrl
} from "./lib/catalog.js";
import { eventHref, parseRoute, performanceIndexFor, seriesHref, shareUrl } from "./lib/route.js";
import { createApiClient } from "./lib/api.js";
import { createArtworkLoader } from "./lib/artwork.js";

const CATALOG_URL = "./data/catalog.json";
const SHELF_SIZE = 16;
const SONG_PAGE = 8;
const EVENT_PAGE = 30;
const SITE_TITLE = "Setlist Playlists";

const $ = (selector) => document.querySelector(selector);

const api = createApiClient({
  baseUrl: document.querySelector('meta[name="setlist-playlist-api"]')?.content || ""
});
const artwork = createArtworkLoader({ concurrency: 4 });

const state = {
  events: [],
  loaded: false,
  // search
  query: "",
  series: "all",
  numberedOnly: false,
  songKey: "",
  songLimit: SONG_PAGE,
  eventLimit: EVENT_PAGE,
  // series page
  seriesNumbered: false,
  // event page
  event: null,
  performanceIndex: 0,
  busy: "", // "" | "spotify" | "soundiiz"
  result: null, // { performanceId, playlistUrl, trackCount, created }
  // player: survives navigation, like a music app
  playing: null, // { event, performanceIndex, index }
  // scroll position per hash, restored on back navigation
  scroll: new Map(),
  hash: location.hash
};

// ---- DOM helpers ------------------------------------------------------------

function el(tag, className = "", content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined && content !== null) node.textContent = String(content);
  return node;
}

function link(className, href, content) {
  const node = el("a", className, content);
  node.href = href;
  return node;
}

function externalLink(className, href, content) {
  const node = link(className, href, content);
  node.target = "_blank";
  node.rel = "noopener noreferrer";
  return node;
}

function image(src, alt = "") {
  const node = document.createElement("img");
  node.src = src;
  node.alt = alt;
  node.loading = "lazy";
  node.decoding = "async";
  return node;
}

function button(className, label, onClick) {
  const node = el("button", className, label);
  node.type = "button";
  if (onClick) node.addEventListener("click", onClick);
  return node;
}

let toastTimer = 0;
function showToast(message, kind = "") {
  const toast = $("#toast");
  toast.textContent = message;
  toast.className = `toast visible${kind ? ` ${kind}` : ""}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.className = "toast"; }, 4200);
}

const accentOf = (event) => seriesInfo(eventSeries(event)[0]).color;

function shortDate(value) {
  const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return match ? `${match[1]}.${Number(match[2])}.${Number(match[3])}` : "日程未登録";
}

function firstDate(event) {
  return performances(event).map((p) => String(p.date || "")).filter(Boolean).sort()[0] || "";
}

function cardSubtitle(event) {
  const count = performances(event).length;
  return [shortDate(firstDate(event)), count > 1 ? `${count}公演` : ""].filter(Boolean).join(" · ");
}

// ---- covers & cards ---------------------------------------------------------

/** Square cover: a 2×2 collage of the setlist's artwork, one artwork, or a series-colored tile. */
function cover(event, className = "") {
  const box = el("div", `cover ${className}`.trim());
  box.style.setProperty("--accent", accentOf(event));
  box.setAttribute("aria-hidden", "true");
  const arts = eventArtworks(event, 4);
  if (arts.length >= 4) {
    box.classList.add("cover-grid");
    box.append(...arts.map((url) => image(artworkSize(url, "medium"))));
  } else if (arts.length) {
    box.append(image(artworkSize(arts[0], className.includes("cover-hero") ? "large" : "medium")));
  } else {
    box.classList.add("cover-empty");
    box.append(el("span", "cover-note", "♪"), el("span", "cover-label", seriesLabel(event) || "LIVE"));
    // No saved artwork yet (newly added events): ask Spotify for the first track's cover.
    const first = performances(event).flatMap(songs).map(trackId).find(Boolean);
    if (first) {
      artwork.load(first).then((url) => {
        if (!url) return;
        box.classList.remove("cover-empty");
        box.replaceChildren(image(url));
      });
    }
  }
  return box;
}

function eventCard(event) {
  const card = link("card", eventHref(event.id));
  card.setAttribute("aria-label", `${event.title}（${cardSubtitle(event)}）`);
  card.append(cover(event), el("strong", "card-title", event.title), el("span", "card-sub", cardSubtitle(event)));
  return card;
}

function eventRow(event) {
  const row = link("event-row", eventHref(event.id));
  const text = el("span", "event-row-text");
  text.append(
    el("strong", "", event.title),
    el("span", "", [eventDateRange(event), seriesLabel(event), `${performances(event).length}公演`].filter(Boolean).join(" · "))
  );
  row.append(cover(event, "cover-small"), text, el("span", "chevron", "›"));
  return row;
}

function seriesEvents(id) {
  return state.events.filter((event) => eventSeries(event).includes(id));
}

function seriesTile(id) {
  const info = seriesInfo(id);
  const events = seriesEvents(id);
  const tile = link("tile", seriesHref(id));
  tile.style.setProperty("--accent", info.color);
  tile.append(el("strong", "", info.label), el("span", "", `${events.length}公演`));
  // Prefer an event of this series alone, so joint festivals don't give every tile the same art.
  const own = events.filter((event) => eventSeries(event).length === 1);
  const art = [...own, ...events].map((event) => eventArtworks(event, 1)[0]).find(Boolean);
  if (art) {
    const img = image(artworkSize(art, "medium"));
    img.className = "tile-art";
    tile.append(img);
  }
  return tile;
}

function shelf(title, events, moreHref = "") {
  const section = el("section", "shelf");
  const head = el("div", "shelf-head");
  head.append(el("h2", "", title));
  const tools = el("div", "shelf-tools");
  if (moreHref) tools.append(link("shelf-more", moreHref, "すべて見る"));
  const row = el("div", "shelf-row");
  const scroll = (direction) => row.scrollBy({ left: direction * row.clientWidth * 0.85, behavior: "smooth" });
  const prev = button("icon-button shelf-arrow", "‹", () => scroll(-1));
  const next = button("icon-button shelf-arrow", "›", () => scroll(1));
  prev.setAttribute("aria-label", `${title}を前へ`);
  next.setAttribute("aria-label", `${title}を次へ`);
  tools.append(prev, next);
  head.append(tools);
  row.append(...events.map(eventCard));
  section.append(head, row);
  return section;
}

// ---- sidebar & navigation -----------------------------------------------------

function renderSidebar() {
  $("#side-series").replaceChildren(...availableSeries(state.events).map((id) => {
    const info = seriesInfo(id);
    const item = link("side-series-link", seriesHref(id));
    item.dataset.series = id;
    item.style.setProperty("--accent", info.color);
    item.append(el("span", "dot"), el("span", "", info.label));
    return item;
  }));
}

function markNavigation(route) {
  const section = route.view === "catalog" ? "home" : route.view === "event" ? "" : route.view;
  document.querySelectorAll("[data-nav]").forEach((item) => {
    if (item.dataset.nav === section) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  });
  document.querySelectorAll(".side-series-link").forEach((item) => {
    if (route.view === "series" && item.dataset.series === route.seriesId) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  });
}

// ---- home ------------------------------------------------------------------

function featured(event) {
  const box = link("feature", eventHref(event.id));
  box.style.setProperty("--accent", accentOf(event));
  const text = el("div", "feature-text");
  text.append(
    el("p", "kicker", "最新の公演"),
    el("h2", "", event.title),
    el("p", "feature-meta", [eventDateRange(event), eventVenues(event).slice(0, 2).join(" / ")].filter(Boolean).join(" · ")),
    el("span", "pill pill-light", "セトリを見る")
  );
  box.append(cover(event, "cover-feature"), text);
  return box;
}

function renderHome() {
  const stats = catalogStats(state.events);
  $("#stat-events").textContent = stats.events.toLocaleString("ja-JP");
  $("#stat-performances").textContent = stats.performances.toLocaleString("ja-JP");
  $("#stat-songs").textContent = state.events.reduce((total, event) => total + eventSongCount(event), 0).toLocaleString("ja-JP");

  const content = [];
  if (state.events.length) content.push(featured(state.events[0]));
  content.push(shelf("新着の公演", state.events.slice(1, SHELF_SIZE + 1)));
  content.push(shelf("ナンバリングライブ", state.events.filter((event) => event.numbered === true).slice(0, SHELF_SIZE)));

  const browse = el("section", "shelf");
  const head = el("div", "shelf-head");
  head.append(el("h2", "", "シリーズから探す"));
  const tiles = el("div", "tile-grid");
  tiles.append(...availableSeries(state.events).map(seriesTile));
  browse.append(head, tiles);
  content.push(browse);

  for (const id of availableSeries(state.events)) {
    const events = seriesEvents(id);
    if (events.length) content.push(shelf(seriesInfo(id).label, events.slice(0, SHELF_SIZE), seriesHref(id)));
  }
  $("#home-content").replaceChildren(...content);
}

// ---- search ------------------------------------------------------------------

function renderSearchFilters() {
  const options = [{ id: "all", label: "すべて" }, ...availableSeries(state.events).map((id) => ({ id, label: seriesInfo(id).label }))];
  $("#search-series").replaceChildren(...options.map((option) => {
    const active = state.series === option.id;
    const chip = button(`chip${active ? " active" : ""}`, option.label, () => {
      state.series = option.id;
      resetSearchPaging();
      renderSearchFilters();
      renderSearch();
    });
    if (option.id !== "all") chip.style.setProperty("--accent", seriesInfo(option.id).color);
    chip.setAttribute("aria-pressed", String(active));
    return chip;
  }));
}

function resetSearchPaging() {
  state.songLimit = SONG_PAGE;
  state.eventLimit = EVENT_PAGE;
}

function songArtwork(candidate) {
  const box = el("span", "art art-small");
  box.setAttribute("aria-hidden", "true");
  const saved = candidate.occurrences.map(({ item }) => savedArtwork(item)).find(Boolean);
  if (saved) box.append(image(artworkSize(saved, "small")));
  else box.append(el("span", "art-note", "♪"));
  return box;
}

function songRow(candidate) {
  const wrap = el("li", "song-item");
  const open = state.songKey === candidate.key;
  const row = button("song-row");
  row.setAttribute("aria-expanded", String(open));
  const text = el("span", "song-row-text");
  const title = el("strong", "", candidate.title);
  if (candidate.version) title.append(el("em", "version", candidate.version));
  text.append(title, el("span", "", candidate.artist || "アーティスト未登録"));
  row.append(songArtwork(candidate), text, el("span", "count", `${candidate.occurrences.length}公演`), el("span", "chevron", "›"));
  row.addEventListener("click", () => {
    state.songKey = open ? "" : candidate.key;
    renderSearch();
  });
  wrap.append(row);
  if (open) {
    const list = el("ol", "occurrences");
    list.append(...candidate.occurrences.map(({ event, performance, performanceIndex, item }) => {
      const entry = el("li");
      const target = link("occurrence", eventHref(event.id, performance.id));
      target.style.setProperty("--accent", accentOf(event));
      const text2 = el("span", "occurrence-text");
      text2.append(
        el("strong", "", event.title),
        el("span", "", [performanceLabel(performance, performanceIndex), formatDate(performance.date), performanceVenue(performance)].filter(Boolean).join(" · "))
      );
      target.append(el("span", "occurrence-marker", item.marker || "—"), text2, el("span", "chevron", "›"));
      entry.append(target);
      return entry;
    }));
    wrap.append(list);
  }
  return wrap;
}

function section(title, count, children, moreLabel, onMore) {
  const box = el("section", "result-section");
  const head = el("div", "shelf-head");
  const h = el("h2", "", title);
  if (count !== "") h.append(el("span", "count", String(count)));
  head.append(h);
  box.append(head, ...children);
  if (moreLabel) box.append(button("pill pill-outline more", moreLabel, onMore));
  return box;
}

function renderSearch() {
  if (!state.loaded) return;
  const results = $("#search-results");
  const filters = { query: state.query, series: state.series, numberedOnly: state.numberedOnly };
  const q = normalizeSearch(state.query);

  if (!q && state.series === "all" && !state.numberedOnly) {
    const tiles = el("div", "tile-grid");
    tiles.append(...availableSeries(state.events).map(seriesTile));
    results.replaceChildren(section("シリーズから探す", "", [tiles]));
    return;
  }

  const parts = [];
  if (q) {
    const candidates = songCandidates(state.events, filters);
    state.songKey = defaultCandidateKey(candidates, state.query, state.songKey);
    if (candidates.length) {
      const list = el("ol", "song-list");
      list.append(...candidates.slice(0, state.songLimit).map(songRow));
      const rest = candidates.length - state.songLimit;
      parts.push(section("曲", candidates.length, [list], rest > 0 ? `曲をもっと見る（残り${rest}）` : "", () => {
        state.songLimit += SONG_PAGE * 2;
        renderSearch();
      }));
    }
  }

  const events = filterEvents(state.events, filters);
  if (events.length) {
    const list = el("div", "event-list");
    list.append(...events.slice(0, state.eventLimit).map(eventRow));
    const rest = events.length - state.eventLimit;
    parts.push(section("公演", events.length, [list], rest > 0 ? `公演をもっと見る（残り${rest}）` : "", () => {
      state.eventLimit += EVENT_PAGE;
      renderSearch();
    }));
  }

  if (!parts.length) {
    const empty = el("div", "empty");
    empty.append(el("strong", "", "見つかりませんでした"), el("span", "", "言葉を短くするか、シリーズの絞り込みを外してみてください。"));
    parts.push(empty);
  }
  results.replaceChildren(...parts);
}

// ---- series ------------------------------------------------------------------

function renderSeries(seriesId) {
  const head = $("#series-head");
  const tools = $("#series-tools");
  if (!seriesId) {
    head.style.removeProperty("--accent");
    head.classList.remove("tinted");
    $("#series-kicker").textContent = "ブラウズ";
    $("#series-title").textContent = "シリーズ";
    $("#series-meta").textContent = "";
    tools.hidden = true;
    const tiles = el("div", "tile-grid");
    tiles.append(...availableSeries(state.events).map(seriesTile));
    $("#series-body").replaceChildren(tiles);
    document.title = `シリーズ | ${SITE_TITLE}`;
    return true;
  }

  const all = seriesEvents(seriesId);
  if (!all.length) return false;
  const info = seriesInfo(seriesId);
  head.style.setProperty("--accent", info.color);
  head.classList.add("tinted");
  $("#series-kicker").textContent = "シリーズ";
  $("#series-title").textContent = info.label;
  const stages = all.reduce((total, event) => total + performances(event).length, 0);
  $("#series-meta").textContent = `${all.length}公演 · ${stages}ステージ`;

  const numbered = all.filter((event) => event.numbered === true);
  tools.hidden = !numbered.length;
  tools.replaceChildren(...[["すべて", false], ["ナンバリング", true]].map(([label, value]) => {
    const active = state.seriesNumbered === value;
    const chip = button(`chip${active ? " active" : ""}`, label, () => {
      state.seriesNumbered = value;
      renderSeries(seriesId);
    });
    chip.setAttribute("aria-pressed", String(active));
    return chip;
  }));

  const shown = state.seriesNumbered && numbered.length ? numbered : all;
  const grid = el("div", "card-grid");
  grid.append(...shown.map(eventCard));
  $("#series-body").replaceChildren(grid);
  document.title = `${info.label} | ${SITE_TITLE}`;
  return true;
}

// ---- event page --------------------------------------------------------------

function currentPerformance() {
  return performances(state.event)[state.performanceIndex] || null;
}

function selectPerformance(index) {
  const performance = performances(state.event)[index];
  if (!performance || index === state.performanceIndex) return;
  state.performanceIndex = index;
  history.replaceState(null, "", eventHref(state.event.id, performance.id));
  state.hash = location.hash;
  renderPerformance();
}

function renderEvent() {
  const event = state.event;
  const accent = accentOf(event);
  $("#view-event").style.setProperty("--accent", accent);
  $("#event-cover").replaceWith(Object.assign(cover(event, "cover-hero"), { id: "event-cover" }));
  $("#event-title").textContent = event.title;
  $("#event-meta").textContent = [
    seriesLabel(event),
    eventDateRange(event),
    `${performances(event).length}公演`,
    `全${eventSongCount(event)}曲`
  ].filter(Boolean).join(" · ");
  document.title = `${event.title} | ${SITE_TITLE}`;

  const source = $("#event-source");
  const sourceUrl = String(event.source?.url || "");
  source.hidden = !/^https?:\/\//.test(sourceUrl);
  if (!source.hidden) {
    source.href = sourceUrl;
    source.textContent = `${event.source?.name || "情報元"} ↗`;
  }
  renderPerformance();
}

function renderPerformanceChips() {
  const list = performances(state.event);
  const chips = $("#performance-chips");
  chips.hidden = list.length < 2;
  chips.replaceChildren(...list.map((performance, index) => {
    const selected = index === state.performanceIndex;
    const chip = button(`chip${selected ? " active" : ""}`, performanceLabel(performance, index), () => selectPerformance(index));
    chip.setAttribute("role", "tab");
    chip.setAttribute("aria-selected", String(selected));
    chip.tabIndex = selected ? 0 : -1;
    return chip;
  }));
  chips.querySelector(".active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function trackArtwork(item) {
  const box = el("span", "art");
  box.setAttribute("aria-hidden", "true");
  const show = (url) => {
    if (!url) return;
    box.replaceChildren(image(artworkSize(url, "small")));
    box.classList.remove("loading");
  };
  box.append(el("span", "art-note", "♪"));
  const saved = savedArtwork(item);
  if (saved) show(saved);
  else if (trackId(item)) {
    box.classList.add("loading");
    artwork.load(trackId(item)).then((url) => {
      box.classList.remove("loading");
      show(url);
    });
  }
  return box;
}

function trackRow(item, index) {
  const row = el("li", "track");
  row.dataset.index = String(index);
  const availability = spotifyState(item);
  const playable = availability === "available";
  const main = el(playable ? "button" : "div", "track-main");
  if (playable) {
    main.type = "button";
    main.setAttribute("aria-label", `${item.title}${item.version ? `（${item.version}）` : ""}を試聴`);
    main.addEventListener("click", () => play(state.event, state.performanceIndex, index));
  } else {
    row.classList.add("muted");
  }
  const number = el("span", "track-num");
  number.append(el("span", "track-marker", item.marker || String(index + 1)));
  if (playable) number.append(el("span", "track-play", "▶"));
  number.append(el("span", "track-eq"));
  const text = el("span", "track-text");
  const title = el("strong", "", item.title);
  if (item.version) title.append(el("em", "version", item.version));
  text.append(title, el("span", "", item.artist || (typeof item.spotify === "object" ? item.spotify.artist : "") || ""));
  main.append(number, trackArtwork(item), text);
  row.append(main);
  if (playable) {
    const open = externalLink("track-link", trackUrl(item), "↗");
    open.title = "Spotifyで開く";
    open.setAttribute("aria-label", `${item.title}をSpotifyで開く（新しいタブ）`);
    row.append(open);
  } else {
    row.append(el("span", `tag ${availability}`, badgeLabel(item)));
  }
  return row;
}

function renderPerformance() {
  renderPerformanceChips();
  const performance = currentPerformance();
  const list = songs(performance);
  $("#performance-meta").textContent = [
    formatDate(performance?.date),
    performanceVenue(performance) || "会場未登録",
    `${list.length}曲`
  ].join(" · ");
  $("#tracklist").replaceChildren(...list.map(trackRow));
  $("#tracklist-empty").hidden = list.length > 0;
  renderPlaylistActions();
  markNowPlaying();
}

function renderPlaylistActions() {
  const performance = currentPerformance();
  const summary = playlistSummary(performance);
  $("#playlist-note").textContent = api.configured ? playlistNote(summary) : "プレイリスト作成機能は現在準備中です。";

  const ready = summary.available > 0 && api.configured && Boolean(state.event?.path && performance?.id);
  const result = state.result && state.result.performanceId === performance?.id ? state.result : null;
  const spotifyButton = $("#spotify-button");
  const spotifyOpen = $("#spotify-open");
  spotifyButton.hidden = Boolean(result);
  spotifyOpen.hidden = !result;
  if (result) {
    spotifyOpen.href = result.playlistUrl;
    spotifyOpen.textContent = `Spotifyで開く（${result.trackCount}曲） ↗`;
  }
  spotifyButton.disabled = !ready || Boolean(state.busy);
  spotifyButton.classList.toggle("busy", state.busy === "spotify");
  spotifyButton.textContent = state.busy === "spotify"
    ? "プレイリストを作成中…"
    : `Spotifyで聴く${summary.available ? `（${summary.available}曲）` : ""}`;

  const soundiizButton = $("#soundiiz-button");
  soundiizButton.disabled = !ready || Boolean(state.busy);
  soundiizButton.classList.toggle("busy", state.busy === "soundiiz");
  soundiizButton.textContent = state.busy === "soundiiz" ? "準備しています…" : "Apple Music / Amazon Music";
}

async function createSpotifyPlaylist() {
  const event = state.event;
  const performance = currentPerformance();
  if (!event || !performance || state.busy) return;
  const expected = playlistSummary(performance).available;
  state.busy = "spotify";
  renderPlaylistActions();
  try {
    const playlist = await api.requestPlaylist({ eventPath: event.path, performanceId: performance.id });
    state.result = {
      performanceId: performance.id,
      playlistUrl: playlist.playlistUrl,
      trackCount: Number(playlist.trackCount) || expected,
      created: Boolean(playlist.created)
    };
    showToast(playlist.created ? "プレイリストを作成しました。「Spotifyで開く」から聴けます。" : "プレイリストの準備ができました。「Spotifyで開く」から聴けます。");
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    state.busy = "";
    if (state.event === event) {
      renderPlaylistActions();
      if (state.result?.performanceId === performance.id) $("#spotify-open").focus();
    }
  }
}

async function openSoundiizTransfer() {
  const event = state.event;
  const performance = currentPerformance();
  if (!event || !performance || state.busy) return;
  const expected = playlistSummary(performance).available;
  state.busy = "soundiiz";
  renderPlaylistActions();
  try {
    const transfer = await api.requestSoundiizTransfer({ eventPath: event.path, performanceId: performance.id });
    showToast(`${Number(transfer.trackCount) || expected}曲のプレイリストを準備しました。`);
    window.location.assign(transfer.shareUrl);
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    state.busy = "";
    if (state.event === event) renderPlaylistActions();
  }
}

// ---- sharing -------------------------------------------------------------------

function currentShare() {
  const event = state.event;
  const performance = currentPerformance();
  if (!event) return null;
  const multiple = performances(event).length > 1;
  const siteUrl = new URL("./", location.href).href;
  return {
    url: shareUrl(siteUrl, event.id, multiple && performance ? performance.id : ""),
    title: multiple && performance ? `${event.title} ${performanceLabel(performance, state.performanceIndex)}` : event.title
  };
}

function shareOnX() {
  const share = currentShare();
  if (!share) return;
  const intent = new URL("https://x.com/intent/post");
  intent.searchParams.set("text", `${share.title} のセットリスト`);
  intent.searchParams.set("url", share.url);
  window.open(intent.href, "_blank", "noopener,noreferrer");
}

async function copyShareLink() {
  const share = currentShare();
  if (!share) return;
  if (navigator.share && matchMedia("(pointer: coarse)").matches) {
    try {
      await navigator.share({ title: share.title, url: share.url });
    } catch {
      // closed the share sheet
    }
    return;
  }
  try {
    await navigator.clipboard.writeText(share.url);
    showToast("リンクをコピーしました。Xなどに貼るとカードで表示されます。");
  } catch {
    showToast("コピーできませんでした。", "error");
  }
}

// ---- player ------------------------------------------------------------------

function playableIndex(event, performanceIndex, from, step) {
  const list = songs(performances(event)[performanceIndex]);
  for (let index = from; index >= 0 && index < list.length; index += step) {
    if (spotifyState(list[index]) === "available") return index;
  }
  return -1;
}

function play(event, performanceIndex, index) {
  const item = songs(performances(event)[performanceIndex])[index];
  if (!item || spotifyState(item) !== "available") return;
  state.playing = { event, performanceIndex, index };
  const frame = document.createElement("iframe");
  frame.src = embedUrl(item);
  frame.title = `${item.title}のSpotifyプレーヤー`;
  frame.allow = "autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture";
  frame.loading = "eager";
  $("#player-frame").replaceChildren(frame);
  $("#player").hidden = false;
  document.body.classList.add("has-player");
  updatePlayerButtons();
  markNowPlaying();
}

function step(direction) {
  const playing = state.playing;
  if (!playing) return;
  const next = playableIndex(playing.event, playing.performanceIndex, playing.index + direction, direction);
  if (next >= 0) play(playing.event, playing.performanceIndex, next);
}

function updatePlayerButtons() {
  const playing = state.playing;
  $("#player-prev").disabled = !playing || playableIndex(playing.event, playing.performanceIndex, playing.index - 1, -1) < 0;
  $("#player-next").disabled = !playing || playableIndex(playing.event, playing.performanceIndex, playing.index + 1, 1) < 0;
}

function closePlayer() {
  state.playing = null;
  $("#player-frame").replaceChildren();
  $("#player").hidden = true;
  document.body.classList.remove("has-player");
  markNowPlaying();
}

function markNowPlaying() {
  const playing = state.playing;
  const here = playing && playing.event === state.event && playing.performanceIndex === state.performanceIndex;
  document.querySelectorAll("#tracklist .track").forEach((row) => {
    const active = Boolean(here) && Number(row.dataset.index) === playing.index;
    row.classList.toggle("playing", active);
    const main = row.querySelector("button.track-main");
    if (main) main.setAttribute("aria-current", String(active));
  });
}

// ---- routing -------------------------------------------------------------------

const VIEWS = { catalog: "#view-home", search: "#view-search", series: "#view-series", event: "#view-event" };

function showView(view) {
  for (const [name, selector] of Object.entries(VIEWS)) $(selector).hidden = name !== view;
}

function renderRoute() {
  const route = parseRoute(location.hash);
  const previous = state.hash;
  state.scroll.set(previous, window.scrollY);
  state.hash = location.hash;

  if (!state.loaded) {
    markNavigation(route);
    return;
  }

  if (route.view === "event") {
    const event = state.events.find((item) => item.id === route.eventId);
    if (!event) {
      showToast("指定された公演が見つかりません。", "error");
      history.replaceState(null, "", "#/");
      renderRoute();
      return;
    }
    if (state.event !== event) state.result = null;
    state.event = event;
    state.performanceIndex = performanceIndexFor(event, route.performanceId);
    renderEvent();
  } else if (route.view === "series") {
    if (!renderSeries(route.seriesId)) {
      showToast("指定されたシリーズが見つかりません。", "error");
      history.replaceState(null, "", seriesHref());
      renderRoute();
      return;
    }
  } else if (route.view === "search") {
    document.title = `検索 | ${SITE_TITLE}`;
    renderSearch();
  } else {
    document.title = SITE_TITLE;
  }

  showView(route.view);
  markNavigation(route);

  const saved = state.scroll.get(location.hash);
  const sameEvent = route.view === "event" && parseRoute(previous).eventId === route.eventId;
  if (!sameEvent) window.scrollTo({ top: route.view === "event" ? 0 : saved || 0, behavior: "instant" });
  if (route.view === "search" && !normalizeSearch(state.query)) $("#search-input").focus({ preventScroll: true });
}

// ---- startup -------------------------------------------------------------------

function bindEvents() {
  $("#search-input").addEventListener("input", (event) => {
    state.query = event.target.value;
    state.songKey = "";
    resetSearchPaging();
    renderSearch();
  });
  $("#numbered-only").addEventListener("change", (event) => {
    state.numberedOnly = event.target.checked;
    resetSearchPaging();
    renderSearch();
  });
  $("#performance-chips").addEventListener("keydown", (event) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    const count = performances(state.event).length;
    const next = (state.performanceIndex + (event.key === "ArrowRight" ? 1 : -1) + count) % count;
    selectPerformance(next);
    $("#performance-chips").children[next]?.focus();
  });
  $("#spotify-button").addEventListener("click", createSpotifyPlaylist);
  $("#soundiiz-button").addEventListener("click", openSoundiizTransfer);
  $("#player-prev").addEventListener("click", () => step(-1));
  $("#player-next").addEventListener("click", () => step(1));
  $("#player-close").addEventListener("click", closePlayer);
  $("#share-x").addEventListener("click", shareOnX);
  $("#share-copy").addEventListener("click", copyShareLink);
  if (navigator.share && matchMedia("(pointer: coarse)").matches) $("#share-copy-label").textContent = "共有";
  window.addEventListener("hashchange", renderRoute);
}

async function loadCatalog() {
  const response = await fetch(CATALOG_URL, { cache: "no-cache" });
  if (!response.ok) throw new Error(`公演データを読み込めませんでした（${response.status}）`);
  const body = await response.json();
  return sortEvents(Array.isArray(body?.events) ? body.events : []);
}

async function start() {
  if ("scrollRestoration" in history) history.scrollRestoration = "manual";
  bindEvents();
  renderRoute();
  try {
    state.events = await loadCatalog();
    state.loaded = true;
    renderSidebar();
    renderHome();
    renderSearchFilters();
    renderRoute();
  } catch (error) {
    const failed = el("div", "empty");
    failed.append(el("strong", "", "公演データを読み込めませんでした"), el("span", "", error.message));
    $("#home-content").replaceChildren(failed);
    showView("catalog");
    showToast(error.message, "error");
  }
}

start();
