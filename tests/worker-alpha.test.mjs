import assert from 'node:assert/strict';
import test from 'node:test';
import { handleAlphaSessionRequest } from '../worker/alpha-vantage.ts';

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
