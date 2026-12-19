// evaluator.test.mjs — hand evaluator: categories, kickers, ties, omaha, hi/lo,
// exhaustive 5-card distribution and brute-force cross-checks.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluate5, evaluateHoldem, evaluateOmaha, evaluateOmahaHiLo, evaluateOmahaLow,
  rankName, compare, score5, lowScore5, CAT_NAMES, scoreBest5, scoreOmahaBest, lowOmahaBest,
} from '../app/js/engine/evaluator.js';
import { makeDeck, shuffle, mulberry32, strToCard, cardToStr } from '../app/js/engine/cards.js';

const C = (strs) => strs.map(strToCard);

// ---------------------------------------------------------------------------
// Independent brute-force reference (deliberately different implementation)
// ---------------------------------------------------------------------------
function refScore5(cards) {
  const ranks = cards.map((c) => c >> 2).sort((a, b) => b - a);
  const suits = cards.map((c) => c & 3);
  const isFlush = suits.every((s) => s === suits[0]);
  const uniq = [...new Set(ranks)];
  let straightHigh = -1;
  if (uniq.length === 5) {
    if (uniq[0] - uniq[4] === 4) straightHigh = uniq[0];
    else if (uniq.join(',') === '12,3,2,1,0') straightHigh = 3;
  }
  const cnt = new Map();
  for (const r of ranks) cnt.set(r, (cnt.get(r) || 0) + 1);
  const groups = [...cnt.entries()].map(([r, c]) => ({ r, c })).sort((a, b) => b.c - a.c || b.r - a.r);
  let cat;
  let tb;
  if (isFlush && straightHigh >= 0) { cat = 8; tb = [straightHigh]; }
  else if (groups[0].c === 4) { cat = 7; tb = [groups[0].r, groups[1].r]; }
  else if (groups[0].c === 3 && groups[1].c === 2) { cat = 6; tb = [groups[0].r, groups[1].r]; }
  else if (isFlush) { cat = 5; tb = ranks; }
  else if (straightHigh >= 0) { cat = 4; tb = [straightHigh]; }
  else if (groups[0].c === 3) { cat = 3; tb = [groups[0].r, ...groups.slice(1).map((g) => g.r).sort((a, b) => b - a)]; }
  else if (groups[0].c === 2 && groups[1].c === 2) { cat = 2; tb = [groups[0].r, groups[1].r, groups[2].r]; }
  else if (groups[0].c === 2) { cat = 1; tb = [groups[0].r, ...groups.slice(1).map((g) => g.r).sort((a, b) => b - a)]; }
  else { cat = 0; tb = ranks; }
  return { cat, tb };
}
function refCmpTuple(a, b) {
  if (a.cat !== b.cat) return a.cat - b.cat;
  for (let i = 0; i < Math.max(a.tb.length, b.tb.length); i++) {
    const x = a.tb[i] ?? -1;
    const y = b.tb[i] ?? -1;
    if (x !== y) return x - y;
  }
  return 0;
}
function refBest5(cards) {
  let best = null;
  for (let a = 0; a < cards.length - 4; a++) for (let b = a + 1; b < cards.length - 3; b++) for (let c = b + 1; c < cards.length - 2; c++)
    for (let d = c + 1; d < cards.length - 1; d++) for (let e = d + 1; e < cards.length; e++) {
      const r = refScore5([cards[a], cards[b], cards[c], cards[d], cards[e]]);
      if (!best || refCmpTuple(r, best) > 0) best = r;
    }
  return best;
}
function refBestOmaha(hole, board) {
  let best = null;
  let bestLo = null;
  for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++)
    for (let a = 0; a < board.length - 2; a++) for (let b = a + 1; b < board.length - 1; b++) for (let c = b + 1; c < board.length; c++) {
      const five = [hole[i], hole[j], board[a], board[b], board[c]];
      const r = refScore5(five);
      if (!best || refCmpTuple(r, best) > 0) best = r;
      const vals = five.map((card) => { const rk = card >> 2; return rk === 12 ? 1 : rk + 2; });
      if (new Set(vals).size === 5 && vals.every((v) => v <= 8)) {
        const sorted = vals.slice().sort((x, y) => y - x);
        const tb = sorted.map((v) => 8 - v);
        if (!bestLo || refCmpTuple({ cat: 0, tb }, { cat: 0, tb: bestLo }) > 0) bestLo = tb;
      }
    }
  return { best, bestLo };
}

