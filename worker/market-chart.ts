const MAX_PROVIDER_RESPONSE_BYTES = 5 * 1024 * 1024;
const PROVIDER_TIMEOUT_MS = 8_000;
const PROVIDER_USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/136 Safari/537.36";
const MARKET_CACHE_SECONDS = 6 * 60 * 60;

function jsonResponse(payload: unknown, status = 200): Response {
  return Response.json(payload, { status, headers: { "Cache-Control": "no-store" } });
}

function normalizedSymbol(value: string | null): string {
  const normalized = String(value || "").trim().toUpperCase();
  return /^[A-Z0-9.-]{1,32}$/.test(normalized) ? normalized : "";
}

async function responseJSON(response: Response): Promise<unknown | null> {
  const declaredLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_PROVIDER_RESPONSE_BYTES) return null;
  const body = await response.text();
  if (!body || new TextEncoder().encode(body).byteLength > MAX_PROVIDER_RESPONSE_BYTES) return null;
  try { return JSON.parse(body); }
  catch (error) { return null; }
}

async function fetchWithTimeout(url: URL, headers: HeadersInit): Promise<Response | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);
  try {
    return await fetch(url, { signal: controller.signal, redirect: "error", headers });
  } catch (error) {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchYahooChart(symbol: string): Promise<unknown | null> {
  const attempts = ["query1.finance.yahoo.com", "query2.finance.yahoo.com"].map(async host => {
    const url = new URL(`https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}`);
    url.searchParams.set("range", "3y");
    url.searchParams.set("interval", "1d");
    const response = await fetchWithTimeout(url, { Accept: "application/json", "User-Agent": PROVIDER_USER_AGENT });
    if (!response?.ok) return null;
    const payload = await responseJSON(response);
    const result = (payload as { chart?: { result?: unknown[] } } | null)?.chart?.result;
    return Array.isArray(result) && result.length ? payload : null;
  });
  const results = await Promise.all(attempts);
  return results.find(result => result !== null) || null;
}

/**
 * Yahoo's compacte Spark-route gebruikt dezelfde dagdata als Chart, maar is
 * minder gevoelig voor de providerblokkade die Chart vanaf Cloudflare raakt.
 */
async function fetchYahooSpark(symbol: string): Promise<unknown | null> {
  const url = new URL("https://query1.finance.yahoo.com/v7/finance/spark");
  url.searchParams.set("symbols", symbol);
  url.searchParams.set("range", "3y");
  url.searchParams.set("interval", "1d");
  const response = await fetchWithTimeout(url, {
    Accept: "application/json",
    "Accept-Language": "en-US,en;q=0.9",
    "User-Agent": PROVIDER_USER_AGENT,
  });
  if (!response?.ok) return null;
  const payload = await responseJSON(response) as {
    spark?: { result?: Array<{ symbol?: string; response?: unknown[] }> };
  } | null;
  const match = payload?.spark?.result?.find(item => normalizedSymbol(item?.symbol || "") === symbol);
  const chart = Array.isArray(match?.response) ? match.response[0] : null;
  const timestamps = (chart as { timestamp?: unknown[] } | null)?.timestamp;
  const closes = (chart as { indicators?: { quote?: Array<{ close?: unknown[] }> } } | null)
    ?.indicators?.quote?.[0]?.close;
  if (!Array.isArray(timestamps) || !timestamps.length || !Array.isArray(closes) || timestamps.length !== closes.length) {
    return null;
  }
  return { _vermogenSource: "yahoo", chart: { result: [chart] } };
}

function defaultEdgeCache(): Cache | null {
  const storage = (globalThis as typeof globalThis & { caches?: CacheStorage & { default?: Cache } }).caches;
  return storage?.default || null;
}

function marketCacheKey(request: Request, symbol: string): Request {
  const url = new URL("/__vermogen-cache/market-chart", request.url);
  url.searchParams.set("symbol", symbol);
  return new Request(url, { method: "GET" });
}

async function readCachedMarketPayload(request: Request, symbol: string): Promise<unknown | null> {
  const cache = defaultEdgeCache();
  if (!cache) return null;
  try {
    const response = await cache.match(marketCacheKey(request, symbol));
    return response ? await responseJSON(response) : null;
  } catch (error) {
    return null;
  }
}

async function cacheMarketPayload(request: Request, symbol: string, payload: unknown): Promise<void> {
  const cache = defaultEdgeCache();
  if (!cache) return;
  try {
    await cache.put(marketCacheKey(request, symbol), Response.json(payload, {
      headers: { "Cache-Control": `public, max-age=${MARKET_CACHE_SECONDS}` },
    }));
  } catch (error) {
    // Een cachefout mag een geldige providerresponse nooit blokkeren.
  }
}

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function nasdaqNumber(value: unknown): number | null {
  const number = Number(String(value || "").replace(/[$,\s]/g, ""));
  return Number.isFinite(number) && number > 0 && number < 1e9 ? number : null;
}

async function fetchNasdaqChart(symbol: string): Promise<unknown | null> {
  if (symbol.includes(".")) return null;
  const today = new Date();
  const from = new Date(today);
  from.setUTCFullYear(from.getUTCFullYear() - 3);
  const url = new URL(`https://api.nasdaq.com/api/quote/${encodeURIComponent(symbol)}/historical`);
  url.searchParams.set("assetclass", "stocks");
  url.searchParams.set("fromdate", isoDate(from));
  url.searchParams.set("todate", isoDate(today));
  url.searchParams.set("limit", "2000");
  const response = await fetchWithTimeout(url, {
    Accept: "application/json, text/plain, */*",
    "Accept-Language": "en-US,en;q=0.9",
    Origin: "https://www.nasdaq.com",
    Referer: "https://www.nasdaq.com/",
    "User-Agent": PROVIDER_USER_AGENT,
  });
  if (!response?.ok) return null;
  const payload = await responseJSON(response) as {
    status?: { rCode?: number };
    data?: { symbol?: string; tradesTable?: { rows?: Array<{ date?: string; close?: unknown }> } };
  } | null;
  if (payload?.status?.rCode !== 200) return null;
  const rows = payload?.data?.tradesTable?.rows;
  if (!Array.isArray(rows) || !rows.length || rows.length > 2000) return null;
  const points = rows.map(row => {
    const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(row?.date || ""));
    const close = nasdaqNumber(row?.close);
    if (!match || close === null) return null;
    const timestamp = Date.UTC(Number(match[3]), Number(match[1]) - 1, Number(match[2]), 12) / 1000;
    return Number.isFinite(timestamp) ? [timestamp, close] as const : null;
  }).filter((point): point is readonly [number, number] => point !== null).sort((a, b) => a[0] - b[0]);
  if (!points.length) return null;
  return {
    _vermogenSource: "nasdaq",
    chart: { result: [{
      timestamp: points.map(point => point[0]),
      indicators: { quote: [{ close: points.map(point => point[1]) }] },
      meta: {
        currency: "USD",
        symbol,
        shortName: String(payload?.data?.symbol || symbol),
        regularMarketPrice: points.at(-1)?.[1],
        regularMarketTime: points.at(-1)?.[0],
      },
    }] },
  };
}

/** Server-side Yahoo/Nasdaq-brug voor de private productie-app. */
export async function handleMarketChartRequest(request: Request): Promise<Response> {
  if (request.method !== "GET") return jsonResponse({ error: "Method Not Allowed" }, 405);
  const symbol = normalizedSymbol(new URL(request.url).searchParams.get("symbol"));
  if (!symbol) return jsonResponse({ error: "Ongeldig koersticker." }, 400);

  const cached = await readCachedMarketPayload(request, symbol);
  if (cached) return jsonResponse(cached, 200);

  const spark = await fetchYahooSpark(symbol);
  if (spark) {
    await cacheMarketPayload(request, symbol, spark);
    return jsonResponse(spark);
  }

  const [yahoo, nasdaq] = await Promise.all([fetchYahooChart(symbol), fetchNasdaqChart(symbol)]);
  const result = yahoo || nasdaq;
  if (result) {
    await cacheMarketPayload(request, symbol, result);
    return jsonResponse(result);
  }
  return jsonResponse({ error: "Koersproviders tijdelijk niet beschikbaar." }, 502);
}
