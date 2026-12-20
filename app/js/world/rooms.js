// PKR world — enclosed 3D poker rooms (apartment / lounge / casino) + wardrobe room.
// Fidelity pass: normal-mapped PBR-ish surfaces, richer props, contact shadows, warm accent lights.
import * as THREE from '../../vendor/three/three.module.js';
import {
  makeTex, mkCanvas, woodFloorTexture, rugTexture, wallTexture, panelTexture, pictureTexture,
  bookRowTexture, windowTexture, drawClubEmblem, drawPokerWord, rr, shade, leatherTexture,
  normalFromCanvas, contactShadowTexture,
} from './textures.js';

const ROOM_W = 11.2, ROOM_D = 10.4, ROOM_H = 3.45;

const geoCache = new Map();
function cg(key, fn) { let g = geoCache.get(key); if (!g) { g = fn(); geoCache.set(key, g); } return g; }

// normal maps are expensive to compute: cache per room-build key + repeat
const nmCache = new Map();
function normalTex(key, srcCanvas, strength, repeat) {
  const k = `${key}|${repeat[0]}|${repeat[1]}`;
  let t = nmCache.get(k);
  if (!t) {
    t = new THREE.CanvasTexture(normalFromCanvas(srcCanvas, strength));
    t.colorSpace = THREE.NoColorSpace; t.anisotropy = 4;
    t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat[0], repeat[1]);
    nmCache.set(k, t);
  }
  return t;
}

function std(color, rough = 0.8, metal = 0, extra) {
  return new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, ...(extra || {}) });
}
function box(parent, mat, w, h, d, x, y, z, rx = 0, ry = 0, rz = 0, cast = true, recv = true) {
  const m = new THREE.Mesh(cg(`b|${w}|${h}|${d}`, () => new THREE.BoxGeometry(w, h, d)), mat);
  m.position.set(x, y, z); m.rotation.set(rx, ry, rz);
  m.castShadow = cast; m.receiveShadow = recv;
  parent.add(m); return m;
}
function cyl(parent, mat, rt, rb, h, x, y, z, seg = 20, rx = 0, ry = 0, rz = 0, cast = true) {
  const m = new THREE.Mesh(cg(`c|${rt}|${rb}|${h}|${seg}`, () => new THREE.CylinderGeometry(rt, rb, h, seg)), mat);
  m.position.set(x, y, z); m.rotation.set(rx, ry, rz);
  m.castShadow = cast; m.receiveShadow = true;
  parent.add(m); return m;
}
function sph(parent, mat, r, x, y, z, sx = 1, sy = 1, sz = 1, cast = true) {
  const m = new THREE.Mesh(cg(`s|${r}`, () => new THREE.SphereGeometry(r, 18, 14)), mat);
  m.position.set(x, y, z); m.scale.set(sx, sy, sz);
  m.castShadow = cast; m.receiveShadow = true;
  parent.add(m); return m;
}
function plane(parent, mat, w, h, x, y, z, rx = 0, ry = 0, rz = 0, recv = true) {
  const m = new THREE.Mesh(cg(`p|${w}|${h}`, () => new THREE.PlaneGeometry(w, h)), mat);
  m.position.set(x, y, z); m.rotation.set(rx, ry, rz);
  m.receiveShadow = recv;
  parent.add(m); return m;
}
function torus(parent, mat, R, t, x, y, z, rx = 0, ry = 0, rz = 0, cast = true) {
  const m = new THREE.Mesh(cg(`t|${R}|${t}`, () => new THREE.TorusGeometry(R, t, 10, 36)), mat);
  m.position.set(x, y, z); m.rotation.set(rx, ry, rz); m.castShadow = cast; m.receiveShadow = true;
  parent.add(m); return m;
}

// ------------------------------------------------------------- shared bits --
const BLOB_TEX = contactShadowTexture();
function blobMat(opacity = 0.62) {
  return new THREE.MeshBasicMaterial({ map: makeTex(BLOB_TEX), transparent: true, opacity, depthWrite: false, color: '#000000' });
}
function addBlob(root, mat, w, d, x, z, y = 0.016) {
  const m = new THREE.Mesh(cg('blob', () => new THREE.PlaneGeometry(1, 1)), mat);
  m.rotation.x = -Math.PI / 2; m.scale.set(w, d, 1); m.position.set(x, y, z); m.renderOrder = 1;
  root.add(m); return m;
}
function addRug(root, canvas, w, d, y = 0.012, repeat = [1, 1], nm = 0) {
  const tex = makeTex(canvas, { repeat });
  const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.95 });
  if (nm) { mat.normalMap = normalTex('rug' + canvas.width + w + nm, canvas, nm, repeat); mat.normalScale = new THREE.Vector2(0.55, 0.55); }
  const rug = new THREE.Mesh(cg('rug', () => new THREE.PlaneGeometry(1, 1)), mat);
  rug.rotation.x = -Math.PI / 2; rug.scale.set(w, d, 1); rug.position.y = y; rug.receiveShadow = true;
  root.add(rug); return rug;
}

function buildShell(root, mats, o = {}) {
  const W = ROOM_W, D = ROOM_D, H = ROOM_H;
  const rep = o.floorRepeat || [5.5, 5.2];
  const floorCanvas = o.floorCanvas;
  const ftex = makeTex(floorCanvas, { repeat: rep });
  const floorMat = new THREE.MeshStandardMaterial({ map: ftex, roughness: o.floorRough ?? 0.6, metalness: 0.02 });
  if (o.floorNormal) { floorMat.normalMap = normalTex(o.nmKey || 'floor', floorCanvas, o.floorNormal, rep); floorMat.normalScale = new THREE.Vector2(o.nmScale || 0.8, o.nmScale || 0.8); }
  const floor = new THREE.Mesh(cg('floor', () => new THREE.PlaneGeometry(W, D)), floorMat);
  floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; root.add(floor);
  // ceiling
  const ceilMat = std(o.ceilColor || '#e6dcc8', 0.95);
  const ceil = new THREE.Mesh(cg('ceil', () => new THREE.PlaneGeometry(W, D)), ceilMat);
  ceil.rotation.x = Math.PI / 2; ceil.position.y = H; root.add(ceil);
  // walls
  const wrep = o.wallRepeat || [4, 1.6];
  const wtex = makeTex(o.wallCanvas, { repeat: wrep });
  mats.wall = new THREE.MeshStandardMaterial({ map: wtex, roughness: 0.9 });
  mats.wall.normalMap = normalTex('wall' + (o.wallKey || ''), o.wallCanvas, o.wallNormal ?? 1.4, wrep);
  mats.wall.normalScale = new THREE.Vector2(0.5, 0.5);
  const T = 0.2;
  box(root, mats.wall, W, H, T, 0, H / 2, -D / 2 - T / 2, 0, 0, 0, false);
  box(root, mats.wall, W, H, T, 0, H / 2, D / 2 + T / 2, 0, 0, 0, false);
  box(root, mats.wall, T, H, D, -W / 2 - T / 2, H / 2, 0, 0, 0, 0, false);
  box(root, mats.wall, T, H, D, W / 2 + T / 2, H / 2, 0, 0, 0, 0, false);
  return { W, D, H };
}

function addBaseboards(root, mat, height = 0.14, thick = 0.04, skipFront = true) {
  const W = ROOM_W, D = ROOM_D;
  box(root, mat, W, height, thick, 0, height / 2, -D / 2 + thick / 2, 0, 0, 0, false);
  box(root, mat, thick, height, D, -W / 2 + thick / 2, height / 2, 0, 0, 0, 0, false);
  box(root, mat, thick, height, D, W / 2 - thick / 2, height / 2, 0, 0, 0, 0, false);
  if (!skipFront) box(root, mat, W, height, thick, 0, height / 2, D / 2 - thick / 2, 0, 0, 0, false);
}
function addCrown(root, mat, y = ROOM_H - 0.14, size = 0.12) {
  const W = ROOM_W, D = ROOM_D;
  box(root, mat, W, size, size, 0, y, -D / 2 + size / 2, 0, 0, 0, false);
  box(root, mat, size, size, D, -W / 2 + size / 2, y, 0, 0, 0, 0, false);
  box(root, mat, size, size, D, W / 2 - size / 2, y, 0, 0, 0, 0, false);
  box(root, mat, W, size, size, 0, y, D / 2 - size / 2, 0, 0, 0, false);
}

// framed picture with mat board, gold lip & soft glass sheen
function picture(root, kind, w, h, x, y, z, ry, frameMat, matMat = '#efe9dc', glow = 0) {
  const g = new THREE.Group();
  g.position.set(x, y, z); g.rotation.y = ry;
  root.add(g);
  box(g, frameMat, w + 0.16, h + 0.16, 0.06, 0, 0, 0);
  box(g, std('#c9a24a', 0.35, 0.8), w + 0.05, h + 0.05, 0.062, 0, 0, 0.002, 0, 0, 0, false);
  box(g, std(matMat, 0.9), w + 0.0, h + 0.0, 0.022, 0, 0, 0.04, 0, 0, 0, false);
  const tex = makeTex(pictureTexture(kind));
  const artMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.82, emissive: '#ffffff', emissiveMap: tex, emissiveIntensity: glow });
  const art = new THREE.Mesh(cg(`p|${w}|${h}`, () => new THREE.PlaneGeometry(w, h)), artMat);
  art.position.z = 0.054; g.add(art);
  return g;
}

// leafy potted plant: rosette of long leaves on stems
function addPlant(parent, x, z, s, leafA, leafB, potMat, blob, out) {
  const p = new THREE.Group(); p.position.set(x, 0, z); parent.add(p);
  cyl(p, potMat, 0.24 * s, 0.19 * s, 0.46 * s, 0, 0.23 * s, 0, 18);
  torus(p, potMat, 0.235 * s, 0.025 * s, 0, 0.455 * s, 0, Math.PI / 2);
  cyl(p, std('#33241a', 0.95), 0.21 * s, 0.21 * s, 0.03 * s, 0, 0.46 * s, 0, 18);
  const stemMat = std('#3a5a34', 0.8);
  for (let i = 0; i < 13; i++) {
    const a = (i / 13) * Math.PI * 2 + (i % 2) * 0.3, tilt = 0.5 + (i % 3) * 0.22, len = (0.42 + (i % 4) * 0.1) * s;
    const sx = Math.cos(a), sz = Math.sin(a);
    const stem = cyl(p, stemMat, 0.012 * s, 0.014 * s, len, sx * len * 0.18, (0.48 + len * 0.36) * s, sz * len * 0.18, 6, sz * tilt, 0, -sx * tilt);
    const lf = sph(p, i % 2 ? leafA : leafB, 0.3 * s, sx * len * 0.42, (0.5 + len * 0.72) * s, sz * len * 0.42, 0.3, 1.35, 0.07);
    lf.rotation.set(sz * 0.85, -a + Math.PI / 2, 0.35);
  }
  addBlob(parent, blob, 1.5 * s, 1.5 * s, x, z, 0.017);
  return p;
}

