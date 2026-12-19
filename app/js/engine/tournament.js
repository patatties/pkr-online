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
   * @param {number} [opts.levelSecs=300]
   * @param {Array}  [opts.blindSchedule=MTT_SCHEDULE]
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

  /** {level, sb, bb, ante, nextInSecs} for elapsed tournament time. */
  currentLevel(elapsedSecs) {
    const t = Math.max(0, Number(elapsedSecs) || 0);
    const idx = Math.min(this.blindSchedule.length - 1, Math.floor(t / this.levelSecs));
    const lv = this.blindSchedule[idx];
    const last = idx >= this.blindSchedule.length - 1;
    const nextInSecs = last ? 0 : Math.max(0, Math.ceil((idx + 1) * this.levelSecs - t));
    return { level: lv.level ?? idx + 1, sb: lv.sb, bb: lv.bb, ante: lv.ante || 0, nextInSecs };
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

export default { SNG_SCHEDULE, MTT_SCHEDULE, payouts, mttPaidPlaces, mttPayouts, SitAndGo, Tournament };
