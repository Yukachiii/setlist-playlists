"""Reading and writing the project's JSON files.

data/<series>/<id>.json      one event per file (the source of truth)
admin/spotify-choices.json   remembered Spotify choices, keyed by "title::version"
data/catalog.json            never stored; built on demand from data/
"""

from __future__ import annotations

import json
import re
import secrets
import threading
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
LOCK = threading.Lock()

EVENT_ID = re.compile(r"^[a-z0-9][a-z0-9-]*$")
SERIES_ID = re.compile(r"^[a-z0-9][a-z0-9-]*$")
PERFORMANCE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$")
TRACK_ID = re.compile(r"^[A-Za-z0-9]{22}$")
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


class StoreError(ValueError):
    """A request the store refuses; the message is shown to the user."""


def data_dir(root: Path = ROOT) -> Path:
    return root / "data"


def choices_path(root: Path = ROOT) -> Path:
    return root / "admin" / "spotify-choices.json"


def text(value: Any) -> str:
    return str(value or "").strip()


def event_path(event: dict[str, Any]) -> str:
    series = event.get("series") or []
    return f"{series[0] if series else 'other'}/{event['id']}.json"


def write_json(path: Path, value: Any) -> bool:
    """Write pretty JSON atomically; return False when the file already had this content."""
    serialized = json.dumps(value, ensure_ascii=False, indent=2) + "\n"
    if path.exists() and path.read_text(encoding="utf-8") == serialized:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.{secrets.token_hex(4)}.tmp")
    try:
        temporary.write_text(serialized, encoding="utf-8", newline="\n")
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)
    return True


# ---------- validation (also normalizes field order and drops empty optionals) ----------

def clean_spotify(value: Any, where: str) -> Any:
    if value is None or value == "":
        return None
    if value == "unavailable":
        return "unavailable"
    if not isinstance(value, dict) or not TRACK_ID.fullmatch(text(value.get("id"))):
        raise StoreError(f"{where}: Spotifyの曲情報が不正です。")
    track = {"id": text(value["id"]), "title": text(value.get("title")), "artist": text(value.get("artist"))}
    if text(value.get("artwork")).startswith("https://"):
        track["artwork"] = text(value["artwork"])
    return track


def clean_song(value: Any, where: str) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise StoreError(f"{where}: 曲の形式が不正です。")
    song: dict[str, Any] = {"marker": text(value.get("marker")), "title": text(value.get("title"))}
    if not song["title"]:
        raise StoreError(f"{where}: 曲名が空です。")
    for key in ("version", "artist"):
        if text(value.get(key)):
            song[key] = text(value[key])
    spotify = clean_spotify(value.get("spotify"), where)
    if spotify is not None:
        song["spotify"] = spotify
    return song


def clean_performance(value: Any, position: int) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise StoreError(f"{position}番目の公演の形式が不正です。")
    performance_id = text(value.get("id"))
    label = text(value.get("label")) or f"公演 {position}"
    if not PERFORMANCE_ID.fullmatch(performance_id):
        raise StoreError(f"「{label}」の公演IDが不正です（半角英数字・ハイフンなど）。")
    date = text(value.get("date"))
    if date and not DATE.fullmatch(date):
        raise StoreError(f"「{label}」の開催日が不正です。")
    setlist = value.get("setlist") or []
    if not isinstance(setlist, list):
        raise StoreError(f"「{label}」のセットリストが不正です。")
    return {
        "id": performance_id,
        "label": label,
        "date": date,
        "venue": text(value.get("venue")),
        "city": text(value.get("city")),
        "setlist": [clean_song(song, f"「{label}」{index + 1}曲目") for index, song in enumerate(setlist)],
    }


