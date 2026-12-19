// PKR world — procedural 3D humans (PKR-style avatars): sculpted heads, layered hair,
// tailored clothing, articulated arms/hands, seated/standing poses, actions, expressions,
// dealer outfit and speech/enote bubbles. Everything is generated with three.js geometry
// + vertex colours (smooth shading, baked AO) — no external art.
import * as THREE from '../../vendor/three/three.module.js';
import { AVATAR_PALETTE, EMOTE_BY_ID, normalizeAvatarConfig } from './avatarData.js';
import { mkCanvas, makeTex, drawBubble } from './textures.js';

/* ============================================================= colour utils = */
function parseRgb(c) {
  if (c.startsWith('#')) {
    const h = c.slice(1); const s = h.length === 3 ? h.split('').map((x) => x + x).join('') : h;
    return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
  }
  const m = c.match(/rgba?\(([^)]+)\)/);
  if (m) { const p = m[1].split(',').map(Number); return [p[0], p[1], p[2]]; }
  return [128, 128, 128];
}
function toHex(rgb) { return '#' + rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join(''); }
function mix(a, b, t) { const A = parseRgb(a), B = parseRgb(b); return toHex(A.map((v, i) => v + (B[i] - v) * t)); }
const lighten = (c, f) => mix(c, '#ffffff', f);
const darken = (c, f) => mix(c, '#000000', f);

const _linCache = new Map();
function C(hex) { // hex -> linear [r,g,b] (cached)
  let c = _linCache.get(hex);
  if (!c) { const k = new THREE.Color(hex); c = [k.r, k.g, k.b]; _linCache.set(hex, c); }
  return c;
}
const cmul = (c, k) => [c[0] * k, c[1] * k, c[2] * k];
const cmix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/* ============================================================== math helpers = */
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const sat = (x, a, b) => (x < a ? a : x > b ? b : x);
const smooth = (x) => { x = clamp01(x); return x * x * (3 - 2 * x); };
const gauss = (x, s) => { const t = x / s; return Math.exp(-t * t); };
const lerp = (a, b, t) => a + (b - a) * t;
function interpTable(tab, y) {
  // tab: [[y, ...vals]] ascending
  if (y <= tab[0][0]) return tab[0];
  const n = tab.length;
  if (y >= tab[n - 1][0]) return tab[n - 1];
  for (let i = 0; i < n - 1; i++) {
    const a = tab[i], b = tab[i + 1];
    if (y >= a[0] && y <= b[0]) {
      const t = (y - a[0]) / Math.max(1e-6, b[0] - a[0]);
      const out = [y];
      for (let k = 1; k < a.length; k++) out.push(a[k] + (b[k] - a[k]) * t);
      return out;
    }
  }
  return tab[n - 1];
}

/* ============================================================ geometry buffer = */
const IDENT = new THREE.Matrix4();
function mat(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = sx, sz = sx) {
  const m = new THREE.Matrix4();
  m.compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'XYZ')), new THREE.Vector3(sx, sy, sz));
  return m;
}
class Buf {
  constructor() { this.p = []; this.n = []; this.c = []; this.i = []; this.vc = 0; }
  // add a geometry with an optional transform matrix and colour (linear rgb array, hex string, or callback(lp, ln, wp))
  add(geo, matrix, color) {
    const pos = geo.attributes.position;
    let nor = geo.attributes.normal;
    if (!nor) { geo.computeVertexNormals(); nor = geo.attributes.normal; }
    const m = matrix || IDENT;
    const neg = m.determinant() < 0;
    const nm = new THREE.Matrix3().getNormalMatrix(m);
    const base = this.vc;
    const fn = typeof color === 'function';
    const keep = color == null && !!geo.attributes.color;
    const gcol = keep ? geo.attributes.color : null;
    const lin = (fn || keep) ? null : (Array.isArray(color) ? color : C(color));
    const v = new THREE.Vector3(), n = new THREE.Vector3(), lp = new THREE.Vector3(), ln = new THREE.Vector3();
    for (let k = 0, cnt = pos.count; k < cnt; k++) {
      lp.fromBufferAttribute(pos, k); ln.fromBufferAttribute(nor, k);
      v.copy(lp).applyMatrix4(m);
      n.copy(ln).applyMatrix3(nm).normalize();
      this.p.push(v.x, v.y, v.z); this.n.push(n.x, n.y, n.z);
      if (fn) { const c = color(lp, ln, v); this.c.push(c[0], c[1], c[2]); }
      else if (keep) this.c.push(gcol.getX(k), gcol.getY(k), gcol.getZ(k));
      else this.c.push(lin[0], lin[1], lin[2]);
    }
    const idx = geo.index;
    const ic = idx ? idx.count : pos.count;
    for (let k = 0; k < ic; k += 3) {
      const a = base + (idx ? idx.getX(k) : k), b = base + (idx ? idx.getX(k + 1) : k + 1), c2 = base + (idx ? idx.getX(k + 2) : k + 2);
      if (neg) this.i.push(a, c2, b); else this.i.push(a, b, c2);
    }
    this.vc += pos.count;
    return this;
  }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setIndex(this.vc > 65535 ? new THREE.Uint32BufferAttribute(this.i, 1) : new THREE.Uint16BufferAttribute(this.i, 1));
    g.computeBoundingSphere(); g.computeBoundingBox();
    g.userData.own = true;
    return g;
  }
  mesh(material, name) {
    const m = new THREE.Mesh(this.build(), material);
    m.castShadow = true; m.receiveShadow = true;
    if (name) m.name = name;
    return m;
  }
}

/* ======================================================== geometry primitives = */
const TPL = new Map();
function tpl(key, fn) { let g = TPL.get(key); if (!g) { g = fn(); TPL.set(key, g); } return g; }
const SPH = (r = 1, w = 16, h = 12) => tpl(`s|${r}|${w}|${h}`, () => new THREE.SphereGeometry(r, w, h));
const CYL = (rt, rb, h, seg = 14, open = false) => tpl(`c|${rt}|${rb}|${h}|${seg}|${open}`, () => new THREE.CylinderGeometry(rt, rb, h, seg, 1, open));
const BOX = (w, h, d) => tpl(`b|${w}|${h}|${d}`, () => new THREE.BoxGeometry(w, h, d));
const TOR = (R, t, arc = Math.PI * 2, rs = 8, ts = 20) => tpl(`t|${R}|${t}|${arc}|${rs}|${ts}`, () => new THREE.TorusGeometry(R, t, rs, ts, arc));
const CONE = (r, h, seg = 12) => tpl(`k|${r}|${h}|${seg}`, () => new THREE.ConeGeometry(r, h, seg));

function _finish(pos, idx) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}
// generic parametric surface: fn(u, v, outVector3), u around (closed by default), v 0..1
function paramGeo(nu, nv, fn, opt = {}) {
  const closedU = opt.closedU !== false;
  const cols = closedU ? nu : nu + 1;
  const pos = [], idx = [];
  const t = new THREE.Vector3();
  for (let iv = 0; iv <= nv; iv++) {
    const v = iv / nv;
    for (let iu = 0; iu < cols; iu++) {
      fn(cols === nu ? iu / nu : iu / nu, v, t);
      pos.push(t.x, t.y, t.z);
    }
  }
  for (let iv = 0; iv < nv; iv++) for (let iu = 0; iu < nu; iu++) {
    const a = iv * cols + iu, b = iv * cols + ((iu + 1) % cols), c = (iv + 1) * cols + iu, d = (iv + 1) * cols + ((iu + 1) % cols);
    if (opt.flip) idx.push(a, c, b, b, c, d); else idx.push(a, b, c, b, d, c);
  }
  return _finish(pos, idx);
}
// lofted superellipse body/section stack: sections [{y, w, d, x, z, e}] (y ascending)
function loftGeo(sections, opt = {}) {
  const seg = opt.seg || 16, e0 = opt.e ?? 0.85;
  const secs = sections.slice().sort((a, b) => a.y - b.y);
  const rings = secs.length, pos = [], idx = [];
  for (let r = 0; r < rings; r++) {
    const s = secs[r]; const e = s.e ?? e0;
    for (let j = 0; j < seg; j++) {
      const a = (j / seg) * Math.PI * 2;
      const c = Math.cos(a), sn = Math.sin(a);
      pos.push((s.x || 0) + s.w * Math.sign(sn) * Math.pow(Math.abs(sn), e), s.y, (s.z || 0) + s.d * Math.sign(c) * Math.pow(Math.abs(c), e));
    }
  }
  for (let r = 0; r < rings - 1; r++) for (let j = 0; j < seg; j++) {
    const a = r * seg + j, b = r * seg + ((j + 1) % seg), c = (r + 1) * seg + j, d = (r + 1) * seg + ((j + 1) % seg);
    idx.push(a, b, c, b, d, c);
  }
  if (opt.capBot !== false) {
    const s = secs[0]; const c0 = pos.length / 3; pos.push(s.x || 0, s.y, s.z || 0);
    for (let j = 0; j < seg; j++) idx.push(c0, (j + 1) % seg, j);
  }
  if (opt.capTop !== false) {
    const s = secs[rings - 1]; const c0 = pos.length / 3; pos.push(s.x || 0, s.y, s.z || 0);
    const base = (rings - 1) * seg;
    for (let j = 0; j < seg; j++) idx.push(c0, base + j, base + ((j + 1) % seg));
  }
  return _finish(pos, idx);
}
// tapered limb loft along -y with rounded ends: from y = +cap down to y = -len
function limbGeo(rTop, rBot, len, opt = {}) {
  const zs = opt.zs ?? 0.95, bulge = opt.bulge || 0, bpos = opt.bpos ?? 0.25, cap = opt.cap ?? 0.035, n = opt.n || 6;
  const secs = [];
  secs.push({ y: cap, w: rTop * 0.68, d: rTop * 0.68 * zs });
  secs.push({ y: cap * 0.45, w: rTop * 0.93, d: rTop * 0.93 * zs });
  secs.push({ y: 0, w: rTop, d: rTop * zs });
  for (let i = 1; i <= n; i++) {
    const t = i / n, y = -len * t;
    let r = lerp(rTop, rBot, t);
    if (bulge) r += bulge * Math.exp(-Math.pow((t - bpos) / 0.28, 2));
    secs.push({ y, w: r, d: r * zs });
  }
  secs.push({ y: -len - cap * 0.35, w: rBot * 0.84, d: rBot * 0.84 * zs });
  return loftGeo(secs, { seg: opt.seg || 14, e: opt.e ?? 0.9 });
}
// swept tube along a polyline with per-station radii (elliptical cross-section via sx, sy)
function sweepGeo(pts, radii, opt = {}) {
  const seg = opt.seg || 8, sx = opt.sx ?? 1, sy = opt.sy ?? 1;
  const n = pts.length, pos = [], idx = [];
  const P = pts.map((p) => (p.isVector3 ? p : new THREE.Vector3(p[0], p[1], p[2])));
  const ref = opt.ref ? new THREE.Vector3(opt.ref[0], opt.ref[1], opt.ref[2]) : new THREE.Vector3(0, 0, 1);
  let u = null, v = null;
  for (let i = 0; i < n; i++) {
    const t = new THREE.Vector3();
    if (opt.closed) t.subVectors(P[(i + 1) % n], P[(i + n - 1) % n]).normalize();
    else if (i === 0) t.subVectors(P[1], P[0]).normalize();
    else if (i === n - 1) t.subVectors(P[n - 1], P[n - 2]).normalize();
    else t.subVectors(P[i + 1], P[i - 1]).normalize();
    if (opt.fixedRef) {
      u = new THREE.Vector3().crossVectors(ref, t); if (u.lengthSq() < 1e-9) u.set(1, 0, 0); u.normalize();
      v = new THREE.Vector3().crossVectors(t, u).normalize();
    } else if (!u) {
      const r = ref.clone(); if (Math.abs(r.dot(t)) > 0.9) r.set(1, 0, 0);
      u = new THREE.Vector3().crossVectors(r, t).normalize();
      v = new THREE.Vector3().crossVectors(t, u).normalize();
    } else {
      v = new THREE.Vector3().crossVectors(t, u).normalize();
      u = new THREE.Vector3().crossVectors(v, t).normalize();
    }
    const r = Array.isArray(radii) ? radii[i] : radii;
    for (let j = 0; j < seg; j++) {
      const a = (j / seg) * Math.PI * 2, ca = Math.cos(a) * r * sx, sa = Math.sin(a) * r * sy;
      pos.push(P[i].x + u.x * ca + v.x * sa, P[i].y + u.y * ca + v.y * sa, P[i].z + u.z * ca + v.z * sa);
    }
  }
  for (let i = 0; i < (opt.closed ? n : n - 1); i++) {
    const r0 = i * seg, r1 = ((i + 1) % n) * seg;
    for (let j = 0; j < seg; j++) {
      const a = r0 + j, b = r0 + ((j + 1) % seg), c = r1 + j, d = r1 + ((j + 1) % seg);
      idx.push(a, b, c, b, d, c);
    }
  }
  if (!opt.closed && opt.cap !== false) {
    const c0 = pos.length / 3; pos.push(P[0].x, P[0].y, P[0].z);
    for (let j = 0; j < seg; j++) idx.push(c0, (j + 1) % seg, j);
    const last = (n - 1) * seg; const c1 = pos.length / 3; pos.push(P[n - 1].x, P[n - 1].y, P[n - 1].z);
    for (let j = 0; j < seg; j++) idx.push(c1, last + j, last + ((j + 1) % seg));
  }
  return _finish(pos, idx);
}
// solid patch from a grid of points (rows[v][u]) with thickness
function patchGeo(rows, opt = {}) {
  const nv = rows.length, nu = rows[0].length, th = opt.thick ?? 0.006;
  const closedU = !!opt.closedU;
  const P = rows.map((r) => r.map((p) => (p.isVector3 ? p.clone() : new THREE.Vector3(p[0], p[1], p[2]))));
  const N = [];
  for (let v = 0; v < nv; v++) {
    N.push([]);
    for (let u = 0; u < nu; u++) {
      const u0 = closedU ? (u + nu - 1) % nu : Math.max(0, u - 1), u1 = closedU ? (u + 1) % nu : Math.min(nu - 1, u + 1);
      const v0 = Math.max(0, v - 1), v1 = Math.min(nv - 1, v + 1);
      const du = new THREE.Vector3().subVectors(P[v][u1], P[v][u0]);
      const dv = new THREE.Vector3().subVectors(P[v1][u], P[v0][u]);
      const n = new THREE.Vector3().crossVectors(du, dv);
      if (n.lengthSq() < 1e-12) n.set(0, 0, 1);
      N[v].push(n.normalize());
    }
  }
  const cols = closedU ? nu : nu;
  const pos = [], idx = [];
  const pushSurf = (sign) => {
    const base = pos.length / 3;
    for (let v = 0; v < nv; v++) for (let u = 0; u < nu; u++) {
      const p = P[v][u], n = N[v][u];
      pos.push(p.x + n.x * th * 0.5 * sign, p.y + n.y * th * 0.5 * sign, p.z + n.z * th * 0.5 * sign);
    }
    for (let v = 0; v < nv - 1; v++) for (let u = 0; u < cols - (closedU ? 0 : 1); u++) {
      const u1 = (u + 1) % cols;
      const a = base + v * cols + u, b = base + v * cols + u1, c = base + (v + 1) * cols + u, d = base + (v + 1) * cols + u1;
      if (sign > 0) idx.push(a, c, b, b, c, d); else idx.push(a, b, c, b, d, c);
    }
    return base;
  };
  // orient: outer surface must face along +N -> test winding by construction: du x dv = N -> (a,b,c)=(u,v) gives du x dv
  const b0 = pos.length / 3;
  for (let v = 0; v < nv; v++) for (let u = 0; u < nu; u++) {
    const p = P[v][u], n = N[v][u];
    pos.push(p.x + n.x * th * 0.5, p.y + n.y * th * 0.5, p.z + n.z * th * 0.5);
  }
  for (let v = 0; v < nv - 1; v++) for (let u = 0; u < cols - (closedU ? 0 : 1); u++) {
    const u1 = (u + 1) % cols;
    const a = b0 + v * cols + u, b = b0 + v * cols + u1, c = b0 + (v + 1) * cols + u, d = b0 + (v + 1) * cols + u1;
    idx.push(a, b, c, b, d, c);
  }
  const b1 = pos.length / 3;
  for (let v = 0; v < nv; v++) for (let u = 0; u < nu; u++) {
    const p = P[v][u], n = N[v][u];
    pos.push(p.x - n.x * th * 0.5, p.y - n.y * th * 0.5, p.z - n.z * th * 0.5);
  }
  for (let v = 0; v < nv - 1; v++) for (let u = 0; u < cols - (closedU ? 0 : 1); u++) {
    const u1 = (u + 1) % cols;
    const a = b1 + v * cols + u, b = b1 + v * cols + u1, c = b1 + (v + 1) * cols + u, d = b1 + (v + 1) * cols + u1;
    idx.push(a, c, b, b, c, d);
  }
  // rim: stitch boundary (top/bottom rows and left/right cols if open)
  const rim = (arr) => { // arr: list of [v,u] boundary points in order
    for (let k = 0; k < arr.length - 1; k++) {
      const [v0, u0] = arr[k], [v1, u1] = arr[k + 1];
      const o0 = b0 + v0 * cols + u0, o1 = b0 + v1 * cols + u1, i0 = b1 + v0 * cols + u0, i1 = b1 + v1 * cols + u1;
      idx.push(o0, i0, o1, o1, i0, i1);
    }
  };
  const top = [], bot = [], left = [], right = [];
  for (let u = 0; u < nu; u++) { top.push([0, u]); bot.push([nv - 1, nu - 1 - u]); }
  rim(top); rim(bot);
  if (!closedU) {
    for (let v = 0; v < nv; v++) { left.push([nv - 1 - v, 0]); right.push([v, nu - 1]); }
    rim(left); rim(right);
  }
  void pushSurf;
  return _finish(pos, idx);
}

/* ================================================================ materials == */
const MATS = {
  skin: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.56, metalness: 0.0 }),
  body: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.80, metalness: 0.0 }),
  hair: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.48, metalness: 0.02, side: THREE.DoubleSide }),
  gloss: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.22, metalness: 0.05 }),
  metal: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.30, metalness: 0.85 }),
  lens: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.08, metalness: 0.1, transparent: true, opacity: 0.35, depthWrite: false }),
};

