import assert from 'node:assert/strict';
import test from 'node:test';
import { createRuntime, MemoryStorage } from './helpers/runtime.mjs';

const runtimeFiles = ['js/data.js', 'js/importer.js', 'js/alerts.js', 'js/cloud-sync.js'];
const deposit = amount => ({
  id: `cash-${amount}`,
  date: '2026-08-01T12:00:00.000Z',
  type: 'deposit',
  currency: 'EUR',
  fxRate: 1,
  amount,
});

test('eerste lokale portfolio wordt automatisch centraal opgeslagen', async () => {
  const calls = [];
  const runtime = createRuntime(runtimeFiles, {
    fetchImpl: async (url, options = {}) => {
      calls.push({ url: String(url), options });
      if (options.method === 'GET') return Response.json({ portfolio: null, revision: 0, updatedAt: null, hash: null });
      if (options.method === 'PUT') return Response.json({
        revision: 1,
        updatedAt: '2026-08-09T10:00:00.000Z',
        hash: 'a'.repeat(64),
      });
      throw new Error('Onverwachte methode');
    },
  });
  runtime.evaluate(`saveTransactions([${JSON.stringify(deposit(125))}])`);

  const result = await runtime.evaluate('initializePortfolioSync()');
  assert.equal(result, true);
  assert.deepEqual(calls.map(call => call.options.method), ['GET', 'PUT']);
  const written = JSON.parse(calls[1].options.body);
  assert.equal(written.baseRevision, 0);
  assert.equal(written.portfolio.schemaVersion, 4);
  assert.equal(written.portfolio.state.transactions[0].amount, 125);
  assert.equal(runtime.storage.getItem('vermogen_cloud_revision_v1'), '1');
  assert.equal(runtime.storage.getItem('vermogen_cloud_dirty_v1'), null);
});

test('privé-Sites gebruikt een opaque apparaatkoppeling zonder cross-site cookie of CORS-preflight', async () => {
  const calls = [];
  const storage = new MemoryStorage({ vermogen_sites_sync_token_v1: 'a'.repeat(64) });
  const runtime = createRuntime(runtimeFiles, {
    storage,
    location: {
      protocol: 'https:',
      origin: 'https://vermogen-tracker.stephan3007.chatgpt.site',
      hostname: 'vermogen-tracker.stephan3007.chatgpt.site',
    },
    fetchImpl: async (url, options = {}) => {
      calls.push({ url: String(url), options });
      const request = JSON.parse(options.body);
      if (request.action === 'read') return Response.json({ portfolio: null, revision: 0, updatedAt: null, hash: null });
      if (request.action === 'write') return Response.json({
        revision: 1,
        updatedAt: '2026-08-10T10:00:00.000Z',
        hash: 'f'.repeat(64),
      });
      throw new Error('Onverwachte methode');
    },
  });
  runtime.evaluate(`saveTransactions([${JSON.stringify(deposit(175))}])`);

  assert.equal(await runtime.evaluate('initializePortfolioSync()'), true);
  assert.deepEqual(calls.map(call => call.options.method), ['POST', 'POST']);
  assert.ok(calls.every(call => call.url === 'https://sync.bapp.grandcappu.com/api/portfolio/sites'));
  assert.ok(calls.every(call => call.options.credentials === 'omit'));
  assert.ok(calls.every(call => /^text\/plain/i.test(call.options.headers['Content-Type'])));
  assert.ok(calls.every(call => JSON.parse(call.options.body).token === 'a'.repeat(64)));
});

test('privé-Sites vraagt alleen zonder token om koppeling en toont netwerkuitval afzonderlijk', async () => {
  const location = {
    protocol: 'https:',
    origin: 'https://vermogen-tracker.stephan3007.chatgpt.site',
    hostname: 'vermogen-tracker.stephan3007.chatgpt.site',
  };
  let calls = 0;
  const unlinked = createRuntime(runtimeFiles, {
    location,
    fetchImpl: async () => { calls++; throw new Error('mag zonder token niet worden aangeroepen'); },
  });
  assert.equal(await unlinked.evaluate('initializePortfolioSync()'), false);
  assert.equal(await unlinked.evaluate('cloudSyncState.status'), 'access');
  assert.equal(calls, 0);

  const linked = createRuntime(runtimeFiles, {
    location,
    storage: new MemoryStorage({ vermogen_sites_sync_token_v1: 'b'.repeat(64) }),
    fetchImpl: async () => { throw new TypeError('netwerk offline'); },
  });
  assert.equal(await linked.evaluate('initializePortfolioSync()'), false);
  assert.equal(await linked.evaluate('cloudSyncState.status'), 'error');
});

test('leeg nieuw apparaat laadt de centrale versie zonder lokale gegevens te overschrijven', async () => {
  const source = createRuntime(['js/data.js', 'js/importer.js', 'js/alerts.js']);
  source.evaluate(`saveTransactions([${JSON.stringify(deposit(250))}])`);
  const remotePortfolio = JSON.parse(source.evaluate('JSON.stringify(createBackupPayload(loadTransactions()))'));

  const target = createRuntime(runtimeFiles, {
    storage: new MemoryStorage(),
    fetchImpl: async (url, options = {}) => {
      assert.equal(options.method, 'GET');
      return Response.json({
        portfolio: remotePortfolio,
        revision: 7,
        updatedAt: '2026-08-09T11:00:00.000Z',
        hash: 'b'.repeat(64),
      });
    },
  });
  const result = await target.evaluate('initializePortfolioSync()');
  assert.equal(result, true);
  assert.equal(target.reloads(), 1);
  assert.equal(JSON.parse(target.storage.getItem('vermogen_transactions_v4'))[0].amount, 250);
  assert.equal(target.storage.getItem('vermogen_cloud_revision_v1'), '7');
  assert.equal(target.storage.getItem('vermogen_cloud_dirty_v1'), null);
});

