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
    headwear: [
      { id: 'navy', name: 'Navy', hex: '#1d2e4f' },
      { id: 'teal', name: 'Teal', hex: '#1f8d88' },
      { id: 'crimson', name: 'Crimson', hex: '#a52a34' },
      { id: 'sand', name: 'Sand', hex: '#d9c49c' },
      { id: 'charcoal', name: 'Charcoal', hex: '#33363c' },
      { id: 'cream', name: 'Cream', hex: '#efe6d2' },
    ],
    // outfit tints multiply the neutral GLB clothing textures (values > 1 brighten; see OutfitTint in avatar.js)
    clothing: [
      { id: 'original', name: 'Original', hex: '#8e938e' },
      { id: 'sand', name: 'Sand', hex: '#d6bd93' },
      { id: 'sky', name: 'Sky', hex: '#9fb9dc' },
      { id: 'sage', name: 'Sage', hex: '#8fb596' },
      { id: 'rose', name: 'Rose', hex: '#cf9aa2' },
      { id: 'gold', name: 'Gold', hex: '#d9b272' },
      { id: 'plum', name: 'Plum', hex: '#a48fc4' },
      { id: 'teal', name: 'Teal', hex: '#6fa9aa' },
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

    'headwear.none':      { slot: 'headwear', name: 'None', models: ['bm04', 'fp02'], asset: null },
    'headwear.cap':       { slot: 'headwear', name: 'Baseball cap', models: ['bm04', 'fp02'], colors: 'headwear', defaultColor: 'navy', asset: { kind: 'headwear', style: 'cap' } },
    'headwear.beanie':    { slot: 'headwear', name: 'Beanie', models: ['bm04', 'fp02'], colors: 'headwear', defaultColor: 'teal', asset: { kind: 'headwear', style: 'beanie' } },

    'clothing.standard':  { slot: 'clothing', name: 'Outfit tint', models: ['bm04', 'fp02'], colors: 'clothing', defaultColor: 'original', asset: { kind: 'clothing', style: 'tint' } },
  },
  // The customizer UI is built from these (order, label, control type). Unknown slots are skipped by the UI.
  categories: [
    { id: 'model', label: 'Model', slot: 'model', type: 'model', hint: 'Base character' },
    { id: 'hair', label: 'Hair', slot: 'hair', type: 'items+color', colors: 'hair' },
    { id: 'glasses', label: 'Glasses', slot: 'glasses', type: 'items' },
    { id: 'headwear', label: 'Headwear', slot: 'headwear', type: 'items+color', colors: 'headwear' },
    { id: 'clothing', label: 'Outfit', slot: 'clothing', type: 'items+color', colors: 'clothing' },
  ],
  // Optional cross-slot rules: { item: 'hair.x', excludes: ['glasses.y'] } — none needed with the current assets.
  compatibility: [],
  // Slots the editor will support later; they exist in AvatarConfig.slots but no items/assets exist yet
  // (see work/notes/avatar-assets-nodig.md — no empty UI for them).
  reservedSlots: ['face', 'body', 'top', 'bottom', 'shoes', 'facialHair', 'accessories', 'tattoos'],
};

