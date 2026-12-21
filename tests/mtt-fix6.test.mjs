// MTT-gaps FIXRONDE F6 — review 5 (P1): host Sit out during the payout wiped a valid guest Show.
// 1) setSitOut during the result presentation plans NO next deal (afterHand does it, after the Show queue) →
//    the queued guest Show is processed (reveal to both clients), only then hand 2 starts — without the host.
// 2) "I'm back" during the presentation neither hides the result nor schedules an extra hand → hand 2 has the host.
// 3) Sit out when nothing is being presented still schedules the next deal at once (guests keep playing).
import test from 'node:test';
import assert from 'node:assert/strict';
import { installDomStubs, makeFakeWorld, makeFakeHud, wait, closeAllSessions } from './mtt-helpers.mjs';

installDomStubs();
if (!globalThis.localStorage) { const m = new Map(); globalThis.localStorage = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; }
if (!globalThis.requestAnimationFrame) globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 16);
if (!globalThis.cancelAnimationFrame) globalThis.cancelAnimationFrame = (id) => clearTimeout(id);

const { TableSession, loadEngineModules } = await import('../app/js/tableSession.js');
const { store, normalizeSettings, normalizeProfile } = await import('../app/js/store.js');
const { mulberry32 } = await import('../app/js/engine/cards.js');

async function makeLanPair(op = {}) {
  const sent = [];
  const clients = [{ clientId: 'c1', seat: 1, name: 'GuestA', flag: 'gb', avatar: null }, { clientId: 'c2', seat: 2, name: 'GuestB', flag: 'de', avatar: null }];
  const lanHost = { clients: clients.map((c) => ({ ...c })), fillBots: false, send: (id, obj) => sent.push([id, obj]), broadcast: (obj) => sent.push(['*', obj]), stop: () => {} };
  const eng = await loadEngineModules();
  const buyIn = op.buyIn || 100;
  const blinds = { sb: 0.5, bb: 1 };
  const engineSeats = [{ name: 'Host', stack: buyIn, isHero: true, avatar: null, flag: 'nl' },
    { name: 'GuestA', stack: buyIn, avatar: null, flag: 'gb', clientId: 'c1' },
    { name: 'GuestB', stack: buyIn, avatar: null, flag: 'de', clientId: 'c2' }];
  const table = new eng.PokerTable({ variant: 'NLHE', seats: engineSeats, blinds, ante: 0, maxSeats: 3, rng: mulberry32(4242), chipStep: 0.01 });
  const world = makeFakeWorld();
  store.world = world; store.worldAvailable = true;
  store.settings = normalizeSettings({}); store.profile = normalizeProfile({ name: 'Host', flag: 'nl', bankroll: 100000 });
  store.info = { seed: 4242 }; store.session = null;
  const sess = new TableSession({
    kind: 'lan', variant: 'NLHE', maxSeats: 3, room: 'apartment', tableName: 'F6 LAN', variantName: "No Limit Hold'em", stakesLabel: '$0.50/$1.00',
    blinds, ante: 0, hph: 72, roomLabel: 'Apartment', table, botMap: new Map(), seatFlags: ['nl', 'gb', 'de'], seatNames: ['Host', 'GuestA', 'GuestB'],
    startStack: buyIn, buyIn, seed: 4242, rngBot: mulberry32(77), rngPace: mulberry32(78), rngSocial: mulberry32(79),
    mttRemaining: 0, single: false, botSkill: 'standard', seatVoices: new Map(), lanHost,
  });
  sess.hud.destroy = () => {};
  sess.hud = makeFakeHud();
  sess.setFastForward(0.02, 2);
  sess.botThinkScale = 0;
  store.session = sess;
  sess.updateHeader();
  sess.hud.setInfo(sess.infoRows());
  sess.hud.setPlayers(sess.playerRows(-1));
  sess.updateHeroPanel();
  clearTimeout(sess.nextHandTimer);
  sess.heroAuto = () => ({ action: 'fold' }); sess.heroAutoDelay = 10;
  sess.showDecisionMs = 20; sess.botShowChance = 0;
  return { sess, sent, world };
}

async function waitForCond(fn, timeout, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { if (fn()) return true; await wait(10); }
  throw new Error('timeout: ' + label);
}
async function waitHandDone(sess, timeout = 5000) {
  await waitForCond(() => { let ov = false; try { ov = sess.table.getState().handOver; } catch (e) { ov = false; } return ov && !sess.pumping && sess.q.length === 0; }, timeout, 'hand done');
}

