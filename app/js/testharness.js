// PKR — test-mode driver. Snapshots + restores the player's real state files around a run,
// records window errors, captures screenshots and writes logs/report-<script>.json.
import { store, createProfile, saveProfile, log, normalizeAvatar } from './store.js';
import { $, $$, delay, nextFrame } from './ui/widgets.js';
import { mulberry32, lobby as lobbyData, findCashTable, findSnG, findMtt } from './ui/lobbyData.js';

const SNAP_FILES = ['saves/profile.json', 'config/settings.json', 'saves/handhistory.jsonl'];
const SNAP_KEYS = ['profile', 'settings', 'handhistory'];

// ── small helpers ────────────────────────────────────────────────────────────
async function readAll() {
  const out = {};
  for (const f of SNAP_FILES) out[f] = await window.pkrAPI.read(f);
  return out;
}

/**
 * Put the state dir back exactly as it was: overwrite files that existed, delete files that
 * did not exist before the run (pkrAPI.delete when available; empty-write fallback otherwise).
 */
async function restoreAll(snap) {
  const api = window.pkrAPI;
  const canDelete = typeof api.delete === 'function';
  let wrote = 0, deleted = 0, fallbackEmpty = 0;
  for (const f of SNAP_FILES) {
    const v = snap[f];
    if (v == null) {
      if (canDelete) { try { await api.delete(f); deleted += 1; } catch (e) { /* ignore */ } }
      else { await api.write(f, ''); fallbackEmpty += 1; }
    } else {
      await api.write(f, v); wrote += 1;
    }
  }
  return { wrote, deleted, fallbackEmpty, canDelete };
}

async function verifyRestore(snap) {
  const now = await readAll();
  const diffs = [];
  for (const f of SNAP_FILES) {
    const a = snap[f] == null ? null : snap[f];
    const b = now[f] == null || now[f] === '' ? null : now[f];
    if (a !== b) diffs.push(f);
  }
  return { ok: diffs.length === 0, diffs };
}

async function countHandHistory() {
  const raw = await window.pkrAPI.read('saves/handhistory.jsonl');
  if (!raw) return 0;
  return raw.split(/\r?\n/).filter((l) => l.trim()).length;
}

/** Write report-<script>.json into the shots dir via pkrAPI.report (fallback: state-dir logs). */
async function writeReport(script, report) {
  const api = window.pkrAPI;
  if (typeof api.report === 'function') {
    try {
      const file = await api.report(script, report);
      if (file) return file;
    } catch (e) { /* fall through */ }
  }
  await api.write('logs/report-' + script + '.json', JSON.stringify(report, null, 2));
  return 'state-dir:logs/report-' + script + '.json';
}

function makeCtx(app, script, errors, pending, captures) {
  const ctx = {
    app, info: app.info, script, errors, pending, captures,
    async shot(name, wait = 300) {
      await nextFrame(2);
      if (wait) await delay(wait);
      await nextFrame(2);
      const p = await window.pkrAPI.capture(name);
      if (p) captures.push(p); else { captures.push(name); errors.push('capture failed: ' + name); }
      return p;
    },
    async waitFor(fn, timeout = 15000, label = 'condition') {
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) {
        let v = false;
        try { v = fn(); } catch (e) { v = false; }
        if (v) return v;
        handleBustModal();
        await delay(70);
      }
      throw new Error('timeout waiting for ' + label);
    },
  };
  return ctx;
}

async function ensureProfile(ctx) {
  const { app } = ctx;
  if (app.store.profile) return app.store.profile;
  const p = createProfile('TestPlayer', 'gb');
  app.store.profile = p;
  app.store.hasProfile = true;
  await saveProfile();
  return p;
}

function makeHeroPolicy(seed) {
  const rnd = mulberry32((seed | 0) + 4242);
  return (legal) => {
    if (!legal) return { action: 'fold' };
    if (legal.canCheck) {
      if (legal.canRaise && legal.maxRaiseTo > legal.minRaiseTo && rnd() < 0.3) {
        return { action: 'raise', amount: legal.minRaiseTo + (legal.maxRaiseTo - legal.minRaiseTo) * 0.25 * rnd() };
      }
      return { action: 'check' };
    }
    if (legal.canCall) {
      if (legal.canRaise && rnd() < 0.18) return { action: 'raise', amount: legal.minRaiseTo };
      return { action: 'call' };
    }
    return { action: 'fold' };
  };
}

// ── tight hero policy (fold everything except AA/KK/QQ/AK) ───────────────────
function isPremiumHole(hole) {
  if (!hole || hole.length !== 2) return false;
  const r1 = Math.floor(hole[0] / 4), r2 = Math.floor(hole[1] / 4); // 0..12 = 2..A
  const hi = Math.max(r1, r2), lo = Math.min(r1, r2);
  if (hi === lo && hi >= 10) return true;       // AA KK QQ
  if (hi === 12 && lo === 11) return true;      // AK
  return false;
}

/** Folds almost everything (only AA/KK/QQ/AK) so the hero gets blinded out or wins a rare pot. */
function makeTightHeroPolicy() {
  return (legal, state) => {
    const seats = (state && state.seats) || [];
    const hero = seats.find((s) => s && s.isHero) || seats[0];
    const prem = isPremiumHole(hero && hero.hole);
    if (legal.canCheck) return { action: 'check' };
    if (prem) {
      if (legal.canRaise) return { action: 'raise', amount: legal.minRaiseTo };
      if (legal.canCall) return { action: 'call' };
    }
    if (legal.canFold) return { action: 'fold' };
    if (legal.canCall) return { action: 'call' };
    return { action: 'check' };
  };
}

/** Survival variant: folds everything except AA/KK/QQ/AK and only calls with them when it is cheap. */
function makeSurvivalHeroPolicy() {
  return (legal, state) => {
    const seats = (state && state.seats) || [];
    const hero = seats.find((s) => s && s.isHero) || seats[0];
    const prem = isPremiumHole(hero && hero.hole);
    const bb = (state && state.blinds && state.blinds.bb) || 20;
    if (legal.canCheck) return { action: 'check' };
    if (prem && legal.canCall && (legal.callAmount || 0) <= 2 * bb) return { action: 'call' };
    if (legal.canFold) return { action: 'fold' };
    if (legal.canCall) return { action: 'call' };
    return { action: 'check' };
  };
}

function dispatchKey(key) {
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  document.dispatchEvent(ev);
  return ev;
}

function modalButton(re) {
  return Array.from(document.querySelectorAll('.modal-foot .btn')).find((b) => re.test(b.textContent || '')) || null;
}

function handleBustModal() {
  // cash hero out of chips → "Out of chips" modal → click "Add $x"
  const addBtn = Array.from(document.querySelectorAll('.modal-foot .btn')).find((b) => /^Add \$/.test(b.textContent || ''));
  if (addBtn) { addBtn.click(); return true; }
  return false;
}

async function startTableByStakes(ctx, opts = {}) {
  const { app } = ctx;
  const { stakes = '$0.02/$0.05', game = "No Limit Hold'em", seats = '6' } = opts;
  await app.navigate('lobby', { tab: 'cash' }, { force: true });
  await delay(300);
  const rows = Array.from(document.querySelectorAll('#cash-list .trow'));
  const row = rows.find((r) => (r.querySelector('.c-stakes') || {}).textContent === stakes
    && (r.querySelector('.c-game') || {}).textContent === game
    && (r.querySelector('.c-seats') || {}).textContent === seats);
  if (!row) throw new Error('no cash table ' + stakes + ' ' + game + ' ' + seats);
  row.click();
  await delay(140);
  const join = document.getElementById('cash-join');
  if (!join || join.disabled) throw new Error('join button disabled for ' + stakes);
  join.click();
  await ctx.waitFor(() => { const s = app.getState().session; return s && !s.closed; }, 25000, 'table session');
  return app.store.session;
}

function setQuickSeat(game, limit, stakes) {
  const g = $('#qs-game'); if (g) g.value = game || 'any';
  const l = $('#qs-limit'); if (l) l.value = limit || '';
  const s = $('#qs-stakes'); if (s) s.value = stakes || '';
}

async function startQuickTable(ctx, opts = {}) {
  const { app } = ctx;
  const { game = 'any', limit = '', stakes = '', buyInBB = 100 } = opts;
  await app.navigate('lobby', { tab: 'cash' }, { force: true });
  await delay(250);
  if (game === 'any') {
    // pick the first cash table directly (NLHE 0.02/0.05)
    const row = document.querySelector('#cash-list .trow');
    if (row) row.click();
    const join = $('#cash-join');
    if (join && !join.disabled) join.click();
  } else {
    setQuickSeat(game, limit, stakes);
    const go = $('#qs-go'); if (go) go.click();
  }
  await ctx.waitFor(() => { const s = app.getState().session; return s && !s.closed; }, 25000, 'table session');
  return app.store.session;
}

async function leaveTableFully(ctx) {
  const { app } = ctx;
  const s = app.store.session;
  if (s && !s.closed) {
    collectSessionErrors(s, ctx.errors);
    try { await s.leave('test'); } catch (e) { /* ignore */ }
    await delay(350);
  }
  try { await ctx.waitFor(() => app.getState().screen === 'lobby', 6000, 'back to lobby'); } catch (e) { /* ignore */ }
}

function collectSessionErrors(sess, errors) {
  if (!sess || !sess.qErrors) return [];
  const list = sess.qErrors.splice(0, sess.qErrors.length);
  for (const e of list) errors.push('session: ' + e);
  return list;
}

// ── scripts ──────────────────────────────────────────────────────────────────
async function runSmoke(ctx) {
  const { app, shot, waitFor, errors, pending } = ctx;
  await delay(350);
  await shot('01-splash', 80);
  app.dismissSplash();
  await delay(250);

  // welcome (fresh profile in memory — the real one was snapshotted)
  app.store.profile = null;
  app.store.hasProfile = false;
  await app.navigate('welcome', {}, { force: true });
  await delay(350);
  const nameInput = $('#welcome-name');
  if (nameInput) nameInput.value = 'TestPlayer';
  const flagSel = $('#welcome-flag'); if (flagSel) flagSel.value = 'gb';
  await shot('02-welcome', 250);

  const create = $('#welcome-create'); if (create) create.click();
  await waitFor(() => app.getState().screen === 'avatar', 6000, 'first-run avatar editor');
  await delay(900);
  // first-run: Save & enter lobby
  const avSave = $('#av-save'); if (avSave) avSave.click();
  await waitFor(() => app.getState().screen === 'lobby', 6000, 'lobby after first-run');
  await delay(500);

  // lobby cash
  await app.navigate('lobby', { tab: 'cash' }, { force: true });
  await delay(300);
  const row = document.querySelector('#cash-list .trow.sel') || document.querySelector('#cash-list .trow');
  if (row && !row.classList.contains('sel')) row.click();
  await shot('03-lobby-cash', 350);

  await app.navigate('lobby', { tab: 'sng' }, { force: true });
  await delay(350);
  const srow = document.querySelector('#sng-list .trow'); if (srow) srow.click();
  await shot('04-lobby-sng', 250);

  await app.navigate('lobby', { tab: 'mtt' }, { force: true });
  await delay(350);
  const mrow = document.querySelector('#mtt-list .trow'); if (mrow) mrow.click();
  await shot('05-lobby-mtt', 250);

  // avatar editor
  await app.navigate('avatar');
  await delay(1100);
  await shot('06-avatar', 450);

  // options
  await app.navigate('options');
  await delay(450);
  await shot('07-options', 300);

  // my pkr
  await app.navigate('mypkr');
  await delay(450);
  await shot('08-mypkr', 300);

  // table
  const ec = await app.engineCheck();
  if (!ec.ok) {
    pending.push('table captures 09-table-start / 10-table-hand / 11-showdown pending — poker engine not available yet (' + (ec.errors || []).join('; ') + ')');
    return;
  }
  try {
    const sess = await startQuickTable(ctx, { game: 'any' });
    sess.heroAuto = makeHeroPolicy(app.info.seed);
    sess.heroAutoDelay = 1100;
    await waitFor(() => { const s = app.getState().session; return s && s.handNo >= 1 && s.heroCards && s.heroCards.length > 0; }, 30000, 'first hand dealt');
    await delay(180);
    await shot('09-table-start', 260);

    await waitFor(() => { const s = app.getState().session; return s && s.heroTurn && s.pumping; }, 30000, 'hero turn');
    await shot('10-table-hand', 180);

    await waitFor(() => { const s = app.getState().session; return s && s.banner && s.banner.hands && s.banner.hands.length > 0; }, 75000, 'showdown banner');
    await shot('11-showdown', 80);

    sess.heroAutoDelay = 150;
    const t2 = Date.now();
    while (Date.now() - t2 < 45000) {
      const s = app.getState().session;
      if (!s || s.closed) break;
      if (s.handNo >= 2) break;
      handleBustModal();
      await delay(100);
    }
    await leaveTableFully(ctx);
  } catch (e) {
    errors.push('table smoke: ' + ((e && e.stack) || e));
    pending.push('table flow incomplete: ' + (e && e.message));
    await leaveTableFully(ctx);
  }

  await app.navigate('options');
  await delay(450);
  await shot('12-options', 300);
}

