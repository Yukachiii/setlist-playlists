// Setlist 管理画面: edits the project's JSON files through the local server.
// Every edit is saved to data/<series>/<id>.json a moment later; "GitHubに公開" pushes them.

import * as api from "./lib/api.js";
import * as spotify from "./lib/spotify.js";
import { buildLibrary, chooseTrack, lookupKnown, normalize, parseSetlist, songKey, spotifyState } from "./lib/match.js";

const SERIES = [
  ["muse", "μ's"], ["aqours", "Aqours"], ["nijigasaki", "虹ヶ咲学園スクールアイドル同好会"], ["liella", "Liella!"],
  ["school-idol-musical", "スクールアイドルミュージカル"], ["hasunosora", "蓮ノ空女学院スクールアイドルクラブ"],
  ["yohane", "幻日のヨハネ"], ["ikizulive", "イキヅライブ！"],
];
const SERIES_NAMES = new Map(SERIES);
const SAVE_DELAY = 700;

const state = {
  events: [],
  choices: {},
  selectedId: null,
  query: "",
  openPerformances: new Set(),
  openGroups: new Set(),
  showInfo: false,
  publish: null,
  llfansIndex: null,
  addTab: "llfans",
  addSelected: new Set(),
};

// Per-event save bookkeeping: the ID the file is stored under, pending timer, in-flight promise.
const saved = new WeakMap();
let saveError = "";

const $ = (selector) => document.querySelector(selector);

/** Tiny element builder: h("button", {class: "x", onclick}, "text", child). */
function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith("on")) element.addEventListener(key.slice(2), value);
    else if (key === "class") element.className = value;
    else if (key === "dataset") Object.assign(element.dataset, value);
    else if (key in element && key !== "list") element[key] = value;
    else element.setAttribute(key, value === true ? "" : value);
  }
  element.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return element;
}

function toast(message, kind = "") {
  const element = $("#toast");
  element.textContent = message;
  element.className = `toast ${kind}`;
  element.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { element.hidden = true; }, kind === "error" ? 8000 : 4000);
}

// ---------- data helpers ----------

const seriesName = (id) => SERIES_NAMES.get(id) || id;
const selectedEvent = () => state.events.find((event) => event.id === state.selectedId) || null;
const allSongs = (event) => event.performances.flatMap((performance) => performance.setlist);
const unsetCount = (event) => allSongs(event).filter((song) => spotifyState(song) === "unset").length;

function dateRange(event) {
  const dates = event.performances.map((performance) => performance.date).filter(Boolean).sort();
  if (!dates.length) return "日付未設定";
  const first = dates[0].replaceAll("-", ".");
  const last = dates.at(-1).replaceAll("-", ".");
  return first === last ? first : `${first} – ${last}`;
}

const latestDate = (event) => event.performances.map((performance) => performance.date).filter(Boolean).sort().at(-1) || "";

function uniqueId(base, taken) {
  let id = base;
  for (let suffix = 2; taken.has(id); suffix += 1) id = `${base}-${suffix}`;
  return id;
}

function newPerformanceId(event) {
  const taken = new Set(event.performances.map((performance) => performance.id));
  return uniqueId(`${event.id}-${event.performances.length + 1}`, taken);
}

// ---------- saving ----------

function setSaveState() {
  const pending = state.events.some((event) => saved.get(event)?.timer || saved.get(event)?.running);
  const element = $("#save-state");
  element.className = `pill ${saveError ? "error" : pending ? "busy" : "ok"}`;
  element.textContent = saveError ? `保存できませんでした: ${saveError}` : pending ? "保存中…" : "保存済み";
  element.title = saveError;
}

/** Save this event to its file a moment after the last edit. */
function scheduleSave(event) {
  const entry = saved.get(event);
  clearTimeout(entry.timer);
  entry.timer = setTimeout(() => {
    entry.timer = null;
    saveNow(event);
  }, SAVE_DELAY);
  setSaveState();
}

async function saveNow(event) {
  const entry = saved.get(event);
  clearTimeout(entry.timer);
  entry.timer = null;
  if (entry.running) {
    entry.again = true;
    return entry.running;
  }
  entry.running = (async () => {
    try {
      do {
        entry.again = false;
        await api.saveEvent(event, entry.id);
        entry.id = event.id;
      } while (entry.again);
      saveError = "";
    } catch (error) {
      saveError = error.message;
    } finally {
      entry.running = null;
      setSaveState();
      refreshPublishStatus();
    }
  })();
  setSaveState();
  return entry.running;
}

