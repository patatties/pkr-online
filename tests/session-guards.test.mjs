// session-guards.test.mjs — QA round (issue 1 hand reset + issue 3a bot reaction dedupe):
// pure helpers used by the table session: street-bet bookkeeping, unique bot reactions, clean-table predicates.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  trackStreetBet, drawUnique, r2c, isCleanTable, betsMatchEngine, FRESH_HAND_STATE,
} from '../app/js/ui/sessionGuards.js';

test('trackStreetBet: blinds + calls + raises build the map, checks/folds leave it alone', () => {
  const m = new Map();
  trackStreetBet(m, 4, 'call', 0.15);            // posted small blind (onBlinds uses the same rounding)
  trackStreetBet(m, 5, 'call', 0.10);            // big blind
  assert.deepEqual([...m.entries()], [[4, 0.15], [5, 0.1]]);
  trackStreetBet(m, 1, 'call', 0.1);             // limper
  trackStreetBet(m, 2, 'raise', 0.35);           // raise to 0.35
  assert.equal(m.get(1), 0.1);
  assert.equal(m.get(2), 0.35);
  trackStreetBet(m, 3, 'fold', 0.1);             // fold: any chips already in front stay tracked
  trackStreetBet(m, 4, 'fold', 0.05);
  assert.equal(m.get(4), 0.15);
  trackStreetBet(m, 0, 'check', 0);
  assert.equal(m.has(0), false);
  // the river-bet scenario from the report: two players 2.33 in front → both tracked
  trackStreetBet(m, 1, 'call', 2.33);
  trackStreetBet(m, 2, 'raise', 2.33);
  assert.equal(m.get(1), 2.33);
  assert.equal(m.get(2), 2.33);
});

test('trackStreetBet: rounds to cents, removes on 0, ignores bad input', () => {
  const m = new Map();
  trackStreetBet(m, 1, 'bet', 0.1 + 0.2);
  assert.equal(m.get(1), 0.3);
  trackStreetBet(m, 1, 'call', 0);
  assert.equal(m.has(1), false);
  trackStreetBet(m, 2, 'raise', -5);
  assert.equal(m.has(2), false);
  trackStreetBet(m, 3, 'bet', undefined);
  assert.equal(m.has(3), false);
  assert.equal(trackStreetBet(null, 1, 'call', 1), null);
  assert.equal(trackStreetBet(m, null, 'call', 1), m);
  assert.equal(trackStreetBet(m, 1, 'allin', 1), m); // not a bookkeeping action
  assert.equal(r2c(1.006), 1.01);
  assert.equal(r2c(0.1 + 0.2), 0.3);
});

test('trackStreetBet: a street that is collected and cleared leaves no ghost bets (hand-reset pattern)', () => {
  const m = new Map();
  // hand 2: blinds 0.05/0.10
  trackStreetBet(m, 4, 'call', 0.05); trackStreetBet(m, 5, 'call', 0.1);
  // flop: the session collects and clears
  m.clear();
  trackStreetBet(m, 1, 'bet', 0.25); trackStreetBet(m, 2, 'call', 0.25);
  assert.equal([...m.values()].reduce((a, b) => a + b, 0), 0.5);
  // river: raise + call 2.33 → both still tracked at showdown (what the guarded collectBets used to miss)
  m.clear();
  trackStreetBet(m, 1, 'raise', 2.33); trackStreetBet(m, 2, 'call', 2.33);
  assert.equal(m.size, 2);
  // after hand end the map is empty → a new hand starts with only the new blinds
  m.clear();
  trackStreetBet(m, 4, 'call', 0.05); trackStreetBet(m, 5, 'call', 0.1);
  assert.deepEqual([...m.entries()], [[4, 0.05], [5, 0.1]]);
});

test('drawUnique: returns the first value the seat has not used this hand', () => {
  const used = new Set(['chat:patience']);
  const seq = ['patience', 'patience', 'nice hand', 'nice hand'];
  let i = 0;
  const d = drawUnique(() => seq[Math.min(i++, seq.length - 1)], used, 'chat:', 6);
  assert.deepEqual(d, { value: 'nice hand', key: 'chat:nice hand' });
  assert.equal(i, 3);
});

test('drawUnique: a bot that passes (null) stays quiet at once', () => {
  const used = new Set();
  let calls = 0;
  const d = drawUnique(() => { calls += 1; return null; }, used, 'chat:', 6);
  assert.equal(d, null);
  assert.equal(calls, 1);
});

test('drawUnique: pool exhausted → null after the attempt budget (no repeat within the hand)', () => {
  const used = new Set(['chat:patience', 'chat:good luck']);
  let calls = 0;
  const d = drawUnique(() => { calls += 1; return calls % 2 ? 'patience' : 'good luck'; }, used, 'chat:', 4);
  assert.equal(d, null);
  assert.equal(calls, 4);
});

test('drawUnique: chat lines and emote ids share one Set without colliding', () => {
  const used = new Set();
  const a = drawUnique(() => 'goodhand', used, 'chat:');
  assert.ok(a); used.add(a.key);
  const b = drawUnique(() => 'goodhand', used, 'emote:');
  assert.ok(b); used.add(b.key);
  assert.deepEqual([...used].sort(), ['chat:goodhand', 'emote:goodhand']);
  // the same chat line a second time in the same hand is refused
  assert.equal(drawUnique(() => 'goodhand', used, 'chat:', 3), null);
  assert.equal(drawUnique(() => 'goodhand', used, 'emote:', 3), null);
});

