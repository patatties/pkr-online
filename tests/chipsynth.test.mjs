// chipsynth.test.mjs — parametric chip-move plan (app/js/audio/chipsynth.js): determinism, scaling with chip count
// (duration saturates, loudness/mass grows), vibrato/tremolo, beds, forced duration, clamping and guards.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as CS from '../app/js/audio/chipsynth.js';

const { chipMovePlan, scheduleChipMove, chipMoveDuration, chipMoveEventCount, clampChipCount, chipMassLevel, chipRmsTarget, chipCountGain } = CS;
const COUNTS = [1, 2, 5, 10, 25, 50, 100, 250, 500, 1000, 1200];
const total = (p) => p.events.length;
const settleCount = (p) => p.events.filter((e) => e.settle).length;
const rattles = (p) => p.beds.filter((b) => b.type === 'rattle').length;
const noises = (p) => p.beds.filter((b) => b.type === 'noise');

function assertFiniteTree(obj, where = 'plan') {
  if (typeof obj === 'number') { assert.ok(Number.isFinite(obj), `${where} not finite: ${obj}`); return; }
  if (Array.isArray(obj)) { obj.forEach((v, i) => assertFiniteTree(v, `${where}[${i}]`)); return; }
  if (obj && typeof obj === 'object') { for (const k of Object.keys(obj)) assertFiniteTree(obj[k], `${where}.${k}`); }
}

test('chipsynth: module exports a pure plan + scheduler API (no DOM needed)', () => {
  assert.equal(typeof chipMovePlan, 'function');
  assert.equal(typeof scheduleChipMove, 'function');
  assert.equal(typeof chipMoveDuration, 'function');
  assert.equal(typeof chipMoveEventCount, 'function');
  assert.deepEqual(CS.GRAIN_NAMES, ['g1', 'g2', 'g3', 'g4', 'g5', 'g6']);
  assert.deepEqual(CS.RATTLE_NAMES, ['rattle_a', 'rattle_b']);
  assert.equal(CS.MAX_CHIPS, 1200);
  // scheduler guards: no ctx / no buffers -> null, never throws
  assert.equal(scheduleChipMove(null, null, null, 10), null);
  assert.equal(scheduleChipMove({}, null, null, 10), null);
  assert.equal(scheduleChipMove({ createBufferSource() {}, createGain() {} }, null, {}, 10), null);
  assert.equal(scheduleChipMove({ createBufferSource() {}, createGain() {} }, null, { grains: [] }, 10), null);
  assert.equal(scheduleChipMove({ createBufferSource() {}, createGain() {} }, null, { grains: [null, null] }, 10), null);
});

test('chipsynth: same count -> same plan (deterministic), variants give different takes, numeric 2nd arg = variant', () => {
  for (const c of COUNTS) {
    assert.deepEqual(chipMovePlan(c), chipMovePlan(c), `count ${c}`);
    assert.equal(JSON.stringify(chipMovePlan(c)), JSON.stringify(chipMovePlan(c)), `count ${c} json`);
  }
  const a = JSON.stringify(chipMovePlan(100));
  const b = JSON.stringify(chipMovePlan(100, { variant: 1 }));
  const c = JSON.stringify(chipMovePlan(100, { variant: 2 }));
  assert.notEqual(a, b); assert.notEqual(b, c); assert.notEqual(a, c);
  assert.equal(JSON.stringify(chipMovePlan(100, 1)), b, 'numeric 2nd arg behaves like { variant: 1 }');
  assert.equal(chipMovePlan(100, { variant: 1 }).variant, 1);
  // different counts -> different plans
  assert.notEqual(JSON.stringify(chipMovePlan(100)), JSON.stringify(chipMovePlan(101)));
});

