import assert from 'node:assert/strict';
import test from 'node:test';
import {
  handlePortfolioRequest,
  handleSitesPortfolioAuthorizationRequest,
  handleSitesPortfolioRequest,
  SITES_PORTFOLIO_ORIGIN,
  SITES_PORTFOLIO_SYNC_ORIGIN,
  validatePortfolioBackup,
} from '../worker/portfolio.ts';

function canonicalPortfolio({ note = '' } = {}) {
  return {
    schemaVersion: 4,
    meta: {
      app: 'Bapp',
      kind: 'vermogen-backup',
      exportedAt: '2026-08-09T10:00:00.000Z',
      note,
    },
    state: {
      transactions: [{
        id: 'cash-1', date: '2026-08-01T12:00:00.000Z', type: 'deposit',
        currency: 'EUR', fxRate: 1, amount: 100,
      }],
      assets: [],
      market: {},
      watchlist: [],
      alerts: [],
      dcaPlans: [],
      watchAssets: [],
      liveHistory: {},
      yahooMap: {},
      reconciliation: null,
      targetAllocations: {},
    },
  };
}

class MemoryPortfolioDatabase {
  constructor() {
    this.state = new Map();
    this.versions = new Map();
    this.tokens = new Map();
  }

  prepare(statement) {
    const sql = statement.replace(/\s+/g, ' ').trim();
    return {
      bind: (...values) => ({
        first: async () => {
          if (sql.startsWith('SELECT schema_version')) {
            const row = this.state.get(values[0]);
            return row ? { ...row } : null;
          }
          if (sql.startsWith('SELECT owner_id, expires_at FROM portfolio_site_tokens')) {
            const row = this.tokens.get(values[0]);
            return row ? { owner_id: row.owner_id, expires_at: row.expires_at } : null;
          }
          if (sql.startsWith('INSERT INTO portfolio_state')) {
            const [owner, schemaVersion, payload, hash, updatedAt, force, baseRevision] = values;
            const current = this.state.get(owner);
            if (current && Number(force) !== 1 && Number(current.revision) !== Number(baseRevision)) return null;
            const next = {
              schema_version: Number(schemaVersion),
              revision: (current?.revision || 0) + 1,
              payload_json: payload,
              payload_hash: hash,
              updated_at: updatedAt,
            };
            this.state.set(owner, next);
            return {
              revision: next.revision,
              payload_hash: next.payload_hash,
              updated_at: next.updated_at,
            };
          }
          throw new Error(`Onverwachte D1 first-query: ${sql}`);
        },
        run: async () => {
          if (sql.startsWith('INSERT INTO portfolio_site_tokens')) {
            const [tokenHash, ownerId, createdAt, expiresAt, lastUsedAt] = values;
            this.tokens.set(tokenHash, { owner_id: ownerId, created_at: createdAt, expires_at: expiresAt, last_used_at: lastUsedAt });
          }
          if (sql.startsWith('UPDATE portfolio_site_tokens SET last_used_at')) {
            const [lastUsedAt, tokenHash] = values;
            const token = this.tokens.get(tokenHash);
            if (token) token.last_used_at = lastUsedAt;
          }
          if (sql.startsWith('INSERT OR REPLACE INTO portfolio_versions')) {
            const [owner, revision, payload, hash, createdAt] = values;
            this.versions.set(`${owner}:${revision}`, { payload, hash, createdAt });
          }
          return { success: true, meta: { changes: 1 } };
        },
      }),
    };
  }
}

const identity = async () => ({ subject: 'access-user-1', email: 'persoon@example.test' });
const env = database => ({ PORTFOLIO_DB: database });

function putRequest(portfolio, { baseRevision = 0, force = false, origin = 'https://example.test' } = {}) {
  return new Request('https://example.test/api/portfolio', {
    method: 'PUT',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ baseRevision, portfolio, force }),
  });
}

function sitesPostRequest(action, token, { portfolio, baseRevision = 0, force = false, contentType = 'text/plain;charset=UTF-8' } = {}) {
  return new Request(`${SITES_PORTFOLIO_SYNC_ORIGIN}/api/portfolio/sites`, {
    method: 'POST',
    headers: { Origin: SITES_PORTFOLIO_ORIGIN, 'Content-Type': contentType },
    body: JSON.stringify(action === 'read'
      ? { action, token }
      : { action, token, baseRevision, portfolio, force }),
  });
}

