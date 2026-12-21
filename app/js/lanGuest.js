// PKR — LAN guest session. Joins a host game over pkrAPI.lan and renders the table from the
// host's sanitised `ev` stream (own hole cards only, turn legal only for its own seat).
import { store, emit, log, appendHand, saveProfile, saveSettings, normalizeVoice, normalizeAvatar, avatarGender } from './store.js';
import { fmtMoney, fmtMoney2, fmtChips, fmtNum, fmtStakes, cardText, delay, clamp, toast, openModal, cardToStr } from './ui/widgets.js';
import { TableHud, EMOTES } from './ui/tableHud.js';
import { heroStrength, loadEvaluator } from './ui/strength.js';
import { VARIANT_INFO } from './ui/lobbyData.js';
import { lanAvailable, lanBusInit, lanBusOn } from './ui/lan.js';
import { dealerVoice, playerVoice, stopVoices, botVoiceFor, EMOTE_VOICE, ensureVoicesLoaded } from './ui/voice.js';

const HERO_TIME_MS = 30000;

function safe(fn, def = null) { try { return fn(); } catch (e) { log('guest safe: ' + (e && e.message)); return def; } }
function ordinal(n) { const s = ['th', 'st', 'nd', 'rd']; const v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); }

// ── join handshake ───────────────────────────────────────────────────────────
/**
 * Connect to a LAN host: join transport → hello → wait for `welcome` → LanGuestSession.
 * Resolves { session } or throws with a friendly message.
 */
export async function joinLanGuest({ host, port, welcomeTimeout = 45000 } = {}) {
  if (!lanAvailable()) throw new Error('LAN transport unavailable in this build.');
  lanBusInit();
  const profile = store.profile || {};
  let welcome = null;
  let transportError = null;
  let waiter = null;
  const off = lanBusOn((ev) => {
    if (!ev || !ev.type) return;
    if (ev.type === 'message' && ev.from === 'host' && ev.data) {
      if (ev.data.t === 'welcome' && !welcome) { welcome = ev.data; if (waiter) waiter(); }
    } else if (ev.type === 'error') {
      transportError = String(ev.error || 'LAN error');
    }
  });
  try {
    let res = null;
    try { res = await window.pkrAPI.lan.join({ host, port: Number(port) || 41999 }); }
    catch (e) { throw new Error(friendlyJoinError(e && e.message)); }
    if (res && res.ok === false) throw new Error(friendlyJoinError(res.error));
    // say hello so the host can seat us
    try { window.pkrAPI.lan.send({ t: 'hello', name: profile.name || 'Player', flag: profile.flag || 'gb', avatar: profile.avatar || null }); }
    catch (e) { throw new Error('Could not send hello to the host.'); }
    // wait for welcome (the host sends it when the game starts)
    const t0 = Date.now();
    while (!welcome && Date.now() - t0 < welcomeTimeout) {
      if (transportError) throw new Error(friendlyJoinError(transportError));
      await delay(80);
    }
    if (!welcome) throw new Error('The host has not started the game yet.');
  } catch (e) {
    off();
    try { window.pkrAPI.lan.leave(); } catch (e2) { /* ignore */ }
    throw e;
  }
  off();
  const session = new LanGuestSession(welcome, { host, port });
  store.session = session;
  session.start();
  log(`lan guest joined: seat ${session.seat} "${session.tableName}" ${session.variant} host=${host}:${port}`);
  return session;
}

function friendlyJoinError(msg) {
  const m = String(msg || '');
  if (/ECONNREFUSED|refused|not reachable|timeout|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|no route/i.test(m)) {
    return 'Could not reach the host — check the IP address and that the host is still hosting.';
  }
  if (/full/i.test(m)) return 'That table is full.';
  return 'Could not join the game' + (m ? ': ' + m : '.');
}

export function lanSend(obj) {
  try { if (lanAvailable()) window.pkrAPI.lan.send(obj); } catch (e) { log('lan.send: ' + (e && e.message)); }
}

// ── guest session ────────────────────────────────────────────────────────────
export class LanGuestSession {
  constructor(welcome, { host, port } = {}) {
    const cfg = welcome.cfg || {};
    this.isGuest = true;
    this.isLanHost = false;
    this.kind = 'lan';
    this.cashLike = true;
    this.seat = Number(welcome.you && welcome.you.seat != null ? welcome.you.seat : 1);
    this.host = host; this.port = port;
    this.tableName = cfg.tableName || 'LAN Table';
    this.variant = cfg.variant || 'NLHE';
    this.variantName = cfg.variantName || (VARIANT_INFO[this.variant] || {}).name || this.variant;
    this.stakesLabel = cfg.stakesLabel || '';
    this.blinds = { sb: Number(cfg.blinds && cfg.blinds.sb) || 0.05, bb: Number(cfg.blinds && cfg.blinds.bb) || 0.1 };
    this.ante = Number(cfg.ante) || 0;
    this.maxSeats = Number(cfg.maxSeats) || 6;
    this.room = cfg.room || 'lounge';
    this.hph = Number(cfg.hph) || 72;
    this.hostName = cfg.hostName || 'Host';
    this.settings = { showOdds: !!(store.settings && store.settings.showOdds) };

    this.closed = false;
    this.destroyed = false;
    this.handNo = 0;
    this.q = [];
    this.pumping = false;
    this.qErrors = [];
    this.leaks = [];
    this.chatReceived = [];
    this.emoteReceived = 0;
    this.hostCloseReason = '';

    // mirror state
    this.seatMeta = new Array(this.maxSeats).fill(null);
    this.stacks = new Array(this.maxSeats).fill(null);
    this.seatVoice = new Map();
    const prof = store.profile || {};
    for (let i = 0; i < this.maxSeats; i++) {
      const m = cfg.seatMeta ? cfg.seatMeta[i] : null;
      if (m) {
        // only validated catalog configs (AvatarConfig v2) cross the wire and reach the world
        const av = m.avatar ? normalizeAvatar(m.avatar) : null;
        this.seatMeta[i] = { seat: i, name: m.name || 'Player', flag: m.flag || 'gb', avatar: av, voice: m.voice || null, isHero: i === this.seat };
        const v = i === this.seat ? normalizeVoice(prof.avatar && prof.avatar.voice, avatarGender(prof.avatar))
          : (m.voice ? normalizeVoice(m.voice, av ? avatarGender(av) : 'm') : botVoiceFor(i, {}));
        this.seatVoice.set(i, v);
      }
      this.stacks[i] = cfg.stacks && cfg.stacks[i] != null ? Number(cfg.stacks[i]) : null;
    }
    this.peeked = false;
    this.prevBoardLen = 0;
    this.heroTurnSpoke = false;
    this.turbo = false;
    this.folded = new Set();
    this.status = new Array(this.maxSeats).fill('');
    this.bets = new Array(this.maxSeats).fill(0);
    this.lastAction = new Array(this.maxSeats).fill(null);
    this.board = [];
    this.heroCards = [];
    this.reveals = [];
    this.pot = 0;
    this.maxBet = 0;
    this.actorsTurn = -1;
    this.heroFolded = false;
    this.preHandHeroStack = this.stacks[this.seat] || 0;
    this.heroStackStart = this.preHandHeroStack;
    this.heroStr = { name: '', winPct: null };
    this.legal = null;
    this.waitingHero = null;
    this.waitingResolve = null;
    this.heroDeadline = 0;
    this.heroTimerRaf = 0;
    this.heroAutoTimer = null;
    this.heroAuto = null;
    this.heroAutoDelay = 120;
    this.lastBanner = null;
    this.lastHand = null;
    this.wTimeout = 6000;
    this.heroAuto = null;
    this.streetGuess = '';
    // F4: public reveal handling + the guest's own Show / Don't show choice after a won hand without showdown
    this.publicRevealed = new Set();      // seats whose cards are face-up for the guest this hand
    this.showChoice = null;               // { handNo, pending, timer } while the guest may show
    this.showChoiceMs = 0;                // test knob: 0 → 6000 ms
    this.pendingShowAck = null;           // F5: { handNo, cards, name, timer } — Show requested, waiting for the host
    this.showAckMs = 0;                   // test knob: 0 → 8000 ms
    this.showAckTimeout = false;
    this.lastShowChoice = null;           // { handNo, show }
    this.onSend = null;                   // test seam: optional transport override (default: lanSend → pkrAPI.lan.send)
    this.heroSitToastUntil = 0;

    this.hud = new TableHud(this);
    this.bindHud();
    this.offBus = lanBusOn((ev) => this.onBus(ev));
    this.handlers = {
      handStart: (p) => this.onHandStart(p),
      blinds: (p) => this.onBlinds(p),
      hole: (p) => this.onHole(p),
      turn: (p) => this.onTurn(p),
      acted: (p) => this.onActed(p),
      street: (p) => this.onStreet(p),
      reveal: (p) => this.onReveal(p),
      showdown: (p) => this.onShowdown(p),
      handEnd: (p) => this.onHandEnd(p),
    };
  }

