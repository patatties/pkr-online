// PKR world — Avatar: slot/adapter renderer around the external seat-avatar package
// (app/js/world/seat/: Rocketbox GLB rigs bm04/fp02 + HAR1 hair library + glasses + clips Idle/Check/Glance).
// Same public API the rest of the world already used; config is the catalog-driven AvatarConfig v2.
//
// Architecture (design.md §16.3):
//   validateAvatarConfig(cfg) -> base actor from the model template -> one adapter per filled slot
//   (SLOT_ADAPTERS registry: hair -> Hair library, glasses -> Glasses.mjs with catalog parameters).
//   New accessories of an existing asset kind only need a catalog entry (avatarData.js); a new
//   asset kind can be registered in SLOT_ADAPTERS without touching world code (see avatar-assets-nodig.md).
import * as THREE from '../../vendor/three/three.module.js';
import { validateAvatarConfig, catalogItem, catalogItemsFor, EMOTE_BY_ID } from './avatarData.js';
import { avatarAssets } from './seat/avatarAssets.js';
import { fitGlasses } from './seat/Glasses.mjs';
import { drawBubble, contactShadowTexture } from './textures.js';
import { GestureEngine } from './anim/engine.js';
import { TRACKS } from './anim/tracks.js';
import { StandController, STAND } from './anim/stand.js';
import { computeRestLayout } from './anim/tablefit.js';

// Placement of the seated GLB relative to the seat anchor (floor point under the chair).
// Reference table of the package (INTEGRATIE.md): felt y=0.750, rail top y=0.769 at z=-0.22, feet on floor.
// Our table: felt 0.76, padded rail top ~0.878 (0.12 above the felt) and the rail edge sits 0.55-0.62 m
// in front of the seat anchor (package reference: 0.22).  The scale follows the felt height; `raise`
// lifts the pelvis so the forearms lie ON our taller rail and `forward` shims the sitter toward the table.
export const AVATAR_FIT = {
  feltY: 0.76,
  refFeltY: 0.75,
  scale: 0.76 / 0.75,   // 1.01333
  raise: 0.0,
  raiseByModel: { bm04: -0.005, fp02: 0.024 },   // per-model pelvis lift so both sit ON / just above the canonical chair cushion
  forward: 0.15,
  bubbleW: 0.92,
  bubbleH: 0.46,
};

// Head/root micro-motion mapped onto the rig (local axes verified with the marker captures).
const HEAD = { pitch: 'x', yaw: 'y', tilt: 'z', pitchSign: 1, yawSign: 1, tiltSign: 1 };

const POSE_DEFAULT = { detail: 'table', phase: 0.13 };

function cloneMaterialParams(asset) {
  // Glasses adapter parameters (catalog-driven): variant 'classic' | 'sunglasses', optional tint/lensAlpha/frame.
  const a = asset || {};
  const sun = a.variant === 'sunglasses';
  return {
    lensColor: a.tint || a.lens || (sun ? '#0e1114' : '#4c6267'),
    lensAlpha: Number.isFinite(+a.lensAlpha) ? Math.max(0, Math.min(1, +a.lensAlpha)) : (sun ? 0.9 : 0.14),
    lensRough: Number.isFinite(+a.lensRough) ? +a.lensRough : (sun ? 0.14 : 0.22),
    frameColor: a.frame || (sun ? '#15161a' : '#382c29'),
    key: `${sun ? 'sun' : 'classic'}|${a.tint || ''}|${a.lensAlpha ?? ''}|${a.frame || ''}`,
  };
}

// Outfit tints: multiply the neutral GLB clothing textures (values > 1 brighten; matches the catalog swatches).
export const OUTFIT_TINTS = {
  original: [1, 1, 1],
  sand: [1.30, 1.15, 0.86],
  sky: [0.86, 1.02, 1.32],
  sage: [0.84, 1.15, 0.90],
  rose: [1.26, 0.88, 0.95],
  gold: [1.36, 1.10, 0.72],
  plum: [1.06, 0.84, 1.28],
  teal: [0.78, 1.12, 1.18],
};
const HEADWEAR_HEX = { navy: '#1d2e4f', teal: '#1f8d88', crimson: '#a52a34', sand: '#d9c49c', charcoal: '#33363c', cream: '#efe6d2' };

