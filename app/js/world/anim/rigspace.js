// PKR world — rig space + additive pose utilities for the procedural gesture engine.
// Character space (actor model space): +X = character's LEFT ... no: Rocketbox actor faces -Z, +Y up, +X = character's RIGHT.
//   +rx = pitch: rotates Y toward Z (for a limb pointing forward/-Z: lifts it UP; for an arm hanging down-forward: elbow forward/up)
//   +ry = yaw: turns the facing direction (-Z) toward -X  => turns to the character's LEFT
//   +rz = roll: tilts the up vector toward -X (top leans to the LEFT); for a right-side limb hanging down: swings it OUT (+X)
// Every offset is authored in this character frame and conjugated into the bone's local frame with the REST parent
// orientation (fixed per model), so the same channel values work for bm04 and fp02.
import * as THREE from '../../../vendor/three/three.module.js';

const AX = new THREE.Vector3(1, 0, 0), AY = new THREE.Vector3(0, 1, 0), AZ = new THREE.Vector3(0, 0, 1);

const SIDES = ['L', 'R'];
const FINGERS = [0, 1, 2, 3, 4];

// Driven bones (names with spaces as in the GLB; actor.bones keys use underscores).
export const BONES = [
  'Bip01 Pelvis', 'Bip01 Spine', 'Bip01 Spine1', 'Bip01 Spine2', 'Bip01 Neck', 'Bip01 Head',
  'Bip01 L Clavicle', 'Bip01 R Clavicle', 'Bip01 L UpperArm', 'Bip01 R UpperArm', 'Bip01 L Forearm', 'Bip01 R Forearm',
  'Bip01 L Hand', 'Bip01 R Hand', 'Bip01 L Thigh', 'Bip01 R Thigh', 'Bip01 L Calf', 'Bip01 R Calf', 'Bip01 L Foot', 'Bip01 R Foot',
];
for (const s of SIDES) for (const f of FINGERS) for (const seg of ['', '1', '2']) BONES.push(`Bip01 ${s} Finger${f}${seg}`);

// Morph channels the engine adds on top of SeatAvatar's own (smile/blink/squint) values.
export const MORPHS = [
  'JawOpen', 'MouthSmileLeft', 'MouthSmileRight', 'MouthFrownLeft', 'MouthFrownRight', 'MouthPressLeft', 'MouthPressRight',
  'MouthDimpleLeft', 'MouthDimpleRight', 'MouthShrugLower', 'EyeWideLeft', 'EyeWideRight', 'EyeSquintLeft', 'EyeSquintRight',
  'CheekSquintLeft', 'CheekSquintRight', 'BrowInnerUp', 'BrowOuterUpLeft', 'BrowOuterUpRight', 'BrowDownLeft', 'BrowDownRight',
  'NoseSneerLeft', 'NoseSneerRight',
];

export const BI = Object.fromEntries(BONES.map((n, i) => [n, i]));
export const MI = Object.fromEntries(MORPHS.map((n, i) => [n, i]));
export const NB = BONES.length, NM = MORPHS.length;
export const ROOT_N = 6; // dx, dy, dz, rx, ry, rz  (sway offsets in root space, metres / radians)

