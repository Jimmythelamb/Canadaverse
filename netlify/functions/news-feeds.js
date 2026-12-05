// Netlify Function: compact headline cards for Canada-Verse news boxes.
// Fetches official RSS feeds server-side, returns JSON only (title, link,
// source, published, thumbnail URL). No article bodies. Thumbnails are
// hotlinked publisher URLs, never re-hosted.
//
// Image order: RSS enclosure / media:thumbnail / media:content / first
// <img> or image URL in the description; else the article's og:image
// fetched server-side and cached; else the page shows a branded placeholder.
//
// Verified 2026-12-05:
//   Rebel News: https://www.rebelnews.com/rss -> https://www.rebelnews.com/news.rss
//     (rarely has RSS images; og:image usually exists on the article page)
//   North Shore News (local): https://www.nsnews.com/rss/local-news
//     (enclosure + media:content on items checked)
//   Daily Hive Vancouver: https://dailyhive.com/feed/vancouver
//     (enclosure images on items checked)

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

const REBEL = {
  id: "rebel",
  name: "Rebel News",
  url: "https://www.rebelnews.com/news.rss",
  home: "https://www.rebelnews.com/",
};

const LOCAL = [
  {
    id: "nsnews",
    name: "North Shore News",
    url: "https://www.nsnews.com/rss/local-news",
    home: "https://www.nsnews.com/",
  },
  {
    id: "dailyhive",
    name: "Daily Hive",
    url: "https://dailyhive.com/feed/vancouver",
    home: "https://dailyhive.com/vancouver",
  },
];

const CACHE_MS = 5 * 60 * 1000;
const PER_BOX = 3; // 1 lead + 2 thumbnail rows (keeps three hero boxes compact)
let cache = { at: 0, body: null };
const ogCache = new Map(); // article url -> image url or "" if none

function decodeEntities(s) {
  return String(s || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) =>
      String.fromCharCode(parseInt(h, 16))
    )
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .trim();
}

function stripTags(s) {
  return decodeEntities(s).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

function tagText(block, tag) {
  const m = block.match(
    new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "i")
  );
  return m ? decodeEntities(m[1]) : "";
}

function attr(tag, name) {
  const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, "i"));
  return m ? decodeEntities(m[1]) : "";
}

