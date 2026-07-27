/* ============================================================
   backup.js — optionele gekoppelde JSON-back-up

   localStorage blijft de primaire, synchrone opslag. In browsers met de
   File System Access API kan de gebruiker daarnaast één JSON-bestand
   koppelen. Andere browsers bewaren een afzonderlijke JSON-herstelkopie in
   IndexedDB, die de gebruiker op ieder moment kan downloaden. Afgeronde
   wijzigingen worden in beide routes gebundeld en serieel geschreven.
   ============================================================ */

const AUTO_BACKUP_DB = 'vermogen_private_handles_v1';
const AUTO_BACKUP_STORE = 'file-handles';
const AUTO_BACKUP_SNAPSHOT_STORE = 'json-snapshots';
const AUTO_BACKUP_KEY = 'portfolio-json';
const AUTO_BACKUP_DB_VERSION = 2;
const AUTO_BACKUP_DELAY_MS = 600;

const autoBackupState = {
  initialized: false,
  mode: 'none',
  handle: null,
  snapshotEnabled: false,
  snapshotAvailable: false,
  status: 'disconnected',
  dirty: false,
  reason: '',
  lastWrittenAt: 0,
  error: '',
  timer: null,
  writing: Promise.resolve(),
};

function automaticFileBackupSupported() {
  return typeof window !== 'undefined'
    && typeof window.showSaveFilePicker === 'function'
    && typeof indexedDB !== 'undefined';
}

function automaticBackupSupported() {
  return typeof indexedDB !== 'undefined';
}

function automaticBackupMode() {
  if (!automaticBackupSupported()) return 'none';
  return automaticFileBackupSupported() ? 'file' : 'snapshot';
}

function automaticBackupLinked() {
  return automaticBackupMode() === 'file'
    ? Boolean(autoBackupState.handle)
    : autoBackupState.snapshotEnabled;
}

function openAutomaticBackupDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB is niet beschikbaar.')); return; }
    const request = indexedDB.open(AUTO_BACKUP_DB, AUTO_BACKUP_DB_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(AUTO_BACKUP_STORE)) {
        request.result.createObjectStore(AUTO_BACKUP_STORE);
      }
      if (!request.result.objectStoreNames.contains(AUTO_BACKUP_SNAPSHOT_STORE)) {
        request.result.createObjectStore(AUTO_BACKUP_SNAPSHOT_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Backupdatabase kon niet worden geopend.'));
    request.onblocked = () => reject(new Error('Backupdatabase wordt nog door een ander tabblad gebruikt. Sluit dat tabblad en probeer opnieuw.'));
  });
}

async function readAutomaticBackupHandle() {
  const db = await openAutomaticBackupDb();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction(AUTO_BACKUP_STORE, 'readonly').objectStore(AUTO_BACKUP_STORE).get(AUTO_BACKUP_KEY);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error || new Error('Backupkoppeling kon niet worden gelezen.'));
    });
  } finally { db.close(); }
}

async function storeAutomaticBackupHandle(handle) {
  const db = await openAutomaticBackupDb();
  try {
    await new Promise((resolve, reject) => {
      const request = db.transaction(AUTO_BACKUP_STORE, 'readwrite').objectStore(AUTO_BACKUP_STORE).put(handle, AUTO_BACKUP_KEY);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error || new Error('Backupkoppeling kon niet worden bewaard.'));
    });
  } finally { db.close(); }
}

async function deleteAutomaticBackupHandle() {
  if (typeof indexedDB === 'undefined') return;
  const db = await openAutomaticBackupDb();
  try {
    await new Promise((resolve, reject) => {
      const request = db.transaction(AUTO_BACKUP_STORE, 'readwrite').objectStore(AUTO_BACKUP_STORE).delete(AUTO_BACKUP_KEY);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error || new Error('Backupkoppeling kon niet worden verwijderd.'));
    });
  } finally { db.close(); }
}

