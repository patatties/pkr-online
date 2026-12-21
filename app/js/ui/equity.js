// PKR — public win percentages for revealed hands (G12: all-in equity for every hand that is face-up).
//
// Pure ES module (no DOM): the session computes the numbers when the cards go public and the HUD shows
// them next to the hands; the same module is unit-tested in Node.
//
// Method: exact enumeration over every remaining board run-out when that space is small enough
// (flop: C(45,2) = 990 boards, turn: 44, river: 1); otherwise a bounded, SEEDED Monte-Carlo that
// only depends on the public cards (the visible hands + the board), never on hidden/folded cards.
// "win" = outright win (like the original video: 18% / 74% with 8% split shown separately);
// "equity" = win + a fair share of the split pots.
import { evaluateHoldem, evaluateOmaha, evaluateOmahaHiLo } from '../engine/evaluator.js';

const HOLE4 = /^(PLO|FLO)/i;
const LO8 = /^(PLO8|O8|OH8)/i;

function rand32(seed) {
  let a = (Number(seed) || 1) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function holeCount(variant) { return HOLE4.test(String(variant || '')) ? 4 : 2; }

/** Evaluate one hand on a complete 5-card board → comparable { hi, lo } scores (lo only for hi/lo). */
function scoreHand(variant, hole, board5) {
  try {
    if (LO8.test(variant)) {
      const r = evaluateOmahaHiLo(hole, board5);
      return { hi: r && r.hi ? r.hi.score : -1, lo: r && r.lo ? r.lo.score : null };
    }
    if (HOLE4.test(variant)) {
      const r = evaluateOmaha(hole, board5);
      return r ? { hi: r.score, lo: null } : null;
    }
    const r = evaluateHoldem(hole, board5);
    return r ? { hi: r.score, lo: null } : null;
  } catch (e) { return null; }
}

function comb(n, k) {
  if (k < 0 || k > n) return 0;
  k = Math.min(k, n - k);
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return r;
}

/** Iterate every k-combination of `arr` (indices); cb(combo) may return true to stop. */
function eachCombo(arr, k, cb) {
  const n = arr.length;
  if (k === 0) { cb([]); return; }
  if (k > n) return;
  const idx = new Array(k);
  for (let i = 0; i < k; i++) idx[i] = i;
  for (;;) {
    const c = new Array(k);
    for (let i = 0; i < k; i++) c[i] = arr[idx[i]];
    if (cb(c) === true) return;
    let i = k - 1;
    while (i >= 0 && idx[i] === n - k + i) i--;
    if (i < 0) return;
    idx[i] += 1;
    for (let j = i + 1; j < k; j++) idx[j] = idx[j - 1] + 1;
  }
}

/**
 * @param {object} o
 * @param {string} [o.variant='NLHE']
 * @param {Array<{seat:number, cards:number[]}>} o.hands  revealed hands only (public cards!)
 * @param {number[]} [o.board=[]]  board cards already dealt (0..5)
 * @param {number} [o.exactLimit=20000]  exact enumeration while C(remaining, need) <= this
 * @param {number} [o.iterations=8000]   Monte-Carlo run-outs otherwise
 * @param {number} [o.seed=7]            deterministic MC seed
 * @returns {{hand:Array<{seat:number,cards:number[],winPct:number,tiePct:number,equityPct:number}>, exact:boolean, runouts:number, need:number}|null}
 */
export function publicEquity({ variant = 'NLHE', hands = [], board = [], exactLimit = 20000, iterations = 8000, seed = 7 } = {}) {
  const hc = holeCount(variant);
  const list = (hands || []).filter((h) => h && Array.isArray(h.cards) && h.cards.length >= hc).map((h) => ({ seat: Number(h.seat), cards: h.cards.slice(0, hc) }));
  if (list.length < 2) return null;
  const b = (board || []).slice(0, 5);
  const need = Math.max(0, 5 - b.length);
  const used = new Set([...b]);
  for (const h of list) for (const c of h.cards) used.add(c);
  const deck = [];
  for (let c = 0; c < 52; c++) if (!used.has(c)) deck.push(c);
  const space = comb(deck.length, need);
  if (space <= 0) return null;
  const exact = space <= Math.max(1, exactLimit);
  const n = list.length;
  const win = new Array(n).fill(0);
  const tie = new Array(n).fill(0);
  const share = new Array(n).fill(0);      // tie equity share (sum of 1/k[a])

  const settle = (board5) => {
    const sc = list.map((h) => scoreHand(variant, h.cards, board5));
    // hi pot (and, for hi/lo variants, a separate low pot)
    let bestHi = -Infinity;
    for (let i = 0; i < n; i++) if (sc[i] && sc[i].hi > bestHi) bestHi = sc[i].hi;
    const hiWin = [];
    for (let i = 0; i < n; i++) if (sc[i] && sc[i].hi === bestHi) hiWin.push(i);
    let loWin = [];
    let hasLo = false;
    if (LO8.test(variant)) {
      // lowScore5 packs the lowest cards in the highest nibbles → the BIGGER score is the better low
      let bestLo = -Infinity;
      for (let i = 0; i < n; i++) if (sc[i] && sc[i].lo != null && sc[i].lo > bestLo) bestLo = sc[i].lo;
      if (bestLo > -Infinity) { hasLo = true; for (let i = 0; i < n; i++) if (sc[i] && sc[i].lo === bestLo) loWin.push(i); }
    }
    if (!hasLo) {
      // single pot
      if (hiWin.length === 1) { win[hiWin[0]] += 1; return; }
      for (const i of hiWin) { tie[i] += 1; share[i] += 1 / hiWin.length; }
      return;
    }
    // hi/lo: outright win only when one player takes both halves
    const hiShare = new Array(n).fill(0);
    const loShare = new Array(n).fill(0);
    for (const i of hiWin) hiShare[i] += 0.5 / hiWin.length;
    for (const i of loWin) loShare[i] += 0.5 / loWin.length;
    let sole = -1, count = 0;
    for (let i = 0; i < n; i++) if (hiShare[i] + loShare[i] > 1e-9) { count += 1; sole = i; }
    if (count === 1 && hiShare[sole] === 0.5 && loShare[sole] === 0.5 && hiWin.length === 1 && loWin.length === 1) { win[sole] += 1; return; }
    for (let i = 0; i < n; i++) {
      const eq = hiShare[i] + loShare[i];
      if (eq > 1e-9) { tie[i] += 1; share[i] += eq; }
    }
  };

  let total = 0;
  if (exact) {
    eachCombo(deck, need, (c) => { settle(b.concat(c)); total += 1; });
  } else {
    const rnd = rand32(seed);
    const d = deck.slice();
    const take = need;
    for (let it = 0; it < iterations; it++) {
      for (let i = 0; i < take; i++) {
        const j = i + Math.floor(rnd() * (d.length - i));
        const t = d[i]; d[i] = d[j]; d[j] = t;
      }
      settle(b.concat(d.slice(0, take)));
      total += 1;
    }
  }
  const pct = (x) => Math.round((x / total) * 1000) / 10;
  return {
    exact, runouts: total, need,
    hands: list.map((h, i) => ({ seat: h.seat, cards: h.cards.slice(), winPct: pct(win[i]), tiePct: pct(tie[i]), equityPct: pct(win[i] + share[i]) })),
  };
}

export default { publicEquity };
