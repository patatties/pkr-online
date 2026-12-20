// PKR — lobby screen: CASH GAMES / SIT & GO / TOURNAMENTS, filters, table list, Quick Seat, Create Table.
import { store, on, emit, getBankroll, log } from '../store.js';
import { $, $$, h, esc, fmtMoney, fmtMoney2, fmtNum, fmtStakes, toast } from './widgets.js';
import {
  lobby, initLobbyData, refreshLobbyCounts, STAKES_LADDER, stakesLabel, quickSeatPick,
  createCustomTable, findCashTable, findSnG, findMtt, VARIANT_INFO, BOT_SKILLS, skillLabel, singlePlayerTable,
} from './lobbyData.js';
import { initLan, showLanTab, hideLanTab } from './lan.js';

const state = {
  tab: 'cash',
  filters: { game: '', limit: '', stakes: '', seats: '' },
  sort: { key: 'stakes', dir: 1 },
  sel: { cash: null, sng: null, mtt: null },
  single: { variant: 'NLHE', stakesKey: '0.05-0.1', seats: 6, skill: 'standard' },
  bound: false,
};

const VARIANT_ORDER = { NLHE: 0, PLHE: 1, FLHE: 2, PLO: 3, PLO8: 4, FLO: 5 };

function fillSelect(sel, items) {
  if (!sel) return;
  sel.innerHTML = '';
  for (const it of items) {
    const o = document.createElement('option');
    o.value = it.value; o.textContent = it.label;
    sel.append(o);
  }
}

function fillStakesSelect(sel, placeholder) {
  fillSelect(sel, [{ value: '', label: placeholder }, ...STAKES_LADDER.map(([sb, bb]) => ({ value: `${sb}-${bb}`, label: stakesLabel(sb, bb) }))]);
}

