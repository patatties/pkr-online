// mtt-tournament.test.mjs — G17 (explicit MTT structures, lobby usage, growth, ante, late game),
// G18 (break schedule data), G4/G5 (MttField: position by settled stacks incl. ties, all-in kept,
// separate counters, elimination sequences 30→29→28 and 16→15, simultaneous busts, money bubble).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MTT_STRUCTURES, buildBlindSchedule, lateGameProfile, anteFor, Tournament, MttField, mttPaidPlaces,
} from '../app/js/engine/tournament.js';
import { makeBlindSchedule, initLobbyData, lobby } from '../app/js/ui/lobbyData.js';
import { installDomStubs } from './mtt-helpers.mjs';

// ── G17: structures ──────────────────────────────────────────────────────────
test('G17: normal/turbo/deepstack structures are explicit, grow ~25-50% per level, carry ante + secs', () => {
  for (const key of ['normal', 'turbo', 'deepstack']) {
    const st = MTT_STRUCTURES[key];
    assert.ok(st && st.ladder.length >= 18, `${key} ladder`);
    const sched = buildBlindSchedule(key);
    assert.equal(sched.length, st.ladder.length);
    let prev = null;
    for (let i = 0; i < sched.length; i++) {
      const lv = sched[i];
      assert.equal(lv.level, i + 1);
      assert.ok(lv.sb > 0 && lv.bb > lv.sb, `${key} L${lv.level} blinds`);
      assert.ok(Number.isInteger(lv.sb) && Number.isInteger(lv.bb));
      assert.ok(lv.secs > 0, `${key} L${lv.level} has a duration`);
      if (prev) {
        const g = lv.bb / prev.bb;
        assert.ok(g >= 1.2 - 1e-9 && g <= 1.5 + 1e-9, `${key} L${lv.level} growth ${g.toFixed(3)} in [1.2, 1.5]`);
        assert.ok(lv.bb > prev.bb);
      }
      // ante: 0 before anteFrom, then exactly 10% of the BB (video: +2K at 10K/20K)
      if (lv.level < st.anteFrom) assert.equal(lv.ante, 0, `${key} L${lv.level} no ante yet`);
      else {
        assert.ok(lv.ante > 0, `${key} L${lv.level} ante`);
        assert.equal(lv.ante, Math.round(lv.bb / 10), `${key} L${lv.level} ante = 10% of BB`);
      }
      prev = lv;
    }
    // endgame: the last big blind is far above the starting stack (average stack < 1 BB)
    assert.ok(sched[sched.length - 1].bb >= 10000, `${key} reaches an endgame`);
  }
  // the structures really differ
  assert.ok(buildBlindSchedule('turbo').length < buildBlindSchedule('normal').length);
  assert.ok(buildBlindSchedule('deepstack').length > buildBlindSchedule('normal').length);
  assert.equal(buildBlindSchedule('turbo')[0].secs, 120);
  assert.equal(buildBlindSchedule('deepstack')[0].secs, 360);
  // levelSecs override is applied per level
  assert.equal(buildBlindSchedule('normal', 100)[0].secs, 100);
  assert.equal(anteFor(20000, 29, MTT_STRUCTURES.normal.anteFrom), 2000);
  assert.equal(anteFor(25000, 30, MTT_STRUCTURES.normal.anteFrom), 2500);
  assert.equal(anteFor(20000, 3, MTT_STRUCTURES.normal.anteFrom), 0);
});

test('G17: the normal structure reaches the video transition 10,000/20,000 → 12,500/25,000 (+2K → +2.5K)', () => {
  const sched = buildBlindSchedule('normal');
  const i = sched.findIndex((lv) => lv.sb === 10000 && lv.bb === 20000);
  assert.ok(i >= 0, 'level with 10,000/20,000 exists');
  assert.equal(sched[i].ante, 2000, '10K/20K (+2K)');
  const nxt = sched[i + 1];
  assert.ok(nxt, 'a next level exists');
  assert.equal(nxt.sb, 12500);
  assert.equal(nxt.bb, 25000);
  assert.equal(nxt.ante, 2500, '12.5K/25K (+2.5K)');
  assert.equal(nxt.bb / sched[i].bb, 1.25, 'video growth = 25%');
  // late-game profile = the tail that contains the video blind range
  const late = lateGameProfile(4, 'normal');
  assert.ok(late.some((lv) => lv.sb === 10000 && lv.bb === 20000));
  assert.ok(late.some((lv) => lv.sb === 12500 && lv.bb === 25000));
  assert.equal(late[late.length - 1].bb, 25000);
});

