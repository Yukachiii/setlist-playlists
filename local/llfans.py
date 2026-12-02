"""Import events and setlists from LL-Fans (https://ll-fans.jp) through its GraphQL API."""

from __future__ import annotations

import json
import re
import threading
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

GRAPHQL_URL = "https://ll-fans.jp/api/graphql"
USER_AGENT = "Setlist-Playlists-Admin/1.0"
EVENT_URL = re.compile(r"^/data/event/(\d+)/?$")
INDEX_CACHE_SECONDS = 10 * 60

SERIES_SLUGS = {
    "1": "muse", "2": "aqours", "3": "nijigasaki", "4": "liella",
    "5": "school-idol-musical", "6": "hasunosora", "7": "yohane", "8": "ikizulive",
}
LOCATION_SLUGS = (
    ("東京", "tokyo"), ("大阪", "osaka"), ("愛知", "aichi"), ("名古屋", "nagoya"), ("千葉", "chiba"),
    ("神奈川", "kanagawa"), ("横浜", "yokohama"), ("埼玉", "saitama"), ("福岡", "fukuoka"), ("兵庫", "hyogo"),
    ("神戸", "kobe"), ("京都", "kyoto"), ("宮城", "miyagi"), ("仙台", "sendai"), ("北海道", "hokkaido"),
    ("札幌", "sapporo"), ("広島", "hiroshima"), ("石川", "ishikawa"), ("静岡", "shizuoka"), ("沖縄", "okinawa"),
    ("群馬", "gunma"), ("栃木", "tochigi"), ("茨城", "ibaraki"), ("山梨", "yamanashi"), ("長野", "nagano"),
    ("新潟", "niigata"), ("岡山", "okayama"), ("香川", "kagawa"), ("熊本", "kumamoto"),
)

TOUR_QUERY = """
query AdminTourImport($id: ID!) {
  tour(id: $id) {
    id name url seriesIds
    concerts {
      id name
      venue { id name }
      performances {
        id name date
        setlists { order note contentTypeOther content { __typename ... on Song { name } } }
      }
    }
  }
}
"""

INDEX_QUERY = """
query AdminTourIndex($first: Int!, $page: Int!) {
  tours(first: $first, page: $page) {
    data { id name startsOn endsOn seriesIds }
    paginatorInfo { lastPage total }
  }
}
"""


class LLFansError(RuntimeError):
    """Import failure; the message is shown to the user."""


# ---------- conversion (pure functions, covered by tests) ----------

def ascii_slug(value: Any) -> str:
    slug = unicodedata.normalize("NFKC", str(value or "")).lower().replace("&", " and ")
    return re.sub(r"-{2,}", "-", re.sub(r"[^a-z0-9]+", "-", slug)).strip("-")


def event_id_suggestion(series: str, title: str, source_id: str) -> str:
    slug = ascii_slug(title) or f"event-{source_id}"
    if not series or slug == series or slug.startswith(series + "-"):
        return slug
    return f"{series}-{slug}"


def location_slug(concert: dict[str, Any]) -> str:
    source = f"{concert.get('name') or ''} {(concert.get('venue') or {}).get('name') or ''}"
    for label, slug in LOCATION_SLUGS:
        if label in source:
            return slug
    return ascii_slug(source) or f"venue-{concert.get('id') or 'unknown'}"


def venue_name(value: Any) -> str:
    name = str(value or "").strip()
    return "" if re.fullmatch(r"[-‐‑‒–—―ー－]*", name) else name


def version_from_note(note: Any) -> str:
    first = re.split(r"[｜|]", str(note or ""), maxsplit=1)[0].strip()
    return first if re.search(r"ver(?:sion)?\.?|ショート|short|tv\s*size", first, re.IGNORECASE) else ""


def film_live_marker(value: Any) -> str:
    match = re.fullmatch(r"フィルム\s*ライブ\s*0*(\d+)", str(value or "").strip())
    return f"FILM{int(match.group(1)):02d}" if match else ""


def film_live_title(note: Any) -> str:
    return re.sub(r"\s*[（(][^（）()]*(?:映像|MV)[^（）()]*[）)]\s*$", "", str(note or "").strip(), flags=re.IGNORECASE).strip()


def song_setlist(entries: list[dict[str, Any]]) -> list[dict[str, str]]:
    """LL-Fans setlist entries -> songs with markers (OA/M/EN/WEN/FILM)."""
    ordered = sorted(entries or [], key=lambda entry: int(entry.get("order") or 0))
    has_film = any(film_live_marker(entry.get("contentTypeOther")) for entry in ordered)
    film_started = False
    prefix = "OA" if has_film else "M"
    counters = {"OA": 0, "M": 0, "EN": 0, "WEN": 0}
    songs: list[dict[str, str]] = []
    for entry in ordered:
        other = str(entry.get("contentTypeOther") or "").strip()
        film = film_live_marker(other)
        if film:
            film_started = True
            title = film_live_title(entry.get("note"))
            if title:
                songs.append({"marker": film, "title": title})
            continue
        if re.search(r"w(?:double)?\s*encore|ダブルアンコール", other, re.IGNORECASE):
            prefix = "WEN"
        elif re.search(r"encore|アンコール", other, re.IGNORECASE):
            prefix = "EN"
        content = entry.get("content") or {}
        if content.get("__typename") != "Song" or not content.get("name"):
            continue
        if has_film and film_started and prefix == "OA":
            prefix = "M"
        counters[prefix] += 1
        song = {"marker": f"{prefix}{counters[prefix]:02d}", "title": str(content["name"]).strip()}
        version = version_from_note(entry.get("note"))
        if version:
            song["version"] = version
        songs.append(song)
    return songs


