// PKR — table session controller. Glue between PokerTable (engine events, synchronous) →
// async animation queue → PKRWorld animations → TableHud, plus bankroll/stats/hand-history,
// cash add-chips, Sit & Go and MTT flows.
import {
  store, emit, saveProfile, saveSettings, appendHand, getBankroll, addBankroll, log, normalizeVoice, normalizeAvatar, avatarGender,
} from './store.js';
import {
  fmtMoney, fmtMoney2, fmtChips, fmtNum, fmtStakes, cardToStr, cardText, delay, clamp, toast, openModal, confirmDialog,
} from './ui/widgets.js';
import { TableHud, EMOTES } from './ui/tableHud.js';
import { heroStrength, loadEvaluator } from './ui/strength.js';
import { mulberry32, VARIANT_INFO, makeBlindSchedule, skillLabel } from './ui/lobbyData.js';
import { dealerVoice, playerVoice, stopVoices, heroVoice, botVoiceFor, EMOTE_VOICE, ensureVoicesLoaded } from './ui/voice.js';

const HERO = 0;
const HERO_TIME_MS = 30000;
const LAN_TURN_MS = 45000;

// ── engine module loader (dynamic: modules are written in parallel) ─────────
let ENG = null;
export async function loadEngineModules(force = false) {
  if (ENG && !force) return ENG;
  const res = { PokerTable: null, Bot: null, BOTS: null, SitAndGo: null, Tournament: null, VARIANTS: null, evaluator: null, errors: [] };
  try { const m = await import('./engine/table.js'); res.PokerTable = m.PokerTable || null; if (!res.PokerTable) res.errors.push('table.js: no PokerTable export'); } catch (e) { res.errors.push('table.js: ' + (e && e.message)); }
  try { const m = await import('./engine/bot.js'); res.Bot = m.Bot || null; } catch (e) { res.errors.push('bot.js: ' + (e && e.message)); }
  try { const m = await import('./engine/botData.js'); res.BOTS = Array.isArray(m.BOTS) ? m.BOTS : null; } catch (e) { res.errors.push('botData.js: ' + (e && e.message)); }
  try {
    const m = await import('./engine/tournament.js');
    res.SitAndGo = m.SitAndGo || null; res.Tournament = m.Tournament || null;
    res.payouts = m.payouts || null; res.SNG_SCHEDULE = m.SNG_SCHEDULE || null;
  } catch (e) { res.errors.push('tournament.js: ' + (e && e.message)); }
  try { const m = await import('./engine/variants.js'); res.VARIANTS = m.VARIANTS || null; } catch (e) { res.errors.push('variants.js: ' + (e && e.message)); }
  try { const m = await import('./engine/evaluator.js'); if (m && typeof m.evaluateHoldem === 'function') res.evaluator = m; } catch (e) { res.errors.push('evaluator.js: ' + (e && e.message)); }
  if (res.evaluator) await loadEvaluator();
  ENG = res;
  return res;
}
export function engineAvailable() { return !!(ENG && ENG.PokerTable && ENG.Bot && ENG.BOTS); }

function safe(fn, def = null) { try { return fn(); } catch (e) { log('safe: ' + (e && e.message)); return def; } }
function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

export class TableSession {
  constructor(cfg) {
    Object.assign(this, {
      kind: cfg.kind, variant: cfg.variant, maxSeats: cfg.maxSeats, room: cfg.room,
      tableName: cfg.tableName, variantName: cfg.variantName, stakesLabel: cfg.stakesLabel,
      blinds: { ...cfg.blinds }, ante: cfg.ante || 0, hph: cfg.hph || 80, roomLabel: cfg.roomLabel || '',
      table: cfg.table, bots: cfg.botMap, seatFlags: cfg.seatFlags, seatNames: cfg.seatNames,
      sng: cfg.sng, mtt: cfg.mtt, sngEntry: cfg.sngEntry, mttEntry: cfg.mttEntry,
      startStack: cfg.startStack, buyIn: cfg.buyIn, rng: cfg.uiRng,
    });
    // cash-like tables: cash + LAN host (stack returns to bankroll, add chips, $ formatting)
    this.cashLike = cfg.kind === 'cash' || cfg.kind === 'lan';
    this.single = !!cfg.single;
    this.botSkill = cfg.botSkill || 'standard';
    this.isLanHost = cfg.kind === 'lan';
    this.lan = cfg.lanHost || null;            // { clients:[{clientId,seat,name,flag,avatar}], fillBots, send, broadcast, stop }
    this.lanFillBots = !!(this.lan && this.lan.fillBots);
    this.clientBySeat = new Map();             // seat → client object
    this.clientById = new Map();               // clientId → client object
    this.goneClients = new Set();              // clients that vanished mid-hand
    this.remoteWait = null;                    // { seat, clientId, legal, resolve }
    this.remoteTimer = null;
    this.lanDropped = 0;
    if (this.isLanHost && this.lan && Array.isArray(this.lan.clients)) {
      if (!this.seatVoice) this.seatVoice = new Map();
      for (const c of this.lan.clients) {
        if (!c || c.seat == null) continue;
        const rec = { clientId: c.clientId, seat: Number(c.seat), name: c.name || 'Player', flag: c.flag || 'gb', avatar: c.avatar ? normalizeAvatar(c.avatar) : null };
        this.clientBySeat.set(rec.seat, rec);
        this.clientById.set(rec.clientId, rec);
        this.seatNames[rec.seat] = rec.name;
        this.seatFlags[rec.seat] = rec.flag;
        // a LAN player brings their own voice with their avatar (fallback: deterministic)
        if (rec.avatar && rec.avatar.voice) this.seatVoice.set(rec.seat, normalizeVoice(rec.avatar.voice, avatarGender(rec.avatar)));
        else if (this.seatVoice && !this.seatVoice.has(rec.seat)) this.seatVoice.set(rec.seat, botVoiceFor(rec.seat, {}));
      }
    }
    this.hud = new TableHud(this);
    this.q = [];
    this.pumping = false;
    this.closed = false;
    this.finished = false;
    this.handNo = 0;
    this.state = safe(() => this.table.getState()) || { seats: [] };
    this.qErrors = [];
    this.legal = null;
    this.actorsTurn = -1;
    this.waitingHero = null;
    this.heroTimer = null;
    this.heroAutoTimer = null;
    this.nextHandTimer = null;
    this.heroDeadline = 0;
    this.sitOut = false;
    this.heroAuto = null;       // test/auto policy: function(legal, state) → {action, amount}
    this.heroAutoDelay = 400;
    this.streetBets = new Map();
    this.botHoles = new Map();
    this.board = [];
    this.heroCards = [];
    this.reveals = [];
    this.heroFolded = false;
    this.heroStackStart = 0;
    this.preHandHeroStack = 0;
    this.rebuyPromptShown = false;
    this.lastBanner = null;
    this.showdownAt = 0;
    this.lastHand = null;
    this.mttRemaining = cfg.mttRemaining || 0;
    this.mttFinalAnnounced = false;
    this.sngPlace = null;
    this.t0 = Date.now();
    this.sngLevel = null;
    this.mttLevel = null;
    this.mttLevelIdx = -1;
    this.wTimeout = (store.settings && store.settings.tableSpeed === 'fast') ? 2800 : 4800;
    this.heroStr = { name: '', winPct: null };
    this.handHistory = [];
    this.turbo = false;
    this.paceScale = 0.22;
    this.clockScale = 1;
    this.clockPerHand = 0;
    this.outsiderBusts = 0;
    this.refills = 0;
    // ── fidelity: voices + peek ────────────────────────────────────────────
    this.seatVoice = cfg.seatVoices || this.seatVoice || new Map();   // seat → voice id (m1..m8 / f1..f8)
    this.peeked = false;
    this.prevBoardLen = 0;
    this.heroTurnSpoke = false;
    this.bustSpoken = new Set();

    this.handlers = {
      handStart: (p) => this.onHandStart(p),
      blinds: (p) => this.onBlinds(p),
      hole: (p) => this.onHole(p),
      turn: (p) => this.onTurn(p),
      acted: (p) => this.onActed(p),
      street: (p) => this.onStreet(p),
      showdown: (p) => this.onShowdown(p),
      handEnd: (p) => this.onHandEnd(p),
      notEnoughPlayers: (p) => this.onNotEnoughPlayers(p),
    };
    this.bindHud();
    this.bindTable();
  }

  // ── wiring ────────────────────────────────────────────────────────────────
  bindHud() {
    const hud = this.hud;
    hud.onAction = (action, amount) => this.heroAct(action, amount);
    hud.onSitOut = (want) => this.setSitOut(want);
    hud.onChat = (text) => this.heroChat(text);
    hud.onEmote = (id) => this.heroEmote(id);
    hud.onLeave = () => this.requestLeave();
    hud.onAddChips = () => this.promptAddChips('manual');
    hud.onHelp = () => emit('open-help');
    hud.onCamera = (preset) => { this.nowait('setCameraPreset', preset); };
    hud.onDynamicCamera = (on) => {
      if (!store.settings) return;
      store.settings.dynamicCamera = !!on;
      saveSettings();
      emit('apply-settings', { camera: true });
      this.nowait('setDynamicCamera', !!on);
    };
    hud.onInterface = () => { /* HUD toggles its own panels */ };
    hud.setKind(this.kind);
    hud.setMoneyMode(this.cashLike);
  }

  bindTable() {
    const t = this.table;
    const push = (type) => (p) => {
      if (this.closed) return;
      if (this.isLanHost) this.lanEmitEvent(type, p);
      this.q.push({ type, p });
      this.pump();
    };
    for (const ev of ['handStart', 'blinds', 'hole', 'turn', 'acted', 'street', 'showdown', 'handEnd', 'notEnoughPlayers']) {
      try { t.on(ev, push(ev)); } catch (e) { log('table.on(' + ev + ') failed: ' + e.message); }
    }
  }

  // ── world helpers (async, timeout-guarded) ───────────────────────────────
  async w(method, ...args) {
    const world = store.world;
    if (!world || !store.worldAvailable || typeof world[method] !== 'function') return undefined;
    try {
      const p = world[method](...args);
      if (p && typeof p.then === 'function') {
        const guarded = p.catch((e) => { this.err('world.' + method, e); return undefined; });
        return await Promise.race([guarded, delay(this.wTimeout)]);
      }
      return p;
    } catch (e) { this.err('world.' + method, e); return undefined; }
  }
  nowait(method, ...args) {
    const world = store.world;
    if (!world || !store.worldAvailable || typeof world[method] !== 'function') return;
    try {
      const p = world[method](...args);
      if (p && typeof p.then === 'function') p.catch((e) => this.err('world.' + method, e));
    } catch (e) { this.err('world.' + method, e); }
  }
  err(where, e) {
    const msg = where + ': ' + ((e && e.message) || e);
    this.qErrors.push(msg);
    log('session error ' + msg);
  }

