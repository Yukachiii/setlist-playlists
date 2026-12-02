"""One-off migration: data/ v0.3 event files -> v1 format, and the Spotify choice cache.

Usage:  python tools/migrate_v1.py            (rewrites data/ in place, git keeps the old files)
        python tools/migrate_v1.py --check    (dry run: convert in memory and verify only)

Event and performance IDs are kept unchanged so existing shared Spotify playlists stay linked.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
OLD_CHOICES = ROOT / "admin" / "cache" / "confirmed-spotify.json"
NEW_CHOICES = ROOT / "admin" / "spotify-choices.json"
LLFANS_URL = re.compile(r"^https?://(?:www\.)?ll-fans\.jp/data/event/(\d+)/?$")
TRACK_URI = re.compile(r"^spotify:track:([A-Za-z0-9]{22})$")


def clean(value: Any) -> str:
    return str(value or "").strip()


def convert_spotify(item: dict[str, Any]) -> Any:
    spotify = item.get("spotify") or {}
    if item.get("spotifyMatchPolicy") == "unavailable" or spotify.get("status") in {"unavailable", "skipped"}:
        return "unavailable"
    match = TRACK_URI.match(clean(spotify.get("uri")))
    if spotify.get("status") != "matched" or not match:
        return None
    track = {"id": match.group(1), "title": clean(spotify.get("matchedTitle")), "artist": clean(spotify.get("matchedArtist"))}
    if clean(spotify.get("artworkUrl")).startswith("https://"):
        track["artwork"] = clean(spotify["artworkUrl"])
    return track


def convert_item(item: dict[str, Any]) -> dict[str, Any]:
    recording = item.get("recording") or {}
    song: dict[str, Any] = {"marker": clean(item.get("marker")), "title": clean(recording.get("baseTitle"))}
    if clean(recording.get("versionLabel")):
        song["version"] = clean(recording["versionLabel"])
    if clean(item.get("artistHint")):
        song["artist"] = clean(item["artistHint"])
    spotify = convert_spotify(item)
    if spotify is not None:
        song["spotify"] = spotify
    return song


def convert_event(old: dict[str, Any]) -> dict[str, Any]:
    sources = [s for s in old.get("sources") or [] if clean(s.get("url"))]
    llfans = [int(m.group(1)) for s in sources if (m := LLFANS_URL.match(clean(s["url"])))]
    primary = next((s for s in sources if s.get("priority") == "primary"), sources[0] if sources else None)
    event: dict[str, Any] = {
        "id": old["id"],
        "title": clean(old["title"]),
        "series": list(old.get("series") or []),
        "numbered": old.get("isNumberedLive") is True,
    }
    if llfans:
        event["llfans"] = llfans
    if primary:
        event["source"] = {"name": clean(primary.get("name")), "url": clean(primary["url"])}
    event["performances"] = []
    for performance in old.get("performances") or []:
        venue = performance.get("venue") or {}
        venue_name = clean(venue.get("name"))
        event["performances"].append({
            "id": performance["id"],
            "label": clean(performance.get("label")),
            "date": clean(performance.get("date")),
            "venue": "" if venue_name in {"-", "―"} else venue_name,
            "city": clean(venue.get("city")),
            "setlist": [convert_item(item) for item in performance.get("setlist") or []],
        })
    return event


def old_uri(item: dict[str, Any]) -> str | None:
    spotify = item.get("spotify") or {}
    if item.get("spotifyMatchPolicy") == "unavailable" or spotify.get("status") != "matched":
        return None
    return clean(spotify.get("uri")) or None


def new_uri(song: dict[str, Any]) -> str | None:
    spotify = song.get("spotify")
    return f"spotify:track:{spotify['id']}" if isinstance(spotify, dict) else None


def verify(pairs: list[tuple[dict[str, Any], dict[str, Any]]]) -> dict[str, int]:
    totals = {"events": 0, "performances": 0, "songs": 0, "spotify": 0, "unavailable": 0}
    for old, new in pairs:
        assert old["id"] == new["id"], old["id"]
        assert [p["id"] for p in old["performances"]] == [p["id"] for p in new["performances"]], old["id"]
        totals["events"] += 1
        for old_perf, new_perf in zip(old["performances"], new["performances"]):
            totals["performances"] += 1
            assert len(old_perf["setlist"]) == len(new_perf["setlist"]), new_perf["id"]
            for old_item, song in zip(old_perf["setlist"], new_perf["setlist"]):
                totals["songs"] += 1
                assert old_uri(old_item) == new_uri(song), (new_perf["id"], song)
                assert song["title"], (new_perf["id"], song)
                totals["spotify"] += new_uri(song) is not None
                totals["unavailable"] += song.get("spotify") == "unavailable"
    return totals


def convert_choices(old: dict[str, Any]) -> dict[str, Any]:
    choices: dict[str, Any] = {}
    for key, value in sorted(old.items()):
        match = TRACK_URI.match(clean(value.get("uri")) or f"spotify:track:{clean(value.get('trackId'))}")
        if not match:
            continue
        track = {"id": match.group(1), "title": clean(value.get("matchedTitle")), "artist": clean(value.get("matchedArtist"))}
        if clean(value.get("artworkUrl")).startswith("https://"):
            track["artwork"] = clean(value["artworkUrl"])
        choices[key] = {"title": clean(value.get("title")), "version": clean(value.get("version")), "spotify": track}
    return choices


def write_json(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")


def main() -> int:
    check_only = "--check" in sys.argv
    manifest = json.loads((DATA / "index.json").read_text(encoding="utf-8"))
    pairs = []
    for relative in manifest["events"]:
        path = DATA / relative
        old = json.loads(path.read_text(encoding="utf-8"))
        pairs.append((old, convert_event(old)))
        if not check_only:
            write_json(path, pairs[-1][1])
    totals = verify(pairs)
    on_disk = sorted(str(p.relative_to(DATA)).replace("\\", "/") for p in DATA.glob("*/*.json"))
    assert on_disk == sorted(manifest["events"]), "data/ has files that are not in index.json"

    old_choices = json.loads(OLD_CHOICES.read_text(encoding="utf-8")) if OLD_CHOICES.exists() else {}
    choices = convert_choices(old_choices)
    totals["choices"] = len(choices)
    if not check_only:
        write_json(NEW_CHOICES, choices)
        for leftover in ("index.json", "study-playlists.json", "series-artists.json"):
            (DATA / leftover).unlink(missing_ok=True)
        if OLD_CHOICES.exists():
            OLD_CHOICES.unlink()
            OLD_CHOICES.parent.rmdir() if not any(OLD_CHOICES.parent.iterdir()) else None
    print(("[check] " if check_only else "") + json.dumps(totals, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
