// PKR 2027 — gesture tracks (procedural formulas, evaluated per frame, zero allocations).
// Torso/head channels (character space, see rigspace.js): +rx look up / limb lifts forward-up (spine: +rx leans BACK, -rx bows FORWARD),
// +ry turns to the character's LEFT, +rz rolls the top to the LEFT.
// Arms: analytic 2-bone IK (anim/ik.js) with wrist targets in ROOT-LOCAL coords: x = character's LEFT (+), y = up, z = FORWARD (+).
import { setB, addM, addLR, fingers, BI } from './rigspace.js';
import * as THREE from '../../../vendor/three/three.module.js';
const _qA = new THREE.Quaternion(), _qB = new THREE.Quaternion();
const AXc = new THREE.Vector3(1, 0, 0), AYc = new THREE.Vector3(0, 1, 0), AZc = new THREE.Vector3(0, 0, 1);
// character-space quat channel on a bone (composed with eulers as E*Q in rigspace.apply); used for clavicle protraction
function addQ(P, name, axis, ang) {
  if (!ang) return; const bi = BI[name]; if (bi === undefined) return; const o = bi * 4;
  _qA.setFromAxisAngle(axis, ang);
  _qB.set(P.q[o], P.q[o + 1], P.q[o + 2], P.q[o + 3]);
  _qB.premultiply(_qA); P.q[o] = _qB.x; P.q[o + 1] = _qB.y; P.q[o + 2] = _qB.z; P.q[o + 3] = _qB.w;
}
const clavR = (P, k) => addQ(P, 'Bip01 R Clavicle', AYc, 0.42 * k);   // R shoulder swings forward (char space: R = +x, forward = -z)
const clavL = (P, k) => addQ(P, 'Bip01 L Clavicle', AYc, -0.42 * k);

const SAT = (t, a, b) => { const u = Math.max(0, Math.min(1, (t - a) / (b - a))); return u * u * (3 - 2 * u); };
const BUMP = (t, a, b) => { if (t <= a || t >= b) return 0; const u = (t - a) / (b - a); return Math.sin(Math.PI * u); };
const PULSE = (t, c, w) => { const u = (t - c) / w; return u < -1 || u > 1 ? 0 : 0.5 + 0.5 * Math.cos(Math.PI * u); };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const OUT = (side) => (side === 'R' ? 1 : -1);
const IN = (side) => (side === 'R' ? 1 : -1);

// scratch target arrays (tracks run sequentially)
const T0 = [0, 0, 0], T1 = [0, 0, 0], T2 = [0, 0, 0], T3 = [0, 0, 0], D0 = [0, 0, 0], D1 = [0, 0, 0], D2 = [0, 0, 0];
const mix3 = (out, a, b, u) => { out[0] = a[0] + (b[0] - a[0]) * u; out[1] = a[1] + (b[1] - a[1]) * u; out[2] = a[2] + (b[2] - a[2]) * u; return out; };
const set3 = (out, x, y, z) => { out[0] = x; out[1] = y; out[2] = z; return out; };
const norm3 = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const POLE_R = [-0.6, -0.55, -0.05], POLE_L = [0.6, -0.55, -0.05];
/** wrist target reaching toward direction yaw (root-local: + = left) at distance d from the shoulder, height y */
const reach3 = (out, side, yaw, d, y) => { const sx = side === 'R' ? -0.19 : 0.19; return set3(out, sx + d * Math.sin(yaw), y, 0.06 + d * Math.cos(yaw)); };

// euler arm helper for small micro beats (dealer / generic)
function arm(P, side, ua, fa, hd) {
  if (ua) setB(P, `Bip01 ${side} UpperArm`, ua[0], (ua[1] || 0) * IN(side), (ua[2] || 0) * OUT(side), ua[3] || 0);
  if (fa) setB(P, `Bip01 ${side} Forearm`, fa[0], (fa[1] || 0) * IN(side), (fa[2] || 0) * OUT(side), fa[3] || 0);
  if (hd) setB(P, `Bip01 ${side} Hand`, hd[0], (hd[1] || 0) * IN(side), (hd[2] || 0) * OUT(side), hd[3] || 0);
}

// targets (root-local)
const C_CLAP_IN = [-0.011, 1.200, 0.300], C_CLAP_IN_L = [0.011, 1.200, 0.332];   // palms on the centre line, left hand slightly nearer (no finger collision)
const C_CLAP_OUT = [-0.42, 1.225, 0.235], C_CLAP_OUT_L = [0.42, 1.225, 0.235];
const C_HEART = [0.030, 1.050, 0.278], C_BELLY = [-0.075, 0.905, 0.230];   // on top of the chest / on the belly, not inside the torso
const C_FIST_R = [-0.32, 1.60, 0.18], C_FIST_L = [0.32, 1.60, 0.18];

// ------------------------------------------------------------------ APPLAUD --
const CLAPS = [0.64, 1.02, 1.38, 1.76, 2.22];
function clapOpen(t) {
  if (t <= 0.36 || t >= CLAPS[CLAPS.length - 1]) return 0;
  let a = 0.36;
  for (let i = 0; i < CLAPS.length; i++) {
    if (t <= CLAPS[i]) { const u = (t - a) / (CLAPS[i] - a); return Math.pow(Math.abs(Math.sin(Math.PI * u)), 0.72); }
    a = CLAPS[i];
  }
  return 0;
}
function applaudPose(t, ctx, P) {
  const yw = clamp(ctx.yaw || 0, -1.2, 1.2), pt = clamp(ctx.pitch || 0.10, 0.0, 0.4);
  const rec = SAT(t, 0.0, 0.28);
  const open = SAT(t, 0.26, 0.60);
  const hon = SAT(t, 1.98, 2.36);
  const cl = SAT(t, 0.56, 0.66) * (1 - SAT(t, 1.94, 2.12));
  const o = clapOpen(t);
  const chatter = cl * (0.6 + 0.4 * o);
  const turn = clamp(yw * 0.42, -0.55, 0.55) * (0.35 * rec + 0.65 * open);
  // torso: come off the back rest, turn toward the receiver, follow the clap rhythm, bow at the end
  setB(P, 'Bip01 Spine', 0.05 * rec - 0.11 * hon + 0.018 * chatter, turn * 0.22, 0, 0);
  setB(P, 'Bip01 Spine1', 0.065 * rec - 0.14 * hon + 0.03 * o * cl - 0.02 * cl, turn * 0.34, 0.03 * hon, 0);
  setB(P, 'Bip01 Spine2', 0.05 * rec - 0.10 * hon - 0.025 * o * cl + 0.02 * cl, turn * 0.40 + 0.05 * hon, 0, 0);
  const hy = clamp(yw * 0.62, -0.95, 0.95) * (0.45 * rec + 0.55 * open);
  setB(P, 'Bip01 Neck', -pt * 0.35 * (1 - hon) + 0.035 * rec - 0.07 * hon + 0.02 * Math.sin(t * 9.4) * chatter, hy * 0.36, 0, 0);
  setB(P, 'Bip01 Head', 0.10 * rec - pt * 0.62 * (1 - hon) - 0.02 * Math.sin(t * 9.4) * chatter - 0.08 * hon, hy * 0.64, 0.06 * rec * Math.sign(yw || 1), 0);
  // arms via IK: rest → clap (palms facing each other, on the centre line at contact, wide open between) → honour reach
  const rW = ctx.restW('R'), lW = ctx.restW('L');
  { // right
    mix3(T0, C_CLAP_IN, C_CLAP_OUT, o); T0[1] += 0.035 * Math.sin(Math.PI * o);
    mix3(T1, rW, T0, open * (1 - hon));
    reach3(T2, 'R', yw + 0.12, 0.55, 1.215 + 0.02 * open);
    mix3(T3, T1, T2, hon);
    // fingers: slightly inward + up for the claps; open palm toward the receiver for the honour reach
    const cx = 0.05 + 0.24 * o, cyy = 0.985 - 0.05 * o, cz = 0.20 - 0.10 * o;
    const rx2 = Math.sin(yw + 0.12) * 0.9, rz2 = Math.cos(yw + 0.12) * 0.9;
    set3(D0, cx + (rx2 - cx) * hon, cyy + (0.12 - cyy) * hon, cz + (rz2 - cz) * hon);
    const roll = 1.42 * (1 - 0.12 * o) * (1 - hon) + 0.35 * hon;    // +roll = R palm turns inward (toward the centre)
    ctx.ik(P, 'R', T3, [-0.95, -0.38 - 0.15 * o, 0.0], D0, roll);
    fingers(P, 'R', 0.16 + 0.16 * (1 - o) * cl - 0.06 * hon, 0.10 + 0.30 * o * cl + 0.5 * hon, 0.08 + 0.14 * (1 - o) * cl);
  }
  { // left: claps, then lands earlier (settles toward the rail) while the right hand honours
    const landL = SAT(t, 2.02, 2.32);
    mix3(T0, C_CLAP_IN_L, C_CLAP_OUT_L, o); T0[1] += 0.035 * Math.sin(Math.PI * o);
    mix3(T1, lW, T0, open * (1 - 0.85 * landL));
    const cx = -0.05 - 0.24 * o;
    set3(D1, cx * (1 - 0.85 * landL) + (-0.10) * 0.85 * landL, 0.985 - 0.05 * o - 0.6 * 0.85 * landL, 0.20 - 0.10 * o);
    ctx.ik(P, 'L', T1, [0.95, -0.38 - 0.15 * o, 0.0], open > 0.05 ? D1 : null, -1.42 * (1 - 0.12 * o) * (1 - 0.6 * landL));
    fingers(P, 'L', 0.16 + 0.16 * (1 - o) * cl, 0.10 + 0.30 * o * cl, 0.08 + 0.14 * (1 - o) * cl);
  }
  addLR(P, 'BrowOuterUp', 0.55 * rec + 0.15 * open);
  addM(P, 'BrowInnerUp', 0.40 * rec);
  addM(P, 'JawOpen', 0.26 * rec + 0.16 * open + (0.20 + 0.12 * o) * cl + 0.10 * hon);
  addLR(P, 'MouthSmile', 0.45 * rec + 0.45 * open + 0.10 * hon);
  addLR(P, 'CheekSquint', 0.25 * rec + 0.45 * open + 0.15 * chatter);
  addLR(P, 'EyeSquint', 0.10 * rec + 0.35 * open + 0.15 * chatter);
  addLR(P, 'MouthDimple', 0.25 * open);
  P.r[4] += 0.04 * rec - 0.06 * hon;
  P.r[0] += 0.02 * rec * Math.sign(yw || 1);
}

