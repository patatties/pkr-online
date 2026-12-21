// PKR world — env build kit: material store (PBR maps), merged-geometry builder and
// higher-tessellation primitives (bevelled boxes, lathes, ellipse bands, tubes).
import * as THREE from '../../../vendor/three/three.module.js';
import { mergeGeometries } from '../../../vendor/three/addons/utils/BufferGeometryUtils.js';
import { leatherTexture } from '../textures.js';
import {
  envTex, envNormalTex, woodGrainCanvas, marbleCanvas, plasterCanvas, damaskCanvas, carpetCanvas, rugCanvas, artCanvas,
} from './tex.js';

export const TAU = Math.PI * 2;

// ------------------------------------------------------------ material store --
export class MatStore {
  constructor() { this.m = new Map(); }
  _mk(key, opts) {
    if (this.m.has(key)) return this.m.get(key);
    const p = { color: opts.color ?? '#ffffff', roughness: opts.rough ?? 0.75, metalness: opts.metal ?? 0 };
    if (opts.map) p.map = envTex(opts.mapKey, opts.map, { repeat: opts.repeat || [1, 1], aniso: opts.aniso ?? 8 });
    if (opts.normal) {
      const nfn = opts.normalFn || opts.map, nkey = opts.normalKey || opts.mapKey;
      p.normalMap = envNormalTex(nkey, nfn, { strength: opts.normal, repeat: opts.repeat || [1, 1], max: opts.nmax || 512 });
      const ns = opts.nScale ?? 0.5; p.normalScale = new THREE.Vector2(ns, ns);
    }
    if (opts.emissive) { p.emissive = opts.emissive; p.emissiveIntensity = opts.emissiveIntensity ?? 1; }
    if (opts.emissiveMap) p.emissiveMap = opts.emissiveMap;
    if (opts.side !== undefined) p.side = opts.side;
    if (opts.transparent) { p.transparent = true; p.opacity = opts.opacity ?? 0.5; p.depthWrite = opts.depthWrite ?? false; }
    if (opts.flatShading) p.flatShading = true;
    if (opts.envMapIntensity !== undefined) p.envMapIntensity = opts.envMapIntensity;
    if (opts.toneMapped === false) p.toneMapped = false;
    const mat = new THREE.MeshStandardMaterial(p);
    mat.name = key;
    this.m.set(key, mat); return mat;
  }
  // timber with a shared neutral grain map tinted by colour
  wood(key, color, { seed = 5, repeat = [1.5, 1.5], rough = 0.5, normal = 1.4, nScale = 0.5, metal = 0.02, aniso = 8 } = {}) {
    const map = () => woodGrainCanvas(seed, 512, 1);
    return this._mk(key, { color, rough, metal, map, mapKey: `woodgrain|${seed}|512|1`, repeat, normal, nScale, aniso });
  }
  leather(key, color, { seed = 5, repeat = [2, 2], rough = 0.55, normal = 2.4, nScale = 0.55 } = {}) {
    const map = () => leatherTexture(color, seed);
    const nfn = () => leatherTexture('#8a8078', seed);
    return this._mk(key, { color: '#ffffff', rough, metal: 0.04, map, mapKey: `leather|${color}|${seed}`, repeat, normal, nScale, normalFn: nfn, normalKey: `leathern|${seed}` });
  }
  art(kind, glow = 0.16, w = 384, h = 480) {
    const key = `artmat|${kind}|${glow}|${w}|${h}`;
    if (this.m.has(key)) return this.m.get(key);
    const tex = envTex(`artenv|${kind}|${w}|${h}`, () => artCanvas(kind, w, h), { repeat: [1, 1], aniso: 8 });
    const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.84, metalness: 0, emissive: '#ffffff', emissiveMap: tex, emissiveIntensity: glow });
    mat.name = key; this.m.set(key, mat); return mat;
  }
  // flat colour leather without a texture map (cushions, small parts; cheaper, tinted)
  plain(key, color, { rough = 0.6, metal = 0, normal = 0, nScale = 0.4, repeat = [3, 3], seed = 11, transparent, opacity, emissive, emissiveIntensity, side, depthWrite } = {}) {
    if (normal) {
      const map = () => leatherTexture('#c9c2b8', seed);
      const p = { color, rough, metal, map, mapKey: `leather|#c9c2b8|${seed}`, repeat, normal, nScale, normalFn: () => leatherTexture('#8a8078', seed), normalKey: `leathern|${seed}` };
      return this._mk(key, { ...p, transparent, opacity, emissive, emissiveIntensity, side, depthWrite });
    }
    return this._mk(key, { color, rough, metal, transparent, opacity, emissive, emissiveIntensity, side, depthWrite });
  }
  plaster(key, color, { repeat = [2, 2], rough = 0.92, normal = 0.5, nScale = 0.25 } = {}) {
    return this._mk(key, { color, rough, metal: 0, map: plasterCanvas, mapKey: 'plaster', repeat, normal, nScale });
  }
  marble(key, color, { seed = 9, repeat = [1, 1], rough = 0.26, normal = 1.2, nScale = 0.35, metal = 0.12 } = {}) {
    const map = () => marbleCanvas(seed, 512);
    return this._mk(key, { color, rough, metal, map, mapKey: `marble|${seed}|512`, repeat, normal, nScale });
  }
  damask(key, color, { kind = 'lounge', repeat = [4, 2], rough = 0.88, normal = 1.2, nScale = 0.45 } = {}) {
    const map = () => damaskCanvas(kind, 512);
    return this._mk(key, { color, rough, metal: 0, map, mapKey: `damask|${kind}`, repeat, normal, nScale });
  }
  metal(key, color, { rough = 0.28, metal = 1, emissive, emissiveIntensity } = {}) {
    return this._mk(key, { color, rough, metal, emissive, emissiveIntensity });
  }
  paint(key, color, { rough = 0.5, metal = 0.02, emissive, emissiveIntensity, transparent, opacity, side, depthWrite } = {}) {
    return this._mk(key, { color, rough, metal, emissive, emissiveIntensity, transparent, opacity, side, depthWrite });
  }
  glass(key, color = '#cfe6ec', opacity = 0.28, { rough = 0.06, depthWrite = false, side, emissive, emissiveIntensity } = {}) {
    return this._mk(key, { color, rough, metal: 0.05, transparent: true, opacity, depthWrite, side, emissive, emissiveIntensity });
  }
  tex(key, o) { return this._mk(key, o); }
}

