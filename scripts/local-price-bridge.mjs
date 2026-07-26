import http from 'node:http';

const HOST = '127.0.0.1';
const PORT = 8643;
const CACHE_MS = 6 * 60 * 60 * 1000;
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;
const cache = new Map();
const ALLOWED_ORIGINS = new Set([
  'null',
  'http://localhost:8642',
  'http://127.0.0.1:8642',
]);

function send(req, res, status, body, contentType = 'application/json; charset=utf-8') {
  const origin = String(req.headers.origin || '');
  const headers = {
    'Content-Type': contentType,
    'Access-Control-Allow-Methods': 'GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Accept',
    'Cache-Control': status === 200 ? 'private, max-age=300' : 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    Vary: 'Origin',
  };
  if (ALLOWED_ORIGINS.has(origin)) headers['Access-Control-Allow-Origin'] = origin;
  res.writeHead(status, headers);
  res.end(body);
}

async function fetchYahooChart(symbol) {
  const cached = cache.get(symbol);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.body;

  for (const host of ['query1.finance.yahoo.com', 'query2.finance.yahoo.com']) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    try {
      const url = `https://${host}/v8/finance/chart/${encodeURIComponent(symbol)}?range=3y&interval=1d`;
      const response = await fetch(url, {
        signal: controller.signal,
        redirect: 'error',
        headers: {
          Accept: 'application/json',
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/136 Safari/537.36',
        },
      });
      if (!response.ok) continue;
      const body = await response.text();
      if (!body || Buffer.byteLength(body) > MAX_RESPONSE_BYTES) continue;
      const parsed = JSON.parse(body);
      if (!parsed?.chart || !Array.isArray(parsed.chart.result)) continue;
      cache.set(symbol, { at: Date.now(), body });
      return body;
    } catch (error) {
      // De tweede officiële Yahoo-host blijft beschikbaar als fallback.
    } finally {
      clearTimeout(timeout);
    }
  }
  return null;
}

function isoDate(date) {
  return date.toISOString().slice(0, 10);
}

function nasdaqNumber(value) {
  const number = Number(String(value || '').replace(/[$,\s]/g, ''));
  return Number.isFinite(number) && number > 0 && number < 1e9 ? number : null;
}

async function fetchNasdaqChart(symbol) {
  if (symbol.includes('.')) return null;
  const today = new Date();
  const from = new Date(today);
  from.setUTCFullYear(from.getUTCFullYear() - 3);
  const url = new URL(`https://api.nasdaq.com/api/quote/${encodeURIComponent(symbol)}/historical`);
  url.searchParams.set('assetclass', 'stocks');
  url.searchParams.set('fromdate', isoDate(from));
  url.searchParams.set('todate', isoDate(today));
  url.searchParams.set('limit', '2000');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      redirect: 'error',
      headers: {
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'en-US,en;q=0.9',
        Origin: 'https://www.nasdaq.com',
        Referer: 'https://www.nasdaq.com/',
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/136 Safari/537.36',
      },
    });
    if (!response.ok) return null;
    const data = await response.json();
    if (data?.status?.rCode !== 200) return null;
    const rows = data?.data?.tradesTable?.rows;
    if (!Array.isArray(rows) || !rows.length || rows.length > 2000) return null;
    const points = rows.map(row => {
      const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(row?.date || ''));
      const close = nasdaqNumber(row?.close);
      if (!match || close === null) return null;
      const timestamp = Date.UTC(Number(match[3]), Number(match[1]) - 1, Number(match[2]), 12) / 1000;
      return Number.isFinite(timestamp) ? [timestamp, close] : null;
    }).filter(Boolean).sort((a, b) => a[0] - b[0]);
    if (!points.length) return null;
    const payload = {
      _vermogenSource: 'nasdaq',
      chart: { result: [{
        timestamp: points.map(point => point[0]),
        indicators: { quote: [{ close: points.map(point => point[1]) }] },
        meta: {
          currency: 'USD',
          symbol,
          shortName: String(data?.data?.symbol || symbol),
          regularMarketPrice: points.at(-1)[1],
          regularMarketTime: points.at(-1)[0],
        },
      }] },
    };
    return JSON.stringify(payload);
  } catch (error) {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchExternalChart(symbol) {
  // Voor Amerikaanse symbolen is Nasdaq de snelste sleutelvrije route. Yahoo
  // blijft nodig voor ETF's en beursnotaties met een suffix, en als fallback.
  const nasdaq = await fetchNasdaqChart(symbol);
  if (nasdaq) {
    cache.set(symbol, { at: Date.now(), body: nasdaq });
    return nasdaq;
  }
  const yahoo = await fetchYahooChart(symbol);
  if (yahoo) return yahoo;
  return null;
}

const server = http.createServer(async (req, res) => {
  const origin = String(req.headers.origin || '');
  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    send(req, res, 403, JSON.stringify({ error: 'Deze origin mag de lokale koersbrug niet gebruiken.' }));
    return;
  }
  if (req.method === 'OPTIONS') {
    send(req, res, 204, '');
    return;
  }
  if (req.method !== 'GET') {
    send(req, res, 405, JSON.stringify({ error: 'Alleen GET is toegestaan.' }));
    return;
  }

  const requestUrl = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  if (requestUrl.pathname === '/health') {
    send(req, res, 200, JSON.stringify({ ok: true }));
    return;
  }
  if (requestUrl.pathname !== '/api/yahoo-chart') {
    send(req, res, 404, JSON.stringify({ error: 'Onbekende route.' }));
    return;
  }

  const symbol = String(requestUrl.searchParams.get('symbol') || '').trim().toUpperCase();
  if (!/^[A-Z0-9.-]{1,32}$/.test(symbol)) {
    send(req, res, 400, JSON.stringify({ error: 'Ongeldig symbool.' }));
    return;
  }

  const body = await fetchExternalChart(symbol);
  if (!body) {
    send(req, res, 502, JSON.stringify({ error: 'Koersproviders tijdelijk niet beschikbaar.' }));
    return;
  }
  send(req, res, 200, body);
});

server.listen(PORT, HOST, () => {
  process.stdout.write(`Lokale koersbrug actief op http://${HOST}:${PORT}\n`);
});

process.on('SIGTERM', () => server.close(() => process.exit(0)));
process.on('SIGINT', () => server.close(() => process.exit(0)));