// ------------------------------------------------------------------- THANKS --
function thanksPose(t, ctx, P) {
  const yw = clamp(ctx.yaw || 0, -1.2, 1.2), pt = clamp(ctx.pitch || 0.1, 0, 0.4);
  const hand = SAT(t, 0.0, 0.34);
  const bow = SAT(t, 0.40, 0.92) * (1 - SAT(t, 1.72, 2.18));
  const give = SAT(t, 1.52, 1.86);
  const chin = SAT(t, 1.96, 2.28);
  const turn = clamp(yw * 0.35, -0.45, 0.45) * (0.4 + 0.6 * give);
  setB(P, 'Bip01 Spine', -0.40 * bow - 0.02 * hand, turn * 0.25, 0, 0);      // bow from the hips with a straight back
  setB(P, 'Bip01 Spine1', -0.08 * bow - 0.02 * hand, turn * 0.35, 0, 0);
  setB(P, 'Bip01 Spine2', -0.04 * bow, turn * 0.35, 0, 0);
  setB(P, 'Bip01 Neck', -0.03 * bow + 0.09 * chin, clamp(yw * 0.5, -0.7, 0.7) * 0.4, 0, 0);
  setB(P, 'Bip01 Head', -0.07 * bow * (1 - 0.8 * chin) + 0.05 * chin - pt * 0.4 * (1 - bow), clamp(yw * 0.55, -0.8, 0.8) * 0.6, 0, 0);
  // right hand: flat ON the chest (hand in front of the torso, palm toward it) → then a big open-hand give-back toward the sender
  const rW = ctx.restW('R');
  mix3(T0, rW, C_HEART, hand * (1 - give));
  T0[2] += 0.17 * bow * (1 - give); T0[1] -= 0.07 * bow * (1 - give);     // the hand stays on the chest while bowing
  reach3(T1, 'R', yw + 0.16, 0.56, 1.11);
  mix3(T2, T0, T1, give);
  // fingers point up-left across the heart; rolled so the palm faces the chest. Give-back: palm open toward the receiver.
  set3(D0, -0.50 + 1.0 * give, 0.84 - 0.55 * give, 0.05 + 0.30 * give);
  ctx.ik(P, 'R', T2, [-0.55, -0.6, 0.15], D0, 2.95 * (1 - give) + 0.25 * give);    // palm flat against the chest, then open to the receiver
  fingers(P, 'R', 0.16 * hand * (1 - give) + 0.04, 0.06 + 0.6 * give, 0.10 * hand);
  addLR(P, 'BrowInnerUp', 0.30 * hand * (1 - 0.5 * give));
  addLR(P, 'BrowOuterUp', 0.22 * give);
  addM(P, 'JawOpen', 0.12 * hand + 0.16 * give);
  addLR(P, 'MouthSmile', 0.45 * hand + 0.40 * give);
  addLR(P, 'CheekSquint', 0.35 * give + 0.15 * hand);
  addLR(P, 'EyeSquint', 0.20 * give);
  addLR(P, 'MouthDimple', 0.30 * give);
  P.r[4] += 0.05 * give;
  P.r[3] += 0.03 * give;
}

// -------------------------------------------------------------------- LAUGH --
function laughPose(t, ctx, P) {
  const gasp = BUMP(t, 0.0, 0.30);
  const back = SAT(t, 0.10, 0.48) * (1 - 0.55 * SAT(t, 1.05, 1.5));
  const fwd = SAT(t, 1.0, 1.38) * (1 - 0.55 * SAT(t, 1.75, 2.2));
  const settle = SAT(t, 2.05, 2.45);
  const shake = Math.sin(t * 26) * (0.5 + 0.5 * Math.sin(t * 7.3)) * (0.35 * SAT(t, 0.35, 0.6) + 0.65 * SAT(t, 1.25, 1.6)) * (1 - 0.8 * settle);
  const grab = SAT(t, 0.85, 1.3) * (1 - 0.35 * settle);
  setB(P, 'Bip01 Spine', 0.06 * gasp + 0.20 * back - 0.20 * fwd, 0, 0, 0);
  setB(P, 'Bip01 Spine1', 0.05 * gasp + 0.16 * back - 0.16 * fwd + 0.015 * shake, 0, 0, 0);
  setB(P, 'Bip01 Spine2', 0.04 * gasp + 0.10 * back - 0.10 * fwd - 0.012 * shake, 0, 0, 0);
  setB(P, 'Bip01 Neck', 0.06 * gasp + 0.12 * back - 0.06 * fwd + 0.02 * shake, 0, 0, 0);
  setB(P, 'Bip01 Head', 0.10 * gasp + 0.26 * back - 0.16 * fwd + 0.03 * shake * 1.6, 0.06 * shake, 0.04 * back, 0);
  const rW = ctx.restW('R'), lW = ctx.restW('L');
  mix3(T0, rW, C_BELLY, grab); T0[2] += (0.11 * fwd - 0.05 * back) * grab; T0[1] += (-0.04 * fwd + 0.02 * back) * grab; ctx.ik(P, 'R', T0, [-0.6, -0.3, 0.0]);
  fingers(P, 'R', 0.32 * grab + 0.10, 0.15 * grab, 0.25 * grab);
  { const slap = Math.max(BUMP(t, 0.98, 1.14), 0.6 * BUMP(t, 1.5, 1.66)); set3(T1, lW[0] + 0.03, lW[1] + 0.075 * slap, lW[2] - 0.05 * slap); mix3(T2, lW, T1, 1); ctx.ik(P, 'L', slap > 0.02 ? T1 : null, POLE_L); }
  fingers(P, 'L', 0.15, 0.3 * gasp, 0.15);
  addLR(P, 'BrowOuterUp', 0.35 * gasp + 0.20 * back);
  addM(P, 'BrowInnerUp', 0.25 * back);
  addM(P, 'JawOpen', 0.22 * gasp + 0.38 * back + 0.10 * fwd + 0.10 * Math.abs(shake) + 0.18 * grab);
  addLR(P, 'MouthSmile', 0.35 * back + 0.25 * fwd + 0.15 * settle);
  addLR(P, 'CheekSquint', 0.55 * back + 0.35 * fwd + 0.25 * grab);
  addLR(P, 'EyeSquint', 0.62 * back + 0.45 * fwd + 0.25 * grab);
  addLR(P, 'MouthDimple', 0.35 * back);
  addLR(P, 'EyeWide', 0.30 * gasp);
  P.r[4] += 0.05 * back - 0.04 * fwd;
}

