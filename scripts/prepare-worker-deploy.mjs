/**
 * Zet de eigen Cloudflare-deploy klaar.
 *
 * De Sites-bouw genereert `dist/server/wrangler.json` zonder routes: die build
 * is bedoeld voor een hostingpartij die zelf een hostnaam toewijst. Voor de
 * eigen Cloudflare-account moet de worker weten op welk custom domain hij komt
 * te staan. Dit script patcht uitsluitend die route in het gegenereerde
 * bestand, zodat de bouwstap zelf onaangeraakt blijft.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const configPath = path.join(root, 'dist', 'server', 'wrangler.json');

const hostname = process.env.BAPP_HOSTNAME || 'bapp.grandcappu.com';
assert.match(
  hostname,
  /^(?!-)[a-z0-9-]+(\.[a-z0-9-]+)+$/,
  `BAPP_HOSTNAME is geen geldige hostnaam: ${hostname}`,
);

let raw;
try {
  raw = await fs.readFile(configPath, 'utf8');
} catch {
  throw new Error(`${path.relative(root, configPath)} ontbreekt — draai eerst \`npm run build:sites:artifact\`.`);
}

const config = JSON.parse(raw);
assert.equal(config.assets?.binding, 'ASSETS', 'Gegenereerde workerconfig mist de ASSETS-binding.');

// custom_domain laat Cloudflare zelf de DNS-record en het certificaat beheren;
// een gewone route zou een handmatig CNAME-record vereisen.
config.routes = [{ pattern: hostname, custom_domain: true }];

await fs.writeFile(configPath, JSON.stringify(config));
console.log(`Workerdeploy voorbereid: ${config.name} → https://${hostname}`);
