// bot.js — PKR AI opponent decisions (pure ES module, no DOM, deterministic
// with an injectable rng).
//
//   new Bot(personaOrName, seatName?, rngOrSeed?)
//   bot.decide(state, legal, ctx) -> {action, amount?}   ALWAYS legal
//   bot.chatLine(kind) -> string|null   kind: greet|win|lose|raise|bluff|goodhand|idle
//   bot.emote() -> emote id|null
//
// ctx = {handNo, street, bigBlind, heroName, rng, hole}
//   rng  : injectable rng () => [0,1) used for this decision (else bot.rng)
//   hole : the bot's own hole cards (2 hold'em / 4 omaha). getState() hides
//          non-hero hole cards, so the controller MUST pass them here (they are
//          in the `hole` event and in state.seats[botSeat].hole only when the
//          bot is the hero or has been revealed). Without them the bot falls
//          back to a blind persona-based policy (still legal).
//
// Strength: preflop = Chen-style score (hold'em) or Omaha points (pairs,
// suitedness, connectivity, high cards) mapped to the same scale; postflop =
// Monte-Carlo equity vs `nOpp` random hands (<= 150 runouts, score-only
// evaluator hot path, typically < 1 ms per decision).

import { mulberry32 } from './cards.js';
import { VARIANTS } from './variants.js';
import { scoreBest5, scoreOmahaBest, lowOmahaBest } from './evaluator.js';
import { CHAT_POOLS, getBotPersona } from './botData.js';

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const r2 = (x) => Math.round(x * 100 + (x >= 0 ? 1e-6 : -1e-6)) / 100;

/** Style modifiers: raiseBias (0..1), callAdj (preflop, chen units), callBonus (postflop equity), bluffMul, trap (slow-play prob), sizeMul. */
export const STYLE_MODS = {
  tag: { raiseBias: 0.85, callAdj: 0.0, callBonus: 0.0, bluffMul: 1.0, trap: 0.18, sizeMul: 1.0 },
  lag: { raiseBias: 0.92, callAdj: 1.0, callBonus: 0.05, bluffMul: 1.25, trap: 0.1, sizeMul: 1.05 },
  rock: { raiseBias: 0.55, callAdj: -0.5, callBonus: -0.02, bluffMul: 0.4, trap: 0.12, sizeMul: 0.85 },
  station: { raiseBias: 0.15, callAdj: 4.5, callBonus: 0.15, bluffMul: 0.2, trap: 0.05, sizeMul: 0.75 },
  maniac: { raiseBias: 0.95, callAdj: 1.5, callBonus: 0.06, bluffMul: 1.5, trap: 0.04, sizeMul: 1.2 },
  nit: { raiseBias: 0.45, callAdj: -0.8, callBonus: -0.03, bluffMul: 0.3, trap: 0.1, sizeMul: 0.8 },
  shark: { raiseBias: 0.88, callAdj: 0.2, callBonus: 0.0, bluffMul: 1.1, trap: 0.22, sizeMul: 1.0 },
  fish: { raiseBias: 0.4, callAdj: 2.0, callBonus: 0.1, bluffMul: 0.7, trap: 0.08, sizeMul: 0.8 },
  grinder: { raiseBias: 0.78, callAdj: 0.0, callBonus: 0.0, bluffMul: 0.9, trap: 0.16, sizeMul: 0.92 },
};

const STYLE_DEFAULTS = {
  tag: { agg: 0.65, tight: 0.64, bluff: 0.12 },
  lag: { agg: 0.8, tight: 0.4, bluff: 0.27 },
  rock: { agg: 0.3, tight: 0.86, bluff: 0.03 },
  station: { agg: 0.16, tight: 0.3, bluff: 0.02 },
  maniac: { agg: 0.9, tight: 0.14, bluff: 0.42 },
  nit: { agg: 0.24, tight: 0.92, bluff: 0.02 },
  shark: { agg: 0.75, tight: 0.55, bluff: 0.19 },
  fish: { agg: 0.27, tight: 0.38, bluff: 0.06 },
  grinder: { agg: 0.58, tight: 0.62, bluff: 0.1 },
};

