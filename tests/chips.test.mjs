// chips.test.mjs — PKR chip-movement sound pack (10 WAVs cut from the reference recording "Poker Chips
// Sound Effect" / GFX Sounds, user-supplied as the quality base) + playChips bucket mapping.
// chip100_a/b/c are re-rendered from the same reference grains with chipsynth.js (long cascade + vibrato, ~0.8-0.95 s).
// These tests check format, levels, duration/onset shape per bucket, spectral character and uniqueness.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { chipBucket, CHIP_SOUNDS, PKRAudio, SFX_NAMES } from '../app/js/audio/audio.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.resolve(HERE, '../app/assets/audio/chips');
const SR = 44100;

// ------------------------------------------------------------------ wav + dsp helpers
function readWav(file) {
  const b = fs.readFileSync(file);
  assert.equal(b.toString('latin1', 0, 4), 'RIFF', file + ' RIFF');
  assert.equal(b.toString('latin1', 8, 12), 'WAVE', file + ' WAVE');
  let off = 12, fmt = null, data = null;
  while (off + 8 <= b.length) {
    const id = b.toString('latin1', off, off + 4);
    const size = b.readUInt32LE(off + 4);
    if (id === 'fmt ') fmt = { format: b.readUInt16LE(off + 8), channels: b.readUInt16LE(off + 10), rate: b.readUInt32LE(off + 12), bits: b.readUInt16LE(off + 22) };
    if (id === 'data') data = b.subarray(off + 8, off + 8 + size);
    off += 8 + size + (size & 1);
  }
  assert.ok(fmt && data, file + ' fmt/data chunks');
  assert.equal(fmt.format, 1, file + ' PCM');
  assert.equal(fmt.channels, 1, file + ' mono');
  assert.equal(fmt.rate, SR, file + ' 44100 Hz');
  assert.equal(fmt.bits, 16, file + ' 16-bit');
  const n = data.length / 2;
  const x = new Float64Array(n);
  for (let i = 0; i < n; i++) x[i] = data.readInt16LE(i * 2) / 32768;
  return { x, bytes: b.length, sha: crypto.createHash('sha256').update(b).digest('hex') };
}

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = -2 * Math.PI / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const vr = re[b] * cr - im[b] * ci;
        const vi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - vr; im[b] = im[a] - vi;
        re[a] += vr; im[a] += vi;
        const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
}