async function flushSaves() {
  await Promise.all(state.events.map((event) => {
    const entry = saved.get(event);
    return entry.timer || entry.running ? saveNow(event) : null;
  }));
  return !saveError;
}

function register(event) {
  saved.set(event, { id: event.id, timer: null, running: null, again: false });
  return event;
}

async function saveChoices() {
  try {
    await api.saveChoices(state.choices);
  } catch (error) {
    toast(`確定履歴を保存できませんでした: ${error.message}`, "error");
  }
}

// ---------- top bar ----------

function renderSpotify() {
  const connected = spotify.isConnected();
  $("#spotify-state").textContent = connected ? `Spotify: ${spotify.accountName() || "接続中"}` : "Spotify未接続";
  $("#spotify-state").classList.toggle("connected", connected);
  $("#spotify-button").textContent = connected ? "接続解除" : "Spotifyに接続";
}

async function refreshPublishStatus() {
  try {
    state.publish = await api.publishStatus();
  } catch (error) {
    state.publish = { ready: false, problem: error.message };
  }
  const status = state.publish;
  const pending = (status.changedFiles || 0) + (status.unpushedCommits || 0);
  const label = $("#publish-state");
  label.textContent = !status.ready ? status.problem : pending ? `未公開の変更 ${status.changedFiles || status.unpushedCommits}件` : "公開サイトと同じ内容";
  label.className = `small ${!status.ready ? "warn" : pending ? "warn" : "muted"}`;
  $("#publish-button").disabled = !status.ready || !pending;
}

async function publish() {
  const button = $("#publish-button");
  if (!(await flushSaves())) {
    toast("保存できていない変更があるため公開を中止しました。", "error");
    return;
  }
  if (!confirm("保存した変更をGitHubへ送ります。数分後に公開サイトへ反映されます。")) return;
  button.disabled = true;
  button.textContent = "公開中…";
  try {
    const result = await api.publish();
    toast(result.committed ? `GitHubへ送りました（${result.revision}）。数分後に公開サイトへ反映されます。` : "送る変更はありませんでした。");
  } catch (error) {
    alert(`GitHubへ送れませんでした。\n${error.message}`);
  } finally {
    button.textContent = "GitHubに公開";
    refreshPublishStatus();
  }
}

// ---------- sidebar ----------

function matchesQuery(event, query) {
  if (!query) return true;
  const haystack = [event.title, event.id, ...event.series.map(seriesName),
    ...event.performances.flatMap((performance) => [performance.label, performance.venue, performance.city])].join(" ");
  return normalize(haystack).includes(query);
}

function renderSidebar() {
  const query = normalize(state.query);
  const visible = state.events.filter((event) => matchesQuery(event, query))
    .sort((a, b) => latestDate(b).localeCompare(latestDate(a)) || a.title.localeCompare(b.title, "ja"));
  const groups = new Map();
  for (const event of visible) {
    const key = event.series[0] || "";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(event);
  }
  const order = (key) => (SERIES_NAMES.has(key) ? SERIES.findIndex(([id]) => id === key) : key ? 90 : 99);
  const selected = selectedEvent();
  const list = $("#event-list");
  const scroll = list.scrollTop;
  list.replaceChildren(...[...groups.entries()].sort(([a], [b]) => order(a) - order(b)).map(([key, events]) => {
    const details = h("details", {
      class: "group",
      open: Boolean(query) || state.openGroups.has(key) || (selected?.series[0] || "") === key,
      ontoggle: (e) => { if (!query) state.openGroups[e.target.open ? "add" : "delete"](key); },
    },
      h("summary", {}, h("span", {}, key ? seriesName(key) : "シリーズ未設定"), h("span", { class: "muted small" }, `${events.length}`)),
      ...events.map((event) => {
        const unset = unsetCount(event);
        return h("button", {
          type: "button",
          class: `event-item${event.id === state.selectedId ? " active" : ""}`,
          onclick: () => select(event.id),
        },
        h("span", { class: "event-item-title" }, event.title),
        h("span", { class: "event-item-meta" },
          dateRange(event), `・${event.performances.length}公演`,
          unset ? h("span", { class: "badge warn" }, `未設定 ${unset}`) : null,
          event.numbered ? h("span", { class: "badge" }, "ナンバリング") : null));
      }));
    return details;
  }));
  list.scrollTop = scroll;
  const total = state.events.length;
  $("#list-summary").textContent = query ? `${visible.length} / ${total}件` : `${total}件・${state.events.reduce((sum, event) => sum + event.performances.length, 0)}公演`;
}

