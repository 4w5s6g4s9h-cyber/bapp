import assert from 'node:assert/strict';
import test from 'node:test';
import { createRuntime, MemoryStorage } from './helpers/runtime.mjs';

const FILES = ['js/data.js', 'js/importer.js'];

function genericPortfolio() {
  const history = Array.from({ length: 30 }, (_, i) => ({
    date: new Date(Date.now() - (29 - i) * 86400000).toISOString().slice(0, 10),
    price: 90 + i,
  }));
  return JSON.stringify({
    transactions: [{ id: 'broker-1', date: new Date().toISOString(), side: 'buy', ticker: 'SAFE', quantity: 2, price: 100, name: 'Safe ETF' }],
    histories: { SAFE: history },
  });
}

test('identieke JSON-herimport bewaart assetdefinities en overleeft reload', () => {
  const storage = new MemoryStorage();
  const first = createRuntime(FILES, { storage });
  assert.equal(first.evaluate(`importPortfolioJSON(${JSON.stringify(genericPortfolio())}, { confirmed: true }).ok`), true);
  assert.equal(JSON.parse(storage.getItem('vermogen_custom_v2')).assets.length, 1);
  assert.equal(JSON.parse(storage.getItem('vermogen_transactions_v4'))[0].external, true);
  assert.equal(first.evaluate(`importPortfolioJSON(${JSON.stringify(genericPortfolio())}, { confirmed: true }).ok`), true);
  assert.equal(JSON.parse(storage.getItem('vermogen_custom_v2')).assets.length, 1);

  const reload = createRuntime(FILES, { storage });
  assert.equal(reload.evaluate('ASSETS.length'), 1);
  assert.equal(reload.evaluate('ASSETS[0].id'), 'SAFE');
  assert.equal(reload.evaluate('MARKET.prices.SAFE.length'), 1095);
});

test('canonieke backup bevat transacties en meldt afgeronde opslagwijzigingen', () => {
  const rt = createRuntime(['js/data.js', 'js/dca.js', 'js/importer.js', 'js/alerts.js'], { now: '2026-07-16T12:00:00+02:00' });
  const result = rt.evaluate(`(() => {
    const reasons = [];
    onPersistentChange(reason => reasons.push(reason));
    registerAsset({ id: 'SAVE', name: 'Save ETF', type: 'ETF' }, new Array(HISTORY_DAYS).fill(100), new Array(HISTORY_DAYS).fill(true));
    saveTransactions([{ id: 'save-1', date: '2026-07-01T12:00:00.000Z', type: 'buy', asset: 'SAVE', qty: 2, price: 100, external: true }]);
    saveReconciliation({ assets: { SAVE: 2 }, cash: 0 });
    localStorage.setItem(TARGET_ALLOCATIONS_KEY, JSON.stringify({ SAVE: 80, CASH: 20 }));
    const payload = createBackupPayload(loadTransactions());
    return { reasons, payload };
  })()`);
  assert.deepEqual([...result.reasons], ['transactions', 'reconciliation']);
  assert.equal(result.payload.schemaVersion, 4);
  assert.equal(result.payload.state.transactions.length, 1);
  assert.equal(result.payload.state.assets[0].id, 'SAVE');
  assert.equal(result.payload.state.reconciliation.assets.SAVE, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(result.payload.state.targetAllocations)), { SAVE: 80, CASH: 20 });
});

test('geïmporteerde labels worden onschadelijk gemaakt', () => {
  const rt = createRuntime(FILES);
  const payload = JSON.stringify({
    transactions: [{ date: '2026-07-01', side: 'buy', ticker: 'XSS', quantity: 1, price: 10, name: '<img src=x onerror=alert(1)>' }],
  });
  const result = rt.evaluate(`importPortfolioJSON(${JSON.stringify(payload)}, { confirmed: true })`);
  assert.equal(result.ok, true);
  assert.doesNotMatch(rt.evaluate('ASSETS[0].name'), /[<>]/);
});

test('mislukte backuprestore verandert bestaande opslag niet', () => {
  const storage = new MemoryStorage({ vermogen_keep: 'ongewijzigd', vermogen_mode: 'oud' });
  const rt = createRuntime(FILES, { storage });
  const bad = JSON.stringify({ schemaVersion: 2, meta: { kind: 'vermogen-backup' }, state: { transactions: [], assets: [{}], prices: {} } });
  const result = rt.evaluate(`importPortfolioJSON(${JSON.stringify(bad)})`);
  assert.equal(result.ok, false);
  assert.equal(storage.getItem('vermogen_keep'), 'ongewijzigd');
  assert.equal(storage.getItem('vermogen_mode'), 'oud');
});

test('te diep geneste import wordt beheerst afgewezen', () => {
  const rt = createRuntime(FILES);
  let nested = {};
  for (let i = 0; i < 70; i++) nested = { child: nested };
  const result = rt.evaluate(`importPortfolioJSON(${JSON.stringify(JSON.stringify(nested))})`);
  assert.equal(result.ok, false);
  assert.match(result.error, /te diep genest/);
});

test('een generieke import met een toekomstige boeking faalt zonder opslagmutatie', () => {
  const storage = new MemoryStorage({ bestaand: 'blijft' });
  const rt = createRuntime(FILES, { storage, now: '2026-07-16T12:00:00+02:00' });
  const payload = JSON.stringify({
    transactions: [{ date: '2026-07-17', side: 'buy', ticker: 'FUT', quantity: 1, price: 100 }],
  });
  const result = rt.evaluate(`importPortfolioJSON(${JSON.stringify(payload)})`);
  assert.equal(result.ok, false);
  assert.match(result.error, /toekomstige boeking/i);
  assert.equal(storage.getItem('bestaand'), 'blijft');
  assert.equal(storage.getItem('vermogen_transactions_v4'), null);
  assert.equal(storage.getItem('vermogen_custom_v2'), null);
});

test('generieke JSON schrijft pas na previewbevestiging en toont afgewezen type-rijen', () => {
  const storage = new MemoryStorage({ bestaand: 'blijft' });
  const rt = createRuntime(FILES, { storage });
  const payload = JSON.stringify({ transactions: [
    { date: '2026-07-01', side: 'buy', ticker: 'SAFE', quantity: 1, price: 100 },
    { date: '2026-07-02', side: 'swap', ticker: 'SAFE', quantity: 2, price: 110 },
  ] });
  const preview = rt.evaluate(`importPortfolioJSON(${JSON.stringify(payload)})`);
  assert.equal(preview.needsConfirmation, true);
  assert.equal(preview.preview.recognized, 1);
  assert.equal(preview.preview.rejectedRows, 1);
  assert.match(preview.preview.rejected[0], /onbekend transactietype: swap/);
  assert.equal(storage.getItem('vermogen_transactions_v4'), null);
  assert.equal(storage.getItem('bestaand'), 'blijft');

  const applied = rt.evaluate(`importPortfolioJSON(${JSON.stringify(payload)}, { confirmed: true })`);
  assert.equal(applied.ok, true);
  assert.equal(JSON.parse(storage.getItem('vermogen_transactions_v4')).length, 1);
});

test('koershistorie met een symboolveld wordt niet als defecte transactietabel gezien', () => {
  const rt = createRuntime(FILES, { now: '2026-07-16T12:00:00+02:00' });
  const history = Array.from({ length: 30 }, (_, index) => ({
    date: `2026-06-${String(index + 1).padStart(2, '0')}`,
    symbol: 'SAFE',
    price: 100 + index,
  }));
  const payload = JSON.stringify({
    transactions: [{ date: '2026-07-01', side: 'buy', ticker: 'SAFE', quantity: 1, price: 130 }],
    history,
  });
  const result = rt.evaluate(`importPortfolioJSON(${JSON.stringify(payload)}, { confirmed: true })`);
  assert.equal(result.ok, true);
  assert.equal(result.report.histMatched, 1);
});

test('CSV-dedupe behoudt afzonderlijke orders met andere prijs', () => {
  const rt = createRuntime(FILES);
  const result = rt.evaluate(`(() => {
    registerAsset({ id: 'BTC', name: 'Bitcoin', type: 'Crypto' }, new Array(HISTORY_DAYS).fill(100), new Array(HISTORY_DAYS).fill(true));
    const csv = [
      'Date,Currency,Type,Amount,Quote Price,Timezone,Transaction ID',
      '2026-07-01,BTC,buy,0.1,50000,UTC,one',
      '2026-07-01,BTC,buy,0.1,51000,UTC,two',
    ].join('\\n');
    const txs = [{ id: 'funding', date: '2026-06-30T12:00:00.000Z', type: 'deposit', amount: 10000, currency: 'EUR', fxRate: 1, source: 'bitvavo' }];
    const one = importTransactionCSV(csv, txs, { confirmed: true });
    const two = importTransactionCSV(csv, txs, { confirmed: true });
    return { one, two, txs };
  })()`);
  assert.equal(result.one.added, 2);
  assert.equal(result.two.added, 0);
  assert.equal(result.txs.length, 3);
  assert.equal(JSON.stringify(result.txs.filter(tx => tx.asset === 'BTC').map(tx => tx.price)), JSON.stringify([50000, 51000]));
});

