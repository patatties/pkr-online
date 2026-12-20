// PKR — LAN lobby: host room (addresses, seats, start/close), auto-discovery list, join-by-IP,
// plus the shared LAN event bus (one pkrAPI.lan.on subscription fanned out to lobby + guest session).
import { store, emit, log, getBankroll, normalizeAvatar } from '../store.js';
import { $, $$, h, esc, fmtMoney2, fmtMoney, fmtNum, flagBadge, toast, delay } from './widgets.js';
import { STAKES_LADDER, stakesLabel, VARIANT_INFO, skillLabel, lanTable } from './lobbyData.js';

export const DEFAULT_LAN_PORT = 41999;

// ── shared event bus ─────────────────────────────────────────────────────────
const bus = {
  listeners: new Set(),
  ready: false,
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); },
  fire(ev) {
    for (const fn of Array.from(this.listeners)) {
      try { fn(ev); } catch (e) { log('lanBus listener: ' + (e && e.message)); }
    }
  },
};

export function lanAvailable() {
  return !!(window.pkrAPI && window.pkrAPI.lan);
}

/** Register the single pkrAPI.lan.on() callback (safe to call repeatedly). Returns availability. */
export function lanBusInit() {
  if (bus.ready) return true;
  if (!lanAvailable()) return false;
  bus.ready = true;
  try {
    window.pkrAPI.lan.on((a, b) => {
      // contract: cb({type, ...}); tolerate (type, data) just in case
      if (a && typeof a === 'object' && a.type) bus.fire(a);
      else if (typeof a === 'string') bus.fire({ type: a, ...(b || {}) });
    });
  } catch (e) {
    log('lan.on failed: ' + (e && e.message));
    bus.ready = false;
    return false;
  }
  return true;
}

export function lanBusOn(fn) { return bus.on(fn); }

// ── state ────────────────────────────────────────────────────────────────────
export const lan = {
  bound: false,
  hosting: false,
  port: 0,
  hostIps: [],
  tableName: '',
  variant: 'NLHE',
  stakesKey: '0.05-0.1',
  maxSeats: 6,
  fillBots: true,
  clients: [],        // {clientId, address, seat, name, flag, avatar}
  pending: new Map(), // clientId → address (connected, no hello yet)
  rejected: new Set(),
  nextSeat: 1,
  found: new Map(),   // id → discovery entry
  discovering: false,
  gameActive: false,
  lastError: '',
};

function curStakes() {
  const [sb, bb] = String(lan.stakesKey || '0.05-0.1').split('-').map(Number);
  return { sb: sb || 0.05, bb: bb || 0.1 };
}

function setMsg(text, cls = '') {
  const el = $('#lan-msg');
  if (!el) return;
  el.textContent = text || '';
  el.className = 'lan-msg' + (cls ? ' ' + cls : '');
}

// ── init / bind ──────────────────────────────────────────────────────────────
export function initLan() {
  if (lan.bound) return;
  lan.bound = true;
  const stakesSel = $('#lan-stakes');
  if (stakesSel && !stakesSel.options.length) {
    for (const [sb, bb] of STAKES_LADDER) {
      const o = document.createElement('option');
      o.value = `${sb}-${bb}`; o.textContent = stakesLabel(sb, bb);
      stakesSel.append(o);
    }
    stakesSel.value = lan.stakesKey;
  }
  stakesSel && stakesSel.addEventListener('change', () => { lan.stakesKey = stakesSel.value; renderRoom(); });
  const varSel = $('#lan-variant'); if (varSel) varSel.addEventListener('change', () => { lan.variant = varSel.value; renderRoom(); });
  const nameInp = $('#lan-name'); if (nameInp) nameInp.addEventListener('input', () => { if (!lan.hosting) lan.tableName = nameInp.value.trim(); });
  const seatsEl = $('#lan-seats');
  if (seatsEl) seatsEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-seats]'); if (!b || lan.hosting) return;
    $$('[data-seats]', seatsEl).forEach((x) => x.classList.toggle('on', x === b));
    lan.maxSeats = Number(b.dataset.seats) || 6;
    renderRoom();
  });
  const fill = $('#lan-fillbots');
  if (fill) fill.addEventListener('click', () => {
    if (lan.hosting) return;
    lan.fillBots = !lan.fillBots;
    fill.classList.toggle('on', lan.fillBots);
    fill.setAttribute('aria-checked', lan.fillBots ? 'true' : 'false');
    renderRoom();
  });
  const hostBtn = $('#lan-host-btn'); if (hostBtn) hostBtn.addEventListener('click', hostGame);
  const startBtn = $('#lan-start-btn'); if (startBtn) startBtn.addEventListener('click', startLanGame);
  const closeBtn = $('#lan-close-btn'); if (closeBtn) closeBtn.addEventListener('click', closeRoom);
  const joinBtn = $('#lan-join-btn'); if (joinBtn) joinBtn.addEventListener('click', joinManual);
  const joinInp = $('#lan-join-ip');
  if (joinInp) joinInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); joinManual(); } e.stopPropagation(); });

  lanBusOn(onLanEvent);
}

