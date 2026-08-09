/* ============================================================
   app.js — state, views & interactie
   ============================================================ */

const HOLDINGS_GROUP_STORAGE_KEY = 'vermogen_holdings_group_v1';
const HOLDINGS_GROUPS = [
  { key: 'ETF', label: 'ETF’s' },
  { key: 'Aandeel', label: 'Aandelen' },
  { key: 'Crypto', label: 'Crypto' },
  { key: 'Overig', label: 'Overig' },
];

// De service-worker gebruikt deze tijdelijke parameter uitsluitend om een
// reeds geopende tab bij een release aantoonbaar opnieuw te navigeren.
try {
  const updateUrl = new URL(window.location.href);
  if (updateUrl.searchParams.has('__app_update')) {
    updateUrl.searchParams.delete('__app_update');
    window.history.replaceState(window.history.state, '', `${updateUrl.pathname}${updateUrl.search}${updateUrl.hash}`);
  }
} catch (error) { /* ongeldige of beperkte URL-context: app kan gewoon door */ }

const state = {
  txs: loadTransactions(),
  range: { start: HISTORY_DAYS - 182, end: HISTORY_DAYS - 1 },
  showBenchmark: false,
  chartMode: 'line',        // line | candles | compare
  compareSet: new Set(),
  selectedAsset: null,
  analysisTab: 'asset',      // asset | insights | planning | backtest | mllab
  mcScenario: 'base',
  mcTimer: null,
  portfolio: null,
  positions: null,
  twr: null,
  backtest: { data: null, playing: null },
  watchlist: null,          // wordt bij init geladen
  holdingsSort: { key: 'value', dir: -1 },
  holdingsGrouped: localStorage.getItem(HOLDINGS_GROUP_STORAGE_KEY) !== 'off',
};

const $ = sel => document.querySelector(sel);
const $$ = sel => document.querySelectorAll(sel);
const prefersReducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

function capabilityUnavailableHTML(capability) {
  const reason = capability?.reason || 'Onvoldoende waargenomen koersdata.';
  const remedy = localPriceBridgeEnabled()
    ? ' Start of controleer de lokale koersbrug en haal de bronhistorie opnieuw op bij Instellingen.'
    : ' Open de app lokaal met de koersbrug of importeer betrouwbare historische koersdata.';
  return `<div class="palette-empty">${escapeHTML(reason + remedy)}</div>`;
}

function eligiblePositionsFor(positions, requirement) {
  const eligible = [], excluded = [];
  for (const position of positions) {
    const capability = analysisCapability(position.asset.id, requirement);
    (capability.available ? eligible : excluded).push({ position, capability });
  }
  return { eligible: eligible.map(item => item.position), excluded };
}

function marketPeriodsPerYear(asset) {
  return asset?.type === 'Crypto' ? CALENDAR_DAYS_PER_YEAR : 252;
}

function assetFreshnessPresentation(assetId, { compact = false } = {}) {
  const status = marketFreshness(assetId);
  if (!status.observedDate) {
    return { ...status, text: 'geen waargenomen bronkoers', warning: true };
  }
  const date = localDateFromKey(status.observedDate);
  const dateText = compact ? fmtDateShort.format(date) : fmtDate.format(date);
  if (status.ageDays === 0) return { ...status, text: `bronkoers ${dateText}`, warning: false };
  if (status.fresh) {
    return { ...status, text: `bronkoers ${dateText} · ${status.ageDays}d doorgetrokken`, warning: false };
  }
  return { ...status, text: `verouderd · bronkoers ${dateText} (${status.ageDays}d)`, warning: true };
}

function portfolioFreshnessPresentation(positions) {
  if (!positions.length) return { text: 'Alleen cash; geen marktkoersen nodig', title: '', warning: false };
  const rows = positions.map(position => ({
    id: position.asset.id,
    ...assetFreshnessPresentation(position.asset.id, { compact: true }),
  }));
  const missing = rows.filter(row => !row.observedDate);
  const stale = rows.filter(row => row.observedDate && !row.fresh);
  const dates = rows.map(row => row.observedDate).filter(Boolean).sort();
  let text;
  if (missing.length) {
    text = `${missing.length} positie${missing.length === 1 ? '' : 's'} zonder waargenomen bronkoers`;
  } else {
    const first = fmtDateShort.format(localDateFromKey(dates[0]));
    const last = fmtDateShort.format(localDateFromKey(dates[dates.length - 1]));
    text = `Bronkoersen per ${first}${dates[0] === dates[dates.length - 1] ? '' : `–${last}`}`;
    if (stale.length) text += ` · ${stale.length} verouderd`;
    else if (rows.some(row => row.ageDays > 0)) text += ' · niet alle markten vandaag open';
    else text += ' · vandaag waargenomen';
  }
  return {
    text,
    title: rows.map(row => `${row.id}: ${row.text}`).join('\n'),
    warning: Boolean(missing.length || stale.length),
  };
}

/* ---------- helpers ---------- */
function animateValue(el, from, to, fmt, dur = 700) {
  if (prefersReducedMotion) { setValueNow(el, fmt(to)); return; }
  if (el._anim) cancelAnimationFrame(el._anim);
  const t0 = performance.now();
  function frame(t) {
    const p = Math.min(1, (t - t0) / dur);
    const eased = 1 - Math.pow(1 - p, 3);
    el.textContent = fmt(from + (to - from) * eased);
    if (p < 1) el._anim = requestAnimationFrame(frame);
    else el._anim = null;
  }
  el._anim = requestAnimationFrame(frame);
}

function setValueNow(el, text) {
  if (el._anim) { cancelAnimationFrame(el._anim); el._anim = null; }
  el.textContent = text;
}

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), 3000);
}

function invalidateDerived() {
  state.portfolio = null;
  state.positions = null;
  state.twr = null;
  state.backtest.data = null;
}

function currentPortfolio() {
  if (!state.portfolio) state.portfolio = computePortfolioSeries(state.txs);
  return state.portfolio;
}

function currentPositions() {
  const portfolio = currentPortfolio();
  if (!state.positions) state.positions = computePositions(state.txs, portfolio.ledger);
  return state.positions;
}

/* ============================================================
   NAVIGATIE
   ============================================================ */
$$('.nav-item').forEach(btn => {
  btn.addEventListener('click', () => {
    $$('.nav-item').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    const requestedView = btn.dataset.view;
    const view = requestedView === 'analysis' ? state.analysisTab : requestedView;
    $$('.view').forEach(v => v.classList.remove('active'));
    $(`#view-${view}`).classList.add('active');
    if (view === 'asset') renderAssetView();
    if (view === 'mllab') renderMLLab();
    if (view === 'planning') runMonteCarlo();
    if (view === 'backtest') renderBacktestView();
    if (view === 'insights') renderInsights();
    if (view === 'transactions') renderTransactions();
    if (view === 'dca') renderDca();
    if (view === 'settings') renderSettings();
    if (view === 'dashboard') renderDashboard(false);
    updateAnalysisNavigation();
    updateEmptyOverlay();
  });
});

const EXPERIMENTS_KEY = 'vermogen_experiments_v1';
const ANALYSIS_VIEWS = new Set(['asset', 'insights', 'planning', 'backtest', 'mllab']);

function experimentsEnabled() {
  return localStorage.getItem(EXPERIMENTS_KEY) === 'yes';
}

function syncExperimentVisibility() {
  const enabled = experimentsEnabled();
  $$('.experiment-tab').forEach(tab => { tab.hidden = !enabled; });
  if (!enabled && state.analysisTab === 'mllab') state.analysisTab = 'asset';
}

function updateAnalysisNavigation() {
  $$('.analysis-workspace-nav button').forEach(button => {
    const active = button.dataset.analysisTarget === state.analysisTab;
    button.classList.toggle('active', active);
    button.setAttribute('aria-selected', String(active));
    button.tabIndex = active ? 0 : -1;
  });
}

function gotoView(view) {
  if (view === 'mllab' && !experimentsEnabled()) view = 'asset';
  if (ANALYSIS_VIEWS.has(view)) {
    state.analysisTab = view;
    $(`.nav-item[data-view="analysis"]`).click();
    return;
  }
  if (view === 'analysis') {
    $(`.nav-item[data-view="analysis"]`).click();
    return;
  }
  $(`.nav-item[data-view="${view}"]`).click();
}

$$('.analysis-workspace-nav button').forEach(button => {
  button.addEventListener('click', () => gotoView(button.dataset.analysisTarget));
  button.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const tabs = ['asset', 'insights', 'planning', 'backtest', ...(experimentsEnabled() ? ['mllab'] : [])];
    let index = tabs.indexOf(button.dataset.analysisTarget);
    if (event.key === 'Home') index = 0;
    else if (event.key === 'End') index = tabs.length - 1;
    else index = (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    gotoView(tabs[index]);
    $(`#view-${tabs[index]} .analysis-workspace-nav [data-analysis-target="${tabs[index]}"]`)?.focus();
  });
});

/* ============================================================
   SELECTS (opnieuw opbouwen na import)
   ============================================================ */
function rebuildAssetSelects() {
  for (const sel of [$('#asset-select'), $('#tx-asset'), $('#bt-asset'), $('#al-asset')]) {
    const cur = sel.value;
    sel.innerHTML = '';
    if (sel.id === 'tx-asset') {
      const empty = document.createElement('option');
      empty.value = '';
      empty.textContent = 'Geen asset / cashrekening';
      sel.appendChild(empty);
    }
    ASSETS.forEach(a => {
      const opt = document.createElement('option');
      opt.value = a.id;
      opt.textContent = `${a.name} (${a.id})`;
      sel.appendChild(opt);
    });
    if (cur && assetById(cur)) sel.value = cur;
  }
}

/* ============================================================
   DASHBOARD
   ============================================================ */
let prevTotal = 0;
let brushHandle = null;