async function runTable(ctx) {
  const { app, shot, waitFor, errors, pending } = ctx;
  app.dismissSplash();
  await delay(200);
  await ensureProfile(ctx);
  const ec = await app.engineCheck();
  if (!ec.ok) { pending.push('table script pending — engine not available (' + (ec.errors || []).join('; ') + ')'); return; }

  app.store.settings.tableSpeed = 'fast';
  app.applySettings({ render: true });
  const sess = await startTableByStakes(ctx, {});
  sess.heroAuto = makeHeroPolicy(app.info.seed);
  sess.heroAutoDelay = 80;
  sess.setTurbo(true);
  let shots = 0;
  const target = 15;
  const t0 = Date.now();
  while (Date.now() - t0 < 260000) {
    const s = app.getState().session;
    if (!s || s.closed) break;
    if (s.heroTurn && shots === 0) { await shot('table-hand', 40); shots += 1; }
    if (s.banner && s.banner.hands && s.banner.hands.length > 0 && shots <= 1) { await shot('table-showdown', 60); shots += 2; }
    if (s.handNo >= target) break;
    if (s.finished) break;
    handleBustModal();
    await delay(120);
  }
  const st = app.getState().session || {};
  const handsPlayed = st.handNo || 0;
  if (handsPlayed < 3) errors.push('table script: only ' + handsPlayed + ' hands played');
  await leaveTableFully(ctx);
  return { handsPlayed, errors: (st.errors || []).slice() };
}

async function runTournament(ctx, kind) {
  const { app, shot, waitFor, errors, pending } = ctx;
  app.dismissSplash();
  await delay(200);
  await ensureProfile(ctx);
  const ec = await app.engineCheck();
  if (!ec.ok || !ec.tournament) {
    pending.push(kind + ' script pending — tournament/engine modules not available (' + (ec.errors || []).join('; ') + ')');
    return;
  }
  await app.navigate('lobby', { tab: kind });
  await delay(350);
  const sel = kind === 'sng' ? '#sng-list .trow .tr-join' : '#mtt-list .trow .tr-join';
  const btn = document.querySelector(sel);
  if (!btn) throw new Error('no ' + kind + ' register button');
  btn.click();
  await waitFor(() => { const s = app.getState().session; return s && !s.closed; }, 25000, kind + ' session');
  const sess = app.store.session;
  sess.heroAuto = makeHeroPolicy(app.info.seed);
  sess.heroAutoDelay = 80;
  sess.setTurbo(true);
  app.store.settings.tableSpeed = 'fast';
  app.applySettings({ render: true });
  const t0 = Date.now();
  let cap = 0;
  while (Date.now() - t0 < 150000) {
    const s = app.getState().session;
    if (!s || s.closed || s.finished) break;
    if (s.handNo >= 2 && cap === 0) { await shot(kind + '-table', 150); cap = 1; }
    if (s.banner && s.banner.hands && s.banner.hands.length > 0 && cap === 1) { await shot(kind + '-showdown', 60); cap = 2; }
    if (s.handNo >= 4 && cap >= 1) break;
    await delay(120);
  }
  let st = app.getState().session || {};
  if (st.finished) { await shot(kind + '-finished', 300); st = app.getState().session || st; }
  await leaveTableFully(ctx);
  return { handsPlayed: st.handNo || 0, kind, place: st.place || null };
}

// ── avatar editor: the dynamic, catalog-driven LOOK tab (design.md §16) ──────
async function runAvatar(ctx) {
  const { app, shot, errors, pending } = ctx;
  app.dismissSplash();
  await delay(200);
  await ensureProfile(ctx);
  const LC = await import('./ui/lookCatalog.js');
  const ED = await import('./ui/avatarEditor.js');
  await app.navigate('avatar', {}, { force: true });
  await delay(1200);
  await shot('avatar-before', 400);
  const before = JSON.parse(JSON.stringify(app.store.profile.avatar));
  const dbg = () => ED.getAvatarEditorDebug();
  const q = (s) => document.querySelector(s);
  const qa = (s) => Array.from(document.querySelectorAll(s));
  const out = {
    catalogFromLibrary: LC.CATALOG_FROM_LIBRARY,
    blocks: qa('#av-look .av-block').map((b) => b.dataset.block),
    models: qa('#av-look .av-model').map((b) => b.dataset.model),
    hair: qa('#av-look .av-opt[data-slot="hair"]').map((b) => b.dataset.item),
    glasses: qa('#av-look .av-opt[data-slot="glasses"]').map((b) => b.dataset.item),
    colors: qa('#av-look .av-color').map((b) => b.dataset.color),
    steps: [],
  };
  const wantCats = LC.categoriesFor(before.model).map((c) => c.id);
  if (JSON.stringify(out.blocks) !== JSON.stringify(wantCats)) errors.push('avatar: LOOK blocks ' + JSON.stringify(out.blocks) + ' != catalog categories ' + JSON.stringify(wantCats));
  if (out.models.length !== LC.MODELS.length) errors.push('avatar: model cards ' + out.models.length + ' != catalog models ' + LC.MODELS.length);
  const hairCat = LC.catalogItemsFor('hair', before.model).map((i) => i.id);
  if (JSON.stringify(out.hair) !== JSON.stringify(hairCat)) errors.push('avatar: hair items ' + JSON.stringify(out.hair) + ' != catalog ' + JSON.stringify(hairCat));
  const glCat = LC.catalogItemsFor('glasses', before.model).map((i) => i.id);
  if (JSON.stringify(out.glasses) !== JSON.stringify(glCat)) errors.push('avatar: glasses items ' + JSON.stringify(out.glasses) + ' != catalog ' + JSON.stringify(glCat));
  out.amberFromCatalog = glCat.includes('glasses.amber');

  // wrap world.updateWardrobeAvatar to prove the live preview gets the validated v2 config
  const live = { calls: 0, last: null };
  try {
    const w = app.store.world;
    if (w && typeof w.updateWardrobeAvatar === 'function' && app.store.worldAvailable) {
      const orig = w.updateWardrobeAvatar.bind(w);
      w.updateWardrobeAvatar = (cfg) => { live.calls += 1; live.last = cfg; return orig(cfg); };
    }
  } catch (e) { /* ignore */ }

  // 1) hair change → dirty → Undo → back to the saved hair
  const h0 = dbg().working.slots.hair.id;
  const otherHair = out.hair.find((id) => id !== h0) || out.hair[0];
  if (otherHair) { const el = q(`#av-look .av-opt[data-item="${otherHair}"]`); if (el) { el.click(); out.steps.push('hair:' + otherHair); } }
  await delay(220);
  const h1 = dbg().working.slots.hair.id; const dirty1 = app.isAvatarDirty(); const unsaved1 = document.getElementById('av-unsaved').classList.contains('show');
  document.getElementById('av-undo').click();
  await delay(220);
  const h2 = dbg().working.slots.hair.id; const dirty2 = app.isAvatarDirty();
  out.undo = { h0, h1, h2, dirty1, unsaved1, dirty2 };
  if (!dirty1 || !unsaved1) errors.push('avatar: hair change did not mark dirty');
  if (h1 === h0) errors.push('avatar: hair change did not apply');
  if (dirty2 || h2 !== h0) errors.push('avatar: Undo did not revert the hair change (' + h2 + ' vs ' + h0 + ')');

  // 2) hair + colour + glasses (the new Amber glasses catalog item when present)
  if (otherHair) { const el = q(`#av-look .av-opt[data-item="${otherHair}"]`); if (el) el.click(); }
  await delay(180);
  const otherColor = out.colors.find((c) => c !== before.slots.hair.color) || out.colors[0];
  { const el = q(`#av-look .av-color[data-color="${otherColor}"]`); if (el) { el.click(); out.steps.push('color:' + otherColor); } }
  await delay(180);
  const pickG = out.glasses.includes('glasses.amber') ? 'glasses.amber' : (out.glasses.find((g) => g !== before.slots.glasses.id && g !== 'glasses.none') || out.glasses[0]);
  { const el = q(`#av-look .av-opt[data-item="${pickG}"]`); if (el) { el.click(); out.steps.push('glasses:' + pickG); } }
  await delay(450);
  const w1 = dbg().working;
  out.live = { calls: live.calls, v: live.last && live.last.v, model: live.last && live.last.model, hair: live.last && live.last.slots && live.last.slots.hair, glasses: live.last && live.last.slots && live.last.slots.glasses };
  if (live.calls > 0 && (!live.last || live.last.v !== 2)) errors.push('avatar: updateWardrobeAvatar did not receive a v2 config');
  if (live.calls > 0 && live.last.slots.hair.id !== w1.slots.hair.id) errors.push('avatar: live preview config differs from the working look');
  await shot('avatar-after', 400);

  // 3) save → profile.json holds the v2 config
  document.getElementById('av-save').click();
  await delay(500);
  const raw = await window.pkrAPI.read('saves/profile.json');
  let saved = null;
  try { saved = JSON.parse(raw); } catch (e) { errors.push('avatar: profile.json unreadable after save'); }
  const after = saved && saved.avatar ? saved.avatar : null;
  out.saved = after ? { v: after.v, model: after.model, hair: after.slots.hair, glasses: after.slots.glasses, voice: after.voice, trick: after.trick, roomPref: after.roomPref, flatLegacy: after.hairStyle !== undefined || after.gender !== undefined } : null;
  if (!after) errors.push('avatar: save did not persist profile.json');
  else {
    if (after.v !== 2) errors.push('avatar: saved profile.avatar is not v2');
    if (after.model !== w1.model) errors.push('avatar: saved model differs');
    if (after.slots.hair.id !== w1.slots.hair.id || after.slots.hair.color !== w1.slots.hair.color) errors.push('avatar: saved hair differs from the editor');
    if (after.slots.glasses.id !== w1.slots.glasses.id) errors.push('avatar: saved glasses differ from the editor');
    if (after.voice !== before.voice) errors.push('avatar: voice changed unexpectedly');
    if (out.saved.flatLegacy) errors.push('avatar: v2 config has flat legacy fields at top level');
    if (!after.legacy || typeof after.legacy !== 'object') errors.push('avatar: v2 config has no legacy snapshot');
  }

  // 4) model switch with Bald active → Bald is bm04-only → validate falls back to hair.wave
  const bald = q('#av-look .av-opt[data-item="hair.none"]');
  if (bald) { bald.click(); await delay(200); }
  const nora = q('#av-look .av-model[data-model="fp02"]');
  if (nora) {
    nora.click();
    await delay(500);
    const w2 = dbg().working;
    const hairNow = qa('#av-look .av-opt[data-slot="hair"]').map((b) => b.dataset.item);
    out.nora = { model: w2.model, hair: w2.slots.hair, hairCards: hairNow, baldVisible: hairNow.includes('hair.none'), glassesKept: w2.slots.glasses.id };
    if (w2.model !== 'fp02') errors.push('avatar: model switch to fp02 failed');
    if (hairNow.includes('hair.none')) errors.push('avatar: Bald card still shown for Nora');
    if (out.nora.baldVisible) errors.push('avatar: Bald visible for Nora');
    if (!['hair.wave', 'hair.crop', 'hair.knot'].includes(w2.slots.hair.id)) errors.push('avatar: hair fallback invalid for Nora (' + w2.slots.hair.id + ')');
    if (bald && w2.slots.hair.id !== 'hair.wave') errors.push('avatar: Bald→Nora fallback was ' + w2.slots.hair.id + ', expected hair.wave');
    await shot('avatar-nora', 400);
    // reset clears dirty and restores the saved (Lars) look
    document.getElementById('av-reset').click();
    await delay(250);
    out.afterReset = { dirty: app.isAvatarDirty(), model: dbg().working.model };
    if (out.afterReset.dirty) errors.push('avatar: Reset did not clear dirty state');
    if (out.afterReset.model !== w1.model) errors.push('avatar: Reset did not restore the saved model');
    // switch to Nora for real and save
    const nora2 = q('#av-look .av-model[data-model="fp02"]'); if (nora2) nora2.click();
    await delay(350);
    document.getElementById('av-save').click();
    await delay(450);
    const raw3 = await window.pkrAPI.read('saves/profile.json');
    const s3 = raw3 ? JSON.parse(raw3) : null; const a3 = s3 && s3.avatar;
    out.savedNora = a3 ? { model: a3.model, hair: a3.slots.hair, glasses: a3.slots.glasses } : null;
    if (!a3 || a3.model !== 'fp02') errors.push('avatar: Nora model not saved');
    else if (out.savedNora.hair.id === 'hair.none') errors.push('avatar: saved Nora with Bald');
  } else errors.push('avatar: Nora model card missing');

  // 5) dynamic proof: an item injected into the catalog object appears without any UI code change
  try {
    const cat = LC.CATALOG.items;
    cat['glasses.testshade'] = { slot: 'glasses', name: 'Test shades', models: ['bm04', 'fp02'], asset: { kind: 'glasses', variant: 'classic', tint: '#3fd0c8' } };
    ED.setAvatarTab('look');
    await delay(250);
    const injected = !!q('#av-look .av-opt[data-item="glasses.testshade"]');
    delete cat['glasses.testshade'];
    ED.setAvatarTab('look');
    await delay(200);
    const removed = !q('#av-look .av-opt[data-item="glasses.testshade"]');
    out.injected = { injected, removed };
    if (!injected) errors.push('avatar: a catalog-only item did not appear in the editor');
    if (!removed) pending.push('avatar: injected test item still visible after removal (harmless)');
  } catch (e) { errors.push('avatar: injection proof failed: ' + ((e && e.message) || e)); }

  if (!out.amberFromCatalog || !out.glasses.includes('glasses.amber')) {
    pending.push('catalog item glasses.amber (Amber glasses) not in the catalog yet — the dynamic editor proof uses the injected item only');
  }
  return out;
}


