// mtt-field-session.test.mjs — G4 (position row / estimate in the session), G5 (elimination
// sequences through the real MttField inside TableSession: 30 entrants, 16 entrants, notices),
// G6 (world seats / HUD synchronised after bust + refill, ghost avatar removed), G18 (break due
// during an all-in run-out runs after the hand).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { makeSession, dealHand, waitHandDone, wait, lastInfo, closeAllSessions } from './mtt-helpers.mjs';

after(() => { closeAllSessions(); });

async function waitFor(fn, ms = 4000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (fn()) return true; await wait(2); }
  return false;
}

function beginHand(session) {
  session.applyBlinds();
  const st = session.table.getState();
  session.preHandStacks = st.seats.map((s) => (s && s.empty !== true ? Number(s.stack) || 0 : null));
  session.preHandHeroStack = session.preHandStacks[0] || 0;
  session.heroFolded = false;
  session.table.startHand();
}

function fadePolicy() {
  return (st, legal) => (legal.canCheck ? { action: 'check' } : legal.canCall ? { action: 'call' } : { action: 'fold' });
}

// ── G4 ──────────────────────────────────────────────────────────────────────
test('G4: final-table position 2/5 (video stacks) in the panel and during the next hand; estimate is labelled before the final table', async () => {
  const { session, hud } = await makeSession({
    kind: 'mtt', seats: 5, entrants: 5, startStack: 507384,
    startStacks: [507384, 1011006, 181768, 134948, 64894],
    blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 300 }],
  });
  for (const s of [1, 2, 3, 4]) session.bots.get(s).bot.decide = () => ({ action: 'fold' });
  session.heroAuto = null;
  assert.equal(lastInfo(session, 'Position'), '2/5 (5)', 'video stacks → hero 2/5 on the final table');
  assert.equal(session.mttPosition().estimate, false);

  // hand 1: hero (button) folds; the big blind takes the blinds — hero stays 2nd
  beginHand(session);
  assert.ok(await waitFor(() => !!session.waitingHero), 'hero turn hand 1');
  assert.equal(lastInfo(session, 'Position'), '2/5 (5)', 'position while playing the hand');
  assert.equal(session.heroAct('fold'), true);
  assert.ok(await waitHandDone(session));
  assert.equal(session.table.getState().seats[2].stack, 181778, 'BB won the blinds');
  assert.equal(session.mttPosition().place, 2, 'settled stacks keep hero 2nd');
  // hand 2 (the NEXT hand): live stacks have moved (blinds posted) but position still 2/5
  beginHand(session);
  assert.ok(await waitFor(() => !!session.waitingHero), 'hero turn hand 2');
  assert.equal(lastInfo(session, 'Position'), '2/5 (5)', 'position during the next hand');
  assert.equal(session.mttPosition().of, 5);
  assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
  session.closed = true; clearTimeout(session.nextHandTimer); session.stopHeroTimer();
});

test('G4: before the final table the position is an explicitly labelled estimate', async () => {
  const { session } = await makeSession({
    kind: 'mtt', seats: 5, entrants: 12, startStack: 3000,
    blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 300 }],
  });
  assert.equal(session.mttFieldModel.outsiders, 7);
  const pos = session.mttPosition();
  assert.equal(pos.estimate, true);
  assert.equal(pos.of, 12);
  assert.match(lastInfo(session, 'Position'), /^est\. \d+\/12 \(12\)$/);
  // header sub also labels the estimate
  const sub = session.hud.headers[session.hud.headers.length - 1][1];
  assert.match(sub, /Est\. \d+\/12/);
});

// ── G5 ──────────────────────────────────────────────────────────────────────
async function playFastTournament(session, maxHands = 40) {
  session.clockPerHand = 300;                    // one blind level per hand
  session.heroAuto = () => ({ action: 'fold' });
  session.heroAutoDelay = 1;
  for (const [seat, b] of session.bots.entries()) if (b && b.bot) b.bot.decide = () => ({ action: 'fold' });
  let hands = 0;
  while (hands < maxHands && !session.finished && !session.closed) {
    if (!session.table.getState().handOver) break;
    await dealHand(session);
    await waitHandDone(session);
    hands += 1;
    if (session.mttElims.length && session.finished) break;
  }
  return hands;
}