// ------------------------------------------------------------ headwear props --
// Original low-poly cap / beanie fitted to the two Rocketbox Bip01_Head rigs. Built in head-bone local space
// (calibrated from the rig: +X = forward/nose, +Y = up, Z = left/right, eye midpoint at x~0.11 y~0.07).
export function fitHeadwear(avatar, style, hex = '#1d2e4f') {
  const { head, bones } = avatar;
  const left = bones.get('Bip01_LEye'), right = bones.get('Bip01_REye');
  if (!left || !right || !head) throw new Error('Head and eye anchors are required');
  head.updateWorldMatrix(true, true);
  const toHead = (bone) => head.worldToLocal(bone.getWorldPosition(new THREE.Vector3()));
  const l = toHead(left), r = toHead(right);
  const mid = l.clone().lerp(r, 0.5);
  const d = l.distanceTo(r);                      // eye distance scales the skull (bm04 .0638, fp02 .0600)
  const group = new THREE.Group(); group.name = 'Headwear';
  const mat = new THREE.MeshStandardMaterial({ color: hex, roughness: 0.86, metalness: 0.0 });
  const matDark = new THREE.MeshStandardMaterial({ color: hex, roughness: 0.9, metalness: 0.0 });
  matDark.color.multiplyScalar(0.72);
  const parts = [];
  // Head-bone local frame (measured on both rigs): +X = up, +Y = forward (nose), +Z = left/right.
  // Midpoint of the eyes = origin of the fit; `d` = eye distance.
  const up0 = mid.x, fwd0 = mid.y;
  const sideR = (avatar.modelId === 'fp02' ? 1.80 : 1.64) * d;   // covers the wider fp02 bob
  const cyF = fwd0 - 1.20 * d;                                  // skull centre (front-back)
  if (style === 'beanie') {
    // knit dome + folded cuff ring (open below the brow line; covers the top and back of the skull)
    const cyU = up0 + 1.12 * d;
    const dg = new THREE.SphereGeometry(1, 30, 18, 0, Math.PI * 2, 0, Math.PI * 0.66);
    dg.rotateZ(-Math.PI / 2);                                    // sphere pole (+Y) -> +X (up)
    const dome = new THREE.Mesh(dg, mat);
    dome.scale.set(1.16 * d, 1.72 * d, sideR * 0.96);           // x-up, y-forward, z-side (hair is tucked 0.80)
    dome.position.set(cyU, cyF, 0); dome.rotation.z = 0.04;
    group.add(dome); parts.push(dome);
    const cg = new THREE.TorusGeometry(1, 0.085, 8, 34);
    cg.rotateY(Math.PI / 2);                                     // ring axis along +X (up)
    const fold = new THREE.Mesh(cg, matDark);
    fold.scale.set(0.90 * d, 1.60 * d, sideR * 0.88);
    fold.position.set(up0 + 0.58 * d, cyF, 0); fold.rotation.z = 0.04;
    group.add(fold); parts.push(fold);
  } else {
    // baseball cap: 6-panel dome + top button + brim above the brows
    const cyU = up0 + 1.15 * d;
    const sg = new THREE.SphereGeometry(1, 30, 18, 0, Math.PI * 2, 0, Math.PI * 0.62);
    sg.rotateZ(-Math.PI / 2);                                    // sphere pole (+Y) -> +X (up)
    const dome = new THREE.Mesh(sg, mat);
    dome.scale.set(1.08 * d, 1.74 * d, sideR * 0.96);
    dome.position.set(cyU, cyF, 0); dome.rotation.z = 0.05;
    group.add(dome); parts.push(dome);
    const btn = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), matDark);
    btn.scale.set(0.08 * d, 0.14 * d, 0.14 * d);
    btn.position.set(cyU + 1.11 * d, cyF + 0.12 * d, 0);
    group.add(btn); parts.push(btn);
    // brim: half-ellipsoid slab, flat side down, extending forward from the front band
    const bg = new THREE.SphereGeometry(1, 24, 10, 0, Math.PI * 2, 0, Math.PI * 0.5);
    const brim = new THREE.Mesh(bg, mat);
    brim.scale.set(0.56 * d, 0.075 * d, 1.62 * d);               // geometry x = forward (after rz -90), y = thickness
    brim.position.set(up0 + 0.72 * d, fwd0 + 1.04 * d, 0);
    brim.rotation.z = -Math.PI / 2 + 0.15;
    group.add(brim); parts.push(brim);
    const under = new THREE.Mesh(bg, matDark);
    under.scale.set(0.54 * d, 0.038 * d, 1.59 * d);
    under.position.set(up0 + 0.695 * d, fwd0 + 1.04 * d, 0);
    under.rotation.z = -Math.PI / 2 + 0.15;
    group.add(under); parts.push(under);
  }
  for (const m of parts) { m.castShadow = true; m.receiveShadow = false; }
  head.add(group);
  let disposed = false;
  return {
    object: group,
    dispose() {
      if (disposed) return;
      disposed = true;
      group.removeFromParent();
      for (const m of parts) m.geometry.dispose();
      mat.dispose(); matDark.dispose();
    },
  };
}

// ------------------------------------------------------------- slot adapters --
// Each adapter owns one slot: attach() when the slot gets an item, update() for live changes,
// detach() when the slot is cleared.  Adapters only use catalog data (asset descriptor + colour).
export const SLOT_ADAPTERS = {
  hair: {
    attach(av, item, color) {
      const A = avatarAssets();
      const style = item.asset.style;
      if (av._hair) { av._hair.dispose(); av._hair = null; }
      av._hair = A.hairLibrary.fit(av.actor, { style, color: color || item.defaultColor || 'chestnut', detail: av._detail, shadows: av._hairShadows });
      av._hairState = { style, color: av._hair.look.color };
      if (av._fitHairToHeadwear) av._fitHairToHeadwear();
    },
    update(av, item, color) {
      const style = item.asset.style;
      const col = item.colors ? (color || item.defaultColor || av._hairState?.color) : undefined;
      if (!av._hair) return SLOT_ADAPTERS.hair.attach(av, item, col);
      const next = { style };
      if (col) next.color = col;
      av._hair.set(next);
      av._hairState = { style, color: av._hair.look.color };
      if (av._fitHairToHeadwear) av._fitHairToHeadwear();
    },
    detach(av) { if (av._hair) { av._hair.dispose(); av._hair = null; av._hairState = null; } },
  },
  glasses: {
    attach(av, item) { av._applyGlasses(item); },
    update(av, item) { av._applyGlasses(item); },
    detach(av) { av._applyGlasses(null); },
  },
  headwear: {
    attach(av, item, color) { av._applyHeadwear(item, color); },
    update(av, item, color) { av._applyHeadwear(item, color); },
    detach(av) { av._applyHeadwear(null, null); },
  },
  clothing: {
    attach(av, item, color) { av._applyOutfitTint(color); },
    update(av, item, color) { av._applyOutfitTint(color); },
    detach(av) { av._applyOutfitTint('original'); },
  },
};

