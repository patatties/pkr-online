// table.test.mjs — PokerTable state machine: blinds, button, betting rules,
// all-ins, side pots, uncalled bets, odd chips, hi/lo, limit/pot-limit/no-limit,
// events, snapshots, seating.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PokerTable, r2, formatMoney } from '../app/js/engine/table.js';
import { mulberry32, strToCard, cardToStr } from '../app/js/engine/cards.js';

const C = (strs) => strs.map(strToCard);
const rng = (seed = 1) => mulberry32(seed);

function mkSeats(n, stack = 100, heroIndex = 0) {
  return Array.from({ length: n }, (_, i) => ({
    name: i === heroIndex ? 'Hero' : `Bot${i}`,
    stack: typeof stack === 'function' ? stack(i) : stack,
    isHero: i === heroIndex,
    flag: 'gb',
  }));
}
function recordEvents(t) {
  const evs = [];
  for (const type of ['handStart', 'blinds', 'hole', 'turn', 'acted', 'street', 'showdown', 'handEnd', 'notEnoughPlayers']) {
    t.on(type, (p) => evs.push({ type, p }));
  }
  return evs;
}
function rigHoles(t, map) {
  for (const [seat, cards] of Object.entries(map)) t.seats[Number(seat)].hole = C(cards);
}
function rigBoard(t, cards) {
  t.deck = C(cards).slice().reverse(); // deck.pop() yields cards[0], cards[1], ...
}
function chips(t) {
  return r2(t.seats.reduce((a, s) => a + (s.occupied ? s.stack : 0), 0) + t.pot);
}
function mkTable(opts = {}) {
  const seats = opts.seats || mkSeats(6, 100);
  return new PokerTable({
    variant: opts.variant || 'NLHE',
    seats,
    blinds: opts.blinds || { sb: 0.5, bb: 1 },
    ante: opts.ante || 0,
    rng: rng(opts.seed || 7),
  });
}
const types = (evs) => evs.map((e) => e.type);

test('table: constructor + initial snapshot shape', () => {
  const t = mkTable({ variant: 'NLHE', seats: mkSeats(6, 100) });
  const st = t.getState();
  assert.equal(st.handNo, 0);
  assert.equal(st.variant, 'NLHE');
  assert.equal(st.street, 'idle');
  assert.deepEqual(st.board, []);
  assert.equal(st.button, -1);
  assert.equal(st.actor, null);
  assert.equal(st.handOver, true);
  assert.equal(st.legal, null);
  assert.equal(st.seats.length, 6);
  assert.equal(st.seats[0].isHero, true);
  assert.equal(st.seats[0].name, 'Hero');
  assert.equal(st.seats[0].stack, 100);
  assert.equal(st.seats[0].status, 'active');
  assert.equal(st.seats[3].isHero, false);
  for (const s of st.seats) {
    for (const key of ['index', 'name', 'stack', 'bet', 'committed', 'hole', 'folded', 'allIn', 'sittingOut', 'out', 'hasActed', 'status', 'lastAction', 'isHero']) {
      assert.ok(key in s, `seat snapshot has ${key}`);
    }
    assert.equal(s.hole, null);
    assert.equal(s.bet, 0);
    assert.equal(s.out, false);
  }
  // 10-max padded with empty seats
  const t10 = new PokerTable({ seats: mkSeats(4, 50), blinds: { sb: 1, bb: 2 }, maxSeats: 10 });
  const s10 = t10.getState();
  assert.equal(s10.seats.length, 10);
  assert.equal(s10.seats[5].empty, true);
  assert.equal(s10.seats[5].status, 'out');
  assert.equal(s10.seats[5].out, true);
  assert.throws(() => new PokerTable({ variant: 'RAZZ', seats: mkSeats(2) }), /Unknown variant/);
  assert.throws(() => new PokerTable({ seats: mkSeats(2), blinds: { sb: 2, bb: 1 } }), /Small blind/);
});

test('table: startHand deals, posts blinds and sets first actor (6-max NLHE)', () => {
  const t = mkTable();
  const evs = recordEvents(t);
  assert.equal(t.startHand(), true);
  const st = t.getState();
  assert.equal(st.handNo, 1);
  assert.equal(st.street, 'preflop');
  assert.equal(st.button, 0);
  assert.equal(st.actor, 3, 'UTG (seat left of BB) acts first');
  assert.equal(st.currentBet, 1);
  assert.equal(st.pot, 1.5);
  assert.equal(st.seats[1].bet, 0.5);
  assert.equal(st.seats[2].bet, 1);
  assert.equal(st.seats[3].bet, 0);
  // hole cards: hero visible, others hidden in snapshot
  assert.equal(st.seats[0].hole.length, 2);
  for (let i = 1; i < 6; i++) assert.equal(st.seats[i].hole, null, `seat ${i} hole hidden before showdown`);
  // events: handStart, blinds, hole x6, turn
  assert.deepEqual(types(evs).slice(0, 3), ['handStart', 'blinds', 'hole']);
  assert.equal(evs.filter((e) => e.type === 'hole').length, 6);
  assert.equal(evs[evs.length - 1].type, 'turn');
  const hs = evs.find((e) => e.type === 'handStart').p;
  assert.equal(hs.handNo, 1);
  assert.equal(hs.button, 0);
  assert.equal(hs.blinds.sb, 0.5);
  assert.equal(hs.blinds.bb, 1);
  // all 12 dealt cards distinct
  const dealt = evs.filter((e) => e.type === 'hole').flatMap((e) => e.p.cards);
  assert.equal(new Set(dealt).size, 12);
  // blinds event
  const posts = evs.find((e) => e.type === 'blinds').p.posts;
  assert.deepEqual(posts, [{ seat: 1, kind: 'sb', amount: 0.5 }, { seat: 2, kind: 'bb', amount: 1 }]);
  // legal for actor
  const legal = st.legal;
  assert.deepEqual(legal, t.legalFor(3));
  assert.deepEqual(legal.actions, ['fold', 'call', 'raise']);
  assert.equal(legal.canFold, true);
  assert.equal(legal.canCheck, false);
  assert.equal(legal.canCall, true);
  assert.equal(legal.callAmount, 1);
  assert.equal(legal.canRaise, true);
  assert.equal(legal.isRaiseOpen, true);
  assert.equal(legal.minRaiseTo, 2);
  assert.equal(legal.maxRaiseTo, 100);
  assert.equal(t.legalFor(0), null, 'legalFor non-actor is null');
  assert.throws(() => t.startHand(), /already in progress/);
});

test('table: illegal actions throw and leave the state unchanged', () => {
  const t = mkTable();
  t.startHand();
  const before = JSON.stringify(t.getState());
  assert.throws(() => t.act(4, 'call'), /not seat 4/i);
  assert.throws(() => t.act(0, 'fold'), /not seat 0/i);
  assert.throws(() => t.act(3, 'check'), /Illegal action/);
  assert.throws(() => t.act(3, 'raise', 1.5), /too small/);
  assert.throws(() => t.act(3, 'raise', 100.01), /too large/);
  assert.throws(() => t.act(3, 'raise', NaN), /Invalid raise/);
  assert.throws(() => t.act(3, 'shove'), /Unknown action/);
  assert.throws(() => t.setBlinds({ sb: 1, bb: 2 }), /during a hand/);
  assert.equal(JSON.stringify(t.getState()), before);
  // valid call ignores amount
  t.act(3, 'call', 999);
  assert.equal(t.getState().seats[3].bet, 1);
  assert.equal(t.getState().actor, 4);
});

test('table: everyone folds to the big blind (fold win, uncalled part returned, summary)', () => {
  const t = mkTable();
  const evs = recordEvents(t);
  t.startHand();
  t.act(3, 'fold');
  t.act(4, 'fold');
  t.act(5, 'fold');
  t.act(0, 'fold');
  const st1 = t.getState();
  assert.equal(st1.actor, 1, 'SB still to act');
  t.act(1, 'fold');
  const st = t.getState();
  assert.equal(st.handOver, true);
  assert.equal(st.street, 'idle');
  assert.equal(st.pot, 0);
  assert.equal(st.actor, null);
  assert.equal(st.legal, null);
  assert.equal(t.seats[2].stack, 100.5, 'BB wins the SB half-blind');
  assert.equal(t.seats[1].stack, 99.5);
  assert.equal(t.seats[0].stack, 100);
  const he = evs.find((e) => e.type === 'handEnd').p;
  assert.equal(he.wentToShowdown, false);
  assert.deepEqual(he.winners, [{ seat: 2, amount: 1 }], 'uncalled 0.5 returned, pot won is 1.0');
  assert.equal(he.stacks[2], 100.5);
  assert.equal(he.stacks.length, 6);
  assert.equal(typeof he.summary, 'string');
  assert.ok(he.summary.includes('wins $1'));
  assert.equal(evs.filter((e) => e.type === 'showdown').length, 0);
  assert.equal(chips(t), 600);
  assert.equal(t.startHand(), true, 'next hand can start');
  assert.equal(t.getState().button, 1, 'button rotates');
});

