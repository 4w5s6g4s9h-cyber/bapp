import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { ROOT } from './helpers/runtime.mjs';

test('alle JavaScript-bestanden zijn syntactisch geldig', () => {
  for (const name of fs.readdirSync(path.join(ROOT, 'js')).filter(file => file.endsWith('.js'))) {
    const source = fs.readFileSync(path.join(ROOT, 'js', name), 'utf8');
    assert.doesNotThrow(() => new vm.Script(source, { filename: name }));
  }
  assert.doesNotThrow(() => new vm.Script(fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8'), { filename: 'sw.js' }));
});

test('publieke shell heeft CSP, geen externe fonts en consistente cacheversie', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'js/app.js'), 'utf8');
  assert.match(html, /Content-Security-Policy/);
  assert.doesNotMatch(html, /fonts\.googleapis|fonts\.gstatic/);
  assert.doesNotMatch(html + sw, /\?v=11/);
  assert.match(html, /id="set-auto-refresh"/);
  assert.match(html, /id="set-alpha-key"/);
  assert.match(html, /id="set-alpha-save"/);
  assert.match(html, /id="set-bridge-status"/);
  assert.match(html, /id="kpi-price-asof"/);
  assert.match(html, /id="a-price-asof"/);
  assert.match(html, /id="import-preview-modal"/);
  assert.match(html, /id="import-preview-confirm"/);
  assert.match(html, /id="set-backup-connect"/);
  assert.match(html, /id="set-backup-download"/);
  assert.match(html, /js\/backup\.js/);
  assert.match(html, /id="theme-quick-toggle"/);
  assert.equal((html.match(/data-theme-choice=/g) || []).length, 3);
  assert.ok(html.indexOf('js/theme.js') < html.indexOf('css/style.css'), 'thema moet vóór de stylesheet worden toegepast om een kleurflits te voorkomen');
  assert.ok(html.indexOf('theme-setting-card') > html.indexOf('id="view-settings"'), 'de volledige themakeuze hoort in Instellingen');
  const theme = fs.readFileSync(path.join(ROOT, 'js/theme.js'), 'utf8');
  assert.match(theme, /prefers-color-scheme: dark/);
  assert.match(theme, /vermogen_theme_v1/);
  assert.match(theme, /theme-color/);
  assert.ok(html.indexOf('id="watch-table"') < html.indexOf('id="portfolio-chart"'), 'watchlist hoort boven de lange dashboardgrafiek');
  assert.match(html, /data-broker-import="DEGIRO"/);
  assert.match(html, /data-broker-import="Bitvavo"/);
  assert.equal((html.match(/data-view="analysis"/g) || []).length, 1);
  assert.doesNotMatch(html, /data-view="(?:asset|backtest|insights)"/);
  assert.equal((html.match(/class="analysis-workspace-nav"/g) || []).length, 3);
  assert.match(html, /id="reconciliation-panel"/);
  assert.match(html, /crypto maximaal eenmaal per uur/);
  assert.match(app, /visibilitychange/);
  assert.match(app, /setInterval\(.*runAutomaticPriceRefresh/s);
  assert.match(app, /function invalidateDerived\(\)[\s\S]*?state\.twr = null/);
  assert.match(app, /isFutureCalendarDate\(date\)/);
  assert.match(app, /importPortfolioJSON\(reader\.result, \{ confirmed: true \}\)/);
  assert.match(app, /importTransactionCSV\(reader\.result, state\.txs, \{ confirmed: true \}\)/);
  const backup = fs.readFileSync(path.join(ROOT, 'js/backup.js'), 'utf8');
  assert.match(backup, /showSaveFilePicker/);
  assert.match(backup, /AUTO_BACKUP_SNAPSHOT_STORE/);
  assert.match(backup, /downloadAutomaticBackupSnapshot/);
  assert.match(backup, /preserveAutomaticBackupOnClear/);
  const bridge = fs.readFileSync(path.join(ROOT, 'scripts/local-price-bridge.mjs'), 'utf8');
  assert.match(bridge, /http:\/\/localhost:8642/);
  assert.doesNotMatch(bridge, /Access-Control-Allow-Origin': '\*'/);
  assert.match(sw, /res\.ok && res\.type === 'basic'/);
  const importer = fs.readFileSync(path.join(ROOT, 'js/importer.js'), 'utf8');
  assert.doesNotMatch(importer, /corsproxy|allorigins|codetabs/i);
  assert.doesNotMatch(importer, /BUILTIN_ALPHA_VANTAGE_KEY/);
});
