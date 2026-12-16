import { createHash } from 'node:crypto';
import {
  decodeEntities,
  extractReadableArticle,
  extractRichDetails,
  isVideoArticle,
  parseHnJson,
  parseXmlFeed,
  sanitizeHttpUrl,
  stripCdata,
  stripHtmlClean,
} from '../public/scraper.js';

export {
  decodeEntities,
  extractReadableArticle,
  extractRichDetails,
  isVideoArticle,
  sanitizeHttpUrl as sanitizeUrl,
  stripCdata,
  stripHtmlClean as stripHtml,
};

/**
 * Generate a stable 16-char hex ID from URL or fallback key.
 */
export function createArticleId(url, fallbackKey) {
  const input = url || fallbackKey || '';
  return createHash('sha256').update(input).digest('hex').slice(0, 16);
}

/**
 * Parse RSS 2.0 (<item>) or Atom (<entry>) XML into normalized articles, excluding videos.
 */
export function parseRssOrAtom(xml, source) {
  return parseXmlFeed(xml, source, createArticleId);
}

/**
 * Parse Hacker News Algolia search_by_date JSON into normalized articles, excluding videos.
 */
export function parseHnAlgolia(json, source) {
  return parseHnJson(json, source, createArticleId);
}