  /** Outgoing message to the host (heroAct / heroChat / emote / show choice). */
  send(obj) {
    if (typeof this.onSend === 'function') { try { return this.onSend(obj); } catch (e) { log('guest onSend: ' + (e && e.message)); } }
    lanSend(obj);
  }

  /**
   * F4: the state the action panel reads for the hero's amounts (call = min(due, stack), all-in labels).
   * The HUD keeps the hero at index 0 (the guest's own seat is `this.seat` on the wire).
   */
  hudActionState() {
    const stack = this.stacks[this.seat];
    return {
      seats: [{ index: 0, name: (store.profile && store.profile.name) || 'You', stack: stack == null ? null : (Number(stack) || 0), bet: Number(this.bets[this.seat]) || 0, isHero: true }],
      currentBet: Number(this.maxBet) || 0,
      pot: this.potTotal(),
      street: this.streetGuess || 'preflop',
    };
  }

  bb() { return this.blinds.bb; }
  isCash() { return true; }
  // ── fidelity: voices ─────────────────────────────────────────────────────
  voiceOf(seat) { return this.seatVoice.get(seat) || (Number(seat) === this.seat ? normalizeVoice((store.profile && store.profile.avatar && store.profile.avatar.voice), avatarGender(store.profile && store.profile.avatar)) : botVoiceFor(seat, {})); }
  dealer(line) { if (line) dealerVoice(line); }
  sayVoice(seat, base) { if (base) playerVoice(this.voiceOf(seat), base); }
  // logical engine seat → visual chair index: the guest always sits at the bottom-centre chair
  v(seat) { const n = this.maxSeats; const s = Number(seat) || 0; return (((s - this.seat) % n) + n) % n; }
  vSeatMeta() { const out = new Array(this.maxSeats).fill(null); for (let s = 0; s < this.maxSeats; s++) out[this.v(s)] = this.seatMeta[s]; return out; }
  vStacks() { const out = new Array(this.maxSeats).fill(null); for (let s = 0; s < this.maxSeats; s++) out[this.v(s)] = this.stacks[s] == null ? null : this.stacks[s]; return out; }
  vSeatsWorld() {
    const profile = store.profile || {};
    return this.vSeatMeta().map((m) => (m ? {
      name: m.name, flag: m.flag || 'gb', isHero: m.seat === this.seat,
      avatarConfig: m.avatar || (m.seat === this.seat ? (profile.avatar || null) : null),
    } : null));
  }
  tick() { /* the guest has no tournament clock */ }
  err(where, e) { const m = `${where}: ${(e && e.message) || e}`; this.qErrors.push(m); log('guest error ' + m); }
  wTimeoutMs() { return (store.settings && store.settings.tableSpeed === 'fast') ? 2500 : this.wTimeout; }

  async w(method, ...args) {
    const world = store.world;
    if (!world || !store.worldAvailable || typeof world[method] !== 'function') return undefined;
    try {
      const p = world[method](...args);
      if (p && typeof p.then === 'function') return await Promise.race([p.catch((e) => { this.err('world.' + method, e); return undefined; }), delay(this.wTimeoutMs())]);
      return p;
    } catch (e) { this.err('world.' + method, e); return undefined; }
  }

  nowait(method, ...args) {
    const world = store.world;
    if (!world || !store.worldAvailable || typeof world[method] !== 'function') return;
    try { const p = world[method](...args); if (p && typeof p.catch === 'function') p.catch(() => {}); } catch (e) { /* ignore */ }
  }

  // ── HUD wiring ───────────────────────────────────────────────────────────
  bindHud() {
    const hud = this.hud;
    hud.onAction = (action, amount) => this.heroAct(action, amount);
    // F4: sitting out is a host-only feature; the strip toggle must never clear the action buttons or the
    // waiting panel of an active guest turn (it only shows a calm toast)
    hud.onSitOut = () => { toast('Sitting out is not available in LAN games.', 'info', 2400); };
    hud.onShowChoice = (show) => this.answerShowChoice(show);
    hud.onChat = (text) => this.heroChat(text);
    hud.onEmote = (id, target) => this.heroEmote(id, target);
    hud.onLeave = () => this.requestLeave();
    hud.onAddChips = () => { toast('Adding chips is not available in LAN games.', 'info', 2400); };
    hud.onHelp = () => emit('open-help');
    hud.onCamera = (preset) => { this.nowait('setCameraPreset', preset); };
    hud.onDynamicCamera = (on) => {
      if (!store.settings) return;
      store.settings.dynamicCamera = !!on;
      try { saveSettings(); } catch (e) { /* ignore */ }
      emit('apply-settings', { camera: true });
      this.nowait('setDynamicCamera', !!on);
    };
    hud.onInterface = () => { /* HUD toggles its own panels */ };
    hud.setKind('lan');
    hud.setMoneyMode(true);
  }

