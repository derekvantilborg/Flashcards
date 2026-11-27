// Sync progress and settings across devices through a secret GitHub Gist,
// plus Export / Import of the same data as a JSON file.
//
// Each device stores a GitHub token (gist access only) in its own localStorage;
// it never leaves the device except in requests to api.github.com.
// Syncing = download the gist, merge per card (newest answer wins), upload if
// this device had anything newer. It runs when the app opens, when it comes
// back to the foreground, ~20 s after you answer cards, and on "Sync now".

const SYNC_KEY = 'mots-sync-v1';
const GIST_FILE = 'mots-progress.json';
const API = 'https://api.github.com';
const PUSH_DELAY = 20e3;

let syncCfg = loadSyncCfg();   // { token, gistId, lastSync }
let syncBusy = false;
let syncDirty = false;
let syncTimer = null;
let syncError = '';
let applyingRemote = false;

function loadSyncCfg() {
  try { return JSON.parse(localStorage.getItem(SYNC_KEY)) || null; } catch (e) { return null; }
}

function saveSyncCfg() {
  if (syncCfg) localStorage.setItem(SYNC_KEY, JSON.stringify(syncCfg));
  else localStorage.removeItem(SYNC_KEY);
}

// ---------- data ----------

function payload() {
  return { app: 'mots', version: 1, savedAt: Date.now(), progress: state, settings };
}

// Pick the newer of two records for the same card.
function newer(a, b) {
  if (!a) return b;
  if (!b) return a;
  const ta = a.t || 0, tb = b.t || 0;
  if (ta !== tb) return ta > tb ? a : b;
  if (a.b !== b.b) return a.b > b.b ? a : b;
  return (a.d || 0) >= (b.d || 0) ? a : b;
}

const sameRecord = (a, b) => !!a && !!b && a.b === b.b && a.d === b.d && (a.t || 0) === (b.t || 0) && (a.m || 0) === (b.m || 0);

// Merge remote data into this device. Returns { localChanged, remoteBehind }.
function mergeIn(remote) {
  const rp = (remote && remote.progress) || { p: {} };
  const lp = state.p, out = {};
  let localChanged = false, remoteBehind = false;
  for (const k of new Set([...Object.keys(lp), ...Object.keys(rp.p || {})])) {
    const mine = lp[k], theirs = (rp.p || {})[k];
    const pick = newer(mine, theirs);
    out[k] = { ...pick, m: Math.max((mine && mine.m) || 0, (theirs && theirs.m) || 0, pick.b) };
    if (!sameRecord(out[k], mine)) localChanged = true;
    if (!sameRecord(out[k], theirs)) remoteBehind = true;
  }
  state.p = out;

  // "today" counter: only today's numbers count.
  const today = todayStr();
  if (rp.day === today) {
    const n = state.day === today ? Math.max(state.today, rp.today || 0) : rp.today || 0;
    if (n !== state.today || state.day !== today) localChanged = true;
    if (n !== rp.today) remoteBehind = true;
    state.day = today; state.today = n;
  } else if (state.day === today) {
    remoteBehind = true;
  }

  // Settings: the most recently changed side wins.
  const rAt = rp.settingsAt || 0, lAt = state.settingsAt || 0;
  if (remote && remote.settings && rAt > lAt) {
    settings = { ...DEFAULT_SETTINGS, ...remote.settings };
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    state.settingsAt = rAt;
    localChanged = true;
  } else if (lAt > rAt) {
    remoteBehind = true;
  }
  return { localChanged, remoteBehind };
}

function applyLocal() {
  applyingRemote = true;
  try { save(); } finally { applyingRemote = false; }
  render();
  if (typeof sheetOpen === 'function' && sheetOpen()) syncSettingsUI();
  // If the card on screen is no longer part of the chosen sets, move on.
  if (current && !enabled(current.w) && !busy) show(pick());
}

// ---------- GitHub API ----------