// ================================================================== apartment
function buildApartment(opts) {
  const root = new THREE.Group(); root.name = 'room-apartment';
  const mats = {};
  const blob = blobMat(0.6);
  const floorCanvas = woodFloorTexture('#a46f3f', '#7a4d29', 8, 3);
  const { W, D, H } = buildShell(root, mats, {
    floorCanvas, floorRepeat: [7.5, 7.0], floorRough: 0.42, floorNormal: 2.6, nmKey: 'aptwood', nmScale: 0.8,
    wallCanvas: wallTexture('apartment'), wallRepeat: [4, 1.5], wallNormal: 1.2, wallKey: 'apt', ceilColor: '#eadfcb',
  });
  const trim = std('#f1e7d3', 0.62);
  addBaseboards(root, trim, 0.16, 0.05); addCrown(root, trim, H - 0.12, 0.15);
  // chair rail + wainscot on the back wall
  box(root, trim, W, 0.07, 0.06, 0, 1.02, -D / 2 + 0.06, 0, 0, 0, false);
  addRug(root, rugTexture('apartment'), 7.2, 5.2, 0.012, [1, 1], 1.6);
  addBlob(root, blobMat(0.55), 6.6, 4.4, 0, 0.05, 0.017);

  const wood = std('#6b4527', 0.6); const woodD = std('#4a2e18', 0.64); const woodL = std('#8d5f36', 0.56);
  const leather = std('#4b3325', 0.5); const leatherL = std('#6b4c37', 0.55); const cream = std('#e9dfca', 0.9);
  const brass = std('#c9a24a', 0.3, 0.85);

  // ---------- back wall: window with blinds + curtains, console, art
  const winTex = makeTex(windowTexture('night'));
  const winMat = new THREE.MeshStandardMaterial({ map: winTex, roughness: 0.8, emissive: '#ffcf8a', emissiveMap: winTex, emissiveIntensity: 0.7 });
  plane(root, winMat, 2.3, 1.55, -1.9, 1.98, -D / 2 + 0.06);
  box(root, wood, 2.62, 0.11, 0.16, -1.9, 2.82, -D / 2 + 0.09);
  box(root, wood, 2.72, 0.1, 0.22, -1.9, 1.16, -D / 2 + 0.12);
  box(root, wood, 0.11, 1.72, 0.16, -3.19, 1.98, -D / 2 + 0.09);
  box(root, wood, 0.11, 1.72, 0.16, -0.61, 1.98, -D / 2 + 0.09);
  box(root, wood, 0.06, 1.55, 0.08, -1.9, 1.98, -D / 2 + 0.1);
  box(root, wood, 2.3, 0.05, 0.06, -1.9, 2.38, -D / 2 + 0.1);
  // curtains (full folds) + rod + finials
  const curtainMat = std('#a64f38', 0.95); const curtainD = std('#7f3a29', 0.95);
  for (const sx of [-3.42, -0.38]) {
    const dir = sx > -2 ? -1 : 1;
    for (let i = 0; i < 6; i++) {
      cyl(root, i % 2 ? curtainMat : curtainD, 0.085, 0.115, 2.62, sx + dir * (i - 2.5) * 0.095, 1.95, -D / 2 + 0.19, 10);
    }
    box(root, std('#c9a24a', 0.6, 0.4), 0.72, 0.1, 0.26, sx, 0.7, -D / 2 + 0.2); // tie-back
  }
  cyl(root, woodD, 0.028, 0.028, 4.3, -1.9, 3.22, -D / 2 + 0.19, 10, 0, 0, Math.PI / 2);
  sph(root, brass, 0.055, -4.07, 3.22, -D / 2 + 0.19); sph(root, brass, 0.055, 0.27, 3.22, -D / 2 + 0.19);
  // window sill plants
  cyl(root, std('#b8613d', 0.8), 0.09, 0.075, 0.16, -2.7, 1.29, -D / 2 + 0.14, 14);
  for (let i = 0; i < 6; i++) { const a = i / 6 * Math.PI * 2; sph(root, std('#3f8a52', 0.7), 0.09, -2.7 + Math.cos(a) * 0.07, 1.44 + (i % 2) * 0.05, -D / 2 + 0.14 + Math.sin(a) * 0.05, 0.5, 1.2, 0.3).rotation.z = Math.cos(a) * 0.7; }
  // console sideboard under the window
  box(root, wood, 2.5, 0.72, 0.5, -1.9, 0.42, -D / 2 + 0.36);
  box(root, woodL, 2.62, 0.06, 0.6, -1.9, 0.81, -D / 2 + 0.36);
  for (const dx of [-0.8, 0, 0.8]) {
    box(root, woodD, 0.72, 0.5, 0.03, -1.9 + dx, 0.42, -D / 2 + 0.62);
    box(root, wood, 0.64, 0.42, 0.02, -1.9 + dx, 0.42, -D / 2 + 0.635, 0, 0, 0, false);
    cyl(root, brass, 0.022, 0.022, 0.03, -1.9 + dx, 0.42, -D / 2 + 0.65, 10, Math.PI / 2);
  }
  addBlob(root, blob, 3.2, 1.2, -1.9, -D / 2 + 0.55, 0.018);
  // lamp on console
  cyl(root, std('#3c3a38', 0.45, 0.4), 0.09, 0.13, 0.05, -2.78, 0.87, -D / 2 + 0.4);
  cyl(root, brass, 0.016, 0.016, 0.44, -2.78, 1.1, -D / 2 + 0.4, 10);
  cyl(root, std('#ffe4b5', 0.8, 0, { emissive: '#ffb45e', emissiveIntensity: 2.8 }), 0.13, 0.215, 0.26, -2.78, 1.43, -D / 2 + 0.4, 22);
  // vase + books + candle on console
  sph(root, std('#2f6b70', 0.25, 0.05), 0.13, -1.25, 0.97, -D / 2 + 0.4, 1, 1.28, 1);
  for (let i = 0; i < 6; i++) { const a = i / 6 * Math.PI * 2; cyl(root, std('#3a5a34', 0.8), 0.008, 0.008, 0.34, -1.25 + Math.cos(a) * 0.03, 1.26, -D / 2 + 0.4 + Math.sin(a) * 0.03, 5, Math.sin(a) * 0.3, 0, -Math.cos(a) * 0.3); sph(root, std(['#e27fa3', '#e0b23c', '#e9e9e6'][i % 3], 0.7), 0.045, -1.25 + Math.cos(a) * 0.14, 1.44, -D / 2 + 0.4 + Math.sin(a) * 0.14, 1, 0.8, 1); }
  box(root, std('#8a3b30', 0.8), 0.34, 0.05, 0.24, -1.72, 0.87, -D / 2 + 0.38, 0, 0.18, 0);
  box(root, std('#2e4a6a', 0.8), 0.3, 0.05, 0.22, -1.74, 0.92, -D / 2 + 0.38, 0, -0.08, 0);
  box(root, std('#c9b26a', 0.7), 0.26, 0.045, 0.2, -1.73, 0.965, -D / 2 + 0.38, 0, 0.05, 0);
  // pictures right of the window
  picture(root, 'poker', 0.85, 1.05, 1.15, 2.08, -D / 2 + 0.05, 0, woodD, '#efe9dc', 0.05);
  picture(root, 'sunset', 0.8, 1.0, 2.42, 2.0, -D / 2 + 0.05, 0, woodD);
  picture(root, 'flowers', 0.55, 0.68, 3.42, 2.12, -D / 2 + 0.05, 0, woodD);

  // ---------- kitchen bar back-right
  const kitchenMat = std('#d8cdb8', 0.55); const counterMat = std('#34373c', 0.28, 0.15);
  box(root, kitchenMat, 2.4, 0.9, 0.75, 3.75, 0.45, -D / 2 + 0.42);
  box(root, counterMat, 2.54, 0.06, 0.88, 3.75, 0.93, -D / 2 + 0.44);
  box(root, std('#c9bfa9', 0.65), 2.0, 0.7, 0.35, 3.6, 2.25, -D / 2 + 0.2);
  for (const dx of [-0.62, 0, 0.62]) { box(root, wood, 0.58, 0.68, 0.02, 3.6 + dx, 2.25, -D / 2 + 0.39); cyl(root, brass, 0.018, 0.018, 0.02, 3.6 + dx + 0.22, 2.25, -D / 2 + 0.41, 8, Math.PI / 2); }
  // sink + tap + fruit bowl + bottles
  box(root, std('#8f979c', 0.3, 0.8), 0.5, 0.02, 0.36, 3.35, 0.965, -D / 2 + 0.42);
  cyl(root, std('#a7afb4', 0.25, 0.9), 0.02, 0.02, 0.3, 3.35, 1.11, -D / 2 + 0.24, 10);
  cyl(root, std('#a7afb4', 0.25, 0.9), 0.016, 0.016, 0.16, 3.35, 1.25, -D / 2 + 0.3, 10, Math.PI / 2);
  const bowl = cyl(root, std('#3a6f74', 0.35), 0.17, 0.1, 0.08, 4.2, 1.0, -D / 2 + 0.42, 18);
  for (const [fx, fz, fc] of [[-0.06, 0.02, '#d9862e'], [0.05, -0.03, '#c93c3c'], [0.02, 0.06, '#e0b23c'], [-0.03, -0.06, '#6aa84a']]) sph(root, std(fc, 0.5), 0.052, 4.2 + fx, 1.05, -D / 2 + 0.42 + fz);
  for (const [bx, bc] of [[4.62, '#3f8f6a'], [4.78, '#c98a3a']]) { cyl(root, std(bc, 0.2, 0.05, { emissive: bc, emissiveIntensity: 0.15 }), 0.035, 0.04, 0.26, bx, 1.09, -D / 2 + 0.34, 10); cyl(root, std(bc, 0.2, 0.05), 0.013, 0.016, 0.1, bx, 1.27, -D / 2 + 0.34, 8); }
  addBlob(root, blob, 3.0, 1.2, 3.75, -D / 2 + 0.95, 0.018);
  // bar stools with backs
  for (const sx of [3.2, 4.3]) {
    cyl(root, leatherL, 0.2, 0.2, 0.06, sx, 0.7, -D / 2 + 1.18, 20);
    torus(root, woodD, 0.2, 0.02, sx, 0.72, -D / 2 + 1.18, Math.PI / 2);
    cyl(root, woodD, 0.035, 0.035, 0.68, sx, 0.35, -D / 2 + 1.18, 10);
    cyl(root, woodD, 0.2, 0.25, 0.04, sx, 0.02, -D / 2 + 1.18, 20);
    torus(root, brass, 0.16, 0.012, sx, 0.3, -D / 2 + 1.18, Math.PI / 2);
    box(root, woodD, 0.05, 0.36, 0.05, sx, 0.9, -D / 2 + 1.38, -0.12, 0, 0);
    box(root, leather, 0.38, 0.24, 0.05, sx, 1.03, -D / 2 + 1.4, -0.12, 0, 0);
    addBlob(root, blob, 0.8, 0.8, sx, -D / 2 + 1.18, 0.018);
  }
  // pendant lamps over the bar
  for (const sx of [3.2, 4.3]) {
    cyl(root, std('#222', 0.5, 0.5), 0.008, 0.008, 0.75, sx, 2.98, -D / 2 + 1.15, 8);
    cyl(root, std('#e6bb5c', 0.35, 0.6, { emissive: '#ffc46a', emissiveIntensity: 1.1 }), 0.05, 0.21, 0.2, sx, 2.52, -D / 2 + 1.15, 20);
    sph(root, std('#fff3d6', 0.3, 0, { emissive: '#ffd58c', emissiveIntensity: 3.2 }), 0.06, sx, 2.45, -D / 2 + 1.15, 1, 1.2, 1, false);
  }

  // ---------- left wall: sofa, coffee table, bookshelf, floor lamp, gallery wall
  const sofa = new THREE.Group(); sofa.position.set(-W / 2 + 0.74, 0, 0.25); sofa.rotation.y = Math.PI / 2; root.add(sofa);
  box(sofa, leather, 2.56, 0.34, 0.96, 0, 0.27, 0);
  box(sofa, leather, 2.56, 0.64, 0.26, 0, 0.74, -0.36);
  box(sofa, leatherL, 2.4, 0.2, 0.3, 0, 1.02, -0.33, -0.16, 0, 0);
  for (const sx of [-1.28, 1.28]) { box(sofa, leather, 0.28, 0.58, 0.98, sx, 0.52, 0); sph(sofa, leatherL, 0.15, sx, 0.83, 0.0, 0.9, 0.45, 3.1); }
  for (const sx of [-0.63, 0.63]) {
    box(sofa, leatherL, 1.14, 0.17, 0.8, sx, 0.52, 0.06);
    box(sofa, leatherL, 1.1, 0.46, 0.22, sx, 0.88, -0.24, -0.16, 0, 0);
    sph(sofa, woodD, 0.03, sx, 0.9, -0.15); sph(sofa, woodD, 0.03, sx, 0.9, -0.3);
  }
  box(sofa, std('#d9b25f', 0.92), 0.42, 0.4, 0.15, -0.85, 0.82, -0.1, -0.3, 0.2, 0.1);
  box(sofa, std('#2f6b70', 0.92), 0.4, 0.38, 0.15, 0.9, 0.82, -0.12, -0.3, -0.15, -0.05);
  box(sofa, std('#b0563c', 0.95), 0.5, 0.36, 0.13, 0.1, 0.8, -0.14, -0.3, 0.05, 0.02);
  for (const [lx, lz] of [[-1.12, 0.4], [1.12, 0.4], [-1.12, -0.38], [1.12, -0.38]]) cyl(sofa, woodD, 0.045, 0.03, 0.11, lx, 0.055, lz, 8);
  addBlob(root, blob, 1.7, 3.2, -W / 2 + 0.95, 0.25, 0.018);
  // coffee table + props
  const ct = new THREE.Group(); ct.position.set(-W / 2 + 2.05, 0, 0.3); root.add(ct);
  box(ct, wood, 0.62, 0.07, 1.25, 0, 0.42, 0);
  box(ct, woodL, 0.68, 0.03, 1.32, 0, 0.46, 0);
  for (const [lx, lz] of [[-0.26, 0.56], [0.26, 0.56], [-0.26, -0.56], [0.26, -0.56]]) box(ct, woodD, 0.06, 0.4, 0.06, lx, 0.2, lz);
  box(ct, woodD, 0.5, 0.04, 1.1, 0, 0.16, 0);
  box(ct, std('#8a3b30', 0.8), 0.26, 0.05, 0.36, 0.02, 0.5, 0.18, 0, 0.2, 0);
  box(ct, std('#e3d9bf', 0.8), 0.24, 0.045, 0.33, -0.01, 0.545, 0.18, 0, 0.05, 0);
  cyl(ct, std('#f0ece2', 0.3, 0.05), 0.045, 0.04, 0.09, -0.12, 0.52, -0.3, 16);
  cyl(ct, std('#3a2a1c', 0.4), 0.04, 0.04, 0.012, -0.12, 0.57, -0.3, 16);
  addBlob(root, blob, 1.1, 1.9, -W / 2 + 2.05, 0.3, 0.018);
  // gallery wall behind sofa
  picture(root, 'sea', 1.35, 0.92, -W / 2 + 0.05, 2.2, 0.25, Math.PI / 2, woodD);
  picture(root, 'city', 0.62, 0.8, -W / 2 + 0.05, 2.22, -0.95, Math.PI / 2, woodD);
  picture(root, 'abstract', 0.52, 0.66, -W / 2 + 0.05, 2.2, 1.45, Math.PI / 2, woodD);
  // bookshelf near back-left (with cornice, books, objects)
  const shelf = new THREE.Group(); shelf.position.set(-4.5, 0, -D / 2 + 0.28); root.add(shelf);
  box(shelf, woodD, 1.76, 2.36, 0.36, 0, 1.18, 0);
  box(shelf, wood, 1.88, 0.08, 0.42, 0, 2.4, 0.02);
  box(shelf, wood, 1.6, 2.2, 0.06, 0, 1.18, 0.155, 0, 0, 0, false);
  const bookMats = [1, 2, 3, 4].map((i) => { const t = makeTex(bookRowTexture(i + 2, 400, 150)); return new THREE.MeshStandardMaterial({ map: t, roughness: 0.85, emissive: '#ffffff', emissiveMap: t, emissiveIntensity: 0.10 }); });
  for (let i = 0; i < 4; i++) {
    plane(shelf, bookMats[i], 1.52, 0.44, 0, 0.44 + i * 0.53, 0.19, 0, 0, 0, false);
    box(shelf, wood, 1.64, 0.045, 0.4, 0, 0.2 + i * 0.53, 0.02);
  }
  cyl(shelf, std('#b8613d', 0.7), 0.07, 0.06, 0.14, 0.55, 2.49, 0.06, 12);
  addBlob(root, blob, 2.1, 0.9, -4.5, -D / 2 + 0.5, 0.018);
  // floor lamp near the sofa
  const lampX = -W / 2 + 0.55, lampZ = -1.75;
  cyl(root, std('#262422', 0.45, 0.55), 0.02, 0.02, 1.62, lampX, 0.83, lampZ, 10);
  cyl(root, std('#262422', 0.45, 0.55), 0.25, 0.27, 0.05, lampX, 0.03, lampZ, 22);
  torus(root, brass, 0.12, 0.014, lampX, 1.1, lampZ, Math.PI / 2);
  const lampShadeMat = std('#ffe2ae', 0.75, 0, { emissive: '#ffb055', emissiveIntensity: 2.9 });
  cyl(root, lampShadeMat, 0.17, 0.27, 0.36, lampX, 1.76, lampZ, 24);
  cyl(root, lampShadeMat, 0.17, 0.17, 0.02, lampX, 1.94, lampZ, 24);
  addBlob(root, blob, 0.9, 0.9, lampX, lampZ, 0.018);

  // ---------- right wall: fireplace with mantel, fire glow, armchair, plant
  const fx = W / 2 - 0.36, fz = 0.55;
  const brickMat = std('#6e4a3a', 0.9); const fp = new THREE.Group(); fp.position.set(fx, 0, fz); fp.rotation.y = -Math.PI / 2; root.add(fp);
  box(fp, std('#3d2c22', 0.8), 2.0, 1.5, 0.42, 0, 0.75, 0);                        // chimney breast
  box(fp, brickMat, 1.1, 0.95, 0.06, 0, 0.5, 0.22, 0, 0, 0, false);
  box(fp, std('#120d0b', 0.95), 0.82, 0.72, 0.2, 0, 0.42, 0.18);                  // firebox
  box(fp, woodD, 2.3, 0.1, 0.62, 0, 1.52, 0.14);                                   // mantel shelf
  box(fp, wood, 2.1, 0.12, 0.5, 0, 1.44, 0.12);
  for (const px of [-1.02, 1.02]) { box(fp, woodD, 0.12, 1.4, 0.5, px, 0.7, 0.1); box(fp, std('#c9a24a', 0.35, 0.8), 0.16, 0.06, 0.54, px, 1.39, 0.1); }
  // logs + embers + flames (emissive, animated flicker)
  for (const [lx, ly, lz, rz] of [[-0.16, 0.12, 0.24, 0.25], [0.14, 0.12, 0.24, -0.2], [0, 0.2, 0.25, 0.05]]) cyl(fp, std('#2a1a12', 0.9), 0.06, 0.07, 0.5, lx, ly, lz, 8, 0, 0, Math.PI / 2 + rz);
  const emberMat = std('#ff7a22', 0.6, 0, { emissive: '#ff6a1a', emissiveIntensity: 2.6 });
  box(fp, emberMat, 0.6, 0.04, 0.2, 0, 0.08, 0.22, 0, 0, 0, false);
  const flameMat = new THREE.MeshBasicMaterial({ color: '#ffb347', transparent: true, opacity: 0.92, blending: THREE.AdditiveBlending, depthWrite: false });
  const flameMat2 = new THREE.MeshBasicMaterial({ color: '#ff6a1f', transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false });
  const flames = [];
  for (let i = 0; i < 5; i++) {
    const f = new THREE.Mesh(cg('flame', () => { const g = new THREE.ConeGeometry(0.085, 0.34, 8); g.translate(0, 0.17, 0); return g; }), i % 2 ? flameMat : flameMat2);
    f.position.set(-0.22 + i * 0.11, 0.12, 0.25); f.scale.setScalar(0.8 + (i % 3) * 0.2); fp.add(f); flames.push(f);
  }
  const fireLightPos = new THREE.Vector3(fx - 0.35, 0.5, fz);
  // mantel props: candlesticks, clock, small frames
  for (const cz of [-0.75, 0.75]) { cyl(fp, brass, 0.035, 0.065, 0.05, cz, 1.6, 0.2, 12); cyl(fp, std('#f2ead6', 0.6), 0.022, 0.024, 0.22, cz, 1.74, 0.2, 10); }
  cyl(fp, woodD, 0.16, 0.16, 0.05, 0, 1.74, 0.14, 22, Math.PI / 2);
  plane(fp, std('#f4efe0', 0.6), 0.22, 0.22, 0, 1.74, 0.172, 0, 0, 0, false).geometry = cg('clockface', () => new THREE.CircleGeometry(0.12, 24));
  picture(root, 'sea', 1.05, 0.8, fx - 0.03, 2.25, fz, -Math.PI / 2, woodD);
  cyl(root, woodD, 0.19, 0.21, 0.06, fx - 0.02, 0.05, fz, 22);
  box(root, std('#2a211c', 0.85), 1.9, 0.06, 0.6, fx - 0.38, 0.03, fz);
  addBlob(root, blob, 1.3, 2.6, fx - 0.5, fz, 0.018);
  // armchair near the fireplace + small side table with book
  const arm = new THREE.Group(); arm.position.set(fx - 1.5, 0, fz + 1.35); arm.rotation.y = -Math.PI / 2 + 0.5; root.add(arm);
  box(arm, leather, 0.86, 0.3, 0.86, 0, 0.3, 0); box(arm, leather, 0.86, 0.64, 0.22, 0, 0.74, -0.34, -0.14, 0, 0);
  box(arm, leatherL, 0.16, 0.48, 0.86, -0.37, 0.52, 0); box(arm, leatherL, 0.16, 0.48, 0.86, 0.37, 0.52, 0);
  box(arm, leatherL, 0.68, 0.15, 0.7, 0, 0.51, 0.02);
  for (const [lx, lz] of [[-0.34, 0.34], [0.34, 0.34], [-0.34, -0.32], [0.34, -0.32]]) cyl(arm, woodD, 0.04, 0.028, 0.12, lx, 0.06, lz, 8);
  addBlob(root, blob, 1.3, 1.3, fx - 1.5, fz + 1.35, 0.018);
  // plant in the back-right corner + second plant near the sofa
  const leafA = std('#2c6a40', 0.65), leafB = std('#3f8a52', 0.65);
  addPlant(root, W / 2 - 0.85, -D / 2 + 1.15, 1.15, leafA, leafB, std('#b8613d', 0.75), blob);
  addPlant(root, -W / 2 + 0.62, 2.95, 1.0, leafA, leafB, std('#3a6f74', 0.6), blob);

  // ceiling beams toward the back + flush lamp
  for (const bz of [-3.8, -2.5, -1.2]) box(root, wood, W, 0.16, 0.2, 0, H - 0.1, bz, 0, 0, 0, false);
  cyl(root, std('#fff1d6', 0.6, 0, { emissive: '#ffd9a0', emissiveIntensity: 1.7 }), 0.42, 0.46, 0.06, 0, H - 0.06, -2.0, 28, 0, 0, 0, false);

  // ---------- lighting: stronger warm key, low flat ambient, warm accents
  const hemi = new THREE.HemisphereLight('#ffe6c6', '#4a3626', 0.46); root.add(hemi);
  const key = new THREE.SpotLight('#ffeacd', 24, 16, 0.88, 0.72, 1.75);
  key.position.set(0.4, 3.28, 0.95); key.target.position.set(0, 0.8, -0.1); root.add(key); root.add(key.target);
  key.castShadow = true; key.shadow.mapSize.set(opts.shadowSize || 2048, opts.shadowSize || 2048);
  key.shadow.camera.near = 1.0; key.shadow.camera.far = 9.5; key.shadow.bias = -0.0005; key.shadow.normalBias = 0.025; key.shadow.radius = 3.5;
  // soft front-top fill (defines shoulders/heads, no shadow cost)
  const fill = new THREE.SpotLight('#ffe3c0', 7.0, 14, 0.75, 0.9, 1.6);
  fill.position.set(-1.2, 4.6, 3.4); fill.target.position.set(0, 0.9, 0.0); root.add(fill); root.add(fill.target);
  const lampLight = new THREE.PointLight('#ffb15c', 2.4, 9, 1.7); lampLight.position.set(lampX + 0.15, 1.78, lampZ); root.add(lampLight);
  const consoleLight = new THREE.PointLight('#ffc98a', 1.1, 7, 1.7); consoleLight.position.set(-2.7, 1.55, -D / 2 + 0.8); root.add(consoleLight);
  const barLight = new THREE.PointLight('#ffc87a', 1.7, 8, 1.7); barLight.position.set(3.75, 2.3, -D / 2 + 1.2); root.add(barLight);
  const ceilLight = new THREE.PointLight('#ffe3bd', 1.8, 12, 1.6); ceilLight.position.set(0, 3.05, -0.4); root.add(ceilLight);
  const fireLight = new THREE.PointLight('#ff8a3a', 3.2, 8.5, 1.7); fireLight.position.copy(fireLightPos); root.add(fireLight);
  const fireFill = new THREE.PointLight('#ff9a4a', 1.5, 6, 1.7); fireFill.position.set(fx - 0.9, 0.9, fz + 0.4); root.add(fireFill);

  const lights = [key, fill, lampLight, consoleLight, barLight, ceilLight, fireLight, fireFill];
  return {
    group: root, key, lights,
    update(dt) {
      const t = performance.now() * 0.001;
      lampLight.intensity = 2.4 + Math.sin(t * 7.3) * 0.09 + Math.sin(t * 13.1) * 0.05;
      ceilLight.intensity = 1.8 + Math.sin(t * 1.3) * 0.06;
      const fl = 2.9 + Math.sin(t * 9.1) * 0.45 + Math.sin(t * 17.3 + 1.2) * 0.28 + Math.sin(t * 4.3 + 0.4) * 0.22;
      fireLight.intensity = fl; fireFill.intensity = fl * 0.45;
      for (let i = 0; i < flames.length; i++) { const f = flames[i]; f.scale.y = (0.8 + (i % 3) * 0.2) * (0.86 + 0.22 * Math.sin(t * (9 + i * 1.7) + i * 2.1)); f.rotation.y = t * (1.2 + i * 0.3); }
    },
  };
}

