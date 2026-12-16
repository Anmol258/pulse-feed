/**
 * Client-side live feed scraper (zero-dependency ESM, works in iPhone Safari & Node).
 * Used when PulseFeed runs in Static Cloud mode (GitHub Pages) so the Update button
 * can force-scrape fresh stories directly without a running backend.
 */

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

export function decodeEntities(str) {
  if (!str || typeof str !== 'string') return '';
  return str.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos|nbsp);/g, (match, code) => {
    if (code[0] === '#') {
      const isHex = code[1] === 'x' || code[1] === 'X';
      const num = parseInt(code.slice(isHex ? 2 : 1), isHex ? 16 : 10);
      if (Number.isFinite(num) && num >= 0 && num <= 0x10ffff) {
        return String.fromCodePoint(num);
      }
      return match;
    }
    return NAMED_ENTITIES[code] ?? match;
  });
}

export function stripCdata(str) {
  if (!str || typeof str !== 'string') return '';
  return str.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim();
}

export function stripHtmlClean(str, maxLen = 220) {
  if (!str || typeof str !== 'string') return '';
  const unwrapped = stripCdata(str);
  const stripTags = (text) =>
    text
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ');

  const firstPass = stripTags(decodeEntities(unwrapped));
  const cleaned = stripTags(decodeEntities(firstPass)).replace(/\s+/g, ' ').trim();
  if (!maxLen || cleaned.length <= maxLen) return cleaned;
  const sliced = cleaned.slice(0, maxLen).replace(/\s+\S*$/, '');
  return `${sliced || cleaned.slice(0, maxLen)}…`;
}

export function sanitizeHttpUrl(url) {
  if (!url || typeof url !== 'string') return null;
  const cleaned = decodeEntities(stripCdata(url)).trim();
  if (/^https?:\/\/\S+$/i.test(cleaned)) {
    return cleaned;
  }
  return null;
}

export function normalizeUrlKey(url) {
  if (!url || typeof url !== 'string') return '';
  return url.trim().replace(/\/+$/, '').toLowerCase();
}

export function normalizeTitleKey(title) {
  if (!title || typeof title !== 'string') return '';
  return title.toLowerCase().replace(/\s+/g, ' ').trim();
}

function stableId(url, fallbackKey) {
  const input = normalizeUrlKey(url) || String(fallbackKey || '');
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

function parseDateIso(raw) {
  if (!raw) return new Date().toISOString();
  const parsed = new Date(stripCdata(String(raw)).trim());
  if (Number.isNaN(parsed.getTime())) {
    return new Date().toISOString();
  }
  return parsed.toISOString();
}

function extractTagContent(block, tagNames) {
  for (const tag of tagNames) {
    const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'i');
    const match = block.match(regex);
    if (match && match[1] != null) {
      return match[1];
    }
  }
  return '';
}