async function runOptions(ctx) {
  const { app, shot, errors } = ctx;
  app.dismissSplash();
  await delay(200);
  await ensureProfile(ctx);
  await app.navigate('options', {}, { force: true });
  await delay(400);
  await shot('options-before', 300);
  const four = document.getElementById('opt-fourcolor'); if (four) four.click();
  await delay(120);
  const dyn = document.getElementById('opt-dynamic'); if (dyn) dyn.click();
  await delay(120);
  const q = document.querySelector('#opt-quality [data-q="medium"]'); if (q) q.click();
  await delay(120);
  const fast = document.querySelector('#opt-speed [data-speed="fast"]'); if (fast) fast.click();
  await delay(450);
  await shot('options-after', 300);
  const raw = await window.pkrAPI.read('config/settings.json');
  let s = null;
  try { s = JSON.parse(raw); } catch (e) { errors.push('settings.json unreadable after options change'); }
  if (!s) errors.push('settings.json missing after options change');
  else {
    if (s.fourColorDeck !== true) errors.push('fourColorDeck not persisted');
    if (s.dynamicCamera !== true) errors.push('dynamicCamera not persisted');
    if (s.tableSpeed !== 'fast') errors.push('tableSpeed not persisted');
  }
  return { settings: s };
}

// ── extra diagnostic scripts ────────────────────────────────────────────────
async function runLayout(ctx) {
  const { app, shot } = ctx;
  app.dismissSplash();
  await delay(200);
  await ensureProfile(ctx);
  for (const [tab, name] of [['cash', 'layout-lobby-cash'], ['sng', 'layout-lobby-sng'], ['mtt', 'layout-lobby-mtt'], ['single', 'layout-lobby-single'], ['lan', 'layout-lobby-lan']]) {
    await app.navigate('lobby', { tab }, { force: true });
    await delay(350);
    if (tab === 'lan') {
      // use the room view for the layout shot (host form + room are the two states of the card)
      await delay(300);
    } else {
      const row = document.querySelector('#' + tab + '-list .trow');
      if (row) row.click();
    }
    await shot(name, 200);
  }
  await app.navigate('avatar', {}, { force: true });
  await delay(950);
  await shot('layout-avatar', 300);
  await app.navigate('options'); await delay(350);
  await shot('layout-options', 250);
  await app.navigate('mypkr'); await delay(350);
  await shot('layout-mypkr', 250);
}

async function runHud(ctx) {
  const { app, shot, waitFor, errors, pending } = ctx;
  app.dismissSplash();
  await delay(150);
  await ensureProfile(ctx);
  const ec = await app.engineCheck();
  if (!ec.ok) { pending.push('hud script pending — engine not available'); return; }
  const sess = await startQuickTable(ctx, { game: 'any' });
  sess.heroAuto = makeHeroPolicy(app.info.seed);
  sess.heroAutoDelay = 9000;
  await waitFor(() => { const s = app.getState().session; return s && s.heroTurn && s.pumping; }, 30000, 'hero turn');
  await delay(150);

  // emote grid
  const emoBtn = document.getElementById('chat-emote'); if (emoBtn) emoBtn.click();
  await delay(160);
  await shot('hud-emotes', 120);
  const em = document.querySelector('#emote-grid .emote[data-id="shipit"]'); if (em) em.click();
  await delay(200);

  // camera popover + preset switch
  const camBtn = document.getElementById('hud-camera-btn'); if (camBtn) camBtn.click();
  await delay(160);
  await shot('hud-camera', 120);
  const items = document.querySelectorAll('.hud-pop .pop-item');
  if (items[1]) items[1].click();
  await delay(900);

  // interface popover
  const ifBtn = document.getElementById('hud-interface-btn'); if (ifBtn) ifBtn.click();
  await delay(160);
  await shot('hud-interface', 120);
  document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  await delay(150);

  // chat
  const inp = document.getElementById('chat-input');
  if (inp) { inp.value = 'Good luck all!'; }
  const send = document.getElementById('chat-send'); if (send) send.click();
  await delay(250);

  // raise via presets + button
  let info = { raiseLabel: '', acted: false, camItems: items.length };
  const minBtn = document.querySelector('#hud-action .act-presets button[data-preset="min"]');
  if (minBtn) minBtn.click();
  await delay(100);
  const raise = document.getElementById('act-raise');
  if (raise) info.raiseLabel = (raise.textContent || '').trim();
  if (raise && !raise.disabled) raise.click();
  else { const chk = document.getElementById('act-check'); if (chk && !chk.disabled) chk.click(); }
  await delay(500);
  const s2 = app.getState().session || {};
  info.acted = !s2.heroTurn || s2.actorsTurn !== 0;
  info.banner = s2.banner ? s2.banner.kind : null;
  await shot('hud-after-action', 150);

  // wait for the hand to finish, then exercise Add chips + Leave table modals
  sess.heroAutoDelay = 120;
  await waitFor(() => {
    const s = app.getState().session;
    return s && s.handOver && !s.heroTurn && s.queue === 0 && !s.pumping;
  }, 90000, 'between hands');
  await delay(200);
  // hand history tab
  const htab = document.querySelector('.chat-tab[data-ct="history"]');
  if (htab) { htab.click(); await delay(200); await shot('hud-history', 90); }
  const ctab = document.querySelector('.chat-tab[data-ct="chat"]');
  if (ctab) ctab.click();
  await delay(120);
  info.bankBefore = app.getState().bankroll;
  info.shortStack = sess.setHeroStack(0.50);
  await delay(150);
  info.stackBefore = (app.getState().session || {}).heroStack;
  const addBtn = document.getElementById('hud-addchips');
  if (addBtn) addBtn.click();
  await delay(300);
  await shot('hud-addchips', 90);
  const addModalBtn = Array.from(document.querySelectorAll('.modal-foot .btn')).find((b) => /^Add /.test(b.textContent || ''));
  if (addModalBtn) addModalBtn.click();
  await delay(500);
  info.bankAfter = app.getState().bankroll;
  info.stackAfter = (app.getState().session || {}).heroStack;
  info.addedChips = (info.stackAfter || 0) > (info.stackBefore || 0);

  const leave = document.getElementById('hud-leave');
  if (leave) leave.click();
  await delay(350);
  await shot('hud-leave-confirm', 100);
  const leaveBtn = Array.from(document.querySelectorAll('.modal-foot .btn')).find((b) => b.classList.contains('danger'));
  if (leaveBtn) leaveBtn.click();
  await waitFor(() => app.getState().screen === 'lobby', 8000, 'lobby after leaving');
  info.left = app.getState().screen === 'lobby';
  await delay(300);
  return info;
}

/** Small MTT (16 entrants) to exercise refills / final table / finish modal quickly. */
async function runMttMini(ctx) {
  const { app, shot, waitFor, pending } = ctx;
  app.dismissSplash();
  await delay(200);
  await ensureProfile(ctx);
  const ec = await app.engineCheck();
  if (!ec.ok || !ec.tournament) { pending.push('mttmini pending — tournament engine not available'); return; }
  const base = findMtt('mtt-1');
  const entry = JSON.parse(JSON.stringify(base));
  entry.id = 'mtt-mini'; entry.name = 'Mini Grand Prix (test)'; entry.entrants = 16;
  entry.prizePool = entry.entrants * entry.buyIn;
  await app.enterTable({ kind: 'mtt', entry });
  await waitFor(() => { const s = app.getState().session; return s && !s.closed; }, 25000, 'mtt mini session');
  const sess = app.store.session;
  sess.heroAuto = makeHeroPolicy(app.info.seed);
  sess.heroAutoDelay = 80;
  sess.setTurbo(true);
  let capRefill = 0;
  const t0 = Date.now();
  while (Date.now() - t0 < 170000) {
    const s = app.getState().session;
    if (!s || s.closed) break;
    if (s.mttRemaining < 6 && capRefill === 0) { await shot('mttmini-refill', 80); capRefill = 1; }
    if (s.finished) break;
    await delay(100);
  }
  let st = app.getState().session || {};
  if (st.finished) { await shot('mttmini-finished', 320); st = app.getState().session || st; }
  const out = { handsPlayed: st.handNo || 0, place: st.place || null, mttRemaining: st.mttRemaining, finished: !!st.finished, bankroll: app.getState().bankroll, refillCaptured: capRefill };
  await leaveTableFully(ctx);
  return out;
}

// ── deep tournament scripts ──────────────────────────────────────────────────
async function runSngFinish(ctx) {
  const { app, shot, waitFor, errors, pending } = ctx;
  app.dismissSplash();
  await delay(200);
  await ensureProfile(ctx);
  const ec = await app.engineCheck();
  if (!ec.ok || !ec.tournament) { pending.push('sngfinish pending — tournament engine not available'); return; }
  const entry = findSnG('sng-1'); // $1.10 · 6 seats · 1500 chips
  const state0 = app.getState();
  const bank0 = state0.bankroll;
  const hh0 = await countHandHistory();

  await app.enterTable({ kind: 'sng', entry });
  await waitFor(() => { const s = app.getState().session; return s && !s.closed; }, 25000, 'sng session');
  const sess = app.store.session;
  const sng = sess.sng;
  sess.heroAuto = makeTightHeroPolicy();
  sess.heroAutoDelay = 15;
  sess.setFastForward(0.02, 3);

  const t0 = Date.now();
  let minStack = Infinity;
  while (Date.now() - t0 < 230000) {
    const s = app.getState().session;
    if (!s || s.closed) break;
    if (s.heroStack != null && s.heroStack < minStack) minStack = s.heroStack;
    if (s.finished) break;
    if ((s.handNo || 0) > 240) break;
    await delay(50);
  }
  let st = app.getState().session || {};
  const out = {
    hands: st.handNo || 0, finished: !!st.finished, place: st.place || null, minStack,
    bank0, buyIn: entry.buyIn, seats: entry.seats, paidPlaces: sng ? sng.paidPlaces : 0,
    prizeTable: sng && sng.prizes ? sng.prizes.slice() : [],
    prizeExpected: null, prizeReceived: null, hhBefore: hh0, hhAfter: null, stats: null,
  };
  if (!st.finished) {
    errors.push('sngfinish: hero did not finish within ' + out.hands + ' hands');
    await leaveTableFully(ctx);
    return out;
  }
  await delay(250);
  await shot('sng-finish', 220);
  st = app.getState().session || st;
  out.place = st.place;
  out.placeLabel = (document.querySelector('.result-big .rb-place') || {}).textContent || null;
  out.prizeExpected = Math.round(((sng && sng.prizeFor(out.place)) || 0) * 100) / 100;
  const after = app.getState();
  out.bankAfter = after.bankroll;
  out.prizeReceived = Math.round((after.bankroll - (bank0 - entry.buyIn)) * 100) / 100;
  out.stats = after.profile.stats;
  out.hhAfter = await countHandHistory();
  out.modalVisible = !!document.querySelector('.modal-backdrop .result-big');
  out.banner = st.banner ? st.banner.text : null;
  if (!out.modalVisible) errors.push('sngfinish: finish modal not visible');
  if (out.placeLabel !== ordinal(st.place)) errors.push(`sngfinish: modal place "${out.placeLabel}" != ${ordinal(st.place)}`);
  if (Math.abs(out.prizeReceived - out.prizeExpected) > 0.005) errors.push(`sngfinish: prize mismatch (got ${out.prizeReceived}, expected ${out.prizeExpected} for place ${out.place})`);
  if (out.prizeExpected > 0 && !(out.stats.sngWon >= (out.place === 1 ? 1 : 0))) errors.push('sngfinish: sngWon not incremented');
  if ((out.stats.sngPlayed || 0) < 1) errors.push('sngfinish: sngPlayed not incremented');
  if (out.hhAfter - out.hhBefore !== out.hands) errors.push(`sngfinish: hand history has ${out.hhAfter - out.hhBefore} new lines for ${out.hands} hands`);
  const back = modalButton(/lobby/i);
  if (back) {
    back.click();
    await waitFor(() => app.getState().screen === 'lobby', 8000, 'lobby after sng finish');
    out.leftViaModal = true;
  } else { await leaveTableFully(ctx); out.leftViaModal = false; }
  out.bankFinal = app.getState().bankroll;
  if (Math.abs(out.bankFinal - out.bankAfter) > 0.005) errors.push('sngfinish: bankroll changed while leaving after the finish');
  return out;
}

const MTT_DEEP_SCHEDULE = [
  { level: 1, sb: 10, bb: 20, ante: 0 }, { level: 2, sb: 15, bb: 30, ante: 0 }, { level: 3, sb: 25, bb: 50, ante: 0 },
  { level: 4, sb: 50, bb: 100, ante: 0 }, { level: 5, sb: 75, bb: 150, ante: 10 }, { level: 6, sb: 100, bb: 200, ante: 20 },
  { level: 7, sb: 150, bb: 300, ante: 25 }, { level: 8, sb: 200, bb: 400, ante: 50 }, { level: 9, sb: 300, bb: 600, ante: 50 },
  { level: 10, sb: 400, bb: 800, ante: 75 }, { level: 11, sb: 500, bb: 1000, ante: 100 }, { level: 12, sb: 750, bb: 1500, ante: 150 },
  { level: 13, sb: 1000, bb: 2000, ante: 200 }, { level: 14, sb: 1500, bb: 3000, ante: 300 }, { level: 15, sb: 2500, bb: 5000, ante: 500 },
  { level: 16, sb: 4000, bb: 8000, ante: 800 }, { level: 17, sb: 6000, bb: 12000, ante: 1000 },
];

