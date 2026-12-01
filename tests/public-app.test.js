const test = require("node:test");
const assert = require("node:assert/strict");

const app = require("../js/public-app.js");

test("Spotify登録状態をURIと未配信設定から判定する", () => {
  const trackId = "abcdefghijklmnopqrstuv";
  assert.equal(app.spotifyTrackId({ spotify: { uri: `spotify:track:${trackId}` } }), trackId);
  assert.equal(app.spotifyTrackId({ spotify: { uri: "spotify:track:short" } }), "");

  assert.equal(app.validSpotifyUri({ spotify: { uri: `spotify:track:${trackId}` } }), true);
  assert.equal(app.validSpotifyUri({ spotify: { uri: "spotify:track:a" } }), false);
  assert.equal(app.validSpotifyUri({ spotify: { uri: null } }), false);

  const unavailable = {
    spotifyMatchPolicy: "unavailable",
    spotify: { status: "unmatched", uri: `spotify:track:${trackId}` }
  };
  const unregistered = { spotifyMatchPolicy: "exact", spotify: { status: "unmatched" } };
  assert.equal(app.validSpotifyUri(unavailable), false);
  assert.equal(app.isSpotifyUnavailable(unavailable), true);
  assert.equal(app.isSpotifyUnavailable(unregistered), false);
  assert.equal(app.spotifyAvailabilityLabel(unavailable), "未配信");
  assert.equal(app.spotifyAvailabilityLabel(unregistered), "未登録");
});

test("Spotify登録済みの曲だけSpotifyの曲ページURLを返す", () => {
  const trackId = "abcdefghijklmnopqrstuv";
  assert.equal(
    app.spotifyTrackUrl({ spotify: { status: "matched", uri: `spotify:track:${trackId}` } }),
    `https://open.spotify.com/track/${trackId}`
  );
  assert.equal(
    app.spotifyTrackUrl({
      spotifyMatchPolicy: "unavailable",
      spotify: { status: "unmatched", uri: `spotify:track:${trackId}` }
    }),
    ""
  );
  assert.equal(app.spotifyTrackUrl({ spotify: { status: "unmatched", uri: null } }), "");
  assert.equal(app.spotifyTrackUrl({ spotify: { uri: "spotify:track:short" } }), "");
  assert.equal(app.spotifyTrackUrl({}), "");
});

test("保存済みジャケットURLはHTTPSだけを使用する", () => {
  assert.equal(
    app.spotifyArtworkUrl({ spotify: { artworkUrl: "https://example.com/cover.jpg" } }),
    "https://example.com/cover.jpg"
  );
  assert.equal(
    app.spotifyArtworkUrl({ spotify: { artworkUrl: "http://example.com/cover.jpg" } }),
    ""
  );
});

test("Spotify oEmbedからジャケットURLを取得する", async () => {
  const originalFetch = global.fetch;
  const trackId = "abcdefghijklmnopqrstuv";
  let requestedUrl = "";
  global.fetch = async (url) => {
    requestedUrl = String(url);
    return {
      ok: true,
      json: async () => ({ thumbnail_url: "https://example.com/oembed.jpg" })
    };
  };

  try {
    assert.equal(await app.fetchSpotifyArtwork(trackId), "https://example.com/oembed.jpg");
    const request = new URL(requestedUrl);
    assert.equal(request.origin + request.pathname, "https://open.spotify.com/oembed");
    assert.equal(request.searchParams.get("url"), `https://open.spotify.com/track/${trackId}`);
  } finally {
    global.fetch = originalFetch;
  }
});

test("日付を日本語の曜日付きで表示する", () => {
  assert.equal(app.formatDate("2026-02-14"), "2026.2.14 (土)");
});

test("公演JSONとイベント配列の両方を読める", () => {
  const event = { id: "event", title: "Live" };
  assert.deepEqual(app.normalizeLoadedEvents(event), [event]);
  assert.deepEqual(app.normalizeLoadedEvents({ events: [event] }), [event]);
});

test("ナンバリング公演は明示的にtrueのイベントだけを対象にする", () => {
  assert.equal(app.isNumberedLive({ isNumberedLive: true }), true);
  assert.equal(app.isNumberedLive({ isNumberedLive: false }), false);
  assert.equal(app.isNumberedLive({ title: "1st Live" }), false);
  assert.equal(app.isNumberedLive({ title: "7th Live" }), false);
});

