// MTT-gaps FIXRONDE F5 — verification review 4 (P1): a valid LAN guest action must never be lost.
// 1) host: an act that arrives before remoteWait is armed is queued per seat (handNo-validated) and applied at the
//    prompt; stale acts (other hand) are never applied; the turn prompt goes out only once remoteWait is armed.
// 2) host: a guest Show that arrives before the result is on the table is queued and handled at the end of onHandEnd.
// 3) guest: "You show" is claimed only after the host confirmed with the public reveal for the guest's own seat;
//    an unconfirmed Show falls back to "didn't show".
import test from 'node:test';
import assert from 'node:assert/strict';
import { installDomStubs, makeFakeWorld, makeFakeHud, wait, closeAllSessions } from './mtt-helpers.mjs';

installDomStubs();
if (!globalThis.localStorage) { const m = new Map(); globalThis.localStorage = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; }
if (!globalThis.requestAnimationFrame) globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 16);
if (!globalThis.cancelAnimationFrame) globalThis.cancelAnimationFrame = (id) => clearTimeout(id);

const { TableSession, loadEngineModules } = await import('../app/js/tableSession.js');
const { LanGuestSession } = await import('../app/js/lanGuest.js');
const { store, normalizeSettings, normalizeProfile } = await import('../app/js/store.js');
const { mulberry32 } = await import('../app/js/engine/cards.js');