// ---------------------------------------------------------------- TABLE ACTIONS
function checkPose(t, ctx, P) {
  const lift = SAT(t, 0.0, 0.22) * (1 - SAT(t, 0.66, 0.98));
  const tap1 = PULSE(t, 0.36, 0.085), tap2 = PULSE(t, 0.50, 0.085);
  const tap = Math.max(tap1, tap2);
  const liftW = BUMP(t, 0.0, 0.32);
  P.r[2] += 0.022 * liftW;
  setB(P, 'Bip01 Spine2', -0.035 * liftW - 0.02 * tap, 0.05 * liftW, 0, 0);
  setB(P, 'Bip01 Spine', -0.05 * liftW, 0, 0, 0);
  setB(P, 'Bip01 Head', -0.10 * lift * 0.8 - 0.03 * tap, 0.05 * liftW, 0, 0);
  // right hand lifts a little off the rail, wrist stays supported, two decided finger taps on the padded rail
  const rW = ctx.restW('R');
  set3(T0, rW[0] * 0.94, rW[1] + 0.034 * lift - 0.020 * tap, rW[2] + 0.030 * lift + 0.012 * tap);
  mix3(T1, rW, T0, Math.max(lift, tap * 0.9));
  ctx.ik(P, 'R', T1, [-0.55, -0.35, 0.05]);
  // index + middle extended and tapping, others curled
  fingers(P, 'R', 0.78, 0.06, 0.65);
  const ext = 1 - 0.85 * tap;
  for (const f of [1, 2]) { setB(P, `Bip01 R Finger${f}`, 0, 0, 0.15 * ext - 0.20 * tap, 0); setB(P, `Bip01 R Finger${f}1`, 0, 0, 0.10 * ext - 0.25 * tap, 0); setB(P, `Bip01 R Finger${f}2`, 0, 0, 0.05 * ext, 0); }
  addLR(P, 'BrowDown', 0.10 * liftW); addM(P, 'MouthPressLeft', 0.12 * liftW); addM(P, 'MouthPressRight', 0.12 * liftW);
  addLR(P, 'MouthSmile', 0.10 * liftW);
}

// call / bet / raise / allin — first half of ONE continuous chip action: look to the stack, thumb+index pick,
// the hand reaches the player's real reserve stack (exact root-local target ctx.pickT) and stays there.
// world.bet() then plays 'betPush' (second half): the hand pushes those chips to the bet spot (ctx.pushT) and returns in an arc.
function chipPushPose(t, ctx, P, mode) {
  const allin = mode === 'allin';
  const toStack = SAT(t, 0.0, 0.20), pick = BUMP(t, 0.14, 0.40), hold = SAT(t, 0.30, 0.44);
  ctx.pushMode = mode;
  const cy = clamp(ctx.chipYaw || 0, -1.0, 1.0);
  const lean = toStack * 0.65 + hold * 0.35;                      // small weight transfer; engine reach-assist adds the rest
  const eyes = SAT(t, 0.0, 0.11) * (1 - SAT(t, 0.34, 0.44));      // eyes first: brow lift + yaw lead
  const chin = SAT(t, 0.07, 0.24) * (1 - SAT(t, 0.36, 0.44));     // then the chin / head pitch follows
  const turn = clamp(cy * 0.5 * toStack, -0.45, 0.45);
  P.r[2] += 0.030 * toStack;                  // root shift <= 0.04: the hips stay on the chair, the torso leans over the rail
  setB(P, 'Bip01 Spine', -0.42 * 0.11 * lean, turn * 0.20, 0, 0);
  setB(P, 'Bip01 Spine1', -0.34 * 0.11 * lean, turn * 0.34, 0, 0);
  setB(P, 'Bip01 Spine2', -0.22 * 0.11 * lean, turn * 0.40, 0, 0);
  clavR(P, 0.72 * toStack + 0.22 * hold);
  setB(P, 'Bip01 Neck', -(0.05 + 0.06 * toStack) * chin, cy * 0.22 * SAT(t, 0.03, 0.20), 0, 0);
  setB(P, 'Bip01 Head', -(0.07 + 0.10 * toStack) * chin, cy * 0.42 * SAT(t, 0.0, 0.14), 0, 0);
  addLR(P, 'BrowInnerUp', 0.16 * eyes + 0.05 * hold);
  const rW = ctx.restW('R'), lW = ctx.restW('L');
  if (ctx.pickT) set3(T0, ctx.pickT[0], ctx.pickT[1], ctx.pickT[2]); else reach3(T0, 'R', cy, 0.44, 0.88);
  mix3(T2, rW, T0, toStack);
  // palm down, fingers toward the stack (direction computed from the real stack position when available)
  const pd = ctx.pickDir ? norm3(ctx.pickDir) : null;
  if (pd) { D0[0] = pd[0]; D0[1] = pd[1]; D0[2] = pd[2]; } else set3(D0, 0.05, 0.16, 0.98);
  ctx.ik(P, 'R', T2, [-0.6, -0.5, 0.05], D0, 0.0);
  const pinch = 0.5 * pick + 0.5 * hold;
  fingers(P, 'R', 0.14 + 0.24 * pinch, 0.10 + 0.14 * pick, 0.14 + 0.18 * pinch);   // gentle pinch: tips rest on the stack top, never dive into the cloth
  if (allin) {
    if (ctx.pickT) set3(T0, ctx.pickT[0] + 0.05, ctx.pickT[1], ctx.pickT[2] - 0.02); else set3(T0, 0.06, 0.86, 0.42);
    mix3(T1, lW, T0, toStack);
    ctx.ik(P, 'L', T1, [0.6, -0.5, 0.05], D0, 0.0);
    fingers(P, 'L', 0.16 + 0.26 * pinch, 0.10 + 0.14 * pick, 0.15 + 0.22 * pinch);
  }
  addLR(P, 'BrowDown', 0.10 * (pick + hold));
  addM(P, 'MouthPressLeft', 0.12 * pick); addM(P, 'MouthPressRight', 0.12 * pick);
}

function betPushPose(t, ctx, P) {   // second half of ONE continuous chip action: from the held pick pose → push → open hand → return arc
  const mode = ctx.pushMode || 'bet';
  const allin = mode === 'allin', call = mode === 'call';
  const push = SAT(t, 0.10, 0.44), rel = SAT(t, 0.44, 0.58), backStart = call ? 0.50 : 0.56, back = SAT(t, backStart, call ? 0.86 : 0.95);
  const by = clamp(ctx.betYaw || 0, -0.9, 0.9);
  const hd = (1 - back) * (0.62 + 0.38 * push);                  // head look-down, continuous from the pick pose
  // starts EXACTLY at the chipPush hold pose (lw = 1, clavicle 0.94, head 0.11/0.17, root 0.030) so the hand continues
  // without a jump, then straightens a little while pushing and returns with the arc back
  const lw = (1 - (call ? 0.10 : 0.22) * push) * (1 - back);
  setB(P, 'Bip01 Spine', -0.42 * 0.11 * lw, 0, 0, 0);
  setB(P, 'Bip01 Spine1', -0.34 * 0.11 * lw, 0, 0, 0);
  setB(P, 'Bip01 Spine2', -0.22 * 0.11 * lw, 0, 0, 0);
  clavR(P, (0.94 - 0.25 * push) * (1 - back));
  setB(P, 'Bip01 Neck', -0.11 * hd, 0, 0, 0); setB(P, 'Bip01 Head', -0.17 * hd, 0, 0, 0);
  P.r[2] += 0.030 * (1 - back);
  const rW = ctx.restW('R');
  if (ctx.pickT && ctx.pushT) {
    mix3(T0, ctx.pickT, ctx.pushT, push);
    T0[1] += (call ? 0.015 : 0.03) * Math.sin(Math.PI * push);
    if (call) { T0[2] += 0.03 * Math.sin(Math.PI * push); T0[1] += 0.05 * Math.sin(Math.PI * back); }
    mix3(T1, T0, rW, back * back);
  } else {
    if (ctx.pushT) set3(T0, ctx.pushT[0], ctx.pushT[1], ctx.pushT[2]); else reach3(T0, 'R', by, 0.56, 0.82);
    mix3(T1, rW, T0, push * (1 - 0.8 * back) + back * 0.15);
  }
  const pd = ctx.pickDir ? norm3(ctx.pickDir) : [0.05, 0.16, 0.98], qd = ctx.pushDir ? norm3(ctx.pushDir) : [0.05, 0.16, 0.98];
  mix3(D0, pd, qd, push);
  // release: fingers relax toward the open palm direction while the hand returns
  D0[0] = D0[0] + (0.05 - D0[0]) * back; D0[1] = D0[1] + (-0.35 + 0.3 * back - D0[1]) * back; D0[2] = D0[2] + (0.94 - D0[2]) * back;
  ctx.ik(P, 'R', T1, [-0.6, -0.35, 0.05], D0, 0.0);
  fingers(P, 'R', 0.22 + 0.18 * (1 - rel) - 0.14 * rel + 0.12 * back, 0.10 + 0.24 * rel, 0.24);
  if (allin) {
    const lW = ctx.restW('L');
    if (ctx.pickT && ctx.pushT) { const px = ctx.pickT[0] + 0.05, pz = ctx.pickT[2] - 0.02, qx = ctx.pushT[0] - 0.04, qz = ctx.pushT[2] - 0.03; mix3(T2, [px, ctx.pickT[1], pz], [qx, ctx.pushT[1], qz], push); T2[1] += 0.03 * Math.sin(Math.PI * push); mix3(T3, T2, lW, back * back); ctx.ik(P, 'L', T3, [0.6, -0.5, 0.05], D0, 0.0); }
    fingers(P, 'L', 0.30 + 0.25 * (1 - rel) - 0.2 * rel + 0.15 * back, 0.10 + 0.30 * rel, 0.30);
  }
}

