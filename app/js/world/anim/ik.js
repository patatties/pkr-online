// PKR 2027 — analytic 2-bone arm IK in chest space for gesture tracks (with torso compensation + palm roll).
// Targets are ROOT-LOCAL: x = character's LEFT (+), y = up, z = FORWARD (+).
// The spine chain (Spine..Neck channels already written in the pose) is compensated analytically, so a target
// really lands where asked even while the torso leans / turns (pick a chip stack, press the bet spot, touch a palm).
import * as THREE from '../../../vendor/three/three.module.js';
import { BI } from './rigspace.js';

const _D = new THREE.Vector3(), _n = new THREE.Vector3(), _perp = new THREE.Vector3(), _pv = new THREE.Vector3(), _E = new THREE.Vector3(), _df = new THREE.Vector3();
const _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _qi = new THREE.Quaternion(), _qv = new THREE.Quaternion(), _p0 = new THREE.Vector3();
const _qt = new THREE.Quaternion(), _qs = new THREE.Quaternion(), _qx = new THREE.Quaternion(), _qy = new THREE.Quaternion(), _qz = new THREE.Quaternion();
const _pa = new THREE.Vector3(), _pb = new THREE.Vector3(), _sa = new THREE.Vector3(), _rr = new THREE.Vector3(), _cv = new THREE.Vector3();
const _qc = new THREE.Quaternion();
const AX = new THREE.Vector3(1, 0, 0), AY = new THREE.Vector3(0, 1, 0), AZ = new THREE.Vector3(0, 0, 1);

// character-space rotation from the euler channels stored in the pose (same composition as rigspace.apply: Rz*Rx*Ry)
function charQuat(out, P, name) {
  const i = BI[name]; if (i === undefined) { out.identity(); return out; }
  const o = i * 4, rx = P.b[o], ry = P.b[o + 1], rz = P.b[o + 2];
  let has = false;
  if (rx !== 0 || ry !== 0 || rz !== 0) { _qx.setFromAxisAngle(AX, rx); _qy.setFromAxisAngle(AY, ry); _qz.setFromAxisAngle(AZ, rz); out.copy(_qz).multiply(_qx).multiply(_qy); has = true; }
  const q0 = P.q[o], q1 = P.q[o + 1], q2 = P.q[o + 2], q3 = P.q[o + 3];
  if (q0 !== 0 || q1 !== 0 || q2 !== 0 || q3 !== 0) {          // explicit character-space quat channel (e.g. clavicle protraction, IK arms)
    if (!has) out.set(q0, q1, q2, q3); else { _qv.set(q0, q1, q2, q3); out.premultiply(_qv); }   // same E*Q order as rigspace.apply
  } else if (!has) out.identity();
  return out;
}

export class IK {
  // map = { sync(), toActor(x,y,z,out) -> Vector3, toRoot(vec) -> [x,y,z] }
  constructor(rig, map) { this.rig = rig; this.map = map; this.sides = null; }
  _init() {
    const rig = this.rig, act = rig.actor; this.sides = {};
    if (this.map && this.map.sync) this.map.sync();
    act.root.updateMatrixWorld(true);
    const tmp = new THREE.Vector3();
    const P = (name) => { const i = rig.byName[name]; if (!i) return null; const v = i.bone.getWorldPosition(new THREE.Vector3()); act.root.worldToLocal(v); return v; };
    // spine chain joints (actor space, rest)
    this.J = { sp: P('Bip01 Spine'), sp1: P('Bip01 Spine1'), sp2: P('Bip01 Spine2'), nk: P('Bip01 Neck'), clL: P('Bip01 L Clavicle'), clR: P('Bip01 R Clavicle') };
    for (const side of ['L', 'R']) {
      const ua = rig.byName[`Bip01 ${side} UpperArm`], fa = rig.byName[`Bip01 ${side} Forearm`], hd = rig.byName[`Bip01 ${side} Hand`];
      if (!ua || !fa || !hd) continue;
      const S = P(ua.name), E = P(fa.name), W = P(hd.name);
      const fb = act.bones.get(`Bip01_${side}_Finger2`);
      let tip = null; if (fb) { tip = fb.getWorldPosition(new THREE.Vector3()); act.root.worldToLocal(tip); }
      const handDir = tip ? tip.clone().sub(W).normalize() : new THREE.Vector3(0, -0.2, -1).normalize();
      const rw = this.map ? this.map.toRoot(W, tmp) : [-W.x, W.y, -W.z];
      this.sides[side] = { ua, fa, hd, S, S0: S.clone(), L1: E.distanceTo(S), L2: W.distanceTo(E), d1: E.clone().sub(S).normalize(), d2: W.clone().sub(E).normalize(), handDir, restW: [rw[0], rw[1], rw[2]] };
    }
  }
  rest(side) { if (!this.sides) this._init(); const s = this.sides[side]; return s ? s.restW : [0, 0.5, 0.5]; }

