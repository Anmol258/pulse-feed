import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { NewsAggregator } from './aggregator.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PUBLIC_DIR = path.resolve(__dirname, '../public');
const DEFAULT_OUT_DIR = path.resolve(__dirname, '../dist');

/**
 * Build a self-contained static bundle (HTML/CSS/JS/PWA + data/news.json)
 * suitable for 24/7 free hosting on GitHub Pages.
 */
export async function buildStaticSite({
  aggregator,
  publicDir = DEFAULT_PUBLIC_DIR,
  outDir = DEFAULT_OUT_DIR,
} = {}) {
  const resolvedPublic = path.resolve(publicDir);
  const resolvedOut = path.resolve(outDir);

  const agg =
    aggregator ||
    new NewsAggregator({
      refreshIntervalMs: Number(process.env.REFRESH_INTERVAL_MS) || 900000,
    });

  await rm(resolvedOut, { recursive: true, force: true });
  await mkdir(resolvedOut, { recursive: true });
  await cp(resolvedPublic, resolvedOut, { recursive: true });

  await agg.refresh();

  const status = agg.getStatus();
  const news = agg.getNews({ limit: agg.maxArticles });
  const dataDir = path.join(resolvedOut, 'data');
  await mkdir(dataDir, { recursive: true });

  const payload = {
    staticMode: true,
    lastUpdatedAt: status.lastUpdatedAt,
    nextUpdateAt: status.nextUpdateAt,
    categoryCounts: status.categoryCounts,
    feeds: status.feeds,
    articles: news.articles,
  };

  await writeFile(path.join(dataDir, 'news.json'), JSON.stringify(payload), 'utf8');
  await writeFile(path.join(resolvedOut, '.nojekyll'), '', 'utf8');

  return {
    outDir: resolvedOut,
    totalArticles: payload.articles.length,
    lastUpdatedAt: payload.lastUpdatedAt,
  };
}

async function main() {
  const result = await buildStaticSite();
  console.log(
    `Built static PulseFeed at ${result.outDir} (${result.totalArticles} articles at ${result.lastUpdatedAt})`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('Static build failed:', err);
    process.exit(1);
  });
}
