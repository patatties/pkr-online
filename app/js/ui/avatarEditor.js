// PKR — AVATAR editor (wardrobe UI): categories, items with prices, colour swatches, Buy / owned,
// Reset / Undo / Save, unsaved-change tracking. Drives world.showWardrobe / updateWardrobeAvatar.
import { store, saveProfile, emit, getBankroll, addBankroll, log, normalizeVoice, normalizeTrick, normalizeRoomPref } from '../store.js';
import { $, $$, h, esc, fmtMoney2, toast, openModal, confirmDialog } from './widgets.js';
import {
  loadAvatarData, avatarDataSync, paletteOf, getPath, setPath, avatarSVG, wardrobeBackdropSVG,
} from './avatarArt.js';
import { listVoiceDefs, previewVoice, ensureVoicesLoaded, voicesAvailable, TRICK_DEFS, ROOM_DEFS } from './voice.js';

const st = {
  bound: false,
  firstRun: false,
  working: null,
  saved: null,
  history: [],
  catId: null,
  tab: 'look',
  liveScheduled: false,
  opened: false,
};

function clone(o) { return JSON.parse(JSON.stringify(o)); }
function eq(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

// ── tiny item glyphs (48×48) ─────────────────────────────────────────────────
function glyph(cat, item, cfg, pal) {
  const skin = pal.skin[cfg.skin] || '#d9a37d';
  const hair = pal.hair[cfg.hairColor] || '#3a2a1c';
  const shirt = pal.clothes[cfg.shirt.color] || '#2f6fb0';
  const pants = pal.pants[cfg.pants.color] || '#2a3340';
  const shoes = pal.shoes[cfg.shoes.color] || '#2a2622';
  const eye = pal.eye[cfg.eyeColor] || '#3d6b8f';
  const v = item.value;
  let inner = '';
  switch (cat) {
    case 'face': {
      const rx = v === 1 ? 12 : v === 2 ? 13 : v === 3 ? 10 : 11;
      const ry = v === 1 ? 12 : v === 2 ? 11 : v === 3 ? 13.5 : 12.5;
      inner = `<ellipse cx="24" cy="22" rx="${rx}" ry="${ry}" fill="${skin}"/><ellipse cx="19.5" cy="21" rx="1.8" ry="1.4" fill="#fff"/><ellipse cx="28.5" cy="21" rx="1.8" ry="1.4" fill="#fff"/><circle cx="19.5" cy="21" r=".9" fill="${eye}"/><circle cx="28.5" cy="21" r=".9" fill="${eye}"/><path d="M20 28 Q24 31 28 28" fill="none" stroke="#6d2e2a" stroke-width="1.4" stroke-linecap="round"/>`;
      break;
    }
    case 'hairStyle': {
      const caps = [
        '',
        `<path d="M12 22 Q13 10 24 10 Q35 10 36 22 Q31 15 24 15 Q17 15 12 22 Z" fill="${hair}"/>`,
        `<path d="M12 22 Q12 9 24 9 Q36 9 36 22 Q33 15 26 13 Q19 11 15 17 Z" fill="${hair}"/>`,
        `<path d="M12 21 L14 10 L18 15 L21 7 L24 14 L27 6 L30 14 L33 9 L36 21 Q31 15 24 15 Q17 15 12 21 Z" fill="${hair}"/>`,
        `<path d="M11 22 Q10 9 24 9 Q38 9 37 22 L39 40 Q34 38 34 26 Q34 16 24 15 Q14 16 14 26 Q14 38 9 40 Z" fill="${hair}"/>`,
        `<path d="M12 21 Q13 9 24 9 Q35 9 36 21 Q31 15 24 15 Q17 15 12 21 Z" fill="${hair}"/><circle cx="24" cy="6" r="4.2" fill="${hair}"/>`,
        `<g fill="${hair}"><circle cx="17" cy="12" r="6"/><circle cx="24" cy="9" r="6.5"/><circle cx="31" cy="12" r="6"/><circle cx="12" cy="19" r="4.5"/><circle cx="36" cy="19" r="4.5"/></g>`,
        `<path d="M19 14 L21 5 L24 11 L26 5 L29 14 Z" fill="${hair}"/><rect x="18" y="13" width="12" height="4" fill="${hair}"/>`,
      ];
      inner = `<ellipse cx="24" cy="24" rx="10.5" ry="12" fill="${skin}"/>${caps[v] || ''}`;
      break;
    }
    case 'facialHair': {
      const beards = [
        '',
        `<ellipse cx="24" cy="29" rx="8" ry="6" fill="${hair}" opacity=".28"/>`,
        `<path d="M18 27 Q24 23 30 27 Q24 30 18 27 Z" fill="${hair}"/>`,
        `<path d="M20 28 L24 26 L28 28 L27 34 Q24 37 21 34 Z" fill="${hair}"/>`,
        `<path d="M14 24 Q15 36 24 36 Q33 36 34 24 Q30 30 24 30 Q18 30 14 24 Z" fill="${hair}"/>`,
      ];
      inner = `<ellipse cx="24" cy="22" rx="11" ry="12" fill="${skin}"/><ellipse cx="19.5" cy="20" rx="1.7" ry="1.2" fill="#fff"/><ellipse cx="28.5" cy="20" rx="1.7" ry="1.2" fill="#fff"/><circle cx="19.5" cy="20" r=".8" fill="${eye}"/><circle cx="28.5" cy="20" r=".8" fill="${eye}"/>${beards[v] || ''}`;
      break;
    }
    case 'glasses': {
      const gs = [
        '',
        `<g fill="none" stroke="#1d2226" stroke-width="1.8"><circle cx="19" cy="23" r="5"/><circle cx="29" cy="23" r="5"/><path d="M24 23 Q24 21 24 23"/><path d="M14 22 L11 21"/><path d="M34 22 L37 21"/></g>`,
        `<g fill="#10161a"><rect x="13" y="18.5" width="10" height="8" rx="3"/><rect x="25" y="18.5" width="10" height="8" rx="3"/><path d="M23 22 H25" stroke="#10161a" stroke-width="1.6"/></g>`,
      ];
      inner = `<ellipse cx="24" cy="22" rx="11" ry="12" fill="${skin}"/>${gs[v] || ''}`;
      break;
    }
    case 'hat': {
      const hats = [
        '',
        `<path d="M12 22 Q13 8 24 8 Q35 8 36 22 Z" fill="#2a6fb0"/><path d="M36 20 Q45 21 46 25 Q37 26 33 23 Z" fill="#1f558a"/>`,
        `<path d="M12 24 Q12 8 24 8 Q36 8 36 24 Z" fill="#b23b3b"/><rect x="11.5" y="20" width="25" height="5" rx="2.5" fill="#8f2c2c"/><circle cx="24" cy="7" r="3.2" fill="#d5d5d5"/>`,
        `<ellipse cx="24" cy="22" rx="21" ry="4.6" fill="#7a5a34"/><path d="M16 22 Q15 7 24 7 Q33 7 32 22 Z" fill="#8a683c"/><path d="M15 19 Q24 16 33 19 L32.5 22 Q24 19 15.5 22 Z" fill="#3a2a18"/>`,
        `<ellipse cx="24" cy="20" rx="17" ry="3" fill="#15181c"/><rect x="15" y="3" width="18" height="17" rx="2" fill="#1c2026"/><rect x="15" y="15" width="18" height="3.6" fill="#b23b3b"/>`,
      ];
      inner = `<ellipse cx="24" cy="26" rx="10" ry="11" fill="${skin}"/>${hats[v] || ''}`;
      break;
    }
    case 'shirtStyle': {
      const sleeve = [``, `<path d="M13 20 L8 30 L12 32 L16 24 Z" fill="${shirt}"/><path d="M35 20 L40 30 L36 32 L32 24 Z" fill="${shirt}"/>`, `<path d="M13 20 L8 36 L12 37 L16 25 Z" fill="${shirt}"/><path d="M35 20 L40 36 L36 37 L32 25 Z" fill="${shirt}"/>`, `<path d="M13 20 L8 36 L12 37 L16 25 Z" fill="${shirt}"/><path d="M35 20 L40 36 L36 37 L32 25 Z" fill="${shirt}"/><path d="M17 18 Q24 23 31 18" fill="none" stroke="${shirt}" stroke-width="3.4"/>`, `<path d="M13 20 L8 36 L12 37 L16 25 Z" fill="${shirt}"/><path d="M35 20 L40 36 L36 37 L32 25 Z" fill="${shirt}"/><path d="M24 24 V42" stroke="rgba(0,0,0,.35)" stroke-width="1.6"/>`, ``][v] || '';
      const body = v === 5
        ? `<path d="M15 19 L24 36 L33 19 L30 17 L24 28 L18 17 Z" fill="${shirt}"/>`
        : `<path d="M15 18 Q24 13 33 18 L35 42 H13 Z" fill="${shirt}"/>`;
      inner = `${sleeve}${body}${v === 1 ? `<path d="M21 17 L24 23 L27 17 Z" fill="rgba(0,0,0,.3)"/>` : ''}`;
      break;
    }
    case 'pantsStyle': {
      if (v === 3) inner = `<path d="M15 12 H33 L36 42 H12 Z" fill="${pants}"/>`;
      else if (v === 2) inner = `<rect x="15" y="12" width="18" height="14" rx="2" fill="${pants}"/><rect x="16.5" y="26" width="6" height="14" rx="2" fill="${skin}"/><rect x="25.5" y="26" width="6" height="14" rx="2" fill="${skin}"/>`;
      else inner = `<path d="M15 12 H33 L34 42 H26 L24 22 L22 42 H14 Z" fill="${pants}"/>`;
      break;
    }
    case 'shoesStyle': {
      if (v === 1) inner = `<rect x="14" y="12" width="9" height="28" rx="3" fill="${shoes}"/><rect x="25" y="12" width="9" height="28" rx="3" fill="${shoes}"/><rect x="13" y="35" width="11" height="5" rx="2" fill="rgba(0,0,0,.4)"/><rect x="24" y="35" width="11" height="5" rx="2" fill="rgba(0,0,0,.4)"/>`;
      else if (v === 2) inner = `<path d="M12 30 Q11 24 18 24 L22 30 L22 36 H13 Z" fill="${shoes}"/><path d="M36 30 Q37 24 30 24 L26 30 L26 36 H35 Z" fill="${shoes}"/><path d="M14 29 H20 M28 29 H34" stroke="rgba(255,255,255,.4)" stroke-width="1.6"/>`;
      else inner = `<path d="M12 24 H22 V32 Q22 37 16 37 H13 Q11 37 11 34 Z" fill="${shoes}"/><path d="M36 24 H26 V32 Q26 37 32 37 H35 Q37 37 37 34 Z" fill="${shoes}"/><path d="M12 34 H22 M26 34 H36" stroke="rgba(0,0,0,.45)" stroke-width="2.4"/>`;
      break;
    }
    case 'accessory': {
      if (v === 1) inner = `<path d="M15 14 Q24 32 33 14" fill="none" stroke="#e6bb5c" stroke-width="3" stroke-linecap="round"/><circle cx="24" cy="28" r="3.4" fill="#e6bb5c"/>`;
      else if (v === 2) inner = `<circle cx="24" cy="24" r="10" fill="none" stroke="#c9a24a" stroke-width="4"/><circle cx="24" cy="24" r="6" fill="#0e1a20" stroke="#e6bb5c" stroke-width="1.6"/><path d="M24 20 V24 L27 26" stroke="#e6bb5c" stroke-width="1.4" fill="none"/>`;
      else inner = `<circle cx="24" cy="24" r="14" fill="none" stroke="rgba(255,255,255,.18)" stroke-width="2" stroke-dasharray="3 3"/><path d="M18 24 H30" stroke="rgba(255,255,255,.3)" stroke-width="2"/>`;
      break;
    }
    default: inner = `<circle cx="24" cy="24" r="12" fill="${skin}"/>`;
  }
  return `<svg viewBox="0 0 48 48" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">${inner}</svg>`;
}

// ── init / bind ──────────────────────────────────────────────────────────────
export function initAvatarEditor() {
  if (st.bound) return;
  st.bound = true;
  const gender = $('#av-gender');
  if (gender) gender.addEventListener('click', (e) => {
    const b = e.target.closest('[data-gender]');
    if (!b || !st.working) return;
    if (st.working.gender === b.dataset.gender) return;
    pushHistory();
    st.working.gender = b.dataset.gender;
    applyChange();
  });
  const cats = $('#av-cats');
  if (cats) cats.addEventListener('click', (e) => {
    const b = e.target.closest('.av-cat');
    if (!b) return;
    st.catId = b.dataset.cat;
    renderCats(); renderItems();
  });
  const items = $('#av-items');
  if (items) items.addEventListener('click', (e) => {
    const sw = e.target.closest('.av-swatch');
    if (sw) { pickSwatch(Number(sw.dataset.i)); return; }
    const it = e.target.closest('.av-item');
    if (it) pickItem(it.dataset.id);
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
  if (t === 'voices') renderVoices();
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
  const cur = normalizeVoice(st.working.voice, st.working.gender);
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
  const nid = normalizeVoice(id, st.working.gender);
  if (st.working.voice === nid) return;
  pushHistory();
  st.working.voice = nid;
  applyChange();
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
}

function pickRoom(id) {
  if (!st.working) return;
  const nid = normalizeRoomPref(id);
  if (st.working.roomPref === nid) return;
  pushHistory();
  st.working.roomPref = nid;
  applyChange();
}

function currentCat() {
  const d = avatarDataSync();
  return d.categories.find((c) => c.id === st.catId) || d.categories[0];
}

function pushHistory() {
  if (!st.working) return;
  st.history.push(clone(st.working));
  if (st.history.length > 40) st.history.shift();
}

function isOwned(item) {
  if (!item) return true;
  if (!item.price || item.price <= 0) return true;
  const p = store.profile;
  if (!p) return true;
  if (item.id && (p.owned || []).includes(item.id)) return true;
  // legacy/saved configs: an equipped item counts as owned
  return false;
}

// ── open / close ─────────────────────────────────────────────────────────────
export async function openAvatarEditor(opts = {}) {
  initAvatarEditor();
  await loadAvatarData();
  const p = store.profile;
  if (!p) return;
  st.firstRun = !!opts.firstRun;
  st.working = clone(p.avatar);
  // migrate: older saved profiles may lack voice / trick / roomPref
  st.working.voice = normalizeVoice(st.working.voice, st.working.gender);
  st.working.trick = normalizeTrick(st.working.trick);
  st.working.roomPref = normalizeRoomPref(st.working.roomPref);
  st.saved = clone(p.avatar);
  st.saved.voice = st.working.voice; st.saved.trick = st.working.trick; st.saved.roomPref = st.working.roomPref;
  st.history = [];
  const d = avatarDataSync();
  if (!st.catId || !d.categories.some((c) => c.id === st.catId)) {
    st.catId = (d.categories.find((c) => c.id === 'hairStyle') || d.categories[0]).id;
  }
  st.opened = true;
  const save = $('#av-save'); if (save) save.textContent = st.firstRun ? 'Save & enter lobby' : 'Save';
  const savedMsg = $('#av-saved-msg'); if (savedMsg) savedMsg.classList.remove('show');
  renderAll();
  setAvatarTab(st.tab);
  mountBackdrop();
  updateWallet();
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
}

/** Save working avatar into the profile + disk. Returns true when saved. */
export async function saveAvatarEditor() {
  if (!st.working || !store.profile) return false;
  store.profile.avatar = clone(st.working);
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
    store.profile.avatar = clone(st.working);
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
    fb.innerHTML = wardrobeBackdropSVG() + `<div class="av-figure">${avatarSVG(st.working)}</div>`;
    fb.classList.remove('hidden');
  } else {
    fb.classList.add('hidden');
    fb.innerHTML = '';
  }
}

function updateWallet() {
  const el = $('#av-bankroll');
  if (el) el.textContent = fmtMoney2(getBankroll());
}

// ── changes ──────────────────────────────────────────────────────────────────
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
      if (w && typeof w.updateWardrobeAvatar === 'function' && store.worldAvailable) {
        try { w.updateWardrobeAvatar(clone(st.working)); } catch (e) { log('updateWardrobeAvatar: ' + e.message); }
      } else if (!store.worldAvailable) {
        const fig = $('#av-fallback .av-figure');
        if (fig) fig.innerHTML = avatarSVG(st.working);
      }
    });
  }
}

