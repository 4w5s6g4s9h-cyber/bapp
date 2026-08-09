/**
 * Vindt (of maakt eenmalig) de centrale Bapp-D1-database in de Cloudflare
 * account van de deployment. De UUID wordt alleen als tijdelijke CI-variabele
 * doorgegeven en komt nooit in broncode, browserassets of git terecht.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const wrangler = path.join(root, 'node_modules', '.bin', 'wrangler');
const databaseName = 'bapp-portfolio';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function command(args) {
  return run(wrangler, args, {
    cwd: root,
    env: process.env,
    maxBuffer: 1024 * 1024,
  });
}

async function findDatabase() {
  const { stdout } = await command(['d1', 'list', '--json']);
  const databases = JSON.parse(stdout);
  assert.ok(Array.isArray(databases), 'Cloudflare gaf geen geldige D1-lijst terug.');
  const database = databases.find(entry => entry?.name === databaseName);
  const id = String(database?.uuid || database?.id || '').trim();
  return uuid.test(id) ? id : '';
}

export async function ensurePortfolioD1() {
  let id = await findDatabase();
  if (!id) {
    try {
      await command(['d1', 'create', databaseName, '--location', 'weur']);
    } catch (error) {
      // Een parallelle handmatige deploy kan de database net hebben gemaakt.
      // Lees dan nogmaals voordat we de echte fout doorgeven.
      id = await findDatabase();
      if (!id) throw error;
    }
    if (!id) id = await findDatabase();
  }
  assert.match(id, uuid, 'De centrale D1-database kon niet worden gevonden of gemaakt.');
  return id;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  const id = await ensurePortfolioD1();
  // De workflow schrijft dit naar GITHUB_ENV; lokaal is dit slechts diagnostiek.
  console.log(`BAPP_PORTFOLIO_D1_DATABASE_ID=${id}`);
}