test('G5: 30-entrant session — first finish is 30th, unique places, prize only in the money', async () => {
  const { session, hud, mtt } = await makeSession({
    kind: 'mtt', seats: 10, entrants: 30, startStack: 3000,
    startStacks: [1000000, 3000, 3000, 3000, 3000, 3000, 3000, 3000, 3000, 3000],
    blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 300 }],
  });
  // use the production structure so the blinds escalate realistically
  const { buildBlindSchedule } = await import('../app/js/engine/tournament.js');
  session.mtt.blindSchedule = buildBlindSchedule('normal', 300);
  session.mtt._endsCache = null;
  session.clockPerHand = 300;
  for (const [seat, b] of session.bots.entries()) if (b && b.bot) b.bot.decide = () => ({ action: 'fold' });
  session.heroAuto = () => ({ action: 'fold' });
  session.heroAutoDelay = 1;
  let hands = 0;
  while (hands < 30 && !session.finished && !session.closed) {
    await dealHand(session);
    await waitHandDone(session);
    hands += 1;
    if (session.mttElims.length >= 4) break;
  }
  const elims = session.mttElims.slice();
  assert.ok(hands >= 1);
  assert.ok(elims.length >= 3, `some eliminations happened (${elims.length})`);
  assert.equal(elims[0].place, 30, 'first elimination is 30th, not 20th');
  const places = elims.map((e) => e.place);
  assert.equal(new Set(places).size, places.length, 'no place processed twice');
  const sorted = places.slice().sort((a, b) => b - a);
  assert.deepEqual(places, sorted, 'places come in descending order');
  for (let i = 0; i < places.length; i++) assert.equal(places[i], 30 - i, 'contiguous from 30th');
  const dbg = session.getDebugState();
  assert.equal(dbg.field.entrants, 30);
  assert.equal(dbg.field.outsiders + dbg.field.localAlive, dbg.field.totalRemaining);
  assert.equal(dbg.outsiderBusts, elims.filter((e) => e.origin === 'outside').length);
  for (const e of elims) {
    assert.ok(e.name && typeof e.name === 'string');
    assert.ok(e.origin === 'local' || e.origin === 'outside');
    assert.equal(e.prize, e.place <= mtt.paidPlaces ? mtt.prizeFor(e.place) : 0, `prize for place ${e.place}`);
  }
  // every local bust got the same announcement as an outsider (chat line + notice), not only a voice
  const local = elims.filter((e) => e.origin === 'local');
  for (const e of local) {
    const re = new RegExp(`${e.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} finished ${e.place}(st|nd|rd|th)`);
    assert.ok(hud.chat.some((c) => c.kind === 'sys' && re.test(c.text)), `chat line for local bust ${e.name}`);
    assert.ok(hud.notices.some((n) => re.test(n.text)), `notice for local bust ${e.name}`);
  }
  assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
  session.closed = true; clearTimeout(session.nextHandTimer); session.stopHeroTimer();
});

test('G5: 16-entrant session — external eliminations occur and start at 16th', async () => {
  const { session, mtt } = await makeSession({
    kind: 'mtt', seats: 10, entrants: 16, startStack: 3000,
    startStacks: [1000000, 3000, 3000, 3000, 3000, 3000, 3000, 3000, 3000, 3000],
    blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 300 }],
  });
  const { buildBlindSchedule } = await import('../app/js/engine/tournament.js');
  session.mtt.blindSchedule = buildBlindSchedule('normal', 300);
  session.mtt._endsCache = null;
  session.clockPerHand = 300;
  for (const [seat, b] of session.bots.entries()) if (b && b.bot) b.bot.decide = () => ({ action: 'fold' });
  session.heroAuto = () => ({ action: 'fold' });
  session.heroAutoDelay = 1;
  let hands = 0;
  while (hands < 14 && !session.finished && !session.closed) {
    await dealHand(session);
    await waitHandDone(session);
    hands += 1;
    if (session.outsiderBusts >= 2) break;
  }
  assert.ok(session.outsiderBusts > 0, '16 entrants / 10 seats: external eliminations must occur');
  assert.equal(session.mttElims[0].place, 16, 'first finish is 16th');
  const places = session.mttElims.map((e) => e.place);
  assert.deepEqual(places, places.slice().sort((a, b) => b - a));
  assert.equal(new Set(places).size, places.length);
  for (const e of session.mttElims) assert.equal(e.prize, e.place <= mtt.paidPlaces ? mtt.prizeFor(e.place) : 0);
  assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
  session.closed = true; clearTimeout(session.nextHandTimer); session.stopHeroTimer();
});

