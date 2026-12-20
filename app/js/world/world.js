// PKR world — PKRWorld: owns the renderer, rAF loop, rooms, table, cards, chips,
// avatars, camera rig, dynamic director, pointer orbit and the public 3D contract.
import * as THREE from '../../vendor/three/three.module.js';
import { buildRoom } from './rooms.js';
import { preloadLogos } from './textures.js';
import { Table3D, TABLE, seatPos, seatFacing, seatAngle, formatChips } from './table3d.js';
import { Cards3D, CARD_T } from './cards3d.js';
import { Chips3D, chipBreakdown, CHIP_H } from './chips3d.js';
import { Avatar } from './avatar.js';
import { validateAvatarConfig, defaultAvatarConfig, EMOTE_BY_ID } from './avatarData.js';
import { ensureAvatarAssets, avatarAssets } from './seat/avatarAssets.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const easeOut = (t) => 1 - Math.pow(1 - t, 3);
const easeIn = (t) => t * t * t;
const lerp = (a, b, t) => a + (b - a) * t;

// Camera presets. Table presets exist per seat count (6 / 10) and are fitted so the whole
// table, every avatar and every name plate stay inside the HUD-safe area of the screen:
//   x 2%..79% (right column = table info / player list / chat), y 11%..79%
//   (top header strip, bottom action panel + hero hole-card panel).
// The table view is shifted left/up with camera.setViewOffset by HUD_VIEW_SHIFT (fractions of W/H).
export const HUD_VIEW_SHIFT = { x: 0.095, y: 0.05 };
const CAM_PRESETS = {
  hero: {
    6:  { tx: 0, ty: 0.80, tz: -0.30, yaw: 0.0,   pitch: 0.86, dist: 5.95, fov: 42 },
    10: { tx: 0, ty: 0.80, tz: -0.30, yaw: 0.0,   pitch: 0.86, dist: 6.62, fov: 42 },
  },
  top: {
    6:  { tx: 0, ty: 0.80, tz: -0.10, yaw: 0.0,   pitch: 1.31, dist: 5.42, fov: 50 },
    10: { tx: 0, ty: 0.80, tz: -0.10, yaw: 0.0,   pitch: 1.31, dist: 5.98, fov: 50 },
  },
  wide: {
    6:  { tx: 0, ty: 0.95, tz: -0.05, yaw: -0.62, pitch: 0.40, dist: 5.60, fov: 42 },
    10: { tx: 0, ty: 0.95, tz: -0.05, yaw: -0.62, pitch: 0.40, dist: 6.36, fov: 42 },
  },
  close: {
    6:  { tx: 0, ty: 0.84, tz: -0.08, yaw: 0.30,  pitch: 0.55, dist: 2.45, fov: 36 },
    10: { tx: 0, ty: 0.84, tz: -0.08, yaw: 0.30,  pitch: 0.55, dist: 2.45, fov: 36 },
  },
};
function presetFor(name, seatCount) {
  const p = CAM_PRESETS[name];
  if (!p) return null;
  return p[seatCount > 6 ? 10 : 6] || p[6];
}
const WARDROBE_CAM = { tx: 0.608, ty: 0.944, tz: 0.0, yaw: 0.0, pitch: 0.045, dist: 2.964, fov: 39.2 };

// Dealer sits at the top-centre of the table on the far long side, directly opposite the hero
// camera (the seat layout keeps the top-centre slot free for him). Verified inside the HUD-safe framing.
const DEALER_SPOT = { x: 0, z: -1.16 };
function dealerConfig(n) {
  // dealer look from the catalog: Lars (bm04) short crop / espresso for 6 seats, Nora (fp02) high knot / chestnut for 10
  return validateAvatarConfig(n > 6
    ? { v: 2, model: 'fp02', slots: { hair: { id: 'hair.knot', color: 'chestnut' }, glasses: { id: 'glasses.none' } }, voice: 'f2', trick: 'shuffle', roomPref: 'auto' }
    : { v: 2, model: 'bm04', slots: { hair: { id: 'hair.crop', color: 'espresso' }, glasses: { id: 'glasses.none' } }, voice: 'm2', trick: 'shuffle', roomPref: 'auto' });
}

class TweenRunner {
  constructor() { this.items = []; }
  add(opts) {
    return new Promise((resolve) => {
      this.items.push({
        t: -(opts.delay || 0), dur: Math.max(1, opts.dur || 300), ease: opts.ease || easeInOut,
        onUpdate: opts.onUpdate || null, onComplete: opts.onComplete || null, resolve,
      });
    });
  }
  wait(ms) { return this.add({ dur: Math.max(1, ms) }); }
  update(dtMs) {
    if (!this.items.length) return;
    const list = this.items; this.items = [];
    const keep = [];
    for (const it of list) {
      it.t += dtMs;
      if (it.t < 0) { keep.push(it); continue; }
      const p = Math.min(1, it.t / it.dur);
      if (it.onUpdate) it.onUpdate(it.ease(p), p);
      if (p >= 1) { if (it.onComplete) it.onComplete(); it.resolve(); }
      else keep.push(it);
    }
    this.items = keep.concat(this.items);
  }
}

function disposeMaterial(m) {
  if (!m) return;
  for (const k of ['map', 'emissiveMap', 'alphaMap', 'roughnessMap', 'normalMap']) {
    if (m[k] && m[k].dispose) { try { m[k].dispose(); } catch (_) {} }
  }
  if (m.dispose) m.dispose();
}
function disposeRoomGroup(group) {
  if (!group) return;
  group.traverse((o) => {
    if (o.isMesh || o.isSprite) {
      if (Array.isArray(o.material)) o.material.forEach(disposeMaterial); else disposeMaterial(o.material);
    }
  });
}

export class PKRWorld {
  constructor(canvas, audio) {
    this.canvas = canvas;
    this.audio = audio || {};
    this.speed = 1;
    this.quality = 'high';
    this.fourColor = false;
    this.mode = 'none';
    this.roomId = null;
    this.seatCount = 0;
    this.ready = false;
    this.fps = 0;
    this._frames = 0; this._fpsT = 0;
    this.tw = new TweenRunner();

    preloadLogos(); // new POKER brand assets (emblem + italic wordmark) for felt / cards / chips / art
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance', stencil: false });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 0.95;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap; // r187 removed PCFSoftShadowMap
    renderer.setClearColor('#04080b', 1);
    renderer.info.autoReset = false;
    this.renderer = renderer;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#04080b');
    this.camera = new THREE.PerspectiveCamera(38, 16 / 9, 0.04, 80);
    this.camState = { ...presetFor('hero', 6) };
    this.camGoal = { ...presetFor('hero', 6) };
    this.camK = 4.2;
    this._viewKey = '';

    this.room = null; this.roomGroup = null;
    this.table = null; this.cards = null; this.chips = null;
    this.avatars = []; this.seats = []; this.stacks = [];
    this.holeCards = []; this.holeFaceUp = []; this.holeCount = [];
    this.board = []; this.boardMeshes = [];
    this.bets = []; this.potStack = null; this.potAmount = 0;
    this.dealer = -1; this.activeSeat = -1;
    this.dynamic = false; this.dynTimer = 0; this.dynLastKind = ''; this.dynLastSeat = -1;
    this.wardrobe = null; this.wardrobeYaw = 0.16;
    this.dealerOn = false; this._dealerAvatar = null; this._dealerSeatCount = 0;
    this._avatarAssetsReady = false; this._avatarError = null; this._hairState = null;
    this._eventCam = false; this._handActive = false; this.composer = null; this._Post = null; this.postStatus = 'pending'; this._postTried = false;
    this._composerKey = ''; this.bloomPass = null; this.vignettePass = null;

    this._applyQualitySettings();
    this._kickPost();
    // soft portrait fill that rides with the camera (keeps faces readable in close-ups without flattening the rooms)
    this.camFill = new THREE.PointLight('#ffeede', 0, 7, 1.45); this.camFill.castShadow = false; this.scene.add(this.camFill);
    // preload the seat-avatar package (GLB rigs + hair library) in the background
    this.ensureAvatarAssets().catch((e) => { this._avatarError = String((e && e.message) || e); });
    this._bindPointer();
    this._last = performance.now();
    this._tick = this._tick.bind(this);
    this._raf = requestAnimationFrame(this._tick);
  }

  // ------------------------------------------------------------- helpers -----
  _sfx(name) {
    if (!name) return;
    try { if (this.audio && typeof this.audio.play === 'function') this.audio.play(name); } catch (_) {}
  }

  // chip movement sound sized by chip count (<=3 -> 2 chips, 4-24 -> 10 chips, >=25 -> 100 chips)
  _chips(count) {
    try {
      if (this.audio && typeof this.audio.playChips === 'function') { this.audio.playChips(count); return; }
    } catch (_) { /* fall through to the mapped SFX name */ }
    this._sfx('chips_push');
  }

  _applyQualitySettings() {
    const q = this.quality;
    const dpr = window.devicePixelRatio || 1;
    const cap = q === 'low' ? 1 : q === 'medium' ? 1.5 : 2;
    this.renderer.setPixelRatio(clamp(dpr, 1, cap));
    this.renderer.shadowMap.enabled = q !== 'low';
    this.renderer.shadowMap.type = q === 'low' ? THREE.BasicShadowMap : THREE.PCFShadowMap;
    this._shadowDirty = true;
    // post-processing: bloom + vignette on medium/high, disabled on low (and rebuilt for the new MSAA/size)
    if (this._Post) { this.composer = null; if (q !== 'low') this._buildComposer(); }
    this._composerKey = '';
  }