  // ── start (world + hud) ──────────────────────────────────────────────────
  async start() {
    const profile = store.profile || {};
    this.updateHeader();
    this.hud.setPlayers(this.playerRows(-1));
    this.hud.setInfo(this.infoRows());
    this.updateHeroPanel();
    this.hud.setHandNo(0);
    this.hud.chatLine('sys', '', `You joined ${this.tableName} — ${this.variantName}. Seat ${this.seat + 1}.`);
    this.hud.chatLine('sys', '', `Blinds ${fmtStakes(this.blinds.sb, this.blinds.bb)}. Play money only — good luck!`);
    this.hud.showWaiting('the first hand');

    const world = store.world;
    if (store.worldAvailable && world) {
      try {
        if (typeof world.showTable === 'function') {
          const p = world.showTable(this.room, this.maxSeats);
          if (p && typeof p.then === 'function') await Promise.race([p.catch(() => {}), delay(7000)]);
        }
        if (typeof world.enableDealer === 'function') { try { world.enableDealer(true); } catch (e) { /* ignore */ } }
        if (typeof world.setSeats === 'function') world.setSeats(this.vSeatsWorld());
        if (typeof world.setStacks === 'function') world.setStacks(this.vStacks());
        if (typeof world.setDealer === 'function') world.setDealer(-1);
        if (typeof world.setActive === 'function') world.setActive(-1);
        if (typeof world.setSpeed === 'function') world.setSpeed(store.settings.tableSpeed === 'fast' ? 1.6 : 1);
        if (typeof world.setFourColorDeck === 'function') world.setFourColorDeck(!!store.settings.fourColorDeck);
        if (typeof world.setCameraPreset === 'function') world.setCameraPreset('hero');
        // setCameraPreset switches the director off → re-enable the dynamic camera afterwards
        if (typeof world.setDynamicCamera === 'function') world.setDynamicCamera(!!store.settings.dynamicCamera);
        if (typeof world.setPot === 'function') world.setPot(0);
      } catch (e) { log('guest world setup: ' + (e && e.message)); }
    }
    if (store.audio && store.audioAvailable && typeof store.audio.startAmbient === 'function') {
      try { store.audio.startAmbient(this.room); } catch (e) { /* ignore */ }
    }
    stopVoices();
    ensureVoicesLoaded().catch(() => {});
    try { await loadEvaluator(); } catch (e) { /* ignore */ }
    emit('lan-guest-started', { seat: this.seat });
  }

  // ── transport events ─────────────────────────────────────────────────────
  onBus(ev) {
    if (this.closed || !ev || !ev.type) return;
    if (ev.type === 'message' && ev.from === 'host' && ev.data && typeof ev.data === 'object') { this.onHostMessage(ev.data); return; }
    if (ev.type === 'closed') { this.onDisconnected('The connection to the host was lost.', false); return; }
    if (ev.type === 'error') {
      const m = String(ev.error || '');
      if (/ECONNRESET|EPIPE|socket|closed/i.test(m)) this.onDisconnected('The connection to the host was lost.', false);
    }
  }

  onHostMessage(d) {
    if (this.closed) return;
    const t = d.t;
    if (t === 'ev') {
      // leak guard: a hole event for another seat must never arrive
      if (d.e === 'hole' && d.p && Number(d.p.seat) !== this.seat) {
        this.leaks.push({ at: Date.now(), type: 'hole', seat: Number(d.p.seat) });
        log('LEAK: hole event for seat ' + d.p.seat + ' (mine ' + this.seat + ')');
        return;
      }
      if (d.e === 'turn' && d.p && Number(d.p.seat) !== this.seat && d.p.legal) {
        this.leaks.push({ at: Date.now(), type: 'turn-legal', seat: Number(d.p.seat) });
        log('LEAK: legal for seat ' + d.p.seat);
        return;
      }
      this.q.push({ type: d.e, p: d.p || {} });
      this.pump();
      return;
    }
    if (t === 'seats') {
      const seats = Array.isArray(d.seats) ? d.seats : [];
      for (const s of seats) {
        if (s && (s.hole || s.cards)) { this.leaks.push({ at: Date.now(), type: 'seats-hole', seat: s.seat }); return; }
      }
      for (let i = 0; i < this.maxSeats; i++) {
        const s = seats[i] || null;
        if (s) {
          const prev = this.seatMeta[i] || {};
          const nav = s.avatar ? normalizeAvatar(s.avatar) : (prev.avatar || null);
          this.seatMeta[i] = { seat: i, name: s.name || prev.name || 'Player', flag: s.flag || prev.flag || 'gb', avatar: nav, voice: s.voice || prev.voice || null, isHero: i === this.seat };
          if (s.voice) this.seatVoice.set(i, normalizeVoice(s.voice, nav ? avatarGender(nav) : 'm'));
          if (s.stack != null) this.stacks[i] = Number(s.stack) || 0;
          this.status[i] = s.status === 'folded' ? 'folded' : (this.status[i] === 'winner' ? '' : this.status[i] || '');
          if (s.status === 'folded') this.folded.add(i);
        } else {
          this.seatMeta[i] = null; this.stacks[i] = null; this.folded.delete(i); this.status[i] = '';
        }
      }
      this.refreshSeatsInWorld();
      this.hud.setPlayers(this.playerRows(-1));
      this.updateHeroPanel();
      if (this.waitingHero && this.legal) {
        const sig = `${this.legal.callAmount || 0}|${this.stacks[this.seat] == null ? '' : this.stacks[this.seat]}|${this.bets[this.seat] || 0}|${this.maxBet || 0}`;
        if (sig !== this.showActionSig) { this.showActionSig = sig; this.hud.showAction(this.legal, this.hudActionState()); }
      }
      return;
    }
    if (t === 'chat') {
      const text = String(d.text || '').slice(0, 140);
      if (!text) return;
      this.chatReceived.push({ seat: d.seat, name: d.name || '', text, sys: !!d.sys });
      if (d.sys || d.seat === -1 || d.seat == null) this.hud.chatLine('sys', '', text);
      else if (Number(d.seat) === this.seat) { /* own echo from the host — already shown locally */ }
      else {
        const mine = Number(d.seat) === this.seat;
        this.hud.chatLine(mine ? 'hero' : 'other', mine ? ((store.profile && store.profile.name) || 'You') : (d.name || this.seatName(d.seat)), text);
        this.nowait('say', this.v(Number(d.seat)), text, 4);
      }
      return;
    }
    if (t === 'emote') {
      const id = String(d.id || '');
      const em = EMOTES.find((e) => e.id === id);
      const seat = Number(d.seat);
      if (!em || !(seat >= 0)) return;
      if (seat === this.seat) return;            // own emote echo — played locally
      if (seat !== this.seat) this.emoteReceived += 1;
      const tg = (d.target != null && Number.isFinite(Number(d.target))) ? Number(d.target) : null;
      const tgSeat = tg != null && tg >= 0 ? tg : null;
      const tgtName = tgSeat != null ? this.seatName(tgSeat) : '';
      this.nowait('emote', this.v(seat), id, tgSeat != null ? this.v(tgSeat) : null);
      this.emoteTargets = (this.emoteTargets || 0) + (tgSeat != null ? 1 : 0);
      this.hud.chatLine('emote', seat === this.seat ? ((store.profile && store.profile.name) || 'You') : this.seatName(seat), `${em.emoji} ${em.label}${tgSeat != null ? ' → ' + tgtName : ''}`);
      if (EMOTE_VOICE[id]) this.sayVoice(seat, EMOTE_VOICE[id]);
      return;
    }
    if (t === 'error') {
      const msg = String(d.message || 'LAN error');
      this.onDisconnected(msg, true, 'LAN error');
      return;
    }
    if (t === 'closed') {
      const reason = String(d.reason || 'The host ended the game.');
      this.onDisconnected(reason, true, 'Host ended the game');
      return;
    }
    // welcome / started / seats handled elsewhere
  }

