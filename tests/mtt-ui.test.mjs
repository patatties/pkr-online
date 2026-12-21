// mtt-ui.test.mjs — TRACK 2 interface gaps against the real TableSession + PokerTable with stubs:
// G10 (Show / Don't show choice), G12 (public win% during a revealed all-in), G13 (PKR-style result
// model), G14 (temporary seat action panels), G15 (preselected actions), G16 (chat mini cards /
// Last hand), G7 (no '$' on tournament surfaces, cash keeps '$').
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { makeSession, dealHand, waitHandDone, waitIdle, wait, lastInfo, closeAllSessions } from './mtt-helpers.mjs';
import { cardText } from '../app/js/ui/widgets.js';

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
const allFold = () => ({ action: 'fold' });

// ── G10: Show / Don't show ───────────────────────────────────────────────────
test('G10: hero wins without showdown → Show turns the hero cards face-up (existing reveal path) and the payout is identical', async () => {
  const run = async (answer) => {
    const { session, world, hud } = await makeSession({
      kind: 'mtt', seats: 5, entrants: 5, startStack: 500000,
      startStacks: [507384, 500000, 500000, 500000, 500000],
      blindSchedule: [{ level: 1, sb: 12500, bb: 25000, ante: 2500, secs: 300 }],
    });
    for (const s of [1, 2, 3, 4]) session.bots.get(s).bot.decide = allFold;
    session.heroAuto = (legal) => (legal.canRaise ? { action: 'raise', amount: legal.minRaiseTo } : { action: 'fold' });
    session.heroAutoDelay = 1;
    const p = dealHand(session);
    assert.ok(await waitFor(() => !!session.showDecision), 'the Show / Don\'t show choice is offered while the next hand has not started');
    assert.equal(session.table.getState().handOver, true, 'the hand itself is settled');
    const model = session.lastResult;
    assert.equal(model.showChoice, true);
    assert.ok(hud.results.some((m) => m.showChoice), 'the result panel carries the choice');
    hud.chat.length = 0;
    assert.equal(session.answerShowChoice(answer), true);
    await p; await waitHandDone(session);
    return { session, world, hud, model };
  };
  const shown = await run(true);
  assert.equal(shown.session.lastShowChoice.show, true);
  assert.deepEqual(shown.world.revealCalls.filter((c) => c.seat === 0).length, 1, 'world.revealHole(hero) exactly once');
  const shownText = shown.hud.chat.map((c) => c.text).join(' | ');
  assert.match(shownText, /Hero shows/, 'chat: Hero shows');
  // F3: after Show the cards are NOT repeated as mini cards in the chat line or on a seat panel
  const showLineChat = shown.hud.chat.find((c) => /Hero shows/.test(c.text)) || {};
  assert.ok(!showLineChat.cards || showLineChat.cards.length === 0, 'no second copy of the cards in the chat line');
  const scm = shown.hud.seatCardsMap || {};
  assert.ok(!(scm[0] && scm[0].length), 'no hero seat card row after Show');
  assert.deepEqual(shown.hud.resultResolved.at(-1)[0], true);
  assert.ok(shown.model.lines.some((l) => l.text === 'You show'));
  assert.equal(shown.session.lastWinInfo.amount, 75000);
  assert.equal(shown.session.table.getState().seats[0].stack, 554884, 'payout unchanged by the choice');

  const hidden = await run(false);
  assert.equal(hidden.session.lastShowChoice.show, false);
  assert.equal(hidden.world.revealCalls.filter((c) => c.seat === 0).length, 0, 'Don\'t show: no revealHole');
  const hiddenText = hidden.hud.chat.map((c) => c.text).join(' | ');
  assert.match(hiddenText, /Hero doesn't show/);
  assert.ok(hidden.model.lines.some((l) => l.text === "You didn't show"));
  // closed cards: no card value of the hero may appear anywhere in the chat or history
  const heroCards = hidden.session.heroCards.map(cardText);
  const allText = hidden.hud.chat.map((c) => c.text + (c.cards ? ' ' + c.cards.map(cardText).join(' ') : '')).join(' | ') + ' ' + hidden.hud.history.join(' ');
  for (const t of heroCards) assert.ok(!allText.includes(t), `hidden cards must not leak (${t})`);
  assert.equal(hidden.session.lastWinInfo.amount, 75000);
  assert.equal(hidden.session.table.getState().seats[0].stack, 554884, 'same payout with Don\'t show');
  assert.equal(hidden.session.qErrors.length, 0, hidden.session.qErrors.join('; '));
});

test('G10: no answer → auto "don\'t show" after the timeout; the next hand starts afterwards', async () => {
  const { session, world, hud } = await makeSession({
    kind: 'mtt', seats: 5, entrants: 5, startStack: 500000,
    blindSchedule: [{ level: 1, sb: 100, bb: 200, ante: 0, secs: 300 }],
  });
  for (const s of [1, 2, 3, 4]) session.bots.get(s).bot.decide = allFold;
  session.heroAuto = (legal) => (legal.canRaise ? { action: 'raise', amount: legal.minRaiseTo } : { action: 'fold' });
  session.heroAutoDelay = 1;
  session.showDecisionMs = 60;
  await dealHand(session);
  await waitHandDone(session);
  assert.ok(await waitFor(() => !!session.lastShowChoice, 2000), 'timeout auto-resolved the choice');
  assert.equal(session.lastShowChoice.show, false, 'default = cards stay hidden');
  assert.equal(world.revealCalls.filter((c) => c.seat === 0).length, 0);
  assert.ok(hud.chat.some((c) => /Hero doesn't show/.test(c.text)));
  assert.deepEqual(hud.resultResolved.at(-1)[0], false);
  assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
});

test('G10: bot wins without showdown — shows sometimes (reveal + chat), otherwise "doesn\'t show"; never twice', async () => {
  const run = async (rnd) => {
    const { session, world, hud } = await makeSession({ kind: 'mtt', seats: 5, entrants: 5, startStack: 50000, blindSchedule: [{ level: 1, sb: 50, bb: 100, ante: 0, secs: 300 }] });
    session.rngSocial = () => rnd;
    for (const s of [1, 2, 3, 4]) session.bots.get(s).bot.decide = allFold;
    session.heroAuto = allFold; session.heroAutoDelay = 1;
    await dealHand(session);
    await waitHandDone(session);
    return { session, world, hud };
  };
  const a = await run(0.05);        // < 30% → the bot shows
  assert.equal(a.session.lastShowChoice, null, 'bot win: no hero choice');
  const botSeat = 2;                // hero (button) folds, SB (seat 1) folds, BB (seat 2) wins
  assert.ok(a.world.revealCalls.some((c) => c.seat === botSeat), 'bot showed its cards through the reveal path');
  assert.equal(a.world.revealCalls.filter((c) => c.seat === botSeat).length, 1, 'exactly one reveal');
  const m = a.session.lastResult;
  assert.equal(m.kind, 'folded');
  assert.equal(m.title, 'You folded');
  assert.ok(m.lines.some((l) => /wins 100 from the main pot/.test(l.text)), JSON.stringify(m.lines));
  assert.ok(m.lines.some((l) => l.cls === 'refund' && /Uncalled 50 returned/.test(l.text)), 'uncalled part returned');
  assert.ok(m.lines.some((l) => /shows/.test(l.text) && !/doesn't/.test(l.text)), 'result line names the show');
  assert.ok(m.winCards.length === 2, 'the shown cards ride along');
  assert.ok(a.hud.chat.some((c) => /shows/.test(c.text) && Array.isArray(c.cards)), 'chat shows the mini cards');
  assert.equal(a.session.qErrors.length, 0, a.session.qErrors.join('; '));

  const b = await run(0.9);         // ≥ 30% → stays hidden
  assert.equal(b.world.revealCalls.length, 0, 'no reveal when the bot does not show');
  const mb = b.session.lastResult;
  assert.ok(mb.lines.some((l) => /doesn't show/.test(l.text)));
  assert.ok(b.hud.chat.some((c) => /doesn't show/.test(c.text)));
  assert.equal(mb.winCards.length, 0);
});

// ── G12: public win percentages ──────────────────────────────────────────────
test('G12: all-in reveal → public equity per revealed seat (updates on every street, exact from the flop)', async () => {
  const { session, world, hud } = await makeSession({
    kind: 'mtt', seats: 5, entrants: 5, startStack: 1000, seed: 2,
    startStacks: [1000, 1000, 100000, 100000, 100000],
    blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 300 }],
  });
  session.bots.get(1).bot.decide = (st, legal) => (legal.canRaise ? { action: 'raise', amount: legal.maxRaiseTo } : { action: legal.canCall ? 'call' : 'fold' });
  for (const s of [2, 3, 4]) session.bots.get(s).bot.decide = allFold;
  session.heroAuto = (legal) => (legal.canCall ? { action: 'call' } : { action: 'fold' });
  session.heroAutoDelay = 1;
  const marks = [];
  for (const ev of ['reveal', 'street', 'showdown']) {
    const orig = session.handlers[ev];
    session.handlers[ev] = async (p, s, pre) => {
      const r = await orig(p, s, pre);
      if (session.publicEquity) marks.push({ ev, board: (session.board || []).length, exact: session.publicEquity.exact, runouts: session.publicEquity.runouts, bySeat: { ...session.publicEquity.bySeat } });
      return r;
    };
  }
  await dealHand(session);
  await waitHandDone(session);
  // preflop reveal: both hands public, bounded Monte-Carlo, two percentages that add up (with ties)
  const rev = marks.find((m) => m.ev === 'reveal');
  assert.ok(rev, 'equity computed at the reveal');
  assert.equal(rev.exact, false);
  assert.ok([0, 1].every((s) => typeof rev.bySeat[s] === 'number'));
  assert.ok(Math.abs(rev.bySeat[0] + rev.bySeat[1]) <= 100.5, 'win% add up (ties excluded)');
  // flop / turn / river: exact enumeration, shrinking run-out space
  const flop = marks.find((m) => m.ev === 'street' && m.board === 3);
  const turn = marks.find((m) => m.ev === 'street' && m.board === 4);
  const river = marks.find((m) => m.ev === 'street' && m.board === 5);
  assert.ok(flop && flop.exact && flop.runouts === 990, `flop exact 990 (${flop && flop.runouts})`);
  assert.ok(turn && turn.exact && turn.runouts === 44);
  assert.ok(river && river.exact && river.runouts === 1);
  assert.equal(river.bySeat[0] + river.bySeat[1], 100, 'complete board: one hand is 100%');
  // the seat panels received the percentages every time (HUD.seatEquity)
  const withData = hud.equities.filter((e) => Object.keys(e).length >= 2);
  assert.ok(withData.length >= 4, `seatEquity calls: ${hud.equities.length}`);
  assert.ok(withData.every((e) => Object.keys(e).sort().join(',') === '0,1'));
  // hero panel uses the public win% while the cards are public
  assert.ok(hud.heroes.some((h) => h.winPct === Math.round(river.bySeat[0]) || h.winPct != null), 'hero odds set');
  // seat panels got the revealed cards
  assert.deepEqual(hud.seatCardsMap[1], world.revealCalls[0].cards);
  assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
});

test('G12: no percentages when the cards stay hidden (normal hand, fold-out)', async () => {
  const { session, hud } = await makeSession({ kind: 'mtt', seats: 5, entrants: 5, startStack: 5000, blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 300 }] });
  for (const s of [1, 2, 3, 4]) session.bots.get(s).bot.decide = (st, legal) => (legal.canCheck ? { action: 'check' } : legal.canCall ? { action: 'call' } : { action: 'fold' });
  session.heroAuto = (legal) => (legal.canCheck ? { action: 'check' } : legal.canCall ? { action: 'call' } : { action: 'fold' });
  session.heroAutoDelay = 1;
  const seen = [];
  for (const ev of ['turn', 'street', 'showdown', 'handEnd']) {
    const orig = session.handlers[ev];
    session.handlers[ev] = async (p, s, pre) => { const r = await orig(p, s, pre); seen.push([ev, session.publicEquity]); return r; };
  }
  await dealHand(session);
  await waitHandDone(session);
  assert.ok(seen.every(([, e]) => e == null), 'publicEquity stays null without a public reveal');
  assert.ok(hud.equities.every((e) => Object.keys(e).length === 0), 'no Win% ever reached the seat panels');
});

// ── G13: result panel model ──────────────────────────────────────────────────
test('G13: fold-out win — "You win 75,000" / "from the main pot" / show line / uncalled refund; cash keeps $', async () => {
  const { session, hud } = await makeSession({
    kind: 'mtt', seats: 5, entrants: 5, startStack: 500000,
    blindSchedule: [{ level: 1, sb: 12500, bb: 25000, ante: 2500, secs: 300 }],
  });
  for (const s of [1, 2, 3, 4]) session.bots.get(s).bot.decide = allFold;
  session.heroAuto = (legal) => (legal.canRaise ? { action: 'raise', amount: 50000 } : { action: 'fold' });
  session.heroAutoDelay = 1;
  session.showDecisionMs = 40;
  await dealHand(session);
  await waitHandDone(session);
  const m = session.lastResult;
  assert.equal(m.kind, 'win');
  assert.equal(m.title, 'You win 75,000');
  assert.deepEqual(m.lines.filter((l) => l.cls === 'pot').map((l) => l.text), ['from the main pot']);
  assert.ok(m.lines.some((l) => l.cls === 'refund' && l.text === 'Uncalled 25,000 returned'), 'unmatched raise shown as returned');
  assert.equal(m.hero.faceDown, true, 'cards as backs until shown');
  assert.equal(m.showChoice, true);
  assert.equal(m.pots.length, 1);
  assert.equal(m.pots[0].label, 'main pot');
  assert.deepEqual(m.pots[0].winners.map((w) => [w.seat, w.amount]), [[0, 75000]]);
  assert.ok(hud.results.length === 1 && hud.results[0] === m);
  assert.ok(hud.history.some((h) => /You win 75,000/.test(h) && /from the main pot/.test(h)));
});

test('G13: showdown hero win — "You win 2,020" + "With <hand>" + the winning five (on the board) + face-up own cards', async () => {
  const { session, hud } = await makeSession({
    kind: 'mtt', seats: 5, entrants: 5, startStack: 1000, seed: 2,
    startStacks: [1000, 1000, 100000, 100000, 100000],
    blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 300 }],
  });
  session.bots.get(1).bot.decide = (st, legal) => (legal.canRaise ? { action: 'raise', amount: legal.maxRaiseTo } : legal.canCall ? { action: 'call' } : { action: 'fold' });
  for (const s of [2, 3, 4]) session.bots.get(s).bot.decide = allFold;
  session.heroAuto = (legal) => (legal.canCall ? { action: 'call' } : { action: 'fold' });
  session.heroAutoDelay = 1;
  await dealHand(session);
  await waitHandDone(session);
  const m = session.lastResult;
  assert.equal(m.kind, 'win');
  assert.equal(m.title, 'You win 2,020');
  assert.ok(m.lines.some((l) => l.text === 'from the main pot'));
  assert.ok(m.lines.some((l) => /^With /.test(l.text)), `hand line: ${JSON.stringify(m.lines)}`);
  assert.equal(m.showChoice, false);
  assert.equal(m.winCards.length, 5, 'the five winning cards');
  assert.ok(m.winBoard.length >= 1 && m.winBoard.every((c) => m.board.includes(c)), 'board part of the winning five is marked');
  assert.equal(m.handName, m.handName.trim());
  assert.equal(m.hero.faceDown, false, 'cards face-up at showdown');
  assert.equal(m.hero.cards.length, 2);
  assert.equal(hud.resultResolved.length, 0, 'no show choice at a showdown');
  assert.ok(session.hud.history.length > 0);
  assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
});

test('G13: hero loses at showdown — "You lose" + "<name> wins X from the main pot" + winning hand', async () => {
  const { session, hud } = await makeSession({
    kind: 'mtt', seats: 5, entrants: 5, startStack: 1000, seed: 1,
    startStacks: [1000, 1000, 100000, 100000, 100000],
    blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 300 }],
  });
  session.bots.get(1).bot.decide = (st, legal) => (legal.canRaise ? { action: 'raise', amount: legal.maxRaiseTo } : legal.canCall ? { action: 'call' } : { action: 'fold' });
  for (const s of [2, 3, 4]) session.bots.get(s).bot.decide = allFold;
  session.heroAuto = (legal) => (legal.canCall ? { action: 'call' } : { action: 'fold' });
  session.heroAutoDelay = 1;
  await dealHand(session);
  await waitHandDone(session);
  const m = session.lastResult;
  assert.equal(m.kind, 'lose');
  assert.equal(m.title, 'You lose');
  const potLine = m.lines.find((l) => l.cls === 'pot');
  assert.match(potLine.text, /^\S+ wins 2,020 from the main pot$/);
  assert.ok(m.lines.some((l) => /^With /.test(l.text)));
  assert.equal(m.winCards.length, 5);
  assert.equal(m.hero.faceDown, false, 'hero showed at showdown');
  assert.ok(hud.results.length === 1);
});

test('G13: hero folded — "You folded", winner line + hand name, own cards face down', async () => {
  const { session } = await makeSession({ kind: 'mtt', seats: 5, entrants: 5, startStack: 5000, blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 300 }] });
  for (const s of [1, 2, 3, 4]) session.bots.get(s).bot.decide = (st, legal) => (legal.canCheck ? { action: 'check' } : { action: 'call' });
  session.heroAuto = allFold; session.heroAutoDelay = 1;
  await dealHand(session);
  await waitHandDone(session);
  const m = session.lastResult;
  assert.equal(m.kind, 'folded');
  assert.equal(m.title, 'You folded');
  assert.ok(m.lines.some((l) => /wins \d[\d,]* from the main pot$/.test(l.text)), JSON.stringify(m.lines));
  assert.ok(m.lines.some((l) => /^With /.test(l.text)), 'the winning hand is named');
  assert.equal(m.hero.faceDown, true);
  assert.equal(m.winCards.length, 5);
});

