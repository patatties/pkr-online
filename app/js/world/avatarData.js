// PKR world — avatar data (palette, categories, defaults, emotes).
// Shapes are a shared contract with the UI avatar editor (design.md §4).

export const AVATAR_PALETTE = {
  skin:   ['#f6dcc4', '#ecc09c', '#d7a274', '#b87b50', '#8a5a3a', '#5e3b26'],
  hair:   ['#17120f', '#3a2a1e', '#6b4526', '#a6652c', '#d8b16a', '#7f7f7f'],
  eye:    ['#3a2416', '#2a63a8', '#2e7a48', '#56697a'],
  clothes:['#2f6fd6', '#c93c3c', '#2f9e6b', '#e0b23c', '#7a49b8', '#e58a3a',
           '#e9e9e6', '#24272c', '#35a3b5', '#e27fa3', '#6b7a8f', '#8a5a36'],
  pants:  ['#27364d', '#3f5f8a', '#26262a', '#5a5a60', '#8c7a5c', '#ded8c6',
           '#4f3a2a', '#3f5d3d'],
  shoes:  ['#f0f0ee', '#1d1d1f', '#6b4226', '#b23a3a', '#2d5fa8', '#d6c9a5'],
};

// Order of the option lists mirrors the index ranges in AvatarConfig.
export const AVATAR_OPTIONS = {
  face:       ['Oval', 'Round', 'Square', 'Long'],
  hairStyle:  ['Bald', 'Short', 'Buzz Cut', 'Side Part', 'Long', 'Curly', 'Top Bun', 'Spiky'],
  facialHair: ['None', 'Stubble', 'Moustache', 'Goatee', 'Full Beard'],
  glasses:    ['None', 'Glasses', 'Sunglasses'],
  hat:        ['None', 'Cap', 'Cowboy Hat', 'Beanie', 'Fedora'],
  shirtStyle: ['Polo Shirt', 'T-Shirt', 'Button Shirt', 'Hoodie', 'Suit Jacket', 'Tank Top'],
  pantsStyle: ['Jeans', 'Chinos', 'Shorts', 'Track Pants'],
  shoesStyle: ['Sneakers', 'Dress Shoes', 'Boots'],
  accessory:  ['None', 'Gold Chain', 'Wrist Watch'],
  gender:     ['Male', 'Female'],
};

// Shop prices: most items free, a few special ones cost play chips (35-150).
const PRICES = {
  'glasses.2': 35,
  'hat.2': 60,
  'hat.4': 45,
  'shirtStyle.3': 35,
  'shirtStyle.4': 150,
  'accessory.1': 40,
  'accessory.2': 45,
};

function optItems(kind) {
  return AVATAR_OPTIONS[kind].map((name, i) => ({
    value: i, id: `${kind}.${i}`, name, price: PRICES[`${kind}.${i}`] || 0,
  }));
}

export const AVATAR_CATEGORIES = [
  { id: 'skin', label: 'Skin Tone', type: 'swatch', field: 'skin', palette: 'skin' },
  { id: 'face', label: 'Face', type: 'options', field: 'face', items: optItems('face') },
  { id: 'hairStyle', label: 'Hair', type: 'options', field: 'hairStyle', items: optItems('hairStyle') },
  { id: 'hairColor', label: 'Hair Colour', type: 'swatch', field: 'hairColor', palette: 'hair' },
  { id: 'facialHair', label: 'Facial Hair', type: 'options', field: 'facialHair', items: optItems('facialHair') },
  { id: 'eyeColor', label: 'Eye Colour', type: 'swatch', field: 'eyeColor', palette: 'eye' },
  { id: 'glasses', label: 'Glasses', type: 'options', field: 'glasses', items: optItems('glasses') },
  { id: 'hat', label: 'Headwear', type: 'options', field: 'hat', items: optItems('hat') },
  { id: 'shirtStyle', label: 'Tops', type: 'options', field: 'shirt.style', items: optItems('shirtStyle') },
  { id: 'shirtColor', label: 'Top Colour', type: 'swatch', field: 'shirt.color', palette: 'clothes' },
  { id: 'pantsStyle', label: 'Bottoms', type: 'options', field: 'pants.style', items: optItems('pantsStyle') },
  { id: 'pantsColor', label: 'Bottom Colour', type: 'swatch', field: 'pants.color', palette: 'pants' },
  { id: 'shoesStyle', label: 'Footwear', type: 'options', field: 'shoes.style', items: optItems('shoesStyle') },
  { id: 'shoesColor', label: 'Shoe Colour', type: 'swatch', field: 'shoes.color', palette: 'shoes' },
  { id: 'accessory', label: 'Accessories', type: 'options', field: 'accessory', items: optItems('accessory') },
];