test('een reeds ingelezen lege centrale portfolio veroorzaakt geen reloadlus', async () => {
  const source = createRuntime(['js/data.js', 'js/importer.js', 'js/alerts.js']);
  const emptyPortfolio = JSON.parse(source.evaluate('JSON.stringify(createBackupPayload([]))'));
  const storage = new MemoryStorage();
  storage.setItem('vermogen_cloud_revision_v1', '4');
  const calls = [];
  const runtime = createRuntime(runtimeFiles, {
    storage,
    fetchImpl: async (url, options = {}) => {
      calls.push(options.method);
      return Response.json({ portfolio: emptyPortfolio, revision: 4, updatedAt: '2026-08-09T11:00:00.000Z', hash: 'd'.repeat(64) });
    },
  });

  const result = await runtime.evaluate('initializePortfolioSync()');
  assert.equal(result, true);
  assert.deepEqual(calls, ['GET']);
  assert.equal(runtime.reloads(), 0);
  assert.equal(await runtime.evaluate('cloudSyncState.status'), 'ready');
});

test('een wijziging tijdens de startcontrole blijft lokaal bij een nieuwere centrale versie', async () => {
  const source = createRuntime(['js/data.js', 'js/importer.js', 'js/alerts.js']);
  source.evaluate(`saveTransactions([${JSON.stringify(deposit(50))}])`);
  const remotePortfolio = JSON.parse(source.evaluate('JSON.stringify(createBackupPayload(loadTransactions()))'));
  let resolveGet;
  const pendingGet = new Promise(resolve => { resolveGet = resolve; });
  const runtime = createRuntime(runtimeFiles, {
    fetchImpl: async (url, options = {}) => {
      if (options.method === 'GET') return pendingGet;
      return Response.json({ error: 'Er bestaat al een nieuwere versie op een ander apparaat.' }, { status: 409 });
    },
  });

  const startup = runtime.evaluate('initializePortfolioSync()');
  runtime.evaluate(`saveTransactions([${JSON.stringify(deposit(999))}])`);
  resolveGet(Response.json({ portfolio: remotePortfolio, revision: 5, updatedAt: '2026-08-09T11:00:00.000Z', hash: 'e'.repeat(64) }));

  assert.equal(await startup, false);
  assert.equal(runtime.reloads(), 0);
  assert.equal(JSON.parse(runtime.storage.getItem('vermogen_transactions_v4'))[0].amount, 999);
  assert.equal(await runtime.evaluate('cloudSyncState.status'), 'conflict');
});

test('een latere wijziging gebruikt de bekende revisie en maakt geen dubbele opslag', async () => {
  const calls = [];
  let revision = 0;
  const runtime = createRuntime(runtimeFiles, {
    fetchImpl: async (url, options = {}) => {
      calls.push(options.method);
      if (options.method === 'GET') return Response.json({ portfolio: null, revision: 0, updatedAt: null, hash: null });
      revision++;
      return Response.json({
        revision,
        updatedAt: `2026-08-09T1${revision}:00:00.000Z`,
        hash: String(revision).repeat(64),
      });
    },
  });
  runtime.evaluate(`saveTransactions([${JSON.stringify(deposit(100))}])`);
  await runtime.evaluate('initializePortfolioSync()');
  runtime.evaluate(`saveTransactions([${JSON.stringify(deposit(200))}])`);
  assert.equal(await runtime.evaluate('cloudSyncState.status'), 'pending');
  assert.equal(runtime.storage.getItem('vermogen_cloud_dirty_v1'), 'yes');
  const result = await runtime.evaluate('syncPortfolioNow()');
  assert.equal(result, true);
  assert.deepEqual(calls, ['GET', 'PUT', 'PUT']);
  assert.equal(runtime.storage.getItem('vermogen_cloud_revision_v1'), '2');
  assert.equal(runtime.storage.getItem('vermogen_cloud_dirty_v1'), null);
});

test('twee onafhankelijke bestaande kopieën veroorzaken een expliciet conflict', async () => {
  const source = createRuntime(['js/data.js', 'js/importer.js', 'js/alerts.js']);
  source.evaluate(`saveTransactions([${JSON.stringify(deposit(100))}])`);
  const remotePortfolio = JSON.parse(source.evaluate('JSON.stringify(createBackupPayload(loadTransactions()))'));

  const target = createRuntime(runtimeFiles, {
    fetchImpl: async (url, options = {}) => {
      assert.equal(options.method, 'GET');
      return Response.json({ portfolio: remotePortfolio, revision: 3, updatedAt: null, hash: 'c'.repeat(64) });
    },
  });
  target.evaluate(`saveTransactions([${JSON.stringify(deposit(999))}])`);

  const result = await target.evaluate('initializePortfolioSync()');
  assert.equal(result, false);
  assert.equal(target.reloads(), 0);
  assert.equal(JSON.parse(target.storage.getItem('vermogen_transactions_v4'))[0].amount, 999);
  assert.equal(await target.evaluate('cloudSyncState.status'), 'conflict');
});
