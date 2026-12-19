// evaluator.js — poker hand evaluation (pure ES module, no DOM).
//
// Hand categories (cat): 8 straight flush (incl. royal) ... 0 high card.
// Low hands (Omaha Hi/Lo, 8-or-better, A-5) use cat 9 so their scores are
// comparable among themselves via compare() but never collide with hi hands.
//
// score  = (cat << 20) | t0<<16 | t1<<12 | t2<<8 | t3<<4 | t4   (nibbles = ranks 0..12)
// Higher score = better hand. compare(a, b) > 0 means a beats b.
//
// evaluate5(cards[5])            -> {score, cat, name, rankName, tiebreak}
// evaluateHoldem(hole[2], board) -> {score, cat, name, rankName, tiebreak, cards:[5] used}
// evaluateOmaha(hole[4], board)  -> same shape; exactly 2 hole + 3 board
// evaluateOmahaHiLo(hole[4], board[3..5]) -> {hi, lo}  (lo = null when no 8-low qualifies)
// rankName(cards5)               -> human string
// compare(a, b)                  -> >0 / 0 / <0

import { RANKS } from './cards.js';

const SINGULAR = ['Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Jack', 'Queen', 'King', 'Ace'];
const PLURAL = ['Twos', 'Threes', 'Fours', 'Fives', 'Sixes', 'Sevens', 'Eights', 'Nines', 'Tens', 'Jacks', 'Queens', 'Kings', 'Aces'];

export const CAT_NAMES = [
  'High Card', 'One Pair', 'Two Pair', 'Three of a Kind', 'Straight',
  'Flush', 'Full House', 'Four of a Kind', 'Straight Flush', 'Low',
];

/**
 * Hot-path 5-card scorer. Allocation free. Returns packed int score.
 * Cards are ints rank*4+suit; duplicates are the caller's bug (never happens
 * with real decks).
 */
export function score5(a, b, c, d, e) {
  let r0 = a >> 2;
  let r1 = b >> 2;
  let r2 = c >> 2;
  let r3 = d >> 2;
  let r4 = e >> 2;
  const s0 = a & 3;
  const flush = ((b & 3) === s0) && ((c & 3) === s0) && ((d & 3) === s0) && ((e & 3) === s0);

  // Sorting network for 5 elements, descending:
  // (0,1) (3,4) (2,4) (2,3) (1,4) (0,3) (0,2) (1,3) (1,2)
  let t;
  if (r0 < r1) { t = r0; r0 = r1; r1 = t; }
  if (r3 < r4) { t = r3; r3 = r4; r4 = t; }
  if (r2 < r4) { t = r2; r2 = r4; r4 = t; }
  if (r2 < r3) { t = r2; r2 = r3; r3 = t; }
  if (r1 < r4) { t = r1; r1 = r4; r4 = t; }
  if (r0 < r3) { t = r0; r0 = r3; r3 = t; }
  if (r0 < r2) { t = r0; r0 = r2; r2 = t; }
  if (r1 < r3) { t = r1; r1 = r3; r3 = t; }
  if (r1 < r2) { t = r1; r1 = r2; r2 = t; }
  // invariant now: r0 >= r1 >= r2 >= r3 >= r4

  let straightHigh = -1;
  if (r0 > r1 && r1 > r2 && r2 > r3 && r3 > r4) {
    if (r0 - r4 === 4) straightHigh = r0;
    else if (r0 === 12 && r1 === 3 && r2 === 2 && r3 === 1 && r4 === 0) straightHigh = 3; // A-5 wheel, 5-high
  }

  if (flush) {
    if (straightHigh >= 0) return (8 << 20) | (straightHigh << 16);
    return (5 << 20) | (r0 << 16) | (r1 << 12) | (r2 << 8) | (r3 << 4) | r4;
  }
  if (straightHigh >= 0) return (4 << 20) | (straightHigh << 16);

  // Four of a kind
  if (r0 === r3) return (7 << 20) | (r0 << 16) | (r4 << 12);
  if (r1 === r4) return (7 << 20) | (r1 << 16) | (r0 << 12);

  // Full house
  if (r0 === r2 && r3 === r4) return (6 << 20) | (r0 << 16) | (r3 << 12);
  if (r0 === r1 && r2 === r4) return (6 << 20) | (r2 << 16) | (r0 << 12);

  // Three of a kind
  if (r0 === r2) return (3 << 20) | (r0 << 16) | (r3 << 12) | (r4 << 8);
  if (r1 === r3) return (3 << 20) | (r1 << 16) | (r0 << 12) | (r4 << 8);
  if (r2 === r4) return (3 << 20) | (r2 << 16) | (r0 << 12) | (r1 << 8);

  // Two pair
  if (r0 === r1 && r2 === r3) return (2 << 20) | (r0 << 16) | (r2 << 12) | (r4 << 8);
  if (r0 === r1 && r3 === r4) return (2 << 20) | (r0 << 16) | (r3 << 12) | (r2 << 8);
  if (r1 === r2 && r3 === r4) return (2 << 20) | (r1 << 16) | (r3 << 12) | (r0 << 8);

  // One pair
  if (r0 === r1) return (1 << 20) | (r0 << 16) | (r2 << 12) | (r3 << 8) | (r4 << 4);
  if (r1 === r2) return (1 << 20) | (r1 << 16) | (r0 << 12) | (r3 << 8) | (r4 << 4);
  if (r2 === r3) return (1 << 20) | (r2 << 16) | (r0 << 12) | (r1 << 8) | (r4 << 4);
  if (r3 === r4) return (1 << 20) | (r3 << 16) | (r0 << 12) | (r1 << 8) | (r2 << 4);

  // High card
  return (r0 << 16) | (r1 << 12) | (r2 << 8) | (r3 << 4) | r4;
}

