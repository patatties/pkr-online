// tournament.test.mjs — Sit & Go and MTT helpers (schedules, payouts, levels, outside eliminations).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SNG_SCHEDULE, MTT_SCHEDULE, payouts, mttPaidPlaces, mttPayouts, SitAndGo, Tournament,
} from '../app/js/engine/tournament.js';

const r2 = (x) => Math.round(x * 100 + 1e-6) / 100;

test('SNG_SCHEDULE: starts 10/20, 15/30, 20/40, 25/50; 8 hands per level; antes kick in later', () => {
  assert.ok(SNG_SCHEDULE.length >= 12);
  assert.deepEqual(SNG_SCHEDULE.slice(0, 4).map((l) => [l.sb, l.bb]), [[10, 20], [15, 30], [20, 40], [25, 50]]);
  let prevBb = 0;
  for (let i = 0; i < SNG_SCHEDULE.length; i++) {
    const l = SNG_SCHEDULE[i];
    assert.equal(l.level, i + 1);
    assert.ok(l.sb > 0 && l.bb > l.sb, `level ${l.level} blinds`);
    assert.ok(l.bb > prevBb, `level ${l.level} bb increases`);
    assert.ok(l.ante === 0 || l.ante > 0);
    assert.ok(l.hands >= 6 && l.hands <= 8, 'level length 6..8 hands');
    prevBb = l.bb;
  }
  assert.equal(SNG_SCHEDULE[0].ante, 0);
  assert.ok(SNG_SCHEDULE.slice(6).every((l) => l.ante > 0), 'antes from level 7 onwards');
});

test('MTT_SCHEDULE: ascending levels, blinds increase, antes from level 5', () => {
  assert.ok(MTT_SCHEDULE.length >= 15);
  let prevBb = 0;
  for (let i = 0; i < MTT_SCHEDULE.length; i++) {
    const l = MTT_SCHEDULE[i];
    assert.equal(l.level, i + 1);
    assert.ok(l.sb > 0 && l.bb > l.sb);
    assert.ok(l.bb > prevBb);
    assert.ok(l.ante >= 0);
    prevBb = l.bb;
  }
  assert.equal(MTT_SCHEDULE[0].ante, 0);
  assert.ok(MTT_SCHEDULE[4].ante > 0, 'level 5 has an ante');
  assert.ok(MTT_SCHEDULE[MTT_SCHEDULE.length - 1].bb >= 10000);
});

test('payouts: 6 seats -> 65/35 (2 paid), 10 seats -> 50/30/20 (3 paid)', () => {
  assert.deepEqual(payouts(6), [0.65, 0.35]);
  assert.deepEqual(payouts(10), [0.5, 0.3, 0.2]);
  assert.deepEqual(payouts(2), [1]);
  assert.deepEqual(payouts(3), [0.65, 0.35]);
  assert.deepEqual(payouts(5), [0.65, 0.35]);
  assert.deepEqual(payouts(7), [0.5, 0.3, 0.2]);
  assert.deepEqual(payouts(9), [0.5, 0.3, 0.2]);
  for (const n of [2, 3, 4, 5, 6, 7, 8, 9, 10, 12]) {
    const p = payouts(n);
    assert.ok(Math.abs(p.reduce((a, b) => a + b, 0) - 1) < 1e-9, `payouts(${n}) sums to 1`);
    assert.ok(p.every((x, i) => x > 0 && (i === 0 || x <= p[i - 1])), 'descending');
  }
});

test('SitAndGo (6 seats): blinds per hand, paid places and prizes sum to the pool', () => {
  const sng = new SitAndGo({ variant: 'NLHE', seats: 6, startStack: 1500, buyIn: 5.5 });
  assert.equal(sng.seats, 6);
  assert.equal(sng.startStack, 1500);
  assert.equal(sng.paidPlaces, 2);
  assert.equal(sng.prizePool, 33);
  assert.equal(sng.prizeFor(1), 21.45);
  assert.equal(sng.prizeFor(2), 11.55);
  assert.equal(sng.prizeFor(3), 0);
  assert.equal(sng.prizeFor(0), 0);
  assert.equal(sng.prizeFor(-2), 0);
  assert.equal(r2(sng.prizeFor(1) + sng.prizeFor(2)), 33);
  assert.deepEqual(sng.prizes, [21.45, 11.55]);
  // levels
  assert.deepEqual(sng.levelForHand(1), { level: 1, sb: 10, bb: 20, ante: 0 });
  assert.deepEqual(sng.levelForHand(8), { level: 1, sb: 10, bb: 20, ante: 0 });
  assert.deepEqual(sng.levelForHand(9), { level: 2, sb: 15, bb: 30, ante: 0 });
  assert.deepEqual(sng.levelForHand(16), { level: 2, sb: 15, bb: 30, ante: 0 });
  assert.deepEqual(sng.levelForHand(17), { level: 3, sb: 20, bb: 40, ante: 0 });
  assert.deepEqual(sng.levelForHand(25), { level: 4, sb: 25, bb: 50, ante: 0 });
  assert.equal(sng.levelForHand(0).level, 1);
  const late = sng.levelForHand(100000);
  assert.equal(late.level, SNG_SCHEDULE[SNG_SCHEDULE.length - 1].level);
  assert.ok(late.ante > 0);
  // returns a fresh object each time
  const lv = sng.levelForHand(1);
  lv.sb = 999;
  assert.equal(sng.levelForHand(1).sb, 10);
});

