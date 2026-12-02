# Setlist Playlists 0.4

ラブライブ！シリーズのライブ情報とセットリストを公開し、作成用Spotifyアカウントの共有プレイリストを閲覧者へ提供するサイトです。

- 公開ページ: `/`
- 管理画面: `/admin/`
- 公演JSON: `/data/{シリーズID}/`

## しくみ

1. **ローカルのJSONがすべての正本です。** 公演は `data/`、Spotifyの確定履歴と曲キャッシュは `admin/cache/` に保存します。ブラウザには管理データを保存しません（Spotifyのログイン情報だけはブラウザに残ります）。
2. **管理画面は、そのJSONをGUIで編集するためのものです。** 変更はその場で自動的にファイルへ保存されます。
3. **管理画面の「GitHubに公開」を押すと、** 保存済みの変更をcommit・pushします。GitHub Actionsの完了後に公開サイトへ反映されます。

## 起動

普段はプロジェクト直下の `start-setlist.bat` をダブルクリックしてください。専用サーバーを起動し、管理画面を自動的に開きます。停止するときはBATの画面で `Ctrl+C` を押すか、ウィンドウを閉じます。既にサーバーが動いている場合は二重起動せず、管理画面だけを開きます。

公開ページを直接開きたい場合は、PowerShellから次のように起動できます。

```powershell
.\start-setlist.bat public
```

手動で起動する場合は、プロジェクトフォルダでPowerShellを開き、専用サーバーを実行します。

```powershell
python server.py
```

ブラウザで次のURLを開きます。

```text
公開ページ  http://127.0.0.1:8767/
管理画面    http://127.0.0.1:8767/admin/
```

`python -m http.server` でも公開ページは表示できますが、LL-Fans URLからの一括取得は動作しません。管理画面を使う場合は `server.py` を起動してください。

## 公開ページ

公演JSONは `data/hasunosora/`、`data/nijigasaki/` のように、イベントの先頭シリーズIDごとのフォルダへ保存します。シリーズ未設定のイベントは `data/other/` に保存します。`data/index.json` に列挙した相対パスを読み込み、次の機能を提供します。

- 公演名・会場名の検索
- 曲名候補を選び、その曲が披露された公演・Dayを逆引き
- シリーズによる絞り込み
- 公演回／Dayの切り替え
- セットリストとSpotify登録状況の確認
- Spotifyログイン不要の共有プレイリスト作成・表示
- 共有SpotifyプレイリストからApple Music・Amazon Musicへの外部移行
- 最新ナンバリング公演以降に配信された新曲の予習プレイリスト作成

プレイリストには有効な `spotify.uri` がある曲だけをセットリスト順で追加します。同じ曲が複数回ある場合も曲順どおり残します。Spotify未配信曲と未登録曲は除外し、作成前に対象曲数を表示します。初回リクエスト時だけCloudflare Workerが作成用アカウントでプレイリストを作成し、同じ公演の2回目以降はD1に保存した既存URLを返します。

Apple Music・Amazon Music向けのプレイリストはSoundiizを経由して作成します。ボタンを押すと公開済み公演JSONから曲名・アーティスト名をSoundiizへ直接送り、24時間有効な移行画面を開きます。SpotifyプレイリストURLのコピーや貼り付けは不要です。移行先サービスの認証情報は当サイトでは扱いません。

訪問ページのSpotify登録済み曲にはアルバムジャケットを表示します。新しく登録する曲はジャケットURLをJSONへ保存し、既存データはSpotify公式oEmbedから画像を補完します。同じTrack IDの画像取得結果はページ内で再利用します。

予習プレイリストは、終了済みの最新ナンバリング公演の日付を基準にします。管理画面の「予習プレイリスト」でシリーズを選ぶと、既存曲からSpotifyアーティスト候補を収集できます。取得済みのSpotify曲情報は `admin/cache/spotify-tracks.json` へ保存するため、レート制限や再読み込みの後も未取得分だけ再開します。チェック済みアーティストだけをシリーズ別許可リストとして `data/series-artists.json` へ保存します。新しく見つかった候補は既存の許可リストへ自動追加せず、手動確認後にチェックしてください。Spotify上の全作品を確認し、同じISRCのシングル版・アルバム再収録を同一音源としてまとめ、最初の配信日が基準日より後の曲だけを保存します。公開後は訪問ページからSpotify、Apple Music、Amazon Music向けに作成できます。