// ------------------------------------------------------------------- Avatar ---
export class Avatar {
  static ensureAssets(loader) { return loader ? loader() : Promise.resolve(); }
  static get FIT() { return AVATAR_FIT; }

  constructor(config, opts = {}) {
    const A = avatarAssets();
    if (!A.ready) throw new Error('Avatar assets not loaded: await ensureAvatarAssets() first');
    const cfg = validateAvatarConfig(config);
    this.cfg = cfg;
    this.opts = opts || {};
    this.isDealer = !!this.opts.dealer;
    this.seatIndex = Number.isFinite(+this.opts.seatIndex) ? +this.opts.seatIndex : -1;
    this.seatCount = +this.opts.seatCount || 0;
    this._layout = null;
    this.poseName = this.opts.pose || 'sit';
    this._detail = this.opts.detail || POSE_DEFAULT.detail;
    this._hairShadows = this.opts.hairShadows !== false;
    const _baseRaise = AVATAR_FIT.raiseByModel && AVATAR_FIT.raiseByModel[cfg.model] != null ? AVATAR_FIT.raiseByModel[cfg.model] : AVATAR_FIT.raise;
    this._fit = {
      scale: Number.isFinite(+this.opts.scale) ? +this.opts.scale : AVATAR_FIT.scale,
      raise: Number.isFinite(+this.opts.raise) ? +this.opts.raise : _baseRaise,
      forward: Number.isFinite(+this.opts.forward) ? +this.opts.forward : AVATAR_FIT.forward,
    };

    // hierarchy: root (seat anchor, world positions/rotates this) -> sway (micro motion) -> look (pi turn + scale) -> actor.root
    this.root = new THREE.Group(); this.root.name = 'avatar';
    this.sway = new THREE.Group(); this.root.add(this.sway);
    this.lookGroup = new THREE.Group(); this.lookGroup.rotation.y = Math.PI; this.lookGroup.scale.setScalar(this._fit.scale); this.sway.add(this.lookGroup);
    this.sway.position.set(0, this._fit.raise, this._fit.forward);

    const template = A.templates[cfg.model];
    if (!template) throw new Error('Unknown avatar model: ' + cfg.model);
    const phase = Number.isFinite(+this.opts.phase) ? +this.opts.phase : (POSE_DEFAULT.phase + ((this.seatIndex >= 0 ? this.seatIndex : 3) * 0.173)) % 1;
    this.actor = template.create({ phase, shadows: true });
    this.actor.root.rotation.y = 0;
    this.lookGroup.add(this.actor.root);
    this.modelId = this.actor.modelId;
    this.head = this.actor.head;
    this.bones = this.actor.bones;

    // procedural gesture engine (additive over the Idle mixer result; replaces the old micro-motion code)
    { const _v = new THREE.Vector3(); const root = this.root, act0 = this.actor;
      this._ikMap = {
        sync: () => { root.updateMatrixWorld(true); },
        toActor: (x, y, z, out) => { out.set(x, y, z); root.localToWorld(out); act0.root.worldToLocal(out); return out; },
        toRoot: (v, out) => { out.copy(v); act0.root.localToWorld(out); root.worldToLocal(out); out.y = out.y; return [out.x, out.y, out.z]; },
      }; }
    this.engine = new GestureEngine(this, this._ikMap);
    try { this.engine.ik.rest('R'); this.engine.ik.rest('L'); } catch (e) { this._warnOnce && this._warnOnce('ikInit', e); }   // calibrate the IK in the neutral pose at load (not lazily mid-gesture)
    this.standing = this.opts.pose === 'stand' || !!this.opts.standing;
    this.stand = null; this._standEvents = null;
    this.onCue = null;
    this.engine.onCue = (name, cue) => { if (typeof this.onCue === 'function') { try { this.onCue(name, cue); } catch (e) { this._warnOnce('cue', e); } } };
    if (this.standing) this._enableStanding();
    else if (this.opts.layout && this.seatCount) this.layoutSeat();
    this.slots = {};             // slot -> active item id (or null)
    this._hair = null; this._hairState = null;
    this._glasses = null; this._glassesMesh = { lens: null, frame: null }; this._glassesKey = ''; this._glassesItem = null;
    this._headwear = null; this._headwearKey = ''; this._genericKeys = {}; this._bodyMats = null; this._outfitTint = 'original';
    this._exprName = 'neutral'; this.autoExpr = 'neutral'; this._smile = 0; this._targetSmile = 0;
    this._bubbleT = 0; this._bubbleCanvas = null; this._bubbleTex = null; this._bubble = null; this._bubbleParent = this.opts.bubbleRoot || null;
    this._tmpV = new THREE.Vector3(); this._tmpV2 = new THREE.Vector3(); this._fx = null; this._headEuler = new THREE.Euler(); this._headQuat = new THREE.Quaternion();
    this._applySlots(cfg.slots, true);
    this.setExpression('neutral');
  }