// ── tab lifecycle (called from lobby.js) ────────────────────────────────────
export function showLanTab() {
  initLan();
  const ok = lanBusInit();
  const avail = ok && lanAvailable();
  const u1 = $('#lan-unavailable'); const u2 = $('#lan-unavailable2');
  if (u1) u1.classList.toggle('hidden', avail);
  if (u2) u2.classList.toggle('hidden', avail);
  const hostBtn = $('#lan-host-btn'); if (hostBtn) hostBtn.disabled = !avail || lan.hosting;
  const joinBtn = $('#lan-join-btn'); if (joinBtn) joinBtn.disabled = !avail;
  if (!avail) {
    const g = $('#lan-games'); if (g) g.innerHTML = '<div class="lan-empty">LAN transport unavailable in this build.</div>';
    lan.discovering = false;
    renderRoom();
    return;
  }
  // discovery runs while the tab is visible and we are not hosting
  if (!lan.hosting && !lan.discovering) {
    lan.discovering = true;
    try { window.pkrAPI.lan.discoverStart(); } catch (e) { log('discoverStart: ' + (e && e.message)); }
  }
  renderRoom();
  renderGames();
}

export function hideLanTab() {
  if (lan.discovering) {
    lan.discovering = false;
    try { if (lanAvailable()) window.pkrAPI.lan.discoverStop(); } catch (e) { /* ignore */ }
  }
}

// ── event handling ───────────────────────────────────────────────────────────
function onLanEvent(ev) {
  if (!ev || !ev.type) return;
  switch (ev.type) {
    case 'found': {
      if (lan.hosting && ev.port === lan.port) return; // our own game
      lan.found.set(ev.id, { ...ev });
      if (store.lobbyTab === 'lan' && store.screen === 'lobby') renderGames();
      break;
    }
    case 'lost': {
      lan.found.delete(ev.id);
      if (store.lobbyTab === 'lan' && store.screen === 'lobby') renderGames();
      break;
    }
    case 'client': {
      if (!lan.hosting) break;
      lan.pending.set(ev.clientId, ev.address || '');
      break;
    }
    case 'clientGone': {
      lan.pending.delete(ev.clientId);
      if (store.session && store.session.isLanHost && typeof store.session.onLanClientGone === 'function') {
        store.session.onLanClientGone(ev.clientId);
        break;
      }
      removeClient(ev.clientId, false);
      break;
    }
    case 'message': {
      if (ev.from === 'host') break; // guest session listens on the bus itself
      const data = ev.data && typeof ev.data === 'object' ? ev.data : null;
      if (!data || !ev.clientId) break;
      if (store.session && store.session.isLanHost && typeof store.session.onLanClientMessage === 'function') {
        store.session.onLanClientMessage(ev.clientId, data);
        break;
      }
      if (lan.hosting) handleRoomMessage(ev.clientId, data);
      break;
    }
    case 'error': {
      const where = ev.where || '';
      const msg = String(ev.error || 'LAN error');
      lan.lastError = msg;
      log('lan error (' + where + '): ' + msg);
      if (lan.hosting && where !== 'discover' && where !== 'join') setMsg('Network error: ' + msg, 'err');
      break;
    }
    case 'open': {
      // guest transport open; the guest session waits for messages on the bus
      break;
    }
    case 'closed': {
      // guest transport closed — the guest session handles its own modal via the bus
      break;
    }
    default: break;
  }
}