  onDisconnected(text, clean, title) {
    if (this.closed) return;
    this.hostCloseReason = text;
    this.closed = true;
    clearTimeout(this.nextTimer);
    clearTimeout(this.heroAutoTimer);
    this.stopHeroTimer();
    try { if (this.waitingResolve) { const r = this.waitingResolve; this.waitingResolve = null; this.waitingHero = null; r(); } } catch (e) { /* ignore */ }
    const settle = () => { this.cleanup(); emit('lan-guest-left', { reason: text }); };
    try {
      openModal({
        title: title || (clean ? 'Host ended the game' : 'Disconnected'),
        body: `<p>${escapeHtml(text)}</p><p class="muted">You have been returned to the lobby.</p>`,
        dismissible: false,
        buttons: [{ label: 'Back to lobby', kind: 'primary', value: 'ok' }],
        onClose: settle,
      });
    } catch (e) { settle(); }
  }

  cleanup() {
    if (this.destroyed) return;
    this.destroyed = true;
    try { if (this.offBus) this.offBus(); } catch (e) { /* ignore */ }
    try { if (lanAvailable()) window.pkrAPI.lan.leave(); } catch (e) { /* ignore */ }
    try { this.hud.destroy(); } catch (e) { /* ignore */ }
    stopVoices();
    if (store.audio && store.audioAvailable && typeof store.audio.stopAmbient === 'function') {
      try { store.audio.stopAmbient(); } catch (e) { /* ignore */ }
    }
  }

  // ── helpers ──────────────────────────────────────────────────────────────
  seatName(seat) { const m = this.seatMeta[seat]; return (m && m.name) || 'Player'; }
  seatFlag(seat) { const m = this.seatMeta[seat]; return (m && m.flag) || 'gb'; }
  seatLabel() {
    const s = this.stacks[this.seat];
    const stackTxt = s == null ? '' : `Stack ${fmtMoney2(Number(s) || 0)}`;
    const seatTxt = `Seat ${this.seat + 1}`;
    return stackTxt ? `${stackTxt} · ${seatTxt}` : seatTxt;
  }
  updateHeroPanel() {
    this.hud.setHero({
      cards: this.heroCards, strength: this.heroStr.name || '—', winPct: this.heroStr.winPct,
      seatLabel: this.heroCards.length ? this.seatLabel() : (this.stacks[this.seat] != null ? `Stack: ${fmtMoney2(Number(this.stacks[this.seat]) || 0)} · Seat ${this.seat + 1}` : `Seat ${this.seat + 1}`),
    });
  }
  updateHeroStrength() {
    try {
      const opp = Math.max(1, this.seatMeta.filter((m, i) => m && i !== this.seat && !this.folded.has(i)).length);
      const info = heroStrength(this.variant, this.heroCards, this.board, opp, !!(store.settings && store.settings.showOdds));
      this.heroStr = info || { name: '', winPct: null };
      this.updateHeroPanel();
    } catch (e) { log('guest strength: ' + (e && e.message)); }
  }
  playerRows(activeSeat = -1) {
    const rows = [];
    for (let i = 0; i < this.maxSeats; i++) {
      const m = this.seatMeta[i];
      if (!m) continue;
      rows.push({
        seat: i, name: m.name, flag: m.flag, stack: Number(this.stacks[i]) || 0, bet: Number(this.bets[i]) || 0,
        folded: this.folded.has(i) || this.status[i] === 'folded', out: this.status[i] === 'out',
        sitout: false, isHero: i === this.seat, active: i === activeSeat,
        lastAction: this.lastAction[i],
      });
    }
    return rows;
  }
  refreshSeatsInWorld() {
    const world = store.world;
    if (!store.worldAvailable || !world || typeof world.setSeats !== 'function') return;
    try {
      world.setSeats(this.vSeatsWorld());
      if (typeof world.setStacks === 'function') world.setStacks(this.vStacks());
    } catch (e) { /* ignore */ }
  }
  updateHeader() {
    const b = this.blinds;
    const humans = this.seatMeta.filter((m) => m && m.name).length;
    this.hud.setHeader(
      `<b>${fmtStakes(b.sb, b.bb)}</b> — ${this.tableName} — ${this.variantName} — LAN`,
      `${this.maxSeats} seats &middot; LAN guest &middot; seat ${this.seat + 1} &middot; host ${escapeHtml(this.hostName)} &middot; Play money`,
    );
  }
  infoRows() {
    const players = this.seatMeta.filter((m) => m).length;
    return [
      { k: 'Game', v: (VARIANT_INFO[this.variant] || {}).short || this.variant },
      { k: 'Blinds', v: fmtStakes(this.blinds.sb, this.blinds.bb), cls: 'gold' },
      { k: 'Players', v: `${players} / ${this.maxSeats}` },
      { k: 'H / HR', v: String(this.hph) },
      { k: 'Pot (est.)', v: fmtMoney2(this.potTotal()) },
    ];
  }

  // ── event pump ───────────────────────────────────────────────────────────
  async pump() {
    if (this.pumping || this.closed) return;
    this.pumping = true;
    try {
      while (this.q.length && !this.closed) {
        const ev = this.q.shift();
        const fn = this.handlers[ev.type];
        if (!fn) continue;
        try { await fn(ev.p || {}); } catch (e) { this.err('handle ' + ev.type, e); }
      }
    } finally { this.pumping = false; }
    if (!this.closed && this.q.length) this.pump();
  }

  /** QA issue 1 (guest): wipe the previous hand from the 3D table before the new deal. */
  async clearHandForNewHand() {
    this.bets.fill(0); this.maxBet = 0;
    const w = store.world;
    if (!store.worldAvailable || !w) return;
    if (typeof w.clearHand === 'function') { await this.w('clearHand'); return; }
    try { await this.w('collectBets'); } catch (e) { /* ignore */ }
    for (let s = 0; s < this.maxSeats; s++) {
      try { if (Array.isArray(w.bets) && w.bets[this.v(s)]) await this.w('bet', this.v(s), 0); } catch (e) { /* ignore */ }
    }
    try { if (Array.isArray(w.board) && w.board.length) await this.w('dealBoard', []); } catch (e) { /* ignore */ }
    try { await this.w('setPot', 0); } catch (e) { /* ignore */ }
  }