/** Close a session without leaving timers behind (the LAN turn timeout is 45 s). */
function cleanup(sess) {
  try { sess.closed = true; } catch (e) { /* ignore */ }
  clearTimeout(sess.nextHandTimer); clearTimeout(sess.remoteTimer); clearTimeout(sess.heroAutoTimer);
  try { sess.stopHeroTimer(); } catch (e) { /* ignore */ }
}

/** handStart + hole events for `handNo` in the client message log. */
function handEvents(sent, from, handNo) {
  const slice = sent.slice(from);
  const hs = slice.filter(([, o]) => o && o.t === 'ev' && o.e === 'handStart' && o.p && Number(o.p.handNo) === handNo);
  const holes = slice.filter(([id, o]) => id === 'c1' && o && o.t === 'ev' && o.e === 'hole' && o.p && o.p.seat === 1 && (o.p.cards || []).length === 2);
  return { handStart: hs.length, holes: holes.length, holeHandNos: holes.map(([, o]) => o.p.handNo) };
}

/** Hand 1: host (button) folds, guest A (SB, seat 1) calls, guest B (BB, seat 2) folds → guest A wins fold-out. */
async function playFoldOutForGuestA(sess) {
  sess.heroAuto = () => ({ action: 'fold' }); sess.heroAutoDelay = 10;
  sess.startNextHand();
  const h1 = sess.table.handNo;
  await waitForCond(() => sess.remoteWait && sess.remoteWait.seat === 1, 2500, 'seat 1 (SB) asked');
  sess.onLanClientMessage('c1', { t: 'act', handNo: h1, action: 'call' });
  await waitForCond(() => sess.remoteWait && sess.remoteWait.seat === 2, 2500, 'seat 2 (BB) asked');
  return h1;
}

function instrumentSchedule(sess) {
  const sched = [];
  const orig = sess.scheduleNextHand.bind(sess);
  sess.scheduleNextHand = (ms) => { sched.push({ ms, handNo: sess.handNo, pendingShow: sess.lanPendingShow.size, shown: sess.shownSeats.has(1), presenting: sess.presenting() }); return orig(ms); };
  return sched;
}

test('F6-1 host Sit out during the result presentation never cuts off a queued guest Show; the next hand skips the host', async () => {
  const { sess, sent } = await makeLanPair();
  const sched = instrumentSchedule(sess);
  const h1 = await playFoldOutForGuestA(sess);
  const sentBefore = sent.length;
  sess.resolveRemote('fold');                              // BB folds → GuestA (seat 1) wins fold-out
  // the host's result presentation is running now (payout animations); the guest's handEnd already arrived →
  // it clicks Show while the host clicks Sit out during the payout (the review's repro)
  assert.equal(sess.presenting(), true, 'the result presentation is running right after the fold');
  sess.onLanClientMessage('c1', { t: 'show', handNo: h1 });
  const schedBefore = sched.length;
  sess.setSitOut(true);
  assert.equal(sess.sitOut, true);
  assert.equal(sched.length, schedBefore, 'setSitOut during the presentation must NOT plan a next deal');
  // the Show queue is flushed at the end of onHandEnd → reveal to both clients; only then afterHand schedules
  await waitForCond(() => sess.shownSeats.has(1), 3000, 'the queued guest Show was handled');
  const cards = (sess.botHoles.get(1) || []).slice(0, 2);
  await waitHandDone(sess);
  await wait(30);
  const sentBefore2 = sent.length;
  assert.equal(sess.lanPendingShow.size, 0, 'show queue empty');
  const reveals = sent.slice(sentBefore).filter(([, o]) => o && o.t === 'ev' && o.e === 'reveal');
  assert.equal(reveals.length, 2, 'reveal sent to both clients (c1 and c2)');
  assert.deepEqual(reveals[0][1].p, { reason: 'show', seats: [{ seat: 1, cards }] });
  assert.ok(sess.hud.chat.some((c) => /GuestA shows/.test(String(c.text))), JSON.stringify(sess.hud.chat.slice(-3)));
  assert.equal(sched.length, schedBefore + 1, 'exactly one scheduleNextHand (from afterHand, after the Show queue)');
  assert.equal(sched[sched.length - 1].shown, true, 'the next hand was planned only after the guest Show was handled');
  assert.equal(sched[sched.length - 1].pendingShow, 0);
  // the planned hand is dealt WITHOUT the host seat; guest A gets cards
  await waitForCond(() => Number(sess.table.handNo) >= h1 + 1, 4000, 'hand 2 dealt');
  await wait(80);
  const st2 = sess.table.getState();
  assert.equal(st2.seats[0].sittingOut, true, 'hand 2 is dealt without the host seat');
  assert.equal(st2.seats[0].status, 'sitout', 'the host seat is sitting out in hand 2');
  assert.equal(st2.seats[0].hole, null, 'the host has no cards in hand 2');
  const he2 = handEvents(sent, sentBefore2, h1 + 1);
  assert.ok(he2.handStart >= 1, 'hand 2 was announced to the clients');
  assert.ok(he2.holes >= 1, 'guest A received two cards for hand 2');
  assert.equal(sched.length, schedBefore + 1, 'still one schedule (no duplicate from the sit-out click)');
  assert.equal((sess.qErrors || []).length, 0, sess.qErrors.join('; '));
  cleanup(sess);
});