  // ── pump / queue ─────────────────────────────────────────────────────────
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
    } finally {
      this.pumping = false;
    }
    if (!this.closed && this.q.length) this.pump();
  }

  // ── pacing ──────────────────────────────────────────────────────────────
  /** Turbo mode (tests / fast-forward): compresses bot think time, between-hand delays and world speed. */
  setTurbo(on = true, paceScale = null) {
    this.turbo = !!on;
    this.paceScale = paceScale != null ? Math.max(0.001, Number(paceScale) || 0.22) : 0.22;
    if (store.worldAvailable && store.world && typeof store.world.setSpeed === 'function') {
      try { store.world.setSpeed(this.turbo ? 4 : (store.settings.tableSpeed === 'fast' ? 1.6 : 1)); } catch (e) { /* ignore */ }
    }
    this.wTimeout = this.turbo ? 1500 : ((store.settings && store.settings.tableSpeed === 'fast') ? 2800 : 4800);
    return this.turbo;
  }
  /** Test fast-forward: minimal pacing + world animations resolve almost immediately (not awaited visually). */
  setFastForward(scale = 0.02, wTimeout = 3) {
    this.turbo = true;
    this.paceScale = Math.max(0.001, Number(scale) || 0.02);
    this.wTimeout = Math.max(1, Number(wTimeout) || 3);
    if (store.worldAvailable && store.world && typeof store.world.setSpeed === 'function') {
      try { store.world.setSpeed(4); } catch (e) { /* ignore */ }
    }
    return this.turbo;
  }
  pace(ms) { return this.turbo ? Math.max(3, Math.round(ms * (this.paceScale || 0.22))) : ms; }

  // ── helpers ──────────────────────────────────────────────────────────────
  bb() { return (this.blinds && this.blinds.bb) || 1; }
  // ── fidelity: voices ─────────────────────────────────────────────────────
  voiceOf(seat) {
    const v = this.seatVoice.get(seat);
    if (v) return v;
    return seat === HERO ? heroVoice() : botVoiceFor(seat, {});
  }
  dealer(line) { if (line) dealerVoice(line); }
  sayVoice(seat, base) { if (base) playerVoice(this.voiceOf(seat), base); }
  chipStr(v) { return this.cashLike ? fmtMoney2(v) : fmtChips(v); }
  /** Hero stack label for the HUD hole-card panel: "Stack $5.00 · Seat 1" / "Stack: 1,500 · Seat 1". */
  heroSeatLabel(withCards) {
    const st = safe(() => this.table.getState());
    const hero = st && st.seats ? st.seats[HERO] : null;
    const stack = hero ? Number(hero.stack) || 0 : 0;
    const s = this.chipStr(stack);
    return (withCards ? `Stack ${s}` : `Stack: ${s}`) + ` · Seat ${HERO + 1}`;
  }
  updateHeroPanel() {
    this.hud.setHero({
      cards: this.heroCards, strength: this.heroStr.name || '—', winPct: this.heroStr.winPct,
      seatLabel: this.heroSeatLabel(this.heroCards.length > 0),
    });
  }
  blindsStr(b = this.blinds) { return this.cashLike ? fmtStakes(b.sb, b.bb) : `${fmtChips(b.sb)}/${fmtChips(b.bb)}`; }
  playerAt(seat) {
    const s = (this.state && this.state.seats && this.state.seats[seat]) || null;
    return { index: seat, name: (s && s.name) || this.seatNames[seat] || 'Player', flag: this.seatFlags[seat] || 'gb', stack: s ? s.stack : 0 };
  }
  isCash() { return this.kind === 'cash'; }
  elapsedSecs() {
    // hand-based clock (tests): deterministic tournament time per hand
    if (this.clockPerHand > 0) return Math.max(0, (this.handNo || 0) * this.clockPerHand);
    return Math.max(0, (Date.now() - this.t0) / 1000) * (this.clockScale > 0 ? this.clockScale : 1);
  }

  playerRows(activeSeat = -1) {
    const st = this.state || {};
    const seats = st.seats || [];
    const rows = [];
    for (let i = 0; i < seats.length; i++) {
      const s = seats[i];
      if (!s) continue;
      const out = !!s.out || s.status === 'out';
      rows.push({
        seat: i,
        name: s.name || this.seatNames[i] || 'Player',
        flag: this.seatFlags[i] || 'gb',
        stack: Number(s.stack) || 0,
        bet: Number(s.bet) || 0,
        folded: !!s.folded || s.status === 'folded',
        out,
        sitout: !!s.sittingOut || s.status === 'sitout',
        isHero: i === HERO || !!s.isHero,
        active: i === activeSeat,
      });
    }
    return rows;
  }

  aliveSeats() {
    const st = this.table.getState();
    return (st.seats || []).filter((s) => s && !s.out && s.status !== 'out' && (Number(s.stack) || 0) > 0);
  }
  activeOpponents() {
    const st = this.state || {};
    return Math.max(1, (st.seats || []).filter((s, i) => i !== HERO && s && !s.folded && !s.out && s.status !== 'out' && s.status !== 'folded').length);
  }

  // ── start ────────────────────────────────────────────────────────────────
  start() {
    this.updateHeader();
    this.hud.setPlayers(this.playerRows(-1));
    this.hud.setInfo(this.infoRows());
    this.updateHeroPanel();
    this.hud.setHandNo(0);
    this.hud.chatLine('sys', '', `Welcome to ${this.tableName} — ${this.variantName}.`);
    if (this.kind === 'cash' || this.kind === 'lan') this.hud.chatLine('sys', '', `Blinds ${this.blindsStr()}. Play money only — good luck!`);
    else if (this.kind === 'sng') this.hud.chatLine('sys', '', `Sit & Go — ${fmtNum(this.startStack)} starting chips, ${this.sngEntry ? this.sngEntry.paid : 2} places paid. Good luck!`);
    else this.hud.chatLine('sys', '', `${this.tableName} — ${fmtNum(this.mttEntry.entrants)} entrants, ${fmtNum(this.startStack)} starting chips. Good luck!`);
    if (this.isLanHost) this.lanWelcome();
    this.hud.showWaiting('the first hand');
    this.scheduleNextHand(this.pace(1100));
  }

  scheduleNextHand(ms) {
    if (this.closed || this.finished) return;
    clearTimeout(this.nextHandTimer);
    this.nextHandTimer = setTimeout(() => { if (!this.closed) this.startNextHand(); }, Math.max(50, ms));
  }

  applyBlinds() {
    let lvl = null;
    if (this.kind === 'sng' && this.sng) {
      const nextHand = this.handNo + 1;
      lvl = safe(() => this.sng.levelForHand(nextHand));
      if (lvl) {
        this.sngLevel = lvl;
        const changed = !this.blinds || lvl.sb !== this.blinds.sb || lvl.bb !== this.blinds.bb;
        this.blinds = { sb: lvl.sb, bb: lvl.bb };
        this.ante = lvl.ante || 0;
        if (changed && this.handNo > 0) {
          try { this.table.setBlinds({ sb: lvl.sb, bb: lvl.bb }, lvl.ante || 0); } catch (e) { this.err('setBlinds', e); }
          this.hud.chatLine('sys', '', `Blinds are now ${this.blindsStr()}. Level ${lvl.level || ''}`);
          emit('levelup');
        } else if (changed && this.handNo === 0) {
          // first hand uses the table's initial blinds
          this.blinds = { sb: this.blinds.sb, bb: this.blinds.bb };
        }
      }
    } else if (this.kind === 'mtt' && this.mtt) {
      lvl = safe(() => this.mtt.currentLevel(this.elapsedSecs()));
      if (lvl) {
        const changed = !this.blinds || lvl.sb !== this.blinds.sb || lvl.bb !== this.blinds.bb;
        this.blinds = { sb: lvl.sb, bb: lvl.bb };
        this.ante = lvl.ante || 0;
        if (changed && this.handNo > 0) {
          try { this.table.setBlinds({ sb: lvl.sb, bb: lvl.bb }, lvl.ante || 0); } catch (e) { this.err('setBlinds', e); }
          this.hud.chatLine('sys', '', `Blinds are now ${this.blindsStr()}. Level ${lvl.level}`);
          emit('levelup');
        }
        this.mttLevel = lvl;
        this.mttLevelIdx = lvl.level;
      }
    }
  }

  startNextHand() {
    if (this.closed || this.finished) return;
    if (this.sitOut) { this.hud.showBetween({ sitOut: true }); return; }
    if (store.session !== this) return;
    this.applyBlinds();
    if (this.cashLike) this.cashTopUpBots();
    if (this.isLanHost) { this.lanPruneGone(); this.lanRefillBots(); this.lanTopUpClients(); }
    if (this.kind === 'sng' && this.checkSngEnd()) return;
    if (this.kind === 'mtt') {
      if (this.mttAfterHand()) return;
      this.mttRefillTable();
    }
    const st = safe(() => this.table.getState());
    const hero = st && st.seats ? st.seats[HERO] : null;
    this.preHandHeroStack = hero ? Number(hero.stack) || 0 : 0;
    this.heroFolded = false;
    try {
      this.table.startHand();
    } catch (e) {
      this.err('startHand', e);
      if (e && /notEnough|players/i.test(String(e.message || ''))) {
        this.onNotEnoughPlayers({});
      } else {
        this.scheduleNextHand(2000);
      }
    }
  }

  // ── engine events ────────────────────────────────────────────────────────
  async onHandStart(p) {
    const st = this.table.getState();
    this.state = st;
    this.handNo = p.handNo || this.handNo + 1;
    this.heroStackStart = this.preHandHeroStack;
    // clear any chips that stayed in front of seats (e.g. after a cancelled hand or fold-out)
    for (const seat of Array.from(this.streetBets.keys())) await this.w('bet', seat, 0);
    this.streetBets.clear();
    this.botHoles.clear();
    this.board = [];
    this.heroCards = [];
    this.reveals = [];
    this.heroFolded = false;
    this.actorsTurn = -1;
    this.heroStr = { name: '', winPct: null };
    this.peeked = false;
    this.prevBoardLen = 0;
    this.heroTurnSpoke = false;
    this.dealer('d_new_hand');
    this.hud.setHandNo(this.handNo);
    this.hud.hideBanner();
    this.hud.setPlayers(this.playerRows(-1));
    this.hud.setInfo(this.infoRows());
    this.updateHeader();
    this.nowait('setDealer', p.button);
    this.nowait('setPot', 0);
    for (let i = 0; i < this.maxSeats; i++) this.nowait('setStatus', i, '');
    this.updateHeroPanel();
  }

  async onBlinds(p) {
    const posts = (p.posts || []).slice();
    for (const post of posts) {
      if (post == null || post.seat == null) continue;
      const prev = this.streetBets.get(post.seat) || 0;
      const next = Math.round((prev + (Number(post.amount) || 0)) * 100) / 100;
      this.streetBets.set(post.seat, next);
      await this.w('bet', post.seat, next);
    }
    const st = this.table.getState();
    this.state = st;
    await this.w('setStacks', st.seats.map((s) => (s ? s.stack : null)));
    this.hud.setPlayers(this.playerRows(-1));
    this.updateHeroPanel();
  }

  async onHole(p) {
    const seat = p.seat;
    const cards = (p.cards || []).slice();
    if (seat === HERO) {
      this.heroCards = cards;
      this.updateHeroPanel();
      await this.w('dealHole', seat, cards, true);
      this.updateHeroStrength();
      // PKR moment: the hero peeks at their hole cards (camera close-up when the director is on)
      if (!this.peeked) {
        this.peeked = true;
        const w = store.world;
        if (!this.turbo && store.worldAvailable && w && typeof w.peekCards === 'function') {
          try { await this.w('peekCards', HERO); } catch (e) { log('peekCards: ' + ((e && e.message) || e)); }
        }
      }
    } else {
      this.botHoles.set(seat, cards);
      await this.w('dealHole', seat, cards, false);
    }
  }

  async onTurn(p) {
    const seat = p.seat;
    const legal = p.legal || safe(() => this.table.legalFor(seat));
    const st = this.table.getState();
    this.state = st;
    this.legal = legal;
    this.actorsTurn = seat;
    this.hud.setPlayers(this.playerRows(seat));
    this.updateHeader();
    await this.w('setActive', seat);
    if (this.closed) return;
    if (seat === HERO) {
      this.heroFolded = false;
      if (!this.heroTurnSpoke) { this.heroTurnSpoke = true; this.dealer('d_your_turn'); }
      this.hud.showAction(legal, st);
      this.heroDeadline = Date.now() + HERO_TIME_MS;
      this.startHeroTimer(this.heroDeadline);
      if (typeof this.heroAuto === 'function' && !this.sitOut) {
        clearTimeout(this.heroAutoTimer);
        this.heroAutoTimer = setTimeout(() => {
          if (this.closed || !this.waitingHero) return;
          let d = null;
          try { d = this.heroAuto(legal, this.table.getState()); } catch (e) { this.err('heroAuto', e); }
          if (!d) d = { action: legal.canCheck ? 'check' : 'fold' };
          this.heroAct(d.action, d.amount);
        }, Math.max(10, this.heroAutoDelay || 0));
      }
      await new Promise((res) => { this.waitingHero = res; });
      this.actorsTurn = -1;
      clearTimeout(this.heroAutoTimer);
      this.stopHeroTimer();
      return;
    }
    // remote (LAN) player turn → wait for their `act` message (45 s auto check/fold)
    if (this.clientBySeat.has(seat)) {
      const c = this.clientBySeat.get(seat);
      this.hud.showWaiting(c.name + '…');
      this.nowait('act', seat, 'think');
      const d = await new Promise((resolve) => {
        this.remoteWait = { seat, clientId: c.clientId, legal, resolve };
        clearTimeout(this.remoteTimer);
        this.remoteTimer = setTimeout(() => {
          if (this.remoteWait && this.remoteWait.seat === seat) {
            log(`lan: seat ${seat} (${c.name}) timed out — auto ${legal.canCheck ? 'check' : 'fold'}`);
            this.resolveRemote(legal.canCheck ? 'check' : 'fold');
          }
        }, LAN_TURN_MS);
      });
      if (this.closed) return;
      this.actorsTurn = -1;
      this.doAct(seat, d.action, d.amount);
      return;
    }
    // bot turn
    const b = this.bots.get(seat);
    const name = this.playerAt(seat).name;
    this.hud.showWaiting(name);
    this.nowait('act', seat, 'think');
    const think = this.pace(900 + Math.floor(this.rng() * 1000));
    await delay(think);
    if (this.closed) return;
    let decision = null;
    if (b && b.bot && typeof b.bot.decide === 'function') {
      try {
        decision = b.bot.decide(this.table.getState(), legal, {
          handNo: this.handNo, street: (this.state && this.state.street) || '', bigBlind: this.bb(),
          heroName: (store.profile && store.profile.name) || 'Hero', rng: this.rng, skill: this.botSkill,
          hole: (this.botHoles.get(seat) || []).slice(),
        });
      } catch (e) { this.err('bot.decide', e); }
    }
    decision = this.sanitizeDecision(decision, legal);
    this.doAct(seat, decision.action, decision.amount);
  }

  sanitizeDecision(d, legal) {
    if (!legal) return { action: 'check' };
    let a = d && d.action;
    const ok = (x) => (x === 'fold' && legal.canFold) || (x === 'check' && legal.canCheck) || (x === 'call' && legal.canCall) || (x === 'raise' && legal.canRaise);
    if (!ok(a)) {
      if (legal.canCheck) a = 'check';
      else if (legal.canCall) a = 'call';
      else if (legal.canFold) a = 'fold';
      else if (legal.canRaise) a = 'raise';
      else a = 'check';
    }
    const out = { action: a };
    if (a === 'raise') {
      let amt = Number(d && d.amount);
      const min = Number(legal.minRaiseTo), max = Number(legal.maxRaiseTo);
      if (!Number.isFinite(amt)) amt = min;
      if (!Number.isFinite(min) || !Number.isFinite(max)) { out.action = legal.canCall ? 'call' : (legal.canCheck ? 'check' : 'fold'); return out; }
      amt = clamp(amt, min, Math.max(min, max));
      if (legal.raiseUnit) amt = min + Math.round((amt - min) / legal.raiseUnit) * legal.raiseUnit;
      out.amount = Math.round(clamp(amt, min, max) * 100) / 100;
    }
    return out;
  }

  doAct(seat, action, amount) {
    try {
      this.table.act(seat, action, amount);
    } catch (e) {
      this.err('act(' + action + ')', e);
      try {
        const l = this.table.legalFor(seat);
        this.table.act(seat, l && l.canCheck ? 'check' : 'fold');
      } catch (e2) { this.err('fallback act', e2); }
    }
  }

  async onActed(p) {
    const st = this.table.getState();
    this.state = st;
    const seat = p.seat;
    const S = (st.seats && st.seats[seat]) || {};
    const to = Number.isFinite(Number(p.toAmount)) ? Number(p.toAmount) : (Number(S.bet) || 0);
    const allIn = !!p.allIn || !!S.allIn;
    // speaker voice: check / call / raise / bet / fold / allin / callallin
    const vBase = p.action === 'fold' ? 'fold' : p.action === 'check' ? 'check'
      : p.action === 'call' ? (allIn ? 'callallin' : 'call')
        : p.action === 'raise' ? (allIn ? 'allin' : 'raise')
          : p.action === 'bet' ? (allIn ? 'allin' : 'bet') : '';
    if (vBase) this.sayVoice(seat, vBase);
    if (p.action === 'fold') {
      if (seat === HERO) this.heroFolded = true;
      await this.w('act', seat, 'fold');
      await this.w('muckHole', seat);
    } else if (p.action === 'check') {
      await this.w('act', seat, 'check');
    } else if (p.action === 'call') {
      await this.w('act', seat, allIn ? 'allin' : 'call');
      if (to > 0) await this.w('bet', seat, to);
    } else if (p.action === 'raise') {
      await this.w('act', seat, allIn ? 'allin' : 'raise');
      if (to > 0) await this.w('bet', seat, to);
    }
    if (seat === HERO) this.hud.showWaiting('the table');
    this.chatActed(p, S);
    await this.w('setStacks', st.seats.map((s) => (s ? s.stack : null)));
    this.hud.setPlayers(this.playerRows(-1));
    this.updateHeroPanel();
    if (seat !== HERO) this.maybeBotChat(seat, p);
    await delay(this.pace(120));
  }

  chatActed(p, S) {
    const name = S.name || this.playerAt(p.seat).name;
    const who = p.seat === HERO ? 'hero' : 'other';
    const m = (v) => this.chipStr(v);
    let text;
    if (p.action === 'fold') text = 'folds';
    else if (p.action === 'check') text = 'checks';
    else if (p.action === 'call') text = `calls ${m(Number(p.amount) || 0)}${p.allIn ? ' and is all in' : ''}`;
    else if (p.action === 'raise') text = `raises to ${m(Number(p.toAmount) || 0)}${p.allIn ? ' and is all in' : ''}`;
    else text = String(p.action || '');
    this.hud.chatLine('act', name, text);
    this.handHistory.push(`${name} ${text}`);
  }

  async onStreet(p) {
    await this.w('collectBets');
    this.streetBets.clear();
    const st = this.table.getState();
    this.state = st;
    this.board = ((p.board || st.board || [])).slice();
    await this.w('dealBoard', this.board);
    // dealer announces each new board card, then the street
    const newCards = this.board.slice(this.prevBoardLen);
    this.prevBoardLen = this.board.length;
    for (const c of newCards) this.dealer('c_' + cardToStr(c));
    this.dealer(p.street === 'flop' ? 'd_flop' : p.street === 'turn' ? 'd_turn' : p.street === 'river' ? 'd_river' : '');
    await this.w('setPot', Number(st.pot) || 0);
    const nm = { flop: 'FLOP', turn: 'TURN', river: 'RIVER' }[p.street] || String(p.street || '').toUpperCase();
    const boardTxt = this.board.map((c) => cardText(c)).join(' ');
    this.hud.chatLine('sys', '', `*** ${nm} *** [${boardTxt}]`);
    this.hud.handHistoryLine(`<b>${nm}</b> ${boardTxt}`);
    this.hud.setPlayers(this.playerRows(-1));
    this.updateHeroStrength();
  }

  revealHandsForBanner(winSeats) {
    const list = [];
    for (const r of this.reveals) {
      const p = this.playerAt(r.seat);
      list.push({
        name: r.seat === HERO ? 'You' : p.name,
        cards: (r.cards || []).slice(),
        handName: r.handName || '',
        win: winSeats ? winSeats.includes(r.seat) : false,
      });
    }
    return list;
  }

  async onShowdown(p) {
    const reveals = p.reveals || [];
    this.showdownAt = Date.now();
    this.dealer('d_showdown');
    // river bets are still in front of the seats: slide them into the pot first
    if (this.streetBets.size) {
      await this.w('collectBets');
      this.streetBets.clear();
    }
    this.reveals = reveals.map((r) => ({
      seat: r.seat,
      cards: (r.cards || this.botHoles.get(r.seat) || []).slice(),
      handName: (r.hand && r.hand.name) || '',
    }));
    for (const r of this.reveals) {
      if (r.seat === HERO) continue;
      await this.w('revealHole', r.seat, r.cards);
      this.nowait('act', r.seat, 'show');
    }
    for (const r of this.reveals) {
      const nm = r.seat === HERO ? 'You' : this.playerAt(r.seat).name;
      this.hud.handHistoryLine(`<b>Showdown</b> ${nm}: ${r.cards.map(cardText).join(' ')}${r.handName ? ' — ' + r.handName : ''}`);
    }
    this.hud.showBanner({ text: 'Showdown', sub: '', kind: 'info', hands: this.revealHandsForBanner(null), duration: 2400 });
    this.updateHeroStrength();
    await delay(this.pace(450));
  }

  async onHandEnd(p) {
    const st = this.table.getState();
    this.state = st;
    const winners = (p.winners || []).slice();
    const winSeats = winners.map((w) => w.seat);
    const stacks = (p.stacks || st.seats.map((s) => (s ? s.stack : 0))).slice();
    const totalWin = winners.reduce((a, w) => a + (Number(w.amount) || 0), 0);
    const heroPotWon = winners.filter((w) => w.seat === HERO).reduce((a, w) => a + (Number(w.amount) || 0), 0);
    const wentToShowdown = !!p.wentToShowdown || this.reveals.length > 1;
    const heroWon = winSeats.includes(HERO);

    // ── voices: dealer result + winner line (+ busts in tournaments) ─────────
    if (winners.length > 1) this.dealer('d_split');
    else if (heroWon) this.dealer('d_win_you');
    else if (winners.length) this.dealer('d_wins');
    const winBase = totalWin >= 30 * this.bb() ? 'win_big' : 'win';
    if (heroWon) this.sayVoice(HERO, winBase);
    else if (winSeats.length) this.sayVoice(winSeats[0], winBase);
    if (this.kind === 'sng' || this.kind === 'mtt') {
      for (let i = 0; i < this.maxSeats; i++) {
        const seatSt = st.seats ? st.seats[i] : null;
        if (!seatSt || seatSt.empty === true || !seatSt.name) continue;
        if ((Number(stacks[i]) || 0) <= 0 && !this.bustSpoken.has(i)) {
          this.bustSpoken.add(i);
          this.sayVoice(i, 'bust');
        }
      }
    }

    // fold-out endings: the last bets are still in front of the seats — collect them into the pot
    if (this.streetBets.size) {
      await this.w('collectBets');
      this.streetBets.clear();
    }
    await this.w('awardPot', winSeats);
    await this.w('setStacks', stacks);
    this.nowait('setActive', -1);
    this.updateHeroPanel();
    for (const s of winSeats) { this.nowait('act', s, 'win'); this.nowait('setStatus', s, 'winner'); }
    for (const s of st.seats) {
      if (!s || winSeats.includes(s.index) || winSeats.includes(st.seats.indexOf(s))) continue;
      if (!s.folded && !s.out && (Number(s.stack) || 0) > 0) this.nowait('act', s.index, 'lose');
    }

    const heroNow = Number(stacks[HERO]);
    const heroBefore = Number(this.heroStackStart);
    const delta = Math.round(((Number.isFinite(heroNow) ? heroNow : 0) - (Number.isFinite(heroBefore) ? heroBefore : 0)) * 100) / 100;
    const heroHandName = (this.reveals.find((r) => r.seat === HERO) || {}).handName || '';

    // ── banner text ─────────────────────────────────────────────────────────
    let text, kind;
    if (!winners.length) {
      kind = 'info'; text = p.summary || 'Hand complete';
    } else if (heroWon) {
      kind = 'win';
      text = `You win ${this.chipStr(heroPotWon)}`;
      if (winSeats.length > 1) text += ' (split pot)';
      if (wentToShowdown && heroHandName) text += ` with ${heroHandName}`;
      else if (!wentToShowdown) text += ' — everyone folded';
    } else {
      kind = 'lose';
      const w0 = winners[0];
      const nm = this.playerAt(w0.seat).name;
      text = this.heroFolded ? `${nm} wins ${this.chipStr(totalWin)}` : `You lose — ${nm} wins ${this.chipStr(totalWin)}`;
      const wh = (this.reveals.find((r) => r.seat === winSeats[0]) || {}).handName;
      if (wentToShowdown && wh) text += ` with ${wh}`;
    }
    const hands = this.revealHandsForBanner(winSeats);
    const sub = p.summary && p.summary !== text ? String(p.summary).slice(0, 140) : '';
    this.hud.showBanner({ text, sub, kind, hands, duration: 4200 });
    this.lastBanner = { kind, text, hands, at: Date.now() };
    this.hud.handHistoryLine(`<b>${text}</b>`);

    // ── stats / bankroll / history ──────────────────────────────────────────
    const stats = store.profile.stats;
    stats.handsPlayed = (stats.handsPlayed || 0) + 1;
    if (heroWon) {
      stats.handsWon = (stats.handsWon || 0) + 1;
      stats.biggestPot = Math.max(Number(stats.biggestPot) || 0, Math.round((heroPotWon || totalWin) * 100) / 100);
      if (wentToShowdown) {
        stats.showdownsWon = (stats.showdownsWon || 0) + 1;
        if (heroHandName) stats.bestHand = heroHandName;
      }
    }
    store.profile.points = (Number(store.profile.points) || 0) + (heroWon ? 5 : 1);

    const result = this.heroFolded ? 'folded' : (delta > 0.004 ? 'won' : (delta < -0.004 ? 'lost' : 'even'));
    const entry = {
      ts: Date.now(), table: this.tableName, variant: this.variant, stakes: this.stakesLabel || '',
      heroDelta: delta, result, heroCards: this.heroCards.slice(), board: this.board.slice(),
      summary: p.summary || text,
    };
    appendHand(entry).catch((e) => log('appendHand: ' + (e && e.message)));
    this.lastHand = { handNo: this.handNo, delta, text, result, hands, wentToShowdown, heroCards: this.heroCards.slice(), board: this.board.slice() };
    saveProfile().catch(() => {});
    emit('profile', store.profile);
    emit('bankroll', getBankroll());

    await delay(this.pace(260));
    this.afterHand(p);
  }

  // ── after-hand housekeeping ──────────────────────────────────────────────
  afterHand() {
    if (this.closed || this.finished) return;
    const st = this.table.getState();
    this.state = st;
    const hero = st.seats && st.seats[HERO];
    if (this.cashLike) {
      if (!hero || hero.out || (Number(hero.stack) || 0) <= 0) {
        this.hud.showBetween({ sitOut: false, text: 'You are out of chips.' });
        this.hud.setPlayers(this.playerRows(-1));
        if (this.isLanHost) this.lanPruneGone();
        this.promptAddChips('busted');
        return;
      }
      if ((Number(hero.stack) || 0) < this.bb() && !this.rebuyPromptShown) {
        this.rebuyPromptShown = true;
        this.scheduleNextHand(2000);
        this.promptAddChips('low');
        return;
      }
      if (this.isLanHost && !this.lanEnsurePlayers()) return;
    } else if (this.kind === 'sng') {
      if (this.checkSngEnd()) return;
    } else if (this.kind === 'mtt') {
      if (this.mttAfterHand()) return;
    }
    this.hud.showBetween({ sitOut: false });
    this.scheduleNextHand(this.pace(3200 + Math.floor(this.rng() * 800)));
  }

  cashTopUpBots() {
    const bb = this.bb();
    const st = safe(() => this.table.getState());
    if (!st || !st.seats) return;
    for (let i = 1; i < this.maxSeats; i++) {
      const s = st.seats[i];
      if (!s) continue;
      if (this.clientBySeat.has(i)) continue;   // never touch a human LAN seat
      const stack = Number(s.stack) || 0;
      if (stack < bb && !s.isHero) {
        const target = Math.round(100 * bb * 100) / 100;
        const ok = this.replaceSeat(i, {
          name: s.name || this.seatNames[i], stack: target,
          avatar: (this.bots.get(i) || {}).avatar || null, flag: this.seatFlags[i] || 'gb',
          botId: (this.bots.get(i) || {}).botId,
        });
        if (ok) log(`bot seat ${i} rebuys to ${target}`);
      }
    }
  }

  /** Replace/re-add a seat between hands (addPlayer throws when a seat is occupied). */
  replaceSeat(seat, player) {
    const cur = safe(() => this.table.getState().seats[seat]);
    const occupied = cur && cur.empty === false && cur.name;
    try {
      if (occupied) this.table.removePlayer(seat);
      this.table.addPlayer(seat, player);
    } catch (e) { log('replaceSeat(' + seat + '): ' + (e && e.message)); }
    const s = safe(() => this.table.getState().seats[seat]);
    return !!(s && Math.abs((Number(s.stack) || 0) - player.stack) < 1e-6);
  }

  setHeroStack(newStack) {
    return this.replaceSeat(HERO, {
      name: (store.profile && store.profile.name) || 'Hero', stack: newStack, isHero: true,
      avatar: store.profile ? store.profile.avatar : null, flag: store.profile ? store.profile.flag : 'gb',
    });
  }

  // ── hero turn / actions ──────────────────────────────────────────────────
  startHeroTimer(deadline) {
    this.stopHeroTimer();
    const tick = () => {
      if (this.closed || !this.waitingHero) { this.stopHeroTimer(); return; }
      const left = deadline - Date.now();
      const frac = clamp(left / HERO_TIME_MS, 0, 1);
      this.hud.setTimer(frac, frac < 0.25);
      if (left <= 0) {
        this.stopHeroTimer();
        const l = this.legal || {};
        this.heroAct(l.canCheck ? 'check' : 'fold');
      }
    };
    this.heroTimer = setInterval(tick, 100);
    tick();
  }
  stopHeroTimer() {
    if (this.heroTimer) { clearInterval(this.heroTimer); this.heroTimer = null; }
  }

  /** Called by the HUD (or the auto policy / harness). Returns true when the action was accepted. */
  heroAct(action, amount) {
    if (this.closed || !this.waitingHero) return false;
    const legal = safe(() => this.table.legalFor(HERO)) || this.legal || {};
    if (action === 'fold' && !legal.canFold) return false;
    if (action === 'check' && !legal.canCheck) return false;
    if (action === 'call' && !legal.canCall) return false;
    if (action === 'raise' && !legal.canRaise) return false;
    if (action === 'raise') {
      const min = Number(legal.minRaiseTo), max = Number(legal.maxRaiseTo);
      amount = clamp(Number(amount) || min, min, Math.max(min, max));
      amount = Math.round(amount * 100) / 100;
    } else {
      amount = undefined;
    }
    const res = this.waitingHero;
    this.waitingHero = null;
    this.stopHeroTimer();
    clearTimeout(this.heroAutoTimer);
    try {
      this.table.act(HERO, action, amount);
    } catch (e) {
      this.err('heroAct(' + action + ')', e);
      this.waitingHero = res; // keep waiting; UI will re-enable
      this.hud.showAction(legal, this.state);
      return false;
    }
    this.hud.showWaiting('the table');
    res();
    return true;
  }

  setSitOut(want) {
    if (this.closed || this.finished) return;
    this.sitOut = !!want;
    try { this.table.setSittingOut(HERO, this.sitOut); } catch (e) { this.err('setSittingOut', e); }
    this.hud.chatLine('sys', '', this.sitOut ? 'You are sitting out.' : "You're back — next hand is yours.");
    if (this.sitOut) {
      clearTimeout(this.nextHandTimer);
      this.hud.showBetween({ sitOut: true });
    } else {
      this.scheduleNextHand(700);
      this.hud.showWaiting('the next hand');
    }
  }

  heroChat(text) {
    const name = (store.profile && store.profile.name) || 'You';
    this.hud.chatLine('hero', name, text);
    this.nowait('say', HERO, text, 4);
    if (this.isLanHost) this.lanBroadcast({ t: 'chat', seat: HERO, name, text });
    this.botChatReply();
  }

  heroEmote(id) {
    const em = EMOTES.find((e) => e.id === id) || { emoji: '☺', label: String(id) };
    const name = (store.profile && store.profile.name) || 'You';
    this.nowait('emote', HERO, id);
    this.hud.chatLine('emote', name, `${em.emoji} ${em.label}`);
    if (EMOTE_VOICE[id]) this.sayVoice(HERO, EMOTE_VOICE[id]);
    if (this.isLanHost) this.lanBroadcast({ t: 'emote', seat: HERO, id });
  }

  botChatReply() {
    const seats = [];
    for (const [seat, b] of this.bots.entries()) {
      const s = (this.state.seats || [])[seat];
      if (s && !s.out && !s.folded) seats.push(seat);
    }
    if (!seats.length || this.rng() > 0.5) return;
    const seat = seats[Math.floor(this.rng() * seats.length)];
    setTimeout(() => {
      if (this.closed) return;
      const b = this.bots.get(seat);
      if (!b || !b.bot || typeof b.bot.chatLine !== 'function') return;
      let line = null;
      try { line = b.bot.chatLine(this.rng() < 0.5 ? 'goodhand' : 'idle'); } catch (e) { line = null; }
      if (line) { this.hud.chatLine('other', b.name, line); this.nowait('say', seat, line, 4); if (this.isLanHost) this.lanBroadcast({ t: 'chat', seat, name: b.name, text: line }); }
    }, 1400 + Math.floor(this.rng() * 1800));
  }

  maybeBotChat(seat, p) {
    const b = this.bots.get(seat);
    if (!b || !b.bot) return;
    const r = this.rng();
    if (r < 0.12 && typeof b.bot.chatLine === 'function') {
      const kind = p.action === 'raise' ? 'raise' : (this.rng() < 0.35 ? 'goodhand' : 'idle');
      let line = null;
      try { line = b.bot.chatLine(kind); } catch (e) { line = null; }
      if (line) {
        this.hud.chatLine('other', b.name, line);
        this.nowait('say', seat, line, 4);
        if (this.isLanHost) this.lanBroadcast({ t: 'chat', seat, name: b.name, text: line });
        return;
      }
    }
    if (r > 0.93 && typeof b.bot.emote === 'function') {
      let id = null;
      try { id = b.bot.emote(); } catch (e) { id = null; }
      if (id) {
        const em = EMOTES.find((e) => e.id === id);
        this.nowait('emote', seat, id);
        if (em) this.hud.chatLine('emote', b.name, `${em.emoji} ${em.label}`);
        if (EMOTE_VOICE[id]) this.sayVoice(seat, EMOTE_VOICE[id]);
        if (this.isLanHost) this.lanBroadcast({ t: 'emote', seat, id });
      }
    }
  }

  // ── add chips (cash) ─────────────────────────────────────────────────────
  promptAddChips(reason = 'manual') {
    if (!this.cashLike || this.closed) return;
    const st = safe(() => this.table.getState());
    const hero = st && st.seats ? st.seats[HERO] : null;
    const bb = this.bb();
    const stack = hero ? Number(hero.stack) || 0 : 0;
    const bank = getBankroll();
    const target = 50 * bb;
    const need = target - stack;
    const busted = reason === 'busted' || stack <= 0;
    if (need <= 0.005) {
      toast('Your stack already has 50 big blinds or more.', 'err');
      return;
    }
    const add = Math.floor(Math.min(need, bank) * 100) / 100;
    if (add <= 0) {
      if (busted) this.leave('busted');
      else toast('No bankroll left to add chips.', 'err');
      return;
    }
    const body = busted
      ? `<p>You're out of chips at <b>${this.tableName}</b>.</p><p class="muted">Add ${fmtMoney2(add)} (up to 50 big blinds) from your bankroll of ${fmtMoney2(bank)}, or leave the table.</p>`
      : `<p>Your stack is below one big blind (${fmtMoney2(bb)}).</p><p class="muted">Add ${fmtMoney2(add)} from your bankroll of ${fmtMoney2(bank)}?</p>`;
    const buttons = [{ label: 'Not now', kind: 'ghost', value: 'no' }];
    buttons.push({ label: `Add ${fmtMoney2(add)}`, kind: 'primary', value: 'add' });
    if (busted) buttons.push({ label: 'Leave table', kind: 'danger', value: 'leave' });
    const modal = openModal({
      title: busted ? 'Out of chips' : 'Add chips?',
      body,
      dismissible: true,
      buttons,
      onClose: (v) => {
        if (v === 'add') {
          if (this.addChips()) this.scheduleNextHand(900);
          else this.promptAddChips(reason);
        } else if (v === 'leave') {
          this.leave('busted');
        } else if (busted) {
          // dismissed: stay seated; player can still use Add chips / Lobby buttons
        }
      },
    });
    return modal;
  }

  addChips() {
    if (!this.cashLike || this.closed) return false;
    const st = safe(() => this.table.getState());
    if (!st || !st.handOver) {
      toast('You can add chips between hands.', 'err');
      return false;
    }
    const hero = st && st.seats ? st.seats[HERO] : null;
    if (!hero) return false;
    const bb = this.bb();
    const stack = Number(hero.stack) || 0;
    const target = 50 * bb;
    const bank = getBankroll();
    const need = target - stack;
    if (need <= 0.005) { toast('Your stack already has 50 big blinds or more.', 'err'); return false; }
    let add = Math.floor(Math.min(need, bank) * 100) / 100;
    if (add <= 0) { toast('No bankroll left to add chips.', 'err'); return false; }
    const ok = this.setHeroStack(Math.round((stack + add) * 100) / 100);
    if (!ok) { toast('Could not add chips right now — try again between hands.', 'err'); return false; }
    addBankroll(-add);
    saveProfile().catch(() => {});
    const stacks = safe(() => this.table.getState().seats.map((s) => (s ? s.stack : null))) || [];
    this.nowait('setStacks', stacks);
    this.hud.chatLine('sys', '', `You added ${fmtMoney2(add)} to your stack.`);
    this.hud.setPlayers(this.playerRows(-1));
    emit('bankroll', getBankroll());
    return true;
  }

  // ── LAN host: transport plumbing ─────────────────────────────────────────
  lanBroadcast(obj) {
    if (!this.isLanHost || !this.lan || typeof this.lan.broadcast !== 'function') return;
    try { this.lan.broadcast(obj); } catch (e) { log('lanBroadcast: ' + (e && e.message)); }
  }

  lanSend(clientId, obj) {
    if (!this.isLanHost || !this.lan || typeof this.lan.send !== 'function') return;
    try { this.lan.send(clientId, obj); } catch (e) { log('lanSend: ' + (e && e.message)); }
  }

  /** First message to every client: their seat, the table config and the public seat meta. */
  lanWelcome() {
    if (!this.isLanHost) return;
    const st = safe(() => this.table.getState()) || {};
    const seats = st.seats || [];
    const seatMeta = seats.map((s, i) => (s && s.empty !== true && s.status !== 'out' ? { seat: i, name: s.name || this.seatNames[i] || '', flag: this.seatFlags[i] || 'gb', avatar: s.avatar || null, voice: this.voiceOf(i), isHero: i === HERO } : null));
    const stacks = seats.map((s) => (s && s.empty !== true ? Number(s.stack) || 0 : null));
    const room = {
      tableName: this.tableName, variant: this.variant, variantName: this.variantName, stakesLabel: this.stakesLabel,
      blinds: { sb: this.blinds.sb, bb: this.blinds.bb }, ante: this.ante || 0, maxSeats: this.maxSeats,
      room: this.room, hph: this.hph, hostName: (store.profile && store.profile.name) || 'Host',
    };
    for (const [clientId, c] of this.clientById.entries()) {
      this.lanSend(clientId, {
        t: 'welcome', you: { seat: c.seat },
        cfg: { ...room, seatMeta: seatMeta.map((m) => (m ? { ...m } : null)), stacks: stacks.slice() },
      });
    }
    this.lanBroadcast({ t: 'started' });
    this.lanSendSeats();
  }

  /** Public seat snapshot (names, flags, stacks, folded status) — never hole cards. */
  lanSendSeats() {
    if (!this.isLanHost) return;
    const st = safe(() => this.table.getState()) || {};
    const seats = (st.seats || []).map((s, i) => (s && s.empty !== true && s.status !== 'out' && !s.out
      ? { seat: i, name: s.name || this.seatNames[i] || '', flag: this.seatFlags[i] || 'gb', avatar: s.avatar || null, voice: this.voiceOf(i), stack: Number(s.stack) || 0, status: s.folded ? 'folded' : '' }
      : null));
    this.lanBroadcast({ t: 'seats', seats });
  }

  /** Sanitised engine event → per client (hole only to its owner; turn legal only to its owner). */
  lanEmitEvent(type, p) {
    if (!this.isLanHost) return;
    const src = p || {};
    for (const [clientId, c] of this.clientById.entries()) {
      let payload;
      if (type === 'hole') {
        if (src.seat !== c.seat) continue;
        payload = { seat: src.seat, cards: (src.cards || []).slice() };
      } else if (type === 'turn') {
        payload = { seat: src.seat };
        if (src.seat === c.seat) payload.legal = src.legal ? { ...src.legal } : (safe(() => this.table.legalFor(c.seat)) || null);
      } else if (type === 'acted') {
        payload = { seat: src.seat, action: src.action, amount: src.amount, toAmount: src.toAmount, allIn: !!src.allIn };
      } else if (type === 'street') {
        payload = { street: src.street, board: (src.board || []).slice() };
      } else if (type === 'showdown') {
        payload = {
          reveals: (src.reveals || []).map((r) => ({ seat: r.seat, cards: (r.cards || []).slice(), hand: r.hand ? { name: r.hand.name } : undefined })),
          pots: (src.pots || []).map((x) => ({ amount: x.amount, eligible: Array.isArray(x.eligible) ? x.eligible.slice() : undefined })),
        };
      } else if (type === 'handEnd') {
        payload = {
          handNo: src.handNo, winners: (src.winners || []).map((w) => ({ seat: w.seat, amount: w.amount })),
          stacks: (src.stacks || []).slice(), wentToShowdown: !!src.wentToShowdown, summary: src.summary,
        };
      } else if (type === 'handStart') {
        const b = src.blinds || {};
        payload = { handNo: src.handNo, button: src.button, blinds: { sb: b.sb, bb: b.bb, ante: b.ante || 0, sbSeat: b.sbSeat, bbSeat: b.bbSeat } };
      } else if (type === 'blinds') {
        payload = { posts: (src.posts || []).map((x) => ({ seat: x.seat, amount: x.amount })) };
      } else {
        continue; // notEnoughPlayers and anything else is host-internal
      }
      this.lanSend(clientId, { t: 'ev', e: type, p: payload });
    }
  }

  /** Validate + apply a remote player's action (from `act` message or the 45 s timeout). */
  resolveRemote(action, amount) {
    const w = this.remoteWait;
    if (!w) return false;
    const legal = w.legal || {};
    let a = action;
    const ok = (x) => (x === 'fold' && legal.canFold) || (x === 'check' && legal.canCheck) || (x === 'call' && legal.canCall) || (x === 'raise' && legal.canRaise);
    if (!ok(a)) a = legal.canCheck ? 'check' : (legal.canFold ? 'fold' : (legal.canCall ? 'call' : 'raise'));
    let amt;
    if (a === 'raise') {
      const min = Number(legal.minRaiseTo), max = Number(legal.maxRaiseTo);
      if (!Number.isFinite(min) || !Number.isFinite(max)) {
        a = legal.canCall ? 'call' : (legal.canCheck ? 'check' : 'fold');
      } else {
        amt = clamp(Number(amount) || min, min, Math.max(min, max));
        if (legal.raiseUnit) amt = min + Math.round((amt - min) / legal.raiseUnit) * legal.raiseUnit;
        amt = Math.round(clamp(amt, min, max) * 100) / 100;
      }
    }
    this.remoteWait = null;
    clearTimeout(this.remoteTimer);
    this.remoteTimer = null;
    try { w.resolve({ action: a, amount: amt }); } catch (e) { /* ignore */ }
    return true;
  }

  /** Message from a seated client while the game is running. */
  onLanClientMessage(clientId, data) {
    if (!this.isLanHost || this.closed || !data) return;
    const c = this.clientById.get(clientId);
    if (!c) return;
    const seat = c.seat;
    if (data.t === 'act') {
      if (!this.remoteWait || this.remoteWait.seat !== seat) return;
      if (data.handNo != null && Number(data.handNo) !== this.handNo) return;
      this.resolveRemote(data.action, data.amount);
      return;
    }
    if (data.t === 'chat') {
      const text = String(data.text || '').replace(/\s+/g, ' ').trim().slice(0, 140);
      if (!text) return;
      this.hud.chatLine('other', c.name, text);
      this.nowait('say', seat, text, 4);
      this.lanBroadcast({ t: 'chat', seat, name: c.name, text });
      return;
    }
    if (data.t === 'emote') {
      const id = String(data.id || '');
      const em = EMOTES.find((e) => e.id === id);
      if (!em) return;
      this.nowait('emote', seat, id);
      this.hud.chatLine('emote', c.name, `${em.emoji} ${em.label}`);
      if (EMOTE_VOICE[id]) this.sayVoice(seat, EMOTE_VOICE[id]);
      this.lanBroadcast({ t: 'emote', seat, id });
      return;
    }
    if (data.t === 'hello') {
      // a late joiner while the game is running: politely refuse
      this.lanSend(clientId, { t: 'error', message: 'The game has already started.' });
      return;
    }
    if (data.t === 'leave') { this.lanLeaveClient(clientId); return; }
  }

  /** Transport said a client's socket closed (from ui/lan.js 'clientGone'). */
  onLanClientGone(clientId) {
    const c = this.clientById.get(clientId);
    if (!c) return;
    log(`lan: client ${c.name} (seat ${c.seat}) disconnected`);
    const line = `${c.name} disconnected.`;
    this.hud.chatLine('sys', '', line);
    this.lanBroadcast({ t: 'chat', seat: -1, name: '', text: line, sys: true });
    if (this.remoteWait && this.remoteWait.clientId === clientId) {
      const l = this.remoteWait.legal || {};
      this.resolveRemote(l.canCheck ? 'check' : 'fold');
    }
    const st = safe(() => this.table.getState()) || {};
    if (!st || st.handOver) this.lanDropClient(clientId);
    else this.goneClients.add(clientId);
  }

  /** Client asked to leave (or was disconnected between hands). */
  lanLeaveClient(clientId) {
    const c = this.clientById.get(clientId);
    if (!c) return;
    const st = safe(() => this.table.getState()) || {};
    if (this.remoteWait && this.remoteWait.clientId === clientId) {
      const l = this.remoteWait.legal || {};
      this.resolveRemote(l.canCheck ? 'check' : 'fold');
    }
    if (!st || st.handOver) this.lanDropClient(clientId);
    else { this.goneClients.add(clientId); this.hud.chatLine('sys', '', `${c.name} is leaving after this hand.`); }
  }

  /** Free a client's seat (between hands only). */
  lanDropClient(clientId) {
    const c = this.clientById.get(clientId);
    if (!c) return;
    this.clientById.delete(clientId);
    this.clientBySeat.delete(c.seat);
    this.goneClients.delete(clientId);
    if (this.closed) return;
    try { this.table.removePlayer(c.seat); } catch (e) { log(`removePlayer(${c.seat}): ${e && e.message}`); }
    this.seatNames[c.seat] = '';
    this.seatFlags[c.seat] = 'gb';
    this.botHoles.delete(c.seat);
    this.lanDropped += 1;
    this.lanRefillBots();
    this.refreshSeatsInWorld();
    this.updateHeader();
    this.hud.setPlayers(this.playerRows(-1));
    this.lanSendSeats();
  }

  lanPruneGone() {
    if (!this.goneClients.size) return;
    const st = safe(() => this.table.getState()) || {};
    if (!st || !st.handOver) return;
    for (const id of Array.from(this.goneClients)) this.lanDropClient(id);
  }

  /** Put bots in empty LAN seats (when "fill empty seats with bots" is on). Returns seats filled. */
  lanRefillBots() {
    if (!this.isLanHost || !this.lanFillBots) return 0;
    const BOTS = (ENG && ENG.BOTS) || [];
    if (!BOTS.length) return 0;
    const data = safe(() => this.table.getState()) || {};
    const bb = this.bb();
    let added = 0;
    for (let i = 1; i < this.maxSeats; i++) {
      if (this.clientBySeat.has(i) || this.bots.has(i)) continue;
      const s = data.seats ? data.seats[i] : null;
      if (s && s.empty !== true && s.status !== 'out' && !s.out) continue;
      const idx = Math.floor(this.rng() * BOTS.length);
      const persona = BOTS[idx] || {};
      const nm = String(persona.name || 'Player') + (added ? ' ' + (added + 1) : '');
      let bot = null;
      try { if (ENG && ENG.Bot) bot = new ENG.Bot(persona, nm, mulberry32(((Number((store.info || {}).seed) || 12345) ^ 0xb07) + i * 131 + this.handNo)); } catch (e) { log('Bot ctor: ' + (e && e.message)); }
      if (this.replaceSeat(i, { name: nm, stack: Math.round(100 * bb * 100) / 100, avatar: persona.avatar ? normalizeAvatar(persona.avatar) : null, flag: persona.flag || 'gb', botId: idx })) {
        this.bots.set(i, { bot, persona, name: nm, flag: persona.flag || 'gb', avatar: persona.avatar ? normalizeAvatar(persona.avatar) : null, botId: idx });
        if (this.seatVoice) this.seatVoice.set(i, botVoiceFor(i, persona));
        this.seatNames[i] = nm;
        this.seatFlags[i] = persona.flag || 'gb';
        added += 1;
      }
    }
    if (added) {
      this.refreshSeatsInWorld();
      this.hud.setPlayers(this.playerRows(-1));
      this.lanSendSeats();
    }
    return added;
  }

  /** Human LAN players who busted get a fresh 100 BB stack between hands (play chips). */
  lanTopUpClients() {
    if (!this.isLanHost || !this.clientBySeat.size) return;
    const target = Math.round(100 * this.bb() * 100) / 100;
    const data = safe(() => this.table.getState()) || {};
    if (!data || !data.seats) return;
    let changed = false;
    for (const c of Array.from(this.clientBySeat.values())) {
      const s = data.seats[c.seat];
      if (!s || s.empty === true) continue;
      if ((Number(s.stack) || 0) <= 0 || s.out || s.status === 'out') {
        const ok = this.replaceSeat(c.seat, { name: c.name, stack: target, avatar: c.avatar || null, flag: c.flag || 'gb' });
        if (ok) {
          changed = true;
          const line = `${c.name} rebuys for ${this.chipStr(target)}.`;
          this.hud.chatLine('sys', '', line);
          this.lanBroadcast({ t: 'chat', seat: -1, name: '', text: line, sys: true });
        }
      }
    }
    if (changed) {
      this.refreshSeatsInWorld();
      this.hud.setPlayers(this.playerRows(-1));
      this.lanSendSeats();
    }
  }

  /** At least two players with chips? Otherwise refill with bots or close the game. */
  lanEnsurePlayers() {
    if (!this.isLanHost) return true;
    this.lanPruneGone();
    const st = safe(() => this.table.getState()) || {};
    const alive = (st.seats || []).filter((s) => s && s.empty !== true && !s.out && s.status !== 'out' && (Number(s.stack) || 0) > 0).length;
    if (alive >= 2) return true;
    if (this.lanRefillBots() > 0) return true;
    this.lanCloseGame('Everyone else has left the table.');
    return false;
  }

  lanCloseGame(text) {
    if (this.closed) return;
    log('lan: closing game — ' + text);
    toast(text, 'info', 4200);
    try { this.leave('lanEmpty'); } catch (e) { /* ignore */ }
  }

  refreshSeatsInWorld() {
    const st = safe(() => this.table.getState()) || {};
    const seats = st.seats || [];
    const world = store.world;
    if (!store.worldAvailable || !world || typeof world.setSeats !== 'function') return;
    try {
      const prof = store.profile || {};
      world.setSeats(seats.map((s, i) => (s && s.empty !== true && s.status !== 'out'
        ? { name: s.name || this.seatNames[i] || '', avatarConfig: s.avatar || (i === HERO ? (prof.avatar || null) : null), flag: this.seatFlags[i] || s.flag || 'gb', isHero: i === HERO }
        : null)));
      if (typeof world.setStacks === 'function') world.setStacks(seats.map((s) => (s && s.empty !== true ? Number(s.stack) || 0 : null)));
    } catch (e) { log('refreshSeatsInWorld: ' + (e && e.message)); }
  }

  // ── vaults: tournaments ──────────────────────────────────────────────────
  /** Returns how many outsiders busted (announces them). Decrements mttRemaining. */
  mttOutsideBusts() {
    if (!this.mtt || this.mttRemaining <= 0) return 0;
    let k = 0;
    try {
      if (typeof this.mtt.outsideEliminations === 'function') k = Number(this.mtt.outsideEliminations(this.handNo, this.mttRemaining)) || 0;
    } catch (e) { this.err('outsideEliminations', e); }
    if (!Number.isFinite(k) || k < 0) k = 0;
    k = Math.min(k, this.mttRemaining);
    const paid = Number(this.mtt.paidPlaces) || 0;
    for (let i = 0; i < k; i++) {
      const place = this.mttRemaining; // busts in order: last place first
      this.mttRemaining -= 1;
      this.outsiderBusts += 1;
      let prize = 0;
      if (paid && place <= paid) prize = safe(() => Number(this.mtt.prizeFor(place)) || 0, 0);
      const nm = this.nextOutsiderName();
      const prizeTxt = prize > 0 ? ` — ${fmtMoney2(prize)}` : '';
      this.hud.chatLine('sys', '', `${nm} finished ${ordinal(place)}${prizeTxt}`);
      this.hud.handHistoryLine(`<b>${nm}</b> finished ${ordinal(place)}${prizeTxt}`);
    }
    return k;
  }

  outsiderNames() {
    const bots = (ENG && ENG.BOTS) || [];
    if (!this._outNames) this._outNames = bots.map((b) => ({ name: String(b.name || 'Player'), flag: b.flag || 'gb' }));
    return this._outNames.length ? this._outNames : [{ name: 'Outsider', flag: 'gb' }];
  }
  nextOutsiderName() {
    const list = this.outsiderNames();
    const idx = Math.floor(((this._outIdx = (this._outIdx == null ? Math.floor(this.rng() * list.length) : this._outIdx + 1)) % list.length));
    return list[idx].name;
  }

  mttField() {
    return this.aliveSeats().length + this.mttRemaining;
  }

  /** Refill empty seats at the hero table from remaining outsiders. */
  mttRefillTable() {
    if (!this.mtt || this.mttRemaining <= 0) return;
    const st = safe(() => this.table.getState());
    if (!st || !st.seats) return;
    for (let i = 1; i < this.maxSeats && this.mttRemaining > 0; i++) {
      const s = st.seats[i];
      const busted = !s || s.out || s.status === 'out' || (Number(s.stack) || 0) <= 0;
      if (!busted) continue;
      const nm = this.nextOutsiderName();
      const bots = (ENG && ENG.BOTS) || [];
      const persona = bots[Math.floor(this.rng() * bots.length)] || {};
      let bot = null;
      try { if (ENG && ENG.Bot) bot = new ENG.Bot(persona, nm); } catch (e) { log('Bot ctor: ' + (e && e.message)); }
      const ok = this.replaceSeat(i, { name: nm, stack: this.startStack, avatar: persona.avatar ? normalizeAvatar(persona.avatar) : null, flag: persona.flag || 'gb' });
      if (ok) {
        this.mttRemaining -= 1;
        this.refills += 1;
        this.bots.set(i, { bot, persona, name: nm, flag: persona.flag || 'gb', avatar: persona.avatar ? normalizeAvatar(persona.avatar) : null });
        this.seatFlags[i] = persona.flag || 'gb';
        this.seatNames[i] = nm;
        this.hud.chatLine('sys', '', `${nm} joins the table.`);
      } else {
        break;
      }
    }
  }

  /**
   * MTT after-hand bookkeeping. Returns true if the session finished (no next hand).
   */
  mttAfterHand() {
    if (!this.mtt) return false;
    // outsiders bust in batches
    this.mttOutsideBusts();
    const st = safe(() => this.table.getState());
    if (st && st.seats) this.state = st;
    const hero = st && st.seats ? st.seats[HERO] : null;
    const heroOut = !hero || hero.out || hero.status === 'out' || (Number(hero.stack) || 0) <= 0;
    const field = this.mttField();
    if (heroOut) {
      // hero just busted: hero placed one after the remaining field
      const place = field + 1;
      this.finishTournament(place, 'mtt');
      return true;
    }
    if (field <= 1) {
      this.finishTournament(1, 'mtt');
      return true;
    }
    if (this.mttRemaining <= 0 && !this.mttFinalAnnounced) {
      this.mttFinalAnnounced = true;
      const tbl = Math.max(1, this.aliveSeats().length);
      const paid = Number(this.mtt.paidPlaces) || 0;
      const moneyLine = paid && tbl <= paid ? 'everyone left is in the money' : (paid ? `${paid} places paid` : 'play for the win');
      this.hud.chatLine('sys', '', `Final table! ${tbl} players remain — ${moneyLine}.`);
      this.hud.showBanner({ text: 'Final table!', sub: `${tbl} players remain · ${moneyLine}`, kind: 'info', hands: [], duration: 3200 });
    }
    return false;
  }

  checkSngEnd() {
    if (!this.sng) return false;
    const st = safe(() => this.table.getState());
    if (st && st.seats) this.state = st;
    if (!st || !st.seats) return false;
    const alive = (st.seats || []).filter((s) => s && !s.out && s.status !== 'out' && (Number(s.stack) || 0) > 0);
    const hero = st.seats[HERO];
    const heroOut = !hero || hero.out || hero.status === 'out' || (Number(hero.stack) || 0) <= 0;
    if (heroOut) {
      this.finishTournament(alive.length + 1, 'sng');
      return true;
    }
    if (alive.length <= 1) {
      this.finishTournament(1, 'sng');
      return true;
    }
    return false;
  }

  finishTournament(place, kind) {
    if (this.finished) return;
    this.finished = true;
    clearTimeout(this.nextHandTimer);
    const tour = kind === 'sng' ? this.sng : this.mtt;
    let prize = 0;
    try { prize = Number(tour && tour.prizeFor ? tour.prizeFor(place) : 0) || 0; } catch (e) { this.err('prizeFor', e); }
    if (!Number.isFinite(prize) || prize < 0) prize = 0;
    prize = Math.round(prize * 100) / 100;
    if (prize > 0) addBankroll(prize);
    const stats = store.profile.stats;
    if (kind === 'sng') { if (place === 1) stats.sngWon = (stats.sngWon || 0) + 1; this.sngPlace = place; }
    else {
      if (place === 1) stats.mttWon = (stats.mttWon || 0) + 1;
      stats.mttBest = stats.mttBest ? Math.min(stats.mttBest, place) : place;
      this.mttPlace = place;
    }
    saveProfile().catch(() => {});
    emit('profile', store.profile);
    emit('bankroll', getBankroll());
    log(`${kind} finished: place ${place}, prize ${prize}`);

    const title = kind === 'sng' ? 'Sit & Go finished' : 'Tournament finished';
    const playersTxt = kind === 'sng' ? `${this.maxSeats} players` : `${fmtNum(this.mttEntry.entrants)} entrants`;
    const bannerText = place === 1 ? 'You win the tournament!' : `You finished ${ordinal(place)}`;
    this.hud.showBanner({
      text: bannerText, kind: place === 1 ? 'win' : 'info',
      sub: prize > 0 ? `Prize: ${fmtMoney2(prize)}` : 'No prize this time',
      hands: [], duration: 5200,
    });
    this.hud.chatLine('sys', '', `${bannerText}${prize > 0 ? ` — won ${fmtMoney2(prize)}` : ''}.`);
    this.hud.showBetween({ sitOut: false, text: prize > 0 ? `You finished ${ordinal(place)} and won ${fmtMoney2(prize)}.` : `You finished ${ordinal(place)}.` });

    const body = `<div class="result-big">
        <div class="rb-place">${ordinal(place)}</div>
        <div class="rb-lbl">place &middot; ${playersTxt}</div>
        <div class="rb-prize">${prize > 0 ? 'You won ' + fmtMoney2(prize) : 'No prize this time'}</div>
      </div>`;
    openModal({
      title,
      body,
      dismissible: true,
      buttons: [
        { label: 'Stay at table', kind: 'ghost', value: 'stay' },
        { label: 'Back to lobby', kind: 'primary', value: 'lobby' },
      ],
      onClose: (v) => { if (v === 'lobby') this.leave('finished'); },
    });
  }

  // ── leave ────────────────────────────────────────────────────────────────
  requestLeave() {
    if (this.closed) return;
    const st = safe(() => this.table.getState());
    const hero = st && st.seats ? st.seats[HERO] : null;
    const stack = hero ? Math.max(0, Number(hero.stack) || 0) : 0;
    let text;
    if (this.kind === 'lan') {
      text = `Leave <b>${this.tableName}</b>?<br>Your stack of <b>${fmtMoney2(stack)}</b> returns to your bankroll and every player in the game is disconnected.`;
    } else if (this.kind === 'cash') {
      text = `Leave <b>${this.tableName}</b>?<br>Your stack of <b>${fmtMoney2(stack)}</b> returns to your bankroll.`;
    } else if (this.finished) {
      text = `Leave <b>${this.tableName}</b> and return to the lobby?`;
    } else {
      text = `Leave <b>${this.tableName}</b>?<br><span class="muted">Your buy-in is not refunded and you will forfeit your chips.</span>`;
    }
    confirmDialog({ title: 'Leave table', text, okLabel: 'Leave table', cancelLabel: 'Stay', danger: true })
      .then((ok) => { if (ok) this.leave('left'); });
  }

  async leave(reason = 'left') {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.nextHandTimer);
    clearTimeout(this.heroAutoTimer);
    clearTimeout(this.remoteTimer);
    this.remoteTimer = null;
    this.stopHeroTimer();
    if (this.waitingHero) { const r = this.waitingHero; this.waitingHero = null; r(); }
    if (this.remoteWait) { const w = this.remoteWait; this.remoteWait = null; try { w.resolve({ action: 'fold' }); } catch (e) { /* ignore */ } }
    if (this.isLanHost) {
      this.lanBroadcast({ t: 'closed', reason: reason === 'hostClosed' ? 'The host closed the table.' : 'The host ended the game.' });
      try { if (this.lan && typeof this.lan.stop === 'function') this.lan.stop(); } catch (e) { log('lan stop: ' + (e && e.message)); }
    }
    stopVoices();
    if (this.cashLike) {
      const st = safe(() => this.table.getState());
      const hero = st && st.seats ? st.seats[HERO] : null;
      const stack = hero ? Math.max(0, Number(hero.stack) || 0) : 0;
      if (stack > 0) {
        addBankroll(stack);
        log(`leave ${this.kind}: returning ${stack} to bankroll`);
      }
    }
    try { await saveProfile(); } catch (e) { /* ignore */ }
    try { this.hud.destroy(); } catch (e) { /* ignore */ }
    if (store.audio && store.audioAvailable && typeof store.audio.stopAmbient === 'function') {
      try { store.audio.stopAmbient(); } catch (e) { /* ignore */ }
    }
    emit('bankroll', getBankroll());
    emit('table-left', { reason, kind: this.kind });
  }

  // ── info / header / clock ────────────────────────────────────────────────
  updateHeader() {
    const b = this.blinds;
    if (this.kind === 'lan') {
      const humans = 1 + this.clientBySeat.size;
      this.hud.setHeader(
        `<b>${this.stakesLabel}</b> — ${this.tableName} — ${this.variantName} — LAN`,
        `${this.maxSeats} seats &middot; LAN game &middot; ${humans} human${humans === 1 ? '' : 's'}${this.lanFillBots ? ' + bots' : ''} &middot; Play money`,
      );
    } else if (this.kind === 'cash') {
      const sub = this.single
        ? `${this.maxSeats} seats &middot; Single player &middot; Bots: ${skillLabel(this.botSkill)} &middot; Play money`
        : `${this.maxSeats} seats &middot; ${this.roomLabel || this.room} &middot; Play money`;
      this.hud.setHeader(
        `<b>${this.stakesLabel}</b> — ${this.tableName} — ${this.variantName}`,
        sub,
      );
    } else if (this.kind === 'sng') {
      const lvl = this.sngLevel || {};
      this.hud.setHeader(
        `<b>${this.tableName}</b> — Blinds ${this.blindsStr(b)} — Level ${lvl.level || 1}`,
        `${this.variantName} &middot; ${this.maxSeats} seats &middot; ${fmtNum(this.startStack)} chips`,
      );
    } else {
      const lvl = this.mttLevel || {};
      const place = this.mttPlace || this.mttField();
      this.hud.setHeader(
        `<b>${this.tableName}</b> — Blinds ${this.blindsStr(b)} — Level ${lvl.level || 1}`,
        `${this.variantName} &middot; Place ${place} of ${fmtNum(this.mttEntry.entrants)} &middot; ${fmtNum(this.mttRemaining + this.aliveSeats().length)} left`,
      );
    }
  }

  avgStack() {
    const st = this.state || {};
    const seats = (st.seats || []).filter((s) => s && !s.out && s.status !== 'out' && (Number(s.stack) || 0) > 0);
    if (!seats.length) return 0;
    return seats.reduce((a, s) => a + (Number(s.stack) || 0), 0) / seats.length;
  }

  infoRows() {
    const cash = this.cashLike;
    const money = (v) => (cash ? fmtMoney2(v) : fmtChips(v));
    const st = this.state || {};
    const players = (st.seats || []).filter((s) => s && !s.out && s.status !== 'out').length;
    if (cash) {
      return [
        { k: 'Game', v: VARIANT_INFO[this.variant] ? VARIANT_INFO[this.variant].short : this.variant },
        { k: 'Blinds', v: this.blindsStr(), cls: 'gold' },
        { k: 'Players', v: `${players} / ${this.maxSeats}` },
        { k: 'Avg. Stack', v: money(this.avgStack()) },
        { k: 'H/HR', v: String(this.hph) },
      ];
    }
    if (this.kind === 'sng') {
      const lvl = this.sngLevel || {};
      let next = '';
      const nl = safe(() => this.sng.levelForHand(this.handNo + 8));
      if (nl) next = this.kind === 'cash' ? fmtStakes(nl.sb, nl.bb) : `${fmtChips(nl.sb)}/${fmtChips(nl.bb)}`;
      return [
        { k: 'Game', v: VARIANT_INFO[this.variant] ? VARIANT_INFO[this.variant].short : this.variant },
        { k: 'Blinds', v: this.blindsStr(), cls: 'gold' },
        { k: 'Level', v: String(lvl.level || 1) },
        { k: 'Next blinds', v: next || '—' },
        { k: 'Players left', v: `${this.aliveSeats().length} / ${this.maxSeats}` },
        { k: 'Prize pool', v: fmtMoney2(this.sngEntry ? this.sngEntry.prizePool : 0) },
        { k: 'Avg. Stack', v: fmtChips(this.avgStack()) },
      ];
    }
    const lvl = this.mttLevel || {};
    let next = '';
    try {
      if (this.mtt && this.mtt.currentLevel) {
        const t = this.elapsedSecs();
        const cur = this.mtt.currentLevel(t);
        if (cur && cur.nextInSecs > 0) {
          const nxt = this.mtt.currentLevel(t + cur.nextInSecs + 0.5);
          if (nxt) next = `${fmtChips(nxt.sb)}/${fmtChips(nxt.bb)}`;
        } else next = 'Final level';
      }
    } catch (e) { /* ignore */ }
    if (!next) next = '—';
    return [
      { k: 'Game', v: VARIANT_INFO[this.variant] ? VARIANT_INFO[this.variant].short : this.variant },
      { k: 'Blinds', v: this.blindsStr(), cls: 'gold' },
      { k: 'Level', v: `${lvl.level || 1}` },
      { k: 'Next blinds', v: next },
      { k: 'Place', v: `${this.mttPlace || this.mttField()} / ${fmtNum(this.mttEntry.entrants)}` },
      { k: 'Entrants', v: fmtNum(this.mttEntry.entrants) },
      { k: 'Players left', v: fmtNum(this.mttRemaining + this.aliveSeats().length) },
      { k: 'Avg. Stack', v: fmtChips(this.avgStack()) },
    ];
  }

  /** Called by main every ~500 ms (clock / tournament info refresh). */
  tick() {
    if (this.closed) return;
    if (this.kind === 'mtt' || this.kind === 'sng') {
      if (this.kind === 'mtt' && this.mtt && this.mtt.currentLevel) {
        const lvl = safe(() => this.mtt.currentLevel(this.elapsedSecs()));
        if (lvl) {
          const changed = !this.mttLevel || lvl.level !== this.mttLevel.level;
          this.mttLevel = lvl;
          if (changed) { this.hud.setInfo(this.infoRows()); this.updateHeader(); }
        }
      } else if (this.kind === 'sng') {
        this.hud.setInfo(this.infoRows());
        this.updateHeader();
      }
    }
  }

  updateHeroStrength() {
    try {
      const info = heroStrength(this.variant, this.heroCards, this.board, this.activeOpponents(), !!(store.settings && store.settings.showOdds));
      this.heroStr = info;
      this.updateHeroPanel();
    } catch (e) { this.err('heroStrength', e); }
  }

  onNotEnoughPlayers() {
    if (this.closed) return;
    log('notEnoughPlayers (kind=' + this.kind + ')');
    if (this.kind === 'lan') {
      this.lanPruneGone();
      const filled = this.lanRefillBots();
      const st = safe(() => this.table.getState()) || {};
      const alive = (st.seats || []).filter((s) => s && s.empty !== true && !s.out && s.status !== 'out' && (Number(s.stack) || 0) > 0).length;
      if (alive < 2 && filled === 0) { this.lanCloseGame('Everyone else has left the table.'); return; }
      this.hud.showBetween({ sitOut: false, text: 'Waiting for players…' });
      this.scheduleNextHand(1500);
      return;
    }
    if (this.kind === 'cash') {
      // try to refill the table with fresh bots; otherwise wait a moment
      const st = safe(() => this.table.getState());
      const bots = (ENG && ENG.BOTS) || [];
      let added = 0;
      if (st && st.seats) {
        for (let i = 1; i < this.maxSeats; i++) {
          const s = st.seats[i];
          if (s && !s.out && s.status !== 'out' && (Number(s.stack) || 0) > 0) continue;
          const persona = bots[Math.floor(this.rng() * bots.length)] || {};
          const nm = String(persona.name || 'Player') + (added ? ' ' + (added + 1) : '');
          let bot = null;
          try { if (ENG && ENG.Bot) bot = new ENG.Bot(persona, nm); } catch (e) { /* ignore */ }
          if (this.replaceSeat(i, { name: nm, stack: Math.max(20 * this.bb(), 100 * this.bb()), avatar: persona.avatar ? normalizeAvatar(persona.avatar) : null, flag: persona.flag || 'gb' })) {
            this.bots.set(i, { bot, persona, name: nm, flag: persona.flag || 'gb', avatar: persona.avatar ? normalizeAvatar(persona.avatar) : null });
            this.seatFlags[i] = persona.flag || 'gb';
            this.seatNames[i] = nm;
            added += 1;
          }
        }
      }
      if (added) { this.scheduleNextHand(1200); return; }
      this.hud.showBetween({ sitOut: false, text: 'Waiting for players…' });
      this.scheduleNextHand(2500);
      return;
    }
    // tournaments: fewer than 2 players left → hero wins or is out
    if (this.kind === 'sng') { if (!this.checkSngEnd()) { this.finishTournament(1, 'sng'); } }
    else { const r = this.mttAfterHand(); if (!r) { this.finishTournament(1, 'mtt'); } }
  }

  /** Apply render-affecting settings live (called by main on 'apply-settings'). */
  applySettings() {
    if (this.closed || !store.worldAvailable) return;
    if (store.world && typeof store.world.setSpeed === 'function') {
      try { store.world.setSpeed(store.settings.tableSpeed === 'fast' ? 1.6 : 1); } catch (e) { /* ignore */ }
    }
    this.wTimeout = store.settings.tableSpeed === 'fast' ? 2800 : 4800;
  }

  getDebugState() {
    const fresh = safe(() => this.table.getState());
    const st = fresh || this.state || {};
    const hero = (st.seats && st.seats[HERO]) || null;
    return {
      kind: this.kind, handNo: this.handNo, street: st.street || '', pot: Number(st.pot) || 0,
      board: (st.board || this.board || []).slice(), heroCards: this.heroCards.slice(), heroStack: hero ? hero.stack : null,
      heroTurn: !!this.waitingHero, actorsTurn: this.actorsTurn, finished: this.finished, closed: this.closed,
      blinds: { ...this.blinds }, level: this.sngLevel ? this.sngLevel.level : (this.mttLevel ? this.mttLevel.level : null),
      banner: this.lastBanner, lastHand: this.lastHand, errors: this.qErrors.slice(),
      mttRemaining: this.mttRemaining, players: this.playerRows(-1),
      place: this.mttPlace || this.sngPlace || null, finished: this.finished,
      handOver: !!(st && st.handOver),
      sitOut: this.sitOut, finalTable: !!this.mttFinalAnnounced,
      outsiderBusts: this.outsiderBusts, refills: this.refills,
      paidPlaces: (this.sng || this.mtt) ? Number((this.sng || this.mtt).paidPlaces) || 0 : 0,
      queue: this.q.length, pumping: this.pumping,
      botSkill: this.botSkill, single: this.single, isLanHost: this.isLanHost,
      clients: Array.from(this.clientById.values()).map((c) => ({ seat: c.seat, name: c.name, clientId: c.clientId })),
      remoteWaiting: this.remoteWait ? this.remoteWait.seat : -1, lanDropped: this.lanDropped,
      bots: Array.from(this.bots.keys()),
    };
  }
}

