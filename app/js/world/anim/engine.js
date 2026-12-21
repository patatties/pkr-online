// PKR 2027 — additive gesture engine (layered on top of the Idle mixer result, interruptible, no queue).
// Bones: base-tracked additive character-space rotations (see rigspace.js). Morphs: base-tracked add on SeatAvatar's values.
// Layers: extra pose producers (standing base + shop autopilot) evaluated before the active gesture.
// Seated avatars: the arms are ALWAYS solved by IK to collision-checked targets — the per-seat rest pose on the
// padded rail (from anim/tablefit.js) blended with the active gesture's IK request. A collider pass clamps every wrist
// target and lifts it until elbow, forearm and hand clear the felt / padded rail. This replaces the old clip-driven
// arms (which reached through the rail and swung to the lap).
// Interrupts keep the DISPLAYED pose (fade weights included) and crossfade with complementary weights (out: 1−k, new: k),
// so there is never a jump; pending clap cues are dropped on interrupt.
import { RigSpace, makePose, clearPose, copyPose, scaleAddPose, setB, BI } from './rigspace.js';
const CLAV = { L: BI['Bip01 L Clavicle'], R: BI['Bip01 R Clavicle'] };
/** premultiply a character-space Y rotation (shoulder protraction) onto the clavicle's quaternion channel (same as addQ in tracks.js) */
function addClavQ(P, side, ang) {
  const bi = CLAV[side]; if (bi === undefined || !ang) return; const o = bi * 4;
  const s = Math.sin(ang / 2), c = Math.cos(ang / 2);
  const px = P.q[o], py = P.q[o + 1], pz = P.q[o + 2], pw = P.q[o + 3];
  P.q[o] = c * px + s * pz; P.q[o + 1] = c * py + s * pw; P.q[o + 2] = c * pz - s * px; P.q[o + 3] = c * pw - s * py;
  P.qf[bi] = 1;
}
import { TRACKS } from './tracks.js';
import { IK } from './ik.js';
import { COL, clampWristY, pointClear, segmentClear } from './tablefit.js';

const _v = { x: 0, y: 0, z: 0 };
const smooth = (t) => { t = t <= 0 ? 0 : t >= 1 ? 1 : t; return t * t * (3 - 2 * t); };
const mixN = (a, b, w) => a + (b - a) * w;
const mixV = (a, b, w) => [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w, a[2] + (b[2] - a[2]) * w];
const normV = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

// idle gaze targets in the avatar's own frame (yaw + = to its left, pitch + = up): table centre, own stack, board,
// neighbours — deterministic schedule per avatar phase.
const IDLE_GAZE = [[0.0, -0.22], [-0.26, -0.10], [0.20, -0.14], [0.04, -0.34], [0.30, -0.05], [-0.14, -0.18], [-0.34, -0.02], [0.0, -0.12]];