/**
 * 5-card 8-or-better low (A-5, ace low, straights/flushes ignored).
 * Returns packed score (cat 9) or -1 when the hand does not qualify.
 */
export function lowScore5(a, b, c, d, e) {
  let mask = 0;
  let r = a >> 2;
  if (r <= 6) mask |= 1 << r; else if (r === 12) mask |= 128; else return -1;
  r = b >> 2;
  if (r <= 6) mask |= 1 << r; else if (r === 12) mask |= 128; else return -1;
  r = c >> 2;
  if (r <= 6) mask |= 1 << r; else if (r === 12) mask |= 128; else return -1;
  r = d >> 2;
  if (r <= 6) mask |= 1 << r; else if (r === 12) mask |= 128; else return -1;
  r = e >> 2;
  if (r <= 6) mask |= 1 << r; else if (r === 12) mask |= 128; else return -1;
  // need 5 distinct ranks
  let m = mask;
  let count = 0;
  while (m) { m &= m - 1; count++; }
  if (count !== 5) return -1;
  // extract values high->low; bit (v-2) = value v (2..8), bit 7 = value 1 (ace low)
  let score = 9 << 20;
  let shift = 16;
  for (let v = 8; v >= 1; v--) {
    const bit = v === 1 ? 128 : (1 << (v - 2));
    if (mask & bit) {
      score |= (8 - v) << shift;
      shift -= 4;
    }
  }
  return score;
}

function lowNameFromScore(score) {
  const vals = [];
  for (let i = 0; i < 5; i++) {
    const tb = (score >> (16 - i * 4)) & 15;
    const v = 8 - tb;
    vals.push(v === 1 ? 'A' : String(v));
  }
  return `${vals.join('-')} low`;
}

/** Decode a packed score into {score, cat, name, rankName, tiebreak}. */
export function decodeScore(score) {
  const cat = score >>> 20;
  const n0 = (score >>> 16) & 15;
  const n1 = (score >>> 12) & 15;
  const n2 = (score >>> 8) & 15;
  const n3 = (score >>> 4) & 15;
  const n4 = score & 15;
  let tiebreak;
  let name;
  switch (cat) {
    case 8:
      tiebreak = [n0];
      if (n0 === 12) name = 'Royal Flush';
      else if (n0 === 3) name = 'Straight Flush, Five high';
      else name = `Straight Flush, ${SINGULAR[n0 - 4]} to ${SINGULAR[n0]}`;
      break;
    case 7:
      tiebreak = [n0, n1];
      name = `Four of a Kind, ${PLURAL[n0]}`;
      break;
    case 6:
      tiebreak = [n0, n1];
      name = `Full House, ${PLURAL[n0]} over ${PLURAL[n1]}`;
      break;
    case 5:
      tiebreak = [n0, n1, n2, n3, n4];
      name = `Flush, ${SINGULAR[n0]} high`;
      break;
    case 4:
      tiebreak = [n0];
      if (n0 === 3) name = 'Straight, Five high';
      else name = `Straight, ${SINGULAR[n0 - 4]} to ${SINGULAR[n0]}`;
      break;
    case 3:
      tiebreak = [n0, n1, n2];
      name = `Three of a Kind, ${PLURAL[n0]}`;
      break;
    case 2:
      tiebreak = [n0, n1, n2];
      name = `Two Pair, ${PLURAL[n0]} and ${PLURAL[n1]}`;
      break;
    case 1:
      tiebreak = [n0, n1, n2, n3];
      name = `One Pair, ${PLURAL[n0]}`;
      break;
    case 0:
      tiebreak = [n0, n1, n2, n3, n4];
      name = `High Card, ${SINGULAR[n0]} high`;
      break;
    case 9:
      tiebreak = [n0, n1, n2, n3, n4];
      name = lowNameFromScore(score);
      break;
    default:
      throw new Error(`Unknown hand category in score ${score}`);
  }
  return { score, cat, name, rankName: name, tiebreak };
}

