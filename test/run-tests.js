import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { mergeScrapedArticles, scrapeFeedsInBrowser } from '../public/scraper.js';
import { NewsAggregator } from '../src/aggregator.js';
import { buildStaticSite } from '../src/build-static.js';
import { extractReadableArticle, parseHnAlgolia, parseRssOrAtom, sanitizeUrl } from '../src/parser.js';
import { createServer } from '../src/server.js';

const RSS_SAMPLE = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/">
  <channel>
    <title>Tech Sample</title>
    <item>
      <title><![CDATA[AI Chips &amp; Open Hardware &#x2014; 2026]]></title>
      <link>https://example.com/tech/ai-chips</link>
      <pubDate>Tue, 15 Dec 2026 10:00:00 GMT</pubDate>
      <description><![CDATA[<p>Next-gen chips arrive &amp; benchmark faster.</p><img src="https://example.com/img/chip.jpg" />]]></description>
    </item>
    <item>
      <title>Malicious Link Item</title>
      <link>javascript:alert(1)</link>
      <pubDate>Tue, 15 Dec 2026 09:00:00 GMT</pubDate>
      <description>Should be rejected</description>
    </item>
  </channel>
</rss>`;

const ATOM_SAMPLE = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>The Verge</title>
  <entry>
    <title>Streaming Platform Shifts</title>
    <link rel="self" href="https://example.com/self" />
    <link rel="alternate" type="text/html" href="https://example.com/streaming/shift" />
    <updated>2026-12-15T11:30:00Z</updated>
    <summary>Creators adapt to &quot;new&quot; revenue splits.</summary>
    <media:thumbnail url="https://example.com/thumb.png" />
  </entry>
</feed>`;

const HN_SAMPLE = {
  hits: [
    {
      objectID: '12345',
      title: 'Show HN: Zero-dependency Node Feed',
      url: 'https://example.com/hn/zero-dep',
      created_at: '2026-12-15T12:00:00Z',
      points: 142,
      num_comments: 31,
    },
    {
      objectID: '67890',
      title: 'Ask HN: Best Finance RSS Feeds?',
      url: null,
      created_at: '2026-12-15T08:00:00Z',
      points: 55,
      num_comments: 19,
    },
  ],
};

test('parser: RSS 2.0 with CDATA, entities, image extraction, and javascript: URL rejection', () => {
  const articles = parseRssOrAtom(RSS_SAMPLE, {
    id: 'tech-sample',
    name: 'Tech Sample',
    category: 'tech',
  });

  assert.equal(articles.length, 1);
  assert.equal(articles[0].title, 'AI Chips & Open Hardware — 2026');
  assert.equal(articles[0].url, 'https://example.com/tech/ai-chips');
  assert.equal(articles[0].image, 'https://example.com/img/chip.jpg');
  assert.match(articles[0].summary, /Next-gen chips arrive & benchmark faster\./);
  assert.equal(articles[0].category, 'tech');
  assert.equal(sanitizeUrl('javascript:alert(1)'), null);
});

test('parser: Atom entry prefers rel="alternate" and extracts media thumbnail', () => {
  const articles = parseRssOrAtom(ATOM_SAMPLE, {
    id: 'atom-sample',
    name: 'Atom Sample',
    category: 'streaming',
  });

  assert.equal(articles.length, 1);
  assert.equal(articles[0].url, 'https://example.com/streaming/shift');
  assert.equal(articles[0].summary, 'Creators adapt to "new" revenue splits.');
  assert.equal(articles[0].image, 'https://example.com/thumb.png');
});

test('parser: HN Algolia JSON and malformed XML resilience', () => {
  const hnArticles = parseHnAlgolia(HN_SAMPLE, {
    id: 'hn-algolia',
    name: 'Hacker News',
    category: 'tech',
  });
  assert.equal(hnArticles.length, 2);
  assert.equal(hnArticles[0].url, 'https://example.com/hn/zero-dep');
  assert.equal(hnArticles[1].url, 'https://news.ycombinator.com/item?id=67890');

  assert.deepEqual(parseRssOrAtom('<not-valid-xml><broken', { id: 'x', name: 'X', category: 'tech' }), []);
  assert.deepEqual(parseRssOrAtom('', { id: 'x', name: 'X', category: 'tech' }), []);
});

test('parser: strips double-encoded Google News HTML tags and avoids raw link leak in summary', () => {
  const gnewsXml = `<?xml version="1.0" encoding="UTF-8"?>
  <rss version="2.0">
    <channel>
      <item>
        <title>Tech Leads Rebound in Stocks - Bloomberg</title>
        <link>https://news.google.com/rss/articles/CBMiWWh0dHBzOi8vd3d3LmJsb29tYmVyZy5jb20vbmV3cy9hcnRpY2xlcw</link>
        <pubDate>Wed, 16 Dec 2026 09:00:00 GMT</pubDate>
        <description>&lt;a href="https://news.google.com/rss/articles/CBMiWWh0dHBzOi8vd3d3LmJsb29tYmVyZy5jb20vbmV3cy9hcnRpY2xlcw" target="_blank"&gt;Tech Leads Rebound in Stocks - Bloomberg&lt;/a&gt;&amp;nbsp;&amp;nbsp;&lt;font color="#6f6f6f"&gt;Bloomberg&lt;/font&gt;</description>
        <source url="https://www.bloomberg.com">Bloomberg.com</source>
      </item>
    </channel>
  </rss>`;

  const articles = parseRssOrAtom(gnewsXml, {
    id: 'gnews-finance',
    name: 'Google News Finance',
    category: 'finance',
  });
  assert.equal(articles.length, 1);
  assert.equal(articles[0].summary.includes('<a'), false);
  assert.equal(articles[0].summary.includes('https://news.google.com'), false);
});

test('aggregator: parallel fetch, partial failure, deduplication, sorting, filtering, and newCount', async () => {
  let round = 1;
  const feeds = [
    { id: 'f-tech', name: 'Tech Feed', category: 'tech', type: 'rss', url: 'https://mock.local/tech.xml', enabled: true },
    { id: 'f-stream', name: 'Stream Feed', category: 'streaming', type: 'rss', url: 'https://mock.local/stream.xml', enabled: true },
    { id: 'f-fin', name: 'Finance Feed', category: 'finance', type: 'rss', url: 'https://mock.local/fail.xml', enabled: true },
  ];

  const mockFetch = async (url) => {
    if (url.includes('fail.xml')) {
      return { ok: false, status: 503 };
    }
    if (url.includes('tech.xml')) {
      const extra =
        round >= 2
          ? `<item><title>Round 2 Breaking Tech</title><link>https://example.com/r2</link><pubDate>Tue, 15 Dec 2026 14:00:00 GMT</pubDate></item>`
          : '';
      return {
        ok: true,
        status: 200,
        text: async () => `<?xml version="1.0"?><rss><channel>${extra}
          <item><title>Duplicate Story</title><link>https://example.com/dup-1</link><pubDate>Tue, 15 Dec 2026 10:00:00 GMT</pubDate></item>
        </channel></rss>`,
      };
    }
    if (url.includes('stream.xml')) {
      return {
        ok: true,
        status: 200,
        text: async () => `<?xml version="1.0"?><rss><channel>
          <item><title>Duplicate Story</title><link>https://example.com/dup-2</link><pubDate>Tue, 15 Dec 2026 11:00:00 GMT</pubDate></item>
          <item><title>Twitch Creator Payouts</title><link>https://example.com/twitch</link><pubDate>Tue, 15 Dec 2026 12:00:00 GMT</pubDate></item>
        </channel></rss>`,
      };
    }
    if (url.includes('custom.xml')) {
      return {
        ok: true,
        status: 200,
        text: async () => `<?xml version="1.0"?><rss><channel>
          <item><title>Fed Rate Decision</title><link>https://example.com/fed</link><pubDate>Tue, 15 Dec 2026 15:00:00 GMT</pubDate></item>
        </channel></rss>`,
      };
    }
    throw new Error('Unexpected URL');
  };

  const agg = new NewsAggregator({ feeds, fetchFn: mockFetch, refreshIntervalMs: 60000 });
  const first = await agg.refresh();
  assert.equal(first.newCount, 2);
  assert.equal(first.total, 2);

  const status = agg.getStatus();
  assert.equal(status.feeds.find((f) => f.id === 'f-fin').ok, false);
  assert.equal(status.feeds.find((f) => f.id === 'f-tech').ok, true);

  // Sorted newest first
  const all = agg.getNews();
  assert.equal(all.articles[0].title, 'Twitch Creator Payouts');
  assert.equal(agg.getNews({ category: 'tech' }).articles.length, 1);
  assert.equal(agg.getNews({ q: 'payouts' }).articles.length, 1);

  // Round 2 adds 1 new item
  round = 2;
  const second = await agg.refresh();
  assert.equal(second.newCount, 1);
  assert.equal(second.total, 3);

  // Add custom feed & toggle off
  const added = await agg.addCustomFeed({
    name: 'Custom Finance',
    url: 'https://mock.local/custom.xml',
    category: 'finance',
  });
  assert.equal(added.category, 'finance');
  assert.equal(agg.getNews({ category: 'finance' }).articles.length, 1);

  await agg.toggleFeed(added.id, false);
  assert.equal(agg.getNews({ category: 'finance' }).articles.length, 0);
});

test('server: REST endpoints, static index, and SSE live connected/update events', async () => {
  let count = 1;
  const feeds = [
    { id: 'f-tech', name: 'Mock Tech', category: 'tech', type: 'rss', url: 'https://mock.local/feed.xml', enabled: true },
  ];

  const mockFetch = async () => ({
    ok: true,
    status: 200,
    text: async () => `<?xml version="1.0"?><rss><channel>
      <item><title>Story #${count++}</title><link>https://example.com/story-${count}</link><pubDate>Tue, 15 Dec 2026 12:00:00 GMT</pubDate></item>
    </channel></rss>`,
  });

  const aggregator = new NewsAggregator({ feeds, fetchFn: mockFetch, refreshIntervalMs: 60000 });
  await aggregator.refresh();
  const server = createServer({ aggregator });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Static HTML
    const homeRes = await fetch(`${baseUrl}/`);
    assert.equal(homeRes.status, 200);
    const homeHtml = await homeRes.text();
    assert.match(homeHtml, /PulseFeed/);

    // 2. GET /api/news & /api/status
    const newsRes = await fetch(`${baseUrl}/api/news`);
    assert.equal(newsRes.status, 200);
    const newsData = await newsRes.json();
    assert.equal(newsData.articles.length, 1);

    const statusRes = await fetch(`${baseUrl}/api/status`);
    assert.equal(statusRes.status, 200);
    const statusData = await statusRes.json();
    assert.equal(statusData.totalArticles, 1);

    // 3. SSE /api/stream receives connected + update
    const eventsReceived = [];
    const sseReq = http.get(`${baseUrl}/api/stream`);
    const sseDone = new Promise((resolve, reject) => {
      let buffer = '';
      sseReq.on('response', (res) => {
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          buffer += chunk;
          if (buffer.includes('event: connected') && !eventsReceived.includes('connected')) {
            eventsReceived.push('connected');
            // Trigger POST /api/refresh after connected arrives
            fetch(`${baseUrl}/api/refresh`, { method: 'POST' }).catch(reject);
          }
          if (buffer.includes('event: update') && !eventsReceived.includes('update')) {
            eventsReceived.push('update');
            res.destroy();
            resolve();
          }
        });
      });
      sseReq.on('error', (err) => {
        if (eventsReceived.includes('update')) resolve();
        else reject(err);
      });
    });

    await sseDone;
    assert.deepEqual(eventsReceived, ['connected', 'update']);

    // 4. POST /api/sources
    const addRes = await fetch(`${baseUrl}/api/sources`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Custom Stream',
        url: 'https://mock.local/stream.xml',
        category: 'streaming',
      }),
    });
    assert.equal(addRes.status, 201);
    const addData = await addRes.json();
    assert.equal(addData.source.name, 'Custom Stream');

    // 5. iOS PWA assets (manifest, apple-touch-icon PNG, service worker)
    const manifestRes = await fetch(`${baseUrl}/manifest.webmanifest`);
    assert.equal(manifestRes.status, 200);
    assert.match(manifestRes.headers.get('content-type') || '', /application\/manifest\+json/);
    const manifestJson = await manifestRes.json();
    assert.equal(manifestJson.display, 'standalone');

    const iconRes = await fetch(`${baseUrl}/apple-touch-icon.png`);
    assert.equal(iconRes.status, 200);
    assert.match(iconRes.headers.get('content-type') || '', /image\/png/);
    const iconBytes = new Uint8Array(await iconRes.arrayBuffer());
    assert.deepEqual([...iconBytes.slice(0, 4)], [0x89, 0x50, 0x4e, 0x47]);

    const swRes = await fetch(`${baseUrl}/sw.js`);
    assert.equal(swRes.status, 200);
    assert.match(swRes.headers.get('content-type') || '', /application\/javascript/);

    // 6. GET /api/article rejects private/localhost addresses (SSRF guard)
    const ssrfRes = await fetch(`${baseUrl}/api/article?url=${encodeURIComponent('http://127.0.0.1:3000/')}`);
    assert.equal(ssrfRes.status, 400);
  } finally {
    aggregator.stop();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('build-static: generates self-contained static bundle with data/news.json and .nojekyll', async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'pulsefeed-static-'));
  const feeds = [
    { id: 'f-tech', name: 'Mock Tech', category: 'tech', type: 'rss', url: 'https://mock.local/tech.xml', enabled: true },
  ];
  const mockFetch = async () => ({
    ok: true,
    status: 200,
    text: async () => RSS_SAMPLE,
  });

  try {
    const aggregator = new NewsAggregator({ feeds, fetchFn: mockFetch, refreshIntervalMs: 900000 });
    const result = await buildStaticSite({ aggregator, outDir: tmpDir });
    assert.equal(result.totalArticles, 1);

    const indexHtml = await readFile(path.join(tmpDir, 'index.html'), 'utf8');
    assert.match(indexHtml, /PulseFeed/);

    const manifestRaw = await readFile(path.join(tmpDir, 'manifest.webmanifest'), 'utf8');
    assert.equal(JSON.parse(manifestRaw).display, 'standalone');

    const nojekyll = await readFile(path.join(tmpDir, '.nojekyll'), 'utf8');
    assert.equal(nojekyll, '');

    const newsJson = JSON.parse(await readFile(path.join(tmpDir, 'data/news.json'), 'utf8'));
    assert.equal(newsJson.staticMode, true);
    assert.equal(newsJson.articles.length, 1);
    assert.equal(newsJson.categoryCounts.tech, 1);
    assert.equal(newsJson.feeds.length, 1);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test('scraper: HN Algolia direct fetch, rss2json primary, allorigins XML fallback, and progress', async () => {
  const feeds = [
    { id: 'hn-algolia', name: 'Hacker News', category: 'tech', type: 'hn-algolia', url: 'https://hn.algolia.com/api/v1/search_by_date?tags=story', enabled: true },
    { id: 'tc', name: 'TechCrunch', category: 'tech', type: 'rss', url: 'https://techcrunch.com/feed/', enabled: true },
    { id: 'mw', name: 'MarketWatch', category: 'finance', type: 'rss', url: 'https://feeds.content.dowjones.io/public/rss/mw_topstories', enabled: true },
  ];

  const progressEvents = [];
  const mockFetch = async (url) => {
    if (url.startsWith('https://hn.algolia.com/')) {
      return { ok: true, status: 200, json: async () => HN_SAMPLE };
    }
    if (url.startsWith('https://api.rss2json.com/') && url.includes('techcrunch')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: 'ok',
          items: [
            {
              title: 'TechCrunch Live Story',
              link: 'https://techcrunch.com/2026/12/16/live/',
              pubDate: '2026-12-16 12:00:00',
              description: '&lt;a href="https://news.google.com/rss/articles/foo"&gt;Clean summary text&lt;/a&gt;',
              thumbnail: 'https://techcrunch.com/thumb.jpg',
            },
          ],
        }),
      };
    }
    if (url.startsWith('https://api.rss2json.com/') && url.includes('dowjones')) {
      return { ok: false, status: 429 };
    }
    if (url.startsWith('https://api.allorigins.win/raw') && url.includes('dowjones')) {
      return {
        ok: true,
        status: 200,
        text: async () => `<?xml version="1.0"?><rss><channel>
          <item><title>MarketWatch Fallback Story</title><link>https://marketwatch.com/story-1</link><pubDate>Wed, 16 Dec 2026 11:50:00 GMT</pubDate><description>&lt;a href="https://example.com"&gt;MarketWatch Fallback Story&lt;/a&gt;</description></item>
        </channel></rss>`,
      };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const result = await scrapeFeedsInBrowser({
    feeds,
    fetchFn: mockFetch,
    onProgress: (info) => progressEvents.push(info),
  });

  assert.equal(result.okCount, 3);
  assert.equal(result.totalCount, 3);
  assert.equal(progressEvents.length, 3);
  assert.equal(result.articles.length, 4);

  const tc = result.articles.find((a) => a.sourceId === 'tc');
  assert.equal(tc.summary, 'Clean summary text');
  assert.equal(tc.summary.includes('<a'), false);

  const mw = result.articles.find((a) => a.sourceId === 'mw');
  assert.equal(mw.title, 'MarketWatch Fallback Story');
  assert.equal(mw.summary, '');
});

