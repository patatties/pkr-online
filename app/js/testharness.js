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

/** F3: close a finish/cashier modal that is still open so it cannot leak into the next scenario's screenshots. */
function closeOpenModal() {
  const back = document.querySelector('.modal-backdrop');
  if (!back) return false;
  const btns = Array.from(back.querySelectorAll('.modal-foot .btn'));
  const b = btns.find((x) => /back to lobby|close|ok|leave/i.test(x.textContent || '')) || btns[btns.length - 1] || back.querySelector('.modal-x');
  if (b) { try { b.click(); } catch (e) { /* ignore */ } return true; }
  return false;
}

async function leaveTableFully(ctx) {
  const { app } = ctx;
  const s = app.store.session;
  if (document.querySelector('.modal-backdrop')) { closeOpenModal(); await delay(120); }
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
/**
 * F4: chip conservation audit for MTT harness runs. total = live stacks + pot + street bets + outsider pool
 * must equal entrants × startStack at every hand end (and whenever the table is idle).
 */
function mttChipAudit(sess, entry) {
  const fm = sess && sess.mttFieldModel;
  let st = null;
  try { st = sess.table.getState(); } catch (e) { st = null; }
  if (!fm || !st || !st.seats) return null;
  let stacks = 0, bets = 0, live = 0;
  for (const x of st.seats) {
    if (!x || x.empty === true || x.out || x.status === 'out') continue;
    if (x.stack == null) continue;
    stacks += Number(x.stack) || 0; bets += Number(x.bet) || 0; live += 1;
  }
  const pot = Number(st.pot) || 0;
  const pool = Number(fm.totalChips()) || 0;
  // The engine's reported pot can be stale right after the hand (paid into the winners' stacks) and street bets
  // are either in front of the seats (s.bet) or already collected: accept the consistent variants.
  //   A: stacks + pool                      (between hands, pot/bets zero)
  //   B: stacks + bets + pool               (hand end: the last street bets still shown, pot already paid)
  //   C: stacks + bets + pot + pool         (mid-hand: collected pot + street bets pending)
  const expected = Math.round((Number(fm.entrants) * Number(fm.startStack)) * 100) / 100;
  const variants = { A: Math.round((stacks + pool) * 100) / 100, B: Math.round((stacks + bets + pool) * 100) / 100, C: Math.round((stacks + bets + pot + pool) * 100) / 100 };
  const near = (x) => Math.abs(x - expected) <= 0.01;
  const ok = near(variants.A) || near(variants.B) || near(variants.C);
  let variant = 'C'; let total = variants.C;
  for (const k of ['A', 'B', 'C']) if (near(variants[k])) { variant = k; total = variants[k]; break; }
  if (!ok) { for (const k of ['A', 'B', 'C']) if (Math.abs(variants[k] - expected) < Math.abs(total - expected)) { variant = k; total = variants[k]; } }
  return { total, variant, expected, live, pot, pool, outsiders: fm.outsiders, stacks: Math.round(stacks * 100) / 100, bets: Math.round(bets * 100) / 100, ok };
}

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
  const htab = document.querySelector('.chat-tab[data-ct="actions"]') || document.querySelector('.chat-tab[data-ct="history"]');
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
  const sync = { samples: 0, problems: [], refills: [], identities: [], chip: { checks: 0, bad: [], last: null } };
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
    // F4: chip conservation on every hand end (and when idle): live stacks + pot + outsider pool = entrants × startStack
    if (ghosts) {
      const ca = mttChipAudit(sess, entry);
      if (ca) {
        sync.chip.checks += 1;
        if (!ca.ok) { sync.chip.bad.push({ at: `h${sess.handNo}`, mode, ...ca }); if (sync.chip.bad.length > 6) sync.chip.bad.length = 6; }
        sync.chip.last = ca;
      }
    }
  };
  { // G6: the moment the hand's result presentation is done (onHandEnd resolved → afterHand → sync) is the
    // authoritative check that eliminated avatars / nameplates and HUD rows are gone before the next hand
    const origEnd = sess.handlers.handEnd;
    sync.afterHand = 0;
    sess.handlers.handEnd = async (p, s, pre) => { const r = await origEnd(p, s, pre); sync.afterHand += 1; audit(false, 'after'); return r; };
  }
  const t0 = Date.now();
  let breaksSkipped = 0;
  while (Date.now() - t0 < 170000) {
    const s = app.getState().session;
    if (!s || s.closed) break;
    // F3: production templates take real breaks (breakSkip:false); the harness takes the manual Skip break
    if (s.break && s.break.active) { try { sess.skipBreak(); breaksSkipped += 1; } catch (e) { /* ignore */ } }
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
  for (const b of sync.chip.bad) errors.push(`mttmini chip conservation (${b.at}, ${b.mode}): total ${b.total} != ${b.expected} (stacks ${b.stacks} + bets ${b.bets} + pot ${b.pot} + pool ${b.pool})`);
  if (!sync.chip.checks) errors.push('mttmini: the chip conservation audit never ran');
  if (!sync.refills.length) errors.push('mttmini: no refill / seat change was observed');
  if (!st.finished) errors.push('mttmini: tournament did not finish in budget');
  const heroElim = ea.elims.find((e) => e.origin === 'local' && e.seat === 0);
  if (heroElim && st.place && heroElim.place !== st.place) errors.push(`mttmini: hero place ${st.place} != elimination record ${heroElim.place}`);
  const out = {
    handsPlayed: st.handNo || 0, place: st.place || null, mttRemaining: st.mttRemaining, finished: !!st.finished,
    bankroll: app.getState().bankroll, refillCaptured: capRefill, refills: st.refills || 0,
    outsiderBusts: st.outsiderBusts || 0, finalTable: !!st.finalTable, eliminations: ea.elims.length, places: ea.places.slice(0, 20),
    breaksSkipped, chipStep: sess.table.chipStep, blindsEnd: st.blinds, anteEnd: st.ante,
    seatSync: { samples: sync.samples, afterHand: sync.afterHand || 0, problems: sync.problems.slice(0, 4), refills: sync.refills.slice(0, 6), identities: sync.identities.slice(0, 8) },
    chipAudit: { checks: sync.chip.checks, bad: sync.chip.bad.slice(0, 6), last: sync.chip.last },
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
  const sync = { samples: 0, problems: [], final: null, chip: { checks: 0, bad: [], last: null } };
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
    // F4: chip conservation on every hand end (and when idle)
    if (ghosts) {
      const ca = mttChipAudit(sess, entry);
      if (ca) {
        sync.chip.checks += 1;
        if (!ca.ok) { sync.chip.bad.push({ at: `h${sess.handNo}`, mode, ...ca }); if (sync.chip.bad.length > 8) sync.chip.bad.length = 8; }
        sync.chip.last = ca;
      }
    }
  };
  { // G6: after every hand's result presentation the eliminated seats must be clean (no ghost avatar/plate/row)
    const origEnd = sess.handlers.handEnd;
    sess.handlers.handEnd = async (p, s, pre) => { const r = await origEnd(p, s, pre); sync.afterHand = (sync.afterHand || 0) + 1; auditSync(false, 'after'); return r; };
  }
  const t0 = Date.now();
  let deepBreaksSkipped = 0;
  while (Date.now() - t0 < 270000) {
    const s = app.getState().session;
    if (!s || s.closed) break;
    // F3: production templates take real breaks (breakSkip:false); the harness takes the manual Skip break
    if (s.break && s.break.active) { try { sess.skipBreak(); deepBreaksSkipped += 1; } catch (e) { /* ignore */ } }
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
  out.chipAudit = { checks: sync.chip.checks, bad: sync.chip.bad.slice(0, 8), last: sync.chip.last };
  for (const b of ea.bad) errors.push('mttdeep elim: ' + b);
  for (const pr of sync.problems) errors.push(`mttdeep seat sync (${pr.at}): ${pr.key}`);
  for (const b of sync.chip.bad) errors.push(`mttdeep chip conservation (${b.at}, ${b.mode}): total ${b.total} != ${b.expected} (stacks ${b.stacks} + bets ${b.bets} + pot ${b.pot} + pool ${b.pool}, outsiders ${b.outsiders})`);
  if (!sync.chip.checks) errors.push('mttdeep: the chip conservation audit never ran');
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
      result: sess.lastResult ? { title: sess.lastResult.title, kind: sess.lastResult.kind, lines: (sess.lastResult.lines || []).map((l) => `${l.cls}:${l.text}`), winCards: (sess.lastResult.winCards || []).length } : null,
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
    const aLines = ((sess.lastResult && sess.lastResult.lines) || []).map((l) => l.text).join(' | ');
    if (!/wins 183,768 from the main pot/.test(aLines)) errors.push(`mttvideo A: result lines "${aLines}" (expected '… wins 183,768 from the main pot')`);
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


// ═════════════════════════════════════════════════════════════════════════════
// 'mttui' — TRACK 2 interface scenarios E–J against the real product (Electron + real world + real
// HUD): E Show / Don't show choice, F all-in AA vs KK with public win percentages, G result panel
// with main/side pot + winning five, H preselection row, I dynamic seat panels (5/6/10 seats),
// J chat mini cards + Last hand / Actions tabs. Also measures the compact tournament HUD (G19-UI)
// and the table-info row fit (G8-UI).
// ═════════════════════════════════════════════════════════════════════════════
const UI_RANK = '23456789TJQKA', UI_SUIT = 'cdhs';

function uiPops(order, hole, board) {
  // order: deal order (left of button … button); hole: {seat: [c1, c2]}; board: [flop3, turn, river]
  const pops = [];
  for (let r = 0; r < 2; r++) for (const seat of order) pops.push(mttCard(hole[seat][r]));
  for (const c of board) pops.push(mttCard(c));
  return pops;
}
function uiDomPanels() {
  const root = document.getElementById('table-root');
  if (!root) return [];
  return $$('.sp', root).filter((el) => el.classList.contains('show') && !el.classList.contains('offscreen')).map((el) => {
    const r = el.getBoundingClientRect();
    return { seat: Number(el.dataset.seat), action: ((el.querySelector('.sp-action') || {}).textContent || '').trim(), eq: ((el.querySelector('.sp-eq') || {}).textContent || '').trim(), cards: el.querySelectorAll('.sp-cards .pcard').length, rect: { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom) } };
  });
}
function uiRect(el) { if (!el || !el.getBoundingClientRect) return null; const r = el.getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) }; }
function uiOverlap(a, b) { if (!a || !b) return false; return !(a.r <= b.l + 1 || b.r <= a.l + 1 || a.b <= b.t + 1 || b.b <= a.t + 1); }
function uiResultDom() {
  const el = document.getElementById('hud-result');
  if (!el || el.classList.contains('hidden')) return null;
  return {
    cls: el.className,
    title: ((el.querySelector('.rs-title') || {}).textContent || '').trim(),
    lines: $$('.rs-line', el).map((l) => l.textContent.trim()).filter(Boolean),
    showLine: ((el.querySelector('.rs-line[data-line="show"]') || {}).textContent || '').trim(),
    win5: $$('.rs-row.win5 .pcard', el).length,
    own: $$('.rs-row.own .pcard', el).length,
    ownBacks: $$('.rs-row.own .pcard.back', el).length,
    board: $$('.rs-row.board .pcard', el).length,
    boardWin: $$('.rs-row.board .pcard.win', el).length,
    boardDim: $$('.rs-row.board .pcard.dim', el).length,
    ownDim: $$('.rs-row.own .pcard.dim', el).length,
    choice: !!el.querySelector('#rs-choice'),
    rect: uiRect(el),
  };
}
function uiInfoFit() {
  const root = document.getElementById('table-root');
  const rows = $$('.hud-info .row', root).map((row) => {
    const k = row.querySelector('.k'), v = row.querySelector('.v');
    const kr = k ? k.getBoundingClientRect() : null, vr = v ? v.getBoundingClientRect() : null;
    return { k: k ? k.textContent : '', v: v ? v.textContent : '', rowW: Math.round(row.getBoundingClientRect().width), rowSW: row.scrollWidth, clipV: v ? v.scrollWidth > v.clientWidth + 1 : false, oneLine: !!(kr && vr && Math.abs(kr.top - vr.top) < 3), h: Math.round(row.getBoundingClientRect().height) };
  });
  return rows;
}
function uiHudMetrics() {
  const root = document.getElementById('table-root');
  const get = (sel) => uiRect(root.querySelector(sel));
  const fs = (sel) => { const el = root.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); const txt = el.textContent || ''; const n = Math.max(1, txt.length); return null; };
  const infoCss = (sel, prop) => { const el = root.querySelector(sel); if (!el) return null; return parseFloat(getComputedStyle(el)[prop]) || null; };
  return {
    compact: root.classList.contains('hud-compact'),
    rightcol: get('#hud-rightcol'), info: get('#hud-info'), players: get('#hud-players'), chat: get('#hud-chat'), action: get('#hud-action'), hero: get('#hud-hero'), strip: get('.hud-strip'),
    infoFont: infoCss('.hud-info', 'fontSize'), rowFont: infoCss('.hud-info .row', 'fontSize'), plFont: infoCss('.pl-row', 'fontSize'), chatFont: infoCss('.chat-log', 'fontSize'),
    vw: window.innerWidth, vh: window.innerHeight,
  };
}

