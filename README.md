# Cloudflare Workers への移行

このディレクトリを Wrangler プロジェクトとしてデプロイします。既存の `POST /api/secure` と `POST /api/ai` を提供します。AI の会話・メッセージ・ユーザー設定・利用回数制限の正本は TiDB です。投稿・返信・チャットと認証の正本は Supabase です。

D1 は、両 API が参照する Supabase の `app_settings` と、TiDB のユーザー別 AI 会話一覧を最大 5 秒間キャッシュします。キャッシュの期限切れや D1 障害時は、元のデータベースから取得します。会話を書き込んだり削除したりすると、そのユーザーの一覧キャッシュを無効化します。レプリカの反映待ちでは、期限内の一覧が一時的に表示される場合があります。

## デプロイの準備

1. `server` で `npm install` を実行します。
2. `npx wrangler d1 create chanpro-gather-read-cache` を実行し、発行された ID を `wrangler.jsonc` の `database_id` に設定します。
3. `npx wrangler d1 migrations apply READ_CACHE --remote` を実行します。ローカル用のスキーマは `--local` で適用します。
4. Cloudflare ダッシュボードで対象の D1 データベースを開き、Settings で Read Replication を有効にします。キャッシュの読み取りをレプリカにルーティングできます。
5. Cloudflare Workers の Variables and Secrets に Vercel と同じ値を設定します。ローカル実行時は `server/.dev.vars` に設定できます。

| 設定 | 用途 |
| --- | --- |
| `SUPABASE_URL`、`SUPABASE_SERVICE_ROLE_KEY` | 既存の Supabase プロジェクトへの接続 |
| `TIDB_HOST`、`TIDB_PORT`、`TIDB_USER`、`TIDB_PASSWORD`、`TIDB_DATABASE` | 既存の TiDB への MySQL/TLS 直接接続。ポート省略時は 4000 |
| `SESSION_SECRET`、`IP_HASH_SECRET` | Vercel で設定していれば同じ値を使用。未設定時は従来どおりサービスロールキーを使用 |
| `OPENAI_API_KEY` | AI 機能 |
| `OPENAI_CHAT_MODEL`、`OPENAI_COMPARE_MODEL`、`OPENAI_IMAGE_MODEL` | Vercel 側でモデルを上書きしている場合に設定 |
| `IMGBB_API_KEY` | 画像アップロード |
| `AXIOM_TOKEN`、`AXIOM_DATASET`、`POSTHOG_PROJECT_KEY`、`POSTHOG_API_HOST` | 既存のログ・分析連携を継続する場合に設定 |
| `SUPABASE_ANON_KEY`、`STICKERS_URL`、`IP_RATE_LIMIT`、`IP_RATE_WINDOW_SECONDS`、`IP_BLOCK_SECONDS` | Vercel 側で設定している場合に引き継ぎ |

キーとパスワードは Cloudflare の Secret として登録してください。TiDB 側では Workers から到達可能な接続先と、有効な TLS 証明書を使用します。既存の TiDB と Supabase のデータはそのまま利用できます。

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
- [Workers から MySQL への直接接続](https://developers.cloudflare.com/workers/databases/connecting-to-databases/)