async function gh(path, opts = {}) {
  const res = await fetch(API + path, {
    ...opts,
    cache: 'no-store',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${syncCfg.token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
  if (res.status === 401) throw new Error('GitHub rejected the token');
  if (res.status === 404) throw new Error('Gist not found (or the token lacks gist access)');
  if (!res.ok) throw new Error(`GitHub error ${res.status}`);
  return res.json();
}

async function findOrCreateGist() {
  for (let page = 1; page <= 5; page++) {
    const list = await gh(`/gists?per_page=100&page=${page}`);
    const hit = list.find((g) => g.files && g.files[GIST_FILE]);
    if (hit) return hit.id;
    if (list.length < 100) break;
  }
  const created = await gh('/gists', {
    method: 'POST',
    body: JSON.stringify({
      description: 'Mots flashcards progress (synced by the app)',
      public: false,
      files: { [GIST_FILE]: { content: JSON.stringify(payload()) } },
    }),
  });
  return created.id;
}

async function pull() {
  const gist = await gh(`/gists/${syncCfg.gistId}`);
  const f = gist.files && gist.files[GIST_FILE];
  if (!f) return null;
  let text = f.content;
  if (f.truncated) text = await (await fetch(f.raw_url, { cache: 'no-store' })).text();
  try { return JSON.parse(text); } catch (e) { return null; }
}

async function push() {
  await gh(`/gists/${syncCfg.gistId}`, {
    method: 'PATCH',
    body: JSON.stringify({ files: { [GIST_FILE]: { content: JSON.stringify(payload()) } } }),
  });
}

// ---------- sync loop ----------

async function syncNow() {
  if (!syncCfg || !syncCfg.gistId || syncBusy) return;
  if (!navigator.onLine) { syncError = 'Offline: will sync when back online'; updateSyncUI(); return; }
  syncBusy = true;
  clearTimeout(syncTimer);
  updateSyncUI('Syncing…');
  try {
    const remote = await pull();
    const { localChanged, remoteBehind } = mergeIn(remote);
    if (localChanged) applyLocal();
    if (remoteBehind || syncDirty || !remote) await push();
    syncDirty = false;
    syncError = '';
    syncCfg.lastSync = Date.now();
    saveSyncCfg();
  } catch (e) {
    syncError = e.message || 'Sync failed';
  } finally {
    syncBusy = false;
    updateSyncUI();
    if (syncDirty) scheduleSync();
  }
}

function scheduleSync(delay = PUSH_DELAY) {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncNow, delay);
}

// Called by app.js after every local save.
function onLocalChange() {
  if (applyingRemote || !syncCfg) return;
  syncDirty = true;
  if (!syncBusy) scheduleSync();
}

function startSync() {
  updateSyncUI();
  if (syncCfg) syncNow();
}

document.addEventListener('visibilitychange', () => {
  if (!syncCfg) return;
  if (document.visibilityState === 'hidden' && syncDirty) syncNow();
  if (document.visibilityState === 'visible' && Date.now() - (syncCfg.lastSync || 0) > 15e3) syncNow();
});
window.addEventListener('online', () => { if (syncCfg) syncNow(); });

// ---------- settings UI ----------

function ago(t) {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 10) return 'just now';
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString();
}

function updateSyncUI(msg) {
  const status = document.getElementById('sync-status');
  if (!status) return;
  document.getElementById('sync-setup').hidden = !!syncCfg;
  document.getElementById('sync-connected').hidden = !syncCfg;
  status.classList.toggle('error', !!syncError && !msg);
  status.textContent = msg
    || (!syncCfg ? 'Not set up'
      : syncError || (syncCfg.lastSync ? `Synced ${ago(syncCfg.lastSync)}` : 'Connected'));
}

async function connectSync() {
  const input = document.getElementById('sync-token');
  const token = input.value.trim();
  if (!token) { input.focus(); return; }
  syncCfg = { token };
  syncError = '';
  updateSyncUI('Connecting…');
  try {
    syncCfg.gistId = await findOrCreateGist();
    saveSyncCfg();
    input.value = '';
    await syncNow();
  } catch (e) {
    syncCfg = null;
    syncError = '';
    updateSyncUI();
    document.getElementById('sync-status').textContent = e.message;
    document.getElementById('sync-status').classList.add('error');
  }
}

function disconnectSync() {
  if (!confirm('Stop syncing on this device? Your progress stays here and in the gist.')) return;
  syncCfg = null;
  syncError = '';
  saveSyncCfg();
  updateSyncUI();
}

// ---------- export / import ----------

async function exportProgress() {
  const name = `mots-progress-${new Date().toISOString().slice(0, 10)}.json`;
  const blob = new Blob([JSON.stringify(payload())], { type: 'application/json' });
  const file = new File([blob], name, { type: 'application/json' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

async function importProgress(file) {
  try {
    const data = JSON.parse(await file.text());
    if (!data || data.app !== 'mots' || !data.progress || !data.progress.p) throw new Error('not a Mots progress file');
    const before = Object.keys(state.p).length;
    mergeIn(data);
    applyLocal();
    syncDirty = true;
    if (syncCfg) syncNow();
    alert(`Imported. Cards with progress: ${before} → ${Object.keys(state.p).length}.`);
  } catch (e) {
    alert(`Could not import: ${e.message}`);
  }
}

document.getElementById('sync-connect').addEventListener('click', connectSync);
document.getElementById('sync-token').addEventListener('keydown', (e) => { if (e.key === 'Enter') connectSync(); });
document.getElementById('sync-now').addEventListener('click', syncNow);
document.getElementById('sync-disconnect').addEventListener('click', disconnectSync);
document.getElementById('export').addEventListener('click', exportProgress);
document.getElementById('import').addEventListener('change', (e) => {
  if (e.target.files[0]) importProgress(e.target.files[0]);
  e.target.value = '';
});
document.getElementById('gear').addEventListener('click', () => updateSyncUI());