async function readAutomaticBackupSnapshot() {
  const db = await openAutomaticBackupDb();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction(AUTO_BACKUP_SNAPSHOT_STORE, 'readonly').objectStore(AUTO_BACKUP_SNAPSHOT_STORE).get(AUTO_BACKUP_KEY);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error || new Error('JSON-herstelkopie kon niet worden gelezen.'));
    });
  } finally { db.close(); }
}

async function storeAutomaticBackupSnapshot(json, writtenAt) {
  const db = await openAutomaticBackupDb();
  try {
    await new Promise((resolve, reject) => {
      const request = db.transaction(AUTO_BACKUP_SNAPSHOT_STORE, 'readwrite')
        .objectStore(AUTO_BACKUP_SNAPSHOT_STORE)
        .put({ json, writtenAt }, AUTO_BACKUP_KEY);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error || new Error('JSON-herstelkopie kon niet worden bewaard.'));
    });
  } finally { db.close(); }
}

async function deleteAutomaticBackupSnapshot() {
  if (typeof indexedDB === 'undefined') return;
  const db = await openAutomaticBackupDb();
  try {
    await new Promise((resolve, reject) => {
      const request = db.transaction(AUTO_BACKUP_SNAPSHOT_STORE, 'readwrite').objectStore(AUTO_BACKUP_SNAPSHOT_STORE).delete(AUTO_BACKUP_KEY);
      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error || new Error('JSON-herstelkopie kon niet worden verwijderd.'));
    });
  } finally { db.close(); }
}

async function automaticBackupPermission(handle, request = false) {
  if (!handle) return 'denied';
  const options = { mode: 'readwrite' };
  try {
    if (request && typeof handle.requestPermission === 'function') return handle.requestPermission(options);
    if (typeof handle.queryPermission === 'function') return handle.queryPermission(options);
    return 'granted';
  } catch (error) { return 'denied'; }
}

function automaticBackupFileName() {
  return cleanDisplayText(autoBackupState.handle?.name || 'vermogen-automatische-backup.json', 120);
}

function automaticBackupSnapshotName() {
  const date = autoBackupState.lastWrittenAt ? new Date(autoBackupState.lastWrittenAt).toISOString().slice(0, 10) : 'JJJJ-MM-DD';
  return `vermogen-automatische-backup-${date}.json`;
}

function setAutomaticBackupIdentity({ kind, name, location, updated }) {
  const values = {
    '#set-backup-kind': kind,
    '#set-backup-name': name,
    '#set-backup-location': location,
    '#set-backup-updated': updated,
  };
  for (const [selector, value] of Object.entries(values)) {
    const element = document.querySelector(selector);
    if (element) element.textContent = value;
  }
}