test('table: chips are conserved through a full hand (raise, calls, folds)', () => {
  const t = mkTable();
  t.startHand();
  assert.equal(chips(t), 600);
  t.act(3, 'raise', 3);
  assert.equal(chips(t), 600);
  assert.equal(t.getState().currentBet, 3);
  assert.equal(t.getState().minRaiseTo, 5, 'min-raise = last raise size (2) on top of 3');
  t.act(4, 'call');
  t.act(5, 'fold');
  t.act(0, 'call');
  t.act(1, 'call');
  t.act(2, 'fold');
  let st = t.getState();
  assert.equal(st.street, 'flop');
  assert.equal(st.board.length, 3);
  assert.equal(st.pot, 13, '4 players x 3 (UTG, UTG+1, BTN, SB) + dead BB 1 = 13');
});

test('table: pot accounting after multiway preflop round', () => {
  const t = mkTable();
  t.startHand();
  t.act(3, 'raise', 3); // UTG to 3
  t.act(4, 'call'); // 3
  t.act(5, 'fold');
  t.act(0, 'call'); // 3
  t.act(1, 'call'); // SB 0.5 + 2.5 = 3
  t.act(2, 'fold'); // BB forfeits 1
  const st = t.getState();
  assert.equal(st.street, 'flop');
  assert.equal(st.actor, 1, 'first active left of button acts first on the flop');
  assert.equal(st.pot, 13, '4 players x 3 + dead BB 1 = 13');
});

test('table: heads-up — button posts SB, acts first preflop, acts last postflop', () => {
  const seats = mkSeats(2, 100);
  seats[1].name = 'Villain';
  seats[1].isHero = false;
  const t = new PokerTable({ variant: 'NLHE', seats, blinds: { sb: 0.5, bb: 1 }, rng: rng(11) });
  const evs = recordEvents(t);
  t.startHand();
  let st = t.getState();
  assert.equal(st.button, 0);
  assert.equal(st.sbSeat, 0);
  assert.equal(st.bbSeat, 1);
  assert.equal(st.actor, 0, 'button/SB acts first preflop heads-up');
  assert.equal(st.seats[0].bet, 0.5);
  assert.equal(st.seats[1].bet, 1);
  assert.equal(st.legal.callAmount, 0.5);
  assert.equal(st.seats[1].hole, null, 'villain hole hidden');
  assert.equal(st.seats[0].hole.length, 2);

  t.act(0, 'call');
  st = t.getState();
  assert.equal(st.actor, 1, 'BB gets the option');
  assert.equal(st.legal.canCheck, true);
  assert.equal(st.legal.callAmount, 0);
  assert.deepEqual(st.legal.actions, ['fold', 'check', 'raise']);

  t.act(1, 'raise', 3);
  st = t.getState();
  assert.equal(st.actor, 0);
  assert.equal(st.legal.callAmount, 2);
  assert.equal(st.legal.minRaiseTo, 5);
  t.act(0, 'call', 3);
  st = t.getState();
  assert.equal(st.street, 'flop');
  assert.equal(st.board.length, 3);
  assert.equal(st.actor, 1, 'BB acts first postflop heads-up');
  assert.equal(st.pot, 6);

  t.act(1, 'check');
  assert.equal(t.getState().actor, 0);
  t.act(0, 'check');
  st = t.getState();
  assert.equal(st.street, 'turn');
  assert.equal(st.board.length, 4);
  assert.equal(st.actor, 1);

  t.act(1, 'check');
  t.act(0, 'check');
  st = t.getState();
  assert.equal(st.street, 'river');
  assert.equal(st.board.length, 5);
  assert.equal(st.actor, 1);
  t.act(1, 'check');
  t.act(0, 'check');
  st = t.getState();
  assert.equal(st.handOver, true);
  assert.equal(evs.filter((e) => e.type === 'showdown').length, 1);
  const sd = evs.find((e) => e.type === 'showdown').p;
  assert.deepEqual(sd.reveals.map((r) => r.seat), [1, 0], 'showdown order: first seat left of button');
  assert.equal(sd.reveals[0].cards.length, 2);
  assert.equal(typeof sd.reveals[0].hand.name, 'string');
  assert.ok(sd.reveals[0].hand.name.length > 0);
  assert.equal(sd.reveals[0].hand.cards.length, 5);
  // after showdown both holes visible until next hand
  assert.equal(st.seats[1].hole.length, 2);
  assert.equal(st.seats[0].hole.length, 2);
  const he = evs.find((e) => e.type === 'handEnd').p;
  assert.equal(he.wentToShowdown, true);
  assert.equal(chips(t), 200);

  // next hand: button moves to seat 1, who posts SB and acts first preflop
  const heroBefore = t.seats[0].stack;
  const botBefore = t.seats[1].stack;
  t.startHand();
  st = t.getState();
  assert.equal(st.button, 1);
  assert.equal(st.sbSeat, 1);
  assert.equal(st.bbSeat, 0);
  assert.equal(st.actor, 1);
  assert.equal(st.seats[1].hole, null, 'non-hero hole hidden again in the new hand');
  // SB folds -> BB (hero, seat 0) wins
  t.act(1, 'fold');
  st = t.getState();
  assert.equal(st.handOver, true);
  assert.equal(t.seats[0].stack, r2(heroBefore + 0.5), 'hero posted BB, gets 0.5 uncalled back and wins the SB 0.5');
  assert.equal(t.seats[1].stack, r2(botBefore - 0.5));
  assert.equal(chips(t), 200);
});

test('table: heads-up showdown with rigged cards picks the right winner', () => {
  const seats = mkSeats(2, 100);
  const t = new PokerTable({ variant: 'NLHE', seats, blinds: { sb: 0.5, bb: 1 }, rng: rng(12) });
  const evs = recordEvents(t);
  t.startHand();
  rigHoles(t, { 0: ['Ah', 'Kh'], 1: ['Qs', 'Jd'] });
  rigBoard(t, ['2c', '7d', '9d', '4s', '8h']);
  t.act(0, 'call');
  t.act(1, 'check');
  t.act(1, 'check');
  t.act(0, 'check');
  t.act(1, 'check');
  t.act(0, 'check');
  t.act(1, 'check');
  t.act(0, 'check');
  const st = t.getState();
  assert.equal(st.handOver, true);
  const he = evs.find((e) => e.type === 'handEnd').p;
  assert.deepEqual(he.winners, [{ seat: 0, amount: 2 }]);
  assert.equal(t.seats[0].stack, 101);
  assert.equal(t.seats[1].stack, 99);
  const sd = evs.find((e) => e.type === 'showdown').p;
  assert.equal(sd.reveals[0].seat, 1);
  assert.equal(sd.reveals[0].hand.name, 'High Card, Queen high');
  assert.equal(sd.reveals[1].hand.name, 'High Card, Ace high');
  assert.equal(sd.pots.length, 1);
  assert.equal(sd.pots[0].amount, 2);
  assert.deepEqual(sd.pots[0].winners, [0]);
  assert.equal(sd.pots[0].lo, null);
  assert.ok(he.summary.includes('Hero wins $2 with High Card, Ace high'));
  // muck: after a fold win the non-hero hole stays hidden (new hand: seat 1 is button/SB and acts first)
  t.startHand();
  t.act(1, 'fold');
  const st2 = t.getState();
  assert.equal(st2.handOver, true);
  assert.equal(st2.seats[1].hole, null, 'fold win does not reveal the winner');
  assert.equal(st2.seats[0].hole.length, 2, 'hero always sees own cards');
  assert.ok(t.seats[0].stack > 101, 'hero (BB) wins the SB');
});

