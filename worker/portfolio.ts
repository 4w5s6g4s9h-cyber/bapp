import { requireCloudflareAccess, type CloudflareAccessEnv, type CloudflareAccessIdentity } from "./access.ts";

// Cloudflare D1 begrenst één tabelrij op 2 MB. Houd ruimte voor de overige
// kolommen en de SQL-laag, zodat een geaccepteerde backup ook echt atomair
// kan worden opgeslagen.
const MAX_PORTFOLIO_BYTES = 1_750_000;
const MAX_SITES_REQUEST_BYTES = MAX_PORTFOLIO_BYTES + 1_024;
const MAX_TRANSACTIONS = 25_000;
const MAX_ASSETS = 250;
const MAX_HISTORY_VERSIONS = 20;
const BACKUP_SCHEMA_VERSION = 4;
const SITES_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const SITES_TOKEN_HEX_LENGTH = 64;

export const SITES_PORTFOLIO_ORIGIN = "https://vermogen-tracker.stephan3007.chatgpt.site";
export const SITES_PORTFOLIO_SYNC_ORIGIN = "https://sync.bapp.grandcappu.com";
export const SITES_PORTFOLIO_SYNC_HOSTNAME = "sync.bapp.grandcappu.com";

type QueryResult = { success?: boolean; meta?: { changes?: number } };
type Query = {
  first<T = unknown>(): Promise<T | null>;
  run(): Promise<QueryResult>;
};

export interface PortfolioDatabase {
  prepare(statement: string): { bind(...values: unknown[]): Query };
}

export interface PortfolioEnv extends CloudflareAccessEnv {
  PORTFOLIO_DB?: PortfolioDatabase;
}

type StoredPortfolio = {
  schema_version: number;
  revision: number;
  payload_json: string;
  payload_hash: string;
  updated_at: string;
};

type SavedPortfolio = Pick<StoredPortfolio, "revision" | "payload_hash" | "updated_at">;
type StoredSitesToken = { owner_id: string; expires_at: string };
type PortfolioWrite = { baseRevision: number; portfolio: Record<string, unknown>; force: boolean };
type SitesRead = { action: "read"; token: string };
type SitesWrite = { action: "write"; token: string } & PortfolioWrite;
type SitesRequest = SitesRead | SitesWrite;

type Authenticator = (request: Request, env: CloudflareAccessEnv) => Promise<CloudflareAccessIdentity | Response>;

function jsonResponse(payload: unknown, status = 200, headers: HeadersInit = {}): Response {
  return Response.json(payload, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
      "Pragma": "no-cache",
      "X-Content-Type-Options": "nosniff",
      ...headers,
    },
  });
}

/** Deze publieke synchronisatieroute accepteert alleen de private Sites-origin. */
function withSitesPortfolioCors(request: Request, response: Response): Response {
  if (request.headers.get("origin") !== SITES_PORTFOLIO_ORIGIN) return response;
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", SITES_PORTFOLIO_ORIGIN);
  const vary = headers.get("Vary");
  headers.set("Vary", vary ? `${vary}, Origin` : "Origin");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function plainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function normalizedAssetId(value: unknown): string {
  const id = typeof value === "string" ? value.trim().toUpperCase() : "";
  return /^[A-Z0-9.-]{1,12}$/.test(id) && !["__PROTO__", "PROTOTYPE", "CONSTRUCTOR"].includes(id) ? id : "";
}

function validText(value: unknown, maximum: number): boolean {
  return typeof value === "string" && value.length <= maximum && !/[\u0000-\u001F\u007F]/.test(value);
}

function isFiniteRevision(value: unknown): value is number {
  return Number.isInteger(value) && Number(value) >= 0 && Number(value) < 2_000_000_000;
}

function expectedKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every(key => allowed.includes(key));
}