// ------------------------------------------------------------- geo utilities --
export function roundedRect(w, h, r) {
  r = Math.max(0.0005, Math.min(r, w / 2 - 0.0005, h / 2 - 0.0005));
  const s = new THREE.Shape();
  const x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y); s.absarc(x + w - r, y + r, r, -Math.PI / 2, 0, false);
  s.lineTo(x + w, y + h - r); s.absarc(x + w - r, y + h - r, r, 0, Math.PI / 2, false);
  s.lineTo(x + r, y + h); s.absarc(x + r, y + h - r, r, Math.PI / 2, Math.PI, false);
  s.lineTo(x, y + r); s.absarc(x + r, y + r, r, Math.PI, Math.PI * 1.5, false);
  s.closePath();
  return s;
}
export function ellipseShape(a, b) { const s = new THREE.Shape(); s.absellipse(0, 0, a, b, 0, TAU, false, 0); return s; }
export function ellipseHole(a, b) { const p = new THREE.Path(); p.absellipse(0, 0, a, b, 0, TAU, true, 0); return p; }

// rounded-corner box centred on the origin (outer size w*h*d), bevel b, corner radius r
export function bevelBox(w, h, d, r = 0.02, b = 0.012, curve = 2, bevelSeg = 2) {
  b = Math.max(0, Math.min(b, w / 2 - 0.002, h / 2 - 0.002, d / 2 - 0.002));
  const ww = w - 2 * b, hh = h - 2 * b, dd = Math.max(0.002, d - 2 * b);
  const rIn = Math.max(0.001, Math.min(r - b, ww / 2 - 0.001, hh / 2 - 0.001));
  const s = roundedRect(ww, hh, rIn);
  return bevelExtrude(s, dd, b, bevelSeg, curve);
}
export function bevelExtrude(shape, depth, b = 0.01, bevelSeg = 2, curve = 6) {
  const g = new THREE.ExtrudeGeometry(shape, {
    depth, steps: 1, curveSegments: curve,
    bevelEnabled: b > 0.0004, bevelThickness: b, bevelSize: b, bevelSegments: bevelSeg,
  });
  g.translate(0, 0, -depth / 2);
  return g;
}
export function lathe(points, seg = 24) {
  const v = points.map((p) => (p.isVector2 ? p : new THREE.Vector2(p[0], p[1])));
  return new THREE.LatheGeometry(v, seg);
}
export function ellipsePoints(a, b, y = 0, n = 96, t0 = 0, t1 = TAU) {
  const pts = [];
  for (let i = 0; i < n; i++) { const t = t0 + (t1 - t0) * (i / n); pts.push(new THREE.Vector3(a * Math.sin(t), y, b * Math.cos(t))); }
  return pts;
}
export function tube(points, radius, radial = 8, { closed = false, tubular = null } = {}) {
  const curve = new THREE.CatmullRomCurve3(points, closed, 'centripetal');
  return new THREE.TubeGeometry(curve, tubular ?? Math.max(24, points.length * 2), radius, radial, closed);
}
export function ellipseTube(a, b, y, radius, n = 72, radial = 8) {
  return tube(ellipsePoints(a, b, y, n), radius, radial, { closed: true, tubular: n * 2 });
}
// ellipse ring solid (extruded band with hole), sitting with base at y=0
export function ellipseBand(a, b, ia, ib, depth, bevel = 0.012, bevelSeg = 2, curve = 80) {
  const s = ellipseShape(a, b); s.holes.push(ellipseHole(ia, ib));
  const g = new THREE.ExtrudeGeometry(s, { depth, steps: 1, curveSegments: curve, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel, bevelSegments: bevelSeg });
  g.rotateX(-Math.PI / 2);
  return g;
}
// drop upward-facing triangles (ceilings/beams must be invisible from cameras above the ceiling)
export function stripUpFaces(geo, thresh = 0.5) {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  const pos = g.attributes.position, nor = g.attributes.normal, uv = g.attributes.uv;
  const P = [], N = [], U = [];
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i += 3) {
    const ax = pos.getX(i), ay = pos.getY(i), az = pos.getZ(i);
    const bx = pos.getX(i + 1), by = pos.getY(i + 1), bz = pos.getZ(i + 1);
    const cx = pos.getX(i + 2), cy = pos.getY(i + 2), cz = pos.getZ(i + 2);
    const ux = bx - ax, uy = by - ay, uz = bz - az, vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    if (ny / l > thresh) continue;
    for (let k = 0; k < 3; k++) {
      const j = i + k;
      P.push(pos.getX(j), pos.getY(j), pos.getZ(j));
      if (nor) N.push(nor.getX(j), nor.getY(j), nor.getZ(j));
      if (uv) U.push(uv.getX(j), uv.getY(j));
    }
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  if (nor) out.setAttribute('normal', new THREE.Float32BufferAttribute(N, 3));
  if (uv) out.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
  if (!nor) out.computeVertexNormals();
  g.dispose();
  return out;
}
// drop downward-facing triangles (keep only faces seen from above, e.g. rug fringe strips lying flat)
export function stripDownFaces(geo, thresh = 0.5) { return stripUpFaces(geo, -thresh); }

