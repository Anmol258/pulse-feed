# PulseFeed

A 100% free, zero-dependency, auto-updating news dashboard for **Tech**, **Streaming**, and **Finance**.

Built with native Node.js (v22 ESM), Server-Sent Events (SSE) for real-time updates, and vanilla HTML/CSS/JS — no API keys, no paid tiers, and no `node_modules` required.

## Quick Start

```bash
npm start
```

Then open [http://127.0.0.1:3000](http://127.0.0.1:3000) in your browser.

## Features

- **100% Free Sources (No API Keys)**: Aggregates public RSS, Atom, and Hacker News Algolia feeds across Tech, Streaming, and Finance.
- **Auto-Updating Live Feed**: Automatically refreshes feeds in the background (default every 3 minutes) and pushes live updates to the browser via Server-Sent Events (`/api/stream`), highlighting newly arrived stories with a `NEW` badge and live toast.
- **Clean UI**: Dark and Light modes, Grid and Compact headline-scanner views, instant search (`/` shortcut, `Esc` to clear), source filtering, and local bookmarks (`Saved` tab).
- **Custom Sources Drawer**: Inspect feed health, pause/enable built-in feeds, or add any custom free `http://` or `https://` RSS/Atom feed.

## Configuration

Optional environment variables:

- `PORT` — HTTP port (default: `3000`)
- `HOST` — Bind address (default: `127.0.0.1`)
- `REFRESH_INTERVAL_MS` — Auto-refresh interval in milliseconds (default: `180000` / 3 minutes)

Example:

```bash
PORT=4000 REFRESH_INTERVAL_MS=60000 npm start
```

## Running Tests

```bash
npm test
```
