// PKR — table session controller. Glue between PokerTable (engine events, synchronous) →
// async animation queue → PKRWorld animations → TableHud, plus bankroll/stats/hand-history,
// cash add-chips, Sit & Go and MTT flows.
import {
  store, emit, saveProfile, saveSettings, appendHand, getBankroll, addBankroll, log, normalizeVoice, normalizeAvatar, avatarGender,
} from './store.js';
import {
  fmtMoney, fmtMoney2, fmtChips, fmtChipsShort, fmtCountdown, fmtNum, fmtStakes, cardToStr, cardText, delay, clamp, toast, openModal, confirmDialog,
} from './ui/widgets.js';
import { TableHud, EMOTES } from './ui/tableHud.js';
import { heroStrength, loadEvaluator } from './ui/strength.js';
import { publicEquity } from './ui/equity.js';
import { mulberry32, VARIANT_INFO, makeBlindSchedule, skillLabel } from './ui/lobbyData.js';
import { dealerVoice, playerVoice, stopVoices, heroVoice, botVoiceFor, EMOTE_VOICE, ensureVoicesLoaded } from './ui/voice.js';
import { trackStreetBet, drawUnique } from './ui/sessionGuards.js';

const escHtml = (x) => String(x == null ? '' : x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const HERO = 0;
const HERO_TIME_MS = 30000;
const LAN_TURN_MS = 45000;
const REACT_MEMORY_HANDS = 5;   // REVIEW (Astra #4): bots never repeat a literal line/emote within 5 hands
const CELEBRATE_EMOTES = new Set(['shipit', 'party', 'laugh']);   // only after the public hand end

// ── engine module loader (dynamic: modules are written in parallel) ─────────
let ENG = null;
export async function loadEngineModules(force = false) {
  if (ENG && !force) return ENG;
  const res = { PokerTable: null, Bot: null, BOTS: null, SitAndGo: null, Tournament: null, MttField: null, VARIANTS: null, evaluator: null, errors: [] };
  try { const m = await import('./engine/table.js'); res.PokerTable = m.PokerTable || null; if (!res.PokerTable) res.errors.push('table.js: no PokerTable export'); } catch (e) { res.errors.push('table.js: ' + (e && e.message)); }
  try { const m = await import('./engine/bot.js'); res.Bot = m.Bot || null; } catch (e) { res.errors.push('bot.js: ' + (e && e.message)); }
  try { const m = await import('./engine/botData.js'); res.BOTS = Array.isArray(m.BOTS) ? m.BOTS : null; } catch (e) { res.errors.push('botData.js: ' + (e && e.message)); }
  try {
    const m = await import('./engine/tournament.js');
    res.SitAndGo = m.SitAndGo || null; res.Tournament = m.Tournament || null; res.MttField = m.MttField || null;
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
      startStack: cfg.startStack, buyIn: cfg.buyIn,
      // REVIEW (Astra #4): three independent RNG streams — bot strategy, pacing (think time / timers) and social
      // presentation (chat/emote chances) never share draws, so hidden cards cannot influence how long a bot
      // "thinks" or whether/what it says. `rng` stays as an alias of the social stream for older callers/tests.
      // three independent streams derived from the session seed when the factory does not pass explicit ones
      rngBot: typeof cfg.rngBot === 'function' ? cfg.rngBot : mulberry32(((Number(cfg.seed) || 1) ^ 0xb07b07) >>> 0),
      rngPace: typeof cfg.rngPace === 'function' ? cfg.rngPace : mulberry32(((Number(cfg.seed) || 1) ^ 0x9ace01) >>> 0),
      rngSocial: typeof cfg.rngSocial === 'function' ? cfg.rngSocial : mulberry32(((Number(cfg.seed) || 1) ^ 0x50c1a1) >>> 0),
    });
    this.rng = this.rngSocial;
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
    // F5: guest messages that arrived before the host was ready for them (still dealing / animating / presenting).
    // Queued per seat with the hand they belong to and applied the moment the seat is actually prompted (act)
    // or the hand result is on the table (show) — a valid guest action is never dropped.
    this.lanPendingActs = new Map();           // seat → { handNo, action, amount, at }
    this.lanPendingShow = new Map();           // seat → { handNo, at }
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
    this.reactUsed = new Map();   // per-hand, per-seat set of reaction keys ('chat:<line>' | 'emote:<id>') — QA issue 3a
    this.reactHist = new Map();   // REVIEW (Astra #4): per-seat Map(key → handNo) — a bot never repeats a line/emote for 5 hands
    this.lastPreAct = null;       // snapshot of the street BEFORE the action currently being applied (bet vs raise wording)
    this.lastSnap = null;         // public snapshot of the engine event being presented (set by the pump)
    // REVIEW (Claude B11): ordering action > emote. Gestures that would interrupt a chip action (or a bot's emote while
    // the hero decides) are queued; delayed social timers (the Thanks reply) are tied to the hand token and cancelled
    // the moment the next hand starts, so nothing fires into the next deal.
    this.actionPhase = 0;         // > 0 while a chip action animation is in flight
    this.pendingEmotes = [];      // [{seat, id, target, handNo}]
    this.reactEpoch = 0;          // bumped on every new hand (invalidates scheduled social timers)
    this.socialTimers = [];
    this.botThinkScale = 1;       // test knob: scales ONLY the bot think time (presentation timings untouched)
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
    // ── G1: pot bookkeeping — chips already collected in the pot vs. chips in front of seats this street ──
    this.potCollected = 0;        // world pot amount after the last collectBets / setPot
    this.anteSum = 0;             // antes collected at the start of this hand
    this.lastWinInfo = null;      // exact engine payout handed to world.awardPot
    this.lastRefund = 0;          // unmatched raise that went back to a seat at hand end
    // ── G2/G9: presentation snapshot ── (this.state is ONLY ever set from the event being presented)
    this.prevHandNo = 0;
    // ── G3: hero turn clock ──
    this.heroTurnSeq = 0;
    // ── G4/G5: tournament field model (entrants / survivors / local / outsiders / eliminations) ──
    this.mttEntrants = 0;
    this.mttFieldModel = null;
    this.mttElims = [];
    this.mttSettledHand = 0;
    this.mttFinalTableAtHand = 0;
    this.preHandStacks = [];
    this.mttPlace = null;
    this.lastPosition = null;
    // ── G8/G18: tournament clock (play time, active hand level vs clock-planned level, breaks) ──
    this.mttActiveLevel = null;
    this.mttClockBaseSecs = 0;
    this.mttClockRunFrom = 0;
    this.mttBreak = { active: false, afterLevel: null, secs: 0, until: 0, remainingSecs: 0 };
    this.mttBreakPending = null;
    this.mttBreaksSeen = new Set();
    this.mttBreakSkip = !!(cfg.mttEntry && cfg.mttEntry.breakSkip);
    this.mttBreakTimer = null;
    this.mttAnnouncedLevel = 0;
    this._mttSig = '';
    // ── G11: early public reveal (all-in) ──
    this.publicReveals = [];
    // ── TRACK 2 interface state (G10 show choice, G12 public equity, G13 result, G14 seat panels, G15 pre-action) ──
    this.showdownPots = [];
    this.shownSeats = new Set();        // seats whose hole cards are public this hand (reveal / showdown / Show)
    this.showDecision = null;           // { timer } while the hero may choose Show / Don't show
    this.showDecisionMs = 0;            // test knob: 0 → pace(4800)
    this.botShowChance = 0.3;           // G10: bots show a won hand without showdown now and then
    this.publicEquity = null;           // G12: { exact, runouts, bySeat, hands }
    this.lastResult = null;             // G13: result panel model of the last hand
    this.preAction = null;              // G15: preselected hero action { kind, amount }
    this.lastPreExec = null;            // G15 telemetry: { handNo, kind, action }
    this.lastShowChoice = null;         // G10 telemetry: { handNo, show, seat }
    // ── fidelity: voices + peek ────────────────────────────────────────────
    this.seatVoice = cfg.seatVoices || this.seatVoice || new Map();   // seat → voice id (m1..m8 / f1..f8)
    this.peeked = false;
    this.prevBoardLen = 0;
    this.heroTurnSpoke = false;
    this.bustSpoken = new Set();

    this.handlers = {
      handStart: (p, s, pre) => this.onHandStart(p, s, pre),
      blinds: (p, s, pre) => this.onBlinds(p, s, pre),
      hole: (p, s, pre) => this.onHole(p, s, pre),
      turn: (p, s, pre) => this.onTurn(p, s, pre),
      acted: (p, s, pre) => this.onActed(p, s, pre),
      street: (p, s, pre) => this.onStreet(p, s, pre),
      reveal: (p, s, pre) => this.onReveal(p, s, pre),
      showdown: (p, s, pre) => this.onShowdown(p, s, pre),
      handEnd: (p, s, pre) => this.onHandEnd(p, s, pre),
      notEnoughPlayers: (p, s, pre) => this.onNotEnoughPlayers(p, s, pre),
    };
    // MTT clock: play time runs from the start (frozen during breaks, see pauseMttClock/resumeMttClock)
    this.mttClockBaseSecs = 0;
    this.mttClockRunFrom = Date.now();
    if (this.kind === 'mtt' && this.mtt) this.initMttField();
    this.bindHud();
    this.bindTable();
  }

  // ── G4/G5: tournament field ────────────────────────────────────────────────
  initMttField() {
    const seats = this.maxSeats;
    const entrants = Math.max(Number(this.mtt && this.mtt.entrants) || 0, Number(this.mttEntry && this.mttEntry.entrants) || 0, seats, 2);
    this.mttEntrants = entrants;
    const FK = ENG && ENG.MttField;
    if (FK) {
      this.mttFieldModel = new FK({ entrants, seats, startStack: this.startStack, prizeFor: (place) => safe(() => Number(this.mtt.prizeFor(place)) || 0, 0) });
    } else {
      // minimal fallback (should not happen: loadEngineModules exposes MttField)
      this.mttFieldModel = null;
    }
    const st = this.state || {};
    if (this.mttFieldModel) {
      this.mttFieldModel.initLocal(st.seats || []);
      this.mttRemaining = this.mttFieldModel.outsiders;
      this.mttFinalAnnounced = false;
    }
  }

  mttField() {
    if (this.mttFieldModel) return this.mttFieldModel.totalRemaining();
    return this.aliveSeats().length + this.mttRemaining;
  }

  /** { place, of, entrants, estimate, finalTable } for the hero from the settled stacks. */
  mttPosition() {
    if (!this.mttFieldModel) return null;
    const p = this.mttFieldModel.position(HERO);
    this.lastPosition = p;
    return p;
  }

  /** One settle per hand: update settled stacks + process local busts exactly once (G4/G5). */
  mttSettleHand(handNo = this.handNo) {
    if (!this.mttFieldModel) return [];
    if (this.mttSettledHand === handNo) return [];
    this.mttSettledHand = handNo;
    const st = safe(() => this.table.getState()) || {};
    const stacks = (st.seats || []).map((s) => (s && s.empty !== true ? Number(s.stack) || 0 : null));
    const busts = this.mttFieldModel.settleHand({ stacks, preStacks: this.preHandStacks });
    for (const e of busts) {
      this.mttElims.push(e);
      if (e.seat === HERO) continue;      // the hero's own finish is presented by finishTournament
      const prizeTxt = e.prize > 0 ? ` — ${fmtMoney2(e.prize)}` : '';
      const line = `${e.name} finished ${ordinal(e.place)}${prizeTxt}`;
      this.hud.chatLine('sys', '', line);
      this.hud.handHistoryLine(`<b>${e.name}</b> finished ${ordinal(e.place)}${prizeTxt}`);
      if (this.hud.showNotice) this.hud.showNotice(line, 'gold');
    }
    this.mttRemaining = this.mttFieldModel.outsiders;
    return busts;
  }

  // ── wiring ────────────────────────────────────────────────────────────────
  bindHud() {
    const hud = this.hud;
    hud.onAction = (action, amount) => this.heroAct(action, amount);
    hud.onShowChoice = (show) => this.answerShowChoice(show);
    hud.onPreAction = (pre) => this.setPreAction(pre);
    hud.onSitOut = (want) => this.setSitOut(want);
    hud.onSkipBreak = () => this.skipBreak();
    hud.onChat = (text) => this.heroChat(text);
    hud.onEmote = (id, target) => this.heroEmote(id, target);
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
      // REVIEW (Astra #3): capture an immutable PUBLIC snapshot synchronously at the instant the engine emits.
      // The engine can run out the rest of the hand synchronously (preflop all-in + call → flop/turn/river/handEnd)
      // while the presentation queue is still awaiting a world animation. Every handler therefore presents from
      // THIS snapshot and must never call table.getState() again after an await — otherwise the world would get
      // final stacks (winner!) before the flop is dealt.
      const snap = this.captureSnapshot();
      const pre = type === 'acted' ? this.lastPreAct : null;
      if (type === 'acted') this.lastPreAct = null;
      if (this.isLanHost) {
        // F5: a human guest gets its turn prompt only when the host is actually ready to receive the act
        // (onTurn arms remoteWait after its deal/animations and emits the prompt itself). An early act that
        // still arrives is queued per seat (lanPendingActs) and applied at the prompt.
        const turnSeat = type === 'turn' && p ? Number(p.seat) : -1;
        if (!(type === 'turn' && this.clientBySeat.has(turnSeat))) this.lanEmitEvent(type, p);
      }
      this.q.push({ type, p, snap, pre });
      this.pump();
    };
    for (const ev of ['handStart', 'blinds', 'hole', 'turn', 'acted', 'street', 'reveal', 'showdown', 'handEnd', 'notEnoughPlayers']) {
      try { t.on(ev, push(ev)); } catch (e) { log('table.on(' + ev + ') failed: ' + e.message); }
    }
  }

  /** A fresh, self-contained public state copy (getState() already returns new objects/arrays). */
  captureSnapshot() {
    const s = safe(() => this.table.getState());
    return s || this.state || { seats: [] };
  }

  /** Remember the street state right before we hand an action to the engine (opening bet vs raise wording). */
  notePreAct(seat) {
    const st = this.state || {};
    const s = st.seats && st.seats[seat];
    this.lastPreAct = {
      seat, street: st.street || '', currentBet: Number(st.currentBet) || 0, pot: Number(st.pot) || 0,
      seatBet: s ? Number(s.bet) || 0 : 0, handNo: this.handNo,
    };
  }

  // ── world helpers (async, timeout-guarded) ───────────────────────────────
  async w(method, ...args) {
    // REVIEW: a closed session must never touch the world again — a handler that was mid-await when leave() ran
    // would otherwise resume and write (bets/stacks) into the NEXT table's fresh world state.
    if (this.closed) return undefined;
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
    if (this.closed) return;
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
        this.lastSnap = ev.snap || null;
        try { await fn(ev.p || {}, ev.snap || null, ev.pre || null); } catch (e) { this.err('handle ' + ev.type, e); }
        this.lastSnap = null;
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
  /** F3: round a chip amount to the table's chip unit (whole chips in tournaments, cents in cash games). */
  roundChipAmount(v) {
    const x = Number(v);
    if (!Number.isFinite(x)) return x;
    const step = (this.table && Number(this.table.chipStep)) || 0.01;
    if (step >= 1) return Math.round(x);
    return Math.round(Math.round(x / step) * step * 100) / 100;
  }
  // ── fidelity: voices ─────────────────────────────────────────────────────
  voiceOf(seat) {
    const v = this.seatVoice.get(seat);
    if (v) return v;
    return seat === HERO ? heroVoice() : botVoiceFor(seat, {});
  }
  dealer(line) { if (line) dealerVoice(line); }
  sayVoice(seat, base) { if (base) playerVoice(this.voiceOf(seat), base); }
  chipStr(v) { return this.cashLike ? fmtMoney2(v) : fmtChips(v); }
  heroName() { return (store.profile && store.profile.name) || 'You'; }
  /** G7: tournament surfaces never show cash dollars; free-text engine summaries ("raises to $40,000") are rewritten. */
  tourneyText(txt) {
    const t = String(txt == null ? '' : txt);
    if (this.cashLike) return t;
    return t.replace(/\$\s?([0-9][0-9,]*(?:\.[0-9]+)?)/g, (m, n) => fmtNum(Math.round(Number(String(n).replace(/,/g, '')) || 0)));
  }
  /** G14: optional world seat→screen projection (coord-to-world W4); null → the HUD falls back to its layout ellipse. */
  seatScreenPos(seat) {
    try {
      const w = store.world;
      if (store.worldAvailable && w && typeof w.seatScreen === 'function') {
        const p = w.seatScreen(seat);
        if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) return p;
      }
    } catch (e) { /* ignore */ }
    return null;
  }
  /** Screen position (CSS px) of the pot label on the felt, used by the HUD to keep seat panels off it. */
  potScreenPos() {
    try {
      const w = store.world;
      if (!store.worldAvailable || !w || !w.camera || !w.table) return null;
      const pl = w.table.potLabel;
      const sp = pl && (pl.sprite || pl);
      if (!sp || typeof sp.getWorldPosition !== 'function' || !sp.position) return null;
      const V = sp.position.constructor;
      const v = new V();
      sp.getWorldPosition(v);
      v.project(w.camera);
      if (!Number.isFinite(v.x) || !Number.isFinite(v.y) || !(v.z < 1)) return null;
      const c = w.canvas;
      const rect = (c && c.getBoundingClientRect) ? c.getBoundingClientRect() : null;
      const wd = (rect && rect.width) || (typeof window !== 'undefined' ? window.innerWidth : 1280) || 1280;
      const ht = (rect && rect.height) || (typeof window !== 'undefined' ? window.innerHeight : 800) || 800;
      return { x: (rect ? rect.left : 0) + (v.x * 0.5 + 0.5) * wd, y: (rect ? rect.top : 0) + (-v.y * 0.5 + 0.5) * ht };
    } catch (e) { return null; }
  }
  seatAct(seat, text, opts) { if (this.hud && typeof this.hud.seatAction === 'function') this.hud.seatAction(seat, text, opts); }
  /** F3: only real AI bots may show a won hand automatically — never the hero, never a human LAN guest. */
  isBotSeat(seat) {
    const i = Number(seat);
    if (!(i > 0)) return false;
    if (this.clientBySeat && this.clientBySeat.has(i)) return false;
    const b = this.bots && this.bots.get(i);
    return !!(b && b.bot);
  }

  // ── G15: preselected actions (Check/Fold · Call any · Call X) ──
  heroCallAmount() {
    const st = this.state || {};
    const hero = st.seats ? st.seats[HERO] : null;
    if (!hero) return 0;
    const cur = Number(st.currentBet) || 0;
    const bet = Number(hero.bet) || 0;
    const due = Math.max(0, Math.round((cur - bet) * 100) / 100);
    const stack = Math.max(0, Number(hero.stack) || 0);
    return Math.min(due, Math.round(stack * 100) / 100);   // a short stack can only call what it has (all-in)
  }
  preInfo() {
    const st = this.state || {};
    const hero = st.seats ? st.seats[HERO] : null;
    const live = !!(st && st.street && st.street !== 'idle' && !st.handOver && hero && !hero.folded && hero.out !== true && hero.status !== 'out' && hero.inHand !== false);
    // F3: a hero with no chips behind (all-in) or a finished hand cannot preselect anything
    const hasChips = !!hero && !hero.allIn && hero.status !== 'allin' && (Number(hero.stack) || 0) > 0;
    return { canPre: !!live && hasChips && !this.closed, callAmount: (live && hasChips) ? this.heroCallAmount() : 0 };
  }
  setPreAction(pre) {
    if (!pre || !pre.kind || !['checkfold', 'callany', 'call', 'fold'].includes(pre.kind)) { this.preAction = null; return; }
    this.preAction = { kind: pre.kind, amount: Number(pre.amount) || 0 };
  }
  /** Resolve the preselection against the legal actions of the REAL turn (never an illegal action). */
  applyPreAction(legal) {
    const pre = this.preAction;
    this.preAction = null;
    if (!pre || !legal) return null;
    const call = this.heroCallAmount();       // the real (possibly all-in) call amount for this turn
    let d = null;
    if (pre.kind === 'checkfold') d = legal.canCheck ? { action: 'check' } : (legal.canFold ? { action: 'fold' } : null);
    else if (pre.kind === 'callany') d = legal.canCheck ? { action: 'check' } : (legal.canCall ? { action: 'call' } : (legal.canFold ? { action: 'fold' } : null));
    else if (pre.kind === 'call') {
      if (legal.canCheck) d = { action: 'check' };
      else if (legal.canCall && call <= (Number(pre.amount) || 0) + 1e-6) d = { action: 'call' };
      else if (legal.canFold) d = { action: 'fold' };
    } else if (pre.kind === 'fold') d = legal.canFold ? { action: 'fold' } : null;
    if (d) this.lastPreExec = { handNo: this.handNo, kind: pre.kind, action: d.action };
    return d;
  }

  // ── G12: public win percentages for the revealed hands (never for hidden cards) ──
  computePublicEquity() {
    const rev = (this.publicReveals || []).filter((r) => r && Array.isArray(r.cards) && r.cards.length >= 2);
    if (rev.length < 2) { this.publicEquity = null; return; }
    let r = null;
    try {
      r = publicEquity({ variant: this.variant, hands: rev.map((x) => ({ seat: x.seat, cards: x.cards.slice() })), board: this.board || [], seed: 7 + (this.handNo || 0) });
    } catch (e) { this.err('publicEquity', e); }
    if (!r) { this.publicEquity = null; return; }
    const bySeat = {};
    for (const h of r.hands) bySeat[h.seat] = h.winPct;
    this.publicEquity = { exact: !!r.exact, runouts: r.runouts, bySeat, hands: r.hands };
    if (this.hud && typeof this.hud.seatEquity === 'function') this.hud.seatEquity(bySeat);
    if (typeof bySeat[HERO] === 'number' && !this.heroFolded) {
      this.heroStr = { name: this.heroStr.name, winPct: Math.round(bySeat[HERO]) };
      this.updateHeroPanel();
    }
  }
  /**
   * Hero stack label for the HUD hole-card panel: "Stack $5.00 · Seat 1" / "Stack: 1,500 · Seat 1".
   * G2: reads the snapshot of the event being PRESENTED (this.state) — never the live engine, which may
   * already be several streets/events ahead (e.g. an all-in run-out with final stacks).
   */
  heroSeatLabel(withCards) {
    const st = this.state || {};
    const hero = st.seats ? st.seats[HERO] : null;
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
  /** Tournament blinds: "10K / 20K (+2K)" (ante = 10% of BB); cash tables keep their $ stakes. */
  blindsStr(b = this.blinds) {
    if (this.cashLike) return fmtStakes(b.sb, b.bb);
    const ante = Number(this.ante) || 0;
    return `${fmtChipsShort(b.sb)} / ${fmtChipsShort(b.bb)}${ante > 0 ? ` (+${fmtChipsShort(ante)})` : ''}`;
  }
  playerAt(seat) {
    const s = (this.state && this.state.seats && this.state.seats[seat]) || null;
    return { index: seat, name: (s && s.name) || this.seatNames[seat] || 'Player', flag: this.seatFlags[seat] || 'gb', stack: s ? s.stack : 0 };
  }
  isCash() { return this.kind === 'cash'; }
  elapsedSecs() {
    // hand-based clock (tests): deterministic tournament time per hand
    if (this.clockPerHand > 0) return Math.max(0, (this.handNo || 0) * this.clockPerHand);
    if (this.kind === 'mtt' || this.kind === 'sng') {
      // G18: play time excludes breaks — the level clock is frozen while the session is on a break
      const running = this.mttClockRunFrom > 0 && !(this.mttBreak && this.mttBreak.active);
      const run = running ? ((Date.now() - this.mttClockRunFrom) / 1000) * (this.clockScale > 0 ? this.clockScale : 1) : 0;
      return Math.max(0, this.mttClockBaseSecs + run);
    }
    return Math.max(0, (Date.now() - this.t0) / 1000) * (this.clockScale > 0 ? this.clockScale : 1);
  }
  pauseMttClock() {
    if (this.mttClockRunFrom > 0) {
      this.mttClockBaseSecs += ((Date.now() - this.mttClockRunFrom) / 1000) * (this.clockScale > 0 ? this.clockScale : 1);
      this.mttClockRunFrom = 0;
    }
  }
  resumeMttClock() {
    if (this.mttClockRunFrom === 0) this.mttClockRunFrom = Date.now();
  }

  // ── G8/G18: tournament clock, level pending, breaks ─────────────────────────
  /** Snapshot of the tournament clock: clock-planned level, active hand level, next break, break state. */
  mttClockState() {
    const t = this.elapsedSecs();
    const planned = this.mtt ? safe(() => this.mtt.currentLevel(t)) : null;
    const br = this.mtt ? (safe(() => this.mtt.breakInfo(t, this.mttBreaksSeen)) || {}) : {};
    const active = this.mttActiveLevel || (planned ? { level: planned.level, sb: planned.sb, bb: planned.bb, ante: planned.ante || 0 } : null);
    const inBreak = !!this.mttBreak.active;
    return {
      t, planned, active, inBreak,
      nextBreakInSecs: br.nextBreakInSecs != null ? br.nextBreakInSecs : null,
      nextBreakAfterLevel: br.afterLevel != null ? br.afterLevel : null,
      nextBreakSecs: br.secs || 0,
      breakDue: br.nextBreakInSecs === 0 && br.afterLevel != null,
      breakRemainingSecs: inBreak ? Math.max(0, Math.ceil((this.mttBreak.until - Date.now()) / 1000)) : 0,
      breakAfterLevel: inBreak ? this.mttBreak.afterLevel : null,
    };
  }

  /** G18: has the play clock reached a break boundary? Marks it seen; queues a break (or skips offline). */
  mttCheckBreakDue() {
    if (this.kind !== 'mtt' || !this.mtt || !Array.isArray(this.mtt.breaks) || !this.mtt.breaks.length) return false;
    if (this.mttBreak.active || this.mttBreakPending) return false;
    const cs = this.mttClockState();
    if (!cs.breakDue || cs.nextBreakAfterLevel == null) return false;
    const afterLevel = cs.nextBreakAfterLevel;
    if (this.mttBreaksSeen.has(afterLevel)) return false;
    this.mttBreaksSeen.add(afterLevel);
    if (this.mttBreakSkip) {
      this.hud.chatLine('sys', '', `Break after level ${afterLevel} — offline play continues.`);
      return false;
    }
    this.mttBreakPending = { afterLevel, secs: cs.nextBreakSecs };
    return true;
  }

  beginBreak() {
    const p = this.mttBreakPending;
    this.mttBreakPending = null;
    if (!p || this.closed || this.finished) return;
    const secs = Math.max(1, Math.min(3600, Math.round(Number(p.secs) || 300)));
    this.pauseMttClock();
    this.mttBreak = { active: true, afterLevel: p.afterLevel, secs, until: Date.now() + secs * 1000, remainingSecs: secs };
    clearTimeout(this.nextHandTimer);
    clearTimeout(this.mttBreakTimer);
    this.mttBreakTimer = setTimeout(() => { if (!this.closed) this.endBreak(); }, secs * 1000 + 20);
    this.hud.chatLine('sys', '', `Break — ${fmtCountdown(secs)} (after level ${p.afterLevel}).`);
    this.hud.handHistoryLine(`<b>Break</b> after level ${p.afterLevel} (${fmtCountdown(secs)})`);
    // F3: the break panel takes over from the result panel (never hidden behind it) and offers Skip break
    if (typeof this.hud.hideResult === 'function') this.hud.hideResult();
    if (typeof this.hud.showBreak === 'function') this.hud.showBreak({ secs, afterLevel: p.afterLevel });
    else this.hud.showBetween({ sitOut: false, text: `Break · ${fmtCountdown(secs)} — the next hand starts when the break ends.` });
    this._mttSig = '';
    this.refreshMttInfo(true);
  }

  endBreak() {
    if (!this.mttBreak.active) return;
    clearTimeout(this.mttBreakTimer);
    this.mttBreakTimer = null;
    this.mttBreak = { active: false, afterLevel: null, secs: 0, until: 0, remainingSecs: 0 };
    this.resumeMttClock();
    this.hud.chatLine('sys', '', 'Break is over — play resumes.');
    this._mttSig = '';
    this.refreshMttInfo(true);
    if (!this.closed && !this.finished && store.session === this) this.scheduleNextHand(this.pace(700));
  }

  /** Offline / manual: end a running break now (or cancel a pending one). */
  skipBreak() {
    if (this.mttBreak.active) { this.hud.chatLine('sys', '', 'Break skipped.'); this.endBreak(); return true; }
    if (this.mttBreakPending) { this.mttBreakPending = null; return true; }
    return false;
  }

  /** Refresh the tournament info panel/header when any clock value changed (called from tick / transitions). */
  refreshMttInfo(force = false) {
    if (this.closed || !this.hud) return;
    if (this.kind === 'mtt' && this.mtt) {
      const cs = this.mttClockState();
      if (cs.planned) this.mttLevel = cs.planned;
      const pos = this.mttPosition();
      const sig = [cs.planned && cs.planned.level, cs.planned && cs.planned.nextInSecs, cs.nextBreakInSecs, cs.inBreak, cs.breakRemainingSecs,
        pos && pos.place, pos && pos.of, pos && pos.estimate, this.blinds.sb, this.blinds.bb, this.ante,
        this.mttActiveLevel && this.mttActiveLevel.level, this.handNo].join('|');
      if (force || sig !== this._mttSig) {
        this._mttSig = sig;
        this.hud.setInfo(this.infoRows());
        this.updateHeader();
      }
    } else if (this.kind === 'sng') {
      this.hud.setInfo(this.infoRows());
      this.updateHeader();
    }
  }

  playerRows(activeSeat = -1) {
    // G2/G9: always built from the presented snapshot (this.state), never from the live engine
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

  /** Seats with a live player, read from the presented snapshot; an all-in player (stack 0, status 'allin') still counts. */
  aliveSeats() {
    const st = this.state || safe(() => this.table.getState()) || {};
    return (st.seats || []).filter((s) => s && s.empty !== true && !s.out && s.status !== 'out' && ((Number(s.stack) || 0) > 0 || s.status === 'allin'));
  }
  /** Local players still in the tournament (field model when present: includes a just-busted player until settled). */
  localAliveCount() {
    if (this.mttFieldModel) return this.mttFieldModel.localCount();
    return this.aliveSeats().length;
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
    if (this.kind === 'mtt' && this.mtt) this.refreshMttInfo(true);
    this.updateHeroPanel();
    this.hud.setHandNo(0);
    this.hud.chatLine('sys', '', `Welcome to ${this.tableName} — ${this.variantName}.`);
    if (this.kind === 'cash' || this.kind === 'lan') this.hud.chatLine('sys', '', `Blinds ${this.blindsStr()}. Play money only — good luck!`);
    else if (this.kind === 'sng') this.hud.chatLine('sys', '', `Sit & Go — ${fmtNum(this.startStack)} starting chips, ${this.sngEntry ? this.sngEntry.paid : 2} places paid. Good luck!`);
    else this.hud.chatLine('sys', '', `${this.tableName} — ${fmtNum(this.mttEntry.entrants)} entrants, ${fmtNum(this.startStack)} starting chips. Good luck!`);
    if (this.isLanHost) this.lanWelcome();
    this.hud.showWaiting('the first hand', { canPre: false });
    this.scheduleNextHand(this.pace(1100));
  }

  scheduleNextHand(ms) {
    if (this.closed || this.finished) return;
    clearTimeout(this.nextHandTimer);
    this.nextHandTimer = setTimeout(() => { if (!this.closed) this.startNextHand(); }, Math.max(50, ms));
  }

  /** G8: announce a new blind level once (chat + compact notice + existing levelup sound). */
  announceLevelUp(lvl) {
    if (!lvl) return;
    const ante = Number(lvl.ante) || 0;
    const bstr = `${fmtChips(Number(lvl.sb) || 0)}, ${fmtChips(Number(lvl.bb) || 0)}`;
    const anteTxt = ante > 0 ? fmtChips(ante) : '0';
    this.hud.chatLine('sys', '', `Level up! Level ${lvl.level}: Ante - ${anteTxt} · Blinds - ${bstr}`);
    this.hud.handHistoryLine(`<b>Level up!</b> Level ${lvl.level}: Ante ${anteTxt}, Blinds ${bstr}`);
    if (this.hud.showNotice) this.hud.showNotice(`Level up! Level ${lvl.level} · Blinds ${this.blindsStr()}`, 'gold', 3600);
    emit('levelup');
  }

  applyBlinds() {
    let lvl = null;
    if (this.kind === 'sng' && this.sng) {
      const nextHand = this.handNo + 1;
      lvl = safe(() => this.sng.levelForHand(nextHand));
      if (lvl) {
        this.sngLevel = lvl;
        const changed = !this.blinds || lvl.sb !== this.blinds.sb || lvl.bb !== this.blinds.bb || (Number(lvl.ante) || 0) !== (Number(this.ante) || 0);
        if (changed && this.handNo > 0) {
          this.blinds = { sb: lvl.sb, bb: lvl.bb };
          this.ante = lvl.ante || 0;
          try { this.table.setBlinds({ sb: lvl.sb, bb: lvl.bb }, this.ante); } catch (e) { this.err('setBlinds', e); }
          this.announceLevelUp(lvl);
        } else if (changed && this.handNo === 0) {
          this.blinds = { sb: lvl.sb, bb: lvl.bb };
          this.ante = lvl.ante || 0;
        }
      }
    } else if (this.kind === 'mtt' && this.mtt) {
      lvl = safe(() => this.mtt.currentLevel(this.elapsedSecs()));
      if (lvl) {
        const first = this.handNo === 0 || !this.mttActiveLevel;
        const newAnte = Number(lvl.ante) || 0;
        // G8: an ante-only change is a level change too
        const changed = !this.blinds || lvl.sb !== this.blinds.sb || lvl.bb !== this.blinds.bb || newAnte !== (Number(this.ante) || 0);
        if (first) {
          this.blinds = { sb: lvl.sb, bb: lvl.bb };
          this.ante = newAnte;
          this.mttActiveLevel = { level: lvl.level, sb: lvl.sb, bb: lvl.bb, ante: newAnte };
          this.mttAnnouncedLevel = Math.max(this.mttAnnouncedLevel, lvl.level || 1);
        } else if (changed) {
          this.blinds = { sb: lvl.sb, bb: lvl.bb };
          this.ante = newAnte;
          try { this.table.setBlinds({ sb: lvl.sb, bb: lvl.bb }, this.ante); } catch (e) { this.err('setBlinds', e); }
          this.mttActiveLevel = { level: lvl.level, sb: lvl.sb, bb: lvl.bb, ante: newAnte };
          if ((lvl.level || 0) > this.mttAnnouncedLevel) {
            this.mttAnnouncedLevel = lvl.level || 0;
            this.announceLevelUp(lvl);
          }
        } else {
          this.mttActiveLevel = { level: lvl.level, sb: lvl.sb, bb: lvl.bb, ante: newAnte };
          if ((lvl.level || 0) > this.mttAnnouncedLevel) { this.mttAnnouncedLevel = lvl.level || 0; this.announceLevelUp(lvl); }
        }
        this.mttLevel = lvl;
        this.mttLevelIdx = lvl.level;
      }
    }
  }

  startNextHand() {
    if (this.closed || this.finished) return;
    if (this.sitOut && this.isLanHost) {
      // F4: in a LAN game sitting out applies to the host's own seat only — the guests keep playing
      // (the engine skips the sitting-out seat); the host sees the between panel + the "I'm back" bar
      this.hud.showBetween({ sitOut: true });
      if (!this.handRunning() && !this.remoteWait) {
        // fall through: deal the next hand for the others
      } else return;
    }
    if (this.sitOut && !this.isLanHost) {
      // F3: the result presentation is over → between-hand controls take over (visible "I'm back")
      if (this.hud && typeof this.hud.hideResult === 'function') this.hud.hideResult();
      if (this.hud && typeof this.hud.seatEquity === 'function') this.hud.seatEquity({});
      if (this.hud && typeof this.hud.setSitOut === 'function') this.hud.setSitOut(true);
      this.hud.showBetween({ sitOut: true });
      return;
    }
    if (store.session !== this) return;
    // G18: a break that came due runs between hands — the running hand has just finished; no new deal
    if (this.kind === 'mtt' && this.mtt) {
      this.mttCheckBreakDue();
      if (this.mttBreakPending) { this.beginBreak(); return; }
      if (this.mttBreak.active) return;
    }
    this.applyBlinds();
    if (this.cashLike) this.cashTopUpBots();
    if (this.isLanHost) { this.lanPruneGone(); this.lanRefillBots(); this.lanTopUpClients(); }
    if (this.kind === 'sng' && this.checkSngEnd()) return;
    if (this.kind === 'mtt') {
      if (this.mttAfterHand()) return;
      this.mttRefillTable();
    }
    const st = safe(() => this.table.getState());
    const seatsPre = (st && st.seats) || [];
    const hero = seatsPre[HERO];
    this.preHandHeroStack = hero ? Number(hero.stack) || 0 : 0;
    // G4/G5: stacks before the blinds of this hand — tie-break basis for simultaneous busts
    this.preHandStacks = seatsPre.map((s) => (s && s.empty !== true ? Number(s.stack) || 0 : null));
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
  /**
   * QA issue 1 — wipe every trace of the previous hand BEFORE the new deal (defence in depth).
   * The world exposes clearHand(): board meshes + board, every bet stack + bet label, hole cards, pot + pot label,
   * win piles (and it bumps its hand token so stale pot/win tweens drop out). Older worlds fall back to
   * collectBets + bet(seat, 0) + dealBoard([]) so the felt is still emptied piece by piece.
   */
  async clearHandForNewHand() {
    // REVIEW (Claude B11): a delayed Thanks/emote from the previous hand must never fire into this deal
    this.cancelSocialTimers();
    this.reactEpoch += 1;
    this.pendingEmotes.length = 0;
    this.streetBets.clear();
    const w = store.world;
    if (!store.worldAvailable || !w) return;
    if (typeof w.clearHand === 'function') {
      await this.w('clearHand');
      return;
    }
    try { await this.w('collectBets'); } catch (e) { /* ignore */ }
    for (let i = 0; i < this.maxSeats; i++) {
      try { if (Array.isArray(w.bets) && w.bets[i]) await this.w('bet', i, 0); } catch (e) { /* ignore */ }
    }
    try { if (Array.isArray(w.board) && w.board.length) await this.w('dealBoard', []); } catch (e) { /* ignore */ }
    try { await this.w('setPot', 0); } catch (e) { /* ignore */ }
  }

  async onHandStart(p, snap) {
    // QA issue 1: unconditional reset of the 3D table first — the blinds / hole cards of this hand are only
    // dealt after the previous hand's board, bet stacks/labels and pot are gone from the felt.
    await this.clearHandForNewHand();
    const st = snap || this.table.getState();
    this.state = st;
    this.prevHandNo = this.handNo;
    this.handNo = p.handNo || this.handNo + 1;
    this.heroStackStart = this.preHandHeroStack;
    // clear any chips that stayed in front of seats (legacy fallback for worlds without clearHand)
    for (const seat of Array.from(this.streetBets.keys())) await this.w('bet', seat, 0);
    this.streetBets.clear();
    // G1: pot bookkeeping resets with the hand
    this.potCollected = 0;
    this.anteSum = 0;
    this.lastRefund = 0;
    this.publicReveals = [];
    // TRACK 2: per-hand interface state
    this.showdownPots = [];
    this.shownSeats.clear();
    this.publicEquity = null;
    this.preAction = null;
    this.showDecision = null;
    // F5: messages queued for an earlier hand can never be applied to this one
    if (this.lanPendingActs && this.lanPendingActs.size) {
      for (const [seat, e] of [...this.lanPendingActs.entries()]) if (e.handNo != null && Number(e.handNo) !== this.handNo) this.lanPendingActs.delete(seat);
    }
    if (this.lanPendingShow && this.lanPendingShow.size) {
      for (const [seat, e] of [...this.lanPendingShow.entries()]) if (e.handNo != null && Number(e.handNo) !== this.handNo) this.lanPendingShow.delete(seat);
    }
    if (this.hud) {
      if (typeof this.hud.hideResult === 'function') this.hud.hideResult();
      if (typeof this.hud.clearSeatPanels === 'function') this.hud.clearSeatPanels();
      // F3: the between-hand controls ("Sit out") must be gone the moment the next deal starts
      if (typeof this.hud.clearAction === 'function') this.hud.clearAction();
      if (typeof this.hud.setSitOut === 'function') this.hud.setSitOut(this.sitOut);
    }
    // G13 (world part, coord-to-world W3): clear a board highlight from the previous result if the world supports it
    try { if (store.worldAvailable && store.world && typeof store.world.highlightBoard === 'function') store.world.highlightBoard(null); } catch (e) { /* ignore */ }
    this.botHoles.clear();
    this.reactUsed = new Map();   // QA issue 3a: bots never repeat a chat line / emote within one hand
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

  /**
   * G1: antes are collected into the pot BEFORE the blinds are shown; the street-bet map only ever holds
   * real street bets (SB / BB / call / raise), never the ante. So the SB seat shows 12,500 (not 15,000)
   * and the BB seat 25,000 (not 27,500), and the world pot after the antes is the ante total.
   */
  async onBlinds(p, snap) {
    const posts = (p.posts || []).slice();
    const antes = posts.filter((x) => x && x.kind === 'ante' && x.seat != null && (Number(x.amount) || 0) > 0);
    const blinds = posts.filter((x) => x && x.kind !== 'ante' && x.seat != null && x.kind != null);
    if (antes.length) {
      // push every ante to the bet spot in parallel, then sweep them into the pot together
      await Promise.all(antes.map((a) => this.w('bet', a.seat, Number(a.amount) || 0)));
      await this.w('collectBets');
      this.anteSum = Math.round(antes.reduce((s, a) => s + (Number(a.amount) || 0), 0) * 100) / 100;
      this.potCollected = this.anteSum;
      await this.w('setPot', this.potCollected);
      // G14: a short 'Ante' flash at every seat that posted one (replaced by SB/BB on the blind seats)
      for (const a of antes) this.seatAct(a.seat, 'Ante', { kind: 'ante', sticky: false, ms: 1500 });
    }
    for (const post of blinds) {
      if (this.closed) return;
      const amt = Math.round((Number(post.amount) || 0) * 100) / 100;
      if (amt <= 0) continue;
      const next = Math.round(((this.streetBets.get(post.seat) || 0) + amt) * 100) / 100;
      this.streetBets.set(post.seat, next);
      await this.w('bet', post.seat, next);
      this.seatAct(post.seat, post.kind === 'sb' ? 'SB' : (post.kind === 'bb' ? 'BB' : String(post.kind || '').toUpperCase()), { kind: 'blind', sticky: true });
    }
    const st = snap || this.table.getState();
    this.state = st;
    await this.w('setStacks', st.seats.map((s) => (s ? s.stack : null)));
    this.hud.setPlayers(this.playerRows(-1));
    this.updateHeroPanel();
    // F3: blinds + antes are part of the Actions history
    if (posts.length) {
      const parts = posts.filter((x) => x && x.seat != null).map((x) => `${escHtml(this.playerAt(x.seat).name)} ${x.kind === 'ante' ? 'posts ante' : (x.kind === 'sb' ? 'posts small blind' : (x.kind === 'bb' ? 'posts big blind' : 'posts ' + String(x.kind)))} ${this.chipStr(Number(x.amount) || 0)}`);
      if (parts.length) this.hud.handHistoryLine(`<b>Blinds</b> ${parts.join(', ')}`);
    }
  }

  async onHole(p, snap) {
    const seat = p.seat;
    const cards = (p.cards || []).slice();
    if (snap) this.state = snap;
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

  async onTurn(p, snap) {
    const seat = p.seat;
    const legal = p.legal || safe(() => this.table.legalFor(seat));
    // REVIEW (Astra #3): present from the snapshot captured when the engine emitted this turn.
    const st = snap || this.table.getState();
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
      // G3: initialise the waiting action BEFORE the clock starts — startHeroTimer ticks immediately and
      // used to stop itself because waitingHero was still empty. The original deadline is kept so a
      // rejected action restarts the clock with the SAME deadline.
      const deadline = Date.now() + HERO_TIME_MS;
      this.heroDeadline = deadline;
      this.heroTurnSeq += 1;
      const turnSeq = this.heroTurnSeq;
      const waitP = new Promise((res) => { this.waitingHero = res; });
      this.hud.showAction(legal, st);
      if (typeof this.hud.seatTimer === 'function') this.hud.seatTimer(HERO, true);
      // G15: a preselected action (Check/Fold · Call any · Call X) is executed now that the turn is real,
      // re-validated against this turn's legal actions — never an illegal action.
      const pre = this.applyPreAction(legal);
      this.startHeroTimer(deadline, turnSeq);
      if (pre) {
        this.heroAct(pre.action, pre.amount);
      } else if (typeof this.heroAuto === 'function' && !this.sitOut) {
        clearTimeout(this.heroAutoTimer);
        this.heroAutoTimer = setTimeout(() => {
          if (this.closed || !this.waitingHero || this.heroTurnSeq !== turnSeq) return;
          let d = null;
          try { d = this.heroAuto(legal, st); } catch (e) { this.err('heroAuto', e); }
          if (!d) d = { action: legal.canCheck ? 'check' : 'fold' };
          this.heroAct(d.action, d.amount);
        }, Math.max(10, this.heroAutoDelay || 0));
      }
      await waitP;
      this.actorsTurn = -1;
      clearTimeout(this.heroAutoTimer);
      this.stopHeroTimer();
      if (typeof this.hud.seatTimer === 'function') this.hud.seatTimer(HERO, false);
      return;
    }
    // remote (LAN) player turn → wait for their `act` message (45 s auto check/fold)
    if (this.clientBySeat.has(seat)) {
      const c = this.clientBySeat.get(seat);
      this.hud.showWaiting(c.name + '…', this.preInfo());
      this.nowait('act', seat, 'think');
      let resolveRemoteTurn = null;
      const remoteP = new Promise((resolve) => { resolveRemoteTurn = resolve; });
      this.remoteWait = { seat, clientId: c.clientId, legal, resolve: resolveRemoteTurn, handNo: this.handNo };
      clearTimeout(this.remoteTimer);
      this.remoteTimer = setTimeout(() => {
        if (this.remoteWait && this.remoteWait.seat === seat) {
          log(`lan: seat ${seat} (${c.name}) timed out — auto ${legal.canCheck ? 'check' : 'fold'}`);
          this.resolveRemote(legal.canCheck ? 'check' : 'fold');
        }
      }, LAN_TURN_MS);
      // F5: the host is ready now → send the turn prompt, then apply an act that arrived while the host was
      // still dealing/animating (queued per seat) — a click during the deal is never lost
      if (this.isLanHost) {
        this.lanEmitEvent('turn', { seat, legal, handNo: this.handNo });
        this.lanFlushPendingAct(seat);
      }
      const d = await remoteP;
      if (this.closed) return;
      this.actorsTurn = -1;
      this.doAct(seat, d.action, d.amount);
      return;
    }
    // bot turn
    const b = this.bots.get(seat);
    const name = this.playerAt(seat).name;
    this.hud.showWaiting(name, this.preInfo());
    this.nowait('act', seat, 'think');
    const think = Math.round(this.pace(900 + Math.floor(this.rngPace() * 1000)) * (Number(this.botThinkScale) || 1));
    await delay(think);
    if (this.closed) return;
    let decision = null;
    if (b && b.bot && typeof b.bot.decide === 'function') {
      try {
        // REVIEW (Astra #4): the bot's strategy draws ONLY from rngBot — think time (rngPace) and chat/emote
        // chances (rngSocial) are separate streams, so private cards cannot leak into timing or social behaviour.
        decision = b.bot.decide(st, legal, {
          handNo: this.handNo, street: (st && st.street) || '', bigBlind: this.bb(),
          heroName: (store.profile && store.profile.name) || 'Hero', rng: this.rngBot, skill: this.botSkill,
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
      // F3: bots compute pot fractions — round to the chip unit first so no cents leak into a whole-chip game
      amt = this.roundChipAmount(clamp(amt, min, Math.max(min, max)));
      amt = clamp(amt, min, Math.max(min, max));
      if (legal.raiseUnit) amt = min + Math.round((amt - min) / legal.raiseUnit) * legal.raiseUnit;
      out.amount = this.roundChipAmount(clamp(amt, min, max));
    }
    return out;
  }

  doAct(seat, action, amount) {
    try {
      this.notePreAct(seat);
      this.table.act(seat, action, amount);
    } catch (e) {
      this.err('act(' + action + ')', e);
      try {
        const l = this.table.legalFor(seat);
        this.notePreAct(seat);
        this.table.act(seat, l && l.canCheck ? 'check' : 'fold');
      } catch (e2) { this.err('fallback act', e2); }
    }
  }

  async onActed(p, snap, pre) {
    // REVIEW (Claude B11): action > emote — mark the chip-action phase so no queued emote can fire mid gesture.
    this.actionPhase += 1;
    try {
      return await this.onActedInner(p, snap, pre);
    } finally {
      this.actionPhase -= 1;
      this.flushEmotes();
    }
  }

  async onActedInner(p, snap, pre) {
    // REVIEW (Astra #3): the acted event is presented from the snapshot taken when it was emitted — never from
    // the live engine after an await (an all-in run-out would already show final stacks/pot here).
    const st = snap || this.table.getState();
    this.state = st;
    const seat = p.seat;
    const S = (st.seats && st.seats[seat]) || {};
    const to = Number.isFinite(Number(p.toAmount)) ? Number(p.toAmount) : (Number(S.bet) || 0);
    const allIn = !!p.allIn || !!S.allIn;
    // an opening bet (no outstanding bet before this action) is a "bet", otherwise a "raise"
    const isOpenBet = !!pre && pre.seat === seat && (Number(pre.currentBet) || 0) <= 0;
    // QA issue 1: keep streetBets accurate for every betting action (not just the blinds) so the session always
    // knows which stacks are in front of the seats — collectBets is now unconditional, this is the bookkeeping.
    trackStreetBet(this.streetBets, seat, p.action, to);
    // speaker voice: check / call / raise / bet / fold / allin / callallin
    const vBase = p.action === 'fold' ? 'fold' : p.action === 'check' ? 'check'
      : p.action === 'call' ? (allIn ? 'callallin' : 'call')
        : (p.action === 'raise' || p.action === 'bet') ? (allIn ? 'allin' : (isOpenBet || p.action === 'bet' ? 'bet' : 'raise'))
          : '';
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
    } else if (p.action === 'raise' || p.action === 'bet') {
      // world.act('bet') exists once the world supports the bet track — feature-detect, else fall back to 'raise'
      const wAct = (isOpenBet && p.action !== 'bet' && this.worldSupportsBetAct()) ? 'bet' : (p.action === 'bet' && this.worldSupportsBetAct() ? 'bet' : (allIn ? 'allin' : 'raise'));
      await this.w('act', seat, allIn ? 'allin' : wAct);
      if (to > 0) await this.w('bet', seat, to);
    }
    if (seat === HERO) this.hud.showWaiting('the table', this.preInfo());
    this.chatActed(p, S, pre);
    // G14: the last action word at the seat (SB/BB stay until replaced; Fold stays dimmed; Wins lasts until the next deal)
    if (p.action === 'fold') this.seatAct(seat, 'Fold', { kind: 'fold', sticky: true });
    else if (p.action === 'check') this.seatAct(seat, 'Check', { kind: 'act', sticky: true });
    else if (p.action === 'call') this.seatAct(seat, allIn ? `All-in ${this.chipStr(to)}` : `Call ${this.chipStr(to)}`, { kind: allIn ? 'allin' : 'act', sticky: true });
    else if (p.action === 'raise' || p.action === 'bet') this.seatAct(seat, allIn ? `All-in ${this.chipStr(to)}` : `${isOpenBet ? 'Bet' : 'Raise to'} ${this.chipStr(to)}`, { kind: allIn ? 'allin' : 'act', sticky: true });
    // snapshot stacks: exactly the stacks after THIS action (not after a synchronous run-out)
    await this.w('setStacks', st.seats.map((s) => (s ? s.stack : null)));
    this.hud.setPlayers(this.playerRows(-1));
    this.updateHeroPanel();
    if (seat !== HERO) this.maybeBotChat(seat, p, { isOpenBet });
    await delay(this.pace(120));
  }

  /** True when world.act() knows the 'bet' action (newer world); cached, never throws. */
  /** Read a boolean capability the world advertises (world.capabilities), if any of the names is present. */
  worldCap(names, re) {
    try {
      const c = store.world && store.world.capabilities;
      if (!c || typeof c !== 'object') return undefined;
      for (const n of names) if (typeof c[n] === 'boolean') return c[n];
      if (re) for (const k of Object.keys(c)) if (re.test(k) && typeof c[k] === 'boolean') return c[k];
    } catch (e) { /* ignore */ }
    return undefined;
  }

  worldSupportsBetAct() {
    if (this._wActBet !== undefined) return this._wActBet;
    this._wActBet = false;
    try {
      const w = store.world;
      // REVIEW (Claude B17): prefer the explicit capability flag; fall back to the method signature only while
      // older worlds are still around (transition period).
      const cap = this.worldCap(['betAct', 'actBet', 'actBetAction', 'betTrack'], /^bet|bet.*act/i);
      if (cap !== undefined) { this._wActBet = cap; return this._wActBet; }
      if (store.worldAvailable && w && typeof w.act === 'function') {
        const src = Function.prototype.toString.call(w.act);
        this._wActBet = /\bbet\s*:/.test(src) || /\bcase\s+'bet'/.test(src);
      }
    } catch (e) { /* ignore */ }
    return this._wActBet;
  }

  /**
   * REVIEW (Astra #3): award the pot; pass the per-winner amounts (side pots / odd chips / uncalled refunds) when
   * world.awardPot accepts a second parameter — detected from its signature (arity alone misses default params).
   */
  async awardPotWithAmounts(winSeats, winAmounts) {
    let takesAmounts = false;
    try {
      const cap = this.worldCap(['awardAmounts', 'awardPotAmounts', 'potAwardAmounts', 'awardPerWinner'], /award.*amount|amount.*award|splitAmounts/i);
      if (cap !== undefined) takesAmounts = cap;
      else {
        const w = store.world;
        if (store.worldAvailable && w && typeof w.awardPot === 'function') {
          const src = Function.prototype.toString.call(w.awardPot);
          const m = src.match(/awardPot\s*\(([^)]*)\)/);
          const n = m ? m[1].split(',').map((s) => s.trim()).filter(Boolean).length : (w.awardPot.length || 0);
          takesAmounts = n >= 2;
        }
      }
    } catch (e) { /* ignore */ }
    if (takesAmounts) return this.w('awardPot', winSeats, winAmounts);
    return this.w('awardPot', winSeats);
  }

  chatActed(p, S, pre) {
    const name = S.name || this.playerAt(p.seat).name;
    const m = (v) => this.chipStr(v);
    let text;
    if (p.action === 'fold') text = 'folds';
    else if (p.action === 'check') text = 'checks';
    else if (p.action === 'call') text = `calls ${m(Number(p.amount) || 0)}${p.allIn ? ' and is all in' : ''}`;
    else if (p.action === 'raise' || p.action === 'bet') {
      // REVIEW (Astra #9): an opening bet is "bets $X", a raise over an existing bet is "raises to $X"
      const to = Number(p.toAmount) || 0;
      const isOpen = p.action === 'bet' || (!!pre && pre.seat === p.seat && (Number(pre.currentBet) || 0) <= 0);
      text = `${isOpen ? 'bets' : 'raises to'} ${m(to)}${p.allIn ? ' and is all in' : ''}`;
    } else text = String(p.action || '');
    this.hud.chatLine('act', name, text);
    this.handHistory.push(`${name} ${text}`);
    // F3: the Actions tab gets the complete betting history (blinds, every action, board, showdown, result)
    this.hud.handHistoryLine(`<b>${escHtml(this.playerAt(p.seat).name)}</b> ${escHtml(text)}`);
  }

  /**
   * G1: when a street closes, the engine has already refunded an unmatched excess (a short all-in call against a
   * bigger raise): the pot only grew by the matched part, while the highest bet in front of a seat still shows
   * the full raise. Pull THAT seat's world bet back to the matched amount BEFORE collecting, so collectBets only
   * sweeps the real pot (230 instead of 1,130). No refund → nothing to do (pot growth == sum of street bets).
   */
  async refundExcessBeforeCollect(st) {
    let betSum = 0;
    for (const v of this.streetBets.values()) betSum += Number(v) || 0;
    betSum = Math.round(betSum * 100) / 100;
    const potNow = Math.round((Number(st && st.pot) || 0) * 100) / 100;
    const increase = Math.round((potNow - (Number(this.potCollected) || 0)) * 100) / 100;
    const excess = Math.round((betSum - increase) * 100) / 100;
    if (excess <= 0.004) return 0;
    let topSeat = null, topAmt = -1, tied = false;
    for (const [seat, v] of this.streetBets) {
      const a = Number(v) || 0;
      if (a > topAmt + 1e-9) { topAmt = a; topSeat = seat; tied = false; }
      else if (Math.abs(a - topAmt) <= 1e-9) tied = true;
    }
    if (topSeat == null || tied) return 0;
    const matched = Math.round((topAmt - excess) * 100) / 100;
    this.streetBets.set(topSeat, matched);
    try { await this.w('bet', topSeat, matched); } catch (e) { /* ignore */ }
    return excess;
  }

  async onStreet(p, snap) {
    const st = snap || this.table.getState();
    this.state = st;
    await this.refundExcessBeforeCollect(st);
    await this.w('collectBets');
    this.streetBets.clear();
    this.board = ((p.board || st.board || [])).slice();
    await this.w('dealBoard', this.board);
    // dealer announces each new board card, then the street
    const newCards = this.board.slice(this.prevBoardLen);
    this.prevBoardLen = this.board.length;
    for (const c of newCards) this.dealer('c_' + cardToStr(c));
    this.dealer(p.street === 'flop' ? 'd_flop' : p.street === 'turn' ? 'd_turn' : p.street === 'river' ? 'd_river' : '');
    const potNow = Number(st.pot) || 0;
    await this.w('setPot', potNow);
    this.potCollected = potNow;
    const nm = { flop: 'FLOP', turn: 'TURN', river: 'RIVER' }[p.street] || String(p.street || '').toUpperCase();
    const nmNice = { flop: 'Flop', turn: 'Turn', river: 'River' }[p.street] || nm;
    const boardTxt = this.board.map((c) => cardText(c)).join(' ');
    // G16: "Dealing Flop / Turn / River" with mini cards for only the NEW cards (3, then 1, then 1)
    this.hud.chatLine('sys', '', `Dealing ${nmNice}`, newCards);
    this.hud.handHistoryLine(`<b>${escHtml(nm)}</b> ${boardTxt}`);
    this.preAction = null;             // G15: a new street cancels a preselection
    if ((this.publicReveals || []).length >= 2) this.computePublicEquity();   // G12: exact from the flop on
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

  /**
   * G11: public reveal — the engine emits this once no further betting decision is possible (everyone
   * still in the hand is all-in, or only one player has chips). Cards go face-up BEFORE the flop;
   * hand evaluation, winner and payout stay hidden until showdown / handEnd.
   */
  async onReveal(p, snap) {
    if (snap) this.state = snap;
    const seats = (p && p.seats) || [];
    this.publicReveals = seats.map((r) => ({ seat: Number(r.seat), cards: (r.cards || []).slice() }));
    for (const r of this.publicReveals) {
      if (this.closed) return;
      this.shownSeats.add(r.seat);
      if (r.seat === HERO) continue;
      await this.w('revealHole', r.seat, r.cards.slice());
      this.nowait('act', r.seat, 'show');
    }
    for (const r of this.publicReveals) {
      this.seatAct(r.seat, 'Show', { kind: 'show', sticky: true });
      if (typeof this.hud.seatCards === 'function') this.hud.seatCards(r.seat, r.cards);
    }
    // G12: public win percentages for the hands that are now face-up (never for hidden cards)
    this.computePublicEquity();
    this.hud.setPlayers(this.playerRows(-1));
  }

  async onShowdown(p, snap) {
    // G2: the engine has already paid the winners in the showdown snapshot. Present from the previous
    // snapshot (the river that was just shown) and do NOT release final stacks until handEnd.
    const reveals = p.reveals || [];
    this.showdownAt = Date.now();
    this.dealer('d_showdown');
    // river bets are still in front of the seats: always slide them into the pot first.
    // QA issue 1: no size guard — collectBets is a no-op when nothing is out there, and a guarded call can
    // desync from the world (that is exactly how the river bet labels survived into the next hand).
    await this.w('collectBets');
    let betSum = 0;
    for (const v of this.streetBets.values()) betSum += Number(v) || 0;
    this.potCollected = Math.round((this.potCollected + Math.round(betSum * 100) / 100) * 100) / 100;
    this.streetBets.clear();
    // G13: keep the pot breakdown + the winning five cards of every revealed hand
    // F3: exact per-winner payouts from the engine (odd chips: no recomputation, no rounding up twice)
    this.showdownPots = (p.pots || []).map((x) => ({
      amount: Number(x.amount) || 0,
      winners: (x.winners || []).slice(),
      hi: x.hi ? { winners: (x.hi.winners || []).slice(), amounts: Array.isArray(x.hi.amounts) ? x.hi.amounts.slice() : null, name: x.hi.name || '', cards: (x.hi.cards || []).slice() } : null,
      lo: x.lo ? { winners: (x.lo.winners || []).slice(), amounts: Array.isArray(x.lo.amounts) ? x.lo.amounts.slice() : null, name: x.lo.name || '', cards: (x.lo.cards || []).slice() } : null,
      payouts: Array.isArray(x.payouts) ? x.payouts.map((q) => ({ seat: Number(q.seat), amount: Number(q.amount) || 0 })) : null,
    }));
    this.reveals = reveals.map((r) => ({
      seat: r.seat,
      cards: (r.cards || this.botHoles.get(r.seat) || []).slice(),
      handName: (r.hand && r.hand.name) || '',
      handCards: (r.hand && r.hand.cards ? r.hand.cards.slice() : []),
      cat: r.hand && r.hand.cat,
    }));
    const alreadyRevealed = new Set((this.publicReveals || []).map((r) => r.seat));
    for (const r of this.reveals) {
      this.shownSeats.add(r.seat);
      this.seatAct(r.seat, 'Show', { kind: 'show', sticky: true });
      if (typeof this.hud.seatCards === 'function') this.hud.seatCards(r.seat, r.cards);
      if (r.seat === HERO || alreadyRevealed.has(r.seat)) continue;   // G11: already turned face-up by the early reveal
      await this.w('revealHole', r.seat, r.cards);
      this.nowait('act', r.seat, 'show');
    }
    for (const r of this.reveals) {
      const nm = r.seat === HERO ? 'You' : this.playerAt(r.seat).name;
      this.hud.handHistoryLine(`<b>Showdown</b> ${escHtml(nm)}: ${r.cards.map(cardText).join(' ')}${r.handName ? ' — ' + escHtml(r.handName) : ''}`);
    }
    this.hud.showBanner({ text: 'Showdown', sub: '', kind: 'info', hands: this.revealHandsForBanner(null), duration: 2400 });
    this.updateHeroStrength();
    await delay(this.pace(450));
  }

  async onHandEnd(p, snap) {
    // REVIEW (Astra #3): the handEnd snapshot is the final state of THIS hand (pot 0, final stacks) — the only
    // place the winner may become visible; everything before it presents from per-event snapshots.
    const st = snap || this.table.getState();
    this.state = st;
    const winners = (p.winners || []).slice();
    const winSeats = winners.map((w) => Number(w.seat));
    const winAmounts = winners.map((w) => Math.round((Number(w.amount) || 0) * 100) / 100);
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

    // fold-out endings / showdown: the last bets may still be in front of the seats — always collect them
    // (QA issue 1: unconditional; collectBets returns at once when there are no bets).
    // G1: the payout uses the EXACT engine amounts. The visible pot (collected + street bets still in
    // front of seats) may be larger than the sum of the winners' amounts when the engine refunded an
    // unmatched raise (four folds after a raise): animate that refund back, collect, then pin the world
    // pot to the engine award total so awardPot can only pay what the engine says.
    let betSum = 0;
    for (const v of this.streetBets.values()) betSum += Number(v) || 0;
    betSum = Math.round(betSum * 100) / 100;
    const visiblePot = Math.round((this.potCollected + betSum) * 100) / 100;
    const awardTotal = Math.round(winAmounts.reduce((a, b) => a + b, 0) * 100) / 100;
    const refund = Math.max(0, Math.round((visiblePot - awardTotal) * 100) / 100);
    this.lastRefund = refund > 0.004 ? refund : 0;
    if (this.lastRefund > 0) {
      // unique highest street bet owns the unmatched part
      let topSeat = null, topAmt = -1, second = 0, tied = false;
      for (const [seat, v] of this.streetBets) {
        const a = Number(v) || 0;
        if (a > topAmt + 1e-9) { second = topAmt < 0 ? 0 : topAmt; topAmt = a; topSeat = seat; tied = false; }
        else if (Math.abs(a - topAmt) <= 1e-9) { tied = true; }
        else if (a > second) second = a;
      }
      if (topSeat != null && !tied && topAmt > 0) {
        const matched = Math.max(0, Math.round((topAmt - this.lastRefund) * 100) / 100);
        const w = store.world;
        if (store.worldAvailable && w && typeof w.refundBet === 'function') {
          await this.w('refundBet', topSeat, matched);
        } else {
          // older world: at least fix the bet label; collectBets + setPot(awardTotal) below keep the amounts exact
          await this.w('bet', topSeat, matched);
        }
        this.streetBets.set(topSeat, matched);
      }
    }
    await this.w('collectBets');
    this.streetBets.clear();
    this.potCollected = 0;
    await this.w('setPot', awardTotal);
    // REVIEW (Astra #3): hand the per-winner amounts to the world (side pots, odd chips, uncalled refunds) when the
    // world's awardPot accepts them; older worlds get just the seat list (feature-detect via arity).
    await this.awardPotWithAmounts(winSeats, winAmounts);
    this.lastWinInfo = { amount: awardTotal, seats: winSeats.slice(), amounts: winAmounts.slice(), refund: this.lastRefund, visiblePot };
    await this.w('setStacks', stacks);
    this.nowait('setActive', -1);
    // G9: the player list, hero panel, seat stacks and active seat all come from the SAME final hand snapshot
    // (st: final stacks, bet 0, folded flags) — no stale $3.70 in the list while the seat shows $6.40.
    this.hud.setPlayers(this.playerRows(-1));
    this.updateHeroPanel();
    for (const s of winSeats) { this.nowait('act', s, 'win'); this.nowait('setStatus', s, 'winner'); }
    for (const s of st.seats) {
      if (!s || winSeats.includes(s.index) || winSeats.includes(st.seats.indexOf(s))) continue;
      if (!s.folded && !s.out && (Number(s.stack) || 0) > 0) this.nowait('act', s.index, 'lose');
    }
    // G4/G5: settle the tournament hand (updated settled stacks, busts with exact place/prize) — the
    // position row and elimination announcements are released with the result.
    if (this.kind === 'mtt') {
      this.mttSettleHand(this.handNo);
      this.refreshMttInfo(true);
    }

    const heroNow = Number(stacks[HERO]);
    const heroBefore = Number(this.heroStackStart);
    const delta = Math.round(((Number.isFinite(heroNow) ? heroNow : 0) - (Number.isFinite(heroBefore) ? heroBefore : 0)) * 100) / 100;
    const heroHandName = (this.reveals.find((r) => r.seat === HERO) || {}).handName || '';

    // ── G13: PKR-style result (stacked lines, main / side pots, winning five, own cards) ───────
    const model = this.buildResultModel({ winners, winSeats, winAmounts, totalWin, heroPotWon, wentToShowdown, heroWon, heroFolded: this.heroFolded, heroHandName, stacks, p });
    const kind = model.kind === 'win' ? 'win' : (model.kind === 'lose' ? 'lose' : 'info');
    const text = model.title;
    const hands = this.revealHandsForBanner(winSeats);
    this.lastBanner = { kind, text, hands, at: Date.now(), result: true };
    this.lastResult = model;
    // G10: Show / Don't show — hero won without showdown; bots show a fold-out win now and then
    const foldOut = !wentToShowdown && winSeats.length > 0;
    const heroWonFoldOut = foldOut && heroWon && !this.heroFolded;
    let botShown = null;
    if (foldOut && !heroWon) {
      const seat = winSeats[0];
      const cards = (this.botHoles.get(seat) || []).slice();
      // F3 BLOCKER (LAN card privacy): the automatic 30% show is for REAL AI BOTS only. A human LAN guest
      // who wins without showdown is mucked by default: no cards in the result, no reveal to anyone.
      const show = this.isBotSeat(seat) && cards.length > 0 && this.rngSocial() < this.botShowChance;
      botShown = { seat, show, cards: show ? cards : [] };
      model.lines.push({ text: `${this.playerAt(seat).name} ${show ? 'shows' : "doesn't show"}`, cls: 'show' });
      if (show) model.winCards = cards.slice();
      if (!this.isBotSeat(seat)) botShown.cards = [];
    } else if (heroWonFoldOut) {
      model.showChoice = true;
      model.lines.push({ key: 'show', text: '', cls: 'show' });
    }
    if (botShown) {
      // G10: public chat line for the bot's choice (cards as mini cards when it shows)
      this.hud.chatLine('sys', '', `${this.playerAt(botShown.seat).name} ${botShown.show ? 'shows' : "doesn't show"}`, botShown.show ? botShown.cards : null);
      this.handHistory.push(`${this.playerAt(botShown.seat).name} ${botShown.show ? 'shows ' + botShown.cards.map(cardText).join(' ') : "doesn't show"}`);
    }
    this.lastResult = model;
    if (typeof this.hud.showResult === 'function') this.hud.showResult(model);
    else this.hud.showBanner({ text, sub: model.summary ? String(model.summary).slice(0, 140) : '', kind, hands, duration: 4200 });
    this.hud.handHistoryLine(`<b>${escHtml(text)}</b>` + (model.lines || []).filter((l) => l.text).map((l) => ` · ${escHtml(l.text)}`).join(''));
    for (const w of winners) this.seatAct(w.seat, `Wins ${this.chipStr(w.amount)}`, { kind: 'win', sticky: true });
    if (this.hud && typeof this.hud.seatEquity === 'function') this.hud.seatEquity({});
    // G13 (world part, coord-to-world W3): highlight the winning board cards on the felt when the world can
    try { if (store.worldAvailable && store.world && typeof store.world.highlightBoard === 'function' && (model.winBoard || []).length) store.world.highlightBoard(model.winBoard.slice()); } catch (e) { /* ignore */ }
    if (botShown && botShown.show) {
      this.shownSeats.add(botShown.seat);
      await this.w('revealHole', botShown.seat, botShown.cards.slice());
      this.nowait('act', botShown.seat, 'show');
      if (typeof this.hud.seatCards === 'function') this.hud.seatCards(botShown.seat, botShown.cards);
      this.seatAct(botShown.seat, 'Show', { kind: 'show', sticky: true });
      if (this.isLanHost) this.lanEmitEvent('reveal', { reason: 'show', seats: [{ seat: botShown.seat, cards: botShown.cards.slice() }] });
    }
    if (heroWonFoldOut) {
      const show = await this.askShowDecision();
      await this.applyShowDecision(show, model);
    }
    // F5: guest Show requests that arrived while this hand result was still being presented
    if (this.isLanHost) this.lanFlushPendingShows();

    // ── stats / bankroll / history ──────────────────────────────────────────
    const stats = store.profile.stats;
    stats.handsPlayed = (stats.handsPlayed || 0) + 1;
    if (heroWon) {
      stats.handsWon = (stats.handsWon || 0) + 1;
      // F3: cash pots are money ($), tournament pots are chips — never mix the two in one statistic
      if (this.cashLike) stats.biggestPot = Math.max(Number(stats.biggestPot) || 0, Math.round((heroPotWon || totalWin) * 100) / 100);
      else stats.biggestPotChips = Math.max(Number(stats.biggestPotChips) || 0, Math.round(heroPotWon || totalWin));
      if (wentToShowdown) {
        stats.showdownsWon = (stats.showdownsWon || 0) + 1;
        if (heroHandName) stats.bestHand = heroHandName;
      }
    }
    store.profile.points = (Number(store.profile.points) || 0) + (heroWon ? 5 : 1);

    const result = this.heroFolded ? 'folded' : (delta > 0.004 ? 'won' : (delta < -0.004 ? 'lost' : 'even'));
    const entry = {
      ts: Date.now(), table: this.tableName, variant: this.variant,
      stakes: this.cashLike ? (this.stakesLabel || '') : this.blindsStr(),
      mode: this.cashLike ? 'cash' : 'chips',
      heroDelta: delta, result, heroCards: this.heroCards.slice(), board: this.board.slice(),
      summary: this.tourneyText(p.summary || text),
    };
    appendHand(entry).catch((e) => log('appendHand: ' + (e && e.message)));
    this.lastHand = { handNo: this.handNo, delta, text, result, hands, wentToShowdown, heroCards: this.heroCards.slice(), board: this.board.slice(), shown: this.shownSeats.has(HERO), resultModel: model };
    saveProfile().catch(() => {});
    emit('profile', store.profile);
    emit('bankroll', getBankroll());

    // REVIEW (Astra #4/#6): public hand-end reactions (celebration only now, applause + Thanks reply) — after the
    // banner/history so the result is already public, before the next hand.
    this.botHandEndSocial(p, winSeats);
    this.flushEmotes();

    await delay(this.pace(260));
    this.afterHand(p);
  }

  /** G13: build the result panel model (also used for the "Last hand" tab and the hand history line). */
  /** F5: the hand number the table is on (the engine increments it at startHand, before onHandStart's awaits). */
  currentHandNo() {
    let e = 0;
    try { e = Number(this.table && this.table.handNo) || 0; } catch (x) { e = 0; }
    return Math.max(Number(this.handNo) || 0, e);
  }

  buildResultModel(o) {
    const { winners, winSeats, totalWin, heroPotWon, wentToShowdown, heroWon, heroFolded, heroHandName, p } = o;
    const modelHandNo = this.handNo;
    const chips = (v) => this.chipStr(v);
    const nameOf = (seat) => (seat === HERO ? 'You' : this.playerAt(seat).name);
    let pots = (this.showdownPots || []).map((x, i) => ({ ...x, idx: i }));
    if (!pots.length && winners.length) pots = [{ amount: totalWin, winners: winSeats.slice(), hi: null, lo: null, idx: 0 }];
    const label = (i) => (i === 0 ? 'main pot' : (pots.length === 2 ? 'side pot' : `side pot ${i}`));
    const lines = [];
    const potInfo = [];
    for (const pot of pots) {
      const hiW = pot.hi ? pot.hi.winners : pot.winners;
      const loW = pot.lo ? pot.lo.winners : [];
      const per = {};
      // F3: use the EXACT engine payout amounts per winner (odd chips, hi/lo halves); never pot / n again
      const exact = pot.payouts && pot.payouts.length ? pot.payouts : null;
      if (exact) {
        for (const q of exact) per[q.seat] = Math.round(((per[q.seat] || 0) + (Number(q.amount) || 0)) * 10000) / 10000;
      } else if (pot.hi && Array.isArray(pot.hi.amounts) && !loW.length) {
        for (const sd of hiW) { const k = pot.hi.winners.indexOf(sd); per[sd] = Math.round(((per[sd] || 0) + (Number(pot.hi.amounts[k]) || 0)) * 10000) / 10000; }
      } else if (pot.hi && pot.lo && Array.isArray(pot.hi.amounts) && Array.isArray(pot.lo.amounts)) {
        for (const sd of pot.hi.winners) { const k = pot.hi.winners.indexOf(sd); per[sd] = Math.round(((per[sd] || 0) + (Number(pot.hi.amounts[k]) || 0)) * 10000) / 10000; }
        for (const sd of pot.lo.winners) { const k = pot.lo.winners.indexOf(sd); per[sd] = Math.round(((per[sd] || 0) + (Number(pot.lo.amounts[k]) || 0)) * 10000) / 10000; }
      } else if (loW.length) {
        const cents = Math.round(pot.amount * 100);
        const loAmt = Math.floor(cents / 2) / 100, hiAmt = cents / 100 - loAmt;
        for (const sd of hiW) per[sd] = (per[sd] || 0) + hiAmt / Math.max(1, hiW.length);
        for (const sd of loW) per[sd] = (per[sd] || 0) + loAmt / Math.max(1, loW.length);
      } else {
        for (const sd of hiW) per[sd] = (per[sd] || 0) + pot.amount / Math.max(1, hiW.length);
      }
      const ws = Object.keys(per).map(Number).filter((sd) => (per[sd] || 0) > 0.0001);
      const heroIn = ws.includes(HERO);
      const others = ws.filter((sd) => sd !== HERO);
      const lab = label(pot.idx);
      if (heroIn) lines.push({ text: `from the ${lab}`, cls: 'pot' });
      // every winner gets a line (side pots, split pots, hi/lo halves) with the exact engine amount
      for (const sd of (heroIn ? others : ws)) lines.push({ text: `${nameOf(sd)} wins ${chips(per[sd])} from the ${lab}`, cls: 'pot' });
      potInfo.push({ label: lab, amount: pot.amount, winners: ws.map((sd) => ({ seat: sd, name: nameOf(sd), amount: per[sd] })) });
    }
    // winning hand + the winning five cards (showdown only)
    let handName = '';
    let winCards = [];
    if (wentToShowdown) {
      const w0 = winSeats[0];
      const rv = this.reveals.find((r) => r.seat === w0) || this.reveals.find((r) => winSeats.includes(r.seat));
      handName = (heroWon ? (heroHandName || (rv && rv.handName)) : (rv && rv.handName)) || '';
      winCards = (rv && rv.handCards ? rv.handCards.slice() : []);
      if (handName) lines.push({ text: `With ${handName}`, cls: 'hand' });
    }
    if (this.lastRefund > 0) lines.push({ text: `Uncalled ${chips(this.lastRefund)} returned`, cls: 'refund' });
    const kind = !winners.length ? 'info' : (heroWon ? 'win' : (heroFolded ? 'folded' : 'lose'));
    // "split" only when the hero actually shares a pot with another winner (side-pot wins are not splits)
    const heroSplit = potInfo.some((pp) => pp.winners.some((w) => w.seat === HERO) && pp.winners.length > 1);
    let title;
    if (!winners.length) title = 'Hand complete';
    else if (heroWon) title = `You win ${chips(heroPotWon)}${heroSplit ? ' (split)' : ''}`;
    else if (heroFolded) title = 'You folded';
    else title = 'You lose';
    const boardSet = new Set(this.board || []);
    return {
      handNo: modelHandNo,
      kind, title, lines, pots: potInfo, showChoice: false,
      handName, winCards, winBoard: winCards.filter((c) => boardSet.has(c)),
      board: (this.board || []).slice(),
      hero: { cards: this.heroCards.slice(), faceDown: !!heroFolded || (!wentToShowdown && !this.shownSeats.has(HERO)) },
      summary: this.tourneyText(p && p.summary ? String(p.summary) : ''),
      totalWin, heroPotWon, wentToShowdown,
    };
  }

  /** G10: resolve the Show / Don't show choice (buttons, S / D keys, or the auto timeout → don't show). */
  askShowDecision() {
    return new Promise((resolve) => {
      if (!this.heroCards || !this.heroCards.length) { resolve(false); return; }
      const ms = this.showDecisionMs > 0 ? this.showDecisionMs : Math.max(400, this.pace(4800));
      const done = (v) => {
        const sd = this.showDecision;
        if (!sd) return;
        this.showDecision = null;
        clearTimeout(sd.timer);
        resolve(!!v);
      };
      const timer = setTimeout(() => done(false), ms);
      this.showDecision = { timer, deadline: Date.now() + ms, resolve: done };
    });
  }

  answerShowChoice(show) {
    if (!this.showDecision) return false;
    this.showDecision.resolve(!!show);
    return true;
  }

  async applyShowDecision(show, model) {
    const cards = this.heroCards.slice();
    this.lastShowChoice = { handNo: this.handNo, show: !!show, seat: HERO };
    if (show && cards.length) {
      this.shownSeats.add(HERO);
      await this.w('revealHole', HERO, cards);
      // F3: after Show the cards are shown ONCE in the result panel (Your hand row) and on the felt — no
      // extra mini-card copies on the show line, the hero seat panel or a card row in the chat.
      if (this.hud && typeof this.hud.resolveShowChoice === 'function') this.hud.resolveShowChoice(true, cards);
      this.hud.chatLine('sys', '', `${this.heroName()} shows`);
      this.handHistory.push(`${this.heroName()} shows ${cards.map(cardText).join(' ')}`);
      this.hud.handHistoryLine(`<b>${this.heroName()}</b> shows ${cards.map(cardText).join(' ')}`);
      if (this.isLanHost) this.lanEmitEvent('reveal', { reason: 'show', seats: [{ seat: HERO, cards: cards.slice() }] });
    } else {
      if (this.hud && typeof this.hud.resolveShowChoice === 'function') this.hud.resolveShowChoice(false);
      this.hud.chatLine('sys', '', `${this.heroName()} doesn't show`);
      this.handHistory.push(`${this.heroName()} doesn't show`);
      if (typeof this.hud.seatAction === 'function') this.seatAct(HERO, "Don't show", { kind: 'blind', sticky: true });
    }
    if (model) {
      const ln = (model.lines || []).find((l) => l.key === 'show');
      if (ln) ln.text = show ? 'You show' : "You didn't show";
      model.show = show ? 'show' : 'hide';
      if (show) model.hero = { cards: cards.slice(), faceDown: false };
      if (this.lastHand) this.lastHand.shown = !!show;
      this.lastResult = model;
    }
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
      // G18: a break that became due runs now that the hand is over (before any next hand is scheduled)
      this.mttCheckBreakDue();
      if (this.mttBreakPending) { this.beginBreak(); return; }
    }
    if (this.sitOut) { this.scheduleNextHand(this.pace(3200 + Math.floor(this.rngPace() * 800))); return; }
    this.hud.showBetween({ sitOut: false });
    this.scheduleNextHand(this.pace(3200 + Math.floor(this.rngPace() * 800)));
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
  /**
   * G3: the hero's 30 s clock. Ticks immediately (so the bar + "Time (30)" show at once), counts down to
   * the deadline, then auto-checks when that is free (else folds) EXACTLY once.
   */
  startHeroTimer(deadline, turnSeq = this.heroTurnSeq) {
    this.stopHeroTimer();
    const hd = Number.isFinite(Number(deadline)) ? Number(deadline) : this.heroDeadline;
    const tick = () => {
      if (this.closed || !this.waitingHero || this.heroTurnSeq !== turnSeq) { this.stopHeroTimer(); return; }
      const left = hd - Date.now();
      const frac = clamp(left / HERO_TIME_MS, 0, 1);
      this.hud.setTimer(frac, frac < 0.25, Math.max(0, Math.ceil(left / 1000)));
      if (left <= 0) {
        this.stopHeroTimer();
        if (!this.waitingHero || this.heroTurnSeq !== turnSeq) return;
        const l = this.legal || safe(() => this.table.legalFor(HERO)) || {};
        const auto = l.canCheck ? 'check' : (l.canFold ? 'fold' : (l.canCall ? 'call' : 'check'));
        this.heroAct(auto);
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
    this.preAction = null;      // G15: a manual action cancels any preselection
    const legal = safe(() => this.table.legalFor(HERO)) || this.legal || {};
    if (action === 'fold' && !legal.canFold) return false;
    if (action === 'check' && !legal.canCheck) return false;
    if (action === 'call' && !legal.canCall) return false;
    if (action === 'raise' && !legal.canRaise) return false;
    if (action === 'raise') {
      const min = Number(legal.minRaiseTo), max = Number(legal.maxRaiseTo);
      amount = clamp(this.roundChipAmount(clamp(Number(amount) || min, min, Math.max(min, max))), min, Math.max(min, max));
      amount = this.roundChipAmount(amount);
    } else {
      amount = undefined;
    }
    const res = this.waitingHero;
    this.waitingHero = null;
    this.stopHeroTimer();
    clearTimeout(this.heroAutoTimer);
    try {
      this.notePreAct(HERO);
      this.table.act(HERO, action, amount);
    } catch (e) {
      this.err('heroAct(' + action + ')', e);
      // G3: rejected action → keep waiting and restart the clock with the ORIGINAL deadline
      this.waitingHero = res;
      this.hud.showAction(legal, this.state);
      this.startHeroTimer(this.heroDeadline, this.heroTurnSeq);
      return false;
    }
    this.hud.showWaiting('the table', this.preInfo());
    res();
    return true;
  }

  /**
   * F6: true while the session is still presenting events — the pump is busy or events are queued. During the hand
   * result presentation (payout animations, the hero's Show decision, the guest Show queue) the next deal must be
   * planned ONLY by afterHand(), which runs when the presentation (and the Show queue) is done.
   */
  presenting() {
    return !!(this.pumping || (this.q && this.q.length > 0));
  }

  /** True while a hand is being dealt or played (street != idle / not over). */
  handRunning() {
    const st = safe(() => this.table.getState()) || this.state || {};
    return !!(st && st.street && st.street !== 'idle' && st.handOver !== true);
  }

  /**
   * F3 BLOCKER (sit-out): the hero's sit-out state may change at any moment, but it must never leave the
   * table without a visible way back:
   *  - inside a hand the action panel is left alone (the hero still has to act / fold this hand);
   *  - between hands the result panel is dismissed and the between panel with "I'm back" is shown;
   *  - the HUD keeps a persistent "I'm back" control (#hud-sitback) that sits above the result panel,
   *    so returning is always visible and clickable even while the result is on screen.
   */
  setSitOut(want) {
    if (this.closed || this.finished) return;
    const w = !!want;
    const inHand = this.handRunning();
    if (w === this.sitOut) { if (this.hud && this.hud.setSitOut) this.hud.setSitOut(this.sitOut); return; }
    this.sitOut = w;
    try { this.table.setSittingOut(HERO, this.sitOut); } catch (e) { this.err('setSittingOut', e); }
    this.hud.chatLine('sys', '', this.sitOut ? 'You are sitting out.' : "You're back — next hand is yours.");
    if (this.hud && typeof this.hud.setSitOut === 'function') this.hud.setSitOut(this.sitOut);
    if (this.sitOut) {
      if (this.isLanHost) {
        // F5: in a LAN game the host sitting out never cancels the deal for the guests — the next hand is dealt
        // without the host's seat (the engine skips it); the host sees the between panel + the "I'm back" bar.
        // F6: during the hand result presentation setSitOut NEVER starts the next deal itself (that used to cut
        // off a still-queued guest Show: the new hand pruned the Show queue). afterHand() — after the payout
        // presentation and the Show queue — schedules the next hand, which then skips the host's seat.
        if (!inHand) {
          if (this.presenting()) {
            // presentation still running (payout animations / hero show decision / queued guest Show): leave it
            // alone; the "I'm back" bar is already up (hud.setSitOut above), afterHand() plans the next deal
          } else {
            if (this.hud && typeof this.hud.hideResult === 'function') this.hud.hideResult();
            this.hud.showBetween({ sitOut: true });
            this.scheduleNextHand(700);
          }
        }
      } else {
        clearTimeout(this.nextHandTimer);
        if (!inHand) {
          if (this.hud && typeof this.hud.hideResult === 'function') this.hud.hideResult();
          this.hud.showBetween({ sitOut: true });
        }
      }
    } else {
      // the hand or the result presentation in progress continues; afterHand() schedules the next hand
      if (inHand || this.presenting()) return;
      if (this.hud && typeof this.hud.hideResult === 'function') this.hud.hideResult();
      this.hud.showWaiting('the next hand');
      this.scheduleNextHand(700);
    }
  }

  heroChat(text) {
    const name = (store.profile && store.profile.name) || 'You';
    this.hud.chatLine('hero', name, text);
    this.nowait('say', HERO, text, 4);
    if (this.isLanHost) this.lanBroadcast({ t: 'chat', seat: HERO, name, text });
    this.botChatReply();
  }

  /** 0..1 — the world's animation clock speed for the current table speed (mirrors setTurbo/setSpeed). */
  worldSpeed() {
    if (this.turbo) return 4;
    return (store.settings && store.settings.tableSpeed === 'fast') ? 1.6 : 1;
  }

  cancelSocialTimers() {
    for (const t of this.socialTimers) { try { clearTimeout(t); } catch (e) { /* ignore */ } }
    this.socialTimers.length = 0;
  }

  /** REVIEW (Claude B11): no emote may interrupt a chip action; bots hold their overlays while the hero decides. */
  emoteBlocked(seat) {
    if (this.actionPhase > 0) return true;
    if (this.waitingHero && seat !== HERO) return true;
    return false;
  }

  sendEmote(seat, id, target) {
    const item = { seat, id, target, handNo: this.handNo };
    if (this.emoteBlocked(seat)) { this.pendingEmotes.push(item); return false; }
    this.nowait('emote', item.seat, id, target != null ? target : null);
    return true;
  }

  /** Fire queued gestures once the table is quiet again (one at a time, paced like the world clock). */
  flushEmotes() {
    if (this.closed) return;
    while (this.pendingEmotes.length) {
      const e = this.pendingEmotes[0];
      if (e.handNo !== this.handNo) { this.pendingEmotes.shift(); continue; }   // stale → never fires in a new hand
      if (this.emoteBlocked(e.seat)) return;
      this.pendingEmotes.shift();
      this.nowait('emote', e.seat, e.id, e.target != null ? e.target : null);
      if (this.pendingEmotes.length) {
        const t = setTimeout(() => { const i = this.socialTimers.indexOf(t); if (i >= 0) this.socialTimers.splice(i, 1); this.flushEmotes(); }, this.pace(340));
        this.socialTimers.push(t);
      }
      return;
    }
  }

  heroEmote(id, targetSeat = null) {
    const em = EMOTES.find((e) => e.id === id) || { emoji: '☺', label: String(id) };
    const name = (store.profile && store.profile.name) || 'You';
    const tg = (targetSeat != null && targetSeat !== '' && Number.isFinite(Number(targetSeat))) ? Number(targetSeat) : null;
    const tgt = tg != null ? this.playerAt(tg) : null;
    this.sendEmote(HERO, id, tg);
    this.hud.chatLine('emote', name, `${em.emoji} ${em.label}${tgt ? ' → ' + tgt.name : ''}`);
    if (EMOTE_VOICE[id]) this.sayVoice(HERO, EMOTE_VOICE[id]);
    if (this.isLanHost) this.lanBroadcast({ t: 'emote', seat: HERO, id, target: tg });
  }

  /** Play a bot's emote: world (with optional target), chat line, voice and LAN relay. */
  botEmote(seat, id, targetSeat = null, bIn = null) {
    const b = bIn || this.bots.get(seat);
    const name = (b && b.name) || this.playerAt(seat).name;
    const em = EMOTES.find((e) => e.id === id) || { emoji: '☺', label: String(id) };
    const tg = targetSeat != null ? Number(targetSeat) : null;
    const tgt = tg != null ? this.playerAt(tg) : null;
    this.sendEmote(seat, id, tg);
    this.hud.chatLine('emote', name, `${em.emoji} ${em.label}${tgt ? ' → ' + tgt.name : ''}`);
    if (EMOTE_VOICE[id]) this.sayVoice(seat, EMOTE_VOICE[id]);
    if (this.isLanHost) this.lanBroadcast({ t: 'emote', seat, id, target: tg });
  }

  botChatReply() {
    const seats = [];
    for (const [seat, b] of this.bots.entries()) {
      const s = (this.state.seats || [])[seat];
      if (s && !s.out && !s.folded) seats.push(seat);
    }
    if (!seats.length || this.rngSocial() > 0.5) return;
    const seat = seats[Math.floor(this.rngSocial() * seats.length)];
    setTimeout(() => {
      if (this.closed) return;
      const b = this.bots.get(seat);
      if (!b || !b.bot || typeof b.bot.chatLine !== 'function') return;
      const line = this.pickBotChatLine(seat, this.rngSocial() < 0.5 ? 'goodhand' : 'idle');
      if (line) {
        this.hud.chatLine('other', b.name, line);
        this.nowait('say', seat, line, 4);
        if (this.isLanHost) this.lanBroadcast({ t: 'chat', seat, name: b.name, text: line });
      }
    }, 1400 + Math.floor(this.rngSocial() * 1800));
  }

  /** QA issue 3a: per-hand, per-seat reaction memory for bots (chat lines + emotes never repeat in one hand). */
  botReactUsed(seat) {
    if (!this.reactUsed) this.reactUsed = new Map();
    let u = this.reactUsed.get(seat);
    if (!u) { u = new Set(); this.reactUsed.set(seat, u); }
    return u;
  }

  /**
   * REVIEW (Astra #4): draw a reaction that is new for this seat BOTH this hand and in the last 5 hands.
   * Uses the shared drawUnique() (window = REACT_MEMORY_HANDS); optional accept(v) filters candidates.
   */
  drawReaction(seat, draw, prefix, attempts, accept = null) {
    const recent = this.reactHist.get(seat) || null;
    return drawUnique(draw, this.botReactUsed(seat), prefix, attempts, {
      recent, handNo: this.handNo, window: REACT_MEMORY_HANDS, accept,
    });
  }

  /** Record an accepted reaction in the per-hand set and the 5-hand memory. */
  noteReaction(seat, key) {
    if (!key) return;
    this.botReactUsed(seat).add(key);
    let m = this.reactHist.get(seat);
    if (!m) { m = new Map(); this.reactHist.set(seat, m); }
    m.set(key, this.handNo);
    if (m.size > 80) for (const [k, h] of m) if (this.handNo - h > 25) m.delete(k);
  }

  /** Draw a chat line the bot has not used yet (this hand / last 5 hands); null = it stays quiet. */
  pickBotChatLine(seat, kind) {
    const b = this.bots.get(seat);
    if (!b || !b.bot || typeof b.bot.chatLine !== 'function') return null;
    const d = this.drawReaction(seat, () => b.bot.chatLine(kind), 'chat:', 8);
    if (d) this.noteReaction(seat, d.key);
    return d ? d.value : null;
  }

  maybeBotChat(seat, p, info = {}) {
    const b = this.bots.get(seat);
    if (!b || !b.bot) return;
    // NOTE (QA issue 3a / REVIEW #4): the only inputs here are public — the bot's own 'acted' event
    // (action/amount/allIn), its persona and the SOCIAL rng stream (never rngBot/rngPace, never hole cards).
    const r = this.rngSocial();
    if (r < 0.12 && typeof b.bot.chatLine === 'function') {
      const kind = (info.isOpenBet || p.action === 'raise' || p.action === 'bet') ? 'raise' : (this.rngSocial() < 0.35 ? 'goodhand' : 'idle');
      const line = this.pickBotChatLine(seat, kind);
      if (line) {
        this.hud.chatLine('other', b.name, line);
        this.nowait('say', seat, line, 4);
        if (this.isLanHost) this.lanBroadcast({ t: 'chat', seat, name: b.name, text: line });
        return;
      }
    }
    if (r > 0.93 && typeof b.bot.emote === 'function') {
      // in-hand reactions: no celebration emotes (ship it / party / laugh are only for the public hand end)
      const d = this.drawReaction(seat, () => b.bot.emote(), 'emote:', 6, (id) => !CELEBRATE_EMOTES.has(id));
      if (d) {
        this.noteReaction(seat, d.key);
        this.botEmote(seat, d.value, null, b);
      }
    }
  }

  /**
   * REVIEW (Astra #4/#6): public hand-end reactions — celebration only AFTER the result is public.
   *  • a bot winner may celebrate (ship it / party / laugh / good hand);
   *  • another bot may applaud the winner (targeted) → the bot winner may answer with Thanks aimed at the applauder;
   *  • a loser may say "good hand".
   * All draws come from rngSocial + the 5-hand reaction memory.
   */
  botHandEndSocial(p, winSeats = []) {
    try {
      const ws = new Set((winSeats || []).map(Number));
      const winnerSeat = ws.size === 1 ? Array.from(ws)[0] : -1;
      const winnerBot = winnerSeat > 0 ? this.bots.get(winnerSeat) : null;
      if (winnerBot && winnerBot.bot && typeof winnerBot.bot.emote === 'function' && this.rngSocial() < 0.5) {
        const d = this.drawReaction(winnerSeat, () => winnerBot.bot.emote(), 'emote:', 6, (id) => CELEBRATE_EMOTES.has(id) || id === 'goodhand');
        if (d) { this.noteReaction(winnerSeat, d.key); this.botEmote(winnerSeat, d.value, null, winnerBot); }
      }
      const others = [];
      for (const [seat, b] of this.bots.entries()) if (!ws.has(seat) && b && b.bot) others.push(seat);
      if (others.length && this.rngSocial() < 0.5) {
        const app = others[Math.floor(this.rngSocial() * others.length)];
        const d = this.drawReaction(app, () => 'applaud', 'emote:', 1);
        if (d) {
          this.noteReaction(app, d.key);
          this.botEmote(app, 'applaud', winnerBot ? winnerSeat : null, this.bots.get(app));
          if (winnerBot && winnerBot.bot && this.rngSocial() < 0.7) {
            const t = this.drawReaction(winnerSeat, () => 'thanks', 'emote:', 1);
            if (t) {
              this.noteReaction(winnerSeat, t.key);
              // REVIEW (Claude B11): the applause' honour gesture ends at ~2.0–2.4 s → the Thanks starts at ~2.2 s on
              // the WORLD clock (2.2 s / world speed). It is only scheduled when it fits before the next deal; it is
              // bound to this hand (epoch) and cancelled the moment the next hand starts.
              const ws = this.worldSpeed();
              const at = Math.round(2200 / ws);
              const tail = Math.round(1000 / ws);
              const gap = this.pace(3200);
              if (at + tail <= gap) {
                const epoch = this.reactEpoch; const handNo = this.handNo;
                const timer = setTimeout(() => {
                  const i = this.socialTimers.indexOf(timer); if (i >= 0) this.socialTimers.splice(i, 1);
                  if (this.closed || this.reactEpoch !== epoch || this.handNo !== handNo) return;   // next hand already started → drop
                  const wb = this.bots.get(winnerSeat);
                  if (wb && wb.bot) this.botEmote(winnerSeat, 'thanks', app, wb);
                }, at);
                this.socialTimers.push(timer);
              }
              // else: the gap before the next hand is shorter than the gesture (turbo) → nothing is scheduled
            }
          }
        }
      }
      if (others.length && this.rngSocial() < 0.25) {
        const s = others[Math.floor(this.rngSocial() * others.length)];
        const b = this.bots.get(s);
        if (b && b.bot && typeof b.bot.chatLine === 'function') {
          const line = this.pickBotChatLine(s, 'goodhand');
          if (line) {
            this.hud.chatLine('other', b.name, line);
            this.nowait('say', s, line, 4);
            if (this.isLanHost) this.lanBroadcast({ t: 'chat', seat: s, name: b.name, text: line });
          }
        }
      }
    } catch (e) { this.err('botHandEndSocial', e); }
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
      } else if (type === 'reveal') {
        payload = { reason: src.reason || 'allin', seats: (src.seats || []).map((r) => ({ seat: r.seat, cards: (r.cards || []).slice() })) };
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
        amt = this.roundChipAmount(clamp(Number(amount) || min, min, Math.max(min, max)));
        amt = clamp(amt, min, Math.max(min, max));
        if (legal.raiseUnit) amt = min + Math.round((amt - min) / legal.raiseUnit) * legal.raiseUnit;
        amt = this.roundChipAmount(clamp(amt, min, max));
      }
    }
    this.remoteWait = null;
    clearTimeout(this.remoteTimer);
    this.remoteTimer = null;
    if (this.lanPendingActs) this.lanPendingActs.delete(Number(w.seat));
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
      const hn = this.currentHandNo();
      if (data.handNo != null && Number(data.handNo) !== hn) return;   // stale hand: never applied
      if (!this.remoteWait || this.remoteWait.seat !== seat) {
        // F5: the guest clicked while the host was still dealing/animating for this seat (no prompt armed yet):
        // keep the action per seat and apply it at the prompt (lanFlushPendingAct); never drop it
        this.lanPendingActs.set(seat, { handNo: data.handNo != null ? Number(data.handNo) : hn, action: data.action, amount: data.amount, at: Date.now() });
        return;
      }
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
      // REVIEW (Astra #6): relay the optional recipient (a seat at this table, never the sender's own seat)
      const tg = Number.isFinite(Number(data.target)) && data.target !== null ? Number(data.target) : null;
      const tgt = (tg != null && tg !== seat && tg >= 0 && tg < this.maxSeats) ? tg : null;
      const tgtP = tgt != null ? this.playerAt(tgt) : null;
      this.nowait('emote', seat, id, tgt);
      this.hud.chatLine('emote', c.name, `${em.emoji} ${em.label}${tgtP ? ' → ' + tgtP.name : ''}`);
      if (EMOTE_VOICE[id]) this.sayVoice(seat, EMOTE_VOICE[id]);
      this.lanBroadcast({ t: 'emote', seat, id, target: tgt });
      return;
    }
    if (data.t === 'show') {
      // F4: a human guest who won without showdown may show their own cards (same choice the host has)
      const hnS = this.currentHandNo();
      if (data.handNo != null && Number(data.handNo) !== hnS) return;
      if (!this.lanClientShow(seat)) {
        // F5: the hand result is not on the table yet (host still presenting) → keep the request and handle it
        // at the end of onHandEnd (lanFlushPendingShows); a non-winner is rejected again there and dropped
        this.lanPendingShow.set(seat, { handNo: hnS, at: Date.now() });
      }
      return;
    }
    if (data.t === 'hello') {
      // a late joiner while the game is running: politely refuse
      this.lanSend(clientId, { t: 'error', message: 'The game has already started.' });
      return;
    }
    if (data.t === 'leave') { this.lanLeaveClient(clientId); return; }
  }

  /** F5: apply a guest action that arrived before this seat was prompted (handNo-validated, stale dropped). */
  lanFlushPendingAct(seat) {
    const w = this.remoteWait;
    if (!w || w.seat !== seat) return false;
    const e = this.lanPendingActs.get(seat);
    if (!e) return false;
    this.lanPendingActs.delete(seat);
    if (e.handNo != null && Number(e.handNo) !== this.currentHandNo()) return false;
    if (Date.now() - (Number(e.at) || 0) > LAN_TURN_MS + 2000) return false;
    return this.resolveRemote(e.action, e.amount);
  }

  /** F5: handle guest Show requests that arrived while the host was still presenting the hand result. */
  lanFlushPendingShows() {
    if (!this.lanPendingShow || !this.lanPendingShow.size) return 0;
    let n = 0;
    const hn = this.currentHandNo();
    for (const [seat, e] of [...this.lanPendingShow.entries()]) {
      if (e.handNo != null && Number(e.handNo) !== hn) { this.lanPendingShow.delete(seat); continue; }
      if (Date.now() - (Number(e.at) || 0) > 30000) { this.lanPendingShow.delete(seat); continue; }
      // the result is on the table now: either it shows (winner) or the request is rejected for good (non-winner)
      const ok = this.lanClientShow(seat);
      this.lanPendingShow.delete(seat);
      if (ok) n += 1;
    }
    return n;
  }

  /**
   * F4: a LAN guest chose "Show" after winning without showdown. Only the winner of the hand just played may show,
   * only when nobody went to showdown (so the cards were still hidden) and only the guest's OWN cards are revealed.
   */
  lanClientShow(seat) {
    if (!this.isLanHost || this.closed) return false;
    const i = Number(seat);
    const c = this.clientBySeat.get(i);
    if (!c) return false;
    if (this.handRunning()) return false;                       // a new hand is already being dealt
    if ((this.reveals || []).length > 1) return false;          // showdown: everything is public already
    const model = this.lastResult;
    if (!model || (model.handNo != null && Number(model.handNo) !== Number(this.handNo))) return false;   // F5: result of an earlier hand
    const won = !!(model && (model.pots || []).some((pot) => (pot.winners || []).some((w) => Number(w.seat) === i)));
    if (!won) return false;
    const cards = (this.botHoles.get(i) || []).slice();
    if (cards.length < 2) return false;
    const already = this.shownSeats.has(i);
    this.shownSeats.add(i);
    if (this.lastResult) this.lastResult.shownSeats = Array.from(this.shownSeats);
    if (!already) {
      this.nowait('revealHole', i, cards);
      this.nowait('act', i, 'show');
      this.hud.chatLine('sys', '', `${c.name} shows`);
      this.handHistory.push(`${c.name} shows ${cards.map(cardText).join(' ')}`);
      this.hud.handHistoryLine(`<b>${escHtml(c.name)}</b> shows ${cards.map(cardText).join(' ')}`);
      if (this.lastResult && Array.isArray(this.lastResult.lines)) {
        for (const ln of this.lastResult.lines) if (ln && /doesn't show/.test(String(ln.text)) && String(ln.text).startsWith(c.name)) ln.text = `${c.name} shows`;
      }
    }
    // everyone gets the public reveal (other guests, the shower — the shower's HUD ignores its own seat)
    this.lanEmitEvent('reveal', { reason: 'show', seats: [{ seat: i, cards: cards.slice() }] });
    return true;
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
      const idx = Math.floor(this.rngPace() * BOTS.length);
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

  /**
   * G6: push the engine seats to the world (avatars, name plates, stacks) and — when asked — refresh the
   * HUD list/hero panel from the same state. Seats without a live player (empty / out) are passed as null
   * so the world removes the avatar and hides the name plate (no ghost "$0" above a refilled seat).
   */
  refreshSeatsInWorld() {
    const st = safe(() => this.table.getState()) || {};
    const seats = st.seats || [];
    const world = store.world;
    if (!store.worldAvailable || !world) return;
    try {
      const prof = store.profile || {};
      const liveSeat = (s) => !!(s && s.empty !== true && !s.out && s.status !== 'out' && s.name);
      if (typeof world.setSeats === 'function') {
        world.setSeats(seats.map((s, i) => (liveSeat(s)
          ? { name: s.name || this.seatNames[i] || '', avatarConfig: s.avatar || (i === HERO ? (prof.avatar || null) : null), flag: this.seatFlags[i] || s.flag || 'gb', isHero: i === HERO }
          : null)));
      }
      if (typeof world.setStacks === 'function') world.setStacks(seats.map((s) => (liveSeat(s) ? Number(s.stack) || 0 : null)));
    } catch (e) { log('refreshSeatsInWorld: ' + (e && e.message)); }
  }

  /** G6: sync world seats + HUD list + hero panel + info from the current (settled) state. */
  syncSeatsWithState(withHud = true) {
    this.refreshSeatsInWorld();
    if (!withHud) return;
    // F3: temporary seat panels of busted / emptied seats must leave with the player (no ghost labels)
    try {
      if (this.hud && typeof this.hud.pruneSeatPanels === 'function') {
        const st = safe(() => this.table.getState()) || {};
        const live = (st.seats || []).map((s2) => !!(s2 && s2.empty !== true && !s2.out && s2.status !== 'out' && s2.name));
        this.hud.pruneSeatPanels(live);
      }
    } catch (e) { /* ignore */ }
    this.hud.setPlayers(this.playerRows(-1));
    this.updateHeroPanel();
    this.refreshMttInfo(true);
  }

  // ── vaults: tournaments ──────────────────────────────────────────────────
  /** External busts since the last call (each processed once: identity, place, prize, origin 'outside'). */
  /** F3: every player in the field gets a unique name (local seats, refills and outsiders never collide). */
  mttUsedNames() {
    if (!this._usedNames) this._usedNames = new Set();
    try {
      const st = this.table.getState();
      for (const s of (st.seats || [])) if (s && s.name) this._usedNames.add(String(s.name));
    } catch (e) { /* ignore */ }
    const fm = this.mttFieldModel;
    if (fm) for (const rec of fm.local.values()) if (rec && rec.name) this._usedNames.add(String(rec.name));
    for (const e of (this.mttElims || [])) if (e && e.name) this._usedNames.add(String(e.name));
    return this._usedNames;
  }
  /**
   * F4 (chip conservation): the last outsider is out → the chips still pooled outside the table are handed to the
   * players left (MttField._absorbPool decided who gets what). Put them on the real table seats between hands.
   */
  mttApplyStackAdds(adds) {
    if (!adds || !adds.length) return 0;
    let n = 0, total = 0;
    try {
      for (const a of adds) {
        const seat = Number(a.seat), add = Number(a.add) || 0;
        if (!(seat >= 0) || !(add > 0)) continue;
        const es = this.table && this.table.seats ? this.table.seats[seat] : null;
        if (!es || es.empty === true || es.out || es.status === 'out' || es.stack == null) continue;
        es.stack = Math.round(((Number(es.stack) || 0) + add) * 100) / 100;
        n += 1; total += add;
      }
    } catch (e) { this.err('mttApplyStackAdds', e); }
    if (n) {
      this.state = safe(() => this.table.getState()) || this.state;
      this.syncSeatsWithState(true);
      this.hud.chatLine('sys', '', `The last outside players are out — ${this.chipStr(Math.round(total))} chips are shared by the players left.`);
      this.hud.handHistoryLine(`<b>Field</b>: the last outsiders are out, ${this.chipStr(Math.round(total))} chips go to the ${n} players left`);
      this.refreshMttInfo(true);
    }
    return n;
  }

  mttOutsideBusts() {
    if (!this.mtt) return 0;
    const fm = this.mttFieldModel;
    if (!fm) {
      // legacy fallback (no field model): old behaviour
      if (this.mttRemaining <= 0) return 0;
      let k = 0;
      try { if (typeof this.mtt.outsideEliminations === 'function') k = Number(this.mtt.outsideEliminations(this.handNo, this.mttRemaining)) || 0; } catch (e) { this.err('outsideEliminations', e); }
      if (!Number.isFinite(k) || k < 0) k = 0;
      k = Math.min(k, this.mttRemaining);
      const paid = Number(this.mtt.paidPlaces) || 0;
      for (let i = 0; i < k; i++) {
        const place = this.mttRemaining;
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
    // G5: the engine paces external busts against the TOTAL remaining field (hero table included),
    // never against the outsider counter alone (that was the 30 -> 20th and 16 -> no busts bug).
    if (fm.outsiders <= 0) return 0;
    const total = fm.totalRemaining();
    if (total <= 1) return 0;
    let k = 0;
    try {
      if (typeof this.mtt.outsideEliminations === 'function') k = Number(this.mtt.outsideEliminations(this.handNo, total)) || 0;
    } catch (e) { this.err('outsideEliminations', e); }
    if (!Number.isFinite(k) || k < 0) k = 0;
    k = Math.min(k, fm.outsiders);
    if (k <= 0) return 0;
    const list = fm.outsideEliminate(k, () => this.nextOutsiderName());
    for (const e of list) {
      this.outsiderBusts += 1;
      this.mttElims.push(e);
      const prizeTxt = e.prize > 0 ? ` — ${fmtMoney2(e.prize)}` : '';
      this.hud.chatLine('sys', '', `${e.name} finished ${ordinal(e.place)}${prizeTxt}`);
      this.hud.handHistoryLine(`<b>${escHtml(e.name)}</b> finished ${ordinal(e.place)}${prizeTxt}`);
    }
    this.mttRemaining = fm.outsiders;
    // F4: the very last outsider busted → the pooled chips move to the remaining locals (also on the table)
    const adds = typeof fm.takeAbsorb === 'function' ? fm.takeAbsorb() : [];
    if (adds.length) this.mttApplyStackAdds(adds);
    return list.length;
  }

  outsiderNames() {
    const bots = (ENG && ENG.BOTS) || [];
    if (!this._outNames) this._outNames = bots.map((b) => ({ name: String(b.name || 'Player'), flag: b.flag || 'gb' }));
    return this._outNames.length ? this._outNames : [{ name: 'Outsider', flag: 'gb' }];
  }
  /**
   * F3: unique outsider name. Starts from the bot persona pool (never a name already at the table, refilled
   * or eliminated) and falls back to numbered variants when the pool is exhausted, so no name can finish twice.
   */
  nextOutsiderName() {
    const list = this.outsiderNames();
    const used = this.mttUsedNames();
    const n = list.length;
    if (this._outIdx == null) this._outIdx = Math.floor(this.rngPace() * n);
    for (let k = 0; k < n; k++) {
      const cand = list[(this._outIdx + k) % n].name;
      if (!used.has(cand)) { this._outIdx = (this._outIdx + k + 1) % n; used.add(cand); return cand; }
    }
    // pool exhausted: numbered variants ("Name 2", "Name 3", ...) that are themselves unused
    for (let round = 2; round < 100; round++) {
      for (let k = 0; k < n; k++) {
        const cand = `${list[(this._outIdx + k) % n].name} ${round}`;
        if (!used.has(cand)) { this._outIdx = (this._outIdx + k + 1) % n; used.add(cand); return cand; }
      }
    }
    const nm = 'Player ' + ((this.mttElims ? this.mttElims.length : 0) + 1);
    used.add(nm);
    return nm;
  }

  /**
   * Refill empty seats at the hero table from remaining outsiders. G6: after every seat change the world
   * seats, HUD list, names/flags/voices and player rows are synchronised (no manual world rebuild).
   */
  mttRefillTable() {
    if (!this.mtt) return 0;
    const st = safe(() => this.table.getState());
    if (!st || !st.seats) return 0;
    const fm = this.mttFieldModel;
    const outsidersLeft = () => (fm ? fm.outsiders : this.mttRemaining);
    let added = 0;
    const bots = (ENG && ENG.BOTS) || [];
    for (let i = 1; i < this.maxSeats; i++) {
      const s = st.seats[i];
      const busted = !s || s.empty === true || s.out || s.status === 'out' || (Number(s.stack) || 0) <= 0;
      if (!busted) continue;
      if (outsidersLeft() <= 0) break;
      const nm = this.nextOutsiderName();
      const persona = bots[Math.floor(this.rngPace() * bots.length)] || {};
      const persona2 = (this.outsiderNames().find((p) => p.name === nm) || persona);
      let bot = null;
      try { if (ENG && ENG.Bot) bot = new ENG.Bot(persona, nm); } catch (e) { log('Bot ctor: ' + (e && e.message)); }
      const avatar = persona.avatar ? normalizeAvatar(persona.avatar) : null;
      const flag2 = persona2.flag || persona.flag || 'gb';
      // F3 (chip conservation): a refilling outsider brings THEIR stack: the pooled chips of the remaining
      // outsiders divided over them (after external busts the pool per outsider is bigger than the start stack)
      const pool = fm ? (Number(fm.outChips) || 0) : 0;
      const outs = fm ? fm.outsiders : 0;
      const refillStack = fm ? (outs <= 1 ? pool : Math.round(pool / Math.max(1, outs))) : this.startStack;
      const ok = this.replaceSeat(i, { name: nm, stack: refillStack, avatar, flag: flag2 });
      if (!ok) break;
      if (fm) fm.refill(i, { name: nm, stack: refillStack });
      this.mttRemaining = fm ? fm.outsiders : Math.max(0, this.mttRemaining - 1);
      this.refills += 1;
      this.bots.set(i, { bot, persona, name: nm, flag: flag2, avatar });
      this.seatFlags[i] = flag2;
      this.seatNames[i] = nm;
      if (this.bustSpoken) this.bustSpoken.delete(i);
      if (this.seatVoice) this.seatVoice.set(i, botVoiceFor(i, persona));
      this.hud.chatLine('sys', '', `${nm} joins the table.`);
      added += 1;
    }
    const absorbed = fm && typeof fm.takeAbsorb === 'function' ? fm.takeAbsorb() : [];
    if (absorbed.length) this.mttApplyStackAdds(absorbed);
    if (added || this._mttSeatsDirty) {
      this._mttSeatsDirty = false;
      this.state = safe(() => this.table.getState()) || this.state;
      this.syncSeatsWithState(true);
    }
    return added;
  }

  /**
   * MTT after-hand bookkeeping (called after the hand is presented and again before the next deal; local
   * busts are settled exactly once). Returns true if the session finished (no next hand).
   */
  mttAfterHand() {
    if (!this.mtt) return false;
    const st = safe(() => this.table.getState());
    if (st && st.seats) this.state = st;
    // G4/G5: settle this hand's local busts once (stacks + place + prize + identity)
    this.mttSettleHand(this.handNo);
    const fm = this.mttFieldModel;
    const heroRec = fm ? fm.localAt(HERO) : null;
    let heroOut = false;
    let heroPlace = null;
    if (fm) {
      heroOut = !!(heroRec && !heroRec.alive);
      if (heroOut) heroPlace = heroRec.place || (fm.totalRemaining() + 1);
    } else {
      const hero = st && st.seats ? st.seats[HERO] : null;
      heroOut = !hero || hero.out || hero.status === 'out' || (Number(hero.stack) || 0) <= 0;
      if (heroOut) heroPlace = this.mttField() + 1;
    }
    // G6: eliminated avatars/nameplates leave the table after the result presentation; HUD list follows
    this.syncSeatsWithState(true);
    if (heroOut) {
      this.finishTournament(heroPlace || 1, 'mtt');
      return true;
    }
    // external tables keep playing — deterministic, paced, each bust processed once
    this.mttOutsideBusts();
    const left = this.mttField();
    if (left <= 1) {
      this.finishTournament(1, 'mtt');
      return true;
    }
    if ((fm ? fm.outsiders : this.mttRemaining) <= 0 && !this.mttFinalAnnounced) {
      this.mttFinalAnnounced = true;
      this.mttFinalTableAtHand = this.handNo;
      const tbl = Math.max(1, fm ? fm.localCount() : this.aliveSeats().length);
      const paid = Number(this.mtt.paidPlaces) || 0;
      const moneyLine = paid && tbl <= paid ? 'everyone left is in the money' : (paid ? `${paid} places paid` : 'play for the win');
      this.hud.chatLine('sys', '', `Final table! ${tbl} players remain — ${moneyLine}.`);
      this.hud.showBanner({ text: 'Final table!', sub: `${tbl} players remain · ${moneyLine}`, kind: 'info', hands: [], duration: 3200 });
    }
    this.refreshMttInfo(true);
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
    // REVIEW: invalidate anything the world still has in flight for THIS table at once (bump its hand token, wipe
    // bet stacks/board/labels) before the teardown — a late tween of the old table can then never land in the next one.
    try {
      if (store.worldAvailable && store.world && typeof store.world.clearHand === 'function') store.world.clearHand();
    } catch (e) { /* ignore */ }
    this.cancelSocialTimers();
    this.pendingEmotes.length = 0;
    clearTimeout(this.nextHandTimer);
    clearTimeout(this.heroAutoTimer);
    clearTimeout(this.remoteTimer);
    clearTimeout(this.mttBreakTimer);
    if (this.showDecision) { clearTimeout(this.showDecision.timer); const sd = this.showDecision; this.showDecision = null; if (sd.resolve) { try { sd.resolve(false); } catch (e) { /* ignore */ } } }
    this.mttBreakTimer = null;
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
    if (store.worldAvailable && store.world && typeof store.world.setChipFormatter === 'function') {
      try { store.world.setChipFormatter(null); } catch (e) { /* ignore */ }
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
      const active = this.mttActiveLevel || {};
      const pos = this.mttPosition();
      const left = this.mttFieldModel ? this.mttFieldModel.totalRemaining() : this.mttField();
      const posTxt = pos ? `${pos.estimate ? 'Est. ' : ''}${pos.place}/${pos.of}` : '—';
      this.hud.setHeader(
        `<b>${this.tableName}</b> — Blinds ${this.blindsStr(b)} — Level ${active.level || 1}`,
        `${this.variantName} &middot; ${posTxt} &middot; ${fmtNum(left)} left of ${fmtNum(this.mttEntrants)}`,
      );
    }
  }

  /**
   * Average stack: the chips in the pot count and players with 0 chips behind (all-in) are still in the
   * field. For MTTs the whole field is included when the field model knows the outsiders' chips.
   */
  avgStack() {
    const st = this.state || {};
    const fm = this.mttFieldModel;
    if (this.kind === 'mtt' && fm && typeof fm.totalChips === 'function') {
      const n = fm.totalRemaining();
      if (n <= 0) return 0;
      const live = (st.seats || []).filter((s) => s && s.empty !== true && !s.out && s.status !== 'out');
      let sum = live.reduce((a, s) => a + (Number(s.stack) || 0), 0);
      sum += Number(st.pot) || 0;
      return (sum + fm.totalChips()) / n;
    }
    const seats = (st.seats || []).filter((s) => s && s.empty !== true && !s.out && s.status !== 'out');
    if (!seats.length) return 0;
    const total = seats.reduce((a, s) => a + (Number(s.stack) || 0), 0) + (Number(st.pot) || 0);
    return total / seats.length;
  }

  /** "Next Level" cell: countdown + next level number, "Pending (N)" while the clock is past the active level. */
  mttNextLevelText(cs) {
    if (!cs || !cs.planned) return '—';
    const planned = cs.planned;
    const active = cs.active || {};
    if (cs.inBreak) return `Pending (${planned.level != null ? planned.level : active.level || 1})`;
    if (planned.level != null && active.level != null && planned.level > active.level) return `Pending (${planned.level})`;
    if (planned.nextInSecs > 0) {
      const nxt = safe(() => this.mtt.currentLevel(cs.t + planned.nextInSecs + 0.5));
      return `${fmtCountdown(planned.nextInSecs)} (${nxt ? nxt.level : (planned.level || 1) + 1})`;
    }
    return 'Final level';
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
      if (nl) next = `${fmtChipsShort(nl.sb)} / ${fmtChipsShort(nl.bb)}${nl.ante > 0 ? ` (+${fmtChipsShort(nl.ante)})` : ''}`;
      return [
        { k: 'Game', v: VARIANT_INFO[this.variant] ? VARIANT_INFO[this.variant].short : this.variant },
        { k: 'Hand (prev)', v: `${this.handNo} (${this.handNo > 1 ? this.handNo - 1 : '—'})` },
        { k: 'Blinds', v: this.blindsStr(), cls: 'gold' },
        { k: 'Level', v: String(lvl.level || 1) },
        { k: 'Next blinds', v: next || '—' },
        { k: 'Players left', v: `${this.aliveSeats().length} / ${this.maxSeats}` },
        { k: 'Prize pool', v: fmtMoney2(this.sngEntry ? this.sngEntry.prizePool : 0) },
        { k: 'Avg. Stack', v: fmtChips(this.avgStack()) },
      ];
    }
    // MTT — compact panel in the order of the original: Hand (prev), Blinds (+ante), Next Level,
    // Next Break, Position; G8: the ACTIVE hand level is separate from the clock-planned level.
    const cs = this.mttClockState();
    const pos = this.mttPosition();
    const posTxt = pos ? `${pos.estimate ? 'est. ' : ''}${pos.place}/${pos.of} (${fmtNum(pos.entrants)})` : '—';
    let nextBreakTxt = '—';
    if (cs.inBreak) nextBreakTxt = `Break ${fmtCountdown(cs.breakRemainingSecs)}`;
    else if (cs.nextBreakInSecs != null) nextBreakTxt = fmtCountdown(cs.nextBreakInSecs);
    return [
      { k: 'Game', v: VARIANT_INFO[this.variant] ? VARIANT_INFO[this.variant].short : this.variant },
      { k: 'Hand (prev)', v: `${this.handNo} (${this.handNo > 1 ? this.handNo - 1 : '—'})` },
      { k: 'Blinds', v: this.blindsStr(), cls: 'gold' },
      { k: 'Next Level', v: this.mttNextLevelText(cs) },
      { k: 'Next Break', v: nextBreakTxt },
      { k: 'Position', v: posTxt },
      { k: 'Avg. Stack', v: fmtChips(this.avgStack()) },
    ];
  }

  /** Called by main every ~1 s (clock / tournament info refresh). */
  tick() {
    if (this.closed) return;
    if (this.kind === 'mtt' && this.mtt) {
      if (this.mttBreak.active) {
        const left = Math.max(0, Math.ceil((this.mttBreak.until - Date.now()) / 1000));
        this.mttBreak.remainingSecs = left;
        if (Date.now() >= this.mttBreak.until) { this.endBreak(); return; }
        this.refreshMttInfo();
        return;
      }
      // G18: a break boundary reached on the clock is queued; the running hand finishes first
      this.mttCheckBreakDue();
      this.refreshMttInfo();
    } else if (this.kind === 'sng') {
      this.hud.setInfo(this.infoRows());
      this.updateHeader();
    }
  }

  updateHeroStrength() {
    try {
      const info = heroStrength(this.variant, this.heroCards, this.board, this.activeOpponents(), !!(store.settings && store.settings.showOdds));
      // G12: while a revealed all-in runs out, the hero odds are the public equity of the known hands
      if (this.publicEquity && typeof this.publicEquity.bySeat[HERO] === 'number' && !this.heroFolded) info.winPct = Math.round(this.publicEquity.bySeat[HERO]);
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
          const persona = bots[Math.floor(this.rngPace() * bots.length)] || {};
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
      blinds: { ...this.blinds }, ante: Number(this.ante) || 0,
      level: this.sngLevel ? this.sngLevel.level : (this.mttLevel ? this.mttLevel.level : null),
      activeLevel: this.mttActiveLevel ? { ...this.mttActiveLevel } : null,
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
      // G1/G2/G3/G4/G5/G8/G11/G18 telemetry (debug + harness assertions)
      heroDeadline: this.heroDeadline || 0, heroTimerOn: !!this.heroTimer,
      lastWinInfo: this.lastWinInfo, lastRefund: this.lastRefund || 0,
      position: this.mttFieldModel ? this.mttFieldModel.position(HERO) : null,
      mttEntrants: this.mttEntrants || 0,
      field: this.mttFieldModel ? { entrants: this.mttFieldModel.entrants, outsiders: this.mttFieldModel.outsiders, localAlive: this.mttFieldModel.localCount(), totalRemaining: this.mttFieldModel.totalRemaining() } : null,
      eliminations: this.mttElims.map((e) => ({ origin: e.origin, seat: e.seat != null ? e.seat : null, name: e.name, place: e.place, prize: e.prize })),
      break: this.mttBreak ? { active: !!this.mttBreak.active, remainingSecs: this.mttBreak.active ? Math.max(0, Math.ceil((this.mttBreak.until - Date.now()) / 1000)) : 0, afterLevel: this.mttBreak.afterLevel || null, pending: this.mttBreakPending ? { ...this.mttBreakPending } : null } : null,
      nextBreakInSecs: (() => { const c = this.mttClockState(); return c.nextBreakInSecs; })(),
      publicReveals: this.publicReveals.map((r) => ({ seat: r.seat, n: (r.cards || []).length })),
      // TRACK 2 interface telemetry (G10/G12/G13/G15)
      result: this.lastResult ? { kind: this.lastResult.kind, title: this.lastResult.title, lines: (this.lastResult.lines || []).map((l) => l.text), show: this.lastResult.show || null, showChoice: !!this.lastResult.showChoice, winCards: this.lastResult.winCards || [], handName: this.lastResult.handName || '', pots: this.lastResult.pots || [] } : null,
      equity: this.publicEquity ? { exact: this.publicEquity.exact, runouts: this.publicEquity.runouts, bySeat: { ...this.publicEquity.bySeat } } : null,
      preAction: this.preAction ? { ...this.preAction } : null, lastPreExec: this.lastPreExec ? { ...this.lastPreExec } : null,
      showPending: !!this.showDecision, lastShowChoice: this.lastShowChoice ? { ...this.lastShowChoice } : null,
      shownSeats: Array.from(this.shownSeats), heroShown: this.shownSeats.has(HERO),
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
      blindSchedule: mttEntry.blindSchedule || makeBlindSchedule(startStack, mttEntry.structure || 'normal', mttEntry.levelSecs || 180),
      // G18: break schedule from the tournament config (lobby templates: every 4 levels, 5 min, skipped offline)
      breaks: mttEntry.breaks || null,
      breakEveryLevels: mttEntry.breakEveryLevels || 0,
      breakSecs: mttEntry.breakSecs || 300,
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
    chipStep: (kind === 'cash' || kind === 'lan') ? 0.01 : 1,     // F3: tournament chips are whole numbers
  });

  // ── world ────────────────────────────────────────────────────────────────
  const world = store.world;
  if (store.worldAvailable && world) {
    try {
      if (typeof world.showTable === 'function') {
        const p = world.showTable(room, maxSeats, { kind });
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
    // REVIEW (Astra #4): independent streams for bot strategy, pacing and social reactions (seeded from the session seed)
    seed: seed,
    rngBot: mulberry32(((seed ^ 0xb07b07) >>> 0)), rngPace: mulberry32(((seed ^ 0x9ace01) >>> 0)), rngSocial: mulberry32(((seed ^ 0x50c1a1) >>> 0)),
    mttRemaining, single, botSkill, lanHost, seatVoices,
  });
  store.session = session;
  // G7 (session side, forward-compatible): a tournament / Sit & Go table shows chips, not cash. The
  // world draws its own pot / bet / plate / win-pile labels with formatChips() ("$"); when the world
  // exposes setChipFormatter(fn|null) we hand it the plain tournament number format, and null (world
  // default) for cash games. No-op against worlds that do not have the hook yet (see coord-to-world.md).
  if (store.worldAvailable && store.world && typeof store.world.setChipFormatter === 'function') {
    try { store.world.setChipFormatter(kind === 'cash' ? null : (v) => fmtNum(Math.round(Number(v) || 0))); } catch (e) { /* ignore */ }
  }
  session.start();
  log(`session start: ${kind} ${tableName} seats=${maxSeats} buyIn=${buyIn} variant=${variant} skill=${botSkill}${single ? ' single' : ''}${lanHost ? ' clients=' + (lanHost.clients || []).length : ''}`);
  return session;
}
