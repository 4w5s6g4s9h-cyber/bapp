const ALPHA_VANTAGE_ORIGIN = "https://www.alphavantage.co";
const ALPHA_VANTAGE_PATH = "/query";
const MAX_PROVIDER_RESPONSE_BYTES = 2_000_000;
const ALPHA_CACHE_SECONDS = 6 * 60 * 60;

interface AlphaVantageEnv {
  ALPHA_VANTAGE_API_KEY?: string;
}

function jsonResponse(payload: unknown, status = 200, extraHeaders: HeadersInit = {}): Response {
  return Response.json(payload, {
    status,
    headers: {
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function normalizedMarketIdentifier(value: string | null): string {
  const normalized = String(value || "").trim().toUpperCase();
  return /^[A-Z0-9.-]{1,32}$/.test(normalized) ? normalized : "";
}

function configuredApiKey(env?: AlphaVantageEnv): string {
  const apiKey = String(env?.ALPHA_VANTAGE_API_KEY || "").trim();
  return /^[A-Za-z0-9]{8,64}$/.test(apiKey) ? apiKey : "";
}

function defaultEdgeCache(): Cache | null {
  const storage = (globalThis as typeof globalThis & { caches?: CacheStorage & { default?: Cache } }).caches;
  return storage?.default || null;
}

function alphaCacheKey(request: Request, symbol: string): Request {
  const url = new URL("/__vermogen-cache/alpha-daily", request.url);
  url.searchParams.set("symbol", symbol);
  return new Request(url, { method: "GET" });
}

async function readCachedAlphaPayload(request: Request, symbol: string): Promise<unknown | null> {
  const cache = defaultEdgeCache();
  if (!cache) return null;
  try {
    const response = await cache.match(alphaCacheKey(request, symbol));
    return response ? await response.json() : null;
  } catch (error) {
    return null;
  }
}

async function cacheAlphaPayload(request: Request, symbol: string, payload: unknown): Promise<void> {
  const cache = defaultEdgeCache();
  if (!cache) return;
  try {
    await cache.put(alphaCacheKey(request, symbol), Response.json(payload, {
      headers: { "Cache-Control": `public, max-age=${ALPHA_CACHE_SECONDS}` },
    }));
  } catch (error) {
    // Providerdata blijft bruikbaar wanneer de edgecache tijdelijk faalt.
  }
}

/**
 * Geeft de geheime providersleutel uitsluitend aan de ingelogde privé-app.
 * Sites-toegangscontrole schermt de route af; no-store voorkomt caching.
 */
export function handleAlphaSessionRequest(request: Request, env?: AlphaVantageEnv): Response {
  if (request.method !== "GET") {
    return jsonResponse({ error: "Method Not Allowed" }, 405, { Allow: "GET" });
  }

  const apiKey = configuredApiKey(env);
  if (!apiKey) return jsonResponse({ error: "Koersroute is niet geconfigureerd." }, 503);

  return jsonResponse({ apiKey }, 200, {
    "Cache-Control": "private, no-store, max-age=0",
    Pragma: "no-cache",
    "X-Content-Type-Options": "nosniff",
  });
}

/**
 * Beperkte server-side Alpha Vantage-route. De runtime-secret wordt alleen
 * aan de provider toegevoegd en verschijnt nooit in clientcode of responses.
 */
export async function handleAlphaVantageRequest(request: Request, env?: AlphaVantageEnv): Promise<Response> {
  if (request.method !== "GET") {
    return jsonResponse({ error: "Method Not Allowed" }, 405, { Allow: "GET" });
  }

  const apiKey = configuredApiKey(env);
  if (!apiKey) {
    return jsonResponse({ error: "Koersroute is niet geconfigureerd." }, 503);
  }

  const requestUrl = new URL(request.url);
  const requestedFunction = String(requestUrl.searchParams.get("function") || "").toUpperCase();
  const upstream = new URL(ALPHA_VANTAGE_PATH, ALPHA_VANTAGE_ORIGIN);
  let dailySymbol = "";

  if (requestedFunction === "TIME_SERIES_DAILY") {
    const symbol = normalizedMarketIdentifier(requestUrl.searchParams.get("symbol"));
    if (!symbol) return jsonResponse({ error: "Ongeldig koersticker." }, 400);
    dailySymbol = symbol;
    upstream.searchParams.set("function", "TIME_SERIES_DAILY");
    upstream.searchParams.set("symbol", symbol);
    upstream.searchParams.set("outputsize", "compact");
  } else if (requestedFunction === "SYMBOL_SEARCH") {
    const keywords = normalizedMarketIdentifier(requestUrl.searchParams.get("keywords"));
    if (!keywords) return jsonResponse({ error: "Ongeldige zoekterm." }, 400);
    upstream.searchParams.set("function", "SYMBOL_SEARCH");
    upstream.searchParams.set("keywords", keywords);
  } else {
    return jsonResponse({ error: "Niet-ondersteunde koersopdracht." }, 400);
  }

  upstream.searchParams.set("apikey", apiKey);

  if (dailySymbol) {
    const cached = await readCachedAlphaPayload(request, dailySymbol);
    if (cached) return jsonResponse(cached);
  }

  try {
    const providerResponse = await fetch(upstream, {
      headers: { Accept: "application/json" },
      redirect: "error",
    });
    if (!providerResponse.ok) {
      return jsonResponse({ error: "Koersprovider tijdelijk niet beschikbaar." }, 502);
    }

    const declaredLength = Number(providerResponse.headers.get("content-length"));
    if (Number.isFinite(declaredLength) && declaredLength > MAX_PROVIDER_RESPONSE_BYTES) {
      return jsonResponse({ error: "Koersantwoord is te groot." }, 502);
    }

    const body = await providerResponse.text();
    if (new TextEncoder().encode(body).byteLength > MAX_PROVIDER_RESPONSE_BYTES) {
      return jsonResponse({ error: "Koersantwoord is te groot." }, 502);
    }

    const payload = JSON.parse(body) as Record<string, unknown>;
    const dailySeries = payload?.["Time Series (Daily)"];
    if (dailySymbol && dailySeries && typeof dailySeries === "object" && !Array.isArray(dailySeries)) {
      await cacheAlphaPayload(request, dailySymbol, payload);
    }
    return jsonResponse(payload);
  } catch (error) {
    return jsonResponse({ error: "Koersprovider tijdelijk niet bereikbaar." }, 502);
  }
}
