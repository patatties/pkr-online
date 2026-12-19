// botData.js — AI persona templates for the PKR engine (pure data + helpers).
//
// BOTS: 50 persona templates {name, flag, style, agg, tight, bluff, chat:[lines], emotes:[ids], avatar}
//   style : 'tag' | 'lag' | 'rock' | 'station' | 'maniac' | 'nit' | 'shark' | 'fish' | 'grinder'
//   agg   : 0..1 aggression (bet/raise tendency)
//   tight : 0..1 tightness (higher = folds more, raises only strong hands)
//   bluff : 0..1 bluff frequency
//   chat  : 6 persona chat lines (generic table chatter)
//   emotes: 4..6 ids from EMOTE_IDS (design.md §4)
//   avatar: valid avatar config (design.md §4 ranges)

import { mulberry32 } from './cards.js';

export const EMOTE_IDS = [
  'applaud', 'goodhand', 'goodcall', 'goodfold', 'goodluck', 'badluck', 'laugh', 'cry',
  'cool', 'tilt', 'zzz', 'thanks', 'oops', 'grr', 'party', 'shipit',
];

export const BOT_STYLES = ['tag', 'lag', 'rock', 'station', 'maniac', 'nit', 'shark', 'fish', 'grinder'];

export const BOT_FLAGS = ['gb', 'us', 'de', 'fr', 'nl', 'se', 'es', 'it', 'ca', 'au', 'ie'];

/** Chat pools used by Bot.chatLine(kind). */
export const CHAT_POOLS = {
  greet: [
    'gl all', 'good luck everyone', 'gl hf', 'hi all', 'hey hey', 'gl everybody',
    'good luck all', 'hello table', "let's have a good one", 'gl me', 'hi hi', 'good game all',
  ],
  win: [
    'gg', 'ship it!', 'chips please', 'thank you very much', 'easy game', 'booom',
    'and that is how it is done', 'gg wp', 'ship ship ship', 'yes!', 'about time', 'love this game',
  ],
  lose: [
    'nh', 'nice hand', 'wp', 'unlucky', 'so close', 'ouch', 'brutal river', 'gg',
    'you got it', 'cooler...', 'cant believe it', 'one time never comes', 'sigh', 'wow',
  ],
  raise: [
    'raise it up', "let's go", 'pay up', 'i got this one', 'make it expensive', 'pressure!',
    'bump it', 'you are going to love this', 'more chips please',
  ],
  bluff: [
    'feel the pressure', 'scared money', 'trust me', 'big hand here', 'you should fold',
    'dont look at me like that', 'im repping it', 'fold and save your chips',
  ],
  goodhand: [
    'nh', 'nice hand', 'wp', 'well played', 'nice one', 'good hand sir', 'sick hand', 'gg',
  ],
  idle: [
    'zzz', 'this table is quiet', 'anyone awake?', 'slow game...', 'hmm', 'brb tea',
    'lunch soon?', 'i like this table', 'so many cards', 'deal em', 'music is good tonight',
    'how is everyone tonight?',
  ],
};

const CHAT_FLAT = [
  'gl all', 'nice hand', 'lol', 'gg', 'wow', 'nh', 'ty', 'see ya later', 'one time!', 'ship it',
  'brb', 'unlucky', 'wp', 'call!', 'fold em', 'big slick', 'all in!', 'what a river', 'ouch',
  'sick cooler', 'you got it', 'no way', 'here we go', "let's go", 'easy game', 'calm down',
  'nice flop', 'chips please', 'bluff?', 'i had it', 'so close', 'folded junk', 'running hot',
  'cold deck', 'good luck', 'wow gg', 'brutal', 'tell me later', 'you are on fire', 'not again',
  'lol nice', 'haha', 'oh come on', 'what a call', 'that hurt', 'ty sir', 'welcome', 'whoa',
  'crazy hand', 'slow down', 'i like it', 'too rich for me', 'give me a break', 'here we go again',
  'dealt junk again', 'patience', 'anyone hungry?', 'good table', 'time for a coffee', 'haha wow',
];