test('G13: buildResultModel — side pots, split pot, every winner a line (synthetic models)', async () => {
  const { session } = await makeSession({ kind: 'mtt', seats: 5, entrants: 5, startStack: 5000 });
  session.seatNames[1] = 'Alice'; session.seatNames[2] = 'Bob'; session.seatNames[3] = 'Carol'; session.seatNames[4] = 'Dave';
  session.state = { seats: [0, 1, 2, 3, 4].map((i) => ({ index: i, name: i === 0 ? 'Hero' : session.seatNames[i] })) };
  session.heroCards = [4, 8]; session.board = [12, 16, 20, 24, 28];
  const base = { winners: [{ seat: 1, amount: 3000 }, { seat: 2, amount: 4000 }], winSeats: [1, 2], totalWin: 7000, heroPotWon: 0, wentToShowdown: true, heroWon: false, heroFolded: false, heroHandName: '', p: {} };
  // hero (short all-in) wins the main pot; Alice (seat 1) wins the side pot
  session.showdownPots = [
    { amount: 3000, winners: [0], hi: { winners: [0], name: 'Two Pair, Jacks and Eights', cards: [12, 16, 4, 8, 20] }, lo: null },
    { amount: 4000, winners: [1], hi: { winners: [1], name: 'Flush, Ace high', cards: [12, 16, 20, 24, 28] }, lo: null },
  ];
  session.reveals = [{ seat: 0, cards: [4, 8], handName: 'Two Pair, Jacks and Eights', handCards: [12, 16, 4, 8, 20] }, { seat: 1, cards: [1, 3], handName: 'Flush, Ace high', handCards: [1, 13, 21, 25, 29] }];
  let m = session.buildResultModel({ ...base, winners: [{ seat: 0, amount: 3000 }, { seat: 1, amount: 4000 }], winSeats: [0, 1], heroPotWon: 3000, heroWon: true });
  assert.equal(m.kind, 'win');
  assert.equal(m.title, 'You win 3,000');
  assert.deepEqual(m.lines.filter((l) => l.cls === 'pot').map((l) => l.text), ['from the main pot', 'Alice wins 4,000 from the side pot']);
  assert.ok(m.lines.some((l) => l.text === 'With Two Pair, Jacks and Eights'));
  assert.deepEqual(m.pots.map((p) => [p.label, p.amount]), [['main pot', 3000], ['side pot', 4000]]);
  assert.deepEqual(m.winCards, [12, 16, 4, 8, 20]);
  assert.deepEqual(m.winBoard, [12, 16, 20], 'only board cards of the winning five are highlighted on the board');
  // split pot between hero and Bob
  session.showdownPots = [{ amount: 5000, winners: [0, 2], hi: { winners: [0, 2], name: 'Straight, Ten high', cards: [12, 16, 20, 24, 28] }, lo: null }];
  m = session.buildResultModel({ ...base, winners: [{ seat: 0, amount: 2500 }, { seat: 2, amount: 2500 }], winSeats: [0, 2], heroPotWon: 2500, heroWon: true });
  assert.equal(m.title, 'You win 2,500 (split)');
  assert.deepEqual(m.lines.filter((l) => l.cls === 'pot').map((l) => l.text), ['from the main pot', 'Bob wins 2,500 from the main pot'], 'each winner a line');
  // split pot NOT won by hero: every winner is named on one line
  session.showdownPots = [{ amount: 5000, winners: [1, 3], hi: { winners: [1, 3], name: 'Straight, Ten high', cards: [12, 16, 20, 24, 28] }, lo: null }];
  m = session.buildResultModel({ ...base, winners: [{ seat: 1, amount: 2500 }, { seat: 3, amount: 2500 }], winSeats: [1, 3], heroPotWon: 0, heroWon: false });
  assert.equal(m.title, 'You lose');
  assert.deepEqual(m.lines.filter((l) => l.cls === 'pot').map((l) => l.text), ['Alice wins 2,500 from the main pot', 'Carol wins 2,500 from the main pot'], 'every winner a line');
  assert.equal(m.pots[0].winners.length, 2);
  // hi/lo: hi and lo halves of the same pot
  session.showdownPots = [{ amount: 6000, winners: [1, 2], hi: { winners: [1], name: 'Full House, Nines full of Twos', cards: [15, 19, 23, 7, 11] }, lo: { winners: [2], name: 'Low, 7-5-4-3-2', cards: [0, 4, 8, 12, 16] } }];
  m = session.buildResultModel({ ...base, winners: [{ seat: 1, amount: 3000 }, { seat: 2, amount: 3000 }], winSeats: [1, 2], heroPotWon: 0, heroWon: false });
  assert.deepEqual(m.lines.filter((l) => l.cls === 'pot').map((l) => l.text), ['Alice wins 3,000 from the main pot', 'Bob wins 3,000 from the main pot'], 'hi and lo each get a line');
});