  /** Seated rest layout (collision-aware): call after root.position / rotation are set. Fits the sitter in the
   *  chair (forward), chooses the rail rest targets and the lean needed for this seat/model, and hands it to the engine. */
  layoutSeat() {
    if (this.standing || !this.seatCount) return false;
    const E = this.engine, sides = E.ik.sides;
    if (!sides || !sides.L || !sides.R) return false;
    const tmp = new THREE.Vector3();
    const arm = (s) => ({ sh: this._ikMap.toRoot(s.S0, tmp).slice(), reach: s.L1 + s.L2 - 0.01 });
    const arms = { L: arm(sides.L), R: arm(sides.R) };
    const p = this.root.position, ry = this.root.rotation.y;
    const seed = (this.seatIndex >= 0 ? this.seatIndex + 1 : 7) + (this.isDealer ? 0.5 : 0);
    const rest = computeRestLayout({ px: p.x, pz: p.z, ry, n: this.seatCount, arms, dealer: this.isDealer, seed });
    this._layout = rest;
    this._fit.forward = rest.forward;
    this.sway.position.set(0, this._fit.raise, rest.forward);
    E.setRest(rest);
    // verify the real skinned rest pose (hands ON the pad, no vertex through rail/felt/chair) and trim rest targets
    try { this._restCal = E.calibrateRest(); } catch (e) { this._warnOnce('calib', e); }
    return true;
  }

  // -------------------------------------------------------------- slots -----
  _applySlots(slots, initial = false) {
    for (const [slot, adapter] of Object.entries(SLOT_ADAPTERS)) {
      const s = slots ? slots[slot] : null;
      const item = s && s.id ? catalogItem(s.id) : null;
      const usable = item && item.slot === slot && Array.isArray(item.models) && item.models.includes(this.modelId);
      if (!usable || !item.asset) {
        if (!initial && this.slots[slot]) adapter.detach(this);
        this.slots[slot] = null;
        continue;
      }
      adapter.attach(this, item, s.color);
      this.slots[slot] = item.id;
    }
  }

  /** Live slot diff (hair.set / glasses rebuild / visibility). Returns false when the model changed
   *  (the caller then recreates the actor; nothing else is reloaded). Mixer/animations keep running. */
  updateLook(config) {
    const next = validateAvatarConfig(config);
    if (next.model !== this.cfg.model) return false;
    for (const [slot, adapter] of Object.entries(SLOT_ADAPTERS)) {
      const ns = next.slots[slot] || null;
      const item = ns && ns.id ? catalogItem(ns.id) : null;
      const usable = item && item.slot === slot && item.models.includes(this.modelId);
      const want = (usable && item.asset) ? item.id : null;
      const cur = this.slots[slot] || null;
      if (slot === 'hair') {
        const wantColor = (usable && item.colors) ? (ns.color || item.defaultColor) : null;
        if (want !== cur || (want && wantColor !== (this._hairState && this._hairState.color))) {
          if (want) { adapter.update(this, item, wantColor); this.slots[slot] = want; }
          else { adapter.detach(this); this.slots[slot] = null; }
        }
      } else if (slot === 'glasses') {
        const wantKey = want ? cloneMaterialParams(item.asset).key : '';
        if (want !== cur || (want && wantKey !== this._glassesKey)) {
          if (want) { adapter.update(this, item); this.slots[slot] = want; }
          else { adapter.detach(this); this.slots[slot] = null; }
        }
      } else {
        const wantColor = (usable && item.colors) ? (ns.color || item.defaultColor || null) : null;
        const wantKey = want ? `${want}|${wantColor || ''}` : '';
        const curKey = this._genericKeys[slot] || '';
        if (want !== cur || (want && wantKey !== curKey)) {
          if (want) { adapter.update(this, item, wantColor); this.slots[slot] = want; this._genericKeys[slot] = wantKey; }
          else { adapter.detach(this); this.slots[slot] = null; this._genericKeys[slot] = ''; }
        }
      }
    }
    this.cfg = { ...next, slots: { ...next.slots }, legacy: next.legacy };
    return true;
  }

  /** Convenience for the old flat look shape: {hairStyle?, hairColor?, glasses?} */
  setLook(patch = {}) {
    const cur = validateAvatarConfig(this.cfg);
    const slots = { hair: { ...cur.slots.hair }, glasses: { ...cur.slots.glasses } };
    if (patch.hairStyle != null) {
      const id = String(patch.hairStyle).startsWith('hair.') ? patch.hairStyle : 'hair.' + patch.hairStyle;
      if (catalogItemsFor('hair', cur.model).some((it) => it.id === id)) slots.hair = { ...slots.hair, id };
    }
    if (patch.hairColor != null) slots.hair.color = patch.hairColor;
    if (patch.glasses != null) {
      if (typeof patch.glasses === 'string') slots.glasses.id = patch.glasses.startsWith('glasses.') ? patch.glasses : 'glasses.' + patch.glasses;
      else slots.glasses.id = ['glasses.none', 'glasses.classic', 'glasses.sunglasses'][+patch.glasses] || 'glasses.none';
    }
    return this.updateLook({ ...cur, slots });
  }

  get look() {
    return {
      model: this.modelId,
      hairStyle: this.slots.hair ? this.slots.hair.replace('hair.', '') : 'none',
      hairColor: this._hairState ? this._hairState.color : null,
      glasses: this.slots.glasses || null,
    };
  }