export function initLobby() {
  initLobbyData();
  if (state.bound) { refreshLobby(); return; }
  state.bound = true;

  // filters
  fillStakesSelect($('#flt-stakes'), 'All stakes');
  fillStakesSelect($('#qs-stakes'), 'Any stakes');
  const ct = $('#ct-stakes');
  fillSelect(ct, STAKES_LADDER.map(([sb, bb]) => ({ value: `${sb}-${bb}`, label: stakesLabel(sb, bb) })));
  if (ct) ct.value = '0.05-0.1';

  const bind = (id, key) => {
    const el = $(id);
    if (!el) return;
    el.addEventListener('change', () => {
      state.filters[key] = el.value;
      renderCash();
    });
  };
  bind('#flt-game', 'game'); bind('#flt-limit', 'limit'); bind('#flt-stakes', 'stakes'); bind('#flt-seats', 'seats');

  const reset = $('#flt-reset');
  if (reset) reset.addEventListener('click', () => {
    state.filters = { game: '', limit: '', stakes: '', seats: '' };
    for (const [id, key] of [['#flt-game', 'game'], ['#flt-limit', 'limit'], ['#flt-stakes', 'stakes'], ['#flt-seats', 'seats']]) {
      const el = $(id); if (el) el.value = '';
    }
    renderCash();
  });

  // lobby tabs
  $$('.ltab').forEach((b) => b.addEventListener('click', () => setLobbyTab(b.dataset.lobbyTab)));

  // sorting
  $$('.tlist-head .sortable').forEach((th) => th.addEventListener('click', () => {
    const key = th.dataset.sort;
    if (state.sort.key === key) state.sort.dir *= -1; else { state.sort.key = key; state.sort.dir = 1; }
    renderCash();
  }));

  // list interactions (delegated)
  const cashList = $('#cash-list');
  if (cashList) {
    cashList.addEventListener('click', (e) => {
      const btn = e.target.closest('.tr-join');
      const row = e.target.closest('.trow');
      if (!row) return;
      const id = row.dataset.id;
      if (btn) { state.sel.cash = id; joinCash(id); return; }
      state.sel.cash = id; renderCash();
    });
    cashList.addEventListener('dblclick', (e) => {
      const row = e.target.closest('.trow');
      if (row) { state.sel.cash = row.dataset.id; joinCash(row.dataset.id); }
    });
  }
  const joinBtn = $('#cash-join');
  if (joinBtn) joinBtn.addEventListener('click', () => { if (state.sel.cash) joinCash(state.sel.cash); });

  const sngList = $('#sng-list');
  if (sngList) {
    sngList.addEventListener('click', (e) => {
      const row = e.target.closest('.trow');
      if (!row) return;
      const id = row.dataset.id;
      if (e.target.closest('.tr-join')) { state.sel.sng = id; joinSng(id); return; }
      state.sel.sng = id; renderSng();
    });
    sngList.addEventListener('dblclick', (e) => { const row = e.target.closest('.trow'); if (row) { state.sel.sng = row.dataset.id; joinSng(row.dataset.id); } });
  }
  const sngReg = $('#sng-register');
  if (sngReg) sngReg.addEventListener('click', () => { if (state.sel.sng) joinSng(state.sel.sng); });

  const mttList = $('#mtt-list');
  if (mttList) {
    mttList.addEventListener('click', (e) => {
      const row = e.target.closest('.trow');
      if (!row) return;
      const id = row.dataset.id;
      if (e.target.closest('.tr-join')) { state.sel.mtt = id; joinMtt(id); return; }
      state.sel.mtt = id; renderMtt();
    });
    mttList.addEventListener('dblclick', (e) => { const row = e.target.closest('.trow'); if (row) { state.sel.mtt = row.dataset.id; joinMtt(row.dataset.id); } });
  }
  const mttReg = $('#mtt-register');
  if (mttReg) mttReg.addEventListener('click', () => { if (state.sel.mtt) joinMtt(state.sel.mtt); });

  // Quick Seat
  const qs = $('#qs-go');
  if (qs) qs.addEventListener('click', () => {
    const opts = { game: $('#qs-game').value, limit: $('#qs-limit').value, stakes: $('#qs-stakes').value, tick: Date.now() & 0xffff };
    const pick = quickSeatPick(opts);
    if (!pick) { toast('No table matches those filters — try Any stakes.', 'err'); return; }
    joinCash(pick.id);
  });

  // Create Table
  const ctGo = $('#ct-go');
  if (ctGo) ctGo.addEventListener('click', () => {
    const variant = $('#ct-variant').value;
    const [sb, bb] = ($('#ct-stakes').value || '0.05-0.1').split('-').map(Number);
    const seats = Number($('#ct-seats').value) || 10;
    const buyInBB = Number($('#ct-buyin').value) || 100;
    if (getBankroll() < bb) { toast('Not enough chips to buy in at these stakes.', 'err'); return; }
    const table = createCustomTable({ variant, sb, bb, seats });
    state.filters = { game: '', limit: '', stakes: '', seats: '' };
    for (const [id, key] of [['#flt-game', 'game'], ['#flt-limit', 'limit'], ['#flt-stakes', 'stakes'], ['#flt-seats', 'seats']]) { const el = $(id); if (el) el.value = ''; }
    state.sel.cash = table.id;
    setLobbyTab('cash');
    emit('join-cash', { tableId: table.id, buyInBB });
  });

  const cashier = $('#bc-cashier');
  if (cashier) cashier.addEventListener('click', () => emit('open-cashier'));

  // ── single player setup ──────────────────────────────────────────────────
  fillStakesSelect($('#sp-stakes'), 'Select stakes');
  const spStakes = $('#sp-stakes'); if (spStakes) spStakes.value = state.single.stakesKey;
  const spVariant = $('#sp-variant'); if (spVariant) spVariant.value = state.single.variant;
  const spV = $('#sp-variant'); if (spV) spV.addEventListener('change', () => { state.single.variant = spV.value; renderSingle(); });
  const spS = $('#sp-stakes'); if (spS) spS.addEventListener('change', () => { state.single.stakesKey = spS.value; renderSingle(); });
  const spSeats = $('#sp-seats');
  if (spSeats) spSeats.addEventListener('click', (e) => {
    const b = e.target.closest('[data-seats]'); if (!b) return;
    $$('[data-seats]', spSeats).forEach((x) => x.classList.toggle('on', x === b));
    state.single.seats = Number(b.dataset.seats) || 6;
    renderSingle();
  });
  const spSkill = $('#sp-skill');
  if (spSkill) spSkill.addEventListener('click', (e) => {
    const b = e.target.closest('.sp-skill'); if (!b) return;
    BOT_SKILLS.forEach((s) => {
      const el = spSkill.querySelector(`.sp-skill[data-skill="${s.id}"]`);
      if (el) el.classList.toggle('on', el === b);
    });
    state.single.skill = b.dataset.skill || 'standard';
    renderSingle();
  });
  const spStart = $('#sp-start'); if (spStart) spStart.addEventListener('click', startSingle);

  initLan();

  // bankroll changes
  on('bankroll', () => updateBankroll());
  on('profile', () => updateBankroll());

  updateBankroll();
  refreshLobby();
}

