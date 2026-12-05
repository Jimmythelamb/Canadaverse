// Netlify Function: TSX and S&P 500 quotes from Yahoo Finance (no API key).
// Yahoo does not send CORS headers, so this cannot be fetched from the browser.
// Crypto stays client-side via CoinGecko.

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

const SYMBOLS = [
  { id: "tsx", symbol: "^GSPTSE", label: "TSX", currency: "CAD" },
  { id: "spx", symbol: "^GSPC", label: "S&P 500", currency: "USD" },
];

const CACHE_MS = 2 * 60 * 1000;
let cache = { at: 0, body: null };

async function quote(entry) {
  const url =
    "https://query1.finance.yahoo.com/v8/finance/chart/" +
    encodeURIComponent(entry.symbol) +
    "?interval=1d&range=2d";
  const res = await fetch(url, {
    headers: { "User-Agent": UA, Accept: "application/json" },
  });
  if (!res.ok) throw new Error(entry.id + " " + res.status);
  const data = await res.json();
  const meta = data && data.chart && data.chart.result && data.chart.result[0] && data.chart.result[0].meta;
  if (!meta || typeof meta.regularMarketPrice !== "number") {
    throw new Error(entry.id + " no price");
  }
  const price = meta.regularMarketPrice;
  const prev = meta.chartPreviousClose || meta.previousClose;
  const change = typeof prev === "number" ? price - prev : null;
  const changePct =
    typeof prev === "number" && prev !== 0 ? (change / prev) * 100 : null;
  return {
    id: entry.id,
    label: entry.label,
    symbol: entry.symbol,
    currency: entry.currency,
    price,
    change,
    changePct,
    source: "Yahoo Finance",
  };
}

exports.handler = async () => {
  try {
    if (cache.body && Date.now() - cache.at < CACHE_MS) {
      return {
        statusCode: 200,
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "public, max-age=120",
        },
        body: cache.body,
      };
    }
    const results = await Promise.allSettled(SYMBOLS.map(quote));
    const items = [];
    const errors = [];
    results.forEach((r, i) => {
      if (r.status === "fulfilled") items.push(r.value);
      else errors.push(String(r.reason));
    });
    if (!items.length) throw new Error(errors.join("; ") || "no quotes");
    const body = JSON.stringify({
      items,
      errors: errors.length ? errors : undefined,
    });
    cache = { at: Date.now(), body };
    return {
      statusCode: 200,
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": "public, max-age=120",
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