  // ------------------------------------------------------------- glasses ----
  _applyGlasses(item) {
    const asset = item && item.asset ? item.asset : null;
    if (!asset) { if (this._glasses) this._glasses.visible = false; this._glassesItem = null; this._glassesKey = ''; return; }
    const P = cloneMaterialParams(asset);
    if (!this._glasses) {
      this._glasses = fitGlasses(this.actor);
      const obj = this._glasses.object;
      this._glassesMesh.frame = obj.getObjectByName('Rims') || null;
      this._glassesMesh.lens = obj.getObjectByName('Lenses') || null;
    }
    // own material copies per seat (never touch a shared lens material)
    if (this._glassesKey !== P.key) {
      const lens = this._glassesMesh.lens, frame = this._glassesMesh.frame;
      if (lens) {
        if (lens.material) lens.material.dispose();
        const m = new THREE.MeshStandardMaterial({ color: P.lensColor, roughness: P.lensRough, metalness: 0.05, transparent: true, opacity: P.lensAlpha, depthWrite: false, side: THREE.DoubleSide });
        m.forceSinglePass = true; lens.material = m;
      }
      if (frame) {
        if (frame.material) frame.material.dispose();
        frame.material = new THREE.MeshStandardMaterial({ color: P.frameColor, roughness: 0.36, metalness: 0.33 });
      }
      this._glassesKey = P.key;
    }
    this._glasses.visible = true;
    this._glassesItem = item.id;
  }

  // ------------------------------------------------------------- headwear ----
  _applyHeadwear(item, color) {
    const asset = item && item.asset ? item.asset : null;
    const style = asset ? asset.style : null;
    const col = color || item?.defaultColor || 'navy';
    const key = style ? `${style}|${col}` : '';
    if (key === this._headwearKey) return;
    if (this._headwear) { try { this._headwear.dispose(); } catch (_) {} this._headwear = null; }
    this._headwearKey = key;
    if (!asset) { this._fitHairToHeadwear(); return; }
    const hex = HEADWEAR_HEX[col] || col;
    try { this._headwear = fitHeadwear(this.actor, style, hex); } catch (e) { this._warnOnce('headwear', e); }
    this._fitHairToHeadwear();
  }

  /** G22 fix3: tuck the strand hair under a cap/beanie (scale it towards the scalp) so no hair tips poke through
   *  the hat dome; restoring headwear.none brings the full hair mesh back. */
  _fitHairToHeadwear() {
    const on = !!this._headwearKey;
    this._hairUnderHat = on;
    const obj = this._hair && this._hair.object;
    if (!obj || !obj.matrix) return;
    if (!obj.userData._hairBase) obj.userData._hairBase = obj.matrix.clone();
    if (on) obj.matrix.copy(obj.userData._hairBase).multiply(new THREE.Matrix4().makeScale(0.80, 0.78, 0.80));
    else obj.matrix.copy(obj.userData._hairBase);
    obj.matrixWorldNeedsUpdate = true;
  }

  // ------------------------------------------------------- outfit tint ------
  /** Multiply the neutral GLB clothing texture with a per-seat tint (own material clones; never shared). */
  _applyOutfitTint(colorId) {
    const id = OUTFIT_TINTS[colorId] ? colorId : 'original';
    this._outfitTint = id;
    if (!this._bodyMats) {
      const map = new Map(); const list = [];
      this.actor.root.traverse((o) => {
        if (!o.isMesh || !o.material) return;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        const next = mats.map((m) => {
          if (!m || m.name !== 'body') return m;
          let c = map.get(m.uuid);
          if (!c) { c = m.clone(); c.name = 'body-tint'; map.set(m.uuid, c); }
          return c;
        });
        if (next.some((m, i) => m !== mats[i])) { o.material = Array.isArray(o.material) ? next : next[0]; }
        if (next.some((m) => m && m.name === 'body-tint')) list.push(o);
      });
      this._bodyMats = { map, list };
    }
    const rgb = OUTFIT_TINTS[id] || OUTFIT_TINTS.original;
    for (const m of this._bodyMats.map.values()) m.color.setRGB(rgb[0], rgb[1], rgb[2]);
  }

  // ------------------------------------------------------------- hair detail -
  setHairDetail(level) {
    const lv = (level === 'wide' || level === 'table' || level === 'close') ? level : 'table';
    if (lv === this._detail) return;
    this._detail = lv;
    if (this._hair) this._hair.setDetail(lv);
  }
  get hairDetail() { return this._detail; }

