import { requireCloudflareAccess, type CloudflareAccessEnv, type CloudflareAccessIdentity } from "./access.ts";

// Cloudflare D1 begrenst één tabelrij op 2 MB. Houd ruimte voor de overige
// kolommen en de SQL-laag, zodat een geaccepteerde backup ook echt atomair
// kan worden opgeslagen.
const MAX_PORTFOLIO_BYTES = 1_750_000;
const MAX_TRANSACTIONS = 25_000;
const MAX_ASSETS = 250;
const MAX_HISTORY_VERSIONS = 20;
const BACKUP_SCHEMA_VERSION = 4;
export const SITES_PORTFOLIO_ORIGIN = "https://vermogen-tracker.stephan3007.chatgpt.site";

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

/** Alleen de privé-Sites-app mag via CORS dezelfde centrale backup benaderen. */
function withSitesPortfolioCors(request: Request, response: Response): Response {
  if (request.headers.get("origin") !== SITES_PORTFOLIO_ORIGIN) return response;
  const headers = new Headers(response.headers);
  headers.set("Access-Control-Allow-Origin", SITES_PORTFOLIO_ORIGIN);
  headers.set("Access-Control-Allow-Credentials", "true");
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

function isResponse(value: CloudflareAccessIdentity | Response): value is Response {
  return value instanceof Response;
}

async function parseWritePayload(request: Request): Promise<{
  baseRevision: number;
  portfolio: Record<string, unknown>;
  force: boolean;
} | Response> {
  const requestUrl = new URL(request.url);
  const origin = request.headers.get("origin") || "";
  const canonicalWrite = request.method === "PUT" && origin === requestUrl.origin;
  const sitesWrite = request.method === "POST" && origin === SITES_PORTFOLIO_ORIGIN;
  if (!canonicalWrite && !sitesWrite) return jsonResponse({ error: "Origin of methode geweigerd." }, 403);
  const contentType = request.headers.get("content-type") || "";
  const expectedContentType = sitesWrite ? /^text\/plain(?:\s*;|$)/i : /^application\/json(?:\s*;|$)/i;
  if (!expectedContentType.test(contentType)) {
    return jsonResponse({ error: sitesWrite ? "Tekstpayload vereist." : "JSON vereist." }, 415);
  }
  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_PORTFOLIO_BYTES) {
    return jsonResponse({ error: "Portfolio is te groot voor centrale opslag (maximaal 1,75 MB)." }, 413);
  }
  const body = await request.text();
  if (!body || new TextEncoder().encode(body).byteLength > MAX_PORTFOLIO_BYTES) {
    return jsonResponse({ error: "Portfolio is te groot voor centrale opslag (maximaal 1,75 MB)." }, 413);
  }
  let input: unknown;
  try { input = JSON.parse(body); }
  catch { return jsonResponse({ error: "Ongeldige JSON." }, 400); }
  if (!plainObject(input) || !expectedKeys(input, ["baseRevision", "portfolio", "force"])
    || !isFiniteRevision(input.baseRevision) || (input.force !== undefined && typeof input.force !== "boolean")
    || !validatePortfolioBackup(input.portfolio)) {
    return jsonResponse({ error: "Ongeldig portfolioformaat." }, 400);
  }
  return { baseRevision: input.baseRevision, portfolio: input.portfolio, force: input.force === true };
}

/** Centrale, Access-beveiligde backup-API voor alle apparaten. */
export async function handlePortfolioRequest(
  request: Request,
  env: PortfolioEnv,
  authenticate: Authenticator = requireCloudflareAccess,
): Promise<Response> {
  const respond = (response: Response) => withSitesPortfolioCors(request, response);
  if (request.method !== "GET" && request.method !== "PUT" && request.method !== "POST") {
    return respond(jsonResponse({ error: "Method Not Allowed" }, 405, { Allow: "GET, PUT, POST" }));
  }

  const identity = await authenticate(request, env);
  if (isResponse(identity)) return respond(identity);
  const database = env.PORTFOLIO_DB;
  if (!database) return respond(jsonResponse({ error: "Centrale portefeuilleopslag is nog niet beschikbaar." }, 503));

  if (request.method === "GET") {
    try {
      const stored = await readPortfolio(database, identity.subject);
      if (!stored) return respond(jsonResponse({ portfolio: null, revision: 0, updatedAt: null, hash: null }));
      const portfolio = JSON.parse(stored.payload_json) as unknown;
      if (!validatePortfolioBackup(portfolio)) return respond(jsonResponse({ error: "Centrale portefeuille is ongeldig; herstel een eerdere versie." }, 500));
      return respond(jsonResponse({
        portfolio,
        revision: stored.revision,
        updatedAt: stored.updated_at,
        hash: stored.payload_hash,
      }, 200, { ETag: `"${stored.revision}"` }));
    } catch {
      return respond(jsonResponse({ error: "Centrale portefeuille is tijdelijk niet bereikbaar." }, 503));
    }
  }

  const input = await parseWritePayload(request);
  if (input instanceof Response) return respond(input);
  const serialized = JSON.stringify(input.portfolio);
  try {
    const payloadHash = await sha256(serialized);
    const saved = await storePortfolio(
      database,
      identity.subject,
      input.baseRevision,
      serialized,
      Number(input.portfolio.schemaVersion),
      payloadHash,
      input.force,
    );
    if (!saved) {
      const current = await readPortfolio(database, identity.subject);
      return respond(jsonResponse({
        error: "Er bestaat al een nieuwere versie op een ander apparaat.",
        revision: current?.revision ?? 0,
        updatedAt: current?.updated_at ?? null,
      }, 409));
    }
    return respond(jsonResponse({ revision: saved.revision, updatedAt: saved.updated_at, hash: saved.payload_hash }, 200, {
      ETag: `"${saved.revision}"`,
    }));
  } catch {
    return respond(jsonResponse({ error: "Centrale portefeuille kon niet worden opgeslagen." }, 503));
  }
}
