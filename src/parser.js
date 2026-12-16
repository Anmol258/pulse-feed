import { createHash } from 'node:crypto';

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/**
 * Decode common named, decimal, and hex HTML/XML entities.
 */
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

/**
 * Remove CDATA wrappers from XML text.
 */
export function stripCdata(str) {
  if (!str || typeof str !== 'string') return '';
  return str.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').trim();
}

/**
 * Strip HTML tags (including entity-encoded tags), decode entities, collapse whitespace, and trim to maxLen.
 */
export function stripHtml(str, maxLen = 220) {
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

/**
 * Allow only http:// and https:// URLs.
 */
export function sanitizeUrl(url) {
  if (!url || typeof url !== 'string') return null;
  const cleaned = decodeEntities(stripCdata(url)).trim();
  if (/^https?:\/\/\S+$/i.test(cleaned)) {
    return cleaned;
  }
  return null;
}

/**
 * Generate a stable 16-char hex ID from URL or fallback key.
 */
export function createArticleId(url, fallbackKey) {
  const input = url || fallbackKey || '';
  return createHash('sha256').update(input).digest('hex').slice(0, 16);
}

function parseDateIso(raw) {
  if (!raw) return new Date().toISOString();
  const parsed = new Date(stripCdata(raw).trim());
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
  // 1. <media:content url="..."> or <media:thumbnail url="...">
  const mediaMatches = block.matchAll(/<media:(?:content|thumbnail)\b([^>]*)>/gi);
  for (const m of mediaMatches) {
    const attrs = m[1] || '';
    const type = extractAttr(attrs, 'type').toLowerCase();
    const url = sanitizeUrl(extractAttr(attrs, 'url'));
    if (url && (!type || type.startsWith('image/'))) {
      return url;
    }
  }

  // 2. <enclosure url="..." type="image/...">
  const enclosureMatches = block.matchAll(/<enclosure\b([^>]*)>/gi);
  for (const m of enclosureMatches) {
    const attrs = m[1] || '';
    const type = extractAttr(attrs, 'type').toLowerCase();
    const url = sanitizeUrl(extractAttr(attrs, 'url'));
    if (url && type.startsWith('image/')) {
      return url;
    }
  }

  // 3. <img src="..."> inside description/content
  if (rawDescription) {
    const decodedDesc = decodeEntities(stripCdata(rawDescription));
    const imgMatch = decodedDesc.match(/<img\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    if (imgMatch) {
      return sanitizeUrl(imgMatch[1] ?? imgMatch[2]);
    }
  }

  return null;
}

/**
 * Parse RSS 2.0 (<item>) or Atom (<entry>) XML into normalized articles.
 */
export function parseRssOrAtom(xml, source) {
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

    const rawTitle = extractTagContent(block, ['title']);
    const title = stripHtml(rawTitle, 0);
    if (!title) continue;

    const rawLink = isAtom ? extractAtomLink(block) : extractTagContent(block, ['link', 'guid']);
    const url = sanitizeUrl(rawLink) || sanitizeUrl(extractAtomLink(block));
    if (!url) continue;

    const rawDate = extractTagContent(block, ['pubDate', 'published', 'updated', 'dc:date']);
    const publishedAt = parseDateIso(rawDate);

    const rawSummary = extractTagContent(block, [
      'description',
      'summary',
      'content:encoded',
      'content',
    ]);
    let summary = stripHtml(rawSummary, 220);
    if (summary && summary.toLowerCase() === title.toLowerCase()) {
      summary = '';
    }

    const image = extractImage(block, rawSummary);

    const rawSourceTag = extractTagContent(block, ['source']);
    const parsedSourceName = stripHtml(rawSourceTag, 60);
    const sourceName = parsedSourceName || source.name;

    articles.push({
      id: createArticleId(url, `${source.id}:${title}`),
      title,
      url,
      summary,
      image,
      category: source.category,
      sourceId: source.id,
      sourceName,
      publishedAt,
      fetchedAt,
    });
  }

  return articles;
}

/**
 * Parse Hacker News Algolia search_by_date JSON into normalized articles.
 */
export function parseHnAlgolia(json, source) {
  if (!json || !Array.isArray(json.hits)) return [];
  const fetchedAt = new Date().toISOString();
  const articles = [];

  for (const hit of json.hits) {
    if (!hit || !hit.title) continue;
    const title = stripHtml(String(hit.title), 0);
    if (!title) continue;

    const fallbackUrl = hit.objectID
      ? `https://news.ycombinator.com/item?id=${encodeURIComponent(String(hit.objectID))}`
      : null;
    const url = sanitizeUrl(hit.url) || sanitizeUrl(fallbackUrl);
    if (!url) continue;

    const publishedAt = hit.created_at
      ? parseDateIso(hit.created_at)
      : hit.created_at_i
        ? new Date(hit.created_at_i * 1000).toISOString()
        : fetchedAt;

    const points = Number.isFinite(hit.points) ? `${hit.points} pts` : null;
    const comments = Number.isFinite(hit.num_comments) ? `${hit.num_comments} comments` : null;
    const meta = [points, comments].filter(Boolean).join(' · ');
    const rawStoryText = hit.story_text ? stripHtml(String(hit.story_text), 180) : '';
    const summary = rawStoryText || (meta ? `Hacker News discussion (${meta})` : 'Trending on Hacker News');

    articles.push({
      id: createArticleId(url, `${source.id}:${hit.objectID || title}`),
      title,
      url,
      summary,
      image: null,
      category: source.category,
      sourceId: source.id,
      sourceName: source.name,
      publishedAt,
      fetchedAt,
    });
  }

  return articles;
}