test('G17: makeBlindSchedule(3000) no longer explodes (old: 50→150→500→…→500,000 in 9 levels)', () => {
  const old = [50, 150, 500, 1500, 5000, 15000, 50000, 150000, 500000];
  const s = makeBlindSchedule(3000);
  assert.ok(s.length >= 20, 'a full schedule, not 9 levels');
  assert.equal(s[0].sb, 10); assert.equal(s[0].bb, 20);
  const bbs = s.map((lv) => lv.bb);
  assert.notDeepEqual(bbs.slice(0, old.length), old, 'the old explosion is gone');
  assert.ok(bbs[bbs.length - 1] <= 100000, 'last BB stays sane');
  let prev = 0;
  for (const lv of s) {
    assert.ok(lv.bb > prev, 'strictly ascending');
    if (prev) assert.ok(lv.bb / prev <= 1.5 + 1e-9, `no jump > 1.5x (${prev} -> ${lv.bb})`);
    prev = lv.bb;
  }
  assert.ok(s.some((lv) => lv.ante > 0 && lv.secs > 0), 'ante + duration present');
});

test('G17: production lobby templates use the fixed schedules (normal / turbo / deepstack)', () => {
  installDomStubs();
  initLobbyData();
  assert.ok(lobby.mtts.length >= 8);
  for (const t of lobby.mtts) {
    const st = MTT_STRUCTURES[t.structure];
    assert.ok(st, `${t.name} has a known structure (${t.structure})`);
    assert.equal(t.blindSchedule.length, st.ladder.length, `${t.name}: full structure`);
    assert.equal(t.blindSchedule[0].bb, st.ladder[0][1]);
    assert.equal(t.blindSchedule[t.blindSchedule.length - 1].bb, st.ladder[st.ladder.length - 1][1]);
    assert.equal(t.blindSchedule[0].secs, t.levelSecs, `${t.name}: template level duration`);
    // practical average stack in BB at the start: 100..250 BB
    const startBB = t.startStack / t.blindSchedule[0].bb;
    assert.ok(startBB >= 60 && startBB <= 300, `${t.name}: start depth ${startBB} BB`);
    // endgame: last BB is way above the starting stack
    assert.ok(t.blindSchedule[t.blindSchedule.length - 1].bb >= t.startStack, `${t.name}: reaches endgame`);
    let prev = 0;
    for (const lv of t.blindSchedule) {
      assert.ok(lv.bb > prev);
      if (prev) assert.ok(lv.bb / prev <= 1.5 + 1e-9, `${t.name}: growth <= 1.5x`);
      prev = lv.bb;
    }
    assert.ok(t.blindSchedule.some((lv) => lv.ante > 0), `${t.name}: antes`);
    // G18: break schedule present + offline skip
    assert.ok(t.breakEveryLevels >= 2 && t.breakSecs > 0, `${t.name}: break config`);
    assert.equal(t.breakSkip, false, `${t.name}: breaks are not skipped silently (manual Skip break in the overlay)`);
  }
  const kinds = new Set(lobby.mtts.map((t) => t.structure));
  assert.deepEqual([...kinds].sort(), ['deepstack', 'normal', 'turbo']);
});

test('G17: Tournament.currentLevel honours per-level secs and keeps the old shape', () => {
  const sched = [
    { level: 1, sb: 10, bb: 20, ante: 0, secs: 60 },
    { level: 2, sb: 15, bb: 30, ante: 5, secs: 120 },
    { level: 3, sb: 20, bb: 40, ante: 10, secs: 180 },
  ];
  const t = new Tournament({ name: 'secs', entrants: 10, seats: 10, blindSchedule: sched, levelSecs: 300 });
  assert.deepEqual(t.currentLevel(0), { level: 1, sb: 10, bb: 20, ante: 0, nextInSecs: 60 });
  assert.equal(t.currentLevel(59.2).nextInSecs, 1);
  assert.equal(t.currentLevel(59.2).level, 1);
  assert.deepEqual(t.currentLevel(60), { level: 2, sb: 15, bb: 30, ante: 5, nextInSecs: 120 });
  assert.equal(t.currentLevel(179.5).nextInSecs, 1);
  // the last level has no next level → nextInSecs 0 from its start (UI shows "Final level", as before)
  assert.deepEqual(t.currentLevel(180), { level: 3, sb: 20, bb: 40, ante: 10, nextInSecs: 0 });
  assert.deepEqual(t.currentLevel(360), { level: 3, sb: 20, bb: 40, ante: 10, nextInSecs: 0 });
  assert.equal(t.totalLevelSecs(), 360);
  // schedule without secs falls back to levelSecs (old behaviour intact)
  const old = new Tournament({ name: 'old', entrants: 10, seats: 10, levelSecs: 300 });
  assert.deepEqual(old.currentLevel(300), { level: 2, sb: 15, bb: 30, ante: 0, nextInSecs: 300 });
});