function isImageUrl(url) {
  if (!url || !/^https?:\/\//i.test(url)) return false;
  if (/^https?:\/\/[^/]+\/?$/i.test(url)) return false;
  if (/\.(jpg|jpeg|png|webp|gif|avif)(\?|#|;|$)/i.test(url)) return true;
  if (/\/(images?|uploads|photos?|media|files|attachments|meta_images)\//i.test(url)) return true;
  if (/[?&]format=auto/i.test(url)) return true;
  return false;
}

function preferHttps(url) {
  return String(url || "").replace(/^http:\/\//i, "https://");
}

function thumbnailFromFeed(block) {
  const enc = block.match(/<enclosure\b[^>]*>/i);
  if (enc) {
    const type = attr(enc[0], "type");
    const url = attr(enc[0], "url");
    if (url && (!type || /image/i.test(type) || isImageUrl(url))) return preferHttps(url);
  }
  const media = block.match(/<media:(?:thumbnail|content)\b[^>]*>/gi) || [];
  for (const t of media) {
    const type = attr(t, "type");
    const medium = attr(t, "medium");
    const url = attr(t, "url");
    if (url && ((medium && /image/i.test(medium)) || !type || /image/i.test(type) || isImageUrl(url))) {
      return preferHttps(url);
    }
  }
  const desc = tagText(block, "description") || "";
  const img = desc.match(/<img\b[^>]*>/i);
  if (img) {
    const src = attr(img[0], "src") || attr(img[0], "data-src");
    if (isImageUrl(src)) return preferHttps(src);
  }
  const loose = desc.match(/https?:\/\/[^"'<\s]+(?:jpg|jpeg|png|webp|gif|avif)[^"'<\s]*/i);
  if (loose && isImageUrl(loose[0])) return preferHttps(loose[0]);
  return "";
}

function parseRss(xml, source) {
  const items = [];
  const re = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let m;
  while ((m = re.exec(xml))) {
    const block = m[1];
    const title = stripTags(tagText(block, "title"));
    let url = stripTags(tagText(block, "link"));
    if (!url) {
      const guid = tagText(block, "guid");
      if (/^https?:/i.test(guid)) url = stripTags(guid);
    }
    if (!title || !url || !/^https?:/i.test(url)) continue;
    url = preferHttps(url);
    const published = tagText(block, "pubDate") || tagText(block, "dc:date");
    const thumb = thumbnailFromFeed(block);
    items.push({
      title,
      url,
      source: source.name,
      sourceId: source.id,
      published,
      publishedAt: Date.parse(published) || 0,
      thumbnail: thumb || undefined,
      imageFrom: thumb ? "feed" : undefined,
    });
  }
  return items;
}

async function fetchFeed(source) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(source.url, {
      signal: ctrl.signal,
      headers: {
        "User-Agent": UA,
        Accept: "application/rss+xml, application/xml, text/xml, */*",
      },
      redirect: "follow",
    });
    if (!res.ok) throw new Error(source.id + " " + res.status);
    const xml = await res.text();
    if (!/<item\b/i.test(xml)) throw new Error(source.id + " no items");
    return parseRss(xml, source);
  } finally {
    clearTimeout(t);
  }
}

function metaContent(html, prop) {
  const re = new RegExp(
    `<meta\\b[^>]*(?:property|name)\\s*=\\s*["']${prop}["'][^>]*>`,
    "gi"
  );
  let m;
  while ((m = re.exec(html))) {
    const c = attr(m[0], "content");
    if (isImageUrl(c)) return preferHttps(c);
  }
  const re2 = new RegExp(
    `<meta\\b[^>]*content\\s*=\\s*["']([^"']+)["'][^>]*(?:property|name)\\s*=\\s*["']${prop}["'][^>]*>`,
    "gi"
  );
  while ((m = re2.exec(html))) {
    const c = decodeEntities(m[1]);
    if (isImageUrl(c)) return preferHttps(c);
  }
  return "";
}

async function fetchOgImage(articleUrl) {
  if (ogCache.has(articleUrl)) return ogCache.get(articleUrl);
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 6000);
  try {
    const res = await fetch(articleUrl, {
      signal: ctrl.signal,
      headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml" },
      redirect: "follow",
    });
    if (!res.ok) {
      ogCache.set(articleUrl, "");
      return "";
    }
    const html = await res.text();
    const img =
      metaContent(html, "og:image") ||
      metaContent(html, "og:image:secure_url") ||
      metaContent(html, "twitter:image") ||
      metaContent(html, "twitter:image:src") ||
      "";
    ogCache.set(articleUrl, img);
    return img;
  } catch {
    ogCache.set(articleUrl, "");
    return "";
  } finally {
    clearTimeout(t);
  }
}

async function fillMissingImages(items) {
  const missing = items.filter((it) => !it.thumbnail);
  if (!missing.length) return items;
  await Promise.all(
    missing.map(async (it) => {
      const img = await fetchOgImage(it.url);
      if (img) {
        it.thumbnail = img;
        it.imageFrom = "og";
      }
    })
  );
  return items;
}

function uniq(items) {
  const seen = new Set();
  const out = [];
  for (const it of items) {
    let key;
    try {
      const u = new URL(it.url);
      key = u.hostname.replace(/^www\./, "") + u.pathname.replace(/\/$/, "");
    } catch {
      key = it.title.toLowerCase();
    }
    const titleKey = it.title.toLowerCase().replace(/\W+/g, "");
    if (seen.has(key) || seen.has(titleKey)) continue;
    seen.add(key);
    seen.add(titleKey);
    out.push(it);
  }
  return out;
}

function slim(items, n) {
  return items.slice(0, n).map((it) => {
    const row = {
      title: it.title,
      url: it.url,
      source: it.source,
      published: it.published,
    };
    if (it.thumbnail) row.thumbnail = it.thumbnail;
    if (it.imageFrom) row.imageFrom = it.imageFrom;
    return row;
  });
}

function tally(items) {
  const out = { feed: 0, og: 0, none: 0 };
  for (const it of items) {
    if (it.imageFrom === "feed") out.feed += 1;
    else if (it.imageFrom === "og") out.og += 1;
    else out.none += 1;
  }
  return out;
}

async function build() {
  const results = await Promise.allSettled([
    fetchFeed(REBEL),
    ...LOCAL.map(fetchFeed),
  ]);
  const rebelItems = results[0].status === "fulfilled" ? results[0].value : [];
  const localBatches = [];
  const usedSources = [];
  const errors = [];
  if (results[0].status === "rejected") errors.push(String(results[0].reason));
  LOCAL.forEach((src, i) => {
    const r = results[i + 1];
    if (r.status === "fulfilled") {
      localBatches.push(r.value);
      usedSources.push({ name: src.name, home: src.home });
    } else {
      errors.push(String(r.reason));
    }
  });
  const localByName = {};
  usedSources.forEach((src, i) => {
    localByName[src.name] = uniq(localBatches[i]);
  });
  const nsItems = localByName["North Shore News"] || [];
  const hiveItems = localByName["Daily Hive"] || [];
  const rebelPicked = uniq(rebelItems).slice(0, PER_BOX);
  const nsPicked = nsItems.slice(0, PER_BOX);
  const hivePicked = hiveItems.slice(0, PER_BOX);
  await Promise.all([
    fillMissingImages(rebelPicked),
    fillMissingImages(nsPicked),
    fillMissingImages(hivePicked),
  ]);
  const rebel = slim(rebelPicked, PER_BOX);
  const nsnews = slim(nsPicked, PER_BOX);
  const dailyhive = slim(hivePicked, PER_BOX);
  return {
    rebel,
    nsnews,
    dailyhive,
    rebelHome: REBEL.home,
    nsHome: "https://www.nsnews.com/",
    hiveHome: "https://dailyhive.com/vancouver",
    imageReport: {
      rebel: tally(rebel),
      nsnews: tally(nsnews),
      dailyhive: tally(dailyhive),
    },
    errors: errors.length ? errors : undefined,
  };
}

exports.handler = async () => {
  try {
    if (cache.body && Date.now() - cache.at < CACHE_MS) {
      return {
        statusCode: 200,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "public, max-age=300",
        },
        body: cache.body,
      };
    }
    const data = await build();
    if (!data.rebel.length && !data.nsnews.length && !data.dailyhive.length) {
      throw new Error((data.errors || []).join("; ") || "no headlines");
    }
    const body = JSON.stringify(data);
    cache = { at: Date.now(), body };
    return {
      statusCode: 200,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "public, max-age=300",
      },
      body,
    };
  } catch (e) {
    return {
      statusCode: 500,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ error: e.message }),
    };
  }
};
