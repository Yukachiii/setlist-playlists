// Pure logic for the admin tool: matching songs to Spotify tracks, remembering choices,
// and parsing pasted setlists. No DOM, no network — covered by tests/admin-*.test.mjs.

/** Compare titles loosely: NFKC, lowercase, apostrophes dropped, only letters and digits kept. */
export function normalize(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

/** Key for remembering a Spotify choice: same title + same version = same song. */
export function songKey(title, version = "") {
  return `${normalize(title)}::${normalize(version)}`;
}

/** Search results with duplicates (same track id) removed, order kept. */
export function uniqueTracks(tracks) {
  const seen = new Set();
  return (tracks || []).filter((track) => {
    if (!track?.id || seen.has(track.id)) return false;
    seen.add(track.id);
    return true;
  });
}

function recordingIdentity(track) {
  if (track.isrc) return `isrc:${String(track.isrc).trim().toUpperCase()}`;
  return track.linkedFrom ? `linked:${track.linkedFrom}` : "";
}

/** One recording: a single track, or several tracks sharing one ISRC (single + album release). */
function uniqueRecording(tracks) {
  if (tracks.length === 1) return { track: tracks[0], collapsed: false };
  if (tracks.length < 2) return null;
  const identities = tracks.map(recordingIdentity);
  if (identities.some((identity) => !identity) || new Set(identities).size !== 1) return null;
  return { track: tracks.find((track) => track.playable !== false) || tracks[0], collapsed: true };
}

/**
 * Pick the Spotify track for a song from search results, only when it is unambiguous.
 * 1. With a version: a track named "title version" wins.
 * 2. Otherwise a track named exactly "title" (also used for versions Spotify doesn't label).
 * The artist is deliberately not used: the same title by different artists stays ambiguous.
 * Returns {status: "matched"|"ambiguous"|"unmatched", track, kind, candidates}.
 */
export function chooseTrack(results, { title, version = "" }) {
  const candidates = uniqueTracks(results);
  const wanted = normalize(title);
  const exact = candidates.filter((track) => normalize(track.title) === wanted);
  if (version) {
    const withVersion = candidates.filter((track) => normalize(track.title) === normalize(`${title} ${version}`));
    const versionRecording = uniqueRecording(withVersion);
    if (versionRecording) return { status: "matched", kind: "version", track: versionRecording.track, candidates };
    if (withVersion.length > 1) return { status: "ambiguous", kind: null, track: null, candidates };
  }
  const recording = uniqueRecording(exact);
  if (recording) {
    const kind = recording.collapsed ? "same_recording" : version ? "title_for_version" : "title";
    return { status: "matched", kind, track: recording.track, candidates };
  }
  return { status: exact.length > 1 ? "ambiguous" : "unmatched", kind: null, track: null, candidates };
}

/**
 * Everything already decided, for filling in songs without searching Spotify:
 * remembered choices first, then songs in saved events.
 */
export function buildLibrary(events, choices) {
  const byKey = new Map();
  const byTitle = new Map();
  const add = (map, key, spotify) => {
    if (!spotify) return;
    const id = spotify === "unavailable" ? "unavailable" : spotify.id;
    if (!map.has(key)) map.set(key, new Map());
    map.get(key).set(id, spotify);
  };
  for (const event of events || []) {
    for (const performance of event.performances || []) {
      for (const song of performance.setlist || []) {
        add(byKey, songKey(song.title, song.version), song.spotify);
        if (song.spotify && song.spotify !== "unavailable") add(byTitle, normalize(song.title), song.spotify);
      }
    }
  }
  return { choices: choices || {}, byKey, byTitle };
}

/** The Spotify value to use for a song, or null when it still needs a decision. */
export function lookupKnown(library, song) {
  const key = songKey(song.title, song.version);
  const chosen = library.choices[key]?.spotify;
  if (chosen) return chosen;
  const sameSong = library.byKey.get(key);
  if (sameSong?.size === 1) return [...sameSong.values()][0];
  if (sameSong?.size > 1) return null;
  const sameTitle = library.byTitle.get(normalize(song.title));
  return sameTitle?.size === 1 ? [...sameTitle.values()][0] : null;
}

/** "M01. Title（104期 Ver.）" lines -> songs. Lines without a marker get M01, M02, ... */
export function parseSetlist(text) {
  const lines = String(text || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return lines.map((line, index) => {
    const markerMatch = line.match(/^(OA\d+|FILM\d+|M\d+(?:-\d+)?|WEN\d*|EN\d*)\s*[.．:：\-]?\s*(.+)$/i);
    let title = markerMatch ? markerMatch[2].trim() : line;
    let version = "";
    const versionMatch = title.match(/[（(]([^）)]+)[）)]\s*$/);
    if (versionMatch && /ver|version|期|size|人|b\.?\s*g\.?\s*p|short|ショート/i.test(versionMatch[1])) {
      version = versionMatch[1].trim();
      title = title.slice(0, versionMatch.index).trim();
    }
    const song = { marker: markerMatch ? markerMatch[1].toUpperCase() : `M${String(index + 1).padStart(2, "0")}`, title };
    if (version) song.version = version;
    return song;
  });
}

/** Spotify state of a song for display: "set" | "unavailable" | "unset". */
export function spotifyState(song) {
  if (song.spotify === "unavailable") return "unavailable";
  return song.spotify?.id ? "set" : "unset";
}
