/* ============================================================
   cloud-sync.js — centrale, Access-beveiligde portfoliosynchronisatie

   De browser bewaart steeds een lokale werk-kopie. Op de privé HTTPS-app
   synchroniseert deze laag de bestaande volledige Bapp-backup atomair met de
   server. Daardoor blijven imports, wijzigingen en offline gebruik bruikbaar,
   zonder dat een portfolio ooit in de publieke appbundle terechtkomt.
   ============================================================ */

const CLOUD_SYNC_CANONICAL_ORIGIN = 'https://bapp.grandcappu.com';
const CLOUD_SYNC_SITES_ORIGIN = 'https://vermogen-tracker.stephan3007.chatgpt.site';
const CLOUD_SYNC_CANONICAL_APP_URL = `${CLOUD_SYNC_CANONICAL_ORIGIN}/tracker/`;

/*
 * De private Sites-versie heeft een andere browser-origin dan de canonieke
 * Cloudflare-app. Daar loopt de synchronisatie rechtstreeks naar de
 * canonieke, Access-beveiligde API. Alle andere omgevingen houden de
 * relatieve route aan.
 */
function cloudSyncUsesCanonicalGateway() {
  return typeof location !== 'undefined'
    && String(location.origin || '').replace(/\/$/, '') === CLOUD_SYNC_SITES_ORIGIN;
}

function cloudSyncEndpoint() {
  return cloudSyncUsesCanonicalGateway()
    ? `${CLOUD_SYNC_CANONICAL_ORIGIN}/api/portfolio`
    : '/api/portfolio';
}

function cloudSyncCredentials() {
  return cloudSyncUsesCanonicalGateway() ? 'include' : 'same-origin';
}

function cloudSyncWriteMethod() {
  // POST + text/plain blijft een simpele CORS-aanvraag. Cloudflare Access kan
  // OPTIONS-aanvragen immers niet met een browsercookie verifiëren.
  return cloudSyncUsesCanonicalGateway() ? 'POST' : 'PUT';
}

function cloudSyncWriteContentType() {
  return cloudSyncUsesCanonicalGateway() ? 'text/plain;charset=UTF-8' : 'application/json';
}

const CLOUD_SYNC_API = cloudSyncEndpoint();
const CLOUD_SYNC_REVISION_KEY = 'vermogen_cloud_revision_v1';
const CLOUD_SYNC_UPDATED_AT_KEY = 'vermogen_cloud_updated_at_v1';
const CLOUD_SYNC_HASH_KEY = 'vermogen_cloud_hash_v1';
const CLOUD_SYNC_DIRTY_KEY = 'vermogen_cloud_dirty_v1';
// Onder de D1-limiet van 2 MB per rij, inclusief veilige marge voor metadata.
const CLOUD_SYNC_MAX_BYTES = 1_750_000;
const CLOUD_SYNC_DELAY_MS = 900;
const CLOUD_SYNC_RETRY_MS = 30 * 1000;
const CLOUD_SYNC_POLL_MS = 60 * 1000;

const cloudSyncState = {
  started: false,
  initialized: false,
  applyingRemote: false,
  status: 'waiting',
  message: '',
  revision: 0,
  updatedAt: '',
  hash: '',
  dirty: false,
  changeGeneration: 0,
  timer: null,
  poller: null,
  syncPromise: null,
  lastCheckAt: 0,
};

function cloudSyncRevision(value) {
  const revision = Number(value);
  return Number.isInteger(revision) && revision >= 0 && revision < 2_000_000_000 ? revision : 0;
}

function cloudSyncText(value, maximum = 180) {
  return String(value || '')
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maximum);
}

function cloudSyncStorageGet(key) {
  try { return localStorage.getItem(key) || ''; }
  catch (error) { return ''; }
}

function cloudSyncStorageSet(key, value) {
  try { localStorage.setItem(key, String(value)); return true; }
  catch (error) { return false; }
}