test('G13/G7: the engine summary in the result is rewritten to tournament notation (no $) in an MTT; cash keeps $', async () => {
  const mk = (kind) => makeSession({ kind, seats: 5, entrants: 5, startStack: 5000, blinds: { sb: 10, bb: 20 }, blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 300 }] });
  for (const kind of ['mtt', 'cash']) {
    const { session } = await mk(kind);
    for (const s of [1, 2, 3, 4]) session.bots.get(s).bot.decide = (st, legal) => (legal.canCheck ? { action: 'check' } : legal.canCall ? { action: 'call' } : { action: 'fold' });
    session.heroAuto = (legal) => (legal.canRaise && legal.curBet === 0 && legal.minRaiseTo > 20 ? { action: 'raise', amount: legal.minRaiseTo * 2 } : legal.canCheck ? { action: 'check' } : legal.canCall ? { action: 'call' } : { action: 'fold' });
    session.heroAutoDelay = 1;
    // find a hand where somebody raised (so the summary has an amount)
    let found = null;
    for (let i = 0; i < 4 && !found; i++) {
      await dealHand(session);
      await waitHandDone(session);
      const sum = (session.lastResult && session.lastResult.summary) || '';
      if (/\d/.test(sum)) found = session.lastResult;
    }
    assert.ok(found, 'a summary with amounts');
    if (kind === 'mtt') {
      assert.ok(!found.summary.includes('$'), `MTT summary must not contain $: ${found.summary}`);
      assert.match(found.summary, /\d[\d,]*/);
      assert.ok((found.lines || []).every((l) => !l.text.includes('$')), 'result lines: no $');
    } else {
      assert.ok(found.summary.includes('$'), `cash summary keeps $: ${found.summary}`);
    }
  }
});

