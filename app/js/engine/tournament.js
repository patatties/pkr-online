// tournament.js — Sit & Go and Multi-Table Tournament helpers (pure ES module).
// Contract: work/notes/design.md §5 (tournament.js).
//
//   SNG_SCHEDULE, payouts(seats)
//   class SitAndGo   { levelForHand(handNo), prizeFor(place), paidPlaces }
//   class Tournament { currentLevel(elapsedSecs), prizeFor(place), paidPlaces, outsideEliminations(handsPlayed, remaining) }

import { hashString, mulberry32 } from './cards.js';

/** Sit & Go blind schedule: 8 hands per level, antes from level 7. */
export const SNG_SCHEDULE = [
  { level: 1, sb: 10, bb: 20, ante: 0, hands: 8 },
  { level: 2, sb: 15, bb: 30, ante: 0, hands: 8 },
  { level: 3, sb: 20, bb: 40, ante: 0, hands: 8 },
  { level: 4, sb: 25, bb: 50, ante: 0, hands: 8 },
  { level: 5, sb: 30, bb: 60, ante: 0, hands: 8 },
  { level: 6, sb: 40, bb: 80, ante: 0, hands: 8 },
  { level: 7, sb: 50, bb: 100, ante: 10, hands: 8 },
  { level: 8, sb: 75, bb: 150, ante: 15, hands: 8 },
  { level: 9, sb: 100, bb: 200, ante: 25, hands: 8 },
  { level: 10, sb: 150, bb: 300, ante: 25, hands: 8 },
  { level: 11, sb: 200, bb: 400, ante: 50, hands: 8 },
  { level: 12, sb: 300, bb: 600, ante: 50, hands: 8 },
  { level: 13, sb: 400, bb: 800, ante: 75, hands: 8 },
  { level: 14, sb: 500, bb: 1000, ante: 100, hands: 8 },
  { level: 15, sb: 750, bb: 1500, ante: 150, hands: 8 },
  { level: 16, sb: 1000, bb: 2000, ante: 200, hands: 8 },
  { level: 17, sb: 1500, bb: 3000, ante: 300, hands: 8 },
  { level: 18, sb: 2000, bb: 4000, ante: 400, hands: 8 },
];

/** MTT blind schedule (time based; `levelSecs` per level). */
export const MTT_SCHEDULE = [
  { level: 1, sb: 10, bb: 20, ante: 0 },
  { level: 2, sb: 15, bb: 30, ante: 0 },
  { level: 3, sb: 25, bb: 50, ante: 0 },
  { level: 4, sb: 50, bb: 100, ante: 0 },
  { level: 5, sb: 75, bb: 150, ante: 10 },
  { level: 6, sb: 100, bb: 200, ante: 20 },
  { level: 7, sb: 150, bb: 300, ante: 25 },
  { level: 8, sb: 200, bb: 400, ante: 50 },
  { level: 9, sb: 300, bb: 600, ante: 50 },
  { level: 10, sb: 400, bb: 800, ante: 75 },
  { level: 11, sb: 500, bb: 1000, ante: 100 },
  { level: 12, sb: 750, bb: 1500, ante: 150 },
  { level: 13, sb: 1000, bb: 2000, ante: 200 },
  { level: 14, sb: 1500, bb: 3000, ante: 300 },
  { level: 15, sb: 2000, bb: 4000, ante: 400 },
  { level: 16, sb: 3000, bb: 6000, ante: 600 },
  { level: 17, sb: 4000, bb: 8000, ante: 800 },
  { level: 18, sb: 6000, bb: 12000, ante: 1000 },
  { level: 19, sb: 8000, bb: 16000, ante: 1500 },
  { level: 20, sb: 10000, bb: 20000, ante: 2000 },
];

