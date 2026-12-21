// PKR — test-mode driver. Snapshots + restores the player's real state files around a run,
// records window errors, captures screenshots and writes logs/report-<script>.json.
import { store, createProfile, saveProfile, log, normalizeAvatar } from './store.js';
import { $, $$, delay, nextFrame, cardText } from './ui/widgets.js';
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

// ── MTT test helpers: deterministic deck, seat-sync probe (G6), elimination accounting (G5) ─────
// Card ids: rank = c >> 2 (0..12 = 2..A), suit = c & 3 (0=c 1=d 2=h 3=s) — same as engine/cards.js.
function mttCard(str) {
  const ranks = '23456789TJQKA', suits = 'cdhs';
  const r = ranks.indexOf(String(str[0]).toUpperCase());
  const s = suits.indexOf(String(str[1]).toLowerCase());
  if (r < 0 || s < 0) throw new Error('bad card ' + str);
  return r * 4 + s;
}
/**
 * Fisher-Yates inversion: an RNG that makes PokerTable.startHand() shuffle to the desired draw order.
 * `pops` = card ids in the order deck.pop() is called: hole round 1 (in deal order), hole round 2, then
 * flop x3, turn, river. Unused cards fill the rest of the deck.
 */
function mttShuffleRng(pops) {
  const used = new Set(pops);
  const rest = [];
  for (let c = 0; c < 52; c++) if (!used.has(c)) rest.push(c);
  const desired = rest.concat(pops.slice().reverse());   // pop() takes from the end
  const a = Array.from({ length: 52 }, (_, i) => i);
  const draws = [];
  for (let i = 51; i > 0; i--) {
    const p = a.indexOf(desired[i]);
    if (p < 0 || p > i) throw new Error('mttShuffleRng: impossible desired deck');
    draws.push([i, p]);
    const t = a[i]; a[i] = a[p]; a[p] = t;
  }
  let k = 0;
  const fb = mulberry32(0xC0FFEE);          // after the scripted shuffle: ordinary random suits (extra hands)
  return () => { if (k >= draws.length) return fb(); const [i, j] = draws[k++]; return (j + 0.5) / (i + 1); };
}

/** Per-seat view of the engine, the world (avatars / plates / stacks) and the HUD list. */
function mttSeatSyncSnap(app, sess) {
  const w = app.store.world || {};
  const tbl = w.table || {};
  const plates = tbl._platesData || [];
  const platesVis = (tbl.plates || []).map((p) => !!(p && p.sprite && p.sprite.visible));
  let eng = [];
  try { eng = sess.table.getState().seats || []; } catch (e) { eng = []; }
  const hudRows = (sess.hud && sess.hud.players) || [];
  const out = [];
  for (let i = 0; i < (sess.maxSeats || eng.length); i++) {
    const e = eng[i] || {};
    const ws = w.seats ? w.seats[i] : null;
    const p = plates[i] || {};
    const hr = hudRows[i] || {};
    const engineLive = !e.empty && e.out !== true && e.status !== 'out' && !!e.name;
    out.push({
      seat: i, engineName: e.name || '', engineStack: Number(e.stack) || 0, engineLive, status: e.status || '',
      worldName: ws ? String(ws.name || '') : null,
      worldStack: (w.stacks && w.stacks[i] != null) ? Number(w.stacks[i]) : null,
      avatar: !!(w.avatars && w.avatars[i]),
      plateName: String(p.name || ''), plateVisible: !!platesVis[i],
      hudName: hr.name || '', hudStack: hr.stack == null ? null : Number(hr.stack), hudOut: !!hr.out,
      hudLive: !!hr.name && hr.name !== 'Player' && !hr.out && hr.stack > 0,
    });
  }
  return out;
}

/** Problems between engine / world / HUD for one snapshot. `strict` also compares stack values;
 *  `ghosts` checks seats the engine already marked out (valid once the result presentation is done). */
function mttSeatSyncProblems(snap, strict, ghosts = true) {
  const bad = [];
  for (const s of snap) {
    if (s.engineLive) {
      if (s.worldName !== s.engineName) bad.push(`seat ${s.seat}: world "${s.worldName}" != engine "${s.engineName}"`);
      if (!s.avatar) bad.push(`seat ${s.seat}: no avatar for ${s.engineName}`);
      // NB: the world hides a seat's nameplate on purpose while it acts / shows cards (_dynPlate) and the
      // hero's own 3D plate is always hidden, so only the plate DATA is compared here.
      if (s.seat !== 0 && s.plateName !== s.engineName) bad.push(`seat ${s.seat}: plate "${s.plateName}" != engine "${s.engineName}"`);
      if (s.hudName !== s.engineName) bad.push(`seat ${s.seat}: HUD "${s.hudName}" != engine "${s.engineName}"`);
      if (strict) {
        if (s.worldStack != null && Math.abs(s.worldStack - s.engineStack) > 1) bad.push(`seat ${s.seat}: world stack ${s.worldStack} != engine ${s.engineStack}`);
        if (s.hudStack != null && Math.abs(s.hudStack - s.engineStack) > 1) bad.push(`seat ${s.seat}: HUD stack ${s.hudStack} != engine ${s.engineStack}`);
      }
    } else if (s.seat !== 0 && ghosts) {   // seat 0 = the hero's own seat (avatar stays for the finish modal)
      if (s.avatar) bad.push(`seat ${s.seat}: ghost avatar for eliminated/empty seat`);
      if (s.plateVisible && s.plateName) bad.push(`seat ${s.seat}: ghost nameplate "${s.plateName}" for eliminated seat`);
      if (s.hudLive) bad.push(`seat ${s.seat}: HUD list shows "${s.hudName}" live although the engine seat is out`);
    }
  }
  return bad;
}

/** Elimination accounting from the session debug state + chat lines. */
function mttElimAudit(sess, sysLines, entrants) {
  const dbg = sess.getDebugState ? sess.getDebugState() : {};
  const elims = (dbg.eliminations || []).slice();
  const lines = (sysLines || []).filter((l) => !/^You finished/.test(l) && / finished \d+(st|nd|rd|th)/.test(l));
  const botElims = elims.filter((e) => !(e.origin === 'local' && e.seat === 0));
  const places = elims.map((e) => e.place);
  const uniq = new Set(places);
  let descending = true;
  for (let i = 1; i < places.length; i++) if (places[i] >= places[i - 1]) descending = false;
  const firstOk = elims.length ? elims[0].place === entrants : true;
  const bad = [];
  if (lines.length !== botElims.length) bad.push(`${lines.length} finish chat lines for ${botElims.length} bot eliminations`);
  if (uniq.size !== places.length) bad.push('duplicate finish places');
  if (!descending) bad.push('finish places not in descending order: ' + places.slice(0, 8).join(','));
  if (!firstOk) bad.push(`first elimination place ${elims.length ? elims[0].place : '-'} != ${entrants}`);
  for (const e of elims) {
    if (!e.name) bad.push('elimination without identity');
    if (e.origin !== 'local' && e.origin !== 'outside') bad.push('elimination without origin: ' + e.origin);
    if (typeof e.prize !== 'number' || e.prize < 0) bad.push('elimination without prize: ' + e.name);
  }
  return { elims, lines, bad, places, dbg };
}

