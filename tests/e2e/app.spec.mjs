import fs from 'node:fs';
import { expect, test } from '@playwright/test';

const BASE_ORIGIN = 'http://127.0.0.1:4175';
// Uit sw.js afgeleid, zodat een versiebump deze verwachting niet hoeft te raken.
const APP_CACHE = fs.readFileSync(new URL('../../sw.js', import.meta.url), 'utf8').match(/const CACHE = '(vermogen-v(\d+))'/);
const APP_VERSION = APP_CACHE[2];
const APP_CACHE_NAME = APP_CACHE[1];
const FILE_APP_URL = new URL('../../index.html', import.meta.url).href;
const HISTORY_DAYS = 1095;
const ALLOWED_PRICE_ORIGINS = new Set([
  'http://127.0.0.1:8643',
  'https://api.coingecko.com',
  'https://www.alphavantage.co',
  'https://query1.finance.yahoo.com',
  'https://api.frankfurter.dev',
]);
// WebKit meldt een onderschepte loopback-providercall soms alsnog generiek als
// netwerkconsolefout. De requestmonitor blijft de origin afzonderlijk bewaken.
const EXPECTED_PROVIDER_NOISE = /query1\.finance\.yahoo\.com.*access control|Origin http:\/\/127\.0\.0\.1:4175 is not allowed by Access-Control-Allow-Origin|Failed to load resource: Origin http:\/\/127\.0\.0\.1:4175 is not allowed by Access-Control-Allow-Origin|Failed to load resource: Could not connect to the server\./;
const EXPECTED_WEBKIT_LOOPBACK_NOISE = /^(?:Failed to load resource: Could not connect to 127\.0\.0\.1: Connection refused|\/127\.0\.0\.1:8643\/api\/yahoo-chart\?symbol=[A-Z0-9.-]+ due to access control checks\.)$/;

function runtimeMonitor(page) {
  const errors = [];
  const externalRequests = [];
  const browserName = page.context().browser()?.browserType().name();
  const isExpectedProviderNoise = value => EXPECTED_PROVIDER_NOISE.test(value)
    || (browserName === 'webkit' && EXPECTED_WEBKIT_LOOPBACK_NOISE.test(value));
  page.on('pageerror', error => {
    if (!isExpectedProviderNoise(error.message)) errors.push(error.message);
  });
  page.on('console', message => {
    const value = message.text();
    if (message.type() === 'error' && !isExpectedProviderNoise(value)) errors.push(value);
  });
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.protocol.startsWith('http') && url.origin !== BASE_ORIGIN && !ALLOWED_PRICE_ORIGINS.has(url.origin)) {
      externalRequests.push(request.url());
    }
  });
  return {
    assertClean() {
      expect(errors, 'browserruntime bevat fouten').toEqual([]);
      expect(externalRequests, 'browserruntime deed een request naar een niet-goedgekeurde origin').toEqual([]);
    },
  };
}

test.beforeEach(async ({ context }) => {
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  const alphaSeries = {
    [localDateKey(today)]: { '4. close': '100.00' },
    [localDateKey(yesterday)]: { '4. close': '99.00' },
  };
  await context.route('http://127.0.0.1:8643/**', route => {
    const pathname = new URL(route.request().url()).pathname;
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: JSON.stringify(pathname === '/health' ? { ok: true } : { chart: { result: [] } }),
    });
  });
  await context.route('https://www.alphavantage.co/**', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    headers: { 'Access-Control-Allow-Origin': '*' },
    body: JSON.stringify({ 'Time Series (Daily)': alphaSeries }),
  }));
  await context.route('https://api.frankfurter.dev/**', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    headers: { 'Access-Control-Allow-Origin': '*' },
    body: JSON.stringify({ rates: { '2020-01-01': { EUR: 0.9 } } }),
  }));
  await context.route('https://query1.finance.yahoo.com/**', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    headers: { 'Access-Control-Allow-Origin': '*' },
    body: JSON.stringify({ chart: { result: [] } }),
  }));
});

