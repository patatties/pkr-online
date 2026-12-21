// PKR world — env props: sculpted club chairs, sofas, palms, bottles, glassware, ornate framed art,
// draped curtains, books, sconces, pendants. Geometry is written into a shared Builder (merged per material).
import * as THREE from '../../../vendor/three/three.module.js';
import {
  roundedRect, bevelBox, lathe, tube, ellipsePoints, ellipseTube, ellipseBand, TAU,
} from './kit.js';
import { artCanvas } from './tex.js';

// ---------------------------------------------------------------- helpers ----
export function squirclePoints(w, d, y, power = 5, count = 40) {
  const pts = [];
  for (let i = 0; i < count; i++) {
    const a = (i / count) * TAU, c = Math.cos(a), s = Math.sin(a);
    pts.push(new THREE.Vector3(Math.sign(c) * Math.pow(Math.abs(c), 2 / power) * w / 2, y, Math.sign(s) * Math.pow(Math.abs(s), 2 / power) * d / 2));
  }
  return pts;
}
export function pipingLoop(w, d, y, r = 0.008, power = 5, count = 36, radial = 6) {
  return tube(squirclePoints(w, d, y, power, count), r, radial, { closed: true, tubular: count * 2 });
}
// stitch dashes along a rounded loop (returns list of small boxes for merged 'stitch' material)
export function stitchLoop(b, mat, w, d, y, power = 5, count = 26, len = 0.02, th = 0.0045) {
  for (let i = 0; i < count; i++) {
    const a = (i / count) * TAU, c = Math.cos(a), s = Math.sin(a);
    const px = Math.sign(c) * Math.pow(Math.abs(c), 2 / power) * w / 2;
    const pz = Math.sign(s) * Math.pow(Math.abs(s), 2 / power) * d / 2;
    if ((i & 1) === 0) b.add(new THREE.BoxGeometry(len, th, 0.007), mat, { x: px, y, z: pz, ry: -a + Math.PI / 2, cast: false, recv: false });
  }
}

// ------------------------------------------------------------ club chair -----
// Local space: faces +z (towards the table), seat centre at x=0,z=0, floor at y=0.
// M = { wood, leather, leatherD, stitch, brass, dark }
export function addClubChair(b, M, o = {}) {
  const s = o.scale ?? 1, wide = o.wide ?? 1;
  const X = (v) => (o.x || 0) + v * s, Y = (v) => (o.y || 0) + v * s, Z = (v) => (o.z || 0) + v * s;
  const ry = o.ry || 0;
  // rotate local offset into world
  const cs = Math.cos(ry), sn = Math.sin(ry);
  const P = (lx, ly, lz) => ({ x: (o.x || 0) + (lx * cs + lz * sn) * s, y: (o.y || 0) + ly * s, z: (o.z || 0) + (-lx * sn + lz * cs) * s });
  const A = (geo, mat, lx, ly, lz, rx = 0, rz = 0, extra = {}) => {
    const p = P(lx * wide, ly, lz);
    b.add(geo, mat, { x: p.x, y: p.y, z: p.z, rx, ry: ry + (extra.ry || 0), rz, sx: (extra.sx ?? 1) * s, sy: (extra.sy ?? 1) * s, sz: (extra.sz ?? 1) * s, cast: extra.cast, recv: extra.recv });
  };
  const M_ = { wood: M.wood, leather: M.leather, leatherD: M.leatherD || M.leather, stitch: M.stitch, brass: M.brass, dark: M.dark || M.wood };

  // --- turned legs + brass casters
  const legProf = [[0.021, 0], [0.030, 0.02], [0.024, 0.06], [0.034, 0.13], [0.020, 0.20], [0.028, 0.26], [0.031, 0.30], [0.026, 0.33]];
  const legGeo = lathe(legProf, 14);
  const casterWheel = new THREE.CylinderGeometry(0.031, 0.031, 0.02, 16);
  const casterFork = new THREE.BoxGeometry(0.036, 0.03, 0.045);
  for (const [lx, lz] of [[-0.245, 0.225], [0.245, 0.225], [-0.245, -0.215], [0.245, -0.215]]) {
    A(legGeo, M_.wood, lx, 0.075, lz);
    // caster: brass fork + dark wheel
    A(casterFork, M_.brass, lx, 0.086, lz, 0, 0, { sy: 0.8 });
    A(casterWheel, M_.dark, lx, 0.034, lz, 0, 0, { rz: Math.PI / 2 });
    A(new THREE.TorusGeometry(0.031, 0.006, 5, 16), M_.brass, lx, 0.034, lz, 0, 0, { ry: Math.PI / 2 });
    A(new THREE.SphereGeometry(0.026, 10, 8), M_.brass, lx, 0.075, lz, 0, 0, { sy: 0.7 });
  }
  // --- seat frame (timber rail with a moulded lip)
  A(bevelBox(0.64, 0.07, 0.62, 0.05, 0.014, 3, 2), M_.wood, 0, 0.415, 0);
  A(bevelBox(0.66, 0.026, 0.64, 0.05, 0.008, 3, 1), M_.wood, 0, 0.385, 0);
  // --- plump leather seat cushion, top pad, piping and saddle stitches
  A(bevelBox(0.56 * wide, 0.125, 0.55, 0.10, 0.032, 5, 3), M_.leather, 0, 0.495, 0.012);
  A(bevelBox(0.44 * wide, 0.04, 0.43, 0.12, 0.02, 5, 2), M_.leather, 0, 0.563, 0.012);
  A(pipingLoop(0.545 * wide, 0.535, 0.548, 0.0075, 5, 40, 6), M_.leatherD, 0, 0, 0.012);
  // stitches around the cushion top seam (merged, tiny)
  {
    const w = 0.515 * wide, d = 0.505, y = 0.558, n = 30, power = 5;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU, c = Math.cos(a), sn2 = Math.sin(a);
      const px = Math.sign(c) * Math.pow(Math.abs(c), 2 / power) * w / 2, pz = Math.sign(sn2) * Math.pow(Math.abs(sn2), 2 / power) * d / 2;
      const p = P(px, y, pz + 0.012);
      b.add(new THREE.BoxGeometry(0.018, 0.0045, 0.006), M_.stitch, { x: p.x, y: p.y, z: p.z, ry: ry - a + Math.PI / 2, cast: false, recv: false, s });
    }
  }
  // --- reclined back (pivot 0.45 / -0.25, recline -0.115 rad)
  const tilt = -0.115, ct = Math.cos(tilt), st = Math.sin(tilt);
  const BP = (lx, up, lz) => P(lx * wide, 0.45 + up * ct - lz * st, -0.25 + up * st + lz * ct);
  const BA = (geo, mat, lx, up, lz, rx = 0, extra = {}) => {
    const p = BP(lx, up, lz);
    b.add(geo, mat, { x: p.x, y: p.y, z: p.z, rx: tilt + rx, ry, sx: (extra.sx ?? 1) * s, sy: (extra.sy ?? 1) * s, sz: (extra.sz ?? 1) * s, cast: extra.cast, recv: extra.recv });
  };
  // side stiles, crest rail and finials
  const stile = bevelBox(0.06, 0.66, 0.085, 0.024, 0.012, 3, 2);
  BA(stile, M_.wood, -0.285, 0.345, 0); BA(stile, M_.wood, 0.285, 0.345, 0);
  BA(bevelBox(0.66 * wide, 0.085, 0.10, 0.04, 0.016, 4, 2), M_.wood, 0, 0.725, 0.004);
  BA(bevelBox(0.5 * wide, 0.05, 0.085, 0.02, 0.01, 3, 1), M_.wood, 0, 0.675, 0.012);
  BA(new THREE.SphereGeometry(0.028, 12, 10), M_.brass, -0.285, 0.775, 0.004);
  BA(new THREE.SphereGeometry(0.028, 12, 10), M_.brass, 0.285, 0.775, 0.004);
  // padded back panel + channel tufting + buttons
  BA(bevelBox(0.52 * wide, 0.60, 0.11, 0.10, 0.03, 5, 3), M_.leather, 0, 0.36, 0.035);
  for (const cx of [-0.16, 0, 0.16]) BA(new THREE.CapsuleGeometry(0.072, 0.42, 5, 12), M_.leather, cx * wide, 0.36, 0.078, 0, { sz: 0.62 });
  BA(bevelBox(0.46 * wide, 0.10, 0.06, 0.03, 0.012, 3, 1), M_.leatherD, 0, 0.055, 0.062);
  for (const [bx, bu] of [[-0.08, 0.2], [0.08, 0.2], [-0.08, 0.53], [0.08, 0.53]]) BA(new THREE.SphereGeometry(0.014, 8, 6), M_.brass, bx, bu, 0.112, 0, { sx: 1, sy: 1, sz: 0.55 });
  // nail-head trim along the crest
  for (let k = 0; k < 9; k++) BA(new THREE.SphereGeometry(0.0105, 8, 6), M_.brass, -0.26 + k * 0.065, 0.69, 0.055, 0, { sz: 0.6, cast: false });
  // rolled arms (capsule rolls + front scroll + wooden posts)
  for (const sx of [-1, 1]) {
    const ax = sx * 0.315 * wide;
    // arm roll along z
    const p = P(ax, 0.70, 0.055), pr = P(ax, 0.70, 0.24);
    b.add(new THREE.CapsuleGeometry(0.058, 0.36, 5, 14), M_.leatherD, { x: p.x, y: p.y, z: p.z, rx: Math.PI / 2, ry, s });
    // arm front scroll cap (flattened brass button in the leather roll end)
    b.add(new THREE.SphereGeometry(0.04, 10, 8), M_.leatherD, { x: pr.x, y: pr.y, z: pr.z, ry, s, sz: 0.5 });
    // arm front post + side rail
    A(bevelBox(0.07, 0.25, 0.085, 0.022, 0.012, 3, 2), M_.wood, sx * 0.315, 0.56, 0.235);
    A(bevelBox(0.048, 0.15, 0.44, 0.02, 0.01, 3, 1), M_.leatherD, sx * 0.315, 0.505, -0.045);
    // arm nails
    for (let k = 0; k < 3; k++) A(new THREE.SphereGeometry(0.010, 8, 6), M_.brass, sx * 0.315, 0.66 - k * 0.07, 0.272, 0, 0, { sz: 0.6, cast: false });
  }
  // back legs rail
  A(bevelBox(0.56, 0.06, 0.05, 0.02, 0.01, 2, 1), M_.wood, 0, 0.37, -0.235);
}

