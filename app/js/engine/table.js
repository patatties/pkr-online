// table.js — PokerTable: complete Hold'em / Omaha betting state machine
// (pure ES module, no DOM). Contract: work/notes/design.md §5.
//
// Supported variants: NLHE, PLHE, FLHE, PLO, PLO8, FLO.
// Betting: no-limit, pot-limit, fixed-limit (small bet preflop/flop, big bet
// turn/river, 4 bets per street: 1 bet + 3 raises, raise amount = raise-to total).
// Features: blinds/antes, button rotation (heads-up: button = SB, first preflop,
// last postflop), min-raise rules (all-in short raise does not reopen action),
// pot-limit max raise, all-in, side pots, uncalled bet returned, odd chip to
// first seat left of the button (hi gets odd chip on a hi/lo split), showdown
// order, muck of folded hands (reveal only at showdown), summary text.
//
// Money is handled in cents internally (rounded to 2 decimals on every move) so
// totals stay exactly conserved even with $0.05/$0.10 blinds.
//
// Events (payloads):
//   handStart  {handNo, button, blinds:{sb,bb,ante,sbSeat,bbSeat}}
//   blinds     {posts:[{seat, kind:'ante'|'sb'|'bb', amount}]}
//   hole       {seat, cards:[...]}          (real cards for every seat — UI must
//                                            only render the hero's; bots keep theirs)
//   turn       {seat, legal}
//   acted      {seat, action, amount, toAmount, allIn}   amount = chips moved now,
//                                            toAmount = seat street bet after
//   street     {street, board}              board = all community cards so far
//   showdown   {reveals:[{seat, cards, hand:{name, cards, cat}, lo}], pots:[{amount, winners, hi, lo}]}
//   handEnd    {handNo, winners:[{seat, amount}], stacks:[..], wentToShowdown, summary}
//   notEnoughPlayers {available, needed}

import { VARIANTS } from './variants.js';
import { makeDeck, shuffle } from './cards.js';
import { evaluateHoldem, evaluateOmaha, evaluateOmahaHiLo } from './evaluator.js';

const EPS = 1e-9;

/** Round to cents (half-up, float-noise safe). */
export function r2(x) {
  return Math.round(x * 100 + (x >= 0 ? 1e-6 : -1e-6)) / 100;
}