/* ================================================================== tables === */
const DIM = {
  m: {
    shoulderX: 0.150, shoulderY: 0.346, upperArm: 0.262, foreArm: 0.232,
    armR: [0.056, 0.050, 0.044, 0.042, 0.046, 0.039, 0.031], // shoulder, upper mid, elbow, elbow(fore), fore bulge, fore mid, wrist
    hipX: 0.086, thigh: 0.42, shin: 0.405, thighR: [0.084, 0.078, 0.060], shinR: [0.054, 0.058, 0.038],
    handS: 0.96, neckR: 0.044, footL: 0.255, torso: 1.0,
  },
  f: {
    shoulderX: 0.126, shoulderY: 0.338, upperArm: 0.242, foreArm: 0.218,
    armR: [0.047, 0.042, 0.037, 0.035, 0.038, 0.032, 0.026],
    hipX: 0.086, thigh: 0.40, shin: 0.425, thighR: [0.083, 0.076, 0.057], shinR: [0.050, 0.053, 0.034],
    handS: 0.885, neckR: 0.039, footL: 0.232, torso: 0.92,
  },
};

// torso cross sections: [y, halfWidth, halfDepth, zCentre] relative to spine pivot
const TORSO = {
  m: [
    [-0.090, 0.158, 0.104, 0.006], [-0.020, 0.145, 0.094, 0.004], [0.060, 0.145, 0.097, 0.006],
    [0.150, 0.155, 0.105, 0.008], [0.235, 0.167, 0.111, 0.010], [0.305, 0.175, 0.107, 0.004],
    [0.352, 0.170, 0.095, 0.000], [0.392, 0.138, 0.083, -0.004], [0.418, 0.090, 0.069, -0.006], [0.436, 0.058, 0.059, -0.006],
  ],
  f: [
    [-0.090, 0.152, 0.103, 0.008], [-0.020, 0.127, 0.089, 0.004], [0.060, 0.117, 0.085, 0.006],
    [0.150, 0.126, 0.091, 0.010], [0.235, 0.139, 0.097, 0.012], [0.305, 0.147, 0.091, 0.006],
    [0.350, 0.143, 0.083, 0.000], [0.390, 0.119, 0.073, -0.004], [0.416, 0.081, 0.061, -0.006], [0.434, 0.052, 0.053, -0.006],
  ],
};
function torsoSection(g, y) { return interpTable(TORSO[g], y); }
function torsoVec(g, phi, y, inflate = 0, out = new THREE.Vector3()) {
  const s = torsoSection(g, y);
  const w = s[1] + inflate, d = s[2] + inflate, e = 0.84;
  const sn = Math.sin(phi), cs = Math.cos(phi);
  out.set(w * Math.sign(sn) * Math.pow(Math.abs(sn), e), y, s[3] + d * Math.sign(cs) * Math.pow(Math.abs(cs), e));
  return out;
}

// face shapes: 0 Oval, 1 Round, 2 Square, 3 Long
const FACES = [
  { rx: 0.0790, ry: 0.1085, rz: 0.0940, jaw: 0.62, chinW: 0.46, chin: 0.000, cheek: 0.60, brow: 0.50, corner: 0.30 },
  { rx: 0.0850, ry: 0.1050, rz: 0.0960, jaw: 0.70, chinW: 0.54, chin: -0.003, cheek: 0.86, brow: 0.38, corner: 0.42 },
  { rx: 0.0845, ry: 0.1095, rz: 0.0950, jaw: 0.82, chinW: 0.64, chin: 0.002, cheek: 0.46, brow: 0.78, corner: 0.88 },
  { rx: 0.0750, ry: 0.1180, rz: 0.0940, jaw: 0.58, chinW: 0.40, chin: 0.006, cheek: 0.42, brow: 0.60, corner: 0.22 },
];

// sculpted head surface: phi (0 = front, +x), theta (0 = crown, PI = chin)
function headPoint(f, phi, theta, out) {
  const st = Math.sin(theta), yn = Math.cos(theta);
  const sp = Math.sin(phi), cp = Math.cos(phi);
  let wf = 1;
  if (yn > 0.5) wf -= 0.11 * smooth((yn - 0.5) / 0.5);
  if (yn < 0) {
    const t = -yn;
    wf *= 1 - f.jaw * 0.30 * smooth((t - 0.05) / 0.95);
    wf *= 1 - (1 - f.chinW) * 0.46 * smooth((t - 0.66) / 0.34);
  }
  if (yn < -0.15 && yn > -0.86) wf += (f.corner - 0.25) * 0.20 * gauss(yn + 0.52, 0.20) * gauss(Math.abs(phi) - 0.92, 0.42);
  let x = f.rx * st * sp * wf;
  const y = f.ry * yn;
  let z = f.rz * st * cp;
  const bt = smooth((-yn - 0.80) / 0.20);
  x *= 1 - 0.44 * bt;
  if (cp < 0) {
    const bk = -cp;
    z -= 0.010 * gauss(yn - 0.18, 0.34) * bk * (1 - smooth((-yn - 0.30) / 0.50));
    z *= 1 - 0.36 * smooth((-yn - 0.35) / 0.65) * bk * bk;
    z *= 1 - 0.50 * bt * bk;
  }
  const front = cp > 0 ? cp : 0;
  const fp = Math.pow(front, 1.5);
  const ax = Math.abs(x) / f.rx;
  z += f.brow * 0.0085 * gauss(yn - 0.205, 0.10) * fp * (1 - 0.55 * Math.min(1, ax));
  z -= 0.0150 * gauss(yn - 0.045, 0.080) * gauss(ax - 0.42, 0.155) * fp;
  z += f.cheek * 0.0050 * gauss(yn + 0.13, 0.12) * gauss(ax - 0.70, 0.20) * fp;
  z += (f.cheek - 0.4) * 0.009 * gauss(yn + 0.34, 0.16) * gauss(ax - 0.55, 0.26) * fp;
  z += 0.0035 * gauss(yn + 0.30, 0.16) * gauss(ax - 0.55, 0.26) * fp;
  z += 0.0085 * gauss(yn + 0.50, 0.125) * gauss(ax, 0.42) * fp;
  z += 0.0105 * gauss(yn + 0.85, 0.10) * gauss(ax, 0.34) * fp + f.chin * gauss(yn + 0.8, 0.25) * fp;
  z -= 0.0075 * smooth((yn - 0.42) / 0.55) * fp;
  z -= 0.0040 * gauss(yn - 0.33, 0.17) * gauss(ax - 0.95, 0.14);
  z += 0.0035 * gauss(yn, 0.15) * gauss(ax, 0.10) * fp;
  out.set(x, y, z);
  return out;
}
function headNormal(f, phi, theta, p, out) {
  // ellipsoid gradient at the deformed point (good enough for hair offsets)
  const rx = f.rx, ry = f.ry, rz = f.rz;
  out.set(p.x / (rx * rx), p.y / (ry * ry), p.z / (rz * rz));
  if (out.lengthSq() < 1e-12) out.set(0, 1, 0);
  return out.normalize();
}
const _hp = new THREE.Vector3(), _hn = new THREE.Vector3();
// front surface point of the head at (x, y) -> returns z (bisection in phi)
function facePoint(f, x, y, out = new THREE.Vector3()) {
  const theta = Math.acos(sat(y / f.ry, -0.999, 0.999));
  let lo = -1.5, hi = 1.5;
  const sg = x < 0 ? -1 : 1;
  for (let i = 0; i < 14; i++) {
    const mid = (lo + hi) * 0.5;
    headPoint(f, mid, theta, _hp);
    if (_hp.x < x) lo = mid; else hi = mid;
  }
  headPoint(f, (lo + hi) * 0.5, theta, out);
  void sg;
  return out;
}
function faceZ(f, x, y) { return facePoint(f, x, y, _hp).z; }
function headOut(f, phi, theta, off, out = new THREE.Vector3()) {
  headPoint(f, phi, theta, out);
  headNormal(f, phi, theta, out, _hn);
  out.addScaledVector(_hn, off);
  return out;
}

/* ============================================================= pose tables === */
const POSES = {
  sit: {
    bodyY: -0.335,
    spine: [0.10, 0, 0], neck: [-0.04, 0, 0], head: [0.03, 0, 0],
    lHip: [-1.42, -0.10, -0.03], rHip: [-1.42, 0.10, 0.03],
    lKnee: [1.44, 0, 0], rKnee: [1.44, 0, 0], lFoot: [-0.04, -0.10, 0], rFoot: [-0.04, 0.10, 0],
    lShoulder: [-0.772, 0.373, -0.321], rShoulder: [-0.772, -0.373, 0.321],
    lElbow: [-1.112, 0, 0.069], rElbow: [-1.112, 0, -0.069],
    lWrist: [0.257, -1.532, -0.211], rWrist: [0.257, 1.532, 0.211],
    handPose: 'flat',
  },
  stand: {
    bodyY: 0,
    spine: [0.02, 0, 0], neck: [0.0, 0, 0], head: [0.0, 0, 0],
    lHip: [0.02, 0, -0.035], rHip: [0.02, 0, 0.035],
    lKnee: [0.03, 0, 0], rKnee: [0.03, 0, 0], lFoot: [0, -0.14, 0], rFoot: [0, 0.14, 0],
    lShoulder: [0.05, 0.10, -0.13], rShoulder: [0.05, -0.10, 0.13],
    lElbow: [-0.20, 0, -0.04], rElbow: [-0.20, 0, 0.04],
    lWrist: [0.0, 0.30, 0.0], rWrist: [0.0, -0.30, 0.0],
    handPose: 'relax',
  },
};

/* ============================================================ expressions ==== */
const EXPR = {
  neutral:   { smile: 0.10, open: 0.00, browY: 0.000, browA: 0.02, eye: 1.00, wink: 0 },
  smile:     { smile: 0.64, open: 0.00, browY: 0.002, browA: 0.04, eye: 0.94, wink: 0 },
  happy:     { smile: 0.92, open: 0.28, browY: 0.004, browA: 0.06, eye: 0.80, wink: 0 },
  laugh:     { smile: 1.00, open: 0.78, browY: 0.006, browA: 0.06, eye: 0.30, wink: 0 },
  frown:     { smile: -0.55, open: 0.00, browY: 0.001, browA: -0.16, eye: 0.94, wink: 0 },
  sad:       { smile: -0.70, open: 0.00, browY: 0.003, browA: -0.34, eye: 0.78, wink: 0 },
  angry:     { smile: -0.40, open: 0.08, browY: -0.007, browA: 0.42, eye: 0.86, wink: 0 },
  grit:      { smile: -0.28, open: 0.26, browY: -0.006, browA: 0.44, eye: 0.80, wink: 0 },
  surprised: { smile: 0.00, open: 0.50, browY: 0.010, browA: 0.08, eye: 1.18, wink: 0 },
  think:     { smile: 0.04, open: 0.00, browY: 0.003, browA: 0.10, eye: 0.92, wink: 0 },
  cool:      { smile: 0.42, open: 0.00, browY: 0.000, browA: 0.08, eye: 0.88, wink: 0 },
  sleepy:    { smile: 0.02, open: 0.08, browY: 0.000, browA: -0.04, eye: 0.08, wink: 0 },
  cry:       { smile: -0.80, open: 0.40, browY: 0.004, browA: -0.38, eye: 0.55, wink: 0 },
  wink:      { smile: 0.70, open: 0.06, browY: 0.004, browA: 0.06, eye: 0.95, wink: 1 },
};

/* ================================================================== Avatar === */
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();
function interp1(tab, x) {
  if (x <= tab[0][0]) return tab[0][1];
  const n = tab.length;
  if (x >= tab[n - 1][0]) return tab[n - 1][1];
  for (let i = 0; i < n - 1; i++) {
    const a = tab[i], b = tab[i + 1];
    if (x >= a[0] && x <= b[0]) { const t = (x - a[0]) / Math.max(1e-6, b[0] - a[0]); return a[1] + (b[1] - a[1]) * (t * t * (3 - 2 * t) * 0.5 + t * 0.5); }
  }
  return tab[n - 1][1];
}

export class Avatar {
  constructor(config, opts = {}) {
    this.cfg = normalizeAvatarConfig(config);
    this.opts = opts || {};
    this.isDealer = !!this.opts.dealer;
    this.poseName = (this.opts.pose === 'sit' || this.opts.pose === 'stand') ? this.opts.pose : (this.isDealer ? 'stand' : 'sit');
    this.base = POSES[this.poseName];
    this.root = new THREE.Group(); this.root.name = 'avatar'; this.root.userData.avatar = this;
    this.body = new THREE.Group(); this.root.add(this.body);
    this.rig = {};
    this.t = Math.random() * 10;
    this.blinkTimer = 1.2 + Math.random() * 3;
    this.blink = 0;
    this.action = null;
    this.actionResolve = null;
    this.exprName = this.isDealer ? 'smile' : 'neutral';
    this.ex = { ...EXPR[this.exprName] };
    this.exT = { ...EXPR[this.exprName] };
    this.autoExpr = this.exprName;
    this.lookSeed = Math.random() * 20;
    this.lookYaw = 0; this.lookPitch = 0;
    this.headWorld = new THREE.Vector3();
    this.visible = true;
    this._p = this._palette();
    this._build();
    this.setPose(this.poseName);
    this._applyFace(0);
    this._initBubble();
  }

  // --------------------------------------------------------------- palette ----
  _palette() {
    const c = this.cfg, P = AVATAR_PALETTE, isF = c.gender === 'f';
    const skinHex = P.skin[c.skin];
    const hairHex = P.hair[c.hairColor];
    let shirtHex = P.clothes[c.shirt.color];
    let pantsHex = P.pants[c.pants.color];
    let shoesHex = P.shoes[c.shoes.color];
    const tieHex = ['#8e1f27', '#1c2c4d', '#3b3d44', '#7a5a1f', '#2f6b52'][(c.shirt.color + c.shirt.style) % 5];
    if (this.isDealer) { shirtHex = '#f3f1eb'; pantsHex = '#17181c'; shoesHex = '#131315'; }
    const S = C(skinHex), H = C(hairHex);
    return {
      skinHex, hairHex, shirtHex, pantsHex, shoesHex, tieHex,
      skin: S, skinD: cmul(S, 0.84), skinL: cmul(S, 1.05),
      lip: C(mix(skinHex, isF ? '#b23a52' : '#8f4a40', isF ? 0.72 : 0.34)),
      hair: H, hairD: cmul(H, 0.58), hairL: cmul(H, 1.45), hairMute: cmix(H, S, 0.42),
      eye: C(P.eye[c.eyeColor]),
      shirt: C(shirtHex), shirtD: cmul(C(shirtHex), 0.74), shirtL: cmul(C(shirtHex), 1.16),
      pants: C(pantsHex), pantsD: cmul(C(pantsHex), 0.74), pantsL: cmul(C(pantsHex), 1.14),
      shoes: C(shoesHex), shoesD: cmul(C(shoesHex), 0.7), shoesL: cmul(C(shoesHex), 1.22),
      white: C('#f2f0ea'), whiteD: C('#cfccc4'), dark: C('#191a1e'), near: C('#111216'),
      gold: C('#d8ac4e'), metal: C('#c9ccd2'), tie: C(tieHex), red: C('#a8352b'), brown: C('#4a3626'),
      inner: C('#2c1014'), teeth: C('#eeeae0'), sclera: C('#ece7e0'), pupil: C('#08080a'),
    };
  }
  _isDress() { return this.cfg.gender === 'f' && this.cfg.shirt.style === 5; }
  _outfitStyle() { return this.isDealer ? 'dealer' : this.cfg.shirt.style; }

  _build() {
    const c = this.cfg, g = c.gender;
    this.dim = DIM[g];
    this.rig.body = this.body;
    this._buildLegs();
    this._buildTorso();
    this._buildArms();
    this._buildHead();
    this._buildAccessories();
  }