test("公開済みの予習プレイリストだけを読み込み配信期間を表示する", () => {
  const playlists = app.normalizeStudyPlaylists({
    playlists: [
      {
        series: "hasunosora",
        tracks: [
          { title: "First", releaseDate: "2026-05-01" },
          { title: "Second", releaseDate: "2026-06-15" }
        ]
      },
      { series: "broken" }
    ]
  });
  assert.equal(playlists.length, 1);
  assert.equal(
    app.studyReleasePeriod(playlists[0].tracks),
    "2026.5.1 (金) 〜 2026.6.15 (月)"
  );
});

test("曲名候補をバージョンとアーティスト別に分けて披露公演を逆引きする", () => {
  const repeated = {
    recording: { displayTitle: "Dream Believers（105期 Ver.）", baseTitle: "Dream Believers" },
    artistHint: "蓮ノ空女学院スクールアイドルクラブ"
  };
  const events = [
    {
      id: "numbered-live",
      title: "Numbered Live",
      series: ["hasunosora"],
      isNumberedLive: true,
      performances: [
        { id: "day-1", setlist: [repeated, { ...repeated }] },
        {
          id: "day-2",
          setlist: [{
            recording: { displayTitle: "Dream Believers", baseTitle: "Dream Believers" },
            artistHint: "蓮ノ空女学院スクールアイドルクラブ"
          }]
        },
        {
          id: "day-3",
          setlist: [{
            recording: { displayTitle: "Dream Believers（105期Ver.）", baseTitle: "Dream Believers" },
            artistHint: "蓮ノ空女学院スクールアイドルクラブ"
          }]
        }
      ]
    },
    {
      id: "other-live",
      title: "Other Live",
      series: ["hasunosora"],
      isNumberedLive: false,
      performances: [{
        id: "cover",
        setlist: [{ recording: { displayTitle: "Dream Believers" }, artistHint: "別アーティスト" }]
      }]
    }
  ];

  const candidates = app.songCandidates(events, "dream believers");
  assert.equal(candidates.length, 3);
  assert.deepEqual(
    candidates.map((candidate) => [candidate.title, candidate.artist, candidate.occurrences.length]),
    [
      ["Dream Believers", "蓮ノ空女学院スクールアイドルクラブ", 1],
      ["Dream Believers", "別アーティスト", 1],
      ["Dream Believers（105期 Ver.）", "蓮ノ空女学院スクールアイドルクラブ", 2]
    ]
  );

  const numberedOnly = app.songCandidates(events, "Dream Believers", "hasunosora", true);
  assert.equal(numberedOnly.length, 2);
  assert.equal(numberedOnly.reduce((total, candidate) => total + candidate.occurrences.length, 0), 3);
});

test("端末ごとにSpotifyアプリを開くURLを作る", () => {
  const trackId = "abcdefghijklmnopqrstuv";
  const item = { spotify: { status: "matched", uri: `spotify:track:${trackId}` } };
  const webUrl = `https://open.spotify.com/track/${trackId}`;

  assert.equal(app.spotifyPlatform("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131 Mobile Safari/537.36"), "android");
  assert.equal(app.spotifyPlatform("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1"), "ios");
  assert.equal(app.spotifyPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15", 5), "ios");
  assert.equal(app.spotifyPlatform("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15", 0), "desktop");
  assert.equal(app.spotifyPlatform("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131 Safari/537.36"), "desktop");

  assert.equal(
    app.spotifyAppUrl(item, "android"),
    `intent://open.spotify.com/track/${trackId}#Intent;scheme=https;package=com.spotify.music;` +
      `S.browser_fallback_url=${encodeURIComponent(webUrl)};end`
  );
  assert.equal(app.spotifyAppUrl(item, "ios"), webUrl);
  assert.equal(app.spotifyAppUrl(item, "desktop"), `spotify:track:${trackId}`);
  assert.equal(app.spotifyAppUrl({ spotifyMatchPolicy: "unavailable", spotify: item.spotify }, "android"), "");
});
