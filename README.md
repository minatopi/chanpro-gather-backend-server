# Cloudflare Workers への移行

このディレクトリを Wrangler プロジェクトとしてデプロイします。既存の `POST /api/secure` と `POST /api/ai` を提供します。AI の会話・メッセージ・利用回数制限の正本は TiDB です。投稿・返信・チャットと認証の正本は Supabase です。

AI が応答のたびに読むユーザー別システムプロンプトは、D1 を正本、TiDB の `ai_user_settings` をバックアップにします。既存のプロンプトはユーザーごとの初回読み取り時に TiDB から取り込みます。変更はまず D1 に保存され、定期処理が TiDB に反映します。失敗した書き込みは次回以降に再試行します。D1 のキャッシュ掃除は `read_cache` の期限切れ行だけを削除します。

D1 は、両 API が参照する Supabase の `app_settings` と、TiDB のユーザー別 AI 会話一覧を最大 5 秒間キャッシュします。キャッシュの期限切れや D1 障害時は、元のデータベースから取得します。会話を書き込んだり削除したりすると、そのユーザーの一覧キャッシュを無効化します。レプリカの反映待ちでは、期限内の一覧が一時的に表示される場合があります。

## デプロイの準備

1. `server` で `npm install` を実行します。
2. `npx wrangler d1 create chanpro-gather-read-cache` を実行し、発行された ID を `wrangler.jsonc` の `database_id` に設定します。
3. `npx wrangler d1 migrations apply READ_CACHE --remote` を実行します。ローカル用のスキーマは `--local` で適用します。
4. Cloudflare ダッシュボードで対象の D1 データベースを開き、Settings で Read Replication を有効にします。キャッシュの読み取りをレプリカにルーティングできます。
5. TiDB で [バックアップ用 SQL](tidb/ai-settings-backup.sql) を実行してから Worker を公開します。
6. Cloudflare Workers の Variables and Secrets に接続設定を登録します。ローカル実行時は `server/.dev.vars` に設定できます。

| 設定 | 用途 |
| --- | --- |
| `SUPABASE_URL`、`SUPABASE_SERVICE_ROLE_KEY` | 既存の Supabase プロジェクトへの接続 |
| `TIDB_DATABASE_URL` | TiDB Cloud の Serverless Driver 用接続 URL。Secret に登録 |
| `TIDB_HOST`、`TIDB_USER`、`TIDB_PASSWORD`、`TIDB_DATABASE` | URL を登録しない場合は TiDB Cloud の HTTPS ドライバー対応ホストと既存の資格情報を指定 |
| `SESSION_SECRET`、`IP_HASH_SECRET` | Vercel で設定していれば同じ値を使用。未設定時は従来どおりサービスロールキーを使用 |
| `OPENAI_API_KEY` | AI 機能 |
| `OPENAI_CHAT_MODEL`、`OPENAI_ROUTING_MODEL`、`OPENAI_IMAGE_MODEL` | モデルを上書きする場合に設定 |
| `IMGBB_API_KEY` | 画像アップロード |
| `AXIOM_TOKEN`、`AXIOM_DATASET`、`POSTHOG_PROJECT_KEY`、`POSTHOG_API_HOST` | 既存のログ・分析連携を継続する場合に設定 |
| `SUPABASE_ANON_KEY`、`STICKERS_URL`、`IP_RATE_LIMIT`、`IP_RATE_WINDOW_SECONDS`、`IP_BLOCK_SECONDS` | Vercel 側で設定している場合に引き継ぎ |

キーとパスワードは Cloudflare の Secret として登録してください。TiDB への接続には `@tidbcloud/serverless` を使います。接続情報は TiDB Cloud の Serverless Driver 用のものを使用します。

## 送信のモデレーションと投稿制限

- Workers と Vercel の両方で `OPENAI_API_KEY` を設定します。本文、添付画像、プロフィール画像は送信後に `omni-moderation-latest` で審査し、違反と判定された内容を削除します。通信エラーで保留になった審査は Workers が毎分再試行します。導入済みの環境では [審査対象外の状態を追加する SQL](supabase/moderation-unreviewable.sql) を適用してください。
- 新規環境では [初期の投稿制限 SQL](supabase/post-rate-limit.sql) と [送信後審査の SQL](supabase/post-send-moderation.sql) を順に適用します。導入済みの環境は [投稿間隔を10秒にする SQL](supabase/post-cooldown-10s.sql) を適用します。連続投稿は投稿者単位で10秒間隔とし、早すぎるリクエストには残り秒数を返します。
- チャットのリアルタイム配信はサーバーが署名し、新しい画面は署名を検証します。Workers と Vercel の両方を使う場合は同じ `SESSION_SECRET` を設定し、フロントエンドとバックエンドを合わせて更新してください。

Supabase で `chanpro_reserve_post` がスキーマキャッシュに見つからない場合、Workers は一時的に D1 で同じ投稿間隔を適用します。SQL を適用すると Supabase に戻ります。D1 に記録した制限状態は Supabase には引き継がれません。

SQL Editor で次のクエリを実行すると、投稿制限関数と審査キューの作成を確認できます。

```sql
SELECT to_regprocedure('public.chanpro_reserve_post(text)') AS post_rate_limit,
       to_regclass('public.chanpro_moderation_jobs') AS moderation_queue;
```

