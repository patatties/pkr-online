// PKR 2027 — additive gesture engine (layered on top of the Idle mixer result, interruptible, no queue).
// Bones: base-tracked additive character-space rotations (see rigspace.js). Morphs: base-tracked add on SeatAvatar's values.
// Layers: extra pose producers (standing base + shop autopilot) evaluated before the active gesture.
// Seated avatars: the arms are ALWAYS solved by IK to collision-checked targets — the per-seat rest pose on the
// padded rail (from anim/tablefit.js) blended with the active gesture's IK request.
// Collision: the collider is generated from the canonical TABLE spec (felt cloth, padded rail profile with inner
// bevel + gold piping + cup rims, slim apron, pedestal, chairs). Every solve pass measures the ACTUAL applied
// skeleton: bone capsules AND real skinned hand/finger/forearm/torso vertices (SkinnedMesh.getVertexPosition) and
// lifts / re-poles / pulls in the wrist target until they clear. If the loop cannot converge in its budget the
// failure is recorded explicitly (engine.failures / failCount, console.warn) — never silently kept.
// Interrupts keep the DISPLAYED pose and the ACTUALLY SOLVED wrist pose (fade weights included) and crossfade with
// complementary weights, so there is never a wrist jump.
import { RigSpace, makePose, clearPose, copyPose, scaleAddPose, setB, BI, fingers } from './rigspace.js';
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
import { COL, TABLE, clampWristY, pointClear, segmentClear, solidClear, tableTopAt } from './tablefit.js';

const smooth = (t) => { t = t <= 0 ? 0 : t >= 1 ? 1 : t; return t * t * (3 - 2 * t); };
const mixN = (a, b, w) => a + (b - a) * w;
const mixV = (a, b, w) => [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w, a[2] + (b[2] - a[2]) * w];
const normV = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

// idle gaze targets in the avatar's own frame (yaw + = to its left, pitch + = up): table centre, own stack, board,
// neighbours — deterministic schedule per avatar phase.
const IDLE_GAZE = [[0.0, -0.22], [-0.26, -0.10], [0.20, -0.14], [0.04, -0.34], [0.30, -0.05], [-0.14, -0.18], [-0.34, -0.02], [0.0, -0.12]];

const MAX_ITER = 8;
const CLEAR_TARGET = 0.006;      // desired clearance of the real skinned vertices during the solve loop
const FAIL_TOL = 0.0008;         // below -0.8 mm after the emergency lift = explicit failure

// ---- skinned-vertex probe selection (cached per model): convex-extreme vertices per arm/torso bone ----------------
const _probeCache = new Map();
const BIN_DIRS = (() => {
  const out = [];
  for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) {
    if (!x && !y && !z) continue; const l = Math.hypot(x, y, z); out.push([x / l, y / l, z / l]);
  }
  return out;
})();
const AXIS6 = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
const CORNERS8 = [[0.577, 0.577, 0.577], [-0.577, 0.577, 0.577], [0.577, -0.577, 0.577], [0.577, 0.577, -0.577], [-0.577, -0.577, 0.577], [-0.577, 0.577, -0.577], [0.577, -0.577, -0.577], [-0.577, -0.577, -0.577]];
const HAND_DIRS = AXIS6.concat([[0.577, 0.577, 0.577], [-0.577, 0.577, 0.577], [0.577, 0.577, -0.577], [-0.577, 0.577, -0.577]]);   // 10 hull directions on the palm
const FINGER_DIRS = AXIS6;                      // 6 hull directions per finger bone (tips + sides)
const FOREARM_DIRS = AXIS6.concat([[0.707, 0.707, 0], [-0.707, 0.707, 0], [0.707, -0.707, 0], [-0.707, -0.707, 0], [0.707, 0, 0.707], [-0.707, 0, 0.707], [0, 0.707, 0.707], [0, -0.707, 0.707]]);   // 14 hull directions on the forearm
const TORSO_DIRS = BIN_DIRS;                    // 26: blended hem / lap / torso-surface vertices
const DAMPBONES = ['Bip01 Spine', 'Bip01 Spine1', 'Bip01 Spine2', 'Bip01 Pelvis', 'Bip01 L Thigh', 'Bip01 R Thigh', 'Bip01 L Calf', 'Bip01 R Calf'];

function _buildArmProbes(av) {
  const list = []; list.torsoAll = []; list.handAll = { L: [], R: [] }; const meshes = [];
  av.root.updateMatrixWorld(true);
  av.actor.root.traverse((o) => { if (o.isSkinnedMesh) meshes.push(o); });
  const sideAndKind = (boneName) => {
    if (/_(Spine|Spine1|Spine2|Pelvis|Thigh|Calf|Foot|Toe0)$/.test(boneName)) return { side: null, kind: 'torso' };
    const side = /_L_/.test(boneName) ? 'L' : /_R_/.test(boneName) ? 'R' : null;
    if (!side) return null;
    if (/_Hand$/.test(boneName)) return { side, kind: 'palm' };
    if (/_Finger\d1?$/.test(boneName) || /_Finger\d2$/.test(boneName) || /_Finger\d$/.test(boneName)) return { side, kind: 'finger', bone: boneName };
    if (/_Forearm$/.test(boneName)) return { side, kind: 'forearm' };
    return null;
  };
  const v = _v3;
  const selStats = [];
  for (let mi = 0; mi < meshes.length; mi++) {
    const mesh = meshes[mi], geo = mesh.geometry, n = geo.attributes.position.count;
    const si = geo.attributes.skinIndex, sw = geo.attributes.skinWeight;
    if (!si || !sw) { selStats.push([mi, 'no skin attrs']); continue; }
    const bones = mesh.skeleton.bones;
    // group vertices by dominant arm/torso bone, selecting direction extremes in that bone's local space
    const sel = new Map(); // key boneIndex|kind → { dirs, picks: Map(dirIdx → {vi, d}) }
    const mInv = new Map();
    const handBone = new Array(bones.length).fill(null);
    for (let bi = 0; bi < bones.length; bi++) { const bn = (bones[bi].name || '').replaceAll(' ', '_'); const sk0 = sideAndKind(bn); if (sk0 && sk0.kind !== 'torso' && sk0.kind !== 'forearm') handBone[bi] = sk0.side; }
    for (let vi = 0; vi < n; vi++) {
      let best = -1, bw = -1;
      for (let k = 0; k < 4; k++) { const w = sw.getComponent(vi, k); if (w > bw) { bw = w; best = si.getComponent(vi, k); } }
      if (best < 0) continue;
      // hand/finger skin set: ANY non-trivial weight on palm/finger bones (matches the harness's hand vertex set)
      { let hl = 0, hr = 0; for (let k = 0; k < 4; k++) { const w = sw.getComponent(vi, k); if (w <= 0.05) continue; const hb = handBone[si.getComponent(vi, k)]; if (hb === 'L' && w > hl) hl = w; if (hb === 'R' && w > hr) hr = w; } if (hl > 0) list.handAll.L.push({ mi, vi }); if (hr > 0) list.handAll.R.push({ mi, vi }); }
      const bone = bones[best]; const bname = (bone.name || '').replaceAll(' ', '_');
      const sk = sideAndKind(bname); if (!sk) continue;
      if (bw < (sk.kind === 'forearm' ? 0.55 : 0.25)) continue;   // blended torso/hem/finger vertices count for their dominant bone
      // vertex in the DOMINANT BONE's local space (pose-invariant): the selected extremes stay valid in every pose
      mesh.getVertexPosition(vi, v); v.applyMatrix4(mesh.matrixWorld);
      const bm = bone.matrixWorld.elements;
      const ex = bm[0], ey = bm[1], ez = bm[2], e2x = bm[4], e2y = bm[5], e2z = bm[6], e3x = bm[8], e3y = bm[9], e3z = bm[10];
      const dxw = v.x - bm[12], dyw = v.y - bm[13], dzw = v.z - bm[14];
      // inverse (transpose) of the rotation part
      let dx = ex * dxw + ey * dyw + ez * dzw, dy = e2x * dxw + e2y * dyw + e2z * dzw, dz = e3x * dxw + e3y * dyw + e3z * dzw;
      const dl = Math.hypot(dx, dy, dz) || 1; const nx = dx / dl, ny = dy / dl, nz = dz / dl;
      const dirs = sk.kind === 'palm' ? HAND_DIRS : sk.kind === 'finger' ? FINGER_DIRS : sk.kind === 'forearm' ? FOREARM_DIRS : TORSO_DIRS;
      if (sk.kind === 'torso') list.torsoAll.push({ mi, vi });
      const key = best * 8 + (sk.kind === 'palm' ? 0 : sk.kind === 'finger' ? 1 : sk.kind === 'forearm' ? 2 : 3);
      let entry = sel.get(key);
      if (!entry) { entry = { dirs, picks: new Array(dirs.length).fill(null), low: null, lowY: 9, w6: sk.kind === 'torso' ? new Array(6).fill(null) : null, meta: sk }; sel.set(key, entry); }
      if (v.y < entry.lowY) { entry.lowY = v.y; entry.low = vi; }
      if (entry.w6) { const wv = [v.x, -v.x, v.y, -v.y, v.z, -v.z]; for (let q = 0; q < 6; q++) { const cur = entry.w6[q]; if (!cur || wv[q] > cur.s) entry.w6[q] = { vi, s: wv[q] }; } }
      for (let d = 0; d < dirs.length; d++) {
        const dot = nx * dirs[d][0] + ny * dirs[d][1] + nz * dirs[d][2];
        const cur = entry.picks[d];
        if (dot > 0.55 && (!cur || dot * dl > cur.score)) entry.picks[d] = { vi, score: dot * dl };
      }
    }
    selStats.push([mi, sel.size, n]);
    for (const entry of sel.values()) {
      const seen = new Set();
      for (const p of entry.picks) {
        if (!p || seen.has(p.vi)) continue; seen.add(p.vi);
        if (entry.meta.kind === 'torso') list.push({ mi, vi: p.vi, side: null, kind: 'torso' });
        else list.push({ mi, vi: p.vi, side: entry.meta.side, kind: entry.meta.kind });
      }
      if (entry.low != null && !seen.has(entry.low)) {
        if (entry.meta.kind === 'torso') list.push({ mi, vi: entry.low, side: null, kind: 'torso' });
        else list.push({ mi, vi: entry.low, side: entry.meta.side, kind: entry.meta.kind });
      }
      if (entry.w6) for (const p of entry.w6) { if (p && !seen.has(p.vi)) { seen.add(p.vi); list.push({ mi, vi: p.vi, side: null, kind: 'torso' }); } }
    }
  }
  return { list, nMesh: meshes.length, sel: selStats };
}

