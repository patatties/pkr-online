// PKR world — table / chair collider generated from the canonical spec in table3d.js, seated-avatar rest layout,
// and re-exported felt layout (reserve/bet/button/hole-card spots from the single joint allocator in table3d.js).
import {
  TABLE, seatPos, seatAngle, seatFacing, seatGeom, forwardFor,
  insideEllipse, ellipseDist, feltLayout, reserveSpot, betSpot, buttonSpot, holeCardSpot,
} from '../table3d.js';

export { seatGeom, forwardFor, reserveSpot, betSpot, buttonSpot, holeCardSpot, feltLayout, TABLE };

export const COL = {
  aF: TABLE.aFelt, bF: TABLE.bFelt, aR: TABLE.aRail, bR: TABLE.bRail,
  feltY: TABLE.feltY, padTop: TABLE.padTop, railTop: TABLE.railTop, baseRailTop: TABLE.baseRailTop,
  geomTop: TABLE.railTop, rimBottom: TABLE.rimBottom, apronBottom: TABLE.apronBottom,
  wristR: 0.034, forearmR: 0.038, elbowR: 0.042, handR: 0.042,   // hand radius covers the pinky hanging below the wrist->F2 axis
};

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export { insideEllipse, ellipseDist };
export const exactEllipseDist = (x, z, a, b) => ellipseDist(x, z, a, b, 96);

// fast signed distance to an ellipse boundary (+ inside, - outside): first-order (gradient) approximation, exact on
// the boundary and within ~0.1 mm over the few-cm band the collider cares about. ~30x faster than the sampled exact
// ellipseDist, so per-frame vertex checks for every avatar stay cheap.
export function fdist(x, z, a, b) {
  const qx = x / a, qz = z / b, q = Math.hypot(qx, qz);
  if (q < 1e-6) return Math.min(a, b);
  const g = Math.hypot(x / (a * a), z / (b * b));
  return (1 - q) * q / (g || 1e-9);
}

// cup-holder centres per seat count (same formula as table3d._buildTable)
const _cupCache = new Map();
function cupSpots(n) {
  if (_cupCache.has(n)) return _cupCache.get(n);
  const T = TABLE, R = T.ring, out = [];
  for (let i = 0; i < n; i++) {
    const th = seatAngle(i, n) + R.cupAng;
    out.push({ x: (T.aRail - R.cupOff) * Math.sin(th), z: (T.bRail - R.cupOff) * Math.cos(th), top: R.cupRimY + R.cupRimTube });
  }
  _cupCache.set(n, out);
  return out;
}

// highest solid surface of the table at (x,z); null when outside the table footprint
export function tableTopAt(x, z, n = 10) {
  // REAL surface profile of the extruded bands (kit.ellipseBand = ExtrudeGeometry with bevel): the rail band's hole
  // bevel makes its top face overhang the felt edge by ~7 mm, so the rail plateau (0.815) begins just INSIDE the felt
  // ellipse with a ~1.2 cm chamfer down to the cloth; the leather pad is a second, higher plateau 0.822 (its 1.8 cm
  // chamfers at the edges); tubes (piping, stitch, cup rims) sit on top of those.
  const T = TABLE, R = T.ring;
  const dFelt = fdist(x, z, T.aFelt, T.bFelt);
  if (dFelt > 0.007) return T.feltY;
  if (!insideEllipse(x, z, T.aRail, T.bRail)) return dFelt >= 0 ? T.feltY : null;
  let top = T.feltY;
  // rail band (shape aFelt+0.005 .. aRail-0.022, bevel 0.012): top plateau 0.815; inner chamfer over the felt edge
  if (dFelt <= 0.007) {
    const t = Math.min(1, Math.max(0, (0.007 - dFelt) / 0.007));
    const tr = t * t * (3 - 2 * t);
    if (insideEllipse(x, z, T.aRail - 0.010, T.bRail - 0.010)) top = Math.max(top, T.feltY + (T.baseRailTop - T.feltY) * tr);
  }
  // leather pad band (shape aFelt+padIn .. aRail-padOut, depth 0.016, bevel 0.018): base 0.770, plateau 0.822
  {
    const dIn = fdist(x, z, T.aFelt + R.padIn, T.bFelt + R.padIn);       // + inside the inner bound (toward the felt)
    const dOut = fdist(x, z, T.aRail - R.padOut, T.bRail - R.padOut);    // + inside the outer bound
    if (dIn <= 0.018 && dOut >= -0.018) {
      let e = 1;
      if (dIn > 0) e = Math.min(e, 1 - dIn / 0.018);
      if (dOut < 0) e = Math.min(e, 1 + dOut / 0.018);
      const es = e * e * (3 - 2 * e);
      top = Math.max(top, 0.770 + (T.padTop - 0.770) * es);
    }
  }
  // gold piping rings (tube tops)
  if (Math.abs(fdist(x, z, T.aRail - R.pipOutOff[0], T.bRail - R.pipOutOff[1])) <= R.pipOutR + 0.002) top = Math.max(top, R.pipOutY + R.pipOutR);
  if (Math.abs(fdist(x, z, T.aFelt + R.pipInOff, T.bFelt + R.pipInOff)) <= R.pipInR + 0.002) top = Math.max(top, R.pipInY + R.pipInR);
  // saddle-stitch rows (tiny boxes on the pad top)
  if (Math.abs(fdist(x, z, T.aFelt + R.stitchIn, T.bFelt + R.stitchIn)) < 0.020 || Math.abs(fdist(x, z, T.aRail - R.stitchOut, T.bRail - R.stitchOut)) < 0.020) top = Math.max(top, R.stitchY + 0.0023);
  // cup-holder rims + leather seam
  for (const c of cupSpots(n)) {
    const dx = x - c.x, dz = z - c.z;
    if (dx * dx + dz * dz <= (R.cupRimR + R.cupRimTube + 0.003) * (R.cupRimR + R.cupRimTube + 0.003)) top = Math.max(top, c.top);
  }
  return top;
}

