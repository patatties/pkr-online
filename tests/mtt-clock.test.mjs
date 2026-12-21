// mtt-clock.test.mjs — G3 (hero turn clock), G8 (active hand level vs clock-planned level, ante in
// blinds, ante-only change, level-up notice once), G11 (all-in reveal ordering in the session),
// G18 (break behaviour in the session: running hand finishes first, clock frozen, no double deal).
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { makeSession, dealHand, waitHandDone, waitIdle, wait, lastInfo, closeAllSessions } from './mtt-helpers.mjs';

after(() => { closeAllSessions(); });

async function waitFor(fn, ms = 3000) {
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

function withFakeNow(fn) {
  const real = Date.now;
  let now = real();
  Date.now = () => now;
  const ctl = {
    advance(ms) { now += ms; },
    get now() { return now; },
  };
  return Promise.resolve(fn(ctl)).finally(() => { Date.now = real; });
}

// ── G3 ──────────────────────────────────────────────────────────────────────
test('G3: hero clock is still running at 150 ms, shows Time (30) bar, auto-folds exactly once at expiry', async () => {
  await withFakeNow(async (clock) => {
    const { session, hud } = await makeSession({
      kind: 'mtt', seats: 5, entrants: 5, startStack: 10000,
      blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 300 }],
    });
    for (const s of [1, 2, 3, 4]) session.bots.get(s).bot.decide = () => ({ action: 'fold' });
    session.heroAuto = null;              // hero is driven by the timer / test
    let heroActs = 0;
    const origActed = session.handlers.acted;
    session.handlers.acted = async (p, s, pre) => { if (p && p.seat === 0) heroActs += 1; return origActed(p, s, pre); };

    beginHand(session);
    assert.ok(await waitFor(() => !!session.waitingHero), 'hero turn reached');
    // before the fix the very first tick stopped the timer again (waitingHero was still empty)
    assert.ok(session.heroTimer, 'clock running when the hero turn starts');
    assert.equal(session.legal.canCheck, false);
    assert.equal(hud.timer.length > 0, true, 'timer bar updated by the first tick');
    assert.ok(hud.timer[0][2] >= 29 && hud.timer[0][2] <= 30, 'first tick shows ~30 seconds');
    assert.equal(hud.actionState.legal.canCall, true);

    clock.advance(150);
    await wait(140);                      // let the 100 ms interval tick
    assert.ok(session.heroTimer, 'clock still running after 150 ms');
    assert.ok(session.waitingHero, 'still waiting for the hero');
    assert.equal(hud.timer[hud.timer.length - 1][2], 30, 'shows Time (30)');

    clock.advance(29400);                 // t = 29.55 s
    await wait(130);
    assert.ok(session.heroTimer, 'clock running at 29.55 s');
    const last = hud.timer[hud.timer.length - 1];
    assert.equal(last[2], 1, 'shows 1 second left');
    assert.equal(last[1], true, 'low-time styling on');
    assert.equal(heroActs, 0, 'no auto action before 30 s');

    clock.advance(600);                   // t = 30.15 s → expiry
    assert.ok(await waitFor(() => heroActs === 1, 1500), 'auto action fired once at expiry');
    await wait(150);
    assert.equal(heroActs, 1, 'exactly one auto action');
    // nothing to check (facing the big blind) → auto FOLD
    assert.equal(session.table.getState().seats[0].folded, true, 'auto-folded when check was not free');
    assert.equal(hud.waiting.length > 0, true);
    assert.ok(await waitHandDone(session), 'hand finished');
    assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
  });
});

