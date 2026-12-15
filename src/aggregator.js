import { EventEmitter } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CATEGORIES, DEFAULT_FEEDS } from './feeds.js';
import { parseHnAlgolia, parseRssOrAtom, sanitizeUrl } from './parser.js';

const USER_AGENT = 'PulseFeed/1.0 (+local-rss-reader)';

export class NewsAggregator extends EventEmitter {
  constructor({
    feeds = DEFAULT_FEEDS,
    refreshIntervalMs = 180000,
    cachePath = null,
    fetchFn = globalThis.fetch,
    maxArticles = 300,
  } = {}) {
    super();
    this.feeds = feeds.map((f) => ({ ...f }));
    this.refreshIntervalMs = refreshIntervalMs;
    this.cachePath = cachePath;
    this.fetchFn = fetchFn;
    this.maxArticles = maxArticles;

    this.articles = [];
    this.feedStatus = {};
    this.lastUpdatedAt = null;
    this.nextUpdateAt = null;
    this._timer = null;
    this._refreshPromise = null;
    this._loadedCache = false;

    for (const feed of this.feeds) {
      this.feedStatus[feed.id] = {
        id: feed.id,
        name: feed.name,
        category: feed.category,
        enabled: feed.enabled !== false,
        ok: null,
        count: 0,
        lastFetchedAt: null,
        error: null,
      };
    }
  }

  async init() {
    await this._loadCache();
  }

  async _loadCache() {
    if (this._loadedCache || !this.cachePath) return;
    this._loadedCache = true;
    try {
      const raw = await readFile(this.cachePath, 'utf8');
      const data = JSON.parse(raw);
      if (Array.isArray(data.articles)) {
        this.articles = data.articles.slice(0, this.maxArticles);
      }
      if (data.lastUpdatedAt) {
        this.lastUpdatedAt = data.lastUpdatedAt;
      }
    } catch {
      // Ignore missing or corrupt cache
    }
  }

  async _saveCache() {
    if (!this.cachePath) return;
    try {
      await mkdir(path.dirname(this.cachePath), { recursive: true });
      await writeFile(
        this.cachePath,
        JSON.stringify({
          lastUpdatedAt: this.lastUpdatedAt,
          articles: this.articles,
        }),
        'utf8',
      );
    } catch {
      // Cache persistence is best-effort
    }
  }

  async _fetchFeed(feed) {
    const fetchedAt = new Date().toISOString();
    try {
      const response = await this.fetchFn(feed.url, {
        headers: {
          'User-Agent': USER_AGENT,
          Accept: 'application/rss+xml, application/atom+xml, application/xml, application/json, text/xml, */*',
        },
        signal: AbortSignal.timeout(8000),
      });

      if (!response || !response.ok) {
        throw new Error(`HTTP ${response ? response.status : 'unknown'}`);
      }

      let parsed = [];
      if (feed.type === 'hn-algolia') {
        const json = await response.json();
        parsed = parseHnAlgolia(json, feed);
      } else {
        const xml = await response.text();
        parsed = parseRssOrAtom(xml, feed);
      }

      this.feedStatus[feed.id] = {
        id: feed.id,
        name: feed.name,
        category: feed.category,
        enabled: feed.enabled !== false,
        ok: true,
        count: parsed.length,
        lastFetchedAt: fetchedAt,
        error: null,
      };
      return parsed;
    } catch (err) {
      this.feedStatus[feed.id] = {
        id: feed.id,
        name: feed.name,
        category: feed.category,
        enabled: feed.enabled !== false,
        ok: false,
        count: 0,
        lastFetchedAt: fetchedAt,
        error: err?.message || 'Fetch failed',
      };
      return [];
    }
  }

  async refresh() {
    if (this._refreshPromise) {
      return this._refreshPromise;
    }

    this._refreshPromise = this._doRefresh().finally(() => {
      this._refreshPromise = null;
    });
    return this._refreshPromise;
  }

  async _doRefresh() {
    await this._loadCache();

    const enabledFeeds = this.feeds.filter((f) => f.enabled !== false);
    const existingIds = new Set(this.articles.map((a) => a.id));

    const results = await Promise.allSettled(enabledFeeds.map((feed) => this._fetchFeed(feed)));
    const incoming = [];
    for (const res of results) {
      if (res.status === 'fulfilled' && Array.isArray(res.value)) {
        incoming.push(...res.value);
      }
    }

    // Merge incoming (newer) and existing articles, deduplicating by id and normalized title
    const byId = new Map();
    const seenTitles = new Set();

    const addUnique = (article) => {
      if (!article || !article.id || !article.title) return;
      const normTitle = article.title.toLowerCase().replace(/\s+/g, ' ').trim();
      if (byId.has(article.id) || seenTitles.has(normTitle)) return;
      byId.set(article.id, article);
      seenTitles.add(normTitle);
    };

    for (const article of incoming) addUnique(article);
    for (const article of this.articles) addUnique(article);

    const merged = Array.from(byId.values())
      .sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime())
      .slice(0, this.maxArticles);