function extractAttr(tagString, attrName) {
  const regex = new RegExp(`${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const match = tagString.match(regex);
  return match ? (match[1] ?? match[2] ?? '') : '';
}

function extractAtomLink(block) {
  const links = [...block.matchAll(/<link\b([^>]*?)\/?>(?:([^<]*)<\/link>)?/gi)];
  let fallback = '';
  for (const match of links) {
    const attrs = match[1] || '';
    const href = extractAttr(attrs, 'href');
    const rel = extractAttr(attrs, 'rel').toLowerCase();
    if (href) {
      if (!rel || rel === 'alternate') return href;
      if (!fallback) fallback = href;
    } else if (match[2]) {
      return match[2];
    }
  }
  return fallback;
}

function extractImage(block, rawDescription) {
  for (const m of block.matchAll(/<media:(?:content|thumbnail)\b([^>]*)>/gi)) {
    const attrs = m[1] || '';
    const type = extractAttr(attrs, 'type').toLowerCase();
    const url = sanitizeHttpUrl(extractAttr(attrs, 'url'));
    if (url && (!type || type.startsWith('image/'))) return url;
  }

  for (const m of block.matchAll(/<enclosure\b([^>]*)>/gi)) {
    const attrs = m[1] || '';
    const type = extractAttr(attrs, 'type').toLowerCase();
    const url = sanitizeHttpUrl(extractAttr(attrs, 'url'));
    if (url && type.startsWith('image/')) return url;
  }

  if (rawDescription) {
    const decodedDesc = decodeEntities(stripCdata(rawDescription));
    const imgMatch = decodedDesc.match(/<img\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    if (imgMatch) {
      return sanitizeHttpUrl(imgMatch[1] ?? imgMatch[2]);
    }
  }

  return null;
}

export function parseXmlFeed(xml, feed) {
  if (!xml || typeof xml !== 'string') return [];

  const fetchedAt = new Date().toISOString();
  const isAtom = /<entry[\s>]/i.test(xml) && !/<item[\s>]/i.test(xml);
  const blockRegex = isAtom
    ? /<entry\b[^>]*>([\s\S]*?)<\/entry>/gi
    : /<item\b[^>]*>([\s\S]*?)<\/item>/gi;

  const articles = [];

  for (const match of xml.matchAll(blockRegex)) {
    const block = match[1];
    if (!block) continue;

    const title = stripHtmlClean(extractTagContent(block, ['title']), 0);
    if (!title) continue;

    const rawLink = isAtom ? extractAtomLink(block) : extractTagContent(block, ['link', 'guid']);
    const url = sanitizeHttpUrl(rawLink) || sanitizeHttpUrl(extractAtomLink(block));
    if (!url) continue;

    const publishedAt = parseDateIso(
      extractTagContent(block, ['pubDate', 'published', 'updated', 'dc:date']),
    );

    const rawSummary = extractTagContent(block, [
      'description',
      'summary',
      'content:encoded',
      'content',
    ]);
    let summary = stripHtmlClean(rawSummary, 220);
    if (summary && normalizeTitleKey(summary) === normalizeTitleKey(title)) {
      summary = '';
    }

    const image = extractImage(block, rawSummary);
    const parsedSourceName = stripHtmlClean(extractTagContent(block, ['source']), 60);

    articles.push({
      id: stableId(url, `${feed.id}:${title}`),
      title,
      url,
      summary,
      image,
      category: feed.category,
      sourceId: feed.id,
      sourceName: parsedSourceName || feed.name,
      publishedAt,
      fetchedAt,
    });
  }

  return articles;
}

export function parseRss2Json(data, feed) {
  if (!data || data.status !== 'ok' || !Array.isArray(data.items)) {
    return null;
  }

  const fetchedAt = new Date().toISOString();
  const articles = [];

  for (const item of data.items) {
    if (!item || !item.title) continue;
    const title = stripHtmlClean(String(item.title), 0);
    if (!title) continue;

    const url = sanitizeHttpUrl(item.link || item.guid);
    if (!url) continue;

    const rawSummary = item.description || item.content || '';
    let summary = stripHtmlClean(String(rawSummary), 220);
    if (summary && normalizeTitleKey(summary) === normalizeTitleKey(title)) {
      summary = '';
    }

    let image = sanitizeHttpUrl(item.thumbnail || item.enclosure?.link);
    if (!image && rawSummary) {
      const imgMatch = String(rawSummary).match(/<img\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      if (imgMatch) {
        image = sanitizeHttpUrl(imgMatch[1] ?? imgMatch[2]);
      }
    }

    articles.push({
      id: stableId(url, `${feed.id}:${title}`),
      title,
      url,
      summary,
      image,
      category: feed.category,
      sourceId: feed.id,
      sourceName: feed.name,
      publishedAt: parseDateIso(item.pubDate),
      fetchedAt,
    });
  }

  return articles;
}

export function parseHnJson(data, feed) {
  if (!data || !Array.isArray(data.hits)) return [];
  const fetchedAt = new Date().toISOString();
  const articles = [];

  for (const hit of data.hits) {
    if (!hit || !hit.title) continue;
    const title = stripHtmlClean(String(hit.title), 0);
    if (!title) continue;

    const fallbackUrl = hit.objectID
      ? `https://news.ycombinator.com/item?id=${encodeURIComponent(String(hit.objectID))}`
      : null;
    const url = sanitizeHttpUrl(hit.url) || sanitizeHttpUrl(fallbackUrl);
    if (!url) continue;

    const publishedAt = hit.created_at
      ? parseDateIso(hit.created_at)
      : hit.created_at_i
        ? new Date(hit.created_at_i * 1000).toISOString()
        : fetchedAt;

    const points = Number.isFinite(hit.points) ? `${hit.points} pts` : null;
    const comments = Number.isFinite(hit.num_comments) ? `${hit.num_comments} comments` : null;
    const meta = [points, comments].filter(Boolean).join(' · ');
    const rawStoryText = hit.story_text ? stripHtmlClean(String(hit.story_text), 180) : '';
    const summary =
      rawStoryText || (meta ? `Hacker News discussion (${meta})` : 'Trending on Hacker News');

    articles.push({
      id: stableId(url, `${feed.id}:${hit.objectID || title}`),
      title,
      url,
      summary,
      image: null,
      category: feed.category,
      sourceId: feed.id,
      sourceName: feed.name,
      publishedAt,
      fetchedAt,
    });
  }

  return articles;
}