function select(id) {
  state.selectedId = id;
  state.openPerformances.clear();
  state.showInfo = false;
  const event = selectedEvent();
  if (event?.performances.length === 1) state.openPerformances.add(event.performances[0].id);
  localStorage.setItem("setlist_admin_selected", id || "");
  render();
  $("#main").scrollTop = 0;
}

// ---------- main: event ----------

function field(label, input, help) {
  return h("label", { class: "field" }, h("span", {}, label), input, help ? h("small", { class: "muted" }, help) : null);
}

function textInput(value, onChange, props = {}) {
  return h("input", { autocomplete: "off", ...props, value: value ?? "", oninput: (e) => onChange(e.target.value) });
}

function renderEventInfo(event) {
  const update = (apply, rerenderSidebar = false) => (value) => {
    apply(value);
    scheduleSave(event);
    renderHeading(event);
    if (rerenderSidebar) renderSidebar();
  };
  return h("section", { class: "card stack" },
    field("公演名", textInput(event.title, update((v) => { event.title = v; }, true))),
    h("div", { class: "grid two" },
      field("シリーズ", textInput(event.series.join(", "), update((v) => {
        event.series = v.split(/[,、\s]+/).map((item) => item.trim()).filter(Boolean);
      }, true), { placeholder: "例: hasunosora" }), `使えるID: ${SERIES.map(([id]) => id).join(", ")}`),
      field("イベントID", textInput(event.id, (v) => {
        event.id = v.trim();
        state.selectedId = event.id;
        scheduleSave(event);
      }), "保存ファイル名（半角英小文字・数字・ハイフン）")),
    h("label", { class: "check" },
      h("input", { type: "checkbox", checked: event.numbered, onchange: (e) => { event.numbered = e.target.checked; scheduleSave(event); renderSidebar(); renderHeading(event); } }),
      "ナンバリング公演（公開サイトの「ナンバリングのみ」に表示）"),
    h("div", { class: "grid two" },
      field("情報源の名前", textInput(event.source?.name, (v) => { event.source = { ...(event.source || {}), name: v }; scheduleSave(event); }, { placeholder: "例: 公式ページ" })),
      field("情報源のURL", textInput(event.source?.url, (v) => { event.source = { ...(event.source || {}), url: v }; scheduleSave(event); }, { type: "url", placeholder: "https://…" }))));
}

function renderHeading(event) {
  const heading = $("#event-heading");
  if (!heading) return;
  heading.querySelector("h1").textContent = event.title || "（公演名なし）";
  heading.querySelector(".meta").textContent = [
    event.series.map(seriesName).join(" / ") || "シリーズ未設定",
    dateRange(event),
    event.numbered ? "ナンバリング公演" : "",
  ].filter(Boolean).join("　・　");
  const unset = unsetCount(event);
  const find = heading.querySelector("[data-find]");
  find.textContent = unset ? `Spotify未設定の曲を探す（${unset}曲）` : "Spotifyはすべて設定済み";
  find.disabled = !unset;
  find.className = `button ${unset ? "spotify" : ""}`;
}

function renderMain() {
  const main = $("#main");
  const event = selectedEvent();
  if (!event) {
    main.replaceChildren(h("div", { class: "empty" }, h("h2", {}, "公演を選んでください"), h("p", { class: "muted" }, "左の一覧から選ぶか、「＋ 公演を追加」から登録します。")));
    return;
  }
  const heading = h("section", { id: "event-heading", class: "heading" },
    h("div", {}, h("h1", {}), h("p", { class: "meta muted" }),
      h("p", { class: "small links" },
        event.source?.url ? h("a", { href: event.source.url, target: "_blank", rel: "noopener" }, `${event.source.name || "情報源"} ↗`) : null,
        ...(event.llfans || []).map((number) => h("a", { href: `https://ll-fans.jp/data/event/${number}`, target: "_blank", rel: "noopener" }, `LL-Fans ${number} ↗`)))),
    h("div", { class: "row" },
      h("button", { type: "button", dataset: { find: "" }, onclick: () => findUnset(event) }),
      h("button", { type: "button", class: "button", onclick: () => { state.showInfo = !state.showInfo; renderMain(); } }, state.showInfo ? "イベント情報を閉じる" : "イベント情報を編集"),
      h("button", { type: "button", class: "button danger", onclick: () => removeEvent(event) }, "削除")));
  main.replaceChildren(...[
    heading,
    state.showInfo ? renderEventInfo(event) : null,
    ...event.performances.map((performance, index) => renderPerformance(event, performance, index)),
    h("button", { type: "button", class: "button add-performance", onclick: () => addPerformance(event) }, "＋ 公演を追加"),
  ].filter(Boolean));
  renderHeading(event);
}

