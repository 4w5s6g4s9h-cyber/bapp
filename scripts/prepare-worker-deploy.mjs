/**
 * Zet de eigen Cloudflare-deploy klaar.
 *
 * De Sites-bouw genereert `dist/server/wrangler.json` zonder routes: die build
 * is bedoeld voor een hostingpartij die zelf een hostnaam toewijst. Voor de
 * eigen Cloudflare-account moet de worker weten op welk custom domain hij komt
 * te staan. Dit script patcht uitsluitend die route in het gegenereerde
 * bestand, zodat de bouwstap zelf onaangeraakt blijft. De D1-binding wordt
 * eveneens pas hier definitief gekoppeld: de database-UUID is accountgebonden
 * en hoort dus niet in de openbare repository.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const configPath = path.join(root, 'dist', 'server', 'wrangler.json');
const migrationsSource = path.join(root, 'migrations');
const migrationsDestination = path.join(root, 'dist', 'server', 'migrations');

const hostname = process.env.BAPP_HOSTNAME || 'bapp.grandcappu.com';
const sitesSyncHostname = process.env.BAPP_SITES_SYNC_HOSTNAME || `sync.${hostname}`;
assert.match(
  hostname,
  /^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+$/,
  `BAPP_HOSTNAME is geen geldige hostnaam: ${hostname}`,
);
assert.match(
  sitesSyncHostname,
  /^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+$/,
  `BAPP_SITES_SYNC_HOSTNAME is geen geldige hostnaam: ${sitesSyncHostname}`,
);
assert.notEqual(sitesSyncHostname, hostname, 'De synchronisatie-host moet van de canonieke apphost verschillen.');

let raw;
try {
  raw = await fs.readFile(configPath, 'utf8');
} catch {
  throw new Error(`${path.relative(root, configPath)} ontbreekt — draai eerst \`npm run build:sites:artifact\`.`);
}

const config = JSON.parse(raw);
assert.equal(config.assets?.binding, 'ASSETS', 'Gegenereerde workerconfig mist de ASSETS-binding.');

const databaseId = String(process.env.BAPP_PORTFOLIO_D1_DATABASE_ID || '').trim();
assert.match(
  databaseId,
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  'BAPP_PORTFOLIO_D1_DATABASE_ID ontbreekt of is geen geldige D1-UUID.',
);
assert.ok(Array.isArray(config.d1_databases), 'Gegenereerde workerconfig mist de D1-configuratie.');
const database = config.d1_databases.find(entry => entry?.binding === 'PORTFOLIO_DB');
assert.ok(database, 'Gegenereerde workerconfig mist de PORTFOLIO_DB-binding.');
Object.assign(database, {
  database_name: 'bapp-portfolio',
  database_id: databaseId,
  migrations_dir: 'migrations',
});

const migrationStat = await fs.stat(migrationsSource).catch(() => null);
assert.ok(migrationStat?.isDirectory(), 'Map migrations/ ontbreekt.');
await fs.rm(migrationsDestination, { recursive: true, force: true });
await fs.cp(migrationsSource, migrationsDestination, { recursive: true, dereference: false });

// custom_domain laat Cloudflare zelf de DNS-record en het certificaat beheren;
// een gewone route zou een handmatig CNAME-record vereisen.
config.routes = [
  { pattern: hostname, custom_domain: true },
  { pattern: sitesSyncHostname, custom_domain: true },
];

await fs.writeFile(configPath, JSON.stringify(config));
console.log(`Workerdeploy voorbereid: ${config.name} → https://${hostname} en https://${sitesSyncHostname}.`);