// [name, flag, style, agg, tight, bluff]
const RAW_PERSONAS = [
  ['michael1952', 'gb', 'rock', 0.30, 0.86, 0.03],
  ['silvermX', 'us', 'lag', 0.80, 0.40, 0.27],
  ['thebouncer3', 'gb', 'station', 0.16, 0.30, 0.03],
  ['Dstyles1984', 'us', 'tag', 0.66, 0.64, 0.13],
  ['AcidGecko', 'de', 'lag', 0.76, 0.43, 0.24],
  ['ZuffoPoker23', 'it', 'maniac', 0.91, 0.14, 0.42],
  ['buckley', 'ie', 'rock', 0.27, 0.88, 0.02],
  ['tappis', 'se', 'nit', 0.24, 0.92, 0.02],
  ['RiverRat77', 'gb', 'fish', 0.28, 0.38, 0.06],
  ['LuckyLuigi88', 'it', 'fish', 0.33, 0.34, 0.08],
  ['MissFortune', 'fr', 'tag', 0.70, 0.60, 0.15],
  ['DonkMaster99', 'nl', 'maniac', 0.89, 0.12, 0.46],
  ['Bluffalo', 'ca', 'lag', 0.84, 0.36, 0.30],
  ['TightTed', 'us', 'nit', 0.22, 0.94, 0.01],
  ['CallingCarla', 'es', 'station', 0.13, 0.26, 0.02],
  ['xXSharkBaitXx', 'au', 'shark', 0.74, 0.56, 0.19],
  ['NutsOrBust', 'gb', 'maniac', 0.93, 0.16, 0.44],
  ['PocketRockets9', 'us', 'tag', 0.64, 0.66, 0.11],
  ['AllInAgnes', 'ie', 'maniac', 0.90, 0.10, 0.40],
  ['Foldalot99', 'de', 'nit', 0.20, 0.95, 0.02],
  ['CheckRaiseKev', 'gb', 'lag', 0.78, 0.44, 0.26],
  ['SuitedConnector', 'nl', 'grinder', 0.60, 0.60, 0.10],
  ['BigSlickSam', 'us', 'tag', 0.68, 0.62, 0.14],
  ['ChipLeaderChloe', 'ca', 'shark', 0.77, 0.54, 0.21],
  ['MadMaverick', 'us', 'maniac', 0.95, 0.18, 0.48],
  ['NitNate', 'ie', 'nit', 0.25, 0.90, 0.02],
  ['LAGLarry', 'au', 'lag', 0.82, 0.38, 0.29],
  ['GTO_Gary', 'us', 'shark', 0.72, 0.58, 0.20],
  ['FishyFred', 'gb', 'fish', 0.22, 0.42, 0.05],
  ['RockSolidRita', 'se', 'rock', 0.33, 0.84, 0.04],
  ['StationSteve', 'ca', 'station', 0.15, 0.32, 0.02],
  ['ManiacMike', 'us', 'maniac', 0.88, 0.15, 0.38],
  ['GrindingGina', 'de', 'grinder', 0.57, 0.63, 0.09],
  ['ShoveQueen99', 'fr', 'lag', 0.85, 0.35, 0.31],
  ['SlowPlaySue', 'es', 'grinder', 0.55, 0.58, 0.08],
  ['ThreeBetTheo', 'nl', 'tag', 0.71, 0.61, 0.16],
  ['BulletBob', 'us', 'rock', 0.31, 0.87, 0.03],
  ['NordicViking', 'se', 'lag', 0.79, 0.41, 0.25],
  ['NordicNils', 'se', 'tag', 0.62, 0.67, 0.12],
  ['LondonLad22', 'gb', 'station', 0.19, 0.28, 0.04],
  ['DublinerDan', 'ie', 'fish', 0.30, 0.36, 0.07],
  ['AussieAce', 'au', 'shark', 0.76, 0.55, 0.18],
  ['TexasTina', 'us', 'tag', 0.67, 0.63, 0.14],
  ['ParisPlume', 'fr', 'grinder', 0.58, 0.62, 0.11],
  ['BerlinBluff', 'de', 'lag', 0.83, 0.39, 0.28],
  ['RomaRaisin', 'it', 'station', 0.18, 0.34, 0.03],
  ['DutchDynamo', 'nl', 'shark', 0.79, 0.53, 0.22],
  ['MapleMitch', 'ca', 'grinder', 0.56, 0.65, 0.08],
  ['HappyHannah', 'de', 'fish', 0.26, 0.40, 0.06],
  ['SilentSven', 'se', 'rock', 0.26, 0.89, 0.02],
];

/** Deterministic valid avatar config from a seed. */
function mkAvatar(seed) {
  const r = mulberry32(seed);
  const ri = (n) => Math.floor(r() * n);
  return {
    gender: r() < 0.5 ? 'm' : 'f',
    skin: ri(6),
    face: ri(4),
    hairStyle: ri(8),
    hairColor: ri(6),
    facialHair: ri(5),
    eyeColor: ri(4),
    glasses: ri(3) === 0 ? ri(3) : 0,
    hat: ri(5) === 0 ? ri(5) : 0,
    shirt: { style: ri(6), color: ri(12) },
    pants: { style: ri(4), color: ri(8) },
    shoes: { style: ri(3), color: ri(6) },
    accessory: ri(3) === 0 ? ri(3) : 0,
  };
}

function pickDistinct(pool, count, rng) {
  const idx = pool.map((_, i) => i);
  const out = [];
  const n = Math.min(count, pool.length);
  for (let i = 0; i < n; i++) {
    const j = i + Math.floor(rng() * (idx.length - i));
    const t = idx[i];
    idx[i] = idx[j];
    idx[j] = t;
    out.push(pool[idx[i]]);
  }
  return out;
}

/** 50 PKR-style persona templates. */
export const BOTS = RAW_PERSONAS.map(([name, flag, style, agg, tight, bluff], i) => ({
  name,
  flag,
  style,
  agg,
  tight,
  bluff,
  chat: pickDistinct(CHAT_FLAT, 6, mulberry32(101 + i * 7)),
  emotes: pickDistinct(EMOTE_IDS, 4 + (i % 3), mulberry32(4242 + i * 13)),
  avatar: mkAvatar(9000 + i * 37),
}));

/** Look up a persona by name or index (null when unknown). */
export function getBotPersona(nameOrIndex) {
  if (typeof nameOrIndex === 'number' && Number.isFinite(nameOrIndex)) {
    return BOTS[Math.abs(Math.floor(nameOrIndex)) % BOTS.length];
  }
  return BOTS.find((b) => b.name === nameOrIndex) || null;
}

/**
 * Pick `count` distinct random personas with an injectable rng (default Math.random).
 */
export function pickBotPersonas(count, rng = Math.random) {
  const idx = BOTS.map((_, i) => i);
  const out = [];
  const n = Math.min(Math.max(0, count | 0), BOTS.length);
  for (let i = 0; i < n; i++) {
    const j = i + Math.floor(rng() * (idx.length - i));
    const t = idx[i];
    idx[i] = idx[j];
    idx[j] = t;
    out.push(BOTS[idx[i]]);
  }
  return out;
}

export default { BOTS, EMOTE_IDS, BOT_STYLES, BOT_FLAGS, CHAT_POOLS, getBotPersona, pickBotPersonas };