// ===================================================================== lounge
function buildLounge(opts) {
  const root = new THREE.Group(); root.name = 'room-lounge';
  const mats = {};
  const blob = blobMat(0.62);
  const floorCanvas = rugTexture('lounge');
  const { W, D, H } = buildShell(root, mats, {
    floorCanvas, floorRepeat: [7, 6.5], floorRough: 0.94, floorNormal: 1.8, nmKey: 'lngcarpet', nmScale: 0.7,
    wallCanvas: wallTexture('lounge'), wallRepeat: [4, 1.4], wallNormal: 1.3, wallKey: 'lng', ceilColor: '#1b2834',
  });
  mats.wall.color.set('#c2d2e2');
  const dark = std('#22303e', 0.8); const steel = std('#4a6278', 0.38, 0.6); const gold = std('#d2a64e', 0.25, 0.92);
  const goldGlow = std('#e8bd63', 0.3, 0.8, { emissive: '#ffb84d', emissiveIntensity: 0.42 });
  const leaDark = std('#2a3948', 0.42); const leaMid = std('#3d556b', 0.5); const teal = std('#2a97a8', 0.7);
  addBaseboards(root, dark, 0.2, 0.05);
  addCrown(root, std('#141d26', 0.8), H - 0.12, 0.16);
  addRug(root, rugTexture('loungeRug'), 7.5, 5.3, 0.012, [1, 1], 1.6);
  addBlob(root, blobMat(0.55), 6.8, 4.5, 0, 0.05, 0.017);

  // ---------- wall panelling: dark dado, gold rails, fluted panel band, wavy gold trim
  const ptex = makeTex(panelTexture(), { repeat: [3, 1.15] });
  const panelMat = new THREE.MeshStandardMaterial({ map: ptex, roughness: 0.6, metalness: 0.15 });
  panelMat.normalMap = normalTex('lngpanel', panelTexture(), 2.2, [3, 1.15]); panelMat.normalScale = new THREE.Vector2(0.7, 0.7);
  const dadoMat = std('#2a3c4e', 0.82);
  box(root, dadoMat, W, 0.85, 0.08, 0, 0.425, -D / 2 + 0.04, 0, 0, 0, false);
  box(root, gold, W, 0.05, 0.12, 0, 0.9, -D / 2 + 0.06, 0, 0, 0, false);
  plane(root, panelMat, W - 0.1, 2.3, 0, 2.1, -D / 2 + 0.06);
  for (const sx of [-1, 1]) {
    box(root, dadoMat, 0.08, 0.85, D, sx * (W / 2 - 0.04), 0.425, 0, 0, 0, 0, false);
    box(root, gold, 0.12, 0.05, D, sx * (W / 2 - 0.06), 0.9, 0, 0, 0, 0, false);
    const pm = new THREE.MeshStandardMaterial({ map: makeTex(panelTexture(), { repeat: [2.2, 1.15] }), roughness: 0.6, metalness: 0.15 });
    pm.normalMap = normalTex('lngpanel', panelTexture(), 2.2, [2.2, 1.15]); pm.normalScale = new THREE.Vector2(0.7, 0.7);
    const p2 = new THREE.Mesh(cg('p|7.6|2.3', () => new THREE.PlaneGeometry(7.6, 2.3)), pm);
    p2.position.set(sx * (W / 2 - 0.06), 2.1, 0); p2.rotation.y = sx * -Math.PI / 2; root.add(p2);
  }
  // dado panel frames on the back wall
  for (let i = 0; i < 6; i++) box(root, std('#24374a', 0.7), 1.3, 0.55, 0.03, -4.2 + i * 1.68, 0.45, -D / 2 + 0.09, 0, 0, 0, false);
  // wavy gold trim lines + bead lights
  for (let k = 0; k < 3; k++) {
    const pts = [];
    for (let i = 0; i <= 130; i++) {
      const x = -W / 2 + 0.15 + (i / 130) * (W - 0.3);
      const y = 2.02 + k * 0.36 + Math.sin(x * 0.9 + k * 0.8) * 0.15 + Math.sin(x * 0.35 + k) * 0.05;
      pts.push(new THREE.Vector3(x, y, -D / 2 + 0.1 + k * 0.008));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 150, 0.018, 6, false), k === 0 ? goldGlow : gold);
    tube.castShadow = false; root.add(tube);
    if (k === 0) for (let i = 6; i < 120; i += 12) {
      const p = curve.getPoint(i / 120);
      sph(root, std('#ffe9bd', 0.3, 0, { emissive: '#ffd58a', emissiveIntensity: 1.1 }), 0.022, p.x, p.y + 0.03, p.z + 0.03, 1, 1, 1, false);
    }
  }
  // warm cove strips under the panel band
  const coveMat = std('#ffe2b0', 0.4, 0, { emissive: '#ffc77d', emissiveIntensity: 3.2 });
  box(root, coveMat, W - 0.4, 0.035, 0.05, 0, 0.965, -D / 2 + 0.115, 0, 0, 0, false);
  box(root, coveMat, 0.05, 0.035, D - 1.5, -W / 2 + 0.115, 0.965, 0, 0, 0, 0, false);
  box(root, coveMat, 0.05, 0.035, D - 1.5, W / 2 - 0.115, 0.965, 0, 0, 0, 0, false);
  for (const px of [-4.2, -2.1, 2.1, 4.2]) box(root, steel, 0.08, 2.35, 0.1, px, 2.12, -D / 2 + 0.08, 0, 0, 0, false);

  // ---------- back wall feature: back-lit bottle display niche (left of centre) + art
  const niche = new THREE.Group(); niche.position.set(-3.25, 0, -D / 2 + 0.12); root.add(niche);
  box(niche, std('#0e161e', 0.5, 0.3), 1.9, 2.0, 0.1, 0, 1.72, 0);
  box(niche, std('#0a1118', 0.4), 1.86, 0.06, 0.3, 0, 2.7, 0.1); // top
  for (let r = 0; r < 3; r++) {
    box(niche, std('#101a24', 0.4), 1.8, 0.05, 0.3, 0, 1.12 + r * 0.55, 0.12);
    const strip = std('#ffe0ae', 0.4, 0, { emissive: '#ffbe78', emissiveIntensity: 3.0 });
    box(niche, strip, 1.74, 0.018, 0.03, 0, 1.155 + r * 0.55, 0.255, 0, 0, 0, false);
    const cols = ['#3f8f6a', '#c98a3a', '#8a3a4a', '#3a6ac9', '#c9c2a8', '#5d3a8a', '#c9483a', '#2a7a8a'];
    for (let i = 0; i < 8; i++) {
      const col = cols[(i + r * 3) % cols.length], bh = 0.24 + ((i + r) % 3) * 0.05;
      cyl(niche, std(col, 0.18, 0.05, { emissive: col, emissiveIntensity: 0.22 }), 0.036, 0.042, bh, -0.74 + i * 0.21, 1.175 + r * 0.55 + bh / 2, 0.1, 10);
      cyl(niche, std(col, 0.18, 0.05), 0.013, 0.017, 0.09, -0.74 + i * 0.21, 1.175 + r * 0.55 + bh + 0.045, 0.1, 8);
    }
  }
  box(niche, gold, 2.0, 0.05, 0.34, 0, 0.72, 0.1);
  // glassware on the niche counter
  for (const [gx, sc] of [[-0.7, 1], [-0.45, 0.85], [0.55, 1]]) {
    cyl(niche, std('#d7ecf2', 0.05, 0.1, { transparent: true, opacity: 0.35 }), 0.055, 0.04, 0.14 * sc, gx, 0.82, 0.14, 14, 0, 0, 0, false);
    cyl(niche, std('#3a2a1c', 0.8, 0, { transparent: true, opacity: 0.5 }), 0.012, 0.012, 0.16 * sc, gx, 0.89, 0.14, 6, 0, 0, 0, false);
    cyl(niche, std('#e6bb5c', 0.3, 0.8), 0.05, 0.05, 0.012, gx, 0.752, 0.14, 14);
  }
  // art & gold-frame mirror
  picture(root, 'abstract', 1.0, 1.25, 0.05, 2.08, -D / 2 + 0.1, 0, gold, '#101820');
  picture(root, 'city', 0.85, 1.1, 1.65, 2.06, -D / 2 + 0.1, 0, gold, '#101820');
  picture(root, 'poker', 0.8, 1.05, 4.35, 2.06, -D / 2 + 0.1, 0, gold, '#101820');

  // ---------- seating: sofa left, armchairs right, coffee table, plants, lamps
  const sofa = new THREE.Group(); sofa.position.set(-W / 2 + 0.8, 0, 0.35); sofa.rotation.y = Math.PI / 2; root.add(sofa);
  box(sofa, leaDark, 2.66, 0.3, 0.96, 0, 0.27, 0);
  box(sofa, leaDark, 2.66, 0.58, 0.24, 0, 0.7, -0.38);
  box(sofa, leaMid, 2.5, 0.18, 0.28, 0, 0.98, -0.35, -0.15, 0, 0);
  box(sofa, leaMid, 0.27, 0.52, 0.98, -1.35, 0.52, 0); box(sofa, leaMid, 0.27, 0.52, 0.98, 1.35, 0.52, 0);
  for (const sx of [-0.66, 0.66]) { box(sofa, leaMid, 1.2, 0.16, 0.82, sx, 0.49, 0.05); box(sofa, leaMid, 1.16, 0.44, 0.2, sx, 0.83, -0.26, -0.16, 0, 0); sph(sofa, gold, 0.028, sx, 0.85, -0.16); }
  box(sofa, std('#d6b25a', 0.85), 0.42, 0.4, 0.15, 0.82, 0.8, -0.12, -0.28, -0.2, 0.08);
  box(sofa, std('#2a97a8', 0.85), 0.4, 0.38, 0.15, -0.86, 0.8, -0.1, -0.28, 0.2, -0.05);
  box(sofa, std('#e8e2d4', 0.9), 0.36, 0.34, 0.14, 0.04, 0.79, -0.14, -0.28, 0.05, 0.02);
  for (const [lx, lz] of [[-1.18, 0.4], [1.18, 0.4], [-1.18, -0.38], [1.18, -0.38]]) cyl(sofa, gold, 0.035, 0.025, 0.1, lx, 0.05, lz, 8);
  addBlob(root, blob, 1.7, 3.3, -W / 2 + 1.0, 0.35, 0.018);
  for (const az of [-1.75, 0.6]) {
    const ch = new THREE.Group(); ch.position.set(W / 2 - 1.15, 0, az); ch.rotation.y = -Math.PI / 2 + (az < 0 ? 0.3 : -0.25); root.add(ch);
    box(ch, leaDark, 0.9, 0.28, 0.88, 0, 0.3, 0); box(ch, leaDark, 0.9, 0.66, 0.2, 0, 0.74, -0.35, -0.14, 0, 0);
    box(ch, leaMid, 0.17, 0.48, 0.88, -0.38, 0.53, 0); box(ch, leaMid, 0.17, 0.48, 0.88, 0.38, 0.53, 0);
    box(ch, leaMid, 0.7, 0.15, 0.72, 0, 0.5, 0.03);
    box(ch, std('#d6b25a', 0.88), 0.36, 0.32, 0.13, 0, 0.8, -0.18, -0.25, 0.1, 0.05);
    for (const [lx, lz] of [[-0.34, 0.32], [0.34, 0.32], [-0.34, -0.3], [0.34, -0.3]]) cyl(ch, gold, 0.03, 0.022, 0.16, lx, 0.08, lz, 8);
    addBlob(root, blob, 1.3, 1.3, W / 2 - 1.15, az, 0.018);
  }
  // tall arc lamps at the back corners
  for (const [lx, lz] of [[-4.45, -D / 2 + 0.7], [4.45, -D / 2 + 0.7]]) {
    cyl(root, steel, 0.32, 0.36, 0.04, lx, 0.02, lz, 24);
    cyl(root, steel, 0.022, 0.022, 1.95, lx, 1.0, lz, 12);
    cyl(root, std('#fff0cf', 0.5, 0, { emissive: '#ffd28a', emissiveIntensity: 3.4 }), 0.12, 0.17, 0.44, lx, 2.1, lz, 20, 0, 0, 0, false);
    addBlob(root, blob, 1.0, 1.0, lx, lz, 0.018);
  }
  // coffee table (chrome + glass) with props
  const ct = new THREE.Group(); ct.position.set(W / 2 - 2.35, 0, 1.15); root.add(ct);
  cyl(ct, std('#0f141a', 0.22, 0.25), 0.52, 0.52, 0.045, 0, 0.41, 0, 28);
  torus(ct, gold, 0.5, 0.014, 0, 0.435, 0, Math.PI / 2);
  cyl(ct, steel, 0.045, 0.06, 0.38, 0, 0.2, 0, 12);
  cyl(ct, steel, 0.27, 0.3, 0.03, 0, 0.015, 0, 24);
  cyl(ct, std('#cfe2ea', 0.08, 0.1, { transparent: true, opacity: 0.28 }), 0.46, 0.48, 0.025, 0, 0.44, 0, 28, 0, 0, 0, false);
  box(ct, std('#8a3b30', 0.8), 0.3, 0.04, 0.22, 0.1, 0.475, 0.05, 0, 0.3, 0);
  box(ct, std('#e6bb5c', 0.35, 0.7), 0.055, 0.1, 0.055, -0.18, 0.5, 0.12);
  addBlob(root, blob, 1.5, 1.5, W / 2 - 2.35, 1.15, 0.018);
  // bar cabinet right-back with bottles & glass shelf
  const bar = new THREE.Group(); bar.position.set(W / 2 - 0.4, 0, -D / 2 + 1.5); bar.rotation.y = -Math.PI / 2; root.add(bar);
  box(bar, std('#121b24', 0.35, 0.25), 1.85, 1.0, 0.46, 0, 0.5, 0);
  box(bar, gold, 1.92, 0.04, 0.52, 0, 1.02, 0);
  for (const dx of [-0.58, 0, 0.58]) { box(bar, std('#1d2b38', 0.4), 0.52, 0.8, 0.03, dx, 0.5, 0.24); cyl(bar, gold, 0.015, 0.015, 0.2, dx, 0.55, 0.26, 8, 0, 0, Math.PI / 2); }
  box(bar, std('#0b1219', 0.4), 1.75, 0.72, 0.26, 0, 1.9, -0.1);
  box(bar, std('#0b1219', 0.4), 1.75, 0.04, 0.3, 0, 1.54, 0.0); box(bar, std('#0b1219', 0.4), 1.75, 0.04, 0.3, 0, 1.92, 0.0);
  const bottleCols = ['#3f8f6a', '#c98a3a', '#8a3a4a', '#3a6ac9', '#c9c2a8', '#5d3a8a', '#c9483a'];
  for (let r = 0; r < 2; r++) for (let i = 0; i < 9; i++) {
    const bx = -0.76 + i * 0.19, bc = bottleCols[(i + r * 2) % bottleCols.length];
    cyl(bar, std(bc, 0.2, 0.05, { emissive: bc, emissiveIntensity: 0.28 }), 0.036, 0.042, 0.24, bx, 1.72 + r * 0.38, 0.04, 10);
    cyl(bar, std(bc, 0.2, 0.05), 0.013, 0.017, 0.1, bx, 1.9 + r * 0.38, 0.04, 8);
  }
  addBlob(root, blob, 2.2, 1.0, W / 2 - 0.7, -D / 2 + 1.5, 0.018);
  // side table with lamp + plants
  const st = new THREE.Group(); st.position.set(W / 2 - 0.75, 0, 2.45); root.add(st);
  cyl(st, std('#16212c', 0.4, 0.2), 0.3, 0.3, 0.04, 0, 0.56, 0, 24); cyl(st, gold, 0.025, 0.03, 0.54, 0, 0.28, 0, 10); cyl(st, std('#16212c', 0.4, 0.2), 0.22, 0.26, 0.03, 0, 0.015, 0, 22);
  cyl(st, std('#1d2b38', 0.4, 0.3), 0.1, 0.13, 0.05, 0, 0.6, 0, 16); cyl(st, gold, 0.014, 0.014, 0.3, 0, 0.76, 0, 8);
  cyl(st, std('#ffe8c0', 0.7, 0, { emissive: '#ffcf85', emissiveIntensity: 2.4 }), 0.13, 0.19, 0.22, 0, 0.99, 0, 20);
  addBlob(root, blob, 0.9, 0.9, W / 2 - 0.75, 2.45, 0.018);
  addPlant(root, -4.5, -D / 2 + 0.95, 1.25, std('#276450', 0.65), std('#37846a', 0.65), std('#18242f', 0.4, 0.3), blob);
  addPlant(root, 4.9, 3.45, 1.05, std('#276450', 0.65), std('#37846a', 0.65), std('#18242f', 0.4, 0.3), blob);
  addPlant(root, -4.75, 3.4, 0.9, std('#276450', 0.65), std('#37846a', 0.65), std('#18242f', 0.4, 0.3), blob);

  // ceiling: small recessed spot cans at the back + cove ring (far back)
  for (const [cx, cz] of [[-3.2, -3.6], [0, -3.6], [3.2, -3.6], [-3.2, -1.6], [3.2, -1.6]]) {
    cyl(root, std('#0e161e', 0.6, 0.3), 0.09, 0.09, 0.02, cx, H - 0.012, cz, 16, 0, 0, 0, false);
    cyl(root, std('#fff2d6', 0.3, 0, { emissive: '#ffdca0', emissiveIntensity: 3.0 }), 0.065, 0.065, 0.012, cx, H - 0.022, cz, 14, 0, 0, 0, false);
  }
  const cove = new THREE.Mesh(cg('cove', () => new THREE.TorusGeometry(2.9, 0.06, 8, 48)), std('#ffe6bd', 0.5, 0, { emissive: '#ffd08a', emissiveIntensity: 2.0 }));
  cove.rotation.x = Math.PI / 2; cove.position.set(0, H - 0.08, -3.45); cove.scale.set(1.05, 0.40, 1); root.add(cove);

  // ---------- lighting: cool key + warm accents + blue rim
  const hemi = new THREE.HemisphereLight('#c4dcf5', '#22303e', 0.62); root.add(hemi);
  const key = new THREE.SpotLight('#eef6ff', 26, 16, 0.88, 0.75, 1.75);
  key.position.set(-0.3, 3.28, 0.85); key.target.position.set(0, 0.8, -0.1); root.add(key); root.add(key.target);
  key.castShadow = true; key.shadow.mapSize.set(opts.shadowSize || 2048, opts.shadowSize || 2048);
  key.shadow.camera.near = 1.0; key.shadow.camera.far = 9.5; key.shadow.bias = -0.0005; key.shadow.normalBias = 0.025; key.shadow.radius = 3.5;
  const fill = new THREE.SpotLight('#dcecff', 7, 14, 0.75, 0.9, 1.6);
  fill.position.set(1.0, 4.6, 3.4); fill.target.position.set(0, 0.9, 0.0); root.add(fill); root.add(fill.target);
  const lampL = new THREE.PointLight('#ffcf8c', 3.6, 10, 1.6); lampL.position.set(-4.45, 2.05, -D / 2 + 0.95); root.add(lampL);
  const lampR = new THREE.PointLight('#ffcf8c', 3.6, 10, 1.6); lampR.position.set(4.45, 2.05, -D / 2 + 0.95); root.add(lampR);
  const barL = new THREE.PointLight('#ffbe6e', 1.5, 7, 1.7); barL.position.set(W / 2 - 1.35, 1.75, -D / 2 + 1.5); root.add(barL);
  const nicheL = new THREE.PointLight('#ffc27a', 1.9, 6, 1.7); nicheL.position.set(-3.25, 1.9, -D / 2 + 0.75); root.add(nicheL);
  const sideL = new THREE.PointLight('#ffd192', 1.3, 6, 1.7); sideL.position.set(W / 2 - 0.75, 1.15, 2.45); root.add(sideL);
  const frontFill = new THREE.PointLight('#dcecff', 4.2, 13, 1.5); frontFill.position.set(0, 3.0, 1.6); root.add(frontFill);
  const rim = new THREE.PointLight('#4f9eff', 3.2, 10, 1.6); rim.position.set(0, 2.5, -3.6); root.add(rim);
  const seatL = new THREE.PointLight('#ffdcae', 3.0, 8, 1.6); seatL.position.set(-4.0, 1.9, 0.5); root.add(seatL);
  const seatR = new THREE.PointLight('#ffdcae', 3.2, 8, 1.6); seatR.position.set(4.0, 1.9, 0.2); root.add(seatR);

  const lights = [key, fill, lampL, lampR, barL, nicheL, sideL, frontFill, rim, seatL, seatR];
  return {
    group: root, key, lights,
    update(dt) {
      const t = performance.now() * 0.001;
      rim.intensity = 3.2 + Math.sin(t * 0.8) * 0.3;
      frontFill.intensity = 4.2 + Math.sin(t * 1.1) * 0.1;
      nicheL.intensity = 1.9 + Math.sin(t * 2.3) * 0.07;
    },
  };
}

