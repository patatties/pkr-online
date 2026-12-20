// PKR — avatar look catalog facade (design.md §16): AvatarConfig v2 + the data-driven AVATAR_CATALOG.
// Re-exports world/avatarData.js when the avatar package has landed; otherwise falls back to a
// contract-identical local catalog so the editor, profile migration and bots keep working.
import * as AD from '../world/avatarData.js';

export const FALLBACK_CATALOG = {
  version: 2,
  models: [
    { id: 'bm04', name: 'Lars', gender: 'm', desc: 'Shirt & waistcoat' },
    { id: 'fp02', name: 'Nora', gender: 'f', desc: 'Patterned dress' },
  ],
  colors: {
    hair: [
      { id: 'black', name: 'Black' }, { id: 'espresso', name: 'Espresso' }, { id: 'chestnut', name: 'Chestnut' },
      { id: 'copper', name: 'Copper' }, { id: 'honey', name: 'Honey' }, { id: 'silver', name: 'Silver' },
    ],
  },
  items: {
    'hair.wave': { slot: 'hair', name: 'Wavy bob', models: ['bm04', 'fp02'], colors: 'hair', defaultColor: 'chestnut', asset: { kind: 'hair', style: 'wave' } },
    'hair.crop': { slot: 'hair', name: 'Short crop', models: ['bm04', 'fp02'], colors: 'hair', defaultColor: 'espresso', asset: { kind: 'hair', style: 'crop' } },
    'hair.knot': { slot: 'hair', name: 'High knot', models: ['bm04', 'fp02'], colors: 'hair', defaultColor: 'chestnut', asset: { kind: 'hair', style: 'knot' } },
    'hair.none': { slot: 'hair', name: 'Bald', models: ['bm04'], asset: { kind: 'hair', style: 'none' } },
    'glasses.none': { slot: 'glasses', name: 'None', models: ['bm04', 'fp02'], asset: null },
    'glasses.classic': { slot: 'glasses', name: 'Glasses', models: ['bm04', 'fp02'], asset: { kind: 'glasses', variant: 'classic' } },
    'glasses.sunglasses': { slot: 'glasses', name: 'Sunglasses', models: ['bm04', 'fp02'], asset: { kind: 'glasses', variant: 'sunglasses' } },
  },
  categories: [
    { id: 'model', label: 'Model', slot: 'model', type: 'model', hint: 'Base character' },
    { id: 'hair', label: 'Hair', slot: 'hair', type: 'items+color', colors: 'hair' },
    { id: 'glasses', label: 'Glasses', slot: 'glasses', type: 'items' },
  ],
  compatibility: [],
};

const libCat = AD.AVATAR_CATALOG;
export const CATALOG_FROM_LIBRARY = !!(libCat && libCat.items && Array.isArray(libCat.categories));
export const CATALOG = CATALOG_FROM_LIBRARY ? libCat : FALLBACK_CATALOG;
export const CATALOG_VERSION = Number(AD.CATALOG_VERSION || CATALOG.version || 2);

export const MODELS = (Array.isArray(CATALOG.models) && CATALOG.models.length ? CATALOG.models : FALLBACK_CATALOG.models);
export const MODEL_IDS = MODELS.map((m) => m.id);
export const ITEMS = (CATALOG.items && typeof CATALOG.items === 'object') ? CATALOG.items : FALLBACK_CATALOG.items;

const MODEL_DEFAULTS = { bm04: { hair: 'hair.crop', color: 'espresso' }, fp02: { hair: 'hair.wave', color: 'chestnut' } };

/** Swatch hexes for the editor's colour chips (approximation; the 3D hair uses its own textures). */
export const HAIR_SWATCH = {
  black: '#17130f', espresso: '#33221a', chestnut: '#6a3f24',
  copper: '#b0582c', honey: '#cf9c52', silver: '#cfd3d8',
};

export function modelOf(id) { return MODELS.find((m) => m.id === id) || MODELS[0]; }
export function modelGender(modelId) { const m = modelOf(modelId); return m && m.gender === 'f' ? 'f' : 'm'; }
export function itemById(id) { return ITEMS[id] || null; }
export function itemName(id) { const it = ITEMS[id]; return it && it.name ? it.name : String(id || ''); }
export function itemAllows(id, model) { const it = ITEMS[id]; if (!it) return false; return !Array.isArray(it.models) || it.models.includes(model); }

export function colorsFor(setName) {
  const s = (CATALOG.colors && CATALOG.colors[setName]) || FALLBACK_CATALOG.colors[setName] || [];
  return s.map((c) => (typeof c === 'string' ? { id: c, name: c[0].toUpperCase() + c.slice(1) } : c));
}
export const HAIR_COLORS = colorsFor('hair');
export function colorHex(setName, id) {
  const c = colorsFor(setName).find((x) => x.id === id) || {};
  return c.hex || (setName === 'hair' ? HAIR_SWATCH[id] : null) || '#3a2a1c';
}

