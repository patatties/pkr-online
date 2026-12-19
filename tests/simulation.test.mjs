// simulation.test.mjs — bot self-play: 500-hand NLHE run plus every variant.
// Proves chip conservation at every step, no exceptions, legal actions only,
// hidden hole cards before showdown, pot/stack invariants, sane summaries.
import test from 'node:test';
import assert from 'node:assert/strict';
import { PokerTable, r2 } from '../app/js/engine/table.js';
import { Bot } from '../app/js/engine/bot.js';
import { pickBotPersonas, BOTS } from '../app/js/engine/botData.js';
import { SitAndGo } from '../app/js/engine/tournament.js';
import { mulberry32 } from '../app/js/engine/cards.js';
import { VARIANTS } from '../app/js/engine/variants.js';

const EPS = 1e-6;

function validateDecision(legal, d) {
  assert.ok(d && typeof d.action === 'string', 'decision has action');
  assert.ok(legal.actions.includes(d.action), `illegal action ${JSON.stringify(d)} vs ${JSON.stringify(legal.actions)}`);
  if (d.action === 'raise') {
    assert.ok(legal.canRaise, 'raise only when canRaise');
    assert.ok(Number.isFinite(d.amount), 'raise has numeric amount');
    assert.ok(d.amount >= legal.minRaiseTo - 1e-9, `raise ${d.amount} >= min ${legal.minRaiseTo}`);
    assert.ok(d.amount <= legal.maxRaiseTo + 1e-9, `raise ${d.amount} <= max ${legal.maxRaiseTo}`);
  }
}

/**
 * Run a bot self-play session on one table.
 * opts: {variant, hands, seats, stack, blinds, ante, seed, rebuyTo, sng}
 */