export class GestureEngine {
  constructor(avatar, ikMap) {
    this.av = avatar; this.rig = new RigSpace(avatar.actor);
    this.ik = new IK(this.rig, ikMap || null);
    this.ctx = {
      yaw: 0, pitch: 0.1, chipYaw: 0, betYaw: 0, pickT: null, pushT: null, dur: 1, model: avatar.modelId, time: 0, pushMode: 'bet',
      ik: (P, side, T, pole, dir, roll) => { this._ikQ.push([side, T, pole, dir, roll]); },
      restW: (side) => this._restW(side),
    };
    this._ikQ = []; this._lastQ = []; this._lastReq = { L: null, R: null };
    this.g = null;                       // active gesture
    this.out = null; this.outT = 0; this.outDur = 0.20;   // displayed-pose snapshot of an interrupted gesture
    this._fadeIn = 0.16;
    this.P = makePose(); this.PA = makePose();
    this.layers = [];
    this.onCue = null; this.muted = false;
    this.head = [0, 0, 0];               // legacy head offsets (radians) added to Head / Neck
    this.time = 0; this.lastCue = -1; this._warned = null;
    this.rest = null; this._bodyOff = 0; this.debugLog = false;
    this._outReq = { L: null, R: null };
    this._shownReq = { L: null, R: null };
    // gaze / idle life
    this.gaze = { yaw: 0, pitch: -0.16, ty: 0, tp: -0.16, hold: 0, slot: Math.floor((avatar.seatIndex >= 0 ? avatar.seatIndex : 2) * 3) % IDLE_GAZE.length, nextAt: 0.6 + ((avatar.seatIndex >= 0 ? avatar.seatIndex : 1) * 1.7) % 3.2 };
    this._rootSynced = false;
  }
  _warn(tag, e) { if (!this._warned) this._warned = new Set(); if (this._warned.has(tag)) return; this._warned.add(tag); try { console.warn('[world anim] ' + tag + ':', e && e.message ? e.message : e); } catch (_) {} }
  addLayer(fn) { this.layers.push(fn); return () => { const i = this.layers.indexOf(fn); if (i >= 0) this.layers.splice(i, 1); }; }
  setCtx(patch) {
    if (!patch) return;
    if (patch.pickT !== undefined) patch = { ...patch, pickT: this._toAuthor(patch.pickT) };
    if (patch.pushT !== undefined) patch = { ...patch, pushT: this._toAuthor(patch.pushT) };
    Object.assign(this.ctx, patch);
  }
  _toAuthor(T) { return T ? [T[0], T[1], T[2] - this._bodyOff] : T; }       // true root-local → author frame
  _toRoot(T) { return [T[0], T[1], T[2] + this._bodyOff]; }                 // author frame → true root-local
  _restW(side) {
    if (this.rest && this.rest.sides[side]) return this.rest.sides[side].Ta;
    return this.ik.rest(side);
  }
  /** install the seated rest layout (from avatar.js): bodyOffset, rest targets, lean, yaw */
  setRest(rest) {
    this.rest = rest || null; this._bodyOff = rest ? (rest.bodyOffset || 0) : 0;
    if (rest) for (const s of ['L', 'R']) { const T = rest.sides[s].T; rest.sides[s].Ta = [T[0], T[1], T[2]]; }
  }
  /** start a gesture; a running gesture is interrupted and crossfades out from its DISPLAYED pose (never queued) */
  play(name, opts = {}) {
    const def = TRACKS[name]; if (!def) return 0;
    if (this.g) this._snapshotOut(); else if (this.outT < 0.02) this._fadeIn = 0.16; else this._fadeIn = this.outDur;
    this.g = { name, def, t: opts.from || 0, dur: opts.dur || def.dur, opts, freeze: opts.freeze != null ? +opts.freeze : null };
    this.ctx.dur = this.g.dur;
    if (opts.yaw != null) this.ctx.yaw = opts.yaw;
    if (opts.pitch != null) this.ctx.pitch = opts.pitch;
    if (opts.chipYaw != null) this.ctx.chipYaw = opts.chipYaw;
    if (opts.betYaw != null) this.ctx.betYaw = opts.betYaw;
    if (opts.pickT !== undefined) this.ctx.pickT = this._toAuthor(opts.pickT);
    if (opts.pushT !== undefined) this.ctx.pushT = this._toAuthor(opts.pushT);
    if (opts.pushMode) this.ctx.pushMode = opts.pushMode;
    return Math.round(this.g.dur * 1000);
  }
  _solveQ(P, Q) {                       // standing/legacy path: absolute IK for the queued sides
    if (this.ik.sides === null) this.ik.rest('R');
    for (let k = 0; k < Q.length; k++) {
      const s = this.ik.sides && this.ik.sides[Q[k][0]]; if (!s) continue;
      for (const b of [s.ua, s.fa, s.hd]) { if (!b) continue; const o = b.index * 4; P.q[o] = P.q[o + 1] = P.q[o + 2] = P.q[o + 3] = 0; P.b[o] = P.b[o + 1] = P.b[o + 2] = P.b[o + 3] = 0; }
    }
    for (let k = 0; k < Q.length; k++) { const q = Q[k]; if (!q[1]) continue; try { this.ik.solve(P, q[0], q[1], q[2], q[3], q[4]); } catch (e) { this._warn('ik', e); } }
  }
  _reqs(Q) {
    const out = { L: null, R: null };
    for (const q of Q) {
      if (!q[1]) continue;
      out[q[0]] = { T: [q[1][0], q[1][1], q[1][2]], pole: q[2] ? [q[2][0], q[2][1], q[2][2]] : null, dir: q[3] ? normV(q[3]) : null, roll: q[4] || 0 };
    }
    return out;
  }
  _eval(g, P) {
    this._ikQ.length = 0;
    try { g.def.pose(g.t, this.ctx, P); } catch (e) { this._warn('track ' + g.name, e); }
    this._lastQ = this._ikQ.slice();
    this._lastReq = this._reqs(this._lastQ);
  }
  /** snapshot the pose the viewer currently SEES (opts.raw keeps raw evaluation, used by dev diagnostics) */
  _snapshotOut() {
    const g = this.g; if (!g) return;
    clearPose(this.PA); this._eval(g, this.PA);
    const fin = g.freeze != null ? 1 : Math.min(1, g.t / this._fadeIn);
    const hold = g.def.holdEnd ? g.dur + 0.75 : g.dur;
    const fout = g.freeze != null ? 1 : Math.min(1, Math.max(0, (hold - g.t) / 0.16));
    copyPose(this.out || (this.out = makePose()), this.PA);
    const w = fin * fout;
    if (w !== 1) {
      const o = this.out; o.b.forEach((v, i) => { o.b[i] = v * w; }); o.m.forEach((v, i) => { o.m[i] = v * w; }); o.r.forEach((v, i) => { o.r[i] = v * w; });
      for (let i = 0; i < o.q.length; i++) { const id = (i & 3) === 3 ? 1 : 0; o.q[i] = id + (o.q[i] - id) * w; }
    }
    // outgoing IK request: keep what is currently displayed and fade it back to rest
    const shown = this._shownReq || { L: null, R: null };
    this._outReq = { L: shown.L ? { ...shown.L } : null, R: shown.R ? { ...shown.R } : null };
    this.outT = this.outDur; this._fadeIn = this.outDur;
  }
  /** interrupt the running gesture: it fades out from the displayed pose, pending cues are dropped */
  interrupt() { if (this.g) { this._snapshotOut(); this.g = null; } }
  stop(hard = false) { this.g = null; this._lastReq = { L: null, R: null }; if (hard) { this.outT = 0; this._outReq = { L: null, R: null }; this._fadeIn = 0.16; } }
  get active() { return this.g ? this.g.name : null; }
  get progress() { return this.g ? Math.min(1, this.g.t / this.g.dur) : 0; }

