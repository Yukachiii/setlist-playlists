"""Build the share pages that give X (Twitter) and other SNS a link card per event.

    python tools/build_share_pages.py <site dir> [site url]

The public site uses hash routes (#/event/...), which link previews ignore, so each
event and performance gets a small static page with OGP tags:

    <site>/e/<event id>/index.html                    the event
    <site>/e/<event id>/<short id>/index.html         one performance

<short id> is the performance id without the leading "<event id>-" (see shortPerformanceId
in site/lib/route.js, which builds the same URLs for the share buttons).

A visitor opening one is sent straight on to the real page.
"""

from __future__ import annotations

import datetime
import html
import json
import re
import shutil
import sys
from pathlib import Path
from typing import Any
from urllib.parse import quote

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from local.store import build_catalog  # noqa: E402

SITE_URL = "https://yukachiii.github.io/setlist-playlists/"
SITE_NAME = "Setlist Playlists"
DEFAULT_IMAGE = "og-image.png"
SERIES_LABELS = {
    "muse": "μ's",
    "aqours": "Aqours",
    "nijigasaki": "虹ヶ咲",
    "liella": "Liella!",
    "hasunosora": "蓮ノ空",
    "school-idol-musical": "スクールアイドルミュージカル",
    "yohane": "幻日のヨハネ",
    "ikizulive": "イキヅライブ！",
}
WEEKDAYS = "月火水木金土日"
SPOTIFY_IMAGE = re.compile(r"^https://i\.scdn\.co/image/[0-9a-f]+$")


def text(value: Any) -> str:
    return "" if value is None else str(value).strip()


def format_date(value: str) -> str:
    match = re.fullmatch(r"(\d{4})-(\d{2})-(\d{2})", text(value))
    if not match:
        return ""
    year, month, day = (int(part) for part in match.groups())
    try:
        weekday = WEEKDAYS[datetime.date(year, month, day).weekday()]
    except ValueError:
        return text(value)
    return f"{year}.{month}.{day} ({weekday})"


def songs(performance: dict[str, Any]) -> list[dict[str, Any]]:
    return [song for song in performance.get("setlist") or [] if text(song.get("title"))]


def artwork(performances: list[dict[str, Any]]) -> str:
    for performance in performances:
        for song in songs(performance):
            spotify = song.get("spotify")
            url = text(spotify.get("artwork")) if isinstance(spotify, dict) else ""
            if SPOTIFY_IMAGE.match(url):
                return url
    return ""


def series_label(event: dict[str, Any]) -> str:
    return " / ".join(SERIES_LABELS.get(item, item) for item in event.get("series") or [])


def date_range(performances: list[dict[str, Any]]) -> str:
    dates = sorted(text(p.get("date")) for p in performances if text(p.get("date")))
    if not dates:
        return ""
    if dates[0] == dates[-1]:
        return format_date(dates[0])
    return f"{format_date(dates[0])} 〜 {format_date(dates[-1])}"


def venue(performance: dict[str, Any]) -> str:
    return " / ".join(part for part in (text(performance.get("venue")), text(performance.get("city"))) if part)


def short_performance_id(event_id: str, performance_id: str) -> str:
    prefix = f"{event_id}-"
    return performance_id[len(prefix):] if performance_id.startswith(prefix) and len(performance_id) > len(prefix) else performance_id


def page(*, title: str, description: str, url: str, image: str, target: str) -> str:
    esc = lambda value: html.escape(value, quote=True)  # noqa: E731
    card_title = title.removesuffix(f" | {SITE_NAME}")
    return f"""<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{esc(title)}</title>
<meta name="description" content="{esc(description)}">
<link rel="canonical" href="{esc(url)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="{SITE_NAME}">
<meta property="og:locale" content="ja_JP">
<meta property="og:title" content="{esc(card_title)}">
<meta property="og:description" content="{esc(description)}">
<meta property="og:url" content="{esc(url)}">
<meta property="og:image" content="{esc(image)}">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="{esc(card_title)}">
<meta name="twitter:description" content="{esc(description)}">
<meta name="twitter:image" content="{esc(image)}">
<meta http-equiv="refresh" content="0; url={esc(target)}">
<script>location.replace({json.dumps(target)});</script>
<style>body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#0c0c12;color:#f5f5f8;font-family:system-ui,sans-serif}}a{{color:#1ed760}}</style>
</head>
<body>
<p><a href="{esc(target)}">{esc(card_title)} のセットリストを開く</a></p>
</body>
</html>
"""


def build(site_dir: Path, site_url: str = SITE_URL, root: Path | None = None) -> int:
    site_url = site_url.rstrip("/") + "/"
    catalog = build_catalog(root) if root else build_catalog()
    out = site_dir / "e"
    if out.exists():
        shutil.rmtree(out)
    default_image = site_url + DEFAULT_IMAGE
    count = 0

    for event in catalog["events"]:
        event_id = text(event.get("id"))
        title = text(event.get("title"))
        performances = [p for p in event.get("performances") or [] if isinstance(p, dict)]
        if not event_id or not title:
            continue
        event_hash = f"#/event/{quote(event_id, safe='')}"
        total = sum(len(songs(p)) for p in performances)
        series = series_label(event)

        description = " · ".join(part for part in (
            series,
            date_range(performances),
            f"{len(performances)}公演" if len(performances) > 1 else venue(performances[0]) if performances else "",
            f"全{total}曲",
        ) if part) + "。セットリストをSpotifyのプレイリストで聴けます。"
        pages = [(
            out / event_id / "index.html",
            f"{title} | {SITE_NAME}",
            description,
            f"{site_url}e/{quote(event_id, safe='')}/",
            artwork(performances),
            site_url + event_hash,
        )]

        if len(performances) > 1:
            used: set[str] = set()
            for index, performance in enumerate(performances):
                performance_id = text(performance.get("id"))
                short_id = short_performance_id(event_id, performance_id)
                if not performance_id or short_id in used:
                    continue
                used.add(short_id)
                label = text(performance.get("label")) or f"公演 {index + 1}"
                description = " · ".join(part for part in (
                    series,
                    format_date(text(performance.get("date"))),
                    venue(performance),
                    f"全{len(songs(performance))}曲",
                ) if part) + "。セットリストをSpotifyのプレイリストで聴けます。"
                pages.append((
                    out / event_id / short_id / "index.html",
                    f"{title} {label} | {SITE_NAME}",
                    description,
                    f"{site_url}e/{quote(event_id, safe='')}/{quote(short_id, safe='')}/",
                    artwork([performance]) or artwork(performances),
                    f"{site_url}{event_hash}/{quote(performance_id, safe='')}",
                ))

        for path, page_title, page_description, url, image, target in pages:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(page(
                title=page_title,
                description=page_description,
                url=url,
                image=image or default_image,
                target=target,
            ), encoding="utf-8")
            count += 1
    return count


def main() -> int:
    site_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("_site")
    site_url = sys.argv[2] if len(sys.argv) > 2 else SITE_URL
    count = build(site_dir, site_url)
    print(f"{site_dir / 'e'}: {count} share pages")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