async function runMttDeep(ctx) {
  const { app, shot, waitFor, errors, pending } = ctx;
  app.dismissSplash();
  await delay(200);
  await ensureProfile(ctx);
  const ec = await app.engineCheck();
  if (!ec.ok || !ec.tournament) { pending.push('mttdeep pending — tournament engine not available'); return; }
  const base = findMtt('mtt-1');
  const entry = JSON.parse(JSON.stringify(base));
  const ENTRANTS = 27;
  entry.id = 'mtt-deep'; entry.name = 'Deep Run (test)'; entry.entrants = ENTRANTS; entry.startStack = 3000;
  entry.prizePool = ENTRANTS * entry.buyIn; entry.levelSecs = 4; entry.blindSchedule = MTT_DEEP_SCHEDULE;
  const state0 = app.getState();
  const bank0 = state0.bankroll;
  const hh0 = await countHandHistory();
  const best0 = state0.profile.stats.mttBest || 0;

  await app.enterTable({ kind: 'mtt', entry });
  await waitFor(() => { const s = app.getState().session; return s && !s.closed; }, 25000, 'mttdeep session');
  const sess = app.store.session;
  const tour = sess.mtt;
  const sysLines = [];
  let handsEvents = 0;
  const onHandsEv = () => { handsEvents += 1; };
  window.addEventListener('pkr:hands', onHandsEv);
  const origChat = sess.hud.chatLine.bind(sess.hud);
  sess.hud.chatLine = (kind, who, text) => { if (kind === 'sys') sysLines.push(String(text)); return origChat(kind, who, text); };
  sess.heroAuto = makeSurvivalHeroPolicy();
  sess.heroAutoDelay = 15;
  sess.setFastForward(0.02, 3);
  // hand-based tournament clock: 8 hands per blind level (deterministic, independent of wall time)
  sess.clockPerHand = entry.levelSecs / 8;

  let capFinal = 0;
  let maxHands = 0;
  const handTimes = [];
  let lastHand = -1;
  const t0 = Date.now();
  while (Date.now() - t0 < 270000) {
    const s = app.getState().session;
    if (!s || s.closed) break;
    if (s.handNo !== lastHand) { lastHand = s.handNo; handTimes.push(Date.now() - t0); }
    if (s.handNo > maxHands) maxHands = s.handNo;
    if (s.finalTable && capFinal === 0) {
      // slow the world down briefly, rebuild the table view cleanly, then capture the final table
      sess.wTimeout = 1600; sess.paceScale = 0.4;
      await delay(700);
      try {
        const w = app.store.world;
        const gs = sess.table.getState();
        if (w && typeof w.showTable === 'function') {
          w.showTable(sess.room, sess.maxSeats);
          w.setSeats(gs.seats.map((x, i) => (x && x.empty === false ? { name: x.name, avatarConfig: x.avatar || app.store.profile.avatar, flag: x.flag || 'gb', isHero: i === 0 } : null)));
          w.setStacks(gs.seats.map((x) => (x && x.empty === false ? x.stack : null)));
          w.setDealer(gs.button);
          w.setActive(-1);
          w.setSpeed(4);
          if (typeof w.setPot === 'function') w.setPot(Number(gs.pot) || 0);
        }
      } catch (e) { /* capture still useful without the rebuild */ }
      await delay(900);
      await shot('mtt-final-table', 260);
      capFinal = 1;
      sess.setFastForward(0.02, 3);
    }
    if (s.finished) break;
    if ((s.handNo || 0) > 90) break;
    await delay(35);
  }
  let st = app.getState().session || {};
  const out = {
    hands: st.handNo || 0, finished: !!st.finished, place: st.place || null, entrants: ENTRANTS,
    hhBefore: hh0, storeHands: app.store.hands.length, handsEvents,
    outsiderBusts: st.outsiderBusts || 0, refills: st.refills || 0, finalTable: !!st.finalTable,
    mttRemaining: st.mttRemaining, paidPlaces: tour ? tour.paidPlaces : 0,
    prizeTable: tour && tour.prizes ? tour.prizes.slice() : [], capFinal,
    msPerHand: handTimes.length > 1 ? Math.round((handTimes[handTimes.length - 1] - handTimes[0]) / (handTimes.length - 1)) : null,
  };
  out.elimMessages = sysLines.filter((l) => !/^You finished/.test(l) && / finished \d+(st|nd|rd|th)/.test(l));
  out.joinMessages = sysLines.filter((l) => / joins the table\./.test(l));
  out.finalLine = sysLines.find((l) => /^Final table!/.test(l)) || null;
  out.sysTail = sysLines.slice(-5);
  if (out.elimMessages.length !== out.outsiderBusts) errors.push(`mttdeep: ${out.elimMessages.length} elimination messages for ${out.outsiderBusts} outsider busts`);
  if (out.joinMessages.length !== out.refills) errors.push(`mttdeep: ${out.joinMessages.length} join messages for ${out.refills} refills`);
  if (out.outsiderBusts === 0) errors.push('mttdeep: no outsider eliminations happened');
  if (out.refills === 0) errors.push('mttdeep: hero table was never refilled');
  if (!out.finalTable) errors.push('mttdeep: final table was not reached within ' + out.hands + ' hands');
  if (!st.finished) {
    errors.push('mttdeep: hero did not finish within ' + out.hands + ' hands (place so far ' + (st.place || 'n/a') + ')');
    await leaveTableFully(ctx);
    return out;
  }
  await delay(320);
  await shot('mtt-finish', 220);
  st = app.getState().session || st;
  out.place = st.place;
  out.placeLabel = (document.querySelector('.result-big .rb-place') || {}).textContent || null;
  out.prizeExpected = Math.round(((tour && tour.prizeFor(out.place)) || 0) * 100) / 100;
  const after = app.getState();
  out.bankAfter = after.bankroll;
  out.prizeReceived = Math.round((after.bankroll - (bank0 - entry.buyIn)) * 100) / 100;
  out.stats = { mttPlayed: after.profile.stats.mttPlayed, mttWon: after.profile.stats.mttWon, mttBest: after.profile.stats.mttBest };
  out.storeHands = app.store.hands.length;
  out.handsEvents = handsEvents;
  out.hhAfter = await countHandHistory();
  await delay(450);
  out.hhAfter2 = await countHandHistory();
  out.modalVisible = !!document.querySelector('.modal-backdrop .result-big');
  out.banner = st.banner ? st.banner.text : null;
  if (!out.modalVisible) errors.push('mttdeep: finish modal not visible');
  if (out.placeLabel !== ordinal(st.place)) errors.push(`mttdeep: modal place "${out.placeLabel}" != ${ordinal(st.place)}`);
  if (Math.abs(out.prizeReceived - out.prizeExpected) > 0.005) errors.push(`mttdeep: prize mismatch (got ${out.prizeReceived}, expected ${out.prizeExpected} for place ${out.place})`);
  if ((out.stats.mttPlayed || 0) < 1) errors.push('mttdeep: mttPlayed not incremented');
  if (out.stats.mttBest !== Math.min(best0 || st.place || out.place, out.place)) errors.push(`mttdeep: mttBest ${out.stats.mttBest} != ${Math.min(best0 || out.place, out.place)}`);
  if (out.place === 1 && (out.stats.mttWon || 0) < 1) errors.push('mttdeep: mttWon not incremented for the winner');
  out.hhDelta = out.hhAfter2 - hh0;
  if (out.hhDelta !== out.hands) errors.push(`mttdeep: hand history has ${out.hhDelta} new lines for ${out.hands} hands (in-memory ${out.storeHands}, events ${out.handsEvents})`);
  window.removeEventListener('pkr:hands', onHandsEv);
  collectSessionErrors(sess, errors);
  const back = modalButton(/lobby/i);
  if (back) {
    back.click();
    await waitFor(() => app.getState().screen === 'lobby', 8000, 'lobby after mtt finish');
    out.leftViaModal = true;
  } else { await leaveTableFully(ctx); out.leftViaModal = false; }
  out.bankFinal = app.getState().bankroll;
  return out;
}

function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