function handleRoomMessage(clientId, data) {
  if (lan.rejected.has(clientId)) return;
  if (data.t === 'hello') {
    const existing = lan.clients.find((c) => c.clientId === clientId);
    if (existing) return;
    const seat = freeSeat();
    if (seat == null) {
      lan.rejected.add(clientId);
      try { window.pkrAPI.lan.hostSend(clientId, { t: 'error', message: 'Table is full' }); } catch (e) { /* ignore */ }
      return;
    }
    const c = {
      clientId, seat, address: lan.pending.get(clientId) || '',
      name: String(data.name || 'Player').slice(0, 16) || 'Player',
      flag: String(data.flag || 'gb').slice(0, 2).toLowerCase(),
      avatar: data.avatar ? normalizeAvatar(data.avatar) : null,   // only catalog-valid AvatarConfig v2 enters the room
    };
    lan.clients.push(c);
    lan.clients.sort((a, b) => a.seat - b.seat);
    updateHostInfo();
    renderRoom();
    broadcastSeats();
    log('lan room: client joined seat ' + seat + ' (' + c.name + ')');
    return;
  }
  if (data.t === 'leave') { removeClient(clientId, true); return; }
  // anything else before the game starts is ignored
}

function freeSeat() {
  const used = new Set(lan.clients.map((c) => c.seat));
  for (let s = 1; s < lan.maxSeats; s++) if (!used.has(s)) return s;
  return null;
}

function removeClient(clientId, notify = false) {
  const idx = lan.clients.findIndex((c) => c.clientId === clientId);
  lan.rejected.delete(clientId);
  if (idx < 0) return;
  const c = lan.clients[idx];
  lan.clients.splice(idx, 1);
  if (notify) { try { window.pkrAPI.lan.hostSend(clientId, { t: 'error', message: 'Removed by host' }); } catch (e) { /* ignore */ } }
  if (lan.hosting) { updateHostInfo(); renderRoom(); broadcastSeats(); }
  log('lan room: client left seat ' + c.seat + ' (' + c.name + ')');
}

// ── host flow ────────────────────────────────────────────────────────────────
async function hostGame() {
  if (!lanBusInit() || !lanAvailable()) { setMsg('LAN transport unavailable in this build.', 'err'); return; }
  if (lan.hosting) return;
  const nameInp = $('#lan-name'); const varSel = $('#lan-variant'); const stSel = $('#lan-stakes');
  lan.tableName = (nameInp && nameInp.value.trim()) || 'POKER Private Table';
  lan.variant = (varSel && varSel.value) || 'NLHE';
  lan.stakesKey = (stSel && stSel.value) || lan.stakesKey;
  const portFlag = store.info && store.info.lanPort ? Number(store.info.lanPort) : 0;
  if (lan.discovering) { lan.discovering = false; try { window.pkrAPI.lan.discoverStop(); } catch (e) { /* ignore */ } }
  let res = null;
  try {
    res = await window.pkrAPI.lan.hostStart({ name: lan.tableName, port: portFlag || undefined });
  } catch (e) { res = { ok: false, error: (e && e.message) || 'hostStart failed' }; }
  if (!res || !res.ok) {
    const err = (res && res.error) || 'Could not start hosting';
    const friendly = /EADDRINUSE|in use|busy/i.test(err) ? 'The LAN port is already in use — close the other game or try again.' : ('Could not host: ' + err);
    setMsg(friendly, 'err');
    toast(friendly, 'err', 3600);
    lan.hosting = false;
    renderRoom();
    return;
  }
  lan.hosting = true;
  lan.gameActive = false;
  lan.port = res.port || portFlag || DEFAULT_LAN_PORT;
  lan.clients = [];
  lan.pending.clear();
  lan.rejected.clear();
  lan.lastError = '';
  try {
    const ips = await window.pkrAPI.lan.localIps();
    lan.hostIps = Array.isArray(ips) ? ips.filter(Boolean) : [];
  } catch (e) { lan.hostIps = []; }
  updateHostInfo();
  setMsg('');
  renderRoom();
  log('lan room: hosting "' + lan.tableName + '" on port ' + lan.port + ' ips=' + lan.hostIps.join(','));
}