// ---------- main: performances and setlists ----------

function performanceSummary(performance) {
  const unset = performance.setlist.filter((song) => spotifyState(song) === "unset").length;
  return [
    performance.date ? performance.date.replaceAll("-", ".") : "日付未設定",
    performance.venue || "会場なし",
    `${performance.setlist.length}曲`,
    performance.setlist.length ? (unset ? h("span", { class: "badge warn" }, `Spotify未設定 ${unset}`) : h("span", { class: "badge ok" }, "Spotify設定済み")) : null,
  ];
}

function renderPerformance(event, performance, index) {
  const open = state.openPerformances.has(performance.id);
  const toggle = () => {
    if (open) state.openPerformances.delete(performance.id);
    else state.openPerformances.add(performance.id);
    renderMain();
  };
  const card = h("section", { class: `card performance${open ? " open" : ""}`, dataset: { performance: performance.id } },
    h("button", { type: "button", class: "performance-head", onclick: toggle, "aria-expanded": String(open) },
      h("span", { class: "performance-title" }, performance.label || `公演 ${index + 1}`),
      h("span", { class: "performance-meta" }, ...performanceSummary(performance).map((part) => (typeof part === "string" ? h("span", {}, part) : part))),
      h("span", { class: "chevron", "aria-hidden": "true" }, open ? "▴" : "▾")));
  if (!open) return card;

  const change = (apply) => (value) => { apply(value); scheduleSave(event); };
  card.append(
    h("div", { class: "grid four performance-fields" },
      field("表示名", textInput(performance.label, change((v) => { performance.label = v; }))),
      field("開催日", textInput(performance.date, change((v) => { performance.date = v; renderSidebar(); renderHeading(event); }), { type: "date" })),
      field("会場", textInput(performance.venue, change((v) => { performance.venue = v; }))),
      field("都市・地域", textInput(performance.city, change((v) => { performance.city = v; })))),
    renderSetlist(event, performance),
    h("div", { class: "row spread" },
      h("div", { class: "row" },
        h("button", { type: "button", class: "button", onclick: () => addSong(event, performance) }, "＋ 曲を追加"),
        h("details", { class: "paste" },
          h("summary", { class: "button" }, "まとめて貼り付け"),
          h("div", { class: "paste-box" },
            h("textarea", { rows: 6, placeholder: "M01. Sparkly Spot（104期NEW Ver.）\nM02. AWOKE\nEN01. KNOT（104期 Ver.）" }),
            h("div", { class: "row" },
              h("label", { class: "check" }, h("input", { type: "checkbox" }), "今の曲を置き換える"),
              h("button", { type: "button", class: "button primary", onclick: (e) => pasteSetlist(event, performance, e.target.closest(".paste-box")) }, "追加する"))))),
      h("div", { class: "row" },
        h("label", { class: "small muted id-field" }, "公演ID ",
          textInput(performance.id, (v) => {
            state.openPerformances.delete(performance.id);
            performance.id = v.trim();
            state.openPerformances.add(performance.id);
            scheduleSave(event);
          })),
        h("button", { type: "button", class: "button danger", onclick: () => removePerformance(event, performance) }, "この公演を削除"))));
  return card;
}

function renderSetlist(event, performance) {
  if (!performance.setlist.length) return h("p", { class: "muted empty-setlist" }, "曲がまだありません。「＋ 曲を追加」か「まとめて貼り付け」で入力します。");
  const edit = (song, key) => (value) => {
    if (value.trim()) song[key] = value; else delete song[key];
    scheduleSave(event);
  };
  return h("table", { class: "setlist" },
    h("thead", {}, h("tr", {}, ...["#", "番号", "曲名", "バージョン", "アーティスト", "Spotify", ""].map((label) => h("th", {}, label)))),
    h("tbody", {}, ...performance.setlist.map((song, index) => h("tr", {},
      h("td", { class: "num" }, String(index + 1)),
      h("td", { class: "marker" }, textInput(song.marker, (v) => { song.marker = v.trim(); scheduleSave(event); }, { "aria-label": "番号" })),
      h("td", {}, textInput(song.title, (v) => { song.title = v; scheduleSave(event); }, { "aria-label": "曲名" })),
      h("td", {}, textInput(song.version, edit(song, "version"), { "aria-label": "バージョン" })),
      h("td", {}, textInput(song.artist, edit(song, "artist"), { "aria-label": "アーティスト" })),
      h("td", { class: "spotify-cell" }, spotifyButton(event, performance, song)),
      h("td", { class: "actions" },
        h("button", { type: "button", class: "mini", title: "上へ", disabled: index === 0, onclick: () => moveSong(event, performance, index, -1) }, "↑"),
        h("button", { type: "button", class: "mini", title: "下へ", disabled: index === performance.setlist.length - 1, onclick: () => moveSong(event, performance, index, 1) }, "↓"),
        h("button", { type: "button", class: "mini danger", title: "削除", onclick: () => removeSong(event, performance, index) }, "×"))))));
}

