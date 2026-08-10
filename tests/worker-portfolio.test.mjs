import assert from 'node:assert/strict';
import test from 'node:test';
import { handlePortfolioRequest, SITES_PORTFOLIO_ORIGIN, validatePortfolioBackup } from '../worker/portfolio.ts';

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

function sitesPostRequest(portfolio, { baseRevision = 0, force = false } = {}) {
  return new Request('https://example.test/api/portfolio', {
    method: 'POST',
    headers: { Origin: SITES_PORTFOLIO_ORIGIN, 'Content-Type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify({ baseRevision, portfolio, force }),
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

test('privé-Sites gebruikt dezelfde centrale portfolio via een eenvoudige CORS-route', async () => {
  const database = new MemoryPortfolioDatabase();
  const first = await handlePortfolioRequest(sitesPostRequest(canonicalPortfolio()), env(database), identity);
  assert.equal(first.status, 200);
  assert.equal(first.headers.get('access-control-allow-origin'), SITES_PORTFOLIO_ORIGIN);
  assert.equal(first.headers.get('access-control-allow-credentials'), 'true');
  assert.match(first.headers.get('vary') || '', /origin/i);

  const read = await handlePortfolioRequest(
    new Request('https://example.test/api/portfolio', { headers: { Origin: SITES_PORTFOLIO_ORIGIN } }),
    env(database),
    identity,
  );
  assert.equal(read.status, 200);
  assert.equal(read.headers.get('access-control-allow-origin'), SITES_PORTFOLIO_ORIGIN);
  assert.equal((await read.json()).portfolio.state.transactions[0].amount, 100);

  const invalidContentType = await handlePortfolioRequest(
    new Request('https://example.test/api/portfolio', {
      method: 'POST',
      headers: { Origin: SITES_PORTFOLIO_ORIGIN, 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseRevision: 1, portfolio: canonicalPortfolio(), force: false }),
    }),
    env(database),
    identity,
  );
  assert.equal(invalidContentType.status, 415);
  assert.equal(invalidContentType.headers.get('access-control-allow-origin'), SITES_PORTFOLIO_ORIGIN);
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