function updateHostInfo() {
  if (!lanAvailable()) return;
  const humans = 1 + lan.clients.length;
  const players = humans + (lan.fillBots ? Math.max(0, lan.maxSeats - humans) : 0);
  try {
    window.pkrAPI.lan.hostSetInfo({
      name: lan.tableName, variant: lan.variant, maxSeats: lan.maxSeats,
      humans, players: lan.gameActive ? players : humans, open: !lan.gameActive,
    });
  } catch (e) { log('hostSetInfo: ' + (e && e.message)); }
}

async function closeRoom() {
  if (!lan.hosting) return;
  if (lan.gameActive && store.session && store.session.isLanHost) {
    try { await store.session.leave('hostClosed'); } catch (e) { /* ignore */ }
  } else {
    try { window.pkrAPI.lan.hostStop(); } catch (e) { /* ignore */ }
    lanHostEnded();
  }
  // discovery resumes when the LAN tab is visible again
  if (store.lobbyTab === 'lan' && store.screen === 'lobby') showLanTab();
}

/** Called by main when the host session has fully left: reset the room UI. */
export function lanHostEnded() {
  lan.hosting = false;
  lan.gameActive = false;
  lan.clients = [];
  lan.pending.clear();
  lan.rejected.clear();
  lan.port = 0;
  renderRoom();
}

export function lanSessionLeft() { lanHostEnded(); }

function startLanGame() {
  if (!lan.hosting || lan.gameActive || !lan.clients.length) return;
  lan.gameActive = true;
  const { sb, bb } = curStakes();
  const table = lanTable({ variant: lan.variant, sb, bb, seats: lan.maxSeats, tableName: lan.tableName });
  const clients = lan.clients.map((c) => ({ clientId: c.clientId, seat: c.seat, name: c.name, flag: c.flag, avatar: c.avatar }));
  if (lan.discovering) { lan.discovering = false; try { window.pkrAPI.lan.discoverStop(); } catch (e) { /* ignore */ } }
  updateHostInfo();
  emit('lan-start-game', { table, clients, fillBots: lan.fillBots, skill: 'standard' });
}

/** Build the pre-game seat list (host + clients; bots or empty seats). */
function roomSeats() {
  const out = new Array(lan.maxSeats).fill(null);
  const p = store.profile || {};
  out[0] = { seat: 0, kind: 'host', name: p.name || 'Host', flag: p.flag || 'gb' };
  for (const c of lan.clients) {
    if (c.seat > 0 && c.seat < lan.maxSeats) out[c.seat] = { seat: c.seat, kind: 'remote', name: c.name, flag: c.flag, address: c.address, clientId: c.clientId };
  }
  const empty = lan.fillBots ? 'bot' : 'empty';
  return out.map((s, i) => s || { seat: i, kind: empty });
}

function broadcastSeats() {
  if (!lan.hosting || !lanAvailable()) return;
  const seats = roomSeats().map((s) => (s.kind === 'host' || s.kind === 'remote' ? { seat: s.seat, name: s.name, flag: s.flag, avatar: null, kind: s.kind } : (s.kind === 'bot' ? { seat: s.seat, name: 'Bot', flag: 'gb', avatar: null, kind: 'bot' } : null)));
  try { window.pkrAPI.lan.hostBroadcast({ t: 'seats', seats }); } catch (e) { /* ignore */ }
}

