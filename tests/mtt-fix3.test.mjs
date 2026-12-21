// mtt-fix3.test.mjs — FIXRONDE F3 (second independent review of v1.2.0): blockers + major findings
//  1 sit-out deadlock (repro as a test)          2 LAN guests must never auto-show
//  3 split pot amounts (whole chips / cents)     4 action amounts (short call, PLO pot-limit "all-in")
//  5 field chip conservation + unique names      6 PLO8 public equity
//  7 polish (blinds exact, avg stack, My PKR chips, history, break overlay, ...)
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import {
  makeSession, dealHand, waitHandDone, wait, waitIdle, closeAllSessions,
  makeFakeWorld, makeFakeHud, installDomStubs,
} from './mtt-helpers.mjs';
import { loadEngineModules } from '../app/js/tableSession.js';
import { mulberry32 } from '../app/js/ui/lobbyData.js';
import { strToCard } from '../app/js/engine/cards.js';
import { fmtChipsShort, fmtSignedChips } from '../app/js/ui/widgets.js';
import { publicEquity } from '../app/js/ui/equity.js';
import { store, normalizeSettings, normalizeProfile } from '../app/js/store.js';
import { TableSession } from '../app/js/tableSession.js';

after(() => { closeAllSessions(); });

async function waitFor(fn, ms = 4000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return true; await wait(3); }
  return false;
}
function beginHand(session) {
  session.applyBlinds();
  const st = session.table.getState();
  session.preHandStacks = st.seats.map((s) => (s && s.empty !== true ? Number(s.stack) || 0 : null));
  session.preHandHeroStack = session.preHandStacks[0] || 0;
  session.heroFolded = false;
  session.table.startHand();
}
/** Scripted deck: `pops` are the card ids in the order the engine pops them (hole cards, then flop, turn, river). */
function deckRng(pops) {
  const used = new Set(pops);
  const rest = [];
  for (let c = 0; c < 52; c++) if (!used.has(c)) rest.push(c);
  const desired = rest.concat(pops.slice().reverse());
  const a = Array.from({ length: 52 }, (_, i) => i);
  const draws = [];
  for (let i = 51; i > 0; i--) {
    const p = a.indexOf(desired[i]);
    if (p < 0 || p > i) throw new Error('deckRng: impossible deck');
    draws.push([i, p]);
    const t = a[i]; a[i] = a[p]; a[p] = t;
  }
  let k = 0;
  const fb = mulberry32(0xC0FFEE);
  return () => { if (k >= draws.length) return fb(); const [i, j] = draws[k++]; return (j + 0.5) / (i + 1); };
}
const C = (s) => strToCard(s);
const okDecide = (st, legal) => (legal.canCheck ? { action: 'check' } : legal.canCall ? { action: 'call' } : { action: 'fold' });
const heroOk = (legal) => (legal.canCheck ? { action: 'check' } : legal.canCall ? { action: 'call' } : { action: 'fold' });
const allFold = () => ({ action: 'fold' });

// ═════════════════════════════════════════════════════════════════════════════
// 1. BLOCKER — sit-out deadlock (exact repro from the review §2)
// ═════════════════════════════════════════════════════════════════════════════
test('F3-1 sit-out repro: Sit out clicked during the blinds of hand 2 → hand 2 ends → "I\'m back" is available (visible state) and the next hand starts', async () => {
  const { session, hud } = await makeSession({ kind: 'mtt', seats: 5, entrants: 5, startStack: 5000, blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 300 }] });
  for (const s of [1, 2, 3, 4]) session.bots.get(s).bot.decide = okDecide;
  session.heroAuto = allFold; session.heroAutoDelay = 5;
  // hand 1: hero folds, hand ends
  await dealHand(session); await waitHandDone(session);
  assert.equal(session.handNo, 1);
  clearTimeout(session.nextHandTimer);
  // hand 2: during the blinds (hand running, street preflop) the hero clicks Sit out
  beginHand(session);
  assert.ok(await waitFor(() => session.handRunning() && session.table.getState().street === 'preflop'), 'hand 2 is being dealt');
  const betweenBefore = hud.between.length;
  session.setSitOut(true);
  assert.equal(session.sitOut, true);
  assert.equal(hud.sitOut, true, 'the persistent "I\'m back" control is switched on');
  assert.equal(hud.between.length, betweenBefore, 'no between panel is pushed over the running hand (action panel stays intact)');
  // hero folds when his turn comes (the clock would auto-fold, we fold right away)
  assert.ok(await waitFor(() => !!session.waitingHero, 3000), 'hero turn arrives');
  assert.ok(session.hud.calls.some((c) => c[0] === 'showAction'), 'the action panel was shown for the hero');
  assert.equal(session.heroAct('fold'), true);
  await waitHandDone(session, 6000);
  // the result of hand 2 is presented; when the presentation is over the between panel takes over
  // (waitHandDone cancels the auto timer, so fire the same step the timer would: startNextHand)
  assert.ok(hud.calls.some((c) => c[0] === 'showResult'), 'hand 2 result shown');
  session.startNextHand();
  await wait(80);
  const idxResult = hud.calls.map((c) => c[0]).lastIndexOf('showResult');
  const idxHide = hud.calls.map((c) => c[0]).lastIndexOf('hideResult');
  const idxBetween = hud.calls.map((c) => c[0]).lastIndexOf('showBetween');
  assert.ok(idxHide > idxResult, 'the result presentation is dismissed once it is over (startNextHand)');
  assert.ok(idxBetween > idxHide, 'the between panel ("I\'m back") is shown after the result is gone');
  assert.equal(hud.between.at(-1).sitOut, true, 'between panel is in the sitting-out state');
  assert.equal(hud.sitOut, true, '"I\'m back" control still available');
  assert.equal(session.handNo, 2, 'no new hand starts while sitting out');
  await wait(300);
  assert.equal(session.handNo, 2, 'still waiting for the hero to come back');
  // the hero clicks "I\'m back"
  session.setSitOut(false);
  assert.equal(hud.sitOut, false);
  assert.ok(await waitFor(() => session.handNo >= 3, 4000), 'the next hand starts after I\'m back');
  assert.equal(session.sitOut, false);
  assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
});