// ===================================================================== casino
function buildCasino(opts) {
  const root = new THREE.Group(); root.name = 'room-casino';
  const mats = {};
  const blob = blobMat(0.62);
  const floorCanvas = rugTexture('casino');
  const { W, D, H } = buildShell(root, mats, {
    floorCanvas, floorRepeat: [5, 4.6], floorRough: 0.94, floorNormal: 1.7, nmKey: 'cascarpet', nmScale: 0.65,
    wallCanvas: wallTexture('casino'), wallRepeat: [4, 1.6], wallNormal: 1.4, wallKey: 'cas', ceilColor: '#2a1216',
  });
  mats.wall.color.set('#dcc4c4');
  const wood = std('#3c1f16', 0.5); const woodD = std('#27130d', 0.56);
  const gold = std('#d6a94a', 0.26, 0.92); const goldGlow = std('#f5c368', 0.3, 0.6, { emissive: '#ffb44a', emissiveIntensity: 1.35 });
  const marble = std('#2c282e', 0.28, 0.3); const marbleL = std('#443e48', 0.3, 0.25);
  const velvet = std('#7e1220', 0.96); const velvetD = std('#5a0c17', 0.96);
  addRug(root, rugTexture('casino'), 7.9, 5.9, 0.012, [1, 1], 1.5);
  addBlob(root, blobMat(0.5), 7.0, 4.7, 0, 0.05, 0.017);

  // ---------- wainscot, gold rails, crown
  box(root, wood, W, 1.0, 0.09, 0, 0.5, -D / 2 + 0.045, 0, 0, 0, false);
  box(root, gold, W, 0.045, 0.13, 0, 1.0, -D / 2 + 0.06, 0, 0, 0, false);
  for (const sx of [-1, 1]) {
    box(root, wood, 0.09, 1.0, D, sx * (W / 2 - 0.045), 0.5, 0, 0, 0, 0, false);
    box(root, gold, 0.13, 0.045, D, sx * (W / 2 - 0.06), 1.0, 0, 0, 0, 0, false);
  }
  for (let i = 0; i < 8; i++) {
    box(root, woodD, 1.0, 0.56, 0.04, -4.4 + i * 1.26, 0.5, -D / 2 + 0.1, 0, 0, 0, false);
    box(root, gold, 0.72, 0.03, 0.045, -4.4 + i * 1.26, 0.5, -D / 2 + 0.115, 0, 0, 0, false);
  }
  addCrown(root, gold, H - 0.12, 0.14);
  box(root, gold, W, 0.035, 0.05, 0, 2.85, -D / 2 + 0.07, 0, 0, 0, false);

  // ---------- columns (fluted shafts, gold rings, capitals, plinths)
  const colPos = [[-3.3, -3.7], [3.3, -3.7], [-4.6, 2.2], [4.6, 2.2]];
  for (const [cx, cz] of colPos) {
    const c = new THREE.Group(); c.position.set(cx, 0, cz); root.add(c);
    box(c, marbleL, 0.76, 0.22, 0.76, 0, 0.11, 0);
    box(c, marbleL, 0.62, 0.14, 0.62, 0, 0.29, 0);
    cyl(c, gold, 0.29, 0.31, 0.06, 0, 0.4, 0, 28);
    cyl(c, marble, 0.25, 0.27, 2.55, 0, 1.7, 0, 28);
    for (let k = 0; k < 10; k++) { const a = k / 10 * Math.PI * 2; cyl(c, marbleL, 0.022, 0.022, 2.5, Math.cos(a) * 0.262, 1.7, Math.sin(a) * 0.262, 8); }
    cyl(c, gold, 0.27, 0.27, 0.05, 0, 1.15, 0, 28);
    cyl(c, gold, 0.28, 0.28, 0.05, 0, 2.3, 0, 28);
    cyl(c, gold, 0.29, 0.31, 0.06, 0, 2.99, 0, 28);
    box(c, marbleL, 0.64, 0.14, 0.64, 0, 3.09, 0); box(c, marbleL, 0.82, 0.12, 0.82, 0, 3.23, 0);
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) sph(c, gold, 0.05, sx * 0.34, 3.13, sz * 0.34);
    addBlob(root, blob, 1.6, 1.6, cx, cz, 0.018);
  }
  // ceiling beams far back + coffered look
  for (const bz of [-3.4, -1.5]) box(root, woodD, W, 0.12, 0.22, 0, H - 0.07, bz, 0, 0, 0, false);
  for (const bx of [-3.7, 3.7]) box(root, woodD, 0.22, 0.12, D, bx, H - 0.07, 0, 0, 0, 0, false);
  // chandelier (hall, behind the table so the high hero camera never crosses it)
  const ch = new THREE.Group(); ch.position.set(0, 3.43, -2.75); root.add(ch);
  cyl(ch, gold, 0.014, 0.014, 0.3, 0, -0.15, 0, 8);
  cyl(ch, gold, 0.16, 0.2, 0.04, 0, -0.05, 0, 20);
  const ring1 = new THREE.Mesh(new THREE.TorusGeometry(0.56, 0.03, 8, 40), gold); ring1.rotation.x = Math.PI / 2; ring1.position.y = -0.31; ch.add(ring1);
  const ring2 = new THREE.Mesh(new THREE.TorusGeometry(0.34, 0.025, 8, 36), gold); ring2.rotation.x = Math.PI / 2; ring2.position.y = -0.43; ch.add(ring2);
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2, a2 = a + 0.3;
    sph(ch, std('#fff0cf', 0.3, 0, { emissive: '#ffd58c', emissiveIntensity: 3.2 }), 0.045, Math.cos(a) * 0.56, -0.26, Math.sin(a) * 0.56, 1, 1.25, 1, false);
    sph(ch, std('#fff0cf', 0.3, 0, { emissive: '#ffd58c', emissiveIntensity: 3.2 }), 0.04, Math.cos(a2) * 0.34, -0.39, Math.sin(a2) * 0.34, 1, 1.25, 1, false);
    cyl(ch, std('#f7e3b2', 0.3, 0, { emissive: '#ffe0a0', emissiveIntensity: 1.6 }), 0.008, 0.016, 0.115, Math.cos(a) * 0.56, -0.185, Math.sin(a) * 0.56, 6, 0, 0, 0, false);
  }
  sph(ch, gold, 0.075, 0, -0.52, 0);
  // second, smaller chandelier at the far-left hall
  const ch2 = ch.clone(); ch2.position.set(-3.3, 3.43, -1.2); ch2.scale.setScalar(0.7); root.add(ch2);

  // ---------- wall sconces (emissive shades + glow discs on the wall)
  const sconceShade = std('#ffe2b0', 0.6, 0, { emissive: '#ffbe6a', emissiveIntensity: 2.6 });
  const mkSconce = (sx, sy, sz, ry) => {
    const s = new THREE.Group(); s.position.set(sx, sy, sz); s.rotation.y = ry; root.add(s);
    box(s, gold, 0.18, 0.34, 0.04, 0, 0, -0.02);
    cyl(s, gold, 0.028, 0.04, 0.2, 0, -0.05, 0.1, 10, Math.PI / 2.6);
    cyl(s, sconceShade, 0.115, 0.075, 0.21, 0, 0.22, 0.18, 16, 0, 0, 0, false);
    cyl(s, std('#fff3da', 0.4, 0, { emissive: '#ffe0a8', emissiveIntensity: 2.2 }), 0.03, 0.03, 0.05, 0, 0.245, 0.18, 10, 0, 0, 0, false);
    sph(s, std('#ffcf96', 0.5, 0, { emissive: '#ffb35e', emissiveIntensity: 0.30 }), 0.34, 0, 0.2, -0.02, 1.3, 1.5, 0.06, false);
  };
  for (const sx of [-2.1, 0, 2.1]) mkSconce(sx, 2.25, -D / 2 + 0.2, 0);
  for (const sx of [-1, 1]) for (const sz of [-1.7, 0.9]) mkSconce(sx * (W / 2 - 0.2), 2.25, sz, sx * -Math.PI / 2);

  // ---------- velvet curtains in alcoves on the back wall + paintings + mirrors
  for (const [cx, cw] of [[-4.65, 0.75], [4.65, 0.75]]) {
    for (let i = 0; i < 5; i++) cyl(root, i % 2 ? velvet : velvetD, 0.075, 0.1, 2.45, cx + (i - 2) * 0.1, 2.02, -D / 2 + 0.16, 10);
    box(root, gold, cw, 0.07, 0.1, cx, 3.22, -D / 2 + 0.16);
    box(root, gold, 0.5, 0.09, 0.2, cx, 1.1, -D / 2 + 0.2);
  }
  picture(root, 'sunset', 1.1, 1.4, -4.05, 2.15, -D / 2 + 0.08, 0, gold, '#2a1a12');
  picture(root, 'flowers', 0.92, 1.25, 4.1, 2.15, -D / 2 + 0.08, 0, gold, '#2a1a12');
  picture(root, 'poker', 1.05, 1.35, W / 2 - 0.1, 2.1, -1.6, -Math.PI / 2, gold, '#2a1a12');
  picture(root, 'abstract', 1.05, 1.35, -W / 2 + 0.1, 2.1, 1.0, Math.PI / 2, gold, '#2a1a12');
  // gold framed mirrors with soft light
  const mirrorMat = std('#bcd4e0', 0.06, 0.9, { emissive: '#6f93a8', emissiveIntensity: 0.35 });
  for (const [mx, mz, ry] of [[-W / 2 + 0.1, -1.7, Math.PI / 2], [0.95, -D / 2 + 0.08, 0]]) {
    const g = new THREE.Group(); g.position.set(mx, 2.15, mz); g.rotation.y = ry; root.add(g);
    box(g, gold, 0.86, 1.3, 0.05, 0, 0, 0);
    box(g, goldGlow, 0.9, 0.06, 0.07, 0, 0.68, 0.01, 0, 0, 0, false);
    const m = new THREE.Mesh(cg('p|0.72|1.16', () => new THREE.PlaneGeometry(0.72, 1.16)), mirrorMat); m.position.z = 0.03; g.add(m);
  }

  // ---------- potted palms in urns + gold urns on plinths
  const leafA = std('#2a683c', 0.65), leafB = std('#3d8a4f', 0.65);
  for (const [px, pz] of [[-3.3, -3.05], [3.3, -3.05]]) addPlant(root, px, pz, 1.35, leafA, leafB, std('#b98d3f', 0.3, 0.8), blob);
  for (const [px, pz] of [[-4.6, 2.95], [4.6, 2.95]]) addPlant(root, px, pz, 1.1, leafA, leafB, std('#b98d3f', 0.3, 0.8), blob);
  for (const [px, pz] of [[-1.9, -4.3], [1.9, -4.3]]) {
    const pl = new THREE.Group(); pl.position.set(px, 0, pz); root.add(pl);
    box(pl, marbleL, 0.46, 0.92, 0.46, 0, 0.46, 0); box(pl, gold, 0.52, 0.05, 0.52, 0, 0.94, 0); box(pl, gold, 0.52, 0.05, 0.52, 0, 0.03, 0);
    cyl(pl, gold, 0.13, 0.2, 0.34, 0, 1.13, 0, 18); cyl(pl, gold, 0.2, 0.14, 0.1, 0, 1.35, 0, 18); sph(pl, gold, 0.165, 0, 1.44, 0, 1, 0.8, 1);
    addBlob(root, blob, 1.0, 1.0, px, pz, 0.018);
  }
  // velvet rope posts near front columns
  for (const px of [-4.6, 4.6]) {
    for (const pz of [1.45, 3.05]) {
      cyl(root, gold, 0.04, 0.05, 0.95, px, 0.48, pz, 12); sph(root, gold, 0.07, px, 0.99, pz); cyl(root, gold, 0.19, 0.21, 0.04, px, 0.02, pz, 20);
      addBlob(root, blob, 0.7, 0.7, px, pz, 0.018);
    }
    const pts = [new THREE.Vector3(px, 0.9, 1.5), new THREE.Vector3(px, 0.62, 2.25), new THREE.Vector3(px, 0.9, 3.0)];
    const rope = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 22, 0.035, 8), std('#a01f2a', 0.85)); root.add(rope);
  }
  // roulette table prop (back-left, between ropes and column)
  const rt = new THREE.Group(); rt.position.set(-2.35, 0, -D / 2 + 1.55); root.add(rt);
  box(rt, wood, 1.25, 0.8, 0.78, 0, 0.42, 0); box(rt, woodD, 1.32, 0.07, 0.84, 0, 0.86, 0);
  box(rt, std('#1c5a3c', 0.8), 1.2, 0.03, 0.72, 0, 0.9, 0, 0, 0, 0, false);
  // wheel: bowl + rings + numbered head + turret
  cyl(rt, std('#7a3a22', 0.4, 0.1), 0.4, 0.44, 0.08, 0.08, 0.95, 0.0, 32);
  torus(rt, std('#8a4a2a', 0.35, 0.15), 0.41, 0.035, 0.08, 1.0, 0.0, Math.PI / 2);
  for (let i = 0; i < 37; i++) {
    const a = i / 37 * Math.PI * 2;
    box(rt, std(i % 2 ? '#1a1a1e' : '#b8282e', 0.6), 0.05, 0.012, 0.06, 0.08 + Math.cos(a) * 0.3, 0.998, Math.sin(a) * 0.3, 0, -a, 0, false);
  }
  cyl(rt, gold, 0.08, 0.12, 0.1, 0.08, 1.03, 0.0, 18); cyl(rt, gold, 0.035, 0.05, 0.16, 0.08, 1.13, 0.0, 12);
  sph(rt, gold, 0.055, 0.08, 1.23, 0.0, 1, 1, 1);
  addBlob(root, blob, 1.8, 1.3, -2.35, -D / 2 + 1.55, 0.018);
  // chip stack decoration on the roulette table
  for (const [cx2, cz2, col] of [[-0.42, 0.26, '#c93a36'], [-0.3, 0.32, '#2f8d5b'], [-0.48, 0.1, '#26282d'], [0.5, 0.28, '#d8a536']]) {
    for (let k = 0; k < 5; k++) cyl(rt, std(col, 0.45, 0.05), 0.038, 0.038, 0.013, cx2, 0.93 + k * 0.0135, cz2, 18);
  }

  // ---------- lighting
  const hemi = new THREE.HemisphereLight('#ffe1c8', '#3a181c', 0.5); root.add(hemi);
  const key = new THREE.SpotLight('#ffe7c8', 24, 16, 0.88, 0.75, 1.75);
  key.position.set(0, 3.24, 0.62); key.target.position.set(0, 0.8, -0.1); root.add(key); root.add(key.target);
  key.castShadow = true; key.shadow.mapSize.set(opts.shadowSize || 2048, opts.shadowSize || 2048);
  key.shadow.camera.near = 1.0; key.shadow.camera.far = 9.5; key.shadow.bias = -0.0005; key.shadow.normalBias = 0.025; key.shadow.radius = 3.5;
  const fill = new THREE.SpotLight('#ffdcb8', 7.5, 14, 0.75, 0.9, 1.6);
  fill.position.set(0.8, 4.6, 3.3); fill.target.position.set(0, 0.9, 0.0); root.add(fill); root.add(fill.target);
  const chLight = new THREE.PointLight('#ffcf8e', 4.8, 11, 1.7); chLight.position.set(0, 2.65, -2.2); root.add(chLight);
  const sconceL = new THREE.PointLight('#ffc27c', 2.4, 8, 1.6); sconceL.position.set(-2.1, 2.5, -D / 2 + 0.85); root.add(sconceL);
  const sconceC = new THREE.PointLight('#ffc27c', 2.0, 8, 1.6); sconceC.position.set(0, 2.5, -D / 2 + 0.85); root.add(sconceC);
  const sconceR = new THREE.PointLight('#ffc27c', 2.4, 8, 1.6); sconceR.position.set(2.1, 2.5, -D / 2 + 0.85); root.add(sconceR);
  const sideL = new THREE.PointLight('#ffb35e', 2.0, 8, 1.7); sideL.position.set(-W / 2 + 1.0, 2.4, 0.9); root.add(sideL);
  const sideR = new THREE.PointLight('#ffb35e', 2.0, 8, 1.7); sideR.position.set(W / 2 - 1.0, 2.4, 0.9); root.add(sideR);
  const frontFill = new THREE.PointLight('#ffe2c2', 4.0, 13, 1.5); frontFill.position.set(0, 3.0, 1.8); root.add(frontFill);

  const lights = [key, fill, chLight, sconceL, sconceC, sconceR, sideL, sideR, frontFill];
  return {
    group: root, key, lights,
    update(dt) {
      const t = performance.now() * 0.001;
      chLight.intensity = 4.8 + Math.sin(t * 5.1) * 0.18;
      sconceL.intensity = 2.4 + Math.sin(t * 6.3) * 0.13; sconceC.intensity = 2.0 + Math.sin(t * 7.7 + 1) * 0.1; sconceR.intensity = 2.4 + Math.sin(t * 5.9 + 2) * 0.13;
    },
  };
}

