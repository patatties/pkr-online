// PKR 2027 — additive gesture engine (layered on top of the Idle mixer result, interruptible, no queue).
// Bones: base-tracked additive character-space rotations (see rigspace.js). Morphs: base-tracked add on SeatAvatar's values.
// Layers: extra pose producers (standing base + shop autopilot) evaluated before the active gesture.
// Interrupts keep the DISPLAYED pose (fade weights included) and crossfade with complementary weights (out: 1−k, new: k),
// so there is never a jump; pending clap cues are dropped on interrupt.
import { RigSpace, makePose, clearPose, copyPose, scaleAddPose } from './rigspace.js';
import { TRACKS } from './tracks.js';
import { IK } from './ik.js';

export class GestureEngine {
  constructor(avatar, ikMap) {
    this.av = avatar; this.rig = new RigSpace(avatar.actor);
    this.ik = new IK(this.rig, ikMap || null);
    this.ctx = { yaw: 0, pitch: 0.1, chipYaw: 0, betYaw: 0, pickT: null, pushT: null, dur: 1, model: avatar.modelId, time: 0,
      ik: (P, side, T, pole, dir, roll) => { this._ikQ.push([side, T, pole, dir, roll]); }, restW: (side) => this.ik.rest(side) };
    this._ikQ = []; this._lastQ = [];
    this.g = null;                       // active gesture
    this.out = null; this.outT = 0; this.outDur = 0.16;   // displayed-pose snapshot of an interrupted gesture
    this._fadeIn = 0.10;
    this.P = makePose(); this.PA = makePose();
    this.layers = [];
    this.onCue = null; this.muted = false;
    this.head = [0, 0, 0];               // legacy head offsets (radians) added to Head / Neck
    this.time = 0; this.lastCue = -1; this._warned = null;
  }
  _warn(tag, e) { if (!this._warned) this._warned = new Set(); if (this._warned.has(tag)) return; this._warned.add(tag); try { console.warn('[world anim] ' + tag + ':', e && e.message ? e.message : e); } catch (_) {} }
  addLayer(fn) { this.layers.push(fn); return () => { const i = this.layers.indexOf(fn); if (i >= 0) this.layers.splice(i, 1); }; }
  setCtx(patch) { Object.assign(this.ctx, patch); }
  /** start a gesture; a running gesture is interrupted and crossfades out from its DISPLAYED pose (never queued) */
  play(name, opts = {}) {
    const def = TRACKS[name]; if (!def) return 0;
    if (this.g) this._snapshotOut(); else if (this.outT < 0.02) this._fadeIn = 0.10; else this._fadeIn = this.outDur;
    this.g = { name, def, t: opts.from || 0, dur: opts.dur || def.dur, opts, freeze: opts.freeze != null ? +opts.freeze : null };
    this.ctx.dur = this.g.dur;
    if (opts.yaw != null) this.ctx.yaw = opts.yaw;
    if (opts.pitch != null) this.ctx.pitch = opts.pitch;
    if (opts.chipYaw != null) this.ctx.chipYaw = opts.chipYaw;
    if (opts.betYaw != null) this.ctx.betYaw = opts.betYaw;
    if (opts.pickT !== undefined) this.ctx.pickT = opts.pickT;
    if (opts.pushT !== undefined) this.ctx.pushT = opts.pushT;
    return Math.round(this.g.dur * 1000);
  }
  _solveQ(P, Q) {
    if (this.ik.sides === null) this.ik.rest('R');
    // the IK is the ABSOLUTE pose of its arm bones: drop any stacked rotation on them first (base layers, the out snapshot)
    for (let k = 0; k < Q.length; k++) {
      const s = this.ik.sides && this.ik.sides[Q[k][0]]; if (!s) continue;
      for (const b of [s.ua, s.fa, s.hd]) { if (!b) continue; const o = b.index * 4; P.q[o] = P.q[o + 1] = P.q[o + 2] = P.q[o + 3] = 0; }
      for (const b of [s.ua, s.fa, s.hd]) { if (!b) continue; const o = b.index * 4; P.b[o] = P.b[o + 1] = P.b[o + 2] = P.b[o + 3] = 0; }
    }
    for (let k = 0; k < Q.length; k++) { const q = Q[k]; try { this.ik.solve(P, q[0], q[1], q[2], q[3], q[4]); } catch (e) { this._warn('ik', e); } }
  }
  _eval(g, P) { this._ikQ.length = 0; try { g.def.pose(g.t, this.ctx, P); } catch (e) { this._warn('track ' + g.name, e); } this._lastQ = this._ikQ.slice(); this._solveQ(P, this._lastQ); }
  /** snapshot the pose the viewer currently SEES (opts.raw keeps raw evaluation, used by dev diagnostics) */
  _snapshotOut() {
    const g = this.g; if (!g) return;
    clearPose(this.PA); this._eval(g, this.PA);
    const fin = g.freeze != null ? 1 : Math.min(1, g.t / this._fadeIn);
    const hold = g.def.holdEnd ? g.dur + 0.75 : g.dur;
    const fout = g.freeze != null ? 1 : Math.min(1, Math.max(0, (hold - g.t) / 0.16));
    copyPose(this.out || (this.out = makePose()), this.PA);
    const w = fin * fout;
    if (w !== 1) { const o = this.out; o.b.forEach((v, i) => { o.b[i] = v * w; }); o.m.forEach((v, i) => { o.m[i] = v * w; }); o.r.forEach((v, i) => { o.r[i] = v * w; }); for (let i = 0; i < o.q.length; i++) { const id = (i & 3) === 3 ? 1 : 0; o.q[i] = id + (o.q[i] - id) * w; } }
    this.outT = this.outDur; this._fadeIn = this.outDur;
  }
  /** interrupt the running gesture: it fades out from the displayed pose, pending cues are dropped */
  interrupt() { if (this.g) { this._snapshotOut(); this.g = null; } }
  stop(hard = false) { this.g = null; if (hard) { this.outT = 0; this._fadeIn = 0.10; } }
  get active() { return this.g ? this.g.name : null; }
  get progress() { return this.g ? Math.min(1, this.g.t / this.g.dur) : 0; }

