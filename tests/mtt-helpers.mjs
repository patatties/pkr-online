// mtt-helpers.mjs — Node-side test harness for the real TableSession + real PokerTable with a
// recording fake world and a recording fake HUD (no DOM / no Electron). Mirrors the isolated probes
// from the Astra gap report: the session's own methods run unchanged, only the visual layers are stubbed.
import { store, normalizeSettings, normalizeProfile } from '../app/js/store.js';
import { TableSession, loadEngineModules } from '../app/js/tableSession.js';
import { mulberry32 } from '../app/js/ui/lobbyData.js';

// ── minimal DOM / window stubs (TableHud is constructed once, then replaced by the recording HUD) ──
function fakeEl() {
  const el = {
    innerHTML: '', textContent: '', value: '', style: {}, dataset: {}, children: [],
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    append() {}, appendChild() {}, addEventListener() {}, removeEventListener() {}, remove() {},
    focus() {}, blur() {}, click() {}, closest() { return null; },
    querySelector() { return fakeEl(); }, querySelectorAll() { return []; },
    setAttribute() {}, getAttribute() { return null; },
  };
  return el;
}
export function installDomStubs() {
  if (globalThis.__mttDomStubbed) return;
  globalThis.__mttDomStubbed = true;
  const doc = {
    getElementById() { return fakeEl(); },
    createElement() { return fakeEl(); },
    createTextNode(t) { return { nodeType: 3, textContent: String(t) }; },
    addEventListener() {}, removeEventListener() {},
    querySelector() { return null; }, querySelectorAll() { return []; },
    body: { dataset: {}, dispatchEvent() {}, append() {} },
    documentElement: { style: {} },
  };
  globalThis.document = doc;
  globalThis.window = {
    dispatchEvent() {}, addEventListener() {}, removeEventListener() {},
    pkrAPI: {
      write: async () => true, append: async () => true, read: async () => null, delete: async () => true,
      log() {}, info: async () => ({ seed: 12345 }),
    },
    location: { href: 'http://localhost/' },
  };
  globalThis.requestAnimationFrame = globalThis.requestAnimationFrame || ((fn) => setTimeout(() => fn(Date.now()), 1));
  globalThis.cancelAnimationFrame = globalThis.cancelAnimationFrame || (() => {});
}

const r2 = (x) => Math.round((Number(x) || 0) * 100) / 100;

/** Recording fake world: same observable contract as world.js for the calls the session makes. */
export function makeFakeWorld() {
  const log = [];
  const w = {
    log, potAmount: 0, bets: [], labels: [], stacks: [], seats: [], board: [], winInfo: null, revealCalls: [], awardCalls: [],
    capabilities: { awardAmounts: true, revealHole: true, resetHand: 'clearHand', betAct: true },
    clearHand() { log.push(['clearHand']); this.potAmount = 0; this.bets = []; this.labels = []; this.board = []; },
    setSeats(list) { this.seats = (list || []).slice(); log.push(['setSeats', (list || []).map((s) => (s ? s.name : null))]); },
    setStacks(list) { this.stacks = (list || []).slice(); log.push(['setStacks', (list || []).slice()]); },
    bet(seat, amt) {
      const a = Number(amt) || 0;
      const prev = Number(this.bets[seat]) || 0;
      // F4: mimic the fixed world — a smaller amount reduces the stack in front (refund of an unmatched excess);
      // 0 removes it. collectBets therefore sweeps the REAL pot (230), not the raise that was already refunded.
      if (a - prev <= 0.0001) {
        if (a <= 0.0001) { if (prev > 0.0001) { this.bets[seat] = 0; this.labels[seat] = 0; log.push(['betRefund', seat, 0]); } return; }
        if (prev - a > 0.0001) { this.bets[seat] = a; this.labels[seat] = a; log.push(['betRefund', seat, a]); return; }
        this.labels[seat] = a; log.push(['betLabel', seat, a]); return;
      }
      this.bets[seat] = a; this.labels[seat] = a; log.push(['bet', seat, a]);
    },
    collectBets() {
      let total = 0;
      for (const b of this.bets) total += Number(b) || 0;
      this.bets = []; this.labels = [];
      total = r2(total);
      if (total > 0) this.potAmount = r2(this.potAmount + total);
      log.push(['collectBets', this.potAmount]);
    },
    setPot(amt) { this.potAmount = r2(amt); log.push(['setPot', this.potAmount]); },
    awardPot(winners, amounts) {
      this.winInfo = { amount: r2(this.potAmount), winners: (winners || []).slice(), amounts: amounts ? amounts.slice() : null };
      this.awardCalls.push(this.winInfo);
      log.push(['awardPot', this.winInfo.amount, (winners || []).join(',')]);
      this.potAmount = 0;
    },
    act(seat, action) { log.push(['act', seat, action]); },
    dealHole(seat, cards, faceUp) { log.push(['dealHole', seat, (cards || []).length, !!faceUp]); },
    revealHole(seat, cards) {
      this.revealCalls.push({ seat, cards: (cards || []).slice() });
      log.push(['revealHole', seat]);
    },
    muckHole(seat) { log.push(['muckHole', seat]); },
    dealBoard(board) { this.board = (board || []).slice(); log.push(['dealBoard', this.board.length]); },
    setActive(seat) { log.push(['setActive', seat]); },
    setDealer(seat) { log.push(['setDealer', seat]); },
    setStatus(seat, status) { log.push(['setStatus', seat, status]); },
    say(seat, text) { log.push(['say', seat, text]); },
    emote(seat, id) { log.push(['emote', seat, id]); },
    setSpeed() {},
  };
  return w;
}

