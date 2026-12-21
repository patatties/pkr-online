// PKR world — high-poly oval racetrack poker table, sculpted club chairs, name plates, dealer puck,
// dealer station and layout helpers. Static geometry of table + chairs is merged per material (Builder).
//
// CANONICAL TABLE / SEAT SPEC: every height, ring, cup, chair and felt item below comes from `TABLE` (exported)
// and `feltLayout(n)`. The visible geometry AND the avatar/chip colliders in anim/tablefit.js are generated from
// the same numbers, so what the player sees is exactly what the solver avoids.
import * as THREE from '../../vendor/three/three.module.js';
import {
  makeTex, feltTexture, drawPlate, drawPill, dealerButtonTexture, cardBackTexture, mkCanvas, contactShadowTexture, normalFromCanvas,
} from './textures.js';
import {
  MatStore, Builder, bevelBox, lathe, tube, ellipseBand, ellipseTube, ellipsePoints, ellipseShape, ellipseHole,
  instanced, TAU,
} from './env/kit.js';
import { addClubChair, addBottle, addGlass, pipingLoop } from './env/props.js';

export const TABLE = {
  feltY: 0.76,
  slabUnder: 0.730,       // underside of the felt + tabletop wood slab (lap/knees pass below)
  // ---- rail vertical profile (metres above floor) --------------------------------------------------------
  padTop: 0.822,          // leather top pad surface (hands rest here)
  padTopFat: 0.822,
  baseRailTop: 0.815,     // main padded rail band top (the rounded ramp around the pad)
  feltBeadTop: 0.782,     // inner leather bead at the felt edge
  railTop: 0.835,         // REAL top surface incl. gold piping + cup-holder rims (collider max)
  pipingOuterTop: 0.830,
  pipingInnerTop: 0.8285,
  rimBottom: 0.776,       // underside of the outer wooden trim ring (axis-aligned with the rim; lap/belly stays below)
  rimInnerBottom: 0.746,  // underside of the tabletop/rail inner band (lap fits underneath)
  apronBottom: 0.719,     // sliver apron lip bottom (lap/thighs/knees pass underneath even when the sitter leans in)
  apronTop: 0.733,
  aFelt: 1.64, bFelt: 0.79,
  aRail: 1.795, bRail: 0.945,          // slim 0.155 rail band: the sitter sits close enough to reach the outer felt
  // ring offsets (metres from the felt / rail ellipse; same numbers build the mesh and the collider)
  ring: {
    padIn: 0.040, padOut: 0.060,
    beadOff: 0.018, beadY: 0.768, beadR: 0.012,
    pipOutOff: [0.108, 0.104], pipOutY: 0.822, pipOutR: 0.008,
    pipInOff: 0.038, pipInY: 0.821, pipInR: 0.006,
    stitchIn: 0.033, stitchOut: 0.079, stitchY: 0.8225,
    trimIn: 0.045, trimOut: 0.005, trimY: 0.782, trimDepth: 0.030, trimBevel: 0.006,
    apronIn: 0.115, apronOut: 0.045, apronY: 0.726, apronDepth: 0.0008, apronBevel: 0.0065,
    cupOff: 0.077, cupAng: 0.24, cupR: 0.050, cupRimR: 0.049, cupRimTube: 0.006, cupY: 0.822, cupRimY: 0.827, cupTop: 0.833,
  },
  // ---- seat / chair spec (chair local frame: faces +z towards the table, origin on the floor at the seat anchor)
  seat: { e6: { a: 1.98, b: 1.18 }, e10: { a: 2.10, b: 1.26 } },   // pulled in: shoulder->felt edge reach for the shortest arm (fp02); e10 wide enough that 10 chairs do not overlap
  dealer: { x: 0, z: -1.54, chairScale: 0.86 },
  chair: {
    scale: 0.86, width: 0.58, seatTop: 0.497, seatCushionTop: 0.483,
    armX: 0.29, armY: 0.70, armR: 0.058, armZ0: -0.125, armZ1: 0.25,
    backZ: -0.25, backTop: 1.02, backHalfW: 0.27,
    legHeight: 0.42,
  },
  boardZ: -0.29,
  boardSpacing: 0.216,
  pot: { x: 0, z: 0.18 },
  // pot amount plaque: lies flat on the felt between the pot chips and the hero's hole cards.
  potLabelZ: 0.348, potLabelW: 0.50,
  heroCardZ: 0.60,
};

const ROOM_STYLE = {
  apartment: { rail: '#503423', railTop: '#61412c', wood: '#6b4527', woodD: '#4b2f1a', woodL: '#8b5e37', cushion: '#5b3c28', chairWood: '#6d4728', chairSeat: '#5c3d29', chairD: '#3a2518', pip: '#c9a46a' },
  lounge: { rail: '#1f2c38', railTop: '#283a4c', wood: '#1a232d', woodD: '#10171e', woodL: '#2b3c4e', cushion: '#2c3e50', chairWood: '#22303d', chairSeat: '#33485c', chairD: '#1b2938', pip: '#c9a24a' },
  casino: { rail: '#3d181b', railTop: '#4f2025', wood: '#3a1e16', woodD: '#24110c', woodL: '#5c2e1f', cushion: '#521c22', chairWood: '#44241a', chairSeat: '#611f26', chairD: '#34121a', pip: '#d6a94a' },
  // G21 tournament style: light cream padded rail, pale wood, sand/beige chairs, white piping (palette only;
  // every dimension still comes from the canonical TABLE spec so collision/IK are unchanged)
  tournament: { rail: '#d9c8a6', railTop: '#efe2c6', wood: '#c39a66', woodD: '#8f6a42', woodL: '#d6b283', cushion: '#e0cfab', chairWood: '#b78b55', chairSeat: '#dcc9a3', chairD: '#bfa77f', pip: '#e9e4d6' },
};

// ---------------------------------------------------------------- seats -----
export function seatEllipse(n) { return n > 6 ? TABLE.seat.e10 : TABLE.seat.e6; }

const SEAT_CFG = { 6: { phiMin: 52, h: 28 }, 10: { phiMin: 30, h: 24 } };
export function seatAngle(i, n) {
  if (i <= 0) return 0;
  const cfg = SEAT_CFG[n > 6 ? 10 : 6];
  const a = Math.ceil((n - 1) / 2), b = (n - 1) - a;        // seats on the left / right side
  const span = 180 - cfg.h - cfg.phiMin;
  let phi;
  if (i <= a) { const k = i - 1; phi = a > 1 ? cfg.phiMin + k * span / (a - 1) : 180 - cfg.h; }
  else { const k = i - a - 1; phi = b > 1 ? 180 + cfg.h + k * span / (b - 1) : 180 + cfg.h; }
  return -(phi * Math.PI) / 180;
}
export function seatPos(i, n) {
  const { a, b } = seatEllipse(n);
  const th = seatAngle(i, n);
  return { x: a * Math.sin(th), z: b * Math.cos(th), th };
}
// Nearest point on the felt ellipse to a world xz point (coarse-to-fine scan; cheap, deterministic).
function nearestFeltPoint(px, pz) {
  const { aFelt: a, bFelt: b } = TABLE;
  let best = null;
  for (let k = 0; k < 96; k++) { const ph = (k / 96) * Math.PI * 2; const x = a * Math.sin(ph), z = b * Math.cos(ph); const d = (x - px) * (x - px) + (z - pz) * (z - pz); if (!best || d < best.d) best = { d, ph }; }
  for (let it = 0; it < 3; it++) {
    const step = (Math.PI * 2 / 96) / Math.pow(3, it + 1);
    for (let k = -2; k <= 2; k++) { const ph = best.ph + k * step; const x = a * Math.sin(ph), z = b * Math.cos(ph); const d = (x - px) * (x - px) + (z - pz) * (z - pz); if (d < best.d) best = { d, ph }; }
  }
  return { x: a * Math.sin(best.ph), z: b * Math.cos(best.ph), ph: best.ph };
}
// The sitter faces the NEAREST point of the felt edge (the ellipse normal), not the table centre: on an oval the
// centre ray is off-normal at the corners, which mis-aligned the whole local frame (shoulders, chips, cards).
const _facingCache = new Map();
export function seatFacing(i, n) {
  const key = n * 64 + i;
  let v = _facingCache.get(key);
  if (v === undefined) {
    const p = seatPos(i, n);
    const q = nearestFeltPoint(p.x, p.z);
    v = Math.atan2(q.x - p.x, q.z - p.z);
    _facingCache.set(key, v);
  }
  return v;
}
// radial distances from the seat anchor to table edge features along the facing ray (local +z toward centre)
export function seatGeom(i, n) {
  const p = seatPos(i, n), r = Math.hypot(p.x, p.z) || 1e-6;
  const F = seatFacing(i, n), fx = Math.sin(F), fz = Math.cos(F);
  // distance from the anchor along the FACING ray to the table edge ellipses (quadratic ray-ellipse intersection)
  const t = (a, b) => {
    const A = (fx / a) ** 2 + (fz / b) ** 2, B = 2 * ((p.x * fx) / (a * a) + (p.z * fz) / (b * b)), C = (p.x / a) ** 2 + (p.z / b) ** 2 - 1;
    const disc = Math.max(0, B * B - 4 * A * C);
    return (-B - Math.sqrt(disc)) / (2 * A);
  };
  const T = TABLE;
  return {
    i, n, px: p.x, pz: p.z, r, th: seatAngle(i, n), facing: F,
    padOut: t(T.aRail - T.ring.padOut, T.bRail - T.ring.padOut),
    padIn: t(T.aFelt + T.ring.padIn, T.bFelt + T.ring.padIn),
    feltEdge: t(T.aFelt, T.bFelt), railOut: t(T.aRail, T.bRail),
    apronOut: t(T.aRail - T.ring.apronOut, T.bRail - T.ring.apronOut),
    apronIn: t(T.aRail - T.ring.apronIn, T.bRail - T.ring.apronIn),
  };
}
// Forward slide of the sitter in the chair: keeps the knees under the felt (open legroom below the slim rail),
// the thighs under the apron lip and the torso above the rail, while bringing the shoulder within arm's reach
// of the felt edge. Depends only on the seat's anchor-to-rail gap.
export function forwardFor(g) {
  // keep the WHOLE torso / hem / lap outside the rail's outer ellipse (+ room for lateral ellipse curvature): only
  // the arms reach over the rail, so no torso vertex can enter the rail solid even while leaning or breathing. The
  // chip stacks are placed near the felt edge in front of the sitter, so the shorter reach still covers them.
  // torso front sits ~0.152 m ahead of the root; keep 2 cm clear of the rail outer ellipse along the facing ray
  return clampNum(g.railOut - 0.195, 0.012, 0.30);
}
const clampNum = (v, a, b) => Math.max(a, Math.min(b, v));