function cloudSyncStorageRemove(key) {
  try { localStorage.removeItem(key); }
  catch (error) { /* lokale opslag blijft best-effort */ }
}

function cloudSyncSupported() {
  return typeof location !== 'undefined'
    && String(location.protocol || '').toLowerCase() === 'https:'
    && typeof fetch === 'function'
    && typeof createBackupPayload === 'function'
    && typeof importPortfolioJSON === 'function';
}

function cloudSyncLoadLocalMarker() {
  cloudSyncState.revision = cloudSyncRevision(cloudSyncStorageGet(CLOUD_SYNC_REVISION_KEY));
  cloudSyncState.updatedAt = cloudSyncText(cloudSyncStorageGet(CLOUD_SYNC_UPDATED_AT_KEY), 64);
  cloudSyncState.hash = cloudSyncText(cloudSyncStorageGet(CLOUD_SYNC_HASH_KEY), 128);
  cloudSyncState.dirty = cloudSyncStorageGet(CLOUD_SYNC_DIRTY_KEY) === 'yes';
}

function cloudSyncRememberRemote({ revision, updatedAt, hash }) {
  cloudSyncState.revision = cloudSyncRevision(revision);
  cloudSyncState.updatedAt = cloudSyncText(updatedAt, 64);
  cloudSyncState.hash = cloudSyncText(hash, 128);
  cloudSyncStorageSet(CLOUD_SYNC_REVISION_KEY, cloudSyncState.revision);
  if (cloudSyncState.updatedAt) cloudSyncStorageSet(CLOUD_SYNC_UPDATED_AT_KEY, cloudSyncState.updatedAt);
  else cloudSyncStorageRemove(CLOUD_SYNC_UPDATED_AT_KEY);
  if (cloudSyncState.hash) cloudSyncStorageSet(CLOUD_SYNC_HASH_KEY, cloudSyncState.hash);
  else cloudSyncStorageRemove(CLOUD_SYNC_HASH_KEY);
}

function cloudSyncMarkClean() {
  cloudSyncState.dirty = false;
  cloudSyncStorageRemove(CLOUD_SYNC_DIRTY_KEY);
}

function cloudSyncMarkDirty() {
  cloudSyncState.dirty = true;
  cloudSyncStorageSet(CLOUD_SYNC_DIRTY_KEY, 'yes');
}

function cloudSyncDate(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat('nl-NL', { dateStyle: 'short', timeStyle: 'short' }).format(date);
  } catch (error) {
    return date.toLocaleString('nl-NL');
  }
}

function cloudSyncPresentation() {
  const updated = cloudSyncDate(cloudSyncState.updatedAt);
  if (!cloudSyncSupported()) {
    return {
      tone: 'muted',
      text: 'Centrale synchronisatie is alleen beschikbaar via de privé HTTPS-app. Deze lokale browserkopie blijft bruikbaar.',
      central: false,
    };
  }
  if (cloudSyncState.status === 'checking') return { tone: 'muted', text: 'Centrale portfolio controleren…', central: false };
  if (cloudSyncState.status === 'pending') {
    return { tone: 'is-live', text: 'Lokale wijziging staat klaar voor centrale synchronisatie…', central: true };
  }
  if (cloudSyncState.status === 'syncing') return { tone: 'is-live', text: 'Centrale portfolio wordt veilig bijgewerkt…', central: true };
  if (cloudSyncState.status === 'ready') {
    return {
      tone: 'is-live',
      text: cloudSyncState.revision
        ? `Centrale portfolio gesynchroniseerd · versie ${cloudSyncState.revision}${updated ? ` · laatst gewijzigd ${updated}` : ''}.`
        : 'Centrale portfolio is klaar voor de eerste import of wijziging.',
      central: true,
    };
  }
  if (cloudSyncState.status === 'conflict') {
    return {
      tone: 'has-warning',
      text: 'Er is ook op een ander apparaat gewijzigd. Kies hieronder eerst welke versie je wilt behouden; niets wordt automatisch overschreven.',
      central: true,
    };
  }
  if (cloudSyncState.status === 'access') {
    return {
      tone: 'has-warning',
      text: cloudSyncUsesCanonicalGateway()
        ? 'Meld je eenmalig aan via de canonieke app bij Cloudflare Access. Daarna gebruikt deze Sites-app dezelfde centrale portfolio.'
        : 'Centrale synchronisatie wacht op een geldige Cloudflare Access-aanmelding. De lokale browserkopie blijft intact.',
      central: false,
    };
  }
  const detail = cloudSyncState.message ? ` (${cloudSyncState.message})` : '';
  return {
    tone: 'has-warning',
    text: `Centrale synchronisatie is tijdelijk niet bereikbaar${detail}. Lokale wijzigingen blijven bewaard en worden later opnieuw geprobeerd.`,
    central: false,
  };
}

