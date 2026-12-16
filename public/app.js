import {
  fetchArticleDetails,
  isVideoArticle,
  mergeScrapedArticles,
  scrapeFeedsInBrowser,
} from './scraper.js';

const articleDetailsCache = new Map();

const STORAGE_KEYS = {
  theme: 'pulsefeed:theme',
  view: 'pulsefeed:view',
  bookmarks: 'pulsefeed:bookmarks',
  mutedSources: 'pulsefeed:mutedSources',
  seenStaticIds: 'pulsefeed:seenStaticIds',
  scrapedCache: 'pulsefeed:scrapedCache',
};

const SCRAPE_CACHE_MAX_AGE_MS = 6 * 60 * 60 * 1000;

const state = {
  mode: 'unknown', // 'server' | 'static'
  category: 'all',
  query: '',
  view: localStorage.getItem(STORAGE_KEYS.view) || 'grid',
  theme: localStorage.getItem(STORAGE_KEYS.theme) || 'dark',
  articles: [],
  allStaticArticles: [],
  staticFeeds: [],
  mutedSources: new Set(loadJsonArray(STORAGE_KEYS.mutedSources)),
  newIds: new Set(),
  nextUpdateAt: null,
  lastUpdatedAt: null,
  sseConnected: false,
  staticOnline: true,
  loading: true,
  bookmarks: loadJsonArray(STORAGE_KEYS.bookmarks),
};

function loadJsonArray(key) {
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveBookmarks() {
  try {
    localStorage.setItem(STORAGE_KEYS.bookmarks, JSON.stringify(state.bookmarks));
  } catch {
    // ignore storage quota errors
  }
}

function saveMutedSources() {
  try {
    localStorage.setItem(STORAGE_KEYS.mutedSources, JSON.stringify([...state.mutedSources]));
  } catch {
    // ignore storage quota errors
  }
}

function loadScrapedCache() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.scrapedCache);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.articles) || !parsed.scrapedAt) return null;
    const age = Date.now() - new Date(parsed.scrapedAt).getTime();
    if (!Number.isFinite(age) || age > SCRAPE_CACHE_MAX_AGE_MS) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveScrapedCache(articles, scrapedAt) {
  try {
    localStorage.setItem(
      STORAGE_KEYS.scrapedCache,
      JSON.stringify({
        scrapedAt,
        articles: articles.slice(0, 300),
      }),
    );
  } catch {
    // ignore storage quota errors
  }
}

const SVG_ICONS = {
  sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>',
  moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79z"/></svg>',
  bookmark: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>',
  bookmarkSaved: '<svg viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>',
  chevron: '<svg class="expand-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>',
};

const el = {
  html: document.documentElement,
  editionDate: document.getElementById('editionDate'),
  liveStatusText: document.getElementById('liveStatusText'),
  pulseDot: document.getElementById('pulseDot'),
  searchInput: document.getElementById('searchInput'),
  searchKbd: document.getElementById('searchKbd'),
  refreshBtn: document.getElementById('refreshBtn'),
  sourcesBtn: document.getElementById('sourcesBtn'),
  themeToggle: document.getElementById('themeToggle'),
  themeIcon: document.getElementById('themeIcon'),
  themeColorMeta: document.getElementById('themeColorMeta'),
  categoryTabs: document.getElementById('categoryTabs'),
  viewGridBtn: document.getElementById('viewGridBtn'),
  viewCompactBtn: document.getElementById('viewCompactBtn'),
  feedContainer: document.getElementById('feedContainer'),
  liveToast: document.getElementById('liveToast'),
  toastMessage: document.getElementById('toastMessage'),
  toastViewBtn: document.getElementById('toastViewBtn'),
  toastCloseBtn: document.getElementById('toastCloseBtn'),
  sourcesModal: document.getElementById('sourcesModal'),
  closeSourcesBtn: document.getElementById('closeSourcesBtn'),
  sourcesList: document.getElementById('sourcesList'),
  addSourceForm: document.getElementById('addSourceForm'),
  customName: document.getElementById('customName'),
  customCategory: document.getElementById('customCategory'),
  customUrl: document.getElementById('customUrl'),
  addSourceError: document.getElementById('addSourceError'),
  staticSourceNote: document.getElementById('staticSourceNote'),
};