// ── factory ──────────────────────────────────────────────────────────────────
function selectBots(BOTS, rng, count, prefer) {
  const chosen = [];
  const usedIdx = new Set();
  const usedNames = new Set();
  const add = (idx) => {
    if (idx == null || idx < 0 || idx >= BOTS.length || usedIdx.has(idx)) return false;
    const b = BOTS[idx] || {};
    const nm = String(b.name || ('Bot' + idx));
    if (usedNames.has(nm.toLowerCase())) return false;
    usedIdx.add(idx); usedNames.add(nm.toLowerCase());
    chosen.push({ idx, persona: b, name: nm });
    return true;
  };
  for (const p of prefer || []) { if (chosen.length >= count) break; add(p && p.botId); }
  let guard = 0;
  while (chosen.length < count && guard < 600) { guard += 1; add(Math.floor(rng() * BOTS.length)); }
  let n = 2;
  while (chosen.length < count) {
    const idx = Math.floor(rng() * BOTS.length);
    chosen.push({ idx, persona: BOTS[idx] || {}, name: String((BOTS[idx] && BOTS[idx].name) || 'Player') + ' ' + (n++) });
  }
  return chosen;
}

/**
 * Build everything for a table and return the running session.
 * cfg: { kind:'cash', table: lobbyTable, buyInBB }
 *    | { kind:'sng', entry: sngEntry }
 *    | { kind:'mtt', entry: mttEntry }
 */
