import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  artworkSize,
  availableSeries,
  badgeLabel,
  catalogStats,
  defaultCandidateKey,
  embedUrl,
  eventArtworks,
  eventDateRange,
  filterEvents,
  formatDate,
  normalizeSearch,
  performanceLabel,
  playlistNote,
  playlistSummary,
  savedArtwork,
  songCandidates,
  sortEvents,
  spotifyState,
  trackUrl
} from "../site/lib/catalog.js";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/catalog.json", import.meta.url), "utf8"));
const events = sortEvents(fixture.events);
const ids = (list) => list.map((event) => event.id);

test("sortEvents orders by latest performance date, newest first", () => {
  assert.deepEqual(ids(events), [
    "hasunosora-6th-live-bloom-stage", // 2026-06-13
    "lovelive-fes-2024",
    "nijigasaki-5th-live",
    "muse-final-love-live"
  ]);
});

test("sortEvents drops entries without id or title and does not mutate input", () => {
  const input = [{ id: "a", title: "A", performances: [] }, { id: "", title: "x" }, null];
  const sorted = sortEvents(input);
  assert.deepEqual(ids(sorted), ["a"]);
  assert.equal(input.length, 3);
});

test("normalizeSearch applies NFKC, lowercase and collapses spaces", () => {
  assert.equal(normalizeSearch("  ＬＩＶＥ　 Ｄａｙ．１ "), "live day.1");
  assert.equal(normalizeSearch("ｱｸｱ"), "アクア");
});

test("filterEvents searches title, series label, performance label, venue and city", () => {
  assert.deepEqual(ids(filterEvents(events, { query: "final" })), ["muse-final-love-live"]);
  assert.deepEqual(ids(filterEvents(events, { query: "蓮ノ空" })), ["hasunosora-6th-live-bloom-stage"]);
  assert.deepEqual(ids(filterEvents(events, { query: "liella!" })), ["lovelive-fes-2024"]);
  assert.deepEqual(ids(filterEvents(events, { query: "dream stage" })), ["hasunosora-6th-live-bloom-stage"]);
  assert.deepEqual(ids(filterEvents(events, { query: "ベルーナ" })), ["nijigasaki-5th-live"]);
  assert.deepEqual(ids(filterEvents(events, { query: "神奈川" })), ["hasunosora-6th-live-bloom-stage"]);
  assert.deepEqual(ids(filterEvents(events, { query: "ＤＯＭＥ" })), []);
  assert.deepEqual(ids(filterEvents(events, { query: "東京ドーム" })), ["muse-final-love-live"]);
});

test("filterEvents applies series and numbered filters", () => {
  assert.deepEqual(ids(filterEvents(events, { series: "liella" })), ["lovelive-fes-2024"]);
  assert.deepEqual(ids(filterEvents(events, { numberedOnly: true })), [
    "hasunosora-6th-live-bloom-stage",
    "nijigasaki-5th-live",
    "muse-final-love-live"
  ]);
  assert.deepEqual(ids(filterEvents(events, { series: "aqours", numberedOnly: true })), []);
});

test("availableSeries follows the known series order", () => {
  assert.deepEqual(availableSeries(events), ["muse", "aqours", "nijigasaki", "liella", "hasunosora"]);
});

test("songCandidates groups by title, version and artist and lists each performance", () => {
  const snow = songCandidates(events, { query: "snow" });
  assert.equal(snow.length, 2);
  assert.equal(snow[0].artist, "μ's");
  assert.deepEqual(snow[0].occurrences.map((o) => o.performance.id), [
    "muse-final-love-live-day-2",
    "muse-final-love-live-day-1"
  ]);
  assert.equal(snow[1].artist, "Aqours × Liella!");

  const believers = songCandidates(events, { query: "dream believers" });
  assert.deepEqual(believers.map((c) => c.version).sort(), ["104期 Ver.", "105期 Ver."]);
});

test("songCandidates matches version and Spotify titles, ranks exact matches first", () => {
  assert.equal(songCandidates(events, { query: "105期" }).length, 1);
  const results = songCandidates(events, { query: "ミルク" });
  assert.equal(results[0].title, "ミルク");
  assert.deepEqual(songCandidates(events, { query: "" }), []);
  const ranked = songCandidates(events, { query: "は" });
  assert.ok(ranked.findIndex((c) => c.title === "始まりは君の空") > -1);
});

test("songCandidates respects series and numbered filters", () => {
  assert.equal(songCandidates(events, { query: "snow", series: "muse" }).length, 1);
  assert.equal(songCandidates(events, { query: "snow", numberedOnly: true }).length, 1);
});

