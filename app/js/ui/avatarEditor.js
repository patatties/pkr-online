// PKR — AVATAR editor (wardrobe UI), data-driven from the asset catalog (design.md §16).
// LOOK tab renders purely from AVATAR_CATALOG.categories (+ catalogItemsFor): model cards, item cards,
// colour swatches from the catalog — a new catalog item shows up here without any UI code change.
// Plus VOICES | TRICKS | ROOMS sub-tabs. Reset / Undo / Save with unsaved-change tracking; live preview
// through world.showWardrobe / world.updateWardrobeAvatar(validateAvatarConfig(...)).
import { store, saveProfile, emit, log, normalizeVoice, normalizeTrick, normalizeRoomPref } from '../store.js';
import { $, $$, h, toast } from './widgets.js';
import { loadAvatarData, avatarSVG, wardrobeBackdropSVG } from './avatarArt.js';
import { listVoiceDefs, previewVoice, ensureVoicesLoaded, voicesAvailable, TRICK_DEFS, ROOM_DEFS } from './voice.js';
import {
  CATALOG, MODELS, categoriesFor, catalogItemsFor, colorsFor, colorHex, itemById, itemAllows, itemName,
  validateAvatarConfig, legacyViewOf, modelOf, modelGender, lookSummary, HAIR_COLORS,
} from './lookCatalog.js';

const st = {
  bound: false,
  firstRun: false,
  working: null,
  saved: null,
  history: [],
  tab: 'look',
  liveScheduled: false,
  opened: false,
};