def parse_event_url(value: str) -> str:
    """Return the LL-Fans event number from an event page URL."""
    parsed = urllib.parse.urlparse(str(value or "").strip())
    if parsed.scheme != "https" or parsed.hostname not in {"ll-fans.jp", "www.ll-fans.jp"}:
        raise LLFansError("https://ll-fans.jp/data/event/数字 のURLを入力してください。")
    match = EVENT_URL.fullmatch(parsed.path)
    if not match:
        raise LLFansError("LL-Fansのイベント詳細ページのURLを入力してください。")
    return match.group(1)


def tour_series(tour: dict[str, Any]) -> list[str]:
    return [SERIES_SLUGS[str(value)] for value in tour.get("seriesIds") or [] if str(value) in SERIES_SLUGS]


def convert_tour(tour: dict[str, Any], source_id: str) -> dict[str, Any]:
    """LL-Fans tour -> {"event": v1 event (not yet saved), "warnings": [...]}."""
    series = tour_series(tour)
    event_id = event_id_suggestion(series[0] if series else "", tour.get("name") or "", source_id)
    official_url = str(tour.get("url") or "").strip()
    performances: list[dict[str, Any]] = []
    used: set[str] = set()
    for concert in tour.get("concerts") or []:
        concert_name = str(concert.get("name") or "").strip()
        for raw in concert.get("performances") or []:
            position = len(performances) + 1
            name = str(raw.get("name") or "").strip()
            suffix_slug = ascii_slug(name) or f"performance-{raw.get('id') or position}"
            base = f"{event_id}-{location_slug(concert)}-{suffix_slug}"
            performance_id, suffix = base, 2
            while performance_id in used:
                performance_id, suffix = f"{base}-{suffix}", suffix + 1
            used.add(performance_id)
            performances.append({
                "id": performance_id,
                "label": " ".join(part for part in (concert_name, name) if part) or f"公演 {position}",
                "date": str(raw.get("date") or ""),
                "venue": venue_name((concert.get("venue") or {}).get("name")),
                "city": "",
                "setlist": song_setlist(raw.get("setlists") or []),
            })
    warnings = []
    if not performances:
        warnings.append("公演を取得できませんでした。")
    empty = [item["label"] for item in performances if not item["setlist"]]
    if empty:
        warnings.append("セットリストが空の公演: " + "、".join(empty))
    event = {
        "id": event_id,
        "title": str(tour.get("name") or "").strip(),
        "series": series,
        "numbered": False,
        "llfans": [int(source_id)],
        "source": {
            "name": "公式ページ" if official_url else "LL-Fans",
            "url": official_url or f"https://ll-fans.jp/data/event/{source_id}",
        },
        "performances": performances,
    }
    return {"event": event, "warnings": warnings}


def convert_index(tours: list[dict[str, Any]]) -> list[dict[str, Any]]:
    items = []
    for tour in tours:
        source_id, title = str(tour.get("id") or "").strip(), str(tour.get("name") or "").strip()
        if not source_id.isdigit() or not title:
            continue
        series = tour_series(tour)
        items.append({
            "llfans": int(source_id),
            "title": title,
            "startsOn": str(tour.get("startsOn") or ""),
            "endsOn": str(tour.get("endsOn") or ""),
            "series": series,
            "idSuggestion": event_id_suggestion(series[0] if series else "", title, source_id),
        })
    return sorted(items, key=lambda item: (item["startsOn"] or item["endsOn"], item["llfans"]), reverse=True)


# ---------- network ----------

def graphql(query: str, variables: dict[str, Any]) -> dict[str, Any]:
    request = urllib.request.Request(
        GRAPHQL_URL,
        data=json.dumps({"query": query, "variables": variables}).encode("utf-8"),
        method="POST",
        headers={"Accept": "application/json", "Content-Type": "application/json", "User-Agent": USER_AGENT},
    )
    try:
        with urllib.request.urlopen(request, timeout=25) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as error:
        raise LLFansError("LL-Fansに接続できませんでした。時間をおいて試してください。") from error
    if payload.get("errors"):
        raise LLFansError(f"LL-Fansからエラーが返りました: {payload['errors'][0].get('message') or 'GraphQL error'}")
    return payload.get("data") or {}


def fetch_event(source_id: str) -> dict[str, Any]:
    if not str(source_id).isdigit():
        raise LLFansError("LL-Fansのイベント番号が不正です。")
    tour = graphql(TOUR_QUERY, {"id": str(source_id)}).get("tour")
    if not tour:
        raise LLFansError(f"LL-Fansにイベント {source_id} が見つかりません。")
    return convert_tour(tour, str(source_id))


_index_lock = threading.Lock()
_index_cache: tuple[float, list[dict[str, Any]]] | None = None


def fetch_index(force: bool = False) -> list[dict[str, Any]]:
    global _index_cache
    with _index_lock:
        if not force and _index_cache and time.monotonic() - _index_cache[0] < INDEX_CACHE_SECONDS:
            return _index_cache[1]
        tours: list[dict[str, Any]] = []
        page, last_page = 1, 1
        while page <= last_page:
            result = graphql(INDEX_QUERY, {"first": 100, "page": page}).get("tours") or {}
            tours.extend(result.get("data") or [])
            last_page = max(1, int((result.get("paginatorInfo") or {}).get("lastPage") or 1))
            page += 1
            if page <= last_page:
                time.sleep(0.35)
        _index_cache = (time.monotonic(), convert_index(tours))
        return _index_cache[1]