// --------------------------------------------------------- merged builder ----
const _m4 = new THREE.Matrix4(), _q = new THREE.Quaternion(), _eu = new THREE.Euler(), _v = new THREE.Vector3(), _s = new THREE.Vector3();

export class Builder {
  constructor() { this.buckets = new Map(); this.count = 0; }
  _bucket(mat, cast, recv) {
    let bk = this.buckets.get(mat.uuid);
    if (!bk) { bk = { mat, geos: [], cast: false, recv: false }; this.buckets.set(mat.uuid, bk); }
    bk.cast = bk.cast || cast; bk.recv = bk.recv || recv;
    return bk;
  }
  /** add geometry (cloned + transformed) into the merge bucket of `mat` */
  add(geo, mat, o = {}) {
    let g = geo.index ? geo.toNonIndexed() : geo.clone();
    const sx = o.sx ?? o.s ?? 1, sy = o.sy ?? o.s ?? 1, sz = o.sz ?? o.s ?? 1;
    if (o.rx || o.ry || o.rz || o.x || o.y || o.z || sx !== 1 || sy !== 1 || sz !== 1) {
      _eu.set(o.rx || 0, o.ry || 0, o.rz || 0, 'XYZ'); _q.setFromEuler(_eu);
      _v.set(o.x || 0, o.y || 0, o.z || 0); _s.set(sx, sy, sz);
      _m4.compose(_v, _q, _s); g.applyMatrix4(_m4);
    }
    // keep only the attributes the merger needs (position, normal, uv)
    for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k);
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((g.attributes.position.count) * 2), 2));
    this._bucket(mat, o.cast !== false, o.recv !== false).geos.push(g);
    this.count++;
    return g;
  }
  /** convenience: add a box primitive */
  box(mat, w, h, d, x, y, z, o = {}) { return this.add(new THREE.BoxGeometry(w, h, d), mat, { x, y, z, ...o }); }
  /** finalize: merge all buckets per material into single meshes under `parent` */
  finalize(parent, { cast = true, recv = true } = {}) {
    const meshes = [];
    for (const bk of this.buckets.values()) {
      if (!bk.geos.length) continue;
      let merged;
      try { merged = mergeGeometries(bk.geos, false); } catch (e) { merged = null; }
      if (!merged) { // fallback: add separately (should not happen — attributes are normalised)
        for (const g of bk.geos) { const m = new THREE.Mesh(g, bk.mat); m.castShadow = cast && bk.cast; m.receiveShadow = recv && bk.recv; parent.add(m); meshes.push(m); }
        continue;
      }
      merged.computeBoundingSphere(); merged.computeBoundingBox();
      const mesh = new THREE.Mesh(merged, bk.mat);
      mesh.castShadow = cast && bk.cast; mesh.receiveShadow = recv && bk.recv;
      mesh.name = 'env:' + (bk.mat.name || 'mat');
      parent.add(mesh); meshes.push(mesh);
      for (const g of bk.geos) g.dispose();
    }
    this.buckets.clear();
    return meshes;
  }
}