test('F3-1: the stale "Sit out" button is cleared the moment the next deal starts (hud.clearAction)', async () => {
  const { session, hud } = await makeSession({ kind: 'mtt', seats: 5, entrants: 5, startStack: 5000, blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 300 }] });
  for (const s of [1, 2, 3, 4]) session.bots.get(s).bot.decide = okDecide;
  session.heroAuto = allFold; session.heroAutoDelay = 5;
  await dealHand(session); await waitHandDone(session);
  clearTimeout(session.nextHandTimer);
  const clearedBefore = hud.actionCleared || 0;
  beginHand(session);
  assert.ok(await waitFor(() => (hud.actionCleared || 0) > clearedBefore, 2000), 'clearAction called at hand start');
  const names = hud.calls.map((c) => c[0]);
  assert.ok(names.lastIndexOf('clearAction') > names.lastIndexOf('hideResult'), 'result hidden, then the action slot is emptied');
  await waitIdle(session, 3000).catch(() => {});
  session.setSitOut(true);
  assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
});

test('F3-1b G1: a short all-in call never sweeps the uncalled raise into the pot — the pot is 230, not 1,130', async () => {
  const { session, world } = await makeSession({
    kind: 'mtt', seats: 5, entrants: 5, startStack: 100000, startStacks: [100, 100000, 100000, 100000, 100000],
    blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 300 }],
  });
  for (const s of [1, 2, 4]) session.bots.get(s).bot.decide = allFold;
  session.bots.get(3).bot.decide = (st, legal) => (legal.canRaise ? { action: 'raise', amount: 1000 } : { action: 'fold' });
  session.heroAuto = (legal) => (legal.canCall ? { action: 'call' } : { action: 'fold' }); session.heroAutoDelay = 5;
  const pots = [];
  const orig = session.handlers.street;
  session.handlers.street = async (p, s, pr) => { const r = await orig(p, s, pr); pots.push(world.potAmount); return r; };
  await dealHand(session); await waitHandDone(session);
  // raise to 1,000 + short call 100 + blinds 10 + 20 = committed 1,130; the engine refunds 900 → pot 230
  assert.equal(pots[0], 230, `world pot right after the flop street is ${pots[0]} (the uncalled 900 must not be collected)`);
  assert.equal(session.lastWinInfo.amount, 230);
  assert.equal(session.lastRefund, 0, 'the refund happened at street close, not at hand end');
  assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
});

// ═════════════════════════════════════════════════════════════════════════════
// 2. BLOCKER — LAN guests never show automatically
// ═════════════════════════════════════════════════════════════════════════════
async function makeLanSession({ guests = 2, bots = 0, seed = 4242, startStack = 5000 } = {}) {
  installDomStubs();
  const eng = await loadEngineModules();
  const seats = 1 + guests + bots;
  const sent = [];
  const clients = [];
  for (let i = 1; i <= guests; i++) clients.push({ clientId: 'c' + i, seat: i, name: 'Guest' + String.fromCharCode(64 + i), flag: 'gb', avatar: null });
  const engineSeats = new Array(seats).fill(null);
  engineSeats[0] = { name: 'Host', stack: startStack, isHero: true, avatar: null, flag: 'gb' };
  for (const c of clients) engineSeats[c.seat] = { name: c.name, stack: startStack, avatar: null, flag: c.flag };
  const botMap = new Map();
  for (let i = 1 + guests; i < seats; i++) {
    const persona = (eng.BOTS || [])[(i * 5 + 1) % (eng.BOTS || [{ name: 'Bot' }]).length];
    const nm = String(persona.name || 'Bot') + i;
    engineSeats[i] = { name: nm, stack: startStack, avatar: null, flag: persona.flag || 'gb', botId: i };
    let bot = null;
    try { bot = new eng.Bot(persona, nm, mulberry32(seed + i)); } catch (e) { bot = null; }
    if (bot) bot.decide = () => ({ action: 'fold' });
    botMap.set(i, { bot, persona, name: nm, flag: persona.flag || 'gb', avatar: null, botId: i });
  }
  const table = new eng.PokerTable({ variant: 'NLHE', seats: engineSeats, blinds: { sb: 10, bb: 20 }, ante: 0, maxSeats: seats, rng: mulberry32(seed + 2024) });
  const world = makeFakeWorld();
  store.world = world; store.worldAvailable = true;
  store.settings = normalizeSettings({});
  store.profile = normalizeProfile({ name: 'Host', flag: 'gb', bankroll: 100000 });
  store.info = { seed };
  store.session = null;
  const lanHost = { clients: clients.map((c) => ({ ...c })), fillBots: false, send: (id, obj) => sent.push([id, obj]), broadcast: (obj) => sent.push(['*', obj]), stop: () => {} };
  const session = new TableSession({
    kind: 'lan', variant: 'NLHE', maxSeats: seats, room: 'apartment', tableName: 'LAN test', variantName: "No Limit Hold'em", stakesLabel: '$0.10/$0.20',
    blinds: { sb: 10, bb: 20 }, ante: 0, hph: 72, roomLabel: 'Apartment', table, botMap, seatFlags: engineSeats.map((s) => (s ? s.flag : 'gb')), seatNames: engineSeats.map((s) => (s ? s.name : '')),
    sng: null, mtt: null, sngEntry: null, mttEntry: null, startStack, buyIn: 0, seed,
    rngBot: mulberry32((seed ^ 0xb07b07) >>> 0), rngPace: mulberry32((seed ^ 0x9ace01) >>> 0), rngSocial: mulberry32((seed ^ 0x50c1a1) >>> 0),
    mttRemaining: 0, single: false, botSkill: 'standard', seatVoices: new Map(), lanHost,
  });
  session.hud.destroy = () => {};
  session.hud = makeFakeHud();
  session.setFastForward(0.02, 2);
  session.botThinkScale = 0;
  store.session = session;
  return { session, sent, world, hud: session.hud, eng };
}