test('CSV-preview muteert ledger en opslag niet vóór bevestiging', () => {
  const storage = new MemoryStorage();
  const rt = createRuntime(FILES, { storage });
  const result = rt.evaluate(`(() => {
    registerAsset({ id: 'BTC', name: 'Bitcoin', type: 'Crypto' }, new Array(HISTORY_DAYS).fill(50000), new Array(HISTORY_DAYS).fill(true));
    const txs = [{ id: 'funding', date: '2026-06-30T12:00:00.000Z', type: 'deposit', amount: 1000, currency: 'EUR', fxRate: 1, source: 'bitvavo' }];
    const csv = [
      'Date,Currency,Type,Amount,Quote Price,Timezone,Transaction ID',
      '2026-07-01,BTC,buy,0.01,50000,UTC,preview-trade',
    ].join('\\n');
    const preview = importTransactionCSV(csv, txs);
    return { preview, count: txs.length, stored: localStorage.getItem(TX_KEY) };
  })()`);
  assert.equal(result.preview.needsConfirmation, true);
  assert.equal(result.preview.preview.added, 1);
  assert.equal(result.count, 1);
  assert.equal(result.stored, null);
});

test('generieke schema-v4 JSON bewaart cash, interne trades, dividend en splits', () => {
  const rt = createRuntime(FILES);
  const payload = JSON.stringify({ transactions: [
    { id: 'cash', date: '2026-07-01', type: 'deposit', amount: 1000 },
    { id: 'buy', date: '2026-07-02', type: 'buy', asset: 'V4X', qty: 10, price: 100, external: false },
    { id: 'div', date: '2026-07-03', type: 'dividend', asset: 'V4X', amount: 20 },
    { id: 'split', date: '2026-07-04', type: 'split', asset: 'V4X', ratio: 2 },
  ] });
  const result = rt.evaluate(`(() => {
    const imported = importPortfolioJSON(${JSON.stringify(payload)}, { confirmed: true });
    const txs = JSON.parse(localStorage.getItem(TX_KEY));
    const ledger = buildPortfolioLedger(txs);
    return { imported, txs, cash: ledger.cash, qty: ledger.positions.V4X.qty, external: ledger.externalFlows.reduce((a, b) => a + b, 0) };
  })()`);
  assert.equal(result.imported.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(result.txs.map(tx => tx.type))), ['deposit', 'buy', 'dividend', 'split']);
  assert.equal(result.txs[1].external, false);
  assert.equal(result.cash, 20);
  assert.equal(result.qty, 20);
  assert.equal(result.external, 1000);
});

test('DEGIRO-import boekt expliciete transactiekosten en blijft direct extern afgerekend', () => {
  const rt = createRuntime(FILES);
  const result = rt.evaluate(`(() => {
    registerAsset({ id: 'NL0000000001', name: 'Degiro ETF', type: 'ETF' }, new Array(HISTORY_DAYS).fill(110), new Array(HISTORY_DAYS).fill(true));
    const csv = [
      'Datum,ISIN,Aantal,Waarde EUR,Transactiekosten EUR,Belasting EUR,Product,Order ID',
      '01-07-2026,NL0000000001,2,200,-2.50,-0.50,Degiro ETF,order-fee',
    ].join('\\n');
    const txs = [];
    const imported = importTransactionCSV(csv, txs, { confirmed: true });
    return { imported, tx: txs[0], invested: totalInvested(txs) };
  })()`);
  assert.equal(result.imported.ok, true);
  assert.equal(result.tx.price, 100);
  assert.equal(result.tx.fee, 2.5);
  assert.equal(result.tx.tax, 0.5);
  assert.equal(result.tx.external, true);
  assert.equal(result.invested, 203);
});

test('Engelse DEGIRO-export gebruikt asset-ISIN en alleen een expliciete EUR-factor', () => {
  const rt = createRuntime(FILES);
  const result = rt.evaluate(`(() => {
    registerAsset({ id: 'USX', isin: 'US0000000001', name: 'US Asset', type: 'Aandeel' }, new Array(HISTORY_DAYS).fill(90), new Array(HISTORY_DAYS).fill(true));
    const csv = [
      'Date,ISIN,Quantity,Price,Currency,Rate to EUR,Transaction Costs,Product,Order ID',
      '2026-07-01,US0000000001,2,100,USD,0.9,2,US Asset,english-order',
    ].join('\\n');
    const txs = [];
    const imported = importTransactionCSV(csv, txs, { confirmed: true });
    return { imported, tx: txs[0] };
  })()`);
  assert.equal(result.imported.ok, true);
  assert.equal(result.tx.asset, 'USX');
  assert.equal(result.tx.price, 90);
  assert.equal(result.tx.fee, 1.8);
});

test('DEGIRO-koers in vreemde valuta zonder bewezen EUR-omrekening wordt geweigerd', () => {
  const rt = createRuntime(FILES);
  const result = rt.evaluate(`(() => {
    registerAsset({ id: 'USX', isin: 'US0000000001', name: 'US Asset', type: 'Aandeel' }, new Array(HISTORY_DAYS).fill(90), new Array(HISTORY_DAYS).fill(true));
    const csv = [
      'Date,ISIN,Quantity,Price,Currency,Product,Order ID',
      '2026-07-01,US0000000001,2,100,USD,US Asset,unsafe-order',
    ].join('\\n');
    const txs = [];
    return { imported: importTransactionCSV(csv, txs, { confirmed: true }), count: txs.length };
  })()`);
  assert.equal(result.imported.ok, false);
  assert.match(result.imported.error, /geen expliciete EUR-waarde|veilige koersomrekening/i);
  assert.equal(result.count, 0);
});

test('Bitvavo-cashfunding maakt trades intern en behoudt brokerfees', () => {
  const rt = createRuntime(FILES);
  const result = rt.evaluate(`(() => {
    registerAsset({ id: 'DOGE', name: 'Dogecoin', type: 'Crypto' }, new Array(HISTORY_DAYS).fill(0.5), new Array(HISTORY_DAYS).fill(true));
    const csv = [
      'Date,Currency,Type,Amount,Quote Price,Timezone,Transaction ID,Fee,Fee Currency',
      '2026-07-01,EUR,deposit,1000,1,UTC,cash-in,0,EUR',
      '2026-07-02,DOGE,buy,1000,0.5,UTC,buy-one,1,EUR',
    ].join('\\n');
    const txs = [];
    const imported = importTransactionCSV(csv, txs, { confirmed: true });
    const ledger = buildPortfolioLedger(txs);
    return { imported, txs, cash: ledger.cash, invested: totalInvested(txs) };
  })()`);
  assert.equal(result.imported.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(result.txs.map(tx => tx.type))), ['deposit', 'buy']);
  assert.equal(result.txs[1].asset, 'DOGE');
  assert.equal(result.txs[1].external, false);
  assert.equal(result.txs[1].fee, 1);
  assert.equal(result.cash, 499);
  assert.equal(result.invested, 1000);
});

test('Bitvavo-trade zonder funding in bestand of ledger wordt geblokkeerd', () => {
  const rt = createRuntime(FILES);
  const result = rt.evaluate(`(() => {
    registerAsset({ id: 'BTC', name: 'Bitcoin', type: 'Crypto' }, new Array(HISTORY_DAYS).fill(50000), new Array(HISTORY_DAYS).fill(true));
    const csv = [
      'Date,Currency,Type,Amount,Quote Price,Timezone,Transaction ID',
      '2026-07-02,BTC,buy,0.01,50000,UTC,buy-without-funding',
    ].join('\\n');
    const txs = [];
    return { imported: importTransactionCSV(csv, txs, { confirmed: true }), count: txs.length };
  })()`);
  assert.equal(result.imported.ok, false);
  assert.match(result.imported.error, /EUR-funding/);
  assert.equal(result.count, 0);
});