  // ---------------------------------------------------------------- gaze -----
  lookAtWorld(x, y, z, hold = 2.4) {
    const root = this.av.root, r = root.rotation.y;
    const dx = x - root.position.x, dz = z - root.position.z;
    const c = Math.cos(r), s = Math.sin(r);
    const lx = dx * c - dz * s, lz = dx * s + dz * c;
    const yaw = Math.atan2(lx, lz), dist = Math.hypot(lx, lz);
    const pitch = Math.atan2(y - 1.22, Math.max(0.25, dist));
    const g = this.gaze;
    g.ty = Math.max(-0.85, Math.min(0.85, yaw));
    g.tp = Math.max(-0.40, Math.min(0.30, pitch - 0.06));
    g.hold = hold;
  }
  _updateGaze(dt) {
    const g = this.gaze, t = this.time;
    if (g.hold > 0) g.hold -= dt;
    else if (t >= g.nextAt) {
      const p = IDLE_GAZE[(g.slot++ + Math.floor((this.av.seatIndex >= 0 ? this.av.seatIndex : 0) * 2)) % IDLE_GAZE.length];
      g.ty = p[0]; g.tp = p[1]; g.nextAt = t + 2.2 + ((g.slot * 0.618) % 1) * 2.6;
    }
    const k = 1 - Math.exp(-dt * 3.4);
    g.yaw += (g.ty - g.yaw) * k; g.pitch += (g.tp - g.pitch) * k;
  }