// ---------------------------------------------------------------------------
// evaluate5 — categories
// ---------------------------------------------------------------------------
test('evaluate5: all nine categories in order', () => {
  const sf = evaluate5(C(['9s', '8s', '7s', '6s', '5s']));
  const quads = evaluate5(C(['Kh', 'Kd', 'Kc', 'Ks', '2d']));
  const fh = evaluate5(C(['Kh', 'Kd', 'Kc', 'Ts', 'Td']));
  const flush = evaluate5(C(['Ah', 'Jh', '9h', '5h', '2h']));
  const straight = evaluate5(C(['9s', '8d', '7c', '6h', '5s']));
  const trips = evaluate5(C(['Qh', 'Qd', 'Qc', '5s', '2d']));
  const twoPair = evaluate5(C(['Ah', 'Ad', '2c', '2d', '9s']));
  const pair = evaluate5(C(['Ah', 'Ad', 'Kc', '5s', '2d']));
  const high = evaluate5(C(['Ah', 'Kd', 'Qc', '9s', '5d']));
  assert.deepEqual([sf.cat, quads.cat, fh.cat, flush.cat, straight.cat, trips.cat, twoPair.cat, pair.cat, high.cat], [8, 7, 6, 5, 4, 3, 2, 1, 0]);
  const ordered = [high, pair, twoPair, trips, straight, flush, fh, quads, sf];
  for (let i = 0; i < ordered.length - 1; i++) {
    assert.ok(compare(ordered[i + 1], ordered[i]) > 0, `cat ${i + 1} must beat cat ${i}`);
  }
  assert.ok(ordered.every((h) => Number.isInteger(h.score) && Number.isInteger(h.cat) && Array.isArray(h.tiebreak) && typeof h.name === 'string'));
  assert.deepEqual(CAT_NAMES, ['High Card', 'One Pair', 'Two Pair', 'Three of a Kind', 'Straight', 'Flush', 'Full House', 'Four of a Kind', 'Straight Flush', 'Low']);
});

test('evaluate5: names for each category', () => {
  assert.equal(evaluate5(C(['As', 'Ks', 'Qs', 'Js', 'Ts'])).name, 'Royal Flush');
  assert.equal(evaluate5(C(['9s', '8s', '7s', '6s', '5s'])).name, 'Straight Flush, Five to Nine');
  assert.equal(evaluate5(C(['As', '2s', '3s', '4s', '5s'])).name, 'Straight Flush, Five high');
  assert.equal(evaluate5(C(['Kh', 'Kd', 'Kc', 'Ks', '2d'])).name, 'Four of a Kind, Kings');
  assert.equal(evaluate5(C(['Kh', 'Kd', 'Kc', 'Ts', 'Td'])).name, 'Full House, Kings over Tens');
  assert.equal(evaluate5(C(['Ah', 'Jh', '9h', '5h', '2h'])).name, 'Flush, Ace high');
  assert.equal(evaluate5(C(['9s', '8d', '7c', '6h', '5s'])).name, 'Straight, Five to Nine');
  assert.equal(evaluate5(C(['Ah', '2d', '3c', '4s', '5s'])).name, 'Straight, Five high');
  assert.equal(evaluate5(C(['Qh', 'Qd', 'Qc', '5s', '2d'])).name, 'Three of a Kind, Queens');
  assert.equal(evaluate5(C(['Ah', 'Ad', '2c', '2d', '9s'])).name, 'Two Pair, Aces and Twos');
  assert.equal(evaluate5(C(['Ah', 'Ad', 'Kc', '5s', '2d'])).name, 'One Pair, Aces');
  assert.equal(evaluate5(C(['Ah', 'Kd', 'Qc', '9s', '5d'])).name, 'High Card, Ace high');
  assert.equal(rankName(C(['Ts', 'Td', 'Th', '2c', '2d'])), 'Full House, Tens over Twos');
  assert.equal(rankName(evaluate5(C(['7h', '7d', '4c', '3s', '2d']))), 'One Pair, Sevens');
  assert.throws(() => evaluate5(C(['As', 'Ks'])), /exactly 5/);
  assert.throws(() => rankName(C(['As', 'Ks'])), /exactly 5/);
  assert.equal(evaluate5(C(['Ah', 'Kd', 'Qc', '9s', '5d'])).rankName, 'High Card, Ace high');
});