test('SitAndGo (10 seats): 50/30/20 on the prize pool; fee excluded from the pool', () => {
  const sng = new SitAndGo({ variant: 'PLO', seats: 10, startStack: 1500, buyIn: 5.5, fee: 0.5 });
  assert.equal(sng.paidPlaces, 3);
  assert.equal(sng.prizePool, 50);
  assert.deepEqual(sng.prizes, [25, 15, 10]);
  assert.equal(sng.prizeFor(1), 25);
  assert.equal(sng.prizeFor(2), 15);
  assert.equal(sng.prizeFor(3), 10);
  assert.equal(sng.prizeFor(4), 0);
  assert.equal(sng.prizeFor(10), 0);
  const plain = new SitAndGo({ variant: 'NLHE', seats: 10, startStack: 1500, buyIn: 5.5 });
  assert.equal(plain.prizePool, 55);
  assert.deepEqual(plain.prizes, [27.5, 16.5, 11]);
  assert.equal(plain.levelForHand(9).level, 2);
  assert.equal(plain.name, '$5.50 Sit & Go');
});

test('MTT paid places and payout table', () => {
  assert.equal(mttPaidPlaces(10), 2);
  assert.equal(mttPaidPlaces(24), 3);
  assert.equal(mttPaidPlaces(50), 5);
  assert.equal(mttPaidPlaces(90), 9);
  assert.equal(mttPaidPlaces(2), 1);
  assert.deepEqual(mttPayouts(2), [0.65, 0.35]);
  assert.deepEqual(mttPayouts(3), [0.5, 0.3, 0.2]);
  const w5 = mttPayouts(5);
  assert.equal(w5.length, 5);
  assert.ok(Math.abs(w5.reduce((a, b) => a + b, 0) - 1) < 1e-9);
  assert.ok(w5[0] > w5[1] && w5[1] > w5[2] && w5[2] > w5[3] && w5[3] > w5[4]);
  assert.ok(w5[0] < 0.55);
});

test('Tournament: prize pool, paid places, prizeFor, cent-exact prizes', () => {
  const mtt = new Tournament({ name: 'PKR Masters', buyIn: 11, fee: 1, entrants: 90, startStack: 3000, seats: 10, variant: 'NLHE', levelSecs: 300 });
  assert.equal(mtt.entrants, 90);
  assert.equal(mtt.prizePool, 900, '(11 - 1) x 90');
  assert.equal(mtt.paidPlaces, 9);
  assert.equal(mtt.prizes.length, 9);
  let sum = 0;
  for (let p = 1; p <= 9; p++) {
    const z = mtt.prizeFor(p);
    assert.ok(z > 0, `place ${p} paid`);
    if (p > 1) assert.ok(z <= mtt.prizeFor(p - 1), 'prizes non-increasing');
    sum = r2(sum + z);
  }
  assert.equal(sum, 900, 'prizes add up to the prize pool');
  assert.equal(mtt.prizeFor(10), 0);
  assert.equal(mtt.prizeFor(0), 0);
  assert.equal(mtt.prizeFor(1), mtt.prizes[0]);
  assert.ok(mtt.prizeFor(1) > 0.18 * 900, 'first place is a meaningful share');

  const daily = new Tournament({ name: 'Daily Freeroll', buyIn: 0, entrants: 40, startStack: 2000, seats: 10, levelSecs: 240 });
  assert.equal(daily.prizePool, 0);
  assert.equal(daily.prizeFor(1), 0);
  assert.equal(daily.paidPlaces, 4);

  const ten = new Tournament({ name: 'Ten', buyIn: 5.5, entrants: 10, startStack: 1500, seats: 10, levelSecs: 60 });
  assert.equal(ten.paidPlaces, 2);
  assert.equal(ten.prizePool, 55);
  assert.deepEqual(ten.prizes, [35.75, 19.25]);
});

