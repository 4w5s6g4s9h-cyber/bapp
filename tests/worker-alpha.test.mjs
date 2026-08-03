import assert from 'node:assert/strict';
import test from 'node:test';
import { handleAlphaSessionRequest, handleAlphaVantageRequest } from '../worker/alpha-vantage.ts';

test('Alpha-sessie geeft alleen via GET een niet-cachebare geconfigureerde sleutel', async () => {
  const response = handleAlphaSessionRequest(
    new Request('https://example.test/api/alpha-session'),
    { ALPHA_VANTAGE_API_KEY: 'SESSIONKEY123' },
  );

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store, max-age=0');
  assert.equal(response.headers.get('pragma'), 'no-cache');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(await response.json(), { apiKey: 'SESSIONKEY123' });
});

test('Alpha-sessie weigert mutaties en ontbrekende configuratie', async () => {
  const mutation = handleAlphaSessionRequest(
    new Request('https://example.test/api/alpha-session', { method: 'POST' }),
    { ALPHA_VANTAGE_API_KEY: 'SESSIONKEY123' },
  );
  const missing = handleAlphaSessionRequest(
    new Request('https://example.test/api/alpha-session'),
    {},
  );

  assert.equal(mutation.status, 405);
  assert.equal(mutation.headers.get('allow'), 'GET');
  assert.equal(missing.status, 503);
  assert.match((await missing.json()).error, /niet geconfigureerd/);
});

test('Alpha-dagdata wordt tussen browserprofielen via de edgecache gedeeld', async () => {
  const originalFetch = globalThis.fetch;
  const originalCaches = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  const stored = new Map();
  let providerCalls = 0;

  globalThis.fetch = async url => {
    providerCalls++;
    assert.match(String(url), /^https:\/\/www\.alphavantage\.co\/query\?/);
    return Response.json({
      'Time Series (Daily)': {
        '2026-08-03': { '4. close': '101.25' },
        '2026-08-02': { '4. close': '100.50' },
      },
    });
  };
  Object.defineProperty(globalThis, 'caches', {
    configurable: true,
    value: { default: {
      async match(request) { return stored.get(request.url)?.clone(); },
      async put(request, response) { stored.set(request.url, response.clone()); },
    } },
  });

  try {
    const request = new Request('https://example.test/api/alpha-vantage?function=TIME_SERIES_DAILY&symbol=TSLA');
    const first = await handleAlphaVantageRequest(request, { ALPHA_VANTAGE_API_KEY: 'SESSIONKEY123' });
    const second = await handleAlphaVantageRequest(request, { ALPHA_VANTAGE_API_KEY: 'SESSIONKEY123' });

    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.deepEqual(await second.json(), await first.json());
    assert.equal(providerCalls, 1);
    assert.equal(stored.size, 1);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalCaches) Object.defineProperty(globalThis, 'caches', originalCaches);
    else delete globalThis.caches;
  }
});