const DEFAULT_LOOK = { bm04: { hair: 'hair.crop', color: 'espresso' }, fp02: { hair: 'hair.wave', color: 'chestnut' } };
const DEFAULT_HEADWEAR = 'headwear.none';
const DEFAULT_CLOTHING = 'clothing.standard';
const COLOR_SETS = { hair: 'hair', headwear: 'headwear', clothing: 'clothing' };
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
  // headwear (explicit catalog id; otherwise legacy numeric hat 1=cap, 3=beanie when present)
  const hw = (src.slots && src.slots.headwear) || {};
  let hwRaw = hw.id ?? src.headwear ?? src.headwearId;
  if (hwRaw && typeof hwRaw === 'object') hwRaw = hwRaw.id;
  if (hwRaw == null) {
    const hatN = src.legacy && src.legacy.hat != null ? src.legacy.hat : src.hat;
    if (Number.isFinite(+hatN) && +hatN > 0) hwRaw = Math.round(+hatN) === 1 ? 'headwear.cap' : Math.round(+hatN) === 3 ? 'headwear.beanie' : 'headwear.none';
  }
  let headwearId = DEFAULT_HEADWEAR;
  if (typeof hwRaw === 'string') {
    if (Object.hasOwn(AVATAR_CATALOG.items, hwRaw)) headwearId = hwRaw;
    else if (['none', 'cap', 'beanie'].includes(hwRaw)) headwearId = 'headwear.' + hwRaw;
  }
  const hwItem = AVATAR_CATALOG.items[headwearId];
  if (!hwItem || hwItem.slot !== 'headwear' || !hwItem.models.includes(model)) headwearId = DEFAULT_HEADWEAR;
  const hwItem2 = AVATAR_CATALOG.items[headwearId];
  let hwColor = null;
  if (hwItem2.colors) {
    const ids = colorIds(hwItem2.colors);
    let cRaw = hw.color ?? src.headwearColor;
    if (cRaw && typeof cRaw === 'object') cRaw = cRaw.id ?? cRaw.value;
    hwColor = (typeof cRaw === 'string' && ids.includes(cRaw)) ? cRaw : (hwItem2.defaultColor || ids[0]);
  }
  // outfit tint
  const cl = (src.slots && src.slots.clothing) || {};
  let clRaw = cl.id ?? src.clothing ?? src.clothingId;
  if (clRaw && typeof clRaw === 'object') clRaw = clRaw.id;
  let clothingId = DEFAULT_CLOTHING;
  if (typeof clRaw === 'string') {
    if (Object.hasOwn(AVATAR_CATALOG.items, clRaw)) clothingId = clRaw;
    else if (clRaw === 'standard' || clRaw === 'tint') clothingId = 'clothing.standard';
  }
  const clItem = AVATAR_CATALOG.items[clothingId];
  if (!clItem || clItem.slot !== 'clothing' || !clItem.models.includes(model)) clothingId = DEFAULT_CLOTHING;
  const clItem2 = AVATAR_CATALOG.items[clothingId];
  let clColor = null;
  if (clItem2.colors) {
    const ids = colorIds(clItem2.colors);
    let cRaw = cl.color ?? src.clothingColor;
    if (cRaw && typeof cRaw === 'object') cRaw = cRaw.id ?? cRaw.value;
    clColor = (typeof cRaw === 'string' && ids.includes(cRaw)) ? cRaw : (clItem2.defaultColor || ids[0]);
  }
  return { model, hairId, color, glassesId, headwearId, hwColor, clothingId, clColor };
}

/** Validate/migrate any config (v2, v1-flat, legacy numeric) into a new normalised AvatarConfig v2. */
export function validateAvatarConfig(cfg) {
  const c = (cfg && typeof cfg === 'object') ? cfg : {};
  const { model, hairId, color, glassesId, headwearId, hwColor, clothingId, clColor } = migrateLook(c);
  const hairItem = AVATAR_CATALOG.items[hairId];
  const slots = { hair: { id: hairId }, glasses: { id: glassesId }, headwear: { id: headwearId }, clothing: { id: clothingId } };
  if (color) slots.hair.color = color;
  if (hwColor) slots.headwear.color = hwColor;
  if (clColor) slots.clothing.color = clColor;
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
    glasses: gi < 0 ? 1 : gi,
    headwear: (v.slots.headwear && v.slots.headwear.id) || 'headwear.none',
    clothing: (v.slots.clothing && v.slots.clothing.color) || 'original',
    face: {}, clothing3d: {}, accessories: {},
  };
}

// Look signature used to keep neighbours / table lineups visually distinct.
export function lookSignature(cfg) {
  const v = validateAvatarConfig(cfg);
  return [v.model, v.slots.hair.id, v.slots.hair.color || '', v.slots.glasses.id, v.slots.headwear ? v.slots.headwear.id : '', v.slots.headwear ? v.slots.headwear.color || '' : '', v.slots.clothing ? v.slots.clothing.color || '' : ''].join('|');
}

