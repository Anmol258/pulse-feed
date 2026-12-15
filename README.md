# PulseFeed

A 100% free, zero-dependency, auto-updating news dashboard for **Tech**, **Streaming**, and **Finance**.

Built with native Node.js (v22 ESM), Server-Sent Events (SSE) for real-time updates, and vanilla HTML/CSS/JS — no API keys, no paid tiers, and no `node_modules` required.

## Quick Start

```bash
npm start
```

Then open [http://localhost:3000](http://localhost:3000) in your browser.

## Use on iPhone

PulseFeed is an installable iOS Progressive Web App (PWA) with safe-area support, touch-friendly controls, and instant resume refresh.

### 1. Same Wi-Fi (Instant & Free)
1. Start the server on your computer:
   ```bash
   npm start
   ```
   It prints a local network URL such as `iPhone:  http://192.168.1.x:3000 (same Wi-Fi)`.
2. Open that URL in **Safari** on your iPhone (connected to the same Wi-Fi network).
3. Tap **Share** (the square with an upward arrow) → **Add to Home Screen** → **Add**.
4. Launch **PulseFeed** from your iPhone Home Screen for a full-screen, native-feeling app.

### 2. Run 24/7 Without Your Laptop (100% Free)

Choose either free cloud option so your iPhone works anywhere even when your laptop is off:

#### Option A: GitHub Pages + GitHub Actions (Recommended — zero cold starts, no credit card)
GitHub Actions fetches your free news feeds every ~15 minutes and deploys the static bundle to GitHub Pages automatically.
1. Create a public GitHub repository and push this repo (`main` branch).
2. On GitHub, open **Settings → Pages** and set **Source** to **GitHub Actions**.
3. Wait ~1 minute for the **Deploy PulseFeed to GitHub Pages** workflow to finish.
4. Open `https://<your-username>.github.io/<repo-name>/` in Safari on your iPhone and tap **Share → Add to Home Screen**.

#### Option B: Render Free Tier (Live SSE + custom RSS feeds)
Uses the included [`render.yaml`](render.yaml) blueprint to run the Node.js server in the cloud.
1. Push this repo to GitHub.
2. In Render, click **New → Blueprint**, select your repo, and deploy on the **Free** plan.
3. Open your Render `https://...onrender.com` URL in Safari on your iPhone and tap **Share → Add to Home Screen**.

## Features

- **100% Free Sources (No API Keys)**: Aggregates public RSS, Atom, and Hacker News Algolia feeds across Tech, Streaming, and Finance.
- **Auto-Updating Live Feed**: Automatically refreshes feeds in the background (default every 3 minutes) and pushes live updates to the browser via Server-Sent Events (`/api/stream`), highlighting newly arrived stories with a `NEW` badge and live toast.
- **Clean UI**: Dark and Light modes, Grid and Compact headline-scanner views, instant search (`/` shortcut, `Esc` to clear), source filtering, and local bookmarks (`Saved` tab).
- **Custom Sources Drawer**: Inspect feed health, pause/enable built-in feeds, or add any custom free `http://` or `https://` RSS/Atom feed.

## Configuration

Optional environment variables:

- `PORT` — HTTP port (default: `3000`)
- `HOST` — Bind address (default: `0.0.0.0` so devices on your Wi-Fi can connect; set `127.0.0.1` for local-only)
- `REFRESH_INTERVAL_MS` — Auto-refresh interval in milliseconds (default: `180000` / 3 minutes)

Example:

```bash
PORT=4000 REFRESH_INTERVAL_MS=60000 npm start
```

## Running Tests

```bash
npm test
```