function validateTransactions(value: unknown): boolean {
  if (!Array.isArray(value) || value.length > MAX_TRANSACTIONS) return false;
  const identifiers = new Set<string>();
  for (const transaction of value) {
    if (!plainObject(transaction) || !validText(transaction.id, 100) || identifiers.has(transaction.id)) return false;
    identifiers.add(transaction.id);
    if (!validText(transaction.type, 20) || !validText(transaction.date, 40)
      || !Number.isFinite(new Date(transaction.date).getTime())) return false;
    if (transaction.asset !== undefined && !normalizedAssetId(transaction.asset)) return false;
    if (transaction.note !== undefined && !validText(transaction.note, 160)) return false;
    if (transaction.source !== undefined && !validText(transaction.source, 40)) return false;
  }
  return true;
}

function validateAssetCollection(value: unknown): boolean {
  if (!Array.isArray(value) || value.length > MAX_ASSETS) return false;
  const identifiers = new Set<string>();
  for (const asset of value) {
    if (!plainObject(asset)) return false;
    const id = normalizedAssetId(asset.id);
    if (!id || identifiers.has(id) || !validText(asset.name, 160)) return false;
    identifiers.add(id);
  }
  return true;
}

function validateObjectMap(value: unknown, limit = MAX_ASSETS): boolean {
  if (!plainObject(value) || Object.keys(value).length > limit) return false;
  return Object.keys(value).every(normalizedAssetId);
}

/**
 * De server accepteert uitsluitend de bestaande volledige Bapp-backup. De
 * client kan dus geen losse, onbekende velden of onbegrensde objecten opslaan.
 */