function localDateKey(date) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

function marketWindow() {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en', {
    timeZone: 'Europe/Amsterdam', year: 'numeric', month: 'numeric', day: 'numeric',
  }).formatToParts(new Date()).filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]));
  const end = new Date(Date.UTC(parts.year, parts.month - 1, parts.day, 12));
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - (HISTORY_DAYS - 1));
  const event = new Date(start);
  event.setUTCDate(event.getUTCDate() + 365);
  return { startDate: localDateKey(start), eventDate: localDateKey(event) };
}

function backupFixture(schemaVersion) {
  const { startDate, eventDate } = marketWindow();
  const baseState = {
    watchlist: [], alerts: [], dcaPlans: [], watchAssets: [], liveHistory: {}, yahooMap: {},
  };
  if (schemaVersion === 4) {
    const pricesA = Array.from({ length: HISTORY_DAYS }, (_, index) =>
      +(100 * Math.exp(0.00025 * index + 0.015 * Math.sin(index / 17))).toFixed(8));
    const pricesB = Array.from({ length: HISTORY_DAYS }, (_, index) =>
      +(80 * Math.exp(0.00018 * index - 0.012 * Math.sin(index / 23))).toFixed(8));
    const marketEntry = prices => ({
      schemaVersion: 2, startDate, prices, quality: 'o'.repeat(HISTORY_DAYS),
      source: 'e2e', anchorConfidence: 'verified',
    });
    return {
      schemaVersion,
      meta: { app: 'Vermogen', kind: 'vermogen-backup', exportedAt: new Date().toISOString() },
      state: {
        ...baseState,
        transactions: [
          { id: '1-deposit', date: eventDate, type: 'deposit', amount: 1000 },
          { id: '2-buy-a', date: eventDate, type: 'buy', asset: 'V4A', qty: 4, price: 100, external: false },
          { id: '3-buy-b', date: eventDate, type: 'buy', asset: 'V4B', qty: 2, price: 80, external: false },
        ],
        assets: [
          { id: 'V4A', name: 'Versie vier A', type: 'ETF', histSource: 'e2e' },
          { id: 'V4B', name: 'Versie vier B', type: 'ETF', histSource: 'e2e' },
        ],
        market: { V4A: marketEntry(pricesA), V4B: marketEntry(pricesB) },
        reconciliation: { assets: { V4A: 4, V4B: 2 }, cash: 440, date: `${eventDate}T12:00:00.000Z` },
      },
    };
  }

  const id = `V${schemaVersion}`;
  const prices = new Array(HISTORY_DAYS).fill(100);
  const transactions = schemaVersion === 2
    ? [{ id: 'legacy-buy', date: eventDate, type: 'buy', asset: id, qty: 1, price: 100 }]
    : [
        { id: '1-deposit', date: eventDate, type: 'deposit', amount: 500 },
        { id: '2-buy', date: eventDate, type: 'buy', asset: id, qty: 2, price: 100, external: false },
      ];
  return {
    schemaVersion,
    meta: { app: 'Vermogen', kind: 'vermogen-backup', exportedAt: new Date().toISOString() },
    state: {
      ...baseState,
      transactions,
      assets: [{ id, name: `Versie ${schemaVersion}`, type: 'ETF', histSource: 'e2e' }],
      prices: { [id]: prices },
      provenance: { [id]: new Array(HISTORY_DAYS).fill(true) },
      reconciliation: schemaVersion === 3
        ? { assets: { [id]: 2 }, cash: 300, date: `${eventDate}T12:00:00.000Z` }
        : undefined,
    },
  };
}

async function chooseJsonFile(page, buttonSelector, payload, name = 'synthetisch-portfolio.json') {
  const chooserPromise = page.waitForEvent('filechooser');
  await page.locator(buttonSelector).click();
  const chooser = await chooserPromise;
  await chooser.setFiles({ name, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(payload)) });
  await expect(page.locator('#import-preview-modal')).toHaveClass(/open/);
}

