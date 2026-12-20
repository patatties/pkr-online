// PKR — voice + fidelity helpers: dealer/player voice triggers (feature-detected against PKRAudio),
// voice identity for hero + bots, emote → voice-line map, trick/room definitions for the avatar editor.
import { store, log, normalizeVoice } from '../store.js';
import { modelGender } from './lookCatalog.js';

export const VOICE_IDS = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8'];

// static fallback labels (used when audio.listVoices() is not available yet)
const FALLBACK_LABEL = {
  m1: 'Tenor', m2: 'Baritone', m3: 'Bass', m4: 'Gravel', m5: 'Velvet', m6: 'Bright', m7: 'Warm', m8: 'Dry',
  f1: 'Husky', f2: 'Clear', f3: 'Bright', f4: 'Warm', f5: 'Cool', f6: 'Soft', f7: 'Alto', f8: 'Lively',
};

export const EMOTE_VOICE = {
  goodhand: 'nice_hand', badluck: 'unlucky', thanks: 'greet', party: 'win_big', shipit: 'win_big', laugh: 'win',
};

export const TRICK_DEFS = [
  { id: 'shuffle', name: 'Shuffle', desc: 'Riffle a stack of chips between both hands' },
  { id: 'roll', name: 'Roll', desc: 'Roll a single chip across the knuckles' },
  { id: 'flick', name: 'Flick', desc: 'Flick a chip off the thumb' },
];

export const ROOM_DEFS = [
  { id: 'auto', name: 'Auto', desc: 'Match the room to the table' },
  { id: 'apartment', name: 'Apartment', desc: 'Cosy home game — low stakes' },
  { id: 'lounge', name: 'Lounge', desc: 'Members lounge with a bar' },
  { id: 'casino', name: 'Casino', desc: 'Big room, big lights, high stakes' },
];

function audioObj() { return store.audio || null; }

/** True when the audio module exposes the voice API (older audio.js: false → all calls become no-ops). */
export function voicesAvailable() {
  const a = audioObj();
  return !!(a && (typeof a.dealerVoice === 'function' || typeof a.playerVoice === 'function'));
}

export async function ensureVoicesLoaded() {
  const a = audioObj();
  if (!a || typeof a.loadVoices !== 'function') return false;
  try { await a.loadVoices(); return true; } catch (e) { log('loadVoices: ' + (e && e.message)); return false; }
}

/** 16 voice cards (m1..m8, f1..f8) with label + gender from voices.json, static fallback otherwise. */
export function listVoiceDefs() {
  const a = audioObj();
  let list = null;
  if (a && typeof a.listVoices === 'function') {
    try { list = a.listVoices(); } catch (e) { list = null; }
  }
  const byId = new Map();
  if (Array.isArray(list)) {
    for (const v of list) {
      if (v && VOICE_IDS.includes(v.id)) byId.set(v.id, { id: v.id, label: String(v.label || FALLBACK_LABEL[v.id]), gender: v.gender === 'f' ? 'f' : 'm', real: true });
    }
  }
  return VOICE_IDS.map((id) => byId.get(id) || { id, label: FALLBACK_LABEL[id], gender: id[0] === 'f' ? 'f' : 'm', real: false });
}

export function voiceGender(id) { return String(id || 'm1')[0] === 'f' ? 'f' : 'm'; }

export function heroVoice() {
  const av = (store.profile && store.profile.avatar) || {};
  return normalizeVoice(av.voice, modelGender(av.model));
}

/** Deterministic bot voice from the persona's avatar model/gender + seat index (f1..f8 / m1..m8). */
export function botVoiceFor(seatIndex, persona) {
  const av = (persona && persona.avatar) || {};
  const g = av.model ? modelGender(av.model) : (av.gender === 'f' ? 'f' : 'm');
  const idx = Number(seatIndex) || 1;
  return g + (1 + ((idx * 3 + (g === 'f' ? 1 : 0)) % 8));
}

// ── feature-detected audio calls (never throw) ──────────────────────────────
export function dealerVoice(line, opts) {
  const a = audioObj();
  if (!a || typeof a.dealerVoice !== 'function' || !line) return false;
  try { a.dealerVoice(String(line), opts || undefined); return true; } catch (e) { log('dealerVoice(' + line + '): ' + ((e && e.message) || e)); }
  return false;
}

export function playerVoice(voiceId, base) {
  const a = audioObj();
  if (!a || typeof a.playerVoice !== 'function' || !base) return false;
  try { a.playerVoice(normalizeVoice(voiceId, 'm'), String(base)); return true; } catch (e) { log('playerVoice(' + voiceId + ',' + base + '): ' + ((e && e.message) || e)); }
  return false;
}

/** Preview a voice (greet line). Uses audio.previewVoice when present, else playerVoice(id, 'greet'). */
export function previewVoice(id) {
  const a = audioObj();
  if (!a) return false;
  try {
    if (typeof a.previewVoice === 'function') { a.previewVoice(id); return true; }
    if (typeof a.playerVoice === 'function') { a.playerVoice(id, 'greet'); return true; }
  } catch (e) { log('previewVoice: ' + ((e && e.message) || e)); }
  return false;
}

export function stopVoices() {
  const a = audioObj();
  if (a && typeof a.stopVoices === 'function') {
    try { a.stopVoices(); } catch (e) { /* ignore */ }
  }
}

/** Voice triggers recorded by the audio module (for the fidelity harness). */
export function voiceLog() {
  const a = audioObj();
  if (!a) return { count: 0, lines: [], source: 'none' };
  const lg = a.voiceLog;
  if (Array.isArray(lg)) return { count: lg.length, lines: lg.slice(-60), source: 'voiceLog' };
  if (Array.isArray(a.lastVoice)) return { count: a.lastVoice.length, lines: a.lastVoice.slice(-60), source: 'lastVoice' };
  if (a.lastVoice) return { count: 1, lines: [a.lastVoice], source: 'lastVoice' };
  return { count: 0, lines: [], source: 'none' };
}