// ── G6 ──────────────────────────────────────────────────────────────────────
test('G6: busted bot leaves the world (no ghost avatar/nameplate) and the HUD list follows', async () => {
  const { session, world, hud } = await makeSession({
    kind: 'mtt', seats: 5, entrants: 5, startStack: 100000, seed: 2,
    startStacks: [100000, 100, 100000, 100000, 100000],
    blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 300 }],
  });
  session.bots.get(1).bot.decide = (st, legal) => (legal.canRaise ? { action: 'raise', amount: legal.maxRaiseTo } : legal.canCall ? { action: 'call' } : { action: 'fold' });
  for (const s of [2, 3, 4]) session.bots.get(s).bot.decide = () => ({ action: 'fold' });
  session.heroAuto = (legal) => (legal.canCall ? { action: 'call' } : legal.canCheck ? { action: 'check' } : { action: 'fold' });
  session.heroAutoDelay = 1;
  await dealHand(session); await waitHandDone(session);
  const st = session.table.getState();
  assert.equal(st.seats[1].stack, 0, 'seat 1 busted');
  const e = session.mttElims.find((x) => x.seat === 1);
  assert.ok(e && e.place === 5 && e.origin === 'local');
  // world seats: null at the busted seat → avatar removed + nameplate hidden
  assert.equal(world.seats[1], null, 'world.setSeats(null) for the eliminated seat');
  assert.equal(hud.players[1].out, true);
  assert.equal(hud.players[1].stack, 0);
  assert.ok(hud.notices.some((n) => /finished 5th/.test(n.text)), 'local bust notice (not only a voice)');
  assert.ok(hud.chat.some((c) => /finished 5th/.test(c.text)), 'local bust chat line');
  assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
});

test('G6: refill — engine, world seats, HUD list, name/flag/voice and stack all agree after the seat change', async () => {
  const { session, world, hud } = await makeSession({
    kind: 'mtt', seats: 5, entrants: 6, startStack: 100000, seed: 2,
    startStacks: [100000, 100, 100000, 100000, 100000],
    blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 300 }],
  });
  session.bots.get(1).bot.decide = (st, legal) => (legal.canRaise ? { action: 'raise', amount: legal.maxRaiseTo } : legal.canCall ? { action: 'call' } : { action: 'fold' });
  for (const s of [2, 3, 4]) session.bots.get(s).bot.decide = () => ({ action: 'fold' });
  session.heroAuto = (legal) => (legal.canCall ? { action: 'call' } : legal.canCheck ? { action: 'check' } : { action: 'fold' });
  session.heroAutoDelay = 1;
  await dealHand(session); await waitHandDone(session);
  assert.equal(session.mttElims[0].seat, 1);
  assert.equal(world.seats[1], null, 'busted avatar removed first');
  const oldName = 'MissFortune1';
  // next hand: the single outsider takes the seat (mttRefillTable in startNextHand)
  session.heroAuto = null;
  const setSeatsBefore = world.log.filter((x) => x[0] === 'setSeats').length;
  session.startNextHand();
  assert.ok(await waitFor(() => !!session.waitingHero), 'hero turn hand 2');
  const eng = session.table.getState();
  assert.notEqual(eng.seats[1].name, oldName, 'new player in the engine seat');
  assert.equal(eng.seats[1].stack, 100000, 'refilled with the starting stack');
  // world seats + stacks synchronised without a manual rebuild
  assert.ok(world.log.filter((x) => x[0] === 'setSeats').length > setSeatsBefore, 'world.setSeats called on the refill');
  assert.equal(world.seats[1] && world.seats[1].name, eng.seats[1].name, 'world seat name == engine');
  assert.equal(world.stacks[1], 100000, 'world seat stack == engine');
  // HUD list: same name/stack as the engine (the old name is gone from the row)
  assert.equal(hud.players[1].name, eng.seats[1].name, 'HUD row name == engine');
  assert.equal(hud.players[1].stack, eng.seats[1].stack, 'HUD row stack == engine');
  assert.equal(hud.players[1].out, false);
  assert.equal(session.refills, 1);
  assert.ok(session.seatVoice.has(1), 'voice for the refilled seat is set');
  assert.ok(session.bots.get(1) && session.bots.get(1).name === eng.seats[1].name, 'bot map updated');
  assert.ok(session.mttElims[0].name === oldName, 'the original elimination keeps the old identity');
  assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
  session.closed = true; clearTimeout(session.nextHandTimer); session.stopHeroTimer();
});