// ── MTT structures (G17) ─────────────────────────────────────────────────────
// Explicit, controllable blind ladders: every level has an ante (10% of the big blind, from `anteFrom`
// onwards, like the original PKR level 25/26: 10K/20K (+2K) -> 12.5K/25K (+2.5K)) and a duration in
// seconds (per level, so the clock never "explodes"). Big-blind growth is ~25-50% per level; the
// deepstack ladder takes smaller steps (20-33%) over more levels.
//   normal   : 150 BB at 3000 chips, 5 min levels, reaches the video blinds 10,000/20,000 -> 12,500/25,000
//   turbo    : 100 BB at 3000 chips, 2 min levels, bigger jumps (33-50%)
//   deepstack: 150 BB at 3000 chips, 6 min levels, 31 levels (25% steps, never below 20%)
const MTT_LADDERS = {
  normal: [
    [10, 20], [15, 30], [20, 40], [25, 50], [30, 60], [40, 80], [50, 100], [75, 150], [100, 200], [125, 250],
    [150, 300], [200, 400], [250, 500], [300, 600], [400, 800], [500, 1000], [600, 1200], [800, 1600],
    [1000, 2000], [1250, 2500], [1500, 3000], [2000, 4000], [2500, 5000], [3000, 6000], [4000, 8000],
    [5000, 10000], [6000, 12000], [8000, 16000], [10000, 20000], [12500, 25000],
  ],
  turbo: [
    [15, 30], [20, 40], [30, 60], [40, 80], [50, 100], [75, 150], [100, 200], [150, 300], [200, 400],
    [300, 600], [400, 800], [500, 1000], [750, 1500], [1000, 2000], [1500, 3000], [2000, 4000],
    [3000, 6000], [4000, 8000], [6000, 12000], [8000, 16000], [10000, 20000], [12500, 25000],
  ],
  deepstack: [
    [10, 20], [15, 30], [20, 40], [25, 50], [30, 60], [40, 80], [50, 100], [60, 120], [75, 150],
    [100, 200], [125, 250], [150, 300], [200, 400], [250, 500], [300, 600], [400, 800], [500, 1000],
    [600, 1200], [800, 1600], [1000, 2000], [1250, 2500], [1500, 3000], [2000, 4000], [2500, 5000],
    [3000, 6000], [4000, 8000], [5000, 10000], [6000, 12000], [8000, 16000], [10000, 20000], [12500, 25000],
  ],
};

export const MTT_STRUCTURES = {
  normal: { id: 'normal', label: 'Standard', levelSecs: 300, anteFrom: 8, ladder: MTT_LADDERS.normal },
  turbo: { id: 'turbo', label: 'Turbo', levelSecs: 120, anteFrom: 6, ladder: MTT_LADDERS.turbo },
  deepstack: { id: 'deepstack', label: 'Deepstack', levelSecs: 360, anteFrom: 9, ladder: MTT_LADDERS.deepstack },
};

/** Ante for a level: 10% of the BB from the structure's anteFrom level, rounded to a whole chip. */
export function anteFor(bb, level, anteFrom) {
  if (!(level >= anteFrom)) return 0;
  return Math.max(1, Math.round(Number(bb) / 10));
}

/**
 * Build an explicit MTT blind schedule for a structure. Every level: { level, sb, bb, ante, secs }.
 * `levelSecs` overrides the structure's default level duration (per-level `secs` still wins).
 */
export function buildBlindSchedule(structure = 'normal', levelSecs = null) {
  const s = MTT_STRUCTURES[String(structure || 'normal')] || MTT_STRUCTURES.normal;
  const secs = Number(levelSecs) > 0 ? Number(levelSecs) : s.levelSecs;
  return s.ladder.map(([sb, bb], i) => {
    const level = i + 1;
    return { level, sb, bb, ante: anteFor(bb, level, s.anteFrom), secs };
  });
}

/**
 * Late-game profile (G17): the last `count` levels of the normal structure (default: from 10K/20K
 * onwards) — used by tests and by the lobby to describe the endgame blinds.
 */