// ------------------------------------------------------------- wardrobe room --
const garmentGeoCache = new Map();
function garmentGeo(kind) {
  if (garmentGeoCache.has(kind)) return garmentGeoCache.get(kind);
  const s = new THREE.Shape();
  if (kind === 'shirt') {
    s.moveTo(-0.11, 0.32); s.lineTo(-0.25, 0.26); s.lineTo(-0.34, 0.13); s.lineTo(-0.25, 0.04); s.lineTo(-0.17, 0.15);
    s.lineTo(-0.17, -0.34); s.lineTo(0.17, -0.34); s.lineTo(0.17, 0.15); s.lineTo(0.25, 0.04); s.lineTo(0.34, 0.13);
    s.lineTo(0.25, 0.26); s.lineTo(0.11, 0.32); s.quadraticCurveTo(0, 0.22, -0.11, 0.32);
  } else if (kind === 'dress') {
    s.moveTo(-0.12, 0.32); s.lineTo(-0.22, 0.26); s.lineTo(-0.27, 0.14); s.lineTo(-0.17, 0.1); s.lineTo(-0.17, 0.02);
    s.lineTo(-0.27, -0.5); s.lineTo(0.27, -0.5); s.lineTo(0.17, 0.02); s.lineTo(0.17, 0.1); s.lineTo(0.27, 0.14);
    s.lineTo(0.22, 0.26); s.lineTo(0.12, 0.32); s.quadraticCurveTo(0, 0.23, -0.12, 0.32);
  } else if (kind === 'jacket') {
    s.moveTo(-0.13, 0.34); s.lineTo(-0.28, 0.28); s.lineTo(-0.37, 0.08); s.lineTo(-0.27, 0.0); s.lineTo(-0.2, 0.16);
    s.lineTo(-0.2, -0.44); s.lineTo(0.2, -0.44); s.lineTo(0.2, 0.16); s.lineTo(0.27, 0.0); s.lineTo(0.37, 0.08);
    s.lineTo(0.28, 0.28); s.lineTo(0.13, 0.34); s.lineTo(0.03, 0.22); s.lineTo(0, 0.1); s.lineTo(-0.03, 0.22); s.closePath();
  } else {
    s.moveTo(-0.17, 0.22); s.lineTo(-0.19, -0.52); s.lineTo(-0.035, -0.52); s.lineTo(0, -0.08); s.lineTo(0.035, -0.52);
    s.lineTo(0.19, -0.52); s.lineTo(0.17, 0.22); s.closePath();
  }
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.045, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.012, bevelSegments: 2, curveSegments: 8 });
  g.translate(0, 0, -0.0225);
  garmentGeoCache.set(kind, g);
  return g;
}