  // ---------------------------------------------------------- postprocess -----
  // three r187 addons (vendored under app/vendor/three/addons): RenderPass -> UnrealBloom -> Output -> Vignette.
  // Skipped gracefully (direct render) if the addon modules are missing or fail to load.
  async _kickPost() {
    if (this._postTried) return; this._postTried = true;
    try {
      const B = '../../vendor/three/addons/';
      const [ec, rp, ub, sp, op, vs] = await Promise.all([
        import(B + 'postprocessing/EffectComposer.js'), import(B + 'postprocessing/RenderPass.js'),
        import(B + 'postprocessing/UnrealBloomPass.js'), import(B + 'postprocessing/ShaderPass.js'),
        import(B + 'postprocessing/OutputPass.js'), import(B + 'shaders/VignetteShader.js'),
      ]);
      this._Post = { EffectComposer: ec.EffectComposer, RenderPass: rp.RenderPass, UnrealBloomPass: ub.UnrealBloomPass, ShaderPass: sp.ShaderPass, OutputPass: op.OutputPass, VignetteShader: vs.VignetteShader };
      if (this.quality !== 'low') this._buildComposer();
      this.postStatus = 'on';
    } catch (e) { this.postStatus = 'off:' + String((e && e.message) || e); this.composer = null; }
  }

  _buildComposer() {
    if (!this._Post) return;
    try {
      const { EffectComposer, RenderPass, UnrealBloomPass, ShaderPass, OutputPass, VignetteShader } = this._Post;
      const c = this.canvas; const w = Math.max(2, c.clientWidth || window.innerWidth || 1280), h = Math.max(2, c.clientHeight || window.innerHeight || 720);
      const pr = this.renderer.getPixelRatio();
      const rt = new THREE.WebGLRenderTarget(Math.max(2, Math.floor(w * pr)), Math.max(2, Math.floor(h * pr)), { type: THREE.HalfFloatType, samples: this.quality === 'high' ? 4 : 2 });
      const comp = new EffectComposer(this.renderer, rt);
      comp.setPixelRatio(pr); comp.setSize(w, h);
      comp.addPass(new RenderPass(this.scene, this.camera));
      this.bloomPass = new UnrealBloomPass(new THREE.Vector2(w, h), this.quality === 'high' ? 0.17 : 0.1, 0.4, 1.25);
      comp.addPass(this.bloomPass);
      comp.addPass(new OutputPass());
      // vignette runs after tone mapping / sRGB output so the corners fade to true black
      this.vignettePass = new ShaderPass(VignetteShader);
      this.vignettePass.uniforms.offset.value = 0.92; this.vignettePass.uniforms.darkness.value = 1.0;
      comp.addPass(this.vignettePass);
      this.composer = comp; this._composerKey = '';
      this._resizeComposer();
    } catch (e) { this.postStatus = 'off:' + String((e && e.message) || e); this.composer = null; }
  }

  _postActive() { return !!this.composer && this.quality !== 'low' && this.mode !== 'none'; }

  _resizeComposer() {
    if (!this.composer) return;
    const c = this.canvas; const w = Math.max(2, c.clientWidth || window.innerWidth || 1280), h = Math.max(2, c.clientHeight || window.innerHeight || 720);
    const pr = this.renderer.getPixelRatio();
    const key = `${w}|${h}|${pr}`;
    if (this._composerKey === key) return;
    this._composerKey = key;
    this.composer.setPixelRatio(pr); this.composer.setSize(w, h);
    if (this.bloomPass) this.bloomPass.resolution.set(w, h);
  }

  _render() {
    if (this._postActive()) { this._resizeComposer(); this.composer.render(); }
    else this.renderer.render(this.scene, this.camera);
  }

  _shadowSize() { return this.quality === 'high' ? 2048 : 1024; }

  setQuality(q) {
    const nq = ['low', 'medium', 'high'].includes(q) ? q : 'high';
    if (nq === this.quality) return;
    this.quality = nq;
    this._applyQualitySettings();
    // rebuild rooms with the new shadow resolution so the setting really applies
    if (this.mode === 'table' && this.roomId) {
      const keep = { seats: this.seats.slice(), stacks: this.stacks.slice(), dealer: this.dealer, active: this.activeSeat, roomId: this.roomId, seatCount: this.seatCount };
      const statuses = this.table ? this.table.statuses.slice() : [];
      const dyn = this.dynamic; const goal = { ...this.camGoal };
      this._clearTable();
      this.showTable(keep.roomId, keep.seatCount);
      this.setSeats(keep.seats);
      this.setStacks(keep.stacks);
      this.setDealer(keep.dealer);
      for (let i = 0; i < statuses.length; i++) if (statuses[i]) this.setStatus(i, statuses[i]);
      this.setActive(keep.active);
      if (this.dealerOn) this.enableDealer(true);
      this._setCamGoal(goal, true);
      this.setDynamicCamera(dyn);
      this._refreshHair();
    } else if (this.mode === 'wardrobe') {
      const cfg = this.wardrobe ? this.wardrobe.avatar.cfg : defaultAvatarConfig();
      this._removeWardrobe();
      this._buildWardrobe();
      this.updateWardrobeAvatar(cfg);
      this._setCamGoal(WARDROBE_CAM, true);
    }
    this._refreshHair();
    this.resize();
  }

  resize() {
    const c = this.canvas;
    const w = Math.max(2, c.clientWidth || window.innerWidth || 1280);
    const h = Math.max(2, c.clientHeight || window.innerHeight || 720);
    const need = c.width !== Math.floor(w * this.renderer.getPixelRatio()) || c.height !== Math.floor(h * this.renderer.getPixelRatio())
      || this.camera.aspect !== w / h;
    if (need) {
      this.renderer.setSize(w, h, false);
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
    }
    this._applyViewOffset();
    this._composerKey = ''; this._resizeComposer();
  }