function renderAutomaticBackupStatus() {
  const statusEl = document.querySelector('#set-backup-status');
  const connect = document.querySelector('#set-backup-connect');
  const writeNow = document.querySelector('#set-backup-now');
  const download = document.querySelector('#set-backup-download');
  const disconnect = document.querySelector('#set-backup-disconnect');
  if (!statusEl || !connect || !writeNow || !download || !disconnect) return;

  const mode = automaticBackupMode();
  autoBackupState.mode = mode;
  if (mode === 'none') {
    setAutomaticBackupIdentity({
      kind: 'Niet beschikbaar',
      name: 'Geen automatische kopie',
      location: 'Deze browser biedt geen afzonderlijke herstelopslag.',
      updated: 'Niet van toepassing',
    });
    statusEl.className = 'backup-status muted';
    statusEl.textContent = 'Automatische back-up is niet beschikbaar omdat deze browser geen IndexedDB-opslag aanbiedt. Handmatige JSON-export blijft actief.';
    connect.disabled = true;
    writeNow.disabled = true;
    download.hidden = true;
    disconnect.hidden = true;
    return;
  }

  const linked = automaticBackupLinked();
  const updated = autoBackupState.lastWrittenAt
    ? new Date(autoBackupState.lastWrittenAt).toLocaleString('nl-NL')
    : 'Nog niet bijgewerkt';
  connect.disabled = autoBackupState.status === 'writing';
  connect.hidden = mode === 'snapshot' && linked;
  connect.textContent = mode === 'file'
    ? (linked ? '↻ Ander bestand koppelen' : '🔗 JSON-bestand koppelen')
    : '✓ Automatische browserback-up activeren';
  writeNow.disabled = !linked || autoBackupState.status === 'writing';
  writeNow.textContent = 'Nu bijwerken';
  download.hidden = mode !== 'snapshot' || !autoBackupState.snapshotAvailable;
  disconnect.hidden = !linked;

  if (mode === 'snapshot') {
    setAutomaticBackupIdentity({
      kind: 'Browserherstelkopie',
      name: automaticBackupSnapshotName(),
      location: linked
        ? 'In de websiteopslag (IndexedDB) van deze browser; download haar voor een los bestand.'
        : 'Nog niet geactiveerd; na activatie in de websiteopslag van deze browser.',
      updated,
    });
    let text = 'Deze browser kan geen gekozen bestand rechtstreeks blijven overschrijven. Activeer een afzonderlijke automatische JSON-herstelkopie in de browser; die kun je daarna downloaden.';
    let tone = 'muted';
    if (linked && autoBackupState.status === 'writing') { text = 'De automatische JSON-herstelkopie wordt bijgewerkt…'; tone = 'is-live'; }
    else if (linked && autoBackupState.status === 'ok') {
      const at = autoBackupState.lastWrittenAt ? new Date(autoBackupState.lastWrittenAt).toLocaleString('nl-NL') : 'nog niet';
      text = `Automatische JSON-herstelkopie actief · laatst bijgewerkt ${at}. Download de kopie om haar ook buiten deze browser te bewaren.`;
      tone = 'is-live';
    } else if (autoBackupState.status === 'error') {
      text = `Herstelkopie niet bijgewerkt: ${autoBackupState.error || 'onbekende schrijffout'}. Lokale opslag is wel intact.`;
      tone = 'has-warning';
    } else if (linked) {
      text = 'Automatische JSON-herstelkopie actief · wacht op de eerstvolgende wijziging.';
    }
    statusEl.className = `backup-status ${tone}`;
    statusEl.textContent = text;
    return;
  }

  setAutomaticBackupIdentity({
    kind: linked ? 'Gekoppeld JSON-bestand' : 'Nog niet gekoppeld',
    name: automaticBackupFileName(),
    location: linked
      ? 'In de map die je zelf bij het koppelen koos. De browser deelt het volledige pad niet met de app.'
      : 'Je kiest zelf een map en bestandsnaam wanneer je de koppeling activeert.',
    updated,
  });

  let text = 'Geen bestand gekoppeld; wijzigingen staan wel veilig in lokale browseropslag.';
  let tone = 'muted';
  if (linked && autoBackupState.status === 'writing') { text = `${automaticBackupFileName()} wordt bijgewerkt…`; tone = 'is-live'; }
  else if (linked && autoBackupState.status === 'ok') {
    const at = autoBackupState.lastWrittenAt ? new Date(autoBackupState.lastWrittenAt).toLocaleString('nl-NL') : 'nog niet';
    text = `Gekoppeld: ${automaticBackupFileName()} · laatst bijgewerkt ${at}.`;
    tone = 'is-live';
  } else if (linked && autoBackupState.status === 'permission') {
    text = `Gekoppeld: ${automaticBackupFileName()} · klik “Nu bijwerken” om opnieuw schrijftoegang te geven.`;
    tone = 'has-warning';
  } else if (linked && autoBackupState.status === 'error') {
    text = `Back-up niet bijgewerkt: ${autoBackupState.error || 'onbekende schrijffout'}. Lokale opslag is wel intact.`;
    tone = 'has-warning';
  } else if (linked) {
    text = `Gekoppeld: ${automaticBackupFileName()} · wacht op de eerstvolgende wijziging.`;
  }
  statusEl.className = `backup-status ${tone}`;
  statusEl.textContent = text;
}