/** Sort cards for display: rank descending, then suit descending. */
function sortCardsDesc(cards) {
  return cards.slice().sort((x, y) => ((y >> 2) - (x >> 2)) || ((y & 3) - (x & 3)));
}

/** Evaluate exactly five cards. */
export function evaluate5(cards) {
  if (!cards || cards.length !== 5) throw new Error('evaluate5 requires exactly 5 cards');
  return decodeScore(score5(cards[0], cards[1], cards[2], cards[3], cards[4]));
}

/** Best 5-card hand from an array of 5..7 cards. Returns {score, cards}. */
function best5Of(all) {
  const n = all.length;
  if (n === 5) {
    return { score: score5(all[0], all[1], all[2], all[3], all[4]), cards: [all[0], all[1], all[2], all[3], all[4]] };
  }
  if (n < 5) throw new Error(`Need at least 5 cards, got ${n}`);
  let best = -1;
  let bc = null;
  for (let i0 = 0; i0 < n - 4; i0++) {
    const c0 = all[i0];
    for (let i1 = i0 + 1; i1 < n - 3; i1++) {
      const c1 = all[i1];
      for (let i2 = i1 + 1; i2 < n - 2; i2++) {
        const c2 = all[i2];
        for (let i3 = i2 + 1; i3 < n - 1; i3++) {
          const c3 = all[i3];
          for (let i4 = i3 + 1; i4 < n; i4++) {
            const c4 = all[i4];
            const s = score5(c0, c1, c2, c3, c4);
            if (s > best) {
              best = s;
              bc = [c0, c1, c2, c3, c4];
            }
          }
        }
      }
    }
  }
  return { score: best, cards: bc };
}

function handResult(score, cards) {
  const info = decodeScore(score);
  return {
    score: info.score,
    cat: info.cat,
    name: info.name,
    rankName: info.name,
    tiebreak: info.tiebreak,
    cards: sortCardsDesc(cards),
  };
}

/**
 * Texas Hold'em: best 5 of hole[2] + board[3..5]. Works for 5, 6 or 7 cards total.
 */
export function evaluateHoldem(hole, board) {
  if (!Array.isArray(hole) || hole.length !== 2) throw new Error('evaluateHoldem requires 2 hole cards');
  if (!Array.isArray(board) || board.length < 3 || board.length > 5) {
    throw new Error('evaluateHoldem requires 3..5 board cards');
  }
  const all = [hole[0], hole[1], ...board];
  const r = best5Of(all);
  return handResult(r.score, r.cards);
}

const HOLE_PAIRS = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]];

/** Iterate the valid Omaha 5-card combinations (exactly 2 hole + 3 board). */
function omahaCombos(hole, board) {
  const nb = board.length;
  const out = [];
  for (let p = 0; p < 6; p++) {
    const h1 = hole[HOLE_PAIRS[p][0]];
    const h2 = hole[HOLE_PAIRS[p][1]];
    for (let a = 0; a < nb - 2; a++) {
      for (let b = a + 1; b < nb - 1; b++) {
        for (let c = b + 1; c < nb; c++) {
          out.push([h1, h2, board[a], board[b], board[c]]);
        }
      }
    }
  }
  return out;
}

/**
 * Pot Limit Omaha: MUST use exactly 2 hole cards + 3 board cards.
 */
export function evaluateOmaha(hole, board) {
  if (!Array.isArray(hole) || hole.length !== 4) throw new Error('evaluateOmaha requires 4 hole cards');
  if (!Array.isArray(board) || board.length < 3 || board.length > 5) {
    throw new Error('evaluateOmaha requires 3..5 board cards');
  }
  const combos = omahaCombos(hole, board);
  let best = -1;
  let bc = null;
  for (let i = 0; i < combos.length; i++) {
    const k = combos[i];
    const s = score5(k[0], k[1], k[2], k[3], k[4]);
    if (s > best) { best = s; bc = k; }
  }
  return handResult(best, bc);
}

/**
 * Omaha 8-or-better low using exactly 2 hole + 3 board cards, A-5.
 * Returns the low hand object or null when no qualifying low exists.
 */
export function evaluateOmahaLow(hole, board) {
  if (!Array.isArray(hole) || hole.length !== 4) throw new Error('evaluateOmahaLow requires 4 hole cards');
  if (!Array.isArray(board) || board.length < 3 || board.length > 5) {
    throw new Error('evaluateOmahaLow requires 3..5 board cards');
  }
  const combos = omahaCombos(hole, board);
  let best = -1;
  let bc = null;
  for (let i = 0; i < combos.length; i++) {
    const k = combos[i];
    const s = lowScore5(k[0], k[1], k[2], k[3], k[4]);
    if (s > best) { best = s; bc = k; }
  }
  if (best < 0) return null;
  return handResult(best, bc);
}

