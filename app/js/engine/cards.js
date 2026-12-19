// cards.js — card encoding + shuffled deck helpers (pure ES module, no DOM).
//
// Card ints: card = rank * 4 + suit.
//   rank 0..12 = 2..A   (RANKS = '23456789TJQKA')
//   suit 0..3  = c d h s (SUITS = 'cdhs')
// String form: "As", "Td", "2c".

export const RANKS = '23456789TJQKA';
export const SUITS = 'cdhs';

/** Rank index 0..12 (2..A) of a card int. */
export function rankOf(card) {
  return card >> 2;
}

/** Suit index 0..3 (c,d,h,s) of a card int. */
export function suitOf(card) {
  return card & 3;
}

/** Card int -> "As" / "Td" / "2c". */
export function cardToStr(card) {
  if (!Number.isInteger(card) || card < 0 || card > 51) {
    throw new Error(`Invalid card: ${card}`);
  }
  return RANKS[card >> 2] + SUITS[card & 3];
}

/** "As" -> card int (case-insensitive rank, lower-case suit preferred). */
export function strToCard(str) {
  if (typeof str !== 'string' || str.length !== 2) {
    throw new Error(`Invalid card string: ${str}`);
  }
  const r = RANKS.indexOf(str[0].toUpperCase());
  const s = SUITS.indexOf(str[1].toLowerCase());
  if (r < 0 || s < 0) throw new Error(`Invalid card string: ${str}`);
  return r * 4 + s;
}

/** Fresh ordered 52-card deck [0..51]. */
export function makeDeck() {
  const deck = new Array(52);
  for (let i = 0; i < 52; i++) deck[i] = i;
  return deck;
}

/**
 * In-place Fisher-Yates shuffle. `rng` must return floats in [0,1).
 * Returns the same array for convenience.
 */
export function shuffle(deck, rng = Math.random) {
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = deck[i];
    deck[i] = deck[j];
    deck[j] = t;
  }
  return deck;
}

/** FNV-1a 32-bit hash for string seeds. */
export function hashString(str) {
  let h = 2166136261 >>> 0;
  const s = String(str);
  for (let i = 0; i < s.length; i++) {
    h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  }
  return h >>> 0;
}

/**
 * Deterministic seeded PRNG (mulberry32). Accepts a number or a string seed.
 * Returns a function () => float in [0,1).
 */
export function mulberry32(seed) {
  let a = (typeof seed === 'string' ? hashString(seed) : (Number(seed) >>> 0)) >>> 0;
  return function rng() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Convenience: seed (number|string|undefined) -> rng function (Math.random when empty). */
export function makeRng(seed) {
  if (seed === undefined || seed === null) return Math.random;
  return mulberry32(seed);
}
