# Cloudflare Workers への移行

このディレクトリを Wrangler プロジェクトとしてデプロイします。既存の `POST /api/secure` と `POST /api/ai` を提供します。AI の会話、メッセージ、ユーザー設定、利用回数制限は D1 に保存します。投稿・返信・チャットと認証は既存の Supabase を利用します。

## デプロイの準備

1. `server` で `npm install` を実行します。
2. `npx wrangler d1 create chanpro-gather-ai` を実行し、発行された ID を `wrangler.jsonc` の `database_id` に設定します。
3. `npx wrangler d1 migrations apply AI_DB --remote` を実行します。ローカル用のスキーマは `--local` で適用します。
4. Cloudflare ダッシュボードで対象の D1 データベースを開き、Settings で Read Replication を有効にします。会話一覧・履歴・設定の読み取りはレプリカにルーティングできます。書き込み直後の読み取りには、フロントエンドが D1 ブックマークを送ります。
5. Cloudflare Workers の Variables and Secrets に Vercel と同じ値を設定します。ローカル実行時は `server/.dev.vars` に設定できます。

| 設定 | 用途 |
| --- | --- |
| `SUPABASE_URL`、`SUPABASE_SERVICE_ROLE_KEY` | 既存の Supabase プロジェクトへの接続 |
| `SESSION_SECRET`、`IP_HASH_SECRET` | Vercel で設定していれば同じ値を使用。未設定時は従来どおりサービスロールキーを使用 |
| `OPENAI_API_KEY` | AI 機能 |
| `OPENAI_CHAT_MODEL`、`OPENAI_COMPARE_MODEL`、`OPENAI_IMAGE_MODEL` | Vercel 側でモデルを上書きしている場合に設定 |
| `IMGBB_API_KEY` | 画像アップロード |
| `AXIOM_TOKEN`、`AXIOM_DATASET`、`POSTHOG_PROJECT_KEY`、`POSTHOG_API_HOST` | 既存のログ・分析連携を継続する場合に設定 |
| `SUPABASE_ANON_KEY`、`STICKERS_URL`、`IP_RATE_LIMIT`、`IP_RATE_WINDOW_SECONDS`、`IP_BLOCK_SECONDS` | Vercel 側で設定している場合に引き継ぎ |

キーとパスワードは Cloudflare の Secret として登録してください。

## 既存の AI データの移行

既存の会話を引き継ぐ場合は、切り替え時に旧 AI API への書き込みを止め、TiDB の `ai_conversations`、`ai_messages`、`ai_user_settings` をヘッダー付き UTF-8 CSV として `ai-export` に保存します。日時は UTC でエクスポートします。ファイル名はテーブル名に `.csv` を付けたものにします。

```sh
python import-ai.py ai-export ai-import.sql
npx wrangler d1 execute AI_DB --remote --file ai-import.sql
```

空の D1 データベースに一度だけ取り込みます。既存 ID と所有者は維持します。旧レート制限のカウンターは切り替え時にリセットされます。移行後に Vercel に切り戻す場合、D1 への新規書き込みも引き継ぐには別途データ移行が必要です。

## 公開と切り替え

```sh
npm run build
npm run deploy
```

Workers の公開 URL で `POST /api/secure` に `{"action":"check-ip"}` を送信し、接続を確認します。続いて公開前のフロントエンドでログイン、チャットの新着と過去ログ、AI 会話の読み書きを確認します。

`supabase/reply-delete.sql` を Supabase の SQL Editor で適用すると、ブラウザーからの直接削除を無効にします。返信は、認証済みの本人だけが `reply-delete` API から削除できます。Vercel を公開したままにする場合は、更新済みの `api/secure.js` も再デプロイしてください。

`index.html` の先頭にある `window.CHANPRO_API_ORIGIN` を、発行された Worker のオリジンに変更してフロントエンドを公開します。値の末尾に `/` や `/api` は付けません。切り戻す場合はこの値を以前の Vercel オリジンに戻します。

- [Wrangler の設定](https://developers.cloudflare.com/workers/wrangler/configuration/)
- [D1 のグローバル読み取りレプリケーション](https://developers.cloudflare.com/d1/best-practices/read-replication/)