function foldPose(t, ctx, P) {
  const gather = SAT(t, 0.0, 0.30), push = SAT(t, 0.32, 0.68), release = SAT(t, 0.66, 0.82), settle = SAT(t, 0.72, 1.0);
  P.r[2] += 0.028 * gather * (1 - 0.8 * settle);
  setB(P, 'Bip01 Spine', -0.12 * gather - 0.06 * push + 0.09 * settle, 0, 0, 0);
  setB(P, 'Bip01 Spine1', -0.10 * gather - 0.05 * push + 0.06 * settle, 0, 0, 0);
  setB(P, 'Bip01 Spine2', -0.06 * gather - 0.03 * push + 0.04 * settle, 0.06 * push * (1 - settle), 0, 0);
  setB(P, 'Bip01 Head', -0.10 * gather - 0.04 * push + 0.10 * settle, 0.05 * push * (1 - settle), 0, 0);
  const rW = ctx.restW('R');
  set3(T0, rW[0] * 0.66, rW[1] - 0.006, rW[2] + 0.11);   // fingers gather the cards just inside the rail
  set3(T1, rW[0] * 0.80, rW[1] - 0.010, rW[2] + 0.21);   // one generous push toward the dealer
  mix3(T2, rW, T0, gather * (1 - 0.8 * settle));
  mix3(T3, T2, T1, push * (1 - 0.85 * settle));
  ctx.ik(P, 'R', T3, [-0.5, -0.35, 0.1]);
  fingers(P, 'R', 0.18 + 0.55 * gather + 0.35 * push * (1 - release) - 0.7 * release, 0.10 + 0.45 * release, 0.2 * gather + 0.3 * push);
  addLR(P, 'BrowDown', 0.2 * gather + 0.15 * push);
  addM(P, 'MouthFrownLeft', 0.25 * (gather + push) * (1 - 0.6 * settle)); addM(P, 'MouthFrownRight', 0.25 * (gather + push) * (1 - 0.6 * settle));
  addM(P, 'MouthPressLeft', 0.2 * push); addM(P, 'MouthPressRight', 0.2 * push);
}

// ------------------------------------------------------------- WIN / LOSE / MISC
function winPose(t, ctx, P) {
  const up = SAT(t, 0.0, 0.28) * (1 - SAT(t, 1.05, 1.6));
  const pump = Math.sin(Math.max(0, t - 0.2) * 7.2) * up;
  const bow = SAT(t, 1.15, 1.6);
  setB(P, 'Bip01 Spine', 0.10 * up - 0.08 * bow, 0, 0.03 * pump, 0);
  setB(P, 'Bip01 Spine1', 0.08 * up - 0.06 * bow, 0, 0, 0);
  setB(P, 'Bip01 Spine2', 0.05 * up, 0, 0, 0);
  setB(P, 'Bip01 Head', 0.16 * up - 0.10 * bow, 0, 0, 0);
  const rW = ctx.restW('R'), lW = ctx.restW('L');
  mix3(T0, C_FIST_R, [-0.26, 1.42, 0.24], 0.5 + 0.5 * pump); mix3(T1, rW, T0, up); ctx.ik(P, 'R', T1, [-0.7, -0.35, 0.0]);
  mix3(T0, C_FIST_L, [0.26, 1.42, 0.24], 0.5 - 0.5 * pump); mix3(T1, lW, T0, up); ctx.ik(P, 'L', T1, [0.7, -0.35, 0.0]);
  fingers(P, 'R', 0.85 * up + 0.1, 0.1, 0.7 * up); fingers(P, 'L', 0.85 * up + 0.1, 0.1, 0.7 * up);
  addM(P, 'JawOpen', 0.30 * up); addLR(P, 'BrowOuterUp', 0.4 * up); addLR(P, 'CheekSquint', 0.5 * up); addLR(P, 'EyeSquint', 0.35 * up);
}
function losePose(t, ctx, P) {
  const down = SAT(t, 0.0, 0.45) * (1 - 0.25 * SAT(t, 1.1, 1.4));
  setB(P, 'Bip01 Spine', -0.14 * down, 0, 0, 0); setB(P, 'Bip01 Spine1', -0.12 * down, 0, 0, 0); setB(P, 'Bip01 Spine2', -0.08 * down, 0, 0, 0);
  setB(P, 'Bip01 Neck', -0.12 * down, 0, 0, 0); setB(P, 'Bip01 Head', -0.24 * down + 0.04 * down * Math.sin(t * 5), 0.05 * down, 0, 0);
  P.r[1] -= 0.02 * down;
  addM(P, 'MouthFrownLeft', 0.45 * down); addM(P, 'MouthFrownRight', 0.45 * down); addM(P, 'BrowInnerUp', 0.35 * down); addLR(P, 'BrowDown', 0.15 * down);
}
function showPose(t, ctx, P) {
  const peek = SAT(t, 0.0, 0.25) * (1 - SAT(t, 0.75, 1.15));
  setB(P, 'Bip01 Spine1', -0.10 * peek, 0, 0, 0); setB(P, 'Bip01 Spine2', -0.08 * peek, 0, 0, 0);
  setB(P, 'Bip01 Head', -0.26 * peek, 0.10 * peek, 0.05 * peek, 0);
  const rW = ctx.restW('R'), lW = ctx.restW('L');
  // both hands cup the cards and lift the corners
  mix3(T0, lW, [0.13, 0.90, 0.38], peek); ctx.ik(P, 'L', T0, POLE_L); fingers(P, 'L', 0.25 * peek + 0.1, 0.3 * peek, 0.2 * peek);
  mix3(T1, rW, [-0.10, 0.89, 0.40], peek); ctx.ik(P, 'R', T1, POLE_R); fingers(P, 'R', 0.45 * peek + 0.1, 0.2 * peek, 0.3 * peek);
  addLR(P, 'BrowDown', 0.2 * peek); addM(P, 'MouthPressLeft', 0.2 * peek); addM(P, 'MouthPressRight', 0.2 * peek);
}
function thinkPose(t, ctx, P) {
  const w = SAT(t, 0.0, 0.3) * (1 - SAT(t, 0.8, 1.15));
  const tap = Math.sin(t * 6.5) * 0.03 * w;
  setB(P, 'Bip01 Spine2', -0.04 * w, 0.05 * w, 0, 0);
  setB(P, 'Bip01 Neck', -0.04 * w + tap, 0.08 * w, 0, 0);
  setB(P, 'Bip01 Head', 0.06 * w + tap, 0.12 * w, 0.14 * w, 0);
  const rW = ctx.restW('R');
  mix3(T0, rW, [-0.055, 1.12 + 0.012 * Math.sin(t * 5.0) * w, 0.215], w);
  ctx.ik(P, 'R', T0, [-0.5, -0.6, 0.2]);
  fingers(P, 'R', 0.25 * w + 0.1, 0.1, 0.35 * w);
  addLR(P, 'BrowDown', 0.18 * w); addM(P, 'BrowInnerUp', 0.25 * w); addM(P, 'MouthPressLeft', 0.15 * w); addM(P, 'MouthPressRight', 0.15 * w);
}

