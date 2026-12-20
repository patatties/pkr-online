// PKR — OPTIONS screen: display, gameplay, audio, profile. Persisted to config/settings.json and applied live.
import { store, saveSettings, saveProfile, emit, on, getBankroll, addBankroll, DEFAULT_STATS, makeDefaultAvatar, log } from '../store.js';
import { $, $$, fmtMoney2, fmtNum, toast, confirmDialog, sfx } from './widgets.js';

export const RESOLUTIONS = [
  [1280, 720], [1600, 900], [1920, 1080], [2560, 1440], [3440, 1440], [3840, 2160],
];

let bound = false;
let noteTimer = null;

export function initOptions() {
  if (bound) return;
  bound = true;

  // resolution list
  const sel = $('#opt-resolution');
  if (sel && !sel.options.length) {
    for (const [w, h] of RESOLUTIONS) {
      const o = document.createElement('option');
      o.value = `${w}x${h}`;
      o.textContent = `${w} × ${h}${w === 3440 ? '  (21:9 ultrawide)' : (w === 3840 ? '  (4K)' : '')}`;
      sel.append(o);
    }
    sel.addEventListener('change', () => {
      const [w, h] = sel.value.split('x').map(Number);
      patch({ resolution: [w, h] }, { window: true });
    });
  }

  const mode = $('#opt-mode');
  if (mode) mode.addEventListener('click', (e) => {
    const b = e.target.closest('[data-mode]');
    if (b) patch({ windowMode: b.dataset.mode }, { window: true });
  });
  const quality = $('#opt-quality');
  if (quality) quality.addEventListener('click', (e) => {
    const b = e.target.closest('[data-q]');
    if (b) patch({ quality: b.dataset.q }, { render: true });
  });
  const speed = $('#opt-speed');
  if (speed) speed.addEventListener('click', (e) => {
    const b = e.target.closest('[data-speed]');
    if (b) patch({ tableSpeed: b.dataset.speed }, { render: true });
  });

  const toggles = [
    ['#opt-dynamic', 'dynamicCamera', { camera: true }],
    ['#opt-fourcolor', 'fourColorDeck', { render: true }],
    ['#opt-odds', 'showOdds', {}],
    ['#opt-hints', 'tutorialHints', {}],
  ];
  for (const [id, key, extra] of toggles) {
    const el = $(id);
    if (el) el.addEventListener('click', () => patch({ [key]: !store.settings[key] }, extra));
  }

  // volume sliders
  for (const key of ['master', 'sfx', 'music']) {
    const el = $('#opt-vol-' + key);
    if (!el) continue;
    el.addEventListener('input', () => {
      const v = Math.max(0, Math.min(100, Number(el.value) || 0));
      const val = $('#opt-vol-' + key + '-val'); if (val) val.textContent = v + '%';
      store.settings.volume[key] = v / 100;
      emit('apply-audio');
      scheduleSave();
    });
  }
  const test = $('#opt-test-sound');
  if (test) test.addEventListener('click', () => sfx('chips_win'));

  const reset = $('#opt-reset-profile');
  if (reset) reset.addEventListener('click', resetProfile);

  // self-update row: defer toggle, manual check, live status events from main
  const defer = $('#opt-defer');
  if (defer) defer.addEventListener('click', toggleDeferUpdates);
  const checkNow = $('#opt-check-now');
  if (checkNow) checkNow.addEventListener('click', checkUpdatesNow);
  if (window.pkrAPI && window.pkrAPI.update && window.pkrAPI.update.onStatus) {
    window.pkrAPI.update.onStatus((st) => applyUpdateStatus(st));
  }

  on('profile', () => { if (store.screen === 'options') refreshOptions(); });
  on('bankroll', () => { if (store.screen === 'options') refreshOptions(); });
}

function refreshOptionFields() { return ['windowMode', 'resolution', 'quality', 'dynamicCamera', 'fourColorDeck', 'showOdds', 'tutorialHints', 'tableSpeed', 'volume']; }

let saveTimer = null;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => { await saveSettings(); flashNote('Volume saved'); }, 220);
}

/**
 * Apply a settings patch: store → save → emit 'apply-settings' (main applies to window/world/audio).
 * reason: {window?, render?, camera?:boolean}
 */
function patch(p, reason = {}) {
  Object.assign(store.settings, p);
  const saved = saveSettings();
  emit('apply-settings', { ...reason, patch: p });
  syncControls();
  flashNote('Settings saved');
  log('settings ' + JSON.stringify(p));
  return saved;
}

function flashNote(text, ok = true) {
  const el = $('#opt-saved-note');
  if (!el) return;
  el.textContent = text + (ok ? ' ✓' : '');
  el.classList.add('show');
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => { el.classList.remove('show'); el.textContent = 'Settings are saved automatically.'; }, 1800);
}

// ── Self-update status row (calm: one short line, no popups) ─────────────────
function applyUpdateStatus(st) {
  store.updateStatus = st || null;
  const el = $('#opt-update-status');
  if (!el) return;
  const defer = !!(store.settings && store.settings.deferUpdates);
  let text = st && st.text ? st.text : 'automatic · up to date';
  if (st && st.state === 'disabled') text = 'off';
  else if (defer && !(st && ['checking', 'available', 'installing'].includes(st.state))) text = 'deferred';
  el.textContent = text;
  if (st && st.error) el.title = String(st.error); else el.removeAttribute('title');
}