function renderDashboard(animate = true) {
  ensureCurrentMarketGrid();
  state.portfolio = computePortfolioSeries(state.txs);
  const { values } = state.portfolio;
  const ledger = state.portfolio.ledger;
  const positions = computePositions(state.txs, ledger);
  state.positions = positions;
  const total = values[values.length - 1];
  const invested = totalInvested(state.txs, ledger);
  const todayResult = dailyPortfolioPnl(state.txs, values, HISTORY_DAYS - 1, ledger);
  const dayDelta = todayResult.pnl;
  const dayPct = todayResult.pct * 100;
  const currentReliable = positions.every(p => isFreshPrice(p.asset.id, HISTORY_DAYS - 1));
  const dayReliable = positions.length > 0 && currentReliable
    && positions.every(p => isObservedPrice(p.asset.id, HISTORY_DAYS - 1) && isObservedPrice(p.asset.id, HISTORY_DAYS - 2));
  const portfolioTail = reliablePortfolioTail(positions.map(position => position.asset.id));
  const historyReliable = portfolioTail.fresh && portfolioTail.days >= 90;
  const totReturn = total - invested;
  const totPct = invested > 0 ? (totReturn / invested) * 100 : 0;
  const moneyWeighted = currentReliable ? portfolioXirr(state.txs, total) : null;

  $('#today-date').textContent = new Intl.DateTimeFormat('nl-NL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date());

  if (animate) animateValue($('#kpi-total'), prevTotal, total, v => fmtEUR.format(v), 900);
  else setValueNow($('#kpi-total'), fmtEUR.format(total));
  prevTotal = total;

  const deltaEl = $('#kpi-total-delta');
  deltaEl.textContent = dayReliable ? `${fmtSignedEUR(dayDelta)} (${fmtPct(dayPct)}) vandaag` : 'dagresultaat niet beschikbaar zonder waargenomen dagkoersen';
  deltaEl.className = 'kpi-delta ' + (dayReliable ? (dayDelta >= 0 ? 'up' : 'down') : 'muted');
  const freshness = portfolioFreshnessPresentation(positions);
  const freshnessEl = $('#kpi-price-asof');
  freshnessEl.textContent = freshness.text;
  freshnessEl.title = freshness.title;
  freshnessEl.className = `kpi-freshness${freshness.warning ? ' has-warning' : ''}`;

  $('#kpi-day').textContent = dayReliable ? fmtSignedEUR(dayDelta) : '—';
  const dayPctEl = $('#kpi-day-pct');
  dayPctEl.textContent = dayReliable ? fmtPct(dayPct) : 'onvoldoende waargenomen dagkoersen';
  dayPctEl.className = 'kpi-delta ' + (dayReliable ? (dayDelta >= 0 ? 'up' : 'down') : 'muted');

  $('#kpi-return').textContent = currentReliable ? fmtSignedEUR(totReturn) : '—';
  const retEl = $('#kpi-return-pct');
  state.twr = twrSeries(state.txs, values, ledger);
  const twrStartBoundary = Math.max(HISTORY_DAYS - 730, portfolioTail.start);
  const twrStart = state.twr.findIndex((value, index) => index >= twrStartBoundary && value !== null);
  const twrTotal = twrStart >= 0 ? twrBetween(state.twr, twrStart, HISTORY_DAYS - 1) : null;
  const ytdIdx = MARKET.dates.findIndex(d => d.getFullYear() === new Date().getFullYear());
  const twrYtd = ytdIdx >= 0 ? twrBetween(state.twr, Math.max(ytdIdx, state.twr.findIndex(v => v !== null)), HISTORY_DAYS - 1) : null;
  if (twrTotal !== null && historyReliable) {
    retEl.textContent = `TWR ${fmtPct(twrTotal * 100, 1)} (${Math.min(730, portfolioTail.days)}d)`
      + (moneyWeighted !== null ? ` · XIRR ${fmtPct(moneyWeighted * 100, 1)}/jr` : '')
      + (twrYtd !== null ? ` · YTD ${fmtPct(twrYtd * 100, 1)}` : '');
    retEl.title = 'TWR corrigeert voor externe geldstromen; XIRR is het geannualiseerde geldgewogen rendement op basis van de exacte cashflowdatums.';
    retEl.className = 'kpi-delta ' + (twrTotal >= 0 ? 'up' : 'down');
  } else {
    retEl.textContent = moneyWeighted !== null
      ? `XIRR ${fmtPct(moneyWeighted * 100, 1)}/jr`
      : currentReliable ? `${fmtPct(totPct)} t.o.v. netto-inleg` : 'historisch rendement geblokkeerd';
    retEl.title = currentReliable ? `XIRR gebruikt exacte cashflowdatums; TWR vereist minimaal 90 aaneengesloten betrouwbare kalenderdagen (beschikbaar: ${portfolioTail.days}).` : 'De huidige waardering bevat gereconstrueerde koersen.';
    retEl.className = 'kpi-delta ' + (currentReliable ? (totReturn >= 0 ? 'up' : 'down') : 'muted');
  }

  $('#kpi-invested').textContent = fmtEUR.format(invested);
  $('#kpi-positions').textContent = `${positions.length} posities · cash ${fmtEUR.format(state.portfolio.cash)}`;

  renderPortfolioChart(positions);
  renderDashboardBrush();
  renderAllocation(positions, total, state.portfolio.cash);
  renderHoldings(positions);
  renderWatchlist(positions);
}

function renderPortfolioChart(positions = state.positions || []) {
  const { values } = state.portfolio;
  const { start, end } = state.range;
  const slice = values.slice(start, end + 1);
  const labels = MARKET.dates.slice(start, end + 1);
  const up = slice[slice.length - 1] >= slice[0];

  const tail = reliablePortfolioTail(positions.map(position => position.asset.id));
  const reliable = tail.fresh && tail.start <= start;
  const series = [{ name: reliable ? 'Portefeuille' : 'Portefeuille (deels gereconstrueerd)', color: up ? '#34d399' : '#fb7185', values: slice, fill: true, width: 2.4 }];
  if (state.showBenchmark) {
    const bench = benchmarkSeries(state.txs, 'VWCE', state.portfolio.ledger);
    const benchmarkCap = assetById('VWCE') ? analysisCapability('VWCE', 'strategy', { minObservations: 60 }) : null;
    if (bench && reliable && benchmarkCap?.available) {
      series.push({ name: 'Alles-in-VWCE', color: '#fbbf24', values: bench.slice(start, end + 1), dash: '6 5', width: 1.8 });
    }
  }
  renderLineChart($('#portfolio-chart'), { labels, series, yFmt: v => compactEUR(v) });
}

function renderDashboardBrush() {
  brushHandle = renderBrush($('#portfolio-brush'), state.portfolio.values, state.range, (s, e) => {
    state.range = { start: s, end: e };
    $$('#tf-selector button').forEach(b => b.classList.remove('active'));
    renderPortfolioChart();
  });
}

$('#tf-selector').addEventListener('click', e => {
  const btn = e.target.closest('button');
  if (!btn) return;
  $$('#tf-selector button').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  const days = parseInt(btn.dataset.days, 10);
  const n = state.portfolio.values.length;
  state.range = days === 0
    ? { start: 0, end: n - 1 }
    : { start: Math.max(0, n - days), end: n - 1 };
  renderPortfolioChart();
  if (brushHandle) brushHandle.setRange(state.range.start, state.range.end);
});

$('#btn-benchmark').addEventListener('click', () => {
  const capability = assetById('VWCE') ? analysisCapability('VWCE', 'strategy', { minObservations: 60 }) : null;
  if (!capability?.available) { toast('⚠️ Benchmark vereist minimaal 60 waargenomen VWCE-koersen'); return; }
  state.showBenchmark = !state.showBenchmark;
  $('#btn-benchmark').classList.toggle('on', state.showBenchmark);
  renderPortfolioChart();
});

function renderAllocation(positions, total, cash = 0) {
  // dust-posities (< 1% van totaal) samenvoegen tot "Overig"
  const denominator = Math.max(total, 1e-9);
  const main = positions.filter(p => p.value / denominator >= 0.01);
  const rest = positions.filter(p => p.value / denominator < 0.01);
  const segments = main.map(p => ({ name: p.asset.name, value: p.value, color: p.asset.color }));
  const restSum = rest.reduce((s, p) => s + p.value, 0);
  if (restSum > 0) segments.push({ name: `Overig (${rest.length})`, value: restSum, color: '#5c6580' });
  if (cash > 0.005) segments.push({ name: 'Cash', value: cash, color: '#22d3ee' });
  renderDonut($('#allocation-donut'), $('#allocation-legend'), segments, compactEUR(total));
}

function renderHoldings(positions) {
  const tbody = $('#holdings-table tbody');
  tbody.innerHTML = '';

  // rijen verrijken en sorteren op de gekozen kolom
  const rows = positions.map(p => {
    const prices = MARKET.prices[p.asset.id];
    const day = isObservedPrice(p.asset.id, HISTORY_DAYS - 1) && isObservedPrice(p.asset.id, HISTORY_DAYS - 2)
      ? (prices[prices.length - 1] / prices[prices.length - 2] - 1) * 100 : null;
    const freshness = assetFreshnessPresentation(p.asset.id, { compact: true });
    return {
      p, freshness,
      name: p.asset.name.toLowerCase(),
      price: p.price,
      day: day ?? -Infinity,
      dayDisplay: day,
      qty: p.qty, value: p.value, gainPct: p.gainPct,
    };
  });
  const { key, dir } = state.holdingsSort;
  rows.sort((a, b) => (a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0) * dir);
  $$('#holdings-head th').forEach(th => {
    th.classList.remove('sorted-asc', 'sorted-desc');
    if (th.dataset.sort === key) th.classList.add(dir === 1 ? 'sorted-asc' : 'sorted-desc');
  });

  const groupToggle = $('#holdings-group-toggle');
  groupToggle.classList.toggle('on', state.holdingsGrouped);
  groupToggle.setAttribute('aria-pressed', String(state.holdingsGrouped));
  groupToggle.setAttribute('aria-label', state.holdingsGrouped
    ? 'Assettypes zijn gegroepeerd. Toon één doorlopende lijst.'
    : 'Assettypes staan in één lijst. Groepeer op ETF, crypto en aandelen.');
  groupToggle.title = state.holdingsGrouped
    ? 'Groepering uitschakelen'
    : 'Groeperen op ETF, crypto en aandelen';

  const groupedRows = HOLDINGS_GROUPS.map(group => ({
    ...group,
    rows: rows.filter(row => {
      const type = row.p.asset.type;
      return group.key === 'Overig'
        ? !['ETF', 'Crypto', 'Aandeel'].includes(type)
        : type === group.key;
    }),
  })).filter(group => group.rows.length);
  const showGroupHeaders = state.holdingsGrouped && groupedRows.length > 1;
  const sections = showGroupHeaders ? groupedRows : [{ rows }];

  for (const section of sections) {
    if (showGroupHeaders) {
      const groupRow = document.createElement('tr');
      const count = section.rows.length;
      groupRow.className = 'holdings-group-row';
      groupRow.dataset.holdingsGroup = section.key;
      groupRow.setAttribute('aria-label', `${section.label}, ${count} ${count === 1 ? 'positie' : 'posities'}`);
      groupRow.innerHTML = `<th colspan="7"><span class="holdings-group-label">${escapeHTML(section.label)}</span><span class="holdings-group-count">${count} ${count === 1 ? 'positie' : 'posities'}</span></th>`;
      tbody.appendChild(groupRow);
    }

    for (const row of section.rows) {
      const p = row.p, day = row.dayDisplay, freshness = row.freshness;
      const prices = MARKET.prices[p.asset.id];
      const spark = prices.slice(-7);

      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td><div class="asset-cell">
          <div class="asset-dot" style="background:${p.asset.color}">${escapeHTML(p.asset.id.slice(0, 4))}</div>
          <div><div class="asset-name">${escapeHTML(p.asset.name)}</div><div class="asset-ticker">${escapeHTML(p.asset.id)} · ${escapeHTML(p.asset.type)}</div></div>
        </div></td>
        <td>${fmtEUR2.format(p.price)}<br><span class="price-asof${freshness.warning ? ' stale' : ''}">${escapeHTML(freshness.text)}</span></td>
        <td>${day === null ? '<span class="muted">—</span>' : `<span class="pct ${day >= 0 ? 'up' : 'down'}">${fmtPct(day)}</span>`}</td>
        <td>${fmtNum.format(p.qty)}</td>
        <td><b>${fmtEUR.format(p.value)}</b></td>
        <td><span class="pct ${p.gain >= 0 ? 'up' : 'down'}">${fmtSignedEUR(p.gain)}<br><span style="font-size:11px">${fmtPct(p.gainPct, 1)}</span></span></td>
        <td>${sparklineSVG(spark)}</td>`;
      tr.addEventListener('click', () => {
        state.selectedAsset = p.asset.id;
        gotoView('asset');
      });
      tbody.appendChild(tr);
    }
  }
}

/* ============================================================
   WATCHLIST
   ============================================================ */
const WATCH_KEY = 'vermogen_watchlist_v1';

function loadWatchlist() {
  try {
    const ids = JSON.parse(localStorage.getItem(WATCH_KEY)) || [];
    return new Set(ids.filter(id => assetById(id)));
  } catch (e) { return new Set(); }
}
function saveWatchlist() {
  localStorage.setItem(WATCH_KEY, JSON.stringify([...state.watchlist]));
  notifyPersistentChange('watchlist');
}

function renderWatchlist(positions = state.positions || computePositions(state.txs, state.portfolio?.ledger)) {
  const held = new Set(positions.map(p => p.asset.id));

  const tbody = $('#watch-table tbody');
  tbody.innerHTML = '';
  $('#watch-empty').style.display = state.watchlist.size ? 'none' : '';
  for (const id of state.watchlist) {
    const a = assetById(id);
    if (!a) continue;
    const prices = MARKET.prices[id];
    const last = prices[prices.length - 1];
    const day = isObservedPrice(id, HISTORY_DAYS - 1) && isObservedPrice(id, HISTORY_DAYS - 2)
      ? (last / prices[prices.length - 2] - 1) * 100 : null;
    const fresh = isFreshPrice(id);
    const freshness = assetFreshnessPresentation(id, { compact: true });
    const m1 = fresh && marketCoverage(id, HISTORY_DAYS - 31) >= ANALYSIS_MIN_COVERAGE ? (last / prices[prices.length - 31] - 1) * 100 : null;
    const m3 = fresh && marketCoverage(id, HISTORY_DAYS - 91) >= ANALYSIS_MIN_COVERAGE ? (last / prices[prices.length - 91] - 1) * 100 : null;
    const metric = value => value === null ? '<span class="muted">—</span>' : `<span class="pct ${value >= 0 ? 'up' : 'down'}">${fmtPct(value, 1)}</span>`;

    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><div class="asset-cell">
        <div class="asset-dot" style="background:${a.color}">${escapeHTML(a.id.slice(0, 4))}</div>
        <div><div class="asset-name">${escapeHTML(a.name)}</div><div class="asset-ticker">${escapeHTML(a.id)} · ${escapeHTML(a.type)}${held.has(id) ? ' · in bezit' : ''}</div></div>
      </div></td>
      <td>${fmtEUR2.format(last)}<br><span class="price-asof${freshness.warning ? ' stale' : ''}">${escapeHTML(freshness.text)}</span></td>
      <td>${metric(day)}</td>
      <td>${metric(m1)}</td>
      <td>${metric(m3)}</td>
      <td><button class="tx-del" title="Niet meer volgen">★</button></td>`;
    tr.addEventListener('click', e => {
      if (e.target.closest('.tx-del')) return;
      state.selectedAsset = id;
      gotoView('asset');
    });
    tr.querySelector('.tx-del').addEventListener('click', () => {
      state.watchlist.delete(id);
      saveWatchlist();
      if (a.watchOnly) { removeWatchAsset(id); rebuildAssetSelects(); }
      renderWatchlist();
      toast(`☆ ${a.name} verwijderd uit watchlist`);
    });
    tbody.appendChild(tr);
  }
}

/* ---------- watchlist-zoekveld met suggesties ---------- */
function addToWatch(id) {
  state.watchlist.add(id);
  saveWatchlist();
  renderWatchlist();
  toast(`★ ${assetById(id).name} toegevoegd aan watchlist`);
}

async function addEntryToWatch(entry) {
  toast(`📡 Koersdata ophalen voor ${entry.name}…`);
  const result = await addWatchAsset(entry);
  if (!result.ok) { toast('⚠️ ' + result.error); return; }
  rebuildAssetSelects();
  addToWatch(entry.id);
}

async function findCryptoAssetEntry(query) {
  if (!networkConsentEnabled()) return { ok: false, error: 'Sta eerst externe koersdata toe bij Instellingen.' };
  try {
    const res = await fetch(`https://api.coingecko.com/api/v3/search?query=${encodeURIComponent(query)}`, { credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!res.ok) throw new Error('Netwerkfout');
    const data = await res.json();
    const coin = data.coins?.[0];
    if (!coin) return { ok: false, error: `Geen crypto gevonden voor “${cleanDisplayText(query, 50)}”.` };
    return {
      ok: true,
      entry: {
        id: normalizeAssetId(coin.symbol),
        name: cleanDisplayText(coin.name, 80),
        type: 'Crypto',
        cg: cleanDisplayText(coin.id, 100),
      },
    };
  } catch (error) {
    return { ok: false, error: 'CoinGecko-zoekopdracht mislukt.' };
  }
}

async function searchCryptoAndWatch(query) {
  const result = await findCryptoAssetEntry(query);
  if (!result.ok) { toast('⚠️ ' + result.error); return; }
  await addEntryToWatch(result.entry);
}

function buildWatchSuggestions(q) {
  const ql = q.trim().toLowerCase();
  if (!ql) return [];
  const held = new Set(currentPositions().map(p => p.asset.id));
  const out = [];
  for (const a of ASSETS) {
    if (state.watchlist.has(a.id)) continue;
    if (a.id.toLowerCase().includes(ql) || a.name.toLowerCase().includes(ql)) {
      out.push({ icon: '◉', label: `${a.name} (${a.id})`, type: a.type + (held.has(a.id) ? ' · in bezit' : ''), run: () => addToWatch(a.id) });
    }
  }
  for (const c of CATALOG) {
    if (assetById(c.id) || state.watchlist.has(c.id)) continue;
    if (c.id.toLowerCase().includes(ql) || c.name.toLowerCase().includes(ql)) {
      out.push({ icon: '★', label: `${c.name} (${c.id})`, type: c.type + ' · catalogus', run: () => addEntryToWatch(c) });
    }
  }
  const t = q.trim().toUpperCase();
  if (/^[A-Z0-9.\-]{1,10}$/.test(t)) {
    out.push({ icon: '🔎', label: `Zoek ticker "${t}" op de beurs`, type: 'Yahoo Finance', run: () => addEntryToWatch({ id: t, name: t, type: 'Aandeel' }) });
  }
  if (ql.length >= 3) {
    out.push({ icon: '🔎', label: `Zoek "${q.trim()}" als crypto`, type: 'CoinGecko', run: () => searchCryptoAndWatch(q.trim()) });
  }
  return out.slice(0, 8);
}

{
  const input = $('#watch-search');
  const box = $('#watch-suggest');
  let items = [], timer = null;

  function renderSuggest() {
    if (!items.length) { box.style.display = 'none'; return; }
    box.style.display = '';
    box.innerHTML = items.map((it, i) => `
      <div class="suggest-item" data-i="${i}">
        <span>${escapeHTML(it.icon)}</span>${escapeHTML(it.label)}<span class="s-type">${escapeHTML(it.type)}</span>
      </div>`).join('');
    box.querySelectorAll('.suggest-item').forEach(el => {
      el.addEventListener('mousedown', e => { // mousedown: vóór blur
        e.preventDefault();
        box.style.display = 'none';
        input.value = '';
        items[+el.dataset.i].run();
      });
    });
  }

  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => { items = buildWatchSuggestions(input.value); renderSuggest(); }, 200);
  });
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter' && items.length) {
      box.style.display = 'none';
      const it = items[0];
      input.value = '';
      it.run();
    } else if (e.key === 'Escape') { box.style.display = 'none'; }
  });
  input.addEventListener('blur', () => setTimeout(() => { box.style.display = 'none'; }, 150));
  input.addEventListener('focus', () => { if (items.length && input.value.trim()) renderSuggest(); });
}

/* ============================================================
   ASSET ANALYSE
   ============================================================ */
const assetSelect = $('#asset-select');
assetSelect.addEventListener('change', () => {
  state.selectedAsset = assetSelect.value;
  renderAssetView();
});

$('#chart-mode').addEventListener('click', e => {
  const btn = e.target.closest('button');
  if (!btn) return;
  $$('#chart-mode button').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  state.chartMode = btn.dataset.mode;
  renderAssetView();
});

function renderAssetView() {
  if (!ASSETS.length) return;
  ensureCurrentMarketGrid();
  const asset = assetById(state.selectedAsset) || ASSETS[0];
  state.selectedAsset = asset.id;
  assetSelect.value = asset.id;
  const prices = MARKET.prices[asset.id];
  const last = prices[prices.length - 1];
  const day = isObservedPrice(asset.id, HISTORY_DAYS - 1) && isObservedPrice(asset.id, HISTORY_DAYS - 2)
    ? (last / prices[prices.length - 2] - 1) * 100
    : null;

  $('#asset-title').textContent = asset.name;
  $('#asset-subtitle').textContent = `${asset.id} · ${asset.type}${asset.custom ? ' · geïmporteerd' : ''}`;
  $('#a-price').textContent = fmtEUR2.format(last);
  const freshness = assetFreshnessPresentation(asset.id);
  const freshnessEl = $('#a-price-asof');
  freshnessEl.textContent = freshness.text;
  freshnessEl.className = `kpi-freshness${freshness.warning ? ' has-warning' : ''}`;
  const dayEl = $('#a-day');
  dayEl.textContent = day === null ? 'dagresultaat niet beschikbaar' : fmtPct(day) + ' vandaag';
  dayEl.className = 'kpi-delta ' + (day === null ? 'muted' : day >= 0 ? 'up' : 'down');
  const volCap = analysisCapability(asset.id, 'volatility');
  const rsiCap = analysisCapability(asset.id, 'rsi');
  const macdCap = analysisCapability(asset.id, 'macd');
  const observed = observedPriceSample(asset.id, HISTORY_DAYS);
  $('#a-vol').textContent = volCap.available
    ? (annualizedVol(volCap.sample.prices, volCap.sample.prices.length - 1, marketPeriodsPerYear(asset)) * 100).toFixed(1).replace('.', ',') + '%'
    : '—';

  const r = rsi(rsiCap.sample.prices, 14);
  const lastRsi = r[r.length - 1];
  $('#a-rsi').textContent = rsiCap.available ? lastRsi.toFixed(0) : '—';
  const rsiLabel = $('#a-rsi-label');
  rsiLabel.textContent = rsiCap.available
    ? `${lastRsi > 70 ? 'overbought' : lastRsi < 30 ? 'oversold' : 'neutraal'} · ${rsiCap.sample.count} waarnemingen`
    : `${rsiCap.sample.count}/${rsiCap.minObservations} waarnemingen`;
  rsiLabel.className = 'kpi-delta ' + (rsiCap.available && lastRsi > 70 ? 'down' : rsiCap.available && lastRsi < 30 ? 'up' : 'muted');
  $('#a-observations').textContent = fmtNum.format(observed.count);
  $('#a-observations-range').textContent = observed.count
    ? `${fmtDateShort.format(observed.dates[0])}–${fmtDateShort.format(observed.dates[observed.dates.length - 1])}`
    : 'nog geen bronwaarnemingen';

  renderCompareChips();
  if (rsiCap.available) renderRsiChart(rsiCap.sample.prices, rsiCap.sample.dates);
  else $('#rsi-chart').innerHTML = capabilityUnavailableHTML(rsiCap);
  if (macdCap.available) renderMacdChart(macdCap.sample.prices, macdCap.sample.dates);
  else $('#macd-chart').innerHTML = capabilityUnavailableHTML(macdCap);

  drawAssetChart(asset);
}

function renderCompareChips() {
  const holder = $('#compare-chips');
  if (state.chartMode !== 'compare') { holder.style.display = 'none'; return; }
  holder.style.display = 'flex';
  holder.innerHTML = '';
  for (const a of ASSETS) {
    const on = a.id === state.selectedAsset || state.compareSet.has(a.id);
    const chip = document.createElement('button');
    chip.className = 'chip' + (on ? ' on' : '');
    if (on) chip.style.background = a.color;
    chip.textContent = a.id;
    chip.addEventListener('click', () => {
      if (a.id === state.selectedAsset) return; // basis-asset blijft aan
      if (state.compareSet.has(a.id)) state.compareSet.delete(a.id);
      else state.compareSet.add(a.id);
      renderAssetView();
    });
    holder.appendChild(chip);
  }
}

function drawAssetChart(asset) {
  const histDays = 240;
  const prices = MARKET.prices[asset.id];
  const hist = prices.slice(-histDays);
  const labels = MARKET.dates.slice(-histDays);
  const note = $('#forecast-note');

  /* ---- candles-modus ---- */
  if (state.chartMode === 'candles') {
    const n = 100;
    renderCandles($('#asset-chart'), {
      dates: MARKET.dates.slice(-n),
      candles: synthOHLC(prices.slice(-n - 1), asset.seed || 3).slice(1),
      yFmt: v => compactEUR(v),
    });
    note.innerHTML = `🕯️ <b>Afgeleide candlesticks</b> (100 dagen): alleen slotkoersen zijn brondata; open/hoog/laag zijn indicatief uit opeenvolgende slotkoersen opgebouwd.`;
    return;
  }

  /* ---- vergelijk-modus ---- */
  if (state.chartMode === 'compare') {
    const ids = [asset.id, ...state.compareSet].filter(id => assetById(id));
    const series = ids.map(id => {
      const a = assetById(id);
      const p = MARKET.prices[id].slice(-histDays);
      return { name: a.id, color: a.color, values: p.map(v => (v / p[0]) * 100), width: 2 };
    });
    renderLineChart($('#asset-chart'), { labels, series, yFmt: v => v.toFixed(0) });
    note.innerHTML = `📊 <b>Vergelijkingsmodus</b> — alle koersen geïndexeerd op 100 bij de start (240 dagen geleden). Klik op de tickers hierboven om assets toe te voegen of te verwijderen.`;
    return;
  }

  /* ---- lijn-modus (+ statistische uitschieters) ---- */
  const anomalies = detectAnomalies(prices.slice(-histDays - 1), 3)
    .map(a => ({ index: a.index - 1, color: '#fbbf24', z: a.z }))
    .filter(a => a.index >= 0 && a.index < histDays);

  const series = [{ name: asset.name, color: asset.color, values: [...hist], fill: true, width: 2.2 }];
  renderLineChart($('#asset-chart'), { labels, series, yFmt: v => compactEUR(v), markers: anomalies });

  const anomTxt = anomalies.length
    ? ` <b>${anomalies.length} anomalie${anomalies.length > 1 ? 'ën' : ''}</b> gemarkeerd (gele stippen): dagen met een rendement van meer dan 3 standaarddeviaties — vaak nieuws-events.`
    : '';
  note.innerHTML = `<b>Koershistorie:</b> de lijn toont opgeslagen dagkoersen; analyses gebruiken alleen werkelijk waargenomen intervallen.` + anomTxt;
}

function renderRsiChart(prices, dates) {
  const days = Math.min(240, prices.length);
  const r = rsi(prices, 14).slice(-days);
  const labels = dates.slice(-days);
  renderLineChart($('#rsi-chart'), {
    labels,
    series: [
      { name: 'RSI', color: '#22d3ee', values: r, width: 1.8 },
      { name: null, color: 'rgba(251,113,133,0.45)', values: new Array(days).fill(70), dash: '4 4', width: 1 },
      { name: null, color: 'rgba(52,211,153,0.45)', values: new Array(days).fill(30), dash: '4 4', width: 1 },
    ],
    yMin: 0, yMax: 100,
    yFmt: v => Math.round(v),
  });
}

function renderMacdChart(prices, dates) {
  const days = Math.min(240, prices.length);
  const { macdLine, signal } = macd(prices);
  const labels = dates.slice(-days);
  renderLineChart($('#macd-chart'), {
    labels,
    series: [
      { name: 'MACD', color: '#7c6bff', values: macdLine.slice(-days), width: 1.8 },
      { name: 'Signaal', color: '#fbbf24', values: signal.slice(-days), width: 1.5, dash: '3 3' },
    ],
    yFmt: v => v.toFixed(1),
  });
}

/* ============================================================
   EXPERIMENTELE MODELVERGELIJKING
   ============================================================ */
function renderMLLab() {
  if (!ASSETS.length) return;
  const asset = assetById(state.selectedAsset) || ASSETS[0];
  $('#arena-asset-name').textContent = asset.name;
  $('#arena-results').innerHTML = '<div class="palette-empty">Kies “Vergelijk modellen” om een lokale, historische validatie te starten.</div>';
}

