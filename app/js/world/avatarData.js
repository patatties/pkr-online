// PKR world — avatar data: data-driven asset catalog (AvatarConfig v2) + legacy aliases.
// Contract: design.md §15.2 (look catalog) + §16.1/§16.2 (modular, catalog-driven AvatarConfig v2).
// Everything the customizer and the renderer need comes from AVATAR_CATALOG; adding an item
// (hair style, hat, glasses colour, GLB accessory, ...) is a catalog entry only — no code change.

export const CATALOG_VERSION = 2;

// ---------------------------------------------------------------- catalog ----
export const AVATAR_CATALOG = {
  version: 2,
  models: [
    { id: 'bm04', name: 'Lars', gender: 'm', desc: 'Shirt & waistcoat' },
    { id: 'fp02', name: 'Nora', gender: 'f', desc: 'Patterned dress' },
  ],
  colors: {
    hair: [
      { id: 'black', name: 'Black', hex: '#17120f' },
      { id: 'espresso', name: 'Espresso', hex: '#3a2a1e' },
      { id: 'chestnut', name: 'Chestnut', hex: '#6b4526' },
      { id: 'copper', name: 'Copper', hex: '#a6652c' },
      { id: 'honey', name: 'Honey', hex: '#d8b16a' },
      { id: 'silver', name: 'Silver', hex: '#8d8b84' },
    ],
  },
  // Each item: unique id, slot, label, allowed models, optional colour set + default colour,
  // and an asset descriptor consumed by the slot adapter in avatar.js.
  items: {
    'hair.wave':          { slot: 'hair', name: 'Wavy bob', models: ['bm04', 'fp02'], colors: 'hair', defaultColor: 'chestnut', asset: { kind: 'hair', style: 'wave' } },
    'hair.crop':          { slot: 'hair', name: 'Short crop', models: ['bm04', 'fp02'], colors: 'hair', defaultColor: 'espresso', asset: { kind: 'hair', style: 'crop' } },
    'hair.knot':          { slot: 'hair', name: 'High knot', models: ['bm04', 'fp02'], colors: 'hair', defaultColor: 'chestnut', asset: { kind: 'hair', style: 'knot' } },
    'hair.none':          { slot: 'hair', name: 'Bald', models: ['bm04'], asset: { kind: 'hair', style: 'none' } },

    'glasses.none':       { slot: 'glasses', name: 'None', models: ['bm04', 'fp02'], asset: null },
    'glasses.classic':    { slot: 'glasses', name: 'Glasses', models: ['bm04', 'fp02'], asset: { kind: 'glasses', variant: 'classic' } },
    'glasses.sunglasses': { slot: 'glasses', name: 'Sunglasses', models: ['bm04', 'fp02'], asset: { kind: 'glasses', variant: 'sunglasses' } },
    // EXTENSIBILITY PROOF (only a catalog entry — no renderer/customizer code change):
    // tinted lenses via the generic glasses adapter parameters (variant / tint / lensAlpha).
    'glasses.amber':      { slot: 'glasses', name: 'Amber glasses', models: ['bm04', 'fp02'], asset: { kind: 'glasses', variant: 'classic', tint: '#b8791f', lensAlpha: 0.55 } },
  },
  // The customizer UI is built from these (order, label, control type). Unknown slots are skipped by the UI.
  categories: [
    { id: 'model', label: 'Model', slot: 'model', type: 'model', hint: 'Base character' },
    { id: 'hair', label: 'Hair', slot: 'hair', type: 'items+color', colors: 'hair' },
    { id: 'glasses', label: 'Glasses', slot: 'glasses', type: 'items' },
  ],
  // Optional cross-slot rules: { item: 'hair.x', excludes: ['glasses.y'] } — none needed with the current assets.
  compatibility: [],
  // Slots the editor will support later; they exist in AvatarConfig.slots but no items/assets exist yet
  // (see work/notes/avatar-assets-nodig.md — no empty UI for them).
  reservedSlots: ['face', 'body', 'top', 'bottom', 'shoes', 'headwear', 'facialHair', 'accessories', 'tattoos'],
};