test('F3-2 LAN privacy: two human guests, zero bots, fold to the BB → the host never sees the guest\'s cards and no reveal is sent', async () => {
  const { session, sent, world, hud } = await makeLanSession({ guests: 2, bots: 0 });
  session.heroAuto = allFold; session.heroAutoDelay = 5;
  session.rngSocial = () => 0.01;                       // would have been < 30% → the old code showed here
  beginHand(session);
  // guest at seat 1 (SB) folds via the remote transport; BB (seat 2) wins
  assert.ok(await waitFor(() => session.remoteWait && session.remoteWait.seat === 1, 3000), 'guest seat 1 is asked');
  session.resolveRemote('fold');
  await waitHandDone(session, 6000);
  const guestCards = (session.botHoles.get(2) || []).slice();
  assert.equal(guestCards.length, 2, 'the host (dealer) knows the guest\'s cards internally');
  const m = session.lastResult;
  assert.ok(m, 'result model exists');
  assert.equal((m.winCards || []).length, 0, 'no cards in the result presentation');
  for (const r of hud.results) assert.ok(!(r.winCards && r.winCards.length), 'no result ever carries the guest\'s cards');
  assert.ok(m.lines.some((l) => /GuestB doesn't show/.test(l.text)), `lines: ${JSON.stringify(m.lines.map((l) => l.text))}`);
  assert.ok(!m.lines.some((l) => /GuestB shows/.test(l.text)));
  assert.equal(world.revealCalls.length, 0, 'world.revealHole not called for the guest');
  const reveals = sent.filter(([, o]) => o && o.t === 'ev' && o.e === 'reveal');
  assert.equal(reveals.length, 0, `no reveal event sent to any client: ${JSON.stringify(reveals)}`);
  // no message at all on the wire carries the guest's hole cards
  const leak = sent.filter(([to, o]) => !(o && o.t === 'ev' && o.e === 'hole' && o.p && o.p.seat === 2 && to === 'c2') && JSON.stringify(o).includes(`"cards":[${guestCards[0]},${guestCards[1]}]`));
  assert.equal(leak.length, 0, `guest hole cards leaked on the LAN wire: ${JSON.stringify(leak).slice(0, 300)}`);
  const own = sent.filter(([to, o]) => o && o.t === 'ev' && o.e === 'hole' && o.p && o.p.seat === 2);
  assert.equal(own.length, 1, 'the guest only gets its own hole cards once');
  assert.equal(own[0][0], 'c2', 'and only to its own client');
  assert.ok(!hud.chat.some((c) => /GuestB shows/.test(c.text)), 'chat: no "shows" with cards');
  assert.ok(hud.chat.some((c) => /GuestB doesn't show/.test(c.text)), 'chat: "doesn\'t show"');
  assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
});

test('F3-2 LAN privacy: a bot winner may still show (its own cards only) — a guest\'s cards never appear', async () => {
  const { session, sent, world, hud } = await makeLanSession({ guests: 1, bots: 1 });
  session.heroAuto = allFold; session.heroAutoDelay = 5;
  session.rngSocial = () => 0.01;                       // bot shows
  beginHand(session);
  assert.ok(await waitFor(() => session.remoteWait && session.remoteWait.seat === 1, 3000), 'guest seat 1 is asked');
  session.resolveRemote('fold');
  await waitHandDone(session, 6000);
  const guestCards = (session.botHoles.get(1) || []).slice();
  const botSeat = 2;
  assert.equal(session.isBotSeat(1), false, 'seat 1 is a human guest');
  assert.equal(session.isBotSeat(botSeat), true, 'seat 2 is an AI bot');
  const reveals = sent.filter(([, o]) => o && o.t === 'ev' && o.e === 'reveal');
  assert.equal(reveals.length, 1, 'one reveal for the bot');
  assert.deepEqual(reveals[0][1].p.seats.map((x) => x.seat), [botSeat], 'only the bot seat is revealed');
  assert.ok(world.revealCalls.every((c) => c.seat === botSeat), 'world reveals only the bot');
  const leakB = sent.filter(([to, o]) => !(o && o.t === 'ev' && o.e === 'hole' && o.p && o.p.seat === 1 && to === 'c1') && JSON.stringify(o).includes(`[${guestCards[0]},${guestCards[1]}]`));
  assert.equal(leakB.length, 0, 'the guest\'s hole cards never go on the wire beyond its own hole message');
  assert.ok(hud.chat.some((c) => /shows/.test(c.text)) && !hud.chat.some((c) => /GuestA shows/.test(c.text)));
  assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
});

// ═════════════════════════════════════════════════════════════════════════════
// 3. Split pot amounts — exact engine payouts
// ═════════════════════════════════════════════════════════════════════════════
test('F3-3 engine: odd chips are split in whole chips (tournament) or cents (cash) and always add up to the pot', async () => {
  const eng = await loadEngineModules();
  const t = new eng.PokerTable({ variant: 'NLHE', maxSeats: 3, blinds: { sb: 25, bb: 50 }, chipStep: 1 });
  const d3 = [...t._distribute(125, [0, 1, 2])].map(([, v]) => v);
  assert.deepEqual(d3, [42, 42, 41], '125 / 3 = 42 + 42 + 41 (no 63 + 63 double rounding)');
  assert.equal(d3.reduce((a, b) => a + b, 0), 125);
  const d2 = [...t._distribute(125, [0, 1])].map(([, v]) => v);
  assert.deepEqual(d2, [63, 62]);
  assert.equal(d2.reduce((a, b) => a + b, 0), 125);
  for (const [amt, n] of [[150, 4], [7, 3], [1001, 6], [3, 2]]) {
    const arr = new Array(n).fill(0).map((_, i) => i);
    const out = [...t._distribute(amt, arr)].map(([, v]) => v);
    assert.equal(out.reduce((a, b) => a + b, 0), amt, `${amt}/${n} sums to the pot`);
    assert.ok(Math.max(...out) - Math.min(...out) <= 1, `${amt}/${n} differs by at most one chip`);
    assert.ok(out.every((v) => Number.isInteger(v)), 'whole chips only');
  }
  const c = new eng.PokerTable({ variant: 'NLHE', maxSeats: 2, blinds: { sb: 0.05, bb: 0.1 }, chipStep: 0.01 });
  const c2 = [...c._distribute(0.25, [0, 1])].map(([, v]) => v);
  assert.deepEqual(c2, [0.13, 0.12], '$0.25 = $0.13 + $0.12');
  assert.equal(Math.round(c2.reduce((a, b) => a + b, 0) * 100), 25);
});

test('F3-3 session: split pot of 125 (SB folded) → the result shows 63 / 62 (whole chips, exact engine amounts) and the stacks add up to 15,000', async () => {
  const { session, hud } = await makeSession({
    kind: 'mtt', seats: 3, entrants: 3, startStack: 5000, blindSchedule: [{ level: 1, sb: 25, bb: 50, ante: 0, secs: 300 }],
  });
  session.bots.get(1).bot.decide = allFold;          // SB folds (25 dead)
  session.bots.get(2).bot.decide = okDecide;         // BB checks down
  session.heroAuto = heroOk; session.heroAutoDelay = 5;   // hero (button) calls 50
  // deal order left of button = 1, 2, 0; a royal-flush board → the board plays → hero and BB tie
  const pops = [C('2c'), C('3c'), C('4c'), C('5d'), C('6d'), C('7d'), C('Ts'), C('Js'), C('Qs'), C('Ks'), C('As')];
  session.table.rng = deckRng(pops);
  await dealHand(session);
  await waitHandDone(session);
  const m = session.lastResult;
  assert.match(m.title, /^You win 62 \(split\)$/, `title: ${m.title}`);
  const potLines = m.lines.filter((l) => l.cls === 'pot').map((l) => l.text);
  assert.equal(potLines[0], 'from the main pot');
  const mm = /^(.+) wins ([\d,]+) from the main pot$/.exec(potLines[1] || '');
  assert.ok(mm, `other winner line: ${JSON.stringify(potLines)}`);
  assert.equal(Number(mm[2].replace(/,/g, '')), 63, 'the other winner gets the odd chip (63, left of the button)');
  assert.equal(62 + Number(mm[2].replace(/,/g, '')), 125, 'the two lines add up to the 125 pot — never 63 + 63');
  assert.deepEqual((m.pots[0].winners || []).map((w) => w.amount).sort((x, y) => y - x), [63, 62]);
  const stacks = session.table.getState().seats.map((s) => s.stack);
  assert.equal(stacks.reduce((x, y) => x + y, 0), 15000, `end stacks add up to 15,000 (${stacks.join(', ')})`);
  assert.deepEqual(stacks.map((x) => Math.round(x)).sort((x, y) => x - y), [4975, 5012, 5013]);
  assert.deepEqual(session.lastWinInfo.amounts.slice().sort((x, y) => y - x), [63, 62]);
  const rows = hud.players.map((p) => p.stack);
  assert.equal(rows.reduce((x, y) => x + y, 0), 15000, 'the player list shows the same exact stacks');
  assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
});

test('F3-3 result panel: cash split $0.25 → "$0.13" and "$0.12" (exact engine payouts, not pot / n twice)', async () => {
  const { session } = await makeSession({ kind: 'cash', seats: 3, startStack: 10, blinds: { sb: 0.05, bb: 0.10 } });
  session.state = { seats: [0, 1, 2].map((i) => ({ index: i, name: i === 0 ? 'Hero' : 'P' + i, stack: 10, bet: 0 })) };
  session.board = [C('Ts'), C('Js'), C('Qs'), C('Ks'), C('As')];
  session.showdownPots = [{ amount: 0.25, winners: [0, 1], hi: { winners: [0, 1], amounts: [0.13, 0.12], name: 'Straight Flush, Ace high', cards: [] }, lo: null, payouts: [{ seat: 0, amount: 0.13 }, { seat: 1, amount: 0.12 }] }];
  session.reveals = [{ seat: 0, cards: [C('2c'), C('3c')], handName: 'Straight Flush, Ace high', handCards: [C('Ts'), C('Js'), C('Qs'), C('Ks'), C('As')] }];
  const m = session.buildResultModel({ winners: [{ seat: 0, amount: 0.13 }, { seat: 1, amount: 0.12 }], winSeats: [0, 1], totalWin: 0.25, heroPotWon: 0.13, wentToShowdown: true, heroWon: true, heroFolded: false, heroHandName: 'Straight Flush, Ace high', p: {} });
  assert.equal(m.title, 'You win $0.13 (split)');
  const potLines = m.lines.filter((l) => l.cls === 'pot').map((l) => l.text);
  assert.deepEqual(potLines, ['from the main pot', 'P1 wins $0.12 from the main pot'], 'panel uses 0.13 / 0.12, never 0.13 / 0.13');
  assert.deepEqual(m.pots[0].winners.map((w) => [w.seat, w.amount]), [[0, 0.13], [1, 0.12]]);
});

// ═════════════════════════════════════════════════════════════════════════════
// 4. Action amounts
// ═════════════════════════════════════════════════════════════════════════════
test('F3-4 short all-in call: 100 chips against a raise to 1,000 → the call amount is 100 (not 1,000) and Call X uses the real call', async () => {
  const { session } = await makeSession({
    kind: 'mtt', seats: 5, entrants: 5, startStack: 100000,
    startStacks: [100, 100000, 100000, 100000, 100000],
    blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 300 }],
  });
  for (const s of [1, 2, 4]) session.bots.get(s).bot.decide = allFold;
  session.bots.get(3).bot.decide = (st, legal) => (legal.canRaise ? { action: 'raise', amount: 1000 } : { action: 'fold' });
  session.heroAuto = null;
  // preselect "call 100" while seat 3 is acting
  const orig = session.handlers.turn;
  let armed = false, seenDue = null, seenCall = null;
  session.handlers.turn = async (p, s, pr) => {
    if (!armed && p.seat === 3) { armed = true; session.setPreAction({ kind: 'call', amount: 100 }); }
    if (p.seat === 0) { seenDue = Number(p.legal && p.legal.callAmount); seenCall = session.heroCallAmount(); }
    return orig(p, s, pr);
  };
  beginHand(session);
  assert.ok(await waitFor(() => !!session.lastPreExec, 3000), 'preselection executed');
  assert.equal(seenDue, 1000, 'the engine asks 1,000 for the call');
  assert.equal(seenCall, 100, 'the hero can only call 100 (all-in) — that is the actionable amount');
  assert.deepEqual([session.lastPreExec.kind, session.lastPreExec.action], ['call', 'call'], 'Call 100 within the cap → call (not fold)');
  assert.equal(session.table.getState().seats[0].allIn, true);
  assert.equal(session.table.getState().seats[0].bet, 100, '100 chips went in, not 1,000');
  session.closed = true; clearTimeout(session.nextHandTimer); session.stopHeroTimer();
});

test('F3-4 PLO pot-limit: 3,000 chips with blinds 10/20 → the pot-limit max raise is 70, far below the stack (not an all-in)', async () => {
  const { session } = await makeSession({ kind: 'mtt', seats: 5, entrants: 5, startStack: 3000, variant: 'PLO', blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 300 }] });
  for (const s of [1, 2, 3, 4]) session.bots.get(s).bot.decide = allFold;
  session.heroAuto = (legal) => (legal.canRaise ? { action: 'raise', amount: legal.maxRaiseTo } : { action: 'fold' });
  session.heroAutoDelay = 5;
  let legal = null;
  const orig = session.handlers.turn;
  session.handlers.turn = async (p, s, pr) => { if (p.seat === 0) legal = p.legal; return orig(p, s, pr); };
  await dealHand(session); await waitHandDone(session);
  assert.ok(legal, 'hero turn happened');
  const hero = session.table.getState().seats[0];
  assert.equal(legal.maxRaiseTo, 70, 'pot-limit maximum raise-to is 70');
  const allInMax = (legal.maxRaiseTo >= session.preHandHeroStack) || false;
  assert.equal(allInMax, false, 'raising the pot-limit max does not put the hero all-in (3,000 chips behind)');
  assert.ok(hero.stack > 70, 'hero keeps chips behind');
  assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
});