  /* ================================================================ HEAD ==== */
  _buildHead() {
    const c = this.cfg, P = this._p, isF = c.gender === 'f';
    const f = { ...FACES[c.face] };
    if (isF) { f.jaw *= 0.88; f.brow *= 0.60; f.rx *= 0.955; f.ry *= 0.962; }
    f.rz *= 0.985;
    this.face = f;
    const neck = new THREE.Group(); neck.position.set(0, 0.428, 0.004); this.spine.add(neck); this.rig.neck = neck;
    const head = new THREE.Group(); head.position.set(0, 0.072, 0.004); neck.add(head); this.rig.head = head;
    const face = new THREE.Group(); face.position.set(0, 0.106, 0.008); head.add(face); this.rig.face = face;
    const hs = isF ? 1.06 : 1.09;
    face.scale.setScalar(hs);
    this.headScale = hs;

    const eyeX = 0.0315 * (f.rx / 0.076), eyeY = 0.0085;
    const eyeZ = faceZ(f, eyeX, eyeY) - 0.0066;
    this.eyeR = 0.0150;
    this.eyePos = { x: eyeX, y: eyeY, z: eyeZ };

    // ---- skin: head shell + ears + nose + lower lids
    const B = new Buf();
    const skinFn = (lp) => {
      const yn = lp.y / f.ry, ax = Math.abs(lp.x) / f.rx;
      let k = 1;
      if (lp.z > 0) {
        k -= 0.13 * gauss(yn - 0.060, 0.070) * gauss(ax - 0.42, 0.150);
        k -= 0.08 * gauss(yn + 0.290, 0.050) * gauss(lp.x, 0.022);
        k -= 0.07 * gauss(yn + 0.600, 0.045) * gauss(lp.x, 0.026);
        k += 0.03 * gauss(yn - 0.46, 0.22);
      }
      k -= 0.15 * smooth((-yn - 0.78) / 0.22);
      k -= 0.05 * smooth((ax - 0.84) / 0.16) * (lp.z < 0.04 ? 1 : 0);
      k -= 0.06 * smooth((-lp.z - 0.015) / 0.07);
      const blush = gauss(yn + 0.28, 0.15) * gauss(ax - 0.60, 0.22) * (lp.z > 0 ? 1 : 0.15);
      return [P.skin[0] * k + 0.016 * blush, P.skin[1] * k + 0.002 * blush, P.skin[2] * k - 0.002 * blush];
    };
    const hgeo = paramGeo(40, 28, (u, v, out) => {
      const phi = u * Math.PI * 2;
      const theta = 0.004 + v * (Math.PI - 0.008);
      headPoint(f, phi, theta, out);
    }, { closedU: true, flip: true });
    const stub = c.facialHair === 1;
    const skinCol = stub ? (lp) => {
      const base = skinFn(lp);
      if (lp.z < 0.01) return base;
      const yn = lp.y / f.ry, ax = Math.abs(lp.x) / f.rx;
      const cheekY = -0.036 + 0.020 * Math.pow(sat(Math.abs(lp.x) / f.rx, 0, 1), 1.6);
      let m = smooth((cheekY - lp.y) / 0.018) * smooth((lp.y + 0.132) / 0.014);
      // keep the lips clear
      const lipsE = Math.pow(Math.abs(lp.x) / 0.0295, 2) + Math.pow((lp.y + 0.0570) / 0.0150, 2);
      m *= 1 - 0.85 * (1 - smooth((lipsE - 0.75) / 0.45));
      if (m < 0.02) return base;
      const hc = cmul(P.hair, 0.85);
      return cmix(base, hc, 0.34 * m);
    } : skinFn;
    B.add(hgeo, null, skinCol);

    // ears
    for (const sg of [-1, 1]) {
      const ex = sg * f.rx * 0.955, ey = -0.008, ez = -0.012;
      B.add(SPH(1, 14, 12), mat(ex, ey, ez, 0.06, sg * -0.26, sg * -0.08, 0.0085, 0.0255, 0.0160), cmul(P.skin, 0.95));
      B.add(SPH(1, 10, 10), mat(ex + sg * 0.0040, ey + 0.001, ez + 0.005, 0.06, sg * -0.26, 0, 0.0044, 0.016, 0.0085), cmul(P.skin, 0.90));
      B.add(SPH(1, 10, 8), mat(ex + sg * 0.001, ey - 0.021, ez + 0.003, 0, 0, 0, 0.0065, 0.0095, 0.0105), cmul(P.skin, 0.94));
    }

    // lower eyelids (static shells merged into the face)
    for (const sg of [-1, 1]) {
      const lower = tpl(`llid|${this.eyeR}`, () => new THREE.SphereGeometry(this.eyeR * 1.09, 14, 5, 0, Math.PI * 2, 2.20, 0.94));
      B.add(lower, mat(sg * eyeX, eyeY, eyeZ), cmul(P.skin, 0.90));
    }

    // nose: bridge -> tip sweep + alar wings + nostrils
    {
      const ny = [0.019, 0.010, 0.001, -0.008, -0.016, -0.022, -0.0290];
      const nz = [0.0008, 0.0028, 0.0058, 0.0088, 0.0116, 0.0132, 0.0045];
      const nr = [0.0052, 0.0060, 0.0072, 0.0086, 0.0098, 0.0108, 0.0064];
      const pts = ny.map((y, i) => new THREE.Vector3(0, y, faceZ(f, 0, y) + nz[i]));
      const ng = sweepGeo(pts, nr, { seg: 10, sx: 1.22, sy: 0.94, ref: [0, 1, 0] });
      const ncol = (lp) => {
        let k = 1.01;
        if (lp.y < -0.022) k *= 0.88 + 0.12 * smooth((-0.022 - lp.y) / 0.007);
        k += 0.025 * gauss(lp.y, 0.02);
        return cmul(P.skin, k);
      };
      B.add(ng, null, ncol);
      for (const sg of [-1, 1]) {
        const wx = sg * 0.0108, wy = -0.0215;
        B.add(SPH(1, 12, 10), mat(wx, wy, faceZ(f, wx, wy) + 0.0052, 0.1, sg * 0.25, 0, 0.0072, 0.0060, 0.0084), cmul(P.skin, 0.91));
        B.add(SPH(1, 8, 8), mat(wx * 0.50, wy - 0.0060, faceZ(f, wx * 0.50, wy - 0.005) + 0.0042, 0, 0, 0, 0.0024, 0.0018, 0.0030), cmul(P.skin, 0.36));
      }
    }
    this.faceMesh = B.mesh(MATS.skin, 'face'); face.add(this.faceMesh);

    // ---- eyes (each: merged sclera + iris + pupil + catchlight) + upper lids
    this.eyes = [];
    for (const sg of [-1, 1]) {
      const eg = new THREE.Group();
      eg.position.set(sg * eyeX, eyeY, eyeZ);
      face.add(eg);
      const R = this.eyeR;
      const EB = new Buf();
      EB.add(SPH(R, 18, 14), null, (lp) => {
        const k = 0.92 + 0.08 * smooth((lp.z + R * 0.3) / (R * 0.9));
        return cmul(P.sclera, k);
      });
      const irisCap = tpl(`iris|${R}`, () => { const g = new THREE.SphereGeometry(R * 1.004, 16, 8, 0, Math.PI * 2, 0, 0.60); g.rotateX(Math.PI / 2); return g; });
      EB.add(irisCap, null, (lp, ln) => {
        const d = Math.acos(sat(lp.z / (R * 1.004), -1, 1));          // angular distance from the pupil centre
        const t = sat(d / 0.60, 0, 1);
        const radial = 0.5 + 0.5 * Math.sin(Math.atan2(lp.y, lp.x) * 11.0 + t * 5.0);
        let k = 1.05 - 0.35 * smooth((t - 0.55) / 0.45) + 0.10 * (radial - 0.5) * (1 - t);
        if (t > 0.90) k *= 0.50;                                       // limbal ring
        k *= 0.80 + 0.20 * (1 - t * 0.5);
        return cmul(P.eye, k);
      });
      const pupCap = tpl(`pup|${R}`, () => { const g = new THREE.SphereGeometry(R * 1.009, 12, 6, 0, Math.PI * 2, 0, 0.265); g.rotateX(Math.PI / 2); return g; });
      EB.add(pupCap, null, cmul(P.pupil, 1.0));
      EB.add(SPH(R * 0.16, 8, 6), mat(R * 0.21, R * 0.25, R * 0.93), [1.8, 1.8, 1.8]);
      this.eyes.push({ g: eg, sg, baseY: eyeY });
      const vm = EB.mesh(MATS.gloss, 'eye'); vm.castShadow = false; vm.receiveShadow = false; eg.add(vm);
      // upper lid (rotates to blink)
      const lid = new THREE.Group();
      lid.position.set(sg * eyeX, eyeY, eyeZ);
      face.add(lid);
      const LB = new Buf();
      const LID_T = 1.48;
      const lidShell = tpl(`ulid|${R}`, () => new THREE.SphereGeometry(R * 1.11, 16, 6, 0, Math.PI * 2, 0, LID_T));
      LB.add(lidShell, null, (lp) => {
        const d = Math.acos(sat(lp.y / (R * 1.11), -1, 1));
        const k = 0.98 - 0.16 * smooth((d - 0.98) / 0.34);
        return cmul(P.skin, k);
      });
      const lash = tpl(`lash|${R}`, () => new THREE.TorusGeometry(R * 1.02, 0.00105, 5, 20));
      LB.add(lash, mat(0, R * 1.11 * Math.cos(LID_T), 0, Math.PI / 2, 0, 0), cmul(P.hair, 0.45));
      const lm = LB.mesh(MATS.skin, 'lid'); lm.castShadow = false; lid.add(lm);
      lid.rotation.x = 0.02;
      this.eyes[this.eyes.length - 1].lid = lid;
    }

    // ---- brows (pivot at the inner end for expression rotation)
    this.brows = [];
    {
      const browCol = cmix(P.hair, C('#2a1c12'), 0.30);
      for (const sg of [-1, 1]) {
        const bx = sg * 0.0115, by = 0.0285;
        const bg = new THREE.Group();
        bg.position.set(bx, by, faceZ(f, bx, by) + 0.0012);
        face.add(bg);
        const XX = [0, 0.010, 0.021, 0.032, 0.0405], YY = [0.0, 0.0040, 0.0044, 0.0020, -0.0030];
        const RR = [0.0033, 0.0036, 0.0033, 0.0025, 0.0012];
        const z0 = faceZ(f, bx, by);
        const pts = XX.map((x, i) => new THREE.Vector3(sg * x, YY[i], faceZ(f, sg * (0.0115 + x), by + YY[i]) - z0 + 0.0008));
        const g = sweepGeo(pts, RR, { seg: 8, sx: 1.05, sy: 0.72, ref: [0, 0, 1] });
        const m = new THREE.Mesh(g, MATS.hair);
        const n = g.attributes.position.count, ca = new Float32Array(n * 3);
        for (let i = 0; i < n; i++) { ca[i * 3] = browCol[0]; ca[i * 3 + 1] = browCol[1]; ca[i * 3 + 2] = browCol[2]; }
        g.setAttribute('color', new THREE.BufferAttribute(ca, 3));
        m.castShadow = false; bg.add(m);
        this.brows.push({ g: bg, sg, baseY: by, baseZ: bg.position.z });
      }
    }

    this._buildMouth(face, f);
    this._buildHair(face, f);
    this._buildGlasses(face, f);
    this._buildHat(face, f);
  }