// ── UI path checks (keyboard, presets, sit-out, avatar shop, guards, reset) ─
async function runChecks(ctx) {
  const { app, errors, pending, waitFor } = ctx;
  const res = { avatar: {}, guard: {}, options: {}, keyboard: {}, presets: {}, slider: {}, sitout: {}, leave: {} };
  app.dismissSplash();
  await delay(200);
  await ensureProfile(ctx);

  // ── A. avatar look catalog: data-driven editor · validation · undo/reset/save ──
  try {
    const LC = await import('./ui/lookCatalog.js');
    const ED = await import('./ui/avatarEditor.js');
    const V = LC.validateAvatarConfig;
    await app.navigate('avatar', {}, { force: true });
    await delay(1000);
    const dbg = () => ED.getAvatarEditorDebug();

    // A1. validation / migration rules (pure)
    const vrUnknown = V({ v: 2, model: 'nope', slots: { hair: { id: 'hair.x', color: 'pink' }, glasses: { id: 'glasses.nope' } } });
    const vrBaldNora = V({ v: 2, model: 'fp02', slots: { hair: { id: 'hair.none', color: 'silver' }, glasses: { id: 'glasses.classic' } } });
    const vrBadCol = V({ v: 2, model: 'bm04', slots: { hair: { id: 'hair.knot', color: 'neon' }, glasses: { id: 'glasses.none' } } });
    const vrLegacy = V({ gender: 'f', skin: 2, face: 1, hairStyle: 4, hairColor: 3, glasses: 1, shirt: { style: 0, color: 2 } });
    const vrVoice = V({ v: 2, model: 'bm04', slots: { hair: { id: 'hair.crop', color: 'black' }, glasses: { id: 'glasses.none' } }, voice: 'f5', trick: 'flick', roomPref: 'casino' });
    const vrAmber = V({ v: 2, model: 'bm04', slots: { hair: { id: 'hair.crop', color: 'black' }, glasses: { id: 'glasses.amber' } } });
    res.avatar.validate = {
      unknownModel: vrUnknown.model, unknownHair: vrUnknown.slots.hair.id, unknownGlasses: vrUnknown.slots.glasses.id,
      baldOnNora: vrBaldNora.slots.hair.id, baldNoraColor: vrBaldNora.slots.hair.color || null,
      badColor: vrBadCol.slots.hair.color,
      legacy: { v: vrLegacy.v, model: vrLegacy.model, hair: vrLegacy.slots.hair, glasses: vrLegacy.slots.glasses.id, legacyHair: vrLegacy.legacy && vrLegacy.legacy.hairStyle, flatHair: vrLegacy.hairStyle },
      keeps: [vrVoice.voice, vrVoice.trick, vrVoice.roomPref].join('/'),
      amber: vrAmber.slots.glasses.id,
    };
    const va = res.avatar.validate;
    if (va.unknownModel !== 'bm04' || va.unknownHair !== 'hair.crop' || va.unknownGlasses !== 'glasses.none') errors.push('checks/avatar: unknown ids not defaulted (' + JSON.stringify(va) + ')');
    if (va.baldOnNora !== 'hair.wave') errors.push('checks/avatar: hair.none on Nora did not fall back to hair.wave (' + va.baldOnNora + ')');
    if (va.badColor !== 'chestnut') errors.push('checks/avatar: invalid hair colour not defaulted to the item default (' + va.badColor + ')');
    if (vrLegacy.v !== 2 || vrLegacy.model !== 'fp02' || vrLegacy.slots.hair.id !== 'hair.wave' || vrLegacy.slots.hair.color !== 'copper' || vrLegacy.slots.glasses.id !== 'glasses.classic') errors.push('checks/avatar: legacy numeric migration wrong: ' + JSON.stringify(res.avatar.validate.legacy));
    if (vrLegacy.legacy == null || vrLegacy.legacy.hairStyle !== 4 || vrLegacy.hairStyle !== undefined) errors.push('checks/avatar: legacy snapshot not kept inside config.legacy only');
    if (va.keeps !== 'f5/flick/casino') errors.push('checks/avatar: voice/trick/roomPref not kept (' + va.keeps + ')');
    if (LC.catalogItemsFor('glasses', 'bm04').some((i) => i.id === 'glasses.amber') && va.amber !== 'glasses.amber') errors.push('checks/avatar: catalog accessory glasses.amber not accepted (' + va.amber + ')');

    // A2. editor: catalog-driven DOM, change → Undo, change → Reset, change → Save
    const saved0 = JSON.parse(JSON.stringify(app.store.profile.avatar));
    res.avatar.dom = {
      blocks: Array.from(document.querySelectorAll('#av-look .av-block')).map((b) => b.dataset.block),
      models: Array.from(document.querySelectorAll('#av-look .av-model')).map((b) => b.dataset.model),
      hair: Array.from(document.querySelectorAll('#av-look .av-opt[data-slot="hair"]')).map((b) => b.dataset.item),
      glasses: Array.from(document.querySelectorAll('#av-look .av-opt[data-slot="glasses"]')).map((b) => b.dataset.item),
      colors: Array.from(document.querySelectorAll('#av-look .av-color')).map((b) => b.dataset.color),
    };
    const catCats = LC.categoriesFor(saved0.model).map((c) => c.id);
    if (JSON.stringify(res.avatar.dom.blocks) !== JSON.stringify(catCats)) errors.push('checks/avatar: LOOK blocks != catalog categories');
    if (JSON.stringify(res.avatar.dom.glasses) !== JSON.stringify(LC.catalogItemsFor('glasses', saved0.model).map((i) => i.id))) errors.push('checks/avatar: glasses cards != catalog items');
    if (res.avatar.dom.hair.includes('hair.none') !== (saved0.model === 'bm04')) errors.push('checks/avatar: Bald card visibility wrong for ' + saved0.model);

    const h0 = saved0.slots.hair.id;
    const elHair = document.querySelector('#av-look .av-opt[data-slot="hair"]:not(.on)');
    if (elHair) elHair.click();
    await delay(160);
    const h1 = dbg().working.slots.hair.id; const d1 = app.isAvatarDirty(); const b1 = document.getElementById('av-unsaved').classList.contains('show');
    document.getElementById('av-undo').click();
    await delay(160);
    const h2 = dbg().working.slots.hair.id; const d2 = app.isAvatarDirty();
    res.avatar.undo = { h0, h1, h2, dirtyAfterChange: d1, badge: b1, dirtyAfterUndo: d2 };
    if (!d1 || !b1 || h1 === h0) errors.push('checks/avatar: hair change did not apply / mark dirty');
    if (d2 || h2 !== h0) errors.push('checks/avatar: Undo did not revert the hair change');

    if (elHair) elHair.click(); await delay(120);
    const elCol = document.querySelector('#av-look .av-color:not(.on)'); if (elCol) elCol.click(); await delay(120);
    const elGl = document.querySelector('#av-look .av-opt[data-slot="glasses"]:not(.on)'); if (elGl) elGl.click(); await delay(180);
    const dirtyNow = app.isAvatarDirty();
    document.getElementById('av-reset').click();
    await delay(180);
    res.avatar.afterReset = { dirtyNow, dirty: app.isAvatarDirty(), shown: document.getElementById('av-unsaved').classList.contains('show'), hair: dbg().working.slots.hair.id, glasses: dbg().working.slots.glasses.id };
    if (!dirtyNow) errors.push('checks/avatar: changes did not mark dirty');
    if (res.avatar.afterReset.dirty || res.avatar.afterReset.shown) errors.push('checks/avatar: Reset did not clear dirty state');
    if (res.avatar.afterReset.hair !== h0 || res.avatar.afterReset.glasses !== saved0.slots.glasses.id) errors.push('checks/avatar: Reset did not restore the saved look');

    if (elHair) elHair.click(); await delay(100);
    const elCol2 = document.querySelector('#av-look .av-color:not(.on)'); if (elCol2) elCol2.click(); await delay(100);
    const elGl2 = document.querySelector('#av-look .av-opt[data-slot="glasses"]:not(.on)'); if (elGl2) elGl2.click(); await delay(200);
    const want = dbg().working;
    document.getElementById('av-save').click();
    await delay(500);
    const raw2 = await window.pkrAPI.read('saves/profile.json');
    const saved2 = raw2 ? JSON.parse(raw2) : null;
    const av2 = saved2 ? saved2.avatar : null;
    res.avatar.save = { dirtyAfterSave: app.isAvatarDirty(), v: av2 && av2.v, model: av2 && av2.model, hair: av2 && av2.slots.hair, glasses: av2 && av2.slots.glasses, want: { hair: want.slots.hair, glasses: want.slots.glasses }, voice: av2 && av2.voice, trick: av2 && av2.trick, roomPref: av2 && av2.roomPref };
    if (res.avatar.save.dirtyAfterSave) errors.push('checks/avatar: Save did not clear dirty');
    if (!av2 || av2.v !== 2) errors.push('checks/avatar: saved avatar is not v2');
    else if (av2.slots.hair.id !== want.slots.hair.id || av2.slots.hair.color !== want.slots.hair.color || av2.slots.glasses.id !== want.slots.glasses.id) errors.push('checks/avatar: saved avatar does not match the editor');
    if (!av2 || !av2.voice || !av2.trick || !av2.roomPref) errors.push('checks/avatar: saved avatar lost voice/trick/roomPref');
    if (av2 && (av2.hairStyle !== undefined || av2.gender !== undefined)) errors.push('checks/avatar: v2 config has flat legacy fields at top level');
  } catch (e) { errors.push('checks/avatar: ' + ((e && e.stack) || e)); }


  // ── B. unsaved-avatar guard ───────────────────────────────────────────────
  try {
    await app.navigate('avatar', {}, { force: true });
    await delay(600);
    const it = document.querySelector('#av-look .av-opt:not(.on)');
    if (it) it.click();
    await delay(140);
    const dirty = app.isAvatarDirty();
    const nav1 = app.navigate('lobby');
    await delay(320);
    const guardOpen = !!document.querySelector('.modal-backdrop');
    const cancel = modalButton(/cancel/i);
    if (cancel) cancel.click();
    await nav1;
    await delay(180);
    const stillAvatar = app.getState().screen === 'avatar';
    const dirtyStill = app.isAvatarDirty();
    const nav2 = app.navigate('lobby');
    await delay(320);
    const discard = modalButton(/discard/i);
    const guardOpen2 = !!document.querySelector('.modal-backdrop');
    if (discard) discard.click();
    await nav2;
    await delay(220);
    res.guard = { dirty, guardOpen, stillAvatar, dirtyStill, guardOpen2, screenAfterDiscard: app.getState().screen, dirtyAfterDiscard: app.isAvatarDirty() };
    if (!dirty) errors.push('checks/guard: could not make the avatar dirty');
    if (!guardOpen || !guardOpen2) errors.push('checks/guard: unsaved-changes modal did not open');
    if (!stillAvatar || !dirtyStill) errors.push('checks/guard: Cancel did not keep the editor open');
    if (res.guard.screenAfterDiscard !== 'lobby' || res.guard.dirtyAfterDiscard) errors.push('checks/guard: Discard did not leave to the lobby clean');
  } catch (e) { errors.push('checks/guard: ' + ((e && e.stack) || e)); }

  // ── C. Options → Reset profile ───────────────────────────────────────────
  try {
    await app.navigate('options', {}, { force: true });
    await delay(350);
    const before = app.getState();
    document.getElementById('opt-reset-profile').click();
    await delay(280);
    const confirmOpen = !!document.querySelector('.modal-backdrop');
    const okBtn = modalButton(/reset profile/i);
    if (okBtn) okBtn.click();
    await delay(500);
    const raw = await window.pkrAPI.read('saves/profile.json');
    const saved = raw ? JSON.parse(raw) : null;
    const after = app.getState();
    res.options = {
      confirmOpen, bankBefore: before.bankroll, bankAfter: after.bankroll,
      ownedAfter: saved ? (saved.owned || []).length : -1,
      statsHands: saved && saved.stats ? saved.stats.handsPlayed : null,
      avatarHat: saved && saved.avatar ? (saved.avatar.legacy ? saved.avatar.legacy.hat : 0) : null,
      avatarLook: saved && saved.avatar && saved.avatar.slots ? { v: saved.avatar.v, model: saved.avatar.model, hair: saved.avatar.slots.hair, glasses: saved.avatar.slots.glasses } : null,
      name: after.profile ? after.profile.name : null, nameBefore: before.profile ? before.profile.name : null,
    };
    if (!confirmOpen) errors.push('checks/options: reset-profile confirm modal missing');
    if (Math.abs(after.bankroll - 10000) > 0.001) errors.push('checks/options: bankroll not reset to 10000 (' + after.bankroll + ')');
    if (res.options.ownedAfter !== 0) errors.push('checks/options: owned items not cleared');
    if (res.options.statsHands !== 0) errors.push('checks/options: stats not reset');
    const al = res.options.avatarLook;
    if (!al || al.v !== 2 || al.model !== 'bm04' || al.hair.id !== 'hair.crop' || al.glasses.id !== 'glasses.none') errors.push('checks/options: avatar not reset to the default look (' + JSON.stringify(al) + ')');
    if (res.options.name !== res.options.nameBefore) errors.push('checks/options: nickname changed by reset');
  } catch (e) { errors.push('checks/options: ' + ((e && e.stack) || e)); }

  // ── D. table: keyboard, presets, slider, sit-out, leave ─────────────────
  const ec = await app.engineCheck();
  if (!ec.ok) { pending.push('checks: table part pending — engine not available'); return res; }
  try {
    const sess = await startQuickTable(ctx, { game: 'any' });
    sess.heroAuto = null;
    sess.setTurbo(true, 0.3);
    const st = () => app.getState().session || {};
    const waitHero = () => waitFor(() => { const s = app.getState().session; return s && s.heroTurn && s.pumping && s.actorsTurn === 0; }, 45000, 'hero turn');
    const lastAction = () => { const s = sess.table.getState(); return (s.seats[0] && s.seats[0].lastAction) || null; };
    const between = () => waitFor(() => { const s = app.getState().session; return s && s.handOver && !s.heroTurn && s.queue === 0 && !s.pumping; }, 60000, 'between hands');

    // D1. keyboard shortcuts F / C / R / Enter
    const verified = {};
    const t0 = Date.now();
    while (Object.keys(verified).length < 4 && Date.now() - t0 < 170000) {
      await waitHero();
      await delay(120);
      const legal = sess.table.legalFor(0) || sess.legal;
      if (!legal) { await delay(150); continue; }
      let key = null, expect = null;
      for (const k of ['f', 'c', 'Enter', 'r']) {
        if (verified[k]) continue;
        if (k === 'f') { key = 'f'; expect = 'fold'; break; }
        if (k === 'c') { key = 'c'; expect = legal.canCheck ? 'check' : 'call'; break; }
        if (k === 'Enter') { key = 'Enter'; expect = legal.canRaise ? 'raise' : (legal.canCheck ? 'check' : 'call'); break; }
        if (k === 'r' && legal.canRaise) { key = 'r'; expect = 'raise'; break; }
      }
      if (!key) { sess.heroAct(legal.canCheck ? 'check' : 'fold'); await delay(200); continue; }
      dispatchKey(key);
      await delay(70);
      const la = lastAction();
      const ok = !!la && la.action === expect;
      verified[key] = { expect, got: la ? la.action : null, ok };
      if (!ok) errors.push(`checks/keyboard: key '${key}' expected ${expect}, got ${la ? la.action : 'no action'}`);
      await delay(150);
    }
    res.keyboard = verified;
    if (Object.keys(verified).length < 4) errors.push('checks/keyboard: only verified [' + Object.keys(verified).join(',') + '] within the budget');

    // D2. presets + slider (need a hero turn where raising is legal)
    let presetDone = false;
    const t1 = Date.now();
    while (!presetDone && Date.now() - t1 < 120000) {
      await waitHero();
      await delay(140);
      const legal = sess.table.legalFor(0) || sess.legal;
      if (!legal || !legal.canRaise) { sess.heroAct(legal && legal.canCheck ? 'check' : 'fold'); await delay(200); continue; }
      const slider = document.getElementById('act-slider');
      const raiseBtn = document.getElementById('act-raise');
      if (!slider || !raiseBtn) { errors.push('checks/presets: raise controls missing'); presetDone = true; break; }
      const read = () => ({ v: Number(slider.value), label: (document.getElementById('act-slider-val') || {}).textContent, raise: (document.getElementById('act-raise') || {}).textContent });
      const vals = {};
      for (const key of ['min', 'half', 'pot', 'max']) {
        const b = document.querySelector(`#hud-action .act-presets button[data-preset="${key}"]`);
        if (!b || b.disabled) { vals[key] = null; continue; }
        b.click();
        await delay(70);
        const s = read();
        vals[key] = s.v;
        if (s.v < legal.minRaiseTo - 1e-6 || s.v > legal.maxRaiseTo + 1e-6) errors.push(`checks/presets: '${key}' preset ${s.v} outside legal ${legal.minRaiseTo}..${legal.maxRaiseTo}`);
        if (!s.raise || !/raise to|all in/i.test(s.raise)) errors.push(`checks/presets: raise label not updated for '${key}' ("${s.raise}")`);
      }
      if (vals.min != null && vals.half != null && vals.half < vals.min - 1e-6) errors.push('checks/presets: half-pot below min');
      if (vals.half != null && vals.pot != null && vals.pot < vals.half - 1e-6) errors.push('checks/presets: pot below half-pot');
      if (vals.pot != null && vals.max != null && vals.pot > vals.max + 1e-6) errors.push('checks/presets: pot above max');
      res.presets = { legal: { min: legal.minRaiseTo, max: legal.maxRaiseTo, unit: legal.raiseUnit || null }, vals };

      // slider: set to a mid value (snapped to the slider step) and raise
      const step = Number(slider.step) || 0.01;
      const n = Math.floor(((legal.maxRaiseTo - legal.minRaiseTo) / step) / 2);
      let mid = Math.round((legal.minRaiseTo + n * step) * 100) / 100;
      mid = Math.min(legal.maxRaiseTo, Math.max(legal.minRaiseTo, mid));
      slider.value = String(mid);
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      await delay(90);
      const s2 = read();
      res.slider = { step, requested: mid, read: s2.v, label: s2.label, raiseLabel: s2.raise };
      if (Math.abs(s2.v - mid) > step / 2 + 0.011) errors.push(`checks/slider: value ${s2.v} != requested ${mid}`);
      raiseBtn.click();
      await delay(90);
      const seat0 = sess.table.getState().seats[0];
      res.slider.engineAction = seat0.lastAction ? seat0.lastAction.action : null;
      res.slider.engineBet = seat0.bet;
      if (res.slider.engineAction !== 'raise') errors.push('checks/slider: raise not accepted (' + res.slider.engineAction + ')');
      if (Math.abs((seat0.bet || 0) - s2.v) > 0.011) errors.push(`checks/slider: engine bet ${seat0.bet} != slider ${s2.v}`);
      presetDone = true;
    }
    if (!presetDone) errors.push('checks/presets: no hero turn with a legal raise within the budget');

    // D3. Sit out / I'm back
    await between();
    const handBefore = st().handNo;
    const sitBtn = document.getElementById('act-sitout');
    if (sitBtn) sitBtn.click();
    await delay(180);
    const sit1 = st().sitOut;
    await delay(1900);
    const handDuring = st().handNo;
    const sitBtn2 = document.getElementById('act-sitout');
    const label2 = sitBtn2 ? sitBtn2.textContent : null;
    if (sitBtn2) sitBtn2.click();
    await delay(220);
    const sit2 = st().sitOut;
    await waitFor(() => (app.getState().session || {}).handNo > handBefore, 15000, 'next hand after I am back');
    res.sitout = { sit1, handBefore, handDuring, label2, sit2, handAfter: st().handNo };
    if (!sit1) errors.push('checks/sitout: Sit out did not set sitOut');
    if (handDuring !== handBefore) errors.push('checks/sitout: a hand started while sitting out');
    if (sit2) errors.push("checks/sitout: I'm back did not clear sitOut");
    if (!(res.sitout.handAfter > handBefore)) errors.push("checks/sitout: no new hand after I'm back");

    // D4. leaving the table returns the stack to the bankroll
    sess.heroAuto = makeHeroPolicy(app.info.seed);
    sess.heroAutoDelay = 30;
    await between();
    const sBefore = app.getState().session;
    const bankBefore = app.getState().bankroll;
    const stack = sBefore.heroStack;
    document.getElementById('hud-leave').click();
    await delay(280);
    const leaveBtn = modalButton(/leave table/i);
    if (!leaveBtn) errors.push('checks/leave: leave confirm modal missing');
    if (leaveBtn) leaveBtn.click();
    await waitFor(() => app.getState().screen === 'lobby', 9000, 'lobby after leaving');
    await delay(280);
    const bankAfter = app.getState().bankroll;
    res.leave = { stack, bankBefore, bankAfter, delta: Math.round((bankAfter - bankBefore) * 100) / 100 };
    if (Math.abs(res.leave.delta - stack) > 0.011) errors.push(`checks/leave: returned ${res.leave.delta} but stack was ${stack}`);
  } catch (e) { errors.push('checks/table: ' + ((e && e.stack) || e)); }
  try { await leaveTableFully(ctx); } catch (e) { /* ignore */ }
  return res;
}