function spotifyButton(event, performance, song) {
  const kind = spotifyState(song);
  const content = kind === "set"
    ? [song.spotify.artwork ? h("img", { src: song.spotify.artwork, alt: "", loading: "lazy" }) : h("span", { class: "art-placeholder" }, "♪"),
      h("span", { class: "track-text" }, h("span", {}, song.spotify.title || "（曲名なし）"), h("small", { class: "muted" }, song.spotify.artist || ""))]
    : [h("span", { class: `badge ${kind === "unset" ? "warn" : ""}` }, kind === "unset" ? "未設定" : "未配信")];
  return h("button", { type: "button", class: `spotify-pick ${kind}`, title: "Spotifyの曲を選ぶ", onclick: () => openPicker(event, [song]) }, ...content);
}

function addSong(event, performance) {
  const last = performance.setlist.at(-1)?.marker || "M00";
  const match = last.match(/^([A-Z]+)(\d+)$/);
  const marker = match ? `${match[1]}${String(Number(match[2]) + 1).padStart(match[2].length, "0")}` : "";
  performance.setlist.push({ marker, title: "新しい曲" });
  scheduleSave(event);
  renderMain();
  state.openPerformances.add(performance.id);
  document.querySelector(`[data-performance="${CSS.escape(performance.id)}"] tbody tr:last-child td:nth-child(3) input`)?.select();
}

function moveSong(event, performance, index, delta) {
  const [song] = performance.setlist.splice(index, 1);
  performance.setlist.splice(index + delta, 0, song);
  scheduleSave(event);
  renderMain();
}

function removeSong(event, performance, index) {
  performance.setlist.splice(index, 1);
  scheduleSave(event);
  renderMain();
  renderSidebar();
}

function pasteSetlist(event, performance, box) {
  const songs = parseSetlist(box.querySelector("textarea").value);
  if (!songs.length) return;
  const replace = box.querySelector("input[type=checkbox]").checked;
  if (replace && performance.setlist.length && !confirm(`今の${performance.setlist.length}曲を置き換えますか？`)) return;
  const library = buildLibrary(state.events, state.choices);
  for (const song of songs) {
    const known = lookupKnown(library, song);
    if (known) song.spotify = known;
  }
  performance.setlist = replace ? songs : [...performance.setlist, ...songs];
  scheduleSave(event);
  renderMain();
  renderSidebar();
  toast(`${songs.length}曲を追加しました。`);
}

function addPerformance(event) {
  const performance = { id: newPerformanceId(event), label: `公演 ${event.performances.length + 1}`, date: "", venue: "", city: "", setlist: [] };
  event.performances.push(performance);
  state.openPerformances.add(performance.id);
  scheduleSave(event);
  renderMain();
  renderSidebar();
}

function removePerformance(event, performance) {
  if (!confirm(`「${performance.label}」（${performance.setlist.length}曲）を削除しますか？`)) return;
  event.performances = event.performances.filter((item) => item !== performance);
  scheduleSave(event);
  renderMain();
  renderSidebar();
}

async function removeEvent(event) {
  if (!confirm(`「${event.title}」を削除しますか？\nファイルも削除されます（GitHubに公開するまでは、公開サイトには残ります）。`)) return;
  const entry = saved.get(event);
  clearTimeout(entry.timer);
  try {
    await entry.running;
    await api.deleteEvent(entry.id);
    state.events = state.events.filter((item) => item !== event);
    select(null);
    toast("削除しました。");
  } catch (error) {
    alert(`削除できませんでした。\n${error.message}`);
  }
  refreshPublishStatus();
}

// ---------- Spotify: automatic fill and the picker ----------

/** Apply a decision to a song and to every other undecided song with the same title+version in the event. */
function decide(event, song, value, remember = true) {
  const key = songKey(song.title, song.version);
  for (const other of allSongs(event)) {
    if (other === song || (spotifyState(other) === "unset" && songKey(other.title, other.version) === key)) {
      if (value) other.spotify = value; else delete other.spotify;
    }
  }
  if (remember) {
    if (value) state.choices[key] = { title: song.title, version: song.version || "", spotify: value };
    else delete state.choices[key];
    saveChoices();
  }
  scheduleSave(event);
}