/**
 * Difficulty presets for ctx.skill ('casual' | 'standard' | 'pro').
 * They stack on top of the persona knobs (agg/tight/bluff/style):
 *   casual   : looser preflop, calls too much, passive (few raises), rare bluffs,
 *              smaller bets, frequent random mistakes (loose calls, min-bets, flats).
 *   standard : the tuned default; ALL multipliers are 1 / 0 (identical behaviour).
 *   pro      : tighter preflop, disciplined calls, consistent value bets, fewer
 *              random mistakes, better sizing (less jitter), well-timed turn/river bluffs.
 */
export const SKILL_MODS = {
  casual: {
    preflopNeed: -0.9, callAdj: 2.2, callBonus: 0.1, raiseBiasMul: 0.45, bluffMul: 0.35, bluffRaiseMul: 0.5,
    stabMul: 0.7, sizeMul: 0.8, jitter: 0.12, vThreshAdj: -0.025, trapMul: 0.55, shoveMul: 0.6,
    timedHigh: 1, timedLow: 1, mistake: 0.16,
  },
  standard: {
    preflopNeed: 0, callAdj: 0, callBonus: 0, raiseBiasMul: 1, bluffMul: 1, bluffRaiseMul: 1,
    stabMul: 1, sizeMul: 1, jitter: 0.15, vThreshAdj: 0, trapMul: 1, shoveMul: 1,
    timedHigh: 1, timedLow: 1, mistake: 0,
  },
  pro: {
    preflopNeed: 0.9, callAdj: -0.7, callBonus: -0.025, raiseBiasMul: 1.08, bluffMul: 1.3, bluffRaiseMul: 1.25,
    stabMul: 1.15, sizeMul: 1.15, jitter: 0.05, vThreshAdj: 0.02, trapMul: 1.2, shoveMul: 1.1,
    timedHigh: 1.25, timedLow: 0.8, mistake: 0,
  },
};

export const SKILLS = ['casual', 'standard', 'pro'];

/**
 * Chen-style preflop score for two cards (roughly -1 .. 20).
 */
export function chenScore(a, b) {
  const ra = a >> 2;
  const rb = b >> 2;
  const hi = Math.max(ra, rb);
  const lo = Math.min(ra, rb);
  const cs = (r) => {
    if (r === 12) return 10;
    if (r === 11) return 8;
    if (r === 10) return 7;
    if (r === 9) return 6;
    if (r === 8) return 5;
    return (r + 2) / 2;
  };
  if (hi === lo) return Math.max(5, cs(hi) * 2);
  let score = cs(hi);
  if ((a & 3) === (b & 3)) score += 2; // suited
  const gap = hi - lo - 1;
  if (gap === 1) score -= 1;
  else if (gap === 2) score -= 2;
  else if (gap === 3) score -= 4;
  else if (gap >= 4) score -= 5;
  if (gap <= 1 && hi < 10) score += 1; // straight potential, both cards below Q
  return Math.ceil(score - 1e-9);
}

/** Omaha 4-card preflop strength mapped to the Chen-like scale (-1 .. 19). */
export function omahaPreflopScore(hole) {
  const HIGH = [0, 0, 0, 0, 0, 0.4, 0.8, 1.5, 2.5, 3.5, 5, 7, 11];
  const r = [hole[0] >> 2, hole[1] >> 2, hole[2] >> 2, hole[3] >> 2];
  const s = [hole[0] & 3, hole[1] & 3, hole[2] & 3, hole[3] & 3];
  let pts = 0;
  for (const x of r) pts += HIGH[x];
  const cnt = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const x of r) cnt[x]++;
  let pairs = 0;
  let trips = 0;
  let quads = 0;
  for (const c of cnt) {
    if (c === 2) pairs++;
    else if (c === 3) trips++;
    else if (c === 4) quads++;
  }
  if (quads) pts += 24;
  else if (trips) pts += 15;
  else if (pairs === 2) pts += 18;
  else if (pairs === 1) pts += 9;
  const scnt = [0, 0, 0, 0];
  for (const x of s) scnt[x]++;
  let maxS = 0;
  let twos = 0;
  let same4 = false;
  for (const c of scnt) {
    if (c > maxS) maxS = c;
    if (c === 2) twos++;
    if (c === 4) same4 = true;
  }
  if (same4) pts += 1;
  else if (maxS === 3) pts += 3;
  else if (twos === 2) pts += 14; // double suited
  else if (maxS === 2) pts += 6;
  let conn = 0;
  for (let i = 0; i < 4; i++) {
    for (let j = i + 1; j < 4; j++) {
      const gap = Math.abs(r[i] - r[j]);
      if (gap === 1) conn += 2;
      else if (gap === 2) conn += 1.5;
      else if (gap === 3) conn += 0.5;
    }
  }
  pts += conn;
  let distinct = 0;
  let minR = 99;
  let maxR = -1;
  for (const x of r) {
    if (cnt[x] === 1) {
      distinct++;
      if (x < minR) minR = x;
      if (x > maxR) maxR = x;
    }
  }
  if (distinct === 4) {
    const span = maxR - minR;
    if (span <= 4) pts += 4;
    else if (span <= 5) pts += 1.5;
  }
  if (r.includes(12)) {
    let lowCount = 0;
    for (const x of r) if (x >= 1 && x <= 4) lowCount++;
    if (lowCount >= 2) pts += 2;
  }
  const scaled = pts / 60 * 20 - 1;
  return scaled < -1 ? -1 : scaled > 19 ? 19 : scaled;
}

