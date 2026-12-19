// bots.test.mjs — persona data, bot decisions (always legal, deterministic, fast),
// chat/emotes, preflop and equity helpers.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BOTS, EMOTE_IDS, BOT_STYLES, BOT_FLAGS, CHAT_POOLS, getBotPersona, pickBotPersonas } from '../app/js/engine/botData.js';
import { Bot, chenScore, omahaPreflopScore, STYLE_MODS, SKILL_MODS, SKILLS } from '../app/js/engine/bot.js';
import { PokerTable } from '../app/js/engine/table.js';
import { mulberry32, strToCard } from '../app/js/engine/cards.js';
import { VARIANTS } from '../app/js/engine/variants.js';

const C = (strs) => strs.map(strToCard);
const REQUIRED_NAMES = ['michael1952', 'silvermX', 'thebouncer3', 'Dstyles1984', 'AcidGecko', 'ZuffoPoker23', 'buckley', 'tappis'];
const AVATAR_RANGES = {
  skin: 6, face: 4, hairStyle: 8, hairColor: 6, facialHair: 5, eyeColor: 4, glasses: 3, hat: 5, accessory: 3,
};

function mkSeats(n, stack = 100) {
  return Array.from({ length: n }, (_, i) => ({ name: i === 0 ? 'Hero' : `Bot${i}`, stack, isHero: i === 0 }));
}
function legalOk(legal, d) {
  if (!d || typeof d.action !== 'string') return false;
  if (!legal.actions.includes(d.action)) return false;
  if (d.action === 'raise') {
    if (!legal.canRaise) return false;
    if (!(typeof d.amount === 'number' && Number.isFinite(d.amount))) return false;
    if (d.amount < legal.minRaiseTo - 1e-9 || d.amount > legal.maxRaiseTo + 1e-9) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Persona data
// ---------------------------------------------------------------------------
test('botData: at least 40 personas with unique names, required examples included', () => {
  assert.ok(BOTS.length >= 40, `only ${BOTS.length} personas`);
  assert.equal(BOTS.length, 50);
  const names = BOTS.map((b) => b.name);
  assert.equal(new Set(names).size, names.length, 'names unique');
  for (const n of REQUIRED_NAMES) assert.ok(names.includes(n), `missing persona ${n}`);
  for (const b of BOTS) {
    assert.ok(typeof b.name === 'string' && b.name.length >= 3);
    assert.ok(BOT_FLAGS.includes(b.flag), `bad flag ${b.flag} for ${b.name}`);
    assert.ok(BOT_STYLES.includes(b.style), `bad style ${b.style} for ${b.name}`);
    assert.ok(b.agg >= 0 && b.agg <= 1, `agg range ${b.name}`);
    assert.ok(b.tight >= 0 && b.tight <= 1, `tight range ${b.name}`);
    assert.ok(b.bluff >= 0 && b.bluff <= 1, `bluff range ${b.name}`);
    assert.ok(Array.isArray(b.chat) && b.chat.length >= 5, `chat lines ${b.name}`);
    assert.ok(b.chat.every((l) => typeof l === 'string' && l.length >= 2 && l.length <= 40), `chat text ${b.name}`);
    assert.equal(new Set(b.chat).size, b.chat.length, `chat lines distinct ${b.name}`);
    assert.ok(Array.isArray(b.emotes) && b.emotes.length >= 3, `emotes ${b.name}`);
    assert.equal(new Set(b.emotes).size, b.emotes.length, `emotes distinct ${b.name}`);
    for (const e of b.emotes) assert.ok(EMOTE_IDS.includes(e), `bad emote ${e} (${b.name})`);
  }
});

test('botData: all nine styles, eleven flags and all 16 emotes are covered', () => {
  const styles = new Set(BOTS.map((b) => b.style));
  for (const s of BOT_STYLES) assert.ok(styles.has(s), `style ${s} missing`);
  assert.equal(BOT_STYLES.length, 9);
  const flags = new Set(BOTS.map((b) => b.flag));
  for (const f of BOT_FLAGS) assert.ok(flags.has(f), `flag ${f} missing`);
  for (const f of ['gb', 'us', 'de', 'fr', 'nl', 'se', 'es', 'it', 'ca', 'au', 'ie']) assert.ok(BOT_FLAGS.includes(f));
  const used = new Set(BOTS.flatMap((b) => b.emotes));
  for (const e of EMOTE_IDS) assert.ok(used.has(e), `emote ${e} unused by any persona`);
  assert.equal(EMOTE_IDS.length, 16);
  assert.deepEqual(EMOTE_IDS, ['applaud', 'goodhand', 'goodcall', 'goodfold', 'goodluck', 'badluck', 'laugh', 'cry', 'cool', 'tilt', 'zzz', 'thanks', 'oops', 'grr', 'party', 'shipit']);
});

test('botData: every avatar config is within design.md ranges', () => {
  for (const b of BOTS) {
    const a = b.avatar;
    assert.ok(a && typeof a === 'object', `avatar ${b.name}`);
    assert.ok(a.gender === 'm' || a.gender === 'f');
    for (const [k, range] of Object.entries(AVATAR_RANGES)) {
      assert.ok(Number.isInteger(a[k]) && a[k] >= 0 && a[k] < range, `avatar.${k}=${a[k]} out of range for ${b.name}`);
    }
    for (const [part, styleRange, colorRange] of [['shirt', 6, 12], ['pants', 4, 8], ['shoes', 3, 6]]) {
      assert.ok(a[part] && Number.isInteger(a[part].style) && a[part].style >= 0 && a[part].style < styleRange, `${part}.style ${b.name}`);
      assert.ok(Number.isInteger(a[part].color) && a[part].color >= 0 && a[part].color < colorRange, `${part}.color ${b.name}`);
    }
    assert.deepEqual(Object.keys(a).sort(), ['accessory', 'eyeColor', 'face', 'facialHair', 'gender', 'glasses', 'hairColor', 'hairStyle', 'hat', 'pants', 'shirt', 'shoes', 'skin'].sort());
  }
});

test('botData: getBotPersona and pickBotPersonas', () => {
  assert.equal(getBotPersona('buckley').name, 'buckley');
  assert.equal(getBotPersona(0), BOTS[0]);
  assert.equal(getBotPersona('nobody-here'), null);
  const p1 = pickBotPersonas(6, mulberry32(123));
  const p2 = pickBotPersonas(6, mulberry32(123));
  assert.deepEqual(p1.map((p) => p.name), p2.map((p) => p.name));
  assert.equal(new Set(p1.map((p) => p.name)).size, 6);
  const all = pickBotPersonas(100, mulberry32(9));
  assert.equal(all.length, BOTS.length);
  assert.equal(new Set(all.map((p) => p.name)).size, BOTS.length);
  assert.equal(pickBotPersonas(0).length, 0);
});

test('botData: CHAT_POOLS has every kind with non-empty lines', () => {
  for (const kind of ['greet', 'win', 'lose', 'raise', 'bluff', 'goodhand', 'idle']) {
    assert.ok(Array.isArray(CHAT_POOLS[kind]) && CHAT_POOLS[kind].length >= 5, `pool ${kind}`);
    assert.ok(CHAT_POOLS[kind].every((l) => typeof l === 'string' && l.length > 1));
  }
});

// ---------------------------------------------------------------------------
// Bot basics: constructor, chat, emotes
// ---------------------------------------------------------------------------
test('bot: constructor accepts persona objects, names, seatName and seeds', () => {
  const a = new Bot(BOTS[0], 'Seat A', 42);
  assert.equal(a.seatName, 'Seat A');
  assert.equal(a.persona.name, BOTS[0].name);
  const b = new Bot('buckley');
  assert.equal(b.persona.name, 'buckley');
  assert.equal(b.seatName, 'buckley');
  assert.throws(() => new Bot('does-not-exist'), /Unknown bot persona/);
  assert.throws(() => new Bot(null), /persona/);
  // custom persona without style falls back to tag
  const c = new Bot({ name: 'Custom', chat: ['hi'], emotes: ['cool'] });
  assert.equal(c.persona.style, 'tag');
  assert.equal(typeof c.rng(), 'number');
  assert.equal(typeof STYLE_MODS.tag, 'object');
});

test('bot: chatLine returns kind-appropriate lines or null, deterministically', () => {
  const kinds = ['greet', 'win', 'lose', 'raise', 'bluff', 'goodhand', 'idle'];
  for (const kind of kinds) {
    const b1 = new Bot(BOTS[3], 'B', 777);
    const b2 = new Bot(BOTS[3], 'B', 777);
    let nonNull = 0;
    let nulls = 0;
    for (let i = 0; i < 60; i++) {
      const l1 = b1.chatLine(kind);
      const l2 = b2.chatLine(kind);
      assert.equal(l1, l2, 'deterministic chatLine');
      if (l1 === null) {
        nulls++;
        continue;
      }
      nonNull++;
      assert.equal(typeof l1, 'string');
      assert.ok(l1.length > 1);
      assert.ok(BOTS[3].chat.includes(l1) || CHAT_POOLS[kind].includes(l1), `line "${l1}" from persona chat or ${kind} pool`);
    }
    assert.ok(nonNull > 5, `${kind}: some lines`);
    if (kind === 'idle' || kind === 'lose' || kind === 'greet') assert.ok(nulls > 0, `${kind}: sometimes quiet`);
  }
  // unknown kind behaves like idle
  const b = new Bot(BOTS[1], 'x', 1);
  const l = b.chatLine('unknown-kind');
  assert.ok(l === null || typeof l === 'string');
});

test('bot: emote returns null or a valid persona emote, deterministically', () => {
  const b1 = new Bot(BOTS[6], 'E', 555);
  const b2 = new Bot(BOTS[6], 'E', 555);
  let some = 0;
  let none = 0;
  for (let i = 0; i < 80; i++) {
    const e1 = b1.emote();
    const e2 = b2.emote();
    assert.equal(e1, e2);
    if (e1 === null) none++;
    else {
      some++;
      assert.ok(EMOTE_IDS.includes(e1));
      assert.ok(BOTS[6].emotes.includes(e1));
    }
  }
  assert.ok(some > 5);
  assert.ok(none > 5);
});

// ---------------------------------------------------------------------------
// Strength helpers
// ---------------------------------------------------------------------------
test('chenScore: ordering and known values', () => {
  const c = (a, b) => chenScore(strToCard(a), strToCard(b));
  assert.equal(c('As', 'Ad'), 20);
  assert.equal(c('Ks', 'Kd'), 16);
  assert.equal(c('2s', '2d'), 5);
  assert.ok(c('As', 'Ad') > c('Ks', 'Kd') && c('Ks', 'Kd') > c('Qs', 'Qd'));
  assert.ok(c('Qs', 'Qd') > c('Js', 'Jd') && c('Js', 'Jd') > c('Ts', 'Td'));
  assert.ok(c('As', 'Ks') > c('As', 'Kd'), 'suited bonus');
  assert.ok(c('As', 'Ks') > c('As', 'Qs'), 'higher kicker');
  assert.ok(c('As', 'Qs') > c('As', 'Js'), 'smaller gap with aces');
  assert.ok(c('9s', '8s') > c('9s', '2d'), 'connectors beat junk');
  assert.ok(c('7c', '2d') <= 1, '72o is trash');
  assert.ok(c('As', 'Kd') > c('Qh', 'Jh'));
  // symmetric
  assert.equal(c('Ah', 'Kh'), c('Kd', 'Ad'));
});

test('omahaPreflopScore: strong hands beat weak hands and stay on the chen-like scale', () => {
  const s = (strs) => omahaPreflopScore(C(strs));
  const aakk = s(['As', 'Ah', 'Ks', 'Kh']);
  const ds = s(['Ks', 'Qs', 'Js', 'Ts']);
  const mid = s(['9s', '8s', '7d', '6d']);
  const trash = s(['7c', '2d', '8s', '3h']);
  assert.ok(aakk > ds && ds > mid && mid > trash, `ordering ${aakk} ${ds} ${mid} ${trash}`);
  assert.ok(aakk <= 19 && aakk > 12);
  assert.ok(trash >= -1 && trash < 4);
  for (const b of BOTS) {
    const hand = C(['As', 'Kh', '7d', '2c']);
    const v = omahaPreflopScore(hand);
    assert.ok(v >= -1 && v <= 19, `${b.name} scale ${v}`);
  }
});

// ---------------------------------------------------------------------------
// Decisions — preflop
// ---------------------------------------------------------------------------
function rigHoles(t, map) {
  for (const [seat, cards] of Object.entries(map)) t.seats[Number(seat)].hole = C(cards);
}
function rigBoard(t, cards) {
  t.deck = C(cards).slice().reverse();
}

test('bot: AA raises preflop and 72o folds for tight/aggressive personas', () => {
  // 6-max NLHE, hero is UTG (seat 3) — use a bot persona there
  const mk = () => {
    const t = new PokerTable({ variant: 'NLHE', seats: mkSeats(6, 100), blinds: { sb: 0.5, bb: 1 }, rng: mulberry32(5) });
    t.startHand();
    return t;
  };
  const strongStyles = ['tag', 'lag', 'shark', 'maniac', 'grinder'];
  for (const p of BOTS.filter((b) => strongStyles.includes(b.style))) {
    const t = mk();
    rigHoles(t, { 3: ['As', 'Ad'] });
    const st = t.getState();
    assert.equal(st.actor, 3);
    const bot = new Bot(p, 'Bot3');
    for (let seed = 1; seed <= 3; seed++) {
      const d = bot.decide(st, st.legal, { handNo: st.handNo, street: 'preflop', bigBlind: 1, rng: mulberry32(seed * 97 + p.name.length), hole: C(['As', 'Ad']) });
      assert.ok(legalOk(st.legal, d), `${p.name}: ${JSON.stringify(d)}`);
      assert.equal(d.action, 'raise', `${p.name} raises AA (seed ${seed})`);
      assert.ok(d.amount >= 2 && d.amount <= 100);
    }
  }
  for (const p of BOTS.filter((b) => ['tag', 'rock', 'nit', 'shark'].includes(b.style))) {
    const t = mk();
    rigHoles(t, { 3: ['7c', '2d'] });
    const st = t.getState();
    const bot = new Bot(p, 'Bot3');
    for (let seed = 1; seed <= 3; seed++) {
      const d = bot.decide(st, st.legal, { handNo: st.handNo, street: 'preflop', bigBlind: 1, rng: mulberry32(seed * 31), hole: C(['7c', '2d']) });
      assert.ok(legalOk(st.legal, d));
      assert.equal(d.action, 'fold', `${p.name} folds 72o`);
    }
  }
});

test('bot: big-blind option checks trash and raises premium hands', () => {
  const mk = () => {
    // heads-up: seat 1 is BB and gets the option after seat 0 calls
    const t = new PokerTable({ variant: 'NLHE', seats: mkSeats(2, 100), blinds: { sb: 0.5, bb: 1 }, rng: mulberry32(6) });
    t.startHand();
    t.act(0, 'call');
    return t;
  };
  let checked = 0;
  for (const p of BOTS.filter((b) => b.style === 'tag' || b.style === 'rock' || b.style === 'nit')) {
    const t = mk();
    rigHoles(t, { 1: ['8c', '3d'] });
    const st = t.getState();
    assert.equal(st.actor, 1);
    assert.equal(st.legal.canCheck, true);
    const bot = new Bot(p, 'Bot1');
    for (let seed = 1; seed <= 3; seed++) {
      const d = bot.decide(st, st.legal, { handNo: 1, street: 'preflop', bigBlind: 1, rng: mulberry32(seed), hole: C(['8c', '3d']) });
      assert.ok(legalOk(st.legal, d));
      assert.notEqual(d.action, 'fold', 'never folds when it can check');
      if (d.action === 'check') checked++;
    }
  }
  assert.ok(checked >= 6);
  // AA in the BB option: aggressive personas raise
  for (const p of BOTS.filter((b) => ['tag', 'maniac', 'lag', 'shark'].includes(b.style))) {
    const t = mk();
    rigHoles(t, { 1: ['As', 'Ah'] });
    const st = t.getState();
    const bot = new Bot(p, 'Bot1');
    const d = bot.decide(st, st.legal, { handNo: 1, street: 'preflop', bigBlind: 1, rng: mulberry32(7), hole: C(['As', 'Ah']) });
    assert.ok(legalOk(st.legal, d));
    assert.equal(d.action, 'raise', `${p.name} raises AA from BB option`);
  }
});

test('bot: never raises when canRaise is false and always stays inside legal bounds', () => {
  // short all-in scenario: Hero raises to 10, Short jams 12, Deep calls, Hero may only fold/call
  const seats = mkSeats(3, 100);
  seats[1].stack = 12;
  const t = new PokerTable({ variant: 'NLHE', seats, blinds: { sb: 1, bb: 2 }, rng: mulberry32(8) });
  t.startHand();
  t.act(0, 'raise', 10);
  t.act(1, 'raise', 12);
  t.act(2, 'call');
  const st = t.getState();
  assert.equal(st.actor, 0);
  assert.equal(st.legal.canRaise, false);
  for (const p of BOTS) {
    const bot = new Bot(p, 'Hero');
    for (let seed = 1; seed <= 3; seed++) {
      const d = bot.decide(st, st.legal, { handNo: st.handNo, street: 'preflop', bigBlind: 2, rng: mulberry32(seed * 13 + 1), hole: C(['Kh', 'Kd']) });
      assert.ok(legalOk(st.legal, d), `${p.name}: ${JSON.stringify(d)}`);
      assert.notEqual(d.action, 'raise');
      assert.ok(d.action === 'fold' || d.action === 'call');
    }
  }
  // facing a raise with a weak hand, most personas fold
  const t2 = new PokerTable({ variant: 'NLHE', seats: mkSeats(6, 100), blinds: { sb: 0.5, bb: 1 }, rng: mulberry32(9) });
  t2.startHand();
  t2.act(3, 'raise', 3); // UTG raises
  const st2 = t2.getState();
  assert.equal(st2.actor, 4);
  let folds = 0;
  let total = 0;
  for (const p of BOTS) {
    const bot = new Bot(p, 'Bot4');
    const d = bot.decide(st2, st2.legal, { handNo: 1, street: 'preflop', bigBlind: 1, rng: mulberry32(3), hole: C(['7c', '2d']) });
    assert.ok(legalOk(st2.legal, d), `${p.name}: ${JSON.stringify(d)}`);
    total++;
    if (d.action === 'fold') folds++;
  }
  assert.ok(folds / total > 0.7, `most personas fold 72o to a raise (${folds}/${total})`);
});

// ---------------------------------------------------------------------------
// Postflop equity + decisions
// ---------------------------------------------------------------------------
function huFlop({ variant = 'NLHE', heroHole, botHole, board, seed = 15 }) {
  const t = new PokerTable({ variant, seats: mkSeats(2, 100), blinds: { sb: 0.5, bb: 1 }, rng: mulberry32(seed) });
  t.startHand();
  rigHoles(t, { 0: heroHole, 1: botHole });
  rigBoard(t, board);
  t.act(0, 'call');
  t.act(1, 'check');
  return t;
}

test('bot: Monte-Carlo equity ranks a made monster far above trash (holdem and omaha)', () => {
  // Hold'em: royal flush on the flop vs 72o on A-K-Q
  let t = huFlop({ heroHole: ['2c', '3d'], botHole: ['Ah', 'Kh'], board: ['Qh', 'Jh', 'Th', '4s', '5d'] });
  let st = t.getState();
  assert.equal(st.street, 'flop');
  assert.equal(st.actor, 1);
  const bot = new Bot(BOTS[0], 'Bot1', 5);
  const strongEq = bot._estimateEquity(st, C(['Ah', 'Kh']), 1, mulberry32(1), 'NLHE');
  const weakEq = bot._estimateEquity(st, C(['7c', '2d']), 1, mulberry32(2), 'NLHE');
  assert.ok(strongEq > 0.9, `royal flush equity ${strongEq}`);
  assert.ok(weakEq < 0.2, `72o equity ${weakEq}`);
  assert.ok(strongEq - weakEq > 0.7);
  // more opponents lowers a marginal hand's equity
  const eq1 = bot._estimateEquity(st, C(['Qc', 'Td']), 1, mulberry32(3), 'NLHE');
  const eq3 = bot._estimateEquity(st, C(['Qc', 'Td']), 4, mulberry32(3), 'NLHE');
  assert.ok(eq3 < eq1, `equity drops multiway (${eq3} < ${eq1})`);
  assert.ok(eq1 > 0 && eq1 < 1 && eq3 > 0 && eq3 < 1);

  // Omaha: nut flush draw + made flush vs trash
  t = huFlop({ variant: 'PLO', heroHole: ['2c', '3d', '4d', '6c'], botHole: ['Ah', 'Kh', '2h', 'Qh'], board: ['Th', '9h', '2h', '4s', '5d'] });
  st = t.getState();
  const eqStrong = bot._estimateEquity(st, C(['Ah', 'Kh', '2h', 'Qh']), 1, mulberry32(4), 'PLO');
  const eqWeak = bot._estimateEquity(st, C(['Kc', 'Qd', '7s', '3c']), 1, mulberry32(4), 'PLO');
  assert.ok(eqStrong > 0.75, `omaha nut flush equity ${eqStrong}`);
  assert.ok(eqWeak < 0.35, `omaha trash equity ${eqWeak}`);
  assert.ok(eqStrong - eqWeak > 0.45, `big equity gap (${eqStrong} vs ${eqWeak})`);

  // PLO8: wheel low + high equity share
  t = huFlop({ variant: 'PLO8', heroHole: ['2c', '3d', '4d', '6c'], botHole: ['Ah', '2d', '3h', 'Kc'], board: ['4h', '5s', '9h', 'Ts', 'Jd'] });
  st = t.getState();
  const eqHiLo = bot._estimateEquity(st, C(['Ah', '2d', '3h', 'Kc']), 1, mulberry32(6), 'PLO8');
  assert.ok(eqHiLo > 0.4 && eqHiLo < 1, `PLO8 equity ${eqHiLo}`);
  assert.ok(st.legal.actions.includes('raise'));
});

test('bot: postflop monster bets/raises, weak hand facing a pot-sized bet folds', () => {
  // monster: royal flush flop, bot is first to act (can check or bet)
  let raises = 0;
  for (const p of BOTS.filter((b) => ['maniac', 'lag', 'tag', 'shark'].includes(b.style))) {
    for (let seed = 1; seed <= 4; seed++) {
      const t = huFlop({ heroHole: ['2c', '3d'], botHole: ['Ah', 'Kh'], board: ['Qh', 'Jh', 'Th', '4s', '5d'] });
      const st = t.getState();
      const bot = new Bot(p, 'Bot1');
      const d = bot.decide(st, st.legal, { handNo: 1, street: 'flop', bigBlind: 1, rng: mulberry32(seed * 7 + p.name.length), hole: C(['Ah', 'Kh']) });
      assert.ok(legalOk(st.legal, d), `${p.name} ${JSON.stringify(d)}`);
      if (d.action === 'raise') raises++;
    }
  }
  assert.ok(raises >= 12, `monsters bet/raise most of the time (${raises}/16)`);

  // weak hand facing a big bet: bot is BB with 72o on A-K-Q, hero (button) bets the pot
  let folds = 0;
  let total = 0;
  for (const p of BOTS) {
    for (let seed = 1; seed <= 2; seed++) {
      const t = huFlop({ heroHole: ['Ah', '5c'], botHole: ['7c', '2d'], board: ['Ks', 'Qd', '3s', '9c', '4h'] });
      t.act(1, 'check'); // bot checks flop (use must-act API: hero acts after)
      // after bot checks, hero bets pot (3), then bot faces it
      t.act(0, 'raise', 3);
      const st = t.getState();
      // now it's the turn of seat 1 on the turn street
      assert.equal(st.actor, 1);
      const bot = new Bot(p, 'Bot1');
      const d = bot.decide(st, st.legal, { handNo: 1, street: 'turn', bigBlind: 1, rng: mulberry32(seed * 11 + p.agg * 100), hole: C(['7c', '2d']) });
      assert.ok(legalOk(st.legal, d), `${p.name} ${JSON.stringify(d)}`);
      total++;
      if (d.action === 'fold') folds++;
    }
  }
  assert.ok(folds / total > 0.6, `weak hands fold to turn barrel (${folds}/${total})`);
});

test('bot: decisions are deterministic for a fixed seeded rng', () => {
  const t = huFlop({ heroHole: ['2c', '3d'], botHole: ['Ah', 'Kh'], board: ['Qh', 'Jh', 'Th', '4s', '5d'], seed: 21 });
  const st = t.getState();
  for (const p of BOTS.slice(0, 20)) {
    const mk = () => new Bot(p, 'Bot1').decide(st, st.legal, { handNo: 1, street: 'flop', bigBlind: 1, rng: mulberry32(4242), hole: C(['Ah', 'Kh']) });
    const d1 = mk();
    const d2 = mk();
    assert.deepEqual(d1, d2, `${p.name} deterministic`);
  }
  // different seeds can produce different sizes for the same hand
  const sizes = new Set();
  for (let s = 1; s <= 12; s++) {
    const d = new Bot(BOTS[3], 'Bot1').decide(st, st.legal, { handNo: 1, street: 'flop', bigBlind: 1, rng: mulberry32(s), hole: C(['Ah', 'Kh']) });
    if (d.action === 'raise') sizes.add(d.amount);
  }
  assert.ok(sizes.size >= 1);
});

test('bot: works without hole cards (blind fallback still legal) and without ctx', () => {
  const t = new PokerTable({ variant: 'NLHE', seats: mkSeats(4, 100), blinds: { sb: 0.5, bb: 1 }, rng: mulberry32(22) });
  t.startHand();
  const st = t.getState();
  for (const p of BOTS.slice(0, 10)) {
    const bot = new Bot(p, 'Bot3', 99);
    const d = bot.decide(st, st.legal, {});
    assert.ok(legalOk(st.legal, d), `${p.name} blind fallback ${JSON.stringify(d)}`);
  }
  const t2 = new PokerTable({ variant: 'PLO', seats: mkSeats(6, 100), blinds: { sb: 0.5, bb: 1 }, rng: mulberry32(23) });
  t2.startHand();
  const st2 = t2.getState();
  const d2 = new Bot(BOTS[2], 'Bot3', 7).decide(st2, st2.legal, {});
  assert.ok(legalOk(st2.legal, d2));
});

// ---------------------------------------------------------------------------
// Speed + full-hand legality across every variant
// ---------------------------------------------------------------------------
function runBotHands(variant, hands, seed, seatCount = 6, blinds = { sb: 0.5, bb: 1 }) {
  const rng = mulberry32(seed);
  const personas = pickBotPersonas(seatCount, rng);
  const seats = personas.map((p, i) => ({ name: p.name, stack: 100, isHero: i === 0, botId: p.name }));
  const t = new PokerTable({ variant, seats, blinds, rng });
  const bots = personas.map((p, i) => new Bot(p, p.name, mulberry32(seed * 17 + i)));
  const holes = new Map();
  t.on('hole', (e) => holes.set(e.seat, e.cards));
  t.on('handStart', () => holes.clear());
  let played = 0;
  let decisions = 0;
  let totalMs = 0;
  let maxMs = 0;
  let guard = 0;
  const start = t.seats.reduce((a, s) => a + s.stack, 0);
  while (played < hands && guard++ < hands * 20) {
    if (!t.startHand()) {
      for (const s of t.seats) if (s.occupied && s.stack < blinds.bb) s.stack = 100;
      continue;
    }
    let steps = 0;
    while (!t.handOver) {
      if (steps++ > 500) throw new Error('stuck');
      const st = t.getState();
      const seat = st.actor;
      const bot = bots[seat];
      const t0 = performance.now();
      const d = bot.decide(st, st.legal, { handNo: st.handNo, street: st.street, bigBlind: blinds.bb, rng: mulberry32(seed + decisions * 131 + seat), hole: holes.get(seat) });
      const dt = performance.now() - t0;
      totalMs += dt;
      if (dt > maxMs) maxMs = dt;
      decisions++;
      if (!legalOk(st.legal, d)) throw new Error(`illegal ${JSON.stringify(d)} legal=${JSON.stringify(st.legal)} variant=${variant}`);
      if (d.action === 'raise' && st.legal.raiseUnit) {
        const k = (d.amount - st.currentBet) / st.legal.raiseUnit;
        if (Math.abs(k - Math.round(k)) > 1e-6) throw new Error(`limit raise off grid ${JSON.stringify(d)}`);
      }
      t.act(seat, d.action, d.amount);
    }
    played++;
    assert.equal(t.getState().pot, 0);
    // rebuy busted bots to keep the table full (cash-table style)
    for (const s of t.seats) if (s.occupied && s.stack < blinds.bb) s.stack = 100;
  }
  return { played, decisions, avgMs: totalMs / decisions, maxMs, finalTotal: t.seats.reduce((a, s) => a + s.stack, 0), start };
}

test('bot: 20-hand self-play is legal and fast in every variant', () => {
  for (const variant of Object.keys(VARIANTS)) {
    const r = runBotHands(variant, 20, 300 + variant.length);
    assert.equal(r.played, 20, `${variant} played`);
    assert.ok(r.decisions > 100, `${variant} decisions ${r.decisions}`);
    assert.ok(r.avgMs < 5, `${variant} avg ${r.avgMs.toFixed(3)}ms`);
    assert.ok(r.maxMs < 25, `${variant} max ${r.maxMs.toFixed(2)}ms`);
    assert.equal(r.finalTotal > 0, true);
  }
});

test('bot: decision latency stays <= 5 ms on average and well under 25 ms worst case', () => {
  const r = runBotHands('NLHE', 40, 9001, 6);
  assert.ok(r.avgMs < 5, `avg ${r.avgMs.toFixed(3)}ms`);
  assert.ok(r.maxMs < 25, `max ${r.maxMs.toFixed(2)}ms`);
  const r2 = runBotHands('PLO8', 30, 9002, 10);
  assert.ok(r2.avgMs < 5, `PLO8 avg ${r2.avgMs.toFixed(3)}ms`);
  assert.ok(r2.maxMs < 25, `PLO8 max ${r2.maxMs.toFixed(2)}ms`);
});

// ---------------------------------------------------------------------------
// ctx.skill: 'casual' | 'standard' | 'pro' (design.md §12)
// ---------------------------------------------------------------------------
const SKILL_LIST = ['casual', 'standard', 'pro'];

test('bot: ctx.skill defaults to standard, unknown values fall back, and each skill is deterministic + legal', () => {
  assert.deepEqual(SKILLS, ['casual', 'standard', 'pro']);
  for (const k of SKILL_LIST) assert.equal(typeof SKILL_MODS[k], 'object');
  const t = huFlop({ heroHole: ['2c', '3d'], botHole: ['Ah', 'Kh'], board: ['Qh', 'Jh', 'Th', '4s', '5d'], seed: 31 });
  const st = t.getState();
  for (const p of BOTS.slice(0, 14)) {
    const mk = (skill) => new Bot(p, 'Bot1').decide(st, st.legal, {
      handNo: 1, street: 'flop', bigBlind: 1, rng: mulberry32(555), hole: C(['Ah', 'Kh']), ...(skill === undefined ? {} : { skill }),
    });
    const base = mk(undefined);
    const std = mk('standard');
    const bogus = mk('godmode');
    assert.deepEqual(base, std, `${p.name}: default skill === standard`);
    assert.deepEqual(bogus, std, `${p.name}: unknown skill falls back to standard`);
    for (const skill of SKILL_LIST) {
      const a = mk(skill);
      const b = mk(skill);
      assert.deepEqual(a, b, `${p.name} ${skill} deterministic`);
      assert.ok(legalOk(st.legal, a), `${p.name} ${skill} legal ${JSON.stringify(a)}`);
    }
  }
  // casual and pro really change decisions compared to standard
  let diffs = 0;
  for (const p of BOTS) {
    for (let seed = 1; seed <= 6; seed++) {
      const run = (skill) => new Bot(p, 'Bot1').decide(st, st.legal, {
        handNo: 1, street: 'flop', bigBlind: 1, hole: C(['Ah', 'Kh']), rng: mulberry32(seed * 37), skill,
      });
      const s1 = JSON.stringify(run('standard'));
      if (s1 !== JSON.stringify(run('casual'))) diffs++;
      if (s1 !== JSON.stringify(run('pro'))) diffs++;
    }
  }
  assert.ok(diffs > 10, `skills change decisions (${diffs} differences)`);
});

const SKILL_MARGINAL_HANDS = ['K9o', 'QTs', 'A8o', '76s', 'J9s', 'T8s', 'K7s', 'Q9o', 'A5s', '87s', 'KJo', 'QJo', 'ATo', 'KTo', 'Q8s', 'J8s'];
function skillPreflopStats(skill, { facingRaise = false, seeds = 3 } = {}) {
  const stats = { fold: 0, call: 0, raise: 0, n: 0, raiseSum: 0 };
  for (const hStr of SKILL_MARGINAL_HANDS) {
    const hole = C([hStr[0] + 's', hStr[1] + (hStr[2] === 's' ? 's' : 'd')]);
    for (const p of BOTS) {
      for (let seed = 1; seed <= seeds; seed++) {
        const t = new PokerTable({ variant: 'NLHE', seats: mkSeats(6, 100), blinds: { sb: 0.5, bb: 1 }, rng: mulberry32(5) });
        t.startHand();
        if (facingRaise) t.act(3, 'raise', 3);
        const actor = t.getState().actor;
        t.seats[actor].hole = hole;
        const st = t.getState();
        const d = new Bot(p, 'Bot' + actor).decide(st, st.legal, {
          handNo: 1, street: 'preflop', bigBlind: 1, skill, rng: mulberry32(seed * 1009 + hStr.length * 31 + actor), hole,
        });
        assert.ok(legalOk(st.legal, d), `${p.name} ${skill} preflop legal ${JSON.stringify(d)}`);
        stats[d.action]++;
        stats.n++;
        if (d.action === 'raise') stats.raiseSum += d.amount;
      }
    }
  }
  return stats;
}

test('bot: skill preflop — casual is looser and more passive, pro is tighter, sizes grow with skill', () => {
  const c = skillPreflopStats('casual');
  const s = skillPreflopStats('standard');
  const p = skillPreflopStats('pro');
  assert.ok(c.fold / c.n < s.fold / s.n - 0.1, `casual folds less than standard (${(c.fold / c.n).toFixed(2)} vs ${(s.fold / s.n).toFixed(2)})`);
  assert.ok(s.fold / s.n < p.fold / p.n - 0.05, `standard folds less than pro (${(s.fold / s.n).toFixed(2)} vs ${(p.fold / p.n).toFixed(2)})`);
  assert.ok(c.call / c.n > s.call / s.n, 'casual calls more often');
  assert.ok(s.call / s.n > p.call / p.n, 'pro calls less often than standard');
  const cAgg = c.raise / (c.call + c.raise);
  const sAgg = s.raise / (s.call + s.raise);
  const pAgg = p.raise / (p.call + p.raise);
  assert.ok(cAgg < sAgg, `casual is more passive than standard (${cAgg.toFixed(2)} vs ${sAgg.toFixed(2)})`);
  assert.ok(cAgg < pAgg, `casual is more passive than pro (${cAgg.toFixed(2)} vs ${pAgg.toFixed(2)})`);
  const cAvg = c.raiseSum / c.raise;
  const sAvg = s.raiseSum / s.raise;
  const pAvg = p.raiseSum / p.raise;
  assert.ok(pAvg > sAvg + 0.05, `pro opens bigger than standard (${pAvg.toFixed(2)} vs ${sAvg.toFixed(2)})`);
  assert.ok(sAvg > cAvg + 0.05, `standard opens bigger than casual (${sAvg.toFixed(2)} vs ${cAvg.toFixed(2)})`);

  const cf = skillPreflopStats('casual', { facingRaise: true });
  const sf = skillPreflopStats('standard', { facingRaise: true });
  const pf = skillPreflopStats('pro', { facingRaise: true });
  assert.ok(cf.fold / cf.n < sf.fold / sf.n - 0.1, `casual folds less to raises (${(cf.fold / cf.n).toFixed(2)} vs ${(sf.fold / sf.n).toFixed(2)})`);
  assert.ok(sf.fold / sf.n < pf.fold / pf.n - 0.03, `pro folds more to raises (${(sf.fold / sf.n).toFixed(2)} vs ${(pf.fold / pf.n).toFixed(2)})`);
  assert.ok(cf.call / cf.n > sf.call / cf.n, 'casual calls raises more often');
  // casual's extra mistakes show up: AA is not always raised
  let casualAaRaise = 0;
  let stdAaRaise = 0;
  let proAaRaise = 0;
  let n = 0;
  for (const p2 of BOTS) {
    for (let seed = 1; seed <= 4; seed++) {
      const mk = (skill) => {
        const t = new PokerTable({ variant: 'NLHE', seats: mkSeats(6, 100), blinds: { sb: 0.5, bb: 1 }, rng: mulberry32(5) });
        t.startHand();
        t.seats[3].hole = C(['As', 'Ad']);
        const st = t.getState();
        return new Bot(p2, 'Bot3').decide(st, st.legal, { handNo: 1, street: 'preflop', bigBlind: 1, skill, rng: mulberry32(seed * 53 + p2.name.length), hole: C(['As', 'Ad']) });
      };
      const a = mk('casual');
      const b = mk('standard');
      const d = mk('pro');
      assert.ok(legalOk(t0Legal(), a));
      if (a.action === 'raise') casualAaRaise++;
      if (b.action === 'raise') stdAaRaise++;
      if (d.action === 'raise') proAaRaise++;
      n++;
    }
  }
  function t0Legal() { return { actions: ['fold', 'call', 'raise'], canFold: true, canCheck: false, canCall: true, callAmount: 1, canRaise: true, isRaiseOpen: true, minRaiseTo: 2, maxRaiseTo: 100 }; }
  assert.equal(stdAaRaise, n, 'standard always raises AA preflop');
  assert.equal(proAaRaise, n, 'pro always raises AA preflop');
  assert.ok(casualAaRaise < n * 0.97 && casualAaRaise > n * 0.5, `casual makes occasional mistakes with AA (${casualAaRaise}/${n})`);
});

function huAtStreet(board5, botHole, { toStreet = 'flop', heroBetOnTarget = null } = {}) {
  const seats = mkSeats(2, 100);
  const t = new PokerTable({ variant: 'NLHE', seats, blinds: { sb: 0.5, bb: 1 }, rng: mulberry32(9) });
  t.startHand();
  rigHoles(t, { 0: ['2c', '3d'], 1: botHole });
  rigBoard(t, board5);
  t.act(0, 'call');
  t.act(1, 'check');
  const streets = ['flop', 'turn', 'river'];
  const targetIdx = streets.indexOf(toStreet);
  for (let s = 0; s < targetIdx; s++) {
    t.act(1, 'check');
    t.act(0, 'check');
  }
  if (heroBetOnTarget !== null) {
    t.act(1, 'check');
    t.act(0, 'raise', heroBetOnTarget);
  }
  return t.getState();
}
function skillPostStats(skill, baseState, hole, seeds = 8) {
  const res = { fold: 0, call: 0, raise: 0, check: 0, raiseSum: 0, n: 0 };
  for (const p of BOTS) {
    for (let seed = 1; seed <= seeds; seed++) {
      const st = JSON.parse(JSON.stringify(baseState));
      st.seats[st.actor].hole = C(hole);
      const d = new Bot(p, 'Bot1').decide(st, st.legal, {
        handNo: 1, street: st.street, bigBlind: 1, skill, rng: mulberry32(seed * 7919 + 13), hole: C(hole),
      });
      assert.ok(legalOk(st.legal, d), `${p.name} ${skill} postflop legal ${JSON.stringify(d)}`);
      res[d.action]++;
      res.n++;
      if (d.action === 'raise') res.raiseSum += d.amount;
    }
  }
  return res;
}

test('bot: skill postflop — casual calls too much with weak hands, pro folds; sizing grows with skill', () => {
  // strong top pair on the flop, bot first to act (check or bet)
  const strongState = huAtStreet(['As', '7c', '2d', '4h', '9s'], ['Ah', 'Kd'], { toStreet: 'flop' });
  assert.equal(strongState.street, 'flop');
  assert.equal(strongState.actor, 1);
  const sc = skillPostStats('casual', strongState, ['Ah', 'Kd']);
  const ss = skillPostStats('standard', strongState, ['Ah', 'Kd']);
  const sp = skillPostStats('pro', strongState, ['Ah', 'Kd']);
  const avgC = sc.raiseSum / sc.raise;
  const avgS = ss.raiseSum / ss.raise;
  const avgP = sp.raiseSum / sp.raise;
  assert.ok(avgP > avgS + 0.05, `pro sizes bigger than standard (${avgP.toFixed(3)} vs ${avgS.toFixed(3)})`);
  assert.ok(avgS > avgC + 0.12, `standard sizes bigger than casual (${avgS.toFixed(3)} vs ${avgC.toFixed(3)})`);
  assert.ok(sc.raise / sc.n < ss.raise / ss.n, `casual bets strong hands less often (${(sc.raise / sc.n).toFixed(2)} vs ${(ss.raise / ss.n).toFixed(2)})`);
  assert.ok(sp.raise / sp.n > 0.6, 'pro bets strong hands consistently');

  // trash facing a big bet on the flop: pot 5 (2 preflop + hero bet 3), call 3 -> pot odds 0.375
  const weakState = huAtStreet(['Ks', 'Qd', '3s', '9c', '4h'], ['7c', '2d'], { toStreet: 'flop', heroBetOnTarget: 3 });
  assert.equal(weakState.street, 'flop');
  assert.equal(weakState.legal.callAmount, 3);
  assert.equal(weakState.pot, 5);
  const wc = skillPostStats('casual', weakState, ['7c', '2d']);
  const ws = skillPostStats('standard', weakState, ['7c', '2d']);
  const wp = skillPostStats('pro', weakState, ['7c', '2d']);
  assert.ok(wc.fold / wc.n < 0.7, `casual calls too much (fold rate ${(wc.fold / wc.n).toFixed(2)})`);
  assert.ok(wc.call / wc.n > 0.25, `casual calls with trash often (${(wc.call / wc.n).toFixed(2)})`);
  assert.ok(ws.fold / ws.n > 0.85, `standard folds trash (${(ws.fold / ws.n).toFixed(2)})`);
  assert.ok(wp.fold / wp.n > 0.9, `pro folds trash (${(wp.fold / wp.n).toFixed(2)})`);
  assert.ok(wp.fold / wp.n > wc.fold / wc.n + 0.3, 'pro folds far more than casual');
});

test('bot: skill bluffs — pro bluffs more on the river, casual rarely', () => {
  const riverState = huAtStreet(['Ks', 'Qd', '7s', '9c', '4h'], ['3c', '2d'], { toStreet: 'river' });
  assert.equal(riverState.street, 'river');
  assert.equal(riverState.board.length, 5);
  assert.equal(riverState.legal.canCheck, true);
  const c = skillPostStats('casual', riverState, ['3c', '2d']);
  const s = skillPostStats('standard', riverState, ['3c', '2d']);
  const p = skillPostStats('pro', riverState, ['3c', '2d']);
  const cb = c.raise / c.n;
  const sb = s.raise / s.n;
  const pb = p.raise / p.n;
  assert.ok(cb < 0.12, `casual bluffs rarely (${(cb * 100).toFixed(1)}%)`);
  assert.ok(pb > cb + 0.02, `pro bluffs more than casual (${(pb * 100).toFixed(1)}% vs ${(cb * 100).toFixed(1)}%)`);
  assert.ok(pb >= sb, `pro bluffs at least as often as standard (${(pb * 100).toFixed(1)}% vs ${(sb * 100).toFixed(1)}%)`);
  assert.ok(pb > 0.08 && pb < 0.3, `pro bluff frequency is sensible (${(pb * 100).toFixed(1)}%)`);
});

test('bot: all three skills self-play legally and quickly in NLHE and PLO8', () => {
  for (const skill of SKILL_LIST) {
    for (const variant of ['NLHE', 'PLO8']) {
      const seed = 6000 + skill.length * 11 + variant.length;
      const rng = mulberry32(seed);
      const personas = pickBotPersonas(6, rng);
      const seats = personas.map((p, i) => ({ name: p.name, stack: 100, isHero: i === 0, botId: p.name }));
      const t = new PokerTable({ variant, seats, blinds: { sb: 0.5, bb: 1 }, rng });
      const bots = personas.map((p, i) => new Bot(p, p.name, mulberry32(seed + i)));
      const holes = new Map();
      t.on('hole', (e) => holes.set(e.seat, e.cards));
      t.on('handStart', () => holes.clear());
      let hands = 0;
      let decisions = 0;
      let totalMs = 0;
      const actions = { fold: 0, check: 0, call: 0, raise: 0 };
      while (hands < 10) {
        if (!t.startHand()) {
          for (const s of t.seats) if (s.occupied && s.stack < 1) s.stack = 100;
          continue;
        }
        let guard = 0;
        while (!t.handOver) {
          if (++guard > 400) throw new Error(`stuck (${skill}/${variant})`);
          const st = t.getState();
          const seat = st.actor;
          const t0 = performance.now();
          const d = bots[seat].decide(st, st.legal, {
            handNo: st.handNo, street: st.street, bigBlind: 1, rng: mulberry32(seed + decisions * 17 + seat), skill, hole: holes.get(seat),
          });
          totalMs += performance.now() - t0;
          decisions++;
          assert.ok(legalOk(st.legal, d), `${skill}/${variant} illegal ${JSON.stringify(d)} vs ${JSON.stringify(st.legal)}`);
          actions[d.action]++;
          t.act(seat, d.action, d.amount);
        }
        hands++;
        assert.equal(t.getState().pot, 0, `${skill}/${variant} pot cleared`);
      }
      assert.equal(hands, 10, `${skill}/${variant} hands`);
      assert.ok(decisions > 60, `${skill}/${variant} decisions ${decisions}`);
      assert.ok(actions.raise > 0 && actions.call > 0 && actions.fold > 0, `${skill}/${variant} action mix ${JSON.stringify(actions)}`);
      assert.ok(totalMs / decisions < 5, `${skill}/${variant} avg ${(totalMs / decisions).toFixed(3)}ms`);
    }
  }
});