test('Bitvavo-fee in de verhandelde crypto corrigeert aantal en EUR-kost', () => {
  const rt = createRuntime(FILES);
  const result = rt.evaluate(`(() => {
    registerAsset({ id: 'BTC', name: 'Bitcoin', type: 'Crypto' }, new Array(HISTORY_DAYS).fill(50000), new Array(HISTORY_DAYS).fill(true));
    const csv = [
      'Date,Currency,Type,Amount,Quote Price,Timezone,Transaction ID,Fee,Fee Currency',
      '2026-07-01,EUR,deposit,1000,1,UTC,cash-in,0,EUR',
      '2026-07-02,BTC,buy,0.01,50000,UTC,buy-crypto-fee,0.0001,BTC',
    ].join('\\n');
    const txs = [];
    const imported = importTransactionCSV(csv, txs, { confirmed: true });
    const ledger = buildPortfolioLedger(txs);
    return { imported, trade: txs[1], cash: ledger.cash, qty: ledger.positions.BTC.qty, cost: ledger.positions.BTC.cost };
  })()`);
  assert.equal(result.imported.ok, true);
  assert.ok(Math.abs(result.trade.qty - 0.0099) < 1e-12);
  assert.equal(result.trade.fee, 5);
  assert.ok(Math.abs(result.cash - 500) < 1e-9);
  assert.ok(Math.abs(result.qty - 0.0099) < 1e-12);
  assert.ok(Math.abs(result.cost - 500) < 1e-9);
});

test('latere Bitvavo-funding herclassificeert eerdere directe trades zonder dubbele inleg', () => {
  const rt = createRuntime(FILES);
  const result = rt.evaluate(`(() => {
    registerAsset({ id: 'BTC', name: 'Bitcoin', type: 'Crypto' }, new Array(HISTORY_DAYS).fill(50000), new Array(HISTORY_DAYS).fill(true));
    const txs = [normalizeStoredTransaction({
      id: 'old-trade', date: '2026-07-01', type: 'buy', asset: 'BTC', qty: 0.01, price: 50000,
      fee: 0, tax: 0, currency: 'EUR', fxRate: 1, external: true, source: 'bitvavo',
    })];
    const csv = [
      'Date,Currency,Type,Amount,Quote Price,Timezone,Transaction ID',
      '2026-06-30,EUR,deposit,1000,1,UTC,late-funding',
    ].join('\\n');
    const imported = importTransactionCSV(csv, txs, { confirmed: true });
    return { imported, external: txs.find(tx => tx.id === 'old-trade').external, invested: totalInvested(txs) };
  })()`);
  assert.equal(result.imported.ok, true);
  assert.equal(result.imported.reclassifiedTrades, 1);
  assert.equal(result.external, false);
  assert.equal(result.invested, 1000);
});

test('Bitvavo assetdeposit wordt transfer en stakingreward blijft een interne nulbasis-toename', () => {
  const rt = createRuntime(FILES);
  const result = rt.evaluate(`(() => {
    registerAsset({ id: 'BTC', name: 'Bitcoin', type: 'Crypto' }, new Array(HISTORY_DAYS).fill(100), new Array(HISTORY_DAYS).fill(true));
    const csv = [
      'Date,Currency,Type,Amount,Quote Price,Timezone,Transaction ID',
      '2026-07-01,BTC,deposit,0.1,0,UTC,asset-in',
      '2026-07-02,BTC,staking,0.01,0,UTC,reward',
    ].join('\\n');
    const txs = [];
    const imported = importTransactionCSV(csv, txs, { confirmed: true });
    const ledger = buildPortfolioLedger(txs);
    return { imported, txs, qty: ledger.positions.BTC.qty, cost: ledger.positions.BTC.cost, invested: totalInvested(txs) };
  })()`);
  assert.equal(result.imported.ok, true);
  assert.equal(result.imported.transfers, 1);
  assert.equal(result.imported.estimatedTransfers, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(result.txs.map(tx => tx.type))), ['transfer_in', 'transfer_in']);
  assert.equal(result.txs[1].externalValue, 0);
  assert.ok(Math.abs(result.qty - 0.11) < 1e-12);
  assert.equal(result.cost, 10);
  assert.equal(result.invested, 10);
});

test('assettransfer zonder eigen waarde blokkeert op gereconstrueerde koerskwaliteit', () => {
  const rt = createRuntime(FILES);
  const result = rt.evaluate(`(() => {
    registerAsset({ id: 'BTC', name: 'Bitcoin', type: 'Crypto' }, new Array(HISTORY_DAYS).fill(100), new Array(HISTORY_DAYS).fill(false));
    const csv = [
      'Date,Currency,Type,Amount,Quote Price,Timezone,Transaction ID',
      '2026-07-01,BTC,deposit,0.1,0,UTC,unvalued-transfer',
    ].join('\\n');
    const txs = [];
    return { imported: importTransactionCSV(csv, txs, { confirmed: true }), count: txs.length };
  })()`);
  assert.equal(result.imported.ok, false);
  assert.match(result.imported.error, /geen waargenomen bronkoers/);
  assert.equal(result.count, 0);
});

test('koersbronnen staan standaard aan en een expliciete opt-out voorkomt fetches', async () => {
  const rt = createRuntime(FILES);
  assert.equal(rt.evaluate('networkConsentEnabled()'), true);
  assert.equal(rt.evaluate('autoRefreshEnabled()'), true);
  assert.equal(rt.storage.getItem('vermogen_price_runtime_defaults_v1'), 'enabled');
  rt.evaluate('setNetworkConsent(false)');
  rt.evaluate(`registerAsset({ id: 'BTC', name: 'Bitcoin', type: 'Crypto' }, new Array(HISTORY_DAYS).fill(100), new Array(HISTORY_DAYS).fill(false))`);
  const result = await rt.evaluate('fetchLivePrices()');
  assert.equal(result, null);
  assert.equal(rt.fetchCalls(), 0);
});

test('een persoonlijke Alpha Vantage-sleutel blijft een optionele lokale override', () => {
  const rt = createRuntime(FILES);

  assert.equal(rt.evaluate(`Boolean(alphaVantageApiKey())`), false);
  rt.evaluate('setNetworkConsent(false)');
  assert.equal(rt.evaluate(`setAlphaVantageApiKey('TESTKEY123456')`), true);
  assert.equal(rt.evaluate(`alphaVantageApiKey()`), 'TESTKEY123456');
  assert.equal(rt.evaluate(`networkConsentEnabled()`), false);
  assert.equal(rt.evaluate(`setAlphaVantageApiKey('')`), true);
  assert.equal(rt.evaluate(`Boolean(alphaVantageApiKey())`), false);
});

test('canonieke HTTPS-app gebruikt eerst de afgeschermde Alpha-serverroute', async () => {
  const calls = [];
  const rt = createRuntime(FILES, {
    fetchImpl: async (url, options) => {
      const target = String(url);
      calls.push(target);
      if (target.startsWith('/api/alpha-vantage?')) {
        assert.equal(options.credentials, 'same-origin');
        return {
          ok: true,
          headers: { get: () => 'application/json' },
          json: async () => ({
            'Time Series (Daily)': {
              '2026-08-01': { '4. close': '101.25' },
            '2026-07-31': { '4. close': '100.50' },
          },
          }),
        };
      }
      throw new Error(`Onverwachte providercall: ${target}`);
    },
  });
  rt.evaluate(`location.protocol = 'https:'`);

  const result = await rt.evaluate(`Promise.all([fetchAlphaVantageChart('MSFT'), fetchAlphaVantageChart('TSLA')])`);

  assert.equal(calls.filter(call => call.startsWith('/api/alpha-vantage?')).length, 2);
  assert.equal(calls.some(call => call === '/api/alpha-session'), false);
  assert.equal(calls.some(call => call.startsWith('https://www.alphavantage.co/query?')), false);
  assert.equal(result[0].source, 'alpha');
  assert.equal(result[0].currency, 'USD');
  assert.equal(result[0].points.length, 2);
  assert.equal(rt.storage.getItem('vermogen_alpha_vantage_key_v1'), null);
});