/** Recording fake HUD (same method surface as TableHud for everything the session calls). */
export function makeFakeHud() {
  const hud = {
    calls: [], info: [], players: [], chat: [], history: [], banners: [], notices: [], actions: [], timer: [], heroes: [], headers: [], between: [], waiting: [],
    setKind() {}, setMoneyMode(on) { this.moneyMode = !!on; }, setHeader(t, s) { this.headers.push([t, s]); },
    setInfo(rows, tag) { this.info = rows || []; this.calls.push(['setInfo', JSON.stringify(this.info)]); },
    setPlayers(rows) { this.players = rows || []; this.calls.push(['setPlayers', this.players.map((p) => `${p.seat}:${p.name}:${p.stack}:${p.bet}:${p.out ? 'out' : ''}`).join('|')]); },
    setHero(o) { this.hero = o; this.heroes.push(o); this.calls.push(['setHero', o.seatLabel]); },
    setHandNo(n) { this.handNo = n; },
    showAction(legal, st) { this.actionState = { legal, st }; this.calls.push(['showAction']); },
    showWaiting(n) { this.actionState = null; this.waiting.push(n); this.calls.push(['showWaiting', n]); },
    showBetween(o) { this.between.push(o); this.calls.push(['showBetween', o]); },
    setTimer(frac, low, secs) { this.timer.push([frac, low, secs]); },
    // TRACK 2: result panel, seat overlay, show choice (recording fakes)
    results: [], resultResolved: [], seatActs: [], equities: [], seatCardsMap: {}, seatTimers: [],
    showResult(m) { this.result = m; this.lastHandModel = m; this.results.push(m); this.calls.push(['showResult', m && m.title]); },
    hideResult() { this.resultHidden = true; this.calls.push(['hideResult']); },
    setResultLine(key, text, cards) { this.resultLines = this.resultLines || []; this.resultLines.push([key, text, cards ? cards.length : 0]); },
    resolveShowChoice(shown, cards) { this.resultResolved.push([!!shown, cards ? cards.slice() : null]); this.calls.push(['resolveShowChoice', !!shown]); },
    seatAction(seat, text, o) { const x = { seat, text, kind: (o && o.kind) || 'act', sticky: !(o && o.sticky === false) }; this.seatActs.push(x); this.calls.push(['seatAction', seat, text]); },
    seatEquity(map) { this.equities.push(map ? { ...map } : {}); this.seatEquityNow = map ? { ...map } : {}; },
    seatCards(seat, cards) { this.seatCardsMap[seat] = cards ? cards.slice() : null; },
    seatTimer(seat, on) { this.seatTimers.push([seat, !!on]); },
    clearSeatPanels() { this.seatActs.length = 0; this.seatEquityNow = {}; this.seatCardsMap = {}; this.calls.push(['clearSeatPanels']); },
    setLastHand(m) { this.lastHandModel = m; },
    // F3: persistent sit-out control, action clear, break panel, panel pruning
    setSitOut(on) { this.sitOut = !!on; this.sitOutCalls.push(!!on); this.calls.push(['setSitOut', !!on]); },
    clearAction() { this.actionCleared = (this.actionCleared || 0) + 1; this.actionState = null; this.heroTurn = false; this.calls.push(['clearAction']); },
    showBreak(o) { this.breaks = this.breaks || []; this.breaks.push(o); this.between.push({ sitOut: false, text: 'Break', breakInfo: o }); this.calls.push(['showBreak', o && o.secs]); },
    updateBreak(secs) { this.breakSecs = secs; },
    pruneSeatPanels(live) { this.pruned = (this.pruned || 0) + 1; this.calls.push(['pruneSeatPanels', live]); },
    visibleSeatPanels() { return []; },
    sitOutCalls: [],
    showBanner(o) { this.banners.push(o); this.calls.push(['showBanner', o.text]); },
    hideBanner() {},
    chatLine(kind, who, text, cards) { this.chat.push({ kind, who, text, cards: cards ? cards.slice() : null }); this.calls.push(['chat', kind, who, text]); },
    handHistoryLine(html) { this.history.push(html); },
    showNotice(text, kind, ms) { this.notices.push({ text, kind, ms }); this.calls.push(['notice', text]); },
    destroy() {},
  };
  return hud;
}

