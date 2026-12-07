#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PoliteFetcher, BlockedError, looksBlocked } from "./http.js";
import { parseListing, parseDetail, dropLeadingOutOfOrder } from "./parse.js";
import { ensureDir, writeJson, readJson, fileExists, pruneDetailFiles } from "./store.js";
import { gitPush } from "./git.js";
import { BASE_URL, listUrl, reviewUrl } from "./config.js";

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

const USAGE = `gdgame crawler

Usage:
  node src/crawl.js [options]

Options:
  --pages=50            hot-ranking pages to crawl (30 games each)
  --interval=4000       ms between request starts
  --jitter=2000         extra random 0..N ms between requests
  --timeout=30000       per-request timeout
  --retries=4           retries per URL
  --max-failures=3      stop after N consecutive failed URLs
  --limit=N             only fetch N detail pages (testing)
  --full                ignore the change snapshot and refresh all details
  --with-review         also call /steam-review/{id} (doubles requests)
  --with-download-links include pan.* links in detail JSON (default off)
  --no-prune            keep detail files for games that left the ranking
  --push                git add data/ && commit && push
  --out=data            output directory
  --cache=.cache        checkpoint directory

Examples:
  node src/crawl.js --pages=50
  node src/crawl.js --pages=1 --limit=2 --interval=1000 --out=.tmp-data
  node src/crawl.js --push
`;

function getArg(name, fallback) {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
}

function hasFlag(name) {
  return process.argv.includes(`--${name}`);
}

function numberArg(name, fallback) {
  const value = Number(getArg(name, fallback));
  if (!Number.isFinite(value) || value < 0) throw new Error(`--${name} must be a non-negative number`);
  return value;
}

const opts = {
  pages: Math.max(1, numberArg("pages", 50)),
  interval: numberArg("interval", 4000),
  jitter: numberArg("jitter", 2000),
  timeout: numberArg("timeout", 30000),
  retries: Math.max(1, numberArg("retries", 4)),
  maxFailures: Math.max(1, numberArg("max-failures", 3)),
  limit: numberArg("limit", 0),
  full: hasFlag("full"),
  withReview: hasFlag("with-review"),
  withDownloadLinks: hasFlag("with-download-links"),
  prune: !hasFlag("no-prune"),
  push: hasFlag("push"),
  out: path.resolve(ROOT, getArg("out", "data")),
  cache: path.resolve(ROOT, getArg("cache", ".cache")),
};

const detailDir = path.join(opts.out, "detail");
const metaDir = path.join(opts.out, "meta");
const indexPath = path.join(opts.out, "index.json");
const snapshotPath = path.join(metaDir, "snapshot.json");
const checkpointPath = path.join(opts.cache, `checkpoint-${path.basename(opts.out)}.json`);
const statsPath = path.join(metaDir, "stats.json");
const errorsPath = path.join(metaDir, "errors.json");