// ── G18: break schedule data ─────────────────────────────────────────────────
test('G18: Tournament exposes nextBreakInSecs, break timing and break state config', () => {
  const sched = [1, 2, 3, 4, 5, 6].map((l) => ({ level: l, sb: 10 * l, bb: 20 * l, ante: l >= 2 ? 2 * l : 0, secs: 60 }));
  const t = new Tournament({ name: 'brk', entrants: 20, seats: 10, blindSchedule: sched, breaks: [{ afterLevel: 2, secs: 300 }, { afterLevel: 4, secs: 120 }] });
  assert.deepEqual(t.breaks, [{ afterLevel: 2, secs: 300 }, { afterLevel: 4, secs: 120 }]);
  let b = t.breakInfo(0);
  assert.deepEqual(b, { nextBreakInSecs: 120, afterLevel: 2, secs: 300, atSecs: 120 });
  assert.equal(t.breakInfo(30).nextBreakInSecs, 90);
  assert.equal(t.breakInfo(119.2).nextBreakInSecs, 1);
  assert.equal(t.breakInfo(120).nextBreakInSecs, 0, 'boundary reached: due');
  assert.equal(t.breakInfo(120).afterLevel, 2);
  assert.equal(t.breakInfo(125).nextBreakInSecs, 0, 'still due while the running hand finishes');
  // once taken, the next break is the one after level 4
  b = t.breakInfo(125, new Set([2]));
  assert.deepEqual(b, { nextBreakInSecs: 115, afterLevel: 4, secs: 120, atSecs: 240 });
  b = t.breakInfo(200, [2]);
  assert.equal(b.nextBreakInSecs, 40);
  b = t.breakInfo(500, new Set([2, 4]));
  assert.equal(b.nextBreakInSecs, null);
  assert.equal(b.afterLevel, null);
  // automatic schedule: every N levels, never after the last level
  const auto = new Tournament({ name: 'auto', entrants: 20, seats: 10, blindSchedule: sched, breakEveryLevels: 2, breakSecs: 180 });
  assert.deepEqual(auto.breaks, [{ afterLevel: 2, secs: 180 }, { afterLevel: 4, secs: 180 }]);
  const none = new Tournament({ name: 'none', entrants: 20, seats: 10, blindSchedule: sched });
  assert.deepEqual(none.breaks, []);
  assert.equal(none.breakInfo(0).nextBreakInSecs, null);
});

// ── G4: position ─────────────────────────────────────────────────────────────
test('G4: final-table position ranks by settled stacks — video stacks give hero 2/5', () => {
  const f = new MttField({ entrants: 5, seats: 5, startStack: 507384 });
  f.initLocal([]);
  const stacks = [507384, 1011006, 181768, 134948, 64894];
  const pre = stacks.slice();
  for (let i = 0; i < 5; i++) f.setLocal(i, { name: `P${i}`, stack: stacks[i] });
  const pos = f.position(0);
  assert.deepEqual(pos, { place: 2, of: 5, entrants: 5, estimate: false, finalTable: true });
  // during the NEXT hand the live stacks move (blinds, calls, an all-in at 0) but the position uses the
  // last settled stacks: still 2/5, and the all-in player is still in the field
  const live = [500000, 1011006, 181768, 134948, 0];
  assert.equal(f.totalRemaining(), 5, 'all-in player (live stack 0) still counts');
  assert.equal(f.position(0).place, 2);
  assert.equal(f.position(0).of, 5);
  // hand settles: the all-in player busted with the smallest pre-hand stack → 5th
  const elims = f.settleHand({ stacks: live, preStacks: pre });
  assert.equal(elims.length, 1);
  assert.deepEqual([elims[0].seat, elims[0].place, elims[0].origin], [4, 5, 'local']);
  assert.equal(f.totalRemaining(), 4);
  assert.deepEqual(f.position(0), { place: 2, of: 4, entrants: 5, estimate: false, finalTable: true });
  // chip leader → 1st, shortest stack → 4th
  assert.equal(f.position(1).place, 1);
  assert.equal(f.position(3).place, 4);
});