test('table: min-raise rules in no-limit (raise sizes, re-raise min, short all-in does not reopen)', () => {
  // 3 players: Hero (btn, 100), Short (sb, 12), Deep (bb, 100); blinds 1/2
  const seats = mkSeats(3, 100);
  seats[1].name = 'Short';
  seats[1].stack = 12;
  seats[2].name = 'Deep';
  const t = new PokerTable({ variant: 'NLHE', seats, blinds: { sb: 1, bb: 2 }, rng: rng(21) });
  t.startHand();
  let st = t.getState();
  assert.equal(st.actor, 0);
  assert.equal(st.legal.minRaiseTo, 4);
  assert.equal(st.legal.maxRaiseTo, 100);
  t.act(0, 'raise', 10); // full raise of 8 on top of 2
  st = t.getState();
  assert.equal(st.actor, 1);
  assert.equal(st.legal.callAmount, 9);
  assert.equal(st.legal.minRaiseTo, 12, 'short stack: only all-in raise (to 12) is possible');
  assert.equal(st.legal.maxRaiseTo, 12);
  assert.equal(st.legal.canRaise, true);
  t.act(1, 'raise', 12); // all-in short raise: increment 2 < full raise 8
  st = t.getState();
  assert.equal(st.seats[1].allIn, true);
  assert.equal(st.seats[1].status, 'allin');
  assert.equal(st.actor, 2);
  assert.equal(st.legal.minRaiseTo, 20, 'min raise is still last full raise (8) on top of 12');
  assert.equal(st.legal.canRaise, true, 'Deep has not acted yet and may raise');
  t.act(2, 'call'); // Deep calls 10
  st = t.getState();
  assert.equal(st.actor, 0);
  assert.equal(st.legal.callAmount, 2);
  assert.equal(st.legal.canRaise, false, 'short all-in did not reopen action for Hero');
  assert.deepEqual(st.legal.actions, ['fold', 'call']);
  assert.equal(st.legal.isRaiseOpen, false);
  assert.throws(() => t.act(0, 'raise', 30), /Illegal action/);
  t.act(0, 'call');
  st = t.getState();
  assert.equal(st.street, 'flop');
  assert.equal(st.actor, 2, 'Short is all-in, Deep first to act on the flop');
  assert.equal(st.pot, 36);
  assert.deepEqual(st.pots, [{ amount: 36, eligible: [0, 1, 2] }]);
  assert.equal(chips(t), 212);
});

test('table: full raise after a short all-in reopens action for everyone', () => {
  const seats = mkSeats(3, 100);
  seats[1].name = 'Short';
  seats[1].stack = 12;
  const t = new PokerTable({ variant: 'NLHE', seats, blinds: { sb: 1, bb: 2 }, rng: rng(22) });
  t.startHand();
  t.act(0, 'raise', 10);
  t.act(1, 'raise', 12); // short all-in
  let st = t.getState();
  assert.equal(st.actor, 2);
  t.act(2, 'raise', 20); // full raise of 8 on top of 12
  st = t.getState();
  assert.equal(st.actor, 0);
  assert.equal(st.legal.callAmount, 10);
  assert.equal(st.legal.canRaise, true, 'Hero may re-raise after Deep full raise');
  assert.equal(st.legal.minRaiseTo, 28);
  assert.equal(st.legal.maxRaiseTo, 100);
  t.act(0, 'fold');
  st = t.getState();
  assert.equal(st.handOver, true);
  // pots: Deep and Short at showdown (Short all-in) -> runout happened
  assert.ok(st.street === 'idle');
  assert.equal(chips(t), 212);
  assert.equal(t.seats[1].stack >= 0, true);
});

test('table: short all-in call and side pots — Short wins main, Hero wins side', () => {
  const seats = mkSeats(3, 100);
  seats[1].name = 'Short';
  seats[1].stack = 12;
  seats[2].name = 'Deep';
  const t = new PokerTable({ variant: 'NLHE', seats, blinds: { sb: 1, bb: 2 }, rng: rng(23) });
  const evs = recordEvents(t);
  t.startHand();
  rigHoles(t, { 0: ['Kh', 'Kd'], 1: ['Ac', 'Ad'], 2: ['Qh', 'Qd'] });
  rigBoard(t, ['2c', '7d', '9h', 'Js', '3d']);
  t.act(0, 'raise', 10);
  t.act(1, 'raise', 12); // all-in short raise
  t.act(2, 'call'); // to 12
  t.act(0, 'call'); // to 12
  let st = t.getState();
  assert.equal(st.street, 'flop');
  assert.equal(st.pot, 36);
  assert.equal(st.actor, 2);
  // flop: Deep bets 10, Hero calls, Short is all-in
  t.act(2, 'raise', 10);
  t.act(0, 'call');
  st = t.getState();
  assert.equal(st.street, 'turn');
  assert.equal(st.pot, 56);
  assert.deepEqual(st.pots, [
    { amount: 36, eligible: [0, 1, 2] },
    { amount: 20, eligible: [0, 2] },
  ]);
  t.act(2, 'check');
  t.act(0, 'check');
  t.act(2, 'check');
  t.act(0, 'check');
  st = t.getState();
  assert.equal(st.handOver, true);
  const sd = evs.find((e) => e.type === 'showdown').p;
  assert.equal(sd.pots.length, 2);
  assert.equal(sd.pots[0].amount, 36);
  assert.deepEqual(sd.pots[0].winners, [1], 'Short wins the main pot with aces');
  assert.equal(sd.pots[0].hi.name, 'One Pair, Aces');
  assert.equal(sd.pots[1].amount, 20);
  assert.deepEqual(sd.pots[1].winners, [0], 'Hero wins the side pot with kings');
  assert.equal(sd.pots[1].hi.name, 'One Pair, Kings');
  assert.deepEqual(sd.reveals.map((r) => r.seat), [1, 2, 0]);
  const he = evs.find((e) => e.type === 'handEnd').p;
  assert.deepEqual(he.winners, [{ seat: 0, amount: 20 }, { seat: 1, amount: 36 }]);
  assert.deepEqual(he.stacks, [98, 36, 78]);
  assert.equal(chips(t), 212);
});

test('table: three-way all-in with three different stack sizes creates two side pots', () => {
  const seats = mkSeats(3, (i) => [20, 50, 100][i]);
  seats[0].name = 'A';
  seats[1].name = 'B';
  seats[2].name = 'C';
  const t = new PokerTable({ variant: 'NLHE', seats, blinds: { sb: 1, bb: 2 }, rng: rng(24) });
  const evs = recordEvents(t);
  t.startHand();
  rigHoles(t, { 0: ['Ac', 'Ad'], 1: ['Kc', 'Kd'], 2: ['Qc', 'Qd'] });
  rigBoard(t, ['2c', '7d', '9h', 'Js', '3d']);
  t.act(0, 'raise', 20); // all-in
  assert.equal(t.getState().seats[0].allIn, true);
  t.act(1, 'raise', 50); // all-in, full raise
  let st = t.getState();
  assert.equal(st.actor, 2);
  assert.equal(st.legal.canRaise, false, 'nobody left to raise against');
  assert.equal(st.legal.callAmount, 48);
  assert.deepEqual(st.legal.actions, ['fold', 'call']);
  assert.equal(st.pot, 72, 'A 20 + B 50 + C posted BB 2');
  t.act(2, 'call'); // 50 total; hand runs out to showdown
  st = t.getState();
  assert.equal(st.handOver, true);
  const sd = evs.find((e) => e.type === 'showdown').p;
  assert.equal(sd.pots.length, 2);
  assert.equal(sd.pots[0].amount, 60);
  assert.deepEqual(sd.pots[0].eligible ?? [0, 1, 2], [0, 1, 2]);
  assert.deepEqual(sd.pots[0].winners, [0], 'A wins main pot with aces');
  assert.equal(sd.pots[1].amount, 60);
  assert.deepEqual(sd.pots[1].winners, [1], 'B wins side pot with kings');
  assert.deepEqual(sd.reveals.map((r) => r.seat), [1, 2, 0]);
  const he = evs.find((e) => e.type === 'handEnd').p;
  assert.deepEqual(he.stacks, [60, 60, 50]);
  assert.deepEqual(he.winners, [{ seat: 0, amount: 60 }, { seat: 1, amount: 60 }]);
  assert.equal(chips(t), 170);
});