function trickPose(t, ctx, P) {
  const e = SAT(t, 0.0, 0.28) * (1 - SAT(t, 0.86, 1.10));
  const kind = ctx.trickKind || 'roll';
  const w = kind === 'flick' ? Math.sin(t * 22) : kind === 'shuffle' ? Math.sin(t * 16) : Math.sin(t * 7);
  const e2 = kind === 'flick' ? Math.max(0, Math.sin(t * 22)) : 0;
  setB(P, 'Bip01 Spine2', -0.03 * e, 0.05 * e, 0, 0); setB(P, 'Bip01 Head', -0.12 * e + 0.04 * e2, 0.16 * e, 0.06 * e, 0);
  const rW = ctx.restW('R');
  set3(T0, rW[0] + 0.10, rW[1] + 0.22 + 0.02 * w, rW[2] - 0.24);
  mix3(T1, rW, T0, e);
  ctx.ik(P, 'R', T1, [-0.6, -0.45, 0.1], [0.1, 0.35 + 0.1 * w, 0.93], 0.25 * w);
  fingers(P, 'R', 0.38 * e + 0.08 + (kind === 'flick' ? 0.25 * e2 : 0), 0.15 + 0.1 * e, 0.30 * e);
  setB(P, 'Bip01 R Hand', 0, 0, 0, 0.5 * w * e);
  addLR(P, 'MouthSmile', 0.20 * e);
}

// small legacy micro beats (dealer / generic)
function nodPose(t, ctx, P) { const e = BUMP(t, 0, ctx.dur || 0.6); setB(P, 'Bip01 Head', -0.22 * e, 0, 0, 0); setB(P, 'Bip01 Neck', -0.08 * e, 0, 0, 0); }
function nod2Pose(t, ctx, P) { const e = BUMP(t, 0, ctx.dur || 0.8); setB(P, 'Bip01 Head', -0.26 * e, 0, 0, 0); setB(P, 'Bip01 Spine2', -0.06 * e, 0, 0, 0); addLR(P, 'BrowInnerUp', 0.2 * e); }
function lookdownPose(t, ctx, P) { const e = BUMP(t, 0, ctx.dur || 1.4); setB(P, 'Bip01 Head', -0.30 * e, 0, 0, 0); setB(P, 'Bip01 Neck', -0.10 * e, 0, 0, 0); setB(P, 'Bip01 Spine1', -0.08 * e, 0, 0, 0); }
function shakePose(t, ctx, P) { const e = BUMP(t, 0, ctx.dur || 0.9); setB(P, 'Bip01 Head', 0, 0.26 * e * Math.sin(t * 14), 0, 0); setB(P, 'Bip01 Neck', 0, 0.10 * e * Math.sin(t * 14), 0, 0); }
function tiltPose(t, ctx, P) { const e = BUMP(t, 0, ctx.dur || 1.2); setB(P, 'Bip01 Head', 0.04 * e, 0.05 * e, 0.30 * e, 0); setB(P, 'Bip01 Neck', 0, 0, 0.10 * e, 0); }
function wavePose(t, ctx, P) { const e = BUMP(t, 0, ctx.dur || 1.0); const s = Math.sin(t * 10) * e; setB(P, 'Bip01 Head', 0.05 * e, 0, 0.12 * e, 0); const rW = ctx.restW('R'); set3(T0, rW[0] + 0.10 + 0.10 * s, rW[1] + 0.28, rW[2] - 0.22); mix3(T1, rW, T0, e); ctx.ik(P, 'R', T1, POLE_R); fingers(P, 'R', 0.08, 0.5 * e, 0.1); }
function leanbackPose(t, ctx, P) { const e = BUMP(t, 0, ctx.dur || 1.0); setB(P, 'Bip01 Spine', 0.10 * e, 0, 0, 0); setB(P, 'Bip01 Spine1', 0.08 * e, 0, 0, 0); setB(P, 'Bip01 Head', 0.06 * e, 0.10 * e, 0, 0); addLR(P, 'MouthSmile', 0.25 * e); }
function sleepPose(t, ctx, P) { const e = BUMP(t, 0, ctx.dur || 1.6); setB(P, 'Bip01 Head', -0.20 * e, 0, 0.22 * e, 0); setB(P, 'Bip01 Neck', -0.06 * e, 0, 0.10 * e, 0); setB(P, 'Bip01 Spine2', -0.04 * e, 0, 0.04 * e, 0); const lW = ctx.restW('L'); mix3(T0, lW, [0.10, 1.18, 0.20], e); ctx.ik(P, 'L', T0, POLE_L); fingers(P, 'L', 0.35 * e + 0.1, 0.1, 0.2 * e); }
function dealPose(t, ctx, P) {   // dealer/player tosses a card: right hand lifts off the rail and snaps forward a little
  const e = BUMP(t, 0, ctx.dur || 0.55);
  setB(P, 'Bip01 Spine1', -0.04 * e, 0, 0, 0); setB(P, 'Bip01 Head', -0.05 * e, 0, 0, 0);
  const rW = ctx.restW('R');
  set3(T0, rW[0] - 0.03, rW[1] + 0.11 * e, rW[2] + 0.07 * e);
  mix3(T1, rW, T0, 1);
  ctx.ik(P, 'R', T1, [-0.6, -0.4, 0.05], [0.05, -0.45, 0.9], 0.2 * e);
  fingers(P, 'R', 0.15 + 0.25 * e, 0.35 * e, 0.15 * e);
}
function pullPose(t, ctx, P) {   // pulls the pot/cards in: both hands slide forward along the rail, fingers open
  const e = BUMP(t, 0, ctx.dur || 0.85);
  setB(P, 'Bip01 Spine1', -0.05 * e, 0, 0, 0); setB(P, 'Bip01 Head', -0.10 * e, 0, 0, 0);
  for (const side of ['L', 'R']) {
    const rW = ctx.restW(side), sg = side === 'L' ? 1 : -1;
    set3(T0, rW[0] * 0.86, rW[1] + 0.012, rW[2] + 0.15 * e);
    mix3(T1, rW, T0, e);
    ctx.ik(P, side, T1, [sg * 0.6, -0.35, 0.05], [-0.08 * sg, -0.25, 0.95], 0.0);
    fingers(P, side, 0.42 * e + 0.10, 0.10, 0.30 * e);
  }
}
function pushPose(t, ctx, P) {   // pushes a pile toward the player: right hand glides forward over the rail
  const e = BUMP(t, 0, ctx.dur || 1.0);
  setB(P, 'Bip01 Spine1', -0.05 * e, 0, 0, 0); setB(P, 'Bip01 Spine2', -0.035 * e, 0, 0, 0);
  setB(P, 'Bip01 Head', -0.07 * e, 0, 0, 0);
  const rW = ctx.restW('R');
  set3(T0, rW[0] * 0.80, rW[1] + 0.02, rW[2] + 0.24 * e);
  mix3(T1, rW, T0, e);
  ctx.ik(P, 'R', T1, [-0.6, -0.32, 0.05], [0.06, -0.28, 0.95], 0.0);
  fingers(P, 'R', 0.25 * e + 0.1, 0.25 * e, 0.15);
}