test('chipsynth: duration keyframes — saturates fast (0.09 s at 1 chip → 0.80 s at 100 → 1.75 s at 1000 → 2.0 s cap)', () => {
  const want = { 1: 0.09, 2: 0.12, 5: 0.19, 10: 0.26, 25: 0.40, 50: 0.56, 100: 0.80, 250: 1.05, 500: 1.30, 1000: 1.75, 1200: 2.0 };
  for (const c of COUNTS) {
    assert.ok(Math.abs(chipMoveDuration(c) - want[c]) < 0.002, `dur(${c}) = ${chipMoveDuration(c)} want ${want[c]}`);
    assert.ok(Math.abs(chipMovePlan(c).duration - want[c]) < 0.002, `plan(${c}).duration`);
  }
  for (let i = 1; i < COUNTS.length; i++) assert.ok(chipMoveDuration(COUNTS[i]) > chipMoveDuration(COUNTS[i - 1]), `duration rises ${COUNTS[i - 1]} -> ${COUNTS[i]}`);
  // >1000 keeps scaling up to the 1200 clamp, which lands at ~1.9-2.1 s
  assert.equal(clampChipCount(1001), 1001);
  assert.ok(chipMoveDuration(1001) > chipMoveDuration(1000) && chipMoveDuration(1001) < 1.9);
  for (const c of [1201, 1500, 5000, 1e9]) {
    assert.equal(clampChipCount(c), 1200);
    assert.equal(chipMovePlan(c).count, 1200);
    const d = chipMovePlan(c).duration;
    assert.ok(d >= 1.9 && d <= 2.1, `clamped duration ${d}`);
  }
  // intermediates are log-interpolated
  const d50 = chipMoveDuration(50);
  assert.ok(d50 > chipMoveDuration(25) && d50 < chipMoveDuration(100));
  // invalid counts clamp to 1
  for (const c of [0, -3, NaN, undefined, null, 'abc']) {
    assert.equal(clampChipCount(c), 1);
    assert.equal(chipMovePlan(c).count, 1);
    assert.equal(chipMovePlan(c).events.length, 1);
  }
  assert.equal(clampChipCount('250'), 250);
});

test('chipsynth: clack events grow with the stack (1 → 1, 10 → 11, 100 → 38, 500 → 88, 1000 → 128 incl. settle)', () => {
  const ev = Object.fromEntries(COUNTS.map((c) => [c, total(chipMovePlan(c))]));
  assert.equal(ev[1], 1);
  assert.ok(ev[2] >= 2 && ev[2] <= 3, `2 chips -> ${ev[2]}`);
  assert.ok(ev[10] >= 8 && ev[10] <= 12, `10 chips -> ${ev[10]}`);
  assert.ok(ev[100] >= 35 && ev[100] <= 55, `100 chips -> ${ev[100]}`);
  assert.ok(ev[500] >= 75 && ev[500] <= 95, `500 chips -> ${ev[500]}`);
  assert.ok(ev[1000] >= 100 && ev[1000] <= 140, `1000 chips -> ${ev[1000]}`);
  for (let i = 1; i < COUNTS.length; i++) assert.ok(ev[COUNTS[i]] > ev[COUNTS[i - 1]], `events grow ${COUNTS[i - 1]} -> ${COUNTS[i]}`);
  // settle clacks: none for 1 chip, 1 for 2..24, 2 for 25+
  assert.equal(settleCount(chipMovePlan(1)), 0);
  assert.equal(settleCount(chipMovePlan(2)), 1);
  assert.equal(settleCount(chipMovePlan(10)), 1);
  assert.equal(settleCount(chipMovePlan(25)), 2);
  assert.equal(settleCount(chipMovePlan(1000)), 2);
  // body event count helper
  assert.equal(chipMoveEventCount(1), 1);
  assert.equal(chipMoveEventCount(10), 10);
  assert.ok(chipMoveEventCount(100) >= 30 && chipMoveEventCount(100) <= 55);
});

test('chipsynth: loudness carries the growth — RMS target rises with count (2 → −31, 10 → −27, 100 → −23, 1000 → −18.5 dBFS)', () => {
  assert.ok(Math.abs(chipRmsTarget(2) - (-31.0)) < 0.05);
  assert.ok(Math.abs(chipRmsTarget(10) - (-27.0)) < 0.05);
  assert.ok(Math.abs(chipRmsTarget(100) - (-23.0)) < 0.05);
  assert.ok(Math.abs(chipRmsTarget(1000) - (-18.5)) < 0.05);
  for (let i = 1; i < COUNTS.length; i++) {
    assert.ok(chipRmsTarget(COUNTS[i]) > chipRmsTarget(COUNTS[i - 1]) + 0.15, `rms target rises ${COUNTS[i - 1]} -> ${COUNTS[i]}`);
    assert.ok(chipCountGain(COUNTS[i]) > 0.5 && chipCountGain(COUNTS[i]) < 4, `gain calibration sane at ${COUNTS[i]}`);
  }
  assert.ok(chipRmsTarget(100) - chipRmsTarget(2) >= 7.5, '100 chips is at least 7.5 dB louder than 2 chips');
  assert.ok(chipRmsTarget(1000) - chipRmsTarget(100) >= 4, '1000 chips is at least 4 dB louder than 100 chips');
  assert.ok(CS.CHIP_CEILING <= 0.75 && CS.CHIP_CEILING >= 0.65, 'soft limiter ceiling around −3 dBFS');
  // mass bed level: 0 at <= 10 chips, ~0.12 at 100, ~0.30 at 1000
  assert.equal(chipMassLevel(1), 0); assert.equal(chipMassLevel(2), 0); assert.equal(chipMassLevel(10), 0);
  assert.ok(Math.abs(chipMassLevel(100) - 0.12) < 0.01, 'mass at 100 = ' + chipMassLevel(100));
  assert.ok(Math.abs(chipMassLevel(1000) - 0.30) < 0.01, 'mass at 1000 = ' + chipMassLevel(1000));
  assert.ok(chipMassLevel(250) > chipMassLevel(100) && chipMassLevel(500) > chipMassLevel(250) && chipMassLevel(1000) > chipMassLevel(500));
});