/**
 * Build a real TableSession over a real PokerTable with stubs.
 * op: { kind, seats, startStack, blinds:{sb,bb}, ante, entrants, levelSecs, blindSchedule, breaks, breakEveryLevels, breakSecs, breakSkip, variant, heroName }
 */
export async function makeSession(op = {}) {
  installDomStubs();
  const eng = await loadEngineModules();
  if (!eng.PokerTable) throw new Error('engine not loaded');
  const kind = op.kind || 'mtt';
  const maxSeats = op.seats || 5;
  const startStack = op.startStack != null ? op.startStack : 1500;
  const variant = op.variant || 'NLHE';
  const seed = op.seed || 12345;
  const room = 'casino';
  let sng = null, mtt = null, sngEntry = null, mttEntry = null;
  let blinds = op.blinds || { sb: 10, bb: 20 };
  let ante = op.ante || 0;
  if (kind === 'mtt') {
    const schedule = op.blindSchedule || [{ level: 1, sb: blinds.sb, bb: blinds.bb, ante, secs: 300 }, { level: 2, sb: Math.round(blinds.sb * 1.5), bb: Math.round(blinds.bb * 1.5), ante: ante || 0, secs: 300 }];
    mttEntry = { name: op.name || 'Test MTT', variant, variantName: "No Limit Hold'em", buyIn: 0, entrants: op.entrants || maxSeats, seats: maxSeats, startStack, levelSecs: op.levelSecs || 300, blindSchedule: schedule, breaks: op.breaks || null, breakEveryLevels: op.breakEveryLevels || 0, breakSecs: op.breakSecs || 300, breakSkip: op.breakSkip !== false ? !!op.breakSkip : false };
    mtt = new eng.Tournament({ name: mttEntry.name, buyIn: 0, entrants: mttEntry.entrants, startStack, seats: maxSeats, variant, levelSecs: mttEntry.levelSecs, blindSchedule: schedule, breaks: mttEntry.breaks, breakEveryLevels: mttEntry.breakEveryLevels, breakSecs: mttEntry.breakSecs, seed: op.tseed });
    const lvl = mtt.currentLevel(0);
    blinds = { sb: lvl.sb, bb: lvl.bb }; ante = lvl.ante || 0;
  } else if (kind === 'sng') {
    sngEntry = { name: 'Test SnG', variant, variantName: "No Limit Hold'em", seats: maxSeats, buyIn: 0, startStack, prizePool: 0 };
    sng = new eng.SitAndGo({ variant, seats: maxSeats, startStack, buyIn: 0 });
  }
  const seatNames = new Array(maxSeats).fill('');
  const seatFlags = new Array(maxSeats).fill('gb');
  const engineSeats = new Array(maxSeats).fill(null);
  const botMap = new Map();
  seatNames[0] = op.heroName || 'Hero';
  engineSeats[0] = { name: seatNames[0], stack: op.startStacks ? op.startStacks[0] : startStack, isHero: true, avatar: null, flag: 'gb' };
  const BOTS = eng.BOTS || [{ name: 'Bot' }];
  for (let i = 1; i < maxSeats; i++) {
    const persona = BOTS[(i * 7 + 3) % BOTS.length] || {};
    const nm = (op.names && op.names[i]) || `${String(persona.name || 'Bot')}${i}`;
    seatNames[i] = nm;
    seatFlags[i] = persona.flag || 'gb';
    const stack = op.startStacks ? op.startStacks[i] : startStack;
    engineSeats[i] = { name: nm, stack, avatar: null, flag: persona.flag || 'gb', botId: i };
    let bot = null;
    try { bot = new eng.Bot(persona, nm, mulberry32(seed + i * 131)); } catch (e) { bot = null; }
    if (bot) bot.decide = () => ({ action: 'fold' });
    botMap.set(i, { bot, persona, name: nm, flag: persona.flag || 'gb', avatar: null, botId: i });
  }
  const table = new eng.PokerTable({ variant, seats: engineSeats, blinds, ante, maxSeats, rng: mulberry32(seed + 2024), chipStep: kind === 'cash' ? 0.01 : 1 });
  const world = makeFakeWorld();
  store.world = world; store.worldAvailable = true;
  store.settings = normalizeSettings({});
  store.profile = normalizeProfile({ name: op.heroName || 'Hero', flag: 'gb', bankroll: 100000 });
  store.info = { seed };
  store.session = null;
  const seatVoices = new Map();
  const session = new TableSession({
    kind, variant, maxSeats, room, tableName: op.name || 'Test', variantName: "No Limit Hold'em", stakesLabel: '',
    blinds, ante, hph: 72, roomLabel: 'Casino', table, botMap, seatFlags, seatNames, sng, mtt, sngEntry, mttEntry,
    startStack, buyIn: 0, seed, rngBot: mulberry32((seed ^ 0xb07b07) >>> 0), rngPace: mulberry32((seed ^ 0x9ace01) >>> 0),
    rngSocial: mulberry32((seed ^ 0x50c1a1) >>> 0), mttRemaining: 0, single: false, botSkill: 'standard', seatVoices,
  });
  session.hud.destroy = () => {};
  session.hud = makeFakeHud();
  session.setFastForward(0.02, 2);
  session.botThinkScale = 0;
  store.session = session;
  session.updateHeader();
  session.hud.setInfo(session.infoRows());
  session.hud.setPlayers(session.playerRows(-1));
  session.updateHeroPanel();
  ACTIVE.add(session);
  return { session, world, table, hud: session.hud, mtt, sng, eng, store };
}