test('scraper: mergeScrapedArticles deduplicates across server and browser IDs', () => {
  const existing = [
    {
      id: 'server-sha-1',
      title: 'Existing Story',
      url: 'https://example.com/story-1/',
      publishedAt: '2026-12-16T10:00:00.000Z',
    },
  ];
  const incoming = [
    {
      id: 'browser-fnv-1',
      title: 'Existing Story',
      url: 'https://example.com/story-1',
      publishedAt: '2026-12-16T10:00:00.000Z',
    },
    {
      id: 'browser-fnv-2',
      title: 'Brand New Story',
      url: 'https://example.com/story-2',
      publishedAt: '2026-12-16T12:30:00.000Z',
    },
  ];

  const { merged, newIds } = mergeScrapedArticles(existing, incoming);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].title, 'Brand New Story');
  assert.deepEqual(newIds, ['browser-fnv-2']);
});

test('parser & scraper: excludes video entries and extracts rich multi-paragraph details', () => {
  const mixedXml = `<?xml version="1.0" encoding="UTF-8"?>
  <rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
    <channel>
      <item>
        <title>Watch: CEO Keynote Highlights</title>
        <link>https://example.com/news/keynote</link>
        <pubDate>Wed, 16 Dec 2026 12:00:00 GMT</pubDate>
        <description>Video recap.</description>
      </item>
      <item>
        <title>YouTube Creator Summit</title>
        <link>https://www.youtube.com/watch?v=dQw4w9WgXcQ</link>
        <pubDate>Wed, 16 Dec 2026 11:30:00 GMT</pubDate>
        <description>Livestream replay</description>
      </item>
      <item>
        <title>Market Analysis</title>
        <link>https://example.com/videos/market-clip</link>
        <pubDate>Wed, 16 Dec 2026 11:00:00 GMT</pubDate>
        <description>Short clip</description>
      </item>
      <item>
        <title>Chipmaker Expands Fab Capacity</title>
        <link>https://example.com/tech/fab-expansion</link>
        <pubDate>Wed, 16 Dec 2026 10:30:00 GMT</pubDate>
        <description>Brief summary line.</description>
        <content:encoded><![CDATA[
          <p>First paragraph explains the new $4B expansion plan.</p>
          <video src="https://example.com/clip.mp4"></video>
          <iframe src="https://youtube.com/embed/abc"></iframe>
          <p>Second paragraph covers supply timeline and customer commitments.</p>
          <p>The post Chipmaker Expands Fab Capacity appeared first on Example Tech.</p>
        ]]></content:encoded>
      </item>
    </channel>
  </rss>`;

  const rssItems = parseRssOrAtom(mixedXml, {
    id: 'tech-feed',
    name: 'Example Tech',
    category: 'tech',
  });
  assert.equal(rssItems.length, 1);
  assert.equal(rssItems[0].title, 'Chipmaker Expands Fab Capacity');
  assert.equal(rssItems[0].summary, 'Brief summary line.');
  assert.match(rssItems[0].details, /First paragraph explains the new \$4B expansion plan\./);
  assert.match(rssItems[0].details, /Second paragraph covers supply timeline/);
  assert.equal(rssItems[0].details.includes('appeared first on'), false);
  assert.equal(rssItems[0].details.includes('<video'), false);
  assert.equal(rssItems[0].details.includes('<iframe'), false);

  const hnWithVideo = parseHnAlgolia(
    {
      hits: [
        { objectID: '1', title: 'Demo Video', url: 'https://youtu.be/abc123', created_at: '2026-12-16T10:00:00Z' },
        { objectID: '2', title: 'Ask HN: Postgres Tuning', url: null, story_text: '<p>Full question paragraph one.</p><p>Paragraph two details.</p>', created_at: '2026-12-16T10:00:00Z' },
      ],
    },
    { id: 'hn-algolia', name: 'Hacker News', category: 'tech' },
  );
  assert.equal(hnWithVideo.length, 1);
  assert.equal(hnWithVideo[0].title, 'Ask HN: Postgres Tuning');
  assert.match(hnWithVideo[0].details, /Paragraph two details\./);
});

test('parser: extractReadableArticle strips nav/video/boilerplate and keeps article paragraphs', () => {
  const html = `<!doctype html>
  <html>
    <head><meta name="description" content="Fallback meta description"></head>
    <body>
      <nav><p>Navigation link that should be stripped out completely here.</p></nav>
      <article>
        <p>The central bank announced a new liquidity framework aimed at stabilizing overnight funding markets across major regional institutions.</p>
        <video src="https://example.com/embed.mp4"><p>Video fallback ignored</p></video>
        <p>Please accept cookies to continue browsing our financial coverage and manage your preferences.</p>
        <p>Analysts noted that bond yields eased slightly following the afternoon briefing, signaling calmer expectations for the first quarter.</p>
      </article>
      <footer><p>All rights reserved 2026 Example Financial Media Group.</p></footer>
    </body>
  </html>`;

  const extracted = extractReadableArticle(html);
  assert.equal(extracted.paragraphs.length, 2);
  assert.match(extracted.paragraphs[0], /central bank announced a new liquidity framework/);
  assert.match(extracted.paragraphs[1], /bond yields eased slightly/);
});
