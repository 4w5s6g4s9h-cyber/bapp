const ALPHA_VANTAGE_ORIGIN = "https://www.alphavantage.co";
const ALPHA_VANTAGE_PATH = "/query";
const MAX_PROVIDER_RESPONSE_BYTES = 2_000_000;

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

  if (requestedFunction === "TIME_SERIES_DAILY") {
    const symbol = normalizedMarketIdentifier(requestUrl.searchParams.get("symbol"));
    if (!symbol) return jsonResponse({ error: "Ongeldig koersticker." }, 400);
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

    return jsonResponse(JSON.parse(body));
  } catch (error) {
    return jsonResponse({ error: "Koersprovider tijdelijk niet bereikbaar." }, 502);
  }
}
