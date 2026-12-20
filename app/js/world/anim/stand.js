// PKR 2027 — standing base pose + living shop autopilot (wardrobe) for the seated Rocketbox rigs.
// The rigs ship with a seated Idle pose: the stand pose rotates thighs/calves upright, raises the pelvis
// (root dy) and lets the arms hang; everything else is layered on top (breath, weight shift, moves A–F, presentations).
import { setB, addM, addLR, fingers, BI } from './rigspace.js';

// calibration (radians / metres) — tuned with dev scene 'standprobe'
export const STAND = {
  dy: 0.346, thigh: -1.396, thighOut: 0.055, calf: 1.396, foot: 0.02,
  uaP: -0.22, uaO: -0.03, uaI: -0.17, faP: -1.34, faO: 0.36, faI: 0.0, faTw: 0.15, handP: -0.04, spine: [0, 0, 0],
};

const SAT = (t, a, b) => { const u = Math.max(0, Math.min(1, (t - a) / (b - a))); return u * u * (3 - 2 * u); };
const BUMP = (t, a, b) => { if (t <= a || t >= b) return 0; const u = (t - a) / (b - a); return Math.sin(Math.PI * u); };
const OUT = (s) => (s === 'R' ? 1 : -1), IN = (s) => (s === 'R' ? 1 : -1);

function armHang(P, side, k = 1, extra = null) {
  const s = OUT(side);
  setB(P, `Bip01 ${side} UpperArm`, (STAND.uaP + (extra ? extra[0] : 0)) * k, (STAND.uaI + (extra ? extra[1] : 0)) * IN(side) * k, (STAND.uaO + (extra ? extra[2] : 0)) * s * k, 0);
  setB(P, `Bip01 ${side} Forearm`, (STAND.faP + (extra ? extra[3] : 0)) * k, (STAND.faI + (extra ? extra[4] : 0)) * IN(side) * k, STAND.faO * s * k, STAND.faTw * IN(side) * k + (extra && extra[5] ? extra[5] : 0));
  setB(P, `Bip01 ${side} Hand`, STAND.handP * k, 0, 0, 0);
}