async function refreshUpdateInfo() {
  try {
    if (!window.pkrAPI || !window.pkrAPI.update) return null;
    const st = await window.pkrAPI.update.status();
    if (st) applyUpdateStatus(st);
    return st;
  } catch (_) { return null; }
}

async function toggleDeferUpdates() {
  const next = !store.settings.deferUpdates;
  await patch({ deferUpdates: next }, { update: true });
  if (next) {
    applyUpdateStatus({ state: 'deferred', version: null, text: 'deferred' });
    log('updates deferred by user');
  } else {
    const st = await refreshUpdateInfo();
    if (!st || st.state === 'deferred') applyUpdateStatus({ state: 'idle', version: null, text: 'automatic · up to date' });
    else applyUpdateStatus(st);
    flashNote('Updates enabled');
    log('updates enabled by user');
  }
}

async function checkUpdatesNow() {
  const btn = $('#opt-check-now');
  if (btn) { btn.disabled = true; btn.textContent = 'Checking…'; }
  applyUpdateStatus({ state: 'checking', version: null, text: 'checking…' });
  let st = null;
  try {
    if (window.pkrAPI && window.pkrAPI.update) st = await window.pkrAPI.update.checkNow();
  } catch (e) { log('check now failed: ' + ((e && e.message) || e)); }
  if (btn) { btn.disabled = false; btn.textContent = 'Check now'; }
  if (st) applyUpdateStatus(st);
  const state = st && st.state;
  const ver = st && st.version ? ' v' + st.version : '';
  let note = 'Checked';
  let ok = true;
  if (state === 'up-to-date') note = store.settings.deferUpdates ? 'Updates deferred' : 'Up to date';
  else if (state === 'available' || state === 'installing') note = 'Update' + ver + ' found — installing…';
  else if (state === 'deferred') note = 'Update' + ver + ' available — deferred';
  else if (state === 'offline') { note = 'Offline — could not check'; ok = false; }
  else if (state === 'disabled') { note = 'Updates are off in this mode'; ok = false; }
  else if (state === 'error') { note = 'Update check failed'; ok = false; }
  flashNote(note, ok);
  log('check now → ' + (state || 'no result') + (st && st.version ? ' v' + st.version : ''));
}

function syncControls() {
  const s = store.settings;
  $$('#opt-mode .seg').forEach((b) => b.classList.toggle('on', b.dataset.mode === s.windowMode));
  $$('#opt-quality .seg').forEach((b) => b.classList.toggle('on', b.dataset.q === s.quality));
  $$('#opt-speed .seg').forEach((b) => b.classList.toggle('on', b.dataset.speed === s.tableSpeed));
  const sel = $('#opt-resolution');
  if (sel) {
    const key = `${s.resolution[0]}x${s.resolution[1]}`;
    if ([...sel.options].some((o) => o.value === key)) sel.value = key;
  }
  const setT = (id, on) => { const el = $(id); if (el) { el.classList.toggle('on', !!on); el.setAttribute('aria-checked', on ? 'true' : 'false'); } };
  setT('#opt-dynamic', s.dynamicCamera);
  setT('#opt-fourcolor', s.fourColorDeck);
  setT('#opt-odds', s.showOdds);
  setT('#opt-hints', s.tutorialHints);
  setT('#opt-defer', s.deferUpdates);
  for (const key of ['master', 'sfx', 'music']) {
    const v = Math.round((s.volume[key] || 0) * 100);
    const el = $('#opt-vol-' + key); if (el) el.value = String(v);
    const val = $('#opt-vol-' + key + '-val'); if (val) val.textContent = v + '%';
  }
}

export function refreshOptions() {
  syncControls();
  const info = store.info || {};
  const ver = $('#opt-version'); if (ver) ver.textContent = 'v' + (info.version || '1.0.0');
  const dir = $('#opt-statedir'); if (dir) dir.textContent = info.stateDir || '—';
  const pl = $('#opt-player-line');
  if (pl) pl.textContent = store.profile ? `${store.profile.name} · ${fmtMoney2(getBankroll())} · ${fmtNum(store.profile.points)} PKR Points` : '—';
  // update status: show the current IPC state right away, then refresh from main
  const infoUpd = info.update;
  if (infoUpd) applyUpdateStatus(infoUpd);
  void refreshUpdateInfo();
}

async function resetProfile() {
  if (!store.profile) return;
  const ok = await confirmDialog({
    title: 'Reset profile',
    text: 'Reset your bankroll to <b>$10,000.00</b>, clear your statistics, owned wardrobe items and avatar?<br><span class="muted">Your nickname and country stay the same. This cannot be undone.</span>',
    okLabel: 'Reset profile',
    cancelLabel: 'Cancel',
    danger: true,
  });
  if (!ok) return;
  const p = store.profile;
  p.bankroll = 10000;
  p.points = 0;
  p.stats = { ...DEFAULT_STATS };
  p.owned = [];
  p.avatar = makeDefaultAvatar();
  await saveProfile();
  emit('bankroll', p.bankroll);
  emit('profile-reset');
  toast('Profile reset — bankroll is $10,000.00 again.', 'ok');
  refreshOptions();
  log('profile reset');
}

export function showOptions() {
  refreshOptions();
}