async function performAutomaticBackupWrite({ requestPermission = false } = {}) {
  const mode = automaticBackupMode();
  if (mode === 'snapshot') {
    if (!autoBackupState.snapshotEnabled) return false;
    autoBackupState.status = 'writing';
    autoBackupState.error = '';
    renderAutomaticBackupStatus();
    try {
      const payload = createBackupPayload(loadTransactions());
      const writtenAt = Date.now();
      await storeAutomaticBackupSnapshot(JSON.stringify(payload), writtenAt);
      autoBackupState.dirty = false;
      autoBackupState.snapshotAvailable = true;
      autoBackupState.lastWrittenAt = writtenAt;
      autoBackupState.status = 'ok';
      renderAutomaticBackupStatus();
      return true;
    } catch (error) {
      autoBackupState.status = 'error';
      autoBackupState.error = cleanDisplayText(error?.message || 'Schrijven is mislukt.', 180);
      renderAutomaticBackupStatus();
      return false;
    }
  }
  if (mode !== 'file' || !autoBackupState.handle) return false;
  const permission = await automaticBackupPermission(autoBackupState.handle, requestPermission);
  if (permission !== 'granted') {
    autoBackupState.status = 'permission';
    renderAutomaticBackupStatus();
    return false;
  }

  autoBackupState.status = 'writing';
  autoBackupState.error = '';
  renderAutomaticBackupStatus();
  let writable = null;
  try {
    const payload = createBackupPayload(loadTransactions());
    writable = await autoBackupState.handle.createWritable();
    await writable.write(JSON.stringify(payload));
    await writable.close();
    writable = null;
    autoBackupState.dirty = false;
    autoBackupState.lastWrittenAt = Date.now();
    autoBackupState.status = 'ok';
    renderAutomaticBackupStatus();
    return true;
  } catch (error) {
    try { await writable?.abort?.(); } catch (abortError) { /* beste-effort */ }
    autoBackupState.status = 'error';
    autoBackupState.error = cleanDisplayText(error?.message || 'Schrijven is mislukt.', 180);
    renderAutomaticBackupStatus();
    return false;
  }
}

function queueAutomaticBackupWrite(options = {}) {
  autoBackupState.writing = autoBackupState.writing
    .catch(() => false)
    .then(() => performAutomaticBackupWrite(options));
  return autoBackupState.writing;
}

function scheduleAutomaticBackup(reason = 'portfolio') {
  autoBackupState.dirty = true;
  autoBackupState.reason = reason;
  if (!autoBackupState.initialized || !automaticBackupLinked()) return;
  clearTimeout(autoBackupState.timer);
  autoBackupState.timer = setTimeout(() => queueAutomaticBackupWrite(), AUTO_BACKUP_DELAY_MS);
}

async function flushAutomaticBackup() {
  clearTimeout(autoBackupState.timer);
  autoBackupState.timer = null;
  if (!autoBackupState.initialized || !automaticBackupLinked() || !autoBackupState.dirty) return false;
  return queueAutomaticBackupWrite();
}

/** Bewaart de laatst bekende externe herstelkopie wanneer lokale data wordt gewist. */
function preserveAutomaticBackupOnClear() {
  clearTimeout(autoBackupState.timer);
  autoBackupState.timer = null;
  autoBackupState.dirty = false;
  autoBackupState.reason = 'clear-preserved';
}