export class GestureEngine {
  constructor(avatar, ikMap) {
    this.av = avatar; this.rig = new RigSpace(avatar.actor);
    this.ik = new IK(this.rig, ikMap || null);
    this.ctx = {
      yaw: 0, pitch: 0.1, chipYaw: 0, betYaw: 0, pickT: null, pushT: null, dur: 1, model: avatar.modelId, time: 0, pushMode: 'bet',
      pickDir: null, pushDir: null,
      ik: (P, side, T, pole, dir, roll) => { this._ikQ.push([side, T ? [T[0], T[1], T[2]] : null, pole ? [pole[0], pole[1], pole[2]] : null, dir ? [dir[0], dir[1], dir[2]] : null, roll || 0]); },
      restW: (side) => this._restW(side),
    };
    this._ikQ = []; this._lastQ = []; this._lastReq = { L: null, R: null };
    this.g = null;                       // active gesture
    this.out = null; this.outT = 0; this.outDur = 0.20;   // displayed-pose snapshot of an interrupted gesture
    this._fadeIn = 0.16;
    this.P = makePose(); this.PA = makePose(); this.PB = makePose();
    this.layers = [];
    this.onCue = null; this.muted = false;
    this.head = [0, 0, 0];               // legacy head offsets (radians) added to Head / Neck
    this.time = 0; this.lastCue = -1; this._warned = null;
    this.rest = null; this._bodyOff = 0; this.debugLog = false;
    this._outReq = { L: null, R: null };
    this._shownReq = { L: null, R: null };
    this._vis = { L: null, R: null };     // ACTUALLY SOLVED visible wrist pose (author frame) for seamless interrupts
    this._clr = { L: 9, R: 9 }; this._torsoClr = 9; this._minWW = 9;
    this.failCount = 0; this.failures = []; this.lastFail = null;
    this.lastPlayed = null; this.lastCompleted = null;
    this._probes = null; this._probeKey = null;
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
    this._vis = { L: null, R: null };
  }
  /** start a gesture; a running gesture is interrupted and crossfades out from its DISPLAYED pose (never queued) */
  play(name, opts = {}) {
    const def = TRACKS[name]; if (!def) return 0;
    if (this.g) this._snapshotOut(); else if (this.outT < 0.02) this._fadeIn = 0.16; else this._fadeIn = this.outDur;
    if (opts.fadeIn > 0) this._fadeIn = Math.max(0.05, +opts.fadeIn);   // slow, soft fade for big emotes
    this.g = { name, def, t: opts.from || 0, dur: opts.dur || def.dur, opts, freeze: opts.freeze != null ? +opts.freeze : null };
    this._foutDur = opts.fadeOut > 0 ? +opts.fadeOut : 0.16;
    this.lastPlayed = name; this.lastCompleted = null;
    this._frameNo = 0;                                     // body-guard damping factor evolves continuously (no jump at hand-offs)
    this.ctx.dur = this.g.dur;
    if (opts.yaw != null) this.ctx.yaw = opts.yaw;
    if (opts.pitch != null) this.ctx.pitch = opts.pitch;
    if (opts.chipYaw != null) this.ctx.chipYaw = opts.chipYaw;
    if (opts.betYaw != null) this.ctx.betYaw = opts.betYaw;
    if (opts.pickT !== undefined) this.ctx.pickT = this._toAuthor(opts.pickT);
    if (opts.pushT !== undefined) this.ctx.pushT = this._toAuthor(opts.pushT);
    if (opts.pickDir !== undefined) this.ctx.pickDir = opts.pickDir;
    if (opts.pushDir !== undefined) this.ctx.pushDir = opts.pushDir;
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
    const fout = g.freeze != null ? 1 : Math.min(1, Math.max(0, (hold - g.t) / (this._foutDur || 0.16)));
    copyPose(this.out || (this.out = makePose()), this.PA);
    const w = fin * fout;
    if (w !== 1) {
      const o = this.out; o.b.forEach((v, i) => { o.b[i] = v * w; }); o.m.forEach((v, i) => { o.m[i] = v * w; }); o.r.forEach((v, i) => { o.r[i] = v * w; });
      for (let i = 0; i < o.q.length; i++) { const id = (i & 3) === 3 ? 1 : 0; o.q[i] = id + (o.q[i] - id) * w; }
    }
    // outgoing IK request: the ACTUALLY SOLVED visible wrist pose (bones), fading back to rest
    const vis = this._vis;
    const src = { L: (vis && vis.L) || this._shownReq.L, R: (vis && vis.R) || this._shownReq.R };
    const cp = (r) => r ? { T: [r.T[0], r.T[1], r.T[2]], dir: r.dir ? [r.dir[0], r.dir[1], r.dir[2]] : null, roll: r.roll || 0, pole: r.pole ? [r.pole[0], r.pole[1], r.pole[2]] : null } : null;
    this._outReq = { L: cp(src.L), R: cp(src.R) };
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
    setB(P, 'Bip01 Spine', -0.18 * L, 0.14 * Y, 0.004 * sw, 0);
    setB(P, 'Bip01 Spine1', -0.46 * L - 0.011 * br, 0.20 * Y, 0.004 * sw, 0);
    setB(P, 'Bip01 Spine2', -0.36 * L - 0.007 * br, 0.22 * Y, 0.002 * sw, 0);
    setB(P, 'Bip01 Neck', 0.30 * L + 0.005 * br, -0.30 * Y, -0.006 * sw, 0);
    setB(P, 'Bip01 Head', 0.32 * L + 0.004 * br, -0.36 * Y, -0.004 * sw, 0);
    // relaxed flat hands resting on the leather (fingers extended, slight natural curl) — never a clenched fist
    // relaxed flat hands resting on the leather (fingers follow the model's natural relaxed pose)
    // breathing shoulders (clavicles lift slightly)
    setB(P, 'Bip01 L Clavicle', 0.010 * br, 0, 0.008 * br, 0);
    setB(P, 'Bip01 R Clavicle', 0.010 * br, 0, -0.008 * br, 0);
    // thighs a little raised (level lap) so the underside of the thighs clears the chair cushion front / table rim,
    // tuck the calves slightly forward so knees/shins clear the apron; keep the feet flat on the floor
    setB(P, 'Bip01 L Thigh', 0.12, 0, 0, 0); setB(P, 'Bip01 R Thigh', 0.12, 0, 0, 0);
    setB(P, 'Bip01 L Calf', 0.12 - 0.10, 0, 0, 0); setB(P, 'Bip01 L Foot', -0.12 + 0.10, 0, 0, 0);
    setB(P, 'Bip01 R Calf', 0.12 - 0.10, 0, 0, 0); setB(P, 'Bip01 R Foot', -0.12 + 0.10, 0, 0, 0);
    // weight micro-shift (millimetres) + tiny roll
    P.r[0] += 0.0025 * sw; P.r[5] += 0.005 * sw; P.r[3] += 0.003 * sw;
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
  _seatN() { return (this.av && this.av.seatCount) || 10; }
  _armClearance(res, dir) {                // kept for diagnostics: coarse capsule clearance of a predicted arm
    const root = this.av.root, E = {}, W = {}, T = {};
    this._l2w(root, res.E[0], res.E[1], res.E[2], E);
    this._l2w(root, res.W[0], res.W[1], res.W[2], W);
    this._l2w(root, res.W[0] + dir[0] * 0.10, res.W[1] + dir[1] * 0.10, res.W[2] + dir[2] * 0.10, T);
    const n = this._seatN();
    let c = pointClear(E.x, E.y, E.z, COL.elbowR, n);
    c = Math.min(c, pointClear(W.x, W.y, W.z, COL.wristR, n));
    c = Math.min(c, segmentClear(E.x, E.y, E.z, W.x, W.y, W.z, COL.forearmR, 5, n));
    c = Math.min(c, segmentClear(W.x, W.y, W.z, T.x, T.y, T.z, COL.handR, 3, n));
    return c;
  }
  _solveArmSeated(P, side, req) {
    const s = this.ik.sides && this.ik.sides[side]; if (!s) return null;
    for (const b of [s.ua, s.fa, s.hd]) { if (!b) continue; const o = b.index * 4; P.b[o] = P.b[o + 1] = P.b[o + 2] = P.b[o + 3] = 0; }
    const T = this._toRoot(req.T);
    const dir = req.dir || this.rest.sides[side].dir;
    { const root = this.av.root, w = {}, l = {};
      this._l2w(root, T[0], T[1], T[2], w);
      const cy = clampWristY(w.x, w.y, w.z, COL.wristR, 0.006, this._seatN());
      if (cy !== w.y) { this._w2l(root, w.x, cy, w.z, l); T[0] = l.x; T[1] = l.y; T[2] = l.z; } }
    let res = null;
    const _ti = performance.now();
    try { res = this.ik.solve(P, side, T, req.pole, dir, req.roll); } catch (err) { this._warn('ikarm', err); return null; }
    if (this._ms) this._ms.ik += performance.now() - _ti;
    if (!res) return null;
    this._lastRes = this._lastRes || {};
    this._lastRes[side] = res;
    return res;
  }
  _boneRoot(bone, out) {                   // actual bone origin in root-local (caller refreshes the matrices once)
    const e = bone.matrixWorld.elements, root = this.av.root, c = Math.cos(root.rotation.y), sn = Math.sin(root.rotation.y);
    const dx = e[12] - root.position.x, dz = e[14] - root.position.z;
    out[0] = dx * c - dz * sn; out[1] = e[13] - root.position.y; out[2] = dx * sn + dz * c;
    return out;
  }
  _refresh() { if (this._worldDirty !== false) { this.av.root.updateMatrixWorld(true); this._worldDirty = false; } }
  _measureArm(side) {
    const s = this.ik.sides && this.ik.sides[side]; if (!s) return null;
    const _tm = performance.now();
    this._refresh();
    const m = { E: [0, 0, 0], W: [0, 0, 0], F2: null, S: [0, 0, 0] };
    this._boneRoot(s.fa.bone, m.E); this._boneRoot(s.hd.bone, m.W); this._boneRoot(s.ua.bone, m.S);
    const fb = this.rig.byName['Bip01 ' + side + ' Finger2'];
    if (fb && fb.bone) { m.F2 = [0, 0, 0]; this._boneRoot(fb.bone, m.F2); }
    // elbow flexion + wrist bend (joint limits)
    const ux = m.S[0] - m.E[0], uy = m.S[1] - m.E[1], uz = m.S[2] - m.E[2];
    const fx = m.W[0] - m.E[0], fy = m.W[1] - m.E[1], fz = m.W[2] - m.E[2];
    const lu = Math.hypot(ux, uy, uz) || 1, lf = Math.hypot(fx, fy, fz) || 1;
    m.elbowAng = Math.acos(Math.max(-1, Math.min(1, (ux * fx + uy * fy + uz * fz) / (lu * lf))));
    if (this._ms) this._ms.meas += performance.now() - _tm;
    return m;
  }
  /** clearance of the ACTUAL applied arm bones (shoulder→elbow→wrist→fingers) against the real collider */
  _actualArmClearance(side, m) {
    const root = this.av.root, w = {}, n = this._seatN();
    const world = (a) => { this._l2w(root, a[0], a[1], a[2], w); return [w.x, w.y, w.z]; };
    const S = world(m.S), E = world(m.E), W = world(m.W);
    let c = segmentClear(S[0], S[1], S[2], E[0], E[1], E[2], 0.040, 4, n);
    c = Math.min(c, pointClear(E[0], E[1], E[2], COL.elbowR, n));
    c = Math.min(c, segmentClear(E[0], E[1], E[2], W[0], W[1], W[2], 0.038, 5, n));
    c = Math.min(c, pointClear(W[0], W[1], W[2], COL.wristR, n));
    const F = m.F2 ? world(m.F2) : null;
    if (F) {
      c = Math.min(c, segmentClear(W[0], W[1], W[2], F[0], F[1], F[2], 0.030, 3, n));
      let dx = F[0] - W[0], dy = F[1] - W[1], dz = F[2] - W[2]; const l = Math.hypot(dx, dy, dz) || 1;
      const T = [F[0] + dx / l * 0.035, F[1] + dy / l * 0.035, F[2] + dz / l * 0.035];
      c = Math.min(c, segmentClear(F[0], F[1], F[2], T[0], T[1], T[2], 0.020, 2, n));
    }
    return c;
  }
  /** build (once per model) the real skinned vertex probes for hands/fingers/forearms/torso */
  _ensureProbes() {
    // cache key must include the exact skinned-mesh layout (slot items change the mesh list per avatar)
    const sig = (() => { const a = []; this.av.actor.root.traverse((o) => { if (o.isSkinnedMesh) a.push((o.name || '') + ':' + o.geometry.attributes.position.count); }); return a.join('|'); })();
    const id = this.av.modelId + '#' + sig;
    let cached = _probeCache.get(id);
    if (!cached) { try { cached = _buildArmProbes(this.av); _probeCache.set(id, cached); } catch (e) { this._probeErr = String((e && e.stack) || e); this._warn('probes', e); cached = null; } }
    if (!cached) { this._probes = { L: [], R: [], torso: [], torsoAll: [], handAll: { L: [], R: [] }, meshes: [] }; return; }
    this._probeInfo = { model: id, cached: cached.list.length, meshes: (cached.sel || []).length, nMesh: cached.nMesh, sigN: sig.split('|').length };
    // map mesh index → this avatar's skinned meshes (same traversal order as _buildArmProbes)
    const meshes = [];
    this.av.actor.root.traverse((o) => { if (o.isSkinnedMesh) meshes.push(o); });
    const pr = { L: [], R: [], torso: [], torsoAll: cached.list.torsoAll || [], handAll: cached.list.handAll || { L: [], R: [] }, meshes };
    for (const p of cached.list) {
      const mesh = meshes[p.mi]; if (!mesh) continue;
      if (p.side) pr[p.side].push({ mesh, vi: p.vi, kind: p.kind });
      else pr.torso.push({ mesh, vi: p.vi });
    }
    this._probes = pr;
  }
  /** clearance of the REAL skinned vertices of one side (hands+fingers+forearms) or the torso vs table/chair solids */
  _vertexClearance(pr, side, exact = false, noChair = false) {
    const n = this._seatN();
    this._refresh();
    const _tp = performance.now();
    let c = 9, wi = -1, wx = 0, wy = 0, wz = 0;
    for (let k = 0; k < pr.length; k++) {
      const p = pr[k];
      p.mesh.getVertexPosition(p.vi, _v3); _v3.applyMatrix4(p.mesh.matrixWorld);
      if (_v3.y > 0.99 || _v3.y < 0.05) continue;             // nothing solid above the chair backs / below the table
      const d = solidClear(_v3.x, _v3.y, _v3.z, 0, n, noChair);
      if (d < c) { c = d; wi = k; wx = _v3.x; wy = _v3.y; wz = _v3.z; }
    }
    if (this.debugLog && wi >= 0) this._worstV = { side, d: +c.toFixed(4), x: +wx.toFixed(3), y: +wy.toFixed(3), z: +wz.toFixed(3), kind: pr[wi].kind, n: pr.length, seatN: n };
    if (this._ms) this._ms.probe += performance.now() - _tp;
    return c;
  }
  _realClearance(side, deep = false) {
    if (this._light) return 9;
    if (!this._probes) this._ensureProbes();
    let c = this._vertexClearance(this._probes[side], side);
    // + EVERY hand/finger vertex (vertex-level guarantee, the population the QA harness samples). Expensive, so in
    // the iteration loop it only runs when the cheap probes are near the surface; final verification + recording
    // always run it (deep=true).
    // bias from the last deep check (handAll vs probes): makes the cheap probe loop aware of pinky tips it cannot see
    if (!deep && this._deepBias && this._deepBias[side] < 0) c = Math.min(c, c + 0.0 + this._deepBias[side]);
    const all = (this._probes.handAll && this._probes.handAll[side]) || [], meshes = this._probes.meshes, n = this._seatN();
    if (all.length && deep) {
      this._refresh();
      const _tp = performance.now();
      for (let k = 0; k < all.length; k++) {
        const p = all[k], m = meshes[p.mi]; if (!m) continue;
        m.getVertexPosition(p.vi, _v3); _v3.applyMatrix4(m.matrixWorld);
        const d = solidClear(_v3.x, _v3.y, _v3.z, 0, n);
        if (d < c) { c = d; if (this.debugLog) this._worstV = { side, d: +d.toFixed(4), x: +_v3.x.toFixed(3), y: +_v3.y.toFixed(3), z: +_v3.z.toFixed(3), kind: 'handAll', n: all.length, seatN: n }; }
      }
      if (this._ms) this._ms.probe += performance.now() - _tp;
    }
    return c;
  }
  _torsoReal() {
    // TABLE only (the sitter's own lap/buttock contact with the chair cushion is intended, not a hit)
    if (this._light) return 9;
    if (!this._probes) this._ensureProbes();
    return this._vertexClearance(this._probes.torso, 'torso', false, true);
  }
  _torsoFull() {                               // EVERY blended torso/leg vertex (not just convex extremes)
    if (!this._probes) this._ensureProbes();
    const all = this._probes.torsoAll, meshes = this._probes.meshes, n = this._seatN();
    this._refresh();
    const _tf = performance.now();
    let c = 9;
    for (let k = 0; k < all.length; k++) {
      const p = all[k], m = meshes[p.mi];
      m.getVertexPosition(p.vi, _v3); _v3.applyMatrix4(m.matrixWorld);
      const d = solidClear(_v3.x, _v3.y, _v3.z, 0, n, true);   // table solids only (chair contact = sitting)
      if (d < c) c = d;
    }
    if (this._ms) this._ms.full += performance.now() - _tf;
    return c;
  }
  _handLeatherGap(side) {                     // EVERY hand/finger vertex: lowest gap above any leather/piping/cup top
    if (!this._probes) this._ensureProbes();
    const all = (this._probes.handAll && this._probes.handAll[side]) || [], meshes = this._probes.meshes, n = this._seatN();
    this._refresh();
    let g = 9;
    for (let k = 0; k < all.length; k++) {
      const p = all[k], m = meshes[p.mi];
      m.getVertexPosition(p.vi, _v3); _v3.applyMatrix4(m.matrixWorld);
      const top = tableTopAt(_v3.x, _v3.z, n); if (top == null || top < TABLE.feltY + 0.02) continue;
      const c = _v3.y - top; if (c < g) g = c;
    }
    return g;
  }
  _dampBody(P, PB, f) {
    for (const nm of DAMPBONES) {
      const bi = BI[nm]; if (bi === undefined) continue; const o = bi * 4;
      P.b[o] = PB.b[o] + (P.b[o] - PB.b[o]) * f;
      P.b[o + 1] = PB.b[o + 1] + (P.b[o + 1] - PB.b[o + 1]) * f;
      P.b[o + 2] = PB.b[o + 2] + (P.b[o + 2] - PB.b[o + 2]) * f;
    }
    P.r[0] = PB.r[0] + (P.r[0] - PB.r[0]) * f;
    P.r[2] = PB.r[2] + (P.r[2] - PB.r[2]) * f;
  }
  _applySway(P) {
    const sw = this.av && this.av.sway, fit = this.av && this.av._fit; if (!sw || !fit) return 0;
    sw.position.set(P.r[0], fit.raise + P.r[1], fit.forward + P.r[2]);
    sw.rotation.set(P.r[3], P.r[4], P.r[5]);
    this._worldDirty = true;
    return 1;
  }
  _applyPosture(P, base, add, clavL, clavR, slide = 0) {
    // P = base + distributed spine lean + clavicle protraction + forward root slide (the reach-assist posture; the
    // torso guard inside the solve loop keeps the belly/hem clear of the rail top at every iteration)
    if (base) copyPose(P, base);
    if (add > 0) {
      setB(P, 'Bip01 Spine', -0.15 * add, 0, 0, 0); setB(P, 'Bip01 Spine1', -0.45 * add, 0, 0, 0); setB(P, 'Bip01 Spine2', -0.40 * add, 0, 0, 0);
      setB(P, 'Bip01 Neck', 0.30 * add, 0, 0, 0); setB(P, 'Bip01 Head', 0.32 * add, 0, 0, 0);
    }
    if (slide > 0) P.r[2] += slide;
    if (clavR >= 0.002) addClavQ(P, 'R', clavR);
    if (clavL >= 0.002) addClavQ(P, 'L', -clavL);
  }
  /** calibrate the IK's torso FK against the REAL armature: after the posture is applied, measure the skinned
   *  shoulder (UpperArm bone) and store the actor-space difference so solve()/rawD use the true shoulder. */
  _syncShoulderFix(P) {
    const ik = this.ik, sides = ik && ik.sides; if (!sides) return;
    ik.fix = ik.fix || { L: null, R: null };
    this._refresh();
    for (const side of ['L', 'R']) {
      const s = sides[side]; if (!s || !s.ua || !s.ua.bone) continue;
      const real = [0, 0, 0]; this._boneRoot(s.ua.bone, real);
      const save = ik.fix[side]; ik.fix[side] = null;
      const model = [0, 0, 0]; ik.shoulderRoot(P, side, model);
      ik.fix[side] = save;
      const dx = real[0] - model[0], dy = real[1] - model[1], dz = real[2] - model[2];
      if (Math.abs(dx) + Math.abs(dy) + Math.abs(dz) < 1e-5) { ik.fix[side] = null; continue; }
      ik.map.toActor(0, 0, 0, _v3b); ik.map.toActor(dx, dy, dz, _v3c);
      ik.fix[side] = [_v3c.x - _v3b.x, _v3c.y - _v3b.y, _v3c.z - _v3b.z];
    }
  }
  _solveArms(P) {
    const rest = this.rest; if (!rest) return;
    if (this.ik) this.ik.fix = { L: null, R: null };
    this._syncRoot();
    const g = this.g;
    const foutDur = this._foutDur || 0.16;
    const wCur = g && this._lastW != null ? smooth(Math.min(1, g.t / this._fadeIn) * Math.min(1, g.def.holdEnd ? Math.max(0, (g.dur + 0.75 - g.t) / foutDur) : Math.max(0, (g.dur - g.t) / foutDur))) : 0;
    const wOut = this.outT > 0 ? smooth(this.outT / this.outDur) : 0;
    const idleArms = !(wCur > 0) && !(wOut > 0);
    this._idleSkip = idleArms ? ((this._idleSkip || 0) + 1) % 60 : 0;
    // round-robin: each avatar gets one full idle check per 60 idle frames, staggered by seat so at most one avatar
    // in the room runs the full check in any frame; everyone else replays the cached pose
    const idleFull = this._idleSkip === ((this.av.seatIndex || 0) * 6) % 60;
    this._light = idleArms && !idleFull && !!this._corrIdle;   // cached idle pose between full checks (the adaptive rest trim keeps the REAL gap at 1-3 mm)
    this._outT = this.outT;                                               // compatibility alias (old field name)
    this._worldDirty = true;
    // ---- seated root hygiene: never tilt/sink the whole body (it would push hips/thighs through the chair);
    //      root pitch becomes distributed spine bend, root roll is dropped, vertical sink is clamped
    { const rxT = P.r[3] || 0, rzT = P.r[5] || 0;
      if (rxT || rzT) {
        P.r[3] = 0; P.r[5] = 0;
        if (rxT) { setB(P, 'Bip01 Spine', -0.20 * rxT, 0, 0, 0); setB(P, 'Bip01 Spine1', -0.45 * rxT, 0, 0, 0); setB(P, 'Bip01 Spine2', -0.35 * rxT, 0, 0, 0); }
        if (rzT) { setB(P, 'Bip01 Spine', 0, 0, 0.2 * rzT, 0); setB(P, 'Bip01 Spine1', 0, 0, 0.45 * rzT, 0); setB(P, 'Bip01 Spine2', 0, 0, 0.35 * rzT, 0); }
      }
      if (P.r[1] < -0.0025) P.r[1] = -0.0025; }
    copyPose(this.PB || (this.PB = makePose()), P);
    if (wCur > 0) scaleAddPose(this.PB, this.PA, -wCur);
    if (this.out && this.outT > 0) scaleAddPose(this.PB, this.out, -(this.outT / this.outDur));
    // ---- body guard: the gesture's own forward lean / root shift must not push the chest, belly, hem, lap or
    //      thighs into the rail, trim or chair. Measured on the REAL skinned torso+leg vertices; the differential
    //      spine rotation + root shift are damped with a CONTINUOUS factor (no kinks) until every vertex clears.
    if (!this._light) {
      this._frameNo = (this._frameNo || 0) + 1;
      const bodyActive = !!(g && this._lastW > 0) || wOut > 0;
      const fullT = bodyActive && ((g && g.t < 0.14) || this._frameNo % 8 === 0);
      if (this._torsoK < 0.999) this._dampBody(P, this.PB, this._torsoK);      // cached damping from the last checks
      let tc = 9;
      if (!fullT) {
        // PERF (r2g): no vertex torso sweep on in-between frames — apply the cached damping factor only
        if (this._torsoK < 0.999) this._dampBody(P, this.PB, this._torsoK);
        this._applySway(P); this.rig.apply(P, 0, true, true); this._worldDirty = true; this._syncRoot();
        tc = this._torsoClr == null ? 9 : this._torsoClr;
        if (bodyActive && tc > 0.005 && this._torsoK < 1) this._torsoK = Math.min(1, this._torsoK * 1.02);
      } else for (let k = 0; k < 7; k++) {
        this._applySway(P); this.rig.apply(P, 0, true, true); this._worldDirty = true; this._syncRoot();
        tc = this._torsoReal();
        if (tc < 0.03 && (fullT || k > 0)) { const tf = this._torsoFull(); if (tf < tc) tc = tf; }
        this._torsoClr = tc;
        if (tc >= 0.0018) {
          if (bodyActive && tc > 0.005 && this._torsoK < 1) this._torsoK = Math.min(1, this._torsoK * 1.02);   // relax slowly
          break;
        }
        if (k === 6) break;
        const f = Math.max(0.3, Math.min(0.97, 1 - (0.0018 - tc) / 0.012));
        this._dampBody(P, this.PB, f); this._torsoK *= f;
        if (this.debugLog) this._itLog = (this._itLog || []).concat([{ it: 'guard', k, tc: +tc.toFixed(4), f: +f.toFixed(3) }]);
      }
    }
    copyPose(this.PBg || (this.PBg = makePose()), P);
    const finals = {};
    for (const side of ['L', 'R']) {
      const base = rest.sides[side];
      let T = [base.T[0], base.T[1], base.T[2]], dir = base.dir, roll = base.roll, pole = base.pole;
      // SEQUENTIAL complementary mixes (rest -> outgoing visible pose -> incoming request): never overshoots, and a
      // new gesture always starts exactly from the wrist where the viewer saw it (no jump at raise/call -> push).
      const out = wOut > 0 ? this._outReq[side] : null;
      const rq = wCur > 0 ? this._lastReq[side] : null;
      if (out && rq) {
        // gesture -> gesture: crossfade OLD visible pose <-> new gesture (normalised weights, never biased toward rest)
        const k = wCur / (wOut + wCur);
        T = mixV(out.T, rq.T, k); dir = normV(mixV(out.dir || base.dir, rq.dir || base.dir, k)); roll = mixN(out.roll, rq.roll, k);
        if (out.pole) pole = mixV(out.pole, rq.pole || out.pole, k);
      } else if (out) {
        T = mixV(T, out.T, wOut); dir = out.dir ? normV(mixV(dir, out.dir, wOut)) : dir; roll = mixN(roll, out.roll, wOut); if (out.pole) pole = mixV(pole, out.pole, wOut);
      } else if (rq) {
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
      const prevLift = (this._liftPrev && this._liftPrev[side]) || 0, prevPole = (this._polePrev && this._polePrev[side]) || 0;
      const act = !!(rq || out);
      if (!act) { T[2] -= (P.r[2] || 0); T[0] -= (P.r[0] || 0); T[1] -= Math.min(0, P.r[1] || 0); }   // rest arms stay planted while the root shifts for the acting arm
      // wrist target velocity limit: a target may never travel faster than WRIST_VMAX (bounds the visible wrist step
      // at hand-offs: hold->push, raise->betPush, interrupted bets and fast emotes)
      if (!this._tgtPrev) this._tgtPrev = { L: null, R: null };
      {
        // reference = the wrist the viewer actually saw last frame (author frame) so a hand-off (new gesture /
        // changed posture) can never command a target further than the rate limit away from the visible wrist
        const vis = this._vis && this._vis[side] && this._vis[side].T;
        const pv = vis || this._tgtPrev[side];
        if (act && pv) {
          let dx = T[0] - pv[0], dy = T[1] - pv[1], dz = T[2] - pv[2];
          const dd = Math.hypot(dx, dy, dz), lim = 3.2 * Math.max(1 / 60, Math.min(0.05, this._dt || 1 / 60));
          if (dd > lim + 1e-6) { const k = lim / dd; T[0] = pv[0] + dx * k; T[1] = pv[1] + dy * k; T[2] = pv[2] + dz * k; }
        }
        this._tgtPrev[side] = [T[0], T[1], T[2]];
      }
      // idle hands restart from the calibrated contact (no carried lift/pole from the gesture): lets the cached idle
      // pose engage immediately and keeps the resting hands on the leather
      const lift0 = Math.min(0.12, prevLift * (act ? 0.92 : 0));
      const pole0 = act && prevPole > 0.15 ? 1 : 0;
      T[1] += lift0;
      finals[side] = { D: [T[0], T[1], T[2]], goal: [T[0], T[1], T[2]], lift: lift0, lift0, liftCap: lift0 + (act ? 0.02 : 0.12), poleLift: pole0, dir: normV(dir), roll, pole, active: act };
    }
    // mutual arm separation: never let both wrists be served the same point
    {
      const d = Math.hypot(finals.L.D[0] - finals.R.D[0], finals.L.D[1] - finals.R.D[1], finals.L.D[2] - finals.R.D[2]);
      if (d < 0.018) {
        const push = (0.018 - d) / 2 + 0.001;
        finals.L.D[0] += push; finals.L.goal[0] += push;
        finals.R.D[0] -= push; finals.R.goal[0] -= push;
      }
    }
    // ---- posture pass: automatic reach-assist (upper-spine lean + clavicle protraction + small forward root slide)
    // Iterates on the REAL solver: lean/slide/clav grow until the wrist target is inside 0.84*reach, so the IK servo
    // converges on the true target instead of clamping. The torso guard in the solve loop caps it where the rail is.
    let extraLean = 0, extraClavL = 0, extraClavR = 0, extraSlide = 0;
    const anyActive = finals.L.active || finals.R.active;
    if (anyActive) { this._applySway(P); this.rig.apply(P, 0, true, true); this._worldDirty = true; this._syncShoulderFix(P); }
    let _tcA = -9, _tcS = -9;
    if (!this._postPrev) this._postPrev = { add: 0, sl: 0, clavR: 0, clavL: 0 };
    this._pp0 = { ...this._postPrev };
    for (let it = 0; it < (anyActive ? 4 : 0); it++) {
      let add = extraLean, sl = extraSlide; const cadd = { L: extraClavL, R: extraClavR };
      this._applySway(P);            // sway must carry the slide BEFORE measuring/calibrating the shoulder frame
      for (const side of ['L', 'R']) {
        const f = finals[side]; if (!f.active) continue;
        const s = this.ik.sides && this.ik.sides[side]; if (!s) continue;
        try {
          const res = this.ik.solve(P, side, this._toRoot(f.D), f.pole, f.dir, f.roll);
          if (res && res.rawD > 0.80 * res.reach) {
            const need = res.rawD - 0.78 * res.reach;
            add = Math.max(add, need / 0.18);
            sl = Math.max(sl, Math.min(0.065, need * 1.4));
            cadd[side] = Math.max(cadd[side], Math.min(0.34, need * 1.5));
          }
        } catch (e) { /* ignore */ }
      }
      add = Math.min(0.56, add); sl = Math.min(0.05, sl);
      // posture rate limit: the reach-assist posture itself may only change at a bounded rate, so a hand-off cannot
      // swing the shoulder (and with it the FK residual) in one frame
      {
        const dts = Math.max(1 / 60, Math.min(0.05, this._dt || 1 / 60)), pp = this._pp0 || { add: 0, sl: 0, clavR: 0, clavL: 0 };
        const lAdd = 4.0 * dts, lSl = 1.0 * dts, lCl = 3.0 * dts;
        add = Math.max(pp.add - lAdd, Math.min(pp.add + lAdd, add));
        sl = Math.max(pp.sl - lSl, Math.min(pp.sl + lSl, sl));
        cadd.R = Math.max(pp.clavR - lCl, Math.min(pp.clavR + lCl, cadd.R)); cadd.L = Math.max(pp.clavL - lCl, Math.min(pp.clavL + lCl, cadd.L));
      }
      if (add - extraLean < 0.004 && sl - extraSlide < 0.003 && cadd.L - extraClavL < 0.006 && cadd.R - extraClavR < 0.006) {
        this._applyPosture(P, this.PBg, add, cadd.L, cadd.R, sl);
        this._applySway(P);
        this.rig.apply(P, 0, true, true); this._worldDirty = true; this._syncShoulderFix(P);
        break;
      }
      // apply, then cap by the REAL torso clearance against the table (fresh probes on the armature):
      // the reach lean may bring the chest over the rail, but the belly/hem must stay clear
      this._applyPosture(P, this.PBg, add, cadd.L, cadd.R, sl);
      this._applySway(P);
      this.rig.apply(P, 0, true, true); this._worldDirty = true;
      this._syncShoulderFix(P);
      // the probe sweep is expensive: only re-check when the posture grew materially (or first time)
      if (_tcA < -1 || add - _tcA > 0.03 || sl - _tcS > 0.012) {
        let tc = this._torsoReal(); if (tc < 0.035) { const tf = this._torsoFull(); if (tf < tc) tc = tf; }
        this._torsoClr = tc; _tcA = add; _tcS = sl;
        if (tc < 0.0018) {
          const fk = Math.max(0.45, Math.min(0.95, 1 - (0.0018 - tc) / 0.014));
          add *= fk; sl *= fk; cadd.L *= 0.92; cadd.R *= 0.92;
          this._applyPosture(P, this.PBg, add, cadd.L, cadd.R, sl);
          this._applySway(P); this.rig.apply(P, 0, true, true); this._worldDirty = true; this._syncShoulderFix(P);
        }
      }
      extraLean = add; extraClavL = cadd.L; extraClavR = cadd.R; extraSlide = sl;
    }
    if (anyActive) this._postPrev = { add: extraLean, sl: extraSlide, clavR: extraClavR, clavL: extraClavL };
    // unreachable targets: pull the goal horizontally toward the predicted shoulder FIRST so the arm settles on a
    // bent reach inside its true range instead of being clamped along a ray that dips into the table
    for (const side of (anyActive ? ['L', 'R'] : [])) {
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
    // closed loop on the ACTUAL skeleton: solve -> apply -> measure real shoulder/elbow/wrist/finger + real skinned
    // vertices (+ torso) -> correct the target by the residual and lift it until the real body clears the table.
    this._applySway(P);
    this._armApplied = false;
    if (this.debugLog) this._itLog = []; this._minCl = null;
    this._dbgPost = { L: finals.L.active, R: finals.R.active, lean: P.b[BI['Bip01 Spine'] * 4] / -0.42, clavR: P.q[BI['Bip01 R Clavicle'] * 4 + 1], clavL: P.q[BI['Bip01 L Clavicle'] * 4 + 1] };
    let torsoRetry = 0;
    const lightIdle = this._light && !anyActive;
    if (lightIdle && this._armSnap) {
      // cached rest arms: identical bones as the last full idle frame (no IK, no probes, no matrix churn)
      this.rig.apply(P, 0, true, true);
      for (const side of ['L', 'R']) {
        const s = this.ik.sides && this.ik.sides[side], sn = this._armSnap[side]; if (!s || !sn) continue;
        if (s.ua && s.ua.bone && sn.ua) s.ua.bone.quaternion.fromArray(sn.ua);
        if (s.fa && s.fa.bone && sn.fa) s.fa.bone.quaternion.fromArray(sn.fa);
        if (s.hd && s.hd.bone && sn.hd) s.hd.bone.quaternion.fromArray(sn.hd);
      }
      this._armApplied = true; this._worldDirty = true;
      for (const side of ['L', 'R']) { const f = finals[side]; f.D[0] = f.goal[0]; f.D[1] = f.goal[1]; f.D[2] = f.goal[2]; }
    }
    for (let it = 0; it < (lightIdle ? 0 : MAX_ITER); it++) {
      for (const side of ['L', 'R']) {
        const f = finals[side];
        const pb = f.pole, pl = f.poleLift;
        const pole = pl > 0 ? [pb[0] * (1 - 0.6 * pl), pb[1] * (1 - pl) + 1.0 * pl, pb[2] * (1 - 0.4 * pl) - 0.06 * pl] : pb;
        this._solveArmSeated(P, side, { T: [f.D[0], f.D[1], f.D[2]], dir: f.dir, roll: f.roll, pole });
      }
      { const _t = performance.now(); this.rig.apply(P, 0, true, true); if (this._ms) this._ms.apply += performance.now() - _t; } this._armApplied = true; this._worldDirty = true;
      if (lightIdle) break;
      let again = false;
      for (const side of ['L', 'R']) {
        const f = finals[side], m = this._measureArm(side); if (!m) continue;
        const clCaps = this._actualArmClearance(side, m);
        // PERF (r2f): no vertex probes inside the solve loop — analytic capsules (+5 mm slack) corrected with the
        // remembered handAll-vs-probe error (_deepBias) from the last deep end check
        const clReal = clCaps + 0.005;
        const cl = this._light ? 9 : clCaps + 0.005 + Math.min(0, (this._deepBias && this._deepBias[side]) || 0);
        const lr = this._lastRes && this._lastRes[side];
        const want = [f.goal[0], f.goal[1], f.goal[2] + this._bodyOff];
        const rx = want[0] - m.W[0], ry0 = want[1] - m.W[1], rz = want[2] - m.W[2];
        const ry = Math.max(0, ry0);
        const res = Math.hypot(rx, ry, rz);
        let act = 'ok';
        const clTgt = f.active ? 0.0008 : -0.0006;      // active hands may touch the cloth/leather (contact target); idle rests at the calibrated contact
        if (lr && lr.rawD > 0.97 * lr.reach && it < 12) {
          const sx = f.goal[0] - m.S[0], sz = f.goal[2] - m.S[2], sy = f.goal[1] - m.S[1];
          const d = Math.hypot(sx, sy, sz), h = Math.hypot(sx, sz);
          if (d > 1e-4 && h > 1e-3) {
            const newH = Math.max(0.04, h - (d - 0.93 * lr.reach) * 1.15), k = newH / h;
            if (k < 0.998) { f.goal[0] = m.S[0] + sx * k; f.goal[2] = m.S[2] + sz * k; again = true; act = 'pull'; }
          }
        }
        if (!this._light && f.lift > 0.0005 && cl > clTgt + 0.0015 && it < MAX_ITER - 2) {
          const dl = Math.min(f.lift, 0.003); f.lift -= dl; f.goal[1] -= dl; again = true; act += '-lift';
        }
        if (!this._light && f.active && cl < clTgt && it < MAX_ITER - 1 && f.lift < 0.12) {
          // lift the elbow first; a wrist lift costs reach, so it is capped per frame (prevents lift overshoot /
          // limit cycles when a fingertip grazes the cloth: the solver settles instead of jumping 12 cm up)
          if (f.poleLift < 1) { f.poleLift = Math.min(1, f.poleLift + 0.5); act += '+pole'; again = true; }
          else if (f.lift < f.liftCap - 1e-6) {
            const dl = Math.min(0.012, clTgt + 0.001 - cl, f.liftCap - f.lift);
            if (dl > 1e-5) { f.lift += dl; f.goal[1] += dl; act += '+lift'; again = true; }
          }
        }
        if (res > 0.0016 && it < MAX_ITER - 1) {
          const kf = res > 0.05 ? 0.6 : 0.95;
          const want2y = Math.max(0, f.goal[1] - m.W[1]);
          f.D[0] = f.goal[0] + rx * kf; f.D[1] = f.goal[1] + want2y * kf; f.D[2] = f.goal[2] + rz * kf; again = true; act += '+servo';
        } else { f.D[0] = f.goal[0]; f.D[1] = f.goal[1]; f.D[2] = f.goal[2]; }
        if (lr) { lr.cl = cl; lr.clCaps = clCaps; lr.clReal = clReal; lr.res = res; lr.lift = f.lift; }
        this._clr[side] = cl; if (this._minCl == null || cl < this._minCl) this._minCl = cl;
        if (this.debugLog) this._itLog.push({ it, side, act, D: [f.D[0], f.D[1], f.D[2]].map((v) => +v.toFixed(3)), W: m.W.map((v) => +v.toFixed(3)), r: [rx, ry, rz].map((v) => +v.toFixed(3)), cl: +cl.toFixed(4), clCaps: +clCaps.toFixed(4), clReal: +clReal.toFixed(4), res: +res.toFixed(4), lift: +f.lift.toFixed(4), pl: f.poleLift, post: it === 0 ? this._dbgPost : undefined });
      }
      if (!again) break;
    }
    // final verification after ALL bone transforms: real skinned vertices must clear; emergency lift if not.
    // PERF (r2g): skipped when the analytic capsules stayed well clear of the surface all loop long.
    if (!this._light) {
      if (anyActive) for (const side of ['L', 'R']) { finals[side].clRealV = null; }
      for (let k = 0; k < 2; k++) {
        let moved = false;
        for (const side of ['L', 'R']) {
          const f = finals[side], cl = this._realClearance(side, false); f.clRealV = cl;
          this._clr[side] = Math.min(this._clr[side], cl);
          if (cl < -FAIL_TOL && !(f.poleLift < 1)) {
            const dl = Math.min(0.25, Math.max(0.01, 0.004 - cl));
            f.lift += dl; f.goal[1] += dl; f.D[1] = f.goal[1]; moved = true;
          } else if (cl < -FAIL_TOL) { f.poleLift = 1; const dl = Math.max(0.01, 0.004 - cl); f.lift += dl; f.goal[1] += dl; f.D[1] = f.goal[1]; moved = true; }
        }
        if (!moved) break;
        for (const side of ['L', 'R']) {
          const f = finals[side], pb = f.pole, pl = f.poleLift;
          const pole = pl > 0 ? [pb[0] * (1 - 0.6 * pl), pb[1] * (1 - pl) + 1.0 * pl, pb[2] * (1 - 0.4 * pl) - 0.06 * pl] : pb;
          this._solveArmSeated(P, side, { T: [f.D[0], f.D[1], f.D[2]], dir: f.dir, roll: f.roll, pole });
        }
        this.rig.apply(P, 0, true, true); this._worldDirty = true;
        this._torsoClr = Math.min(this._torsoClr == null ? 9 : this._torsoClr, this._torsoReal());
      }
      // ONE deep end check (all hand/finger vertices) per side, only when the probes are near the surface
      for (const side of ['L', 'R']) {
        const f = finals[side]; if (f.clRealV == null || f.clRealV >= 0.02 || !f.active) continue;
        if (!(this.g && this.g.t < 0.10) && f.clRealV >= 0.008) continue;   // deep: gesture start, or when the probes are near the surface
        const cd = this._realClearance(side, true);
        this._deepBias = this._deepBias || { L: -0.012, R: -0.012 }; this._deepBias[side] = Math.max(-0.05, Math.min(-0.004, cd - f.clRealV));
        if (cd < -FAIL_TOL) {
          const dl = Math.min(0.04, Math.max(0.01, 0.004 - cd)); f.lift += dl; f.goal[1] += dl; f.D[1] = f.goal[1];
          const pb = f.pole, pl = f.poleLift;
          const pole = pl > 0 ? [pb[0] * (1 - 0.6 * pl), pb[1] * (1 - pl) + 1.0 * pl, pb[2] * (1 - 0.4 * pl) - 0.06 * pl] : pb;
          this._solveArmSeated(P, side, { T: [f.D[0], f.D[1], f.D[2]], dir: f.dir, roll: f.roll, pole });
          this.rig.apply(P, 0, true, true); this._worldDirty = true;
          const cd2 = this._realClearance(side, true); f.clRealV = Math.min(f.clRealV, cd2);
        }
      }
    }
    // ---- visible wrist step limiter: the wrist the viewer actually sees may not travel faster than 1.9 m/s
    // (hard bound on hand-offs / posture changes, independent of the IK/FK model error)
    if (!this._light) {
      if (!this._wPrev) this._wPrev = { L: null, R: null };
      const dts = Math.max(1 / 60, Math.min(0.05, this._dt || 1 / 60)), limV = 1.3 * dts;
      for (let k = 0; k < 2; k++) {
        let moved = false;
        for (const side of ['L', 'R']) {
          const f = finals[side]; if (!f.active || !this._wPrev[side]) continue;
          const m = this._measureArm(side); if (!m) continue;
          const pv = this._wPrev[side];
          const dx = m.W[0] - pv[0], dy = m.W[1] - pv[1], dz = m.W[2] - pv[2], d = Math.hypot(dx, dy, dz);
          if (d > limV + 1e-4) {
            const kk = (d - limV) / d;
            // horizontal part always allowed; vertical only when it does not push the hand into the table
            const g0 = f.goal[0], g1 = f.goal[1], g2 = f.goal[2];
            f.goal[0] -= dx * kk; f.goal[2] -= dz * kk;
            f.goal[1] -= dy * kk;
            f.D[0] = f.goal[0]; f.D[1] = f.goal[1]; f.D[2] = f.goal[2];
            const pb = f.pole, pl = f.poleLift;
            const pole = pl > 0 ? [pb[0] * (1 - 0.6 * pl), pb[1] * (1 - pl) + 1.0 * pl, pb[2] * (1 - 0.4 * pl) - 0.06 * pl] : pb;
            this._solveArmSeated(P, side, { T: [f.D[0], f.D[1], f.D[2]], dir: f.dir, roll: f.roll, pole });
            moved = true;
          }
        }
        if (!moved) break;
        this.rig.apply(P, 0, true, true); this._worldDirty = true;
        // the limited pose must still clear the table: emergency lift if the step limiter pushed a fingertip in
        for (let kk2 = 0; kk2 < 2; kk2++) {
          let bad = false;
          for (const side of ['L', 'R']) { const f = finals[side]; const cl = this._realClearance(side, false); f.clRealV = Math.min(f.clRealV == null ? 9 : f.clRealV, cl); if (cl < -FAIL_TOL) { const dl = Math.min(0.12, Math.max(0.008, 0.004 - cl)); f.lift += dl; f.goal[1] += dl; f.D[1] = f.goal[1]; bad = true; } }
          if (!bad) break;
          for (const side of ['L', 'R']) {
            const f = finals[side], pb = f.pole, pl = f.poleLift;
            const pole = pl > 0 ? [pb[0] * (1 - 0.6 * pl), pb[1] * (1 - pl) + 1.0 * pl, pb[2] * (1 - 0.4 * pl) - 0.06 * pl] : pb;
            this._solveArmSeated(P, side, { T: [f.D[0], f.D[1], f.D[2]], dir: f.dir, roll: f.roll, pole });
          }
          this.rig.apply(P, 0, true, true); this._worldDirty = true;
        }
      }
      for (const side of ['L', 'R']) { const m = this._measureArm(side); if (m) this._wPrev[side] = [m.W[0], m.W[1], m.W[2]]; }
    }
    // record what is actually visible for the next interrupt + explicit failure when still penetrating
    if (!this._light) {
      this._armSnap = { L: {}, R: {} };
      for (const side of ['L', 'R']) {
        const s = this.ik.sides && this.ik.sides[side]; if (s) { const ns = this._armSnap[side]; if (s.ua && s.ua.bone) ns.ua = s.ua.bone.quaternion.toArray(); if (s.fa && s.fa.bone) ns.fa = s.fa.bone.quaternion.toArray(); if (s.hd && s.hd.bone) ns.hd = s.hd.bone.quaternion.toArray(); }
      }
    }
    if (!this._light) for (const side of ['L', 'R']) {
      const f = finals[side], m = this._measureArm(side); if (!m) continue;
      const clReal = f.clRealV != null ? f.clRealV : 0.05;   // verification skipped (capsules were clear) -> analytic sentinel
      if (!this._wPrev) this._wPrev = { L: null, R: null }; this._wPrev[side] = [m.W[0], m.W[1], m.W[2]];
      const clCaps = this._actualArmClearance(side, m);
      this._clr[side] = Math.min(clReal, clCaps);
      const wT = [m.W[0], m.W[1], m.W[2] - this._bodyOff];
      let mdir = f.dir;
      if (m.F2) { const dx = m.F2[0] - m.W[0], dy = m.F2[1] - m.W[1], dz = m.F2[2] - m.W[2]; const l = Math.hypot(dx, dy, dz); if (l > 1e-4) mdir = [dx / l, dy / l, dz / l]; }
      this._vis[side] = { T: wT, dir: mdir, roll: f.roll, pole: f.pole };
      this._shownReq[side] = { T: [wT[0], wT[1], wT[2]], dir: mdir, roll: f.roll, pole: f.pole };

      if (clReal < -FAIL_TOL) {
        this.failCount++;
        const info = { gesture: this.g ? this.g.name : (wOut > 0 ? 'out' : 'rest'), side, cl: +clReal.toFixed(4), clCaps: +clCaps.toFixed(4), t: +this.time.toFixed(2), seat: this.av.seatIndex };
        this.lastFail = info;
        if (this.failures.length < 12) this.failures.push(info);
        this._warn('collision-fail', new Error(JSON.stringify(info)));
      }
    }
    if (!this._light) { this._liftPrev = { L: finals.L.lift, R: finals.R.lift }; this._polePrev = { L: finals.L.poleLift, R: finals.R.poleLift }; }
    if (this.debugLog) { const bi=(n)=>{const i=BI[n]; return i==null?null:[+P.b[i*4].toFixed(4),+P.b[i*4+1].toFixed(4),+P.b[i*4+2].toFixed(4)];}; this._dbgSpine = { sp: bi('Bip01 Spine'), sp1: bi('Bip01 Spine1'), sp2: bi('Bip01 Spine2'), nk: bi('Bip01 Neck'), pbSp: this.PBg ? [+this.PBg.b[BI['Bip01 Spine']*4].toFixed(4), +this.PBg.b[BI['Bip01 Spine1']*4].toFixed(4), +this.PBg.b[BI['Bip01 Spine2']*4].toFixed(4)] : null, extra: [+extraLean.toFixed(3), +extraSlide.toFixed(3), +extraClavR.toFixed(3)] }; }
    // adaptive rest trim (r2g): on idle full frames close the loop on the REAL runtime gap (all hand vertices, any
    // leather/piping/cup top) so the resting hands settle 1-3 mm above the leather whatever the model's FK residual is
    if (idleArms && !this._light && this.rest && this.rest.sides) {
      for (const side of ['L', 'R']) {
        const gap = this._handLeatherGap(side);
        if (gap > 8 || !isFinite(gap)) continue;
        const dl = Math.max(-0.02, Math.min(0.02, gap - 0.0018));
        if (Math.abs(dl) > 0.0006) { this.rest.sides[side].T[1] -= dl; this.rest.sides[side].Ta[1] -= dl; }
      }
    }
    if (idleArms && !this._light) this._corrIdle = { L: { lift: finals.L.lift, poleLift: finals.L.poleLift }, R: { lift: finals.R.lift, poleLift: finals.R.poleLift } };
    // wrist-wrist / forearm separation metric (both arms actually applied)
    {
      const a = this._measureArm('L'), b = this._measureArm('R');
      if (a && b) {
        const wd = Math.hypot(a.W[0] - b.W[0], a.W[1] - b.W[1], a.W[2] - b.W[2]);
        this._minWW = Math.min(this._minWW, wd);
      }
    }
  }
  _dbgArm(side) { if (!this.debugLog) return null; const l = this._lastRes && this._lastRes[side]; return l ? { cl: l.cl, res: l.res, lift: l.lift, R: side === 'R' ? (this._itLog || []).filter((e) => e.side === 'R') : undefined, L: side === 'L' ? (this._itLog || []).filter((e) => e.side === 'L') : undefined } : null; }

  /** one-time rest calibration after the layout is installed: hands rest ON the pad, real vertices clear */
  calibrateRest() {
    if (!this.rest) return null;
    this._light = false; this._worldDirty = true; this._ensureProbes(); this._corrIdle = null; this._idleSkip = 0; this._idleFullN = 0; this._liftPrev = null; this._polePrev = null; this._armOfs = null; this._tgtPrev = null; this._postPrev = null; this._wPrev = null; this._acc = 0; this._deepBias = { L: -0.018, R: -0.018 }; this._torsoK = 1;
    const P = this.PB; clearPose(P);
    this.rig.addFix(P);
    this._applySway(P);
    const before = {};
    const solveBoth = () => {
      for (const side of ['L', 'R']) {
        const b = this.rest.sides[side];
        this._solveArmSeated(P, side, { T: this._toRoot(b.T), dir: b.dir, roll: b.roll, pole: b.pole });
      }
      this.rig.apply(P, 0, true, true); this._worldDirty = true;
    };
    solveBoth(); this._syncRoot();
    // rest push-back FIRST (bigger torsos): slide the sitter back along the facing axis until every torso/leg vertex
    // clears the TABLE; the hand targets are world-fixed (via the root frame), so the pad calibration below holds
    this._back = 0;
    for (let k = 0; k < 6; k++) {
      this._applySway(P); this.rig.apply(P, 0, true, true); this._worldDirty = true;
      let tp = this._torsoReal(); const tf = this._torsoFull(); if (tf < tp) tp = tf;
      this._torsoClr = tp;
      if (tp >= 0.003) break;
      this._back += Math.min(0.05, (0.003 - tp) + 0.002);
      if (this._back > 0.03) { this._back = 0.03; break; }
    }
    // first pass: measure the REAL skin gap to the leather (pad / piping / cup tops) for both hands + forearms
    solveBoth(); this._syncRoot();
    const padGap = (side) => {
      let g = 9; const n = this._seatN();
      for (const p of this._probes[side]) {
        if (p.kind === 'forearm') continue;      // only the palm/fingers rest on the leather; a forearm grazing a cup rim is not contact
        p.mesh.getVertexPosition(p.vi, _v3); _v3.applyMatrix4(p.mesh.matrixWorld);
        const top = tableTopAt(_v3.x, _v3.z, n); if (top == null || top < TABLE.feltY + 0.02) continue;
        const c = _v3.y - top; if (c < g) g = c;
      }
      // EVERY finger vertex too (the pinky tip was outside the convex probe subset and ended up in the stitch ring)
      const all = (this._probes.handAll && this._probes.handAll[side]) || [], meshes = this._probes.meshes;
      for (const p of all) {
        const m = meshes[p.mi]; if (!m) continue;
        m.getVertexPosition(p.vi, _v3); _v3.applyMatrix4(m.matrixWorld);
        const top = tableTopAt(_v3.x, _v3.z, n); if (top == null || top < TABLE.feltY + 0.02) continue;
        const c = _v3.y - top; if (c < g) g = c;
      }
      return g;
    };
    for (const side of ['L', 'R']) before[side] = this._realClearance(side);
    // shift rest targets so the lowest real hand skin (ALL hand+finger vertices) sits 2.8 mm above the leather
    for (const side of ['L', 'R']) {
      const gap = this._handLeatherGap(side); if (gap === 9) continue;
      const delta = Math.max(-0.08, Math.min(0.08, 0.0014 - gap));
      this.rest.sides[side].T[1] += delta;
      this.rest.sides[side].Ta[1] += delta;
    }
    // second pass: verify and lift any residual penetration (hand/forearm vs piping/cups/chair)
    solveBoth(); this._syncRoot();
    for (let k = 0; k < 5; k++) {
      let moved = false;
      for (const side of ['L', 'R']) {
        const cl = Math.min(this._realClearance(side), this._handLeatherGap(side));
        if (cl < 0.0006) { const dl = Math.min(0.03, 0.0012 - cl); this.rest.sides[side].T[1] += dl; this.rest.sides[side].Ta[1] += dl; moved = true; }
      }
      if (!moved) break;
      solveBoth(); this._syncRoot();
    }
    const after = { L: this._realClearance('L'), R: this._realClearance('R') };
    const padAfter = { L: this._handLeatherGap('L'), R: this._handLeatherGap('R') };
    this._vis = { L: null, R: null }; this.outT = 0; this._outReq = { L: null, R: null };
    { const mL = this._measureArm('L'), mR = this._measureArm('R'); this._wPrev = { L: mL ? [mL.W[0], mL.W[1], mL.W[2]] : null, R: mR ? [mR.W[0], mR.W[1], mR.W[2]] : null }; }
    return { before, after, padAfter, torso: this._torsoReal(), restY: this.rest.restY, back: this._back };
  }

  update(dt) {
    // one solver step per frame; dt clamped to [1/60, 1/30] s (all rate limits are dt-scaled)
    dt = +dt || 0; if (!(dt > 0)) return;
    this._step(Math.max(1 / 60, Math.min(1 / 30, dt)));
  }
  _step(dt) {
    const _t0 = performance.now(); this._ms = { ik: 0, apply: 0, meas: 0, probe: 0, full: 0 };
    this.time += dt; this.ctx.time = this.time; this._dt = dt;
    const P = this.P; clearPose(P);
    const standing = !!(this.av && this.av.standing);
    for (let i = 0; i < this.layers.length; i++) { try { this.layers[i](dt, P, this.ctx); } catch (e) { this._warn('layer ' + i, e); } }
    let wCur = 0;
    if (this.g) {
      const g = this.g; g.t += dt; if (g.freeze != null) g.t = g.freeze;
      clearPose(this.PA); this._eval(g, this.PA);
      let fin = Math.min(1, g.t / this._fadeIn);
      const hold = g.def.holdEnd ? g.dur + 0.75 : g.dur;          // holdEnd tracks stay in their end pose for a grace period
      let fout = Math.min(1, Math.max(0, (hold - g.t) / (this._foutDur || 0.16)));
      if (g.freeze != null) { fin = 1; fout = 1; }
      this._lastW = fin * fout; wCur = this._lastW;
      scaleAddPose(P, this.PA, wCur);
      if (g.def.cues && !this.muted && this.onCue && g.freeze == null) {
        const tm = g.t - dt;
        for (const c of g.def.cues) if (tm < c.t && g.t >= c.t) { this.lastCue = c.t; try { this.onCue(c.s, c); } catch (e) { this._warn('cue ' + c.s, e); } }
      }
      if (g.freeze == null && g.t >= hold) { if (g.def.holdEnd) g.t = hold; else { this.lastCompleted = g.name; this.g = null; } }
    } else this._lastW = 0;
    if (this.outT > 0) {
      this.outT -= dt;
      if (this.out) scaleAddPose(P, this.out, Math.max(0, this.outT / this.outDur));
    }
    // root sway limits are applied BEFORE the arm solve so the solver's collider verification and the visible pose
    // agree exactly (a post-solve clamp used to shift the body up to 5 cm after verification)
    P.r[0] = Math.max(-0.035, Math.min(0.035, P.r[0] || 0));
    P.r[1] = Math.max(-0.02, Math.min(0.012, P.r[1] || 0));
    P.r[2] = Math.max(-0.03, Math.min(0.09, P.r[2] || 0));
    if (!standing) {
      if (this.rest) { const _ta = performance.now(); this._baseLayer(P, dt); this.rig.addFix(P); this._msLayers = performance.now() - _ta; const _tb = performance.now(); this._solveArms(P); this._msSolve = performance.now() - _tb; }
    } else if (this.g && this._lastQ.length && this._lastW > 0.02) {
      this._solveQ(P, this._lastQ);
    }
    // head / neck offsets (expressions, legacy tracks)
    const hb = this.rig.byName['Bip01 Head'], nb = this.rig.byName['Bip01 Neck'];
    if (this.head && (this.head[0] || this.head[1] || this.head[2])) {
      if (hb) { const i = hb.index * 4; P.b[i] += this.head[0]; P.b[i + 1] += this.head[1]; P.b[i + 2] += this.head[2]; }
      if (nb) { const i = nb.index * 4; P.b[i] += this.head[0] * 0.4; P.b[i + 1] += this.head[1] * 0.4; P.b[i + 2] += this.head[2] * 0.4; }
    }
    if (!this._armApplied) this.rig.apply(P, dt, !standing && !!this.rest, !standing && !!this.rest);
    this._armApplied = false;
  }
  /** root sway from the final pose: [dx,dy,dz,rx,ry,rz] deltas on the avatar's sway group */
  rootOut() { return this.P.r; }
}

import * as THREE from '../../../vendor/three/three.module.js';
const _v3 = new THREE.Vector3(), _v3b = new THREE.Vector3(), _v3c = new THREE.Vector3();