test('canonieke aandelenverversing gebruikt de sleutelvrije marktbrug vóór Alpha', async () => {
  const calls = [];
  const response = body => ({
    ok: true,
    headers: { get: () => 'application/json' },
    json: async () => body,
  });
  const rt = createRuntime(FILES, {
    // Vaste klok bij de tijdstempels hieronder: het seeden van de gedeelde
    // cache slaat koersen buiten het vierdaagse actualiteitsvenster over, dus
    // met de echte klok zou deze test na vier dagen vanzelf gaan falen.
    now: '2026-08-01T18:00:00Z',
    fetchImpl: async (url) => {
      const target = String(url);
      calls.push(target);
      if (target.startsWith('/api/market-chart?symbol=DEMO.DE')) {
        return response({ chart: { result: [{
          timestamp: [1785456000, 1785542400],
          indicators: { quote: [{ close: [100.50, 101.25] }] },
          meta: { currency: 'EUR', shortName: 'Demo', regularMarketPrice: 101.25, regularMarketTime: 1785542400 },
        }] } });
      }
      throw new Error(`Onverwachte providercall: ${target}`);
    },
  });
  rt.evaluate(`
    location.protocol = 'https:';
    registerAsset({ id: 'DEMO', name: 'Demo', type: 'ETF', yahoo: 'DEMO.DE' }, new Array(HISTORY_DAYS).fill(100), new Array(HISTORY_DAYS).fill(false));
  `);

  const result = await rt.evaluate(`fetchStockHistory(null, ['DEMO'])`);

  assert.deepEqual(JSON.parse(JSON.stringify(result.updated)), ['DEMO']);
  assert.deepEqual(calls, ['/api/market-chart?symbol=DEMO.DE', '/api/market-chart']);
});

test('canonieke aandelenverversing gebruikt Alpha alleen na een mislukte marktbrug', async () => {
  const calls = [];
  const response = (body, ok = true) => ({
    ok,
    headers: { get: () => 'application/json' },
    json: async () => body,
  });
  const rt = createRuntime(FILES, {
    fetchImpl: async (url, options) => {
      const target = String(url);
      calls.push(target);
      if (target.startsWith('/api/market-chart?')) return response({ error: 'niet beschikbaar' }, false);
      if (target.startsWith('/api/alpha-vantage?')) {
        assert.equal(options.credentials, 'same-origin');
        return response({ 'Time Series (Daily)': {
          '2026-08-01': { '4. close': '101.25' },
          '2026-07-31': { '4. close': '100.50' },
        } });
      }
      throw new Error(`Onverwachte providercall: ${target}`);
    },
  });
  rt.evaluate(`
    location.protocol = 'https:';
    registerAsset({ id: 'DEMO', name: 'Demo', type: 'ETF', yahoo: 'DEMO.DE' }, new Array(HISTORY_DAYS).fill(100), new Array(HISTORY_DAYS).fill(false));
  `);

  const result = await rt.evaluate(`fetchStockHistory(null, ['DEMO'])`);

  assert.deepEqual(JSON.parse(JSON.stringify(result.updated)), ['DEMO']);
  assert.equal(calls[0], '/api/market-chart?symbol=DEMO.DE');
  assert.match(calls[1], /^\/api\/alpha-vantage\?/);
  assert.equal(calls.some(call => call === '/api/alpha-session'), false);
});

test('kortstondige Alpha-sessie blijft alleen als laatste noodroute beschikbaar', async () => {
  const calls = [];
  const response = (body, ok = true) => ({
    ok,
    headers: { get: () => 'application/json' },
    json: async () => body,
  });
  const rt = createRuntime(FILES, {
    fetchImpl: async (url) => {
      const target = String(url);
      calls.push(target);
      if (target.startsWith('/api/alpha-vantage?')) return response({ error: 'tijdelijk niet beschikbaar' }, false);
      if (target === '/api/alpha-session') return response({ apiKey: 'SESSIONKEY123' });
      if (target.startsWith('https://www.alphavantage.co/query?')) {
        return response({ 'Time Series (Daily)': {
          '2026-08-01': { '4. close': '101.25' },
          '2026-07-31': { '4. close': '100.50' },
        } });
      }
      throw new Error(`Onverwachte providercall: ${target}`);
    },
  });
  rt.evaluate(`location.protocol = 'https:'`);

  const result = await rt.evaluate(`fetchAlphaVantageChart('MSFT')`);

  assert.equal(result.source, 'alpha');
  assert.match(calls[0], /^\/api\/alpha-vantage\?/);
  assert.equal(calls[1], '/api/alpha-session');
  assert.match(calls[2], /^https:\/\/www\.alphavantage\.co\/query\?/);
  assert.equal(rt.storage.getItem('vermogen_alpha_vantage_key_v1'), null);
});

test('een Alpha-daglimiet stopt extra Alpha-calls en plant een zesuursherpoging', async () => {
  let alphaCalls = 0;
  const rt = createRuntime(FILES, {
    fetchImpl: async url => {
      const target = String(url);
      if (target.startsWith('https://www.alphavantage.co/')) {
        alphaCalls++;
        return {
          ok: true,
          headers: { get: () => 'application/json' },
          json: async () => ({ Information: 'standard API rate limit is 25 requests per day' }),
        };
      }
      throw new TypeError('Yahoo CORS blocked');
    },
  });
  rt.evaluate(`
    setAlphaVantageApiKey('TESTKEY123456');
    registerAsset({ id: 'ONE', name: 'One', type: 'Aandeel' }, new Array(HISTORY_DAYS).fill(100), new Array(HISTORY_DAYS).fill(false));
    registerAsset({ id: 'TWO', name: 'Two', type: 'Aandeel' }, new Array(HISTORY_DAYS).fill(100), new Array(HISTORY_DAYS).fill(false));
  `);

  const result = await rt.evaluate(`fetchStockHistory(null, ['ONE', 'TWO'])`);
  const now = 1_800_000_000_000;
  const retryAfter = rt.evaluate(`stockRateLimitRetryAfter(${now})`);

  assert.equal(result.rateLimited, true);
  assert.deepEqual(JSON.parse(JSON.stringify(result.failed)), ['ONE', 'TWO']);
  assert.equal(alphaCalls, 1);
  assert.equal(retryAfter, now + 6 * 60 * 60 * 1000);
  rt.evaluate(`savePriceRefreshMeta({ stockRetryAfter: ${retryAfter} })`);
  assert.equal(rt.evaluate(`loadPriceRefreshMeta().stockRetryAfter`), retryAfter);
  assert.equal(retryAfter > now + 6 * 60 * 60 * 1000 - 1, true);
  assert.equal(retryAfter > now + 6 * 60 * 60 * 1000, false);
});

test('automatisch verversen staat standaard aan, blijft uitschakelbaar en heeft vaste vensters', () => {
  const rt = createRuntime(FILES);
  const now = 1_800_000_000_000;

  assert.equal(rt.evaluate('autoRefreshEnabled()'), true);
  assert.equal(rt.evaluate('networkConsentEnabled()'), true);
  rt.evaluate('setAutoRefreshEnabled(false)');
  assert.equal(rt.evaluate('autoRefreshEnabled()'), false);
  assert.equal(rt.evaluate('networkConsentEnabled()'), true);
  assert.equal(rt.evaluate(`isPriceRefreshDue(${now - 30 * 60 * 1000}, CRYPTO_AUTO_REFRESH_MS, ${now})`), false);
  assert.equal(rt.evaluate(`isPriceRefreshDue(${now - 61 * 60 * 1000}, CRYPTO_AUTO_REFRESH_MS, ${now})`), true);
  assert.equal(rt.evaluate(`isPriceRefreshDue(${now - 23 * 60 * 60 * 1000}, STOCK_AUTO_REFRESH_MS, ${now})`), false);
  assert.equal(rt.evaluate(`isPriceRefreshDue(${now - 25 * 60 * 60 * 1000}, STOCK_AUTO_REFRESH_MS, ${now})`), true);
});

test('nieuwe koersrouter probeert crypto en aandelen meteen opnieuw zonder een opt-out te wissen', () => {
  const previousAttempt = 1_799_999_000_000;
  const storage = new MemoryStorage({
    vermogen_price_runtime_defaults_v1: 'enabled',
    vermogen_network_consent_v1: 'no',
    vermogen_auto_refresh_v1: 'no',
    vermogen_price_refresh_meta_v1: JSON.stringify({
      cryptoAttemptAt: previousAttempt,
      stockAttemptAt: previousAttempt,
      lastError: 'oude melding',
    }),
  });
  const rt = createRuntime(FILES, { storage });

  assert.equal(rt.evaluate('networkConsentEnabled()'), false);
  assert.equal(rt.evaluate('autoRefreshEnabled()'), false);
  assert.equal(rt.evaluate('loadPriceRefreshMeta().cryptoAttemptAt'), 0);
  assert.equal(rt.evaluate('loadPriceRefreshMeta().stockAttemptAt'), 0);
  assert.equal(rt.evaluate('loadPriceRefreshMeta().lastError'), '');
  assert.equal(storage.getItem('vermogen_price_routing_v9'), 'enabled');
});