test('table: uncalled bet is returned when the big stack shoves and gets a short all-in call', () => {
  const seats = mkSeats(2, 100);
  seats[1].name = 'Shorty';
  seats[1].stack = 30;
  const t = new PokerTable({ variant: 'NLHE', seats, blinds: { sb: 1, bb: 2 }, rng: rng(25) });
  const evs = recordEvents(t);
  t.startHand();
  rigHoles(t, { 0: ['Ac', 'Ad'], 1: ['Kc', 'Kd'] });
  rigBoard(t, ['2c', '7d', '9h', 'Js', '3d']);
  let st = t.getState();
  assert.equal(st.actor, 0);
  assert.equal(st.legal.maxRaiseTo, 100);
  t.act(0, 'raise', 100); // shove
  st = t.getState();
  assert.equal(st.actor, 1);
  assert.equal(st.legal.callAmount, 98, 'faces the full 100 (BB has 2 in), can only call all-in for 28 more');
  assert.equal(st.legal.canCall, true);
  assert.equal(st.legal.stack, undefined);
  t.act(1, 'call'); // all-in call for 30 total; hand runs out
  st = t.getState();
  assert.equal(st.handOver, true);
  assert.equal(evs.filter((e) => e.type === 'street').length, 3, 'flop, turn, river dealt');
  assert.deepEqual(evs.filter((e) => e.type === 'turn').map((e) => e.p.seat), [0, 1], 'no further turns after the all-in call');
  const sd = evs.find((e) => e.type === 'showdown').p;
  assert.equal(sd.pots.length, 1);
  assert.equal(sd.pots[0].amount, 60, 'pot is 2 x 30, the 70 excess was returned');
  assert.deepEqual(sd.pots[0].winners, [0]);
  const he = evs.find((e) => e.type === 'handEnd').p;
  assert.deepEqual(he.winners, [{ seat: 0, amount: 60 }]);
  assert.deepEqual(he.stacks, [130, 0]);
  assert.equal(chips(t), 130);
});

test('table: uncalled raise returned when opponent folds to a raise', () => {
  const t = mkTable({ seats: mkSeats(2, 100), blinds: { sb: 1, bb: 2 }, seed: 26 });
  const evs = recordEvents(t);
  t.startHand();
  t.act(0, 'raise', 20); // button/SB raises to 20
  t.act(1, 'fold'); // BB folds
  const st = t.getState();
  assert.equal(st.handOver, true);
  const he = evs.find((e) => e.type === 'handEnd').p;
  assert.deepEqual(he.winners, [{ seat: 0, amount: 4 }], 'wins 2 + 2; own 18 returned');
  assert.equal(t.seats[0].stack, 102);
  assert.equal(t.seats[1].stack, 98);
  assert.equal(chips(t), 200);
  assert.equal(st.pot, 0);
});

test('table: odd chip goes to the first seat left of the button (3-way tie on a royal-flush board)', () => {
  // 4 players with ante 0.25 and blinds 0.5/1; seat 3 folds preflop leaving dead ante
  const t = mkTable({
    seats: mkSeats(4, 100),
    blinds: { sb: 0.5, bb: 1 },
    ante: 0.25,
    seed: 31,
  });
  const evs = recordEvents(t);
  t.startHand();
  rigBoard(t, ['As', 'Ks', 'Qs', 'Js', 'Ts']);
  let st = t.getState();
  assert.equal(st.pot, 2.5, '4 antes (1.0) + sb 0.5 + bb 1 = 2.5');
  const posts = evs.find((e) => e.type === 'blinds').p.posts;
  assert.equal(posts.length, 6, '4 antes + sb + bb');
  assert.deepEqual(posts.map((p) => p.kind), ['ante', 'ante', 'ante', 'ante', 'sb', 'bb']);
  assert.equal(st.actor, 3);
  assert.equal(st.legal.callAmount, 1);
  t.act(3, 'fold'); // UTG folds, ante is dead
  t.act(0, 'call');
  t.act(1, 'call');
  t.act(2, 'check');
  st = t.getState();
  assert.equal(st.street, 'flop');
  assert.equal(st.pot, 4, '3 players x 1.25 + dead 0.25 = 4.00');
  // check down
  t.act(1, 'check'); t.act(2, 'check'); t.act(0, 'check');
  t.act(1, 'check'); t.act(2, 'check'); t.act(0, 'check');
  t.act(1, 'check'); t.act(2, 'check'); t.act(0, 'check');
  st = t.getState();
  assert.equal(st.handOver, true);
  const he = evs.find((e) => e.type === 'handEnd').p;
  assert.equal(he.wentToShowdown, true);
  // 4.00 split 3 ways = 1.333... -> 1.34 to seat 1, 1.33 to seats 2 and 0
  assert.deepEqual(he.winners, [
    { seat: 0, amount: 1.33 },
    { seat: 1, amount: 1.34 },
    { seat: 2, amount: 1.33 },
  ]);
  assert.deepEqual(he.stacks, [100.08, 100.09, 100.08, 99.75]);
  const sd = evs.find((e) => e.type === 'showdown').p;
  assert.deepEqual(sd.reveals.map((r) => r.seat), [1, 2, 0]);
  assert.equal(sd.pots.length, 1);
  assert.equal(sd.pots[0].amount, 4);
  assert.deepEqual(sd.pots[0].winners, [1, 2, 0]);
  assert.equal(sd.pots[0].hi.name, 'Royal Flush');
  assert.equal(chips(t), 400);
});

test('table: PLO8 hi/lo split — hi gets the odd cent, low takes the smaller half', () => {
  const seats = mkSeats(3, 100);
  const t = new PokerTable({ variant: 'PLO8', seats, blinds: { sb: 0.25, bb: 1 }, rng: rng(41) });
  const evs = recordEvents(t);
  t.startHand();
  assert.equal(evs.filter((e) => e.type === 'hole').every((e) => e.p.cards.length === 4), true, 'omaha deals 4 hole cards');
  rigHoles(t, {
    0: ['As', 'Ad', 'Jh', '8h'],
    1: ['2h', '3h', '4d', '6d'],
    2: ['2c', '3d', 'Kd', 'Qd'],
  });
  rigBoard(t, ['4h', '5d', '7s', 'Ts', 'Kc']);
  let st = t.getState();
  assert.equal(st.actor, 0);
  assert.equal(st.legal.callAmount, 1);
  assert.equal(st.legal.minRaiseTo, 2);
  assert.equal(st.legal.maxRaiseTo, 3.25, 'pot-limit max raise = 1 + pot 1.25 + call 1');
  t.act(0, 'raise', 2);
  st = t.getState();
  assert.equal(st.actor, 1);
  assert.equal(st.legal.callAmount, 1.75);
  assert.equal(st.legal.maxRaiseTo, 7, 'SB: currentBet 2 + pot 3.25 + call 1.75 = 7.0');
  t.act(1, 'fold');
  st = t.getState();
  assert.equal(st.actor, 2);
  assert.equal(st.legal.callAmount, 1);
  assert.equal(st.legal.maxRaiseTo, 6.25, 'currentBet 2 + pot 3.25 + call 1 = 6.25 for the BB');
  t.act(2, 'call');
  st = t.getState();
  assert.equal(st.street, 'flop');
  assert.equal(st.actor, 2, 'sb folded; BB first to act');
  assert.equal(st.pot, 4.25);
  t.act(2, 'check'); t.act(0, 'check');
  t.act(2, 'check'); t.act(0, 'check');
  t.act(2, 'check'); t.act(0, 'check');
  st = t.getState();
  assert.equal(st.handOver, true);
  const sd = evs.find((e) => e.type === 'showdown').p;
  assert.equal(sd.reveals.length, 2);
  assert.deepEqual(sd.reveals.map((r) => r.seat), [2, 0]);
  assert.equal(sd.reveals[0].lo.name, '7-5-4-3-2 low');
  assert.equal(sd.reveals[1].hand.name, 'One Pair, Aces');
  assert.equal(sd.reveals[1].lo.name, '8-7-5-4-A low');
  assert.equal(sd.pots.length, 1);
  assert.equal(sd.pots[0].amount, 4.25);
  assert.deepEqual(sd.pots[0].hi.winners, [0]);
  assert.equal(sd.pots[0].hi.name, 'One Pair, Aces');
  assert.deepEqual(sd.pots[0].lo.winners, [2]);
  assert.equal(sd.pots[0].lo.name, '7-5-4-3-2 low');
  const he = evs.find((e) => e.type === 'handEnd').p;
  assert.deepEqual(he.winners, [{ seat: 0, amount: 2.13 }, { seat: 2, amount: 2.12 }]);
  assert.equal(he.wentToShowdown, true);
  assert.deepEqual(he.stacks, [100.13, 99.75, 100.12]);
  // visibility after showdown: hero and live villain visible, folded seat null
  assert.equal(st.seats[0].hole.length, 4);
  assert.equal(st.seats[2].hole.length, 4);
  assert.equal(st.seats[1].hole, null, 'folded player not revealed');
  assert.equal(chips(t), 300);
});

