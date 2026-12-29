# PomoTimer — Windows版

Museで作成したTypeScriptのポモドーロタイマーを、独立したWindowsデスクトップアプリに移植しました。Reactの既存画面を活用し、Muse専用SDKをElectronのIPCとローカル保存に置き換えています。

## Windowsでのセットアップ

Node.js 22 LTS（22.12以上）または24 LTS、Gitをインストールしてから、PowerShellで実行してください。

```powershell
cd "$HOME\Documents\Codes"
git clone https://github.com/Porigon45/PomoTimer.git
cd PomoTimer
npm ci
npm start
```

Codesが存在しない場合: `New-Item -ItemType Directory -Force "$HOME\Documents\Codes"`。

Windowsインストーラーとポータブル版の生成:

```powershell
npm run dist:win
```

`release\` に出力されます。自己ビルドのためコード署名はなく、SmartScreen等に表示される可能性があります。npm ci によって Electron の実行ファイルも通常インストールされます。インストールスクリプトがブロックされた場合は、Electronの公式パッケージのインストールを許可したうえで `npm rebuild electron` を実行してください。

## 機能と操作

- 集中・短い休憩・長い休憩、時間の設定（初期値25/5/15分、集中15分にも変更可能）。
- 予定時間を過ぎても計測を継続し、超過分も実績に含めます。
- タスクのカテゴリと見積もり、完了状態、次の一手メモ、実績・見積もり比。
- 手動での計測記録、履歴と集計。
- ウィンドウの×または「トレイに格納」で、Windows通知領域に格納。トレイアイコンから復帰できます。
- 予定時間をメインプロセスで監視し、Windows通知と音量設定に応じたチャイムを出します。Windows通知設定や音量によっては通知・音が出ない場合があります。
- トレイメニューから正式終了するとタイマーを一時停止。PCスリープ時も一時停止し、復帰後は手動で再開します。異常終了時は最大15秒程度前のチェックポイントに戻ります（突然の終了時には直前の作業が保存されない場合があります）。
- インストール版はトレイメニューからWindowsログイン時の自動起動を設定できます。
- データはWindowsのユーザーデータフォルダ（トレイメニュー「データフォルダを開く」）の `state.json` に保存。ファイルは書き換え時に一時ファイルを用いて置換します。必要に応じてバックアップしてください。
- 元のMuseの実績・タスクデータは提供されたZIPに含まれていないため移行していません。初回起動は空のデータになります。

## Muse連携API

詳細: [API.md](API.md)。

アプリ起動中、`127.0.0.1:47831` に認証必須のHTTP APIを提供します。Museからのタスク登録・更新、実績取得、見積もり比の集計に対応。ネットワークに公開する設定は含まれていません。外部のMuseからアクセスする場合はTailscaleなどの認証・暗号化された接続を別途設定してください。

PCがオフ・スリープ中・アプリ終了中にはAPIは使えません。本版はまずWindows常駐とローカルAPIを実装したもので、クラウドデータベース同期・オフラインのMuseからのアクセス・既存Museデータ移行は今後の拡張です。

## 開発

```powershell
npm ci
npm run typecheck
npm test
npm run build
npm start
```

- `client/src/App.tsx`: Muse版をもとにしたReact画面
- `desktop/main.ts`: Electronメインプロセス・トレイ・通知
- `desktop/preload.ts`: 制限された型付きIPC
- `desktop/store.ts`: 作業実績の保存・タイマーの状態・集計
- `desktop/http.ts`: Muse用API
- `desktop/contracts.ts`: 型・入力バリデーション
- `tests/`: 保存・計測・認証APIテスト

データファイルやAPIキーはGitに登録しないでください。
