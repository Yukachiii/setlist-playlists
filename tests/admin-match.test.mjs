import test from "node:test";
import assert from "node:assert/strict";
import { buildLibrary, chooseTrack, lookupKnown, normalize, parseSetlist, songKey, spotifyState, uniqueTracks } from "../admin/lib/match.js";

const track = (id, title, artist, extra = {}) => ({ id, title, artist, ...extra });

test("titles are compared loosely", () => {
  assert.equal(normalize("Ｄｒｅａｍ Believers!"), "dreambelievers");
  assert.equal(normalize("I'm Still..."), normalize("Im still"));
  assert.equal(songKey("AWOKE", "104期 Ver."), "awoke::104期ver");
});

test("a track is chosen only when the title points to one recording", () => {
  const cases = [
    ["unique title", [track("1", "What is my LIFE?", "いきづらい部！")], { title: "What is my LIFE?" }, "matched", "1"],
    ["no title match", [track("1", "別の曲", "A")], { title: "探している曲" }, "unmatched", null],
    ["same title, two artists", [track("1", "同じ曲", "A"), track("2", "同じ曲", "B")], { title: "同じ曲" }, "ambiguous", null],
    ["same artist, two recordings", [track("single", "同じ曲", "A"), track("album", "同じ曲", "A")], { title: "同じ曲" }, "ambiguous", null],
  ];
  for (const [name, results, song, status, id] of cases) {
    const result = chooseTrack(results, song);
    assert.equal(result.status, status, name);
    assert.equal(result.track?.id ?? null, id, name);
  }
});

test("versions: version-named track first, then the plain title, ISRC merges releases", () => {
  const cases = [
    ["version-named track wins", [track("o", "AWOKE", "D"), track("v", "AWOKE (104期 Ver.)", "D")], { title: "AWOKE", version: "104期 Ver." }, "matched", "v", "version"],
    ["spotify has no version label", [track("s", "青春の輪郭", "D"), track("x", "青春の輪郭線", "X")], { title: "青春の輪郭", version: "104期 Ver." }, "matched", "s", "title_for_version"],
    ["short version falls back to original", [track("o", "永遠の一瞬", "N")], { title: "永遠の一瞬", version: "ショート Ver." }, "matched", "o", "title_for_version"],
    ["fallback still needs one recording", [track("a", "同じ曲", "A"), track("b", "同じ曲", "B")], { title: "同じ曲", version: "ショート Ver." }, "ambiguous", null, null],
    ["same ISRC = same recording", [track("single", "ド！ド！ド！", "M", { isrc: "jp-la0-26-00001" }), track("album", "ド！ド！ド！", "M", { isrc: "JP-LA0-26-00001" })], { title: "ド！ド！ド！", version: "104期 Ver." }, "matched", "single", "same_recording"],
    ["different ISRCs stay ambiguous", [track("a", "同じ曲", "A", { isrc: "JP-AAA-24-00001" }), track("b", "同じ曲", "A", { isrc: "JP-AAA-25-00001" })], { title: "同じ曲", version: "104期 Ver." }, "ambiguous", null, null],
  ];
  for (const [name, results, song, status, id, kind] of cases) {
    const result = chooseTrack(results, song);
    assert.equal(result.status, status, name);
    assert.equal(result.track?.id ?? null, id, name);
    if (kind) assert.equal(result.kind, kind, name);
  }
});

test("search results are de-duplicated by track id and kept as candidates", () => {
  assert.deepEqual(uniqueTracks([track("1", "a"), track("1", "b"), track("2", "c")]).map((t) => t.id), ["1", "2"]);
  assert.equal(chooseTrack([track("1", "別の曲")], { title: "曲" }).candidates.length, 1);
});

test("known songs: remembered choice, then saved events, conflicts need a decision", () => {
  const t1 = { id: "1".repeat(22), title: "A" };
  const t2 = { id: "2".repeat(22), title: "A" };
  const events = [{ performances: [{ setlist: [
    { title: "Song", spotify: t1 },
    { title: "Song", version: "104期 Ver.", spotify: t1 },
    { title: "Clash", spotify: t1 },
    { title: "Clash", spotify: t2 },
    { title: "Gone", spotify: "unavailable" },
  ] }] }];
  const library = buildLibrary(events, { [songKey("Chosen")]: { spotify: t2 } });
  assert.equal(lookupKnown(library, { title: "Chosen" }), t2);
  assert.equal(lookupKnown(library, { title: "song" }), t1);
  assert.equal(lookupKnown(library, { title: "Song", version: "ショート Ver." }), t1, "any version with one track");
  assert.equal(lookupKnown(library, { title: "Clash" }), null);
  assert.equal(lookupKnown(library, { title: "Gone" }), "unavailable");
  assert.equal(lookupKnown(library, { title: "New" }), null);
});

test("pasted setlists keep markers and split off versions", () => {
  assert.deepEqual(parseSetlist("M01. Sparkly Spot（104期NEW Ver.）\nM02 AWOKE\n\nEN01：KNOT (104期 Ver.)\nただの曲名\nOA01 Opening"), [
    { marker: "M01", title: "Sparkly Spot", version: "104期NEW Ver." },
    { marker: "M02", title: "AWOKE" },
    { marker: "EN01", title: "KNOT", version: "104期 Ver." },
    { marker: "M04", title: "ただの曲名" },
    { marker: "OA01", title: "Opening" },
  ]);
  assert.deepEqual(parseSetlist("Snow halation（μ's）"), [{ marker: "M01", title: "Snow halation（μ's）" }]);
});

test("spotify state for display", () => {
  assert.equal(spotifyState({ spotify: { id: "x" } }), "set");
  assert.equal(spotifyState({ spotify: "unavailable" }), "unavailable");
  assert.equal(spotifyState({}), "unset");
});