function applyTheme(theme) {
  state.theme = theme === 'light' ? 'light' : 'dark';
  el.html.setAttribute('data-theme', state.theme);
  el.themeIcon.innerHTML = state.theme === 'light' ? SVG_ICONS.moon : SVG_ICONS.sun;
  if (el.themeColorMeta) {
    el.themeColorMeta.content = state.theme === 'light' ? '#f6f3ec' : '#141311';
  }
  localStorage.setItem(STORAGE_KEYS.theme, state.theme);
}

function applyView(view) {
  state.view = view === 'compact' ? 'compact' : 'grid';
  localStorage.setItem(STORAGE_KEYS.view, state.view);
  el.viewGridBtn.classList.toggle('active', state.view === 'grid');
  el.viewCompactBtn.classList.toggle('active', state.view === 'compact');
  el.feedContainer.className = state.view === 'compact' ? 'feed-compact' : 'feed-grid';
}

function formatRelativeTime(iso) {
  if (!iso) return '';
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}

function updateLiveStatusDisplay() {
  if (state.mode === 'static') {
    el.pulseDot.classList.toggle('reconnecting', !state.staticOnline);
    if (!state.staticOnline) {
      el.liveStatusText.textContent = 'Offline · Cached';
      return;
    }
    if (!state.nextUpdateAt) {
      el.liveStatusText.textContent = 'Cloud · Auto-updates';
      return;
    }
    const remainingMs = new Date(state.nextUpdateAt).getTime() - Date.now();
    if (remainingMs <= 0) {
      el.liveStatusText.textContent = state.lastUpdatedAt
        ? `Cloud · Updated ${formatRelativeTime(state.lastUpdatedAt)}`
        : 'Cloud · Auto-updates';
      return;
    }
    const totalSec = Math.ceil(remainingMs / 1000);
    const mins = Math.floor(totalSec / 60);
    const secs = String(totalSec % 60).padStart(2, '0');
    el.liveStatusText.textContent = `Cloud · Next in ${mins}:${secs}`;
    return;
  }

  el.pulseDot.classList.toggle('reconnecting', !state.sseConnected);
  if (!state.sseConnected) {
    el.liveStatusText.textContent = 'Reconnecting…';
    return;
  }
  if (!state.nextUpdateAt) {
    el.liveStatusText.textContent = 'Live · Auto-updating';
    return;
  }
  const remainingMs = Math.max(0, new Date(state.nextUpdateAt).getTime() - Date.now());
  const totalSec = Math.ceil(remainingMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = String(totalSec % 60).padStart(2, '0');
  el.liveStatusText.textContent = totalSec > 0 ? `Live · Next in ${mins}:${secs}` : 'Live · Updating…';
}

function updateCounts(categoryCounts) {
  if (categoryCounts) {
    document.getElementById('count-all').textContent = String(categoryCounts.all ?? 0);
    document.getElementById('count-tech').textContent = String(categoryCounts.tech ?? 0);
    document.getElementById('count-streaming').textContent = String(categoryCounts.streaming ?? 0);
    document.getElementById('count-finance').textContent = String(categoryCounts.finance ?? 0);
  }
  document.getElementById('count-saved').textContent = String(state.bookmarks.length);
}

function isBookmarked(id) {
  return state.bookmarks.some((b) => b.id === id);
}

function toggleBookmark(article) {
  if (isBookmarked(article.id)) {
    state.bookmarks = state.bookmarks.filter((b) => b.id !== article.id);
  } else {
    state.bookmarks = [article, ...state.bookmarks];
  }
  saveBookmarks();
  updateCounts();
  renderArticles();
}

function renderSkeletons() {
  el.feedContainer.innerHTML = '';
  for (let i = 0; i < 6; i += 1) {
    const skel = document.createElement('div');
    skel.className = 'skeleton';
    el.feedContainer.appendChild(skel);
  }
}

function createArticleCard(article, { isLead = false } = {}) {
  const card = document.createElement('article');
  card.className = 'card';
  if (isLead) {
    card.classList.add('card-lead');
  }
  if (state.newIds.has(article.id)) {
    card.classList.add('is-new');
  }

  const header = document.createElement('div');
  header.className = 'card-header';

  const metaLeft = document.createElement('div');
  metaLeft.className = 'card-meta-left';

  const catDot = document.createElement('span');
  catDot.className = `cat-dot cat-dot-${article.category}`;
  catDot.setAttribute('aria-hidden', 'true');
  metaLeft.appendChild(catDot);

  const catLabel = document.createElement('span');
  catLabel.className = `cat-label cat-text-${article.category}`;
  catLabel.textContent = article.category;
  metaLeft.appendChild(catLabel);

  const sep = document.createElement('span');
  sep.className = 'meta-sep';
  sep.textContent = '·';
  sep.setAttribute('aria-hidden', 'true');
  metaLeft.appendChild(sep);

  const sourceSpan = document.createElement('span');
  sourceSpan.className = 'source-name';
  sourceSpan.textContent = article.sourceName;
  metaLeft.appendChild(sourceSpan);

  if (state.newIds.has(article.id)) {
    const newBadge = document.createElement('span');
    newBadge.className = 'new-badge';
    newBadge.textContent = 'NEW';
    metaLeft.appendChild(newBadge);
  }

  const metaRight = document.createElement('div');
  metaRight.className = 'card-meta-right';

  const timeSpan = document.createElement('span');
  timeSpan.className = 'time-text';
  timeSpan.dataset.publishedAt = article.publishedAt || '';
  timeSpan.textContent = formatRelativeTime(article.publishedAt);
  timeSpan.title = article.publishedAt ? new Date(article.publishedAt).toLocaleString() : '';
  metaRight.appendChild(timeSpan);

  const saved = isBookmarked(article.id);
  const bmBtn = document.createElement('button');
  bmBtn.type = 'button';
  bmBtn.className = `bookmark-btn${saved ? ' saved' : ''}`;
  bmBtn.innerHTML = saved ? SVG_ICONS.bookmarkSaved : SVG_ICONS.bookmark;
  bmBtn.title = saved ? 'Remove from Saved' : 'Save for later';
  bmBtn.setAttribute('aria-label', saved ? 'Remove bookmark' : 'Bookmark story');
  bmBtn.addEventListener('click', () => toggleBookmark(article));
  metaRight.appendChild(bmBtn);

  header.appendChild(metaLeft);
  header.appendChild(metaRight);
  card.appendChild(header);

  const body = document.createElement('div');
  body.className = 'card-body';

  const textWrap = document.createElement('div');
  textWrap.className = 'card-text';

  const titleEl = document.createElement('h2');
  titleEl.className = 'card-title';
  const link = document.createElement('a');
  link.href = article.url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = article.title;
  titleEl.appendChild(link);
  textWrap.appendChild(titleEl);

  if (article.summary) {
    const summaryEl = document.createElement('p');
    summaryEl.className = 'card-summary';
    summaryEl.textContent = article.summary;
    textWrap.appendChild(summaryEl);
  }

  body.appendChild(textWrap);

  if (article.image && /^https?:\/\//i.test(article.image)) {
    const img = document.createElement('img');
    img.className = 'card-thumb';
    img.src = article.image;
    img.alt = '';
    img.loading = 'lazy';
    img.addEventListener('error', () => img.remove());
    body.appendChild(img);
  }

  card.appendChild(body);

  // Expand arrow & inline reader panel
  const footer = document.createElement('div');
  footer.className = 'card-footer';

  const expandBtn = document.createElement('button');
  expandBtn.type = 'button';
  expandBtn.className = 'expand-toggle';
  expandBtn.setAttribute('aria-expanded', 'false');
  expandBtn.title = 'Expand full description & overview';

  const expandLabel = document.createElement('span');
  expandLabel.textContent = 'More';
  expandBtn.innerHTML = SVG_ICONS.chevron;
  expandBtn.appendChild(expandLabel);
  footer.appendChild(expandBtn);
  card.appendChild(footer);

  const detailsPanel = document.createElement('div');
  detailsPanel.className = 'card-details';
  detailsPanel.hidden = true;
  card.appendChild(detailsPanel);

  const renderDetailsContent = (paragraphs, loadingNote = '') => {
    detailsPanel.innerHTML = '';
    for (const paraText of paragraphs) {
      if (!paraText) continue;
      const p = document.createElement('p');
      p.textContent = paraText;
      detailsPanel.appendChild(p);
    }

    if (loadingNote) {
      const statusP = document.createElement('p');
      statusP.className = 'details-status';
      statusP.textContent = loadingNote;
      detailsPanel.appendChild(statusP);
    } else if (paragraphs.length === 0) {
      const emptyP = document.createElement('p');
      emptyP.className = 'details-status';
      emptyP.textContent = 'No extended preview available from this source.';
      detailsPanel.appendChild(emptyP);
    }

    const originalLink = document.createElement('a');
    originalLink.className = 'details-link';
    originalLink.href = article.url;
    originalLink.target = '_blank';
    originalLink.rel = 'noopener noreferrer';
    originalLink.textContent = `Read original at ${article.sourceName} ↗`;
    detailsPanel.appendChild(originalLink);
  };

  expandBtn.addEventListener('click', async () => {
    const isOpening = detailsPanel.hidden;
    detailsPanel.hidden = !isOpening;
    expandBtn.setAttribute('aria-expanded', String(isOpening));
    expandBtn.classList.toggle('open', isOpening);
    expandLabel.textContent = isOpening ? 'Less' : 'More';
    card.classList.toggle('is-expanded', isOpening);

    if (!isOpening) return;

    const cachedFetched = articleDetailsCache.get(article.id);
    if (cachedFetched && cachedFetched.length > 0) {
      renderDetailsContent(cachedFetched);
      return;
    }

    const baseText = (article.details || article.summary || '').trim();
    const baseParas = baseText
      ? baseText
          .split(/\n{2,}/)
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

    if (baseText.length >= 280) {
      renderDetailsContent(baseParas);
      return;
    }

    renderDetailsContent(baseParas, 'Loading full overview…');
    const fetched = await fetchArticleDetails(article.url, { mode: state.mode });
    if (fetched.paragraphs.length > 0) {
      articleDetailsCache.set(article.id, fetched.paragraphs);
      if (!detailsPanel.hidden) {
        renderDetailsContent(fetched.paragraphs);
      }
    } else if (!detailsPanel.hidden) {
      renderDetailsContent(baseParas);
    }
  });

  return card;
}

function renderArticles() {
  if (state.loading) {
    renderSkeletons();
    return;
  }

  let items = state.articles.filter((a) => !isVideoArticle({ title: a.title, url: a.url }));
  if (state.category === 'saved') {
    const q = state.query.trim().toLowerCase();
    items = state.bookmarks.filter((item) => {
      if (isVideoArticle({ title: item.title, url: item.url })) return false;
      if (!q) return true;
      return `${item.title} ${item.summary} ${item.sourceName}`.toLowerCase().includes(q);
    });
  }

  el.feedContainer.innerHTML = '';

  if (!items.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    const h3 = document.createElement('h3');
    const p = document.createElement('p');

    if (state.category === 'saved') {
      h3.textContent = 'Your reading list is empty';
      p.textContent = 'Tap the bookmark ribbon on any story to keep it here.';
    } else if (state.query) {
      h3.textContent = 'No stories match that filter';
      p.textContent = 'Try clearing your search.';
    } else {
      h3.textContent = 'Checking your feeds…';
      p.textContent = 'Stories will appear here once feeds respond. Tap Update to check again.';
    }

    empty.appendChild(h3);
    empty.appendChild(p);
    el.feedContainer.appendChild(empty);
    return;
  }

  const showLead =
    state.view === 'grid' && !state.query.trim() && items.length > 1;
  const fragment = document.createDocumentFragment();
  items.forEach((article, idx) => {
    fragment.appendChild(createArticleCard(article, { isLead: showLead && idx === 0 }));
  });
  el.feedContainer.appendChild(fragment);
}

function applyStaticFilters() {
  const unmuted = state.allStaticArticles.filter(
    (a) => !state.mutedSources.has(a.sourceId) && !isVideoArticle({ title: a.title, url: a.url }),
  );
  const counts = { all: unmuted.length, tech: 0, streaming: 0, finance: 0 };
  for (const item of unmuted) {
    if (Object.hasOwn(counts, item.category)) {
      counts[item.category] += 1;
    }
  }
  updateCounts(counts);

  const q = state.query.trim().toLowerCase();
  state.articles = unmuted
    .filter((article) => {
      if (state.category !== 'all' && article.category !== state.category) return false;
      if (q) {
        const haystack = `${article.title} ${article.summary} ${article.sourceName}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    })
    .slice(0, 120);
}

async function fetchStaticNews({ detectNew = true } = {}) {
  try {
    const res = await fetch(`./data/news.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const serverArticles = Array.isArray(data.articles) ? data.articles : [];

    // Preserve any recent browser-scraped stories from the last 6 hours
    const cached = loadScrapedCache();
    let incoming = serverArticles;
    let latestUpdatedAt = data.lastUpdatedAt || null;

    if (cached && cached.articles.length > 0) {
      const { merged } = mergeScrapedArticles(serverArticles, cached.articles);
      incoming = merged;
      if (
        cached.scrapedAt &&
        (!latestUpdatedAt || new Date(cached.scrapedAt).getTime() > new Date(latestUpdatedAt).getTime())
      ) {
        latestUpdatedAt = cached.scrapedAt;
      }
    }

    if (detectNew && incoming.length > 0) {
      const prevSeen = new Set(loadJsonArray(STORAGE_KEYS.seenStaticIds));
      if (prevSeen.size > 0) {
        const freshIds = incoming.filter((a) => !prevSeen.has(a.id)).map((a) => a.id);
        if (freshIds.length > 0) {
          state.newIds = new Set(freshIds);
          showToast(freshIds.length);
        }
      }
      try {
        localStorage.setItem(
          STORAGE_KEYS.seenStaticIds,
          JSON.stringify(incoming.slice(0, 300).map((a) => a.id)),
        );
      } catch {
        // ignore quota errors
      }
    }

    state.allStaticArticles = incoming;
    state.staticFeeds = Array.isArray(data.feeds) ? data.feeds : [];
    state.lastUpdatedAt = latestUpdatedAt;
    state.nextUpdateAt = data.nextUpdateAt || null;
    state.staticOnline = true;
    applyStaticFilters();
    updateLiveStatusDisplay();
    return true;
  } catch {
    state.staticOnline = false;
    updateLiveStatusDisplay();
    return false;
  }
}

async function fetchArticles() {
  if (state.category === 'saved') {
    state.loading = false;
    renderArticles();
    return;
  }

  if (state.mode === 'static') {
    applyStaticFilters();
    state.loading = false;
    renderArticles();
    return;
  }

  const params = new URLSearchParams();
  params.set('category', state.category);
  if (state.query.trim()) params.set('q', state.query.trim());
  params.set('limit', '120');

  try {
    const res = await fetch(`./api/news?${params.toString()}`);
    const contentType = res.headers.get('content-type') || '';
    if (!res.ok || !contentType.includes('application/json')) {
      throw new Error('API unavailable');
    }
    state.mode = 'server';
    const data = await res.json();
    state.articles = Array.isArray(data.articles) ? data.articles : [];
    state.lastUpdatedAt = data.lastUpdatedAt || null;
    state.nextUpdateAt = data.nextUpdateAt || null;
    updateCounts(data.categoryCounts);
    updateLiveStatusDisplay();
  } catch {
    if (state.mode === 'unknown') {
      state.mode = 'static';
      await fetchStaticNews({ detectNew: true });
    }
  } finally {
    state.loading = false;
    renderArticles();
  }
}

async function triggerManualRefresh() {
  el.refreshBtn.disabled = true;
  el.refreshBtn.classList.add('spinning');
  if (el.liveStatusText) {
    el.liveStatusText.textContent = 'Updating…';
  }

  try {
    if (state.mode === 'static') {
      await fetchStaticNews({ detectNew: false });
      const activeFeeds = state.staticFeeds.filter(
        (f) => f.enabled !== false && !state.mutedSources.has(f.id),
      );

      if (activeFeeds.length === 0) {
        showToast('No active sources enabled to scrape');
        return;
      }

      const scrapeRes = await scrapeFeedsInBrowser({
        feeds: activeFeeds,
        onProgress: ({ completed, total }) => {
          if (el.liveStatusText) {
            el.liveStatusText.textContent = `Scraping ${completed}/${total}…`;
          }
        },
      });

      const { merged, newIds } = mergeScrapedArticles(
        state.allStaticArticles,
        scrapeRes.articles,
      );

      state.allStaticArticles = merged;
      state.lastUpdatedAt = scrapeRes.scrapedAt;
      state.staticOnline = scrapeRes.okCount > 0;
      state.staticFeeds = state.staticFeeds.map((f) => {
        const status = scrapeRes.feedStatusMap[f.id];
        return status ? { ...f, ...status } : f;
      });

      if (scrapeRes.okCount > 0) {
        saveScrapedCache(merged, scrapeRes.scrapedAt);
        try {
          localStorage.setItem(
            STORAGE_KEYS.seenStaticIds,
            JSON.stringify(merged.slice(0, 300).map((a) => a.id)),
          );
        } catch {
          // ignore quota errors
        }
      }

      if (newIds.length > 0) {
        state.newIds = new Set(newIds);
      }

      applyStaticFilters();
      updateLiveStatusDisplay();
      renderArticles();
      if (!el.sourcesModal.hidden) {
        await loadSourcesDrawer();
      }

      if (newIds.length > 0) {
        const label = newIds.length === 1 ? '1 new story' : `${newIds.length} new stories`;
        showToast(`${label} · scraped ${scrapeRes.okCount}/${scrapeRes.totalCount} feeds`);
      } else if (scrapeRes.okCount > 0) {
        showToast(`Up to date · scraped ${scrapeRes.okCount}/${scrapeRes.totalCount} feeds`);
      } else {
        showToast('Could not reach feeds — check connection');
      }
      return;
    }

    const res = await fetch('./api/refresh', { method: 'POST' });
    const data = await res.json();
    if (Array.isArray(data.newIds) && data.newIds.length > 0) {
      state.newIds = new Set(data.newIds);
      showToast(data.newIds.length);
    } else {
      showToast('Up to date · all feeds checked');
    }
    await fetchArticles();
  } finally {
    el.refreshBtn.disabled = false;
    el.refreshBtn.classList.remove('spinning');
    updateLiveStatusDisplay();
  }
}

function showToast(messageOrCount) {
  if (typeof messageOrCount === 'number') {
    el.toastMessage.textContent =
      messageOrCount === 1 ? '1 new story just arrived' : `${messageOrCount} new stories just arrived`;
  } else {
    el.toastMessage.textContent = String(messageOrCount || 'Updated');
  }
  el.liveToast.hidden = false;
}

let evtSource = null;

function connectStream() {
  if (state.mode === 'static') return;
  if (evtSource) {
    evtSource.close();
  }
  evtSource = new EventSource('./api/stream');

  evtSource.addEventListener('connected', (event) => {
    state.sseConnected = true;
    try {
      const status = JSON.parse(event.data);
      state.lastUpdatedAt = status.lastUpdatedAt || state.lastUpdatedAt;
      state.nextUpdateAt = status.nextUpdateAt || state.nextUpdateAt;
      updateCounts(status.categoryCounts);
    } catch {
      // ignore parse errors
    }
    updateLiveStatusDisplay();
  });

  evtSource.addEventListener('update', async (event) => {
    try {
      const payload = JSON.parse(event.data);
      state.lastUpdatedAt = payload.lastUpdatedAt || state.lastUpdatedAt;
      state.nextUpdateAt = payload.nextUpdateAt || state.nextUpdateAt;
      if (Array.isArray(payload.newIds) && payload.newIds.length > 0) {
        state.newIds = new Set(payload.newIds);
        showToast(payload.newCount || payload.newIds.length);
      }
      await fetchArticles();
      if (!el.sourcesModal.hidden) {
        await loadSourcesDrawer();
      }
    } catch {
      // ignore malformed event
    }
  });

  evtSource.onerror = () => {
    state.sseConnected = false;
    updateLiveStatusDisplay();
  };
}

async function loadSourcesDrawer() {
  if (state.mode === 'static') {
    el.addSourceForm.hidden = true;
    el.staticSourceNote.hidden = false;
    const sources = state.staticFeeds.map((src) => ({
      ...src,
      enabled: !state.mutedSources.has(src.id),
    }));
    renderSourcesList(sources);
    return;
  }

  el.addSourceForm.hidden = false;
  el.staticSourceNote.hidden = true;
  try {
    const res = await fetch('./api/sources');
    const data = await res.json();
    const sources = Array.isArray(data.sources) ? data.sources : [];
    renderSourcesList(sources);
  } catch {
    el.sourcesList.textContent = 'Could not load sources.';
  }
}

function renderSourcesList(sources) {
  el.sourcesList.innerHTML = '';
  const groups = ['tech', 'streaming', 'finance'];
  const labels = {
    tech: 'Tech',
    streaming: 'Streaming',
    finance: 'Finance',
  };

  for (const cat of groups) {
    const items = sources.filter((s) => s.category === cat);
    if (!items.length) continue;

    const section = document.createElement('div');
    const heading = document.createElement('h4');
    heading.className = 'source-group-title';
    heading.textContent = labels[cat];
    section.appendChild(heading);

    for (const src of items) {
      const row = document.createElement('div');
      row.className = 'source-item';

      const info = document.createElement('div');
      info.className = 'source-info';

      const nameRow = document.createElement('div');
      nameRow.className = 'source-name-row';

      const dot = document.createElement('span');
      dot.className = `health-dot ${src.ok === true ? 'ok' : src.ok === false ? 'err' : ''}`;
      nameRow.appendChild(dot);

      const nameText = document.createElement('span');
      nameText.textContent = src.name;
      nameRow.appendChild(nameText);

      const stats = document.createElement('div');
      stats.className = 'source-stats';
      if (!src.enabled) {
        stats.textContent = 'Disabled';
      } else if (src.ok === false) {
        stats.textContent = `Error: ${src.error || 'Unreachable'}`;
      } else if (src.ok === true) {
        stats.textContent = `${src.count} stories loaded`;
      } else {
        stats.textContent = 'Pending first fetch';
      }

      info.appendChild(nameRow);
      info.appendChild(stats);

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'btn';
      toggleBtn.textContent = src.enabled ? 'Enabled' : 'Paused';
      toggleBtn.addEventListener('click', async () => {
        if (state.mode === 'static') {
          if (state.mutedSources.has(src.id)) {
            state.mutedSources.delete(src.id);
          } else {
            state.mutedSources.add(src.id);
          }
          saveMutedSources();
          await loadSourcesDrawer();
          applyStaticFilters();
          renderArticles();
          return;
        }
        toggleBtn.disabled = true;
        try {
          await fetch(`./api/sources/${encodeURIComponent(src.id)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled: !src.enabled }),
          });
          await loadSourcesDrawer();
          await fetchArticles();
        } finally {
          toggleBtn.disabled = false;
        }
      });

      row.appendChild(info);
      row.appendChild(toggleBtn);
      section.appendChild(row);
    }

    el.sourcesList.appendChild(section);
  }
}

function setupEventListeners() {
  el.themeToggle.addEventListener('click', () => {
    applyTheme(state.theme === 'dark' ? 'light' : 'dark');
  });

  el.viewGridBtn.addEventListener('click', () => {
    applyView('grid');
    renderArticles();
  });
  el.viewCompactBtn.addEventListener('click', () => {
    applyView('compact');
    renderArticles();
  });

  el.categoryTabs.addEventListener('click', (event) => {
    const btn = event.target.closest('.tab');
    if (!btn) return;
    const category = btn.dataset.category;
    if (!category || category === state.category) return;

    state.category = category;
    for (const tab of el.categoryTabs.querySelectorAll('.tab')) {
      tab.classList.toggle('active', tab.dataset.category === category);
    }
    fetchArticles();
  });

  let searchTimer = null;
  el.searchInput.addEventListener('input', () => {
    state.query = el.searchInput.value;
    el.searchKbd.hidden = Boolean(state.query);
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      if (state.category === 'saved') {
        renderArticles();
      } else {
        fetchArticles();
      }
    }, 180);
  });

  document.addEventListener('keydown', (event) => {
    if (
      event.key === '/' &&
      document.activeElement !== el.searchInput &&
      !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)
    ) {
      event.preventDefault();
      el.searchInput.focus();
    } else if (event.key === 'Escape') {
      if (!el.sourcesModal.hidden) {
        el.sourcesModal.hidden = true;
      } else if (document.activeElement === el.searchInput || state.query) {
        el.searchInput.value = '';
        state.query = '';
        el.searchKbd.hidden = false;
        el.searchInput.blur();
        fetchArticles();
      }
    }
  });

  el.refreshBtn.addEventListener('click', triggerManualRefresh);

  el.toastViewBtn.addEventListener('click', () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    el.liveToast.hidden = true;
  });

  el.toastCloseBtn.addEventListener('click', () => {
    el.liveToast.hidden = true;
  });

  el.sourcesBtn.addEventListener('click', async () => {
    el.sourcesModal.hidden = false;
    await loadSourcesDrawer();
  });

  el.closeSourcesBtn.addEventListener('click', () => {
    el.sourcesModal.hidden = true;
  });

  el.sourcesModal.addEventListener('click', (event) => {
    if (event.target === el.sourcesModal) {
      el.sourcesModal.hidden = true;
    }
  });

  el.addSourceForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    el.addSourceError.hidden = true;
    const submitBtn = document.getElementById('addSourceSubmit');
    submitBtn.disabled = true;

    try {
      const res = await fetch('./api/sources', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: el.customName.value,
          category: el.customCategory.value,
          url: el.customUrl.value,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to add feed');
      }
      el.customName.value = '';
      el.customUrl.value = '';
      await loadSourcesDrawer();
      await fetchArticles();
    } catch (err) {
      el.addSourceError.textContent = err.message;
      el.addSourceError.hidden = false;
    } finally {
      submitBtn.disabled = false;
    }
  });
}

// Initialize app
async function initApp() {
  if (el.editionDate) {
    el.editionDate.textContent = new Intl.DateTimeFormat(undefined, {
      weekday: 'long',
      month: 'short',
      day: 'numeric',
    }).format(new Date());
  }
  applyTheme(state.theme);
  applyView(state.view);
  updateCounts();
  setupEventListeners();
  renderArticles();
  await fetchArticles();
  if (state.mode === 'server') {
    connectStream();
  }
}

initApp();

// Refresh immediately when returning to the app on iOS/mobile
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    if (state.mode === 'static') {
      fetchStaticNews({ detectNew: true }).then(() => renderArticles());
    } else {
      fetchArticles();
      if (!evtSource || evtSource.readyState === EventSource.CLOSED) {
        connectStream();
      }
    }
  }
});

// Poll static cloud feed every 2 minutes so open tabs pick up GitHub Actions updates
setInterval(() => {
  if (state.mode === 'static') {
    fetchStaticNews({ detectNew: true }).then(() => renderArticles());
  }
}, 120000);

// Register PWA service worker
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

// Update countdown & relative timestamps smoothly
setInterval(updateLiveStatusDisplay, 1000);
setInterval(() => {
  for (const node of document.querySelectorAll('.time-text[data-published-at]')) {
    node.textContent = formatRelativeTime(node.dataset.publishedAt);
  }
}, 30000);