test('evaluate5: wheel straights, royal flush and straight ordering', () => {
  const wheel = evaluate5(C(['Ah', '2d', '3c', '4s', '5s']));
  const sixHigh = evaluate5(C(['2h', '3d', '4c', '5s', '6s']));
  const broadway = evaluate5(C(['Th', 'Jd', 'Qc', 'Ks', 'As']));
  assert.equal(wheel.cat, 4);
  assert.deepEqual(wheel.tiebreak, [3]);
  assert.ok(compare(sixHigh, wheel) > 0, '6-high straight beats the wheel');
  assert.ok(compare(broadway, sixHigh) > 0);
  const steelWheel = evaluate5(C(['As', '2s', '3s', '4s', '5s']));
  const royal = evaluate5(C(['As', 'Ks', 'Qs', 'Js', 'Ts']));
  assert.equal(steelWheel.cat, 8);
  assert.ok(compare(royal, steelWheel) > 0);
  assert.equal(royal.tiebreak[0], 12);
  // Q-K-A-2-3 and J-Q-K-A-2 are NOT straights
  assert.equal(evaluate5(C(['Qh', 'Kd', 'Ac', '2s', '3s'])).cat, 0);
  assert.equal(evaluate5(C(['Jh', 'Qd', 'Kc', 'As', '2s'])).cat, 0);
});