// nearest point on the felt edge to seat i (pulled `inset` metres toward the table centre)
export function feltSpotFor(i, n, inset = 0.06) {
  const p = seatPos(i, n), th = seatAngle(i, n);
  let bx = 0, bz = 0, bd = 1e9;
  for (let k = -14; k <= 14; k++) {
    const ph = th + k * 0.045; const ex = TABLE.aFelt * Math.sin(ph), ez = TABLE.bFelt * Math.cos(ph);
    const d = Math.hypot(ex - p.x, ez - p.z);
    if (d < bd) { bd = d; bx = ex; bz = ez; }
  }
  const ux = (bx - p.x) / (bd || 1), uz = (bz - p.z) / (bd || 1);   // seat → edge = inward
  return { x: bx + ux * inset, z: bz + uz * inset, dist: bd - inset };
}

export function formatChips(n) {
  const v = Math.abs(Number(n) || 0);
  if (Math.abs(v - Math.round(v)) > 0.004) {
    return '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  return '$' + Math.round(v).toLocaleString('en-US');
}

// ---------------------------------------------------------- felt layout ------
// ONE joint placement allocator for every item on the felt: board, pot, plaque, static props, hole cards
// (NLHE 2 & PLO 4 for every seat), reserve/bet stacks and the dealer button in EVERY dealer position.
// It validates every pair and throws an explicit Error if no valid placement exists — never silently overlaps.
export const LAYOUT_STACK_R = 0.055;       // chip stack collision radius (jitter included)
export const LAYOUT_MARGIN = 0.022;        // required stack edge margin to the felt edge
const CHIP_R = 0.045, BUTTON_R = 0.052;
const CARD_HW = 0.086, CARD_HH = 0.120;    // card half extents (+ small margin)

export function insideEllipse(x, z, a, b) { return (x * x) / (a * a) + (z * z) / (b * b) <= 1; }
export function ellipseDist(x, z, a, b, N = 72) {         // signed: + inside, - outside
  let best = 1e18, bt = 0;
  for (let k = 0; k < N; k++) {
    const t = (k / N) * Math.PI * 2, ex = a * Math.sin(t), ez = b * Math.cos(t);
    const d = (ex - x) * (ex - x) + (ez - z) * (ez - z);
    if (d < best) { best = d; bt = t; }
  }
  let lo = bt - Math.PI / N, hi = bt + Math.PI / N;
  for (let it = 0; it < 16; it++) {
    const m1 = lo + (hi - lo) * 0.382, m2 = lo + (hi - lo) * 0.618;
    const ax = a * Math.sin(m1) - x, az = b * Math.cos(m1) - z, bx = a * Math.sin(m2) - x, bz = b * Math.cos(m2) - z;
    if (ax * ax + az * az < bx * bx + bz * bz) hi = m2; else lo = m1;
  }
  const tm = (lo + hi) / 2, dmin = Math.hypot(a * Math.sin(tm) - x, b * Math.cos(tm) - z);
  return insideEllipse(x, z, a, b) ? dmin : -dmin;
}
function cardCorners(c) {
  const cx = Math.cos(c.yaw), sx = Math.sin(c.yaw);
  const out = [];
  for (const [lx, lz] of [[-c.hw, -c.hh], [c.hw, -c.hh], [c.hw, c.hh], [-c.hw, c.hh]]) out.push({ x: c.x + lx * cx + lz * sx, z: c.z - lx * sx + lz * cx });
  return out;
}
function circleRectDepth(x, z, r, rc) {                    // > 0 when the circle overlaps the rotated rect
  const dx = x - rc.x, dz = z - rc.z, c = Math.cos(rc.yaw), s = Math.sin(rc.yaw);
  const lx = dx * c - dz * s, lz = dx * s + dz * c;
  const ox = Math.max(0, Math.abs(lx) - rc.hw), oz = Math.max(0, Math.abs(lz) - rc.hh);
  return r - Math.hypot(ox, oz);
}
function rectOverlap(a, b) {                               // SAT for two rotated rects
  const axes = (p) => [[Math.cos(p.yaw), -Math.sin(p.yaw)], [Math.sin(p.yaw), Math.cos(p.yaw)]];
  for (const poly of [a, b]) {
    for (const [nx, nz] of axes(poly)) {
      let amin = 1e9, amax = -1e9, bmin = 1e9, bmax = -1e9;
      for (const q of [a, b]) {
        const c = Math.cos(q.yaw), s = Math.sin(q.yaw);
        const ext = Math.abs(nx * (c * q.hw) + nz * (-s * q.hw)) + Math.abs(nx * (s * q.hh) + nz * (c * q.hh));
        const ctr = q.x * nx + q.z * nz;
        if (q === a) { amin = Math.min(amin, ctr - ext); amax = Math.max(amax, ctr + ext); }
        else { bmin = Math.min(bmin, ctr - ext); bmax = Math.max(bmax, ctr + ext); }
      }
      if (amax <= bmin || bmax <= amin) return false;
    }
  }
  return true;
}

export function heroCardsLayout(count) {
  const fan = count > 2 ? 0.105 : 0.15;
  const shift = count > 2 ? -0.15 : 0;
  const out = [];
  for (let k = 0; k < count; k++) {
    const off = k - (count - 1) / 2;
    out.push({ x: off * fan + shift, z: TABLE.heroCardZ - Math.abs(off) * 0.018, yaw: off * 0.09 });
  }
  return out;
}

export function feltStatics(n) {
  const S = TABLE;
  const rects = [{ name: 'plaque', x: S.pot.x, z: S.potLabelZ, hw: S.potLabelW / 2 + 0.004, hh: S.potLabelW * (100 / 360) / 2 + 0.004, yaw: 0 }];
  for (let k = 0; k < 5; k++) rects.push({ name: 'board' + k, x: (k - 2) * S.boardSpacing, z: S.boardZ, hw: CARD_HW + 0.003, hh: CARD_HH + 0.003, yaw: 0 });
  const circles = [{ name: 'pot', x: S.pot.x, z: S.pot.z, r: 0.162 }];
  return { rects, circles };
}

const _layoutCache = new Map();
const _LDBG = typeof process !== 'undefined' && process.env && process.env.PKR_LAYOUT_DBG;
const _ldbg = { free: 0, far: 0, reach: 0 };

function _computeLayout(n) {
  const S = TABLE;
  const stat = feltStatics(n);
  // ---- 1. hole cards: hero fixed, others on the felt edge band (try the outermost valid radius / spacing)
  const cards = {};
  for (const count of [2, 4]) {
    const hero = heroCardsLayout(count).map((c) => ({ ...c, hw: CARD_HW, hh: CARD_HH, seat: 0 }));
    for (const h of hero) {
      for (const p of cardCorners(h)) if (ellipseDist(p.x, p.z, S.aFelt, S.bFelt) < 0.006) throw new Error('layout: hero card outside felt (' + n + ' seats, ' + count + ' cards)');
      for (const rc of stat.rects) if (rectOverlap(h, rc)) throw new Error('layout: hero card overlaps ' + rc.name);
      for (const ci of stat.circles) if (circleRectDepth(ci.x, ci.z, ci.r, h) > 0) throw new Error('layout: hero card overlaps ' + ci.name);
    }
    let placed = null, whyFail = '';
    for (const spacing of (count > 2 ? [0.030, 0.026, 0.034] : [0.095])) {
      for (let kR = 0.86; kR >= 0.70 && !placed; kR -= 0.01) {
        const all = hero.slice(); let ok = true, why = '';
        const bySeat = [hero];
        for (let i = 1; i < n && ok; i++) {
          const th = seatAngle(i, n);
          const dirX = Math.sin(th), dirZ = Math.cos(th);
          const rPrime = Math.hypot(S.aFelt * Math.cos(th), S.bFelt * Math.sin(th)) || 1;
          const mine = [];
          // hole cards sit slightly to the player's LEFT of the seat ray (along the felt ellipse, so corner seats
          // stay inside the cloth), leaving the near-edge band on the right (right hand reach side) free for chips
          const CSHIFT = count > 2 ? 0.13 : 0.10;   // left bias: keeps the player's right near-edge band free for chip spots
          for (let k = 0; k < count; k++) {
            let c;
            {
              // compact tangential row (Omaha cards overlap like a small fan) so 9/10 seats fit without touching
              const off = k - (count - 1) / 2;
              const shf = CSHIFT + off * spacing;
              const thk = th - shf / rPrime;
              const dxk = Math.sin(thk), dzk = Math.cos(thk);
              c = { x: kR * S.aFelt * dxk, z: kR * S.bFelt * dzk, yaw: Math.atan2(dxk, dzk) + (count > 2 ? off * 0.02 : 0), hw: CARD_HW, hh: CARD_HH, seat: i, k };
            }
            for (const p of cardCorners(c)) if (ellipseDist(p.x, p.z, S.aFelt, S.bFelt) < 0.006) { ok = false; why = 'seat' + i + 'k' + k + ' felt edge'; break; }
            if (ok) for (const rc of stat.rects) if (rectOverlap(c, rc)) { ok = false; why = 'seat' + i + 'k' + k + ' ' + rc.name; break; }
            if (ok) for (const ci of stat.circles) if (circleRectDepth(ci.x, ci.z, ci.r, c) > 0) { ok = false; why = 'seat' + i + 'k' + k + ' ' + ci.name; break; }
            if (ok) for (const o of all) { if (o.seat === i) continue; if (rectOverlap(c, o)) { ok = false; why = 'seat' + i + 'k' + k + ' vs seat' + o.seat + 'k' + o.k; break; } }
            if (!ok) break;
            mine.push(c); all.push(c);
          }
          bySeat.push(mine);
        }
        if (ok) placed = { kR: +kR.toFixed(2), spacing, bySeat };
        else { if (!whyFail) whyFail = 'first@kR ' + kR.toFixed(2) + ' sp ' + spacing + ': ' + why; else whyFail = 'kR ' + kR.toFixed(2) + ' sp ' + spacing + ': ' + why; }
      }
      if (placed) break;
    }
    if (!placed) throw new Error('layout: no valid hole-card layout for ' + n + ' seats (' + count + ' cards): ' + whyFail);
    cards[count] = placed;
  }

  // ---- 2. reach-aware reserve + bet spots (avoid statics, ALL card layouts, previously placed spots)
  const spotObstacles = (extra) => {
    const rects = stat.rects.concat(cards[2].bySeat.flat(), cards[4].bySeat.flat());
    const circles = stat.circles.concat(extra);
    return { rects, circles };
  };
  // Right-shoulder estimate in world space (matches the measured rig: local x -0.19, y 1.052, z fwd + 0.01).
  // Reach is measured in 3D to the WRIST target above the stack (y 0.81 pick / 0.79 push), because both the
  // engine's IK and QA's reach check put the wrist there; fp02's arm reach is 0.493 m.
  const SHOULDER_Y = 1.052, REACH_3D = 0.445, LEAN_FWD = 0.15;   // engine reach-assist leans the shoulder forward ~0.10 m
  const shoulderOf = (i, lean = 0) => {
    const p = seatPos(i, n);
    const g = seatGeom(i, n), fwd = forwardFor(g);
    const dx = Math.sin(g.facing), dz = Math.cos(g.facing);   // facing the nearest felt edge
    const rx = -dz, rz = dx;                      // player's right
    return { x: p.x + dx * (fwd + 0.01 + lean) + rx * 0.19, y: SHOULDER_Y, z: p.z + dz * (fwd + 0.01 + lean) + rz * 0.19, rx, rz, dx, dz, p };
  };
  let _spotWhy = '';
  const spotOK = (x, z, obst, others) => {
    if (ellipseDist(x, z, S.aFelt, S.bFelt) - LAYOUT_STACK_R < LAYOUT_MARGIN + 0.001) { _spotWhy = 'edge'; return false; }
    for (const rc of obst.rects) if (circleRectDepth(x, z, LAYOUT_STACK_R, rc) > -0.001) { _spotWhy = 'rect:' + rc.name + (rc.seat != null ? 's' + rc.seat + 'k' + rc.k : ''); return false; }
    for (const ci of obst.circles) if (LAYOUT_STACK_R + ci.r - Math.hypot(x - ci.x, z - ci.z) > -0.001) { _spotWhy = 'circ:' + ci.name; return false; }
    for (const o of others) if (2 * LAYOUT_STACK_R + 0.004 - Math.hypot(x - o.x, z - o.z) > -0.001) { _spotWhy = 'spot'; return false; }
    _spotWhy = '';
    return true;
  };
  const reachDist = (i, x, z, y) => { const sh = shoulderOf(i); return Math.hypot(x - sh.x, z - sh.z, (y == null ? 0.81 : y) - sh.y); };
  const spots = { reserve: new Array(n), bet: new Array(n) };
  const placedSpots = [];
  const placeSpot = (i, kind) => {
    const sh0 = shoulderOf(i);
    const sh = shoulderOf(i, LEAN_FWD);
    const tgtY = kind === 'bet' ? 0.79 : 0.81;
    const g = seatGeom(i, n), fwd = forwardFor(g);
    const obst = spotObstacles([]);
    // candidate: wandering along the near felt edge around the seat's nearest edge point
    let best = null, bestPen = null;
    const edgeAngles = [];
    // nearest edge angle to the seat (bias toward the facing ray)
    for (let d = -0.50; d <= 0.5001; d += 0.025) {
      edgeAngles.push(g.th + d);
    }
    for (const ph of edgeAngles) {
      const bx = S.aFelt * Math.sin(ph), bz = S.bFelt * Math.cos(ph);
      let nx = -(bx / (S.aFelt * S.aFelt)), nz = -(bz / (S.bFelt * S.bFelt));
      const nl = Math.hypot(nx, nz) || 1; nx /= nl; nz /= nl;
      for (let ins = 0.075; ins <= 0.2601; ins += 0.01) {
        const x = +(bx + nx * ins).toFixed(4), z = +(bz + nz * ins).toFixed(4);
        if (!spotOK(x, z, obst, placedSpots)) { if (_LDBG) _ldbg.free++; continue; }
        if (Math.hypot(bx - sh.p.x, bz - sh.p.z) > 1.20) { if (_LDBG) _ldbg.far++; continue; }
        const dSh = Math.hypot(x - sh.x, z - sh.z, tgtY - sh.y);
        if (dSh > REACH_3D) { if (_LDBG) _ldbg.reach++; continue; }                   // 3D shoulder -> wrist-above-stack distance must be inside the shortest arm's reach
        const lat = (x - sh0.p.x) * (-sh0.rx) + (z - sh0.p.z) * (-sh0.rz);   // + = to player's left (awkward for the right hand)
        const cost = dSh + Math.abs(ph - g.th) * 0.03 + ins * 0.30 + Math.max(0, lat + 0.05) * 0.25 + (kind === 'reserve' ? 0.02 : 0);
        if (!best || cost < best.cost) best = { cost, x, z };
      }
    }
    if (!best) {
      // classify why: try near-edge candidates without the reach bound to report a clear placement failure
      for (const ph of edgeAngles) {
        const bx = S.aFelt * Math.sin(ph), bz = S.bFelt * Math.cos(ph);
        let nx = -(bx / (S.aFelt * S.aFelt)), nz = -(bz / (S.bFelt * S.bFelt));
        const nl = Math.hypot(nx, nz) || 1; nx /= nl; nz /= nl;
        for (let ins = 0.085; ins <= 0.3201; ins += 0.01) {
          const x = +(bx + nx * ins).toFixed(4), z = +(bz + nz * ins).toFixed(4);
          if (!spotOK(x, z, obst, placedSpots)) continue;
          const cost = Math.hypot(x - sh.x, z - sh.z, tgtY - sh.y);
          if (!bestPen || cost < bestPen.cost) bestPen = { cost, x, z, dSh: cost };
        }
      }
      if (bestPen && bestPen.dSh <= 0.50) { best = bestPen; }
      else {
        const why = {}; let mf = null;
        for (const ph of edgeAngles) {
          const bx = S.aFelt * Math.sin(ph), bz = S.bFelt * Math.cos(ph);
          let nx = -(bx / (S.aFelt * S.aFelt)), nz = -(bz / (S.bFelt * S.bFelt)); const nl = Math.hypot(nx, nz) || 1; nx /= nl; nz /= nl;
          for (let ins = 0.075; ins <= 0.2001; ins += 0.01) {
            const x = +(bx + nx * ins).toFixed(4), z = +(bz + nz * ins).toFixed(4);
            if (!spotOK(x, z, obst, placedSpots)) { const k = _spotWhy; why[k] = (why[k] || 0) + 1; continue; }
            const dd = Math.hypot(x - sh.x, z - sh.z, tgtY - sh.y);
            if (!mf || dd < mf.dd) mf = { dd: +dd.toFixed(3), x, z, ph: +ph.toFixed(3), ins: +ins.toFixed(2), lx: +((x - sh0.p.x) * sh0.rx + (z - sh0.p.z) * sh0.rz).toFixed(2), lz: +((x - sh0.p.x) * sh0.dx + (z - sh0.p.z) * sh0.dz).toFixed(2) };
          }
        }
        throw new Error('layout: no reachable ' + kind + ' spot for seat ' + i + '/' + n + ' (best reach ' + (bestPen ? bestPen.dSh.toFixed(3) : 'none') + ' minFree ' + JSON.stringify(mf) + ' sh ' + JSON.stringify([sh.x.toFixed(3), sh.y, sh.z.toFixed(3), tgtY, g.facing.toFixed(3), fwd.toFixed(3)]) + ' why ' + JSON.stringify(why) + ')');
      }
    }
    const out = { x: +best.x.toFixed(4), z: +best.z.toFixed(4) };
    spots[kind][i] = out; placedSpots.push(out);
    return out;
  };
  for (let i = 0; i < n; i++) placeSpot(i, 'bet');
  for (let i = 0; i < n; i++) placeSpot(i, 'reserve');

  // ---- 3. dealer button for every possible dealer seat (avoids every card, spot, prop, static)
  const buttons = [];
  const buttonRectOK = (x, z, obst, btns) => {
    if (ellipseDist(x, z, S.aFelt, S.bFelt) - BUTTON_R < 0.010) return false;
    for (const rc of obst.rects) if (circleRectDepth(x, z, BUTTON_R + 0.004, rc) > 0) return false;
    for (const ci of obst.circles) if (BUTTON_R + ci.r + 0.004 - Math.hypot(x - ci.x, z - ci.z) > 0) return false;
    for (const o of placedSpots) if (BUTTON_R + LAYOUT_STACK_R + 0.004 - Math.hypot(x - o.x, z - o.z) > 0) return false;
    for (const o of btns) if (2 * BUTTON_R + 0.004 - Math.hypot(x - o.x, z - o.z) > 0) return false;
    return true;
  };
  const obstB = spotObstacles([]);
  for (let d = 0; d < n; d++) {
    const th = seatAngle(d, n);
    let best = null;
    for (let dd = -0.55; dd <= 0.5501; dd += 0.02) {
      const ph = th + dd;
      const bx = S.aFelt * Math.sin(ph), bz = S.bFelt * Math.cos(ph);
      let nx = -(bx / (S.aFelt * S.aFelt)), nz = -(bz / (S.bFelt * S.bFelt));
      const nl = Math.hypot(nx, nz) || 1; nx /= nl; nz /= nl;
      for (let ins = 0.07; ins <= 0.4201; ins += 0.02) {
        const x = +(bx + nx * ins).toFixed(4), z = +(bz + nz * ins).toFixed(4);
        if (!buttonRectOK(x, z, obstB, buttons)) continue;
        // preferred: just in front of the seat's cards, to the dealer's right (-0.30 rad, near rail)
        const cost = Math.abs(dd + 0.30) * 0.5 + Math.abs(ins - 0.10) * 0.8;
        if (!best || cost < best.cost) best = { cost, x, z };
      }
    }
    if (!best) throw new Error('layout: no valid dealer-button spot for dealer seat ' + d + '/' + n);
    buttons.push({ x: best.x, z: best.z });
  }

  // ---- 4. static felt props (2 drinks + bottle): placed LAST, near their classic between-seat spots, clear of
  //         statics, BOTH hole-card layouts, all spots and all button positions (never under a card/stack)
  const props = [];
  {
    const allCards = cards[2].bySeat.flat().concat(cards[4].bySeat.flat());
    const bad = (x, z, r) => {
      if (ellipseDist(x, z, S.aFelt, S.bFelt) < r + 0.012) return true;
      for (const rc of stat.rects) if (circleRectDepth(x, z, r, rc) > -0.004) return true;
      for (const ci of stat.circles) if (r + ci.r - Math.hypot(x - ci.x, z - ci.z) > -0.004) return true;
      for (const rc of allCards) if (circleRectDepth(x, z, r, rc) > -0.004) return true;
      for (const o of placedSpots) if (r + LAYOUT_STACK_R - Math.hypot(x - o.x, z - o.z) > -0.004) return true;
      for (const o of buttons) if (r + BUTTON_R - Math.hypot(x - o.x, z - o.z) > -0.004) return true;
      for (const o of props) if (r + o.r - Math.hypot(x - o.x, z - o.z) > -0.004) return true;
      return false;
    };
    const pick = (name, prefAng, rrs, r) => {
      let best = null;
      const angDist = (a, b) => { let d = a - b; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return Math.abs(d); };
      for (let k = 0; k < 72; k++) {
        const ph = (k / 72) * Math.PI * 2 - Math.PI;
        for (let ri = 0; ri < rrs.length; ri++) {
          const rr = rrs[ri];
          const x = S.aFelt * rr * Math.sin(ph), z = S.bFelt * rr * Math.cos(ph);
          if (bad(x, z, r)) continue;
          const cost = angDist(ph, prefAng) * 0.55 + ri * 0.12;
          if (!best || cost < best.cost) best = { cost, x, z, ph, rr };
        }
      }
      if (!best) throw new Error('layout: no valid spot for ' + name + ' (' + n + ' seats)');
      props.push({ name, x: +best.x.toFixed(4), z: +best.z.toFixed(4), r });
    };
    const th1 = seatAngle(1, n), th2 = seatAngle(2, n);
    pick('drink+', th1 * 0.55, [0.93, 0.88, 0.82, 0.96, 0.76], 0.064);
    pick('drink-', -th1 * 0.55, [0.93, 0.88, 0.82, 0.96, 0.76], 0.064);
    pick('bottle', (th1 + th2) / 2, [0.86, 0.90, 0.82, 0.76, 0.93], 0.068);
  }

  // ---- 5. collect-bets landing slots around the pot (one per seat, almost radial so the flight path never crosses
  //         the pot cluster); flying bet stacks dissolve into the rebuilt pot without interpenetrating any stack
  const collect = [];
  {
    const allCards = cards[2].bySeat.flat().concat(cards[4].bySeat.flat());
    const blocked = (x, z) => {
      if (ellipseDist(x, z, S.aFelt, S.bFelt) - LAYOUT_STACK_R < LAYOUT_MARGIN) return true;
      for (const rc of stat.rects) if (circleRectDepth(x, z, LAYOUT_STACK_R, rc) > -0.002) return true;
      for (const ci of stat.circles) if (LAYOUT_STACK_R + ci.r - Math.hypot(x - ci.x, z - ci.z) > -0.002) return true;
      for (const rc of allCards) if (circleRectDepth(x, z, LAYOUT_STACK_R, rc) > -0.002) return true;
      for (const o of placedSpots) if (2 * LAYOUT_STACK_R + 0.004 - Math.hypot(x - o.x, z - o.z) > 0) return true;
      for (const o of buttons) if (LAYOUT_STACK_R + BUTTON_R + 0.004 - Math.hypot(x - o.x, z - o.z) > 0) return true;
      for (const o of props) if (LAYOUT_STACK_R + o.r + 0.004 - Math.hypot(x - o.x, z - o.z) > 0) return true;
      for (const o of collect) if (2 * LAYOUT_STACK_R + 0.004 - Math.hypot(x - o.x, z - o.z) > 0) return true;
      return false;
    };
    for (let i = 0; i < n; i++) {
      const th = seatAngle(i, n);
      let best = null;
      for (let dd = -1.0; dd <= 1.0001; dd += 0.04) for (let rr = 0.215; rr <= 0.5201; rr += 0.012) {
        const x = S.pot.x + rr * Math.sin(th + dd), z = S.pot.z + rr * Math.cos(th + dd);
        if (blocked(x, z)) continue;
        const cost = Math.abs(dd) * 0.5 + Math.abs(rr - 0.27) * 0.6 + (Math.abs(dd) > 0.18 ? 0.15 : 0);
        if (!best || cost < best.cost) best = { cost, x, z, dd, rr };
      }
      if (!best) throw new Error('layout: no collect-bets slot for seat ' + i + '/' + n);
      collect.push({ x: +best.x.toFixed(4), z: +best.z.toFixed(4), dd: best.dd, rr: best.rr });
    }
  }

  return { n, reserve: spots.reserve, bet: spots.bet, button: buttons, cards, statics: stat, props, collect, nodes: placedSpots.length };
}

/** Joint felt layout for n seats (cached). Throws on any unsolvable conflict. */
export function feltLayout(n) {
  if (!_layoutCache.has(n)) _layoutCache.set(n, _computeLayout(n));
  return _layoutCache.get(n);
}
export function reserveSpot(i, n) { const s = feltLayout(n).reserve[i]; return { x: s.x, z: s.z }; }
export function betSpot(i, n) { const s = feltLayout(n).bet[i]; return { x: s.x, z: s.z }; }
export function buttonSpot(d, n) { return feltLayout(n).button[d]; }
export function holeCardSpot(i, k, count, n) {
  const L = feltLayout(n).cards[count > 2 ? 4 : 2];
  const c = L.bySeat[i][k];
  return { x: +c.x.toFixed(4), z: +c.z.toFixed(4), yaw: c.yaw };
}

// ------------------------------------------------------------ club chair ----
// Faithful copy of env/props.addClubChair with the local rotation composed in CHAIR space (Ry(chair) * local), so
// the rolled arm cushions follow the chair's orientation (the shared builder's XYZ euler turned them to world Z).
// Geometry + collider both come from TABLE.chair.
const _cm = new THREE.Matrix4(), _pm = new THREE.Matrix4(), _pq = new THREE.Quaternion(), _pe = new THREE.Euler(), _pv = new THREE.Vector3(), _ps = new THREE.Vector3();
function addChairPart(b, geo, mat, chair, lx, ly, lz, rx = 0, ryL = 0, rz = 0, extra = {}) {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  _pe.set(rx, ryL, rz, 'YXZ'); _pq.setFromEuler(_pe);
  _pv.set(lx, ly, lz); _ps.set((extra.sx ?? 1) * chair.s, (extra.sy ?? 1) * chair.s, (extra.sz ?? 1) * chair.s);
  _pm.compose(_pv, _pq, _ps);
  _cm.compose(_pv.set(chair.x, 0, chair.z), _pq.setFromAxisAngle(new THREE.Vector3(0, 1, 0), chair.ry), _ps.set(chair.s, chair.s, chair.s));
  g.applyMatrix4(_cm.multiply(_pm));
  b.add(g, mat, { cast: extra.cast !== false, recv: extra.recv !== false });
}
export function addChair3D(b, M, chair) {
  const C = TABLE.chair, wide = 1.0;
  const P = (lx, ly, lz, mat, geo, rx = 0, ryL = 0, rz = 0, extra = {}) => addChairPart(b, geo, mat, chair, lx * wide, ly, lz, rx, ryL, rz, extra);
  const M_ = { wood: M.wood, leather: M.leather, leatherD: M.leatherD || M.leather, stitch: M.stitch, brass: M.brass, dark: M.dark || M.wood };
  const legProf = [[0.021, 0], [0.030, 0.02], [0.024, 0.06], [0.034, 0.13], [0.020, 0.20], [0.028, 0.26], [0.031, 0.30], [0.026, 0.33]];
  const legGeo = lathe(legProf, 14);
  const casterWheel = new THREE.CylinderGeometry(0.031, 0.031, 0.02, 16);
  const casterFork = new THREE.BoxGeometry(0.036, 0.03, 0.045);
  for (const [lx, lz] of [[-0.245, 0.225], [0.245, 0.225], [-0.245, -0.215], [0.245, -0.215]]) {
    P(lx, 0.075, lz, M_.wood, legGeo);
    P(lx, 0.086, lz, M_.brass, casterFork, 0, 0, 0, { sy: 0.8 });
    P(lx, 0.034, lz, M_.dark, casterWheel, 0, 0, Math.PI / 2);
    P(lx, 0.034, lz, M_.brass, new THREE.TorusGeometry(0.031, 0.006, 5, 16), 0, Math.PI / 2, 0);
    P(lx, 0.075, lz, M_.brass, new THREE.SphereGeometry(0.026, 10, 8), 0, 0, 0, { sy: 0.7 });
  }
  P(0, 0.345, 0, M_.wood, bevelBox(0.64, 0.07, 0.62, 0.05, 0.014, 3, 2));
  P(0, 0.315, 0, M_.wood, bevelBox(0.66, 0.026, 0.64, 0.05, 0.008, 3, 1));
  P(0, 0.3945, 0.012, M_.leather, bevelBox(0.56 * wide, 0.125, 0.55, 0.10, 0.032, 5, 3));
  P(0, 0.477, 0.012, M_.leather, bevelBox(0.44 * wide, 0.04, 0.43, 0.12, 0.02, 5, 2));
  P(0, 0, 0.012, M_.leatherD, pipingLoop(0.545 * wide, 0.535, 0.4615, 0.0075, 5, 40, 6));
  {
    const w = 0.515 * wide, d = 0.505, y = 0.4715, cnt = 30, power = 5;
    for (let i = 0; i < cnt; i++) {
      const a = (i / cnt) * TAU, c = Math.cos(a), sn2 = Math.sin(a);
      const px = Math.sign(c) * Math.pow(Math.abs(c), 2 / power) * w / 2, pz = Math.sign(sn2) * Math.pow(Math.abs(sn2), 2 / power) * d / 2;
      P(px, y, pz + 0.012, M_.stitch, new THREE.BoxGeometry(0.018, 0.0045, 0.006), 0, -a + Math.PI / 2, 0, { cast: false, recv: false });
    }
  }
  // reclined back (pivot 0.45 / -0.25, recline -0.115 rad) — composed in chair local space
  const tilt = -0.115, ct = Math.cos(tilt), st = Math.sin(tilt);
  const BP = (lx, up, lz, mat, geo, rx = 0, extra = {}) => P(lx, 0.45 + up * ct - lz * st, -0.25 + up * st + lz * ct, mat, geo, tilt + rx, 0, 0, extra);
  const stile = bevelBox(0.06, 0.66, 0.085, 0.024, 0.012, 3, 2);
  BP(-0.285, 0.345, 0, M_.wood, stile); BP(0.285, 0.345, 0, M_.wood, stile);
  BP(0, 0.725, 0.004, M_.wood, bevelBox(0.66 * wide, 0.085, 0.10, 0.04, 0.016, 4, 2));
  BP(0, 0.675, 0.012, M_.wood, bevelBox(0.5 * wide, 0.05, 0.085, 0.02, 0.01, 3, 1));
  BP(-0.285, 0.775, 0.004, M_.brass, new THREE.SphereGeometry(0.028, 12, 10));
  BP(0.285, 0.775, 0.004, M_.brass, new THREE.SphereGeometry(0.028, 12, 10));
  BP(0, 0.36, 0.035, M_.leather, bevelBox(0.52 * wide, 0.60, 0.11, 0.10, 0.03, 5, 3));
  for (const cx of [-0.16, 0, 0.16]) BP(cx * wide, 0.36, 0.078, M_.leather, new THREE.CapsuleGeometry(0.072, 0.42, 5, 12), 0, { sz: 0.62 });
  BP(0, 0.055, 0.062, M_.leatherD, bevelBox(0.46 * wide, 0.10, 0.06, 0.03, 0.012, 3, 1));
  for (const [bx, bu] of [[-0.08, 0.2], [0.08, 0.2], [-0.08, 0.53], [0.08, 0.53]]) BP(bx, bu, 0.112, M_.brass, new THREE.SphereGeometry(0.014, 8, 6), 0, { sx: 1, sy: 1, sz: 0.55 });
  for (let k = 0; k < 9; k++) BP(-0.26 + k * 0.065, 0.69, 0.055, M_.brass, new THREE.SphereGeometry(0.0105, 8, 6), 0, { sz: 0.6, cast: false });
  // rolled arms: capsule axis along the CHAIR's local z, so the cushion turns with the chair
  for (const sx of [-1, 1]) {
    const ax = sx * C.armX * wide;
    P(ax, C.armY, 0.055, M_.leatherD, new THREE.CapsuleGeometry(C.armR, 0.36, 5, 14), Math.PI / 2, 0, 0);
    P(ax, C.armY, 0.24, M_.leatherD, new THREE.SphereGeometry(0.04, 10, 8), 0, 0, 0, { sz: 0.5 });
    P(ax, 0.56, 0.235, M_.wood, bevelBox(0.07, 0.25, 0.085, 0.022, 0.012, 3, 2));
    P(ax, 0.505, -0.045, M_.leatherD, bevelBox(0.048, 0.15, 0.44, 0.02, 0.01, 3, 1));
    for (let k = 0; k < 3; k++) P(ax, 0.66 - k * 0.07, 0.272, M_.brass, new THREE.SphereGeometry(0.010, 8, 6), 0, 0, 0, { sz: 0.6, cast: false });
  }
  P(0, 0.37, -0.235, M_.wood, bevelBox(0.56, 0.06, 0.05, 0.02, 0.01, 2, 1));
}

export class Table3D {
  constructor({ roomId = 'lounge', seatCount = 6, quality = 'high', chips = null } = {}) {
    this.roomId = roomId; this.seatCount = seatCount; this.quality = quality; this.chips = chips;
    this.style = ROOM_STYLE[roomId] || ROOM_STYLE.lounge;
    this.group = new THREE.Group(); this.group.name = 'table';
    this.static = new THREE.Group(); this.group.add(this.static);
    this.fx = new THREE.Group(); this.group.add(this.fx);         // cards + chips live here
    this.ui = new THREE.Group(); this.group.add(this.ui);         // plate / label sprites
    this.plates = []; this.betLabels = []; this.statuses = [];
    this.active = -1; this.dealer = -1; this.positions = [];
    this._platesData = [];
    this.layout = feltLayout(seatCount);                          // validates every felt item up front (throws on conflicts)
    this.M = new MatStore();
    this._b = new Builder();
    this._mats();
    this._buildTable();
    this._buildDealerButton();
    this._buildActiveRing();
    this._buildChairs();
    this._finalizeStatic();
    for (let i = 0; i < seatCount; i++) this._buildPlate(i);
    this._buildBetLabels();
    this._buildPotLabel();
    this._buildHoverLabels();
  }

  _mats() {
    const S = this.style, M = this.M;
    this.mat = {
      rail: M.leather('t-rail', S.rail, { seed: 5, repeat: [2.4, 2.4], rough: 0.56, normal: 2.4 }),
      railTop: M.leather('t-railTop', S.railTop, { seed: 9, repeat: [2.4, 2.4], rough: 0.44, normal: 2.2 }),
      wood: M.wood('t-wood', S.wood, { seed: 13, repeat: [1.2, 1.2], rough: 0.4, normal: 1.2 }),
      woodD: M.wood('t-woodD', S.woodD, { seed: 17, repeat: [1.2, 1.2], rough: 0.46, normal: 1.2 }),
      woodL: M.wood('t-woodL', S.woodL, { seed: 19, repeat: [1.2, 1.2], rough: 0.4, normal: 1.2 }),
      pip: M.metal('t-pip', S.pip, { rough: 0.24, metal: 0.96 }),
      stitch: M.paint('t-stitch', '#efe3c8', { rough: 0.72 }),
      cupDark: M.paint('t-cup', '#0b0b0c', { rough: 0.42, metal: 0.3 }),
      dark: M.paint('t-dark', '#090c10', { rough: 0.5, metal: 0.3 }),
      glass: M.glass('t-glass', '#e2f1f5', 0.3),
      whisky: M.plain('t-whisky', '#b25f1c', { rough: 0.1, transparent: true, opacity: 0.86, depthWrite: false }),
      bottle: M.paint('t-bottle', '#1f4a2c', { rough: 0.08, metal: 0.05, transparent: true, opacity: 0.9, depthWrite: false }),
      label: M.paint('t-label', '#e8dcc0', { rough: 0.8 }),
      chairWood: M.wood('t-chairWood', S.chairWood, { seed: 23, repeat: [1.6, 1.6], rough: 0.46, normal: 1.2 }),
      chairSeat: M.leather('t-chairSeat', S.chairSeat, { seed: 33, repeat: [2.2, 2.2], rough: 0.5, normal: 2.2 }),
      chairD: M.leather('t-chairD', S.chairD, { seed: 37, repeat: [2.2, 2.2], rough: 0.48, normal: 2.2 }),
    };
  }

  _finalizeStatic() {
    const meshes = this._b.finalize(this.static);
    for (const m of meshes) if (m.material.transparent) m.renderOrder = 1;
  }

  // --------------------------------------------------------------- static ----
  _buildTable() {
    const T = TABLE, R = T.ring, b = this._b, mm = this.mat;

    // ---- felt cloth (exact same radius / height as before)
    const feltCanvas = feltTexture(this.roomId);
    const feltTex = makeTex(feltCanvas);
    feltTex.anisotropy = 16;
    const feltMat = new THREE.MeshStandardMaterial({ map: feltTex, roughness: 0.93, metalness: 0.0 });
    {
      const small = mkCanvas(512, 256); small.ctx.drawImage(feltCanvas, 0, 0, 512, 256);
      const nt = new THREE.CanvasTexture(normalFromCanvas(small.c, 1.1, false));
      nt.colorSpace = THREE.NoColorSpace; nt.wrapS = nt.wrapT = THREE.ClampToEdgeWrapping;
      feltMat.normalMap = nt; feltMat.normalScale = new THREE.Vector2(0.38, 0.38);
    }
    const feltGeo = new THREE.CircleGeometry(1, 112); feltGeo.rotateX(-Math.PI / 2);
    const felt = new THREE.Mesh(feltGeo, feltMat);
    felt.scale.set(T.aFelt, 1, T.bFelt); felt.position.y = T.feltY; felt.receiveShadow = true; this.static.add(felt);
    this.felt = felt;

    // ---- slim padded leather rail: wooden outer trim + main rounded rail + soft top pad + pipings + stitches.
    // Vertical profile matches TABLE (rimBottom 0.690 .. padTop 0.822 .. railTop incl. piping/cups 0.835) so the
    // underside leaves real legroom and the collider built from the same numbers is exact.
    // wooden outer trim ring under the rail  (y 0.758..0.814)
    b.add(ellipseBand(T.aRail - R.trimOut, T.bRail - R.trimOut, T.aRail - R.trimIn, T.bRail - R.trimIn, R.trimDepth, R.trimBevel, 3, 104), mm.wood, { y: R.trimY });
    // brass bead under the wooden trim
    b.add(ellipseTube(T.aRail - 0.026, T.bRail - 0.026, 0.769, 0.005, 120, 6), mm.pip, {});
    // main padded rail (y 0.746..0.815) — slim underside so laps/thighs pass underneath
    b.add(ellipseBand(T.aRail - 0.022, T.bRail - 0.022, T.aFelt + 0.005, T.bFelt + 0.005, 0.045, 0.012, 5, 104), mm.rail, { y: 0.758 });
    // soft top pad (y 0.770..0.822)
    b.add(ellipseBand(T.aRail - R.padOut, T.bRail - R.padOut, T.aFelt + R.padIn, T.bFelt + R.padIn, 0.016, 0.018, 4, 104), mm.railTop, { y: 0.788 });
    // inner leather bead where the felt meets the rail (top 0.782)
    b.add(ellipseTube(T.aFelt + R.beadOff, T.bFelt + R.beadOff, R.beadY, R.beadR, 112, 8), mm.chairD, {});
    // gold piping rings on the pad (tops 0.830 / 0.8285)
    b.add(ellipseTube(T.aRail - R.pipOutOff[0], T.bRail - R.pipOutOff[1], R.pipOutY, R.pipOutR, 130, 8), mm.pip, {});
    b.add(ellipseTube(T.aFelt + R.pipInOff, T.bFelt + R.pipInOff, R.pipInY, R.pipInR, 120, 6), mm.pip, {});
    // cream rolled-leather seam between pad and rail
    b.add(ellipseTube(T.aRail - 0.084, T.bRail - 0.084, 0.816, 0.005, 120, 5), mm.stitch, { cast: false });

    // saddle-stitch rows (instanced: 2 rows on top + 1 vertical row on the rail flank)
    {
      const topGeo = new THREE.BoxGeometry(0.0075, 0.0045, 0.034);
      const sideGeo = new THREE.BoxGeometry(0.006, 0.026, 0.0075);
      const rows = [
        { a: T.aFelt + R.stitchIn, b: T.bFelt + R.stitchIn, y: R.stitchY, n: 170 },
        { a: T.aRail - R.stitchOut, b: T.bRail - R.stitchOut, y: R.stitchY, n: 170 },
      ];
      let count = 0; for (const r of rows) count += r.n;
      const inst = new THREE.InstancedMesh(topGeo, mm.stitch, count);
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(1, 1, 1), pos = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
      let si = 0;
      for (const r of rows) for (let k = 0; k < r.n; k++) {
        const t = (k / r.n) * TAU;
        q.setFromAxisAngle(up, Math.atan2(r.a * Math.cos(t), -r.b * Math.sin(t)));
        pos.set(r.a * Math.sin(t), r.y, r.b * Math.cos(t));
        m4.compose(pos, q, sc); inst.setMatrixAt(si++, m4);
      }
      inst.instanceMatrix.needsUpdate = true; inst.castShadow = false; inst.receiveShadow = false; inst.name = 't-stitch-top';
      this.static.add(inst);
      // vertical flank stitches
      const nS = 190; const instS = new THREE.InstancedMesh(sideGeo, mm.stitch, nS);
      const ea = T.aRail - 0.011, eb = T.bRail - 0.011;
      for (let k = 0; k < nS; k++) {
        const t = (k / nS) * TAU;
        q.setFromAxisAngle(up, Math.atan2(ea * Math.cos(t), -eb * Math.sin(t)));
        pos.set(ea * Math.sin(t), 0.766, eb * Math.cos(t));
        m4.compose(pos, q, sc); instS.setMatrixAt(k, m4);
      }
      instS.instanceMatrix.needsUpdate = true; instS.castShadow = false; instS.receiveShadow = false; instS.name = 't-stitch-side';
      this.static.add(instS);
    }

    // ---- thin apron lip (y 0.704..0.733) with brass inlay; open legroom underneath (lap passes below when leaning in)
    b.add(ellipseBand(T.aRail - R.apronOut, T.bRail - R.apronOut, T.aRail - R.apronIn, T.bRail - R.apronIn, R.apronDepth, R.apronBevel, 2, 104), mm.woodD, { y: R.apronY });
    {
      const nP = 26, pa = T.aRail - 0.078, pb = T.bRail - 0.078;
      for (let k = 0; k < nP; k++) {
        const t = (k / nP) * TAU + 0.06;
        const x = pa * Math.sin(t), z = pb * Math.cos(t);
        const nx = Math.sin(t) / pa, nz = Math.cos(t) / pb, l = Math.hypot(nx, nz) || 1;
        const ry = Math.atan2(nx / l, nz / l);
        b.add(bevelBox(0.24, 0.028, 0.02, 0.014, 0.006, 2, 2), mm.woodL, { x: x + (nx / l) * 0.004, y: 0.709, z: z + (nz / l) * 0.004, ry });
      }
      b.add(ellipseTube(T.aRail - 0.078, T.bRail - 0.078, 0.692, 0.0055, 130, 6), mm.pip, {});
    }

    // ---- cup holders beside every seat (recess + brass rim + leather coaster) — heights from TABLE.ring.cup
    for (let i = 0; i < this.seatCount; i++) {
      const th = seatAngle(i, this.seatCount) + R.cupAng;
      const cx = (T.aRail - R.cupOff) * Math.sin(th), cz = (T.bRail - R.cupOff) * Math.cos(th);
      b.add(new THREE.CylinderGeometry(R.cupR, R.cupR - 0.006, 0.016, 20), mm.cupDark, { x: cx, y: R.cupY, z: cz, cast: false });
      b.add(new THREE.TorusGeometry(R.cupRimR, R.cupRimTube, 6, 24), mm.pip, { x: cx, y: R.cupRimY, z: cz, rx: Math.PI / 2, cast: false });
      b.add(new THREE.CylinderGeometry(R.cupR - 0.008, R.cupR - 0.008, 0.004, 20), mm.chairD, { x: cx, y: R.cupY + 0.006, z: cz, cast: false });
    }

    // ---- drinks & bottle on the felt (positions from the joint layout allocator)
    {
      const drink = (x, z, filled) => {
        addGlass(b, this.M, { kind: 'tumbler', x, y: T.feltY + 0.002, z, mat: mm.glass, liquidMat: filled ? mm.whisky : null });
      };
      const pr = (name) => this.layout.props.find((p) => p.name === name);
      const d1 = pr('drink+'), d2 = pr('drink-'), bt = pr('bottle');
      drink(d1.x, d1.z, 1);
      drink(d2.x, d2.z, 1);
      addBottle(b, this.M, { x: bt.x, y: T.feltY + 0.004, z: bt.z, h: 0.31, mat: mm.bottle, labelMat: mm.label, capMat: mm.pip });
    }

    // ---- pedestal: low plinth, turned & fluted column, under-table collar, brass trim, padded footrest ring
    b.add(lathe([[0.0, 0.0], [0.66, 0.0], [0.72, 0.012], [0.68, 0.04], [0.60, 0.058], [0.52, 0.064]], 44), mm.woodD, { y: 0.008, sz: 0.58 });
    b.add(ellipseBand(0.705, 0.410, 0.645, 0.368, 0.016, 0.006, 2, 64), mm.pip, { y: 0.056 });
    b.add(lathe([[0.40, 0.0], [0.43, 0.025], [0.36, 0.06], [0.28, 0.11], [0.255, 0.16], [0.29, 0.22], [0.36, 0.27], [0.46, 0.3], [0.52, 0.31]], 36), mm.wood, { y: 0.095 });
    for (let k = 0; k < 18; k++) {
      const a = (k / 18) * TAU;
      b.add(new THREE.CylinderGeometry(0.024, 0.024, 0.19, 8), mm.woodD, { x: Math.cos(a) * 0.278, y: 0.185, z: Math.sin(a) * 0.278 });
    }
    b.add(new THREE.TorusGeometry(0.30, 0.018, 8, 30), mm.pip, { x: 0, y: 0.118, z: 0, rx: Math.PI / 2 });
    b.add(new THREE.TorusGeometry(0.30, 0.016, 8, 30), mm.pip, { x: 0, y: 0.262, z: 0, rx: Math.PI / 2 });
    b.add(lathe([[0.0, 0.0], [0.90, 0.0], [0.86, 0.026], [0.60, 0.062], [0.46, 0.08]], 40), mm.woodD, { y: 0.252, sz: 0.56 });
    b.add(ellipseTube(0.78, 0.46, 0.135, 0.028, 84, 10), mm.railTop, {});
    b.add(ellipseTube(0.808, 0.478, 0.135, 0.010, 84, 6), mm.pip, {});
    b.add(ellipseTube(0.752, 0.442, 0.135, 0.010, 84, 6), mm.pip, {});
    for (const a of [0.7, Math.PI - 0.7, Math.PI + 0.7, -0.7]) {
      b.add(new THREE.BoxGeometry(0.42, 0.04, 0.045), mm.woodD, { x: Math.cos(a) * 0.42, y: 0.135, z: Math.sin(a) * 0.25, ry: -a + Math.PI / 2 });
    }
    // soft contact shadow under the table
    const blobMat = new THREE.MeshBasicMaterial({ map: makeTex(contactShadowTexture()), transparent: true, opacity: 0.55, depthWrite: false, color: '#000000' });
    b.add(new THREE.PlaneGeometry(1, 1), blobMat, { y: 0.019, rx: -Math.PI / 2, sx: 4.4, sy: 2.9, cast: false, recv: false });
  }

  _buildDealerButton() {
    const tex = dealerButtonTexture();
    const side = new THREE.MeshStandardMaterial({ color: '#f2efe4', roughness: 0.45 });
    const top = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.45 });
    const geo = new THREE.CylinderGeometry(BUTTON_R, BUTTON_R, 0.018, 32);
    const m = new THREE.Mesh(geo, [side, top, side]);
    m.castShadow = true; m.receiveShadow = true; m.visible = false;
    this.group.add(m);
    this.button = m;
  }

  _buildActiveRing() {
    const g = new THREE.TorusGeometry(0.15, 0.010, 8, 44); g.rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: '#ffd76a', roughness: 0.3, metalness: 0.4, emissive: '#ffb733', emissiveIntensity: 1.4 }));
    m.visible = false; m.position.y = TABLE.feltY + 0.004; this.group.add(m);
    this.activeRing = m;
  }

  _buildChairs() {
    const n = this.seatCount, b = this._b, mm = this.mat;
    const chairM = { wood: mm.chairWood, leather: mm.chairSeat, leatherD: mm.chairD, stitch: mm.stitch, brass: mm.pip, dark: mm.dark };
    const blobMat = new THREE.MeshBasicMaterial({ map: makeTex(contactShadowTexture()), transparent: true, opacity: 0.55, depthWrite: false, color: '#000000' });
    const C = TABLE.chair;
    for (let i = 0; i < n; i++) {
      const p = seatPos(i, n);
      addChair3D(b, chairM, { x: p.x, z: p.z, ry: seatFacing(i, n), s: C.scale });
      b.add(new THREE.PlaneGeometry(1, 1), blobMat, { x: p.x, y: 0.019, z: p.z + 0.02, rx: -Math.PI / 2, sx: 1.28 * C.scale / 0.86, sy: 1.28 * C.scale / 0.86, cast: false, recv: false });
    }
  }

  // ------------------------------------------------------- dealer station -----
  // The dealer chair sits at the dealer anchor; the card shoe / discard rack stay on the rail at a fixed spot.
  _buildDealerStation() {
    const S = this.style, T = TABLE;
    const g = new THREE.Group(); g.name = 'dealer-station'; g.visible = false; g.position.set(0, 0, -0.875); this.group.add(g); this.dealerStation = g;
    const chairG = new THREE.Group(); chairG.name = 'dealer-chair'; chairG.visible = false; this.group.add(chairG); this.dealerChair = chairG;
    const M = new MatStore();
    const wood = M.wood('d-wood', S.wood, { seed: 13, repeat: [1.2, 1.2], rough: 0.42, normal: 1.2 });
    const woodD = M.wood('d-woodD', S.woodD, { seed: 17, repeat: [1.2, 1.2], rough: 0.48, normal: 1.2 });
    const pipM = M.metal('d-pip', S.pip, { rough: 0.26, metal: 0.95 });
    const cSeat = M.leather('d-seat', S.chairSeat, { seed: 33, repeat: [2.2, 2.2], rough: 0.5, normal: 2.2 });
    const cLeaD = M.leather('d-leaD', S.chairD, { seed: 37, repeat: [2.2, 2.2], rough: 0.48, normal: 2.2 });
    const cWood = M.wood('d-chairWood', S.chairWood, { seed: 23, repeat: [1.6, 1.6], rough: 0.46, normal: 1.2 });
    const stitch = M.paint('d-stitch', '#efe3c8', { rough: 0.72 });
    const dark = M.paint('d-dark', '#090c10', { rough: 0.5, metal: 0.3 });
    { const bch = new Builder(); addChair3D(bch, { wood: cWood, leather: cSeat, leatherD: cLeaD, stitch, brass: pipM, dark }, { x: 0, z: 0, ry: 0, s: 0.90 }); bch.finalize(chairG); }
    const b = new Builder();
    const PAD_Y = T.padTop;
    const shoe = (px, pz, ry) => {
      const cs = Math.cos(ry), sn = Math.sin(ry);
      const A = (geo, mat, lx, ly, lz, extra = {}) => b.add(geo, mat, { x: px + lx * cs + lz * sn, y: ly, z: pz - lx * sn + lz * cs, ry: ry + (extra.ry || 0), rx: extra.rx || 0, rz: extra.rz || 0, cast: extra.cast });
      A(bevelBox(0.23, 0.024, 0.33, 0.03, 0.01, 2, 1), woodD, 0, PAD_Y - 0.004, 0);
      A(bevelBox(0.18, 0.09, 0.25, 0.025, 0.014, 3, 2), wood, 0, PAD_Y + 0.05, 0);
      A(bevelBox(0.15, 0.016, 0.2, 0.02, 0.008, 2, 1), woodD, 0, PAD_Y + 0.092, -0.01, { rx: -0.16 });
      A(bevelBox(0.15, 0.02, 0.03, 0.01, 0.008, 2, 1), pipM, 0, PAD_Y + 0.086, 0.12);
      A(new THREE.CylinderGeometry(0.01, 0.01, 0.12, 8), pipM, 0.095, PAD_Y + 0.05, 0, { rx: Math.PI / 2 });
    };
    shoe(0.52, 0.02, -0.30);
    const drop = (px, pz, ry) => {
      const cs = Math.cos(ry), sn = Math.sin(ry);
      const A = (geo, mat, lx, ly, lz, extra = {}) => b.add(geo, mat, { x: px + lx * cs + lz * sn, y: ly, z: pz - lx * sn + lz * cs, ry: ry + (extra.ry || 0), rx: extra.rx || 0, rz: extra.rz || 0, cast: extra.cast });
      A(bevelBox(0.21, 0.024, 0.28, 0.03, 0.01, 2, 1), woodD, 0, PAD_Y - 0.004, 0);
      A(bevelBox(0.17, 0.03, 0.24, 0.02, 0.01, 2, 1), wood, 0, PAD_Y + 0.02, 0);
      A(bevelBox(0.14, 0.008, 0.2, 0.02, 0.004, 2, 1), M.plain('d-liner', S.railTop, { rough: 0.95 }), 0, PAD_Y + 0.038, 0, { cast: false });
      A(new THREE.BoxGeometry(0.15, 0.022, 0.014), woodD, 0, PAD_Y + 0.048, 0.11);
      A(new THREE.BoxGeometry(0.15, 0.022, 0.014), woodD, 0, PAD_Y + 0.048, -0.11);
      A(new THREE.BoxGeometry(0.014, 0.022, 0.23), woodD, 0.072, PAD_Y + 0.048, 0);
      A(new THREE.BoxGeometry(0.014, 0.022, 0.23), woodD, -0.072, PAD_Y + 0.048, 0);
    };
    drop(-0.52, 0.02, 0.28);
    b.finalize(g);
    // card-back props (unique textures -> separate meshes)
    const backTex = cardBackTexture();
    const cardMat = new THREE.MeshStandardMaterial({ map: backTex, roughness: 0.42 });
    const deck = new THREE.Group(); deck.position.set(0.52, PAD_Y + 0.098, 0.02); deck.rotation.y = -0.30; g.add(deck);
    const dt = new THREE.Mesh(new THREE.PlaneGeometry(0.13, 0.2), cardMat); dt.rotation.x = -Math.PI / 2 - 0.16; dt.position.set(0, 0.0, -0.01); deck.add(dt);
    const cf = new THREE.Mesh(new THREE.PlaneGeometry(0.13, 0.055), cardMat); cf.position.set(0, -0.035, 0.12); cf.rotation.x = -0.12; deck.add(cf);
    const discMat = new THREE.MeshStandardMaterial({ map: backTex, roughness: 0.42, color: '#d9d6cf' });
    const cutMat = new THREE.MeshStandardMaterial({ color: '#f1e2a8', roughness: 0.7 });
    for (let k = 0; k < 5; k++) {
      const card = new THREE.Mesh(new THREE.PlaneGeometry(0.105, 0.152), discMat);
      card.rotation.x = -Math.PI / 2 + (k % 2 ? 0.035 : -0.02); card.rotation.z = (k - 2) * 0.15;
      card.position.set(-0.52 + (k - 1.5) * 0.007 * Math.cos(0.28) + 0.003, PAD_Y + 0.043 + k * 0.0022, 0.02 + (k - 2) * 0.007 * Math.sin(0.28));
      card.rotation.y = 0.28;
      g.add(card);
    }
    const cut = new THREE.Mesh(new THREE.PlaneGeometry(0.105, 0.034), cutMat);
    cut.rotation.x = -Math.PI / 2; cut.rotation.z = 0.5; cut.position.set(-0.51, PAD_Y + 0.056, 0.017); g.add(cut);
    // contact shadow under the dealer chair (lives in the chair group)
    const blob = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: makeTex(contactShadowTexture()), transparent: true, opacity: 0.55, depthWrite: false, color: '#000000' }));
    blob.rotation.x = -Math.PI / 2; blob.scale.set(1.3, 1.3, 1); blob.position.set(0, 0.019, 0.02); blob.renderOrder = 1; chairG.add(blob);
  }

  setDealerStation(on, x = 0, z = -1.54, ry = 0) {
    if (on) {
      if (!this.dealerStation) this._buildDealerStation();
      this.dealerStation.visible = true;
      this.dealerChair.visible = true; this.dealerChair.position.set(x, 0, z); this.dealerChair.rotation.y = ry;
    } else if (this.dealerStation) { this.dealerStation.visible = false; this.dealerChair.visible = false; }
  }

  // ----------------------------------------------------------------- plates --
  _makeSprite(canvas, sx, sy, anchorY = 0.5) {
    const tex = makeTex(canvas); tex.anisotropy = 4;
    const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false });
    const sp = new THREE.Sprite(mat);
    sp.center.set(0.5, anchorY);
    sp.scale.set(sx, sy, 1);
    return { sprite: sp, tex, canvas, ctx: canvas.getContext('2d'), mat };
  }

  _buildPlate(i) {
    const n = this.seatCount, p = seatPos(i, n);
    const c = document.createElement('canvas'); c.width = 512; c.height = 140;
    const o = this._makeSprite(c, 0.70, 0.20);
    o.baseW = 0.70; o.baseH = 0.20;
    o.sprite.renderOrder = 12;
    o.mat.depthTest = false;
    o.hidden = i === 0;
    o.baseY = 1.07;
    if (!o.hidden) {
      o.sprite.position.set(p.x * 0.8, 1.07, p.z * 0.8);
      this.ui.add(o.sprite);
      this._redrawPlate(i);
    }
    this.plates.push(o);
    this._platesData.push({ name: 'Player', stackText: '', isHero: false });
    this.statuses.push('');
  }

  _redrawPlate(i) {
    const d = this._platesData[i]; if (!d) return;
    const o = this.plates[i];
    if (o.hidden) return;
    drawPlate(o.canvas, { name: d.name, stackText: d.stackText, isHero: d.isHero, active: this.active === i, status: this.statuses[i] });
    o.tex.needsUpdate = true;
    if (o.sprite.material) o.sprite.material.needsUpdate = true;
  }

  setSeatInfo(i, info) {
    if (i < 0 || i >= this.seatCount) return;
    const d = this._platesData[i], o = this.plates[i];
    if (o.hidden) return;
    if (!info) { d.name = ''; d.stackText = ''; d.isHero = false; this.statuses[i] = 'out'; this._redrawPlate(i); o.sprite.visible = false; return; }
    d.name = info.name || 'Player'; d.isHero = !!info.isHero;
    o.sprite.visible = true;
    if (this.statuses[i] === 'out') this.statuses[i] = '';
    this._redrawPlate(i);
  }

  setStacks(stacks) {
    for (let i = 0; i < this.seatCount; i++) {
      const v = stacks ? stacks[i] : null;
      const d = this._platesData[i];
      d.stackText = (v === null || v === undefined) ? '' : formatChips(v);
    }
    this._redrawAllPlates();
  }

  setStacksFormatted(list) {
    for (let i = 0; i < this.seatCount; i++) this._platesData[i].stackText = list && list[i] != null ? list[i] : '';
    this._redrawAllPlates();
  }

  _redrawAllPlates() { for (let i = 0; i < this.seatCount; i++) this._redrawPlate(i); }

  setDealer(seatIndex) {
    this.dealer = seatIndex;
    if (seatIndex < 0 || seatIndex >= this.seatCount) { this.button.visible = false; return; }
    const bt = buttonSpot(seatIndex, this.seatCount);
    this.button.position.set(bt.x, TABLE.feltY + 0.010, bt.z);
    this.button.visible = true;
  }

  setActive(seatIndex) {
    this.active = seatIndex;
    for (let i = 0; i < this.seatCount; i++) this._redrawPlate(i);
    if (seatIndex < 0 || seatIndex >= this.seatCount) { this.activeRing.visible = false; return; }
    const bp = this.betPos(seatIndex);
    this.activeRing.position.set(bp.x, TABLE.feltY + 0.005, bp.z);
    this.activeRing.visible = true;
  }

  setStatus(i, status) {
    if (i < 0 || i >= this.seatCount) return;
    this.statuses[i] = status || '';
    this._redrawPlate(i);
  }

  // ---------------------------------------------------------- bet/pot labels -
  _buildBetLabels() {
    for (let i = 0; i < this.seatCount; i++) {
      const c = document.createElement('canvas'); c.width = 320; c.height = 96;
      const o = this._makeSprite(c, 0.56, 0.168);
      const lo = this.labelPos(i); o.sprite.position.set(lo.x, TABLE.feltY + 0.265, lo.z);
      // fix4: bet labels draw ABOVE the name plates (plates renderOrder 12, pot label 15) and never depth-fight
      // with avatars/rail, so an amount is always readable even when it overlaps a nameplate.
      o.sprite.visible = false; o.sprite.renderOrder = 14;
      o.mat.depthTest = false;
      this.ui.add(o.sprite);
      this.betLabels.push(o);
    }
  }
  _buildPotLabel() {
    const c = document.createElement('canvas'); c.width = 360; c.height = 100;
    const tex = makeTex(c); tex.anisotropy = 8;
    // depthTest:false + high renderOrder → the pot plaque is always readable, even with a tall chip cluster / logo
    // in front of it (W2); the mesh position/geometry still matches TABLE.potLabelZ / potLabelW (layout untouched)
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, depthTest: false, toneMapped: false });
    const w = TABLE.potLabelW, h = w * (c.height / c.width);
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(TABLE.pot.x, TABLE.feltY + 0.0045, TABLE.potLabelZ);
    mesh.visible = false; mesh.renderOrder = 15;
    mesh.name = 'pot-label';
    this.ui.add(mesh);
    this.potLabel = { sprite: mesh, tex, canvas: c, ctx: c.getContext('2d'), mat, worldW: w, worldH: h };
  }
  _buildHoverLabels() { this._t = 0; }

  setBetLabel(i, text) {
    if (i < 0 || i >= this.seatCount) return;
    const o = this.betLabels[i];
    if (text === null || text === undefined || text === '') { o.sprite.visible = false; return; }
    drawPill(o.canvas, text, { size: 54, border: 'rgba(255,215,120,0.75)', bg: 'rgba(10,14,18,0.90)' });
    o.tex.needsUpdate = true;
    o.sprite.visible = true;
    const lo = this.labelPos(i); o.sprite.position.set(lo.x, TABLE.feltY + 0.265, lo.z);
  }
  labelPos(i) {
    const bp = this.betPos(i);
    // fix4: nudge the bet pill toward the pot so it sits clear of the seat's nameplate instead of under it;
    // the two seats beside the hero get a bit more room (their plates sit in the projected label column)
    const dx = TABLE.pot.x - bp.x, dz = TABLE.pot.z - bp.z, r = Math.hypot(dx, dz) || 1;
    const near = (i === 1 || i === this.seatCount - 1);
    const k = near ? 0.125 : 0.07;
    if (i === 0) return { x: bp.x + 0.17 + (dx / r) * k, z: bp.z - 0.03 + (dz / r) * k };
    return { x: bp.x + (dx / r) * k, z: bp.z - 0.03 + (dz / r) * k };
  }
  setPotLabel(text) {
    const o = this.potLabel;
    if (text === null || text === undefined || text === '') { o.sprite.visible = false; return; }
    drawPill(o.canvas, text, { size: 62, border: 'rgba(255,215,120,0.85)', bg: 'rgba(10,14,18,0.92)', color: '#ffe7a8' });
    o.tex.needsUpdate = true;
    o.sprite.visible = true;
  }

  // -------------------------------------------------------------- layout -----
  betPos(i) { return betSpot(i, this.seatCount); }
  holeCardPos(i, k, count, isHero) { return holeCardSpot(i, k, count, this.seatCount); }
  boardPos(k) { return { x: (k - 2) * TABLE.boardSpacing, z: TABLE.boardZ }; }
  potPos() { return { x: TABLE.pot.x, z: TABLE.pot.z }; }
  platePos(i) { const p = seatPos(i, this.seatCount); return { x: p.x * 0.8, z: p.z * 0.8 }; }

  /** G19: scale (and fade) the floating name plates with the camera distance so close-ups stay readable and the
   *  plates never cover the whole frame. f=1 restores the normal size. */
  setPlateScale(f = 1, opacity = 1) {
    const k = Math.max(0.12, Math.min(1.2, Number.isFinite(+f) ? +f : 1));
    const op = Math.max(0.30, Math.min(1, Number.isFinite(+opacity) ? +opacity : 1));
    if (this._plateK === k && this._plateOp === op) return;
    this._plateK = k; this._plateOp = op;
    for (const o of this.plates) {
      if (!o || o.hidden) continue;
      o.sprite.scale.set((o.baseW || 0.70) * k, (o.baseH || 0.20) * k, 1);
      if (o.mat) { o.mat.opacity = op; o.mat.needsUpdate = false; }
    }
  }
  update(dt) {
    this._t += dt;
    if (this.activeRing.visible) {
      const s = 1 + Math.sin(this._t * 4.2) * 0.07;
      this.activeRing.scale.set(s, 1, s);
      this.activeRing.material.emissiveIntensity = 1.1 + Math.sin(this._t * 4.2) * 0.5;
    }
    for (let i = 0; i < this.seatCount; i++) {
      const pl = this.plates[i];
      if (pl.hidden) continue;
      if (i === this.active) pl.sprite.position.y = pl.baseY + Math.sin(this._t * 3) * 0.012;
      else if (pl.sprite.position.y !== pl.baseY) pl.sprite.position.y = pl.baseY;
    }
  }

  dispose() {
    for (const p of this.plates) { if (p.tex) p.tex.dispose(); if (p.sprite.material) p.sprite.material.dispose(); }
    for (const b of this.betLabels) { if (b.tex) b.tex.dispose(); if (b.sprite.material) b.sprite.material.dispose(); }
    if (this.potLabel) { this.potLabel.tex.dispose(); this.potLabel.sprite.material.dispose(); if (this.potLabel.sprite.geometry) this.potLabel.sprite.geometry.dispose(); }
    if (this.felt && this.felt.material.map) this.felt.material.map.dispose();
    if (this.button && this.button.material[1].map) this.button.material[1].map.dispose();
  }
}