// ---------------------------------------------------- remaining emotes (16) ----
function goodhandPose(t, ctx, P) {   // two-finger salute from the temple, flick open toward the receiver, small bow along
  const yw = clamp(ctx.yaw || 0, -1.2, 1.2);
  const up = SAT(t, 0.0, 0.30) * (1 - SAT(t, 1.25, 1.65));
  const flick = SAT(t, 0.42, 0.68) * (1 - SAT(t, 0.86, 1.10));
  setB(P, 'Bip01 Spine2', -0.04 * up, yw * 0.15 * up, 0, 0);
  setB(P, 'Bip01 Head', 0.04 * up - 0.12 * BUMP(t, 0.5, 1.2), yw * 0.35 * up, 0.10 * up, 0);
  const rW = ctx.restW('R');
  set3(T0, -0.085, 1.305, 0.135);                    // fingertips at the temple
  reach3(T1, 'R', yw + 0.05, 0.46, 1.24);            // flicked out toward the receiver
  mix3(T2, T0, T1, flick); mix3(T3, rW, T2, up);
  ctx.ik(P, 'R', T3, [-0.55, -0.3, 0.25]);
  fingers(P, 'R', 0.55, 0.12, 0.65); setB(P, 'Bip01 R Finger1', 0, 0, -0.5 * up, 0); setB(P, 'Bip01 R Finger2', 0, 0, -0.5 * up, 0);
  addLR(P, 'MouthSmile', 0.45 * up); addLR(P, 'CheekSquint', 0.3 * up); addM(P, 'JawOpen', 0.12 * up); addLR(P, 'BrowOuterUp', 0.25 * up);
}
function goodcallPose(t, ctx, P) {   // lean in, point at the receiver, then a firm thumbs-up
  const yw = clamp(ctx.yaw || 0, -1.2, 1.2);
  const lean = SAT(t, 0.0, 0.3) * (1 - SAT(t, 1.25, 1.6)), thumb = SAT(t, 0.34, 0.56) * (1 - SAT(t, 1.15, 1.45)), nod = Math.sin(t * 12) * 0.04 * thumb;
  setB(P, 'Bip01 Spine', -0.10 * lean, yw * 0.12 * lean, 0, 0); setB(P, 'Bip01 Spine1', -0.10 * lean, yw * 0.2 * lean, 0, 0); setB(P, 'Bip01 Spine2', -0.06 * lean, yw * 0.22 * lean, 0, 0);
  setB(P, 'Bip01 Head', -0.06 * thumb + nod, yw * 0.45 * lean, 0, 0);
  const rW = ctx.restW('R');
  reach3(T0, 'R', yw, 0.50 * (1 - 0.3 * Math.sin(t * 8) * (1 - thumb)), 1.06);
  set3(T1, -0.24, 1.24, 0.25);                        // thumbs-up held beside the shoulder
  mix3(T2, T0, T1, thumb); mix3(T3, rW, T2, Math.max(lean * (1 - thumb), thumb) * 1.0);
  ctx.ik(P, 'R', T3, [-0.6, -0.5, 0.1]);
  fingers(P, 'R', 0.85, 0.08, 0.55 * (1 - thumb)); setB(P, 'Bip01 R Finger0', 0, 0, 0.12 * thumb, 0); setB(P, 'Bip01 R Finger01', 0, 0, -0.35 * thumb, 0);
  addLR(P, 'MouthSmile', 0.5 * thumb); addM(P, 'JawOpen', 0.18 * thumb); addLR(P, 'CheekSquint', 0.35 * thumb); addLR(P, 'EyeWide', 0.15 * thumb); addLR(P, 'BrowOuterUp', 0.2 * thumb);
}
function goodfoldPose(t, ctx, P) {   // flat-hand generous swipe to the side + firm approving nod
  const yw = clamp(ctx.yaw || 0, -1.2, 1.2);
  const e = SAT(t, 0.0, 0.25) * (1 - SAT(t, 1.1, 1.45));
  const swipe = SAT(t, 0.26, 0.92);
  const nod = Math.max(BUMP(t, 0.5, 0.85), BUMP(t, 0.9, 1.25));
  setB(P, 'Bip01 Spine2', -0.03 * e, yw * 0.2 * e - 0.10 * swipe * e, 0, 0); setB(P, 'Bip01 Spine1', -0.04 * e, -0.07 * swipe * e, 0, 0);
  setB(P, 'Bip01 Head', -0.20 * nod, yw * 0.45 * e + 0.10 * swipe * e, 0, 0);
  const rW = ctx.restW('R');
  const sw = Math.sign(yw || -1);                    // swipe toward the receiver side (-1 = to the character's right)
  const dirOut = -sw;                                 // root-local: -x = right
  set3(T0, -0.05 + 0.20 * dirOut * swipe, 1.00, 0.36 - 0.06 * swipe);
  set3(T1, -0.05 + 0.46 * dirOut, 1.02, 0.28);
  mix3(T2, T0, T1, swipe); mix3(T3, rW, T2, e);
  ctx.ik(P, 'R', T3, [-0.6, -0.5, 0.15]);
  fingers(P, 'R', 0.05, 0.35 * e, 0.05);
  addLR(P, 'MouthSmile', 0.35 * e); addLR(P, 'BrowDown', 0.12 * nod); addM(P, 'JawOpen', 0.10 * nod);
}
function goodluckPose(t, ctx, P) {   // crossed fingers beside the face, other palm opens on the table, little wink
  const e = SAT(t, 0.0, 0.32) * (1 - SAT(t, 1.2, 1.6));
  setB(P, 'Bip01 Spine2', 0.02 * e, 0.06 * e, 0.03 * e, 0); setB(P, 'Bip01 Head', 0.04 * e, -0.06 * e, -0.12 * e, 0);
  const rW = ctx.restW('R'), lW = ctx.restW('L');
  mix3(T0, rW, [-0.12, 1.265, 0.175], e); ctx.ik(P, 'R', T0, [-0.55, -0.3, 0.25]);
  fingers(P, 'R', 0.85 * e + 0.05, 0.08, 0.45 * e); setB(P, 'Bip01 R Finger1', 0, 0, -0.7 * e, 0); setB(P, 'Bip01 R Finger2', 0, 0, -0.7 * e, 0);
  mix3(T1, lW, [0.34, 0.93, 0.40], e); ctx.ik(P, 'L', T1, POLE_L); fingers(P, 'L', 0.06, 0.5 * e, 0.06);
  addLR(P, 'MouthSmile', 0.55 * e); addM(P, 'JawOpen', 0.20 * e); addLR(P, 'CheekSquint', 0.35 * e); addLR(P, 'EyeSquint', 0.15 * e); addLR(P, 'BrowOuterUp', 0.25 * e);
}
function badluckPose(t, ctx, P) {   // brows up, spread palms turned up either side, shoulders sink in one long exhale
  const yw = clamp(ctx.yaw || 0, -1.2, 1.2);
  const e = SAT(t, 0.0, 0.35) * (1 - SAT(t, 1.35, 1.8));
  const sink = SAT(t, 0.5, 1.25) * e;
  setB(P, 'Bip01 Spine', -0.05 * e - 0.05 * sink, yw * 0.12 * e, 0, 0); setB(P, 'Bip01 Spine1', -0.06 * e - 0.06 * sink, yw * 0.2 * e, 0, 0); setB(P, 'Bip01 Spine2', -0.04 * e - 0.03 * sink, yw * 0.2 * e, 0, 0);
  setB(P, 'Bip01 Head', 0.05 * e - 0.12 * sink, yw * 0.45 * e, 0.12 * e * (yw >= 0 ? 1 : -1), 0);
  const rW = ctx.restW('R'), lW = ctx.restW('L');
  mix3(T0, rW, [-0.37, 1.00 - 0.05 * sink, 0.36], e); ctx.ik(P, 'R', T0, [-0.6, -0.5, 0.0], [0, 0, 0.9 * e]); fingers(P, 'R', 0.05, 0.5 * e, 0.05);
  mix3(T1, lW, [0.37, 1.00 - 0.05 * sink, 0.36], e); ctx.ik(P, 'L', T1, POLE_L, [0, 0, 0.9 * e]); fingers(P, 'L', 0.05, 0.5 * e, 0.05);
  addLR(P, 'BrowOuterUp', 0.5 * e); addM(P, 'BrowInnerUp', 0.45 * e); addM(P, 'MouthFrownLeft', 0.25 * e); addM(P, 'MouthFrownRight', 0.25 * e); addM(P, 'JawOpen', 0.10 * e);
}
function partyPose(t, ctx, P) {   // high V fists pumping alternately above the head, ribcage turns with the arms
  const e = SAT(t, 0.0, 0.3) * (1 - SAT(t, 1.45, 1.9));
  const pump = Math.sin(t * 9.5), pump2 = -pump;
  setB(P, 'Bip01 Spine', 0.12 * e, 0.06 * pump * e, 0.04 * pump * e, 0); setB(P, 'Bip01 Spine1', 0.10 * e, 0.08 * pump * e, 0, 0); setB(P, 'Bip01 Spine2', 0.06 * e, 0.06 * pump * e, 0, 0);
  setB(P, 'Bip01 Head', 0.12 * e + 0.04 * pump * e, 0, 0, 0);
  const rW = ctx.restW('R'), lW = ctx.restW('L');
  set3(T0, -0.32, 1.56 + 0.07 * pump, 0.16); mix3(T1, rW, T0, e); ctx.ik(P, 'R', T1, [-0.8, -0.2, 0.0]); fingers(P, 'R', 0.9 * e + 0.05, 0.1, 0.75 * e);
  set3(T2, 0.32, 1.56 - 0.07 * pump, 0.16); mix3(T3, lW, T2, e); ctx.ik(P, 'L', T3, [0.8, -0.2, 0.0]); fingers(P, 'L', 0.9 * e + 0.05, 0.1, 0.75 * e);
  addM(P, 'JawOpen', 0.42 * e); addLR(P, 'MouthSmile', 0.5 * e); addLR(P, 'CheekSquint', 0.55 * e); addLR(P, 'EyeSquint', 0.45 * e); addLR(P, 'BrowOuterUp', 0.35 * e);
}
function shipitPose(t, ctx, P) {   // open low and wide, scoop the imaginary pot to the chest, lean back
  const open = SAT(t, 0.0, 0.28) * (1 - SAT(t, 0.5, 0.95));
  const scoop = SAT(t, 0.38, 0.95) * (1 - SAT(t, 1.45, 1.85));
  const lean = SAT(t, 0.9, 1.3) * (1 - SAT(t, 1.5, 1.8));
  setB(P, 'Bip01 Spine', -0.14 * open + 0.16 * lean, 0, 0, 0); setB(P, 'Bip01 Spine1', -0.10 * open + 0.12 * lean, 0, 0, 0); setB(P, 'Bip01 Spine2', -0.06 * open + 0.06 * lean, 0, 0, 0);
  setB(P, 'Bip01 Head', -0.12 * open + 0.06 * lean, 0, 0, 0);
  const rW = ctx.restW('R'), lW = ctx.restW('L');
  const w = Math.max(open, scoop);
  set3(T0, -0.36, 0.96, 0.42); set3(T1, -0.15, 0.99, 0.25 - 0.09 * lean);
  mix3(T2, T0, T1, scoop); mix3(T3, rW, T2, w); ctx.ik(P, 'R', T3, [-0.65, -0.3, 0.05]); fingers(P, 'R', 0.10 + 0.45 * scoop, 0.5 * open + 0.1 * scoop, 0.15 + 0.25 * scoop);
  set3(T0, 0.36, 0.96, 0.42); set3(T1, 0.15, 0.99, 0.25 - 0.09 * lean);
  mix3(T2, T0, T1, scoop); mix3(T3, lW, T2, w); ctx.ik(P, 'L', T3, [0.65, -0.3, 0.05]); fingers(P, 'L', 0.10 + 0.45 * scoop, 0.5 * open + 0.1 * scoop, 0.15 + 0.25 * scoop);
  addLR(P, 'MouthSmile', 0.45 * (open + scoop)); addM(P, 'JawOpen', 0.28 * scoop + 0.15 * open); addLR(P, 'EyeWide', 0.30 * open); addLR(P, 'CheekSquint', 0.3 * scoop); addLR(P, 'BrowOuterUp', 0.35 * scoop);
}
function tiltEmotePose(t, ctx, P) {   // grab the sides of the head with both hands, elbows wide, collapse back, tension drains
  const grab = SAT(t, 0.0, 0.3) * (1 - SAT(t, 0.95, 1.25));
  const fall = SAT(t, 0.95, 1.5);
  const tr = Math.sin(t * 31) * 0.03 * grab;
  setB(P, 'Bip01 Spine', -0.08 * grab - 0.16 * fall, 0, tr, 0); setB(P, 'Bip01 Spine1', -0.06 * grab - 0.12 * fall, 0, tr, 0); setB(P, 'Bip01 Spine2', -0.04 * grab - 0.08 * fall, 0, 0, 0);
  setB(P, 'Bip01 Head', -0.10 * grab - 0.18 * fall, 0, 0.06 * tr, 0);
  const rW = ctx.restW('R'), lW = ctx.restW('L');
  mix3(T0, rW, [-0.175, 1.30, 0.09], grab); mix3(T1, T0, rW, fall * 0.7); ctx.ik(P, 'R', T1, [-0.8, -0.25, 0.1]); fingers(P, 'R', 0.55 * grab + 0.12, 0.3 * grab, 0.25 * grab);
  mix3(T2, lW, [0.175, 1.30, 0.09], grab); mix3(T3, T2, lW, fall * 0.7); ctx.ik(P, 'L', T3, [0.8, -0.25, 0.1]); fingers(P, 'L', 0.55 * grab + 0.12, 0.3 * grab, 0.25 * grab);
  addLR(P, 'BrowDown', 0.45 * grab + 0.25 * fall); addM(P, 'BrowInnerUp', 0.3 * grab); addM(P, 'JawOpen', 0.30 * grab + 0.12 * fall); addLR(P, 'MouthFrown', 0.35 * grab + 0.2 * fall); addLR(P, 'EyeWide', 0.25 * grab); addLR(P, 'NoseSneer', 0.25 * grab);
}
function grrPose(t, ctx, P) {   // come forward strongly, fists tight beside the ribs, jaw clenched, brows low, blow out, open fingers
  const e = SAT(t, 0.0, 0.25) * (1 - SAT(t, 1.2, 1.65));
  const rel = SAT(t, 0.95, 1.5);
  const tr = Math.sin(t * 27) * 0.02 * e * (1 - rel);
  setB(P, 'Bip01 Spine', -0.16 * e * (1 - 0.5 * rel), 0, tr, 0); setB(P, 'Bip01 Spine1', -0.12 * e, 0, tr, 0); setB(P, 'Bip01 Spine2', -0.06 * e, 0, 0, 0);
  setB(P, 'Bip01 Head', -0.10 * e * (1 - 0.7 * rel) + tr * 2, 0, 0, 0);
  const rW = ctx.restW('R'), lW = ctx.restW('L');
  mix3(T0, rW, [-0.29, 1.005, 0.27], e); ctx.ik(P, 'R', T0, [-0.7, -0.5, 0.0]); fingers(P, 'R', 0.95 * e * (1 - rel) + 0.15 + 0.3 * rel, 0.1 + 0.3 * rel, 0.7 * e * (1 - rel));
  mix3(T1, lW, [0.29, 1.005, 0.27], e); ctx.ik(P, 'L', T1, [0.7, -0.5, 0.0]); fingers(P, 'L', 0.95 * e * (1 - rel) + 0.15 + 0.3 * rel, 0.1 + 0.3 * rel, 0.7 * e * (1 - rel));
  addLR(P, 'BrowDown', 0.6 * e); addM(P, 'NoseSneerLeft', 0.45 * e); addM(P, 'NoseSneerRight', 0.45 * e); addM(P, 'MouthPressLeft', 0.5 * e); addM(P, 'MouthPressRight', 0.5 * e);
  addLR(P, 'CheekSquint', 0.3 * e); addLR(P, 'EyeSquint', 0.3 * e);
}
function cryPose(t, ctx, P) {   // wipe two big imaginary tears alternately, lip trembles, shoulders shake
  const e = SAT(t, 0.0, 0.3) * (1 - SAT(t, 1.5, 1.95));
  const wipeR = SAT(t, 0.15, 0.45) * (1 - SAT(t, 0.75, 1.0));
  const wipeL = SAT(t, 0.85, 1.15) * (1 - SAT(t, 1.45, 1.7));
  const sob = Math.sin(t * 17) * 0.025 * e;
  setB(P, 'Bip01 Spine', -0.06 * e + sob, 0, 0, 0); setB(P, 'Bip01 Spine1', -0.05 * e + sob, 0, 0, 0); setB(P, 'Bip01 Spine2', -0.04 * e + sob * 0.6, 0, 0, 0);
  setB(P, 'Bip01 Head', -0.10 * e + sob * 2, 0, 0.05 * (wipeR - wipeL), 0);
  const rW = ctx.restW('R'), lW = ctx.restW('L');
  set3(T0, -0.095, 1.300 + 0.02 * Math.sin(t * 14) * wipeR, 0.165); mix3(T1, rW, T0, wipeR); ctx.ik(P, 'R', T1, [-0.6, -0.35, 0.2]); fingers(P, 'R', 0.25 * wipeR + 0.15, 0.2 * wipeR, 0.2 * wipeR);
  set3(T2, 0.095, 1.300 + 0.02 * Math.sin(t * 14 + 1) * wipeL, 0.165); mix3(T3, lW, T2, wipeL); ctx.ik(P, 'L', T3, [0.6, -0.35, 0.2]); fingers(P, 'L', 0.25 * wipeL + 0.15, 0.2 * wipeL, 0.2 * wipeL);
  addLR(P, 'BrowInnerUp', 0.55 * e); addLR(P, 'MouthFrown', 0.5 * e); addM(P, 'MouthShrugLower', 0.4 * e + 0.15 * Math.sin(t * 17) * e); addM(P, 'JawOpen', 0.12 * e + 0.08 * Math.sin(t * 17) * e);
  addLR(P, 'EyeSquint', 0.35 * e); addLR(P, 'NoseSneer', 0.15 * e);
}
function oopsPose(t, ctx, P) {   // recoil with wide eyes, one hand flies to the mouth (stops before the lips), other palm up
  const yw = clamp(ctx.yaw || 0, -1.2, 1.2);
  const e = SAT(t, 0.0, 0.22) * (1 - SAT(t, 1.15, 1.55));
  const o = BUMP(t, 0.16, 0.55);
  setB(P, 'Bip01 Spine', 0.12 * e - 0.06 * o, 0, 0, 0); setB(P, 'Bip01 Spine1', 0.10 * e, 0, 0, 0); setB(P, 'Bip01 Spine2', 0.06 * e, yw * 0.12 * e, 0, 0);
  setB(P, 'Bip01 Head', 0.08 * e - 0.06 * o, yw * 0.35 * e, 0.06 * e, 0);
  const rW = ctx.restW('R'), lW = ctx.restW('L');
  mix3(T0, rW, [-0.045, 1.235, 0.20], e); ctx.ik(P, 'R', T0, [-0.55, -0.4, 0.2]); fingers(P, 'R', 0.20 * e + 0.1, 0.3 * e, 0.15 * e);
  mix3(T1, lW, [0.34, 0.98, 0.38], e); ctx.ik(P, 'L', T1, POLE_L, [0, 0, 0.85 * e]); fingers(P, 'L', 0.05, 0.45 * e, 0.05);
  addLR(P, 'EyeWide', 0.75 * e); addLR(P, 'BrowOuterUp', 0.6 * e); addM(P, 'BrowInnerUp', 0.35 * e); addM(P, 'JawOpen', 0.32 * e); addLR(P, 'CheekSquint', 0.15 * e);
}
function coolPose(t, ctx, P) {   // sink broad and slanted back, sweep the arms across the chest, chin up with a grin
  const e = SAT(t, 0.0, 0.35) * (1 - SAT(t, 1.5, 1.95));
  const cross = SAT(t, 0.22, 0.62) * (1 - SAT(t, 1.3, 1.6));
  const drop = SAT(t, 0.6, 1.1);
  setB(P, 'Bip01 Spine', 0.16 * e, 0.06 * e, 0.05 * e * (1 - 0.5 * drop), 0); setB(P, 'Bip01 Spine1', 0.12 * e, 0.08 * e, -0.06 * drop, 0); setB(P, 'Bip01 Spine2', 0.06 * e, 0.06 * e, -0.03 * drop, 0);
  setB(P, 'Bip01 Neck', 0.05 * e, 0, 0, 0); setB(P, 'Bip01 Head', 0.14 * e, 0.16 * e, 0.04 * e, 0);
  const rW = ctx.restW('R'), lW = ctx.restW('L');
  // hands sweep in front of the chest on their OWN side (never crossing: R stays at -x, L at +x)
  mix3(T0, rW, [-0.085, 1.055, 0.19], cross); ctx.ik(P, 'R', T0, [-0.6, -0.45, 0.25]); fingers(P, 'R', 0.35 * cross + 0.1, 0.1, 0.3 * cross);
  mix3(T1, lW, [0.085, 1.015, 0.16], cross); ctx.ik(P, 'L', T1, [0.6, -0.45, 0.25]); fingers(P, 'L', 0.30 * cross + 0.1, 0.1, 0.3 * cross);
  addLR(P, 'MouthSmile', 0.45 * e); addLR(P, 'CheekSquint', 0.25 * e); addM(P, 'BrowOuterUp', 0.2 * e); addM(P, 'EyeSquintLeft', 0.3 * e); addM(P, 'EyeSquintRight', 0.3 * e);
}
function zzzPose(t, ctx, P) {   // palms together beside one cheek, head dozes off, startles awake
  const e = SAT(t, 0.0, 0.45) * (1 - SAT(t, 1.45, 1.75));
  const doze = SAT(t, 0.35, 1.2) * (1 - SAT(t, 1.4, 1.6));
  const wake = BUMP(t, 1.5, 1.95);
  const br = Math.sin(t * 2.2) * 0.02 * doze;
  setB(P, 'Bip01 Spine', -0.05 * doze + br + 0.10 * wake, 0, 0.05 * doze, 0); setB(P, 'Bip01 Spine1', -0.04 * doze + 0.06 * wake, 0, 0, 0); setB(P, 'Bip01 Spine2', -0.03 * doze + 0.04 * wake, 0, 0, 0);
  setB(P, 'Bip01 Neck', -0.04 * doze, 0, 0.10 * doze, 0); setB(P, 'Bip01 Head', -0.12 * doze + 0.14 * wake, -0.10 * doze, 0.30 * doze, 0);
  const rW = ctx.restW('R'), lW = ctx.restW('L');
  mix3(T0, rW, [-0.135, 1.215, 0.15], e); mix3(T1, T0, rW, wake * 0.85); ctx.ik(P, 'R', T1, [-0.6, -0.5, 0.2]); fingers(P, 'R', 0.12 + 0.1 * e, 0.1, 0.12);
  mix3(T2, lW, [-0.075, 1.185, 0.145], e); mix3(T3, T2, lW, wake * 0.85); ctx.ik(P, 'L', T3, [-0.2, -0.6, 0.3]); fingers(P, 'L', 0.12 + 0.1 * e, 0.1, 0.12);
  addLR(P, 'EyeSquint', 0.3 * doze); addLR(P, 'BrowInnerUp', 0.2 * doze); addM(P, 'JawOpen', 0.14 * doze + 0.16 * wake); addLR(P, 'EyeWide', 0.55 * wake); addLR(P, 'BrowOuterUp', 0.4 * wake); addLR(P, 'MouthFrown', 0.15 * doze);
}