test('G3: at expiry the hero auto-CHECKS when check is free (exactly once)', async () => {
  await withFakeNow(async (clock) => {
    const { session, hud } = await makeSession({
      kind: 'mtt', seats: 4, entrants: 4, startStack: 10000,
      blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 300 }],
    });
    for (const s of [1, 2, 3]) session.bots.get(s).bot.decide = (st, legal) => (legal.canCheck ? { action: 'check' } : legal.canCall ? { action: 'call' } : { action: 'fold' });
    session.heroAuto = null;
    let heroActs = [];
    const origActed = session.handlers.acted;
    session.handlers.acted = async (p, s, pre) => { if (p && p.seat === 0) heroActs.push(p.action); return origActed(p, s, pre); };

    beginHand(session);                    // 4 seats: button hero, sb 1, bb 2; seat 3 folds → hero?
    assert.ok(await waitFor(() => !!session.waitingHero), 'hero turn preflop');
    // hero calls the 20 manually → clock stops for this turn
    assert.equal(session.heroAct('call'), true);
    assert.equal(session.heroTimer, null, 'manual action cancels the clock');
    // bots call/check down to the flop; hero is last to act on the flop with a free check
    assert.ok(await waitFor(() => !!session.waitingHero && session.state && session.state.street === 'flop', 3000), 'hero flop turn');
    assert.equal(session.legal.canCheck, true, 'check is free on the flop');
    assert.ok(session.heroTimer, 'clock restarted for the new turn');
    clock.advance(30100);
    assert.ok(await waitFor(() => heroActs.includes('check'), 1500), 'auto-check at expiry');
    await wait(120);
    assert.equal(heroActs.filter((a) => a === 'check').length, 1, 'auto-checked exactly once');
    assert.equal(heroActs[0], 'call', 'only the manual preflop call came before');
    assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
    session.closed = true; clearTimeout(session.nextHandTimer); session.stopHeroTimer(); clearTimeout(session.heroAutoTimer);
  });
});

test('G3: rejected action restarts the clock with the ORIGINAL deadline (not a fresh 30 s)', async () => {
  await withFakeNow(async (clock) => {
    const { session, hud } = await makeSession({
      kind: 'mtt', seats: 5, entrants: 5, startStack: 10000,
      blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 300 }],
    });
    for (const s of [1, 2, 3, 4]) session.bots.get(s).bot.decide = () => ({ action: 'fold' });
    session.heroAuto = null;
    beginHand(session);
    assert.ok(await waitFor(() => !!session.waitingHero), 'hero turn');
    const deadline0 = session.heroDeadline;
    clock.advance(10000);                 // 10 s into the 30 s clock
    await wait(120);
    session.stopHeroTimer();
    const realAct = session.table.act.bind(session.table);
    let boom = true;
    session.table.act = (seat, action, amount) => {
      if (boom && seat === 0) { boom = false; throw new Error('simulated engine rejection'); }
      return realAct(seat, action, amount);
    };
    const ok = session.heroAct('call');
    assert.equal(ok, false, 'action rejected');
    assert.ok(session.waitingHero, 'still waiting after the rejection');
    assert.ok(session.heroTimer, 'clock restarted after the rejection');
    assert.equal(session.heroDeadline, deadline0, 'original deadline kept');
    // 20 s later (t = 30 s) the auto action fires — a fresh 30 s clock would still have 20 s left
    clock.advance(20100);
    const t0 = clock.now;
    assert.ok(await waitFor(() => !session.waitingHero, 1500), 'auto action at the ORIGINAL deadline');
    assert.ok(clock.now - t0 <= 1500, 'did not wait a fresh 30 s');
    await waitHandDone(session);
    assert.equal(session.table.getState().seats[0].folded, true, 'auto-folded once at the original deadline');
    assert.equal(session.qErrors.length, 1, 'the simulated rejection was recorded');
    assert.equal(session.qErrors[0].includes('simulated engine rejection'), true);
  });
});

// ── G8 ──────────────────────────────────────────────────────────────────────
const G8_SCHEDULE = [
  { level: 1, sb: 10, bb: 20, ante: 0, secs: 60 },
  { level: 2, sb: 15, bb: 30, ante: 5, secs: 60 },
  { level: 3, sb: 20, bb: 40, ante: 10, secs: 60 },
  { level: 4, sb: 30, bb: 60, ante: 10, secs: 60 },
];

