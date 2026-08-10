/**
 * Eén lokale deployroute die dezelfde veilige databasevoorbereiding gebruikt
 * als GitHub Actions. De database-UUID blijft uitsluitend in het procesgeheugen.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensurePortfolioD1 } from './ensure-portfolio-d1.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dryRun = process.argv.includes('--dry-run');
const npmCli = String(process.env.npm_execpath || '').trim();
const wrangler = path.join(root, 'node_modules', '.bin', 'wrangler');
const localDatabaseId = '00000000-0000-0000-0000-000000000000';

assert.ok(npmCli, 'Start deze opdracht via npm run deploy of npm run deploy:dry-run.');

function run(command, args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, env, stdio: 'inherit' });
    child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(`${path.basename(command)} stopte met code ${code}.`)));
  });
}

const databaseId = dryRun
  ? String(process.env.BAPP_PORTFOLIO_D1_DATABASE_ID || localDatabaseId)
  : await ensurePortfolioD1();
const env = {
  ...process.env,
  BAPP_PORTFOLIO_D1_DATABASE_ID: databaseId,
  WRANGLER_LOG_PATH: process.env.WRANGLER_LOG_PATH || path.join(root, '.wrangler', 'wrangler.log'),
};

await run(process.execPath, [npmCli, 'run', 'build:sites:artifact'], env);
await run(process.execPath, [path.join(root, 'scripts', 'prepare-worker-deploy.mjs')], env);

if (!dryRun) {
  await run(wrangler, ['d1', 'migrations', 'apply', 'PORTFOLIO_DB', '--remote', '--config', 'dist/server/wrangler.json'], env);
}
await run(wrangler, ['deploy', '--config', 'dist/server/wrangler.json', ...(dryRun ? ['--dry-run'] : [])], env);
