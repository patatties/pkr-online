// mtt-equity.test.mjs — G12: public win percentages for revealed hands (app/js/ui/equity.js).
// Exact enumeration for flop/turn/river; bounded seeded Monte-Carlo preflop; the Astra report's
// verified all-in hand (10♦A♠ vs A♣3♣) must reproduce the video numbers 18% / 74% (tie 8%).
import test from 'node:test';
import assert from 'node:assert/strict';
import { publicEquity } from '../app/js/ui/equity.js';

const R = '23456789TJQKA', S = 'cdhs';
const c = (s) => R.indexOf(s[0].toUpperCase()) * 4 + S.indexOf(s[1].toLowerCase());
const H = (...cards) => cards.map(c);

test('G12: video all-in hand — flop 10♦A♠ vs A♣3♣ on J♣ J♠ 3♥ → 18.1% / 73.8% (tie 8.1%), exact', () => {
  const r = publicEquity({ hands: [{ seat: 1, cards: H('Td', 'As') }, { seat: 2, cards: H('Ac', '3c') }], board: H('Jc', 'Js', '3h') });
  assert.equal(r.exact, true);
  assert.equal(r.runouts, 990, 'C(45,2) boards');
  const [a, b] = r.hands;
  assert.ok(Math.abs(a.winPct - 18.1) <= 0.11, `10♦A♠ win ${a.winPct} ≈ 18.08`);
  assert.ok(Math.abs(b.winPct - 73.8) <= 0.11, `A♣3♣ win ${b.winPct} ≈ 73.84`);
  assert.ok(Math.abs(a.tiePct - 8.1) <= 0.11, `tie ${a.tiePct} ≈ 8.08`);
  assert.equal(a.tiePct, b.tiePct);
  // equity = win + share of the split (video shows outright win only)
  assert.ok(Math.abs(a.equityPct - (a.winPct + a.tiePct / 2)) <= 0.11);
  // on the turn: 11.4% / 81.8%, tie 6.8% (exact, 44 river cards)
  const t = publicEquity({ hands: [{ seat: 1, cards: H('Td', 'As') }, { seat: 2, cards: H('Ac', '3c') }], board: H('Jc', 'Js', '3h', '6d') });
  assert.equal(t.exact, true);
  assert.equal(t.runouts, 44);
  assert.ok(Math.abs(t.hands[0].winPct - 11.4) <= 0.11, `turn win ${t.hands[0].winPct} ≈ 11.36`);
  assert.ok(Math.abs(t.hands[1].winPct - 81.8) <= 0.11, `turn win ${t.hands[1].winPct} ≈ 81.82`);
  assert.ok(Math.abs(t.hands[0].tiePct - 6.8) <= 0.11, `turn tie ${t.hands[0].tiePct} ≈ 6.82`);
  // independent of the hidden/folded cards: the function only ever sees the public hands + board
  const again = publicEquity({ hands: [{ seat: 1, cards: H('Td', 'As') }, { seat: 2, cards: H('Ac', '3c') }], board: H('Jc', 'Js', '3h') });
  assert.deepEqual(again.hands.map((x) => x.winPct), r.hands.map((x) => x.winPct), 'deterministic: no hidden state');
});

test('G12: AA vs KK preflop ≈ 81/19 (seeded Monte-Carlo), deterministic, only public cards', () => {
  const aa = publicEquity({ hands: [{ seat: 0, cards: H('As', 'Ah') }, { seat: 1, cards: H('Ks', 'Kh') }], board: [], seed: 7 });
  assert.equal(aa.exact, false, 'preflop C(48,5) = 1.7M > exactLimit → bounded Monte-Carlo');
  assert.equal(aa.runouts, 8000);
  const [a, b] = aa.hands;
  assert.ok(a.winPct >= 79 && a.winPct <= 84, `AA win ${a.winPct} in 79..84`);
  assert.ok(b.winPct >= 15 && b.winPct <= 21, `KK win ${b.winPct} in 15..21`);
  assert.ok(a.winPct + b.winPct + a.tiePct <= 100.2, 'win + tie shares add up');
  assert.ok(a.tiePct < 2 && b.tiePct < 2, 'tie chance small preflop');
  assert.ok(a.equityPct >= 80 && a.equityPct <= 85, `AA equity ${a.equityPct}`);
  // same seed → identical numbers; another seed stays within 2 points (bounded variance)
  assert.deepEqual(publicEquity({ hands: [{ seat: 0, cards: H('As', 'Ah') }, { seat: 1, cards: H('Ks', 'Kh') }], board: [], seed: 7 }).hands.map((x) => x.winPct), aa.hands.map((x) => x.winPct));
  const other = publicEquity({ hands: [{ seat: 0, cards: H('As', 'Ah') }, { seat: 1, cards: H('Ks', 'Kh') }], board: [], seed: 99 });
  assert.ok(Math.abs(other.hands[0].winPct - a.winPct) <= 2, `seed variance ${other.hands[0].winPct} vs ${a.winPct}`);
});