/* ---------- model-arena ---------- */
$('#btn-arena').addEventListener('click', () => {
  const asset = assetById(state.selectedAsset) || ASSETS[0];
  const holder = $('#arena-results');
  const capability = analysisCapability(asset.id, 'model');
  if (!capability.available) { holder.innerHTML = capabilityUnavailableHTML(capability); return; }
  holder.innerHTML = '<div class="palette-empty">⚔ De drie modellen trainen en strijden nu…</div>';
  setTimeout(() => {
    let arena;
    try { arena = modelArena(capability.sample.prices.slice(-500)); }
    catch (e) { holder.innerHTML = `<div class="palette-empty">${escapeHTML(e.message)}</div>`; return; }
    const colors = { 'Neuraal netwerk': 'linear-gradient(90deg,#7c6bff,#22d3ee)', 'Ridge-regressie': 'linear-gradient(90deg,#22d3ee,#34d399)', 'Naïef momentum': 'linear-gradient(90deg,#5c6580,#9aa3bd)' };
    holder.innerHTML = `
      <div class="arena-grid">
        <div class="arena-col"><h3>Richting goed voorspeld (hit-rate)</h3><div id="arena-hit" class="bars-holder"></div></div>
        <div class="arena-col"><h3>Gemiddelde fout (MAE, lager = beter)</h3><div id="arena-mae" class="bars-holder"></div></div>
      </div>
      <div class="arena-verdict" id="arena-verdict"></div>`;
    renderMetricBars($('#arena-hit'), arena.results.map(r => ({
      name: r.name, value: r.hit, display: r.hit.toFixed(0) + '%', color: colors[r.name],
    })));
    renderMetricBars($('#arena-mae'), arena.results.map(r => ({
      name: r.name, value: r.mae, display: r.mae.toFixed(3), color: colors[r.name],
    })));
    const nn = arena.results[0], naive = arena.results[2];
    const verdict = nn.hit > naive.hit + 2
      ? `Het neurale netwerk voorspelt de richting in <b>${nn.hit.toFixed(0)}%</b> van de ${arena.testDays} out-of-sample dagen goed over ${arena.folds} folds — beter dan naïef momentum (${naive.hit.toFixed(0)}%). Dat is een bescheiden historische voorsprong, geen garantie.`
      : nn.hit > naive.hit - 2
        ? `Het verschil tussen het neurale netwerk (${nn.hit.toFixed(0)}%) en naïef momentum (${naive.hit.toFixed(0)}%) is verwaarloosbaar over ${arena.testDays} testdagen. Eerlijke les: koersvoorspelling is bruut moeilijk, en complexiteit is geen garantie.`
        : `Naïef momentum (${naive.hit.toFixed(0)}%) verslaat het neurale netwerk (${nn.hit.toFixed(0)}%) op deze ${arena.testDays} testdagen. Dit heet overfitting — het netwerk leerde patronen die niet generaliseren. Daarom is walk-forward validatie onmisbaar.`;
    $('#arena-verdict').innerHTML = `🏛️ <b>Oordeel:</b> ${verdict}`;
  }, 60);
});

/* ---------- Monte Carlo ---------- */
const PLANNING_SCENARIOS = Object.freeze({
  cautious: { label: 'Voorzichtig', mu: 0.03, sigma: 0.08 },
  base: { label: 'Basis', mu: 0.05, sigma: 0.14 },
  growth: { label: 'Groei', mu: 0.07, sigma: 0.22 },
});

function mcParams() {
  return {
    years: parseInt($('#mc-years').value, 10),
    monthly: parseInt($('#mc-monthly').value, 10),
    sims: parseInt($('#mc-sims').value, 10),
  };
}

function runMonteCarlo() {
  const { years, monthly, sims } = mcParams();
  $('#mc-years-label').textContent = `${years} jaar`;
  $('#mc-monthly-label').textContent = fmtEUR.format(monthly);
  $('#mc-sims-label').textContent = sims;

  const portfolio = currentPortfolio();
  const values = portfolio.values;
  const startValue = values[values.length - 1];
  if (startValue <= 0) {
    $('#mc-meta').textContent = 'nog geen portefeuillewaarde';
    $('#mc-results').innerHTML = '<div class="palette-empty">Voeg eerst vermogen toe om een scenario te berekenen.</div>';
    const ctx = $('#mc-canvas').getContext('2d');
    ctx.clearRect(0, 0, $('#mc-canvas').width, $('#mc-canvas').height);
    return;
  }
  const scenario = PLANNING_SCENARIOS[state.mcScenario] || PLANNING_SCENARIOS.base;
  const { mu, sigma } = scenario;

  const mc = monteCarlo({ startValue, monthly, years, sims, mu, sigma });
  renderMonteCarlo($('#mc-canvas'), mc, startValue);

  $('#mc-meta').textContent = `${scenario.label}: rendement ${(mu * 100).toFixed(0)}%/jr · volatiliteit ${(sigma * 100).toFixed(0)}%/jr`;

  const last = mc.bands;
  const end = i => last[i][last[i].length - 1];
  $('#mc-results').innerHTML = `
    <div class="mc-result"><div class="mc-r-label">Pessimistisch (p5)</div><div class="mc-r-val" style="color:var(--red)">${compactEUR(end('p5'))}</div></div>
    <div class="mc-result"><div class="mc-r-label">Mediaan scenario (p50)</div><div class="mc-r-val" style="color:var(--accent-2)">${compactEUR(end('p50'))}</div></div>
    <div class="mc-result"><div class="mc-r-label">Optimistisch (p95)</div><div class="mc-r-val" style="color:var(--green)">${compactEUR(end('p95'))}</div></div>`;
}

['mc-years', 'mc-monthly', 'mc-sims'].forEach(id => {
  $(`#${id}`).addEventListener('input', () => {
    clearTimeout(state.mcTimer);
    state.mcTimer = setTimeout(runMonteCarlo, 60);
  });
});

$('#mc-scenario').addEventListener('click', event => {
  const button = event.target.closest('button[data-scenario]');
  if (!button) return;
  state.mcScenario = button.dataset.scenario;
  $$('#mc-scenario button').forEach(item => item.classList.toggle('active', item === button));
  runMonteCarlo();
});

/* ============================================================
   BACKTEST
   ============================================================ */
const btAsset = $('#bt-asset');
btAsset.addEventListener('change', () => {
  state.selectedAsset = btAsset.value;
  runBacktest(false);
});
$('#bt-threshold').addEventListener('input', () => { runBacktest(false); });
$('#bt-play').addEventListener('click', () => runBacktest(true));

function renderBacktestView() {
  if (!ASSETS.length) return;
  if (assetById(state.selectedAsset)) btAsset.value = state.selectedAsset;
  else if (!btAsset.value) btAsset.value = ASSETS[0].id;
  runBacktest(false);
}

function runBacktest(animate) {
  if (!ASSETS.length) return;
  if (state.backtest.playing) { state.backtest.playing.cancel(); state.backtest.playing = null; }
  const assetId = btAsset.value || state.selectedAsset;
  const capability = analysisCapability(assetId, 'strategy');
  if (!capability.available) {
    $('#bt-metrics tbody').innerHTML = '';
    $('#bt-verdict').innerHTML = capabilityUnavailableHTML(capability);
    $('#bt-tune-result').innerHTML = '';
    const ctx = $('#bt-canvas').getContext('2d');
    ctx.clearRect(0, 0, $('#bt-canvas').width, $('#bt-canvas').height);
    return;
  }
  const threshold = parseFloat($('#bt-threshold').value);
  $('#bt-threshold-label').textContent = threshold.toFixed(2).replace('.', ',');

  const bt = computeBacktest(assetId, {
    threshold,
    days: Math.min(730, capability.sample.count),
    priceSeries: capability.sample.prices,
    dateSeries: capability.sample.dates,
  });
  state.backtest.data = bt;

  // resultaten-tabel: B&H + alle strategieën
  const tbody = $('#bt-metrics tbody');
  const pctCell = (v, digits = 1) => `<span class="pct ${v >= 0 ? 'up' : 'down'}">${fmtPct(v, digits)}</span>`;
  const rows = [
    { name: 'Kopen & vasthouden', color: '#9aa3bd', m: { ...bt.bhMetrics, trades: 0, winRate: null, exposure: 100 } },
    ...bt.strategies.map(s => ({ name: s.name, color: s.color, m: s.metrics })),
  ];
  tbody.innerHTML = rows.map(r => `
    <tr style="cursor:default">
      <td><span style="display:inline-block;width:10px;height:10px;border-radius:3px;background:${r.color};margin-right:9px"></span><b>${r.name}</b></td>
      <td>${pctCell(r.m.ret)}</td>
      <td>${r.name === 'Kopen & vasthouden' ? '—' : pctCell(r.m.ret - bt.bhMetrics.ret)}</td>
      <td style="color:var(--red)">−${r.m.dd.toFixed(1).replace('.', ',')}%</td>
      <td>${r.m.sharpe.toFixed(2).replace('.', ',')}</td>
      <td>${r.m.trades}</td>
      <td>${r.m.winRate === null ? '—' : r.m.winRate.toFixed(0) + '%'}</td>
      <td>${r.m.exposure.toFixed(0)}%</td>
    </tr>`).join('');

  const canvas = $('#bt-canvas');
  if (animate) {
    $('#bt-play').textContent = '⏳ Speelt af…';
    $('#bt-play').disabled = true;
    state.backtest.playing = playBacktest(canvas, bt, {
      speed: 4,
      onDone: () => {
        $('#bt-play').textContent = '▶ Afspelen';
        $('#bt-play').disabled = false;
        state.backtest.playing = null;
      },
    });
  } else {
    drawBacktestChart(canvas, bt);
  }

  // oordeel
  const a = assetById(assetId);
  const bh = bt.bhMetrics;
  const best = [...bt.strategies].sort((x, y) => y.metrics.ret - x.metrics.ret)[0];
  const bestSharpe = [...bt.strategies].sort((x, y) => y.metrics.sharpe - x.metrics.sharpe)[0];
  const verdicts = [];

  if (best.metrics.ret > bh.ret + 5) {
    verdicts.push({ icon: '🏆', text: `<b>${best.name} wint op rendement:</b> ${fmtPct(best.metrics.ret, 1)} tegenover ${fmtPct(bh.ret, 1)} voor kopen-en-vasthouden op ${a.name}. Let wel: één backtest is geen bewijs — het kan periode-geluk zijn.` });
  } else {
    verdicts.push({ icon: '🪑', text: `<b>Op puur rendement wint stilzitten (${fmtPct(bh.ret, 1)})</b> of is het verschil klein. Dat is geen bug maar een les: in trendmarkten is elk uitstapmoment een gemiste kans, en elke trade kost geld.` });
  }

  if (bestSharpe.metrics.sharpe > bh.sharpe + 0.1 || bestSharpe.metrics.dd < bh.dd - 3) {
    verdicts.push({ icon: '🛡️', text: `<b>Maar kijk naar risico:</b> ${bestSharpe.name} haalt een Sharpe van ${bestSharpe.metrics.sharpe.toFixed(2)} (markt: ${bh.sharpe.toFixed(2)}) met een max. drawdown van −${bestSharpe.metrics.dd.toFixed(1)}% (markt: −${bh.dd.toFixed(1)}%). Hetzelfde of iets minder rendement met véél minder diepe dalen — dát is waar deze strategieën goed in zijn.` });
  }

  const klassiek = bt.strategies[0], hyst = bt.strategies[1];
  if (hyst.metrics.trades < klassiek.metrics.trades) {
    verdicts.push({ icon: '🔇', text: `<b>Hysterese in actie:</b> ${hyst.metrics.trades} trades in plaats van ${klassiek.metrics.trades} bij klassiek. Minder heen-en-weer gehandel rond de drempel = minder kosten en minder whipsaw-verliezen.` });
  }
  verdicts.push({ icon: '🎛️', text: `Schuif aan de <b>strategiedrempel</b> en zie hoe de resultaten verspringen. Als een strategie alleen werkt bij precies één drempelwaarde, heb je geen strategie maar een toevalstreffer (overfitting). Robuuste strategieën blijven redelijk over een héle range van drempels.` });
  $('#bt-verdict').innerHTML = verdicts.map(v => `<div class="ai-insight"><div class="ai-icon">${v.icon}</div><div>${v.text}</div></div>`).join('');
}

/* ============================================================
   INZICHTEN
   ============================================================ */
function renderInsights() {
  const portfolio = currentPortfolio();
  const positions = currentPositions();
  if (!positions.length) return;
  const allocation = portfolioAllocation(positions, portfolio.cash);
  const total = allocation.total;

  const weights = allocation.concentrationWeights;
  const hhi = weights.reduce((s, w) => s + w * w, 0);
  const nBuckets = weights.length;
  const divScore = nBuckets > 1
    ? Math.max(0, Math.min(100, Math.round((1 - (hhi - 1 / nBuckets) / (1 - 1 / nBuckets)) * 100)))
    : 0;

  $('#i-div').textContent = divScore + '/100';
  const divLabel = $('#i-div-label');
  divLabel.textContent = divScore > 70 ? 'goed gespreid' : divScore > 45 ? 'kan beter' : 'geconcentreerd';
  divLabel.className = 'kpi-delta ' + (divScore > 70 ? 'up' : divScore > 45 ? 'muted' : 'down');
  divLabel.title = 'Assetwegingen en cash gebruiken dezelfde totale-portefeuillewaarde als noemer.';

  renderStressButtons(positions, portfolio.cash);
  renderReturnBars($('#returns-bars'), positions.map(p => ({ name: p.asset.id, pct: p.gainPct })));

  const riskSelection = eligiblePositionsFor(positions, 'correlation');
  const risk = portfolioRiskAnalysis(
    riskSelection.eligible,
    riskSelection.excluded.length ? 0 : portfolio.cash,
  );
  const excludedNames = riskSelection.excluded.map(item => item.position.asset.id);
  if (!risk.available) {
    $('#i-vol').textContent = '—';
    $('#i-sharpe').textContent = '—';
    $('#i-dd').textContent = '—';
    $('#i-sharpe-label').textContent = risk.reason;
    $('#i-sharpe-label').className = 'kpi-delta muted';
  } else {
    $('#i-vol').textContent = (risk.vol * 100).toFixed(1).replace('.', ',') + '%';
    $('#i-sharpe').textContent = risk.sharpe.toFixed(2).replace('.', ',');
    $('#i-dd').textContent = '−' + (risk.mdd * 100).toFixed(1).replace('.', ',') + '%';
  }
  const shLabel = $('#i-sharpe-label');
  if (risk.available) {
    const scope = excludedNames.length ? ` · ${risk.ids.length}/${positions.length} posities` : '';
    shLabel.textContent = (risk.sharpe > 1.5 ? 'uitstekend' : risk.sharpe > 1 ? 'goed' : risk.sharpe > 0.5 ? 'redelijk' : 'matig') + scope;
    shLabel.className = 'kpi-delta ' + (risk.sharpe > 1 ? 'up' : risk.sharpe > 0.5 ? 'muted' : 'down');
    shLabel.title = `Huidige-weging-proxy op ${risk.sampling.sampleCount} gezamenlijke waargenomen intervallen.${excludedNames.length ? ` Uitgesloten: ${excludedNames.join(', ')}.` : ''}`;
  }
  renderTargetAllocation(positions, portfolio.cash);
  renderCorrelation(riskSelection.eligible, excludedNames);

  if (!state.twr) state.twr = twrSeries(state.txs, portfolio.values, portfolio.ledger);
  const portfolioTail = reliablePortfolioTail(positions.map(position => position.asset.id));
  const years = portfolioTail.fresh && portfolioTail.days >= 90
    ? twrPerYear(state.twr, Math.max(HISTORY_DAYS - 730, portfolioTail.start))
    : [];
  if (years.length) renderReturnBars($('#twr-bars'), years.map(y => ({ name: String(y.year), pct: y.pct })));
  else $('#twr-bars').innerHTML = `<div class="palette-empty">TWR vereist minimaal 90 aaneengesloten betrouwbare kalenderdagen voor alle gehouden posities; beschikbaar: ${portfolioTail.days}.</div>`;

  const scatterSelection = eligiblePositionsFor(positions, 'volatility');
  const points = scatterSelection.eligible.map(p => {
    const capability = analysisCapability(p.asset.id, 'volatility');
    const periods = marketPeriodsPerYear(p.asset);
    return {
      name: p.asset.id,
      x: annualizedVol(capability.sample.prices, capability.sample.count - 1, periods) * 100,
      y: annualizedReturn(capability.sample.prices, capability.sample.count - 1, periods) * 100,
      r: 8 + Math.sqrt(p.value / total) * 26,
      color: p.asset.color,
    };
  });
  if (points.length) renderScatter($('#scatter-chart'), points, v => v.toFixed(0) + '%', v => v.toFixed(0) + '%');
  else $('#scatter-chart').innerHTML = '<div class="palette-empty">Geen positie heeft voldoende waargenomen koersen voor risico versus rendement.</div>';

  renderPortfolioChecks(positions, total, {
    vol: risk.available ? risk.vol : 0,
    sharpe: risk.available ? risk.sharpe : 0,
    mdd: risk.available ? risk.mdd : 0,
    riskAvailable: risk.available,
    divScore,
    hhi,
  });
}

/* ---------- doelallocatie ---------- */
const TARGETS_KEY = 'vermogen_targets_v1';

function loadTargetAllocations() {
  try {
    const parsed = JSON.parse(localStorage.getItem(TARGETS_KEY) || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed)
      .filter(([id, value]) => (id === 'CASH' || assetById(id)) && Number.isFinite(Number(value)))
      .map(([id, value]) => [id, Math.max(0, Math.min(100, Number(value)))]));
  } catch (error) { return {}; }
}

function currentAllocationTargets(positions, cash) {
  const total = positions.reduce((sum, position) => sum + position.value, 0) + Math.max(0, cash || 0);
  if (total <= 0) return {};
  return Object.fromEntries([
    ...positions.map(position => [position.asset.id, position.value / total * 100]),
    ['CASH', Math.max(0, cash || 0) / total * 100],
  ]);
}

function targetInputs() {
  return Object.fromEntries([...$$('#target-allocation input[data-target-id]')].map(input => [input.dataset.targetId, Number(input.value)]));
}

function renderTargetAllocation(positions, cash, override = null) {
  const stored = override || loadTargetAllocations();
  const hasStored = Object.keys(stored).length > 0;
  const targets = hasStored ? stored : currentAllocationTargets(positions, cash);
  const result = allocationDrift(positions, cash, targets);
  $('#target-allocation').innerHTML = `
    <div class="table-wrap"><table class="holdings-table target-table">
      <thead><tr><th>Onderdeel</th><th>Huidig</th><th>Jouw doel</th><th>Afwijking</th><th>Waardeverschil</th></tr></thead>
      <tbody>${result.rows.map(row => `
        <tr style="cursor:default">
          <td><b>${escapeHTML(row.name || row.id)}</b>${row.id === 'CASH' ? '' : ` <span class="muted">(${escapeHTML(row.id)})</span>`}</td>
          <td>${row.currentPct.toFixed(1).replace('.', ',')}%</td>
          <td><input class="input target-input" type="number" min="0" max="100" step="0.1" value="${+row.targetPct.toFixed(4)}" data-target-id="${escapeHTML(row.id)}" aria-label="Doelpercentage ${escapeHTML(row.name || row.id)}">%</td>
          <td class="${Math.abs(row.driftPct) < 0.5 ? 'muted' : row.driftPct > 0 ? 'pct up' : 'pct down'}">${row.driftPct > 0 ? '+' : ''}${row.driftPct.toFixed(1).replace('.', ',')} pp</td>
          <td>${fmtSignedEUR(row.valueDifference)}</td>
        </tr>`).join('')}</tbody>
    </table></div>`;
  $('#target-summary').textContent = `${hasStored ? 'Bewaarde' : 'Huidige'} doelen tellen op tot ${result.targetTotal.toFixed(1).replace('.', ',')}%. Waardeverschil = huidige waarde min jouw doelwaarde; dit is geen transactieadvies.`;
}

