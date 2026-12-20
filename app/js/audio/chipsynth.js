// PKR — parametric chip-move synthesiser (grain-based, pure ES module: no DOM, no WebAudio at import time).
//
// Grains: 6 real single-clack grains (g1..g6, ~85-163 ms) + 2 rattle beds (rattle_a 0.65 s, rattle_b 0.35 s) cut from
// the PKR reference recording ("Poker Chips Sound Effect", see work/chipref/ref.wav). 44.1 kHz mono 16-bit, peak -11 dBFS.
//
//   import { chipMovePlan, scheduleChipMove, chipMoveDuration, chipMoveEventCount } from './chipsynth.js';
//
//   const plan = chipMovePlan(count);                   // deterministic per count (same count -> same sound)
//   const plan2 = chipMovePlan(count, { duration: 1.2 });     // force the total length; timeline is scaled to fit
//   const alt = chipMovePlan(count, { variant: 1 });          // alternative take (used for the fixed chip100_a/b/c clips)
//   scheduleChipMove(ctx, destination, buffers, count, when = ctx.currentTime, { duration, gain, variant } = {})
//     // buffers = { grains: [AudioBuffer g1..g6], rattleA, rattleB }  -> returns the plan it scheduled (or null without grains)
//
// Scaling: duration saturates quickly, the GROWTH comes from mass/loudness (RMS rises with the stack size):
//   count   duration   clacks (incl. settle)   RMS target     vibrato           rattle layers / mass bed
//   1       0.09 s     1                       ~ -32 dBFS     -                 -
//   2       0.12 s     3                       ~ -31 dBFS     -                 -
//   5       0.19 s     8                       ~ -28.8 dBFS   -                 -
//   10      0.26 s     11                      ~ -27 dBFS     -                 -
//   25      0.40 s     19                      ~ -25.2 dBFS   6.0 Hz / 0.24     -
//   50      0.56 s     26                      ~ -24 dBFS     6.4 Hz / 0.32     -
//   100     0.80 s     38                      ~ -23 dBFS     6.8 Hz / 0.40     1 rattle layer + mass 0.12
//   250     1.05 s     61                      ~ -21.2 dBFS   7.3 Hz / 0.50     2 rattle layers + mass 0.19
//   500     1.30 s     88                      ~ -20 dBFS     7.7 Hz / 0.58     3 rattle layers + mass 0.25
//   1000    1.75 s     128                     ~ -18.5 dBFS   8.1 Hz / 0.62     3 rattle layers + mass 0.30
//   >1000   clamped to 1200 chips -> 2.0 s, 140 clacks, vibrato 8.2 Hz / 0.62, mass 0.31
//
// Plan shape:
//   { count, variant, duration,
//     vibrato: { rateHz, depth },                                   // depth 0 for count < 25
//     events: [ { t, grain, rate, gain, settle?, rattle? } ... ],   // grain = index 0..5 into buffers.grains; sorted by t
//     beds:   [ { type:'rattle', which:'a'|'b', t, dur, rate, gain },
//               { type:'noise',  t, dur, rate, gain } ... ] }       // 'noise' = low mass bed (110-350 Hz body + thumps);
//                                                                  // its 'rate' is the tremolo rate (Hz)

export const GRAIN_COUNT = 6;
export const GRAIN_NAMES = ['g1', 'g2', 'g3', 'g4', 'g5', 'g6'];
export const RATTLE_NAMES = ['rattle_a', 'rattle_b'];
export const MAX_CHIPS = 1200;

// ------------------------------------------------------------------ tunables (calibrated with OfflineAudioContext renders)
export const CHIPSYNTH_MASTER_GAIN = 1.0;
const EV_A = 2.82;                          // body events = round(EV_A * count^EV_P), capped at EV_MAX
const EV_P = 0.55;
const EV_MAX = 138;

