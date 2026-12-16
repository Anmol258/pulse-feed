import { readFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { NewsAggregator } from './aggregator.js';
import { extractReadableArticle, sanitizeUrl } from './parser.js';

const USER_AGENT = 'PulseFeed/1.0 (+local-rss-reader)';
const MAX_ARTICLE_BYTES = 500 * 1024;

function isBlockedHostname(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) {
    return true;
  }
  const m172 = host.match(/^172\.(\d+)\./);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  if (/^(?:fc|fd|fe80)/i.test(host)) {
    return true;
  }
  return false;
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PUBLIC_DIR = path.resolve(__dirname, '../public');
const DEFAULT_CACHE_PATH = path.resolve(__dirname, '../.cache/news.json');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function getLanUrls(port) {
  const urls = [];
  const nets = os.networkInterfaces();
  for (const entries of Object.values(nets)) {
    for (const net of entries || []) {
      if (net.family === 'IPv4' && !net.internal) {
        urls.push(`http://${net.address}:${port}`);
      }
    }
  }
  return urls;
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req, maxBytes = 64 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new Error('Request body too large');
    }
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  return JSON.parse(text);
}

/**
 * Create an HTTP server wired to a NewsAggregator instance and static public directory.
 */
export function createServer({ aggregator, publicDir = DEFAULT_PUBLIC_DIR } = {}) {
  const resolvedPublicDir = path.resolve(publicDir);
  const sseClients = new Set();

  const onUpdate = (payload) => {
    const msg = `event: update\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of sseClients) {
      client.write(msg);
    }
  };

  aggregator.on('update', onUpdate);

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
      const pathname = reqUrl.pathname;
      const method = (req.method || 'GET').toUpperCase();

      // SSE stream
      if (method === 'GET' && pathname === '/api/stream') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });

        res.write(`event: connected\ndata: ${JSON.stringify(aggregator.getStatus())}\n\n`);
        sseClients.add(res);

        const heartbeat = setInterval(() => {
          res.write(': ping\n\n');
        }, 25000);
        if (typeof heartbeat.unref === 'function') heartbeat.unref();

        const cleanup = () => {
          clearInterval(heartbeat);
          sseClients.delete(res);
        };
        req.on('close', cleanup);
        res.on('close', cleanup);
        return;
      }

      // API routes
      if (method === 'GET' && pathname === '/api/news') {
        const result = aggregator.getNews({
          category: reqUrl.searchParams.get('category') || 'all',
          q: reqUrl.searchParams.get('q') || '',
          sourceId: reqUrl.searchParams.get('source') || '',
          limit: reqUrl.searchParams.get('limit') || 100,
        });
        sendJson(res, 200, result);
        return;
      }

      if (method === 'GET' && pathname === '/api/article') {
        const rawUrl = reqUrl.searchParams.get('url') || '';
        const cleanUrl = sanitizeUrl(rawUrl);
        if (!cleanUrl) {
          sendJson(res, 400, { error: 'Valid http:// or https:// url is required.' });
          return;
        }
        let parsedTarget;
        try {
          parsedTarget = new URL(cleanUrl);
        } catch {
          sendJson(res, 400, { error: 'Invalid URL.' });
          return;
        }
        if (isBlockedHostname(parsedTarget.hostname)) {
          sendJson(res, 400, { error: 'Private or local addresses are not allowed.' });
          return;
        }

        try {
          const upstream = await fetch(cleanUrl, {
            headers: {
              'User-Agent': USER_AGENT,
              Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
            },
            signal: AbortSignal.timeout(8000),
          });
          if (!upstream.ok) {
            sendJson(res, 200, { paragraphs: [], text: '' });
            return;
          }
          const rawText = await upstream.text();
          const html = rawText.length > MAX_ARTICLE_BYTES ? rawText.slice(0, MAX_ARTICLE_BYTES) : rawText;
          sendJson(res, 200, extractReadableArticle(html));
        } catch {
          sendJson(res, 200, { paragraphs: [], text: '' });
        }
        return;
      }

      if (method === 'GET' && pathname === '/api/status') {
        sendJson(res, 200, aggregator.getStatus());
        return;
      }

      if (method === 'POST' && pathname === '/api/refresh') {
        const result = await aggregator.refresh();
        sendJson(res, 200, result);
        return;
      }

      if (method === 'GET' && pathname === '/api/sources') {
        sendJson(res, 200, { sources: aggregator.getSources() });
        return;
      }

      if (method === 'POST' && pathname === '/api/sources') {
        let body;
        try {
          body = await readJsonBody(req);
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON request body.' });
          return;
        }
        try {
          const source = await aggregator.addCustomFeed(body);
          sendJson(res, 201, { source });
        } catch (err) {
          sendJson(res, 400, { error: err.message || 'Invalid feed details.' });
        }
        return;
      }

      if (method === 'PATCH' && pathname.startsWith('/api/sources/')) {
        const id = decodeURIComponent(pathname.slice('/api/sources/'.length));
        let body = {};
        try {
          body = await readJsonBody(req);
        } catch {
          sendJson(res, 400, { error: 'Invalid JSON request body.' });
          return;
        }
        const updated = await aggregator.toggleFeed(id, body.enabled);
        if (!updated) {
          sendJson(res, 404, { error: 'Source not found.' });
          return;
        }
        sendJson(res, 200, { source: updated });
        return;
      }

      if (pathname.startsWith('/api/')) {
        sendJson(res, 404, { error: 'Not found.' });
        return;
      }

      // Static file serving
      if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Method Not Allowed');
        return;
      }

      const relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const targetPath = path.resolve(resolvedPublicDir, relativePath);
      if (
        targetPath !== resolvedPublicDir &&
        !targetPath.startsWith(resolvedPublicDir + path.sep)
      ) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Forbidden');
        return;
      }

      try {
        const content = await readFile(targetPath);
        const ext = path.extname(targetPath).toLowerCase();
        res.writeHead(200, {
          'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
          'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
        });
        res.end(method === 'HEAD' ? undefined : content);
      } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
      }
    } catch (err) {
      if (!res.headersSent) {
        sendJson(res, 500, { error: err?.message || 'Internal Server Error' });
      }
    }
  });

  server.on('close', () => {
    aggregator.off('update', onUpdate);
    for (const client of sseClients) {
      client.end();
    }
    sseClients.clear();
  });

  return server;
}

async function main() {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '0.0.0.0';
  const refreshIntervalMs = Number(process.env.REFRESH_INTERVAL_MS) || 180000;

  const aggregator = new NewsAggregator({
    refreshIntervalMs,
    cachePath: DEFAULT_CACHE_PATH,
  });

  await aggregator.init();
  const server = createServer({ aggregator });

  server.listen(port, host, () => {
    console.log(`PulseFeed running:`);
    console.log(`  Local:   http://localhost:${port}`);
    const lanUrls = host === '127.0.0.1' ? [] : getLanUrls(port);
    for (const url of lanUrls) {
      console.log(`  iPhone:  ${url} (same Wi-Fi)`);
    }
    aggregator.start();
    aggregator.refresh().catch((err) => {
      console.error('Initial feed refresh error:', err.message);
    });
  });

  const shutdown = () => {
    aggregator.stop();
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 2000).unref();
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