export function lateGameProfile(count = 4, structure = 'normal') {
  const full = buildBlindSchedule(structure);
  return full.slice(Math.max(0, full.length - Math.max(1, count | 0)));
}

function r2(x) {
  return Math.round(x * 100 + 1e-6) / 100;
}

/**
 * SNG payout fractions by seat count:
 *   6 seats  -> 2 paid: 65% / 35%
 *   10 seats -> 3 paid: 50% / 30% / 20%
 *   <=2      -> 1 paid: 100%
 *   3..6     -> 2 paid: 65% / 35%
 *   7+       -> 3 paid: 50% / 30% / 20%
 */
export function payouts(seats) {
  const n = Math.max(1, Math.floor(Number(seats) || 0));
  if (n <= 2) return [1];
  if (n <= 6) return [0.65, 0.35];
  return [0.5, 0.3, 0.2];
}

/** Number of paid places in an MTT of `entrants` players (~10%, min 2 when n>2). */
export function mttPaidPlaces(entrants) {
  const n = Math.max(1, Math.floor(Number(entrants) || 0));
  if (n <= 2) return 1;
  return Math.min(n, Math.max(2, Math.ceil(n / 10)));
}

/** Payout fractions for an MTT: 2 -> 65/35, 3 -> 50/30/20, more -> top-heavy curve. */
export function mttPayouts(places) {
  const n = Math.max(1, Math.floor(places));
  if (n === 1) return [1];
  if (n === 2) return [0.65, 0.35];
  if (n === 3) return [0.5, 0.3, 0.2];
  const w = [];
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const x = Math.pow(n - i + 0.5, 1.5);
    w.push(x);
    sum += x;
  }
  return w.map((x) => x / sum);
}

/** Turn fractions + pool into cent-exact prizes (last place absorbs rounding). */
function prizeTable(pool, fractions) {
  const out = [];
  let acc = 0;
  for (let i = 0; i < fractions.length; i++) {
    if (i === fractions.length - 1) out.push(r2(pool - acc));
    else {
      const p = r2(pool * fractions[i]);
      out.push(p);
      acc = r2(acc + p);
    }
  }
  return out;
}

export class SitAndGo {
  /**
   * @param {object} opts
   * @param {string} [opts.variant='NLHE']
   * @param {number} [opts.seats=6]
   * @param {number} [opts.startStack=1500]
   * @param {number} [opts.buyIn=5.5]   total buy-in per seat (incl. fee)
   * @param {number} [opts.fee=0]       house fee per seat (not in prize pool)
   * @param {Array} [opts.schedule=SNG_SCHEDULE]
   * @param {string} [opts.name]
   */
  constructor({ variant = 'NLHE', seats = 6, startStack = 1500, buyIn = 5.5, fee = 0, schedule = SNG_SCHEDULE, name } = {}) {
    this.variant = variant;
    this.seats = Math.max(2, Math.floor(seats));
    this.startStack = startStack;
    this.buyIn = buyIn;
    this.fee = fee;
    this.schedule = Array.isArray(schedule) && schedule.length ? schedule : SNG_SCHEDULE;
    this.name = name || `$${Number(buyIn).toFixed(2)} Sit & Go`;
    this.prizePool = r2((buyIn - fee) * this.seats);
    this._fractions = payouts(this.seats);
    this._prizes = prizeTable(this.prizePool, this._fractions);
    this.levelSecs = null; // SNG levels advance by hands, not time
  }

  /** Number of paid places (2 for 6 seats, 3 for 10 seats). */
  get paidPlaces() {
    return this._fractions.length;
  }

  /** {level, sb, bb, ante} for the given hand number (1-based). */
  levelForHand(handNo) {
    const h = Math.max(1, Math.floor(Number(handNo) || 1));
    let acc = 0;
    for (const lv of this.schedule) {
      acc += lv.hands || 8;
      if (h <= acc) return { level: lv.level, sb: lv.sb, bb: lv.bb, ante: lv.ante || 0 };
    }
    const last = this.schedule[this.schedule.length - 1];
    return { level: last.level, sb: last.sb, bb: last.bb, ante: last.ante || 0 };
  }

