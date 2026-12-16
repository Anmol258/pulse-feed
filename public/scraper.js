/**
 * Client-side live feed scraper & shared pure-JS parsing utilities
 * (zero-dependency ESM, works in iPhone Safari & Node).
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

function stripUnsafeAndMediaBlocks(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<video[\s\S]*?<\/video>/gi, ' ')
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, ' ')
    .replace(/<object[\s\S]*?<\/object>/gi, ' ')
    .replace(/<embed[\s\S]*?(?:<\/embed>|\/>|>)/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ');
}

export function stripHtmlClean(str, maxLen = 220) {
  if (!str || typeof str !== 'string') return '';
  const unwrapped = stripCdata(str);
  const stripTags = (text) => stripUnsafeAndMediaBlocks(text).replace(/<[^>]+>/g, ' ');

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

const VIDEO_URL_RE =
  /(?:youtube\.com\/(?:watch|shorts|live|embed)|youtu\.be\/|vimeo\.com\/\d+|tiktok\.com\/|clips\.twitch\.tv\/|twitch\.tv\/videos\/|dailymotion\.com\/video\/|\/videos?(?:\/|\?|$)|\/watch(?:\/|\?|$))/i;
const VIDEO_TITLE_RE =
  /^(?:\[?\s*(?:video|watch)\s*\]?\s*[:|\-–—]|watch\s+live\b)|\[video\]|\(video\)/i;
const VIDEO_ENCLOSURE_RE = /<enclosure\b[^>]*\btype\s*=\s*(?:"video\/[^"]*"|'video\/[^']*')/i;

/**
 * Detect whether an item is primarily a video clip so video-only entries can be excluded.
 */
export function isVideoArticle({ title = '', url = '', rawBlock = '' } = {}) {
  if (url && VIDEO_URL_RE.test(String(url))) {
    return true;
  }
  if (title && VIDEO_TITLE_RE.test(String(title).trim())) {
    return true;
  }
  if (rawBlock && VIDEO_ENCLOSURE_RE.test(String(rawBlock))) {
    const plain = stripHtmlClean(String(rawBlock), 0);
    if (plain.length < 80) {
      return true;
    }
  }
  return false;
}

const BOILERPLATE_PARA_RE =
  /^(?:the post .+ appeared first on\b|continue reading\b|read more\b|watch now\b)/i;

/**
 * Extract clean multi-paragraph plain text from rich RSS/Atom HTML content.
 */
export function extractRichDetails(rawHtml, title = '', maxLen = 2500) {
  if (!rawHtml || typeof rawHtml !== 'string') return '';
  const unwrapped = stripCdata(rawHtml);
  const pass1 = stripUnsafeAndMediaBlocks(decodeEntities(unwrapped))
    .replace(/<(?:\/p|br\s*\/?|\/div|\/li|\/h[1-6]|\/blockquote)>/gi, '\n\n')
    .replace(/<[^>]+>/g, ' ');
  const pass2 = stripUnsafeAndMediaBlocks(decodeEntities(pass1))
    .replace(/<(?:\/p|br\s*\/?|\/div|\/li|\/h[1-6]|\/blockquote)>/gi, '\n\n')
    .replace(/<[^>]+>/g, ' ');

  const normTitle = normalizeTitleKey(title);
  const seen = new Set();
  const paragraphs = [];
  let totalLen = 0;

  for (const rawPara of pass2.split(/\n{2,}/)) {
    const clean = rawPara.replace(/[ \t\r]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!clean) continue;
    const norm = normalizeTitleKey(clean);
    if (norm === normTitle || BOILERPLATE_PARA_RE.test(clean) || seen.has(norm)) {
      continue;
    }
    seen.add(norm);

    if (totalLen + clean.length > maxLen) {
      if (paragraphs.length === 0) {
        const sliced = clean.slice(0, maxLen).replace(/\s+\S*$/, '');
        paragraphs.push(`${sliced || clean.slice(0, maxLen)}…`);
      }
      break;
    }
    paragraphs.push(clean);
    totalLen += clean.length + 2;
  }

  return paragraphs.join('\n\n');
}