  update(dt) {
    this.time += dt; this.ctx.time = this.time;
    const P = this.P; clearPose(P);
    for (let i = 0; i < this.layers.length; i++) { try { this.layers[i](dt, P, this.ctx); } catch (e) { this._warn('layer ' + i, e); } }
    if (this.g) {
      const g = this.g; g.t += dt; if (g.freeze != null) g.t = g.freeze;
      clearPose(this.PA); this._eval(g, this.PA);
      let fin = Math.min(1, g.t / this._fadeIn);
      const hold = g.def.holdEnd ? g.dur + 0.75 : g.dur;          // holdEnd tracks stay in their end pose for a grace period
      let fout = Math.min(1, Math.max(0, (hold - g.t) / 0.16));
      if (g.freeze != null) { fin = 1; fout = 1; }
      this._lastW = fin * fout;
      scaleAddPose(P, this.PA, fin * fout);
      if (g.def.cues && !this.muted && this.onCue && g.freeze == null) {
        const tm = g.t - dt;
        for (const c of g.def.cues) if (tm < c.t && g.t >= c.t) { this.lastCue = c.t; try { this.onCue(c.s, c); } catch (e) { this._warn('cue ' + c.s, e); } }
      }
      if (g.freeze == null && g.t >= hold) { if (g.def.holdEnd) g.t = hold; else this.g = null; }
    }
    if (this.outT > 0) {
      this.outT -= dt;
      if (this.out) scaleAddPose(P, this.out, Math.max(0, this.outT / this.outDur));
    }
    const hb = this.rig.byName['Bip01 Head'], nb = this.rig.byName['Bip01 Neck'];
    if (this.head && (this.head[0] || this.head[1] || this.head[2])) {
      if (hb) { const i = hb.index * 4; P.b[i] += this.head[0]; P.b[i + 1] += this.head[1]; P.b[i + 2] += this.head[2]; }
      if (nb) { const i = nb.index * 4; P.b[i] += this.head[0] * 0.4; P.b[i + 1] += this.head[1] * 0.4; P.b[i + 2] += this.head[2] * 0.4; }
    }
    // IK re-solve on the AGGREGATE pose (base layers + out snapshot + head offsets): torso compensation sees every spine channel (B8)
    if (this.g && this._lastQ.length && this._lastW > 0.02) this._solveQ(P, this._lastQ);
    this.rig.apply(P, dt);
  }
  /** root sway from the final pose: [dx,dy,dz,rx,ry,rz] deltas on the avatar's sway group */
  rootOut() { return this.P.r; }
}
