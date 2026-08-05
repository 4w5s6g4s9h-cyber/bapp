import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
// Uit de bron afgeleid: deze tests gaan over het onderscheid tussen de huidige
// en een oudere appcache, niet over een specifiek versienummer.
const CURRENT_CACHE = source.match(/const CACHE = '([^']+)'/)?.[1];
assert.match(CURRENT_CACHE ?? '', /^vermogen-v\d+$/);

function serviceWorkerRuntime(initialCaches) {
  const listeners = new Map();
  const cacheNames = [...initialCaches];
  const navigations = [];
  let matchAllCalls = 0;

  const clients = {
    claim: async () => {},
    matchAll: async options => {
      matchAllCalls += 1;
      assert.equal(options.type, 'window');
      assert.equal(options.includeUncontrolled, true);
      return [{
        url: 'https://example.test/tracker/?portfolio=1',
        navigate: async url => { navigations.push(url); },
      }];
    },
  };

  const context = vm.createContext({
    URL,
    location: { origin: 'https://example.test' },
    caches: {
      keys: async () => [...cacheNames],
      delete: async key => {
        const index = cacheNames.indexOf(key);
        if (index >= 0) cacheNames.splice(index, 1);
        return index >= 0;
      },
      open: async () => ({ addAll: async () => {}, put: async () => {} }),
      match: async () => undefined,
    },
    self: {
      clients,
      skipWaiting: async () => {},
      addEventListener: (type, handler) => listeners.set(type, handler),
    },
  });
  new vm.Script(source, { filename: 'sw.js' }).runInContext(context);

  return {
    cacheNames,
    navigations,
    get matchAllCalls() { return matchAllCalls; },
    async activate() {
      let work;
      listeners.get('activate')({ waitUntil: promise => { work = promise; } });
      await work;
    },
  };
}

test('service-worker herlaadt bestaande tabs zelf wanneer een oudere appcache bestaat', async () => {
  const runtime = serviceWorkerRuntime(['vermogen-v20', CURRENT_CACHE]);
  await runtime.activate();

  assert.deepEqual(runtime.cacheNames, [CURRENT_CACHE]);
  assert.equal(runtime.matchAllCalls, 1);
  assert.equal(runtime.navigations.length, 1);
  const navigated = new URL(runtime.navigations[0]);
  assert.equal(navigated.searchParams.get('portfolio'), '1');
  assert.equal(navigated.searchParams.get('__app_update'), CURRENT_CACHE);
});

test('service-worker onderbreekt een eerste installatie niet met een herlaad', async () => {
  const runtime = serviceWorkerRuntime([CURRENT_CACHE]);
  await runtime.activate();

  assert.equal(runtime.matchAllCalls, 0);
  assert.deepEqual(runtime.navigations, []);
});
