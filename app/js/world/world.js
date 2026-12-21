// PKR world — PKRWorld: owns the renderer, rAF loop, rooms, table, cards, chips,
// avatars, camera rig, dynamic director, pointer orbit and the public 3D contract.
import * as THREE from '../../vendor/three/three.module.js';
import { buildRoom } from './rooms.js';
import { preloadLogos, makeTex, cardHighlightTexture, cardHighlightGlowTexture } from './textures.js';
import { Table3D, TABLE, seatPos, seatFacing, seatAngle, feltSpotFor, formatChips } from './table3d.js';
import { Cards3D, CARD_T, CARD_W, CARD_H } from './cards3d.js';
import { Chips3D, chipBreakdown, CHIP_H } from './chips3d.js';
import { Avatar } from './avatar.js';
import { validateAvatarConfig, defaultAvatarConfig, EMOTE_BY_ID, botPersonaLook, lookSignature } from './avatarData.js';
import { BOTS as BOT_ROSTER } from '../engine/botData.js';
import { ensureAvatarAssets, avatarAssets } from './seat/avatarAssets.js';
import { reserveSpot, betSpot, holeCardSpot, feltLayout } from './anim/tablefit.js';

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
// G19: the tournament hall uses a much calmer, near-centred framing (the PKR video's ballroom table sits almost
// centred; the compact MTT HUD leaves the right column narrow enough for a 3.5% shift instead of 9.5%).
export const HUD_VIEW_SHIFT_TMT = { x: 0.035, y: 0.03 };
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
// G19: tournament hall default camera — slightly lower pitch (~45° like the reference frame f_0141 instead of
// 49°) with the whole table, avatars, board and stacks inside the centred safe area.
const TMT_CAM_PRESETS = {
  hero: {
    6:  { tx: 0, ty: 0.80, tz: -0.26, yaw: 0.0, pitch: 0.78, dist: 6.10, fov: 42 },
    10: { tx: 0, ty: 0.80, tz: -0.26, yaw: 0.0, pitch: 0.78, dist: 6.74, fov: 42 },
  },
};
function presetFor(name, seatCount, roomId) {
  const p = (roomId === 'tournament' && TMT_CAM_PRESETS[name]) ? TMT_CAM_PRESETS[name] : CAM_PRESETS[name];
  if (!p) return null;
  return p[seatCount > 6 ? 10 : 6] || p[6];
}
const WARDROBE_CAM = { tx: 0.66, ty: 1.048, tz: 0.0, yaw: 0.0, pitch: 0.03, dist: 3.0, fov: 42 };

// Dealer sits at the top-centre of the table on the far long side, directly opposite the hero
// camera (the seat layout keeps the top-centre slot free for him). Verified inside the HUD-safe framing.
// Position lives in the canonical TABLE spec (table3d.js) so the collider and chair agree.
const DEALER_SPOT = { x: 0, z: -1.54 };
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

const SOCIAL_EMOTES = { applaud: 1, thanks: 1, laugh: 1, shipit: 1, party: 1, GG: 1 };
const BOT_NAME_SET = new Set((BOT_ROSTER || []).map((b) => b.name));
const BOT_INDEX = new Map((BOT_ROSTER || []).map((b, i) => [b.name, i]));

export class PKRWorld {
  constructor(canvas, audio) {
    this.canvas = canvas;
    this.audio = audio || {};
    this.speed = 1;
    this.quality = 'high';
    this.fourColor = false;
    this._chipFmt = null;             // optional session formatter for every world-drawn amount (setChipFormatter)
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
    this._boardHighlight = []; this._boardHalos = []; this._boardHaloMat = null; this._boardHaloGeo = null;
    this._boardHaloGlowGeo = null; this._boardGlow = null; this._haloT = 0; this._seatScrV = null; this._boardDim = new Map();
    this.bets = []; this._betDebit = []; this.reserves = []; this.potStack = null; this.potAmount = 0;
    this.dealer = -1; this.activeSeat = -1;
    this.dynamic = false; this.dynTimer = 0; this.dynLastKind = ''; this.dynLastSeat = -1;
    this.wardrobe = null; this.wardrobeYaw = 0.16;
    this.dealerOn = false; this._dealerAvatar = null; this._dealerSeatCount = 0;
    this._avatarAssetsReady = false; this._avatarError = null; this._hairState = null;
    this._eventCam = false; this._handActive = false; this._handEndedAt = -1e9; this.composer = null; this._Post = null; this.postStatus = 'pending'; this._postTried = false;
    this._composerKey = ''; this.bloomPass = null; this.vignettePass = null;

    this._applyQualitySettings();
    this._kickPost();
    // world-space layer for speech bubbles (avatars draw their bubbles here so world can clamp them into the viewport)
    this.bubbleLayer = new THREE.Group(); this.bubbleLayer.name = 'bubbles'; this.scene.add(this.bubbleLayer);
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
    this._clampBubbles();
    this._clampBetLabels();
    if (this._postActive()) { this._resizeComposer(); this.composer.render(); }
    else this.renderer.render(this.scene, this.camera);
  }

  // Speech bubbles live in this.bubbleLayer (world space) so they can be clamped into the viewport:
  // whatever the camera does (close-up, oblique, returning), the whole bubble quad stays in frame with a margin,
  // shrinks if it would be too large in a tight close-up, stays billboarded above the head when there is room
  // (QA issue 3b: an emote bubble was clipped at the top edge during a director close-up).
  _clampBubbles() {
    const list = [];
    if (this.mode === 'table') {
      if (this.avatars) for (const av of this.avatars) if (av && av.bubbleVisible) list.push(av);
      if (this._dealerAvatar && this._dealerAvatar.bubbleVisible) list.push(this._dealerAvatar);
    } else if (this.mode === 'wardrobe' && this.wardrobe && this.wardrobe.avatar && this.wardrobe.avatar.bubbleVisible) list.push(this.wardrobe.avatar);
    if (!list.length) return;
    const cam = this.camera;
    cam.updateMatrixWorld(true);
    const inv = this._bubInv || (this._bubInv = new THREE.Matrix4());
    inv.copy(cam.matrixWorld).invert();
    const v = this._bubV || (this._bubV = new THREE.Vector3());
    const tanH = Math.tan((cam.fov * Math.PI / 180) / 2), asp = cam.aspect || 1.6;
    // the table camera uses a HUD view offset (setViewOffset): the projected image is shifted by this much in NDC
    const vw = cam.view;
    // (a lens shift like ours moves the image content left/up: projected ndc = raw ndc + off)
    const offX = (vw && vw.enabled) ? (-2 * vw.offsetX / vw.fullWidth) : 0;
    const offY = (vw && vw.enabled) ? (2 * vw.offsetY / vw.fullHeight) : 0;
    const M = 0.035;                          // NDC margin to the viewport edge
    const MAX_HALF_W = 0.30, MAX_FULL_H = 0.40;   // cap bubble size in NDC (tight close-ups)
    for (const av of list) {
      const sp = av.bubble; if (!sp) continue;
      if (!sp.userData.base) sp.userData.base = { w: sp.scale.x, h: sp.scale.y };
      const base = sp.userData.base;
      const p = sp.position;
      v.copy(p).applyMatrix4(inv);
      const depth = -v.z;
      if (!(depth > 0.12) || !sp.material) { if (sp.material) sp.material.opacity = 0; continue; }
      if (sp.material.opacity !== 1) sp.material.opacity = 1;
      const rawHalfW = (base.w / 2) / (depth * tanH * asp), rawFullH = base.h / (depth * tanH);
      const f = Math.min(1, MAX_HALF_W / Math.max(1e-4, rawHalfW), MAX_FULL_H / Math.max(1e-4, rawFullH));
      if (f < 1) sp.scale.set(base.w * f, base.h * f, 1); else if (sp.scale.x !== base.w) sp.scale.set(base.w, base.h, 1);
      const halfW = rawHalfW * f, fullH = rawFullH * f;
      const nx = v.x / (depth * tanH * asp) + offX, ny = v.y / (depth * tanH) + offY;
      let cx = Math.max(-1 + M + halfW, Math.min(1 - M - halfW, nx));
      let cy = Math.max(-1 + M, Math.min(1 - M - fullH, ny));
      // FACE EXCLUSION: project the head box (head bone ± half sizes in screen space) and never cover mouth/chin
      const hb = av.head || (av.actor && av.actor.bones ? av.actor.bones.get('Bip01_Head') : null);
      if (hb) {
        const e = inv.elements;
        const rv = this._bubR || (this._bubR = new THREE.Vector3()), uv = this._bubU || (this._bubU = new THREE.Vector3()), hc = this._bubH || (this._bubH = new THREE.Vector3()), q = this._bubP || (this._bubP = new THREE.Vector3());
        rv.set(e[0], e[4], e[8]); uv.set(e[1], e[5], e[9]);
        hb.getWorldPosition(hc); hc.y += 0.035;                       // head bone sits at the skull base; a bit higher = face centre
        q.copy(hc).project(cam); const hx = q.x, hy = q.y;
        if (!(q.z > 1 || q.z < -1)) {
          q.copy(hc).addScaledVector(rv, 0.125).project(cam); const hw2 = Math.max(0.02, Math.abs(q.x - hx));
          q.copy(hc).addScaledVector(uv, 0.155).project(cam); const hh2 = Math.max(0.03, Math.abs(q.y - hy));
          const hx0 = hx - hw2, hx1 = hx + hw2, hy0 = hy - hh2 * 0.92, hy1 = hy + hh2;   // chin a little above the box bottom
          const mm = 0.012;
          const hit = (bx, by) => (bx + halfW > hx0 - mm && bx - halfW < hx1 + mm && by + fullH > hy0 - mm && by < hy1 + mm);
          if (hit(cx, cy)) {
            const cands = [[Math.min(1 - M - halfW, hx1 + mm + halfW), cy], [Math.max(-1 + M + halfW, hx0 - mm - halfW), cy], [cx, Math.min(1 - M - fullH, hy1 + mm)], [cx, Math.max(-1 + M, hy0 - mm - fullH)]];
            let bC = null, bD = 1e9;
            for (const c2 of cands) {
              const tx = c2[0], ty = c2[1];
              if (tx + halfW > 1 - M + 1e-4 || tx - halfW < -1 + M - 1e-4 || ty < -1 + M - 1e-4 || ty + fullH > 1 - M + 1e-4) continue;   // must stay in frame
              if (hit(tx, ty)) continue;
              const dd = Math.abs(tx - cx) + Math.abs(ty - cy);
              if (dd < bD) { bD = dd; bC = [tx, ty]; }
            }
            if (bC) { cx = bC[0]; cy = bC[1]; }
            else { cx = (cx >= hx) ? Math.min(1 - M - halfW, hx1 + mm + halfW) : Math.max(-1 + M + halfW, hx0 - mm - halfW); }   // last resort: beside the head
          }
        }
      }
      if (Math.abs(cx - nx) > 1e-4 || Math.abs(cy - ny) > 1e-4) {
        v.set((cx - offX) * depth * tanH * asp, (cy - offY) * depth * tanH, -depth);
        cam.localToWorld(v);
        sp.userData.clamped = true;
        sp.position.copy(v);
      } else sp.userData.clamped = false;
      // a clamped bubble is pulled off the head into open screen space: draw it over the scene (no depth fight with the body)
      if (sp.material.depthTest === sp.userData.clamped) sp.material.depthTest = !sp.userData.clamped;
      sp.userData.dbg = { nx: +nx.toFixed(3), ny: +ny.toFixed(3), cx: +cx.toFixed(3), cy: +cy.toFixed(3), halfW: +halfW.toFixed(3), fullH: +fullH.toFixed(3), offX: +offX.toFixed(3), offY: +offY.toFixed(3), depth: +depth.toFixed(2) };
    }
  }