test('Tournament.currentLevel: time based levels, nextInSecs counts down, clamps at the last level', () => {
  const mtt = new Tournament({ name: 'Grand Prix', buyIn: 5.5, entrants: 60, startStack: 3000, seats: 10, levelSecs: 300 });
  let lv = mtt.currentLevel(0);
  assert.deepEqual(lv, { level: 1, sb: 10, bb: 20, ante: 0, nextInSecs: 300 });
  lv = mtt.currentLevel(1);
  assert.equal(lv.level, 1);
  assert.equal(lv.nextInSecs, 299);
  lv = mtt.currentLevel(299);
  assert.equal(lv.level, 1);
  assert.equal(lv.nextInSecs, 1);
  lv = mtt.currentLevel(300);
  assert.deepEqual(lv, { level: 2, sb: 15, bb: 30, ante: 0, nextInSecs: 300 });
  lv = mtt.currentLevel(300 + 299.2);
  assert.equal(lv.level, 2);
  assert.equal(lv.nextInSecs, 1);
  lv = mtt.currentLevel(4 * 300); // level 5
  assert.equal(lv.level, 5);
  assert.ok(lv.ante > 0, 'ante appears at level 5');
  assert.equal(lv.nextInSecs, 300);
  // monotonic levels over time
  let last = 0;
  for (let t = 0; t <= 10000; t += 137) {
    const l = mtt.currentLevel(t);
    assert.ok(l.level >= last);
    last = l.level;
    assert.ok(l.sb > 0 && l.bb > l.sb && l.nextInSecs >= 0);
  }
  const end = mtt.currentLevel(1e9);
  assert.equal(end.level, MTT_SCHEDULE[MTT_SCHEDULE.length - 1].level);
  assert.equal(end.nextInSecs, 0);
  assert.equal(mtt.currentLevel(-5).level, 1);
});

test('Tournament.outsideEliminations: deterministic, bounded and paced every 2-4 hands', () => {
  const cfg = { name: 'PKR Masters', buyIn: 11, entrants: 60, startStack: 3000, seats: 10, levelSecs: 300 };
  const a = new Tournament(cfg);
  const b = new Tournament({ ...cfg, seed: 0 });
  // same config -> same sequence (seed 0 hashes the same as undefined only if identical; use explicit runs)
  const c = new Tournament({ ...cfg, seed: 12345 });
  const d = new Tournament({ ...cfg, seed: 12345 });
  const seqC = [];
  const seqD = [];
  let remaining = 60;
  let total = 0;
  let hands = 0;
  let gap = 0;
  let maxGap = 0;
  const gaps = [];
  for (let call = 0; call < 400; call++) {
    hands += 1; // one hand at a time
    const n1 = c.outsideEliminations(hands, remaining);
    const n2 = d.outsideEliminations(hands, remaining);
    assert.equal(n1, n2, 'deterministic with the same seed');
    seqC.push(n1);
    seqD.push(n2);
    if (n1 > 0) {
      gaps.push(gap + 1);
      gap = 0;
    } else gap++;
    assert.ok(n1 <= remaining - 10, 'never busts below the table size');
    remaining -= n1;
    total += n1;
    if (remaining <= 10) break;
  }
  assert.ok(total > 0, 'outsiders bust over time');
  assert.ok(remaining >= 10, 'field never drops below seats');
  assert.deepEqual(seqC.slice(0, 100), seqD.slice(0, 100));
  for (const g of gaps) {
    assert.ok(g >= 2 && g <= 4, `bust every 2..4 hands (got ${g})`);
  }
  assert.equal(gap >= 0, true);
  void maxGap;

  // same handsPlayed twice -> no new busts; big jump accumulates but is capped by remaining
  const e = new Tournament({ ...cfg, entrants: 60, seats: 10 });
  const first = e.outsideEliminations(20, 60);
  assert.ok(first >= 2 && first <= 10, `20 hands -> a few busts (${first})`);
  assert.equal(e.outsideEliminations(20, 60 - first), 0, 'no hands elapsed -> 0');
  // final table: remaining == seats -> never any busts
  const f = new Tournament({ ...cfg, entrants: 20, seats: 10 });
  for (let h = 1; h <= 50; h++) assert.equal(f.outsideEliminations(h, 10), 0, 'no busts at the final table');
  // sequence with different seed differs at some point
  const g1 = new Tournament({ ...cfg, seed: 1 });
  const g2 = new Tournament({ ...cfg, seed: 2 });
  let diff = false;
  let rem1 = 60;
  let rem2 = 60;
  for (let h = 1; h <= 80 && (rem1 > 10 || rem2 > 10); h++) {
    const x = g1.outsideEliminations(h, rem1);
    const y = g2.outsideEliminations(h, rem2);
    if (x !== y) diff = true;
    rem1 -= x;
    rem2 -= y;
  }
  assert.ok(diff, 'seed changes the elimination timing');
  void a;
  void b;
  void seqC;
});