function clone(o) { return JSON.parse(JSON.stringify(o)); }
function eq(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

// ── catalog glyphs (48×48) — chosen from the item's asset descriptor ─────────
function modelGlyph(m) {
  const head = '<ellipse cx="24" cy="15" rx="7.6" ry="8.6" fill="#e2b48f"/>';
  if (m && m.gender === 'f') {
    // Nora — patterned dress, wavy bob
    return `<svg viewBox="0 0 48 48" aria-hidden="true">${head}
      <path d="M15 14 Q14 5 24 5 Q34 5 33 14 L34 21 Q30 18 30 13 Q24 15 18 13 Q18 18 14 21 Z" fill="#6a3f24"/>
      <path d="M17 26 Q24 22 31 26 L35 42 H13 Z" fill="#c2465a"/>
      <g fill="#ffe3c2" opacity=".85"><circle cx="19" cy="31" r="1.4"/><circle cx="25" cy="29" r="1.4"/><circle cx="30" cy="32" r="1.4"/><circle cx="22" cy="36" r="1.4"/><circle cx="28" cy="38" r="1.4"/><circle cx="17" cy="39" r="1.4"/></g>
      <path d="M20 24 L24 29 L28 24" fill="none" stroke="#8f2c40" stroke-width="1.6"/>
    </svg>`;
  }
  // Lars — shirt & waistcoat, short crop
  return `<svg viewBox="0 0 48 48" aria-hidden="true">${head}
    <path d="M16 13 Q15 6 24 6 Q33 6 32 13 Q28 9 24 9 Q20 9 16 13 Z" fill="#33221a"/>
    <path d="M15 26 Q24 22 33 26 L35 42 H13 Z" fill="#1d3f4c"/>
    <path d="M20 24 L24 30 L28 24 Z" fill="#e9f2f4"/>
    <path d="M24 28 L24 42" stroke="#0f2730" stroke-width="1.6"/>
    <path d="M21 27 L24 31 L27 27 L24 33 Z" fill="#39c9d8"/>
  </svg>`;
}

function hairGlyph(style, colorHexVal) {
  const c = colorHexVal || '#33221a';
  const face = '<ellipse cx="24" cy="26" rx="10" ry="12" fill="#e2b48f"/><circle cx="18.6" cy="26" r="1.1" fill="#2a1d14"/><circle cx="29.4" cy="26" r="1.1" fill="#2a1d14"/><path d="M21 33 Q24 35.4 27 33" fill="none" stroke="#8a4a3a" stroke-width="1.3" stroke-linecap="round"/>';
  const cap = `<path d="M13 24 Q13 10 24 10 Q35 10 35 24 Q31 17 24 17 Q17 17 13 24 Z" fill="${c}"/>`;
  const shapes = {
    wave: `<path d="M12 30 Q10 12 24 11 Q38 12 36 30 Q38 38 34 40 Q36 32 33 26 Q34 18 24 17 Q14 18 15 26 Q12 32 14 40 Q10 38 12 30 Z" fill="${c}"/>`,
    crop: cap,
    knot: `${cap}<circle cx="24" cy="7.6" r="4.6" fill="${c}"/>`,
    none: '<path d="M15 18 Q19 13 24 13 Q29 13 33 18" fill="none" stroke="#fff" stroke-opacity=".35" stroke-width="1.6" stroke-linecap="round"/>',
  };
  return `<svg viewBox="0 0 48 48" aria-hidden="true">${face}${shapes[style] || shapes.crop}</svg>`;
}

function glassesGlyph(variant, tint) {
  const face = '<ellipse cx="24" cy="24" rx="11" ry="12.5" fill="#e2b48f"/><circle cx="19.5" cy="23" r="1.2" fill="#2a1d14"/><circle cx="28.5" cy="23" r="1.2" fill="#2a1d14"/>';
  let g = '';
  const v = String(variant || 'none');
  if (v === 'classic' || v === 'round') {
    // classic wire frame; an optional tint fills the lenses (catalog params)
    const lens = tint ? `fill="${tint}" fill-opacity=".55"` : 'fill="rgba(210,240,255,.18)"';
    g = `<g stroke="#1d2226" stroke-width="1.8">${tint ? '' : 'fill="none"'}`
      + `<circle cx="19.5" cy="23.5" r="4.6" ${lens}/><circle cx="28.5" cy="23.5" r="4.6" ${lens}/>`
      + '<path d="M24.1 23.5 H23.9 M15 22.6 L12.5 21.6 M33 22.6 L35.5 21.6" fill="none"/></g>';
  } else if (v === 'sunglasses') {
    const lens = tint || '#0e1418';
    g = `<g fill="${lens}"><rect x="13.4" y="19" width="9.4" height="7.6" rx="2.6"/><rect x="25.2" y="19" width="9.4" height="7.6" rx="2.6"/><path d="M22.8 22.4 H25.2" stroke="${lens}" stroke-width="1.8"/></g>`
      + '<g fill="#fff" opacity=".22"><rect x="15" y="20.4" width="3.4" height="1.6" rx=".8"/><rect x="26.8" y="20.4" width="3.4" height="1.6" rx=".8"/></g>';
  }
  return `<svg viewBox="0 0 48 48" aria-hidden="true">${face}${g}</svg>`;
}

function genericGlyph() {
  return '<svg viewBox="0 0 48 48" aria-hidden="true"><rect x="10" y="10" width="28" height="28" rx="6" fill="none" stroke="#7fe3ee" stroke-width="2" stroke-dasharray="4 3"/><circle cx="24" cy="24" r="5" fill="#7fe3ee" fill-opacity=".5"/></svg>';
}

/** Pick the right glyph for a catalog item from its slot + asset descriptor. */
function itemGlyph(item, colorId) {
  const slot = item.slot || '';
  const a = item.asset || null;
  if (a && a.kind === 'hair') return hairGlyph(a.style, colorHex(item.colors || 'hair', colorId));
  if (slot === 'hair' && !a) return hairGlyph('crop', colorHex('hair', colorId));
  if (slot === 'glasses' || (a && a.kind === 'glasses')) {
    if (!a) return glassesGlyph('none');
    return glassesGlyph(a.variant || 'classic', a.tint || null);
  }
  return genericGlyph();
}

// ── init / bind ──────────────────────────────────────────────────────────────
export function initAvatarEditor() {
  if (st.bound) return;
  st.bound = true;
  const look = $('#av-look');
  if (look) look.addEventListener('click', (e) => {
    const mb = e.target.closest('.av-model'); if (mb && mb.dataset.model) { pickModel(mb.dataset.model); return; }
    const cb = e.target.closest('.av-color'); if (cb && cb.dataset.set && cb.dataset.color) { pickColor(cb.dataset.set, cb.dataset.color); return; }
    const ib = e.target.closest('.av-opt'); if (ib && ib.dataset.item) { pickItem(ib.dataset.item); return; }
  });
  const reset = $('#av-reset'); if (reset) reset.addEventListener('click', doReset);
  const undo = $('#av-undo'); if (undo) undo.addEventListener('click', doUndo);
  const save = $('#av-save'); if (save) save.addEventListener('click', () => doSave(false));
  // ── sub-tabs: LOOK | VOICES | TRICKS | ROOMS ─────────────────────────────
  const tabs = $('#av-tabs');
  if (tabs) tabs.addEventListener('click', (e) => {
    const b = e.target.closest('.av-tab');
    if (b && b.dataset.avtab) setAvatarTab(b.dataset.avtab);
  });
  const voices = $('#av-voices');
  if (voices) voices.addEventListener('click', (e) => {
    const play = e.target.closest('.av-voice-play');
    if (play) { e.stopPropagation(); const id = play.dataset.play; const ok = previewVoice(id); if (!ok) toast('Voice preview is not available in this build.', 'info', 2200); else flashVoice(id); return; }
    const card = e.target.closest('.av-voice');
    if (card && card.dataset.voice) pickVoice(card.dataset.voice);
  });
  const tricks = $('#av-tricks');
  if (tricks) tricks.addEventListener('click', (e) => {
    const card = e.target.closest('.av-choice');
    if (card && card.dataset.trick) pickTrick(card.dataset.trick);
  });
  const rooms = $('#av-rooms');
  if (rooms) rooms.addEventListener('click', (e) => {
    const card = e.target.closest('.av-choice');
    if (card && card.dataset.room) pickRoom(card.dataset.room);
  });
}

// ── sub-tab switching ────────────────────────────────────────────────────────
export function setAvatarTab(tab) {
  const t = ['look', 'voices', 'tricks', 'rooms'].includes(tab) ? tab : 'look';
  st.tab = t;
  $$('.av-tab').forEach((b) => b.classList.toggle('on', b.dataset.avtab === t));
  $$('.av-sub').forEach((p) => p.classList.toggle('hidden', p.dataset.avpane !== t));
  if (t === 'look') renderLook();
  else if (t === 'voices') renderVoices();
  else if (t === 'tricks') renderTricks();
  else if (t === 'rooms') renderRooms();
}

export function getAvatarTab() { return st.tab; }

function flashVoice(id) {
  const card = document.querySelector(`#av-voices .av-voice[data-voice="${id}"]`);
  if (!card) return;
  card.classList.add('playing');
  setTimeout(() => card.classList.remove('playing'), 700);
}

// ── VOICES / TRICKS / ROOMS ──────────────────────────────────────────────────
function voiceGlyph(gender, idx) {
  // waveform pictogram (teal for male voices, pink for female), bar heights vary per voice index
  const tint = gender === 'f' ? '#f7a8c8' : '#7fe3ee';
  const bars = [7, 12, 18, 10, 15, 20, 11, 16, 8, 13].map((v, i) => {
    const hh = Math.max(4, Math.round(v * (0.6 + (((i * 7 + idx * 5) % 10) / 14))));
    return `<rect x="${5 + i * 4}" y="${(22 - hh / 2).toFixed(1)}" width="2.4" height="${hh}" rx="1.2" fill="${tint}" opacity="${(0.6 + (i % 3) * 0.15).toFixed(2)}"/>`;
  }).join('');
  return `<svg viewBox="0 0 44 44" aria-hidden="true">
    <circle cx="22" cy="22" r="20" fill="rgba(6,30,38,.9)" stroke="${tint}" stroke-opacity=".35" stroke-width="1.2"/>
    <circle cx="22" cy="22" r="16" fill="none" stroke="${tint}" stroke-opacity=".12" stroke-width="1"/>
    ${bars}
  </svg>`;
}

function renderVoices() {
  const wrap = $('#av-voices');
  if (!wrap || !st.working) return;
  const defs = listVoiceDefs();
  const cur = normalizeVoice(st.working.voice, modelGender(st.working.model));
  wrap.innerHTML = '';
  for (const v of defs) {
    const on = v.id === cur;
    const card = h('div', {
      class: 'av-voice' + (on ? ' on' : '') + (v.gender === 'f' ? ' vf' : ' vm'),
      dataset: { voice: v.id }, role: 'button', tabindex: '0',
      title: `${v.label} — ${v.gender === 'f' ? 'female' : 'male'} voice (${v.id})`,
    });
    card.append(
      h('div', { class: 'av-voice-thumb', html: voiceGlyph(v.gender, Number(v.id[1]) || 1) }),
      h('div', { class: 'av-voice-info' },
        h('b', { text: v.label }),
        h('small', { text: `${v.gender === 'f' ? 'Female' : 'Male'} voice · ${v.id.toUpperCase()}` }),
      ),
    );
    const play = h('button', { class: 'av-voice-play', dataset: { play: v.id }, title: 'Preview voice', 'aria-label': 'Preview ' + v.label });
    play.innerHTML = '<span class="play-ico">▶</span><span class="play-lbl">Preview</span>';
    card.append(play);
    if (on) card.append(h('span', { class: 'av-voice-tag', text: 'Selected' }));
    wrap.append(card);
  }
  const note = $('#av-voice-note');
  if (note) note.textContent = voicesAvailable() ? '' : 'Voice engine not loaded — previews are silent in this build.';
}

function pickVoice(id) {
  if (!st.working) return;
  const nid = normalizeVoice(id, modelGender(st.working.model));
  if (st.working.voice === nid) return;
  pushHistory();
  st.working.voice = nid;
  applyChange();
  present('voice');
}

function trickGlyph(id) {
  const g = {
    shuffle: '<g><ellipse cx="12" cy="26" rx="9" ry="3.4" fill="#39c9d8"/><ellipse cx="12" cy="21.5" rx="9" ry="3.4" fill="#2aa7b6"/><ellipse cx="12" cy="17" rx="9" ry="3.4" fill="#1d8794"/><ellipse cx="32" cy="26" rx="9" ry="3.4" fill="#e0574b"/><ellipse cx="32" cy="21.5" rx="9" ry="3.4" fill="#c6463b"/><ellipse cx="32" cy="17" rx="9" ry="3.4" fill="#a5372e"/><path d="M21 21 L23 21" stroke="#fff" stroke-opacity=".5" stroke-width="2"/></g>',
    roll: '<g><ellipse cx="10" cy="27" rx="8" ry="4" fill="#39c9d8"/><ellipse cx="17" cy="24" rx="8" ry="4" fill="#2aa7b6"/><ellipse cx="24" cy="21" rx="8" ry="4" fill="#e0b04f"/><ellipse cx="31" cy="18" rx="8" ry="4" fill="#c6463b"/><path d="M8 30 Q22 30 36 20" fill="none" stroke="#fff" stroke-opacity=".35" stroke-width="1.6" stroke-dasharray="2 3"/></g>',
    flick: '<g><circle cx="15" cy="30" r="7" fill="#39c9d8"/><circle cx="15" cy="30" r="4.2" fill="none" stroke="#fff" stroke-opacity=".35" stroke-width="1.4"/><path d="M20 25 Q26 18 33 14" fill="none" stroke="#39c9d8" stroke-width="2" stroke-dasharray="3 3"/><path d="M33 14 L37 12 L35 17 Z" fill="#39c9d8"/><circle cx="36" cy="24" r="4" fill="#e0b04f"/></g>',
  };
  return `<svg viewBox="0 0 44 44" aria-hidden="true">${g[id] || g.shuffle}</svg>`;
}

function renderTricks() {
  const wrap = $('#av-tricks');
  if (!wrap || !st.working) return;
  const cur = normalizeTrick(st.working.trick);
  wrap.innerHTML = '';
  for (const t of TRICK_DEFS) {
    const on = t.id === cur;
    const card = h('button', { class: 'av-choice av-trick' + (on ? ' on' : ''), dataset: { trick: t.id } });
    card.append(
      h('div', { class: 'av-choice-thumb', html: trickGlyph(t.id) }),
      h('b', { text: t.name }),
      h('small', { text: t.desc }),
      h('span', { class: 'av-choice-tag', text: on ? 'Selected' : '' }),
    );
    wrap.append(card);
  }
}

function roomGlyph(id) {
  const g = {
    auto: '<g><rect x="6" y="12" width="13" height="20" rx="2" fill="#1d8794"/><rect x="21" y="8" width="17" height="24" rx="2" fill="#2aa7b6"/><path d="M13 16 l3 0 M13 20 l3 0 M27 13 h5 M27 18 h5 M27 23 h5" stroke="#eaffff" stroke-opacity=".55" stroke-width="1.8"/></g>',
    apartment: '<g><rect x="4" y="40" width="36" height="2" fill="#000" opacity=".3"/><rect x="9" y="12" width="26" height="24" rx="1.5" fill="#5b4a3a"/><rect x="12" y="16" width="8" height="8" rx="1" fill="#ffd98a" opacity=".85"/><rect x="24" y="16" width="8" height="8" rx="1" fill="#ffd98a" opacity=".55"/><rect x="17" y="27" width="10" height="9" rx="1" fill="#3a2e24"/><path d="M7 12 L22 6 L37 12" stroke="#7a6650" stroke-width="3" fill="none"/><rect x="29" y="4" width="3" height="7" fill="#7a6650"/></g>',
    lounge: '<g><rect x="4" y="40" width="36" height="2" fill="#000" opacity=".3"/><rect x="7" y="26" width="30" height="8" rx="3" fill="#2f6f63"/><rect x="7" y="20" width="6" height="12" rx="2.5" fill="#3a8a7b"/><rect x="31" y="20" width="6" height="12" rx="2.5" fill="#3a8a7b"/><rect x="14" y="13" width="16" height="9" rx="2" fill="#123b3c"/><circle cx="18" cy="10" r="1.6" fill="#ffd98a"/><circle cx="24" cy="8" r="1.6" fill="#ffd98a"/><circle cx="30" cy="10" r="1.6" fill="#ffd98a"/><rect x="20" y="30" width="4" height="10" fill="#23514b"/></g>',
    casino: '<g><rect x="4" y="40" width="36" height="2" fill="#000" opacity=".3"/><path d="M8 36 L8 20 Q8 14 14 14 L30 14 Q36 14 36 20 L36 36 Z" fill="#3a1414"/><ellipse cx="22" cy="24" rx="9" ry="5" fill="#1f7a4d"/><path d="M8 14 L14 6 L30 6 L36 14 Z" fill="#c9a24a"/><circle cx="22" cy="8.6" r="1.6" fill="#fff3c4"/><circle cx="15" cy="8.6" r="1.4" fill="#fff3c4"/><circle cx="29" cy="8.6" r="1.4" fill="#fff3c4"/><rect x="19" y="30" width="6" height="6" fill="#c9a24a"/></g>',
  };
  return `<svg viewBox="0 0 44 44" aria-hidden="true">${g[id] || g.auto}</svg>`;
}

function renderRooms() {
  const wrap = $('#av-rooms');
  if (!wrap || !st.working) return;
  const cur = normalizeRoomPref(st.working.roomPref);
  wrap.innerHTML = '';
  for (const r of ROOM_DEFS) {
    const on = r.id === cur;
    const card = h('button', { class: 'av-choice av-room room-' + r.id + (on ? ' on' : ''), dataset: { room: r.id } });
    card.append(
      h('div', { class: 'av-choice-thumb', html: roomGlyph(r.id) }),
      h('b', { text: r.name }),
      h('small', { text: r.desc }),
      h('span', { class: 'av-choice-tag', text: on ? 'Selected' : '' }),
    );
    wrap.append(card);
  }
}

function pickTrick(id) {
  if (!st.working) return;
  const nid = normalizeTrick(id);
  if (st.working.trick === nid) return;
  pushHistory();
  st.working.trick = nid;
  applyChange();
  present('trick', nid);
}

function pickRoom(id) {
  if (!st.working) return;
  const nid = normalizeRoomPref(id);
  if (st.working.roomPref === nid) return;
  pushHistory();
  st.working.roomPref = nid;
  applyChange();
}

// ── LOOK tab: rendered purely from AVATAR_CATALOG.categories ────────────────
function renderModelCards(av) {
  const wrap = h('div', { class: 'av-models' });
  for (const m of MODELS) {
    const on = av.model === m.id;
    const card = h('button', { class: 'av-model' + (on ? ' on' : ''), dataset: { model: m.id }, title: `${m.name} — ${m.desc || ''}` });
    card.append(
      h('div', { class: 'av-model-thumb', html: modelGlyph(m) }),
      h('div', { class: 'av-model-info' },
        h('b', { text: m.name }),
        h('small', { text: m.desc || '' }),
        h('em', { text: m.gender === 'f' ? 'Female' : 'Male' }),
      ),
    );
    if (on) card.append(h('span', { class: 'av-voice-tag', text: 'Selected' }));
    wrap.append(card);
  }
  return wrap;
}

function renderItemCards(slot, items, cur, colorId) {
  const row = h('div', { class: 'av-item-row' });
  for (const it of items) {
    const on = cur.id === it.id;
    const card = h('button', { class: 'av-opt' + (on ? ' on' : ''), dataset: { item: it.id, slot }, title: it.name || it.id });
    card.append(
      h('div', { class: 'av-opt-thumb', html: itemGlyph(it, on ? (cur.color || colorId) : null) }),
      h('span', { class: 'av-opt-name', text: it.name || it.id }),
    );
    if (on) card.append(h('span', { class: 'av-opt-on', text: 'Selected' }));
    row.append(card);
  }
  return row;
}

function renderSwatches(setName, colors, curColor) {
  const wrap = h('div', { class: 'av-colors' });
  for (const c of colors) {
    const on = c.id === curColor;
    const hex = colorHex(setName, c.id);
    const b = h('button', { class: 'av-color' + (on ? ' on' : ''), dataset: { set: setName, color: c.id }, title: c.name });
    b.append(
      h('span', { class: 'av-color-chip', style: { background: `linear-gradient(155deg, ${hex} 0%, ${hex} 55%, rgba(255,255,255,.28) 100%)` } }),
      h('span', { class: 'av-color-name', text: c.name }),
    );
    wrap.append(b);
  }
  return wrap;
}

function renderLook() {
  const wrap = $('#av-look');
  if (!wrap || !st.working) return;
  const av = validateAvatarConfig(st.working);
  const scrollTop = wrap.scrollTop;
  wrap.innerHTML = '';
  for (const cat of categoriesFor(av.model)) {
    const type = cat.type || (cat.slot === 'model' ? 'model' : 'items');
    const block = h('div', { class: 'av-block', dataset: { block: cat.id, type } });
    const head = h('div', { class: 'av-block-head' }, h('span', { text: cat.label || cat.id }));
    if (type === 'model') {
      head.append(h('span', { class: 'muted', text: cat.hint || 'Base character' }));
      block.append(head, renderModelCards(av));
      wrap.append(block);
      continue;
    }
    const slot = cat.slot || cat.id;
    const items = catalogItemsFor(slot, av.model);
    if (!items.length) continue;                       // never show empty categories
    const cur = av.slots[slot] || { id: items[0].id };
    const curItem = itemById(cur.id) || (items.find((i) => i.id === cur.id)) || items[0];
    const setName = cat.colors || (curItem && curItem.colors) || null;
    const colors = setName ? colorsFor(setName) : [];
    const hasColors = !!(curItem && curItem.colors && colors.length);
    if (hasColors) {
      const cname = (colors.find((c) => c.id === cur.color) || {}).name || curItem.defaultColor || '';
      head.append(h('span', { class: 'muted', text: `${curItem.name || ''}${cname ? ' · ' + cname : ''}` }));
    } else if (cat.hint) {
      head.append(h('span', { class: 'muted', text: cat.hint }));
    }
    block.append(head, renderItemCards(slot, items, cur, cur.color));
    if (hasColors) block.append(renderSwatches(setName, colors, cur.color));
    wrap.append(block);
  }
  wrap.scrollTop = scrollTop;
}

/** Re-run validateAvatarConfig on the working avatar (keeps voice/trick/roomPref, fills/falls back per catalog). */
function sanitizeWorking() {
  if (!st.working) return;
  const v = validateAvatarConfig(st.working);
  for (const k of Object.keys(st.working)) delete st.working[k];
  Object.assign(st.working, v);
}

function setSlot(slot, next) {
  if (!st.working.slots || typeof st.working.slots !== 'object') st.working.slots = {};
  st.working.slots[slot] = next;
}

function pickModel(id) {
  if (!st.working || !MODELS.some((m) => m.id === id)) return;
  if (st.working.model === id) return;
  pushHistory();
  st.working.model = id;
  // items not allowed for the new model fall back per catalog (e.g. Bald → Wavy bob for Nora)
  sanitizeWorking();
  applyChange();
  present('hair');
}

function pickItem(itemId) {
  if (!st.working) return;
  const it = itemById(itemId);
  if (!it || !it.slot || !itemAllows(itemId, st.working.model)) return;
  const cur = (st.working.slots && st.working.slots[it.slot]) || {};
  if (cur.id === itemId) return;
  pushHistory();
  const next = { id: itemId };
  if (it.colors && cur.color && colorsFor(it.colors).some((c) => c.id === cur.color)) next.color = cur.color;
  setSlot(it.slot, next);
  sanitizeWorking();
  applyChange();
  present(it.slot === 'hair' ? 'hair' : it.slot === 'glasses' ? 'face' : 'hair');
}

function pickColor(setName, colorId) {
  if (!st.working || !st.working.slots) return;
  const colors = colorsFor(setName);
  if (!colors.some((c) => c.id === colorId)) return;
  // find the slot whose current item accepts this colour set
  let slot = null;
  for (const [k, s] of Object.entries(st.working.slots)) {
    if (!s || !s.id) continue;
    const it = itemById(s.id);
    if (it && it.colors === setName) { slot = k; break; }
  }
  if (!slot) return;
  if (st.working.slots[slot].color === colorId) return;
  pushHistory();
  st.working.slots[slot].color = colorId;
  sanitizeWorking();
  applyChange();
  present(slot === 'hair' ? 'hair' : slot === 'glasses' ? 'face' : 'top');
}

function pushHistory() {
  if (!st.working) return;
  st.history.push(clone(st.working));
  if (st.history.length > 40) st.history.shift();
}

// ── open / close ─────────────────────────────────────────────────────────────
export async function openAvatarEditor(opts = {}) {
  initAvatarEditor();
  await loadAvatarData();
  const p = store.profile;
  if (!p) return;
  st.firstRun = !!opts.firstRun;
  st.working = validateAvatarConfig(clone(p.avatar));
  st.working.voice = normalizeVoice(st.working.voice, modelGender(st.working.model));
  st.working.trick = normalizeTrick(st.working.trick);
  st.working.roomPref = normalizeRoomPref(st.working.roomPref);
  st.saved = clone(st.working);
  st.history = [];
  st.opened = true;
  const save = $('#av-save'); if (save) save.textContent = st.firstRun ? 'Save & enter lobby' : 'Save';
  const savedMsg = $('#av-saved-msg'); if (savedMsg) savedMsg.classList.remove('show');
  renderAll();
  setAvatarTab(st.tab);
  mountBackdrop();
  applyLive(true);
  // load the real voice list in the background; re-render the cards when it arrives
  ensureVoicesLoaded().then(() => { if (st.opened) renderVoices(); }).catch(() => {});
}

export function closeAvatarEditor() {
  st.opened = false;
}

export function isAvatarDirty() {
  return !!(st.working && st.saved && !eq(st.working, st.saved));
}

export function getWorkingAvatar() { return st.working ? clone(st.working) : null; }

export function discardAvatar() {
  if (st.saved) st.working = clone(st.saved);
  st.history = [];
  renderAll();
  applyLive(true);
}

/** Save working avatar into the profile + disk. Returns true when saved. */
export async function saveAvatarEditor() {
  if (!st.working || !store.profile) return false;
  store.profile.avatar = validateAvatarConfig(clone(st.working));
  st.saved = clone(st.working);
  st.history = [];
  await saveProfile();
  updateDirty();
  log('avatar saved');
  return true;
}

async function doSave(enterLobby) {
  if (st.firstRun) {
    // first run always saves and enters the lobby
    store.profile.avatar = validateAvatarConfig(clone(st.working));
    st.saved = clone(st.working);
    st.history = [];
    await saveProfile();
    st.firstRun = false;
    const save = $('#av-save'); if (save) save.textContent = 'Save';
    emit('avatar-done', { firstRun: true });
    return;
  }
  if (!isAvatarDirty()) { flashSaved('Already saved'); return; }
  await saveAvatarEditor();
  flashSaved('Avatar saved');
  emit('avatar-saved');
}

function flashSaved(text) {
  const el = $('#av-saved-msg');
  if (!el) return;
  el.textContent = text;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 2200);
}