// king moves A–F and presentations: each fn(u, dur, S, P) adds offsets on top of the standing base
const MOVES = {
  // A — Attentive rest: weight on one leg, visible breath, seeking eye contact, hands hanging along the seams
  A(u, dur, S, P) {
    const b = Math.sin(u * Math.PI * 2) * 0.5 + 0.5;
    setB(P, 'Bip01 Spine1', -0.020 * b, 0, 0, 0); setB(P, 'Bip01 Spine2', -0.016 * b, 0.02 * Math.sin(u * 4.2), 0, 0);
    setB(P, 'Bip01 Neck', 0.01 * b, 0.05 * Math.sin(u * 3.1 + 0.4), 0, 0);
    setB(P, 'Bip01 Head', 0.02 * b + 0.02 * Math.sin(u * 5.1), 0.10 * Math.sin(u * 3.1 + 0.4), 0.03 * Math.sin(u * 2.2), 0);
  },
  // B — shift weight to the other leg (heel of the free foot lifts and settles on the new support)
  B(u, dur, S, P) {
    const a = S.shiftStart, b = S.shiftTarget;
    const e = SAT(u, 0.12, 0.82);
    S.shift = a + (b - a) * e;
    const lift = BUMP(u, 0.04, 0.46);
    const oldFree = a > 0.2 ? 'L' : a < -0.2 ? 'R' : (S.shift > 0 ? 'L' : 'R');
    setB(P, `Bip01 ${oldFree} Calf`, 0.14 * lift, 0, 0, 0); setB(P, `Bip01 ${oldFree} Foot`, 0.12 * lift, 0, 0, 0);
    setB(P, 'Bip01 Pelvis', 0, 0, 0.03 * Math.sin(Math.PI * u) * (b - a), 0);
    setB(P, 'Bip01 Spine1', 0, 0, -0.035 * Math.sin(Math.PI * u) * Math.sign(b - a), 0);
    setB(P, 'Bip01 Head', 0.02 * lift, 0.06 * lift * Math.sign(b - a), 0, 0);
  },
  // C — look around at a clothing rack, shoulder follows, pause, look back at the viewer with an eyebrow raise
  C(u, dur, S, P) {
    const side = S.cue || 1;                     // which rack (-1 right, +1 left)
    const look = SAT(u, 0.08, 0.30) * (1 - SAT(u, 0.62, 0.84));
    const back = SAT(u, 0.60, 0.84);
    const brow = BUMP(u, 0.78, 0.98);
    setB(P, 'Bip01 Spine2', 0, 0.20 * side * look, 0, 0); setB(P, 'Bip01 Spine1', 0, 0.10 * side * look, 0, 0);
    setB(P, 'Bip01 Neck', 0.02 * look, 0.22 * side * look, 0, 0);
    setB(P, 'Bip01 Head', 0.03 * look + 0.02 * back, 0.48 * side * look + 0.10 * Math.sin(u * 6.0) * look, 0.05 * side * look, 0);
    addLR(P, 'BrowOuterUp', 0.45 * brow); addM(P, 'BrowInnerUp', 0.25 * brow);
    addLR(P, 'MouthSmile', 0.18 * back);
  },
  // D — adjust clothing: look at the sleeve, straighten the cuff, release, check the result
  D(u, dur, S, P) {
    const look = SAT(u, 0.04, 0.24) * (1 - SAT(u, 0.80, 0.98));
    const reach = SAT(u, 0.12, 0.36) * (1 - SAT(u, 0.66, 0.86));
    const tug = Math.sin(u * 22) * BUMP(u, 0.42, 0.66);
    const check = BUMP(u, 0.72, 0.96);
    setB(P, 'Bip01 Spine2', -0.03 * look, 0.05 * look, 0, 0);
    setB(P, 'Bip01 Neck', -0.14 * look, 0.05 * look, 0, 0);
    setB(P, 'Bip01 Head', -0.34 * look + 0.02 * check, 0.16 * look - 0.05 * check, 0.10 * check, 0);
    // right hand across to the left cuff
    setB(P, 'Bip01 R UpperArm', 0.34 * reach, 0.62 * reach, 0.12 * reach, 0);
    setB(P, 'Bip01 R Forearm', 1.55 * reach - 0.06 * tug, 0.80 * reach, 0, 0.3 * reach);
    setB(P, 'Bip01 R Hand', -0.15 * reach + 0.10 * tug, 0.25 * reach, 0, 0.3 * reach);
    fingers(P, 'R', 0.30 * reach + 0.05, 0.12, 0.45 * reach);
    addLR(P, 'BrowDown', 0.15 * look); addM(P, 'MouthPressLeft', 0.15 * look); addM(P, 'MouthPressRight', 0.15 * look);
  },
  // E — at ease: hands loosely behind the back, chest up, wait; one arm lets go first when turning back
  E(u, dur, S, P) {
    const inE = SAT(u, 0.06, 0.30) * (1 - SAT(u, 0.78, 0.94));
    const relR = SAT(u, 0.70, 0.86), relL = SAT(u, 0.80, 0.96);
    const wR = inE * (1 - relR), wL = inE * (1 - relL);
    setB(P, 'Bip01 Spine1', 0.03 * inE * (1 - 0.5 * relR), 0, 0, 0); setB(P, 'Bip01 Spine2', 0.03 * inE, 0, 0, 0);
    setB(P, 'Bip01 Head', 0.04 * inE, 0.06 * Math.sin(u * 5.2) * inE, 0, 0);
    // arms go back and inward behind the waist
    for (const [side, w] of [['R', wR], ['L', wL]]) {
      setB(P, `Bip01 ${side} UpperArm`, -0.30 * w, 0.26 * IN(side) * w, 0.10 * OUT(side) * w, 0);
      setB(P, `Bip01 ${side} Forearm`, 0.62 * w, 0.55 * IN(side) * w, 0.10 * OUT(side) * w, 0.2 * w);
      setB(P, `Bip01 ${side} Hand`, 0.1 * w, 0.2 * IN(side) * w, 0, 0);
      fingers(P, side, 0.35 * w, 0.05, 0.3 * w);
    }
    addLR(P, 'MouthSmile', 0.15 * inE);
  },
  // F — "still choosing?": come a bit forward, eye contact, one open hand turns up invitingly, wait, smile, lower
  F(u, dur, S, P) {
    const fwd = SAT(u, 0.06, 0.26) * (1 - SAT(u, 0.80, 0.98));
    const hand = SAT(u, 0.16, 0.40) * (1 - SAT(u, 0.72, 0.92));
    const wait = BUMP(u, 0.40, 0.80);
    setB(P, 'Bip01 Spine', -0.05 * fwd, 0, 0, 0); setB(P, 'Bip01 Spine1', -0.05 * fwd, 0, 0, 0);
    setB(P, 'Bip01 Head', 0.05 * fwd + 0.02 * Math.sin(u * 8) * wait, 0.03 * Math.sin(u * 3.3) * fwd, 0.06 * wait, 0);
    setB(P, 'Bip01 R UpperArm', 0.24 * hand, 0.26 * hand, 0.24 * hand, 0); setB(P, 'Bip01 R Forearm', 0.46 * hand, 0.10 * hand, 0, 0.9 * hand);
    setB(P, 'Bip01 R Hand', -0.30 * hand, 0.10 * hand, 0, 0.25 * hand);
    fingers(P, 'R', 0.05, 0.45 * hand, 0.05);
    addLR(P, 'BrowOuterUp', 0.30 * fwd); addM(P, 'BrowInnerUp', 0.20 * fwd); addLR(P, 'MouthSmile', 0.35 * fwd + 0.15 * wait); addM(P, 'JawOpen', 0.06 * hand);
    S.fwd = fwd;   // avatar root gets a small forward shift
  },
  // ---- presentations (selection reactions) ----
  'P:hair'(u, dur, S, P) {             // calm shoulder-forward turn so side + light fall can be judged, glance back, resume
    const turn = SAT(u, 0.10, 0.42) * (1 - SAT(u, 0.70, 0.96));
    const glance = BUMP(u, 0.48, 0.70);
    S.pTurn = 0.42 * turn;               // whole-body pivot (applied on the sway ry by the controller)
    setB(P, 'Bip01 Spine2', 0.01 * turn, 0.12 * turn, 0, 0);
    setB(P, 'Bip01 Neck', 0.02 * turn, 0.14 * turn - 0.10 * glance, 0, 0);
    setB(P, 'Bip01 Head', 0.03 * turn, 0.26 * turn - 0.30 * glance, 0.05 * turn, 0);
    addLR(P, 'MouthSmile', 0.20 * turn);
  },
  'P:top'(u, dur, S, P) {              // gaze drops to the fabric, one hand smooths the lapel, chest turns 3/4, hand moves away
    const look = SAT(u, 0.04, 0.24) * (1 - SAT(u, 0.82, 0.98));
    const hand = SAT(u, 0.14, 0.34) * (1 - SAT(u, 0.66, 0.86));
    const stroke = SAT(u, 0.34, 0.62) * (1 - SAT(u, 0.62, 0.72));
    const turn = SAT(u, 0.30, 0.55) * (1 - SAT(u, 0.82, 0.98));
    S.pTurn = -0.30 * turn;
    setB(P, 'Bip01 Spine2', -0.03 * look, -0.10 * turn, 0, 0);
    setB(P, 'Bip01 Neck', -0.14 * look, 0.02 * turn, 0, 0);
    setB(P, 'Bip01 Head', -0.34 * look + 0.06 * stroke, 0.08 * look, 0.05 * turn, 0);
    // right hand to the lapel, strokes downward, then moves away
    const hy = 0.36 - 0.22 * stroke;
    setB(P, 'Bip01 R UpperArm', 0.22 * hand + 0.10 * stroke, 0.56 * hand, 0.14 * hand, 0);
    setB(P, 'Bip01 R Forearm', 1.45 * hand + 0.40 * hy, 0.92 * hand, 0, 0.35 * hand);
    setB(P, 'Bip01 R Hand', -0.2 * hand, 0.25 * hand, 0, 0.25 * hand);
    fingers(P, 'R', 0.22 * hand + 0.05, 0.15, 0.4 * hand);
    addLR(P, 'BrowDown', 0.12 * look); addLR(P, 'MouthSmile', 0.12 * hand);
  },
  'P:lower'(u, dur, S, P) {            // weight to the back leg, free foot a bit forward, toe out, look down, lift foot to step back
    const out = SAT(u, 0.06, 0.32) * (1 - SAT(u, 0.78, 0.96));
    const back = SAT(u, 0.60, 0.82) * (1 - SAT(u, 0.86, 1.0));
    const look = SAT(u, 0.10, 0.32) * (1 - SAT(u, 0.82, 0.98));
    const free = S.freeSide || (S.shift >= 0 ? 'L' : 'R');
    S.pShift = 0.6 * (S.supSign || (free === 'L' ? 1 : -1)) * out;   // weight onto the support leg, free leg stays the same
    setB(P, 'Bip01 Neck', -0.14 * look, 0, 0, 0);
    setB(P, 'Bip01 Head', -0.36 * look + 0.10 * back, 0.10 * look * (free === 'L' ? 1 : -1), 0, 0);
    setB(P, `Bip01 ${free} Thigh`, (0.26 * out - 0.20 * back), 0.10 * out * (free === 'L' ? -1 : 1), 0.08 * out, 0);
    setB(P, `Bip01 ${free} Calf`, 0.20 * out + 0.30 * back, 0, 0, 0);
    setB(P, `Bip01 ${free} Foot`, -0.12 * out + 0.16 * back, 0.20 * out * (free === 'L' ? -1 : 1), 0, 0);
    addLR(P, 'BrowDown', 0.12 * look);
  },
  'P:model'(u, dur, S, P) {           // a new character squares up: weight to the centre, chest up, brief look back at the viewer, settle
    const sq = SAT(u, 0.06, 0.34) * (1 - SAT(u, 0.74, 0.96));
    S.pShift = -1.5 * (S.shift || 0) * sq;
    setB(P, 'Bip01 Spine1', 0.035 * sq, 0, 0, 0); setB(P, 'Bip01 Spine2', 0.025 * sq, 0, 0, 0);
    setB(P, 'Bip01 Neck', 0.02 * sq, 0, 0, 0);
    setB(P, 'Bip01 Head', 0.035 * sq, 0.10 * Math.sin(u * 5.4) * sq, 0.04 * sq, 0);
    addLR(P, 'MouthSmile', 0.28 * sq); addLR(P, 'BrowOuterUp', 0.22 * sq); addM(P, 'JawOpen', 0.08 * sq);
  },
  'P:face'(u, dur, S, P) {             // glasses / headwear: turn the face to the light, keep it clear in frame, fingers away
    const turn = SAT(u, 0.08, 0.36) * (1 - SAT(u, 0.74, 0.96));
    const tilt = BUMP(u, 0.36, 0.72);
    S.pTurn = 0.34 * turn;
    setB(P, 'Bip01 Spine2', 0, 0.10 * turn, 0, 0); setB(P, 'Bip01 Neck', 0.02 * turn, 0.12 * turn, 0, 0);
    setB(P, 'Bip01 Head', 0.08 * turn + 0.05 * tilt, 0.28 * turn, -0.10 * turn + 0.06 * tilt, 0);
    addLR(P, 'MouthSmile', 0.20 * turn); addLR(P, 'BrowOuterUp', 0.20 * tilt);
  },
  'P:voice'(u, dur, S, P) {            // speak immediately: moving lips, lively face, stays standing
    const talk = SAT(u, 0.02, 0.10) * (1 - SAT(u, 0.86, 0.98));
    const syl = Math.abs(Math.sin(u * 34)) * (0.55 + 0.45 * Math.sin(u * 17 + 1));
    const nod = Math.sin(u * 9) * 0.03;
    setB(P, 'Bip01 Head', 0.04 * talk + nod * talk, 0.08 * Math.sin(u * 5) * talk, 0.05 * Math.sin(u * 7) * talk, 0);
    addM(P, 'JawOpen', (0.10 + 0.26 * syl) * talk);
    addLR(P, 'MouthSmile', 0.30 * talk + 0.10 * syl * talk);
    addLR(P, 'BrowOuterUp', 0.22 * talk * (0.5 + 0.5 * Math.sin(u * 11))); addLR(P, 'CheekSquint', 0.22 * talk);
    setB(P, 'Bip01 R UpperArm', 0.10 * talk, 0.12 * talk, 0.16 * talk, 0); setB(P, 'Bip01 R Forearm', 0.34 * talk, 0.05 * talk, 0, 0.6 * talk);
    fingers(P, 'R', 0.06, 0.40 * talk, 0.06);
  },
  'P:trick'(u, dur, S, P) {            // standing chip trick in the free hand (roll / flick / shuffle motion), hand raised into view
    const up = SAT(u, 0.06, 0.26) * (1 - SAT(u, 0.80, 0.96));
    const kind = S.detail || 'roll';
    setB(P, 'Bip01 Spine2', 0, 0.05 * up, 0, 0); setB(P, 'Bip01 Head', -0.10 * up, 0.16 * up, 0.06 * up, 0);
    setB(P, 'Bip01 R UpperArm', 0.34 * up, 0.42 * up, 0.22 * up, 0);
    setB(P, 'Bip01 R Forearm', 1.30 * up, 0.50 * up, 0, 0.5 * up);
    const w = kind === 'flick' ? Math.sin(u * 46) * 0.25 * up : kind === 'shuffle' ? Math.sin(u * 30) * 0.22 * up : Math.sin(u * 12) * 0.30 * up;
    setB(P, 'Bip01 R Hand', -0.2 * up + (kind === 'flick' ? -0.25 * Math.max(0, Math.sin(u * 46)) : 0), 0.2 * up + w * 0.6, w, 0.6 * w);
    fingers(P, 'R', kind === 'flick' ? 0.35 * up + 0.05 : 0.42 * up + 0.05, 0.15 * up, 0.30 * up);
    setB(P, 'Bip01 R Finger1', 0, 0, -0.7 * up * (0.5 + 0.5 * Math.sin(u * 24 + 1)), 0);
    setB(P, 'Bip01 R Finger0', 0, 0, (kind === 'flick' ? 0.5 * Math.max(0, Math.sin(u * 46)) : 0.2) * up, 0);
    addLR(P, 'MouthSmile', 0.20 * up);
  },
};

