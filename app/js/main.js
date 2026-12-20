// PKR — renderer bootstrap: state, router, world/audio lifecycle, top nav, status bar, modals.
import { store, loadState, emit, on, log, getBankroll, saveProfile } from './store.js';
import {
  $, $$, paintLogos, toast, openModal, infoDialog, confirmDialog, wireButtonSounds, setSoundHook,
  fmtMoney2, fmtNum, flagBadge, esc, delay, sfx,
} from './ui/widgets.js';
import { initLobby, setLobbyTab, refreshLobby, tickLobby } from './ui/lobby.js';
import { initLobbyDataAsync, findCashTable, findSnG, findMtt, lobby as lobbyData, lobbyTotals } from './ui/lobbyData.js';
import { initWelcome, resetWelcome } from './ui/welcome.js';
import { initMyPkr, refreshMyPkr } from './ui/mypkr.js';
import {
  initAvatarEditor, openAvatarEditor, closeAvatarEditor, isAvatarDirty, saveAvatarEditor,
  discardAvatar, getWorkingAvatar,
} from './ui/avatarEditor.js';
import { initOptions, refreshOptions } from './ui/options.js';
import { startTableSession, loadEngineModules } from './tableSession.js';
import { lanBusInit, lanAvailable, lanDebugState, lanJoinFailed, lanGuestEnded, lanHostEnded } from './ui/lan.js';
import { joinLanGuest } from './lanGuest.js';

// ── app singleton (window.PKR) ───────────────────────────────────────────────
let currentScreen = 'boot';
let worldMode = 'none';
let musicOn = false;
let playersOnline = 0;     // bots seated at the practice tables (derived from the lobby data, see updateStatusBar)
let activeTables = 0;      // practice tables offered in the lobby (same count as the tab note / list)
let splashVisible = true;
let startedAt = Date.now();

const app = {
  store,
  info: null,
  navigate,
  enterTable,
  leaveTable: (reason) => (store.session ? store.session.leave(reason || 'left') : Promise.resolve()),
  dismissSplash,
  showSplash,
  applySettings,
  applyWindowSettings,
  refreshLobby,
  getState,
  askUnsavedAvatar,
  saveAvatarEditor,
  discardAvatar,
  isAvatarDirty,
  toast,
  sfx,
  whenReady: () => readyPromise,
  engineCheck: async () => {
    const e = await loadEngineModules();
    return { ok: !!(e.PokerTable && e.Bot && e.BOTS), tournament: !!(e.SitAndGo && e.Tournament), errors: e.errors.slice() };
  },
};
window.PKR = app;

let resolveReady;
const readyPromise = new Promise((r) => { resolveReady = r; });

// ── boot ─────────────────────────────────────────────────────────────────────
async function boot() {
  try {
    await loadState();
  } catch (e) {
    log('loadState failed: ' + (e && e.stack || e));
    // minimal fallback so the UI still comes up
    store.info = await window.pkrAPI.info();
    store.settings = (await import('./store.js')).normalizeSettings(null);
    store.profile = null; store.hasProfile = false;
  }
  app.info = store.info;
  const info = store.info || {};

  paintLogos(document);
  const ver = 'v' + (info.version || '1.0.0');
  const sv = $('#splash-ver'); if (sv) sv.textContent = ver;
  const stv = $('#st-version'); if (stv) stv.textContent = ver;
  document.body.classList.toggle('fourcolor', !!(store.settings && store.settings.fourColorDeck));
  document.body.dataset.screen = 'boot';

  // UI modules
  initLobby();
  initWelcome();
  initMyPkr();
  initAvatarEditor();
  initOptions();
  wireShell();
  wireEvents();
  try { lanBusInit(); } catch (e) { log('lanBusInit: ' + (e && e.message)); }

  updateStatusBar();
  startClock();
  ticker();

  // lobby data: rebuild from engine BOTS when available
  initLobbyDataAsync().then(() => { refreshLobby(); }).catch(() => {});
  // audio + world load in the background (modules are written in parallel)
  initAudioWorld();

  // non-test boot: splash → welcome / lobby
  app.booted = true;
  resolveReady(app);

  if (info.isTest) {
    try {
      const t = await import('./testharness.js');
      await t.runTest(app);
    } catch (e) {
      log('testharness failed: ' + (e && e.stack || e));
      try { await window.pkrAPI.quit(); } catch (_) { /* noop */ }
    }
    return;
  }

  await delay(1400);
  dismissSplash();
  if (store.hasProfile) navigate('lobby');
  else navigate('welcome');
}