function updateBankroll() {
  const b = fmtMoney2(getBankroll());
  const a = $('#bc-bankroll'); if (a) a.textContent = b;
  const p = $('#bc-points'); if (p) p.textContent = String(store.profile ? store.profile.points : 0);
  if (state.tab === 'single') renderSinglePreview();
}

// ── single player ────────────────────────────────────────────────────────────
function singleStakes() {
  const [sb, bb] = String(state.single.stakesKey || '0.05-0.1').split('-').map(Number);
  return { sb: sb || 0.05, bb: bb || 0.1 };
}

function renderSinglePreview() {
  const el = $('#sp-preview');
  if (!el) return;
  const s = state.single;
  const v = VARIANT_INFO[s.variant] || { name: s.variant };
  const { sb, bb } = singleStakes();
  const buyIn = 100 * bb;
  const ok = getBankroll() >= bb;
  el.innerHTML = `<b>${esc(v.name)}</b> &middot; ${esc(stakesLabel(sb, bb))} &middot; ${s.seats} seats &middot; ${s.seats - 1} bots &middot; Bots: <b>${esc(skillLabel(s.skill))}</b> &middot; buy-in ~${fmtMoney2(buyIn)}` + (ok ? '' : ' &middot; <em>not enough chips for these stakes</em>');
  const btn = $('#sp-start'); if (btn) btn.disabled = !ok;
}

function renderSingle() {
  const s = state.single;
  const v = $('#sp-variant'); if (v) v.value = s.variant;
  const st = $('#sp-stakes'); if (st) st.value = s.stakesKey;
  $$('#sp-seats [data-seats]').forEach((b) => b.classList.toggle('on', Number(b.dataset.seats) === s.seats));
  $$('#sp-skill .sp-skill').forEach((b) => b.classList.toggle('on', b.dataset.skill === s.skill));
  renderSinglePreview();
}

function startSingle() {
  const s = state.single;
  const { sb, bb } = singleStakes();
  if (!(bb > 0)) { toast('Pick your stakes first.', 'err'); return; }
  if (getBankroll() < bb) { toast('Not enough chips for these stakes.', 'err'); return; }
  const table = singlePlayerTable({ variant: s.variant, sb, bb, seats: s.seats, skill: s.skill });
  emit('join-single', { table, skill: s.skill, seats: s.seats, variant: s.variant });
}

export function getSingleState() { return { ...state.single }; }

export function setLobbyTab(tab) {
  state.tab = tab || 'cash';
  store.lobbyTab = state.tab;
  const scr = $('#scr-lobby'); if (scr) scr.dataset.tab = state.tab;
  $$('.ltab').forEach((b) => b.classList.toggle('active', b.dataset.lobbyTab === state.tab));
  $$('.lobby-pane').forEach((p) => p.classList.toggle('hidden', p.dataset.pane !== state.tab));
  if (state.tab !== 'lan') hideLanTab();
  const note = $('#lobby-tab-note');
  const sim = $('#lobby-sim-note');
  if (sim) sim.classList.toggle('hidden', state.tab === 'lan');
  if (state.tab === 'cash') { renderCash(); if (note) note.textContent = lobby.cash.length + ' practice tables'; }
  else if (state.tab === 'sng') { renderSng(); if (note) note.textContent = lobby.sngs.length + ' sit & go lobbies'; }
  else if (state.tab === 'mtt') { renderMtt(); if (note) note.textContent = lobby.mtts.length + ' scheduled tournaments'; }
  else if (state.tab === 'single') { renderSingle(); if (note) note.textContent = 'Single player vs bots'; }
  else if (state.tab === 'lan') { showLanTab(); if (note) note.textContent = 'Local network play'; }
}