  /** Prize money for finishing in `place` (1 = winner). 0 when out of the money. */
  prizeFor(place) {
    const p = Math.floor(Number(place));
    if (!Number.isFinite(p) || p < 1 || p > this._prizes.length) return 0;
    return this._prizes[p - 1];
  }

  /** All prizes, index 0 = 1st place. */
  get prizes() {
    return this._prizes.slice();
  }
}

export class Tournament {
  /**
   * @param {object} opts
   * @param {string} [opts.name='PKR Tournament']
   * @param {number} [opts.buyIn=11]
   * @param {number} [opts.fee=0]
   * @param {number} [opts.entrants=50]
   * @param {number} [opts.startStack=3000]
   * @param {number} [opts.seats=10]         seats at the hero table
   * @param {string} [opts.variant='NLHE']
   * @param {number} [opts.levelSecs=300]    default level duration (used when a schedule level has no `secs`)
   * @param {Array}  [opts.blindSchedule=MTT_SCHEDULE]  levels: {level, sb, bb, ante, secs?}
   * @param {Array}  [opts.breaks=null]      explicit break moments: [{ afterLevel, secs }]
   * @param {number} [opts.breakEveryLevels=0]  automatic break after every N levels (when `breaks` is not given)
   * @param {number} [opts.breakSecs=300]    duration of automatic breaks
   * @param {number|string} [opts.seed]      extra seed for outsideEliminations
   */
  constructor({
    name = 'PKR Tournament',
    buyIn = 11,
    fee = 0,
    entrants = 50,
    startStack = 3000,
    seats = 10,
    variant = 'NLHE',
    levelSecs = 300,
    blindSchedule = MTT_SCHEDULE,
    breaks = null,
    breakEveryLevels = 0,
    breakSecs = 300,
    seed,
  } = {}) {
    this.name = name;
    this.buyIn = buyIn;
    this.fee = fee;
    this.entrants = Math.max(2, Math.floor(entrants));
    this.startStack = startStack;
    this.seats = Math.max(2, Math.floor(seats));
    this.variant = variant;
    this.levelSecs = levelSecs > 0 ? levelSecs : 300;
    this.blindSchedule = Array.isArray(blindSchedule) && blindSchedule.length ? blindSchedule : MTT_SCHEDULE;
    this.breaks = normalizeBreaks(breaks, breakEveryLevels, breakSecs, this.blindSchedule);
    this._endsCache = null;
    this.prizePool = r2((buyIn - fee) * this.entrants);
    this.paidPlaces = mttPaidPlaces(this.entrants);
    this._fractions = mttPayouts(this.paidPlaces);
    this._prizes = prizeTable(this.prizePool, this._fractions);
    if (this._prizes.length) this._prizes[this._prizes.length - 1] = r2(this.prizePool - this._prizes.slice(0, -1).reduce((a, b) => r2(a + b), 0));

    // deterministic state for outsideEliminations
    let s = hashString(`${name}|${this.entrants}|${buyIn}`);
    if (seed !== undefined && seed !== null) s = (s ^ hashString(String(seed))) >>> 0;
    this._rng = mulberry32(s);
    this._lastHands = 0;
    this._handsSinceBust = 0;
    this._handsToNextBust = 2 + Math.floor(this._rng() * 3); // 2..4 hands
  }

  /** Duration (secs) of schedule level index `i`: per-level `secs` when present, else levelSecs. */
  levelDuration(i) {
    const lv = this.blindSchedule[i];
    const s = lv && Number(lv.secs) > 0 ? Number(lv.secs) : this.levelSecs;
    return s;
  }