export function defaultAvatarConfig() {
  return {
    gender: 'm', skin: 1, face: 0, hairStyle: 1, hairColor: 2, facialHair: 0, eyeColor: 1,
    glasses: 0, hat: 0,
    shirt: { style: 0, color: 2 }, pants: { style: 0, color: 1 }, shoes: { style: 0, color: 0 },
    accessory: 0,
    // extra profile fields (ADDENDUM 2 §14.1/§14.4): voice picker, chip trick, preferred room.
    // Avatar ignores unknown fields; the UI editor and audio use them.
    voice: 'm1', trick: 'shuffle', roomPref: 'auto',
  };
}
export const AVATAR_VOICES = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8'];
export const AVATAR_TRICKS = ['shuffle', 'roll', 'flick'];
export const AVATAR_ROOM_PREFS = ['auto', 'apartment', 'lounge', 'casino'];

// Shared emote list (id + emoji + label) used by world animation and UI grid.
export const EMOTES = [
  { id: 'applaud', emoji: '👏', label: 'Applaud' },
  { id: 'goodhand', emoji: '👍', label: 'Good hand' },
  { id: 'goodcall', emoji: '👌', label: 'Good call' },
  { id: 'goodfold', emoji: '✋', label: 'Good fold' },
  { id: 'goodluck', emoji: '🍀', label: 'Good luck' },
  { id: 'badluck', emoji: '😞', label: 'Bad luck' },
  { id: 'laugh', emoji: '😂', label: 'Laugh' },
  { id: 'cry', emoji: '😢', label: 'Cry' },
  { id: 'cool', emoji: '😎', label: 'Cool' },
  { id: 'tilt', emoji: '🤬', label: 'Tilt' },
  { id: 'zzz', emoji: '😴', label: 'Zzz' },
  { id: 'thanks', emoji: '🙏', label: 'Thanks' },
  { id: 'oops', emoji: '😬', label: 'Oops' },
  { id: 'grr', emoji: '😠', label: 'Grr' },
  { id: 'party', emoji: '🎉', label: 'Party' },
  { id: 'shipit', emoji: '🚢', label: 'Ship it' },
];
export const EMOTE_BY_ID = Object.fromEntries(EMOTES.map((e) => [e.id, e]));

// Normalise/clamp any partial config into a complete valid one.
export function normalizeAvatarConfig(raw) {
  const d = defaultAvatarConfig();
  const c = raw && typeof raw === 'object' ? raw : {};
  const num = (v, max, def) => (Number.isFinite(+v) ? Math.max(0, Math.min(max, Math.round(+v))) : def);
  const out = {
    gender: c.gender === 'f' ? 'f' : 'm',
    skin: num(c.skin, 5, d.skin),
    face: num(c.face, 3, d.face),
    hairStyle: num(c.hairStyle, 7, d.hairStyle),
    hairColor: num(c.hairColor, 5, d.hairColor),
    facialHair: num(c.facialHair, 4, d.facialHair),
    eyeColor: num(c.eyeColor, 3, d.eyeColor),
    glasses: num(c.glasses, 2, d.glasses),
    hat: num(c.hat, 4, d.hat),
    shirt: { style: num(c.shirt && c.shirt.style, 5, d.shirt.style), color: num(c.shirt && c.shirt.color, 11, d.shirt.color) },
    pants: { style: num(c.pants && c.pants.style, 3, d.pants.style), color: num(c.pants && c.pants.color, 7, d.pants.color) },
    shoes: { style: num(c.shoes && c.shoes.style, 2, d.shoes.style), color: num(c.shoes && c.shoes.color, 5, d.shoes.color) },
    accessory: num(c.accessory, 2, d.accessory),
    voice: AVATAR_VOICES.includes(c.voice) ? c.voice : d.voice,
    trick: AVATAR_TRICKS.includes(c.trick) ? c.trick : d.trick,
    roomPref: AVATAR_ROOM_PREFS.includes(c.roomPref) ? c.roomPref : d.roomPref,
  };
  return out;
}

// Deterministic pseudo-random avatar config (used for bots / dev scenes).
export function randomAvatarConfig(seed = 1) {
  let s = (seed * 9301 + 49297) >>> 0;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const pick = (n) => Math.floor(rnd() * n);
  const cfg = {
    gender: rnd() < 0.45 ? 'f' : 'm',
    skin: pick(6), face: pick(4), hairStyle: pick(8), hairColor: pick(6),
    facialHair: pick(5), eyeColor: pick(4), glasses: pick(3) === 0 ? 1 + pick(2) : 0,
    hat: rnd() < 0.3 ? 1 + pick(4) : 0,
    shirt: { style: pick(6), color: pick(12) },
    pants: { style: pick(4), color: pick(8) },
    shoes: { style: pick(3), color: pick(6) },
    accessory: rnd() < 0.3 ? 1 + pick(2) : 0,
  };
  if (cfg.gender === 'f' && rnd() < 0.7) cfg.facialHair = 0;
  return cfg;
}