test('evaluate5: kickers decide every close category', () => {
  // quads kicker
  assert.ok(compare(evaluate5(C(['Kh', 'Kd', 'Kc', 'Ks', 'Qd'])), evaluate5(C(['Kh', 'Kd', 'Kc', 'Ks', '2d']))) > 0);
  // full house: trips first, then pair
  assert.ok(compare(evaluate5(C(['Kh', 'Kd', 'Kc', 'As', 'Ad'])), evaluate5(C(['Qh', 'Qd', 'Qc', 'As', 'Ad']))) > 0);
  assert.ok(compare(evaluate5(C(['Kh', 'Kd', 'Kc', 'As', 'Ad'])), evaluate5(C(['Kh', 'Kd', 'Kc', 'Ts', 'Td']))) > 0);
  // flush: fifth card decides
  assert.ok(compare(evaluate5(C(['Ah', 'Jh', '9h', '5h', '3h'])), evaluate5(C(['Ah', 'Jh', '9h', '5h', '2h']))) > 0);
  // trips kickers
  assert.ok(compare(evaluate5(C(['Qh', 'Qd', 'Qc', '5s', '2d'])), evaluate5(C(['Qh', 'Qd', 'Qc', '4s', '3d']))) > 0);
  assert.ok(compare(evaluate5(C(['Qh', 'Qd', 'Qc', '5s', '3d'])), evaluate5(C(['Qh', 'Qd', 'Qc', '5s', '2d']))) > 0);
  // two pair: top pair, then second pair, then kicker
  assert.ok(compare(evaluate5(C(['Ah', 'Ad', '3c', '3d', '2s'])), evaluate5(C(['Ah', 'Ad', '2c', '2d', 'Ks']))) > 0);
  assert.ok(compare(evaluate5(C(['Ah', 'Ad', '2c', '2d', 'Ks'])), evaluate5(C(['Kh', 'Kd', 'Qc', 'Qd', 'As']))) > 0);
  assert.ok(compare(evaluate5(C(['Ah', 'Ad', '2c', '2d', 'Ks'])), evaluate5(C(['Ah', 'Ad', '2c', '2d', 'Qs']))) > 0);
  // one pair: kicker sequence and tie
  const a = evaluate5(C(['Ah', 'Ad', 'Kc', '5s', '2d']));
  const b = evaluate5(C(['Ah', 'Ad', 'Kc', '5s', '2c']));
  const c = evaluate5(C(['Ah', 'Ad', 'Kc', '4s', '3d']));
  const d = evaluate5(C(['Ah', 'Ad', 'Qc', 'Js', '9d']));
  assert.equal(compare(a, b), 0, 'identical pair + kickers tie (different suits)');
  assert.ok(compare(a, c) > 0, 'second kicker');
  assert.ok(compare(c, d) > 0, 'third kicker');
  // high card
  assert.ok(compare(evaluate5(C(['Ah', 'Kd', 'Qc', '9s', '5d'])), evaluate5(C(['Ah', 'Kd', 'Qc', '9s', '4d']))) > 0);
  assert.ok(compare(evaluate5(C(['Ah', 'Kd', 'Qc', '9s', '5d'])), evaluate5(C(['Ah', 'Kd', 'Jc', '9s', '8d']))) > 0);
});

test('evaluate5: ties compare 0 regardless of suits and compare accepts raw scores', () => {
  const x = evaluate5(C(['Ah', 'Kd', 'Qc', '9s', '5d']));
  const y = evaluate5(C(['As', 'Kh', 'Qd', '9c', '5h']));
  assert.equal(compare(x, y), 0);
  assert.equal(x.score, y.score);
  assert.equal(compare(x, x.score), 0);
  assert.equal(compare(x.score, y), 0);
  assert.ok(compare(evaluate5(C(['2h', '2d', '3c', '4s', '5d'])), evaluate5(C(['Ah', 'Kd', 'Qc', '9s', '5d']))) > 0);
});

// ---------------------------------------------------------------------------
// Hold'em
// ---------------------------------------------------------------------------
test('evaluateHoldem: best 5 of 7 with exact cards used', () => {
  const r = evaluateHoldem(C(['Ah', 'Kh']), C(['Qh', 'Jh', 'Th', '2c', '3d']));
  assert.equal(r.cat, 8);
  assert.equal(r.name, 'Royal Flush');
  assert.equal(r.rankName, 'Royal Flush');
  assert.equal(r.cards.length, 5);
  assert.deepEqual(r.cards.map(cardToStr).sort(), ['Ah', 'Jh', 'Kh', 'Qh', 'Th'].sort());
  const fh = evaluateHoldem(C(['2c', '2d']), C(['2h', 'Ks', 'Kd', '7c', '9s']));
  assert.equal(fh.cat, 6);
  assert.equal(fh.name, 'Full House, Twos over Kings');
  // only one hole card used: straight with the board
  const st = evaluateHoldem(C(['Ad', '2d']), C(['Kh', 'Qc', 'Jh', 'Th', '3c']));
  assert.equal(st.cat, 4);
  assert.equal(st.name, 'Straight, Ten to Ace');
  assert.ok(st.cards.includes(strToCard('Ad')));
  assert.ok(!st.cards.includes(strToCard('2d')));
});