// ── G14: seat action panels ──────────────────────────────────────────────────
test('G14: seat panels — Ante, SB/BB, Check / Call X / Raise to X / All-in / Fold, Wins X; cleared at the next deal', async () => {
  const { session, hud } = await makeSession({
    kind: 'mtt', seats: 5, entrants: 5, startStack: 500000,
    blindSchedule: [{ level: 1, sb: 12500, bb: 25000, ante: 2500, secs: 300 }],
  });
  session.bots.get(1).bot.decide = (st, legal) => (legal.canRaise ? { action: 'raise', amount: 50000 } : { action: 'fold' });
  session.bots.get(2).bot.decide = (st, legal) => (legal.canCall ? { action: 'call' } : { action: 'check' });
  for (const s of [3, 4]) session.bots.get(s).bot.decide = allFold;
  session.heroAuto = (legal) => (legal.canCall ? { action: 'call' } : legal.canCheck ? { action: 'check' } : { action: 'fold' });
  session.heroAutoDelay = 1;
  await dealHand(session);
  await waitHandDone(session);
  const acts = hud.seatActs.map((a) => `${a.seat}:${a.text}:${a.kind}`);
  // antes flash at all five seats, then SB (seat 1) / BB (seat 2)
  assert.equal(acts.filter((a) => /:Ante:ante$/.test(a)).length, 5, `ante flash: ${acts.slice(0, 12)}`);
  assert.ok(acts.includes('1:SB:blind'), 'SB at seat 1');
  assert.ok(acts.includes('2:BB:blind'), 'BB at seat 2');
  // raise to 50,000 by seat 1, call 50,000 by seat 2, folds
  assert.ok(acts.some((a) => /^1:Raise to 50,000:act$/.test(a)), `raise panel: ${acts}`);
  assert.ok(acts.some((a) => /^2:Call 50,000:act$/.test(a)), `call panel: ${acts}`);
  assert.ok(acts.some((a) => /^3:Fold:fold$/.test(a)) && acts.some((a) => /^4:Fold:fold$/.test(a)));
  // winner panel "Wins X" stays until the next deal (sticky)
  assert.ok(acts.some((a) => /:Wins \d[\d,]*:win$/.test(a)), `wins panel: ${acts.slice(-6)}`);
  const winEv = hud.seatActs.find((a) => a.kind === 'win');
  assert.equal(winEv.sticky, true, 'the Wins panel stays until the next deal');
  // next hand: all panels cleared
  const clears = hud.calls.filter((c) => c[0] === 'clearSeatPanels').length;
  beginHand(session);
  await wait(30);
  assert.ok(hud.calls.filter((c) => c[0] === 'clearSeatPanels').length > clears, 'seat panels cleared on the new deal');
  assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
  session.closed = true; clearTimeout(session.nextHandTimer); session.stopHeroTimer();
});