async function makeLanHost({ clients, lanHost, world, buyIn = 100, blinds = { sb: 0.5, bb: 1 } }) {
  const eng = await loadEngineModules();
  const maxSeats = 3;
  const engineSeats = [{ name: 'Host', stack: buyIn, isHero: true, avatar: null, flag: 'nl' }];
  const seatNames = ['Host']; const seatFlags = ['nl'];
  for (const c of clients) { engineSeats[c.seat] = { name: c.name, stack: buyIn, avatar: null, flag: c.flag || 'gb', clientId: c.clientId }; seatNames[c.seat] = c.name; seatFlags[c.seat] = c.flag || 'gb'; }
  const table = new eng.PokerTable({ variant: 'NLHE', seats: engineSeats, blinds, ante: 0, maxSeats, rng: mulberry32(4242), chipStep: 0.01 });
  store.world = world; store.worldAvailable = true;
  store.settings = normalizeSettings({}); store.profile = normalizeProfile({ name: 'Host', flag: 'nl', bankroll: 100000 });
  store.info = { seed: 4242 }; store.session = null;
  const session = new TableSession({
    kind: 'lan', variant: 'NLHE', maxSeats, room: 'apartment', tableName: 'F5 LAN', variantName: "No Limit Hold'em", stakesLabel: '$0.50/$1.00',
    blinds, ante: 0, hph: 72, roomLabel: 'Apartment', table, botMap: new Map(), seatFlags, seatNames,
    startStack: buyIn, buyIn, seed: 4242, rngBot: mulberry32(77), rngPace: mulberry32(78), rngSocial: mulberry32(79),
    mttRemaining: 0, single: false, botSkill: 'standard', seatVoices: new Map(), lanHost,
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
  return session;
}

async function makeLanPair(op = {}) {
  const sent = [];
  const clients = [{ clientId: 'c1', seat: 1, name: 'GuestA', flag: 'gb', avatar: null }, { clientId: 'c2', seat: 2, name: 'GuestB', flag: 'de', avatar: null }];
  const lanHost = { clients: clients.map((c) => ({ ...c })), fillBots: false, send: (id, obj) => sent.push([id, obj]), broadcast: (obj) => sent.push(['*', obj]), stop: () => {} };
  const world = makeFakeWorld();
  const sess = await makeLanHost({ clients, lanHost, world, buyIn: op.buyIn || 100 });
  clearTimeout(sess.nextHandTimer);
  sess.heroAuto = op.heroAuto || (() => ({ action: 'fold' })); sess.heroAutoDelay = 10;
  sess.showDecisionMs = 20; sess.botShowChance = 0;
  const events = []; const acted = [];
  const origEmit = sess.lanEmitEvent.bind(sess);
  sess.lanEmitEvent = (type, p) => { if (type === 'turn') events.push({ seat: p && p.seat, remoteWaitSeat: sess.remoteWait ? sess.remoteWait.seat : null, handNo: p && p.handNo }); return origEmit(type, p); };
  const origActed = sess.handlers.acted;
  sess.handlers.acted = async (p, s, pre) => { acted.push({ seat: p.seat, action: p.action, amount: p.amount, handNo: sess.handNo }); return origActed(p, s, pre); };
  return { sess, sent, world, events, acted, lanHost };
}

async function waitForCond(fn, timeout, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { if (fn()) return true; await wait(10); }
  throw new Error('timeout: ' + label);
}
async function waitHandDone(sess, timeout = 5000) {
  await waitForCond(() => { let ov = false; try { ov = sess.table.getState().handOver; } catch (e) { ov = false; } return ov && !sess.pumping && sess.q.length === 0; }, timeout, 'hand done');
  clearTimeout(sess.nextHandTimer);
}

// ── guest helpers (same shape as tests/mtt-fix4) ─────────────────────────────
function makeGuest() {
  const names = ['Host', 'GuestA', 'GuestB'];
  const welcome = {
    you: { seat: 1 },
    cfg: { tableName: 'F5 LAN', variant: 'NLHE', variantName: "No Limit Hold'em", blinds: { sb: 0.5, bb: 1 }, ante: 0, maxSeats: 3, room: 'apartment', hph: 72, hostName: 'Host', stakesLabel: '$0.50/$1.00', seatMeta: names.map((n, i) => ({ name: n, flag: ['nl', 'gb', 'de'][i], avatar: null, voice: null })) },
  };
  const g = new LanGuestSession(welcome, { host: 'sim', port: 0 });
  const hud = makeFakeHud();
  hud.resolved = [];
  hud.resolveShowChoice = (shown, cards) => { hud.resolved.push({ shown: !!shown, cards: cards ? cards.slice() : null }); return true; };
  g.hud = hud; g.bindHud();
  const sent = []; g.onSend = (o) => { sent.push(o); };
  g.w = async () => undefined; g.nowait = () => {};
  return { g, hud, sent };
}

// ════════════════════════════════════════════════════════════════════════════
// 1. host queue: early act → applied at the prompt; stale acts never applied
// ════════════════════════════════════════════════════════════════════════════
test('F5-1 an act that arrives before the host is waiting for that seat is queued and applied at the prompt (no timeout, no fold)', async () => {
  const { sess, events, acted } = await makeLanPair();
  sess.heroAuto = () => ({ action: 'fold' }); sess.heroAutoDelay = 10;
  sess.startNextHand();
  const hn = sess.table.handNo;
  assert.equal(sess.remoteWait, null, 'right after the deal there is no remoteWait yet (host is still animating)');
  // the guest clicks 300 ms too early (before the host reached its seat)
  sess.onLanClientMessage('c1', { t: 'act', handNo: hn, action: 'call' });
  assert.equal(sess.lanPendingActs.size, 1, 'the early act is queued for that seat');
  // host folds (heroAuto) → seat 1 is prompted → the queued call is applied immediately
  await waitForCond(() => sess.remoteWait && sess.remoteWait.seat === 2, 2500, 'seat 2 (BB) asked after the queued call');
  const st = sess.table.getState();
  assert.equal(st.seats[1].stack, 99, 'the SB called 1.00 (stack 100 → 99)');
  assert.equal(st.seats[1].folded, false, 'the engine did NOT register a fold');
  assert.equal(acted.filter((a) => a.seat === 1).length, 1);
  assert.equal(acted.filter((a) => a.seat === 1)[0].action, 'call');
  assert.equal(sess.lanPendingActs.size, 0, 'the queue is empty after the flush');
  // the prompt for the client seat only went out once remoteWait was armed for that seat
  const t1 = events.filter((e) => e.seat === 1);
  assert.equal(t1.length, 1, 'one turn prompt for seat 1');
  assert.equal(t1[0].remoteWaitSeat, 1, 'the turn prompt was emitted when remoteWait was already armed for that seat');
  assert.equal(t1[0].handNo, hn);
  // finish the hand: the BB folds → the SB wins
  sess.resolveRemote('fold');
  await waitHandDone(sess);
  await wait(40);
  assert.equal(sess.table.getState().seats[1].stack, 101, 'the SB won the blinds (99 + 2)');
  assert.equal(sess.qErrors.length, 0, sess.qErrors.join('; '));
  sess.closed = true; clearTimeout(sess.nextHandTimer); sess.stopHeroTimer();
});

test('F5-1 stale acts are never applied: another hand is rejected at once, a queued act is pruned at the next hand', async () => {
  const { sess, acted } = await makeLanPair();
  sess.heroAuto = () => ({ action: 'fold' }); sess.heroAutoDelay = 10;
  // hand 1: host (button) folds, SB (c1) folds → BB (c2) wins
  sess.startNextHand();
  const h1 = sess.table.handNo;
  await waitForCond(() => sess.remoteWait && sess.remoteWait.seat === 1, 2500, 'hand 1: seat 1 asked');
  sess.onLanClientMessage('c1', { t: 'act', handNo: h1 - 1, action: 'call' });     // previous hand → ignored
  sess.onLanClientMessage('c1', { t: 'act', handNo: h1 + 5, action: 'call' });     // a future hand → ignored
  await wait(30);
  assert.equal(sess.lanPendingActs.size, 0, 'neither a previous nor a future hand number is queued');
  assert.equal(sess.remoteWait && sess.remoteWait.seat, 1, 'still waiting for the real seat 1 action');
  assert.equal(acted.filter((a) => a.seat === 1).length, 0, 'no action was applied from a stale message');
  sess.resolveRemote('fold');
  await waitHandDone(sess);
  await wait(40);
  assert.equal(sess.table.getState().seats[2].stack, 100.5, 'BB (c2) won the SB half (100 + 0.5)');
  // between hands: a late act for the finished hand 1 arrives → queued under hand 1, and it must be pruned when
  // hand 2 starts (never applied to seat 2's prompt in the new hand)
  sess.onLanClientMessage('c2', { t: 'act', handNo: h1, action: 'raise', amount: 10 });
  assert.equal(sess.lanPendingActs.size, 1, 'the late hand-1 act is queued under hand 1');
  sess.startNextHand();                                  // hand 2: button = seat 1 → seat 1 acts first, then seat 2
  const h2 = sess.table.handNo;
  assert.ok(h2 > h1, 'hand 2 was dealt');
  await waitForCond(() => sess.remoteWait && sess.remoteWait.seat === 1, 2500, 'hand 2: seat 1 asked');
  assert.equal(sess.lanPendingActs.size, 0, 'the hand-1 entry was pruned at the start of hand 2');
  await wait(80);
  assert.equal(sess.remoteWait && sess.remoteWait.seat, 1, 'seat 1 is still waiting: no stale act applied to it');
  sess.resolveRemote('fold');                            // seat 1 folds → seat 2 (BB) is asked
  await waitForCond(() => sess.remoteWait && sess.remoteWait.seat === 2, 2500, 'hand 2: seat 2 asked');
  await wait(150);
  assert.equal(sess.remoteWait && sess.remoteWait.seat, 2, 'seat 2 is still waiting: the stale hand-1 raise was NOT applied');
  assert.equal(acted.filter((a) => a.seat === 2 && a.handNo === h2).length, 0, 'no action recorded for seat 2 in hand 2');
  assert.equal(sess.table.getState().seats[2].bet, 0.5, 'seat 2 (SB in hand 2) only has the blind posted, no raise');
  sess.resolveRemote('fold');
  await waitHandDone(sess);
  sess.closed = true; clearTimeout(sess.nextHandTimer); sess.stopHeroTimer();
});

// ════════════════════════════════════════════════════════════════════════════
// 2. host queue: a guest Show that arrives while the result is still being presented
// ════════════════════════════════════════════════════════════════════════════
test('F5-2 a guest Show that arrives before the result is on the table is queued and handled at the end of onHandEnd', async () => {
  const { sess, sent, events } = await makeLanPair();
  sess.heroAuto = () => ({ action: 'fold' }); sess.heroAutoDelay = 10;
  sess.startNextHand();                                  // hand 1: host button folds
  const h1 = sess.table.handNo;
  await waitForCond(() => sess.remoteWait && sess.remoteWait.seat === 1, 2500, 'seat 1 (SB) asked');
  sess.onLanClientMessage('c1', { t: 'act', handNo: h1, action: 'call' });          // SB calls
  await waitForCond(() => sess.remoteWait && sess.remoteWait.seat === 2, 2500, 'seat 2 (BB) asked');
  const before = sent.length;
  sess.resolveRemote('fold');                             // BB folds → SB (GuestA, seat 1) wins fold-out
  // the guest's handEnd already arrived (broadcast immediately) → it clicks Show while the host is still presenting
  sess.onLanClientMessage('c1', { t: 'show', handNo: h1 });
  const hadResult = !!(sess.lastResult && Number(sess.lastResult.handNo) === h1);
  if (!hadResult) assert.equal(sess.lanPendingShow.size, 1, 'the early Show is queued, not dropped');
  await waitHandDone(sess);
  await wait(60);
  assert.equal(sess.lanPendingShow.size, 0, 'the queue is empty after onHandEnd flushed it');
  assert.ok(sess.shownSeats.has(1), 'the guest Show was handled');
  const cards = sess.botHoles.get(1).slice(0, 2);
  const reveals = sent.slice(before).filter(([, o]) => o && o.t === 'ev' && o.e === 'reveal');
  assert.equal(reveals.length, 2, 'reveal sent to both clients (c1 and c2)');
  assert.deepEqual(reveals[0][1].p, { reason: 'show', seats: [{ seat: 1, cards }] });
  assert.ok(sess.hud.chat.some((c) => /GuestA shows/.test(String(c.text))), JSON.stringify(sess.hud.chat.slice(-3)));
  assert.equal(sess.qErrors.length, 0, sess.qErrors.join('; '));
  sess.closed = true; clearTimeout(sess.nextHandTimer); sess.stopHeroTimer();
});

test('F5-2 a Show request from a non-winner is rejected when flushed (queue empty, no reveal)', async () => {
  const { sess, sent } = await makeLanPair();
  sess.heroAuto = () => ({ action: 'fold' }); sess.heroAutoDelay = 10;
  sess.startNextHand();
  const h1 = sess.table.handNo;
  await waitForCond(() => sess.remoteWait && sess.remoteWait.seat === 1, 2500, 'seat 1 (SB) asked');
  sess.resolveRemote('fold');                             // SB folds → BB (seat 2) wins
  const before = sent.length;
  sess.onLanClientMessage('c1', { t: 'show', handNo: h1 });                        // seat 1 did not win
  await waitHandDone(sess);
  await wait(60);
  assert.equal(sess.lanPendingShow.size, 0, 'the rejected request is dropped at the flush');
  assert.equal(sess.shownSeats.size, 0, 'a non-winner cannot show');
  assert.equal(sent.slice(before).filter(([, o]) => o && o.t === 'ev' && o.e === 'reveal').length, 0, 'no reveal');
  sess.closed = true; clearTimeout(sess.nextHandTimer); sess.stopHeroTimer();
});

// ════════════════════════════════════════════════════════════════════════════
// 3. guest: "You show" only after the host confirmed
// ════════════════════════════════════════════════════════════════════════════
test('F5-3 guest claims "You show" only after the host confirms with the reveal for its own seat; an unconfirmed Show falls back to didn\'t show', async () => {
  const { g, hud, sent } = makeGuest();
  g.showAckMs = 80;
  g.onHostMessage({ t: 'ev', e: 'handStart', p: { handNo: 2, button: 0, sb: 0.5, bb: 1, ante: 0, board: [] } });
  g.onHostMessage({ t: 'ev', e: 'hole', p: { seat: 1, cards: ['Qh', 'Qs'], count: 2 } });
  g.onHostMessage({ t: 'ev', e: 'handEnd', p: { handNo: 2, winners: [{ seat: 1, amount: 12 }], stacks: [50, 150, 100], wentToShowdown: false, reveals: [] } });
  await wait(40);
  assert.equal(g.getDebugState().showPending, true);
  assert.equal(g.answerShowChoice(true), true);
  await wait(15);
  assert.deepEqual(sent.filter((o) => o.t === 'show').map((o) => o.handNo), [2], 'show requested from the host');
  assert.equal(g.getDebugState().pendingShowAck, true);
  assert.equal(hud.resolved.length, 0, 'no "You show" before the host answered');
  assert.equal(g.lastShowChoice, null);
  // a second answer while waiting is ignored
  assert.equal(g.answerShowChoice(false), false);
  // a reveal for someone else is not the confirmation
  g.onHostMessage({ t: 'ev', e: 'reveal', p: { reason: 'show', seats: [{ seat: 0, cards: ['Ah', 'Ad'] }] } });
  await wait(20);
  assert.equal(hud.resolved.length, 0, 'another seat\'s reveal does not confirm our Show');
  // the host's reveal for our own seat confirms it
  g.onHostMessage({ t: 'ev', e: 'reveal', p: { reason: 'show', seats: [{ seat: 1, cards: ['Qh', 'Qs'] }] } });
  await wait(30);
  const r = hud.resolved[hud.resolved.length - 1];
  assert.equal(r.shown, true); assert.deepEqual(r.cards, ['Qh', 'Qs']);
  assert.deepEqual(g.lastShowChoice, { handNo: 2, show: true });
  assert.equal(g.getDebugState().pendingShowAck, false);
  assert.ok(hud.chat.some((c) => /GuestA shows/.test(String(c.text))));
  // second hand: Show is requested but the host never confirms → after showAckMs the guest does NOT claim it
  g.onHostMessage({ t: 'ev', e: 'handStart', p: { handNo: 4, button: 1, sb: 0.5, bb: 1, ante: 0, board: [] } });
  g.onHostMessage({ t: 'ev', e: 'hole', p: { seat: 1, cards: ['Jh', 'Jd'], count: 2 } });
  await wait(20);
  g.onHostMessage({ t: 'ev', e: 'handEnd', p: { handNo: 4, winners: [{ seat: 1, amount: 9 }], stacks: [50, 150, 100], wentToShowdown: false, reveals: [] } });
  await wait(40);
  const resolvedBefore = hud.resolved.length;
  assert.equal(g.answerShowChoice(true), true);
  await wait(140);
  assert.equal(g.getDebugState().pendingShowAck, false, 'the ack wait timed out');
  assert.equal(g.getDebugState().showAckTimeout, true);
  assert.deepEqual(g.lastShowChoice, { handNo: 4, show: false }, 'never claimed shown without confirmation');
  assert.equal(hud.resolved.length, resolvedBefore + 1);
  assert.equal(hud.resolved[hud.resolved.length - 1].shown, false, 'panel falls back to did not show');
  g.closed = true;
});

test.after(() => { try { closeAllSessions(); } catch (e) { /* ignore */ } });