function buildWardrobe(opts) {
  const root = new THREE.Group(); root.name = 'room-wardrobe';
  const W = 8.4, D = 6.2, H = 3.1;
  const blob = blobMat(0.45);
  const ftex = makeTex(woodFloorTexture('#e6c895', '#c9a066', 10, 9), { repeat: [4.2, 3.2] });
  const floorMat = new THREE.MeshStandardMaterial({ map: ftex, roughness: 0.45, metalness: 0.02 });
  floorMat.normalMap = normalTex('wfloor', woodFloorTexture('#e6c895', '#c9a066', 10, 9), 2.0, [4.2, 3.2]); floorMat.normalScale = new THREE.Vector2(0.6, 0.6);
  const floor = new THREE.Mesh(cg('wfloor', () => new THREE.PlaneGeometry(W, D)), floorMat);
  floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; root.add(floor);
  const ceilMat = std('#f6efe2', 0.95);
  const ceil = new THREE.Mesh(cg('wceil', () => new THREE.PlaneGeometry(W, D)), ceilMat);
  ceil.rotation.x = Math.PI / 2; ceil.position.y = H; root.add(ceil);
  const wtex = makeTex(wallTexture('wardrobe'), { repeat: [3, 1.4] });
  const wallMat = new THREE.MeshStandardMaterial({ map: wtex, roughness: 0.92 });
  const T = 0.2;
  box(root, wallMat, W, H, T, 0, H / 2, -D / 2 - T / 2, 0, 0, 0, false);
  box(root, wallMat, W, H, T, 0, H / 2, D / 2 + T / 2, 0, 0, 0, false);
  box(root, wallMat, T, H, D, -W / 2 - T / 2, H / 2, 0, 0, 0, 0, false);
  box(root, wallMat, T, H, D, W / 2 + T / 2, H / 2, 0, 0, 0, 0, false);
  const trimMat = std('#fbf6ec', 0.7);
  addBaseboards2(root, trimMat, W, D, 0.16, 0.05);
  addCrown2(root, trimMat, W, D, H - 0.1, 0.14);

  const oak = std('#d9b57b', 0.62); const oakD = std('#b48a52', 0.66); const oakL = std('#ecd3a4', 0.6);
  const chrome = std('#c9cdd2', 0.22, 0.9);
  const zBack = -D / 2 + 0.05;

  // ---------- back wall built-in wardrobe (wide, six bays) ----------
  const unitX0 = -3.7, unitX1 = 3.7, unitW = unitX1 - unitX0;
  box(root, std('#2f6b6a', 0.85), unitW, 2.45, 0.06, 0, 1.5, zBack + 0.03, 0, 0, 0, false);
  box(root, oak, unitW + 0.2, 0.16, 0.62, 0, 2.78, zBack + 0.3);
  box(root, oak, unitW + 0.2, 0.1, 0.62, 0, 2.03, zBack + 0.3);
  box(root, oak, unitW + 0.2, 0.5, 0.62, 0, 0.27, zBack + 0.3);
  for (let i = 0; i <= 6; i++) box(root, oakD, 0.1, 2.5, 0.62, unitX0 + (i / 6) * unitW, 1.5, zBack + 0.3);
  for (let i = 0; i < 6; i++) {
    const cx = unitX0 + (i + 0.5) / 6 * unitW;
    box(root, oakD, 0.06, 0.44, 0.02, cx, 0.27, zBack + 0.62, 0, 0, 0, false);
    box(root, chrome, 0.22, 0.03, 0.03, cx, 0.3, zBack + 0.64);
    if (i % 2 === 0) { for (let k = 0; k < 3; k++) box(root, std(['#c9483a', '#e0b23c', '#35a3b5', '#e27fa3'][(i + k) % 4], 0.9), 0.34, 0.07, 0.4, cx, 2.13 + k * 0.075, zBack + 0.3, 0, (k % 2 ? 0.08 : -0.05), 0); }
    else { for (let k = 0; k < 3; k++) cyl(root, std(['#e9e9e6', '#2f6fd6', '#7a49b8'][(i + k) % 3], 0.9), 0.13, 0.13, 0.3, cx - 0.3 + k * 0.3, 2.15, zBack + 0.32, 14, 0, 0, Math.PI / 2); }
  }
  const cols = ['#e0b23c', '#2f6fd6', '#e9e9e6', '#e27fa3', '#2f9e6b', '#c93c3c', '#35a3b5', '#7a49b8', '#e58a3a', '#24272c', '#ded8c6', '#8a5a36', '#f0637a', '#4aa3e0', '#f2d06b'];
  const kinds = ['shirt', 'shirt', 'dress', 'shirt', 'jacket', 'shirt', 'trousers', 'shirt', 'dress', 'jacket', 'shirt', 'trousers', 'shirt', 'dress', 'shirt'];
  let gi = 0;
  for (let bay = 0; bay < 6; bay++) {
    const bx0 = unitX0 + bay / 6 * unitW + 0.14, bx1 = unitX0 + (bay + 1) / 6 * unitW - 0.14;
    const isRack = bay !== 2 && bay !== 4;
    if (isRack) {
      cyl(root, chrome, 0.022, 0.022, bx1 - bx0 + 0.04, (bx0 + bx1) / 2, 1.9, zBack + 0.32, 10, 0, 0, Math.PI / 2);
      for (let k = 0; k < 4; k++) {
        const gx = bx0 + (k + 0.5) / 4 * (bx1 - bx0);
        const kind = kinds[gi % kinds.length]; const col = cols[gi % cols.length]; gi++;
        const gm = new THREE.Mesh(garmentGeo(kind), std(col, 0.9));
        const sc = 0.86 + ((gi * 37) % 10) * 0.02;
        gm.scale.set(sc, sc, 1);
        gm.position.set(gx, 1.9 - 0.12 - 0.34 * sc, zBack + 0.32 + ((k % 2) ? 0.03 : -0.02));
        gm.rotation.y = ((gi * 53) % 10 - 5) * 0.035;
        gm.castShadow = true; gm.receiveShadow = true; root.add(gm);
        const hook = new THREE.Mesh(new THREE.TorusGeometry(0.045, 0.008, 6, 14, Math.PI * 1.2), chrome);
        hook.position.set(gx, 1.9 - 0.03, zBack + 0.32); hook.rotation.z = Math.PI * 0.9; root.add(hook);
        cyl(root, oakL, 0.012, 0.012, 0.3, gx, 1.9 - 0.13 - 0.02, zBack + 0.32, 8, 0, 0, Math.PI / 2);
      }
    } else {
      box(root, oak, bx1 - bx0 + 0.1, 0.06, 0.44, (bx0 + bx1) / 2, 1.42, zBack + 0.28);
      box(root, oak, bx1 - bx0 + 0.1, 0.06, 0.44, (bx0 + bx1) / 2, 0.86, zBack + 0.28);
      const hatCols = ['#e6dcc8', '#c93c3c', '#24272c', '#e0b23c', '#2f9e6b', '#2f6fd6'];
      for (let k = 0; k < 3; k++) {
        const hx = bx0 + 0.22 + k * 0.36; const hcol = hatCols[(bay + k) % hatCols.length];
        cyl(root, std(hcol, 0.85), 0.16, 0.17, 0.025, hx, 1.47, zBack + 0.3, 20);
        cyl(root, std(hcol, 0.85), 0.1, 0.11, 0.12, hx, 1.54, zBack + 0.3, 20);
        sph(root, std(hcol, 0.85), 0.1, hx, 1.6, zBack + 0.3, 1, 0.3, 1);
        cyl(root, std('#2b2b2b', 0.8), 0.108, 0.108, 0.035, hx, 1.505, zBack + 0.3, 18);
      }
      for (let k = 0; k < 3; k++) {
        const sx = bx0 + 0.2 + k * 0.36; const scol = ['#f0f0ee', '#6b4226', '#b23a3a', '#2d5fa8'][(bay + k) % 4];
        for (const off of [-0.07, 0.07]) sph(root, std(scol, 0.6), 0.3, sx + off, 0.94, zBack + 0.34, 0.17, 0.1, 0.34);
        box(root, std('#f0f0ee', 0.8), 0.26, 0.025, 0.36, sx, 0.89, zBack + 0.34);
      }
    }
  }
  // ---------- left wall unit (drawers + hats display) ----------
  const left = new THREE.Group(); left.position.set(-W / 2 + 0.35, 0, -0.4); left.rotation.y = Math.PI / 2; root.add(left);
  box(left, oak, 2.6, 2.4, 0.55, 0, 1.2, 0);
  for (let r = 0; r < 3; r++) for (let c2 = 0; c2 < 3; c2++) {
    box(left, oakL, 0.74, 0.6, 0.04, -0.84 + c2 * 0.84, 0.42 + r * 0.68, 0.29, 0, 0, 0, false);
    box(left, chrome, 0.2, 0.03, 0.03, -0.84 + c2 * 0.84, 0.42 + r * 0.68, 0.33);
  }
  const hatCols2 = ['#e6dcc8', '#c93c3c', '#24272c', '#e0b23c', '#35a3b5'];
  for (let k = 0; k < 4; k++) {
    const hx = -0.9 + k * 0.6;
    cyl(left, std(hatCols2[k], 0.85), 0.19, 0.2, 0.03, hx, 2.43, 0.02, 20);
    cyl(left, std(hatCols2[k], 0.85), 0.115, 0.125, 0.14, hx, 2.52, 0.02, 20);
    sph(left, std(hatCols2[k], 0.85), 0.115, hx, 2.59, 0.02, 1, 0.3, 1);
  }
  // ---------- right wall: shelves with folded jeans, tops & a big mirror ----------
  const right = new THREE.Group(); right.position.set(W / 2 - 0.35, 0, -0.6); right.rotation.y = -Math.PI / 2; root.add(right);
  box(right, oak, 2.4, 2.5, 0.55, 0, 1.25, 0);
  box(right, std('#f3ead8', 0.9), 1.08, 1.5, 0.03, -0.55, 1.55, 0.29, 0, 0, 0, false);
  const mirror = new THREE.Mesh(cg('mirror', () => new THREE.PlaneGeometry(0.92, 1.36)), std('#cfe2ea', 0.05, 0.9, { emissive: '#9fc2d2', emissiveIntensity: 0.28 }));
  mirror.position.set(-0.55, 1.55, 0.32); right.add(mirror);
  box(right, oakD, 1.04, 0.05, 0.06, -0.55, 0.82, 0.32); box(right, oakD, 1.04, 0.05, 0.06, -0.55, 2.28, 0.32);
  for (let r = 0; r < 4; r++) {
    box(right, oak, 1.14, 0.05, 0.5, 0.55, 0.72 + r * 0.5, 0.03);
    for (let k = 0; k < 3; k++) {
      const col = cols[(r * 3 + k * 2 + 3) % cols.length];
      box(right, std(col, 0.9), 0.32, 0.075, 0.4, 0.18 + k * 0.36, 0.79 + r * 0.5, 0.05, 0, ((k + r) % 2 ? 0.06 : -0.07), 0);
    }
  }
  // ---------- centre-right low display cabinet ----------
  const disp = new THREE.Group(); disp.position.set(1.55, 0, 0.85); disp.rotation.y = -0.45; root.add(disp);
  box(disp, oak, 1.25, 0.72, 0.7, 0, 0.36, 0);
  box(disp, std('#7a2a36', 0.85), 1.13, 0.5, 0.58, 1.25 / 2 - 0.02, 0.36, 0);
  for (let k = 0; k < 3; k++) { box(disp, oakL, 0.95, 0.14, 0.03, 0, 0.16 + k * 0.2, 0.36, 0, 0, 0, false); box(disp, chrome, 0.16, 0.025, 0.03, 0, 0.16 + k * 0.2, 0.38); }
  box(disp, oakL, 1.34, 0.06, 0.78, 0, 0.75, 0);
  box(disp, std('#bfe2ea', 0.08, 0.2, { transparent: true, opacity: 0.14 }), 1.3, 0.42, 0.74, 0, 0.99, 0, 0, 0, 0, false).material.depthWrite = false;
  for (const [x, z] of [[-0.63, -0.37], [0.63, -0.37], [-0.63, 0.37], [0.63, 0.37]]) box(disp, chrome, 0.035, 0.44, 0.035, x, 0.99, z);
  cyl(disp, std('#e6dcc8', 0.85), 0.14, 0.15, 0.025, -0.3, 0.8, 0.05, 18); cyl(disp, std('#e6dcc8', 0.85), 0.09, 0.1, 0.1, -0.3, 0.86, 0.05, 18);
  box(disp, std('#24272c', 0.6), 0.22, 0.07, 0.16, 0.22, 0.815, 0.1, 0, 0.3, 0);
  sph(disp, std('#d9ad4e', 0.3, 0.9), 0.05, 0.05, 0.83, -0.14);
  box(disp, std('#e27fa3', 0.9), 0.3, 0.05, 0.22, 0.36, 0.805, -0.16, 0, -0.2, 0);
  addBlob(root, blob, 1.9, 1.3, 1.55, 0.85, 0.014);
  // ---------- foreground bench (left) + small rug ----------
  const bench = new THREE.Group(); bench.position.set(-1.7, 0, 1.35); bench.rotation.y = 0.3; root.add(bench);
  box(bench, oak, 1.3, 0.12, 0.5, 0, 0.42, 0);
  box(bench, std('#c96a7a', 0.9), 1.18, 0.1, 0.42, 0, 0.52, 0);
  for (const [bx, bz] of [[-0.55, -0.18], [0.55, -0.18], [-0.55, 0.18], [0.55, 0.18]]) box(bench, oakD, 0.07, 0.38, 0.07, bx, 0.19, bz);
  box(bench, std('#2f6fd6', 0.9), 0.4, 0.1, 0.32, -0.25, 0.62, 0.02, 0, 0.2, 0);
  addBlob(root, blob, 1.5, 0.9, -1.7, 1.35, 0.014);
  // centre stool: the seated character-avatar rig sits on this in the wardrobe editor (seat top y = 0.56)
  {
    const st = new THREE.Group(); root.add(st);
    const leather = std('#7a2a36', 0.82); const leatherD = std('#5c1e28', 0.86);
    const add = (m, x, y, z) => { m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; st.add(m); return m; };
    const seat = add(new THREE.Mesh(new THREE.CylinderGeometry(0.255, 0.24, 0.085, 28), leather), 0, 0.5175, 0);
    add(new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.25, 0.022, 28), oakD), 0, 0.465, 0);
    const piping = add(new THREE.Mesh(new THREE.TorusGeometry(0.248, 0.011, 6, 34), chrome), 0, 0.484, 0); piping.rotation.x = Math.PI / 2;
    for (let k = 0; k < 4; k++) {
      const a2 = Math.PI / 4 + k * Math.PI / 2, cx = Math.cos(a2), cz = Math.sin(a2);
      const leg = add(new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.016, 0.47, 10), oak), cx * 0.195, 0.235, cz * 0.195);
      leg.rotation.z = -cx * 0.20; leg.rotation.x = cz * 0.20;
      add(new THREE.Mesh(new THREE.SphereGeometry(0.026, 10, 8), chrome), cx * 0.242, 0.03, cz * 0.242);
    }
    const ring = add(new THREE.Mesh(new THREE.TorusGeometry(0.175, 0.012, 6, 30), chrome), 0, 0.235, 0); ring.rotation.x = Math.PI / 2;
    addBlob(root, blob, 1.0, 1.0, 0, 0, 0.014);
  }
  const rug = new THREE.Mesh(cg('wrug', () => new THREE.PlaneGeometry(1, 1)), new THREE.MeshStandardMaterial({ map: makeTex(rugTexture('plain')), roughness: 0.96 }));
  rug.rotation.x = -Math.PI / 2; rug.scale.set(3.4, 2.2, 1); rug.position.set(0.1, 0.01, 0.35); rug.receiveShadow = true; root.add(rug);
  picture(root, 'poker', 0.7, 0.9, -2.9, 1.85, D / 2 - 0.12, Math.PI, oakD, '#f3ead8');
  picture(root, 'city', 0.7, 0.9, 3.0, 1.85, D / 2 - 0.12, Math.PI, oakD, '#f3ead8');
  for (const tx of [-1.6, 0, 1.6]) cyl(root, std('#fff2d8', 0.4, 0, { emissive: '#ffe3b5', emissiveIntensity: 2.6 }), 0.09, 0.11, 0.14, tx, 2.95, -0.6, 16, 0.35, 0, 0, false);
  box(root, std('#2b2b2b', 0.5, 0.4), 5.2, 0.04, 0.06, 0, 3.02, -0.3);
  plane(root, std('#fff8e8', 0.4, 0, { emissive: '#fff1d4', emissiveIntensity: 1.3 }), 1.15, 1.5, -W / 2 + 0.07, 1.85, 0.9, 0, Math.PI / 2);
  // soft daylight window on the back-right wall for depth
  plane(root, std('#fff3dd', 0.4, 0, { emissive: '#ffedc9', emissiveIntensity: 1.2 }), 1.0, 1.4, W / 2 - 0.07, 1.9, 1.55, 0, -Math.PI / 2);

  // lighting: bright, soft, flattering (slightly lower ambient, stronger shape)
  const hemi = new THREE.HemisphereLight('#fff6ea', '#b89f7c', 0.62); root.add(hemi);
  const key = new THREE.SpotLight('#fff3e0', 15, 12, 0.72, 0.85, 1.6);
  key.position.set(1.3, 3.0, 2.6); key.target.position.set(0, 1.05, 0); root.add(key); root.add(key.target);
  key.castShadow = true; key.shadow.mapSize.set(opts.shadowSize || 2048, opts.shadowSize || 2048);
  key.shadow.camera.near = 0.8; key.shadow.camera.far = 8; key.shadow.bias = -0.0005; key.shadow.normalBias = 0.02; key.shadow.radius = 4;
  const fill = new THREE.PointLight('#fff0dc', 1.6, 12, 1.5); fill.position.set(-1.8, 2.3, 2.2); root.add(fill);
  const rackLight = new THREE.PointLight('#ffe9cc', 2.6, 10, 1.6); rackLight.position.set(0, 2.4, -2.0); root.add(rackLight);
  const topLight = new THREE.PointLight('#ffffff', 1.3, 9, 1.6); topLight.position.set(0.2, 2.7, 0.6); root.add(topLight);
  const rim = new THREE.SpotLight('#fff6e6', 4.5, 8, 0.6, 0.9, 1.6); rim.position.set(-1.2, 2.5, -1.8); rim.target.position.set(0, 1.2, 0); root.add(rim); root.add(rim.target);
  const lights = [key, fill, rackLight, topLight, rim];
  return { group: root, key, lights, update() {} };
}