// --------------------------------------------------------------- sofa --------
// Local space: length along x, faces +z, back at z=-0.46.
export function addSofa(b, M, o = {}) {
  const len = o.len ?? 2.7, s = o.scale ?? 1, ry = o.ry || 0, x = o.x || 0, z = o.z || 0;
  const cs = Math.cos(ry), sn = Math.sin(ry);
  const P = (lx, ly, lz) => ({ x: x + (lx * cs + lz * sn) * s, y: ly * s, z: z + (-lx * sn + lz * cs) * s });
  const A = (geo, mat, lx, ly, lz, rx = 0, extra = {}) => { const p = P(lx, ly, lz); b.add(geo, mat, { x: p.x, y: p.y, z: p.z, rx, ry: ry + (extra.ry || 0), rz: extra.rz || 0, sx: (extra.sx ?? 1) * s, sy: (extra.sy ?? 1) * s, sz: (extra.sz ?? 1) * s, cast: extra.cast, recv: extra.recv }); };
  const dark = M.leatherD || M.leather;
  // plinth base
  A(bevelBox(len, 0.24, 0.92, 0.06, 0.02, 3, 2), M.wood, 0, 0.27, 0);
  A(bevelBox(len - 0.06, 0.05, 0.94, 0.04, 0.012, 3, 1), M.leatherD || M.wood, 0, 0.405, 0.0);
  // turned legs
  const legProf = [[0.026, 0], [0.04, 0.03], [0.028, 0.08], [0.042, 0.14], [0.03, 0.16]];
  const leg = lathe(legProf, 14);
  for (const lx of [-len / 2 + 0.14, 0, len / 2 - 0.14]) for (const lz of [0.34, -0.34]) {
    A(leg, M.wood, lx, 0.055, lz); A(new THREE.CylinderGeometry(0.032, 0.032, 0.022, 14), M.brass, lx, 0.024, lz, 0, { rz: Math.PI / 2 });
  }
  // seat cushions (3 for long sofa, 2 otherwise)
  const n = o.cushions ?? (len > 2.3 ? 3 : 2);
  const cw = (len - 0.36) / n;
  for (let i = 0; i < n; i++) {
    const cx = -len / 2 + 0.18 + cw * (i + 0.5);
    A(bevelBox(cw - 0.03, 0.16, 0.68, 0.10, 0.042, 6, 3), M.leather, cx, 0.50, 0.075);
    A(bevelBox(cw - 0.16, 0.045, 0.54, 0.11, 0.022, 6, 2), M.leather, cx, 0.575, 0.075);
    A(pipingLoop(cw - 0.05, 0.66, 0.548, 0.0075, 5, 36, 6), dark, cx, 0, 0.075);
    for (let k = 0; k < 14; k++) {
      const a = (k / 14) * TAU, c = Math.cos(a), sn2 = Math.sin(a);
      const px = cx + Math.sign(c) * Math.pow(Math.abs(c), 2 / 5) * (cw - 0.07) / 2, pz = 0.075 + Math.sign(sn2) * Math.pow(Math.abs(sn2), 2 / 5) * 0.325;
      const p = P(px, 0.558, pz);
      b.add(new THREE.BoxGeometry(0.02, 0.0045, 0.006), M.stitch, { x: p.x, y: p.y, z: p.z, ry: ry - a + Math.PI / 2, cast: false, recv: false, s });
    }
    // back cushion
    A(bevelBox(cw - 0.04, 0.46, 0.17, 0.10, 0.05, 6, 3), M.leather, cx, 0.84, -0.235, -0.17);
    for (const bx of [-0.12, 0.12]) for (const by of [0.74, 0.94]) A(new THREE.SphereGeometry(0.016, 8, 6), dark, cx + bx * (cw / 0.8), by, -0.17, 0, { sz: 0.5 });
  }
  // back frame + padded top roll
  A(bevelBox(len, 0.7, 0.16, 0.07, 0.03, 4, 2), M.leather, 0, 0.78, -0.44, -0.10);
  A(new THREE.CapsuleGeometry(0.085, len - 0.34, 5, 14), M.leather, 0, 1.125, -0.50, -0, { rz: Math.PI / 2 });
  // rolled arms
  for (const sx of [-1, 1]) {
    const ax = sx * (len / 2 - 0.02);
    A(bevelBox(0.16, 0.58, 0.9, 0.06, 0.03, 4, 2), M.leather, ax, 0.62, -0.0);
    A(new THREE.CapsuleGeometry(0.10, 0.72, 5, 16), M.leather, ax, 0.92, 0.0, Math.PI / 2);
    A(new THREE.SphereGeometry(0.10, 16, 12), M.leather, ax, 0.92, 0.36);
    // nail heads along arm front
    for (let k = 0; k < 5; k++) A(new THREE.SphereGeometry(0.011, 8, 6), M.brass, ax, 0.55 + k * 0.085, 0.455, 0, { sz: 0.6, cast: false });
  }
  // scatter cushions (accent fabrics)
  if (M.accent) {
    A(bevelBox(0.42, 0.42, 0.15, 0.13, 0.055, 6, 3), M.accent, -len * 0.28, 0.78, -0.02, -0.32, { ry: 0.25, rz: 0.06 });
    A(bevelBox(0.40, 0.40, 0.15, 0.13, 0.055, 6, 3), M.accent2 || M.accent, len * 0.30, 0.77, -0.02, -0.3, { ry: -0.22, rz: -0.05 });
  }
  if (o.throw) A(bevelBox(0.5, 0.06, 0.7, 0.05, 0.02, 4, 2), o.throw, len * 0.12, 0.61, 0.08, 0, { ry: 0.08 });
}