test('chipsynth: vibrato for >= 25 chips (rate 6–9 Hz, depth grows with log count), none below 25', () => {
  for (const c of [1, 2, 5, 10, 24]) {
    const p = chipMovePlan(c);
    assert.equal(p.vibrato.depth, 0, `depth at ${c}`);
    assert.equal(p.vibrato.rateHz, 0, `rate at ${c}`);
  }
  let prevDepth = 0;
  for (const c of [25, 50, 100, 250, 500, 1000, 1200]) {
    const v = chipMovePlan(c).vibrato;
    assert.ok(v.depth > 0 && v.depth <= 0.62, `depth ${c} = ${v.depth}`);
    assert.ok(v.rateHz >= 6 && v.rateHz <= 9, `rate ${c} = ${v.rateHz}`);
    assert.ok(v.depth >= prevDepth, `depth grows at ${c}`);
    prevDepth = v.depth;
  }
  assert.ok(Math.abs(chipMovePlan(25).vibrato.rateHz - 6.0) < 0.05);
  assert.ok(Math.abs(chipMovePlan(25).vibrato.depth - 0.24) < 0.01);
  assert.ok(chipMovePlan(1000).vibrato.depth >= 0.55);
  // vibrato shows up in the events: rates spread wider around 1.0 for big counts than the plain +-7 % jitter would give
  const big = chipMovePlan(1000);
  const rates = big.events.map((e) => e.rate);
  assert.ok(Math.max(...rates) - Math.min(...rates) > 0.14, 'rate wobble present at 1000 chips');
});

test('chipsynth: rattle + mass beds — none below 40 chips, 1/2/3 rattle layers, mass bed from 25+', () => {
  for (const c of [1, 2, 10, 25, 39]) {
    assert.equal(rattles(chipMovePlan(c)), 0, `no rattle at ${c}`);
  }
  assert.equal(rattles(chipMovePlan(40)), 1);
  assert.equal(rattles(chipMovePlan(119)), 1);
  assert.equal(rattles(chipMovePlan(120)), 2);
  assert.equal(rattles(chipMovePlan(399)), 2);
  assert.equal(rattles(chipMovePlan(400)), 3);
  assert.equal(rattles(chipMovePlan(1000)), 3);
  assert.equal(noises(chipMovePlan(10)).length, 0);
  assert.equal(noises(chipMovePlan(25)).length, 1);
  const n100 = noises(chipMovePlan(100))[0];
  assert.ok(Math.abs(n100.gain - 0.12) < 0.01, 'mass bed gain at 100 = ' + n100.gain);
  const n1000 = noises(chipMovePlan(1000))[0];
  assert.ok(Math.abs(n1000.gain - 0.30) < 0.01, 'mass bed gain at 1000 = ' + n1000.gain);
  assert.ok(n1000.dur > 1.2 && Math.abs(n1000.t + n1000.dur - 1.71) < 0.05, 'mass bed spans the move');
  for (const b of chipMovePlan(1000).beds) {
    assert.ok(['rattle', 'noise'].includes(b.type));
    if (b.type === 'rattle') assert.ok(b.which === 'a' || b.which === 'b');
  }
});