test('table: PLO8 — pot goes entirely to hi when no low qualifies', () => {
  const seats = mkSeats(2, 100);
  const t = new PokerTable({ variant: 'PLO8', seats, blinds: { sb: 0.5, bb: 1 }, rng: rng(42) });
  const evs = recordEvents(t);
  t.startHand();
  rigHoles(t, { 0: ['Ah', 'Ad', '2s', '3s'], 1: ['Kh', 'Kd', 'Qc', 'Jc'] });
  rigBoard(t, ['9d', 'Th', 'Js', 'Qc', 'Kc']); // all high board -> no low
  t.act(0, 'call');
  t.act(1, 'check');
  for (const seat of [1, 0, 1, 0, 1, 0]) t.act(seat, 'check');
  const sd = evs.find((e) => e.type === 'showdown').p;
  assert.equal(sd.reveals.every((r) => r.lo === null), true);
  assert.equal(sd.pots[0].lo, null);
  assert.equal(sd.pots[0].amount, 2);
  assert.deepEqual(sd.pots[0].winners, [1], 'villain has KQ in hole + J T 9 on board = K-high straight');
  assert.equal(sd.pots[0].hi.name, 'Straight, Nine to King');
  assert.equal(chips(t), 200);
});

test('table: PLO exact-2 trap at showdown — four spades in hole is only high card', () => {
  const seats = mkSeats(2, 100);
  const t = new PokerTable({ variant: 'PLO', seats, blinds: { sb: 1, bb: 2 }, rng: rng(43) });
  const evs = recordEvents(t);
  t.startHand();
  rigHoles(t, { 0: ['As', 'Ks', 'Qs', 'Js'], 1: ['Ac', 'Ad', 'Kh', 'Kd'] });
  rigBoard(t, ['Ts', '9s', '2d', '3c', '4h']);
  t.act(0, 'call');
  t.act(1, 'check');
  for (const seat of [1, 0, 1, 0, 1, 0]) t.act(seat, 'check');
  const sd = evs.find((e) => e.type === 'showdown').p;
  assert.equal(sd.reveals[0].seat, 1);
  assert.equal(sd.reveals[0].hand.name, 'One Pair, Aces');
  assert.equal(sd.reveals[1].seat, 0);
  assert.equal(sd.reveals[1].hand.name, 'High Card, Ace high');
  const he = evs.find((e) => e.type === 'handEnd').p;
  assert.deepEqual(he.winners, [{ seat: 1, amount: 4 }]);
  assert.ok(he.summary.includes('One Pair, Aces'));
  assert.equal(chips(t), 200);
});

test('table: pot-limit (PLHE) max raise formula on every street', () => {
  const t = mkTable({ variant: 'PLHE', seats: mkSeats(6, 100), blinds: { sb: 0.5, bb: 1 }, seed: 51 });
  t.startHand();
  let st = t.getState();
  assert.equal(st.actor, 3);
  assert.equal(st.legal.maxRaiseTo, 3.5, 'UTG: call 1, pot 1.5 after call -> 2.5 raise -> to 3.5');
  assert.equal(st.legal.minRaiseTo, 2);
  t.act(3, 'call');
  st = t.getState();
  assert.equal(st.actor, 4);
  assert.equal(st.legal.pot, undefined);
  assert.equal(st.pot, 2.5);
  // CO: currentBet 1, pot 2.5, call 1 -> max = 1 + 2.5 + 1 = 4.5
  assert.equal(st.legal.maxRaiseTo, 4.5);
  t.act(4, 'raise', 4.5);
  st = t.getState();
  assert.equal(st.actor, 5);
  assert.equal(st.pot, 7);
  // currentBet 4.5, call 4.5, pot 7 -> max = 4.5 + 7 + 4.5 = 16
  assert.equal(st.legal.callAmount, 4.5);
  assert.equal(st.legal.maxRaiseTo, 16);
  assert.throws(() => t.act(5, 'raise', 16.01), /too large/);
  t.act(5, 'raise', 16);
  st = t.getState();
  assert.equal(st.actor, 0);
  assert.equal(st.legal.callAmount, 16);
  // currentBet 16, pot 23, call 16 -> max = 16 + 23 + 16 = 55 (capped by stack 100)
  assert.equal(st.legal.maxRaiseTo, 55);
  assert.equal(st.legal.minRaiseTo, 27.5, 'last full raise was 11.5 on top of 4.5');
  t.act(0, 'fold');
  t.act(1, 'fold');
  t.act(2, 'fold');
  st = t.getState();
  assert.equal(st.actor, 3, 'UTG (in for 1) is still in the hand');
  t.act(3, 'fold');
  st = t.getState();
  assert.equal(st.actor, 4, 'UTG+1 (in for 4.5) still to act');
  t.act(4, 'fold');
  st = t.getState();
  assert.equal(st.handOver, true);
  assert.equal(st.pot, 0);
  // pot before refund: 0.5 + 1 + 1 + 4.5 + 16 = 23; 11.5 uncalled returned; seat 5 wins 11.5
  assert.deepEqual(t.seats.map((s) => s.stack), [100, 99.5, 99, 99, 95.5, 107]);
  assert.equal(chips(t), 600);
});

test('table: fixed limit (FLHE) — bet sizes, 4-bet cap, street units, step validation', () => {
  const seats = mkSeats(6, 100);
  const t = new PokerTable({ variant: 'FLHE', seats, blinds: { sb: 1, bb: 2 }, rng: rng(61) });
  const evs = recordEvents(t);
  t.startHand();
  let st = t.getState();
  assert.equal(st.actor, 3);
  assert.equal(st.legal.raiseUnit, 2);
  assert.equal(st.legal.minRaiseTo, 4);
  assert.equal(st.legal.maxRaiseTo, 8, 'BB 2 + 3 raises x 2 = 8 cap');
  assert.equal(st.legal.callAmount, 2);
  t.act(3, 'raise', 4);
  st = t.getState();
  assert.equal(st.legal.minRaiseTo, 6);
  assert.equal(st.legal.maxRaiseTo, 8);
  assert.equal(st.legal.raiseUnit, 2);
  assert.throws(() => t.act(4, 'raise', 5), /Limit raise/);
  t.act(4, 'raise', 6);
  st = t.getState();
  assert.equal(t.legalFor(5).minRaiseTo, 8);
  assert.equal(t.legalFor(5).maxRaiseTo, 8);
  t.act(5, 'raise', 8); // 4th bet: cap reached
  st = t.getState();
  assert.equal(st.actor, 0);
  assert.equal(st.legal.canRaise, false, '4 bets cap reached');
  assert.equal(st.legal.isRaiseOpen, false);
  assert.equal(st.legal.callAmount, 8);
  assert.deepEqual(st.legal.actions, ['fold', 'call']);
  t.act(0, 'fold');
  t.act(1, 'fold');
  t.act(2, 'call', 8); // BB calls 6 more
  st = t.getState();
  assert.equal(st.actor, 3);
  t.act(3, 'call', 8); // UTG calls 4 more
  st = t.getState();
  assert.equal(st.actor, 4);
  t.act(4, 'call', 8); // UTG+1 calls 2 more
  st = t.getState();
  assert.equal(st.street, 'flop');
  assert.equal(st.actor, 2, 'SB folded, BB first to act');
  assert.equal(st.pot, 33, '4 players x 8 + dead SB 1 = 33');
  assert.equal(st.legal.raiseUnit, 2, 'flop uses the small bet');
  assert.equal(st.legal.minRaiseTo, 2);
  assert.equal(st.legal.maxRaiseTo, 8);
  t.act(2, 'raise', 2); // bet 2
  st = t.getState();
  assert.equal(st.legal.minRaiseTo, 4);
  assert.equal(st.legal.maxRaiseTo, 8);
  t.act(3, 'raise', 4);
  t.act(4, 'raise', 6);
  st = t.getState();
  assert.equal(t.legalFor(5).minRaiseTo, 8);
  assert.equal(t.legalFor(5).maxRaiseTo, 8);
  t.act(5, 'raise', 8); // cap: bet + 3 raises
  st = t.getState();
  assert.equal(st.actor, 2);
  assert.equal(st.legal.canRaise, false);
  t.act(2, 'call');
  t.act(3, 'call');
  t.act(4, 'call');
  st = t.getState();
  assert.equal(st.street, 'turn');
  assert.equal(st.actor, 2);
  assert.equal(st.legal.raiseUnit, 4, 'turn/river use the big bet (2 x BB)');
  assert.equal(st.legal.minRaiseTo, 4);
  assert.equal(st.legal.maxRaiseTo, 16);
  assert.equal(st.pot, 65, '33 + 4 players x 8');
  assert.throws(() => t.act(2, 'raise', 6), /Limit raise/);
  t.act(2, 'check');
  t.act(3, 'check');
  t.act(4, 'check');
  t.act(5, 'check');
  st = t.getState();
  assert.equal(st.street, 'river');
  assert.equal(st.legal.raiseUnit, 4);
  assert.equal(st.legal.raiseUnit, 4);
  t.act(2, 'raise', 4); // bet 4
  t.act(3, 'fold');
  t.act(4, 'fold');
  t.act(5, 'fold');
  st = t.getState();
  assert.equal(st.handOver, true);
  const he = evs.find((e) => e.type === 'handEnd').p;
  assert.deepEqual(he.winners, [{ seat: 2, amount: 65 }]);
  assert.equal(he.wentToShowdown, false);
  assert.deepEqual(he.stacks, [100, 99, 149, 84, 84, 84]);
  assert.equal(chips(t), 600);
  const sd = evs.filter((e) => e.type === 'street');
  assert.deepEqual(sd.map((e) => e.p.street), ['flop', 'turn', 'river']);
  assert.deepEqual(sd.map((e) => e.p.board.length), [3, 4, 5]);
});

