/**
 * Default free, no-API-key news feeds across Tech, Streaming, and Finance.
 */
export const CATEGORIES = ['tech', 'streaming', 'finance'];

export const DEFAULT_FEEDS = [
  // Tech
  {
    id: 'hn-algolia',
    name: 'Hacker News',
    category: 'tech',
    type: 'hn-algolia',
    url: 'https://hn.algolia.com/api/v1/search_by_date?tags=story&hitsPerPage=15',
    enabled: true,
  },
  {
    id: 'techcrunch',
    name: 'TechCrunch',
    category: 'tech',
    type: 'rss',
    url: 'https://techcrunch.com/feed/',
    enabled: true,
  },
  {
    id: 'the-verge',
    name: 'The Verge',
    category: 'tech',
    type: 'rss',
    url: 'https://www.theverge.com/rss/index.xml',
    enabled: true,
  },
  {
    id: 'ars-technica',
    name: 'Ars Technica',
    category: 'tech',
    type: 'rss',
    url: 'https://feeds.arstechnica.com/arstechnica/index',
    enabled: true,
  },

  // Streaming
  {
    id: 'tubefilter',
    name: 'Tubefilter',
    category: 'streaming',
    type: 'rss',
    url: 'https://www.tubefilter.com/feed/',
    enabled: true,
  },
  {
    id: 'cord-cutters',
    name: 'Cord Cutters News',
    category: 'streaming',
    type: 'rss',
    url: 'https://cordcuttersnews.com/feed/',
    enabled: true,
  },
  {
    id: 'variety-digital',
    name: 'Variety Digital',
    category: 'streaming',
    type: 'rss',
    url: 'https://variety.com/v/digital/feed/',
    enabled: true,
  },
  {
    id: 'gnews-streaming',
    name: 'Google News Streaming',
    category: 'streaming',
    type: 'rss',
    url: 'https://news.google.com/rss/search?q=Twitch+OR+YouTube+OR+Kick+streaming+creator&hl=en-US&gl=US&ceid=US:en',
    enabled: true,
  },

  // Finance
  {
    id: 'cnbc-markets',
    name: 'CNBC Markets',
    category: 'finance',
    type: 'rss',
    url: 'https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=10000664',
    enabled: true,
  },
  {
    id: 'yahoo-finance',
    name: 'Yahoo Finance',
    category: 'finance',
    type: 'rss',
    url: 'https://finance.yahoo.com/news/rssindex',
    enabled: true,
  },
  {
    id: 'marketwatch',
    name: 'MarketWatch',
    category: 'finance',
    type: 'rss',
    url: 'https://feeds.content.dowjones.io/public/rss/mw_topstories',
    enabled: true,
  },
  {
    id: 'gnews-finance',
    name: 'Google News Finance',
    category: 'finance',
    type: 'rss',
    url: 'https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=en-US&gl=US&ceid=US:en',
    enabled: true,
  },
];