test("defaultCandidateKey keeps the current pick, else picks a single or exact match", () => {
  const snow = songCandidates(events, { query: "snow halation" });
  assert.equal(defaultCandidateKey(snow, "snow halation"), "");
  assert.equal(defaultCandidateKey(snow, "snow halation", snow[1].key), snow[1].key);
  const milk = songCandidates(events, { query: "ミルク" });
  assert.equal(defaultCandidateKey(milk, "ミルク"), milk[0].key);
  assert.equal(defaultCandidateKey(milk, "ミルク", "gone"), milk[0].key);
});

test("spotifyState and badge labels", () => {
  const id = "0qAxtxztAqS2P3FHM8c842";
  assert.equal(spotifyState({ spotify: { id } }), "available");
  assert.equal(spotifyState({ spotify: "unavailable" }), "unavailable");
  assert.equal(spotifyState({}), "unregistered");
  assert.equal(spotifyState({ spotify: { id: "short" } }), "unregistered");
  assert.equal(badgeLabel({ spotify: { id } }), "Spotify");
  assert.equal(badgeLabel({ spotify: "unavailable" }), "未配信");
  assert.equal(badgeLabel({ title: "x" }), "未登録");
  assert.equal(trackUrl({ spotify: { id } }), `https://open.spotify.com/track/${id}`);
  assert.equal(embedUrl({ spotify: { id } }), `https://open.spotify.com/embed/track/${id}`);
  assert.equal(embedUrl({ spotify: "unavailable" }), "");
  assert.equal(savedArtwork({ spotify: { id, artwork: "http://insecure" } }), "");
  assert.equal(savedArtwork({ spotify: { id, artwork: "https://i.scdn.co/x" } }), "https://i.scdn.co/x");
});

test("playlistSummary counts songs per state and playlistNote explains them", () => {
  const day1 = events.find((e) => e.id === "hasunosora-6th-live-bloom-stage").performances[0];
  const summary = playlistSummary(day1);
  assert.deepEqual(summary, { total: 5, available: 3, unavailable: 1, unregistered: 1 });
  assert.equal(playlistNote(summary), "3曲を曲順どおり追加します。未配信の1曲と未登録の1曲は除外されます。");
  assert.equal(playlistNote({ total: 2, available: 2, unavailable: 0, unregistered: 0 }), "全2曲をセットリストの曲順どおり追加します。");
  assert.equal(playlistNote({ total: 1, available: 0, unavailable: 1, unregistered: 0 }), "この公演の曲はSpotifyで未配信です。");
  assert.equal(playlistNote({ total: 0, available: 0, unavailable: 0, unregistered: 0 }), "この公演のセットリストはまだ登録されていません。");
});

test("date and label helpers", () => {
  assert.equal(formatDate("2026-05-02"), "2026.5.2 (土)");
  assert.equal(formatDate(""), "日程未登録");
  assert.equal(eventDateRange(events[0]), "2026.5.2 (土) — 2026.6.13 (土)");
  assert.equal(performanceLabel({ label: "" }, 0), "公演 1");
  assert.deepEqual(catalogStats(events), { events: 4, performances: 7 });
});

test("artworkSize swaps Spotify album image sizes and leaves other URLs alone", () => {
  const large = "https://i.scdn.co/image/ab67616d0000b273abcdef0123456789abcdef01";
  assert.equal(artworkSize(large, "small"), "https://i.scdn.co/image/ab67616d00004851abcdef0123456789abcdef01");
  assert.equal(artworkSize(large), "https://i.scdn.co/image/ab67616d00001e02abcdef0123456789abcdef01");
  assert.equal(artworkSize(artworkSize(large, "small"), "large"), large);
  assert.equal(artworkSize("https://example.com/a.jpg", "small"), "https://example.com/a.jpg");
  assert.equal(artworkSize(""), "");
});

test("eventArtworks lists distinct saved artworks in setlist order", () => {
  const art = (n) => `https://i.scdn.co/image/ab67616d0000b273${String(n).padStart(24, "0")}`;
  const song = (n) => ({ title: `s${n}`, spotify: { id: "a".repeat(22), artwork: art(n) } });
  const event = {
    performances: [
      { setlist: [song(1), song(1), { title: "none" }, song(2)] },
      { setlist: [song(3), song(4), song(5)] }
    ]
  };
  assert.deepEqual(eventArtworks(event), [art(1), art(2), art(3), art(4)]);
  assert.deepEqual(eventArtworks(event, 2), [art(1), art(2)]);
  assert.deepEqual(eventArtworks({}), []);
});

test("sortEvents ignores upcoming performances that have no setlist yet", () => {
  const song = [{ title: "x" }];
  const list = sortEvents([
    { id: "a", title: "A", performances: [{ date: "2026-11-15", setlist: song }, { date: "2027-02-14", setlist: [] }] },
    { id: "b", title: "B", performances: [{ date: "2026-11-29", setlist: song }] },
    { id: "c", title: "C", performances: [{ date: "2027-03-01", setlist: [] }] }
  ]);
  assert.deepEqual(list.map((event) => event.id), ["c", "b", "a"]);
});