async function applyPreviewAndWaitForReload(page) {
  await page.locator('#import-preview-confirm').check();
  await expect(page.locator('#import-preview-apply')).toBeEnabled();
  const navigation = page.waitForEvent('framenavigated', {
    predicate: frame => frame === page.mainFrame(),
    timeout: 7_000,
  });
  await page.locator('#import-preview-apply').click();
  await navigation;
  await page.waitForLoadState('domcontentloaded');
}

test('lege staat, fail-closed importpreview en toetsenbordmodals werken als één gebruikersflow', async ({ page }) => {
  const monitor = runtimeMonitor(page);
  await page.goto('/');
  await expect(page.locator('#empty-overlay')).toBeVisible();
  await expect(page.locator('#mode-note')).toContainText('netwerk aan');

  const payload = {
    transactions: [{ date: '2025-01-02', side: 'buy', ticker: 'E2E', name: 'E2E Fonds', quantity: 2, price: 100 }],
  };
  await chooseJsonFile(page, '#empty-import', payload);
  await expect(page.locator('#import-preview-confirm')).toBeFocused();
  await expect(page.locator('#import-preview-apply')).toBeDisabled();
  expect(await page.evaluate(() => localStorage.getItem('vermogen_transactions_v4'))).toBeNull();

  await page.keyboard.press('Escape');
  await expect(page.locator('#import-preview-modal')).not.toHaveClass(/open/);
  await expect(page.locator('#empty-import')).toBeFocused();
  expect(await page.evaluate(() => localStorage.getItem('vermogen_transactions_v4'))).toBeNull();

  await chooseJsonFile(page, '#empty-import', payload);
  await applyPreviewAndWaitForReload(page);
  await expect(page.locator('#empty-overlay')).toBeHidden();
  expect(await page.evaluate(() => state.portfolio.values.at(-1))).toBeGreaterThan(0);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('vermogen_transactions_v4')).length)).toBe(1);

  await page.locator('[data-view="transactions"]').click();
  await expect(page.locator('#tx-table tbody')).toContainText('E2E Fonds');
  await expect(page.locator('.broker-update-panel')).toBeVisible();
  await expect(page.locator('#reconciliation-panel')).not.toHaveAttribute('open', '');
  await expect(page.locator('#recon-summary-status')).toContainText('Niet ingesteld');
  await page.locator('[data-view="dashboard"]').click();

  await page.locator('[data-view="analysis"]').click();
  await expect(page.locator('#view-asset')).toHaveClass(/active/);
  await expect(page.locator('#view-asset .analysis-guide')).toContainText('RSI en MACD');
  await expect(page.locator('#view-asset [data-analysis-target="mllab"]')).toBeHidden();
  await page.locator('#view-asset [data-analysis-target="planning"]').click();
  await expect(page.locator('#view-planning')).toHaveClass(/active/);
  await expect(page.locator('#mc-meta')).toContainText('Basis');
  await page.locator('#view-planning [data-analysis-target="asset"]').click();
  await page.locator('#view-asset [data-analysis-target="backtest"]').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#view-backtest')).toHaveClass(/active/);
  await page.locator('#view-backtest [data-analysis-target="asset"]').click();
  await expect(page.locator('#view-asset')).toHaveClass(/active/);
  await page.locator('[data-view="settings"]').click();
  await page.locator('#set-experiments').check();
  await page.locator('[data-view="analysis"]').click();
  await expect(page.locator('#view-asset [data-analysis-target="mllab"]')).toBeVisible();
  await page.locator('#view-asset [data-analysis-target="mllab"]').click();
  await expect(page.locator('#view-mllab')).toHaveClass(/active/);
  await expect(page.locator('#arena-results')).toContainText('historische validatie');
  await page.locator('[data-view="dashboard"]').click();

  await page.locator('#btn-new-tx').click();
  await expect(page.locator('#tx-modal')).toHaveClass(/open/);
  await expect(page.locator('#tx-type-select')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#tx-modal')).not.toHaveClass(/open/);
  await expect(page.locator('#btn-new-tx')).toBeFocused();

  await page.locator('#btn-new-tx').click();
  await page.locator('#tx-save').focus();
  await page.keyboard.press('Tab');
  await expect(page.locator('#tx-type-select')).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('#tx-save')).toBeFocused();
  await page.keyboard.press('Escape');
  monitor.assertClean();
});

