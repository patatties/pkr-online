// MTT-gaps FIXRONDE F4 — verification-review blockers 1–3 + LAN show/reveal + G1 pot measurement.
// 1) LAN guests: the guest's own stack/bet reach the HUD at every turn (Call = min(due, stack)); missing stack
//    falls back to the full call with no all-in label; the sit-out toggle never wipes an active guest turn.
// 2) MTT-deep: when the last outsider busts the pooled chips move to the players left (conservation).
// 3) LAN show/reveal: public reveals reach the guest; the guest gets the Show / Don't show choice after a won hand.
// 4) G1: the world pot right after collectBets (before the flop) is 230, not 1,130.
import test from 'node:test';
import assert from 'node:assert/strict';
import { installDomStubs, makeFakeWorld, makeFakeHud, makeSession, dealHand, waitHandDone, wait, closeAllSessions } from './mtt-helpers.mjs';

installDomStubs();
if (!globalThis.window) globalThis.window = globalThis;
if (!globalThis.localStorage) { const m = new Map(); globalThis.localStorage = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; }
if (!globalThis.requestAnimationFrame) globalThis.requestAnimationFrame = (fn) => setTimeout(() => fn(Date.now()), 16);
if (!globalThis.cancelAnimationFrame) globalThis.cancelAnimationFrame = (id) => clearTimeout(id);

const { actionAmounts } = await import('../app/js/ui/tableHud.js');
const { LanGuestSession } = await import('../app/js/lanGuest.js');
const { TableSession, loadEngineModules } = await import('../app/js/tableSession.js');
const { MttField } = await import('../app/js/engine/tournament.js');
const { store, normalizeSettings, normalizeProfile } = await import('../app/js/store.js');
const { mulberry32 } = await import('../app/js/engine/cards.js');

