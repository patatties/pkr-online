// mtt-reveal.test.mjs — G11 engine: the public `reveal` event fires exactly when no further betting
// decision is possible (before the flop), carries cards only (no evaluation/winner), and does NOT
// fire while two players can still bet a side pot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PokerTable } from '../app/js/engine/table.js';
import { mulberry32 } from '../app/js/ui/lobbyData.js';

function mk(seats, opts = {}) {
  const t = new PokerTable({ variant: 'NLHE', seats, blinds: { sb: 10, bb: 20 }, rng: mulberry32(opts.seed || 7), maxSeats: seats.length });
  const events = [];
  for (const ev of ['handStart', 'blinds', 'hole', 'turn', 'acted', 'street', 'reveal', 'showdown', 'handEnd']) {
    t.on(ev, (p) => events.push({ ev, p }));
  }
  return { t, events };
}

test('G11: preflop all-in + call → reveal (cards only) BEFORE flop → turn → river → showdown → handEnd', () => {
  const { t, events } = mk([{ name: 'A', stack: 1000 }, { name: 'B', stack: 1000 }]);
  t.startHand();
  // heads-up: button seat 0 posts SB, seat 1 BB; seat 0 acts first
  t.act(0, 'raise', 1000);
  t.act(1, 'call');
  const seq = events.map((e) => e.ev).filter((e) => e !== 'hole' && e !== 'blinds' && e !== 'handStart' && e !== 'turn');
  assert.deepEqual(seq, ['acted', 'acted', 'reveal', 'street', 'street', 'street', 'showdown', 'handEnd']);
  const iReveal = events.findIndex((e) => e.ev === 'reveal');
  const iFlop = events.findIndex((e) => e.ev === 'street' && e.p.street === 'flop');
  const iTurn = events.findIndex((e) => e.ev === 'street' && e.p.street === 'turn');
  const iRiver = events.findIndex((e) => e.ev === 'street' && e.p.street === 'river');
  const iShow = events.findIndex((e) => e.ev === 'showdown');
  const iEnd = events.findIndex((e) => e.ev === 'handEnd');
  assert.ok(iReveal >= 0, 'reveal emitted');
  assert.ok(iReveal < iFlop, 'reveal before the flop');
  assert.ok(iFlop < iTurn && iTurn < iRiver && iRiver < iShow && iShow < iEnd);
  const rv = events[iReveal].p;
  assert.equal(rv.reason, 'allin');
  assert.equal(rv.seats.length, 2, 'both live hands');
  for (const s of rv.seats) {
    assert.equal(s.cards.length, 2);
    // cards only: no hand name / evaluation / winner in the public reveal payload
    assert.deepEqual(Object.keys(s).sort(), ['cards', 'seat']);
    assert.equal(rv.winners, undefined);
    assert.equal(rv.pots, undefined);
  }
  // the reveal event fires exactly once per hand
  assert.equal(events.filter((e) => e.ev === 'reveal').length, 1);
  // and the hand evaluation stays hidden until showdown (evaluation only exists in the showdown payload)
  assert.equal(events[iShow].p.reveals.length, 2);
  assert.ok(events[iShow].p.reveals.every((r) => r.hand && r.hand.name));
});

test('G11 negative: an all-in player while two others can still bet a side pot → NO early reveal', () => {
  const { t, events } = mk([
    { name: 'Short', stack: 100 }, { name: 'Big1', stack: 5000 }, { name: 'Big2', stack: 5000 },
  ]);
  t.startHand();                        // button 0 (Short), SB 1, BB 2; preflop first actor = button? no: 3-handed → first left of BB = seat 0 (Short)
  assert.equal(t.actor, 0);
  t.act(0, 'raise', 100);               // Short all-in for 100
  t.act(1, 'call');                     // Big1 calls 100 (4900 behind)
  t.act(2, 'call');                     // Big2 calls 100 (4800 behind)
  // preflop closed: Short is all-in, Big1 and Big2 can still bet the side pot on every street
  assert.equal(events.filter((e) => e.ev === 'reveal').length, 0, 'no reveal while two players can bet');
  assert.equal(t.street, 'flop');
  t.act(1, 'raise', 300);               // Big1 bets 300
  t.act(2, 'call');                     // Big2 calls
  assert.equal(events.filter((e) => e.ev === 'reveal').length, 0, 'still no reveal after the flop');
  t.act(1, 'check'); t.act(2, 'check'); // turn
  t.act(1, 'check'); t.act(2, 'check'); // river
  assert.equal(events.filter((e) => e.ev === 'reveal').length, 0, 'no early reveal: Showdown reveals instead');
  assert.equal(events.filter((e) => e.ev === 'showdown').length, 1);
  const sd = events.find((e) => e.ev === 'showdown').p;
  assert.equal(sd.reveals.length, 3);
  // side pot: Short only plays for the main pot
  assert.ok(sd.pots.length >= 2, 'main pot + side pot');
  assert.equal(sd.pots[0].amount, 300, 'main pot = 3 x 100');
  assert.equal(sd.pots[1].amount, 600, 'side pot = 2 x 300');
  assert.ok(sd.pots.every((p) => Array.isArray(p.winners) && p.winners.length >= 1));
});

