import assert from 'node:assert/strict';
import test from 'node:test';
import { handleMarketChartRequest } from '../worker/market-chart.ts';

function yahooSparkPayload(symbol = 'TSLA') {
  return {
    spark: {
      result: [{
        symbol,
        response: [{
          timestamp: [1_775_000_000, 1_775_086_400],
          indicators: { quote: [{ close: [100, 101] }] },
          meta: {
            currency: 'USD',
            symbol,
            shortName: 'Test asset',
            regularMarketPrice: 101,
            regularMarketTime: 1_775_086_400,
          },
        }],
      }],
      error: null,
    },
  };
}

test('marktbrug gebruikt Yahoo Spark en deelt het resultaat via de edgecache', async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  const stored = new Map();
  let providerCalls = 0;

  globalThis.fetch = async url => {
    providerCalls++;
    assert.match(String(url), /^https:\/\/query1\.finance\.yahoo\.com\/v7\/finance\/spark\?/);
    return Response.json(yahooSparkPayload());
  };
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: { default: {
      async match(request) { return stored.get(request.url)?.clone(); },
      async put(request, response) { stored.set(request.url, response.clone()); },
    } },
  });

  try {
    const request = new Request('https://example.test/api/market-chart?symbol=tsla');
    const first = await handleMarketChartRequest(request);
    const second = await handleMarketChartRequest(request);
    const firstPayload = await first.json();
    const secondPayload = await second.json();

    assert.equal(first.status, 200);
    assert.equal(first.headers.get('cache-control'), 'no-store');
    assert.equal(firstPayload._vermogenSource, 'yahoo');
    assert.deepEqual(firstPayload.chart.result[0].indicators.quote[0].close, [100, 101]);
    assert.deepEqual(secondPayload, firstPayload);
    assert.equal(providerCalls, 1);
    assert.equal(stored.size, 1);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches) Object.defineProperty(globalThis, 'caches', originalCaches);
    else delete globalThis.caches;
  }
});

test('marktbrug weigert mutaties en ongeldige tickers vóór een providercall', async () => {
  const originalFetch = globalThis.fetch;
  let providerCalls = 0;
  globalThis.fetch = async () => { providerCalls++; throw new Error('mag niet worden aangeroepen'); };

  try {
    const mutation = await handleMarketChartRequest(new Request('https://example.test/api/market-chart?symbol=TSLA', { method: 'PUT' }));
    const invalid = await handleMarketChartRequest(new Request('https://example.test/api/market-chart?symbol=../../secret'));

    assert.equal(mutation.status, 405);
    assert.equal(invalid.status, 400);
    assert.equal(providerCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('geverifieerde browserhistorie wordt zonder portefeuilledata gedeeld en daarna via GET geleverd', async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  const stored = new Map();
  let providerCalls = 0;
  globalThis.fetch = async () => { providerCalls++; throw new Error('cache hoort providercall te voorkomen'); };
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: { default: {
      async match(request) { return stored.get(request.url)?.clone(); },
      async put(request, response) { stored.set(request.url, response.clone()); },
    } },
  });

  const now = Date.now();
  const body = {
    symbol: 'TSLA',
    currency: 'EUR',
    name: 'Tesla Inc',
    source: 'alpha',
    quoteAt: now - 60_000,
    points: [[now - 86_460_000, 299.5], [now - 60_000, 301.25]],
  };
  try {
    const post = await handleMarketChartRequest(new Request('https://example.test/api/market-chart', {
      method: 'POST',
      headers: { Origin: 'https://example.test', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }));
    const get = await handleMarketChartRequest(new Request('https://example.test/api/market-chart?symbol=TSLA'));
    const payload = await get.json();

    assert.equal(post.status, 204);
    assert.equal(get.status, 200);
    assert.equal(payload._vermogenSource, 'alpha');
    assert.equal(payload.chart.result[0].meta.currency, 'EUR');
    assert.deepEqual(payload.chart.result[0].indicators.quote[0].close, [299.5, 301.25]);
    assert.equal(providerCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches) Object.defineProperty(globalThis, 'caches', originalCaches);
    else delete globalThis.caches;
  }
});

test('gedeelde marktcache weigert cross-origin en ongeldige of te grote invoer', async () => {
  const valid = {
    symbol: 'TSLA', currency: 'EUR', name: 'Tesla', source: 'yahoo',
    quoteAt: Date.now(), points: [[Date.now() - 1000, 100]],
  };
  const crossOrigin = await handleMarketChartRequest(new Request('https://example.test/api/market-chart', {
    method: 'POST',
    headers: { Origin: 'https://evil.test', 'Content-Type': 'application/json' },
    body: JSON.stringify(valid),
  }));
  const invalid = await handleMarketChartRequest(new Request('https://example.test/api/market-chart', {
    method: 'POST',
    headers: { Origin: 'https://example.test', 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...valid, transactions: [{ asset: 'TSLA', qty: 2 }] }),
  }));
  const tooLarge = await handleMarketChartRequest(new Request('https://example.test/api/market-chart', {
    method: 'POST',
    headers: { Origin: 'https://example.test', 'Content-Type': 'application/json', 'Content-Length': String(300 * 1024) },
    body: JSON.stringify(valid),
  }));

  assert.equal(crossOrigin.status, 403);
  assert.equal(invalid.status, 400);
  assert.equal(tooLarge.status, 413);
});