test('themakeuze wisselt direct, blijft bewaard en ondersteunt systeemmodus', async ({ page }) => {
  const monitor = runtimeMonitor(page);
  await page.goto('/');
  await page.locator('[data-view="settings"]').click();

  await page.locator('[data-theme-choice="light"]').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('[data-theme-choice="light"]')).toHaveAttribute('aria-checked', 'true');
  expect(await page.evaluate(() => localStorage.getItem('vermogen_theme_v1'))).toBe('light');
  expect(await page.locator('meta[name="theme-color"]').getAttribute('content')).toBe('#f4f6fb');

  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.locator('#theme-quick-toggle').click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await page.evaluate(() => localStorage.getItem('vermogen_theme_v1'))).toBe('dark');

  await page.locator('[data-view="settings"]').click();
  await page.locator('[data-theme-choice="system"]').click();
  await expect(page.locator('[data-theme-choice="system"]')).toHaveAttribute('aria-checked', 'true');
  expect(await page.evaluate(() => localStorage.getItem('vermogen_theme_v1'))).toBe('system');
  monitor.assertClean();
});

test('Firefox-route bewaart iedere wijziging als downloadbare JSON-herstelkopie', async ({ page }) => {
  const monitor = runtimeMonitor(page);
  await page.addInitScript(() => {
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
  });
  await page.goto('/');
  await page.locator('[data-view="settings"]').click();
  await expect(page.locator('#set-backup-status')).toContainText('geen gekozen bestand rechtstreeks');
  await expect(page.locator('#set-backup-kind')).toHaveText('Browserherstelkopie');
  await expect(page.locator('#set-backup-location')).toContainText('websiteopslag');
  await expect(page.locator('#set-backup-connect')).toBeEnabled();

  await page.locator('#set-backup-connect').click();
  await expect(page.locator('#set-backup-status')).toContainText('Automatische JSON-herstelkopie actief');
  await expect(page.locator('#set-backup-name')).toHaveText(/bapp-automatische-backup-\d{4}-\d{2}-\d{2}\.json/);
  await expect(page.locator('#set-backup-download')).toBeVisible();
  expect(await page.evaluate(async () => JSON.parse((await readAutomaticBackupSnapshot()).json).state.transactions)).toEqual([]);

  await page.evaluate(() => saveTransactions([{
    id: 'firefox-deposit', date: localDateKey(), type: 'deposit', amount: 1250,
  }]));
  await expect.poll(() => page.evaluate(async () => {
    const snapshot = await readAutomaticBackupSnapshot();
    return JSON.parse(snapshot.json).state.transactions.length;
  })).toBe(1);

  const downloadPromise = page.waitForEvent('download');
  await page.locator('#set-backup-download').click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toMatch(/^bapp-automatische-backup-\d{4}-\d{2}-\d{2}\.json$/);
  const stream = await download.createReadStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  const downloaded = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  expect(downloaded.state.transactions).toHaveLength(1);

  await page.reload();
  await page.locator('[data-view="settings"]').click();
  await expect(page.locator('#set-backup-status')).toContainText('Automatische JSON-herstelkopie actief');
  await page.locator('#set-backup-disconnect').click();
  await expect(page.locator('#set-backup-status')).toContainText('Activeer een afzonderlijke');
  expect(await page.evaluate(() => readAutomaticBackupSnapshot())).toBeNull();
  monitor.assertClean();
});

