# FlowDo Discord Webhook Proxy

This directory contains serverless proxies (Cloudflare Worker and Vercel Serverless Function) to keep your Discord Webhook URL 100% private and protected from GitHub secret scanning bots.

---

## 🔒 Why Was Your Previous Webhook Deleted?

GitHub maintains a **Secret Scanning Partner Program** with Discord. Whenever a Discord webhook URL (`https://discord.com/api/webhooks/...`) is committed or pushed to a public repository—or bundled into a public Vite build via a `VITE_*` environment variable—GitHub's scanner notifies Discord, which automatically revokes the webhook token.

### Security Rules in FlowDo:
1. **Never commit `.env` or raw Discord webhook URLs** to the repository.
2. **Never use a `VITE_` prefix** for `DISCORD_WEBHOOK_URL`. Only server-side proxies read `DISCORD_WEBHOOK_URL`.
3. **Send structured alert payloads** (`{ userEmail, taskTitle, category, missedDate }`) from the browser to the backend proxy (`/api/discord-webhook` locally or `VITE_DISCORD_PROXY_URL` in production), which builds and relays the Discord embed server-side.

---

## 🧪 Local Testing (`npm run dev`)

Vite's local dev middleware in `vite.config.js` routes `/api/discord-webhook` to `api/discord-webhook.js` on the Node.js server side:

1. Ensure `.env` is ignored by `.gitignore` and untracked in Git (`git rm --cached .env`).
2. Add your webhook strictly under the server-side variable `DISCORD_WEBHOOK_URL` in `.env` (leave `VITE_DISCORD_PROXY_URL=` blank locally):
   ```env
   VITE_DISCORD_PROXY_URL=
   DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/<WEBHOOK_ID>/<WEBHOOK_TOKEN>
   ```
3. Run `npm run dev` and click **Kirim Tes Alert** inside the **Jadwal Otomatis (Schedules)** modal.

---

## ⚡ Option 1: Cloudflare Worker (Recommended for GitHub Pages)

1. Deploy `proxy/cloudflare-worker/worker.js` via Cloudflare Dashboard or Wrangler CLI:
   ```bash
   cd proxy/cloudflare-worker
   npx wrangler secret put DISCORD_WEBHOOK_URL
   # Paste: https://discord.com/api/webhooks/<WEBHOOK_ID>/<WEBHOOK_TOKEN>
   npx wrangler deploy
   ```
2. Copy your deployed Worker URL:
   `https://flowdo-discord-proxy.<your-subdomain>.workers.dev`

---

## ▲ Option 2: Vercel Serverless Function (`api/` or `proxy/vercel/`)

1. Deploy either the root repository (uses `api/discord-webhook.js`) or `proxy/vercel`:
   ```bash
   cd proxy/vercel
   npx vercel
   ```
2. In your Vercel Project Dashboard under **Settings** > **Environment Variables**, set:
   - `DISCORD_WEBHOOK_URL` = `https://discord.com/api/webhooks/<WEBHOOK_ID>/<WEBHOOK_TOKEN>`
3. Your proxy endpoint will be:
   `https://<your-vercel-deployment>.vercel.app/api/discord-webhook`

---

## 🔗 Connecting Production Frontend (GitHub Pages)

1. Go to your GitHub repository **Settings** > **Secrets and variables** > **Actions**.
2. Set `VITE_DISCORD_PROXY_URL` to your **deployed proxy URL** (Cloudflare Worker or Vercel URL—never the raw Discord webhook URL).
3. Push to `main`; `.github/workflows/deploy.yml` builds `./dist` using `VITE_DISCORD_PROXY_URL`.
