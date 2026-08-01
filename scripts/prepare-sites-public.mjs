import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLIC_FILES } from './prepare-public-build.mjs';
import { renderStaticHeadersFile } from './sites-security-headers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publicRoot = path.join(root, 'public');
const trackerRoot = path.join(publicRoot, 'tracker');
const sitesOutput = path.join(root, 'dist');

await fs.rm(sitesOutput, { recursive: true, force: true });
await fs.rm(publicRoot, { recursive: true, force: true });
await fs.mkdir(trackerRoot, { recursive: true });

for (const file of PUBLIC_FILES) {
  const source = path.join(root, file);
  const sourceStat = await fs.lstat(source);
  assert.ok(sourceStat.isFile() && !sourceStat.isSymbolicLink(), `Sites-pad is geen regulier bestand: ${file}`);
  const target = path.join(trackerRoot, file);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.copyFile(source, target);
}

await fs.writeFile(path.join(publicRoot, '_headers'), renderStaticHeadersFile());

console.log(`Sites-assets opgebouwd: ${PUBLIC_FILES.length} goedgekeurde runtimebestanden in public/tracker/.`);