/** Korte status voor de zijbalk; ook bruikbaar voordat Instellingen is geopend. */
function portfolioStorageSummary() {
  const presentation = cloudSyncPresentation();
  return presentation.central ? 'Centrale portfolio actief' : 'Portfoliodata lokaal';
}

function renderPortfolioSyncStatus() {
  if (typeof document === 'undefined') return;
  const presentation = cloudSyncPresentation();
  const status = document.querySelector('#set-sync-status');
  if (status) {
    status.className = `backup-status ${presentation.tone}`;
    status.textContent = presentation.text;
  }
  const sync = document.querySelector('#set-sync-now');
  if (sync) sync.disabled = !cloudSyncSupported()
    || cloudSyncState.status === 'checking' || cloudSyncState.status === 'syncing';
  const load = document.querySelector('#set-sync-load');
  const overwrite = document.querySelector('#set-sync-overwrite');
  if (load) load.hidden = cloudSyncState.status !== 'conflict';
  if (overwrite) overwrite.hidden = cloudSyncState.status !== 'conflict';
  const login = document.querySelector('#set-sync-login');
  if (login) login.hidden = !cloudSyncUsesCanonicalGateway() || cloudSyncState.status !== 'access';
  const modeNote = document.querySelector('#mode-note');
  if (modeNote && typeof networkConsentEnabled === 'function') {
    modeNote.textContent = `${portfolioStorageSummary()} · netwerk ${networkConsentEnabled() ? 'aan' : 'uit'}`;
  }
}

function cloudSyncSetStatus(status, message = '') {
  cloudSyncState.status = status;
  cloudSyncState.message = cloudSyncText(message);
  renderPortfolioSyncStatus();
}

function cloudSyncHasMeaningfulLocalState() {
  try {
    if (typeof loadTransactions === 'function' && loadTransactions().length) return true;
    if (Array.isArray(ASSETS) && ASSETS.length) return true;
    const dataKeys = [
      'vermogen_watchlist_v1', 'vermogen_alerts_v1', 'vermogen_dca_v1',
      'vermogen_watchassets_v1', 'vermogen_reconciliation_v1', 'vermogen_targets_v1',
    ];
    return dataKeys.some(key => {
      const value = cloudSyncStorageGet(key);
      return value && value !== '[]' && value !== '{}' && value !== 'null';
    });
  } catch (error) {
    return false;
  }
}

function cloudSyncErrorMessage(error) {
  return cloudSyncText(error?.message || error || 'onbekende netwerkfout');
}

function cloudSyncNeedsAccess(error) {
  const status = Number(error?.status);
  if (status === 401 || status === 403) return true;
  // Een browser verbergt een Access-loginredirect tijdens een cross-origin
  // fetch als CORS-fout. In de Sites-app betekent een fout zonder HTTP-status
  // daarom eerst: open de canonieke app om de Access-cookie te verkrijgen.
  return cloudSyncUsesCanonicalGateway() && !Number.isFinite(status);
}

