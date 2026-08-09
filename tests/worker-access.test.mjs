import assert from 'node:assert/strict';
import test from 'node:test';
import { webcrypto } from 'node:crypto';
import { requireCloudflareAccess, resetCloudflareAccessCacheForTests } from '../worker/access.ts';

const teamDomain = 'https://team.cloudflareaccess.com';
const audience = 'a'.repeat(64);

function base64Url(value) {
  const bytes = typeof value === 'string' ? Buffer.from(value) : Buffer.from(value);
  return bytes.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

async function signingKey(kid) {
  const pair = await webcrypto.subtle.generateKey({
    name: 'RSASSA-PKCS1-v1_5',
    modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]),
    hash: 'SHA-256',
  }, true, ['sign', 'verify']);
  const publicJwk = await webcrypto.subtle.exportKey('jwk', pair.publicKey);
  return {
    privateKey: pair.privateKey,
    publicJwk: { ...publicJwk, kid, use: 'sig', alg: 'RS256' },
  };
}

async function tokenFor(kid, privateKey) {
  const header = base64Url(JSON.stringify({ alg: 'RS256', kid, typ: 'JWT' }));
  const payload = base64Url(JSON.stringify({
    iss: teamDomain,
    aud: audience,
    sub: 'access-subject',
    email: 'persoon@example.test',
    exp: Math.floor(Date.now() / 1000) + 300,
  }));
  const message = `${header}.${payload}`;
  const signature = await webcrypto.subtle.sign(
    { name: 'RSASSA-PKCS1-v1_5' },
    privateKey,
    new TextEncoder().encode(message),
  );
  return `${message}.${base64Url(new Uint8Array(signature))}`;
}

test('Access haalt JWKS opnieuw op als een nieuw key-id tijdens rotatie verschijnt', async () => {
  const originalFetch = globalThis.fetch;
  const oldKey = await signingKey('old-key');
  const newKey = await signingKey('new-key');
  let keys = [oldKey.publicJwk];
  let fetches = 0;
  globalThis.fetch = async url => {
    assert.equal(String(url), `${teamDomain}/cdn-cgi/access/certs`);
    fetches++;
    return Response.json({ keys });
  };
  resetCloudflareAccessCacheForTests();
  const env = { CLOUDFLARE_ACCESS_TEAM_DOMAIN: teamDomain, CLOUDFLARE_ACCESS_AUD: audience };
  try {
    const oldIdentity = await requireCloudflareAccess(
      new Request('https://example.test/api/portfolio', { headers: { 'cf-access-jwt-assertion': await tokenFor('old-key', oldKey.privateKey) } }),
      env,
    );
    assert.deepEqual(oldIdentity, { subject: 'access-subject', email: 'persoon@example.test' });

    keys = [oldKey.publicJwk, newKey.publicJwk];
    const newIdentity = await requireCloudflareAccess(
      new Request('https://example.test/api/portfolio', { headers: { 'cf-access-jwt-assertion': await tokenFor('new-key', newKey.privateKey) } }),
      env,
    );
    assert.deepEqual(newIdentity, { subject: 'access-subject', email: 'persoon@example.test' });
    assert.equal(fetches, 2);
  } finally {
    globalThis.fetch = originalFetch;
    resetCloudflareAccessCacheForTests();
  }
});