  async onHandStart(p) {
    // F4/F5: the next hand resolves an open Show choice as "don't show" (default) and abandons an unconfirmed request
    if (this.pendingShowAck) this.failShowAck();
    if (this.showChoice && this.showChoice.pending) this.answerShowChoice(false, true);
    this.showChoice = null;
    this.publicRevealed = new Set();
    if (this.hud && typeof this.hud.hideResult === 'function') this.hud.hideResult();
    await this.clearHandForNewHand();
    this.handNo = Number(p.handNo) || this.handNo + 1;
    this.heroStackStart = this.stacks[this.seat] == null ? 0 : Number(this.stacks[this.seat]) || 0;
    this.preHandHeroStack = this.heroStackStart;
    for (const seat of this.bets.keys()) { if (this.bets[seat]) await this.w('bet', this.v(seat), 0); }
    this.bets.fill(0); this.lastAction.fill(null);
    this.folded.clear(); this.status.fill('');
    this.board = []; this.heroCards = []; this.reveals = [];
    this.pot = 0; this.maxBet = 0; this.heroFolded = false; this.actorsTurn = -1;
    this.heroStr = { name: '', winPct: null };
    this.peeked = false;
    this.prevBoardLen = 0;
    this.heroTurnSpoke = false;
    this.dealer('d_new_hand');
    this.hud.setHandNo(this.handNo);
    this.hud.hideBanner();
    this.hud.setPlayers(this.playerRows(-1));
    this.hud.setInfo(this.infoRows());
    this.updateHeroPanel();
    this.nowait('setDealer', this.v(p.button));
    this.nowait('setPot', 0);
    for (let i = 0; i < this.maxSeats; i++) this.nowait('setStatus', i, '');
  }

  /** Chips on the table: collected pot + what is still in front of the seats (the engine's `pot`). */
  potTotal() {
    let t = Number(this.pot) || 0;
    for (let i = 0; i < this.maxSeats; i++) t += Number(this.bets[i]) || 0;
    return Math.round(t * 100) / 100;
  }
  /** Move the street bets into the collected pot (after world.collectBets() pulled the stacks in). */
  collectIntoPot() {
    let sum = 0;
    for (let i = 0; i < this.maxSeats; i++) sum += Number(this.bets[i]) || 0;
    this.bets.fill(0); this.maxBet = 0;
    this.pot = Math.round(((Number(this.pot) || 0) + sum) * 100) / 100;
    return this.pot;
  }

  async onBlinds(p) {
    for (const post of (p.posts || [])) {
      if (!post || post.seat == null) continue;
      const seat = Number(post.seat), amt = Number(post.amount) || 0;
      this.bets[seat] = Math.round(((this.bets[seat] || 0) + amt) * 100) / 100;
      if (this.stacks[seat] != null) this.stacks[seat] = Math.round(((Number(this.stacks[seat]) || 0) - amt) * 100) / 100;
      // REVIEW (Astra #3): this.pot holds COLLECTED chips only (like the engine's pot). Street bets live in this.bets
      // and are shown by the 3D world in front of the seats; collectBets() moves them into the pot exactly once.
      this.maxBet = Math.max(this.maxBet, this.bets[seat]);
      await this.w('bet', this.v(seat), this.bets[seat]);
    }
    await this.w('setStacks', this.vStacks());
    await this.w('setPot', this.pot);
    this.hud.setPlayers(this.playerRows(-1));
    this.updateHeroPanel();
    this.hud.setInfo(this.infoRows());
  }

  async onHole(p) {
    const seat = Number(p.seat);
    const cards = (p.cards || []).slice();
    if (seat !== this.seat) { this.leaks.push({ at: Date.now(), type: 'hole', seat }); return; }
    this.heroCards = cards;
    this.updateHeroPanel();
    await this.w('dealHole', this.v(seat), cards, true);
    this.updateHeroStrength();
    // peek at our own cards (camera close-up when the director is on; skipped in fast-forward tests)
    if (!this.peeked) {
      this.peeked = true;
      const w = store.world;
      if (!this.turbo && store.worldAvailable && w && typeof w.peekCards === 'function') {
        try { await this.w('peekCards', 0); } catch (e) { log('peekCards: ' + ((e && e.message) || e)); }
      }
    }
  }

  async onTurn(p) {
    const seat = Number(p.seat);
    this.actorsTurn = seat;
    this.hud.setPlayers(this.playerRows(seat));
    await this.w('setActive', this.v(seat));
    if (this.closed) return;
    if (seat !== this.seat) {
      this.hud.showWaiting(this.seatName(seat) + '…');
      return;
    }
    const legal = p.legal || null;
    if (!legal) { this.leaks.push({ at: Date.now(), type: 'turn-no-legal' }); return; }
    this.legal = legal;
    this.heroFolded = false;
    if (!this.heroTurnSpoke) { this.heroTurnSpoke = true; this.dealer('d_your_turn'); }
    this.hud.showAction(legal, this.hudActionState());
    this.showActionSig = `${legal.callAmount || 0}|${this.stacks[this.seat] == null ? '' : this.stacks[this.seat]}|${this.bets[this.seat] || 0}|${this.maxBet || 0}`;
    this.heroDeadline = Date.now() + HERO_TIME_MS;
    this.startHeroTimer(this.heroDeadline);
    if (typeof this.heroAuto === 'function') {
      clearTimeout(this.heroAutoTimer);
      this.heroAutoTimer = setTimeout(() => {
        if (this.closed || !this.waitingHero) return;
        let d = null;
        try {
          const seats = this.playerRows(-1).map((r) => ({ ...r, index: r.seat, hole: r.seat === this.seat ? this.heroCards.slice() : null }));
          d = this.heroAuto(legal, { seats, blinds: this.blinds, heroSeat: this.seat, street: this.streetGuess || 'preflop', pot: this.potTotal(), currentBet: this.maxBet });
        } catch (e) { log('guest heroAuto: ' + (e && e.message)); }
        if (!d) d = { action: legal.canCheck ? 'check' : 'fold' };
        this.heroAct(d.action, d.amount);
      }, Math.max(10, this.heroAutoDelay || 0));
    }
    await new Promise((res) => { this.waitingHero = res; this.waitingResolve = res; });
    this.actorsTurn = -1;
    clearTimeout(this.heroAutoTimer);
    this.stopHeroTimer();
  }