export class Bot {
  /**
   * @param {object|string} persona persona template (or a name from BOTS)
   * @param {string} [seatName] seat name in the table state (default persona.name)
   * @param {function|number|string} [rngOrSeed] rng () => [0,1) or a seed
   */
  constructor(persona, seatName, rngOrSeed) {
    let p = persona;
    if (typeof persona === 'string') {
      p = getBotPersona(persona);
      if (!p) throw new Error(`Unknown bot persona: ${persona}`);
    }
    if (!p || typeof p !== 'object') throw new Error('Bot requires a persona');
    this.persona = { ...p, ...(p.style ? {} : { style: 'tag' }) };
    if (!STYLE_MODS[this.persona.style]) this.persona.style = 'tag';
    this.seatName = seatName || p.name || 'Bot';
    if (typeof rngOrSeed === 'function') this.rng = rngOrSeed;
    else if (rngOrSeed !== undefined && rngOrSeed !== null) this.rng = mulberry32(rngOrSeed);
    else this.rng = Math.random;
    this._handNo = null;
    this._trap = false;
  }

  // ---------------------------------------------------------------- chat / emotes

  /**
   * A chat line for the given kind ('greet'|'win'|'lose'|'raise'|'bluff'|'goodhand'|'idle'),
   * or null when the bot stays quiet. Deterministic with the bot's rng.
   */
  chatLine(kind = 'idle') {
    const rng = this.rng;
    const pool = CHAT_POOLS[kind] || CHAT_POOLS.idle;
    if (kind === 'idle' && rng() < 0.55) return null;
    if (kind === 'lose' && rng() < 0.35) return null;
    if (kind === 'greet' && rng() < 0.3) return null;
    const lines = this.persona.chat;
    if (Array.isArray(lines) && lines.length && rng() < 0.45) {
      return lines[Math.floor(rng() * lines.length)];
    }
    return pool[Math.floor(rng() * pool.length)];
  }

  /** An emote id for the moment, or null. Deterministic with the bot's rng. */
  emote() {
    const rng = this.rng;
    if (rng() < 0.62) return null;
    const es = this.persona.emotes;
    if (!Array.isArray(es) || es.length === 0) return null;
    return es[Math.floor(rng() * es.length)];
  }

  // ---------------------------------------------------------------- decision

  /**
   * Decide an action. Always returns a legal {action, amount?} for `legal`.
   * Deterministic when ctx.rng (or constructor rng) is seeded.
   */
  decide(state, legal, ctx = {}) {
    if (!legal) legal = state ? state.legal : null;
    if (!state || !legal) return { action: 'fold' };
    const c = ctx || {};
    const rng = typeof c.rng === 'function' ? c.rng : this.rng;
    if (c.handNo !== undefined && c.handNo !== this._handNo) {
      this._handNo = c.handNo;
      this._trap = false;
    }
    const me = this._findMe(state);
    const myIdx = me ? me.index : state.actor;
    const hole = this._getHole(me, c);
    const variant = state.variant && VARIANTS[state.variant] ? state.variant : 'NLHE';
    const v = VARIANTS[variant];
    const street = c.street || state.street;
    const skill = c.skill === 'casual' || c.skill === 'pro' ? c.skill : 'standard';
    const sm = SKILL_MODS[skill];

    let choice;
    if (!hole || hole.length !== v.hole) {
      choice = this._blindChoice(state, legal, rng, me, sm);
    } else if (street === 'preflop') {
      const s = v.family === 'omaha' ? omahaPreflopScore(hole) : chenScore(hole[0], hole[1]);
      choice = this._preflopChoice(state, legal, rng, s, c, me, myIdx, sm);
    } else {
      choice = this._postflopChoice(state, legal, rng, c, hole, me, myIdx, variant, sm);
    }
    if (skill === 'casual') choice = this._casualMistake(choice, legal, rng, me);
    return this._finalize(choice, state, legal);
  }