/** Real LAN-host TableSession over a real PokerTable with two human client seats (no bots at the table). */
async function makeLanHost({ clients, lanHost, world, buyIn = 100, variant = 'NLHE', blinds = { sb: 0.5, bb: 1 } }) {
  const eng = await loadEngineModules();
  const maxSeats = 3;
  const engineSeats = [{ name: 'Host', stack: buyIn, isHero: true, avatar: null, flag: 'nl' }];
  const seatNames = ['Host']; const seatFlags = ['nl'];
  for (const c of clients) { engineSeats[c.seat] = { name: c.name, stack: buyIn, avatar: null, flag: c.flag || 'gb', clientId: c.clientId }; seatNames[c.seat] = c.name; seatFlags[c.seat] = c.flag || 'gb'; }
  const table = new eng.PokerTable({ variant, seats: engineSeats, blinds, ante: 0, maxSeats, rng: mulberry32(4242), chipStep: 0.01 });
  store.world = world; store.worldAvailable = true;
  store.settings = normalizeSettings({}); store.profile = normalizeProfile({ name: 'Host', flag: 'nl', bankroll: 100000 });
  store.info = { seed: 4242 }; store.session = null;
  const session = new TableSession({
    kind: 'lan', variant, maxSeats, room: 'apartment', tableName: 'F4 LAN', variantName: "No Limit Hold'em", stakesLabel: '$0.50/$1.00',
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

const okDecide = (st, legal) => (legal.canCheck ? { action: 'check' } : legal.canCall ? { action: 'call' } : { action: 'fold' });

// ── guest helpers ─────────────────────────────────────────────────────────────
function guestHudStub() {
  const h = makeFakeHud();
  h.showActions = [];
  const origShowAction = h.showAction;
  h.showAction = (legal, state) => { h.showActions.push({ legal: { ...legal }, state: state ? JSON.parse(JSON.stringify({ currentBet: state.currentBet, pot: state.pot, street: state.street, seats: state.seats })) : null }); return origShowAction.call(h, legal, state); };
  h.resolved = [];
  h.resolveShowChoice = (shown, cards) => { h.resolved.push({ shown: !!shown, cards: cards ? cards.slice() : null }); h.resultResolved.push([!!shown, cards ? cards.slice() : null]); return true; };
  h.results = [];
  const origResult = h.showResult;
  h.showResult = (m) => { h.results.push(m); return origResult.call(h, m); };
  h.betweenCalls = [];
  const origBetween = h.showBetween;
  h.showBetween = (o) => { h.betweenCalls.push(o || {}); return origBetween.call(h, o); };
  return h;
}

function makeGuest(op = {}) {
  const seat = op.seat != null ? op.seat : 1;
  const names = ['Host', 'GuestA', 'GuestB'];
  const welcome = {
    you: { seat },
    cfg: {
      tableName: 'F4 LAN', variant: op.variant || 'NLHE', variantName: op.variant || "No Limit Hold'em",
      blinds: op.blinds || { sb: 0.5, bb: 1 }, ante: 0, maxSeats: 3, room: 'apartment', hph: 72, hostName: 'Host',
      stakesLabel: op.stakesLabel || '$0.50/$1.00',
      seatMeta: names.map((n, i) => ({ name: n, flag: ['nl', 'gb', 'de'][i], avatar: null, voice: null })),
    },
  };
  const g = new LanGuestSession(welcome, { host: 'sim', port: 0 });
  const hud = guestHudStub();
  g.hud = hud;
  g.bindHud();                                             // wire the callbacks to the stub HUD
  const sent = [];
  g.onSend = (o) => { sent.push(o); };
  g.w = async () => undefined; g.nowait = () => {};        // no 3D world in Node
  return { g, hud, sent };
}

// ════════════════════════════════════════════════════════════════════════════
// 1. actionAmounts — the hero's stack/bet, with sane fallbacks (no 0, no infinity)
// ════════════════════════════════════════════════════════════════════════════
test('F4-1 actionAmounts: guest with stack 199.50 and SB 0.50 facing a raise to $50 → Call $49.50, Raise to 150.50 (not all-in)', () => {
  const legal = { canCheck: false, canCall: true, canRaise: true, canFold: true, callAmount: 49.5, minRaiseTo: 99.5, maxRaiseTo: 150.5 };
  const a = actionAmounts(legal, { currentBet: 50, pot: 51, seats: [{ stack: 199.5, bet: 0.5 }] });
  assert.equal(a.callAmt, 49.5);
  assert.equal(a.callIsAllIn, false);
  assert.equal(a.haveStack, true);
  assert.equal(a.allInMax, false, '199.50 + 0.50 = 200 > maxRaiseTo 150.50 → the max raise is not all-in');
  // the review's repro (100 BB stack, SB 0.50): call 49.50 is NOT all-in although the max raise-to equals the stack
  const b = actionAmounts({ ...legal, maxRaiseTo: 100 }, { currentBet: 50, pot: 51, seats: [{ stack: 99.5, bet: 0.5 }] });
  assert.equal(b.callAmt, 49.5); assert.equal(b.callIsAllIn, false); assert.equal(b.allInMax, true, 'raising to the 100 max uses the whole stack → All in 100');
});

test('F4-1 actionAmounts: a real short stack is still clamped (Call 100 all-in) and PLO max is "Raise to" with chips behind', () => {
  const short = actionAmounts({ canCall: true, canRaise: true, callAmount: 1000, minRaiseTo: 2000, maxRaiseTo: 5000 }, { seats: [{ stack: 100, bet: 0 }] });
  assert.equal(short.callAmt, 100); assert.equal(short.callIsAllIn, true);
  assert.equal(short.allInMax, true, '100 behind with maxRaiseTo >= 100 → any raise is the whole stack');
  const plo = actionAmounts({ canCall: true, canRaise: true, callAmount: 0.35, minRaiseTo: 0.8, maxRaiseTo: 1.3 }, { seats: [{ stack: 9.95, bet: 0.05 }] });
  assert.equal(plo.allInMax, false, 'PLO pot-limit max 1.30 with 9.95 behind → Raise to 1.30, never All in');
  const allin = actionAmounts({ canCall: true, canRaise: true, callAmount: 0, minRaiseTo: 2, maxRaiseTo: 3 }, { seats: [{ stack: 3, bet: 0 }] });
  assert.equal(allin.allInMax, true, 'raising to the maximum equals the whole stack → All in 3');
});

test('F4-1 actionAmounts: a MISSING hero stack falls back to the full call due without an all-in label (never 0 / infinite)', () => {
  const legal = { canCall: true, canRaise: true, callAmount: 49.5, minRaiseTo: 99.5, maxRaiseTo: 150.5 };
  for (const state of [undefined, null, {}, { seats: [] }, { seats: [{}] }, { seats: [{ stack: null, bet: 0.5 }] }, { seats: [{ stack: 'x', bet: 0.5 }] }]) {
    const a = actionAmounts(legal, state);
    assert.equal(a.haveStack, false, `state ${JSON.stringify(state)} has no usable stack`);
    assert.equal(a.callAmt, 49.5, 'full call due');
    assert.equal(a.callIsAllIn, false, 'no all-in label on a missing stack');
    assert.equal(a.allInMax, false, 'no all-in preset on a missing stack');
    assert.equal(Number.isFinite(a.heroStack), false);
  }
});

test('F4-1 guest turn: the guest HUD gets the guest\'s own stack and street bet (real LanGuestSession + real actionAmounts)', async () => {
  const { g, hud, sent } = makeGuest();
  g.stacks = [100, 99.5, 99];
  g.onHostMessage({ t: 'ev', e: 'handStart', p: { handNo: 1, button: 0, sb: 0.5, bb: 1, ante: 0, board: [] } });
  g.onHostMessage({ t: 'ev', e: 'blinds', p: { posts: [{ seat: 1, amount: 0.5 }, { seat: 2, amount: 1 }], pot: 0, maxBet: 1 } });
  g.onHostMessage({ t: 'ev', e: 'hole', p: { seat: 1, cards: ['As', 'Kd'], count: 2 } });
  g.onHostMessage({ t: 'ev', e: 'turn', p: { seat: 1, legal: { canCheck: false, canCall: true, canRaise: true, canFold: true, callAmount: 49.5, minRaiseTo: 99.5, maxRaiseTo: 100, raiseUnit: 1 } } });
  await wait(40);
  assert.ok(hud.showActions.length >= 1, 'showAction called for the guest turn');
  const last = hud.showActions[hud.showActions.length - 1];
  assert.equal(last.state.seats[0].stack, 99, 'the guest passes its own stack (99.50 before the post − 0.50 SB = 99)');
  assert.equal(last.state.seats[0].bet, 0.5, 'and its current street bet');
  const a = actionAmounts(last.legal, last.state);
  assert.equal(a.callAmt, 49.5, 'Call $49.50 (review repro: was $0.00 all-in)');
  assert.equal(a.callIsAllIn, false);
  // hero acting still goes through the send seam as a plain call
  const p = g.heroAct('call');
  assert.equal(sent.length, 1); assert.deepEqual({ t: sent[0].t, action: sent[0].action }, { t: 'act', action: 'call' });
  await p; await wait(10);
  assert.equal(g.qErrors.length, 0, g.qErrors.join('; '));
  g.closed = true;
});

test('F4-1 guest turn: when the guest stack is unknown the HUD state carries null → full call due, no all-in label', async () => {
  const { g, hud } = makeGuest();
  g.stacks[1] = null;
  g.onHostMessage({ t: 'ev', e: 'handStart', p: { handNo: 1, button: 0, sb: 0.5, bb: 1, ante: 0, board: [] } });
  g.onHostMessage({ t: 'ev', e: 'turn', p: { seat: 1, legal: { canCall: true, canRaise: true, canFold: true, callAmount: 49.5, minRaiseTo: 99.5, maxRaiseTo: 150.5 } } });
  await wait(30);
  const last = hud.showActions[hud.showActions.length - 1];
  assert.equal(last.state.seats[0].stack, null);
  const a = actionAmounts(last.legal, last.state);
  assert.equal(a.callAmt, 49.5); assert.equal(a.callIsAllIn, false); assert.equal(a.allInMax, false);
  g.closed = true;
});

// (the real HUD label is exercised in the Electron harness mttfix G: 'Call $49.50', PLO 'Raise to …')

test('F4-1 sit-out toggle in the guest never wipes the active guest turn (no showBetween, action panel stays)', async () => {
  const { g, hud, sent } = makeGuest();
  g.stacks = [100, 99.5, 99];
  g.onHostMessage({ t: 'ev', e: 'handStart', p: { handNo: 1, button: 0, sb: 0.5, bb: 1, ante: 0, board: [] } });
  g.onHostMessage({ t: 'ev', e: 'blinds', p: { posts: [{ seat: 1, amount: 0.5 }, { seat: 2, amount: 1 }], pot: 0, maxBet: 1 } });
  g.onHostMessage({ t: 'ev', e: 'hole', p: { seat: 1, cards: ['As', 'Kd'], count: 2 } });
  g.onHostMessage({ t: 'ev', e: 'turn', p: { seat: 1, legal: { canCheck: false, canCall: true, canRaise: true, canFold: true, callAmount: 0.5, minRaiseTo: 2, maxRaiseTo: 100 } } });
  await wait(40);
  const before = hud.showActions.length;
  assert.equal(g.waitingHero !== null, true, 'the guest is waiting for its own action');
  assert.equal(typeof g.hud.onSitOut, 'function', 'the strip toggle is bound');
  g.hud.onSitOut();
  await wait(20);
  assert.equal(hud.betweenCalls.length, 0, 'the sit-out toggle must NOT call showBetween on a guest');
  assert.equal(hud.showActions.length, before, 'no re-render / no clear of the action panel');
  assert.equal(g.closed, false);
  assert.equal(g.qErrors.length, 0, g.qErrors.join('; '));
  // the guest can still act right after (the turn is still live)
  const p = g.heroAct('call');
  await p; await wait(10);
  assert.equal(sent.some((o) => o.t === 'act' && o.action === 'call'), true, 'the call went out after the toggle click');
  g.closed = true;
});

// ════════════════════════════════════════════════════════════════════════════
// 3. LAN show / reveal
// ════════════════════════════════════════════════════════════════════════════
test('F4-4 guest onReveal: public cards of the host/bot become visible; own seat skipped; repeats ignored', async () => {
  const { g, hud } = makeGuest();
  const calls = [];
  g.w = async (name, ...a) => { calls.push([name, ...a]); };
  g.onHostMessage({ t: 'ev', e: 'handStart', p: { handNo: 1, button: 0, sb: 0.5, bb: 1, ante: 0, board: [] } });
  g.onHostMessage({ t: 'ev', e: 'reveal', p: { reason: 'show', seats: [{ seat: 0, cards: ['Ah', 'Ad'] }] } });
  await wait(30);
  const rh = calls.filter((c) => c[0] === 'revealHole');
  assert.equal(rh.length, 1, 'one revealHole for the host seat');
  assert.equal(rh[0][1], g.v(0), 'visual seat of the host from the guest\'s point of view');
  assert.deepEqual(rh[0][2], ['Ah', 'Ad']);
  assert.equal(g.publicRevealed.has(0), true);
  assert.ok(hud.chat.some((c) => /Host shows/.test(String(c.text))), `chat: ${JSON.stringify(hud.chat.slice(-2))}`);
  // a repeat of the same reveal does nothing
  g.onHostMessage({ t: 'ev', e: 'reveal', p: { reason: 'show', seats: [{ seat: 0, cards: ['Ah', 'Ad'] }] } });
  await wait(20);
  assert.equal(calls.filter((c) => c[0] === 'revealHole').length, 1, 'no duplicate reveal');
  // own seat in a reveal → no world call (own cards are already face-up locally)
  g.onHostMessage({ t: 'ev', e: 'reveal', p: { reason: 'show', seats: [{ seat: 1, cards: ['As', 'Kd'] }] } });
  await wait(20);
  assert.equal(calls.filter((c) => c[0] === 'revealHole' && c[1] === g.v(1)).length, 0);
  assert.equal(g.publicRevealed.has(1), true);
  const d = g.getDebugState();
  assert.equal(d.leaks, 0, JSON.stringify(d.leakDetails));
  g.closed = true;
});

test('F4-4 guest show choice: after a won hand without showdown the guest gets Show / Don\'t show; default is don\'t show', async () => {
  const { g, hud, sent } = makeGuest();
  g.onHostMessage({ t: 'ev', e: 'handStart', p: { handNo: 1, button: 0, sb: 0.5, bb: 1, ante: 0, board: [] } });
  g.onHostMessage({ t: 'ev', e: 'hole', p: { seat: 1, cards: ['As', 'Kd'], count: 2 } });
  g.onHostMessage({ t: 'ev', e: 'handEnd', p: { handNo: 1, winners: [{ seat: 1, amount: 50 }], stacks: [50, 150, 100], wentToShowdown: false, reveals: [] } });
  await wait(40);
  assert.equal(g.getDebugState().showPending, true, 'the guest is offered the show choice');
  const m = hud.results[hud.results.length - 1];
  assert.ok(m && m.showChoice === true, 'the real result panel model carries showChoice');
  assert.match(m.title, /You win \$50/);
  assert.deepEqual(m.hero.cards, ['As', 'Kd']);
  assert.equal(sent.filter((o) => o.t === 'show').length, 0, 'nothing sent yet');
  // default: don't show
  g.answerShowChoice(false);
  await wait(10);
  assert.equal(g.getDebugState().showPending, false);
  assert.deepEqual(g.lastShowChoice, { handNo: 1, show: false });
  assert.equal(sent.filter((o) => o.t === 'show').length, 0);
  assert.equal(hud.resolved[hud.resolved.length - 1].shown, false);
  assert.ok(hud.chat.some((c) => /doesn't show/.test(String(c.text))));
  g.closed = true;
});

test('F4-4 guest show choice: Show asks the host and resolves the panel face-up; an unanswered choice defaults to don\'t show at the next hand', async () => {
  const { g, hud, sent } = makeGuest();
  g.onHostMessage({ t: 'ev', e: 'handStart', p: { handNo: 2, button: 0, sb: 0.5, bb: 1, ante: 0, board: [] } });
  g.onHostMessage({ t: 'ev', e: 'hole', p: { seat: 1, cards: ['Qh', 'Qs'], count: 2 } });
  g.onHostMessage({ t: 'ev', e: 'handEnd', p: { handNo: 2, winners: [{ seat: 1, amount: 12 }], stacks: [50, 150, 100], wentToShowdown: false, reveals: [] } });
  await wait(40);
  assert.equal(g.getDebugState().showPending, true);
  assert.equal(g.answerShowChoice(true), true);
  await wait(10);
  assert.deepEqual(sent.filter((o) => o.t === 'show').map((o) => ({ t: o.t, handNo: o.handNo })), [{ t: 'show', handNo: 2 }]);
  // F5: nothing is confirmed yet — the panel turns face-up ("You show") only when the host answers with the
  // public reveal for our own seat; a request the host never processed is never claimed
  assert.equal(hud.resolved.length, 0, 'no confirmation before the host answers');
  assert.equal(g.getDebugState().pendingShowAck, true);
  assert.equal(g.lastShowChoice, null);
  g.onHostMessage({ t: 'ev', e: 'reveal', p: { reason: 'show', seats: [{ seat: 1, cards: ['Qh', 'Qs'] }] } });
  await wait(40);
  const r = hud.resolved[hud.resolved.length - 1];
  assert.equal(r.shown, true); assert.deepEqual(r.cards, ['Qh', 'Qs']);
  assert.deepEqual(g.lastShowChoice, { handNo: 2, show: true });
  assert.equal(g.getDebugState().pendingShowAck, false);
  // second time: the choice stays pending and the next hand silently resolves it as don't show
  g.onHostMessage({ t: 'ev', e: 'handStart', p: { handNo: 3, button: 1, sb: 0.5, bb: 1, ante: 0, board: [] } });
  g.onHostMessage({ t: 'ev', e: 'hole', p: { seat: 1, cards: ['Jh', 'Jd'], count: 2 } });
  await wait(30);
  g.onHostMessage({ t: 'ev', e: 'handEnd', p: { handNo: 3, winners: [{ seat: 1, amount: 12 }], stacks: [50, 150, 100], wentToShowdown: false, reveals: [] } });
  await wait(40);
  assert.equal(g.getDebugState().showPending, true);
  const sendsBefore = sent.length;
  g.onHostMessage({ t: 'ev', e: 'handStart', p: { handNo: 4, button: 1, sb: 0.5, bb: 1, ante: 0, board: [] } });
  await wait(40);
  assert.equal(g.getDebugState().showPending, false);
  assert.deepEqual(g.lastShowChoice, { handNo: 3, show: false });
  assert.equal(sent.slice(sendsBefore).filter((o) => o.t === 'show').length, 0, 'no show request at the next hand');
  g.closed = true;
});

test('F4-4 host lanClientShow: only the fold-out winner may show; the reveal is broadcast to every client; no leak', async () => {
  const sent = [];
  const clients = [{ clientId: 'c1', seat: 1, name: 'GuestA', flag: 'gb', avatar: null }, { clientId: 'c2', seat: 2, name: 'GuestB', flag: 'de', avatar: null }];
  const lanHost = { clients: clients.map((c) => ({ ...c })), fillBots: false, send: (id, obj) => sent.push([id, obj]), broadcast: (obj) => sent.push(['*', obj]), stop: () => {} };
  const fakeWorld = makeFakeWorld();
  const sess = await makeLanHost({ clients: clients.map((c) => ({ ...c })), lanHost, world: fakeWorld, buyIn: 100 });
  clearTimeout(sess.nextHandTimer);
  await wait(20);
  assert.equal(sess.isLanHost, true);
  sess.heroAuto = () => ({ action: 'fold' }); sess.heroAutoDelay = 10;
  sess.showDecisionMs = 20; sess.botShowChance = 0;
  sess.startNextHand();
  await waitForCond(() => sess.remoteWait && sess.remoteWait.seat === 1, 3000, 'guest seat 1 to act');
  sess.resolveRemote('fold');                                  // host (button) folded, SB folds → BB (GuestB, seat 2) wins
  await waitHandDone(sess);
  await wait(80);
  // hero folded → the winner is the BB (seat 2, GuestB) — not seat 1
  const model = sess.getDebugState().result;
  const winnerSeat = model && model.pots && model.pots[0] && model.pots[0].winners && model.pots[0].winners[0] && model.pots[0].winners[0].seat;
  assert.equal(sess.lanClientShow(1), false, 'a non-winner cannot show');
  const before = sent.length;
  const ok = sess.lanClientShow(winnerSeat);
  assert.equal(ok, true, `the fold-out winner (seat ${winnerSeat}) may show`);
  const cards = sess.botHoles.get(winnerSeat).slice();
  const reveals = sent.slice(before).filter(([, o]) => o && o.t === 'ev' && o.e === 'reveal');
  assert.equal(reveals.length, 2, 'the reveal goes to every client (c1 and c2)');
  assert.deepEqual(reveals.map(([id]) => id).sort(), ['c1', 'c2']);
  assert.deepEqual(reveals[0][1].p, { reason: 'show', seats: [{ seat: winnerSeat, cards }] });
  assert.equal(reveals[0][1].p.seats[0].seat, winnerSeat);
  // no other message with the winner's hole cards left the host (only the public reveal carries them)
  const other = sent.slice(before).filter(([, o]) => o && !(o.t === 'ev' && o.e === 'reveal') && JSON.stringify(o).includes(`"cards":["${cards[0]}","${cards[1]}"]`));
  assert.equal(other.length, 0, `cards leaked outside the reveal: ${JSON.stringify(other).slice(0, 200)}`);
  assert.ok(sess.shownSeats.has(winnerSeat));
  assert.ok(sess.hud.chat.some((c) => /Guest[AB] shows/.test(String(c.text))));
  // a second request is idempotent: no second world reveal / chat line, the reveal is simply repeated
  const before2 = sent.length;
  assert.equal(sess.lanClientShow(winnerSeat), true);
  assert.equal(sent.slice(before2).filter(([, o]) => o && o.t === 'ev' && o.e === 'reveal').length, 2);
  assert.equal(fakeWorld.revealCalls.length, 1);
  assert.equal(sess.hud.chat.filter((c) => / shows$/.test(String(c.text))).length, 1);
  sess.closed = true; clearTimeout(sess.nextHandTimer); sess.stopHeroTimer();
});

// ════════════════════════════════════════════════════════════════════════════
// 2. MTT-deep: the outsider pool never strands (F4 blocker 2)
// ════════════════════════════════════════════════════════════════════════════
test('F4-2 MttField: when the last outsider busts the pool is shared by the locals; conservation holds', () => {
  const f = new MttField({ entrants: 16, seats: 10, startStack: 3000, prizeFor: () => 0 });
  f.initLocal(Array.from({ length: 10 }, (_, i) => ({ name: 'L' + i, stack: 3000 })));
  assert.equal(f.outsiders, 6); assert.equal(f.totalChips(), 18000);
  f.outsideEliminate(3, (i) => 'O' + i);
  assert.equal(f.outsiders, 3, 'not the last one yet');
  assert.equal(f.totalChips(), 18000, 'pool untouched while outsiders remain');
  assert.deepEqual(f.takeAbsorb(), []);
  f.outsideEliminate(3, (i) => 'O' + i);
  assert.equal(f.outsiders, 0);
  assert.equal(f.totalChips(), 0, 'the pool is handed out, nothing stranded');
  const adds = f.takeAbsorb();
  assert.equal(adds.length, 10, 'every alive local shares in the pool');
  assert.equal(adds.reduce((a, x) => a + x.add, 0), 18000, 'the whole pool is distributed');
  assert.ok(adds.every((x) => x.add === 1800), 'equal stacks → equal share');
  const local = [...f.local.values()].reduce((a, r) => a + (r.alive ? r.stack : 0), 0);
  assert.equal(local, 48000, 'all 48,000 chips are with the players left');
  assert.equal(f.totalChips(), 0);
  const places = f.eliminations.map((e) => e.place);
  assert.deepEqual(places, [16, 15, 14, 13, 12, 11], 'each bust gets its own place');
});

test('F4-2 MttField: uneven stacks get the pool proportional (largest remainder, sum exact); the pool never strands', () => {
  const f = new MttField({ entrants: 10, seats: 4, startStack: 3000, prizeFor: () => 0 });
  f.initLocal([{ name: 'A', stack: 3000 }, { name: 'B', stack: 3000 }, { name: 'C', stack: 3000 }, { name: 'D', stack: 3000 }]);
  assert.equal(f.outsiders, 6); assert.equal(f.totalChips(), 18000);
  f.outsideEliminate(3, (i) => 'O' + i);                       // 3 outsiders bust → 3 left, pool 18,000
  assert.equal(f.outsiders, 3); assert.equal(f.totalChips(), 18000);
  f.settleHand({ stacks: [0, 6000, 3000, 3000], preStacks: [3000, 3000, 3000, 3000] });   // A busts, B doubles up
  const sum = () => [...f.local.values()].reduce((a, r) => a + (r.alive ? r.stack : 0), 0);
  assert.equal(sum(), 12000, 'locals hold 12,000');
  assert.equal(sum() + f.totalChips(), 30000, 'conservation: 10 × 3,000');
  f.outsideEliminate(2, (i) => 'O' + i);                       // 2 more bust → 1 outsider left with the 18,000 pool
  assert.equal(f.outsiders, 1); assert.equal(f.totalChips(), 18000);
  assert.equal(f.refill(0, { name: 'R1', stack: 9000 }), true);   // the last outsider joins with 9,000 → nobody outside
  assert.equal(f.outsiders, 0);
  assert.equal(f.totalChips(), 0, 'the remaining 9,000 stayed in the field (absorbed by the locals)');
  const adds = f.takeAbsorb();
  assert.equal(adds.reduce((a, x) => a + x.add, 0), 9000, 'the whole remainder is distributed');
  assert.equal(Math.round(adds.reduce((a, x) => a + x.add, 0) * 100) / 100, 9000);
  assert.equal(sum(), 30000, 'all 30,000 chips are with the players left');
  const big = adds.find((a) => a.seat === 0).add;
  for (const a of adds) if (a.seat !== 0) assert.ok(big >= a.add, `proportional share (seat 0 ${big} vs seat ${a.seat} ${a.add})`);
  assert.equal(f.takeAbsorb().length, 0, 'takeAbsorb clears');
  assert.equal(f.totalChips(), 0);
});

test('F4-2 session: the last outsider busting hands the pooled chips to the real table seats (conservation)', async () => {
  const { session } = await makeSession({ kind: 'mtt', seats: 6, entrants: 10, startStack: 3000, blindSchedule: [{ level: 1, sb: 25, bb: 50, ante: 0, secs: 300 }] });
  const fm = session.mttFieldModel;
  assert.equal(fm.entrants, 10); assert.equal(fm.outsiders, 4); assert.equal(fm.totalChips(), 12000);
  // as if three outsiders already busted: one left holding the whole 12,000 pool
  fm.outsiders = 1; fm.outChips = 12000;
  session.mtt.outsideEliminations = () => 1;              // pacing roll: this hand one outsider busts
  session.bots.get(1).bot.decide = okDecide;
  session.heroAuto = okDecide; session.heroAutoDelay = 5;
  const before = session.table.getState().seats.map((s) => (s ? s.stack : 0));
  const sumBefore = before.reduce((a, x) => a + (Number(x) || 0), 0);
  const n = session.mttOutsideBusts();
  assert.equal(n, 1, 'one outsider bust processed');
  assert.equal(fm.outsiders, 0);
  assert.equal(fm.totalChips(), 0, 'no chips left in the outsider pool');
  const after = session.table.getState().seats.map((s) => (s ? s.stack : 0));
  const sumAfter = after.reduce((a, x) => a + (Number(x) || 0), 0);
  assert.equal(sumAfter, sumBefore + 12000, 'every pooled chip landed on the table');
  assert.ok(session.hud.chat.some((c) => /12,?000 chips are shared/.test(String(c.text))), JSON.stringify(session.hud.chat.slice(-2)));
  const e = fm.eliminations[fm.eliminations.length - 1];
  assert.equal(e.origin, 'outside'); assert.equal(e.place, 7, '6 locals + 1 outsider → the outsider finishes 7th');
  assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
});

// ════════════════════════════════════════════════════════════════════════════
// 4. G1: the world pot right after collectBets (before the flop) is 230, not 1,130
// ════════════════════════════════════════════════════════════════════════════
test('F4-6 G1: right after collectBets (before the flop deal) the world pot is 230 — the refund really lowered the world bet', async () => {
  const { session, world } = await makeSession({
    kind: 'mtt', seats: 5, entrants: 5, startStack: 100000, startStacks: [100, 100000, 100000, 100000, 100000],
    blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 300 }],
  });
  for (const s of [1, 2, 4]) session.bots.get(s).bot.decide = () => ({ action: 'fold' });
  session.bots.get(3).bot.decide = (st, legal) => (legal.canRaise ? { action: 'raise', amount: 1000 } : { action: 'fold' });
  session.heroAuto = (legal) => (legal.canCall ? { action: 'call' } : { action: 'fold' }); session.heroAutoDelay = 5;
  const snap = [];
  const origCollect = world.collectBets.bind(world);
  world.collectBets = () => {
    snap.push({ bets: (world.bets || []).map((b) => Number(b) || 0), labels: (world.labels || []).map((b) => Number(b) || 0), potBefore: world.potAmount, boardBefore: (world.board || []).length });
    origCollect();
    snap[snap.length - 1].potAfter = world.potAmount;
    snap[snap.length - 1].boardAfter = (world.board || []).length;
  };
  const origDealBoard = world.dealBoard.bind(world);
  world.dealBoard = (cards) => { if (snap.length) snap[snap.length - 1].boardDealtInBoardCall = (cards || []).length; return origDealBoard(cards); };
  await dealHand(session); await waitHandDone(session);
  assert.ok(snap.length >= 1, 'collectBets happened');
  const flop = snap[0];
  assert.equal(flop.bets[3], 100, `the raiser's world bet was lowered to the matched 100 before collecting (was 1,000): ${JSON.stringify(flop.bets)}`);
  assert.equal(flop.bets[0], 100, 'the short all-in caller (hero) has 100 in front');
  assert.equal(flop.bets[1], 10, 'SB 10'); assert.equal(flop.bets[2], 20, 'BB 20');
  assert.equal(flop.boardBefore, 0, 'measured before the flop is on the board');
  assert.equal(flop.potAfter, 230, `world pot directly after collectBets is 230, not 1,130 (was ${flop.potAfter})`);
  assert.equal(session.lastWinInfo.amount, 230);
  assert.equal(world.winInfo.amount, 230);
  assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
  session.closed = true; clearTimeout(session.nextHandTimer); session.stopHeroTimer();
});

async function waitForCond(fn, timeout, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { if (fn()) return true; await wait(10); }
  throw new Error('timeout: ' + label);
}

test.after(() => { try { closeAllSessions(); } catch (e) { /* ignore */ } });