  async onActed(p) {
    const seat = Number(p.seat);
    const action = p.action;
    const to = Number.isFinite(Number(p.toAmount)) ? Number(p.toAmount) : 0;
    const amt = Number(p.amount) || 0;
    const allIn = !!p.allIn;
    // speaker voice
    const vBase = action === 'fold' ? 'fold' : action === 'check' ? 'check'
      : action === 'call' ? (allIn ? 'callallin' : 'call')
        : action === 'raise' ? (allIn ? 'allin' : 'raise')
          : action === 'bet' ? (allIn ? 'allin' : 'bet') : '';
    if (vBase) this.sayVoice(seat, vBase);
    const prevMax = Number(this.maxBet) || 0;   // outstanding bet BEFORE this action (bet vs raise wording)
    if (action === 'fold') {
      this.folded.add(seat);
      this.status[seat] = 'folded';
      if (seat === this.seat) this.heroFolded = true;
      await this.w('act', this.v(seat), 'fold');
      await this.w('muckHole', this.v(seat));
    } else if (action === 'check') {
      await this.w('act', this.v(seat), 'check');
    } else if (action === 'call' || action === 'raise' || action === 'bet') {
      // opening bet (no outstanding bet before this action) → 'bets $X', otherwise 'raises to $X' (REVIEW Astra #9)
      const isOpen = prevMax <= 0;
      const wAct = (action === 'raise' || action === 'bet') ? (isOpen ? 'bet' : 'raise') : action;
      await this.w('act', this.v(seat), allIn ? 'allin' : wAct);
      if (to > 0) await this.w('bet', this.v(seat), to);
      this.bets[seat] = to;
      this.maxBet = Math.max(this.maxBet, to);
      // pot stays the COLLECTED pot (this.bets holds the street bet — no double counting in the world pot)
      if (this.stacks[seat] != null) this.stacks[seat] = Math.max(0, Math.round(((Number(this.stacks[seat]) || 0) - amt) * 100) / 100);
    }
    this.lastAction[seat] = { action, amount: amt };
    if (seat === this.seat) this.hud.showWaiting('the table');
    // chat + history
    const nm = seat === this.seat ? ((store.profile && store.profile.name) || 'You') : this.seatName(seat);
    const who = seat === this.seat ? 'hero' : 'other';
    const m = (v) => fmtMoney2(v);
    let text;
    if (action === 'fold') text = 'folds';
    else if (action === 'check') text = 'checks';
    else if (action === 'call') text = `calls ${m(amt)}${allIn ? ' and is all in' : ''}`;
    else text = `${prevMax <= 0 ? 'bets' : 'raises to'} ${m(to)}${allIn ? ' and is all in' : ''}`;
    this.hud.chatLine('act', nm, text);
    await this.w('setStacks', this.vStacks());
    await this.w('setPot', this.pot);
    this.hud.setPlayers(this.playerRows(-1));
    this.updateHeroPanel();
    this.updateHeroStrength();
    this.hud.setInfo(this.infoRows());
  }

  async onStreet(p) {
    await this.w('collectBets');
    this.collectIntoPot();   // collected pot += street bets (once)
    this.folded.clear(); this.lastAction.fill(null);
    this.streetGuess = p.street;
    this.board = (p.board || []).slice();
    await this.w('dealBoard', this.board);
    const newCards = this.board.slice(this.prevBoardLen);
    this.prevBoardLen = this.board.length;
    for (const c of newCards) this.dealer('c_' + cardToStr(c));
    this.dealer(p.street === 'flop' ? 'd_flop' : p.street === 'turn' ? 'd_turn' : p.street === 'river' ? 'd_river' : '');
    await this.w('setPot', this.pot);
    const nm = { flop: 'FLOP', turn: 'TURN', river: 'RIVER' }[p.street] || String(p.street || '').toUpperCase();
    const boardTxt = this.board.map((c) => cardText(c)).join(' ');
    this.hud.chatLine('sys', '', `*** ${nm} *** [${boardTxt}]`);
    this.hud.handHistoryLine(`<b>${nm}</b> ${boardTxt}`);
    this.hud.setPlayers(this.playerRows(-1));
    this.hud.setInfo(this.infoRows());
    this.updateHeroStrength();
  }

  revealHandsForBanner(winSeats) {
    const list = [];
    for (const r of this.reveals) {
      list.push({
        name: r.seat === this.seat ? 'You' : this.seatName(r.seat),
        cards: (r.cards || []).slice(), handName: r.handName || '', win: winSeats ? winSeats.includes(r.seat) : false,
      });
    }
    return list;
  }

  /**
   * F4: public reveal event from the host (a hand shown after a won hand, a bot's show, an all-in reveal).
   * Only public cards arrive here; the guest turns them face-up for the seats that are not its own.
   */
  async onReveal(p) {
    const seats = Array.isArray(p && p.seats) ? p.seats : [];
    for (const r of seats) {
      const seat = Number(r && r.seat), cards = (r && Array.isArray(r.cards)) ? r.cards.slice() : [];
      if (!(seat >= 0) || seat >= this.maxSeats || cards.length < 2) continue;
      if (!this.reveals.some((x) => x.seat === seat)) this.reveals.push({ seat, cards, handName: '' });
      if (seat === this.seat) {
        // F5: the host confirmed our Show (public reveal for our own seat) — only now "You show"
        this.publicRevealed.add(seat);
        if (this.pendingShowAck) this.confirmShowAck();
        continue;
      }
      if (this.publicRevealed.has(seat)) continue;
      this.publicRevealed.add(seat);
      await this.w('revealHole', this.v(seat), cards);
      this.nowait('act', this.v(seat), 'show');
      this.hud.chatLine('sys', '', `${this.seatName(seat)} shows`);
    }
    this.updateHeroStrength();
    this.hud.setPlayers(this.playerRows(-1));
  }

  async onShowdown(p) {
    this.dealer('d_showdown');
    await this.w('collectBets');   // QA issue 1: unconditional — no-op when nothing is out there
    this.collectIntoPot();
    this.reveals = (p.reveals || []).map((r) => ({ seat: Number(r.seat), cards: (r.cards || []).slice(), handName: (r.hand && r.hand.name) || '' }));
    for (const r of this.reveals) {
      if (r.seat === this.seat || this.publicRevealed.has(r.seat)) continue;   // already face-up from an earlier reveal
      this.publicRevealed.add(r.seat);
      await this.w('revealHole', this.v(r.seat), r.cards);
      this.nowait('act', this.v(r.seat), 'show');
    }
    for (const r of this.reveals) {
      const nm = r.seat === this.seat ? 'You' : this.seatName(r.seat);
      this.hud.handHistoryLine(`<b>Showdown</b> ${nm}: ${r.cards.map(cardText).join(' ')}${r.handName ? ' — ' + r.handName : ''}`);
    }
    this.hud.showBanner({ text: 'Showdown', sub: '', kind: 'info', hands: this.revealHandsForBanner(null), duration: 2400 });
    this.updateHeroStrength();
    this.hud.setPlayers(this.playerRows(-1));
    await delay(350);
  }