function dismissSplash() {
  splashVisible = false;
  const s = $('#splash'); if (s) s.classList.add('gone');
}
function showSplash() {
  splashVisible = true;
  const s = $('#splash'); if (s) s.classList.remove('gone');
}

// ── audio / world ────────────────────────────────────────────────────────────
async function initAudioWorld() {
  // audio
  try {
    const m = await import('./audio/audio.js');
    if (m && m.PKRAudio) {
      store.audio = new m.PKRAudio({ muted: !!(store.info && store.info.mute) });
      store.audioAvailable = true;
      try { if (typeof store.audio.setVolumes === 'function') store.audio.setVolumes(store.settings.volume); } catch (e) { /* ignore */ }
      const unlock = () => {
        try { if (store.audio && typeof store.audio.unlock === 'function') store.audio.unlock(); } catch (e) { /* ignore */ }
        window.removeEventListener('pointerdown', unlock, true);
        window.removeEventListener('keydown', unlock, true);
      };
      window.addEventListener('pointerdown', unlock, true);
      window.addEventListener('keydown', unlock, true);
    }
  } catch (e) {
    log('audio module not available: ' + (e && e.message));
  }
  setSoundHook((name) => {
    if (store.audio && store.audioAvailable && typeof store.audio.play === 'function') {
      try { store.audio.play(name); } catch (e) { /* ignore */ }
    }
  });

  // world
  try {
    const m = await import('./world/world.js');
    if (m && m.PKRWorld) {
      const canvas = document.getElementById('gl');
      store.world = new m.PKRWorld(canvas, store.audio || null);
      store.worldAvailable = true;
      document.body.classList.add('has-world');
      try {
        if (typeof store.world.setQuality === 'function') store.world.setQuality(store.settings.quality);
        if (typeof store.world.setFourColorDeck === 'function') store.world.setFourColorDeck(!!store.settings.fourColorDeck);
        if (typeof store.world.setDynamicCamera === 'function') store.world.setDynamicCamera(!!store.settings.dynamicCamera);
        if (typeof store.world.hideAll === 'function') store.world.hideAll();
      } catch (e) { log('world init settings: ' + (e && e.message)); }
      log('world ready: ' + JSON.stringify(safeDebug(store.world)));
    }
  } catch (e) {
    store.worldAvailable = false;
    store.worldError = e && e.message;
    log('world module not available: ' + (e && e.message));
  }
  emit('world-ready', { worldAvailable: store.worldAvailable, audioAvailable: store.audioAvailable });
  if (currentScreen === 'avatar') {
    setWorldMode('wardrobe', getWorkingAvatar() || (store.profile && store.profile.avatar));
  }
}

function safeDebug(world) {
  try { return typeof world.getDebugInfo === 'function' ? world.getDebugInfo() : 'no debug'; } catch (e) { return 'err'; }
}

function startMusic() {
  if (!store.audio || !store.audioAvailable) return;
  if (musicOn) return;
  musicOn = true;
  if (typeof store.audio.startMusic === 'function') {
    try { store.audio.startMusic('lobby'); } catch (e) { /* ignore */ }
  }
}
function stopMusic() {
  if (!store.audio || !store.audioAvailable) return;
  musicOn = false;
  if (typeof store.audio.stopMusic === 'function') {
    try { store.audio.stopMusic(); } catch (e) { /* ignore */ }
  }
}

