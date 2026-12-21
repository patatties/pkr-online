// PKR world — table collider, seated-avatar fit/rest layout and chip-spot layout.
// Read-only against table3d.js: uses TABLE / seatPos / seatAngle / seatFacing and owns the corrected
// geometry helpers (inward felt inset, rail top collider, reach-aware rest targets, collision-free chip spots).
import { TABLE, seatPos, seatAngle, seatFacing } from '../table3d.js';

export const COL = {
  aF: TABLE.aFelt, bF: TABLE.bFelt, aR: TABLE.aRail, bR: TABLE.bRail,
  feltY: TABLE.feltY, railTop: TABLE.railTop,
  geomTop: 0.882,          // padded rail + piping geometry top (real collider; TABLE.railTop 0.862 is nominal)
  padTop: 0.878,
  wristR: 0.036, forearmR: 0.036, elbowR: 0.040, handR: 0.034,
  // rail top surface bands (ellipse half axes)
  padOut: { a: TABLE.aRail - 0.085, b: TABLE.bRail - 0.085 },
  padIn: { a: TABLE.aFelt + 0.055, b: TABLE.bFelt + 0.055 },
  feltEdge: { a: TABLE.aFelt, b: TABLE.bFelt },
  // rim ring (apron / trim / rail) for legs & knees
  rimOut: { a: TABLE.aRail, b: TABLE.bRail },
  apronOut: { a: TABLE.aRail - 0.075, b: TABLE.bRail - 0.075 },
  apronIn: { a: TABLE.aRail - 0.14, b: TABLE.bRail - 0.14 },
  rimBottom: 0.32,
};

export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const insideEllipse = (x, z, a, b) => (x * x) / (a * a) + (z * z) / (b * b) <= 1;

// signed distance to the ellipse boundary (+ inside), sampled + golden-section refine (cheap enough for pose work)
export function ellipseDist(x, z, a, b, N = 24) {
  let best = 1e18, bt = 0;
  for (let k = 0; k < N; k++) {
    const t = (k / N) * Math.PI * 2, ex = a * Math.sin(t), ez = b * Math.cos(t);
    const d = (ex - x) * (ex - x) + (ez - z) * (ez - z);
    if (d < best) { best = d; bt = t; }
  }
  let lo = bt - Math.PI / N, hi = bt + Math.PI / N;
  for (let it = 0; it < 14; it++) {
    const m1 = lo + (hi - lo) * 0.382, m2 = lo + (hi - lo) * 0.618;
    const ax = a * Math.sin(m1) - x, az = b * Math.cos(m1) - z, bx = a * Math.sin(m2) - x, bz = b * Math.cos(m2) - z;
    if (ax * ax + az * az < bx * bx + bz * bz) hi = m2; else lo = m1;
  }
  const tm = (lo + hi) / 2, dx = a * Math.sin(tm) - x, dz = b * Math.cos(tm) - z;
  const dmin = Math.hypot(dx, dz);
  return insideEllipse(x, z, a, b) ? dmin : -dmin;
}
export function exactEllipseDist(x, z, a, b) {
  let best = 1e18, bt = 0; const N = 120;
  for (let k = 0; k < N; k++) {
    const t = (k / N) * Math.PI * 2, ex = a * Math.sin(t), ez = b * Math.cos(t);
    const d = (ex - x) * (ex - x) + (ez - z) * (ez - z);
    if (d < best) { best = d; bt = t; }
  }
  let lo = bt - Math.PI / N, hi = bt + Math.PI / N;
  for (let it = 0; it < 24; it++) {
    const m1 = lo + (hi - lo) * 0.382, m2 = lo + (hi - lo) * 0.618;
    const ax = a * Math.sin(m1) - x, az = b * Math.cos(m1) - z, bx = a * Math.sin(m2) - x, bz = b * Math.cos(m2) - z;
    if (ax * ax + az * az < bx * bx + bz * bz) hi = m2; else lo = m1;
  }
  const tm = (lo + hi) / 2, dmin = Math.hypot(a * Math.sin(tm) - x, b * Math.cos(tm) - z);
  return insideEllipse(x, z, a, b) ? dmin : -dmin;
}