test('G8: the active hand level stays in force while the clock runs ahead → "Pending (N)", then one level-up', async () => {
  const { session, hud, world } = await makeSession({
    kind: 'mtt', seats: 5, entrants: 5, startStack: 10000, blindSchedule: G8_SCHEDULE, levelSecs: 60,
  });
  // manual play clock: play time = mttClockBaseSecs (frozen wall clock)
  session.mttClockRunFrom = 0; session.mttClockBaseSecs = 5;
  for (const s of [1, 2, 3, 4]) session.bots.get(s).bot.decide = () => ({ action: 'fold' });
  session.heroAuto = () => ({ action: 'fold' });
  session.heroAutoDelay = 1;
  session.refreshMttInfo(true);
  /* hand 1: hero folds via heroAuto; hand 2 is driven manually (heroAuto = null) */
  assert.equal(lastInfo(session, 'Blinds'), '10 / 20');
  assert.match(lastInfo(session, 'Next Level'), /^55s \(2\)$/, 'countdown + next level number');
  assert.equal(lastInfo(session, 'Hand (prev)'), '0 (—)');

  await dealHand(session);
  await waitHandDone(session);
  assert.equal(session.mttActiveLevel.level, 1);

  // next hand starts at play time 65 s → level 2 becomes the ACTIVE hand level (blinds 15/30, ante 5)
  session.mttClockBaseSecs = 65;
  session.heroAuto = null;
  const setBlindsCalls = [];
  const realSet = session.table.setBlinds.bind(session.table);
  session.table.setBlinds = (b, a) => { setBlindsCalls.push([b.sb, b.bb, a]); return realSet(b, a); };
  beginHand(session);
  assert.ok(await waitFor(() => !!session.waitingHero), 'hero turn in hand 2');
  assert.deepEqual(setBlindsCalls, [[15, 30, 5]], 'engine blinds switched to level 2 once');
  assert.equal(session.mttActiveLevel.level, 2);
  assert.equal(session.blinds.bb, 30);
  assert.equal(session.ante, 5);
  assert.equal(session.clockPerHand, 0);
  // antes collected as a separate group (5 x 5 = 25) before the blinds
  assert.equal(world.potAmount, 25, 'ante pot collected before the blinds');
  const gs2 = session.table.getState();
  assert.equal(world.bets[gs2.sbSeat], 15, 'SB street bet 15 (ante not added)');
  assert.equal(world.bets[gs2.bbSeat], 30, 'BB street bet 30 (ante not added)');
  assert.equal(lastInfo(session, 'Blinds'), '15 / 30 (+5)');
  const levelUps = hud.chat.filter((c) => /^Level up! Level 2/.test(c.text));
  assert.equal(levelUps.length, 1, 'one level-up line');
  assert.equal(hud.notices.filter((n) => /Level up! Level 2/.test(n.text)).length, 1, 'one level-up notice');
  assert.match(levelUps[0].text, /Ante - 5 · Blinds - 15, 30/);

  // the clock passes level 2 while THIS hand is still running → Pending (3), active blinds unchanged
  session.mttClockBaseSecs = 125;
  session.tick();
  assert.equal(lastInfo(session, 'Next Level'), 'Pending (3)');
  assert.equal(lastInfo(session, 'Blinds'), '15 / 30 (+5)', 'active hand blinds stay in force');
  assert.equal(session.mttActiveLevel.level, 2);
  assert.equal(session.table.getState().blinds.bb, 30);
  assert.equal(session.table.getState().ante, 5);
  assert.equal(hud.chat.filter((c) => /^Level up! Level 3/.test(c.text)).length, 0, 'no announcement mid-hand');
  // finish the hand (hero folds; the others fold to the BB)
  const foldBtn = session.heroAct('fold');
  assert.equal(foldBtn, true);
  assert.ok(await waitHandDone(session));
  // next hand: level 3 announced exactly once, ante-only/level change applied
  session.mttClockBaseSecs = 130;
  session.heroAuto = null;
  beginHand(session);
  assert.ok(await waitFor(() => !!session.waitingHero), 'hero turn hand 3');
  assert.equal(session.mttActiveLevel.level, 3);
  assert.equal(session.blinds.bb, 40);
  assert.equal(session.ante, 10);
  assert.equal(lastInfo(session, 'Blinds'), '20 / 40 (+10)');
  assert.equal(hud.chat.filter((c) => /^Level up! Level 3/.test(c.text)).length, 1, 'level 3 announced once, at the next hand');
  assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
  session.closed = true; clearTimeout(session.nextHandTimer); session.stopHeroTimer();
});