test('evaluateHoldem: works for 5, 6 and 7 cards and they agree', () => {
  const board5 = C(['2h', '7d', '9h', 'Js', '3d']);
  const hole = C(['Ac', 'Ad']);
  const r5 = evaluateHoldem(hole, board5.slice(0, 3));
  const r6 = evaluateHoldem(hole, board5.slice(0, 4));
  const r7 = evaluateHoldem(hole, board5);
  assert.equal(r5.cat, 1);
  assert.ok(compare(r7, r6) >= 0);
  assert.ok(compare(r6, r5) >= 0);
  const rng = mulberry32(777);
  for (let i = 0; i < 500; i++) {
    const d = shuffle(makeDeck(), rng);
    const h = [d[0], d[1]];
    const b = [d[2], d[3], d[4], d[5], d[6]];
    const e = evaluateHoldem(h, b);
    assert.equal(e.score, scoreBest5(d.slice(0, 7)));
    assert.ok(evaluateHoldem(h, b.slice(0, 3)).score <= e.score);
  }
  assert.throws(() => evaluateHoldem(C(['As']), board5), /2 hole cards/);
  assert.throws(() => evaluateHoldem(hole, C(['As', 'Ks'])), /3\.\.5 board/);
  assert.throws(() => evaluateHoldem(hole, C(['As', 'Ks', 'Qs', 'Js', 'Ts', '2c'])), /3\.\.5 board/);
});

test('evaluateHoldem: brute-force reference cross-check on 5000 random 7-card hands', () => {
  const rng = mulberry32(20261219);
  const deck = makeDeck();
  for (let i = 0; i < 5000; i++) {
    const d = shuffle(deck.slice(), rng).slice(0, 7);
    const hole = [d[0], d[1]];
    const board = [d[2], d[3], d[4], d[5], d[6]];
    const got = evaluateHoldem(hole, board);
    const ref = refBest5(d);
    assert.equal(got.cat, ref.cat, `hand ${d.map(cardToStr)}`);
    assert.deepEqual(got.tiebreak, ref.tb, `hand ${d.map(cardToStr)}`);
    assert.equal(got.cards.length, 5);
    assert.equal(new Set(got.cards).size, 5);
    for (const c of got.cards) assert.ok(d.includes(c));
    assert.equal(evaluate5(got.cards).score, got.score);
  }
});

// ---------------------------------------------------------------------------
// Omaha
// ---------------------------------------------------------------------------
test('evaluateOmaha: quad aces in hole are only trips, and 4-flush in hole is not a flush', () => {
  // Three aces in hole + the fourth on the board: only two hole cards may be used
  const quadsTrap = evaluateOmaha(C(['Ah', 'Ad', 'Ac', '2d']), C(['As', 'Ks', 'Qd', '7h', '3s']));
  assert.equal(quadsTrap.cat, 3, 'trips aces, not quads');
  assert.equal(quadsTrap.name, 'Three of a Kind, Aces');
  assert.equal(quadsTrap.cards.filter((c) => (c >> 2) === 12).length, 3);
  assert.equal(quadsTrap.cards.filter((c) => [strToCard('Ah'), strToCard('Ad'), strToCard('Ac'), strToCard('2d')].includes(c)).length, 2);

  // Four spades in hole, only two spades on board -> no flush
  const flushTrap = evaluateOmaha(C(['As', 'Ks', 'Qs', 'Js']), C(['Ts', '9s', '2d', '3c', '4h']));
  assert.equal(flushTrap.cat, 0, 'Only two board spades: no flush, and no straight with 2 hole cards');
  assert.equal(flushTrap.name, 'High Card, Ace high');

  // The exact same cards would be a royal flush in hold'em
  assert.equal(evaluateHoldem(C(['As', 'Ks']), C(['Qs', 'Js', 'Ts', '2d', '3c'])).cat, 8);
});