// ---------------------------------------------------------------- collider ----
// Real table solids:
//  - inside the felt ellipse: cloth plane at feltY
//  - between felt edge and outer rail ellipse: padded rail / rim solid up to geomTop (0.882)
//  - outside the rail ellipse: free space
//  - legs: rim ring volume (rimBottom..geomTop) + pedestal/collar + base; open space under the felt cloth
export function surfaceAt(x, z) {
  if (insideEllipse(x, z, COL.aF, COL.bF)) return { where: 'felt', y: COL.feltY };
  if (insideEllipse(x, z, COL.aR, COL.bR)) return { where: 'rail', y: COL.geomTop };
  return null;
}
/** clearance of a sphere (x,y,z,r) against the table top collider; + = free, - = penetrating (9 = far outside) */
export function pointClear(x, y, z, r) {
  const s = surfaceAt(x, z);
  if (!s) return 9;
  return y - s.y - r;
}
/** lowest allowed centre height for a sphere radius r at (x,z); returns y unchanged when outside the footprint */
export function clampWristY(x, y, z, r = COL.wristR, margin = 0.004) {
  const s = surfaceAt(x, z);
  if (!s) return y;
  const minY = s.y + r + margin;
  return y < minY ? minY : y;
}
export function segmentClear(ax, ay, az, bx, by, bz, r, steps = 6) {
  let m = 9;
  for (let k = 0; k <= steps; k++) {
    const t = k / steps;
    const c = pointClear(ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t, r);
    if (c < m) m = c;
  }
  return m;
}
/** legs/knees vs rim ring + pedestal + base; open under the felt cloth */
export function legClear(x, y, z, r) {
  let c = 9;
  const inR = insideEllipse(x, z, COL.aR, COL.bR);
  const inF = insideEllipse(x, z, COL.aF + 0.01, COL.bF + 0.01);
  if (inR && !inF) {
    if (y > COL.geomTop) c = Math.min(c, y - COL.geomTop - r);
    else if (y >= COL.rimBottom) c = Math.min(c, -(Math.min(y - COL.rimBottom, COL.geomTop - y)) - r);
    else c = Math.min(c, COL.rimBottom - y - r);
  }
  const d = Math.hypot(x, z);
  if (d < 0.50 + r && y < 0.62 + r) c = Math.min(c, Math.max(y - 0.62, d - 0.50) - r);
  if (y < 0.13 + r && insideEllipse(x, z, 0.94 + r, 0.60 + r)) c = Math.min(c, y - 0.13 - r);
  return c;
}

// ------------------------------------------------------------ seat geometry ----
/** radial distances from the seat anchor to table edge features along the facing ray (local +z toward centre) */
export function seatGeom(i, n) {
  const p = seatPos(i, n), r = Math.hypot(p.x, p.z) || 1e-6;
  const t = (a, b) => r * (1 - 1 / Math.sqrt((p.x / a) ** 2 + (p.z / b) ** 2));
  return {
    i, n, px: p.x, pz: p.z, r, th: seatAngle(i, n), facing: seatFacing(i, n),
    padOut: t(COL.padOut.a, COL.padOut.b), padIn: t(COL.padIn.a, COL.padIn.b),
    feltEdge: t(COL.aF, COL.bF), railOut: t(COL.aR, COL.bR),
    apronOut: t(COL.apronOut.a, COL.apronOut.b), apronIn: t(COL.apronIn.a, COL.apronIn.b),
  };
}
export function geomAt(px, pz) {
  const r = Math.hypot(px, pz) || 1e-6;
  const t = (a, b) => r * (1 - 1 / Math.sqrt((px / a) ** 2 + (pz / b) ** 2));
  return {
    px, pz, r,
    padOut: t(COL.padOut.a, COL.padOut.b), padIn: t(COL.padIn.a, COL.padIn.b),
    feltEdge: t(COL.aF, COL.bF), railOut: t(COL.aR, COL.bR),
    apronOut: t(COL.apronOut.a, COL.apronOut.b), apronIn: t(COL.apronIn.a, COL.apronIn.b),
  };
}

// Forward slide of the sitter in the chair, chosen so the legs/knees clear the rim ring:
// either tucked under the table inside the open area beyond the apron, or back so the knees stay in front of it.
export function forwardFor(g) {
  const fIn = g.apronIn - 0.345;          // legs tucked under the table (open space beyond the apron inner wall)
  const fOut = g.apronOut - 0.485;        // knees in front of the apron outer wall
  let f;
  if (fIn <= 0.30 && fIn >= 0.06) f = fIn;
  else f = clamp(fOut, 0.10, 0.295);
  return clamp(f, 0.08, 0.31);
}