test('G8: an ante-only change between levels is applied (blinds unchanged)', async () => {
  const { session, world } = await makeSession({
    kind: 'mtt', seats: 5, entrants: 5, startStack: 10000,
    blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 60 }, { level: 2, sb: 10, bb: 20, ante: 5, secs: 60 }],
  });
  session.mttClockRunFrom = 0; session.mttClockBaseSecs = 0;
  for (const s of [1, 2, 3, 4]) session.bots.get(s).bot.decide = () => ({ action: 'fold' });
  session.heroAuto = () => ({ action: 'fold' });
  session.heroAutoDelay = 1;
  await dealHand(session); await waitHandDone(session);
  assert.equal(session.ante, 0);
  const calls = [];
  const realSet = session.table.setBlinds.bind(session.table);
  session.table.setBlinds = (b, a) => { calls.push([b.sb, b.bb, a]); return realSet(b, a); };
  session.mttClockBaseSecs = 65;
  session.heroAuto = null;
  beginHand(session);
  assert.ok(await waitFor(() => !!session.waitingHero), 'hero turn');
  assert.deepEqual(calls, [[10, 20, 5]], 'setBlinds called for the ante-only change');
  assert.equal(session.table.getState().ante, 5);
  assert.equal(session.ante, 5);
  assert.equal(world.potAmount, 25, '5 x ante 5 collected before the blinds');
  assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
  session.closed = true; clearTimeout(session.nextHandTimer); session.stopHeroTimer();
});

// ── G11 ─────────────────────────────────────────────────────────────────────
test('G11: the session turns the all-in hands face-up BEFORE the flop; payout stays in handEnd', async () => {
  const { session, world, hud } = await makeSession({
    kind: 'mtt', seats: 5, entrants: 5, startStack: 1000, seed: 2,
    startStacks: [1000, 1000, 100000, 100000, 100000],
    blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 300 }],
  });
  session.bots.get(1).bot.decide = (st, legal) => (legal.canRaise ? { action: 'raise', amount: legal.maxRaiseTo } : { action: legal.canCall ? 'call' : 'fold' });
  for (const s of [2, 3, 4]) session.bots.get(s).bot.decide = () => ({ action: 'fold' });
  session.heroAuto = (legal) => (legal.canCall ? { action: 'call' } : { action: 'fold' });
  session.heroAutoDelay = 1;
  const marks = {};
  for (const ev of ['reveal', 'showdown', 'handEnd']) {
    const orig = session.handlers[ev];
    session.handlers[ev] = async (p, s, pre) => {
      marks[ev] = { reveals: session.reveals.length, banners: hud.banners.length, awards: world.awardCalls.length };
      return orig(p, s, pre);
    };
  }
  await dealHand(session);
  await waitHandDone(session);
  // world op order: revealHole(seat 1) → flop (3) → turn (4) → river (5) → awardPot
  const log = world.log;
  const revealIdx = log.findIndex((e) => e[0] === 'revealHole' && e[1] === 1);
  const flopIdx = log.findIndex((e) => e[0] === 'dealBoard' && e[1] === 3);
  const turnIdx = log.findIndex((e) => e[0] === 'dealBoard' && e[1] === 4);
  const riverIdx = log.findIndex((e) => e[0] === 'dealBoard' && e[1] === 5);
  const awardIdx = log.findIndex((e) => e[0] === 'awardPot');
  assert.ok(revealIdx >= 0, 'public reveal happened');
  assert.ok(revealIdx < flopIdx, 'cards face-up BEFORE the flop is dealt');
  assert.ok(flopIdx < turnIdx && turnIdx < riverIdx && riverIdx < awardIdx, 'flop → turn → river → payout');
  // at the reveal event: cards are public, but no hand names / winner / banner / payout yet
  assert.equal(marks.reveal.reveals, 0, 'no evaluation leaked into the reveal event');
  assert.equal(marks.reveal.banners, 0, 'no result banner at reveal');
  assert.equal(marks.reveal.awards, 0, 'no payout at reveal');
  assert.equal(session.publicReveals.length, 2, 'two live hands made public');
  assert.ok(session.publicReveals.every((r) => r.cards.length === 2));
  assert.equal(world.revealCalls.length, 1, 'only the opponent is revealed in the world (hero cards are already face-up)');
  assert.equal(marks.showdown.awards, 0, 'showdown still has no payout');
  assert.ok(marks.handEnd.awards <= 1);
  assert.equal(world.awardCalls.length, 1, 'payout once, in handEnd');
  assert.equal(session.lastWinInfo.amount, 2020);
  assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
});

