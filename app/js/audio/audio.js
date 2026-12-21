// PKR — procedural WebAudio sound engine (design.md §7)
// Everything is synthesised at runtime (oscillators, filtered noise, envelopes); no audio files.
//
//   const audio = new PKRAudio({ muted:false });
//   await audio.unlock();                       // call from a user gesture
//   audio.setVolumes({ master:0.7, sfx:0.8, music:0.5 });
//   audio.play('deal');                         // 21 SFX names, see SFX below
//   audio.startAmbient('apartment'|'lounge'|'casino'); audio.stopAmbient();
//   audio.startMusic('lobby'|'table');          audio.stopMusic();
//   audio.setMuted(true|false);
//
// Chip sounds: reference-cut WAVs in assets/audio/chips (2 / 10 chips + fixed 100-chip clips) and a grain synth:
//   audio.playChips(count, {variant, duration, tag})
//     count <= 3   -> 2-chip clip pack (chip2_a..c, random)
//     count 4..24  -> 10-chip clip pack (chip10_a..d, random)
//     count >= 25  -> dynamic grain synth (chipsynth.js: 100 -> 1000+ chips, duration / mass / vibrato scale with count;
//                     optional duration forces the length; falls back to the chip100_a..c clips when grains are missing)
//   audio.play('chip' | 'chips_push' | 'chips_win')   // remapped to the 2 / 10 / 100+ chip moves
//   audio.chipLog                               // last played chip sounds (tests / dev page)
//
// Voice pack (design.md §14.3): 2415 Ogg Vorbis lines in assets/voices (dealer + f1..f8 + m1..m8):
//   await audio.loadVoices();                   // manifest only (fast); lines decode lazily
//   audio.listVoices();                         // [{id,label,gender,dealer}] — dealer + 16, manifest order
//   audio.dealerVoice('d_flop'|'c_As', {force, tag}); audio.playerVoice('m1', 'check'|'nice_hand_0');
//   audio.voiceLine('m1', 'check'); audio.numberLine(125); audio.previewVoice('f4'); audio.stopVoices();
//   audio.voiceLog                              // last 40 started lines (tests / harness)
//
// Robustness: the AudioContext is created lazily; nothing throws when WebAudio is missing,
// suspended or blocked — calls just return false and the last error is kept in `.lastError`.
// Signal flow:  voices -> sfxBus -----------\
//               ambient -> ambientGain -> musicBus -> musicOut (music voices) --> masterGain -> destination

import { scheduleChipMove, chipCountGain } from './chipsynth.js';

const SFX_NAMES = [
  'click', 'hover', 'deal', 'flip', 'chip', 'chips_push', 'chips_win', 'fold', 'check', 'knock', 'clap',
  'call', 'raise', 'turn', 'win', 'lose', 'emote', 'join', 'leave', 'buy', 'error', 'levelup',
];
const AMBIENT_ROOMS = ['apartment', 'lounge', 'casino', 'tournament'];

// ------------------------------------------------------------------ voices (design.md §14.3)
const VOICE_BASE = 'assets/voices';
const VOICE_MAX_ACTIVE = 3;                       // max concurrent speech lines (dealer wins over players)
const VOICE_GAIN = { dealer: 1.0, player: 0.8 };  // into sfxBus -> masterGain (follows master x sfx)
const VOICE_LOG_MAX = 40;
const VOICE_CACHE_MAX = 96;                       // decoded AudioBuffers kept (LRU); ~40-50 MB worst case
// dealer lines decoded in the idle after loadVoices()/unlock() so the most-used calls start instantly
const VOICE_PRELOAD = ['d_new_hand', 'd_flop', 'd_turn', 'd_river', 'd_showdown', 'd_wins', 'd_win_you', 'd_split', 'd_your_turn', 'd_pot'];

// ------------------------------------------------------------------ chip sounds (WAV pack: broadband clack transients, no tones)
export const CHIP_SOUNDS = {
  2: ['chip2_a', 'chip2_b', 'chip2_c'],
  10: ['chip10_a', 'chip10_b', 'chip10_c', 'chip10_d'],
  100: ['chip100_a', 'chip100_b', 'chip100_c'],
};
const CHIP_BASE = 'assets/audio/chips';
const GRAIN_BASE = CHIP_BASE + '/grains';
const GRAIN_FILES = ['g1', 'g2', 'g3', 'g4', 'g5', 'g6', 'rattle_a', 'rattle_b'];
const CHIP_GAIN = 1.0;
const CHIP_MAX_ACTIVE = 4;
const CHIP_DYN_MAX_ACTIVE = 6;
const CHIP_LOG_MAX = 24;

/** Chip-count -> sound bucket: <=3 → 2 chips, 4-24 → 10 chips, >=25 → 100 chips; missing/NaN → 10. */
export function chipBucket(count) {
  const n = Number(count);
  if (count === undefined || count === null || !Number.isFinite(n)) return 10;
  if (n <= 3) return 2;
  if (n < 25) return 10;
  return 100;
}

const clamp01 = (v, d) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return d;
  return Math.min(1, Math.max(0, n));
};
const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
const r3 = (v) => Math.round(v * 1000) / 1000;

// ------------------------------------------------------------------ music data (calm lounge loop)
const BPM = 72;
const BEAT = 60 / BPM;            // 0.8333 s
const STEP = BEAT / 2;            // eighth note
const BARS = 8;
const STEPS_PER_BAR = 8;

// 8-bar progression in D major / B minor: Dmaj9 | Bm11 | Gmaj9 | A9sus | F#m9 | Bm7 | Em9 | A13sus
const CHORDS = [
  { bass: 38, pad: [50, 57, 61, 64], keys: [62, 66, 69, 73, 76, 78] },   // Dmaj9
  { bass: 35, pad: [47, 54, 57, 62], keys: [59, 62, 66, 69, 73, 76] },   // Bm11
  { bass: 43, pad: [47, 50, 54, 59], keys: [55, 59, 62, 66, 69, 71] },   // Gmaj9
  { bass: 45, pad: [52, 55, 59, 62], keys: [57, 62, 64, 67, 69, 74] },   // A9sus
  { bass: 42, pad: [49, 52, 57, 61], keys: [54, 57, 61, 64, 68, 73] },   // F#m9
  { bass: 35, pad: [47, 54, 57, 62], keys: [59, 62, 66, 69, 74, 76] },   // Bm7
  { bass: 40, pad: [52, 55, 59, 62], keys: [55, 59, 62, 64, 66, 71] },   // Em9
  { bass: 45, pad: [52, 55, 59, 61], keys: [57, 61, 62, 64, 67, 69] },   // A13sus
];

// [key index into chord.keys, velocity] per eighth-note step; -1 = rest.
const PAT_A = [[0, 0.85], [-1, 0], [2, 0.5], [4, 0.62], [1, 0.5], [-1, 0], [3, 0.58], [2, 0.42]];
const PAT_B = [[0, 0.8], [1, 0.48], [-1, 0], [3, 0.58], [2, 0.5], [4, 0.62], [-1, 0], [1, 0.42]];

// ------------------------------------------------------------------ ambient beds & events
const BEDS = {
  apartment: [
    { type: 'lowpass', freq: 300, q: 0.5, gain: 0.13, lfoRate: 0.07, lfoDepth: 0.3 },
    { type: 'bandpass', freq: 620, q: 0.6, gain: 0.017, lfoRate: 0.11, lfoDepth: 0.5 },
  ],
  lounge: [
    { type: 'bandpass', freq: 380, q: 0.45, gain: 0.064, lfoRate: 0.05, lfoDepth: 0.35 },
    { type: 'lowpass', freq: 1400, q: 0.3, gain: 0.018, lfoRate: 0.09, lfoDepth: 0.4 },
  ],
  // tournament ballroom: calmer, wider room tone than the lounge — a soft airy bed with fewer murmur swells
  tournament: [
    { type: 'lowpass', freq: 480, q: 0.4, gain: 0.052, lfoRate: 0.045, lfoDepth: 0.30 },
    { type: 'bandpass', freq: 900, q: 0.55, gain: 0.011, lfoRate: 0.08, lfoDepth: 0.40 },
  ],
  casino: [
    { type: 'lowpass', freq: 850, q: 0.4, gain: 0.076, lfoRate: 0.09, lfoDepth: 0.3 },
    { type: 'bandpass', freq: 520, q: 0.7, gain: 0.042, lfoRate: 0.06, lfoDepth: 0.45 },
  ],
};
const SLOT_NOTES = [1318.5, 1568, 1760, 2093, 2349.3, 2637]; // E6 G6 A6 C7 D7 E7