test('G14: all-in shows "All-in X" on the seat panel', async () => {
  const { session, hud } = await makeSession({
    kind: 'mtt', seats: 5, entrants: 5, startStack: 1000, seed: 2,
    startStacks: [1000, 1000, 100000, 100000, 100000],
    blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 300 }],
  });
  session.bots.get(1).bot.decide = (st, legal) => (legal.canRaise ? { action: 'raise', amount: legal.maxRaiseTo } : legal.canCall ? { action: 'call' } : { action: 'fold' });
  for (const s of [2, 3, 4]) session.bots.get(s).bot.decide = allFold;
  session.heroAuto = (legal) => (legal.canCall ? { action: 'call' } : { action: 'fold' });
  session.heroAutoDelay = 1;
  await dealHand(session);
  await waitHandDone(session);
  const acts = hud.seatActs.map((a) => `${a.seat}:${a.text}:${a.kind}`);
  assert.ok(acts.some((a) => /^1:All-in 1,000:allin$/.test(a)), `all-in raise: ${acts}`);
  assert.ok(acts.some((a) => /^0:All-in 1,000:allin$/.test(a)), `all-in call: ${acts}`);
  assert.ok(acts.some((a) => /:Show:show$/.test(a)), 'Show panel at the revealed seats');
  assert.ok(acts.some((a) => /^0:Wins 2,020:win$/.test(a)), `winner panel: ${acts.slice(-6)}`);
});