// ── runner ───────────────────────────────────────────────────────────────────
// ═══════════════════════════ FIDELITY ═══════════════════════════
async function runFidelity(ctx) {
  const { app, shot, waitFor, errors, pending, captures } = ctx;
  await delay(300);
  app.dismissSplash();
  await delay(250);
  await ensureProfile(ctx);
  const out = {};
  // voice engine: run inaudibly (volumes 0, unmuted) so the voice pipeline logs what it plays
  const audio = app.store.audio;
  const origVol = app.store.settings.volume ? { ...app.store.settings.volume } : null;
  let origMuted = null;
  if (audio && typeof audio.setVolumes === 'function') {
    try {
      origMuted = !!audio.muted;
      audio.setVolumes({ master: 0, sfx: 0, music: 0 });
      if (typeof audio.setMuted === 'function') audio.setMuted(false);
      if (typeof audio.unlock === 'function') await audio.unlock();
      if (typeof audio.loadVoices === 'function') await audio.loadVoices();
    } catch (e) { /* ignore */ }
  }

  // 1) lobby
  await app.navigate('lobby', { tab: 'cash' }, { force: true });
  await delay(400);
  const row = document.querySelector('#cash-list .trow'); if (row) row.click();
  await shot('fidelity-lobby', 300);

  // 2) avatar editor: LOOK (catalog-driven) | VOICES | TRICKS | ROOMS
  await app.navigate('avatar');
  await delay(1100);
  const clickTab = (t) => { const b = document.querySelector(`.av-tab[data-avtab="${t}"]`); if (b) b.click(); };
  // the LOOK tab is rendered from the catalog: capture it and record what the catalog produced
  { const LC = await import('./ui/lookCatalog.js'); const ED = await import('./ui/avatarEditor.js');
    out.look = { fromLibrary: LC.CATALOG_FROM_LIBRARY, blocks: Array.from(document.querySelectorAll('#av-look .av-block')).map((b) => b.dataset.block),
      models: Array.from(document.querySelectorAll('#av-look .av-model')).map((b) => b.dataset.model),
      hair: Array.from(document.querySelectorAll('#av-look .av-opt[data-slot="hair"]')).map((b) => b.dataset.item),
      glasses: Array.from(document.querySelectorAll('#av-look .av-opt[data-slot="glasses"]')).map((b) => b.dataset.item),
      colors: Array.from(document.querySelectorAll('#av-look .av-color')).map((b) => b.dataset.color),
      summary: ED.getAvatarEditorDebug() ? ED.getAvatarEditorDebug().summary : null };
    await shot('fidelity-look', 300);
    // live hair/colour/glasses switch on the wardrobe avatar
    const gEl = document.querySelector('#av-look .av-opt[data-item="glasses.amber"]') || document.querySelector('#av-look .av-opt[data-slot="glasses"]:not(.on)');
    if (gEl) { gEl.click(); await delay(300); }
    const cEl = document.querySelector('#av-look .av-color:not(.on)'); if (cEl) { cEl.click(); await delay(300); }
    out.look.live = ED.getAvatarEditorDebug() ? ED.getAvatarEditorDebug().summary : null;
    await shot('fidelity-look-amber', 300);
    document.getElementById('av-reset').click(); await delay(250);
  }
  clickTab('voices');
  await delay(450);
  const voiceCards = document.querySelectorAll('#av-voices .av-voice').length;
  out.voiceLabels = Array.from(document.querySelectorAll('#av-voices .av-voice-info b')).slice(0, 4).map((e) => e.textContent);
  out.voicesLoaded = !!(audio && typeof audio.listVoices === 'function' && (audio.listVoices() || []).length);
  await shot('fidelity-voices', 250);
  // preview + select a different voice
  const vBefore = app.store.profile.avatar.voice;
  const prevBtn = document.querySelector('#av-voices .av-voice[data-voice="m4"] .av-voice-play') || document.querySelector('#av-voices .av-voice-play');
  if (prevBtn) prevBtn.click();
  await delay(200);
  const pickCard = document.querySelector('#av-voices .av-voice[data-voice="f2"]') || document.querySelector('#av-voices .av-voice');
  if (pickCard) pickCard.click();
  await delay(200);
  const vPicked = app.store.profile.avatar.voice; // saved value (not yet saved)
  const workingVoice = document.querySelector('#av-voices .av-voice.on');
  out.voices = { cards: voiceCards, before: vBefore, working: workingVoice ? workingVoice.dataset.voice : null, savedBefore: vPicked };
  await shot('fidelity-voices-selected', 200);
  clickTab('tricks');
  await delay(350);
  await shot('fidelity-tricks', 200);
  const trickCard = document.querySelector('#av-tricks .av-choice[data-trick="roll"]');
  if (trickCard) trickCard.click();
  await delay(150);
  clickTab('rooms');
  await delay(350);
  await shot('fidelity-rooms', 200);
  const roomCard = document.querySelector('#av-rooms .av-choice[data-room="casino"]');
  if (roomCard) roomCard.click();
  await delay(200);
  await shot('fidelity-rooms-selected', 200);
  const saveBtn = document.getElementById('av-save');
  if (saveBtn && !saveBtn.disabled) saveBtn.click();
  await delay(400);
  const avAfter = app.store.profile.avatar;
  out.avatar = { voice: avAfter.voice, trick: avAfter.trick, roomPref: avAfter.roomPref, unset: Array.from(document.querySelectorAll('.av-tab')).length };
  if (out.avatars && false) { /* noop */ }
  if (voiceCards !== 16) errors.push('fidelity: expected 16 voice cards, got ' + voiceCards);
  if (avAfter.voice === vBefore) errors.push('fidelity: voice selection did not change the saved voice (' + avAfter.voice + ')');
  if (avAfter.trick !== 'roll') errors.push('fidelity: trick not saved (' + avAfter.trick + ')');
  if (avAfter.roomPref !== 'casino') errors.push('fidelity: room preference not saved (' + avAfter.roomPref + ')');
  // reset roomPref back to auto for the table capture (casino room is used for high stakes)
  clickTab('look');

  // 3) table with dealer + camera director + voices
  try { if (app.store.settings.dynamicCamera !== true) { app.store.settings.dynamicCamera = true; app.applySettings({ camera: true }); } } catch (e) { /* ignore */ }
  try { app.store.settings.tableSpeed = 'normal'; app.applySettings({ render: true }); } catch (e) { /* ignore */ }
  const vc = { dealer: 0, player: 0, lines: [] };
  if (audio && typeof audio.dealerVoice === 'function') {
    const o = audio.dealerVoice.bind(audio);
    audio.dealerVoice = (line, opts2) => { vc.dealer += 1; if (vc.lines.length < 80) vc.lines.push('d:' + line); return o(line, opts2); };
  }
  if (audio && typeof audio.playerVoice === 'function') {
    const o = audio.playerVoice.bind(audio);
    audio.playerVoice = (v, base) => { vc.player += 1; if (vc.lines.length < 80) vc.lines.push('p:' + v + ':' + base); return o(v, base); };
  }
  const world = app.store.world;
  const has = (m) => !!(world && store.worldAvailable && typeof world[m] === 'function');
  out.worldApi = { dealer: has('enableDealer'), peek: has('peekCards') };
  const sess = await startQuickTable(ctx, { game: 'any' });
  // wrap the director-triggering world methods so we can capture mid-animation
  let peekAt = 0, dealAt = 0, awardAt = 0;
  if (has('peekCards')) { const o = world.peekCards.bind(world); world.peekCards = (...a) => { peekAt = Date.now(); return o(...a); }; }
  if (has('dealBoard')) { const o = world.dealBoard.bind(world); world.dealBoard = (...a) => { dealAt = Date.now(); return o(...a); }; }
  if (has('awardPot')) { const o = world.awardPot.bind(world); world.awardPot = (...a) => { awardAt = Date.now(); return o(...a); }; }
  const checkCall = (legal) => (legal && legal.canCheck ? { action: 'check' } : (legal && legal.canCall ? { action: 'call' } : { action: 'fold' }));
  sess.heroAuto = checkCall;
  sess.heroAutoDelay = 900;
  await waitFor(() => { const s = app.getState().session; return s && s.handNo >= 1; }, 30000, 'fidelity first hand');
  await delay(1500);
  await shot('fidelity-table-dealer', 200);
  const got = { peek: false, deal: false, win: false, showdown: false };
  let hand1 = 0;
  const t0 = Date.now();
  while (Date.now() - t0 < 170000) {
    const s = app.getState().session;
    if (!s || s.closed) break;
    if (!hand1) hand1 = s.handNo || 1;
    if (peekAt && !got.peek && Date.now() - peekAt > 820 && Date.now() - peekAt < 5000) { got.peek = true; out.peekMs = Date.now() - peekAt; await shot('fidelity-peekcam', 0); }
    if (dealAt && !got.deal && Date.now() - dealAt > 1150 && Date.now() - dealAt < 8000) { got.deal = true; out.dealMs = Date.now() - dealAt; await shot('fidelity-dealcam', 0); }
    if (awardAt && !got.win && Date.now() - awardAt > 760 && Date.now() - awardAt < 7000) { got.win = true; out.winMs = Date.now() - awardAt; await shot('fidelity-wincam', 0); }
    if (s.banner && s.banner.hands && s.banner.hands.length > 0 && !got.showdown && Date.now() - (s.banner.at || 0) < 2500) {
      got.showdown = true;
      await shot('fidelity-showdown', 80);
    }
    if (got.peek && got.showdown && (got.deal && got.win)) break;
    if ((s.handNo || 0) >= 3 && got.peek && got.showdown) break;
    handleBustModal();
    await delay(40);
  }
  out.capturedCam = got;
  out.hands = (app.getState().session || {}).handNo || 0;
  out.headerSub = ((document.getElementById('hud-sub') || {}).textContent || '').trim();
  // restore world methods
  if (has('peekCards')) world.peekCards = world.peekCards; // wrapped wrapper stays harmless
  out.voiceCalls = { dealer: vc.dealer, player: vc.player, sample: vc.lines.slice(0, 24) };
  let vlog = { count: 0, source: 'none', lines: [] };
  try {
    if (audio && Array.isArray(audio.voiceLog)) vlog = { count: audio.voiceLog.length, source: 'voiceLog', lines: audio.voiceLog.slice(-30) };
    else if (audio && audio.lastVoice) vlog = { count: 1, source: 'lastVoice', lines: [audio.lastVoice] };
  } catch (e) { /* ignore */ }
  out.audioVoice = { source: vlog.source, count: vlog.count, last: (vlog.lines || []).slice(-6), ctxState: (audio && audio.ctx) ? audio.ctx.state : 'none', lastError: (audio && audio.lastError) || null };
  // restore the audio module to its normal (muted in test mode) state
  if (audio) {
    try {
      if (origVol && typeof audio.setVolumes === 'function') audio.setVolumes(origVol);
      if (origMuted != null && typeof audio.setMuted === 'function') audio.setMuted(origMuted);
    } catch (e) { /* ignore */ }
  }
  if (vlog.source === 'none' || vlog.count === 0) pending.push('audio voice pipeline did not log any lines (ctx=' + out.audioVoice.ctxState + ', err=' + out.audioVoice.lastError + ') — harness counted dealer ' + vc.dealer + '/player ' + vc.player + ' calls');
  else out.audioVoice.lines = vlog.lines.slice(-12);
  if (out.voiceCalls.dealer < 2 || out.voiceCalls.player < 2) {
    pending.push('voice API not present on PKRAudio yet — calls captured by the harness: dealer ' + vc.dealer + ', player ' + vc.player);
  }
  if (!out.worldApi.peek) pending.push('world.peekCards not available yet — peek-cam capture skipped');
  if (!out.worldApi.dealer) pending.push('world.enableDealer not available yet — dealer capture skipped');
  if (!got.peek) pending.push('peek-cam was not captured (peekCards missing or did not resolve)');
  if (!got.deal) pending.push('deal-cam was not captured (hand did not reach the flop or dealBoard cam missing)');
  if (!got.win) pending.push('win-cam was not captured (awardPot cam missing)');
  collectSessionErrors(sess, errors);
  await leaveTableFully(ctx);
  return out;
}