  /** Cumulative end time (secs of play time) of every level. */
  levelEnds() {
    if (this._endsCache && this._endsCache.length === this.blindSchedule.length) return this._endsCache;
    const out = [];
    let acc = 0;
    for (let i = 0; i < this.blindSchedule.length; i++) {
      acc += this.levelDuration(i);
      out.push(acc);
    }
    this._endsCache = out;
    return out;
  }

  /** Index (0-based) of the schedule level active at play time `t`. */
  levelIndexAt(t) {
    const ends = this.levelEnds();
    const tt = Math.max(0, Number(t) || 0);
    for (let i = 0; i < ends.length; i++) if (tt < ends[i]) return i;
    return ends.length - 1;
  }

  /** {level, sb, bb, ante, nextInSecs} for elapsed tournament play time. */
  currentLevel(elapsedSecs) {
    const t = Math.max(0, Number(elapsedSecs) || 0);
    const ends = this.levelEnds();
    const idx = this.levelIndexAt(t);
    const lv = this.blindSchedule[idx];
    const last = idx >= this.blindSchedule.length - 1 || t >= ends[idx];
    const nextInSecs = last ? 0 : Math.max(0, Math.ceil(ends[idx] - t));
    return { level: lv.level ?? idx + 1, sb: lv.sb, bb: lv.bb, ante: lv.ante || 0, nextInSecs };
  }

  /**
   * Break data at play time `t` (G18). `taken` = iterable of afterLevel values whose break already
   * happened/started (the session keeps that set so a break is never announced twice).
   * Returns { nextBreakInSecs, afterLevel, secs, atSecs } or nulls when no break is left.
   */
  breakInfo(elapsedSecs, taken = null) {
    const t = Math.max(0, Number(elapsedSecs) || 0);
    const ends = this.levelEnds();
    const skip = taken && typeof taken.has === 'function' ? taken : new Set(Array.isArray(taken) ? taken : []);
    for (const b of this.breaks) {
      if (skip.has(b.afterLevel)) continue;
      const idx = this.blindSchedule.findIndex((lv, i) => (lv.level ?? i + 1) === b.afterLevel);
      if (idx < 0) continue;
      const at = ends[idx];
      if (at > t + 1e-6) {
        return { nextBreakInSecs: Math.max(0, Math.ceil(at - t)), afterLevel: b.afterLevel, secs: b.secs, atSecs: at };
      }
      // boundary reached or passed: still "due" (remaining 0) unless already taken
      return { nextBreakInSecs: 0, afterLevel: b.afterLevel, secs: b.secs, atSecs: at };
    }
    return { nextBreakInSecs: null, afterLevel: null, secs: 0, atSecs: null };
  }

  /** Total play time (secs) of the last level — the tournament clock never runs past this. */
  totalLevelSecs() {
    const ends = this.levelEnds();
    return ends.length ? ends[ends.length - 1] : 0;
  }

  /** Prize money for finishing in `place`. 0 when out of the money. */
  prizeFor(place) {
    const p = Math.floor(Number(place));
    if (!Number.isFinite(p) || p < 1 || p > this._prizes.length) return 0;
    return this._prizes[p - 1];
  }

  /** All prizes, index 0 = 1st place. */
  get prizes() {
    return this._prizes.slice();
  }

  /**
   * How many players at OTHER tables busted since the last call. Deterministic
   * for a given tournament config; a bust happens every 2..4 hands. Never
   * busts below `seats` remaining (hero table stays full until the final table),
   * because the controller refills the hero table from the remaining field.
   *
   * @param {number} handsPlayed  total hands played so far (monotonic)
   * @param {number} remaining    players still in the tournament (before these busts)
   */
  outsideEliminations(handsPlayed, remaining) {
    const h = Math.max(0, Math.floor(Number(handsPlayed) || 0));
    const rem = Math.max(0, Math.floor(Number(remaining) || 0));
    const dh = Math.max(0, h - this._lastHands);
    this._lastHands = h;
    const maxBusts = Math.max(0, rem - this.seats);
    let busts = 0;
    this._handsSinceBust += dh;
    while (busts < maxBusts && this._handsSinceBust >= this._handsToNextBust) {
      this._handsSinceBust -= this._handsToNextBust;
      this._handsToNextBust = 2 + Math.floor(this._rng() * 3);
      busts += 1;
    }
    // don't hoard credit for hands that could not bust anyone (field at final table)
    if (busts >= maxBusts && this._handsSinceBust > this._handsToNextBust) {
      this._handsSinceBust = this._handsToNextBust;
    }
    return busts;
  }
}

