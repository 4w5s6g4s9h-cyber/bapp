const MAX_PROVIDER_RESPONSE_BYTES = 5 * 1024 * 1024;
const MAX_SHARED_REQUEST_BYTES = 256 * 1024;
const PROVIDER_TIMEOUT_MS = 8_000;
const PROVIDER_USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/136 Safari/537.36";
const MARKET_CACHE_SECONDS = 24 * 60 * 60;
const MAX_SHARED_POINTS = 2000;
const MAX_MARKET_AGE_MS = 20 * 365.25 * 24 * 60 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 2 * 24 * 60 * 60 * 1000;
const MAX_SHARED_QUOTE_AGE_MS = 4 * 24 * 60 * 60 * 1000;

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

function marketCacheKey(request: Request, symbol: string, quoteDate: string): Request {
  const url = new URL("/__vermogen-cache/market-chart", request.url);
  url.searchParams.set("symbol", symbol);
  url.searchParams.set("date", quoteDate);
  return new Request(url, { method: "GET" });
}

async function readCachedMarketPayload(request: Request, symbol: string): Promise<unknown | null> {
  const cache = defaultEdgeCache();
  if (!cache) return null;
  try {
    const today = new Date();
    const keys = Array.from({ length: 6 }, (_, daysAgo) => {
      const date = new Date(today);
      date.setUTCDate(date.getUTCDate() - daysAgo);
      return marketCacheKey(request, symbol, date.toISOString().slice(0, 10));
    });
    const responses = await Promise.all(keys.map(key => cache.match(key)));
    const payloads = (await Promise.all(responses.filter(Boolean).map(response => responseJSON(response!))))
      .filter(payload => payload && marketPayloadQuoteAt(payload) >= Date.now() - MAX_SHARED_QUOTE_AGE_MS)
      .sort((a, b) => marketPayloadQuoteAt(b) - marketPayloadQuoteAt(a));
    return payloads[0] || null;
  } catch (error) {
    return null;
  }
}

async function cacheMarketPayload(request: Request, symbol: string, payload: unknown): Promise<void> {
  const cache = defaultEdgeCache();
  if (!cache) return;
  try {
    const quoteAt = marketPayloadQuoteAt(payload) || Date.now();
    const quoteDate = new Date(quoteAt).toISOString().slice(0, 10);
    await cache.put(marketCacheKey(request, symbol, quoteDate), Response.json(payload, {
      headers: { "Cache-Control": `public, max-age=${MARKET_CACHE_SECONDS}` },
    }));
  } catch (error) {
    // Een cachefout mag een geldige providerresponse nooit blokkeren.
  }
}

type SharedMarketPayload = {
  symbol: string;
  currency: string;
  name: string;
  source: "alpha" | "yahoo" | "nasdaq";
  quoteAt: number;
  points: Array<readonly [number, number]>;
};

function cleanSharedName(value: unknown, fallback: string): string {
  const cleaned = String(value || "")
    .replace(/[<>\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return cleaned || fallback;
}

function parseSharedMarketPayload(raw: unknown, now = Date.now()): SharedMarketPayload | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const input = raw as Record<string, unknown>;
  const allowedKeys = new Set(["symbol", "currency", "name", "source", "quoteAt", "points"]);
  if (Object.keys(input).some(key => !allowedKeys.has(key))) return null;
  const symbol = normalizedSymbol(String(input.symbol || ""));
  const currency = String(input.currency || "").trim().toUpperCase();
  const source = String(input.source || "").trim().toLowerCase();
  const quoteAt = Number(input.quoteAt);
  const rawPoints = input.points;
  if (!symbol || !/^[A-Z]{3}$/.test(currency) || !["alpha", "yahoo", "nasdaq"].includes(source)) return null;
  if (!Number.isFinite(quoteAt) || quoteAt < now - MAX_SHARED_QUOTE_AGE_MS || quoteAt > now + MAX_FUTURE_SKEW_MS) return null;
  if (!Array.isArray(rawPoints) || !rawPoints.length || rawPoints.length > MAX_SHARED_POINTS) return null;

  const points: Array<readonly [number, number]> = [];
  let previousTimestamp = 0;
  for (const rawPoint of rawPoints) {
    if (!Array.isArray(rawPoint) || rawPoint.length !== 2) return null;
    const timestamp = Number(rawPoint[0]);
    const price = Number(rawPoint[1]);
    if (!Number.isFinite(timestamp) || timestamp <= previousTimestamp
      || timestamp < now - MAX_MARKET_AGE_MS || timestamp > now + MAX_FUTURE_SKEW_MS
      || !Number.isFinite(price) || price <= 0 || price >= 1e9) return null;
    points.push([Math.trunc(timestamp), price]);
    previousTimestamp = timestamp;
  }
  if (quoteAt < points[0][0] - MAX_FUTURE_SKEW_MS || quoteAt > points.at(-1)![0] + MAX_FUTURE_SKEW_MS) return null;
  return {
    symbol,
    currency,
    name: cleanSharedName(input.name, symbol),
    source: source as SharedMarketPayload["source"],
    quoteAt: Math.trunc(quoteAt),
    points,
  };
}

function sharedMarketChartPayload(input: SharedMarketPayload): unknown {
  const timestamps = input.points.map(point => Math.trunc(point[0] / 1000));
  const closes = input.points.map(point => point[1]);
  return {
    _vermogenSource: input.source,
    _vermogenSharedAt: Date.now(),
    chart: { result: [{
      timestamp: timestamps,
      indicators: { quote: [{ close: closes }] },
      meta: {
        currency: input.currency,
        symbol: input.symbol,
        shortName: input.name,
        regularMarketPrice: closes.at(-1),
        regularMarketTime: Math.trunc(input.quoteAt / 1000),
      },
    }] },
  };
}

function marketPayloadQuoteAt(payload: unknown): number {
  const value = Number((payload as { chart?: { result?: Array<{ meta?: { regularMarketTime?: unknown } }> } } | null)
    ?.chart?.result?.[0]?.meta?.regularMarketTime);
  return Number.isFinite(value) && value > 0 ? Math.trunc(value) * 1000 : 0;
}

async function storeSharedMarketPayload(request: Request): Promise<Response> {
  const requestUrl = new URL(request.url);
  if (request.headers.get("origin") !== requestUrl.origin) return jsonResponse({ error: "Origin geweigerd." }, 403);
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") || "")) {
    return jsonResponse({ error: "JSON vereist." }, 415);
  }
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_SHARED_REQUEST_BYTES) {
    return jsonResponse({ error: "Koersreeks te groot." }, 413);
  }
  const body = await request.text();
  if (!body || new TextEncoder().encode(body).byteLength > MAX_SHARED_REQUEST_BYTES) {
    return jsonResponse({ error: "Koersreeks te groot." }, 413);
  }
  let raw: unknown;
  try { raw = JSON.parse(body); }
  catch (error) { return jsonResponse({ error: "Ongeldige JSON." }, 400); }
  const input = parseSharedMarketPayload(raw);
  if (!input) return jsonResponse({ error: "Ongeldige koersreeks." }, 400);

  // Iedere bronkoersdag heeft een eigen immutable cachesleutel. Daardoor kan
  // een gelijktijdige oudere POST nooit de sleutel van een nieuwere dag raken.
  await cacheMarketPayload(request, input.symbol, sharedMarketChartPayload(input));
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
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
  if (request.method === "POST") return storeSharedMarketPayload(request);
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
