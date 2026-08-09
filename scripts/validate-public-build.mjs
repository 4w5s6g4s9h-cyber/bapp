import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLIC_FILES } from './prepare-public-build.mjs';
import { SECURITY_HEADERS } from './sites-security-headers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean);
const privatePath = /(?:^|\/)(?:portfolio(?:.*\.json| JSON)|Uitdraai en huidige portfolio|Transactions\.csv|Volledige geschiedenis\.csv)/i;
const leakedPaths = tracked.filter(file => privatePath.test(file));
assert.deepEqual(leakedPaths, [], `Privébestanden staan onder versiebeheer: ${leakedPaths.join(', ')}`);

const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const localRefs = [...html.matchAll(/(?:src|href)="([^"?#]+)(?:\?[^"#]*)?"/g)]
  .map(match => match[1])
  .filter(ref => !/^(?:https?:|data:|#)/.test(ref));
for (const ref of localRefs) {
  assert.ok(fs.existsSync(path.join(root, ref)), `Ontbrekend publiek bestand: ${ref}`);
  assert.ok(PUBLIC_FILES.includes(ref), `HTML verwijst naar bestand buiten de publicatie-allowlist: ${ref}`);
}

assert.equal(new Set(PUBLIC_FILES).size, PUBLIC_FILES.length, 'Publicatie-allowlist bevat duplicaten.');
for (const file of PUBLIC_FILES) {
  const stat = fs.lstatSync(path.join(root, file));
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `Publiek pad is geen regulier bestand: ${file}`);
  assert.doesNotMatch(file, privatePath, `Privépad staat in de publicatie-allowlist: ${file}`);
}

const versions = [...html.matchAll(/[?&]v=(\d+)/g)].map(match => match[1]);
assert.ok(versions.length > 1, 'Geen cache-bustingversies gevonden.');
assert.equal(new Set(versions).size, 1, 'index.html gebruikt verschillende cacheversies.');
const version = versions[0];
const serviceWorker = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
assert.match(serviceWorker, new RegExp(`vermogen-v${version}\\b`), 'Service-worker cacheversie loopt achter.');
assert.doesNotMatch(serviceWorker, new RegExp(`\\?v=(?!${version}\\b)\\d+`), 'Service-worker bevat een afwijkende assetversie.');
assert.match(serviceWorker, /clients\.matchAll\(\{\s*type:\s*['"]window['"]/, 'De service-worker zoekt bestaande tabs niet op bij een release.');
assert.match(serviceWorker, /client\.navigate\(updateUrl\.href\)/, 'Een geopende tab neemt een nieuwe release nog niet automatisch over.');
const appScript = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
assert.match(appScript, /searchParams\.delete\(['"]__app_update['"]\)/, 'De tijdelijke updateparameter blijft na automatisch herladen zichtbaar.');

const ciWorkflow = fs.readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8');
assert.match(ciWorkflow, /^\s{2}test:\s*$/m, 'CI mist de unit-/regressiecheck.');
assert.match(ciWorkflow, /^\s{2}sites-build:\s*$/m, 'CI mist de reproduceerbare Sites-build.');
assert.match(ciWorkflow, /^\s{2}browser-e2e:\s*$/m, 'CI mist de cross-browsercheck.');
assert.match(ciWorkflow, /run:\s*npm run build:sites:artifact\b/, 'CI bouwt en valideert het Sites-artifact niet.');
assert.match(ciWorkflow, /playwright install --with-deps chromium firefox webkit/, 'CI installeert niet alle ondersteunde browsers.');

assert.equal(fs.existsSync(path.join(root, '.github/workflows/pages.yml')), false, 'GitHub Pages mag niet naast de canonieke Sites-deployment actief blijven.');

const worker = fs.readFileSync(path.join(root, 'worker/index.ts'), 'utf8');
const trackerAssets = fs.readFileSync(path.join(root, 'worker/tracker-assets.ts'), 'utf8');
const securityConfig = fs.readFileSync(path.join(root, 'scripts/sites-security-headers.mjs'), 'utf8');
const home = fs.readFileSync(path.join(root, 'app/page.tsx'), 'utf8');
const viteConfig = fs.readFileSync(path.join(root, 'vite.config.ts'), 'utf8');
const hosting = JSON.parse(fs.readFileSync(path.join(root, '.openai', 'hosting.json'), 'utf8'));
for (const header of Object.keys(SECURITY_HEADERS)) {
  assert.match(securityConfig, new RegExp(`['\"]${header}['\"]`), `Gedeelde Sites-configuratie mist beveiligingsheader ${header}.`);
}
assert.match(securityConfig, /frame-ancestors 'none'/, 'Sites-CSP blokkeert framing niet.');
assert.match(worker, /sites-security-headers\.mjs/, 'Sites-worker gebruikt niet de gedeelde beveiligingsheaders.');
assert.match(worker, /url\.pathname === ["']\/["'][\s\S]*?Response\.redirect\(new URL\(["']\/tracker\/["']/, 'Sites-root verwijst niet naar de canonieke trackerdirectory.');
assert.doesNotMatch(worker, /Response\.redirect\(new URL\(["']\/tracker\/index\.html["']/, 'Sites mag niet naar index.html verwijzen; het assetplatform normaliseert dat terug naar de directory.');
assert.match(home, /redirect\(["']\/tracker\/["']\)/, 'De Sites-shell verwijst niet naar de canonieke trackerdirectory.');
assert.doesNotMatch(home, /tracker\/index\.html/, 'De Sites-shell mag niet naar een door het assetplatform te normaliseren indexbestand verwijzen.');
assert.match(viteConfig, /binding:\s*["']ASSETS["']/, 'Sites mist de expliciete ASSETS-binding voor worker-first responses.');
assert.match(viteConfig, /html_handling:\s*["']none["']/, 'Sites kan interne indexbestanden naar een niet-canonieke assetroute omleiden.');
assert.match(viteConfig, /run_worker_first:\s*true/, 'Sites laat statische trackerresponses buiten de beveiligingsworker omgaan.');
assert.equal(hosting.d1, 'PORTFOLIO_DB', 'De Sites-configuratie mist de centrale D1-binding.');
assert.match(viteConfig, /d1_databases/, 'De runtime koppelt de centrale D1-binding niet.');
assert.match(worker, /handlePortfolioRequest\(request, env\)/, 'De beveiligde portfolio-API is niet aan de Worker gekoppeld.');
assert.match(worker, /hard(enResponse)?\(request, await handler\.fetch/, 'Sites-responses lopen niet aantoonbaar door de headerhardening.');
assert.match(worker, /url\.pathname\.startsWith\(["']\/tracker\/["']\)[\s\S]*?getTrackerAssetResponse\(url\.pathname, request\.method\)/, 'Sites serveert de canonieke trackerroute niet vanuit de beveiligingsworker.');
const bundledTrackerFiles = [...trackerAssets.matchAll(/from\s+["']\.\.\/([^"']+)\?raw["']/g)].map(match => match[1]).sort();
assert.deepEqual(bundledTrackerFiles, [...PUBLIC_FILES].sort(), 'Workerbundel wijkt af van de expliciete tracker-allowlist.');
assert.match(trackerAssets, /method !== ["']GET["'] && method !== ["']HEAD["']/, 'Gebundelde trackerassets beperken HTTP-methodes niet.');
assert.match(trackerAssets, /TRACKER_ASSETS\[relativePath\]/, 'Gebundelde trackerassets gebruiken geen exacte allowlistlookup.');
assert.match(worker, /url\.pathname\.endsWith\(["']\/sw\.js["']\)[\s\S]*?Cache-Control["'], ["']no-cache/, 'Sites dwingt hervalidatie van de service worker niet af.');

console.log(`Publieke runtime gevalideerd: ${PUBLIC_FILES.length} allowlistbestanden, cache v${version}, Sites-kwaliteitspoort, centrale opslag en geen privépaden.`);
