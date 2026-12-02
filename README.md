# Setlist Playlists

ラブライブ！シリーズのライブのセットリストを公開し、Spotifyの共有プレイリストやApple Music・Amazon Music（Soundiiz経由）で聴けるようにするサイトです。

- 公開サイト: https://yukachiii.github.io/setlist-playlists/

## しくみ

1. **ローカルのJSONファイルが正本です。** 公演は `data/<シリーズ>/<イベントID>.json`（1ファイル＝1イベント）、Spotifyで選んだ曲の履歴は `admin/spotify-choices.json`。ブラウザに残るのはSpotifyのログイン情報だけです。
2. **管理画面はそのJSONをGUIで編集するためのものです。** 変更は少し待つと自動でファイルに保存されます。
3. **管理画面の「GitHubに公開」で反映します。** 保存済みの変更をcommit・pushすると、GitHub Actionsがテストを実行し、`data/catalog.json` を作って公開サイトを更新します（数分かかります）。

## 使い方

`start-setlist.bat` をダブルクリックすると、ローカルサーバーが起動して管理画面（http://127.0.0.1:8767/admin/ ）が開きます。止めるときはその黒い画面を閉じます。ローカルの公開サイトは http://127.0.0.1:8767/ です。

手動で起動する場合:

```powershell
python server.py            # 既定のポートは 8767
```

### 管理画面でできること

- **公演を追加**: 「＋ 公演を追加」から、LL-Fansの未登録公演を選んでまとめて取り込む／LL-FansのURLで1件取り込む／手入力で作る。
- **セットリストを編集**: 公演を開いて、曲名・バージョン・アーティスト・番号を直接編集。曲の追加・並べ替え・削除、まとめて貼り付け（`M01. 曲名（104期 Ver.）` の形式）。
- **Spotifyの曲を選ぶ**: 「Spotify未設定の曲を探す」で、選んだ履歴・他の公演の登録・Spotify検索の順に自動で設定し、決まらない曲だけ候補（ジャケット付き）から選びます。曲ごとの「Spotify」欄からも選び直せます。未配信の曲は「未配信にする」。

### Spotifyの自動判定

検索は曲名だけで行い、正規化した曲名が完全一致するものだけを自動で選びます。バージョン付きの曲は「曲名 + バージョン」名のトラックを優先し、なければ同名のトラックを使います。同じ曲名でも別アーティスト・別音源（ISRCが違う）が複数ある場合は自動では決めず、手で選びます（シングル版とアルバム版のようにISRCが同じものは同じ音源として扱います）。

### Xなどで共有したときのカード

公開サイトのURLは `#/event/...` の形で、Xなどはこの部分を読まないため、公開時に公演ごとの共有用ページ `e/<イベントID>/`（複数公演あるときは `e/<イベントID>/<公演>/`）を `tools/build_share_pages.py` で作ります。公演名とジャケット画像入りのカードが出て、開くと公演ページへ移動します。公演ページの「Xでポスト」「リンクをコピー」はこのURLを使います。ジャケットがない公演は `site/og-image.png` を使います。

## Spotify接続（管理画面）

Spotify Developer Dashboard で、このアプリの Redirect URI に次を登録してください。`127.0.0.1` はポート番号なしで登録するとどのポートでも使えます（`localhost` は不可）。

```text
http://127.0.0.1/
```

ログイン後はサイトのルート（`/`）に戻り、ローカルサーバーが `/admin/` へ転送します。認証は Authorization Code with PKCE なので Client Secret は不要です。

## Cloudflare Worker（共有プレイリスト）

`worker/` は公開サイトから呼ばれるAPIです（https://setlist-playlists-api.ew-project.workers.dev ）。

- `POST /v1/playlists` `{eventPath, performanceId}`: 作成用アカウントで非公開の共有プレイリストを作成（2回目以降はD1に保存した既存のものを再利用し、曲順が変わっていれば更新）。
- `POST /v1/transfers/soundiiz` `{eventPath, performanceId}`: Apple Music・Amazon Music向けのSoundiiz移行画面を作成。

Workerは公開済みの `data/<シリーズ>/<ID>.json` を取り直して曲を確認するので、閲覧者が任意の曲を指定することはできません。デプロイは `worker/` で `npx wrangler deploy`。作成用アカウントの認証は `node worker/tools/connect-spotify.mjs`（ローカルサーバーを止めてから実行）で Worker Secret `SPOTIFY_REFRESH_TOKEN` に保存します。

## フォルダ構成

```text
site/       公開サイト（data/catalog.json を読み込む）
admin/      管理画面
local/      ローカルサーバー（保存・LL-Fans取り込み・GitHub公開）
server.py   ローカルサーバーの起動
data/       公演データ（正本）
tools/      build_catalog.py（Actionsで catalog.json を作る）
worker/     Cloudflare Worker
tests/      テスト
```

## テスト

```powershell
python -m unittest discover -s tests -p "test_*.py"
node --test tests/*.test.mjs worker/tests/*.test.mjs
```

GitHub Actions でも公開前に同じテストを実行し、失敗したら公開しません。