function selfPlay(opts) {
  const {
    variant = 'NLHE', hands = 100, seatCount = 6, stack = 200, blinds = { sb: 0.5, bb: 1 }, ante = 0,
    seed = 1, rebuyTo = stack, sng = null, heroControl = false,
  } = opts;
  const rng = mulberry32(seed);
  const personas = pickBotPersonas(seatCount, rng);
  const seats = personas.map((p, i) => ({ name: p.name, stack, isHero: i === 0, botId: p.name, flag: p.flag, avatar: p.avatar }));
  const t = new PokerTable({ variant, seats, blinds, ante, rng });
  const bots = personas.map((p, i) => new Bot(p, p.name, mulberry32(seed * 13 + i * 7 + 1)));

  let bank = r2(t.seats.reduce((a, s) => a + s.stack, 0)); // total chips in the system incl. rebuys
  const stats = {
    hands: 0, decisions: 0, showdowns: 0, foldWins: 0, splits: 0,
    actions: { fold: 0, check: 0, call: 0, raise: 0 },
    allInActions: 0, sidePots: 0, maxPot: 0, maxSeatsUsed: seatCount,
  };
  const holes = new Map();
  let showdownThisHand = false;
  let handEndSeen = null;
  t.on('handStart', () => { holes.clear(); showdownThisHand = false; handEndSeen = null; });
  t.on('hole', (e) => holes.set(e.seat, e.cards));
  t.on('showdown', (e) => {
    showdownThisHand = true;
    stats.showdowns++;
    if (e.pots.length > 1) stats.sidePots++;
  });
  t.on('handEnd', (e) => { handEndSeen = e; });

  const totalNow = () => r2(t.seats.reduce((a, s) => a + (s.occupied ? s.stack : 0), 0) + t.pot);

  let guard = 0;
  while (stats.hands < hands && guard++ < hands * 30) {
    if (sng) {
      const lv = sng.levelForHand(stats.hands + 1);
      t.setBlinds({ sb: lv.sb, bb: lv.bb }, lv.ante);
    }
    const started = t.startHand();
    if (!started) {
      if (sng) break; // single-table tournament: fewer than 2 players left with chips
      // refill busted seats for cash-style runs so the simulation reaches its hand target
      let refilled = false;
      for (const s of t.seats) {
        if (s.occupied && s.stack < t.blinds.bb) {
          const add = r2(rebuyTo - s.stack);
          s.stack = rebuyTo;
          bank = r2(bank + add);
          refilled = true;
        }
      }
      if (!refilled) break;
      continue;
    }
    // mid-hand invariants after the deal
    let st = t.getState();
    assert.equal(st.handOver, false);
    assert.equal(Math.abs(totalNow() - bank) < EPS, true, `chips conserved after deal (${totalNow()} vs ${bank})`);
    assert.equal(st.seats.filter((s) => s.hole !== null && !s.isHero).length, 0, 'non-hero hole cards hidden at hand start');

    let steps = 0;
    while (!t.handOver) {
      if (++steps > 600) throw new Error(`hand did not finish (${variant} hand ${st.handNo})`);
      st = t.getState();
      const actor = st.actor;
      const legal = st.legal;
      assert.ok(actor !== null && legal !== null, 'actor + legal while hand is running');
      assert.deepEqual(legal, t.legalFor(actor), 'state.legal matches legalFor(actor)');
      // pot and pot layers
      const potSum = r2(st.pots.reduce((a, p) => a + p.amount, 0));
      assert.equal(Math.abs(potSum - st.pot) < 0.005 || st.pot === 0, true, `pots sum ${potSum} vs pot ${st.pot}`);
      // chips: occupied stacks + pot (+ ghost chips are in pot) === bank
      assert.equal(Math.abs(totalNow() - bank) < EPS, true, `chips conserved mid-hand (${totalNow()} vs ${bank})`);
      // hidden cards until showdown
      for (const s of st.seats) {
        if (!s.empty && !s.isHero && s.hole !== null) {
          assert.equal(showdownThisHand, true, 'non-hero hole visible only after showdown');
        }
        assert.ok(s.stack >= 0, 'no negative stacks');
        assert.ok(['active', 'folded', 'allin', 'out', 'sitout'].includes(s.status), `status ${s.status}`);
      }
      // our 'bank' baseline has to include ghost chips (removed players' committed chips are in the pot)
      const bot = bots[actor];
      assert.ok(bot, `bot exists for seat ${actor}`);
      const d = bot.decide(st, legal, {
        handNo: st.handNo,
        street: st.street,
        bigBlind: t.blinds.bb,
        heroName: 'Hero',
        rng: mulberry32(seed * 7919 + stats.decisions * 17 + actor * 3 + 1),
        hole: holes.get(actor),
      });
      validateDecision(legal, d);
      stats.decisions++;
      stats.actions[d.action]++;
      if (d.action === 'raise' && legal.raiseUnit) {
        const k = (d.amount - st.currentBet) / legal.raiseUnit;
        assert.ok(Math.abs(k - Math.round(k)) < 1e-6, `limit raise on the grid (${d.amount}, unit ${legal.raiseUnit})`);
      }
      if (legal.canCall && legal.callAmount >= (st.seats[actor].stack + 0.0001) && d.action === 'call') stats.allInActions++;
      if (d.action === 'raise' && d.amount === legal.maxRaiseTo && st.seats[actor].stack + st.seats[actor].bet <= legal.maxRaiseTo + 0.001) stats.allInActions++;
      t.act(actor, d.action, d.amount);
    }

    // hand finished
    stats.hands++;
    st = t.getState();
    assert.equal(st.handOver, true);
    assert.equal(st.pot, 0, 'pot paid out');
    assert.equal(st.street, 'idle');
    assert.equal(st.actor, null);
    assert.equal(st.legal, null);
    assert.equal(Math.abs(totalNow() - bank) < EPS, true, `chips conserved after handEnd (${totalNow()} vs ${bank})`);
    assert.ok(handEndSeen, 'handEnd event fired');
    assert.equal(handEndSeen.handNo, st.handNo);
    assert.equal(typeof handEndSeen.summary, 'string');
    assert.ok(handEndSeen.summary.length > 0, 'summary text present');
    assert.equal(handEndSeen.wentToShowdown, showdownThisHand);
    const winSum = r2(handEndSeen.winners.reduce((a, w) => a + w.amount, 0));
    assert.ok(winSum > 0, 'someone wins chips');
    assert.ok(handEndSeen.winners.every((w) => w.seat >= 0 && w.seat < t.maxSeats && w.amount > 0));
    for (let i = 0; i < t.maxSeats; i++) {
      assert.equal(handEndSeen.stacks[i], t.seats[i].occupied ? t.seats[i].stack : null, 'stacks snapshot matches');
    }
    if (!showdownThisHand) stats.foldWins++;
    if (handEndSeen.winners.length > 1) stats.splits++;
    stats.maxPot = Math.max(stats.maxPot, winSum);

    // rebuy short stacks (cash style) or remove busted players (SNG style)
    if (sng) {
      for (let i = 0; i < t.maxSeats; i++) {
        const s = t.seats[i];
        if (s.occupied && s.stack <= 0) t.removePlayer(i);
      }
      const left = t.seats.filter((s) => s.occupied).length;
      if (left < 2) break;
    } else {
      for (const s of t.seats) {
        if (s.occupied && s.stack < t.blinds.bb) {
          const add = r2(rebuyTo - s.stack);
          s.stack = rebuyTo;
          bank = r2(bank + add);
        }
      }
    }
  }
  return { stats, t, bank, total: totalNow() };
}