// --------------------------------------------------------------- plants ------
export function leafGeo(len = 0.5, wid = 0.14, arch = 0.18, fold = 0.035, segL = 10, segW = 6, o = {}) {
  // Curved, cupped leaf blade with a midrib ridge, tip droop and optional twist/side sweep.
  // opts: cup (cross-section cup depth), twist (rad along length), rib (midrib ridge), serrate (leaflet
  // notches for palm fronds), bend (sideways sweep), tip (extra tip curl).
  const P = [], U = [], I = [];
  const cup = o.cup ?? 0.55, twist = o.twist ?? 0, rib = o.rib ?? 0.22, serrate = o.serrate ?? 0, bend = o.bend ?? 0, tip = o.tip ?? 0.45;
  for (let i = 0; i <= segL; i++) {
    const t = i / segL;
    // outline: rounded base, widest around 35%, long pointed tip; alternating rows narrow for palm leaflets
    let w = wid * Math.sin(Math.pow(t, 0.66) * Math.PI) * (1 - t * 0.2);
    if (serrate && i > 0 && i < segL) w *= i % 2 ? (1 - serrate) : 1;
    if (w < 1e-4) w = 1e-4;
    const zArch = -arch * len * (0.22 * t + 0.78 * Math.pow(t, 1.7) + tip * Math.pow(t, 4.5));
    const sweep = bend * len * t * t;
    const th = twist * t, ct = Math.cos(th), st = Math.sin(th);
    for (let j = 0; j <= segW; j++) {
      const v = j / segW - 0.5, nv = v * 2;
      const yv = nv * w;
      const cupZ = fold * cup * (1 - nv * nv) * (0.35 + 0.65 * Math.sin(Math.PI * Math.min(1, t * 1.15)))
        - fold * 0.5 * nv * nv * (0.25 + 0.75 * t)
        + fold * rib * Math.exp(-nv * nv * 30);
      P.push(t * len, yv * ct - cupZ * st + sweep, zArch + yv * st + cupZ * ct);
      U.push(t, v + 0.5);
    }
  }
  for (let i = 0; i < segL; i++) for (let j = 0; j < segW; j++) {
    const a = i * (segW + 1) + j, b = a + segW + 1;
    I.push(a, b, a + 1, a + 1, b, b + 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
  g.setIndex(I); g.computeVertexNormals();
  return g;
}
export function addPlant(b, M, o) {
  const s = o.s ?? 1, x = o.x, z = o.z, style = o.style || 'palm';
  const potMat = o.potMat || M.pot, leafA = o.leafA || M.leafA, leafB = o.leafB || M.leafB, rim = o.rimMat || potMat, soil = o.soilMat || M.soil;
  const sy = o.y || 0, ls = o.leafScale || 1;
  const potProf = o.pot === 'urn'
    ? [[0.0, 0], [0.20, 0], [0.22, 0.02], [0.16, 0.10], [0.20, 0.26], [0.27, 0.42], [0.29, 0.50], [0.33, 0.53], [0.34, 0.56], [0.30, 0.58], [0.28, 0.56]]
    : [[0.0, 0], [0.17, 0], [0.19, 0.02], [0.23, 0.22], [0.245, 0.40], [0.26, 0.43], [0.26, 0.46], [0.235, 0.46], [0.23, 0.43]];
  const potH = o.pot === 'urn' ? 0.58 : 0.46;
  b.add(lathe(potProf.map(([r, y]) => [r * s, y * s]), 28), potMat, { x, y: sy, z });
  b.add(new THREE.TorusGeometry(0.247 * s, 0.017 * s, 8, 30), rim, { x, y: sy + (o.pot === 'urn' ? 0.545 : 0.452) * s, z, rx: Math.PI / 2 });
  b.add(new THREE.CylinderGeometry(0.225 * s, 0.225 * s, 0.03 * s, 24), soil, { x, y: sy + (potH - 0.04) * s, z });
  const topY = sy + (potH - 0.03) * s;
  let s2 = 7919 + Math.round(x * 31 + z * 17);
  const rnd = () => { s2 = (s2 * 1664525 + 1013904223) >>> 0; return s2 / 4294967296; };
  if (style === 'palm') {
    // short trunk + many arching pinnate fronds: narrower, strongly cupped/curved blades with leaflet notches
    const trunkH = (0.42 + rnd() * 0.12) * s;
    const tp = [new THREE.Vector3(x, topY - 0.05 * s, z), new THREE.Vector3(x + 0.02 * s, topY + trunkH * 0.45, z - 0.015 * s), new THREE.Vector3(x - 0.015 * s, topY + trunkH, z + 0.02 * s)];
    b.add(tube(tp, 0.03 * s, 8, { tubular: 10 }), M.trunk || leafB, { cast: true });
    b.add(new THREE.SphereGeometry(0.052 * s, 12, 10), M.trunk || leafB, { x: tp[2].x, y: tp[2].y, z: tp[2].z, sy: 0.8 });
    const crown = tp[2];
    const fronds = 30 + Math.floor(rnd() * 6);
    for (let i = 0; i < fronds; i++) {
      const a = (i / fronds) * TAU + rnd() * 0.3;
      const upper = i % 3 !== 0;
      const tilt = upper ? 0.22 + rnd() * 0.46 : 0.94 + rnd() * 0.38;
      const len = (upper ? 0.6 + rnd() * 0.3 : 0.44 + rnd() * 0.22) * s * ls;
      const wid = (0.1 + rnd() * 0.045) * ls * s;
      const geo = leafGeo(len, wid, upper ? 0.5 : 0.36, 0.085 * s * ls, 13, 4, {
        cup: 0.72, twist: (rnd() < 0.5 ? 1 : -1) * (0.3 + rnd() * 0.35), rib: 0.3, serrate: 0.3,
        bend: (rnd() - 0.5) * 0.3, tip: 0.42,
      });
      b.add(geo, i % 2 ? leafA : leafB, { x: crown.x, y: crown.y, z: crown.z, ry: a, rz: -tilt, rx: (rnd() - 0.5) * 0.3, cast: true, recv: true });
    }
    // a few upright young spears in the centre
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * TAU + 0.4;
      const geo = leafGeo((0.34 + rnd() * 0.12) * s * ls, (0.075 + rnd() * 0.02) * ls * s, 0.24, 0.06 * s * ls, 10, 4, { cup: 0.8, twist: 0.4, rib: 0.3, serrate: 0.24, bend: 0.1, tip: 0.5 });
      b.add(geo, i % 2 ? leafB : leafA, { x: crown.x, y: crown.y, z: crown.z, ry: a, rz: -0.12 - rnd() * 0.2, rx: (rnd() - 0.5) * 0.2, cast: true, recv: true });
    }
  } else {
    // ficus: slender trunk + alternate oval leaves along the upper stem (cupped, curved, varied sizes)
    const trunkH = (0.75 + rnd() * 0.15) * s;
    const bend = 0.05 * s;
    const tp = [new THREE.Vector3(x, topY - 0.05 * s, z), new THREE.Vector3(x + bend, topY + trunkH * 0.4, z + 0.02 * s), new THREE.Vector3(x - bend * 0.5, topY + trunkH * 0.75, z - bend * 0.4), new THREE.Vector3(x + bend * 0.4, topY + trunkH, z + bend * 0.2)];
    b.add(tube(tp, 0.025 * s, 8, { tubular: 12 }), M.trunk || leafB, {});
    const n = 58;
    for (let i = 0; i < n; i++) {
      const t = 0.26 + (i / n) * 0.74;
      const a = i * 2.39996 + rnd() * 0.4;
      const py = topY + trunkH * t, pr = (1 - t * 0.55) * 0.034 * s;
      const px = x + Math.sin(t * 5) * bend * 0.5, pz = z + Math.cos(t * 4) * bend * 0.3;
      const len = (0.22 + rnd() * 0.1) * s * ls, wid = (0.088 + rnd() * 0.032) * s * ls;
      const geo = leafGeo(len, wid, 0.28, 0.045 * s * ls, 9, 4, { cup: 0.72, twist: (rnd() - 0.5) * 0.6, rib: 0.28, bend: (rnd() - 0.5) * 0.35, tip: 0.5 });
      b.add(geo, i % 2 ? leafA : leafB, { x: px + Math.cos(a) * pr, y: py, z: pz + Math.sin(a) * pr, ry: -a, rz: 0.32 + rnd() * 0.5, rx: (rnd() - 0.5) * 0.5, cast: true, recv: true });
    }
  }
  // contact blob is added by the room
}

// ------------------------------------------------------------- bottles -------
const BOTTLE_PROF = [
  [0.0, 0], [0.040, 0], [0.043, 0.006], [0.043, 0.155], [0.041, 0.18], [0.031, 0.205], [0.018, 0.225],
  [0.0145, 0.24], [0.0145, 0.295], [0.017, 0.30], [0.017, 0.312], [0.012, 0.315],
];
export function addBottle(b, M, o) {
  const h = o.h ?? 0.32, r = (o.r ?? 0.043) / 0.043, seg = o.seg ?? 16;
  const mat = o.mat;
  b.add(lathe(BOTTLE_PROF.map(([rr, y]) => [rr * r * (o.fat ?? 1), y * h / 0.315]), seg), mat, { x: o.x, y: o.y, z: o.z });
  if (o.labelMat) b.add(new THREE.CylinderGeometry(0.0435 * r * (o.fat ?? 1), 0.0435 * r * (o.fat ?? 1), 0.085 * h / 0.315, seg, 1, true), o.labelMat, { x: o.x, y: o.y + 0.095 * h / 0.315, z: o.z, openEnded: true });
  if (o.capMat) b.add(new THREE.CylinderGeometry(0.0175 * r, 0.0185 * r, 0.024, 12), o.capMat, { x: o.x, y: o.y + 0.322 * h / 0.315, z: o.z });
}
export function addGlass(b, M, o) {
  const kind = o.kind || 'tumbler', x = o.x, y = o.y, z = o.z, mat = o.mat || M.glass, liq = o.liquidMat;
  if (kind === 'wine') {
    const prof = [[0, 0], [0.032, 0], [0.034, 0.004], [0.006, 0.012], [0.005, 0.075], [0.013, 0.09], [0.034, 0.115], [0.038, 0.16], [0.036, 0.205], [0.033, 0.21]];
    b.add(lathe(prof, 16), mat, { x, y, z, cast: false, recv: false });
    if (liq) b.add(lathe([[0, 0.1], [0.031, 0.112], [0.034, 0.16], [0.032, 0.178]], 14), liq, { x, y, z, cast: false, recv: false });
  } else if (kind === 'coupe') {
    const prof = [[0, 0], [0.034, 0], [0.036, 0.004], [0.006, 0.014], [0.006, 0.085], [0.02, 0.095], [0.05, 0.115], [0.056, 0.16], [0.052, 0.17]];
    b.add(lathe(prof, 18), mat, { x, y, z, cast: false, recv: false });
    if (liq) b.add(lathe([[0, 0.115], [0.048, 0.125], [0.047, 0.158]], 16), liq, { x, y, z, cast: false, recv: false });
  } else {
    const prof = [[0, 0], [0.032, 0], [0.034, 0.005], [0.041, 0.1], [0.042, 0.105], [0.039, 0.105], [0.0365, 0.02], [0.03, 0.014], [0, 0.014]];
    b.add(lathe(prof, 16), mat, { x, y, z, cast: false, recv: false });
    if (liq) b.add(new THREE.CylinderGeometry(0.0355, 0.032, 0.045, 16), liq, { x, y: y + 0.038, z, cast: false, recv: false });
  }
}

// ---------------------------------------------------------- ornate picture ---
export function addPicture(parent, M, o) {
  // Frame + mat are merged later into the room builder; the art plane is its own mesh (unique map).
  const b = o.builder, w = o.w, h = o.h, x = o.x, y = o.y, z = o.z, ry = o.ry || 0;
  const frame = o.frameMat || o.builderMat || null, gold = o.goldMat || frame, matCol = o.matMat || frame;
  const g = new THREE.Group(); g.position.set(x, y, z); g.rotation.y = ry; parent.add(g);
  // frame parts are added in world space through the builder when available, else as meshes
  const local = (geo, mat, lx, ly, lz, rx = 0, rz = 0, extra = {}) => {
    if (b) {
      const cs = Math.cos(ry), sn = Math.sin(ry);
      b.add(geo, mat, { x: x + (lx * cs + lz * sn), y: y + ly, z: z + (-lx * sn + lz * cs), rx, ry: ry + (extra.ry || 0), rz, cast: extra.cast, recv: extra.recv });
    } else {
      const m = new THREE.Mesh(geo, mat); m.position.set(lx, ly, lz); m.rotation.set(rx, extra.ry || 0, rz); m.castShadow = extra.cast !== false; m.receiveShadow = true; g.add(m);
    }
  };
  const prof = o.profile || 'classic';
  if (prof === 'classic') {
    local(bevelBox(w + 0.24, h + 0.24, 0.075, 0.025, 0.022, 3, 2), frame, 0, 0, 0);
    local(bevelBox(w + 0.14, h + 0.14, 0.085, 0.02, 0.015, 3, 2), frame, 0, 0, 0.004);
    local(bevelBox(w + 0.06, h + 0.06, 0.06, 0.01, 0.012, 2, 1), gold, 0, 0, 0.03);
  } else {
    // deco: stepped gold profiles
    local(bevelBox(w + 0.26, h + 0.26, 0.06, 0.015, 0.016, 2, 2), frame, 0, 0, 0);
    local(bevelBox(w + 0.16, h + 0.16, 0.075, 0.012, 0.012, 2, 1), gold, 0, 0, 0.008);
    local(bevelBox(w + 0.08, h + 0.08, 0.055, 0.008, 0.01, 2, 1), gold, 0, 0, 0.03);
  }
  // corner ornaments
  for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
    local(bevelBox(0.11, 0.11, 0.06, 0.03, 0.022, 3, 2), gold, sx * (w / 2 + 0.09), sy * (h / 2 + 0.09), 0.045, 0, 0, { ry: Math.PI / 4 * 0 , rx: 0 });
  }
  local(bevelBox(w - 0.01, h - 0.01, 0.03, 0.004, 0.004, 1, 1), matCol, 0, 0, 0.052);
  // art plane
  const art = M.art(o.kind, o.glow ?? 0.16);
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w - 0.09, h - 0.09), art);
  mesh.position.set(0, 0, 0.070);
  if (!b) { mesh.castShadow = false; }
  g.add(mesh);
  return g;
}