async function cloudSyncReadResponse(response) {
  const contentType = String(response.headers?.get('content-type') || '').toLowerCase();
  if (response.ok && !contentType.includes('application/json')) {
    const accessRedirect = response.redirected || /\/cdn-cgi\/access\//.test(String(response.url || ''));
    const failure = new Error(accessRedirect
      ? 'Aanmelden via Cloudflare Access is vereist.'
      : 'Centrale opslag gaf geen JSON-reactie terug.');
    failure.status = accessRedirect ? 401 : 503;
    throw failure;
  }
  let payload = null;
  try { payload = await response.json(); }
  catch (error) { /* statuscode blijft leidend */ }
  if (!response.ok) {
    const message = cloudSyncText(payload?.error || `HTTP ${response.status}`);
    const failure = new Error(message || `HTTP ${response.status}`);
    failure.status = response.status;
    failure.payload = payload;
    throw failure;
  }
  return payload;
}

async function cloudSyncFetchRemote() {
  const response = await fetch(CLOUD_SYNC_API, {
    method: 'GET',
    credentials: cloudSyncCredentials(),
    headers: { Accept: 'application/json' },
  });
  const payload = await cloudSyncReadResponse(response);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('Ongeldige reactie van centrale opslag.');
  const revision = cloudSyncRevision(payload.revision);
  if (payload.portfolio !== null && (!payload.portfolio || typeof payload.portfolio !== 'object' || Array.isArray(payload.portfolio))) {
    throw new Error('Centrale portfolio heeft een ongeldig formaat.');
  }
  return {
    portfolio: payload.portfolio,
    revision,
    updatedAt: cloudSyncText(payload.updatedAt, 64),
    hash: cloudSyncText(payload.hash, 128),
  };
}

function cloudSyncApplyRemote(remote) {
  if (!remote?.portfolio) return false;
  cloudSyncState.applyingRemote = true;
  let result;
  try {
    result = importPortfolioJSON(JSON.stringify(remote.portfolio), { confirmed: true });
  } catch (error) {
    cloudSyncState.applyingRemote = false;
    cloudSyncSetStatus('error', cloudSyncErrorMessage(error));
    return false;
  }
  cloudSyncState.applyingRemote = false;
  if (!result?.ok) {
    cloudSyncSetStatus('error', cloudSyncText(result?.error || 'Centrale portfolio kon niet veilig worden ingelezen.'));
    return false;
  }
  cloudSyncRememberRemote(remote);
  cloudSyncMarkClean();
  cloudSyncSetStatus('ready');
  if (typeof location?.reload === 'function') location.reload();
  return true;
}

function cloudSyncSchedule(delay = CLOUD_SYNC_DELAY_MS) {
  if (!cloudSyncState.started || !cloudSyncSupported() || cloudSyncState.status === 'conflict') return;
  if (cloudSyncState.timer) clearTimeout(cloudSyncState.timer);
  cloudSyncState.timer = setTimeout(() => {
    cloudSyncState.timer = null;
    syncPortfolioNow().catch(() => false);
  }, Math.max(0, Number(delay) || 0));
}