function analyze({ x }) {
  const n = x.length;
  const dur = n / SR;
  let peak = 0, sq = 0;
  for (let i = 0; i < n; i++) { const a = Math.abs(x[i]); if (a > peak) peak = a; sq += x[i] * x[i]; }
  const rms = Math.sqrt(sq / n);
  const db = (v) => 20 * Math.log10(Math.max(1e-12, v));

  // Welch PSD (1024 hann, hop 512), energy-gated, mean spectrum
  const W = 1024, H = 512, bins = W / 2 + 1;
  const win = new Float64Array(W);
  for (let i = 0; i < W; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (W - 1));
  const P = new Float64Array(bins);
  const frameE = [];
  const frames = [];
  for (let s = 0; s + W <= n; s += H) {
    const re = new Float64Array(W), im = new Float64Array(W);
    let e = 0;
    for (let i = 0; i < W; i++) { re[i] = x[s + i] * win[i]; e += re[i] * re[i]; }
    frames.push({ s, e });
  }
  const eMax = Math.max(...frames.map((f) => f.e));
  let used = 0;
  for (const f of frames) {
    if (f.e < eMax * 10 ** (-3.5)) continue; // -35 dB gate
    const re = new Float64Array(W), im = new Float64Array(W);
    for (let i = 0; i < W; i++) re[i] = x[f.s + i] * win[i];
    fft(re, im);
    for (let k = 0; k < bins; k++) P[k] += re[k] * re[k] + im[k] * im[k];
    used++;
  }
  for (let k = 0; k < bins; k++) P[k] /= Math.max(1, used);
  const hz = (k) => k * SR / W;
  let tot = 0, cen = 0, low = 0;
  for (let k = 0; k < bins; k++) {
    const f = hz(k), p = P[k];
    if (f <= 12000) tot += p;
    if (f >= 120 && f <= 12000) cen += f * p;
    if (f < 400) low += p;
  }
  let cum = 0, roll85 = 0, totBand = 0;
  const b0 = Math.round(120 * W / SR), b1 = Math.round(12000 * W / SR);
  for (let k = b0; k <= b1; k++) totBand += P[k];
  for (let k = b0; k <= b1; k++) { cum += P[k]; if (cum >= 0.85 * totBand) { roll85 = hz(k); break; } }
  // spectral flatness 400..8000 Hz (Wiener entropy: 1 = white noise, ~0 = pure tone)
  const f0 = Math.round(400 * W / SR), f1 = Math.round(8000 * W / SR);
  let sumP = 0, sumLog = 0, maxBin = 0, bandSum = 0;
  for (let k = f0; k <= f1; k++) {
    const p = P[k] + 1e-20;
    sumP += p; sumLog += Math.log(p);
    if (P[k] > maxBin) maxBin = P[k];
    bandSum += P[k];
  }
  const flatness = Math.exp(sumLog / (f1 - f0 + 1)) / (sumP / (f1 - f0 + 1));
  const peakBinRatio = maxBin / (bandSum + 1e-20);

  // 1 ms RMS envelope → onset (clack) counting
  const hop = 44, m = Math.floor(n / hop);
  const env = new Float64Array(m);
  for (let i = 0; i < m; i++) { let e = 0; for (let j = 0; j < hop; j++) { const v = x[i * hop + j]; e += v * v; } env[i] = Math.sqrt(e / hop); }
  const sm = new Float64Array(m);
  for (let i = 0; i < m; i++) sm[i] = 0.25 * env[Math.max(0, i - 1)] + 0.5 * env[i] + 0.25 * env[Math.min(m - 1, i + 1)];
  const envMax = Math.max(...sm);
  const peaks = [];
  for (let i = 2; i < m - 2; i++) {
    if (sm[i] < envMax * 0.12) continue;
    if (!(sm[i] >= sm[i - 1] && sm[i] > sm[i + 1] && sm[i] >= sm[i - 2] && sm[i] > sm[i + 2])) continue;
    let mn = Infinity;
    for (let j = Math.max(0, i - 14); j < i; j++) mn = Math.min(mn, sm[j]);
    if (sm[i] - mn < envMax * 0.10) continue;
    if (peaks.length && i - peaks[peaks.length - 1] < 8) { if (sm[i] > sm[peaks[peaks.length - 1]]) peaks[peaks.length - 1] = i; }
    else peaks.push(i);
  }
  return {
    dur, peakDb: db(peak), rmsDb: db(rms), crestDb: db(peak / rms),
    centroid: cen / (totBand + 1e-20), roll85, lowFrac: low / (tot + 1e-20),
    flatness, peakBinRatio, onsets: peaks.length,
  };
}

const NAMES = ['chip2_a', 'chip2_b', 'chip2_c', 'chip10_a', 'chip10_b', 'chip10_c', 'chip10_d', 'chip100_a', 'chip100_b', 'chip100_c'];
const BUCKET = { chip2: 2, chip10: 10, chip100: 100 };

function bucketOf(name) {
  return name.startsWith('chip100_') ? 100 : name.startsWith('chip10_') ? 10 : 2;
}

test('chips: 10 WAV files exist — 44.1 kHz mono 16-bit PCM, valid headers, sane sizes', () => {
  const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.wav')).sort();
  assert.deepEqual(files, NAMES.map((n) => n + '.wav').sort());
  let total = 0;
  for (const n of NAMES) {
    const { bytes } = readWav(path.join(DIR, n + '.wav'));
    assert.ok(bytes > 6000 && bytes < 120000, `${n} size ${bytes}`);
    total += bytes;
  }
  assert.ok(total > 280000 && total < 400000, 'pack total bytes ~326 KB, got ' + total);
});