// ------------------------------------------------------------------- chips ----
// Hole-card layout (world.js uses this for the 3D meshes): non-hero cards sit at 0.72 of the felt radius so the
// near-rail band stays free for reserve/bet stacks; hero Omaha (4 cards) is shifted left to clear bet/reserve spots.
export function holeCardSpot(i, k, count, n) {
  const th = seatAngle(i, n);
  const spacing = count > 2 ? 0.078 : 0.095;
  const fan = count > 2 ? 0.145 : 0.15;
  if (i === 0) {
    const off = k - (count - 1) / 2;
    const x = off * fan - (count > 2 ? 0.15 : 0);
    return { x, z: TABLE.heroCardZ - Math.abs(off) * 0.018, yaw: off * 0.09 };
  }
  const dirX = Math.sin(th), dirZ = Math.cos(th);
  const tx = -dirZ, tz = dirX;
  const cx = 0.72 * TABLE.aFelt * dirX, cz = 0.72 * TABLE.bFelt * dirZ;
  const half = (k - (count - 1) / 2) * spacing;
  return { x: cx + tx * half, z: cz + tz * half, yaw: Math.atan2(dirX, dirZ) };
}

const CHIP_R = 0.045, RC = 0.057, MARGIN_MIN = 0.035, PAIR_MIN = 2 * 0.055 + 0.004;
function circleRectDepth(x, z, cx, cz, hw, hh, yaw) {    // > 0 when overlapping (penetration depth)
  const dx = x - cx, dz = z - cz, c = Math.cos(yaw), s = Math.sin(yaw);
  const lx = dx * c - dz * s, lz = dx * s + dz * c;
  const ox = Math.max(0, Math.abs(lx) - hw), oz = Math.max(0, Math.abs(lz) - hh);
  return RC - Math.hypot(ox, oz);
}
function _spotZones(n, i, plo = true, includeOwn = true) {
  const rects = [{ name: 'plaque', x: TABLE.pot.x, z: TABLE.potLabelZ, hw: TABLE.potLabelW / 2, hh: TABLE.potLabelW * (100 / 360) / 2, yaw: 0 }];
  for (let k = 0; k < 5; k++) rects.push({ name: 'board' + k, x: (k - 2) * TABLE.boardSpacing, z: TABLE.boardZ, hw: 0.088, hh: 0.122, yaw: 0 });
  if (includeOwn) {
    // own hole cards AND both neighbours' (at 0.72 of the felt radius the neighbours' cards reach into this seat's band)
    for (const j of [(i - 1 + n) % n, i, (i + 1) % n]) {
      // both the NLHE (2-card) and PLO (4-card) card layouts — the spots must stay clean in either game
      for (const cnt of [2, 4]) for (let k = 0; k < cnt; k++) { const h = holeCardSpot(j, k, cnt, n); rects.push({ name: (j === i ? 'own' : 'nb' + j) + k, x: h.x, z: h.z, hw: 0.088, hh: 0.122, yaw: h.yaw }); }
    }
  }
  const circles = [{ name: 'pot', x: TABLE.pot.x, z: TABLE.pot.z, r: 0.162 }];
  const mid = seatAngle(1, n) / 2, rr = 0.93;
  circles.push({ name: 'drink+', x: TABLE.aFelt * rr * Math.sin(mid), z: TABLE.bFelt * rr * Math.cos(mid), r: 0.055 });
  circles.push({ name: 'drink-', x: -TABLE.aFelt * rr * Math.sin(mid), z: TABLE.bFelt * rr * Math.cos(mid), r: 0.055 });
  const ba = (seatAngle(1, n) + seatAngle(2, n)) / 2;
  circles.push({ name: 'bottle', x: TABLE.aFelt * 0.86 * Math.sin(ba), z: TABLE.bFelt * 0.86 * Math.cos(ba), r: 0.060 });
  const th = seatAngle(i, n) - 0.32;
  circles.push({ name: 'button', x: 1.36 * Math.sin(th), z: 0.64 * Math.cos(th), r: 0.052 });
  return { rects, circles };
}
function _spotPen(x, z, rects, circles, others) {
  let pen = 0;
  const m = exactEllipseDist(x, z, COL.aF, COL.bF) - CHIP_R;
  if (m < MARGIN_MIN + 0.012) pen += (MARGIN_MIN + 0.012 - m) * 1000;
  for (const r of rects) { const d = circleRectDepth(x, z, r.x, r.z, r.hw, r.hh, r.yaw); if (d > 0) pen += d * 100; }
  for (const c of circles) { const d = RC + c.r - Math.hypot(x - c.x, z - c.z); if (d > 0) pen += d * 100; }
  for (const o of others) { const d = PAIR_MIN - Math.hypot(x - o.x, z - o.z); if (d > 0) pen += d * 200; }
  return { pen, m };
}