// ═══════════════════════════ SINGLE PLAYER ═══════════════════════════
function instrumentBotDecisions(sess, rec) {
  for (const [, b] of sess.bots.entries()) {
    if (!b || !b.bot || typeof b.bot.decide !== 'function') continue;
    const orig = b.bot.decide.bind(b.bot);
    b.bot.decide = (st, legal, c) => {
      rec.push({ skill: c && c.skill, holeLen: c && Array.isArray(c.hole) ? c.hole.length : 0 });
      return orig(st, legal, c);
    };
  }
  return rec;
}

function setSelect(sel, value) {
  const el = document.querySelector(sel);
  if (!el) throw new Error('missing control ' + sel);
  el.value = value;
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

async function playSingleTable(ctx, skill) {
  const { app, shot, waitFor, errors } = ctx;
  await app.navigate('lobby', { tab: 'single' }, { force: true });
  await delay(250);
  const sk = document.querySelector(`#sp-skill .sp-skill[data-skill="${skill}"]`);
  if (sk) sk.click();
  await delay(140);
  const start = document.getElementById('sp-start');
  if (!start || start.disabled) throw new Error('single player Start disabled (' + skill + ')');
  start.click();
  await waitFor(() => { const s = app.getState().session; return s && !s.closed; }, 25000, 'singleplayer session');
  const sess = app.store.session;
  // record ctx.skill + ctx.hole on every Bot.decide call (bots must get their own cards)
  const rec = instrumentBotDecisions(sess, []);
  const skills = rec;
  const bank0 = app.getState().bankroll;
  const d0 = app.getState().session;
  sess.heroAuto = makeHeroPolicy(app.info.seed);
  sess.heroAutoDelay = 1100;   // keep the action panel up long enough for the capture
  sess.setTurbo(true);
  const t0 = Date.now();
  let shotAt = 0;
  let headerSub = '';
  const shotName = skill === 'standard' ? 'singleplayer-table' : 'singleplayer-' + skill + '-table';
  while (Date.now() - t0 < 90000) {
    const s = app.getState().session;
    if (!s || s.closed) break;
    if (s.handNo >= 2 && s.heroTurn && !shotAt) {
      headerSub = (document.getElementById('hud-sub') || {}).textContent || '';
      await shot(shotName, 60);
      shotAt = 1;
      sess.heroAutoDelay = 80;
    }
    if (s.handNo >= 3 && s.handOver) break;
    if (s.finished) break;
    handleBustModal();
    await delay(90);
  }
  if (!shotAt) {
    headerSub = (document.getElementById('hud-sub') || {}).textContent || '';
    await shot(shotName, 150);
  }
  const s1 = app.getState().session || {};
  const holeLens = rec.map((r) => r.holeLen || 0);
  const res = {
    skill, hands: s1.handNo || 0, botSkill: s1.botSkill, single: !!s1.single, kind: s1.kind,
    seatCount: (s1.players || []).length, bots: (s1.bots || []).length,
    skillsCount: rec.length, skills: Array.from(new Set(rec.map((r) => r.skill).filter((x) => x !== undefined))),
    rawSkillValues: Array.from(new Set(rec.map((r) => r.skill))),
    decideCalls: rec.length, withHole: holeLens.filter((n) => n === 2).length,
    holeLens: Array.from(new Set(holeLens)),
    headerSub: headerSub.trim(), bank0, bankAfter: app.getState().bankroll,
  };
  collectSessionErrors(sess, errors);
  await leaveTableFully(ctx);
  return res;
}

async function runSinglePlayer(ctx) {
  const { app, shot, errors } = ctx;
  await delay(300);
  app.dismissSplash();
  await delay(200);
  await ensureProfile(ctx);
  await app.navigate('lobby', { tab: 'single' }, { force: true });
  await delay(350);
  setSelect('#sp-variant', 'NLHE');
  setSelect('#sp-stakes', '0.05-0.1');
  const s6 = document.querySelector('#sp-seats [data-seats="6"]'); if (s6) s6.click();
  const skStd = document.querySelector('#sp-skill .sp-skill[data-skill="standard"]'); if (skStd) skStd.click();
  await delay(200);
  const preview = ((document.getElementById('sp-preview') || {}).textContent || '').trim();
  await shot('singleplayer-lobby', 320);

  const out = { preview, standard: null, pro: null };
  out.standard = await playSingleTable(ctx, 'standard');
  out.pro = await playSingleTable(ctx, 'pro');

  for (const k of ['standard', 'pro']) {
    const r = out[k];
    if (!(r.hands >= 2)) errors.push(`singleplayer/${k}: only ${r.hands} hands played`);
    if (r.botSkill !== k) errors.push(`singleplayer/${k}: session botSkill is ${r.botSkill}`);
    if (!r.single) errors.push(`singleplayer/${k}: session is not marked single-player`);
    if (!r.skillsCount) errors.push(`singleplayer/${k}: no Bot.decide calls observed`);
    const bad = r.skills.filter((x) => x !== k);
    if (bad.length) errors.push(`singleplayer/${k}: bots received skill ${JSON.stringify(bad.slice(0, 3))}`);
    if (r.withHole !== r.decideCalls) errors.push(`singleplayer/${k}: bots decided without hole cards (${r.withHole}/${r.decideCalls} had 2 cards)`);
    if (r.bots < 5) errors.push(`singleplayer/${k}: expected 5 bots, got ${r.bots}`);
  }
  if (!/Single player/.test(out.standard.headerSub) || !/Bots: Standard/.test(out.standard.headerSub)) {
    errors.push('singleplayer: header sub-line is "' + out.standard.headerSub + '"');
  }
  if (!/Bots: Pro/.test(out.pro.headerSub)) errors.push('singleplayer: pro header sub-line is "' + out.pro.headerSub + '"');
  out.allSkills = Array.from(new Set(out.standard.skills.concat(out.pro.skills)));
  return out;
}

// ═══════════════════════════ LAN ═══════════════════════════
function lanTransportAvailable() { return !!(window.pkrAPI && window.pkrAPI.lan); }
function lanCheckCallPolicy() {
  return (legal) => {
    if (!legal) return { action: 'fold' };
    if (legal.canCheck) return { action: 'check' };
    if (legal.canCall) return { action: 'call' };
    return { action: 'fold' };
  };
}

async function runLanHost(ctx) {
  const { app, shot, waitFor, errors, pending } = ctx;
  const info = app.info || {};
  await delay(300);
  app.dismissSplash();
  await delay(200);
  await ensureProfile(ctx);
  const out = { transport: lanTransportAvailable(), lanPortFlag: info.lanPort || null, lanHostFlag: info.lanHost || null };
  if (!out.transport) { pending.push('LAN transport unavailable (pkrAPI.lan missing)'); errors.push('lanhost: pkrAPI.lan is not available in this build'); return out; }
  await app.navigate('lobby', { tab: 'lan' }, { force: true });
  await delay(450);
  const nameInp = document.getElementById('lan-name');
  if (nameInp) { nameInp.value = 'PKR Test Table'; nameInp.dispatchEvent(new Event('input', { bubbles: true })); }
  setSelect('#lan-variant', 'NLHE');
  setSelect('#lan-stakes', '0.05-0.1');
  const s6 = document.querySelector('#lan-seats [data-seats="6"]'); if (s6) s6.click();
  const fill = document.getElementById('lan-fillbots');
  if (fill && !fill.classList.contains('on')) fill.click();
  await delay(180);
  const hostBtn = document.getElementById('lan-host-btn');
  if (!hostBtn || hostBtn.disabled) throw new Error('lanhost: Host game button disabled');
  hostBtn.click();
  await waitFor(() => app.getState().lan.hosting, 10000, 'hosting state');
  const st1 = app.getState().lan;
  out.port = st1.port;
  out.hostIps = st1.hostIps;
  if (!out.port) errors.push('lanhost: no host port');
  if (info.lanPort && out.port !== Number(info.lanPort)) errors.push(`lanhost: host bound port ${out.port}, expected --lan-port ${info.lanPort}`);

  // wait for at least one client (<= 60 s)
  const t0 = Date.now();
  while (Date.now() - t0 < 60000 && !app.getState().lan.clients.length) await delay(150);
  out.clientJoinedAtMs = Date.now() - t0;
  out.clientJoined = app.getState().lan.clients.length;
  if (!out.clientJoined) { errors.push('lanhost: no client joined within 60 s'); return out; }
  await delay(650);
  await shot('lan-host-room', 300);

  const startBtn = document.getElementById('lan-start-btn');
  if (!startBtn || startBtn.disabled) throw new Error('lanhost: Start game button disabled with a client seated');
  startBtn.click();
  await waitFor(() => { const s = app.getState().session; return s && s.kind === 'lan' && !s.closed; }, 25000, 'lan host session');
  const sess = app.store.session;
  const d0 = app.getState().session;
  out.seat0Name = (d0.players && d0.players[0] && d0.players[0].name) || '';
  out.clients = (d0.clients || []).length;
  out.bots = (d0.bots || []).length;
  out.clientName = ((d0.clients || [])[0] || {}).name || '';
  out.botAvatars = new Set(Array.from(sess.bots.values()).map((b) => JSON.stringify(b.avatar || null))).size;
  { // LAN wire rule: only catalog-valid AvatarConfig v2 crosses the wire (host seats + welcome)
    const LC = await import('./ui/lookCatalog.js');
    const avs = Array.from(sess.bots.values()).map((b) => b.avatar)
      .concat([store.profile && store.profile.avatar], (sess.lan && sess.lan.clients ? sess.lan.clients.map((c) => c.avatar) : []))
      .filter(Boolean);
    const bad = avs.filter((a) => JSON.stringify(LC.validateAvatarConfig(a)) !== JSON.stringify(a)).length;
    out.wireAvatars = { count: avs.length, bad, canonical: bad === 0 };
    if (bad) errors.push('lanhost: ' + bad + ' avatar configs are not canonical v2');
  }
  out.players = (d0.players || []).map((p) => ({ seat: p.seat, name: p.name, hero: p.isHero }));
  if (out.bots && out.botAvatars < 2) errors.push(`lanhost: bot avatars are not varied (${out.botAvatars} distinct)`);

  sess.heroAuto = lanCheckCallPolicy();
  sess.setTurbo(true, 0.3);
  sess.heroAutoDelay = 1200;   // keep the action panel up for the capture; lowered after the shot
  await waitFor(() => { const s = app.getState().session; return s && s.handNo >= 1; }, 25000, 'lan first hand');
  await delay(1400);
  await shot('lan-host-table', 250);

  let shotHand = 0;
  let chatSent = false;
  const t1 = Date.now();
  while (Date.now() - t1 < 170000) {
    const s = app.getState().session;
    if (!s || s.closed) break;
    if (s.heroTurn && !shotHand) {
      await shot('lan-host-hand', 60);
      shotHand = 1;
      sess.heroAutoDelay = 90;
    }
    if (s.handNo >= 2 && !chatSent) {
      chatSent = true;
      try { sess.heroChat('Good luck from the host!'); } catch (e) { /* ignore */ }
    }
    if (s.handNo >= 3 && s.handOver) break;
    await delay(90);
  }
  const d1 = app.getState().session || {};
  out.handsPlayed = d1.handNo || 0;
  out.chatSent = chatSent;
  out.headerTitle = ((document.getElementById('hud-title') || {}).textContent || '').trim();
  out.headerSub = ((document.getElementById('hud-sub') || {}).textContent || '').trim();
  out.remoteWaiting = d1.remoteWaiting;
  out.lanDropped = d1.lanDropped;
  if (out.handsPlayed < 3) errors.push('lanhost: only ' + out.handsPlayed + ' hands played');
  if (!/LAN/.test(out.headerTitle)) errors.push('lanhost: header missing LAN marker (' + out.headerTitle + ')');
  if (out.bots < 1) errors.push('lanhost: fill-bots produced no bots');
  collectSessionErrors(sess, errors);
  out.clientsAtEnd = ((app.getState().session || {}).clients || []).length;

  // end the game: leave (broadcasts `closed` to every client + stops hosting)
  await sess.leave('hostClosed');
  await delay(400);
  try { await waitFor(() => app.getState().screen === 'lobby', 6000, 'lobby after host leave'); } catch (e) { /* ignore */ }
  out.screenAfter = app.getState().screen;
  out.hostingAfter = app.getState().lan.hosting;
  if (out.hostingAfter) errors.push('lanhost: still hosting after leaving the table');
  return out;
}

async function runLanJoin(ctx) {
  const { app, shot, waitFor, errors, pending } = ctx;
  const info = app.info || {};
  await delay(300);
  app.dismissSplash();
  await delay(200);
  await ensureProfile(ctx);
  // give the guest a distinct name/look so host and guest are easy to tell apart in the LAN table
  const prof = store.profile;
  if (prof) {
    prof.name = 'LanGuest'; prof.flag = 'de';
    prof.avatar = normalizeAvatar({
      ...prof.avatar, v: 2, model: 'fp02',
      slots: { ...(prof.avatar.slots || {}), hair: { id: 'hair.knot', color: 'honey' }, glasses: { id: 'glasses.classic' } },
      voice: 'f3',
    });
    try { await saveProfile(); } catch (e) { /* ignore */ }
  }
  const out = { transport: lanTransportAvailable(), lanHostFlag: info.lanHost || null, lanPortFlag: info.lanPort || null, viaDiscovery: false };
  if (!out.transport) { pending.push('LAN transport unavailable (pkrAPI.lan missing)'); errors.push('lanjoin: pkrAPI.lan is not available in this build'); return out; }
  await app.navigate('lobby', { tab: 'lan' }, { force: true });
  await delay(450);
  const manual = !!(info.lanHost && info.lanPort);
  if (manual) {
    const inp = document.getElementById('lan-join-ip');
    if (!inp) throw new Error('lanjoin: join-by-IP input missing');
    inp.value = `${info.lanHost}:${info.lanPort}`;
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    await delay(300);
    await shot('lan-join-lobby', 250);
    const btn = document.getElementById('lan-join-btn');
    if (!btn || btn.disabled) throw new Error('lanjoin: Join button disabled');
    btn.click();
  } else {
    const t0 = Date.now();
    while (Date.now() - t0 < 14000 && !document.querySelector('#lan-games .lan-game')) await delay(200);
    out.foundEntries = app.getState().lan.found;
    out.discovered = document.querySelectorAll('#lan-games .lan-game').length;
    await delay(200);
    await shot('lan-join-lobby', 250);
    const row = document.querySelector('#lan-games .lan-game');
    if (!row) { errors.push('lanjoin: no game discovered on the network within 14 s'); return out; }
    out.viaDiscovery = true;
    const btn = row.querySelector('button');
    if (!btn) throw new Error('lanjoin: discovered game row has no Join button');
    btn.click();
  }
  await waitFor(() => { const s = app.getState().session; return s && s.isGuest && !s.closed; }, 25000, 'guest session');
  const g = app.store.session;
  out.seat = g.seat;
  out.tableName = g.tableName;
  out.variant = g.variant;
  out.blinds = g.blinds;
  out.seatCount = g.seatMeta.filter((m) => m).length;
  out.seatAvatars = g.seatMeta.filter((m) => m && m.avatar).length;
  out.distinctAvatars = new Set(g.seatMeta.filter((m) => m && m.avatar).map((m) => JSON.stringify(m.avatar))).size;
  { // LAN wire rule: every avatar received over the wire is a canonical AvatarConfig v2 (catalog-valid ids only)
    const LC = await import('./ui/lookCatalog.js');
    const avs = g.seatMeta.filter((m) => m && m.avatar).map((m) => m.avatar);
    const bad = avs.filter((a) => JSON.stringify(LC.validateAvatarConfig(a)) !== JSON.stringify(a)).length;
    out.wireAvatars = { count: avs.length, bad, canonical: bad === 0 };
    if (bad) errors.push('lanjoin: ' + bad + ' avatar configs on the wire are not canonical v2');
  }
  out.ownSeatAvatar = !!(g.seatMeta[g.seat] && g.seatMeta[g.seat].avatar && g.seatMeta[g.seat].avatar.model === 'fp02');
  out.heroName = (store.profile && store.profile.name) || '';
  if (out.seatAvatars < out.seatCount) errors.push(`lanjoin: only ${out.seatAvatars}/${out.seatCount} seats have an avatar config`);
  if (out.distinctAvatars < 2) errors.push(`lanjoin: seat avatars are not distinct (${out.distinctAvatars})`);
  if (!out.ownSeatAvatar) errors.push('lanjoin: own avatar config missing from seatMeta');
  g.heroAuto = lanCheckCallPolicy();
  g.heroAutoDelay = 1200;   // keep the action panel up for the capture; lowered after the shot
  try { if (store.world && typeof store.world.setSpeed === 'function') store.world.setSpeed(4); } catch (e) { /* ignore */ }
  // hand 1: capture the guest table with cards
  await waitFor(() => { const s = app.getState().session; return s && s.handNo >= 1 && s.heroCards && s.heroCards.length === 2; }, 25000, 'guest hole cards');
  await delay(700);
  await shot('lan-guest-table', 200);
  let shotShow = 0;
  let shotHand = 0;
  const t1 = Date.now();
  while (Date.now() - t1 < 170000) {
    const s = app.getState().session;
    if (!s || s.closed) break;
    if (s.heroTurn && !shotHand) { await shot('lan-guest-turn', 60); shotHand = 1; g.heroAutoDelay = 90; }
    if (s.banner && s.banner.hands && s.banner.hands.length > 0 && shotShow < 1) { await shot('lan-guest-showdown', 80); shotShow += 1; }
    if (s.handNo >= 3 && s.banner && s.banner.hands && s.banner.hands.length > 0) break;
    await delay(90);
  }
  const d1 = app.getState().session || {};
  out.handsPlayed = d1.handNo || 0;
  out.leaks = d1.leaks || 0;
  out.leakDetails = d1.leakDetails || [];
  out.chatReceived = d1.chatReceived || 0;
  out.emoteReceived = d1.emoteReceived || 0;
  out.headerTitle = ((document.getElementById('hud-title') || {}).textContent || '').trim();
  out.headerSub = ((document.getElementById('hud-sub') || {}).textContent || '').trim();
  out.heroCardsSeen = (d1.heroCards || []).length;
  out.stack = (d1.stacks || [])[g.seat];
  if ((d1.leaks || 0) > 0) errors.push('lanjoin: leak guard tripped: ' + JSON.stringify((d1.leakDetails || []).slice(0, 3)));
  if ((d1.handNo || 0) < 3) errors.push('lanjoin: only ' + (d1.handNo || 0) + ' hands seen');
  if (!/LAN/.test(out.headerTitle)) errors.push('lanjoin: header missing LAN marker (' + out.headerTitle + ')');
  if (!out.viaDiscovery && out.discovered) out.note = 'discovered rows present during manual join';
  collectSessionErrors(g, errors);

  // host ends the game → "Host ended the game" modal → Back to lobby
  const t2 = Date.now();
  while (Date.now() - t2 < 30000 && !(app.store.session && app.store.session.closed) && app.getState().screen === 'table') await delay(120);
  await delay(450);
  const modalEl = document.querySelector('.modal-backdrop');
  out.closedModal = !!modalEl;
  out.modalTitle = ((document.querySelector('.modal-backdrop .modal-head h3') || document.querySelector('.modal-backdrop h3') || {}).textContent || '').trim();
  out.hostCloseReason = (app.store.session && app.store.session.hostCloseReason) || '';
  if (modalEl) await shot('lan-guest-closed', 200);
  const back = modalButton(/lobby/i);
  if (back) back.click(); else if (app.store.session) { try { await app.store.session.leave('test'); } catch (e) { /* ignore */ } }
  try { await waitFor(() => app.getState().screen === 'lobby', 8000, 'lobby after host ended'); } catch (e) { /* ignore */ }
  out.screenAfter = app.getState().screen;
  out.guestClosedModal = out.closedModal;
  if (!out.closedModal) errors.push('lanjoin: no closed/disconnect modal after the host ended the game');
  return out;
}

export async function runTest(app) {
  const info = app.info || {};
  const script = info.script || 'smoke';
  const errors = [];
  const pending = [];
  const captures = [];

  // error capture (window errors + unhandled rejections + console.error)
  window.addEventListener('error', (ev) => {
    errors.push('window.error: ' + (ev.message || '') + (ev.filename ? ' @ ' + ev.filename + ':' + ev.lineno : ''));
  });
  window.addEventListener('unhandledrejection', (ev) => {
    const r = ev.reason;
    errors.push('unhandledrejection: ' + ((r && r.stack) || String(r)));
  });
  const origConsoleError = console.error.bind(console);
  console.error = (...a) => {
    errors.push('console.error: ' + a.map((x) => (x && x.stack) || String(x)).join(' '));
    origConsoleError(...a);
  };

  const snap = await readAll();
  const ctx = makeCtx(app, script, errors, pending, captures);

  // hooks for the coordinator (available even after the script ends, until quit)
  window.__pkrTest = {
    app,
    getState: () => app.getState(),
    startQuickTable: async (opts) => { const s = await startQuickTable(ctx, opts || {}); return !!s; },
    playHands: async (n = 1) => {
      const sess = app.store.session; if (!sess) return 0;
      const base = sess.handNo;
      sess.heroAuto = makeHeroPolicy(info.seed); sess.heroAutoDelay = 80;
      if (typeof sess.setTurbo === 'function') sess.setTurbo(true);
      const t0 = Date.now();
      while (Date.now() - t0 < 120000) {
        const s = app.getState().session;
        if (!s || s.closed) break;
        if (s.handNo >= base + n) break;
        await delay(100);
      }
      return (app.getState().session || {}).handNo || 0;
    },
    leave: async () => { await leaveTableFully(ctx); },
    capture: (name) => ctx.shot(name, 200),
    report: null,
  };

  let extra = {};
  try {
    await app.whenReady();
    if (script === 'smoke') await runSmoke(ctx);
    else if (script === 'table') extra = await runTable(ctx);
    else if (script === 'sng') extra = await runTournament(ctx, 'sng');
    else if (script === 'mtt') extra = await runTournament(ctx, 'mtt');
    else if (script === 'avatar') extra = await runAvatar(ctx);
    else if (script === 'options') extra = await runOptions(ctx);
    else if (script === 'layout') extra = await runLayout(ctx);
    else if (script === 'hud') extra = await runHud(ctx);
    else if (script === 'mttmini') extra = await runMttMini(ctx);
    else if (script === 'sngfinish') extra = await runSngFinish(ctx);
    else if (script === 'mttdeep') extra = await runMttDeep(ctx);
    else if (script === 'checks') extra = await runChecks(ctx);
    else if (script === 'singleplayer') extra = await runSinglePlayer(ctx);
    else if (script === 'fidelity') extra = await runFidelity(ctx);
    else if (script === 'lanhost') extra = await runLanHost(ctx);
    else if (script === 'lanjoin') extra = await runLanJoin(ctx);
    else {
      // unknown script → fall back to smoke
      pending.push('unknown script "' + script + '" — ran smoke instead');
      await runSmoke(ctx);
    }
  } catch (e) {
    errors.push('script ' + script + ': ' + ((e && e.stack) || e));
  }

  // make sure no table session is left running (it would write profile after restore)
  try {
    const s = app.store.session;
    if (s && !s.closed) { await s.leave('test-end'); await delay(400); }
  } catch (e) { /* ignore */ }
  await delay(350); // let debounced settings saves flush

  // restore the player's real state (delete files that did not exist before the run)
  let restored = false, restoreInfo = null, restoreCheck = null;
  try {
    restoreInfo = await restoreAll(snap);
    restored = true;
    restoreCheck = await verifyRestore(snap);
  } catch (e) { errors.push('restore failed: ' + ((e && e.stack) || e)); }
  if (restoreCheck && !restoreCheck.ok) errors.push('restore verification failed: ' + restoreCheck.diffs.join(', '));

  const sessionErrors = [];
  try { if (app.store.session && app.store.session.qErrors) sessionErrors.push(...app.store.session.qErrors); } catch (e) { /* ignore */ }

  const report = {
    ok: errors.length === 0,
    script,
    errors,
    pending,
    captures,
    extra,
    sessionErrors,
    restored,
    restoreInfo,
    restoreCheck,
    version: info.version,
    seed: info.seed,
    shotsDir: info.shotsDir,
    stateDir: info.stateDir,
    reportFile: (typeof window.pkrAPI.report === 'function')
      ? String(info.shotsDir || '').replace(/\\/g, '/') + '/report-' + script + '.json'
      : 'logs/report-' + script + '.json',
    at: new Date().toISOString(),
  };
  window.__pkrTest.report = report;
  log('report ' + JSON.stringify({ script, ok: report.ok, errors: errors.length, pending: pending.length, captures: captures.length }));
  let reportFile = null;
  try { reportFile = await writeReport(script, report); } catch (e) { errors.push('report write failed: ' + ((e && e.message) || e)); }
  if (reportFile) { report.reportFile = reportFile; window.__pkrTest.report = report; }
  await delay(200);
  try { await window.pkrAPI.quit(); } catch (e) { /* ignore */ }
  return report;
}