test('F3-4 G15: no preselection row while the hero is all-in / has no chips behind (preInfo.canPre)', async () => {
  const { session } = await makeSession({
    kind: 'mtt', seats: 5, entrants: 5, startStack: 100000, startStacks: [1000, 1000, 100000, 100000, 100000],
    blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 300 }],
  });
  session.bots.get(1).bot.decide = (st, legal) => (legal.canRaise ? { action: 'raise', amount: legal.maxRaiseTo } : { action: 'fold' });
  for (const s of [2, 3, 4]) session.bots.get(s).bot.decide = allFold;
  session.heroAuto = (legal) => (legal.canCall ? { action: 'call' } : { action: 'fold' });
  session.heroAutoDelay = 5;
  let canPreDuringRunout = null;
  const origStreet = session.handlers.street;
  session.handlers.street = async (p, s, pr) => { if (canPreDuringRunout == null) canPreDuringRunout = session.preInfo().canPre; return origStreet(p, s, pr); };
  await dealHand(session); await waitHandDone(session);
  assert.equal(canPreDuringRunout, false, 'hero all-in during the run-out → cannot preselect');
  assert.equal(session.preInfo().canPre, false, 'hand over → cannot preselect');
  assert.equal(session.preInfo().callAmount, 0);
  assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
});