  // ------------------------------------------------------------ seated base --
  _baseLayer(P, dt) {
    const R = this.rest, t = this.time, ph = R.phase;
    const br = Math.sin(t * 1.55 + ph * 6.283);              // breathing (~4.05 s)
    const sw = Math.sin(t * 0.55 + ph * 12.566);             // slow weight shift (~11.4 s)
    const L = R.lean, Y = R.yaw;
    // natural upright rest posture (distributed spine lean only when the rail is far; head stays level)
    setB(P, 'Bip01 Spine', -0.42 * L, 0.28 * Y, 0.010 * sw, 0);
    setB(P, 'Bip01 Spine1', -0.34 * L - 0.011 * br, 0.34 * Y, 0.008 * sw, 0);
    setB(P, 'Bip01 Spine2', -0.22 * L - 0.007 * br, 0.34 * Y, 0.004 * sw, 0);
    setB(P, 'Bip01 Neck', 0.30 * L + 0.005 * br, -0.30 * Y, -0.006 * sw, 0);
    setB(P, 'Bip01 Head', 0.32 * L + 0.004 * br, -0.36 * Y, -0.004 * sw, 0);
    // breathing shoulders (clavicles lift slightly)
    setB(P, 'Bip01 L Clavicle', 0.010 * br, 0, 0.008 * br, 0);
    setB(P, 'Bip01 R Clavicle', 0.010 * br, 0, -0.008 * br, 0);
    // tuck the calves slightly forward so knees/shins clear the table skirt; keep the feet flat on the floor
    setB(P, 'Bip01 L Calf', 0.12, 0, 0, 0); setB(P, 'Bip01 L Foot', -0.12, 0, 0, 0);
    setB(P, 'Bip01 R Calf', 0.12, 0, 0, 0); setB(P, 'Bip01 R Foot', -0.12, 0, 0, 0);
    // weight micro-shift (millimetres) + tiny roll
    P.r[0] += 0.0045 * sw; P.r[5] += 0.009 * sw; P.r[3] += 0.004 * sw;
    // gaze (neck + head), smoothed
    this._updateGaze(dt);
    const g = this.gaze, yaw = g.yaw + 0.035 * Math.sin(t * 0.77 + ph * 15), pitch = g.pitch + 0.012 * Math.sin(t * 1.13 + ph * 9);
    setB(P, 'Bip01 Neck', pitch * 0.36, yaw * 0.38, 0, 0);
    setB(P, 'Bip01 Head', pitch * 0.64, yaw * 0.62, 0, 0);
  }

