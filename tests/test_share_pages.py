import json
import re
import tempfile
import unittest
from pathlib import Path

from tools.build_share_pages import build, short_performance_id

ART = "https://i.scdn.co/image/ab67616d0000b273" + "0" * 24
SONG = {"marker": "M01", "title": "曲", "spotify": {"id": "a" * 22, "title": "曲", "artist": "x", "artwork": ART}}


def write_event(root: Path, event: dict) -> None:
    path = root / "data" / event["series"][0] / f"{event['id']}.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(event, ensure_ascii=False), encoding="utf-8")


class SharePagesTest(unittest.TestCase):
    def test_pages_have_cards_and_redirect(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            write_event(root, {
                "id": "tour", "title": "ツアー <&>", "series": ["liella"], "numbered": True, "llfans": [],
                "source": {"name": "", "url": ""},
                "performances": [
                    {"id": "tour-tokyo-day-1", "label": "東京 Day.1", "date": "2026-01-10", "venue": "会場A", "city": "", "setlist": [SONG]},
                    {"id": "other-id", "label": "", "date": "2026-01-11", "venue": "", "city": "", "setlist": []},
                ],
            })
            write_event(root, {
                "id": "solo", "title": "単独", "series": ["muse"], "numbered": False, "llfans": [],
                "source": {"name": "", "url": ""},
                "performances": [{"id": "solo-1", "label": "", "date": "2026-02-01", "venue": "会場B", "city": "", "setlist": [{"marker": "M01", "title": "x"}]}],
            })
            site = root / "_site"
            count = build(site, "https://example.test/sl/", root=root)
            self.assertEqual(count, 4)  # tour, tour/tokyo-day-1, tour/other-id, solo
            page = (site / "e" / "tour" / "tokyo-day-1" / "index.html").read_text(encoding="utf-8")
            self.assertIn('<meta property="og:title" content="ツアー &lt;&amp;&gt; 東京 Day.1">', page)
            self.assertIn(f'<meta property="og:image" content="{ART}">', page)
            self.assertIn('<meta property="og:url" content="https://example.test/sl/e/tour/tokyo-day-1/">', page)
            self.assertIn('location.replace("https://example.test/sl/#/event/tour/tour-tokyo-day-1")', page)
            self.assertIn("2026.1.10 (土)", page)
            self.assertTrue((site / "e" / "tour" / "other-id" / "index.html").exists())
            solo = (site / "e" / "solo" / "index.html").read_text(encoding="utf-8")
            self.assertIn('content="https://example.test/sl/og-image.png"', solo)  # no artwork -> default
            self.assertIn("会場B · 全1曲", solo)
            self.assertFalse((site / "e" / "solo" / "solo-1").exists())  # single performance: event page only
            # rebuilding removes pages of deleted events
            (root / "data" / "muse" / "solo.json").unlink()
            build(site, "https://example.test/sl/", root=root)
            self.assertFalse((site / "e" / "solo").exists())

    def test_short_id_matches_site_rule(self):
        self.assertEqual(short_performance_id("ev", "ev-day-1"), "day-1")
        self.assertEqual(short_performance_id("ev", "ev-"), "ev-")
        self.assertEqual(short_performance_id("ev", "other"), "other")
        route = Path(__file__).resolve().parent.parent / "site" / "lib" / "route.js"
        self.assertTrue(re.search(r"export function shortPerformanceId", route.read_text(encoding="utf-8")))


if __name__ == "__main__":
    unittest.main()