export function renderRoom() {
  const form = $('#lan-host-form'); const room = $('#lan-room');
  if (!form || !room) return;
  const avail = lanAvailable();
  form.classList.toggle('hidden', lan.hosting);
  room.classList.toggle('hidden', !lan.hosting);
  const hostBtn = $('#lan-host-btn'); if (hostBtn) hostBtn.disabled = !avail || lan.hosting;
  if (!lan.hosting) return;
  const { sb, bb } = curStakes();
  const v = VARIANT_INFO[lan.variant] || { name: lan.variant };
  const nm = $('#lan-room-name'); if (nm) nm.textContent = lan.tableName;
  const meta = $('#lan-room-meta');
  if (meta) meta.innerHTML = `${esc(v.name)} &middot; Blinds ${esc(fmtMoney(sb))}/${esc(fmtMoney(bb))} &middot; ${lan.maxSeats} seats &middot; 100 BB start`;
  const ipsEl = $('#lan-ips');
  if (ipsEl) {
    ipsEl.innerHTML = '';
    const ips = lan.hostIps.slice();
    if (!ips.length) ips.push('127.0.0.1');
    for (const ip of ips) {
      const row = h('span', { class: 'lan-ip' });
      row.innerHTML = `<b>${esc(ip)}:${lan.port}</b>${ip === '127.0.0.1' ? '<small>this PC</small>' : ''}`;
      ipsEl.append(row);
    }
    if (lan.port) {
      // always offer localhost for a second copy on this PC
      const row = h('span', { class: 'lan-ip' });
      row.innerHTML = `<b>127.0.0.1:${lan.port}</b><small>this PC</small>`;
      ipsEl.append(row);
    }
  }
  const seats = roomSeats();
  const count = seats.filter((s) => s.kind === 'host' || s.kind === 'remote').length;
  const sc = $('#lan-seat-count'); if (sc) sc.textContent = `${count} / ${lan.maxSeats}`;
  const list = $('#lan-seat-list');
  if (list) {
    list.innerHTML = '';
    for (const s of seats) {
      const row = h('div', { class: 'lan-seat ' + (s.kind === 'host' ? 'host ' : '') + (s.kind === 'remote' ? 'remote ' : '') + (s.kind === 'empty' ? 'empty' : '') });
      row.append(h('span', { class: 'ls-no', text: String(s.seat + 1) }));
      if (s.kind === 'host') {
        row.append(h('span', { class: 'ls-name', html: `${flagBadge(s.flag)} ${esc(s.name)}` }), h('span', { class: 'ls-tag', text: 'Host' }));
      } else if (s.kind === 'remote') {
        row.append(h('span', { class: 'ls-name', html: `${flagBadge(s.flag)} ${esc(s.name)}` }), h('span', { class: 'ls-tag', text: 'Player' }));
        if (s.address) row.append(h('span', { class: 'ls-addr', text: s.address }));
        const x = h('button', { class: 'ls-x', title: 'Remove player', text: '✕' });
        x.addEventListener('click', () => { if (lan.gameActive) return; removeClient(s.clientId, true); });
        row.append(x);
      } else if (s.kind === 'bot') {
        row.append(h('span', { class: 'ls-name', text: 'Bot seat' }), h('span', { class: 'ls-tag', text: 'AI' }));
      } else {
        row.append(h('span', { class: 'ls-name', text: 'Open seat' }));
      }
      list.append(row);
    }
  }
  const startBtn = $('#lan-start-btn');
  const hint = $('#lan-start-hint');
  const n = lan.clients.length;
  if (startBtn) startBtn.disabled = !n || lan.gameActive;
  if (hint) {
    hint.classList.toggle('ready', n > 0 && !lan.gameActive);
    hint.textContent = lan.gameActive ? 'Game running…' : (n ? `${n} player${n === 1 ? '' : 's'} joined — ready to start${lan.fillBots ? ' (bots fill the empty seats)' : ''}.` : 'Waiting for at least one player to join…');
  }
}