// ------------------------------------------------------------------ SFX definitions
const SFX = {
  click(au, t) {
    au._tone(t, { type: 'triangle', f: 1050, f1: 720, dur: 0.06, gain: 0.24, attack: 0.002 });
    au._noise(t, { dur: 0.018, gain: 0.05, type: 'highpass', freq: 2500, q: 0.7, attack: 0.001 });
  },
  hover(au, t) {
    au._tone(t, { type: 'sine', f: 1400, f1: 1250, dur: 0.03, gain: 0.07, attack: 0.002 });
    au._noise(t, { dur: 0.012, gain: 0.014, type: 'bandpass', freq: 3000, q: 1.2, attack: 0.001 });
  },
  deal(au, t) {
    au._noise(t, { dur: 0.135, gain: 0.115, type: 'bandpass', freq: 2500, f1: 1050, q: 1.1, attack: 0.014 });
    au._noise(t + 0.02, { dur: 0.05, gain: 0.038, type: 'highpass', freq: 3200, q: 0.7, attack: 0.004 });
  },
  flip(au, t) {
    au._noise(t, { dur: 0.045, gain: 0.17, type: 'bandpass', freq: 2600, f1: 1400, q: 0.9, attack: 0.001 });
    au._tone(t, { type: 'sine', f: 270, f1: 180, dur: 0.06, gain: 0.08, attack: 0.002 });
  },
  // chip movement = decoded clay-chip WAVs (assets/audio/chips/*.wav); the old tonal _clink chip
  // builders and the sine chimes in chips_win are gone. 2 / 10 / 100 chip buckets:
  chip(au) { return au.playChips(2, { tag: 'sfx' }); },
  chips_push(au) { return au.playChips(10, { tag: 'sfx' }); },
  chips_win(au) { return au.playChips(100, { tag: 'sfx' }); },
  // single hand clap: a tight noise burst (palms) with a small body thump and a little high sparkle; slight random variation per clap
  clap(au, t) {
    const v = 0.88 + Math.random() * 0.24;
    au._noise(t, { dur: 0.052, gain: 0.30 * v, type: 'bandpass', freq: 1350 + Math.random() * 260, f1: 760, q: 0.9, attack: 0.0012 });
    au._noise(t, { dur: 0.024, gain: 0.14 * v, type: 'highpass', freq: 2900, q: 0.7, attack: 0.0008 });
    au._tone(t, { type: 'sine', f: 260 + Math.random() * 40, f1: 140, dur: 0.055, gain: 0.075 * v, attack: 0.0018 });
    au._noise(t + 0.012, { dur: 0.03, gain: 0.05 * v, type: 'bandpass', freq: 2100, q: 1.2, attack: 0.004 });
  },
  fold(au, t) {
    au._noise(t, { dur: 0.22, gain: 0.12, type: 'lowpass', freq: 1300, f1: 480, q: 0.6, attack: 0.02 });
    au._noise(t + 0.13, { dur: 0.11, gain: 0.05, type: 'bandpass', freq: 900, f1: 600, q: 0.8, attack: 0.012 });
  },
  check(au, t) {
    au._knock(t, 1);
    au._knock(t + 0.115, 0.9);
  },
  knock(au, t) {
    au._knock(t, 1);
  },
  call(au, t) {
    au._clink(t, 0.085, 2250);
    au._clink(t + 0.065, 0.07, 2500);
    au._tone(t + 0.03, { type: 'sine', f: 659.25, dur: 0.16, gain: 0.05, attack: 0.006 });
    au._tone(t + 0.11, { type: 'sine', f: 880, dur: 0.22, gain: 0.045, attack: 0.006 });
  },
  raise(au, t) {
    au._clink(t, 0.075, 2150);
    au._clink(t + 0.05, 0.08, 2400);
    au._clink(t + 0.095, 0.07, 2250);
    au._clink(t + 0.14, 0.085, 2600);
    au._tone(t + 0.02, { type: 'triangle', f: 520, f1: 820, dur: 0.2, gain: 0.085, attack: 0.012 });
    au._tone(t + 0.1, { type: 'sine', f: 1040, f1: 1240, dur: 0.18, gain: 0.045, attack: 0.01 });
  },
  turn(au, t) {
    au._tone(t, { type: 'sine', f: 659.25, dur: 0.5, gain: 0.125, attack: 0.008 });
    au._tone(t, { type: 'sine', f: 1318.5, dur: 0.22, gain: 0.028, attack: 0.006 });
    au._tone(t + 0.13, { type: 'sine', f: 880, dur: 0.7, gain: 0.115, attack: 0.008 });
    au._tone(t + 0.13, { type: 'sine', f: 1760, dur: 0.3, gain: 0.024, attack: 0.006 });
  },
  win(au, t) {
    const notes = [523.25, 659.25, 783.99, 1046.5];
    notes.forEach((f, i) => {
      au._tone(t + i * 0.11, { type: 'triangle', f, dur: 1.1, gain: 0.095, attack: 0.008 });
      au._tone(t + i * 0.11, { type: 'sine', f: f * 2, dur: 0.4, gain: 0.028, attack: 0.006 });
    });
    au._tone(t + 0.36, { type: 'sine', f: 2093, dur: 0.85, gain: 0.032, attack: 0.008 });
    au._clink(t + 0.05, 0.05, 2400);
    au._clink(t + 0.13, 0.045, 2700);
    au._clink(t + 0.22, 0.05, 2550);
  },
  lose(au, t) {
    const notes = [440, 349.23, 293.66];
    notes.forEach((f, i) => {
      au._tone(t + i * 0.17, { type: 'sine', f, dur: 0.95, gain: 0.085, attack: 0.012, lp: 1400 });
      au._tone(t + i * 0.17, { type: 'triangle', f: f / 2, dur: 0.8, gain: 0.03, attack: 0.016 });
    });
  },
  emote(au, t) {
    au._tone(t, { type: 'sine', f: 620, f1: 330, dur: 0.11, gain: 0.16, attack: 0.003 });
    au._tone(t + 0.06, { type: 'sine', f: 880, f1: 1220, dur: 0.07, gain: 0.065, attack: 0.004 });
    au._noise(t, { dur: 0.02, gain: 0.028, type: 'bandpass', freq: 1000, q: 2, attack: 0.001 });
  },
  join(au, t) {
    au._tone(t, { type: 'triangle', f: 587.33, dur: 0.16, gain: 0.11, attack: 0.006 });
    au._tone(t + 0.09, { type: 'triangle', f: 880, dur: 0.3, gain: 0.1, attack: 0.006 });
  },
  leave(au, t) {
    au._tone(t, { type: 'triangle', f: 880, dur: 0.16, gain: 0.1, attack: 0.006 });
    au._tone(t + 0.09, { type: 'triangle', f: 587.33, dur: 0.32, gain: 0.09, attack: 0.006 });
  },
  buy(au, t) {
    au._noise(t, { dur: 0.03, gain: 0.08, type: 'highpass', freq: 3000, q: 0.7, attack: 0.001 });
    au._tone(t, { type: 'sine', f: 1567.98, dur: 0.45, gain: 0.09, attack: 0.002 });
    au._tone(t + 0.07, { type: 'sine', f: 2093, dur: 0.6, gain: 0.08, attack: 0.002 });
    au._tone(t + 0.07, { type: 'triangle', f: 1046.5, dur: 0.25, gain: 0.035, attack: 0.004 });
    au._clink(t + 0.02, 0.055, 2450);
    au._clink(t + 0.09, 0.05, 2700);
  },
  error(au, t) {
    au._tone(t, { type: 'triangle', f: 196, f1: 185, dur: 0.09, gain: 0.2, attack: 0.004, lp: 700 });
    au._tone(t, { type: 'square', f: 98, dur: 0.09, gain: 0.04, attack: 0.004, lp: 350 });
    au._tone(t + 0.14, { type: 'triangle', f: 185, f1: 172, dur: 0.12, gain: 0.18, attack: 0.004, lp: 700 });
    au._tone(t + 0.14, { type: 'square', f: 92.5, dur: 0.12, gain: 0.035, attack: 0.004, lp: 350 });
  },
  levelup(au, t) {
    const notes = [523.25, 659.25, 783.99, 987.77, 1318.5];
    notes.forEach((f, i) => {
      au._tone(t + i * 0.095, { type: 'triangle', f, dur: 0.9, gain: 0.09, attack: 0.006 });
      au._tone(t + i * 0.095, { type: 'sine', f: f * 2, dur: 0.35, gain: 0.026, attack: 0.005 });
    });
    au._tone(t + 0.42, { type: 'sine', f: 2637, dur: 0.9, gain: 0.03, attack: 0.008 });
    au._clink(t + 0.4, 0.05, 2500);
    au._clink(t + 0.46, 0.045, 2800);
  },
};

// ================================================================== PKRAudio
export class PKRAudio {
  constructor({ muted = false } = {}) {
    this.ctx = null;
    this.masterGain = null;
    this.sfxBus = null;
    this.musicBus = null;
    this.musicOut = null;
    this.ambientGain = null;
    this._noiseBuf = null;

    this.muted = !!muted;
    this.volumes = { master: 0.7, sfx: 0.8, music: 0.5 };
    this.unlocked = false;
    this.available = true;

    this._failed = false;
    this._noiseOffset = 0;
    this._rng = 0x9e3779b9 >>> 0;
    this._sched = { timer: null, lookahead: 0.55, interval: 120 };
    this._music = null;
    this._ambient = null;

    this.playCount = 0;
    this.lastPlayed = null;
    this.lastError = null;
    this.errors = [];
    this.lastUnknown = null;

    // voice pack (lazy: nothing is fetched or decoded until loadVoices() / first voice call)
    this.voiceLog = [];          // last VOICE_LOG_MAX started lines: {voice, line, tag, at, dur, sr, gain}
    this.lastVoice = null;
    this.voicesLoaded = false;
    this.lastVoiceError = null;
    this._v = {
      loaded: false, loading: null, manifest: null, order: [], meta: {},
      dealerSet: new Set(), playerSet: new Set(), variants: Object.create(null),
      buffers: new Map(), use: new Map(), useTick: 0, pending: new Map(),
      active: [], dealerActive: null, dealerQueued: null, dealerToken: 0, voiceGen: 0,
      decodeCount: 0, failCount: 0, playCount: 0, preloadStarted: false, preloadTimer: null,
    };

    // chip sound pack (lazy WAV fetch+decode on first use / idle preload after unlock)
    this.chipLog = [];           // last CHIP_LOG_MAX played chip sounds: {name, bucket, tag, at, dur, sr, gain}
    this.lastChip = null;
    this._chips = {
      buffers: new Map(), pending: new Map(), active: [], played: 0, failed: 0, preloadStarted: false, lastError: null,
      grains: null, grainsLoading: null, grainsTried: false, grainsFailed: 0, dynPlayed: 0,
    };
  }