function normItems(list) {
  const out = [];
  for (const x of list || []) {
    if (typeof x === 'string') { if (ITEMS[x]) out.push({ id: x, ...ITEMS[x] }); }
    else if (x && typeof x === 'object') {
      if (x.id) out.push(x);
      else for (const [k, v] of Object.entries(x)) if (ITEMS[k] || (v && v.slot)) out.push({ id: k, ...(typeof v === 'object' ? v : {}) });
    }
  }
  return out;
}

/** Items of a slot allowed for a model — from the library's catalogItemsFor() when present. */
export function catalogItemsFor(slot, model) {
  if (typeof AD.catalogItemsFor === 'function') {
    try {
      const out = normItems(AD.catalogItemsFor(slot, model));
      if (out.length) return out;
    } catch (e) { /* fall back to the local catalog */ }
  }
  return Object.entries(ITEMS)
    .filter(([, it]) => it && it.slot === slot && (!Array.isArray(it.models) || !model || it.models.includes(model)))
    .map(([id, it]) => ({ id, ...it }));
}

/** Categories that have something to show for this model (model cards / items). Never empty categories. */
export function categoriesFor(model) {
  const out = [];
  for (const cat of (CATALOG.categories || [])) {
    if (!cat || !cat.id) continue;
    if (cat.type === 'model') { if (MODELS.length) out.push(cat); continue; }
    const slot = cat.slot || cat.id;
    if (catalogItemsFor(slot, model).length) out.push(cat);
  }
  return out;
}

// ── AvatarConfig v2 validation / migration (design.md §16.1) ─────────────────
const GLASSES_BY_NUM = { 0: 'glasses.none', 1: 'glasses.classic', 2: 'glasses.sunglasses' };
const GLASSES_BY_ID = { 'glasses.none': 0, 'glasses.classic': 1, 'glasses.sunglasses': 2 };
const STYLE_BY_NUM = { 0: 'hair.none', 1: 'hair.crop', 2: 'hair.crop', 3: 'hair.crop', 4: 'hair.wave', 5: 'hair.wave', 6: 'hair.knot', 7: 'hair.crop' };

function firstHairFor(model) {
  const list = catalogItemsFor('hair', model);
  return list.length ? list[0].id : null;
}

function fallbackValidate(cfg) {
  const c = cfg && typeof cfg === 'object' ? cfg : {};
  const sl = c.slots && typeof c.slots === 'object' ? c.slots : {};

  // MODEL
  let model = MODEL_IDS.includes(c.model) ? c.model : null;
  if (!model) model = c.gender === 'f' ? 'fp02' : 'bm04';
  const def = MODEL_DEFAULTS[model] || MODEL_DEFAULTS[MODELS[0].id] || { hair: 'hair.crop', color: 'espresso' };

  // HAIR id: slots.hair.id → v1 flat hairStyle (string 'wave') → old numeric hairStyle → model default
  let hairId = sl.hair && typeof sl.hair.id === 'string' ? sl.hair.id : null;
  if (hairId && !ITEMS[hairId]) hairId = null;
  if (!hairId && c.hairStyle != null) {
    if (typeof c.hairStyle === 'number') hairId = STYLE_BY_NUM[Math.round(c.hairStyle)] || null;
    else if (typeof c.hairStyle === 'string') hairId = ITEMS['hair.' + c.hairStyle] ? 'hair.' + c.hairStyle : (ITEMS[c.hairStyle] ? c.hairStyle : null);
  }
  if (!hairId || !ITEMS[hairId] || (ITEMS[hairId].slot || 'hair') !== 'hair' || !itemAllows(hairId, model)) {
    hairId = (ITEMS[def.hair] && itemAllows(def.hair, model)) ? def.hair : firstHairFor(model);
    if (!hairId) hairId = 'hair.crop';
  }
  const hairItem = ITEMS[hairId] || FALLBACK_CATALOG.items['hair.crop'];

  // HAIR colour (only for hair items that accept a colour set)
  let color = sl.hair && typeof sl.hair.color === 'string' ? sl.hair.color : null;
  if (!color && c.hairColor != null) {
    if (typeof c.hairColor === 'number') color = (HAIR_COLORS[Math.max(0, Math.min(HAIR_COLORS.length - 1, Math.round(c.hairColor)))] || {}).id || null;
    else color = String(c.hairColor);
  }
  const colorSet = hairItem.colors ? colorsFor(hairItem.colors) : [];
  if (colorSet.length && !colorSet.some((x) => x.id === color)) {
    color = (colorSet.find((x) => x.id === hairItem.defaultColor) || colorSet.find((x) => x.id === def.color) || colorSet[0]).id;
  }
  const hairSlot = colorSet.length ? { id: hairId, color } : { id: hairId };

  // GLASSES
  let glId = sl.glasses && typeof sl.glasses.id === 'string' ? sl.glasses.id : null;
  if (glId && !ITEMS[glId]) glId = null;
  if (!glId && c.glasses != null) {
    if (typeof c.glasses === 'number') glId = GLASSES_BY_NUM[Number(c.glasses)] || null;
    else if (typeof c.glasses === 'string') glId = ITEMS['glasses.' + c.glasses] ? 'glasses.' + c.glasses : (ITEMS[c.glasses] ? c.glasses : null);
  }
  if (!glId || !ITEMS[glId] || ITEMS[glId].slot !== 'glasses' || !itemAllows(glId, model)) glId = 'glasses.none';

  const slots = { ...sl, hair: hairSlot, glasses: { id: glId } };

  // legacy numeric fields: keep an existing snapshot, or take one when migrating a v1/old config
  let legacy = c.legacy && typeof c.legacy === 'object' ? { ...c.legacy } : {};
  if (Number(c.v) !== 2) {
    const old = { gender: c.gender, skin: c.skin, face: typeof c.face === 'number' ? c.face : undefined, hairStyle: c.hairStyle, hairColor: c.hairColor, glasses: c.glasses,
      facialHair: c.facialHair, eyeColor: c.eyeColor, hat: c.hat, shirt: c.shirt, pants: c.pants, shoes: c.shoes, accessory: c.accessory };
    for (const k of Object.keys(old)) if (old[k] !== undefined) legacy[k] = old[k];
  }

  return {
    v: 2, model, slots,
    voice: c.voice || (model === 'fp02' ? 'f1' : 'm1'),
    trick: c.trick || 'shuffle',
    roomPref: c.roomPref || 'auto',
    legacy,
  };
}