def clean_event(value: Any) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise StoreError("イベントの形式が不正です。")
    event_id = text(value.get("id"))
    if not EVENT_ID.fullmatch(event_id):
        raise StoreError("イベントIDは半角英小文字・数字・ハイフンで入力してください。")
    title = text(value.get("title"))
    if not title:
        raise StoreError("公演名を入力してください。")
    series = [text(item) for item in value.get("series") or [] if text(item)]
    if any(not SERIES_ID.fullmatch(item) for item in series):
        raise StoreError("シリーズは半角英小文字のIDで入力してください（例: hasunosora）。")
    event: dict[str, Any] = {"id": event_id, "title": title, "series": series, "numbered": value.get("numbered") is True}
    llfans = [int(item) for item in value.get("llfans") or [] if str(item).isdigit()]
    if llfans:
        event["llfans"] = llfans
    source = value.get("source") or {}
    if isinstance(source, dict) and text(source.get("url")):
        event["source"] = {"name": text(source.get("name")) or "情報源", "url": text(source["url"])}
    performances = value.get("performances") or []
    if not isinstance(performances, list):
        raise StoreError("公演一覧が不正です。")
    event["performances"] = [clean_performance(item, index + 1) for index, item in enumerate(performances)]
    ids = [item["id"] for item in event["performances"]]
    duplicates = sorted({item for item in ids if ids.count(item) > 1})
    if duplicates:
        raise StoreError(f"公演IDが重複しています: {', '.join(duplicates)}")
    return event


# ---------- events ----------

def event_files(root: Path = ROOT) -> list[Path]:
    return sorted(data_dir(root).glob("*/*.json"))


def find_event_file(event_id: str, root: Path = ROOT) -> Path | None:
    if not EVENT_ID.fullmatch(event_id):
        return None
    matches = sorted(data_dir(root).glob(f"*/{event_id}.json"))
    return matches[0] if matches else None


def build_catalog(root: Path = ROOT) -> dict[str, Any]:
    events = []
    for path in event_files(root):
        event = json.loads(path.read_text(encoding="utf-8"))
        events.append({**event, "path": f"{path.parent.name}/{path.name}"})
    return {"events": events}


def save_event(value: Any, previous_id: str | None = None, root: Path = ROOT) -> dict[str, Any]:
    """Save one event. When its ID or first series changed, the old file is removed."""
    event = clean_event(value)
    with LOCK:
        renamed = bool(previous_id) and previous_id != event["id"]
        if renamed and find_event_file(event["id"], root):
            raise StoreError(f"イベントID「{event['id']}」は既に使われています。")
        previous = find_event_file(previous_id if renamed else event["id"], root)
        target = data_dir(root) / event_path(event)
        changed = write_json(target, event)
        if previous and previous.resolve() != target.resolve():
            previous.unlink()
            changed = True
            if not any(previous.parent.iterdir()):
                previous.parent.rmdir()
    return {"event": event, "path": event_path(event), "changed": changed}


def create_event(value: Any, root: Path = ROOT) -> dict[str, Any]:
    """Save a new event; refuses to overwrite an existing ID."""
    event = clean_event(value)
    if find_event_file(event["id"], root):
        raise StoreError(f"イベントID「{event['id']}」は既に使われています。")
    return save_event(event, root=root)


def delete_event(event_id: str, root: Path = ROOT) -> bool:
    with LOCK:
        path = find_event_file(event_id, root)
        if not path:
            return False
        path.unlink()
        if not any(path.parent.iterdir()):
            path.parent.rmdir()
        return True


# ---------- Spotify choices ----------

def load_choices(root: Path = ROOT) -> dict[str, Any]:
    path = choices_path(root)
    return json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}


def save_choices(value: Any, root: Path = ROOT) -> bool:
    if not isinstance(value, dict):
        raise StoreError("Spotifyの確定履歴が不正です。")
    choices: dict[str, Any] = {}
    for key, choice in sorted(value.items()):
        if not isinstance(choice, dict) or "::" not in str(key):
            raise StoreError("Spotifyの確定履歴が不正です。")
        spotify = clean_spotify(choice.get("spotify"), f"確定履歴「{choice.get('title')}」")
        if spotify is None:
            continue
        choices[str(key)] = {"title": text(choice.get("title")), "version": text(choice.get("version")), "spotify": spotify}
    with LOCK:
        return write_json(choices_path(root), choices)