test('canonieke app deelt uitsluitend opgeslagen openbare EUR-koershistorie met de eigen marktcache', async () => {
  const calls = [];
  const storage = new MemoryStorage({
    vermogen_livehist_v2: JSON.stringify({
      DEMO: {
        at: Date.parse('2026-08-02T13:00:00Z'),
        quoteAt: Date.parse('2026-08-02T12:00:00Z'),
        points: [['2026-08-01', 100.5], ['2026-08-02', 101.25]],
        src: 'alpha',
        verified: true,
      },
    }),
  });
  const rt = createRuntime(FILES, {
    storage,
    now: '2026-08-03T12:00:00Z',
    fetchImpl: async (url, options) => {
      calls.push({ url: String(url), options });
      return { ok: true, status: 204, headers: { get: () => '' } };
    },
  });
  rt.evaluate(`
    location.protocol = 'https:';
    registerAsset({ id: 'DEMO', name: 'Demo ETF', type: 'ETF', yahoo: 'DEMO.DE' }, new Array(HISTORY_DAYS).fill(100), new Array(HISTORY_DAYS).fill(false));
  `);

  const result = await rt.evaluate(`seedHostedMarketCacheFromStoredHistory()`);
  const payload = JSON.parse(calls[0].options.body);

  assert.deepEqual(JSON.parse(JSON.stringify(result)), { published: ['DEMO'], failed: [] });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/market-chart');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.credentials, 'same-origin');
  assert.deepEqual(Object.keys(payload).sort(), ['currency', 'name', 'points', 'quoteAt', 'source', 'symbol']);
  assert.equal(payload.symbol, 'DEMO.DE');
  assert.equal(payload.currency, 'EUR');
  assert.equal(payload.source, 'alpha');
  assert.deepEqual(payload.points.map(point => point[1]), [100.5, 101.25]);
  assert.equal('transactions' in payload, false);
  assert.equal('quantity' in payload, false);
});

test('een verouderde lokale bronkoers wordt niet opnieuw naar de gedeelde cache gepubliceerd', async () => {
  let calls = 0;
  const now = Date.parse('2026-08-03T12:00:00Z');
  const storage = new MemoryStorage({
    vermogen_livehist_v2: JSON.stringify({
      OLD: {
        at: now - 60_000,
        quoteAt: now - 5 * 24 * 60 * 60 * 1000,
        points: [['2026-07-29', 88]],
        src: 'alpha',
        verified: true,
      },
    }),
  });
  const rt = createRuntime(FILES, {
    storage,
    now,
    fetchImpl: async () => { calls++; throw new Error('verouderde koers mag niet worden gepubliceerd'); },
  });
  rt.evaluate(`
    location.protocol = 'https:';
    registerAsset({ id: 'OLD', name: 'Oude koers', type: 'Aandeel' }, new Array(HISTORY_DAYS).fill(88), new Array(HISTORY_DAYS).fill(false));
  `);

  const result = await rt.evaluate(`seedHostedMarketCacheFromStoredHistory()`);

  assert.deepEqual(JSON.parse(JSON.stringify(result)), { published: [], failed: [] });
  assert.equal(calls, 0);
});

test('geïmporteerde ETF-tickers krijgen de beursnotatie uit catalogus of hint', () => {
  const rt = createRuntime(['js/data.js', 'js/catalog.js', 'js/importer.js']);

  assert.equal(rt.evaluate(`configuredStockSymbol({ id: 'VWCE', type: 'ETF' })`), 'VWCE.DE');
  assert.equal(rt.evaluate(`alphaVantageSymbol(configuredStockSymbol({ id: 'VWCE', type: 'ETF' }))`), 'VWCE.DEX');
  assert.equal(rt.evaluate(`configuredStockSymbol({ id: 'ISPA', type: 'ETF' })`), 'ISPA.DE');
  assert.equal(rt.evaluate(`configuredStockSymbol({ id: 'CONX', type: 'Aandeel' })`), 'CNXX');
  assert.equal(rt.evaluate(`configuredStockSymbol({ id: 'CONX', type: 'Aandeel', yahoo: 'CONX' }, { CONX: 'CONX' })`), 'CNXX');
});

test('Yahoo accepteert geldige korte historie van een nieuwe notering', async () => {
  const timestamps = Array.from({ length: 5 }, (_, i) => 1_780_000_000 + i * 86_400);
  const closes = timestamps.map((_, i) => 20 + i);
  const rt = createRuntime(FILES, {
    fetchImpl: async () => ({
      ok: true,
      headers: { get: () => 'application/json' },
      json: async () => ({
        chart: { result: [{
          timestamp: timestamps,
          indicators: { quote: [{ close: closes }] },
          meta: { currency: 'USD', shortName: 'Nieuwe notering' },
        }] },
      }),
    }),
  });
  rt.storage.setItem('vermogen_network_consent_v1', 'yes');

  const result = await rt.evaluate(`fetchYahooChart('SPCX')`);

  assert.equal(result.points.length, 5);
  assert.equal(result.currency, 'USD');
  assert.equal(result.name, 'Nieuwe notering');
});

test('file-app gebruikt eerst de lokale koersbrug en verstuurt alleen het symbool', async () => {
  const urls = [];
  const rt = createRuntime(FILES, {
    fetchImpl: async url => {
      urls.push(String(url));
      return {
        ok: true,
        headers: { get: () => 'application/json' },
        json: async () => ({ _vermogenSource: 'nasdaq', chart: { result: [{
          timestamp: [1_780_000_000],
          indicators: { quote: [{ close: [25] }] },
          meta: { currency: 'EUR', shortName: 'Lokale koers' },
        }] } }),
      };
    },
  });
  rt.evaluate(`location.protocol = 'file:'`);

  const result = await rt.evaluate(`fetchYahooChart('SAFE.DE')`);

  assert.equal(result.points.length, 1);
  assert.equal(result.source, 'nasdaq');
  assert.deepEqual(urls, ['http://127.0.0.1:8643/api/yahoo-chart?symbol=SAFE.DE']);
});

test('localhost-app gebruikt eveneens de lokale koersbrug', async () => {
  const urls = [];
  const rt = createRuntime(FILES, {
    fetchImpl: async url => {
      urls.push(String(url));
      return {
        ok: true,
        headers: { get: () => 'application/json' },
        json: async () => ({ chart: { result: [{
          timestamp: [1_780_000_000],
          indicators: { quote: [{ close: [25] }] },
          meta: { currency: 'EUR', shortName: 'Lokale koers' },
        }] } }),
      };
    },
  });
  rt.evaluate(`location.protocol = 'http:'; location.hostname = 'localhost'; location.port = '8642'`);

  const result = await rt.evaluate(`fetchYahooChart('SAFE.DE')`);

  assert.equal(result.points.length, 1);
  assert.deepEqual(urls, ['http://127.0.0.1:8643/api/yahoo-chart?symbol=SAFE.DE']);
});

test('Yahoo wijst een lege koersreeks beheerst af', async () => {
  const rt = createRuntime(FILES, {
    fetchImpl: async () => ({
      ok: true,
      headers: { get: () => 'application/json' },
      json: async () => ({
        chart: { result: [{
          timestamp: [1_780_000_000],
          indicators: { quote: [{ close: [null] }] },
          meta: { currency: 'EUR', regularMarketPrice: 10 },
        }] },
      }),
    }),
  });
  rt.storage.setItem('vermogen_network_consent_v1', 'yes');

  assert.equal(await rt.evaluate(`fetchYahooChart('EMPTY')`), null);
});

test('automatische dagkoersen selecteren posities vóór maximaal tien oude assets', () => {
  const now = 1_800_000_000_000;
  const stockWindow = 24 * 60 * 60 * 1000;
  const liveHistory = Object.fromEntries(Array.from({ length: 12 }, (_, i) => {
    const id = 'S' + String(i).padStart(2, '0');
    const at = i === 11 ? now - stockWindow / 2 : now - 2 * stockWindow + i * 1000;
    return [id, { at, quoteAt: at, points: [['2027-01-01', 100]], src: 'yahoo', verified: true }];
  }));
  liveHistory.S01.at = now - 3 * stockWindow;
  liveHistory.S01.quoteAt = now - 3 * stockWindow;
  const storage = new MemoryStorage({
    vermogen_livehist_v2: JSON.stringify(liveHistory),
    vermogen_transactions_v4: JSON.stringify([
      { id: 'held', date: '2026-01-01T12:00:00.000Z', type: 'buy', asset: 'S10', qty: 1, price: 100, external: true },
    ]),
  });
  const rt = createRuntime(FILES, { storage });
  rt.evaluate(`Array.from({ length: 12 }, (_, i) => {
    const id = 'S' + String(i).padStart(2, '0');
    registerAsset({ id, name: id, type: 'Aandeel' }, new Array(HISTORY_DAYS).fill(100), new Array(HISTORY_DAYS).fill(true));
  })`);

  const selected = rt.evaluate(`autoStockRefreshIds(${now})`);
  assert.equal(selected.length, 10);
  assert.equal(selected[0], 'S10');
  assert.equal(selected[1], 'S01');
  assert.equal(selected[2], 'S00');
  assert.equal(selected.includes('S10'), true);
  assert.equal(selected.includes('S11'), false);
});

