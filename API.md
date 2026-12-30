# Muse連携API v1

PomoTimer起動中のみ利用できます。既定URLは `http://127.0.0.1:47831`。
全リクエストで `Authorization: Bearer <API_KEY>` を指定してください。
キーは初回起動時にランダム生成され、トレイメニューの「データフォルダを開く」から `api-key.txt` を確認できます。Museの保管庫等から利用し、Gitやチャット本文に公開しないでください。

## エンドポイント

| Method | Path | 説明 |
|---|---|---|
| GET | /api/health | 接続確認 |
| GET | /api/tasks | タスク一覧・累積実作業時間 |
| GET | /api/sessions | 作業履歴（休憩も含む） |
| GET | /api/statistics | 完了タスクのカテゴリ別集計 |
| GET | /api/state | タスク・全履歴・設定・タイマー状態 |
| POST | /api/tasks | 新規タスクを登録 |
| PATCH | /api/tasks/:id | タスクの部分更新 |

POST/PATCHは `Content-Type: application/json`。認証エラーは401、存在しないリソースは404、入力エラーは400。

### GET /api/tasks

```json
{
  "tasks": [{
    "id": 1,
    "title": "LC-MS解析",
    "category": "研究",
    "estimateMinutes": 60,
    "done": false,
    "nextNote": "",
    "createdAt": "2026-12-29T05:00:00.000Z",
    "completedAt": null,
    "actualSeconds": 3000,
    "sessionCount": 2,
    "pomodoroCount": 2
  }]
}
```

actualSecondsは集中セッションの累積実作業秒数。休憩は含みません。全履歴が集計されます。

### POST /api/tasks

```json
{"title":"LC-MS解析","category":"研究","estimateMinutes":60}
```

titleは必須（1–120文字）。categoryは既定「その他」、estimateMinutesは正の整数またはnull。戻り値: `{"id":1}`（201）。

### PATCH /api/tasks/1

```json
{"done":true,"nextNote":"クロマトグラムの比較まで完了"}
```

title、category、estimateMinutes、done、nextNoteを部分更新。戻り値: `{"ok":true}`。

### GET /api/sessions

`?from=2026-12-29T00:00:00%2B09:00&to=2026-12-30T00:00:00%2B09:00` で終了時刻の範囲を指定可能（from以上、to未満）。指定なしなら全履歴。日時はISO 8601、レスポンスの日時はUTC。

```json
{"sessions":[{"id":1,"taskId":1,"taskTitle":"LC-MS解析","category":"研究","mode":"focus","plannedSeconds":1500,"actualSeconds":1680,"startedAt":"2026-12-29T05:00:00.000Z","endedAt":"2026-12-29T05:28:00.000Z","note":""}]}
```

modeはfocus / short / long。途中の一時停止はactualSecondsに含まれません。開始・終了の差とactualSecondsが一致しない場合があります。

### GET /api/statistics

カテゴリごとの完了タスク数・実績平均分数・見積もり合計・見積もりに対する実績比。estimatedRatioは見積もりのある完了タスクのみ対象（見積もりがなければnull）。totalFocusSecondsは全集中履歴の総秒数。

### ローカル接続テスト（PowerShell）

```powershell
# 「データフォルダを開く」で実際のパスを確認。
$key = (Get-Content "$env:APPDATA\PomoTimer\api-key.txt" -Raw).Trim()
$headers = @{ Authorization = "Bearer $key" }
Invoke-RestMethod "http://127.0.0.1:47831/api/health" -Headers $headers
Invoke-RestMethod "http://127.0.0.1:47831/api/tasks" -Headers $headers
```

## 外部接続について

### Neon経由でMuseに接続する

MuseにはNeon FunctionのHTTPS URLとMuse専用キーを登録します。認証は従来どおり
`Authorization: Bearer <MUSE_KEY>` です。まず `GET /api/health` で疎通を確認してください。
クラウド側では `GET /api/tasks`、`POST /api/tasks`、`PATCH /api/tasks/:id`、
`GET /api/sessions`、`GET /api/statistics` を利用できます。

PomoTimerのデータフォルダに `neon-sync.json` を置くと、起動時、タスク・実績の変更後、PCの復帰時、
および15分ごとに同期します。`url` はFunctionのHTTPSベースURL、`key` はPCの同期専用キーです。
トレイの「Neonと今すぐ同期」でも実行できます。競合が報告された場合はトレイで採用する値を選べます。
対象は1台のPomoTimerとMuseです。タスクと作業実績を同期し、タイマーと設定はPC内に保存します。
PCがオフの間のMuseでの変更は、次回同期時に反映されます。

### ローカルAPIへの接続

APIは既定でループバックにのみバインドしています。Museと同じTailscaleネットワークにPCを参加させられる場合、Tailscale ServeのHTTPSリバースプロキシを利用して接続できます。環境やバージョンによって設定手順が異なるため、Museのネットワーク到達性を確認してから設定してください。インターネットに生のHTTPを直接公開しないでください。HTTPSエンドポイントとキーをMuseの安全な保管庫に登録し、まずhealthを試してください。