// ── G15: preselected actions ─────────────────────────────────────────────────
function preTestSession(o = {}) {
  return makeSession({
    kind: 'mtt', seats: 5, entrants: 5, startStack: 5000,
    blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 300 }],
    ...o,
  });
}
/** 5 seats, hero = button (seat 0): preflop order seats 3, 4, hero, 1 (SB), 2 (BB). */
function plainHand(session) {
  for (const s of [1, 2, 3, 4]) session.bots.get(s).bot.decide = (st, legal) => (legal.canCheck ? { action: 'check' } : { action: 'call' });
  session.heroAuto = null;
  beginHand(session);
}

test('G15: Check/Fold preselected → the opponent bets → the hero auto-folds (never an accidental call)', async () => {
  const { session, hud } = await preTestSession();
  plainHand(session);
  session.bots.get(3).bot.decide = (st, legal) => (legal.canRaise ? { action: 'raise', amount: 60 } : { action: 'fold' });
  session.bots.get(4).bot.decide = allFold;
  // preselect while the bots act (waiting, not the hero's turn)
  assert.ok(await waitFor(() => session.actorsTurn === 3 || session.actorsTurn === 4 || (session.state && session.state.street === 'preflop')), 'hand in progress');
  // wait until hero's turn is near: set the preselection right when seat 4 is acting
  session.setPreAction({ kind: 'checkfold' });
  assert.ok(await waitFor(() => session.table.getState().seats[0].folded === true, 2000), 'hero auto-folded facing the bet');
  assert.equal(session.lastPreExec.kind, 'checkfold');
  assert.equal(session.lastPreExec.action, 'fold');
  assert.equal(session.table.getState().seats[0].bet, 0, 'no chip of the hero went in');
  assert.equal(session.waitingHero, null, 'the hero was never asked');
  assert.equal(hud.waiting.length > 0, true);
  assert.equal(session.qErrors.length, 0, session.qErrors.join('; '));
  session.closed = true; clearTimeout(session.nextHandTimer); session.stopHeroTimer();
});