async function syncPortfolioNow({ force = false } = {}) {
  if (!cloudSyncSupported()) {
    cloudSyncSetStatus('unsupported');
    return false;
  }
  if (cloudSyncState.status === 'conflict' && !force) return false;
  if (cloudSyncState.syncPromise) return cloudSyncState.syncPromise;
  // Een geplande timer kan afgaan nadat een handmatige synchronisatie al
  // gelukt is. Zonder deze bewaking zou dezelfde inhoud onnodig een nieuwe
  // centrale revisie krijgen en een ander apparaat als conflict zien.
  if (!force && !cloudSyncState.dirty && cloudSyncState.revision > 0) return true;

  const generation = cloudSyncState.changeGeneration;
  let requestBody;
  try {
    requestBody = JSON.stringify({
      baseRevision: cloudSyncState.revision,
      portfolio: createBackupPayload(loadTransactions()),
      force: force === true,
    });
    if (new TextEncoder().encode(requestBody).byteLength > CLOUD_SYNC_MAX_BYTES) {
      throw new Error('Deze volledige backup is te groot voor centrale opslag (maximaal 1,75 MB). Je lokale kopie en JSON-export blijven intact.');
    }
  } catch (error) {
    cloudSyncSetStatus('error', cloudSyncErrorMessage(error));
    return false;
  }

  cloudSyncSetStatus('syncing');
  cloudSyncState.syncPromise = (async () => {
    try {
      const response = await fetch(CLOUD_SYNC_API, {
        method: cloudSyncWriteMethod(),
        credentials: cloudSyncCredentials(),
        headers: { Accept: 'application/json', 'Content-Type': cloudSyncWriteContentType() },
        body: requestBody,
      });
      const payload = await cloudSyncReadResponse(response);
      cloudSyncRememberRemote({
        revision: payload?.revision,
        updatedAt: payload?.updatedAt,
        hash: payload?.hash,
      });
      if (cloudSyncState.changeGeneration === generation) cloudSyncMarkClean();
      else cloudSyncMarkDirty();
      cloudSyncSetStatus('ready');
      if (cloudSyncState.dirty) cloudSyncSchedule();
      else if (cloudSyncState.timer) {
        clearTimeout(cloudSyncState.timer);
        cloudSyncState.timer = null;
      }
      return true;
    } catch (error) {
      if (Number(error?.status) === 409) {
        cloudSyncSetStatus('conflict');
        return false;
      }
      if (cloudSyncNeedsAccess(error)) cloudSyncSetStatus('access');
      else cloudSyncSetStatus('error', cloudSyncErrorMessage(error));
      if (cloudSyncState.dirty) cloudSyncSchedule(CLOUD_SYNC_RETRY_MS);
      return false;
    } finally {
      cloudSyncState.syncPromise = null;
    }
  })();
  return cloudSyncState.syncPromise;
}

async function cloudSyncCheckRemote({ startup = false } = {}) {
  if (!cloudSyncSupported() || cloudSyncState.syncPromise || cloudSyncState.status === 'conflict') return false;
  cloudSyncState.lastCheckAt = Date.now();
  try {
    const remote = await cloudSyncFetchRemote();
    if (!remote.portfolio) {
      cloudSyncRememberRemote(remote);
      if (cloudSyncHasMeaningfulLocalState()) return syncPortfolioNow();
      cloudSyncMarkClean();
      cloudSyncSetStatus('ready');
      return true;
    }

    const localHasData = cloudSyncHasMeaningfulLocalState();
    if (!cloudSyncState.revision && localHasData) {
      // Twee onafhankelijke bestaande kopieën mogen nooit stilzwijgend over
      // elkaar heen worden gezet. De gebruiker kiest één keer bewust.
      cloudSyncSetStatus('conflict');
      return false;
    }
    // Een lege portfolio is een geldige centrale toestand. Zodra die revisie
    // al op dit apparaat bekend is, mag hij niet opnieuw worden geïmporteerd:
    // importPortfolioJSON herlaadt de app en zou anders een reloadlus maken.
    if (!localHasData && !cloudSyncState.dirty && remote.revision === cloudSyncState.revision) {
      cloudSyncRememberRemote(remote);
      cloudSyncMarkClean();
      cloudSyncSetStatus('ready');
      return true;
    }
    if (!localHasData || (!cloudSyncState.dirty && remote.revision !== cloudSyncState.revision)) {
      return cloudSyncApplyRemote(remote);
    }
    if (cloudSyncState.dirty) return syncPortfolioNow();
    cloudSyncRememberRemote(remote);
    cloudSyncSetStatus('ready');
    return true;
  } catch (error) {
    if (cloudSyncNeedsAccess(error)) cloudSyncSetStatus('access');
    else cloudSyncSetStatus('error', cloudSyncErrorMessage(error));
    if (!startup && cloudSyncState.dirty) cloudSyncSchedule(CLOUD_SYNC_RETRY_MS);
    return false;
  }
}