test('G11: side pot closes (both big stacks all-in on the flop) → reveal right after the flop, before the turn', () => {
  const { t, events } = mk([
    { name: 'Short', stack: 100 }, { name: 'Big1', stack: 5000 }, { name: 'Big2', stack: 5000 },
  ]);
  t.startHand();
  t.act(0, 'raise', 100); t.act(1, 'call'); t.act(2, 'call');
  assert.equal(events.filter((e) => e.ev === 'reveal').length, 0);
  t.act(1, 'raise', t.legalFor(1).maxRaiseTo);   // Big1 all-in
  t.act(2, 'call');                              // Big2 calls all-in (short by 100)
  const reveals = events.filter((e) => e.ev === 'reveal');
  assert.equal(reveals.length, 1, 'reveal once the last decision is made');
  const iReveal = events.findIndex((e) => e.ev === 'reveal');
  const iFlop = events.findIndex((e) => e.ev === 'street' && e.p.street === 'flop');
  const iTurn = events.findIndex((e) => e.ev === 'street' && e.p.street === 'turn');
  assert.ok(iFlop < iReveal && iReveal < iTurn, 'revealed on the flop close, before the turn');
  assert.equal(reveals[0].p.seats.length, 3, 'all three live hands are public (Short was already all-in)');
});

test('G11: lone player with chips against an all-in opponent → reveal before the flop (no more decisions possible)', () => {
  const { t, events } = mk([
    { name: 'Short', stack: 500 }, { name: 'Caller', stack: 5000 }, { name: 'Folder', stack: 5000 },
  ]);
  t.startHand();
  // 3-handed: button 0, SB 1, BB 2; first actor seat 0
  t.act(0, 'raise', 500);               // Short all-in
  t.act(1, 'fold');
  t.act(2, 'call');                     // Caller has chips, but nobody left to bet against
  const iReveal = events.findIndex((e) => e.ev === 'reveal');
  const iFlop = events.findIndex((e) => e.ev === 'street' && e.p.street === 'flop');
  assert.ok(iReveal >= 0 && iReveal < iFlop, 'reveal before the flop once only one player has chips');
  assert.equal(events[iReveal].p.seats.length, 2, 'only the two live hands (Folder stays hidden)');
  assert.deepEqual(events[iReveal].p.seats.map((s) => s.seat).sort(), [0, 2]);
});

test('G11: fold-out ending never emits a public reveal', () => {
  const { t, events } = mk([{ name: 'A', stack: 1000 }, { name: 'B', stack: 1000 }, { name: 'C', stack: 1000 }]);
  t.startHand();
  t.act(0, 'fold'); t.act(1, 'fold');
  assert.equal(events.filter((e) => e.ev === 'reveal').length, 0);
  assert.equal(events.filter((e) => e.ev === 'showdown').length, 0);
  assert.equal(events.filter((e) => e.ev === 'handEnd').length, 1);
  assert.equal(events.find((e) => e.ev === 'handEnd').p.wentToShowdown, false);
});

test('G11: the flag resets per hand (a second all-in hand reveals again)', () => {
  const { t, events } = mk([{ name: 'A', stack: 1000 }, { name: 'B', stack: 1000 }]);
  t.startHand();
  t.act(0, 'raise', 1000);
  t.act(1, 'fold');                     // fold ending: no reveal, A keeps 1020
  assert.equal(events.filter((e) => e.ev === 'reveal').length, 0);
  // hand 2: B has 980, A has 1020; B is button/SB and shoves, A calls all-in
  t.startHand();
  const actor = t.actor;
  const other = (actor + 1) % 2;
  t.act(actor, 'raise', t.legalFor(actor).maxRaiseTo);   // all-in
  t.act(other, 'call');
  assert.equal(events.filter((e) => e.ev === 'reveal').length, 1, 'second hand reveals again');
  assert.equal(events.filter((e) => e.ev === 'handEnd').length, 2);
});