キューが未作成でも、Workers はリクエスト後に DM の審査と削除を試みます。キューを作成すると、審査サービスや通信が一時的に失敗した場合に定期処理で再試行できます。DM の検証時は、送信後に審査キューの `status` が `approved` または `removed` に変わることを確認してください。

## 公開と切り替え

```sh
npm run build
npm run deploy
```

Workers の公開 URL で `POST /api/secure` に `{"action":"check-ip"}` を送信し、接続を確認します。続いて公開前のフロントエンドでログイン、チャットの新着と過去ログ、AI 会話の読み書きを確認します。システムプロンプトを変更し、D1 の `backup_pending` が定期処理後に 0 になり、TiDB に同じ値が反映されることを確認します。切り替え後の AI 設定変更は Worker の API に送ってください。

`supabase/reply-delete.sql` を Supabase の SQL Editor で適用すると、ブラウザーからの直接削除を無効にします。返信は、認証済みの本人だけが `reply-delete` API から削除できます。Vercel を公開したままにする場合は、更新済みの `api/secure.js` も再デプロイしてください。

`index.html` の先頭にある `window.CHANPRO_API_ORIGIN` を、発行された Worker のオリジンに変更してフロントエンドを公開します。値の末尾に `/` や `/api` は付けません。切り戻す場合はこの値を以前の Vercel オリジンに戻します。

- [Wrangler の設定](https://developers.cloudflare.com/workers/wrangler/configuration/)
- [D1 のグローバル読み取りレプリケーション](https://developers.cloudflare.com/d1/best-practices/read-replication/)
- [TiDB Cloud Serverless Driver](https://github.com/tidbcloud/serverless-js)

## 管理者用 AI

デプロイ済み Worker の `/admin-ai` を開き、固定パスワードを入力します。Worker がルートの `index.html` を配信します。AI 処理・履歴保存には既存の Worker とデータベースを使います。

`index.html` はローカルファイルとしても開けます。接続先は指定の公開 Worker に固定されており、固定パスワードだけを入力します。

`server` で以下のシークレットを登録して、既存の手順で Worker をデプロイします。

```sh
npx wrangler secret put ADMIN_AI_PASSWORD
npx wrangler secret put ADMIN_AI_USER_ID
```

- `ADMIN_AI_PASSWORD` にはパスワードマネージャーで生成した十分に長い ASCII パスワードを設定します。
- `ADMIN_AI_USER_ID` には TiDB の `user_id` 型に適合し、既存アカウントと重複しない管理者 AI 専用の固定 ID を設定します。履歴とシステムプロンプトはこの ID に紐づきます。
- 管理者用の `/api/admin-ai` ではアプリの AI 利用回数制限と機能別の停止設定を適用しません。全体停止、IP BAN、リクエストサイズ、外部 API の上限や料金は引き続き適用されます。
# プロフィールの同一IPアカウント表示

Supabase の SQL Editor で [ip_list を使った同一IPアカウント照合用 SQL](supabase/profile-ip-list.sql) を適用します。ログインしたユーザーがプロフィールを開くと、`users.ip_list` に共通のIPがある他のアカウントを最大50件表示します。照合APIはアカウントID、ユーザー名、アイコンURLを返します。

続けて [プロフィールと検索の高速化用SQL](supabase/profile-search-performance.sql) を適用します。プロフィールの索引、表記ゆれに対応する検索、旧開発者メッセージ用テーブルの権限変更が含まれます。

## ステータスとスタンプの公開

Worker とフロントエンドの公開前に D1 のマイグレーションを適用します。

The status endpoint queries existing Axiom API logs in `AXIOM_DATASET` (default `chanpro`). Set `AXIOM_QUERY_TOKEN` with query access, or use an existing `AXIOM_TOKEN` with query access. Set `AXIOM_ORG_ID` if required. The status endpoint does not emit telemetry or take snapshots.

The endpoint also reads the shared Supabase `app_settings` flags and returns an `enabled` field for each feature. A feature turned off through the management site reports `stopped` even before an Axiom event arrives. When any Axiom query fails, `metricsAvailable` is false and features without observations can report `unknown`. Successful Gather login telemetry uses `login_scope` to distinguish ordinary accounts from admin and developer accounts.

`/api/status` defaults to seven days and accepts `?hours=24`. Latency is calculated from the requests present in the existing logs. The chart shows the proportion of successful responses among observed successful responses and HTTP 5xx errors. Periods without observations have no value. Maintenance and investigation appear when matching events are present in Axiom. Historical D1 telemetry is not imported.

For an existing deployment, deploy the Axiom-backed Worker before applying `0007_drop_d1_status_logs.sql`. This migration permanently deletes the six legacy D1 status tables and their contents.

## Chat file attachments

Set the Worker secret with `npx wrangler secret put UPLOADTHING_TOKEN` and allow public-read uploads in the UploadThing application. Anyone with the direct URL can read a new file until deletion. Never put the token in the page or wrangler.jsonc. The chat uses the original image uploader for images. Other files are limited to 32 MiB and sent through the authenticated Worker. The Worker creates the D1 chat_files table on the first upload. A file expires at the same UTC time one calendar month later, clamped to the last day of the month. The minute cron deletes expired files in batches of 50. Keep this cron enabled and the secret configured. Existing messages retain attachment names after expiry.