ローカルの公開ページ（`http://127.0.0.1:8767/`）は、管理画面で保存した `data/` をそのまま表示します。管理画面で公演を追加・削除すると、`data/index.json` も自動で更新されます。

```json
{
  "schemaVersion": "0.3",
  "events": [
    "hasunosora/hasunosora-1st-live-tour-run-can-fun.json",
    "hasunosora/hasunosora-2nd-live-tour-blooming-with.json"
  ]
}
```

## 管理画面でLL-Fansから公演を追加

イベントページのURL（例: `https://ll-fans.jp/data/event/288`）を貼り付けて「読み込む」を押すと、会場・Dayに分かれた公演をまとめて取得します。

1. `/admin/` で「＋ 公演を追加」→「LL-FansのURLから追加」を選ぶ
2. LL-FansのイベントURLを貼り付けて「読み込む」を押す
3. 各公演の内容、セットリスト、Spotify検索結果を確認する
4. 「登録する」を押す
5. Spotify未設定の曲があれば、候補を選ぶか「この曲を未配信として登録」で次の曲へ進む
6. 最後の曲を確認すると登録が完了し、`data/` へ保存される
7. 右上の「GitHubに公開」を押すと、GitHub Actions経由で公開サイトへ反映される

複数の新規公演をまとめて追加する場合は「＋ 公演を追加」→「LL-Fansの未登録公演から選ぶ」を使います。LL-Fansの公演一覧とローカルデータを比較し、未登録公演だけを表示します。シリーズや公演名で絞り込み、複数選択して取り込めます。登録済み曲とSpotifyで一意に一致した曲は自動反映し、判断できない曲だけを一曲ずつ確認します。一覧は10分間キャッシュされ、「一覧を更新」を押した場合のみLL-Fansから取り直します。

取り込んだ公演はローカルの `data/` に保存されます。内容を確認してから「GitHubに公開」を押してください。

## 予習プレイリストを更新

1. Spotifyへ接続する
2. 管理画面上部の「予習プレイリスト」を開く
3. シリーズを選び「候補をSpotifyから取得」を押す
4. 別シリーズのカバー元など、対象外のアーティストのチェックを外す
5. 「選択したアーティストから新曲を更新」を押す
6. 内容を確認して「全変更を公開」を押す

アーティストの選択結果と取得した曲は管理データへ保存されます。次回以降は保存済みの選択を使って新曲だけを更新できます。未来日付の公演や、ナンバリング公演フラグが付いていないイベントは基準日に使用しません。

Spotify接続済みなら解析後に曲検索とアーティスト補完を自動実行します。MC、幕間、告知、「初」、開場・開演時刻など、schema 0.3に存在しない項目は保存しません。

会場は任意入力です。配信・バーチャル公演などで会場がない場合や、LL-Fansの会場表示がハイフンの場合は「-」として保存します。

ナンバリング公演は公演名から自動判定しません。管理画面のイベント情報で「ナンバリング公演」に手動でチェックを付けると、管理画面と公開サイトの「ナンバリング公演のみ」絞り込み対象になります。このフラグは公開JSONにも保存されます。

登録ボタンを押した時点でSpotify未登録の曲だけを、ジャケット付き候補画面で1曲ずつ確認できます。候補を選ぶか「未配信」として登録すると自動で次の曲へ進み、同じ「曲名＋バージョン」が複数公演にある場合は1回の確認結果をまとめて反映します。「確認を中止」しても、それまでのSpotify設定・未配信設定は保持されます。公開ページでは、未配信に設定した曲を「未配信」、Spotify情報をまだ設定していない曲を「未登録」と区別して表示します。

登録済み公演の「編集」を開き、「Spotifyで全曲再検索」を押すと、Spotify登録済みの曲も含めてセットリスト全曲を曲名だけで再検索します。一意に一致した曲はまとめて更新し、候補複数・見つからない曲は現在の登録を保持したまま個別確認に残します。最後に「公演を保存」を押すとTrack ID・URI・アーティスト名を確定します。各曲の「Spotifyで再検索」も引き続き利用できます。