  // ------------------------------------------------------------- pose/API ----
  // Standing mode (store/wardrobe): freeze the seated Idle clip, own the skeleton with the stand layer + autopilot.
  _enableStanding() {
    this.standing = true;
    this._fit.forward = 0; this._fit.raise = 0;
    if (this.actor.setIdleWeight) this.actor.setIdleWeight(0);
    if (!this.stand) {
      this.stand = new StandController(this, { log: this.opts.log || null });
      this._standLayer = this.engine.addLayer((dt, P) => this.stand.layer(dt, P));
    }
    // contact shadows under both feet (root space: they stay on the floor while the body sways)
    if (!this._footShadow) {
      this._footShadow = [];
      const tex = new THREE.CanvasTexture(contactShadowTexture()); tex.colorSpace = THREE.SRGBColorSpace;
      for (const sx of [-0.125, 0.125]) {
        const m = new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.56), new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.5, depthWrite: false, color: '#000000' }));
        m.rotation.x = -Math.PI / 2; m.position.set(sx, 0.012, -0.035); m.renderOrder = 1; this.root.add(m); this._footShadow.push(m);
      }
    }
  }
  setStanding(on) {
    on = !!on;
    if (on === this.standing) return;
    if (on) { this.engine.stop(true); this._enableStanding(); this.engine.rig.snapshot(); }
    else { if (this._standLayer) { this._standLayer(); this._standLayer = null; } if (this.actor.setIdleWeight) this.actor.setIdleWeight(1); this.standing = false; }
  }
  /** store hooks: world.presentLook() routes here */
  presentLook(kind, detail) { if (!(this.standing && this.stand)) return false; if (!['hair', 'top', 'lower', 'face', 'voice', 'trick', 'model'].includes(String(kind))) return false; try { this.stand.request(kind, detail); return true; } catch (e) { this._warnOnce('present', e); return false; } }
  _warnOnce(tag, e) { if (!this._warned) this._warned = new Set(); if (this._warned.has(tag)) return; this._warned.add(tag); try { console.warn('[world avatar ' + this.modelId + '] ' + tag + ':', e && e.message ? e.message : e); } catch (_) {} }
  get gestureName() { return this.engine.active; }
  get standInfo() { return this.stand ? { shift: +this.stand.shift.toFixed(2), move: this.stand.move ? this.stand.move.name : null, present: this.stand.present ? this.stand.present.kind : null, last: this.stand.history.slice(-3) } : null; }

  setPose(name) { this.poseName = String(name || 'sit'); }   // GLB rigs are seated; the store switches to the standing layer

  setVisible(v) { this.root.visible = !!v; }

  setExpression(name) {
    const n = String(name || 'neutral').toLowerCase();
    this._exprName = n; this.autoExpr = name || 'neutral';
    const smile = { smile: 1, happy: 1, laugh: 1, grin: 1, cool: 0.45, neutral: 0, sleepy: 0, sad: 0, angry: 0, grr: 0, surprised: 0.2 }[n];
    this._targetSmile = smile == null ? 0 : smile;
  }
  setSmile(v) { this._targetSmile = Math.max(0, Math.min(1, Number(v) || 0)); }

  get action() {
    const clip = this.actor.action;
    if (clip && clip !== 'Idle') return { name: clip.toLowerCase(), dur: clip === 'Glance' ? 2.4 : 1.0, t: 0 };
    const g = this.engine.g;
    if (g) return { name: g.name, dur: g.dur, t: g.t };
    return null;
  }

  playAction(name, opts = {}) {
    const n = String(name || '').toLowerCase();
    const E = this.engine;
    if (opts) {
      const patch = {};
      if (opts.chipYaw != null) patch.chipYaw = opts.chipYaw || 0;
      if (opts.betYaw != null) patch.betYaw = opts.betYaw || 0;
      if (opts.pickT) patch.pickT = opts.pickT;
      if (opts.pushT) patch.pushT = opts.pushT;
      if (opts.pickDir) patch.pickDir = opts.pickDir;
      if (opts.pushDir) patch.pushDir = opts.pushDir;
      if (opts.mode) patch.pushMode = opts.mode;
      if (opts.pickT === null) patch.pickT = null;
      if (Object.keys(patch).length) E.setCtx(patch);
    }
    const durMs = (def) => Math.round((E.g ? E.g.dur : def) * 1000);
    switch (n) {
      case 'check': E.play('check'); return durMs(1.0);
      case 'peek': case 'show': {
        // real gesture: both hands cup the cards and lift the corners (engine track). The Idle/Glance clip only
        // drives the eyes/morphs now (the engine owns the head/neck/torso/arm bones), so 'peek' is never frozen.
        try { this.actor.play('Glance'); } catch (e) { /* eyes only */ }
        E.play('show'); return durMs(1.2);
      }
      case 'call': case 'bet': case 'raise': E.play(n, opts && opts.pickT ? { pickT: opts.pickT, pickDir: opts.pickDir, pushDir: opts.pushDir } : {}); return durMs(0.56);
      case 'allin': E.play('allin', opts && opts.pickT ? { pickT: opts.pickT, pickDir: opts.pickDir, pushDir: opts.pushDir } : {}); return durMs(0.70);
      case 'post': E.setCtx({ pickT: null }); E.play('betPush', { from: 0.10, ...(opts && opts.pushT ? { pushT: opts.pushT, pushDir: opts.pushDir } : {}) }); return durMs(0.95);
      case 'fold': E.play('fold'); return durMs(1.05);
      case 'win': this.setSmile(1); E.play('win'); return durMs(1.65);
      case 'lose': this._targetSmile = 0; E.play('lose'); return durMs(1.45);
      case 'think': E.play('think'); return durMs(1.2);
      case 'deal': E.play('deal'); return durMs(0.55);
      case 'collect': case 'pull': E.play('pull'); return durMs(0.85);
      case 'push': E.play('push'); return durMs(1.0);
      case 'trick': case 'shuffle': case 'roll': case 'flick': E.setCtx({ trickKind: n }); E.play('trick'); return durMs(1.15);
      case 'betpush': case 'betpush2': E.play('betPush', opts && opts.pushT ? { pushT: opts.pushT, pickT: opts.pickT || undefined, pickDir: opts.pickDir, pushDir: opts.pushDir, pushMode: opts.mode || 'bet' } : {}); return durMs(0.95);
      case 'laugh': case 'applaud': case 'thanks': return this.emote(n, opts || {});
      default: {
        if (TRACKS[n]) { E.play(n); return durMs(TRACKS[n].dur || 1.0); }
        return 0;
      }
    }
  }

  /** emote(id, opts): opts.yaw / opts.pitch = direction to the recipient in the avatar's frame (+yaw = to its left); opts.targetSeat */
  emote(id, opts = {}) {
    const def = EMOTE_BY_ID[id] ? id : 'goodhand';
    const ms = this.engine.play(def, { yaw: opts.yaw != null ? opts.yaw : 0, pitch: opts.pitch != null ? opts.pitch : 0.10, fadeIn: 0.32, fadeOut: 0.30 });
    const smile = { laugh: 1, applaud: 0.95, thanks: 0.9, goodhand: 0.85, goodcall: 0.9, goodfold: 0.6, goodluck: 0.85, badluck: 0.1, party: 1, shipit: 0.9, tilt: 0.05, grr: 0.05, cry: 0.05, oops: 0.3, cool: 0.75, zzz: 0.15 }[def] || 0.6;
    this.setSmile(smile);
    const e = EMOTE_BY_ID[def] || EMOTE_BY_ID.goodhand;
    this._showBubble(e.label, def === 'applaud' ? 2.7 : 2.4, e.emoji);
    this.engine.interrupted = false;
    return ms || 2000;
  }

  /** break the running gesture gracefully (used on new input / hide) */
  interruptGesture() { this.engine.interrupt(); }

  // ------------------------------------------------------------- bubbles -----
  _ensureBubble() {
    if (this._bubble) return;
    const c = document.createElement('canvas'); c.width = 512; c.height = 256;
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: true, toneMapped: false });
    const sp = new THREE.Sprite(mat); sp.center.set(0.5, 0); sp.scale.set(AVATAR_FIT.bubbleW, AVATAR_FIT.bubbleH, 1); sp.visible = false; sp.renderOrder = 30;
    (this._bubbleParent || this.root).add(sp);
    this._bubble = sp; this._bubbleCanvas = c; this._bubbleTex = tex;
  }
  _showBubble(text, secs = 4, emojiFront = '') {
    this._ensureBubble();
    const c = this._bubbleCanvas;
    drawBubble(c, String(text || ''), emojiFront ? { emojiFront } : {});
    this._bubbleTex.needsUpdate = true;
    this._bubble.visible = true;
    this._bubbleT = Math.max(0.5, Number(secs) || 4);
  }
  say(text, secs = 4) { this._showBubble(text, secs); }
  hideBubble() { this._bubbleT = 0; if (this._bubble) this._bubble.visible = false; }
  get bubbleVisible() { return !!(this._bubble && this._bubble.visible); }
  // sprite handle for the world's viewport clamp (bubble lives in a world-space layer when bubbleRoot is given)
  get bubble() { return this._bubble; }

  getHeadWorldPos(out = new THREE.Vector3()) {
    if (!this.head) return this.root.getWorldPosition(out);
    return this.head.getWorldPosition(out);
  }

  // ------------------------------------------------------------- update ------
  update(dt, dtReal) {
    const d = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
    const dr = Number.isFinite(dtReal) && dtReal > 0 ? Math.min(dtReal, 0.1) : d;
    this.actor.update(d);
    this.actor.setSmile(this._targetSmile);
    // persistent expression pose (head offsets are applied by the engine through its base-tracked writer,
    // so the additive rotation never accumulates when a Check/Glance clip fades the Idle clip out — QA head-turn bug)
    const expr = this._exprName; const H = this.engine.head;
    H[0] = 0; H[1] = 0; H[2] = 0;
    if (expr === 'sleepy') { H[0] = -0.20; H[2] = -0.07; this.sway.rotation.z = 0.03; this.sway.position.y = this._fit.raise + (this.standing ? STAND.dy : 0) - 0.012; }
    else if (expr === 'sad') { H[0] = -0.12; }
    else if (expr === 'cool') { H[0] = 0.05; H[1] = 0.08; }
    else if (expr === 'angry' || expr === 'grr') { H[0] = -0.05; }
    this.engine.update(d);
    this._updateTrickFx();
    const r = this.engine.rootOut();
    const sdy = this.standing ? (this.modelId === 'fp02' ? 0.015 : -0.006) : 0;
    this.sway.position.set(r[0], this._fit.raise + r[1] + sdy, this._fit.forward + r[2]);
    this.sway.rotation.set(r[3] + (expr === 'sleepy' ? 0.025 : 0), r[4], r[5]);
    if (this._bubble && this._bubble.visible) {
      this._bubbleT -= dr;
      if (this._bubbleT <= 0) this._bubble.visible = false;
      else {
        const hp = this.head ? this.head.getWorldPosition(this._tmpV) : this.root.getWorldPosition(this._tmpV);
        // bubble sits above and to the side of the head (never over the face)
        const ry = this.root.rotation.y, sxd = Math.cos(ry), szd = -Math.sin(ry), SIDE = 0.17, UP = 0.34;
        if (this._bubbleParent) this._bubble.position.set(hp.x + sxd * SIDE, hp.y + UP, hp.z + szd * SIDE);
        else { this.root.worldToLocal(hp); this._bubble.position.set(hp.x + SIDE, hp.y + UP, hp.z); }
      }
    }
  }

  // ------------------------------------------------------------- trick props --
  // real chip meshes for the chip tricks: a chip cluster rides in the free hand (Roll / Flick, also the store's P:trick)
  // and a small temporary shuffle pad with two stacks appears for Shuffle. Built once, hidden when no trick runs.
  _buildTrickFx() {
    const g = new THREE.Group(); g.name = 'trickfx'; g.visible = false;
    const chipGeo = new THREE.CylinderGeometry(0.021, 0.021, 0.0058, 22);
    const cols = [0xc9302c, 0xf1eee4, 0x26282d, 0x2f8d5b, 0xd8a536];
    const mats = cols.map((hex) => new THREE.MeshStandardMaterial({ color: hex, roughness: 0.42, metalness: 0.18 }));
    const hand = new THREE.Group(); hand.name = 'handChips';
    for (let k = 0; k < 4; k++) { const m = new THREE.Mesh(chipGeo, mats[k % mats.length]); m.position.set((k - 1.5) * 0.0035, k * 0.0063, 0); m.rotation.y = k * 0.6; m.castShadow = true; hand.add(m); }
    g.add(hand);
    const pad = new THREE.Group(); pad.name = 'shufflePad'; pad.visible = false;
    const mat2 = new THREE.Mesh(new THREE.CylinderGeometry(0.23, 0.24, 0.022, 30), new THREE.MeshStandardMaterial({ color: 0x1c3a2b, roughness: 0.95 }));
    mat2.receiveShadow = true; pad.add(mat2);
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.235, 0.012, 8, 30), new THREE.MeshStandardMaterial({ color: 0x8a6a33, roughness: 0.5, metalness: 0.3 }));
    rim.rotation.x = Math.PI / 2; rim.position.y = 0.004; pad.add(rim);
    const stacks = new THREE.Group();
    for (let s2 = 0; s2 < 2; s2++) for (let k = 0; k < 5; k++) { const m = new THREE.Mesh(chipGeo, mats[(s2 ? 1 : 0) + (k % 2) * 2]); m.position.set(s2 ? 0.065 : -0.065, 0.015 + k * 0.0063, 0); stacks.add(m); }
    pad.add(stacks);
    const loose = new THREE.Group();
    for (let k = 0; k < 3; k++) { const m = new THREE.Mesh(chipGeo, mats[(k + 1) % mats.length]); m.position.set((k - 1) * 0.006, k * 0.0063, 0); loose.add(m); }
    pad.add(loose);
    g.add(pad);
    this.root.add(g);
    this._fx = { g, hand, pad, stacks, loose };
  }
  _updateTrickFx() {
    let kind = null, tt = 0, dur = 1.15;
    const g = this.engine.g;
    if (g && g.name === 'trick') { kind = this.engine.ctx.trickKind || 'roll'; tt = g.t; dur = g.dur; }
    else if (this.stand && this.stand.present && this.stand.present.kind === 'trick') { kind = 'roll'; tt = this.stand.present.t; dur = this.stand.present.dur; }
    if (!kind) { if (this._fx && this._fx.g.visible) this._fx.g.visible = false; return; }
    if (!this._fx) this._buildTrickFx();
    const fx = this._fx; fx.g.visible = true;
    const k = kind === 'shuffle' ? 'shuffle' : kind === 'flick' ? 'flick' : 'roll';
    const env = Math.min(1, Math.max(0, (tt - 0.02) / 0.24)) * Math.min(1, Math.max(0, (dur - 0.10 - tt) / 0.20));
    if (env <= 0.03) { fx.hand.visible = false; fx.pad.visible = false; return; }
    fx.hand.visible = k !== 'shuffle'; fx.pad.visible = k === 'shuffle';
    const w = k === 'flick' ? Math.sin(tt * 22) : k === 'shuffle' ? Math.sin(tt * 16) : Math.sin(tt * 7);
    if (fx.hand.visible) {
      const hb = this.actor && this.actor.bones ? this.actor.bones.get('Bip01_R_Hand') : null;
      if (hb) {
        const fb = this.actor.bones.get('Bip01_R_Finger2');
        hb.getWorldPosition(this._tmpV); hb.getWorldPosition(this._tmpV2);
        if (fb) { fb.getWorldPosition(this._tmpV); this._tmpV.sub(this._tmpV2); if (this._tmpV.lengthSq() > 1e-8) this._tmpV.normalize(); } else this._tmpV.set(0, -1, 0);
        this._tmpV2.addScaledVector(this._tmpV, 0.072);
        this._tmpV2.y += 0.02 + (k === 'flick' ? 0.06 * Math.max(0, w) : 0.006 * w);
        this.root.worldToLocal(this._tmpV2);
        fx.hand.position.copy(this._tmpV2);
        fx.hand.scale.setScalar(0.5 + 0.5 * env);
        fx.hand.rotation.set(k === 'roll' ? tt * 8 : 0.35 * w, tt * (k === 'roll' ? 4.5 : 2.5), k === 'flick' ? -1.0 * w : 0.3 * w);
      }
    }
    if (fx.pad.visible) {
      const st = this.standing;
      fx.pad.position.set(0.02, st ? 0.99 : 0.855 + 0.008 * Math.abs(w), st ? 0.47 : 0.50);
      fx.pad.rotation.set(st ? 0.30 : 0.16, 0, 0);
      fx.stacks.position.x = 0.065 * w; fx.stacks.rotation.y = 0.55 * w;
      fx.loose.position.set(-0.01 + 0.10 * Math.sin(tt * 16 + 1.1), 0.016 + 0.022 * Math.abs(Math.sin(tt * 16)), -0.015); fx.loose.rotation.y = tt * 7;
    }
  }

  dispose() {
    try { this.onCue = null; this.engine.stop(true); if (this._standLayer) { this._standLayer(); this._standLayer = null; } } catch (_) {}
    // order: hair -> glasses -> actor (external package requirement)
    try { if (this._hair) { this._hair.dispose(); this._hair = null; } } catch (_) {}
    try { if (this._headwear) { this._headwear.dispose(); this._headwear = null; } } catch (_) {}
    try { if (this._bodyMats) { for (const m of this._bodyMats.map.values()) m.dispose(); this._bodyMats = null; } } catch (_) {}
    try { if (this._glasses) { this._glasses.dispose(); this._glasses = null; this._glassesMesh = { lens: null, frame: null }; } } catch (_) {}
    try { if (this._bubble) { this._bubble.removeFromParent(); this._bubble.material?.dispose(); this._bubbleTex?.dispose(); this._bubble = null; } } catch (_) {}
    try { this.actor.dispose(); } catch (_) {}
    this.root.removeFromParent();
  }
}