test('centrale portfolio-opslag gebruikt versies en voorkomt stille conflicten', async () => {
  const database = new MemoryPortfolioDatabase();
  const first = await handlePortfolioRequest(putRequest(canonicalPortfolio()), env(database), identity);
  const firstPayload = await first.json();
  assert.equal(first.status, 200);
  assert.equal(firstPayload.revision, 1);
  assert.equal(first.headers.get('cache-control'), 'no-store');
  assert.match(firstPayload.hash, /^[a-f0-9]{64}$/);

  const get = await handlePortfolioRequest(new Request('https://example.test/api/portfolio'), env(database), identity);
  const stored = await get.json();
  assert.equal(get.status, 200);
  assert.equal(stored.revision, 1);
  assert.equal(stored.portfolio.state.transactions[0].amount, 100);
  assert.equal(get.headers.get('etag'), '"1"');

  const conflict = await handlePortfolioRequest(
    putRequest(canonicalPortfolio({ note: 'verouderde browser' })),
    env(database),
    identity,
  );
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).revision, 1);

  const forced = await handlePortfolioRequest(
    putRequest(canonicalPortfolio({ note: 'bewust hersteld' }), { force: true }),
    env(database),
    identity,
  );
  assert.equal(forced.status, 200);
  assert.equal((await forced.json()).revision, 2);
  assert.equal(database.versions.size, 2);
});

test('centrale portfolio-opslag weigert cross-origin en onbekende backupstructuur', async () => {
  const database = new MemoryPortfolioDatabase();
  const foreign = await handlePortfolioRequest(
    putRequest(canonicalPortfolio(), { origin: 'https://evil.example' }),
    env(database),
    identity,
  );
  assert.equal(foreign.status, 403);

  const invalid = canonicalPortfolio();
  invalid.state.unexpected = 'mag niet';
  assert.equal(validatePortfolioBackup(invalid), false);
  const rejected = await handlePortfolioRequest(putRequest(invalid), env(database), identity);
  assert.equal(rejected.status, 400);
});

test('privé-Sites krijgt na Access een opaque apparaatkoppeling voor dezelfde centrale portfolio', async () => {
  const database = new MemoryPortfolioDatabase();
  const authorization = await handleSitesPortfolioAuthorizationRequest(
    new Request(`https://example.test/api/portfolio/sites-authorize?return_to=${encodeURIComponent(`${SITES_PORTFOLIO_ORIGIN}/tracker/`)}`),
    env(database),
    identity,
  );
  assert.equal(authorization.status, 303);
  assert.equal(database.tokens.size, 1);
  const location = new URL(authorization.headers.get('location'));
  assert.equal(location.origin, SITES_PORTFOLIO_ORIGIN);
  assert.equal(location.pathname, '/tracker/');
  const token = new URLSearchParams(location.hash.slice(1)).get('portfolio_sync_token');
  assert.match(token, /^[a-f0-9]{64}$/);

  const first = await handleSitesPortfolioRequest(
    sitesPostRequest('write', token, { portfolio: canonicalPortfolio() }),
    env(database),
  );
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('access-control-allow-origin'), SITES_PORTFOLIO_ORIGIN);
  assert.equal(first.headers.get('access-control-allow-credentials'), null);
  assert.match(first.headers.get('vary') || '', /origin/i);

  const read = await handleSitesPortfolioRequest(
    sitesPostRequest('read', token),
    env(database),
  );
  assert.equal(read.status, 200);
  assert.equal(read.headers.get('access-control-allow-origin'), SITES_PORTFOLIO_ORIGIN);
  assert.equal((await read.json()).portfolio.state.transactions[0].amount, 100);

  const canonicalRead = await handlePortfolioRequest(new Request('https://example.test/api/portfolio'), env(database), identity);
  assert.equal((await canonicalRead.json()).portfolio.state.transactions[0].amount, 100);

  const invalidContentType = await handleSitesPortfolioRequest(
    sitesPostRequest('write', token, { portfolio: canonicalPortfolio(), baseRevision: 1, contentType: 'application/json' }),
    env(database),
  );
  assert.equal(invalidContentType.status, 415);
  assert.equal(invalidContentType.headers.get('access-control-allow-origin'), SITES_PORTFOLIO_ORIGIN);

  const unknownToken = await handleSitesPortfolioRequest(sitesPostRequest('read', '0'.repeat(64)), env(database));
  assert.equal(unknownToken.status, 401);
  assert.equal(unknownToken.headers.get('access-control-allow-origin'), SITES_PORTFOLIO_ORIGIN);
});

test('Sites-koppeling weigert een vreemd terugkeeradres voordat een token wordt uitgegeven', async () => {
  const database = new MemoryPortfolioDatabase();
  const rejected = await handleSitesPortfolioAuthorizationRequest(
    new Request('https://example.test/api/portfolio/sites-authorize?return_to=https%3A%2F%2Fevil.example%2F'),
    env(database),
    identity,
  );
  assert.equal(rejected.status, 400);
  assert.equal(database.tokens.size, 0);
});

test('centrale portfolio-opslag vereist Access en een geconfigureerde database', async () => {
  const unauthenticated = await handlePortfolioRequest(
    new Request('https://example.test/api/portfolio'),
    env(new MemoryPortfolioDatabase()),
    async () => Response.json({ error: 'Aanmelden vereist.' }, { status: 401 }),
  );
  const unavailable = await handlePortfolioRequest(
    new Request('https://example.test/api/portfolio'),
    {},
    identity,
  );
  assert.equal(unauthenticated.status, 401);
  assert.equal(unavailable.status, 503);
});
