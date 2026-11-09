// Netlify Function: returns the 3 newest videos from Jimmy's YouTube channel.
// Uses the public channel page (no API key). Falls through to a 500 so the
// page keeps its three hardcoded backup videos when YouTube is unreachable.
const CHANNEL_HANDLE = "jameslamb5885";
const CHANNEL_ID = "UCluRGopUSriWobdaww5wuSg";

function parseVideos(html) {
  const m = html.match(/ytInitialData\s*=\s*(\{.+?\});\s*<\/script>/s);
  if (!m) return [];
  const data = JSON.parse(m[1]);
  const out = [];
  const walk = (o) => {
    if (!o || typeof o !== "object") return;
    if (Array.isArray(o)) {
      for (const v of o) walk(v);
      return;
    }
    if (o.lockupViewModel) {
      const lm = o.lockupViewModel;
      const id =
        lm.contentId ||
        lm.rendererContext?.commandContext?.onTap?.innertubeCommand?.watchEndpoint
          ?.videoId;
      const title =
        lm.metadata?.lockupMetadataViewModel?.title?.content ||
        lm.rendererContext?.accessibilityContext?.label;
      if (id && title) {
        const clean = String(title).replace(/\s+\d+\s+minutes?.*$/i, "").trim();
        out.push({ id, title: clean || title });
      }
    }
    if (o.videoRenderer) {
      const vr = o.videoRenderer;
      const id = vr.videoId;
      const t = vr.title || {};
      const title = t.simpleText || (t.runs || []).map((r) => r.text).join("");
      if (id && title) out.push({ id, title });
    }
    for (const v of Object.values(o)) walk(v);
  };
  walk(data);
  const seen = new Set();
  const unique = [];
  for (const v of out) {
    if (seen.has(v.id)) continue;
    seen.add(v.id);
    unique.push(v);
  }
  return unique.slice(0, 3);
}

exports.handler = async () => {
  const urls = [
    `https://www.youtube.com/@${CHANNEL_HANDLE}/videos`,
    `https://www.youtube.com/channel/${CHANNEL_ID}/videos`,
  ];
  try {
    let videos = [];
    let lastStatus = 0;
    for (const url of urls) {
      const res = await fetch(url, {
        headers: {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
          "Accept-Language": "en-US,en;q=0.9",
        },
      });
      lastStatus = res.status;
      if (!res.ok) continue;
      videos = parseVideos(await res.text());
      if (videos.length) break;
    }
    if (!videos.length) throw new Error("YouTube feed " + lastStatus);
    return {
      statusCode: 200,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "public, max-age=600",
      },
      body: JSON.stringify(videos),
    };
  } catch (e) {
    return { statusCode: 500, body: JSON.stringify({ error: e.message }) };
  }
};