// ── world modes ──────────────────────────────────────────────────────────────
function setWorldMode(mode, arg) {
  const w = store.world;
  if (!store.worldAvailable || !w) { worldMode = mode; return; }
  try {
    if (mode === 'none') {
      if (worldMode !== 'none' && typeof w.hideAll === 'function') w.hideAll();
      worldMode = 'none';
      return;
    }
    if (mode === 'wardrobe') {
      if (typeof w.showWardrobe === 'function') {
        const p = w.showWardrobe(arg || (store.profile && store.profile.avatar));
        if (p && typeof p.then === 'function') p.catch((e) => log('showWardrobe: ' + e.message));
      }
      worldMode = 'wardrobe';
      return;
    }
  } catch (e) { log('setWorldMode(' + mode + '): ' + (e && e.message)); }
  worldMode = mode;
}

// ── shell wiring ─────────────────────────────────────────────────────────────
function wireShell() {
  // title bar window buttons
  $$('#titlebar [data-win]').forEach((b) => {
    b.addEventListener('click', () => {
      try { window.pkrAPI.win(b.dataset.win); } catch (e) { /* ignore */ }
    });
  });
  const drag = $('.tb-drag');
  if (drag) drag.addEventListener('dblclick', () => { try { window.pkrAPI.win('maximize'); } catch (e) { /* ignore */ } });

  // top nav
  $$('.ntab').forEach((b) => b.addEventListener('click', () => navigate(b.dataset.nav)));

  // help / cashier
  const help = $('#btn-help'); if (help) help.addEventListener('click', showHelp);
  const cashier = $('#btn-cashier'); if (cashier) cashier.addEventListener('click', showCashier);

  wireButtonSounds(document.body);
}

function wireEvents() {
  on('navigate', (screen, params) => navigate(screen, params));
  on('profile-created', () => { navigate('avatar', { firstRun: true }, { force: true }); });
  on('avatar-done', () => { navigate('lobby', {}, { force: true }); });
  on('avatar-saved', () => { updateStatusBar(); });
  on('profile', () => { updateStatusBar(); });
  on('bankroll', () => { updateStatusBar(); });
  on('points', () => { updateStatusBar(); });
  on('open-help', showHelp);
  on('open-cashier', showCashier);
  on('apply-settings', (ev) => applySettings(ev));
  on('apply-audio', () => {
    if (store.audio && store.audioAvailable && typeof store.audio.setVolumes === 'function') {
      try { store.audio.setVolumes(store.settings.volume); } catch (e) { /* ignore */ }
    }
  });
  on('levelup', () => sfx('levelup'));

  on('join-cash', (d) => {
    const t = findCashTable(d.tableId);
    if (t) enterTable({ kind: 'cash', table: t, buyInBB: d.buyInBB || 100 });
  });
  on('join-sng', (d) => {
    const e = findSnG(d.id);
    if (e) enterTable({ kind: 'sng', entry: e });
  });
  on('join-mtt', (d) => {
    const e = findMtt(d.id);
    if (e) enterTable({ kind: 'mtt', entry: e });
  });
  on('join-single', (d) => {
    if (!d || !d.table) return;
    enterTable({ kind: 'cash', table: d.table, buyInBB: 100, skill: d.skill || 'standard', single: true });
  });
  on('lan-start-game', (d) => startLanHostGame(d));
  on('lan-join', (d) => joinLan(d));
  on('lan-guest-left', () => {
    store.session = null;
    worldMode = 'none';
    try { if (store.worldAvailable && store.world && typeof store.world.hideAll === 'function') store.world.hideAll(); } catch (e) { /* ignore */ }
    musicOn = false;
    if (currentScreen !== 'lobby') navigate('lobby', { tab: 'lan' }, { force: true });
    else { refreshLobby(); setLobbyTab('lan'); }
    lanGuestEnded();
    updateStatusBar();
  });
  on('table-left', (d) => {
    store.session = null;
    worldMode = 'none';
    try { if (store.worldAvailable && store.world && typeof store.world.hideAll === 'function') store.world.hideAll(); } catch (e) { /* ignore */ }
    musicOn = false;
    if (d && d.kind === 'lan') lanHostEnded();
    const tab = d && (d.kind === 'sng' || d.kind === 'mtt') ? d.kind : (d && d.kind === 'lan' ? 'lan' : 'cash');
    navigate('lobby', { tab }, { force: true });
  });
}