test('chips: manifest CHIP_SOUNDS + chipBucket(count) mapping (<=3 → 2, 4..24 → 10, >=25 → 100)', () => {
  assert.deepEqual(CHIP_SOUNDS[2], ['chip2_a', 'chip2_b', 'chip2_c']);
  assert.deepEqual(CHIP_SOUNDS[10], ['chip10_a', 'chip10_b', 'chip10_c', 'chip10_d']);
  assert.deepEqual(CHIP_SOUNDS[100], ['chip100_a', 'chip100_b', 'chip100_c']);
  const cases = [[0, 2], [1, 2], [2, 2], [3, 2], [3.9, 10], [4, 10], [10, 10], [24, 10], [24.99, 10], [25, 100], [100, 100], [2500, 100], ['10', 10], ['30', 100], [undefined, 10], [null, 10], [NaN, 10], ['abc', 10]];
  for (const [c, want] of cases) assert.equal(chipBucket(c), want, `chipBucket(${String(c)})`);
  // every bucket name resolves to a file on disk
  for (const b of [2, 10, 100]) for (const n of CHIP_SOUNDS[b]) assert.ok(fs.existsSync(path.join(DIR, n + '.wav')), n);
});

test('chips: 2 / 10 / 100-chip clips have the right length, clack density and loudness', () => {
  const st = {};
  for (const n of NAMES) st[n] = analyze(readWav(path.join(DIR, n + '.wav')));
  const mean = (b, key) => {
    const xs = NAMES.filter((n) => bucketOf(n) === b).map((n) => st[n][key]);
    return xs.reduce((a, c) => a + c, 0) / xs.length;
  };
  for (const n of NAMES) {
    const s = st[n], b = bucketOf(n);
    assert.ok(s.peakDb > -12.5 && s.peakDb < -4.0, `${n} peak ${s.peakDb.toFixed(2)} dBFS in −12.5…−4`);
    assert.ok(s.crestDb > 12 && s.crestDb < 28, `${n} crest ${s.crestDb.toFixed(1)} dB (clattery transients)`);
    if (b === 2) {
      assert.ok(s.dur >= 0.05 && s.dur <= 0.14, `${n} dur ${s.dur}s`);
      assert.ok(s.onsets >= 2 && s.onsets <= 6, `${n} onsets ${s.onsets} (1-3 crisp chip hits)`);
    } else if (b === 10) {
      assert.ok(s.dur >= 0.12 && s.dur <= 0.40, `${n} dur ${s.dur}s`);
      assert.ok(s.onsets >= 4 && s.onsets <= 14, `${n} onsets ${s.onsets} (clack train)`);
    } else {
      assert.ok(s.dur >= 0.70 && s.dur <= 1.05, `${n} dur ${s.dur}s (long 100-chip cascade with vibrato)`);
      assert.ok(s.onsets >= 25 && s.onsets <= 60, `${n} onsets ${s.onsets} (dense cascade + settle)`);
    }
  }
  assert.ok(mean(100, 'onsets') > mean(10, 'onsets') && mean(10, 'onsets') > mean(2, 'onsets'), 'transient density grows with the stack size');
  assert.ok(mean(100, 'dur') > mean(10, 'dur') && mean(10, 'dur') > mean(2, 'dur'), 'duration grows with the stack size');
  assert.ok(mean(10, 'dur') > 0.15 && mean(2, 'dur') < 0.12, 'short ticks for 2 chips, longer trains for 10+');
  // 100 chips sound noticeably heavier (more mass / RMS) than 2 chips
  assert.ok(mean(100, 'rmsDb') > mean(2, 'rmsDb') + 4, `100-chip RMS ${mean(100, 'rmsDb').toFixed(1)} vs 2-chip ${mean(2, 'rmsDb').toFixed(1)} dBFS`);
});

test('chips: real recorded clacks (bright broadband transients), not synthetic sine chimes', () => {
  for (const n of NAMES) {
    const s = analyze(readWav(path.join(DIR, n + '.wav')));
    // recorded clay chips: bright clack with short damped body; a synthetic sine/bell would show a huge
    // single-bin share (> 0.5) and near-zero flatness
    assert.ok(s.flatness >= 0.05, `${n} spectral flatness ${s.flatness.toFixed(3)}`);
    assert.ok(s.peakBinRatio <= 0.25, `${n} strongest bin share ${(s.peakBinRatio * 100).toFixed(1)}% (no sustained partial)`);
    assert.ok(s.centroid >= 4500 && s.centroid <= 7500, `${n} centroid ${Math.round(s.centroid)} Hz (bright chip clack range)`);
    assert.ok(s.roll85 >= 5500 && s.roll85 <= 9500, `${n} 85% rolloff ${Math.round(s.roll85)} Hz`);
  }
});