test('automatische aandelenroute negeert recente metadata als de markt geen waargenomen bronkoers bevat', () => {
  const now = 1_800_000_000_000;
  const storage = new MemoryStorage({
    vermogen_livehist_v2: JSON.stringify({
      MISS: {
        at: now - 5 * 60 * 1000,
        quoteAt: now - 5 * 60 * 1000,
        points: [['2027-01-01', 100]],
        src: 'import',
        verified: true,
      },
    }),
    vermogen_transactions_v4: JSON.stringify([
      { id: 'held-miss', date: '2026-01-01T12:00:00.000Z', type: 'buy', asset: 'MISS', qty: 1, price: 100, external: true },
    ]),
  });
  const rt = createRuntime(FILES, { storage });
  rt.evaluate(`registerAsset({ id: 'MISS', name: 'Ontbrekende koers', type: 'Aandeel' }, new Array(HISTORY_DAYS).fill(100), new Array(HISTORY_DAYS).fill(false))`);

  assert.deepEqual(JSON.parse(JSON.stringify(rt.evaluate(`autoStockRefreshIds(${now})`))), ['MISS']);
});

test('CoinGecko-historie gebruikt de ondersteunde publieke limiet van 365 dagen', async () => {
  const now = Date.now();
  const history = Array.from({ length: 365 }, (_, index) => [
    now - (364 - index) * 86400000,
    40000 + index,
  ]);
  let requestedUrl = '';
  const storage = new MemoryStorage({ vermogen_network_consent_v1: 'yes' });
  const rt = createRuntime(FILES, {
    storage,
    fetchImpl: async url => {
      requestedUrl = String(url);
      return { ok: true, status: 200, json: async () => ({ prices: history }) };
    },
  });
  rt.evaluate(`registerAsset({ id: 'BTC', name: 'Bitcoin', type: 'Crypto' }, new Array(HISTORY_DAYS).fill(100), new Array(HISTORY_DAYS).fill(false))`);

  const result = await rt.evaluate('fetchLiveHistory()');

  assert.equal(result.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(result.updated)), ['BTC']);
  assert.match(requestedUrl, /days=365/);
  assert.doesNotMatch(requestedUrl, /days=1095/);
  assert.equal(JSON.parse(storage.getItem('vermogen_livehist_v2')).BTC.points.length, 365);
  assert.equal(rt.evaluate(`assetById('BTC').histSource`), 'live');
});

test('canonieke HTTPS-app haalt Yahoo-koersen via de eigen serverroute op', async () => {
  const calls = [];
  const rt = createRuntime(FILES, {
    fetchImpl: async (url, options) => {
      const target = String(url);
      calls.push(target);
      assert.match(target, /^\/api\/market-chart\?symbol=MSFT$/);
      assert.equal(options.credentials, 'same-origin');
      return {
        ok: true,
        headers: { get: () => 'application/json' },
        json: async () => ({ chart: { result: [{
          timestamp: [1_775_000_000, 1_775_086_400],
          indicators: { quote: [{ close: [100, 101] }] },
          meta: { currency: 'USD', shortName: 'Microsoft', regularMarketPrice: 101, regularMarketTime: 1_775_086_400 },
        }] } }),
      };
    },
  });
  rt.evaluate(`location.protocol = 'https:'`);

  const result = await rt.evaluate(`fetchYahooChart('MSFT')`);

  assert.equal(calls.length, 1);
  assert.equal(result.source, 'yahoo');
  assert.equal(result.points.length, 2);
});

test('watchlist gebruikt Alpha Vantage wanneer de browser Yahoo blokkeert', async () => {
  const storage = new MemoryStorage({
    vermogen_network_consent_v1: 'yes',
    vermogen_alpha_vantage_key_v1: 'TESTKEY123456',
  });
  const jsonResponse = body => ({
    ok: true,
    headers: { get: () => 'application/json' },
    json: async () => body,
  });
  let alphaCalls = 0;
  let yahooCalls = 0;
  const rt = createRuntime(['js/data.js', 'js/catalog.js', 'js/importer.js'], {
    storage,
    fetchImpl: async url => {
      const target = String(url);
      if (target.startsWith('https://query1.finance.yahoo.com/')) {
        yahooCalls++;
        throw new TypeError('CORS blocked');
      }
      if (target.includes('function=SYMBOL_SEARCH')) {
        throw new Error('Een gewone Amerikaanse ticker mag geen extra zoekrequest doen');
      }
      if (target.includes('function=TIME_SERIES_DAILY')) {
        alphaCalls++;
        return jsonResponse({ 'Time Series (Daily)': {
          '2026-07-10': { '4. close': '145.30' },
          '2026-07-09': { '4. close': '152.16' },
          '2026-07-08': { '4. close': '148.30' },
          '2026-07-07': { '4. close': '149.47' },
          '2026-07-06': { '4. close': '160.42' },
        } });
      }
      if (target.startsWith('https://api.frankfurter.dev/')) {
        return jsonResponse({ rates: { '2020-01-01': { EUR: 0.9 } } });
      }
      throw new Error(`Onverwachte URL: ${target}`);
    },
  });

  const result = await rt.evaluate(`addWatchAsset({ id: 'SPCX', name: 'SPCX', type: 'Aandeel' })`);

  assert.equal(result.ok, true);
  assert.equal(alphaCalls, 1);
  assert.equal(yahooCalls, 0);
  assert.equal(rt.evaluate(`assetById('SPCX').name`), 'SPCX');
  assert.equal(rt.evaluate(`assetById('SPCX').histSource`), 'alpha');
  assert.ok(Math.abs(rt.evaluate(`lastPrice('SPCX')`) - 130.77) < 1e-9);
  assert.equal(JSON.parse(storage.getItem('vermogen_livehist_v2')).SPCX.src, 'alpha');
});

test('dynamische CoinGecko-koppeling overleeft reload en bewaart de uurkoers', async () => {
  const storage = new MemoryStorage({ vermogen_network_consent_v1: 'yes' });
  const now = Date.now();
  const history = Array.from({ length: 35 }, (_, index) => [now - (34 - index) * 86400000, 10 + index]);
  const jsonResponse = body => ({ ok: true, status: 200, json: async () => body });
  const first = createRuntime(['js/data.js', 'js/catalog.js', 'js/importer.js'], {
    storage,
    fetchImpl: async url => {
      assert.match(String(url), /\/coins\/privacy-coin\/market_chart/);
      return jsonResponse({ prices: history });
    },
  });

  const added = await first.evaluate(`addWatchAsset({ id: 'PRV', name: 'Privacy Coin', type: 'Crypto', cg: 'privacy-coin' })`);
  assert.equal(added.ok, true);
  assert.equal(JSON.parse(storage.getItem('vermogen_watchassets_v1'))[0].cg, 'privacy-coin');

  let liveUrl = '';
  const providerSeconds = Math.floor(Date.now() / 1000) - 30;
  const reload = createRuntime(['js/data.js', 'js/catalog.js', 'js/importer.js'], {
    storage,
    fetchImpl: async url => {
      liveUrl = String(url);
      return jsonResponse({ 'privacy-coin': { eur: 42.25, last_updated_at: providerSeconds } });
    },
  });
  reload.evaluate('loadWatchAssets(); applyLiveHistory()');
  const updated = await reload.evaluate('fetchLivePrices()');
  const saved = JSON.parse(storage.getItem('vermogen_livehist_v2')).PRV;

  assert.equal(JSON.stringify(updated), JSON.stringify(['PRV']));
  assert.match(liveUrl, /ids=privacy-coin/);
  assert.match(liveUrl, /include_last_updated_at=true/);
  assert.equal(reload.evaluate(`assetById('PRV').cg`), 'privacy-coin');
  assert.equal(reload.evaluate(`lastPrice('PRV')`), 42.25);
  assert.equal(saved.cg, 'privacy-coin');
  assert.equal(saved.quoteAt, providerSeconds * 1000);
  assert.ok(saved.points.some(([date, price]) => /^\d{4}-\d{2}-\d{2}$/.test(date) && price === 42.25));
});