test('simulation: 500-hand NLHE bot self-play — chips conserved, no exceptions, every action used', () => {
  const start = Date.now();
  const r = selfPlay({ variant: 'NLHE', hands: 500, seatCount: 6, stack: 200, blinds: { sb: 0.5, bb: 1 }, seed: 20260001 });
  const ms = Date.now() - start;
  assert.equal(r.stats.hands, 500, 'exactly 500 hands played');
  assert.ok(r.stats.decisions > 3000, `decisions ${r.stats.decisions}`);
  assert.equal(Math.abs(r.total - r.bank) < EPS, true, 'chips conserved at the end');
  assert.ok(r.stats.showdowns > 40, `showdowns ${r.stats.showdowns}`);
  assert.ok(r.stats.foldWins > 20, `fold wins ${r.stats.foldWins}`);
  for (const a of ['fold', 'check', 'call', 'raise']) {
    assert.ok(r.stats.actions[a] > 50, `action ${a} used (${r.stats.actions[a]})`);
  }
  assert.ok(r.stats.allInActions > 0, 'all-in situations happened');
  assert.ok(r.stats.maxPot > 20, `big pots happened (${r.stats.maxPot})`);
  assert.ok(ms < 30000, `500-hand sim completes quickly (${ms}ms)`);
  // table is still healthy and the next hand can start
  assert.equal(r.t.startHand(), true);
  assert.equal(r.t.getState().handNo, 501);
});

test('simulation: every variant self-plays with full conservation (NLHE, PLHE, FLHE, PLO, PLO8, FLO)', () => {
  for (const variant of Object.keys(VARIANTS)) {
    const r = selfPlay({
      variant, hands: 60, seatCount: 6, stack: 150,
      blinds: variant.startsWith('FL') || variant === 'FLO' ? { sb: 1, bb: 2 } : { sb: 0.5, bb: 1 },
      ante: variant === 'PLO8' ? 0.1 : 0,
      seed: 5000 + variant.length * 19,
    });
    assert.equal(r.stats.hands, 60, `${variant}: 60 hands`);
    assert.ok(r.stats.decisions > 250, `${variant}: decisions ${r.stats.decisions}`);
    assert.equal(Math.abs(r.total - r.bank) < EPS, true, `${variant}: chips conserved`);
    assert.ok(r.stats.showdowns > 0, `${variant}: showdowns happened`);
  }
});