function normalizeBreaks(breaks, breakEveryLevels, breakSecs, schedule) {
  const out = [];
  const add = (afterLevel, secs) => {
    const a = Math.floor(Number(afterLevel));
    const s = Number(secs);
    if (!(a >= 1) || !(s > 0)) return;
    if (out.some((b) => b.afterLevel === a)) return;
    out.push({ afterLevel: a, secs: Math.round(s) });
  };
  if (Array.isArray(breaks) && breaks.length) {
    for (const b of breaks) if (b) add(b.afterLevel, b.secs ?? breakSecs);
  } else if (Number(breakEveryLevels) > 0) {
    const every = Math.floor(Number(breakEveryLevels));
    const levels = (schedule || []).map((lv, i) => lv.level ?? i + 1);
    for (const lv of levels) if (lv % every === 0 && lv < levels[levels.length - 1]) add(lv, breakSecs);
  }
  out.sort((a, b) => a.afterLevel - b.afterLevel);
  return out;
}

/**
 * Tournament field model (G4/G5): separate counters for entrants, total survivors, local players
 * (seats at the hero table) and outsiders; every elimination is processed exactly once with
 * identity, finish place, prize and origin ('local' | 'outside').
 *
 * Position rule (documented): a player's place is 1 + the number of remaining players with a
 * STRICTLY larger settled stack — equal stacks share the better place. Before the final table
 * (outsiders still in the field) the position is an estimate: only the local stacks are known.
 * A player stays in the field until the hand that busts them is settled (so an all-in player
 * with live stack 0 is still counted during the hand).
 */
export class MttField {
  /**
   * @param {object} opts
   * @param {number} opts.entrants   total entrants
   * @param {number} opts.seats      seats at the hero table (local capacity)
   * @param {number} [opts.startStack]
   * @param {(place:number)=>number} [opts.prizeFor]
   */
  constructor({ entrants = 10, seats = 10, startStack = 0, prizeFor = null } = {}) {
    const n = Math.max(2, Math.floor(Number(entrants) || 2));
    const cap = Math.max(2, Math.min(n, Math.floor(Number(seats) || n)));
    this.entrants = n;
    this.seats = cap;
    this.startStack = Number(startStack) || 0;
    this.prizeFor = typeof prizeFor === 'function' ? prizeFor : () => 0;
    this.local = new Map();           // seat → { name, stack, alive, place, prize }
    this.outsiders = Math.max(0, n - cap);
    // F3 (chip conservation): all chips are tracked. The outsiders' chips are one pool: when an outsider
    // busts, their chips stay with the remaining outsiders; when an outsider takes a local seat (refill),
    // their starting stack leaves the pool. So localChips + outChips == entrants × startStack, always.
    this.outChips = this.outsiders * (Number(startStack) || 0);
    this.eliminations = [];           // [{ origin, seat?, name, place, prize }]
    this._outSeq = 0;
    this.lastAbsorb = [];             // F4: [{ seat, add }] handed out when the last outsider busted
  }

  /** Total chips held by the players outside the hero table (invariant: constant minus refills taken). */
  totalChips() { return Number(this.outChips) || 0; }

  /** F4: hand out the chips that are still pooled outside the table (returns and clears the pending adds). */
  takeAbsorb() { const a = this.lastAbsorb.slice(); this.lastAbsorb = []; return a; }