test('G4: ties share the better place; a busted seat has no position; estimate is flagged before the final table', () => {
  const f = new MttField({ entrants: 12, seats: 5, startStack: 1000 });
  f.initLocal([]);
  f.setLocal(0, { name: 'Hero', stack: 500 });
  f.setLocal(1, { name: 'A', stack: 900 });
  f.setLocal(2, { name: 'B', stack: 500 });
  f.setLocal(3, { name: 'C', stack: 900 });
  f.setLocal(4, { name: 'D', stack: 100 });
  // 5 local + 7 outsiders = 12; hero ties B at 500 → same place (1 + 2 strictly larger) = 3
  let p = f.position(0);
  assert.equal(p.place, 3, 'tie shares the better place');
  assert.equal(p.of, 12);
  assert.equal(p.estimate, true, 'explicitly an estimate while outsiders remain');
  assert.equal(p.finalTable, false);
  assert.equal(f.position(2).place, 3, 'the other tied player shares it');
  assert.equal(f.position(3).place, 1, 'C and A tie for 1st');
  assert.equal(f.position(1).place, 1);
  // local capacity is separate from the outsider counter
  assert.equal(f.localCount(), 5);
  assert.equal(f.outsiders, 7);
  assert.equal(f.totalRemaining(), 12);
  // refill: an outsider takes the empty seat — total survivors unchanged
  f.settleHand({ stacks: [0, 900, 500, 900, 0], preStacks: [500, 900, 500, 900, 100] });
  // hero (500) and D (100) bust: D smaller → 12th, hero → 11th
  assert.equal(f.localAt(4).place, 12);
  assert.equal(f.localAt(0).place, 11);
  assert.equal(f.position(0), null, 'busted player has no position');
  assert.equal(f.totalRemaining(), 10);
  assert.equal(f.refill(4, { name: 'New', stack: 1000 }), true);
  assert.equal(f.outsiders, 6);
  assert.equal(f.totalRemaining(), 10, 'refill keeps the total unchanged');
  assert.equal(f.localAt(4).alive, true);
  assert.equal(f.isFinalTable(), false);
});

// ── G5: elimination sequences ────────────────────────────────────────────────
test('G5: 30 entrants / 10 seats — external busts are placed 30th, 29th, 28th, ... (not 20th, 19th)', () => {
  const ENTRANTS = 30, SEATS = 10;
  const tour = new Tournament({ name: 'G5-30', buyIn: 11, entrants: ENTRANTS, seats: SEATS, startStack: 3000, levelSecs: 300, seed: 7 });
  const f = new MttField({ entrants: ENTRANTS, seats: SEATS, startStack: 3000, prizeFor: (p) => tour.prizeFor(p) });
  f.initLocal(Array.from({ length: SEATS }, (_, i) => ({ name: `L${i}`, stack: 3000 })));
  assert.equal(f.outsiders, 20);
  assert.equal(f.totalRemaining(), 30);
  const liveStacks = Array.from({ length: SEATS }, () => 3000);
  let hands = 0;
  const places = [];
  const seen = new Set();
  while (f.outsiders > 0 && hands < 200) {
    hands += 1;
    const k = tour.outsideEliminations(hands, f.totalRemaining());
    if (k > 0) {
      const list = f.outsideEliminate(k, (i, place) => `Out${place}`);
      for (const e of list) {
        places.push(e.place);
        assert.equal(seen.has(e.place), false, 'each place processed exactly once');
        seen.add(e.place);
        assert.equal(e.origin, 'outside');
        assert.ok(e.name);
        assert.equal(e.prize, tour.prizeFor(e.place));
      }
    }
    // local table keeps playing (no local busts in this run)
    assert.equal(f.totalRemaining(), 10 + f.outsiders);
    void liveStacks;
  }
  assert.ok(hands < 200, 'external busts happen');
  assert.equal(f.outsiders, 0, 'all outsiders busted');
  assert.equal(f.totalRemaining(), 10, 'hero table (final table) has 10 left');
  assert.equal(f.isFinalTable(), true);
  assert.equal(places[0], 30, 'first external finish is 30th');
  assert.deepEqual(places.slice(0, 4), [30, 29, 28, 27]);
  assert.deepEqual(places, Array.from({ length: 20 }, (_, i) => 30 - i), 'places 30..11 in order, no gaps');
  for (const p of places) assert.equal(f.eliminations.find((e) => e.place === p).prize, tour.prizeFor(p));
  // the final table busts 10th, 9th, ... 2nd (seats 9..1; hero at seat 0 never busts)
  for (let seat = 9; seat >= 1; seat--) {
    const stacks = Array.from({ length: SEATS }, (_, i) => (f.localAt(i).alive ? (i === seat ? 0 : 5000) : null));
    const pre = Array.from({ length: SEATS }, (_, i) => (f.localAt(i).alive ? 5000 : null));
    const [e] = f.settleHand({ stacks, preStacks: pre });
    assert.equal(e.place, f.totalRemaining() + 1, 'place = survivors before removing this player');
    assert.equal(e.origin, 'local');
  }
  const placesAfter = f.eliminations.filter((e) => e.origin === 'local').map((e) => e.place);
  assert.deepEqual(placesAfter, [10, 9, 8, 7, 6, 5, 4, 3, 2]);
  assert.deepEqual(f.eliminations.filter((e) => e.prize > 0).map((e) => e.place).sort((a, b) => b - a), [3, 2], 'only paid places carry a prize (3 places paid)');
  assert.equal(f.totalRemaining(), 1, 'hero is the last player left');
  assert.equal(f.position(0).place, 1);
  assert.equal(f.position(0).of, 1);
});

