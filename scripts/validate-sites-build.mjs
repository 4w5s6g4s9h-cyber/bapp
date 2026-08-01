import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLIC_FILES } from './prepare-public-build.mjs';
import { SECURITY_HEADERS } from './sites-security-headers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distRoot = path.join(root, 'dist');
const trackerRoot = path.join(distRoot, 'client', 'tracker');
const privatePath = /(?:^|\/)(?:portfolio(?:.*\.json| JSON)|Uitdraai en huidige portfolio|Transactions\.csv|Volledige geschiedenis\.csv)/i;

async function listFiles(directory, prefix = '') {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const relative = path.posix.join(prefix, entry.name);
    const fullPath = path.join(directory, entry.name);
    assert.ok(!entry.isSymbolicLink(), `Sites-artifact bevat een symbolische link: ${relative}`);
    if (entry.isDirectory()) files.push(...await listFiles(fullPath, relative));
    else files.push(relative);
  }
  return files;
}

await fs.access(path.join(distRoot, 'server', 'index.js'));
await fs.access(path.join(distRoot, '.openai', 'hosting.json'));

const workerConfig = JSON.parse(await fs.readFile(path.join(distRoot, 'server', 'wrangler.json'), 'utf8'));
assert.equal(workerConfig.assets?.binding, 'ASSETS', 'Sites-build mist de statische ASSETS-binding.');
assert.equal(workerConfig.assets?.run_worker_first, true, 'Sites-build laat statische responses buiten de beveiligingsworker omgaan.');

const trackerFiles = (await listFiles(trackerRoot)).sort();
assert.deepEqual(trackerFiles, [...PUBLIC_FILES].sort(), 'Sites tracker-map wijkt af van de publieke runtime-allowlist.');

const artifactFiles = await listFiles(distRoot);
assert.equal(artifactFiles.some(file => privatePath.test(file)), false, 'Sites-artifact bevat een bekend privépad.');

const headersFile = await fs.readFile(path.join(distRoot, 'client', '_headers'), 'utf8');
for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
  assert.ok(headersFile.includes(`  ${name}: ${value}`), `Sites static-assetregels missen ${name}.`);
}
assert.match(headersFile, /^\/\*$/m, 'Sites past de beveiligingsheaders niet op alle statische assets toe.');
assert.match(headersFile, /^\/tracker\/$[\s\S]*?Cache-Control: no-store/m, 'Sites voorkomt browsercaching van de tracker-HTML niet.');
assert.match(headersFile, /^\/tracker\/sw\.js$[\s\S]*?Cache-Control: no-cache/m, 'Sites dwingt hervalidatie van de tracker-service-worker niet af.');
assert.match(headersFile, /max-age=31536000, immutable/, 'Sites mist immutable caching voor content-hashed assets.');

const hostingSource = JSON.parse(await fs.readFile(path.join(root, '.openai', 'hosting.json'), 'utf8'));
const hostingBuild = JSON.parse(await fs.readFile(path.join(distRoot, '.openai', 'hosting.json'), 'utf8'));
assert.deepEqual(hostingBuild, hostingSource, 'Sites-build bevat niet de actuele hostingconfiguratie.');

console.log(`Sites-build gevalideerd: ${trackerFiles.length} goedgekeurde trackerbestanden, worker-first assets, serverentrypoint en hostingmetadata aanwezig.`);