  /**
   * F4 (chip conservation): once NO outsider is left, the chips still in the outsider pool belong to the players
   * who remain: distribute them over the alive local seats, proportional to their stack (largest remainder, ties by
   * seat) so the total playable chips stay entrants × startStack. Deterministic — no rng needed.
   * Returns [{ seat, add }]; the caller (session) puts the chips on the real table seats.
   */
  _absorbPool() {
    // whole chips only: mixing cents into a whole-chip tournament would be rounded away by the pot splitter
    const pool = Math.round(Number(this.outChips) || 0);
    if (pool <= 0) { this.outChips = 0; return []; }
    const alive = [...this.local.entries()].filter(([, r]) => r.alive).map(([seat, r]) => ({ seat, r }));
    if (!alive.length) { this.outChips = 0; return []; }
    const stackOf = (e) => Math.max(0, Math.round(Number(e.r.stack) || 0));
    const total = alive.reduce((a, e) => a + stackOf(e), 0);
    const out = [];
    if (total <= 0) {
      const base = Math.floor(pool / alive.length);
      let rem = pool - base * alive.length;
      for (const e of alive) {
        const add = base + (rem > 0 ? 1 : 0); if (rem > 0) rem -= 1;
        if (add > 0) { e.r.stack = Math.round((Number(e.r.stack) || 0) + add); out.push({ seat: e.seat, add }); }
      }
    } else {
      const parts = alive.map((e) => {
        const exact = (stackOf(e) / total) * pool;
        const fl = Math.floor(exact);
        return { e, fl, frac: exact - fl };
      });
      let rem = pool - parts.reduce((a, p) => a + p.fl, 0);
      const order = parts.slice().sort((a, b) => (b.frac - a.frac) || (a.e.seat - b.e.seat));
      let k = 0;
      while (rem > 0 && order.length) { order[k % order.length].fl += 1; rem -= 1; k += 1; if (k > order.length * 2 + 4) break; }
      for (const p of parts) if (p.fl > 0) { p.e.r.stack = Math.round((Number(p.e.r.stack) || 0) + p.fl); out.push({ seat: p.e.seat, add: p.fl }); }
    }
    this.outChips = 0;
    this.lastAbsorb = out;
    return out;
  }


  /** Register / replace a local seat with a live player (start or refill). */
  setLocal(seat, { name = '', stack = this.startStack } = {}) {
    this.local.set(Number(seat), { name: String(name || ''), stack: Number(stack) || 0, alive: true, place: null, prize: 0 });
  }

  /** Mark local seats as filled from the starting entries (same order as the engine seats). */
  initLocal(seats) {
    for (let i = 0; i < this.seats; i++) {
      const s = seats && seats[i] ? seats[i] : { name: '', stack: this.startStack };
      this.setLocal(i, { name: s.name || '', stack: s.stack != null ? s.stack : this.startStack });
    }
  }

  localCount() {
    let c = 0;
    for (const v of this.local.values()) if (v.alive) c += 1;
    return c;
  }

  totalRemaining() { return this.localCount() + this.outsiders; }

  localAt(seat) { return this.local.get(Number(seat)) || null; }

  isFinalTable() { return this.outsiders === 0 && this.localCount() > 0; }