const _chipCache = new Map();
/** Collision-free reserve + bet spots for n seats (deterministic search, cached). */
export function chipSpots(n) {
  if (_chipCache.has(n)) return _chipCache.get(n);
  const res = new Array(n), bet = new Array(n);
  const zHero = _spotZones(n, 0, true, true);
  // hero bet: near rail, beside the hero cards, clean vs PLO/NLHE card layouts
  {
    let best = null;
    for (let xi = 0; xi <= 44; xi++) for (let zi = 0; zi <= 36; zi++) {
      const x = 0.18 + xi * 0.01, z = 0.48 + zi * 0.01;
      if (exactEllipseDist(x, z, COL.aF, COL.bF) - CHIP_R < MARGIN_MIN + 0.012) continue;
      const { pen } = _spotPen(x, z, zHero.rects, zHero.circles, []);
      if (pen > 0) continue;
      const c = Math.hypot(x - 0.28, z - 0.64) * 0.25;
      if (!best || c < best.c) best = { c, x, z };
    }
    bet[0] = best ? { x: +best.x.toFixed(3), z: +best.z.toFixed(3) } : { x: 0.26, z: 0.60 };
  }
  // hero reserve: beside the hero bet spot, still within reach, clean
  {
    let best = null;
    for (let xi = 0; xi <= 50; xi++) for (let zi = 0; zi <= 40; zi++) {
      const x = 0.16 + xi * 0.01, z = 0.46 + zi * 0.01;
      if (exactEllipseDist(x, z, COL.aF, COL.bF) - CHIP_R < MARGIN_MIN + 0.012) continue;
      const { pen } = _spotPen(x, z, zHero.rects, zHero.circles, [{ x: bet[0].x, z: bet[0].z }]);
      if (pen > 0) continue;
      const c = Math.hypot(x - 0.42, z - 0.66) * 0.25 + Math.hypot(x - bet[0].x, z - bet[0].z) * 0.10;
      if (!best || c < best.c) best = { c, x, z };
    }
    res[0] = best ? { x: +best.x.toFixed(3), z: +best.z.toFixed(3) } : { x: 0.39, z: 0.66 };
  }
  const geoms = []; for (let i = 0; i < n; i++) geoms.push(seatGeom(i, n));
  const nearestEdge = (i) => {
    const g = geoms[i]; let best = 1e18, ex = 0, ez = 0;
    for (let k = -45; k <= 45; k++) {
      const ph = g.th + k * 0.028; const x = COL.aF * Math.sin(ph), z = COL.bF * Math.cos(ph);
      const d = Math.hypot(x - g.px, z - g.pz);
      if (d < best) { best = d; ex = x; ez = z; }
    }
    const ux = (ex - g.px) / best, uz = (ez - g.pz) / best;
    return { ux, uz, ex, ez };
  };
  const allOthers = (i, extraKey) => {
    const list = [];
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      if (res[j]) list.push(res[j]); if (bet[j]) list.push(bet[j]);
    }
    if (extraKey === 'res' && bet[i]) list.push(bet[i]);
    if (extraKey === 'bet' && res[i]) list.push(res[i]);
    return list;
  };
  const place = (i, key) => {
    const zones = _spotZones(n, i, true, true);
    const g = geoms[i];
    const others = allOthers(i, key);
    const fwd = forwardFor(g);
    const fx = -g.px / g.r, fz = -g.pz / g.r, rx = g.pz / g.r, rz = -g.px / g.r;
    // the right hand reaches for its own chips: reference point = right shoulder (0.19 m to the player's right)
    const shx = g.px + fx * (fwd + 0.04) + rx * 0.14;
    const shz = g.pz + fz * (fwd + 0.04) + rz * 0.14;
    let best = null;
    for (let d = -32; d <= 32; d++) {
      const delta = d * 0.015; const ph = g.th + delta;
      const bx = COL.aF * Math.sin(ph), bz = COL.bF * Math.cos(ph);
      let nx = -(bx / (COL.aF * COL.aF)), nz = -(bz / (COL.bF * COL.bF));
      const nl = Math.hypot(nx, nz) || 1; nx /= nl; nz /= nl;
      if (Math.hypot(bx - g.px, bz - g.pz) > 1.35) continue;
      for (let ins10 = 9; ins10 <= 27; ins10++) {
        const ins = ins10 * 0.01; const x = bx + nx * ins, z = bz + nz * ins;
        const { pen } = _spotPen(x, z, zones.rects, zones.circles, others);
        if (pen > 0) continue;
        const lat = (x - g.px) * (-rx) + (z - g.pz) * (-rz);            // + = to the player's left (awkward for the right hand)
        const c = Math.hypot(x - shx, z - shz) + Math.abs(delta) * 0.04 + ins * 0.25 + Math.max(0, lat + 0.05) * 0.55;
        if (!best || c < best.c) best = { c, x, z };
      }
    }
    if (!best) {                                   // relaxed fallback: pure nearest-edge inward spot
      const e = nearestEdge(i); const ins = 0.13;
      best = { x: e.ex + e.ux * ins, z: e.ez + e.uz * ins };
    }
    return { x: +best.x.toFixed(4), z: +best.z.toFixed(4) };
  };
  for (let i = 1; i < n; i++) bet[i] = place(i, 'bet');
  for (let i = 1; i < n; i++) res[i] = place(i, 'res');
  const out = { reserve: res, bet };
  _chipCache.set(n, out);
  return out;
}
export function reserveSpot(i, n) { const s = chipSpots(n).reserve[i]; return { x: s.x, z: s.z }; }
export function betSpot(i, n) { const s = chipSpots(n).bet[i]; return { x: s.x, z: s.z }; }