$('#targets-current').addEventListener('click', () => {
  const portfolio = currentPortfolio();
  renderTargetAllocation(currentPositions(), portfolio.cash, currentAllocationTargets(currentPositions(), portfolio.cash));
});

$('#targets-save').addEventListener('click', () => {
  const targets = targetInputs();
  if (Object.values(targets).some(value => !Number.isFinite(value) || value < 0 || value > 100)) {
    toast('⚠️ Vul per onderdeel een percentage tussen 0 en 100 in');
    return;
  }
  const total = Object.values(targets).reduce((sum, value) => sum + value, 0);
  if (Math.abs(total - 100) > 0.05) {
    toast(`⚠️ Doelpercentages tellen op tot ${total.toFixed(1).replace('.', ',')}%; maak dit 100%`);
    return;
  }
  localStorage.setItem(TARGETS_KEY, JSON.stringify(targets));
  notifyPersistentChange('targets');
  renderTargetAllocation(currentPositions(), currentPortfolio().cash);
  toast('✓ Doelallocatie bewaard');
});

function jointSamplingDescription(sampling) {
  if (!sampling?.sampleCount || !sampling.firstDate || !sampling.lastDate) {
    return 'Geen gezamenlijke waargenomen rendementsintervallen beschikbaar.';
  }
  const first = fmtDate.format(localDateFromKey(sampling.firstDate));
  const last = fmtDate.format(localDateFromKey(sampling.lastDate));
  return `${sampling.sampleCount} gezamenlijke waargenomen intervallen (${first}–${last}); doorgetrokken kalenderdagen uitgesloten · annualisatie ${sampling.periodsPerYear.toFixed(0)} periodes/jaar.`;
}

/* ---------- correlatie ---------- */
function renderCorrelation(positions, excluded = []) {
  const ids = positions.map(p => p.asset.id);
  const analysis = correlationAnalysis(ids);
  $('#corr-sampling').textContent = jointSamplingDescription(analysis.sampling) + (excluded.length ? ` · uitgesloten: ${excluded.join(', ')}` : '');
  state._maxCorrPair = null;
  if (ids.length < 2 || !analysis.available) {
    const reason = ids.length < 2 ? 'Minimaal 2 posities nodig voor een correlatiematrix.' : analysis.reason;
    $('#corr-heatmap').innerHTML = `<div class="palette-empty">${escapeHTML(reason)}</div>`;
    return;
  }
  const corr = analysis.matrix;
  renderHeatmap($('#corr-heatmap'), ids, corr);
  // hoogste paar bewaren voor de regelgebaseerde portefeuillecontroles
  let maxPair = null;
  for (let i = 0; i < ids.length; i++)
    for (let j = i + 1; j < ids.length; j++)
      if (!maxPair || corr[i][j] > maxPair.c) maxPair = { a: ids[i], b: ids[j], c: corr[i][j] };
  state._maxCorrPair = maxPair;
}

/* ---------- stress-test ---------- */
function renderStressButtons(positions, cash = 0) {
  const holder = $('#stress-buttons');
  holder.innerHTML = '';
  for (const sc of STRESS_SCENARIOS) {
    const btn = document.createElement('button');
    btn.className = 'stress-btn';
    btn.innerHTML = `${sc.icon} ${sc.name}<span class="s-desc">${sc.desc}</span>`;
    btn.addEventListener('click', () => {
      $$('.stress-btn').forEach(b => b.classList.remove('on'));
      btn.classList.add('on');
      runStress(positions, sc, cash);
    });
    holder.appendChild(btn);
  }
  $('#stress-result').innerHTML = '<div class="palette-empty">Kies een scenario om de klap op je portefeuille te zien.</div>';
}

function runStress(positions, scenario, cash = 0) {
  const res = applyStress(positions, scenario, cash);
  const holder = $('#stress-result');
  const recovery = Number.isFinite(res.recoveryYears)
    ? `~${res.recoveryYears.toFixed(1).replace('.', ',')} jaar`
    : 'niet berekenbaar';
  holder.innerHTML = `
    <div class="stress-summary">
      <span class="s-big">${fmtPct(res.lossPct, 1)}</span>
      <span class="s-sub">${fmtEUR.format(res.before)} → <b>${fmtEUR.format(res.after)}</b></span>
      <span class="s-sub">cash ${fmtEUR.format(res.cash)} blijft ongewijzigd</span>
      <span class="s-sub">geschat herstel: <b>${recovery}</b> bij 6%/jr</span>
    </div>
    <div class="bars-holder" id="stress-bars"></div>`;
  renderReturnBars($('#stress-bars'), res.rows.map(r => ({ name: r.asset.id, pct: r.shock * 100 })));
}

/* ---------- regelgebaseerde portefeuillecontroles ---------- */
function renderPortfolioChecks(positions, total, m) {
  const insights = [];
  const top = positions[0];
  const topW = (top.value / total) * 100;
  const topName = escapeHTML(top.asset.name);

  if (topW > 35) {
    insights.push({ icon: '⚠️', text: `<b>Concentratierisico:</b> ${topName} is <b>${topW.toFixed(0)}%</b> van je portefeuille. Een sterke daling van deze positie heeft daardoor relatief veel effect op het totaal.` });
  } else {
    insights.push({ icon: '✅', text: `<b>Spreiding:</b> je grootste positie (${topName}) is ${topW.toFixed(0)}% van het geheel — geen enkele positie domineert.` });
  }

  if (state._maxCorrPair && state._maxCorrPair.c > 0.65) {
    const p = state._maxCorrPair;
    insights.push({ icon: '🔗', text: `<b>Verborgen dubbeling:</b> ${p.a} en ${p.b} bewegen sterk samen (correlatie ${p.c.toFixed(2).replace('.', ',')}). Op papier twee posities, in de praktijk grotendeels één gok.` });
  }

  const crypto = positions.filter(p => p.asset.type === 'Crypto');
  const cryptoW = crypto.reduce((s, p) => s + p.value, 0) / total * 100;
  if (cryptoW > 25) {
    insights.push({ icon: '🎢', text: `<b>Crypto-blootstelling:</b> ${cryptoW.toFixed(0)}% van je portefeuille is crypto.${m.riskAvailable ? ` Dat kan een flink deel van de gemeten volatiliteit van ${(m.vol * 100).toFixed(0)}% verklaren.` : ' Er is nog onvoldoende gezamenlijke koershistorie om de portefeuillevolatiliteit betrouwbaar te meten.'}` });
  } else if (cryptoW > 0) {
    insights.push({ icon: '🪙', text: `<b>Crypto:</b> met ${cryptoW.toFixed(0)}% blootstelling blijft de impact van crypto-volatiliteit beheersbaar.` });
  }

  const best = [...positions].sort((a, b) => b.gainPct - a.gainPct)[0];
  const worst = [...positions].sort((a, b) => a.gainPct - b.gainPct)[0];
  insights.push({ icon: '🏆', text: `<b>Beste positie:</b> ${escapeHTML(best.asset.name)} met ${fmtPct(best.gainPct, 1)} rendement (${fmtSignedEUR(best.gain)}).` });
  if (worst.gainPct < 0) {
    insights.push({ icon: '📉', text: `<b>Zwakste positie:</b> ${escapeHTML(worst.asset.name)} staat op ${fmtPct(worst.gainPct, 1)} (${fmtSignedEUR(worst.gain)}). Dit beschrijft alleen het gerealiseerde en ongerealiseerde verleden.` });
  }

  if (!m.riskAvailable) {
    insights.push({ icon: 'ℹ️', text: '<b>Risico-rendement:</b> nog niet beoordeeld, omdat er onvoldoende gezamenlijke waargenomen koersintervallen zijn.' });
  } else if (m.sharpe > 1) {
    insights.push({ icon: '📐', text: `<b>Risico-rendement:</b> de historische Sharpe-ratio is ${m.sharpe.toFixed(2)} en de gemeten maximale drawdown −${(m.mdd * 100).toFixed(0)}%. Dit is een terugblik, geen verwachting.` });
  } else {
    insights.push({ icon: '📐', text: `<b>Risico-rendement:</b> de historische Sharpe-ratio is ${m.sharpe.toFixed(2)} bij een gemeten maximale drawdown van −${(m.mdd * 100).toFixed(0)}%. Dit is een terugblik, geen verwachting.` });
  }

  $('#portfolio-checks').innerHTML = insights.map(i =>
    `<div class="ai-insight"><div class="ai-icon">${i.icon}</div><div>${i.text}</div></div>`).join('');
}

/* ============================================================
   TRANSACTIES + IMPORT
   ============================================================ */
const TX_TYPE_UI = Object.freeze({
  buy: { label: 'Koop', className: 'tx-buy' },
  sell: { label: 'Verkoop', className: 'tx-sell' },
  deposit: { label: 'Storting', className: 'tx-cash-in' },
  withdrawal: { label: 'Opname', className: 'tx-cash-out' },
  dividend: { label: 'Dividend', className: 'tx-income' },
  interest: { label: 'Rente', className: 'tx-income' },
  fee: { label: 'Kosten', className: 'tx-cost' },
  tax: { label: 'Belasting', className: 'tx-cost' },
  split: { label: 'Split', className: 'tx-action' },
  transfer_in: { label: 'Transfer in', className: 'tx-transfer' },
  transfer_out: { label: 'Transfer uit', className: 'tx-transfer' },
});

function transactionTableValues(tx) {
  const currency = tx.currency || 'EUR';
  if (TRADE_TYPES.has(tx.type)) {
    const amount = tx.type === 'buy' ? transactionTradeGrossEur(tx) : transactionTradeNetEur(tx);
    return { qty: fmtNum.format(tx.qty), price: `${fmtNum.format(tx.price)} ${currency}`, amount };
  }
  if (TRANSFER_TYPES.has(tx.type)) {
    return { qty: fmtNum.format(tx.qty), price: `${fmtNum.format(tx.price)} ${currency}`, amount: transactionTransferValueEur(tx) };
  }
  if (tx.type === 'split') return { qty: `× ${fmtNum.format(tx.ratio)}`, price: '—', amount: null };
  const amount = transactionAmountEur(tx);
  const sign = ['withdrawal', 'fee', 'tax'].includes(tx.type) ? -1 : 1;
  return { qty: '—', price: `${fmtNum.format(tx.amount)} ${currency}`, amount: sign * amount };
}

function renderTransactions() {
  state.portfolio = computePortfolioSeries(state.txs);
  state.positions = computePositions(state.txs, state.portfolio.ledger);
  const tbody = $('#tx-table tbody');
  tbody.innerHTML = '';
  const sorted = [...state.txs].sort((a, b) => new Date(b.date) - new Date(a.date));
  $('#tx-count').textContent = `${sorted.length} boekingen · cash ${fmtEUR2.format(state.portfolio.cash)}`;
  renderBrokerImportGuidance();
  for (const tx of sorted) {
    const typeUi = TX_TYPE_UI[tx.type] || { label: tx.type, className: 'tx-action' };
    const a = tx.asset ? (assetById(tx.asset) || { color: '#5c6580', id: tx.asset, name: tx.asset }) : null;
    const display = transactionTableValues(tx);
    const tr = document.createElement('tr');
    tr.style.cursor = 'default';
    tr.dataset.txId = tx.id;
    if (tx.note) tr.title = tx.note;
    tr.innerHTML = `
      <td>${fmtDate.format(new Date(tx.date))}</td>
      <td><span class="tx-badge ${typeUi.className}">${typeUi.label}</span>${String(tx.id).startsWith('dca-') ? ' <span class="tag tag-dca">DCA</span>' : ''}${tx.external ? ' <span class="tag tag-external" title="Direct extern afgerekend">extern</span>' : ''}</td>
      <td>${a ? `<div class="asset-cell"><div class="asset-dot" style="background:${safeColor(a.color)};width:26px;height:26px;border-radius:8px;font-size:9px">${escapeHTML(a.id.slice(0, 3))}</div>${escapeHTML(a.name)}</div>` : '<span class="muted">Cashrekening</span>'}</td>
      <td>${display.qty}</td>
      <td>${display.price}</td>
      <td class="${display.amount !== null && display.amount < 0 ? 'pct down' : ''}"><b>${display.amount === null ? '—' : fmtEUR2.format(display.amount)}</b></td>
      <td><button class="tx-del" title="Verwijderen">✕</button></td>`;
    tr.querySelector('.tx-del').addEventListener('click', () => {
      state.txs = state.txs.filter(t => t.id !== tx.id);
      saveTransactions(state.txs);
      invalidateDerived();
      renderTransactions();
      toast('Transactie verwijderd');
    });
    tbody.appendChild(tr);
  }
  renderLedgerSummary();
  renderReconciliation();
  renderImportReport();
}

function ledgerIssuePresentation(issue) {
  const details = issue.details || {};
  const asset = cleanDisplayText(issue.asset || '', 16);
  let title = issue.message;
  if ((issue.code === 'oversell' || issue.code === 'overtransfer')
      && Number.isFinite(details.requestedQty) && Number.isFinite(details.availableQty)) {
    const action = issue.code === 'oversell' ? 'Verkoop' : 'Uitgaande transfer';
    const shortage = Number.isFinite(details.shortageQty)
      ? details.shortageQty
      : Math.max(0, details.requestedQty - details.availableQty);
    title = `${action} ${fmtQty.format(details.requestedQty)} ${asset} · beschikbaar ${fmtQty.format(details.availableQty)} · tekort ${fmtQty.format(shortage)}`;
  }
  const guidance = {
    'negative-cash': 'Controleer of vóór dit moment een storting ontbreekt of een trade ten onrechte als intern is geboekt.',
    oversell: 'Niet verwerkt. Controleer eerst de oudste melding voor deze asset: vaak ontbreekt een eerdere aankoop/transfer of is de verkochte hoeveelheid onjuist.',
    overtransfer: 'Niet verwerkt. Controleer eerst de oudste melding voor deze asset of boek de inkomende transfer op de juiste eerdere datum.',
    'split-without-position': 'Niet verwerkt. Koppel de split aan een bestaande positie of corrigeer de boekingsdatum.',
    'future-transaction': 'Niet verwerkt zolang de datum in de toekomst ligt. Corrigeer de boekingsdatum als dat niet de bedoeling is.',
  };
  const date = issue.date && Number.isFinite(new Date(issue.date).getTime())
    ? fmtDate.format(new Date(issue.date))
    : '';
  const skipped = ['oversell', 'overtransfer', 'split-without-position', 'future-transaction'].includes(issue.code);
  return {
    title,
    guidance: guidance[issue.code] || 'Controleer de betrokken boeking en de oorspronkelijke brokerexport.',
    date,
    state: skipped ? 'Niet verwerkt' : 'Controle nodig',
  };
}

function renderLedgerSummary() {
  const ledger = state.portfolio?.ledger || buildPortfolioLedger(state.txs);
  const openCost = Object.values(ledger.positions).reduce((sum, position) => sum + position.cost, 0);
  const cards = [
    ['Cashsaldo', fmtEUR2.format(ledger.cash), ledger.cash < -0.005 ? 'down' : ''],
    ['Open kostbasis', fmtEUR.format(openCost), ''],
    ['Gerealiseerd resultaat', fmtSignedEUR(ledger.realized), ledger.realized >= 0 ? 'up' : 'down'],
    ['Inkomsten', fmtEUR2.format(ledger.income), ledger.income > 0 ? 'up' : ''],
    ['Kosten + belasting', fmtEUR2.format(ledger.fees + ledger.taxes), ledger.fees + ledger.taxes > 0 ? 'down' : ''],
  ];
  $('#ledger-summary').innerHTML = cards.map(([label, value, tone]) => `
    <div class="ledger-stat"><span>${label}</span><b class="${tone}">${value}</b></div>`).join('');
  const issues = ledger.issues;
  const holder = $('#ledger-issues');
  if (!issues.length) { holder.innerHTML = ''; return; }
  holder.innerHTML = `
    <details class="ledger-issues-panel" open>
      <summary><span>⚠ ${issues.length} boekhoudkundig aandachtspunt${issues.length > 1 ? 'en' : ''}</span><span class="details-hint">bekijk hersteladvies</span></summary>
      <p class="ledger-issues-intro">Verkopen, uitgaande transfers, splits en toekomstige boekingen die niet uitvoerbaar zijn, worden uit voorzorg overgeslagen. Los per asset de <b>oudste melding eerst</b> op; latere tekorten kunnen daarvan een gevolg zijn.</p>
      <ul>${issues.map(issue => {
        const presentation = ledgerIssuePresentation(issue);
        return `<li>
        <span><b class="ledger-issue-title">${escapeHTML(presentation.title)}</b><small>${escapeHTML(presentation.guidance)}</small><span class="ledger-issue-meta"><span class="ledger-issue-state">${escapeHTML(presentation.state)}</span>${presentation.date ? `<span>${escapeHTML(presentation.date)}</span>` : ''}</span></span>
        ${issue.txId ? `<button class="btn btn-ghost btn-xs" data-ledger-tx="${escapeHTML(issue.txId)}">Toon boeking</button>` : ''}
      </li>`; }).join('')}</ul>
    </details>`;
  holder.querySelectorAll('[data-ledger-tx]').forEach(button => {
    button.addEventListener('click', () => {
      const row = [...$('#tx-table tbody').rows].find(candidate => candidate.dataset.txId === button.dataset.ledgerTx);
      if (!row) return;
      row.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth', block: 'center' });
      row.classList.add('tx-highlight');
      setTimeout(() => row.classList.remove('tx-highlight'), 2200);
    });
  });
}

function renderReconciliation() {
  const snapshot = loadReconciliation();
  const report = reconcilePortfolio(state.txs, snapshot, state.portfolio?.ledger);
  const configured = Boolean(snapshot.date || Object.keys(snapshot.assets || {}).length || snapshot.cash !== null);
  const rows = report.rows.map(row => {
    const difference = row.difference === null ? '—' : fmtNum.format(row.difference);
    const differenceClass = row.difference === null ? 'muted' : row.balanced ? 'up' : 'down';
    return `<tr>
      <td><b>${escapeHTML(assetById(row.asset)?.name || row.asset)}</b> <span class="muted">${escapeHTML(row.asset)}</span></td>
      <td>${fmtNum.format(row.expected)}</td>
      <td><input class="input recon-input" type="number" min="0" step="any" data-recon-asset="${escapeHTML(row.asset)}" value="${row.actual === null ? '' : row.actual}"></td>
      <td><span class="pct ${differenceClass}">${difference}</span></td>
    </tr>`;
  });
  rows.push(`<tr>
    <td><b>Cashrekening</b> <span class="muted">EUR</span></td>
    <td>${fmtEUR2.format(report.cash.expected)}</td>
    <td><input class="input recon-input" type="number" step="any" id="recon-cash" value="${report.cash.actual === null ? '' : report.cash.actual}"></td>
    <td><span class="pct ${report.cash.difference === null ? 'muted' : report.cash.balanced ? 'up' : 'down'}">${report.cash.difference === null ? '—' : fmtEUR2.format(report.cash.difference)}</span></td>
  </tr>`);
  $('#recon-rows').innerHTML = rows.join('');

  const checked = report.checkedAt ? ` · opgeslagen ${fmtDate.format(new Date(report.checkedAt))}` : '';
  const status = !configured
    ? { className: 'neutral', text: 'Nog niet ingesteld. Open deze controle alleen wanneer je de berekende stand met je broker wilt vergelijken.' }
    : !report.complete
      ? { className: 'pending', text: 'De momentopname is onvolledig. Vul alle berekende posities en cash in.' }
    : report.balanced
      ? { className: 'ok', text: '✓ Ledger en brokerstand sluiten volledig aan.' }
      : { className: 'error', text: 'Verschillen gevonden. Controleer ontbrekende transacties, fees, splits of transfers.' };
  $('#recon-status').className = `recon-status ${status.className}`;
  $('#recon-status').textContent = status.text + checked;
  $('#recon-summary-status').textContent = !configured
    ? 'Niet ingesteld · optionele controle'
    : !report.complete
      ? 'Momentopname onvolledig'
      : report.balanced ? '✓ Sluit aan met brokerstand' : '⚠ Verschillen gevonden';
  const panel = $('#reconciliation-panel');
  if (!panel.dataset.initialized) {
    panel.open = configured && (!report.complete || !report.balanced);
    panel.dataset.initialized = 'true';
  }
}