const clampFix = (v) => Math.max(-0.35, Math.min(0.35, v));
export function makePose() { const P = { b: new Float32Array(NB * 4), m: new Float32Array(NM), r: new Float32Array(ROOT_N), q: new Float32Array(NB * 4), qf: new Uint8Array(NB) }; for (let i = 0; i < NB; i++) P.q[i * 4 + 3] = 1; return P; }
export function clearPose(P) { P.b.fill(0); P.m.fill(0); P.r.fill(0); P.qf.fill(0); for (let i = 0; i < NB; i++) { const o = i * 4; P.q[o] = 0; P.q[o + 1] = 0; P.q[o + 2] = 0; P.q[o + 3] = 1; } return P; }
export function copyPose(dst, src) { dst.b.set(src.b); dst.m.set(src.m); dst.r.set(src.r); dst.q.set(src.q); dst.qf.set(src.qf); return dst; }
export function scaleAddPose(dst, src, w) {
  if (w === 0) return dst;
  const d = dst.b, s = src.b; for (let i = 0; i < d.length; i++) d[i] += s[i] * w;
  const dm = dst.m, sm = src.m; for (let i = 0; i < dm.length; i++) dm[i] += sm[i] * w;
  const dr = dst.r, sr = src.r; for (let i = 0; i < dr.length; i++) dr[i] += sr[i] * w;
  const n = src.qf.length; for (let i = 0; i < n; i++) { if (!src.qf[i]) continue; const o = i * 4; dst.q[o] += src.q[o] * w; dst.q[o + 1] += src.q[o + 1] * w; dst.q[o + 2] += src.q[o + 2] * w; dst.q[o + 3] += (src.q[o + 3] - 1) * w; dst.qf[i] = 1; }
  return dst;
}
export function setB(P, name, rx, ry = 0, rz = 0, tw = 0) {
  const i = (BI[name] || 0) * 4 + 0; if (!(name in BI)) return;
  P.b[i] += rx; P.b[i + 1] += ry; P.b[i + 2] += rz; P.b[i + 3] += tw;
}
export function addM(P, name, v) { if (name in MI) P.m[MI[name]] += v; }
/** add to both Left/Right variants: addLr(P,'MouthSmile',0.4) */
export function addLR(P, base, v) { addM(P, base + 'Left', v); addM(P, base + 'Right', v); }
/** finger curl helper: curls all 4 fingers + thumb of one hand. curl 0 = extended, 1 = fist. spread opens fingers sideways. */
export function fingers(P, side, curl, spread = 0, thumb = curl) {
  const sgn = side === 'L' ? 1 : -1; // curl axis mirrors per side (calibrated in dev posetest)
  for (const f of FINGERS) {
    const c = f === 0 ? thumb : curl;
    setB(P, `Bip01 ${side} Finger${f}`, 0, 0, sgn * c * (f === 0 ? 0.55 : 1.0), 0);
    setB(P, `Bip01 ${side} Finger${f}1`, 0, 0, sgn * c * (f === 0 ? 0.45 : 1.05), 0);
    setB(P, `Bip01 ${side} Finger${f}2`, 0, 0, sgn * c * (f === 0 ? 0.35 : 0.8), 0);
    if (spread && f > 0 && f < 4) setB(P, `Bip01 ${side} Finger${f}`, 0, sgn * (f - 2.5) * 0.12 * spread, 0, 0);
  }
}