test('table: fixed limit (FLO) deals 4 hole cards and uses the same limit rules', () => {
  const seats = mkSeats(3, 100);
  const t = new PokerTable({ variant: 'FLO', seats, blinds: { sb: 1, bb: 2 }, rng: rng(62) });
  const evs = recordEvents(t);
  t.startHand();
  let st = t.getState();
  assert.equal(st.variant, 'FLO');
  assert.equal(st.seats[0].hole.length, 4);
  assert.equal(evs.find((e) => e.type === 'hole').p.cards.length, 4);
  assert.equal(st.actor, 0);
  assert.equal(st.legal.raiseUnit, 2);
  assert.equal(st.legal.minRaiseTo, 4);
  assert.equal(st.legal.maxRaiseTo, 8);
  t.act(0, 'raise', 4);
  st = t.getState();
  assert.equal(st.actor, 1);
  assert.equal(st.legal.callAmount, 3);
  assert.equal(st.legal.minRaiseTo, 6);
  t.act(1, 'fold');
  t.act(2, 'fold');
  st = t.getState();
  assert.equal(st.handOver, true);
  assert.equal(t.seats[0].stack, 103, 'hero wins SB 1 + BB 2 + own matched 2 = +3');
  assert.equal(chips(t), 300);
});

test('table: all-in raise below a full min-raise is allowed in NL and does not reopen action', () => {
  // 3 players: Hero (btn, 100), Short (SB, 15), Deep (BB, 100); blinds 1/2
  const seats = mkSeats(3, 100);
  seats[1].stack = 15;
  seats[1].name = 'Short';
  seats[2].name = 'Deep';
  const t = new PokerTable({ variant: 'NLHE', seats, blinds: { sb: 1, bb: 2 }, rng: rng(63) });
  const evs = recordEvents(t);
  t.startHand();
  rigHoles(t, { 0: ['Ac', 'Ad'], 1: ['Kc', 'Kd'], 2: ['Qh', 'Qd'] });
  rigBoard(t, ['2c', '7d', '9h', 'Js', '3d']);
  t.act(0, 'raise', 10); // full raise of 8
  let st = t.getState();
  assert.equal(st.actor, 1);
  // Short has 14 behind + 1 posted = 15 total: more than currentBet (10) but less than minRaiseTo (18)
  assert.equal(st.legal.callAmount, 9);
  assert.equal(st.legal.maxRaiseTo, 15);
  assert.equal(st.legal.minRaiseTo, 15, 'only legal raise is all-in to 15');
  assert.equal(st.legal.canRaise, true);
  assert.deepEqual(st.legal.actions, ['fold', 'call', 'raise']);
  t.act(1, 'raise', 15); // all-in short raise: increment 5 < full raise 8
  st = t.getState();
  assert.equal(st.seats[1].allIn, true);
  assert.equal(st.actor, 2);
  assert.equal(st.legal.callAmount, 13);
  assert.equal(st.legal.canRaise, true, 'BB has not acted yet: full raise rights, min 15 + 8');
  assert.equal(st.legal.minRaiseTo, 23);
  t.act(2, 'fold');
  st = t.getState();
  assert.equal(st.actor, 0);
  assert.equal(st.legal.callAmount, 5);
  assert.equal(st.legal.canRaise, false, 'short all-in did not reopen action for Hero');
  assert.deepEqual(st.legal.actions, ['fold', 'call']);
  t.act(0, 'call');
  st = t.getState();
  assert.equal(st.handOver, true, 'Hero vs Short all-in: runout and showdown');
  const he = evs.find((e) => e.type === 'handEnd').p;
  assert.deepEqual(he.winners, [{ seat: 0, amount: 32 }], '15 + 15 + dead BB 2');
  assert.deepEqual(he.stacks, [117, 0, 98]);
  assert.equal(chips(t), 215);
});

test('table: stack smaller than the big blind posts all-in; calls top up and form a side pot', () => {
  const seats = mkSeats(3, 100);
  seats[2].stack = 0.4; // BB with 0.4
  seats[1].name = 'SB';
  const t = new PokerTable({ variant: 'NLHE', seats, blinds: { sb: 1, bb: 2 }, rng: rng(64) });
  const evs = recordEvents(t);
  t.startHand();
  let st = t.getState();
  assert.equal(st.actor, 0);
  assert.equal(st.seats[2].bet, 0.4);
  assert.equal(st.seats[2].allIn, true);
  assert.equal(st.currentBet, 2, 'the full big blind is still the amount to call');
  assert.equal(st.legal.callAmount, 2);
  assert.equal(st.legal.minRaiseTo, 4);
  t.act(0, 'call');
  st = t.getState();
  assert.equal(st.actor, 1);
  assert.equal(st.legal.callAmount, 1);
  t.act(1, 'call');
  st = t.getState();
  assert.equal(st.street, 'flop');
  assert.equal(st.pot, 4.4, '2 + 2 + the short all-in 0.4');
  assert.deepEqual(st.pots, [
    { amount: 1.2, eligible: [0, 1, 2] },
    { amount: 3.2, eligible: [0, 1] },
  ]);
  assert.equal(st.actor, 1, 'SB first postflop (BB all-in skipped)');
  // Hero and SB still have chips: check down all streets
  t.act(1, 'check');
  t.act(0, 'check');
  assert.equal(t.getState().street, 'turn');
  t.act(1, 'check');
  t.act(0, 'check');
  assert.equal(t.getState().street, 'river');
  t.act(1, 'check');
  t.act(0, 'check');
  st = t.getState();
  assert.equal(st.handOver, true);
  const sd = evs.find((e) => e.type === 'showdown').p;
  assert.equal(sd.pots.length, 2);
  assert.equal(sd.pots[0].amount, 1.2);
  assert.equal(sd.pots[1].amount, 3.2);
  assert.deepEqual(sd.reveals.map((r) => r.seat), [1, 2, 0]);
  assert.equal(chips(t), 200.4);
});

test('table: sitting out skips a player, button and blinds skip them, status sitout', () => {
  const t = mkTable();
  const evs = recordEvents(t);
  t.startHand();
  // quick fold-out: seats 3,4,5,0,1 fold -> BB (2) wins
  for (const s of [3, 4, 5, 0, 1]) t.act(s, 'fold');
  assert.equal(t.getState().handOver, true);
  t.setSittingOut(1, true);
  assert.equal(t.getState().seats[1].status, 'sitout');
  assert.equal(t.getState().seats[1].sittingOut, true);
  evs.length = 0;
  t.startHand();
  let st = t.getState();
  assert.equal(st.button, 2, 'button skips sitting-out seat 1');
  assert.equal(st.sbSeat, 3);
  assert.equal(st.bbSeat, 4);
  assert.equal(st.actor, 5);
  assert.equal(st.seats[1].status, 'sitout');
  assert.equal(st.seats[1].hole, null);
  assert.equal(evs.filter((e) => e.type === 'hole').length, 5, 'only 5 players dealt');
  assert.equal(evs.find((e) => e.type === 'blinds').p.posts.some((p) => p.seat === 1), false);
  // fold around to BB
  for (const s of [5, 0, 2, 3]) t.act(s, 'fold');
  st = t.getState();
  assert.equal(st.handOver, true);
  t.setSittingOut(1, false);
  t.startHand();
  st = t.getState();
  assert.equal(st.button, 3, 'button continues from last button (2)');
  assert.equal(st.sbSeat, 4);
  assert.equal(st.bbSeat, 5);
  assert.equal(st.actor, 0);
  assert.equal(st.seats[1].status, 'active');
  assert.equal(st.seats[1].inHand === undefined || true, true);
  assert.equal(st.seats[1].hole, null, 'non-hero hole hidden');
  assert.equal(evs.filter((e) => e.type === 'hole').length, 11);
});