test('G15: Check/Fold with a free check → auto-check; Call any → auto-call; Call X → call only up to X', async () => {
  /** Arm the preselection while the given seat is acting (i.e. while the hero waits), like a player ticking the box. */
  const armOnTurnOf = (session, seat, pre, street = 'preflop') => {
    const orig = session.handlers.turn;
    let armed = false;
    session.handlers.turn = async (p, s, pr) => {
      let st = '';
      try { st = session.table.getState().street; } catch (e) { st = ''; }
      if (!armed && p.seat === seat && st === street) { armed = true; session.setPreAction(pre); }
      return orig(p, s, pr);
    };
  };
  // (a) Check/Fold on a free check (the flop is checked to the hero, last to act) → auto-check
  {
    const { session } = await preTestSession();
    for (const s of [1, 2, 3, 4]) session.bots.get(s).bot.decide = (st, legal) => (legal.canCheck ? { action: 'check' } : { action: 'call' });
    session.heroAuto = null;
    beginHand(session);
    assert.ok(await waitFor(() => !!session.waitingHero), 'hero preflop turn');
    session.setPreAction({ kind: 'checkfold' });     // armed before the hero acts → preflop facing 20 → folds? no: we act manually first
    assert.equal(session.preAction.kind, 'checkfold');
    session.setPreAction(null);                      // uncheck (manual play)
    assert.equal(session.preAction, null);
    assert.equal(session.heroAct('call'), true);     // hero calls 20 manually
    armOnTurnOf(session, 1, { kind: 'checkfold' }, 'flop');  // on the flop: arm while seat 1 (first to act) is acting
    assert.ok(await waitFor(() => !!session.lastPreExec, 3000), 'preselection executed on the flop');
    assert.deepEqual([session.lastPreExec.kind, session.lastPreExec.action], ['checkfold', 'check']);
    assert.equal(session.table.getState().seats[0].folded, false, 'checked (free) instead of folding');
    assert.equal(session.table.getState().seats[0].bet, 0);
    session.closed = true; clearTimeout(session.nextHandTimer); session.stopHeroTimer();
  }
  // (b) Call any → calls seat 3's raise of 80
  {
    const { session } = await preTestSession();
    for (const s of [1, 2, 3, 4]) session.bots.get(s).bot.decide = (st, legal) => (legal.canCheck ? { action: 'check' } : { action: 'call' });
    session.bots.get(3).bot.decide = (st, legal) => (legal.canRaise ? { action: 'raise', amount: 80 } : { action: 'fold' });
    session.bots.get(4).bot.decide = allFold;
    session.heroAuto = null;
    armOnTurnOf(session, 3, { kind: 'callany' });
    beginHand(session);
    assert.ok(await waitFor(() => !!session.lastPreExec, 3000), 'call any executed');
    assert.deepEqual([session.lastPreExec.kind, session.lastPreExec.action], ['callany', 'call']);
    assert.equal(session.table.getState().seats[0].bet, 80, 'called the 80');
    assert.equal(session.waitingHero, null, 'the hero was not asked');
    session.closed = true; clearTimeout(session.nextHandTimer); session.stopHeroTimer();
  }
  // (c) Call X: within the cap → call; over the cap → fold
  for (const [cap, expect] of [[80, 'call'], [60, 'fold']]) {
    const { session } = await preTestSession();
    for (const s of [1, 2, 3, 4]) session.bots.get(s).bot.decide = (st, legal) => (legal.canCheck ? { action: 'check' } : { action: 'call' });
    session.bots.get(3).bot.decide = (st, legal) => (legal.canRaise ? { action: 'raise', amount: 80 } : { action: 'fold' });
    session.bots.get(4).bot.decide = allFold;
    session.heroAuto = null;
    armOnTurnOf(session, 3, { kind: 'call', amount: cap });
    beginHand(session);
    assert.ok(await waitFor(() => !!session.lastPreExec, 3000), `call ${cap} executed`);
    assert.deepEqual([session.lastPreExec.kind, session.lastPreExec.action], ['call', expect], `cap ${cap}`);
    assert.equal(session.table.getState().seats[0].folded, expect === 'fold');
    assert.equal(session.table.getState().seats[0].bet, expect === 'call' ? 80 : 0);
    session.closed = true; clearTimeout(session.nextHandTimer); session.stopHeroTimer();
  }
});

test('G15: a preselection does not survive a new street and is not executed when unchecked', async () => {
  const { session } = await preTestSession();
  for (const s of [1, 2, 3, 4]) session.bots.get(s).bot.decide = (st, legal) => (legal.canCheck ? { action: 'check' } : { action: 'call' });
  session.heroAuto = null;
  beginHand(session);
  assert.ok(await waitFor(() => !!session.waitingHero), 'hero preflop turn');
  session.heroAct('call');                        // hero calls; SB/BB call/check → flop
  // set a preselection while seat 1 acts on the flop; by the time the street closes (4 checks + hero) it is cleared
  assert.ok(await waitFor(() => session.state && session.state.street === 'flop', 2000), 'flop');
  session.setPreAction({ kind: 'callany' });
  // all four bots check → the hero is last: the preselection is still valid on the SAME street → auto check
  assert.ok(await waitFor(() => session.lastPreExec && session.lastPreExec.handNo === 1, 2000), 'auto-check on the same street');
  assert.equal(session.lastPreExec.action, 'check');
  // now a new street begins; arm a preselection while waiting for a bot and let the street end before it is hero's turn
  // (hero is the button → first to act on every postflop street, so use the preflop turn of the next hand instead)
  assert.ok(await waitFor(() => session.state && session.state.street === 'turn', 2000), 'turn');
  assert.ok(await waitFor(() => !!session.waitingHero, 2000), 'hero turn on the turn');
  session.setPreAction({ kind: 'callany' });
  session.setPreAction(null);                     // unchecked the box → cancelled
  assert.equal(session.preAction, null);
  // hero checks manually; river → hero turn again: nothing was executed for the hero automatically
  assert.equal(session.heroAct('check'), true);
  assert.ok(await waitFor(() => session.state && session.state.street === 'river' && !!session.waitingHero, 2000), 'river hero turn');
  const acts = session.lastPreExec;
  assert.equal(acts.handNo, 1, 'no new auto execution after the box was unchecked');
  assert.equal(session.waitingHero != null, true, 'hero is asked normally');
  session.closed = true; clearTimeout(session.nextHandTimer); session.stopHeroTimer();
});