  // keep the floating bet labels inside the frame (hero close-ups / pot cam): only when their anchor is roughly in view
  _clampBetLabels() {
    if (!this.table || !this.table.betLabels || this._labelsHidden) return;
    const cam = this.camera, tanH = Math.tan((cam.fov * Math.PI / 180) / 2), asp = cam.aspect || 1.6;
    const vw = cam.view; const offX = (vw && vw.enabled) ? (-2 * vw.offsetX / vw.fullWidth) : 0, offY = (vw && vw.enabled) ? (2 * vw.offsetY / vw.fullHeight) : 0;
    const inv = this._bubInv || (this._bubInv = new THREE.Matrix4()); inv.copy(cam.matrixWorld).invert();
    const v = this._bubV || (this._bubV = new THREE.Vector3()); const M = 0.02;
    for (const bl of this.table.betLabels) {
      const sp = bl.sprite; if (!sp.visible) continue;
      const base = sp.userData.base || (sp.userData.base = { w: sp.scale.x, h: sp.scale.y });
      if (!sp.userData.bp) sp.userData.bp = sp.position.clone();
      v.copy(sp.userData.bp).applyMatrix4(inv); const depth = -v.z; if (!(depth > 0.15)) continue;
      const nx = v.x / (depth * tanH * asp) + offX, ny = v.y / (depth * tanH) + offY;
      if (Math.abs(nx) > 1.3 || Math.abs(ny) > 1.3) { sp.position.copy(sp.userData.bp); continue; }
      const halfW = (base.w / 2) / (depth * tanH * asp), fullH = base.h / (depth * tanH);
      const cx = Math.max(-1 + M + halfW, Math.min(1 - M - halfW, nx)), cy = Math.max(-1 + M, Math.min(1 - M - fullH, ny));
      if (Math.abs(cx - nx) > 1e-4 || Math.abs(cy - ny) > 1e-4) { v.set((cx - offX) * depth * tanH * asp, (cy - offY) * depth * tanH, -depth); cam.localToWorld(v); sp.position.copy(v); }
      else sp.position.copy(sp.userData.bp);
    }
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
    const sh = this.roomId === 'tournament' ? HUD_VIEW_SHIFT_TMT : HUD_VIEW_SHIFT;
    const ox = useShift ? sh.x * w : 0;
    const oy = useShift ? sh.y * h : 0;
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
    const p = typeof preset === 'string' ? presetFor(preset, this.seatCount, this.roomId) : preset;
    if (!p) return;
    this.camGoal = { tx: p.tx, ty: p.ty, tz: p.tz, yaw: p.yaw, pitch: p.pitch, dist: p.dist, fov: p.fov };
    if (instant) this.camState = { ...this.camGoal };
  }

  setCameraPreset(name) {
    if (!CAM_PRESETS[name] || this.mode !== 'table') return;
    this._socialEnd(false);
    if (typeof name === 'string') this.preset = name;
    if (this.dynamic) this.setDynamicCamera(false);
    this.camK = 4.0;
    this._setCamGoal(name);
    this.preset = name;
    this._presetHair(name);
  }

  setDynamicCamera(on) {
    this._socialEnd(false);
    this.dynamic = !!on && this.mode === 'table';
    if (this.dynamic) {
      // when the director is switched on mid-hand it starts gently; before a hand it waits for the deal
      this.dynTimer = this._handActive ? (this._heroTurn ? 6.0 : 0.9) : 4.0; this.camK = 2.2;
      if (this._heroTurn) this._returnHero(8.0);
    } else {
      this.camK = 4.0; this._dynPlate(null);
      if (!this._eventCam) { this._presetHair(this.preset || 'hero'); if (this._handActive) this._returnHero(4.0); }
    }
  }
  _returnHero(k = 4.2) { const p = presetFor('hero', this.seatCount, this.roomId); if (p) { this.camGoal = { ...p }; this.camK = k; } }
  /** end a temporary social cam: restore the exact previous camera goal (only if nobody else took the camera meanwhile) */
  _socialEnd(restore = true) {
    const sc = this._socialCam; if (!sc) return; this._socialCam = null;
    if (restore && this.camGoal === sc.goal && sc.saved && sc.saved.goal) { this.camGoal = { ...sc.saved.goal }; this.camK = 4.6; if (!this._eventCam) this._presetHair(sc.saved.preset || this.preset || 'hero'); }
    if (this._dynPlateSeat === sc.seat && !this._eventCam) this._dynPlate(null);
  }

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
    if (this._heroTurn) return;   // the hero is deciding: keep the overview pinned (QA issue 2)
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
      if (typeof window !== 'undefined' && window.pkrAPI && window.pkrAPI.log) window.pkrAPI.log(`[world] dyn ${kind} seat=${this.dynLastSeat} hand=${this._handActive} active=${this.activeSeat} heroTurn=${this._heroTurn}`);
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
  _heroGoal() { return { ...presetFor('hero', this.seatCount, this.roomId) }; }
  _camSettled() {
    const s = this.camState, g = this.camGoal;
    const e = (Math.abs(s.tx - g.tx) + Math.abs(s.ty - g.ty) + Math.abs(s.tz - g.tz)) / Math.max(0.25, g.dist)
      + Math.abs(s.dist - g.dist) / Math.max(0.4, g.dist) + Math.abs(s.yaw - g.yaw) + Math.abs(s.pitch - g.pitch) + Math.abs(s.fov - g.fov) * 0.02;
    return e < 0.07;
  }
  async _camGo(goal, k = 6.0, maxMs = 700) {
    if (this._socialCam) this._socialEnd(false);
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
  _safeAction(av, name, opts) { try { return av.playAction(name, opts) || 0; } catch (_) { return 0; } }

  // yaw (+ = to the avatar's left) / pitch (down) toward a world point from seat i
  _lookTo(i, tx, tz, ty = 0.9) {
    const av = this.avatars[i]; if (!av) return { yaw: 0, pitch: 0.1 };
    const p = av.root.position, rot = av.root.rotation.y;
    const dx = tx - p.x, dz = tz - p.z;
    const c = Math.cos(rot), s2 = Math.sin(rot);
    const lx = dx * c - dz * s2, lz = dx * s2 + dz * c;
    const yaw = Math.atan2(lx, lz);
    const headY = 1.26;
    const pitch = Math.atan2(headY - ty, Math.max(0.3, Math.hypot(dx, dz)));
    return { yaw, pitch };
  }
  // default emote receiver: the last hand winner (if public and not the emoter), else the table centre
  _emoteTarget(seat, targetSeat) {
    let t = Number.isFinite(+targetSeat) ? +targetSeat : -1;
    if (!(t >= 0 && t < this.seatCount && this.avatars[t]) || t === seat) {
      t = (this.winInfo && this.winInfo.winners && this.winInfo.winners.length && this.winInfo.winners[0] !== seat && this.seats[this.winInfo.winners[0]]) ? this.winInfo.winners[0] : -1;
    }
    if (t >= 0 && this.avatars[t] && t !== seat) { const p = this.avatars[t].root.position; return { seat: t, ...this._lookTo(seat, p.x, p.z, 1.1) }; }
    return { seat: -1, ...this._lookTo(seat, 0, 0, 0.8) };
  }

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
    return { tx: 0.02, ty: 0.78, tz: TABLE.boardZ + 0.07, yaw: 0.28, pitch: 0.30, dist: 1.74, fov: 33 };
  }
  // G19: result/winner shot — wider "showdown" frame like the PKR video (board, pot, both hands and the winner
  // stay in frame); no more face bust that pushes the royal-flush board out of view.
  _bustGoal(i) {
    const d = this._seatDir(i);
    const side = (i % 2 ? -1 : 1), n = this.seatCount || 6;
    const yaw = Math.atan2(d.dx, d.dz) * 0.30 + side * 0.16;
    return { tx: 0, ty: 0.82, tz: -0.02, yaw, pitch: 0.60, dist: n > 6 ? 4.70 : 4.25, fov: 38 };
  }