// G22 fix3: one stable persona per bot — 50 unique looks (25 bm04 / 25 fp02) indexed like the bot roster, so a
// table NEVER re-assigns looks when someone busts/refills or when seats change order. Same name -> same look.
const HAIR_M = [['hair.crop', 'black'], ['hair.none', null], ['hair.crop', 'espresso'], ['hair.crop', 'silver'], ['hair.crop', 'chestnut']];
const HAIR_F = [['hair.wave', 'black'], ['hair.knot', 'honey'], ['hair.wave', 'copper'], ['hair.crop', 'honey'], ['hair.knot', 'chestnut']];
const BOT_HAIR_COLS = ['black', 'espresso', 'chestnut', 'copper', 'honey', 'silver'];
const BOT_GLASSES = ['glasses.none', 'glasses.classic', 'glasses.sunglasses', 'glasses.amber'];
const BOT_HAT_COLS = ['navy', 'teal', 'crimson', 'sand', 'charcoal', 'cream'];
const BOT_CLOTHING = ['original', 'sand', 'sky', 'sage', 'rose', 'gold', 'plum', 'teal'];
function buildBotLooks() {
  const out = [];
  const used = new Set();
  for (let i = 0; i < 50; i++) {
    const model = i % 2 ? 'fp02' : 'bm04';
    const j = Math.floor(i / 2);                       // 0..24 per model
    const female = model === 'fp02';
    const style = (female ? HAIR_F : HAIR_M)[j % 5][0];
    const bald = style === 'hair.none';
    const hairCol = bald ? null : BOT_HAIR_COLS[(j + Math.floor(j / 5) * (female ? 2 : 1) + (female ? 1 : 0)) % 6];
    const glasses = BOT_GLASSES[(j + Math.floor(j / 5) * 2 + Math.floor(j / 10) + (female ? 1 : 0)) % 4];
    // headwear pattern: none / cap / none / beanie / cap — never a cap/beanie over the high knot (clips)
    const hwId = ['headwear.none', 'headwear.cap', 'headwear.none', 'headwear.beanie', 'headwear.cap'][j % 5];
    // never a cap/beanie over the high knot (clips); beanies get darker knit colours, caps include sand/cream
    const hwPick = style === 'hair.knot' ? 'headwear.none' : hwId;
    const hwCol = hwPick === 'headwear.none' ? null
      : hwPick === 'headwear.beanie'
        ? ['teal', 'navy', 'charcoal', 'crimson'][(j + (female ? 1 : 0)) % 4]
        : ['crimson', 'navy', 'sand', 'charcoal', 'cream', 'teal'][(j * 3 + Math.floor(j / 5) + (female ? 2 : 0)) % 6];
    const clothing = BOT_CLOTHING[(j * 3 + Math.floor(j / 8) + (female ? 1 : 0)) % 8];
    const slots = {
      hair: { id: style, ...(hairCol ? { color: hairCol } : {}) },
      glasses: { id: glasses },
      headwear: { id: hwPick, ...(hwCol ? { color: hwCol } : {}) },
      clothing: { id: 'clothing.standard', color: clothing },
    };
    // deterministic uniqueness repair: if this tuple collides with an earlier persona, rotate glasses → clothing →
    // hair colour until the signature is new (never changes afterwards: the roster table is built once)
    let cfg = validateAvatarConfig({ v: 2, model, slots, voice: female ? 'f1' : 'm1', trick: 'shuffle', roomPref: 'auto' });
    for (let g = 1; used.has(lookSignature(cfg)) && g <= 4; g++) {
      slots.glasses = { id: BOT_GLASSES[(BOT_GLASSES.indexOf(glasses) + g) % 4] };
      cfg = validateAvatarConfig({ v: 2, model, slots, voice: female ? 'f1' : 'm1', trick: 'shuffle', roomPref: 'auto' });
    }
    for (let c = 1; used.has(lookSignature(cfg)) && c <= 8; c++) {
      slots.clothing = { id: 'clothing.standard', color: BOT_CLOTHING[(BOT_CLOTHING.indexOf(clothing) + c) % 8] };
      cfg = validateAvatarConfig({ v: 2, model, slots, voice: female ? 'f1' : 'm1', trick: 'shuffle', roomPref: 'auto' });
    }
    for (let h = 1; used.has(lookSignature(cfg)) && h <= 6 && !bald; h++) {
      slots.hair = { id: style, color: BOT_HAIR_COLS[(BOT_HAIR_COLS.indexOf(hairCol) + h) % 6] };
      cfg = validateAvatarConfig({ v: 2, model, slots, voice: female ? 'f1' : 'm1', trick: 'shuffle', roomPref: 'auto' });
    }
    used.add(lookSignature(cfg));
    out.push({ id: `persona-${String(i + 1).padStart(2, '0')}`, cfg });
  }
  return out;
}
export const BOT_LOOKS = buildBotLooks();

function hashStr(s) { let h = 2166136261 >>> 0; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h >>> 0; }

/** Stable, recognisable persona look for a bot. `index` = the bot's fixed roster slot (0..49): every roster bot has
 *  its own unique look, independent of seat order, busts and refills. Without an index the name hash picks the look. */
export function botPersonaLook(name, index) {
  const key = String(name || 'bot');
  const n = Number(index);
  const idx = Number.isFinite(n) && index !== null && index !== '' ? ((Math.trunc(n) % BOT_LOOKS.length) + BOT_LOOKS.length) % BOT_LOOKS.length : (hashStr(key) % BOT_LOOKS.length);
  const cfg = validateAvatarConfig(BOT_LOOKS[idx].cfg);
  cfg.voice = (cfg.model === 'fp02' ? 'f' : 'm') + (1 + (hashStr(key) % 8));
  return cfg;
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