export async function startTableSession(cfg) {
  const eng = await loadEngineModules();
  if (!eng.PokerTable || !eng.Bot || !eng.BOTS) {
    throw new Error('The poker engine is not available yet (' + (eng.errors.join('; ') || 'missing exports') + ')');
  }
  const profile = store.profile;
  if (!profile) throw new Error('No profile loaded');
  const info = store.info || {};
  const seed = Number(info.seed) || 12345;
  const kind = cfg.kind;
  if (store.session && !store.session.closed) { try { await store.session.leave('switch'); } catch (e) { /* ignore */ } }

  let variant, maxSeats, room, tableName, variantName, stakesLabel = '', blinds, ante = 0, hph = 72;
  let sng = null, mtt = null, sngEntry = null, mttEntry = null, lobbyTable = null;
  let buyIn = 0, startStack = 0, mttRemaining = 0;
  let prefer = null;
  let lanHost = null;
  let single = false;
  let botSkill = cfg.skill || 'standard';

  if (kind === 'cash') {
    lobbyTable = cfg.table;
    if (!lobbyTable) throw new Error('Unknown table');
    variant = lobbyTable.variant; maxSeats = lobbyTable.seats; room = lobbyTable.room || 'lounge';
    tableName = lobbyTable.name; variantName = lobbyTable.variantName; stakesLabel = lobbyTable.stakesLabel;
    hph = lobbyTable.hph || 72;
    blinds = { sb: lobbyTable.stakes.sb, bb: lobbyTable.stakes.bb };
    const bb = blinds.bb;
    const buyInBB = Number(cfg.buyInBB) || 100;
    buyIn = Math.min(buyInBB * bb, getBankroll());
    buyIn = Math.floor(buyIn * 100) / 100;
    if (buyIn < bb) throw new Error('Not enough chips to sit down at these stakes.');
    startStack = buyIn;
    single = !!cfg.single || !!lobbyTable.single;
    if (cfg.skill) botSkill = cfg.skill; else if (lobbyTable.skill) botSkill = lobbyTable.skill;
    prefer = single ? null : (lobbyTable.players || null);
    // preferred room (avatar editor → ROOMS): applied when not 'auto'
    const rp = profile.avatar && profile.avatar.roomPref;
    if (rp && rp !== 'auto' && ['apartment', 'lounge', 'casino'].includes(rp)) room = rp;
  } else if (kind === 'lan') {
    lobbyTable = cfg.table;
    if (!lobbyTable) throw new Error('Unknown LAN table');
    lanHost = cfg.lanHost || {};
    variant = lobbyTable.variant; maxSeats = lobbyTable.seats; room = lobbyTable.room || 'lounge';
    tableName = lobbyTable.name; variantName = lobbyTable.variantName; stakesLabel = lobbyTable.stakesLabel;
    hph = 72;
    blinds = { sb: lobbyTable.stakes.sb, bb: lobbyTable.stakes.bb };
    const bb = blinds.bb;
    buyIn = Math.floor(Math.min(100 * bb, getBankroll()) * 100) / 100;
    if (buyIn < bb) throw new Error('Not enough chips to host at these blinds.');
    startStack = buyIn;
  } else if (kind === 'sng') {
    sngEntry = cfg.entry;
    if (!sngEntry) throw new Error('Unknown Sit & Go');
    if (!eng.SitAndGo) throw new Error('The tournament engine is not available yet');
    variant = sngEntry.variant; maxSeats = sngEntry.seats; room = sngEntry.room || 'apartment';
    tableName = sngEntry.name; variantName = sngEntry.variantName;
    buyIn = Number(sngEntry.buyIn) || 0;
    if (getBankroll() < buyIn) throw new Error('Not enough chips for this buy-in.');
    startStack = Number(sngEntry.startStack) || 1500;
    sng = new eng.SitAndGo({ variant, seats: maxSeats, startStack, buyIn });
    const lvl = safe(() => sng.levelForHand(1)) || { level: 1, sb: Math.round(startStack / 150), bb: Math.round(startStack / 75), ante: 0 };
    blinds = { sb: lvl.sb, bb: lvl.bb }; ante = lvl.ante || 0;
  } else if (kind === 'mtt') {
    mttEntry = cfg.entry;
    if (!mttEntry) throw new Error('Unknown tournament');
    if (!eng.Tournament) throw new Error('The tournament engine is not available yet');
    variant = mttEntry.variant; maxSeats = mttEntry.seats || 10; room = mttEntry.room || 'casino';
    tableName = mttEntry.name; variantName = mttEntry.variantName;
    buyIn = Number(mttEntry.buyIn) || 0;
    if (getBankroll() < buyIn) throw new Error('Not enough chips for this buy-in.');
    startStack = Number(mttEntry.startStack) || 3000;
    mtt = new eng.Tournament({
      name: mttEntry.name, buyIn: mttEntry.buyIn, entrants: mttEntry.entrants, startStack,
      seats: maxSeats, variant, levelSecs: mttEntry.levelSecs || 180,
      blindSchedule: mttEntry.blindSchedule || makeBlindSchedule(startStack),
    });
    const lvl = safe(() => mtt.currentLevel(0)) || { level: 1, sb: Math.round(startStack / 150), bb: Math.round(startStack / 75), ante: 0 };
    blinds = { sb: lvl.sb, bb: lvl.bb }; ante = lvl.ante || 0;
    mttRemaining = Math.max(0, (Number(mttEntry.entrants) || maxSeats) - maxSeats);
  } else {
    throw new Error('Unknown table kind: ' + kind);
  }

  // ── pay buy-in ───────────────────────────────────────────────────────────
  if (buyIn > 0) addBankroll(-buyIn);
  if (kind === 'sng') profile.stats.sngPlayed = (profile.stats.sngPlayed || 0) + 1;
  if (kind === 'mtt') profile.stats.mttPlayed = (profile.stats.mttPlayed || 0) + 1;
  await saveProfile();
  emit('bankroll', getBankroll());

  // ── seats & bots ─────────────────────────────────────────────────────────
  const rng = mulberry32((seed ^ 0x51ed) + maxSeats * 17 + (kind === 'cash' ? (lobbyTable.no || 0) : kind === 'mtt' ? 5 : kind === 'lan' ? 7 : 3));
  const engineSeats = new Array(maxSeats).fill(null);
  const seatFlags = new Array(maxSeats).fill('gb');
  const seatNames = new Array(maxSeats).fill('');
  const botMap = new Map();
  const mkBot = (i, pick) => {
    const persona = pick.persona || {};
    engineSeats[i] = { name: pick.name, stack: startStack, avatar: persona.avatar ? normalizeAvatar(persona.avatar) : null, flag: persona.flag || 'gb', botId: pick.idx };
    seatFlags[i] = persona.flag || 'gb'; seatNames[i] = pick.name;
    let bot = null;
    try { bot = new eng.Bot(persona, pick.name, mulberry32((seed ^ 0xb07) + i * 131)); } catch (e) { log('Bot ctor: ' + (e && e.message)); }
    botMap.set(i, { bot, persona, name: pick.name, flag: persona.flag || 'gb', avatar: persona.avatar ? normalizeAvatar(persona.avatar) : null, botId: pick.idx });
  };
  engineSeats[0] = { name: profile.name, stack: startStack, isHero: true, avatar: normalizeAvatar(profile.avatar), flag: profile.flag };
  seatFlags[0] = profile.flag || 'gb'; seatNames[0] = profile.name;
  if (kind === 'lan') {
    // humans at their assigned seats; bots fill the rest only when "fill empty seats with bots" is on
    const clients = Array.isArray(lanHost.clients) ? lanHost.clients : [];
    for (const c of clients) {
      const seat = Number(c && c.seat);
      if (!(seat > 0 && seat < maxSeats) || engineSeats[seat]) continue;
      const nm = String(c.name || 'Player').slice(0, 16) || 'Player';
      engineSeats[seat] = { name: nm, stack: startStack, avatar: c.avatar ? normalizeAvatar(c.avatar) : null, flag: c.flag || 'gb' };
      seatFlags[seat] = c.flag || 'gb'; seatNames[seat] = nm;
    }
    if (lanHost.fillBots) {
      const picks = selectBots(eng.BOTS, rng, maxSeats, []);
      let pi = 0;
      for (let i = 1; i < maxSeats; i++) {
        if (engineSeats[i]) continue;
        mkBot(i, picks[pi++] || { idx: 0, persona: {}, name: 'Player ' + i });
      }
    }
  } else {
    const picks = selectBots(eng.BOTS, rng, maxSeats - 1, prefer);
    for (let i = 1; i < maxSeats; i++) mkBot(i, picks[i - 1] || { idx: 0, persona: {}, name: 'Player ' + i });
  }

  // ── engine table ─────────────────────────────────────────────────────────
  const table = new eng.PokerTable({
    variant, seats: engineSeats, blinds, ante, maxSeats, rng: mulberry32(seed + 2024),
  });

  // ── world ────────────────────────────────────────────────────────────────
  const world = store.world;
  if (store.worldAvailable && world) {
    try {
      if (typeof world.showTable === 'function') {
        const p = world.showTable(room, maxSeats);
        if (p && typeof p.then === 'function') await Promise.race([p.catch((e) => log('showTable: ' + e.message)), delay(7000)]);
      }
      if (typeof world.enableDealer === 'function') { try { world.enableDealer(true); } catch (e) { log('enableDealer: ' + (e && e.message)); } }
      if (typeof world.setSeats === 'function') {
        world.setSeats(engineSeats.map((s, i) => (s ? { name: s.name, avatarConfig: s.avatar || (i === 0 ? profile.avatar : null), flag: s.flag || 'gb', isHero: i === 0 } : null)));
      }
      if (typeof world.setStacks === 'function') world.setStacks(engineSeats.map((s) => (s ? s.stack : null)));
      if (typeof world.setDealer === 'function') world.setDealer(-1);
      if (typeof world.setActive === 'function') world.setActive(-1);
      if (typeof world.setSpeed === 'function') world.setSpeed(store.settings.tableSpeed === 'fast' ? 1.6 : 1);
      if (typeof world.setFourColorDeck === 'function') world.setFourColorDeck(!!store.settings.fourColorDeck);
      if (typeof world.setCameraPreset === 'function') world.setCameraPreset('hero');
      // NOTE: setCameraPreset turns the director off → enable the dynamic camera AFTER the preset
      if (typeof world.setDynamicCamera === 'function') world.setDynamicCamera(!!store.settings.dynamicCamera);
      if (typeof world.setPot === 'function') world.setPot(0);
    } catch (e) { log('world table setup failed: ' + (e && e.message)); }
  }
  if (store.audio && store.audioAvailable && typeof store.audio.startAmbient === 'function') {
    try { store.audio.startAmbient(room); } catch (e) { /* ignore */ }
  }
  // voices: a new table starts with clean voices; load the manifest in the background
  stopVoices();
  ensureVoicesLoaded().catch(() => {});

  // ── seat voices (hero = profile.avatar.voice, bots deterministic by persona gender) ──
  const seatVoices = new Map();
  seatVoices.set(0, heroVoice());
  for (const [i, b] of botMap.entries()) seatVoices.set(i, botVoiceFor(i, b.persona));

  // ── session ──────────────────────────────────────────────────────────────
  const session = new TableSession({
    kind, variant, maxSeats, room, tableName, variantName, stakesLabel,
    blinds, ante, hph, roomLabel: room.charAt(0).toUpperCase() + room.slice(1),
    table, botMap, seatFlags, seatNames, sng, mtt, sngEntry, mttEntry, startStack, buyIn,
    uiRng: mulberry32(seed + 777), mttRemaining, single, botSkill, lanHost, seatVoices,
  });
  store.session = session;
  session.start();
  log(`session start: ${kind} ${tableName} seats=${maxSeats} buyIn=${buyIn} variant=${variant} skill=${botSkill}${single ? ' single' : ''}${lanHost ? ' clients=' + (lanHost.clients || []).length : ''}`);
  return session;
}