// --------------------------------------------------------- seated rest layout ---
export const REF_FWD = 0.15;
/**
 * Rest targets for a seated avatar (root-local "author" frame: root-local z minus bodyOffset, see engine.js).
 * arms = { L:{ sh:[x,y,z], reach }, R:{ sh:[...], reach } } — measured shoulder position in root-local at REF_FWD
 * (sway at 0.15) from the rig's IK calibration, and total arm length L1+L2.
 * Returns { forward, lean, yaw, bodyOffset, sides:{L:{T,dir,roll,pole}, R:{...}}, phase }.
 */
export function computeRestLayout({ px, pz, ry, n, arms, dealer = false, seed = 0 }) {
  const g = geomAt(px, pz);
  const fwd = dealer ? 0.15 : forwardFor(g);
  const bodyOffset = fwd - REF_FWD;
  const c = Math.cos(ry), s = Math.sin(ry);
  const w2l = (wx, wz) => { const dx = wx - px, dz = wz - pz; return [dx * c - dz * s, dx * s + dz * c]; };
  // pad band ellipse biased slightly to the outer (closer) half of the padded rail
  const pa = COL.padOut.a + 0.30 * (COL.padIn.a - COL.padOut.a);
  const pb = COL.padOut.b + 0.30 * (COL.padIn.b - COL.padOut.b);
  const pts = [];
  for (let k = 0; k < 360; k++) {
    const t = (k / 360) * Math.PI * 2; const l = w2l(pa * Math.sin(t), pb * Math.cos(t));
    if (l[1] > 0.18 && l[1] < 1.15 && Math.abs(l[0]) < 0.6) pts.push(l);
  }
  let anchor = [0, g.padOut + 0.30 * (g.padIn - g.padOut)];
  { let bd = 1e18; for (const p of pts) { const d = p[0] * p[0] + p[1] * p[1]; if (d < bd) { bd = d; anchor = p; } } }
  const pickNearX = (wantX) => {
    let bp = anchor, bd = 1e18;
    for (const p of pts) { const d = (p[0] - wantX) ** 2 + 0.25 * (p[1] - anchor[1]) ** 2; if (d < bd) { bd = d; bp = p; } }
    return bp;
  };
  const halfSep = 0.115;
  const tL = pickNearX(anchor[0] + halfSep), tR = pickNearX(anchor[0] - halfSep);
  const restY = COL.padTop + COL.wristR + 0.014;      // 0.928: wrist centre resting on the padded rail top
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
  const lever = 0.45;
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
      const T = targetFor(side), S = shoulder(side, lean);
      const d = Math.hypot(S[0] - T[0], S[1] - T[1], S[2] - T[2]);
      if (d > 0.89 * arms[side].reach) { ok = false; break; }
    }
    if (ok) break;
  }
  lean = Math.min(lean, 0.32);
  for (const side of ['L', 'R']) {
    const sg = side === 'L' ? 1 : -1;
    const T = targetFor(side);
    sides[side] = {
      T: [T[0], T[1], T[2] - bodyOffset],              // author frame (bodyOffset added back at solve time)
      dir: [-0.10 * sg, -0.02, 1.0],
      roll: sg * 0.0,
      pole: [sg * 0.55, 0.38, -0.12],       // elbows out & resting near rail-top height (forearm lies along the pad)
    };
  }
  return { forward: fwd, lean, yaw, bodyOffset, anchor, sides, phase: (seed * 0.37) % 1 };
}
