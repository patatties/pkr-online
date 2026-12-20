// PKR — UI state store, persistence helpers & tiny event bus.
// Durable state lives in Documents\My Games\PKR via window.pkrAPI (never localStorage).
import { validateAvatarConfig, defaultAvatarConfig, modelGender } from './ui/lookCatalog.js';

export const DEFAULT_SETTINGS = {
  windowMode: 'windowed',
  resolution: [1600, 900],
  quality: 'high',
  dynamicCamera: false,
  fourColorDeck: false,
  showOdds: true,
  volume: { master: 0.7, sfx: 0.8, music: 0.5 },
  tableSpeed: 'normal',
  tutorialHints: true,
  deferUpdates: false,
};

export const DEFAULT_STATS = {
  handsPlayed: 0, handsWon: 0, showdownsWon: 0, biggestPot: 0, bestHand: '',
  sngPlayed: 0, sngWon: 0, mttPlayed: 0, mttWon: 0, mttBest: 0,
};

export const START_BANKROLL = 10000;

export function makeDefaultAvatar() {
  // AvatarConfig v2 (design.md §16.1) incl. voice / trick / roomPref
  const av = defaultAvatarConfig();
  av.voice = normalizeVoice(av.voice, modelGender(av.model));
  av.trick = normalizeTrick(av.trick);
  av.roomPref = normalizeRoomPref(av.roomPref);
  return av;
}

/** 'f' | 'm' for an avatar config (model drives the gender). */
export function avatarGender(av) {
  return modelGender(av && av.model);
}

/** Normalise any avatar config (old numeric look, flat v1-ish look, v2 or bot persona) into a valid AvatarConfig v2. */
export function normalizeAvatar(raw) {
  const av = validateAvatarConfig(raw && typeof raw === 'object' ? raw : {});
  av.voice = normalizeVoice(av.voice, modelGender(av.model));
  av.trick = normalizeTrick(av.trick);
  av.roomPref = normalizeRoomPref(av.roomPref);
  return av;
}

/** Voice ids m1..m8 / f1..f8 (defaults by gender when a profile has none yet). */
export function defaultVoiceFor(gender) { return gender === 'f' ? 'f1' : 'm1'; }
export function normalizeVoice(id, gender) {
  const s = String(id || '');
  if (/^[mf][1-8]$/.test(s)) return s;
  return defaultVoiceFor(gender);
}
export const AVATAR_TRICKS = ['shuffle', 'roll', 'flick'];
export const AVATAR_ROOMS = ['auto', 'apartment', 'lounge', 'casino'];
export function normalizeTrick(t) { return AVATAR_TRICKS.includes(String(t)) ? String(t) : 'shuffle'; }
export function normalizeRoomPref(r) { return AVATAR_ROOMS.includes(String(r)) ? String(r) : 'auto'; }

export const store = {
  info: null,
  settings: null,
  profile: null,
  hasProfile: false,
  hands: [],
  /** @type {any} */ world: null,
  worldAvailable: false,
  worldError: null,
  /** @type {any} */ audio: null,
  audioAvailable: false,
  engine: { table: false, bot: false, botData: false, tournament: false, evaluator: false, variants: false, botDataMod: null },
  sng: null,
  mtt: null,
  lobbyData: null,
  /** active table session (tableSession.js) or null */
  session: null,
  screen: 'boot',
  lobbyTab: 'cash',
  lastError: null,
};

// ── Event bus (window CustomEvents: 'pkr:<type>') ─────────────────────────────
export function emit(type, detail) {
  try { window.dispatchEvent(new CustomEvent('pkr:' + type, { detail })); } catch (_) { /* noop */ }
}
export function on(type, fn) {
  const h = (e) => fn(e.detail);
  window.addEventListener('pkr:' + type, h);
  return () => window.removeEventListener('pkr:' + type, h);
}