function pickSwatch(index) {
  const cat = currentCat();
  if (!cat || cat.type !== 'swatch' || !st.working) return;
  if (getPath(st.working, cat.field) === index) return;
  pushHistory();
  setPath(st.working, cat.field, index);
  applyChange();
}

function pickItem(id) {
  const cat = currentCat();
  if (!cat || cat.type !== 'options' || !st.working) return;
  const item = (cat.items || []).find((i) => i.id === id);
  if (!item) return;
  if (!isOwned(item)) {
    buyItem(cat, item);
    return;
  }
  if (getPath(st.working, cat.field) === item.value) return;
  pushHistory();
  setPath(st.working, cat.field, item.value);
  applyChange();
}

async function buyItem(cat, item) {
  const price = Number(item.price) || 0;
  const bank = getBankroll();
  if (bank < price) {
    toast(`Not enough chips for ${item.name} (${fmtMoney2(price)}).`, 'err');
    return;
  }
  const ok = await confirmDialog({
    title: 'Buy item',
    text: `Buy <b>${esc(item.name)}</b> for <b>${fmtMoney2(price)}</b>?<br><span class="muted">Your bankroll: ${fmtMoney2(bank)} → ${fmtMoney2(bank - price)}</span>`,
    okLabel: 'Buy',
    cancelLabel: 'Cancel',
  });
  if (!ok) return;
  if (getBankroll() < price) { toast('Not enough chips.', 'err'); return; }
  addBankroll(-price);
  if (!store.profile.owned) store.profile.owned = [];
  if (!store.profile.owned.includes(item.id)) store.profile.owned.push(item.id);
  await saveProfile();
  pushHistory();
  setPath(st.working, cat.field, item.value);
  updateWallet();
  toast(`Purchased ${item.name}`, 'ok');
  applyChange();
  emit('bankroll', getBankroll());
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
  const g = $('#av-gender');
  if (g && st.working) $$('.seg', g).forEach((b) => b.classList.toggle('on', b.dataset.gender === st.working.gender));
  renderCats();
  renderItems();
  if (st.tab === 'voices') renderVoices();
  else if (st.tab === 'tricks') renderTricks();
  else if (st.tab === 'rooms') renderRooms();
  updateDirty();
}