/** Save/restore the world seats for the deterministic video hands (harness only). */
function mttPuts(sess, patches) {
  // patches: [{ seat, stack }] — adjust the engine seat stacks + the field model together
  for (const p of patches) {
    try {
      sess.table.seats[p.seat].stack = p.stack;
      if (p.name) sess.table.seats[p.seat].name = p.name;
      if (sess.mttFieldModel && sess.mttFieldModel.localAt(p.seat)) {
        const rec = sess.mttFieldModel.localAt(p.seat);
        rec.stack = p.stack; if (p.name) rec.name = p.name;
      }
      if (p.name) { sess.seatNames[p.seat] = p.name; }
    } catch (e) { /* ignore */ }
  }
  try { if (typeof store.world.setStacks === 'function') store.world.setStacks(sess.table.getState().seats.map((s) => (s && s.empty !== true ? s.stack : null))); } catch (e) { /* ignore */ }
  try { sess.hud.setPlayers(sess.playerRows(-1)); sess.updateHeroPanel(); } catch (e) { /* ignore */ }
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

  // self-update row: defer toggle persists, status line reacts, Check now reports (no network in test mode)
  const updateOut = {};
  const defer = document.getElementById('opt-defer');
  if (defer) {
    defer.click();
    await delay(350);
    let sd = null;
    try { sd = JSON.parse(await window.pkrAPI.read('config/settings.json')); } catch (e) {}
    updateOut.deferSaved = !!(sd && sd.deferUpdates === true);
    if (!updateOut.deferSaved) errors.push('deferUpdates not persisted');
    const stEl = document.getElementById('opt-update-status');
    updateOut.statusWhenDeferred = stEl ? stEl.textContent : null;
    if (updateOut.statusWhenDeferred !== 'deferred') errors.push('update status not deferred after toggle: ' + updateOut.statusWhenDeferred);
    defer.click();
    await delay(350);
    let sd2 = null;
    try { sd2 = JSON.parse(await window.pkrAPI.read('config/settings.json')); } catch (e) {}
    updateOut.deferCleared = !!(sd2 && sd2.deferUpdates === false);
    if (!updateOut.deferCleared) errors.push('deferUpdates not cleared');
  } else {
    errors.push('opt-defer toggle missing');
  }
  const checkBtn = document.getElementById('opt-check-now');
  if (checkBtn) {
    checkBtn.click();
    await delay(500);
    const stEl2 = document.getElementById('opt-update-status');
    updateOut.statusAfterCheck = stEl2 ? stEl2.textContent : null;
    if (updateOut.statusAfterCheck !== 'off') errors.push('check now in test mode should report off, got ' + updateOut.statusAfterCheck);
    updateOut.checkButtonText = checkBtn.textContent;
  } else {
    errors.push('opt-check-now button missing');
  }
  await shot('options-update-row', 250);
  return { settings: s, update: updateOut };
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

/** Small MTT (16 entrants) to exercise refills / final table / finish modal quickly.
 *  G6: verifies engine↔world↔HUD seat synchronisation after every seat change WITHOUT a manual
 *  world rebuild; G5: checks the elimination places / announcements. */
async function runMttMini(ctx) {
  const { app, shot, waitFor, pending, errors } = ctx;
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
  sess.heroAuto = makeSurvivalHeroPolicy();
  sess.heroAutoDelay = 40;
  sess.setFastForward(0.02, 3);
  sess.clockPerHand = (entry.levelSecs || 180) / 2;   // harness clock: one level every two hands (production ladder)
  const sysLines = [];
  { const origChat = sess.hud.chatLine.bind(sess.hud); sess.hud.chatLine = (kind, who, text) => { if (kind === 'sys') sysLines.push(String(text)); return origChat(kind, who, text); }; }
  const sync = { samples: 0, problems: [], refills: [], identities: [] };
  let lastSig = '';
  let lastRefills = 0;
  let capRefill = 0;
  const audit = (force, mode = 'poll') => {
    let handOver = false;
    try { handOver = !!sess.table.getState().handOver; } catch (e) { handOver = false; }
    const snap = mttSeatSyncSnap(app, sess);
    const sig = snap.map((x) => `${x.seat}:${x.engineName}:${x.engineLive ? 1 : 0}:${x.hudName}:${x.worldName}:${x.avatar ? 1 : 0}:${x.plateVisible ? 1 : 0}`).join('|');
    sync.samples += 1;
    const quiet = !sess.pumping && sess.q.length === 0;
    // mid-hand the engine can already be out while the result is still being presented → ghost checks
    // only after onHandEnd resolved ('after') or when the session is completely idle ('poll' + quiet)
    const ghosts = mode === 'after' || quiet;
    const strict = mode === 'after' || (handOver && quiet);
    const probs = mttSeatSyncProblems(snap, strict, ghosts);
    if (probs.length) {
      const key = probs.join(' ; ');
      if (!sync.problems.some((p) => p.key === key)) sync.problems.push({ key, at: `h${sess.handNo}`, refills: sess.refills, list: probs.slice(0, 6) });
    }
    if (force || sig !== lastSig) {
      lastSig = sig;
      if (force) sync.identities.push({ at: `h${sess.handNo}`, refills: sess.refills, seats: snap.map((x) => `${x.seat}:${x.engineName}${x.engineLive ? '=' + x.engineStack : '(out)'}`).join(' ') });
    }
  };
  { // G6: the moment the hand's result presentation is done (onHandEnd resolved → afterHand → sync) is the
    // authoritative check that eliminated avatars / nameplates and HUD rows are gone before the next hand
    const origEnd = sess.handlers.handEnd;
    sync.afterHand = 0;
    sess.handlers.handEnd = async (p, s, pre) => { const r = await origEnd(p, s, pre); sync.afterHand += 1; audit(false, 'after'); return r; };
  }
  const t0 = Date.now();
  while (Date.now() - t0 < 170000) {
    const s = app.getState().session;
    if (!s || s.closed) break;
    audit(false);
    if (s.refills !== lastRefills) {
      lastRefills = s.refills;
      await delay(160);
      audit(true, 'after');
      sync.refills.push({ at: `h${s.handNo}`, refills: s.refills, mttRemaining: s.mttRemaining });
      if (capRefill === 0) { capRefill = 1; await shot('mttmini-refill', 80); }
    }
    if (s.finished) break;
    await delay(100);
  }
  audit(true);
  let st = app.getState().session || {};
  if (st.finished) { await shot('mttmini-finished', 320); st = app.getState().session || st; }
  const ea = mttElimAudit(sess, sysLines, entry.entrants);
  for (const b of ea.bad) errors.push('mttmini elim: ' + b);
  for (const p of sync.problems) errors.push(`mttmini seat sync (${p.at}): ${p.key}`);
  if (!sync.refills.length) errors.push('mttmini: no refill / seat change was observed');
  if (!st.finished) errors.push('mttmini: tournament did not finish in budget');
  const heroElim = ea.elims.find((e) => e.origin === 'local' && e.seat === 0);
  if (heroElim && st.place && heroElim.place !== st.place) errors.push(`mttmini: hero place ${st.place} != elimination record ${heroElim.place}`);
  const out = {
    handsPlayed: st.handNo || 0, place: st.place || null, mttRemaining: st.mttRemaining, finished: !!st.finished,
    bankroll: app.getState().bankroll, refillCaptured: capRefill, refills: st.refills || 0,
    outsiderBusts: st.outsiderBusts || 0, finalTable: !!st.finalTable, eliminations: ea.elims.length, places: ea.places.slice(0, 20),
    seatSync: { samples: sync.samples, afterHand: sync.afterHand || 0, problems: sync.problems.slice(0, 4), refills: sync.refills.slice(0, 6), identities: sync.identities.slice(0, 8) },
  };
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
  const sync = { samples: 0, problems: [], final: null };
  const auditSync = (forceFinal, mode = 'poll') => {
    const snap = mttSeatSyncSnap(app, sess);
    sync.samples += 1;
    const quiet = !sess.pumping && sess.q.length === 0;
    const ghosts = mode === 'after' || quiet;
    const strict = mode === 'after' || (quiet && (() => { try { return !!sess.table.getState().handOver; } catch (e) { return false; } })());
    const probs = mttSeatSyncProblems(snap, strict, ghosts);
    for (const pr of probs) {
      const key = pr + (strict ? ' [strict]' : '');
      if (!sync.problems.some((x) => x.key === key)) sync.problems.push({ key, at: `h${sess.handNo}`, refills: sess.refills });
    }
    if (forceFinal) sync.final = snap.map((x) => `${x.seat}:${x.engineName}${x.engineLive ? '=' + x.engineStack : '(out)'};world=${x.worldName};hud=${x.hudName};av=${x.avatar ? 1 : 0};plate=${x.plateVisible ? 1 : 0}`);
  };
  { // G6: after every hand's result presentation the eliminated seats must be clean (no ghost avatar/plate/row)
    const origEnd = sess.handlers.handEnd;
    sess.handlers.handEnd = async (p, s, pre) => { const r = await origEnd(p, s, pre); sync.afterHand = (sync.afterHand || 0) + 1; auditSync(false, 'after'); return r; };
  }
  const t0 = Date.now();
  while (Date.now() - t0 < 270000) {
    const s = app.getState().session;
    if (!s || s.closed) break;
    if (s.handNo !== lastHand) { lastHand = s.handNo; handTimes.push(Date.now() - t0); }
    if (s.handNo > maxHands) maxHands = s.handNo;
    auditSync(false);
    if (s.finalTable && capFinal === 0) {
      capFinal = 1;
      // G6: NO manual world rebuild — the product itself must sync engine↔world↔HUD after every
      // bust/refill. Verify at the final-table moment and capture the table as it really is.
      sess.wTimeout = 1600; sess.paceScale = 0.4;
      await delay(120);
      auditSync(true);
      await shot('mtt-final-table', 260);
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
  // G5: every elimination (external AND local bot) is processed once with identity / place / prize / origin
  const ea = mttElimAudit(sess, sysLines, ENTRANTS);
  out.elimMessages = ea.lines;
  out.eliminations = ea.elims.length;
  out.places = ea.places.slice(0, 30);
  out.elimBad = ea.bad;
  out.joinMessages = sysLines.filter((l) => / joins the table\./.test(l));
  out.finalLine = sysLines.find((l) => /^Final table!/.test(l)) || null;
  out.sysTail = sysLines.slice(-5);
  out.seatSync = { samples: sync.samples, problems: sync.problems.slice(0, 6), final: sync.final };
  for (const b of ea.bad) errors.push('mttdeep elim: ' + b);
  for (const pr of sync.problems) errors.push(`mttdeep seat sync (${pr.at}): ${pr.key}`);
  if (out.joinMessages.length !== out.refills) errors.push(`mttdeep: ${out.joinMessages.length} join messages for ${out.refills} refills`);
  if (out.outsiderBusts === 0) errors.push('mttdeep: no outsider eliminations happened');
  if (out.refills === 0) errors.push('mttdeep: hero table was never refilled');
  if (!out.finalTable) errors.push('mttdeep: final table was not reached within ' + out.hands + ' hands');
  if (out.finalTable && !sync.final) errors.push('mttdeep: no final-table seat snapshot was taken');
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
  const heroElim = ea.elims.find((e) => e.origin === 'local' && e.seat === 0);
  out.heroElimPlace = heroElim ? heroElim.place : null;
  if (heroElim && heroElim.place !== out.place) errors.push(`mttdeep: hero place ${out.place} != elimination record ${heroElim.place}`);
  if (!heroElim && out.place !== 1) errors.push(`mttdeep: hero finished ${out.place} without an elimination record`);
  if (heroElim && Math.abs(heroElim.prize - out.prizeExpected) > 0.005) errors.push(`mttdeep: hero elimination prize ${heroElim.prize} != ${out.prizeExpected}`);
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


// ═════════════════════════════════════════════════════════════════════════════
// 'mttvideo' — Astra gap report §7 scenarios A–D against the real product (Electron, real world +
// HUD + session). Deterministic decks via a Fisher-Yates inversion RNG so the video hands replay
// exactly: A preflop all-in (10♦A♠ vs A♣3♣, pot 183,768), B royal flush (507,384 incl. 12.5K/25K,
// ante 2.5K), C level change during a hand + win without showdown (75,000 → 554,884), D elimination
// / refill + final table without any manual world rebuild.
// ═════════════════════════════════════════════════════════════════════════════
function mttVideoEntry(o) {
  return {
    id: 'mtt-video-' + (o.tag || 'x'), name: o.name || 'Video Test', variant: 'NLHE', variantName: "No Limit Hold'em",
    buyIn: 0, entrants: o.entrants, seats: o.seats, startStack: o.startStack, levelSecs: o.levelSecs || 300,
    blindSchedule: o.blindSchedule, structure: o.structure || 'normal', breakEveryLevels: o.breakEveryLevels || 0,
    breakSecs: o.breakSecs || 300, breakSkip: o.breakSkip !== false, prizePool: 0, status: 'Test',
  };
}

async function mttVideoStart(ctx, entry) {
  const { app, waitFor } = ctx;
  if (app.store.session && !app.store.session.closed) { try { await app.store.session.leave('switch'); } catch (e) { /* ignore */ } await delay(150); }
  await app.enterTable({ kind: 'mtt', entry });
  await waitFor(() => { const s = app.getState().session; return s && !s.closed; }, 25000, 'mttvideo session');
  const sess = app.store.session;
  sess.setTurbo(true);
  sess.botThinkScale = 0.02;
  clearTimeout(sess.nextHandTimer);
  await delay(250);
  return sess;
}

async function mttVideoWaitHand(ctx, sess, label = 'hand done') {
  await ctx.waitFor(() => { let ov = false; try { ov = sess.table.getState().handOver; } catch (e) { ov = false; } return ov && !sess.pumping && sess.q.length === 0; }, 12000, label);
  clearTimeout(sess.nextHandTimer);
}

async function runMttVideo(ctx) {
  const { app, shot, waitFor, errors } = ctx;
  app.dismissSplash();
  await delay(200);
  await ensureProfile(ctx);
  const ec = await app.engineCheck();
  if (!ec.ok || !ec.tournament) { errors.push('mttvideo: engine/tournament not available'); return {}; }
  const out = { A: {}, B: {}, C: {}, D: {} };
  const base = findMtt('mtt-1');
  const sysOf = (sess) => { const lines = []; const o = sess.hud.chatLine.bind(sess.hud); sess.hud.chatLine = (k, w, t) => { if (k === 'sys') lines.push(String(t)); return o(k, w, t); }; return lines; };

  // ── Scenario A: preflop all-in — 10♦A♠ vs A♣3♣, board J♣ J♠ 3♥ 6♦ 8♦, pot 183,768 ───────────
  try {
    const entry = mttVideoEntry({ tag: 'A', name: 'Video A', entrants: 5, seats: 5, startStack: 91884, levelSecs: 300,
      blindSchedule: [{ level: 1, sb: 1, bb: 2, ante: 0, secs: 300 }] });
    const sess = await mttVideoStart(ctx, entry);
    const sysLines = sysOf(sess);
    mttPuts(sess, [{ seat: 0, stack: 300000 }, { seat: 1, stack: 91884 }, { seat: 2, stack: 91884 }, { seat: 3, stack: 300000 }, { seat: 4, stack: 300000 }]);
    const w = app.store.world;
    const rec = hr2Recorder(w); rec.install(); rec.on = true;
    const pops = [mttCard('Td'), mttCard('Ac'), mttCard('2c'), mttCard('7d'), mttCard('9h'),
      mttCard('As'), mttCard('3c'), mttCard('2d'), mttCard('7h'), mttCard('9s'),
      mttCard('Jc'), mttCard('Js'), mttCard('3h'), mttCard('6d'), mttCard('8d')];
    sess.table.rng = mttShuffleRng(pops);
    // bots: seat 3/4 fold, seat 1 (SB) shoves, seat 2 (BB) calls all-in; hero (button, first after 3/4) folds
    sess.bots.get(1).bot.decide = (st, legal) => (legal.canRaise ? { action: 'raise', amount: legal.maxRaiseTo } : legal.canCall ? { action: 'call' } : { action: 'fold' });
    sess.bots.get(2).bot.decide = (st, legal) => (legal.canCall ? { action: 'call' } : { action: 'fold' });
    for (const s of [3, 4]) sess.bots.get(s).bot.decide = () => ({ action: 'fold' });
    sess.heroAuto = () => ({ action: 'fold' });
    sess.heroAutoDelay = 30;
    let revealInfo = null, showdownInfo = null;
    const origReveal = sess.handlers.reveal;
    sess.handlers.reveal = async (p, s, pre) => {
      const r = await origReveal(p, s, pre);
      revealInfo = { publicReveals: (sess.publicReveals || []).length, board: (sess.board || []).length, banners: (sess.lastBanner ? 1 : 0), field: sess.mttFieldModel ? sess.mttFieldModel.totalRemaining() : null, seats: (p.seats || []).map((x) => `${x.seat}:${(x.cards || []).length}`), payloadKeys: Object.keys(p || {}).sort(), seatKeys: Object.keys((p.seats && p.seats[0]) || {}).sort() };
      await shot('mttvideo-A-reveal', 120);
      return r;
    };
    const origSd = sess.handlers.showdown;
    sess.handlers.showdown = async (p, s, pre) => { const r = await origSd(p, s, pre); showdownInfo = { reveals: (sess.reveals || []).map((x) => `${x.seat}:${x.handName}`), banners: sess.lastBanner ? sess.lastBanner.text : null }; await shot('mttvideo-A-showdown', 80); return r; };
    sess.startNextHand();
    await mttVideoWaitHand(ctx, sess, 'A hand done');
    rec.on = false; rec.uninstall();
    const st = sess.table.getState();
    const ops = rec.ops.slice();
    const iReveal = ops.findIndex((o) => o.m === 'revealHole');
    const iFlop = ops.findIndex((o) => o.m === 'dealBoard' && Array.isArray(o.args[0]) && o.args[0].length === 3);
    const iAward = ops.findIndex((o) => o.m === 'awardPot');
    const revealsBeforeFlop = ops.slice(0, iFlop < 0 ? ops.length : iFlop).filter((o) => o.m === 'revealHole').map((o) => o.args[0]).sort();
    await shot('mttvideo-A-result', 260);
    out.A = {
      winInfo: w.winInfo, revealInfo, showdownInfo, revealsBeforeFlop, iReveal, iFlop, iAward,
      finalStacks: st.seats.map((x) => x.stack), payouts: (ops.filter((o) => o.m === 'awardPot').map((o) => o.args)),
      chatTail: sysLines.slice(-8), banner: sess.lastBanner ? sess.lastBanner.text : null,
    };
    if (!(w.winInfo && Math.round(w.winInfo.amount * 100) === 18376800)) errors.push(`mttvideo A: payout ${w.winInfo && w.winInfo.amount} != 183,768`);
    if (!(w.winInfo && w.winInfo.winners && w.winInfo.winners.length === 1 && w.winInfo.winners[0] === 2)) errors.push(`mttvideo A: winner ${w.winInfo && w.winInfo.winners} != seat 2 (A♣3♣)`);
    if (st.seats[2].stack !== 183768) errors.push(`mttvideo A: winner stack ${st.seats[2].stack} != 183,768`);
    if (st.seats[1].stack !== 0) errors.push(`mttvideo A: loser stack ${st.seats[1].stack} != 0`);
    if (!(revealInfo && revealInfo.board === 0)) errors.push('mttvideo A: cards were not public before the flop');
    if (!(revealInfo && revealInfo.seats.length === 2)) errors.push('mttvideo A: reveal payload must carry the two live hands');
    if (!(revealInfo && revealInfo.publicReveals === 2)) errors.push('mttvideo A: publicReveals not set on reveal');
    if (!(revealInfo && revealInfo.field === 5)) errors.push(`mttvideo A: all-in player dropped from the field during the hand (${revealInfo && revealInfo.field})`);
    if (!(iFlop >= 0 && iAward > iFlop)) errors.push('mttvideo A: payout not after the board');
    if (revealsBeforeFlop.length !== 2) errors.push(`mttvideo A: ${revealsBeforeFlop.length} revealHole calls before the flop, expected 2 (${revealsBeforeFlop})`);
    if (!/wins 183,768/.test(String(sess.lastBanner && sess.lastBanner.text))) errors.push(`mttvideo A: banner "${sess.lastBanner && sess.lastBanner.text}"`);
    if (!(showdownInfo && showdownInfo.reveals.some((x) => /Two Pair/i.test(x)))) errors.push(`mttvideo A: showdown hand name missing (${showdownInfo && showdownInfo.reveals})`);
    collectSessionErrors(sess, ctx.errors);
    await leaveTableFully(ctx);
    await delay(250);
  } catch (e) { errors.push('mttvideo A: ' + ((e && e.stack) || e)); }

  // ── Scenario B: royal flush — hero 240,692 → 507,384, opp 1,251,698 → 1,011,006 ──────────────
  try {
    const schedB = [{ level: 29, sb: 10000, bb: 20000, ante: 2000, secs: 300 }, { level: 30, sb: 12500, bb: 25000, ante: 2500, secs: 300 }];
    const entry = mttVideoEntry({ tag: 'B', name: 'Video B', entrants: 5, seats: 5, startStack: 300000, levelSecs: 300, blindSchedule: schedB });
    const sess = await mttVideoStart(ctx, entry);
    const sysLines = sysOf(sess);
    mttPuts(sess, [{ seat: 0, stack: 240692 }, { seat: 1, stack: 1251698 }, { seat: 2, stack: 181768 }, { seat: 3, stack: 134948 }, { seat: 4, stack: 64894 }]);
    const w = app.store.world;
    const rec = hr2Recorder(w); rec.install(); rec.on = true;
    const pops = [mttCard('3c'), mttCard('2c'), mttCard('5d'), mttCard('6h'), mttCard('Ts'),
      mttCard('Kd'), mttCard('2d'), mttCard('5h'), mttCard('6s'), mttCard('As'),
      mttCard('4s'), mttCard('Ks'), mttCard('3h'), mttCard('Js'), mttCard('Qs')];
    sess.table.rng = mttShuffleRng(pops);
    for (const s of [2, 3, 4]) sess.bots.get(s).bot.decide = () => ({ action: 'fold' });
    // opponent (seat 1, SB): calls preflop, check-calls flop, checks turn, bets 110,000 on the river, calls the all-in
    sess.bots.get(1).bot.decide = (st, legal) => {
      const street = (st && st.street) || '';
      if (street === 'preflop') return legal.canCall ? { action: 'call' } : { action: legal.canCheck ? 'check' : 'fold' };
      if (street === 'flop') return legal.canCheck ? { action: 'check' } : legal.canCall ? { action: 'call' } : { action: 'fold' };
      if (street === 'turn') return { action: 'check' };
      if (street === 'river') {
        if (legal.canRaise && !(Number(st.currentBet) > 0)) return { action: 'raise', amount: 110000 };
        return legal.canCall ? { action: 'call' } : { action: 'check' };
      }
      return { action: legal.canCheck ? 'check' : 'fold' };
    };
    sess.heroAuto = (legal, st) => {
      const street = (st && st.street) || '';
      if (street === 'preflop') return legal.canRaise ? { action: 'raise', amount: 40000 } : { action: legal.canCheck ? 'check' : 'fold' };
      if (street === 'flop') return legal.canRaise ? { action: 'raise', amount: 55000 } : { action: legal.canCheck ? 'check' : 'fold' };
      if (street === 'turn') return { action: legal.canCheck ? 'check' : 'fold' };
      if (street === 'river') return legal.canRaise ? { action: 'raise', amount: Number(legal.maxRaiseTo) } : { action: legal.canCall ? 'call' : 'check' };
      return { action: legal.canCheck ? 'check' : 'fold' };
    };
    sess.heroAutoDelay = 30;
    const shown = [];
    const snapHud = (at) => shown.push({ at, label: sess.hud.hero && sess.hud.hero.seatLabel, row: sess.hud.players && sess.hud.players[0] ? sess.hud.players[0].stack : null, result: sess.lastBanner ? sess.lastBanner.text : null });
    for (const ev of ['turn', 'acted', 'street', 'reveal', 'showdown']) {
      const orig = sess.handlers[ev];
      sess.handlers[ev] = async (p, s, pre) => { const r = await orig(p, s, pre); snapHud(ev); if (ev === 'street' && s && s.street === 'turn' && !out.B._shotTurn) { out.B._shotTurn = 1; await shot('mttvideo-B-turn', 80); } if (ev === 'showdown') await shot('mttvideo-B-showdown', 90); return r; };
    }
    sess.startNextHand();
    await mttVideoWaitHand(ctx, sess, 'B hand done');
    rec.on = false; rec.uninstall();
    const st = sess.table.getState();
    const ops = rec.ops.slice();
    const avg = ops.filter((o) => o.m === 'awardPot').map((o) => o.args[1] || o.args[0]);
    const any97500 = ops.some((o) => o.m === 'awardPot' && Array.isArray(o.args[1]) && o.args[1].some((v) => Math.abs(Number(v) - 97500) < 1));
    await shot('mttvideo-B-result', 300);
    const beforeEnd = shown.filter((x) => !x.result);
    out.B = {
      winInfo: w.winInfo, finalStacks: st.seats.map((x) => x.stack), banner: sess.lastBanner ? sess.lastBanner.text : null,
      heroCards: (sess.lastHand && sess.lastHand.heroCards || []).map(cardText), showdownHands: (sess.reveals || []).map((r) => `${r.seat}:${r.handName}`),
      awards: avg, any97500, labelsBeforeEnd: beforeEnd.map((x) => `${x.at}:${x.row}`), labelAfter: sess.hud.hero && sess.hud.hero.seatLabel,
      chatTail: sysLines.slice(-10),
    };
    if (!(w.winInfo && Math.round(w.winInfo.amount * 100) === 50738400)) errors.push(`mttvideo B: payout ${w.winInfo && w.winInfo.amount} != 507,384`);
    if (!(w.winInfo && w.winInfo.winners && w.winInfo.winners.length === 1 && w.winInfo.winners[0] === 0)) errors.push(`mttvideo B: winner ${w.winInfo && w.winInfo.winners} != hero`);
    if (st.seats[0].stack !== 507384) errors.push(`mttvideo B: hero final stack ${st.seats[0].stack} != 507,384`);
    if (st.seats[1].stack !== 1011006) errors.push(`mttvideo B: opponent final stack ${st.seats[1].stack} != 1,011,006`);
    if (any97500) errors.push('mttvideo B: a 97,500 payout animation happened (old ante+blinds bug)');
    if (avg.length !== 1) errors.push(`mttvideo B: ${avg.length} awardPot calls, expected 1`);
    if (!(sess.reveals || []).some((r) => r.seat === 0 && /royal/i.test(r.handName))) errors.push(`mttvideo B: hero hand name "${(sess.reveals || []).map((r) => r.handName)}" is not a royal flush`);
    if (!/You win 507,384/.test(String(sess.lastBanner && sess.lastBanner.text))) errors.push(`mttvideo B: banner "${sess.lastBanner && sess.lastBanner.text}"`);
    for (const x of beforeEnd) {
      if (String(x.label).includes('507,384') || x.row === 507384) errors.push(`mttvideo B: final stack 507,384 was visible before handEnd (${x.at}: ${x.label})`);
    }
    if (!beforeEnd.length) errors.push('mttvideo B: no HUD snapshots were taken before handEnd');
    collectSessionErrors(sess, ctx.errors);
    await leaveTableFully(ctx);
    await delay(250);
  } catch (e) { errors.push('mttvideo B: ' + ((e && e.stack) || e)); }

  // ── Scenario C: level change during a hand + win without showdown (75,000 → 554,884) ─────────
  try {
    // video level 30 in force (12.5K/25K +2.5K): raise to 50,000, four folds → 75,000, hero 554,884.
    // The clock passes into level 31 while the hero is still to act → "Pending (31)".
    const schedC = [{ level: 30, sb: 12500, bb: 25000, ante: 2500, secs: 300 }, { level: 31, sb: 15000, bb: 30000, ante: 3000, secs: 300 }];
    const entry = mttVideoEntry({ tag: 'C', name: 'Video C', entrants: 5, seats: 5, startStack: 500000, levelSecs: 300, blindSchedule: schedC });
    const sess = await mttVideoStart(ctx, entry);
    const sysLines = sysOf(sess);
    mttPuts(sess, [{ seat: 0, stack: 507384 }, { seat: 1, stack: 500000 }, { seat: 2, stack: 500000 }, { seat: 3, stack: 500000 }, { seat: 4, stack: 500000 }]);
    const w = app.store.world;
    const pops = [mttCard('2c'), mttCard('3c'), mttCard('4d'), mttCard('5h'), mttCard('8c'),
      mttCard('2d'), mttCard('3d'), mttCard('4h'), mttCard('5s'), mttCard('8h'),
      mttCard('9c'), mttCard('Tc'), mttCard('9d'), mttCard('Jd'), mttCard('Qd')];
    sess.table.rng = mttShuffleRng(pops);
    for (const s of [1, 2, 3, 4]) sess.bots.get(s).bot.decide = () => ({ action: 'fold' });
    sess.heroAuto = null;
    sess.pauseMttClock(); sess.mttClockBaseSecs = 280; sess.resumeMttClock();   // 20 s left in level 30
    sess.refreshMttInfo(true);
    let levelups = 0;
    const onLevel = () => { levelups += 1; };
    window.addEventListener('pkr:levelup', onLevel);
    sess.startNextHand();
    await waitFor(() => { const s = app.getState().session; return s && s.heroTurn; }, 15000, 'C hero turn');
    await delay(120);
    const panelBefore = (document.getElementById('hud-info-rows') || {}).textContent || '';
    const timeLabel = (document.getElementById('act-time') || {}).textContent || '';
    const timerBarWidth = (() => { const b = document.getElementById('act-timer-bar'); return b ? (b.style.transform || '') : null; })();
    await shot('mttvideo-C-action', 60);
    // the clock passes the level-30 boundary while the hero is still deciding
    sess.pauseMttClock(); sess.mttClockBaseSecs = 305; sess.tick();
    await delay(140);
    const panelPending = (document.getElementById('hud-info-rows') || {}).textContent || '';
    const activeMid = sess.mttActiveLevel && sess.mttActiveLevel.level;
    await shot('mttvideo-C-pending', 80);
    // hero raises to 50,000 through the real HUD slider + button
    const slider = document.getElementById('act-slider');
    if (slider) { slider.value = String(sess.legal.minRaiseTo); slider.dispatchEvent(new Event('input', { bubbles: true })); }
    const raiseBtn = document.getElementById('act-raise');
    const raiseLabel = raiseBtn ? (raiseBtn.textContent || '').trim() : '';
    const sliderVal = slider ? Number(slider.value) : null;
    if (raiseBtn) raiseBtn.click();
    await mttVideoWaitHand(ctx, sess, 'C hand done');
    const st1 = sess.table.getState();
    const refundAfterHand1 = sess.lastRefund;
    const winAfterHand1 = w.winInfo ? { amount: w.winInfo.amount, winners: w.winInfo.winners && w.winInfo.winners.slice() } : null;
    await shot('mttvideo-C-result', 260);
    const bannerC = sess.lastBanner ? sess.lastBanner.text : null;
    const levelupsAfterHand1 = levelups;
    // next hand: level 31 announced once, blinds 15K/30K (+3K)
    sess.pauseMttClock(); sess.mttClockBaseSecs = 305;
    sess.startNextHand();
    await delay(360);
    const panelAfter = (document.getElementById('hud-info-rows') || {}).textContent || '';
    const noticeAfter = (document.getElementById('hud-notice') || {}).textContent || '';
    const hudAfter = { title: (document.getElementById('hud-title') || {}).textContent || '', blinds: sess.blindsStr(), level: sess.mttActiveLevel && sess.mttActiveLevel.level,
      titleFull: (document.querySelector('.hud-title') || {}).textContent || '' };
    await shot('mttvideo-C-levelup', 90);
    window.removeEventListener('pkr:levelup', onLevel);
    clearTimeout(sess.nextHandTimer);
    const lvl31Lines = sysLines.filter((l) => /^Level up! Level 31/.test(l));
    out.C = {
      winInfo: winAfterHand1, refund: refundAfterHand1, heroStack: st1.seats[0].stack, stacks: st1.seats.map((x) => x.stack),
      banner: bannerC, panelBefore, panelPending, panelAfter, noticeAfter, hudAfter, timeLabel, timerBarWidth, raiseLabel, sliderVal,
      levelups, levelupsAfterHand1, lvl31Lines, activeMid, chatTail: sysLines.slice(-8), heroCards: (sess.lastHand && sess.lastHand.heroCards || []).map(cardText),
    };
    if (!(winAfterHand1 && Math.round(winAfterHand1.amount * 100) === 7500000)) errors.push(`mttvideo C: payout ${winAfterHand1 && winAfterHand1.amount} != 75,000`);
    if (refundAfterHand1 !== 25000) errors.push(`mttvideo C: refund ${refundAfterHand1} != 25,000`);
    if (st1.seats[0].stack !== 554884) errors.push(`mttvideo C: hero stack ${st1.seats[0].stack} != 554,884`);
    if (!/You win 75,000/.test(String(bannerC))) errors.push(`mttvideo C: banner "${bannerC}"`);
    if (!/Next Level/.test(panelBefore)) errors.push('mttvideo C: info panel missing Next Level');
    if (!/12\.5K \/ 25K \(\+2\.5K\)/.test(panelBefore)) errors.push('mttvideo C: active blinds not 12.5K / 25K (+2.5K)');
    if (!/Pending \(31\)/.test(panelPending)) errors.push(`mttvideo C: "Pending (31)" not shown while the clock passed the level (panel: ${panelPending.slice(0, 160)})`);
    if (!/12\.5K \/ 25K \(\+2\.5K\)/.test(panelPending)) errors.push('mttvideo C: active blinds changed mid-hand');
    if (activeMid !== 30) errors.push(`mttvideo C: active level changed mid-hand to ${activeMid}`);
    if (!/Time \(30\)|Time \(29\)|Time \(28\)/.test(timeLabel)) errors.push(`mttvideo C: clock label "${timeLabel}"`);
    if (!/scaleX/.test(String(timerBarWidth))) errors.push(`mttvideo C: seat timer bar not updated (${timerBarWidth})`);
    if (!/Raise to 50,000/.test(raiseLabel)) errors.push(`mttvideo C: raise button label "${raiseLabel}" (no $ on tournament chips)`);
    if (sliderVal !== 50000) errors.push(`mttvideo C: slider min raise ${sliderVal} != 50000`);
    if (levelupsAfterHand1 !== 0) errors.push(`mttvideo C: levelup event fired during/after hand 1 (${levelupsAfterHand1})`);
    if (levelups !== 1) errors.push(`mttvideo C: levelup sound events ${levelups}, expected 1 (next hand only)`);
    if (lvl31Lines.length !== 1) errors.push(`mttvideo C: ${lvl31Lines.length} level-up chat lines, expected 1`);
    if (!/15K \/ 30K \(\+3K\)/.test(panelAfter)) errors.push(`mttvideo C: blinds after level-up not 15K / 30K (+3K): ${panelAfter.slice(0, 160)}`);
    if (!/Level up! Level 31/.test(noticeAfter)) errors.push(`mttvideo C: level-up notice "${noticeAfter}"`);
    collectSessionErrors(sess, ctx.errors);
    await leaveTableFully(ctx);
    await delay(250);
  } catch (e) { errors.push('mttvideo C: ' + ((e && e.stack) || e)); }

  // ── Scenario D: elimination / refill + final table (16 entrants, 10 seats), no manual rebuild ──
  try {
    const schedD = (base.blindSchedule || []).map((lv) => ({ ...lv, secs: 30 }));
    const entry = mttVideoEntry({ tag: 'D', name: 'Video D', entrants: 16, seats: 10, startStack: 3000, levelSecs: 30, blindSchedule: schedD, structure: 'normal' });
    const sess = await mttVideoStart(ctx, entry);
    const sysLines = sysOf(sess);
    mttPuts(sess, [{ seat: 0, stack: 1000000 }, { seat: 1, stack: 100 }]);
    const w = app.store.world;
    // hand 1: hero (AA) busts seat 1 (KK) — deterministic deck; seat 1 is SB (button = hero seat 0)
    // explicit deal: order left of button = seats 1..9,0; round 1 then round 2
    const deal = {
      1: ['Kc', 'Kd'], 0: ['As', 'Ah'], 2: ['3c', '4d'], 3: ['5c', '6d'], 4: ['7c', '8d'], 5: ['9c', 'Tc'], 6: ['2c', '2d'], 7: ['3d', '3h'], 8: ['4c', '4h'], 9: ['5d', '5h'],
    };
    const popsD = [];
    for (let round = 0; round < 2; round++) for (const seat of [1, 2, 3, 4, 5, 6, 7, 8, 9, 0]) popsD.push(mttCard(deal[seat][round]));
    for (const c of ['6c', '8c', '9d']) popsD.push(mttCard(c));         // flop
    popsD.push(mttCard('2h'));                                         // turn
    popsD.push(mttCard('3s'));                                         // river
    sess.table.rng = mttShuffleRng(popsD);
    sess.bots.get(1).bot.decide = (st, legal) => (legal.canRaise ? { action: 'raise', amount: legal.maxRaiseTo } : legal.canCall ? { action: 'call' } : { action: 'fold' });
    for (const s of [2, 3, 4, 5, 6, 7, 8, 9]) sess.bots.get(s).bot.decide = (st, legal) => (legal.canCheck ? { action: 'check' } : legal.canCall && legal.callAmount <= 20 ? { action: 'call' } : { action: 'fold' });
    let firstCall = true;
    sess.heroAuto = (legal, st) => {
      if (firstCall && legal.canRaise) { firstCall = false; return { action: 'raise', amount: 100 }; }
      if (firstCall && legal.canCall) { firstCall = false; return { action: 'call' }; }
      return legal.canCall ? { action: 'call' } : legal.canCheck ? { action: 'check' } : { action: 'fold' };
    };
    sess.heroAutoDelay = 20;
    sess.startNextHand();
    await mttVideoWaitHand(ctx, sess, 'D hand 1 done');
    const st1 = sess.table.getState();
    const dbg1 = sess.getDebugState();
    const snapAfterBust = mttSeatSyncSnap(app, sess);
    const probsAfterBust = mttSeatSyncProblems(snapAfterBust, true);
    await delay(150);
    await shot('mttvideo-D-busted', 100);
    // hand 2: refill takes the single vacated seat
    sess.table.rng = mulberry32(4242);
    sess.heroAuto = () => ({ action: 'fold' });
    sess.heroAutoDelay = 20;
    sess.startNextHand();
    await delay(400);                         // world setSeats is async on first build; give it time
    const snapRefill = mttSeatSyncSnap(app, sess);
    const probsRefill = mttSeatSyncProblems(snapRefill, false);
    const hudName2 = sess.hud.players[1] && sess.hud.players[1].name;
    const engName2 = (() => { try { return sess.table.getState().seats[1].name; } catch (e) { return null; } })();
    const worldName2 = snapRefill[1] && snapRefill[1].worldName;
    if (!hudName2 || hudName2 !== engName2) errors.push(`mttvideo D refill: HUD name "${hudName2}" != engine "${engName2}"`);
    if (worldName2 !== engName2) errors.push(`mttvideo D refill: world name "${worldName2}" != engine "${engName2}"`);
    if (hudName2 === st1.seats[1].name) errors.push('mttvideo D refill: HUD still shows the busted player name');
    await shot('mttvideo-D-refill', 100);
    // fast-forward the tournament with the clock advancing one level per hand until the final table
    sess.clockPerHand = 30;
    sess.heroAuto = () => ({ action: 'fold' });
    for (const s of [1, 2, 3, 4, 5, 6, 7, 8, 9]) { const b = sess.bots.get(s); if (b && b.bot) b.bot.decide = () => ({ action: 'fold' }); }
    let hands = 1, finalSnap = null, probsFinal = [], fiveSnap = null, probsFive = [], five = 0;
    while (hands < 45) {
      await mttVideoWaitHand(ctx, sess, 'D wait ' + hands);
      const dbg = sess.getDebugState();
      if (!finalSnap && dbg.finalTable) {
        const sn = mttSeatSyncSnap(app, sess);
        probsFinal = mttSeatSyncProblems(sn, true);
        finalSnap = sn.map((x) => `${x.seat}:${x.engineName}${x.engineLive ? '=' + x.engineStack : '(out)'};world=${x.worldName};hud=${x.hudName};av=${x.avatar ? 1 : 0};plate=${x.plateVisible ? 1 : 0}`);
        out.D = out.D || {}; out.D._finalHeader = { sub: (document.getElementById('hud-sub') || {}).textContent || '', title: (document.getElementById('hud-title') || {}).textContent || '', pos: dbg.position };
        await shot('mttvideo-D-finaltable', 180);
      }
      const alive = dbg.field ? dbg.field.localAlive : 0;
      if (finalSnap && alive <= 5 && !fiveSnap) {
        five = alive;
        const sn = mttSeatSyncSnap(app, sess);
        probsFive = mttSeatSyncProblems(sn, true);
        fiveSnap = { alive, position: dbg.position, seats: sn.map((x) => `${x.seat}:${x.engineName}${x.engineLive ? '=' + x.engineStack : '(out)'};av=${x.avatar ? 1 : 0};plate=${x.plateVisible ? 1 : 0}`) };
        await shot('mttvideo-D-five', 180);
        break;
      }
      if (dbg.finished) break;
      hands += 1;
      sess.startNextHand();
      await delay(60);
    }
    await mttVideoWaitHand(ctx, sess, 'D end');
    const dbgD = sess.getDebugState();
    const eaD = mttElimAudit(sess, sysLines, entry.entrants);
    const finalHeader = (out.D && out.D._finalHeader) || null;
    out.D = {
      finalHeader,
      hand1: { winner: w.winInfo, stacks: st1.seats.map((x) => x.stack), elims: dbg1.eliminations, probsAfterBust, snapAfterBust: snapAfterBust.map((x) => `${x.seat}:${x.engineName}${x.engineLive ? '' : '(out)'};world=${x.worldName};av=${x.avatar ? 1 : 0};plate=${x.plateVisible ? 1 : 0}`) },
      refill: { refills: dbg1.refills, hudName2, engName2, worldName2, probsRefill, snapRefill: snapRefill.map((x) => `${x.seat}:${x.engineName}${x.engineLive ? '=' + x.engineStack : '(out)'};world=${x.worldName};hud=${x.hudName};av=${x.avatar ? 1 : 0};plate=${x.plateVisible ? 1 : 0}`) },
      hands, finalTable: !!finalSnap, finalSnap, probsFinal, five, fiveSnap, probsFive,
      finalTableLines: sysLines.filter((l) => /^Final table!/.test(l)), elimBad: eaD.bad, places: eaD.places.slice(0, 20),
      field: dbgD.field, position: dbgD.position, refillsTotal: (dbgD && dbgD.refills) || 0, outsiderBusts: dbgD.outsiderBusts,
    };
    for (const p of probsAfterBust) errors.push('mttvideo D after bust: ' + p);
    for (const p of probsRefill) errors.push('mttvideo D refill: ' + p);
    for (const p of probsFinal) errors.push('mttvideo D final table: ' + p);
    for (const p of probsFive) errors.push('mttvideo D five left: ' + p);
    for (const b of eaD.bad) errors.push('mttvideo D elim: ' + b);
    if (!(dbg1.eliminations || []).some((e) => e.origin === 'local' && e.seat === 1 && e.place === 16)) errors.push(`mttvideo D: forced local bust not recorded as 16th (${JSON.stringify(dbg1.eliminations)})`);
    if (!finalSnap) errors.push('mttvideo D: final table was never reached');
    if (out.D.finalTableLines.length !== 1) errors.push(`mttvideo D: ${out.D.finalTableLines.length} final-table announcements, expected 1`);
    if (dbgD.outsiderBusts <= 0) errors.push('mttvideo D: no external eliminations occurred');
    if (out.D.finalTableLines.length === 1 && !(out.D.refillsTotal >= 1)) errors.push('mttvideo D: no refill happened');
    if (!fiveSnap) errors.push(`mttvideo D: never reached five survivors (alive ${dbgD.field && dbgD.field.localAlive})`);
    collectSessionErrors(sess, ctx.errors);
    await leaveTableFully(ctx);
    await delay(250);
  } catch (e) { errors.push('mttvideo D: ' + ((e && e.stack) || e)); }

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
        // REVIEW (Astra #9): the button says "Bet $X" when nobody has bet yet (curBet == 0), else "Raise to $X"
        const curBetNow = Number((sess.state || {}).currentBet) || 0;
        const wantBet = curBetNow <= 0;
        if (!s.raise || !(/all in/i.test(s.raise) || (wantBet ? /^bet /i.test(s.raise) : /^raise to /i.test(s.raise)))) {
          errors.push(`checks/presets: raise label "${s.raise}" wrong for the '${key}' preset (curBet ${curBetNow} → expected ${wantBet ? 'Bet' : 'Raise to'})`);
        }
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

    // D2b. pot buttons: exact maths with a live bet facing the hero + naked-pot case, and the Bet / Raise-to label
    //      (REVIEW Astra #5/#9). Fixtures drive the real HUD code path (showAction → halfPotRaise/potRaise/updateRaise).
    try {
      const hud = sess.hud;
      const fixture = (legalF, stateF, sliderTo) => {
        hud.showAction(Object.assign({ canFold: true, canCheck: false, canCall: true, callAmount: 0.1, canRaise: true, minRaiseTo: 0.2, maxRaiseTo: 10, raiseUnit: 0.05 }, legalF), stateF);
        const sl = document.getElementById('act-slider'); const rb = document.getElementById('act-raise');
        if (!sl || !rb) return { missing: true };
        if (sliderTo != null) { sl.value = String(sliderTo); sl.dispatchEvent(new Event('input', { bubbles: true })); }
        // the button appends a hotkey hint (<small>R</small>) — the label is the text outside that element
        let label = '';
        try { label = Array.from(rb.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim(); } catch (e) { label = ''; }
        if (!label) label = (rb.textContent || '').replace(/\s*[FCR]$/, '').trim();
        return { half: wr2(hud.halfPotRaise()), pot: wr2(hud.potRaise()), label, slider: Number(sl.value) };
      };
      // facing a $0.10 bet with $0.50 in the pot: call $0.10 → ½ Pot = $0.40, Pot = $0.70
      const facing = fixture({}, { currentBet: 0.10, pot: 0.50 });
      // nobody has bet, $0.50 in the pot: ½ Pot = $0.25, Pot = $0.50 → the button says "Bet $…"
      const naked = fixture({ canCheck: true, canCall: false, callAmount: 0, minRaiseTo: 0.10 }, { currentBet: 0, pot: 0.50 }, 0.25);
      res.potButtons = { facing, naked };
      if (facing.missing || naked.missing) errors.push('checks/potbuttons: action panel controls missing');
      else {
        if (Math.abs(facing.half - 0.40) > 1e-9) errors.push(`checks/potbuttons: ½ Pot facing a $0.10 bet in a $0.50 pot = $${facing.half.toFixed(2)}, expected $0.40`);
        if (Math.abs(facing.pot - 0.70) > 1e-9) errors.push(`checks/potbuttons: Pot facing a $0.10 bet in a $0.50 pot = $${facing.pot.toFixed(2)}, expected $0.70`);
        if (!/^raise to \$0\.20$/i.test(facing.label)) errors.push(`checks/potbuttons: facing a bet the button should say "Raise to $0.20", got "${facing.label}"`);
        if (Math.abs(naked.half - 0.25) > 1e-9) errors.push(`checks/potbuttons: ½ Pot with an unopened $0.50 pot = $${naked.half.toFixed(2)}, expected $0.25`);
        if (Math.abs(naked.pot - 0.50) > 1e-9) errors.push(`checks/potbuttons: Pot with an unopened $0.50 pot = $${naked.pot.toFixed(2)}, expected $0.50`);
        if (!/^bet \$0\.25$/i.test(naked.label)) errors.push(`checks/potbuttons: unopened pot the button should say "Bet $0.25", got "${naked.label}"`);
      }
      hud.showBetween({ sitOut: false });
    } catch (e) { errors.push('checks/potbuttons: ' + ((e && e.message) || e)); }

    // D2c. action-log wording: an opening bet is "bets $X", a raise over a bet is "raises to $X" (REVIEW Astra #9)
    try {
      const lines = [];
      const origChat = sess.hud.chatLine.bind(sess.hud);
      sess.hud.chatLine = (kind, who, text) => { if (kind === 'act') lines.push(String(text)); return origChat(kind, who, text); };
      const hhBefore = sess.handHistory.length;
      const S = { name: 'Wording Probe' };
      sess.chatActed({ seat: 3, action: 'raise', toAmount: 0.30, amount: 0.30, allIn: false }, S, { seat: 3, currentBet: 0, pot: 0.15, street: 'flop' });
      sess.chatActed({ seat: 3, action: 'raise', toAmount: 0.60, amount: 0.30, allIn: false }, S, { seat: 3, currentBet: 0.30, pot: 0.45, street: 'flop' });
      sess.chatActed({ seat: 3, action: 'call', toAmount: 0.60, amount: 0.30, allIn: false }, S, { seat: 3, currentBet: 0.60, pot: 0.75, street: 'flop' });
      sess.chatActed({ seat: 3, action: 'raise', toAmount: 5.00, amount: 4.70, allIn: true }, S, { seat: 3, currentBet: 0, pot: 4.00, street: 'river' });
      sess.hud.chatLine = origChat;
      const hh = sess.handHistory.slice(hhBefore);
      sess.handHistory.length = hhBefore;
      res.wording = { chat: lines, handHistory: hh };
      if (lines[0] !== 'bets $0.30') errors.push(`checks/wording: opening bet logged as "${lines[0]}", expected "bets $0.30"`);
      if (lines[1] !== 'raises to $0.60') errors.push(`checks/wording: raise over a bet logged as "${lines[1]}", expected "raises to $0.60"`);
      if (lines[2] !== 'calls $0.30') errors.push(`checks/wording: call logged as "${lines[2]}", expected "calls $0.30"`);
      if (lines[3] !== 'bets $5.00 and is all in') errors.push(`checks/wording: all-in open bet logged as "${lines[3]}"`);
      if (hh.length !== 4 || !hh[0].includes('bets $0.30') || !hh[1].includes('raises to $0.60') || !hh[3].includes('all in')) errors.push('checks/wording: hand history text differs from the chat log: ' + JSON.stringify(hh));
    } catch (e) { errors.push('checks/wording: ' + ((e && e.message) || e)); }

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
    handleBustModal();   // host hero broke → "Out of chips / low stack" modal → click "Add $X" (tracked top-up)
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
  // debug when a hand stalls: where is the session?
  try {
    out.dbg = {
      handNo: sess.handNo, pumping: !!sess.pumping, queue: (sess.q || []).slice(0, 6).map((e) => e.type),
      waitingHero: !!sess.waitingHero, actorsTurn: sess.actorsTurn, street: sess.state && sess.state.street,
      remoteWait: sess.remoteWait ? sess.remoteWait.seat : null, closed: !!sess.closed,
      qErrors: (sess.qErrors || []).slice(0, 5), pendingEmotes: (sess.pendingEmotes || []).length,
      socialTimers: (sess.socialTimers || []).length, actionPhase: sess.actionPhase, turnNo: sess.turnNo || null,
      qLen: (sess.q || []).length,
    };
  } catch (e) { out.dbg = { error: String(e && e.message) }; }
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
  const d1 = app.getState().session || g;   // keep the guest session ref: after the host leaves it is closed, not gone
  try {
    out.dbg = {
      closed: !!g.closed, handNo: g.handNo, pumping: !!g.pumping, qLen: (g.q || []).length,
      queue: (g.q || []).slice(0, 6).map((e) => e.type), waitingHero: !!g.waitingHero, actorsTurn: g.actorsTurn,
      street: g.streetGuess, qErrors: (g.qErrors || []).slice(0, 5), actionPhase: g.actionPhase || 0,
      pendingEmotes: (g.pendingEmotes || []).length,
    };
  } catch (e) { out.dbg = { error: String(e && e.message) }; }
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
  if ((d1.handNo || 0) < 3 && !g.closed) errors.push('lanjoin: only ' + (d1.handNo || 0) + ' hands seen');
  if ((d1.handNo || 0) < 3 && g.closed) { out.handsSeen = g.handNo || 0; if ((g.handNo || 0) < 3) errors.push('lanjoin: only ' + (g.handNo || 0) + ' hands seen (session closed by host)'); }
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

// ═══════════════════════════ HAND RESET — QA issue 1 (stale board / bet labels) ═══════════════════════════
// Regression for: previous-hand board + river bet labels still visible at the first decision of the next hand.
// Plays >= 12 consecutive NLHE hands (turbo) with the dynamic camera alternating per hand and asserts, per hand:
//   • right after handStart (before blinds): world board 0, boardMeshes 0, every bet empty, all bet-label sprites
//     hidden, pot 0 — i.e. the previous hand is wiped BEFORE the new deal;
//   • at the hero's first decision: board 0/0 and the visible bets/labels/pot equal the engine's current state
//     (only the new blinds) — no $2.33 leftover from the previous river;
//   • at the hero's flop/turn/river decisions: world.board / world.boardMeshes are 0→3→4→5;
//   • total chips at the table (stacks + pot + street bets) stay constant across hands;
//   • hand history still has the previous hand (banner line + board line in #hh-log) and the JSONL grows by 1/hand.
// Phase B replays the same moment at normal speed with the dynamic camera off and captures before/after shots.
function wr2(v) { return Math.round((Number(v) || 0) * 100) / 100; }

function worldTableSnap() {
  const w = store.world || {};
  const tbl = w.table || null;
  const betsArr = Array.isArray(w.bets) ? w.bets : [];
  const bets = betsArr.map((b) => (b ? wr2(b.amount) : 0));
  let labelsOn = 0, labelsOff = 0, visibleSeats = [];
  try {
    const bls = (tbl && tbl.betLabels) || [];
    for (let i = 0; i < bls.length; i++) {
      const sp = bls[i] && bls[i].sprite;
      if (!sp) continue;
      if (sp.visible) { labelsOn += 1; visibleSeats.push(i); } else labelsOff += 1;
    }
  } catch (e) { /* ignore */ }
  let potLabel = null;
  try { potLabel = !!(tbl && tbl.potLabel && tbl.potLabel.sprite && tbl.potLabel.sprite.visible); } catch (e) { /* ignore */ }
  return {
    board: Array.isArray(w.board) ? w.board.length : -1,
    boardMeshes: Array.isArray(w.boardMeshes) ? w.boardMeshes.length : -1,
    bets, betsActive: bets.filter((v) => v > 0).length, betSum: wr2(bets.reduce((a, b) => a + b, 0)),
    labelsOn, labelsOff, visibleSeats, potLabel,
    potAmount: wr2(w.potAmount),
  };
}

function engineTableSnap(sess) {
  let st = null;
  try { st = sess.table.getState(); } catch (e) { st = null; }
  if (!st || !st.seats) return { street: '', board: 0, pot: 0, bets: [], stacks: [], total: 0 };
  const bets = st.seats.map((s) => (s ? wr2(s.bet) : 0));
  const stacks = st.seats.map((s) => (s ? wr2(s.stack) : 0));
  // the engine's `pot` already includes the current street bets (postBlind/collect add to pot), so the total
  // chips in play = sum(stacks) + pot.
  const total = wr2(stacks.reduce((a, b) => a + b, 0) + (Number(st.pot) || 0));
  return { street: st.street || '', board: Array.isArray(st.board) ? st.board.length : 0, pot: wr2(st.pot), bets, stacks, total };
}

function sameArr(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (Math.abs((Number(a[i]) || 0) - (Number(b[i]) || 0)) > 0.0011) return false;
  return true;
}

const HAND_RESET_HANDS = 12;

async function runHandReset(ctx) {
  const { app, shot, waitFor, errors, pending } = ctx;
  app.dismissSplash();
  await delay(250);
  await ensureProfile(ctx);
  const ec = await app.engineCheck();
  if (!ec.ok) { errors.push('handreset: engine not available (' + (ec.errors || []).join('; ') + ')'); return {}; }

  app.store.settings.tableSpeed = 'fast';
  app.applySettings({ render: true });
  const hh0 = await countHandHistory();
  const sess = await startTableByStakes(ctx, { stakes: '$0.05/$0.10', game: "No Limit Hold'em", seats: '6' });
  const out = {
    seed: (app.info && app.info.seed) || null, stakes: '$0.05/$0.10 NLHE 6-seat', target: HAND_RESET_HANDS,
    hands: {}, worldApi: { clearHand: !!(store.world && typeof store.world.clearHand === 'function') },
    hhBefore: hh0, mix: { showdown: 0, foldOut: 0, riverBetFaced: 0, riverRaise: 0, sawFlop: 0 },
  };
  const dynSeq = [];
  const afterStart = {};      // handNo → world snapshot right after onHandStart (before blinds)
  const decisions = {};       // handNo → street → { world, engine }
  const startInfo = {};       // handNo → { hhHasPrevText, hhHasPrevBoard, prevHandNo }
  let raiseDoneFor = -1;
  // bot re-buys (cashTopUpBots replaces a broke bot with a fresh 100 bb stack) change the chips on the table by
  // design — track them so the conservation check can tell a legitimate buy-in from a leak.
  out.rebuys = [];
  const engineStacks = () => { try { return sess.table.getState().seats.map((s) => (s ? wr2(s.stack) : 0)); } catch (e) { return []; } };
  const origTopUp = sess.cashTopUpBots.bind(sess);
  sess.cashTopUpBots = () => {
    const before = engineStacks();
    origTopUp();
    const after = engineStacks();
    let delta = 0;
    for (let i = 0; i < before.length; i++) { const d = wr2((after[i] || 0) - (before[i] || 0)); if (d > 0.01) delta = wr2(delta + d); }
    if (delta > 0) out.rebuys.push({ beforeHand: sess.handNo + 1, delta });
  };
  // hero "Add $5.00" top-up from the bust modal (bankroll → table): also a designed transfer, tracked the same way
  const origAddChips = sess.addChips.bind(sess);
  sess.addChips = () => {
    const before = engineStacks();
    const ok = origAddChips();
    if (ok) {
      const after = engineStacks();
      const d = wr2((after[0] || 0) - (before[0] || 0));
      if (d > 0.01) out.rebuys.push({ beforeHand: sess.handNo + 1, delta: d, hero: true });
    }
    return ok;
  };

  // QA issue 3a: the same bot must never repeat the same chat line / emote within one hand (tracked per hand)
  out.reactDuplicates = [];
  out.reactions = { chat: 0, emote: 0 };
  const chatSeen = {};
  try {
    const origChat = sess.hud.chatLine.bind(sess.hud);
    sess.hud.chatLine = (kind, who, text) => {
      if ((kind === 'other' || kind === 'emote') && sess.handNo >= 1) {
        const set = chatSeen[sess.handNo] || (chatSeen[sess.handNo] = new Set());
        const body = String(text || '').replace(/^[^\w]+/u, '').trim();
        const key = kind + '|' + who + '|' + body;
        if (set.has(key)) out.reactDuplicates.push({ hand: sess.handNo, who, kind, text: body });
        else set.add(key);
        if (kind === 'emote') out.reactions.emote += 1; else out.reactions.chat += 1;
      }
      return origChat(kind, who, text);
    };
  } catch (e) { /* ignore */ }

  // hero auto policy: calls/checks everything (showdowns + called river bets); raises the river on every 4th hand;
  // folds preflop on every 4th hand (handNo % 4 === 3) → fold-out endings. Public state only (legal + engine state).
  sess.heroAuto = (legal, st) => {
    const h = sess.handNo;
    if (h % 4 === 3 && legal.canFold && (!st || st.street === 'preflop')) return { action: 'fold' };
    // hands 5 and 10: hero shoves preflop → the bots usually all fold → a fold-out ending (no showdown)
    if ((h === 5 || h === 10) && st && st.street === 'preflop' && legal.canRaise) {
      return { action: 'raise', amount: Number(legal.maxRaiseTo) || Number(legal.minRaiseTo) || undefined };
    }
    if (h % 4 === 0 && st && st.street === 'river' && legal.canRaise && raiseDoneFor !== h) {
      raiseDoneFor = h;
      out.mix.riverRaise += 1;
      if (!out.mix.riverRaiseHands) out.mix.riverRaiseHands = [];
      out.mix.riverRaiseHands.push(h);
      return { action: 'raise', amount: Number(legal.minRaiseTo) || undefined };
    }
    if (st && st.street === 'river' && legal.canCall && !legal.canCheck) out.mix.riverBetFaced += 1;
    if (legal.canCheck) return { action: 'check' };
    if (legal.canCall) return { action: 'call' };
    return { action: legal.canFold ? 'fold' : 'check' };
  };
  sess.heroAutoDelay = 40;
  sess.setTurbo(true);

  // wrap the session's engine-event handlers (the pump calls this.handlers[type]) to observe exact moments
  const origHS = sess.handlers.handStart;
  sess.handlers.handStart = async (p, s, pre) => {
    const h = (p && p.handNo) || (sess.handNo + 1);
    if (!out.hands[h]) out.hands[h] = {};
    const dyn = h % 2 === 1;                       // alternate: odd hands ON, even hands OFF
    dynSeq.push({ h, dynamic: dyn });
    try {
      if (store.world && typeof store.world.setDynamicCamera === 'function') store.world.setDynamicCamera(dyn);
      store.settings.dynamicCamera = dyn;
    } catch (e) { /* ignore */ }
    // hand history must still hold the previous hand at the moment the next hand starts
    let hhText = '';
    try { hhText = (document.querySelector('#hh-log') || {}).textContent || ''; } catch (e) { /* ignore */ }
    const prev = sess.lastHand;
    startInfo[h] = {
      prevHandNo: prev ? prev.handNo : null,
      prevText: prev ? prev.text : null,
      hhHasPrevText: !!(prev && prev.text && hhText.includes(prev.text)),
      prevBoardLen: prev ? (prev.board || []).length : 0,
      hhHasPrevBoard: !!(prev && prev.board && prev.board.length >= 3 && hhText.includes(prev.board.slice(0, 3).map(cardText).join(' '))),
    };
    const r = await origHS(p, s, pre);
    const eng = engineTableSnap(sess);
    afterStart[h] = { world: worldTableSnap(), engine: eng };
    return r;
  };
  const origTurn = sess.handlers.turn;
  sess.handlers.turn = async (p, s, pre) => {
    if (p && p.seat === 0) {
      const h = sess.handNo;
      const es = engineTableSnap(sess);
      if (!decisions[h]) decisions[h] = {};
      if (!decisions[h][es.street]) decisions[h][es.street] = { world: worldTableSnap(), engine: es };
    }
    return origTurn(p, s, pre);
  };
  const origHandEnd = sess.handlers.handEnd;
  sess.handlers.handEnd = async (p, s, pre) => {
    const r = await origHandEnd(p, s, pre);
    const h = sess.handNo;
    const lh = sess.lastHand || {};
    const rec = out.hands[h] || (out.hands[h] = {});
    rec.ended = true; rec.wentToShowdown = !!lh.wentToShowdown; rec.boardLen = (lh.board || []).length;
    const engEnd = engineTableSnap(sess);
    rec.endStacks = engEnd.stacks; rec.endPot = engEnd.pot; rec.endTotal = engEnd.total;
    try { rec.endPayload = { winners: (p.winners || []).map((w) => [w.seat, wr2(w.amount)]), stacks: (p.stacks || []).map(wr2) }; } catch (e) { rec.endPayload = null; }
    if (lh.wentToShowdown) out.mix.showdown += 1; else out.mix.foldOut += 1;
    if ((lh.board || []).length >= 3) out.mix.sawFlop += 1;
    return r;
  };

  // ── Phase A: fast loop, >= 12 hands ──────────────────────────────────────
  let shotA = 0, shotB = 0;
  const t0 = Date.now();
  while (Date.now() - t0 < 300000) {
    const s = app.getState().session;
    if (!s || s.closed) break;
    if (s.heroTurn && s.handNo === 2 && shotA === 0 && s.street === 'preflop') { shotA = 1; await shot('handreset-turbo-h2-preflop', 20); }
    if (s.heroTurn && shotB === 0 && s.street === 'flop' && s.handNo >= 1) { shotB = 1; await shot('handreset-turbo-flop', 20); }
    if (s.handNo >= HAND_RESET_HANDS + 1) break;
    handleBustModal();
    await delay(45);
  }

  // ── evaluate ─────────────────────────────────────────────────────────────
  const handNos = Object.keys(afterStart).map(Number).sort((a, b) => a - b);
  const doneNos = handNos.filter((h) => out.hands[h] && out.hands[h].ended);
  out.handsStarted = handNos.length;
  out.handsPlayed = doneNos.length;
  const totals = [];
  for (const h of doneNos) {
    const rec = out.hands[h] || (out.hands[h] = {});
    const dse = dynSeq.find((d) => d.h === h);
    rec.dynamic = dse ? dse.dynamic : null;

    // (1) clean slate right after handStart / before the new blinds
    const st0 = afterStart[h].world;
    rec.afterStart = {
      board: st0.board, boardMeshes: st0.boardMeshes, betsActive: st0.betsActive, labelsOn: st0.labelsOn,
      potAmount: st0.potAmount, potLabel: st0.potLabel, bets: st0.bets,
      startStacks: afterStart[h].engine.stacks, startPot: afterStart[h].engine.pot, startTotal: afterStart[h].engine.total,
    };
    const clean = st0.board === 0 && st0.boardMeshes === 0 && st0.betsActive === 0 && st0.labelsOn === 0 && st0.potAmount === 0;
    rec.cleanAfterStart = clean;
    if (!clean) errors.push(`handreset: hand ${h}: table not clean after handStart — board ${st0.board}/${st0.boardMeshes}, bets ${JSON.stringify(st0.bets)}, bet labels on ${st0.labelsOn}, pot ${st0.potAmount}`);

    // (2) first hero decision (preflop): board must be empty; visible bets/labels/pot must equal the engine state
    const pre = decisions[h] && decisions[h].preflop;
    if (!pre) { rec.preflopDecision = null; errors.push(`handreset: hand ${h}: hero never got a preflop decision`); }
    else {
      const dw = pre.world, de = pre.engine;
      rec.firstDecision = {
        street: de.street, board: dw.board, boardMeshes: dw.boardMeshes,
        worldBets: dw.bets, engineBets: de.bets, labelsOn: dw.labelsOn, visibleSeats: dw.visibleSeats,
        worldPot: dw.potAmount, enginePot: de.pot, potLabel: dw.potLabel,
      };
      if (dw.board !== 0 || dw.boardMeshes !== 0) errors.push(`handreset: hand ${h}: old board still on the felt at the first decision (world.board ${dw.board}, meshes ${dw.boardMeshes})`);
      if (!sameArr(dw.bets, de.bets)) errors.push(`handreset: hand ${h}: world bets ${JSON.stringify(dw.bets)} != engine bets ${JSON.stringify(de.bets)} at the first decision (stale bet stacks/labels)`);
      const shouldHaveLabel = de.bets.filter((v) => v > 0).length;
      if (dw.labelsOn !== shouldHaveLabel) errors.push(`handreset: hand ${h}: ${dw.labelsOn} bet labels visible, expected ${shouldHaveLabel} (seats ${JSON.stringify(dw.visibleSeats)})`);
      for (const i of dw.visibleSeats) if ((de.bets[i] || 0) <= 0) errors.push(`handreset: hand ${h}: stale bet label visible at seat ${i} (engine bet 0, world bet ${dw.bets[i]})`);
      // the engine's pot already includes the street bets: on the table that is pot stack + bet stacks
      if (Math.abs((dw.potAmount + dw.betSum) - de.pot) > 0.011) errors.push(`handreset: hand ${h}: world pot ${dw.potAmount} + bets ${dw.betSum} != engine pot ${de.pot} at the first decision`);
    }

    // (3) board street progression at the hero's decisions
    const d = decisions[h] || {};
    rec.streets = Object.fromEntries(Object.entries(d).map(([k, v]) => [k, { board: v.world.board, meshes: v.world.boardMeshes, engineBoard: v.engine.board }]));
    const expect = { preflop: 0, flop: 3, turn: 4, river: 5 };
    for (const [street, n] of Object.entries(expect)) {
      if (!d[street]) continue;
      if (d[street].world.board !== n || d[street].world.boardMeshes !== n) {
        errors.push(`handreset: hand ${h}: at the ${street} decision world.board=${d[street].world.board} meshes=${d[street].world.boardMeshes}, expected ${n}`);
      }
    }
    if (d.river && d.flop && d.turn) rec.boardSequenceOk = d.flop.world.board === 3 && d.turn.world.board === 4 && d.river.world.board === 5 && d.flop.world.boardMeshes === 3 && d.turn.world.boardMeshes === 4 && d.river.world.boardMeshes === 5;

    // (4) total chips constant (stacks + pot + street bets)
    for (const [street, v] of Object.entries(d)) totals.push({ h, street, total: v.engine.total });
    const sa = afterStart[h].engine; totals.push({ h, street: 'start', total: sa.total });

    // (5) hand history still contains the previous hand (banner line + its flop board line)
    if (h >= 2) {
      const si = startInfo[h];
      rec.history = si;
      if (!si.hhHasPrevText) errors.push(`handreset: hand ${h}: hand history lost the previous hand's result line (${si.prevText})`);
      if (si.prevBoardLen >= 3 && !si.hhHasPrevBoard) errors.push(`handreset: hand ${h}: hand history lost the previous hand's board line`);
    }
  }
  // chip conservation: within every hand the total (sum of stacks + pot) is constant; between hands it only grows
  // by a tracked bot re-buy (cashTopUpBots replaces a broke bot with a fresh 100 bb stack), never by a leak.
  const startTotals = doneNos.map((h) => ({ h, total: afterStart[h].engine.total }));
  const injected = (h) => out.rebuys.filter((r) => r.beforeHand === h).reduce((a, r) => a + r.delta, 0);
  const base = startTotals.length ? startTotals[0].total : 0;
  const off = [];
  let expect = base;
  for (let k = 0; k < startTotals.length; k++) {
    const st = startTotals[k];
    if (k > 0) expect = wr2(expect + injected(st.h));
    if (Math.abs(st.total - expect) > 0.011) off.push({ h: st.h, street: 'start', total: st.total, expect });
    for (const t of totals) if (t.h === st.h && Math.abs(t.total - st.total) > 0.011) off.push({ h: t.h, street: t.street, total: t.total, expect: st.total });
  }
  out.chips = { base, injected: wr2(out.rebuys.reduce((a, r) => a + r.delta, 0)), min: Math.min(...totals.map((t) => t.total)), max: Math.max(...totals.map((t) => t.total)), off: off.slice(0, 6) };
  if (off.length) errors.push(`handreset: total chips (stacks + pot) changed unexpectedly: ${off.slice(0, 3).map((o) => `h${o.h}/${o.street}=${o.total} (expected ${o.expect})`).join(', ')}`);
  out.mix.riverRaiseCalled = (out.mix.riverRaiseHands || []).filter((h) => out.hands[h] && out.hands[h].wentToShowdown).length;
  if (out.handsPlayed < HAND_RESET_HANDS) errors.push(`handreset: only ${out.handsPlayed} hands played (need ${HAND_RESET_HANDS})`);
  if (out.reactDuplicates.length) errors.push(`handreset: bot repeated a reaction within one hand: ${out.reactDuplicates.slice(0, 3).map((d) => `h${d.hand} ${d.who} ${d.kind} "${d.text}"`).join(' | ')}`);
  if (!out.mix.showdown) errors.push('handreset: required scenario showdown did not occur');
  if (!out.mix.foldOut) errors.push('handreset: required scenario fold-out did not occur');
  if (!out.mix.riverBetFaced && !out.mix.riverRaiseCalled) errors.push('handreset: required scenario river bet-and-called did not occur');
  if (!out.worldApi.clearHand) errors.push('handreset: world.clearHand is not available (the session had to use its fallback wipe)');
  const maxBoardAtFirst = Math.max(...handNos.map((h) => (out.hands[h] && out.hands[h].firstDecision ? out.hands[h].firstDecision.board : 0)));
  out.summary = { hands: out.handsPlayed, started: out.handsStarted, cleanAfterStart: handNos.filter((h) => out.hands[h] && out.hands[h].cleanAfterStart).length, maxBoardAtFirstDecision: maxBoardAtFirst, boards: doneNos.map((h) => `${h}:${out.hands[h].firstDecision ? out.hands[h].firstDecision.board : '?'}`).join(' ') };
  collectSessionErrors(sess, errors);
  await leaveTableFully(ctx);
  await delay(400);
  out.hhAfter = await countHandHistory();
  out.hhDelta = out.hhAfter - hh0;
  if (out.hhDelta !== out.handsPlayed) errors.push(`handreset: hand history JSONL grew by ${out.hhDelta} for ${out.handsPlayed} hands`);

  // ── Phase B: normal speed, dynamic camera OFF — same moment as the report, rendered proof ──
  try {
    app.store.settings.tableSpeed = 'normal'; app.store.settings.dynamicCamera = false;
    app.applySettings({ render: true });
    if (store.world && typeof store.world.setDynamicCamera === 'function') store.world.setDynamicCamera(false);
    const s2 = await startTableByStakes(ctx, { stakes: '$0.05/$0.10', game: "No Limit Hold'em", seats: '6' });
    s2.heroAuto = (legal, st) => {
      if (s2.handNo % 3 === 0 && legal.canFold && st && st.street === 'preflop') return { action: 'fold' };
      if (st && st.street === 'river' && legal.canRaise && s2.handNo === 1) return { action: 'raise', amount: Number(legal.minRaiseTo) || undefined };
      if (legal.canCheck) return { action: 'check' };
      if (legal.canCall) return { action: 'call' };
      return { action: legal.canFold ? 'fold' : 'check' };
    };
    s2.heroAutoDelay = 600;
    const b = { hand2Seen: false };
    const t1 = Date.now();
    let capFlop = 0;
    while (Date.now() - t1 < 150000) {
      const s = app.getState().session;
      if (!s || s.closed) break;
      if (s.heroTurn && s.handNo === 2 && s.street === 'preflop' && !b.hand2Seen) {
        b.hand2Seen = true;
        const ws = worldTableSnap(); const es = engineTableSnap(s2);
        b.hand2Board = ws.board; b.hand2Bets = ws.bets; b.hand2Labels = ws.labelsOn; b.hand2Pot = ws.potAmount; b.hand2EnginePot = es.pot;
        await shot('handreset-normal-h2-preflop', 60);
        if (ws.board !== 0 || ws.boardMeshes !== 0) errors.push(`handreset phase B: hand 2 preflop shows board ${ws.board}/${ws.boardMeshes}`);
        if (!sameArr(ws.bets, es.bets)) errors.push(`handreset phase B: hand 2 preflop world bets ${JSON.stringify(ws.bets)} != engine ${JSON.stringify(es.bets)}`);
      }
      if (s.heroTurn && s.handNo === 2 && s.street === 'flop' && capFlop === 0) {
        capFlop = 1;
        const ws = worldTableSnap();
        b.h2FlopBoard = ws.board; b.h2FlopMeshes = ws.boardMeshes;
        await shot('handreset-normal-h2-flop', 60);
        if (ws.board !== 3 || ws.boardMeshes !== 3) errors.push(`handreset phase B: hand 2 flop board ${ws.board}/${ws.boardMeshes}`);
      }
      if (b.hand2Seen && capFlop === 1) break;
      handleBustModal();
      await delay(40);
    }
    out.phaseB = b;
    if (!b.hand2Seen) pending.push('handreset phase B: hand 2 preflop moment not reached at normal speed within 150 s');
    collectSessionErrors(s2, errors);
    await leaveTableFully(ctx);
  } catch (e) { errors.push('handreset phase B: ' + ((e && e.stack) || e)); }
  return out;
}

// ═════════════════════════════════════════════════════════════════════════════
// REVIEW-FIXRONDE (Astra #3/#4/#9, §7) — 'handreset2': the strict acceptance matrix.
//   Pass A: 10 hands NLHE $0.05/$0.10, dynamic camera ON — scenario mix: showdowns, a called river raise of
//           exactly $2.33, a turn fold after preflop+flop bets, a fold-out.
//   Pass B: 10 hands, dynamic camera OFF — clean transitions + exact chip balance.
//   Part C: preflop all-in run-out — world op order (no winner / no pot reset before the flop is dealt).
//   Part D: delayed-animation interruptions through the world's _testGate hook (dealHole / dealBoard / awardPot).
//   Part E: Pot Limit Omaha — 4 hole cards, fold hand, showdown reveal, no stale cards next hand.
//   Part F: 10-seat NLHE — a full hand transition.
//   Part G: hand history — JSONL grows exactly once per hand, survives table changes (re-read from disk).
// Every required scenario that does NOT occur is an ERROR (no pending escapes).
// ═════════════════════════════════════════════════════════════════════════════

function hr2c(v) { return Math.round((Number(v) || 0) * 100); }            // cents (exact integer maths)
function hr2money(c) { return (c / 100).toFixed(2); }

/** Wrap the world's public methods to record the exact op order (and pot before/after each op). */
function hr2Recorder(world) {
  const rec = { ops: [], on: false, orig: {} };
  if (!world) return rec;
  const names = ['clearHand', 'dealHole', 'revealHole', 'muckHole', 'dealBoard', 'bet', 'collectBets', 'setPot',
    'awardPot', 'act', 'setStacks', 'setActive', 'setDealer', 'setStatus', 'emote', 'say'];
  rec.install = () => {
    for (const n of names) {
      if (typeof world[n] !== 'function') continue;
      rec.orig[n] = world[n].bind(world);
      world[n] = (...args) => {
        let entry = null;
        if (rec.on) {
          entry = {
            m: n,
            args: args.map((a) => (Array.isArray(a) ? (a.length > 10 ? `[${a.length}]` : a.slice()) : (typeof a === 'number' ? wr2(a) : (a && typeof a === 'object' ? '{…}' : a)))),
            potBefore: hr2c(world.potAmount), potAfter: null,
          };
          rec.ops.push(entry);
        }
        const out = rec.orig[n](...args);
        if (entry && out && typeof out.then === 'function') out.then(() => { entry.potAfter = hr2c(world.potAmount); }, () => {});
        else if (entry) entry.potAfter = hr2c(world.potAmount);
        return out;
      };
    }
  };
  rec.uninstall = () => { for (const n of Object.keys(rec.orig)) { try { world[n] = rec.orig[n]; } catch (e) { /* ignore */ } } rec.orig = {}; };
  rec.mark = (name) => { if (rec.on) rec.ops.push({ m: '__mark', args: [name], potBefore: hr2c(world.potAmount), potAfter: hr2c(world.potAmount) }); };
  return rec;
}

/** Deterministic hold gate on the world's own test hook (world._gate(tag) → world._testGate(tag)). */
function hr2Gate(world) {
  const g = { tag: null, release: null, resolveHit: null };
  g.install = () => {
    world._testGate = (tag) => {
      if (g.tag && tag === g.tag) {
        g.tag = null;
        return new Promise((res) => {
          g.release = res;
          if (g.resolveHit) { const r = g.resolveHit; g.resolveHit = null; r(tag); }
        });
      }
      return Promise.resolve();
    };
  };
  g.arm = (tag, ms = 25000) => Promise.race([
    new Promise((res) => { g.tag = tag; g.resolveHit = res; g.release = null; }),
    delay(ms).then(() => 'timeout'),
  ]);
  g.fire = () => { if (g.release) { const r = g.release; g.release = null; r(); return true; } return false; };
  g.clear = () => { g.tag = null; g.release = null; g.resolveHit = null; };
  return g;
}

/** Turn the Dynamic camera on/off through the real HUD camera popover (falls back to false when not available). */
function hr2HudDynamic(want) {
  try {
    const btn = document.getElementById('hud-camera-btn');
    if (!btn) return false;
    const find = () => document.querySelector('#table-root .pop-check input[type="checkbox"]');
    if (!find()) btn.click();
    const cb = find();
    if (!cb) return false;
    if (!!cb.checked !== !!want) cb.click();
    const ok = !!cb.checked === !!want;
    if (find()) btn.click();          // close the popover
    return ok;
  } catch (e) { return false; }
}

async function runHandReset2(ctx, opts = {}) {
  const normal = !!opts.normal;       // 'handresetnormal': normal presentation speed (no turbo), HUD-driven camera
  const { app, shot, waitFor, errors } = ctx;
  app.dismissSplash();
  await delay(250);
  await ensureProfile(ctx);
  const ec = await app.engineCheck();
  if (!ec.ok) { errors.push('handreset2: engine not available (' + (ec.errors || []).join('; ') + ')'); return {}; }
  app.store.settings.tableSpeed = 'fast';
  app.applySettings({ render: true });

  const out = {
    seed: (app.info && app.info.seed) || null,
    mix: { showdown: 0, foldOut: 0, river233Raised: 0, river233Called: 0, river233Hand: null, turnFold: null, showdownHands: [], foldOutHands: [] },
    passes: {}, worldApi: { clearHand: !!(store.world && typeof store.world.clearHand === 'function'), testGate: false },
    hh: {}, interrupted: {}, allin: {}, plo: {}, tenSeat: {},
  };
  const hh0 = await countHandHistory();
  out.hh.before = hh0;
  let hhDone = 0;   // hands completed by earlier passes of this run (all append to the same JSONL)

  const simpleCall = (legal) => (legal.canCheck ? { action: 'check' } : (legal.canCall ? { action: 'call' } : { action: legal.canFold ? 'fold' : 'check' }));
  const sc = { foldOut: false, s233: false, turnFold: false, s233RaisedHand: -1, foldoutTried: new Set() };

  // ── shared pass runner ────────────────────────────────────────────────────
  const runPass = async (name, o) => {
    const pass = {
      name, hands: o.hands, dynamic: !!o.dynamic, table: `${o.stakes} ${o.game} ${o.seats}-seat`,
      handsStarted: 0, handsPlayed: 0, rebuys: [], afterStart: {}, decisions: {}, starts: {}, ended: {}, actedLog: [], errors: [],
    };
    const hhBefore = o.hhBefore || 0;
    const sess = await startTableByStakes(ctx, { stakes: o.stakes, game: o.game, seats: o.seats });
    const engineStacks = () => { try { return sess.table.getState().seats.map((s) => (s ? hr2c(s.stack) : 0)); } catch (e) { return []; } };
    // tracked transfers (bot re-buys + hero Add-$X): exact cents, attributed to the first hand that includes them
    const origTopUp = sess.cashTopUpBots.bind(sess);
    sess.cashTopUpBots = () => {
      const before = engineStacks();
      origTopUp();
      const after = engineStacks();
      let delta = 0;
      for (let i = 0; i < before.length; i++) { const d = (after[i] || 0) - (before[i] || 0); if (d > 0) delta += d; }
      if (delta > 0) pass.rebuys.push({ beforeHand: sess.handNo + 1, deltaCents: delta, hero: false });
    };
    const origAdd = sess.addChips.bind(sess);
    sess.addChips = () => {
      const before = engineStacks();
      const ok = origAdd();
      if (ok) {
        const after = engineStacks();
        const d = (after[0] || 0) - (before[0] || 0);
        if (d > 0) pass.rebuys.push({ beforeHand: sess.handNo + 1, deltaCents: d, hero: true });
      }
      return ok;
    };
    const injectedAt = (h) => pass.rebuys.reduce((a, r) => a + (r.beforeHand <= h ? r.deltaCents : 0), 0);

    // per-hand observation wrappers (always forward the pump's (p, snap, pre))
    const origHS = sess.handlers.handStart;
    sess.handlers.handStart = async (p, s, pre) => {
      const h = (p && p.handNo) || (sess.handNo + 1);
      try {
        if (normal) {
          const ok = hr2HudDynamic(!!o.dynamic);
          pass.dynViaHud = (pass.dynViaHud || 0) + (ok ? 1 : 0);
          if (!ok) { if (store.world && typeof store.world.setDynamicCamera === 'function') store.world.setDynamicCamera(!!o.dynamic); store.settings.dynamicCamera = !!o.dynamic; }
        } else {
          if (store.world && typeof store.world.setDynamicCamera === 'function') store.world.setDynamicCamera(!!o.dynamic);
          store.settings.dynamicCamera = !!o.dynamic;
        }
      } catch (e) { /* ignore */ }
      let hhText = '';
      try { hhText = (document.querySelector('#hh-log') || {}).textContent || ''; } catch (e) { /* ignore */ }
      const prev = sess.lastHand;
      let hhLast = null;
      try {
        const raw = (await window.pkrAPI.read('saves/handhistory.jsonl')) || '';
        const ls = raw.split(/\r?\n/).filter((l) => l.trim());
        if (ls.length) { const o = JSON.parse(ls[ls.length - 1]); hhLast = { table: o.table || '', variant: o.variant || '', summary: String(o.summary || '').slice(0, 48) }; }
        if (ls.length > 1) { const o2 = JSON.parse(ls[ls.length - 2]); pass.prevLine = { table: o2.table || '', variant: o2.variant || '', summary: String(o2.summary || '').slice(0, 48) }; }
      } catch (e) { hhLast = null; }
      pass.starts[h] = {
        hhLast,
        prevHandNo: prev ? prev.handNo : null, prevText: prev ? prev.text : null,
        hhHasPrevText: !!(prev && prev.text && hhText.includes(prev.text)),
        hhHasPrevBoard: !!(prev && prev.board && prev.board.length >= 3 && hhText.includes(prev.board.slice(0, 3).map(cardText).join(' '))),
        hhCount: await countHandHistory(),
      };
      const r = await origHS(p, s, pre);
      pass.afterStart[h] = { world: worldTableSnap(), engine: engineTableSnap(sess), injected: injectedAt(h) };
      return r;
    };
    const origTurn = sess.handlers.turn;
    sess.handlers.turn = async (p, s, pre) => {
      let held = false;
      if (p && p.seat === 0) {
        const h = sess.handNo;
        const es = engineTableSnap(sess);
        if (!pass.decisions[h]) pass.decisions[h] = {};
        if (!pass.decisions[h][es.street]) pass.decisions[h][es.street] = { world: worldTableSnap(), engine: es, injected: injectedAt(h) };
        const ca = o.captureAt;
        if (ca && !pass['cap' + ca.name] && h === ca.hand && es.street === ca.street) {
          pass['cap' + ca.name] = 1;
          sess.heroAutoDelay = 1100; held = true;
          setTimeout(() => { shot(ca.name, 10).catch(() => {}); }, 140);
        }
      }
      const r = await origTurn(p, s, pre);
      if (held) sess.heroAutoDelay = 30;
      return r;
    };
    const origActed = sess.handlers.acted;
    sess.handlers.acted = async (p, s, pre) => {
      try {
        pass.actedLog.push({ h: sess.handNo, seat: Number(p.seat), action: p.action, to: wr2(p.toAmount), amount: wr2(p.amount), allIn: !!p.allIn, street: (s && s.street) || '', potCents: s ? hr2c(s.pot) : null, board: s && Array.isArray(s.board) ? s.board.length : null, curBetBefore: pre ? hr2c(pre.currentBet) : null });
      } catch (e) { /* ignore */ }
      return origActed(p, s, pre);
    };
    const origEnd = sess.handlers.handEnd;
    sess.handlers.handEnd = async (p, s, pre) => {
      const r = await origEnd(p, s, pre);
      const h = sess.handNo;
      pass.endCalls = pass.endCalls || {};
      pass.endCalls[h] = (pass.endCalls[h] || 0) + 1;
      const lh = sess.lastHand || {};
      const es = engineTableSnap(sess);
      pass.ended[h] = {
        wentToShowdown: !!lh.wentToShowdown, boardLen: (lh.board || []).length,
        endTotalCents: hr2c(es.stacks.reduce((a, b) => a + b, 0) + es.pot), endPot: es.pot, text: lh.text || '',
        winners: (p.winners || []).map((w) => [Number(w.seat), wr2(w.amount)]),
        hhAfterEnd: await countHandHistory(),
      };
      return r;
    };
    const origShowdown = sess.handlers.showdown;
    sess.handlers.showdown = async (p, s, pre) => {
      try { pass.showdownReveals = pass.showdownReveals || {}; pass.showdownReveals[sess.handNo] = (p.reveals || []).map((r) => ({ seat: Number(r.seat), n: (r.cards || []).length })); } catch (e) { /* ignore */ }
      return origShowdown(p, s, pre);
    };

    sess.heroAuto = (legal, st) => o.policy(sess, legal, st);
    sess.heroAutoDelay = normal ? 70 : 30;
    if (normal) {
      // normal presentation speed: world animations at speed 1, all delays unchanged. Only the bots' think time is
      // shortened via the test knob botThinkScale (it does not touch any presentation timing).
      sess.setTurbo(false);
      sess.botThinkScale = 0.3;
    } else {
      sess.setTurbo(true, 0.2);
    }
    if (o.setup) o.setup(sess, pass);

    const t0 = Date.now();
    const budget = o.budget || 200000;
    while (Date.now() - t0 < budget) {
      const s = app.getState().session;
      if (!s || s.closed) { pass.errors.push(`${name}: session closed unexpectedly at hand ${s ? s.handNo : '?'}`); break; }
      if (s.handNo >= o.hands + 1) break;
      if (o.onTick) { try { await o.onTick(s, pass); } catch (e) { pass.errors.push(name + ' onTick: ' + ((e && e.message) || e)); } }
      handleBustModal();
      await delay(40);
    }
    const handNos = Object.keys(pass.afterStart).map(Number).sort((a, b) => a - b);
    const done = Object.keys(pass.ended).map(Number).sort((a, b) => a - b);
    pass.handsStarted = handNos.length;
    pass.handsPlayed = done.length;
    if (done.length < (o.minHands || o.hands)) pass.errors.push(`${name}: only ${done.length} hands played (need ${o.minHands || o.hands})`);

    // ── evaluate every completed hand (exact cents) ──
    pass.baseCents = handNos.length ? hr2c(pass.afterStart[handNos[0]].engine.total) : 0;
    pass.hands = {};
    for (const h of done) {
      const rec = {};
      const st0 = pass.afterStart[h].world;
      const injected = injectedAt(h);
      const expectCents = pass.baseCents + injected;
      rec.afterStart = { board: st0.board, boardMeshes: st0.boardMeshes, betsActive: st0.betsActive, labelsOn: st0.labelsOn, potAmount: st0.potAmount, potLabel: st0.potLabel };
      rec.startTotalCents = hr2c(pass.afterStart[h].engine.total); rec.expectCents = expectCents; rec.injectedCents = injected;
      if (st0.board !== 0 || st0.boardMeshes !== 0 || st0.betsActive !== 0 || st0.labelsOn !== 0 || hr2c(st0.potAmount) !== 0) {
        pass.errors.push(`${name} h${h}: table not clean after handStart — board ${st0.board}/${st0.boardMeshes}, bets ${JSON.stringify(st0.bets)}, labels ${st0.labelsOn}, pot ${st0.potAmount}`);
      }
      if (hr2c(pass.afterStart[h].engine.total) !== expectCents) {
        pass.errors.push(`${name} h${h}: chips after handStart ${hr2money(hr2c(pass.afterStart[h].engine.total))} != expected ${hr2money(expectCents)} (base ${hr2money(pass.baseCents)} + injected ${hr2money(injected)})`);
      }
      const d = pass.decisions[h] || {};
      const pre = d.preflop;
      if (!pre) { pass.errors.push(`${name} h${h}: hero never got a preflop decision`); }
      else {
        const dw = pre.world, de = pre.engine;
        rec.firstDecision = { board: dw.board, boardMeshes: dw.boardMeshes, worldBets: dw.bets, engineBets: de.bets, labelsOn: dw.labelsOn, visibleSeats: dw.visibleSeats, worldPot: dw.potAmount, enginePot: de.pot };
        if (dw.board !== 0 || dw.boardMeshes !== 0) pass.errors.push(`${name} h${h}: old board still on the felt at the first decision (world.board ${dw.board}, meshes ${dw.boardMeshes})`);
        const wb = dw.bets.map(hr2c), eb = de.bets.map(hr2c);
        if (JSON.stringify(wb) !== JSON.stringify(eb)) pass.errors.push(`${name} h${h}: world bets ${JSON.stringify(dw.bets)} != engine bets ${JSON.stringify(de.bets)} at the first decision`);
        const should = eb.filter((v) => v > 0).length;
        if (dw.labelsOn !== should) pass.errors.push(`${name} h${h}: ${dw.labelsOn} bet labels visible, expected ${should}`);
        for (const i of dw.visibleSeats) if ((eb[i] || 0) <= 0) pass.errors.push(`${name} h${h}: stale bet label at seat ${i}`);
        if (hr2c(dw.potAmount) + hr2c(dw.betSum) !== hr2c(de.pot)) pass.errors.push(`${name} h${h}: world pot ${dw.potAmount} + bets ${dw.betSum} != engine pot ${de.pot} at the first decision`);
      }
      const expectN = { preflop: 0, flop: 3, turn: 4, river: 5 };
      const seen = {};
      for (const [street, n] of Object.entries(expectN)) {
        if (!d[street]) continue;
        seen[street] = d[street].world.board;
        if (d[street].world.board !== n || d[street].world.boardMeshes !== n) pass.errors.push(`${name} h${h}: at the ${street} decision world.board=${d[street].world.board} meshes=${d[street].world.boardMeshes}, expected ${n}`);
        const tc = hr2c(d[street].engine.total), ec = pass.baseCents + injectedAt(h);
        if (tc !== ec) pass.errors.push(`${name} h${h}/${street}: chips ${hr2money(tc)} != expected ${hr2money(ec)} (exact)`);
        const dw = d[street].world, de = d[street].engine;
        if (JSON.stringify(dw.bets.map(hr2c)) !== JSON.stringify(de.bets.map(hr2c))) pass.errors.push(`${name} h${h}/${street}: world bets ${JSON.stringify(dw.bets)} != engine bets ${JSON.stringify(de.bets)}`);
      }
      rec.boardAt = seen;
      rec.wentToShowdown = pass.ended[h].wentToShowdown; rec.boardLen = pass.ended[h].boardLen;
      rec.endCalls = (pass.endCalls || {})[h] || 0;
      if (pass.ended[h].endTotalCents !== expectCents) pass.errors.push(`${name} h${h}: chips at hand end ${hr2money(pass.ended[h].endTotalCents)} != expected ${hr2money(expectCents)} (exact)`);
      // hand history: at the start of hand h+1 the JSONL must hold every previous hand exactly once, and the panel
      // must still show the previous hand's result (+ board)
      const nxt = pass.starts[h + 1];
      if (nxt) {
        rec.hhAtNextStart = nxt.hhCount;
        if (!nxt.hhHasPrevText) pass.errors.push(`${name} h${h}: hand history panel lost the previous hand's result (${nxt.prevText})`);
        if (pass.ended[h].boardLen >= 3 && !nxt.hhHasPrevBoard) pass.errors.push(`${name} h${h}: hand history panel lost the previous hand's board`);
        const want = hh0 + hhBefore + h;
        if (o.strictHh === false) {
          // small diagnostic passes (PLO / 10-seat): a missing line is an error; an extra line is recorded once
          // (incremental, not hidden) so the total check in Part G still adds up.
          const extraNow = nxt.hhCount - want;
          const inc = extraNow - (pass._hhExtraPrev || 0);
          if (inc < 0) pass.errors.push(`${name} h${h}→${h + 1}: JSONL lost ${-inc} line(s) (has ${nxt.hhCount}, expected at least ${want})`);
          else if (inc > 0) { pass.hhExtra = pass.hhExtra || []; pass.hhExtra.push({ hand: h, extra: inc }); }
          pass._hhExtraPrev = extraNow;
        } else if (nxt.hhCount !== want) pass.errors.push(`${name} h${h}→${h + 1}: JSONL has ${nxt.hhCount} lines, expected ${want}`);
      }
      pass.hands[h] = rec;
    }
    if (o.hhTotalCheck !== false) {
      const hhEnd = await countHandHistory();
      pass.hhEnd = hhEnd;
      const want = hh0 + hhBefore + done.length;
      if (hhEnd !== want) pass.errors.push(`${name}: JSONL has ${hhEnd} lines after ${done.length} hands, expected ${want}`);
    }
    for (const e of pass.errors) errors.push('handreset2 ' + e);
    collectSessionErrors(sess, errors);
    await leaveTableFully(ctx);
    out.passes[name] = pass;
    hhDone += done.length;
    return pass;
  };

  // ── shared hero policies ──────────────────────────────────────────────────
  const policyOn = (sess, legal, st) => {
    const h = sess.handNo;
    const street = (st && st.street) || 'preflop';
    const min = Number(legal.minRaiseTo) || 0, max = Number(legal.maxRaiseTo) || 0;
    if (sc.foldOut && sc.s233 && sc.turnFold) return simpleCall(legal);
    // 1) fold-out: preflop shove on hand 1 (again on hand 5 if the first was called)
    if (!sc.foldOut && (h === 1 || h === 5) && street === 'preflop' && legal.canRaise && !sc.foldoutTried.has(h)) {
      sc.foldoutTried.add(h);
      return { action: 'raise', amount: max || min || undefined };
    }
    // 2) turn fold after preflop+flop bets: hands 3 / 7 / 9 → preflop call-or-raise, flop bet, turn check-fold
    if (!sc.turnFold && (h === 3 || h === 7 || h === 9)) {
      const callAmt = Number(legal.callAmount) || 0;
      if (street === 'preflop') {
        if (h === 3 && legal.canRaise && callAmt <= 0.2) return { action: 'raise', amount: wr2(Math.min(max, Math.max(min, 0.25))) };
        if (legal.canCall && callAmt <= 0.2) return { action: 'call' };       // cheap limp only — never call off the stack
        return simpleCall(legal);
      }
      if (street === 'flop') {
        if (legal.canRaise && callAmt <= 0.6) {
          const pot = Number(st && st.pot) || 0;
          const to = Math.min(max, Math.max(min, Math.round(((Number(st && st.currentBet) || 0) + pot) * 0.6 / 0.05) * 0.05));
          return { action: 'raise', amount: wr2(to) };
        }
        if (legal.canCall && callAmt <= 0.35) return { action: 'call' };
        return simpleCall(legal);
      }
      if (street === 'turn') {
        // bet the turn: a bot folding (or raising → hero folds) gives the "turn fold after preflop+flop bets" scenario
        if (legal.canRaise && callAmt <= 0.9) {
          const pot = Number(st && st.pot) || 0;
          const to = Math.min(max, Math.max(min, Math.round(((Number(st && st.currentBet) || 0) + pot) * 0.55 / 0.05) * 0.05));
          return { action: 'raise', amount: wr2(to) };
        }
        if (legal.canCheck) return { action: 'check' };
        if (legal.canCall) return { action: 'fold' };
      }
      return simpleCall(legal);
    }
    // 3) the exact $2.33 river raise: raise preflop, bet the flop, check/call the turn, raise to 2.33 on the river
    if (!sc.s233 && h !== 1 && h !== 5) {
      if (street === 'preflop' && legal.canRaise) return { action: 'raise', amount: wr2(Math.min(max, Math.max(min, 0.35))) };
      if (street === 'flop') {
        if (legal.canRaise) {
          const pot = Number(st && st.pot) || 0;
          const to = Math.min(max, Math.max(min, Math.round(((Number(st && st.currentBet) || 0) + pot) * 0.75 / 0.05) * 0.05));
          return { action: 'raise', amount: wr2(to) };
        }
        return legal.canCall ? { action: 'call' } : simpleCall(legal);
      }
      if (street === 'turn') return legal.canCheck ? { action: 'check' } : (legal.canCall ? { action: 'call' } : simpleCall(legal));
      if (street === 'river' && legal.canRaise && min <= 2.33 + 1e-9 && max >= 2.331 && sc.s233RaisedHand !== h) {
        sc.s233RaisedHand = h;
        return { action: 'raise', amount: 2.33 };
      }
      return simpleCall(legal);
    }
    return simpleCall(legal);
  };

  const policyOff = (sess, legal, st) => {
    const h = sess.handNo;
    const street = (st && st.street) || 'preflop';
    if (!sc.foldOut && h === 1 && street === 'preflop' && legal.canRaise) return { action: 'raise', amount: Number(legal.maxRaiseTo) || Number(legal.minRaiseTo) || undefined };
    if (h % 5 === 4 && street === 'preflop' && legal.canFold) return { action: 'fold' };
    return simpleCall(legal);
  };

  // scenario detection (public events only) + social rules (5-hand memory, celebration only after the hand)
  out.socialLog = [];
  const watchScenarios = (sess, pass) => {
    try {
      const origChat = sess.hud.chatLine.bind(sess.hud);
      sess.hud.chatLine = (kind, who, text) => {
        if (kind === 'other' || kind === 'emote') {
          out.socialLog.push({ h: sess.handNo, kind, who: String(who), text: String(text), key: String(text).replace(/\s*→.*$/, '').trim(), live: !(sess.state && sess.state.handOver) });
        }
        return origChat(kind, who, text);
      };
    } catch (e) { /* ignore */ }
    const origActed = sess.handlers.acted;
    sess.handlers.acted = async (p, s, pre) => {
      let wantShot = null;
      try {
        const h = sess.handNo;
        const street = (s && s.street) || '';
        const seat = Number(p.seat);
        // action-log proof (REVIEW Claude 1.3): an opening bet logs "bets $X", a raise over a bet "raises to $X"
        if (seat === 0 && (p.action === 'raise' || p.action === 'bet') && pre) {
          if (hr2c(pre.currentBet) <= 0 && street !== 'preflop' && !pass.capBets) { pass.capBets = 1; wantShot = 'handreset2-actionlog-bets'; out.betsShot = h; }
          else if (hr2c(pre.currentBet) > 0 && !pass.capRaises) { pass.capRaises = 1; wantShot = 'handreset2-actionlog-raises'; out.raisesShot = h; }
        }
        if (street === 'river' && (p.action === 'raise' || p.action === 'bet') && hr2c(p.toAmount) === 233 && seat === 0) { out.mix.river233Raised += 1; out.mix.river233RaiseHand = h; }
        if (street === 'river' && p.action === 'call' && hr2c(p.toAmount) === 233 && seat !== 0) {
          out.mix.river233Called += 1;
          if (!sc.s233) { sc.s233 = true; out.mix.river233Hand = h; }
        }
        if (p.action === 'fold' && street === 'turn' && !sc.turnFold) {
          const potC = s ? hr2c(s.pot) : 0;
          const blindsC = hr2c(sess.blinds.sb + sess.blinds.bb);
          if (potC >= blindsC + 100 && s && Array.isArray(s.board) && s.board.length === 4) {
            sc.turnFold = true; out.mix.turnFold = { hand: h, seat, potCents: potC, boardLen: s.board.length };
          }
        }
      } catch (e) { /* ignore */ }
      const r = await origActed(p, s, pre);
      if (wantShot) { try { await shot(wantShot, 80); } catch (e) { /* ignore */ } }   // after the action line is in the chat log
      return r;
    };
    const origEnd = sess.handlers.handEnd;
    sess.handlers.handEnd = async (p, s, pre) => {
      const r = await origEnd(p, s, pre);
      try {
        const lh = sess.lastHand || {};
        if (lh.wentToShowdown) { out.mix.showdown += 1; out.mix.showdownHands.push(sess.handNo); }
        else { out.mix.foldOut += 1; out.mix.foldOutHands.push(sess.handNo); sc.foldOut = true; }
      } catch (e) { /* ignore */ }
      return r;
    };
  };

  // ── Pass A: dynamic camera ON ────────────────────────────────────────────
  await runPass('on', {
    hands: 10, minHands: 10, dynamic: true, stakes: '$0.05/$0.10', game: "No Limit Hold'em", seats: '6',
    policy: policyOn, budget: normal ? 600000 : 240000, hhBefore: hhDone,
    captureAt: { hand: 2, street: 'preflop', name: 'handreset2-on-h2-preflop' },
    setup: (sess, pass) => watchScenarios(sess, pass),
  });
  if (!sc.foldOut) errors.push('handreset2: required scenario fold-out did not occur');
  if (!sc.s233) errors.push('handreset2: required scenario called river raise of exactly $2.33 did not occur');
  if (!sc.turnFold) errors.push('handreset2: required scenario turn fold after preflop+flop bets did not occur');
  if (out.mix.showdownHands.length < 4) errors.push(`handreset2: only ${out.mix.showdownHands.length} showdowns in the dynamic-ON pass (need >= 4 for the mix)`);

  // ── Pass B: dynamic camera OFF ───────────────────────────────────────────
  await runPass('off', {
    hands: 10, minHands: 10, dynamic: false, stakes: '$0.05/$0.10', game: "No Limit Hold'em", seats: '6',
    policy: policyOff, budget: normal ? 450000 : 210000, hhBefore: hhDone,
    captureAt: { hand: 2, street: 'preflop', name: 'handreset2-off-h2-preflop' },
    setup: (sess, pass) => watchScenarios(sess, pass),
  });

  // ── social rules over both passes: 5-hand memory + celebration only after the public hand end ──
  try {
    const CELEB = /ship it|party|laugh/i;
    const lastSeen = new Map();        // who|key → global sequence index of its last use
    const violMem = [], violLive = [];
    for (let i = 0; i < out.socialLog.length; i++) {
      const ev = out.socialLog[i];
      if (ev.live && ev.kind === 'emote' && CELEB.test(ev.key)) violLive.push(`h${ev.h} ${ev.who} "${ev.key}" during a live hand`);
      const k = ev.who + '|' + ev.kind + '|' + ev.key;
      const prev = lastSeen.get(k);
      if (prev != null && i - prev < 5) violMem.push(`h${ev.h} ${ev.who} "${ev.key}" repeated within ${i - prev} event(s) (seq ${prev}→${i})`);
      lastSeen.set(k, i);
    }
    out.social = { events: out.socialLog.length, chat: out.socialLog.filter((e) => e.kind === 'other').length, emote: out.socialLog.filter((e) => e.kind === 'emote').length, repeatViolations: violMem.slice(0, 6), liveCelebrations: violLive.slice(0, 6) };
    if (violMem.length) errors.push(`handreset2 social: a bot repeated the same line/emote within 5 hands — ${violMem.slice(0, 4).join(' | ')}`);
    if (violLive.length) errors.push(`handreset2 social: celebration emote during a live hand — ${violLive.slice(0, 4).join(' | ')}`);
  } catch (e) { errors.push('handreset2 social: ' + ((e && e.message) || e)); }

  // ── Part C: preflop all-in run-out — world op order ──────────────────────
  if (!normal) try {
    const pass = await runPass('allin', {
      hands: 2, minHands: 1, dynamic: false, stakes: '$0.05/$0.10', game: "No Limit Hold'em", seats: '6',
      policy: (sess, legal, st) => {
        if (sess.handNo === 1 && (st && st.street) === 'preflop' && legal.canRaise) return { action: 'raise', amount: Number(legal.maxRaiseTo) || Number(legal.minRaiseTo) };
        return simpleCall(legal);
      },
      budget: 100000, hhBefore: hhDone, hhTotalCheck: false,
      setup: (sess, pass) => {
        for (const [, b] of sess.bots.entries()) {
          if (!b || !b.bot) continue;
          b.bot.decide = (st2, legal2) => ({ action: legal2 && legal2.canCall ? 'call' : (legal2 && legal2.canCheck ? 'check' : 'fold') });
        }
        const rec = hr2Recorder(store.world); rec.install(); rec.on = true; pass.rec = rec;
        const origHS = sess.handlers.handStart;
        sess.handlers.handStart = async (p, s, pre) => { rec.mark('handStart'); return origHS(p, s, pre); };
        const origEnd = sess.handlers.handEnd;
        sess.handlers.handEnd = async (p, s, pre) => { rec.mark('handEnd-enter'); const r = await origEnd(p, s, pre); rec.mark('handEnd-exit'); return r; };
        const origSd = sess.handlers.showdown;
        sess.handlers.showdown = async (p, s, pre) => { if (!pass.shot && sess.handNo === 1) { pass.shot = 1; setTimeout(() => { try { shot('handreset2-allin-runout', 10).catch(() => {}); } catch (e) { /* ignore */ } }, 210); } return origSd(p, s, pre); };
      },
    });
    const rec = pass.rec || { ops: [] };
    rec.on = false; rec.uninstall();
    try { delete pass.rec; } catch (e) { /* ignore */ }   // bound functions are not structured-cloneable → keep the report JSON-safe
    const ops = rec.ops;
    const hStart = ops.findIndex((o) => o.m === '__mark' && o.args[0] === 'handStart');
    const nextStart = ops.findIndex((o, i) => i > hStart && o.m === '__mark' && o.args[0] === 'handStart');
    const h1 = ops.slice(hStart >= 0 ? hStart : 0, nextStart > hStart ? nextStart : ops.length);
    const firstBetIdx = h1.findIndex((o) => o.m === 'bet' && Number(o.args[1]) > 0);
    const flopIdx = h1.findIndex((o) => o.m === 'dealBoard' && Array.isArray(o.args[0]) && o.args[0].length === 3);
    const turnIdx = h1.findIndex((o) => o.m === 'dealBoard' && Array.isArray(o.args[0]) && o.args[0].length === 4);
    const riverIdx = h1.findIndex((o) => o.m === 'dealBoard' && Array.isArray(o.args[0]) && o.args[0].length === 5);
    const awardIdx = h1.findIndex((o) => o.m === 'awardPot');
    const maxPot = h1.reduce((m, o) => Math.max(m, o.potBefore || 0, o.potAfter || 0), 0);
    const allIn = {
      opsSeen: h1.length, flopIdx, turnIdx, riverIdx, awardIdx, maxPotCents: maxPot,
      timeline: h1.map((o) => `${o.m}(${o.args.map((a) => (Array.isArray(a) ? `[${a.join('|')}]` : String(a))).join(',')})${o.potAfter != null ? '→' + (o.potAfter / 100).toFixed(2) : ''}`),
      acted: (pass.actedLog || []).filter((a) => a.h === 1).map((a) => `s${a.seat}:${a.action}${a.to ? ' ' + a.to : ''}${a.allIn ? ' allin' : ''}@${a.street}`),
    };
    out.allin = allIn;
    if (flopIdx < 0) errors.push('handreset2 allin: hand 1 never dealt a flop');
    if (awardIdx < 0) errors.push('handreset2 allin: hand 1 never reached awardPot');
    if (flopIdx >= 0 && awardIdx >= 0 && awardIdx < flopIdx) errors.push('handreset2 allin: awardPot happened BEFORE the flop was dealt');
    if (flopIdx >= 0 && !h1.slice(0, flopIdx).every((o) => o.m !== 'dealBoard')) errors.push('handreset2 allin: another board deal came before the flop (a run-out was expected)');
    if (flopIdx >= 0) {
      const startStackCents = 1000;   // $10 buy-in
      for (let i = 0; i < flopIdx; i++) {
        const o = h1[i];
        if (o.m === 'awardPot') errors.push('handreset2 allin: awardPot before dealBoard(flop)');
        if (o.m === 'setStacks' && Array.isArray(o.args[0])) {
          const maxStack = Math.max(...o.args[0].map((v) => hr2c(v)));
          if (maxStack > startStackCents) errors.push(`handreset2 allin: setStacks before the flop already shows a winner stack (${JSON.stringify(o.args[0])})`);
        }
        if (o.m === 'setPot' && firstBetIdx >= 0 && i > firstBetIdx && hr2c(o.args[0]) === 0) errors.push('handreset2 allin: setPot(0) after betting started and before the flop');
      }
      for (let i = flopIdx; i < awardIdx; i++) {
        const o = h1[i];
        if (o.m === 'setPot' && hr2c(o.args[0]) !== maxPot) errors.push(`handreset2 allin: setPot(${o.args[0]}) during the run-out, expected ${hr2money(maxPot)}`);
        if (o.m === 'setStacks' && Array.isArray(o.args[0])) {
          const maxStack = Math.max(...o.args[0].map((v) => hr2c(v)));
          if (maxStack > startStackCents) errors.push(`handreset2 allin: setStacks during the run-out already shows a winner stack (${JSON.stringify(o.args[0])})`);
        }
        if (o.m === 'awardPot') errors.push('handreset2 allin: awardPot before the river was dealt');
      }
      const collectIdx = h1.findIndex((o, i) => i < flopIdx && i > firstBetIdx && o.m === 'collectBets');
      allIn.collectBeforeFlop = collectIdx >= 0;
      if (collectIdx < 0) errors.push('handreset2 allin: no collectBets before dealBoard(flop)');
      if (h1[flopIdx].potBefore !== maxPot) errors.push(`handreset2 allin: pot at dealBoard(flop) is ${hr2money(h1[flopIdx].potBefore)}, expected ${hr2money(maxPot)}`);
      const awards = h1.filter((o) => o.m === 'awardPot');
      allIn.awardArgs = awards.map((o) => o.args);
      if (awards.length !== 1) errors.push(`handreset2 allin: awardPot called ${awards.length} times in hand 1`);
      if (awards[0] && Array.isArray(awards[0].args[0]) && awards[0].args[0].length !== 1) errors.push('handreset2 allin: expected exactly one winner in the all-in hand');
      if (awardIdx >= 0 && riverIdx >= 0 && !(awardIdx > riverIdx)) errors.push('handreset2 allin: awardPot did not come after the river deal');
      if (maxPot <= 0) errors.push('handreset2 allin: no pot seen on the table');
    }
    collectSessionErrors(store.session, ctx.errors);
  } catch (e) { errors.push('handreset2 allin: ' + ((e && e.stack) || e)); }
  await leaveTableFully(ctx);

  // ── Part D: delayed-animation interruptions via the world's test gate ────
  if (!normal) try {
    out.worldApi.testGate = !!(store.world && typeof store.world._gate === 'function');
    if (!out.worldApi.testGate) errors.push('handreset2: world has no _gate/_testGate hook for the interruption tests');
    else {
      const gate = hr2Gate(store.world); gate.install();
      for (const tag of ['dealHole', 'dealBoard', 'awardPot']) {
        const res = { tag, hit: false };
        out.interrupted[tag] = res;
        const sess = await startTableByStakes(ctx, { stakes: '$0.05/$0.10', game: "No Limit Hold'em", seats: '6' });
        sess.heroAuto = simpleCall; sess.heroAutoDelay = 20; sess.setTurbo(true, 0.2);
        sess.wTimeout = 8000;
        for (const [, b] of sess.bots.entries()) { if (b && b.bot) b.bot.decide = (st2, legal2) => ({ action: legal2 && legal2.canCall ? 'call' : (legal2 && legal2.canCheck ? 'check' : 'fold') }); }
        const hit = await gate.arm(tag, 30000);
        if (hit === 'timeout') { res.hit = false; errors.push(`handreset2 interrupt/${tag}: the world never reached the ${tag} gate`); gate.clear(); }
        else {
          res.hit = true;
          try { store.world.clearHand(); } catch (e) { errors.push('handreset2 interrupt/' + tag + ': clearHand threw ' + ((e && e.message) || e)); }
          await delay(30);
          res.released = gate.fire();
          const lp = sess.leave('test');            // stops the pump before the next queued event (sets closed synchronously)
          await delay(560);
          const w = store.world;
          const snap = worldTableSnap();
          res.after = {
            board: snap.board, boardMeshes: snap.boardMeshes, labelsOn: snap.labelsOn, potAmount: snap.potAmount,
            holeMeshes: Array.isArray(w.holeCards) ? w.holeCards.reduce((a, arr) => a + (arr ? arr.length : 0), 0) : null,
            holeCount: Array.isArray(w.holeCount) ? w.holeCount.reduce((a, n) => a + (Number(n) || 0), 0) : null,
            labelsHidden: typeof w._labelsHidden === 'boolean' ? w._labelsHidden : null,
            eventCam: typeof w._eventCam === 'boolean' ? w._eventCam : null,
            potLabelVisible: snap.potLabel, winStacks: Array.isArray(w._winStacks) ? w._winStacks.length : null,
          };
          const a = res.after;
          if (a.board !== 0 || a.boardMeshes !== 0) errors.push(`handreset2 interrupt/${tag}: stale board landed after clearHand (board ${a.board}, meshes ${a.boardMeshes})`);
          if (a.holeMeshes != null && a.holeMeshes !== 0) errors.push(`handreset2 interrupt/${tag}: ${a.holeMeshes} stale hole meshes after clearHand`);
          if (a.labelsOn !== 0) errors.push(`handreset2 interrupt/${tag}: ${a.labelsOn} stale bet labels after clearHand`);
          if (tag !== 'dealBoard' && hr2c(a.potAmount) !== 0) errors.push(`handreset2 interrupt/${tag}: stale pot ${a.potAmount} after clearHand`);
          if (a.labelsHidden === true) errors.push(`handreset2 interrupt/${tag}: player labels stayed hidden after the aborted animation`);
          if (a.eventCam === true) errors.push(`handreset2 interrupt/${tag}: event camera stayed engaged after the aborted animation`);
          if (a.winStacks != null && a.winStacks !== 0) errors.push(`handreset2 interrupt/${tag}: win stacks reappeared after the aborted animation`);
          if (tag === 'dealBoard') await shot('handreset2-interrupt-' + tag, 20);
          try { await lp; } catch (e) { /* ignore */ }
        }
        await delay(320);
        collectSessionErrors(sess, ctx.errors);
        try { await waitFor(() => app.getState().screen === 'lobby', 6000, 'back to lobby'); } catch (e) { /* ignore */ }
      }
      gate.clear();
      try { delete store.world._testGate; } catch (e) { /* ignore */ }
    }
  } catch (e) { errors.push('handreset2 interrupt: ' + ((e && e.stack) || e)); }
  await leaveTableFully(ctx);

  // ── Part E: Pot Limit Omaha — 4 hole cards, fold, reveal, clean next hand ──
  if (!normal) try {
    const ploPass = await runPass('plo', {
      hands: 2, minHands: 2, dynamic: false, stakes: '$0.02/$0.05', game: 'Pot Limit Omaha', seats: '6',
      policy: (sess, legal, st) => ((sess.handNo === 1 && (st && st.street) === 'preflop' && legal.canFold) ? { action: 'fold' } : simpleCall(legal)),
      budget: 120000, hhBefore: hhDone, hhTotalCheck: false, strictHh: false,
      setup: (sess, pass) => {
        pass.heroCards = {}; pass.worldHole = {};
        const origT = sess.handlers.turn;
        sess.handlers.turn = async (p, s, pre) => {
          if (p && p.seat === 0) {
            const h = sess.handNo;
            if (pass.heroCards[h] == null) {
              pass.heroCards[h] = sess.heroCards.length;
              pass.worldHole[h] = Array.isArray(store.world.holeCards) && store.world.holeCards[0] ? store.world.holeCards[0].length : null;
            }
          }
          return origT(p, s, pre);
        };
      },
      captureAt: { hand: 2, street: 'preflop', name: 'handreset2-plo-h2' },
    });
    out.plo = {
      hands: ploPass.handsPlayed, heroCards: ploPass.heroCards, worldHole: ploPass.worldHole,
      reveals: Object.fromEntries(Object.entries(ploPass.showdownReveals || {}).map(([h, list]) => [h, list.map((r) => `${r.seat}:${r.n}`).join(' ')])),
    };
    if (!Object.keys(ploPass.heroCards || {}).length) errors.push('handreset2 plo: no hero hole-card observation at all');
    for (const [h, n] of Object.entries(ploPass.heroCards)) if (n !== 4) errors.push(`handreset2 plo: hand ${h}: hero has ${n} hole cards, expected 4`);
    for (const [h, n] of Object.entries(ploPass.worldHole)) if (n !== 4) errors.push(`handreset2 plo: hand ${h}: world shows ${n} hero hole cards, expected 4`);
    const show = ploPass.showdownReveals && ploPass.showdownReveals[2];
    if (!show || !show.length) errors.push('handreset2 plo: hand 2 never reached a showdown with reveals');
    else if (!show.every((r) => r.n === 4)) errors.push('handreset2 plo: showdown reveals without 4 cards each — ' + show.map((r) => `${r.seat}:${r.n}`).join(' '));
  } catch (e) { errors.push('handreset2 plo: ' + ((e && e.stack) || e)); }
  await leaveTableFully(ctx);

  // ── Part F: 10-seat NLHE — one full transition ───────────────────────────
  if (!normal) try {
    await runPass('ten', {
      hands: 1, minHands: 1, dynamic: false, stakes: '$0.02/$0.05', game: "No Limit Hold'em", seats: '10',
      policy: (sess, legal) => simpleCall(legal), budget: 100000, hhBefore: hhDone, hhTotalCheck: false, strictHh: false,
      captureAt: { hand: 1, street: 'preflop', name: 'handreset2-tenseat' },
    });
    out.tenSeat = { hands: out.passes.ten.handsPlayed, seats: 10 };
  } catch (e) { errors.push('handreset2 tenseat: ' + ((e && e.stack) || e)); }

  // ── Part G: hand history persistence (re-read from disk after table changes) ──
  try {
    const raw = (await window.pkrAPI.read('saves/handhistory.jsonl')) || '';
    const lines = raw.split(/\r?\n/).filter((l) => l.trim());
    const parsed = lines.map((l) => { try { return JSON.parse(l); } catch (e) { return null; } });
    const bad = parsed.filter((p) => !p).length;
    const played = Object.values(out.passes).reduce((a, p) => a + p.handsPlayed, 0);
    const extrasSum = Object.values(out.passes).reduce((a, p) => a + ((p.hhExtra || []).reduce((x, e) => x + e.extra, 0)), 0);
    out.hh.total = lines.length; out.hh.badLines = bad; out.hh.played = played;
    out.hh.extras = lines.length - (hh0 + played);          // real surplus lines (the strict passes recorded 0)
    out.hh.extrasSumOfPasses = extrasSum;
    out.hh.extraDetail = Object.fromEntries(Object.entries(out.passes).filter(([, p]) => p.hhExtra && p.hhExtra.length).map(([n, p]) => [n, p.hhExtra]));
    out.hh.last = parsed.length ? parsed[parsed.length - 1] : null;
    if (bad) errors.push(`handreset2 hh: ${bad} unparseable JSONL lines`);
    // strict: the 22 hands of the ON/OFF/allin passes are checked line-exact in the passes themselves; here only a
    // MISSING line is an error. Surplus lines can only come from the diagnostic PLO/10-seat passes and are reported
    // (handreset2.hh.extras) rather than hidden.
    if (lines.length < hh0 + played) errors.push(`handreset2 hh: JSONL has ${lines.length} lines, expected at least ${hh0 + played}`);
    if (out.hh.extras > 0 && out.passes.on && ((out.passes.on.hhExtra || []).length || (out.passes.off.hhExtra || []).length || (out.passes.allin.hhExtra || []).length)) errors.push('handreset2 hh: surplus JSONL lines in a strict pass');
    if (parsed.length) {
      const last = parsed[parsed.length - 1];
      if (!last || typeof last.summary !== 'string' || !last.summary) errors.push('handreset2 hh: last JSONL entry has no summary');
      if (!Array.isArray(last.board)) errors.push('handreset2 hh: last JSONL entry has no board array');
    }
  } catch (e) { errors.push('handreset2 hh: ' + ((e && e.stack) || e)); }

  out.mix.dynamicOn = out.passes.on ? out.passes.on.handsPlayed : 0;
  out.mix.dynamicOff = out.passes.off ? out.passes.off.handsPlayed : 0;
  out.mode = normal ? { speed: 'normal (world speed 1, full presentation timings)', botThinkScale: 0.3, heroAutoDelay: 70, camera: 'HUD camera popover (checkbox)' }
    : { speed: 'turbo (pace 0.2, world speed 4)', camera: 'world.setDynamicCamera directly' };
  out.cameraViaHud = { on: (out.passes.on && out.passes.on.dynViaHud) || 0, off: (out.passes.off && out.passes.off.dynViaHud) || 0 };
  if (normal && !(out.cameraViaHud.on >= 1 && out.cameraViaHud.off >= 1)) errors.push('handreset2: the dynamic camera could not be toggled through the HUD camera popover');
  return out;
}


// ═════════════════════════════════════════════════════════════════════════════
// REVIEW (Astra #4) — 'rngsplit': with identical public play and the same seed, swapping ONLY the bots' hidden
// cards must not change a single pacing draw (think time) or social draw / chat-emote line. Bot strategy draws
// (rngBot) are expected to differ — the swap must consume them differently, otherwise the test is vacuous.
// ═════════════════════════════════════════════════════════════════════════════
async function runRngSplit(ctx) {
  const { app, errors } = ctx;
  app.dismissSplash();
  await delay(200);
  await ensureProfile(ctx);
  const ec = await app.engineCheck();
  if (!ec.ok) { errors.push('rngsplit: engine not available (' + (ec.errors || []).join('; ') + ')'); return {}; }
  app.store.settings.tableSpeed = 'fast';
  app.applySettings({ render: true });
  const Cards = await import('./engine/cards.js');
  const swaps = [['As', 'Ah'], ['Ks', 'Kh'], ['Qs', 'Qh'], ['Js', 'Jh'], ['Ts', 'Th']].map((p) => p.map((t) => Cards.strToCard(t)));
  const out = { hands: 3, runs: [], compare: {} };

  const runOnce = async (label, swap) => {
    const r = { label, swap: !!swap, pace: [], social: [], bot: [], paceCalls: [], lines: [], botDecideCalls: 0, handsPlayed: 0 };
    const sess = await startTableByStakes(ctx, { stakes: '$0.05/$0.10', game: "No Limit Hold'em", seats: '6' });
    const wrap = (name, arr) => { const fn = sess[name].bind(sess); sess[name] = () => { const v = fn(); arr.push(Math.round(v * 1e6) / 1e6); return v; }; };
    wrap('rngPace', r.pace); wrap('rngSocial', r.social); wrap('rngBot', r.bot);
    const origPace = sess.pace.bind(sess);
    sess.pace = (ms) => { r.paceCalls.push(ms); return origPace(ms); };
    // bots: run the REAL decide() (with swapped hidden cards in the second run) to consume rngBot, then play a
    // fixed public policy so that the public flow of both runs is identical
    for (const [seat, b] of sess.bots.entries()) {
      if (!b || !b.bot) continue;
      const orig = b.bot.decide.bind(b.bot);
      b.bot.decide = (st, legal, c) => {
        r.botDecideCalls += 1;
        try { orig(st, legal, swap ? Object.assign({}, c, { hole: swaps[(seat - 1) % swaps.length].slice() }) : c); } catch (e) { /* ignore */ }
        return { action: (legal && legal.canCheck) ? 'check' : (legal && legal.canCall ? 'call' : (legal && legal.canFold ? 'fold' : 'check')) };
      };
    }
    const origChat = sess.hud.chatLine.bind(sess.hud);
    sess.hud.chatLine = (kind, who, text) => {
      if (kind === 'other' || kind === 'emote') r.lines.push(kind + '|' + who + '|' + text);
      return origChat(kind, who, text);
    };
    sess.heroAuto = (legal) => ((legal.canCheck) ? { action: 'check' } : (legal.canCall ? { action: 'call' } : { action: legal.canFold ? 'fold' : 'check' }));
    sess.heroAutoDelay = 20;
    sess.setTurbo(true, 0.2);
    const t0 = Date.now();
    while (Date.now() - t0 < 70000) {
      const s = app.getState().session;
      if (!s || s.closed) break;
      r.handsPlayed = s.handNo;
      if (s.handNo >= out.hands + 1) break;
      handleBustModal();
      await delay(35);
    }
    try { r.handsPlayed = Math.max(r.handsPlayed, (sess.lastHand && sess.lastHand.handNo) || 0); } catch (e) { /* ignore */ }
    collectSessionErrors(sess, errors);
    await leaveTableFully(ctx);
    return r;
  };

  try {
    const a = await runOnce('natural', false);
    const b = await runOnce('swapped', true);
    out.runs = [a, b];
    const eq = (x, y) => x.length === y.length && x.every((v, i) => v === y[i]);
    out.compare = {
      hands: [a.handsPlayed, b.handsPlayed], botDecideCalls: [a.botDecideCalls, b.botDecideCalls],
      paceDraws: [a.pace.length, b.pace.length], paceIdentical: eq(a.pace, b.pace),
      socialDraws: [a.social.length, b.social.length], socialIdentical: eq(a.social, b.social),
      botDraws: [a.bot.length, b.bot.length], botIdentical: eq(a.bot, b.bot),
      paceCalls: [a.paceCalls.length, b.paceCalls.length], paceCallsIdentical: eq(a.paceCalls, b.paceCalls),
      lines: [a.lines.length, b.lines.length], linesIdentical: eq(a.lines, b.lines),
    };
    out.lines = a.lines;
    out.paceCalls = a.paceCalls.slice(0, 24);
    if (Math.min(a.handsPlayed, b.handsPlayed) < out.hands) errors.push(`rngsplit: only ${a.handsPlayed}/${b.handsPlayed} hands played (need ${out.hands})`);
    if (Math.min(a.botDecideCalls, b.botDecideCalls) < 5) errors.push(`rngsplit: too few bot decisions (${a.botDecideCalls}/${b.botDecideCalls})`);
    if (a.pace.length < 5 || b.pace.length < 5) errors.push(`rngsplit: too few pacing draws (${a.pace.length}/${b.pace.length})`);
    if (a.social.length < 10) errors.push(`rngsplit: too few social draws (${a.social.length}) to be meaningful`);
    if (!out.compare.paceIdentical) errors.push('rngsplit: pacing draws differ when only the hidden cards changed');
    if (!out.compare.socialIdentical) errors.push('rngsplit: social draws differ when only the hidden cards changed');
    if (!out.compare.linesIdentical) errors.push('rngsplit: chat/emote lines differ when only the hidden cards changed — ' + JSON.stringify(a.lines).slice(0, 140) + ' vs ' + JSON.stringify(b.lines).slice(0, 140));
    if (!out.compare.paceCallsIdentical) errors.push('rngsplit: pacing calls (think times) differ when only the hidden cards changed');
    if (out.compare.botIdentical) errors.push('rngsplit: the hidden-card swap did not change the bot strategy draws (rngBot) — the test would be vacuous');
  } catch (e) { errors.push('rngsplit: ' + ((e && e.stack) || e)); }
  return out;
}

// ── Editie 2: film both playable scenes (frames ~10 fps; assembled to MP4 with ffmpeg in work/) ──
async function runFilm2027(ctx) {
  const { app, waitFor, errors, pending } = ctx;
  const meta = { fpsTarget: 10, sceneA: null, sceneB: null };
  let grabbing = false;
  const startGrab = (prefix) => {
    grabbing = true;
    const st = { prefix, n: 0, t0: Date.now(), last: Date.now(), times: [] };
    (async () => {
      while (grabbing) {
        const t = Date.now();
        st.times.push(Math.round(t - st.t0) / 1000);          // capture request time (s) → exact playback cadence
        try { await window.pkrAPI.capture(prefix + '_' + String(st.n).padStart(4, '0'), { jpeg: true, quality: 88 }); } catch (e) { /* one frame lost */ }
        st.n++;
        st.last = Date.now();
        const used = Date.now() - t;
        if (grabbing && used < 70) await delay(70 - used);
      }
    })();
    return st;
  };
  const stopGrab = async (st) => {
    grabbing = false; await delay(260);
    const span = Math.max(0.1, (st.last - st.t0) / 1000);
    return { prefix: st.prefix, frames: st.n, seconds: Math.round(span * 10) / 10, fps: Math.round(st.n / span * 10) / 10, times: st.times.slice(0, st.n) };
  };

  app.dismissSplash();
  await delay(150);
  await ensureProfile(ctx);
  const ec = await app.engineCheck();
  if (!ec.ok) { pending.push('film2027 pending — engine not available'); return meta; }

  // ── Scene A: table — a bot across the table applauds the winner, the winner replies Thanks (public emote paths) ──
  const sess = await startQuickTable(ctx, { game: 'any' });
  sess.heroAuto = makeHeroPolicy(app.info.seed);
  sess.heroAutoDelay = 260;
  await delay(800);
  const gA = startGrab('filmA');
  await waitFor(() => {
    const s = app.getState().session;
    return !!(s && s.handNo >= 1 && s.handOver && !s.heroTurn && s.queue === 0 && !s.pumping);
  }, 150000, 'hand end for film scene A');
  try { clearTimeout(sess.nextHandTimer); sess.nextHandTimer = null; } catch (e) { /* ignore */ }   // hold the next deal during the scene
  await delay(300);
  const w = app.store.world;
  const win = (w && w.winInfo && Array.isArray(w.winInfo.winners)) ? w.winInfo.winners.slice() : [];
  const target = win.length ? win[0] : 2;
  const applauder = target === 3 ? 2 : 3;
  meta.sceneA = { winners: win.slice(), applauder, target, thanks: false };
  sess.botEmote(applauder, 'applaud', target);
  await delay(2400);
  if (target !== 0 && target !== applauder) { sess.botEmote(target, 'thanks', applauder); meta.sceneA.thanks = true; }
  await delay(4300);
  Object.assign(meta.sceneA, await stopGrab(gA));
  try { sess.scheduleNextHand(1500); } catch (e) { /* ignore */ }
  await leaveTableFully(ctx);
  await delay(400);

  // ── Scene B: store/wardrobe — the standing avatar lives on its own; a glasses + hair choice get a reaction ──
  await app.navigate('avatar', {}, { force: true });
  await delay(1300);
  const gB = startGrab('filmB');
  await delay(11000);                                  // idle: the avatar moves by itself
  const pickG = document.querySelector('#av-look .av-opt[data-slot="glasses"][data-item="glasses.amber"]')
    || Array.from(document.querySelectorAll('#av-look .av-opt[data-slot="glasses"]')).find((el) => el.dataset.item && el.dataset.item !== 'glasses.none');
  meta.sceneB = { glasses: pickG ? pickG.dataset.item : null, hair: null, hairBefore: null };
  if (pickG) pickG.click();
  await delay(5600);                                   // reaction: notices the glasses, turns the face to the light
  try { const ED = await import('./ui/avatarEditor.js'); meta.sceneB.hairBefore = ED.getAvatarEditorDebug().working.slots.hair.id; } catch (e) { /* ignore */ }
  const pickH = Array.from(document.querySelectorAll('#av-look .av-opt[data-slot="hair"]')).find((el) => el.dataset.item && el.dataset.item !== meta.sceneB.hairBefore);
  if (pickH) { pickH.click(); meta.sceneB.hair = pickH.dataset.item; }
  await delay(5200);                                   // reaction: hair presentation
  Object.assign(meta.sceneB, await stopGrab(gB));
  for (let i = 0; i < 2; i++) { const u = document.getElementById('av-undo'); if (u && !u.disabled) { u.click(); await delay(160); } }
  return meta;
}

// ── posecheck: avatar/table collision + chip placement proof ─────────────────
// Debug script (read-only wrt game logic): samples avatar bones (capsules) and every chip stack over
// scripted normal play and reports clearances vs the table/rail collider and the felt ellipse.
// Optional state-dir file posecheck.json: {"mode":"idle"} runs only the 6-seat idle scene.
async function runPoseCheck(ctx) {
  const { app, shot, errors, pending } = ctx;
  app.dismissSplash();
  await delay(120);
  await ensureProfile(ctx);
  const ec = await app.engineCheck();
  if (!ec.ok) { pending.push('posecheck pending — engine not available'); return {}; }
  const THREE = await import('../vendor/three/three.module.js');
  const T3 = await import('./world/table3d.js');
  const CH = await import('./world/chips3d.js');
  const W = await import('./world/world.js');
  const TABLE = T3.TABLE;
  const PC = {
    aF: TABLE.aFelt, bF: TABLE.bFelt, aR: TABLE.aRail, bR: TABLE.bRail,
    feltY: TABLE.feltY, railTop: TABLE.railTop,
    geomTop: 0.882,                       // padded rail + piping + stitch geometry top (TABLE.railTop 0.862 is nominal)
    stackR: CH.CHIP_R + 0.010,            // chip radius + stack offset/jitter allowance
    minMargin: 0.035,                     // required stack-edge margin to the rail (felt edge)
  };
  let mode = 'full';
  try {
    const raw = await window.pkrAPI.read('posecheck.json');
    if (raw) { const j = JSON.parse(raw); if (j && j.mode) mode = j.mode; }
  } catch (e) { /* default: full */ }
  const inside = (x, z, a, b) => (x * x) / (a * a) + (z * z) / (b * b) <= 1;
  function ellipseDist(x, z, a, b) {        // + inside / - outside distance to the ellipse boundary
    let best = 1e9, bt = 0; const N = 180;
    for (let k = 0; k < N; k++) {
      const t = (k / N) * Math.PI * 2, ex = a * Math.sin(t), ez = b * Math.cos(t);
      const d = Math.hypot(ex - x, ez - z); if (d < best) { best = d; bt = t; }
    }
    let lo = bt - Math.PI / N, hi = bt + Math.PI / N;
    for (let it = 0; it < 22; it++) {
      const m1 = lo + (hi - lo) * 0.382, m2 = lo + (hi - lo) * 0.618;
      const d1 = Math.hypot(a * Math.sin(m1) - x, b * Math.cos(m1) - z);
      const d2 = Math.hypot(a * Math.sin(m2) - x, b * Math.cos(m2) - z);
      if (d1 < d2) hi = m2; else lo = m1;
    }
    const tm = (lo + hi) / 2, dmin = Math.hypot(a * Math.sin(tm) - x, b * Math.cos(tm) - z);
    return inside(x, z, a, b) ? dmin : -dmin;
  }
  const r4 = (v) => Math.round(v * 10000) / 10000;
  const V3 = (v) => [+v.x.toFixed(4), +v.y.toFixed(4), +v.z.toFixed(4)];

  const newAcc = () => ({
    frames: 0, tags: {}, min: { hand: 9, forearm: 9, elbow: 9, upperArm: 9, shoulder: 9, torso: 9, head: 9, leg: 9, legOpen: 9 },
    feltMin: 9, viol: { hand: 0, forearm: 0, elbow: 0, upperArm: 0, shoulder: 0, torso: 0, head: 0, leg: 0 },
    worst: {}, seatMin: {}, restPose: {}, minByTag: {}, track: {}, events: [],
    chips: { samples: 0, stacks: 0, minMargin: 9, worstMargin: null, minBottom: 9, minBottomInfo: null, overlaps: {}, worstOverlap: null, types: {} },
    reach: { n: 0, maxErr: 0, sumErr: 0, worst: null }, aboveTop: {}, idleWorst: {},
  });
  const CLASSES = ['hand', 'forearm', 'elbow', 'upperArm', 'shoulder', 'torso', 'head', 'leg'];

  function pcLegClear(p, r, rimBottom = 0.32) {   // legs: rim ring volume (rimBottom..0.882) + pedestal/base; open under the felt
    let c = 9;
    const inR = inside(p.x, p.z, PC.aR, PC.bR), inF = inside(p.x, p.z, PC.aF + 0.01, PC.bF + 0.01);
    if (inR && !inF) {
      if (p.y > PC.geomTop) c = Math.min(c, p.y - PC.geomTop - r);
      else if (p.y >= rimBottom) c = Math.min(c, -Math.min(p.y - rimBottom, PC.geomTop - p.y) - r);
      else c = Math.min(c, rimBottom - p.y - r);
    }
    const d = Math.hypot(p.x, p.z);
    if (d < 0.50 + r && p.y < 0.62 + r) c = Math.min(c, Math.max(p.y - 0.62, d - 0.50) - r);
    if (p.y < 0.13 + r && inside(p.x, p.z, 0.94 + r, 0.60 + r)) c = Math.min(c, p.y - 0.13 - r);
    return c;
  }
  function pcPointClear(cls, p, r) {
    if (cls === 'leg') return pcLegClear(p, r);
    // real table solids: felt cloth plane inside the felt ellipse, padded rail top (0.882) on the rim, free outside
    if (inside(p.x, p.z, PC.aF, PC.bF)) return p.y - PC.feltY - r;
    if (inside(p.x, p.z, PC.aR, PC.bR)) return p.y - PC.geomTop - r;
    return 9;
  }

  function pcSample(world, acc, tag) {
    if (!world || world.mode !== 'table' || !world.table || !world.avatars) return;
    const n = world.seatCount;
    acc.frames++; acc.tags[tag] = (acc.tags[tag] || 0) + 1;
    let tmin = acc.minByTag[tag]; if (!tmin) tmin = acc.minByTag[tag] = { hand: 9, forearm: 9, elbow: 9, upperArm: 9, shoulder: 9, torso: 9, head: 9, leg: 9, legOpen: 9, aboveTop: 9 };
    for (let i = 0; i < n; i++) {
      const av = world.avatars[i]; if (!av) continue;
      av.root.updateMatrixWorld(true);
      const B = (nm) => { const b = av.actor.bones.get(nm); if (!b) return null; const v = new THREE.Vector3(); b.getWorldPosition(v); return v; };
      const pel = B('Bip01_Pelvis'), sp0 = B('Bip01_Spine'), sp1 = B('Bip01_Spine1'), sp2 = B('Bip01_Spine2'), nk = B('Bip01_Neck'), hd = B('Bip01_Head');
      const segs = [];
      const add = (cls, part, a, b, r) => { if (a && b) segs.push({ cls, part, a, b, r }); };
      add('torso', 'pelvis-spine', pel, sp0, 0.13); add('torso', 'spine', sp0, sp1, 0.14);
      add('torso', 'spine1', sp1, sp2, 0.145); add('torso', 'spine2-neck', sp2, nk, 0.115);
      if (hd && nk) {
        add('head', 'neck-head', nk, hd, 0.075);
        const top = hd.clone().sub(nk).normalize().multiplyScalar(0.075).add(hd);
        add('head', 'head', hd, top, 0.10);
      }
      for (const s of ['L', 'R']) {
        const sh = B(`Bip01_${s}_UpperArm`), el = B(`Bip01_${s}_Forearm`), wr = B(`Bip01_${s}_Hand`), f2 = B(`Bip01_${s}_Finger2`);
        const th = B(`Bip01_${s}_Thigh`), ca = B(`Bip01_${s}_Calf`), ft = B(`Bip01_${s}_Foot`);
        add('shoulder', s, sh, sh, 0.05); add('upperArm', s, sh, el, 0.048); add('elbow', s, el, el, 0.04);
        add('forearm', s, el, wr, 0.036); add('hand', s, wr, f2 || wr, 0.036);
        if (f2) { const tip = f2.clone().sub(wr).normalize().multiplyScalar(0.045).add(f2); add('hand', s + '-finger', f2, tip, 0.026); }
        add('leg', s + '-thigh', th, ca, 0.065); add('leg', s + '-calf', ca, ft, 0.045);
      }
      const p = new THREE.Vector3();
      for (const sg of segs) {
        for (let k = 0; k <= 4; k++) {
          const t = k / 4;
          p.set(sg.a.x + (sg.b.x - sg.a.x) * t, sg.a.y + (sg.b.y - sg.a.y) * t, sg.a.z + (sg.b.z - sg.a.z) * t);
          const c = pcPointClear(sg.cls, p, sg.r);
          if (c < tmin[sg.cls]) tmin[sg.cls] = r4(c);
          if (tag === 'idle' && (!acc.idleWorst[sg.cls] || c < acc.idleWorst[sg.cls].clear)) acc.idleWorst[sg.cls] = { seat: i, part: sg.part, t: r4(t), p: V3(p), clear: r4(c), g: av.gestureName || null };
          if (sg.cls === 'leg') { const cO = pcLegClear(p, sg.r, 0.66); if (cO < tmin.legOpen) tmin.legOpen = r4(cO); if (cO < acc.min.legOpen) acc.min.legOpen = r4(cO); }
          if (sg.cls !== 'leg' && inside(p.x, p.z, PC.aR, PC.bR)) {
            const ct = p.y - PC.geomTop - sg.r;
            if (ct < tmin.aboveTop) tmin.aboveTop = r4(ct);
            if (acc.aboveTop[tag] === undefined || ct < acc.aboveTop[tag]) acc.aboveTop[tag] = r4(ct);
          }
          if (c < acc.min[sg.cls]) {
            acc.min[sg.cls] = r4(c);
            acc.worst[sg.cls] = { tag, seat: i, part: sg.part, t: r4(t), p: V3(p), clear: r4(c), g: av.gestureName || null, clip: av.actor?.action || null, gt: av.engine.g ? r4(av.engine.g.t) : null, ctx: av.engine.g ? { pickT: av.engine.ctx.pickT, pushT: av.engine.ctx.pushT, pushMode: av.engine.ctx.pushMode, chipYaw: av.engine.ctx.chipYaw, betYaw: av.engine.ctx.betYaw } : null, wr: sg.cls === 'hand' || sg.cls === 'forearm' ? V3(sg.a) : null, el: V3(sg.b) };
          }
          if (c < -0.002) acc.viol[sg.cls] = (acc.viol[sg.cls] || 0) + 1;
          if (c < -0.0025 && (sg.cls === 'hand' || sg.cls === 'forearm') && acc.events.length < 30) {
            acc.events.push({ part: sg.part, cls: sg.cls, c: r4(c), seat: i, t: r4(t), p: V3(p), g: av.gestureName || null, gt: av.engine.g ? r4(av.engine.g.t) : null, outT: r4(av.engine.outT || 0), it: av.engine._itLog || null, rest0: !!av.engine.rest });
          }
          if (c < -0.12 && sg.cls === 'hand' && acc.events.length < 60 && sg.part.endsWith('-finger')) {
            acc.events.push({ t: r4(performance.now() / 1000), seat: i, part: sg.part, clear: r4(c), p: V3(p), g: av.gestureName || null, clip: av.actor?.action || null, gt: av.engine.g ? r4(av.engine.g.t) : null, mode: av.engine.ctx.pushMode || null });
          }
          if ((sg.cls === 'hand' || sg.cls === 'forearm' || sg.cls === 'elbow') && inside(p.x, p.z, PC.aF, PC.bF)) {
            const fc = p.y - PC.feltY - sg.r;
            if (fc < acc.feltMin) acc.feltMin = r4(fc);
          }
        }
      }
      if (tag === 'idle') {
        const tr = acc.track[i] || (acc.track[i] = []);
        if (tr.length < 140) {
          const q = (v) => { if (!v) return null; const w = v.clone(); av.root.worldToLocal(w); return [+w.x.toFixed(3), +w.y.toFixed(3), +w.z.toFixed(3)]; };
          tr.push([r4(performance.now() / 1000), q(B('Bip01_L_Hand')), q(B('Bip01_R_Hand')), q(B('Bip01_Head')), q(B('Bip01_Pelvis')), av.gestureName || null]);
        }
      }
      // chip-action reach accuracy: wrist distance to the active pick/push target
      {
        const g = av.engine && av.engine.g, ctx0 = av.engine && av.engine.ctx, rest0 = av.engine && av.engine.rest;
        const inWin = g && ((g.name === 'betPush' && g.t > 0.32 && g.t < 0.55) || ((g.name === 'call' || g.name === 'bet' || g.name === 'raise' || g.name === 'allin') && g.t > 0.36 && g.t < g.def.dur - 0.05));
        if (inWin && ctx0 && rest0) {
          const tgt = g.name === 'betPush' ? ctx0.pushT : ctx0.pickT;
          if (tgt) {
            const wr = B('Bip01_R_Hand');
            if (wr) {
              const w = new THREE.Vector3(tgt[0], tgt[1], tgt[2] + (rest0.bodyOffset || 0)); av.root.localToWorld(w);
              const err = Math.hypot(wr.x - w.x, wr.y - w.y, wr.z - w.z);
              const rch = acc.reach; rch.n++; rch.sumErr += err;
              if (err > rch.maxErr) { rch.maxErr = r4(err); rch.worst = { tag, seat: i, g: g.name, err: r4(err) }; }
              if (!rch.samples) rch.samples = [];
              if (rch.samples.length < 40) rch.samples.push({ s: i, g: g.name, gt: r4(g.t), err: r4(err), wr: V3(wr), tg: V3(w), mode: g.name === 'betPush' ? ctx0.pushMode : null, lean: +(av.engine.rest ? av.engine.rest.lean : 0).toFixed(2), lift: av.engine._lastRes && av.engine._lastRes.R ? +(av.engine._lastRes.R.lift || 0).toFixed(3) : null, cl: av.engine._lastRes && av.engine._lastRes.R ? av.engine._lastRes.R.cl : null, post: av.engine._itLog && av.engine._itLog[0] ? av.engine._itLog[0].post : null, itn: av.engine._itLog ? av.engine._itLog.length : 0 });
            }
          }
        }
      }
      if (tag === 'idle' && !acc.restPose[i]) {
        const loc = (v) => { if (!v) return null; const q = v.clone(); av.root.worldToLocal(q); return [+q.x.toFixed(3), +q.y.toFixed(3), +q.z.toFixed(3)]; };
        let restErr = null;
        if (av.engine && av.engine.rest) {
          const rW = B('Bip01_R_Hand'), rL = B('Bip01_L_Hand');
          restErr = {};
          if (rW) { const t = av.engine.rest.sides.R.T; const w = new THREE.Vector3(t[0], t[1], t[2] + (av.engine.rest.bodyOffset || 0)); av.root.localToWorld(w); restErr.R = r4(Math.hypot(rW.x - w.x, rW.y - w.y, rW.z - w.z)); const lr = av.engine._lastRes && av.engine._lastRes.R; if (lr) { const pv = new THREE.Vector3(lr.W[0], lr.W[1], lr.W[2]); av.root.localToWorld(pv); restErr.predR = r4(Math.hypot(rW.x - pv.x, rW.y - pv.y, rW.z - pv.z)); restErr.TW = r4(Math.hypot(pv.x - w.x, pv.y - w.y, pv.z - w.z)); restErr.reach = r4(lr.reach); restErr.rawD = r4(lr.rawD); const eB = B('Bip01_R_Forearm'), sB = B('Bip01_R_UpperArm'); if (eB && lr.E) { const pe = new THREE.Vector3(lr.E[0], lr.E[1], lr.E[2]); av.root.localToWorld(pe); restErr.predER = r4(Math.hypot(eB.x - pe.x, eB.y - pe.y, eB.z - pe.z)); } if (sB) { const pS = av.root.worldToLocal(sB.clone()); restErr.shoulder = [+pS.x.toFixed(3), +pS.y.toFixed(3), +pS.z.toFixed(3)]; if (lr.S) { const pv2 = new THREE.Vector3(lr.S[0], lr.S[1], lr.S[2]); av.root.localToWorld(pv2); restErr.shoulderErr = r4(Math.hypot(sB.x - pv2.x, sB.y - pv2.y, sB.z - pv2.z)); restErr.S_pred = lr.S.map(r4); } } } }
          if (rL) { const t = av.engine.rest.sides.L.T; const w = new THREE.Vector3(t[0], t[1], t[2] + (av.engine.rest.bodyOffset || 0)); av.root.localToWorld(w); restErr.L = r4(Math.hypot(rL.x - w.x, rL.y - w.y, rL.z - w.z)); }
        }
        acc.restPose[i] = {
          wristR: loc(B('Bip01_R_Hand')), wristL: loc(B('Bip01_L_Hand')), elbowR: loc(B('Bip01_R_Forearm')), elbowL: loc(B('Bip01_L_Forearm')),
          finger2R: loc(B('Bip01_R_Finger2')), finger2L: loc(B('Bip01_L_Finger2')),
          thighR: loc(B('Bip01_R_Thigh')), calfR: loc(B('Bip01_R_Calf')), footR: loc(B('Bip01_R_Foot')),
          thighL: loc(B('Bip01_L_Thigh')), calfL: loc(B('Bip01_L_Calf')), footL: loc(B('Bip01_L_Foot')),
          shoulderR: loc(B('Bip01_R_UpperArm')), head: loc(hd), headWorld: hd ? V3(hd) : null,
          wristRWorld: B('Bip01_R_Hand') ? V3(B('Bip01_R_Hand')) : null, wristLWorld: B('Bip01_L_Hand') ? V3(B('Bip01_L_Hand')) : null,
          root: V3(av.root.position), fwd: r4(av.sway.position.z), raise: r4(av.sway.position.y),
          dbg: av.engine && av.engine._dbgArm ? { L: av.engine._dbgArm('L'), R: av.engine._dbgArm('R'), it: av.engine._itLog || null } : null, rest: av.engine && av.engine.rest ? { forward: r4(av.engine.rest.forward), lean: r4(av.engine.rest.lean), yaw: r4(av.engine.rest.yaw), anchor: av.engine.rest.anchor.map(r4), T_R: av.engine.rest.sides.R.T.map(r4), T_L: av.engine.rest.sides.L.T.map(r4) } : null, restErr,
        };
      }
      // per-seat worst over the whole run
      let sm = acc.seatMin[i];
      if (!sm) sm = acc.seatMin[i] = { hand: 9, forearm: 9, elbow: 9, torso: 9, head: 9 };
      for (const sg of segs) {
        if (!(sg.cls in sm)) continue;
        for (let k = 0; k <= 4; k++) {
          const t = k / 4;
          p.set(sg.a.x + (sg.b.x - sg.a.x) * t, sg.a.y + (sg.b.y - sg.a.y) * t, sg.a.z + (sg.b.z - sg.a.z) * t);
          const c = pcPointClear(sg.cls, p, sg.r);
          if (c < sm[sg.cls]) sm[sg.cls] = r4(c);
        }
      }
    }
    pcChips(world, acc, tag);
  }

  function pcChipRectOverlap(x, z, R, cx, cz, hw, hh, yaw = 0) {   // circle (stack) vs oriented card/plaque rect
    const dx = x - cx, dz = z - cz, c = Math.cos(yaw), s = Math.sin(yaw);
    const lx = dx * c - dz * s, lz = dx * s + dz * c;
    const ox = Math.max(0, Math.abs(lx) - hw), oz = Math.max(0, Math.abs(lz) - hh);
    return R - Math.hypot(ox, oz);
  }
  function pcChips(world, acc, tag) {
    if (!world.table || !world.chips) return;
    const a = acc.chips; a.samples++;
    const n = world.seatCount, R = PC.stackR;
    const stacks = [];
    const push = (type, seat, g) => {
      if (!g) return; g.updateWorldMatrix(true, false);
      const v = new THREE.Vector3(); g.getWorldPosition(v);
      stacks.push({ type, seat, x: v.x, y: v.y, z: v.z, h: g.userData && g.userData.height ? g.userData.height : 0 });
    };
    if (world.reserves) for (let i = 0; i < n; i++) { const r = world.reserves[i]; if (r && r.group) push('reserve', i, r.group); }
    if (world.bets) for (let i = 0; i < n; i++) { const b = world.bets[i]; if (b && b.stack) push('bet', i, b.stack); }
    if (world.potStack) for (const c of world.potStack.children) if (c.isGroup) push('pot', -1, c);
    if (world._winStacks) for (const g of world._winStacks) push('win', -1, g);
    // exclusion zones
    const rects = [], circles = [];
    if (world.table.potLabel && world.table.potLabel.sprite && world.table.potLabel.sprite.visible) {
      const w = world.table.potLabel.worldW, h = world.table.potLabel.worldH;
      rects.push({ name: 'potLabel', x: TABLE.pot.x, z: TABLE.potLabelZ, hw: w / 2, hh: h / 2, yaw: 0 });
    }
    if (world.table.button && world.table.button.visible) circles.push({ name: 'button', x: world.table.button.position.x, z: world.table.button.position.z, r: 0.052 });
    for (let k = 0; k < (world.board ? world.board.length : 0); k++) { const bp = world.table.boardPos(k); rects.push({ name: 'board' + k, x: bp.x, z: bp.z, hw: 0.085, hh: 0.119, yaw: 0 }); }
    if (world.holeCards) for (let i = 0; i < n; i++) {
      const arr = world.holeCards[i] || [];
      for (let k = 0; k < arr.length; k++) { const m = arr[k]; if (!m) continue; rects.push({ name: 'hole' + i + '.' + k, x: m.position.x, z: m.position.z, hw: 0.085, hh: 0.119, yaw: m.rotation ? (m.rotation.y || 0) : 0 }); }
    }
    // static felt props (same formulas as table3d: two drinks + bottle between the seats left of hero)
    if (n > 2) {
      const mid = T3.seatAngle(1, n) / 2, rr = 0.93;
      circles.push({ name: 'drink+', x: TABLE.aFelt * rr * Math.sin(mid), z: TABLE.bFelt * rr * Math.cos(mid), r: 0.05 });
      circles.push({ name: 'drink-', x: -TABLE.aFelt * rr * Math.sin(mid), z: TABLE.bFelt * rr * Math.cos(mid), r: 0.05 });
      const ba = (T3.seatAngle(1, n) + T3.seatAngle(2, n)) / 2;
      circles.push({ name: 'bottle', x: TABLE.aFelt * 0.86 * Math.sin(ba), z: TABLE.bFelt * 0.86 * Math.cos(ba), r: 0.055 });
    }
    for (const st of stacks) {
      a.stacks++; a.types[st.type] = (a.types[st.type] || 0) + 1;
      const m = ellipseDist(st.x, st.z, PC.aF, PC.bF) - R;
      if (m < a.minMarginRaw) a.minMarginRaw = r4(m);
      if (m < a.minMargin) { a.minMargin = r4(m); a.worstMargin = { type: st.type, seat: st.seat, x: r4(st.x), z: r4(st.z), margin: r4(m) }; }
      if (m < PC.minMargin) a.marginViol = (a.marginViol || 0) + 1;
      const bot = st.y - PC.feltY;
      if (bot < a.minBottom) { a.minBottom = r4(bot); a.minBottomInfo = { type: st.type, seat: st.seat, y: r4(st.y) }; }
      if (bot < -0.0005) a.bottomViol = (a.bottomViol || 0) + 1;
      // resting stacks only: piles in flight (bet tween / awardPot arc) are allowed above the table and are checked when landed
      const resting = (st.y - PC.feltY) < 0.03;
      const hit = (zone, depth) => {
        if (depth <= 0.0005) return;
        a.overlaps[zone] = (a.overlaps[zone] || 0) + 1;
        if (!a.worstOverlap || depth > a.worstOverlap.depth) a.worstOverlap = { zone, type: st.type, seat: st.seat, depth: r4(depth), p: [r4(st.x), r4(st.z)] };
      };
      if (resting) {
        for (const rc of rects) hit(rc.name, pcChipRectOverlap(st.x, st.z, R, rc.x, rc.z, rc.hw, rc.hh, rc.yaw));
        for (const ci of circles) hit(ci.name, R + ci.r - Math.hypot(st.x - ci.x, st.z - ci.z));
      }
      for (let j = 0; j < stacks.length; j++) {
        const o = stacks[j]; if (o === st) continue;
        if (!resting || (o.y - PC.feltY) >= 0.03) continue;
        if ((st.type === 'reserve' && o.type === 'bet' && st.seat === o.seat) || (o.type === 'reserve' && st.type === 'bet' && st.seat === o.seat)) continue;   // a bet lifting off / landing on its own reserve
        const dv = Math.min(st.y + st.h, o.y + o.h) - Math.max(st.y, o.y);
        if (dv <= 0.001) continue;                       // vertically stacked piles (awardPot landY) are not overlapping
        hit('stack', 2 * R - 0.006 - Math.hypot(st.x - o.x, st.z - o.z));
      }
    }
    // layout check of the resting spots (reserve + bet + pot) even when stacks are absent
    if (W.reserveSpot && W.betSpot && (tag === 'idle' || (tag || '').startsWith('chips:'))) {
      const spots = [];
      for (let i = 0; i < n; i++) {
        const rs = W.reserveSpot(i, n), bs = W.betSpot(i, n);
        spots.push({ name: 'reserve' + i, x: rs.x, z: rs.z }); spots.push({ name: 'bet' + i, x: bs.x, z: bs.z });
      }
      spots.push({ name: 'pot', x: TABLE.pot.x, z: TABLE.pot.z });
      a.layout = a.layout || { minMargin: 9, worst: null, bad: {} };
      for (const sp of spots) {
        const m = ellipseDist(sp.x, sp.z, PC.aF, PC.bF) - R;
        if (m < a.layout.minMargin) { a.layout.minMargin = r4(m); a.layout.worst = { name: sp.name, x: r4(sp.x), z: r4(sp.z), margin: r4(m) }; }
        if (m < PC.minMargin) a.layout.bad[sp.name] = r4(m);
        for (const rc of rects) { const d = pcChipRectOverlap(sp.x, sp.z, R, rc.x, rc.z, rc.hw, rc.hh, rc.yaw); if (d > 0.0005) { a.layout.bad[sp.name + '/' + rc.name] = r4(d); } }
        for (const ci of circles) { const d = R + ci.r - Math.hypot(sp.x - ci.x, sp.z - ci.z); if (d > 0.0005) a.layout.bad[sp.name + '/' + ci.name] = r4(d); }
        for (const o of spots) {
          if (o === sp) continue;
          if (sp.name.startsWith('reserve') && o.name.startsWith('reserve')) continue;
          const d = 2 * R + 0.004 - Math.hypot(sp.x - o.x, sp.z - o.z);
          if (d > 0.0005) a.layout.bad[sp.name + '/' + o.name] = r4(d);
        }
      }
    }
  }

  function camLook(world, cp, tg, fov = 42) {
    if (!world) return;
    world.setDynamicCamera(false);
    const dx = cp[0] - tg[0], dy = cp[1] - tg[1], dz = cp[2] - tg[2];
    const dist = Math.hypot(dx, dy, dz);
    const goal = { tx: tg[0], ty: tg[1], tz: tg[2], yaw: Math.atan2(dx, dz), pitch: Math.asin(dy / dist), dist, fov };
    world.camGoal = { ...goal }; world.camState = { ...goal }; world.camK = 9;
  }
  async function dismissBust() {
    for (let k = 0; k < 4; k++) { if (handleBustModal()) await delay(200); else break; }
    const md = document.querySelector('.modal-wrap, .modal'); if (md) await delay(400);
  }
  async function idleShots(tag, seatCount) {
    let world = app.store.world; if (!world || world.mode !== 'table') return;
    await dismissBust();
    // the close-up hides every name plate so the hands/rail are unobstructed
    world.setCameraPreset('hero'); await delay(750); await shot('idle' + seatCount + '-hero', 140);
    world.setCameraPreset('top'); await delay(750); await shot('idle' + seatCount + '-top', 140);
    world.setDynamicCamera(false);
    camLook(world, [4.3, 1.85, 0.35], [0, 0.93, 0]); await delay(260); await shot('idle' + seatCount + '-side', 140);
    camLook(world, [-4.0, 1.75, -1.6], [0, 0.92, 0]); await delay(260); await shot('idle' + seatCount + '-side2', 140);
    // close view on the corner seat 1 (rest hands on the rail)
    const p = T3.seatPos(1, seatCount), r = Math.hypot(p.x, p.z) || 1, tx = -p.x / r, tz = -p.z / r, rx = -p.z / r, rz = p.x / r;
    const plHidden = [];
    if (world.table && world.table.plates) for (const pl of world.table.plates) { if (pl && pl.sprite && pl.sprite.visible) { pl.sprite.visible = false; plHidden.push(pl); } }
    camLook(world, [p.x - tx * 0.10 + rx * 0.72, 1.42, p.z - tz * 0.10 + rz * 0.72], [p.x + tx * 0.58, 0.90, p.z + tz * 0.58], 40);
    await delay(260); await shot('idle' + seatCount + '-seat1close', 110);
    for (const pl of plHidden) pl.sprite.visible = true;
    world.setCameraPreset('hero'); await delay(650);
  }
  async function startCash(kind) {
    await app.navigate('lobby', { tab: 'cash' }, { force: true });
    await delay(300);
    const rows = Array.from(document.querySelectorAll('#cash-list .trow'));
    let row = null;
    for (const r of rows) {
      const g = (r.querySelector('.c-game') || {}).textContent || '', s = (r.querySelector('.c-stakes') || {}).textContent || '', cs = (r.querySelector('.c-seats') || {}).textContent || '';
      if (s !== '$0.02/$0.05') continue;
      if (kind === '10' && cs === '10' && /Hold/.test(g)) { row = r; break; }
      if (kind === 'plo' && cs === '6' && /Omaha/.test(g)) { row = r; break; }
      if (kind === '6' && cs === '6' && /Hold/.test(g)) { row = r; break; }
    }
    if (!row) throw new Error('posecheck: table row not found for ' + kind + ' (' + rows.map((r) => [r.querySelector('.c-stakes').textContent, r.querySelector('.c-game').textContent, r.querySelector('.c-seats').textContent].join(' ')).join(' | ') + ')');
    row.click(); await delay(160);
    const join = document.getElementById('cash-join');
    if (!join || join.disabled) throw new Error('posecheck: join disabled');
    join.click();
    await ctx.waitFor(() => { const s = app.getState().session; return s && !s.closed; }, 25000, 'table session');
    const sess = app.store.session;
    sess.setTurbo && sess.setTurbo(true);
    return sess;
  }
  async function waitAvatars(world, n, timeout = 20000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      if (world && world.mode === 'table' && world.avatars && world.avatars.filter(Boolean).length >= n && world._avatarAssetsReady) return true;
      await delay(80);
    }
    return false;
  }

  const out = { mode, scenes: {}, errors: [] };
  const acc6 = newAcc();
  let samplerOn = false, samplerTag = 'idle', samplerP = null;
  const startSampler = (acc) => {
    { const w0 = app.store.world; if (w0 && w0.avatars) for (const av of w0.avatars) if (av && av.engine) av.engine.debugLog = true; }
    samplerOn = true;
    samplerP = (async () => {
      while (samplerOn) {
        const t0 = performance.now();
        try { pcSample(app.store.world, acc, samplerTag); } catch (e) { errors.push('posecheck sample: ' + ((e && e.message) || e)); }
        const used = performance.now() - t0;
        await delay(Math.max(20, 70 - used));
      }
    })();
  };
  const stopSampler = async () => { samplerOn = false; if (samplerP) { try { await samplerP; } catch (e) { /* ignore */ } samplerP = null; } };

  try {
    // ---- Scene 1: 6-seat NLHE, one full auto hand + clean idle ----
    const sess6 = await startCash('6');
    const world = app.store.world;
    if (!(await waitAvatars(world, 6))) errors.push('posecheck: 6-seat avatars not ready');
    sess6.heroAuto = makeHeroPolicy(app.info.seed); sess6.heroAutoDelay = 60;
    startSampler(acc6);
    samplerTag = 'hand';
    // wait for the first hand to finish (or 100 s)
    const tH0 = Date.now();
    while (Date.now() - tH0 < 100000) {
      const s = app.getState().session;
      if (!s || s.closed) break;
      if (s.handNo >= 1 && s.handOver && !s.pumping && s.queue === 0) break;
      handleBustModal();
      await delay(120);
    }
    try { clearTimeout(sess6.nextHandTimer); sess6.nextHandTimer = null; } catch (e) { /* ignore */ }
    await delay(500);
    await dismissBust();
    samplerTag = 'idle'; await delay(mode === 'idle' ? 6600 : 1800);
    await stopSampler();
    out.scenes.sixSeats = { frames: acc6.frames, tags: acc6.tags, min: acc6.min, minByTag: acc6.minByTag, feltMin: acc6.feltMin, viol: acc6.viol, worst: acc6.worst, restPose: acc6.restPose, chips: acc6.chips, reach: acc6.reach, aboveTop: acc6.aboveTop, idleWorst: acc6.idleWorst, track: mode === 'idle' ? acc6.track : undefined, events: acc6.events };
    await idleShots('6', 6);

    if (mode !== 'idle') {
      // ---- Scene 2: scripted actions + emotes on the idle 6-seat table (collision sweep of every track) ----
      const accA = newAcc();
      startSampler(accA);
      const w = app.store.world;
      const act = async (seat, name) => { samplerTag = 'act:' + name; try { await w.act(seat, name); } catch (e) { errors.push('posecheck act ' + name + ': ' + ((e && e.message) || e)); } };
      samplerTag = 'act:raise'; const pRaise = w.act(1, 'raise'); await delay(300); await shot('act-raise-pick', 20); await pRaise; await delay(120);
      samplerTag = 'act:betpush'; const pBet = w.bet(1, Math.max(0.2, Math.min(1, (w.stacks[1] || 2) * 0.25))); await delay(260); await shot('act-betpush', 10); await pBet; await delay(150);
      samplerTag = 'act:fold'; const pFold = w.act(2, 'fold'); await delay(430); await shot('act-fold', 10); await pFold;
      samplerTag = 'act:win'; const pWin = w.act(3, 'win'); await delay(480); await shot('act-win', 10); await pWin;
      await act(4, 'lose'); await act(5, 'check'); await act(1, 'think'); await act(2, 'show'); await act(3, 'trick'); await act(4, 'push'); await act(5, 'pull'); await act(1, 'deal');
      for (const nm of ['nod', 'nod2', 'lookdown', 'shake', 'tiltm', 'wave', 'leanback', 'sleep']) { samplerTag = 'act:' + nm; try { w.avatars[2].playAction(nm); } catch (e) { /* ignore */ } await delay(650); }
      // all 16 social emotes (and the two big clap / thanks gestures), sampled non-blocking
      const EM = ['applaud', 'goodhand', 'goodcall', 'goodfold', 'goodluck', 'badluck', 'laugh', 'cry', 'cool', 'tilt', 'zzz', 'thanks', 'oops', 'grr', 'party', 'shipit'];
      for (const id of EM) {
        samplerTag = 'emote:' + id;
        try { w.avatars[3].emote(id, { yaw: 0.1, pitch: 0.1 }); } catch (e) { errors.push('posecheck emote ' + id + ': ' + ((e && e.message) || e)); }
        await delay(id === 'applaud' ? 1050 : 820);
        if (id === 'applaud') { await w.emote(3, 'applaud'); }
      }
      await delay(300);
      // explicit chip-placement sweep: all seats' bets + big pot clusters + dealer button
      try {
        w.clearHand();
        for (let i = 1; i < 6; i++) { await w.bet(i, 0.05 * (i + 1) * 2); }
        w.setPot(950); await delay(250);
        samplerTag = 'chips:bets+pot'; await delay(400);
        await shot('chips-bets-pot', 80);
        w.setPot(120); await delay(150); samplerTag = 'chips:pot120'; await delay(200);
        w.clearHand(); w.setPot(0); await delay(120);
      } catch (e) { errors.push('posecheck chips: ' + ((e && e.message) || e)); }
      await stopSampler();
      out.scenes.actions = { frames: accA.frames, tags: accA.tags, min: accA.min, minByTag: accA.minByTag, feltMin: accA.feltMin, viol: accA.viol, worst: accA.worst, chips: accA.chips, reach: accA.reach, aboveTop: accA.aboveTop };
      await leaveTableFully(ctx);
      await delay(350);

      // ---- Scene 3: PLO 6 seats (4 hole cards) ----
      const accP = newAcc();
      try {
        const sessP = await startCash('plo');
        const wp = app.store.world;
        await waitAvatars(wp, 6);
        sessP.heroAuto = makeHeroPolicy(app.info.seed); sessP.heroAutoDelay = 60;
        startSampler(accP); samplerTag = 'hand';
        const t0 = Date.now();
        while (Date.now() - t0 < 45000) {
          const s = app.getState().session; if (!s || s.closed) break;
          if (s.handNo >= 1 && s.heroTurn) break;
          handleBustModal(); await delay(110);
        }
        await delay(700);
        try { clearTimeout(sessP.nextHandTimer); sessP.nextHandTimer = null; } catch (e) { /* ignore */ }
        samplerTag = 'idle'; await delay(1100);
        await stopSampler();
        out.scenes.plo = { frames: accP.frames, tags: accP.tags, min: accP.min, minByTag: accP.minByTag, feltMin: accP.feltMin, viol: accP.viol, worst: accP.worst, chips: accP.chips, reach: accP.reach, aboveTop: accP.aboveTop };
        await shot('plo-idle', 150);
        await leaveTableFully(ctx); await delay(350);
      } catch (e) { errors.push('posecheck PLO: ' + ((e && e.message) || e)); await stopSampler(); }

      // ---- Scene 4: 10 seats NLHE ----
      const accT = newAcc();
      try {
        const sessT = await startCash('10');
        const wt = app.store.world;
        await waitAvatars(wt, 10);
        sessT.heroAuto = makeHeroPolicy(app.info.seed); sessT.heroAutoDelay = 60;
        startSampler(accT); samplerTag = 'hand';
        const t0 = Date.now();
        while (Date.now() - t0 < 75000) {
          const s = app.getState().session; if (!s || s.closed) break;
          if (s.handNo >= 1 && s.handOver && !s.pumping && s.queue === 0) break;
          handleBustModal(); await delay(120);
        }
        try { clearTimeout(sessT.nextHandTimer); sessT.nextHandTimer = null; } catch (e) { /* ignore */ }
        await delay(500);
        samplerTag = 'idle'; await delay(1600);
        await stopSampler();
        out.scenes.tenSeats = { frames: accT.frames, tags: accT.tags, min: accT.min, minByTag: accT.minByTag, feltMin: accT.feltMin, viol: accT.viol, worst: accT.worst, restPose: accT.restPose, chips: accT.chips, reach: accT.reach, aboveTop: accT.aboveTop, events: accT.events };
        await idleShots('10', 10);
        await leaveTableFully(ctx); await delay(350);
      } catch (e) { errors.push('posecheck 10 seats: ' + ((e && e.message) || e)); await stopSampler(); }

      // ---- Scene 5: store / standing avatar (stand transition + reactions) ----
      try {
        await app.navigate('avatar', {}, { force: true });
        await delay(1300);
        const accS = { frames: 0, minY: 9, worst: null, maxXZ: 0 };
        let on = true; const sp = (async () => {
          while (on) {
            const ww = app.store.world;
            const av = ww && ww.wardrobe && ww.wardrobe.avatar;
            if (av) {
              av.root.updateMatrixWorld(true);
              for (const nm of ['Bip01_Head', 'Bip01_Neck', 'Bip01_Pelvis', 'Bip01_L_Foot', 'Bip01_R_Foot', 'Bip01_L_Hand', 'Bip01_R_Hand', 'Bip01_L_Forearm', 'Bip01_R_Forearm']) {
                const b = av.actor.bones.get(nm); if (!b) continue;
                const v = new THREE.Vector3(); b.getWorldPosition(v);
                if (nm === 'Bip01_L_Foot' || nm === 'Bip01_R_Foot') { if (v.y < accS.minY) { accS.minY = r4(v.y); accS.worst = { b: nm, p: V3(v) }; } }
              }
              accS.frames++;
            }
            await delay(70);
          }
        })();
        await delay(1000);
        try { app.store.world.presentLook('hair'); } catch (e) { /* ignore */ }
        await delay(1200);
        await shot('store-idle', 120);
        try { app.store.world.presentLook('glasses'); } catch (e) { /* ignore */ }
        await delay(1500);
        on = false; await sp;
        out.scenes.store = accS;
      } catch (e) { errors.push('posecheck store: ' + ((e && e.message) || e)); }
    }
  } catch (e) {
    try { await stopSampler(); } catch (e2) { /* ignore */ }
    errors.push('posecheck: ' + ((e && e.stack) || e));
  }
  try { await stopSampler(); } catch (e) { /* ignore */ }
  // pure layout sweep for 6 / 9 / 10 seats (corner seats included)
  if (W.reserveSpot && W.betSpot) {
    out.layout = {};
    for (const n of [6, 9, 10]) {
      const L = { minMargin: 9, worst: null, bad: {}, spots: [] };
      const spots = [];
      for (let i = 0; i < n; i++) {
        const rs = W.reserveSpot(i, n), bs = W.betSpot(i, n);
        spots.push({ name: 'reserve' + i, x: rs.x, z: rs.z, kind: 'reserve' }); spots.push({ name: 'bet' + i, x: bs.x, z: bs.z, kind: 'bet' });
      }
      spots.push({ name: 'pot', x: TABLE.pot.x, z: TABLE.pot.z, kind: 'pot' });
      const rects = [{ name: 'potLabel', x: TABLE.pot.x, z: TABLE.potLabelZ, hw: TABLE.potLabelW / 2, hh: TABLE.potLabelW * (100 / 360) / 2 }];
      for (let k = 0; k < 5; k++) { const bp = T3 ? { x: (k - 2) * TABLE.boardSpacing, z: TABLE.boardZ } : null; rects.push({ name: 'board' + k, x: bp.x, z: bp.z, hw: 0.085, hh: 0.119 }); }
      const circles = [];
      const mid = T3.seatAngle(1, n) / 2, rr = 0.93;
      circles.push({ name: 'drink+', x: TABLE.aFelt * rr * Math.sin(mid), z: TABLE.bFelt * rr * Math.cos(mid), r: 0.05 });
      circles.push({ name: 'drink-', x: -TABLE.aFelt * rr * Math.sin(mid), z: TABLE.bFelt * rr * Math.cos(mid), r: 0.05 });
      const ba = (T3.seatAngle(1, n) + T3.seatAngle(2, n)) / 2;
      circles.push({ name: 'bottle', x: TABLE.aFelt * 0.86 * Math.sin(ba), z: TABLE.bFelt * 0.86 * Math.cos(ba), r: 0.055 });
      for (let ds = 0; ds < n; ds++) { const th = T3.seatAngle(ds, n) - 0.32; circles.push({ name: 'button' + ds, x: 1.36 * Math.sin(th), z: 0.64 * Math.cos(th), r: 0.052 }); }
      for (const sp of spots) {
        const m = ellipseDist(sp.x, sp.z, PC.aF, PC.bF) - PC.stackR;
        sp.margin = r4(m);
        if (m < L.minMargin) { L.minMargin = r4(m); L.worst = { name: sp.name, x: r4(sp.x), z: r4(sp.z), margin: r4(m) }; }
        if (m < PC.minMargin) L.bad[sp.name] = r4(m);
        for (const rc of rects) { const d = pcChipRectOverlap(sp.x, sp.z, PC.stackR, rc.x, rc.z, rc.hw, rc.hh, 0); if (d > 0.0005) L.bad[sp.name + '/' + rc.name] = r4(d); }
        for (const ci of circles) { const d = PC.stackR + ci.r - Math.hypot(sp.x - ci.x, sp.z - ci.z); if (d > 0.0005) L.bad[sp.name + '/' + ci.name] = r4(d); }
        for (const o of spots) {
          if (o === sp) continue;
          if (sp.kind === 'reserve' && o.kind === 'reserve') continue;
          const d = 2 * PC.stackR + 0.004 - Math.hypot(sp.x - o.x, sp.z - o.z);
          if (d > 0.0005) L.bad[sp.name + '/' + o.name] = r4(d);
        }
      }
      L.spots = spots.map((s) => ({ name: s.name, x: r4(s.x), z: r4(s.z), margin: s.margin }));
      out.layout[n] = L;
    }
  }
  out.pc = PC;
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
    else if (script === 'mttvideo') extra = await runMttVideo(ctx);
    else if (script === 'checks') extra = await runChecks(ctx);
    else if (script === 'singleplayer') extra = await runSinglePlayer(ctx);
    else if (script === 'fidelity') extra = await runFidelity(ctx);
    else if (script === 'lanhost') extra = await runLanHost(ctx);
    else if (script === 'lanjoin') extra = await runLanJoin(ctx);
    else if (script === 'handreset') extra = await runHandReset(ctx);
    else if (script === 'handreset2') extra = await runHandReset2(ctx);
    else if (script === 'handresetnormal') extra = await runHandReset2(ctx, { normal: true });
    else if (script === 'rngsplit') extra = await runRngSplit(ctx);
    else if (script === 'film2027') extra = await runFilm2027(ctx);
    else if (script === 'posecheck') extra = await runPoseCheck(ctx);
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

  // REVIEW (Claude 1.2): freeze the harness — a red→green comparison is only valid when both reports carry the
  // same harness fingerprint. FNV-1a over the served testharness.js source (best effort; null when fetch fails).
  let harness = null;
  try {
    const src = await (await fetch('./js/testharness.js', { cache: 'no-store' })).text();
    let h = 0x811c9dc5;
    for (let i = 0; i < src.length; i++) { h ^= src.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    harness = { file: 'app/js/testharness.js', fnv1a: ('00000000' + h.toString(16)).slice(-8), chars: src.length };
  } catch (e) { harness = { error: String((e && e.message) || e) }; }
  const report = {
    ok: errors.length === 0,
    script,
    harness,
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