test('simulation: 10-max table, antes and heads-up self-play stay consistent', () => {
  const big = selfPlay({ variant: 'NLHE', hands: 40, seatCount: 10, stack: 100, blinds: { sb: 1, bb: 2 }, ante: 0.2, seed: 7001 });
  assert.equal(big.stats.hands, 40);
  assert.equal(Math.abs(big.total - big.bank) < EPS, true);
  assert.equal(big.t.getState().seats.length, 10);

  const hu = selfPlay({ variant: 'NLHE', hands: 80, seatCount: 2, stack: 100, blinds: { sb: 0.5, bb: 1 }, seed: 7002 });
  assert.equal(hu.stats.hands, 80);
  assert.equal(Math.abs(hu.total - hu.bank) < EPS, true);
  // heads-up: the button is always the small blind
  const st = hu.t.getState();
  assert.equal(st.sbSeat, st.button);

  const plo8 = selfPlay({ variant: 'PLO8', hands: 40, seatCount: 2, stack: 100, blinds: { sb: 0.5, bb: 1 }, seed: 7003 });
  assert.equal(plo8.stats.hands, 40);
  assert.equal(Math.abs(plo8.total - plo8.bank) < EPS, true);
});

test('simulation: Sit & Go with rising blinds and antes (bot self-play, conservation, eliminations)', () => {
  const sng = new SitAndGo({ variant: 'NLHE', seats: 6, startStack: 1500, buyIn: 5.5 });
  const r = selfPlay({
    variant: 'NLHE', hands: 400, seatCount: 6, stack: 1500,
    blinds: { sb: 10, bb: 20 }, ante: 0, seed: 8008, sng,
  });
  assert.ok(r.stats.hands >= 10, `hands played ${r.stats.hands}`);
  assert.ok(r.stats.hands <= 400);
  assert.equal(Math.abs(r.total - r.bank) < EPS, true, 'chips conserved (no rebuys in SNG)');
  // total chips = 6 x 1500 conserved among remaining seats
  assert.equal(r.total, 9000, 'all SNG chips still on the table');
  const occupied = r.t.seats.filter((s) => s.occupied).length;
  assert.ok(occupied >= 1);
  // the SNG schedule advanced as hands were played
  const lvEnd = sng.levelForHand(r.stats.hands);
  assert.ok(lvEnd.level >= 1);
  assert.deepEqual(sng.levelForHand(1), { level: 1, sb: 10, bb: 20, ante: 0 });
});

test('simulation: bots never crash or act illegally in random blinds/ante/stack configurations', () => {
  const configs = [
    { variant: 'NLHE', seats: 6, blinds: { sb: 0.05, bb: 0.1 }, ante: 0, stack: 10, seed: 9101 },
    { variant: 'PLHE', seats: 6, blinds: { sb: 0.5, bb: 1 }, ante: 0.1, stack: 40, seed: 9102 },
    { variant: 'FLHE', seats: 4, blinds: { sb: 2, bb: 4 }, ante: 0.5, stack: 30, seed: 9103 },
    { variant: 'PLO', seats: 5, blinds: { sb: 1, bb: 2 }, ante: 0, stack: 25, seed: 9104 },
    { variant: 'PLO8', seats: 6, blinds: { sb: 0.25, bb: 0.5 }, ante: 0.05, stack: 12, seed: 9105 },
    { variant: 'FLO', seats: 3, blinds: { sb: 1, bb: 2 }, ante: 0, stack: 20, seed: 9106 },
  ];
  for (const cfg of configs) {
    for (const p of [BOTS[0], BOTS[5], BOTS[12], BOTS[20]]) {
      assert.ok(p.name.length > 0);
    }
    const r = selfPlay({ ...cfg, hands: 25, seatCount: cfg.seats, stack: cfg.stack, rebuyTo: cfg.stack, seed: cfg.seed });
    assert.equal(r.stats.hands, 25, `${cfg.variant} ${cfg.blinds.sb}/${cfg.blinds.bb}: hands`);
    assert.equal(Math.abs(r.total - r.bank) < EPS, true, `${cfg.variant}: conservation`);
  }
});