const DEFAULT_LOOK = { bm04: { hair: 'hair.crop', color: 'espresso' }, fp02: { hair: 'hair.wave', color: 'chestnut' } };
const COLOR_SETS = { hair: 'hair' };
const HAIR_STYLE_BY_ITEM = {};

function modelIds() { return AVATAR_CATALOG.models.map((m) => m.id); }
function colorSet(name) { return (AVATAR_CATALOG.colors && AVATAR_CATALOG.colors[name]) || []; }
function colorIds(name) { return colorSet(name).map((c) => c.id); }

/** Items of one slot, filtered for a model (null/undefined model = all items of that slot). */
export function catalogItemsFor(slot, model = null) {
  const out = [];
  for (const [id, it] of Object.entries(AVATAR_CATALOG.items)) {
    if (it.slot !== slot) continue;
    if (model && Array.isArray(it.models) && !it.models.includes(model)) continue;
    out.push({ id, ...it });
  }
  return out;
}
export function catalogItem(id) { return (id && Object.hasOwn(AVATAR_CATALOG.items, id)) ? { id, ...AVATAR_CATALOG.items[id] } : null; }
export function catalogModel(id) { return AVATAR_CATALOG.models.find((m) => m.id === id) || null; }
export function catalogColors(set = 'hair') { return colorSet(set).map((c) => ({ ...c })); }

// ---------------------------------------------------- legacy (v0/v1) fields --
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
const PRICES = {
  'glasses.2': 35, 'hat.2': 60, 'hat.4': 45, 'shirtStyle.3': 35, 'shirtStyle.4': 150, 'accessory.1': 40, 'accessory.2': 45,
};
function optItems(kind) {
  return AVATAR_OPTIONS[kind].map((name, i) => ({ value: i, id: `${kind}.${i}`, name, price: PRICES[`${kind}.${i}`] || 0 }));
}
// Legacy editor categories (old primitive editor). Kept so older UI code / avatarArt.js keeps working.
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

// ------------------------------------------------------------- validation ----
function legacyNums(c) {
  const num = (v, max, def) => (Number.isFinite(+v) ? Math.max(0, Math.min(max, Math.round(+v))) : def);
  const src = (c.legacy && typeof c.legacy === 'object') ? c.legacy : c;
  return {
    gender: (c.gender === 'f' || c.gender === 'female') ? 'f' : (c.gender === 'm' || c.gender === 'male') ? 'm' : (src.gender === 'f' ? 'f' : 'm'),
    skin: num(src.skin, 5, 1), face: num(src.face, 3, 0), facialHair: num(src.facialHair, 4, 0), eyeColor: num(src.eyeColor, 3, 1), hat: num(src.hat, 4, 0),
    shirt: { style: num(src.shirt && src.shirt.style, 5, 0), color: num(src.shirt && src.shirt.color, 11, 2) },
    pants: { style: num(src.pants && src.pants.style, 3, 0), color: num(src.pants && src.pants.color, 7, 1) },
    shoes: { style: num(src.shoes && src.shoes.style, 2, 0), color: num(src.shoes && src.shoes.color, 5, 0) },
    accessory: num(src.accessory, 2, 0),
  };
}
const LEGACY_HAIRSTYLE_TO_STYLE = { 0: 'none', 1: 'crop', 2: 'crop', 3: 'crop', 4: 'wave', 5: 'wave', 6: 'knot', 7: 'crop' };
const LEGACY_GLASSES_TO_ITEM = ['glasses.none', 'glasses.classic', 'glasses.sunglasses'];