// Build an InstancedMesh from a list of transforms [{x,y,z,rx,ry,rz,sx,sy,sz}] or matrices
export function instanced(parent, geo, mat, list, { cast = false, recv = false, name = '' } = {}) {
  const inst = new THREE.InstancedMesh(geo, mat, list.length);
  for (let i = 0; i < list.length; i++) {
    const o = list[i];
    if (o && o.isMatrix4) { inst.setMatrixAt(i, o); continue; }
    _eu.set(o.rx || 0, o.ry || 0, o.rz || 0, 'XYZ'); _q.setFromEuler(_eu);
    _v.set(o.x || 0, o.y || 0, o.z || 0); _s.set(o.sx ?? o.s ?? 1, o.sy ?? o.s ?? 1, o.sz ?? o.s ?? 1);
    _m4.compose(_v, _q, _s); inst.setMatrixAt(i, _m4);
  }
  inst.instanceMatrix.needsUpdate = true;
  inst.castShadow = cast; inst.receiveShadow = recv; inst.name = name;
  inst.frustumCulled = true;
  parent.add(inst);
  return inst;
}

// convenience for callers that need a raw matrix list (kept here so other env modules stay compact)
export function xf(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, s = 1, sy = null, sz = null) {
  _eu.set(rx, ry, rz, 'XYZ'); _q.setFromEuler(_eu);
  _v.set(x, y, z); _s.set(s, sy ?? s, sz ?? s);
  return new THREE.Matrix4().compose(_v, _q, _s);
}

export { carpetCanvas, rugCanvas };
