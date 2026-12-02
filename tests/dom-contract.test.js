const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const html = fs.readFileSync(path.join(root, "admin", "index.html"), "utf8");
const app = fs.readFileSync(path.join(root, "admin", "js", "app.js"), "utf8");
const css = fs.readFileSync(path.join(root, "admin", "css", "style.css"), "utf8");

test("本文解析後にSpotify接続済みなら曲検索まで自動実行する", () => {
  assert.match(app, /async function parsePageImportText\(\)/);
  assert.match(app, /async function initializePageImport\(parsed\)/);
  assert.match(app, /if \(window\.SpotifyClient\.isConnected\(\)\) \{[\s\S]*?await enrichArtistsFromSpotify\(\);/);
  assert.match(app, /const parsed = window\.SetlistPageParser\.parseLlFansPage\(rawText\);[\s\S]*?await initializePageImport\(parsed\);/);
});

test("LL-Fans URLから複数公演を取得し、同じ公演IDは上書きする", () => {
  assert.match(app, /fetch\(`\/api\/llfans-event\?url=/);
  assert.match(app, /state\.importDraft = normalizeImportDraft\(parsed\)/);
  assert.match(app, /function importedPerformanceMatchIndex\(performances, imported\)/);
  assert.match(app, /candidate\.label === imported\.label/);
  assert.match(app, /targetEvent\.performances\.splice\(existingIndex, 1, performance\)/);
  assert.match(app, /targetEvent\.performances\.push\(performance\)/);
});

test("原曲フォールバック設定をSpotify検索へ渡して結果を明記する", () => {
  assert.match(app, /searchBestTrack\(\{[\s\S]*?matchPolicy/);
  assert.match(app, /result\.matchKind === "original_fallback"[\s\S]*?"原曲で補完"/);
});

test("登録済み曲をSpotifyで再検索して差し替えられる", () => {
  assert.match(html, /id="spotify-research-all-button"/);
  assert.match(html, /class="research-song spotify-candidates-button"/);
  assert.match(app, /function openEditorSpotifyCandidateDialog\(row\)/);
  assert.match(app, /function applyManualSpotifyTrack\(track\)[\s\S]*?state\.spotifyManualContext === "editor"[\s\S]*?applyEditorSpotifyTrack\(row, track\)/);
  assert.match(app, /function applyEditorSpotifyTrack\(row, track\)[\s\S]*?item\.spotify = spotifyMatchFromTrack\(track, artist\)/);
  assert.match(app, /function spotifyMatchFromTrack\(track,[\s\S]*?trackId: track\.id/);
  assert.match(app, /status === "matched"[\s\S]*?"選び直す"/);
  assert.match(app, /async function researchDraftSetlistFromSpotify\(\)/);
  assert.match(app, /searchBestTrack\(\{[\s\S]*?title,[\s\S]*?version,[\s\S]*?matchPolicy/);
  assert.match(app, /要確認・見つからずの曲は現在の登録を保持しています/);
});

test("一度手動確定したSpotify曲を次回以降へ自動反映する", () => {
  assert.match(app, /fetchLocalJson\("\/admin\/cache\/confirmed-spotify\.json"/);
  assert.match(app, /saveLocalCache\("confirmed-spotify", state\.confirmedSpotifyMappings\)/);
  assert.match(app, /function rememberConfirmedSpotifyMapping\(title, version, track\)/);
  assert.match(app, /function findConfirmedSpotifyMapping\(title, version\)/);
  assert.match(app, /rememberConfirmedSpotifyMapping\(title, version, track\)/);
  assert.match(app, /"手動設定を自動反映"/);
  assert.match(app, /findKnownSongByTitle\(index, title\)/);
});

test("Spotify候補にアルバムジャケットを表示する", () => {
  assert.match(app, /function spotifyCandidateArtwork\(track\)[\s\S]*?spotifyTrackArtwork\(track\)/);
  assert.match(app, /track\?\.album\?\.images/);
  assert.match(app, /className = "spotify-candidate-artwork"/);
  assert.match(app, /image\.loading = "lazy"/);
  assert.match(app, /artworkUrl: spotifyTrackArtwork\(track\)/);
});

test("登録時に未登録曲を1曲ずつ設定または未配信にできる", () => {
  assert.match(html, /id="spotify-review-progress"/);
  assert.match(html, /id="mark-unavailable-spotify-candidate-button"[^>]*>この曲を未配信として登録</);
  assert.match(app, /function collectUnresolvedSpotifySongs\(\)/);
  assert.match(app, /function startSpotifyReview\(queue\)/);
  assert.match(app, /function markCurrentSpotifyReviewSongUnavailable\(\)/);
  assert.match(app, /function advanceSpotifyReview\(\)/);
  assert.match(app, /function finishSpotifyReview\(\)/);
  assert.match(app, /spotifyMatchPolicy: spotifyUnavailable \? "unavailable"/);
  assert.match(app, /savePageImportWithOptions\([\s\S]*?\{ skipSpotifyReview: true \}\)/);
});

test("同じ曲の重複確認と前のSpotify検索結果の混入を防ぐ", () => {
  assert.match(app, /const seen = new Set\(\)/);
  assert.match(app, /if \(!item\.title \|\| seen\.has\(key\)\) continue/);
  assert.match(app, /const requestId = \+\+state\.spotifySearchRequestId/);
  assert.match(app, /if \(requestId !== state\.spotifySearchRequestId\) return/);
});

test("管理画面はローカルJSONへ保存し、公開ボタンでGitHubへ送る", () => {
  assert.match(html, /id="publish-github-button"[^>]*>GitHubに公開</);
  assert.match(html, /id="github-publish-state"/);
  assert.match(app, /fetch\("\/api\/github-publish-status"/);
  assert.match(app, /postLocalApi\("\/api\/local-data", \{[\s\S]*?events: state\.database\.events/);
  assert.match(app, /async function publishAllEventsToGitHub\(\)[\s\S]*?await saveNow\(\)[\s\S]*?postLocalApi\("\/api\/github-publish"/);
  assert.match(app, /未公開の変更/);
});

test("管理データはブラウザに保存せず、data/のJSONを読み書きする", () => {
  assert.doesNotMatch(app, /setlist_admin_database_v03/);
  assert.doesNotMatch(app, /setlist_confirmed_spotify_mappings_v01/);
  assert.match(app, /fetchLocalJson\("\/data\/index\.json"\)/);
  assert.match(app, /SpotifyClient\.useTrackCacheStore\(/);
  assert.doesNotMatch(html, /id="reset-button"|id="import-button"|id="export-all-button"/);
});

test("ナンバリング公演以降の新曲をSpotifyから取得して公開できる", () => {
  assert.match(html, /id="study-playlist-button"/);
  assert.match(html, /id="study-playlist-dialog"/);
  assert.match(app, /function latestNumberedPerformance\(series/);
  assert.match(app, /event\.isNumberedLive !== true/);
  assert.match(app, /SpotifyClient\.discoverNewReleases/);
  assert.match(app, /studyPlaylists: state\.database\.studyPlaylists/);
  assert.match(app, /seriesArtists: state\.database\.seriesArtists/);
  assert.match(app, /fetch\("\/data\/series-artists\.json"/);
  assert.match(app, /function saveSeriesArtistSelection\(series/);
  assert.match(app, /saveSeriesArtistSelection\(\);/);
});

test("会場は任意入力で、空欄ならハイフンを保存する", () => {
  assert.doesNotMatch(app, /会場は必須です/);
  assert.match(app, /name: elements\.venueName\.value\.trim\(\) \|\| "-"/);
  assert.match(app, /name: elements\.pageImportVenueName\.value\.trim\(\) \|\| "-"/);
  assert.match(html, /空欄の場合は「-」で保存します/);
});

test("管理画面の公演一覧をシリーズごとのプルダウンで表示する", () => {
  assert.match(app, /function groupedEventsBySeries\(\)/);
  assert.match(app, /document\.createElement\("details"\)/);
  assert.match(app, /className = "event-series-summary"/);
  assert.match(app, /details\.open = searchActive \|\| state\.expandedEventSeries\.has\(group\.key\)/);
  assert.match(app, /state\.expandedEventSeries\.clear\(\);[\s\S]*?state\.expandedEventSeries\.add\(group\.key\)/);
  assert.match(app, /querySelectorAll\("\.event-series-group\[open\]"\)/);
  assert.match(app, /summary\.scrollIntoView\(\{ block: "start", inline: "nearest" \}\)/);
  assert.match(app, /SERIES_DISPLAY_NAMES/);
  assert.match(css, /\.event-list\s*\{[\s\S]*?flex:\s*1 1 0;[\s\S]*?grid-auto-rows:\s*max-content;/);
  assert.match(css, /\.event-series-items\s*\{[\s\S]*?max-height:[\s\S]*?overflow-y:\s*auto;/);
});

test("管理画面の公演一覧を検索・並び替えでき、日付・公演数・曲数を表示する", () => {
  assert.match(html, /id="event-search"[^>]*type="search"/);
  assert.match(html, /id="event-sort"/);
  assert.match(html, /id="event-list-summary"/);
  assert.match(app, /function eventMatchesSearch\(event, query\)/);
  assert.match(app, /function sortEventsForCatalog\(events\)/);
  assert.match(app, /event\.performances\.flatMap/);
  assert.match(app, /<span>\$\{performanceCount\}公演・\$\{trackCount\}曲<\/span>/);
});

test("ナンバリング公演は手動フラグだけで絞り込む", () => {
  assert.match(html, /id="event-numbered-live"/);
  assert.match(html, /id="numbered-live-filter"/);
  assert.match(html, /公演名から自動判定せず/);
  assert.match(app, /event\.isNumberedLive = elements\.eventNumberedLive\.checked/);
  assert.match(app, /event\.isNumberedLive === true/);
  assert.match(app, /isNumberedLive: false/);
});