// ── G18: break coinciding with an all-in run-out ────────────────────────────
test('G18: a break due during an all-in run-out waits for the whole hand (reveal, board, payout) and never deals twice', async () => {
  const { session, hud } = await makeSession({
    kind: 'mtt', seats: 5, entrants: 5, startStack: 1000, seed: 2,
    startStacks: [1000, 1000, 100000, 100000, 100000],
    blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 60 }, { level: 2, sb: 15, bb: 30, ante: 5, secs: 60 }],
    breaks: [{ afterLevel: 1, secs: 1 }], breakSkip: false,
  });
  session.bots.get(1).bot.decide = (st, legal) => (legal.canRaise ? { action: 'raise', amount: legal.maxRaiseTo } : legal.canCall ? { action: 'call' } : { action: 'fold' });
  for (const s of [2, 3, 4]) session.bots.get(s).bot.decide = () => ({ action: 'fold' });
  session.mttClockRunFrom = 0; session.mttClockBaseSecs = 10;   // 50 s left in level 1
  session.refreshMttInfo(true);
  let starts = 0;
  let pendingDuringHand = false;
  { const orig = session.handlers.handStart; session.handlers.handStart = async (p, s, pre) => { starts += 1; return orig(p, s, pre); }; }
  // hero calls the first 20, then calls the all-in — and the clock crosses the level-1 boundary right
  // before that final call, so the break comes due while the all-in hand is still running
  session.heroAuto = (legal) => {
    if (legal.callAmount >= 500) {
      session.mttClockBaseSecs = 62;
      session.tick();
      pendingDuringHand = !!session.mttBreakPending && !session.mttBreak.active;
    }
    return legal.canCall ? { action: 'call' } : legal.canCheck ? { action: 'check' } : { action: 'fold' };
  };
  session.heroAutoDelay = 1;
  await dealHand(session);
  assert.ok(await waitHandDone(session), 'all-in hand finished');
  assert.equal(pendingDuringHand, true, 'the break came due while the hand was running (queued, not active)');
  assert.equal(session.lastWinInfo.amount, 2020, 'payout happened before the break');
  assert.equal(session.table.getState().seats[0].stack, 2020);
  assert.equal(session.mttBreak.active, true, 'break starts after hand end');
  assert.equal(starts, 1, 'no second deal during the break');
  await wait(150);
  assert.equal(starts, 1);
  assert.equal(hud.between[hud.between.length - 1].text.startsWith('Break'), true, 'break shown between hands');
  // skip → one new hand, with level 2 blinds/ante applied once
  session.skipBreak();
  await waitFor(() => starts === 2, 3000);
  assert.equal(starts, 2, 'exactly one new hand after the break');
  assert.equal(session.mttActiveLevel.level, 2);
  assert.equal(session.blinds.bb, 30);
  assert.equal(session.ante, 5);
  await wait(200);
  assert.equal(starts, 2, 'still no double deal');
  assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
  session.closed = true; clearTimeout(session.nextHandTimer); clearTimeout(session.mttBreakTimer); session.stopHeroTimer();
});