function ellipseBoxClear(x, y, z, a, b, y0, y1, r) {   // solid elliptical cylinder [y0..y1]; + outside
  const dIn = fdist(x, z, a, b);                          // + inside
  const yIn = Math.min(y - y0, y1 - y);
  if (dIn > 0 && yIn > 0) return -Math.min(dIn, yIn) - r;
  const ox = Math.max(0, -dIn), oy = Math.max(0, -yIn);
  return Math.hypot(ox, oy) - r;
}

// clearance of a sphere (x,y,z,r) against the REAL table + chair solids; + = free, - = penetrating (9 = far away)
export function solidClear(x, y, z, r = 0, n = 10, noChair = false) {
  const T = TABLE, C = T.chair;
  let c = 9;
  // quick reject: above every solid (rail top 0.835, chair backs 0.877) or far outside the table+chairs footprint
  if (y > 0.90) return 9;
  const ax = x < 0 ? -x : x, az = z < 0 ? -z : z;
  if (ax > T.aRail + 1.05 || az > T.bRail + 1.05) return 9;
  // ---- table top slab: felt + tabletop wood slab solid between slabUnder and feltY; below is open legroom
  if (insideEllipse(x, z, T.aFelt, T.bFelt)) {
    if (y >= T.feltY) c = Math.min(c, y - T.feltY - r);
    else if (y > T.slabUnder) c = Math.min(c, -Math.min(T.feltY - y, y - T.slabUnder) - r);
  } else if (insideEllipse(x, z, T.aRail, T.bRail)) {
    const top = tableTopAt(x, z, n);
    if (top != null) {
      // the inner tabletop/rail band is thin (underside rimInnerBottom); only the outer wooden trim ring hangs
      // lower (rimBottom). Below the underside is open legroom/lap space.
      // the extruded rail band runs from the felt edge out to aRail-0.022 (+bevel); its underside is rimInnerBottom
      // across that whole width; only the outermost trim ring (extra 1 cm + bevel) hangs lower at rimBottom
      const innerBand = insideEllipse(x, z, T.aRail - 0.010, T.bRail - 0.010);
      const under = innerBand ? T.rimInnerBottom : T.rimBottom;
      if (y >= under) c = Math.min(c, y - top - r);
      else c = Math.min(c, under - y - r);
    }
  }
  // ---- pedestal (only below the tabletop) : tapered column + collar + low plinth + footrest ring
  if (y < 0.45) {
    const px2 = x * x + z * z;
    if (px2 < 1.1 * 1.1) {
      c = Math.min(c, ellipseBoxClear(x, y, z, 0.44, 0.44, 0.0, 0.25, r));
      c = Math.min(c, ellipseBoxClear(x, y, z, 0.52, 0.52, 0.25, 0.42, r));
      c = Math.min(c, ellipseBoxClear(x, y, z, 0.90, 0.50, 0.25, 0.335, r));
      c = Math.min(c, ellipseBoxClear(x, y, z, 0.72, 0.42, 0.0, 0.075, r));
      const ed = fdist(x, z, 0.78, 0.46);
      if (Math.abs(ed) < 0.12) c = Math.min(c, Math.hypot(Math.abs(ed), Math.abs(y - 0.135)) - 0.028 - r);
    }
  }
  // ---- chairs (every seat + the dealer chair); quick reject against each chair's bounding circle
  const seats = noChair ? 0 : n + 1;
  for (let i = 0; i < seats; i++) {
    let ox, oz, ry, sc;
    if (i < n) { const p = seatPos(i, n); ox = p.x; oz = p.z; ry = seatFacing(i, n); sc = C.scale; }
    else { ox = T.dealer.x; oz = T.dealer.z; ry = 0; sc = T.dealer.chairScale; }
    const dx = x - ox, dz = z - oz;
    if (dx * dx + dz * dz > 0.62 * 0.62) continue;
    const cs = Math.cos(ry), sn = Math.sin(ry);
    const lx = (dx * cs - dz * sn) / sc, lz = (dx * sn + dz * cs) / sc, ly = y / sc, rr = r / sc;
    // seat cushion + frame (local: 0.64 wide, z -0.30..0.31, top seatTop)
    c = Math.min(c, boxClear(lx, ly, lz, 0.265, -0.30, 0.25, 0.30, C.seatTop - 0.035, rr));   // cushion collider inside the visual (thigh may sink 3.5 cm into the cushion; calves hang below)
    // backrest (local z -0.36..-0.19, top backTop)
    c = Math.min(c, boxClear(lx, ly, lz, 0.24, -0.36, -0.24, 0.34, C.backTop, rr));   // backrest collider (thigh/back graze allowed below the cushion)
    // rolled arm capsules (axis along local z)
    for (const sxo of [-1, 1]) {
      const ax2 = sxo * C.armX;
      const dzc = Math.max(C.armZ0, Math.min(C.armZ1, lz)) - lz;
      const d = Math.hypot(lx - ax2, ly - C.armY, dzc) - (C.armR - 0.014) - rr;   // armrest collider slightly inside the visual cushion
      if (d < c) c = d;
    }
  }
  return c;
}
function boxClear(x, y, z, hx, z0, z1, y0, y1, r) {      // axis-aligned local solid box; + outside
  const ox = Math.max(0, Math.abs(x) - hx), oz = Math.max(0, Math.max(z0 - z, z - z1));
  const oy = Math.max(0, Math.max(y0 - y, y - y1));
  if (ox === 0 && oz === 0 && oy === 0) {
    // inside: penetration = nearest face
    return -Math.min(hx - Math.abs(x), Math.min(z - z0, z1 - z), Math.min(y - y0, y1 - y)) - r;
  }
  return Math.hypot(ox, oz, oy) - r;
}