  /** torso rotation + moved shoulder position from the pose (actor space; Qt = Q_spine*Q_spine1*Q_spine2*Q_neck) */
  _torso(P, side) {
    const s = this.sides[side];
    // compose the rotation of the ARM's parent chain: Spine -> Spine1 -> Spine2 -> Clavicle (NOT Neck: the neck/head
    // turn must never rotate the arm solution; including it skewed the reach by ~5-7 cm when the head looked at the chips)
    charQuat(_qt, P, 'Bip01 Spine'); charQuat(_qs, P, 'Bip01 Spine1'); _qt.multiply(_qs);
    charQuat(_qs, P, 'Bip01 Spine2'); _qt.multiply(_qs); charQuat(_qs, P, 'Bip01 ' + side + ' Clavicle'); _qt.multiply(_qs);
    // FK of the shoulder: p2' = p1 + R1(p2-p1); p3' = p2' + R2(p3-p2); p4' = p3' + R3(p4-p3); S' = p4' + R4(S-p4)
    const J = this.J; if (!J.sp || !J.sp1 || !J.sp2 || !J.nk) { _sa.copy(s.S0); return _qt; }
    charQuat(_q1, P, 'Bip01 Spine');
    charQuat(_q2, P, 'Bip01 Spine1'); _qz.copy(_q1).multiply(_q2);
    _pa.copy(J.sp1).sub(J.sp).multiplyScalar(1).applyQuaternion(_q1).add(J.sp);          // p2'
    _rr.copy(J.sp2).sub(J.sp1).applyQuaternion(_qz).add(_pa);                               // p3'
    charQuat(_q1, P, 'Bip01 Spine2'); _qs.copy(_qz).multiply(_q1);                // R3
    _pb.copy(J.nk).sub(J.sp2).applyQuaternion(_qs).add(_rr);                                // p4'
    const cl = side === 'R' ? J.clR : J.clL;
    if (cl) {   // clavicle protraction / elevation in the Spine2 frame, then the accumulated spine rotation
      charQuat(_qc, P, 'Bip01 ' + side + ' Clavicle');
      _cv.copy(s.S0).sub(cl).applyQuaternion(_qc).add(cl).sub(J.sp2).applyQuaternion(_qs).add(_rr); _sa.copy(_cv);
    } else _sa.copy(s.S0).sub(J.nk).applyQuaternion(_qt).add(_pb);                              // S'
    // engine-supplied correction (actor space): the real skinned shoulder vs this FK model, measured once per frame
    // on the armature after the posture pass — keeps solve()/rawD exact while the torso lean bends the spine
    const fx = this.fix && this.fix[side]; if (fx) { _sa.x += fx[0]; _sa.y += fx[1]; _sa.z += fx[2]; }
    return _qt;
  }
  /** model shoulder position in root-local for the current pose P (for the engine's shoulder-fix calibration) */
  shoulderRoot(P, side, out) {
    this._torso(P, side);
    const r = this.map ? this.map.toRoot(_sa, _pv) : [-_sa.x, _sa.y, -_sa.z];
    out[0] = r[0]; out[1] = r[1]; out[2] = r[2]; return out;
  }