test('Firefox-route werkt ook wanneer de app rechtstreeks als lokaal bestand is geopend', async ({ page, browserName }) => {
  test.skip(browserName !== 'firefox', 'Dit dekt expliciet de gemelde Firefox-file-route.');
  const monitor = runtimeMonitor(page);
  await page.goto(FILE_APP_URL);
  await page.locator('[data-view="settings"]').click();
  await expect(page.locator('#set-backup-status')).toContainText('geen gekozen bestand rechtstreeks');
  await page.locator('#set-backup-connect').click();
  await expect(page.locator('#set-backup-status')).toContainText('Automatische JSON-herstelkopie actief');

  await page.evaluate(() => saveTransactions([{
    id: 'firefox-file-deposit', date: localDateKey(), type: 'deposit', amount: 500,
  }]));
  await expect.poll(() => page.evaluate(async () => {
    const snapshot = await readAutomaticBackupSnapshot();
    return JSON.parse(snapshot.json).state.transactions.length;
  })).toBe(1);
  monitor.assertClean();
});

test('Chromium-route blijft het gekozen JSON-bestand rechtstreeks bijwerken', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'De directe File System Access-route is Chromium-specifiek.');
  const monitor = runtimeMonitor(page);
  await page.addInitScript(() => {
    window.__automaticBackupWrites = [];
    Object.defineProperty(window, 'showSaveFilePicker', {
      configurable: true,
      value: async () => ({
        name: 'gekoppeld-portfolio.json',
        queryPermission: async () => 'granted',
        requestPermission: async () => 'granted',
        createWritable: async () => ({
          write: async value => window.__automaticBackupWrites.push(value),
          close: async () => {},
          abort: async () => {},
        }),
      }),
    });
  });
  await page.goto('/');
  await page.evaluate(() => { storeAutomaticBackupHandle = async () => {}; });
  await page.locator('[data-view="settings"]').click();
  await page.locator('#set-backup-connect').click();
  await expect(page.locator('#set-backup-status')).toContainText('Gekoppeld: gekoppeld-portfolio.json');
  await expect(page.locator('#set-backup-kind')).toHaveText('Gekoppeld JSON-bestand');
  await expect(page.locator('#set-backup-name')).toHaveText('gekoppeld-portfolio.json');
  await expect(page.locator('#set-backup-location')).toContainText('volledige pad niet');
  expect(await page.evaluate(() => window.__automaticBackupWrites.length)).toBe(1);

  await page.evaluate(() => saveTransactions([{
    id: 'chromium-deposit', date: localDateKey(), type: 'deposit', amount: 750,
  }]));
  await expect.poll(() => page.evaluate(() => window.__automaticBackupWrites.length)).toBe(2);
  expect(await page.evaluate(() => JSON.parse(window.__automaticBackupWrites.at(-1)).state.transactions.length)).toBe(1);
  monitor.assertClean();
});

test('DCA zoekt buiten de portefeuille en ledgertekorten zijn leesbaar en herstelgericht', async ({ page }) => {
  const monitor = runtimeMonitor(page);
  const backup = backupFixture(4);
  backup.state.assets.push({ id: 'V4C', name: 'Kandidaat buiten portefeuille', type: 'ETF', histSource: 'e2e' });
  backup.state.market.V4C = JSON.parse(JSON.stringify(backup.state.market.V4B));
  backup.state.transactions.push({
    id: '4-oversell', date: backup.state.transactions.at(-1).date,
    type: 'sell', asset: 'V4A', qty: 4.25, price: 105, external: true,
  });
  await page.goto('/');
  await page.locator('#import-file').setInputFiles({
    name: 'ux-ledger.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(backup)),
  });
  await applyPreviewAndWaitForReload(page);

  await page.locator('[data-view="transactions"]').click();
  await expect(page.locator('.ledger-issue-title')).toHaveText('Verkoop 4,25 V4A · beschikbaar 4 · tekort 0,25');
  await expect(page.locator('.ledger-issue-state')).toContainText('Niet verwerkt');
  await expect(page.locator('.ledger-issues-intro')).toContainText('oudste melding eerst');
  await expect(page.locator('#ledger-issues')).not.toContainText('4.250000000');

  await page.locator('[data-view="dca"]').click();
  await page.locator('#dca-asset-search').fill('Kandidaat buiten portefeuille');
  await expect(page.locator('#dca-asset-suggest')).toBeVisible();
  await page.locator('#dca-asset-suggest .suggest-item').first().click();
  await expect(page.locator('#dca-asset-status')).toContainText('Geselecteerd: Kandidaat buiten portefeuille (V4C)');
  expect(await page.locator('#dca-asset').inputValue()).toBe('V4C');
  await expect(page.locator('#dca-preview')).toContainText('Simulatie');
  monitor.assertClean();
});