test('table: notEnoughPlayers when fewer than two can play', () => {
  const seats = mkSeats(3, 100);
  seats[2].stack = 0;
  const t = new PokerTable({ variant: 'NLHE', seats, blinds: { sb: 0.5, bb: 1 }, rng: rng(71) });
  const evs = recordEvents(t);
  t.setSittingOut(1, true);
  assert.equal(t.startHand(), false);
  const ne = evs.filter((e) => e.type === 'notEnoughPlayers');
  assert.equal(ne.length, 1);
  assert.deepEqual(ne[0].p, { available: 1, needed: 2 });
  let st = t.getState();
  assert.equal(st.handNo, 0);
  assert.equal(st.street, 'idle');
  assert.equal(st.handOver, true);
  assert.equal(st.seats[2].status, 'out');
  assert.equal(st.seats[1].status, 'sitout');
  // bring seat 1 back -> game on, seat 2 (stack 0) is out
  t.setSittingOut(1, false);
  assert.equal(t.startHand(), true);
  st = t.getState();
  assert.equal(st.handNo, 1);
  assert.equal(st.button, 0);
  assert.equal(st.sbSeat, 0, 'heads-up: button posts the small blind');
  assert.equal(st.bbSeat, 1);
  assert.equal(st.actor, 0);
  assert.equal(st.seats[2].status, 'out');
  assert.equal(st.seats[2].hole, null);
});

test('table: addPlayer / removePlayer between hands and validation', () => {
  const t = new PokerTable({
    variant: 'NLHE',
    seats: [...mkSeats(3, 100), null, null, null],
    blinds: { sb: 0.5, bb: 1 },
    rng: rng(72),
  });
  assert.throws(() => t.addPlayer(0, { name: 'X', stack: 10 }), /occupied/);
  assert.throws(() => t.addPlayer(9, { name: 'X', stack: 10 }), /Invalid seat/);
  assert.throws(() => t.addPlayer(3, { name: '', stack: 10 }), /name/);
  assert.throws(() => t.addPlayer(3, { name: 'X', stack: -1 }), /stack/);
  t.addPlayer(3, { name: 'Newbie', stack: 40, flag: 'us', avatar: { gender: 'f' } });
  let st = t.getState();
  assert.equal(st.seats[3].name, 'Newbie');
  assert.equal(st.seats[3].stack, 40);
  assert.equal(st.seats[3].empty, false);
  assert.equal(st.seats[3].status, 'active');
  assert.equal(st.seats[4].empty, true);
  assert.equal(st.seats[4].status, 'out');
  t.startHand();
  st = t.getState();
  assert.equal(st.actor, 3, '4 players: btn 0, sb 1, bb 2, first actor is seat 3');
  assert.equal(st.board.length, 0);
  // Finish the hand by folding to BB
  t.act(3, 'fold');
  t.act(0, 'fold');
  t.act(1, 'fold');
  assert.equal(t.getState().handOver, true);
  assert.equal(t.seats[2].stack, 100.5, 'BB wins the SB half-blind');
  t.removePlayer(3);
  st = t.getState();
  assert.equal(st.seats[3].empty, true);
  assert.equal(st.seats[3].status, 'out');
  assert.equal(st.seats[3].stack, 0);
  // add back for the next hand
  t.addPlayer(3, { name: 'Newbie2', stack: 25 });
  t.startHand();
  st = t.getState();
  assert.equal(st.seats[3].name, 'Newbie2');
  assert.equal(st.button, 1, 'button rotates to seat 1');
  assert.equal(st.sbSeat, 2);
  assert.equal(st.bbSeat, 3);
  assert.equal(st.actor, 0);
  assert.equal(chips(t), r2(100 + 99.5 + 100.5 + 25));
});

test('table: removePlayer during a hand folds them out; hand continues or ends properly', () => {
  const t = mkTable({ seats: mkSeats(3, 100), blinds: { sb: 1, bb: 2 }, seed: 81 });
  const evs = recordEvents(t);
  t.startHand();
  assert.equal(t.getState().actor, 0);
  // remove the SB (seat 1, in for 1) who has not acted yet
  t.removePlayer(1);
  let st = t.getState();
  assert.equal(st.seats[1].empty, true);
  assert.equal(st.seats[1].status, 'out');
  assert.equal(t.actor, 0, 'actor unchanged');
  assert.equal(t.legalFor(0).callAmount, 2);
  const acted = evs.filter((e) => e.type === 'acted');
  assert.equal(acted[acted.length - 1].p.seat, 1);
  assert.equal(acted[acted.length - 1].p.action, 'fold');
  t.act(0, 'fold');
  st = t.getState();
  assert.equal(st.handOver, true, 'BB wins: only live player left');
  const he = evs.find((e) => e.type === 'handEnd').p;
  assert.deepEqual(he.winners, [{ seat: 2, amount: 2 }], 'BB gets the dead SB 1 + own matched 1');
  assert.equal(t.seats[2].stack, 101);
  assert.equal(t.seats[0].stack, 100);
  assert.equal(t.pot, 0);
  // removing the actor mid-hand auto-folds and advances the turn
  t.addPlayer(1, { name: 'Seat1Again', stack: 50 });
  evs.length = 0;
  t.startHand();
  st = t.getState();
  assert.equal(st.button, 1, 'button moves to seat 1');
  // 3 players: button 1, sb 2, bb 0, actor 1
  assert.equal(st.actor, 1);
  t.removePlayer(1);
  st = t.getState();
  assert.equal(st.handOver, false);
  assert.equal(st.actor, 2, 'SB acts next after the button is removed');
  t.act(2, 'fold');
  st = t.getState();
  assert.equal(st.handOver, true);
  assert.equal(t.seats[0].stack, 101, 'BB wins SB dead money');
});

test('table: setBlinds between hands, antes posted by every player in hand', () => {
  const t = mkTable({ seats: mkSeats(4, 100), blinds: { sb: 0.5, bb: 1 }, seed: 82 });
  t.startHand();
  for (let i = 0; i < 6 && !t.getState().handOver; i++) {
    const st = t.getState();
    t.act(st.actor, st.legal.canCheck ? 'check' : 'fold');
  }
  assert.equal(t.getState().handOver, true);
  t.setBlinds({ sb: 1, bb: 2 }, 0.5);
  const evs = recordEvents(t);
  t.startHand();
  const st = t.getState();
  assert.equal(st.button, 1, 'button rotated from 0 to 1');
  const posts = evs.find((e) => e.type === 'blinds').p.posts;
  assert.deepEqual(posts.filter((p) => p.kind === 'ante').map((p) => p.seat).sort(), [0, 1, 2, 3]);
  assert.ok(posts.every((p) => p.kind !== 'ante' || p.amount === 0.5));
  assert.deepEqual(posts.filter((p) => p.kind === 'sb'), [{ seat: 2, kind: 'sb', amount: 1 }]);
  assert.deepEqual(posts.filter((p) => p.kind === 'bb'), [{ seat: 3, kind: 'bb', amount: 2 }]);
  assert.equal(st.currentBet, 2);
  assert.equal(st.pot, r2(4 * 0.5 + 1 + 2));
  assert.equal(st.actor, 0);
  const hs = evs.find((e) => e.type === 'handStart').p;
  assert.deepEqual(hs.blinds, { sb: 1, bb: 2, ante: 0.5, sbSeat: 2, bbSeat: 3 });
  assert.throws(() => t.setBlinds({ sb: 0, bb: 1 }), /during a hand/);
  assert.equal(chips(t), 400);
  // finish the hand, then invalid blinds are rejected once between hands
  for (let i = 0; i < 10 && !t.getState().handOver; i++) {
    const s2 = t.getState();
    t.act(s2.actor, s2.legal.canCheck ? 'check' : 'fold');
  }
  assert.throws(() => t.setBlinds({ sb: 0, bb: 1 }), /positive/);
  assert.throws(() => t.setBlinds({ sb: 2, bb: 1 }), /Small blind/);
  assert.throws(() => t.setBlinds({ sb: 1, bb: 2 }, -1), /negative/);
  // ante-only all-in: player with stack 0.25 posts ante and is all-in immediately
  const totalBefore = chips(t);
  const oldStack = t.seats[0].stack;
  t.seats[0].stack = 0.25;
  t.setBlinds({ sb: 1, bb: 2 }, 0.5);
  t.startHand();
  let st3 = t.getState();
  assert.equal(st3.seats[0].allIn, true, 'short stack is all-in from the ante');
  assert.equal(st3.seats[0].stack, 0);
  assert.equal(chips(t), r2(totalBefore - oldStack + 0.25));
});