  // ---------------------------------------------------------------- internals

  _findMe(state) {
    if (state.actor !== null && state.actor !== undefined && state.seats[state.actor]) {
      return state.seats[state.actor];
    }
    return state.seats.find((s) => s && !s.empty && (s.name === this.seatName || s.name === this.persona.name)) || null;
  }

  _getHole(me, ctx) {
    let h = null;
    if (Array.isArray(ctx.hole)) h = ctx.hole;
    else if (Array.isArray(ctx.cards)) h = ctx.cards;
    else if (me && Array.isArray(me.hole)) h = me.hole;
    if (!h) return null;
    for (let i = 0; i < h.length; i++) {
      if (!Number.isInteger(h[i]) || h[i] < 0 || h[i] > 51) return null;
    }
    return h;
  }

  _countOpp(state, myIdx) {
    let n = 0;
    for (const s of state.seats) {
      if (!s || s.index === myIdx) continue;
      if (s.status === 'active' || s.status === 'allin') n++;
    }
    return Math.max(1, n);
  }

  _knobs() {
    const p = this.persona;
    const sd = STYLE_DEFAULTS[p.style] || STYLE_DEFAULTS.tag;
    return {
      sp: STYLE_MODS[p.style] || STYLE_MODS.tag,
      agg: clamp01(p.agg !== undefined ? p.agg : sd.agg),
      tight: clamp01(p.tight !== undefined ? p.tight : sd.tight),
      bluff: clamp01(p.bluff !== undefined ? p.bluff : sd.bluff),
    };
  }

  _blindChoice(state, legal, rng, me, sm = SKILL_MODS.standard) {
    const { sp, agg } = this._knobs();
    if (legal.canCheck) {
      if (legal.canRaise && rng() < (0.18 + 0.4 * agg * sp.raiseBias) * sm.raiseBiasMul) {
        const r = this._makeRaise(state, legal, rng, { f: 0.6 * sm.sizeMul, kind: 'postflop' }, me);
        if (r) return r;
      }
      return { action: 'check' };
    }
    if (legal.canRaise && rng() < (0.1 + 0.22 * agg) * sm.raiseBiasMul) {
      const r = this._makeRaise(state, legal, rng, { f: 0.65 * sm.sizeMul, kind: 'postflop' }, me);
      if (r) return r;
    }
    const bb = (state.blinds && state.blinds.bb) || 1;
    if (legal.canCall && legal.callAmount <= bb * (2 + 2 * sm.callBonus)) return { action: 'call' };
    return { action: 'fold' };
  }

  /**
   * Random 'casual' errors, applied after the normal decision. Only called for
   * skill === 'casual' so the standard/pro rng streams are unaffected.
   */
  _casualMistake(choice, legal, rng, me) {
    const sm = SKILL_MODS.casual;
    if (rng() >= sm.mistake) return choice;
    const a = choice && choice.action;
    const stack = me ? me.stack : 0;
    const roll = rng();
    // loose call: calls when it should fold (calls too much), within a sane stack share
    if (a === 'fold' && legal.canCall && legal.callAmount <= Math.max(0.5, stack * 0.4) && roll < 0.72) {
      return { action: 'call' };
    }
    // careless min-bet / stab with a weak hand when checked to
    if (a === 'check' && legal.canRaise && roll < 0.5) {
      return { action: 'raise', amount: legal.minRaiseTo };
    }
    // passive: flats instead of raising, or checks back a strong hand
    if (a === 'raise' && roll < 0.62) {
      if (legal.canCheck) return { action: 'check' };
      if (legal.canCall) return { action: 'call' };
    }
    return choice;
  }

