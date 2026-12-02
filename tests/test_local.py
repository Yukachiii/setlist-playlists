"""Tests for the local server package: LL-Fans import, file storage, HTTP API, publishing.

    python -m unittest discover -s tests -p "test_*.py"
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from tempfile import TemporaryDirectory

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from local import llfans, publish, store  # noqa: E402
from local.web import make_server  # noqa: E402

TRACK = {"id": "4lMlC1ZKMRroB2FEoVFVt8", "title": "Dream Believers", "artist": "蓮ノ空"}


def make_event(event_id: str = "hasunosora-live", series: str = "hasunosora", **extra):
    return {
        "id": event_id,
        "title": "Live",
        "series": [series],
        "performances": [{
            "id": f"{event_id}-day-1",
            "label": "Day.1",
            "date": "2026-05-02",
            "venue": "会場",
            "setlist": [
                {"marker": "M01", "title": "Dream Believers", "spotify": TRACK},
                {"marker": "M02", "title": "Song B", "version": "105期 Ver.", "spotify": "unavailable"},
                {"marker": "M03", "title": "Song C"},
            ],
        }],
        **extra,
    }


class LLFansConversionTests(unittest.TestCase):
    def test_film_live_entries_are_imported_as_songs(self):
        entries = [
            {"order": 0, "contentTypeOther": None, "note": None, "content": {"__typename": "Song", "name": "Opening Act"}},
            {"order": 1, "contentTypeOther": "フィルムライブ01", "note": "僕らのLIVE 君とのLIFE (シングルCDアニメーションMV)", "content": None},
            {"order": 2, "contentTypeOther": "フィルムライブ02", "note": "Snow halation（TVアニメ 2期 第9話 アニメ映像）", "content": None},
            {"order": 3, "contentTypeOther": None, "note": None, "content": {"__typename": "Song", "name": "Closing Song"}},
        ]
        self.assertEqual(llfans.song_setlist(entries), [
            {"marker": "OA01", "title": "Opening Act"},
            {"marker": "FILM01", "title": "僕らのLIVE 君とのLIFE"},
            {"marker": "FILM02", "title": "Snow halation"},
            {"marker": "M01", "title": "Closing Song"},
        ])

    def test_event_url_must_be_an_ll_fans_event_page(self):
        self.assertEqual(llfans.parse_event_url("https://ll-fans.jp/data/event/288"), "288")
        for url in ("https://example.com/data/event/288", "https://ll-fans.jp/data/song/428", "http://ll-fans.jp/data/event/1"):
            with self.assertRaises(llfans.LLFansError):
                llfans.parse_event_url(url)

    def test_tour_becomes_a_v1_event_with_performances_and_markers(self):
        tour = {
            "id": "288",
            "name": "ラブライブ！虹ヶ咲学園スクールアイドル同好会 8th Live! TOKIMEKI Express",
            "url": "https://example.test/official",
            "seriesIds": ["3"],
            "concerts": [{
                "id": "427", "name": "大阪公演", "venue": {"id": "23", "name": "大阪城ホール"},
                "performances": [
                    {"id": "730", "name": "Day.1", "date": "2026-06-06", "setlists": [
                        {"order": 0, "contentTypeOther": None, "note": None,
                         "content": {"__typename": "Song", "name": "Colorful Dreams! Colorful Smiles!"}},
                        {"order": 1, "contentTypeOther": "Encore", "note": "幕間映像", "content": None},
                        {"order": 2, "contentTypeOther": None, "note": "ショート Ver.｜出演者情報",
                         "content": {"__typename": "Song", "name": "OUR P13CES!!!"}},
                    ]},
                    {"id": "731", "name": "Day.2", "date": "2026-06-07", "setlists": []},
                ],
            }],
        }
        result = llfans.convert_tour(tour, "288")
        event = result["event"]
        self.assertEqual(event["id"], "nijigasaki-8th-live-tokimeki-express")
        self.assertEqual(event["series"], ["nijigasaki"])
        self.assertEqual(event["llfans"], [288])
        self.assertEqual(event["source"], {"name": "公式ページ", "url": "https://example.test/official"})
        self.assertEqual(event["performances"][0]["id"], "nijigasaki-8th-live-tokimeki-express-osaka-day-1")
        self.assertEqual(event["performances"][0]["label"], "大阪公演 Day.1")
        self.assertEqual(event["performances"][0]["venue"], "大阪城ホール")
        self.assertEqual([song["marker"] for song in event["performances"][0]["setlist"]], ["M01", "EN01"])
        self.assertEqual(event["performances"][0]["setlist"][1]["version"], "ショート Ver.")
        self.assertIn("Day.2", result["warnings"][0])
        self.assertEqual(store.clean_event(event)["id"], event["id"])  # imports are valid as saved

    def test_index_is_sorted_newest_first_and_skips_broken_items(self):
        result = llfans.convert_index([
            {"id": "287", "name": "Older Live", "startsOn": "2026-01-10", "seriesIds": ["6"]},
            {"id": "300", "name": "New Live", "startsOn": "2026-07-20", "seriesIds": ["8"]},
            {"id": None, "name": "Invalid"},
        ])
        self.assertEqual([item["llfans"] for item in result], [300, 287])
        self.assertEqual(result[0]["idSuggestion"], "ikizulive-new-live")

    def test_dash_only_venue_means_no_venue(self):
        for value in (None, "", "―", "-", "ー"):
            self.assertEqual(llfans.venue_name(value), "")
        self.assertEqual(llfans.venue_name("幕張メッセ"), "幕張メッセ")


class StoreTests(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.root = Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def files(self):
        return sorted(str(path.relative_to(self.root / "data")).replace("\\", "/") for path in (self.root / "data").glob("*/*.json"))

    def test_save_writes_one_file_per_event_and_catalog_lists_them(self):
        store.save_event(make_event(), root=self.root)
        store.save_event(make_event("liella-live", "liella"), root=self.root)
        self.assertEqual(self.files(), ["hasunosora/hasunosora-live.json", "liella/liella-live.json"])
        catalog = store.build_catalog(self.root)
        self.assertEqual([event["path"] for event in catalog["events"]], self.files())
        saved = json.loads((self.root / "data/hasunosora/hasunosora-live.json").read_text(encoding="utf-8"))
        self.assertEqual(saved["performances"][0]["setlist"][1]["spotify"], "unavailable")
        self.assertNotIn("spotify", saved["performances"][0]["setlist"][2])
        self.assertFalse(store.save_event(make_event(), root=self.root)["changed"])

    def test_renaming_or_changing_series_moves_the_file(self):
        store.save_event(make_event(), root=self.root)
        store.save_event(make_event("hasunosora-live", "muse"), root=self.root)
        self.assertEqual(self.files(), ["muse/hasunosora-live.json"])
        store.save_event(make_event("muse-live", "muse"), previous_id="hasunosora-live", root=self.root)
        self.assertEqual(self.files(), ["muse/muse-live.json"])

    def test_ids_cannot_collide(self):
        store.save_event(make_event("a-live"), root=self.root)
        store.save_event(make_event("b-live"), root=self.root)
        with self.assertRaises(store.StoreError):
            store.save_event(make_event("b-live"), previous_id="a-live", root=self.root)
        with self.assertRaises(store.StoreError):
            store.create_event(make_event("a-live"), root=self.root)
        self.assertEqual(len(self.files()), 2)

    def test_delete_removes_only_that_event(self):
        store.save_event(make_event("a-live"), root=self.root)
        store.save_event(make_event("b-live"), root=self.root)
        self.assertTrue(store.delete_event("a-live", self.root))
        self.assertFalse(store.delete_event("a-live", self.root))
        self.assertEqual(self.files(), ["hasunosora/b-live.json"])

    def test_invalid_events_are_rejected_with_a_readable_message(self):
        bad_cases = [
            make_event("Bad ID"),
            {**make_event(), "title": ""},
            {**make_event(), "series": ["Hasu Nosora"]},
            make_event() | {"performances": [{"id": "x", "date": "5/2", "setlist": []}]},
            make_event() | {"performances": [{"id": "x", "setlist": [{"title": ""}]}]},
            make_event() | {"performances": [{"id": "x", "setlist": [{"title": "a", "spotify": {"id": "short"}}]}]},
            make_event() | {"performances": [{"id": "x", "setlist": []}, {"id": "x", "setlist": []}]},
        ]
        for event in bad_cases:
            with self.assertRaises(store.StoreError):
                store.save_event(event, root=self.root)
        self.assertEqual(self.files(), [])

    def test_spotify_choices_are_validated_and_sorted(self):
        store.save_choices({"b::": {"title": "B", "spotify": "unavailable"}, "a::": {"title": "A", "spotify": TRACK}}, self.root)
        self.assertEqual(list(store.load_choices(self.root)), ["a::", "b::"])
        with self.assertRaises(store.StoreError):
            store.save_choices({"no-separator": {"spotify": TRACK}}, self.root)


class WebTests(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.root = Path(self.temp.name)
        (self.root / "site").mkdir()
        (self.root / "site/index.html").write_text("<p>site</p>", encoding="utf-8")
        (self.root / "admin").mkdir()
        (self.root / "admin/index.html").write_text("<p>admin</p>", encoding="utf-8")
        store.save_event(make_event(), root=self.root)
        self.server = make_server("127.0.0.1", 0, self.root)
        self.port = self.server.server_address[1]
        self.base = f"http://127.0.0.1:{self.port}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.temp.cleanup()

    def request(self, method, path, body=None, headers=None):
        data = json.dumps(body).encode("utf-8") if body is not None else None
        request = urllib.request.Request(self.base + path, data=data, method=method, headers={
            "Content-Type": "application/json", **(headers or {}),
        })
        opener = urllib.request.build_opener(NoRedirect)
        try:
            with opener.open(request, timeout=10) as response:
                return response.status, response.headers, response.read()
        except urllib.error.HTTPError as error:
            return error.code, error.headers, error.read()

    def test_static_routes_and_catalog(self):
        self.assertEqual(self.request("GET", "/")[2], b"<p>site</p>")
        self.assertEqual(self.request("GET", "/admin/")[2], b"<p>admin</p>")
        status, headers, body = self.request("GET", "/data/catalog.json")
        self.assertEqual(json.loads(body)["events"][0]["path"], "hasunosora/hasunosora-live.json")
        self.assertIn("application/json", headers["Content-Type"])
        self.assertEqual(self.request("GET", "/../server.py")[0], 404)

    def test_spotify_login_return_is_forwarded_to_the_admin_page(self):
        status, headers, _ = self.request("GET", "/?code=abc&state=xyz")
        self.assertEqual(status, 302)
        self.assertEqual(headers["Location"], "/admin/?code=abc&state=xyz")

    def test_writes_require_the_admin_page_origin(self):
        event = make_event()
        event["title"] = "Changed"
        self.assertEqual(self.request("PUT", "/api/events/hasunosora-live", {"event": event})[0], 403)
        self.assertEqual(self.request("PUT", "/api/events/hasunosora-live", {"event": event},
                                      {"Origin": "https://evil.example"})[0], 403)
        status, _, body = self.request("PUT", "/api/events/hasunosora-live", {"event": event}, {"Origin": self.base})
        self.assertEqual(status, 200, body)
        self.assertEqual(json.loads(self.request("GET", "/data/catalog.json")[2])["events"][0]["title"], "Changed")

    def test_create_delete_and_errors_come_back_as_json(self):
        origin = {"Origin": self.base}
        self.assertEqual(self.request("POST", "/api/events", {"event": make_event("new-live")}, origin)[0], 200)
        status, _, body = self.request("POST", "/api/events", {"event": make_event("new-live")}, origin)
        self.assertEqual(status, 400)
        self.assertIn("既に使われています", json.loads(body)["error"])
        self.assertEqual(self.request("DELETE", "/api/events/new-live", None, origin)[0], 200)
        self.assertEqual(self.request("DELETE", "/api/events/new-live", None, origin)[0], 404)
        status, _, body = self.request("GET", "/api/publish")
        self.assertFalse(json.loads(body)["ready"])


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


@unittest.skipUnless(shutil.which("git"), "git is required")
class PublishTests(unittest.TestCase):
    def test_publish_commits_and_pushes_saved_changes(self):
        with TemporaryDirectory() as directory:
            remote, work = Path(directory, "remote.git"), Path(directory, "work")
            run = lambda *args, cwd=work: subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True)  # noqa: E731
            subprocess.run(["git", "init", "--bare", "-b", "main", str(remote)], check=True, capture_output=True)
            subprocess.run(["git", "clone", str(remote), str(work)], check=True, capture_output=True)
            run("config", "user.name", "Test")
            run("config", "user.email", "test@example.com")
            run("checkout", "-b", "main")
            store.save_event(make_event(), root=work)
            before = publish.status(work)
            self.assertTrue(before["ready"])
            self.assertEqual(before["changedFiles"], 1)
            result = publish.publish(work)
            self.assertTrue(result["committed"])
            self.assertEqual(publish.status(work)["changedFiles"], 0)
            self.assertEqual(publish.status(work)["unpushedCommits"], 0)
            log = subprocess.run(["git", "log", "--oneline", "main"], cwd=remote, capture_output=True, text=True).stdout
            self.assertIn("Update setlist data (1 events)", log)
            self.assertFalse(publish.publish(work)["committed"])


if __name__ == "__main__":
    unittest.main()