  async onHandEnd(p) {
    const winners = (p.winners || []).slice();
    const winSeats = winners.map((w) => Number(w.seat));
    const stacks = (p.stacks || []).slice();
    const totalWin = winners.reduce((a, w) => a + (Number(w.amount) || 0), 0);
    const heroPotWon = winners.filter((w) => Number(w.seat) === this.seat).reduce((a, w) => a + (Number(w.amount) || 0), 0);
    const heroWon = winSeats.includes(this.seat);
    const wentToShowdown = !!p.wentToShowdown || this.reveals.length > 1;

    await this.w('collectBets');   // QA issue 1: unconditional
    this.collectIntoPot();
    this.nowait('setPot', this.pot);
    // voices: dealer result + winner line
    if (winners.length > 1) this.dealer('d_split');
    else if (heroWon) this.dealer('d_win_you');
    else if (winners.length) this.dealer('d_wins');
    const winBase = totalWin >= 30 * this.bb() ? 'win_big' : 'win';
    if (heroWon) this.sayVoice(this.seat, winBase);
    else if (winSeats.length) this.sayVoice(winSeats[0], winBase);
    {
      const winAmounts = winners.map((w) => Math.round((Number(w.amount) || 0) * 100) / 100);
      let takesAmounts = false;
      try {
        const w = store.world;
        if (store.worldAvailable && w && typeof w.awardPot === 'function') {
          const mm = Function.prototype.toString.call(w.awardPot).match(/awardPot\s*\(([^)]*)\)/);
          const nn = mm ? mm[1].split(',').map((x) => x.trim()).filter(Boolean).length : (w.awardPot.length || 0);
          takesAmounts = nn >= 2;
        }
      } catch (e) { /* ignore */ }
      if (takesAmounts) await this.w('awardPot', winSeats.map((s) => this.v(s)), winAmounts);
      else await this.w('awardPot', winSeats.map((s) => this.v(s)));
    }
    if (stacks.length) for (let i = 0; i < this.maxSeats; i++) { if (stacks[i] != null) this.stacks[i] = Number(stacks[i]) || 0; }
    await this.w('setStacks', this.vStacks());
    this.nowait('setActive', -1);
    for (const s of winSeats) { this.nowait('act', this.v(s), 'win'); this.nowait('setStatus', this.v(s), 'winner'); this.status[s] = 'winner'; }
    for (let i = 0; i < this.maxSeats; i++) {
      if (!this.seatMeta[i] || winSeats.includes(i) || this.folded.has(i)) continue;
      this.nowait('act', this.v(i), 'lose');
    }

    const heroNow = Number(this.stacks[this.seat]) || 0;
    const delta = Math.round((heroNow - (Number(this.heroStackStart) || 0)) * 100) / 100;
    const heroHandName = (this.reveals.find((r) => r.seat === this.seat) || {}).handName || '';
    let text, kind;
    if (!winners.length) { kind = 'info'; text = p.summary || 'Hand complete'; }
    else if (heroWon) {
      kind = 'win';
      text = `You win ${fmtMoney2(heroPotWon)}` + (winSeats.length > 1 ? ' (split pot)' : '');
      if (wentToShowdown && heroHandName) text += ` with ${heroHandName}`;
      else if (!wentToShowdown) text += ' — everyone folded';
    } else {
      kind = 'lose';
      const w0 = winners[0];
      const nm = this.seatName(Number(w0.seat));
      text = this.heroFolded ? `${nm} wins ${fmtMoney2(totalWin)}` : `You lose — ${nm} wins ${fmtMoney2(totalWin)}`;
      const wh = (this.reveals.find((r) => r.seat === Number(w0.seat)) || {}).handName;
      if (wentToShowdown && wh) text += ` with ${wh}`;
    }
    const hands = this.revealHandsForBanner(winSeats);
    const sub = p.summary && p.summary !== text ? String(p.summary).slice(0, 140) : '';
    this.hud.showBanner({ text, sub, kind, hands, duration: 4200 });
    this.lastBanner = { kind, text, hands, at: Date.now() };
    this.hud.handHistoryLine(`<b>${text}</b>`);
    // F4: the guest won without showdown → the same calm Show / Don't show choice as the host (default: don't show)
    if (heroWon && winners.length === 1 && heroPotWon > 0 && !wentToShowdown && this.heroCards.length) {
      const model = {
        kind: 'win', title: `You win ${fmtMoney2(heroPotWon)}`,
        lines: [{ text: 'from the main pot', cls: 'pot' }, { key: 'show', text: '', cls: 'show' }],
        hero: { cards: this.heroCards.slice(), faceDown: true },
        board: this.board.slice(), showChoice: true,
      };
      if (typeof this.hud.showResult === 'function') this.hud.showResult(model);
      this.showChoice = {
        handNo: this.handNo, pending: true,
        timer: setTimeout(() => { try { this.answerShowChoice(false, true); } catch (e) { /* ignore */ } }, this.showChoiceMs > 0 ? this.showChoiceMs : 6000),
      };
    }