/** Fill every unset song we can decide without asking; returns {filled, remaining: [{song, candidates}]}. */
async function autoFill(event, { search }) {
  const library = buildLibrary(state.events.filter((item) => item !== event).concat(event), state.choices);
  const unresolved = [];
  let filled = 0;
  for (const song of allSongs(event)) {
    if (spotifyState(song) !== "unset") continue;
    const known = lookupKnown(library, song);
    if (known) {
      song.spotify = known;
      filled += 1;
    } else {
      unresolved.push(song);
    }
  }
  const remaining = [];
  const searched = new Map();
  for (const song of unresolved) {
    if (spotifyState(song) !== "unset") continue; // filled by an earlier song with the same key
    if (!search) {
      remaining.push({ song, candidates: null });
      continue;
    }
    if (!searched.has(song.title)) searched.set(song.title, await spotify.searchTracks(song.title));
    const result = chooseTrack(searched.get(song.title), song);
    if (result.status === "matched") {
      decide(event, song, spotify.savedTrack(result.track), false);
      filled += 1;
    } else {
      remaining.push({ song, candidates: result.candidates });
    }
  }
  if (filled) scheduleSave(event);
  return { filled, remaining };
}

async function findUnset(event) {
  const button = document.querySelector("[data-find]");
  button.disabled = true;
  button.textContent = "探しています…";
  try {
    const { filled, remaining } = await autoFill(event, { search: spotify.isConnected() });
    render();
    if (!remaining.length) {
      toast(filled ? `${filled}曲を自動で設定しました。` : "設定できる曲はありませんでした。");
      return;
    }
    if (!spotify.isConnected()) {
      toast(`${filled}曲を登録済みの情報から設定しました。残り${remaining.length}曲はSpotifyに接続すると探せます。`);
      return;
    }
    if (filled) toast(`${filled}曲を自動で設定しました。残り${remaining.length}曲を選んでください。`);
    openPicker(event, remaining.map((item) => item.song), new Map(remaining.map((item) => [item.song, item.candidates])));
  } catch (error) {
    toast(`Spotifyで探せませんでした: ${error.message}`, "error");
    render();
  }
}

const picker = { event: null, queue: [], position: 0, candidates: new Map() };

function openPicker(event, songs, candidates = new Map()) {
  Object.assign(picker, { event, queue: songs, position: 0, candidates });
  $("#picker-skip").hidden = songs.length < 2;
  $("#picker").showModal();
  showPickerSong();
}

function currentPickerSong() {
  return picker.queue[picker.position];
}

function showPickerSong() {
  const song = currentPickerSong();
  if (!song) {
    $("#picker").close();
    return;
  }
  $("#picker-progress").textContent = picker.queue.length > 1 ? `${picker.position + 1} / ${picker.queue.length}曲目` : "";
  $("#picker-song").replaceChildren(...[
    h("strong", {}, `${song.marker ? `${song.marker}　` : ""}${song.title}`),
    song.version ? h("span", { class: "muted" }, `（${song.version}）`) : null,
    song.artist ? h("span", { class: "muted small" }, `　${song.artist}`) : null].filter(Boolean));
  $("#picker-query").value = song.title;
  const preloaded = picker.candidates.get(song);
  if (preloaded) showResults(preloaded);
  else if (spotify.isConnected()) searchPicker();
  else {
    $("#picker-results").replaceChildren();
    $("#picker-summary").textContent = "Spotifyに接続すると候補を検索できます。";
  }
}

async function searchPicker() {
  const query = $("#picker-query").value.trim();
  if (!query) return;
  $("#picker-summary").textContent = "検索中…";
  $("#picker-results").replaceChildren();
  try {
    showResults(await spotify.searchTracks(query));
  } catch (error) {
    $("#picker-summary").textContent = `検索できませんでした: ${error.message}`;
  }
}

function showResults(tracks) {
  const song = currentPickerSong();
  const current = song?.spotify?.id;
  $("#picker-summary").textContent = tracks.length ? "使う曲を選んでください。" : "見つかりませんでした。検索語を変えて試してください。";
  $("#picker-results").replaceChildren(...tracks.map((item) => h("button", {
    type: "button",
    class: `track${item.id === current ? " current" : ""}`,
    onclick: () => pickerDecide(spotify.savedTrack(item)),
  },
  item.artwork ? h("img", { src: item.artwork, alt: "", loading: "lazy" }) : h("span", { class: "art-placeholder" }, "♪"),
  h("span", { class: "track-text" },
    h("strong", {}, item.title),
    h("span", { class: "muted" }, item.artist),
    h("small", { class: "muted" }, item.album)))));
}