export function refreshLobby() {
  setLobbyTab(state.tab);
  updateBankroll();
}

// ── cash ─────────────────────────────────────────────────────────────────────
function filteredCash() {
  const f = state.filters;
  let list = lobby.cash.slice();
  if (f.game) list = list.filter((t) => t.variant === f.game);
  if (f.limit) list = list.filter((t) => t.limit === f.limit);
  if (f.stakes) list = list.filter((t) => t.stakesKey === f.stakes);
  if (f.seats) list = list.filter((t) => String(t.seats) === String(f.seats));
  const { key, dir } = state.sort;
  const val = (t) => {
    switch (key) {
      case 'stakes': return t.stakes.bb;
      case 'game': return (VARIANT_ORDER[t.variant] || 0) * 100 + t.stakes.bb;
      case 'seats': return t.seats;
      case 'players': return t.playerCount / t.seats;
      case 'avgPot': return t.avgPot;
      case 'hph': return t.hph;
      default: return t.no;
    }
  };
  list.sort((a, b) => {
    const d = val(a) - val(b);
    if (Math.abs(d) > 1e-9) return d * dir;
    return a.no - b.no;
  });
  return list;
}

function renderCash() {
  const listEl = $('#cash-list');
  if (!listEl) return;
  const list = filteredCash();
  const cnt = $('#flt-count');
  if (cnt) cnt.textContent = list.length + (list.length === 1 ? ' table' : ' tables');
  // header sort indicators
  $$('.tlist-head .sortable').forEach((th) => {
    th.classList.toggle('asc', state.sort.key === th.dataset.sort && state.sort.dir > 0);
    th.classList.toggle('desc', state.sort.key === th.dataset.sort && state.sort.dir < 0);
  });
  listEl.innerHTML = '';
  if (!list.length) {
    listEl.append(h('div', { class: 'tlist-empty', text: 'No tables match these filters. Try widening your search.' }));
  }
  for (const t of list) {
    const full = t.playerCount >= t.seats;
    const row = h('div', { class: 'trow cash-cols' + (state.sel.cash === t.id ? ' sel' : ''), dataset: { id: t.id } });
    row.append(
      h('span', { class: 'c-stakes', text: t.stakesLabel }),
      h('span', { class: 'c-game', text: t.variantName }),
      h('span', { class: 'c-seats', text: String(t.seats) }),
      h('span', { class: 'c-players' + (full ? ' full' : ''), text: `${t.playerCount}/${t.seats}` }),
      h('span', { class: 'c-avgpot', text: fmtMoney(t.avgPot) }),
      h('span', { class: 'c-hph', text: String(t.hph) }),
      h('button', { class: 'tr-join', text: 'Join' }),
    );
    listEl.append(row);
  }
  // selection info
  const info = $('#cash-sel-info');
  const joinBtn = $('#cash-join');
  const sel = state.sel.cash ? findCashTable(state.sel.cash) : null;
  if (sel && list.some((t) => t.id === sel.id)) {
    if (info) info.innerHTML = `<b>${esc(sel.stakesLabel)}</b> &middot; ${esc(sel.variantName)} &middot; ${esc(sel.name)} &middot; ${sel.playerCount}/${sel.seats} players`;
    if (joinBtn) { joinBtn.disabled = false; joinBtn.textContent = 'Join table'; }
  } else {
    state.sel.cash = null;
    if (info) info.textContent = 'Select a table to join';
    if (joinBtn) { joinBtn.disabled = true; joinBtn.textContent = 'Join table'; }
  }
}

function joinCash(id, buyInBB = 100) {
  const t = findCashTable(id);
  if (!t) return;
  if (getBankroll() < t.stakes.bb) { toast('Not enough chips to sit down at these stakes.', 'err'); return; }
  emit('join-cash', { tableId: id, buyInBB });
}