test('evaluateOmaha: valid combos found (royal flush, full house, flush needs 3 board cards)', () => {
  const royal = evaluateOmaha(C(['Ah', 'Kh', '2c', '2d']), C(['Qh', 'Jh', 'Th', '5s', '6c']));
  assert.equal(royal.cat, 8);
  assert.equal(royal.name, 'Royal Flush');
  assert.deepEqual(royal.cards.map(cardToStr).sort(), ['Ah', 'Jh', 'Kh', 'Qh', 'Th'].sort());

  const fh = evaluateOmaha(C(['Kh', 'Kd', '2c', '3c']), C(['Kc', 'Ts', 'Td', '7h', '4s']));
  assert.equal(fh.cat, 6);
  assert.equal(fh.name, 'Full House, Kings over Tens');

  // One hole spade + three board spades is only four spades: no flush
  const noFlush = evaluateOmaha(C(['As', '3d', '4c', '5h']), C(['Ks', 'Qs', '7s', '9d', '2c']));
  assert.equal(noFlush.cat, 0, '1 hole spade + 3 board spades = 4 spades, no flush');
  assert.equal(noFlush.name, 'High Card, Ace high');
  // Two hole spades + three board spades = flush
  const flush = evaluateOmaha(C(['As', '2s', '3d', '4c']), C(['Ks', 'Qs', '5s', '7h', '9d']));
  assert.equal(flush.cat, 5);
  assert.equal(flush.name, 'Flush, Ace high');
  // Three hole spades + two board spades = only 4 spades usable, no flush
  const noFlush2 = evaluateOmaha(C(['As', '3s', '4s', '5c']), C(['Ks', 'Qs', '7h', '9d', '2c']));
  assert.equal(noFlush2.cat, 0, '3 hole spades + 2 board spades cannot make a 5-card flush');
  assert.equal(noFlush2.name, 'High Card, Ace high');
});

test('evaluateOmaha: brute-force reference cross-check on 400 random hands', () => {
  const rng = mulberry32(31337);
  const deck = makeDeck();
  for (let i = 0; i < 400; i++) {
    const d = shuffle(deck.slice(), rng).slice(0, 9);
    const hole = d.slice(0, 4);
    const board = d.slice(4, 9);
    const got = evaluateOmaha(hole, board);
    const ref = refBestOmaha(hole, board);
    assert.equal(got.cat, ref.best.cat, `omaha ${d.map(cardToStr)}`);
    assert.deepEqual(got.tiebreak, ref.best.tb, `omaha ${d.map(cardToStr)}`);
    assert.equal(got.score, scoreOmahaBest(hole, board));
    assert.equal(got.cards.length, 5);
    const usedHole = got.cards.filter((c) => hole.includes(c)).length;
    assert.equal(usedHole, 2, 'exactly 2 hole cards used');
    assert.equal(evaluate5(got.cards).score, got.score);
  }
  assert.throws(() => evaluateOmaha(C(['As', 'Ks']), C(['Qs', 'Js', 'Ts'])), /4 hole cards/);
});