/** Per-avatar rig space: rest-frame conjugation + base tracking for additive writes over the mixer. */
export class RigSpace {
  constructor(actor) {
    this.actor = actor;
    actor.root.updateMatrixWorld(true);
    const rel = new Map(); const I = new THREE.Quaternion();
    const walk = (o, q) => { for (const c of o.children) { const cq = new THREE.Quaternion().copy(q).multiply(c.quaternion); rel.set(c, cq); walk(c, cq); } };
    walk(actor.root, I);
    this.list = []; this.byName = Object.create(null);
    const va = new THREE.Vector3(), vb = new THREE.Vector3();
    for (const name of BONES) {
      const bone = actor.bones.get(name.replaceAll(' ', '_'));
      if (!bone) continue;
      const wp = (rel.get(bone.parent) || I).clone(); const wpInv = wp.clone().invert();
      let dir = null;
      const cb = bone.children.find((c) => c.isBone);
      if (cb) {
        actor.root.worldToLocal(va.copy(bone.getWorldPosition(new THREE.Vector3())));
        actor.root.worldToLocal(vb.copy(cb.getWorldPosition(new THREE.Vector3())));
        dir = vb.clone().sub(va); if (dir.lengthSq() > 1e-10) dir.normalize(); else dir = null;
      }
      const info = {
        name, bone, wp, wpInv, dir, index: BI[name],
        base: bone.quaternion.clone(), snapBase: bone.quaternion.clone(), written: bone.quaternion.clone(),
        qx: new THREE.Quaternion(), qy: new THREE.Quaternion(), qz: new THREE.Quaternion(), qw: new THREE.Quaternion(),
        qChar: new THREE.Quaternion(), qOff: new THREE.Quaternion(), qId: new THREE.Quaternion(),
      };
      this.list.push(info); this.byName[name] = info;
    }
    // morph meshes
    this.faces = [];
    actor.root.traverse((o) => { if (o.isMesh && o.morphTargetDictionary) this.faces.push(o); });
    this.morphIdx = new Int16Array(NM * this.faces.length); // per face per morph index (-1)
    this.morphIdx.fill(-1);
    for (let f = 0; f < this.faces.length; f++) for (let m = 0; m < NM; m++) { const i = this.faces[f].morphTargetDictionary[MORPHS[m]]; if (i != null) this.morphIdx[f * NM + m] = i; }
    this._snap = new Float32Array(NB * 4); this._dirty = new Uint8Array(NB);
    this.morphW = new Float32Array(this.faces.length * NM); this.morphB = new Float32Array(this.faces.length * NM);
    for (let f = 0; f < this.faces.length; f++) { const inf = this.faces[f].morphTargetInfluences; for (let m = 0; m < NM; m++) { const idx = this.morphIdx[f * NM + m]; if (idx >= 0) { this.morphW[f * NM + m] = inf[idx]; this.morphB[f * NM + m] = inf[idx]; } } }
    this.hasBase = false;
    this.snapshot();
    // auto-symmetrise the Idle base pose (each model's Idle frame leans its arms/torso slightly): tiny permanent rz fixes
    this.fix = { R_uaRz: 0, L_uaRz: 0, R_faRz: 0, L_faRz: 0, spineRz: 0 };
    this.fixIdx = [];
    this._computeFix();
  }
  _computeFix() {
    // Only a tiny spine roll so the head sits over the pelvis (Idle base leans slightly). Arms are handled by IK tracks.
    this.fix = { spRz: 0 };
    const act = this.actor;
    const hd = act.bones.get('Bip01_Head'), pv = act.bones.get('Bip01_Pelvis');
    if (!hd || !pv) { this.fixIdx = []; return; }
    const a = hd.getWorldPosition(new THREE.Vector3()), b = pv.getWorldPosition(new THREE.Vector3());
    act.root.worldToLocal(a); act.root.worldToLocal(b);
    const rz = Math.max(-0.12, Math.min(0.12, -(a.x - b.x) / Math.max(0.3, a.y - b.y)));
    this.fix.spRz = +rz.toFixed(4);
    this.fixIdx = [];
    const add = (nm, v) => { if (nm in BI) this.fixIdx.push([BI[nm] * 4 + 2, v]); };
    add('Bip01 Spine', rz * 0.45); add('Bip01 Spine1', rz * 0.55); add('Bip01 Head', -rz * 0.85);
  }

