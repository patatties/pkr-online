// mtt-session.test.mjs — G1 (ante/pot amounts), G2 (no early winner/stack reveal), G3 (hero clock),
// G8 (active vs clock level, ante-only change, next-break data), G9 (list/result from the same final
// snapshot), G11 (all-in reveal ordering) against the real TableSession + PokerTable with stubs.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { makeSession, dealHand, waitHandDone, waitIdle, wait, lastInfo, closeAllSessions } from './mtt-helpers.mjs';

after(() => { closeAllSessions(); });

const r2 = (x) => Math.round((Number(x) || 0) * 100) / 100;

function heroRaises(to) {
  return (legal) => {
    if (legal && legal.canRaise) return { action: 'raise', amount: to != null ? to : legal.minRaiseTo };
    return { action: legal && legal.canCheck ? 'check' : 'fold' };
  };
}

// ── G1: video scenario — 5 players, ante 2500, blinds 12500/25000, raise to 50000, four folds ──
test('G1: antes are collected before the blinds; SB shows 12500, BB 25000; payout is exactly 75000', async () => {
  const { session, world, hud } = await makeSession({
    kind: 'mtt', seats: 5, entrants: 5, startStack: 500000,
    startStacks: [507384, 500000, 500000, 500000, 500000],
    blindSchedule: [{ level: 1, sb: 12500, bb: 25000, ante: 2500, secs: 300 }],
    blindScheduleAll: true,
  });
  const mid = {};
  let firstTurn = true;
  session.heroAuto = (legal, st) => {
    if (firstTurn) {
      firstTurn = false;
      mid.potAtTurn = world.potAmount;
      mid.worldBets = world.bets.slice();
      mid.labels = world.labels.slice();
      mid.streetBets = Array.from(session.streetBets.entries());
      mid.blinds = { ...session.blinds };
      mid.ante = session.ante;
      mid.heroBetFromSnapshot = st.seats[0].bet;
      mid.heroStackFromSnapshot = st.seats[0].stack;
    }
    return heroRaises(50000)(legal, st);
  };
  session.heroAutoDelay = 1;
  await dealHand(session);
  await waitHandDone(session);

  // antes collected into the pot before the blinds; SB/BB are street bets only
  assert.equal(mid.potAtTurn, 12500, '5 x 2500 antes are in the pot before any blind is shown');
  assert.equal(mid.worldBets[1], 12500, 'SB seat shows 12500 (not 12500+2500)');
  assert.equal(mid.worldBets[2], 25000, 'BB seat shows 25000 (not 25000+2500)');
  assert.equal(mid.worldBets[0] || 0, 0, 'hero has not posted a street bet yet');
  assert.deepEqual(mid.streetBets, [[1, 12500], [2, 25000]]);
  assert.equal(mid.ante, 2500);
  assert.equal(mid.blinds.bb, 25000);

  // the ante posts were animated as a separate group and collected before the blinds
  const log = world.log;
  const firstCollect = log.findIndex((e) => e[0] === 'collectBets');
  const firstBlindBet = log.findIndex((e, i) => i > firstCollect && e[0] === 'bet' && e[1] === 1);
  const anteBets = log.slice(0, firstCollect).filter((e) => e[0] === 'bet' && e[2] === 2500);
  assert.equal(anteBets.length, 5, 'five ante bets pushed before the first collect');
  assert.ok(firstCollect > 0 && firstBlindBet > firstCollect, 'antes collected before the SB/BB bets');
  assert.ok(log[firstCollect][1] === 12500, 'collectBets put 12500 (the antes) in the pot');
  assert.ok(log.some((e) => e[0] === 'setPot' && e[1] === 12500), 'pot pinned to the ante total before the blinds');

  // raise to 50,000 → four folds → engine refunds 25,000 → exact payout 75,000
  assert.equal(session.lastRefund, 25000, 'unmatched raise refunded back');
  assert.equal(session.lastWinInfo.amount, 75000);
  assert.equal(world.winInfo.amount, 75000, 'animated payout is the exact engine amount');
  assert.deepEqual(world.winInfo.winners, [0]);
  assert.equal(world.awardCalls.length, 1, 'payout happens once');
  const finalSt = session.table.getState();
  assert.equal(finalSt.seats[0].stack, 554884, 'hero: 507384 - 2500 - 50000 + 25000 refund + 75000 win');
  assert.equal(finalSt.seats[1].stack, 485000, 'SB: 500000 - 2500 - 12500');
  assert.equal(finalSt.seats[2].stack, 472500, 'BB: 500000 - 2500 - 25000');
  // no 15,000 / 27,500 / 97,500 anywhere in the animated bets / pot pins
  for (const e of world.log) {
    if (e[0] === 'bet') assert.ok(![15000, 27500].includes(e[2]), `no ante+blind bet animation (${e[2]})`);
    if (e[0] === 'awardPot') assert.notEqual(e[1], 97500);
  }
  // G9: the list and the hero panel show the same final stacks/bets as the engine
  const rows = hud.players;
  assert.equal(rows[0].stack, 554884);
  assert.equal(rows[0].bet, 0);
  assert.equal(rows[1].stack, 485000);
  assert.equal(rows[2].stack, 472500);
  assert.equal(hud.hero.seatLabel, 'Stack 554,884 · Seat 1');
  assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
  assert.ok(session.lastHand && /You win 75,000/.test(session.lastHand.text), session.lastHand && session.lastHand.text);
});

