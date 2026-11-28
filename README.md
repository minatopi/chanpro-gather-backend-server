# Cloudflare Workers への移行

このディレクトリを Wrangler プロジェクトとしてデプロイします。既存の `POST /api/secure` と `POST /api/ai` を提供します。Supabase のテーブル、RPC、認証、Realtime と TiDB の AI 会話データを引き続き利用します。

## デプロイの準備

1. `server` で `npm install` を実行します。
2. Cloudflare Hyperdrive で、既存の TiDB の MySQL 接続先を登録します。AI 会話の読み書きに使うため、Hyperdrive のクエリキャッシュを無効にしてください。
3. 発行された ID を使い、`wrangler.jsonc` に次のトップレベル設定を追加します。

   ```json
   "hyperdrive": [{ "binding": "TIDB", "id": "発行されたID" }]
   ```

4. Cloudflare Workers の Variables and Secrets に Vercel と同じ値を設定します。ローカル実行時は `server/.dev.vars` に設定できます。

| 設定 | 用途 |
| --- | --- |
| `SUPABASE_URL`、`SUPABASE_SERVICE_ROLE_KEY` | 既存の Supabase プロジェクトへの接続 |
| `SESSION_SECRET`、`IP_HASH_SECRET` | Vercel で設定していれば同じ値を使用。未設定時は従来どおりサービスロールキーを使用 |
| `OPENAI_API_KEY` | AI 機能 |
| `OPENAI_CHAT_MODEL`、`OPENAI_COMPARE_MODEL`、`OPENAI_IMAGE_MODEL` | Vercel 側でモデルを上書きしている場合に設定 |
| `IMGBB_API_KEY` | 画像アップロード |
| `AXIOM_TOKEN`、`AXIOM_DATASET`、`POSTHOG_PROJECT_KEY`、`POSTHOG_API_HOST` | 既存のログ・分析連携を継続する場合に設定 |
| `SUPABASE_ANON_KEY`、`STICKERS_URL`、`IP_RATE_LIMIT`、`IP_RATE_WINDOW_SECONDS`、`IP_BLOCK_SECONDS` | Vercel 側で設定している場合に引き継ぎ |

キーとパスワードは Cloudflare の Secret として登録してください。TiDB の接続情報は Hyperdrive に設定します。Hyperdrive を設定するまでは、TiDB が必要な AI 操作は 503 を返します。

## 公開と切り替え

```sh
npm run build
npm run deploy
```

Workers の公開 URL で `POST /api/secure` に `{"action":"check-ip"}` を送信し、接続を確認します。続いて公開前のフロントエンドでログイン、チャットの新着と過去ログ、AI 会話の読み書きを確認します。

`index.html` の先頭にある `window.CHANPRO_API_ORIGIN` を、発行された Worker のオリジンに変更してフロントエンドを公開します。値の末尾に `/` や `/api` は付けません。切り戻す場合はこの値を以前の Vercel オリジンに戻します。

- [Wrangler の設定](https://developers.cloudflare.com/workers/wrangler/configuration/)
- [Hyperdrive の MySQL 接続設定](https://developers.cloudflare.com/hyperdrive/examples/connect-to-mysql/)