// ═════════════════════════════════════════════════════════════════════════════
// 5. Field: chip conservation + unique identities
// ═════════════════════════════════════════════════════════════════════════════
test('F3-5 MttField: outsider busts keep their chips in the field; refills take their stack from the outsider pool', async () => {
  const eng = await loadEngineModules();
  const FK = eng.MttField;
  const f = new FK({ entrants: 16, seats: 6, startStack: 3000, prizeFor: () => 0 });
  f.initLocal([0, 1, 2, 3, 4, 5].map((i) => ({ name: 'L' + i, stack: 3000 })));
  const localSum = () => [...f.local.values()].reduce((a, r) => a + (r.alive ? r.stack : 0), 0);
  const total = () => localSum() + f.totalChips();
  assert.equal(f.outsiders, 10);
  assert.equal(f.totalChips(), 30000);
  assert.equal(total(), 48000, 'start: 16 × 3,000');
  // an outsider busts: their chips stay with the remaining outsiders (pool unchanged), survivors drop by one
  const e1 = f.outsideEliminate(1, () => 'OutA');
  assert.equal(e1.length, 1); assert.equal(f.outsiders, 9);
  assert.equal(f.totalChips(), 30000, 'the busted outsider\'s stack stays in the field');
  assert.equal(total(), 48000);
  f.outsideEliminate(3, () => 'OutB');
  assert.equal(f.outsiders, 6); assert.equal(total(), 48000, '4 external busts lose no chips');
  // a local busts (chips go to the other locals) and is replaced by an outsider with the starting stack
  f.settleHand({ stacks: [0, 6000, 3000, 3000, 3000, 3000], preStacks: [3000, 3000, 3000, 3000, 3000, 3000] });
  assert.equal(localSum(), 18000); assert.equal(total(), 48000);
  assert.equal(f.refill(0, { name: 'OutC', stack: 3000 }), true);
  assert.equal(f.outsiders, 5); assert.equal(f.totalChips(), 27000, 'the refilled outsider takes 3,000 out of the outsider pool');
  assert.equal(localSum(), 21000);
  assert.equal(total(), 48000);
  assert.equal(f.totalRemaining(), 11, '6 locals + 5 outsiders');
});