export class StandController {
  constructor(avatar, opts = {}) {
    this.av = avatar; this.t = 0; this.shift = 0; this.shiftTarget = 0; this.shiftStart = 0;
    this.move = null; this.present = null; this.pending = null; this.nextAt = 1.6 + Math.random() * 1.6;
    this.history = []; this.lastF = -999; this.waitSince = 0; this.cue = 1; this.deck = []; this.startT = 0; this.lastPresentT = 0;
    this.state = { shift: 0, shiftStart: 0, shiftTarget: 0, cue: 1, detail: '', pTurn: 0, pShift: 0, fwd: 0 };
    this.events = []; this.log = opts.log || null; this.rand = opts.rand || (() => Math.random());
    this.run = null;
  }
  _log(kind, extra) { const ev = { t: +this.t.toFixed(2), kind, ...(extra || {}) }; this.events.push(ev); if (this.events.length > 200) this.events.shift(); if (this.log) { try { this.log(`STAND ${kind} ${JSON.stringify(extra || {})}`); } catch (_) {} } }
  startMove(name, dur, cue) {
    const def = MOVES[name];
    this.state.cue = cue != null ? cue : (this.rand() < 0.5 ? -1 : 1);
    this.state.shiftStart = this.shift; this.state.shiftTarget = this.shift;
    if (name === 'B') this.state.shiftTarget = this.shift >= 0 ? -1 : 1;
    this.move = { name, t: 0, dur, def };
    this.history.push(name); if (this.history.length > 8) this.history.shift();
    if (name === 'F') this.lastF = this.t;
    this._log('move', { name, dur: +dur.toFixed(2), shift: this.shift.toFixed(2) });
  }
  /** quick click support: debounce 0.10 s, only the last selection presents */
  request(kind, detail) { this.pending = { kind, detail: detail || '', at: this.t }; }   // avatarEditor already debounces 100 ms; fire on the next frame
  _startPresent(kind, detail) {
    const key = 'P:' + kind; if (!MOVES[key]) return;
    this.lastPresentT = this.t;
    this.move = null;                              // a presentation interrupts the running wait move (no additive stacking)
    this.state.freeSide = this.shift >= 0 ? 'L' : 'R';   // chosen once per presentation: the free leg never swaps mid-move
    this.state.supSign = this.state.freeSide === 'L' ? 1 : -1;
    this.state.pTurn = 0;
    const dur = { hair: 2.5, top: 2.5, lower: 2.9, face: 2.2, voice: 1.9, trick: 2.6, model: 2.0 }[kind] || 2.2;
    this.state.detail = detail || ''; this.state.pTurn = 0; this.state.pShift = 0;
    this.present = { kind, name: key, t: 0, dur, def: MOVES[key] };
    this._log('present', { kind, detail: detail || '' });
  }
  layer(dt, P) {
    this.t += dt; const t = this.t, S = this.state;
    // --- scheduler ---
    if (this.pending && t >= this.pending.at) { const p = this.pending; this.pending = null; this.present = null; this._startPresent(p.kind, p.detail); if (!this.move) { /* presentation overlaps rest */ } }
    if (!this.move && !this.present && t >= this.nextAt) {
      // shuffled deck over A–F: every wait move shows up; F only after >= 14 s without a selection (total idle, not reset by moves)
      // and at most once per 60 s; the deck never gets stuck on a blocked F (it is dropped and re-added at the next refill).
      if (!this.deck || !this.deck.length) {
        const d = ['A', 'B', 'C', 'D', 'E', 'F', 'A', 'B'];
        for (let i = d.length - 1; i > 0; i--) { const j = Math.floor(this.rand() * (i + 1)); const x = d[i]; d[i] = d[j]; d[j] = x; }
        this.deck = d;
      }
      const last = this.history[this.history.length - 1], last2 = this.history[this.history.length - 2];
      const okF = (t - this.startT) >= 14 && (t - this.lastPresentT) >= 14 && (t - this.lastF) >= 60;
      let pick = null;
      for (let n = this.deck.length; n > 0; n--) {
        const c = this.deck.shift();
        if (c === last || c === last2 || (c === 'F' && !okF)) { this.deck.push(c); continue; }
        pick = c; break;
      }
      if (!pick) {
        const iF = this.deck.indexOf('F'); if (iF >= 0) this.deck.splice(iF, 1);
        pick = last === 'A' ? 'B' : 'A';
      }
      if (pick === 'D' && this.av && this.av.modelId === 'fp02') pick = 'C';   // bare arms: no cuff to straighten
      if ((pick === 'E' || pick === 'F') && (last === 'E' || last === 'F')) pick = 'A';
      const dur = { A: 6.5 + this.rand() * 3.2, B: 3.4 + this.rand() * 1.4, C: 4.4 + this.rand() * 2.2, D: 3.4 + this.rand() * 1.4, E: 5.6 + this.rand() * 3.0, F: 3.6 + this.rand() * 1.2 }[pick];
      this.startMove(pick, dur);
    }
    // --- advance active move / presentation ---
    let moving = null, presenting = null;
    if (this.move) {
      const m = this.move; m.t += dt; const u = Math.min(1, m.t / m.dur);
      moving = m; if (u >= 1) { this.move = null; this.nextAt = t + 1.4 + this.rand() * 1.8; if (m.name === 'B') { this.shift = S.shiftTarget; } this._log('moveEnd', { name: m.name }); this.waitSince = t; }
    }
    if (this.present) {
      const p = this.present; p.t += dt; const u = Math.min(1, p.t / p.dur);
      presenting = p; if (u >= 1) { this.present = null; if (!this.move) this.nextAt = Math.min(this.nextAt, t + 1.0 + this.rand() * 1.2); this._log('presentEnd', { kind: p.kind }); this.waitSince = t; }
    }
    // interpolated weight shift for move B BEFORE the base is solved (pelvis + legs use the same value → no jump at the end)
    if (this.move && this.move.name === 'B') {
      const m = this.move, u = Math.min(1, m.t / m.dur);
      this.shift = S.shiftStart + (S.shiftTarget - S.shiftStart) * SAT(u, 0.12, 0.82);
      S.shift = this.shift;
    }
    // --- standing base ---
    for (const s of ['L', 'R']) {
      const free = s === 'R' ? Math.max(0, -this.shift) : Math.max(0, this.shift);   // weight on the other leg → this one free
      const sup = (this.shift >= 0 ? 'R' : 'L') === s;                 // supporting leg
      const lockZ = sup ? (-0.066 * this.shift) : 0;                   // keeps the planted foot at the same world x while the pelvis shifts over it
      setB(P, `Bip01 ${s} Thigh`, STAND.thigh + 0.085 * free, 0, (STAND.thighOut + 0.05 * free) * OUT(s) + lockZ, 0);
      setB(P, `Bip01 ${s} Calf`, STAND.calf + 0.17 * free, 0, 0, 0);
      setB(P, `Bip01 ${s} Foot`, STAND.foot + 0.11 * free, 0, sup ? -lockZ : 0, 0);
      armHang(P, s, 1);
      fingers(P, s, 0.26, 0.0, 0.2);
    }
    // pelvis over the loaded foot + counter tilt, tiny breathing sway
    const sh = this.shift;
    const breath = Math.sin(t * 1.55) * 0.5 + 0.5;
    P.r[0] += -0.055 * sh;
    P.r[1] += STAND.dy + 0.0045 * breath;
    P.r[2] += 0.0;
    P.r[3] += 0.012 * breath;
    P.r[4] += 0.022 * sh;                         // pelvis turns slightly toward the loaded side
    P.r[5] += 0.045 * sh + 0.02 * sh * 0;         // hip drops on the free side
    setB(P, 'Bip01 Pelvis', 0.01 * breath, 0, 0.04 * sh, 0);
    setB(P, 'Bip01 Spine', -0.012 * breath, 0, -0.02 * sh, 0);
    setB(P, 'Bip01 Spine1', -0.018 * breath, 0, -0.035 * sh, 0);
    setB(P, 'Bip01 Spine2', -0.014 * breath, 0, 0.0, 0);
    setB(P, 'Bip01 Neck', 0.012 * breath, 0, 0.02 * sh, 0);
    setB(P, 'Bip01 Head', 0.02 * breath, 0.04 * Math.sin(t * 0.7) + 0.05 * sh, -0.03 * sh, 0);
    // breathing arms micro motion
    const armB = 0.008 * breath;
    for (const s of ['L', 'R']) { setB(P, `Bip01 ${s} UpperArm`, 0.01 * armB * 50 * 0 + 0.012 * breath, 0, 0.012 * breath * OUT(s), 0); setB(P, `Bip01 ${s} Forearm`, 0.018 * breath, 0, 0, 0); }
    // --- active move / presentation offsets ---
    S.shift = this.shift; S.pTurn = 0; S.pShift = 0; S.fwd = 0;
    if (moving) this._safe(moving.def, moving.t / moving.dur, moving.dur, S, P);
    if (presenting) this._safe(presenting.def, presenting.t / presenting.dur, presenting.dur, S, P);
    // presentation weight shift / turn applied to root
    if (presenting && S.pShift) this.shift = Math.max(-1, Math.min(1, this.shift + S.pShift * dt * 1.2));
    if (presenting && S.pTurn) {
      const th = S.pTurn, supR = (S.supSign || 1) > 0, fx = supR ? -0.115 : 0.115, fz = -0.03;
      const nx = fx * Math.cos(th) + fz * Math.sin(th), nz = -fx * Math.sin(th) + fz * Math.cos(th);
      P.r[4] += th; P.r[0] -= (nx - fx); P.r[2] -= (nz - fz);    // rotate about the planted support foot (no foot sliding)
    }
    if (moving && moving.name === 'F' && S.fwd) P.r[2] += 0.05 * S.fwd;
  }
  _safe(def, u, dur, S, P) { try { def(u, dur, S, P); } catch (_) {} }
}
