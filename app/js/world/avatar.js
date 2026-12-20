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
import { drawBubble } from './textures.js';

// Placement of the seated GLB relative to the seat anchor (floor point under the chair).
// Reference table of the package (INTEGRATIE.md): felt y=0.750, rail top y=0.769 at z=-0.22, feet on floor.
// Our table: felt 0.76, padded rail top ~0.878 (0.12 above the felt) and the rail edge sits 0.55-0.62 m
// in front of the seat anchor (package reference: 0.22).  The scale follows the felt height; `raise`
// lifts the pelvis so the forearms lie ON our taller rail and `forward` shims the sitter toward the table.
export const AVATAR_FIT = {
  feltY: 0.76,
  refFeltY: 0.75,
  scale: 0.76 / 0.75,   // 1.01333
  raise: 0.07,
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
    },
    update(av, item, color) {
      const style = item.asset.style;
      const col = item.colors ? (color || item.defaultColor || av._hairState?.color) : undefined;
      if (!av._hair) return SLOT_ADAPTERS.hair.attach(av, item, col);
      const next = { style };
      if (col) next.color = col;
      av._hair.set(next);
      av._hairState = { style, color: av._hair.look.color };
    },
    detach(av) { if (av._hair) { av._hair.dispose(); av._hair = null; av._hairState = null; } },
  },
  glasses: {
    attach(av, item) { av._applyGlasses(item); },
    update(av, item) { av._applyGlasses(item); },
    detach(av) { av._applyGlasses(null); },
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
    this.poseName = this.opts.pose || 'sit';
    this._detail = this.opts.detail || POSE_DEFAULT.detail;
    this._hairShadows = this.opts.hairShadows !== false;
    this._fit = {
      scale: Number.isFinite(+this.opts.scale) ? +this.opts.scale : AVATAR_FIT.scale,
      raise: Number.isFinite(+this.opts.raise) ? +this.opts.raise : AVATAR_FIT.raise,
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

    this.slots = {};             // slot -> active item id (or null)
    this._hair = null; this._hairState = null;
    this._glasses = null; this._glassesMesh = { lens: null, frame: null }; this._glassesKey = ''; this._glassesItem = null;
    this._exprName = 'neutral'; this.autoExpr = 'neutral'; this._smile = 0; this._targetSmile = 0;
    this._microAct = null;
    this._bubbleT = 0; this._bubbleCanvas = null; this._bubbleTex = null; this._bubble = null;
    this._tmpV = new THREE.Vector3(); this._headEuler = new THREE.Euler(); this._headQuat = new THREE.Quaternion();
    this._applySlots(cfg.slots, true);
    this.setExpression('neutral');
    this._frame(0);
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
      } else if (want !== cur) {
        if (want) { adapter.update(this, item, ns.color); this.slots[slot] = want; } else { adapter.detach(this); this.slots[slot] = null; }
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

  // ------------------------------------------------------------- hair detail -
  setHairDetail(level) {
    const lv = (level === 'wide' || level === 'table' || level === 'close') ? level : 'table';
    if (lv === this._detail) return;
    this._detail = lv;
    if (this._hair) this._hair.setDetail(lv);
  }
  get hairDetail() { return this._detail; }

  // ------------------------------------------------------------- pose/API ----
  setPose(name) { this.poseName = String(name || 'sit'); }   // GLB rigs are seated; wardrobe puts a stool under the avatar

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
    if (this._microAct) return { name: this._microAct.kind, dur: this._microAct.dur, t: this._microAct.t };
    return null;
  }

  _micro(kind, dur = 1.0) { this._microAct = { kind, dur: Math.max(0.3, dur), t: 0 }; }

  playAction(name) {
    const n = String(name || '').toLowerCase();
    switch (n) {
      case 'check': { const ok = this.actor.play('Check'); if (!ok) this._micro('nod', 0.6); return 1000; }
      case 'peek': { const ok = this.actor.play('Glance'); if (!ok) this._micro('lookdown', 1.8); return 2000; }
      case 'call': case 'bet': { this.actor.play('Check'); this._micro('push', 1.0); return 1000; }
      case 'raise': { this.actor.play('Check'); this._micro('push', 1.1); return 1100; }
      case 'allin': { this.actor.play('Check'); this._micro('shove', 1.2); return 1200; }
      case 'fold': { this._micro('foldback', 1.0); return 1000; }
      case 'win': { this.setSmile(1); this._micro('bounce', 1.35); return 1350; }
      case 'lose': { this._micro('slump', 1.25); this._targetSmile = 0; return 1250; }
      case 'show': { const ok = this.actor.play('Glance'); if (!ok) this._micro('lookdown', 1.2); return 1200; }
      case 'think': { this._micro('think', 1.15); return 1150; }
      // dealer beats (world.dealerSpeak): subtle, non-blocking
      case 'deal': { this._micro('deal', 0.55); return 550; }
      case 'collect': { this._micro('pull', 0.85); return 850; }
      case 'push': { this._micro('push', 0.9); return 900; }
      case 'trick': case 'shuffle': { const ok = this.actor.play('Check'); if (!ok) this._micro('wave', 1.3); return 1000; }
      default: return 0;
    }
  }

  // ------------------------------------------------------------- bubbles -----
  _ensureBubble() {
    if (this._bubble) return;
    const c = document.createElement('canvas'); c.width = 512; c.height = 256;
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: true, toneMapped: false });
    const sp = new THREE.Sprite(mat); sp.center.set(0.5, 0); sp.scale.set(AVATAR_FIT.bubbleW, AVATAR_FIT.bubbleH, 1); sp.visible = false; sp.renderOrder = 30;
    this.root.add(sp);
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

  emote(id) {
    const e = EMOTE_BY_ID[id] || EMOTE_BY_ID.goodhand;
    const M = {
      applaud: ['clap', 0.95], goodhand: ['nod', 0.75], goodcall: ['nod2', 0.6], goodfold: ['nod2', 0.5], goodluck: ['wave', 0.8],
      badluck: ['shake', 0.9], laugh: ['bounce', 1], cry: ['slump', 1], cool: ['leanback', 0.55], tilt: ['tilt', 0.2], zzz: ['sleep', 0.9],
      thanks: ['nod2', 0.85], oops: ['shake', 0.4], grr: ['shake', 0.85], party: ['cheer', 1], shipit: ['shove', 0.9],
    };
    const [kind, smile] = M[e.id] || ['nod', 0.6];
    this.setSmile(smile); this._micro(kind, 1.7);
    this._showBubble(e.label, 2.4, e.emoji);
    return 1800;
  }

  getHeadWorldPos(out = new THREE.Vector3()) {
    if (!this.head) return this.root.getWorldPosition(out);
    return this.head.getWorldPosition(out);
  }

  // ------------------------------------------------------------- update ------
  _frame(dt) {
    // micro motion (root sway + head offsets) and persistent expression pose, applied after the mixer ran
    let dy = 0, dz = 0, rx = 0, rz = 0, hx = 0, hy = 0, hz = 0;
    const expr = this._exprName;
    if (expr === 'sleepy') { hx += 0.20; hz += 0.07; rz += 0.025; dy -= 0.012; }
    else if (expr === 'sad') { hx += 0.12; dy -= 0.006; }
    else if (expr === 'cool') { hx -= 0.05; hy += 0.08; }
    else if (expr === 'angry' || expr === 'grr') { hx += 0.05; }
    const m = this._microAct;
    if (m) {
      const p = Math.max(0, Math.min(1, m.t / m.dur));
      const e = Math.sin(Math.PI * p);           // 0 -> 1 -> 0
      const e2 = Math.max(0, 1 - p);
      switch (m.kind) {
        case 'nod': { const s = Math.sin(Math.PI * Math.min(1, p * 2)); hx += 0.24 * s; break; }
        case 'nod2': { hx += 0.26 * e; break; }
        case 'lookdown': { hx += 0.34 * e; hz += 0.03 * e; break; }
        case 'push': { dz += 0.045 * e; rx += 0.055 * e; hx += 0.05 * e; break; }
        case 'shove': { dz += 0.075 * e * (1 - 0.2 * p); rx += 0.09 * e; hx += 0.03 * e; break; }
        case 'foldback': { dz -= 0.05 * e; rx -= 0.10 * e; hy += 0.22 * e; hx += 0.10 * e; break; }
        case 'bounce': { dy += 0.05 * Math.abs(Math.sin(Math.PI * p * 2)) * (1 - 0.4 * p); rx -= 0.025 * e; hx -= 0.06 * e; break; }
        case 'cheer': { dy += 0.06 * Math.abs(Math.sin(Math.PI * p * 3)) * e2; rz += 0.05 * Math.sin(Math.PI * p * 4) * e2; hx -= 0.05 * e; break; }
        case 'clap': { dy += 0.022 * Math.abs(Math.sin(Math.PI * p * 4)) * e2; hx += 0.06 * e; break; }
        case 'slump': { dy -= 0.035 * e; rx += 0.07 * e; hx += 0.32 * e; break; }
        case 'think': { hy += 0.16 * e; hz += 0.15 * e; hx += 0.10 * e; break; }
        case 'shake': { hy += 0.30 * Math.sin(Math.PI * p * 2) * e2; break; }
        case 'tilt': { hz += 0.34 * e; hy += 0.05 * e; break; }
        case 'leanback': { rx -= 0.085 * e; dz -= 0.02 * e; hx -= 0.04 * e; hy += 0.10 * e; break; }
        case 'wave': { hz += 0.20 * e; hx += 0.08 * e; break; }
        case 'sleep': { hx += 0.36 * e; hz += 0.10 * e; dy -= 0.02 * e; break; }
        case 'deal': { dz += 0.025 * e; hx += 0.10 * e; hy += 0.06 * e; break; }
        case 'pull': { dz -= 0.04 * e; rx -= 0.04 * e; hx += 0.10 * e; break; }
        default: break;
      }
    }
    if (dt > 0 && m) { m.t += dt; if (m.t >= m.dur) this._microAct = null; }
    this.sway.position.set(0, this._fit.raise + dy, this._fit.forward + dz);
    this.sway.rotation.set(rx, 0, rz);
    this._headEuler.set(HEAD.pitchSign * hx, HEAD.yawSign * hy, HEAD.tiltSign * hz, 'XYZ');
    this._headQuat.setFromEuler(this._headEuler);
  }

  update(dt, dtReal) {
    const d = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0;
    const dr = Number.isFinite(dtReal) && dtReal > 0 ? Math.min(dtReal, 0.1) : d;
    this.actor.update(d);
    // smile easing is done inside the actor (targetSmile); mirror our target
    this.actor.setSmile(this._targetSmile);
    this._frame(d);
    if (this.head) this.head.quaternion.multiply(this._headQuat);
    if (this._bubble && this._bubble.visible) {
      this._bubbleT -= dr;
      if (this._bubbleT <= 0) this._bubble.visible = false;
      else {
        const hp = this.head ? this.head.getWorldPosition(this._tmpV) : this.root.getWorldPosition(this._tmpV);
        this.root.worldToLocal(hp);
        this._bubble.position.set(hp.x, hp.y + 0.30, hp.z);
      }
    }
  }

  dispose() {
    // order: hair -> glasses -> actor (external package requirement)
    try { if (this._hair) { this._hair.dispose(); this._hair = null; } } catch (_) {}
    try { if (this._glasses) { this._glasses.dispose(); this._glasses = null; this._glassesMesh = { lens: null, frame: null }; } } catch (_) {}
    try { if (this._bubble) { this.root.remove(this._bubble); this._bubble.material?.dispose(); this._bubbleTex?.dispose(); this._bubble = null; } } catch (_) {}
    try { this.actor.dispose(); } catch (_) {}
    this.root.removeFromParent();
  }
}
