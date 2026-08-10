/** Cloudflare Worker entry point voor de Sites-build. */
import { handleImageOptimization, DEFAULT_DEVICE_SIZES, DEFAULT_IMAGE_SIZES } from "vinext/server/image-optimization";
import handler from "vinext/server/app-router-entry";
import { SECURITY_HEADERS } from "../scripts/sites-security-headers.mjs";
import { handleAlphaSessionRequest, handleAlphaVantageRequest } from "./alpha-vantage";
import { handleMarketChartRequest } from "./market-chart";
import {
  handlePortfolioRequest,
  handleSitesPortfolioAuthorizationRequest,
  handleSitesPortfolioRequest,
  SITES_PORTFOLIO_SYNC_HOSTNAME,
  type PortfolioEnv,
} from "./portfolio";
import { getTrackerAssetResponse } from "./tracker-assets";

interface Env extends PortfolioEnv {
  ASSETS: Fetcher;
  ALPHA_VANTAGE_API_KEY?: string;
  IMAGES: {
    input(stream: ReadableStream): {
      transform(options: Record<string, unknown>): {
        output(options: { format: string; quality: number }): Promise<{ response(): Response }>;
      };
    };
  };
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
}

function hardenResponse(request: Request, response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);
  // De aparte synchronisatie-host geeft uitsluitend aan de vaste private
  // Sites-origin een CORS-response. CORP moet die expliciet toegestane fetch
  // niet alsnog blokkeren; andere responses behouden het same-origin-beleid.
  if (headers.has("Access-Control-Allow-Origin")) headers.set("Cross-Origin-Resource-Policy", "cross-origin");

  const contentType = headers.get("Content-Type") || "";
  if (request.mode === "navigate" || contentType.includes("text/html")) {
    headers.set("Cache-Control", "no-store");
  } else {
    const url = new URL(request.url);
    if (url.pathname.endsWith("/sw.js") || url.pathname.endsWith("/manifest.webmanifest")) {
      headers.set("Cache-Control", "no-cache");
    } else if (url.searchParams.has("v") && /\.(?:css|js)$/.test(url.pathname)) {
      headers.set("Cache-Control", "public, max-age=31536000, immutable");
    }
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

const worker = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    // Deze hostname is bewust geen app-shell: alleen een met een opaque
    // apparaatkoppeling geauthenticeerde synchronisatie-aanroep is bereikbaar.
    if (url.hostname === SITES_PORTFOLIO_SYNC_HOSTNAME) {
      if (url.pathname === "/api/portfolio/sites") {
        return hardenResponse(request, await handleSitesPortfolioRequest(request, env));
      }
      return hardenResponse(request, new Response("Niet gevonden.", {
        status: 404,
        headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
      }));
    }

    if (url.pathname === "/" || url.pathname === "/tracker") {
      return hardenResponse(request, Response.redirect(new URL("/tracker/", request.url), 307));
    }

    if (url.pathname === "/api/alpha-vantage") {
      return hardenResponse(request, await handleAlphaVantageRequest(request, env));
    }

    if (url.pathname === "/api/alpha-session") {
      return hardenResponse(request, handleAlphaSessionRequest(request, env));
    }

    if (url.pathname === "/api/market-chart") {
      return hardenResponse(request, await handleMarketChartRequest(request));
    }

    if (url.pathname === "/api/portfolio") {
      return hardenResponse(request, await handlePortfolioRequest(request, env));
    }

    if (url.pathname === "/api/portfolio/sites-authorize") {
      return hardenResponse(request, await handleSitesPortfolioAuthorizationRequest(request, env));
    }

    if (url.pathname.startsWith("/tracker/")) {
      return hardenResponse(request, getTrackerAssetResponse(url.pathname, request.method));
    }

    if (url.pathname === "/_vinext/image") {
      const allowedWidths = [...DEFAULT_DEVICE_SIZES, ...DEFAULT_IMAGE_SIZES];
      const response = await handleImageOptimization(request, {
        fetchAsset: (assetPath) => env.ASSETS.fetch(new Request(new URL(assetPath, request.url))),
        transformImage: async (body, { width, format, quality }) => {
          const result = await env.IMAGES.input(body).transform(width > 0 ? { width } : {}).output({ format, quality });
          return result.response();
        },
      }, allowedWidths);
      return hardenResponse(request, response);
    }

    return hardenResponse(request, await handler.fetch(request, env, ctx));
  },
};

export default worker;