test('G5: 16 entrants / 10 seats — external eliminations DO occur; places 16..11', () => {
  const tour = new Tournament({ name: 'G5-16', buyIn: 5.5, entrants: 16, seats: 10, startStack: 3000, levelSecs: 300, seed: 3 });
  const f = new MttField({ entrants: 16, seats: 10, startStack: 3000, prizeFor: (p) => tour.prizeFor(p) });
  f.initLocal(Array.from({ length: 10 }, (_, i) => ({ name: `L${i}`, stack: 3000 })));
  assert.equal(f.outsiders, 6);
  const places = [];
  let hands = 0;
  while (f.outsiders > 0 && hands < 40) {
    hands += 1;
    const k = tour.outsideEliminations(hands, f.totalRemaining());
    for (const e of f.outsideEliminate(k, () => 'Out')) places.push(e.place);
    assert.equal(f.localCount(), 10, 'local players untouched in this run');
  }
  assert.ok(hands <= 30, `external busts occur promptly (took ${hands} hands)`);
  assert.equal(f.outsiders, 0);
  assert.deepEqual(places, [16, 15, 14, 13, 12, 11], 'first external finish is 16th');
  assert.equal(f.totalRemaining(), 10);
  assert.equal(f.isFinalTable(), true);
});

test('G5: simultaneous local busts — smaller pre-hand stack finishes worse; each processed once', () => {
  const tour = new Tournament({ name: 'G5-sim', buyIn: 10, entrants: 5, seats: 5, startStack: 1000, seed: 1 });
  const f = new MttField({ entrants: 5, seats: 5, startStack: 1000, prizeFor: (p) => tour.prizeFor(p) });
  for (let i = 0; i < 5; i++) f.setLocal(i, { name: `P${i}`, stack: 1000 });
  const pre = [1000, 800, 200, 500, 300];
  const stacks = [0, 0, 200, 500, 0];      // seats 0, 1 and 4 bust in the same hand
  const elims = f.settleHand({ stacks, preStacks: pre });
  assert.equal(elims.length, 3);
  // order by pre-hand stack ascending: seat 2? alive. seat 4 (300) → 5th, seat 1 (800) → 4th, seat 0 (1000) → 3rd
  const bySeat = Object.fromEntries(elims.map((e) => [e.seat, e.place]));
  assert.deepEqual(bySeat, { 4: 5, 1: 4, 0: 3 });
  assert.equal(f.totalRemaining(), 2);
  // calling settle again for the same hand does not duplicate anything
  assert.deepEqual(f.settleHand({ stacks, preStacks: pre }), []);
  assert.equal(f.eliminations.length, 3);
  // equal pre-hand stacks: deterministic tie-break (higher seat busts first → worse place)
  const g = new MttField({ entrants: 4, seats: 4, startStack: 1000 });
  for (let i = 0; i < 4; i++) g.setLocal(i, { name: `Q${i}`, stack: 1000 });
  const e2 = g.settleHand({ stacks: [0, 0, 5000, 5000], preStacks: [500, 500, 5000, 5000] });
  assert.deepEqual(e2.map((e) => [e.seat, e.place]), [[1, 4], [0, 3]]);
});