test('F3-5 session: external busts lose no chips, avg stack = total chips / remaining, names and places are unique', async () => {
  const { session, hud } = await makeSession({
    kind: 'mtt', seats: 6, entrants: 16, startStack: 3000,
    blindSchedule: [{ level: 1, sb: 25, bb: 50, ante: 0, secs: 300 }],
  });
  session.botThinkScale = 0;
  // deterministic mixed play (no Math.random): some bots raise now and then so chips move between seats
  for (const s of [1, 2, 3, 4, 5]) session.bots.get(s).bot.decide = (st, legal) => ((legal.canRaise && ((session.handNo * 7 + s * 3) % 5 < 2) && legal.minRaiseTo <= 400) ? { action: 'raise', amount: legal.minRaiseTo } : okDecide(st, legal));
  session.heroAuto = () => ({ action: 'fold' });     // the hero sits the hands out; the bots play for the chips
  session.heroAutoDelay = 5;
  let hands = 0;
  const checkInv = (tag) => {
    const fm = session.mttFieldModel;
    const st = session.table.getState();
    const live = (st.seats || []).filter((s) => s && s.empty !== true && !s.out && s.status !== 'out');
    const sum = live.reduce((a, s) => a + (Number(s.stack) || 0), 0) + (Number(st.pot) || 0);
    const tot = sum + fm.totalChips();
    const remaining = fm.totalRemaining();
    assert.ok(Math.abs(tot - 48000) < 0.01, `${tag}: total chips ${tot} != 48,000 (local ${sum} + outsiders ${fm.totalChips()})`);
    const avg = session.avgStack();
    assert.ok(Math.abs(avg - 48000 / remaining) < 0.01, `${tag}: avg stack ${avg} != ${48000 / remaining}`);
    return { remaining, avg };
  };
  while (hands < 14 && !session.finished && !session.closed) {
    await dealHand(session);
    await waitHandDone(session);
    hands += 1;
    if (session.finished) break;
    if (hands >= 3) checkInv('after hand ' + hands);
  }
  assert.ok(hands >= 6, 'played several hands');
  const elims = session.mttElims.slice();
  assert.ok(elims.length >= 4, `eliminations happened (${elims.length})`);
  const places = elims.map((e) => e.place);
  assert.equal(new Set(places).size, places.length, `every place is given once: ${JSON.stringify(places)}`);
  assert.deepEqual(places.slice().sort((a, b) => b - a), Array.from({ length: places.length }, (_, i) => 16 - i).sort((a, b) => b - a).slice(0, places.length).sort((a, b) => b - a), 'places count down from 16 without gaps');
  const names = elims.map((e) => e.name);
  assert.equal(new Set(names).size, names.length, `no name finishes twice: ${JSON.stringify(names)}`);
  // a name in the field is never shared by a refill / local seat
  const localNames = [...session.mttFieldModel.local.values()].filter((r) => r.alive).map((r) => r.name);
  for (const n of names) assert.ok(!localNames.includes(n), `eliminated name ${n} is still at the table`);
  // the average shown in TABLE INFO equals the invariant average
  const avgRow = (hud.info || []).find((r) => r.k === 'Avg. Stack');
  if (avgRow) assert.ok(Math.abs(Number(String(avgRow.v).replace(/,/g, '')) - 48000 / session.mttFieldModel.totalRemaining()) <= 1, `info Avg. Stack ${avgRow.v}`);
  session.closed = true; clearTimeout(session.nextHandTimer); session.stopHeroTimer();
});

test('F3-5b whole chips: a bot\'s fractional raise is rounded to whole chips (no cents leak into tournament stacks)', async () => {
  const { session } = await makeSession({
    kind: 'mtt', seats: 5, entrants: 5, startStack: 3000,
    blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 300 }],
  });
  session.bots.get(3).bot.decide = (st, legal) => (legal.canRaise ? { action: 'raise', amount: 69.63 } : okDecide(st, legal));
  for (const s of [1, 2, 4]) session.bots.get(s).bot.decide = okDecide;
  session.heroAuto = heroOk; session.heroAutoDelay = 5;
  let acted = null;
  const orig = session.handlers.acted;
  session.handlers.acted = async (p, s, pr) => { if (p.seat === 3 && p.action === 'raise') acted = { amount: p.amount, toAmount: p.toAmount }; return orig(p, s, pr); };
  await dealHand(session);
  await waitHandDone(session);
  assert.ok(acted, 'the bot raise happened');
  assert.equal(acted.toAmount, 70, 'raise rounded to whole chips (69.63 → 70)');
  const st = session.table.getState();
  const stacks = st.seats.map((x) => x && x.stack);
  assert.ok(stacks.every((x) => x == null || Number.isInteger(x)), `stacks are whole chips: ${stacks.join(', ')}`);
  assert.equal(stacks.reduce((a, x) => a + (Number(x) || 0), 0), 15000, 'chips conserved (15,000)');
  // hero raise from the HUD is rounded too
  assert.equal(session.roundChipAmount(123.45), 123);
  session.closed = true; clearTimeout(session.nextHandTimer); session.stopHeroTimer();
});

test('F3-5b refill: a refilling outsider brings the pooled stack of the remaining outsiders (pool ends at 0 on the final table)', async () => {
  const eng = await loadEngineModules();
  const f = new eng.MttField({ entrants: 16, seats: 10, startStack: 3000, prizeFor: () => 0 });
  f.initLocal(Array.from({ length: 10 }, (_, i) => ({ name: 'L' + i, stack: 3000 })));
  assert.equal(f.outsiders, 6); assert.equal(f.totalChips(), 18000);
  // 4 external busts: their chips stay with the 2 remaining outsiders → 9,000 each
  f.outsideEliminate(4, (i) => 'O' + i);
  assert.equal(f.outsiders, 2); assert.equal(f.totalChips(), 18000);
  // two locals bust (their chips went to the other locals); each seat is refilled by an outsider who brings
  // their real pooled stack (18,000 / 2 = 9,000)
  const stacks = [0, 0, 3000, 3000, 3000, 3000, 3000, 3000, 6000, 6000];
  f.settleHand({ stacks, preStacks: stacks.map((x) => x || 3000) });
  const local0 = [...f.local.values()].reduce((a, r) => a + (r.alive ? r.stack : 0), 0);
  assert.equal(local0, 30000, 'the locals still hold 30,000');
  assert.equal(local0 + f.totalChips(), 48000);
  let pool = f.totalChips(), outs = f.outsiders;
  const take = () => (outs <= 1 ? pool : Math.round(pool / Math.max(1, outs)));
  const s1 = take(); assert.equal(s1, 9000); assert.equal(f.refill(0, { name: 'Oa', stack: s1 }), true);
  pool = f.totalChips(); outs = f.outsiders;
  assert.equal(outs, 1); assert.equal(pool, 9000);
  const s2 = take(); assert.equal(s2, 9000); assert.equal(f.refill(1, { name: 'Ob', stack: s2 }), true);
  assert.equal(f.outsiders, 0); assert.equal(f.totalChips(), 0, 'no chips stranded in the outsider pool once the field is at the table');
  const local = [...f.local.values()].reduce((a, r) => a + (r.alive ? r.stack : 0), 0);
  assert.equal(local, 48000, 'all 48,000 chips are on the table (8×3,000 + 2×9,000 + the 6,000 wins)');
});