test('chipsynth: plan structure — events sorted, inside [0, duration], finite values, sane ranges', () => {
  for (const c of [...COUNTS, 0, 3, 7, 24, 40, 120, 400, 750, 1500, 1e6]) {
    const p = chipMovePlan(c);
    assert.ok(p.duration > 0 && p.duration <= 2.5, 'duration ' + p.duration);
    assert.ok(p.events.length >= 1);
    for (let i = 0; i < p.events.length; i++) {
      const e = p.events[i];
      if (i > 0) assert.ok(p.events[i - 1].t <= e.t, `events sorted (count ${c})`);
      assert.ok(e.t >= 0 && e.t <= p.duration, `event t ${e.t} within [0, ${p.duration}]`);
      assert.ok(Number.isInteger(e.grain) && e.grain >= 0 && e.grain <= 5, 'grain index ' + e.grain);
      assert.ok(e.rate >= 0.7 && e.rate <= 1.45, 'rate ' + e.rate);
      assert.ok(e.gain > 0 && e.gain <= 1.2, 'gain ' + e.gain);
    }
    for (const b of p.beds) {
      assert.ok(b.t >= 0 && b.t <= p.duration, `bed t ${b.t}`);
      assert.ok(b.dur > 0 && b.t + b.dur <= p.duration + 1e-6, `bed fits [0, ${p.duration}]: ${b.t}+${b.dur}`);
      assert.ok(b.gain > 0 && b.gain < 1, 'bed gain ' + b.gain);
    }
    const last = p.events[p.events.length - 1];
    if (p.count >= 2) {
      assert.ok(last.t >= p.duration - 0.12, `plan ends with a closing clack near the end (${last.t} vs ${p.duration})`);
      if (p.duration >= 0.4) assert.equal(last.settle, true, 'last event is the settle clack');
    } else assert.equal(p.events.length, 1, 'a single chip is one clack');
    assertFiniteTree(p);
    assert.deepEqual(JSON.parse(JSON.stringify(p)), p, 'JSON-safe (no undefined/NaN)');
  }
  // closing clack carries the rattle flag for 25+ chips
  const p100 = chipMovePlan(100);
  assert.equal(p100.events[p100.events.length - 1].rattle, true);
  assert.equal(p100.events.filter((e) => e.rattle).length, 1);
  assert.equal(chipMovePlan(10).events.some((e) => e.rattle), false);
});

test('chipsynth: forced duration ({duration}) scales the timeline so events + beds fit [0, duration]', () => {
  const p = chipMovePlan(300, { duration: 1.2 });
  assert.equal(p.duration, 1.2);
  assert.deepEqual(chipMovePlan(300, { duration: 1.2 }), p, 'deterministic with forced duration');
  assert.equal(p.count, 300);
  const lastT = p.events[p.events.length - 1].t;
  assert.ok(lastT <= 1.2 + 1e-9, 'last event <= 1.2: ' + lastT);
  assert.ok(lastT >= 1.05, 'last event near the end: ' + lastT);
  for (const e of p.events) assert.ok(e.t >= 0 && e.t <= 1.2);
  for (const b of p.beds) assert.ok(b.t + b.dur <= 1.2 + 1e-6, `bed fits: ${b.t}+${b.dur}`);
  const base = chipMovePlan(300);
  assert.equal(p.events.length, base.events.length, 'same clack count, just re-timed');
  // compressing a 1000-chip cascade into 0.6 s keeps every clack inside the window
  const fast = chipMovePlan(1000, { duration: 0.6 });
  assert.equal(fast.duration, 0.6);
  assert.equal(fast.events.length, 128);
  assert.ok(fast.events[fast.events.length - 1].t <= 0.6 && fast.events[fast.events.length - 1].t >= 0.55);
  assert.ok(fast.beds.every((b) => b.t + b.dur <= 0.6 + 1e-6));
  // stretching a 50-chip move to 2 s
  const slow = chipMovePlan(50, { duration: 2.0 });
  assert.equal(slow.duration, 2.0);
  assert.ok(slow.events[slow.events.length - 1].t > 1.7, 'stretched: last event ' + slow.events[slow.events.length - 1].t);
  // variant + duration combine
  const v1 = chipMovePlan(100, { variant: 1, duration: 0.9 });
  assert.equal(v1.variant, 1); assert.equal(v1.duration, 0.9);
  assert.notEqual(JSON.stringify(v1), JSON.stringify(chipMovePlan(100, { duration: 0.9 })));
  // invalid durations are ignored (keyframe duration stays)
  for (const d of [-1, 0, 0.01, NaN, 'abc', null, undefined]) {
    assert.equal(chipMovePlan(100, { duration: d }).duration, 0.8, 'invalid duration ' + String(d));
  }
  // extreme durations are clamped to a sane range
  assert.ok(chipMovePlan(100, { duration: 0.001 }).duration >= 0.05);
  assert.ok(chipMovePlan(100, { duration: 999 }).duration <= 8);
});

test('chipsynth: performance — planning 1..1000 chips stays cheap (pure, sync)', () => {
  const t0 = performance.now();
  for (let c = 1; c <= 1000; c += 7) { const p = chipMovePlan(c); assert.ok(p.events.length >= 1); }
  const ms = performance.now() - t0;
  assert.ok(ms < 400, `144 plans took ${ms.toFixed(1)} ms`);
});
