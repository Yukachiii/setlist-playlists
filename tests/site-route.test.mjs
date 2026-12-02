import test from "node:test";
import assert from "node:assert/strict";
import { eventHref, parseRoute, performanceIndexFor, seriesHref, shareUrl, shortPerformanceId } from "../site/lib/route.js";

test("parseRoute recognises the catalog and anchors", () => {
  assert.deepEqual(parseRoute(""), { view: "catalog", anchor: "" });
  assert.deepEqual(parseRoute("#/"), { view: "catalog", anchor: "" });
  assert.deepEqual(parseRoute("#events"), { view: "catalog", anchor: "events" });
  assert.deepEqual(parseRoute("#/unknown/thing"), { view: "catalog", anchor: "" });
  assert.deepEqual(parseRoute("#/event/"), { view: "catalog", anchor: "" });
});

test("parseRoute reads existing shared event links", () => {
  assert.deepEqual(parseRoute("#/event/muse-final-love-live"), {
    view: "event",
    eventId: "muse-final-love-live",
    performanceId: ""
  });
  assert.deepEqual(parseRoute("#/event/hasunosora-6th-live/hasunosora-6th-live-fukuoka-day-1"), {
    view: "event",
    eventId: "hasunosora-6th-live",
    performanceId: "hasunosora-6th-live-fukuoka-day-1"
  });
  assert.equal(parseRoute("#/event/a%2Fb/%E5%85%AC").eventId, "a/b");
  assert.equal(parseRoute("#/event/a%2Fb/%E5%85%AC").performanceId, "公");
  assert.equal(parseRoute("#/event/bad%E0").eventId, "bad%E0");
});

test("eventHref round-trips through parseRoute", () => {
  assert.equal(eventHref("x"), "#/event/x");
  assert.equal(eventHref("x", "x-day-1"), "#/event/x/x-day-1");
  const route = parseRoute(eventHref("a b", "c/d"));
  assert.equal(route.eventId, "a b");
  assert.equal(route.performanceId, "c/d");
});

test("performanceIndexFor falls back to the first performance", () => {
  const event = { performances: [{ id: "p1" }, { id: "p2" }] };
  assert.equal(performanceIndexFor(event, "p2"), 1);
  assert.equal(performanceIndexFor(event, "missing"), 0);
  assert.equal(performanceIndexFor(event, ""), 0);
  assert.equal(performanceIndexFor({}, "p1"), 0);
});

test("parseRoute reads search and series views", () => {
  assert.deepEqual(parseRoute("#/search"), { view: "search" });
  assert.deepEqual(parseRoute("#/series"), { view: "series", seriesId: "" });
  assert.deepEqual(parseRoute("#/series/liella"), { view: "series", seriesId: "liella" });
  assert.deepEqual(parseRoute("#/series/liella/extra/more"), { view: "catalog", anchor: "" });
  assert.equal(seriesHref(), "#/series");
  assert.equal(seriesHref("school-idol-musical"), "#/series/school-idol-musical");
  assert.equal(parseRoute(seriesHref("muse")).seriesId, "muse");
});

test("shareUrl builds the static share page URL with the short performance id", () => {
  const site = "https://yukachiii.github.io/setlist-playlists/";
  assert.equal(shareUrl(site, "ev"), "https://yukachiii.github.io/setlist-playlists/e/ev/");
  assert.equal(shareUrl(site, "ev", "ev-tokyo-day-1"), "https://yukachiii.github.io/setlist-playlists/e/ev/tokyo-day-1/");
  assert.equal(shareUrl(site.replace(/\/$/, ""), "ev", "other"), "https://yukachiii.github.io/setlist-playlists/e/ev/other/");
  assert.equal(shortPerformanceId("ev", "ev-"), "ev-");
});