/** clearance of a sphere against the table top only (felt / rail top incl. piping + cups) */
export function pointClear(x, y, z, r = 0, n = 10) {
  const top = tableTopAt(x, z, n);
  if (top == null) return 9;
  return y - top - r;
}
/** lowest allowed centre height for a sphere radius r at (x,z) so it rests on/above the table top */
export function clampWristY(x, y, z, r = COL.wristR, margin = 0.004, n = 10) {
  const top = tableTopAt(x, z, n);
  if (top == null) return y;
  const minY = top + r + margin;
  return y < minY ? minY : y;
}
export function segmentClear(ax, ay, az, bx, by, bz, r, steps = 6, n = 10) {
  let m = 9;
  for (let k = 0; k <= steps; k++) {
    const t = k / steps;
    const c = solidClear(ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t, r, n);
    if (c < m) m = c;
  }
  return m;
}
/** legs/knees vs rim + apron + pedestal + chairs, open under the felt cloth */
export function legClear(x, y, z, r, n = 10) { return solidClear(x, y, z, r, n); }

// --------------------------------------------------------- seated rest layout ---
export const REF_FWD = 0.15;
/**
 * Rest targets for a seated avatar (root-local "author" frame: root-local z minus bodyOffset, see engine.js).
 * arms = { L:{ sh:[x,y,z], reach }, R:{ sh:[...], reach } } — measured shoulder position in root-local at REF_FWD
 * (sway at 0.15) from the rig's IK calibration, and total arm length L1+L2.
 * Returns { forward, lean, yaw, bodyOffset, sides:{L:{T,dir,roll,pole}, R:{...}}, phase, restY }.
 */