// ── G18 (session side) ──────────────────────────────────────────────────────
test('G18: a break due during a hand runs AFTER the hand; clock frozen; no double deal/blinds; resumes once', async () => {
  const { session, hud, world } = await makeSession({
    kind: 'mtt', seats: 5, entrants: 5, startStack: 10000,
    blindSchedule: G8_SCHEDULE, levelSecs: 60,
    breaks: [{ afterLevel: 1, secs: 1 }, { afterLevel: 3, secs: 1 }], breakSkip: false,
  });
  session.mttClockRunFrom = 0; session.mttClockBaseSecs = 10;   // 50 s left in level 1
  for (const s of [1, 2, 3, 4]) session.bots.get(s).bot.decide = () => ({ action: 'fold' });
  session.heroAuto = null;
  session.refreshMttInfo(true);
  assert.equal(lastInfo(session, 'Next Break'), '50s');

  let starts = 0;
  { const orig = session.handlers.handStart; session.handlers.handStart = async (p, s, pre) => { starts += 1; return orig(p, s, pre); }; }
  beginHand(session);
  assert.ok(await waitFor(() => !!session.waitingHero), 'hero turn in hand 1');
  // the clock passes the end of level 1 while the hand is still running
  session.mttClockBaseSecs = 62;
  session.tick();
  assert.equal(session.mttBreak.active, false, 'no break in the middle of a hand');
  assert.ok(session.mttBreakPending, 'break queued until the hand is over');
  assert.equal(session.mttBreakPending.afterLevel, 1);
  assert.equal(session.q.length + (session.pumping ? 1 : 0) >= 0, true);
  assert.equal(starts, 1);
  // finish the hand
  session.heroAuto = () => ({ action: 'fold' });
  assert.equal(session.heroAct('fold'), true);
  assert.ok(await waitHandDone(session));
  assert.equal(session.mttBreak.active, true, 'break started after the hand finished');
  assert.equal(starts, 1, 'no extra deal during the break');
  // play clock is frozen during the break (wall-clock elapsedSecs does not run)
  session.mttClockBaseSecs = 62;
  session.pauseMttClock();
  const e0 = session.elapsedSecs();
  await wait(120);
  assert.ok(Math.abs(session.elapsedSecs() - e0) < 0.05, 'level clock frozen during the break');
  const during = lastInfo(session, 'Next Break');
  assert.match(during, /^Break \d+s$/);
  // skip the break (offline) → exactly one new hand starts, no double blinds/deals
  assert.equal(session.skipBreak(), true);
  assert.equal(session.mttBreak.active, false);
  await wait(160);
  await waitFor(() => starts === 2, 3000);
  assert.equal(starts, 2, 'exactly one new hand after the break');
  assert.ok(await waitFor(() => !!session.waitingHero), 'hero turn in the hand after the break');
  assert.equal(session.mttActiveLevel.level, 2, 'next hand uses the level reached during the break');
  assert.equal(session.blinds.bb, 30);
  // the break was consumed: the next break is the one after level 3
  assert.equal(session.mttBreaksSeen.has(1), true);
  const cs = session.mttClockState();
  assert.equal(cs.nextBreakAfterLevel, 3);
  assert.ok(cs.nextBreakInSecs != null);
  assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
  session.closed = true; clearTimeout(session.nextHandTimer); clearTimeout(session.mttBreakTimer); session.stopHeroTimer();
});

test('G18: offline breakSkip marks the break and continues without pausing (no double blinds)', async () => {
  const { session, hud } = await makeSession({
    kind: 'mtt', seats: 5, entrants: 5, startStack: 10000,
    blindSchedule: G8_SCHEDULE, levelSecs: 60,
    breaks: [{ afterLevel: 1, secs: 300 }], breakSkip: true,
  });
  session.mttClockRunFrom = 0; session.mttClockBaseSecs = 0;
  for (const s of [1, 2, 3, 4]) session.bots.get(s).bot.decide = () => ({ action: 'fold' });
  session.heroAuto = () => ({ action: 'fold' });
  session.heroAutoDelay = 1;
  await dealHand(session); await waitHandDone(session);
  session.mttClockBaseSecs = 62;
  session.tick();
  assert.equal(session.mttBreak.active, false, 'offline: never pauses');
  assert.equal(session.mttBreakPending, null);
  assert.equal(session.mttBreaksSeen.has(1), true);
  assert.equal(hud.chat.some((c) => /Break after level 1 — offline play continues\./.test(c.text)), true);
  await dealHand(session); await waitHandDone(session);
  assert.equal(session.mttActiveLevel.level, 2);
  assert.equal(session.blinds.bb, 30);
  assert.equal(session.ante, 5);
  assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
});