async function loadCentralPortfolio() {
  if (!cloudSyncSupported()) return false;
  if (cloudSyncHasMeaningfulLocalState() && typeof confirm === 'function'
    && !confirm('De centrale versie vervangt de lokale kopie op dit apparaat. Doorgaan?')) return false;
  cloudSyncSetStatus('checking');
  try {
    const remote = await cloudSyncFetchRemote();
    if (!remote.portfolio) {
      cloudSyncRememberRemote(remote);
      cloudSyncMarkClean();
      cloudSyncSetStatus('ready');
      return true;
    }
    return cloudSyncApplyRemote(remote);
  } catch (error) {
    if (cloudSyncNeedsAccess(error)) cloudSyncSetStatus('access');
    else cloudSyncSetStatus('error', cloudSyncErrorMessage(error));
    return false;
  }
}

async function overwriteCentralPortfolio() {
  if (typeof confirm === 'function'
    && !confirm('Je lokale versie vervangt de centrale versie voor al je apparaten. Doorgaan?')) return false;
  return syncPortfolioNow({ force: true });
}

function startCloudSyncPolling() {
  if (cloudSyncState.poller || typeof setInterval !== 'function') return;
  cloudSyncState.poller = setInterval(() => {
    if (typeof document !== 'undefined' && document.hidden) return;
    cloudSyncCheckRemote().catch(() => false);
  }, CLOUD_SYNC_POLL_MS);
}

function registerCloudSyncListeners() {
  if (cloudSyncState.initialized || typeof onPersistentChange !== 'function') return;
  cloudSyncState.initialized = true;
  onPersistentChange(() => {
    if (cloudSyncState.applyingRemote) return;
    cloudSyncState.changeGeneration++;
    cloudSyncMarkDirty();
    if (cloudSyncState.status !== 'conflict') {
      cloudSyncSetStatus('pending');
      cloudSyncSchedule();
    }
  });
  if (typeof window !== 'undefined') {
    window.addEventListener('online', () => cloudSyncCheckRemote().catch(() => false));
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && Date.now() - cloudSyncState.lastCheckAt > 5000) cloudSyncCheckRemote().catch(() => false);
    });
  }
  startCloudSyncPolling();
}

/** Start één veilige synchronisatie bij iedere geopende privé-app. */
async function initializePortfolioSync() {
  if (cloudSyncState.started) return cloudSyncState.syncPromise || true;
  cloudSyncState.started = true;
  cloudSyncLoadLocalMarker();
  if (!cloudSyncSupported()) {
    cloudSyncSetStatus('unsupported');
    return false;
  }
  // Registreer vóór de eerste netwerkronde. Een aankoop of import tijdens een
  // trage startcontrole krijgt zo altijd een dirty-markering en kan nooit
  // stilzwijgend door een binnenkomende centrale versie worden overschreven.
  registerCloudSyncListeners();
  cloudSyncSetStatus('checking');
  const result = await cloudSyncCheckRemote({ startup: true });
  return result;
}

function bindPortfolioSyncControls() {
  if (typeof document === 'undefined') return;
  document.querySelector('#set-sync-now')?.addEventListener('click', async () => {
    const ok = await syncPortfolioNow();
    if (ok && typeof toast === 'function') toast('☁ Centrale portfolio bijgewerkt');
  });
  document.querySelector('#set-sync-load')?.addEventListener('click', () => { loadCentralPortfolio().catch(() => false); });
  document.querySelector('#set-sync-overwrite')?.addEventListener('click', async () => {
    const ok = await overwriteCentralPortfolio();
    if (ok && typeof toast === 'function') toast('☁ Lokale versie centraal opgeslagen');
  });
  document.querySelector('#set-sync-login')?.addEventListener('click', () => {
    if (typeof window !== 'undefined' && typeof window.open === 'function') {
      window.open(CLOUD_SYNC_CANONICAL_APP_URL, '_blank', 'noopener,noreferrer');
    }
  });
}

bindPortfolioSyncControls();