    // guest stats + local hand history (no bankroll changes on the guest side)
    try {
      if (store.profile && store.profile.stats) {
        const stats = store.profile.stats;
        stats.handsPlayed = (stats.handsPlayed || 0) + 1;
        stats.lanPlayed = (stats.lanPlayed || 0) + 1;
        if (heroWon) {
          stats.handsWon = (stats.handsWon || 0) + 1;
          stats.biggestPot = Math.max(Number(stats.biggestPot) || 0, heroPotWon);
          if (wentToShowdown) { stats.showdownsWon = (stats.showdownsWon || 0) + 1; if (heroHandName) stats.bestHand = heroHandName; }
        }
        store.profile.points = (Number(store.profile.points) || 0) + (heroWon ? 5 : 1);
        saveProfile().catch(() => {});
      }
    } catch (e) { /* ignore */ }
    const result = this.heroFolded ? 'folded' : (delta > 0.004 ? 'won' : (delta < -0.004 ? 'lost' : 'even'));
    this.lastHand = { handNo: this.handNo, delta, text, result, hands, wentToShowdown, heroCards: this.heroCards.slice(), board: this.board.slice() };
    try {
      appendHand({ ts: Date.now(), table: this.tableName + ' (LAN)', variant: this.variant, stakes: this.stakesLabel || '', heroDelta: delta, result, heroCards: this.heroCards.slice(), board: this.board.slice(), summary: p.summary || text }).catch(() => {});
      emit('profile', store.profile);
    } catch (e) { /* ignore */ }
    this.pot = 0;
    this.hud.setPlayers(this.playerRows(-1));
    this.hud.setInfo(this.infoRows());
    this.updateHeroPanel();
    this.hud.showBetween({ sitOut: false, text: 'Waiting for the next hand…' });
  }

  // ── hero turn / actions ──────────────────────────────────────────────────
  startHeroTimer(deadline) {
    this.stopHeroTimer();
    const tick = () => {
      if (this.closed || !this.waitingHero) return;
      const left = deadline - Date.now();
      const frac = clamp(left / HERO_TIME_MS, 0, 1);
      try { this.hud.setTimer(frac, left < 8000); } catch (e) { /* ignore */ }
      if (left <= 0) {
        const l = this.legal || {};
        this.heroAct(l.canCheck ? 'check' : 'fold');
        return;
      }
      this.heroTimerRaf = requestAnimationFrame(tick);
    };
    this.heroTimerRaf = requestAnimationFrame(tick);
  }
  stopHeroTimer() { if (this.heroTimerRaf) { cancelAnimationFrame(this.heroTimerRaf); this.heroTimerRaf = 0; } }

  heroAct(action, amount) {
    if (this.closed || !this.waitingHero) return false;
    const legal = this.legal || {};
    if (action === 'fold' && !legal.canFold) return false;
    if (action === 'check' && !legal.canCheck) return false;
    if (action === 'call' && !legal.canCall) return false;
    if (action === 'raise' && !legal.canRaise) return false;
    let amt;
    if (action === 'raise') {
      const min = Number(legal.minRaiseTo), max = Number(legal.maxRaiseTo);
      amt = clamp(Number(amount) || min, min, Math.max(min, max));
      amt = Math.round(amt * 100) / 100;
    }
    const res = this.waitingHero; const r2 = this.waitingResolve;
    this.waitingHero = null; this.waitingResolve = null;
    this.stopHeroTimer();
    clearTimeout(this.heroAutoTimer);
    this.send({ t: 'act', handNo: this.handNo, action, amount: amt });
    this.hud.showWaiting('the table');
    try { res(r2); } catch (e) { /* ignore */ }
    return true;
  }

  /**
   * F4/F5: the guest answered Show / Don't show. Show only REQUESTS the reveal from the host (the host knows the
   * guest's cards as dealer and broadcasts the public reveal); the panel is resolved face-up and the chat says
   * "X shows" only when the host confirms with the reveal for our own seat (confirmShowAck). A choice that the
   * host never processed is never confirmed — it falls back to "didn't show" (failShowAck).
   * Don't show / timeout stay silent and immediate.
   */
  answerShowChoice(show, silent = false) {
    const sc = this.showChoice;
    if (!sc || !sc.pending) return false;
    if (sc.answered === 'show' && this.pendingShowAck) return false;      // one request per hand, no second answer while waiting
    const cards = this.heroCards.slice();
    const name = (this.seatMeta && this.seatMeta[this.seat] && this.seatMeta[this.seat].name) || (store.profile && store.profile.name) || 'You';
    if (show && cards.length) {
      sc.answered = 'show';
      clearTimeout(sc.timer);
      const ms = this.showAckMs > 0 ? this.showAckMs : 8000;
      this.pendingShowAck = {
        handNo: sc.handNo, cards: cards.slice(), name, silent: !!silent,
        timer: setTimeout(() => { try { this.failShowAck(); } catch (e) { /* ignore */ } }, ms),
      };
      this.send({ t: 'show', handNo: sc.handNo });
      return true;
    }
    sc.pending = false; sc.answered = 'hide';
    clearTimeout(sc.timer);
    this.lastShowChoice = { handNo: sc.handNo, show: false };
    if (typeof this.hud.resolveShowChoice === 'function') this.hud.resolveShowChoice(false);
    if (!silent) this.hud.chatLine('sys', '', `${name} doesn't show`);
    return true;
  }

  /** F5: the host confirmed our Show (the public reveal for our own seat arrived) — now claim "You show". */
  confirmShowAck() {
    const a = this.pendingShowAck;
    if (!a) return false;
    clearTimeout(a.timer);
    this.pendingShowAck = null;
    const sc = this.showChoice;
    if (sc) { sc.pending = false; sc.answered = 'show'; }
    this.publicRevealed.add(this.seat);
    this.lastShowChoice = { handNo: a.handNo, show: true };
    if (typeof this.hud.resolveShowChoice === 'function') this.hud.resolveShowChoice(true, a.cards);
    if (!a.silent) this.hud.chatLine('sys', '', `${a.name} shows`);
    return true;
  }

  /** F5: the host never confirmed the Show (timeout / next hand) — fall back to "didn't show", never claim it. */
  failShowAck() {
    const a = this.pendingShowAck;
    if (!a) return false;
    clearTimeout(a.timer);
    this.pendingShowAck = null;
    const sc = this.showChoice;
    if (sc) { sc.pending = false; sc.answered = 'hide'; }
    this.lastShowChoice = { handNo: a.handNo, show: false };
    this.showAckTimeout = true;
    if (typeof this.hud.resolveShowChoice === 'function') this.hud.resolveShowChoice(false);
    return true;
  }

  heroChat(text) {
    const t = String(text || '').trim().slice(0, 140);
    if (!t) return;
    const name = (store.profile && store.profile.name) || 'You';
    this.hud.chatLine('hero', name, t);
    this.nowait('say', this.v(this.seat), t, 4);
    this.send({ t: 'chat', text: t });
  }

  heroEmote(id, targetSeat = null) {
    const em = EMOTES.find((e) => e.id === id) || { emoji: '☺', label: String(id) };
    const name = (store.profile && store.profile.name) || 'You';
    const tg = (targetSeat != null && targetSeat !== '' && Number.isFinite(Number(targetSeat))) ? Number(targetSeat) : null;
    const tgtName = tg != null ? (tg === this.seat ? name : this.seatName(tg)) : '';
    this.nowait('emote', this.v(this.seat), id, tg != null ? this.v(tg) : null);
    this.hud.chatLine('emote', name, `${em.emoji} ${em.label}${tg != null ? ' → ' + tgtName : ''}`);
    if (EMOTE_VOICE[id]) this.sayVoice(this.seat, EMOTE_VOICE[id]);
    this.send({ t: 'emote', id, target: tg });
  }

  requestLeave() {
    if (this.closed) return;
    confirmModal('Leave table', `Leave <b>${this.tableName}</b> and return to the lobby?`, 'Leave table', () => {
      if (this.closed) return;
      this.send({ t: 'leave' });
      this.closed = true;
      clearTimeout(this.nextTimer);
      clearTimeout(this.heroAutoTimer);
      this.stopHeroTimer();
      this.cleanup();
      emit('lan-guest-left', { reason: 'left' });
    });
  }

  async leave(reason = 'left') {
    if (this.closed && this.destroyed) return;
    this.closed = true;
    this.cleanup();
    emit('lan-guest-left', { reason });
  }

  getDebugState() {
    return {
      kind: 'lan', isGuest: true, seat: this.seat, handNo: this.handNo, closed: this.closed,
      heroTurn: !!this.waitingHero, actorsTurn: this.actorsTurn, heroCards: this.heroCards.slice(), board: this.board.slice(),
      stacks: this.stacks.slice(), pot: this.pot, maxBet: this.maxBet, banner: this.lastBanner, lastHand: this.lastHand,
      leaks: this.leaks.length, leakDetails: this.leaks.slice(0, 5), errors: this.qErrors.slice(),
      showPending: !!(this.showChoice && this.showChoice.pending), lastShowChoice: this.lastShowChoice ? { ...this.lastShowChoice } : null,
      pendingShowAck: !!this.pendingShowAck, showAckTimeout: !!this.showAckTimeout,
      publicRevealed: Array.from(this.publicRevealed || []), reveals: this.reveals.map((r) => ({ seat: r.seat, n: (r.cards || []).length })),
      chatReceived: this.chatReceived.length, emoteReceived: this.emoteReceived, hostCloseReason: this.hostCloseReason,
      queue: this.q.length, pumping: this.pumping, players: this.playerRows(-1),
      seatMeta: this.seatMeta.map((m) => (m ? { seat: m.seat, name: m.name, flag: m.flag } : null)),
    };
  }
}

// ── small local helpers ──────────────────────────────────────────────────────
function escapeHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function saveSettingsSafe() { /* replaced by saveSettings import */ }

function confirmModal(title, html, okLabel, onOk) {
  try {
    openModal({
      title, body: `<p>${html}</p>`, dismissible: true,
      buttons: [{ label: 'Stay', kind: 'ghost', value: 'no' }, { label: okLabel, kind: 'danger', value: 'ok' }],
      onClose: (v) => { if (v === 'ok') onOk(); },
    });
  } catch (e) { onOk(); }
}