export const TRACKS = {
  applaud: { dur: 2.85, cues: CLAPS.map((t) => ({ t, s: 'clap' })), pose: applaudPose, bubbleEnd: 2.5 },
  thanks: { dur: 2.55, pose: thanksPose, bubbleEnd: 2.2 },
  laugh: { dur: 2.5, pose: laughPose, bubbleEnd: 2.2 },
  goodhand: { dur: 1.7, pose: goodhandPose }, goodcall: { dur: 1.7, pose: goodcallPose }, goodfold: { dur: 1.6, pose: goodfoldPose },
  goodluck: { dur: 1.75, pose: goodluckPose }, badluck: { dur: 1.9, pose: badluckPose }, party: { dur: 2.0, pose: partyPose },
  shipit: { dur: 1.95, pose: shipitPose }, tilt: { dur: 1.7, pose: tiltEmotePose }, grr: { dur: 1.75, pose: grrPose },
  cry: { dur: 2.05, pose: cryPose }, oops: { dur: 1.65, pose: oopsPose }, cool: { dur: 2.05, pose: coolPose }, zzz: { dur: 2.05, pose: zzzPose },
  check: { dur: 1.0, pose: checkPose }, fold: { dur: 1.05, pose: foldPose }, call: { dur: 0.56, holdEnd: true, pose: (t, c, P) => chipPushPose(t, c, P, 'call') },
  bet: { dur: 0.56, holdEnd: true, pose: (t, c, P) => chipPushPose(t, c, P, 'bet') }, raise: { dur: 0.58, holdEnd: true, pose: (t, c, P) => chipPushPose(t, c, P, 'raise') },
  allin: { dur: 0.70, holdEnd: true, pose: (t, c, P) => chipPushPose(t, c, P, 'allin') }, betPush: { dur: 0.95, pose: betPushPose }, trick: { dur: 1.15, pose: trickPose },
  win: { dur: 1.65, pose: winPose }, lose: { dur: 1.45, pose: losePose }, show: { dur: 1.2, pose: showPose }, think: { dur: 1.2, pose: thinkPose },
  nod: { dur: 0.6, pose: nodPose }, nod2: { dur: 0.85, pose: nod2Pose }, lookdown: { dur: 1.5, pose: lookdownPose }, shake: { dur: 0.9, pose: shakePose },
  tiltm: { dur: 1.2, pose: tiltPose }, wave: { dur: 1.0, pose: wavePose }, leanback: { dur: 1.0, pose: leanbackPose }, sleep: { dur: 1.7, pose: sleepPose },
  deal: { dur: 0.55, pose: dealPose }, pull: { dur: 0.85, pose: pullPose }, push: { dur: 1.0, pose: pushPose },
};