  /** solve: T = wrist target (root-local), pole = elbow hint direction (root-local), dir = finger direction target (root-local) or null, roll = palm roll about the finger axis (radians) */
  solve(P, side, T, pole, dir, roll) {
    if (!this.sides) this._init();
    const s = this.sides[side]; if (!s) return;
    // torso compensation: T is root-local; convert to actor space, then undo the torso transform to the rest frame
    if (this.map) this.map.toActor(T[0], T[1], T[2], _D); else _D.set(-T[0], T[1], -T[2]);
    this._torso(P, side);
    _D.sub(_sa).applyQuaternion(_qi.copy(_qt).invert()).add(s.S0);
    _D.sub(s.S0);
    let d = _D.length(); const dmax = s.L1 + s.L2 - 0.015;
    // minimum distance keeps the elbow interior angle >= ~24° (no fully folded self-intersecting arm)
    const dmin = Math.max(Math.abs(s.L1 - s.L2) + 0.03, Math.sqrt(Math.max(0.0004, s.L1 * s.L1 + s.L2 * s.L2 - 2 * s.L1 * s.L2 * Math.cos(0.42))));
    const rawD = d;
    if (this.dbg) this.dbg.push([side, +d.toFixed(3), +dmax.toFixed(3), [+_sa.x.toFixed(3), +_sa.y.toFixed(3), +_sa.z.toFixed(3)], [+s.S0.x.toFixed(3), +s.S0.y.toFixed(3), +s.S0.z.toFixed(3)]]);
    if (d < 1e-5) { _D.set(0, -1, 0); d = 1; }
    d = Math.max(dmin, Math.min(dmax, d)); _n.copy(_D).normalize();
    const cosA = (s.L1 * s.L1 + d * d - s.L2 * s.L2) / (2 * s.L1 * d), sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
    if (pole) {
      if (this.map) { this.map.toActor(pole[0], pole[1], pole[2], _pv); this.map.toActor(0, 0, 0, _p0); _pv.sub(_p0); } else _pv.set(-pole[0], pole[1], -pole[2]);
      _pv.applyQuaternion(_qi.copy(_qt).invert());
    } else _pv.set(side === 'R' ? 0.65 : -0.65, -0.5, -0.12);
    _perp.copy(_pv).addScaledVector(_n, -_pv.dot(_n)); if (_perp.lengthSq() < 1e-8) _perp.set(0, -1, 0); _perp.normalize();
    _E.copy(s.S0).addScaledVector(_n, s.L1 * cosA).addScaledVector(_perp, s.L1 * sinA);
    _q1.setFromUnitVectors(s.d1, _perp.copy(_E).sub(s.S0).normalize());
    _df.set(s.S0.x, s.S0.y, s.S0.z).addScaledVector(_n, d).sub(_E).normalize();
    _qi.copy(_q1).invert(); _df.applyQuaternion(_qi);
    _q2.setFromUnitVectors(s.d2, _df);
    this._put(P, s.ua, _q1); this._put(P, s.fa, _q2);
    if (dir) {
      if (this.map) { this.map.toActor(dir[0], dir[1], dir[2], _pv); this.map.toActor(0, 0, 0, _p0); _df.copy(_pv).sub(_p0); } else _df.set(-dir[0], dir[1], -dir[2]);
      if (_df.lengthSq() < 1e-8) _df.set(0, 0, -1); _df.normalize();
      _df.applyQuaternion(_qi.copy(_qt).invert());            // into the rest frame
      _qi.setFromUnitVectors(s.handDir, _df);                 // align rest finger dir → wanted dir (rest frame)
      if (roll) { _qv.setFromAxisAngle(_df, roll); _qi.premultiply(_qv); }   // palm roll about the finger axis
      _qv.copy(_q1).multiply(_q2).invert().multiply(_qi);     // into the forearm frame
      this._put(P, s.hd, _qv);
    }
    // solved joint positions in root-local (for the collider pass in engine.js)
    _cv.copy(_E).sub(s.S0).applyQuaternion(_qt).add(_sa);        // elbow (actor space)
    _df.copy(_n).multiplyScalar(d).applyQuaternion(_qt).add(_sa); // wrist (actor space)
    const eL = this.map ? this.map.toRoot(_cv, _pv) : [-_cv.x, _cv.y, -_cv.z];
    const wL = this.map ? this.map.toRoot(_df, _pv) : [-_df.x, _df.y, -_df.z];
    const sL = this.map ? this.map.toRoot(_sa, _pv) : [-_sa.x, _sa.y, -_sa.z];
    const cosE = Math.max(-1, Math.min(1, (s.L1 * s.L1 + s.L2 * s.L2 - d * d) / (2 * s.L1 * s.L2)));
    return { E: [eL[0], eL[1], eL[2]], W: [wL[0], wL[1], wL[2]], S: [sL[0], sL[1], sL[2]], d, rawD, reach: s.L1 + s.L2, elbowAng: Math.acos(cosE) };
  }
  _put(P, info, q) {
    let { x, y, z, w } = q; if (w < 0) { x = -x; y = -y; z = -z; w = -w; }
    const i = info.index * 4; P.q[i] = x; P.q[i + 1] = y; P.q[i + 2] = z; P.q[i + 3] = w; P.qf[info.index] = 1;
  }
}