  // HUD-aware framing: shift the table view left/up so the scene centres on the free area
  // of the screen (right column + bottom panels are drawn by the UI on top of the canvas).
  _applyViewOffset() {
    const c = this.canvas;
    const w = Math.max(2, c.clientWidth || window.innerWidth || 1280);
    const h = Math.max(2, c.clientHeight || window.innerHeight || 720);
    const useShift = this.mode === 'table';
    const ox = useShift ? HUD_VIEW_SHIFT.x * w : 0;
    const oy = useShift ? HUD_VIEW_SHIFT.y * h : 0;
    const key = `${w}|${h}|${ox.toFixed(1)}|${oy.toFixed(1)}`;
    if (this._viewKey === key) return;
    this._viewKey = key;
    if (ox || oy) this.camera.setViewOffset(w, h, ox, oy, w, h);
    else this.camera.clearViewOffset();
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  // --------------------------------------------------- seat-avatar assets ----
  // One shared set of GLB templates + hair library for the whole world (loaded once).
  async ensureAvatarAssets() {
    if (this._avatarAssetsReady) return true;
    try { await ensureAvatarAssets(); this._avatarAssetsReady = true; this._avatarError = null; return true; }
    catch (e) { this._avatarError = String((e && e.message) || e); throw e; }
  }
  get avatarAssetsInfo() {
    if (!this._avatarAssetsReady) return { ready: false, error: this._avatarError || null };
    const A = avatarAssets();
    return { ready: true, models: Object.keys(A.templates), hairStyles: A.hairLibrary.available.slice(), hairInstances: A.hairLibrary.instanceCount, hairDetail: this._hairState ? { ...this._hairState } : null };
  }

  // Hair detail per camera (design §15.4/§16): wide/top -> 'wide' for everyone; hero/table views -> 'table';
  // event close-ups (peek / deal-cam / win-cam / director cuts) -> 'close' for the framed seat, light for the rest.
  _setHair(mode, focus = -1, focusMode = 'close') {
    const low = this.quality === 'low';
    const m = low ? 'wide' : mode; const fm = low ? 'wide' : focusMode;
    this._hairState = { mode: m, focus, focusMode: fm };
    if (this.avatars) for (let i = 0; i < this.avatars.length; i++) { const av = this.avatars[i]; if (av) av.setHairDetail(i === focus ? fm : m); }
    if (this._dealerAvatar) this._dealerAvatar.setHairDetail(focus === 'dealer' ? fm : m);
  }
  _refreshHair() {
    const h = this._hairState || (this.preset === 'wide' || this.preset === 'top' ? { mode: 'wide', focus: -1, focusMode: 'close' } : { mode: 'table', focus: -1, focusMode: 'close' });
    // re-apply to (possibly new) avatars without changing the stored state
    const low = this.quality === 'low';
    const m = low ? 'wide' : h.mode; const fm = low ? 'wide' : h.focusMode;
    this._hairState = { mode: m, focus: h.focus, focusMode: fm };
    if (this.avatars) for (let i = 0; i < this.avatars.length; i++) { const av = this.avatars[i]; if (av) av.setHairDetail(i === h.focus ? fm : m); }
    if (this._dealerAvatar) this._dealerAvatar.setHairDetail(h.focus === 'dealer' ? fm : m);
  }
  _presetHair(preset) {
    const wide = preset === 'wide' || preset === 'top';
    this._setHair(wide ? 'wide' : 'table', -1);
  }

  // ------------------------------------------------------------- camera ------
  _setCamGoal(preset, instant = false) {
    const p = typeof preset === 'string' ? presetFor(preset, this.seatCount) : preset;
    if (!p) return;
    this.camGoal = { tx: p.tx, ty: p.ty, tz: p.tz, yaw: p.yaw, pitch: p.pitch, dist: p.dist, fov: p.fov };
    if (instant) this.camState = { ...this.camGoal };
  }

  setCameraPreset(name) {
    if (!CAM_PRESETS[name] || this.mode !== 'table') return;
    if (typeof name === 'string') this.preset = name;
    if (this.dynamic) this.setDynamicCamera(false);
    this.camK = 4.0;
    this._setCamGoal(name);
    this.preset = name;
    this._presetHair(name);
  }

  setDynamicCamera(on) {
    this.dynamic = !!on && this.mode === 'table';
    if (this.dynamic) {
      // when the director is switched on mid-hand it starts gently; before a hand it waits for the deal
      this.dynTimer = this._handActive ? 0.9 : 4.0; this.camK = 2.2;
    } else {
      this.camK = 4.0; this._dynPlate(null);
      if (!this._eventCam) { this._presetHair(this.preset || 'hero'); if (this._handActive) this._returnHero(4.0); }
    }
  }
  _returnHero(k = 4.2) { const p = presetFor('hero', this.seatCount); if (p) { this.camGoal = { ...p }; this.camK = k; } }

  // the director hides the name plate of the player it is framing in close-up
  _dynPlate(seat) {
    if (!this.table) { this._dynPlateSeat = null; return; }
    if (this._dynPlateSeat != null && this.table.plates[this._dynPlateSeat] && this.seats[this._dynPlateSeat]) {
      this.table.plates[this._dynPlateSeat].sprite.visible = true;
    }
    this._dynPlateSeat = (seat != null && this.seats[seat] && this.table.plates[seat]) ? seat : null;
    if (this._dynPlateSeat != null) this.table.plates[this._dynPlateSeat].sprite.visible = false;
  }

  _crumb(n, k) { return Math.sin(n * 12.9898 + k * 78.233) * 43758.5453 % 1; }
  _rand() { return Math.abs(Math.sin(this._dynSeed = (this._dynSeed || 1) * 1.6180339 + 0.37) * 43758.5453) % 1; }

  _nextDynShot() {
    const n = this.seatCount || 6;
    const avSeats = [];
    for (let i = 1; i < n; i++) if (this.avatars[i]) avSeats.push(i); // never the hero (seat 0) in random close-ups
    const kinds = ['avatar', 'low', 'overshoulder', 'tableclose', 'avatar', 'pot', 'overshoulder', 'wide-ish'];
    if (!avSeats.length) kinds.splice(0, kinds.length, 'low', 'overshoulder', 'tableclose', 'pot');
    let kind = kinds[Math.floor(this._rand() * kinds.length)];
    if (kind === this.dynLastKind && kinds.length > 1) kind = kinds[(kinds.indexOf(kind) + 1) % kinds.length];
    // player close-ups only once a player has actually acted in this hand
    if (kind === 'avatar' && !(this._actedThisHand > 0)) kind = 'overshoulder';
    this.dynLastKind = kind;
    let goal = null;
    this._dynPlate(null);
    if (kind === 'avatar') {
      let s = avSeats[Math.floor(this._rand() * avSeats.length)];
      if (s === this.dynLastSeat && avSeats.length > 1) s = avSeats[(avSeats.indexOf(s) + 1) % avSeats.length];
      this.dynLastSeat = s;
      this._dynPlate(s);
      const av = this.avatars[s];
      const h = av.getHeadWorldPos(new THREE.Vector3());
      const p = seatPos(s, n);
      const r = Math.hypot(p.x, p.z) || 1;
      const dx = -p.x / r, dz = -p.z / r; // toward table centre
      const side = this._rand() < 0.5 ? -1 : 1;
      const dist = 1.34 + this._rand() * 0.3;
      const yaw = Math.atan2(dx, dz) + side * (0.20 + this._rand() * 0.2);
      goal = { tx: h.x + dx * 0.05, ty: h.y + 0.045, tz: h.z + dz * 0.05, yaw, pitch: 0.11 + this._rand() * 0.12, dist, fov: 30 };
      this._setHair('wide', s, 'close');
    } else if (kind === 'low') {
      this._setHair('table', -1);
      goal = { tx: 0, ty: 0.88, tz: -0.05, yaw: (this._rand() - 0.5) * 1.9, pitch: 0.08 + this._rand() * 0.12, dist: 3.0 + this._rand() * 0.9, fov: 42 };
    } else if (kind === 'overshoulder') {
      const s = 1 + Math.floor(this._rand() * Math.max(1, n - 1)); // never straight behind the hero's head
      const th = seatAngle(Math.min(s, n - 1), n);
      const side = this._rand() < 0.5 ? -1 : 1;
      goal = { tx: -Math.sin(th) * 0.45, ty: 0.88, tz: -Math.cos(th) * 0.45, yaw: th + side * (0.34 + this._rand() * 0.3), pitch: 0.5 + this._rand() * 0.12, dist: 3.3 + this._rand() * 0.5, fov: 36 };
      this._setHair('table', Math.min(s, n - 1), 'close');
    } else if (kind === 'tableclose') {
      this._setHair('table', -1);
      goal = { tx: 0, ty: 0.82, tz: -0.12, yaw: (this._rand() - 0.5) * 1.1, pitch: 0.95 + this._rand() * 0.2, dist: 2.05 + this._rand() * 0.4, fov: 40 };
    } else if (kind === 'pot') {
      goal = { tx: 0.0, ty: 0.88, tz: 0.02, yaw: 0.22 + (this._rand() - 0.5) * 0.5, pitch: 0.55 + this._rand() * 0.15, dist: 1.3 + this._rand() * 0.25, fov: 34 };
    } else {
      goal = { tx: 0, ty: 0.92, tz: -0.05, yaw: (this._rand() - 0.5) * 1.6, pitch: 0.36 + this._rand() * 0.12, dist: 4.6 + this._rand() * 0.8, fov: 44 };
      this._setHair('wide', -1);
    }
    // keep camera inside the room walls
    const cp = Math.cos(goal.pitch);
    const cx = goal.tx + goal.dist * Math.sin(goal.yaw) * cp, cz = goal.tz + goal.dist * Math.cos(goal.yaw) * cp;
    if (Math.abs(cx) > 4.75 || Math.abs(cz) > 4.6) { goal.dist *= 0.72; }
    this.camGoal = goal;
    this.camK = 1.9 + this._rand() * 0.5;
    this.lastDynShot = { kind, seat: this.dynLastSeat, goal, hand: !!this._handActive, t: Math.round(performance.now()) };
    try {
      if (typeof window !== 'undefined' && window.pkrAPI && window.pkrAPI.log) window.pkrAPI.log(`[world] dyn ${kind} seat=${this.dynLastSeat} hand=${this._handActive}`);
    } catch (_) {}
  }

  _applyCamera() {
    this._applyViewOffset();
    const c = this.camState;
    const cp = Math.cos(c.pitch), sp = Math.sin(c.pitch);
    this.camera.position.set(c.tx + c.dist * Math.sin(c.yaw) * cp, c.ty + c.dist * sp, c.tz + c.dist * Math.cos(c.yaw) * cp);
    this.camera.lookAt(c.tx, c.ty, c.tz);
    if (Math.abs(this.camera.fov - c.fov) > 1e-3) {
      this.camera.fov = c.fov;
      this.camera.updateProjectionMatrix();
    }
  }

  _updateCamera(dt) {
    const s = this.camState, g = this.camGoal;
    const k = 1 - Math.exp(-dt * this.camK);
    s.tx += (g.tx - s.tx) * k; s.ty += (g.ty - s.ty) * k; s.tz += (g.tz - s.tz) * k;
    s.yaw += (g.yaw - s.yaw) * k; s.pitch += (g.pitch - s.pitch) * k; s.dist += (g.dist - s.dist) * k;
    s.fov += (g.fov - s.fov) * k;
    this._applyCamera();
  }

  // -------------------------------------------------- event camera director --
  // (active only when setDynamicCamera(true): peekCards / dealBoard / awardPot cut away and
  //  always come back to the hero preset; with the director off the framing is left alone.)
  _heroGoal() { return { ...presetFor('hero', this.seatCount) }; }
  _camSettled() {
    const s = this.camState, g = this.camGoal;
    const e = (Math.abs(s.tx - g.tx) + Math.abs(s.ty - g.ty) + Math.abs(s.tz - g.tz)) / Math.max(0.25, g.dist)
      + Math.abs(s.dist - g.dist) / Math.max(0.4, g.dist) + Math.abs(s.yaw - g.yaw) + Math.abs(s.pitch - g.pitch) + Math.abs(s.fov - g.fov) * 0.02;
    return e < 0.07;
  }
  async _camGo(goal, k = 6.0, maxMs = 700) {
    this.camGoal = { tx: goal.tx, ty: goal.ty, tz: goal.tz, yaw: goal.yaw, pitch: goal.pitch, dist: goal.dist, fov: goal.fov };
    this.camK = k;
    const t0 = performance.now();
    while (performance.now() - t0 < maxMs) {
      await this.tw.wait(28);
      if (this._camSettled()) break;
    }
  }
  _seatDir(i) {
    const p = seatPos(i, this.seatCount); const r = Math.hypot(p.x, p.z) || 1;
    return { x: p.x, z: p.z, dx: -p.x / r, dz: -p.z / r, rx: -p.z / r, rz: p.x / r };   // dx,dz = toward table centre; rx,rz = seat's right
  }
  _safeAction(av, name) { try { return av.playAction(name) || 0; } catch (_) { return 0; } }

  // Event close-ups hide the floating UI labels (plates, bet + pot labels) so nothing blocks the shot.
  _hideLabels() {
    if (this._labelsHidden || !this.table) return;
    this._labelsHidden = true; this._labelState = [];
    for (const pl of this.table.plates) { if (pl.hidden) continue; this._labelState.push([pl.sprite, pl.sprite.visible]); pl.sprite.visible = false; }
    for (const bl of this.table.betLabels) { this._labelState.push([bl.sprite, bl.sprite.visible]); bl.sprite.visible = false; }
    if (this.table.potLabel) { this._labelState.push([this.table.potLabel.sprite, this.table.potLabel.sprite.visible]); this.table.potLabel.sprite.visible = false; }
  }
  _showLabels() {
    if (!this._labelsHidden) return;
    this._labelsHidden = false;
    if (this._labelState) for (const [sp, v] of this._labelState) { try { sp.visible = v; } catch (_) {} }
    this._labelState = null;
    if (this._dynPlateSeat != null && this.table && this.table.plates[this._dynPlateSeat]) this.table.plates[this._dynPlateSeat].sprite.visible = false;
  }

  // camera close-up on a seat's hole cards + face (used by peekCards)
  _peekGoal(i) {
    const av = this.avatars[i]; const d = this._seatDir(i);
    const h = av ? av.getHeadWorldPos(new THREE.Vector3()) : new THREE.Vector3(d.x + d.dx * 0.2, 1.28, d.z + d.dz * 0.2);
    const dst = this.table.holeCardPos(i, 0, 2, i === 0);
    const k = i === 0 ? 0.40 : 0.54;
    const tx = lerp(dst.x, h.x, k), ty = lerp(TABLE.feltY + 0.06, h.y, k), tz = lerp(dst.z, h.z, k);
    const side = i === 0 ? 0 : (i % 2 ? -1 : 1) * 0.34;
    const yaw = Math.atan2(d.dx, d.dz) + side;
    return { tx, ty, tz, yaw, pitch: i === 0 ? 0.44 : 0.44, dist: i === 0 ? 1.94 : 1.76, fov: 34 };
  }
  // low table-level card camera for the board deal (PKR "2 7 5 7 9" close-up feel)
  _boardCamGoal() {
    return { tx: 0.0, ty: 0.80, tz: TABLE.boardZ - 0.02, yaw: 0.28, pitch: 0.24, dist: 1.55, fov: 33 };
  }
  // winner bust shot from the table side (used by awardPot)
  _bustGoal(i) {
    const av = this.avatars[i]; const d = this._seatDir(i);
    const h = av ? av.getHeadWorldPos(new THREE.Vector3()) : new THREE.Vector3(d.x, 1.28, d.z);
    const side = (i % 2 ? -1 : 1);
    const yaw = Math.atan2(d.dx, d.dz) + side * 0.24;
    return { tx: h.x + d.dx * 0.05, ty: h.y - 0.02, tz: h.z + d.dz * 0.05, yaw, pitch: 0.11, dist: 2.0, fov: 33 };
  }

  async peekCards(seatIndex) {
    const i = +seatIndex;
    const av = this.avatars[i];
    if (!this.table || !av) return;
    const actMs = Math.max(650, this._safeAction(av, 'peek') || 0) || 900;
    if (!this.dynamic || this.mode !== 'table') { this._sfx('flip'); await this.tw.wait(actMs); return; }
    if (this._eventCam) { await this.tw.wait(actMs); return; }
    this._eventCam = true; this._dynPlate(null); this._hideLabels(); this._setHair('wide', i, 'close');
    const goal = this._peekGoal(i);
    await this._camGo(goal, 7.5, 620);
    this._sfx('flip');
    await this.tw.wait(Math.max(1200, actMs));
    await this._camGo(this._heroGoal(), 5.2, 950);
    this._showLabels(); this._dynPlate(null); this._presetHair('hero');
    this._eventCam = false; this.dynTimer = Math.max(this.dynTimer, 3.4);
  }

  // ------------------------------------------------------------- dealer -------
  enableDealer(on = true) {
    this.dealerOn = !!on;
    if (!this.table) return;
    if (!this._avatarAssetsReady) { this.ensureAvatarAssets().then(() => { if (this.dealerOn && this.table) this.enableDealer(true); }).catch(() => {}); return; }
    const n = this.seatCount;
    if (!this.dealerOn) {
      if (this._dealerAvatar) { this.scene.remove(this._dealerAvatar.root); this._dealerAvatar.dispose(); this._dealerAvatar = null; }
      this.table.setDealerStation(false);
      return;
    }
    const sp = DEALER_SPOT;
    const facing = 0; // faces +z, straight at the table centre
    if (!this._dealerAvatar || this._dealerSeatCount !== n) {
      if (this._dealerAvatar) { this.scene.remove(this._dealerAvatar.root); this._dealerAvatar.dispose(); }
      const cfg = dealerConfig(n);
      const av = new Avatar(cfg, { pose: 'sit', dealer: true, seatIndex: -1, phase: 0.29 });
      av.root.position.set(sp.x, 0, sp.z); av.root.rotation.y = facing;
      try { av.setExpression('smile'); } catch (_) {}
      this.scene.add(av.root);
      this._dealerAvatar = av; this._dealerSeatCount = n;
    } else {
      this._dealerAvatar.root.position.set(sp.x, 0, sp.z); this._dealerAvatar.root.rotation.y = facing;
    }
    this._refreshHair();
    // dealer chair + card-only props on the rail (card shoe + discard rack; no chip tray — the dealer has no chips)
    this.table.setDealerStation(true, sp.x, sp.z, facing);
  }

  // optional dealer gesture: 'deal' | 'collect' | 'push' | 'trick' | 'shuffle' | 'peek'
  dealerSpeak(kind) {
    const av = this._dealerAvatar; if (!av) return 0;
    const m = { deal: 'deal', collect: 'collect', push: 'push', trick: 'trick', shuffle: 'trick', peek: 'trick' };
    const name = m[kind] || String(kind || 'deal');
    return this._safeAction(av, name) || 0;
  }

  _dealOrigin() {
    if (this.dealerOn && this._dealerAvatar) {
      // cards leave from the dealer's hands at the far table edge (just over the felt in front of the dealer)
      const p = this._dealerAvatar.root.position, ry = this._dealerAvatar.root.rotation.y;
      return new THREE.Vector3(p.x + Math.sin(ry) * 0.5, 0.9, p.z + Math.cos(ry) * 0.5);
    }
    return this._deckPos();
  }

  // ------------------------------------------------------------- pointer -----
  _bindPointer() {
    const c = this.canvas;
    if (!c) return;
    c.style.touchAction = 'none';
    let dragging = false, lx = 0, ly = 0, moved = 0;
    c.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      dragging = true; lx = e.clientX; ly = e.clientY; moved = 0;
      try { c.setPointerCapture(e.pointerId); } catch (_) {}
    });
    c.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - lx, dy = e.clientY - ly;
      lx = e.clientX; ly = e.clientY; moved += Math.abs(dx) + Math.abs(dy);
      if (this.mode === 'wardrobe') { this.dragWardrobe(dx, dy); return; }
      if (this.mode === 'table' && moved > 2) {
        if (this.dynamic) this.setDynamicCamera(false);
        const g = this.camGoal, s = this.camState;
        g.yaw = s.yaw = clamp(g.yaw - dx * 0.0055, -2.5, 2.5);
        g.pitch = s.pitch = clamp(g.pitch + dy * 0.0045, 0.10, 1.40);
        this.preset = 'custom';
      }
    });
    const end = (e) => { dragging = false; try { c.releasePointerCapture(e.pointerId); } catch (_) {} };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('wheel', (e) => {
      if (this.mode !== 'table' && this.mode !== 'wardrobe') return;
      e.preventDefault();
      const f = Math.exp(clamp(e.deltaY, -240, 240) * 0.0012);
      const g = this.camGoal, s = this.camState;
      if (this.mode === 'wardrobe') { g.dist = s.dist = clamp(g.dist * f, 1.7, 4.6); return; }
      if (this.dynamic) this.setDynamicCamera(false);
      g.dist = s.dist = clamp(g.dist * f, 1.45, 8.4);
    }, { passive: false });
  }

  dragWardrobe(dxPx, dyPx) {
    if (this.mode !== 'wardrobe') return;
    this.wardrobeYaw -= (Number(dxPx) || 0) * 0.0085;
    if (this.wardrobe && this.wardrobe.avatar) this.wardrobe.avatar.root.rotation.y = this.wardrobeYaw;
  }

  // ------------------------------------------------------------- lifecycle ---
  _clearTable() {
    if (this._dealerAvatar) { this.scene.remove(this._dealerAvatar.root); this._dealerAvatar.dispose(); this._dealerAvatar = null; this._dealerSeatCount = 0; }
    this._eventCam = false; this._handActive = false; this._labelsHidden = false; this._labelState = null;
    if (this.avatars) for (let i = 0; i < this.avatars.length; i++) this._removeAvatar(i);
    if (this.table) {
      this.scene.remove(this.table.group);
      this.table.dispose();
    }
    if (this.cards) this.cards.dispose();
    if (this.chips) this.chips.dispose();
    if (this.roomGroup) {
      this.scene.remove(this.roomGroup);
      disposeRoomGroup(this.roomGroup);
    }
    this._clearWinStacks();
    this.room = null; this.roomGroup = null; this.table = null; this.cards = null; this.chips = null;
    this.avatars = []; this.seats = []; this.stacks = [];
    this.holeCards = []; this.holeFaceUp = []; this.holeCount = [];
    this.board = []; this.boardMeshes = []; this.bets = []; this.potStack = null; this.potAmount = 0;
    this._winStacks = []; this.winInfo = null;
    this.dealer = -1; this.activeSeat = -1; this.dynamic = false; this._dynPlateSeat = null;
    this.tw.items.length = 0;
  }

  _removeAvatar(i) {
    const av = this.avatars[i];
    if (!av) return;
    this.scene.remove(av.root);
    av.dispose();
    this.avatars[i] = null;
  }

  showTable(roomId, seatCount) {
    if (!this._avatarAssetsReady) return this.ensureAvatarAssets().then(() => this.showTable(roomId, seatCount));
    roomId = ['apartment', 'lounge', 'casino'].includes(roomId) ? roomId : 'lounge';
    const n = Number(seatCount) > 6 ? 10 : 6;
    this._viewKey = '';
    if (this.mode === 'table' || this.table) this._clearTable();
    if (this.wardrobe) this._hideWardrobe();
    this.mode = 'table'; this.roomId = roomId; this.seatCount = n;
    this.room = buildRoom(roomId, { shadowSize: this._shadowSize() });
    this.roomGroup = this.room.group;
    this.scene.add(this.roomGroup);
    this.chips = new Chips3D();
    this.cards = new Cards3D();
    this.cards.setFourColor(this.fourColor);
    this.table = new Table3D({ roomId, seatCount: n, quality: this.quality, chips: this.chips });
    this.scene.add(this.table.group);
    this.table.fx.add(this.chips.group);
    this.table.fx.add(this.cards.group);
    this.seats = new Array(n).fill(null);
    this.stacks = new Array(n).fill(null);
    this.avatars = new Array(n).fill(null);
    this.holeCards = Array.from({ length: n }, () => []);
    this.holeFaceUp = new Array(n).fill(false);
    this.holeCount = new Array(n).fill(0);
    this.bets = new Array(n).fill(null);
    this.board = []; this.boardMeshes = [];
    this.potStack = null; this.potAmount = 0;
    this.dealer = -1; this.activeSeat = -1;
    this.dynamic = false; this._dynPlateSeat = null; this._handActive = false;
    this.preset = 'hero';
    this.camK = 4.2;
    this._setCamGoal('hero', true);
    this.ready = true;
    this._hairState = null;
    this._presetHair('hero');
    this.resize();
    if (this.dealerOn) this.enableDealer(true);
    return Promise.resolve(true);
  }

  hideAll() {
    if (this.mode === 'table' || this.table) this._clearTable();
    if (this.wardrobe) this._hideWardrobe();
    this.mode = 'none'; this.roomId = null; this.seatCount = 0;
    this.ready = false; this.dynamic = false;
    this._pendingWardrobe = null;
    this._viewKey = '';
    this._applyViewOffset();
  }

  // ------------------------------------------------------------- wardrobe ----
  _buildWardrobe() {
    const room = buildRoom('wardrobe', { shadowSize: this._shadowSize() });
    this.wardrobe = { room, group: room.group, avatar: null };
    this.scene.add(room.group);
  }
  _hideWardrobe() {
    if (!this.wardrobe) return;
    if (this.wardrobe.avatar) { this.scene.remove(this.wardrobe.avatar.root); this.wardrobe.avatar.dispose(); }
    this.scene.remove(this.wardrobe.group);
    disposeRoomGroup(this.wardrobe.group);
    this.wardrobe = null;
  }
  _removeWardrobe() { this._hideWardrobe(); }

  showWardrobe(avatarConfig) {
    if (!this._avatarAssetsReady) return this.ensureAvatarAssets().then(() => this.showWardrobe(avatarConfig));
    if (this.mode === 'table' || this.table) this._clearTable();
    if (this.wardrobe) this._hideWardrobe();
    this.mode = 'wardrobe'; this.roomId = 'wardrobe'; this.seatCount = 0;
    this._viewKey = '';
    this.dynamic = false;
    this._buildWardrobe();
    this.wardrobeYaw = 0.16;
    this._makeWardrobeAvatar(avatarConfig || defaultAvatarConfig());
    this.camK = 4.0;
    this._setCamGoal(WARDROBE_CAM, true);
    this.ready = true;
    this.resize();
    return Promise.resolve(true);
  }

  // public hair-detail hook for the wardrobe editor (ui/avatarEditor calls it optionally)
  setHairDetail(level) {
    const lv = (level === 'wide' || level === 'table' || level === 'close') ? level : 'close';
    if (this.mode === 'wardrobe') { if (this.wardrobe && this.wardrobe.avatar) this.wardrobe.avatar.setHairDetail(lv); }
    else this._setHair(lv === 'close' ? 'table' : lv, -1);
  }

  // wardrobe avatar: the seated GLB rig sitting on the stool prop (no standing primitive figure);
  // full hair detail ('close') since this is the portrait/edit view.
  _makeWardrobeAvatar(cfg) {
    const av = new Avatar(cfg, { pose: 'sit', detail: 'close', forward: 0, phase: 0.21 });
    av.root.position.set(0, 0, 0);
    av.root.rotation.y = this.wardrobeYaw;
    av.setExpression('smile');
    this.scene.add(av.root);
    this.wardrobe.avatar = av;
    this.wardrobe.cfg = av.cfg;
  }

  updateWardrobeAvatar(avatarConfig) {
    if (!this.wardrobe) return Promise.resolve(false);
    const apply = () => {
      if (!this.wardrobe) return false;
      const cfg = validateAvatarConfig(avatarConfig || (this.wardrobe.avatar && this.wardrobe.avatar.cfg) || defaultAvatarConfig());
      const av = this.wardrobe.avatar;
      // live slot diff when the base model stays the same (hair.set / glasses rebuild); model change rebuilds the actor only
      if (av && av.cfg && av.cfg.model === cfg.model && av.updateLook(cfg)) { this.wardrobe.cfg = av.cfg; return true; }
      if (av) { this.scene.remove(av.root); av.dispose(); this.wardrobe.avatar = null; }
      this._makeWardrobeAvatar(cfg);
      return true;
    };
    if (!this._avatarAssetsReady) return this.ensureAvatarAssets().then(apply);
    return Promise.resolve(apply());
  }

  // ------------------------------------------------------------- seats -------
  setSeats(seats) {
    if (!this.table) return Promise.resolve();
    if (!this._avatarAssetsReady) return this.ensureAvatarAssets().then(() => this.setSeats(seats));
    const n = this.seatCount;
    for (let i = 0; i < n; i++) {
      const info = seats && seats[i] ? seats[i] : null;
      const prev = this.seats[i];
      if (!info) {
        if (this.avatars[i]) this._removeAvatar(i);
        this.table.setSeatInfo(i, null);
        this.seats[i] = null;
        this._clearSeatCards(i);
        if (this.bets[i]) { this.chips.group.remove(this.bets[i].stack); this.bets[i] = null; this.table.setBetLabel(i, null); }
        continue;
      }
      const cfg = validateAvatarConfig(info.avatarConfig || info.avatar || (prev && prev._cfg) || defaultAvatarConfig());
      info._cfg = cfg;
      const key = JSON.stringify(cfg);
      const prevKey = prev && prev._cfg ? JSON.stringify(prev._cfg) : null;
      this.seats[i] = info;
      if (!this.avatars[i] || key !== prevKey) {
        if (this.avatars[i]) this._removeAvatar(i);
        const av = new Avatar(cfg, { pose: 'sit', seatIndex: i });
        const p = seatPos(i, n);
        av.root.position.set(p.x, 0, p.z);
        av.root.rotation.y = seatFacing(i, n);
        this.scene.add(av.root);
        this.avatars[i] = av;
      }
      this.table.setSeatInfo(i, info);
    }
    this._refreshHair();
    return Promise.resolve(true);
  }

  setStacks(stacks) {
    this.stacks = Array.isArray(stacks) ? stacks.slice() : [];
    if (!this.table) return;
    const list = [];
    for (let i = 0; i < this.seatCount; i++) {
      const v = this.stacks[i];
      list.push(v === null || v === undefined ? '' : formatChips(v));
    }
    this.table.setStacksFormatted(list);
  }

  setDealer(seatIndex) {
    this.dealer = Number.isFinite(+seatIndex) ? +seatIndex : -1;
    if (this.table) this.table.setDealer(this.dealer);
  }

  setActive(seatIndex) {
    this.activeSeat = Number.isFinite(+seatIndex) ? +seatIndex : -1;
    if (this.table) this.table.setActive(this.activeSeat);
    for (let i = 0; i < this.seatCount; i++) {
      const av = this.avatars[i];
      if (!av) continue;
      if (i === this.activeSeat) av.setExpression('neutral');
      else if (av.autoExpr === 'neutral' && !av.action) av.setExpression('neutral');
    }
    // the hero's turn: the director always shows the hero (table) view
    if (this.dynamic && this.activeSeat === 0 && !this._eventCam && this.mode === 'table') {
      this._returnHero(4.6); this.dynTimer = Math.max(this.dynTimer, 4.6); this._presetHair('hero');
    }
  }

  setStatus(seatIndex, status) {
    const i = +seatIndex;
    if (!this.table || i < 0 || i >= this.seatCount) return;
    this.table.setStatus(i, status || '');
    const av = this.avatars[i];
    if (!av) return;
    if (status === 'out') av.setVisible(false);
    else { av.setVisible(true); if (status === 'sitout') av.setExpression('sleepy'); else if (av.autoExpr === 'sleepy') av.setExpression('neutral'); }
  }

  setFourColorDeck(on) {
    this.fourColor = !!on;
    if (this.cards) this.cards.setFourColor(this.fourColor);
  }

  setSpeed(mult) {
    const m = Number(mult);
    this.speed = Number.isFinite(m) && m > 0 ? clamp(m, 0.25, 4) : 1;
  }

  // ------------------------------------------------------------- cards -------
  _deckPos() {
    const fy = TABLE.feltY;
    if (this.table && this.table.button.visible) {
      const bp = this.table.button.position;
      return new THREE.Vector3(bp.x * 0.82, fy + 0.05, bp.z * 0.82);
    }
    return new THREE.Vector3(-0.42, fy + 0.05, -0.06);
  }

  _clearSeatCards(i) {
    const arr = this.holeCards[i];
    if (arr) for (const m of arr) this.cards && this.cards.releaseCard(m);
    this.holeCards[i] = []; this.holeFaceUp[i] = false; this.holeCount[i] = 0;
  }

  _setCardTilt(mesh, xTilt, yaw, x, y, z, roll = 0) {
    mesh.rotation.set(xTilt, yaw, roll);
    mesh.position.set(x, y, z);
  }

  async dealHole(seatIndex, cards, faceUp = false) {
    const i = +seatIndex;
    if (!this.table || !this.cards || i < 0 || i >= this.seatCount || !this.seats[i] || !cards || !cards.length) return;
    this._clearSeatCards(i);
    if (!this._handActive) {
      // a new hand is being dealt: the view starts (and stays for the deal) at the hero preset
      this._clearWinStacks();
      this._handActive = true; this._actedThisHand = 0;
      if (this.dynamic && !this._eventCam) { this._returnHero(5.0); this.dynTimer = 3.8; }
    } else if (this.dynamic && !this._eventCam) {
      // keep the hero view while cards are being dealt
      if (i === 0) this._returnHero(4.6);
      this.dynTimer = Math.max(this.dynTimer, i === 0 ? 4.2 : 2.8);
    }
    const n = this.seatCount, count = cards.length;
    const meshes = [];
    const deck = this._dealOrigin();
    const fy = TABLE.feltY;
    const jobs = [];
    if (this.dealerOn) this.dealerSpeak('deal');
    for (let k = 0; k < count; k++) {
      const mesh = this.cards.createCard(cards[k]);
      this.cards.group.add(mesh);
      const dst = this.table.holeCardPos(i, k, count, i === 0);
      const dy = fy + CARD_T * 0.5 + 0.0035 + k * 0.0006;
      this._setCardTilt(mesh, Math.PI / 2, dst.yaw + 0.4, deck.x, deck.y, deck.z);
      mesh.scale.setScalar(0.85);
      meshes.push(mesh);
      const delay = k * 110;
      jobs.push(this.tw.add({
        dur: 330, delay, ease: easeOut,
        onUpdate: (p) => {
          const x = lerp(deck.x, dst.x, p), z = lerp(deck.z, dst.z, p);
          const y = lerp(deck.y, dy, p) + Math.sin(Math.PI * p) * 0.2;
          mesh.position.set(x, y, z);
          mesh.rotation.set(Math.PI / 2, dst.yaw + (1 - p) * 0.5, 0);
          mesh.scale.setScalar(0.85 + 0.15 * p);
        },
        onComplete: () => { mesh.position.set(dst.x, dy, dst.z); mesh.rotation.set(Math.PI / 2, dst.yaw, 0); mesh.scale.setScalar(1); },
      }));
    }
    // deal sounds for the following cards
    for (let k = 1; k < count; k++) this.tw.add({ dur: 1, delay: k * 110, onComplete: () => this._sfx('deal') });
    await Promise.all(jobs);
    this.holeCards[i] = meshes; this.holeCount[i] = count;
    if (faceUp) {
      this.holeFaceUp[i] = false;
      await this._flipCards(i, 230, 110, true);
    }
  }

  async _flipCards(i, dur = 300, stagger = 110, isInitial = false) {
    const meshes = this.holeCards[i];
    if (!meshes || !meshes.length) return;
    const n = this.seatCount;
    const jobs = [];
    for (let k = 0; k < meshes.length; k++) {
      const mesh = meshes[k];
      const dst = this.table.holeCardPos(i, k, meshes.length, i === 0);
      const fy = TABLE.feltY + CARD_T * 0.5 + 0.0035 + k * 0.0006;
      const yaw = dst.yaw;
      const delay = k * stagger;
      jobs.push(this.tw.add({
        dur, delay, ease: easeInOut,
        onUpdate: (p) => {
          const tilt = lerp(Math.PI / 2, -Math.PI / 2, p);
          mesh.rotation.set(tilt, yaw, 0);
          mesh.position.set(dst.x, fy + Math.sin(Math.PI * p) * 0.045, dst.z);
        },
        onComplete: () => { mesh.rotation.set(-Math.PI / 2, yaw, 0); mesh.position.set(dst.x, fy, dst.z); },
      }));
      this.tw.add({ dur: 1, delay, onComplete: () => this._sfx('flip') });
    }
    await Promise.all(jobs);
    this.holeFaceUp[i] = true;
  }

  async revealHole(seatIndex, cards) {
    const i = +seatIndex;
    if (!this.table || i < 0 || i >= this.seatCount || !this.holeCards[i] || !this.holeCards[i].length) return;
    if (this.holeFaceUp[i]) return;
    await this._flipCards(i, 300, 120);
  }

  async muckHole(seatIndex) {
    const i = +seatIndex;
    if (!this.table || i < 0 || i >= this.seatCount) return;
    const meshes = this.holeCards[i];
    if (!meshes || !meshes.length) return;
    this.holeCards[i] = []; this.holeFaceUp[i] = false; this.holeCount[i] = 0;
    const jobs = [];
    const tx = 0, tz = 0.15;
    meshes.forEach((mesh, k) => {
      const sx = mesh.position.x, sz = mesh.position.z, sy = mesh.position.y;
      const yaw0 = mesh.userData.yaw || 0;
      jobs.push(this.tw.add({
        dur: 280, delay: k * 60, ease: easeIn,
        onUpdate: (p) => {
          mesh.position.set(lerp(sx, tx, p), sy + Math.sin(Math.PI * p) * 0.05, lerp(sz, tz, p));
          mesh.scale.setScalar(1 - 0.85 * p);
          mesh.rotation.set(-Math.PI / 2, yaw0 + p * 0.9, 0);
        },
        onComplete: () => this.cards.releaseCard(mesh),
      }));
    });
    await Promise.all(jobs);
  }

  _clearBoard() {
    for (const m of this.boardMeshes) this.cards && this.cards.releaseCard(m);
    this.boardMeshes = []; this.board = [];
  }

  async dealBoard(boardCards) {
    if (!this.table || !this.cards || !boardCards) return;
    if (boardCards.length < this.board.length) this._clearBoard();
    const newCards = boardCards.slice(this.board.length);
    if (!newCards.length) { this.board = boardCards.slice(); return; }
    const deck = this._dealOrigin(); const fy = TABLE.feltY;
    const useCam = this.dynamic && this.mode === 'table' && !this._eventCam;
    if (useCam) { this._eventCam = true; this._dynPlate(null); this._hideLabels(); this._setHair('wide', this.dealerOn ? 'dealer' : -1, 'close'); }
    if (this.dealerOn) this.dealerSpeak('deal');
    if (useCam) await this._camGo(this._boardCamGoal(), 8.5, 520);
    const jobs = [];
    const newMeshes = [];
    this._sfx('deal');
    const per = useCam ? 150 : 140;
    const flipDur = useCam ? 300 : 260;
    for (let k = 0; k < newCards.length; k++) {
      const slot = this.board.length + k;
      const dst = this.table.boardPos(slot);
      const mesh = this.cards.createCard(newCards[k]);
      this.cards.group.add(mesh);
      const dy = fy + CARD_T * 0.5 + 0.0035;
      this._setCardTilt(mesh, Math.PI / 2, 0.3, deck.x, deck.y, deck.z);
      mesh.scale.setScalar(0.9);
      newMeshes.push(mesh);
      const delay = k * per;
      // land face-down
      jobs.push(this.tw.add({
        dur: 330, delay, ease: easeOut,
        onUpdate: (p) => {
          mesh.position.set(lerp(deck.x, dst.x, p), lerp(deck.y, dy, p) + Math.sin(Math.PI * p) * 0.22, lerp(deck.z, dst.z, p));
          mesh.rotation.set(Math.PI / 2, (1 - p) * 0.3, 0);
          mesh.scale.setScalar(0.9 + 0.1 * p);
        },
        onComplete: () => { mesh.position.set(dst.x, dy, dst.z); mesh.rotation.set(Math.PI / 2, 0, 0); mesh.scale.setScalar(1); this._sfx('deal'); },
      }));
      // then the dealer turns it face-up (lifted & upright mid-flip) straight after it lands
      jobs.push(this.tw.add({
        dur: flipDur, delay: delay + 290, ease: easeInOut,
        onUpdate: (p) => {
          mesh.rotation.set(lerp(Math.PI / 2, -Math.PI / 2, p), 0, 0);
          const lift = Math.sin(Math.PI * p);
          mesh.position.set(dst.x, dy + lift * 0.11, dst.z + lift * 0.02);
          mesh.scale.setScalar(1 + 0.1 * lift);
        },
        onComplete: () => { mesh.rotation.set(-Math.PI / 2, 0, 0); mesh.position.set(dst.x, dy, dst.z); mesh.scale.setScalar(1); this._sfx('flip'); },
      }));
    }
    this.boardMeshes.push(...newMeshes);
    this.board = boardCards.slice();
    await Promise.all(jobs);
    if (useCam) {
      await this.tw.wait(260);
      await this._camGo(this._heroGoal(), 5.2, 950);
      this._showLabels(); this._presetHair('hero');
      this._eventCam = false; this.dynTimer = Math.max(this.dynTimer, 3.2);
    }
  }

  // ------------------------------------------------------------- chips -------
  _chipOrigin(i) {
    const n = this.seatCount, th = seatAngle(i, n);
    if (i === 0) return { x: 0.64, z: 0.62 };
    return { x: 0.86 * TABLE.aFelt * Math.sin(th), z: 0.86 * TABLE.bFelt * Math.cos(th) };
  }

  _syncPot() {
    if (!this.table || !this.chips) return;
    if (this.potStack) { this.chips.group.remove(this.potStack); this.potStack = null; }
    if (this.potAmount > 0.0001) {
      const pp = this.table.potPos();
      const g = new THREE.Group();
      const amt = this.potAmount;
      if (amt >= 90) {
        // big pot: a cluster of stacks like a real pot (largest at the back, change in front)
        const parts = amt >= 600 ? [0.5, 0.3, 0.2] : [0.6, 0.4];
        const offs = parts.length === 3 ? [[-0.115, 0.02], [0.115, 0.035], [0.0, -0.105]] : [[-0.075, 0.0], [0.08, 0.02]];
        parts.forEach((fr, k) => {
          const st = this.chips.createStack(Math.max(1, Math.round(amt * fr)), { seed: 7 + k * 3, maxChips: 16 });
          st.position.set(pp.x + offs[k][0], TABLE.feltY + 0.002, pp.z + offs[k][1]);
          st.rotation.y = k * 1.1;
          g.add(st);
        });
      } else {
        const st = this.chips.createStack(amt, { seed: 7, maxChips: 18 });
        st.position.set(pp.x, TABLE.feltY + 0.002, pp.z);
        g.add(st);
      }
      this.chips.group.add(g);
      this.potStack = g;
      this.table.setPotLabel('Pot ' + formatChips(this.potAmount));
    } else {
      this.table.setPotLabel(null);
    }
  }

  setPot(amount) {
    this.potAmount = Math.max(0, Number(amount) || 0);
    this._syncPot();
  }

  async bet(seatIndex, toAmount) {
    const i = +seatIndex;
    if (!this.table || !this.chips || i < 0 || i >= this.seatCount || !this.seats[i]) return;
    const prev = this.bets[i];
    if (prev) {
      // send the old bet back toward the player before pushing the new total
      const st = prev.stack; const sx = st.position.x, sz = st.position.z;
      const og = this._chipOrigin(i);
      await this.tw.add({
        dur: 160, ease: easeIn,
        onUpdate: (p) => { st.position.set(lerp(sx, og.x, p), TABLE.feltY + 0.002, lerp(sz, og.z, p)); st.scale.setScalar(1 - 0.6 * p); },
        onComplete: () => { this.chips.group.remove(st); },
      });
      this.bets[i] = null;
    }
    const amt = Number(toAmount) || 0;
    if (amt <= 0) { this.table.setBetLabel(i, null); return; }
    const bp = this.table.betPos(i);
    const og = this._chipOrigin(i);
    const st = this.chips.createStack(amt, { seed: i * 3 + 2 });
    st.position.set(og.x, TABLE.feltY + 0.02, og.z);
    this.chips.group.add(st);
    this.bets[i] = { stack: st, amount: amt };
    this.table.setBetLabel(i, null);
    this._chips(amt);
    await this.tw.add({
      dur: 360, ease: easeOut,
      onUpdate: (p) => {
        st.position.set(lerp(og.x, bp.x, p), TABLE.feltY + 0.002 + Math.sin(Math.PI * p) * 0.035, lerp(og.z, bp.z, p));
      },
      onComplete: () => { st.position.set(bp.x, TABLE.feltY + 0.002, bp.z); this._chips(1); },
    });
    if (this.bets[i] && this.bets[i].stack === st) this.table.setBetLabel(i, formatChips(amt));
  }

  async collectBets() {
    if (!this.table || !this.chips) return;
    const jobs = []; let total = 0, any = false;
    const pp = this.table.potPos();
    for (let i = 0; i < this.seatCount; i++) {
      const b = this.bets[i]; if (!b) continue;
      any = true; total += b.amount; this.bets[i] = null;
      this.table.setBetLabel(i, null);
      const st = b.stack; const sx = st.position.x, sz = st.position.z;
      jobs.push(this.tw.add({
        dur: 430, delay: i * 22, ease: easeInOut,
        onUpdate: (p) => {
          st.position.set(lerp(sx, pp.x, p), TABLE.feltY + 0.002 + Math.sin(Math.PI * p) * 0.02, lerp(sz, pp.z, p));
          st.scale.setScalar(1 - 0.25 * p);
        },
        onComplete: () => { this.chips.group.remove(st); },
      }));
    }
    if (!any) return;
    this._chips(total);
    if (this.dealerOn) this.dealerSpeak('collect');
    await Promise.all(jobs);
    this.potAmount += total;
    this._syncPot();
    this._chips(2);
  }

  // Clean up the chip piles that landed on the winners' stack origins in the previous awardPot.
  _clearWinStacks() {
    if (!this._winStacks) { this._winStacks = []; return; }
    for (const g of this._winStacks) { if (g && g.parent) g.parent.remove(g); }
    this._winStacks.length = 0;
  }

  // Deterministic timing for the pot-award sweep (seconds). The chip sound gets exactly this length:
  // small pots ~0.75-0.9 s, big or split pots up to 2.0 s. Driven by the pot's chip breakdown.
  _winTiming(amount, winnerCount) {
    const winners = Math.max(1, winnerCount | 0);
    const share = amount / winners;
    const parts = chipBreakdown(share, 14);         // denomination piles of one winner's share (largest first)
    const piles = parts.length * winners;           // one flying pile per group per winner
    const visual = parts.reduce((sum, p) => sum + p.count, 0) * winners;
    const chipCount = Math.max(1, Math.min(1000, Math.round(visual + amount / 100)));   // "mass" for the sound + D
    const D = Math.round(Math.max(0.65, Math.min(2.0, 0.65 + 0.085 * Math.min(piles, 8) + 0.10 * Math.log2(1 + chipCount / 3))) * 100) / 100;
    return { winners, share, parts, piles, chipCount, D };
  }

  async awardPot(winnerSeats) {
    if (!this.table || !this.chips) return;
    const winners = (Array.isArray(winnerSeats) ? winnerSeats : [winnerSeats]).map(Number).filter((w) => Number.isFinite(w) && w >= 0 && w < this.seatCount && this.seats[w]);
    const amount = this.potAmount;
    if (amount <= 0.0001 || !winners.length) {
      if (this.potStack) { this.chips.group.remove(this.potStack); this.potStack = null; }
      this.potAmount = 0; this.table.setPotLabel(null);
      this._handActive = false;
      if (this.dynamic && !this._eventCam) { this._returnHero(4.4); this._presetHair('hero'); this.dynTimer = 5; }
      return;
    }
    const pp = this.table.potPos();
    const T = this._winTiming(amount, winners.length);
    const D = T.D, chipCount = T.chipCount;
    this.winInfo = { amount: Math.round(amount * 100) / 100, winners: winners.slice(), piles: T.piles, chipCount, D };
    if (this.potStack) { this.chips.group.remove(this.potStack); this.potStack = null; }
    this.table.setPotLabel(null);
    this.potAmount = 0;
    this._clearWinStacks();

    // ---- build the flying piles (one per breakdown group per winner, round-robin so split pots alternate) ----
    const baseY = TABLE.feltY + 0.002;
    // every pile must land within D: single-pile sweep nearly fills D, multi-pile sweeps stagger and the last lands at D
    let flight = Math.max(0.34, Math.min(0.95, 0.42 * D + 0.28));
    if (T.piles === 1) flight = Math.max(0.34, D * 0.93);
    flight = Math.min(flight, D * 0.92);
    const step = T.piles > 1 ? Math.max(0.03, Math.min(0.34, (D - flight) / (T.piles - 1))) : 0;   // per-pile stagger (s)
    const landY = new Map();
    const flights = []; let order = 0, lastLand = flight;
    for (let pi = 0; pi < T.parts.length; pi++) {
      for (let wi = 0; wi < winners.length; wi++) {
        const w = winners[wi], part = T.parts[pi];
        const og = this._chipOrigin(w);
        const g = this.chips._denomStack(part.denom, part.count, 11 + wi * 5 + pi * 3);
        const yOff = landY.get(w) || 0;
        landY.set(w, yOff + part.count * CHIP_H + 0.0006);
        const lx = og.x + Math.sin(pi * 2.1 + wi * 3.3) * 0.004, lz = og.z + Math.cos(pi * 1.7 + wi * 2.9) * 0.004;
        const sx = pp.x + (wi - (winners.length - 1) / 2) * 0.03, sz = pp.z + (pi % 2 ? 0.02 : -0.02);
        const delay = order * step;
        const spin = (wi % 2 ? -1 : 1) * (2.2 + 0.35 * pi);
        const arc = 0.20 + Math.min(0.34, 0.12 + Math.hypot(lx - sx, lz - sz) * 0.07);
        g.position.set(sx, baseY, sz);
        this.chips.group.add(g); this._winStacks.push(g);
        lastLand = Math.max(lastLand, delay + flight);
        order++;
        flights.push(this.tw.add({
          dur: flight * 1000, delay: delay * 1000, ease: easeInOut,
          onUpdate: (p) => {
            const a = Math.sin(Math.PI * p);
            g.position.set(sx + (lx - sx) * p, baseY + Math.sin(Math.PI * p) * arc + yOff * p * p, sz + (lz - sz) * p);
            g.rotation.set(a * 0.26, spin * p, a * 0.2 * (spin > 0 ? 1 : -1));
            const sc = 0.82 + 0.18 * Math.min(1, p * 1.25) + 0.06 * a;
            g.scale.set(sc, 0.9 + 0.1 * Math.min(1, p * 1.25), sc);
          },
          onComplete: () => { g.position.set(lx, baseY + yOff, lz); g.rotation.set(0, 0, 0); g.scale.setScalar(1); },
        }));
      }
    }

    // ---- sound: exactly D seconds, sized by the pot's chip count (feature-detected chipsynth; name fallback) ----
    let sndOk = false;
    try {
      if (this.audio && typeof this.audio.playChips === 'function') { this.audio.playChips(chipCount, { duration: D, tag: 'win' }); sndOk = true; }
    } catch (_) { sndOk = false; }
    if (!sndOk) this._sfx('chips_win');
    if (this.dealerOn) this.dealerSpeak('push');

    // ---- win close-up starts right away (arrives ~0.6 s) while the chips fly ----
    const useCam = this.dynamic && this.mode === 'table' && !this._eventCam && !!this.avatars[winners[0]];
    if (useCam) { this._eventCam = true; this._hideLabels(); this._dynPlate(winners[0]); this._setHair('wide', winners[0], 'close'); }
    const camP = useCam ? this._camGo(this._bustGoal(winners[0]), 6.2, 600) : null;

    await Promise.all(flights);
    const padMs = Math.round((D - lastLand) * 1000);            // make the presentation last exactly D
    if (padMs > 16) await this.tw.wait(padMs);
    if (camP) {
      await camP;
      await this.tw.wait(430);                                  // hold the winner close-up ~0.4 s after the last pile lands
      await this._camGo(this._heroGoal(), 5.0, 950);
      this._showLabels(); this._dynPlate(null); this._presetHair('hero'); this._eventCam = false;
    } else if (this.dynamic && this.mode === 'table') {
      this._returnHero(4.4); this._presetHair('hero');
    }
    this._handActive = false;
    this.dynTimer = Math.max(this.dynTimer, 5.0); // idle on the hero view until the next hand is dealt
  }

  // ------------------------------------------------------------- avatars -----
  async act(seatIndex, action) {
    const i = +seatIndex;
    const av = this.avatars[i];
    if (!this.table || !av) return;
    const map = { fold: 'fold', check: 'check', call: 'call', raise: 'raise', allin: 'allin', win: 'win', lose: 'lose', show: 'show', think: 'think' };
    let name = map[action] || 'check';
    const ms = av.playAction(name) || 800;
    const sfxMap = { fold: 'fold', check: 'knock', call: 'call', raise: 'raise', allin: 'raise', win: 'win', lose: 'lose', show: null, think: null };
    if (sfxMap[name]) this._sfx(sfxMap[name]);
    if (this._handActive) this._actedThisHand = (this._actedThisHand || 0) + 1;
    if (this.dynamic && this._handActive && !this._eventCam && this.mode === 'table' && i !== 0 && this._actedThisHand === 1) {
      // PKR-style: after a bot acts (and only while a hand is live) the director may cut to that player
      const s = this.seatCount, p = seatPos(i, s), r = Math.hypot(p.x, p.z) || 1;
      const h = av.getHeadWorldPos(new THREE.Vector3());
      const dxp = -p.x / r, dzp = -p.z / r, side = (i % 2 ? -1 : 1);
      const yaw = Math.atan2(dxp, dzp) + side * (0.20 + this._rand() * 0.18);
      this.camGoal = { tx: h.x + dxp * 0.05, ty: h.y + 0.05, tz: h.z + dzp * 0.05, yaw, pitch: 0.11 + this._rand() * 0.10, dist: 1.5 + this._rand() * 0.3, fov: 31 };
      this.camK = 2.6; this._dynPlate(i); this.dynLastKind = 'avatar'; this.dynLastSeat = i; this._setHair('wide', i, 'close');
      this.dynTimer = 2.6 + Math.random() * 1.6;
    }
    await this.tw.wait(ms);
  }

  async emote(seatIndex, emoteId) {
    const i = +seatIndex;
    const av = this.avatars[i];
    if (!this.table || !av) return;
    const id = EMOTE_BY_ID[emoteId] ? emoteId : 'goodhand';
    av.emote(id);
    this._sfx('emote');
    await this.tw.wait(2200);
  }

  say(seatIndex, text, secs = 4) {
    const av = this.avatars[+seatIndex];
    if (!av) return;
    av.say(text, secs);
  }

  // ------------------------------------------------------------- frame loop --
  _tick(now) {
    this._raf = requestAnimationFrame(this._tick);
    let dt = (now - this._last) / 1000;
    this._last = now;
    if (!(dt > 0)) dt = 0.0001;
    const dtReal = Math.min(dt, 0.05);
    const simDt = dtReal * this.speed;

    this.renderer.info.reset();
    // fps meter
    this._frames++; this._fpsT += dtReal;
    if (this._fpsT >= 0.5) { this.fps = Math.round(this._frames / this._fpsT); this._frames = 0; this._fpsT = 0; }

    if (this.mode === 'none') { this.renderer.render(this.scene, this.camera); return; }

    this.tw.update(simDt * 1000);

    if (this.camFill) {
      const fi = this.mode === 'table' ? (this._eventCam || (this.camGoal && this.camGoal.dist < 3.2) ? 1.15 : 0.85) : this.mode === 'wardrobe' ? 0.55 : 0;
      this.camFill.intensity = fi;
      if (fi > 0) { const c = this.camera.position; this.camFill.position.set(c.x + 0.22, c.y + 0.42, c.z - 0.15); }
    }
    if (this.mode === 'table' && this.table) {
      if (this.room) this.room.update(simDt, dtReal);
      this.table.update(simDt);
      for (let i = 0; i < this.avatars.length; i++) { const av = this.avatars[i]; if (av) av.update(simDt, dtReal); }
      if (this._dealerAvatar) this._dealerAvatar.update(simDt, dtReal);
      if (this.dynamic && !this._eventCam && this._handActive) {
        this.dynTimer -= dtReal;
        if (this.dynTimer <= 0) { this._nextDynShot(); this.dynTimer = 4.2 + Math.random() * 3.8; }
      }
      this._updateCamera(dtReal);
      this._render();
    } else if (this.mode === 'wardrobe' && this.wardrobe) {
      if (this.wardrobe.room) this.wardrobe.room.update(simDt, dtReal);
      if (this.wardrobe.avatar) {
        const av = this.wardrobe.avatar;
        av.root.rotation.y = this.wardrobeYaw;
        av.update(simDt, dtReal);
      }
      this._updateCamera(dtReal);
      this._render();
    }
  }

  // ------------------------------------------------------------- test API ----
  renderNow() {
    this.renderer.info.reset();
    if (this.mode === 'table' && this.room) {
      this._applyCamera();
      this.camera.updateMatrixWorld(true);
      this.scene.updateMatrixWorld(true);
    }
    this._render();
  }

  getDebugInfo() {
    const avatars = this.mode === 'table' ? this.avatars.filter(Boolean).length : (this.mode === 'wardrobe' && this.wardrobe && this.wardrobe.avatar ? 1 : 0);
    return {
      mode: this.mode, roomId: this.roomId, seatCount: this.seatCount, ready: !!this.ready,
      avatars, fps: this.fps, quality: this.quality, dynamic: this.dynamic, speed: this.speed,
      drawCalls: this.renderer.info.render.calls, triangles: this.renderer.info.render.triangles,
      fourColor: this.fourColor, pot: this.potAmount, potVisible: !!(this.potStack && this.potStack.parent), preset: this.preset || null, win: this.winInfo || null,
      dealer: !!this.dealerOn, dealerReady: !!this._dealerAvatar, post: this.postStatus, postActive: this._postActive(), eventCam: !!this._eventCam,
      avatar: this._avatarAssetsReady ? 'seat-v2' : 'loading', avatarError: this._avatarError || null, hair: this._hairState ? `${this._hairState.mode}${this._hairState.focus !== -1 ? ':' + this._hairState.focus : ''}` : null, camera: { yaw: +this.camState.yaw.toFixed(2), pitch: +this.camState.pitch.toFixed(2), dist: +this.camState.dist.toFixed(2), fov: +this.camState.fov.toFixed(1) },
    };
  }

  dispose() {
    cancelAnimationFrame(this._raf);
    if (this._dealerAvatar) { this.scene.remove(this._dealerAvatar.root); this._dealerAvatar.dispose(); this._dealerAvatar = null; }
    if (this.table) this._clearTable();
    if (this.wardrobe) this._hideWardrobe();
    if (this.composer) { try { this.composer.dispose(); } catch (_) {} this.composer = null; }
    this.renderer.dispose();
  }
}

export { TABLE, formatChips };