  // --------------------------------------------------- seated arm IK + collider
  _syncRoot() {
    const root = this.av.root;
    if (!root) return;
    root.updateMatrix();
    if (root.parent) root.matrixWorld.multiplyMatrices(root.parent.matrixWorld, root.matrix);
    else root.matrixWorld.copy(root.matrix);
  }
  _l2w(root, lx, ly, lz, out) {            // root-local → world (three Y-rotation convention)
    const c = Math.cos(root.rotation.y), s = Math.sin(root.rotation.y);
    out.x = root.position.x + lx * c + lz * s; out.y = root.position.y + ly; out.z = root.position.z - lx * s + lz * c;
    return out;
  }
  _w2l(root, wx, wy, wz, out) {
    const c = Math.cos(root.rotation.y), s = Math.sin(root.rotation.y);
    const dx = wx - root.position.x, dz = wz - root.position.z;
    out.x = dx * c - dz * s; out.y = wy - root.position.y; out.z = dx * s + dz * c;
    return out;
  }
  _armClearance(res, dir, handLen = 0.16) {
    const root = this.av.root, E = {}, W = {}, T = {};
    this._l2w(root, res.E[0], res.E[1], res.E[2], E);
    this._l2w(root, res.W[0], res.W[1], res.W[2], W);
    this._l2w(root, res.W[0] + dir[0] * handLen, res.W[1] + dir[1] * handLen, res.W[2] + dir[2] * handLen, T);
    let c = pointClear(E.x, E.y, E.z, COL.elbowR);
    c = Math.min(c, pointClear(W.x, W.y, W.z, COL.wristR));
    c = Math.min(c, segmentClear(E.x, E.y, E.z, W.x, W.y, W.z, COL.forearmR, 6));
    c = Math.min(c, segmentClear(W.x, W.y, W.z, T.x, T.y, T.z, COL.handR, 4));
    return c;
  }
  _solveArmSeated(P, side, req) {
    const s = this.ik.sides && this.ik.sides[side]; if (!s) return null;
    // zero previous writes on the arm chain: the IK result is absolute
    for (const b of [s.ua, s.fa, s.hd]) { if (!b) continue; const o = b.index * 4; P.b[o] = P.b[o + 1] = P.b[o + 2] = P.b[o + 3] = 0; }
    const T = this._toRoot(req.T);
    const dir = req.dir || this.rest.sides[side].dir;
    // clamp the wrist target itself above the table surface (felt / rail top)
    { const root = this.av.root, w = {}, l = {};
      this._l2w(root, T[0], T[1], T[2], w);
      const cy = clampWristY(w.x, w.y, w.z, COL.wristR, 0.006);
      if (cy !== w.y) { this._w2l(root, w.x, cy, w.z, l); T[0] = l.x; T[1] = l.y; T[2] = l.z; } }
    let res = null;
    try { res = this.ik.solve(P, side, T, req.pole, dir, req.roll); } catch (e) { this._warn('ikarm', e); return null; }
    if (!res) return null;
    this._shownReq[side] = { T: [T[0], T[1], T[2] - this._bodyOff], dir: [dir[0], dir[1], dir[2]], roll: req.roll, pole: req.pole };
    this._lastRes = this._lastRes || {};
    this._lastRes[side] = res;
    return res;
  }
  _boneRoot(bone, out) {                 // actual bone origin in root-local
    bone.updateWorldMatrix(true, false);
    const e = bone.matrixWorld.elements, root = this.av.root, c = Math.cos(root.rotation.y), sn = Math.sin(root.rotation.y);
    const dx = e[12] - root.position.x, dz = e[14] - root.position.z;
    out[0] = dx * c - dz * sn; out[1] = e[13] - root.position.y; out[2] = dx * sn + dz * c;
    return out;
  }
  _measureArm(side) {
    const s = this.ik.sides && this.ik.sides[side]; if (!s) return null;
    const m = { E: [0, 0, 0], W: [0, 0, 0], F2: null, S: [0, 0, 0] };
    this._boneRoot(s.fa.bone, m.E); this._boneRoot(s.hd.bone, m.W); this._boneRoot(s.ua.bone, m.S);
    const fb = this.rig.byName['Bip01 ' + side + ' Finger2'];
    if (fb && fb.bone) { m.F2 = [0, 0, 0]; this._boneRoot(fb.bone, m.F2); }
    return m;
  }
  /** clearance of the ACTUAL applied arm (shoulder→elbow→wrist→finger2→tip) against the table collider */
  _actualArmClearance(side, m) {
    const root = this.av.root, w = {};
    const world = (a) => { this._l2w(root, a[0], a[1], a[2], w); return [w.x, w.y, w.z]; };
    const S = world(m.S), E = world(m.E), W = world(m.W);
    let c = segmentClear(S[0], S[1], S[2], E[0], E[1], E[2], 0.048, 4);
    c = Math.min(c, pointClear(E[0], E[1], E[2], COL.elbowR));
    c = Math.min(c, segmentClear(E[0], E[1], E[2], W[0], W[1], W[2], 0.036, 6));
    const F = m.F2 ? world(m.F2) : null;
    if (F) {
      c = Math.min(c, segmentClear(W[0], W[1], W[2], F[0], F[1], F[2], 0.036, 3));
      let dx = F[0] - W[0], dy = F[1] - W[1], dz = F[2] - W[2]; const l = Math.hypot(dx, dy, dz) || 1; dx /= l; dy /= l; dz /= l;
      const T = [F[0] + dx * 0.045, F[1] + dy * 0.045, F[2] + dz * 0.045];
      c = Math.min(c, segmentClear(F[0], F[1], F[2], T[0], T[1], T[2], 0.026, 2));
    } else {
      let dx = m.W[0] - m.E[0], dy = m.W[1] - m.E[1], dz = m.W[2] - m.E[2]; const l = Math.hypot(dx, dy, dz) || 1;
      const T = [W[0] + dx / l * 0.14, W[1] + dy / l * 0.14, W[2] + dz / l * 0.14];
      c = Math.min(c, segmentClear(W[0], W[1], W[2], T[0], T[1], T[2], 0.03, 4));
    }
    return c;
  }
  _applySway(P) {
    const sw = this.av && this.av.sway, fit = this.av && this.av._fit; if (!sw || !fit) return 0;
    sw.position.set(P.r[0], fit.raise + P.r[1], fit.forward + P.r[2]);
    sw.rotation.set(P.r[3], P.r[4], P.r[5]);
    return 1;
  }
  _solveArms(P) {
    const rest = this.rest; if (!rest) return;
    this._syncRoot();
    const g = this.g;
    const wCur = g && this._lastW != null ? smooth(Math.min(1, g.t / this._fadeIn) * Math.min(1, g.def.holdEnd ? Math.max(0, (g.dur + 0.75 - g.t) / 0.16) : Math.max(0, (g.dur - g.t) / 0.16))) : 0;
    const wOut = this._outT > 0 ? smooth(this._outT / this.outDur) : 0;
    const finals = {};
    for (const side of ['L', 'R']) {
      const base = rest.sides[side];
      let T = [base.T[0], base.T[1], base.T[2]], dir = base.dir, roll = base.roll, pole = base.pole;
      const out = wOut > 0 ? this._outReq[side] : null;
      if (out) { T = mixV(T, out.T, wOut); dir = normV(mixV(dir, out.dir, wOut)); roll = mixN(roll, out.roll, wOut); if (out.pole) pole = mixV(pole, out.pole, wOut); }
      const rq = wCur > 0 ? this._lastReq[side] : null;
      if (rq) {
        T = mixV(T, rq.T, wCur);
        dir = normV(mixV(dir, rq.dir || base.dir, wCur));
        roll = mixN(roll, rq.roll, wCur);
        if (rq.pole) pole = mixV(pole, rq.pole, wCur);
      }
      const idleW = Math.max(0, 1 - Math.max(wCur, wOut));
      if (idleW > 0.01) {
        const t = this.time, ph = rest.phase;
        T[1] += 0.0022 * Math.sin(t * 1.55 + ph * 6.283) * idleW;
        T[0] += 0.0015 * Math.sin(t * 0.55 + ph * 12.566) * idleW;
      }
      finals[side] = { D: [T[0], T[1], T[2]], goal: [T[0], T[1], T[2]], lift: 0, poleLift: 0, dir: normV(dir), roll, pole, active: !!(rq || out) };
    }
    // posture pass: automatic reach-assist (distributed spine bend + neck/head counter-rotation) when an active
    // target is beyond a comfortable arm reach; evaluated for both sides before the arm solves.
    for (let it = 0; it < 4; it++) {
      let add = 0; const cadd = { L: 0, R: 0 };
      for (const side of ['L', 'R']) {
        const f = finals[side]; if (!f.active) continue;
        const s = this.ik.sides && this.ik.sides[side]; if (!s) continue;
        const T = this._toRoot(f.D);
        try {
          const res = this.ik.solve(P, side, T, f.pole, f.dir, f.roll);
          if (res && res.rawD > 0.86 * res.reach) {
            const need = res.rawD - 0.85 * res.reach;
            add = Math.max(add, need / 0.42);
            cadd[side] = Math.min(0.11, need * 0.7);
          }
        } catch (e) { /* ignore */ }
      }
      if (add < 0.005 && cadd.L < 0.008 && cadd.R < 0.008) break;
      add = Math.min(0.115, add);
      if (add >= 0.005) {
        setB(P, 'Bip01 Spine', -0.42 * add, 0, 0, 0); setB(P, 'Bip01 Spine1', -0.34 * add, 0, 0, 0); setB(P, 'Bip01 Spine2', -0.22 * add, 0, 0, 0);
        setB(P, 'Bip01 Neck', 0.30 * add, 0, 0, 0); setB(P, 'Bip01 Head', 0.32 * add, 0, 0, 0);
      }
      if (cadd.R >= 0.008) addClavQ(P, 'R', cadd.R);
      if (cadd.L >= 0.008) addClavQ(P, 'L', -cadd.L);
    }
    // unreachable targets (far seats, low stacks): pull the goal horizontally toward the predicted shoulder FIRST so the
    // arm settles on a bent reach inside its true range instead of being clamped along a ray that dips into the table
    for (const side of ['L', 'R']) {
      const f = finals[side], s = this.ik.sides && this.ik.sides[side]; if (!s) continue;
      try {
        const res = this.ik.solve(P, side, this._toRoot(f.D), f.pole, f.dir, f.roll);
        if (res && res.rawD > 0.94 * res.reach) {
          const S = res.S, bo = this._bodyOff;
          const sx = f.D[0] - S[0], sy = f.D[1] - S[1], sz = f.D[2] + bo - S[2];
          const d = Math.hypot(sx, sy, sz), h = Math.hypot(sx, sz);
          if (d > 1e-4 && h > 1e-3) {
            const k = Math.max(0.04, h - (d - 0.93 * res.reach) * 1.15) / h;
            if (k < 0.999) { f.goal[0] = S[0] + sx * k; f.goal[2] = S[2] + sz * k - bo; f.D[0] = f.goal[0]; f.D[2] = f.goal[2]; }
          }
        }
      } catch (e) { /* ignore */ }
    }
    // closed loop on the ACTUAL skeleton: solve → apply → measure real shoulder/elbow/wrist/finger → correct the
    // target by the residual (absorbs torso-FK / sway differences) and lift it until the real arm clears the table.
    this._applySway(P);
    this._armApplied = false;
    if (this.debugLog) this._itLog = [];
    this._dbgPost = { L: finals.L.active, R: finals.R.active, lean: P.b[BI['Bip01 Spine'] * 4] / -0.42, clavR: P.q[BI['Bip01 R Clavicle'] * 4 + 1], clavL: P.q[BI['Bip01 L Clavicle'] * 4 + 1] };
    for (let it = 0; it < 16; it++) {
      for (const side of ['L', 'R']) {
        const f = finals[side];
        // pole-up blend: when the default (lowers-elbow) pole drags the elbow/forearm into the rail, the collider pass
        // raises the elbow instead of lifting the wrist off the target (reach over the table, elbow high outside the rail)
        const pb = f.pole, pl = f.poleLift;
        const pole = pl > 0 ? [pb[0] * (1 - 0.6 * pl), pb[1] * (1 - pl) + 1.0 * pl, pb[2] * (1 - 0.4 * pl) - 0.06 * pl] : pb;
        this._solveArmSeated(P, side, { T: [f.D[0], f.D[1], f.D[2]], dir: f.dir, roll: f.roll, pole });
      }
      this.rig.apply(P, 0, true, true); this._armApplied = true;
      let again = false;
      for (const side of ['L', 'R']) {
        const f = finals[side], m = this._measureArm(side); if (!m) continue;
        const cl = this._actualArmClearance(side, m);
        const lr = this._lastRes && this._lastRes[side];
        const want = [f.goal[0], f.goal[1], f.goal[2] + this._bodyOff];       // intended wrist in root-local (goal moves with lifts / pull-in)
        const rx = want[0] - m.W[0], ry0 = want[1] - m.W[1], rz = want[2] - m.W[2];
        const ry = Math.max(0, ry0);                                          // upward shortfall only: a lift is never undone by the residual
        const res = Math.hypot(rx, ry, rz);
        let act = 'ok';
        if (cl < 0.0035 && it < 15) {
          // structural: raise the elbow first; only lift the wrist when the elbow is already high. Reset the residual servo.
          if (f.poleLift < 1) { f.poleLift = Math.min(1, f.poleLift + 0.5); act = 'pole'; }
          else { const dl = Math.min(0.16, 0.007 - cl); f.lift += dl; f.goal[1] += dl; act = 'lift'; }
          f.D[0] = f.goal[0]; f.D[1] = f.goal[1]; f.D[2] = f.goal[2]; again = true;
        } else if (lr && lr.rawD > 0.97 * lr.reach && it < 15) {
          // unreachable (far seat / low stack): pull the goal horizontally toward the real shoulder, reset servo
          const sx = f.goal[0] - m.S[0], sz = f.goal[2] - m.S[2], sy = f.goal[1] - m.S[1];
          const d = Math.hypot(sx, sy, sz), h = Math.hypot(sx, sz);
          if (d > 1e-4 && h > 1e-3) {
            const newH = Math.max(0.04, h - (d - 0.93 * lr.reach) * 1.15), k = newH / h;
            if (k < 0.998) { f.goal[0] = m.S[0] + sx * k; f.goal[2] = m.S[2] + sz * k; f.D[0] = f.goal[0]; f.D[1] = f.goal[1]; f.D[2] = f.goal[2]; again = true; act = 'pull'; }
          }
        } else if (res > 0.0016 && it < 15) {
          // residual servo: the applied skeleton lands a little off the analytic IK prediction → shift the served target
          // (damped when the miss is large so the servo cannot overshoot across the reach limit)
          if (cl < 0.003) { const dl = 0.007 - cl; f.lift += dl; f.goal[1] += dl; }
          const kf = res > 0.05 ? 0.5 : 0.95;
          const want2y = Math.max(0, f.goal[1] - m.W[1]);
          f.D[0] = f.goal[0] + rx * kf; f.D[1] = f.goal[1] + want2y * kf; f.D[2] = f.goal[2] + rz * kf; again = true; act = 'servo';
        }
        if (lr) { lr.cl = cl; lr.res = res; lr.lift = f.lift; }
        if (this.debugLog) this._itLog.push({ it, side, act, D: [f.D[0], f.D[1], f.D[2]].map((v) => +v.toFixed(3)), W: m.W.map((v) => +v.toFixed(3)), r: [rx, ry, rz].map((v) => +v.toFixed(3)), cl: +cl.toFixed(4), res: +res.toFixed(4), lift: +f.lift.toFixed(4), pl: f.poleLift, post: it === 0 ? this._dbgPost : undefined });
      }
      if (!again) break;
    }
  }
  _dbgArm(side) { if (!this.debugLog) return null; const l = this._lastRes && this._lastRes[side]; return l ? { cl: l.cl, res: l.res, lift: l.lift, R: side === 'R' ? (this._itLog || []).filter((e) => e.side === 'R') : undefined, L: side === 'L' ? (this._itLog || []).filter((e) => e.side === 'L') : undefined } : null; }