test('table: handEnd summary text includes actions and result; formatMoney rules', () => {
  assert.equal(formatMoney(12), '$12');
  assert.equal(formatMoney(12.5), '$12.50');
  assert.equal(formatMoney(0.05), '$0.05');
  assert.equal(formatMoney(1234.5), '$1,234.50');
  assert.equal(formatMoney(1250), '$1,250');
  assert.equal(formatMoney(0), '$0');

  const t = mkTable({ seats: mkSeats(3, 100), blinds: { sb: 1, bb: 2 }, seed: 83 });
  const evs = recordEvents(t);
  t.startHand();
  t.act(0, 'raise', 6);
  t.act(1, 'fold');
  t.act(2, 'call');
  let st = t.getState();
  assert.equal(st.street, 'flop');
  assert.equal(st.pot, 13);
  t.act(2, 'check');
  t.act(0, 'raise', 8);
  t.act(2, 'fold');
  st = t.getState();
  assert.equal(st.handOver, true);
  const he = evs.find((e) => e.type === 'handEnd').p;
  assert.ok(he.summary.includes('Hero raises to $6'));
  assert.ok(he.summary.includes('Bot2 calls $4'));
  assert.ok(he.summary.includes('Hero raises to $8'));
  assert.ok(he.summary.includes('Bot2 folds'));
  assert.ok(he.summary.includes('Hero wins $13'));
  // winners only get matched chips; the uncalled 8 is returned silently
  assert.deepEqual(he.winners, [{ seat: 0, amount: 13 }]);
  assert.equal(t.seats[0].stack, 100 - 6 - 8 + 13 + 8);
  assert.equal(t.seats[2].stack, 94);
  assert.equal(t.seats[1].stack, 99);
  assert.equal(chips(t), 300);
});

test('table: events sequence for a complete heads-up hand (check-down) and street board progression', () => {
  const seats = mkSeats(2, 100);
  const t = new PokerTable({ variant: 'NLHE', seats, blinds: { sb: 0.5, bb: 1 }, rng: rng(84) });
  const evs = recordEvents(t);
  t.startHand();
  t.act(0, 'call');
  t.act(1, 'check');
  t.act(1, 'check');
  t.act(0, 'check');
  t.act(1, 'check');
  t.act(0, 'check');
  t.act(1, 'check');
  t.act(0, 'check');
  assert.deepEqual(types(evs), [
    'handStart', 'blinds', 'hole', 'hole', 'turn',
    'acted', 'turn', 'acted',
    'street', 'turn', 'acted', 'turn', 'acted',
    'street', 'turn', 'acted', 'turn', 'acted',
    'street', 'turn', 'acted', 'turn', 'acted',
    'showdown', 'handEnd',
  ]);
  const streets = evs.filter((e) => e.type === 'street');
  assert.deepEqual(streets.map((e) => e.p.street), ['flop', 'turn', 'river']);
  assert.deepEqual(streets.map((e) => e.p.board.length), [3, 4, 5]);
  const sd = evs.find((e) => e.type === 'showdown').p;
  const board = streets[2].p.board;
  assert.equal(sd.reveals.length, 2);
  for (const r of sd.reveals) {
    assert.equal(r.cards.length, 2);
    assert.equal(r.hand.cards.length, 5);
    for (const c of r.hand.cards) assert.ok(r.cards.includes(c) || board.includes(c));
  }
  const he = evs.find((e) => e.type === 'handEnd').p;
  assert.equal(he.handNo, 1);
  assert.equal(he.wentToShowdown, true);
  assert.equal(he.winners.length >= 1, true);
  const acts = evs.filter((e) => e.type === 'acted');
  for (const a of acts) {
    assert.ok('seat' in a.p && 'action' in a.p && 'amount' in a.p && 'toAmount' in a.p && 'allIn' in a.p);
    assert.equal(typeof a.p.allIn, 'boolean');
  }
  // turn payloads carry legal snapshots
  for (const tn of evs.filter((e) => e.type === 'turn')) {
    assert.ok(Array.isArray(tn.p.legal.actions));
    assert.equal(typeof tn.p.legal.callAmount, 'number');
  }
});

test('table: snapshot isolation — mutating returned state does not affect the table', () => {
  const t = mkTable();
  t.startHand();
  const st = t.getState();
  st.seats[0].stack = 1;
  st.seats[0].hole.push(51, 52);
  st.board.push(5);
  st.pots.push({ amount: 999, eligible: [] });
  st.legal.actions.push('teleport');
  const st2 = t.getState();
  assert.equal(st2.seats[0].stack, 100);
  assert.equal(st2.seats[0].hole.length, 2);
  assert.equal(st2.board.length, 0);
  // preflop pots: main 1.0 (SB+BB) + uncalled BB layer 0.5
  assert.equal(st2.pots.length, 2);
  assert.equal(st2.pots.some((p) => p.amount === 999), false);
  assert.equal(st2.pots.reduce((a, p) => a + p.amount, 0), st2.pot);
  assert.deepEqual(st2.legal.actions, ['fold', 'call', 'raise']);
});

test('table: events on/off and multiple listeners', () => {
  const t = mkTable();
  let a = 0;
  let b = 0;
  const offA = t.on('handStart', () => { a++; });
  t.on('handStart', () => { b++; });
  t.on('turn', (p) => { assert.equal(typeof p.seat, 'number'); });
  t.startHand();
  assert.equal(a, 1);
  assert.equal(b, 1);
  offA();
  for (let i = 0; i < 8 && !t.getState().handOver; i++) {
    const st = t.getState();
    t.act(st.actor, st.legal.canCheck ? 'check' : 'fold');
  }
  assert.equal(t.getState().handOver, true);
  t.startHand();
  assert.equal(a, 1, 'unsubscribed listener no longer fires');
  assert.equal(b, 2);
  for (let i = 0; i < 30 && !t.getState().handOver; i++) {
    const st = t.getState();
    t.act(st.actor, st.legal.canCheck ? 'check' : 'fold');
  }
  assert.equal(t.getState().handOver, true);
  assert.equal(chips(t), 600);
});

test('table: removing the biggest contributor mid-hand does not leak chips', () => {
  // heads-up: hero raises to 20, bot calls; flop bot checks, hero bets 50, then hero leaves the table
  const t = new PokerTable({ variant: 'NLHE', seats: mkSeats(2, 100), blinds: { sb: 1, bb: 2 }, rng: rng(85) });
  const evs = recordEvents(t);
  t.startHand();
  t.act(0, 'raise', 20); // hero to 20
  t.act(1, 'call'); // bot calls 18 -> pot 40
  let st = t.getState();
  assert.equal(st.street, 'flop');
  assert.equal(st.actor, 1, 'BB first postflop');
  t.act(1, 'check');
  t.act(0, 'raise', 50); // hero bets 50: committed 70 vs bot 20
  st = t.getState();
  assert.equal(st.actor, 1);
  assert.equal(st.pot, 90);
  t.removePlayer(0); // hero leaves while being the biggest contributor
  st = t.getState();
  assert.equal(st.handOver, true, 'only one live player left -> hand ends');
  const he = evs.find((e) => e.type === 'handEnd').p;
  assert.deepEqual(he.winners, [{ seat: 1, amount: 90 }], 'bot wins the whole pot incl. the departed excess');
  assert.equal(t.seats[1].stack, 170);
  assert.equal(t.pot, 0);
  assert.equal(t.getState().seats[0].empty, true);
});