$('#recon-save').addEventListener('click', () => {
  try {
    const assets = {};
    $$('[data-recon-asset]').forEach(input => {
      if (input.value !== '') assets[input.dataset.reconAsset] = Number(input.value);
    });
    saveReconciliation({ assets, cash: $('#recon-cash').value });
    renderReconciliation();
    toast('✅ Brokerstand opgeslagen en vergeleken');
  } catch (error) {
    toast('⚠️ ' + error.message);
  }
});

function renderImportReport() {
  const holder = $('#import-report');
  if (!IMPORT_REPORT || !state.txs.length) { holder.innerHTML = ''; return; }
  const r = IMPORT_REPORT;
  const fingerprint = cleanDisplayText(r.date || `${r.txCount}-${r.assetCount}`, 80);
  try {
    if (sessionStorage.getItem('vermogen_import_report_dismissed_v1') === fingerprint) { holder.innerHTML = ''; return; }
  } catch (error) { /* sessionStorage kan in privacy-modus ontbreken */ }
  const symbols = Array.isArray(r.symbols) ? r.symbols.map(normalizeAssetId).filter(Boolean).map(escapeHTML) : [];
  const histMatched = Math.max(0, Number(r.histMatched) || 0);
  const synthesized = Math.max(0, Number(r.synthesized) || 0);
  const diagnostics = r.importDiagnostics && typeof r.importDiagnostics === 'object' ? r.importDiagnostics : null;
  const diagnosticText = diagnostics && (diagnostics.rejectedRows || diagnostics.ignoredRows || diagnostics.assumptionCount)
    ? `<div class="ledger-warning">Importcontrole: ${Number(diagnostics.rejectedRows) || 0} afgewezen, ${Number(diagnostics.ignoredRows) || 0} genegeerd en ${Number(diagnostics.assumptionCount) || 0} expliciet geïnterpreteerd.</div>`
    : '';
  const hasWarnings = Boolean(diagnosticText || synthesized || r.migrationWarning);
  holder.innerHTML = `
    <details class="import-report-card"${hasWarnings ? ' open' : ''}>
      <summary><span>📥 <b>Laatste import</b> · ${Number(r.txCount) || 0} transacties over ${Number(r.assetCount) || 0} assets</span><span class="details-hint">details</span></summary>
      <div class="import-report-body">
        <p>${symbols.length ? `Assets: ${symbols.join(', ')}. ` : ''}
        ${histMatched ? `Voor ${histMatched} asset(s) is gedateerde bronhistorie uit het bestand gebruikt. ` : ''}
        ${synthesized ? `Voor ${synthesized} asset(s) is de historie gereconstrueerd rond transactiekoersen. Deze reeks is alleen voor visualisatie en uitgesloten van analyse.` : ''}
        </p>
        ${diagnosticText}
        ${r.migrationWarning ? `<div class="ledger-warning">⚠️ ${escapeHTML(r.migrationWarning)} Ververs of herimporteer koershistorie voordat je analyses gebruikt.</div>` : ''}
        <button class="btn btn-ghost btn-xs" id="import-report-dismiss">Verslag verbergen</button>
      </div>
    </details>`;
  $('#import-report-dismiss').addEventListener('click', () => {
    try { sessionStorage.setItem('vermogen_import_report_dismissed_v1', fingerprint); } catch (error) { /* beste-effort */ }
    holder.innerHTML = '';
  });
}

/* ---------- import-flow ---------- */
const importPreviewModal = $('#import-preview-modal');
const importPreviewConfirm = $('#import-preview-confirm');
const importPreviewApply = $('#import-preview-apply');
let pendingImportAction = null;
let importPickerReturnFocus = null;

function importPreviewSection(title, items, warning = false) {
  const rows = (Array.isArray(items) ? items : []).filter(Boolean);
  if (!rows.length) return '';
  const visible = rows.slice(0, 12);
  const remainder = rows.length - visible.length;
  return `<section class="import-preview-section${warning ? ' warning' : ''}">
    <h3>${escapeHTML(title)}</h3>
    <ul>${visible.map(item => `<li>${escapeHTML(item)}</li>`).join('')}${remainder ? `<li>… en ${remainder} meer</li>` : ''}</ul>
  </section>`;
}

function openImportPreview(preview, onConfirm, returnFocus = document.activeElement) {
  modalReturnFocus = returnFocus;
  pendingImportAction = onConfirm;
  const mode = preview.mode === 'merge' ? 'samenvoegen' : 'volledig vervangen/herstellen';
  $('#import-preview-intro').textContent = `${preview.source || 'Importbestand'} · ${mode}. Controleer vooral afgewezen regels en aannames.`;
  const stats = [
    [preview.recognized || 0, 'herkend'],
    [preview.added ?? preview.recognized ?? 0, preview.mode === 'merge' ? 'nieuw' : 'toe te passen'],
    [preview.rejectedRows || 0, 'afgewezen'],
    [preview.ignoredRows || 0, 'genegeerd'],
    [preview.assumptionCount || 0, 'aannames'],
    [preview.duplicateRows || 0, 'duplicaten'],
  ];
  $('#import-preview-summary').innerHTML = stats.map(([value, label]) => `
    <div class="import-preview-stat"><b>${Number(value) || 0}</b><span>${escapeHTML(label)}</span></div>`).join('');
  const assets = Array.isArray(preview.assets) && preview.assets.length
    ? [`Assets: ${preview.assets.map(normalizeAssetId).filter(Boolean).join(', ')}`]
    : [];
  $('#import-preview-details').innerHTML = [
    importPreviewSection('Gevolg', preview.warnings, true),
    importPreviewSection('Afgewezen / overgeslagen', preview.rejected, true),
    importPreviewSection('Genegeerd', preview.ignored),
    importPreviewSection('Expliciete interpretaties', preview.assumptions),
    importPreviewSection('Instrumenten', assets),
  ].join('');
  importPreviewConfirm.checked = false;
  importPreviewApply.disabled = true;
  importPreviewApply.textContent = preview.mode === 'merge' ? 'Samenvoegen' : 'Vervangen en importeren';
  importPreviewModal.classList.add('open');
  importPreviewModal.setAttribute('aria-hidden', 'false');
  setTimeout(() => importPreviewConfirm.focus(), 0);
}

function closeImportPreview() {
  importPreviewModal.classList.remove('open');
  importPreviewModal.setAttribute('aria-hidden', 'true');
  pendingImportAction = null;
  modalReturnFocus?.focus?.();
}

importPreviewConfirm.addEventListener('change', () => { importPreviewApply.disabled = !importPreviewConfirm.checked; });
$('#import-preview-cancel').addEventListener('click', closeImportPreview);
importPreviewModal.addEventListener('click', event => { if (event.target === importPreviewModal) closeImportPreview(); });
importPreviewModal.addEventListener('keydown', event => {
  if (event.key === 'Escape') { event.preventDefault(); closeImportPreview(); return; }
  if (event.key !== 'Tab') return;
  const items = focusableIn(importPreviewModal);
  if (!items.length) return;
  const first = items[0], last = items[items.length - 1];
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
});
importPreviewApply.addEventListener('click', () => {
  if (!importPreviewConfirm.checked || !pendingImportAction) return;
  const apply = pendingImportAction;
  closeImportPreview();
  apply();
});

const BROKER_IMPORT_META_KEY = 'vermogen_broker_import_meta_v1';

function loadBrokerImportMeta() {
  try {
    const raw = JSON.parse(localStorage.getItem(BROKER_IMPORT_META_KEY)) || {};
    const clean = {};
    for (const broker of ['DEGIRO', 'Bitvavo']) {
      const at = Number(raw[broker]?.at);
      if (Number.isFinite(at) && at > 0) clean[broker] = { at, added: Math.max(0, Math.trunc(Number(raw[broker]?.added) || 0)) };
    }
    return clean;
  } catch (error) { return {}; }
}

function saveBrokerImportMeta(result) {
  const meta = loadBrokerImportMeta();
  meta[result.bron] = { at: Date.now(), added: Math.max(0, Number(result.added) || 0) };
  localStorage.setItem(BROKER_IMPORT_META_KEY, JSON.stringify(meta));
}

function renderBrokerImportGuidance() {
  const holder = $('#broker-import-status');
  if (!holder) return;
  const meta = loadBrokerImportMeta();
  const line = broker => meta[broker]
    ? `${broker}: ${refreshDateTime.format(new Date(meta[broker].at))} · ${meta[broker].added} nieuw`
    : `${broker}: nog niet geïmporteerd`;
  holder.innerHTML = `${escapeHTML(line('DEGIRO'))}<br>${escapeHTML(line('Bitvavo'))}`;
}

function finishCSVImport(result) {
  if (!result.ok) { toast('⚠️ ' + result.error); return; }
  saveBrokerImportMeta(result);
  renderBrokerImportGuidance();
  const skipped = result.skippedAssets.length
    ? ` · ${result.skippedAssets.length} onbekende assets bewust overgeslagen (${result.skippedAssets.slice(0, 5).join(', ')}${result.skippedAssets.length > 5 ? '…' : ''})`
    : '';
  const transfers = result.transfers ? ` · ${result.transfers} nieuwe cash- of assettransfer${result.transfers === 1 ? '' : 's'}${result.estimatedTransfers ? ` (${result.estimatedTransfers} op een waargenomen bronkoers gewaardeerd)` : ''}` : '';
  const reclassified = result.reclassifiedTrades ? ` · ${result.reclassifiedTrades} eerdere Bitvavo-trade(s) intern geclassificeerd` : '';
  toast(`📥 ${result.bron}: ${result.added} nieuwe transacties, ${result.dedupe} al bekend${skipped}${transfers}${reclassified}`);
  if (result.added || result.reclassifiedTrades) setTimeout(async () => {
    await flushAutomaticBackup();
    location.reload();
  }, 1800);
}

function finishJSONImport(result) {
  if (!result.ok) { toast('⚠️ ' + result.error); return; }
  toast(`📥 ${result.report.txCount} transacties geïmporteerd — app herstart…`);
  setTimeout(async () => {
    await flushAutomaticBackup();
    location.reload();
  }, 900);
}

function handleImportFile(file, returnFocus = document.activeElement, expectedBroker = '') {
  if (!file) return;
  if (file.size > MAX_IMPORT_BYTES) { toast('⚠️ Bestand is groter dan de veilige limiet van 8 MB'); return; }
  const reader = new FileReader();
  reader.onload = () => {
    if (/\.csv$/i.test(file.name)) {
      // CSV = aanvullen (merge); JSON = volledige (her)import
      if (!state.txs.length) { toast('⚠️ CSV-import vult bestaande data aan — importeer eerst je portfolio-JSON'); return; }
      const result = importTransactionCSV(reader.result, state.txs);
      if (expectedBroker && result.needsConfirmation && !String(result.preview?.source || '').startsWith(expectedBroker)) {
        toast(`⚠️ Dit lijkt geen ${expectedBroker}-CSV. Kies het juiste brokerbestand.`);
        return;
      }
      if (result.needsConfirmation) {
        openImportPreview(result.preview, () => finishCSVImport(importTransactionCSV(reader.result, state.txs, { confirmed: true })), returnFocus);
        return;
      }
      finishCSVImport(result);
      return;
    }
    const result = importPortfolioJSON(reader.result);
    if (result.needsConfirmation) {
      openImportPreview(result.preview, () => finishJSONImport(importPortfolioJSON(reader.result, { confirmed: true })), returnFocus);
      return;
    }
    finishJSONImport(result);
  };
  reader.onerror = () => toast('⚠️ Kon het bestand niet lezen');
  reader.readAsText(file);
}

let expectedImportBroker = '';
function openImportPicker(trigger, broker = '') {
  importPickerReturnFocus = trigger;
  expectedImportBroker = broker;
  $('#import-file').click();
}

$('#btn-import').addEventListener('click', event => openImportPicker(event.currentTarget));
$('#import-file').addEventListener('change', event => {
  const returnFocus = importPickerReturnFocus || document.activeElement;
  const broker = expectedImportBroker;
  importPickerReturnFocus = null;
  expectedImportBroker = '';
  handleImportFile(event.target.files[0], returnFocus, broker);
  event.target.value = '';
});
$$('[data-broker-import]').forEach(button => {
  button.addEventListener('click', event => openImportPicker(event.currentTarget, event.currentTarget.dataset.brokerImport));
});
const dropCard = $('#tx-card');
['dragenter', 'dragover'].forEach(ev => dropCard.addEventListener(ev, e => {
  e.preventDefault(); dropCard.classList.add('dragover');
}));
['dragleave', 'drop'].forEach(ev => dropCard.addEventListener(ev, e => {
  e.preventDefault(); dropCard.classList.remove('dragover');
}));
dropCard.addEventListener('drop', e => {
  const file = e.dataTransfer.files?.[0];
  if (file) handleImportFile(file);
});

/* ---------- modal ---------- */
const txModal = $('#tx-modal');
const txTypeSelect = $('#tx-type-select');
const txAssetSelect = $('#tx-asset');
let modalReturnFocus = null;
const TX_FORM_FIELDS = Object.freeze({
  buy: ['asset', 'qty', 'price', 'fee', 'tax', 'fx', 'external'],
  sell: ['asset', 'qty', 'price', 'fee', 'tax', 'fx', 'external'],
  deposit: ['amount', 'fx'],
  withdrawal: ['amount', 'fx'],
  dividend: ['asset', 'amount', 'fx'],
  interest: ['asset', 'amount', 'fx'],
  fee: ['asset', 'amount', 'fx'],
  tax: ['asset', 'amount', 'fx'],
  split: ['asset', 'ratio'],
  transfer_in: ['asset', 'qty', 'price', 'costBasis', 'externalValue', 'fx'],
  transfer_out: ['asset', 'qty', 'price', 'externalValue', 'fx'],
});

function focusableIn(root) {
  return [...root.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])')]
    .filter(element => element.offsetParent !== null);
}

function closeTxModal() {
  txModal.classList.remove('open');
  txModal.setAttribute('aria-hidden', 'true');
  modalReturnFocus?.focus?.();
}

function localDateInputValue(date = new Date()) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

function resetTxForm() {
  txTypeSelect.value = 'buy';
  const today = localDateInputValue();
  $('#tx-date').max = today;
  $('#tx-date').value = today;
  $('#tx-currency').value = 'EUR';
  $('#tx-fx').value = '1';
  $('#tx-qty').value = '1';
  $('#tx-amount').value = '';
  $('#tx-ratio').value = '2';
  $('#tx-fee').value = '0';
  $('#tx-tax').value = '0';
  $('#tx-cost-basis').value = '';
  $('#tx-external-value').value = '';
  $('#tx-external').checked = true;
  $('#tx-note').value = '';
  if (!txAssetSelect.value && ASSETS.length) txAssetSelect.value = ASSETS[0].id;
  $('#tx-price').value = txAssetSelect.value && MARKET.prices[txAssetSelect.value]
    ? round2(lastPrice(txAssetSelect.value)) : '';
  updateTxFormVisibility();
}