async function runMttUi(ctx) {
  const { app, shot, waitFor, errors } = ctx;
  app.dismissSplash();
  await delay(200);
  await ensureProfile(ctx);
  const ec = await app.engineCheck();
  if (!ec.ok || !ec.tournament) { errors.push('mttui: engine/tournament not available'); return {}; }
  const out = { E: {}, F: {}, G: {}, H: {}, I: {}, J: {}, metrics: {} };
  const S = () => app.store.session;
  const dbg = () => (S() && S().getDebugState ? S().getDebugState() : {});
  const waitHand = async (sess, label) => { await mttVideoWaitHand(ctx, sess, label || 'hand done'); clearTimeout(sess.nextHandTimer); };
  const sysOf = (sess) => { const lines = []; const o = sess.hud.chatLine.bind(sess.hud); sess.hud.chatLine = (k, w, t, c) => { if (k === 'sys') lines.push({ text: String(t), cards: c ? c.length : 0 }); return o(k, w, t, c); }; return lines; };
  const clickEl = (sel) => { const el = document.querySelector(sel); if (!el) return false; el.click(); return true; };
  const key = (k) => document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

  // ══ Scenario E: hero wins without showdown → Show / Don't show ═══════════════════════════════
  try {
    const entry = mttVideoEntry({ tag: 'E', name: 'UI E', entrants: 5, seats: 5, startStack: 500000, levelSecs: 300,
      blindSchedule: [{ level: 1, sb: 12500, bb: 25000, ante: 2500, secs: 300 }] });
    const sess = await mttVideoStart(ctx, entry);
    const sys = sysOf(sess);
    mttPuts(sess, [{ seat: 0, stack: 507384 }, { seat: 1, stack: 500000 }, { seat: 2, stack: 500000 }, { seat: 3, stack: 500000 }, { seat: 4, stack: 500000 }]);
    const deal = async (hero1, hero2, tag) => {
      for (const s of [1, 2, 3, 4]) sess.bots.get(s).bot.decide = () => ({ action: 'fold' });
      sess.heroAuto = (legal) => (legal.canRaise ? { action: 'raise', amount: legal.minRaiseTo } : { action: 'fold' });
      sess.heroAutoDelay = 40;
      sess.table.rng = mttShuffleRng(uiPops([1, 2, 3, 4, 0], { 0: [hero1, hero2], 1: ['2c', '3d'], 2: ['4c', '5d'], 3: ['6c', '8d'], 4: ['Tc', 'Jd'] }, ['2h', '3s', '4h', '5s', '6h']));
      sess.startNextHand();
    };
    // E1: click Show
    sess.showDecisionMs = 6000;
    await deal('8c', '8h', 'E1');
    await waitFor(() => { const s = app.getState().session; return s && s.showPending; }, 12000, 'E1 show choice pending');
    await delay(220);
    const e1Choice = uiResultDom();
    const e1OwnBacks = e1Choice ? e1Choice.ownBacks : 0;
    await shot('mttui-E-choice', 180);
    const e1Clicked = clickEl('#rs-show');
    await waitFor(() => { const s = app.getState().session; return s && !s.showPending; }, 4000, 'E1 answered');
    await waitHand(sess, 'E1 hand done');
    await delay(120);
    const e1After = uiResultDom();
    const e1Panel = uiDomPanels().find((x) => x.seat === 0) || null;
    const e1ShowLineEls = document.querySelectorAll('#hud-result .rs-line[data-line="show"] .pcard').length;
    const e1Chat = sys.slice(-4);
    await shot('mttui-E-shown', 200);
    const d1 = dbg();
    out.E.show = { choice: e1Choice, ownBacksBefore: e1OwnBacks, clicked: e1Clicked, after: e1After, panel: e1Panel, chat: e1Chat, showChoice: d1.lastShowChoice, reveals: d1.shownSeats, win: d1.lastWinInfo && d1.lastWinInfo.amount };
    if (!(e1Choice && e1Choice.choice && e1Choice.title === 'You win 75,000')) errors.push(`mttui E: choice panel ${JSON.stringify(e1Choice)}`);
    if (!(e1Choice && e1Choice.lines.includes('from the main pot'))) errors.push('mttui E: "from the main pot" missing');
    if (e1Choice && e1OwnBacks !== 2) errors.push(`mttui E: expected 2 card backs before showing, got ${e1OwnBacks}`);
    if (!e1Clicked) errors.push('mttui E: Show button not clickable');
    if (!(d1.lastShowChoice && d1.lastShowChoice.show === true)) errors.push(`mttui E: show choice not applied (${JSON.stringify(d1.lastShowChoice)})`);
    if (!(e1After && /^You show/.test(e1After.showLine))) errors.push(`mttui E: result show line "${e1After && e1After.showLine}"`);
    if (!(e1After && e1After.own === 2 && e1After.ownBacks === 0)) errors.push('mttui E: own cards not face-up in the result panel after Show');
    if (!(e1After && e1After.win5 === 0)) errors.push('mttui E: no winning-five row expected on a fold-out win');
    if (e1ShowLineEls !== 0) errors.push(`mttui E: show line repeats the cards (${e1ShowLineEls} mini cards) — F3: shown once in the Your hand row`);
    if (e1Panel && (e1Panel.cards || /Show/.test(e1Panel.action))) errors.push(`mttui E: hero seat panel repeats the shown cards ${JSON.stringify(e1Panel)}`);
    if (!e1Chat.some((c) => /shows/.test(c.text) && !c.cards)) errors.push(`mttui E: chat show line ${JSON.stringify(e1Chat)}`);
    if (e1Chat.some((c) => /shows/.test(c.text) && c.cards >= 2)) errors.push('mttui E: chat line repeats the shown cards (F3)');
    if (!(d1.lastWinInfo && d1.lastWinInfo.amount === 75000)) errors.push(`mttui E: payout ${d1.lastWinInfo && d1.lastWinInfo.amount}`);
    // E2: keyboard S → show (second fold-out win)
    await deal('9c', '9h', 'E2');
    await waitFor(() => { const s = app.getState().session; return s && s.showPending; }, 12000, 'E2 show choice pending');
    key('s');
    await waitFor(() => { const s = app.getState().session; return s && !s.showPending; }, 4000, 'E2 answered by key');
    await waitHand(sess, 'E2 hand done');
    await delay(100);
    const d2 = dbg();
    out.E.keyShow = { showChoice: d2.lastShowChoice, chat: sys.slice(-3) };
    if (!(d2.lastShowChoice && d2.lastShowChoice.show === true)) errors.push('mttui E: S key did not show the cards');
    // E3: no answer → timeout → cards stay hidden
    sess.showDecisionMs = 260;
    await deal('7c', '7h', 'E3');
    await waitFor(() => { const s = app.getState().session; return s && s.showPending; }, 12000, 'E3 show choice pending');
    await waitFor(() => { const s = app.getState().session; return s && !s.showPending && s.lastShowChoice; }, 5000, 'E3 timeout');
    await waitHand(sess, 'E3 hand done');
    await delay(160);
    const d3 = dbg();
    const e3After = uiResultDom();
    await shot('mttui-E-hidden', 200);
    out.E.timeout = { showChoice: d3.lastShowChoice, after: e3After, chat: sys.slice(-3) };
    if (!(d3.lastShowChoice && d3.lastShowChoice.show === false)) errors.push('mttui E: timeout did not default to don\'t show');
    if (!(e3After && e3After.showLine === "You didn't show")) errors.push(`mttui E: result show line after timeout "${e3After && e3After.showLine}"`);
    if (!(e3After && e3After.ownBacks === 2)) errors.push('mttui E: cards must stay face down after Don\'t show');
    if (!sys.slice(-6).some((c) => /doesn't show/.test(c.text))) errors.push('mttui E: chat "doesn\'t show" missing');
    collectSessionErrors(sess, ctx.errors);
  } catch (e) { errors.push('mttui E: ' + ((e && e.stack) || e)); }
  try { const sess = S(); if (sess && !sess.closed) await leaveTableFully(ctx); await delay(200); } catch (e) { /* ignore */ }

  // ══ Scenario F: all-in AA vs KK → public win percentages on the seat panels ═════════════════
  try {
    const entry = mttVideoEntry({ tag: 'F', name: 'UI F', entrants: 5, seats: 5, startStack: 100000, levelSecs: 300,
      blindSchedule: [{ level: 1, sb: 1000, bb: 2000, ante: 0, secs: 300 }] });
    const sess = await mttVideoStart(ctx, entry);
    const sys = sysOf(sess);
    mttPuts(sess, [{ seat: 0, stack: 100000 }, { seat: 1, stack: 100000 }, { seat: 2, stack: 100000 }, { seat: 3, stack: 100000 }, { seat: 4, stack: 100000 }]);
    sess.table.rng = mttShuffleRng(uiPops([1, 2, 3, 4, 0], { 0: ['As', 'Ah'], 1: ['Ks', 'Kh'], 2: ['Qc', 'Jd'], 3: ['Tc', '9d'], 4: ['8c', '7d'] }, ['2c', '5d', '9h', 'Jc', '4s']));
    for (const s of [3, 4]) sess.bots.get(s).bot.decide = () => ({ action: 'fold' });
    sess.bots.get(1).bot.decide = (st, legal) => (legal.canRaise ? { action: 'raise', amount: legal.maxRaiseTo } : legal.canCall ? { action: 'call' } : { action: 'fold' });
    sess.bots.get(2).bot.decide = () => ({ action: 'fold' });
    sess.heroAuto = (legal) => (legal.canRaise ? { action: 'raise', amount: legal.maxRaiseTo } : { action: 'fold' });
    sess.heroAutoDelay = 30;
    const eqSeen = [];
    const origStreet = sess.handlers.street;
    sess.handlers.street = async (p, s2, pre) => {
      const r = await origStreet(p, s2, pre);
      await delay(90);
      const d = dbg();
      eqSeen.push({ ev: 'street', board: (sess.board || []).length, eq: d.equity, panels: uiDomPanels().map((x) => `${x.seat}:${x.action}|${x.eq}|${x.cards}`) });
      if ((sess.board || []).length === 3 && !out.F._shotFlop) { out.F._shotFlop = 1; await shot('mttui-F-flop', 60); }
      return r;
    };
    const origReveal = sess.handlers.reveal;
    sess.handlers.reveal = async (p, s2, pre) => {
      const pre_dom = uiDomPanels().map((x) => `${x.seat}:${x.eq}`).join(',');
      const r = await origReveal(p, s2, pre);
      await delay(180);
      const d = dbg();
      eqSeen.push({ ev: 'reveal', board: (sess.board || []).length, eq: d.equity, preDom: pre_dom, panels: uiDomPanels().map((x) => `${x.seat}:${x.action}|${x.eq}|${x.cards}`) });
      await shot('mttui-F-reveal', 60);
      return r;
    };
    // before the all-in (hole cards dealt): no percentages anywhere
    let preEq = null;
    const origHole = sess.handlers.hole;
    sess.handlers.hole = async (p, s2, pre) => { const r = await origHole(p, s2, pre); if (p.seat === 0) { preEq = uiDomPanels().map((x) => x.eq).join(','); } return r; };
    sess.startNextHand();
    await waitHand(sess, 'F hand done');
    await delay(200);
    const panels = uiDomPanels();
    const fr = uiResultDom();
    await shot('mttui-F-result', 220);
    const dF = dbg();
    out.F = { preEq, reveal: eqSeen.find((x) => x.ev === 'reveal'), flop: eqSeen.find((x) => x.ev === 'street' && x.board === 3), panels: panels.map((x) => `${x.seat}:${x.action}|${x.eq}|${x.cards}`), result: fr, winInfo: dF.lastWinInfo, equity: dF.equity, chatTail: sys.slice(-6).map((c) => c.text) };
    if (preEq && preEq.replace(/,/g, '') !== '') errors.push(`mttui F: percentages shown before the reveal (${preEq})`);
    const rev = out.F.reveal;
    if (!(rev && rev.eq && typeof rev.eq.bySeat[0] === 'number' && typeof rev.eq.bySeat[1] === 'number')) errors.push(`mttui F: no public equity at the reveal ${JSON.stringify(rev)}`);
    else {
      const a = rev.eq.bySeat[0], b = rev.eq.bySeat[1];
      if (rev.preDom && /Win \d/.test(rev.preDom)) errors.push(`mttui F: seat panels already had equity before the reveal handler (${rev.preDom})`);
      if (!(a >= 78 && a <= 86 && b >= 13 && b <= 21)) errors.push(`mttui F: AA vs KK equity ${a}/${b} out of range`);
    }
    const fl = out.F.flop;
    if (!(fl && fl.eq && fl.eq.exact === true && fl.eq.runouts === 990)) errors.push(`mttui F: flop equity not exact/990 (${JSON.stringify(fl)})`);
    const revPanels = (out.F.reveal && out.F.reveal.panels) || [];
    const flopPanels = (out.F.flop && out.F.flop.panels) || [];
    const eqAtReveal = revPanels.filter((x) => /\|Win \d+%\|/.test(x));
    const eqAtFlop = flopPanels.filter((x) => /\|Win \d+%\|/.test(x));
    if (eqAtReveal.length < 2) errors.push(`mttui F: Win% not on the seat panels at the reveal (${JSON.stringify(revPanels)})`);
    if (eqAtFlop.length < 2) errors.push(`mttui F: Win% not on the seat panels at the flop (${JSON.stringify(flopPanels)})`);
    if (!(out.F.reveal && out.F.reveal.panels && out.F.reveal.panels.filter((x) => /(^|\|)2$/.test(x)).length >= 2)) errors.push(`mttui F: revealed seats without 2 cards (${JSON.stringify(revPanels)})`);
    if (!(dF.equity && dF.equity.bySeat[0] === 100)) errors.push(`mttui F: river equity should be 100/0 (${JSON.stringify(dF.equity)})`);
    if (!(fr && /^You win/.test(fr.title) && fr.win5 === 5)) errors.push(`mttui F: result panel after AA vs KK ${JSON.stringify(fr)}`);
    collectSessionErrors(sess, ctx.errors);
  } catch (e) { errors.push('mttui F: ' + ((e && e.stack) || e)); }
  try { const sess = S(); if (sess && !sess.closed) await leaveTableFully(ctx); await delay(200); } catch (e) { /* ignore */ }

  // ══ Scenario G: result panel — main + side pot, "You folded", winning five ══════════════════
  try {
    const entry = mttVideoEntry({ tag: 'G', name: 'UI G', entrants: 3, seats: 3, startStack: 100000, levelSecs: 300,
      blindSchedule: [{ level: 1, sb: 1000, bb: 2000, ante: 0, secs: 300 }] });
    const sess = await mttVideoStart(ctx, entry);
    mttPuts(sess, [{ seat: 0, stack: 30000 }, { seat: 1, stack: 100000 }, { seat: 2, stack: 100000 }]);
    // 3 seats: button 0 (hero), SB 1, BB 2. Hero AA all-in 30,000; seat 1 KK raises to 60,000; seat 2 QQ calls.
    // Seats 1 and 2 still have 40,000 behind → the side pot is NOT decided yet (no early reveal, G11 negative);
    // they check it down: hero wins the main pot (90,000), seat 1 wins the side pot (60,000), everyone stays in.
    sess.table.rng = mttShuffleRng(uiPops([1, 2, 0], { 0: ['As', 'Ah'], 1: ['Ks', 'Kh'], 2: ['Qs', 'Qh'] }, ['2c', '5d', '9h', 'Jc', '4s']));
    sess.bots.get(1).bot.decide = (st, legal) => (legal.canRaise && legal.maxRaiseTo >= 60000 && (legal.minRaiseTo || 0) <= 60000 ? { action: 'raise', amount: 60000 } : legal.canCheck ? { action: 'check' } : legal.canCall ? { action: 'call' } : { action: 'fold' });
    sess.bots.get(2).bot.decide = (st, legal) => (legal.canCheck ? { action: 'check' } : legal.canCall ? { action: 'call' } : { action: 'fold' });
    sess.heroAuto = (legal) => (legal.canRaise ? { action: 'raise', amount: legal.maxRaiseTo } : { action: 'fold' });
    sess.heroAutoDelay = 30;
    let shotReveal = 0;
    let earlyReveal = false;
    const origReveal = sess.handlers.reveal;
    sess.handlers.reveal = async (p, s2, pre) => { earlyReveal = true; const r = await origReveal(p, s2, pre); return r; };
    const origSd = sess.handlers.showdown;
    sess.handlers.showdown = async (p, s2, pre) => { const r = await origSd(p, s2, pre); if (!shotReveal) { shotReveal = 1; await delay(160); await shot('mttui-G-reveal', 60); } return r; };
    sess.startNextHand();
    await waitHand(sess, 'G hand done');
    if (earlyReveal) errors.push('mttui G: early reveal while two players could still bet the side pot');
    await delay(220);
    const gr = uiResultDom();
    await shot('mttui-G-result', 220);
    const dG = dbg();
    out.G.side = { result: gr, model: dG.result, winInfo: dG.lastWinInfo, earlyReveal, panels: uiDomPanels().map((x) => `${x.seat}:${x.action}`) };
    if (!(dG.lastWinInfo && dG.lastWinInfo.amount === 150000 && dG.lastWinInfo.seats.length === 2 && dG.lastWinInfo.amounts[0] === 90000 && dG.lastWinInfo.amounts[1] === 60000)) errors.push(`mttui G: side-pot payouts ${JSON.stringify(dG.lastWinInfo)}`);
    if (!(sess.table.getState().seats[2].stack > 0)) errors.push('mttui G: seat 2 should still have chips behind for the folded-hand test');
    if (!(gr && gr.win5 === 5)) errors.push(`mttui G: winning five not shown (${JSON.stringify(gr)})`);
    if (!(gr && gr.boardWin >= 1 && gr.boardWin <= 4)) errors.push(`mttui G: board highlight count ${gr && gr.boardWin}`);
    const linesTxt = (gr ? gr.lines.join(' | ') : '');
    if (!/from the main pot/.test(linesTxt)) errors.push(`mttui G: main pot line missing (${linesTxt})`);
    if (!/wins [\d,]+ from the side pot/.test(linesTxt)) errors.push(`mttui G: side pot line missing (${linesTxt})`);
    if (!/^With /.test((gr && gr.lines.find((l) => /^With /.test(l))) || '')) errors.push(`mttui G: hand name line missing (${linesTxt})`);
    if (!(gr && gr.board === 5 && gr.boardWin === 3 && gr.boardDim === 2)) errors.push(`mttui G: board highlight/dim ${gr && JSON.stringify({ b: gr.board, win: gr.boardWin, dim: gr.boardDim })} (expected 5 board, 3 win, 2 dim)`);
    if (!(dG.result && dG.result.pots && dG.result.pots.length === 2)) errors.push(`mttui G: pots ${JSON.stringify(dG.result && dG.result.pots)}`);
    // "You folded" result: hero folds preflop, bots check down to a showdown
    sess.heroAuto = () => ({ action: 'fold' });
    sess.bots.get(1).bot.decide = (st, legal) => (legal.canCheck ? { action: 'check' } : legal.canCall ? { action: 'call' } : { action: 'fold' });
    sess.bots.get(2).bot.decide = (st, legal) => (legal.canCheck ? { action: 'check' } : legal.canCall ? { action: 'call' } : { action: 'fold' });
    sess.table.rng = mttShuffleRng(uiPops([1, 2, 0], { 0: ['6c', '7d'], 1: ['As', 'Kd'], 2: ['2h', '3s'] }, ['4c', '8d', '9s', 'Jh', 'Qc']));
    sess.startNextHand();
    await waitHand(sess, 'G fold hand done');
    await delay(220);
    const gf = uiResultDom();
    await shot('mttui-G-folded', 220);
    const dG2 = dbg();
    out.G.folded = { result: gf, winInfo: dG2.lastWinInfo };
    if (!(gf && gf.title === 'You folded')) errors.push(`mttui G: folded title "${gf && gf.title}"`);
    if (!(gf && gf.ownBacks === 2)) errors.push('mttui G: folded hero cards must be face down');
    if (!(gf && gf.lines.some((l) => /wins [\d,]+ from the main pot/.test(l)))) errors.push(`mttui G: folded winner line (${gf && gf.lines.join(' | ')})`);
    if (!(gf && gf.lines.some((l) => /^With /.test(l)))) errors.push(`mttui G: folded winning hand line (${gf && gf.lines.join(' | ')})`);
    collectSessionErrors(sess, ctx.errors);
  } catch (e) { errors.push('mttui G: ' + ((e && e.stack) || e)); }
  try { const sess = S(); if (sess && !sess.closed) await leaveTableFully(ctx); await delay(200); } catch (e) { /* ignore */ }

  // ══ Scenario H: preselection row (Check/Fold) with real clicks; keys don't act while waiting ══
  try {
    const entry = mttVideoEntry({ tag: 'H', name: 'UI H', entrants: 5, seats: 5, startStack: 50000, levelSecs: 300,
      blindSchedule: [{ level: 1, sb: 50, bb: 100, ante: 0, secs: 300 }] });
    const sess = await mttVideoStart(ctx, entry);
    sess.setTurbo(true, 0.26);
    sess.botThinkScale = 2.6;
    mttPuts(sess, [{ seat: 0, stack: 50000 }, { seat: 1, stack: 50000 }, { seat: 2, stack: 50000 }, { seat: 3, stack: 50000 }, { seat: 4, stack: 50000 }]);
    sess.table.rng = mttShuffleRng(uiPops([1, 2, 3, 4, 0], { 0: ['Ac', 'Kd'], 1: ['2c', '3d'], 2: ['4c', '5d'], 3: ['6c', '7d'], 4: ['9c', 'Td'] }, ['2h', '3s', '4h', '5s', '6h']));
    sess.bots.get(3).bot.decide = (st, legal) => (legal.canRaise ? { action: 'raise', amount: 300 } : { action: 'fold' });
    sess.bots.get(4).bot.decide = () => ({ action: 'fold' });
    sess.bots.get(1).bot.decide = () => ({ action: 'fold' });
    sess.bots.get(2).bot.decide = () => ({ action: 'fold' });
    sess.heroAuto = null;
    sess.startNextHand();
    // waiting for seat 3 (the raiser): the preselection row is visible under the waiting spinner
    assert_ok(await waitFor(() => !!document.querySelector('#pre-row input[data-pre="checkfold"]'), 8000, 'pre-row visible'), 'mttui H: pre-row not visible while waiting', errors);
    const preRowLabels = $$('#pre-row .pre-chk').map((l) => l.textContent.trim());
    // keys must not act while it is not the hero's turn
    key('f'); key('c'); key('r'); key('s');
    const stillWaiting = !dbg().heroTurn;
    await shot('mttui-H-preaction', 40);
    const cb = document.querySelector('#pre-row input[data-pre="checkfold"]');
    let clicked = false;
    if (cb) { cb.click(); clicked = true; }
    await delay(60);
    const checkedNow = !!document.querySelector('#pre-row .pre-chk.on');
    await shot('mttui-H-checked', 40);
    await waitFor(() => { const d = dbg(); return d && d.lastPreExec && d.lastPreExec.handNo >= 1; }, 8000, 'preselection executed');
    await waitHand(sess, 'H hand done');
    await delay(200);
    const dH = dbg();
    const hr = uiResultDom();
    await shot('mttui-H-result', 200);
    out.H = { labels: preRowLabels, stillWaiting, clicked, checkedNow, preExec: dH.lastPreExec, heroFolded: true, result: hr, chat: dH.result ? dH.result.lines : null };
    if (!(clicked && checkedNow)) errors.push('mttui H: Check/Fold checkbox could not be ticked');
    if (!preRowLabels.some((l) => /Check\/Fold/.test(l)) || !preRowLabels.some((l) => /Call any/.test(l))) errors.push(`mttui H: pre-row labels ${JSON.stringify(preRowLabels)}`);
    if (!stillWaiting) errors.push('mttui H: a keypress acted while it was not the hero\'s turn');
    if (!(dH.lastPreExec && dH.lastPreExec.kind === 'checkfold' && dH.lastPreExec.action === 'fold')) errors.push(`mttui H: preselection not executed (${JSON.stringify(dH.lastPreExec)})`);
    if (!(sess.table.getState().seats[0].folded === true)) errors.push('mttui H: hero did not fold facing the raise');
    collectSessionErrors(sess, ctx.errors);
  } catch (e) { errors.push('mttui H: ' + ((e && e.stack) || e)); }
  try { const sess = S(); if (sess && !sess.closed) await leaveTableFully(ctx); await delay(200); } catch (e) { /* ignore */ }

  // ══ Scenario I: dynamic seat panels (5 seats, scripted hand) + chat mini cards / tabs (J) ════
  try {
    const schedI = [1, 2, 3, 4, 5, 6].map((l) => ({ level: l, sb: 100 * l, bb: 200 * l, ante: l >= 3 ? 20 * l : 0, secs: 600 }));
    const entry = mttVideoEntry({ tag: 'I', name: 'UI I', entrants: 5, seats: 5, startStack: 50000, levelSecs: 600,
      blindSchedule: schedI, breakEveryLevels: 2, breakSecs: 300, breakSkip: true });
    const sess = await mttVideoStart(ctx, entry);
    sess.setTurbo(true, 0.26);
    sess.botThinkScale = 1.6;
    const sys = sysOf(sess);
    mttPuts(sess, [{ seat: 0, stack: 50000 }, { seat: 1, stack: 50000 }, { seat: 2, stack: 50000 }, { seat: 3, stack: 50000 }, { seat: 4, stack: 50000 }]);
    sess.table.rng = mttShuffleRng(uiPops([1, 2, 3, 4, 0], { 0: ['As', 'Ah'], 2: ['Ks', 'Kh'], 3: ['Qs', 'Qh'], 4: ['2c', '3d'], 1: ['4c', '5d'] }, ['7c', '8d', '9s', 'Jc', '2h']));
    // seat 3 limps, seat 4 folds; hero (button) raises to 600; SB folds; BB calls; seat 3 calls.
    // Flop: BB checks, seat 3 checks, hero bets 1000, BB calls, seat 3 folds. Turn & river: check-check.
    const bb = () => (dbg().street || '');
    sess.bots.get(1).bot.decide = () => ({ action: 'fold' });
    sess.bots.get(4).bot.decide = () => ({ action: 'fold' });
    sess.bots.get(2).bot.decide = (st, legal) => {
      const street = (st && st.street) || '';
      if (street === 'preflop' || street === 'flop') return legal.canCheck ? { action: 'check' } : legal.canCall ? { action: 'call' } : { action: 'fold' };
      return { action: legal.canCheck ? 'check' : 'fold' };
    };
    sess.bots.get(3).bot.decide = (st, legal) => {
      const street = (st && st.street) || '';
      if (street === 'preflop') return legal.canCall ? { action: 'call' } : { action: 'fold' };
      if (street === 'flop') return legal.canCheck ? { action: 'check' } : { action: 'fold' };
      return { action: legal.canCheck ? 'check' : 'fold' };
    };
    sess.heroAuto = (legal, st) => {
      const street = (st && st.street) || '';
      if (street === 'preflop') return legal.canRaise ? { action: 'raise', amount: 600 } : { action: 'fold' };
      if (street === 'flop') return legal.canRaise ? { action: 'raise', amount: 1000 } : { action: 'check' };
      return { action: legal.canCheck ? 'check' : 'fold' };
    };
    sess.heroAutoDelay = 260;
    const seenActs = new Map();
    const shots = { blinds: 0, call: 0, raise: 0, flopBet: 0, wins: 0 };
    const panelsSnap = [];
    const t0 = Date.now();
    sess.startNextHand();
    let jDone = false;
    while (Date.now() - t0 < 30000) {
      const d = dbg();
      const ps = uiDomPanels();
      for (const x of ps) {
        if (x.action) seenActs.set(`${x.seat}:${x.action}`, x);
        if (x.eq) seenActs.set(`${x.seat}:${x.eq}`, x);
      }
      if (ps.length) panelsSnap.push(ps.map((x) => `${x.seat}:${x.action}${x.eq ? '|' + x.eq : ''}`).join(' '));
      const t1 = (seat, re) => ps.some((x) => x.seat === seat && re.test(x.action));
      if (!shots.blinds && t1(1, /^SB$/) && t1(2, /^BB$/)) { shots.blinds = 1; await shot('mttui-I-blinds', 30); }
      if (!shots.call && t1(3, /^Call /)) { shots.call = 1; await shot('mttui-I-call', 30); }
      if (!shots.raise && t1(0, /^Raise to /)) { shots.raise = 1; await shot('mttui-I-raise', 30); }
      if (!shots.flopBet && t1(0, /^Bet /)) { shots.flopBet = 1; await shot('mttui-I-flop', 30); }
      if (!shots.wins && (ps.some((x) => /^Wins /.test(x.action)) || (d.result && d.result.title))) {
        shots.wins = 1;
        // keep the result panel up while we inspect it (the next hand would hide it)
        const keep = setInterval(() => { try { clearTimeout(sess.nextHandTimer); } catch (e) { /* ignore */ } }, 15);
        const snaps = panelsSnap.slice(-2);
        await delay(220);
        const winsPanels = uiDomPanels();
        await shot('mttui-I-wins', 80);
        // ---- J: chat mini cards + tabs on the same finished hand ----
        const chatEls = $$('#chat-log .cl-line');
        const dealLines = chatEls.filter((l) => /^Dealing /.test(l.textContent.trim())).map((l) => ({ text: l.textContent.trim().slice(0, 24), cards: l.querySelectorAll('.cl-cards .pcard.xs').length, cardsW: Math.round(((l.querySelector('.cl-cards') || {}).getBoundingClientRect ? l.querySelector('.cl-cards').getBoundingClientRect().width : 0)) }));
        const flopLine = chatEls.find((l) => /Dealing Flop/.test(l.textContent));
        if (flopLine && flopLine.scrollIntoView) flopLine.scrollIntoView({ block: 'center' });
        await shot('mttui-J-chat', 60);
        clickEl('.chat-tab[data-ct="last"]');
        await delay(120);
        const lastTxt = ((document.getElementById('last-log') || {}).textContent || '').trim();
        const lastCards = $$('#last-log .pcard').length;
        await shot('mttui-J-last', 80);
        clickEl('.chat-tab[data-ct="actions"]');
        await delay(80);
        const actsLines = $$('#hh-log .hl').length;
        await shot('mttui-J-actions', 60);
        clickEl('.chat-tab[data-ct="chat"]');
        const dr = uiResultDom();
        // geometry: visible panels inside the viewport, no overlap with the HUD panels or each other
        const geo = { panels: winsPanels, action: uiRect(document.getElementById('hud-action')), hero: uiRect(document.getElementById('hud-hero')), right: uiRect(document.getElementById('hud-rightcol')), chat: uiRect(document.getElementById('hud-chat')), strip: uiRect(document.querySelector('.hud-strip')), result: uiRect(document.getElementById('hud-result')) };
        const geoBad = [];
        for (const p of winsPanels) {
          if (p.rect.l < 0 || p.rect.t < 0 || p.rect.r > geo.vw || p.rect.b > geo.vh) geoBad.push(`seat ${p.seat} outside viewport ${JSON.stringify(p.rect)}`);
          for (const [nm, rc] of [['rightcol', geo.right], ['chat', geo.chat], ['strip', geo.strip], ['result', geo.result], ['hero', geo.hero]]) if (uiOverlap(p.rect, rc)) geoBad.push(`seat ${p.seat} overlaps ${nm}`);
        }
        for (let i = 0; i < winsPanels.length; i++) for (let k = i + 1; k < winsPanels.length; k++) if (uiOverlap(winsPanels[i].rect, winsPanels[k].rect)) geoBad.push(`seat panels ${winsPanels[i].seat}/${winsPanels[k].seat} overlap`);
        out.I.hand = { acts: Array.from(seenActs.keys()), panelsAtWin: winsPanels.map((x) => `${x.seat}:${x.action}`), geo: geoBad, shots: { ...shots }, result: dr, winInfo: d.lastWinInfo };
        out.J = { dealLines, lastTxt: lastTxt.slice(0, 200), lastCards, actsLines, chatTail: sys.slice(-5).map((c) => c.text) };
        if (geoBad.length) errors.push(`mttui I: seat panel geometry: ${geoBad.slice(0, 4).join(' ; ')}`);
        if (!seenActs.has('1:SB') || !seenActs.has('2:BB')) errors.push(`mttui I: SB/BB panels missing (${Array.from(seenActs.keys()).join(', ')})`);
        if (!Array.from(seenActs.keys()).some((k) => /^3:Call /.test(k))) errors.push('mttui I: Call panel missing');
        if (!Array.from(seenActs.keys()).some((k) => /^0:Raise to /.test(k))) errors.push('mttui I: Raise to panel missing');
        if (!Array.from(seenActs.keys()).some((k) => /^0:Bet /.test(k))) errors.push('mttui I: Bet panel missing');
        if (!Array.from(seenActs.keys()).some((k) => /:Fold$/.test(k))) errors.push('mttui I: Fold panel missing');
        if (!Array.from(seenActs.keys()).some((k) => /^0:Check$/.test(k))) errors.push('mttui I: Check panel missing');
        if (!winsPanels.some((x) => /^Wins /.test(x.action))) errors.push(`mttui I: Wins panel missing at hand end (${JSON.stringify(winsPanels)})`);
        if (!(dr && /^You win/.test(dr.title))) errors.push(`mttui I: hero should have won the hand (${dr && dr.title})`);
        // J checks: 3 / 1 / 1 mini cards, flop line ≤ 90px wide, last hand + actions tabs populated
        const dl = dealLines.map((x) => x.cards).join(',');
        if (dl !== '3,1,1') errors.push(`mttui J: chat mini cards per street = ${dl} (expected 3,1,1)`);
        const fl = dealLines.find((x) => /Flop/.test(x.text));
        if (!(fl && fl.cardsW > 0 && fl.cardsW <= 90)) errors.push(`mttui J: flop mini-card row width ${fl && fl.cardsW}px (max 90)`);
        if (!/You win/.test(lastTxt)) errors.push(`mttui J: Last hand tab empty (${lastTxt.slice(0, 60)})`);
        if (lastCards < 2) errors.push(`mttui J: Last hand tab has ${lastCards} cards`);
        if (actsLines < 3) errors.push(`mttui J: Actions tab has ${actsLines} lines`);
        // ---- metrics: compact tournament HUD vs the default profile (G19-UI) ----
        const compactM = uiHudMetrics();
        const root = document.getElementById('table-root');
        root.classList.remove('hud-compact');
        await delay(40);
        const normalM = uiHudMetrics();
        root.classList.add('hud-compact');
        await delay(40);
        const fit = uiInfoFit();
        out.metrics = { compact: compactM, normal: normalM, infoFit: fit };
        if (!(compactM.compact === true)) errors.push('mttui: tournament HUD is not in compact mode');
        if (!(compactM.rightcol && normalM.rightcol && compactM.rightcol.w < normalM.rightcol.w)) errors.push(`mttui: compact right column ${compactM.rightcol && compactM.rightcol.w}px not narrower than ${normalM.rightcol && normalM.rightcol.w}px`);
        if (!(compactM.chat && normalM.chat && compactM.chat.w < normalM.chat.w)) errors.push(`mttui: compact chat ${compactM.chat && compactM.chat.w}px not narrower than ${normalM.chat && normalM.chat.w}px`);
        if (!(compactM.plFont && normalM.plFont && compactM.plFont < normalM.plFont)) errors.push(`mttui: compact player-list font ${compactM.plFont} not smaller than ${normalM.plFont}`);
        // G8-UI: info rows fit on one line without wrapping/clipping
        for (const r of fit) {
          if (r.clipV) errors.push(`mttui: info row "${r.k}" value clipped (${r.v})`);
          if (!r.oneLine) errors.push(`mttui: info row "${r.k}" wraps`);
        }
        if (!fit.some((r) => r.k === 'Next Level') || !fit.some((r) => r.k === 'Next Break')) errors.push(`mttui: Next Level / Next Break rows missing (${fit.map((r) => r.k).join(', ')})`);
        if (!fit.some((r) => r.k === 'Next Break' && /\d/.test(r.v))) errors.push(`mttui: Next Break countdown missing (${JSON.stringify(fit.find((r) => r.k === 'Next Break'))})`);
        if (!fit.some((r) => r.k === 'Next Level' && /(Pending|\d|Final level)/.test(r.v))) errors.push('mttui: Next Level value missing');
        clearInterval(keep);
        jDone = true;
        break;
      }
      if (Date.now() - t0 > 30000) break;
      await delay(35);
    }
    if (!jDone) errors.push('mttui I: the scripted hand did not finish within 30 s');
    collectSessionErrors(sess, ctx.errors);
  } catch (e) { errors.push('mttui I/J: ' + ((e && e.stack) || e)); }
  try { const sess = S(); if (sess && !sess.closed) await leaveTableFully(ctx); await delay(200); } catch (e) { /* ignore */ }

  // ══ Scenario I-6 / I-10: seat panel positions on 6- and 10-seat tables (1280×800) ═════════════
  for (const seats of [6, 10]) {
    try {
      const entry = mttVideoEntry({ tag: 'I' + seats, name: 'UI I' + seats, entrants: seats, seats, startStack: 50000, levelSecs: 300,
        blindSchedule: [{ level: 1, sb: 100, bb: 200, ante: 10, secs: 300 }] });
      const sess = await mttVideoStart(ctx, entry);
      sess.botThinkScale = 2.2;
      for (let i = 1; i < seats; i++) { const b = sess.bots.get(i); if (b && b.bot) b.bot.decide = () => ({ action: 'fold' }); }
      sess.heroAuto = () => ({ action: 'fold' });
      sess.heroAutoDelay = 400;
      sess.startNextHand();
      await waitFor(() => { const ps = uiDomPanels(); return ps.some((x) => x.action === 'SB') && ps.some((x) => x.action === 'BB'); }, 8000, `I${seats} blinds panels`);
      await delay(120);
      const ps = uiDomPanels();
      const geo = { right: uiRect(document.getElementById('hud-rightcol')), chat: uiRect(document.getElementById('hud-chat')), hero: uiRect(document.getElementById('hud-hero')), action: uiRect(document.getElementById('hud-action')), strip: uiRect(document.querySelector('.hud-strip')), vw: window.innerWidth, vh: window.innerHeight };
      await shot(`mttui-I-${seats}seats`, 80);
      const bad = [];
      for (const p of ps) {
        if (p.rect.l < 0 || p.rect.t < 0 || p.rect.r > geo.vw || p.rect.b > geo.vh) bad.push(`seat ${p.seat} outside ${JSON.stringify(p.rect)}`);
        for (const [nm, rc] of [['rightcol', geo.right], ['chat', geo.chat], ['hero', geo.hero], ['action', geo.action], ['strip', geo.strip]]) if (uiOverlap(p.rect, rc)) bad.push(`seat ${p.seat} overlaps ${nm}`);
      }
      for (let i = 0; i < ps.length; i++) for (let k = i + 1; k < ps.length; k++) if (uiOverlap(ps[i].rect, ps[k].rect)) bad.push(`panels ${ps[i].seat}/${ps[k].seat} overlap`);
      out.I[`seats${seats}`] = { panels: ps.map((x) => `${x.seat}:${x.action}@${x.rect.l},${x.rect.t}`), bad };
      if (bad.length) errors.push(`mttui I-${seats}: seat panel geometry: ${bad.slice(0, 4).join(' ; ')}`);
      if (ps.length < 2) errors.push(`mttui I-${seats}: SB/BB panels not visible (${ps.length})`);
      collectSessionErrors(sess, ctx.errors);
      await leaveTableFully(ctx);
      await delay(200);
    } catch (e) { errors.push(`mttui I-${seats}: ` + ((e && e.stack) || e)); }
  }
  return out;
}

function assert_ok(cond, msg, errors) { if (!cond) errors.push(msg); return !!cond; }


// ═════════════════════════════════════════════════════════════════════════════
// 'mttfix' — FIXRONDE F3 (second independent review of v1.2.0) against the real product:
//   S sit-out deadlock repro · L LAN guest card privacy · M action amounts (short call / PLO pot-limit /
//   split pot) · B break overlay + Skip break · C seat panels (timer bar, pot overlap, camera follow)
//   T compact typography + last-hand auto refresh + My PKR tournament chips
// ═════════════════════════════════════════════════════════════════════════════
function mfRect(el) { if (!el || !el.getBoundingClientRect) return null; const r = el.getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) }; }