  async peekCards(seatIndex) {
    const i = +seatIndex;
    const av = this.avatars[i];
    if (!this.table || !av) return;
    const token = this._handToken || 0;
    const actMs = Math.max(650, this._safeAction(av, 'peek') || 0) || 900;
    if (!this.dynamic || this.mode !== 'table') { this._sfx('flip'); await this.tw.wait(actMs); return; }
    if (this._eventCam) { await this.tw.wait(actMs); return; }
    this._eventCam = true; this._dynPlate(null); this._hideLabels(); this._setHair('wide', i, 'close');
    const goal = this._peekGoal(i);
    await this._camGo(goal, 7.5, 620);
    if (this._stale(token)) { this._restoreView(); return; }
    this._sfx('flip');
    await this.tw.wait(Math.max(1200, actMs));
    if (this._stale(token)) { this._restoreView(); return; }
    await this._camGo(this._heroGoal(), 5.2, 950);
    if (this._stale(token)) { this._restoreView(); return; }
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
      const av = new Avatar(cfg, { pose: 'sit', dealer: true, seatIndex: -1, seatCount: n, phase: 0.29, bubbleRoot: this.bubbleLayer });
      av.onCue = (name) => this._sfx(name);
      av.root.position.set(sp.x, 0, sp.z); av.root.rotation.y = facing;
      av.layoutSeat();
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
    this._disposeBoardHalo();
    this._boardDim = new Map();
    this._boardHighlight = []; this._boardHalos = [];
    this.room = null; this.roomGroup = null; this.table = null; this.cards = null; this.chips = null;
    this.avatars = []; this.seats = []; this.stacks = [];
    this.holeCards = []; this.holeFaceUp = []; this.holeCount = [];
    this.board = []; this.boardMeshes = []; this.bets = []; this.reserves = []; this.potStack = null; this.potAmount = 0;
    this._winStacks = []; this.winInfo = null;
    this._heroTurn = false; this._handToken = 0; this._lastHandToken = 0;
    // feature flags for the UI (replace source-regex detection)
    this.capabilities = { socialCam: true, trickProps: true, bubbleFaceAvoid: true, labelClamp: true, ikAggregate: true, seatAvatars: 'seat-v2', animation: 'procedural-tracks', emotes: 16, emoteTarget: true, presentLook: ['hair', 'top', 'lower', 'face', 'voice', 'trick', 'model'], standingWardrobe: true, reserveStacks: true, chipFlow: 'single-push', betAct: true, awardAmounts: true, resetHand: 'clearHand', delayedAnimGuard: true, testGate: true, hairDetail: true, holdEnd: true, revealHole: true, anonymousBacks: true };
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

  showTable(roomId, seatCount, opts = {}) {
    if (!this._avatarAssetsReady) return this.ensureAvatarAssets().then(() => this.showTable(roomId, seatCount, opts));
    // Tournament / Sit & Go tables play in the bright tournament hall by default (G20); an explicit room still wins
    // unless the caller passes { kind } — the lobby/tableSession can also pass roomId 'tournament' directly.
    const kind = String((opts && opts.kind) || '').toLowerCase();
    if (kind === 'mtt' || kind === 'sng' || roomId === 'mtt' || roomId === 'sng') roomId = 'tournament';
    roomId = ['apartment', 'lounge', 'casino', 'tournament'].includes(roomId) ? roomId : 'lounge';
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
    // bet spots on the felt (collision-checked layout in anim/tablefit.js; table3d.js stays untouched). The active
    // ring and bet-labels read table.betPos(), so wrapping it keeps ring, labels and chip stacks on the same spot.
    this.table.betPos = (i) => betSpot(i, n);
    this.scene.add(this.table.group);
    this.table.fx.add(this.chips.group);
    this.table.fx.add(this.cards.group);
    this.seats = new Array(n).fill(null);
    this.stacks = new Array(n).fill(null);
    this.avatars = new Array(n).fill(null);
    this.holeCards = Array.from({ length: n }, () => []);
    this.holeFaceUp = new Array(n).fill(false);
    this.holeCount = new Array(n).fill(0);
    this.bets = new Array(n).fill(null); this._betDebit = new Array(n).fill(0); this.reserves = new Array(n).fill(null);
    this.board = []; this.boardMeshes = [];
    this.potStack = null; this.potAmount = 0;
    this._winStacks = []; this._winLands = []; this._chipAct = new Array(n).fill(null);
    this.dealer = -1; this.activeSeat = -1;
    this.dynamic = false; this._dynPlateSeat = null; this._handActive = false; this._heroTurn = false;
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
    const av = new Avatar(cfg, { pose: 'stand', detail: 'close', forward: 0, phase: 0.21, bubbleRoot: this.bubbleLayer, log: this._standLog ? this._standLog.bind(this) : null });
    av.onCue = (name) => this._sfx(name);
    av.root.position.set(0, 0, 0);
    av.root.rotation.y = this.wardrobeYaw;
    av.setExpression('neutral');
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
        if (this._betDebit) this._betDebit[i] = 0;
        if (this.reserves && this.reserves[i]) { const rg = this.reserves[i].group; if (rg && rg.parent) rg.parent.remove(rg); this.reserves[i] = null; }
        continue;
      }
      // Bot personas (G22 fix3): every engine bot has its own fixed look from the 50-look roster table, keyed by
      // the bot's roster index — independent of seat order, busts, refills and who else is at the table. A player
      // keeps the same face/hair/hat/outfit for the whole tournament. Humans keep their own avatar.
      const isBot = !info.isHero && BOT_NAME_SET.has(String(info.name || ''));
      const cfg = isBot
        ? botPersonaLook(info.name, BOT_INDEX.get(String(info.name)))
        : validateAvatarConfig(info.avatarConfig || info.avatar || (prev && prev._cfg) || defaultAvatarConfig());
      info._cfg = cfg;
      const key = JSON.stringify(cfg);
      const prevKey = prev && prev._cfg ? JSON.stringify(prev._cfg) : null;
      this.seats[i] = info;
      if (!this.avatars[i] || key !== prevKey) {
        if (this.avatars[i]) this._removeAvatar(i);
        const av = new Avatar(cfg, { pose: 'sit', seatIndex: i, seatCount: n, bubbleRoot: this.bubbleLayer });
        av.onCue = (name) => this._sfx(name);
        const p = seatPos(i, n);
        av.root.position.set(p.x, 0, p.z);
        av.root.rotation.y = seatFacing(i, n);
        av.layoutSeat();
        this.scene.add(av.root);
        this.avatars[i] = av;
      }
      this.table.setSeatInfo(i, info);
    }
    this._refreshHair();
    if (this.reserves) this._syncReserves();
    return Promise.resolve(true);
  }

  /** Session hook (G7): format every world-drawn amount (pot label, bet labels, seat-plate stacks). null restores
   *  the default cash formatter. Re-renders the visible labels immediately when called on a live table. */
  setChipFormatter(fn) {
    this._chipFmt = typeof fn === 'function' ? fn : null;
    if (!this.table) return;
    if (this.potAmount > 0.0001) this.table.setPotLabel('Pot ' + this._fmtChips(this.potAmount));
    if (this.stacks && this.stacks.length) this.setStacks(this.stacks);
    for (let i = 0; i < this.seatCount; i++) {
      const b = this.bets && this.bets[i];
      if (b && b.amount > 0.0001) this.table.setBetLabel(i, this._fmtChips(b.amount));
    }
  }
  _fmtChips(v) { return this._chipFmt ? this._chipFmt(v) : formatChips(v); }

  /** W4 (G14): project a seat anchor (avatar head, else the name-plate spot) to window CSS pixels.
   *  Uses the live camera incl. the HUD view offset and the canvas' current CSS box, so it stays correct after
   *  resizes and on high-DPI displays. Returns null when there is no table / seat (HUD falls back to its ellipse). */
  seatScreen(i) {
    const idx = Number(i);
    if (!this.table || this.mode !== 'table' || !(idx >= 0 && idx < this.seatCount)) return null;
    const cam = this.camera;
    if (!cam) return null;
    cam.updateMatrixWorld();
    if (cam.matrixWorldInverse) cam.matrixWorldInverse.copy(cam.matrixWorld).invert();
    const v = this._seatScrV || (this._seatScrV = new THREE.Vector3());
    const av = this.avatars && this.avatars[idx];
    if (av) {
      try { av.root.updateMatrixWorld(true); } catch (_) {}
      try { av.getHeadWorldPos(v); } catch (_) { v.setFromMatrixPosition(av.root.matrixWorld); }
      v.y += 0.15;                                  // just above the crown
    } else if (this.table.platePos) {
      const p = this.table.platePos(idx);
      v.set(p.x, 1.10, p.z);
    } else return null;
    v.project(cam);
    if (!Number.isFinite(v.x) || !Number.isFinite(v.y) || !(v.z < 1)) return null;
    const c = this.canvas;
    const rect = (c && c.getBoundingClientRect) ? c.getBoundingClientRect() : null;
    const w = (rect && rect.width) || (c && c.clientWidth) || (typeof window !== 'undefined' ? window.innerWidth : 1280) || 1280;
    const h = (rect && rect.height) || (c && c.clientHeight) || (typeof window !== 'undefined' ? window.innerHeight : 800) || 800;
    return { x: (rect ? rect.left : 0) + (v.x * 0.5 + 0.5) * w, y: (rect ? rect.top : 0) + (-v.y * 0.5 + 0.5) * h };
  }

  setStacks(stacks) {
    this.stacks = Array.isArray(stacks) ? stacks.slice() : [];
    if (!this.table) return;
    const list = [];
    for (let i = 0; i < this.seatCount; i++) {
      const v = this.stacks[i];
      list.push(v === null || v === undefined ? '' : this._fmtChips(v));
    }
    this.table.setStacksFormatted(list);
    if (this.reserves) this._syncReserves();
  }

  setDealer(seatIndex) {
    this.dealer = Number.isFinite(+seatIndex) ? +seatIndex : -1;
    if (this.table) this.table.setDealer(this.dealer);
  }

  setActive(seatIndex) {
    this.activeSeat = Number.isFinite(+seatIndex) ? +seatIndex : -1;
    if (this.table) this.table.setActive(this.activeSeat);
    const act = this.activeSeat >= 0 && this.avatars[this.activeSeat] ? this.avatars[this.activeSeat] : null;
    const actHead = act && act.getHeadWorldPos ? act.getHeadWorldPos(new THREE.Vector3()) : null;
    for (let i = 0; i < this.seatCount; i++) {
      const av = this.avatars[i];
      if (!av) continue;
      if (i === this.activeSeat) av.setExpression('neutral');
      else if (av.autoExpr === 'neutral' && !av.action) av.setExpression('neutral');
      // natural head behaviour: look at the player who is acting; the acting player looks at their chips / the pot
      if (av.engine && av.engine.lookAtWorld) {
        if (i === this.activeSeat) {
          const bp = this.table.betPos(i), cp = this._chipOrigin(i);
          av.engine.lookAtWorld(bp.x, TABLE.feltY, bp.z, 1.8);
        } else if (actHead) av.engine.lookAtWorld(actHead.x, actHead.y, actHead.z, 1.9);
      }
    }
    // the hero's turn (from showAction until confirm): the director is PINNED to the hero table view,
    // so the hole cards, board, pot and bet labels stay readable the whole time (QA issue 2).
    const ht = this.activeSeat === 0;
    const was = !!this._heroTurn;
    this._heroTurn = ht;
    if (ht) {
      if (this.mode === 'table') {
        this._socialEnd(true);                       // a social cam is ended and the exact previous camera stand restored
        // an event cam / hidden labels that were still active when the hero's turn starts are cancelled here
        if (this._eventCam || this._labelsHidden) this._restoreView(true);
        if (this.dynamic) {
          if (this._dynPlateSeat != null) this._dynPlate(null);
          this._returnHero(13.0);                     // settle within ~300-350 ms even from a close-up
          this.dynTimer = Math.max(this.dynTimer, 6.0);
          this._presetHair('hero');
        }
      }
    } else if (was) {
      // the hero has acted: the director may resume shortly (bot turns / hand end)
      this.dynTimer = Math.max(1.2, Math.min(this.dynTimer, 2.0));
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
    mesh.userData.yaw = yaw;
  }

  // ---- hand token: every async world method captures it at its start. clearHand() bumps it, so a late
  // continuation (the session races a timeout) becomes a no-op: no old meshes come back, labels/camera are restored.
  _stale(token) { return (this._handToken || 0) !== token; }
  async _gate(tag) { if (typeof this._testGate === 'function') { try { await this._testGate(tag); } catch (_) {} } }

  /** undo event-cam state (labels visible again, dyn plate restored, hero camera, hair presets) — idempotent */
  _restoreView(forceHero = false) {
    if (!this.table) return;
    if (this._labelsHidden) this._showLabels();
    if (this._dynPlateSeat != null) this._dynPlate(null);
    if (this._eventCam || forceHero) {
      const was = this._eventCam; this._eventCam = false;
      this._presetHair('hero');
      if (was || forceHero) { if (this.dynamic && this.mode === 'table') { this._returnHero(7.0); this.dynTimer = Math.max(this.dynTimer || 0, 4.5); } }
    }
  }

  /** hole card meshes for seat i at rest positions. Real faces only when `reveal` is true; otherwise anonymous backs. */
  _spawnHoleCards(i, cards, reveal) {
    const count = cards.length, meshes = [];
    const fy = TABLE.feltY;
    for (let k = 0; k < count; k++) {
      // PRIVACY: a face-down deal never receives a card texture — the mesh is an anonymous back with no card value.
      const mesh = reveal ? this.cards.createCard(cards[k]) : this.cards.createBack();
      this.cards.group.add(mesh);
      const dst = holeCardSpot(i, k, count, this.seatCount);
      const dy = fy + CARD_T * 0.5 + 0.0035 + k * 0.0006;
      this._setCardTilt(mesh, Math.PI / 2, dst.yaw, dst.x, dy, dst.z);
      meshes.push(mesh);
    }
    return meshes;
  }

  async dealHole(seatIndex, cards, faceUp = false) {
    const i = +seatIndex;
    if (!this.table || !this.cards || i < 0 || i >= this.seatCount || !this.seats[i] || !cards || !cards.length) return;
    const token = this._handToken || 0;
    this._clearSeatCards(i);
    if (!this._handActive) {
      // a new hand is being dealt: the view starts (and stays for the deal) at the hero preset
      this._clearWinStacks();
      this._handActive = true; this._actedThisHand = 0; this._handEndedAt = -1e9;
      if (this.dynamic && !this._eventCam) { this._returnHero(5.0); this.dynTimer = 3.8; }
    } else if (this.dynamic && !this._eventCam) {
      // keep the hero view while cards are being dealt
      if (i === 0) this._returnHero(4.6);
      this.dynTimer = Math.max(this.dynTimer, i === 0 ? 4.2 : 2.8);
    }
    const n = this.seatCount, count = cards.length;
    const reveal = !!faceUp || i === 0;          // only the hero's own cards are dealt with a face in the mesh
    const meshes = [];
    const deck = this._dealOrigin();
    const fy = TABLE.feltY;
    const jobs = [];
    if (this.dealerOn) this.dealerSpeak('deal');
    for (let k = 0; k < count; k++) {
      const mesh = reveal ? this.cards.createCard(cards[k]) : this.cards.createBack();
      this.cards.group.add(mesh);
      const dst = holeCardSpot(i, k, count, this.seatCount);
      const dy = fy + CARD_T * 0.5 + 0.0035 + k * 0.0006;
      this._setCardTilt(mesh, Math.PI / 2, dst.yaw + 0.4, deck.x, deck.y, deck.z);
      mesh.scale.setScalar(0.85);
      meshes.push(mesh);
      const delay = k * 110;
      jobs.push(this.tw.add({
        dur: 330, delay, ease: easeOut,
        onUpdate: (p) => {
          if (this._stale(token) || !mesh.parent) return;
          const x = lerp(deck.x, dst.x, p), z = lerp(deck.z, dst.z, p);
          const y = lerp(deck.y, dy, p) + Math.sin(Math.PI * p) * 0.2;
          mesh.position.set(x, y, z);
          mesh.rotation.set(Math.PI / 2, dst.yaw + (1 - p) * 0.5, 0);
          mesh.scale.setScalar(0.85 + 0.15 * p);
        },
        onComplete: () => {
          if (this._stale(token) || !mesh.parent) return;
          mesh.position.set(dst.x, dy, dst.z); mesh.rotation.set(Math.PI / 2, dst.yaw, 0); mesh.scale.setScalar(1); mesh.userData.yaw = dst.yaw;
        },
      }));
    }
    // register immediately so clearHand() can release these meshes; a stale continuation below is a no-op
    this.holeCards[i] = meshes; this.holeCount[i] = count; this.holeFaceUp[i] = false;
    if (i === 0) { const hp = holeCardSpot(0, count >> 1, count, this.seatCount); try { this.avatars[0] && this.avatars[0].engine.lookAtWorld(hp.x, TABLE.feltY, hp.z, 1.3); } catch (_) {} }
    for (let k = 1; k < count; k++) this.tw.add({ dur: 1, delay: k * 110, onComplete: () => { if (!this._stale(token)) this._sfx('deal'); } });
    await this._gate('dealHole');
    await Promise.all(jobs);
    if (this._stale(token)) return;
    if (faceUp) {
      this.holeFaceUp[i] = false;
      await this._flipCards(i, 230, 110, true, cards);
    }
  }

  async _flipCards(i, dur = 300, stagger = 110, isInitial = false, cards = null) {
    const meshes = this.holeCards[i];
    if (!meshes || !meshes.length) return;
    const token = this._handToken || 0;
    const n = this.seatCount;
    const jobs = [];
    let flipped = 0;
    for (let k = 0; k < meshes.length; k++) {
      const mesh = meshes[k];
      // PRIVACY: a card is only turned face-up when its real face is authorised and attached
      if (this.cards.isUnknown(mesh)) { if (cards && cards[k] != null) this.cards.revealCard(mesh, cards[k]); }
      if (this.cards.isUnknown(mesh)) continue;
      flipped++;
      const dst = holeCardSpot(i, k, meshes.length, this.seatCount);
      const fy = TABLE.feltY + CARD_T * 0.5 + 0.0035 + k * 0.0006;
      const yaw = dst.yaw;
      const delay = k * stagger;
      jobs.push(this.tw.add({
        dur, delay, ease: easeInOut,
        onUpdate: (p) => {
          if (this._stale(token) || !mesh.parent) return;
          const tilt = lerp(Math.PI / 2, -Math.PI / 2, p);
          mesh.rotation.set(tilt, yaw, 0);
          mesh.position.set(dst.x, fy + Math.sin(Math.PI * p) * 0.045, dst.z);
        },
        onComplete: () => { if (this._stale(token) || !mesh.parent) return; mesh.rotation.set(-Math.PI / 2, yaw, 0); mesh.position.set(dst.x, fy, dst.z); },
      }));
      this.tw.add({ dur: 1, delay, onComplete: () => { if (!this._stale(token)) this._sfx('flip'); } });
    }
    if (!flipped) return;
    await Promise.all(jobs);
    if (this._stale(token)) return;
    if (flipped === meshes.length) this.holeFaceUp[i] = true;
  }

  /** Authorised reveal (showdown / all-in). `cards` = the public cards for the seat. Works for 2 or 4 (Omaha) cards,
   *  and creates the meshes from the public cards when they do not exist yet (LAN guest). Returns true when face-up. */
  async revealHole(seatIndex, cards) {
    const i = +seatIndex;
    if (!this.table || !this.cards || i < 0 || i >= this.seatCount) return false;
    const token = this._handToken || 0;
    if (this.holeFaceUp[i]) return true;
    if (!cards || !cards.length) {
      // without the public cards nothing can be shown; flip only if the meshes already own their real faces
      if (!this.holeCards[i] || !this.holeCards[i].length) return false;
      await this._flipCards(i, 300, 120); return !!this.holeFaceUp[i];
    }
    if (!this.holeCards[i] || !this.holeCards[i].length) {
      this.holeCards[i] = this._spawnHoleCards(i, cards, true); this.holeCount[i] = cards.length; this.holeFaceUp[i] = false;
    }
    for (let k = 0; k < this.holeCards[i].length; k++) if (this.cards.isUnknown(this.holeCards[i][k]) && cards[k] != null) this.cards.revealCard(this.holeCards[i][k], cards[k]);
    const all = this.holeCards[i].every((m) => !this.cards.isUnknown(m));
    if (!all) return false;                      // never reveal a card whose face is not authorised
    await this._flipCards(i, 300, 120, false, cards);
    if (this._stale(token)) return false;
    return !!this.holeFaceUp[i];
  }

  async muckHole(seatIndex) {
    const i = +seatIndex;
    if (!this.table || i < 0 || i >= this.seatCount) return;
    const token = this._handToken || 0;
    const meshes = this.holeCards[i];
    if (!meshes || !meshes.length) return;
    const wasUp = !!this.holeFaceUp[i];
    this.holeCards[i] = []; this.holeFaceUp[i] = false; this.holeCount[i] = 0;
    const jobs = [];
    const tx = 0, tz = 0.15;
    const x0 = wasUp ? -Math.PI / 2 : Math.PI / 2;      // unrevealed cards stay in the face-DOWN rotation family (never −π/2)
    meshes.forEach((mesh, k) => {
      const sx = mesh.position.x, sz = mesh.position.z, sy = mesh.position.y;
      const yaw0 = mesh.userData.yaw || 0;
      jobs.push(this.tw.add({
        dur: 280, delay: k * 60, ease: easeIn,
        onUpdate: (p) => {
          if (this._stale(token)) { this.cards.releaseCard(mesh); return; }
          if (!mesh.parent) return;
          mesh.position.set(lerp(sx, tx, p), sy + Math.sin(Math.PI * p) * 0.05, lerp(sz, tz, p));
          mesh.scale.setScalar(1 - 0.85 * p);
          mesh.rotation.set(x0, yaw0 + p * 0.9, 0);
        },
        onComplete: () => this.cards.releaseCard(mesh),
      }));
    });
    await Promise.all(jobs);
  }

  _clearBoard() {
    this._restoreBoardDim();
    for (const m of this.boardMeshes) this.cards && this.cards.releaseCard(m);
    this.boardMeshes = []; this.board = [];
    this._boardHalos = []; this._boardHighlight = [];
  }

  /** G13 fix3: restore every dimmed (non-winning) board card's own face material. */
  _restoreBoardDim() {
    if (!this._boardDim) return;
    for (const [m, rec] of this._boardDim) {
      try { if (Array.isArray(m.material) && rec && rec.orig) m.material[4] = rec.orig; } catch (_) {}
      if (rec && rec.mat) rec.mat.dispose();
    }
    this._boardDim.clear();
  }

  // ---- W3: highlight the winning five board cards (gold border + soft glow; null/[] clears) ----------------
  _ensureBoardHalo() {
    if (!this._boardHaloMat) {
      const tex = makeTex(cardHighlightTexture()); tex.anisotropy = 8;
      this._boardHaloMat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
      this._boardHaloMat.name = 'board-halo';
    }
    if (!this._boardHaloGeo) this._boardHaloGeo = new THREE.PlaneGeometry(CARD_W * 1.20, CARD_H * 1.18);
    if (!this._boardHaloGlowGeo) this._boardHaloGlowGeo = new THREE.PlaneGeometry(CARD_W * 1.52, CARD_H * 1.46);
  }
  _disposeBoardHalo() {
    if (this._boardHaloMat) { if (this._boardHaloMat.map) this._boardHaloMat.map.dispose(); this._boardHaloMat.dispose(); this._boardHaloMat = null; }
    if (this._boardGlow) { if (this._boardGlow.map) this._boardGlow.map.dispose(); this._boardGlow.dispose(); this._boardGlow = null; }
    if (this._boardHaloGeo) { this._boardHaloGeo.dispose(); this._boardHaloGeo = null; }
    if (this._boardHaloGlowGeo) { this._boardHaloGlowGeo.dispose(); this._boardHaloGlowGeo = null; }
  }
  _syncBoardHighlight() {
    this._boardHalos = [];
    this._restoreBoardDim();
    // always strip previous halos first (also when clearing with null/[]) — cards stay in place otherwise
    if (this.boardMeshes) {
      for (const m of this.boardMeshes) {
        if (!m || !m.children) continue;
        for (let k = m.children.length - 1; k >= 0; k--) {
          const ch = m.children[k];
          if (ch.name === 'board-halo' || ch.name === 'board-halo-glow') m.remove(ch);
        }
      }
    }
    const ids = (this._boardHighlight || []).map(Number).filter(Number.isFinite);
    if (!ids.length || !this.boardMeshes || !this.boardMeshes.length || !this.cards) return;
    this._ensureBoardHalo();
    for (let i = 0; i < this.boardMeshes.length; i++) {
      const m = this.boardMeshes[i];
      const card = m && m.userData ? Number(m.userData.card) : NaN;
      if (!Number.isFinite(card)) continue;
      if (!ids.includes(card)) {
        // fix3: dim the non-winning board cards while the highlight is on (~38% darker, slightly desaturated)
        if (Array.isArray(m.material) && m.material[4]) {
          const orig = m.material[4];
          const dm = orig.clone(); dm.name = 'card-dim'; dm.color.set('#7c7a74');
          m.material[4] = dm;
          this._boardDim.set(m, { orig, mat: dm });
        }
        continue;
      }
      // gold frame + glow on the card face (child of the card mesh: follows its position / flip / scale)
      const halo = new THREE.Mesh(this._boardHaloGeo, this._boardHaloMat);
      halo.name = 'board-halo'; halo.renderOrder = 13;
      halo.position.set(0, 0, CARD_T * 0.5 + 0.0012);
      m.add(halo);
      this._boardHalos.push(halo);
      // soft warm pool just under the card so the highlight reads on the teal felt too
      const glowMat = this._boardGlowMat();
      if (glowMat) {
        const glow = new THREE.Mesh(this._boardHaloGlowGeo, glowMat);
        glow.name = 'board-halo-glow'; glow.renderOrder = 2;
        glow.position.set(0, 0, -(CARD_T * 0.5 + 0.0015));     // local -z = below the card (on the felt)
        m.add(glow);
        this._boardHalos.push(glow);
      }
    }
  }
  _boardGlowMat() {
    if (!this._boardGlow) {
      const tex = makeTex(cardHighlightGlowTexture()); tex.anisotropy = 4;
      this._boardGlow = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false });
      this._boardGlow.name = 'board-halo-glow';
    }
    return this._boardGlow;
  }
  /** W3: mark the winning board cards (subset of the board card ids). null/[] clears the highlight. */
  highlightBoard(cards) {
    const ids = Array.isArray(cards) ? cards.map(Number).filter(Number.isFinite) : [];
    this._boardHighlight = ids;
    this._syncBoardHighlight();
  }

  async dealBoard(boardCards) {
    if (!this.table || !this.cards || !boardCards) return;
    const token = this._handToken || 0;
    if (boardCards.length < this.board.length) this._clearBoard();
    const newCards = boardCards.slice(this.board.length);
    if (!newCards.length) { this.board = boardCards.slice(); return; }
    const deck = this._dealOrigin(); const fy = TABLE.feltY;
    const useCam = this.dynamic && this.mode === 'table' && !this._eventCam;
    if (useCam) { this._eventCam = true; this._dynPlate(null); this._hideLabels(); this._setHair('wide', this.dealerOn ? 'dealer' : -1, 'close'); }
    if (this.dealerOn) this.dealerSpeak('deal');
    if (useCam) await this._camGo(this._boardCamGoal(), 8.5, 520);
    if (this._stale(token)) { if (useCam) this._restoreView(); return; }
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
      jobs.push(this.tw.add({
        dur: 330, delay, ease: easeOut,
        onUpdate: (p) => {
          if (this._stale(token) || !mesh.parent) return;
          mesh.position.set(lerp(deck.x, dst.x, p), lerp(deck.y, dy, p) + Math.sin(Math.PI * p) * 0.22, lerp(deck.z, dst.z, p));
          mesh.rotation.set(Math.PI / 2, (1 - p) * 0.3, 0);
          mesh.scale.setScalar(0.9 + 0.1 * p);
        },
        onComplete: () => { if (this._stale(token) || !mesh.parent) return; mesh.position.set(dst.x, dy, dst.z); mesh.rotation.set(Math.PI / 2, 0, 0); mesh.scale.setScalar(1); this._sfx('deal'); },
      }));
      jobs.push(this.tw.add({
        dur: flipDur, delay: delay + 290, ease: easeInOut,
        onUpdate: (p) => {
          if (this._stale(token) || !mesh.parent) return;
          mesh.rotation.set(lerp(Math.PI / 2, -Math.PI / 2, p), 0, 0);
          const lift = Math.sin(Math.PI * p);
          mesh.position.set(dst.x, dy + lift * 0.11, dst.z + lift * 0.02);
          mesh.scale.setScalar(1 + 0.1 * lift);
        },
        onComplete: () => { if (this._stale(token) || !mesh.parent) return; mesh.rotation.set(-Math.PI / 2, 0, 0); mesh.position.set(dst.x, dy, dst.z); mesh.scale.setScalar(1); this._sfx('flip'); },
      }));
    }
    this.boardMeshes.push(...newMeshes);          // registered early: clearHand() releases them
    await this._gate('dealBoard');
    await Promise.all(jobs);
    if (this._stale(token)) { if (useCam) this._restoreView(); return; }   // clearHand ran: the board stays empty, camera/labels restored
    this.board = boardCards.slice();
    this._syncBoardHighlight();
    if (useCam) {
      await this.tw.wait(260);
      if (this._stale(token)) { this._restoreView(); return; }
      await this._camGo(this._heroGoal(), 5.2, 950);
      if (this._stale(token)) { this._restoreView(); return; }
      this._showLabels(); this._presetHair('hero');
      this._eventCam = false; this.dynTimer = Math.max(this.dynTimer, 3.2);
    }
  }

  // ------------------------------------------------------------- chips -------
  // persistent visible chip reserve per seat (built from the seat's stack via chips.createStack)
  _syncReserve(i) {
    if (!this.table || !this.chips) return;
    const old = this.reserves[i];
    const want = Math.max(0, Number(this.stacks && this.stacks[i]) || 0);
    const lands = (this._winLands || []).filter((e) => e.seat === i);
    if (lands.length) {
      // pot-award piles that just landed on this seat's old reserve: ONE coherent transition into the final reserve
      const oldAmt = old ? old.amount : 0;
      const winAmt = lands.reduce((s, e) => s + e.amount, 0);
      if (Math.abs(oldAmt + winAmt - want) < 0.011) {
        const og = this._chipOrigin(i);
        const wrap = new THREE.Group(); wrap.name = 'reserve-merged';
        wrap.position.set(og.x, TABLE.feltY + 0.002, og.z);
        let h = 0;
        if (old && old.group) { old.group.position.set(0, 0, 0); old.group.rotation.set(0, 0, 0); wrap.add(old.group); h = (old.group.userData && old.group.userData.height) || 0; }
        for (const e of lands) {
          const g = e.group;
          if (g.parent) g.parent.remove(g);
          g.position.set(e.lx - og.x, h, e.lz - og.z); g.rotation.set(0, 0, 0); g.scale.setScalar(1);
          wrap.add(g); h += e.height + 0.0006;
          if (this._winStacks) this._winStacks = this._winStacks.filter((x) => x !== g);
        }
        wrap.userData = { height: h, amount: want };
        this.chips.group.add(wrap);
        this.reserves[i] = { group: wrap, amount: want };
      } else {
        // final total differs (refund / odd chip): drop temp piles + old reserve and show the final stack in one frame
        for (const e of lands) { if (e.group.parent) e.group.parent.remove(e.group); if (this._winStacks) this._winStacks = this._winStacks.filter((x) => x !== e.group); }
        if (old && old.group && old.group.parent) old.group.parent.remove(old.group);
        this.reserves[i] = null;
        this._setReserve(i, want);
      }
      this._winLands = this._winLands.filter((e) => e.seat !== i);
      return;
    }
    if (old && Math.abs(old.amount - want) < 0.0005 && old.group && old.group.parent) return;
    if (old && old.group && old.group.parent) old.group.parent.remove(old.group);
    this.reserves[i] = null;
    if (want <= 0.0001) return;
    const og = this._chipOrigin(i);
    const g = this.chips.createStack(want, { seed: 40 + i * 7, maxChips: 16 });
    g.position.set(og.x, TABLE.feltY + 0.002, og.z);
    g.rotation.y = i * 0.7;
    this.chips.group.add(g);
    this.reserves[i] = { group: g, amount: want };
  }
  _syncReserves() { for (let i = 0; i < this.seatCount; i++) this._syncReserve(i); }
  _setReserve(i, amt) {
    const old = this.reserves[i];
    if (old && old.group && old.group.parent) old.group.parent.remove(old.group);
    this.reserves[i] = null;
    amt = Number(amt) || 0;
    if (amt <= 0.0001 || !this.chips) return;
    const og = this._chipOrigin(i);
    const g = this.chips.createStack(amt, { seed: 40 + i * 7, maxChips: 16 });
    g.position.set(og.x, TABLE.feltY + 0.002, og.z); g.rotation.y = i * 0.7;
    this.chips.group.add(g);
    this.reserves[i] = { group: g, amount: amt };
  }
  /** avatar-root-local coordinates (x left, y up, z forward) of a world point */
  _rootLocal(av, wx, wy, wz) {
    av.root.updateMatrixWorld(true);
    const v = new THREE.Vector3(wx, wy, wz);
    av.root.worldToLocal(v);
    return [v.x, v.y, v.z];
  }

  // the player's own (reserve) stack spot: on the felt inside the rail, collision-checked and reachable from the seat
  _chipOrigin(i) { return reserveSpot(i, this.seatCount); }

  /** avatar-root-local direction (x left, y up, z forward) from world point a to world point b */
  _dirLocal(av, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
    const l = Math.hypot(dx, dy, dz) || 1;
    const r = av.root.rotation.y, c = Math.cos(r), s = Math.sin(r);
    return [(dx * c - dz * s) / l, dy / l, (dx * s + dz * c) / l];
  }
  // wrist targets for a chip action: the WRIST stops just behind the stack (toward the player) so the real
  // fingertips/palm skin touch the stack top; 'dir' points from the wrist at the chips.
  _chipTargets(av, seat, co, bp) {
    const p = seatPos(seat, this.seatCount);
    const unit = (tx, tz) => { const dx = tx - p.x, dz = tz - p.z, l = Math.hypot(dx, dz) || 1; return [dx / l, dz / l]; };
    const resH = this.reserves && this.reserves[seat] && this.reserves[seat].group ? (this.reserves[seat].group.userData.height || 0.05) : 0.05;
    const stackTop = TABLE.feltY + 0.002 + Math.max(0.03, Math.min(0.14, resH));
    const fP = unit(co.x, co.z), fB = unit(bp.x, bp.z);
    const PICK_BACK = 0.094, PICK_UP = 0.046, PUSH_BACK = 0.095;
    const pickW = [co.x - fP[0] * PICK_BACK, stackTop + PICK_UP, co.z - fP[1] * PICK_BACK];
    const pushW = [bp.x - fB[0] * PUSH_BACK, TABLE.feltY + 0.075, bp.z - fB[1] * PUSH_BACK];
    return {
      pickT: this._rootLocal(av, pickW[0], pickW[1], pickW[2]),
      pickDir: this._dirLocal(av, pickW, [co.x, stackTop + 0.004, co.z]),
      pushT: this._rootLocal(av, pushW[0], pushW[1], pushW[2]),
      pushDir: this._dirLocal(av, pushW, [bp.x, TABLE.feltY + 0.028, bp.z]),
      pickW, pushW, stackTop,
    };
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
        const offs = parts.length === 3 ? [[-0.105, 0.015], [0.105, 0.03], [0.0, -0.095]] : [[-0.075, 0.0], [0.08, 0.015]];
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
      this.table.setPotLabel('Pot ' + this._fmtChips(this.potAmount));
    } else {
      this.table.setPotLabel(null);
    }
  }

  setPot(amount) {
    this.potAmount = Math.max(0, Number(amount) || 0);
    this._syncPot();
  }

  // Synchronous cleanup of the PREVIOUS hand so a new deal starts clean (public API; UI calls it before dealing).
  // Bumps _handToken so in-flight bet/collect/award tweens & awaits become no-ops and cannot re-add labels.
  clearHand() {
    this._handToken = (this._handToken || 0) + 1;
    this._clearWinStacks();
    if (!this.table) { this._handActive = false; this._actedThisHand = 0; this._heroTurn = false; return; }
    for (let i = 0; i < this.seatCount; i++) {
      this._clearSeatCards(i);
      const b = this.bets[i];
      if (b) { const st = b.stack; if (st && st.parent) st.parent.remove(st); this.bets[i] = null; }
      if (this._betDebit) this._betDebit[i] = 0;
      this.table.setBetLabel(i, null);
    }
    for (const g of (this._collected || [])) { if (g && g.parent) g.parent.remove(g); }
    this._clearBoard();
    if (this.potStack) { if (this.potStack.parent) this.potStack.parent.remove(this.potStack); this.potStack = null; }
    this.potAmount = 0; this.table.setPotLabel(null);
    for (const g of (this._winStacks || [])) { if (g && g.parent) g.parent.remove(g); }
    this._winStacks = []; this._winLands = [];
    this.activeSeat = -1; if (this.table.setActive) this.table.setActive(-1);
    this._handActive = false; this._actedThisHand = 0; this._heroTurn = false; this._handEndedAt = -1e9;
    if (this._chipAct) this._chipAct.fill(null);
    this._socialEnd(true);
    this._restoreView();                       // a late event cam / hidden labels from an aborted animation are undone here
    this._syncReserves();
    if (this.dynamic && this.mode === 'table') { this._returnHero(5.0); this._presetHair('hero'); this.dynTimer = 5.0; }
  }

  // ONE continuous chip action: the chips leave the seat's visible reserve stack and fly to the bet spot while the
  // avatar's hand (which ended at the stack in act('call'|'bet'|'raise'|'allin')) follows through and releases.
  async bet(seatIndex, toAmount) {
    const i = +seatIndex;
    if (!this.table || !this.chips || i < 0 || i >= this.seatCount || !this.seats[i]) return;
    const token = this._handToken || 0;
    const prev = this.bets[i];
    const prevAmt = prev ? prev.amount : 0;
    const amt = Number(toAmount) || 0;
    if (amt <= 0.0001) {
      if (prev) {
        if (prev.stack && prev.stack.parent) prev.stack.parent.remove(prev.stack);
        this.bets[i] = null; this.table.setBetLabel(i, null);
        // fix4: a cancelled bet returns the chips it actually took from the visible reserve stack
        const giveBack = Math.min(prevAmt, this._betDebit ? (this._betDebit[i] || 0) : prevAmt);
        if (this._betDebit) this._betDebit[i] = 0;
        if (giveBack > 0.0001) { const cr = this.reserves[i] ? this.reserves[i].amount : 0; this._setReserve(i, cr + giveBack); }
      }
      return;
    }
    const add = amt - prevAmt;
    const bp = this.table.betPos(i), og = this._chipOrigin(i), fy = TABLE.feltY;
    if (add <= 0.0001) {
      if (prev && amt < prevAmt - 0.0001) {
        // G1 (fix4): LOWERING an existing bet (e.g. 1,130 -> 230 when the engine refunds an unmatched excess at
        // street close). Rebuild the visible bet stack for the matched amount, return the difference to the
        // reserve stack and update bets[i].amount so collectBets sweeps only 230 into the pot (and the pot label
        // + 3D pot chips show 230 before the flop deal).
        const back = prevAmt - amt;
        const giveBack = Math.min(back, this._betDebit ? (this._betDebit[i] || 0) : back);
        if (this._betDebit) this._betDebit[i] = Math.max(0, (this._betDebit[i] || 0) - giveBack);
        if (prev.stack && prev.stack.parent) prev.stack.parent.remove(prev.stack);
        const g = this.chips.createStack(amt, { seed: i * 3 + 2 + (token % 5) });
        g.position.set(bp.x, fy + 0.002, bp.z);
        this.chips.group.add(g);
        this.bets[i] = { stack: g, amount: amt };
        const curRes = this.reserves[i] ? this.reserves[i].amount : 0;
        this._setReserve(i, curRes + giveBack);
        this.table.setBetLabel(i, this._fmtChips(amt));
        this._chips(1);
        return;
      }
      if (this.bets[i]) this.table.setBetLabel(i, this._fmtChips(amt));
      return;
    }
    // the avatar follows from the pick pose to the bet spot (exact root-local target) and arcs back
    const avb = this.avatars[i];
    const ca = this._chipAct && this._chipAct[i]; const fresh = !!(ca && (performance.now() - ca.at) < 1800);
    const mode = fresh ? (ca.kind === 'allin' ? 'allin' : ca.kind === 'call' ? 'call' : 'bet') : 'post';
    if (fresh) this._chipAct[i] = null;
    if (avb && avb.playAction) {
      try {
        const tg = this._chipTargets(avb, i, og, bp);
        avb.playAction(fresh ? 'betpush' : 'post', Object.assign({ pushT: tg.pushT, pushDir: tg.pushDir, mode }, fresh ? {} : { pickT: null }));
      } catch (e) { this._warnOnce('betpush', e); }
    }
    // chips leave the visible reserve in the same motion: the taken chips rest ON TOP of the remaining reserve
    // during the hand's push lead-in (no overlap), then fly to the bet spot and land on the previous bet stack.
    const curRes = this.reserves[i] ? this.reserves[i].amount : 0;
    this._setReserve(i, Math.max(0, curRes - add));
    if (this._betDebit) this._betDebit[i] = (this._betDebit[i] || 0) + Math.min(curRes, add);
    const remH = (this.reserves[i] && this.reserves[i].group && this.reserves[i].group.userData.height) || 0;
    const prevH = prev && prev.stack ? (prev.stack.userData.height || 0) : 0;
    const gAdd = this.chips.createStack(add, { seed: i * 3 + 2 + (token % 5) });
    const y0 = fy + 0.002 + remH, y1 = fy + 0.002 + prevH;
    gAdd.position.set(og.x, y0, og.z);
    this.chips.group.add(gAdd);
    this.bets[i] = { stack: gAdd, amount: amt, flying: true };
    this.table.setBetLabel(i, null);
    this._chips(amt);
    await this.tw.add({
      dur: 380, delay: 110, ease: easeOut,           // the hand starts the push first, then the chips leave the reserve
      onUpdate: (p) => {
        if (this._stale(token) || !gAdd.parent) return;
        // stay ON TOP of the remaining reserve until horizontally clear of it (reserve and bet spot are only ~12 cm
        // apart, so the chips lift first, glide over the stack rim and only descend onto the bet stack at the end)
        const s = Math.max(0, Math.min(1, (p - 0.86) / 0.14)); const se = s * s * (3 - 2 * s);
        gAdd.position.set(lerp(og.x, bp.x, p), y0 + (y1 - y0) * se + 0.022 * Math.sin(Math.PI * p), lerp(og.z, bp.z, p));
      },
      onComplete: () => { if (this._stale(token) || !gAdd.parent) return; gAdd.position.set(bp.x, y1, bp.z); this._chips(1); },
    });
    if (this._stale(token)) return;
    // merge with an earlier bet stack: the new chips stay stacked physically on top (no rebuild pop)
    if (prev && prev.stack) {
      const old = prev.stack;
      const merged = new THREE.Group(); merged.name = 'bet-merged';
      merged.position.set(bp.x, fy + 0.002, bp.z);
      if (old.parent) old.parent.remove(old);
      old.position.set(0, 0, 0); merged.add(old);
      if (gAdd.parent) gAdd.parent.remove(gAdd);
      gAdd.position.set(0, prevH + 0.0004, 0); merged.add(gAdd);
      merged.userData = { height: prevH + 0.0004 + (gAdd.userData.height || 0), amount: amt };
      this.chips.group.add(merged);
      if (this.bets[i] && (this.bets[i].stack === gAdd || this.bets[i].stack === old)) {
        this.bets[i] = { stack: merged, amount: amt };
        if (merged.parent) this.table.setBetLabel(i, this._fmtChips(amt));
      }
    } else {
      gAdd.position.set(bp.x, y1, bp.z);
      if (this.bets[i] && this.bets[i].stack === gAdd) {
        this.bets[i] = { stack: gAdd, amount: amt };
        if (gAdd.parent) this.table.setBetLabel(i, this._fmtChips(amt));
      }
    }
  }

  async collectBets() {
    if (!this.table || !this.chips) return;
    const jobs = []; let total = 0, any = false;
    const token = this._handToken || 0;
    const fy = TABLE.feltY;
    const slots = (feltLayout(this.seatCount).collect || []);
    let k = 0;
    for (let i = 0; i < this.seatCount; i++) {
      const b = this.bets[i]; if (!b) continue;
      any = true; total += b.amount; this.bets[i] = null; if (this._betDebit) this._betDebit[i] = 0;
      this.table.setBetLabel(i, null);
      const st = b.stack; const sx = st.position.x, sz = st.position.z;
      const sl = slots[i] || this.table.potPos();
      const delay = k * 85; k++;
      jobs.push(this.tw.add({
        dur: 300, delay, ease: easeInOut,
        onUpdate: (p) => {
          if (this._stale(token)) { if (st.parent) st.parent.remove(st); return; }
          if (!st.parent) return;
          const arc = Math.sin(Math.PI * Math.pow(p, 0.42));
          st.position.set(lerp(sx, sl.x, p), fy + 0.002 + arc * 0.235, lerp(sz, sl.z, p));
          st.scale.setScalar(1 - 0.3 * p);
        },
        onComplete: () => { if (st.parent) st.parent.remove(st); },
      }));
    }
    if (!any) return;
    this._chips(total);
    if (this.dealerOn) this.dealerSpeak('collect');
    await this._gate('collectBets');
    await Promise.all(jobs);
    if (this._stale(token)) return;   // clearHand() ran meanwhile: drop the stale pot update
    this.potAmount += total;
    this._syncPot();
    this._chips(2);
  }

  // Clean up the chip piles that landed on the winners' stack origins in the previous awardPot.
  _clearWinStacks() {
    if (!this._winStacks) { this._winStacks = []; }
    for (const g of this._winStacks) { if (g && g.parent) g.parent.remove(g); }
    this._winStacks.length = 0;
    this._winLands = [];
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

  async awardPot(winnerSeats, winnerAmounts) {
    if (!this.table || !this.chips) return;
    const winners = (Array.isArray(winnerSeats) ? winnerSeats : [winnerSeats]).map(Number).filter((w) => Number.isFinite(w) && w >= 0 && w < this.seatCount && this.seats[w]);
    const amount = this.potAmount;
    if (amount <= 0.0001 || !winners.length) {
      if (this.potStack) { this.chips.group.remove(this.potStack); this.potStack = null; }
      this.potAmount = 0; this.table.setPotLabel(null);
      this._handActive = false; this._handEndedAt = performance.now() / 1000;
      if (this.dynamic && !this._eventCam) { this._returnHero(4.4); this._presetHair('hero'); this.dynTimer = 5; }
      return;
    }
    const token = this._handToken || 0;
    const pp = this.table.potPos();
    // Per-winner amounts (optional): the engine may split an uneven pot (side pot / odd chip). Without
    // amounts the pot is split equally (unchanged path). The chip piles follow each winner's own share.
    let shares = null;
    if (Array.isArray(winnerAmounts) && winnerAmounts.length) {
      const ws = winners.map((w, wi) => { const v = Number(winnerAmounts[wi]); return (Number.isFinite(v) && v > 0) ? v : 0; });
      const sum = ws.reduce((a, b) => a + b, 0);
      if (sum > 0.0001) shares = ws.map((v) => amount * v / sum);
    }
    let T, partsList;
    if (!shares) {
      T = this._winTiming(amount, winners.length);
      partsList = winners.map(() => T.parts);
    } else {
      partsList = shares.map((sh) => {
        // never leave a winner with zero chips: even a 1-cent share gets one smallest chip
        const p = chipBreakdown(sh, 14).filter((q) => q.count > 0);
        return p.length ? p : [{ denom: 0.05, count: 1 }];
      });
      const piles = partsList.reduce((s, p) => s + p.length, 0);
      const visual = partsList.reduce((s, p) => s + p.reduce((x, q) => x + q.count, 0), 0);
      const chipCount = Math.max(1, Math.min(1000, Math.round(visual + amount / 100)));
      const D = Math.round(Math.max(0.65, Math.min(2.0, 0.65 + 0.085 * Math.min(piles, 8) + 0.10 * Math.log2(1 + chipCount / 3))) * 100) / 100;
      T = { piles, chipCount, D };
    }
    const D = T.D, chipCount = T.chipCount;
    this.winInfo = { amount: Math.round(amount * 100) / 100, winners: winners.slice(), piles: T.piles, chipCount, D,
      ...(shares ? { shares: shares.map((s) => Math.round(s * 100) / 100) } : {}) };
    if (this.potStack) { this.chips.group.remove(this.potStack); this.potStack = null; }
    this.table.setPotLabel(null);
    this.potAmount = 0;
    this._clearWinStacks();

    // ---- build the flying piles (one per breakdown group per winner, round-robin so split pots alternate) ----
    const baseY = TABLE.feltY + 0.002;
    const winAward = winners.map((w, wi) => (shares ? shares[wi] : amount / winners.length));
    const visSum = partsList.map((p) => p.reduce((s, q) => s + q.count * q.denom, 0) || 1);
    const nPiles = Math.max(1, ...partsList.map((p) => p.length));
    const startR = nPiles <= 1 ? 0 : nPiles === 2 ? 0.055 : nPiles === 3 ? 0.066 : nPiles === 4 ? 0.076 : nPiles === 5 ? 0.090 : 0.106;
    const blockDX = 2 * startR + 0.13;
    // every pile must land within D: single-pile sweep nearly fills D, multi-pile sweeps stagger and the last lands at D
    let flight = Math.max(0.34, Math.min(0.95, 0.42 * D + 0.28));
    if (T.piles === 1) flight = Math.max(0.34, D * 0.93);
    flight = Math.min(flight, D * 0.92);
    const step = T.piles > 1 ? Math.max(0.03, Math.min(0.34, (D - flight) / (T.piles - 1))) : 0;   // per-pile stagger (s)
    const landY = new Map(), landBase = new Map();
    const flights = []; let order = 0, lastLand = flight;
    const maxParts = Math.max(1, ...partsList.map((p) => p.length));
    for (let pi = 0; pi < maxParts; pi++) {
      for (let wi = 0; wi < winners.length; wi++) {
        const w = winners[wi], part = partsList[wi][pi];
        if (!part || !part.count) continue;
        const og = this._chipOrigin(w);
        const g = this.chips._denomStack(part.denom, part.count, 11 + wi * 5 + pi * 3);
        // the flying pile lands ON TOP of the winner's current reserve stack (never inside it); next piles stack above
        if (!landBase.has(w)) { const rr = this.reserves[w], rg = rr && rr.group; landBase.set(w, rg && rg.userData && rg.userData.height ? rg.userData.height : 0); }
        const yOffRel = landY.get(w) || 0;
        const yOff = landBase.get(w) + yOffRel;
        landY.set(w, yOffRel + part.count * CHIP_H + 0.0006);
        const lx = og.x + Math.sin(pi * 2.1 + wi * 3.3) * 0.0012, lz = og.z + Math.cos(pi * 1.7 + wi * 2.9) * 0.0012;
        // starting piles sit spread around the pot spot (never overlapping each other while they lift off)
        const baseSX = pp.x + (wi - (winners.length - 1) / 2) * blockDX;
        const ang = (Math.PI * 2 * pi) / nPiles + wi * 0.6;
        const sx = nPiles === 1 ? baseSX : baseSX + Math.cos(ang) * startR;
        const sz = nPiles === 1 ? pp.z : pp.z + Math.sin(ang) * startR;
        const delay = order * step;
        const spin = (wi % 2 ? -1 : 1) * (2.2 + 0.35 * pi);
        const arc = 0.24 + Math.min(0.34, 0.12 + Math.hypot(lx - sx, lz - sz) * 0.07);
        g.position.set(sx, baseY, sz);
        this.chips.group.add(g); this._winStacks.push(g);
        // amount = this pile's share of the winner's award (sums exactly to what the winner receives -> the landed
        // piles are promoted into the final reserve without a rebuild)
        this._winLands.push({ seat: w, group: g, amount: winAward[wi] * (part.count * part.denom) / visSum[wi], yOffRel, lx, lz, height: part.count * CHIP_H });
        lastLand = Math.max(lastLand, delay + flight);
        order++;
        flights.push(this.tw.add({
          dur: flight * 1000, delay: delay * 1000, ease: easeInOut,
          onUpdate: (p) => {
            if (g.parent !== this.chips.group || this._stale(token)) return;
            const a = Math.sin(Math.PI * p);
            g.position.set(sx + (lx - sx) * p, baseY + Math.sin(Math.PI * Math.pow(p, 0.6)) * arc + yOff * p * p, sz + (lz - sz) * p);
            g.rotation.set(a * 0.26, spin * p, a * 0.2 * (spin > 0 ? 1 : -1));
            const sc = 0.82 + 0.18 * Math.min(1, p * 1.25) + 0.06 * a;
            g.scale.set(sc, 0.9 + 0.1 * Math.min(1, p * 1.25), sc);
          },
          onComplete: () => { if (g.parent !== this.chips.group || this._stale(token)) return; g.position.set(lx, baseY + yOff, lz); g.rotation.set(0, 0, 0); g.scale.setScalar(1); },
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
    // G19: keep plates / pot & bet labels visible in the wide result shot (they are scaled with distance instead)
    const useCam = this.dynamic && this.mode === 'table' && !this._eventCam && !!this.avatars[winners[0]];
    if (useCam) { this._eventCam = true; this._dynPlate(null); this._setHair('wide', winners[0], 'close'); }
    const camP = useCam ? this._camGo(this._bustGoal(winners[0]), 6.2, 600) : null;

    await this._gate('awardPot');
    await Promise.all(flights);
    if (this._stale(token)) { this._restoreView(); return; }      // clearHand() ran: abandon the presentation, labels/camera back
    const padMs = Math.round((D - lastLand) * 1000);            // make the presentation last exactly D
    if (padMs > 16) await this.tw.wait(padMs);
    if (this._stale(token)) { this._restoreView(); return; }
    if (camP) {
      await camP;
      if (this._stale(token)) { this._restoreView(); return; }
      await this.tw.wait(430);                                  // hold the winner close-up ~0.4 s after the last pile lands
      if (this._stale(token)) { this._restoreView(); return; }
      await this._camGo(this._heroGoal(), 5.0, 950);
      if (this._stale(token)) { this._restoreView(); return; }
      this._showLabels(); this._dynPlate(null); this._presetHair('hero'); this._eventCam = false;
    } else if (this.dynamic && this.mode === 'table') {
      this._returnHero(4.4); this._presetHair('hero');
    }
    this._handActive = false; this._handEndedAt = performance.now() / 1000;
    this.dynTimer = Math.max(this.dynTimer, 5.0); // idle on the hero view until the next hand is dealt
  }

  // ------------------------------------------------------------- avatars -----
  async act(seatIndex, action) {
    const i = +seatIndex;
    const av = this.avatars[i];
    if (!this.table || !av) return;
    const map = {
      fold: 'fold', check: 'check', call: 'call', bet: 'bet', raise: 'raise', allin: 'allin', win: 'win', lose: 'lose',
      show: 'show', peek: 'show', think: 'think', trick: 'trick', shuffle: 'shuffle', roll: 'trick', flick: 'trick',
      push: 'push', pull: 'pull', collect: 'pull', deal: 'deal',
      nod: 'nod', nod2: 'nod2', lookdown: 'lookdown', shake: 'shake', tiltm: 'tiltm', wave: 'wave', leanback: 'leanback', sleep: 'sleep',
    };
    let name = map[action];
    if (action === 'roll' || action === 'flick' || action === 'shuffle') name = action;
    if (!name) name = 'check';
    let opts;
    const chipAct = name === 'call' || name === 'bet' || name === 'raise' || name === 'allin';
    if (chipAct) {
      const co = this._chipOrigin(i), bp = this.table.betPos(i);
      const a1 = this._lookTo(i, co.x, co.z, TABLE.feltY), a2 = this._lookTo(i, bp.x, bp.z, TABLE.feltY);
      // exact world-space wrist targets: the hand reaches the top of this player's real reserve stack (fingertips
      // on the chips, wrist just behind it) and then pushes to the bet spot
      const tg = this._chipTargets(av, i, co, bp);
      opts = { chipYaw: a1.yaw, betYaw: a2.yaw, pickT: tg.pickT, pushT: tg.pushT, pickDir: tg.pickDir, pushDir: tg.pushDir };
    }
    if (chipAct) { if (!this._chipAct) this._chipAct = new Array(this.seatCount).fill(null); this._chipAct[i] = { kind: name, at: performance.now() }; }
    const hidePlate = chipAct || name === 'fold' || name === 'check';
    if (hidePlate && i !== 0 && this._dynPlateSeat == null && this.table.plates && this.table.plates[i]) this._dynPlate(i);   // nameplate never covers the acting hands
    const ms = av.playAction(name, opts) || (chipAct ? 580 : 800);
    const sfxMap = { fold: 'fold', check: 'knock', call: 'call', raise: 'raise', allin: 'raise', win: 'win', lose: 'lose', show: null, think: null };
    if (sfxMap[name]) this._sfx(sfxMap[name]);
    if (this._handActive) this._actedThisHand = (this._actedThisHand || 0) + 1;
    if (this.dynamic && this._handActive && !this._eventCam && !this._heroTurn && this.mode === 'table' && i !== 0 && this._actedThisHand === 1) {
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
    if (hidePlate && this._dynPlateSeat === i && !this._eventCam && !(this.dynamic && this.dynLastKind === 'avatar' && this.dynLastSeat === i)) this._dynPlate(null);
  }

  async emote(seatIndex, emoteId, targetSeat) {
    const i = +seatIndex;
    const av = this.avatars[i];
    if (!this.table || !av) return;
    const id = EMOTE_BY_ID[emoteId] ? emoteId : 'goodhand';
    const tg = this._emoteTarget(i, targetSeat);
    const ms = av.emote(id, { yaw: tg.yaw, pitch: tg.pitch, targetSeat: tg.seat });
    this._sfx('emote');
    // dynamic director: brief close-up on the emoting player so the gesture + bubble are seen
    // (never during the hero's own decision — the hero-turn pin wins — and never over an event cam)
    const canCut = this.dynamic && this.mode === 'table' && !this._eventCam && !this._heroTurn && i !== 0;
    const hold = Math.min(3400, Math.max(1600, ms - 300));
    // soft SOCIAL CAM (dynamic camera off): a social gesture of another seat gets its own brief, gentle zoom so the
    // hero really sees it from the overview — never during the hero's turn (hero-turn pin wins) or an event cam.
    // A hand-end applause / thanks arrives just after awardPot (hand no longer live): allow the social cam for
    // a short grace window after the hand ended so the winner's applause still reads from the overview.
    const justEnded = (performance.now() / 1000 - (this._handEndedAt || -1e9)) < 4.2;
    // G19: no automatic emote zoom while the dynamic camera is off (it broke the overview composition); with the
    // director ON the emote close-up is part of its own cut (canCut below).
    const canSocial = false;
    if (this._socialCam) this._socialEnd(false);
    if (!canCut && !canSocial) this._dynPlate(i);   // hide only the emoter's name plate so hands / chest stay readable
    if (canSocial) {
      const saved = { goal: { ...this.camGoal }, preset: this.preset };
      const p = seatPos(i, this.seatCount), r = Math.hypot(p.x, p.z) || 1;
      const dx = -p.x / r, dz = -p.z / r, side = (i % 2 ? -1 : 1);
      const h = av.getHeadWorldPos(new THREE.Vector3());
      const wide = id === 'applaud' || id === 'thanks' || id === 'laugh' || id === 'party';
      // elevated enough to look OVER the other players' heads (a low camera across the table was blocked by the hero's head)
      const goal = { tx: h.x + dx * 0.10, ty: h.y - (wide ? 0.33 : 0.23), tz: h.z + dz * 0.10, yaw: Math.atan2(dx, dz) + side * 0.26, pitch: 0.43, dist: wide ? 2.95 : 2.65, fov: 34 };
      this.camGoal = goal; this.camK = 4.4; this._socialCam = { saved, goal, seat: i };
      this._dynPlate(i); this._setHair('wide', i, 'close');
      const total = Math.min(3700, Math.max(2050, ms + 120));   // stays on the emoter >= 2 s
      await this.tw.wait(total);
      if (this._socialCam && this._socialCam.goal === goal) this._socialEnd(true);
      return;
    }
    if (canCut) {
      const p = seatPos(i, this.seatCount), r = Math.hypot(p.x, p.z) || 1;
      const dx = -p.x / r, dz = -p.z / r, side = (i % 2 ? -1 : 1);
      const h = av.getHeadWorldPos(new THREE.Vector3());
      const yaw = Math.atan2(dx, dz) + side * (0.20 + this._rand() * 0.12);
      this._dynPlate(i); this._setHair('wide', i, 'close');
      // frame room for raised arms / a clap above the head: a bit further back and higher than a face close-up
      const wide = id === 'applaud' || id === 'party' || id === 'thanks' || id === 'laugh';
      this.camGoal = { tx: h.x + dx * 0.05, ty: h.y - (wide ? 0.10 : 0.02), tz: h.z + dz * 0.05, yaw, pitch: wide ? 0.16 : 0.13, dist: (wide ? 2.55 : 2.25) + this._rand() * 0.25, fov: wide ? 34 : 32 };
      this.camK = 6.5; this.dynLastKind = 'emote'; this.dynLastSeat = i;
      this.dynTimer = Math.max(this.dynTimer, 4.2);
      await this.tw.wait(hold * 0.62);
      if (!this._eventCam) this._restoreView();
      if (this._dynPlateSeat === i && !this._eventCam) this._dynPlate(null);
      const left = hold * 0.38; if (left > 30) await this.tw.wait(left);
      if (this._dynPlateSeat === i) this._dynPlate(null);
      return;
    }
    await this.tw.wait(hold);
    if (this._dynPlateSeat === i) this._dynPlate(null);
  }

  /** store hook: tells the standing wardrobe avatar what was just selected (hair/colour, top, lower, face, voice, trick, model) */
  presentLook(kind, detail) {
    if (this.mode !== 'wardrobe' || !this.wardrobe || !this.wardrobe.avatar) return false;
    try { return this.wardrobe.avatar.presentLook(kind, detail) === true; } catch (e) { this._warnOnce('presentLook', e); return false; }
  }
  _warnOnce(tag, e) { if (!this._warnSet) this._warnSet = new Set(); if (this._warnSet.has(tag)) return; this._warnSet.add(tag); try { console.warn('[world] ' + tag + ':', e && e.message ? e.message : e); } catch (_) {} }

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
    // fps meter — use the unclamped frame time (a 100 ms hitch is 10 fps, not 20)
    this._frames++; this._fpsT += Math.min(dt, 1);
    if (this._fpsT >= 0.5) { this.fps = Math.round(this._frames / this._fpsT); this._frames = 0; this._fpsT = 0; }

    if (this.mode === 'none') { this.renderer.render(this.scene, this.camera); return; }

    this.tw.update(simDt * 1000);
    if (this._frameHook) { try { this._frameHook(simDt, dtReal); } catch (e) { this._warnOnce('frameHook', e); } }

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
      if (this._boardHalos.length && this._boardHaloMat) {
        this._haloT += dtReal;
        this._boardHaloMat.opacity = 0.90 + 0.08 * Math.sin(this._haloT * 3.2);
        if (this._boardGlow) this._boardGlow.opacity = 0.70 + 0.10 * Math.sin(this._haloT * 3.2);
      }
      if (this.dynamic && !this._eventCam && this._handActive && !this._heroTurn) {
        this.dynTimer -= dtReal;
        if (this.dynTimer <= 0) { this._nextDynShot(); this.dynTimer = 4.2 + Math.random() * 3.8; }
      }
      this._updateCamera(dtReal);
      // G19: name plates scale (and fade a little) with camera distance so close-ups never fill the screen
      if (this.table && this.table.setPlateScale) {
        const refD = (presetFor('hero', this.seatCount, this.roomId) || { dist: 6 }).dist || 6;
        const pf = Math.max(0.20, Math.min(1, this.camState.dist / refD));
        const pop = Math.max(0.40, Math.min(1, 0.40 + (pf - 0.20) * 1.30));
        this.table.setPlateScale(pf, pop);
      }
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
      activeSeat: this.activeSeat, heroTurn: !!this._heroTurn, lastDynShot: this.lastDynShot || null, handToken: this._handToken || 0,
      reserves: this.reserves ? this.reserves.map((r) => (r ? +r.amount.toFixed(2) : 0)) : [], boardN: this.board ? this.board.length : 0, boardHi: this._boardHalos ? this._boardHalos.length : 0, holeN: this.holeCards ? this.holeCards.map((h) => (h ? h.length : 0)) : [], labelsHidden: !!this._labelsHidden, dynPlate: this._dynPlateSeat != null ? this._dynPlateSeat : -1,
      gesture: this.avatars && this.avatars[this.activeSeat] && this.avatars[this.activeSeat].gestureName ? this.avatars[this.activeSeat].gestureName : null,
      standing: !!(this.mode === 'wardrobe' && this.wardrobe && this.wardrobe.avatar && this.wardrobe.avatar.standing), stand: this.mode === 'wardrobe' && this.wardrobe && this.wardrobe.avatar && this.wardrobe.avatar.standInfo ? this.wardrobe.avatar.standInfo : null,
      avatar: this._avatarAssetsReady ? 'seat-v2' : 'loading', avatarError: this._avatarError || null, hair: this._hairState ? `${this._hairState.mode}${this._hairState.focus !== -1 ? ':' + this._hairState.focus : ''}` : null, camera: { tx: +this.camState.tx.toFixed(3), ty: +this.camState.ty.toFixed(3), tz: +this.camState.tz.toFixed(3), yaw: +this.camState.yaw.toFixed(3), pitch: +this.camState.pitch.toFixed(3), dist: +this.camState.dist.toFixed(3), fov: +this.camState.fov.toFixed(1) }, camGoal: this.camGoal ? { tx: +this.camGoal.tx.toFixed(3), ty: +this.camGoal.ty.toFixed(3), tz: +this.camGoal.tz.toFixed(3), yaw: +this.camGoal.yaw.toFixed(3), pitch: +this.camGoal.pitch.toFixed(3), dist: +this.camGoal.dist.toFixed(3), fov: +this.camGoal.fov.toFixed(1) } : null,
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

export { TABLE, formatChips, reserveSpot, betSpot };