  /** capture the current bone rotations as new base (used when switching base layer, e.g. seated<->standing) */
  snapshot() {
    for (const info of this.list) { info.base.copy(info.bone.quaternion); info.snapBase.copy(info.bone.quaternion); info.written.copy(info.bone.quaternion); }
  }
  /** add the permanent posture fix (tiny spine roll so the head sits over the pelvis) to the pose buffer itself,
   *  so the IK torso compensation sees the same torso that is applied */
  addFix(P) { for (let k = 0; k < this.fixIdx.length; k++) { const fi = this.fixIdx[k]; P.b[fi[0]] += fi[1]; } }
  /** write a pose to the rig: bones (base-tracked additive), morph adds, nothing allocated per call besides quats in info */
  apply(P, dt, fixApplied = false, freeze = false) {
    const list = this.list;
    if (!fixApplied) for (let k = 0; k < this.fixIdx.length; k++) { const fi = this.fixIdx[k]; P.b[fi[0]] += fi[1]; }
    for (let k = 0; k < list.length; k++) {
      const info = list[k], i = info.index * 4;
      const rx = P.b[i], ry = P.b[i + 1], rz = P.b[i + 2], tw = P.b[i + 3];
      const q = info.bone.quaternion;
      if (P.qf[info.index]) {
        // character-space quaternion channel: ALWAYS applied on the snapshot base (the pose the IK calibrated on), not
        // on whatever the Idle mixer wrote this frame — otherwise the moving clip base corrupts the solved arm pose.
        const qs = P.q, o = info.index * 4; const len = Math.hypot(qs[o], qs[o + 1], qs[o + 2], qs[o + 3]) || 1;
        info.qChar.set(qs[o] / len, qs[o + 1] / len, qs[o + 2] / len, qs[o + 3] / len);
        // compose any euler channels of this bone (e.g. the standing avatar's hanging-arm layer) instead of dropping them
        if (rx !== 0 || ry !== 0 || rz !== 0) { info.qx.setFromAxisAngle(AX, rx); info.qy.setFromAxisAngle(AY, ry); info.qz.setFromAxisAngle(AZ, rz); info.qw.copy(info.qz).multiply(info.qx).multiply(info.qy); info.qChar.premultiply(info.qw); }
        info.qOff.copy(info.wpInv).multiply(info.qChar).multiply(info.wp);
        q.copy(info.qOff).multiply(info.snapBase);
        info.base.copy(info.snapBase); info.written.copy(q);
        continue;
      }
      // did the mixer write this bone since our last write? if yes, it is the new base.
      if (!freeze && (q.w !== info.written.w || q.x !== info.written.x || q.y !== info.written.y || q.z !== info.written.z)) info.base.copy(q);
      const bb = freeze ? info.snapBase : info.base;
      if (rx === 0 && ry === 0 && rz === 0 && tw === 0) {
        if (q.w !== bb.w || q.x !== bb.x || q.y !== bb.y || q.z !== bb.z) q.copy(bb);
      } else {
        info.qx.setFromAxisAngle(AX, rx); info.qy.setFromAxisAngle(AY, ry); info.qz.setFromAxisAngle(AZ, rz);
        info.qChar.copy(info.qz).multiply(info.qx).multiply(info.qy);
        if (tw !== 0 && info.dir) { info.qw.setFromAxisAngle(info.dir, tw); info.qChar.premultiply(info.qw); }
        info.qOff.copy(info.wpInv).multiply(info.qChar).multiply(info.wp);
        q.copy(info.qOff).multiply(bb);
      }
      info.written.copy(q);
    }
    // Morph channels: base-tracked like the bones. SeatAvatar rewrites its own keys (blink/smile/squint) every frame;
    // everything else is only written by us, so we remember the value written by others (base) and always write base + add
    // (an unchanged base is restored when the gesture ends → no accumulation: JawOpen/Brow*/Dimple return to neutral).
    if (this.faces.length) {
      const NF = this.faces.length, W = this.morphW, Bm = this.morphB, MIarr = this.morphIdx, Pm = P.m;
      for (let f = 0; f < NF; f++) {
        const inf = this.faces[f].morphTargetInfluences, fo = f * NM;
        for (let m = 0; m < NM; m++) {
          const idx = MIarr[fo + m]; if (idx < 0) continue;
          const k = fo + m, cur = inf[idx];
          if (cur !== W[k]) Bm[k] = cur;                 // someone else (SeatAvatar) wrote it → new base
          let v = Bm[k] + Pm[m]; if (v > 1) v = 1; else if (v < 0) v = 0;
          if (v !== cur) inf[idx] = v;
          W[k] = v;
        }
      }
    }
  }
}