候補から手動選択した「曲名＋バージョン → Spotify曲」は、その時点で確定履歴として `admin/cache/confirmed-spotify.json` へ保存します。次回以降に同じ曲が現れた場合はSpotify検索より先に自動反映します。バージョン表記が異なっても、その曲名に保存されているTrack IDが1種類だけなら再利用し、複数のTrack IDがある場合だけ手動確認に戻します。確定履歴もGitHubへの公開時に一緒にcommitされます（公開サイトには含まれません）。

シリーズ名は `nijigasaki`、`ikizulive`、`hasunosora` などのIDへ変換し、イベントIDと公演IDは公演名から生成します。

## GitHub Pagesへ公開

最初に空のGitHubリポジトリを作成し、このプロジェクトへ `origin` を1回だけ設定します。

```powershell
git remote add origin https://github.com/ユーザー名/リポジトリ名.git
```

GitHubのリポジトリ設定で、PagesのSourceを「GitHub Actions」に設定してください。以後はローカル管理画面の「GitHubに公開」で更新できます。

公開操作のcommit対象は、このプロジェクト内の未反映の変更すべてです。管理画面右上に未公開の変更ファイル数を表示します。pushに失敗した場合もローカルcommitは保持されるため、認証や通信を直してからもう一度「GitHubに公開」を押すとpushを再試行できます。

`.github/workflows/pages.yml` は公開用の `index.html`、`css/`、`js/`、`data/` とSpotify認証コールバックに必要な1ファイルだけをGitHub Pagesへ配信します。管理画面本体、`server.py`、起動用BAT、テストは公開サイトに含まれません。

## Spotify接続

Spotify Developer Dashboardで、このアプリのRedirect URIに公開ページのルートURLを登録してください。管理画面の認証もこのURLで受け取り、自動的に `/admin/` へ戻ります。

ローカル用はポート番号を付けずに登録します。Spotifyは `127.0.0.1` に限りポート番号の違いを許可するため、ローカルサーバーのポートを変えても再登録は不要です（`localhost` は使えません）。

```text
http://127.0.0.1/
```

GitHub Pagesへ公開する場合は、公開ページのルートURLも追加します。

```text
https://yukachiii.github.io/setlist-playlists/
```

管理画面の認証にはAuthorization Code with PKCEを使用するため、Client Secretは不要です。接続情報は同じブラウザで再利用し、認証中だけ必要なPKCE確認情報はそのタブのsessionStorageに保持します。

公開ページの閲覧者はSpotifyへ接続しません。Cloudflare Workerに保存した作成用アカウントの認証情報を使い、`playlist-modify-private` 権限で共有用プレイリストを作成します。認証情報はWorker Secretだけに保存し、公開JavaScriptやGitHubへ含めません。

管理画面のSpotify検索語には曲名だけを使用します。`104期 Ver.` などのバージョン欄があっても、Spotify側の曲名が完全一致で一意なら自動適用します。同じ曲がシングルとアルバムの両方に収録されていてもISRCが同じなら同一音源としてまとめます。別アーティストや異なるISRCの同名曲は自動決定せず、手動選択に回します。

Spotifyの接続情報は管理画面を開いたブラウザへ保存し、アクセストークンの期限が切れた場合も更新トークンで自動再接続します。「接続解除」を押した場合やSpotify側で接続が失効した場合だけ、再認証が必要です。PKCEの一時的な確認情報は認証中のタブにだけ保持します。

## Cloudflare Worker

共有プレイリストAPIは `worker/` にあります。公開ページからは公演JSONの相対パスと公演IDだけを送り、Workerが公開済みJSONを再取得して曲リストを検証します。閲覧者が任意の曲名やSpotify URIを指定することはできません。

作成済みプレイリストはD1の `shared_playlists` に保存します。セットリストの曲順が変わった場合は、次のリクエスト時に既存プレイリストを更新します。

```text
https://setlist-playlists-api.ew-project.workers.dev
```

## テスト

```powershell
node --check admin/js/page-text-parser.js
node --check admin/js/known-song-cache.js
node --check admin/js/spotify-client.js
node --check admin/js/app.js
node --check js/public-playlist-client.js
node --check js/public-app.js
node --test tests/*.test.js
node --test worker/tests/*.test.mjs
python -m unittest discover -s tests -p "test_*.py" -v
```

管理データはすべてプロジェクト内のファイルなので、GitHubへの公開がそのままバックアップになります。