test('evaluateOmahaHiLo: hi + qualifying low with exact-2 rule', () => {
  // Low trap: A234 in hole + 5 on board looks like a wheel but would need 4 hole cards
  const r = evaluateOmahaHiLo(C(['As', '2d', '3c', '4h']), C(['5s', '6d', '8c', 'Kh', 'Qs']));
  assert.equal(r.hi.name, 'High Card, Ace high');
  assert.ok(r.lo, 'a low qualifies');
  assert.equal(r.lo.name, '8-6-5-2-A low', 'best legal low is A2 + 568, never A234 + 5');
  assert.equal(r.lo.cat, 9);
  const lowHoleCards = [strToCard('As'), strToCard('2d'), strToCard('3c'), strToCard('4h')];
  assert.equal(r.lo.cards.filter((c) => lowHoleCards.includes(c)).length, 2);
  assert.deepEqual(r.lo.tiebreak, [0, 2, 3, 6, 7]);

  const r2 = evaluateOmahaHiLo(C(['Ah', '2c', 'Kd', 'Qs']), C(['3d', '4h', '5s', '9c', 'Kc']));
  assert.equal(r2.hi.cat, 4, 'A2 + 345 on the board is a wheel straight for hi too');
  assert.equal(r2.hi.name, 'Straight, Five high');
  assert.equal(r2.lo.name, '5-4-3-2-A low');
  assert.deepEqual(r2.lo.tiebreak, [3, 4, 5, 6, 7]);

  // a low that is not a straight (7-5-4-3-2) with a pair of kings for hi
  const r2b = evaluateOmahaHiLo(C(['2c', '3d', 'Kd', 'Qd']), C(['4h', '5d', '7s', 'Ts', 'Kc']));
  assert.equal(r2b.hi.name, 'One Pair, Kings');
  assert.equal(r2b.lo.name, '7-5-4-3-2 low');

  // straight flush hi + wheel low
  const r3 = evaluateOmahaHiLo(C(['Ah', '2h', 'Kd', 'Qd']), C(['3h', '4h', '5h', '9c', 'Tc']));
  assert.equal(r3.hi.cat, 8);
  assert.equal(r3.hi.name, 'Straight Flush, Five high');
  assert.equal(r3.lo.name, '5-4-3-2-A low');

  // no low when the board is all high cards
  const r4 = evaluateOmahaHiLo(C(['Ah', '2c', 'Kd', 'Qs']), C(['9d', 'Th', 'Js', 'Qc', 'Kc']));
  assert.equal(r4.lo, null);
  assert.equal(evaluateOmahaLow(C(['Ah', '2c', 'Kd', 'Qs']), C(['9d', 'Th', 'Js', 'Qc', 'Kc'])), null);
  assert.throws(() => evaluateOmahaHiLo(C(['Ah', '2c']), C(['9d', 'Th', 'Js', 'Qc', 'Kc'])), /4 hole cards/);
});

test('Omaha Hi/Lo: low hand ordering and 8-or-better boundary', () => {
  const lows = [
    [C(['Ah', '2c', 'Kd', 'Qd']), C(['3d', '4h', '5s', 'Kc', '9c']), '5-4-3-2-A low'],
    [C(['2h', '3c', 'Kd', 'Qd']), C(['4d', '5h', '6s', 'Kc', '9c']), '6-5-4-3-2 low'],
    [C(['2h', '3c', 'Kd', 'Qd']), C(['4d', '5h', '7s', 'Kc', '9c']), '7-5-4-3-2 low'],
    [C(['2h', '3c', 'Kd', 'Qd']), C(['4d', '5h', '8s', 'Kc', '9c']), '8-5-4-3-2 low'],
  ].map(([h, b, name]) => {
    const r = evaluateOmahaHiLo(h, b);
    assert.ok(r.lo, `low qualifies: ${name}`);
    assert.equal(r.lo.name, name);
    return r.lo;
  });
  assert.ok(compare(lows[0], lows[1]) > 0, 'wheel is the best low');
  assert.ok(compare(lows[1], lows[2]) > 0);
  assert.ok(compare(lows[2], lows[3]) > 0);
  // 9-high is not a qualifying low
  const r5 = evaluateOmahaHiLo(C(['9h', '2c', 'Kd', 'Qd']), C(['4h', '5s', 'Kc', '9d', '8c']));
  assert.equal(r5.lo, null, '9-high fails 8-or-better');
  // a pair in the low fails
  const r6 = evaluateOmahaHiLo(C(['2h', '2c', 'Kd', 'Qd']), C(['3h', '4s', '5c', '9d', '8c']));
  assert.equal(r6.lo, null, 'pair in low fails');
});