async function connectAutomaticBackup() {
  const mode = automaticBackupMode();
  if (mode === 'none') return false;
  if (mode === 'snapshot') {
    autoBackupState.snapshotEnabled = true;
    autoBackupState.dirty = true;
    autoBackupState.status = 'connected';
    renderAutomaticBackupStatus();
    return queueAutomaticBackupWrite();
  }
  try {
    const handle = await window.showSaveFilePicker({
      suggestedName: 'vermogen-automatische-backup.json',
      types: [{ description: 'Vermogen JSON-back-up', accept: { 'application/json': ['.json'] } }],
    });
    await storeAutomaticBackupHandle(handle);
    autoBackupState.handle = handle;
    autoBackupState.dirty = true;
    autoBackupState.status = 'connected';
    renderAutomaticBackupStatus();
    return queueAutomaticBackupWrite({ requestPermission: true });
  } catch (error) {
    if (error?.name === 'AbortError') return false;
    autoBackupState.status = 'error';
    autoBackupState.error = cleanDisplayText(error?.message || 'Koppelen is mislukt.', 180);
    renderAutomaticBackupStatus();
    return false;
  }
}

async function writeAutomaticBackupNow() {
  if (!automaticBackupLinked()) return connectAutomaticBackup();
  clearTimeout(autoBackupState.timer);
  autoBackupState.timer = null;
  autoBackupState.dirty = true;
  return queueAutomaticBackupWrite({ requestPermission: automaticBackupMode() === 'file' });
}

async function downloadAutomaticBackupSnapshot() {
  if (automaticBackupMode() !== 'snapshot') return false;
  try {
    if (autoBackupState.dirty && !await flushAutomaticBackup()) return false;
    const snapshot = await readAutomaticBackupSnapshot();
    if (!snapshot?.json) return false;
    const blob = new Blob([snapshot.json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const el = document.createElement('a');
    el.href = url;
    el.download = `vermogen-automatische-backup-${new Date(snapshot.writtenAt || Date.now()).toISOString().slice(0, 10)}.json`;
    el.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return true;
  } catch (error) {
    autoBackupState.status = 'error';
    autoBackupState.error = cleanDisplayText(error?.message || 'Downloaden is mislukt.', 180);
    renderAutomaticBackupStatus();
    return false;
  }
}

async function disconnectAutomaticBackup() {
  clearTimeout(autoBackupState.timer);
  autoBackupState.timer = null;
  await autoBackupState.writing.catch(() => false);
  if (automaticBackupMode() === 'file') await deleteAutomaticBackupHandle();
  else await deleteAutomaticBackupSnapshot();
  autoBackupState.handle = null;
  autoBackupState.snapshotEnabled = false;
  autoBackupState.snapshotAvailable = false;
  autoBackupState.status = 'disconnected';
  autoBackupState.error = '';
  autoBackupState.dirty = false;
  renderAutomaticBackupStatus();
}

async function initializeAutomaticBackup() {
  autoBackupState.initialized = true;
  autoBackupState.mode = automaticBackupMode();
  if (autoBackupState.mode === 'none') { renderAutomaticBackupStatus(); return; }
  try {
    if (autoBackupState.mode === 'snapshot') {
      const snapshot = await readAutomaticBackupSnapshot();
      if (snapshot?.json) {
        autoBackupState.snapshotEnabled = true;
        autoBackupState.snapshotAvailable = true;
        autoBackupState.lastWrittenAt = Number(snapshot.writtenAt) || 0;
        autoBackupState.status = 'ok';
        if (autoBackupState.dirty) scheduleAutomaticBackup('startup');
      }
      renderAutomaticBackupStatus();
      return;
    }
    autoBackupState.handle = await readAutomaticBackupHandle();
    if (autoBackupState.handle) {
      const permission = await automaticBackupPermission(autoBackupState.handle);
      autoBackupState.status = permission === 'granted' ? 'connected' : 'permission';
      if (permission === 'granted' && autoBackupState.dirty) scheduleAutomaticBackup('startup');
    }
  } catch (error) {
    autoBackupState.status = 'error';
    autoBackupState.error = cleanDisplayText(error?.message || 'Koppeling kon niet worden geladen.', 180);
  }
  renderAutomaticBackupStatus();
}

onPersistentChange(reason => scheduleAutomaticBackup(reason));