// ── LAN: host start + guest join ─────────────────────────────────────────────
async function startLanHostGame(d) {
  if (!d || !d.table) return false;
  const lanApi = window.pkrAPI && window.pkrAPI.lan;
  if (!lanApi) { toast('LAN transport unavailable in this build.', 'err', 3600); return false; }
  const lanHost = {
    clients: (d.clients || []).slice(),
    fillBots: !!d.fillBots,
    send: (clientId, obj) => { try { lanApi.hostSend(clientId, obj); } catch (e) { log('hostSend: ' + (e && e.message)); } },
    broadcast: (obj) => { try { lanApi.hostBroadcast(obj); } catch (e) { log('hostBroadcast: ' + (e && e.message)); } },
    stop: () => { try { lanApi.hostStop(); } catch (e) { log('hostStop: ' + (e && e.message)); } },
  };
  const ok = await enterTable({ kind: 'lan', table: d.table, lanHost });
  if (!ok) { lanHostEnded(); }
  return ok;
}

async function joinLan(d) {
  if (!d) return false;
  if (!lanAvailable()) {
    toast('LAN transport unavailable in this build.', 'err', 3600);
    lanJoinFailed('LAN transport unavailable in this build.');
    return false;
  }
  if (currentScreen === 'avatar' && isAvatarDirty()) {
    const choice = await askUnsavedAvatar();
    if (choice === 'cancel') return false;
    if (choice === 'save') await saveAvatarEditor();
    else discardAvatar();
    closeAvatarEditor();
  }
  if (store.session && !store.session.closed) {
    try { await store.session.leave('switch'); } catch (e) { /* ignore */ }
  }
  setScreen('table');
  stopMusic();
  try {
    const session = await joinLanGuest({ host: d.host, port: d.port });
    worldMode = 'table';
    updateStatusBar();
    return !!session;
  } catch (e) {
    log('joinLan failed: ' + ((e && e.message) || e));
    store.session = null;
    setScreen('lobby');
    worldMode = 'none';
    refreshLobby();
    setLobbyTab('lan');
    lanJoinFailed(String((e && e.message) || e));
    startMusic();
    return false;
  }
}

// ── router ───────────────────────────────────────────────────────────────────
function setScreen(name) {
  currentScreen = name;
  store.screen = name;
  document.body.dataset.screen = name;
  const map = { welcome: null, lobby: 'lobby', mypkr: 'mypkr', avatar: 'avatar', options: 'options', table: null, boot: null };
  const nav = map[name] || null;
  $$('.ntab').forEach((b) => b.classList.toggle('active', b.dataset.nav === nav));
}

async function askUnsavedAvatar() {
  return new Promise((resolve) => {
    openModal({
      title: 'Unsaved changes',
      body: '<p>You have changed your avatar but not saved it yet.</p><p class="muted">Save before you leave, or discard the changes?</p>',
      dismissible: true,
      buttons: [
        { label: 'Cancel', kind: 'ghost', value: 'cancel' },
        { label: 'Discard', kind: 'danger', value: 'discard' },
        { label: 'Save & continue', kind: 'primary', value: 'save' },
      ],
      onClose: (v) => resolve(v || 'cancel'),
    });
  });
}