// -------------------------------------------------------------- curtains -----
// Wavy drape panel: grid surface hanging from yTop, facing +z (rotate via mesh.rotation.y).
export function curtainGeo(w, h, folds = 6, depth = 0.07, pinch = 0, seed = 1) {
  const segW = folds * 10, segH = 10, P = [], U = [], I = [];
  let s = seed >>> 0; const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const ph = rnd() * 6.28;
  for (let j = 0; j <= segH; j++) {
    const v = j / segH; // 0 bottom .. 1 top
    for (let i = 0; i <= segW; i++) {
      const u = i / segW; // 0..1 across
      const x = (u - 0.5) * w;
      // folds widen at bottom, gather toward the top; optional tie-back pinch in the middle
      const spread = 0.8 + 0.2 * (1 - v);
      let zz = Math.sin(u * folds * TAU + ph) * depth * (0.55 + 0.45 * (1 - v)) * spread;
      zz += Math.sin(u * folds * TAU * 0.5 + ph * 1.7 + v * 1.5) * depth * 0.35;
      if (pinch) { const p = Math.exp(-Math.pow((v - 0.36) / 0.16, 2)); zz *= (1 - pinch * p); }
      const y = v * h;
      P.push(x, y, zz); U.push(u * folds * 0.5, v);
    }
  }
  for (let j = 0; j < segH; j++) for (let i = 0; i < segW; i++) {
    const a = j * (segW + 1) + i, b2 = a + segW + 1;
    I.push(a, a + 1, b2, a + 1, b2 + 1, b2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
  g.setIndex(I); g.computeVertexNormals();
  return g;
}

// -------------------------------------------------------------- books --------
export function addBookRow(b, M, o) {
  // y = shelf top surface, books stand upward from y
  const w = o.w, x = o.x, y = o.y, z = o.z, ry = o.ry || 0, depth = o.depth ?? 0.17;
  const cols = ((o.mats || M.bookMats || [M.book1, M.book2, M.book3, M.book4, M.book5]).filter(Boolean));
  let s = (o.seed ?? 7) * 7919 >>> 0; const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const cs = Math.cos(ry), sn = Math.sin(ry);
  let px = -w / 2 + 0.02;
  while (px < w / 2 - 0.035) {
    const bw = 0.024 + rnd() * 0.034, bh = (o.maxH ?? 0.30) * (0.66 + rnd() * 0.34), bd = depth * (0.72 + rnd() * 0.26);
    const mat = cols[Math.floor(rnd() * cols.length)];
    const lx = px + bw / 2, lz = (rnd() - 0.5) * 0.025;
    const tilt = rnd() < 0.12 ? (rnd() - 0.5) * 0.16 : 0;
    b.add(bevelBox(bw, bh, bd, 0.004, 0.006, 1, 1), mat, { x: x + (lx * cs + lz * sn), y: y + bh / 2, z: z + (-lx * sn + lz * cs), ry, rz: tilt });
    // spine band (gold) on some books
    if (rnd() < 0.35) b.add(new THREE.BoxGeometry(bw * 0.8, 0.012, 0.004), o.goldMat || M.gold || cols[0], { x: x + ((lx + 0.004) * cs + (lz + bd / 2) * sn), y: y + bh * 0.78, z: z + (-(lx + 0.004) * sn + (lz + bd / 2) * cs), ry, rz: tilt, cast: false });
    px += bw + 0.003 + (rnd() < 0.08 ? 0.06 : 0);
  }
}

// -------------------------------------------------------------- sconce -------
export function addSconce(b, M, o) {
  const x = o.x, y = o.y, z = o.z, ry = o.ry || 0;
  const cs = Math.cos(ry), sn = Math.sin(ry);
  const P = (lx, ly, lz) => ({ x: x + lx * cs + lz * sn, y: y + ly, z: z - lx * sn + lz * cs });
  const gold = o.goldMat || M.brass || M.gold, shade = o.shadeMat || M.glowWarm || gold, arm = o.armMat || gold;
  const A = (geo, mat, lx, ly, lz, rx = 0, rz = 0) => { const p = P(lx, ly, lz); b.add(geo, mat, { x: p.x, y: p.y, z: p.z, rx, ry, rz, cast: false }); };
  // backplate with moulded edge
  A(bevelBox(0.16, 0.34, 0.035, 0.04, 0.012, 3, 2), gold, 0, 0, 0.018);
  A(bevelBox(0.09, 0.24, 0.05, 0.03, 0.01, 3, 1), gold, 0, 0, 0.032);
  A(new THREE.SphereGeometry(0.022, 10, 8), gold, 0, 0.0, 0.06);
  // scrolled arm
  const pts = [new THREE.Vector3(0, -0.04, 0.05), new THREE.Vector3(0, -0.12, 0.12), new THREE.Vector3(0, -0.11, 0.21), new THREE.Vector3(0, -0.02, 0.24)];
  const cpts = pts.map((p) => new THREE.Vector3(p.x, p.y, p.z));
  A(tube(cpts, 0.012, 8, { tubular: 14 }), arm, 0, 0, 0, 0, 0);
  // candle cup + shade (flared) + emissive bulb + crystal drop
  const bulbMat = o.bulbMat || M.glowBulb || M.gold, crystalMat = o.crystalMat || M.crystal || M.gold;
  A(lathe([[0.045, 0.0], [0.05, 0.012], [0.03, 0.03], [0.024, 0.055], [0.03, 0.06]], 16), gold, 0, -0.025, 0.235, 0.0, 0);
  A(lathe([[0.032, 0.055], [0.062, 0.10], [0.10, 0.20], [0.108, 0.225], [0.10, 0.233], [0.0, 0.23]], 18), shade, 0, -0.025, 0.235);
  A(new THREE.SphereGeometry(0.026, 12, 10), bulbMat, 0, 0.10, 0.235);
  A(new THREE.OctahedronGeometry(0.024, 0), crystalMat, 0, -0.12, 0.235, 0.3);
  // warm halo disc on the wall
  A(new THREE.CircleGeometry(0.30, 24), o.haloMat || M.haloWarm, -0.02, 0.16, 0.012);
}

// -------------------------------------------------------------- pendant ------
export function addPendant(b, M, o) {
  const x = o.x, z = o.z, topY = o.topY, drop = o.drop ?? 0.8;
  const yb = topY - drop;
  const style = o.style || 'dome';
  const metal = o.metalMat || M.brass || M.gold;
  const bulb = o.glowBulbMat || M.glowBulb || metal;
  // canopy + rod
  b.add(lathe([[0.0, 0.045], [0.02, 0.04], [0.05, 0.01], [0.055, 0.0], [0, 0.0]].map(([r, y]) => [r, y]), 16), metal, { x, y: topY - 0.045, z });
  b.add(new THREE.CylinderGeometry(0.008, 0.008, drop, 8), metal, { x, y: topY - drop / 2, z });
  if (style === 'globe') {
    b.add(new THREE.SphereGeometry(0.13, 22, 16), o.shadeMat || M.glowWarm || bulb, { x, y: yb, z, cast: false });
    b.add(lathe([[0.02, 0.0], [0.04, 0.02], [0.045, 0.07], [0.04, 0.09]], 14), metal, { x, y: yb + 0.11, z });
    b.add(new THREE.SphereGeometry(0.035, 12, 10), bulb, { x, y: yb, z, cast: false });
  } else if (style === 'shade') {
    // pleated fabric drum shade with brass cap & bottom ring
    const r0 = 0.16, r1 = 0.21, h = 0.24;
    b.add(lathe([[r1, 0], [r1 * 1.01, 0.02], [r0, h], [r0 * 0.5, h + 0.02], [0.02, h + 0.03]], 28), o.shadeMat || M.shadeFabric || M.glowWarm || bulb, { x, y: yb - h / 2, z, cast: false });
    b.add(new THREE.TorusGeometry(r1, 0.008, 6, 28), metal, { x, y: yb - h / 2, z, rx: Math.PI / 2, cast: false });
    b.add(new THREE.SphereGeometry(0.04, 12, 10), bulb, { x, y: yb - 0.02, z, cast: false });
  } else if (style === 'bar') {
    // brass dome over the bar counter
    b.add(lathe([[0.04, 0.2], [0.09, 0.17], [0.17, 0.09], [0.21, 0.02], [0.215, 0.0], [0.205, -0.005]], 24), o.shadeMat || metal, { x, y: yb - 0.03, z, cast: false });
    b.add(new THREE.CylinderGeometry(0.012, 0.012, 0.16, 10), metal, { x, y: yb + 0.1, z });
    b.add(new THREE.SphereGeometry(0.048, 14, 10), bulb, { x, y: yb - 0.012, z, cast: false });
  } else {
    // dome pendant
    const prof = [[0.03, 0.16], [0.07, 0.145], [0.13, 0.09], [0.175, 0.03], [0.185, 0.0], [0.176, -0.004], [0.16, 0.01]];
    b.add(lathe(prof, 24), o.shadeMat || metal, { x, y: yb, z });
    b.add(new THREE.SphereGeometry(0.05, 14, 12), bulb, { x, y: yb - 0.02, z, cast: false });
  }
}

// -------------------------------------------------------------- misc props ---
export function addVase(b, M, o) {
  const prof = o.prof || [[0, 0], [0.09, 0], [0.11, 0.03], [0.14, 0.12], [0.12, 0.24], [0.07, 0.31], [0.085, 0.35], [0.075, 0.36], [0.06, 0.35]];
  b.add(lathe(prof, 22), o.mat, { x: o.x, y: o.y, z: o.z, s: o.s ?? 1 });
}
export function addBooksStack(b, M, o) {
  const x = o.x, y = o.y, z = o.z, n = o.n ?? 3;
  const mats = o.mats || [M.book1, M.book3, M.book5];
  let yy = y;
  for (let i = 0; i < n; i++) {
    const w = 0.3 - i * 0.03, h = 0.045, d = 0.22 - i * 0.02;
    b.add(bevelBox(w, h, d, 0.008, 0.006, 2, 1), mats[i % mats.length], { x: x + (o.spread ?? 0) * (i - 1) * 0.5, y: yy + h / 2, z: z + (i % 2 ? 0.02 : -0.015), ry: (o.ry || 0) + (i - 1) * 0.16 });
    yy += h;
  }
  return yy - y;
}
export function addCandlestick(b, M, o) {
  const x = o.x, y = o.y, z = o.z, s = o.s ?? 1;
  b.add(lathe([[0, 0], [0.055, 0], [0.058, 0.012], [0.03, 0.028], [0.016, 0.05], [0.022, 0.10], [0.014, 0.15], [0.03, 0.165], [0.034, 0.175], [0.022, 0.18]], 16), o.mat || M.brass, { x, y, z, s });
  b.add(new THREE.CylinderGeometry(0.016, 0.018, 0.2 * s, 12), o.candleMat || M.candle || o.mat || M.brass, { x, y: y + 0.28 * s, z });
  b.add(new THREE.SphereGeometry(0.014, 8, 8), M.glowBulb || o.mat || M.brass, { x, y: y + 0.395 * s, z, sy: 1.6, cast: false });
}
export function addFruitBowl(b, M, o) {
  // shallow bowl with lathe profile + spheres
  const x = o.x, y = o.y, z = o.z, s = o.s ?? 1;
  b.add(lathe([[0, 0], [0.09, 0], [0.10, 0.006], [0.16, 0.05], [0.18, 0.085], [0.175, 0.088], [0.15, 0.055], [0.09, 0.015], [0, 0.012]], 24), o.mat || M.bowl, { x, y, z, s });
  const fruit = o.fruit || [[-0.06, 0.02, '#d9862e'], [0.05, -0.03, '#c93c3c'], [0.02, 0.06, '#e0b23c'], [-0.03, -0.06, '#6aa84a'], [0.0, 0.0, '#c9482e']];
  for (const [fx, fz, col] of fruit) {
    const mat = M.plain('fruit' + col, col, { rough: 0.5 });
    b.add(new THREE.SphereGeometry(0.048 * s, 14, 12), mat, { x: x + fx * s, y: y + (0.085 + (Math.abs(fx) + Math.abs(fz) < 0.04 ? 0.03 : 0)) * s, z: z + fz * s, sy: 0.92 });
  }
}
// --------------------------------------------------- background table + figures -----
// Low-poly seated/standing background figure (static, merged). Local frame: faces +z (towards the table),
// origin on the floor under the chair / feet. F = { cloth[], skin[], hair[], pants, shoe }
export function addBgFigure(b, F, o = {}) {
  const s = o.s ?? 1, x0 = o.x || 0, z0 = o.z || 0, ry = o.ry || 0, y0 = o.y || 0;
  const cs = Math.cos(ry), sn = Math.sin(ry);
  const A = (geo, mat, lx, ly, lz, rx = 0, rz = 0, extra = {}) => b.add(geo, mat, {
    x: x0 + (lx * cs + lz * sn) * s, y: y0 + ly * s, z: z0 + (-lx * sn + lz * cs) * s,
    ry: ry + (extra.ry || 0), rx, rz,
    sx: (extra.sx ?? 1) * s, sy: (extra.sy ?? 1) * s, sz: (extra.sz ?? 1) * s, cast: false, recv: false,
  });
  const P = (lx, ly, lz) => ({ x: x0 + (lx * cs + lz * sn) * s, y: y0 + ly * s, z: z0 + (-lx * sn + lz * cs) * s });
  const cloth = o.cloth, skin = o.skin, hair = o.hair, pants = o.pants || F.pants, shoe = o.shoe || F.shoe || pants;
  const lean = o.lean ?? 0.12;
  const standing = o.pose === 'stand';
  const base = standing ? 0.86 : 0.0;           // vertical shift of the upper body
  const RAW = (geo, mat) => b.add(geo, mat, { cast: false, recv: false });
  if (standing) {
    for (const sx of [-1, 1]) {
      const hip = P(sx * 0.095, 0.90, 0), knee = P(sx * 0.105, 0.48, 0.03), foot = P(sx * 0.11, 0.06, 0.02);
      RAW(tube([new THREE.Vector3(hip.x, hip.y, hip.z), new THREE.Vector3(knee.x, knee.y, knee.z), new THREE.Vector3(foot.x, foot.y, foot.z)], 0.082 * s, 8, { tubular: 8 }), pants);
      A(bevelBox(0.11, 0.07, 0.27, 0.03, 0.02, 2, 2), shoe, sx * 0.11, 0.035, 0.06, 0, 0, { ry: 0 });
    }
  } else {
    // lap / thighs (mostly under the table) + tucked shins
    A(bevelBox(0.34, 0.12, 0.34, 0.09, 0.03, 3, 2), pants, 0, 0.575, 0.13, 0.08);
    for (const sx of [-1, 1]) {
      const a = P(sx * 0.105, 0.56, 0.30), c = P(sx * 0.11, 0.10, 0.34);
      RAW(tube([new THREE.Vector3(a.x, a.y, a.z), new THREE.Vector3(c.x, c.y, c.z)], 0.075 * s, 7, { tubular: 4 }), pants);
    }
  }
  // torso (leaning slightly forward), shoulders, neck, head
  const ty = 0.80 + base, leanZ = standing ? 0.0 : 0.02;
  A(new THREE.CapsuleGeometry(0.162, 0.18, 4, 12), cloth, 0, ty, leanZ, lean, 0, { sx: 1.06, sz: 0.72 });
  A(new THREE.SphereGeometry(1, 14, 10), cloth, 0, 1.02 + base, 0.045 + (standing ? 0 : 0.03), lean, 0, { sx: 0.215, sy: 0.085, sz: 0.125 });
  A(new THREE.CylinderGeometry(0.050, 0.056, 0.10, 10), skin, 0, 1.09 + base, 0.065 + (standing ? 0 : 0.035), lean, 0);
  const hy = 1.215 + base, hz = 0.10 + (standing ? 0 : 0.06);
  A(new THREE.SphereGeometry(1, 16, 12), skin, 0, hy, hz, 0, 0, { sx: 0.100, sy: 0.122, sz: 0.105 });
  for (const sx of [-1, 1]) A(new THREE.SphereGeometry(1, 8, 6), skin, sx * 0.10, hy - 0.005, hz - 0.01, 0, 0, { sx: 0.02, sy: 0.032, sz: 0.022 });
  // hair (cap of hair + optional long hair / bun)
  A(new THREE.SphereGeometry(1, 14, 10), hair, 0, hy + 0.035, hz - 0.018, 0, 0, { sx: 0.106, sy: 0.096, sz: 0.112 });
  if (o.longHair) A(new THREE.SphereGeometry(1, 12, 10), hair, 0, hy - 0.09, hz - 0.055, 0, 0, { sx: 0.112, sy: 0.155, sz: 0.082 });
  if (o.bun) A(new THREE.SphereGeometry(1, 10, 8), hair, 0, hy + 0.135, hz - 0.035, 0, 0, { sx: 0.058, sy: 0.052, sz: 0.058 });
  // hat (cap with brim / beanie)
  if (o.hat === 'cap') {
    A(new THREE.SphereGeometry(1, 14, 10, 0, TAU, 0, Math.PI * 0.55), o.hatMat, 0, hy + 0.062, hz - 0.01, 0.06, 0, { sx: 0.112, sy: 0.078, sz: 0.115 });
    A(bevelBox(0.17, 0.014, 0.115, 0.05, 0.006, 2, 2), o.hatMat, 0, hy + 0.045, hz + 0.135, -0.10);
  } else if (o.hat === 'beanie') {
    A(new THREE.SphereGeometry(1, 14, 10, 0, TAU, 0, Math.PI * 0.60), o.hatMat, 0, hy + 0.055, hz - 0.015, 0, 0, { sx: 0.115, sy: 0.108, sz: 0.118 });
  }
  // arms: seated players rest their forearms on the rail; standing figures keep them relaxed at the sides
  for (const sx of [-1, 1]) {
    const sh = P(sx * 0.205, 1.005 + base, 0.045 + (standing ? 0 : 0.025));
    let el, hd, hdL;
    if (standing) {
      el = P(sx * 0.27, 0.78, 0.02); hd = P(sx * 0.27, 0.56, 0.06); hdL = [sx * 0.27, 0.56, 0.06];
    } else {
      const reach = o.reach ?? 0.48, ry2 = o.railY ?? 0.845;
      el = P(sx * 0.275, ry2 - 0.07, 0.22 + reach * 0.22);
      hd = P(sx * 0.185, ry2, reach - 0.015); hdL = [sx * 0.185, ry2 + 0.004, reach - 0.02];
    }
    RAW(tube([new THREE.Vector3(sh.x, sh.y, sh.z), new THREE.Vector3(el.x, el.y, el.z)], 0.058 * s, 8, { tubular: 4 }), cloth);
    RAW(tube([new THREE.Vector3(el.x, el.y, el.z), new THREE.Vector3(hd.x, hd.y, hd.z)], 0.044 * s, 8, { tubular: 4 }), skin);
    A(new THREE.SphereGeometry(1, 10, 8), skin, hdL[0], hdL[1], hdL[2], 0, 0, { sx: 0.048, sy: 0.032, sz: 0.06 });
  }
}

// Static low-poly background poker table with chairs, figures, chips and cards — merged per material with
// cast:false (far background; no shadow cost). mats: { rail, railTop, wood, woodD, felt, pip, card,
// chairSeat, chairD, stitch, brass, dark, chipA..chipD, skinA, skinB, hairA..hairC, cloth1..cloth5, pants, hatA, hatB }
export function addBackgroundTable(b, mats, o = {}) {
  const ox = o.x || 0, oz = o.z || 0, ry = o.ry || 0, s = o.s ?? 0.86;
  const s0 = o.seed || 1;
  let sd = (s0 * 2654435761) >>> 0; const rnd = () => { sd = (sd * 1664525 + 1013904223) >>> 0; return sd / 4294967296; };
  const cs = Math.cos(ry), sn = Math.sin(ry);
  const T = (lx, ly, lz) => ({ x: ox + (lx * cs + lz * sn) * s, y: ly * s, z: oz + (-lx * sn + lz * cs) * s });
  const A = (geo, mat, lx, ly, lz, extra = {}) => {
    if (geo.translate) geo = geo.clone();
    if (extra.preRx || extra.preRy) {
      if (extra.preRx) geo.rotateX(extra.preRx);
      if (extra.preRy) geo.rotateY(extra.preRy);
    }
    return b.add(geo, mat, {
      x: ox + (lx * cs + lz * sn) * s, y: ly * s, z: oz + (-lx * sn + lz * cs) * s,
      ry: ry + (extra.ry || 0), rx: extra.rx || 0, rz: extra.rz || 0,
      sx: (extra.sx ?? 1) * s, sy: (extra.sy ?? 1) * s, sz: (extra.sz ?? 1) * s, cast: false, recv: false,
    });
  };
  const aFelt = 1.24, bFelt = 0.62, aRail = 1.40, bRail = 0.76;
  const feltY = 0.76;
  // felt + padded rail + piping + wood trim + pedestal (all slightly simplified vs. the hero table)
  { const g = new THREE.CircleGeometry(1, 48); g.rotateX(-Math.PI / 2); A(g, mats.felt, 0, feltY, 0, { sx: aFelt, sz: bFelt }); }
  A(ellipseBand(aRail, bRail, aFelt + 0.005, bFelt + 0.005, 0.05, 0.012, 2, 44), mats.rail, 0, 0.762, 0, { sx: 1, sy: 1, sz: 1 });
  A(ellipseBand(aRail - 0.035, bRail - 0.035, aFelt + 0.040, bFelt + 0.040, 0.016, 0.014, 2, 44), mats.railTop, 0, 0.800, 0);
  A(ellipseTube(aRail - 0.088, bRail - 0.088, 0.818, 0.006, 44, 5), mats.pip, 0, 0, 0);
  A(ellipseBand(aRail - 0.02, bRail - 0.02, aRail - 0.085, bRail - 0.085, 0.042, 0.006, 2, 44), mats.woodD, 0, 0.700, 0);
  A(lathe([[0.60, 0], [0.55, 0.03], [0.20, 0.13], [0.15, 0.56], [0.27, 0.70], [0.0, 0.72]], 22), mats.wood, 0, 0, 0, { sx: 1.25, sz: 0.82 });
  // community cards + pot + button
  const cardGeo = new THREE.BoxGeometry(0.064, 0.002, 0.090);
  for (let k = 0; k < 5; k++) A(cardGeo, mats.card, (k - 2) * 0.105, feltY + 0.003, -0.20, { ry: (k - 2) * 0.03 });
  { const g = new THREE.CylinderGeometry(0.046, 0.046, 0.008, 14); A(g, mats.card, 0.34, feltY + 0.004, -0.30); }
  for (let k = 0; k < 3; k++) {
    const dx = [0, 0.10, -0.09][k], dz = [0, 0.05, 0.06][k];
    const cm = [mats.chipA, mats.chipB, mats.chipC][k];
    for (let j = 0; j < 4 + k; j++) A(new THREE.CylinderGeometry(0.036, 0.036, 0.0125, 12), cm, dx + (rnd() - 0.5) * 0.004, feltY + 0.012 + j * 0.0128, dz + (rnd() - 0.5) * 0.004);
  }
  // seats (5 per table by default), chairs, figures, stacks & hole cards
  const seats = o.seats || [0, 1.22, 2.30, -2.30, -1.22];
  const cloths = o.cloths || [mats.cloth1, mats.cloth2, mats.cloth3, mats.cloth4, mats.cloth5];
  const skins = [mats.skinA, mats.skinB], hairs = [mats.hairA, mats.hairB, mats.hairC];
  const chairMats = { wood: mats.wood, leather: mats.chairSeat, leatherD: mats.chairD, stitch: mats.stitch, brass: mats.brass, dark: mats.dark };
  const ea = 1.66, eb = 1.00;
  seats.forEach((th, i) => {
    const lx = ea * Math.sin(th), lz = eb * Math.cos(th);
    const dx = -lx, dz = -lz, dl = Math.hypot(dx, dz) || 1, fx = dx / dl, fz = dz / dl;
    const fry = Math.atan2(fx, fz);
    const wx = T(lx, 0, lz).x, wz = T(lx, 0, lz).z;
    // chair (sand club chair, 0.82 scale so 10 background chairs stay light)
    addClubChair(b, chairMats, { x: wx, z: wz, ry: ry + fry, scale: 0.82 * s });
    // distance from the seat anchor to the table rail along the facing ray (ray-ellipse)
    const Aq = (fx / aRail) ** 2 + (fz / bRail) ** 2, Bq = 2 * ((lx * fx) / (aRail * aRail) + (lz * fz) / (bRail * bRail));
    const Cq = (lx / aRail) ** 2 + (lz / bRail) ** 2 - 1, disc = Math.max(0, Bq * Bq - 4 * Aq * Cq);
    const reach = Math.max(0.30, (-Bq - Math.sqrt(disc)) / (2 * Aq));
    const cloth = cloths[i % cloths.length], skin = skins[(i + s0) % skins.length], hair = hairs[(i + s0 * 2) % hairs.length];
    const hatPick = ((i + s0) % 5 === 1) ? 'cap' : ((i + s0) % 7 === 4) ? 'beanie' : null;
    const figS = 0.86 * s * 1.02;
    const railY = (0.822 * s + 0.030) / figS;          // hand rest height on the (scaled) background rail
    addBgFigure(b, {}, {
      x: wx, z: wz, ry: ry + fry, s: figS,
      cloth, skin, hair, pants: mats.pants,
      pose: 'sit', lean: 0.10 + (i % 3) * 0.025, reach, railY,
      longHair: !hatPick && (i % 3 === 0), bun: !hatPick && (i % 4 === 2),
      hat: hatPick, hatMat: hatPick ? (hatPick === 'cap' ? mats.hatA : mats.hatB) : null,
    });
    // hole cards + two small chip stacks in front of each figure (on the felt)
    const cxp = lx + fx * (reach + 0.02), czp = lz + fz * (reach + 0.02);
    const px = Math.max(-aFelt + 0.18, Math.min(aFelt - 0.18, cxp - fx * 0.30)), pz = Math.max(-bFelt + 0.16, Math.min(bFelt - 0.16, czp - fz * 0.30));
    A(cardGeo, mats.card, px - 0.035, feltY + 0.003, pz, { ry: fry + 0.12 });
    A(cardGeo, mats.card, px + 0.035, feltY + 0.003, pz + 0.004, { ry: fry - 0.10 });
    const chipMat = [mats.chipA, mats.chipB, mats.chipC, mats.chipD][(i + s0) % 4];
    for (let k = 0; k < 2; k++) {
      const n = 2 + ((i + k * 2 + s0) % 4);
      const cx2 = px + (k ? 0.075 : -0.07) + fx * 0.07, cz2 = pz + (k ? -0.02 : 0.03) + fz * 0.07;
      for (let j = 0; j < n; j++) A(new THREE.CylinderGeometry(0.034, 0.034, 0.012, 12), k ? mats.chipD : chipMat, Math.max(-aFelt + 0.10, Math.min(aFelt - 0.10, cx2)), feltY + 0.011 + j * 0.0125, Math.max(-bFelt + 0.10, Math.min(bFelt - 0.10, cz2)));
    }
  });
  // one standing host near the far corner (optional)
  if (o.host) {
    const hl = T(o.host.x ?? -0.6, 0, o.host.z ?? 1.35);
    addBgFigure(b, {}, {
      x: hl.x, z: hl.z, ry: ry + (o.host.ry ?? 2.6), s: 0.90 * s, cloth: mats.cloth3, skin: mats.skinB, hair: mats.hairB, pants: mats.dark, pose: 'stand',
    });
  }
}

export { artCanvas, ellipseTube, ellipsePoints };