  /**
   * Settle a finished hand: update the local stacks, then process every local bust exactly once.
   * @param {object} o
   * @param {Array<number|null>} o.stacks    stacks per seat after the hand (handEnd snapshot)
   * @param {Array<number|null>} [o.preStacks] stacks per seat before the hand (tie-break: bigger
   *                                           stack finishes higher when several bust together)
   * @returns {Array} eliminations processed in this settlement
   */
  settleHand({ stacks = [], preStacks = [] } = {}) {
    const out = [];
    const busted = [];
    for (const [seat, rec] of this.local) {
      if (!rec.alive) continue;
      const st = stacks && seat < stacks.length ? stacks[seat] : null;
      const stack = st == null ? rec.stack : Number(st) || 0;
      rec.stack = stack;
      if (stack <= 0) busted.push(seat);
    }
    // smallest pre-hand stack busts first (worst place); equal stacks: higher seat first (deterministic)
    const pre = (seat) => {
      const v = preStacks && seat < preStacks.length && preStacks[seat] != null ? Number(preStacks[seat]) : 0;
      return v;
    };
    busted.sort((a, b) => (pre(a) - pre(b)) || (b - a));
    for (const seat of busted) {
      const rec = this.local.get(seat);
      const place = this.totalRemaining();
      const prize = Math.max(0, Number(this.prizeFor(place)) || 0);
      rec.alive = false; rec.place = place; rec.prize = prize; rec.stack = 0;
      const e = { origin: 'local', seat, name: rec.name, place, prize };
      this.eliminations.push(e);
      out.push(e);
    }
    return out;
  }

  /** Process `count` outsider busts (names come from nameFn, places worst-first). */
  outsideEliminate(count, nameFn = () => 'Outsider') {
    const out = [];
    const n = Math.max(0, Math.floor(Number(count) || 0));
    for (let i = 0; i < n && this.outsiders > 0; i++) {
      const place = this.totalRemaining();
      this.outsiders -= 1;
      this._outSeq += 1;
      const prize = Math.max(0, Number(this.prizeFor(place)) || 0);
      const name = String(nameFn(i, place) || 'Outsider');
      const e = { origin: 'outside', name, place, prize };
      this.eliminations.push(e);
      out.push(e);
    }
    // F4: the last outsider is gone → the chips still pooled outside the table move to the players left
    if (this.outsiders === 0 && this.outChips > 0) this._absorbPool();
    return out;
  }

  /** An outsider takes a vacated local seat (total survivors unchanged; their stack leaves the outsider pool). */
  refill(seat, { name = '', stack = this.startStack } = {}) {
    if (this.outsiders <= 0) return false;
    const st = Number(stack) || 0;
    this.outsiders -= 1;
    this.outChips = Math.max(0, Math.round(((Number(this.outChips) || 0) - st) * 100) / 100);
    this.setLocal(seat, { name, stack: st });
    if (this.outsiders === 0 && this.outChips > 0) this._absorbPool();
    return true;
  }

  /**
   * Position of `heroSeat` among the remaining field: { place, of, entrants, estimate, finalTable }.
   * estimate = true while outsiders remain (their stacks are unknown; rank is among local players).
   */
  position(heroSeat = 0) {
    const hero = this.local.get(Number(heroSeat));
    if (!hero || !hero.alive) return null;
    let better = 0;
    let alive = 0;
    for (const [seat, rec] of this.local) {
      if (!rec.alive) continue;
      alive += 1;
      if (seat !== Number(heroSeat) && rec.stack > hero.stack + 1e-9) better += 1;
    }
    const finalTable = this.outsiders === 0;
    return { place: better + 1, of: alive + this.outsiders, entrants: this.entrants, estimate: !finalTable, finalTable };
  }

  /** Serialisable snapshot (debug / tests). */
  snapshot() {
    return {
      entrants: this.entrants, seats: this.seats, outsiders: this.outsiders, localAlive: this.localCount(),
      totalRemaining: this.totalRemaining(), finalTable: this.isFinalTable(),
      local: Array.from(this.local.entries()).map(([seat, r]) => ({ seat, name: r.name, stack: r.stack, alive: r.alive, place: r.place, prize: r.prize })),
      eliminations: this.eliminations.map((e) => ({ ...e })),
    };
  }
}

export default { SNG_SCHEDULE, MTT_SCHEDULE, MTT_STRUCTURES, anteFor, buildBlindSchedule, lateGameProfile, payouts, mttPaidPlaces, mttPayouts, SitAndGo, Tournament, MttField };