const COOKIE_NOISE_RE =
  /(?:accept\s+cookies|cookie\s+(?:policy|settings|preferences)|sign\s+up\s+for\s+(?:our\s+)?newsletter|subscribe\s+(?:now|to\s+continue)|all\s+rights\s+reserved|javascript\s+is\s+(?:disabled|required)|we\s+use\s+cookies)/i;

/**
 * Extract readable article paragraphs from a full HTML webpage.
 */
export function extractReadableArticle(html, maxLen = 2500) {
  if (!html || typeof html !== 'string') {
    return { paragraphs: [], text: '' };
  }

  const metaDescMatch =
    html.match(/<meta\b[^>]*\bname\s*=\s*(?:"description"|'description')[^>]*\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i) ||
    html.match(/<meta\b[^>]*\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*\bname\s*=\s*(?:"description"|'description')/i) ||
    html.match(/<meta\b[^>]*\bproperty\s*=\s*(?:"og:description"|'og:description')[^>]*\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
  const metaLead = metaDescMatch ? stripHtmlClean(metaDescMatch[1] ?? metaDescMatch[2] ?? '', 500) : '';

  const strippedChrome = stripUnsafeAndMediaBlocks(html)
    .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<header[\s\S]*?<\/header>/gi, ' ')
    .replace(/<footer[\s\S]*?<\/footer>/gi, ' ')
    .replace(/<aside[\s\S]*?<\/aside>/gi, ' ')
    .replace(/<form[\s\S]*?<\/form>/gi, ' ');

  const articleMatch = strippedChrome.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);
  const mainMatch = strippedChrome.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i);
  const bodyMatch = strippedChrome.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  const scope = articleMatch?.[1] || mainMatch?.[1] || bodyMatch?.[1] || strippedChrome;

  const paragraphs = [];
  const seen = new Set();
  let totalLen = 0;

  for (const m of scope.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)) {
    const clean = stripHtmlClean(m[1], 0);
    if (clean.length < 40 || COOKIE_NOISE_RE.test(clean) || BOILERPLATE_PARA_RE.test(clean)) {
      continue;
    }
    const norm = normalizeTitleKey(clean);
    if (seen.has(norm)) continue;
    seen.add(norm);

    if (totalLen + clean.length > maxLen || paragraphs.length >= 8) {
      break;
    }
    paragraphs.push(clean);
    totalLen += clean.length + 2;
  }

  if (paragraphs.length === 0 && metaLead && metaLead.length >= 25 && !COOKIE_NOISE_RE.test(metaLead)) {
    paragraphs.push(metaLead);
  }

  return {
    paragraphs,
    text: paragraphs.join('\n\n'),
  };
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

export function parseDateIso(raw) {
  if (!raw) return new Date().toISOString();
  const parsed = new Date(stripCdata(String(raw)).trim());
  if (Number.isNaN(parsed.getTime())) {
    return new Date().toISOString();
  }
  return parsed.toISOString();
}