function pickerDecide(value) {
  const song = currentPickerSong();
  if (!song) return;
  decide(picker.event, song, value);
  nextPickerSong();
}

function nextPickerSong() {
  do {
    picker.position += 1;
  } while (currentPickerSong() && spotifyState(currentPickerSong()) !== "unset");
  render();
  showPickerSong();
}

// ---------- adding events ----------

function registered() {
  const numbers = new Set(state.events.flatMap((event) => event.llfans || []));
  const titles = new Set(state.events.map((event) => normalize(event.title)));
  return (item) => numbers.has(item.llfans) || titles.has(normalize(item.title));
}

async function openAdd() {
  state.addSelected.clear();
  $("#add-progress").hidden = true;
  $("#add-dialog").showModal();
  switchAddTab(state.addTab);
  if (!state.llfansIndex) await loadLlfansIndex(false);
}

function switchAddTab(tab) {
  state.addTab = tab;
  document.querySelectorAll("#add-dialog .tab").forEach((button) => button.setAttribute("aria-selected", String(button.dataset.tab === tab)));
  document.querySelectorAll("#add-dialog [data-panel]").forEach((panel) => { panel.hidden = panel.dataset.panel !== tab; });
  updateAddButton();
}

function updateAddButton() {
  const button = $("#add-submit");
  button.textContent = { llfans: `選んだ公演を取り込む（${state.addSelected.size}）`, url: "取り込む", blank: "空の公演を作る" }[state.addTab];
  button.disabled = state.addTab === "llfans" && !state.addSelected.size;
}

async function loadLlfansIndex(refresh) {
  $("#llfans-summary").textContent = "LL-Fansから一覧を取得しています…";
  try {
    state.llfansIndex = (await api.llfansEvents(refresh)).events;
  } catch (error) {
    $("#llfans-summary").textContent = error.message;
    return;
  }
  const series = new Set(state.llfansIndex.flatMap((item) => item.series));
  $("#llfans-series").replaceChildren(h("option", { value: "" }, "すべてのシリーズ"),
    ...SERIES.filter(([id]) => series.has(id)).map(([id, name]) => h("option", { value: id }, name)));
  renderLlfansList();
}

function renderLlfansList() {
  if (!state.llfansIndex) return;
  const isRegistered = registered();
  const query = normalize($("#llfans-search").value);
  const series = $("#llfans-series").value;
  const items = state.llfansIndex.filter((item) => !isRegistered(item))
    .filter((item) => (!series || item.series.includes(series)) && (!query || normalize(item.title).includes(query)));
  $("#llfans-summary").textContent = `未登録 ${items.length}件（選んだ公演: ${state.addSelected.size}件）`;
  $("#llfans-list").replaceChildren(...items.map((item) => h("label", { class: "check-item" },
    h("input", {
      type: "checkbox",
      checked: state.addSelected.has(item.llfans),
      onchange: (e) => {
        if (e.target.checked) state.addSelected.add(item.llfans); else state.addSelected.delete(item.llfans);
        updateAddButton();
        $("#llfans-summary").textContent = `未登録 ${items.length}件（選んだ公演: ${state.addSelected.size}件）`;
      },
    }),
    h("span", { class: "check-text" },
      h("span", {}, item.title),
      h("small", { class: "muted" }, [item.startsOn, item.endsOn].filter((v, i, all) => v && (i === 0 || v !== all[0])).join(" – ") || "日程未定",
        "　", item.series.map(seriesName).join(" / "))))));
  if (!items.length) $("#llfans-list").append(h("p", { class: "muted" }, "未登録の公演はありません。"));
}

async function importLlfans(number) {
  const { event, warnings } = await api.llfansEvent(number);
  event.id = uniqueId(event.id, new Set(state.events.map((item) => item.id)));
  const library = buildLibrary(state.events, state.choices);
  for (const song of allSongs(event)) {
    const known = lookupKnown(library, song);
    if (known) song.spotify = known;
  }
  const created = (await api.createEvent(event)).event;
  state.events.push(register(created));
  return { event: created, warnings };
}