test('F6-2 "I\'m back" during the result presentation neither hides the result nor starts an extra hand: hand 2 has the host', async () => {
  const { sess } = await makeLanPair();
  const sched = instrumentSchedule(sess);
  const h1 = await playFoldOutForGuestA(sess);
  sess.resolveRemote('fold');
  assert.equal(sess.presenting(), true, 'presentation running');
  sess.hud.resultHidden = false;
  sess.setSitOut(true);
  const n1 = sched.length;
  assert.equal(sched.length, n1, 'sit out: no schedule from setSitOut during the presentation');
  sess.setSitOut(false);                                   // "I'm back" while the result is still being presented
  assert.equal(sess.sitOut, false);
  assert.equal(sched.length, n1, 'I\'m back during the presentation schedules nothing either');
  assert.equal(sess.hud.resultHidden, false, 'the result panel was not wiped by the sit-out toggles');
  sess.heroAuto = null;                                    // keep the host in hand 2 (no auto fold)
  await waitHandDone(sess);
  await waitForCond(() => Number(sess.table.handNo) >= h1 + 1, 4000, 'hand 2 dealt');
  await wait(60);
  const st2 = sess.table.getState();
  assert.equal(st2.seats[0].sittingOut, false, 'the host is back in hand 2');
  assert.ok(st2.seats[0].hole && st2.seats[0].hole.length === 2, 'the host is dealt in hand 2');
  assert.equal(sched.length, n1 + 1, 'one schedule from afterHand (no extra from setSitOut)');
  assert.equal((sess.qErrors || []).length, 0, sess.qErrors.join('; '));
  cleanup(sess);
});

test('F6-3 host Sit out between hands (nothing presenting) still plans the next deal at once — the guests play on without the host', async () => {
  const { sess, sent } = await makeLanPair();
  const sched = instrumentSchedule(sess);
  const h1 = await playFoldOutForGuestA(sess);
  sess.resolveRemote('fold');
  await waitHandDone(sess);
  clearTimeout(sess.nextHandTimer);                       // idle between hands: no deal planned yet
  await wait(10);
  assert.equal(sess.presenting(), false, 'nothing is being presented');
  const n1 = sched.length;
  const sentBefore2 = sent.length;
  sess.setSitOut(true);
  assert.equal(sched.length, n1 + 1, 'an idle sit-out schedules the next hand itself');
  assert.equal(sched[sched.length - 1].presenting, false);
  assert.equal(sched[sched.length - 1].shown, false, 'not a Show path: guest A did not win this hand');
  await waitForCond(() => Number(sess.table.handNo) >= h1 + 1, 4000, 'hand 2 dealt');
  await wait(80);
  const st2 = sess.table.getState();
  assert.equal(st2.seats[0].sittingOut, true, 'hand 2 without the host');
  assert.equal(st2.seats[0].hole, null, 'the host has no cards in hand 2');
  assert.equal(st2.seats[0].status, 'sitout');
  const he2 = handEvents(sent, sentBefore2, h1 + 1);
  assert.ok(he2.handStart >= 1 && he2.holes >= 1, `guest A plays hand 2 (${JSON.stringify(he2)})`);
  assert.equal((sess.qErrors || []).length, 0, sess.qErrors.join('; '));
  cleanup(sess);
});

test.after(() => { try { closeAllSessions(); } catch (e) { /* ignore */ } });