  _buildMouth(face, f) {
    const P = this._p, isF = this.cfg.gender === 'f';
    const halfW = (isF ? 0.0465 : 0.0510) / 2;
    const yM = -0.0570, N = 13, RING = 8;
    const xs = [], zBase = [];
    for (let i = 0; i < N; i++) {
      const s = (i / (N - 1)) * 2 - 1;
      xs.push(s * halfW);
      zBase.push(faceZ(f, s * halfW, yM));
    }
    const vpl = N * RING + 2, count = vpl * 2;
    const pos = new Float32Array(count * 3), col = new Float32Array(count * 3);
    const lipC = P.lip;
    for (let k = 0; k < count; k++) { col[k * 3] = lipC[0]; col[k * 3 + 1] = lipC[1]; col[k * 3 + 2] = lipC[2]; }
    const idx = [];
    for (let l = 0; l < 2; l++) {
      const base = l * vpl;
      for (let i = 0; i < N - 1; i++) for (let j = 0; j < RING; j++) {
        const a = base + i * RING + j, b = base + i * RING + ((j + 1) % RING), c2 = base + (i + 1) * RING + j, d2 = base + (i + 1) * RING + ((j + 1) % RING);
        idx.push(a, b, c2, b, d2, c2);
      }
      const c0 = base + N * RING, c1 = c0 + 1, last = base + (N - 1) * RING;
      for (let j = 0; j < RING; j++) {
        idx.push(c0, base + j, base + ((j + 1) % RING));
        idx.push(c1, last + ((j + 1) % RING), last + j);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
    geo.setIndex(idx);
    const mesh = new THREE.Mesh(geo, MATS.skin);
    mesh.castShadow = false; mesh.receiveShadow = false; mesh.frustumCulled = false; mesh.name = 'lips';
    face.add(mesh);
    const mkCol = (g, c) => { const n = g.attributes.position.count, a = new Float32Array(n * 3); for (let i = 0; i < n; i++) { a[i * 3] = c[0]; a[i * 3 + 1] = c[1]; a[i * 3 + 2] = c[2]; } g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g; };
    const inner = new THREE.Mesh(mkCol(new THREE.CircleGeometry(1, 18), P.inner), MATS.skin);
    inner.castShadow = false; inner.visible = false; face.add(inner);
    const teeth = new THREE.Mesh(mkCol(new THREE.PlaneGeometry(1, 1), P.teeth), MATS.skin);
    teeth.castShadow = false; teeth.visible = false; face.add(teeth);
    this.mouth = { geo, pos, xs, zBase, N, RING, vpl, yM, halfW, mesh, inner, teeth, zM: faceZ(f, 0, yM) };
    this._updateMouth(this.ex.smile, this.ex.open);
  }

  _updateMouth(smile, open) {
    const M = this.mouth; if (!M) return;
    const { pos, xs, zBase, N, RING, vpl, yM, halfW } = M;
    const rU = 0.0039, rL = 0.0049;
    const widen = 1 + 0.07 * Math.max(0, smile) - 0.03 * Math.max(0, -smile);
    for (let l = 0; l < 2; l++) {
      const base = l * vpl;
      for (let i = 0; i < N; i++) {
        const s = (i / (N - 1)) * 2 - 1, s2 = s * s;
        const yl = yM + smile * 0.0130 * s2 * (1 - 0.10 * s2);
        let yc, rad, prot;
        if (l === 0) {
          yc = yl + (0.0027 + 0.0007 * gauss(s, 0.38)) + open * 0.0030 * (1 - s2);
          rad = rU * Math.pow(Math.max(0, 1 - s2), 0.60) + 0.0008;
          prot = 0.0030;
        } else {
          yc = yl - (0.0052 + open * 0.0205 * (1 - 0.5 * s2)) * (1 - 0.12 * s2);
          rad = (rL + open * 0.0012) * Math.pow(Math.max(0, 1 - s2), 0.62) + 0.0009;
          prot = 0.0036;
        }
        const xw = xs[i] * widen;
        const zc = zBase[i] + prot - 0.0040 * s2 * widen;
        const ry = rad * 0.86, rz = rad * 0.90;
        for (let j = 0; j < RING; j++) {
          const a = (j / RING) * Math.PI * 2;
          const k = (base + i * RING + j) * 3;
          pos[k] = xw; pos[k + 1] = yc + Math.cos(a) * ry; pos[k + 2] = zc + Math.sin(a) * rz;
        }
      }
      for (let ci = 0; ci < 2; ci++) {
        const i = ci === 0 ? 0 : N - 1, s = ci === 0 ? -1 : 1, s2 = 1;
        const yl = yM + smile * 0.0130 * s2 * 0.9;
        const yc = l === 0 ? yl + 0.0027 : yl - 0.0052 - open * 0.010;
        const k = (base + N * RING + ci) * 3;
        pos[k] = xs[i] * widen; pos[k + 1] = yc; pos[k + 2] = zBase[i] + 0.0025;
      }
    }
    M.geo.attributes.position.needsUpdate = true;
    M.geo.computeVertexNormals();
    M.geo.attributes.normal.needsUpdate = true;
    const zM = M.zM;
    M.inner.visible = open > 0.05;
    M.inner.scale.set(halfW * 0.90 * widen, Math.max(0.0006, open * 0.0135), 1);
    M.inner.position.set(0, yM + smile * 0.005 + 0.0015, zM - 0.0045);
    M.teeth.visible = open > 0.11;
    M.teeth.scale.set(halfW * 1.55, 0.0035 + open * 0.0075, 1);
    M.teeth.position.set(0, yM + smile * 0.009 + 0.0035 + open * 0.0065, zM - 0.0020);
  }

  /* ================================================================ HAIR ==== */
  _hairline(phi, style) {
    const a = Math.abs(phi);
    const base = [[0, 0.84], [0.45, 0.88], [0.90, 1.08], [1.40, 1.66], [1.90, 1.92], [2.40, 2.10], [Math.PI, 2.20]];
    let v = interp1(base, a);
    v += 0.045 * Math.sin(phi * 13.0) + 0.025 * Math.sin(phi * 7.0 + 1.3);   // ragged natural hairline
    if (style === 2) v += 0.06;            // buzz cut sits slightly lower
    return v;
  }
  _buildHair(face, f) {
    const c = this.cfg, P = this._p, st = c.hairStyle;
    const B = new Buf();
    const H = P.hair;
    const hp = (phi, theta, off) => headOut(f, phi, theta, off, new THREE.Vector3());
    const hairCol = (lp, k0) => {
      const yn = sat(lp.y / f.ry, -1, 1);
      const phi = Math.atan2(lp.x, lp.z), th = Math.acos(yn);
      let k = 1 + 0.085 * Math.sin(phi * 15 + th * 7) + 0.05 * Math.sin(phi * 29 - th * 11 + 1.7) + 0.04 * Math.sin(phi * 6 + 2.2);
      k *= 0.80 + 0.20 * smooth(th * 1.4);
      k *= 1 + 0.08 * gauss(th - 0.5, 0.5);
      return cmul(k0 || H, k);
    };
    const sideburn = (mat2) => {
      for (const sg of [-1, 1]) {
        B.add(SPH(1, 8, 8), mat(sg * f.rx * 0.975, -0.002, 0.016, 0, 0, 0, 0.0072, 0.024, 0.014), cmul(mat2 || H, 0.92));
      }
    };
    const tMax = { 1: 0.0165, 2: 0.0032, 3: 0.0225, 4: 0.0200, 5: 0.0130, 6: 0.0140, 7: 0.0115 }[st] || 0;
    if (st > 0) {
      const thick = (phi, th, v) => {
        const a = Math.abs(phi);
        let shape = 1;
        if (st === 1) shape = 1 + 0.42 * gauss(a, 0.75) * (1 - v * 0.3) + 0.10 * Math.sin(phi * 3.0 + 0.5);
        else if (st === 3) {
          shape = 1 + 0.50 * gauss(phi + 0.35, 0.65) * (1 - v * 0.25) + 0.16 * Math.sin(phi * 3.0 + 0.3);
          const part = gauss(phi - 0.62, 0.085) * smooth(v * 1.8);
          shape *= 1 - 0.62 * part;
        } else if (st === 4) shape = 1 + 0.26 * gauss(a, 1.1) + 0.10 * Math.sin(phi * 2.5);
        else if (st === 5) shape = 1 + 0.20 * Math.sin(phi * 4.0) * Math.sin(th * 3.2) * 0.5;
        else if (st === 7) shape = 1 + 0.25 * gauss(a, 0.9) + 0.12 * Math.sin(phi * 5.0 + 1);
        else if (st === 6) shape = 1 + 0.22 * gauss(a, 0.9);
        else if (st === 2) shape = 1;
        const edge = 0.04 + 0.96 * Math.pow(smooth(v * 1.12), 0.85);
        return 0.0026 + (tMax - 0.0026) * edge * shape;
      };
      const capGeo = paramGeo(40, 9, (u, v, out) => {
        const phi = (u - 0.5) * Math.PI * 2;
        const thH = this._hairline(phi, st);
        const th = 0.004 + v * (thH - 0.004);
        headPoint(f, phi, th, out);
        headNormal(f, phi, th, out, _hn);
        out.addScaledVector(_hn, thick(phi, th, v));
      }, { closedU: true, flip: true });
      B.add(capGeo, null, (lp) => hairCol(lp, st === 2 ? cmix(H, P.skin, 0.16) : H));
    }
    if (st === 1) { // short with a swept fringe
      B.add(sweepGeo([hp(0.60, 0.86, 0.004), hp(0.32, 0.90, 0.014), hp(0.04, 0.92, 0.019), hp(-0.26, 0.91, 0.017), hp(-0.58, 0.88, 0.008)],
        [0.0065, 0.0125, 0.0145, 0.0115, 0.0055], { seg: 8, sx: 0.78, sy: 1.0, ref: [0, 1, 0] }), null, (lp) => hairCol(lp, cmul(H, 0.96)));
      B.add(sweepGeo([hp(0.55, 1.04, 0.003), hp(0.20, 0.99, 0.009), hp(-0.15, 1.00, 0.008), hp(-0.50, 1.06, 0.003)],
        [0.005, 0.008, 0.0075, 0.004], { seg: 7, sx: 0.6, sy: 1.0, ref: [0, 1, 0] }), null, (lp) => hairCol(lp, cmul(H, 0.88)));
      sideburn();
    } else if (st === 2) {
      sideburn(cmix(H, P.skin, 0.3));
    } else if (st === 3) { // side part with quiff
      B.add(sweepGeo([hp(0.52, 0.80, 0.004), hp(0.26, 0.83, 0.015), hp(-0.04, 0.86, 0.020), hp(-0.38, 0.85, 0.017), hp(-0.70, 0.86, 0.008)],
        [0.008, 0.013, 0.016, 0.012, 0.006], { seg: 9, sx: 0.74, sy: 1.0, ref: [0, 1, 0] }), null, (lp) => hairCol(lp, cmul(H, 0.98)));
      B.add(sweepGeo([hp(0.40, 1.06, 0.003), hp(0.05, 1.02, 0.009), hp(-0.35, 1.05, 0.007), hp(-0.62, 1.12, 0.003)],
        [0.005, 0.0085, 0.008, 0.004], { seg: 7, sx: 0.6, sy: 1.0, ref: [0, 1, 0] }), null, (lp) => hairCol(lp, cmul(H, 0.90)));
      sideburn();
    } else if (st === 4) { // long: back curtain + front locks
      const rX = f.rx * 1.05, rZ = f.rz * 1.07;
      const cur = paramGeo(22, 9, (u, v, out) => {
        const phi = lerp(1.00, Math.PI * 2 - 1.00, u);
        const y = lerp(0.045, -0.30, v);
        const g1 = smooth(v);
        const grow = 1 + 0.42 * g1 + 0.06 * Math.sin(v * 9 + phi * 5) * g1;
        const x = rX * Math.sin(phi) * grow;
        const z = -0.012 + rZ * Math.cos(phi) * grow * (1 + 0.10 * g1);
        out.set(x, y, z);
      }, { closedU: false });
      B.add(cur, null, (lp) => hairCol(lp, H));
      for (const sg of [-1, 1]) {
        B.add(sweepGeo([hp(sg * 1.42, 1.32, 0.008), new THREE.Vector3(sg * 0.108, -0.05, 0.006), new THREE.Vector3(sg * 0.116, -0.15, 0.030), new THREE.Vector3(sg * 0.106, -0.25, 0.042)],
          [0.017, 0.019, 0.017, 0.007], { seg: 9, sx: 0.8, sy: 1.0, ref: [0, 0, 1] }), null, (lp) => hairCol(lp, cmul(H, 0.96)));
      }
      B.add(sweepGeo([hp(0.52, 0.84, 0.006), hp(0.22, 0.88, 0.016), hp(-0.18, 0.90, 0.019), hp(-0.58, 0.89, 0.013), hp(-0.90, 0.92, 0.007)],
        [0.008, 0.013, 0.015, 0.012, 0.006], { seg: 9, sx: 0.76, sy: 1.0, ref: [0, 1, 0] }), null, (lp) => hairCol(lp, cmul(H, 1.0)));
    } else if (st === 5) { // curly: clump blobs
      const NB = 64;
      for (let i = 0; i < NB; i++) {
        const phi = i * 2.39996;
        const th = 0.12 + 1.62 * Math.sqrt((i + 0.5) / NB);
        const thH = this._hairline(phi, 5);
        if (th > thH - 0.05) continue;
        if (Math.cos(phi) > 0.25 && th > 0.86) continue;
        const p = hp(phi, th, 0.012);
        const r = 0.0205 + 0.0085 * Math.abs(Math.sin(i * 12.9898) * 43758.5453 % 1);
        B.add(SPH(1, 9, 7), mat(p.x, p.y, p.z, 0, 0, 0, r, r * 0.95, r), hairCol(p, i % 3 === 0 ? cmul(H, 0.80) : i % 3 === 1 ? H : cmul(H, 1.12)));
      }
      sideburn();
    } else if (st === 6) { // top bun
      B.add(SPH(1, 16, 12), mat(0, 0.088, -0.086, -0.2, 0, 0, 0.043, 0.041, 0.040), hairCol(new THREE.Vector3(0, 0.08, -0.08), H));
      B.add(TOR(0.030, 0.0075, Math.PI * 2, 8, 16), mat(0, 0.070, -0.062, Math.PI / 2 - 0.45, 0, 0), cmul(H, 0.62));
      B.add(sweepGeo([hp(0.60, 0.82, 0.006), hp(0.22, 0.72, 0.018), hp(-0.18, 0.74, 0.018), hp(-0.55, 0.86, 0.009)],
        [0.010, 0.017, 0.016, 0.007], { seg: 8, sx: 0.7, sy: 1.0, ref: [0, 1, 0] }), null, (lp) => hairCol(lp, cmul(H, 1.02)));
      sideburn();
    } else if (st === 7) { // spiky
      const NS = 15;
      for (let i = 0; i < NS; i++) {
        const phi = i * 2.39996;
        const th = 0.16 + 0.72 * Math.sqrt((i + 0.5) / NS);
        if (th > this._hairline(phi, 7) - 0.10) continue;
        const p = hp(phi, th, 0.012);
        headNormal(f, phi, th, p, _hn);
        const dir = new THREE.Vector3(_hn.x * 0.5, _hn.y * 0.9 + 0.55, _hn.z * 0.5 + 0.25).normalize();
        const len = 0.044 + 0.016 * Math.abs(Math.sin(i * 7.13));
        const base = p.clone().addScaledVector(_hn, -0.012);
        B.add(sweepGeo([base, p.clone().addScaledVector(dir, len * 0.45), p.clone().addScaledVector(dir, len)],
          [0.018, 0.012, 0.0015], { seg: 7 }), null, hairCol(p, i % 2 ? H : cmul(H, 0.88)));
      }
      sideburn(cmul(H, 0.9));
    }
    // ---- facial hair (masked shell merged into the hair buffer); stubble is painted on the skin
    const fh = c.facialHair;
    if (fh && fh !== 1) {
      const thick = { 1: 0.0012, 2: 0.0045, 3: 0.0055, 4: 0.0100 }[fh];
      const beardFn = (lp) => {
        const x = lp.x, y = lp.y, ax = Math.abs(x);
        const lipsE = Math.pow(ax / 0.0295, 2) + Math.pow((y + 0.0570) / 0.0150, 2);
        const noLip = smooth((lipsE - 0.75) / 0.45);
        const moust = smooth((y + 0.061) / 0.006) * smooth((-0.032 - y) / 0.006) * smooth((0.034 - ax) / 0.010);
        let m = 0;
        if (fh === 1 || fh === 4) {
          const cheek = -0.036 + 0.020 * Math.pow(sat(ax / f.rx, 0, 1), 1.6);
          const full = smooth((cheek - y) / 0.014) * smooth((y + 0.132) / 0.014);
          m = Math.max(full, moust);
          if (fh === 1) m *= 0.80;
        } else if (fh === 2) {
          m = moust;
        } else if (fh === 3) {
          const goatee = smooth((0.032 - ax) / 0.008) * smooth((-0.026 - y) / 0.010) * smooth((y + 0.132) / 0.014);
          m = Math.max(goatee, moust);
        }
        m *= 1 - (fh === 1 ? 0.70 : 1.0) * (1 - noLip);
        return sat(m, 0, 1);
      };
      const bp = (phi, y, out) => {
        const th = Math.acos(sat(y / f.ry, -0.999, 0.999));
        headPoint(f, phi, th, out);
        headNormal(f, phi, th, out, _hn);
        const m = beardFn(_v3.set(out.x, out.y, out.z));
        out.addScaledVector(_hn, thick * m - 0.0012 * (1 - m));
        return out;
      };
      const bgeo = paramGeo(52, 22, (u, v, out) => {
        const phi = lerp(-2.10, 2.10, u);
        const y = lerp(-0.136, 0.024, v);
        bp(phi, y, out);
      }, { closedU: false });
      B.add(bgeo, null, (lp) => {
        const m = beardFn(lp);
        if (m < 0.03) return cmul(P.skin, 0.94);
        const base = fh === 1 ? cmix(H, P.skin, 0.30) : H;
        const k = 0.96 + 0.06 * Math.sin(lp.x * 420) * Math.sin(lp.y * 380);
        return cmix(cmul(P.skin, 0.94), cmul(base, k * (0.92 + 0.20 * m)), sat(m * 1.2, 0, 1));
      });
    }
    if (B.vc) { this.hairMesh = B.mesh(MATS.hair, 'hair'); face.add(this.hairMesh); }
  }

  /* ============================================================= GLASSES ==== */
  _buildGlasses(face, f) {
    const gl = this.cfg.glasses; if (!gl) return;
    const P = this._p, sun = gl === 2;
    const R = this.eyeR, ex = this.eyePos.x, ey = this.eyePos.y, ez = this.eyePos.z;
    const gz = ez + R * 1.42;
    const B = new Buf();
    const frameCol = sun ? C('#101114') : C('#231a14');
    const w = R * 1.32, h = R * 1.02, rr = R * 0.34;
    const rx0 = ex - w * 0.02, ry0 = ey + 0.0005;
    // rounded-rect loop path
    const loop = (cx, cy, hw, hh, rad, z) => {
      const pts = [], n = 24;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        const c = Math.cos(a), s = Math.sin(a);
        const k = 1 / Math.pow(Math.pow(Math.abs(c) / hw, 4) + Math.pow(Math.abs(s) / hh, 4), 0.25);
        pts.push(new THREE.Vector3(cx + c * k, cy + s * k, z));
      }
      return pts;
    };
    for (const sg of [-1, 1]) {
      const pts = loop(sg * rx0, ry0, w, h, rr, gz);
      B.add(sweepGeo(pts, sun ? 0.0026 : 0.0021, { seg: 6, closed: true, fixedRef: true, ref: [0, 0, 1] }), null, frameCol);
      // temple arm
      B.add(sweepGeo([new THREE.Vector3(sg * (rx0 + w), ry0 + 0.002, gz), new THREE.Vector3(sg * (rx0 + w + 0.006), ry0 + 0.004, gz - 0.05), new THREE.Vector3(sg * (rx0 + w + 0.004), ry0 + 0.008, gz - 0.115), new THREE.Vector3(sg * (rx0 + w - 0.024), ry0 + 0.006, gz - 0.150)],
        [0.0022, 0.0020, 0.0018, 0.0014], { seg: 6 }), null, cmul(frameCol, 0.9));
    }
    B.add(sweepGeo([new THREE.Vector3(-rx0 + w, ry0 + 0.004, gz + 0.001), new THREE.Vector3(0, ry0 + 0.0075, gz + 0.004), new THREE.Vector3(rx0 - w, ry0 + 0.004, gz + 0.001)],
      [0.0018, 0.0020, 0.0018], { seg: 6 }), null, frameCol);
    const gm = B.mesh(MATS.gloss, 'glasses'); gm.castShadow = false; face.add(gm);
    // lenses
    const LB = new Buf();
    const lensCol = sun ? C('#14171d') : C('#dbe9ef');
    for (const sg of [-1, 1]) {
      const lgeo = paramGeo(20, 3, (u, v, out) => {
        const a = u * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
        const kk = 1 / Math.pow(Math.pow(Math.abs(c) / (w * 0.94), 4) + Math.pow(Math.abs(s) / (h * 0.94), 4), 0.25);
        const rr2 = 0.04 + 0.96 * v;
        out.set(sg * rx0 + c * kk * rr2, ry0 + s * kk * rr2, gz);
      }, { closedU: true });
      LB.add(lgeo, null, lensCol);
    }
    const lm = LB.mesh(sun ? Object.assign(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.12, metalness: 0.3, transparent: true, opacity: 0.86 }), {}) : MATS.lens, 'lens');
    lm.castShadow = false; lm.receiveShadow = false; lm.renderOrder = 3; face.add(lm);
    this.lensMesh = lm;
  }

  /* ================================================================= HATS ==== */
  _buildHat(face, f) {
    const h = this.isDealer ? 0 : this.cfg.hat; if (!h) return;
    const P = this._p, B = new Buf();
    const sx = f.rx / 0.0775, sz = f.rz / 0.0945;
    const hairCol = P.hair;
    if (h === 1) { // baseball cap
      const col = cmix(P.shirt, P.navy || C('#1b2436'), 0.18);
      const matC = col, matD = cmul(col, 0.78);
      const dome = tpl('capdome', () => new THREE.SphereGeometry(0.114, 26, 14, 0, Math.PI * 2, 0, Math.PI * 0.52));
      B.add(dome, mat(0, 0.048, -0.002, 0, 0, 0, sx * 1.00, 1.02, sz * 1.02), (lp) => cmul(matC, 0.86 + 0.16 * sat((lp.y - 0.04) / 0.07, 0, 1)));
      B.add(SPH(0.0125, 10, 8), mat(0, 0.166, -0.002), matD);
      // brim: flattened half-ellipse plate
      const bgeo = paramGeo(20, 4, (u, v, out) => {
        const a = lerp(-1.25, 1.25, u);
        const r = 0.108 + 0.012 * Math.cos(a);
        const rr = r * (0.30 + 0.70 * v);
        const x = Math.sin(a) * rr * sx;
        const z = 0.052 + Math.cos(a) * rr * sz * 1.02 - 0.035 * (1 - v);
        const y = 0.070 - 0.016 * v * Math.abs(Math.sin(a)) - 0.010 * v - 0.010 * Math.pow(Math.sin(a), 2);
        out.set(x, y, z);
      }, { closedU: false });
      B.add(patchGeo(Array.from({ length: 5 }, (_, iv) => Array.from({ length: 20 }, (_, iu) => {
        const p = new THREE.Vector3(); const u = iu / 19, v = iv / 4;
        const a = lerp(-1.25, 1.25, u); const r = 0.108 + 0.012 * Math.cos(a); const rr = r * (0.30 + 0.70 * v);
        p.set(Math.sin(a) * rr * sx, 0.070 - 0.016 * v * Math.abs(Math.sin(a)) - 0.010 * v - 0.010 * Math.pow(Math.sin(a), 2), 0.052 + Math.cos(a) * rr * sz * 1.02 - 0.035 * (1 - v));
        return p;
      })), { thick: 0.008 }), null, (lp) => cmul(matD, 0.92 + 0.10 * sat(lp.z / 0.2, 0, 1)));
      void bgeo;
      B.add(TOR(0.108, 0.006, Math.PI * 2, 6, 22), mat(0, 0.058, -0.002, Math.PI / 2, 0, 0, sx * 1.0, sz * 1.02, 1), matD);
    } else if (h === 2) { // cowboy hat
      const matC = C('#e6dcc8'), matD = C('#c9bda4'), band = C('#5e3f26');
      B.add(loftGeo([{ y: 0.052, w: 0.104 * sx, d: 0.108 * sz, z: -0.004 }, { y: 0.10, w: 0.094 * sx, d: 0.098 * sz, z: -0.004 }, { y: 0.15, w: 0.080 * sx, d: 0.086 * sz, z: -0.004 }, { y: 0.176, w: 0.060 * sx, d: 0.070 * sz, z: -0.004 }], { seg: 22, capTop: true }), null, matC);
      B.add(SPH(1, 16, 10), mat(0, 0.168, -0.004, 0, 0, 0, 0.070 * sx, 0.032, 0.082 * sz), matD); // top crease
      B.add(CYL(0.100 * sx, 0.104 * sx, 0.028, 20), mat(0, 0.072, -0.004, 0, 0, 0, 1, 1, (sz / sx) * 1.04), band);
      const brimRows = [];
      for (let iv = 0; iv < 4; iv++) {
        const v = iv / 3; const row = [];
        for (let iu = 0; iu < 28; iu++) {
          const a = (iu / 27) * Math.PI * 2 - Math.PI;    // full loop
          const r0 = 0.098, r1 = 0.245;
          const rr = lerp(r0, r1, v);
          const curl = 0.050 * Math.pow(Math.abs(Math.sin(a)), 1.6) * smooth(v * 1.6) + 0.030 * Math.max(0, -Math.cos(a)) * smooth(v * 1.4);
          row.push(new THREE.Vector3(Math.sin(a) * rr * sx * 1.02, 0.062 + curl * v - 0.012 * v * Math.max(0, Math.cos(a)), -0.004 + Math.cos(a) * rr * sz * 0.94));
        }
        brimRows.push(row);
      }
      B.add(patchGeo(brimRows, { thick: 0.009, closedU: true }), null, (lp) => cmul(matC, 0.90 + 0.12 * sat((lp.y - 0.055) / 0.05, 0, 1)));
    } else if (h === 3) { // beanie
      const matC = P.red, matD = cmul(P.red, 0.74), matL = cmul(P.red, 1.2);
      const dome = tpl('beanie', () => new THREE.SphereGeometry(0.112, 26, 14, 0, Math.PI * 2, 0, Math.PI * 0.58));
      B.add(dome, mat(0, 0.058, -0.004, 0, 0, 0, sx * 1.035, 0.96, sz * 1.04), (lp) => cmul(matC, 0.84 + 0.22 * sat((lp.y - 0.05) / 0.08, 0, 1)));
      B.add(TOR(0.104, 0.023, Math.PI * 2, 10, 26), mat(0, 0.070, -0.004, Math.PI / 2, 0, 0, sx * 1.03, sz * 1.05, 1), matD);
      B.add(SPH(0.029, 14, 10), mat(0, 0.172, -0.004), matL);
    } else if (h === 4) { // fedora
      const matC = cmix(P.brown, P.pants, 0.25), matD = cmul(matC, 0.82), band = C('#18191c');
      B.add(loftGeo([{ y: 0.050, w: 0.102 * sx, d: 0.104 * sz, z: -0.004 }, { y: 0.10, w: 0.094 * sx, d: 0.096 * sz, z: -0.004 }, { y: 0.145, w: 0.082 * sx, d: 0.084 * sz, z: -0.004 }, { y: 0.164, w: 0.056 * sx, d: 0.070 * sz, z: -0.004 }], { seg: 22 }), null, matC);
      B.add(SPH(1, 14, 8), mat(0, 0.162, -0.004, 0, 0, 0, 0.030 * sx, 0.016, 0.072 * sz), matD);
      B.add(CYL(0.099 * sx, 0.102 * sx, 0.024, 20), mat(0, 0.066, -0.004, 0, 0, 0, 1, 1, (sz / sx) * 1.02), band);
      const brimRows = [];
      for (let iv = 0; iv < 3; iv++) {
        const v = iv / 2; const row = [];
        for (let iu = 0; iu < 28; iu++) {
          const a = (iu / 27) * Math.PI * 2 - Math.PI;
          const rr = lerp(0.098, 0.205, v);
          const up = 0.026 * Math.max(0, -Math.cos(a)) * smooth(v * 1.6) - 0.012 * Math.max(0, Math.cos(a)) * v;
          row.push(new THREE.Vector3(Math.sin(a) * rr * sx * 1.02, 0.058 + up, -0.004 + Math.cos(a) * rr * sz * 0.95));
        }
        brimRows.push(row);
      }
      B.add(patchGeo(brimRows, { thick: 0.008, closedU: true }), null, matC);
    }
    void hairCol;
    if (B.vc) { this.hatMesh = B.mesh(MATS.body, 'hat'); face.add(this.hatMesh); }
  }

  /* ================================================================ LEGS ==== */
  _buildLegs() {
    const c = this.cfg, P = this._p, d = this.dim, isF = c.gender === 'f';
    const dress = this._isDress();
    const ps = c.pants.style;
    const bare = dress || ps === 2 || ps === 3;      // bare legs under shorts / skirt / dress
    const pantsInfl = 0.008;
    const pantsFn = (lp) => {
      let k = 0.92 + 0.10 * smooth((lp.y + d.thigh) / 0.10);
      k *= 1 - 0.10 * smooth((lp.y + d.thigh * 0.62) / 0.10) * 0.6;         // knee crease hint
      return cmul(P.pants, k);
    };
    const skinLegFn = (lp) => {
      let k = 0.96 + 0.06 * smooth((lp.y + d.thigh) / 0.3);
      k *= 1 - 0.10 * smooth((lp.y + d.thigh * 0.66) / 0.06);              // behind-knee shade
      return cmul(P.skin, k);
    };
    this.legs = {};
    for (const side of ['l', 'r']) {
      const sg = side === 'l' ? -1 : 1;
      const hip = new THREE.Group(); hip.position.set(sg * d.hipX, 0.90, 0); this.body.add(hip);
      const tr = d.thighR, sr = d.shinR;
      const B = new Buf();
      if (!bare) {
        B.add(limbGeo(tr[0] + pantsInfl, tr[2] + pantsInfl + 0.004, d.thigh, { bulge: 0.005, bpos: 0.22, zs: 0.96, seg: 16 }), null, pantsFn);
      } else {
        B.add(limbGeo(tr[0], tr[2], d.thigh, { bulge: 0.004, bpos: 0.22, zs: 0.95, seg: 16 }), null, skinLegFn);
        if (ps === 2 && !dress) {
          B.add(limbGeo(tr[0] + 0.016, tr[1] + 0.018, 0.205, { zs: 0.97, seg: 16 }), null, (lp) => cmul(P.pants, 0.92 + 0.12 * smooth((lp.y + 0.20) / 0.05)));
        }
      }
      const th = B.mesh(MATS.body, 'thigh'); hip.add(th);
      const knee = new THREE.Group(); knee.position.set(0, -d.thigh, 0); hip.add(knee);
      const K = new Buf();
      if (!bare) {
        K.add(limbGeo(sr[0] + pantsInfl, sr[2] + pantsInfl, d.shin, { bulge: sr[1] - sr[0] + 0.006, bpos: 0.26, zs: 0.97, seg: 16 }), null, (lp) => {
          let k = 0.93 + 0.09 * smooth((lp.y + d.shin * 0.5) / 0.2);
          if (ps === 0 || ps === 1) k *= 0.90 + 0.10 * smooth((lp.y + d.shin - 0.06) / 0.06);  // cuff
          return cmul(P.pants, k);
        });
        if (ps === 3) { // track pants stripe
          K.add(BOX(0.012, d.shin * 0.86, 0.03), mat(sg * (sr[1] + 0.002), -d.shin * 0.5, 0), P.white);
        }
      } else {
        K.add(limbGeo(sr[0], sr[2], d.shin, { bulge: sr[1] - sr[0] + 0.004, bpos: 0.26, zs: 0.96, seg: 16 }), null, skinLegFn);
      }
      const sh = K.mesh(MATS.body, 'shin'); knee.add(sh);
      const foot = new THREE.Group(); foot.position.set(0, -d.shin, 0); knee.add(foot);
      this._buildShoe(foot, sg);
      this.legs[side] = { hip, knee, foot };
    }
    this.rig.lHip = this.legs.l.hip; this.rig.rHip = this.legs.r.hip;
    this.rig.lKnee = this.legs.l.knee; this.rig.rKnee = this.legs.r.knee;
    this.rig.lFoot = this.legs.l.foot; this.rig.rFoot = this.legs.r.foot;

    // ---- pelvis / hips
    const PB = new Buf();
    const hipS = isF ? 1.03 : 1.0;
    const pelvisCol = dress ? P.shirt : P.pants;
    PB.add(loftGeo([
      { y: 0.845, w: 0.150 * hipS, d: 0.098, z: 0.0 }, { y: 0.885, w: 0.170 * hipS, d: 0.112, z: 0.002 },
      { y: 0.935, w: 0.174 * hipS, d: 0.114, z: 0.004 }, { y: 0.980, w: 0.168 * hipS, d: 0.108, z: 0.004 }, { y: 1.012, w: 0.152 * hipS, d: 0.096, z: 0.004 },
    ], { seg: 22, e: 0.86 }), null, (lp) => cmul(pelvisCol, 0.90 + 0.12 * smooth((lp.y - 0.85) / 0.12)));
    for (const sg of [-1, 1]) PB.add(SPH(1, 14, 10), mat(sg * 0.066 * hipS, 0.905, -0.062, 0.1, 0, 0, 0.076 * hipS, 0.078, 0.064), cmul(pelvisCol, 0.92));
    // (no belt band: it would poke through untucked shirts; the trousers sit under the hem)
    this.pelvisMesh = PB.mesh(MATS.body, 'pelvis'); this.body.add(this.pelvisMesh);

    // ---- skirts (built for sit and stand, toggled by setPose)
    if (ps === 3 || dress) {
      const skirtCol = dress ? P.shirt : P.pants;
      const skirtFn = (lp) => cmul(skirtCol, 0.86 + 0.16 * smooth((-lp.y) / 0.2));
      // standing skirt: waist -> below the knee
      const SB = new Buf();
      SB.add(loftGeo([
        { y: 0.560, w: 0.192 * hipS, d: 0.152, z: 0.004 }, { y: 0.650, w: 0.186 * hipS, d: 0.148, z: 0.004 },
        { y: 0.770, w: 0.178 * hipS, d: 0.140, z: 0.004 }, { y: 0.880, w: 0.170 * hipS, d: 0.126, z: 0.004 },
        { y: 0.980, w: 0.156 * hipS, d: 0.106, z: 0.004 }, { y: 1.020, w: 0.146 * hipS, d: 0.098, z: 0.004 },
      ], { seg: 24, e: 0.88, capTop: false }), null, skirtFn);
      const sStand = SB.mesh(MATS.body, 'skirtStand'); sStand.visible = false; this.body.add(sStand);
      // seated skirt: draped over the lap
      const secs = [[-0.135, 0.176, 0.104, 0.930], [-0.04, 0.180, 0.104, 0.928], [0.06, 0.184, 0.096, 0.905], [0.16, 0.190, 0.084, 0.872], [0.26, 0.196, 0.070, 0.846], [0.335, 0.202, 0.052, 0.828], [0.360, 0.204, 0.030, 0.822]];
      const secAt = (z) => {
        if (z <= secs[0][0]) return secs[0];
        for (let i = 0; i < secs.length - 1; i++) { const a = secs[i], b = secs[i + 1]; if (z <= b[0]) { const t = (z - a[0]) / (b[0] - a[0]); return [z, lerp(a[1], b[1], t), lerp(a[2], b[2], t), lerp(a[3], b[3], t)]; } }
        return secs[secs.length - 1];
      };
      const sitGeo = paramGeo(24, 10, (u, v, out) => {
        const z = lerp(-0.135, 0.360, v);
        const s = secAt(z); const a = u * Math.PI * 2; const sn = Math.sin(a), cs = Math.cos(a);
        out.set(s[1] * Math.sign(sn) * Math.pow(Math.abs(sn), 0.88) * hipS, s[3] + s[2] * Math.sign(cs) * Math.pow(Math.abs(cs), 0.80), z);
      }, { closedU: true, flip: true });
      const SB2 = new Buf();
      SB2.add(sitGeo, null, skirtFn);
      // close the open ends
      SB2.add(SPH(1, 16, 8), mat(0, 0.928, -0.135, 0, 0, 0, 0.172 * hipS, 0.100, 0.02), skirtCol);
      SB2.add(SPH(1, 16, 8), mat(0, 0.822, 0.360, 0, 0, 0, 0.200 * hipS, 0.030, 0.02), cmul(skirtCol, 0.9));
      const sSit = SB2.mesh(MATS.body, 'skirtSit'); sSit.visible = false; this.body.add(sSit);
      this.skirtStand = sStand; this.skirtSit = sSit;
    }
  }

  _buildShoe(foot, sg) {
    const c = this.cfg, P = this._p, d = this.dim;
    const s = c.shoes.style, L = d.footL;
    const sw = L * 0.192, sz = L * 0.5;
    const B = new Buf();
    const up = P.shoes;
    const soleC = s === 1 ? P.near : cmul(P.white, 0.94);
    const upFn = (lp) => cmul(up, 0.86 + 0.20 * sat((lp.y + 0.065) / 0.055, 0, 1));
    // sole
    B.add(SPH(1, 20, 8), mat(0, -0.069, sz * 0.30, 0, 0, 0, sw, 0.0085, sz * 0.92), soleC);
    B.add(SPH(1, 14, 8), mat(0, -0.064, -sz * 0.42, 0, 0, 0, sw * 0.82, 0.012, sz * 0.26), soleC);
    // upper
    if (s === 1) { // sleek dress shoe
      B.add(SPH(1, 20, 12), mat(0, -0.046, sz * 0.24, 0.04, 0, 0, sw * 0.90, 0.026, sz * 0.86), upFn);
      B.add(SPH(1, 16, 10), mat(0, -0.052, sz * 0.84, 0.1, 0, 0, sw * 0.62, 0.018, sz * 0.26), cmul(up, 1.06));
    } else if (s === 0) { // sneakers
      B.add(SPH(1, 20, 12), mat(0, -0.036, sz * 0.20, 0.04, 0, 0, sw * 0.95, 0.034, sz * 0.82), upFn);
      B.add(SPH(1, 16, 10), mat(0, -0.048, sz * 0.78, 0.0, 0, 0, sw * 0.80, 0.022, sz * 0.28), P.white);
      B.add(SPH(1, 12, 8), mat(0, -0.014, sz * 0.05, 0.35, 0, 0, sw * 0.50, 0.022, sz * 0.32), P.white);    // tongue
      for (let i = 0; i < 3; i++) B.add(BOX(sw * 1.15, 0.005, 0.008), mat(0, -0.019 - i * 0.002, sz * (0.20 + i * 0.15), 0.45, 0, 0), cmul(P.white, 0.86));
    } else { // boots
      B.add(SPH(1, 20, 12), mat(0, -0.040, sz * 0.22, 0.04, 0, 0, sw * 0.94, 0.032, sz * 0.84), upFn);
      B.add(SPH(1, 16, 10), mat(0, -0.050, sz * 0.80, 0.05, 0, 0, sw * 0.78, 0.022, sz * 0.27), upFn);
      B.add(loftGeo([{ y: -0.050, w: sw * 0.84, d: sz * 0.36, z: -sz * 0.16 }, { y: 0.0, w: sw * 0.84, d: sz * 0.34, z: -sz * 0.18 }, { y: 0.062, w: sw * 0.82, d: sz * 0.33, z: -sz * 0.18 }], { seg: 16 }), null, upFn);
      B.add(TOR(sw * 0.84, 0.006, Math.PI * 2, 6, 18), mat(0, 0.055, -sz * 0.18, Math.PI / 2, 0, 0, 1, 0.9, 1), cmul(up, 0.72));
    }
    // ankle quarter (connects to the trouser leg)
    B.add(loftGeo([{ y: -0.070, w: sw * 0.84, d: sz * 0.40, z: -sz * 0.22 }, { y: -0.030, w: sw * 0.86, d: sz * 0.40, z: -sz * 0.22 }, { y: 0.022, w: sw * 0.78, d: sz * 0.36, z: -sz * 0.24 }], { seg: 16 }), null, upFn);
    const m = B.mesh(MATS.body, 'shoe'); m.rotation.y = 0; foot.add(m);
  }

  /* =============================================================== TORSO ==== */
  _torsoLoft(g, infl, yMax, yMin = -0.090) {
    const ys = [-0.090, -0.060, -0.025, 0.015, 0.060, 0.105, 0.150, 0.195, 0.235, 0.272, 0.305, 0.332, 0.355, 0.375, 0.392, 0.408, 0.420, 0.434];
    const secs = [];
    for (const y of ys) {
      if (y < yMin - 0.001 || y > yMax + 0.001) continue;
      const s = torsoSection(g, y);
      secs.push({ y, w: s[1] + infl, d: s[2] + infl, z: s[3] });
    }
    return loftGeo(secs, { seg: 30, e: 0.84 });
  }
  _clothFn(base, g) {
    return (lp) => {
      let k = 0.86 + 0.14 * smooth((lp.y + 0.09) / 0.10);
      k *= 1 - 0.09 * smooth((Math.abs(lp.x) / (torsoSection(g, sat(lp.y, -0.09, 0.43))[1] + 0.05) - 0.74) / 0.26) * smooth((0.40 - lp.y) / 0.12);
      k *= 1 + 0.04 * gauss(lp.y - 0.27, 0.13) * (lp.z > 0.04 ? 1 : 0.35);
      return cmul(base, k);
    };
  }
  _skinFn(base) {
    return (lp) => {
      let k = 0.97 + 0.05 * smooth((lp.y + 0.1) / 0.3);
      k *= 1 - 0.12 * smooth((0.36 - lp.y) / 0.08) * smooth((Math.abs(lp.x) - 0.03) / 0.06);
      return [base[0] * k, base[1] * k, base[2] * k];
    };
  }
  // solid patch over the torso surface between two azimuths / heights
  _torsoPatch(B, g, phi0, phi1, y0, y1, inflate, col, thick = 0.004, nu = 6, nv = 4) {
    const rows = [];
    for (let iv = 0; iv <= nv; iv++) {
      const y = lerp(y0, y1, iv / nv), row = [];
      for (let iu = 0; iu <= nu; iu++) row.push(torsoVec(g, lerp(phi0, phi1, iu / nu), y, inflate));
      rows.push(row);
    }
    B.add(patchGeo(rows, { thick }), null, col);
  }
  // solid patch over the torso surface, mirrored to both sides in phi
  _torsoPatchSym(B, g, phi0, phi1, y0, y1, inflate, col, thick = 0.004, nu = 5, nv = 4) {
    this._torsoPatch(B, g, phi0, phi1, y0, y1, inflate, col, thick, nu, nv);
    this._torsoPatch(B, g, -phi1, -phi0, y0, y1, inflate, col, thick, nu, nv);
  }
  // collar band around the neck (open at the front)
  _collarBand(B, col, y0, y1, r0, r1, gap = 0.30, zc = -0.004, n = 18, thick = 0.006) {
    const rows = [];
    for (let iv = 0; iv <= 2; iv++) {
      const v = iv / 2, y = lerp(y0, y1, v), r = lerp(r0, r1, v), row = [];
      for (let iu = 0; iu <= n; iu++) {
        const phi = lerp(gap, Math.PI * 2 - gap, iu / n);
        row.push(new THREE.Vector3(Math.sin(phi) * r, y, zc + Math.cos(phi) * r * 0.94));
      }
      rows.push(row);
    }
    B.add(patchGeo(rows, { thick }), null, col);
  }
  // collar wing: quad patch built on the +x side and mirrored for the other side
  _wing(B, pts, col, thick = 0.006, mirror = true) {
    const [ti, to, bo, bi] = pts.map((p) => new THREE.Vector3(p[0], p[1], p[2]));
    const rows = [];
    for (let iv = 0; iv <= 3; iv++) {
      const v = iv / 3, row = [];
      for (let iu = 0; iu <= 3; iu++) {
        const u = iu / 3;
        const p = bi.clone().lerp(bo, u).lerp(ti.clone().lerp(to, u), v);
        p.z += 0.0035 * Math.sin(u * Math.PI) * Math.sin(v * Math.PI) + 0.0025 * Math.sin(v * Math.PI);
        row.push(p);
      }
      rows.push(row);
    }
    const geo = patchGeo(rows, { thick });
    B.add(geo, null, col);
    if (mirror) B.add(geo, mat(0, 0, 0, 0, 0, 0, -1, 1, 1), col);
  }
  _torsoShell(g, yBot, yTopFn, inflate, col, nPhi = 34, nV = 8) {
    // garment shell over the torso surface with a per-azimuth top edge (necklines, V cuts)
    const rowFn = (v) => (u, out) => {
      const phi = (u - 0.5) * Math.PI * 2;
      const yt = yTopFn(phi);
      const y = lerp(yBot, yt, v);
      const inf = inflate;
      torsoVec(g, phi, y, inf, out);
    };
    const geo = paramGeo(nPhi, nV, (u, v, out) => { rowFn(v)(u, out); }, { closedU: true });
    return { geo, col };
  }

  _buildTorso() {
    const c = this.cfg, P = this._p, d = this.dim, g = c.gender, isF = g === 'f';
    const style = this._outfitStyle();
    const dress = this._isDress();
    const spine = new THREE.Group(); spine.position.set(0, 1.02, 0); this.body.add(spine); this.rig.spine = spine; this.spine = spine;
    const B = new Buf();
    const shirtC = style === 'dealer' ? P.white : P.shirt;
    const infl = style === 'dealer' ? 0.010 : style === 4 ? 0.018 : style === 3 ? 0.014 : 0.008;
    const bareTorso = style === 5;

    if (bareTorso) {
      // skin torso + garment shell with neckline
      B.add(this._torsoLoft(g, 0.0, 0.434), null, this._skinFn(P.skin));
      const yTop = (phi) => {
        const a = Math.abs(phi);
        if (a < 0.58) return 0.352 + 0.026 * smooth(a / 0.58);                   // front scoop
        if (a < 0.92) return 0.378 + 0.056 * smooth((a - 0.58) / 0.34);           // up to the strap
        if (a < 1.48) return 0.432;                                               // wide strap over the shoulder
        if (a < 2.00) return 0.432 - 0.086 * smooth((a - 1.48) / 0.40);           // back armhole
        return 0.366 + 0.020 * smooth((Math.PI - a) / 0.70);                      // back scoop
      };
      const shell = this._torsoShell(g, -0.104, yTop, 0.009, shirtC, 40, 9);
      B.add(shell.geo, null, (lp) => {
        let k = 0.86 + 0.14 * smooth((lp.y + 0.09) / 0.10);
        k *= 1 + 0.04 * gauss(lp.y - 0.24, 0.12) * (lp.z > 0.04 ? 1 : 0.4);
        return cmul(shirtC, k);
      });
      // hem band closes the bottom edge against the skirt / waistband
      const hb = (y) => torsoSection(g, y);
      B.add(loftGeo([
        { y: -0.108, w: hb(-0.09)[1] + 0.011, d: hb(-0.09)[2] + 0.011, z: hb(-0.09)[3] },
        { y: -0.062, w: hb(-0.062)[1] + 0.011, d: hb(-0.062)[2] + 0.011, z: hb(-0.062)[3] },
      ], { seg: 30, e: 0.84, capTop: false, capBot: false }), null, cmul(shirtC, 0.84));
      if (isF) B.add(SPH(1, 16, 12), mat(0, 0.236, 0.066, 0, 0, 0, 0.100, 0.046, 0.032), (lp) => cmul(shirtC, 0.86 + 0.16 * smooth((lp.y + 0.09) / 0.12)));
    } else {
      B.add(this._torsoLoft(g, infl, 0.434), null, this._clothFn(shirtC, g));
      if (isF) B.add(SPH(1, 18, 12), mat(0, 0.238, 0.068, 0, 0, 0, 0.108, (style === 3 || style === 4 ? 0.048 : 0.052), 0.034), this._clothFn(shirtC, g));
    }

    // ------------------------------------------------------------- per-style details
    const frontZ = (y, extra = 0) => torsoVec(g, 0, y, infl + extra).z;
    if (style === 1) { // T-shirt: ribbed crew collar + chest print
      B.add(TOR(0.060, 0.0085, Math.PI * 2, 8, 26), mat(0, 0.4205, -0.002, Math.PI / 2, 0, 0, 1, 0.94, 1), cmul(shirtC, 0.80));
      this._torsoPatch(B, g, -0.46, 0.46, 0.205, 0.318, infl + 0.0025, cmul(shirtC, 1.22), 0.003, 8, 5);
      this._torsoPatch(B, g, -0.28, 0.28, 0.250, 0.272, infl + 0.005, cmul(shirtC, 0.74), 0.003, 6, 2);
      this._torsoPatch(B, g, -0.15, 0.15, 0.284, 0.297, infl + 0.005, cmul(shirtC, 0.74), 0.003, 4, 2);
    } else if (style === 0) { // polo: collar + placket + buttons
      this._collarBand(B, cmul(shirtC, 1.10), 0.406, 0.441, 0.062, 0.053, 0.34);
      this._wing(B, [[0.010, 0.440, 0.046], [0.052, 0.434, 0.020], [0.074, 0.392, 0.062], [0.022, 0.396, 0.086]], cmul(shirtC, 1.12), 0.005);
      this._torsoPatch(B, g, -0.10, 0.10, 0.290, 0.408, infl + 0.002, cmul(shirtC, 0.86), 0.003, 4, 4);
      for (const y of [0.392, 0.352]) B.add(SPH(0.0046, 8, 6), mat(0, y, frontZ(y, 0.006)), P.white);
      this._torsoPatch(B, g, -0.72, 0.72, 0.268, 0.284, infl + 0.002, cmul(shirtC, 1.20), 0.0025, 12, 2);
    } else if (style === 2) { // button shirt: collar, placket, buttons, pocket
      this._collarBand(B, cmul(shirtC, 1.08), 0.406, 0.443, 0.064, 0.054, 0.26);
      this._wing(B, [[0.010, 0.442, 0.046], [0.056, 0.435, 0.016], [0.082, 0.386, 0.066], [0.024, 0.380, 0.096]], cmul(shirtC, 1.14), 0.006);
      this._torsoPatch(B, g, -0.09, 0.09, -0.086, 0.412, infl + 0.002, cmul(shirtC, 0.92), 0.003, 4, 8);
      for (const y of [0.382, 0.300, 0.214, 0.128, 0.042, -0.044]) B.add(SPH(0.0054, 8, 6), mat(0, y, frontZ(y, 0.007)), P.white);
      this._torsoPatch(B, g, 0.42, 0.84, 0.222, 0.290, infl + 0.0025, cmul(shirtC, 1.06), 0.003, 5, 4);
    } else if (style === 3) { // hoodie: hood, strings, kangaroo pocket, hem band
      const hoodC = cmul(shirtC, 0.86);
      B.add(SPH(1, 20, 14), mat(0, 0.404, -0.082, 0.15, 0, 0, 0.128, 0.082, 0.078), hoodC);
      B.add(SPH(1, 18, 12), mat(0, 0.350, -0.106, 0.35, 0, 0, 0.150, 0.054, 0.052), cmul(shirtC, 0.80));
      B.add(TOR(0.062, 0.016, Math.PI * 2, 10, 24), mat(0, 0.414, 0.004, Math.PI / 2 - 0.12, 0, 0, 1, 0.95, 1), hoodC);
      for (const sg of [-1, 1]) {
        const p0 = new THREE.Vector3(sg * 0.030, 0.408, 0.072), p1 = new THREE.Vector3(sg * 0.038, 0.350, 0.098), p2 = new THREE.Vector3(sg * 0.034, 0.292, 0.108);
        B.add(sweepGeo([p0, p1, p2], [0.0052, 0.0050, 0.0048], { seg: 6 }), null, P.white);
        B.add(SPH(0.0068, 8, 6), mat(sg * 0.034, 0.288, 0.109), P.white);
      }
      // kangaroo pocket
      this._torsoPatch(B, g, -0.70, 0.70, 0.020, 0.155, infl + 0.004, cmul(shirtC, 0.90), 0.004, 12, 5);
      this._torsoPatch(B, g, -0.66, 0.66, 0.146, 0.158, infl + 0.007, cmul(shirtC, 1.10), 0.003, 12, 2);
      // hem band
      B.add(loftGeo([{ y: -0.094, w: torsoSection(g, -0.09)[1] + infl + 0.006, d: torsoSection(g, -0.09)[2] + infl + 0.006, z: torsoSection(g, -0.09)[3] }, { y: -0.058, w: torsoSection(g, -0.058)[1] + infl + 0.006, d: torsoSection(g, -0.058)[2] + infl + 0.006, z: torsoSection(g, -0.058)[3] }], { seg: 30, e: 0.84, capTop: false, capBot: false }), null, hoodC);
    } else if (style === 4) { // suit jacket over shirt + tie
      // shirt underneath (stops below the jacket neckline so no white ring shows at the neck)
      B.add(this._torsoLoft(g, 0.004, 0.424), null, this._clothFn(P.white, g));
      // jacket shell with a V opening
      const yV = (phi) => {
        const a = Math.abs(phi);
        if (a < 0.52) return lerp(0.250, 0.442, smooth(a / 0.52));
        return 0.442;
      };
      const shell = this._torsoShell(g, -0.094, yV, infl, shirtC, 72, 10);
      B.add(shell.geo, null, this._clothFn(shirtC, g));
      // lapels (slightly lighter satin edge)
      const lapC = cmul(shirtC, 1.35);
      this._wing(B, [[0.012, 0.430, 0.056], [0.056, 0.402, 0.048], [0.080, 0.318, 0.094], [0.026, 0.290, 0.104]], lapC, 0.006);
      // shirt collar points over the jacket
      this._wing(B, [[0.008, 0.436, 0.040], [0.044, 0.430, 0.016], [0.058, 0.398, 0.056], [0.018, 0.394, 0.076]], P.white, 0.004);
      // tie: blade + knot
      B.add(patchGeo([
        [torsoVec(g, -0.105, 0.268, 0.011), torsoVec(g, 0.105, 0.268, 0.011)],
        [torsoVec(g, -0.085, 0.340, 0.011), torsoVec(g, 0.085, 0.340, 0.011)],
        [torsoVec(g, -0.050, 0.398, 0.011), torsoVec(g, 0.050, 0.398, 0.011)],
      ], { thick: 0.005 }), null, P.tie);
      B.add(SPH(1, 12, 10), mat(0, 0.414, frontZ(0.414, 0.014), 0, 0, 0, 0.020, 0.016, 0.012), P.tie);
      // buttons + pocket square + pocket flaps
      for (const y of [0.212, 0.150]) B.add(SPH(0.0085, 10, 8), mat(0, y, frontZ(y, 0.021)), cmul(shirtC, 0.55));
      this._torsoPatch(B, g, 0.56, 0.78, 0.296, 0.316, infl + 0.004, P.white, 0.003, 4, 3);
      this._torsoPatch(B, g, 0.46, 0.88, 0.150, 0.164, infl + 0.0175, cmul(shirtC, 0.72), 0.004, 5, 2);
      this._torsoPatch(B, g, -0.88, -0.46, 0.150, 0.164, infl + 0.0175, cmul(shirtC, 0.72), 0.004, 5, 2);
    } else if (style === 'dealer') { // white shirt + black vest + bow tie + name badge
      B.add(this._torsoLoft(g, 0.006, 0.436), null, this._clothFn(P.white, g));
      const vestC = P.dark;
      const yVest = (phi) => {
        const a = Math.abs(phi);
        return 0.434 - 0.196 * (1 - smooth(a / 0.66));
      };
      const shell = this._torsoShell(g, -0.080, yVest, infl + 0.004, vestC, 72, 10);
      B.add(shell.geo, null, (lp) => {
        let k = 0.90 + 0.16 * smooth((lp.y + 0.08) / 0.12);
        k *= 1 + 0.30 * gauss(lp.y - 0.27, 0.12) * (lp.z > 0.05 ? 1 : 0.5);
        return cmul(vestC, k);
      });
      // vest buttons
      for (const y of [0.205, 0.140, 0.075, 0.010]) B.add(SPH(0.0075, 10, 8), mat(0, y, frontZ(y, 0.016)), C('#6a6d75'));
      // shirt collar + wings
      this._collarBand(B, P.white, 0.406, 0.443, 0.061, 0.052, 0.30);
      this._wing(B, [[0.010, 0.442, 0.044], [0.050, 0.435, 0.016], [0.068, 0.396, 0.060], [0.020, 0.390, 0.086]], P.white, 0.005);
      // bow tie: two satin wings + knot
      const bz = frontZ(0.418, 0.020) + 0.006;
      for (const sg of [-1, 1]) {
        B.add(BOX(0.036, 0.026, 0.011), mat(sg * 0.025, 0.418, bz, 0, sg * -0.25, sg * 0.10, 1, 1, 1), P.near);
        B.add(BOX(0.012, 0.020, 0.010), mat(sg * 0.0085, 0.418, bz + 0.002), cmul(P.near, 1.2));
      }
      B.add(BOX(0.016, 0.022, 0.016), mat(0, 0.418, bz + 0.002), cmul(P.near, 0.9));
      // gold name badge
      this._torsoPatch(B, g, 0.36, 0.74, 0.262, 0.292, infl + 0.008, P.gold, 0.004, 5, 3);
      this._torsoPatch(B, g, 0.40, 0.70, 0.271, 0.279, infl + 0.011, cmul(P.gold, 0.45), 0.002, 4, 2);
    }

    this.torsoMesh = B.mesh(MATS.body, 'torso'); spine.add(this.torsoMesh);

    // ---- neck (skin, attached to the spine so the head can turn)
    const NB = new Buf();
    const nr = d.neckR;
    NB.add(loftGeo([
      { y: -0.055, w: nr * 1.24, d: nr * 1.26, z: -0.012 }, { y: 0.0, w: nr * 1.10, d: nr * 1.14, z: -0.006 },
      { y: 0.045, w: nr * 1.0, d: nr * 1.05, z: 0.0 }, { y: 0.090, w: nr * 0.99, d: nr * 1.03, z: 0.004 },
    ], { seg: 18, e: 0.95 }), null, (lp) => cmul(P.skin, 0.99 - 0.17 * smooth((lp.y + 0.01) / 0.09)));
    const neckMesh = NB.mesh(MATS.skin, 'neck'); neckMesh.position.set(0, 0.398, 0.002); spine.add(neckMesh);
  }

  /* ================================================================ ARMS ==== */
  _buildArms() {
    const c = this.cfg, P = this._p, d = this.dim, g = c.gender;
    const style = this._outfitStyle();
    const bare = style === 5;
    const longSleeve = style === 2 || style === 3 || style === 4 || style === 'dealer';
    const sleeveC = style === 'dealer' ? P.white : P.shirt;
    const r = d.armR;
    this.arms = {};
    this.handMeshes = {};
    for (const side of ['l', 'r']) {
      const sg = side === 'l' ? -1 : 1;
      const sh = new THREE.Group(); sh.position.set(sg * d.shoulderX, d.shoulderY, 0); this.spine.add(sh);
      // ---- upper arm (+ deltoid, + sleeve)
      const L = d.upperArm;
      const UB = new Buf();
      const shortFn = (lp) => (lp.y > -0.108 ? cmul(sleeveC, 0.88 + 0.14 * smooth((lp.y + 0.108) / 0.10)) : [P.skin[0] * (0.94 - 0.06 * smooth((-lp.y - 0.11) / 0.1)), P.skin[1] * (0.94 - 0.06 * smooth((-lp.y - 0.11) / 0.1)), P.skin[2] * (0.94 - 0.06 * smooth((-lp.y - 0.11) / 0.1))]);
      const ex = bare ? 0 : 0.007;
      const armLoft = limbGeo(r[0] + ex, r[2] + ex, L, { zs: 0.97, bulge: 0.003, bpos: 0.22, seg: 16, cap: 0.028 });
      const armCol = bare ? this._skinFn(P.skin) : longSleeve ? (lp) => cmul(sleeveC, 0.90 + 0.14 * smooth((lp.y + L) / 0.2)) : shortFn;
      UB.add(armLoft, null, armCol);
      // deltoid cap (blends the arm into the shoulder)
      UB.add(SPH(1, 18, 14), mat(sg * -0.006, -0.004, 0, 0, 0, 0, (r[0] + ex) * 0.98, (r[0] + ex) * 1.06, (r[0] + ex) * 0.98), bare ? this._skinFn(P.skin) : (lp) => cmul(sleeveC, 0.94 + 0.10 * smooth((lp.y + 0.05) / 0.08)));
      if (!bare && !longSleeve) { // short sleeve cuff
        UB.add(TOR(r[0] + 0.006, 0.0075, Math.PI * 2, 7, 20), mat(0, -0.106, 0, Math.PI / 2, 0, 0, 1, 0.96, 1), cmul(sleeveC, 0.82));
      }
      const upMesh = UB.mesh(MATS.body, 'upperArm'); sh.add(upMesh);

      // ---- forearm (+ elbow, + cuff)
      const el = new THREE.Group(); el.position.set(0, -L, 0); sh.add(el);
      const F = d.foreArm;
      const FB = new Buf();
      const foreEx = bare ? 0 : 0.007;
      const foreCol = bare ? this._skinFn(P.skin) : longSleeve ? (lp) => cmul(sleeveC, 0.90 + 0.14 * smooth((lp.y + F) / 0.24)) : this._skinFn(P.skin);
      FB.add(limbGeo(r[3] + foreEx, r[6] + foreEx, F, { zs: 0.95, bulge: 0.006 + foreEx * 0.3, bpos: 0.20, seg: 16, cap: 0.03 }), null, foreCol);
      FB.add(SPH(1, 16, 12), mat(0, 0.004, 0, 0, 0, 0, (r[3] + foreEx) * 1.02, (r[3] + foreEx) * 1.04, (r[3] + foreEx) * 1.0), foreCol);
      if (longSleeve) {
        // cuff
        const cuffC = style === 2 || style === 'dealer' ? P.white : cmul(sleeveC, 0.80);
        FB.add(loftGeo([{ y: -F - 0.006, w: r[6] + 0.010, d: (r[6] + 0.010) * 0.95 }, { y: -F + 0.040, w: r[6] + 0.014, d: (r[6] + 0.014) * 0.95 }], { seg: 16, capTop: false }), null, (lp) => cmul(cuffC, 0.92 + 0.12 * smooth((lp.y + F) / 0.05)));
        if (style === 2 || style === 'dealer' || style === 4) { // shirt cuff peeking out
          FB.add(loftGeo([{ y: -F - 0.020, w: r[6] + 0.007, d: (r[6] + 0.007) * 0.95 }, { y: -F - 0.002, w: r[6] + 0.008, d: (r[6] + 0.008) * 0.95 }], { seg: 16 }), null, P.white);
        }
        if (style === 4) FB.add(SPH(0.005, 8, 6), mat(sg * (r[6] + 0.008), -F - 0.014, 0.004), cmul(P.tie, 0.8));
      } else if (!bare) { // rolled short sleeve edge on the forearm start
        FB.add(TOR(r[3] + 0.004, 0.006, Math.PI * 2, 7, 18), mat(0, -0.004, 0, Math.PI / 2, 0, 0, 1, 0.95, 1), cmul(sleeveC, 0.84));
      }
      const foreMesh = FB.mesh(MATS.body, 'forearm'); el.add(foreMesh);

      // ---- hand
      const wr = new THREE.Group(); wr.position.set(0, -F, 0); el.add(wr);
      this.handMeshes[side] = {};
      for (const pn of ['relax', 'flat', 'fist']) {
        const hg = this._makeHand(sg, pn);
        const hm = new THREE.Mesh(hg, MATS.skin);
        hm.castShadow = true; hm.receiveShadow = true; hm.name = 'hand-' + pn; hm.visible = false;
        wr.add(hm);
        this.handMeshes[side][pn] = hm;
      }
      // held prop: chip stack (trick) and cards (peek/deal) — hidden until used
      this.arms[side] = { sh, el, wr };
      this.rig[side + 'Shoulder'] = sh; this.rig[side + 'Elbow'] = el; this.rig[side + 'Wrist'] = wr;
    }
    this._buildProps();
  }

  _makeHand(sg, pose) {
    const d = this.dim, P = this._p, s = d.handS;
    const B = new Buf();
    const curl = { relax: [0.30, 0.42, 0.32], flat: [0.10, 0.15, 0.10], fist: [1.30, 1.50, 0.95] }[pose] || [0.3, 0.4, 0.3];
    const spread = pose === 'flat' ? 1.10 : 1.0;
    const skinBase = P.skin;
    const palm = loftGeo([
      { y: 0.024 * s, w: 0.0185 * s, d: 0.025 * s, z: 0.002 * s },
      { y: 0.0, w: 0.0200 * s, d: 0.030 * s, z: 0.003 * s },
      { y: -0.030 * s, w: 0.0190 * s, d: 0.036 * s, z: 0.004 * s },
      { y: -0.062 * s, w: 0.0172 * s, d: 0.042 * s, z: 0.004 * s },
      { y: -0.090 * s, w: 0.0150 * s, d: 0.044 * s, z: 0.003 * s },
      { y: -0.100 * s, w: 0.0110 * s, d: 0.040 * s, z: 0.002 * s },
    ], { seg: 16, e: 0.82 });
    B.add(palm, null, (lp) => cmul(skinBase, 0.92 + 0.09 * smooth((lp.y + 0.10 * s) / (0.09 * s))));
    B.add(SPH(1, 12, 10), mat(-0.003 * s, -0.030 * s, 0.024 * s, 0, 0, 0, 0.016 * s, 0.024 * s, 0.016 * s), cmul(skinBase, 0.95));
    const fz = [0.0310, 0.0105, -0.0100, -0.0305], fl = [0.070, 0.078, 0.072, 0.056], fr = [0.0092, 0.0096, 0.0090, 0.0080];
    const dirOf = (a) => new THREE.Vector3(-Math.sin(a), -Math.cos(a), 0);
    for (let i = 0; i < 4; i++) {
      const z = fz[i] * spread * s, L = fl[i] * s, r0 = fr[i] * s;
      const a1 = curl[0] + (i === 3 ? 0.06 : 0) - (i === 0 ? 0.03 : 0), a2 = a1 + curl[1], a3 = a2 + curl[2];
      const p0 = new THREE.Vector3(0.001 * s, -0.084 * s, z);
      const p1 = p0.clone().addScaledVector(dirOf(a1), L * 0.40);
      const p2 = p1.clone().addScaledVector(dirOf(a2), L * 0.32);
      const p3 = p2.clone().addScaledVector(dirOf(a3), L * 0.28);
      B.add(sweepGeo([p0, p1, p2, p3], [r0, r0 * 0.95, r0 * 0.87, r0 * 0.64], { seg: 8, ref: [0, 0, 1] }), null,
        (lp) => cmul(skinBase, 0.90 + 0.10 * smooth((lp.y + 0.155 * s) / (0.05 * s))));
    }
    let tb;
    if (pose === 'fist') tb = [[-0.002, -0.022, 0.026], [-0.014, -0.050, 0.046], [-0.026, -0.074, 0.036], [-0.030, -0.086, 0.016]];
    else if (pose === 'flat') tb = [[-0.002, -0.022, 0.026], [0.004, -0.048, 0.052], [0.008, -0.076, 0.062], [0.008, -0.096, 0.060]];
    else tb = [[-0.002, -0.022, 0.026], [0.002, -0.046, 0.046], [0.004, -0.072, 0.050], [0.004, -0.092, 0.044]];
    B.add(sweepGeo(tb.map((p) => new THREE.Vector3(p[0] * s, p[1] * s, p[2] * s)), [0.0135 * s, 0.0120 * s, 0.0104 * s, 0.0080 * s], { seg: 8 }), null, cmul(skinBase, 0.94));
    let geo = B.build();
    if (sg < 0) { const B2 = new Buf(); B2.add(geo, mat(0, 0, 0, 0, 0, 0, -1, 1, 1), null); geo = B2.build(); }
    return geo;
  }

  // small props held in the hands during actions: chip stack (right hand) + two cards (left hand) / dealt card (right hand)
  _buildProps() {
    const P = this._p;
    // chips: 5-chip stack held by the right hand (hand-local: palm towards -x, fingers down)
    const CB = new Buf();
    const chipCols = [P.white, P.red, C('#2f8f5b'), P.near, C('#e6e2d8')];
    for (let i = 0; i < 5; i++) {
      const y = -0.052 - i * 0.0105;
      CB.add(CYL(0.021, 0.021, 0.0095, 18), mat(0, y, 0.004, 0, 0, Math.PI / 2), chipCols[i]);
      CB.add(CYL(0.0225, 0.0225, 0.0035, 18), mat(0, y, 0.004, 0, 0, Math.PI / 2), cmul(chipCols[i], 0.72));
    }
    this.chipProp = CB.mesh(MATS.gloss, 'chipProp'); this.chipProp.visible = false; this.chipProp.castShadow = true;
    this.arms.r.wr.add(this.chipProp);
    // cards for peek (left hand) — 2 small white cards
    const mkCard = () => {
      const B = new Buf();
      B.add(BOX(0.058, 0.086, 0.0022), null, P.white);
      return B;
    };
    const KB = new Buf();
    KB.add(BOX(0.058, 0.086, 0.0022), mat(0, 0, 0, 0, 0, 0.10), P.white);
    KB.add(BOX(0.058, 0.086, 0.0022), mat(0.004, 0.002, 0.003, 0, 0, -0.06), cmul(P.white, 0.94));
    this.peekProp = KB.mesh(MATS.body, 'peekProp'); this.peekProp.visible = false; this.peekProp.castShadow = false;
    this.peekProp.position.set(-0.014, -0.090, 0.004); this.peekProp.rotation.set(0.15, 0.35, 0.25);
    this.arms.l.wr.add(this.peekProp);
    // single dealt card in the right hand
    const DB = new Buf();
    DB.add(BOX(0.058, 0.086, 0.0022), null, P.white);
    this.dealProp = DB.mesh(MATS.body, 'dealProp'); this.dealProp.visible = false; this.dealProp.castShadow = false;
    this.dealProp.position.set(-0.010, -0.086, 0.004); this.dealProp.rotation.set(0.2, 0.2, 0.2);
    this.arms.r.wr.add(this.dealProp);
  }

  /* ========================================================== ACCESSORIES ==== */
  _buildAccessories() {
    const c = this.cfg, P = this._p;
    if (c.accessory === 1) {
      const B = new Buf();
      const y = 0.404, r = 0.060; const zc = -0.002;
      const pts = [];
      for (let i = 0; i <= 16; i++) { const a = lerp(-1.15, 1.15, i / 16); pts.push(new THREE.Vector3(Math.sin(a) * r, y - 0.018 * Math.cos(a) + 0.018 - 0.024 * (1 - Math.cos(a)), zc + Math.cos(a) * r * 0.94)); }
      B.add(sweepGeo(pts, 0.0040, { seg: 6 }), null, P.gold);
      B.add(CYL(0.011, 0.011, 0.006, 14), mat(0, y - 0.046, zc + r * 0.94 + 0.004, Math.PI / 2, 0, 0), P.gold);
      const m = B.mesh(MATS.metal, 'chain'); this.spine.add(m);
    } else if (c.accessory === 2) {
      const d = this.dim, r = d.armR[6] + 0.011;
      const B = new Buf();
      B.add(CYL(r, r, 0.024, 18), mat(0, -0.020, 0), C('#2b2219'));
      B.add(CYL(0.017, 0.017, 0.010, 18), mat(-r - 0.001, -0.020, 0, 0, 0, Math.PI / 2), P.gold);
      B.add(CYL(0.0115, 0.0115, 0.012, 16), mat(-r - 0.003, -0.020, 0, 0, 0, Math.PI / 2), C('#f2efe4'));
      const m = B.mesh(MATS.gloss, 'watch'); this.arms.l.wr.add(m);
    }
  }

  _setHandPose(name) {
    for (const side of ['l', 'r']) {
      const h = this.handMeshes[side]; if (!h) continue;
      for (const k of Object.keys(h)) h[k].visible = (k === name);
    }
  }

  // ------------------------------------------------------------- bubble -----
  _initBubble() {
    const { c, ctx } = mkCanvas(512, 256);
    this.bubbleCanvas = c; this.bubbleCtx = ctx;
    this.bubbleTex = makeTex(c);
    const mat = new THREE.SpriteMaterial({ map: this.bubbleTex, transparent: true, depthWrite: false });
    this.bubbleSprite = new THREE.Sprite(mat);
    this.bubbleSprite.center.set(0.5, 0);
    this.bubbleSprite.scale.set(1.08, 0.54, 1);
    this.bubbleSprite.visible = false;
    this.bubbleSprite.renderOrder = 20;
    this.root.add(this.bubbleSprite);
    this.bubbleY = this.poseName === 'stand' ? 1.94 : 1.56;
    this.bubbleSprite.position.set(0, this.bubbleY, 0);
    this.bubbleKind = null; this.bubbleTime = 0; this.bubbleQueue = [];
  }

  _bubblePosition() {
    if (!this.bubbleSprite) return;
    const top = this.poseName === 'stand' ? 1.94 : 1.56;
    this.bubbleSprite.position.set(0, top, 0);
  }

  showBubbleNow(text, secs, opts) {
    drawBubble(this.bubbleCanvas, text, opts || {});
    this.bubbleTex.needsUpdate = true;
    this.bubbleSprite.visible = true;
    this.bubbleTime = secs;
    this.bubbleKind = opts && opts.kind ? opts.kind : 'chat';
    this._bubblePosition();
  }

  say(text, secs = 4) {
    const t = String(text || '').trim();
    if (!t) return;
    if (this.bubbleKind === 'chat' && this.bubbleTime > 0 && this.bubbleSprite.visible) {
      const cur = this.chatLines || [];
      cur.push(t);
      while (cur.length > 4) cur.shift();
      this.chatLines = cur;
      this.showBubbleNow(cur.join('\n'), secs, { kind: 'chat' });
      return;
    }
    if (this.bubbleSprite.visible && this.bubbleTime > 0) {
      if (this.bubbleQueue.length < 3) this.bubbleQueue.push({ text: t, secs, opts: { kind: 'chat' } });
      return;
    }
    this.chatLines = [t];
    this.showBubbleNow(t, secs, { kind: 'chat' });
  }

  emote(id) {
    const e = EMOTE_BY_ID[id];
    const label = e ? e.label : String(id);
    const emoji = e ? e.emoji : '😀';
    const opts = { kind: 'emote', emojiFront: emoji, border: '#f2c75c' };
    if (this.bubbleSprite.visible && this.bubbleTime > 0) {
      if (this.bubbleQueue.length < 3) this.bubbleQueue.push({ text: label, secs: 2.2, opts });
    } else {
      this.chatLines = null;
      this.showBubbleNow(label, 2.2, opts);
    }
    this.playAction(ACTIONS[id] ? id : 'goodhand');
  }

  _updateBubble(dt) {
    if (this.bubbleTime > 0) {
      this.bubbleTime -= dt;
      if (this.bubbleTime <= 0) { this.bubbleSprite.visible = false; this.bubbleKind = null; this.chatLines = null; }
    }
    if ((!this.bubbleSprite.visible || this.bubbleTime <= 0) && this.bubbleQueue.length) {
      const n = this.bubbleQueue.shift();
      this.chatLines = n.opts.kind === 'chat' ? [n.text] : null;
      this.showBubbleNow(n.text, n.secs, n.opts);
    }
  }

  // ------------------------------------------------------------- pose/action -
  setPose(name) {
    this.poseName = this.isDealer ? 'stand' : (POSES[name] ? name : 'sit');
    this.base = POSES[this.poseName];
    this.body.position.y = this.base.bodyY;
    this.bubbleY = this.poseName === 'stand' ? 1.94 : 1.56;
    this._setHandPose(this.base.handPose || 'relax');
    if (this.skirtStand) { this.skirtSit.visible = this.poseName === 'sit'; this.skirtStand.visible = this.poseName !== 'sit'; }
    this._applyPose(null);
    this._bubblePosition();
  }

  playAction(name) {
    const def = ACTIONS[name];
    if (!def) return 0;
    if (this.actionResolve) { const r = this.actionResolve; this.actionResolve = null; r(); }
    this.action = { name, def, t: 0, dur: def.dur / 1000 };
    this.exprName = def.expr || 'neutral';
    this.exT = { ...(EXPR[this.exprName] || EXPR.neutral) };
    return def.dur;
  }

  setExpression(name) {
    if (!EXPR[name]) name = 'neutral';
    this.autoExpr = name;
    if (!this.action) { this.exprName = name; this.exT = { ...EXPR[name] }; }
  }

  setVisible(v) {
    this.visible = v;
    this.root.visible = v;
    if (!v) this.bubbleQueue.length = 0;
  }

  getHeadWorldPos(out = new THREE.Vector3()) {
    this.rig.head.getWorldPosition(out);
    out.y += 0.10 * (this.headScale || 1);
    return out;
  }

  // ---------------------------------------------------------------- update ---
  update(dt, dtReal) {
    const rig = this.rig;
    this.t += dt;
    let p = -1, def = null, an = null;
    if (this.action) {
      this.action.t += dt;
      p = this.action.t / this.action.dur;
      def = this.action.def; an = this.action.name;
      if (p >= 1) {
        this.action = null; p = -1; an = null; def = null;
        const back = this.autoExpr || 'neutral';
        this.exprName = back; this.exT = { ...(EXPR[back] || EXPR.neutral) };
        if (this.actionResolve) { const r = this.actionResolve; this.actionResolve = null; r(); }
      }
    }
    const k = 1 - Math.exp(-dt * 9);
    for (const key in this.exT) {
      const v = this.exT[key];
      if (typeof v === 'number') this.ex[key] += (v - this.ex[key]) * k;
    }
    this._applyPose(def && p >= 0 ? { def, p, name: an } : null);
    this._applyFace(dtReal ?? dt);
    this._updateBubble(dtReal ?? dt);
  }

  _applyPose(act) {
    const rig = this.rig, base = this.base, t = this.t + this.lookSeed;
    const amp = act ? 0.25 : 1;
    const breath = Math.sin(t * 1.6) * 0.012 * amp;
    const sway = Math.sin(t * 0.47) * 0.018 * amp;
    const idle = {
      spine: [breath, sway * 0.4, Math.sin(t * 0.37 + 1) * 0.010 * amp],
      neck: [0, 0, 0],
      head: [Math.sin(t * 0.23 + 2) * 0.022 * amp, Math.sin(t * 0.31) * 0.09 * amp + Math.sin(t * 0.13 + 1) * 0.05 * amp, Math.sin(t * 0.27 + 0.5) * 0.02 * amp],
      lShoulder: [-breath * 0.5, 0, -breath * 0.5], rShoulder: [-breath * 0.5, 0, breath * 0.5],
      lElbow: [0, 0, 0], rElbow: [0, 0, 0], lWrist: [0, 0, 0], rWrist: [0, 0, 0],
      lHip: [0, 0, 0], rHip: [0, 0, 0], lKnee: [0, 0, 0], rKnee: [0, 0, 0], lFoot: [0, 0, 0], rFoot: [0, 0, 0],
    };
    const names = ['spine', 'neck', 'head', 'lHip', 'rHip', 'lKnee', 'rKnee', 'lFoot', 'rFoot', 'lShoulder', 'rShoulder', 'lElbow', 'rElbow', 'lWrist', 'rWrist'];
    const d = act ? act.def : null;
    for (let i = 0; i < names.length; i++) {
      const n = names[i], b = base[n] || ZERO3, o = idle[n] || ZERO3;
      const a = d && d[n] ? sampleTrack(d[n], act.p) : null;
      rig[n].rotation.set(b[0] + o[0] + (a ? a[0] : 0), b[1] + o[1] + (a ? a[1] : 0), b[2] + o[2] + (a ? a[2] : 0));
    }
    const hips = d && d.hips ? sampleTrack(d.hips, act.p) : null;
    const hy = (hips ? hips[1] : 0) + Math.sin(t * 1.6) * 0.0018 * amp;
    this.body.position.y = base.bodyY + hy;

    // hands + props depending on the action
    let handR = base.handPose || 'relax', handL = base.handPose || 'relax';
    if (d) { if (d.handR) handR = d.handR; if (d.handL) handL = d.handL; }
    const key = handL + '|' + handR;
    if (key !== this._handKey) {
      this._handKey = key;
      for (const pn of ['relax', 'flat', 'fist']) { this.handMeshes.l[pn].visible = pn === handL; this.handMeshes.r[pn].visible = pn === handR; }
    }
    // props
    const an = act ? act.name : null, pp = act ? act.p : 0;
    const chipsOn = an === 'trick' && pp > 0.10 && pp < 0.94;
    const peekOn = an === 'peek' && pp > 0.18 && pp < 0.88;
    const dealOn = an === 'deal' && pp > 0.04 && pp < 0.96;
    if (this.chipProp.visible !== chipsOn) this.chipProp.visible = chipsOn;
    if (this.peekProp.visible !== peekOn) this.peekProp.visible = peekOn;
    if (this.dealProp.visible !== dealOn) this.dealProp.visible = dealOn;
    if (chipsOn) this.chipProp.rotation.x = Math.sin(pp * Math.PI * 7) * 0.45;
    if (peekOn) this.peekProp.rotation.z = 0.25 + 0.14 * Math.sin(pp * Math.PI * 2.5);
    if (dealOn) this.dealProp.rotation.x = 0.2 + 0.6 * smooth(pp * 3);
  }

  _applyFace(dt) {
    const ex = this.ex, t = this.t + this.lookSeed;
    this.blinkTimer -= dt;
    if (this.blinkTimer <= 0) { this.blink = 1; this.blinkTimer = 2.0 + Math.random() * 3.4; }
    if (this.blink > 0) this.blink = Math.max(0, this.blink - dt * 8.5);
    const blinkK = Math.sin(Math.min(1, this.blink) * Math.PI);
    // look around: eyes lead, head follows slightly
    const lk = Math.sin(t * 0.31) * 0.20 + Math.sin(t * 0.17 + 1.1) * 0.10;
    const lp2 = Math.sin(t * 0.23 + 2.0) * 0.08;
    const eyeOpenBase = sat(ex.eye, 0, 1.25);
    for (const e of this.eyes) {
      let o = eyeOpenBase * (1 - 0.94 * blinkK);
      if (e.sg === -1 && ex.wink > 0.5) o = 0.06;
      const close = sat(1 - o, 0, 1);
      e.lid.rotation.x = 0.02 + 0.88 * close;
      e.g.rotation.y = lk * 0.85;
      e.g.rotation.x = -lp2 * 0.7;
    }
    for (const b of this.brows) {
      b.g.position.y = b.baseY + ex.browY;
      b.g.position.x = b.sg * (0.0115 - 0.0016 * Math.max(0, ex.browA));
      b.g.rotation.z = b.sg * ex.browA * 0.95;
    }
    this._updateMouth(ex.smile, sat(ex.open, 0, 1));
    // head follows the look a little
    if (this.rig.neck && !(this.action && this.action.name === 'peek')) {
      this.rig.head.rotation.y += lk * 0.30;
      this.rig.head.rotation.x += lp2 * 0.35 - (ex.eye < 0.2 ? -0.06 : 0) - Math.max(0, ex.eye - 1) * -0.12;
    }
  }

  dispose() {
    if (this.bubbleTex) this.bubbleTex.dispose();
    if (this.bubbleSprite && this.bubbleSprite.material) this.bubbleSprite.material.dispose();
    if (this.lensMesh && this.lensMesh.material !== MATS.lens) this.lensMesh.material.dispose();
    this.root.traverse((o) => {
      if (o.isMesh && o.geometry && o.geometry.userData && o.geometry.userData.own) o.geometry.dispose();
    });
  }
}

