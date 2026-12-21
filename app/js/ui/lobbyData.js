// PKR — lobby data: stable pseudorandom cash tables, Sit & Go's and tournaments.
// Player usernames / flags / avatars come from engine/botData.js (BOTS) when present.
import { log } from '../store.js';
import { buildBlindSchedule, MTT_STRUCTURES } from '../engine/tournament.js';
export { MTT_STRUCTURES };

// ── seeded PRNG (stable) ─────────────────────────────────────────────────────
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const COUNTRIES = [
  { code: 'gb', name: 'United Kingdom' }, { code: 'us', name: 'United States' },
  { code: 'ca', name: 'Canada' }, { code: 'de', name: 'Germany' },
  { code: 'fr', name: 'France' }, { code: 'nl', name: 'Netherlands' },
  { code: 'be', name: 'Belgium' }, { code: 'es', name: 'Spain' },
  { code: 'it', name: 'Italy' }, { code: 'se', name: 'Sweden' },
  { code: 'no', name: 'Norway' }, { code: 'dk', name: 'Denmark' },
  { code: 'ie', name: 'Ireland' }, { code: 'at', name: 'Austria' },
  { code: 'pt', name: 'Portugal' }, { code: 'pl', name: 'Poland' },
  { code: 'au', name: 'Australia' }, { code: 'br', name: 'Brazil' },
  { code: 'ru', name: 'Russia' }, { code: 'jp', name: 'Japan' },
];

export const VARIANT_INFO = {
  NLHE: { id: 'NLHE', name: "No Limit Hold'em", short: "NL Hold'em", family: 'holdem', betting: 'no-limit', hole: 2 },
  PLHE: { id: 'PLHE', name: "Pot Limit Hold'em", short: "PL Hold'em", family: 'holdem', betting: 'pot-limit', hole: 2 },
  FLHE: { id: 'FLHE', name: "Fixed Limit Hold'em", short: "Limit Hold'em", family: 'holdem', betting: 'limit', hole: 2 },
  PLO: { id: 'PLO', name: 'Pot Limit Omaha', short: 'PL Omaha', family: 'omaha', betting: 'pot-limit', hole: 4 },
  PLO8: { id: 'PLO8', name: 'Pot Limit Omaha Hi/Lo', short: 'PL Omaha Hi/Lo', family: 'omaha', betting: 'pot-limit', hole: 4, hiLo: true },
  FLO: { id: 'FLO', name: 'Fixed Limit Omaha', short: 'Limit Omaha', family: 'omaha', betting: 'limit', hole: 4 },
};

export const LIMIT_LABEL = { 'no-limit': 'No Limit', 'pot-limit': 'Pot Limit', 'limit': 'Fixed Limit' };

// Stakes ladder for the filter / create-table / quick-seat selects: [sb, bb]
export const STAKES_LADDER = [
  [0.02, 0.05], [0.05, 0.10], [0.10, 0.25], [0.25, 0.50], [0.50, 1], [1, 2], [2, 5], [5, 10],
];