  update(dt) {
    this.time += dt; this.ctx.time = this.time;
    const P = this.P; clearPose(P);
    const standing = !!(this.av && this.av.standing);
    for (let i = 0; i < this.layers.length; i++) { try { this.layers[i](dt, P, this.ctx); } catch (e) { this._warn('layer ' + i, e); } }
    let wCur = 0;
    if (this.g) {
      const g = this.g; g.t += dt; if (g.freeze != null) g.t = g.freeze;
      clearPose(this.PA); this._eval(g, this.PA);
      let fin = Math.min(1, g.t / this._fadeIn);
      const hold = g.def.holdEnd ? g.dur + 0.75 : g.dur;          // holdEnd tracks stay in their end pose for a grace period
      let fout = Math.min(1, Math.max(0, (hold - g.t) / 0.16));
      if (g.freeze != null) { fin = 1; fout = 1; }
      this._lastW = fin * fout; wCur = this._lastW;
      scaleAddPose(P, this.PA, wCur);
      if (g.def.cues && !this.muted && this.onCue && g.freeze == null) {
        const tm = g.t - dt;
        for (const c of g.def.cues) if (tm < c.t && g.t >= c.t) { this.lastCue = c.t; try { this.onCue(c.s, c); } catch (e) { this._warn('cue ' + c.s, e); } }
      }
      if (g.freeze == null && g.t >= hold) { if (g.def.holdEnd) g.t = hold; else this.g = null; }
    } else this._lastW = 0;
    if (this.outT > 0) {
      this.outT -= dt;
      if (this.out) scaleAddPose(P, this.out, Math.max(0, this.outT / this.outDur));
    }
    if (!standing) {
      if (this.rest) { this._baseLayer(P, dt); this.rig.addFix(P); this._solveArms(P); }
      // keep the hip-hinge / sway inside safe limits
      P.r[0] = Math.max(-0.035, Math.min(0.035, P.r[0]));
      P.r[1] = Math.max(-0.02, Math.min(0.012, P.r[1]));
      P.r[2] = Math.max(-0.03, Math.min(0.04, P.r[2]));
    } else if (this.g && this._lastQ.length && this._lastW > 0.02) {
      this._solveQ(P, this._lastQ);
    }
    // head / neck offsets (expressions, legacy tracks)
    const hb = this.rig.byName['Bip01 Head'], nb = this.rig.byName['Bip01 Neck'];
    if (this.head && (this.head[0] || this.head[1] || this.head[2])) {
      if (hb) { const i = hb.index * 4; P.b[i] += this.head[0]; P.b[i + 1] += this.head[1]; P.b[i + 2] += this.head[2]; }
      if (nb) { const i = nb.index * 4; P.b[i] += this.head[0] * 0.4; P.b[i + 1] += this.head[1] * 0.4; P.b[i + 2] += this.head[2] * 0.4; }
    }
    if (!this._armApplied) this.rig.apply(P, dt, !standing && !!this.rest, !standing && !!this.rest);   // seated: posture fix + frozen rest base (procedural life replaces the clip's spine/arm drift)
    this._armApplied = false;
  }
  /** root sway from the final pose: [dx,dy,dz,rx,ry,rz] deltas on the avatar's sway group */
  rootOut() { return this.P.r; }
}