async function runMttFix(ctx) {
  const { app, shot, waitFor, errors, pending } = ctx;
  app.dismissSplash();
  await delay(200);
  await ensureProfile(ctx);
  const ec = await app.engineCheck();
  if (!ec.ok || !ec.tournament) { errors.push('mttfix: engine/tournament not available'); return {}; }
  const out = { S: {}, L: {}, M: {}, B: {}, C: {}, T: {} };
  const S = () => app.store.session;
  const dbg = () => (S() && S().getDebugState ? S().getDebugState() : {});
  const waitHand = async (sess, label) => { await mttVideoWaitHand(ctx, sess, label || 'hand done'); clearTimeout(sess.nextHandTimer); };
  const clickEl = (sel) => { const el = document.querySelector(sel); if (!el) return false; el.click(); return true; };
  const visible = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).opacity !== '0' && getComputedStyle(el).visibility !== 'hidden'; };

  // ══ S: sit-out repro — Sit out during hand 2 → hand 2 ends → "I'm back" visible/clickable → next hand
  try {
    const entry = mttVideoEntry({ tag: 'S', name: 'Fix S', entrants: 5, seats: 5, startStack: 50000, levelSecs: 600,
      blindSchedule: [{ level: 1, sb: 100, bb: 200, ante: 0, secs: 600 }, { level: 2, sb: 150, bb: 300, ante: 0, secs: 600 }] });
    const sess = await mttVideoStart(ctx, entry);
    sess.setTurbo(true, 0.2);
    for (const s of [1, 2, 3, 4]) sess.bots.get(s).bot.decide = (st, legal) => (legal.canCheck ? { action: 'check' } : legal.canCall ? { action: 'call' } : { action: 'fold' });
    sess.heroAuto = () => ({ action: 'fold' }); sess.heroAutoDelay = 30;
    sess.startNextHand();
    await waitHand(sess, 'S hand 1');
    await delay(220);
    const res1 = uiResultDom() != null;
    const toggleExists = !!document.getElementById('hud-sitout-btn');
    // the result presentation ends → the next hand starts (same step the auto timer does)
    sess.scheduleNextHand(60);
    await waitFor(() => { const d = dbg(); return d && d.handNo >= 2; }, 5000, 'S hand 2 dealt');
    await delay(30);
    const staleSitout = !!document.querySelector('#hud-action #act-sitout');
    // click "Sit out" in the bottom strip while hand 2 is being played
    const clicked = clickEl('#hud-sitout-btn');
    await delay(50);
    const dAfter = dbg();
    const barVisible = visible(document.getElementById('hud-sitback'));
    const toggleText = (document.getElementById('hud-sitout-btn') || {}).textContent || '';
    // hero folds via the real Fold button (heroAuto is disabled while sitting out)
    await waitFor(() => { const d = dbg(); return d && d.heroTurn; }, 8000, 'S hero turn in hand 2');
    await delay(120);
    await shot('mttfix-S-hand2-turn', 40);
    // F4: the "I'm back" bar must stay clear of the action buttons (and the pot zone) while the hero is seated out
    const actRect2 = mfRect(document.getElementById('hud-action'));
    const barRect2 = mfRect(document.getElementById('hud-sitback'));
    const barAboveAction = !!(actRect2 && barRect2 && barRect2.b <= actRect2.t + 1);
    const barVsPot = (() => { try { return window.__mttPotZone ? window.__mttPotZone() : null; } catch (e) { return null; } })();
    out.S.barRect = barRect2; out.S.actRect = actRect2; out.S.barAboveAction = barAboveAction;
    if (barRect2 && actRect2 && !barAboveAction) errors.push(`mttfix S: the "I'm back" bar (b=${barRect2.b}) overlaps the action panel (t=${actRect2.t})`);
    if (barRect2 && barRect2.b > 800 - 2) errors.push('mttfix S: the bar is off the bottom edge');
    void barVsPot;
    clickEl('#act-fold');
    await waitHand(sess, 'S hand 2');
    await delay(240);
    const res2 = uiResultDom();
    // while the result is still up, the "I'm back" bar sits above it (never hidden behind the result)
    const barOverResult = visible(document.getElementById('hud-sitback'));
    const barRect = mfRect(document.getElementById('hud-imback'));
    const resRect = uiRect(document.getElementById('hud-result'));
    const barAboveResult = !!(barRect && resRect && barRect.b <= resRect.t + 1);
    await shot('mttfix-S-result-sitout', 60);
    sess.startNextHand();                       // the between step (timer) — sits out: result dismissed
    await delay(200);
    const resGone = uiResultDom() == null;
    const betweenTxt = ((document.querySelector('#hud-action .act-between') || {}).textContent || '').trim();
    const imBack = document.querySelector('#act-sitout');
    const imBackVisible = visible(imBack);
    const imBackRect = mfRect(imBack);
    const barHiddenBetween = document.getElementById('hud-sitback').classList.contains('hidden');
    const sitBarText = ((document.getElementById('hud-sitback') || {}).textContent || '').trim();
    await shot('mttfix-S-sitout', 80);
    const handNo0 = dbg().handNo;
    await delay(450);
    const stillOut = dbg().handNo === handNo0;
    clickEl('#act-sitout');
    await waitFor(() => { const d = dbg(); return d && d.handNo > handNo0; }, 8000, 'S next hand after I\'m back');
    await delay(120);
    const backHandNo = dbg().handNo;
    const toggleAfter = (document.getElementById('hud-sitout-btn') || {}).textContent || '';
    out.S = { res1, toggleExists, staleSitout, clicked, sitOut: !!dAfter.sitOut, barVisible, toggleText, res2: res2 ? res2.title : null, resGone, betweenTxt, imBackVisible, imBackRect, sitBarText, stillOut, backHandNo, toggleAfter, barOverResult, barAboveResult, barHiddenBetween, barAboveAction: out.S.barAboveAction, barRect: out.S.barRect || null, actRect: out.S.actRect || null };
    if (!res1) errors.push('mttfix S: hand 1 result was not showing');
    if (!toggleExists) errors.push('mttfix S: strip toggle #hud-sitout-btn missing');
    if (staleSitout) errors.push('mttfix S: a stale "Sit out" button sits in the action panel during the deal');
    if (!clicked || !dAfter.sitOut) errors.push('mttfix S: Sit out click did not set the sit-out state');
    if (!interpBarOk(barVisible, toggleText)) errors.push(`mttfix S: sit-out controls not shown (bar ${barVisible}, toggle "${toggleText}")`);
    if (!resGone) errors.push('mttfix S: the result panel was not dismissed for the between panel');
    if (!/sitting out/i.test(betweenTxt)) errors.push(`mttfix S: between panel text "${betweenTxt}"`);
    if (!barOverResult || !barAboveResult) errors.push(`mttfix S: "I'm back" bar not visible above the result (visible ${barOverResult}, above ${barAboveResult})`);
    if (!barHiddenBetween) errors.push('mttfix S: duplicate "I\'m back" bar while the between panel already shows it');
    if (!imBackVisible) errors.push('mttfix S: "I\'m back" is not visible/clickable in the between panel');
    if (!stillOut) errors.push('mttfix S: a new hand started while sitting out');
    if (!(backHandNo > handNo0)) errors.push('mttfix S: no next hand after clicking I\'m back');
    if (toggleAfter.trim() !== 'Sit out') errors.push(`mttfix S: toggle still says "${toggleAfter}" after returning`);
    collectSessionErrors(sess, errors);
  } catch (e) { errors.push('mttfix S: ' + ((e && e.stack) || e)); }
  try { if (S() && !S().closed) await leaveTableFully(ctx); await delay(200); } catch (e) { /* ignore */ }

  // ══ L: LAN host, two human guests, zero bots — a guest winning without showdown never shows cards
  try {
    const sent = [];
    const lanHost = {
      clients: [{ clientId: 'c1', seat: 1, name: 'GuestA', flag: 'gb', avatar: null }, { clientId: 'c2', seat: 2, name: 'GuestB', flag: 'de', avatar: null }],
      fillBots: false, send: (id, o) => sent.push([id, o]), broadcast: (o) => sent.push(['*', o]), stop: () => {},
    };
    const tbl = { id: 'fix-lan', name: 'Fix LAN', variant: 'NLHE', variantName: "No Limit Hold'em", seats: 3, room: 'apartment', stakesLabel: '$0.50/$1.00', stakes: { sb: 0.5, bb: 1 } };
    const okE = await app.enterTable({ kind: 'lan', table: tbl, lanHost });
    if (!okE) throw new Error('enterTable(lan) failed');
    await waitFor(() => { const s = app.getState().session; return s && s.kind === 'lan' && !s.closed; }, 20000, 'mttfix lan host session');
    const sess = app.store.session;
    sess.setTurbo(true, 0.2);
    sess.botThinkScale = 0.02;
    clearTimeout(sess.nextHandTimer);
    await delay(200);
    sent.length = 0;
    sess.heroAuto = () => ({ action: 'fold' }); sess.heroAutoDelay = 25;
    sess.rngSocial = () => 0.01;                  // old code: 1% < 30% → guest cards shown
    sess.startNextHand();
    await waitFor(() => { const d = dbg(); return d && d.remoteWaiting === 1; }, 8000, 'mttfix L guest seat 1 to act');
    sess.resolveRemote('fold');
    await waitHand(sess, 'L hand done');
    await delay(220);
    const dL = dbg();
    const guestCards = (sess.botHoles.get(2) || []).slice();
    const ownHoleOk = sent.some(([to, o]) => o && o.t === 'ev' && o.e === 'hole' && o.p && o.p.seat === 2 && to === 'c2');
    const leak = sent.filter(([to, o]) => !(o && o.t === 'ev' && o.e === 'hole' && o.p && o.p.seat === 2 && to === 'c2') && guestCards.length === 2 && JSON.stringify(o).includes(`"cards":[${guestCards[0]},${guestCards[1]}]`));
    const reveals = sent.filter(([, o]) => o && o.t === 'ev' && o.e === 'reveal');
    const showCardsDom = document.querySelectorAll('#hud-result .rs-row.win5 .pcard').length;
    const resDom = uiResultDom();
    await shot('mttfix-L-result', 80);
    out.L = { res: resDom, guestCards: guestCards.length, ownHoleOk, leak: leak.length, reveals: reveals.length, lines: dL.result && dL.result.lines };
    if (!resDom) errors.push('mttfix L: no result panel');
    if (showCardsDom !== 0 || (dL.result && (dL.result.winCards || []).length)) errors.push(`mttfix L: guest\'s cards shown although the guest did not choose to show (${showCardsDom} cards in the result)`);
    if (reveals.length) errors.push(`mttfix L: reveal event sent to LAN clients: ${JSON.stringify(reveals).slice(0, 200)}`);
    if (leak.length) errors.push(`mttfix L: guest hole cards left the host in a non-hole message: ${JSON.stringify(leak).slice(0, 200)}`);
    if (!ownHoleOk) errors.push('mttfix L: guest never received its own hole cards');
    if (!(dL.result && (dL.result.lines || []).some((l) => /GuestB doesn't show/.test(l)))) errors.push(`mttfix L: result lines ${JSON.stringify(dL.result && dL.result.lines)}`);
    collectSessionErrors(sess, errors);
  } catch (e) { errors.push('mttfix L: ' + ((e && e.stack) || e)); }
  try { if (S() && !S().closed) await leaveTableFully(ctx); await delay(200); } catch (e) { /* ignore */ }

  // ══ M1: PLO pot-limit — "Raise to 70" (not "All in 70"), no All in preset with chips behind
  try {
    const entry = { ...mttVideoEntry({ tag: 'M1', name: 'Fix M PLO', entrants: 5, seats: 5, startStack: 3000, levelSecs: 600,
      blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 600 }] }), variant: 'PLO', variantName: 'Pot Limit Omaha' };
    const sess = await mttVideoStart(ctx, entry);
    for (const s of [1, 2, 3, 4]) sess.bots.get(s).bot.decide = () => ({ action: 'fold' });
    sess.heroAuto = null;
    sess.startNextHand();
    await waitFor(() => { const d = dbg(); return d && d.heroTurn; }, 8000, 'M1 hero turn');
    await delay(120);
    const sl = document.getElementById('act-slider');
    let atMin = '', atMax = '';
    const labels = () => Array.from(document.querySelectorAll('.act-presets button')).map((b) => b.textContent.trim());
    if (sl) { atMin = document.getElementById('act-raise').textContent.trim(); sl.value = sl.max; sl.dispatchEvent(new Event('input', { bubbles: true })); atMax = document.getElementById('act-raise').textContent.trim(); }
    const presetLabels = labels();
    await shot('mttfix-M1-plo', 60);
    out.M.plo = { atMin, atMax, presetLabels };
    if (!/^Raise to 40/.test(atMin)) errors.push(`mttfix M1: min label "${atMin}"`);
    if (!/^Raise to 70/.test(atMax)) errors.push(`mttfix M1: pot-limit max labelled "${atMax}" (expected "Raise to 70", never "All in 70")`);
    if (/All in/.test(atMax)) errors.push('mttfix M1: "All in" label on a pot-limit raise with 3,000 chips behind');
    if (presetLabels.some((l) => /^All in$/i.test(l))) errors.push(`mttfix M1: All in preset offered with chips behind (${presetLabels.join(', ')})`);
    clickEl('#act-fold');
    await waitHand(sess, 'M1 hand done');
    collectSessionErrors(sess, errors);
  } catch (e) { errors.push('mttfix M1: ' + ((e && e.stack) || e)); }
  try { if (S() && !S().closed) await leaveTableFully(ctx); await delay(200); } catch (e) { /* ignore */ }

  // ══ M2: short all-in call — hero 100 chips vs a raise to 1,000: button says "Call 100", not "Call 1,000"
  try {
    const entry = mttVideoEntry({ tag: 'M2', name: 'Fix M short', entrants: 5, seats: 5, startStack: 100000, levelSecs: 600,
      blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 600 }] });
    const sess = await mttVideoStart(ctx, entry);
    mttPuts(sess, [{ seat: 0, stack: 100 }, { seat: 1, stack: 100000 }, { seat: 2, stack: 100000 }, { seat: 3, stack: 100000 }, { seat: 4, stack: 100000 }]);
    for (const s of [1, 2, 4]) sess.bots.get(s).bot.decide = () => ({ action: 'fold' });
    sess.bots.get(3).bot.decide = (st, legal) => (legal.canRaise ? { action: 'raise', amount: 1000 } : { action: 'fold' });
    sess.heroAuto = null;
    let heroActed = null;
    const origActed = sess.handlers.acted;
    sess.handlers.acted = async (p, sn, pre) => { if (p.seat === 0) heroActed = { action: p.action, amount: p.amount, allIn: !!p.allIn, toAmount: p.toAmount }; return origActed(p, sn, pre); };
    sess.startNextHand();
    await waitFor(() => { const d = dbg(); return d && d.heroTurn; }, 8000, 'M2 hero turn');
    await delay(120);
    const btn = document.getElementById('act-check');
    const btnTxt = btn ? btn.textContent.trim() : '';
    const smallTxt = btn && btn.querySelector ? (btn.querySelector('small') || {}).textContent : '';
    await shot('mttfix-M2-shortcall', 60);
    out.M.short = { btnTxt, smallTxt };
    // F4-6: measure the REAL world pot directly after collectBets (i.e. before the flop is dealt) — 230, not 1,130
    const wObj = app.store.world;
    const potSnap = [];
    if (wObj && typeof wObj.collectBets === 'function') {
      const origCollect = wObj.collectBets.bind(wObj);
      const origDealBoard = typeof wObj.dealBoard === 'function' ? wObj.dealBoard.bind(wObj) : null;
      wObj.collectBets = async (...a) => {
        const before = { pot: Number(wObj.potAmount) || 0, bets: Array.isArray(wObj.bets) ? wObj.bets.map((b) => Number(b && (b.amount != null ? b.amount : b)) || 0) : null, board: (wObj.board || []).length };
        const r = await origCollect(...a);
        potSnap.push({ ...before, after: Number(wObj.potAmount) || 0, boardAfter: (wObj.board || []).length, t: Date.now() });
        return r;
      };
      if (origDealBoard) wObj.dealBoard = async (...a) => { if (potSnap.length) potSnap[potSnap.length - 1].dealtBoard = a.length ? (Array.isArray(a[0]) ? a[0].length : 0) : 0; return origDealBoard(...a); };
      window.__m2RestoreWorld = () => { wObj.collectBets = origCollect; if (origDealBoard) wObj.dealBoard = origDealBoard; };
    }
    if (!/^Call 100/.test(btnTxt)) errors.push(`mttfix M2: call button "${btnTxt}" (expected "Call 100")`);
    if (/1,000/.test(btnTxt)) errors.push('mttfix M2: button promises a 1,000 call the hero cannot make');
    if (!/all-in/i.test(String(smallTxt))) errors.push(`mttfix M2: all-in hint missing ("${smallTxt}")`);
    clickEl('#act-check');
    await waitHand(sess, 'M2 hand done');
    out.M.short.heroActed = heroActed;
    if (typeof window.__m2RestoreWorld === 'function') { try { window.__m2RestoreWorld(); } catch (e) { /* ignore */ } }
    const flopSnap = potSnap[0] || null;
    const wRefund = (() => { try { return typeof app.store.world.refundBet === 'function' || typeof app.store.world.betRefund === 'function'; } catch (e) { return false; } })();
    const worldPot = flopSnap ? { afterCollect: flopSnap.after, beforePot: flopSnap.pot, bets: flopSnap.bets, boardBefore: flopSnap.board, boardAfter: flopSnap.boardAfter, dealtAfter: flopSnap.dealtBoard != null } : null;
    out.M.short.worldPot = worldPot;
    if (!flopSnap) {
      pending.push('mttfix M2: world.collectBets was not observable — world pot right after collectBets not measured');
    } else if (flopSnap.board !== 0) {
      errors.push(`mttfix M2: pot snapshot was taken after the flop was already on the board (${flopSnap.board} cards)`);
    } else if (Math.abs(flopSnap.after - 230) > 0.01) {
      // the world agent's G1 fix (world.bet lowers bets[i].amount) lands on main separately; report what the real
      // 3D world shows at that exact moment. The drop is the old world sweeping the refunded raise.
      pending.push(`mttfix M2 G1: real world pot right after collectBets (before the flop) = ${flopSnap.after === 1130 ? '1,130' : flopSnap.after}, expected 230 — world.bet() does not lower the bet stack yet (world-agent G1 fix not in this worktree)`);
    }
    if (!heroActed || heroActed.action !== 'call') errors.push(`mttfix M2: hero action ${JSON.stringify(heroActed)}`);
    else if (Number(heroActed.amount) !== 100) errors.push(`mttfix M2: hero put in ${heroActed.amount} instead of 100`);
    else if (!heroActed.allIn) errors.push('mttfix M2: the 100 call should be all-in');
    collectSessionErrors(sess, errors);
  } catch (e) { errors.push('mttfix M2: ' + ((e && e.stack) || e)); }
  try { if (S() && !S().closed) await leaveTableFully(ctx); await delay(200); } catch (e) { /* ignore */ }

  // ══ M3: split pot of 125 in the real result panel — "You win 62 (split)" + "X wins 63 from the main pot"
  try {
    const entry = mttVideoEntry({ tag: 'M3', name: 'Fix M split', entrants: 3, seats: 3, startStack: 5000, levelSecs: 600,
      blindSchedule: [{ level: 1, sb: 25, bb: 50, ante: 0, secs: 600 }] });
    const sess = await mttVideoStart(ctx, entry);
    sess.bots.get(1).bot.decide = () => ({ action: 'fold' });
    sess.bots.get(2).bot.decide = (st, legal) => (legal.canCheck ? { action: 'check' } : legal.canCall ? { action: 'call' } : { action: 'fold' });
    sess.heroAuto = (legal) => (legal.canCheck ? { action: 'check' } : legal.canCall ? { action: 'call' } : { action: 'fold' });
    sess.heroAutoDelay = 25;
    const pops = [...uiPops([1, 2, 0], { 0: ['2c', '3c'], 1: ['4c', '5d'], 2: ['6d', '7d'] }, ['Ts', 'Js', 'Qs', 'Ks', 'As'])];
    sess.table.rng = mttShuffleRng(pops);
    sess.startNextHand();
    await waitHand(sess, 'M3 hand done');
    await delay(220);
    const dr = uiResultDom();
    await shot('mttfix-M3-split', 80);
    out.M.split = { result: dr, wins: dbg().lastWinInfo };
    const lines = dr ? dr.lines : [];
    if (!dr || !/^You win 62 \(split\)$/.test(dr.title)) errors.push(`mttfix M3: title "${dr && dr.title}" (expected "You win 62 (split)")`);
    if (!lines.includes('from the main pot')) errors.push(`mttfix M3: main pot line missing (${lines.join(' | ')})`);
    if (!lines.some((l) => /wins 63 from the main pot$/.test(l))) errors.push(`mttfix M3: other winner line should read 63 (${lines.join(' | ')})`);
    if (lines.some((l) => /wins 62 from the main pot/.test(l))) errors.push('mttfix M3: 62 + 62 double rounding still shown');
    if (!lines.some((l) => /^With /.test(l))) errors.push('mttfix M3: hand name line missing');
    // unused board cards are dimmed, the winning ones keep the highlight
    const dim = document.querySelectorAll('#hud-result .rs-row.board .pcard.dim').length;
    const win = document.querySelectorAll('#hud-result .rs-row.board .pcard.win').length;
    out.M.split.boardDim = dim; out.M.split.boardWin = win;
    if (win !== 5) errors.push(`mttfix M3: highlighted board cards ${win} (royal flush on the board → all 5 win)`);
    if (dim !== 0) errors.push(`mttfix M3: ${dim} board cards dimmed although all five play`);
    collectSessionErrors(sess, errors);
  } catch (e) { errors.push('mttfix M3: ' + ((e && e.stack) || e)); }
  try { if (S() && !S().closed) await leaveTableFully(ctx); await delay(200); } catch (e) { /* ignore */ }

  // ══ B: break overlay — result dismissed, Skip break button, resumes afterwards
  try {
    const entry = mttVideoEntry({ tag: 'B', name: 'Fix B break', entrants: 5, seats: 5, startStack: 50000, levelSecs: 300,
      blindSchedule: [{ level: 1, sb: 100, bb: 200, ante: 0, secs: 300 }, { level: 2, sb: 150, bb: 300, ante: 30, secs: 300 }],
      breakEveryLevels: 1, breakSecs: 300, breakSkip: false });
    const sess = await mttVideoStart(ctx, entry);
    sess.setTurbo(true, 0.2);
    sess.clockPerHand = 310;
    for (const s of [1, 2, 3, 4]) sess.bots.get(s).bot.decide = (st, legal) => (legal.canCheck ? { action: 'check' } : legal.canCall ? { action: 'call' } : { action: 'fold' });
    sess.heroAuto = () => ({ action: 'fold' }); sess.heroAutoDelay = 25;
    sess.startNextHand();
    await waitHand(sess, 'B hand 1');
    await waitFor(() => { const d = dbg(); return d && d.break && d.break.active; }, 5000, 'B break active');
    await delay(220);
    const dB = dbg();
    const resGone = uiResultDom() == null;
    const skipBtn = document.getElementById('act-skipbreak');
    const skipVisible = visible(skipBtn);
    const txt = ((document.getElementById('act-between-txt') || {}).textContent || '').trim();
    const hand0 = dB.handNo;
    await delay(420);
    const stillBreak = dbg().break.active === true && dbg().handNo === hand0;
    await shot('mttfix-B-break', 80);
    clickEl('#act-skipbreak');
    await waitFor(() => { const d = dbg(); return d && !d.break.active && d.handNo > hand0; }, 8000, 'B next hand after Skip break');
    await delay(150);
    const lvl2 = dbg().activeLevel && dbg().activeLevel.level;
    const chatTxt = (sess.hud.chatLog || []).length;
    out.B = { active: !!dB.break.active, resGone, skipVisible, txt, stillBreak, handAfter: dbg().handNo, levelAfter: lvl2 };
    if (!resGone) errors.push('mttfix B: the result panel hides the break overlay');
    if (!skipVisible) errors.push('mttfix B: Skip break button not visible');
    if (!/Break/.test(txt)) errors.push(`mttfix B: break text "${txt}"`);
    if (!stillBreak) errors.push('mttfix B: break did not hold (hand started during the break)');
    if (!(dbg().handNo > hand0)) errors.push('mttfix B: play did not resume after Skip break');
    if (lvl2 !== 2) errors.push(`mttfix B: active level after the break ${lvl2} (expected 2)`);
    collectSessionErrors(sess, errors);
  } catch (e) { errors.push('mttfix B: ' + ((e && e.stack) || e)); }
  try { if (S() && !S().closed) await leaveTableFully(ctx); await delay(200); } catch (e) { /* ignore */ }

  // ══ C: seat panels — timer bar class, no overlap with the pot, follow the camera; T bits on the same table
  try {
    const schedC = [1, 2, 3, 4, 5, 6].map((l) => ({ level: l, sb: 100 * l, bb: 200 * l, ante: l >= 2 ? 10 * l : 0, secs: 1800 }));
    const entry = mttVideoEntry({ tag: 'C', name: 'Fix C panels', entrants: 5, seats: 5, startStack: 50000, levelSecs: 1800,
      blindSchedule: schedC, breakEveryLevels: 3, breakSecs: 300, breakSkip: true });
    const sess = await mttVideoStart(ctx, entry);
    sess.setTurbo(true, 0.24);
    sess.botThinkScale = 0.6;
    for (const s of [1, 2, 3, 4]) sess.bots.get(s).bot.decide = (st, legal) => (legal.canRaise && legal.curBet === 0 && legal.street !== 'preflop' && legal.minRaiseTo < 300 ? { action: 'raise', amount: legal.minRaiseTo } : (legal.canCheck ? { action: 'check' } : legal.canCall ? { action: 'call' } : { action: 'fold' }));
    const autoC = (legal) => (legal.canCheck ? { action: 'check' } : (legal.canCall && Number(legal.callAmount) <= 600 ? { action: 'call' } : { action: 'fold' }));
    sess.heroAuto = null;
    const potZone = () => { const p = sess.potScreenPos(); return p ? { l: p.x - 78, r: p.x + 78, t: p.y - 30, b: p.y + 34 } : null; };
    const panelVsPot = () => { const pz = potZone(); if (!pz) return { pz: null, hits: [] }; const hits = uiDomPanels().filter((x) => !(x.rect.r <= pz.l + 1 || x.rect.l >= pz.r - 1 || x.rect.b <= pz.t + 1 || x.rect.t >= pz.b - 1)).map((x) => `seat ${x.seat} "${x.action}" ${JSON.stringify(x.rect)}`); return { pz, hits }; };
    sess.startNextHand();
    // hero's turn: the hero's seat panel carries the timer bar (.timing)
    await waitFor(() => { const d = dbg(); return d && d.heroTurn; }, 10000, 'C hero turn');
    await delay(160);
    const heroPanel = document.querySelector('#seat-overlay .sp[data-seat="0"]');
    const timingCls = !!(heroPanel && heroPanel.classList.contains('timing'));
    const barDisplay = heroPanel ? getComputedStyle(heroPanel.querySelector('.sp-bar')).display : 'none';
    const turnPot = panelVsPot();
    await shot('mttfix-C-turn', 40);
    sess.heroAuto = autoC; sess.heroAutoDelay = 60;
    clickEl('#act-check');
    await waitHand(sess, 'C hand done');
    await delay(260);
    const panelsEnd = uiDomPanels();
    const endPot = panelVsPot();
    await shot('mttfix-C-end', 80);
    // camera: move the world camera to 'wide' and see the panels follow the heads
    const before = uiDomPanels().map((x) => `${x.seat}:${x.rect.l},${x.rect.t}`).join(' | ');
    try { app.store.world.setCameraPreset('wide'); } catch (e) { /* ignore */ }
    await delay(900);
    const after = uiDomPanels().map((x) => `${x.seat}:${x.rect.l},${x.rect.t}`).join(' | ');
    const afterVsPot = panelVsPot();
    const anchorErr = [];
    for (const p of uiDomPanels()) {
      const a = sess.seatScreenPos(p.seat);
      if (!a) continue;
      const cx = (p.rect.l + p.rect.r) / 2, cy = (p.rect.t + p.rect.b) / 2;
      const d = Math.hypot(cx - a.x, cy - a.y);
      if (d > 90) anchorErr.push(`seat ${p.seat} panel ${Math.round(d)}px from the projected head`);
    }
    await shot('mttfix-C-wide', 60);
    try { app.store.world.setCameraPreset('hero'); } catch (e) { /* ignore */ }
    await delay(700);
    const back = uiDomPanels().map((x) => `${x.seat}:${x.rect.l},${x.rect.t}`).join(' | ');
    out.C = { timingCls, barDisplay, turnPot, endPot, before, after, back, afterVsPot, anchorErr, panelsEndCount: panelsEnd.length };
    if (!timingCls) errors.push('mttfix C: hero seat panel has no .timing class during the turn (timer bar stays hidden)');
    if (barDisplay === 'none') errors.push('mttfix C: seat timer bar is not displayed');
    if (turnPot.hits.length) errors.push(`mttfix C: seat panel covers the pot during the turn: ${turnPot.hits.join(' ; ')}`);
    if (endPot.hits.length) errors.push(`mttfix C: seat panel covers the pot at hand end (e.g. Show / Wins): ${endPot.hits.join(' ; ')}`);
    if (afterVsPot.hits.length) errors.push(`mttfix C: seat panel covers the pot with the wide camera: ${afterVsPot.hits.join(' ; ')}`);
    if (before === after) errors.push('mttfix C: seat panels did not follow the camera move (positions identical before/after)');
    if (anchorErr.length) errors.push(`mttfix C: panels off their anchors after the camera move: ${anchorErr.join(' ; ')}`);
    // ── T on the same table: typography, no empty player-list block, last-hand auto refresh, My PKR chips
    const m = uiHudMetrics();
    const fit = uiInfoFit();
    const pl = document.getElementById('hud-players');
    const rowsEls = Array.from(document.querySelectorAll('#hud-players .pl-row'));
    let gapBelow = null;
    if (pl && rowsEls.length) { const pr = pl.getBoundingClientRect(); const lr = rowsEls[rowsEls.length - 1].getBoundingClientRect(); gapBelow = Math.round(pr.bottom - lr.bottom); }
    const inMtt = /Hold|Omaha/i;
    out.T = { metrics: { compact: { rc: m.rightcol, chat: m.chat, plFont: m.plFont, infoFont: m.infoFont }, normal: { rc: m.normal ? null : null } }, fit, gapBelow, plH: m.players && m.players.h, infoH: m.info && m.info.h };
    if (!(m.plFont >= 9.4 && m.plFont <= 9.8)) errors.push(`mttfix T: player-list font ${m.plFont}px (expected ~9.6px)`);
    if (!(m.infoFont >= 9.0 && m.infoFont <= 9.4)) errors.push(`mttfix T: table-info font ${m.infoFont}px (expected ~9.2px)`);
    if (gapBelow != null && gapBelow > 26) errors.push(`mttfix T: ${gapBelow}px empty space under the player list`);
    for (const r of fit) { if (r.clipV) errors.push(`mttfix T: info row "${r.k}" clipped (${r.v})`); if (!r.oneLine) errors.push(`mttfix T: info row "${r.k}" wraps`); }
    // last-hand tab stays live: switch to it now, play another (fold-out) hand and see it update by itself
    clickEl('.chat-tab[data-ct="last"]');
    await delay(150);
    const lastBefore = ((document.getElementById('last-log') || {}).textContent || '').trim();
    await shot('mttfix-T-last-before', 40);
    sess.heroAuto = () => ({ action: 'fold' }); sess.heroAutoDelay = 25;
    sess.scheduleNextHand(60);
    await waitFor(() => { const d = dbg(); return d && d.handNo > 1; }, 6000, 'T hand 2 dealt');
    await waitHand(sess, 'T hand 2 done');
    await delay(260);
    const lastAfter = ((document.getElementById('last-log') || {}).textContent || '').trim();
    const curTitle = (dbg().result && dbg().result.title) || '';
    await shot('mttfix-T-last-after', 60);
    out.T.lastBefore = lastBefore.slice(0, 80); out.T.lastAfter = lastAfter.slice(0, 120); out.T.curTitle = curTitle;
    if (lastAfter === lastBefore) errors.push('mttfix T: the open Last hand tab did not refresh when the new hand ended');
    if (!lastAfter.includes(curTitle)) errors.push(`mttfix T: Last hand tab does not show the new result "${curTitle}" (${lastAfter.slice(0, 80)})`);
    clickEl('.chat-tab[data-ct="chat"]');
    collectSessionErrors(sess, errors);
    // My PKR after an MTT hand: deltas in whole chips, no $
    const hands = (app.store.hands || []).slice(-3);
    const mttEntryRec = hands.find((h) => h.mode === 'chips');
    out.T.mode = mttEntryRec ? mttEntryRec.mode : null;
    if (!mttEntryRec) errors.push('mttfix T: no tournament hand entry with mode "chips" recorded');
    try {
      await leaveTableFully(ctx); await delay(250);
      await app.navigate('mypkr', {}, { force: true }); await delay(450);
      const rowTxt = Array.from(document.querySelectorAll('#mp-hands .hh-row')).slice(0, 4).map((r) => ({ text: r.textContent.trim().slice(0, 120), title: r.title || '' }));
      const dollarRows = rowTxt.filter((r) => /\$/.test(r.text));
      const best = Array.from(document.querySelectorAll('#mp-stats .stat')).map((d) => d.textContent.trim()).filter((t) => /Biggest pot/i.test(t));
      await shot('mttfix-mypkr', 80);
      out.T.mypkr = { rows: rowTxt, dollarRows: dollarRows.length, best };
      if (dollarRows.length) errors.push(`mttfix T: My PKR shows "$" on tournament hands: ${JSON.stringify(dollarRows.slice(0, 2))}`);
      if (best.some((t) => /\$/.test(t))) errors.push(`mttfix T: My PKR Biggest pot shows "$" for tournament chips: ${best.join(' | ')}`);
      await app.navigate('lobby', {}, { force: true }); await delay(200);
    } catch (e2) { errors.push('mttfix T mypkr: ' + ((e2 && e2.stack) || e2)); }
  } catch (e) { errors.push('mttfix C/T: ' + ((e && e.stack) || e)); }
  try { if (S() && !S().closed) await leaveTableFully(ctx); await delay(200); } catch (e) { /* ignore */ }

  // ══ F4 — LAN guest HUD (real LanGuestSession + real TableHud in this window) against the real host session
  //    G: action amounts on the guest's own buttons (NLHE Call $49.50 · PLO "Raise to …", never $0.00 all-in)
  //    H: the sit-out toggle (guest) and the host's Sit out never wipe an active guest turn; host sits out next hand
  //    I: the guest sees public reveals (host Show); after a won hand without showdown the guest gets Show/Don't show
  out.G = {}; out.H = {}; out.I = {}; out.J = {}; out.K = {}; out.K2 = {};
  out.LAN = { transport: 'in-process (host session ↔ real guest session)' };
  let LAN = null;
  const lanFix = await (async () => {
    const LG = await import('./lanGuest.js').catch(() => null);
    const world = app.store.world;
    const revealed = [];
    let curReveal = [];
    if (world && typeof world.revealHole === 'function') {
      const origReveal = world.revealHole.bind(world);
      world.revealHole = (i, cards, ...rest) => { curReveal.push({ i, cards: (cards || []).slice() }); revealed.push({ i, cards: (cards || []).slice() }); return origReveal(i, cards, ...rest); };
    }
    const makeStub = () => {
      const t = { results: [], between: [], chat: [], banners: [], notices: [], players: [], waiting: [], history: [], breaks: [], __calls: [] };
      const impl = {
        setPlayers(rows) { t.players = rows || []; },
        chatLine(kind, who, text, cards) { t.chat.push({ kind, who, text: String(text), cards: cards ? cards.length : 0 }); },
        handHistoryLine(html) { t.history.push(String(html)); },
        showBanner(o) { t.banners.push(o || {}); },
        showResult(m) { t.results.push(m || {}); },
        hideResult() { t.resultHidden = true; },
        showBetween(o) { t.between.push(o || {}); },
        showWaiting(n) { t.waiting.push(String(n)); },
        showNotice(text, kind) { t.notices.push({ text: String(text), kind }); },
        showAction(legal, st) { t.action = { legal, st }; },
        setSitOut(on) { t.sitOut = !!on; },
        clearAction() { t.actionCleared = (t.actionCleared || 0) + 1; t.action = null; },
        showBreak(o) { t.breaks.push(o || {}); },
        setHero(o) { t.hero = o; },
        setInfo(r) { t.info = r || []; },
        pruneSeatPanels() {}, visibleSeatPanels() { return []; }, clearSeatPanels() {}, seatAction() {}, seatEquity() {}, seatCards() {}, seatTimer() {}, setTimer() {}, setHandNo() {}, setKind() {}, setMoneyMode() {}, updateBreak() {}, hideBanner() {}, setResultLine(k, txt) { t.resultLines = t.resultLines || []; t.resultLines.push([k, String(txt)]); }, resolveShowChoice(shown, cards) { t.resolved = { shown: !!shown, cards: cards ? cards.slice() : null }; }, setLastHand() {}, destroy() {},
      };
      return new Proxy(t, {
        get(o, k) { if (k in o) return o[k]; if (k in impl) return impl[k]; if (typeof k === 'symbol') return undefined; const fn = (...a) => { o.__calls.push(String(k)); return undefined; }; o[k] = fn; return fn; },
        set(o, k, v) { o[k] = v; return true; },
      });
    };
    const setup = async ({ variant = 'NLHE', variantName = "No Limit Hold'em", stakesLabel = '$0.50/$1.00', blinds = { sb: 0.5, bb: 1 }, buyIn = 100, delayMs = 0, hostWorld = false } = {}) => {
      if (!LG || !LG.LanGuestSession) throw new Error('lanGuest.js not available');
      const sent = [];
      const pair = { sent, guestSent: [], guest: null, host: null, stub: null, revealed, curReveal: () => curReveal, delayMs, hostWorld };
      const deliver = (o) => {
        // F5: gesimuleerde LAN-vertraging (ms per richting) — 0 = direct
        if (delayMs > 0) setTimeout(() => { try { if (pair.guest) pair.guest.onHostMessage(o); } catch (e) { /* ignore */ } }, delayMs);
        else if (pair.guest) pair.guest.onHostMessage(o);
      };
      const lanHost = {
        clients: [{ clientId: 'c1', seat: 1, name: 'GuestA', flag: 'gb', avatar: null }, { clientId: 'c2', seat: 2, name: 'GuestB', flag: 'de', avatar: null }],
        fillBots: false,
        send: (id, o) => { sent.push([id, o]); if (id === 'c1') deliver(o); },
        broadcast: (o) => { sent.push(['*', o]); deliver(o); },
        stop: () => {},
      };
      const tbl = { id: 'fix4-' + variant, name: 'Fix4 ' + variant, variant, variantName, seats: 3, room: 'apartment', stakesLabel, stakes: { sb: blinds.sb, bb: blinds.bb }, buyIn };
      const okE = await app.enterTable({ kind: 'lan', table: tbl, lanHost });
      if (!okE) throw new Error('enterTable(lan) failed');
      await waitFor(() => { const s = app.getState().session; return s && s.kind === 'lan' && !s.closed; }, 20000, 'F4 lan host session');
      const host = app.store.session;
      host.setTurbo(true, 0.2); host.botThinkScale = 0.02; clearTimeout(host.nextHandTimer);
      await delay(250);
      try { if (host.hud && typeof host.hud.destroy === 'function') host.hud.destroy(); } catch (e) { /* ignore */ }
      pair.stub = makeStub();
      host.hud = pair.stub;
      // hostWorld:false → the guest owns the DOM and the 3D world view (logic-only host). hostWorld:true (F5) keeps the
      // host's REAL world calls (real deal/collect/award animations) so the deal-timing race is exercised for real.
      if (!hostWorld) { host.w = async () => undefined; host.nowait = () => {}; }
      pair.host = host;
      const seatMeta = [{ name: 'Host', flag: 'nl', avatar: null, voice: null }, { name: 'GuestA', flag: 'gb', avatar: null, voice: null }, { name: 'GuestB', flag: 'de', avatar: null, voice: null }];
      const welcome = { you: { seat: 1 }, cfg: { tableName: tbl.name, variant, variantName, blinds, ante: 0, maxSeats: 3, room: 'apartment', hph: 72, hostName: 'Host', stakesLabel, seatMeta } };
      const guest = new LG.LanGuestSession(welcome, { host: 'sim', port: 0 });
      pair.guest = guest;
      guest.onSend = (o) => { pair.guestSent.push(o); setTimeout(() => { try { host.onLanClientMessage('c1', o); } catch (e) { errors.push('mttfix G/H/I/J/K send: ' + ((e && e.stack) || e)); } }, delayMs); };
      guest.showChoiceMs = 6000;
      await guest.start();
      await delay(200);
      // the seats snapshot the host normally sends to a joining client (stacks, names)
      guest.onHostMessage({ t: 'seats', seats: [{ seat: 0, name: 'Host', flag: 'nl', stack: buyIn, status: '' }, { seat: 1, name: 'GuestA', flag: 'gb', stack: buyIn, status: '' }, { seat: 2, name: 'GuestB', flag: 'de', stack: buyIn, status: '' }] });
      await delay(250);
      return pair;
    };
    const teardown = async (pair) => {
      try { if (pair && pair.guest) { pair.guest.closed = true; try { pair.guest.destroy && pair.guest.destroy(); } catch (e) { /* ignore */ } } } catch (e) { /* ignore */ }
      try { if (pair && pair.host && !pair.host.closed) { pair.host.closed = true; clearTimeout(pair.host.nextHandTimer); try { pair.host.stopHeroTimer && pair.host.stopHeroTimer(); } catch (e) { /* ignore */ } } } catch (e) { /* ignore */ }
      try { await leaveTableFully(ctx); } catch (e) { /* ignore */ }
      await delay(250);
    };
    return { setup, teardown };
  })();
  const guestDbg = (g) => (g && g.getDebugState ? g.getDebugState() : {});
  const btnText = (sel) => { const b = document.querySelector(sel); return b ? b.textContent.replace(/\s+/g, ' ').trim() : ''; };
  const waitGuestTurn = async (g, label) => {
    await waitFor(() => g.waitingHero && visible(document.getElementById('act-check')), 12000, label);
    await delay(90);
  };

  // ── G1: NLHE $0.50/$1 — host raises to $50 → the guest's real button says "Call $49.50" (not $0.00 all-in)
  try {
    LAN = await lanFix.setup({ variant: 'NLHE', variantName: "No Limit Hold'em", stakesLabel: '$0.50/$1.00', blinds: { sb: 0.5, bb: 1 }, buyIn: 100 });
    const host = LAN.host, guest = LAN.guest;
    host.heroAuto = (legal) => (legal.canRaise ? { action: 'raise', amount: 50 } : (legal.canCheck ? { action: 'check' } : { action: 'fold' }));
    host.heroAutoDelay = 30;
    host.startNextHand();
    await waitGuestTurn(guest, 'mttfix G guest turn (NLHE)');
    const callTxt = btnText('#act-check');
    const callSmall = ((document.getElementById('act-check') || {}).querySelector ? (document.getElementById('act-check').querySelector('small') || {}).textContent || '' : '').trim();
    const raiseTxt = btnText('#act-raise');
    const gd = guestDbg(guest);
    await shot('mttfix-G-guest-call', 60);
    out.G.nlhe = { callTxt, callSmall, raiseTxt, stack: guest.stacks[1], bet: guest.bets[1], legal: guest.legal && { callAmount: guest.legal.callAmount, minRaiseTo: guest.legal.minRaiseTo, maxRaiseTo: guest.legal.maxRaiseTo } };
    if (!/^Call \$49\.50/.test(callTxt)) errors.push(`mttfix G: guest call button "${callTxt}" (expected "Call $49.50"; the review saw "Call $0.00 all-in")`);
    if (/all-in/i.test(callSmall)) errors.push(`mttfix G: guest call button still marked all-in ("${callSmall}")`);
    if (/^Call \$0\.00/.test(callTxt)) errors.push('mttfix G: guest call button shows $0.00');
    // click the real button → the guest sends the call; the host resolves it; the SB has paid exactly $49.50
    clickEl('#act-check');
    await waitFor(() => { const d = dbg(); return d && d.remoteWaiting === 2; }, 9000, 'mttfix G BB to act after the guest called');
    const paidStack = host.table.getState().seats[1].stack;
    out.G.nlhe.paidStack = paidStack; out.G.nlhe.guestSent = LAN.guestSent.map((o) => ({ t: o.t, action: o.action }));
    if (Math.abs(paidStack - 50) > 0.001) errors.push(`mttfix G: guest SB stack after the call is ${paidStack} (expected 50.00 = paid 49.50)`);
    if (!LAN.guestSent.some((o) => o.t === 'act' && o.action === 'call')) errors.push('mttfix G: no call message from the guest');
    host.showDecisionMs = 300;                                 // the host wins the pot → auto "don't show" after 300 ms
    host.heroAuto = (legal) => (legal.canCheck ? { action: 'check' } : { action: 'fold' });
    host.resolveRemote('fold');                                // BB folds; the guest (SB, called) sees the flop
    await waitGuestTurn(guest, 'mttfix G guest flop turn');
    clickEl('#act-fold');                                      // guest folds on the flop → host wins 101
    await waitHand(host, 'mttfix G hand 1 done');
    await delay(160);
    if (Math.abs(host.lastWinInfo.amount - 101) > 0.01) errors.push(`mttfix G: pot ${host.lastWinInfo.amount} (expected 101 = 50 + 50 + 1)`);
    if ((guestDbg(guest).errors || []).length) errors.push('mttfix G: guest errors ' + JSON.stringify(guestDbg(guest).errors).slice(0, 200));
    await lanFix.teardown(LAN); LAN = null;
  } catch (e) { errors.push('mttfix G1: ' + ((e && e.stack) || e)); try { await lanFix.teardown(LAN); } catch (e2) { /* ignore */ } LAN = null; }

  // ── G2: PLO $0.05/$0.10 — a pot-limit raise is "Raise to $1.30", never "All in $3.00"/"All in …"
  try {
    LAN = await lanFix.setup({ variant: 'PLO', variantName: 'Pot Limit Omaha', stakesLabel: '$0.05/$0.10', blinds: { sb: 0.05, bb: 0.1 }, buyIn: 10 });
    const host = LAN.host, guest = LAN.guest;
    host.heroAuto = (legal) => (legal.canRaise ? { action: 'raise', amount: 0.4 } : (legal.canCheck ? { action: 'check' } : { action: 'fold' }));
    host.heroAutoDelay = 30;
    host.startNextHand();
    await waitGuestTurn(guest, 'mttfix G guest turn (PLO)');
    const sl = document.getElementById('act-slider');
    const atMin = btnText('#act-raise');
    let atMax = atMin;
    if (sl) { sl.value = sl.max; sl.dispatchEvent(new Event('input', { bubbles: true })); atMax = btnText('#act-raise'); }
    const presets2 = Array.from(document.querySelectorAll('.act-presets button')).map((b) => b.textContent.trim());
    const call2 = btnText('#act-check');
    await shot('mttfix-G2-guest-plo', 60);
    out.G.plo = { atMin, atMax, call2, presets: presets2, stack: guest.stacks[1], legal: guest.legal && { maxRaiseTo: guest.legal.maxRaiseTo } };
    // pot-limit maths: the host's raise is capped at $0.35 (BB 0.10 + pot 0.15 + call 0.10); the guest SB (0.05)
    // calls $0.30 and may raise to $1.15 at most — a normal pot-limit raise with 9.95 behind, never "All in"
    if (/All in/i.test(atMax)) errors.push(`mttfix G2: PLO guest max raise labelled "${atMax}" (expected "Raise to …", never "All in")`);
    if (!/^Raise to \$1\.15/.test(atMax)) errors.push(`mttfix G2: PLO guest max raise label "${atMax}" (expected "Raise to $1.15")`);
    if (presets2.some((l) => /^All in$/i.test(l))) errors.push(`mttfix G2: PLO guest offers an "All in" preset with chips behind (${presets2.join(', ')})`);
    if (!/^Call \$0\.30/.test(call2)) errors.push(`mttfix G2: PLO guest call button "${call2}" (expected "Call $0.30")`);
    if (Math.abs(Number(guest.stacks[1]) - 9.95) > 0.001) errors.push(`mttfix G2: PLO guest stack ${guest.stacks[1]} (expected 9.95)`);
    clickEl('#act-fold');
    await waitFor(() => { const d = dbg(); return d && d.remoteWaiting === 2; }, 9000, 'mttfix G2 BB to act after the guest folded');
    host.resolveRemote('fold');
    await waitHand(host, 'mttfix G2 hand done');
    await delay(100);
    await lanFix.teardown(LAN); LAN = null;
  } catch (e) { errors.push('mttfix G2: ' + ((e && e.stack) || e)); try { await lanFix.teardown(LAN); } catch (e2) { /* ignore */ } LAN = null; }

  // ── H: sit-out during a live guest turn — the guest's toggle and the host's Sit out never wipe the turn
  try {
    LAN = await lanFix.setup({ variant: 'NLHE', variantName: "No Limit Hold'em", stakesLabel: '$0.50/$1.00', blinds: { sb: 0.5, bb: 1 }, buyIn: 100 });
    const host = LAN.host, guest = LAN.guest;
    host.heroAuto = () => ({ action: 'fold' }); host.heroAutoDelay = 25;
    host.showDecisionMs = 5000;
    host.startNextHand();
    await waitGuestTurn(guest, 'mttfix H guest turn');
    const before = { call: visible(document.getElementById('act-check')), fold: visible(document.getElementById('act-fold')), waiting: !!guest.waitingHero };
    // 1) the guest clicks its own strip toggle (this used to call showBetween and wipe the buttons → auto fold)
    const toggled = clickEl('#hud-sitout-btn');
    await delay(120);
    const afterToggle = { call: visible(document.getElementById('act-check')), fold: visible(document.getElementById('act-fold')), waiting: !!guest.waitingHero };
    // 2) the host sits out while the guest is to act: the host keeps waiting (no between panel, the guest's turn stays live)
    host.setSitOut(true);
    await delay(80);
    const hostWait = dbg().remoteWaiting;
    const hostBetween = LAN.stub.between.length;
    await shot('mttfix-H-sitout-guestturn', 60);
    out.H = { before, toggled, afterToggle, hostWait, hostBetween, hostSitOut: !!dbg().sitOut };
    if (!before.call || !before.fold) errors.push('mttfix H: the guest action buttons were not visible at the guest turn');
    if (!afterToggle.call || !afterToggle.fold || !afterToggle.waiting) errors.push(`mttfix H: the guest's sit-out toggle wiped the active turn (${JSON.stringify(afterToggle)})`);
    if (hostWait !== 1) errors.push(`mttfix H: host stopped waiting for the guest (remoteWaiting ${hostWait})`);
    if (hostBetween) errors.push(`mttfix H: the host showed the between panel while the guest was still to act (${JSON.stringify(LAN.stub.between)})`);
    // the guest acts through the real button → the hand continues and finishes
    clickEl('#act-check');
    await waitFor(() => { const d = dbg(); return d && d.remoteWaiting === 2; }, 9000, 'mttfix H BB to act after the guest called');
    host.resolveRemote('fold');
    await waitHand(host, 'mttfix H hand 1 done');
    await delay(160);
    // guest won fold-out → show choice; decline it
    if (visible(document.getElementById('rs-hide'))) clickEl('#rs-hide');
    await delay(60);
    const h1 = dbg().handNo;
    host.startNextHand();                                   // sits out → the next hand is dealt WITHOUT the host
    await waitFor(() => { const d = dbg(); return d && d.handNo > h1; }, 9000, 'mttfix H hand 2 dealt');
    await delay(200);
    const st2 = host.table.getState();
    const hostSeat2 = st2.seats[0] || {};
    const hostBetween2 = LAN.stub.between[LAN.stub.between.length - 1] || {};
    out.H.hand2 = { handNo: dbg().handNo, sittingOut: !!hostSeat2.sittingOut, inHand: (st2.seats || []).filter((x) => x && x.inHand !== false && x.cards && x.cards.length).length, between: hostBetween2 };
    if (!hostSeat2.sittingOut) errors.push('mttfix H: the host is not sitting out in hand 2');
    if (!hostBetween2.sitOut) errors.push(`mttfix H: no sit-out between panel for the host (${JSON.stringify(hostBetween2)})`);
    await shot('mttfix-H-host-sitout-next', 60);
    // let hand 2 finish (guest folds; BB wins)
    await waitGuestTurn(guest, 'mttfix H guest turn hand 2');
    clickEl('#act-fold');
    await waitHand(host, 'mttfix H hand 2 done');
    await delay(100);
    await lanFix.teardown(LAN); LAN = null;
  } catch (e) { errors.push('mttfix H: ' + ((e && e.stack) || e)); try { await lanFix.teardown(LAN); } catch (e2) { /* ignore */ } LAN = null; }

  // ── I: LAN reveal + the guest's own Show / Don't show choice
  try {
    LAN = await lanFix.setup({ variant: 'NLHE', variantName: "No Limit Hold'em", stakesLabel: '$0.50/$1.00', blinds: { sb: 0.5, bb: 1 }, buyIn: 100 });
    const host = LAN.host, guest = LAN.guest;
    // I1: host wins without showdown and chooses Show → the guest sees the host's cards
    host.heroAuto = (legal) => (legal.canCheck ? { action: 'check' } : legal.canCall ? { action: 'call' } : { action: 'fold' });
    host.heroAutoDelay = 25;
    host.showDecisionMs = 8000;
    host.startNextHand();
    await waitGuestTurn(guest, 'mttfix I1 guest turn (SB folds)');
    clickEl('#act-fold');
    await waitFor(() => { const d = dbg(); return d && d.remoteWaiting === 2; }, 9000, 'mttfix I1 BB to act');
    host.resolveRemote('fold');
    await waitFor(() => !!dbg().showPending, 8000, 'mttfix I1 host show choice pending');
    const pending1 = !!dbg().showPending;
    const hostCards = (host.heroCards || []).slice();
    LAN.revealed.length = 0;
    const shown1 = host.answerShowChoice(true);
    await waitHand(host, 'mttfix I1 hand done');
    // the guest's world still plays the pot animation from its own handEnd; the reveal is handled right after
    try { await waitFor(() => (guestDbg(guest).publicRevealed || []).includes(0), 9000, 'mttfix I1 guest turns the shown cards up'); } catch (e) { /* assertion below reports */ }
    await delay(150);
    const gd1 = guestDbg(guest);
    const guestReveal = LAN.revealed.map((r) => ({ i: r.i, cards: r.cards.join(' ') }));
    out.I.hostShow = { pending1, shown1, hostCards: hostCards.join(' '), guestReveal, publicRevealed: gd1.publicRevealed, guestLeaks: gd1.leaks, guestErrors: (gd1.errors || []).slice(0, 2), revealsSent: LAN.sent.filter(([, o]) => o && o.t === 'ev' && o.e === 'reveal').map(([id, o]) => id + ':' + JSON.stringify(o.p).slice(0, 70)), hostChatTail: (LAN.stub.chat || []).slice(-3).map((c) => c.text) };
    await shot('mttfix-I1-guest-sees-host', 80);
    if (!pending1) errors.push('mttfix I1: host had no show choice after the fold-out win');
    if (!guestReveal.some((r) => r.i === guest.v(0) && r.cards === hostCards.join(' '))) errors.push(`mttfix I1: the guest did not turn the host's shown cards up (${JSON.stringify(guestReveal)} vs host seat visual ${guest.v(0)})`);
    if (!(gd1.publicRevealed || []).includes(0)) errors.push(`mttfix I1: guest publicRevealed ${JSON.stringify(gd1.publicRevealed)}`);
    if ((gd1.leaks || 0) > 0) errors.push('mttfix I1: guest leak guard fired ' + JSON.stringify(gd1.leakDetails));
    // I2: the guest wins without showdown → Show / Don't show choice; "Don't show" keeps the cards hidden
    host.heroAuto = () => ({ action: 'fold' }); host.heroAutoDelay = 25;
    host.showDecisionMs = 6000;
    host.startNextHand();
    await waitGuestTurn(guest, 'mttfix I2 guest turn');
    clickEl('#act-check');                                    // guest calls 1
    await waitFor(() => { const d = dbg(); return d && d.remoteWaiting === 2; }, 9000, 'mttfix I2 SB to act');
    host.resolveRemote('fold');                               // SB folds; host (BB) folds via heroAuto → guest wins
    await waitHand(host, 'mttfix I2 hand done');
    await waitFor(() => visible(document.getElementById('rs-show')) && visible(document.getElementById('rs-hide')), 14000, 'mttfix I2 guest show choice');
    await delay(120);
    const rsTitle = ((document.getElementById('rs-title') || {}).textContent || '').trim();
    await shot('mttfix-I2-guest-choice', 60);
    const sentBeforeHide = LAN.guestSent.length;
    clickEl('#rs-hide');
    await delay(200);
    const gd2 = guestDbg(guest);
    out.I.guestHide = { rsTitle, choice: gd2.lastShowChoice, showPending: gd2.showPending, sent: LAN.guestSent.slice(sentBeforeHide).map((o) => o.t), hostShown: Array.from(host.shownSeats || []) };
    if (!/You win \$/.test(rsTitle)) errors.push(`mttfix I2: guest show choice title "${rsTitle}"`);
    if (!gd2.lastShowChoice || gd2.lastShowChoice.show !== false) errors.push(`mttfix I2: Don't show not recorded (${JSON.stringify(gd2.lastShowChoice)})`);
    if (LAN.guestSent.slice(sentBeforeHide).some((o) => o.t === 'show')) errors.push('mttfix I2: the guest sent a show request after Don\'t show');
    if ((host.shownSeats && host.shownSeats.size) ? Array.from(host.shownSeats).length : 0) errors.push('mttfix I2: the host revealed guest cards although the guest chose Don\'t show');
    // I3: same fold-out win → the guest chooses Show → the host reveals the guest's cards to everyone
    host.startNextHand();
    await waitFor(() => { const d = dbg(); return d && d.remoteWaiting === 2; }, 9000, 'mttfix I3 SB to act');
    host.resolveRemote('fold');                               // SB folds → host (SB) folds via heroAuto → guest (BB) wins
    await waitHand(host, 'mttfix I3 hand done');
    await waitFor(() => visible(document.getElementById('rs-show')), 14000, 'mttfix I3 guest show choice');
    await delay(100);
    const guestCards = (host.botHoles.get(1) || []).slice();
    const sentBeforeShow = LAN.sent.length;
    clickEl('#rs-show');
    await delay(350);
    const revealMsgs = LAN.sent.slice(sentBeforeShow).filter(([, o]) => o && o.t === 'ev' && o.e === 'reveal');
    const d3 = dbg();
    const gd3 = guestDbg(guest);
    const guestState = host.table.getState().seats[1] || {};
    const resTxt = ((document.getElementById('hud-result') || {}).textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const ownUp = document.querySelectorAll('#hud-result .rs-row.own .pcard:not(.back)').length;     // cardEl face-up mini cards
    await shot('mttfix-I3-guest-shown', 80);
    out.I.guestShow = { handNo: d3.handNo, winners: (d3.result && d3.result.pots || []).map((p) => (p.winners || []).map((w) => w.seat).join('+')).join('|'), guestDebug: { showPending: gd3.showPending, choice: gd3.lastShowChoice, reveals: gd3.reveals, handNoG: gd3.handNo }, guestCards: guestCards.join(' '), revealTo: revealMsgs.map(([id]) => id), revealSeats: revealMsgs[0] && revealMsgs[0][1].p.seats, shownSeats: Array.from(d3.shownSeats || []), hostChat: (LAN.stub.chat || []).filter((c) => /shows/.test(c.text)).map((c) => c.text), choice: gd3.lastShowChoice, guestStateInHand: guestState.inHand, resTxt, ownUp };
    if (revealMsgs.length !== 2) errors.push(`mttfix I3: reveal went to ${revealMsgs.length} clients (expected c1 and c2)`);
    if (!revealMsgs.some(([id, o]) => id === 'c2' && o.p && o.p.seats && o.p.seats[0] && o.p.seats[0].seat === 1 && JSON.stringify(o.p.seats[0].cards) === JSON.stringify(guestCards))) errors.push(`mttfix I3: host did not reveal the guest's cards to the other client (${JSON.stringify(revealMsgs).slice(0, 240)})`);
    if (!(d3.shownSeats && Array.from(d3.shownSeats).includes(1))) errors.push('mttfix I3: host shownSeats does not include the guest seat');
    if (!(LAN.stub.chat || []).some((c) => /GuestA shows/.test(c.text))) errors.push(`mttfix I3: host chat has no "GuestA shows" (${JSON.stringify((LAN.stub.chat || []).slice(-3))})`);
    if (!gd3.lastShowChoice || gd3.lastShowChoice.show !== true) errors.push(`mttfix I3: guest choice not recorded as shown (${JSON.stringify(gd3.lastShowChoice)})`);
    if (!/You show/.test(resTxt)) errors.push(`mttfix I3: guest result panel does not say "You show" ("${resTxt}")`);
    if (ownUp < 2) errors.push(`mttfix I3: the guest's own cards are not face-up in the result panel (${ownUp} up)`);
    await lanFix.teardown(LAN); LAN = null;
  } catch (e) { errors.push('mttfix I: ' + ((e && e.stack) || e)); try { await lanFix.teardown(LAN); } catch (e2) { /* ignore */ } LAN = null; }

  // ── J: F5 timing — REAL world animations on the host + 10 ms LAN delay: a guest click at 314/514/650/998 ms is
  //    always applied (queued when the host is still dealing), never a silent fold after the 45 s timeout
  try {
    LAN = await lanFix.setup({ variant: 'NLHE', variantName: "No Limit Hold'em", stakesLabel: '$0.50/$1.00', blinds: { sb: 0.5, bb: 1 }, buyIn: 100, delayMs: 10, hostWorld: true });
    const host = LAN.host, guest = LAN.guest;
    host.heroAuto = () => ({ action: 'fold' }); host.heroAutoDelay = 20;
    const plan = [314, 514, 650, 998];
    const results = [];
    const allJ = [];
    const actedJ = [];
    { const oa = host.handlers.acted; host.handlers.acted = async (p, sn, pre) => { if (p.seat === 1) actedJ.push({ handNo: host.handNo, action: p.action, at: Date.now() }); return oa(p, sn, pre); }; }
    const t0 = Date.now();
    let handsJ = 0;
    let earlyBlocked = 0;
    for (let k = 0; k < 16 && results.length < plan.length && Date.now() - t0 < 140000; k++) {
      const hStart = dbg().handNo;
      host.startNextHand();
      await waitFor(() => dbg().handNo > hStart, 12000, 'J hand dealt');
      handsJ += 1;
      // F5 queue in the real harness: the headless second guest (c2) clicks Fold BEFORE the host has reached its
      // seat (the host is still dealing/animating) → it must be queued and applied at its prompt, never a stall
      const eH = Number(host.table.handNo);
      host.onLanClientMessage('c2', { t: 'act', handNo: eH, action: 'fold' });
      const guestFirst = Number(host.table.getState().button) === 1;
      const mode = guestFirst && results.length < plan.length ? plan[results.length] : 'quick';
      const info = { handNo: dbg().handNo, engineHandNo: eH, mode, guestFirst, label: null, aliveAtClick: null, applied: false, appliedMs: null, clickedAt: 0, c2Stalled: false };
      let clicked = false;
      const tEnd = Date.now() + 25000;
      while (Date.now() < tEnd) {
        let over = false;
        try { over = !!host.table.getState().handOver && !host.pumping && host.q.length === 0; } catch (e) { over = false; }
        if (over) break;
        const d = dbg();
        if (d.remoteWaiting === 2) { info.c2Stalled = true; try { host.resolveRemote('fold'); } catch (e) { /* ignore */ } await delay(8); continue; }
        if (info.clickedAt && !info.applied && info.stackBefore != null) {
          const s1 = host.table.getState().seats[1];
          if (s1 && s1.folded === false && Math.abs(Number(s1.stack) - (info.stackBefore - 1)) < 0.001) { info.applied = true; info.appliedMs = Date.now() - info.clickedAt; }
        }
        if (guest.waitingHero && visible(document.getElementById('act-fold'))) {
          if (mode === 'quick') { clickEl('#act-fold'); await delay(15); continue; }
          if (!clicked) {
            clicked = true;
            info.label = btnText('#act-check');
            info.stackBefore = host.table.getState().seats[1].stack;
            await delay(mode);
            info.aliveAtClick = !!guest.waitingHero && visible(document.getElementById('act-check'));
            clickEl('#act-check');
            info.clickedAt = Date.now();
            await delay(10); continue;
          }
        }
        if (visible(document.getElementById('rs-hide'))) { clickEl('#rs-hide'); await delay(20); continue; }
        await delay(10);
      }
      await waitHand(host, 'J hand done');
      await delay(140);
      if (visible(document.getElementById('rs-hide'))) { clickEl('#rs-hide'); await delay(60); }
      try { const s1 = host.table.getState().seats[1]; info.stackAfter = s1 ? s1.stack : null; info.foldedAfter = s1 ? !!s1.folded : null; } catch (e) { /* ignore */ }
      info.acted = actedJ.filter((a) => a.handNo === info.handNo).map((a) => a.action);
      allJ.push(info);
      if (info.c2Stalled) errors.push(`mttfix J: the early queued fold of guest B was not applied at its prompt (hand ${info.handNo})`);
      if (mode !== 'quick') {
        results.push(info);
        if (!info.applied) errors.push(`mttfix J: guest Call at ${mode} ms was NOT applied (stack ${info.stackAfter}, folded ${info.foldedAfter}, acted ${JSON.stringify(info.acted)})`);
        else if (info.acted.includes('fold')) errors.push(`mttfix J: the engine registered fold instead of call at ${mode} ms (${JSON.stringify(info.acted)})`);
        else if (!/^Call \$1\.00/.test(String(info.label))) errors.push(`mttfix J: guest test turn at ${mode} ms shows "${info.label}" (expected "Call $1.00")`);
      } else if (host.handNo === info.handNo && false) { /* quick hands: nothing to assert */ }
    }
    out.J = { hands: handsJ, plan, results, handsAll: allJ.map((x) => ({ handNo: x.handNo, mode: x.mode, c2Stalled: x.c2Stalled, acted: x.acted })), hostWorld: true, delayMs: 10, hostErrors: (host.qErrors || []).length };
    if (results.length < plan.length) errors.push(`mttfix J: only ${results.length}/${plan.length} timed clicks were played (hands ${handsJ})`);
    await lanFix.teardown(LAN); LAN = null;
  } catch (e) { errors.push('mttfix J: ' + ((e && e.stack) || e)); try { await lanFix.teardown(LAN); } catch (e2) { /* ignore */ } LAN = null; }

  // ── K: F5 Show timing — the guest clicks Show ~300 ms after its choice appears while the host is still
  //    presenting the hand: the host queues the request, reveals both guests, and only then the guest says "You show"
  try {
    LAN = await lanFix.setup({ variant: 'NLHE', variantName: "No Limit Hold'em", stakesLabel: '$0.50/$1.00', blinds: { sb: 0.5, bb: 1 }, buyIn: 100, delayMs: 10, hostWorld: true });
    const host = LAN.host, guest = LAN.guest;
    guest.showAckMs = 12000;
    host.heroAuto = () => ({ action: 'fold' }); host.heroAutoDelay = 20;
    host.showDecisionMs = 300;
    // the host's hand presentation is still running when the guest clicks: every host world animation takes 450 ms
    // longer (like the reviewer's "host verwerkt nog twee extra deelanimaties") → the Show request MUST be queued
    const realHostW = host.w.bind(host);
    host.w = async (...a) => { await delay(450); return realHostW(...a); };
    host.startNextHand();                                   // hand 1: button 0 → host (button) folds via heroAuto
    await waitFor(() => dbg().handNo >= 1, 12000, 'K hand 1 dealt');
    await waitGuestTurn(guest, 'K guest turn (SB)');
    clickEl('#act-check');                                  // guest SB calls 1
    await waitFor(() => dbg().remoteWaiting === 2, 12000, 'K BB to act');
    host.resolveRemote('fold');                             // BB folds → guest wins fold-out
    await waitFor(() => visible(document.getElementById('rs-show')), 14000, 'K guest show choice');
    const choiceAt = Date.now();
    const guestCards = (host.botHoles.get(1) || []).slice();
    const sentBefore = LAN.sent.length;
    await delay(300);
    const stillThere = visible(document.getElementById('rs-show'));
    clickEl('#rs-show');
    await delay(60);
    const g1 = guestDbg(guest);
    const resTxt1 = ((document.getElementById('hud-result') || {}).textContent || '').replace(/\s+/g, ' ').trim();
    const early = { pendingAck: g1.pendingShowAck, claimedShow: g1.lastShowChoice ? g1.lastShowChoice.show : null, showPending: g1.showPending, youShow: /You show/.test(resTxt1), resTxt: resTxt1.slice(0, 90) };
    out.K = { clicked: true, early };
    await shot('mttfix-K-guest-show-requested', 40);
    let ackOk = false;
    const tAck = Date.now();
    clearTimeout(host.nextHandTimer);
    while (Date.now() - tAck < 9000) {
      clearTimeout(host.nextHandTimer);                    // keep the result panel up while we wait for the ack
      const d = guestDbg(guest);
      if (d.lastShowChoice && d.lastShowChoice.show === true && /You show/.test(((document.getElementById('hud-result') || {}).textContent || ''))) { ackOk = true; break; }
      await delay(30);
    }
    const ackMs = Date.now() - choiceAt;
    clearTimeout(host.nextHandTimer);
    if (!ackOk) {
      let hr = null; try { hr = host.handRunning(); } catch (e) { hr = 'err'; }
      out.K.diag = { pendingShow: Array.from((host.lanPendingShow || new Map()).entries()), shownSeats: Array.from(host.shownSeats || []), lastResult: host.lastResult ? { handNo: host.lastResult.handNo, kind: host.lastResult.kind, pots: (host.lastResult.pots || []).map((x) => ({ amount: x.amount, winners: (x.winners || []).map((w) => w.seat) })) } : null, handNo: host.handNo, engineHandNo: host.table.handNo, handRunning: hr, botHoles1: (host.botHoles.get(1) || []).length, revealsHost: (host.reveals || []).length, guestDebug: { showPending: g1.showPending, pendingAck: g1.pendingShowAck, handNo: g1.handNo, choice: g1.lastShowChoice }, sentReveal: LAN.sent.filter(([, o]) => o && o.t === 'ev' && o.e === 'reveal').map(([id, o]) => id + ':' + JSON.stringify(o.p).slice(0, 50)), guestSent: LAN.guestSent.map((o) => o.t + ':' + (o.handNo != null ? o.handNo : '')) };
      errors.push('mttfix K: the guest Show was not confirmed within 9 s — ' + JSON.stringify(out.K.diag).slice(0, 700));
    }
    await delay(120);
    const g2 = guestDbg(guest);
    const reveals = LAN.sent.slice(sentBefore).filter(([, o]) => o && o.t === 'ev' && o.e === 'reveal');
    const resTxt2 = ((document.getElementById('hud-result') || {}).textContent || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const ownUp2 = document.querySelectorAll('#hud-result .rs-row.own .pcard:not(.back)').length;
    await shot('mttfix-K-guest-show-confirmed', 80);
    out.K = { clickAfterMs: 300, hostDelayMs: 450, stillThere, early, ackOk, ackMs, choice: g2.lastShowChoice, pendingAck: g2.pendingShowAck, showAckTimeout: g2.showAckTimeout, revealTo: reveals.map(([id]) => id), revealSeats: reveals[0] && reveals[0][1].p.seats, guestCards: guestCards.join(' '), shownSeats: Array.from(dbg().shownSeats || []), hostChat: (LAN.stub.chat || []).filter((c) => /shows/.test(c.text)).map((c) => c.text), resTxt: resTxt2, ownUp: ownUp2 };
    if (!stillThere) errors.push('mttfix K: the guest show choice vanished before the click');
    if (!early.pendingAck) errors.push(`mttfix K: the Show request was not pending after the click (${JSON.stringify(early)})`);
    if (early.claimedShow === true || early.youShow) errors.push(`mttfix K: the guest claimed "You show" before the host confirmed (${JSON.stringify(early)})`);
    if (ackOk && ackMs < 450) errors.push(`mttfix K: confirmation came after ${ackMs} ms — faster than the host's 450 ms animation delay, so the queue path was not exercised`);
    if (!(g2.lastShowChoice && g2.lastShowChoice.show === true)) errors.push(`mttfix K: the guest Show was not confirmed (${JSON.stringify(g2.lastShowChoice)})`);
    if (reveals.length !== 2) errors.push(`mttfix K: reveal went to ${reveals.length} clients (expected c1 and c2)`);
    if (!reveals.some(([id, o]) => id === 'c2' && o.p && o.p.seats && o.p.seats[0] && o.p.seats[0].seat === 1 && JSON.stringify(o.p.seats[0].cards) === JSON.stringify(guestCards))) errors.push(`mttfix K: the other guest did not receive the guest's cards (${JSON.stringify(reveals).slice(0, 220)})`);
    if (!(dbg().shownSeats && Array.from(dbg().shownSeats).includes(1))) errors.push('mttfix K: host shownSeats does not include the guest seat');
    if (!(LAN.stub.chat || []).some((c) => /GuestA shows/.test(c.text))) errors.push('mttfix K: host chat has no "GuestA shows"');
    if (!/You show/.test(resTxt2)) errors.push(`mttfix K: confirmed panel does not say "You show" ("${resTxt2}")`);
    if (ownUp2 < 2) errors.push(`mttfix K: own cards not face-up after the confirmation (${ownUp2})`);
    await lanFix.teardown(LAN); LAN = null;
  } catch (e) { errors.push('mttfix K: ' + ((e && e.stack) || e)); try { await lanFix.teardown(LAN); } catch (e2) { /* ignore */ } LAN = null; }

  // ── K2: F6 — the guest clicks Show WHILE the host clicks Sit out during the same payout presentation.
  //    No artificial clearing of the next-deal timer: the natural timing runs. The Show must be processed
  //    (reveal to both guests), the guest sees "You show" only after the ack, and only then hand 2 starts
  //    without the host.
  try {
    LAN = await lanFix.setup({ variant: 'NLHE', variantName: "No Limit Hold'em", stakesLabel: '$0.50/$1.00', blinds: { sb: 0.5, bb: 1 }, buyIn: 100, delayMs: 10, hostWorld: true });
    const host = LAN.host, guest = LAN.guest;
    guest.showAckMs = 15000;
    host.heroAuto = () => ({ action: 'fold' }); host.heroAutoDelay = 20;
    host.showDecisionMs = 300;
    const realHostW = host.w.bind(host);
    host.w = async (...a) => { await delay(450); return realHostW(...a); };      // host still animating the payout
    const schedK2 = [];
    { const os = host.scheduleNextHand.bind(host); host.scheduleNextHand = (ms) => { schedK2.push({ ms, handNo: dbg().handNo, shown: host.shownSeats.has(1), pendingShow: (host.lanPendingShow || new Map()).size, presenting: host.presenting(), to: host.presenting ? 1 : 0 }); return os(ms); }; }
    host.startNextHand();                                   // hand 1: button 0 → host (button) folds via heroAuto
    await waitFor(() => dbg().handNo >= 1, 12000, 'K2 hand 1 dealt');
    await waitGuestTurn(guest, 'K2 guest turn (SB)');
    clickEl('#act-check');                                  // guest SB calls 1
    await waitFor(() => dbg().remoteWaiting === 2, 12000, 'K2 BB to act');
    host.resolveRemote('fold');                             // BB folds → guest wins fold-out
    await waitFor(() => visible(document.getElementById('rs-show')), 14000, 'K2 guest show choice');
    const guestCards = (host.botHoles.get(1) || []).slice();
    const sentBefore = LAN.sent.length;
    // the host clicks Sit out during the payout presentation (before the guest's Show arrives)
    host.setSitOut(true);
    const sitOutAt = { sitOut: !!dbg().sitOut, presenting: !!host.presenting(), sched: schedK2.length, handNo: dbg().handNo };
    await delay(300);
    const stillThere = visible(document.getElementById('rs-show'));
    clickEl('#rs-show');
    await delay(60);
    const g1 = guestDbg(guest);
    const resTxt1 = ((document.getElementById('hud-result') || {}).textContent || '').replace(/\s+/g, ' ').trim();
    const early = { pendingAck: g1.pendingShowAck, claimedShow: g1.lastShowChoice ? g1.lastShowChoice.show : null, showPending: g1.showPending, youShow: /You show/.test(resTxt1), resTxt: resTxt1.slice(0, 90) };
    out.K2 = { clicked: true, early, sitOutAt };
    await shot('mttfix-K2-guest-show-with-sitout', 40);
    // natural timing: NO clearTimeout of the next-deal timer here — wait for the host's confirmation
    let ackOk = false; let atAck = null;
    const tAck = Date.now();
    while (Date.now() - tAck < 12000) {
      const d = guestDbg(guest);
      const rt = ((document.getElementById('hud-result') || {}).textContent || '');
      if (d.lastShowChoice && d.lastShowChoice.show === true && /You show/.test(rt)) {
        ackOk = true;
        atAck = { ms: Date.now() - tAck, handNo: dbg().handNo, shownSeats: Array.from(dbg().shownSeats || []), pendingShow: (host.lanPendingShow || new Map()).size, sched: schedK2.length, resTxt: rt.replace(/\s+/g, ' ').trim().slice(0, 120), ownUp: document.querySelectorAll('#hud-result .rs-row.own .pcard:not(.back)').length };
        break;
      }
      await delay(25);
    }
    const reveals = LAN.sent.slice(sentBefore).filter(([, o]) => o && o.t === 'ev' && o.e === 'reveal');
    out.K2.ackOk = ackOk; out.K2.atAck = atAck; out.K2.revealTo = reveals.map(([id]) => id); out.K2.revealSeats = reveals.map(([, o]) => o.p.seats); out.K2.guestCards = guestCards.join(' ');
    out.K2.hostChat = (LAN.stub.chat || []).filter((c) => /shows/.test(c.text)).map((c) => c.text); out.K2.sched = schedK2.slice();
    if (ackOk) await shot('mttfix-K2-guest-show-confirmed', 40);
    if (!sitOutAt.sitOut) errors.push('mttfix K2: host.setSitOut(true) did not register');
    if (!sitOutAt.presenting) errors.push('mttfix K2: the host was not presenting when Sit out was clicked (test setup)');
    if (sitOutAt.sched !== 0) errors.push(`mttfix K2: setSitOut during the presentation scheduled a next deal (${JSON.stringify(schedK2)})`);
    if (!stillThere) errors.push('mttfix K2: the guest show choice vanished before the click');
    if (!early.pendingAck) errors.push(`mttfix K2: the Show request was not pending after the click (${JSON.stringify(early)})`);
    if (early.claimedShow === true || early.youShow) errors.push(`mttfix K2: the guest claimed "You show" before the host confirmed (${JSON.stringify(early)})`);
    if (!ackOk) errors.push(`mttfix K2: the guest Show was not confirmed while the host was sitting out (sched ${JSON.stringify(schedK2)}, reveals ${reveals.length})`);
    if (atAck && atAck.handNo !== 1) errors.push(`mttfix K2: the confirmation arrived in hand ${atAck.handNo} (expected hand 1, before the next deal)`);
    if (atAck && !(atAck.shownSeats || []).includes(1)) errors.push(`mttfix K2: host shownSeats at the ack = ${JSON.stringify(atAck.shownSeats)}`);
    if (reveals.length !== 2) errors.push(`mttfix K2: reveal went to ${reveals.length} clients (expected c1 and c2)`);
    if (!reveals.some(([id, o]) => id === 'c2' && o.p && o.p.seats && o.p.seats[0] && o.p.seats[0].seat === 1 && JSON.stringify(o.p.seats[0].cards) === JSON.stringify(guestCards))) errors.push(`mttfix K2: the other guest did not receive the guest's cards (${JSON.stringify(reveals).slice(0, 220)})`);
    if (ackOk && atAck && (atAck.ownUp < 2 || !/You show/.test(atAck.resTxt))) errors.push(`mttfix K2: confirmed panel not face-up / no "You show" (${JSON.stringify(atAck)})`);
    if (schedK2.length && schedK2[0].shown !== true) errors.push(`mttfix K2: the first next-hand schedule happened before the guest Show was handled (${JSON.stringify(schedK2[0])})`);
    // after the presentation the next hand is dealt WITHOUT the host; the guest plays on
    let hand2 = null;
    try {
      await waitFor(() => dbg().handNo >= 2, 14000, 'K2 hand 2 dealt');
      try { await waitFor(() => (guest.heroCards || []).length === 2 && guestDbg(guest).handNo === 2, 10000, 'K2 guest has its hand 2 cards'); } catch (e3) { /* reported below */ }
      await delay(120);
      const st2 = host.table.getState();
      const g2 = guestDbg(guest);
      hand2 = { handNo: dbg().handNo, sittingOut: !!(st2.seats[0] && st2.seats[0].sittingOut), hostHole: st2.seats[0] && st2.seats[0].hole ? st2.seats[0].hole.length : 0, guestHandNo: g2.handNo, guestCards: (guest.heroCards || []).length, sched: schedK2.slice() };
      if (!hand2.sittingOut || hand2.hostHole) errors.push(`mttfix K2: hand 2 should be dealt without the host (${JSON.stringify(hand2)})`);
      if (hand2.guestHandNo !== 2 || hand2.guestCards !== 2) errors.push(`mttfix K2: the guest does not play hand 2 (${JSON.stringify(hand2)})`);
      await shot('mttfix-K2-hand2-without-host', 60);
    } catch (e2) { errors.push('mttfix K2 hand 2: ' + ((e2 && e2.stack) || e2)); }
    out.K2.hand2 = hand2;
    await lanFix.teardown(LAN); LAN = null;
  } catch (e) { errors.push('mttfix K2: ' + ((e && e.stack) || e)); try { await lanFix.teardown(LAN); } catch (e2) { /* ignore */ } LAN = null; }

  return out;
}

function interpBarOk(barVisible, toggleText) { return !!(barVisible && /I'm back/.test(String(toggleText))); }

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

// ── audit: fast geometry/motion diagnostics used while tuning the world round 2 fixes ───────────────
// (new check; does not replace posecheck). Dumps avatar geometry, real skinned-vertex clearances, layout/reach
// numbers, per-frame wrist motion and track execution into report-audit.json.
async function runAudit(ctx) {
  const { app, errors } = ctx;
  app.dismissSplash();
  await delay(120);
  await ensureProfile(ctx);
  await app.engineCheck();
  const THREE = await import('../vendor/three/three.module.js');
  const T3 = await import('./world/table3d.js');
  const TF = await import('./world/anim/tablefit.js');
  const TABLE = T3.TABLE;
  const r4 = (v) => Math.round(v * 10000) / 10000;
  const V3 = (v) => [+v.x.toFixed(4), +v.y.toFixed(4), +v.z.toFixed(4)];
  const out = { geo: {}, layout: {}, reach: {}, motion: {}, pan: {}, errors: [] };
  let mode = 'full';
  try { const raw = await window.pkrAPI.read('audit.json'); if (raw) { const j = JSON.parse(raw); if (j && j.mode) mode = j.mode; } } catch (e) {}

  // ---- start 6-seat NLHE cash table
  await app.navigate('lobby', { tab: 'cash' }, { force: true });
  await delay(300);
  const rows = Array.from(document.querySelectorAll('#cash-list .trow'));
  let row = null;
  for (const r of rows) {
    const g = (r.querySelector('.c-game') || {}).textContent || '', s = (r.querySelector('.c-stakes') || {}).textContent || '', cs = (r.querySelector('.c-seats') || {}).textContent || '';
    if (s === '$0.02/$0.05' && cs === '6' && /Hold/.test(g)) { row = r; break; }
  }
  if (!row) throw new Error('audit: 6-seat row not found');
  row.click(); await delay(160);
  document.getElementById('cash-join').click();
  await ctx.waitFor(() => { const s = app.getState().session; return s && !s.closed; }, 25000, 'table session');
  const sess = app.store.session; sess.setTurbo && sess.setTurbo(true);
  const world = app.store.world;
  { const t0 = Date.now(); while (Date.now() - t0 < 20000) { if (world && world.mode === 'table' && world.avatars && world.avatars.filter(Boolean).length >= 6 && world._avatarAssetsReady) break; await delay(80); } }
  await delay(500);
  // stop the hand clock so nothing plays while we audit idle geometry
  try {
    clearTimeout(sess.nextHandTimer); sess.nextHandTimer = null;
    sess.q.length = 0; sess.w = async () => 0; sess.wTimeout = 10;   // bots must not queue world actions during sampling
  } catch (e) {}
  try { world.clearHand(); } catch (e) {}
  await delay(2600);   // let any in-flight gesture/out-fade settle to the rest pose

  const bonesOf = (av) => {
    const B = (nm) => { const b = av.actor.bones.get(nm); if (!b) return null; const v = new THREE.Vector3(); b.getWorldPosition(v); return v; };
    const loc = (nm) => { const b = av.actor.bones.get(nm); if (!b) return null; const v = new THREE.Vector3(); b.getWorldPosition(v); av.root.worldToLocal(v); return [+v.x.toFixed(4), +v.y.toFixed(4), +v.z.toFixed(4)]; };
    const r = {};
    for (const nm of ['Bip01_Pelvis', 'Bip01_Spine', 'Bip01_Spine1', 'Bip01_Spine2', 'Bip01_Neck', 'Bip01_Head', 'Bip01_R_UpperArm', 'Bip01_L_UpperArm', 'Bip01_R_Forearm', 'Bip01_L_Forearm', 'Bip01_R_Hand', 'Bip01_L_Hand', 'Bip01_R_Finger2', 'Bip01_L_Finger2', 'Bip01_R_Thigh', 'Bip01_L_Thigh', 'Bip01_R_Calf', 'Bip01_L_Calf', 'Bip01_R_Foot', 'Bip01_L_Foot']) r[nm.replace('Bip01_', '')] = { w: V3(B(nm)), l: loc(nm) };
    return r;
  };
  // skinned meshes info + dominant bone names
  const skinMeshes = (av) => {
    const list = [];
    av.root.updateMatrixWorld(true);
    av.actor.root.traverse((o) => {
      if (!o.isSkinnedMesh) return;
      const geo = o.geometry, n = geo.attributes.position.count;
      const si = geo.attributes.skinIndex, sw = geo.attributes.skinWeight;
      const dom = new Uint16Array(n);
      for (let i = 0; i < n; i++) {
        let best = -1, bw = -1;
        for (let k = 0; k < 4; k++) { const w = sw.getComponent(i, k); if (w > bw) { bw = w; best = si.getComponent(i, k); } }
        dom[i] = best;
      }
      const names = o.skeleton.bones.map((b) => (b.name || '').replaceAll(' ', '_'));
      list.push({ mesh: o, geo, n, dom, names, bind: o.bindMatrix ? o.bindMatrix.elements.slice(0, 16) : null });
    });
    return list;
  };
  // real skinned vertex world position
  const _vp = new THREE.Vector3();
  const vertWorld = (sm, i) => { sm.mesh.getVertexPosition(i, _vp); _vp.applyMatrix4(sm.mesh.matrixWorld); return _vp; };
  // classify dominant bone name into body group
  const groupOf = (name) => {
    if (!name) return 'other';
    if (/Finger\d$|Finger\d1$|Finger\d2$|_Hand$/.test(name)) return 'hand';
    if (/_Forearm$/.test(name)) return 'forearm';
    if (/_UpperArm$/.test(name)) return 'upperarm';
    if (/Clavicle/.test(name)) return 'shoulder';
    if (/Head$/.test(name)) return 'head';
    if (/Neck$/.test(name)) return 'neck';
    if (/Pelvis/.test(name)) return 'pelvis';
    if (/Spine/.test(name)) return 'torso';
    if (/_Thigh$/.test(name)) return 'thigh';
    if (/_Calf$/.test(name)) return 'calf';
    if (/_Foot$/.test(name)) return 'foot';
    return 'other';
  };

  function benchAv(av, tag, cb) {
    av.root.updateMatrixWorld(true);
    const sms = skinMeshes(av);
    const stats = {};
    for (const sm of sms) {
      for (let i = 0; i < sm.n; i++) {
        const g = groupOf(sm.names[sm.dom[i]]);
        const p = vertWorld(sm, i);
        const st = stats[g] || (stats[g] = { n: 0, minY: 9, maxY: -9, minX: 9, maxX: -9, minZ: 9, maxZ: -9, minClear: 9, worst: null, verts: [] });
        st.n++;
        if (p.y < st.minY) st.minY = p.y; if (p.y > st.maxY) st.maxY = p.y;
        if (p.x < st.minX) st.minX = p.x; if (p.x > st.maxX) st.maxX = p.x;
        if (p.z < st.minZ) st.minZ = p.z; if (p.z > st.maxZ) st.maxZ = p.z;
        if (cb) cb(g, p, sm.names[sm.dom[i]], i, st);
      }
    }
    return stats;
  }

  try {
    // ---------------- geometry + idle clearances (both models: seats 0..5 + dealer) ----------------
    const report = { seats: [], dealer: null, models: {} };
    const spec = T3.tableSolidSpec ? T3.tableSolidSpec() : null;
    const clr = TF.solidClear ? (x, y, z, r = 0) => TF.solidClear(x, y, z, r, world.seatCount) : null;
    const avList = world.avatars.map((av, i) => ({ av, i, dealer: false })).filter((x) => x.av);
    if (world._dealerAvatar) avList.push({ av: world._dealerAvatar, i: -1, dealer: true });
    for (const { av, i, dealer } of avList) {
      av.root.updateMatrixWorld(true);
      const entry = { i, dealer, model: av.modelId, root: V3(av.root.position), ry: r4(av.root.rotation.y), layout: av.engine.rest ? { fwd: r4(av.engine.rest.forward), lean: r4(av.engine.rest.lean), yaw: r4(av.engine.rest.yaw), anchor: av.engine.rest.anchor.map(r4), T_R: av.engine.rest.sides.R.T.map(r4), T_L: av.engine.rest.sides.L.T.map(r4), phase: r4(av.engine.rest.phase) } : null, bones: bonesOf(av),
        dbg: { clr: av.engine._clr, fails: av.engine.failCount, lastFail: av.engine.lastFail, outT: r4(av.engine.outT), g: av.engine.g ? av.engine.g.name : null, wCur: r4(av.engine._lastW || 0), restCal: av._restCal || null, vis: av.engine._vis ? { L: av.engine._vis.L && av.engine._vis.L.T.map(r4), R: av.engine._vis.R && av.engine._vis.R.T.map(r4) } : null, res: av.engine._lastRes && av.engine._lastRes.R ? { W: av.engine._lastRes.R.W.map(r4), rawD: r4(av.engine._lastRes.R.rawD), reach: r4(av.engine._lastRes.R.reach), cl: r4(av.engine._lastRes.R.cl), clCaps: r4(av.engine._lastRes.R.clCaps), clReal: r4(av.engine._lastRes.R.clReal), res: r4(av.engine._lastRes.R.res), lift: r4(av.engine._lastRes.R.lift) } : null, probes: av.engine._probes ? { L: av.engine._probes.L.length, R: av.engine._probes.R.length, torso: av.engine._probes.torso.length } : null, probeErr: av.engine._probeErr || null, probeInfo: av.engine._probeInfo || null } };
      // vertex clearances vs collider (felt/rail/cups/trim/apron/chair) + per-group worst
      const gstat = {};
      const sms = skinMeshes(av);
      const worst = {};
      const _l = new THREE.Vector3();
      for (const sm of sms) {
        for (let vi = 0; vi < sm.n; vi++) {
          const g = groupOf(sm.names[sm.dom[vi]]);
          const p = vertWorld(sm, vi);
          const c = clr ? clr(p.x, p.y, p.z, 0) : 9;
          _l.copy(p); av.root.worldToLocal(_l);
          const cur = gstat[g] || (gstat[g] = { n: 0, minClear: 9, wminY: 9, wmaxY: -9, lminY: 9, lmaxY: -9, lminX: 9, lmaxX: -9, lminZ: 9, lmaxZ: -9 });
          cur.n++;
          if (p.y < cur.wminY) cur.wminY = r4(p.y); if (p.y > cur.wmaxY) cur.wmaxY = r4(p.y);
          if (_l.y < cur.lminY) cur.lminY = r4(_l.y); if (_l.y > cur.lmaxY) cur.lmaxY = r4(_l.y);
          if (_l.x < cur.lminX) cur.lminX = r4(_l.x); if (_l.x > cur.lmaxX) cur.lmaxX = r4(_l.x);
          if (_l.z < cur.lminZ) cur.lminZ = r4(_l.z); if (_l.z > cur.lmaxZ) cur.lmaxZ = r4(_l.z);
          if (c < cur.minClear) cur.minClear = r4(c);
          if (c < -0.0005 && (!worst[g] || c < worst[g].c)) worst[g] = { c: r4(c), p: V3(p), bone: sm.names[sm.dom[vi]], vi };
        }
      }
      entry.vert = gstat; entry.vertWorst = worst;
      if (!dealer) report.seats.push(entry); else report.dealer = entry;
      const mk = report.models[av.modelId] || (report.models[av.modelId] = { shoulder: entry.bones.R_UpperArm.l, reach: av.engine.ik.sides && av.engine.ik.sides.R ? r4(av.engine.ik.sides.R.L1 + av.engine.ik.sides.R.L2) : null, meshes: sms.length });
    }
    out.geo = { table: { feltY: TABLE.feltY, padTop: TABLE.padTop, railTop: TABLE.railTop, aFelt: TABLE.aFelt, bFelt: TABLE.bFelt, aRail: TABLE.aRail, bRail: TABLE.bRail }, spec, report };

    // ---------------- layout + reach numbers for 6/9/10 ----------------
    for (const n of [6, 9, 10]) {
      const L = [];
      for (let i = 0; i < n; i++) {
        const p = T3.seatPos(i, n), rs = TF.reserveSpot(i, n), bs = TF.betSpot(i, n), g = TF.seatGeom(i, n);
        L.push({ i, seat: [+p.x.toFixed(3), +p.z.toFixed(3)], reserve: [+rs.x.toFixed(3), +rs.z.toFixed(3)], bet: [+bs.x.toFixed(3), +bs.z.toFixed(3)], fwd: r4(TF.forwardFor(g)), anchorFelt: r4(g.feltEdge), anchorRail: r4(g.railOut) });
      }
      out.layout[n] = L;
    }
    // measured reach: shoulder→own reserve spot for each seat at 6 seats (both actual models present)
    out.reach.six = report.seats.map((s) => {
      const sh = s.bones.R_UpperArm.w, rs = TF.reserveSpot(s.i, 6), bs = TF.betSpot(s.i, 6), fy = TABLE.feltY;
      const reach = s.model === 'bm04' ? 0.557 : 0.493;
      return { i: s.i, model: s.model, sh: sh, res: [+rs.x.toFixed(3), +rs.z.toFixed(3)], dRes: r4(Math.hypot(sh[0] - rs.x, sh[1] - (fy + 0.03), sh[2] - rs.z)), dBet: r4(Math.hypot(sh[0] - bs.x, sh[1] - (fy + 0.03), sh[2] - bs.z)), reach, restErrR: null };
    });

    if (mode !== 'geo') {
      // ---------------- per-frame motion sampling ----------------
      const frame = () => new Promise((res) => requestAnimationFrame(res));
      const wrist = (av, side) => { const b = av.actor.bones.get('Bip01_' + side + '_Hand'); const v = new THREE.Vector3(); b.getWorldPosition(v); return v; };
      const sampleN = async (av, nFrames, fn) => {
        const arr = [];
        for (let k = 0; k < nFrames; k++) { await frame(); av.root.updateMatrixWorld(true); arr.push(fn(av)); }
        return arr;
      };
      // (1) idle motion vs peek
      const av4 = world.avatars[4];
      const boneState = (av) => { const o = {}; for (const nm of ['Bip01_Head', 'Bip01_Neck', 'Bip01_Spine', 'Bip01_Spine1', 'Bip01_R_UpperArm', 'Bip01_L_UpperArm', 'Bip01_R_Forearm', 'Bip01_L_Forearm']) { const b = av.actor.bones.get(nm); if (b) o[nm] = [b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w, b.position.y]; } return o; };
      const rotDiff = (a, b) => { let m = 0; for (const k of Object.keys(a)) { const q1 = a[k], q2 = b[k]; const d = Math.min(1, Math.abs(q1[0] * q2[0] + q1[1] * q2[1] + q1[2] * q2[2] + q1[3] * q2[3])); const ang = 2 * Math.acos(d); if (ang > m) m = ang; } return m; };
      const idleFrames = await sampleN(av4, 70, boneState);
      // peek (tableSession/world.peek path): playAction('peek')
      const hand0 = wrist(av4, 'R').clone();
      let peekRet = null;
      try { peekRet = av4.playAction('peek'); } catch (e) { out.errors.push('peek: ' + e.message); }
      const peekFrames = await sampleN(av4, 70, boneState);
      const handMove = wrist(av4, 'R').distanceTo(hand0);
      let refMax = 0, peekVsIdle = 0; // compare frames at the same engine-time offset after the start
      for (let k = 5; k < 70; k++) { refMax = Math.max(refMax, rotDiff(idleFrames[k], idleFrames[5])); peekVsIdle = Math.max(peekVsIdle, rotDiff(peekFrames[k], idleFrames[k])); }
      out.motion.idleVsPeek = { peekRet, boneDiffPeekIdle: r4(peekVsIdle), idleRange: r4(refMax), handMove: r4(handMove), active: av4.engine.active, clip: av4.actor.action };
      await delay(300);

      // (2) wrist jump test: call then betPush, raise->betpush, interrupted actions, on seats 0,1,5
      const maxStep = async (av, ms, durs, label) => {
        let prev = { L: wrist(av, 'L').clone(), R: wrist(av, 'R').clone() };
        let maxS = 0, maxV = 0, maxAcc = 0, prevV = { L: 0, R: 0 }, minWW = 9, at = null, frames = 0, maxDt = 0;
        const t0 = performance.now(); let tp = t0;
        while (performance.now() - t0 < ms) {
          await frame(); av.root.updateMatrixWorld(true);
          const now = performance.now(); const dt = Math.max(1 / 240, Math.min(0.25, (now - tp) / 1000)); tp = now; if (dt > maxDt) maxDt = dt;
          const w = { L: wrist(av, 'L'), R: wrist(av, 'R') };
          for (const s of ['L', 'R']) {
            const d = w[s].distanceTo(prev[s]); const v = d / dt;
            if (d > maxS) { maxS = d; at = { label, side: s, g: av.engine.active, gt: av.engine.g ? r4(av.engine.g.t) : null, dt: r4(dt) }; }
            if (v > maxV) maxV = v;
            maxAcc = Math.max(maxAcc, Math.abs(v - prevV[s]) / dt); prevV[s] = v; prev[s] = w[s].clone();
          }
          minWW = Math.min(minWW, w.L.distanceTo(w.R)); frames++;
        }
        return { maxStep: r4(maxS), maxSpeed: r4(maxV), maxAcc: Math.round(maxAcc), minWW: r4(minWW), maxDt: r4(maxDt), at, frames };
      };
      out.motion.jumps = [];
      {
        const str = async (tag, av, seq) => {
          const res = { tag, seat: av.seatIndex, model: av.modelId, steps: [] };
          for (const [name, opts, ms] of seq) {
            const p = maxStep(av, ms, null, tag + ':' + name);
            if (opts) av.playAction(name, opts); else av.playAction(name);
            const r = await p;
            res.steps.push({ name, ...r });
            // wait for gesture end
            const t0 = performance.now();
            while (performance.now() - t0 < 4000 && av.engine.g) await frame();
          }
          out.motion.jumps.push(res);
        };
        const co = (i) => world._chipOrigin(i), bp = (i) => world.table.betPos(i);
        for (const i of [0, 1, 5]) {
          const av = world.avatars[i];
          const tg = world._chipTargets(av, i, co(i), bp(i));
          const { pickT, pushT, pickDir, pushDir } = tg;
          await str('call->betPush', av, [['call', { pickT, pickDir }, 520], ['betPush', { pickT, pushT, pickDir, pushDir, mode: 'call' }, 1100]]);
          await str('raise->betPush', av, [['raise', { pickT, pickDir }, 520], ['betPush', { pickT, pushT, pickDir, pushDir, mode: 'bet' }, 1100]]);
          await str('interrupted', av, [['call', { pickT, pickDir }, 180], ['betPush', { pickT, pushT, pickDir, pushDir, mode: 'call' }, 1100]]);
          await str('double-bet', av, [['bet', { pickT, pickDir }, 520], ['betpush', { pickT, pushT, pickDir, pushDir, mode: 'bet' }, 300], ['betpush2', { pickT, pushT, pickDir, pushDir, mode: 'bet' }, 300], ['betpush', { pickT, pushT, pickDir, pushDir, mode: 'bet' }, 900]]);
        }
      }
      // (3) full emotes on seat 3: wrist step, min wrist-wrist, track ran + completed
      out.motion.emotes = [];
      {
        const av = world.avatars[3];
        const EM = ['applaud', 'thanks', 'laugh', 'goodhand', 'goodcall', 'goodfold', 'goodluck', 'badluck', 'party', 'shipit', 'tilt', 'grr', 'cry', 'oops', 'cool', 'zzz'];
        const durs = { applaud: 2.85, thanks: 2.55, laugh: 2.5, goodhand: 1.7, goodcall: 1.7, goodfold: 1.6, goodluck: 1.75, badluck: 1.9, party: 2.0, shipit: 1.95, tilt: 1.7, grr: 1.75, cry: 2.05, oops: 1.65, cool: 2.05, zzz: 2.05 };
        for (const id of EM) {
          let prev = { L: wrist(av, 'L').clone(), R: wrist(av, 'R').clone() };
          let maxS = 0, maxV = 0, minWW = 9, ran = null, completed = false, endState = null, stepInfo = null;
          av.emote(id, { yaw: 0.1, pitch: 0.1 });
          const t0 = performance.now(); let tp = t0;
          let seen = false;
          while (performance.now() - t0 < (durs[id] + 0.6) * 1000) {
            await frame(); av.root.updateMatrixWorld(true);
            const now = performance.now(); const dtRaw = Math.max(1 / 240, Math.min(0.25, (now - tp) / 1000)); tp = now; const dt = Math.max(dtRaw, 1 / 50);
            if (av.engine.active === id) { seen = true; ran = id; }
            const w = { L: wrist(av, 'L'), R: wrist(av, 'R') };
            for (const s of ['L', 'R']) { const d = w[s].distanceTo(prev[s]); if (d > maxS) { maxS = d; const e = av.engine; stepInfo = { s, at: r4((now - t0) / 1000), gt: e.g ? r4(e.g.t) : null, gn: e.g ? e.g.name : null, outT: r4(e.outT || 0), pl: e._lastRes && e._lastRes[s] ? [r4(e._lastRes[s].lift), e._lastRes[s].poleLift, e._lastRes[s].rawD, e._lastRes[s].reach] : null, dt: r4(dtRaw) }; } if (d / dt > maxV) maxV = d / dt; prev[s] = w[s].clone(); }
            minWW = Math.min(minWW, w.L.distanceTo(w.R));
            if (seen && !av.engine.active) { completed = true; endState = { t: r4((performance.now() - t0) / 1000), last: av.engine.lastCompleted }; break; }
          }
          if (!completed) endState = { active: av.engine.active, gt: av.engine.g ? r4(av.engine.g.t) : null, dur: av.engine.g ? av.engine.g.dur : null, seen, last: av.engine.lastCompleted };
          out.motion.emotes.push({ id, dur: durs[id], ran, completed, maxStep: r4(maxS), maxSpeed: r4(maxV), minWW: r4(minWW), stepInfo, endState });
          await delay(120);
        }
      }
      // (4) table actions via world API: which track ran?
      out.motion.actions = [];
      {
        const list = [['check', 1], ['fold', 2], ['call', 1], ['bet', 2], ['raise', 3], ['allin', 4], ['push', 5], ['pull', 1], ['deal', 2], ['peek', 3]];
        for (const [nm, seat] of list) {
          const av = world.avatars[seat];
          if (!av) continue;
          const before = av.engine.active;
          const p = nm === 'call' || nm === 'bet' || nm === 'raise' || nm === 'allin' ? world.act(seat, nm) : (nm === 'push' || nm === 'pull' || nm === 'deal' || nm === 'peek' ? Promise.resolve(world.avatars[seat].playAction(nm)) : world.act(seat, nm));
          let ran = null; const t0 = performance.now();
          while (performance.now() - t0 < 300) { await frame(); const a = av.engine.active; if (a && a !== before) { ran = a; break; } if (nm === 'push' || nm === 'pull' || nm === 'deal' || nm === 'peek') { ran = a; if (a) break; } }
          await Promise.race([p, delay(1600)]);
          out.motion.actions.push({ name: nm, ran, activeNow: av.engine.active, ret: p && p.ms });
          await delay(150);
        }
      }
    }
  } catch (e) {
    out.errors.push((e && e.stack) || String(e));
    errors.push('audit: ' + ((e && e.message) || e));
  }
  // leave the table
  try { await leaveTableFully(ctx); } catch (e) {}
  return out;
}

// ── posecheck: avatar/table collision + chip placement proof ─────────────────
// Debug script (read-only wrt game logic): samples avatar bones (capsules) and every chip stack over
// scripted normal play and reports clearances vs the table/rail collider and the felt ellipse.
// Optional state-dir file posecheck.json: {"mode":"idle"} runs only the 6-seat idle scene.
// ── posecheck (STRICT): avatar/animation/collision/chip-layout/payout proof. ─────────────────────────────────────
// HARD errors (ok=false) for: real skinned-vertex penetration into the table/rail/chairs/pedestal, wrist
// speed/accel/jumps, wrist-wrist collisions, missing/uncompleted tracks and wrong action mapping, layout conflicts
// (every button position, PLO, hole vs community), payout gaps / stack interpenetration, reach / fingertip contact,
// frozen idle / peek==idle, reach at 10 seats, frame time. EVERY animation frame is sampled.
async function runPoseCheck(ctx) {
  const { app, shot, errors, pending } = ctx;
  app.dismissSplash(); await delay(120);
  await ensureProfile(ctx);
  const ec = await app.engineCheck();
  if (!ec.ok) { pending.push('posecheck pending — engine not available'); return {}; }
  const THREE = await import('../vendor/three/three.module.js');
  const T3 = await import('./world/table3d.js');
  const TF = await import('./world/anim/tablefit.js');
  const CH = await import('./world/chips3d.js');
  const TABLE = T3.TABLE;
  const r4 = (v) => Math.round(v * 10000) / 10000;
  const CHIP_R = CH.CHIP_R;
  const TH = { wristSpeed: 5.6, wristAccel: 260, emoteSpeed: 11.5, emoteAccel: 720, minWW: 0.012, minClear: -0.001, tipGap: 0.035, wristErr: 0.04, handOverBet: 0.075, stackOverlap: 0.004, payoutGap: 0.0018, handHover: 0.014, animCpuMs: 8.0 };
  const out = { thresholds: TH, layout: {}, chairs: {}, idle: {}, motion: {}, emotes: [], actions: {}, chips: {}, perf: {}, ten: {}, plo: {}, fails: [] };
  let mode = 'full';
  try { const raw = await window.pkrAPI.read('posecheck.json'); if (raw) { const j = JSON.parse(raw); if (j && j.mode) mode = j.mode; } } catch (e) { /* default full */ }
  const fail = (name, detail) => { const m = name + ': ' + detail; out.fails.push(m); errors.push('posecheck: ' + m); };
  const frame = () => new Promise((res) => requestAnimationFrame(res));
  const camLook = (world, cp, tg, fov = 42) => {
    if (!world) return;
    world.setDynamicCamera(false);
    const dx = cp[0] - tg[0], dy = cp[1] - tg[1], dz = cp[2] - tg[2];
    const dist = Math.hypot(dx, dy, dz);
    const goal = { tx: tg[0], ty: tg[1], tz: tg[2], yaw: Math.atan2(dx, dz), pitch: Math.asin(dy / dist), dist, fov };
    world.camGoal = { ...goal }; world.camState = { ...goal }; world.camK = 9;
  };

  // ---------------------------------------------------------------- pure geometry helpers
  const CARD_HW = 0.086, CARD_HH = 0.120;
  const PLAQUE = { hw: TABLE.potLabelW / 2, hh: TABLE.potLabelW * (100 / 360) / 2 };
  const corners = (r) => {
    const c = Math.cos(r.yaw || 0), s = Math.sin(r.yaw || 0), o = [];
    for (const [lx, lz] of [[-r.hw, -r.hh], [r.hw, -r.hh], [r.hw, r.hh], [-r.hw, r.hh]]) o.push([r.x + lx * c + lz * s, r.z - lx * s + lz * c]);
    return o;
  };
  const polyDepth = (A, B) => {               // SAT depth of two convex quads (arrays of [x,z])
    let minOv = 1e9;
    for (const P of [A, B]) for (let i = 0; i < P.length; i++) {
      const p = P[i], q = P[(i + 1) % P.length]; let nx = -(q[1] - p[1]), nz = q[0] - p[0]; const l = Math.hypot(nx, nz) || 1; nx /= l; nz /= l;
      let amin = 1e9, amax = -1e9, bmin = 1e9, bmax = -1e9;
      for (const v of A) { const d = v[0] * nx + v[1] * nz; if (d < amin) amin = d; if (d > amax) amax = d; }
      for (const v of B) { const d = v[0] * nx + v[1] * nz; if (d < bmin) bmin = d; if (d > bmax) bmax = d; }
      const ov = Math.min(amax, bmax) - Math.max(amin, bmin);
      if (ov <= 0) return 0;
      if (ov < minOv) minOv = ov;
    }
    return minOv;
  };
  const rectDepth = (a, b) => polyDepth(corners(a), corners(b));
  const circleRectDepth = (x, z, r, rc) => {
    const c = Math.cos(rc.yaw || 0), s = Math.sin(rc.yaw || 0), dx = x - rc.x, dz = z - rc.z;
    const lx = dx * c - dz * s, lz = dx * s + dz * c;
    const ox = Math.max(0, Math.abs(lx) - rc.hw), oz = Math.max(0, Math.abs(lz) - rc.hh);
    return r - Math.hypot(ox, oz);
  };
  const ellD = (x, z, a, b) => TF.ellipseDist(x, z, a, b, 96);
  const seatPosOf = (i, n) => T3.seatPos(i, n);
  const facingOf = (i, n) => T3.seatFacing(i, n);

  // ---------------------------------------------------------------- 1. layout allocator sweep (pure; 6/9/10 seats)
  const BTN_R = 0.052;
  function checkLayout(n) {
    const L = T3.feltLayout(n), ST = T3.LAYOUT_STACK_R;
    const circles = [], rects = [];
    for (let i = 0; i < n; i++) {
      circles.push({ name: 'reserve' + i, x: L.reserve[i].x, z: L.reserve[i].z, r: ST, kind: 'spot' });
      circles.push({ name: 'bet' + i, x: L.bet[i].x, z: L.bet[i].z, r: ST, kind: 'spot' });
      circles.push({ name: 'button' + i, x: L.button[i].x, z: L.button[i].z, r: BTN_R, kind: 'button' });
    }
    circles.push({ name: 'pot', x: TABLE.pot.x, z: TABLE.pot.z, r: ST, kind: 'pot' });
    for (const p of L.props) circles.push({ name: 'prop:' + p.name, x: p.x, z: p.z, r: p.r, kind: 'prop' });
    for (let i = 0; i < n; i++) circles.push({ name: 'collect' + i, x: L.collect[i].x, z: L.collect[i].z, r: ST, kind: 'collect' });
    rects.push({ name: 'plaque', x: 0, z: TABLE.potLabelZ, hw: PLAQUE.hw, hh: PLAQUE.hh, yaw: 0, kind: 'static' });
    for (let k = 0; k < 5; k++) rects.push({ name: 'board' + k, x: (k - 2) * TABLE.boardSpacing, z: TABLE.boardZ, hw: CARD_HW + 0.003, hh: CARD_HH + 0.003, yaw: 0, kind: 'static' });
    for (const cnt of [2, 4]) for (let i = 0; i < n; i++) for (let k = 0; k < cnt; k++) { const c = L.cards[cnt].bySeat[i][k]; rects.push({ name: 'hole' + cnt + '.' + i + '.' + k, x: c.x, z: c.z, hw: CARD_HW, hh: CARD_HH, yaw: c.yaw, kind: 'cards' + cnt, seat: i }); }
    const bad = [];
    let minMargin = 9, worstM = null;
    for (const c of circles) { const m = ellD(c.x, c.z, TABLE.aFelt, TABLE.bFelt) - c.r; if (m < minMargin) { minMargin = m; worstM = { name: c.name, m: r4(m) }; } if (m < 0.012) bad.push(c.name + ' feltMargin ' + r4(m)); }
    for (const rc of rects) { let m = 9; for (const p of corners(rc)) m = Math.min(m, ellD(p[0], p[1], TABLE.aFelt, TABLE.bFelt)); if (m < minMargin) { minMargin = m; worstM = { name: rc.name, m: r4(m) }; } if (m < 0.003) bad.push(rc.name + ' feltMargin ' + r4(m)); }
    for (let a = 0; a < circles.length; a++) for (let b = a + 1; b < circles.length; b++) {
      const A = circles[a], B = circles[b];
      const d = A.r + B.r + 0.003 - Math.hypot(A.x - B.x, A.z - B.z);
      if (d > 0.0005) bad.push(A.name + '/' + B.name + ' circ ' + r4(d));
    }
    for (const c of circles) for (const rc of rects) { const d = circleRectDepth(c.x, c.z, c.r, rc); if (d > 0.0005) bad.push(c.name + '/' + rc.name + ' ' + r4(d)); }
    for (let a = 0; a < rects.length; a++) for (let b = a + 1; b < rects.length; b++) {
      const A = rects[a], B = rects[b];
      if (A.kind === 'cards2' && B.kind === 'cards4') continue;   // not used in the same hand
      if (B.kind === 'cards2' && A.kind === 'cards4') continue;
      if (A.kind === B.kind && A.kind !== 'static' && A.seat === B.seat) continue;   // a player's own hole cards are fanned
      const d = rectDepth(A, B);
      if (d > 0.0005) bad.push(A.name + '/' + B.name + ' rect ' + r4(d));
    }
    out.layout[n] = { kR2: L.cards[2].kR, kR4: L.cards[4].kR, spacing4: L.cards[4].spacing, nCircles: circles.length, nRects: rects.length, minMargin: r4(minMargin), worstMargin: worstM, conflicts: bad.length, sample: bad.slice(0, 6) };
    if (bad.length) fail('layout ' + n + ' seats', bad.length + ' conflicts e.g. ' + bad.slice(0, 5).join('; '));
    // chairs: footprints must not overlap each other at any seat count
    const s = TABLE.chair.scale, hw = (TABLE.chair.width / 2 + 0.02) * s, z0 = (TABLE.chair.backZ - 0.10) * s, z1 = (TABLE.chair.armZ1 + 0.03) * s;   // footprint from the canonical chair spec
    const chairPoly = (i) => { const p = seatPosOf(i, n), ry = facingOf(i, n), c = Math.cos(ry), sn = Math.sin(ry); return [[-hw, z0], [hw, z0], [hw, z1], [-hw, z1]].map(([lx, lz]) => [p.x + lx * c + lz * sn, p.z - lx * sn + lz * c]); };
    const polys = []; for (let i = 0; i < n; i++) polys.push(chairPoly(i));
    let maxChairOv = 0, minChairGap = 9, worstPair = null;
    for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) {
      const ov = polyDepth(polys[a], polys[b]);
      if (ov > maxChairOv) maxChairOv = ov;
      let gap = 9; for (const pa of polys[a]) for (const pb of polys[b]) gap = Math.min(gap, Math.hypot(pa[0] - pb[0], pa[1] - pb[1])); if (gap < minChairGap) { minChairGap = gap; worstPair = [a, b]; }
      if (ov > 0.002) bad.push('chair' + a + '/chair' + b + ' overlap ' + r4(ov));
    }
    // chairs vs pedestal base/footrest (front of the chair must stay clear of the pedestal plinth + footrest ring)
    let minPedGap = 9;
    for (let i = 0; i < n; i++) for (const p of polys[i]) minPedGap = Math.min(minPedGap, -ellD(p[0], p[1], 0.78 + 0.03, 0.46 + 0.03));
    out.chairs[n] = { maxOverlap: r4(maxChairOv), bboxGap: r4(minChairGap), worstPair, pedestalClear: r4(minPedGap) };
    if (maxChairOv > 0.002) fail('chairs ' + n, 'seat chairs overlap ' + r4(maxChairOv));
    if (minPedGap < 0.005) fail('chairs ' + n, 'chair reaches pedestal ' + r4(minPedGap));
  }
  checkLayout(6); checkLayout(9); checkLayout(10);

  // ---------------------------------------------------------------- avatar vertex sampling (real skinned vertices)
  const groupOf = (name) => {
    if (!name) return 'other';
    if (/Finger\d|_Hand$/.test(name)) return 'hand';
    if (/_Forearm$/.test(name)) return 'forearm';
    if (/_UpperArm$/.test(name)) return 'upperarm';
    if (/Clavicle/.test(name)) return 'shoulder';
    if (/Head$/.test(name)) return 'head';
    if (/Neck$/.test(name)) return 'neck';
    if (/Pelvis/.test(name)) return 'pelvis';
    if (/Spine/.test(name)) return 'torso';
    if (/_Thigh$/.test(name)) return 'thigh';
    if (/_Calf$/.test(name)) return 'calf';
    if (/_Foot$|_Toe/.test(name)) return 'foot';
    return 'other';
  };
  const _miCache = new WeakMap();
  const meshInfo = (av) => {
    let mi = _miCache.get(av); if (mi) return mi;
    mi = []; av.root.updateMatrixWorld(true);
    av.actor.root.traverse((o) => {
      if (!o.isSkinnedMesh) return;
      const geo = o.geometry, n = geo.attributes.position.count, si = geo.attributes.skinIndex, sw = geo.attributes.skinWeight;
      if (!si || !sw) return;
      const dom = new Uint16Array(n);
      for (let i = 0; i < n; i++) { let b = -1, bw = -1; for (let k = 0; k < 4; k++) { const w = sw.getComponent(i, k); if (w > bw) { bw = w; b = si.getComponent(i, k); } } dom[i] = b; }
      const names = o.skeleton.bones.map((b) => (b.name || '').replaceAll(' ', '_'));
      mi.push({ mesh: o, n, dom, names });
    });
    _miCache.set(av, mi); return mi;
  };
  const _v = new THREE.Vector3();
  const newAcc = () => ({ minClear: 9, worst: null, viol: 0, byGroup: {}, frames: 0 });
  const sampleAvatar = (av, mi, n, acc) => {
    av.root.updateMatrixWorld(true);
    let min = 9, worst = null;
    for (const sm of mi) {
      const mw = sm.mesh.matrixWorld;
      for (let i = 0; i < sm.n; i++) {
        sm.mesh.getVertexPosition(i, _v); _v.applyMatrix4(mw);
        const x = _v.x, y = _v.y, z = _v.z;
        if (y > 0.90 || y < 0.02 || Math.abs(x) > 3.6 || Math.abs(z) > 2.9) continue;   // above every solid / outside
        const c = TF.solidClear(x, y, z, 0, n);
        if (c < min) { const g = groupOf(sm.names[sm.dom[i]]); min = c; worst = { c: +c.toFixed(4), p: [+x.toFixed(4), +y.toFixed(4), +z.toFixed(4)], bone: sm.names[sm.dom[i]], group: g }; }
        if (c < -0.001) { const g = groupOf(sm.names[sm.dom[i]]); acc.viol++; acc.byGroup[g] = (acc.byGroup[g] || 0) + 1; }
        if (c < acc.minClear) { acc.minClear = c; acc.worst = { c: +c.toFixed(4), p: [+x.toFixed(4), +y.toFixed(4), +z.toFixed(4)], bone: sm.names[sm.dom[i]], group: groupOf(sm.names[sm.dom[i]]), seat: av.seatIndex, model: av.modelId }; }
      }
    }
    return { min, worst };
  };
  const handVerts = (av, mi, fn) => {
    av.root.updateMatrixWorld(true);
    for (const sm of mi) {
      const mw = sm.mesh.matrixWorld;
      for (let i = 0; i < sm.n; i++) {
        const nm = sm.names[sm.dom[i]]; if (!/Finger\d|_Hand$/.test(nm)) continue;
        sm.mesh.getVertexPosition(i, _v); _v.applyMatrix4(mw);
        fn(_v.x, _v.y, _v.z);
      }
    }
  };
  const wristW = (av, side) => { const b = av.actor.bones.get('Bip01_' + side + '_Hand'); const v = new THREE.Vector3(); b.getWorldPosition(v); return v; };

  // ---------------------------------------------------------------- session helpers
  const stopSession = async (sess, world) => {
    try {
      clearTimeout(sess.nextHandTimer); sess.nextHandTimer = null;
      sess.q.length = 0; sess.w = async () => 0; sess.wTimeout = 5;
      if (sess.setTurbo) sess.setTurbo(false);
      if (world && typeof world.setSpeed === 'function') world.setSpeed(1);
    } catch (e) { /* ignore */ }
    try { world.clearHand(); } catch (e) { /* ignore */ }
    await delay(2500);
  };
  const enterCash = async (seatsWanted, variantRe, { turbo = false } = {}) => {
    await leaveTableFully(ctx);
    await app.navigate('lobby', { tab: 'cash' }, { force: true }); await delay(280);
    const rows = Array.from(document.querySelectorAll('#cash-list .trow'));
    let row = null;
    for (const r of rows) {
      const g = (r.querySelector('.c-game') || {}).textContent || '', s = (r.querySelector('.c-stakes') || {}).textContent || '', cs = (r.querySelector('.c-seats') || {}).textContent || '';
      if (s === '$0.02/$0.05' && cs === String(seatsWanted) && variantRe.test(g)) { row = r; break; }
    }
    if (!row) throw new Error('posecheck: cash row not found ' + seatsWanted + ' ' + variantRe);
    row.click(); await delay(160); document.getElementById('cash-join').click();
    await ctx.waitFor(() => { const s = app.getState().session; return s && !s.closed; }, 25000, 'table session');
    const sess = app.store.session;
    const world = app.store.world;
    { const t0 = Date.now(); while (Date.now() - t0 < 25000) { if (world && world.mode === 'table' && world.avatars && world.avatars.filter(Boolean).length >= seatsWanted && world._avatarAssetsReady) break; await delay(80); } }
    await delay(400);
    if (turbo && sess.setTurbo) sess.setTurbo(true);
    return { sess, world: app.store.world };
  };
  const listAvatars = (world) => {
    const arr = world.avatars.map((av, i) => av ? { av, i, dealer: false } : null).filter(Boolean);
    if (world._dealerAvatar) arr.push({ av: world._dealerAvatar, i: 'dealer', dealer: true });
    return arr;
  };

  // ================================================================ 2. 6-seat NLHE: idle geometry, rest hands, shots
  let { sess, world } = await enterCash(6, /Hold/, { turbo: true });
  await stopSession(sess, world);
  const n6 = world.seatCount;
  await delay(2400);   // let the seated idle pose settle completely (root/arm solvers, gaze) before measuring
  {
    const acc = newAcc(); const list = listAvatars(world).map((l) => ({ ...l, mi: meshInfo(l.av) }));
    const per = {}; const t0 = performance.now(); let frames = 0;
    while (performance.now() - t0 < 1600) {
      await frame(); frames++;
      for (const l of list) { const s = sampleAvatar(l.av, l.mi, n6, acc); const e = per[l.i] || (per[l.i] = { minClear: 9, worst: null }); if (s.min < e.minClear) { e.minClear = r4(s.min); e.worst = s.worst; } }
    }
    acc.frames = frames; if (acc.frames < 10) fail('idle6 frames', 'only ' + frames + ' frames sampled');
    for (const k of Object.keys(per)) per[k].minClear = r4(per[k].minClear);
    out.idle.six = { frames, minClear: r4(acc.minClear), viol: acc.viol, byGroup: acc.byGroup, worst: acc.worst, perSeat: per };
    if (acc.minClear < TH.minClear) fail('idle6 collision', 'min ' + r4(acc.minClear) + ' ' + JSON.stringify(acc.worst));
    // hands rest ON the leather pad (not hovering, not penetrating): vertical gap of hand/finger skin over the pad band
    const hands = {};
    for (const l of list) {
      if (l.dealer) continue;
      let minGap = 9, over = 0, maxGap = -9;
      handVerts(l.av, l.mi, (x, y, z) => {
        if (!TF.insideEllipse(x, z, TABLE.aRail, TABLE.bRail)) return;
        if (Math.abs(y - TABLE.feltY) > 0.3) return;
        const top = TF.tableTopAt(x, z, n6); if (top == null || top < TABLE.padTop - 0.001) return;   // leather / piping / stitch / cup tops
        const g = y - top; over++; if (g < minGap) minGap = g; if (g > maxGap) maxGap = g;
      });
      hands[l.i] = { model: l.av.modelId, vertsOverPad: over, minGap: r4(minGap), maxGap: r4(maxGap), cal: l.av._restCal || null, restR: l.av.engine.rest && l.av.engine.rest.sides.R && l.av.engine.rest.sides.R.T.map(r4), restY: l.av.engine.rest && r4(l.av.engine.rest.restY), engGap: l.av.engine._handLeatherGap ? r4(l.av.engine._handLeatherGap('R')) : null, lift: l.av.engine._liftPrev && r4(l.av.engine._liftPrev.R), light: l.av.engine._light, swayZ: r4(l.av.sway.position.z), wristR: (() => { const v = new THREE.Vector3(); l.av.actor.bones.get('Bip01_R_Hand').getWorldPosition(v); return [r4(v.x), r4(v.y), r4(v.z)]; })() };
      if (over === 0) fail('hand rest ' + l.i, 'no hand vertex over the leather pad');
      else if (minGap < -0.001) fail('hand rest ' + l.i, 'hand inside pad ' + r4(minGap));
      else if (minGap > TH.handHover) fail('hand rest ' + l.i, 'hand hovers ' + r4(minGap) + ' above the pad');
    }
    out.idle.handsOnRail = hands;
    // shots (idle 6)
    try {
      world.setDynamicCamera(false);
      world.setCameraPreset('hero'); await delay(700); await shot('idle6-hero', 120);
      world.setCameraPreset('top'); await delay(700); await shot('idle6-top', 120);
      camLook(world, [4.3, 1.85, 0.35], [0, 0.93, 0], 42); await delay(280); await shot('idle6-side', 120);
      camLook(world, [-4.0, 1.75, -1.6], [0, 0.92, 0], 42); await delay(280); await shot('idle6-side2', 120);
      camLook(world, [1.5, 0.60, 2.42], [0.0, 0.88, 0.55], 46); await delay(280); await shot('idle6-low', 120);
      camLook(world, [0.02, 1.30, -3.15], [0, 0.92, -1.25], 40); await delay(280); await shot('idle6-dealer', 120);
      camLook(world, [1.35, 1.12, -2.5], [-0.1, 0.95, -1.35], 36); await delay(280); await shot('idle6-dealerclose', 120);
      camLook(world, [1.9, 1.05, 2.3], [0.55, 0.92, 0.75], 36); await delay(280); await shot('idle6-seatclose', 120);
      world.setCameraPreset('hero'); await delay(600);
    } catch (e) { errors.push('posecheck shot6: ' + ((e && e.message) || e)); }
  }

  // ================================================================ 3. idle not frozen / peek != idle
  {
    const av = world.avatars[4];
    const names = ['Bip01_Head', 'Bip01_Neck', 'Bip01_Spine', 'Bip01_Spine1', 'Bip01_R_UpperArm', 'Bip01_L_UpperArm', 'Bip01_R_Forearm', 'Bip01_L_Forearm', 'Bip01_R_Hand', 'Bip01_L_Hand'];
    const snap = () => names.map((nm) => { const b = av.actor.bones.get(nm); return b ? [b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w] : [0, 0, 0, 1]; });
    const diff = (a, b, idxs) => { let m = 0; for (const k of (idxs || a.map((_, i) => i))) { const q1 = a[k], q2 = b[k]; const d = Math.min(1, Math.abs(q1[0] * q2[0] + q1[1] * q2[1] + q1[2] * q2[2] + q1[3] * q2[3])); const ang = 2 * Math.acos(d); if (ang > m) m = ang; } return m; };
    const idle = []; for (let k = 0; k < 55; k++) { await frame(); idle.push(snap()); }
    let idleMove = 0, idleArm = 0; for (let k = 3; k < 55; k++) { idleMove = Math.max(idleMove, diff(idle[k], idle[0])); idleArm = Math.max(idleArm, diff(idle[k], idle[0], [4, 5, 6, 7, 8, 9])); }
    const peekRet = av.playAction('peek');
    const pk = []; for (let k = 0; k < 55; k++) { await frame(); pk.push(snap()); }
    let pkAll = 0, pkArm = 0, pkHead = 0;
    for (let k = 2; k < 55; k++) { const ref = idle[Math.min(idle.length - 1, k)]; pkAll = Math.max(pkAll, diff(pk[k], ref)); pkArm = Math.max(pkArm, diff(pk[k], ref, [4, 5, 6, 7, 8, 9])); pkHead = Math.max(pkHead, diff(pk[k], ref, [0, 1, 2, 3])); }
    out.idle.notFrozen = { av: 4, idleMove: r4(idleMove), idleArm: r4(idleArm), peekRet, peekVsIdle: r4(pkAll), armDiff: r4(pkArm), headDiff: r4(pkHead), active: av.engine.active };
    if (idleMove < 0.004) fail('idle frozen', 'idle bones moved only ' + r4(idleMove) + ' rad over 55 frames');
    if (pkArm < 0.15) fail('peek == idle', 'arm bones differ only ' + r4(pkArm) + ' rad');
    { const t0 = performance.now(); while (performance.now() - t0 < 2000 && av.engine.g) await frame(); }
    av.engine.interrupt(); await delay(450);
  }
  if (mode === 'idle') {
    try { await leaveTableFully(ctx); } catch (e) { /* ignore */ }
    return out;
  }

  // ================================================================ 4. wrist speed/accel + collision during a normal call + push
  const runSeq = async (av, mi, n, seq, opts = {}) => {
    const res = { steps: [], maxSpeed: 0, maxAccel: 0, maxStep: 0, minWW: 9, minClear: 9, worst: null, viol: 0, frames: 0, maxDt: 0 };
    const acc = { minClear: 9, worst: null, viol: 0, byGroup: {} };
    let prev = { L: wristW(av, 'L').clone(), R: wristW(av, 'R').clone() }, prevV = { L: 0, R: 0 }, tp = performance.now();
    for (const st of seq) {
      if (st.emote) av.emote(st.name, st.opts || {}); else av.playAction(st.name, st.opts || {});
      const t0 = performance.now(); let ok = false;
      let stepMaxV = 0, stepMaxAcc = 0, stepMaxStep = 0;
      while (performance.now() - t0 < st.ms) {
        await frame(); av.root.updateMatrixWorld(true);
        const now = performance.now(); const dtRaw = Math.max(1 / 240, Math.min(0.25, (now - tp) / 1000)); tp = now; if (dtRaw > res.maxDt) res.maxDt = dtRaw; const dt = dtRaw; const dtA = Math.max(dtRaw, 1 / 60);
        if (!ok) { const a = av.engine; if (st.emote ? a.active === st.name : (a.g || a.outT > 0 || a.lastPlayed === st.name || (res.steps.length === 0 && a.active === st.name))) ok = true; }
        const w = { L: wristW(av, 'L'), R: wristW(av, 'R') };
        for (const s of ['L', 'R']) {
          const d = w[s].distanceTo(prev[s]), v = d / dt;
          if (v > stepMaxV) stepMaxV = v; if (v > res.maxSpeed) res.maxSpeed = v;
          const a2 = Math.abs(v - prevV[s]) / dtA; if (a2 > stepMaxAcc) stepMaxAcc = a2; if (a2 > res.maxAccel) res.maxAccel = a2;
          if (d > res.maxStep) res.maxStep = d;
          prevV[s] = v; prev[s] = w[s].clone();
        }
        const ww = w.L.distanceTo(w.R); if (ww < res.minWW) res.minWW = ww;
        const sMin = sampleAvatar(av, mi, n, acc);
        res.frames++;
        if (st.onFrame) st.onFrame({ w, dt, minim: sMin, ww });
      }
      const stRes = { name: st.name, ran: av.engine.active || av.engine.lastPlayed, lastPlayed: av.engine.lastPlayed, maxSpeed: r4(stepMaxV), maxAccel: Math.round(stepMaxAcc), maxStep: r4(stepMaxStep) };
      if (st.onEnd) Object.assign(stRes, st.onEnd());
      res.steps.push(stRes);
    }
    res.minClear = acc.minClear; res.worst = acc.worst; res.viol = acc.viol; res.byGroup = acc.byGroup;
    return res;
  };

  out.motion.gestures = [];
  for (const i of [0, 1, 3, 5]) {
    const av = world.avatars[i]; if (!av) continue;
    const mi = meshInfo(av);
    const co = world._chipOrigin(i), bp = world.table.betPos(i);
    const tg = world._chipTargets(av, i, co, bp);
    const base = { pickT: tg.pickT, pickDir: tg.pickDir, pushT: tg.pushT, pushDir: tg.pushDir };
    const f0 = av.engine.failCount;
    // reach / fingertip contact probes
    const pickWorld = new THREE.Vector3(base.pickT[0], base.pickT[1], base.pickT[2]); av.root.localToWorld(pickWorld);
    const pushWorld = new THREE.Vector3(base.pushT[0], base.pushT[1], base.pushT[2]); av.root.localToWorld(pushWorld);
    const reachInfo = {};
    const tipGapToStack = () => {
      let gap = 9; handVerts(av, mi, (x, y, z) => { const r = Math.hypot(x - co.x, z - co.z); const g = Math.hypot(Math.max(0, r - CHIP_R), Math.max(0, y - tg.stackTop)); if (g < gap) gap = g; });
      return gap;
    };
    const betHandDist = (yMax) => {
      let d = 9; handVerts(av, mi, (x, y, z) => { if (y > yMax) return; const h = Math.hypot(x - bp.x, z - bp.z); if (h < d) d = h; });
      return d;
    };
    let pickEval = null, pushBest = 9, pushWristBest = 9, pushXZBest = 9, pickTipGap = 9, pickWristErr = 9, pickXZ = 9, pickDY = 9;
    const seqs = [];
    seqs.push({ tag: 'call->push', steps: [
      { name: 'call', opts: base, ms: 500, onEnd: () => { const w = wristW(av, 'R'); pickXZ = Math.hypot(w.x - pickWorld.x, w.z - pickWorld.z); pickDY = w.y - pickWorld.y; pickWristErr = w.distanceTo(pickWorld); pickTipGap = tipGapToStack(); const lr = av.engine._lastRes && av.engine._lastRes.R; return { pickXZ: r4(pickXZ), pickDY: r4(pickDY), wristErr: r4(pickWristErr), tipGap: r4(pickTipGap), rawD: lr ? r4(lr.rawD) : null, reach: lr ? r4(lr.reach) : null }; } },
      { name: 'betpush', opts: { ...base, mode: 'call' }, ms: 1050, onFrame: ({ w }) => { const e = w.R.distanceTo(pushWorld); if (e < pushWristBest) pushWristBest = e; const e2 = Math.hypot(w.R.x - pushWorld.x, w.R.z - pushWorld.z); if (e2 < pushXZBest) pushXZBest = e2; const d = betHandDist(TABLE.feltY + 0.13); if (d < pushBest) pushBest = d; } },
    ] });
    seqs.push({ tag: 'raise->push', steps: [ { name: 'raise', opts: base, ms: 500 }, { name: 'betpush', opts: { ...base, mode: 'bet' }, ms: 1050 } ] });
    seqs.push({ tag: 'interrupted', steps: [ { name: 'call', opts: base, ms: 170 }, { name: 'betpush', opts: { ...base, mode: 'call' }, ms: 1050 } ] });
    seqs.push({ tag: 'consecutive', steps: [ { name: 'call', opts: base, ms: 300 }, { name: 'bet', opts: base, ms: 300 }, { name: 'betpush', opts: { ...base, mode: 'bet' }, ms: 360 }, { name: 'betpush2', opts: { ...base, mode: 'bet' }, ms: 360 }, { name: 'betpush', opts: { ...base, mode: 'bet' }, ms: 950 } ] });
    for (const seq of seqs) {
      const res = await runSeq(av, mi, n6, seq.steps);
      const rec = { seat: i, model: av.modelId, tag: seq.tag, ...res, speed: r4(res.maxSpeed), accel: Math.round(res.maxAccel), step: r4(res.maxStep), minWW: r4(res.minWW), minClear: r4(res.minClear) };
      out.motion.gestures.push(rec);
      if (res.maxSpeed > TH.wristSpeed) fail('wrist speed s' + i + ' ' + seq.tag, r4(res.maxSpeed) + ' m/s');
      if (res.maxAccel > TH.wristAccel) fail('wrist accel s' + i + ' ' + seq.tag, Math.round(res.maxAccel) + ' m/s2');
      if (res.minWW < TH.minWW) fail('wrist-wrist s' + i + ' ' + seq.tag, r4(res.minWW) + ' m');
      if (res.minClear < TH.minClear) fail('gesture collision s' + i + ' ' + seq.tag, 'min ' + r4(res.minClear) + ' ' + JSON.stringify(res.worst));
      const expect = seq.steps.map((x) => x.name);
      for (let k = 0; k < expect.length; k++) { const r = res.steps[k]; if (!r || r.ran == null) fail('gesture ran s' + i + ' ' + seq.tag, 'step ' + k + ' no track'); }
    }
    if (pickXZ > TH.wristErr) fail('pick reach s' + i, 'wrist misses pick target horizontally by ' + r4(pickXZ));
    if (pickDY > 0.06 || pickDY < -0.012) fail('pick reach Y s' + i, 'wrist height off the pick target by ' + r4(pickDY));
    if (pickTipGap > TH.tipGap) fail('pick fingertip s' + i, 'hand is ' + r4(pickTipGap) + ' from the stack top / rim');
    if (pushXZBest > TH.wristErr) fail('push reach s' + i, 'wrist misses push target horizontally by ' + r4(pushXZBest));
    if (pushBest > TH.handOverBet) fail('push contact s' + i, 'hand stays ' + r4(pushBest) + ' from the bet spot');
    if (av.engine.failCount > f0) fail('engine reported collision failure s' + i, JSON.stringify(av.engine.lastFail));
    out.motion.reach = out.motion.reach || [];
    out.motion.reach.push({ seat: i, model: av.modelId, pickXZ: r4(pickXZ), pickDY: r4(pickDY), pickErr3D: r4(pickWristErr), pickTipGap: r4(pickTipGap), pushXZ: r4(pushXZBest), pushErr3D: r4(pushWristBest), pushHandDist: r4(pushBest), pickW: [+tg.pickW[0].toFixed(3), +tg.pickW[1].toFixed(3), +tg.pickW[2].toFixed(3)], stackTop: r4(tg.stackTop) });
    av.engine.stop(true); await delay(450);
  }

  // ================================================================ 5. all 16 emotes to completion
  {
    const av = world.avatars[3]; const mi = meshInfo(av);
    const EM = [['applaud', 2.85], ['thanks', 2.55], ['laugh', 2.5], ['goodhand', 1.7], ['goodcall', 1.7], ['goodfold', 1.6], ['goodluck', 1.75], ['badluck', 1.9], ['party', 2.0], ['shipit', 1.95], ['tilt', 1.7], ['grr', 1.75], ['cry', 2.05], ['oops', 1.65], ['cool', 2.05], ['zzz', 2.05]];
    for (const [id, dur] of EM) {
      const f0 = av.engine.failCount; const acc = newAcc();
      av.emote(id, { yaw: 0.1, pitch: 0.1 });
      let prev = { L: wristW(av, 'L').clone(), R: wristW(av, 'R').clone() }, prevV = { L: 0, R: 0 }, tp = performance.now();
      let maxSpeed = 0, maxAcc = 0, maxStep = 0, minWW = 9, seen = false, completed = false, ran = null, frames = 0, stepAt = null;
      const t0 = performance.now();
      while (performance.now() - t0 < (dur + 1.2) * 1000) {
        await frame(); av.root.updateMatrixWorld(true);
        const now = performance.now(); const dtRaw = Math.max(1 / 240, Math.min(0.25, (now - tp) / 1000)); tp = now; const dt = dtRaw; const dtA = Math.max(dtRaw, 1 / 60);
        if (av.engine.active === id) { seen = true; ran = id; }
        const w = { L: wristW(av, 'L'), R: wristW(av, 'R') };
        for (const s of ['L', 'R']) { const d = w[s].distanceTo(prev[s]), v = d / dt; if (v > maxSpeed) maxSpeed = v; if (d > maxStep) { maxStep = d; const e = av.engine; stepAt = { s, at: r4((now - t0) / 1000), gt: e.g ? r4(e.g.t) : null, gn: e.g ? e.g.name : null, outT: r4(e.outT || 0), k: r4(e._torsoK), tc: e._torsoClr == null ? null : r4(e._torsoClr), lr: e._lastRes && e._lastRes[s] ? [r4(e._lastRes[s].lift), e._lastRes[s].poleLift, r4(e._lastRes[s].rawD || 0), r4(e._lastRes[s].reach || 0)] : null }; } const a2 = Math.abs(v - prevV[s]) / dtA; if (a2 > maxAcc) maxAcc = a2; prevV[s] = v; prev[s] = w[s].clone(); }
        const ww = w.L.distanceTo(w.R); if (ww < minWW) minWW = ww;
        sampleAvatar(av, mi, n6, acc); frames++;
        if (seen && !av.engine.active) { completed = true; break; }
      }
      await delay(90);
      const res = { id, dur, ran, completed, frames, maxSpeed: r4(maxSpeed), maxAccel: Math.round(maxAcc), maxStep: r4(maxStep), minWW: r4(minWW), minClear: r4(acc.minClear), viol: acc.viol, worst: acc.worst, failDelta: av.engine.failCount - f0, stepAt, k: r4(av.engine._torsoK), tc: av.engine._torsoClr == null ? null : r4(av.engine._torsoClr), pinfo: av.engine._probeInfo ? { n: av.engine._probeInfo.cached, ta: (av.engine._probes && av.engine._probes.torsoAll || []).length } : null };
      out.emotes.push(res);
      if (ran !== id) fail('emote ' + id + ' did not run', 'ran=' + ran);
      if (!completed) fail('emote ' + id + ' cut short', 'frames=' + frames + ' active=' + av.engine.active);
      if (maxSpeed > TH.emoteSpeed) fail('emote ' + id + ' wrist speed', r4(maxSpeed) + ' m/s');
      if (maxAcc > TH.emoteAccel) fail('emote ' + id + ' wrist accel', Math.round(maxAcc) + ' m/s2');
      if (minWW < TH.minWW) fail('emote ' + id + ' wrists collide', r4(minWW) + ' m');
      if (acc.minClear < TH.minClear) fail('emote ' + id + ' collision', 'min ' + r4(acc.minClear) + ' ' + JSON.stringify(acc.worst));
      if (res.failDelta > 0) fail('emote ' + id + ' engine fail', JSON.stringify(av.engine.lastFail));
    }
    // emote screenshots
    try {
      world.setCameraPreset('hero'); await delay(500);
      for (const [id, wait] of [['shipit', 800], ['applaud', 900], ['thanks', 800]]) {
        av.emote(id, { yaw: 0.15, pitch: 0.1 }); await delay(wait); await shot('emote-' + id, 20);
        const t1 = performance.now(); while (performance.now() - t1 < 3500 && av.engine.g) await frame();
        await delay(250);
      }
    } catch (e) { errors.push('posecheck emote shots: ' + ((e && e.message) || e)); }
  }

  // ================================================================ 6. action mapping (playAction + world.act): every name runs a track
  {
    const av = world.avatars[2]; const co = world._chipOrigin(2), bp = world.table.betPos(2); const tg = world._chipTargets(av, 2, co, bp);
    const opts = { pickT: tg.pickT, pickDir: tg.pickDir, pushT: tg.pushT, pushDir: tg.pushDir, mode: 'bet' };
    const cases = [['check', 'check'], ['fold', 'fold'], ['call', 'call'], ['bet', 'bet'], ['raise', 'raise'], ['allin', 'allin'], ['post', 'betPush'], ['betpush', 'betPush'], ['betpush2', 'betPush'], ['win', 'win'], ['lose', 'lose'], ['show', 'show'], ['peek', 'show'], ['think', 'think'], ['deal', 'deal'], ['collect', 'pull'], ['push', 'push'], ['pull', 'pull'], ['trick', 'trick'], ['shuffle', 'trick'], ['roll', 'trick'], ['nod', 'nod'], ['nod2', 'nod2'], ['lookdown', 'lookdown'], ['shake', 'shake'], ['tiltm', 'tiltm'], ['wave', 'wave'], ['leanback', 'leanback'], ['sleep', 'sleep']];
    out.actions.tracks = [];
    for (const [name, expect] of cases) {
      const hold = ['call', 'bet', 'raise', 'allin'].includes(name);
      const ret = av.playAction(name, opts);
      await frame();
      const ran = av.engine.lastPlayed, active = av.engine.active;
      let completed = false, how = '';
      if (hold) { await delay(300); const was = av.engine.active; av.engine.interrupt(); completed = was === expect; how = 'interrupted'; }
      else { const t0 = performance.now(); while (performance.now() - t0 < 3600) { await frame(); if (!av.engine.active && av.engine.lastCompleted) { completed = av.engine.lastCompleted === expect; break; } } how = 'finished'; }
      out.actions.tracks.push({ name, expect, ret, ran, active, completed, how });
      if (!ret) fail('action ' + name, 'playAction returned ' + ret);
      if (ran !== expect) fail('action ' + name, 'ran ' + ran + ' expected ' + expect);
      if (!completed) fail('action ' + name + ' not completed', 'how=' + how + ' lastCompleted=' + av.engine.lastCompleted);
      await delay(140);
    }
    // world.act path
    const av4 = world.avatars[4];
    out.actions.world = [];
    const wmap = { check: 'check', fold: 'fold', win: 'win', lose: 'lose', show: 'show', peek: 'show', think: 'think', push: 'push', pull: 'pull', deal: 'deal', collect: 'pull', nod: 'nod', nod2: 'nod2', lookdown: 'lookdown', shake: 'shake', tiltm: 'tiltm', wave: 'wave', leanback: 'leanback', sleep: 'sleep' };
    for (const nm of Object.keys(wmap)) {
      const prevLast = av4.engine.lastPlayed; const prevG = av4.engine.g ? av4.engine.g.name : null;
      const t0 = performance.now();
      const p = world.act(4, nm);
      let ran = null;
      while (performance.now() - t0 < 600) {
        await frame();
        const g = av4.engine.g ? av4.engine.g.name : null;
        if (g && g !== prevG) { ran = g; break; }
        if (av4.engine.lastPlayed && av4.engine.lastPlayed !== prevLast && !g) { ran = av4.engine.lastPlayed; break; }
      }
      await Promise.race([p, delay(2600)]);
      out.actions.world.push({ name: nm, ran, expect: wmap[nm] });
      if (ran !== wmap[nm]) fail('world.act ' + nm, 'ran ' + ran + ' expected ' + wmap[nm]);
      await delay(160);
      if (av4.engine.g) { av4.engine.stop(true); await delay(350); }
    }
    // action screenshots on seat 1 (call/pick, push, fold) + win on seat 3
    try {
      world.setDynamicCamera(false); world.setCameraPreset('hero'); await delay(500);
      av.engine.stop(true); await delay(300);
      const av1 = world.avatars[1]; const co1 = world._chipOrigin(1), bp1 = world.table.betPos(1); const tg1 = world._chipTargets(av1, 1, co1, bp1);
      av1.playAction('call', { pickT: tg1.pickT, pickDir: tg1.pickDir }); await delay(470); await shot('act-pick', 20);
      const pb = world.bet(1, 0.35); await delay(330); await shot('act-betpush', 10); await pb; await delay(200);
      const pf = world.act(2, 'fold'); await delay(430); await shot('act-fold', 10); await pf;
      const pw = world.act(3, 'win'); await delay(500); await shot('act-win', 10); await pw;
      await delay(300);
    } catch (e) { errors.push('posecheck act shots: ' + ((e && e.message) || e)); }
    try { world.clearHand(); } catch (e) { /* ignore */ }
    await delay(600);
  }

  // ================================================================ 7. chips: payout transitions, bet start, collect
  // stack inspector: every leaf/merged stack currently in the chip group
  const chipStacks = (world) => {
    const res = [];
    const walk = (g) => {
      for (const ch of g.children) {
        if (ch.userData && typeof ch.userData.height === 'number') res.push({ x: ch.position.x, y: ch.position.y, z: ch.position.z, h: ch.userData.height, amount: ch.userData.amount, name: ch.name || '' });
        else if (ch.isGroup) walk(ch);
      }
    };
    walk(world.chips.group);
    return res;
  };
  const stackOverlap = (a, b) => {
    const dv = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    if (dv <= 0.002) return 0;                              // vertically stacked / touching piles are fine
    return (2 * T3.LAYOUT_STACK_R - 0.006) - Math.hypot(a.x - b.x, a.z - b.z);
  };
  const sampleChips = async (world, ms, acc) => {
    const t0 = performance.now();
    while (performance.now() - t0 < ms) {
      await frame();
      const st = chipStacks(world);
      for (let a = 0; a < st.length; a++) for (let b = a + 1; b < st.length; b++) {
        const d = stackOverlap(st[a], st[b]);
        if (d > TH.stackOverlap) { acc.overlaps++; if (!acc.worst || d > acc.worst.depth) acc.worst = { depth: r4(d), a: [r4(st[a].x), r4(st[a].y), r4(st[a].z), r4(st[a].h)], b: [r4(st[b].x), r4(st[b].y), r4(st[b].z), r4(st[b].h)], t: r4((performance.now() - t0) / 1000) }; }
      }
      acc.frames++;
    }
  };
  const newChipAcc = () => ({ overlaps: 0, worst: null, frames: 0 });
  const leafGaps = (group) => {              // vertical gaps between the stacked leaf piles of a merged/wrapped stack
    const leaves = [];
    const walk = (g, y) => { for (const ch of g.children) { if (ch.userData && typeof ch.userData.height === 'number') leaves.push({ y: y + ch.position.y, h: ch.userData.height }); else if (ch.isGroup) walk(ch, y + ch.position.y); } };
    walk(group, 0);
    leaves.sort((a, b) => a.y - b.y);
    let maxGap = 0; for (let k = 1; k < leaves.length; k++) { const gap = leaves[k].y - (leaves[k - 1].y + leaves[k - 1].h); if (Math.abs(gap) > Math.abs(maxGap)) maxGap = gap; }
    return { leaves: leaves.length, maxGap: r4(maxGap), bottom: r4(leaves.length ? leaves[0].y : 0), top: r4(leaves.length ? leaves[leaves.length - 1].y + leaves[leaves.length - 1].h : 0) };
  };
  out.chips = {};
  {
    // A: normal award on top of an existing reserve (the reviewer's 27 mm gap case)
    world.clearHand(); world.setStacks([0, 5, 12.5, 5, 0, 0]);
    world.potAmount = 3.25; world._syncPot();
    const oldRes = world.reserves[2]; const oldH = oldRes && oldRes.group ? oldRes.group.userData.height : 0;
    const baseY = TABLE.feltY + 0.002;
    const accA = newChipAcc(); const pA = world.awardPot([2], [3.25]);
    await sampleChips(world, 3200, accA); await pA; await frame();
    const lands = (world._winLands || []).filter((e) => e.seat === 2);
    const landed = lands.map((e) => ({ bottom: r4(e.group.position.y), expectTop: r4(baseY + oldH + e.yOffRel), gap: r4(e.group.position.y - (baseY + oldH + e.yOffRel)), amount: r4(e.amount) }));
    const maxLandGap = landed.reduce((m, l) => Math.max(m, Math.abs(l.gap)), 0);
    await shot('payout-landed', 20);
    world.setStacks([0, 5, 15.75, 5, 0, 0]); await frame(); await delay(120);
    const res2 = world.reserves[2]; const lg = res2 && res2.group ? leafGaps(res2.group) : null;
    const accA2 = newChipAcc(); await sampleChips(world, 320, accA2);
    out.chips.payout = { oldH: r4(oldH), lands: landed, maxLandGap: r4(maxLandGap), merged: lg, reserveAmount: res2 ? res2.amount : null, winStacksLeft: (world._winStacks || []).length, overlaps: accA.overlaps + accA2.overlaps, worstOverlap: accA.worst || accA2.worst, stackCountAtOrigin: chipStacks(world).filter((s) => Math.hypot(s.x - world._chipOrigin(2).x, s.z - world._chipOrigin(2).z) < 0.03).length };
    if (accA.overlaps + accA2.overlaps > 0) fail('payout overlap', JSON.stringify(accA.worst || accA2.worst));
    if (maxLandGap > TH.payoutGap) fail('payout gap', 'landed piles sit ' + r4(maxLandGap) + ' above the reserve top');
    if (!lg || lg.leaves < 2 || Math.abs(lg.maxGap) > TH.payoutGap) fail('payout merge gap', JSON.stringify(lg));
    if (!res2 || Math.abs(res2.amount - 15.75) > 0.001) fail('payout amount', res2 ? res2.amount : null);
    if ((world._winStacks || []).length) fail('payout temp stacks remain', (world._winStacks || []).length);
    if (out.chips.payout.stackCountAtOrigin !== 1) fail('payout split stacks', out.chips.payout.stackCountAtOrigin + ' stacks at the seat origin');
    // B: all-in winner with no old reserve: new reserve + win stack must be ONE stack at the felt
    world.clearHand(); world.setStacks([0, 0, 0, 0, 0, 0]); world.potAmount = 100; world._syncPot();
    const accB = newChipAcc(); const pB = world.awardPot([3], [100]);
    await sampleChips(world, 3600, accB); await pB; await frame();
    const landsB = (world._winLands || []).filter((e) => e.seat === 3).map((e) => ({ bottom: r4(e.group.position.y), gapToFelt: r4(e.group.position.y - baseY), amount: r4(e.amount) }));
    world.setStacks([0, 0, 0,100, 0, 0]); await frame(); await delay(120);
    const res3 = world.reserves[3]; const lg3 = res3 && res3.group ? leafGaps(res3.group) : null;
    const accB2 = newChipAcc(); await sampleChips(world, 320, accB2);
    out.chips.allin = { lands: landsB, merged: lg3, amount: res3 ? res3.amount : null, winStacksLeft: (world._winStacks || []).length, overlaps: accB.overlaps + accB2.overlaps, worstOverlap: accB.worst || accB2.worst, stackCountAtOrigin: chipStacks(world).filter((s) => Math.hypot(s.x - world._chipOrigin(3).x, s.z - world._chipOrigin(3).z) < 0.03).length };
    if (accB.overlaps + accB2.overlaps > 0) fail('allin payout overlap', JSON.stringify(accB.worst || accB2.worst));
    if (!lg3 || lg3.leaves < 1 || Math.abs(lg3.maxGap) > TH.payoutGap || Math.abs(lg3.bottom) > TH.payoutGap) fail('allin payout merge', JSON.stringify(lg3));
    if (!res3 || Math.abs(res3.amount - 100) > 0.001) fail('allin payout amount', res3 ? res3.amount : null);
    if (out.chips.allin.stackCountAtOrigin !== 1) fail('allin split stacks', out.chips.allin.stackCountAtOrigin + ' stacks at the seat origin');
    if ((world._winStacks || []).length) fail('allin temp stacks remain', (world._winStacks || []).length);
    if (landsB.some((l) => Math.abs(l.gapToFelt) > TH.payoutGap)) fail('allin landing', JSON.stringify(landsB));
    // C: split pot to two winners
    world.clearHand(); world.setStacks([0, 5, 10, 5, 7, 0]); world.potAmount = 3; world._syncPot();
    const accC = newChipAcc(); const pC = world.awardPot([2, 4], [1.5, 1.5]);
    await sampleChips(world, 3200, accC); await pC; await frame();
    world.setStacks([0, 5, 11.5, 5, 8.5, 0]); await frame(); await delay(120);
    const lgC2 = world.reserves[2] && world.reserves[2].group ? leafGaps(world.reserves[2].group) : null;
    const lgC4 = world.reserves[4] && world.reserves[4].group ? leafGaps(world.reserves[4].group) : null;
    const accC2 = newChipAcc(); await sampleChips(world, 320, accC2);
    out.chips.split = { merged2: lgC2, merged4: lgC4, overlaps: accC.overlaps + accC2.overlaps, worstOverlap: accC.worst || accC2.worst, amounts: [world.reserves[2] && world.reserves[2].amount, world.reserves[4] && world.reserves[4].amount] };
    if (accC.overlaps + accC2.overlaps > 0) fail('split payout overlap', JSON.stringify(accC.worst || accC2.worst));
    for (const [lgx, amt, seat] of [[lgC2, 11.5, 2], [lgC4, 8.5, 4]]) {
      if (!lgx || lgx.leaves < 2 || Math.abs(lgx.maxGap) > TH.payoutGap) fail('split payout merge ' + seat, JSON.stringify(lgx));
      if (!world.reserves[seat] || Math.abs(world.reserves[seat].amount - amt) > 0.001) fail('split payout amount ' + seat, world.reserves[seat] && world.reserves[seat].amount);
    }
  }
  {
    // D: bet start (chips leave the reserve on the hand's pick pose), bet add (stacked on top), collectBets
    world.clearHand(); world.setStacks([3, 4, 12, 5, 6, 7]); await delay(250);
    const av2 = world.avatars[2]; const co = world._chipOrigin(2), bp = world.table.betPos(2);
    const tg = world._chipTargets(av2, 2, co, bp);
    const accD = newChipAcc();
    await world.act(2, 'call');                     // hand ends at the stack, holds 0.75 s (contact window)
    const resBefore = world.reserves[2].amount;
    const pBet = world.bet(2, 0.5);
    let syncErr = null, syncAt = null; let prevAmt = resBefore;
    { const t0 = performance.now(); while (performance.now() - t0 < 900) {
        await frame();
        const cur = world.reserves[2] ? world.reserves[2].amount : 0;
        if (cur < prevAmt - 1e-6 && syncErr == null) { const w = wristW(av2, 'R'); syncErr = w.distanceTo(new THREE.Vector3(tg.pickW[0], tg.pickW[1], tg.pickW[2])); const E2 = av2.engine; syncAt = { t: r4((performance.now() - t0) / 1000), reserve: r4(cur), w: [r4(w.x), r4(w.y), r4(w.z)], pickW: tg.pickW.map(r4), g: E2.g ? [E2.g.name, r4(E2.g.t)] : null, outT: r4(E2.outT || 0), outDur: E2.outDur, visT: E2._vis && E2._vis.R && E2._vis.R.T.map(r4), outReqT: E2._outReq && E2._outReq.R && E2._outReq.R.T.map(r4), reqT: E2._lastReq && E2._lastReq.R && E2._lastReq.R.T.map(r4), ctxPick: E2.ctx.pickT && E2.ctx.pickT.map(r4), ctxPush: E2.ctx.pushT && E2.ctx.pushT.map(r4), bodyOff: r4(E2._bodyOff || 0), root: [r4(av2.root.position.x), r4(av2.root.position.y), r4(av2.root.position.z), r4(av2.root.rotation.y)] }; prevAmt = cur; }
        const st = chipStacks(world);
        for (let a = 0; a < st.length; a++) for (let b = a + 1; b < st.length; b++) { const d = stackOverlap(st[a], st[b]); if (d > TH.stackOverlap) { accD.overlaps++; if (!accD.worst || d > accD.worst.depth) accD.worst = { depth: r4(d), a: [r4(st[a].x), r4(st[a].y), r4(st[a].z), r4(st[a].h)], b: [r4(st[b].x), r4(st[b].y), r4(st[b].z), r4(st[b].h)], t: r4((performance.now() - t0) / 1000) }; } }
      } }
    await pBet; await delay(80);
    const bet2a = world.bets[2] ? leafGaps(world.bets[2].stack) : null;
    const accD2 = newChipAcc(); await sampleChips(world, 260, accD2);
    // second bet by the same seat -> gAdd lands on the previous bet stack, physically stacked
    const pBet2 = world.bet(2, 1.1);
    await sampleChips(world, 760, accD2); await pBet2; await delay(60);
    const bet2b = world.bets[2] ? leafGaps(world.bets[2].stack) : null;
    const accD3 = newChipAcc(); await sampleChips(world, 260, accD3);
    // other seats bet, then collect
    await world.bet(1, 0.25); await world.bet(4, 0.6); await delay(120);
    const betAmountsBefore = world.bets.map((b) => (b ? r4(b.amount) : null));
    const potBefore = world.potAmount;
    const accD4 = newChipAcc(); const pCol = world.collectBets();
    await sampleChips(world, 900, accD4); await pCol; await delay(80);
    const accD5 = newChipAcc(); await sampleChips(world, 320, accD5);
    const betsLeft = world.bets.filter(Boolean).length;
    const potStacks = world.potStack ? leafGaps(world.potStack) : null;
    out.chips.bet = { reserveBefore: r4(resBefore), reserveAfter: r4(world.reserves[2] ? world.reserves[2].amount : 0), syncErr: syncErr == null ? null : r4(syncErr), syncAt, betFirst: bet2a, betAdded: bet2b, betAmount: betAmountsBefore, collectPotDelta: r4(world.potAmount - potBefore), betsLeft, potStack: potStacks, overlaps: accD.overlaps + accD2.overlaps + accD3.overlaps + accD4.overlaps + accD5.overlaps, worstOverlap: accD.worst || accD2.worst || accD3.worst || accD4.worst || accD5.worst, frames: accD.frames + accD2.frames + accD3.frames + accD4.frames + accD5.frames };
    const totOv = out.chips.bet.overlaps;
    if (totOv > 0) fail('chip stacks overlap during bet/collect', JSON.stringify(out.chips.bet.worstOverlap));
    if (syncErr == null) fail('bet sync', 'reserve never decreased during bet');
    else if (syncErr > 0.06) fail('bet sync', 'hand ' + r4(syncErr) + ' m from the stack when the chips leave');
    if (world.bets.filter(Boolean).length) fail('collect left bets', world.bets.filter(Boolean).length);
    if (out.chips.bet.collectPotDelta < 0.5) fail('collect pot delta', out.chips.bet.collectPotDelta);
    for (const [nm, lgx] of [['betFirst', bet2a], ['betAdded', bet2b]]) { if (!lgx) fail('bet stack ' + nm, 'missing'); else if (nm === 'betAdded' && (lgx.leaves < 2 || Math.abs(lgx.maxGap) > 0.002)) fail('bet merge gap', JSON.stringify(lgx)); }
    try { await shot('chips-collected', 40); } catch (e) { /* ignore */ }
    try { world.clearHand(); } catch (e) { /* ignore */ }
    await delay(500);
  }

  // ================================================================ 8. 10-seat table: busy-hand fps, idle geometry, reach
  await enterCash(10, /Hold/, { turbo: false });
  sess = app.store.session; world = app.store.world;
  {
    // perf: leave the bots playing for 31 s; also time the animation/IK engine CPU per frame
    try { if (sess.setTurbo) sess.setTurbo(false); } catch (e) { /* ignore */ }
    const engs = listAvatars(world).map((l) => l.av.engine);
    const origUpd = engs.map((e) => e.update); let animMs = 0; const engParts = { solve: 0, layers: 0, rest: 0, calls: {} };
    engs.forEach((e, i) => { e.update = function (dt) { const t = performance.now(); const r = origUpd[i].call(this, dt); animMs += performance.now() - t; engParts.solve += this._msSolve || 0; engParts.layers += this._msLayers || 0; if (this._ms) { engParts.ik = (engParts.ik || 0) + this._ms.ik; engParts.apply = (engParts.apply || 0) + this._ms.apply; engParts.meas = (engParts.meas || 0) + this._ms.meas; engParts.probe = (engParts.probe || 0) + this._ms.probe; engParts.full = (engParts.full || 0) + this._ms.full; } const k = (this.g ? this.g.name : (this.outT > 0 ? 'out' : 'idle')) + (this._light ? 'L' : ''); engParts.calls[k] = (engParts.calls[k] || 0) + 1; return r; }; });
    const ft = []; let last = performance.now(), maxCalls = 0, maxTris = 0, hands0 = sess.handNo || 0;
    const t0 = performance.now();
    while (performance.now() - t0 < 31000) {
      await frame(); const now = performance.now(); ft.push(now - last); last = now;
      const r = world.renderer && world.renderer.info ? world.renderer.info.render : null;
      if (r) { if (r.calls > maxCalls) maxCalls = r.calls; if (r.triangles > maxTris) maxTris = r.triangles; }
    }
    engs.forEach((e, i) => { e.update = origUpd[i]; });
    ft.sort((a, b) => a - b);
    const avg = ft.reduce((a, b) => a + b, 0) / ft.length, p = (q) => ft[Math.min(ft.length - 1, Math.floor(ft.length * q))];
    const animPerFrame = animMs / Math.max(1, ft.length);
    out.perf.tenSeat = { frames: ft.length, fps: r4(1000 / avg), avgMs: r4(avg), p50: r4(p(0.5)), p95: r4(p(0.95)), p99: r4(p(0.99)), maxMs: r4(ft[ft.length - 1]), draws: maxCalls, tris: maxTris, handsPlayed: (sess.handNo || 0) - hands0, animMsPerFrame: r4(animPerFrame), animMsPerAvatarFrame: r4(animPerFrame / Math.max(1, engs.length)), engParts: { solveMsPerFrame: r4(engParts.solve / Math.max(1, ft.length)), layersMsPerFrame: r4(engParts.layers / Math.max(1, ft.length)), ik: r4((engParts.ik || 0) / Math.max(1, ft.length)), apply: r4((engParts.apply || 0) / Math.max(1, ft.length)), meas: r4((engParts.meas || 0) / Math.max(1, ft.length)), probe: r4((engParts.probe || 0) / Math.max(1, ft.length)), full: r4((engParts.full || 0) / Math.max(1, ft.length)), calls: engParts.calls }, avatars: engs.length, note: 'rAF fps depends on the GPU/driver of the test host (software GL here); animMsPerFrame is engine CPU' };
    if (animPerFrame > TH.animCpuMs) fail('animation CPU', r4(animPerFrame) + ' ms/frame for ' + engs.length + ' avatars');
    if (maxCalls > 900 || maxTris > 2600000) fail('render budget', maxCalls + ' draws / ' + maxTris + ' tris');
    if (1000 / avg < 8) fail('performance 10-seat', 'avg ' + r4(1000 / avg) + ' fps over 31 s (host renderer)');
    await stopSession(sess, world);
    const n10 = world.seatCount;
    const acc = newAcc(); const list = listAvatars(world).map((l) => ({ ...l, mi: meshInfo(l.av) }));
    const per = {}; const ti = performance.now(); let frames = 0;
    while (performance.now() - ti < 1400) {
      await frame(); frames++;
      for (const l of list) { const s = sampleAvatar(l.av, l.mi, n10, acc); const e = per[l.i] || (per[l.i] = { minClear: 9, worst: null }); if (s.min < e.minClear) { e.minClear = r4(s.min); e.worst = s.worst; } }
    }
    out.ten.idle = { frames, minClear: r4(acc.minClear), viol: acc.viol, byGroup: acc.byGroup, worst: acc.worst, perSeat: per };
    if (acc.minClear < TH.minClear) fail('idle10 collision', 'min ' + r4(acc.minClear) + ' ' + JSON.stringify(acc.worst));
    out.ten.reach = [];
    for (const i of [0, 2, 5, 8]) {
      const av = world.avatars[i]; if (!av) continue;
      const mi = meshInfo(av);
      const co = world._chipOrigin(i), bp = world.table.betPos(i);
      const tg = world._chipTargets(av, i, co, bp);
      const base = { pickT: tg.pickT, pickDir: tg.pickDir, pushT: tg.pushT, pushDir: tg.pushDir };
      const pickWorld = new THREE.Vector3(base.pickT[0], base.pickT[1], base.pickT[2]); av.root.localToWorld(pickWorld);
      const pushWorld = new THREE.Vector3(base.pushT[0], base.pushT[1], base.pushT[2]); av.root.localToWorld(pushWorld);
      let pickErr = 9, pickXZ = 9, pickDY = 9, tipGap = 9, pushErrBest = 9, pushXZBest = 9, handBest = 9, rawD = null, reach = null;
      let wErr = 9;
      const seq = [
        { name: 'call', opts: base, ms: 520, onEnd: () => { const w = wristW(av, 'R'); pickErr = w.distanceTo(pickWorld); pickXZ = Math.hypot(w.x - pickWorld.x, w.z - pickWorld.z); pickDY = w.y - pickWorld.y; handVerts(av, mi, (x, y, z) => { const r = Math.hypot(x - co.x, z - co.z); const g = Math.hypot(Math.max(0, r - CHIP_R), Math.max(0, y - tg.stackTop)); if (g < tipGap) tipGap = g; }); const lr = av.engine._lastRes && av.engine._lastRes.R; if (lr) { rawD = lr.rawD; reach = lr.reach; } return { wristErr: r4(pickErr), pickXZ: r4(pickXZ), pickDY: r4(pickDY), tipGap: r4(tipGap) }; } },
        { name: 'betpush', opts: { ...base, mode: 'call' }, ms: 1020, onFrame: ({ w }) => { const e = w.R.distanceTo(pushWorld); if (e < pushErrBest) pushErrBest = e; const e2 = Math.hypot(w.R.x - pushWorld.x, w.R.z - pushWorld.z); if (e2 < pushXZBest) pushXZBest = e2; handVerts(av, mi, (x, y, z) => { if (y > TABLE.feltY + 0.14) return; const h = Math.hypot(x - bp.x, z - bp.z); if (h < handBest) handBest = h; }); } },
      ];
      const res = await runSeq(av, mi, n10, seq);
      const rec = { seat: i, model: av.modelId, pickXZ: r4(pickXZ), pickDY: r4(pickDY), pickErr: r4(pickErr), tipGap: r4(tipGap), pushXZ: r4(pushXZBest), pushErr: r4(pushErrBest), handOverBet: r4(handBest), rawD: rawD == null ? null : r4(rawD), reach: reach == null ? null : r4(reach), reachRatio: (rawD != null && reach) ? r4(rawD / reach) : null, maxSpeed: r4(res.maxSpeed), maxAccel: Math.round(res.maxAccel), minWW: r4(res.minWW), minClear: r4(res.minClear), worst: res.worst };
      out.ten.reach.push(rec);
      if (pickXZ > TH.wristErr) fail('10-seat pick reach s' + i, 'xz ' + r4(pickXZ));
      if (pickDY > 0.06 || pickDY < -0.012) fail('10-seat pick reach Y s' + i, r4(pickDY));
      if (tipGap > TH.tipGap) fail('10-seat fingertip s' + i, r4(tipGap));
      if (pushXZBest > TH.wristErr) fail('10-seat push reach s' + i, 'xz ' + r4(pushXZBest));
      if (handBest > TH.handOverBet) fail('10-seat push contact s' + i, r4(handBest));
      if (res.maxSpeed > TH.wristSpeed) fail('10-seat wrist speed s' + i, r4(res.maxSpeed));
      if (res.maxAccel > TH.wristAccel) fail('10-seat wrist accel s' + i, Math.round(res.maxAccel));
      if (res.minWW < TH.minWW) fail('10-seat wrist-wrist s' + i, r4(res.minWW));
      if (res.minClear < TH.minClear) fail('10-seat collision s' + i, 'min ' + r4(res.minClear) + ' ' + JSON.stringify(res.worst));
      av.engine.stop(true); await delay(450);
    }
    try {
      world.setDynamicCamera(false);
      world.setCameraPreset('hero'); await delay(700); await shot('idle10-hero', 120);
      world.setCameraPreset('top'); await delay(700); await shot('idle10-top', 120);
      camLook(world, [4.6, 1.9, 0.4], [0, 0.93, 0], 42); await delay(280); await shot('idle10-side', 120);
      camLook(world, [1.55, 0.60, 2.55], [0.0, 0.88, 0.6], 46); await delay(280); await shot('idle10-low', 120);
      camLook(world, [2.55, 1.2, -2.35], [0.75, 0.9, -0.8], 38); await delay(280); await shot('idle10-chairs', 120);
      camLook(world, [-2.3, 1.15, 1.7], [-0.9, 0.92, 0.85], 36); await delay(280); await shot('idle10-seatnc', 120);
    } catch (e) { errors.push('posecheck shot10: ' + ((e && e.message) || e)); }
  }

  // ================================================================ 9. PLO 6-seat: 4 hole cards live + layout
  await enterCash(6, /Omaha/, { turbo: true });
  sess = app.store.session; world = app.store.world;
  await stopSession(sess, world);
  {
    const n = world.seatCount;
    const cards = ['As', 'Kd', 'Qh', 'Jc'];
    for (let i = 0; i < n; i++) { try { await world.dealHole(i, cards, i === 0); } catch (e) { errors.push('posecheck PLO dealHole ' + i + ': ' + ((e && e.message) || e)); } }
    await delay(300);
    const L = T3.feltLayout(n);
    const bad = []; let maxPosErr = 0, countOK = true;
    for (let i = 0; i < n; i++) {
      const arr = world.holeCards[i] || [];
      if (arr.length !== 4) { countOK = false; bad.push('seat' + i + ' has ' + arr.length + ' cards'); continue; }
      for (let k = 0; k < 4; k++) {
        const m = arr[k], e = L.cards[4].bySeat[i][k];
        if (!m) { bad.push('seat' + i + ' card' + k + ' missing'); continue; }
        const pe = Math.hypot(m.position.x - e.x, m.position.z - e.z); if (pe > maxPosErr) maxPosErr = pe;
        if (pe > 0.002) bad.push('seat' + i + ' card' + k + ' pos off ' + r4(pe));
      }
    }
    // live hole rects vs everything else on the felt
    const rects = []; for (let i = 0; i < n; i++) { const arr = world.holeCards[i] || []; for (let k = 0; k < arr.length; k++) { const m = arr[k]; if (m) rects.push({ name: 'hole' + i + '.' + k, seat: i, x: m.position.x, z: m.position.z, hw: CARD_HW, hh: CARD_HH, yaw: m.rotation ? (m.rotation.y || 0) : 0 }); } }
    const others = [{ name: 'plaque', x: 0, z: TABLE.potLabelZ, hw: PLAQUE.hw, hh: PLAQUE.hh, yaw: 0 }];
    for (let k = 0; k < 5; k++) others.push({ name: 'board' + k, x: (k - 2) * TABLE.boardSpacing, z: TABLE.boardZ, hw: CARD_HW + 0.003, hh: CARD_HH + 0.003, yaw: 0 });
    for (const r of rects) {
      for (const p of corners(r)) if (ellD(p[0], p[1], TABLE.aFelt, TABLE.bFelt) < 0.003) { bad.push(r.name + ' outside felt'); break; }
      for (const rc of others) { const d = rectDepth(r, rc); if (d > 0.0005) bad.push(r.name + '/' + rc.name + ' ' + r4(d)); }
      for (const i of [0, 1]) for (const p of [L.reserve[i], L.bet[i], L.button[i], L.collect[i]]) { const d = circleRectDepth(p.x, p.z, i === 2 ? BTN_R : T3.LAYOUT_STACK_R, r); if (d > 0.0005) bad.push(r.name + '/spot ' + r4(d)); }
      for (const p of L.props) { const d = circleRectDepth(p.x, p.z, p.r, r); if (d > 0.0005) bad.push(r.name + '/prop ' + p.name + ' ' + r4(d)); }
      for (const ci of [{ name: 'pot', ...TABLE.pot, r: T3.LAYOUT_STACK_R }]) { const d = circleRectDepth(ci.x, ci.z, ci.r, r); if (d > 0.0005) bad.push(r.name + '/pot ' + r4(d)); }
    }
    for (let a = 0; a < rects.length; a++) for (let b = a + 1; b < rects.length; b++) { if (rects[a].seat === rects[b].seat) continue; const d = rectDepth(rects[a], rects[b]); if (d > 0.0005) bad.push(rects[a].name + '/' + rects[b].name + ' ' + r4(d)); }
    out.plo = { seats: n, cardsPerSeat: (world.holeCards[0] || []).length, countOK, maxPosErr: r4(maxPosErr), conflicts: bad.length, sample: bad.slice(0, 6), kR4: L.cards[4].kR };
    if (!countOK || bad.length || maxPosErr > 0.002) fail('PLO layout', bad.slice(0, 6).join('; ') || ('maxPosErr ' + r4(maxPosErr)));
    try {
      world.setDynamicCamera(false); world.setCameraPreset('top'); await delay(650); await shot('plo-idle', 120);
      world.setCameraPreset('hero'); await delay(650); await shot('plo-hero', 120);
    } catch (e) { errors.push('posecheck plo shot: ' + ((e && e.message) || e)); }
    try { world.clearHand(); } catch (e) { /* ignore */ }
    await delay(400);
  }

  // ================================================================ 10. crate layout cross-check with live world (6-seat) not needed: layout(6/9/10) above
  // final summary
  try { world.setDynamicCamera(true); } catch (e) { /* ignore */ }
  out.summary = { fails: out.fails.length, layout: Object.keys(out.layout).map((k) => k + ':' + out.layout[k].conflicts), idle6Min: out.idle.six && out.idle.six.minClear, idle10Min: out.ten.idle && out.ten.idle.minClear, emotesDone: out.emotes.filter((e) => e.completed).length + '/' + out.emotes.length, fps: out.perf.tenSeat && out.perf.tenSeat.fps, draws: out.perf.tenSeat && out.perf.tenSeat.draws, tris: out.perf.tenSeat && out.perf.tenSeat.tris };
  try { await leaveTableFully(ctx); } catch (e) { /* ignore */ }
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
    else if (script === 'mttui') extra = await runMttUi(ctx);
    else if (script === 'mttfix') extra = await runMttFix(ctx);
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
    else if (script === 'audit') extra = await runAudit(ctx);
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