/**
 * Omaha Hi/Lo: {hi, lo}. lo is null when no 8-or-better low qualifies.
 */
export function evaluateOmahaHiLo(hole, board) {
  if (!Array.isArray(hole) || hole.length !== 4) throw new Error('evaluateOmahaHiLo requires 4 hole cards');
  if (!Array.isArray(board) || board.length < 3 || board.length > 5) {
    throw new Error('evaluateOmahaHiLo requires 3..5 board cards');
  }
  const combos = omahaCombos(hole, board);
  let bestHi = -1;
  let hiCards = null;
  let bestLo = -1;
  let loCards = null;
  for (let i = 0; i < combos.length; i++) {
    const k = combos[i];
    const s = score5(k[0], k[1], k[2], k[3], k[4]);
    if (s > bestHi) { bestHi = s; hiCards = k; }
    const ls = lowScore5(k[0], k[1], k[2], k[3], k[4]);
    if (ls > bestLo) { bestLo = ls; loCards = k; }
  }
  const hi = handResult(bestHi, hiCards);
  const lo = bestLo >= 0 ? handResult(bestLo, loCards) : null;
  return { hi, lo };
}

/** Human-readable name for a 5-card hand (array) or an evaluated hand object. */
export function rankName(cards5) {
  if (Array.isArray(cards5)) {
    if (cards5.length !== 5) throw new Error('rankName requires exactly 5 cards');
    return decodeScore(score5(cards5[0], cards5[1], cards5[2], cards5[3], cards5[4])).name;
  }
  if (cards5 && typeof cards5.score === 'number') return decodeScore(cards5.score).name;
  throw new Error('rankName expects 5 cards or an evaluated hand');
}

/**
 * compare(a, b): >0 when a is better, 0 equal, <0 worse.
 * Accepts evaluated hand objects ({score}) or raw numeric scores.
 */
export function compare(a, b) {
  const x = typeof a === 'number' ? a : a.score;
  const y = typeof b === 'number' ? b : b.score;
  return x - y;
}

// ---------------------------------------------------------------------------
// Score-only hot paths (no allocations) for Monte-Carlo equity in bot.js.
// ---------------------------------------------------------------------------

/** Best 5-card score from 5..7 cards (score only). */
export function scoreBest5(cards) {
  const n = cards.length;
  if (n === 5) return score5(cards[0], cards[1], cards[2], cards[3], cards[4]);
  let best = -1;
  for (let i0 = 0; i0 < n - 4; i0++) {
    const c0 = cards[i0];
    for (let i1 = i0 + 1; i1 < n - 3; i1++) {
      const c1 = cards[i1];
      for (let i2 = i1 + 1; i2 < n - 2; i2++) {
        const c2 = cards[i2];
        for (let i3 = i2 + 1; i3 < n - 1; i3++) {
          const c3 = cards[i3];
          for (let i4 = i3 + 1; i4 < n; i4++) {
            const s = score5(c0, c1, c2, c3, cards[i4]);
            if (s > best) best = s;
          }
        }
      }
    }
  }
  return best;
}

/** Best Omaha hi score (exactly 2 hole + 3 board), score only. */
export function scoreOmahaBest(hole, board) {
  const nb = board.length;
  let best = -1;
  for (let p = 0; p < 6; p++) {
    const h1 = hole[HOLE_PAIRS[p][0]];
    const h2 = hole[HOLE_PAIRS[p][1]];
    for (let a = 0; a < nb - 2; a++) {
      for (let b = a + 1; b < nb - 1; b++) {
        for (let c = b + 1; c < nb; c++) {
          const s = score5(h1, h2, board[a], board[b], board[c]);
          if (s > best) best = s;
        }
      }
    }
  }
  return best;
}

/** Best Omaha 8-or-better low score (exactly 2 hole + 3 board), or -1. */
export function lowOmahaBest(hole, board) {
  const nb = board.length;
  let best = -1;
  for (let p = 0; p < 6; p++) {
    const h1 = hole[HOLE_PAIRS[p][0]];
    const h2 = hole[HOLE_PAIRS[p][1]];
    for (let a = 0; a < nb - 2; a++) {
      for (let b = a + 1; b < nb - 1; b++) {
        for (let c = b + 1; c < nb; c++) {
          const s = lowScore5(h1, h2, board[a], board[b], board[c]);
          if (s > best) best = s;
        }
      }
    }
  }
  return best;
}