// keep track of sessions so a failing test can never leave a 30 s hero interval or a next-hand timer alive
const ACTIVE = new Set();
export function closeAllSessions() {
  for (const s of ACTIVE) {
    try {
      s.closed = true;
      clearTimeout(s.nextHandTimer); clearTimeout(s.mttBreakTimer); clearTimeout(s.heroAutoTimer); clearTimeout(s.remoteTimer);
      s.stopHeroTimer();
      if (s.mttBreak) s.mttBreak.active = false;
    } catch (e) { /* ignore */ }
  }
  ACTIVE.clear();
}

export function wait(ms) { return new Promise((res) => setTimeout(res, ms)); }

/** Wait until the presentation queue is idle (and no hero decision is pending). */
export async function waitIdle(session, timeout = 4000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (!session.pumping && session.q.length === 0) return true;
    await wait(2);
  }
  return false;
}

/** Start the next hand without the timer: apply blinds, snapshot pre-hand stacks, deal, run presentation. */
export async function dealHand(session) {
  session.applyBlinds();
  const st = session.table.getState();
  session.preHandStacks = st.seats.map((s) => (s && s.empty !== true ? Number(s.stack) || 0 : null));
  session.preHandHeroStack = session.preHandStacks[0] || 0;
  session.heroFolded = false;
  session.table.startHand();
  await waitIdle(session);
}

/** Wait for the hand to finish presenting (handOver + idle), then cancel the auto next-hand timer. */
export async function waitHandDone(session, timeout = 5000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const st = session.table.getState();
    if (st.handOver && !session.pumping && session.q.length === 0) {
      clearTimeout(session.nextHandTimer);
      return true;
    }
    await wait(2);
  }
  return false;
}

export function lastInfo(session, key) {
  const row = (session.hud.info || []).find((r) => r && r.k === key);
  return row ? row.v : null;
}