test('G1: with world.refundBet the unmatched 25,000 is returned before collectBets (pot never exceeds 75,000)', async () => {
  const { session, world } = await makeSession({
    kind: 'mtt', seats: 5, entrants: 5, startStack: 500000,
    startStacks: [507384, 500000, 500000, 500000, 500000],
    blindSchedule: [{ level: 1, sb: 12500, bb: 25000, ante: 2500, secs: 300 }],
  });
  const refunds = [];
  world.refundBet = (seat, to) => { refunds.push([seat, to]); world.bets[seat] = to; world.labels[seat] = to; world.log.push(['refundBet', seat, to]); };
  session.heroAuto = heroRaises(50000);
  session.heroAutoDelay = 1;
  await dealHand(session);
  await waitHandDone(session);
  assert.deepEqual(refunds, [[0, 25000]], 'refundBet(hero, 25000)');
  assert.equal(world.winInfo.amount, 75000);
  // pot at collectBets = 12500 + 12500 + 25000 + 25000
  const collect = world.log.filter((e) => e[0] === 'collectBets').pop();
  assert.equal(collect[1], 75000);
  assert.equal(session.table.getState().seats[0].stack, 554884);
});

// ── G2: the HUD must not reveal the winner or final stacks before handEnd ──
// Seed 2: hero (seat 0, 1000 chips) calls seat 1's preflop all-in and WINS the 2020 pot at showdown.
// Every HUD update before the handEnd banner (flop, turn, river, showdown) must still show the
// presented stack (0 after the all-in call), never the final 2,020.
test('G2 (hero wins): the HUD never shows the final stack / winner before handEnd', async () => {
  const { session, world, hud } = await makeSession({
    kind: 'mtt', seats: 5, entrants: 5, startStack: 1000, seed: 2,
    startStacks: [1000, 1000, 100000, 100000, 100000],
    blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 300 }],
  });
  session.bots.get(1).bot.decide = (st, legal) => (legal.canRaise ? { action: 'raise', amount: legal.maxRaiseTo } : { action: legal.canCall ? 'call' : 'fold' });
  for (const s of [2, 3, 4]) session.bots.get(s).bot.decide = () => ({ action: 'fold' });
  session.heroAuto = (legal) => (legal.canCall ? { action: 'call' } : legal.canCheck ? { action: 'check' } : { action: 'fold' });
  session.heroAutoDelay = 1;

  // snapshot what the HUD shows right after every presented non-handEnd handler
  const shown = [];
  const snap = (at) => shown.push({ at, label: hud.hero && hud.hero.seatLabel, row: hud.players[0] ? hud.players[0].stack : null, heroRow: hud.players[0] || null, banners: hud.banners.length, results: hud.results.length });
  for (const ev of ['handStart', 'blinds', 'hole', 'turn', 'acted', 'street', 'reveal', 'showdown']) {
    const orig = session.handlers[ev];
    session.handlers[ev] = async (p, s, pre) => { const r = await orig(p, s, pre); snap(ev); return r; };
  }
  await dealHand(session);
  await waitHandDone(session);

  assert.equal(session.table.getState().seats[0].stack, 2020, 'hero won the 2020 pot');
  assert.equal(session.lastWinInfo.amount, 2020);
  const before = shown.filter((x) => x.banners === 0 && x.results === 0);
  assert.ok(before.some((x) => x.at === 'street' && x.at !== 'banner'), 'streets were presented');
  assert.ok(before.some((x) => x.at === 'reveal'), 'all-in reveal presented before showdown');
  for (const x of before) {
    // the presented hero stack is 1000 (start) or 980 (after calling the BB) or 0 (all-in) — never the 2020 win
    assert.ok([1000, 980, 0].includes(x.row), `player list hero stack before handEnd must be the presented stack, got ${x.row} (${x.at})`);
    assert.ok(x.label === `Stack: ${x.row.toLocaleString('en-US')} · Seat 1` || x.label === `Stack ${x.row.toLocaleString('en-US')} · Seat 1`, `hero label before handEnd must match the presented stack ${x.row}, got "${x.label}" (${x.at})`);
  }
  // the reveal happened before the flop and the payout/result was only released at handEnd
  const resPanels = hud.results.filter((m) => /You win|You lose/.test(m.title || ''));
  assert.equal(resPanels.length, 1, 'exactly one result panel, at handEnd');
  assert.match(resPanels[0].title, /You win 2,020/);
  assert.equal(hud.players[0].stack, 2020, 'final stack released at handEnd');
  assert.equal(hud.hero.seatLabel, 'Stack 2,020 · Seat 1');
  assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
});