async function navigate(screen, params = {}, opts = {}) {
  if (!screen) return false;
  if (screen === 'table') return false; // tables are entered via enterTable()
  if (screen === 'lan-room') { screen = 'lobby'; params = { ...params, tab: 'lan' }; } // host room lives in the LAN tab

  // unsaved avatar guard
  if (currentScreen === 'avatar' && screen !== 'avatar' && isAvatarDirty() && !opts.force) {
    const choice = await askUnsavedAvatar();
    if (choice === 'cancel') return false;
    if (choice === 'save') await saveAvatarEditor();
    else if (choice === 'discard') discardAvatar();
  }
  if (currentScreen === 'avatar' && screen !== 'avatar') closeAvatarEditor();

  setScreen(screen);

  try {
    if (screen === 'welcome') {
      setWorldMode('none'); stopMusic(); resetWelcome();
    } else if (screen === 'lobby') {
      setWorldMode('none'); refreshLobby();
      setLobbyTab(params.tab || store.lobbyTab || 'cash');
      startMusic();
    } else if (screen === 'mypkr') {
      setWorldMode('none'); refreshMyPkr(); startMusic();
    } else if (screen === 'options') {
      setWorldMode('none'); refreshOptions(); startMusic();
    } else if (screen === 'avatar') {
      await openAvatarEditor({ firstRun: !!params.firstRun });
      setWorldMode('wardrobe', getWorkingAvatar() || (store.profile && store.profile.avatar));
      stopMusic();
    }
  } catch (e) {
    log('navigate(' + screen + ') failed: ' + (e && e.stack || e));
  }
  updateStatusBar();
  return true;
}

// ── tables ───────────────────────────────────────────────────────────────────
async function enterTable(cfg) {
  const eng = await loadEngineModules();
  if (!eng.PokerTable || !eng.Bot || !eng.BOTS) {
    const msg = 'The poker engine is not available yet (' + (eng.errors.join('; ') || 'missing exports') + ')';
    log('enterTable: ' + msg);
    toast('The poker table engine is not in this build yet.', 'err', 3600);
    infoDialog({
      title: 'Table unavailable',
      body: '<p>The poker engine and 3D table are still being built in this build.</p><p class="muted">The lobby, avatar editor, options and profile screens are ready. Tables will open here as soon as the engine modules land.</p>',
    });
    return false;
  }
  if (currentScreen === 'avatar' && isAvatarDirty()) {
    const choice = await askUnsavedAvatar();
    if (choice === 'cancel') return false;
    if (choice === 'save') await saveAvatarEditor();
    else discardAvatar();
    closeAvatarEditor();
  }
  if (store.session && !store.session.closed) {
    try { await store.session.leave('switch'); } catch (e) { /* ignore */ }
  }
  setScreen('table');
  stopMusic();
  try {
    const session = await startTableSession(cfg);
    worldMode = 'table';
    updateStatusBar();
    return !!session;
  } catch (e) {
    log('enterTable failed: ' + (e && e.stack || e));
    toast(String((e && e.message) || e), 'err', 4200);
    setScreen('lobby');
    setWorldMode('none');
    refreshLobby();
    setLobbyTab(cfg.kind === 'sng' ? 'sng' : cfg.kind === 'mtt' ? 'mtt' : 'cash');
    startMusic();
    return false;
  }
}

// ── settings application ─────────────────────────────────────────────────────
async function applyWindowSettings() {
  const info = store.info || {};
  if (info.isTest) return; // never resize during screenshot runs
  const s = store.settings;
  const [w, h] = s.resolution || [1600, 900];
  try { await window.pkrAPI.win('setMode', { mode: s.windowMode, width: w, height: h }); } catch (e) { log('setMode: ' + (e && e.message)); }
}

async function applySettings(ev = {}) {
  const s = store.settings;
  document.body.classList.toggle('fourcolor', !!s.fourColorDeck);
  if (ev.window) await applyWindowSettings();
  if (store.worldAvailable && store.world) {
    try {
      if (ev.render && typeof store.world.setQuality === 'function') store.world.setQuality(s.quality);
      if (ev.render && typeof store.world.setFourColorDeck === 'function') store.world.setFourColorDeck(!!s.fourColorDeck);
      if (ev.camera && typeof store.world.setDynamicCamera === 'function') store.world.setDynamicCamera(!!s.dynamicCamera);
      if (ev.render && store.session && typeof store.session.applySettings === 'function') store.session.applySettings();
      else if (ev.render && currentScreen === 'table' && typeof store.world.setSpeed === 'function') store.world.setSpeed(s.tableSpeed === 'fast' ? 1.6 : 1);
    } catch (e) { log('applySettings world: ' + (e && e.message)); }
  }
  if (store.audio && store.audioAvailable && typeof store.audio.setVolumes === 'function') {
    try { store.audio.setVolumes(s.volume); } catch (e) { /* ignore */ }
  }
}

