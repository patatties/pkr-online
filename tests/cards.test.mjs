// cards.test.mjs — card encoding, deck and rng helpers.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RANKS, SUITS, rankOf, suitOf, cardToStr, strToCard, makeDeck, shuffle, mulberry32, hashString, makeRng,
} from '../app/js/engine/cards.js';

test('cards: constants and encoding follow rank*4+suit', () => {
  assert.equal(RANKS, '23456789TJQKA');
  assert.equal(SUITS, 'cdhs');
  assert.equal(strToCard('2c'), 0);
  assert.equal(strToCard('2d'), 1);
  assert.equal(strToCard('2h'), 2);
  assert.equal(strToCard('2s'), 3);
  assert.equal(strToCard('3c'), 4);
  assert.equal(strToCard('Td'), 8 * 4 + 1);
  assert.equal(strToCard('As'), 51);
  assert.equal(strToCard('Kc'), 44);
  assert.equal(rankOf(51), 12);
  assert.equal(suitOf(51), 3);
  assert.equal(rankOf(strToCard('7h')), 5);
  assert.equal(suitOf(strToCard('7h')), 2);
});

test('cards: strToCard/cardToStr round-trip all 52 cards', () => {
  const seen = new Set();
  for (let r = 0; r < 13; r++) {
    for (let s = 0; s < 4; s++) {
      const c = r * 4 + s;
      const str = cardToStr(c);
      assert.equal(str.length, 2);
      assert.equal(str[0], RANKS[r]);
      assert.equal(str[1], SUITS[s]);
      assert.equal(strToCard(str), c);
      seen.add(str);
    }
  }
  assert.equal(seen.size, 52);
  assert.equal(strToCard('as'), 51);
  assert.equal(strToCard('TD'), 33);
});

test('cards: invalid inputs throw', () => {
  for (const bad of ['', 'A', 'Asx', '1s', 'Ax', 'Zz', '10s']) {
    assert.throws(() => strToCard(bad), /Invalid card/);
  }
  for (const bad of [-1, 52, 100, 1.5, NaN, 'As']) {
    assert.throws(() => cardToStr(bad), /Invalid card/);
  }
});

test('cards: makeDeck returns a fresh ordered 52-card deck', () => {
  const a = makeDeck();
  const b = makeDeck();
  assert.equal(a.length, 52);
  assert.equal(new Set(a).size, 52);
  assert.deepEqual(a, Array.from({ length: 52 }, (_, i) => i));
  assert.notEqual(a, b);
  a.push(99);
  assert.equal(b.length, 52);
});

test('cards: shuffle is a permutation, deterministic with a seeded rng, and mutates in place', () => {
  const d1 = makeDeck();
  const ret = shuffle(d1, mulberry32(12345));
  assert.equal(ret, d1);
  assert.equal(d1.length, 52);
  assert.equal(new Set(d1).size, 52);
  assert.notDeepEqual(d1, makeDeck());

  const d2 = shuffle(makeDeck(), mulberry32(12345));
  assert.deepEqual(d1, d2);
  const d3 = shuffle(makeDeck(), mulberry32(12346));
  assert.notDeepEqual(d1, d3);
  // default rng (Math.random) still yields a valid permutation
  const d4 = shuffle(makeDeck());
  assert.equal(new Set(d4).size, 52);
});

test('cards: mulberry32 is deterministic and stays in [0,1)', () => {
  const a = mulberry32(42);
  const b = mulberry32(42);
  const c = mulberry32(43);
  let diff = false;
  for (let i = 0; i < 200; i++) {
    const x = a();
    const y = b();
    assert.equal(x, y);
    assert.ok(x >= 0 && x < 1);
    if (x !== c()) diff = true;
  }
  assert.ok(diff);
  // string seeds
  const s1 = mulberry32('pkr-seed');
  const s2 = mulberry32('pkr-seed');
  const s3 = mulberry32('pkr-seed2');
  assert.equal(s1(), s2());
  assert.notEqual(s1(), s3());
  assert.equal(typeof hashString('abc'), 'number');
});

test('cards: makeRng falls back to Math.random or wraps a seed', () => {
  assert.equal(makeRng(), Math.random);
  const r1 = makeRng(7);
  const r2 = makeRng(7);
  assert.equal(r1(), r2());
  assert.equal(typeof makeRng('x')(), 'number');
});