  // ---- preflop

  _preflopChoice(state, legal, rng, s, ctx, me, myIdx, sm = SKILL_MODS.standard) {
    const { sp, agg, tight, bluff } = this._knobs();
    const bb = (ctx && ctx.bigBlind) || (state.blinds && state.blinds.bb) || 1;
    const stack = me ? me.stack : 0;
    const nOpp = this._countOpp(state, myIdx);
    const callAdj = sp.callAdj + sm.callAdj;
    let need = 1.0 + 8.5 * tight + 0.3 * Math.max(0, nOpp - 1) + sm.preflopNeed;
    const stackBB = bb > 0 ? stack / bb : 99;
    if (stackBB < 8) need -= 1.5;
    else if (stackBB < 15) need -= 0.6;

    // ---- no bet to call: check or raise (BB option / walked pot)
    if (legal.canCheck) {
      if (legal.canRaise && s >= need + 1.0 && rng() < Math.min(1, (sp.raiseBias + 0.2) * sm.raiseBiasMul)) {
        const r = this._makeRaise(state, legal, rng, { f: (0.45 + 0.15 * agg) * sm.sizeMul, kind: 'preflop', shoveProb: 0.1 * sm.shoveMul }, me);
        if (r) return r;
      }
      if (legal.canRaise && s >= 1 && rng() < bluff * 0.4 * sp.bluffMul * sm.bluffMul) {
        const r = this._makeRaise(state, legal, rng, { f: 0.5 * sm.sizeMul, kind: 'preflop', shoveProb: 0.05 * sm.shoveMul }, me);
        if (r) return r;
      }
      return { action: 'check' };
    }

    if (legal.callAmount > 0) {
      const callBB = bb > 0 ? legal.callAmount / bb : 0;

      if (callBB > 1.05) {
        // facing a raise
        const raiseNeed = need + 3.5 - (agg - 0.5) * 2.0;
        if (legal.canRaise && (s >= raiseNeed || s >= need + 5) && rng() < Math.min(1, (0.55 + 0.4 * agg) * sm.raiseBiasMul)) {
          const r = this._makeRaise(state, legal, rng, { f: (0.75 + 0.15 * agg) * sm.sizeMul, kind: 'preflop3', shoveProb: (0.12 + 0.25 * agg) * sm.shoveMul }, me);
          if (r) return r;
        }
        let callNeed = need + 2.0 - callAdj;
        if (callBB >= 5) callNeed += Math.min(3, (callBB - 4) * 0.6);
        if (s < callNeed - 1.0 && legal.canRaise && callBB <= 3.5 && rng() < bluff * 0.22 * sp.bluffMul * sm.bluffMul) {
          const r = this._makeRaise(state, legal, rng, { f: 0.8 * sm.sizeMul, kind: 'preflop3', shoveProb: 0.08 * sm.shoveMul }, me);
          if (r) return r;
        }
        if (s >= callNeed) return { action: 'call' };
        return { action: 'fold' };
      }

      // only the blind to call: limp / complete / isolate
      let callNeed = need - 1.2 - callAdj;
      if (callBB <= 0.6) callNeed = need - 3.2 - callAdj; // completing the small blind
      if (legal.canRaise && s >= need && (s >= need + 3 || rng() < Math.min(1, (sp.raiseBias + 0.15) * sm.raiseBiasMul))) {
        const r = this._makeRaise(state, legal, rng, { f: (0.45 + 0.15 * agg) * sm.sizeMul, kind: 'preflop', shoveProb: 0.08 * sm.shoveMul }, me);
        if (r) return r;
      }
      if (legal.canRaise && s >= 1 && nOpp <= 3 && rng() < bluff * 0.4 * sp.bluffMul * sm.bluffMul) {
        const r = this._makeRaise(state, legal, rng, { f: 0.5 * sm.sizeMul, kind: 'preflop', shoveProb: 0.05 * sm.shoveMul }, me);
        if (r) return r;
      }
      if (s >= callNeed) return { action: 'call' };
      return { action: 'fold' };
    }

    return legal.canCheck ? { action: 'check' } : { action: 'fold' };
  }