const ZERO3 = [0, 0, 0];
const K = (pairs) => pairs;
const mm = (a) => [a[0], -a[1], -a[2]];
const holdT = (a, t0 = 0.24, t1 = 0.76) => [[0, [0, 0, 0]], [t0, a], [t1, a], [1, [0, 0, 0]]];
const beatT = (a, n = 3, t0 = 0.16, t1 = 0.94) => {
  const out = [[0, [0, 0, 0]]]; const span = (t1 - t0) / (n * 2 - 1);
  for (let i = 0; i < n * 2 - 1; i++) { const k = i % 2 === 0 ? 1 : 0.45; out.push([+(t0 + i * span).toFixed(3), [a[0] * k, a[1] * k, a[2] * k]]); }
  out.push([1, [0, 0, 0]]);
  return out;
};
// Peak hand poses (offsets [x,y,z] from the seated base, right arm; `sym` mirrors to the left arm).
// Solved against the real rig so hands land on the rail, at the face, etc. instead of clipping the table.
const PEAKS = {
  // ------------------------------------------------------------ main actions
  think: { dur: 1700, expr: 'think', rS: [-0.30, -0.19, -0.19], rE: [-1.26, 0, -0.06], rW: [-0.33, 0.01, -0.43],
    head: [0.05, -0.06, 0.10], spine: [0.05, 0, 0] },
  check: { dur: 950, expr: 'neutral', pattern: 'beat', beats: 3, rS: [-0.22, -0.10, -0.11], rE: [0.28, 0, -0.03], rW: [-0.07, 0.09, 0.01],
    spine: [0.05, 0, 0], head: [0.04, 0, 0.05] },
  call: { dur: 820, expr: 'neutral', rS: [-0.39, -0.20, -0.18], rE: [0.55, 0, 0.02], rW: [-0.12, 0.13, -0.11], spine: [0.08, 0, 0] },
  raise: { dur: 900, expr: 'cool', pattern: 'beat', beats: 2, rS: [-0.29, 0.03, -0.08], rE: [0.01, 0, 0.04], rW: [-0.33, 0.20, -0.49],
    spine: [0.06, 0, 0], head: [-0.03, 0.06, 0] },
  allin: { dur: 1200, expr: 'grit', sym: true, rS: [-0.54, -0.16, -0.35], rE: [0.72, 0, 0.09], rW: [-0.15, 0.01, -0.17],
    spine: [0.15, 0, 0], head: [-0.06, 0, 0.05] },
  fold: { dur: 900, expr: 'sad', rS: [-0.14, 0.03, 0.01], rE: [0.11, 0, -0.06], rW: [-0.08, 0.30, 0.03],
    spine: [0.06, 0, 0], head: [0.14, 0.10, 0] },
  show: { dur: 1300, expr: 'smile', rS: [-0.19, 0.0, -0.12], rE: [-0.10, 0, 0.04], rW: [-0.41, 0.11, -0.27],
    spine: [0.06, 0, 0], head: [0.02, -0.14, 0] },
  lose: { dur: 2200, expr: 'sad', raw: {
    spine: [[0, [0, 0, 0]], [0.25, [0.24, 0, 0]], [0.8, [0.22, 0, 0]], [1, [0, 0, 0]]],
    neck: [[0, [0, 0, 0]], [0.25, [0.16, 0, 0]], [0.8, [0.14, 0, 0]], [1, [0, 0, 0]]],
    head: [[0, [0, 0, 0]], [0.25, [0.22, 0, 0.06]], [0.8, [0.20, 0, 0.06]], [1, [0, 0, 0]]],
    lShoulder: [[0, [0, 0, 0]], [0.25, [0.08, 0.08, 0.10]], [0.8, [0.08, 0.08, 0.10]], [1, [0, 0, 0]]],
    rShoulder: [[0, [0, 0, 0]], [0.25, [0.08, -0.08, -0.10]], [0.8, [0.08, -0.08, -0.10]], [1, [0, 0, 0]]],
  } },
  win: { dur: 2400, expr: 'happy', raw: {
    lShoulder: beatT([0.62, -0.27, -1.98], 2, 0.14, 0.92),
    rShoulder: beatT([0.62, 0.27, 1.98], 2, 0.14, 0.92),
    lElbow: holdT([0.96, 0, 0.07], 0.2, 0.8), rElbow: holdT([0.96, 0, -0.07], 0.2, 0.8),
    spine: [[0, [0, 0, 0]], [0.2, [-0.10, 0, 0]], [0.4, [-0.04, 0, 0]], [0.6, [-0.10, 0, 0]], [0.8, [-0.04, 0, 0]], [1, [0, 0, 0]]],
    head: holdT([-0.12, 0.06, 0], 0.2, 0.8),
    hips: [[0, [0, 0, 0]], [0.12, [0, 0.02, 0]], [0.25, [0, 0, 0]], [0.38, [0, 0.02, 0]], [0.5, [0, 0, 0]], [0.62, [0, 0.02, 0]], [0.75, [0, 0, 0]], [0.88, [0, 0.02, 0]], [1, [0, 0, 0]]],
  } },
  // --------------------------------------------------- dealer / table actions
  deal: { dur: 950, expr: 'neutral', handR: 'relax', raw: {
    rShoulder: [[0, [0, 0, 0]], [0.20, [-0.40, 0.34, -0.04]], [0.42, [-0.50, 0.10, -0.03]], [0.62, [-0.50, -0.30, -0.03]], [0.82, [-0.26, -0.10, -0.02]], [1, [0, 0, 0]]],
    rElbow: [[0, [0, 0, 0]], [0.20, [0.30, 0, -0.14]], [0.42, [0.14, 0, -0.20]], [0.62, [0.18, 0, -0.20]], [1, [0, 0, 0]]],
    rWrist: [[0, [0, 0, 0]], [0.22, [-0.20, 0.22, -0.06]], [0.62, [-0.32, 0.50, -0.10]], [1, [0, 0, 0]]],
    spine: [[0, [0, 0, 0]], [0.28, [0.05, 0.06, 0]], [0.62, [0.10, -0.08, 0]], [1, [0, 0, 0]]],
    head: [[0, [0, 0, 0]], [0.28, [0.08, 0.05, 0]], [0.62, [0.12, -0.06, 0]], [1, [0, 0, 0]]],
    neck: holdT([0.10, 0, 0], 0.28, 0.82),
  } },
  collect: { dur: 1150, expr: 'neutral', sym: true, raw: {
    rShoulder: [[0, [0, 0, 0]], [0.22, [-0.04, 0.05, 0.12]], [0.44, [-0.06, 0.08, 0.16]], [0.74, [0.21, -0.03, 0.03]], [0.86, [0.21, -0.03, 0.03]], [1, [0, 0, 0]]],
    rElbow: [[0, [0, 0, 0]], [0.22, [0.10, 0, -0.04]], [0.44, [0.16, 0, -0.05]], [0.74, [-0.59, 0, -0.05]], [0.86, [-0.59, 0, -0.05]], [1, [0, 0, 0]]],
    rWrist: holdT([0.05, 0, -0.06], 0.3, 0.86),
    spine: [[0, [0, 0, 0]], [0.30, [0.10, 0, 0]], [0.62, [0.02, 0, 0]], [0.84, [-0.05, 0, 0]], [1, [0, 0, 0]]],
    head: [[0, [0, 0, 0]], [0.30, [0.10, 0, 0]], [0.80, [0.0, 0, 0]], [1, [0, 0, 0]]],
    neck: holdT([0.08, 0, 0], 0.3, 0.7),
  } },
  push: { dur: 1050, expr: 'neutral', sym: true, raw: {
    rShoulder: [[0, [0, 0, 0]], [0.26, [0.06, -0.16, -0.10]], [0.42, [0.06, -0.16, -0.10]], [0.66, [-0.55, -0.14, -0.36]], [0.84, [-0.55, -0.14, -0.36]], [1, [0, 0, 0]]],
    rElbow: [[0, [0, 0, 0]], [0.26, [-0.25, 0, -0.05]], [0.42, [-0.25, 0, -0.05]], [0.66, [0.75, 0, -0.04]], [0.84, [0.75, 0, -0.04]], [1, [0, 0, 0]]],
    rWrist: holdT([-0.05, -0.10, 0.05], 0.3, 0.8),
    spine: [[0, [0, 0, 0]], [0.26, [-0.05, 0, 0]], [0.56, [0.14, 0, 0]], [0.80, [0.10, 0, 0]], [1, [0, 0, 0]]],
    head: [[0, [0, 0, 0]], [0.26, [-0.03, 0, 0]], [0.56, [0.09, 0, 0]], [1, [0, 0, 0]]],
  } },
  peek: { dur: 1350, expr: 'think', sym: true, handR: 'relax', handL: 'relax', raw: {
    rShoulder: [[0, [0, 0, 0]], [0.28, [-0.24, 0.36, -0.20]], [0.58, [-0.32, 0.45, -0.28]], [0.80, [-0.32, 0.45, -0.28]], [1, [0, 0, 0]]],
    rElbow: [[0, [0, 0, 0]], [0.28, [-0.84, 0, -0.18]], [0.58, [-1.04, 0, -0.24]], [0.80, [-1.04, 0, -0.24]], [1, [0, 0, 0]]],
    rWrist: [[0, [0, 0, 0]], [0.28, [-0.36, 0.02, -0.52]], [0.58, [-0.44, 0.04, -0.64]], [0.80, [-0.44, 0.04, -0.64]], [1, [0, 0, 0]]],
    head: [[0, [0, 0, 0]], [0.30, [0.28, 0.12, 0.02]], [0.48, [0.24, 0.16, -0.08]], [0.66, [0.28, 0.12, 0.02]], [0.86, [0.06, 0, 0]], [1, [0, 0, 0]]],
    neck: holdT([0.15, 0, 0], 0.30, 0.80),
    spine: holdT([0.08, 0, 0], 0.30, 0.80),
  } },
  trick: { dur: 1550, expr: 'smile', handR: 'fist', raw: {
    rShoulder: holdT([0.08, 0.37, -0.05], 0.20, 0.84),
    rElbow: holdT([-1.06, 0, -0.09], 0.20, 0.84),
    rWrist: [[0, [0, 0, 0]], [0.20, [-0.52, 0.02, -0.67]], [0.36, [-0.68, -0.22, -0.42]], [0.52, [-0.52, 0.02, -0.67]], [0.68, [-0.68, -0.22, -0.42]], [0.84, [-0.54, 0.0, -0.60]], [1, [0, 0, 0]]],
    head: holdT([0.16, -0.10, 0.04], 0.22, 0.82),
    spine: holdT([0.04, 0, 0], 0.22, 0.82),
  } },
  // --------------------------------------------------------------- 16 emotes
  applaud: { dur: 2200, expr: 'happy', pattern: 'beat', beats: 4, sym: true, rS: [0.09, -0.27, -0.10], rE: [-0.45, 0, 0.01], rW: [-0.92, -0.09, -0.81],
    spine: [-0.05, 0, 0], head: [-0.06, 0, 0.04] },
  goodhand: { dur: 2000, expr: 'happy', handR: 'fist', pattern: 'beat', beats: 2, rS: [-0.09, 0.10, -0.03], rE: [-0.43, 0, -0.05], rW: [-0.54, 0.25, -0.74],
    head: [0.02, -0.12, 0.06] },
  goodcall: { dur: 2000, expr: 'smile', handR: 'fist', pattern: 'beat', beats: 2, rS: [-0.04, -0.01, -0.04], rE: [-0.41, 0, -0.04], rW: [-0.64, 0.26, -0.68],
    head: [0.02, 0.06, 0.05] },
  goodfold: { dur: 2000, expr: 'smile', pattern: 'beat', beats: 3, rS: [-0.07, 0.06, -0.03], rE: [-0.31, 0, 0.01], rW: [-0.60, 0.34, -0.77] },
  goodluck: { dur: 2000, expr: 'smile', pattern: 'beat', beats: 2, sym: true, rS: [0.13, -0.24, -0.10], rE: [-0.52, 0, -0.04], rW: [-0.79, 0.06, -0.80],
    spine: [0.06, 0, 0], head: [0.08, 0, 0] },
  badluck: { dur: 2100, expr: 'sad', pattern: 'beat', beats: 2, sym: true, rS: [0.06, 0.10, 0.19], rE: [-0.09, 0, 0.03], rW: [-0.06, 0.18, 0.10],
    spine: [0.08, 0, 0], raw: { head: [[0, [0, 0, 0]], [0.15, [0.10, 0.26, 0]], [0.35, [0.10, -0.26, 0]], [0.55, [0.10, 0.22, 0]], [0.75, [0.10, -0.18, 0]], [0.9, [0.08, 0, 0]], [1, [0, 0, 0]]] } },
  laugh: { dur: 2300, expr: 'laugh', pattern: 'beat', beats: 4, rS: [0.03, 0.01, -0.05], rE: [-0.34, 0, -0.18], rW: [-0.77, 0.24, -0.89],
    raw: {
      spine: [[0, [0, 0, 0]], [0.15, [-0.08, 0, 0]], [0.30, [0.08, 0, 0]], [0.45, [-0.08, 0, 0]], [0.60, [0.08, 0, 0]], [0.75, [-0.06, 0, 0]], [0.90, [0.04, 0, 0]], [1, [0, 0, 0]]],
      head: [[0, [0, 0, 0]], [0.2, [-0.14, 0, 0.05]], [0.5, [-0.08, 0, -0.05]], [0.8, [-0.14, 0, 0.05]], [1, [0, 0, 0]]],
      hips: [[0, [0, 0, 0]], [0.15, [0, 0.016, 0]], [0.3, [0, 0, 0]], [0.45, [0, 0.016, 0]], [0.6, [0, 0, 0]], [0.75, [0, 0.016, 0]], [0.9, [0, 0, 0]], [1, [0, 0, 0]]],
    } },
  cry: { dur: 2400, expr: 'cry', sym: true, rS: [-0.32, -0.17, -0.22], rE: [-1.22, 0, -0.05], rW: [-0.45, -0.04, -0.46],
    raw: {
      spine: [[0, [0, 0, 0]], [0.2, [0.14, 0, 0]], [0.35, [0.18, 0, 0]], [0.5, [0.14, 0, 0]], [0.65, [0.18, 0, 0]], [0.8, [0.14, 0, 0]], [1, [0, 0, 0]]],
      head: [[0, [0, 0, 0]], [0.2, [0.12, 0, 0.08]], [0.85, [0.12, 0, 0.08]], [1, [0, 0, 0]]],
    } },
  cool: { dur: 2200, expr: 'cool', rS: [-0.21, -0.11, -0.05], rE: [-0.35, 0, 0.04], rW: [0.13, -0.29, 0.35],
    spine: [-0.08, 0, 0], head: [0.04, 0.12, -0.08] },
  tilt: { dur: 2200, expr: 'grit', pattern: 'beat', beats: 4, sym: true, rS: [-0.09, -0.06, -0.09], rE: [-0.41, 0, 0.02], rW: [-0.79, 0.15, -0.80],
    spine: [0.10, 0, 0], raw: { head: [[0, [0, 0, 0]], [0.2, [0.08, 0.18, 0.06]], [0.4, [0.08, -0.18, 0.06]], [0.6, [0.08, 0.14, 0.06]], [0.8, [0.06, 0, 0.05]], [1, [0, 0, 0]]] } },
  zzz: { dur: 2600, expr: 'sleepy', raw: {
    spine: [[0, [0, 0, 0]], [0.25, [0.10, 0, 0]], [0.85, [0.10, 0, 0]], [1, [0, 0, 0]]],
    head: [[0, [0, 0, 0]], [0.3, [0.26, 0.20, 0.16]], [0.55, [0.14, 0.10, -0.08]], [0.8, [0.28, 0.20, 0.16]], [1, [0, 0, 0]]],
    neck: [[0, [0, 0, 0]], [0.3, [0.12, 0, 0]], [0.85, [0.12, 0, 0]], [1, [0, 0, 0]]],
  } },
  thanks: { dur: 1900, expr: 'smile', sym: true, rS: [0.17, -0.25, -0.09], rE: [-0.57, 0, 0.14], rW: [-0.94, 0.03, -0.74],
    spine: [0.24, 0, 0], head: [0.12, 0, 0] },
  oops: { dur: 1900, expr: 'surprised', rS: [-0.18, -0.23, -0.17], rE: [-1.27, 0, -0.03], rW: [-0.48, -0.08, -0.48],
    spine: [-0.06, 0, 0], head: [-0.04, 0.10, -0.06] },
  grr: { dur: 2200, expr: 'grit', pattern: 'beat', beats: 4, sym: true, rS: [-0.02, -0.05, -0.06], rE: [-0.38, 0, -0.03], rW: [-0.80, 0.03, -0.73],
    spine: [0.10, 0, 0], head: [0.08, 0, 0.04] },
  party: { dur: 2400, expr: 'happy', raw: {
    lShoulder: beatT([0.62, -0.27, -1.86], 2, 0.14, 0.92),
    rShoulder: beatT([0.62, 0.27, 1.86], 2, 0.14, 0.92),
    lElbow: holdT([0.90, 0, 0.07], 0.15, 0.85), rElbow: holdT([0.90, 0, -0.07], 0.15, 0.85),
    spine: [[0, [0, 0, 0]], [0.2, [-0.10, 0, 0]], [0.5, [-0.04, 0, 0.06]], [0.8, [-0.10, 0, -0.06]], [1, [0, 0, 0]]],
    head: [[0, [0, 0, 0]], [0.2, [-0.12, 0.12, 0]], [0.5, [-0.06, -0.12, 0]], [0.8, [-0.12, 0.10, 0]], [1, [0, 0, 0]]],
    hips: [[0, [0, 0, 0]], [0.15, [0, 0.02, 0]], [0.3, [0, 0, 0]], [0.45, [0, 0.02, 0]], [0.6, [0, 0, 0]], [0.75, [0, 0.02, 0]], [0.9, [0, 0, 0]], [1, [0, 0, 0]]],
  } },
  shipit: { dur: 2100, expr: 'happy', pattern: 'beat', beats: 3, rS: [-0.19, 0.12, -0.04], rE: [-0.33, 0, -0.02], rW: [-0.66, 0.25, -0.73],
    spine: [0.06, 0, 0], head: [-0.06, 0.10, 0] },
};
const ACTIONS = {};
for (const [name, d] of Object.entries(PEAKS)) {
  const a = { dur: d.dur, expr: d.expr };
  if (d.handR) a.handR = d.handR;
  if (d.handL) a.handL = d.handL;
  const mk = d.pattern === 'beat' ? (v) => beatT(v, d.beats || 3) : (v) => holdT(v, d.t0 ?? 0.24, d.t1 ?? 0.76);
  if (d.rS) { a.rShoulder = mk(d.rS); if (d.sym) a.lShoulder = mk(mm(d.rS)); }
  if (d.rE) { a.rElbow = mk(d.rE); if (d.sym) a.lElbow = mk(mm(d.rE)); }
  if (d.rW) { a.rWrist = mk(d.rW); if (d.sym) a.lWrist = mk(mm(d.rW)); }
  for (const j of ['spine', 'neck', 'head']) if (d[j]) a[j] = mk(d[j]);
  if (d.hips) a.hips = holdT(d.hips, 0.2, 0.8);
  if (d.raw) for (const [k, v] of Object.entries(d.raw)) a[k] = v;
  ACTIONS[name] = a;
}

function sampleTrack(track, p) {
  if (p <= track[0][0]) return track[0][1];
  for (let i = 0; i < track.length - 1; i++) {
    const t0 = track[i][0], a = track[i][1], t1 = track[i + 1][0], b = track[i + 1][1];
    if (p >= t0 && p <= t1) {
      let k = (p - t0) / Math.max(1e-6, t1 - t0);
      k = k * k * (3 - 2 * k);
      return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
    }
  }
  return track[track.length - 1][1];
}



