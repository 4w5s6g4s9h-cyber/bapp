/**
 * Minimale, zelfstandige validatie van Cloudflare Access-JWT's.
 *
 * Access staat al vóór de Worker, maar de portfolio-API valideert het token
 * opnieuw. Daardoor kan een gefingeerde header nooit als identiteit dienen als
 * de route of infrastructuur later verandert.
 */

export interface CloudflareAccessEnv {
  CLOUDFLARE_ACCESS_TEAM_DOMAIN?: string;
  CLOUDFLARE_ACCESS_AUD?: string;
}

export interface CloudflareAccessIdentity {
  subject: string;
  email: string;
}

type JwtRecord = Record<string, unknown>;
type CachedJwks = { cacheKey: string; expiresAt: number; keys: JsonWebKey[] };

// Dit zijn openbare Access-configuratiewaarden, geen geheimen. Omgevingswaarden
// mogen ze overschrijven wanneer de Access-app ooit opnieuw wordt aangemaakt.
const DEFAULT_TEAM_DOMAIN = "https://red-rain-f633.cloudflareaccess.com";
const DEFAULT_AUDIENCE = "2753ea6ecb9de55b49714f40bf679b3387f6634221c27b9d469b36b92aac65c7";
const JWK_CACHE_TTL_MS = 30 * 60 * 1000;
const CLOCK_SKEW_SECONDS = 30;

let cachedJwks: CachedJwks | null = null;

function accessResponse(message: string, status = 403): Response {
  return Response.json({ error: message }, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function safeTeamDomain(value: unknown): string {
  const candidate = String(value || DEFAULT_TEAM_DOMAIN).trim().replace(/\/$/, "");
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:" || parsed.pathname !== "/" || parsed.search || parsed.hash
      || !parsed.hostname.endsWith(".cloudflareaccess.com")) return "";
    return parsed.origin;
  } catch {
    return "";
  }
}

function safeAudience(value: unknown): string {
  const audience = String(value || DEFAULT_AUDIENCE).trim();
  return /^[a-f0-9]{32,128}$/i.test(audience) ? audience : "";
}

function base64UrlBytes(segment: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) return null;
  const padded = segment.replace(/-/g, "+").replace(/_/g, "/")
    + "=".repeat((4 - segment.length % 4) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
    return bytes;
  } catch {
    return null;
  }
}

function parseJwtRecord(segment: string): JwtRecord | null {
  const bytes = base64UrlBytes(segment);
  if (!bytes) return null;
  try {
    const value = JSON.parse(new TextDecoder().decode(bytes));
    return value && typeof value === "object" && !Array.isArray(value) ? value as JwtRecord : null;
  } catch {
    return null;
  }
}

function validClaimString(value: unknown, maxLength = 256): string {
  const text = typeof value === "string" ? value.trim() : "";
  return text && text.length <= maxLength && !/[\u0000-\u001F\u007F]/.test(text) ? text : "";
}

function audienceMatches(value: unknown, expected: string): boolean {
  return typeof value === "string"
    ? value === expected
    : Array.isArray(value) && value.some(item => item === expected);
}

async function accessJwks(teamDomain: string, requestedKid = ''): Promise<JsonWebKey[] | null> {
  const cacheKey = `${teamDomain}/cdn-cgi/access/certs`;
  const cachedHasRequestedKey = !requestedKid || cachedJwks?.keys.some(key => key.kid === requestedKid);
  if (cachedJwks?.cacheKey === cacheKey && cachedJwks.expiresAt > Date.now() && cachedHasRequestedKey) {
    return cachedJwks.keys;
  }
  try {
    const response = await fetch(cacheKey, { headers: { Accept: "application/json" }, redirect: "error" });
    if (!response.ok) return null;
    const payload = await response.json() as { keys?: unknown };
    const keys = Array.isArray(payload?.keys)
      ? payload.keys.filter(key => key && typeof key === "object" && !Array.isArray(key)) as JsonWebKey[]
      : [];
    if (!keys.length) return null;
    cachedJwks = { cacheKey, expiresAt: Date.now() + JWK_CACHE_TTL_MS, keys };
    return keys;
  } catch {
    return null;
  }
}

/**
 * Geeft uitsluitend een gevalideerde Access-identiteit terug. De foutresponse
 * bevat bewust geen token- of claimdetails.
 */
export async function requireCloudflareAccess(
  request: Request,
  env: CloudflareAccessEnv,
): Promise<CloudflareAccessIdentity | Response> {
  const token = String(request.headers.get("cf-access-jwt-assertion") || "").trim();
  if (!token) return accessResponse("Aanmelden via Cloudflare Access is vereist.", 401);

  const parts = token.split(".");
  if (parts.length !== 3) return accessResponse("Toegangstoken is ongeldig.");
  const header = parseJwtRecord(parts[0]);
  const payload = parseJwtRecord(parts[1]);
  const signature = base64UrlBytes(parts[2]);
  if (!header || !payload || !signature || header.alg !== "RS256") return accessResponse("Toegangstoken is ongeldig.");

  const kid = validClaimString(header.kid, 128);
  const teamDomain = safeTeamDomain(env.CLOUDFLARE_ACCESS_TEAM_DOMAIN);
  const audience = safeAudience(env.CLOUDFLARE_ACCESS_AUD);
  if (!kid || !teamDomain || !audience) return accessResponse("Toegangscontrole is niet geconfigureerd.", 503);

  const now = Math.floor(Date.now() / 1000);
  const expiresAt = Number(payload.exp);
  const notBefore = payload.nbf === undefined ? 0 : Number(payload.nbf);
  if (!Number.isFinite(expiresAt) || expiresAt <= now - CLOCK_SKEW_SECONDS
    || !Number.isFinite(notBefore) || notBefore > now + CLOCK_SKEW_SECONDS
    || payload.iss !== teamDomain || !audienceMatches(payload.aud, audience)) {
    return accessResponse("Toegangstoken is ongeldig.");
  }

  // Bij keyrotatie kan een geldig nieuw `kid` arriveren voordat de korte
  // JWKS-cache verloopt. Dan wordt éénmaal opnieuw opgehaald in plaats van
  // de gebruiker tot dertig minuten ten onrechte te weigeren.
  const keys = await accessJwks(teamDomain, kid);
  const jwk = keys?.find(key => key.kid === kid && key.kty === "RSA" && key.use !== "enc" && (!key.alg || key.alg === "RS256"));
  if (!jwk) return accessResponse("Toegangstoken is ongeldig.");

  try {
    const key = await crypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    const valid = await crypto.subtle.verify(
      { name: "RSASSA-PKCS1-v1_5" },
      key,
      signature,
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
    );
    if (!valid) return accessResponse("Toegangstoken is ongeldig.");
  } catch {
    return accessResponse("Toegangstoken is ongeldig.");
  }

  const subject = validClaimString(payload.sub);
  const email = validClaimString(payload.email);
  if (!subject || !email) return accessResponse("Toegangstoken bevat geen bruikbare identiteit.");
  return { subject, email };
}

/** Alleen voor geïsoleerde unit-tests; niet aangeroepen door de runtime. */
export function resetCloudflareAccessCacheForTests(): void {
  cachedJwks = null;
}