  // ---- postflop

  _postflopChoice(state, legal, rng, ctx, hole, me, myIdx, variant, sm = SKILL_MODS.standard) {
    const { sp, agg, tight, bluff } = this._knobs();
    const street = (ctx && ctx.street) || state.street;
    const nOpp = this._countOpp(state, myIdx);
    const eq = this._estimateEquity(state, hole, nOpp, rng, variant);
    const pot = state.pot || 0;
    const fair = 1 / (nOpp + 1);
    const vThresh = fair * 0.9 + 0.16 + 0.14 * (tight - 0.5) + sm.vThreshAdj;
    const raiseThresh = vThresh + 0.07;
    const stack = me ? me.stack : 0;
    const callBonus = sp.callBonus + sm.callBonus;
    const timed = (street === 'turn' || street === 'river') ? sm.timedHigh : sm.timedLow;

    const sizeFrac = (mul) => {
      let f = (0.45 + 0.35 * agg * sp.sizeMul) * sm.sizeMul + rng() * sm.jitter;
      if (street === 'river') f *= 1.05;
      if (mul) f *= mul;
      return Math.max(0.33, Math.min(1.3, f));
    };

    if (legal.callAmount > 0) {
      const potOdds = legal.callAmount / (pot + legal.callAmount);
      const bigCall = legal.callAmount > stack * 0.6;

      if (legal.canRaise) {
        // check-raise with a trapped strong hand
        if (this._trap && eq >= vThresh && rng() < 0.85) {
          this._trap = false;
          const r = this._makeRaise(state, legal, rng, { f: sizeFrac(1.05), kind: 'postflop', shoveProb: (0.3 + 0.4 * agg) * sm.shoveMul }, me);
          if (r) return r;
        }
        // value raise
        if (eq >= raiseThresh && rng() < Math.min(1, (sp.raiseBias + 0.12) * sm.raiseBiasMul)) {
          const r = this._makeRaise(state, legal, rng, { f: sizeFrac(1), kind: 'postflop', shoveProb: (0.25 + 0.45 * agg) * sm.shoveMul }, me);
          if (r) return r;
        }
        // bluff raise
        if (eq < potOdds && nOpp <= 2 && rng() < bluff * 0.13 * sp.bluffMul * sm.bluffMul * sm.bluffRaiseMul * (street === 'river' ? 0.5 : 1)) {
          const r = this._makeRaise(state, legal, rng, { f: 0.8 * sm.sizeMul, kind: 'postflop', shoveProb: 0.1 * sm.shoveMul }, me);
          if (r) return r;
        }
      }

      const implied = street === 'flop' ? 0.03 : street === 'turn' ? 0.015 : 0;
      const needEq = potOdds - callBonus - implied + (bigCall ? 0.03 : 0);
      if (eq >= needEq) return { action: 'call' };
      if (bigCall && eq >= potOdds - callBonus * 0.5) return { action: 'call' };
      return { action: 'fold' };
    }

    // can check
    if (legal.canRaise) {
      if (eq >= vThresh) {
        // slow-play / trap a monster sometimes (then check-raise next time)
        if (eq > 0.78 && nOpp <= 2 && street !== 'river' && rng() < sp.trap * sm.trapMul) {
          this._trap = true;
          return { action: 'check' };
        }
        if (rng() < Math.min(1, (sp.raiseBias + 0.15) * sm.raiseBiasMul)) {
          const r = this._makeRaise(state, legal, rng, { f: sizeFrac(1), kind: 'postflop', shoveProb: (0.2 + 0.4 * agg) * sm.shoveMul }, me);
          if (r) return r;
        }
        return { action: 'check' };
      }
      // stab with medium equity
      if (eq >= fair * 0.75 && rng() < 0.22 * agg * sp.sizeMul * sm.stabMul) {
        const r = this._makeRaise(state, legal, rng, { f: sizeFrac(0.85), kind: 'postflop', shoveProb: 0.05 * sm.shoveMul }, me);
        if (r) return r;
      }
      // pure bluff (pro: more on turn/river, fewer on the flop)
      const bluffChance = bluff * 0.42 * sp.bluffMul * (nOpp <= 2 ? 1 : 0.5) * (street === 'river' ? 1.15 : 1) * sm.bluffMul * timed;
      if (rng() < bluffChance) {
        const r = this._makeRaise(state, legal, rng, { f: (0.55 + rng() * 0.15) * sm.sizeMul, kind: 'postflop', shoveProb: 0.08 * sm.shoveMul }, me);
        if (r) return r;
      }
    }
    return { action: 'check' };
  }