/** Money formatting: $1,250 for whole amounts, $12.50 for fractional ones. */
export function formatMoney(x) {
  const n = r2(x);
  const neg = n < 0;
  const a = Math.abs(n);
  const isInt = Math.abs(a - Math.round(a)) < 1e-9;
  const s = isInt ? String(Math.round(a)) : a.toFixed(2);
  const [i, f] = s.split('.');
  const withCommas = i.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${neg ? '-$' : '$'}${withCommas}${f ? `.${f}` : ''}`;
}

function blankSeat(index) {
  return {
    index,
    occupied: false,
    ghost: false, // seat cleared mid-hand; keeps committed chips for pot maths
    name: '',
    stack: 0,
    isHero: false,
    avatar: null,
    flag: null,
    botId: null,
    hole: null,
    revealed: false,
    folded: false,
    allIn: false,
    sittingOut: false,
    inHand: false,
    hasActed: false,
    bet: 0,
    committed: 0,
    lastAction: null,
    raiseAllowed: false,
  };
}

function cloneLegal(l) {
  if (!l) return null;
  const c = {
    actions: l.actions.slice(),
    canFold: l.canFold,
    canCheck: l.canCheck,
    canCall: l.canCall,
    callAmount: l.callAmount,
    canRaise: l.canRaise,
    isRaiseOpen: l.isRaiseOpen,
    minRaiseTo: l.minRaiseTo,
    maxRaiseTo: l.maxRaiseTo,
  };
  if (l.raiseUnit !== undefined) c.raiseUnit = l.raiseUnit;
  return c;
}

function sameSet(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

export class PokerTable {
  /**
   * @param {object} opts
   * @param {string} [opts.variant='NLHE']
   * @param {Array<null|{name,stack,isHero?,avatar?,flag?,botId?}>} [opts.seats]
   * @param {{sb:number, bb:number}} [opts.blinds]
   * @param {number} [opts.ante=0]
   * @param {() => number} [opts.rng]   seeded rng in [0,1) (default Math.random)
   * @param {number} [opts.maxSeats]    padded seats array length (6 or 10)
   * @param {number} [opts.chipStep=0.01] smallest chip unit for odd-chip splits: 0.01 for cash cents,
   *                                   1 for tournament chips (no fractional chips: 125 / 3 -> 42, 42, 41)
   */
  constructor({ variant = 'NLHE', seats = [], blinds = { sb: 0.5, bb: 1 }, ante = 0, rng, maxSeats, chipStep } = {}) {
    const v = VARIANTS[variant];
    if (!v) throw new Error(`Unknown variant: ${variant}`);
    this.variant = variant;
    this.v = v;
    this.maxSeats = Math.max(2, maxSeats || seats.length || 2, seats.length);
    this.rng = rng || Math.random;
    const cs = Number(chipStep);
    this.chipStep = (Number.isFinite(cs) && cs > 0) ? cs : 0.01;

    const sb = Number(blinds.sb);
    const bb = Number(blinds.bb);
    if (!(sb > 0) || !(bb > 0)) throw new Error('Blinds must be positive');
    if (sb > bb + EPS) throw new Error('Small blind cannot exceed big blind');
    this.blinds = { sb: r2(sb), bb: r2(bb) };
    const a = Number(ante) || 0;
    if (a < 0) throw new Error('Ante cannot be negative');
    this.ante = r2(a);

    this.seats = [];
    for (let i = 0; i < this.maxSeats; i++) this.seats.push(blankSeat(i));
    for (let i = 0; i < seats.length && i < this.maxSeats; i++) {
      if (seats[i]) this.addPlayer(i, seats[i]);
    }

    this.handNo = 0;
    this.street = 'idle';
    this.board = [];
    this.button = -1;
    this.actor = null;
    this.legal = null;
    this.currentBet = 0;
    this.lastFullRaiseSize = this.blinds.bb;
    this.minRaiseTo = this.blinds.bb;
    this.pot = 0;
    this.handOver = true;
    this.raiseUnit = this.blinds.bb;
    this.betsThisStreet = 0;
    this.sbSeat = -1;
    this.bbSeat = -1;
    this.deck = [];
    this._actionLog = [];
    this._listeners = new Map();
    this.lastSummary = '';
    this._revealedEarly = false;
  }

  // ---------------------------------------------------------------- events

  /** Subscribe to an engine event. Returns an unsubscribe function. */
  on(type, fn) {
    if (typeof fn !== 'function') throw new Error('Listener must be a function');
    let set = this._listeners.get(type);
    if (!set) {
      set = new Set();
      this._listeners.set(type, set);
    }
    set.add(fn);
    return () => this.off(type, fn);
  }

  off(type, fn) {
    const set = this._listeners.get(type);
    if (set) set.delete(fn);
  }

  _emit(type, payload) {
    const set = this._listeners.get(type);
    if (!set || set.size === 0) return;
    for (const fn of [...set]) fn(payload);
  }

  // ---------------------------------------------------------------- seating

  addPlayer(seat, player) {
    if (!Number.isInteger(seat) || seat < 0 || seat >= this.maxSeats) throw new Error(`Invalid seat: ${seat}`);
    const s = this.seats[seat];
    if (s.occupied) throw new Error(`Seat ${seat} is already occupied`);
    if (s.ghost && !this.handOver) throw new Error(`Seat ${seat} is still in a hand`);
    if (!player || typeof player.name !== 'string' || player.name.length === 0) throw new Error('Player needs a name');
    const stack = Number(player.stack);
    if (!Number.isFinite(stack) || stack < 0) throw new Error('Invalid stack');
    const fresh = blankSeat(seat);
    fresh.occupied = true;
    fresh.name = player.name;
    fresh.stack = r2(stack);
    fresh.isHero = !!player.isHero;
    fresh.avatar = player.avatar ?? null;
    fresh.flag = player.flag ?? null;
    fresh.botId = player.botId ?? null;
    this.seats[seat] = fresh;
    return this;
  }

  /**
   * Remove a player. If the player is in a live hand they are folded out (their
   * committed chips stay in the pot), the hand ends if only one player remains.
   */
  removePlayer(seat) {
    if (!Number.isInteger(seat) || seat < 0 || seat >= this.maxSeats) throw new Error(`Invalid seat: ${seat}`);
    const s = this.seats[seat];
    if (!s.occupied) return;
    if (s.inHand && !this.handOver) {
      const wasActor = this.actor === seat;
      const nm = s.name;
      const foldedAlready = s.folded;
      if (!foldedAlready) {
        s.folded = true;
        s.hasActed = true;
        s.raiseAllowed = false;
        s.lastAction = { action: 'fold', amount: 0 };
        this._actionLog.push({ seat, name: nm, action: 'fold', amount: 0, toAmount: s.bet, allIn: false, allInCall: false });
        this._emit('acted', { seat, action: 'fold', amount: 0, toAmount: s.bet, allIn: false });
      }
      // ghost: seat becomes empty but chips stay committed for pot maths
      s.occupied = false;
      s.ghost = true;
      s.name = '';
      s.isHero = false;
      s.avatar = null;
      s.flag = null;
      s.botId = null;
      s.stack = 0;
      s.hole = null;
      s.revealed = false;
      s.sittingOut = false;
      s.allIn = false;
      if (wasActor) {
        this.actor = null;
        this.legal = null;
      }
      if (this.handOver) return;
      const live = this.seats.filter((x) => x.inHand && !x.folded);
      if (live.length === 0) {
        this._cancelHand();
        return;
      }
      if (live.length === 1) {
        this._finishFold(live[0].index);
        return;
      }
      if (wasActor) this._advance((seat + 1) % this.maxSeats);
      return;
    }
    this.seats[seat] = blankSeat(seat);
  }

  /** Sit out / come back. Takes effect at the next hand (current hand is finished). */
  setSittingOut(seat, bool) {
    if (!Number.isInteger(seat) || seat < 0 || seat >= this.maxSeats) throw new Error(`Invalid seat: ${seat}`);
    const s = this.seats[seat];
    if (!s.occupied) throw new Error(`Seat ${seat} has no player`);
    s.sittingOut = !!bool;
    return this;
  }

  /** Change blinds/ante between hands. */
  setBlinds({ sb, bb }, ante = 0) {
    if (!this.handOver) throw new Error('Cannot change blinds during a hand');
    const nsb = Number(sb);
    const nbb = Number(bb);
    if (!(nsb > 0) || !(nbb > 0)) throw new Error('Blinds must be positive');
    if (nsb > nbb + EPS) throw new Error('Small blind cannot exceed big blind');
    const na = Number(ante) || 0;
    if (na < 0) throw new Error('Ante cannot be negative');
    this.blinds = { sb: r2(nsb), bb: r2(nbb) };
    this.ante = r2(na);
    this.lastFullRaiseSize = this.blinds.bb;
    this.minRaiseTo = this.blinds.bb;
    this.raiseUnit = this.blinds.bb;
    return this.blinds;
  }

  // ---------------------------------------------------------------- helpers

  _stacks() {
    return this.seats.map((s) => (s.occupied ? s.stack : null));
  }

  _statusOf(s) {
    if (!s.occupied) return 'out';
    if (s.inHand) {
      if (s.folded) return 'folded';
      if (s.allIn) return 'allin';
      return 'active';
    }
    if (s.stack <= 0) return 'out';
    if (s.sittingOut) return 'sitout';
    return 'active';
  }

  _limitUnit(street) {
    return street === 'turn' || street === 'river' ? r2(this.blinds.bb * 2) : this.blinds.bb;
  }

  _nextEligible(fromSeat) {
    for (let i = 1; i <= this.maxSeats; i++) {
      const s = this.seats[(fromSeat + i) % this.maxSeats];
      if (s.occupied && s.stack > 0 && !s.sittingOut) return s.index;
    }
    return -1;
  }

  /** In-hand seats clockwise starting at startIdx (inclusive). */
  _inHandOrderFrom(startIdx) {
    const out = [];
    for (let i = 0; i < this.maxSeats; i++) {
      const s = this.seats[(startIdx + i) % this.maxSeats];
      if (s.inHand) out.push(s);
    }
    return out;
  }

  /** Distance clockwise from the button (1 = first seat left of button, button last). */
  _btnDist(i) {
    const d = (i - this.button + this.maxSeats) % this.maxSeats;
    return d === 0 ? this.maxSeats : d;
  }

  _orderLeftOfButton(seatIdxs) {
    return seatIdxs.slice().sort((a, b) => this._btnDist(a) - this._btnDist(b));
  }

  /** Move chips from a seat's stack into the pot. Returns actual chips moved. */
  _pay(s, amount) {
    const amt = r2(Math.min(amount, s.stack));
    if (amt <= 0) return 0;
    s.stack = r2(s.stack - amt);
    if (s.stack < 0) s.stack = 0;
    s.bet = r2(s.bet + amt);
    s.committed = r2(s.committed + amt);
    this.pot = r2(this.pot + amt);
    if (s.stack <= 0) {
      s.stack = 0;
      s.allIn = true;
    }
    return amt;
  }

  /** Post an ante: goes to pot and committed but is NOT a street bet. */
  _postAnte(s, amount) {
    const amt = r2(Math.min(amount, s.stack));
    if (amt <= 0) return 0;
    s.stack = r2(s.stack - amt);
    if (s.stack < 0) s.stack = 0;
    s.committed = r2(s.committed + amt);
    this.pot = r2(this.pot + amt);
    if (s.stack <= 0) {
      s.stack = 0;
      s.allIn = true;
    }
    return amt;
  }

  // ---------------------------------------------------------------- start hand

  /**
   * Deal a new hand: rotate button, post antes/blinds, deal holes, open preflop
   * action. Returns false and emits 'notEnoughPlayers' when fewer than 2 seats
   * can play.
   */
  startHand() {
    if (!this.handOver) throw new Error('A hand is already in progress');

    const eligible = this.seats.filter((s) => s.occupied && s.stack > 0 && !s.sittingOut);

    // wipe transient state from the previous hand
    for (const s of this.seats) {
      s.ghost = false;
      s.hole = null;
      s.revealed = false;
      s.folded = false;
      s.allIn = false;
      s.inHand = false;
      s.hasActed = false;
      s.bet = 0;
      s.committed = 0;
      s.lastAction = null;
      s.raiseAllowed = false;
    }
    this.board = [];
    this.pot = 0;
    this.actor = null;
    this.legal = null;
    this.currentBet = 0;
    this._actionLog = [];
    this.lastSummary = '';
    this.deck = [];
    this._revealedEarly = false;

    if (eligible.length < 2) {
      this.street = 'idle';
      this.handOver = true;
      this.sbSeat = -1;
      this.bbSeat = -1;
      this._emit('notEnoughPlayers', { available: eligible.length, needed: 2 });
      return false;
    }

    this.handNo += 1;
    this.handOver = false;

    // button moves to the next eligible seat clockwise (first hand: from seat 0)
    let b = this.button;
    for (let i = 0; i < this.maxSeats; i++) {
      b = (b + 1) % this.maxSeats;
      const s = this.seats[b];
      if (s.occupied && s.stack > 0 && !s.sittingOut) break;
    }
    this.button = b;

    const n = eligible.length;
    if (n === 2) {
      // heads-up: button posts SB, other player posts BB
      this.sbSeat = this.button;
      this.bbSeat = this._nextEligible(this.button);
    } else {
      this.sbSeat = this._nextEligible(this.button);
      this.bbSeat = this._nextEligible(this.sbSeat);
    }

    for (const s of eligible) s.inHand = true;

    // deal hole cards round-robin starting left of the button
    const deck = shuffle(makeDeck(), this.rng);
    this.deck = deck;
    const holeCount = this.v.hole;
    const order = this._inHandOrderFrom((this.button + 1) % this.maxSeats);
    for (const s of order) s.hole = [];
    for (let r = 0; r < holeCount; r++) {
      for (const s of order) s.hole.push(deck.pop());
    }

    this.street = 'preflop';
    this.board = [];

    this._emit('handStart', {
      handNo: this.handNo,
      button: this.button,
      blinds: { sb: this.blinds.sb, bb: this.blinds.bb, ante: this.ante, sbSeat: this.sbSeat, bbSeat: this.bbSeat },
    });

    // antes then blinds
    const posts = [];
    if (this.ante > 0) {
      for (const s of order) {
        const amt = this._postAnte(s, this.ante);
        if (amt > 0) posts.push({ seat: s.index, kind: 'ante', amount: amt });
      }
    }
    {
      const s = this.seats[this.sbSeat];
      const amt = this._pay(s, this.blinds.sb);
      posts.push({ seat: s.index, kind: 'sb', amount: amt });
    }
    {
      const s = this.seats[this.bbSeat];
      const amt = this._pay(s, this.blinds.bb);
      posts.push({ seat: s.index, kind: 'bb', amount: amt });
    }
    this._emit('blinds', { posts });

    // hole events (one per dealt seat, in deal order)
    for (const s of order) {
      this._emit('hole', { seat: s.index, cards: s.hole.slice() });
    }

    // preflop state
    let maxBet = 0;
    for (const s of this.seats) if (s.inHand && s.bet > maxBet) maxBet = s.bet;
    this.currentBet = Math.max(this.blinds.bb, maxBet);
    this.lastFullRaiseSize = this.blinds.bb;
    this.raiseUnit = this._limitUnit('preflop');
    this.betsThisStreet = this.v.betting === 'limit' ? 1 : 0; // BB counts as the first bet in limit
    this.minRaiseTo = r2(this.currentBet + (this.v.betting === 'limit' ? this.raiseUnit : this.lastFullRaiseSize));
    for (const s of order) s.raiseAllowed = !s.allIn;

    const startFrom = n === 2 ? this.button : (this.bbSeat + 1) % this.maxSeats;
    this._advance(startFrom);
    return true;
  }

  // ---------------------------------------------------------------- legal actions

  _computeLegal(seat) {
    const s = this.seats[seat];
    const callAmount = r2(Math.max(0, this.currentBet - s.bet));
    const canCheck = callAmount <= EPS;
    const canCall = callAmount > EPS;
    const canActCount = this.seats.filter((x) => x.inHand && !x.folded && !x.allIn).length;
    let isRaiseOpen = !!s.raiseAllowed && canActCount > 1;
    const stackTotal = r2(s.stack + s.bet);
    const betting = this.v.betting;
    if (betting === 'limit' && this.betsThisStreet >= 4) isRaiseOpen = false;

    let minRaiseTo;
    let maxRaiseTo;
    let canRaise;
    let raiseUnit;

    if (betting === 'limit') {
      raiseUnit = this.raiseUnit;
      minRaiseTo = r2(this.currentBet + raiseUnit);
      const stepsByCap = 4 - this.betsThisStreet;
      const stepsByStack = Math.floor((stackTotal - this.currentBet) / raiseUnit + 1e-9);
      const steps = Math.min(stepsByCap, Math.max(0, stepsByStack));
      maxRaiseTo = r2(this.currentBet + steps * raiseUnit);
      canRaise = isRaiseOpen && steps >= 1;
    } else {
      const theoreticalMin = r2(this.currentBet + this.lastFullRaiseSize);
      let cap = stackTotal;
      if (betting === 'pot-limit') {
        const potMax = r2(this.currentBet + this.pot + callAmount);
        if (potMax < cap) cap = potMax;
      }
      maxRaiseTo = r2(cap);
      minRaiseTo = theoreticalMin;
      // short all-in: the only legal raise is all-in, below the normal min-raise
      if (stackTotal > this.currentBet + EPS && stackTotal < theoreticalMin - EPS) {
        minRaiseTo = r2(stackTotal);
      }
      canRaise = isRaiseOpen && maxRaiseTo > this.currentBet + EPS && maxRaiseTo >= minRaiseTo - EPS;
    }

    const actions = ['fold'];
    actions.push(canCheck ? 'check' : 'call');
    if (canRaise) actions.push('raise');

    const legal = {
      actions,
      canFold: true,
      canCheck,
      canCall,
      callAmount,
      canRaise,
      isRaiseOpen,
      minRaiseTo,
      maxRaiseTo,
    };
    if (raiseUnit !== undefined) legal.raiseUnit = raiseUnit;
    return legal;
  }

  /** Legal action set when it is seat's turn, otherwise null. */
  legalFor(seat) {
    if (this.handOver || this.street === 'idle' || this.actor === null) return null;
    if (seat !== this.actor) return null;
    return cloneLegal(this._computeLegal(seat));
  }

  // ---------------------------------------------------------------- action flow

  _setTurn(seat) {
    this.actor = seat;
    this.legal = this._computeLegal(seat);
    this._emit('turn', { seat, legal: cloneLegal(this.legal) });
  }

  _findNextActor(startFrom) {
    const live = this.seats.filter((s) => s.inHand && !s.folded);
    const canAct = live.filter((s) => !s.allIn);
    if (canAct.length === 0) return null;
    if (canAct.length === 1) {
      // lone player with chips: only acts if they still owe chips to an all-in bet
      const s = canAct[0];
      return s.bet < this.currentBet - EPS ? s.index : null;
    }
    for (let i = 0; i < this.maxSeats; i++) {
      const s = this.seats[(startFrom + i) % this.maxSeats];
      if (!s.inHand || s.folded || s.allIn) continue;
      if (s.bet < this.currentBet - EPS || !s.hasActed) return s.index;
    }
    return null;
  }

  /**
   * After an action (or at street start): give the turn to the next player, or
   * close the street and keep going until a turn is found or the hand ends.
   */
  _advance(startFrom) {
    let from = startFrom;
    for (;;) {
      const live = this.seats.filter((s) => s.inHand && !s.folded);
      if (live.length === 0) {
        this._cancelHand();
        return;
      }
      if (live.length === 1) {
        this._finishFold(live[0].index);
        return;
      }
      const next = this._findNextActor(from);
      if (next !== null) {
        this._setTurn(next);
        return;
      }
      const over = this._completeStreet();
      if (over) return;
      from = (this.button + 1) % this.maxSeats;
    }
  }

  /** Refund an unmatched wager (unique highest contributor above the second highest). */
  _refundUncalled() {
    let max = 0;
    let maxSeat = null;
    let tie = false;
    for (const s of this.seats) {
      if (s.committed > max + EPS) {
        max = s.committed;
        maxSeat = s;
        tie = false;
      } else if (s.committed > 0 && Math.abs(s.committed - max) <= EPS) {
        tie = true;
      }
    }
    if (!maxSeat || tie) return 0;
    let second = 0;
    for (const s of this.seats) {
      if (s !== maxSeat && s.committed > second) second = s.committed;
    }
    const excess = r2(max - second);
    if (excess <= EPS) return 0;
    if (!maxSeat.occupied) {
      // the unmatched excess belongs to a seat that was removed from the table
      // mid-hand; leave it in the pot (it is awarded to the remaining live players).
      return 0;
    }
    maxSeat.committed = r2(maxSeat.committed - excess);
    maxSeat.stack = r2(maxSeat.stack + excess);
    if (maxSeat.bet > 0) maxSeat.bet = r2(Math.max(0, maxSeat.bet - excess));
    this.pot = r2(this.pot - excess);
    if (maxSeat.stack > 0 && maxSeat.allIn) maxSeat.allIn = false;
    return excess;
  }

  /** Side pots from committed chips: [{amount, eligible:[seat]}], merged equal layers. */
  _computePots() {
    const contributors = this.seats.filter((s) => s.committed > EPS);
    if (contributors.length === 0) return [];
    const levels = [...new Set(contributors.map((s) => s.committed))].sort((a, b) => a - b);
    const pots = [];
    let prev = 0;
    for (const L of levels) {
      let layer = 0;
      for (const s of contributors) {
        layer += Math.min(s.committed, L) - Math.min(s.committed, prev);
      }
      layer = r2(layer);
      if (layer > EPS) {
        const eligible = this.seats
          .filter((s) => s.inHand && !s.folded && s.committed >= L - EPS)
          .map((s) => s.index);
        const last = pots[pots.length - 1];
        if (last && (eligible.length === 0 || sameSet(last.eligible, eligible))) {
          last.amount = r2(last.amount + layer);
        } else {
          pots.push({ amount: layer, eligible });
        }
      }
      prev = L;
    }
    return pots;
  }

  /** Close the current betting street. Returns true when the hand proceeded to showdown. */
  _completeStreet() {
    this._refundUncalled();
    for (const s of this.seats) {
      s.bet = 0;
      s.hasActed = false;
    }
    // G11: once no further betting decision is possible (everyone still in the hand is all-in, or
    // only one player has chips left), the live hands become public BEFORE the next board cards.
    // Emitted once; carries cards only (no evaluation, no winner).
    const liveNow = this.seats.filter((s) => s.inHand && !s.folded);
    if (!this._revealedEarly && liveNow.length >= 2 && liveNow.filter((s) => !s.allIn).length <= 1) {
      this._revealedEarly = true;
      for (const s of liveNow) s.revealed = true;
      this._emit('reveal', {
        reason: 'allin',
        seats: liveNow.map((s) => ({ seat: s.index, cards: (s.hole || []).slice() })),
      });
    }
    if (this.street === 'river') {
      this._goShowdown();
      return true;
    }
    const next = this.street === 'preflop' ? 'flop' : this.street === 'flop' ? 'turn' : 'river';
    this.street = next;
    if (next === 'flop') {
      this.board.push(this.deck.pop(), this.deck.pop(), this.deck.pop());
    } else {
      this.board.push(this.deck.pop());
    }
    this.currentBet = 0;
    this.lastFullRaiseSize = this.blinds.bb;
    this.raiseUnit = this._limitUnit(next);
    this.betsThisStreet = 0;
    this.minRaiseTo = this._limitUnit(next);
    for (const s of this.seats) {
      if (s.inHand && !s.folded && !s.allIn) s.raiseAllowed = true;
    }
    this._emit('street', { street: next, board: this.board.slice() });
    return false;
  }

  /**
   * Apply an action for the seat whose turn it is.
   * action: 'fold' | 'check' | 'call' | 'raise'; amount (raise only) = raise-TO total.
   * Throws Error on any invalid action (state is left unchanged).
   */
  act(seat, action, amount) {
    if (this.handOver || this.street === 'idle' || this.actor === null) throw new Error('No hand in progress');
    if (seat !== this.actor) throw new Error(`It is not seat ${seat}'s turn (actor is ${this.actor})`);
    const s = this.seats[seat];
    const name = s.name;
    const legal = this._computeLegal(seat);
    if (!['fold', 'check', 'call', 'raise'].includes(action)) throw new Error(`Unknown action: ${action}`);
    if (!legal.actions.includes(action)) throw new Error(`Illegal action '${action}' for seat ${seat}`);

    let moved = 0;
    let allIn = false;
    let toAmount = s.bet;
    let logAllIn = false;
    let logAllInCall = false;

    if (action === 'fold') {
      s.folded = true;
      s.hasActed = true;
      s.raiseAllowed = false;
      s.lastAction = { action: 'fold', amount: 0 };
    } else if (action === 'check') {
      s.hasActed = true;
      s.raiseAllowed = false;
      s.lastAction = { action: 'check', amount: 0 };
    } else if (action === 'call') {
      const chips = r2(Math.min(legal.callAmount, s.stack));
      this._pay(s, chips);
      moved = chips;
      s.hasActed = true;
      s.raiseAllowed = false;
      s.lastAction = { action: 'call', amount: chips };
      toAmount = s.bet;
      allIn = s.allIn;
      logAllIn = allIn;
      logAllInCall = allIn;
    } else {
      // raise
      let raiseTo;
      if (amount === undefined || amount === null) raiseTo = legal.minRaiseTo;
      else {
        raiseTo = Number(amount);
        if (!Number.isFinite(raiseTo)) throw new Error('Invalid raise amount');
      }
      raiseTo = r2(raiseTo);
      // F3: whole-chip games only accept whole chips (a fractional bot raise must not leak cents into stacks)
      if (this.chipStep >= 1) raiseTo = Math.round(raiseTo);
      if (this.v.betting === 'limit') {
        const step = this.raiseUnit;
        const diff = (raiseTo - this.currentBet) / step;
        if (Math.abs(diff - Math.round(diff)) > 1e-6 || raiseTo < legal.minRaiseTo - EPS || raiseTo > legal.maxRaiseTo + EPS) {
          throw new Error(`Limit raise must be ${formatMoney(legal.minRaiseTo)}..${formatMoney(legal.maxRaiseTo)} in steps of ${formatMoney(step)}`);
        }
      } else {
        if (raiseTo < legal.minRaiseTo - EPS) throw new Error(`Raise too small: minimum is ${legal.minRaiseTo}`);
        if (raiseTo > legal.maxRaiseTo + EPS) throw new Error(`Raise too large: maximum is ${legal.maxRaiseTo}`);
        if (raiseTo > legal.maxRaiseTo) raiseTo = legal.maxRaiseTo;
      }
      if (raiseTo <= s.bet + EPS) throw new Error('Raise must increase the seat bet');
      const chips = r2(raiseTo - s.bet);
      if (chips > s.stack + EPS) throw new Error('Raise exceeds stack');
      const prevCurrentBet = this.currentBet;
      this._pay(s, chips);
      moved = chips;
      const increment = r2(raiseTo - prevCurrentBet);
      const isFullRaise = increment >= this.lastFullRaiseSize - EPS;
      this.currentBet = raiseTo;
      this.betsThisStreet += 1;
      if (isFullRaise) {
        this.lastFullRaiseSize = increment;
        for (const o of this.seats) {
          if (o.index !== seat && o.inHand && !o.folded && !o.allIn) {
            o.hasActed = false;
            o.raiseAllowed = true;
          }
        }
      }
      this.minRaiseTo = r2(this.currentBet + (this.v.betting === 'limit' ? this.raiseUnit : this.lastFullRaiseSize));
      s.hasActed = true;
      s.raiseAllowed = false;
      s.lastAction = { action: 'raise', amount: chips };
      toAmount = s.bet;
      allIn = s.allIn;
      logAllIn = allIn;
    }

    this._actionLog.push({ seat, name, action, amount: moved, toAmount, allIn: !!allIn, allInCall: logAllInCall });
    this.actor = null;
    this.legal = null;
    this._emit('acted', { seat, action, amount: moved, toAmount, allIn: !!allIn });
    this._advance((seat + 1) % this.maxSeats);
  }

  // ---------------------------------------------------------------- showdown / payouts

  /**
   * Odd chips: the pot is split in the smallest chip unit (cash: cents, tournament: whole chips), the
   * remainder goes one unit each to the winners ordered left of the button. The sum is ALWAYS the pot
   * (no rounding up twice: 125 / 3 -> 42, 42, 41; $0.25 / 2 -> $0.13, $0.12).
   */
  _distribute(amount, winnersOrdered) {
    const out = new Map();
    const step = this.chipStep > 0 ? this.chipStep : 0.01;
    const units = Math.round(amount / step);
    const n = winnersOrdered.length;
    if (n === 0 || units <= 0) return out;
    const base = Math.floor(units / n);
    let rem = units - base * n;
    for (const seat of winnersOrdered) {
      let c = base;
      if (rem > 0) {
        c += 1;
        rem -= 1;
      }
      out.set(seat, r2(c * step));
    }
    return out;
  }

  _evaluateSeat(s) {
    if (this.v.family === 'omaha') {
      if (this.v.hiLo) {
        const h = evaluateOmahaHiLo(s.hole, this.board);
        return { hi: h.hi, lo: h.lo, hand: h.hi };
      }
      const h = evaluateOmaha(s.hole, this.board);
      return { hi: h, lo: null, hand: h };
    }
    const h = evaluateHoldem(s.hole, this.board);
    return { hi: h, lo: null, hand: h };
  }

  _goShowdown() {
    this.street = 'showdown';
    this.actor = null;
    this.legal = null;
    for (const s of this.seats) {
      s.bet = 0;
      s.hasActed = false;
    }
    const pots = this._computePots();
    const live = this.seats.filter((s) => s.inHand && !s.folded);
    const order = this._orderLeftOfButton(live.map((s) => s.index));

    const evalMap = new Map();
    for (const s of live) {
      s.revealed = true;
      evalMap.set(s.index, this._evaluateSeat(s));
    }

    const winMap = new Map();
    const addWin = (seat, amt) => winMap.set(seat, r2((winMap.get(seat) || 0) + amt));
    const potResults = [];

    for (const p of pots) {
      const elig = p.eligible.filter((i) => evalMap.has(i));
      if (elig.length === 0) continue;

      // high winners (ties broken by odd-chip order, not by hand strength)
      let hiBest = -Infinity;
      let hiWinners = [];
      for (const i of elig) {
        const sc = evalMap.get(i).hi.score;
        if (sc > hiBest) {
          hiBest = sc;
          hiWinners = [i];
        } else if (sc === hiBest) hiWinners.push(i);
      }
      hiWinners = order.filter((i) => hiWinners.includes(i));

      let loWinners = [];
      if (this.v.hiLo) {
        let loBest = -Infinity;
        for (const i of elig) {
          const lo = evalMap.get(i).lo;
          if (!lo) continue;
          if (lo.score > loBest) {
            loBest = lo.score;
            loWinners = [i];
          } else if (lo.score === loBest) loWinners.push(i);
        }
        loWinners = order.filter((i) => loWinners.includes(i));
      }

      const hiInfo = evalMap.get(hiWinners[0]).hi;
      const hiRes = { winners: hiWinners.slice(), name: hiInfo.name, cards: hiInfo.cards.slice() };

      if (loWinners.length > 0) {
        // hi/lo split: lo gets floor(half) in chip units, hi gets the odd unit
        const step = this.chipStep > 0 ? this.chipStep : 0.01;
        const units = Math.round(p.amount / step);
        const loAmt = r2(Math.floor(units / 2) * step);
        const hiAmt = r2(p.amount - loAmt);
        const hiDist = this._distribute(hiAmt, hiWinners);
        const loDist = this._distribute(loAmt, loWinners);
        for (const [seat, amt] of hiDist) addWin(seat, amt);
        for (const [seat, amt] of loDist) addWin(seat, amt);
        const loInfo = evalMap.get(loWinners[0]).lo;
        const loRes = { winners: loWinners.slice(), name: loInfo.name, cards: loInfo.cards.slice() };
        hiRes.amounts = hiWinners.map((i) => hiDist.get(i) || 0);
        loRes.amounts = loWinners.map((i) => loDist.get(i) || 0);
        const pay = new Map();
        for (const [seat, amt] of [...hiDist.entries(), ...loDist.entries()]) pay.set(seat, r2((pay.get(seat) || 0) + amt));
        potResults.push({
          amount: p.amount,
          winners: [...new Set([...hiWinners, ...loWinners])],
          hi: hiRes,
          lo: loRes,
          payouts: [...pay.entries()].map(([seat, amount]) => ({ seat, amount })),
        });
      } else {
        const dist = this._distribute(p.amount, hiWinners);
        for (const [seat, amt] of dist) addWin(seat, amt);
        hiRes.amounts = hiWinners.map((i) => dist.get(i) || 0);
        potResults.push({
          amount: p.amount, winners: hiWinners.slice(), hi: hiRes, lo: null,
          payouts: hiWinners.map((i) => ({ seat: i, amount: dist.get(i) || 0 })),
        });
      }
    }

    const winners = [...winMap.entries()]
      .filter(([, a]) => a > 0)
      .map(([seat, amount]) => ({ seat, amount }))
      .sort((a, b) => a.seat - b.seat);
    for (const w of winners) {
      const s = this.seats[w.seat];
      s.stack = r2(s.stack + w.amount);
    }

    const reveals = order.map((i) => {
      const ev = evalMap.get(i);
      const s = this.seats[i];
      return {
        seat: i,
        cards: s.hole.slice(),
        hand: { name: ev.hi.name, cards: ev.hi.cards.slice(), cat: ev.hi.cat },
        lo: ev.lo ? { name: ev.lo.name, cards: ev.lo.cards.slice(), cat: ev.lo.cat } : null,
      };
    });

    this._emit('showdown', { reveals, pots: potResults });

    // close out
    for (const s of this.seats) {
      s.bet = 0;
      s.committed = 0;
      s.hasActed = false;
      s.inHand = false;
    }
    this.pot = 0;
    this.actor = null;
    this.legal = null;
    this.street = 'idle';
    this.handOver = true;
    this.currentBet = 0;
    this.minRaiseTo = 0;

    const summary = this._buildSummary(winners, true, evalMap);
    this.lastSummary = summary;
    this._emit('handEnd', {
      handNo: this.handNo,
      winners,
      stacks: this._stacks(),
      wentToShowdown: true,
      summary,
    });
  }

  _finishFold(winnerIdx) {
    this._refundUncalled();
    for (const s of this.seats) {
      s.bet = 0;
      s.hasActed = false;
    }
    const pots = this._computePots();
    const winner = winnerIdx !== null ? this.seats[winnerIdx] : null;
    let total = 0;
    for (const p of pots) total = r2(total + p.amount);
    const winners = [];
    if (winner && total > 0) {
      winner.stack = r2(winner.stack + total);
      winners.push({ seat: winner.index, amount: total });
    }
    this.pot = 0;
    for (const s of this.seats) {
      s.bet = 0;
      s.committed = 0;
      s.hasActed = false;
      s.inHand = false;
    }
    this.actor = null;
    this.legal = null;
    this.street = 'idle';
    this.handOver = true;
    this.currentBet = 0;
    this.minRaiseTo = 0;

    const summary = this._buildSummary(winners, false, null);
    this.lastSummary = summary;
    this._emit('handEnd', {
      handNo: this.handNo,
      winners,
      stacks: this._stacks(),
      wentToShowdown: false,
      summary,
    });
  }

  _cancelHand() {
    for (const s of this.seats) {
      // refund chips already committed by seats that are still at the table
      if (s.occupied && s.committed > 0) s.stack = r2(s.stack + s.committed);
      s.bet = 0;
      s.committed = 0;
      s.hasActed = false;
      s.inHand = false;
      s.folded = false;
      s.allIn = false;
    }
    this.pot = 0;
    this.actor = null;
    this.legal = null;
    this.street = 'idle';
    this.handOver = true;
    this.currentBet = 0;
    this.minRaiseTo = 0;
    this.lastSummary = 'Hand cancelled';
    this._emit('handEnd', {
      handNo: this.handNo,
      winners: [],
      stacks: this._stacks(),
      wentToShowdown: false,
      summary: 'Hand cancelled',
    });
  }

  _buildSummary(winners, wentToShowdown, evalMap) {
    const parts = [];
    for (const e of this._actionLog) {
      if (e.action === 'fold') parts.push(`${e.name} folds`);
      else if (e.action === 'check') parts.push(`${e.name} checks`);
      else if (e.action === 'call') {
        parts.push(`${e.name} calls ${formatMoney(e.amount)}${e.allInCall ? ' (all-in)' : ''}`);
      } else if (e.action === 'raise') {
        parts.push(`${e.name} raises to ${formatMoney(e.toAmount)}${e.allIn ? ' (all-in)' : ''}`);
      }
    }
    const results = [];
    if (wentToShowdown && evalMap) {
      for (const w of winners) {
        const ev = evalMap.get(w.seat);
        const nm = this.seats[w.seat].name;
        if (ev) results.push(`${nm} wins ${formatMoney(w.amount)} with ${ev.hi.name}`);
        else results.push(`${nm} wins ${formatMoney(w.amount)}`);
      }
      if (results.length === 0) results.push('Pot split');
    } else {
      for (const w of winners) {
        const nm = this.seats[w.seat].name;
        results.push(`${nm} wins ${formatMoney(w.amount)}`);
      }
    }
    let out = parts.join(', ');
    if (results.length) out = out.length ? `${out}. ${results.join('; ')}` : results.join('; ');
    return out;
  }

  // ---------------------------------------------------------------- state snapshot

  /**
   * Live snapshot (plain data, safe for UI). hole cards are exposed for the
   * hero at all times and for other seats only after they are revealed at
   * showdown (kept visible until the next hand starts).
   */
  getState() {
    const pots = this._computePots();
    const seats = this.seats.map((s) => {
      const status = this._statusOf(s);
      const showHole = s.occupied && !!s.hole && (s.isHero || s.revealed);
      const o = {
        index: s.index,
        name: s.occupied ? s.name : '',
        stack: s.occupied ? s.stack : 0,
        bet: s.occupied ? s.bet : 0,
        committed: s.occupied ? s.committed : 0,
        hole: showHole ? s.hole.slice() : null,
        folded: s.occupied ? s.folded : false,
        allIn: s.occupied ? s.allIn : false,
        sittingOut: s.occupied ? s.sittingOut : true,
        out: status === 'out',
        hasActed: s.occupied ? s.hasActed : false,
        status,
        lastAction: s.occupied && s.lastAction ? { action: s.lastAction.action, amount: s.lastAction.amount } : null,
        isHero: s.occupied && s.isHero,
        empty: !s.occupied,
      };
      if (s.occupied) {
        o.avatar = s.avatar;
        o.flag = s.flag;
        o.botId = s.botId;
      }
      return o;
    });

    const state = {
      handNo: this.handNo,
      variant: this.variant,
      street: this.street,
      board: this.board.slice(),
      button: this.button,
      actor: this.actor,
      currentBet: this.currentBet,
      minRaiseTo: this.minRaiseTo,
      pot: this.pot,
      pots,
      seats,
      legal: this.actor !== null && !this.handOver ? cloneLegal(this._computeLegal(this.actor)) : null,
      handOver: this.handOver,
      // extras (not required by the contract, safe to ignore)
      maxSeats: this.maxSeats,
      blinds: { sb: this.blinds.sb, bb: this.blinds.bb },
      ante: this.ante,
      sbSeat: this.sbSeat,
      bbSeat: this.bbSeat,
    };
    if (this.v.betting === 'limit') state.raiseUnit = this.raiseUnit;
    return state;
  }
}

export default PokerTable;