/** AvatarConfig v2 — validates every value against the catalog, migrates v1/old configs, fills defaults. */
export function validateAvatarConfig(cfg) {
  if (typeof AD.validateAvatarConfig === 'function') {
    try {
      const out = AD.validateAvatarConfig(cfg || {});
      if (out && typeof out === 'object' && out.model && out.slots && out.slots.hair && out.slots.glasses) {
        const fb = fallbackValidate(cfg);
        return {
          ...fb, ...out, v: 2,
          slots: { ...fb.slots, ...out.slots },
          voice: out.voice || fb.voice, trick: out.trick || fb.trick, roomPref: out.roomPref || fb.roomPref,
          legacy: out.legacy || fb.legacy || {},
        };
      }
    } catch (e) { /* fall through to the local validator */ }
  }
  return fallbackValidate(cfg);
}

export function avatarConfigForProfile(cfg) { return validateAvatarConfig(cfg); }

export function defaultAvatarConfig() {
  if (typeof AD.defaultAvatarConfig === 'function') {
    try {
      const out = AD.defaultAvatarConfig();
      if (out && out.slots && out.slots.hair) return validateAvatarConfig(out);
    } catch (e) { /* ignore */ }
  }
  return fallbackValidate({ v: 2, model: 'bm04' });
}

/** Old numeric-look view for the 2D fallback figure (avatarArt.avatarSVG) — UI only. */
export function legacyViewOf(cfg) {
  const v = validateAvatarConfig(cfg);
  const hi = { 'hair.none': 0, 'hair.crop': 1, 'hair.wave': 4, 'hair.knot': 6 }[v.slots.hair.id];
  const ci = HAIR_COLORS.findIndex((c) => c.id === v.slots.hair.color);
  const gi = GLASSES_BY_ID[v.slots.glasses.id];
  const L = v.legacy || {};
  return {
    ...L,
    gender: modelGender(v.model), model: v.model,
    hairStyle: Number.isFinite(hi) ? hi : 1,
    hairColor: ci >= 0 ? ci : 2,
    glasses: Number.isFinite(gi) ? gi : (v.slots.glasses.id !== 'glasses.none' ? 1 : 0),
  };
}

/** Short human summary for tooltips/debug: 'Lars · Short crop (Espresso) · Glasses'. */
export function lookSummary(cfg) {
  const v = validateAvatarConfig(cfg);
  const parts = [modelOf(v.model).name, itemName(v.slots.hair.id)];
  if (v.slots.hair.color) parts[1] += ` (${(HAIR_COLORS.find((c) => c.id === v.slots.hair.color) || {}).name || v.slots.hair.color})`;
  if (v.slots.glasses.id !== 'glasses.none') parts.push(itemName(v.slots.glasses.id));
  return parts.join(' · ');
}