// ── sit & go ─────────────────────────────────────────────────────────────────
function renderSng() {
  const listEl = $('#sng-list');
  if (!listEl) return;
  listEl.innerHTML = '';
  for (const e of lobby.sngs) {
    const row = h('div', { class: 'trow sng-cols' + (state.sel.sng === e.id ? ' sel' : ''), dataset: { id: e.id } });
    const name = h('span', { class: 'c-name' }, e.name, h('small', { text: `${e.seats} seats · ${e.paid} paid · ${fmtNum(e.startStack)} chips` }));
    row.append(
      name,
      h('span', { class: 'c-game', text: e.variantShort }),
      h('span', { class: 'c-num', text: String(e.seats) }),
      h('span', { class: 'c-buyin', text: e.buyIn === 0 ? 'Freeroll' : fmtMoney2(e.buyIn) }),
      h('span', { class: 'c-prize', text: fmtMoney2(e.prizePool) }),
      h('span', { class: 'c-status ' + (e.statusKind || ''), text: e.status }),
      h('button', { class: 'tr-join', text: 'Register' }),
    );
    listEl.append(row);
  }
  const info = $('#sng-sel-info');
  const btn = $('#sng-register');
  const sel = state.sel.sng ? findSnG(state.sel.sng) : null;
  if (sel) {
    if (info) info.innerHTML = `<b>${esc(sel.name)}</b> &middot; ${esc(sel.variantName)} &middot; ${fmtMoney2(sel.buyIn)} buy-in &middot; ${fmtMoney2(sel.prizePool)} prize pool`;
    if (btn) { btn.disabled = false; btn.textContent = 'Register'; }
  } else {
    if (info) info.textContent = 'Pick a Sit & Go and register';
    if (btn) { btn.disabled = true; btn.textContent = 'Register'; }
  }
}

function joinSng(id) {
  const e = findSnG(id);
  if (!e) return;
  if (getBankroll() < e.buyIn) { toast('Not enough chips for this buy-in.', 'err'); return; }
  emit('join-sng', { id });
}

// ── tournaments ──────────────────────────────────────────────────────────────
function renderMtt() {
  const listEl = $('#mtt-list');
  if (!listEl) return;
  listEl.innerHTML = '';
  for (const e of lobby.mtts) {
    const row = h('div', { class: 'trow mtt-row mtt-cols' + (state.sel.mtt === e.id ? ' sel' : ''), dataset: { id: e.id } });
    const name = h('span', { class: 'c-name' }, e.name, h('small', { text: `${e.seats} seats · ${fmtNum(e.startStack)} chips · ${Math.round(e.levelSecs / 60)} min levels` }));
    row.append(
      name,
      h('span', { class: 'c-game', text: e.variantShort }),
      h('span', { class: 'c-buyin', text: e.buyIn === 0 ? 'Freeroll' : fmtMoney2(e.buyIn) }),
      h('span', { class: 'c-num', text: fmtNum(e.entrants) }),
      h('span', { class: 'c-prize', text: fmtMoney(e.prizePool) }),
      h('span', { class: 'c-status ' + (e.statusKind || ''), text: e.status }),
      h('button', { class: 'tr-join', text: 'Register' }),
    );
    listEl.append(row);
  }
  const info = $('#mtt-sel-info');
  const btn = $('#mtt-register');
  const sel = state.sel.mtt ? findMtt(state.sel.mtt) : null;
  if (sel) {
    if (info) info.innerHTML = `<b>${esc(sel.name)}</b> &middot; ${esc(sel.variantName)} &middot; ${sel.buyIn === 0 ? 'Freeroll' : fmtMoney2(sel.buyIn) + ' buy-in'} &middot; ${fmtNum(sel.entrants)} entrants &middot; ${fmtMoney(sel.prizePool)} prize pool`;
    if (btn) { btn.disabled = false; btn.textContent = 'Register'; }
  } else {
    if (info) info.textContent = 'Pick a tournament and register';
    if (btn) { btn.disabled = true; btn.textContent = 'Register'; }
  }
}

function joinMtt(id) {
  const e = findMtt(id);
  if (!e) return;
  if (getBankroll() < e.buyIn) { toast('Not enough chips for this buy-in.', 'err'); return; }
  emit('join-mtt', { id });
}

/** Called by main occasionally to make the lobby feel alive (stable per session). */
export function tickLobby() {
  refreshLobbyCounts(Math.floor(Date.now() / 45000));
  if (store.screen === 'lobby') {
    if (state.tab === 'cash') renderCash();
  }
}