function mountBackdrop() {
  const fb = $('#av-fallback');
  if (!fb) return;
  if (!store.worldAvailable) {
    fb.innerHTML = wardrobeBackdropSVG() + `<div class="av-figure">${avatarSVG(legacyViewOf(st.working))}</div>`;
    fb.classList.remove('hidden');
  } else {
    fb.classList.add('hidden');
    fb.innerHTML = '';
  }
}

// ── changes ──────────────────────────────────────────────────────────────────
// Store presentation hooks (brief editie 2 §04): after a successful selection the standing avatar reacts in 3D
// (turn to the light, smooth the lapel, present the voice/trick…). Debounced 0.10 s so rapid clicking only
// presents the last selection; the world ignores it outside the wardrobe and manual drag keeps priority.
let _presentTimer = 0, _presentArgs = null;
function present(kind, detail) {
  _presentArgs = [kind, detail];
  clearTimeout(_presentTimer);
  _presentTimer = setTimeout(() => {
    const w = store.world;
    if (w && store.worldAvailable && typeof w.presentLook === 'function' && _presentArgs) {
      try { w.presentLook(_presentArgs[0], _presentArgs[1]); } catch (e) { /* optional */ }
    }
  }, 100);
}

function applyChange() {
  renderAll();
  applyLive();
  updateDirty();
}