export function validatePortfolioBackup(value: unknown): value is Record<string, unknown> {
  if (!plainObject(value) || !expectedKeys(value, ["schemaVersion", "meta", "state"])) return false;
  if (value.schemaVersion !== BACKUP_SCHEMA_VERSION || !plainObject(value.meta) || !plainObject(value.state)) return false;
  if (value.meta.kind !== "vermogen-backup" || !validText(value.meta.app, 40)) return false;

  const state = value.state;
  const required = [
    "transactions", "assets", "market", "watchlist", "alerts", "dcaPlans", "watchAssets",
    "liveHistory", "yahooMap", "reconciliation", "targetAllocations",
  ];
  if (!required.every(key => key in state) || !expectedKeys(state, required)) return false;
  if (!validateTransactions(state.transactions) || !validateAssetCollection(state.assets)) return false;
  if (!validateObjectMap(state.market) || !validateObjectMap(state.liveHistory) || !validateObjectMap(state.yahooMap)) return false;
  if (!validateObjectMap(state.targetAllocations, MAX_ASSETS + 1)) return false;
  for (const key of ["watchlist", "alerts", "dcaPlans", "watchAssets"] as const) {
    if (!Array.isArray(state[key]) || state[key].length > MAX_TRANSACTIONS) return false;
  }
  return state.reconciliation === null || plainObject(state.reconciliation);
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function randomSitesToken(): string {
  const bytes = new Uint8Array(SITES_TOKEN_HEX_LENGTH / 2);
  crypto.getRandomValues(bytes);
  return [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function validSitesToken(value: unknown): value is string {
  return typeof value === "string" && new RegExp(`^[a-f0-9]{${SITES_TOKEN_HEX_LENGTH}}$`, "i").test(value);
}

function sitesAuthorizationTarget(request: Request): URL | null {
  const returnTo = new URL(request.url).searchParams.get("return_to") || `${SITES_PORTFOLIO_ORIGIN}/tracker/`;
  try {
    const target = new URL(returnTo);
    if (target.origin !== SITES_PORTFOLIO_ORIGIN || target.pathname !== "/tracker/" || target.search || target.hash) return null;
    return target;
  } catch {
    return null;
  }
}

async function readPortfolio(database: PortfolioDatabase, ownerId: string): Promise<StoredPortfolio | null> {
  return database.prepare(
    "SELECT schema_version, revision, payload_json, payload_hash, updated_at FROM portfolio_state WHERE owner_id = ? LIMIT 1",
  ).bind(ownerId).first<StoredPortfolio>();
}

async function storePortfolio(
  database: PortfolioDatabase,
  ownerId: string,
  baseRevision: number,
  payload: string,
  schemaVersion: number,
  payloadHash: string,
  force: boolean,
): Promise<SavedPortfolio | null> {
  const updatedAt = new Date().toISOString();
  const saved = await database.prepare(
    `INSERT INTO portfolio_state (owner_id, schema_version, revision, payload_json, payload_hash, updated_at)
     VALUES (?, ?, 1, ?, ?, ?)
     ON CONFLICT(owner_id) DO UPDATE SET
       schema_version = excluded.schema_version,
       revision = portfolio_state.revision + 1,
       payload_json = excluded.payload_json,
       payload_hash = excluded.payload_hash,
       updated_at = excluded.updated_at
     WHERE ? = 1 OR portfolio_state.revision = ?
     RETURNING revision, payload_hash, updated_at`,
  ).bind(ownerId, schemaVersion, payload, payloadHash, updatedAt, force ? 1 : 0, baseRevision).first<SavedPortfolio>();
  if (!saved) return null;

  // Versiegeschiedenis is herstelhulp; een tijdelijke fout hierin mag nooit de
  // zojuist atomair opgeslagen hoofdversie terugdraaien of onduidelijk maken.
  try {
    await database.prepare(
      "INSERT OR REPLACE INTO portfolio_versions (owner_id, revision, payload_json, payload_hash, created_at) VALUES (?, ?, ?, ?, ?)",
    ).bind(ownerId, saved.revision, payload, payloadHash, saved.updated_at).run();
    await database.prepare(
      "DELETE FROM portfolio_versions WHERE owner_id = ? AND revision NOT IN (SELECT revision FROM portfolio_versions WHERE owner_id = ? ORDER BY revision DESC LIMIT ?)",
    ).bind(ownerId, ownerId, MAX_HISTORY_VERSIONS).run();
  } catch {
    // D1 Time Travel plus de hoofdversie blijven beschikbaar wanneer de
    // aanvullende korte versiehistorie tijdelijk niet kan worden bijgewerkt.
  }
  return saved;
}

async function issueSitesToken(database: PortfolioDatabase, ownerId: string): Promise<string> {
  const token = randomSitesToken();
  const tokenHash = await sha256(token);
  const createdAt = new Date().toISOString();
  const expiresAt = new Date(Date.now() + SITES_TOKEN_TTL_MS).toISOString();
  await database.prepare(
    "INSERT INTO portfolio_site_tokens (token_hash, owner_id, created_at, expires_at, last_used_at) VALUES (?, ?, ?, ?, ?)",
  ).bind(tokenHash, ownerId, createdAt, expiresAt, createdAt).run();
  return token;
}

async function ownerForSitesToken(database: PortfolioDatabase, token: string): Promise<string | null> {
  const tokenHash = await sha256(token);
  const stored = await database.prepare(
    "SELECT owner_id, expires_at FROM portfolio_site_tokens WHERE token_hash = ? LIMIT 1",
  ).bind(tokenHash).first<StoredSitesToken>();
  if (!stored || !stored.owner_id || !Number.isFinite(new Date(stored.expires_at).getTime())
    || new Date(stored.expires_at).getTime() <= Date.now()) return null;
  try {
    await database.prepare(
      "UPDATE portfolio_site_tokens SET last_used_at = ? WHERE token_hash = ?",
    ).bind(new Date().toISOString(), tokenHash).run();
  } catch {
    // De token blijft bruikbaar als alleen het diagnostische laatste-gebruik
    // tijdelijk niet kan worden bijgewerkt.
  }
  return stored.owner_id;
}

function isResponse(value: unknown): value is Response {
  return value instanceof Response;
}

function portfolioWriteFromObject(input: unknown): PortfolioWrite | Response {
  if (!plainObject(input) || !expectedKeys(input, ["baseRevision", "portfolio", "force"])
    || !isFiniteRevision(input.baseRevision) || (input.force !== undefined && typeof input.force !== "boolean")
    || !validatePortfolioBackup(input.portfolio)) {
    return jsonResponse({ error: "Ongeldig portfolioformaat." }, 400);
  }
  return { baseRevision: input.baseRevision, portfolio: input.portfolio, force: input.force === true };
}

async function parseCanonicalWritePayload(request: Request): Promise<PortfolioWrite | Response> {
  const requestUrl = new URL(request.url);
  if (request.method !== "PUT" || request.headers.get("origin") !== requestUrl.origin) {
    return jsonResponse({ error: "Origin of methode geweigerd." }, 403);
  }
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") || "")) {
    return jsonResponse({ error: "JSON vereist." }, 415);
  }
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_PORTFOLIO_BYTES) {
    return jsonResponse({ error: "Portfolio is te groot voor centrale opslag (maximaal 1,75 MB)." }, 413);
  }
  const body = await request.text();
  if (!body || new TextEncoder().encode(body).byteLength > MAX_PORTFOLIO_BYTES) {
    return jsonResponse({ error: "Portfolio is te groot voor centrale opslag (maximaal 1,75 MB)." }, 413);
  }
  try { return portfolioWriteFromObject(JSON.parse(body)); }
  catch { return jsonResponse({ error: "Ongeldige JSON." }, 400); }
}

async function parseSitesRequest(request: Request): Promise<SitesRequest | Response> {
  if (request.method !== "POST" || request.headers.get("origin") !== SITES_PORTFOLIO_ORIGIN) {
    return jsonResponse({ error: "Origin of methode geweigerd." }, 403);
  }
  if (!/^text\/plain(?:\s*;|$)/i.test(request.headers.get("content-type") || "")) {
    return jsonResponse({ error: "Tekstpayload vereist." }, 415);
  }
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_SITES_REQUEST_BYTES) {
    return jsonResponse({ error: "Portfolio is te groot voor centrale opslag (maximaal 1,75 MB)." }, 413);
  }
  const body = await request.text();
  if (!body || new TextEncoder().encode(body).byteLength > MAX_SITES_REQUEST_BYTES) {
    return jsonResponse({ error: "Portfolio is te groot voor centrale opslag (maximaal 1,75 MB)." }, 413);
  }
  let input: unknown;
  try { input = JSON.parse(body); }
  catch { return jsonResponse({ error: "Ongeldige JSON." }, 400); }
  if (!plainObject(input) || !validSitesToken(input.token) || typeof input.action !== "string") {
    return jsonResponse({ error: "Ongeldige apparaatkoppeling." }, 400);
  }
  if (input.action === "read" && expectedKeys(input, ["action", "token"])) {
    return { action: "read", token: input.token };
  }
  if (input.action === "write" && expectedKeys(input, ["action", "token", "baseRevision", "portfolio", "force"])) {
    const write = portfolioWriteFromObject({
      baseRevision: input.baseRevision,
      portfolio: input.portfolio,
      force: input.force,
    });
    if (isResponse(write)) return write;
    return { action: "write", token: input.token, ...write };
  }
  return jsonResponse({ error: "Ongeldige synchronisatieaanvraag." }, 400);
}