/** Migrate old numeric/loose fields to { model, hairId, hairColor, glassesId }. */
function migrateLook(c) {
  const src = c;
  const legacy = legacyNums(c);
  // model
  let model = (typeof src.model === 'string' && modelIds().includes(src.model)) ? src.model : null;
  if (!model) model = legacy.gender === 'f' ? 'fp02' : 'bm04';
  const def = DEFAULT_LOOK[model];
  // hair (slot object, flat v1 fields or numeric)
  const hs = (src.slots && src.slots.hair) || {};
  let hairRaw = hs.id ?? src.hairStyle ?? src.hair;
  if (hairRaw && typeof hairRaw === 'object') hairRaw = hairRaw.id;
  let hairId = null;
  if (typeof hairRaw === 'string') {
    if (Object.hasOwn(AVATAR_CATALOG.items, hairRaw)) hairId = hairRaw;
    else if (['wave', 'crop', 'knot', 'none'].includes(hairRaw)) hairId = 'hair.' + hairRaw;
  } else if (Number.isFinite(+hairRaw)) {
    const style = LEGACY_HAIRSTYLE_TO_STYLE[Math.max(0, Math.min(7, Math.round(+hairRaw)))] || def.hair.replace('hair.', '');
    hairId = 'hair.' + style;
  }
  if (!hairId || AVATAR_CATALOG.items[hairId].slot !== 'hair' || !AVATAR_CATALOG.items[hairId].models.includes(model)) hairId = def.hair;
  const hairItem = AVATAR_CATALOG.items[hairId];
  // hair colour
  let colRaw = hs.color ?? src.hairColor ?? src.hairColour;
  if (colRaw && typeof colRaw === 'object') colRaw = colRaw.id ?? colRaw.value;
  let color = null;
  if (hairItem.colors) {
    const ids = colorIds(hairItem.colors);
    if (typeof colRaw === 'string' && ids.includes(colRaw)) color = colRaw;
    else if (Number.isFinite(+colRaw)) color = ids[Math.max(0, Math.min(ids.length - 1, Math.round(+colRaw)))] || hairItem.defaultColor;
    if (!color) color = hairItem.defaultColor || ids[0];
  }
  // glasses
  const gs = (src.slots && src.slots.glasses) || {};
  let gRaw = gs.id ?? src.glasses ?? src.glassesId;
  if (gRaw && typeof gRaw === 'object') gRaw = gRaw.id ?? gRaw.value;
  let glassesId = 'glasses.none';
  if (typeof gRaw === 'string') {
    if (Object.hasOwn(AVATAR_CATALOG.items, gRaw)) glassesId = gRaw;
    else if (['none', 'classic', 'sunglasses'].includes(gRaw)) glassesId = 'glasses.' + gRaw;
  } else if (Number.isFinite(+gRaw)) glassesId = LEGACY_GLASSES_TO_ITEM[Math.max(0, Math.min(2, Math.round(+gRaw)))] || 'glasses.none';
  const gItem = AVATAR_CATALOG.items[glassesId];
  if (!gItem || gItem.slot !== 'glasses' || !gItem.models.includes(model)) glassesId = 'glasses.none';
  return { model, hairId, color, glassesId };
}