// ── status bar / clock ───────────────────────────────────────────────────────
function updateStatusBar() {
  const info = store.info || {};
  const ver = $('#st-version'); if (ver) ver.textContent = 'v' + (info.version || '1.0.0');
  const pts = $('#nav-points'); if (pts) pts.textContent = fmtNum(store.profile ? store.profile.points : 0);
  const bank = $('#nav-bankroll'); if (bank) bank.textContent = fmtMoney2(getBankroll());
  const user = $('#st-user');
  if (user) user.innerHTML = store.profile ? `${flagBadge(store.profile.flag)} <span>${esc(store.profile.name)}</span>` : '';
  // REVIEW (Claude 1.4): the status bar shows the lobby's own numbers — no separate wobbling figures, no live claim
  try {
    const T = lobbyTotals();
    playersOnline = T.bots; activeTables = T.tables;
  } catch (e) { /* lobby data not ready */ }
  const sp = $('#st-players'); if (sp) sp.textContent = fmtNum(playersOnline);
  const stb = $('#st-tables'); if (stb) stb.textContent = fmtNum(activeTables);
}

function updateClock() {
  const el = $('#st-clock');
  if (!el) return;
  const d = new Date();
  let date = '';
  try { date = d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }); } catch (e) { date = d.toDateString(); }
  const pad = (x) => String(x).padStart(2, '0');
  el.textContent = `${date} · ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function startClock() {
  updateClock();
  setInterval(updateClock, 1000);
}

function ticker() {
  // lobby "players online" fluctuation (stable pseudo-random, alive feeling)
  setInterval(() => {
    updateStatusBar();
    if (store.session && !store.session.closed && typeof store.session.tick === 'function') {
      try { store.session.tick(); } catch (e) { /* ignore */ }
    }
  }, 1000);
  // lobby player counts drift every ~20s
  setInterval(() => {
    if (store.screen === 'lobby') { try { tickLobby(); } catch (e) { /* ignore */ } }
  }, 20000);
}

// ── help & cashier modals ────────────────────────────────────────────────────
function showHelp() {
  infoDialog({
    title: 'POKER Help',
    body: `
      <p><b>Welcome to POKER</b> &mdash; the 3D poker room, rebuilt from scratch. Offline practice uses simulated players and play-money chips: no real money. LAN games connect real players on your local network.</p>
      <p><b>Getting started</b></p>
      <ul>
        <li><b>Play → Cash Games:</b> pick a table, double-click it or press <b>Join table</b>. Quick Seat picks a seat for you; Create Table opens your own table.</li>
        <li><b>Sit &amp; Go:</b> single-table tournaments with rising blinds. <b>Tournaments:</b> multi-table events with a growing field — outlast them to the final table.</li>
        <li><b>Single Player:</b> your own private table against bots — pick the game, the stakes, 6 or 10 seats and the bot difficulty (Casual, Standard or Pro).</li>
        <li><b>LAN:</b> host a private table on your local network (friends join with the shown IP:port or from the games list), or join a game someone else is hosting. Bots can fill the empty seats.</li>
        <li><b>Avatar:</b> dress your 3D avatar in the wardrobe &mdash; model (Lars or Nora), hair style and colour, glasses, voice, chip trick and preferred room. All looks are free; press <b>Save</b> to keep them.</li>
      </ul>
      <p><b>Offline client.</b> POKER runs entirely on this PC: there is no server and no other people online. The lobby counters (simulated players, practice tables, hands per hour) are generated locally to fill the room, and every opponent at a cash, Sit &amp; Go or tournament table is a simulated bot. Only <b>LAN</b> games connect real players &mdash; on your own local network.</p>
      <p><b>At the table</b></p>
      <ul>
        <li>Keyboard: <b>F</b> fold &middot; <b>C</b> check / call &middot; <b>R</b> raise &middot; <b>Enter</b> confirm. Or use the buttons and the bet slider (Min, ½ Pot, Pot, Max).</li>
        <li>Drag the table view to look around, scroll to zoom. Camera presets live under <b>Camera</b> in the bottom strip; <b>Interface</b> hides the panels.</li>
        <li>Chat with the box bottom-right; the ☺ button opens the emote grid. Hand history is the second tab.</li>
        <li>Cash tables: <b>Add chips</b> tops your stack up to 50 big blinds from your bankroll. Leaving returns your stack to your bankroll.</li>
      </ul>
      <p><b>Options</b> &mdash; window mode &amp; resolution, render quality, dynamic camera, 4-colour deck, hand strength, volumes, table speed and profile reset. Everything saves automatically.</p>
      <p class="muted">Run a full-screen window? Press Alt+Enter style options in Options → Window mode.</p>`,
    okLabel: 'Got it',
  });
}

function showCashier() {
  const p = store.profile;
  const bank = getBankroll();
  const st = p ? p.stats : {};
  const body = `
    <div class="result-big">
      <div class="rb-lbl">Play-chip bankroll</div>
      <div class="rb-place" style="color:#8df1c0">${fmtMoney2(bank)}</div>
      <div class="rb-lbl" style="margin-top:.6rem">${fmtNum(p ? p.points : 0)} PKR Points</div>
    </div>
    <p style="margin-top:.6rem"><b>Play money only.</b> POKER is an offline rebuild &mdash; there is no real-money gambling, no deposits and no purchases.</p>
    <p class="muted">Chips move between your bankroll and the tables: cash buy-ins are taken from your bankroll when you sit down, and your stack returns when you leave. Tournament buy-ins are paid at registration; prizes are paid into your bankroll when you finish in the money. Resetting your bankroll is available in Options → Reset profile.</p>
    <p class="muted">Hands played: ${fmtNum(st.handsPlayed || 0)} &middot; biggest pot won: ${st.biggestPot ? fmtMoney2(st.biggestPot) : '—'}</p>`;
  openModal({ title: 'Cashier', body, dismissible: true, buttons: [{ label: 'Close', kind: 'primary', value: true }] });
}

// ── debug / test state ───────────────────────────────────────────────────────
function getState() {
  return {
    screen: currentScreen,
    booted: !!app.booted,
    hasProfile: store.hasProfile,
    profile: store.profile ? JSON.parse(JSON.stringify(store.profile)) : null,
    bankroll: getBankroll(),
    settings: JSON.parse(JSON.stringify(store.settings || {})),
    worldAvailable: store.worldAvailable,
    worldError: store.worldError || null,
    audioAvailable: store.audioAvailable,
    worldMode,
    engine: { ...store.engine, table: !!(store.session), errors: (store.engine.errors || []) },
    session: store.session && !store.session.closed ? store.session.getDebugState() : null,
    lastSessionErrors: store.session ? store.session.qErrors.slice() : [],
    hands: store.hands.length,
    lobby: { cash: lobbyData.cash.length, sngs: lobbyData.sngs.length, mtts: lobbyData.mtts.length },
    engineErrors: (store.engine && store.engine.errors) || [],
    lan: lanDebugState(),
    lanTransport: lanAvailable(),
  };
}

// ── go ───────────────────────────────────────────────────────────────────────
boot().catch(async (e) => {
  log('boot failed: ' + (e && e.stack || e));
  try { toast('Boot error: ' + ((e && e.message) || e), 'err', 6000); } catch (_) { /* noop */ }
  try { await window.pkrAPI.quit(); } catch (_) { /* noop */ }
});

export { app };