test('drawUnique: a throwing picker is treated as "nothing"', () => {
  const d = drawUnique(() => { throw new Error('boom'); }, new Set(), 'chat:', 3);
  assert.equal(d, null);
  assert.equal(drawUnique(() => 'x', new Set(), 'chat:', 0) !== null, true); // attempts clamped to 1
});

test('drawUnique window: a line used in hand 2 is blocked in hands 2..6 and allowed again in hand 7', () => {
  const recent = new Map([['chat:nice hand', 2]]);
  const opts = (handNo) => ({ recent, handNo, window: 5 });
  const seq = ['nice hand', 'nice hand', 'patience', 'patience', 'patience', 'patience'];
  const pick = (handNo) => { let i = 0; return drawUnique(() => seq[Math.min(i++, seq.length - 1)], new Set(), 'chat:', 6, opts(handNo)); };
  assert.equal(pick(3).value, 'patience');   // 3-2 = 1 < 5 → blocked, next candidate accepted
  assert.equal(pick(6).value, 'patience');   // 6-2 = 4 < 5 → still blocked
  const late = drawUnique(() => 'nice hand', new Set(), 'chat:', 3, opts(7)); // 7-2 = 5 → allowed again
  assert.deepEqual(late, { value: 'nice hand', key: 'chat:nice hand' });
});

test('drawUnique opts.accept: celebration emotes are refused during a live hand, allowed at hand end', () => {
  const seq = ['shipit', 'shipit', 'party', 'goodhand', 'shipit'];
  const live = () => { let i = 0; return drawUnique(() => seq[Math.min(i++, seq.length - 1)], new Set(), 'emote:', 6, { accept: (id) => id !== 'shipit' && id !== 'party' && id !== 'laugh' }); };
  assert.deepEqual(live(), { value: 'goodhand', key: 'emote:goodhand' });
  const end = drawUnique(() => 'shipit', new Set(), 'emote:', 3, { accept: (id) => id === 'shipit' || id === 'party' || id === 'laugh' || id === 'goodhand' });
  assert.deepEqual(end, { value: 'shipit', key: 'emote:shipit' });
  // nothing acceptable in the pool → null (never an off-list emote)
  const none = drawUnique(() => 'goodfold', new Set(), 'emote:', 4, { accept: (id) => id === 'shipit' });
  assert.equal(none, null);
});

test('drawUnique: window + per-hand set + accept combine (no literal repeat within 5 hands)', () => {
  const recent = new Map([['emote:applaud', 4]]);
  const used = new Set();
  const r = drawUnique(() => 'applaud', used, 'emote:', 2, { recent, handNo: 6, window: 5 });
  assert.equal(r, null);                                   // hand 6: applaud used in hand 4 → blocked
  const r2 = drawUnique(() => 'applaud', used, 'emote:', 2, { recent, handNo: 9, window: 5 });
  assert.deepEqual(r2, { value: 'applaud', key: 'emote:applaud' });   // 9-4 = 5 → allowed again
});

test('isCleanTable: only an empty felt counts as the start of a new hand', () => {
  assert.equal(isCleanTable({ board: 0, boardMeshes: 0, betsActive: 0, labelsOn: 0, potAmount: 0 }), true);
  assert.equal(isCleanTable({ board: 5, boardMeshes: 5, betsActive: 0, labelsOn: 0, potAmount: 0 }), false);   // old board visible
  assert.equal(isCleanTable({ board: 0, boardMeshes: 0, betsActive: 2, labelsOn: 2, potAmount: 0 }), false); // old river bets
  assert.equal(isCleanTable({ board: 0, boardMeshes: 0, betsActive: 0, labelsOn: 1, potAmount: 0 }), false); // stale label sprite
  assert.equal(isCleanTable({ board: 0, boardMeshes: 0, betsActive: 0, labelsOn: 0, potAmount: 1.5 }), false);
  assert.equal(isCleanTable(null), false);
  assert.deepEqual({ ...FRESH_HAND_STATE }, { board: 0, boardMeshes: 0, betsActive: 0, labelsOn: 0, potAmount: 0, holeCards: 0, winStacks: 0 });
});

test('betsMatchEngine: only the current street bets may be visible (no $2.33 leftovers next to the blinds)', () => {
  assert.equal(betsMatchEngine([0, 0, 0, 0, 0.05, 0.1], [0, 0, 0, 0, 0.05, 0.1]), true);
  // the report's hand-3 moment: hand-2 river bets 2.33 still on seats 2/3 while the engine only has the new blinds
  assert.equal(betsMatchEngine([0, 0, 2.33, 2.33, 0.05, 0.1], [0, 0, 0, 0, 0.05, 0.1]), false);
  assert.equal(betsMatchEngine([0, 0, 0, 0, 0.05], [0, 0, 0, 0, 0.05, 0.1]), false);
  assert.equal(betsMatchEngine(null, []), false);
  assert.equal(betsMatchEngine([0.1, 0.1], [0.1000001, 0.1]), true);
});