// ── Normalisation ────────────────────────────────────────────────────────────
export function normalizeSettings(raw) {
  const s = { ...DEFAULT_SETTINGS, ...(raw && typeof raw === 'object' ? raw : {}) };
  if (!['windowed', 'borderless', 'fullscreen'].includes(s.windowMode)) s.windowMode = 'windowed';
  if (!Array.isArray(s.resolution) || s.resolution.length !== 2) s.resolution = [1600, 900];
  if (!['low', 'medium', 'high'].includes(s.quality)) s.quality = 'high';
  if (!['normal', 'fast'].includes(s.tableSpeed)) s.tableSpeed = 'normal';
  const vol = { ...DEFAULT_SETTINGS.volume, ...(raw && raw.volume ? raw.volume : {}) };
  for (const k of ['master', 'sfx', 'music']) {
    const v = Number(vol[k]);
    vol[k] = Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : DEFAULT_SETTINGS.volume[k];
  }
  s.volume = vol;
  for (const k of ['dynamicCamera', 'fourColorDeck', 'showOdds', 'tutorialHints', 'deferUpdates']) s[k] = !!s[k];
  return s;
}

export function normalizeProfile(raw) {
  const p = raw && typeof raw === 'object' ? raw : {};
  // avatar: validateAvatarConfig migration (old numeric look → AvatarConfig v2) + voice/trick/roomPref
  const avatar = normalizeAvatar(p.avatar);
  return {
    name: String(p.name || 'Player').slice(0, 16),
    flag: String(p.flag || 'gb'),
    avatar,
    owned: Array.isArray(p.owned) ? p.owned.slice() : [],
    bankroll: Number.isFinite(Number(p.bankroll)) ? Number(p.bankroll) : START_BANKROLL,
    points: Number.isFinite(Number(p.points)) ? Number(p.points) : 0,
    stats: { ...DEFAULT_STATS, ...(p.stats || {}) },
    createdAt: p.createdAt || new Date().toISOString(),
  };
}

export function createProfile(name, flag, avatar) {
  const p = normalizeProfile({ name, flag, avatar: avatar || makeDefaultAvatar() });
  p.owned = [];
  p.bankroll = START_BANKROLL;
  p.points = 0;
  p.stats = { ...DEFAULT_STATS };
  p.createdAt = new Date().toISOString();
  return p;
}

// ── Load / save ──────────────────────────────────────────────────────────────
function parseJSON(text) {
  if (!text) return null;
  try { return JSON.parse(text); } catch (_) { return null; }
}

export async function loadState() {
  const api = window.pkrAPI;
  store.info = await api.info();

  const settingsRaw = parseJSON(await api.read('config/settings.json'));
  store.settings = normalizeSettings(settingsRaw);

  const profileRaw = parseJSON(await api.read('saves/profile.json'));
  if (profileRaw && typeof profileRaw === 'object' && profileRaw.name) {
    store.profile = normalizeProfile(profileRaw);
    store.hasProfile = true;
  } else {
    store.profile = null;
    store.hasProfile = false;
  }

  const hh = await api.read('saves/handhistory.jsonl');
  store.hands = [];
  if (hh) {
    for (const line of hh.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try { store.hands.push(JSON.parse(line)); } catch (_) { /* skip bad line */ }
    }
  }
  return store;
}

export async function saveProfile() {
  if (!store.profile) return false;
  const ok = await window.pkrAPI.write('saves/profile.json', JSON.stringify(store.profile, null, 2));
  emit('profile', store.profile);
  return ok;
}

export async function saveSettings() {
  const ok = await window.pkrAPI.write('config/settings.json', JSON.stringify(store.settings, null, 2));
  emit('settings', store.settings);
  return ok;
}

export async function appendHand(entry) {
  store.hands.push(entry);
  if (store.hands.length > 500) store.hands.splice(0, store.hands.length - 500);
  await window.pkrAPI.append('saves/handhistory.jsonl', JSON.stringify(entry) + '\n');
  emit('hands', store.hands);
}

export function log(msg) {
  try { window.pkrAPI.log(msg); } catch (_) { /* noop */ }
}

// ── Bankroll helpers ─────────────────────────────────────────────────────────
export function getBankroll() {
  return store.profile ? Number(store.profile.bankroll) || 0 : 0;
}

export function addBankroll(delta) {
  if (!store.profile) return 0;
  const before = Number(store.profile.bankroll) || 0;
  let next = Math.round((before + Number(delta) || 0) * 100) / 100;
  if (next < 0) next = 0;
  store.profile.bankroll = next;
  emit('bankroll', next);
  return next - before;
}

export function addPoints(delta) {
  if (!store.profile) return 0;
  store.profile.points = Math.max(0, Math.round((Number(store.profile.points) || 0) + (Number(delta) || 0)));
  emit('points', store.profile.points);
  return store.profile.points;
}