test('G12: set vs flush draw on the flop — exact enumeration over 990 run-outs', () => {
  // 9♠9♥ (set of nines) vs A♣K♣ (flush draw + two overcards) on 9♣ 7♣ 2♦
  const r = publicEquity({ hands: [{ seat: 0, cards: H('9s', '9h') }, { seat: 1, cards: H('Ac', 'Kc') }], board: H('9c', '7c', '2d') });
  assert.equal(r.exact, true);
  assert.equal(r.runouts, 990);
  const [set, fd] = r.hands;
  assert.ok(set.winPct >= 72 && set.winPct <= 78, `set win ${set.winPct}`);
  assert.ok(fd.winPct >= 22 && fd.winPct <= 28, `flush draw win ${fd.winPct}`);
  assert.ok(Math.abs(set.winPct + fd.winPct + set.tiePct - 100) < 0.3, 'exact enumeration adds up to 100');
  // a blank turn drops the draw to one card: exact, 44 river cards left
  const turn = publicEquity({ hands: [{ seat: 0, cards: H('9s', '9h') }, { seat: 1, cards: H('Ac', 'Kc') }], board: H('9c', '7c', '2d', '4h') });
  assert.equal(turn.exact, true);
  assert.equal(turn.runouts, 44);
  assert.ok(turn.hands[0].winPct > 83, `set on a blank turn ${turn.hands[0].winPct} > 83`);
});

test('G12: split pot — both players play the board straight: 100% tie, 50% equity each', () => {
  const r = publicEquity({ hands: [{ seat: 0, cards: H('As', 'Kd') }, { seat: 1, cards: H('Qh', 'Jh') }], board: H('2c', '3d', '4h', '5s', '6c') });
  assert.equal(r.exact, true);
  assert.equal(r.runouts, 1);
  for (const h of r.hands) { assert.equal(h.winPct, 0); assert.equal(h.tiePct, 100); assert.equal(h.equityPct, 50); }
  // a completed board with a royal flush is 100 / 0
  const roy = publicEquity({ hands: [{ seat: 0, cards: H('Ts', 'As') }, { seat: 1, cards: H('3c', 'Kd') }], board: H('4s', 'Ks', '3h', 'Js', 'Qs') });
  assert.equal(roy.runouts, 1);
  assert.equal(roy.hands[0].winPct, 100);
  assert.equal(roy.hands[1].winPct, 0);
});

test('G12: three-way all-in — AA vs KK vs QQ preflop (Monte-Carlo) and an exact turn', () => {
  const pre = publicEquity({ hands: [{ seat: 0, cards: H('As', 'Ah') }, { seat: 1, cards: H('Ks', 'Kh') }, { seat: 2, cards: H('Qs', 'Qh') }], board: [], seed: 11 });
  assert.equal(pre.exact, false);
  assert.ok(pre.hands[0].winPct >= 62 && pre.hands[0].winPct <= 72, `AA 3-way ${pre.hands[0].winPct}`);
  assert.ok(pre.hands[1].winPct >= 12 && pre.hands[1].winPct <= 22, `KK 3-way ${pre.hands[1].winPct}`);
  assert.ok(pre.hands[2].winPct >= 10 && pre.hands[2].winPct <= 20, `QQ 3-way ${pre.hands[2].winPct}`);
  const turn = publicEquity({ hands: [{ seat: 0, cards: H('As', 'Ah') }, { seat: 1, cards: H('Ks', 'Kh') }, { seat: 2, cards: H('Qs', 'Qh') }], board: H('2c', '7d', '9h', 'Jc') });
  assert.equal(turn.exact, true);
  assert.equal(turn.runouts, 42, 'C(42,1) river cards');
  assert.ok(turn.hands[0].winPct > 85, `AA turn ${turn.hands[0].winPct}`);
  assert.equal(turn.hands[1].winPct, turn.hands[2].winPct, 'KK and QQ each need a set (symmetric)');
});

test('G12: fewer than two hands → null; omaha variants are supported', () => {
  assert.equal(publicEquity({ hands: [{ seat: 0, cards: H('As', 'Ah') }], board: H('2c', '7d', '9h') }), null);
  assert.equal(publicEquity({ hands: [], board: [] }), null);
  // PLO: 4 hole cards, exactly 2 + 3 board. On a completed board the best hand wins 100%.
  const plo = publicEquity({ variant: 'PLO', hands: [{ seat: 0, cards: H('As', 'Ah', 'Kd', 'Kc') }, { seat: 1, cards: H('2c', '3d', '4h', '5s') }], board: H('Ac', '7d', '9h', 'Js', '2s') });
  assert.ok(plo && plo.exact);
  assert.equal(plo.hands[0].winPct, 100, 'top set of aces beats a pair of twos');
});