test('lowScore5 boundary: 8-or-better includes 8, excludes 9; pairs/duplicates fail; wheel beats 6-5-4-3-2', () => {
  assert.ok(lowScore5(...C(['2s', '3d', '4c', '5h', '8s'])) > 0, '8-5-4-3-2 qualifies');
  assert.equal(lowScore5(...C(['2s', '3d', '4c', '5h', '9s'])), -1, '9-high does not qualify');
  assert.equal(lowScore5(...C(['As', '2d', '3c', '4h', 'As'])), -1, 'duplicate rank');
  assert.equal(lowScore5(...C(['2s', '2d', '3c', '4h', '5s'])), -1, 'pair does not qualify');
  assert.ok(lowScore5(...C(['As', '2s', '3s', '4s', '5s'])) > 0, 'straight flush counts as low');
  assert.ok(lowScore5(...C(['As', '2d', '3c', '4h', '5s'])) > lowScore5(...C(['2h', '3c', '4d', '5s', '6h'])));
  assert.ok(lowScore5(...C(['2h', '3c', '4d', '5s', '6h'])) > lowScore5(...C(['4h', '5c', '6d', '7s', '8h'])));
});

test('score-only helpers agree with the full evaluators', () => {
  const rng = mulberry32(99);
  for (let i = 0; i < 60; i++) {
    const d = shuffle(makeDeck(), rng).slice(0, 9);
    const hole4 = d.slice(0, 4);
    const board = d.slice(4, 9);
    const full = evaluateOmahaHiLo(hole4, board);
    assert.equal(scoreOmahaBest(hole4, board), full.hi.score);
    const lo = lowOmahaBest(hole4, board);
    assert.equal(lo, full.lo ? full.lo.score : -1);
    assert.equal(scoreBest5([d[0], d[1], d[2], d[3], d[4]]), evaluate5(d.slice(0, 5)).score);
    assert.equal(scoreBest5(d.slice(0, 6)), evaluateHoldem(d.slice(0, 2), d.slice(2, 6)).score);
  }
});

// ---------------------------------------------------------------------------
// Exhaustive 5-card distribution (classic poker counts)
// ---------------------------------------------------------------------------
test('evaluate5: exhaustive C(52,5) category counts match the known distribution', () => {
  const counts = new Array(10).fill(0);
  const deck = makeDeck();
  let total = 0;
  for (let a = 0; a < 48; a++) for (let b = a + 1; b < 49; b++) for (let c = b + 1; c < 50; c++) for (let d = c + 1; d < 51; d++) for (let e = d + 1; e < 52; e++) {
    counts[score5(deck[a], deck[b], deck[c], deck[d], deck[e]) >>> 20]++;
    total++;
  }
  assert.equal(total, 2598960);
  assert.equal(counts[8], 40, 'straight flush incl. royal');
  assert.equal(counts[7], 624, 'four of a kind');
  assert.equal(counts[6], 3744, 'full house');
  assert.equal(counts[5], 5108, 'flush');
  assert.equal(counts[4], 10200, 'straight');
  assert.equal(counts[3], 54912, 'three of a kind');
  assert.equal(counts[2], 123552, 'two pair');
  assert.equal(counts[1], 1098240, 'one pair');
  assert.equal(counts[0], 1302540, 'high card');
  assert.equal(counts.slice(0, 9).reduce((x, y) => x + y, 0), 2598960);
  assert.equal(counts[9], 0, 'no low scores among 5-card high evaluations');
});

test('evaluate5: identical scores always mean genuinely equal hand strength', () => {
  const rng = mulberry32(4242);
  const deck = makeDeck();
  const byScore = new Map();
  for (let i = 0; i < 4000; i++) {
    const d = shuffle(deck.slice(), rng).slice(0, 5);
    const r = evaluate5(d);
    if (byScore.has(r.score)) {
      const prev = byScore.get(r.score);
      assert.equal(refCmpTuple(refScore5(prev), refScore5(d)), 0, 'same score must mean equal hand strength');
    }
    byScore.set(r.score, d);
  }
  assert.ok(byScore.size > 1000);
});
