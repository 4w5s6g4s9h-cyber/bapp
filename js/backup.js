/* ============================================================
   backup.js — optionele gekoppelde JSON-back-up

   localStorage blijft de primaire, synchrone opslag. In browsers met de
   File System Access API kan de gebruiker daarnaast één JSON-bestand
   koppelen. Afgeronde wijzigingen worden gebundeld en serieel geschreven.
   ============================================================ */

const AUTO_BACKUP_DB = 'vermogen_private_handles_v1';
const AUTO_BACKUP_STORE = 'file-handles';
const AUTO_BACKUP_KEY = 'portfolio-json';
const AUTO_BACKUP_DELAY_MS = 600;

const autoBackupState = {
  initialized: false,
  handle: null,
  status: 'disconnected',
  dirty: false,
  reason: '',
  lastWrittenAt: 0,
  error: '',
  timer: null,
  writing: Promise.resolve(),
};

function automaticBackupSupported() {
  return typeof window !== 'undefined'
    && typeof window.showSaveFilePicker === 'function'
    && typeof indexedDB !== 'undefined';
}

function openAutomaticBackupDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB is niet beschikbaar.')); return; }
    const request = indexedDB.open(AUTO_BACKUP_DB, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(AUTO_BACKUP_STORE)) {
        request.result.createObjectStore(AUTO_BACKUP_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Backupdatabase kon niet worden geopend.'));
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

function renderAutomaticBackupStatus() {
  const statusEl = document.querySelector('#set-backup-status');
  const connect = document.querySelector('#set-backup-connect');
  const writeNow = document.querySelector('#set-backup-now');
  const disconnect = document.querySelector('#set-backup-disconnect');
  if (!statusEl || !connect || !writeNow || !disconnect) return;

  if (!automaticBackupSupported()) {
    statusEl.className = 'backup-status muted';
    statusEl.textContent = 'Niet ondersteund in deze browser. Lokale opslag en handmatige JSON-export blijven actief.';
    connect.disabled = true;
    writeNow.disabled = true;
    disconnect.hidden = true;
    return;
  }

  const linked = Boolean(autoBackupState.handle);
  connect.disabled = autoBackupState.status === 'writing';
  connect.textContent = linked ? '↻ Ander bestand koppelen' : '🔗 JSON-back-up koppelen';
  writeNow.disabled = !linked || autoBackupState.status === 'writing';
  disconnect.hidden = !linked;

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
  if (!autoBackupState.handle) return false;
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
  if (!autoBackupState.initialized || !autoBackupState.handle) return;
  clearTimeout(autoBackupState.timer);
  autoBackupState.timer = setTimeout(() => queueAutomaticBackupWrite(), AUTO_BACKUP_DELAY_MS);
}

async function flushAutomaticBackup() {
  clearTimeout(autoBackupState.timer);
  autoBackupState.timer = null;
  if (!autoBackupState.initialized || !autoBackupState.handle || !autoBackupState.dirty) return false;
  return queueAutomaticBackupWrite();
}

async function connectAutomaticBackup() {
  if (!automaticBackupSupported()) return false;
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
  if (!autoBackupState.handle) return connectAutomaticBackup();
  autoBackupState.dirty = true;
  return queueAutomaticBackupWrite({ requestPermission: true });
}

async function disconnectAutomaticBackup() {
  clearTimeout(autoBackupState.timer);
  await deleteAutomaticBackupHandle();
  autoBackupState.handle = null;
  autoBackupState.status = 'disconnected';
  autoBackupState.error = '';
  autoBackupState.dirty = false;
  renderAutomaticBackupStatus();
}

async function initializeAutomaticBackup() {
  autoBackupState.initialized = true;
  if (!automaticBackupSupported()) { renderAutomaticBackupStatus(); return; }
  try {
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