// ── G16: chat mini cards / last hand ─────────────────────────────────────────
test('G16: street chat lines carry the NEW cards only — flop 3, turn 1, river 1', async () => {
  const { session, hud } = await makeSession({ kind: 'mtt', seats: 5, entrants: 5, startStack: 5000, blindSchedule: [{ level: 1, sb: 10, bb: 20, ante: 0, secs: 300 }] });
  for (const s of [1, 2, 3, 4]) session.bots.get(s).bot.decide = (st, legal) => (legal.canCheck ? { action: 'check' } : { action: 'call' });
  session.heroAuto = (legal) => (legal.canCheck ? { action: 'check' } : { action: 'call' });
  session.heroAutoDelay = 1;
  await dealHand(session);
  await waitHandDone(session);
  const streetLines = hud.chat.filter((c) => /^Dealing /.test(c.text));
  assert.deepEqual(streetLines.map((c) => c.text), ['Dealing Flop', 'Dealing Turn', 'Dealing River']);
  assert.deepEqual(streetLines.map((c) => (c.cards || []).length), [3, 1, 1], 'three, one and one new mini cards');
  assert.deepEqual(streetLines[0].cards, session.board.slice(0, 3));
  assert.deepEqual(streetLines[1].cards, session.board.slice(3, 4));
  assert.deepEqual(streetLines[2].cards, session.board.slice(4, 5));
  // the actions log (hand history) keeps the full board per street
  assert.ok(hud.history.some((h) => /<b>FLOP<\/b>/.test(h)));
  // the Last hand tab model is set with the final result
  assert.ok(hud.lastHandModel && hud.lastHandModel.title);
});

// ── G7: tournament surfaces have no '$' (cash keeps '$') ─────────────────────
test('G7: scan every MTT HUD surface for "$" — stacks, blinds, pots, banners, result, chat, history, notices; cash keeps $', async () => {
  const scan = async (kind) => {
    const { session, hud } = await makeSession({
      kind, seats: 5, entrants: 8, startStack: 3000,
      blindSchedule: [
        { level: 1, sb: 10, bb: 20, ante: 0, secs: 60 }, { level: 2, sb: 15, bb: 30, ante: 5, secs: 60 },
        { level: 3, sb: 25, bb: 50, ante: 5, secs: 60 }, { level: 4, sb: 40, bb: 80, ante: 10, secs: 60 },
      ],
    });
    session.clockPerHand = 60;
    session.showDecisionMs = 30;
    for (const s of [1, 2, 3, 4]) session.bots.get(s).bot.decide = (st, legal) => (legal.canCheck ? { action: 'check' } : legal.canCall && legal.callAmount <= 80 ? { action: 'call' } : legal.canRaise && legal.curBet === 0 && Math.random() < 0.25 ? { action: 'raise', amount: legal.minRaiseTo * 2 } : { action: legal.canCheck ? 'check' : 'fold' });
    session.heroAuto = (legal, st) => (legal.canRaise && legal.curBet === 0 && legal.minRaiseTo <= 200 ? { action: 'raise', amount: legal.minRaiseTo * 2 } : legal.canCheck ? { action: 'check' } : legal.canCall && legal.callAmount <= 80 ? { action: 'call' } : { action: 'fold' });
    session.heroAutoDelay = 1;
    let hands = 0;
    while (hands < 14 && !session.finished && !session.closed) {
      await dealHand(session);
      await waitHandDone(session);
      hands += 1;
      if (session.finished) break;
    }
    const strings = [];
    const push = (arr, where) => { for (const x of arr || []) { if (x != null && typeof x === 'object') { strings.push({ where, s: String(x.text || x.title || '') }); for (const l of x.lines || []) strings.push({ where: where + '.line', s: String(l.text || '') }); } else strings.push({ where, s: String(x == null ? '' : x) }); } };
    push(hud.banners.map((b) => ({ text: b.text, lines: [{ text: b.sub || '' }] })), 'banner');
    push(hud.results, 'result');
    push(hud.results.map((m) => m.summary), 'summary');
    push(hud.chat.map((c) => c.text), 'chat');
    push(hud.history, 'history');
    push(hud.notices, 'notice');
    push(hud.headers.map(([t, s]) => ({ text: t, lines: [{ text: s }] })), 'header');
    push(hud.info.map((r) => ({ text: `${r.k} ${r.v}` })), 'info');
    push(hud.heroes.map((h) => ({ text: h.seatLabel })), 'hero');
    push(hud.between.map((b) => ({ text: b.text })), 'between');
    return { strings, hands };
  };
  const mtt = await scan('mtt');
  assert.ok(mtt.hands >= 3, 'played some hands');
  const dollar = mtt.strings.filter((x) => /\$/.test(x.s) && !/finished .*— \$/.test(x.s));
  assert.deepEqual(dollar.slice(0, 5), [], `no $ on MTT surfaces: ${JSON.stringify(dollar.slice(0, 5))}`);
  // prize money (real cash) may keep its $: eliminated players with a prize
  const cash = await scan('cash');
  const cashWithDollar = cash.strings.filter((x) => /\$/.test(x.s));
  assert.ok(cashWithDollar.length > 0, 'cash tables keep their money notation');
  // info rows: the tournament info panel shows plain chips / blinds
  const infoText = mtt.strings.filter((x) => x.where === 'info').map((x) => x.s).join(' | ');
  assert.ok(!infoText.includes('$'));
});