test('G2 (hero loses): final stack and winner are only shown from handEnd on', async () => {
  const { session, hud } = await makeSession({
    kind: 'mtt', seats: 5, entrants: 5, startStack: 1000, seed: 1,   // seed 1: hero loses the all-in
    startStacks: [1000, 1000, 100000, 100000, 100000],
    blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 300 }],
  });
  session.bots.get(1).bot.decide = (st, legal) => (legal.canRaise ? { action: 'raise', amount: legal.maxRaiseTo } : { action: legal.canCall ? 'call' : 'fold' });
  for (const s of [2, 3, 4]) session.bots.get(s).bot.decide = () => ({ action: 'fold' });
  session.heroAuto = (legal) => (legal.canCall ? { action: 'call' } : legal.canCheck ? { action: 'check' } : { action: 'fold' });
  session.heroAutoDelay = 1;
  const shown = [];
  for (const ev of ['turn', 'acted', 'street', 'reveal', 'showdown']) {
    const orig = session.handlers[ev];
    session.handlers[ev] = async (p, s, pre) => { const r = await orig(p, s, pre); shown.push({ at: ev, results: hud.results.length, text: null, row: hud.players[0] ? hud.players[0].stack : null, label: hud.hero && hud.hero.seatLabel }); return r; };
  }
  await dealHand(session);
  await waitHandDone(session);
  assert.equal(session.table.getState().seats[0].stack, 0, 'hero lost the all-in');
  for (const x of shown) {
    assert.equal(x.results, 0, 'no result panel before handEnd');
    assert.ok([1000, 980, 0].includes(x.row), `list stack ${x.row} at ${x.at} must be the presented stack`);
    assert.ok(!/win/i.test(String(x.label)), 'no win in the hero label');
  }
  const resPanels2 = hud.results.filter((m) => /You win|You lose|You folded/.test(m.title || ''));
  assert.equal(resPanels2.length, 1, 'exactly one result panel, at handEnd');
  assert.match(resPanels2[0].title, /You lose/);
  assert.equal(hud.players[0].stack, 0);
  assert.equal(hud.players[0].out, true);
  assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
});

// ── G9: list / result / seat stacks from the same final snapshot ──
test('G9: at handEnd the player list, hero panel and result text use the same final stacks (no stale bet in the list)', async () => {
  const { session, hud } = await makeSession({
    kind: 'mtt', seats: 5, entrants: 5, startStack: 50000,
    blindSchedule: [{ level: 1, sb: 100, bb: 200, ante: 20, secs: 300 }],
  });
  // everyone checks/calls to showdown: hero bet on the river is called
  session.bots.get(1).bot.decide = (st, legal) => (legal.canCheck ? { action: 'check' } : legal.canCall ? { action: 'call' } : { action: 'fold' });
  session.bots.get(2).bot.decide = () => ({ action: 'fold' });
  session.bots.get(3).bot.decide = () => ({ action: 'fold' });
  session.bots.get(4).bot.decide = () => ({ action: 'fold' });
  session.heroAuto = (legal, st) => (legal.canCheck ? { action: legal.canRaise && st && st.street === 'river' ? 'raise' : 'check', amount: legal.minRaiseTo } : legal.canCall ? { action: 'call' } : { action: 'fold' });
  session.heroAutoDelay = 1;
  await dealHand(session);
  await waitHandDone(session);
  const st = session.table.getState();
  assert.equal(st.handOver, true);
  // every visible row equals the engine's final stack, and no closed street bet is left in the list
  const rows = hud.players;
  for (let i = 0; i < 5; i++) {
    assert.equal(rows[i].stack, st.seats[i].stack, `row ${i} stack == engine`);
    assert.equal(rows[i].bet, 0, `row ${i} has no bet after hand end`);
  }
  assert.equal(rows[0].active, false, 'no active seat after hand end');
  assert.equal(hud.hero.seatLabel, `Stack ${st.seats[0].stack.toLocaleString('en-US')} · Seat 1`);
  assert.equal(hud.actionState, null, 'action panel state cleared');
  assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
});