const startedAt = Date.now();
const log = (msg) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${msg}`);

async function main() {
  if (hasFlag("help") || hasFlag("h")) {
    console.log(USAGE);
    return;
  }

  await ensureDir(detailDir);
  await ensureDir(metaDir);
  await ensureDir(opts.cache);

  const fetcher = new PoliteFetcher({
    minIntervalMs: opts.interval,
    jitterMs: opts.jitter,
    timeoutMs: opts.timeout,
    maxRetries: opts.retries,
    maxConsecutiveFailures: opts.maxFailures,
  });

  log(
    `start: pages=${opts.pages} interval=${opts.interval}ms jitter=${opts.jitter}ms ` +
      `full=${opts.full} review=${opts.withReview} out=${path.relative(ROOT, opts.out) || "."}`,
  );

  const checkpoint = await readJson(checkpointPath, { detail_done: {} });
  const done = new Map(opts.full ? [] : Object.entries(checkpoint.detail_done || {}));
  const errors = [];
  const warnings = [];
  const unavailable = new Set();

  const saveCheckpoint = async () => {
    await writeJson(checkpointPath, {
      detail_done: Object.fromEntries(done),
      updated_at: new Date().toISOString(),
    });
  };

  // ---------------------------------------------------------------- list
  const collected = new Map();
  let totalPages = opts.pages;

  for (let page = 1; page <= Math.min(opts.pages, totalPages); page++) {
    log(`list ${page}/${Math.min(opts.pages, totalPages)}`);
    const url = listUrl(page);
    const html = await fetcher.get(url);
    if (looksBlocked(html)) throw new BlockedError(`blocked on list page ${page}`);

    const parsed = parseListing(html, url);
    totalPages = parsed.totalPages || totalPages;
    if (page === 1 && totalPages < 2 && opts.pages > 1) {
      log("warning: pagination not detected; only page 1 will be crawled");
    }

    let games = parsed.games;
    if (page === 1) games = dropLeadingOutOfOrder(games);
    if (!games.length) throw new Error(`list page ${page} returned 0 games`);

    for (const g of games) if (!collected.has(g.id)) collected.set(g.id, g);
    if (page >= totalPages) break;
  }

  const games = [...collected.values()].sort((a, b) => b.views - a.views);
  log(`collected ${games.length} games; total pages on site: ${totalPages}`);

  // ---------------------------------------------------------------- diff
  const snapshot = await readJson(snapshotPath, { entries: {} });
  const previous = snapshot.entries || {};

  const candidates = [];
  for (const g of games) {
    const file = path.join(detailDir, `${g.id}.json`);
    const exists = await fileExists(file);
    const unchanged = !opts.full && exists && Boolean(g.updated) && previous[g.id] === g.updated;
    const resumed = !opts.full && exists && done.get(g.id) === g.updated;
    if (unchanged || resumed) continue;
    candidates.push(g);
  }

  const toFetch = opts.limit > 0 ? candidates.slice(0, opts.limit) : candidates;
  log(
    `details: ${toFetch.length} to fetch, ${candidates.length - toFetch.length} held back by --limit, ` +
      `${games.length - candidates.length} already fresh`,
  );

  // ---------------------------------------------------------------- detail
  let fetched = 0;
  for (const g of toFetch) {
    const file = path.join(detailDir, `${g.id}.json`);
    try {
      const html = await fetcher.get(g.url);
      if (looksBlocked(html)) throw new BlockedError(`blocked on detail ${g.id}`);

      const detail = parseDetail(html, g.url, {
        withDownloadLinks: opts.withDownloadLinks,
      });

      // Delisted games keep a placeholder page without h1.game-title.
      // Keep them out of the normal flow but leave a usable detail file.
      if (!detail.title) {
        const placeholder = {
          id: g.id,
          cate: g.cate,
          url: g.url,
          title: g.title,
          cover: g.cover,
          views: g.views,
          categories: g.categories,
          listing_updated: g.updated,
          unavailable: true,
          unavailable_reason: "detail page has no h1.game-title (delisted or placeholder)",
          crawled_at: new Date().toISOString(),
        };
        await writeJson(file, placeholder);
        unavailable.add(g.id);
        done.set(g.id, g.updated);
        errors.push({ id: g.id, url: g.url, error: placeholder.unavailable_reason });
        fetched++;
        log(`  ! detail ${g.id}: ${placeholder.unavailable_reason} (placeholder written)`);
        continue;
      }

      if (opts.withReview) {
        try {
          const review = await fetcher.getJson(reviewUrl(g.id));
          detail.steam = { ...(detail.steam || {}), review: review?.data ?? review };
        } catch (err) {
          if (err instanceof BlockedError) throw err;
          warnings.push({ id: g.id, url: reviewUrl(g.id), error: `review: ${err.message}` });
        }
      }

      const record = {
        ...detail,
        id: g.id,
        cate: g.cate,
        url: g.url,
        cover: detail.cover || g.cover,
        views: g.views,
        categories: detail.categories?.length ? detail.categories : g.categories,
        listing_updated: g.updated,
        crawled_at: new Date().toISOString(),
      };

      await writeJson(file, record);
      done.set(g.id, g.updated);
      fetched++;

      if (fetched % 20 === 0) {
        await saveCheckpoint();
        log(`  details ${fetched}/${toFetch.length}`);
      }
    } catch (err) {
      if (err instanceof BlockedError) throw err;
      errors.push({ id: g.id, url: g.url, error: err.message });
      log(`  ! detail ${g.id}: ${err.message}`);
    }
  }
  await saveCheckpoint();

  // ---------------------------------------------------------------- index
  const index = {
    generated_at: new Date().toISOString(),
    source: BASE_URL,
    rank_by: "views",
    total: games.length,
    games: games.map((g) => ({
      id: g.id,
      cate: g.cate,
      url: g.url,
      title: g.title,
      cover: g.cover,
      views: g.views,
      updated: g.updated,
      categories: g.categories,
      detail: `detail/${g.id}.json`,
      available: !unavailable.has(g.id),
    })),
  };
  await writeJson(indexPath, index);

  await writeJson(snapshotPath, {
    generated_at: new Date().toISOString(),
    entries: Object.fromEntries(games.map((g) => [g.id, g.updated])),
  });

  let pruned = 0;
  if (opts.prune) {
    pruned = await pruneDetailFiles(detailDir, new Set(games.map((g) => g.id)));
  }

  const stats = {
    generated_at: new Date().toISOString(),
    list_pages: Math.min(opts.pages, totalPages),
    total_games: games.length,
    detail_fetched: fetched,
    detail_skipped: games.length - candidates.length,
    detail_pruned: pruned,
    requests: fetcher.requests,
    failures: fetcher.failures,
    detail_errors: errors.length,
    unavailable: unavailable.size,
    warnings: warnings.length,
    duration_sec: Math.round((Date.now() - startedAt) / 1000),
  };
  await writeJson(statsPath, stats);
  await writeJson(errorsPath, { generated_at: new Date().toISOString(), errors, warnings });

  log(
    `done: ${games.length} games, fetched ${fetched}, pruned ${pruned}, ` +
      `errors ${errors.length}, warnings ${warnings.length}, ${stats.duration_sec}s`,
  );

  if (errors.length > Math.max(10, games.length * 0.1)) {
    throw new Error(`too many detail errors (${errors.length}); refusing to push`);
  }

  // ---------------------------------------------------------------- push
  if (opts.push) {
    const message = `data: crawl ${new Date().toISOString().slice(0, 10)} (${games.length} games)`;
    const result = await gitPush({ cwd: ROOT, message });
    log(result.committed ? "git: committed and pushed" : `git: nothing to commit (${result.reason})`);
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    if (err instanceof BlockedError) {
      console.error(`\n[stop] ${err.message}`);
      console.error("Progress saved in .cache/checkpoint-<out>.json — rerun later to resume.");
      process.exit(2);
    }
    console.error(`\n[error] ${err.stack || err.message}`);
    process.exit(1);
  });