/** Validate/migrate any config (v2, v1-flat, legacy numeric) into a new normalised AvatarConfig v2. */
export function validateAvatarConfig(cfg) {
  const c = (cfg && typeof cfg === 'object') ? cfg : {};
  const { model, hairId, color, glassesId } = migrateLook(c);
  const hairItem = AVATAR_CATALOG.items[hairId];
  const slots = { hair: { id: hairId }, glasses: { id: glassesId } };
  if (color) slots.hair.color = color;
  // future/reserved slots: carry over only catalog-known slot objects untouched (empty today)
  if (c.slots && typeof c.slots === 'object') {
    for (const k of AVATAR_CATALOG.reservedSlots) if (c.slots[k] && typeof c.slots[k] === 'object') slots[k] = { ...c.slots[k] };
  }
  const legacy = legacyNums(c);
  // keep flat compatibility fields in legacy (old numeric hair/glasses for old readers)
  legacy.hairStyle = hairId === 'hair.none' ? 0 : hairId === 'hair.crop' ? 3 : hairId === 'hair.wave' ? 4 : 6;
  legacy.hairColor = hairItem.colors ? Math.max(0, colorIds(hairItem.colors).indexOf(slots.hair.color)) : 2;
  legacy.glasses = Math.max(0, ['glasses.none', 'glasses.classic', 'glasses.sunglasses'].indexOf(glassesId));
  const voice = AVATAR_VOICES.includes(c.voice) ? c.voice : (model === 'fp02' ? 'f1' : 'm1');
  const trick = AVATAR_TRICKS.includes(c.trick) ? c.trick : 'shuffle';
  const roomPref = AVATAR_ROOM_PREFS.includes(c.roomPref) ? c.roomPref : 'auto';
  return { v: CATALOG_VERSION, model, slots, voice, trick, roomPref, legacy };
}

export const avatarConfigForProfile = validateAvatarConfig;
export const normalizeAvatarConfig = validateAvatarConfig;

export function defaultAvatarConfig() {
  return validateAvatarConfig({ v: 2, model: 'bm04', slots: { hair: { id: 'hair.crop', color: 'espresso' }, glasses: { id: 'glasses.none' } }, voice: 'm1', trick: 'shuffle', roomPref: 'auto' });
}

// Flat look view (design.md §15.2 shape) derived from the catalog config.
export function normalizeLook(cfg) {
  const v = validateAvatarConfig(cfg);
  const hairStyle = v.slots.hair.id.replace('hair.', '');
  const gi = ['glasses.none', 'glasses.classic', 'glasses.sunglasses'].indexOf(v.slots.glasses.id);
  return {
    model: v.model, hairStyle, hairColor: v.slots.hair.color || (v.model === 'fp02' ? 'chestnut' : 'espresso'),
    glasses: gi < 0 ? 1 : gi, face: {}, clothing: {}, accessories: {},
  };
}

// Deterministic pseudo-random valid look (bots / dev scenes). Diverse models, styles and colours.
export function randomAvatarConfig(seed = 1) {
  let s = (Math.floor(seed * 9301 + 49297) >>> 0) || 1;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  const model = rnd() < 0.45 ? 'fp02' : 'bm04';
  const hairItems = catalogItemsFor('hair', model);
  const hair = pick(hairItems);
  const colors = hair.colors ? colorIds(hair.colors) : null;
  const glassesItems = catalogItemsFor('glasses', model).filter((g) => g.asset);
  const glasses = rnd() < 0.3 ? pick(glassesItems) : { id: 'glasses.none' };
  return validateAvatarConfig({
    v: 2, model,
    slots: { hair: { id: hair.id, ...(colors ? { color: pick(colors) } : {}) }, glasses: { id: glasses.id } },
    voice: model === 'fp02' ? 'f' + (1 + Math.floor(rnd() * 8)) : 'm' + (1 + Math.floor(rnd() * 8)),
    trick: pick(AVATAR_TRICKS), roomPref: pick(AVATAR_ROOM_PREFS),
  });
}

// ------------------------------------------- derived legacy export aliases ---
export const AVATAR_MODELS = AVATAR_CATALOG.models.map((m) => ({ ...m }));
export const HAIR_STYLES = [
  { id: 'wave', name: 'Wavy bob' }, { id: 'crop', name: 'Short crop' },
  { id: 'knot', name: 'High knot' }, { id: 'none', name: 'Bald', only: 'bm04' },
];
export const HAIR_COLORS = AVATAR_CATALOG.colors.hair.map((c) => ({ id: c.id, name: c.name }));
export const GLASSES_OPTIONS = [ { value: 0, name: 'None' }, { value: 1, name: 'Glasses' }, { value: 2, name: 'Sunglasses' } ];