test('positietabel groepeert optioneel per assettype en onthoudt de keuze', async ({ page }) => {
  const monitor = runtimeMonitor(page);
  const backup = backupFixture(4);
  backup.state.assets[1].type = 'Crypto';
  backup.state.assets.push({ id: 'V4C', name: 'Versie vier C', type: 'Aandeel', histSource: 'e2e' });
  backup.state.market.V4C = JSON.parse(JSON.stringify(backup.state.market.V4B));
  backup.state.transactions.push({
    id: '4-buy-c', date: backup.state.transactions.at(-1).date,
    type: 'buy', asset: 'V4C', qty: 1, price: 80, external: false,
  });
  backup.state.reconciliation = {
    ...backup.state.reconciliation,
    assets: { V4A: 4, V4B: 2, V4C: 1 },
    cash: 360,
  };

  await page.goto('/');
  await page.locator('#import-file').setInputFiles({
    name: 'assettypes.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(backup)),
  });
  await applyPreviewAndWaitForReload(page);

  await expect(page.locator('#holdings-group-toggle')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-holdings-group="ETF"]')).toContainText('ETF’s');
  await expect(page.locator('[data-holdings-group="Crypto"]')).toContainText('Crypto');
  await expect(page.locator('[data-holdings-group="Aandeel"]')).toContainText('Aandelen');
  await expect(page.locator('.holdings-group-row')).toHaveCount(3);
  expect(await page.locator('.holdings-group-label').allTextContents()).toEqual(['ETF’s', 'Aandelen', 'Crypto']);

  await page.locator('#holdings-group-toggle').click();
  await expect(page.locator('#holdings-group-toggle')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.holdings-group-row')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('vermogen_holdings_group_v1'))).toBe('off');

  await page.reload();
  await expect(page.locator('#holdings-group-toggle')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.holdings-group-row')).toHaveCount(0);

  await page.locator('#holdings-group-toggle').click();
  await expect(page.locator('.holdings-group-row')).toHaveCount(3);
  expect(await page.evaluate(() => localStorage.getItem('vermogen_holdings_group_v1'))).toBe('on');
  monitor.assertClean();
});

test('mobiele lay-out gebruikt de volle breedte, een ondernavigatie en bereikbare kernacties', async ({ page }) => {
  const monitor = runtimeMonitor(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');

  const backup = backupFixture(4);
  await page.locator('#import-file').setInputFiles({
    name: 'mobiel-portfolio.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(backup)),
  });
  await applyPreviewAndWaitForReload(page);

  await expect(page.locator('.sidebar')).toHaveCSS('position', 'fixed');
  await expect(page.locator('.nav')).toHaveCSS('flex-direction', 'row');
  await expect(page.locator('#btn-new-tx')).toBeInViewport();
  await expect(page.locator('#app-version')).toHaveText(`v${APP_VERSION}`);
  await expect(page.locator('#app-version')).toBeInViewport();
  await expect(page.locator('.kpi-hero')).toBeInViewport();
  await expect(page.locator('[data-view="dashboard"]')).toBeInViewport();
  await expect(page.locator('[data-view="settings"]')).toBeInViewport();

  const layout = await page.evaluate(() => {
    const main = document.querySelector('.main').getBoundingClientRect();
    const nav = document.querySelector('.sidebar').getBoundingClientRect();
    const body = document.body.getBoundingClientRect();
    return {
      mainLeft: Math.round(main.left),
      mainRight: Math.round(main.right),
      navBottom: Math.round(nav.bottom),
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      bodyWidth: Math.round(body.width),
      horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth,
    };
  });
  expect(layout.mainLeft).toBe(0);
  expect(layout.mainRight).toBe(layout.viewportWidth);
  expect(layout.navBottom).toBe(layout.viewportHeight);
  expect(layout.bodyWidth).toBe(layout.viewportWidth);
  expect(layout.horizontalOverflow).toBe(false);

  await page.locator('#btn-new-tx').click();
  await expect(page.locator('#tx-modal')).toHaveClass(/open/);
  await expect.poll(() => page.locator('#tx-modal .modal').evaluate(element =>
    Math.round(window.innerHeight - element.getBoundingClientRect().bottom))).toBe(0);
  await page.keyboard.press('Escape');

  await page.locator('[data-view="settings"]').click();
  await expect(page.locator('#view-settings')).toHaveClass(/active/);
  await expect(page.locator('[data-view="settings"]')).toBeInViewport();
  monitor.assertClean();
});

for (const schemaVersion of [2, 3, 4]) {
  test(`backup schema ${schemaVersion} doorloopt preview, restore en reload`, async ({ page }) => {
    const monitor = runtimeMonitor(page);
    const backup = backupFixture(schemaVersion);
    await page.goto('/');
    await page.locator('#import-file').setInputFiles({
      name: `backup-v${schemaVersion}.json`,
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(backup)),
    });
    await expect(page.locator('#import-preview-modal')).toHaveClass(/open/);
    await expect(page.locator('#import-preview-intro')).toContainText(`Backup schema ${schemaVersion}`);
    expect(await page.evaluate(() => localStorage.getItem('vermogen_transactions_v4'))).toBeNull();

    await applyPreviewAndWaitForReload(page);
    const expectedTransactions = schemaVersion === 4 ? 3 : schemaVersion === 3 ? 2 : 1;
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('vermogen_transactions_v4')).length)).toBe(expectedTransactions);
    expect(await page.evaluate(() => localStorage.getItem('vermogen_network_consent_v1'))).toBe('yes');
    await expect(page.locator('#empty-overlay')).toBeHidden();

    await page.locator('[data-view="transactions"]').click();
    await expect(page.locator('#tx-count')).toContainText(`${expectedTransactions} boeking`);
    if (schemaVersion === 4) {
      await expect(page.locator('#recon-status')).toContainText('sluiten volledig aan');
      await page.locator('[data-view="analysis"]').click();
      await page.locator('#view-asset [data-analysis-target="insights"]').click();
      await expect(page.locator('#target-summary')).toContainText('100,0%');
      await expect(page.locator('#corr-sampling')).toContainText('730 gezamenlijke waargenomen intervallen');
      await page.locator('#stress-buttons button').first().click();
      await expect(page.locator('#stress-result')).toContainText('cash');
    }
    monitor.assertClean();
  });
}

test('service-worker bestuurt de app en ruimt de tijdelijke update-URL op', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'Cache-updatepad wordt één keer in Chromium afgedekt.');
  const monitor = runtimeMonitor(page);
  await page.goto(`/?__app_update=${APP_CACHE_NAME}`);
  await expect(page).not.toHaveURL(/__app_update/);
  const cacheNames = await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    return caches.keys();
  });
  expect(cacheNames).toContain(APP_CACHE_NAME);
  await page.reload();
  expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await expect(page.locator('#empty-overlay')).toBeVisible();
  monitor.assertClean();
});
