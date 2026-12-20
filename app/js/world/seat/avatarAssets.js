// PKR world — shared seat-avatar asset layer (one hair library + two model templates per app).
// Wraps the external avatar package modules (SeatAvatar.mjs / Hair.mjs) which resolve their files
// next to themselves (app/js/world/seat/assets/...).  Loaded once; never disposed while the app runs.
import { loadSeatModel } from './SeatAvatar.mjs';
import { loadHairLibrary } from './Hair.mjs';

const state = { promise: null, ready: false, error: null, templates: {}, hairLibrary: null, stats: null };

export async function loadAvatarAssets() {
  if (state.promise) return state.promise;
  state.promise = (async () => {
    try {
      const [bm04, fp02, hairLibrary] = await Promise.all([loadSeatModel('bm04'), loadSeatModel('fp02'), loadHairLibrary()]);
      state.templates = { bm04, fp02 };
      state.hairLibrary = hairLibrary;
      state.stats = {
        models: Object.keys(state.templates),
        hairStyles: hairLibrary.available.slice(),
        clips: ['Idle', 'Check', 'Glance'],
      };
      state.ready = true;
      return state;
    } catch (e) {
      state.error = String((e && e.message) || e);
      state.promise = null;
      throw e;
    }
  })();
  return state.promise;
}

export function ensureAvatarAssets() { return state.ready ? Promise.resolve(state) : loadAvatarAssets(); }
export function avatarAssets() { return state; }