async function fetchWithTimeout(fetchFn, url, timeoutMs) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetchFn(url, controller ? { signal: controller.signal } : undefined);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function scrapeSingleFeed(feed, fetchFn, timeoutMs) {
  if (feed.type === 'hn-algolia') {
    const res = await fetchWithTimeout(fetchFn, feed.url, timeoutMs);
    if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : 'error'}`);
    const json = await res.json();
    return parseHnJson(json, feed);
  }

  // Primary CORS RSS-to-JSON bridge
  try {
    const rss2JsonUrl = `https://api.rss2json.com/v1/api.json?rss_url=${encodeURIComponent(feed.url)}`;
    const res = await fetchWithTimeout(fetchFn, rss2JsonUrl, timeoutMs);
    if (res && res.ok) {
      const json = await res.json();
      const parsed = parseRss2Json(json, feed);
      if (parsed) return parsed;
    }
  } catch {
    // Fall through to raw XML CORS proxy
  }

  // Fallback raw XML CORS proxy
  const allOriginsUrl = `https://api.allorigins.win/raw?url=${encodeURIComponent(feed.url)}`;
  const rawRes = await fetchWithTimeout(fetchFn, allOriginsUrl, timeoutMs);
  if (!rawRes || !rawRes.ok) {
    throw new Error(`HTTP ${rawRes ? rawRes.status : 'error'}`);
  }
  const xml = await rawRes.text();
  return parseXmlFeed(xml, feed);
}

/**
 * Scrape enabled feeds in parallel directly from the browser.
 */
export async function scrapeFeedsInBrowser({
  feeds,
  fetchFn = globalThis.fetch,
  onProgress,
  timeoutMs = 9000,
} = {}) {
  const list = Array.isArray(feeds) ? feeds.filter((f) => f && f.enabled !== false) : [];
  const totalCount = list.length;
  let completed = 0;
  let okCount = 0;

  const articles = [];
  const feedStatusMap = {};

  await Promise.allSettled(
    list.map(async (feed) => {
      const fetchedAt = new Date().toISOString();
      try {
        const items = await scrapeSingleFeed(feed, fetchFn, timeoutMs);
        articles.push(...items);
        okCount += 1;
        feedStatusMap[feed.id] = {
          ok: true,
          count: items.length,
          lastFetchedAt: fetchedAt,
          error: null,
        };
      } catch (err) {
        feedStatusMap[feed.id] = {
          ok: false,
          count: 0,
          lastFetchedAt: fetchedAt,
          error: err?.message || 'Scrape failed',
        };
      } finally {
        completed += 1;
        if (typeof onProgress === 'function') {
          onProgress({ completed, total: totalCount, feedName: feed.name });
        }
      }
    }),
  );

  return {
    articles,
    feedStatusMap,
    okCount,
    totalCount,
    scrapedAt: new Date().toISOString(),
  };
}

/**
 * Merge incoming scraped articles with existing articles, deduplicating by id,
 * normalized URL, and normalized title, and sorting newest-first.
 */
export function mergeScrapedArticles(existingArticles = [], incomingArticles = [], maxArticles = 300) {
  const existingIds = new Set();
  const existingUrls = new Set();
  const existingTitles = new Set();

  for (const a of existingArticles) {
    if (!a) continue;
    if (a.id) existingIds.add(a.id);
    const uk = normalizeUrlKey(a.url);
    if (uk) existingUrls.add(uk);
    const tk = normalizeTitleKey(a.title);
    if (tk) existingTitles.add(tk);
  }

  const byId = new Map();
  const seenUrls = new Set();
  const seenTitles = new Set();

  const addUnique = (article) => {
    if (!article || !article.id || !article.title) return;
    const uk = normalizeUrlKey(article.url);
    const tk = normalizeTitleKey(article.title);
    if (byId.has(article.id) || (uk && seenUrls.has(uk)) || (tk && seenTitles.has(tk))) {
      return;
    }
    byId.set(article.id, article);
    if (uk) seenUrls.add(uk);
    if (tk) seenTitles.add(tk);
  };

  for (const article of incomingArticles) addUnique(article);
  for (const article of existingArticles) addUnique(article);

  const merged = Array.from(byId.values())
    .sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime())
    .slice(0, maxArticles);

  const newIds = [];
  for (const article of merged) {
    const uk = normalizeUrlKey(article.url);
    const tk = normalizeTitleKey(article.title);
    const isExisting =
      existingIds.has(article.id) ||
      (uk && existingUrls.has(uk)) ||
      (tk && existingTitles.has(tk));
    if (!isExisting) {
      newIds.push(article.id);
    }
  }

  return { merged, newIds };
}