// duration keys: chips -> seconds (log-interpolated in between; duration saturates, mass does the growing)
const DUR_KEYS = [
  [1, 0.09], [2, 0.12], [5, 0.19], [10, 0.26], [25, 0.40], [50, 0.56],
  [100, 0.80], [250, 1.05], [500, 1.30], [1000, 1.75], [1200, 2.0],
];

// RMS targets (dBFS, measured over the move itself) — loudness carries the "more chips = more mass" feeling
const RMS_KEYS = [
  [1, -32.2], [2, -31.0], [5, -28.8], [10, -27.0], [25, -25.2], [50, -24.0],
  [100, -23.0], [250, -21.2], [500, -20.0], [1000, -18.5], [1200, -18.2],
];

// Master gain per count so the rendered move hits its RMS target (OfflineAudioContext calibration, log-interpolated).
const GAIN_KEYS = [
  [1, 0.6918], [2, 0.7852], [5, 0.7161], [10, 0.7499], [25, 1.0471], [50, 1.349],
  [100, 1.4791], [250, 1.5488], [500, 1.6596], [1000, 1.9498], [1200, 1.8408],
];

// Soft limiter on the master bus: y = CEIL * tanh(KNEE * x) / tanh(KNEE). Small counts stay linear; big stacks are driven
// into the knee so their RMS climbs while the peak is capped at CEIL (-2.85 dBFS) — "more chips = more mass", never clips.
export const CHIP_CEILING = 0.72;
export const CHIP_KNEE = 2.0;
let _clipCurve = null;
export function softClipCurve() {
  if (_clipCurve) return _clipCurve;
  const size = 2049;
  const c = new Float32Array(size);
  const n = size - 1;
  for (let i = 0; i < size; i++) {
    const x = (i / n) * 2 - 1;
    c[i] = CHIP_CEILING * Math.tanh(CHIP_KNEE * x) / Math.tanh(CHIP_KNEE);
  }
  _clipCurve = c;
  return c;
}