function renderCats() {
  const wrap = $('#av-cats');
  if (!wrap) return;
  const d = avatarDataSync();
  wrap.innerHTML = '';
  for (const c of d.categories) {
    wrap.append(h('button', { class: 'av-cat' + (c.id === st.catId ? ' on' : ''), dataset: { cat: c.id }, text: c.label }));
  }
}

function renderItems() {
  const wrap = $('#av-items');
  if (!wrap || !st.working) return;
  const cat = currentCat();
  const title = $('#av-cat-title'); if (title) title.textContent = cat.label;
  wrap.innerHTML = '';
  if (cat.type === 'swatch') {
    const hint = $('#av-cat-hint'); if (hint) hint.textContent = 'Colours are always free';
    const colors = paletteOf(cat.palette);
    const row = h('div', { class: 'av-swatch-row' });
    const cur = getPath(st.working, cat.field);
    colors.forEach((col, i) => {
      const b = h('button', { class: 'av-swatch' + (cur === i ? ' on' : ''), dataset: { i }, title: col, style: { background: col } });
      row.append(b);
    });
    wrap.append(row);
    return;
  }
  const hint = $('#av-cat-hint'); if (hint) hint.textContent = 'Unlock items with your bankroll';
  const d = avatarDataSync();
  const pal = d.palette;
  const curVal = getPath(st.working, cat.field);
  for (const item of cat.items || []) {
    const owned = isOwned(item);
    const eqp = curVal === item.value;
    const el = h('button', {
      class: 'av-item' + (eqp ? ' eq' : '') + (!owned ? ' locked' : ''),
      dataset: { id: item.id },
      title: owned ? item.name : `Buy ${item.name} — ${fmtMoney2(item.price)}`,
    });
    el.append(
      h('div', { class: 'thumb', html: glyph(cat.id, item, st.working, pal) }),
      h('div', { class: 'nm', text: item.name }),
    );
    if (!owned) el.append(h('div', { class: 'buy', text: 'Buy ' + fmtMoney2(item.price) }));
    else if (item.price > 0) el.append(h('div', { class: 'owned', text: 'Owned' }));
    else el.append(h('div', { class: 'tag', text: eqp ? 'Equipped' : 'Free' }));
    wrap.append(el);
  }
}