async function portfolioReadResponse(database: PortfolioDatabase, ownerId: string): Promise<Response> {
  try {
    const stored = await readPortfolio(database, ownerId);
    if (!stored) return jsonResponse({ portfolio: null, revision: 0, updatedAt: null, hash: null });
    const portfolio = JSON.parse(stored.payload_json) as unknown;
    if (!validatePortfolioBackup(portfolio)) return jsonResponse({ error: "Centrale portefeuille is ongeldig; herstel een eerdere versie." }, 500);
    return jsonResponse({
      portfolio,
      revision: stored.revision,
      updatedAt: stored.updated_at,
      hash: stored.payload_hash,
    }, 200, { ETag: `"${stored.revision}"` });
  } catch {
    return jsonResponse({ error: "Centrale portefeuille is tijdelijk niet bereikbaar." }, 503);
  }
}

async function portfolioWriteResponse(database: PortfolioDatabase, ownerId: string, input: PortfolioWrite): Promise<Response> {
  try {
    const serialized = JSON.stringify(input.portfolio);
    if (new TextEncoder().encode(serialized).byteLength > MAX_PORTFOLIO_BYTES) {
      return jsonResponse({ error: "Portfolio is te groot voor centrale opslag (maximaal 1,75 MB)." }, 413);
    }
    const payloadHash = await sha256(serialized);
    const saved = await storePortfolio(
      database,
      ownerId,
      input.baseRevision,
      serialized,
      Number(input.portfolio.schemaVersion),
      payloadHash,
      input.force,
    );
    if (!saved) {
      const current = await readPortfolio(database, ownerId);
      return jsonResponse({
        error: "Er bestaat al een nieuwere versie op een ander apparaat.",
        revision: current?.revision ?? 0,
        updatedAt: current?.updated_at ?? null,
      }, 409);
    }
    return jsonResponse({ revision: saved.revision, updatedAt: saved.updated_at, hash: saved.payload_hash }, 200, {
      ETag: `"${saved.revision}"`,
    });
  } catch {
    return jsonResponse({ error: "Centrale portefeuille kon niet worden opgeslagen." }, 503);
  }
}