// ═════════════════════════════════════════════════════════════════════════════
// 6. PLO8 public equity
// ═════════════════════════════════════════════════════════════════════════════
test('F3-6 PLO8: board 3c 4d 5h Qs Kh, As2dQhQc vs 6s7sKdKc → both halves shared, 50 / 50 (not 100% for player 2)', () => {
  const h1 = ['As', '2d', 'Qh', 'Qc'].map(C), h2 = ['6s', '7s', 'Kd', 'Kc'].map(C);
  const board = ['3c', '4d', '5h', 'Qs', 'Kh'].map(C);
  const r = publicEquity({ variant: 'PLO8', hands: [{ seat: 0, cards: h1 }, { seat: 1, cards: h2 }], board });
  assert.equal(r.exact, true);
  assert.equal(r.runouts, 1);
  const h = Object.fromEntries(r.hands.map((x) => [x.seat, x]));
  assert.equal(h[0].winPct, 0);
  assert.equal(h[1].winPct, 0, 'nobody wins outright: high (two pair, aces/kings... board) and low are shared');
  assert.equal(h[0].tiePct, 100); assert.equal(h[1].tiePct, 100);
  assert.equal(h[0].equityPct, 50); assert.equal(h[1].equityPct, 50);
  // and an outright scoop still exists: A2345 vs KQJT on the same board family
  const h3 = ['As', '2d', 'Qh', 'Qc'].map(C), h4 = ['Ts', 'Js', 'Kd', 'Kc'].map(C);
  // board 3c 4d 7h 9s Kh: A-2 + 3,4,7 = 7-4-3-2-A low (no straight); Kd Kc + Kh = three kings (high)
  const b2 = ['3c', '4d', '7h', '9s', 'Kh'].map(C);
  const r2 = publicEquity({ variant: 'PLO8', hands: [{ seat: 0, cards: h3 }, { seat: 1, cards: h4 }], board: b2 });
  const g = Object.fromEntries(r2.hands.map((x) => [x.seat, x]));
  assert.equal(g[0].winPct, 0, 'player 1 wins only half (low)');
  assert.equal(g[1].winPct, 0, 'player 2 wins only half (high)');
  assert.equal(g[0].equityPct + g[1].equityPct, 100);
  assert.ok(g[0].equityPct >= 49 && g[0].equityPct <= 51, `wheel low is half the pot (~50%): ${g[0].equityPct}`);
});

// ═════════════════════════════════════════════════════════════════════════════
// 7. Polish
// ═════════════════════════════════════════════════════════════════════════════
test('F3-7 blinds: 1,250 is shown as 1.25K (not 1.3K) and table info keeps the exact blinds row', async () => {
  assert.equal(fmtChipsShort(1250), '1.25K');
  assert.equal(fmtChipsShort(2500), '2.5K');
  assert.equal(fmtChipsShort(12500), '12.5K');
  assert.equal(fmtChipsShort(10250), '10.25K');
  assert.equal(fmtChipsShort(1000), '1K');
  assert.equal(fmtChipsShort(750), '750');
  assert.equal(fmtChipsShort(125000), '125K');
  const { session, hud } = await makeSession({ kind: 'mtt', seats: 5, entrants: 5, startStack: 100000, blindSchedule: [{ level: 1, sb: 1250, bb: 2500, ante: 250, secs: 300 }] });
  session.refreshMttInfo(true);
  const row = (hud.info || []).find((r) => r.k === 'Blinds');
  assert.ok(row, 'blinds row present');
  assert.equal(row.v, '1.25K / 2.5K (+250)', 'exact, no 1.3K');
  assert.ok(!(hud.headers || []).some(([t]) => /1\.3K/.test(t)), 'header never says 1.3K');
});

test('F3-7 My PKR: a tournament hand is recorded in chips (no $, no fractions); cash stays dollars', async () => {
  const { session } = await makeSession({ kind: 'mtt', seats: 5, entrants: 5, startStack: 5000, blindSchedule: [{ level: 1, sb: 50, bb: 100, ante: 0, secs: 300 }] });
  for (const s of [1, 2, 3, 4]) session.bots.get(s).bot.decide = okDecide;
  session.heroAuto = heroOk; session.heroAutoDelay = 5;
  let entry = null;
  const origAppend = session.table && null;
  await dealHand(session); await waitHandDone(session);
  // the session hands entries to appendHand via store's appendHand; capture via the last store.hands entry
  const hands = (store.hands || []);
  entry = hands[hands.length - 1];
  assert.ok(entry, 'a hand entry was recorded');
  assert.equal(entry.mode, 'chips', 'tournament hand entry flagged as chips');
  assert.ok(!String(entry.stakes).includes('$'), `stakes without $: ${entry.stakes}`);
  assert.ok(!String(entry.summary).includes('$'), `summary without $: ${entry.summary}`);
  assert.ok(Number.isInteger(entry.heroDelta), `delta in whole chips: ${entry.heroDelta}`);
  assert.equal(fmtSignedChips(entry.heroDelta), entry.heroDelta > 0 ? '+' + entry.heroDelta.toLocaleString('en-US') : (entry.heroDelta < 0 ? '-' + Math.abs(entry.heroDelta).toLocaleString('en-US') : '0'));
  const stats = store.profile.stats || {};
  assert.ok((stats.biggestPotChips || 0) >= 0, 'tournament biggest pot kept in chips');
  assert.ok(!(stats.biggestPot > 0), 'tournament pot never lands in the cash biggest pot');
});