// ── discovery list + join ────────────────────────────────────────────────────
export function renderGames() {
  const wrap = $('#lan-games');
  if (!wrap) return;
  const list = Array.from(lan.found.values());
  // collapse duplicates: the same table advertised on several interfaces (LAN IP + 127.0.0.1 on one PC)
  const byKey = new Map();
  const isLoop = (h) => /^(127\.|localhost$|::1)/i.test(String(h || ''));
  for (const g of list) {
    const key = `${String(g.name || 'LAN Table').toLowerCase()}|${g.port}`;
    const prev = byKey.get(key);
    if (!prev) { byKey.set(key, g); continue; }
    if (isLoop(prev.host) && !isLoop(g.host)) byKey.set(key, g);
  }
  const shown = Array.from(byKey.values()).sort((a, b) => String(a.name).localeCompare(String(b.name)));
  wrap.innerHTML = '';
  if (!lanAvailable()) { wrap.innerHTML = '<div class="lan-empty">LAN transport unavailable in this build.</div>'; return; }
  if (lan.hosting) { wrap.innerHTML = '<div class="lan-empty">You are hosting a game. Close it to look for other games on your network.</div>'; return; }
  if (!list.length) { wrap.innerHTML = '<div class="lan-empty">Looking for games on your network…</div>'; return; }
  for (const g of shown) {
    const v = VARIANT_INFO[g.variant] || { short: g.variant || 'NLHE', name: g.variant || 'NLHE' };
    const row = h('div', { class: 'lan-game', dataset: { id: String(g.id) } });
    const nm = h('div', { class: 'lg-name' });
    nm.innerHTML = `${esc(g.name || 'LAN Table')}<small>${esc(v.name || v.short)} · ${esc(g.host || '—')}</small>`;
    const meta = h('div', { class: 'lg-meta' });
    meta.innerHTML = `<b>${Number(g.humans) || 1} human${(Number(g.humans) || 1) === 1 ? '' : 's'}</b> · ${Number(g.players) || 1}/${Number(g.maxSeats) || 6} seats`;
    const btn = h('button', { class: 'btn primary', text: 'Join' });
    btn.addEventListener('click', () => {
      setMsg(`Joining ${g.name || 'game'} at ${g.host}:${g.port}…`);
      emit('lan-join', { host: g.host, port: g.port, via: 'discovery', name: g.name });
    });
    row.append(nm, meta, btn);
    wrap.append(row);
  }
}

export function parseJoinAddress(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  let host = raw, port = DEFAULT_LAN_PORT;
  const m = /^(.+):(\d{2,5})$/.exec(raw);
  if (m) { host = m[1]; port = Number(m[2]); }
  if (!host || /\s/.test(host)) return null;
  if (!(port >= 1 && port <= 65535)) return null;
  return { host, port };
}

function joinManual() {
  if (!lanBusInit() || !lanAvailable()) { setMsg('LAN transport unavailable in this build.', 'err'); return; }
  const inp = $('#lan-join-ip');
  const addr = parseJoinAddress(inp ? inp.value : '');
  if (!addr) { setMsg('Enter a host address like 192.168.1.20 or 192.168.1.20:41999', 'err'); return; }
  setMsg(`Connecting to ${addr.host}:${addr.port}…`);
  emit('lan-join', { host: addr.host, port: addr.port, via: 'manual' });
}

/** Called by main when a join attempt fails (connection refused, no answer, …). */
export function lanJoinFailed(message) {
  setMsg(String(message || 'Could not join the game.'), 'err');
  const games = $('#lan-games');
  if (games) renderGames();
}

/** Called by main when a guest session ends: refresh the LAN tab. */
export function lanGuestEnded() {
  setMsg('', '');
  if (store.screen === 'lobby' && store.lobbyTab === 'lan') showLanTab();
}

export function lanDebugState() {
  return {
    available: lanAvailable(), hosting: lan.hosting, port: lan.port, tableName: lan.tableName,
    variant: lan.variant, stakesKey: lan.stakesKey, maxSeats: lan.maxSeats, fillBots: lan.fillBots,
    clients: lan.clients.map((c) => ({ seat: c.seat, name: c.name, flag: c.flag, address: c.address })),
    found: Array.from(lan.found.values()).map((f) => ({ id: f.id, name: f.name, host: f.host, port: f.port, variant: f.variant, humans: f.humans, players: f.players, maxSeats: f.maxSeats })),
    discovering: lan.discovering, gameActive: lan.gameActive, hostIps: lan.hostIps.slice(), lastError: lan.lastError,
  };
}