test('een opgeslagen spotkoers herschaalt geïmporteerde historie niet bij reload', async () => {
  const storage = new MemoryStorage({ vermogen_network_consent_v1: 'yes' });
  const response = { bitcoin: { eur: 200, last_updated_at: Math.floor(Date.now() / 1000) } };
  const first = createRuntime(FILES, {
    storage,
    fetchImpl: async () => ({ ok: true, json: async () => response }),
  });
  first.evaluate(`registerAsset({ id: 'BTC', name: 'Bitcoin', type: 'Crypto', histSource: 'import' }, Array.from({ length: HISTORY_DAYS }, (_, i) => 100 + i / 100), new Array(HISTORY_DAYS).fill(true))`);
  await first.evaluate('fetchLivePrices()');
  assert.equal(JSON.parse(storage.getItem('vermogen_livehist_v2')).BTC.spotOnly, true);

  const reload = createRuntime(FILES, { storage });
  const result = reload.evaluate(`(() => {
    registerAsset({ id: 'BTC', name: 'Bitcoin', type: 'Crypto', histSource: 'import' }, Array.from({ length: HISTORY_DAYS }, (_, i) => 100 + i / 100), new Array(HISTORY_DAYS).fill(true));
    applyLiveHistory();
    return { first: MARKET.prices.BTC[0], last: lastPrice('BTC'), source: assetById('BTC').histSource };
  })()`);
  assert.equal(result.first, 100);
  assert.equal(result.last, 200);
  assert.equal(result.source, 'import');
});

test('gedateerde marktdata blijft na een week aan de oorspronkelijke kalenderdag gekoppeld', () => {
  const storage = new MemoryStorage();
  const history = Array.from({ length: 30 }, (_, index) => ({
    date: `2026-06-${String(17 + index).padStart(2, '0')}`,
    price: 90 + index,
  }));
  // Corrigeer de laatste zestien datums naar juli, zodat de reeks exact op
  // 16 juli eindigt zonder van de hostklok afhankelijk te zijn.
  for (let index = 14; index < history.length; index++) {
    history[index].date = `2026-07-${String(index - 13).padStart(2, '0')}`;
  }
  const payload = JSON.stringify({
    transactions: [{ id: 'dated', date: '2026-07-16', side: 'buy', ticker: 'SAFE', quantity: 1, price: 100 }],
    histories: { SAFE: history },
  });
  const first = createRuntime(FILES, { storage, now: '2026-07-16T12:00:00+02:00' });
  assert.equal(first.evaluate(`importPortfolioJSON(${JSON.stringify(payload)}, { confirmed: true }).ok`), true);
  const stored = JSON.parse(storage.getItem('vermogen_custom_v2')).market.SAFE;
  assert.match(stored.startDate, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(stored.quality.at(-1), 'o');

  const later = createRuntime(FILES, { storage, now: '2026-07-23T12:00:00+02:00' });
  const result = later.evaluate(`(() => {
    const original = dateToIndexUnclamped(localDateFromKey('2026-07-16'));
    return {
      originalDate: localDateKey(MARKET.dates[original]),
      originalPrice: MARKET.prices.SAFE[original],
      originalQuality: priceQualityAt('SAFE', original),
      currentPrice: lastPrice('SAFE'),
      currentQuality: priceQualityAt('SAFE', HISTORY_DAYS - 1),
    };
  })()`);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    originalDate: '2026-07-16', originalPrice: 119, originalQuality: 'observed',
    currentPrice: 119, currentQuality: 'reconstructed',
  });
});

test('legacy positionele marktdata migreert fail-closed zonder transacties te wissen', () => {
  const prices = new Array(1095).fill(100);
  const storage = new MemoryStorage({
    vermogen_mode: 'import',
    vermogen_custom_v1: JSON.stringify({
      schemaVersion: 3,
      assets: [{ id: 'OLD', name: 'Oud', type: 'ETF', histSource: 'import' }],
      prices: { OLD: prices }, provenance: { OLD: new Array(1095).fill(true) },
      report: { date: '2026-07-16T12:00:00.000Z' },
    }),
    vermogen_transactions_v4: JSON.stringify([{ id: 'old-buy', date: '2026-07-01', type: 'buy', asset: 'OLD', qty: 1, price: 100, external: true }]),
  });
  const rt = createRuntime(FILES, { storage, now: '2026-07-23T12:00:00+02:00' });
  const result = rt.evaluate(`({
    observed: observedCoverage('OLD'),
    reliable: marketCoverage('OLD'),
    warning: IMPORT_REPORT.migrationWarning,
    txCount: loadTransactions().length,
  })`);
  assert.equal(result.observed, 0);
  assert.equal(result.reliable, 0);
  assert.match(result.warning, /niet hard worden bewezen/);
  assert.equal(result.txCount, 1);
  assert.ok(storage.getItem('vermogen_custom_v2'));
  assert.ok(storage.getItem('vermogen_custom_v1'));
});

test('spotupdates bouwen datumvaste daghistorie op in plaats van dezelfde index te overschrijven', async () => {
  const storage = new MemoryStorage({ vermogen_network_consent_v1: 'yes' });
  const response = (price, timestamp) => ({ bitcoin: { eur: price, last_updated_at: Math.floor(Date.parse(timestamp) / 1000) } });
  const first = createRuntime(FILES, {
    storage, now: '2026-07-16T12:00:00+02:00',
    fetchImpl: async () => ({ ok: true, json: async () => response(100, '2026-07-16T10:00:00Z') }),
  });
  first.evaluate(`registerAsset({ id: 'BTC', name: 'Bitcoin', type: 'Crypto' }, new Array(HISTORY_DAYS).fill(90), new Array(HISTORY_DAYS).fill(false))`);
  await first.evaluate('fetchLivePrices()');

  const second = createRuntime(FILES, {
    storage, now: '2026-07-17T12:00:00+02:00',
    fetchImpl: async () => ({ ok: true, json: async () => response(110, '2026-07-17T10:00:00Z') }),
  });
  second.evaluate(`registerAsset({ id: 'BTC', name: 'Bitcoin', type: 'Crypto' }, new Array(HISTORY_DAYS).fill(90), new Array(HISTORY_DAYS).fill(false)); applyLiveHistory()`);
  await second.evaluate('fetchLivePrices()');
  const points = JSON.parse(storage.getItem('vermogen_livehist_v2')).BTC.points;
  assert.deepEqual(points.slice(-2), [['2026-07-16', 100], ['2026-07-17', 110]]);
});

test('forward-filled marktdagen blijven carried en worden niet als waarneming gelabeld', () => {
  const rt = createRuntime(FILES, { now: '2026-07-14T12:00:00+02:00' });
  const result = rt.evaluate(`(() => {
    registerAsset({ id: 'WKND', name: 'Weekend', type: 'ETF' }, new Array(HISTORY_DAYS).fill(90));
    mergeRealHistory('WKND', [['2026-07-10', 100], ['2026-07-13', 110]], { source: 'test' });
    const quality = date => priceQualityAt('WKND', dateToIndexUnclamped(localDateFromKey(date)));
    return { friday: quality('2026-07-10'), saturday: quality('2026-07-11'), sunday: quality('2026-07-12'), monday: quality('2026-07-13') };
  })()`);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    friday: 'observed', saturday: 'carried', sunday: 'carried', monday: 'observed',
  });
});