export function computeRestLayout({ px, pz, ry, n, arms, dealer = false, seed = 0 }) {
  const g = seatGeomFor(px, pz);
  const fwd = forwardFor(g);
  const bodyOffset = fwd - REF_FWD;
  const c = Math.cos(ry), s = Math.sin(ry);
  const w2l = (wx, wz) => { const dx = wx - px, dz = wz - pz; return [dx * c - dz * s, dx * s + dz * c]; };
  // pad band ellipse biased to the OUTER (closer) half of the padded rail so the whole hand + fingers rest on the
  // leather and never dangle over the felt edge
  const T = TABLE, R = T.ring;
  const BIAS = 0.08;
  const pa = (T.aRail - R.padOut) + BIAS * ((T.aFelt + R.padIn) - (T.aRail - R.padOut));
  const pb = (T.bRail - R.padOut) + BIAS * ((T.bFelt + R.padIn) - (T.bRail - R.padOut));
  const pts = [];
  for (let k = 0; k < 360; k++) {
    const t = (k / 360) * Math.PI * 2; const l = w2l(pa * Math.sin(t), pb * Math.cos(t));
    if (l[1] > 0.18 && l[1] < 1.25 && Math.abs(l[0]) < 0.6) pts.push(l);
  }
  let anchor = [0, g.padOut + 0.08 * (g.padIn - g.padOut)];
  { let bd = 1e18; for (const p of pts) { const d = p[0] * p[0] + p[1] * p[1]; if (d < bd) { bd = d; anchor = p; } } }
  const pickNearX = (wantX) => {
    let bp = anchor, bd = 1e18;
    for (const p of pts) { const d = (p[0] - wantX) ** 2 + 0.25 * (p[1] - anchor[1]) ** 2; if (d < bd) { bd = d; bp = p; } }
    return bp;
  };
  const halfSep = 0.115;
  const tL = pickNearX(anchor[0] + halfSep), tR = pickNearX(anchor[0] - halfSep);
  // wrist centre height so the palm/finger skin rests ON the leather pad top (hand skin hangs ~0.060 below the wrist bone)
  const HAND_DROP = 0.062;
  const restY = T.padTop + HAND_DROP + 0.004;
  // subtle per-seat asymmetry so nobody rests identically
  const aL = { z: ((seed * 0.618) % 1 - 0.5) * 0.014, y: ((seed * 1.37) % 1 - 0.5) * 0.003 };
  const aR = { z: ((seed * 0.913) % 1 - 0.5) * 0.014, y: ((seed * 1.91) % 1 - 0.5) * 0.003 };
  const sides = {};
  const yaw = clamp(Math.atan2(anchor[0], anchor[1]) * 0.72, -0.30, 0.30);
  const targetFor = (side) => {
    const sg = side === 'L' ? 1 : -1, tg = side === 'L' ? tL : tR, as = side === 'L' ? aL : aR;
    return [tg[0] + sg * 0.006, restY + as.y, tg[1] + as.z];
  };
  // shoulder estimation (root-local): sh at REF_FWD + lean lever + torso yaw
  const lever = 0.52;
  const shoulder = (side, L) => {
    const a = arms[side]; const sh = a.sh;
    const sx = sh[0], sy = sh[1], szRel = sh[2] - REF_FWD;
    const xr = sx * Math.cos(yaw) + szRel * Math.sin(yaw);
    const zr = -sx * Math.sin(yaw) + szRel * Math.cos(yaw);
    return [xr, sy - lever * (1 - Math.cos(L)), fwd + zr + lever * Math.sin(L)];
  };
  let lean = 0;
  for (; lean <= 0.401; lean += 0.01) {
    let ok = true;
    for (const side of ['L', 'R']) {
      const Tt = targetFor(side), S = shoulder(side, lean);
      const d = Math.hypot(S[0] - Tt[0], S[1] - Tt[1], S[2] - Tt[2]);
      if (d > 0.89 * arms[side].reach) { ok = false; break; }
    }
    if (ok) break;
  }
  lean = Math.min(lean, 0.32);
  for (const side of ['L', 'R']) {
    const sg = side === 'L' ? 1 : -1;
    const Tt = targetFor(side);
    sides[side] = {
      T: [Tt[0], Tt[1], Tt[2] - bodyOffset],              // author frame (bodyOffset added back at solve time)
      dir: [-0.10 * sg, -0.02, 1.0],
      roll: sg * 0.0,
      pole: [sg * 0.55, 0.38, -0.12],       // elbows out & resting near rail-top height (forearm lies along the pad)
    };
  }
  return { forward: fwd, lean, yaw, bodyOffset, anchor, sides, phase: (seed * 0.37) % 1, restY };
}

// seat geometry from an arbitrary anchor (root position) — same formula as table3d.seatGeom
function seatGeomFor(px, pz) {
  const T = TABLE, r = Math.hypot(px, pz) || 1e-6;
  const t = (a, b) => r * (1 - 1 / Math.sqrt((px / a) ** 2 + (pz / b) ** 2));
  return {
    px, pz, r,
    padOut: t(T.aRail - T.ring.padOut, T.bRail - T.ring.padOut),
    padIn: t(T.aFelt + T.ring.padIn, T.bFelt + T.ring.padIn),
    feltEdge: t(T.aFelt, T.bFelt), railOut: t(T.aRail, T.bRail),
    apronOut: t(T.aRail - T.ring.apronOut, T.bRail - T.ring.apronOut),
    apronIn: t(T.aRail - T.ring.apronIn, T.bRail - T.ring.apronIn),
  };
}