function applyLive(force = false) {
  if (!st.working) return;
  if (force || !st.liveScheduled) {
    st.liveScheduled = true;
    requestAnimationFrame(() => {
      st.liveScheduled = false;
      const w = store.world;
      const cfg = validateAvatarConfig(clone(st.working));
      if (w && typeof w.updateWardrobeAvatar === 'function' && store.worldAvailable) {
        try {
          const p = w.updateWardrobeAvatar(cfg);
          if (p && typeof p.catch === 'function') p.catch((e) => log('updateWardrobeAvatar: ' + (e && e.message)));
          // close-up hair detail in the wardrobe if the world exposes it
          if (typeof w.setHairDetail === 'function') { try { w.setHairDetail('close'); } catch (e) { /* optional */ } }
          else if (typeof w.setWardrobeHairDetail === 'function') { try { w.setWardrobeHairDetail('close'); } catch (e) { /* optional */ } }
        } catch (e) { log('updateWardrobeAvatar: ' + e.message); }
      } else if (!store.worldAvailable) {
        const fig = $('#av-fallback .av-figure');
        if (fig) fig.innerHTML = avatarSVG(legacyViewOf(cfg));
      }
    });
  }
}

function doReset() {
  if (!st.saved || !st.working) return;
  pushHistory();
  st.working = clone(st.saved);
  applyChange();
}

function doUndo() {
  if (!st.history.length) return;
  st.working = st.history.pop();
  renderAll();
  applyLive();
  updateDirty();
}

// ── rendering ────────────────────────────────────────────────────────────────
function updateDirty() {
  const dirty = isAvatarDirty();
  const el = $('#av-unsaved');
  if (el) el.classList.toggle('show', dirty);
  const undo = $('#av-undo');
  if (undo) undo.disabled = st.history.length === 0;
  const save = $('#av-save');
  if (save) save.disabled = !dirty && !st.firstRun;
}

function renderAll() {
  renderLook();
  if (st.tab === 'voices') renderVoices();
  else if (st.tab === 'tricks') renderTricks();
  else if (st.tab === 'rooms') renderRooms();
  updateDirty();
}

// ── debug/helpful exports for the harness ────────────────────────────────────
export function getAvatarEditorDebug() {
  if (!st.working) return null;
  const av = validateAvatarConfig(st.working);
  return { working: av, dirty: isAvatarDirty(), summary: lookSummary(av), categories: categoriesFor(av.model).map((c) => c.id), tab: st.tab };
}