export function extractTagContent(block, tagNames) {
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

export function extractAttr(tagString, attrName) {
  const regex = new RegExp(`${attrName}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i');
  const match = tagString.match(regex);
  return match ? (match[1] ?? match[2] ?? '') : '';
}

export function extractAtomLink(block) {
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

export function extractImage(block, rawDescription) {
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

export function parseXmlFeed(xml, feed, idFn = stableId) {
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

    if (isVideoArticle({ title, url, rawBlock: block })) continue;

    const publishedAt = parseDateIso(
      extractTagContent(block, ['pubDate', 'published', 'updated', 'dc:date']),
    );

    const rawDesc = extractTagContent(block, ['description', 'summary']);
    const rawRich = extractTagContent(block, ['content:encoded', 'content', 'description', 'summary']);
    let summary = stripHtmlClean(rawDesc || rawRich, 200);
    if (summary && normalizeTitleKey(summary) === normalizeTitleKey(title)) {
      summary = '';
    }
    const details = extractRichDetails(rawRich || rawDesc, title);

    const image = extractImage(block, rawRich || rawDesc);
    const parsedSourceName = stripHtmlClean(extractTagContent(block, ['source']), 60);

    articles.push({
      id: idFn(url, `${feed.id}:${title}`),
      title,
      url,
      summary,
      details,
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

    const encType = String(item.enclosure?.type || '').toLowerCase();
    if (
      isVideoArticle({ title, url }) ||
      (encType.startsWith('video/') && stripHtmlClean(String(item.description || item.content || ''), 0).length < 80)
    ) {
      continue;
    }

    const rawDesc = String(item.description || '');
    const rawContent = String(item.content || '');
    const rawBest = rawContent.length >= rawDesc.length ? rawContent : rawDesc;

    let summary = stripHtmlClean(rawDesc || rawContent, 200);
    if (summary && normalizeTitleKey(summary) === normalizeTitleKey(title)) {
      summary = '';
    }
    const details = extractRichDetails(rawBest, title);

    let image = sanitizeHttpUrl(item.thumbnail || item.enclosure?.link);
    if (!image && (rawDesc || rawContent)) {
      const imgMatch = (rawDesc || rawContent).match(/<img\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      if (imgMatch) {
        image = sanitizeHttpUrl(imgMatch[1] ?? imgMatch[2]);
      }
    }

    articles.push({
      id: stableId(url, `${feed.id}:${title}`),
      title,
      url,
      summary,
      details,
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

export function parseHnJson(data, feed, idFn = stableId) {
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

    if (isVideoArticle({ title, url })) continue;

    const publishedAt = hit.created_at
      ? parseDateIso(hit.created_at)
      : hit.created_at_i
        ? new Date(hit.created_at_i * 1000).toISOString()
        : fetchedAt;

    const points = Number.isFinite(hit.points) ? `${hit.points} pts` : null;
    const comments = Number.isFinite(hit.num_comments) ? `${hit.num_comments} comments` : null;
    const meta = [points, comments].filter(Boolean).join(' · ');
    const details = hit.story_text ? extractRichDetails(String(hit.story_text), title) : '';
    const rawStoryText = hit.story_text ? stripHtmlClean(String(hit.story_text), 180) : '';
    const summary =
      rawStoryText || (meta ? `Hacker News discussion (${meta})` : 'Trending on Hacker News');

    articles.push({
      id: idFn(url, `${feed.id}:${hit.objectID || title}`),
      title,
      url,
      summary,
      details,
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
 * Fetch and extract full readable paragraphs for a single article URL on demand.
 */
export async function fetchArticleDetails(
  url,
  { mode = 'static', fetchFn = globalThis.fetch, timeoutMs = 9000 } = {},
) {
  const cleanUrl = sanitizeHttpUrl(url);
  if (!cleanUrl) return { paragraphs: [], text: '' };

  try {
    if (mode === 'server') {
      const res = await fetchWithTimeout(
        fetchFn,
        `./api/article?url=${encodeURIComponent(cleanUrl)}`,
        timeoutMs,
      );
      if (!res || !res.ok) return { paragraphs: [], text: '' };
      const data = await res.json();
      const paragraphs = Array.isArray(data?.paragraphs) ? data.paragraphs : [];
      return { paragraphs, text: paragraphs.join('\n\n') };
    }

    const proxyUrl = `https://api.allorigins.win/raw?url=${encodeURIComponent(cleanUrl)}`;
    const res = await fetchWithTimeout(fetchFn, proxyUrl, timeoutMs);
    if (!res || !res.ok) return { paragraphs: [], text: '' };
    const html = await res.text();
    return extractReadableArticle(html);
  } catch {
    return { paragraphs: [], text: '' };
  }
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
    if (isVideoArticle({ title: article.title, url: article.url })) return;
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
