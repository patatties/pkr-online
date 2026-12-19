// PKR — hero hand strength label + Monte-Carlo win% (uses engine/evaluator.js when available).
import { RANKS, rankOf, suitOf } from './widgets.js';

let ev = null;
let evTried = false;

export async function loadEvaluator() {
  if (evTried) return ev;
  evTried = true;
  try {
    const m = await import('../engine/evaluator.js');
    if (m && typeof m.evaluateHoldem === 'function') ev = m;
  } catch (e) { ev = null; }
  return ev;
}
export function evaluatorReady() { return !!ev; }

const NAMES = ['Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Jack', 'Queen', 'King', 'Ace'];
const PLURAL = ['Twos', 'Threes', 'Fours', 'Fives', 'Sixes', 'Sevens', 'Eights', 'Nines', 'Tens', 'Jacks', 'Queens', 'Kings', 'Aces'];

function fullDeck() {
  const d = [];
  for (let c = 0; c < 52; c++) d.push(c);
  return d;
}

function remainingDeck(known) {
  const used = new Set(known);
  return fullDeck().filter((c) => !used.has(c));
}

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

function holeCount(variant) { return (variant === 'PLO' || variant === 'PLO8' || variant === 'FLO') ? 4 : 2; }

/** Human hand-strength label for the hero (no equity). */
export function handLabel(variant, hole, board) {
  const hc = holeCount(variant);
  if (!hole || hole.length < hc) return '';
  const b = board || [];
  if (b.length < 3) {
    // preflop
    if (hc === 2) {
      const r1 = rankOf(hole[0]), r2 = rankOf(hole[1]);
      if (r1 === r2) return `Pair of ${PLURAL[r1]}`;
      const hi = Math.max(r1, r2), lo = Math.min(r1, r2);
      const suited = suitOf(hole[0]) === suitOf(hole[1]);
      return `${NAMES[hi]} ${NAMES[lo]} ${suited ? 'suited' : 'offsuit'}`;
    }
    // omaha preflop
    const rs = hole.map(rankOf).sort((a, b2) => b2 - a);
    const counts = {};
    rs.forEach((r) => { counts[r] = (counts[r] || 0) + 1; });
    const pairs = Object.keys(counts).filter((k) => counts[k] >= 2).map(Number).sort((a, b2) => b2 - a);
    if (pairs.length >= 2) return `Two Pair, ${PLURAL[pairs[0]]} and ${PLURAL[pairs[1]]}`;
    if (pairs.length === 1) return `Pair of ${PLURAL[pairs[0]]}`;
    return `High Card ${NAMES[rs[0]]}`;
  }
  if (!ev) return '';
  try {
    if (variant === 'PLO8') {
      const r = ev.evaluateOmahaHiLo(hole, b);
      if (!r) return '';
      const hi = r.hi ? r.hi.name : '';
      const lo = r.lo ? r.lo.name : 'No low';
      return r.lo ? `${hi} / ${lo}` : hi;
    }
    if (hc === 4) { const r = ev.evaluateOmaha(hole, b); return r ? r.name : ''; }
    const r = ev.evaluateHoldem(hole, b);
    return r ? r.name : '';
  } catch (e) { return ''; }
}

function scoreOf(variant, hole, board) {
  if (!ev) return null;
  try {
    if (variant === 'PLO8') {
      const r = ev.evaluateOmahaHiLo(hole, board);
      if (!r) return null;
      return { hi: r.hi ? r.hi.score : -1, lo: r.lo ? r.lo.score : null };
    }
    if (holeCount(variant) === 4) { const r = ev.evaluateOmaha(hole, board); return r ? { hi: r.score, lo: null } : null; }
    const r = ev.evaluateHoldem(hole, board);
    return r ? { hi: r.score, lo: null } : null;
  } catch (e) { return null; }
}

function cmpScore(a, b) {
  if (a.hi !== b.hi) return a.hi - b.hi;
  if (a.lo != null && b.lo != null && a.lo !== b.lo) return a.lo > b.lo ? 1 : -1; // lower low score is better (A-5 low) — evaluator low scores should be ascending
  if ((a.lo != null) !== (b.lo != null)) return a.lo != null ? 1 : -1;
  return 0;
}

/**
 * Monte-Carlo equity for the hero vs `opponents` random hands. Returns win % (0..100) or null.
 * Only call when the evaluator is loaded.
 */
export function equity(variant, hole, board, opponents, iterations = 140) {
  if (!ev || !hole || hole.length < holeCount(variant)) return null;
  const b = board || [];
  if (b.length >= 5) return null;
  const hc = holeCount(variant);
  const opp = Math.max(1, Math.min(5, opponents || 1));
  const known = hole.concat(b);
  const deck = remainingDeck(known);
  // each iteration: opp*hc hole cards + (5 - b.length) board cards
  const need = opp * hc + (5 - b.length);
  if (deck.length < need) return null;
  let win = 0, tie = 0;
  for (let it = 0; it < iterations; it++) {
    // partial Fisher-Yates: first `need` entries are the drawn cards
    for (let i = 0; i < need; i++) {
      const j = i + Math.floor(Math.random() * (deck.length - i));
      const t = deck[i]; deck[i] = deck[j]; deck[j] = t;
    }
    const fullBoard = b.concat(deck.slice(opp * hc, opp * hc + (5 - b.length)));
    const heroScore = scoreOf(variant, hole, fullBoard);
    if (!heroScore) return null;
    let better = 0, same = 0;
    for (let o = 0; o < opp; o++) {
      const oh = deck.slice(o * hc, o * hc + hc);
      const os = scoreOf(variant, oh, fullBoard);
      if (!os) continue;
      const c = cmpScore(heroScore, os);
      if (c > 0) better++; else if (c === 0) same++;
    }
    if (better === opp) win++; else if (better + same === opp) tie++;
  }
  return Math.round(((win + 0.5 * tie) / iterations) * 100);
}

export function heroStrength(variant, hole, board, opponents, wantOdds) {
  const hc = holeCount(variant);
  const out = { name: '', winPct: null };
  if (!hole || hole.length < hc) return out;
  out.name = handLabel(variant, hole, board || []);
  if (wantOdds && ev && (board || []).length < 5) {
    const eq = equity(variant, hole, board || [], opponents);
    if (eq != null) out.winPct = eq;
  }
  return out;
}