function openTxModal(returnFocus = document.activeElement) {
  modalReturnFocus = returnFocus;
  resetTxForm();
  txModal.classList.add('open');
  txModal.setAttribute('aria-hidden', 'false');
  setTimeout(() => txTypeSelect.focus(), 0);
}
$('#btn-new-tx').addEventListener('click', event => openTxModal(event.currentTarget));
$('#btn-new-tx2').addEventListener('click', event => openTxModal(event.currentTarget));
$('#tx-cancel').addEventListener('click', closeTxModal);
txModal.addEventListener('click', e => { if (e.target === txModal) closeTxModal(); });
txModal.addEventListener('keydown', e => {
  if (e.key === 'Escape') { e.preventDefault(); closeTxModal(); return; }
  if (e.key !== 'Tab') return;
  const items = focusableIn(txModal);
  if (!items.length) return;
  const first = items[0], last = items[items.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});

function updateTxFormVisibility() {
  const type = txTypeSelect.value;
  const visible = new Set(TX_FORM_FIELDS[type] || []);
  $$('[data-tx-field]').forEach(row => row.classList.toggle('hidden', !visible.has(row.dataset.txField)));
  $$('.tx-money-field').forEach(row => row.classList.toggle('hidden', type === 'split'));
  if (ASSET_REQUIRED_TYPES.has(type) && !txAssetSelect.value && ASSETS.length) txAssetSelect.value = ASSETS[0].id;
  const currency = normalizeCurrency($('#tx-currency').value) || 'EUR';
  $('label[for="tx-price"]').textContent = `Koers per stuk (${currency})`;
  $('label[for="tx-amount"]').textContent = `Bedrag (${currency})`;
  updateTxTotal();
}

txTypeSelect.addEventListener('change', updateTxFormVisibility);
txAssetSelect.addEventListener('change', () => {
  if (txAssetSelect.value && MARKET.prices[txAssetSelect.value]) $('#tx-price').value = round2(lastPrice(txAssetSelect.value));
  updateTxTotal();
});
['tx-qty', 'tx-price', 'tx-amount', 'tx-ratio', 'tx-fee', 'tx-tax', 'tx-external-value', 'tx-fx']
  .forEach(id => $(`#${id}`).addEventListener('input', updateTxTotal));
$('#tx-currency').addEventListener('input', updateTxFormVisibility);

function updateTxTotal() {
  const type = txTypeSelect.value;
  const qty = parseFloat($('#tx-qty').value) || 0;
  const price = parseFloat($('#tx-price').value) || 0;
  const fx = parseFloat($('#tx-fx').value) || 0;
  const fee = parseFloat($('#tx-fee').value) || 0;
  const tax = parseFloat($('#tx-tax').value) || 0;
  const amount = parseFloat($('#tx-amount').value) || 0;
  const externalValue = parseFloat($('#tx-external-value').value);
  if (type === 'split') {
    $('#tx-total').textContent = `Nieuwe aantallen = oude aantallen × ${fmtNum.format(parseFloat($('#tx-ratio').value) || 0)}`;
    return;
  }
  let nativeTotal = amount;
  if (TRADE_TYPES.has(type)) nativeTotal = qty * price + (type === 'buy' ? fee + tax : -fee - tax);
  else if (TRANSFER_TYPES.has(type)) nativeTotal = Number.isFinite(externalValue) ? externalValue : qty * price;
  $('#tx-total').textContent = 'Waarde in EUR: ' + fmtEUR2.format(nativeTotal * fx);
}

$('#tx-save').addEventListener('click', () => {
  try {
    const type = txTypeSelect.value;
    const date = new Date(`${$('#tx-date').value}T12:00:00`);
    const currency = normalizeCurrency($('#tx-currency').value);
    const fxRate = Number($('#tx-fx').value);
    if (!Number.isFinite(date.getTime())) throw new Error('Kies een geldige boekingsdatum.');
    if (isFutureCalendarDate(date)) throw new Error('Een boekingsdatum in de toekomst is niet toegestaan.');
    if (!currency) throw new Error('Gebruik een geldige drieletterige valutacode, bijvoorbeeld EUR of USD.');
    if (type !== 'split' && (!Number.isFinite(fxRate) || fxRate <= 0)) throw new Error('Vul een geldige wisselkoers naar EUR in.');

    const tx = {
      id: `tx-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      date: date.toISOString(), type, currency, fxRate: type === 'split' ? 1 : fxRate,
      note: $('#tx-note').value,
    };
    const asset = txAssetSelect.value;
    if (asset) tx.asset = asset;
    if (ASSET_REQUIRED_TYPES.has(type) && !asset) throw new Error('Kies voor dit type een asset.');

    if (TRADE_TYPES.has(type)) {
      const qty = Number($('#tx-qty').value), price = Number($('#tx-price').value);
      const fee = Number($('#tx-fee').value || 0), tax = Number($('#tx-tax').value || 0);
      if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(price) || price < 0) throw new Error('Vul een geldig aantal en een niet-negatieve koers in.');
      if (!Number.isFinite(fee) || fee < 0 || !Number.isFinite(tax) || tax < 0) throw new Error('Kosten en belasting mogen niet negatief zijn.');
      Object.assign(tx, { qty, price, fee, tax, external: $('#tx-external').checked });
    } else if (CASH_EVENT_TYPES.has(type)) {
      const amount = Number($('#tx-amount').value);
      if (!Number.isFinite(amount) || amount <= 0) throw new Error('Vul een positief bedrag in.');
      tx.amount = amount;
    } else if (type === 'split') {
      const ratio = Number($('#tx-ratio').value);
      if (!Number.isFinite(ratio) || ratio <= 0) throw new Error('Vul een positieve splitfactor in, bijvoorbeeld 2 voor een 2-op-1-split.');
      tx.ratio = ratio;
    } else if (TRANSFER_TYPES.has(type)) {
      const qty = Number($('#tx-qty').value), price = Number($('#tx-price').value || 0);
      if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(price) || price < 0) throw new Error('Vul een geldig aantal en een niet-negatieve koers in.');
      Object.assign(tx, { qty, price });
      for (const [field, selector] of [['costBasis', '#tx-cost-basis'], ['externalValue', '#tx-external-value']]) {
        if ($(selector).value === '') continue;
        const value = Number($(selector).value);
        if (!Number.isFinite(value) || value < 0) throw new Error('Kostbasis en transferwaarde mogen niet negatief zijn.');
        tx[field] = value;
      }
    }

    const normalized = normalizeStoredTransaction(tx);
    if (!normalized) throw new Error('De boeking bevat een ongeldige combinatie van velden.');
    const before = buildPortfolioLedger(state.txs);
    const candidate = buildPortfolioLedger([...state.txs, normalized]);
    const directIssue = candidate.issues.find(issue => issue.txId === normalized.id);
    if (directIssue) throw new Error(directIssue.message);
    if (candidate.minCash < Math.min(-0.005, before.minCash - 0.005)) {
      throw new Error('Deze boeking maakt het cashsaldo historisch negatief. Boek eerst een storting of kies directe externe afrekening.');
    }

    state.txs.push(normalized);
    saveTransactions(state.txs);
    invalidateDerived();
    closeTxModal();
    toast(`✅ ${TX_TYPE_UI[type]?.label || 'Boeking'} opgeslagen`);
    renderDashboard(true);
    const activeView = document.querySelector('.view.active').id;
    if (activeView === 'view-transactions') renderTransactions();
    if (activeView === 'view-insights') renderInsights();
  } catch (error) {
    toast('⚠️ ' + error.message);
  }
});

/* ============================================================
   COMMAND PALETTE (⌘K)
   ============================================================ */
const palette = $('#palette');
const paletteInput = $('#palette-input');
const paletteList = $('#palette-list');
let paletteSel = 0;

function paletteCommands() {
  const cmds = [
    { icon: '▦', label: 'Ga naar Dashboard', hint: 'navigatie', run: () => gotoView('dashboard') },
    { icon: '◉', label: 'Analyse · Asset', hint: 'navigatie', run: () => gotoView('asset') },
    { icon: '▶', label: 'Analyse · Strategie', hint: 'navigatie', run: () => gotoView('backtest') },
    { icon: '◔', label: 'Analyse · Portefeuille', hint: 'navigatie', run: () => gotoView('insights') },
    { icon: '◎', label: 'Analyse · Planning', hint: 'navigatie', run: () => gotoView('planning') },
    { icon: '⇄', label: 'Ga naar Transacties', hint: 'navigatie', run: () => gotoView('transactions') },
    { icon: '＋', label: 'Nieuwe transactie', hint: 'actie', run: () => openTxModal() },
    { icon: '📥', label: 'Importeer portfolio (JSON/CSV)', hint: 'actie', run: () => { gotoView('transactions'); setTimeout(() => openImportPicker($('#btn-import')), 150); } },
    { icon: '⚖', label: 'Toggle benchmark (vs. VWRL)', hint: 'actie', run: () => { gotoView('dashboard'); setTimeout(() => $('#btn-benchmark').click(), 100); } },
  ];
  if (experimentsEnabled()) cmds.push({ icon: '⚗', label: 'Analyse · Experimenten', hint: 'optioneel', run: () => gotoView('mllab') });
  for (const a of ASSETS) {
    cmds.push({ icon: '◉', label: `Analyseer ${a.name} (${a.id})`, hint: a.type, run: () => { state.selectedAsset = a.id; gotoView('asset'); } });
    cmds.push({ icon: '▶', label: `Backtest ${a.name} (${a.id})`, hint: a.type, run: () => { state.selectedAsset = a.id; gotoView('backtest'); } });
    if (state.watchlist.has(a.id)) {
      cmds.push({ icon: '☆', label: `Stop met volgen: ${a.name} (${a.id})`, hint: 'watchlist', run: () => { state.watchlist.delete(a.id); saveWatchlist(); gotoView('dashboard'); } });
    } else {
      cmds.push({ icon: '★', label: `Volg ${a.name} (${a.id})`, hint: 'watchlist', run: () => { state.watchlist.add(a.id); saveWatchlist(); gotoView('dashboard'); } });
    }
  }
  for (const sc of STRESS_SCENARIOS) {
    cmds.push({ icon: sc.icon, label: `Stress-test: ${sc.name}`, hint: 'scenario', run: () => {
      gotoView('insights');
      setTimeout(() => {
        const btns = [...$$('.stress-btn')];
        const idx = STRESS_SCENARIOS.indexOf(sc);
        if (btns[idx]) btns[idx].click();
        btns[idx]?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }, 200);
    }});
  }
  cmds.push({ icon: '⟳', label: 'Ga naar DCA-plannen', hint: 'navigatie', run: () => gotoView('dca') });
  cmds.push({ icon: '⚙', label: 'Ga naar Instellingen', hint: 'navigatie', run: () => gotoView('settings') });
  cmds.push({ icon: '◐', label: 'Wissel licht/donker', hint: 'weergave', run: () => setThemePreference(getResolvedTheme() === 'dark' ? 'light' : 'dark') });
  cmds.push({ icon: '📡', label: 'Haal echte crypto-koershistorie op', hint: 'actie', run: () => { gotoView('settings'); setTimeout(() => $('#set-fetch-hist').click(), 200); } });
  cmds.push({ icon: '⬇', label: 'Exporteer backup', hint: 'actie', run: () => exportBackup(state.txs) });
  return cmds;
}

function fuzzyScore(query, label) {
  const q = query.toLowerCase(), l = label.toLowerCase();
  if (!q) return 1;
  if (l.includes(q)) return 100 - l.indexOf(q);
  let qi = 0;
  for (const ch of l) if (ch === q[qi]) qi++;
  return qi === q.length ? 10 : 0;
}

function openPalette(returnFocus = document.activeElement) {
  modalReturnFocus = returnFocus;
  palette.classList.add('open');
  palette.setAttribute('aria-hidden', 'false');
  paletteInput.value = '';
  paletteSel = 0;
  renderPaletteList('');
  setTimeout(() => paletteInput.focus(), 30);
}
function closePalette() {
  palette.classList.remove('open');
  palette.setAttribute('aria-hidden', 'true');
  modalReturnFocus?.focus?.();
}

function renderPaletteList(query) {
  const matches = paletteCommands()
    .map(c => ({ ...c, score: fuzzyScore(query, c.label) }))
    .filter(c => c.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 12);
  paletteSel = Math.min(paletteSel, Math.max(0, matches.length - 1));
  paletteList.innerHTML = matches.length
    ? matches.map((c, i) => `
      <div class="palette-item ${i === paletteSel ? 'sel' : ''}" data-i="${i}">
        <span class="p-icon">${escapeHTML(c.icon)}</span>${escapeHTML(c.label)}<span class="p-hint">${escapeHTML(c.hint)}</span>
      </div>`).join('')
    : '<div class="palette-empty">Geen resultaten</div>';
  paletteList._matches = matches;
  paletteList.querySelectorAll('.palette-item').forEach(el => {
    el.addEventListener('click', () => { closePalette(); matches[+el.dataset.i].run(); });
    el.addEventListener('mousemove', () => {
      paletteSel = +el.dataset.i;
      paletteList.querySelectorAll('.palette-item').forEach(x => x.classList.toggle('sel', x === el));
    });
  });
}

paletteInput.addEventListener('input', () => { paletteSel = 0; renderPaletteList(paletteInput.value); });
paletteInput.addEventListener('keydown', e => {
  const matches = paletteList._matches || [];
  if (e.key === 'ArrowDown') { e.preventDefault(); paletteSel = Math.min(paletteSel + 1, matches.length - 1); renderPaletteList(paletteInput.value); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); paletteSel = Math.max(paletteSel - 1, 0); renderPaletteList(paletteInput.value); }
  else if (e.key === 'Enter' && matches[paletteSel]) { closePalette(); matches[paletteSel].run(); }
  else if (e.key === 'Escape') closePalette();
});
palette.addEventListener('click', e => { if (e.target === palette) closePalette(); });
palette.addEventListener('keydown', e => {
  if (e.key !== 'Tab') return;
  const items = focusableIn(palette);
  if (!items.length) return;
  const first = items[0], last = items[items.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
});
$('#palette-open').addEventListener('click', event => openPalette(event.currentTarget));
window.addEventListener('keydown', e => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    palette.classList.contains('open') ? closePalette() : openPalette();
  }
});

/* ============================================================
   LIVE KOERSEN + PWA + INIT
   ============================================================ */
const AUTO_REFRESH_POLL_MS = 60 * 1000;
const refreshDateTime = new Intl.DateTimeFormat('nl-NL', {
  day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
});
let autoRefreshTimer = null;
let priceRefreshBusy = false;

function formatRefreshMoment(value) {
  const timestamp = validRefreshTimestamp(value);
  if (!timestamp) return 'nog niet';
  const age = Math.max(0, Date.now() - timestamp);
  if (age < 60 * 1000) return 'zojuist';
  if (age < 60 * 60 * 1000) return `${Math.floor(age / 60000)} min geleden`;
  if (age < 24 * 60 * 60 * 1000) return `${Math.floor(age / 3600000)} uur geleden`;
  return refreshDateTime.format(new Date(timestamp));
}

function latestStoredPriceAt() {
  return Math.max(0, ...Object.values(loadLiveHistory()).map(entry => validRefreshTimestamp(entry?.at)));
}

/** Handmatige verversing probeert posities en watchlist vóór historische assets. */
function prioritizedStockRefreshIds() {
  const priority = new Set([
    ...currentPositions().map(position => position.asset.id),
    ...Array.from(state.watchlist || []),
  ]);
  const liveHistory = loadLiveHistory();
  return ASSETS
    .filter(asset => asset.type !== 'Crypto' && MARKET.prices[asset.id])
    .map(asset => ({ id: asset.id, priority: priority.has(asset.id), at: validRefreshTimestamp(liveHistory[asset.id]?.at) }))
    .sort((a, b) => Number(b.priority) - Number(a.priority) || a.at - b.at || a.id.localeCompare(b.id))
    .map(item => item.id);
}

function stockRefreshFailureMessage(result) {
  const failed = Array.isArray(result?.failed) ? result.failed : [];
  if (!failed.length) return '';
  if (result?.rateLimited) {
    return `Alpha Vantage-daglimiet bereikt; automatische herpoging binnen zes uur. Nog niet beschikbaar: ${failed.join(', ')}.`;
  }
  const remedy = localPriceBridgeEnabled()
    ? ' Controleer of de lokale koersbrug actief is.'
    : hostedAlphaVantageProxyEnabled()
      ? ' Controleer de ticker en beurskoppeling of probeer later opnieuw.'
      : ' Gebruik lokaal de koersbrug voor volledige historie of stel een persoonlijke Alpha Vantage-sleutel in.';
  return `Dagkoers niet beschikbaar voor ${failed.join(', ')}.${remedy}`;
}

let bridgeProbeSequence = 0;
async function renderLocalBridgeStatus() {
  const holder = $('#set-bridge-status');
  if (!holder) return;
  if (!localPriceBridgeEnabled()) {
    holder.textContent = hostedAlphaVantageProxyEnabled()
      ? '✅ Automatische online koersroute actief · Yahoo/Nasdaq met afgeschermde Alpha Vantage-fallback.'
      : 'Lokale koersbrug niet actief; voeg eventueel een persoonlijke Alpha Vantage-sleutel toe.';
    return;
  }
  const sequence = ++bridgeProbeSequence;
  holder.textContent = 'Lokale koersbrug controleren…';
  const status = await probeLocalPriceBridge();
  if (sequence !== bridgeProbeSequence || !$('#set-bridge-status')) return;
  holder.textContent = status.available
    ? '✅ Lokale koersbrug actief · Yahoo/Nasdaq-historie beschikbaar.'
    : '⚠️ Lokale koersbrug niet bereikbaar. Start “npm run prices:local” in de projectmap.';
}

function renderPriceRefreshStatus() {
  const consent = networkConsentEnabled();
  const automatic = autoRefreshEnabled();
  const meta = loadPriceRefreshMeta();
  const lastSuccess = Math.max(meta.cryptoSuccessAt, meta.stockSuccessAt, latestStoredPriceAt());
  const status = $('#set-refresh-status');
  if (status) {
    let text;
    if (!consent) text = 'Uit: externe koersdata is niet toegestaan.';
    else if (priceRefreshBusy) text = 'Bezig met gecontroleerd verversen…';
    else if (!automatic) text = `Handmatig/start-up · laatste opslag ${formatRefreshMoment(lastSuccess)}.`;
    else text = `Actief · crypto maximaal elk uur, aandelen/ETF’s maximaal dagelijks · laatste succes ${formatRefreshMoment(lastSuccess)}.`;
    if (meta.lastError && consent) text += ` Laatste melding: ${meta.lastError}`;
    status.textContent = text;
    status.classList.toggle('is-live', consent && automatic && !meta.lastError);
    status.classList.toggle('has-warning', Boolean(meta.lastError));
  }
  const badge = $('#live-badge');
  if (lastSuccess) {
    badge.style.display = '';
    badge.textContent = '● koersdata';
    badge.title = `Laatste opgeslagen koersupdate: ${refreshDateTime.format(new Date(lastSuccess))}`;
  } else if (!priceRefreshBusy) {
    badge.style.display = 'none';
  }
}

function renderAfterPriceRefresh(updated) {
  if (!updated.length) return;
  invalidateDerived();
  state.twr = null;
  const active = document.querySelector('.view.active')?.id;
  if (active === 'view-dashboard') renderDashboard(false);
  else if (active === 'view-asset') renderAssetView();
  else if (active === 'view-backtest') renderBacktestView();
  else if (active === 'view-insights') renderInsights();
  else if (active === 'view-planning') runMonteCarlo();
  else if (active === 'view-settings') renderSettings();
  runAlertCheck(true);
}

async function runAutomaticPriceRefresh({ reason = 'timer', startup = false } = {}) {
  if (priceRefreshBusy || !networkConsentEnabled()) {
    renderPriceRefreshStatus();
    return { ok: false, updated: [], skipped: priceRefreshBusy ? 'busy' : 'disabled' };
  }
  const automatic = autoRefreshEnabled();
  const now = Date.now();
  const meta = loadPriceRefreshMeta();
  const cryptoTargets = cryptoPriceTargets();
  const cryptoDue = cryptoTargets.length > 0
    && ((startup && !automatic) || (automatic && isPriceRefreshDue(meta.cryptoAttemptAt, CRYPTO_AUTO_REFRESH_MS, now)));
  const hasStockTargets = ASSETS.some(asset => asset.type !== 'Crypto' && MARKET.prices[asset.id]);
  const stockRateLimited = meta.stockRetryAfter > now;
  const stockWindowDue = hasStockTargets
    && !stockRateLimited
    && ((startup && !automatic) || (automatic && isPriceRefreshDue(meta.stockAttemptAt, STOCK_AUTO_REFRESH_MS, now)));
  const stockCandidates = hasStockTargets && (automatic || startup) ? autoStockRefreshIds(now) : [];
  const liveHistory = loadLiveHistory();
  const missingStockIds = stockCandidates.filter(id => {
    const entry = liveHistory[id];
    return !entry || entry.verified === false || !validRefreshTimestamp(entry.quoteAt);
  });
  const missingRetryDue = missingStockIds.length > 0
    && !stockRateLimited
    && isPriceRefreshDue(meta.stockAttemptAt, MISSING_STOCK_RETRY_MS, now);
  const stockIds = stockWindowDue ? stockCandidates : missingRetryDue ? missingStockIds : [];

  if (!cryptoDue && !stockIds.length) {
    if (stockWindowDue) savePriceRefreshMeta({ stockAttemptAt: now, completedAt: now });
    renderPriceRefreshStatus();
    return { ok: true, updated: [], skipped: 'fresh' };
  }

  priceRefreshBusy = true;
  savePriceRefreshMeta({
    ...(cryptoDue ? { cryptoAttemptAt: now } : {}),
    ...(stockIds.length ? { stockAttemptAt: now } : {}),
    lastError: '',
  });
  renderPriceRefreshStatus();

  const updated = [];
  const errors = [];
  let cryptoSuccessAt = meta.cryptoSuccessAt;
  let stockSuccessAt = meta.stockSuccessAt;
  let stockRetryAfter = meta.stockRetryAfter;
  try {
    if (cryptoDue) {
      const cryptoUpdated = await fetchLivePrices();
      if (Array.isArray(cryptoUpdated) && cryptoUpdated.length) {
        updated.push(...cryptoUpdated);
        cryptoSuccessAt = Date.now();
      } else {
        errors.push('CoinGecko-update niet beschikbaar; nieuwe poging volgt pas na het uurvenster.');
      }
    }
    if (stockIds.length) {
      const stockResult = await fetchStockHistory(null, stockIds);
      if (stockResult.updated?.length) {
        updated.push(...stockResult.updated);
        stockSuccessAt = Date.now();
      }
      const stockError = stockRefreshFailureMessage(stockResult);
      if (stockError) errors.push(stockError);
      if (stockResult.rateLimited && stockResult.failed?.length) {
        stockRetryAfter = stockRateLimitRetryAfter();
      } else stockRetryAfter = 0;
    }
    savePriceRefreshMeta({
      cryptoSuccessAt,
      stockSuccessAt,
      stockRetryAfter,
      completedAt: Date.now(),
      lastError: errors.join(' '),
    });
    const uniqueUpdated = [...new Set(updated)];
    renderAfterPriceRefresh(uniqueUpdated);
    if (reason === 'startup' && uniqueUpdated.length) toast(`📡 Koersen geladen: ${uniqueUpdated.join(', ')}`);
    if (reason === 'enabled') toast(uniqueUpdated.length ? `⏱ Automatisch verversen actief · ${uniqueUpdated.length} bijgewerkt` : '⏱ Automatisch verversen actief');
    return { ok: errors.length === 0, updated: uniqueUpdated, errors };
  } catch (error) {
    const message = cleanDisplayText(error?.message || 'Onverwachte fout tijdens automatisch verversen.', 160);
    try { savePriceRefreshMeta({ completedAt: Date.now(), lastError: message }); } catch (storageError) { /* status blijft beste-effort */ }
    return { ok: false, updated: [], errors: [message] };
  } finally {
    priceRefreshBusy = false;
    renderPriceRefreshStatus();
  }
}

function syncAutoRefreshTimer({ runNow = false } = {}) {
  if (autoRefreshTimer) clearInterval(autoRefreshTimer);
  autoRefreshTimer = null;
  if (networkConsentEnabled() && autoRefreshEnabled()) {
    autoRefreshTimer = setInterval(() => { runAutomaticPriceRefresh({ reason: 'timer' }); }, AUTO_REFRESH_POLL_MS);
    if (runNow) setTimeout(() => { runAutomaticPriceRefresh({ reason: 'enabled' }); }, 0);
  }
  renderPriceRefreshStatus();
}

async function initLivePrices() {
  return runAutomaticPriceRefresh({ reason: 'startup', startup: true });
}

let marketDayTimer = null;
function refreshMarketDayBoundary() {
  if (!ensureCurrentMarketGrid()) return false;
  applyLiveHistory();
  invalidateDerived();
  state.twr = null;
  const active = document.querySelector('.view.active')?.id;
  if (active === 'view-dashboard') renderDashboard(false);
  else if (active === 'view-asset') renderAssetView();
  else if (active === 'view-backtest') renderBacktestView();
  else if (active === 'view-insights') renderInsights();
  else if (active === 'view-planning') runMonteCarlo();
  else if (active === 'view-transactions') renderTransactions();
  else if (active === 'view-dca') renderDca();
  else if (active === 'view-settings') renderSettings();
  runAlertCheck(false);
  return true;
}

function scheduleMarketDayRollover() {
  if (marketDayTimer) clearTimeout(marketDayTimer);
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 2, 0);
  marketDayTimer = setTimeout(() => {
    refreshMarketDayBoundary();
    scheduleMarketDayRollover();
  }, Math.max(1000, next.getTime() - now.getTime()));
}

document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    refreshMarketDayBoundary();
    if (autoRefreshEnabled()) runAutomaticPriceRefresh({ reason: 'focus' });
  }
});
window.addEventListener('online', () => {
  if (autoRefreshEnabled()) runAutomaticPriceRefresh({ reason: 'online' });
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
scheduleMarketDayRollover();

let resizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    const active = document.querySelector('.view.active').id;
    if (active === 'view-dashboard') renderDashboard(false);
    if (active === 'view-asset') renderAssetView();
    if (active === 'view-insights') renderInsights();
    if (active === 'view-planning') runMonteCarlo();
    if (active === 'view-backtest') runBacktest(false);
  }, 180);
});

/* init staat onderaan het bestand, ná alle event-listeners */

/* ============================================================
   INSTELLINGEN + ALERTS + LEGE STAAT (v3)
   ============================================================ */
function updateEmptyOverlay() {
  const activeView = document.querySelector('.view.active').id;
  const allowed = activeView === 'view-settings' || activeView === 'view-transactions';
  $('#empty-overlay').style.display = (!state.txs.length && !allowed) ? '' : 'none';
}

$('#empty-import').addEventListener('click', event => openImportPicker(event.currentTarget));
{
  const card = document.querySelector('.empty-card');
  ['dragenter', 'dragover'].forEach(ev => card.addEventListener(ev, e => { e.preventDefault(); card.classList.add('dragover'); }));
  ['dragleave', 'drop'].forEach(ev => card.addEventListener(ev, e => { e.preventDefault(); card.classList.remove('dragover'); }));
  card.addEventListener('drop', e => { const f = e.dataTransfer.files?.[0]; if (f) handleImportFile(f); });
}

/* ---------- instellingen ---------- */
function renderThemeControls() {
  if (typeof getThemePreference !== 'function') return;
  const preference = getThemePreference();
  const resolved = getResolvedTheme();
  $$('.theme-option').forEach(button => {
    const active = button.dataset.themeChoice === preference;
    button.classList.toggle('active', active);
    button.setAttribute('aria-checked', String(active));
  });
  const label = resolved === 'dark' ? 'Donker' : 'Licht';
  const quick = $('#theme-quick-toggle');
  if (quick) {
    $('#theme-quick-icon').textContent = resolved === 'dark' ? '☾' : '☀';
    $('#theme-quick-label').textContent = preference === 'system' ? `Systeem · ${label}` : label;
    quick.setAttribute('aria-label', `Huidig thema: ${label.toLowerCase()}. Wissel naar ${resolved === 'dark' ? 'licht' : 'donker'}.`);
  }
  const status = $('#theme-status');
  if (status) status.textContent = preference === 'system'
    ? `Systeemvoorkeur actief · momenteel ${label.toLowerCase()}.`
    : `${label} thema vast ingesteld voor deze browser.`;
}

function rerenderActiveViewForTheme() {
  const active = document.querySelector('.view.active')?.id;
  if (active === 'view-dashboard') renderDashboard(false);
  else if (active === 'view-asset') renderAssetView();
  else if (active === 'view-mllab') renderMLLab();
  else if (active === 'view-backtest') renderBacktestView();
  else if (active === 'view-insights') renderInsights();
  else if (active === 'view-planning') runMonteCarlo();
}

$('#theme-quick-toggle').addEventListener('click', () => {
  setThemePreference(getResolvedTheme() === 'dark' ? 'light' : 'dark');
});
$$('.theme-option').forEach(button => button.addEventListener('click', () => {
  setThemePreference(button.dataset.themeChoice);
}));
document.addEventListener('vermogen-theme-change', () => {
  renderThemeControls();
  rerenderActiveViewForTheme();
});

function renderSettings() {
  renderThemeControls();
  syncExperimentVisibility();
  $('#set-experiments').checked = experimentsEnabled();
  const consent = networkConsentEnabled();
  $('#set-network-consent').checked = consent;
  const autoInput = $('#set-auto-refresh');
  autoInput.checked = autoRefreshEnabled();
  autoInput.disabled = !consent;
  const alphaStatus = $('#set-alpha-status');
  if (alphaStatus) alphaStatus.innerHTML = consent
    ? (alphaVantageApiKey()
      ? '✅ CoinGecko actief · persoonlijke Alpha Vantage-sleutel opgeslagen op dit apparaat.'
      : hostedAlphaVantageProxyEnabled()
        ? '✅ CoinGecko actief · Alpha Vantage automatisch gekoppeld; sleutel niet lokaal opgeslagen.'
        : 'CoinGecko actief · geen persoonlijke Alpha Vantage-sleutel ingesteld.')
    : '⏸ Koersbronnen zijn handmatig uitgezet.';
  $('#set-alpha-key').value = '';
  $('#set-alpha-clear').disabled = !alphaVantageApiKey();
  renderLocalBridgeStatus();
  $('#set-fetch-hist').disabled = !consent;
  const storageLabel = typeof portfolioStorageSummary === 'function' ? portfolioStorageSummary() : 'Portfoliodata lokaal';
  $('#mode-note').textContent = `${storageLabel} · netwerk ${consent ? 'aan' : 'uit'}`;
  if (typeof renderPortfolioSyncStatus === 'function') renderPortfolioSyncStatus();
  renderPriceRefreshStatus();
  // databeheer-info
  const importedAt = IMPORT_REPORT?.date && Number.isFinite(new Date(IMPORT_REPORT.date).getTime())
    ? ` · geïmporteerd op ${fmtDate.format(new Date(IMPORT_REPORT.date))}` : '';
  $('#set-data-info').innerHTML = state.txs.length
    ? `<p class="explain">Huidige data: <b>${state.txs.length} transacties</b> over <b>${ASSETS.length} assets</b>${importedAt}.</p>`
    : '<p class="explain">Nog geen data geïmporteerd.</p>';
  renderAutomaticBackupStatus();

  // koershistorie-status
  const tbody = $('#hist-table tbody');
  tbody.innerHTML = '';
  const liveHistory = loadLiveHistory();
  for (const a of ASSETS) {
    const st = historyStatus(a);
    const capabilityRows = ['rsi', 'macd', 'volatility', 'strategy']
      .map(key => analysisCapability(a.id, key));
    const availableCapabilities = capabilityRows.filter(capability => capability.available).map(capability => capability.label);
    const nextCapability = capabilityRows.find(capability => !capability.available);
    const capabilityText = availableCapabilities.length
      ? availableCapabilities.join(', ') + (nextCapability ? ` · volgende: ${nextCapability.sample.count}/${nextCapability.minObservations}` : '')
      : `nog geen · RSI ${capabilityRows[0].sample.count}/${capabilityRows[0].minObservations}`;
    const entry = liveHistory[a.id];
    const quoteAt = validRefreshTimestamp(entry?.quoteAt);
    const quoteTitle = quoteAt ? `Bronkoers: ${refreshDateTime.format(new Date(quoteAt))}` : 'Bronmoment onbekend';
    const tr = document.createElement('tr');
    tr.style.cursor = 'default';
    tr.innerHTML = `
      <td><div class="asset-cell"><div class="asset-dot" style="background:${a.color};width:26px;height:26px;border-radius:8px;font-size:9px">${escapeHTML(a.id.slice(0, 3))}</div>${escapeHTML(a.name)}</div></td>
      <td>${escapeHTML(a.type)}</td>
      <td>${fmtEUR2.format(lastPrice(a.id))}</td>
      <td><span class="pct ${st.cls === 'up' ? 'up' : ''}" style="${st.cls !== 'up' ? 'color:var(--text-3)' : ''}">${st.label}</span></td>
      <td class="muted">${escapeHTML(capabilityText)}</td>
      <td class="muted" title="${quoteTitle}">${formatRefreshMoment(entry?.at)}</td>`;
    tbody.appendChild(tr);
  }

  // alert-asset select
  const sel = $('#al-asset');
  sel.innerHTML = '';
  for (const a of ASSETS) {
    const opt = document.createElement('option');
    opt.value = a.id;
    opt.textContent = `${a.name} (${a.id})`;
    sel.appendChild(opt);
  }
  renderAlertList();
}

$('#set-experiments').addEventListener('change', event => {
  localStorage.setItem(EXPERIMENTS_KEY, event.target.checked ? 'yes' : 'no');
  syncExperimentVisibility();
  updateAnalysisNavigation();
  toast(event.target.checked ? '⚗ Experimenten zichtbaar binnen Analyse' : 'Experimenten verborgen');
});

$('#set-network-consent').addEventListener('change', e => {
  setNetworkConsent(e.target.checked);
  renderSettings();
  if (e.target.checked) {
    syncAutoRefreshTimer({ runNow: autoRefreshEnabled() });
    toast(autoRefreshEnabled()
      ? '🔐 Externe koersdata toegestaan; automatische verversing wordt hervat'
      : '🔐 Externe koersdata toegestaan; ophalen volgt na een expliciete actie of nieuwe start');
  } else {
    syncAutoRefreshTimer();
    $('#live-badge').style.display = 'none';
    toast('🔒 Externe koersdata uitgezet');
  }
});

$('#set-auto-refresh').addEventListener('change', e => {
  if (!networkConsentEnabled()) {
    e.target.checked = false;
    setAutoRefreshEnabled(false);
    toast('⚠️ Sta eerst externe koersdata toe');
    return;
  }
  setAutoRefreshEnabled(e.target.checked);
  syncAutoRefreshTimer({ runNow: e.target.checked });
  renderSettings();
  if (!e.target.checked) toast('⏸ Automatisch verversen uitgezet');
});

$('#set-alpha-save').addEventListener('click', () => {
  const key = $('#set-alpha-key').value.trim();
  if (!key) { toast('⚠️ Vul eerst een persoonlijke Alpha Vantage-sleutel in'); return; }
  if (!setAlphaVantageApiKey(key)) { toast('⚠️ Ongeldige sleutel'); return; }
  $('#set-alpha-key').value = '';
  savePriceRefreshMeta({ stockAttemptAt: 0, lastError: '' });
  renderSettings();
  toast('🔑 Persoonlijke Alpha Vantage-sleutel lokaal opgeslagen');
});

$('#set-alpha-clear').addEventListener('click', () => {
  setAlphaVantageApiKey('');
  $('#set-alpha-key').value = '';
  renderSettings();
  toast('Persoonlijke Alpha Vantage-sleutel verwijderd');
});

$('#set-import').addEventListener('click', event => openImportPicker(event.currentTarget));
$('#set-export').addEventListener('click', () => {
  if (!state.txs.length) { toast('⚠️ Nog geen data om te exporteren'); return; }
  exportBackup(state.txs);
  toast('⬇ Backup gedownload');
});
$('#set-backup-connect').addEventListener('click', async () => {
  const ok = await connectAutomaticBackup();
  if (ok) toast('✅ Automatische JSON-back-up actief en bijgewerkt');
});
$('#set-backup-now').addEventListener('click', async () => {
  const ok = await writeAutomaticBackupNow();
  if (ok) toast('✅ JSON-back-up bijgewerkt');
});
$('#set-backup-download').addEventListener('click', async () => {
  const ok = await downloadAutomaticBackupSnapshot();
  if (ok) toast('⬇ JSON-herstelkopie gedownload');
});
$('#set-backup-disconnect').addEventListener('click', async () => {
  await disconnectAutomaticBackup();
  toast('JSON-back-up ontkoppeld; lokale opslag blijft actief');
});
$('#set-clear').addEventListener('click', async () => {
  if (confirm('Alle data op dit apparaat wissen (transacties, historie, watchlist, alerts)? Eerst wordt een herstelkopie gedownload. Je centrale portfolio blijft onaangeraakt en wordt bij een volgende opening weer veilig opgehaald.')) {
    if (state.txs.length || ASSETS.length) exportBackup(state.txs);
    await clearAllData();
  }
});

$('#set-fetch-hist').addEventListener('click', async () => {
  if (!networkConsentEnabled()) { toast('⚠️ Sta eerst externe koersdata toe'); return; }
  if (priceRefreshBusy) { toast('⏳ Er loopt al een koersverversing'); return; }
  const btn = $('#set-fetch-hist');
  btn.disabled = true;
  const prog = $('#hist-progress');
  priceRefreshBusy = true;
  const startedAt = Date.now();
  const stockIds = prioritizedStockRefreshIds();
  try {
    savePriceRefreshMeta({
      ...(cryptoPriceTargets().length ? { cryptoAttemptAt: startedAt } : {}),
      ...(stockIds.length ? { stockAttemptAt: startedAt } : {}),
      lastError: '',
    });
    renderPriceRefreshStatus();
    const cryptoRes = await fetchLiveHistory((done, total, id) => {
      if (id) prog.innerHTML = `<p class="explain">📡 Crypto ${done + 1}/${total}: <b>${escapeHTML(id)}</b>… (CoinGecko)</p>`;
    });
    const stockRes = await fetchStockHistory((done, total, id) => {
      if (id) prog.innerHTML = `<p class="explain">📡 Aandelen/ETF ${done + 1}/${total}: <b>${escapeHTML(id)}</b>… (Yahoo/Nasdaq / Alpha Vantage-fallback)</p>`;
    }, stockIds);
    const updated = [...new Set([...(cryptoRes.updated || []), ...(stockRes.updated || [])])];
    const failed = stockRes.failed || [];
    const stockError = stockRefreshFailureMessage(stockRes);
    const finishedAt = Date.now();
    savePriceRefreshMeta({
      ...(cryptoRes.updated?.length ? { cryptoSuccessAt: finishedAt } : {}),
      ...(stockRes.updated?.length ? { stockSuccessAt: finishedAt } : {}),
      stockRetryAfter: stockRes.rateLimited && failed.length ? stockRateLimitRetryAfter(finishedAt) : 0,
      completedAt: finishedAt,
      lastError: stockError,
    });
    if (updated.length) {
      renderAfterPriceRefresh(updated);
      toast(`📈 Echte historie geladen: ${updated.length} assets`);
      prog.innerHTML = failed.length
        ? `<p class="explain">✅ ${updated.map(escapeHTML).join(', ')} bijgewerkt. ⚠️ ${escapeHTML(stockError)} De overige reeksen blijven gereconstrueerd en zijn uitgesloten van analyse.</p>`
        : '<p class="explain">✅ Alle assets bijgewerkt.</p>';
    } else {
      const error = cryptoRes.error || stockRes.error || stockError || 'Geen geldige koersreeksen ontvangen.';
      savePriceRefreshMeta({ completedAt: finishedAt, lastError: error });
      toast('⚠️ Ophalen mislukt; controleer je verbinding of probeer later opnieuw');
      prog.innerHTML = `<p class="explain">⚠️ ${escapeHTML(error)}</p>`;
    }
  } catch (error) {
    const message = cleanDisplayText(error?.message || 'Onverwachte fout tijdens koersverversing.', 160);
    try { savePriceRefreshMeta({ completedAt: Date.now(), lastError: message }); } catch (storageError) { /* status blijft beste-effort */ }
    toast('⚠️ Koersverversing afgebroken');
    prog.innerHTML = `<p class="explain">⚠️ ${escapeHTML(message)}</p>`;
  } finally {
    priceRefreshBusy = false;
    btn.disabled = !networkConsentEnabled();
    renderPriceRefreshStatus();
  }
});

/* ---------- alerts ---------- */
function runAlertCheck(notify) {
  if (!state.txs.length) return;
  const { alerts, newlyTriggered } = checkAlerts(state.txs, state.portfolio);
  const fired = alerts.filter(a => a.triggered);
  $('#alert-dot').style.display = fired.length ? '' : 'none';
  const chip = $('#alert-chip');
  chip.style.display = fired.length ? '' : 'none';
  chip.textContent = `🔔 ${fired.length} alert${fired.length === 1 ? '' : 's'}`;
  if (notify) {
    for (const rule of newlyTriggered) {
      toast(`🔔 Alert: ${describeAlert(rule)} — nu ${ALERT_METRICS[rule.metric].fmt(rule.value)}`);
    }
  }
  if ($('#view-settings').classList.contains('active')) renderAlertList();
}

$('#alert-chip').addEventListener('click', () => gotoView('settings'));

function renderAlertList() {
  const alerts = loadAlerts();
  const holder = $('#alert-list');
  if (!alerts.length) {
    holder.innerHTML = '<div class="palette-empty">Nog geen alerts — stel er hierboven één in, bv. "BTC · RSI zakt onder 30".</div>';
    return;
  }
  holder.innerHTML = '';
  for (const rule of alerts) {
    const row = document.createElement('div');
    row.className = 'ai-insight alert-row';
    const valueTxt = rule.value !== null && rule.value !== undefined ? ALERT_METRICS[rule.metric].fmt(rule.value) : '—';
    row.innerHTML = `
      <div class="ai-icon">${rule.triggered ? '🔔' : '⏳'}</div>
      <div class="alert-desc"><b>${describeAlert(rule)}</b><br><span style="font-size:12px;color:var(--text-3)">huidige waarde: ${valueTxt}</span></div>
      <span class="alert-status ${rule.triggered ? 'fired' : 'armed'}">${rule.triggered ? 'AFGEGAAN' : 'actief'}</span>
      <button class="tx-del" title="Verwijderen">✕</button>`;
    row.querySelector('.tx-del').addEventListener('click', () => {
      saveAlerts(loadAlerts().filter(a => a.id !== rule.id));
      renderAlertList();
      runAlertCheck(false);
      toast('Alert verwijderd');
    });
    holder.appendChild(row);
  }
}

$('#al-add').addEventListener('click', () => {
  const asset = $('#al-asset').value;
  const threshold = parseFloat($('#al-value').value);
  if (!asset || !isFinite(threshold)) { toast('⚠️ Vul een waarde in'); return; }
  const alerts = loadAlerts();
  alerts.push({
    id: 'al-' + Date.now(),
    asset,
    metric: $('#al-metric').value,
    op: $('#al-op').value,
    threshold,
    triggered: false,
  });
  saveAlerts(alerts);
  $('#al-value').value = '';
  runAlertCheck(true);
  renderAlertList();
  toast('🔔 Alert ingesteld');
});


/* ============================================================
   INIT — bewust als allerlaatste, zodat een fout tijdens het
   renderen nooit de event-listeners hierboven kan blokkeren.
   ============================================================ */
try {
  renderThemeControls();
  syncExperimentVisibility();
  initializeAutomaticBackup();
  loadWatchAssets();      // watch-only assets (catalogus) registreren
  state.watchlist = loadWatchlist();
  applyLiveHistory();     // eerder opgehaalde gedateerde bronhistorie toepassen
  const dcaBooked = executeDuePlans(state.txs);
  if (dcaBooked.length) setTimeout(() => toast(`⟳ ${dcaBooked.length} DCA-termijn${dcaBooked.length > 1 ? 'en' : ''} geboekt`), 1200);
  rebuildAssetSelects();
  renderDashboard(true);
  const positions = currentPositions();
  if (positions.length) state.selectedAsset = positions[0].asset.id;
  else if (ASSETS.length) state.selectedAsset = ASSETS[0].id;
  updateEmptyOverlay();
  const storageLabel = typeof portfolioStorageSummary === 'function' ? portfolioStorageSummary() : 'Portfoliodata lokaal';
  $('#mode-note').textContent = `${storageLabel} · netwerk ${networkConsentEnabled() ? 'aan' : 'uit'}`;
  if (typeof initializePortfolioSync === 'function') {
    initializePortfolioSync().catch(error => {
      if (typeof renderPortfolioSyncStatus === 'function') renderPortfolioSyncStatus();
    });
  }
  initLivePrices()
    .catch(error => savePriceRefreshMeta({ completedAt: Date.now(), lastError: cleanDisplayText(error?.message || 'Startverversing mislukt.', 160) }))
    .finally(() => seedHostedMarketCacheFromStoredHistory().catch(() => ({ published: [], failed: [] })))
    .finally(() => syncAutoRefreshTimer());
  runAlertCheck(false);
} catch (e) {
  console.error('Init-fout:', e);
  toast('⚠️ Er ging iets mis bij het laden — de app blijft bruikbaar. (' + e.message + ')');
  updateEmptyOverlay();
}


/* ---------- auto-tune (walk-forward) ---------- */
$('#bt-tune').addEventListener('click', () => {
  if (!ASSETS.length) return;
  const assetId = $('#bt-asset').value || state.selectedAsset;
  const capability = analysisCapability(assetId, 'strategy');
  if (!capability.available) { $('#bt-tune-result').innerHTML = capabilityUnavailableHTML(capability); return; }
  const a = assetById(assetId);
  const tune = autoTuneBacktest(assetId, {
    days: Math.min(730, capability.sample.count),
    priceSeries: capability.sample.prices,
  });
  const best = [...tune.results].sort((x, y) => y.oosRet - x.oosRet)[0];

  const fmtCell = v => `<span class="pct ${v >= 0 ? 'up' : 'down'}">${fmtPct(v, 1)}</span>`;
  $('#bt-tune-result').innerHTML = `
    <div class="card">
      <div class="card-head"><h2>🎯 Auto-tune — walk-forward validatie <span class="tag">${a.name}</span></h2></div>
      <div class="table-wrap"><table class="holdings-table">
        <thead><tr><th>Strategie</th><th>Beste drempel</th><th>In-sample (${tune.isDays}d, geoptimaliseerd)</th><th>Out-of-sample (${tune.oosDays}d, eerlijk)</th><th>B&H out-of-sample</th></tr></thead>
        <tbody>${tune.results.map(r => `
          <tr style="cursor:default">
            <td><b>${r.name}</b></td>
            <td class="mono">${r.thr.toFixed(3).replace('.', ',')}</td>
            <td>${fmtCell(r.isRet)}</td>
            <td>${fmtCell(r.oosRet)}</td>
            <td>${fmtCell(tune.bhOOS)}</td>
          </tr>`).join('')}
        </tbody>
      </table></div>
      <p class="explain">De drempel is gekozen op de <b>eerste 70%</b> van de data en daarna getest op de <b>laatste 30%</b> die het algoritme nooit zag. Het verschil tussen die twee kolommen is de overfitting-belasting: in-sample cijfers zijn altijd te mooi. ${best.oosRet > tune.bhOOS ? `<b>${best.name}</b> hield ook out-of-sample stand tegen kopen-en-vasthouden — bescheiden bewijs dat het signaal iets vangt.` : `Out-of-sample won kopen-en-vasthouden alsnog — de getunede drempel generaliseerde niet. Dit is precies waarom je nooit op in-sample resultaten mag vertrouwen.`} De schuif hieronder is op de beste drempel (${best.thr.toFixed(3).replace('.', ',')}) gezet.</p>
    </div>`;

  $('#bt-threshold').value = best.thr;
  runBacktest(false);
  toast(`🎯 Auto-tune klaar — drempel ${best.thr.toFixed(3).replace('.', ',')} (${best.name})`);
});


/* ---------- sorteerbare posities ---------- */
$('#holdings-head').addEventListener('click', e => {
  const th = e.target.closest('th.sortable');
  if (!th) return;
  const key = th.dataset.sort;
  if (state.holdingsSort.key === key) state.holdingsSort.dir *= -1;
  else state.holdingsSort = { key, dir: key === 'name' ? 1 : -1 };
  renderHoldings(currentPositions());
});

$('#holdings-group-toggle').addEventListener('click', () => {
  state.holdingsGrouped = !state.holdingsGrouped;
  localStorage.setItem(HOLDINGS_GROUP_STORAGE_KEY, state.holdingsGrouped ? 'on' : 'off');
  renderHoldings(currentPositions());
});

/* ============================================================
   DCA-PLANNEN
   ============================================================ */
const dcaAssetSearch = $('#dca-asset-search');
const dcaAssetValue = $('#dca-asset');
const dcaAssetSuggestions = $('#dca-asset-suggest');
const dcaAssetStatus = $('#dca-asset-status');
let dcaSuggestionItems = [];
let dcaSuggestionTimer = null;

function setDcaAssetStatus(text, tone = '') {
  dcaAssetStatus.textContent = text;
  dcaAssetStatus.className = `picker-status muted${tone ? ` ${tone}` : ''}`;
}

function selectDcaAsset(asset) {
  if (!asset) return;
  dcaAssetValue.value = asset.id;
  dcaAssetSearch.value = `${asset.name} (${asset.id})`;
  dcaAssetSuggestions.hidden = true;
  dcaAssetSearch.setAttribute('aria-expanded', 'false');
  setDcaAssetStatus(`Geselecteerd: ${asset.name} (${asset.id}) · bronhistorie beschikbaar.`, 'is-selected');
  renderDcaPreview();
}

async function registerDcaAsset(entry) {
  dcaAssetSuggestions.hidden = true;
  dcaAssetSearch.setAttribute('aria-expanded', 'false');
  dcaAssetSearch.disabled = true;
  $('#dca-create').disabled = true;
  setDcaAssetStatus(`Koershistorie voor ${entry.name} ophalen en controleren…`, 'is-loading');
  const result = await addWatchAsset(entry);
  dcaAssetSearch.disabled = false;
  $('#dca-create').disabled = false;
  if (!result.ok) {
    setDcaAssetStatus(result.error, 'has-warning');
    toast('⚠️ ' + result.error);
    dcaAssetSearch.focus();
    return;
  }
  rebuildAssetSelects();
  const asset = assetById(entry.id);
  if (!asset) {
    setDcaAssetStatus('De asset is opgehaald, maar kon niet worden geselecteerd.', 'has-warning');
    return;
  }
  selectDcaAsset(asset);
  toast(`✓ ${asset.name} is nu beschikbaar in alle assetmenu’s`);
}

async function searchCryptoForDca(query) {
  dcaAssetSuggestions.hidden = true;
  dcaAssetSearch.setAttribute('aria-expanded', 'false');
  setDcaAssetStatus(`Crypto “${query}” zoeken…`, 'is-loading');
  const result = await findCryptoAssetEntry(query);
  if (!result.ok) {
    setDcaAssetStatus(result.error, 'has-warning');
    toast('⚠️ ' + result.error);
    return;
  }
  await registerDcaAsset(result.entry);
}

function buildDcaAssetSuggestions(query) {
  const raw = query.trim();
  const q = raw.toLowerCase();
  if (!q) return [];
  const items = [];
  const seen = new Set();
  for (const asset of ASSETS) {
    if (!asset.id.toLowerCase().includes(q) && !asset.name.toLowerCase().includes(q)) continue;
    seen.add(asset.id);
    items.push({
      icon: '◉', label: `${asset.name} (${asset.id})`, type: `${asset.type} · beschikbaar`,
      run: () => selectDcaAsset(asset),
    });
  }
  for (const entry of CATALOG) {
    if (seen.has(entry.id) || assetById(entry.id)) continue;
    if (!entry.id.toLowerCase().includes(q) && !entry.name.toLowerCase().includes(q)) continue;
    seen.add(entry.id);
    items.push({
      icon: '+', label: `${entry.name} (${entry.id})`, type: `${entry.type} · koersdata ophalen`,
      run: () => registerDcaAsset(entry),
    });
  }
  const ticker = raw.toUpperCase();
  if (/^[A-Z0-9.\-]{1,10}$/.test(ticker) && !seen.has(ticker) && !assetById(ticker)) {
    items.push({
      icon: '🔎', label: `Beursticker “${ticker}” controleren`, type: 'Yahoo Finance',
      run: () => registerDcaAsset({ id: ticker, name: ticker, type: 'Aandeel' }),
    });
  }
  if (q.length >= 3) {
    items.push({
      icon: '🔎', label: `“${raw}” als crypto zoeken`, type: 'CoinGecko',
      run: () => searchCryptoForDca(raw),
    });
  }
  return items.slice(0, 8);
}

function renderDcaAssetSuggestions() {
  if (!dcaSuggestionItems.length) {
    dcaAssetSuggestions.hidden = true;
    dcaAssetSearch.setAttribute('aria-expanded', 'false');
    return;
  }
  dcaAssetSuggestions.innerHTML = dcaSuggestionItems.map((item, index) => `
    <div class="suggest-item" data-i="${index}" role="option">
      <span>${escapeHTML(item.icon)}</span>${escapeHTML(item.label)}<span class="s-type">${escapeHTML(item.type)}</span>
    </div>`).join('');
  dcaAssetSuggestions.hidden = false;
  dcaAssetSearch.setAttribute('aria-expanded', 'true');
  dcaAssetSuggestions.querySelectorAll('.suggest-item').forEach(element => {
    element.addEventListener('mousedown', event => {
      event.preventDefault();
      const item = dcaSuggestionItems[Number(element.dataset.i)];
      item?.run();
    });
  });
}

dcaAssetSearch.addEventListener('input', () => {
  dcaAssetValue.value = '';
  dcaSuggestionItems = [];
  dcaAssetSuggestions.hidden = true;
  dcaAssetSearch.setAttribute('aria-expanded', 'false');
  renderDcaPreview();
  clearTimeout(dcaSuggestionTimer);
  const query = dcaAssetSearch.value.trim();
  setDcaAssetStatus(query
    ? 'Kies een resultaat. Bij een nieuwe asset controleert de app eerst echte koershistorie.'
    : 'Kies een bestaande asset of laat eerst gecontroleerde koershistorie ophalen. Daarna is de asset ook beschikbaar bij Analyse, Transacties en Alerts.');
  dcaSuggestionTimer = setTimeout(() => {
    dcaSuggestionItems = buildDcaAssetSuggestions(dcaAssetSearch.value);
    renderDcaAssetSuggestions();
  }, 150);
});
dcaAssetSearch.addEventListener('keydown', event => {
  if (event.key === 'Enter' && dcaSuggestionItems.length) {
    event.preventDefault();
    dcaSuggestionItems[0].run();
  } else if (event.key === 'Escape') {
    dcaAssetSuggestions.hidden = true;
    dcaAssetSearch.setAttribute('aria-expanded', 'false');
  }
});
dcaAssetSearch.addEventListener('focus', () => {
  if (dcaSuggestionItems.length && dcaAssetSearch.value.trim() && !dcaAssetValue.value) renderDcaAssetSuggestions();
});
dcaAssetSearch.addEventListener('blur', () => setTimeout(() => {
  dcaAssetSuggestions.hidden = true;
  dcaAssetSearch.setAttribute('aria-expanded', 'false');
}, 150));

function renderDca() {
  renderDcaPreview();
  renderDcaPlans();
}

function dcaFormValues() {
  return {
    name: $('#dca-name').value.trim(),
    asset: $('#dca-asset').value,
    amount: parseFloat($('#dca-amount').value) || 0,
    day: Math.min(28, Math.max(1, parseInt($('#dca-day').value, 10) || 1)),
  };
}

function renderDcaPreview() {
  const { asset, amount, day } = dcaFormValues();
  const holder = $('#dca-preview');
  if (!asset || amount <= 0) { holder.innerHTML = ''; return; }
  const sim = simulateDca(asset, amount, day, 12);
  if (!sim) {
    holder.innerHTML = '<div class="palette-empty">DCA-simulatie geblokkeerd: een recente eindkoers en waargenomen bronkoersen rond eerdere maandtermijnen zijn nodig. Laat de koersverversing afronden of haal de historie opnieuw op bij Instellingen.</div>';
    return;
  }
  const a = assetById(asset);
  const card = (title, s) => `
    <div class="dca-preview-card">
      <h4>${title}</h4>
      <div style="font-size:13px;line-height:1.8">
        Ingelegd: <b>${fmtEUR.format(s.invested)}</b> · Waarde nu: <b>${fmtEUR.format(s.value)}</b><br>
        Rendement: <b class="pct ${s.ret >= 0 ? 'up' : 'down'}">${fmtPct(s.ret, 1)}</b> · ${s.buys.length} aankopen
      </div>
    </div>`;
  holder.innerHTML = `
    <p class="explain" style="margin-bottom:0">📊 <b>Simulatie:</b> was dit plan 12 maanden geleden gestart op ${escapeHTML(a.name)}:</p>
    <div class="dca-preview-grid">${card('Vast bedrag', sim.fixed)}</div>`;
}
['dca-amount', 'dca-day'].forEach(id => $(`#${id}`).addEventListener('input', renderDcaPreview));

$('#dca-create').addEventListener('click', () => {
  const { name, asset, amount, day } = dcaFormValues();
  if (!asset || amount < 10) { toast('⚠️ Vul een asset en een bedrag (≥ €10) in'); return; }
  const plans = loadDcaPlans();
  plans.push({
    id: 'plan-' + Date.now(),
    name: cleanDisplayText(name || `${fmtEUR.format(amount)}/mnd → ${asset}`, 80),
    asset, amount, day,
    mode: 'fixed',
    active: true,
    createdAt: new Date().toISOString(),
    lastRun: null,
  });
  saveDcaPlans(plans);
  $('#dca-name').value = '';
  dcaAssetValue.value = '';
  dcaAssetSearch.value = '';
  setDcaAssetStatus('Plan opgeslagen. Zoek een asset om nog een plan te maken.');
  renderDcaPreview();
  renderDcaPlans();
  toast('⟳ DCA-plan aangemaakt — eerste inleg op de eerstvolgende plandag');
});

function renderDcaPlans() {
  const plans = loadDcaPlans();
  const holder = $('#dca-plans');
  if (!plans.length) {
    holder.innerHTML = '<div class="card"><div class="palette-empty">Nog geen plannen — maak er hierboven één aan. Termijnen worden automatisch geboekt zodra je de app opent op of na de plandag.</div></div>';
    return;
  }
  holder.innerHTML = '';
  for (const plan of plans) {
    const a = assetById(plan.asset) || { name: plan.asset, id: plan.asset, color: '#5c6580' };
    const stats = dcaPlanStats(plan, state.txs);
    const next = nextDcaDate(plan);
    const card = document.createElement('div');
    card.className = 'dca-plan-card';
    card.innerHTML = `
      <div class="asset-dot" style="background:${a.color}">${a.id.slice(0, 4)}</div>
      <div class="dca-plan-info">
        <div class="dca-plan-title">${escapeHTML(plan.name)}
          <span class="tag tag-dca">vast</span>
          ${plan.migrationRequired ? '<span class="tag tag-paused">omzetting nodig</span>' : plan.active ? '' : '<span class="tag tag-paused">gepauzeerd</span>'}
        </div>
        <div class="dca-plan-sub">${fmtEUR.format(plan.amount)}/maand → ${escapeHTML(a.name)} · dag ${plan.day}<br>
        volgende: <b>${fmtDate.format(next)}</b>${plan.migrationRequired ? '<br><span class="pct down">Legacy variabele inleg is veilig gepauzeerd; zet dit plan expliciet om naar het vaste bedrag hierboven.</span>' : ''}${plan.blockedAt ? '<br><span class="pct down">wacht op een waargenomen koers voor een openstaande termijn</span>' : ''}</div>
      </div>
      <div class="dca-stat"><div class="v">${stats.runs}</div><div class="l">termijnen</div></div>
      <div class="dca-stat"><div class="v">${fmtEUR.format(stats.invested)}</div><div class="l">ingelegd</div></div>
      <div class="dca-stat"><div class="v">${fmtEUR.format(stats.value)}</div><div class="l">waarde nu</div></div>
      <div class="dca-stat"><div class="v ${stats.ret >= 0 ? 'pct up' : 'pct down'}">${fmtPct(stats.ret, 1)}</div><div class="l">rendement</div></div>
      <div class="head-controls">
        ${plan.migrationRequired
          ? '<button class="btn btn-primary btn-xs" data-act="migrate">Omzetten naar vast bedrag</button>'
          : `<button class="btn btn-ghost btn-xs" data-act="toggle">${plan.active ? '⏸ Pauzeer' : '▶ Hervat'}</button>`}
        <button class="btn btn-ghost btn-xs btn-danger" data-act="del">✕</button>
      </div>`;
    card.querySelector('[data-act="toggle"]')?.addEventListener('click', () => {
      plan.active = !plan.active;
      saveDcaPlans(plans);
      renderDcaPlans();
    });
    card.querySelector('[data-act="migrate"]')?.addEventListener('click', () => {
      plan.migrationRequired = false;
      plan.active = plan.resumeAfterMigration !== false;
      delete plan.resumeAfterMigration;
      saveDcaPlans(plans);
      renderDcaPlans();
      toast(`✓ ${plan.name} gebruikt voortaan steeds ${fmtEUR.format(plan.amount)}`);
    });
    card.querySelector('[data-act="del"]').addEventListener('click', () => {
      if (!confirm(`Plan "${plan.name}" verwijderen? Al geboekte transacties blijven staan.`)) return;
      saveDcaPlans(plans.filter(p => p.id !== plan.id));
      renderDcaPlans();
      toast('Plan verwijderd');
    });
    holder.appendChild(card);
  }
}