test('backuprestore bewaart apparaatvoorkeuren voor privacy, thema en providers', () => {
  const rt = createRuntime(FILES);
  const result = rt.evaluate(`(() => {
    const prices = new Array(HISTORY_DAYS).fill(100);
    const backup = {
      schemaVersion: 2,
      meta: { app: 'Vermogen', kind: 'vermogen-backup' },
      state: {
        transactions: [{ id: 'x', date: new Date().toISOString(), type: 'buy', asset: 'ETF', qty: 1, price: 100 }],
        assets: [{ id: 'ETF', name: 'ETF', type: 'ETF', histSource: 'import' }],
        prices: { ETF: prices }, provenance: { ETF: new Array(HISTORY_DAYS).fill(true) },
        watchlist: ['ETF'], alerts: [{ id: 'a', asset: 'ETF', metric: 'price', op: '>', threshold: 120 }],
        dcaPlans: [], watchAssets: [], liveHistory: {}, yahooMap: {},
      },
    };
    localStorage.setItem(NETWORK_CONSENT_KEY, 'no');
    setAutoRefreshEnabled(false);
    localStorage.setItem('vermogen_theme_v1', 'light');
    setAlphaVantageApiKey('PERSONAL123');
    savePriceRefreshMeta({ cryptoSuccessAt: Date.now() });
    const preview = importPortfolioJSON(JSON.stringify(backup));
    const beforeConfirm = {
      consent: localStorage.getItem(NETWORK_CONSENT_KEY),
      automatic: localStorage.getItem(AUTO_REFRESH_KEY),
      transactions: localStorage.getItem(TX_KEY),
    };
    const applied = importPortfolioJSON(JSON.stringify(backup), { confirmed: true });
    return { preview, beforeConfirm, applied };
  })()`);
  assert.equal(result.preview.needsConfirmation, true);
  assert.equal(result.beforeConfirm.consent, 'no');
  assert.equal(result.beforeConfirm.automatic, 'no');
  assert.equal(result.beforeConfirm.transactions, null);
  assert.equal(result.applied.ok, true);
  assert.deepEqual(JSON.parse(rt.storage.getItem('vermogen_watchlist_v1')), ['ETF']);
  assert.equal(rt.storage.getItem('vermogen_network_consent_v1'), 'no');
  assert.equal(rt.storage.getItem('vermogen_auto_refresh_v1'), 'no');
  assert.equal(rt.storage.getItem('vermogen_theme_v1'), 'light');
  assert.equal(rt.storage.getItem('vermogen_alpha_vantage_key_v1'), 'PERSONAL123');
  assert.equal(rt.storage.getItem('vermogen_price_runtime_defaults_v1'), 'enabled');
  assert.equal(rt.storage.getItem('vermogen_price_refresh_meta_v1'), null);
});

test('schema-v3-backup herstelt alle boekingstypen en brokerreconciliatie', () => {
  const rt = createRuntime(FILES);
  const result = rt.evaluate(`(() => {
    const prices = new Array(HISTORY_DAYS).fill(100);
    const provenance = new Array(HISTORY_DAYS).fill(true);
    const backup = {
      schemaVersion: 3,
      meta: { app: 'Vermogen', kind: 'vermogen-backup' },
      state: {
        transactions: [
          { id: 'd', date: '2026-01-01', type: 'deposit', amount: 1000 },
          { id: 'b', date: '2026-01-02', type: 'buy', asset: 'ETF', qty: 5, price: 100, fee: 2, external: false },
          { id: 'i', date: '2026-01-03', type: 'dividend', asset: 'ETF', amount: 10 },
        ],
        assets: [{ id: 'ETF', name: 'ETF', type: 'ETF', histSource: 'import' }],
        prices: { ETF: prices }, provenance: { ETF: provenance },
        watchlist: [], alerts: [], dcaPlans: [], watchAssets: [], liveHistory: {}, yahooMap: {},
        reconciliation: { assets: { ETF: 5 }, cash: 508, date: '2026-07-01T12:00:00.000Z' },
      },
    };
    const restored = importPortfolioJSON(JSON.stringify(backup), { confirmed: true });
    return {
      restored,
      txs: JSON.parse(localStorage.getItem(TX_KEY)),
      reconciliation: JSON.parse(localStorage.getItem(RECONCILIATION_KEY)),
    };
  })()`);
  assert.equal(result.restored.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(result.txs.map(tx => tx.type))), ['deposit', 'buy', 'dividend']);
  assert.equal(result.txs[1].external, false);
  assert.equal(result.reconciliation.assets.ETF, 5);
  assert.equal(result.reconciliation.cash, 508);
});

test('schema-v4-backup herstelt marktdata op de oorspronkelijke datum', () => {
  const storage = new MemoryStorage();
  const source = createRuntime(FILES, { now: '2026-07-16T12:00:00+02:00' });
  const market = source.evaluate(`(() => {
    const prices = new Array(HISTORY_DAYS).fill(100);
    const quality = new Array(HISTORY_DAYS).fill(PRICE_QUALITY.RECONSTRUCTED);
    quality[HISTORY_DAYS - 1] = PRICE_QUALITY.OBSERVED;
    registerAsset({ id: 'V4', name: 'Versie vier', type: 'ETF', histSource: 'import' }, prices, quality.map(qualityIsReliable), quality, { source: 'import' });
    return serializeMarketSeries('V4');
  })()`);
  const backup = {
    schemaVersion: 4,
    meta: { app: 'Vermogen', kind: 'vermogen-backup', exportedAt: '2026-07-16T12:00:00.000Z' },
    state: {
      transactions: [{ id: 'v4-buy', date: '2026-07-16', type: 'buy', asset: 'V4', qty: 1, price: 100, external: true }],
      assets: [{ id: 'V4', name: 'Versie vier', type: 'ETF', histSource: 'import' }],
      market: { V4: market }, watchlist: [], alerts: [], dcaPlans: [], watchAssets: [], liveHistory: {}, yahooMap: {},
      targetAllocations: { V4: 75, CASH: 25 },
    },
  };
  const restore = createRuntime(FILES, { storage, now: '2026-07-23T12:00:00+02:00' });
  assert.equal(restore.evaluate(`importPortfolioJSON(${JSON.stringify(JSON.stringify(backup))}, { confirmed: true }).ok`), true);
  restore.evaluate('loadCustomData()');
  const result = restore.evaluate(`(() => {
    const original = dateToIndexUnclamped(localDateFromKey('2026-07-16'));
    return { original: priceQualityAt('V4', original), current: priceQualityAt('V4', HISTORY_DAYS - 1), price: lastPrice('V4') };
  })()`);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { original: 'observed', current: 'reconstructed', price: 100 });
  assert.deepEqual(JSON.parse(storage.getItem('vermogen_targets_v1')), { V4: 75, CASH: 25 });
});

test('een onbewezen schema-v4-datumanker kan observed-flags niet betrouwbaar maken', () => {
  const rt = createRuntime(FILES, { now: '2026-07-16T12:00:00+02:00' });
  const result = rt.evaluate(`(() => {
    registerAsset(
      { id: 'ANCHOR', name: 'Onbewezen anker', type: 'ETF' },
      new Array(HISTORY_DAYS).fill(100),
      new Array(HISTORY_DAYS).fill(true),
    );
    const stored = serializeMarketSeries('ANCHOR');
    stored.anchorConfidence = 'unverified';
    stored.quality = 'o'.repeat(HISTORY_DAYS);
    const parsed = normalizeMarketSeriesEntry(stored, 'ANCHOR');
    return {
      anchor: parsed.stored.anchorConfidence,
      observed: parsed.quality.filter(value => value === PRICE_QUALITY.OBSERVED).length,
      reconstructed: parsed.quality.filter(value => value === PRICE_QUALITY.RECONSTRUCTED).length,
    };
  })()`);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    anchor: 'unverified', observed: 0, reconstructed: 1095,
  });
});

test('legacy livehistorie gebruikt quoteAt als datumanker tijdens migratie', () => {
  const quoteAt = Date.parse('2026-07-16T10:00:00Z');
  const storage = new MemoryStorage({
    vermogen_livehist_v1: JSON.stringify({ BTC: {
      at: quoteAt + 1000, quoteAt, points: [[1094, 42]], src: 'coingecko', cg: 'bitcoin', spotOnly: true,
    } }),
  });
  const rt = createRuntime(FILES, { storage, now: '2026-07-23T12:00:00+02:00' });
  const result = rt.evaluate(`(() => {
    registerAsset({ id: 'BTC', name: 'Bitcoin', type: 'Crypto' }, new Array(HISTORY_DAYS).fill(10));
    applyLiveHistory();
    const original = dateToIndexUnclamped(localDateFromKey('2026-07-16'));
    return { date: localDateKey(MARKET.dates[original]), quality: priceQualityAt('BTC', original), price: MARKET.prices.BTC[original], current: priceQualityAt('BTC', HISTORY_DAYS - 1) };
  })()`);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { date: '2026-07-16', quality: 'observed', price: 42, current: 'reconstructed' });
  assert.ok(storage.getItem('vermogen_livehist_v1'));
  assert.ok(storage.getItem('vermogen_livehist_v2'));
});

test('onbekende backupversies worden expliciet geweigerd', () => {
  const rt = createRuntime(FILES);
  const result = rt.evaluate(`importPortfolioJSON(JSON.stringify({ schemaVersion: 99, meta: { kind: 'vermogen-backup' }, state: {} }))`);
  assert.equal(result.ok, false);
  assert.match(result.error, /Backupversie 99/);
});