test('chips: all 10 clips are unique (hash, duration, spectral/onset signature) and pairwise distinct', () => {
  const info = NAMES.map((n) => ({ n, ...readWav(path.join(DIR, n + '.wav')), ...analyze(readWav(path.join(DIR, n + '.wav'))) }));
  assert.equal(new Set(info.map((i) => i.sha)).size, 10, '10 unique sha256');
  assert.equal(new Set(info.map((i) => i.dur.toFixed(3))).size, 10, '10 unique durations');
  assert.ok(new Set(info.map((i) => i.onsets)).size >= 4, 'onset counts vary');
  assert.equal(new Set(info.map((i) => `${Math.round(i.centroid / 10)}|${i.onsets}|${Math.round(i.dur * 1000 / 5)}`)).size, 10, '10 unique signatures');
  for (let i = 0; i < info.length; i++) {
    for (let j = i + 1; j < info.length; j++) {
      const a = info[i], b = info[j];
      assert.ok(Math.abs(a.dur - b.dur) > 0.004, `${a.n}/${b.n} durations differ`);
      assert.ok(Math.abs(a.centroid - b.centroid) > 15 || Math.abs(a.onsets - b.onsets) >= 2 || Math.abs(a.dur - b.dur) > 0.02, `${a.n}/${b.n} audibly distinct signature`);
    }
  }
});

test('chips: audio.js remaps chip / chips_push / chips_win onto playChips (old tonal chip builders removed)', () => {
  const src = fs.readFileSync(path.resolve(HERE, '../app/js/audio/audio.js'), 'utf8');
  assert.ok(/chip\(au\)\s*\{\s*return au\.playChips\(2/.test(src), "SFX.chip → playChips(2)");
  assert.ok(/chips_push\(au\)\s*\{\s*return au\.playChips\(10/.test(src), "SFX.chips_push → playChips(10)");
  assert.ok(/chips_win\(au\)\s*\{\s*return au\.playChips\(100/.test(src), "SFX.chips_win → playChips(100)");
  assert.ok(!/chips_win\(au, t\)/.test(src) && !/1318\.5[^\n]*chips|chips_win[\s\S]{0,300}1318/.test(src), 'no sine chimes left in chips_win');
  assert.ok(SFX_NAMES.includes('chip') && SFX_NAMES.includes('chips_push') && SFX_NAMES.includes('chips_win'), 'SFX names kept for compatibility');
  assert.equal(typeof PKRAudio.prototype.playChips, 'function');
  assert.equal(typeof PKRAudio.prototype.loadChipSounds, 'function');
  // dynamic synth wiring: chipsynth.js import, scheduleChipMove (>=25 chips), duration pass-through, grain load
  assert.ok(/from '\.\/chipsynth\.js'/.test(src), 'audio.js imports chipsynth.js');
  assert.ok(/scheduleChipMove\(/.test(src) && /_loadGrains\(/.test(src), 'audio.js schedules the dynamic grain synth and loads grains');
  assert.ok(/duration/.test(src.slice(src.indexOf('playChips(count'), src.indexOf('loadChipSounds') > 0 ? src.indexOf('loadChipSounds') : undefined)), 'playChips accepts a forced duration');
  // muted instance: silent no-op, nothing fetched/decoded, no throw
  const a = new PKRAudio({ muted: true });
  assert.equal(a.playChips(10), false);
  assert.equal(a.playChips(2, { variant: 'a' }), false);
  assert.equal(a.play('chip'), false);
  assert.equal(a.play('chips_push'), false);
  assert.equal(a.play('chips_win'), false);
  assert.equal(a.chipLog.length, 0);
  const d = a.getDebugInfo().chips;
  assert.equal(d.buffered, 0); assert.equal(d.played, 0); assert.deepEqual(a.errors, []);
});