test('F3-7 Actions tab: the complete betting history is in the hand-history log (blinds + every action + board + result)', async () => {
  const { session, hud } = await makeSession({ kind: 'mtt', seats: 5, entrants: 5, startStack: 5000, blindSchedule: [{ level: 1, sb: 50, bb: 100, ante: 0, secs: 300 }] });
  for (const s of [1, 2, 3, 4]) session.bots.get(s).bot.decide = okDecide;
  session.heroAuto = heroOk; session.heroAutoDelay = 5;
  await dealHand(session); await waitHandDone(session);
  const hist = hud.history.join('\n');
  assert.match(hist, /posts small blind 50/, 'SB post in the history');
  assert.match(hist, /posts big blind 100/, 'BB post');
  assert.match(hist, /<b>FLOP<\/b>/, 'board line');
  assert.ok((hist.match(/checks/g) || []).length >= 4, 'every check is logged');
  assert.match(hist, /<b>You win|wins [\d,]+/, 'result line');
  // actions logged in order: blinds before actions before flop before result
  const iBlind = hist.indexOf('posts small blind');
  const iAct = hist.indexOf('checks');
  const iFlop = hist.indexOf('<b>FLOP</b>');
  assert.ok(iBlind < iAct && iAct < iFlop, 'chronological order');
});

test('F3-7 result model: unused cards are dimmed (own + board), winning cards keep the gold ring', async () => {
  // verified structurally on the model here + visually in the harness (mttui G); the HUD adds .dim to non-winning cards
  const { session } = await makeSession({ kind: 'mtt', seats: 5, entrants: 5, startStack: 5000 });
  session.board = [C('2c'), C('3d'), C('4h'), C('5s'), C('Kc')];
  session.heroCards = [C('6c'), C('7c')];
  session.reveals = [{ seat: 0, cards: session.heroCards.slice(), handName: 'Straight, Seven high', handCards: [C('3d'), C('4h'), C('5s'), C('6c'), C('7c')] }];
  session.showdownPots = [{ amount: 100, winners: [0], payouts: [{ seat: 0, amount: 100 }], hi: { winners: [0], amounts: [100], name: 'Straight, Seven high', cards: [C('3d'), C('4h'), C('5s'), C('6c'), C('7c')] }, lo: null }];
  const m = session.buildResultModel({ winners: [{ seat: 0, amount: 100 }], winSeats: [0], totalWin: 100, heroPotWon: 100, wentToShowdown: true, heroWon: true, heroFolded: false, heroHandName: 'Straight, Seven high', p: {} });
  assert.equal(m.winCards.length, 5);
  assert.deepEqual(m.winBoard, [C('3d'), C('4h'), C('5s')], 'only the three board cards of the winning five are highlighted');
  assert.equal(m.board.filter((c) => !m.winBoard.includes(c)).length, 2, 'two board cards unused (dimmed by the HUD)');
  assert.equal(m.hero.cards.filter((c) => !m.winCards.includes(c)).length, 0, 'both hole cards used');
});

test('F3-7 hand history lines never inject HTML from a player name', async () => {
  const { session, hud } = await makeSession({ kind: 'mtt', seats: 5, entrants: 5, startStack: 5000, blindSchedule: [{ level: 1, sb: 50, bb: 100, ante: 0, secs: 300 }] });
  session.seatNames[1] = '<img src=x onerror=1>'; session.table.seats[1].name = '<img src=x onerror=1>';
  for (const s of [1, 2, 3, 4]) session.bots.get(s).bot.decide = okDecide;
  session.heroAuto = heroOk; session.heroAutoDelay = 5;
  await dealHand(session); await waitHandDone(session);
  const hist = hud.history.join('\n');
  assert.ok(!/<img/.test(hist), 'no raw <img> tag in the history HTML');
  assert.ok(hist.includes('&lt;img'), 'name is escaped');
});

// ═════════════════════════════════════════════════════════════════════════════
// 7g. Breaks: overlay takes over from the result; manual skip
// ═════════════════════════════════════════════════════════════════════════════
test('F3-7g break overlay: the break panel replaces the result (never hidden behind it) and Skip break resumes play', async () => {
  const { session, hud } = await makeSession({
    kind: 'mtt', seats: 5, entrants: 5, startStack: 5000,
    blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 300 }, { level: 2, sb: 15, bb: 30, ante: 0, secs: 300 }],
    breaks: [{ afterLevel: 1, secs: 300 }],
  });
  for (const s of [1, 2, 3, 4]) session.bots.get(s).bot.decide = okDecide;
  session.heroAuto = heroOk; session.heroAutoDelay = 5;
  session.clockPerHand = 310;
  await dealHand(session);
  await waitHandDone(session);
  await waitFor(() => session.mttBreak && session.mttBreak.active, 2000);
  assert.ok(session.mttBreak.active, 'the break started after the hand');
  assert.ok((hud.breaks || []).length >= 1, 'showBreak was called');
  const names = hud.calls.map((c) => c[0]);
  assert.ok(names.lastIndexOf('hideResult') >= 0 && names.lastIndexOf('hideResult') < names.lastIndexOf('showBreak'), 'result hidden before the break panel is shown');
  assert.equal(session.handNo, 1, 'no hand is dealt during the break');
  assert.equal(session.skipBreak(), true, 'Skip break available');
  assert.equal(session.mttBreak.active, false);
  assert.ok(await waitFor(() => session.handNo >= 2, 3000), 'play resumes after Skip break');
  session.closed = true; clearTimeout(session.nextHandTimer); session.stopHeroTimer();
});