async function submitAdd() {
  const progress = $("#add-progress");
  const button = $("#add-submit");
  const show = (text) => { progress.hidden = false; progress.textContent = text; };
  button.disabled = true;
  try {
    if (state.addTab === "blank") {
      const id = uniqueId(`new-event-${Date.now().toString(36)}`, new Set(state.events.map((event) => event.id)));
      const created = (await api.createEvent({ id, title: "新しい公演", series: [], performances: [] })).event;
      state.events.push(register(created));
      $("#add-dialog").close();
      select(created.id);
      state.showInfo = true;
      renderMain();
      return;
    }
    const numbers = state.addTab === "url" ? [parseLlfansUrl($("#llfans-url").value)] : [...state.addSelected];
    const imported = [];
    const warnings = [];
    for (const [index, number] of numbers.entries()) {
      show(`取り込み中… ${index + 1} / ${numbers.length}`);
      const result = await importLlfans(number);
      imported.push(result.event);
      warnings.push(...result.warnings.map((warning) => `${result.event.title}: ${warning}`));
    }
    if (spotify.isConnected()) {
      for (const [index, event] of imported.entries()) {
        show(`Spotifyで曲を探しています… ${index + 1} / ${imported.length}`);
        await autoFill(event, { search: true });
      }
      await flushSaves();
    }
    $("#add-dialog").close();
    state.addSelected.clear();
    select(imported.at(-1).id);
    renderSidebar();
    const unset = imported.reduce((sum, event) => sum + unsetCount(event), 0);
    toast(`${imported.length}件を取り込みました。` + (unset ? `Spotify未設定の曲が${unset}曲あります。` : ""));
    if (warnings.length) alert(warnings.join("\n"));
  } catch (error) {
    show(`取り込めませんでした: ${error.message}`);
    render();
  } finally {
    updateAddButton();
    refreshPublishStatus();
  }
}

function parseLlfansUrl(value) {
  const match = String(value || "").trim().match(/^https:\/\/(?:www\.)?ll-fans\.jp\/data\/event\/(\d+)\/?$/);
  if (!match) throw new Error("https://ll-fans.jp/data/event/数字 の形のURLを入力してください。");
  return Number(match[1]);
}

// ---------- startup ----------

function render() {
  renderSidebar();
  renderMain();
  setSaveState();
}

function bind() {
  $("#search").addEventListener("input", (e) => { state.query = e.target.value; renderSidebar(); });
  $("#add-button").addEventListener("click", openAdd);
  $("#publish-button").addEventListener("click", publish);
  $("#spotify-button").addEventListener("click", () => {
    if (spotify.isConnected()) {
      if (confirm("Spotifyとの接続を解除しますか？")) spotify.disconnect();
      renderSpotify();
    } else {
      spotify.connect();
    }
  });
  document.querySelectorAll("dialog [data-close]").forEach((button) => button.addEventListener("click", () => button.closest("dialog").close()));
  document.querySelectorAll("#add-dialog .tab").forEach((button) => button.addEventListener("click", () => switchAddTab(button.dataset.tab)));
  $("#add-submit").addEventListener("click", submitAdd);
  $("#llfans-search").addEventListener("input", renderLlfansList);
  $("#llfans-series").addEventListener("change", renderLlfansList);
  $("#llfans-refresh").addEventListener("click", () => loadLlfansIndex(true));
  $("#picker-form").addEventListener("submit", (e) => { e.preventDefault(); searchPicker(); });
  $("#picker-unavailable").addEventListener("click", () => pickerDecide("unavailable"));
  $("#picker-clear").addEventListener("click", () => pickerDecide(null));
  $("#picker-skip").addEventListener("click", nextPickerSong);
  $("#picker").addEventListener("close", () => render());
  window.addEventListener("beforeunload", (e) => {
    if (state.events.some((event) => saved.get(event)?.timer || saved.get(event)?.running)) e.preventDefault();
  });
}

async function start() {
  bind();
  try {
    if (await spotify.handleRedirect()) toast("Spotifyに接続しました。");
  } catch (error) {
    toast(error.message, "error");
  }
  renderSpotify();
  try {
    const [catalog, choices] = await Promise.all([api.loadCatalog(), api.loadChoices()]);
    state.events = catalog.events.map(({ path, ...event }) => register(event));
    state.choices = choices;
  } catch (error) {
    $("#main").replaceChildren(h("div", { class: "empty" }, h("h2", {}, "データを読み込めませんでした"), h("p", {}, error.message),
      h("p", { class: "muted" }, "start-setlist.bat でサーバーを起動しているか確認してください。")));
    return;
  }
  const remembered = localStorage.getItem("setlist_admin_selected");
  const first = [...state.events].sort((a, b) => latestDate(b).localeCompare(latestDate(a)))[0];
  select(state.events.some((event) => event.id === remembered) ? remembered : first?.id || null);
  refreshPublishStatus();
}

start();