/** Geeft na een normale Access-login een opaque, apparaatgebonden Sites-token uit. */
export async function handleSitesPortfolioAuthorizationRequest(
  request: Request,
  env: PortfolioEnv,
  authenticate: Authenticator = requireCloudflareAccess,
): Promise<Response> {
  if (request.method !== "GET") return jsonResponse({ error: "Method Not Allowed" }, 405, { Allow: "GET" });
  const target = sitesAuthorizationTarget(request);
  if (!target) return jsonResponse({ error: "Ongeldig terugkeeradres." }, 400);
  const identity = await authenticate(request, env);
  if (isResponse(identity)) return identity;
  const database = env.PORTFOLIO_DB;
  if (!database) return jsonResponse({ error: "Centrale portefeuilleopslag is nog niet beschikbaar." }, 503);
  try {
    const fragment = new URLSearchParams({ portfolio_sync_token: await issueSitesToken(database, identity.subject) });
    if (new URL(request.url).searchParams.get("popup") === "1") fragment.set("portfolio_sync_popup", "1");
    target.hash = fragment.toString();
    return new Response(null, {
      status: 303,
      headers: {
        "Cache-Control": "no-store",
        Location: target.href,
        "Referrer-Policy": "no-referrer",
      },
    });
  } catch {
    return jsonResponse({ error: "Apparaatkoppeling kon niet worden gemaakt." }, 503);
  }
}

/** De canonieke app: Cloudflare Access blijft de enige toegangscontrole. */
export async function handlePortfolioRequest(
  request: Request,
  env: PortfolioEnv,
  authenticate: Authenticator = requireCloudflareAccess,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "PUT") {
    return jsonResponse({ error: "Method Not Allowed" }, 405, { Allow: "GET, PUT" });
  }
  const identity = await authenticate(request, env);
  if (isResponse(identity)) return identity;
  const database = env.PORTFOLIO_DB;
  if (!database) return jsonResponse({ error: "Centrale portefeuilleopslag is nog niet beschikbaar." }, 503);
  if (request.method === "GET") return portfolioReadResponse(database, identity.subject);
  const input = await parseCanonicalWritePayload(request);
  if (isResponse(input)) return input;
  return portfolioWriteResponse(database, identity.subject, input);
}

/**
 * Alleen de afzonderlijke synchronisatie-host gebruikt deze route. De browser
 * stuurt geen Access-cookie mee; een 256-bits token dat na Access-login is
 * uitgegeven koppelt de aanvraag gecontroleerd aan dezelfde D1-eigenaar.
 */
export async function handleSitesPortfolioRequest(request: Request, env: PortfolioEnv): Promise<Response> {
  const respond = (response: Response) => withSitesPortfolioCors(request, response);
  if (request.method !== "POST") return respond(jsonResponse({ error: "Method Not Allowed" }, 405, { Allow: "POST" }));
  const input = await parseSitesRequest(request);
  if (isResponse(input)) return respond(input);
  const database = env.PORTFOLIO_DB;
  if (!database) return respond(jsonResponse({ error: "Centrale portefeuilleopslag is nog niet beschikbaar." }, 503));
  try {
    const ownerId = await ownerForSitesToken(database, input.token);
    if (!ownerId) return respond(jsonResponse({ error: "Apparaatkoppeling ontbreekt of is verlopen." }, 401));
    if (input.action === "read") return respond(await portfolioReadResponse(database, ownerId));
    return respond(await portfolioWriteResponse(database, ownerId, input));
  } catch {
    return respond(jsonResponse({ error: "Centrale portefeuille is tijdelijk niet bereikbaar." }, 503));
  }
}