function addBaseboards2(root, mat, W, D, height, thick) {
  box(root, mat, W, height, thick, 0, height / 2, -D / 2 + thick / 2, 0, 0, 0, false);
  box(root, mat, W, height, thick, 0, height / 2, D / 2 - thick / 2, 0, 0, 0, false);
  box(root, mat, thick, height, D, -W / 2 + thick / 2, height / 2, 0, 0, 0, 0, false);
  box(root, mat, thick, height, D, W / 2 - thick / 2, height / 2, 0, 0, 0, 0, false);
}
function addCrown2(root, mat, W, D, y, size) {
  box(root, mat, W, size, size, 0, y, -D / 2 + size / 2, 0, 0, 0, false);
  box(root, mat, W, size, size, 0, y, D / 2 - size / 2, 0, 0, 0, false);
  box(root, mat, size, size, D, -W / 2 + size / 2, y, 0, 0, 0, 0, false);
  box(root, mat, size, size, D, W / 2 - size / 2, y, 0, 0, 0, 0, false);
}

// ----------------------------------------------------------------- export ----
export function buildRoom(roomId, opts = {}) {
  let r;
  if (roomId === 'apartment') r = buildApartment(opts);
  else if (roomId === 'casino') r = buildCasino(opts);
  else if (roomId === 'wardrobe') r = buildWardrobe(opts);
  else r = buildLounge(opts);
  r.roomId = roomId;
  r.group.userData.room = r;
  return r;
}