export function stakesLabel(sb, bb) {
  const f = (x) => {
    const v = Number(x) || 0;
    if (Math.abs(v - Math.round(v)) < 1e-9) return '$' + Math.round(v).toLocaleString('en-US');
    return '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  };
  return f(sb) + '/' + f(bb);
}

function stakesKey(sb, bb) { return `${sb}-${bb}`; }

// ── Fallback bots (only used until engine/botData.js exists) ────────────────
const FALLBACK_NAMES = [
  ['RiverRat', 'gb'], ['PocketRockets', 'us'], ['BluffMeNot', 'ca'], ['TheDealer', 'de'], ['AllInAnna', 'se'],
  ['FeltMagnet', 'fr'], ['ChipLeader', 'nl'], ['NoLimitNed', 'gb'], ['CheckRaise', 'au'], ['LuckyLuci', 'it'],
  ['BigSlick', 'us'], ['SlowPlaySam', 'ie'], ['QueenOfHearts', 'es'], ['AceHigh', 'no'], ['TiltProof', 'dk'],
  ['SuitedConn', 'pt'], ['RiverBoat', 'br'], ['BulldogBob', 'gb'], ['SharkBait', 'us'], ['CallStation', 'de'],
  ['MrFlop', 'be'], ['NitWit', 'nl'], ['PotOddsPete', 'at'], ['GutshotGus', 'pl'], ['CoolHandLu', 'us'],
  ['MadDogMike', 'ru'], ['TokyoTeller', 'jp'], ['OmahaOllie', 'ca'], ['LimpLarry', 'au'], ['ThreeBetTina', 'se'],
  ['BackdoorBob', 'gb'], ['Snowman77', 'fr'], ['DonkeyDan', 'us'], ['TheGrinder', 'de'], ['HalfPotHarry', 'ie'],
  ['VegasVic', 'us'], ['FloppyFloyd', 'ca'], ['KickerKing', 'gb'], ['StealSteph', 'nl'], ['FinalTableFil', 'it'],
];

function fallbackAvatar(rng) {
  return {
    gender: rng() < 0.35 ? 'f' : 'm',
    skin: 1 + Math.floor(rng() * 5), face: Math.floor(rng() * 4), hairStyle: Math.floor(rng() * 8),
    hairColor: Math.floor(rng() * 6), facialHair: rng() < 0.4 ? Math.floor(rng() * 5) : 0,
    eyeColor: Math.floor(rng() * 4), glasses: rng() < 0.2 ? 1 + Math.floor(rng() * 2) : 0,
    hat: rng() < 0.22 ? 1 + Math.floor(rng() * 4) : 0,
    shirt: { style: Math.floor(rng() * 6), color: Math.floor(rng() * 12) },
    pants: { style: Math.floor(rng() * 4), color: Math.floor(rng() * 8) },
    shoes: { style: Math.floor(rng() * 3), color: Math.floor(rng() * 6) },
    accessory: Math.floor(rng() * 3),
  };
}

function buildFallbackBots() {
  const rng = mulberry32(0x51ce);
  return FALLBACK_NAMES.map(([name, flag], i) => ({
    name, flag, style: ['tag', 'lag', 'rock', 'station', 'shark', 'fish', 'grinder', 'maniac'][i % 8],
    agg: 0.3 + rng() * 0.6, tight: 0.3 + rng() * 0.6, bluff: rng() * 0.25,
    chat: ['Nice hand.', 'Good luck all.', 'See you at the final table.'], emotes: ['goodluck', 'thanks'],
    avatar: fallbackAvatar(rng),
  }));
}

// ── Cash table templates ─────────────────────────────────────────────────────
// [sb, bb, variant, seats]  — covers every variant, stakes $0.02/$0.05 → $5/$10, 6 & 10 seats
const CASH_TEMPLATES = [
  [0.02, 0.05, 'NLHE', 6], [0.02, 0.05, 'NLHE', 10], [0.02, 0.05, 'PLO', 6],
  [0.05, 0.10, 'NLHE', 6], [0.05, 0.10, 'NLHE', 10], [0.05, 0.10, 'PLHE', 6],
  [0.05, 0.10, 'PLO', 6], [0.05, 0.10, 'PLO8', 6], [0.05, 0.10, 'FLO', 10],
  [0.10, 0.25, 'NLHE', 6], [0.10, 0.25, 'NLHE', 10], [0.10, 0.25, 'FLHE', 10],
  [0.10, 0.25, 'PLO', 6], [0.10, 0.25, 'PLO8', 6],
  [0.25, 0.50, 'NLHE', 6], [0.25, 0.50, 'NLHE', 10], [0.25, 0.50, 'PLHE', 6],
  [0.25, 0.50, 'PLO', 6], [0.25, 0.50, 'PLO8', 6], [0.25, 0.50, 'FLO', 6],
  [0.50, 1, 'NLHE', 6], [0.50, 1, 'NLHE', 10], [0.50, 1, 'PLO', 6], [0.50, 1, 'FLHE', 10],
  [1, 2, 'NLHE', 6], [1, 2, 'NLHE', 10], [1, 2, 'PLO', 6],
  [2, 5, 'NLHE', 6], [2, 5, 'NLHE', 10], [2, 5, 'PLO8', 6],
  [5, 10, 'NLHE', 6], [5, 10, 'NLHE', 10], [5, 10, 'PLO', 6],
];

export function roomForStakes(bb) {
  if (bb <= 0.25) return 'lounge';
  if (bb <= 1) return 'apartment';
  return 'casino';
}

function pickBots(bots, rng, count, exclude) {
  const out = [];
  const used = new Set(exclude || []);
  let guard = 0;
  while (out.length < count && guard < count * 30) {
    guard += 1;
    const idx = Math.floor(rng() * bots.length);
    if (used.has(idx)) continue;
    used.add(idx);
    const b = bots[idx] || {};
    out.push({ botId: idx, name: b.name || ('Player' + idx), flag: b.flag || 'gb', avatar: b.avatar || null, style: b.style || 'tag' });
  }
  return out;
}

function buildCashTables(bots) {
  const rng = mulberry32(0xC0FFEE);
  const tables = CASH_TEMPLATES.map(([sb, bb, variant, seats], i) => {
    const v = VARIANT_INFO[variant];
    // player counts: bias toward busy tables; some tables nearly full or full
    const fill = 0.35 + rng() * 0.7;
    let count = Math.min(seats, Math.max(1, Math.round(seats * fill)));
    if (i % 7 === 3) count = seats; // a couple of full tables
    const players = pickBots(bots, rng, count, []);
    const bbVal = bb;
    const avgPot = Math.round(bbVal * (5 + rng() * 14) * 100) / 100;
    const hph = Math.round((seats === 6 ? 62 : 48) + rng() * 46);
    const waiting = rng() < 0.18 ? 1 + Math.floor(rng() * 2) : 0;
    const no = 101 + i;
    return {
      id: 'cash-' + no,
      no,
      name: 'Table ' + no,
      variant,
      variantName: v.name,
      variantShort: v.short,
      limit: v.betting,
      stakes: { sb, bb },
      stakesKey: stakesKey(sb, bb),
      stakesLabel: stakesLabel(sb, bb),
      seats,
      room: roomForStakes(bb),
      players,
      playerCount: count,
      avgPot,
      hph,
      waiting,
      created: false,
    };
  });
  return tables;
}

// ── Sit & Go ─────────────────────────────────────────────────────────────────
const SNG_TEMPLATES = [
  { name: '$1.10 Sit & Go', variant: 'NLHE', seats: 6, buyIn: 1.10 },
  { name: '$2.20 Sit & Go', variant: 'NLHE', seats: 6, buyIn: 2.20 },
  { name: '$3.30 Turbo Sit & Go', variant: 'NLHE', seats: 6, buyIn: 3.30 },
  { name: '$5.50 Sit & Go', variant: 'NLHE', seats: 6, buyIn: 5.50 },
  { name: '$11 Sit & Go', variant: 'NLHE', seats: 6, buyIn: 11 },
  { name: '$22 Sit & Go', variant: 'NLHE', seats: 10, buyIn: 22 },
  { name: '$5.50 Omaha Sit & Go', variant: 'PLO', seats: 6, buyIn: 5.50 },
  { name: '$11 Omaha Hi/Lo Sit & Go', variant: 'PLO8', seats: 6, buyIn: 11 },
  { name: '$55 High Roller Sit & Go', variant: 'NLHE', seats: 6, buyIn: 55 },
];

function buildSnGs() {
  const rng = mulberry32(0x5a17);
  return SNG_TEMPLATES.map((t, i) => {
    const v = VARIANT_INFO[t.variant];
    // engine SitAndGo: prize pool = buyIn × seats (fee 0)
    const prizePool = Math.round(t.buyIn * t.seats * 100) / 100;
    const registered = i === 0 ? 1 : Math.floor(rng() * (t.seats - 1));
    const left = t.seats - registered;
    return {
      id: 'sng-' + (i + 1),
      name: t.name,
      variant: t.variant,
      variantName: v.name,
      variantShort: v.short,
      seats: t.seats,
      buyIn: t.buyIn,
      prizePool,
      paid: t.seats === 6 ? 2 : 3,
      startStack: 1500,
      room: 'tournament',
      status: left <= 1 ? '1 seat left' : (left <= 2 ? `${left} seats left` : 'Registering'),
      statusKind: left <= 1 ? 'soon' : (left <= 2 ? 'soon' : ''),
      registered,
    };
  });
}

// ── Multi-table tournaments ──────────────────────────────────────────────────
// G17: the lobby uses the explicit engine structures (tournament.js): standard / turbo / deepstack.
// Every level has an ante (10% of the BB from the structure's ante level) and a duration, and the
// big blind grows ~25-50% per level (never the old 50 -> 150 -> 500 -> ... -> 500,000 explosion).
// `makeBlindSchedule(startStack, structure, levelSecs)` stays the lobby-facing entry point.
export function makeBlindSchedule(startStack, structure = 'normal', levelSecs = null) {
  void startStack; // structure is explicit now; a bigger start stack simply plays deeper (more BB)
  return buildBlindSchedule(structure, levelSecs);
}

const MTT_TEMPLATES = [
  { name: '$5,000 GTD Grand Prix', variant: 'NLHE', buyIn: 11, entrants: 512, seats: 10, startStack: 3000, levelSecs: 180, structure: 'normal', status: 'Registering' },
  { name: '$100K PKR Masters', variant: 'NLHE', buyIn: 55, entrants: 2048, seats: 10, startStack: 5000, levelSecs: 240, structure: 'normal', status: 'Registering' },
  { name: 'Daily Freeroll', variant: 'NLHE', buyIn: 0, entrants: 1024, seats: 10, startStack: 2000, levelSecs: 120, structure: 'turbo', status: 'Open' },
  { name: '$2,500 Sunday Slam', variant: 'NLHE', buyIn: 22, entrants: 256, seats: 10, startStack: 3000, levelSecs: 180, structure: 'normal', status: 'Registering' },
  { name: '$1,000 Nightly Deepstack', variant: 'NLHE', buyIn: 5.50, entrants: 256, seats: 10, startStack: 4000, levelSecs: 180, structure: 'deepstack', status: 'Registering' },
  { name: '$500 Turbo Knockout', variant: 'NLHE', buyIn: 3.30, entrants: 192, seats: 10, startStack: 3000, levelSecs: 90, structure: 'turbo', status: 'Late reg' },
  { name: '$250 Omaha Masters', variant: 'PLO', buyIn: 11, entrants: 128, seats: 6, startStack: 3000, levelSecs: 180, structure: 'normal', status: 'Registering' },
  { name: '$10K Weekend Warm-Up', variant: 'NLHE', buyIn: 33, entrants: 512, seats: 10, startStack: 5000, levelSecs: 240, structure: 'normal', status: 'Registering' },
];

// G18: breaks are configurable per tournament; offline play takes the break too (breakSkip: false) and the
// break overlay offers a manual "Skip break" button (F3: breaks are no longer skipped silently).
const MTT_BREAK_EVERY_LEVELS = 4;
const MTT_BREAK_SECS = 300;

function buildMtts() {
  return MTT_TEMPLATES.map((t, i) => {
    const v = VARIANT_INFO[t.variant];
    const prizePool = Math.round(t.entrants * t.buyIn);
    return {
      id: 'mtt-' + (i + 1),
      name: t.name,
      variant: t.variant,
      variantName: v.name,
      variantShort: v.short,
      buyIn: t.buyIn,
      entrants: t.entrants,
      prizePool,
      seats: t.seats,
      startStack: t.startStack,
      levelSecs: t.levelSecs,
      structure: t.structure,
      blindSchedule: makeBlindSchedule(t.startStack, t.structure, t.levelSecs),
      breakEveryLevels: MTT_BREAK_EVERY_LEVELS,
      breakSecs: MTT_BREAK_SECS,
      breakSkip: false,
      status: t.status,
      statusKind: t.status === 'Late reg' ? 'soon' : '',
      room: 'tournament',
    };
  });
}

// ── Public API ───────────────────────────────────────────────────────────────
export const lobby = {
  bots: [],
  cash: [],
  sngs: [],
  mtts: [],
  fromEngine: false,
  ready: false,
};

export function initLobbyData() {
  if (lobby.ready) return lobby;
  let bots = null;
  let fromEngine = false;
  // synchronous fallback first; engine modules are loaded async by main via initLobbyDataAsync
  lobby.bots = buildFallbackBots();
  lobby.cash = buildCashTables(lobby.bots);
  lobby.sngs = buildSnGs();
  lobby.mtts = buildMtts();
  lobby.ready = true;
  return lobby;
}

/** Try to (re)build with engine/botData.js BOTS and engine/variants.js VARIANTS. */
export async function initLobbyDataAsync() {
  initLobbyData();
  try {
    const m = await import('../engine/botData.js');
    if (m && Array.isArray(m.BOTS) && m.BOTS.length >= 20) {
      lobby.bots = m.BOTS.map((b, i) => ({ ...b, botId: i }));
      lobby.cash = buildCashTables(lobby.bots);
      lobby.fromEngine = true;
      log('lobbyData: using engine BOTS (' + m.BOTS.length + ')');
    }
  } catch (e) {
    log('lobbyData: BOTS fallback (' + (e && e.message) + ')');
  }
  try {
    const v = await import('../engine/variants.js');
    if (v && v.VARIANTS) {
      for (const k of Object.keys(v.VARIANTS)) VARIANT_INFO[k] = v.VARIANTS[k];
    }
  } catch (e) { /* keep local variant info */ }
  return lobby;
}

/** Slight refresh of player counts (called from the lobby refresh timer, stable per session). */
export function refreshLobbyCounts(seedAdd = 0) {
  const rng = mulberry32(0x9911 + (seedAdd | 0));
  for (const t of lobby.cash) {
    if (t.created) continue;
    let c = t.playerCount;
    const r = rng();
    if (r < 0.16 && c < t.seats) c += 1;
    else if (r > 0.86 && c > 1) c -= 1;
    if (c !== t.playerCount) {
      t.playerCount = c;
      if (c > t.players.length) {
        const extra = pickBots(lobby.bots, rng, c - t.players.length, t.players.map((p) => p.botId));
        t.players = t.players.concat(extra);
      }
    }
  }
}

/** Totals for the status bar, derived from the very same lobby data the table list shows (never a separate number). */
export function lobbyTotals() {
  let bots = 0, seats = 0;
  for (const t of lobby.cash) { bots += Number(t.playerCount) || 0; seats += Number(t.seats) || 0; }
  return { tables: lobby.cash.length, bots, seats, sngs: lobby.sngs.length, mtts: lobby.mtts.length };
}

export function findCashTable(id) { return lobby.cash.find((t) => t.id === id) || null; }
export function findSnG(id) { return lobby.sngs.find((t) => t.id === id) || null; }
export function findMtt(id) { return lobby.mtts.find((t) => t.id === id) || null; }

/** Pick a cash table for Quick Seat: {game:'NLHE'|'any', limit:'', stakesKey:''} */
export function quickSeatPick(opts = {}) {
  const { game = 'any', limit = '', stakes = '' } = opts;
  let list = lobby.cash.filter((t) => !t.created);
  if (game && game !== 'any') list = list.filter((t) => t.variant === game);
  if (limit) list = list.filter((t) => t.limit === limit);
  if (stakes) list = list.filter((t) => t.stakesKey === stakes);
  if (!list.length) return null;
  // prefer tables with free seats, then the fullest
  const open = list.filter((t) => t.playerCount < t.seats);
  const pool = open.length ? open : list;
  pool.sort((a, b) => (b.playerCount / b.seats) - (a.playerCount / a.seats));
  const rng = mulberry32(0x1234 + pool.length + (opts.tick || 0));
  const top = pool.slice(0, Math.min(4, pool.length));
  return top[Math.floor(rng() * top.length)];
}

/** Bot difficulty levels for SINGLE PLAYER (and LAN bots). */
export const BOT_SKILLS = [
  { id: 'casual', label: 'Casual', desc: 'Loose & random — calls too much, rare bluffs, small bets' },
  { id: 'standard', label: 'Standard', desc: 'Balanced poker — the default table mix' },
  { id: 'pro', label: 'Pro', desc: 'Tight & consistent — better sizing, fewer mistakes, occasional bluffs' },
];

export function skillLabel(id) {
  const s = BOT_SKILLS.find((x) => x.id === id);
  return s ? s.label : 'Standard';
}

/** Ad-hoc table descriptor for the SINGLE PLAYER mode (all opponents are bots). */
export function singlePlayerTable({ variant, sb, bb, seats, skill, tableName }) {
  const v = VARIANT_INFO[variant] || VARIANT_INFO.NLHE;
  const no = 900 + Math.floor(Math.random() * 90);
  return {
    id: 'single-' + no, no, name: tableName || 'Single Player Table',
    variant, variantName: v.name, variantShort: v.short, limit: v.betting,
    stakes: { sb, bb }, stakesKey: stakesKey(sb, bb), stakesLabel: stakesLabel(sb, bb),
    seats, room: roomForStakes(bb), players: [], playerCount: seats,
    avgPot: 0, hph: 0, waiting: 0, created: true, single: true, skill: skill || 'standard',
  };
}

/** Ad-hoc table descriptor for a LAN host game (blinds are play chips, 100 BB start). */
export function lanTable({ variant, sb, bb, seats, tableName }) {
  const v = VARIANT_INFO[variant] || VARIANT_INFO.NLHE;
  return {
    id: 'lan-' + Date.now().toString(36), no: 0, name: tableName || 'LAN Table',
    variant, variantName: v.name, variantShort: v.short, limit: v.betting,
    stakes: { sb, bb }, stakesKey: stakesKey(sb, bb), stakesLabel: stakesLabel(sb, bb),
    seats, room: 'lounge', players: [], playerCount: seats,
    avgPot: 0, hph: 0, waiting: 0, created: true, lan: true,
  };
}

/** Create a custom cash table (hero's own): 5 bots + hero fill the seats. */
export function createCustomTable({ variant, sb, bb, seats, tableNo }) {
  const v = VARIANT_INFO[variant] || VARIANT_INFO.NLHE;
  const rng = mulberry32(0x777 + (tableNo || 1));
  const count = seats - 1;
  const players = pickBots(lobby.bots, rng, count, []);
  const no = tableNo || (201 + lobby.cash.filter((t) => t.created).length);
  const t = {
    id: 'cash-' + no, no, name: 'Table ' + no,
    variant, variantName: v.name, variantShort: v.short, limit: v.betting,
    stakes: { sb, bb }, stakesKey: stakesKey(sb, bb), stakesLabel: stakesLabel(sb, bb),
    seats, room: roomForStakes(bb), players, playerCount: seats,
    avgPot: Math.round(bb * 6 * 100) / 100, hph: 75, waiting: 0, created: true,
  };
  lobby.cash.unshift(t);
  return t;
}