test('G5: money bubble — every finish gets identity/place/prize/origin exactly once; prize only in the money', () => {
  const ENTRANTS = 20;
  const tour = new Tournament({ name: 'G5-bubble', buyIn: 11, entrants: ENTRANTS, seats: 10, startStack: 3000, levelSecs: 300, seed: 5 });
  const paid = mttPaidPlaces(ENTRANTS);
  assert.equal(tour.paidPlaces, paid);
  assert.equal(paid, 2);
  const f = new MttField({ entrants: ENTRANTS, seats: 10, startStack: 3000, prizeFor: (p) => tour.prizeFor(p) });
  f.initLocal(Array.from({ length: 10 }, (_, i) => ({ name: `L${i}`, stack: 3000 })));
  let hands = 0;
  // play until 3 players remain (bubble): external tables bust down to the hero table, then local busts
  while (f.totalRemaining() > 3 && hands < 500) {
    hands += 1;
    if (f.outsiders > 0) {
      const k = tour.outsideEliminations(hands, f.totalRemaining());
      f.outsideEliminate(k, () => 'Out');
    } else {
      // one local bust: the shortest local stack
      const alive = [...f.local.values()].filter((r) => r.alive);
      let worst = null;
      for (const [seat, r] of f.local) if (r.alive && (!worst || r.stack < f.local.get(worst).stack || (r.stack === f.local.get(worst).stack && seat > worst))) worst = seat;
      const stacks = Array.from({ length: 10 }, (_, i) => (f.localAt(i).alive ? (i === worst ? 0 : f.localAt(i).stack) : null));
      const pre = Array.from({ length: 10 }, (_, i) => (f.localAt(i) ? f.localAt(i).stack : null));
      f.settleHand({ stacks, preStacks: pre });
    }
  }
  assert.equal(f.totalRemaining(), 3, 'three left: the bubble');
  // all places so far: 20..4, all without prize
  const soFar = f.eliminations.map((e) => e.place);
  assert.deepEqual(soFar, Array.from({ length: 17 }, (_, i) => 20 - i));
  assert.ok(f.eliminations.every((e) => e.prize === 0), 'nobody in the money yet');
  // next bust = 3rd place (bubble bursts, still no prize with 2 paid) — wait: paid = 2 → 3rd is the bubble
  const bubbleSeat = [...f.local.entries()].filter(([, r]) => r.alive).sort((a, b) => a[1].stack - b[1].stack)[0][0];
  const stacksB = Array.from({ length: 10 }, (_, i) => (f.localAt(i).alive ? (i === bubbleSeat ? 0 : f.localAt(i).stack) : null));
  const preB = Array.from({ length: 10 }, (_, i) => (f.localAt(i) ? f.localAt(i).stack : null));
  const [bubble] = f.settleHand({ stacks: stacksB, preStacks: preB });
  assert.equal(bubble.place, 3);
  assert.equal(bubble.prize, 0, '3rd place is the bubble (2 places paid)');
  assert.equal(f.totalRemaining(), 2);
  // 2nd place gets the 2nd prize; there are two players left, one busts → paid
  const two = [...f.local.entries()].filter(([, r]) => r.alive).sort((a, b) => a[1].stack - b[1].stack);
  const loser = two[0][0];
  const stacksC = Array.from({ length: 10 }, (_, i) => (f.localAt(i).alive ? (i === loser ? 0 : f.localAt(i).stack) : null));
  const preC = Array.from({ length: 10 }, (_, i) => (f.localAt(i) ? f.localAt(i).stack : null));
  const [second] = f.settleHand({ stacks: stacksC, preStacks: preC });
  assert.equal(second.place, 2);
  assert.equal(second.prize, r2(tour.prizeFor(2)));
  assert.ok(second.prize > 0, 'in the money');
  // every elimination exactly once with all fields
  const all = f.eliminations;
  assert.equal(all.length, 19);
  assert.equal(new Set(all.map((e) => e.place)).size, 19, 'unique places');
  for (const e of all) {
    assert.ok(e.origin === 'local' || e.origin === 'outside');
    assert.ok(e.name);
    assert.ok(e.place >= 2 && e.place <= 20);
    assert.equal(typeof e.prize, 'number');
  }
  assert.equal(f.totalRemaining(), 1, 'the winner remains');
});

function r2(x) { return Math.round(x * 100 + 1e-6) / 100; }
