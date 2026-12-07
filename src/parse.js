import { load } from "cheerio";

export const ORIGIN = "https://www.gdgame.org";

export function absoluteUrl(value) {
  if (!value) return null;
  const u = String(value).trim();
  if (!u) return null;
  if (u.startsWith("//")) return `https:${u}`;
  if (/^https?:\/\//i.test(u)) return u;
  if (u.startsWith("/")) return `${ORIGIN}${u}`;
  return `${ORIGIN}/${u.replace(/^\.?\//, "")}`;
}

export function clean(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

export function parseCount(value) {
  const m = String(value ?? "").match(/([\d,]+)/);
  return m ? Number(m[1].replace(/,/g, "")) : null;
}

export function gameKey(url) {
  const m = String(url ?? "").match(/\/n-(\d+)\/(\d+)\.html/);
  return m ? { cate: m[1], id: m[2] } : null;
}

/** Parse /allgames/?tab=all&sort=hits&p=N */
export function parseListing(html, pageUrl = null) {
  const $ = load(html);
  const games = [];

  $(".game-card").each((_, el) => {
    const card = $(el);
    const url = absoluteUrl(
      card.attr("data-detail-url") || card.find(".game-card-title a").attr("href"),
    );
    const key = gameKey(url);
    if (!key) return;

    const updatedRaw = clean(card.find(".game-update-time").text());
    games.push({
      id: key.id,
      cate: key.cate,
      url,
      title: clean(card.find(".game-card-title").text()),
      cover: absoluteUrl(
        card.find(".game-cover img").attr("src") ||
          card.find(".game-cover img").attr("data-src"),
      ),
      views: parseCount(card.find(".game-views").text()) ?? 0,
      updated: updatedRaw.replace(/更新$/, "").trim() || null,
      categories: card
        .find(".game-meta .category-badge")
        .map((__, b) => clean($(b).text()))
        .get()
        .filter(Boolean),
    });
  });

  const pageNumbers = [];
  $("a[href]").each((_, a) => {
    const m = ($(a).attr("href") || "").match(/[?&]p=(\d+)/);
    if (m) pageNumbers.push(Number(m[1]));
  });

  return {
    pageUrl,
    totalPages: pageNumbers.length ? Math.max(...pageNumbers) : 1,
    games,
  };
}

/**
 * Page 1 of the hot ranking has a couple of pinned announcements prepended.
 * They break the descending-by-views invariant; drop them.
 */
export function dropLeadingOutOfOrder(games, maxDrop = 5) {
  let i = 0;
  while (i < games.length - 1 && i < maxDrop) {
    const maxLater = Math.max(...games.slice(i + 1).map((g) => g.views));
    if (games[i].views < maxLater) i++;
    else break;
  }
  return games.slice(i);
}

const SPEC_RE = /(游戏名称|启动程序|版本号|游戏大小|官方更新记录)\s*[:：]/g;

function parseSpecs($) {
  const specs = {};
  $(".game-description p").each((_, p) => {
    const text = clean($(p).text());
    const hits = [...text.matchAll(SPEC_RE)];
    hits.forEach((m, i) => {
      const end = i + 1 < hits.length ? hits[i + 1].index : text.length;
      specs[m[1]] = clean(text.slice(m.index + m[0].length, end));
    });
  });
  return specs;
}

function parseSysreq($) {
  const minimum = [];
  const recommended = [];
  const root = $(".steam_sys_req").first();
  if (!root.length) return { minimum, recommended };

  let target = null;
  root.children().each((_, node) => {
    const el = $(node);
    const text = clean(el.text());
    if (el.is("strong")) {
      if (/最低配置/.test(text)) target = minimum;
      else if (/推荐配置/.test(text)) target = recommended;
      return;
    }
    if (el.is("ul")) {
      el.find("li").each((__, li) => {
        if (target) target.push(clean($(li).text()));
      });
    }
  });
  return { minimum, recommended };
}

function parseDescription($) {
  const root = $("#game_area_description").first();
  if (!root.length) return "";
  root.find("h1, h2, h3, script, style").remove();
  const paragraphs = root
    .find("p")
    .map((_, p) => clean($(p).text()))
    .get()
    .filter(Boolean);
  return paragraphs.length ? paragraphs.join("\n") : clean(root.text());
}

function parseRelease($) {
  const text =
    clean($(".game-about-header .game-release-date").first().text()) ||
    clean($(".game-about-header").first().text());
  const m = text.match(/发行日期\s*[:：]\s*(.+)$/);
  return m ? clean(m[1]) : text || null;
}

/** Parse a /n-{cate}/{id}.html detail page. */
export function parseDetail(html, pageUrl = null, opts = {}) {
  const $ = load(html);

  const favorite = $("#gdgame-favorite-btn").first();
  const canonical = $('link[rel="canonical"]').attr("href") || null;
  const title = clean($("h1.game-title").first().text());

  const categories = [];
  $(".game-stats .category-badge").each((_, b) => {
    const t = clean($(b).text());
    if (t && !categories.includes(t)) categories.push(t);
  });

  const steamUrl =
    $(".steam-official-link[href]").first().attr("href") ||
    $('a[href*="store.steampowered.com/app/"]').first().attr("href") ||
    null;
  const appId = String(steamUrl || "").match(/\/app\/(\d+)/)?.[1] ?? null;

  const screenshots = [];
  $(".media-thumbnails img").each((_, img) => {
    const u = absoluteUrl($(img).attr("src") || $(img).attr("data-src"));
    if (u && !screenshots.includes(u)) screenshots.push(u);
  });

  const video = absoluteUrl(
    $("video[data-src]").first().attr("data-src") ||
      $("video[src]").first().attr("src"),
  );
  const videoPoster = absoluteUrl($(".video-poster").first().attr("src"));

  const downloadLinks = opts.withDownloadLinks
    ? [...new Set(html.match(/https?:\/\/pan\.(?:baidu|quark|uc|123|xunlei)[^\s"'<>]+/g) || [])]
    : null;

  return {
    id: null,
    cate: null,
    url: pageUrl,
    canonical,
    title,
    cover: absoluteUrl(favorite.attr("data-img")),
    categories,
    release: parseRelease($),
    specs: parseSpecs($),
    description: parseDescription($),
    sysreq: parseSysreq($),
    screenshots,
    video,
    video_poster: videoPoster,
    steam: { app_id: appId, url: steamUrl },
    ...(downloadLinks ? { download_links: downloadLinks } : {}),
  };
}