    const newIds = [];
    for (const article of merged) {
      if (!existingIds.has(article.id)) {
        newIds.push(article.id);
      }
    }

    this.articles = merged;
    const now = Date.now();
    this.lastUpdatedAt = new Date(now).toISOString();
    this.nextUpdateAt = new Date(now + this.refreshIntervalMs).toISOString();

    await this._saveCache();

    const payload = {
      newCount: newIds.length,
      newIds,
      total: this.articles.length,
      lastUpdatedAt: this.lastUpdatedAt,
      nextUpdateAt: this.nextUpdateAt,
    };

    this.emit('update', payload);
    return payload;
  }

  start() {
    if (this._timer) return;
    if (!this.nextUpdateAt) {
      this.nextUpdateAt = new Date(Date.now() + this.refreshIntervalMs).toISOString();
    }
    this._timer = setInterval(() => {
      this.refresh().catch(() => {});
    }, this.refreshIntervalMs);
    if (typeof this._timer.unref === 'function') {
      this._timer.unref();
    }
  }

  stop() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  _getCategoryCounts() {
    const counts = { all: this.articles.length, tech: 0, streaming: 0, finance: 0 };
    for (const article of this.articles) {
      if (Object.hasOwn(counts, article.category)) {
        counts[article.category] += 1;
      }
    }
    return counts;
  }

  getNews({ category = 'all', q = '', sourceId = '', limit = 100 } = {}) {
    const query = String(q || '').trim().toLowerCase();
    const cat = String(category || 'all').trim().toLowerCase();
    const src = String(sourceId || '').trim();
    const parsedLimit = Math.max(1, Math.min(Number(limit) || 100, this.maxArticles));

    const filtered = this.articles.filter((article) => {
      if (cat !== 'all' && article.category !== cat) return false;
      if (src && article.sourceId !== src) return false;
      if (query) {
        const haystack = `${article.title} ${article.summary} ${article.sourceName}`.toLowerCase();
        if (!haystack.includes(query)) return false;
      }
      return true;
    });

    return {
      articles: filtered.slice(0, parsedLimit),
      totalMatched: filtered.length,
      lastUpdatedAt: this.lastUpdatedAt,
      nextUpdateAt: this.nextUpdateAt,
      categoryCounts: this._getCategoryCounts(),
    };
  }

  getSources() {
    return this.feeds.map((feed) => ({
      ...feed,
      ...(this.feedStatus[feed.id] || {
        ok: null,
        count: 0,
        lastFetchedAt: null,
        error: null,
      }),
      enabled: feed.enabled !== false,
    }));
  }

  getStatus() {
    return {
      lastUpdatedAt: this.lastUpdatedAt,
      nextUpdateAt: this.nextUpdateAt,
      refreshIntervalMs: this.refreshIntervalMs,
      totalArticles: this.articles.length,
      categoryCounts: this._getCategoryCounts(),
      feeds: this.getSources(),
    };
  }

  async addCustomFeed({ name, url, category }) {
    const cleanName = String(name || '').trim();
    const cleanUrl = sanitizeUrl(url);
    const cleanCat = String(category || '').trim().toLowerCase();

    if (!cleanName) {
      throw new Error('Feed name is required.');
    }
    if (!cleanUrl) {
      throw new Error('A valid http:// or https:// RSS/Atom URL is required.');
    }
    if (!CATEGORIES.includes(cleanCat)) {
      throw new Error(`Category must be one of: ${CATEGORIES.join(', ')}`);
    }

    const baseId = cleanName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'custom-feed';
    let id = `custom-${baseId}`;
    let idx = 2;
    while (this.feeds.some((f) => f.id === id)) {
      id = `custom-${baseId}-${idx++}`;
    }

    const feed = {
      id,
      name: cleanName,
      category: cleanCat,
      type: 'rss',
      url: cleanUrl,
      enabled: true,
      custom: true,
    };

    this.feeds.push(feed);
    this.feedStatus[id] = {
      id,
      name: cleanName,
      category: cleanCat,
      enabled: true,
      ok: null,
      count: 0,
      lastFetchedAt: null,
      error: null,
    };

    await this.refresh();
    return this.getSources().find((f) => f.id === id);
  }

  async toggleFeed(id, enabled) {
    const feed = this.feeds.find((f) => f.id === id);
    if (!feed) {
      return null;
    }
    feed.enabled = typeof enabled === 'boolean' ? enabled : !(feed.enabled !== false);
    if (this.feedStatus[id]) {
      this.feedStatus[id].enabled = feed.enabled;
    }
    if (feed.enabled) {
      await this.refresh();
    } else {
      this.articles = this.articles.filter((a) => a.sourceId !== id);
      await this._saveCache();
      this.emit('update', {
        newCount: 0,
        newIds: [],
        total: this.articles.length,
        lastUpdatedAt: this.lastUpdatedAt,
        nextUpdateAt: this.nextUpdateAt,
      });
    }
    return this.getSources().find((f) => f.id === id);
  }
}