  // ---- sizing

  _makeRaise(state, legal, rng, opts, me) {
    if (!legal || !legal.canRaise) return null;
    const curBet = state.currentBet || 0;
    if (legal.raiseUnit) {
      const unit = legal.raiseUnit;
      const steps = Math.max(1, Math.round((legal.maxRaiseTo - curBet) / unit));
      const k = Math.max(1, Math.min(steps, opts.limitSteps || 1));
      return { action: 'raise', amount: r2(curBet + k * unit) };
    }
    const f = opts.f !== undefined ? opts.f : 0.6;
    const callAmount = legal.callAmount || 0;
    const potAfterCall = (state.pot || 0) + callAmount;
    const stackTotal = me ? r2(me.stack + me.bet) : legal.maxRaiseTo;
    const shoveProb = opts.shoveProb !== undefined ? opts.shoveProb : 0.25;

    if (opts.shove) return { action: 'raise', amount: legal.maxRaiseTo };

    let target;
    if (opts.kind === 'preflop' || opts.kind === 'preflop3') {
      target = curBet + callAmount + potAfterCall * f;
    } else if (curBet <= 0) {
      target = potAfterCall * f;
    } else {
      target = curBet + potAfterCall * f;
    }
    // shove when the stack is short relative to the pot
    if (Math.abs(legal.maxRaiseTo - stackTotal) < 0.011 && stackTotal <= potAfterCall * 2.5 && rng() < shoveProb) {
      target = legal.maxRaiseTo;
    }
    target = r2(target);
    if (target >= legal.maxRaiseTo) target = legal.maxRaiseTo;
    if (target < legal.minRaiseTo) target = legal.minRaiseTo;
    if (target > legal.maxRaiseTo) target = legal.maxRaiseTo;
    if (target <= curBet) target = legal.minRaiseTo;
    return { action: 'raise', amount: target };
  }

  _finalize(choice, state, legal) {
    let out = choice;
    const curBet = state.currentBet || 0;
    if (!out || typeof out.action !== 'string') out = { action: legal.canCheck ? 'check' : 'fold' };
    if (out.action === 'raise' && !legal.canRaise) out = { action: legal.canCheck ? 'check' : 'fold' };
    if (out.action === 'check' && !legal.canCheck) out = legal.canCall ? { action: 'call' } : { action: 'fold' };
    if (out.action === 'call' && !legal.canCall) out = legal.canCheck ? { action: 'check' } : { action: 'fold' };

    if (out.action === 'raise') {
      let amt = Number(out.amount);
      if (!Number.isFinite(amt)) amt = legal.minRaiseTo;
      if (legal.raiseUnit) {
        const unit = legal.raiseUnit;
        const steps = Math.max(1, Math.round((legal.maxRaiseTo - curBet) / unit));
        let k = Math.round((amt - curBet) / unit);
        if (!Number.isFinite(k) || k < 1) k = 1;
        if (k > steps) k = steps;
        return { action: 'raise', amount: r2(curBet + k * unit) };
      }
      amt = r2(amt);
      if (amt < legal.minRaiseTo) amt = legal.minRaiseTo;
      if (amt > legal.maxRaiseTo) amt = legal.maxRaiseTo;
      return { action: 'raise', amount: amt };
    }
    if (out.action !== 'call' && out.action !== 'fold' && out.action !== 'check') {
      out = { action: legal.canCheck ? 'check' : 'fold' };
    }
    if (!legal.actions.includes(out.action)) {
      if (legal.canCheck) return { action: 'check' };
      if (legal.canCall && out.action !== 'fold') return { action: 'call' };
      return { action: 'fold' };
    }
    return { action: out.action };
  }

  // ---- equity