// ------------------------------------------------------------------ small helpers
export function mulberry32(a) {
  let s = a >>> 0;
  return function () {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const r3 = (v) => Math.round(v * 1000) / 1000;
const r4 = (v) => Math.round(v * 10000) / 10000;

function logInterp(keys, count) {
  if (count <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    if (count <= keys[i][0]) {
      const [a, va] = keys[i - 1];
      const [b, vb] = keys[i];
      const u = (Math.log(count) - Math.log(a)) / (Math.log(b) - Math.log(a));
      return va + (vb - va) * u;
    }
  }
  return keys[keys.length - 1][1];
}

/** Chips count -> clamped integer 1..1200 (missing / NaN / < 1 -> 1). */
export function clampChipCount(countIn) {
  const v = Math.round(Number(countIn));
  if (!Number.isFinite(v) || v < 1) return 1;
  return Math.min(MAX_CHIPS, v);
}

/** Default move duration in seconds for a chip count (0.09 s at 1 chip → 0.80 s at 100 → 1.75 s at 1000 → 2.0 s cap). */
export function chipMoveDuration(countIn) {
  return logInterp(DUR_KEYS, clampChipCount(countIn));
}

/** Number of body clack events (settle clacks come on top: +1 for 2..24 chips, +2 for 25+). */
export function chipMoveEventCount(countIn) {
  const c = clampChipCount(countIn);
  if (c <= 2) return c;
  return Math.min(EV_MAX, Math.round(EV_A * Math.pow(c, EV_P)));
}

/** Low "mass" bed level (relative to the grain peaks): 0 at <= 10 chips, 0.12 at 100, 0.30 at 1000. */
export function chipMassLevel(countIn) {
  const c = clampChipCount(countIn);
  if (c <= 10) return 0;
  return r3(Math.max(0, Math.min(0.34, 0.18 * Math.log10(c / 10) - 0.06)));
}

/** Target RMS (dBFS) of the rendered move for a count. */
export function chipRmsTarget(countIn) {
  return logInterp(RMS_KEYS, clampChipCount(countIn));
}

/** Master gain for a count (loudness grows with the stack: 2 chips ≈ -31 dBFS RMS, 100 ≈ -23, 1000 ≈ -18.5, peak never clips). */
export function chipCountGain(countIn) {
  return logInterp(GAIN_KEYS, clampChipCount(countIn));
}

// ------------------------------------------------------------------ plan
export function chipMovePlan(countIn, opts = {}) {
  const count = clampChipCount(countIn);
  let variant = 0;
  let forced = null;
  if (typeof opts === 'number') {
    variant = opts;
  } else if (opts && typeof opts === 'object') {
    variant = Math.max(0, Math.floor(Number(opts.variant) || 0));
    const d = Number(opts.duration);
    if (Number.isFinite(d) && d > 0.04) forced = clamp(d, 0.05, 8);
  }

  const seedBase = (Math.imul(count, 2654435761) ^ 0x9e3779b9) >>> 0;
  // variant 0 keeps the plain count seed; other variants XOR in a variant constant
  const rnd = mulberry32(variant === 0 ? seedBase : ((seedBase ^ Math.imul(variant, 0x9E3779B1)) >>> 0));
  let duration = r3(chipMoveDuration(count));

  // vibrato / tremolo: rate 6.0-8.2 Hz, depth 0.24-0.62, only for count >= 25
  const vOn = count >= 25;
  const vRate = vOn ? Math.min(8.6, 6.0 + 2.2 * Math.log10(count / 25) / Math.log10(48)) : 0;
  const vDepth = vOn ? Math.min(0.62, 0.24 + 0.26 * Math.log10(count / 25)) : 0;
  const vPhase = rnd() * Math.PI * 2;

  const E = chipMoveEventCount(count);
  const body = duration * 0.90;
  const atk = Math.min(0.06, body * 0.25);
  const events = [];

  for (let i = 0; i < E; i++) {
    const u = E === 1 ? 0 : (i + 0.15 + rnd() * 0.7) / E;
    let t = Math.min(body, u * body);
    if (E > 3) t += (rnd() - 0.5) * (body / E) * 0.9;
    t = Math.max(0, Math.min(body, t));
    const vib = Math.sin(Math.PI * 2 * vRate * t + vPhase);
    let env = 1;
    if (E > 1 && t < atk) env *= 0.35 + 0.65 * (t / atk);            // quick attack (single-chip move starts at full level)
    const tailStart = body * 0.86;
    if (t > tailStart) env *= Math.max(0.25, 1 - 0.7 * (t - tailStart) / (body - tailStart));
    if (vOn) env *= 1 - vDepth * 0.55 * (0.5 + 0.5 * vib);           // tremolo at the vibrato rate
    if (count >= 8) env *= 0.62 + 0.38 * (0.5 + 0.5 * Math.sin(Math.PI * 2 * (t / Math.max(0.2, body)) * 1.5 + vPhase * 0.7)); // slow swell
    const gain = (0.55 + rnd() * 0.45) * env * (count <= 2 ? 1.0 : 0.92) * 0.85;
    const rate = 1 + (vOn ? vDepth * 0.075 * vib : 0) + (rnd() - 0.5) * 0.14;   // +-rate wobble = "brrrr"
    const grain = count <= 2
      ? (count === 1 ? Math.floor(rnd() * 2) : 1 + Math.floor(rnd() * 2))
      : Math.floor(rnd() * GRAIN_COUNT);
    events.push({ t: r3(t), grain, rate: r3(clamp(rate, 0.7, 1.45)), gain: r4(Math.max(0.02, gain)) });
  }

  // rattle beds: real cascade layer from the reference recording, joins at 40+ chips
  const beds = [];
  if (count >= 40) {
    const layers = count >= 400 ? 3 : count >= 120 ? 2 : 1;
    for (let k = 0; k < layers; k++) {
      const which = rnd() < 0.55 ? 'a' : 'b';
      const t = Math.max(0.03, body * (k === 0 ? 0.10 : rnd() * 0.55));
      beds.push({
        type: 'rattle', which, t: r3(t),
        dur: r3(Math.max(0.08, Math.min(duration - t, which === 'a' ? 0.66 : 0.36))),
        rate: r3((which === 'a' ? 0.94 : 1.0) + (rnd() - 0.5) * 0.10),
        gain: r3((count >= 400 ? 0.34 : count >= 120 ? 0.30 : 0.28) * (0.8 + rnd() * 0.3)),
      });
    }
  }
  // low "mass" bed: 110-350 Hz body + occasional thump, level rising with log count (0 at <= 10 chips, 0.12 at 100, 0.30 at 1000)
  const mass = chipMassLevel(count);
  if (mass > 0) {
    beds.push({ type: 'noise', t: 0.02, dur: r3(Math.max(0.12, duration - 0.04)), rate: r3(vRate || 6), gain: mass });
  }

  // closing settle clacks (the stack lands): 1 for 2..24 chips, 2 for 25+; the last one carries a short rattle roll
  const settle = count >= 25 ? 2 : count >= 2 ? 1 : 0;
  for (let s = 0; s < settle; s++) {
    const ev = {
      t: r3(Math.max(0.02, duration - 0.10 + s * 0.055 + rnd() * 0.02)),
      grain: s === 0 ? 0 : 2,
      rate: r3(0.96 + rnd() * 0.08),
      gain: r3(0.82 - s * 0.28),
      settle: true,
    };
    if (count >= 25 && s === settle - 1) ev.rattle = true;
    events.push(ev);
  }
  events.sort((a, b) => a.t - b.t);

  // optional forced duration: scale / compress the whole timeline so every event and bed fits [0, forced]
  if (forced != null && Math.abs(forced - duration) > 0.001) {
    const k = forced / duration;
    for (const e of events) e.t = r3(clamp(e.t * k, 0, Math.max(0, forced - 0.005)));
    for (const b of beds) {
      b.t = r3(clamp(b.t * k, 0, Math.max(0, forced - 0.03)));
      b.dur = r3(Math.max(0.02, Math.min(b.dur * k, forced - b.t)));
    }
    events.sort((a, b) => a.t - b.t);
    duration = r3(forced);
  }

  return {
    count, variant, duration,
    vibrato: { rateHz: r3(vRate), depth: r3(vDepth) },
    events, beds,
  };
}

// ------------------------------------------------------------------ WebAudio scheduler
function addTremolo(ctx, param, t, dur, rateHz, depth, base) {
  if (typeof ctx.createOscillator !== 'function' || !(rateHz > 0) || !(depth > 0)) return;
  try {
    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = rateHz;
    const lg = ctx.createGain();
    const depthAbs = base * depth;
    lg.gain.setValueAtTime(depthAbs, t);
    lg.gain.setValueAtTime(depthAbs, t + Math.max(0.02, dur - 0.09));
    lg.gain.linearRampToValueAtTime(0, t + dur);
    lfo.connect(lg);
    lg.connect(param);
    lfo.start(t);
    try { lfo.stop(t + dur + 0.02); } catch (_) { /* ignore */ }
    lfo.onended = () => { try { lfo.disconnect(); lg.disconnect(); } catch (_) { /* ignore */ } };
  } catch (_) { /* ignore */ }
}

/**
 * Deterministic "mass" bed buffer: band-limited rumble (110-350 Hz) with occasional low thumps (70-115 Hz),
 * peak-normalised to the same level as the grains so bed.gain acts as a relative level.
 */
function makeNoiseBedBuffer(ctx, dur, seed) {
  try {
    if (typeof ctx.createBuffer !== 'function' || typeof ctx.sampleRate !== 'number') return null;
    const sr = ctx.sampleRate;
    const len = Math.max(1, Math.floor(sr * Math.min(Math.max(dur, 0.2) + 0.1, 3.0)));
    const buf = ctx.createBuffer(1, len, sr);
    const d = buf.getChannelData(0);
    const rnd = mulberry32(((seed >>> 0) || 1));
    const c1 = 1 - Math.exp(-2 * Math.PI * 340 / sr);
    const c2 = 1 - Math.exp(-2 * Math.PI * 105 / sr);
    let a1 = 0, a2 = 0, pk = 1e-9;
    let nextThump = 0.03 + rnd() * 0.10;
    let thT = -1, thF = 80, thAmp = 1;
    for (let i = 0; i < len; i++) {
      const t = i / sr;
      const w = rnd() * 2 - 1;
      a1 += (w - a1) * c1;
      a2 += (a1 - a2) * c2;
      let v = (a1 - a2) * 7.0;                       // 110-340 Hz body
      if (t >= nextThump) {
        thT = t; thF = 70 + rnd() * 42; thAmp = 0.75 + rnd() * 0.55;
        nextThump = t + 0.15 + rnd() * 0.17;
      }
      if (thT >= 0) {
        const tau = t - thT;
        v += Math.sin(2 * Math.PI * thF * tau) * Math.exp(-tau / 0.05) * thAmp * 1.7;
      }
      d[i] = v;
      const av = v < 0 ? -v : v;
      if (av > pk) pk = av;
    }
    const k = 0.28 / pk;                             // same peak level as the -11 dBFS grains
    for (let i = 0; i < len; i++) d[i] *= k;
    return buf;
  } catch (_) { return null; }
}

/**
 * Schedule a chip-move on WebAudio. Everything is routed through one master GainNode into `destination`.
 *   ctx         AudioContext / OfflineAudioContext
 *   destination AudioNode (e.g. the game's sfx bus) — defaults to ctx.destination
 *   buffers     { grains:[AudioBuffer x6], rattleA, rattleB }
 *   count       chip count 1..1000+ (clamped to 1..1200)
 *   when        AudioContext time to start at (default ctx.currentTime)
 *   opts        { duration?: seconds (forced length), gain?: extra multiplier, variant?: int }
 * Returns the plan that was scheduled, or null when no grains are available.
 */
export function scheduleChipMove(ctx, destination, buffers, count, when, opts = {}) {
  if (!ctx || typeof ctx.createBufferSource !== 'function' || typeof ctx.createGain !== 'function') return null;
  const grains = buffers && Array.isArray(buffers.grains) ? buffers.grains : null;
  if (!grains || !grains.length || !grains.some(Boolean)) return null;
  let o = opts;
  if (typeof o === 'number') o = { variant: o };
  o = o && typeof o === 'object' ? o : {};
  const plan = chipMovePlan(count, { variant: o.variant, duration: o.duration });
  const t0 = (typeof when === 'number' && Number.isFinite(when)) ? when : ctx.currentTime;
  const dest = destination || ctx.destination;
  const extra = Number.isFinite(Number(o.gain)) && Number(o.gain) >= 0 ? Number(o.gain) : 1;
  const master = ctx.createGain();
  master.gain.value = CHIPSYNTH_MASTER_GAIN * chipCountGain(plan.count) * extra;
  const chain = [master];
  let tail = master;
  if (typeof ctx.createWaveShaper === 'function') {
    // soft limiter: RMS climbs with the stack size, peak is capped at CHIP_CEILING (-2.85 dBFS)
    const shaper = ctx.createWaveShaper();
    shaper.curve = softClipCurve();
    try { shaper.oversample = '2x'; } catch (_) { /* ignore */ }
    tail.connect(shaper);
    tail = shaper;
    chain.push(shaper);
  }
  tail.connect(dest);
  const vib = plan.vibrato || { rateHz: 0, depth: 0 };
  const vOn = vib.depth > 0 && vib.rateHz > 0;

  // ---- clack events
  for (const e of plan.events) {
    const buf = grains[(((e.grain | 0) % grains.length) + grains.length) % grains.length];
    if (!buf) continue;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = e.rate;
    const g = ctx.createGain();
    g.gain.value = e.gain;
    src.connect(g);
    g.connect(master);
    const t = t0 + e.t;
    const dur = (buf.duration || 0.12) / Math.max(0.25, e.rate);
    src.start(t);
    try { src.stop(t + dur + 0.03); } catch (_) { /* ignore */ }
    src.onended = () => { try { src.disconnect(); g.disconnect(); } catch (_) { /* ignore */ } };
    if (e.rattle && buffers.rattleA) {
      // closing clack: short quiet rattle roll under the landing chip
      try {
        const r = ctx.createBufferSource();
        r.buffer = buffers.rattleA;
        r.playbackRate.value = 0.9;
        const rg = ctx.createGain();
        rg.gain.setValueAtTime(0.0001, t);
        rg.gain.linearRampToValueAtTime(0.2, t + 0.012);
        rg.gain.setValueAtTime(0.2, t + 0.06);
        rg.gain.linearRampToValueAtTime(0.0001, t + 0.15);
        r.connect(rg);
        rg.connect(master);
        r.start(t);
        r.stop(t + 0.17);
        r.onended = () => { try { r.disconnect(); rg.disconnect(); } catch (_) { /* ignore */ } };
      } catch (_) { /* ignore */ }
    }
  }

  // ---- beds
  for (const b of plan.beds || []) {
    try {
      const t = t0 + b.t;
      const dur = Math.max(0.03, b.dur);
      if (b.type === 'rattle') {
        const buf = b.which === 'b' ? buffers.rattleB : buffers.rattleA;
        if (!buf) continue;
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        src.playbackRate.value = b.rate;
        const g = ctx.createGain();
        const fade = Math.min(0.07, dur * 0.25);
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(b.gain, t + 0.015);
        g.gain.setValueAtTime(b.gain, t + Math.max(0.016, dur - fade));
        g.gain.linearRampToValueAtTime(0.0001, t + dur);
        src.connect(g);
        g.connect(master);
        src.start(t);
        src.stop(t + dur + 0.02);
        src.onended = () => { try { src.disconnect(); g.disconnect(); } catch (_) { /* ignore */ } };
        if (vOn) addTremolo(ctx, g.gain, t, dur, vib.rateHz, vib.depth * 0.55, b.gain);
      } else if (b.type === 'noise') {
        const nb = makeNoiseBedBuffer(ctx, dur, (plan.count * 7919 + plan.variant * 104729 + Math.round(b.t * 1000)) >>> 0);
        if (!nb) continue;
        const src = ctx.createBufferSource();
        src.buffer = nb;
        src.loop = true;
        const g = ctx.createGain();
        const atkT = Math.min(dur * 0.22, 0.12);
        g.gain.setValueAtTime(0.0001, t);
        g.gain.linearRampToValueAtTime(b.gain, t + Math.max(0.01, atkT));
        g.gain.setValueAtTime(b.gain, t + Math.max(atkT + 0.01, dur - Math.min(dur * 0.28, 0.14)));
        g.gain.linearRampToValueAtTime(0.0001, t + dur);
        src.connect(g);
        g.connect(master);
        src.start(t);
        src.stop(t + dur + 0.03);
        src.onended = () => { try { src.disconnect(); g.disconnect(); } catch (_) { /* ignore */ } };
        if (vOn) addTremolo(ctx, g.gain, t, dur, b.rate || vib.rateHz, vib.depth * 0.5, b.gain);
      }
    } catch (_) { /* ignore a failing bed, the clacks still play */ }
  }

  // ---- release the master node after the move has finished
  if (typeof setTimeout === 'function') {
    try {
      const totalMs = Math.max(0, (t0 - (ctx.currentTime || 0) + plan.duration + 0.5) * 1000);
      const tm = setTimeout(() => { for (const n of chain) { try { n.disconnect(); } catch (_) { /* ignore */ } } }, totalMs);
      if (tm && typeof tm.unref === 'function') tm.unref();
    } catch (_) { /* ignore */ }
  }
  return plan;
}

export default { chipMovePlan, scheduleChipMove, chipMoveDuration, chipMoveEventCount, clampChipCount, chipMassLevel, chipCountGain };