  // ---------------------------------------------------------------- public API
  async unlock() {
    try {
      const ctx = this._ensure();
      if (!ctx) return false;
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        try { await ctx.resume(); } catch (_) { /* stay suspended — no throw */ }
      }
      this.unlocked = ctx.state === 'running';
      this._kickPreload();
      this._kickChipPreload();
      return this.unlocked;
    } catch (e) {
      this._err('unlock', e);
      return false;
    }
  }

  setMuted(b) {
    try {
      const next = !!b;
      const was = this.muted;
      this.muted = next;
      if (next && !was) this.stopVoices();   // cut speech so unmuting later cannot resume mid-word
      this._applyMaster();
    } catch (e) { this._err('setMuted', e); }
    return this.muted;
  }

  setVolumes(v = {}) {
    try {
      if (v && typeof v === 'object') {
        if (v.master !== undefined) this.volumes.master = clamp01(v.master, this.volumes.master);
        if (v.sfx !== undefined) this.volumes.sfx = clamp01(v.sfx, this.volumes.sfx);
        if (v.music !== undefined) this.volumes.music = clamp01(v.music, this.volumes.music);
      }
      this._applyVolumes();
    } catch (e) { this._err('setVolumes', e); }
    return { ...this.volumes };
  }

  play(name) {
    try {
      if (this.muted) return false;
      const ctx = this._ensure();
      if (!ctx) return false;
      const fn = SFX[name];
      if (!fn) { this.lastUnknown = String(name); return false; }
      this._resume();
      const ok = fn(this, ctx.currentTime + 0.006);
      if (ok === false) return false;
      this.playCount++;
      this.lastPlayed = name;
      return true;
    } catch (e) {
      this._err('play:' + name, e);
      return false;
    }
  }

  startAmbient(roomId) {
    try {
      const room = AMBIENT_ROOMS.includes(roomId) ? roomId : 'lounge';
      if (this._ambient && this._ambient.room === room) return true;
      if (this._ambient) this.stopAmbient(0.25);
      const ctx = this._ensure();
      if (!ctx) return false;
      this._resume();
      const t = ctx.currentTime + 0.02;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(1, t + 1.2);
      g.connect(this.ambientGain);
      const a = { room, gain: g, nodes: [], next: {}, step: 0 };
      for (const bed of BEDS[room]) this._bed(a, t, bed);
      this._ambient = a;
      this._ensureTimer();
      this._tick();
      return true;
    } catch (e) {
      this._err('startAmbient', e);
      return false;
    }
  }

  stopAmbient(fade = 0.35) {
    try {
      const a = this._ambient;
      if (!a) return;
      this._ambient = null;
      const ctx = this.ctx;
      if (ctx && a.gain) {
        const t = ctx.currentTime;
        try {
          const p = a.gain.gain;
          p.cancelScheduledValues(t);
          p.setValueAtTime(Math.max(0.0001, p.value), t);
          p.exponentialRampToValueAtTime(0.0001, t + fade);
        } catch (_) { /* ignore */ }
        for (const n of a.nodes) { try { if (typeof n.stop === 'function') n.stop(t + fade + 0.05); } catch (_) { /* already stopped */ } }
        const all = a.nodes.concat([a.gain]);
        setTimeout(() => { for (const n of all) { try { n.disconnect(); } catch (_) { /* ignore */ } } }, (fade + 0.35) * 1000);
      }
      this._maybeStopTimer();
    } catch (e) { this._err('stopAmbient', e); }
  }

  startMusic(track = 'lobby') {
    try {
      const ctx = this._ensure();
      if (!ctx) return false;
      this._resume();
      const tr = track === 'table' ? 'table' : 'lobby';
      if (this._music) {
        if (this._music.track === tr) return true;
        this.stopMusic(0.2);
      }
      // make sure the music output is open again (it is faded out by stopMusic)
      try {
        const g = this.musicOut.gain;
        const t = ctx.currentTime;
        g.cancelScheduledValues(t);
        g.setValueAtTime(1, t);
      } catch (_) { /* ignore */ }
      const now = ctx.currentTime + 0.15;
      this._music = { track: tr, step: 0, nextTime: now, startedAt: now };
      this._ensureTimer();
      this._tick();
      return true;
    } catch (e) {
      this._err('startMusic', e);
      return false;
    }
  }

  stopMusic(fade = 0.7) {
    try {
      const had = !!this._music;
      this._music = null;
      const ctx = this.ctx;
      if (ctx && this.musicOut && had) {
        const t = ctx.currentTime;
        try {
          const g = this.musicOut.gain;
          g.cancelScheduledValues(t);
          g.setValueAtTime(Math.max(0.0001, g.value), t);
          g.exponentialRampToValueAtTime(0.0001, t + fade);
        } catch (_) { /* ignore */ }
      }
      this._maybeStopTimer();
    } catch (e) { this._err('stopMusic', e); }
  }

  // ---------------------------------------------------------------- voices — public API (§14.3)
  /**
   * Load the voice manifest (assets/voices/voices.json). Manifest only: resolves quickly, audio lines
   * are decoded lazily on first use (common dealer lines are preloaded in the idle afterwards).
   * Muted / test mode → returns false without fetching, decoding or throwing.
   */
  async loadVoices() {
    try {
      const V = this._v;
      if (V.loaded) { this._kickPreload(); return true; }
      if (this.muted) return false;
      if (V.loading) return await V.loading;
      if (typeof fetch !== 'function') return false;
      const job = this._loadVoicesManifest();
      V.loading = job;
      const ok = await job;
      V.loading = null;
      if (ok && V.loaded) { this._kickPreload(); return true; }
      return false;
    } catch (e) {
      this._err('loadVoices', e);
      return false;
    }
  }

  /** [{id,label,gender,dealer}] — dealer first, then the 16 player voices in manifest order. */
  listVoices() {
    try {
      const V = this._v;
      if (!V.loaded) return [];
      return V.order.map((id) => ({ id, label: V.meta[id].label, gender: V.meta[id].gender, dealer: !!V.meta[id].dealer }));
    } catch (e) { this._err('listVoices', e); return []; }
  }

  /**
   * Resolve a spoken line key without playing: exact keys ('nice_hand_0', 'n25', 'hundred') map to
   * themselves; a base name ('check', 'nice_hand', 'greet') picks one of the existing variants at random.
   * Works for player voices; for 'dealer' the base must be an exact dealer key. Returns the key or null.
   */
  voiceLine(voiceId, base) {
    try {
      const V = this._v;
      if (!V.loaded) return null;
      const vid = String(voiceId == null ? 'dealer' : voiceId);
      const b = String(base == null ? '' : base);
      if (vid === 'dealer') return V.dealerSet.has(b) ? b : null;
      if (!V.meta[vid] || V.meta[vid].dealer) return null;
      const list = V.variants[b];
      if (!list || !list.length) return null;
      return list[Math.floor(this._rand() * list.length) % list.length];
    } catch (e) { this._err('voiceLine', e); return null; }
  }

  /**
   * Number helper: returns the ordered line keys for a spoken amount.
   *   1..99 -> ['n<v>'], 100 -> ['hundred'], 1000 -> ['thousand'], 125 -> ['hundred','n25'],
   *   999 -> ['n9','hundred','n99'], 2500 -> ['n2','thousand','hundred'], 0/invalid -> [].
   */
  numberLine(n) {
    const out = [];
    let v = Math.floor(Number(n));
    if (!Number.isFinite(v) || v < 1) return out;
    if (v > 9999) v = 9999;
    const th = Math.floor(v / 1000);
    const h = Math.floor((v % 1000) / 100);
    const r = v % 100;
    if (th === 1) out.push('thousand'); else if (th > 1) { out.push('n' + th); out.push('thousand'); }
    if (h === 1) out.push('hundred'); else if (h > 1) { out.push('n' + h); out.push('hundred'); }
    if (r > 0) out.push('n' + r);
    return out;
  }

  /**
   * Dealer line (key from voices.json dealer_lines, e.g. 'd_flop', 'c_As'; 'flop' is accepted as 'd_flop').
   * opts.force → cut the current dealer line and start now; otherwise a busy dealer line finishes first and
   * only the newest queued request is kept. Returns true when accepted (starts when decoded).
   */
  dealerVoice(line, opts = {}) {
    try {
      if (this.muted) return false;
      const V = this._v;
      if (!V.loaded) { this._lazyLoadVoices(); return false; }
      let key = String(line == null ? '' : line);
      if (!V.dealerSet.has(key)) {
        const alt = 'd_' + key;
        if (V.dealerSet.has(alt)) key = alt; else return false;
      }
      const ctx = this._ensure();
      if (!ctx) return false;
      this._resume();
      return this._dealerRequest(key, !!(opts && opts.force), (opts && opts.tag) || 'dealer');
    } catch (e) { this._err('dealerVoice', e); return false; }
  }

  /**
   * Player line: base ('check', 'call', 'raise', 'fold', 'allin', 'win', 'win_big', 'bust', 'nice_hand',
   * 'unlucky', 'greet', 'bet', 'think', 'split', 'callallin', 'fold_chat', 'raise_to', 'check' ...) picks a
   * random existing variant; an exact key ('nice_hand_0') plays that exact clip. Gain 0.8 into sfxBus.
   */
  playerVoice(voiceId, base, opts = {}) {
    try {
      if (this.muted) return false;
      const V = this._v;
      if (!V.loaded) { this._lazyLoadVoices(); return false; }
      const vid = String(voiceId == null ? '' : voiceId);
      if (!V.meta[vid] || V.meta[vid].dealer) return false;
      const line = this.voiceLine(vid, base);
      if (!line) return false;
      const ctx = this._ensure();
      if (!ctx) return false;
      this._resume();
      return this._playerRequest(vid, line, (opts && opts.tag) || 'player');
    } catch (e) { this._err('playerVoice', e); return false; }
  }

  /** Avatar-editor preview: stops current speech and plays a greet line (dealer: 'd_new_hand'). Mute respected. */
  previewVoice(voiceId) {
    try {
      if (this.muted) return false;
      const V = this._v;
      if (!V.loaded) { this._lazyLoadVoices(); return false; }
      const vid = String(voiceId == null ? '' : voiceId);
      if (!V.meta[vid]) return false;
      const ctx = this._ensure();
      if (!ctx) return false;
      this._resume();
      this.stopVoices();                                   // previews replace each other
      if (vid === 'dealer') return this._dealerRequest('d_new_hand', true, 'preview');
      const line = this.voiceLine(vid, 'greet');
      if (!line) return false;
      return this._playerRequest(vid, line, 'preview');
    } catch (e) { this._err('previewVoice', e); return false; }
  }

  /** Cut all speech immediately (fade ~35 ms), clear the dealer queue and any in-flight decodes. */
  stopVoices() {
    try {
      const V = this._v;
      V.voiceGen++;
      V.dealerQueued = null;
      const active = V.active.slice();
      V.active = [];
      V.dealerActive = null;
      const ctx = this.ctx;
      for (const a of active) {
        a.dead = true;
        try {
          if (ctx && a.gain) {
            const now = ctx.currentTime;
            const g = a.gain.gain;
            g.cancelScheduledValues(now);
            g.setValueAtTime(Math.max(0.0001, g.value), now);
            g.linearRampToValueAtTime(0.0001, now + 0.035);
            a.source.stop(now + 0.06);
          }
        } catch (_) { /* already stopped */ }
      }
    } catch (e) { this._err('stopVoices', e); }
  }

  // ---------------------------------------------------------------- chip sounds — public API
  /**
   * Play a chip-movement sound for a number of chips (or a chip-like amount):
   *   count <= 3  -> 2-chip clips (chip2_a..c)     count 4..24 -> 10-chip clips (chip10_a..d, random)
   *   count >= 25 -> dynamic grain synth (chipsynth.js): duration saturates, loudness/mass/vibrato grow with the count,
   *                  up to 1000+ chips (~1.75-2.0 s); falls back to the fixed chip100_a..c clips when grains are missing.
   * opts.variant: index, letter ('a'..'d') or full name ('chip10_c' / 'chip100_c') to force one; otherwise random.
   * opts.duration: optional forced length in seconds for the dynamic synth (timeline is scaled to fit).
   * Muted → false, no fetch/decode.
   */
  playChips(count, opts = {}) {
    try {
      if (this.muted) return false;
      const ctx = this._ensure();
      if (!ctx) return false;
      this._resume();
      this._kickChipPreload();
      const bucket = chipBucket(count);
      const tag = (opts && opts.tag) || 'chips';
      if (bucket === 100) {
        const d = Number(opts && opts.duration);
        const forced = Number.isFinite(d) && d > 0.04 ? Math.max(0.05, Math.min(8, d)) : null;
        return this._playChipsDynamic(count, opts, tag, forced);
      }
      const names = CHIP_SOUNDS[bucket];
      let name = null;
      const v = opts && opts.variant;
      if (typeof v === 'number' && Number.isFinite(v)) {
        name = names[((Math.floor(v) % names.length) + names.length) % names.length];
      } else if (typeof v === 'string' && v) {
        const sv = v.toLowerCase();
        if (names.includes(sv)) name = sv;
        else if (names.includes('chip' + bucket + '_' + sv)) name = 'chip' + bucket + '_' + sv;
      }
      if (!name) name = names[Math.floor(this._rand() * names.length) % names.length];
      return this._startChip(name, tag);
    } catch (e) { this._err('playChips', e); return false; }
  }

  /** The decoded grain buffers for the dynamic chip synth ({ grains:[AudioBuffer x6], rattleA, rattleB }) or null. */
  getChipGrains() { return this._chips.grains || null; }

  /** Optional eager preload of the 10 chip clips + the 8 grains (they are also preloaded in idle after unlock()). */
  async loadChipSounds() {
    try {
      if (this.muted) return 0;
      const ctx = this._ensure();
      if (!ctx) return 0;
      let ok = 0;
      for (const bucket of [2, 10, 100]) {
        for (const name of CHIP_SOUNDS[bucket]) {
          const b = await this._getChipBuffer(name);
          if (b) ok++;
        }
      }
      try { await this._loadGrains(); } catch (_) { /* ignore */ }
      return ok;
    } catch (e) { this._err('loadChipSounds', e); return 0; }
  }

  /** Snapshot for tests / dev page. */
  getDebugInfo() {
    const ctx = this.ctx;
    return {
      hasContext: !!ctx,
      state: ctx ? ctx.state : 'none',
      available: this.available,
      unlocked: this.unlocked,
      muted: this.muted,
      volumes: { ...this.volumes },
      masterGain: this.masterGain ? r3(this.masterGain.gain.value) : null,
      sfxBus: this.sfxBus ? r3(this.sfxBus.gain.value) : null,
      musicBus: this.musicBus ? r3(this.musicBus.gain.value) : null,
      ambient: this._ambient ? this._ambient.room : null,
      music: this._music ? this._music.track : null,
      musicStep: this._music ? this._music.step : null,
      ambientNodes: this._ambient ? this._ambient.nodes.length : 0,
      timer: !!this._sched.timer,
      plays: this.playCount,
      lastPlayed: this.lastPlayed,
      errors: this.errors.slice(),
      lastError: this.lastError,
      lastUnknown: this.lastUnknown,
      voices: {
        loaded: this._v.loaded,
        voices: this._v.order.length,
        dealerLines: this._v.dealerSet.size,
        playerLines: this._v.playerSet.size,
        active: this._v.active.length,
        dealerActive: this._v.dealerActive ? this._v.dealerActive.line : null,
        dealerQueued: this._v.dealerQueued ? this._v.dealerQueued.line : null,
        buffered: (() => { let n = 0; for (const b of this._v.buffers.values()) if (b) n++; return n; })(),
        pending: this._v.pending.size,
        decoded: this._v.decodeCount,
        failed: this._v.failCount,
        played: this._v.playCount,
        log: this.voiceLog.length,
        lastError: this.lastVoiceError,
      },
      chips: {
        buffered: (() => { let n = 0; for (const b of this._chips.buffers.values()) if (b) n++; return n; })(),
        pending: this._chips.pending.size,
        active: this._chips.active.length,
        played: this._chips.played,
        failed: this._chips.failed,
        dynPlayed: this._chips.dynPlayed,
        grains: this._chips.grains
          ? this._chips.grains.grains.filter(Boolean).length + (this._chips.grains.rattleA ? 1 : 0) + (this._chips.grains.rattleB ? 1 : 0)
          : 0,
        grainsFailed: this._chips.grainsFailed,
        log: this.chipLog.length,
        lastError: this._chips.lastError,
      },
    };
  }

  // ---------------------------------------------------------------- graph / state
  _err(where, e) {
    const msg = where + ': ' + (e && e.message ? e.message : String(e));
    this.lastError = msg;
    if (this.errors.length < 32) this.errors.push(msg);
  }

  _rand() {
    // small deterministic LCG — humanises timbre/timing without global randomness
    this._rng = (Math.imul(this._rng, 1664525) + 1013904223) >>> 0;
    return this._rng / 4294967296;
  }

  _ensure() {
    if (this.ctx) return this.ctx;
    if (this._failed) return null;
    try {
      const AC = typeof globalThis !== 'undefined' && (globalThis.AudioContext || globalThis.webkitAudioContext);
      if (!AC) { this._failed = true; this.available = false; return null; }
      let ctx;
      try { ctx = new AC({ latencyHint: 'interactive' }); } catch (_) { ctx = new AC(); }
      const masterGain = ctx.createGain();
      const sfxBus = ctx.createGain();
      const musicBus = ctx.createGain();
      const musicOut = ctx.createGain();
      const ambientGain = ctx.createGain();
      masterGain.gain.value = this.muted ? 0 : this.volumes.master;
      sfxBus.gain.value = this.volumes.sfx;
      musicBus.gain.value = this.volumes.music;
      musicOut.gain.value = 1;
      ambientGain.gain.value = 0.9;
      sfxBus.connect(masterGain);
      musicOut.connect(musicBus);
      ambientGain.connect(musicBus);
      musicBus.connect(masterGain);
      masterGain.connect(ctx.destination);

      const len = Math.max(1, Math.floor(ctx.sampleRate * 2));
      const buf = ctx.createBuffer(1, len, ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;

      this.ctx = ctx;
      this.masterGain = masterGain;
      this.sfxBus = sfxBus;
      this.musicBus = musicBus;
      this.musicOut = musicOut;
      this.ambientGain = ambientGain;
      this._noiseBuf = buf;
      return ctx;
    } catch (e) {
      this._failed = true;
      this.ctx = null;
      this.available = false;
      this._err('AudioContext', e);
      return null;
    }
  }

  _resume() {
    try {
      const ctx = this.ctx;
      if (ctx && ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        const p = ctx.resume();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch (_) { /* ignore */ }
  }

  _applyMaster() {
    const ctx = this.ctx;
    if (!ctx || !this.masterGain) return;
    const t = ctx.currentTime;
    const target = this.muted ? 0 : this.volumes.master;
    try {
      const p = this.masterGain.gain;
      p.cancelScheduledValues(t);
      p.setValueAtTime(p.value, t);
      if (target === 0) p.linearRampToValueAtTime(0, t + 0.025);
      else p.linearRampToValueAtTime(target, t + 0.04);
    } catch (_) { /* ignore */ }
  }

  _applyVolumes() {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    try {
      if (this.sfxBus) {
        this.sfxBus.gain.cancelScheduledValues(t);
        this.sfxBus.gain.setTargetAtTime(this.volumes.sfx, t, 0.025);
      }
      if (this.musicBus) {
        this.musicBus.gain.cancelScheduledValues(t);
        this.musicBus.gain.setTargetAtTime(this.volumes.music, t, 0.025);
      }
      if (this.masterGain) {
        const p = this.masterGain.gain;
        p.cancelScheduledValues(t);
        p.setValueAtTime(p.value, t);
        p.linearRampToValueAtTime(this.muted ? 0 : this.volumes.master, t + 0.04);
      }
    } catch (_) { /* ignore */ }
  }

  // ---------------------------------------------------------------- scheduler
  _ensureTimer() {
    if (this._sched.timer) return;
    try {
      this._sched.timer = setInterval(() => this._tick(), this._sched.interval);
    } catch (e) { this._sched.timer = null; this._err('timer', e); }
  }

  _maybeStopTimer() {
    if (this._music || this._ambient) return;
    if (this._sched.timer) {
      try { clearInterval(this._sched.timer); } catch (_) { /* ignore */ }
      this._sched.timer = null;
    }
  }

  _tick() {
    try {
      const ctx = this.ctx;
      if (!ctx) return;
      const now = ctx.currentTime;
      if (this._music) this._scheduleMusic(now);
      if (this._ambient) this._scheduleAmbient(now);
    } catch (e) { this._err('scheduler', e); }
  }

  // ---------------------------------------------------------------- voices — internals
  async _loadVoicesManifest() {
    const V = this._v;
    try {
      const res = await fetch(VOICE_BASE + '/voices.json');
      if (!res || !res.ok) throw new Error('manifest http ' + (res ? res.status : 'no response'));
      const man = await res.json();
      if (!man || !man.voices || !Array.isArray(man.dealer_lines) || !Array.isArray(man.lines)) throw new Error('manifest shape');
      const order = [];
      const meta = {};
      for (const id of Object.keys(man.voices)) {
        const m = man.voices[id] || {};
        const dealer = id === 'dealer' || !!m.dealer;
        order.push(id);
        meta[id] = { id, label: String(m.label || id), gender: String(m.gender || (dealer ? 'd' : id.charAt(0))), dealer };
      }
      const dealerSet = new Set(man.dealer_lines.map(String));
      const playerSet = new Set(man.lines.map(String));
      const variants = Object.create(null);
      for (const k of playerSet) {
        (variants[k] || (variants[k] = [])).push(k);
        const mm = /^(.*)_(\d+)$/.exec(k);
        if (mm) (variants[mm[1]] || (variants[mm[1]] = [])).push(k);
      }
      V.manifest = man;
      V.order = order;
      V.meta = meta;
      V.dealerSet = dealerSet;
      V.playerSet = playerSet;
      V.variants = variants;
      V.loaded = true;
      this.voicesLoaded = true;
      return true;
    } catch (e) {
      this.lastVoiceError = 'manifest: ' + String((e && e.message) || e);
      return false;
    }
  }

  _lazyLoadVoices() {
    try {
      const V = this._v;
      if (V.loaded || V.loading || this.muted) return;
      if (typeof fetch !== 'function') return;
      this.loadVoices().catch(() => { /* ignore */ });
    } catch (_) { /* ignore */ }
  }

  /** Idle preload of the most-used dealer lines (once, ~1.3 s after manifest + context are both ready). */
  _kickPreload() {
    try {
      const V = this._v;
      if (V.preloadStarted || !V.loaded || this.muted || !this.ctx) return;
      V.preloadStarted = true;
      const tm = setTimeout(() => {
        V.preloadTimer = null;
        (async () => {
          for (const line of VOICE_PRELOAD) {
            if (this.muted || !this.ctx || !V.loaded) break;
            try { await this._getBuffer('dealer', line); } catch (_) { /* ignore */ }
          }
        })();
      }, 1300);
      if (tm && typeof tm.unref === 'function') tm.unref();
      V.preloadTimer = tm;
    } catch (_) { /* ignore */ }
  }

  _decode(arrayBuffer) {
    const ctx = this.ctx;
    return new Promise((resolve) => {
      let done = false;
      const finish = (b) => { if (!done) { done = true; resolve(b || null); } };
      try {
        const p = ctx.decodeAudioData(arrayBuffer, (b) => finish(b), () => finish(null));
        if (p && typeof p.then === 'function') p.then((b) => finish(b), () => finish(null));
      } catch (_) { finish(null); }
    });
  }

  /** Fetch + decode one line into the cache. Resolves to AudioBuffer or null (failures cached, never thrown). */
  _getBuffer(voiceId, line) {
    const V = this._v;
    const key = voiceId + '/' + line;
    if (V.buffers.has(key)) return Promise.resolve(V.buffers.get(key));
    if (V.pending.has(key)) return V.pending.get(key);
    const ctx = this.ctx;
    if (!ctx || typeof fetch !== 'function' || typeof ctx.decodeAudioData !== 'function') return Promise.resolve(null);
    const job = (async () => {
      try {
        const res = await fetch(VOICE_BASE + '/' + voiceId + '/' + line + '.vox');
        if (!res || !res.ok) throw new Error('http ' + (res ? res.status : 'no response'));
        const ab = await res.arrayBuffer();
        if (!ab || ab.byteLength < 64) throw new Error('empty file');
        const buf = await this._decode(ab);
        if (!buf) throw new Error('decode failed');
        V.decodeCount++;
        V.buffers.set(key, buf);
        V.use.set(key, ++V.useTick);
        this._evictBuffers(key);
        return buf;
      } catch (e) {
        V.failCount++;
        this.lastVoiceError = voiceId + '/' + line + ': ' + String((e && e.message) || e);
        V.buffers.set(key, null);       // negative cache — silently ignored from here on
        return null;
      } finally {
        V.pending.delete(key);
      }
    })();
    V.pending.set(key, job);
    return job;
  }

  _evictBuffers(keepKey) {
    const V = this._v;
    let n = 0;
    for (const b of V.buffers.values()) if (b) n++;
    while (n > VOICE_CACHE_MAX) {
      let oldestKey = null;
      let oldestUse = Infinity;
      for (const [k, b] of V.buffers) {
        if (!b || k === keepKey || V.pending.has(k)) continue;
        let inUse = false;
        for (const a of V.active) if (a.key === k) { inUse = true; break; }
        if (inUse) continue;
        const u = V.use.get(k) || 0;
        if (u < oldestUse) { oldestUse = u; oldestKey = k; }
      }
      if (!oldestKey) break;
      V.buffers.delete(oldestKey);
      V.use.delete(oldestKey);
      n--;
    }
  }

  _pruneVoices(now) {
    const V = this._v;
    if (!V.active.length) return;
    let prunedDealer = null;
    const keep = [];
    for (const a of V.active) {
      const ended = (a.endsAt != null && now > a.endsAt + 0.08) || a.dead === true;
      if (ended) {
        try { a.source.disconnect(); a.gain.disconnect(); } catch (_) { /* ignore */ }
        if (V.dealerActive === a) { V.dealerActive = null; prunedDealer = a; }
      } else keep.push(a);
    }
    if (keep.length !== V.active.length) V.active = keep;
    if (prunedDealer && V.dealerQueued && V.voiceGen === prunedDealer.gen) this._dealerNext(prunedDealer.gen);
  }

  _cutVoice(entry, fade = 0.04) {
    try {
      const ctx = this.ctx;
      if (!entry) return;
      entry.dead = true;
      const V = this._v;
      const i = V.active.indexOf(entry);
      if (i >= 0) V.active.splice(i, 1);
      if (V.dealerActive === entry) V.dealerActive = null;
      if (ctx) {
        const now = ctx.currentTime;
        try {
          const g = entry.gain.gain;
          g.cancelScheduledValues(now);
          g.setValueAtTime(Math.max(0.0001, g.value), now);
          g.linearRampToValueAtTime(0.0001, now + fade);
        } catch (_) { /* ignore */ }
        try { entry.source.stop(now + fade + 0.025); } catch (_) { /* already stopped */ }
      }
    } catch (_) { /* ignore */ }
  }

  /** Kick the decode (if needed) and play once the buffer is ready. Returns true when accepted. */
  _startVoice(voiceId, line, meta) {
    const V = this._v;
    const opts = meta || {};
    const key = voiceId + '/' + line;
    const cached = V.buffers.get(key);
    if (cached === undefined) {
      this._getBuffer(voiceId, line).then((buf) => {
        if (!buf) return;                                         // fetch/decode failed → silently ignored
        if (opts.gen !== V.voiceGen) return;                      // stopVoices() meanwhile
        if (opts.isDealer && opts.token < V.dealerToken) return;  // superseded by a newer dealer request
        this._beginVoice(voiceId, line, buf, opts);
      }).catch(() => { /* ignore */ });
      return true;
    }
    if (!cached) return false;
    return this._beginVoice(voiceId, line, cached, opts);
  }

  _beginVoice(voiceId, line, buf, opts) {
    try {
      const V = this._v;
      const ctx = this.ctx;
      if (!ctx || !buf) return false;
      const isDealer = !!opts.isDealer;
      const gen = opts.gen == null ? V.voiceGen : opts.gen;
      if (gen !== V.voiceGen) return false;
      const now = ctx.currentTime;
      this._pruneVoices(now);
      if (isDealer) {
        if (opts.token < V.dealerToken) return false;
        if (V.dealerActive) {
          if (V.dealerQueued && opts.token < V.dealerQueued.token) return false;
          V.dealerQueued = { line, tag: opts.tag || 'dealer', token: opts.token, gen };
          return true;
        }
        while (V.active.length >= VOICE_MAX_ACTIVE) {              // dealer wins: cut the oldest player line
          const victim = V.active.find((x) => !x.isDealer);
          if (!victim) break;
          this._cutVoice(victim, 0.03);
        }
      } else if (V.active.length >= VOICE_MAX_ACTIVE) {
        return false;                                              // player line dropped when 3 are speaking
      }
      const isD = isDealer;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const g = ctx.createGain();
      g.gain.value = isD ? VOICE_GAIN.dealer : VOICE_GAIN.player;
      src.connect(g);
      g.connect(this.sfxBus);
      const t0 = now + 0.012;
      src.start(t0);
      const entry = {
        voiceId, line, key: voiceId + '/' + line, source: src, gain: g, startedAt: t0,
        endsAt: t0 + buf.duration, tag: opts.tag || (isD ? 'dealer' : 'player'), isDealer: isD, token: opts.token || 0, gen,
      };
      V.active.push(entry);
      if (isD) { V.dealerActive = entry; V.dealerQueued = null; }
      V.use.set(entry.key, ++V.useTick);
      V.playCount++;
      this._pushVoiceLog(entry, buf);
      src.onended = () => {
        try { src.disconnect(); g.disconnect(); } catch (_) { /* ignore */ }
        const i = V.active.indexOf(entry);
        if (i >= 0) V.active.splice(i, 1);
        if (V.dealerActive === entry) {
          V.dealerActive = null;
          if (V.dealerQueued && gen === V.voiceGen) this._dealerNext(gen);
        }
      };
      return true;
    } catch (e) { this._err('_beginVoice', e); return false; }
  }

  _dealerRequest(line, force, tag) {
    const V = this._v;
    const ctx = this.ctx;
    if (!ctx) return false;
    const now = ctx.currentTime;
    this._pruneVoices(now);
    if (V.dealerActive) {
      if (!force) {
        // politely queue: the dealer finishes the current phrase, only the newest queued line is kept
        V.dealerQueued = { line, tag: tag || 'dealer', token: ++V.dealerToken, gen: V.voiceGen };
        return true;
      }
      const cur = V.dealerActive;
      V.dealerActive = null;
      V.dealerQueued = null;
      this._cutVoice(cur, 0.03);
      V.voiceGen++;                                               // drop in-flight decodes of the old line
    }
    const token = ++V.dealerToken;
    return this._startVoice('dealer', line, { tag: tag || 'dealer', isDealer: true, token, gen: V.voiceGen });
  }

  _dealerNext(gen) {
    try {
      const V = this._v;
      if (gen !== V.voiceGen) return;
      const q = V.dealerQueued;
      if (!q) return;
      V.dealerQueued = null;
      this._startVoice('dealer', q.line, { tag: q.tag, isDealer: true, token: q.token, gen });
    } catch (e) { this._err('_dealerNext', e); }
  }

  _playerRequest(voiceId, line, tag) {
    const V = this._v;
    const ctx = this.ctx;
    if (!ctx) return false;
    this._pruneVoices(ctx.currentTime);
    if (V.active.length >= VOICE_MAX_ACTIVE) return false;
    return this._startVoice(voiceId, line, { tag: tag || 'player', isDealer: false, gen: V.voiceGen });
  }

  _pushVoiceLog(entry, buf) {
    const item = {
      voice: entry.voiceId, line: entry.line, tag: entry.tag, at: Date.now(),
      dur: Math.round(buf.duration * 100) / 100, sr: buf.sampleRate,
      gain: entry.isDealer ? VOICE_GAIN.dealer : VOICE_GAIN.player,
    };
    this.voiceLog.push(item);
    while (this.voiceLog.length > VOICE_LOG_MAX) this.voiceLog.shift();
    this.lastVoice = { voice: item.voice, line: item.line };
    return item;
  }

  // ---------------------------------------------------------------- chip sounds — internals
  _kickChipPreload() {
    try {
      const C = this._chips;
      if (C.preloadStarted || this.muted || !this.ctx) return;
      C.preloadStarted = true;
      const tm = setTimeout(() => {
        (async () => {
          if (this.muted || !this.ctx) return;
          for (const bucket of [2, 10, 100]) {
            for (const name of CHIP_SOUNDS[bucket]) {
              if (this.muted || !this.ctx) return;
              try { await this._getChipBuffer(name); } catch (_) { /* ignore */ }
            }
          }
          if (this.muted || !this.ctx) return;
          try { await this._loadGrains(); } catch (_) { /* ignore */ }
        })();
      }, 350);
      if (tm && typeof tm.unref === 'function') tm.unref();
    } catch (_) { /* ignore */ }
  }

  _getChipBuffer(name) {
    const C = this._chips;
    if (C.buffers.has(name)) return Promise.resolve(C.buffers.get(name));
    if (C.pending.has(name)) return C.pending.get(name);
    const ctx = this.ctx;
    if (!ctx || typeof fetch !== 'function' || typeof ctx.decodeAudioData !== 'function') return Promise.resolve(null);
    const job = (async () => {
      try {
        const res = await fetch(CHIP_BASE + '/' + name + '.wav');
        if (!res || !res.ok) throw new Error('http ' + (res ? res.status : 'no response'));
        const ab = await res.arrayBuffer();
        if (!ab || ab.byteLength < 128) throw new Error('empty file');
        const buf = await this._decode(ab);
        if (!buf) throw new Error('decode failed');
        C.buffers.set(name, buf);
        return buf;
      } catch (e) {
        C.failed++;
        C.lastError = name + ': ' + String((e && e.message) || e);
        C.buffers.set(name, null);        // negative cache — silently ignored from here on
        return null;
      } finally {
        C.pending.delete(name);
      }
    })();
    C.pending.set(name, job);
    return job;
  }

  /** Fetch + decode the 8 grain WAVs (g1..g6, rattle_a, rattle_b) for the dynamic chip synth. Resolves to null on failure. */
  _loadGrains() {
    const C = this._chips;
    if (C.grains) return Promise.resolve(C.grains);
    if (C.grainsLoading) return C.grainsLoading;
    const ctx = this.ctx;
    if (!ctx || this.muted || typeof fetch !== 'function' || typeof ctx.decodeAudioData !== 'function') return Promise.resolve(null);
    C.grainsLoading = (async () => {
      try {
        const got = {};
        for (const n of GRAIN_FILES) {
          try {
            const res = await fetch(GRAIN_BASE + '/' + n + '.wav');
            if (!res || !res.ok) throw new Error('http ' + (res ? res.status : 'no response'));
            const ab = await res.arrayBuffer();
            if (!ab || ab.byteLength < 128) throw new Error('empty file');
            const b = await this._decode(ab);
            if (!b) throw new Error('decode failed');
            got[n] = b;
          } catch (e) {
            C.grainsFailed++;
            C.lastError = 'grain ' + n + ': ' + String((e && e.message) || e);
            got[n] = null;
          }
        }
        const grains = GRAIN_FILES.slice(0, 6).map((n) => got[n] || null);
        if (!grains.some(Boolean)) { C.grains = null; return null; }
        C.grains = { grains, rattleA: got.rattle_a || null, rattleB: got.rattle_b || null };
        return C.grains;
      } catch (e) {
        C.grainsFailed++;
        C.lastError = 'grains: ' + String((e && e.message) || e);
        C.grains = null;
        return null;
      } finally {
        C.grainsLoading = null;
        C.grainsTried = true;
      }
    })();
    return C.grainsLoading;
  }

  _pushChipLog(item) {
    this.chipLog.push(item);
    while (this.chipLog.length > CHIP_LOG_MAX) this.chipLog.shift();
    this.lastChip = { name: item.name, bucket: item.bucket, ...(item.dyn ? { dyn: true, count: item.count, dur: item.dur } : {}) };
    return item;
  }

  /** Dynamic grain-synth path for 25+ chips (chipsynth.js). Falls back to the fixed chip100 clips when grains are missing. */
  _playChipsDynamic(count, opts, tag, forced) {
    const C = this._chips;
    const ctx = this.ctx;
    if (!ctx) return false;
    this._pruneChips(ctx.currentTime);
    if (C.active.length >= CHIP_DYN_MAX_ACTIVE) return false;
    // variant: number -> mod 3, letter a..c, name 'chip100_x' -> index, else random 0..2
    const v = opts && opts.variant;
    let variant = -1;
    if (typeof v === 'number' && Number.isFinite(v)) variant = ((Math.floor(v) % 3) + 3) % 3;
    else if (typeof v === 'string' && v) {
      const m = /^(?:chip100_)?([a-c])$/.exec(v.toLowerCase());
      if (m) variant = m[1].charCodeAt(0) - 97;
    }
    if (variant < 0) variant = Math.floor(this._rand() * 3) % 3;
    const name = 'chip100_' + 'abc'.charAt(variant);
    const launch = (grains) => {
      try {
        if (!grains || this.muted) return false;
        const c2 = this.ctx;
        if (!c2) return false;
        this._pruneChips(c2.currentTime);
        if (C.active.length >= CHIP_DYN_MAX_ACTIVE) return false;
        const when = c2.currentTime + 0.012;
        const plan = scheduleChipMove(c2, this.sfxBus, grains, count, when, { duration: forced || undefined, variant });
        if (!plan) return false;
        C.active.push({ name, bucket: 100, dyn: true, source: null, gain: null, startedAt: when, endsAt: when + plan.duration + 0.3 });
        C.played++;
        C.dynPlayed++;
        this._pushChipLog({
          name, bucket: 100, tag: tag || 'chips', at: Date.now(),
          dur: Math.round(plan.duration * 100) / 100, sr: c2.sampleRate,
          gain: Math.round(chipCountGain(plan.count) * 100) / 100, dyn: true, count: plan.count,
          events: plan.events.length, vibrato: plan.vibrato.depth,
        });
        return true;
      } catch (e) { this._err('_playChipsDynamic', e); return false; }
    };
    if (C.grains) return launch(C.grains);
    if (C.grainsTried) return this._startChip(name, tag);        // grains unavailable → fixed chip100 clip pack
    // grains still loading: schedule when ready, else fall back to the fixed clip
    this._loadGrains().then((g) => {
      if (g) launch(g);
      else if (!this.muted) this._startChip(name, tag);
    }).catch(() => { /* ignore */ });
    return true;
  }

  _pruneChips(now) {
    const C = this._chips;
    if (!C.active.length) return;
    const keep = [];
    for (const a of C.active) {
      if (a.endsAt != null && now > a.endsAt + 0.06) {
        try { if (a.source) a.source.disconnect(); if (a.gain) a.gain.disconnect(); } catch (_) { /* ignore */ }
      } else keep.push(a);
    }
    if (keep.length !== C.active.length) C.active = keep;
  }

  _startChip(name, tag) {
    const C = this._chips;
    const ctx = this.ctx;
    if (!ctx) return false;
    this._pruneChips(ctx.currentTime);
    if (C.active.length >= CHIP_MAX_ACTIVE) return false;
    const cached = C.buffers.get(name);
    if (cached === undefined) {
      this._getChipBuffer(name).then((buf) => {
        if (!buf) return;                 // fetch/decode failed → silently ignored
        this._beginChip(name, buf, tag);
      }).catch(() => { /* ignore */ });
      return true;
    }
    if (!cached) return false;
    return this._beginChip(name, cached, tag);
  }

  _beginChip(name, buf, tag) {
    try {
      const C = this._chips;
      const ctx = this.ctx;
      if (!ctx || !buf) return false;
      const now = ctx.currentTime;
      this._pruneChips(now);
      if (C.active.length >= CHIP_MAX_ACTIVE) return false;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const g = ctx.createGain();
      g.gain.value = CHIP_GAIN;
      src.connect(g);
      g.connect(this.sfxBus);
      const t0 = now + 0.008;
      src.start(t0);
      const entry = { name, source: src, gain: g, startedAt: t0, endsAt: t0 + buf.duration };
      C.active.push(entry);
      C.played++;
      const bucket = name.indexOf('chip100_') === 0 ? 100 : name.indexOf('chip10_') === 0 ? 10 : 2;
      this._pushChipLog({
        name, bucket, tag: tag || 'chips', at: Date.now(),
        dur: Math.round(buf.duration * 100) / 100, sr: buf.sampleRate, gain: CHIP_GAIN,
      });
      src.onended = () => {
        try { src.disconnect(); g.disconnect(); } catch (_) { /* ignore */ }
        const i = C.active.indexOf(entry);
        if (i >= 0) C.active.splice(i, 1);
      };
      return true;
    } catch (e) { this._err('_beginChip', e); return false; }
  }

  // ---------------------------------------------------------------- synth primitives
  /**
   * Single oscillator voice with attack + exponential decay.
   * opts: { type, f, f1, dur, gain, attack, dest, lp, detune }
   */
  _tone(t, o = {}) {
    try {
      const ctx = this.ctx;
      if (!ctx) return;
      const dur = Math.max(0.02, o.dur || 0.2);
      const attack = Math.min(dur * 0.9, Math.max(0.001, o.attack == null ? 0.004 : o.attack));
      const peak = Math.max(0.0003, o.gain == null ? 0.1 : o.gain);
      const f0 = Math.max(20, o.f || 440);
      const osc = ctx.createOscillator();
      osc.type = o.type || 'sine';
      osc.frequency.setValueAtTime(f0, t);
      if (o.f1 != null) osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.f1), t + dur);
      if (o.detune) osc.detune.setValueAtTime(o.detune, t);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(peak, t + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      let head = osc;
      let lp = null;
      if (o.lp) {
        lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = o.lp;
        lp.Q.value = 0.5;
        osc.connect(lp);
        head = lp;
      }
      head.connect(g);
      g.connect(o.dest || this.sfxBus);
      osc.start(t);
      osc.stop(t + dur + 0.03);
      osc.onended = () => {
        try { osc.disconnect(); if (lp) lp.disconnect(); g.disconnect(); } catch (_) { /* ignore */ }
      };
    } catch (e) { this._err('_tone', e); }
  }

  /**
   * Filtered noise burst. opts: { dur, gain, attack, type, freq, f1, q, dest }
   */
  _noise(t, o = {}) {
    try {
      const ctx = this.ctx;
      if (!ctx) return;
      const dur = Math.max(0.01, o.dur || 0.15);
      const attack = Math.min(dur * 0.8, Math.max(0.001, o.attack == null ? 0.004 : o.attack));
      const peak = Math.max(0.0002, o.gain == null ? 0.1 : o.gain);
      const src = ctx.createBufferSource();
      src.buffer = this._noiseBuf;
      src.loop = true;
      const flt = ctx.createBiquadFilter();
      flt.type = o.type || 'bandpass';
      const f0 = Math.max(30, o.freq || 1500);
      flt.frequency.setValueAtTime(f0, t);
      if (o.f1 != null) flt.frequency.exponentialRampToValueAtTime(Math.max(30, o.f1), t + dur);
      flt.Q.value = o.q == null ? 1 : o.q;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(peak, t + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(flt);
      flt.connect(g);
      g.connect(o.dest || this.sfxBus);
      const offset = this._rand() * 1.6;
      src.start(t, offset);
      src.stop(t + dur + 0.03);
      src.onended = () => { try { src.disconnect(); flt.disconnect(); g.disconnect(); } catch (_) { /* ignore */ } };
    } catch (e) { this._err('_noise', e); }
  }

  /** Slow filtered-noise swell (distant murmur). */
  _swell(t, o = {}) {
    try {
      const ctx = this.ctx;
      const dur = o.dur || 2.6;
      const peak = o.gain == null ? 0.028 : o.gain;
      const attack = o.attack == null ? dur * 0.42 : o.attack;
      const src = ctx.createBufferSource();
      src.buffer = this._noiseBuf;
      src.loop = true;
      const flt = ctx.createBiquadFilter();
      flt.type = 'bandpass';
      flt.frequency.value = o.freq || 430;
      flt.Q.value = o.q == null ? 0.8 : o.q;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(peak, t + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(flt);
      flt.connect(g);
      g.connect(o.dest || this.musicBus);
      src.start(t, this._rand() * 1.5);
      src.stop(t + dur + 0.05);
      src.onended = () => { try { src.disconnect(); flt.disconnect(); g.disconnect(); } catch (_) { /* ignore */ } };
    } catch (e) { this._err('_swell', e); }
  }

  /** Chip accent for composite SFX / distant casino clinks: short noise crack + tiny damped body (no bell tones). */
  _clink(t, gain = 0.1, base = 2350, dest = null) {
    const g = Math.max(0.004, gain);
    const b = Math.max(900, base);
    this._noise(t, { dur: 0.042, gain: g * 1.5, type: 'bandpass', freq: b, f1: b * 0.8, q: 0.85, attack: 0.0008, dest });
    this._noise(t, { dur: 0.016, gain: g * 0.7, type: 'highpass', freq: Math.min(6500, Math.max(2400, b * 1.9)), q: 0.7, attack: 0.0006, dest });
    this._tone(t, { type: 'sine', f: b * 0.98, dur: 0.032, gain: g * 0.32, attack: 0.001, dest });
    this._tone(t, { type: 'triangle', f: b * 0.46, dur: 0.028, gain: g * 0.28, attack: 0.001, dest });
    this._tone(t, { type: 'sine', f: Math.max(160, b * 0.19), dur: 0.05, gain: g * 0.5, attack: 0.002, dest });
  }

  /** Knuckle knock on a padded table. */
  _knock(t, gain = 1) {
    this._tone(t, { type: 'sine', f: 155, f1: 92, dur: 0.09, gain: 0.32 * gain, attack: 0.002 });
    this._noise(t, { dur: 0.03, gain: 0.1 * gain, type: 'bandpass', freq: 420, q: 1.2, attack: 0.001 });
    this._noise(t, { dur: 0.014, gain: 0.045 * gain, type: 'highpass', freq: 1800, q: 0.7, attack: 0.001 });
  }

  // ---------------------------------------------------------------- ambient
  _bed(a, t, bed) {
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = this._noiseBuf;
    src.loop = true;
    const flt = ctx.createBiquadFilter();
    flt.type = bed.type;
    flt.frequency.value = bed.freq;
    flt.Q.value = bed.q;
    const g = ctx.createGain();
    g.gain.value = bed.gain;
    src.connect(flt);
    flt.connect(g);
    g.connect(a.gain);
    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = bed.lfoRate;
    const lg = ctx.createGain();
    lg.gain.value = bed.gain * bed.lfoDepth;
    lfo.connect(lg);
    lg.connect(g.gain);
    src.start(t, this._rand() * 1.5);
    lfo.start(t);
    a.nodes.push(src, lfo, flt, g, lg);
  }

  _scheduleAmbient(now) {
    const a = this._ambient;
    const ctx = this.ctx;
    if (!a || !ctx) return;
    const horizon = now + this._sched.lookahead;
    const every = (key, minGap, maxGap, fn) => {
      if (a.next[key] == null) a.next[key] = now + 0.15 + this._rand() * Math.min(maxGap, 2.0);
      let guard = 0;
      while (a.next[key] < horizon && guard++ < 8) {
        try { fn(a.next[key]); } catch (e) { this._err('ambient:' + key, e); }
        a.next[key] += minGap + this._rand() * (maxGap - minGap);
      }
    };
    const dest = a.gain;

    if (a.room === 'apartment') {
      // wall clock tick-tock + occasional fireplace crackle
      every('clock', 1.0, 1.0, (t) => {
        const k = (a.step++ % 2) ? 1240 : 1620;
        this._tone(t, { type: 'sine', f: k, dur: 0.045, gain: 0.038, attack: 0.002, dest });
        this._noise(t, { dur: 0.018, gain: 0.014, type: 'bandpass', freq: k * 1.5, q: 4, attack: 0.001, dest });
      });
      every('crackle', 0.35, 1.5, (t) => {
        const n = 1 + Math.floor(this._rand() * 3);
        for (let i = 0; i < n; i++) {
          this._noise(t + i * (0.03 + this._rand() * 0.07), {
            dur: 0.012 + this._rand() * 0.022, gain: 0.022 + this._rand() * 0.04,
            type: 'highpass', freq: 700 + this._rand() * 900, q: 0.8, attack: 0.001, dest,
          });
        }
      });
    } else if (a.room === 'lounge') {
      // distant conversation wash + occasional glass clink
      every('murmur', 4.5, 9.0, (t) => {
        this._swell(t, { freq: 380 + this._rand() * 170, q: 0.85, dur: 2.4 + this._rand() * 0.9, gain: 0.034 + this._rand() * 0.016, dest });
      });
      every('clink', 8.0, 15.0, (t) => {
        const f = 2000 + this._rand() * 500;
        this._tone(t, { type: 'sine', f, dur: 0.55, gain: 0.028, attack: 0.002, dest });
        this._tone(t, { type: 'sine', f: f * 1.36, dur: 0.4, gain: 0.017, attack: 0.002, dest });
      });
    } else if (a.room === 'tournament') {
      // tournament ballroom: spacious, hushed — slower murmur swells, rare distant chip clinks, no slots/bells
      every('murmur', 7.0, 13.0, (t) => {
        this._swell(t, { freq: 420 + this._rand() * 140, q: 0.75, dur: 3.0 + this._rand() * 1.1, gain: 0.022 + this._rand() * 0.010, dest });
      });
      every('clink', 14.0, 26.0, (t) => {
        const f = 2200 + this._rand() * 500;
        this._tone(t, { type: 'sine', f, dur: 0.5, gain: 0.020, attack: 0.003, dest });
        this._tone(t, { type: 'sine', f: f * 1.36, dur: 0.36, gain: 0.012, attack: 0.003, dest });
      });
    } else {
      // casino: distant slots, chip clinks, crowd wash, far bell
      every('slot', 1.6, 3.8, (t) => {
        const n = 2 + Math.floor(this._rand() * 3);
        let tt = t;
        for (let i = 0; i < n; i++) {
          const f = SLOT_NOTES[Math.floor(this._rand() * SLOT_NOTES.length)];
          this._tone(tt, { type: 'sine', f, dur: 0.24, gain: 0.012 + this._rand() * 0.008, attack: 0.003, dest });
          tt += 0.085 + this._rand() * 0.055;
        }
      });
      every('chips', 3.5, 8.0, (t) => {
        const n = 2 + Math.floor(this._rand() * 2);
        let tt = t;
        for (let i = 0; i < n; i++) {
          this._clink(tt, 0.026 + this._rand() * 0.018, 2100 + this._rand() * 700, dest);
          tt += 0.06 + this._rand() * 0.09;
        }
      });
      every('murmur', 5.0, 10.0, (t) => {
        this._swell(t, { freq: 450 + this._rand() * 160, q: 0.8, dur: 2.6 + this._rand() * 0.8, gain: 0.034 + this._rand() * 0.014, dest });
      });
      every('bell', 11.0, 19.0, (t) => {
        this._tone(t, { type: 'sine', f: 1046.5, dur: 1.5, gain: 0.016, attack: 0.01, dest });
        this._tone(t, { type: 'sine', f: 1568, dur: 1.1, gain: 0.01, attack: 0.01, dest });
      });
    }
  }

  // ---------------------------------------------------------------- music (lounge loop)
  _scheduleMusic(now) {
    const m = this._music;
    if (!m || !this.ctx) return;
    let guard = 0;
    while (m.nextTime < now + this._sched.lookahead && guard++ < 24) {
      this._musicStep(m, m.step, m.nextTime);
      m.step = (m.step + 1) % (BARS * STEPS_PER_BAR);
      m.nextTime += STEP;
    }
  }

  _musicStep(m, stepIndex, t) {
    const bar = Math.floor(stepIndex / STEPS_PER_BAR);
    const inBar = stepIndex % STEPS_PER_BAR;
    const chord = CHORDS[bar % CHORDS.length];
    const lvl = m.track === 'table' ? 0.6 : 1;
    const barDur = STEP * STEPS_PER_BAR;

    if (inBar === 0) {
      this._pad(t, chord.pad, barDur, 0.02 * lvl);
      this._bass(t, chord.bass, 1.9, 0.11 * lvl);
    } else if (inBar === 4) {
      this._bass(t, chord.bass + 7, 1.5, 0.058 * lvl);
    }

    const pat = bar % 2 === 0 ? PAT_A : PAT_B;
    const ev = pat[inBar];
    if (ev[0] >= 0) {
      const midi = chord.keys[ev[0]];
      const vel = ev[1] * (0.9 + 0.2 * this._rand());
      const human = (this._rand() - 0.5) * 0.014;
      this._keys(t + human, midi, 2.1, 0.082 * vel * lvl);
      if (inBar === 3 && bar % 2 === 0 && m.track !== 'table') {
        this._keys(t + STEP, midi + 12, 1.6, 0.03 * lvl);
      }
    }
  }

  _keys(t, midi, dur, gain) {
    try {
      const ctx = this.ctx;
      const f = mtof(midi);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(gain, t + 0.008);
      g.gain.exponentialRampToValueAtTime(gain * 0.42, t + 0.22);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = Math.min(4200, f * 5.2);
      lp.Q.value = 0.3;
      lp.connect(g);
      g.connect(this.musicOut);
      const parts = [['sine', 1, 0, 1], ['triangle', 1, 4, 0.26], ['sine', 2, 0, 0.12]];
      let last = null;
      for (const [type, mult, det, lv] of parts) {
        const o = ctx.createOscillator();
        o.type = type;
        o.frequency.value = f * mult;
        o.detune.value = det;
        const og = ctx.createGain();
        og.gain.value = lv;
        o.connect(og);
        og.connect(lp);
        o.start(t);
        o.stop(t + dur + 0.05);
        o.onended = () => { try { o.disconnect(); og.disconnect(); } catch (_) { /* ignore */ } };
        last = o;
      }
      if (last) {
        last.addEventListener('ended', () => { try { lp.disconnect(); g.disconnect(); } catch (_) { /* ignore */ } }, { once: true });
      }
    } catch (e) { this._err('_keys', e); }
  }

  _pad(t, notes, dur, gain) {
    try {
      const ctx = this.ctx;
      const rel = 1.6;
      const tEnd = t + dur + rel;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 620;
      lp.Q.value = 0.4;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(gain, t + 0.85);
      g.gain.setValueAtTime(gain, t + dur);
      g.gain.exponentialRampToValueAtTime(0.0001, tEnd);
      lp.connect(g);
      g.connect(this.musicOut);
      const parts = [['sawtooth', 1, -4, 0.5], ['sawtooth', 1, 5, 0.5], ['triangle', 0.5, 0, 0.9]];
      let last = null;
      for (const n of notes) {
        const f = mtof(n);
        for (const [type, mult, det, lv] of parts) {
          const o = ctx.createOscillator();
          o.type = type;
          o.frequency.value = f * mult;
          o.detune.value = det;
          const og = ctx.createGain();
          og.gain.value = lv;
          o.connect(og);
          og.connect(lp);
          o.start(t);
          o.stop(tEnd + 0.05);
          o.onended = () => { try { o.disconnect(); og.disconnect(); } catch (_) { /* ignore */ } };
          last = o;
        }
      }
      if (last) {
        last.addEventListener('ended', () => { try { lp.disconnect(); g.disconnect(); } catch (_) { /* ignore */ } }, { once: true });
      }
    } catch (e) { this._err('_pad', e); }
  }

  _bass(t, midi, dur, gain) {
    try {
      const ctx = this.ctx;
      const f = mtof(midi);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(gain, t + 0.03);
      g.gain.exponentialRampToValueAtTime(gain * 0.55, t + 0.5);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 320;
      lp.Q.value = 0.3;
      lp.connect(g);
      g.connect(this.musicOut);
      const parts = [['sine', 1, 1], ['triangle', 1, 0.3]];
      let last = null;
      for (const [type, mult, lv] of parts) {
        const o = ctx.createOscillator();
        o.type = type;
        o.frequency.value = f * mult;
        const og = ctx.createGain();
        og.gain.value = lv;
        o.connect(og);
        og.connect(lp);
        o.start(t);
        o.stop(t + dur + 0.04);
        o.onended = () => { try { o.disconnect(); og.disconnect(); } catch (_) { /* ignore */ } };
        last = o;
      }
      if (last) {
        last.addEventListener('ended', () => { try { lp.disconnect(); g.disconnect(); } catch (_) { /* ignore */ } }, { once: true });
      }
    } catch (e) { this._err('_bass', e); }
  }
}

export { SFX_NAMES };
export default PKRAudio;