  /**
   * Quick Monte-Carlo equity vs nOpp random hands (score-only evaluator).
   * Hold'em: up to 150 runouts; Omaha: up to 80. Hi/Lo counts hi + lo shares.
   */
  _estimateEquity(state, hole, nOpp, rng, variant) {
    const v = VARIANTS[variant] || VARIANTS.NLHE;
    const omaha = v.family === 'omaha';
    const hiLo = !!v.hiLo;
    const holeCount = omaha ? 4 : 2;
    const board = state.board || [];
    const needBoard = Math.max(0, 5 - board.length);
    if (hole.length !== holeCount) return 0.5;

    const used = new Uint8Array(52);
    for (const c of hole) used[c] = 1;
    for (const c of board) used[c] = 1;
    const remaining = [];
    for (let c = 0; c < 52; c++) if (!used[c]) remaining.push(c);
    const need = nOpp * holeCount + needBoard;
    if (remaining.length < need) return 0.5;

    const target = omaha ? (hiLo ? 90 : 130) : 260;
    const samples = Math.max(16, Math.min(omaha ? 80 : 150, Math.floor(target / (nOpp + 1))));
    const pool = remaining.slice();
    const n = pool.length;
    let shareSum = 0;

    const fullBoard = [0, 0, 0, 0, 0];
    for (let i = 0; i < board.length; i++) fullBoard[i] = board[i];
    const seven = [0, 0, 0, 0, 0, 0, 0];
    const oppHi = new Int32Array(16);
    const oppLo = new Int32Array(16);
    const oppHole = [0, 0, 0, 0];

    for (let it = 0; it < samples; it++) {
      for (let k = 0; k < need; k++) {
        const j = k + Math.floor(rng() * (n - k));
        const tmp = pool[k];
        pool[k] = pool[j];
        pool[j] = tmp;
      }
      const oppStart = nOpp * holeCount;
      for (let k = 0; k < needBoard; k++) fullBoard[board.length + k] = pool[oppStart + k];

      if (!omaha) {
        seven[0] = hole[0];
        seven[1] = hole[1];
        seven[2] = fullBoard[0];
        seven[3] = fullBoard[1];
        seven[4] = fullBoard[2];
        seven[5] = fullBoard[3];
        seven[6] = fullBoard[4];
        const hero = scoreBest5(seven);
        let ties = 0;
        let lost = false;
        for (let o = 0; o < nOpp; o++) {
          seven[0] = pool[o * 2];
          seven[1] = pool[o * 2 + 1];
          const sc = scoreBest5(seven);
          if (sc > hero) {
            lost = true;
            break;
          }
          if (sc === hero) ties++;
        }
        if (!lost) shareSum += 1 / (ties + 1);
      } else {
        const heroHi = scoreOmahaBest(hole, fullBoard);
        const heroLo = hiLo ? lowOmahaBest(hole, fullBoard) : -1;
        for (let o = 0; o < nOpp; o++) {
          oppHole[0] = pool[o * 4];
          oppHole[1] = pool[o * 4 + 1];
          oppHole[2] = pool[o * 4 + 2];
          oppHole[3] = pool[o * 4 + 3];
          oppHi[o] = scoreOmahaBest(oppHole, fullBoard);
          oppLo[o] = hiLo ? lowOmahaBest(oppHole, fullBoard) : -1;
        }
        let hiTies = 0;
        let hiLost = false;
        for (let o = 0; o < nOpp; o++) {
          if (oppHi[o] > heroHi) {
            hiLost = true;
            break;
          }
          if (oppHi[o] === heroHi) hiTies++;
        }
        const hiShare = hiLost ? 0 : 1 / (hiTies + 1);
        let total = hiShare;
        if (hiLo) {
          let anyLo = heroLo >= 0;
          for (let o = 0; o < nOpp; o++) {
            if (oppLo[o] >= 0) {
              anyLo = true;
              break;
            }
          }
          let loShare = 0;
          if (anyLo && heroLo >= 0) {
            let loTies = 0;
            let loLost = false;
            for (let o = 0; o < nOpp; o++) {
              if (oppLo[o] < 0) continue;
              if (oppLo[o] > heroLo) {
                loLost = true;
                break;
              }
              if (oppLo[o] === heroLo) loTies++;
            }
            if (!loLost) loShare = 1 / (loTies + 1);
          }
          total = anyLo ? (hiShare + loShare) / 2 : hiShare;
        }
        shareSum += total;
      }
    }
    return shareSum / samples;
  }
}

export default Bot;
