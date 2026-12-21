// PKR world — enclosed 3D poker rooms (apartment / lounge / casino) + wardrobe room.
// 2027 high-poly pass: layered joinery (raised panels, pilasters, cornices, coffered ceilings), PBR wood /
// marble / damask / wool-carpet textures with normal maps, sculpted furniture, detailed props and practical
// warm lighting. Static geometry is merged per material (Builder) to keep draw calls low.
import * as THREE from '../../vendor/three/three.module.js';
import {
  makeTex, mkCanvas, woodFloorTexture, contactShadowTexture, drawClubEmblem, leatherTexture,
} from './textures.js';
import {
  MatStore, Builder, bevelBox, lathe, tube, ellipseTube, ellipseBand, stripUpFaces, TAU,
} from './env/kit.js';
import {
  carpetCanvas, rugCanvas, windowCanvas, haloCanvas, envTex, mirrorCanvas,
  floorEmblemCanvas, tournamentSignCanvas,
} from './env/tex.js';
import {
  addClubChair, addSofa, addPlant, addBottle, addGlass, addPicture, curtainGeo, addBookRow, addSconce,
  addPendant, addVase, addBooksStack, addCandlestick, addFruitBowl, squirclePoints, pipingLoop,
  addBackgroundTable,
} from './env/props.js';

const ROOM_W = 11.2, ROOM_D = 10.4, ROOM_H = 3.45;

// ------------------------------------------------------------------ helpers --
function wallT(side, W, D) {
  if (side === 'back') return { side, len: W, x: 0, z: -D / 2, ry: 0 };
  if (side === 'front') return { side, len: W, x: 0, z: D / 2, ry: Math.PI };
  if (side === 'left') return { side, len: D, x: -W / 2, z: 0, ry: Math.PI / 2 };
  return { side, len: D, x: W / 2, z: 0, ry: -Math.PI / 2 };
}
function wAdd(b, T, geo, mat, lx, y, lz, extra = {}) {
  const cs = Math.cos(T.ry), sn = Math.sin(T.ry);
  return b.add(geo, mat, {
    x: T.x + lx * cs + lz * sn, y, z: T.z - lx * sn + lz * cs,
    ry: T.ry + (extra.ry || 0), rx: extra.rx || 0, rz: extra.rz || 0,
    sx: extra.sx ?? extra.s ?? 1, sy: extra.sy ?? extra.s ?? 1, sz: extra.sz ?? extra.s ?? 1,
    cast: extra.cast, recv: extra.recv,
  });
}
function blobMat(opacity = 0.6) {
  return new THREE.MeshBasicMaterial({ map: makeTex(contactShadowTexture()), transparent: true, opacity, depthWrite: false, color: '#000000' });
}
function haloMat(color = '#ffc07a', opacity = 0.55) {
  const t = envTex('halo-soft', haloCanvas, { repeat: [1, 1], aniso: 4 });
  return new THREE.MeshBasicMaterial({ map: t, transparent: true, opacity, depthWrite: false, color, toneMapped: false });
}
function mirrorMat(name = 'mirror') {
  const t = envTex('mirror-env', mirrorCanvas, { repeat: [1, 1], aniso: 4 });
  const m = new THREE.MeshStandardMaterial({ map: t, color: '#e4f0f5', roughness: 0.06, metalness: 0.55, emissive: '#ffffff', emissiveMap: t, emissiveIntensity: 0.34 });
  m.name = name; return m;
}
// ornate framed wall mirror (world-space; frame merged into the room builder, glass plane on its own material)
function addMirror(b, o) {
  const { x, y, z, ry = 0, w = 0.9, h = 1.3, frameMat, innerMat, mat } = o;
  b.add(bevelBox(w + 0.2, h + 0.2, 0.07, 0.03, 0.025, 3, 2), frameMat, { x, y, z, ry, cast: false });
  b.add(bevelBox(w + 0.11, h + 0.11, 0.09, 0.02, 0.02, 3, 2), innerMat, { x, y, z, ry, cast: false });
  b.add(bevelBox(w + 0.03, h + 0.03, 0.05, 0.01, 0.012, 2, 1), frameMat, { x, y, z, ry, cast: false });
  // crest + corner rosettes
  b.add(bevelBox(w * 0.46, 0.075, 0.09, 0.03, 0.016, 3, 2), frameMat, { x, y: y + h / 2 + 0.155, z, ry, cast: false });
  for (const sx of [-1, 1]) b.add(new THREE.SphereGeometry(0.046, 12, 10), frameMat, { x: x + sx * Math.cos(ry) * (w / 2 + 0.02), y: y + h / 2 + 0.09, z: z - sx * Math.sin(ry) * (w / 2 + 0.02), ry, sy: 0.9, cast: false });
  const sn = Math.sin(ry), cs = Math.cos(ry), off = 0.056;
  b.add(new THREE.PlaneGeometry(w - 0.04, h - 0.04), mat, { x: x + sn * off, y, z: z + cs * off, ry, cast: false, recv: false });
}
function tint(hex, k) {
  const n = parseInt(hex.slice(1), 16);
  const f = (v) => Math.max(0, Math.min(255, Math.round(k > 0 ? v + (255 - v) * k : v * (1 + k))));
  return `#${((1 << 24) + (f(n >> 16) << 16) + (f((n >> 8) & 255) << 8) + f(n & 255)).toString(16).slice(1)}`;
}
function blob(b, mat, w, d, x, z, y = 0.018) {
  b.add(new THREE.PlaneGeometry(1, 1), mat, { x, y, z, rx: -Math.PI / 2, sx: w, sy: d, cast: false, recv: false });
}
function finish(root, b, lights, key, update) {
  const meshes = b.finalize(root);
  for (const m of meshes) if (m.material.transparent) m.renderOrder = 1;
  return { group: root, key, lights, update: update || (() => {}) };
}
function keySpot(root, color, intensity, pos, target, opts = {}) {
  const key = new THREE.SpotLight(color, intensity, 16, 0.88, 0.75, 1.75);
  key.position.set(pos[0], pos[1], pos[2]); key.target.position.set(target[0], target[1], target[2]); root.add(key); root.add(key.target);
  key.castShadow = true; const sz = opts.shadowSize || 2048;
  key.shadow.mapSize.set(sz, sz); key.shadow.camera.near = 1.0; key.shadow.camera.far = 9.5; key.shadow.bias = -0.0005; key.shadow.normalBias = 0.025; key.shadow.radius = 3.5;
  return key;
}
function fillSpot(root, color, intensity, pos, target) {
  const s = new THREE.SpotLight(color, intensity, 14, 0.75, 0.9, 1.6);
  s.position.set(pos[0], pos[1], pos[2]); s.target.position.set(target[0], target[1], target[2]); root.add(s); root.add(s.target);
  return s;
}
function pLight(root, color, intensity, dist, x, y, z, decay = 1.65) {
  const l = new THREE.PointLight(color, intensity, dist, decay); l.position.set(x, y, z); root.add(l); return l;
}

// ------------------------------------------------------------- wall joinery --
function addWainscot(b, T, M, o) {
  const len = T.len, h = o.h ?? 1.0;
  const add = (geo, mat, lx, y, lz, extra) => wAdd(b, T, geo, mat, lx, y, lz, { cast: false, ...(extra || {}) });
  add(new THREE.BoxGeometry(len, 0.15, 0.045), o.base, 0, 0.075, 0.0225);
  add(new THREE.BoxGeometry(len, 0.025, 0.055), o.base, 0, 0.16, 0.028);
  add(new THREE.BoxGeometry(len, h - 0.18, 0.03), o.dado, 0, 0.18 + (h - 0.18) / 2, 0.015);
  const n = Math.max(1, Math.round(len / (o.bayW ?? 1.4))), bw = len / n;
  for (let i = 0; i < n; i++) {
    const cx = -len / 2 + (i + 0.5) * bw;
    const pw = bw - 0.34, ph = h - 0.50, py = 0.21 + ph / 2;
    if (o.panels !== false) {
      add(bevelBox(pw, ph, 0.032, 0.018, 0.012, 2, 2), o.panel, cx, py, 0.034);
      const fw = 0.034, fz = 0.046, fh = ph + 0.12, fw2 = pw + 0.12;
      add(new THREE.BoxGeometry(fw2, fw, 0.026), o.frame, cx, py + fh / 2, fz);
      add(new THREE.BoxGeometry(fw2, fw, 0.026), o.frame, cx, py - fh / 2, fz);
      add(new THREE.BoxGeometry(fw, fh, 0.026), o.frame, cx - fw2 / 2 + fw / 2, py, fz);
      add(new THREE.BoxGeometry(fw, fh, 0.026), o.frame, cx + fw2 / 2 - fw / 2, py, fz);
    }
  }
  add(bevelBox(len, 0.075, 0.085, 0.012, 0.012, 2, 2), o.rail, 0, h, 0.043);
  if (o.gold) add(new THREE.BoxGeometry(len, 0.022, 0.024), o.gold, 0, h + 0.052, 0.032);
  if (o.gold && o.inlay) add(new THREE.BoxGeometry(len, 0.016, 0.02), o.gold, 0, 0.36, 0.034);
}
function addCrown(b, T, mat, gold, H) {
  const len = T.len, add = (geo, m, y, lz) => wAdd(b, T, geo, m, 0, y, lz, { cast: false });
  add(new THREE.BoxGeometry(len, 0.12, 0.045), mat, H - 0.30, 0.022);
  add(new THREE.BoxGeometry(len, 0.075, 0.10), mat, H - 0.215, 0.05);
  add(new THREE.BoxGeometry(len, 0.07, 0.15), mat, H - 0.135, 0.075);
  add(new THREE.BoxGeometry(len, 0.08, 0.06), mat, H - 0.045, 0.03);
  if (gold) { add(new THREE.BoxGeometry(len, 0.026, 0.02), gold, H - 0.335, 0.032); add(new THREE.BoxGeometry(len, 0.022, 0.022), gold, H - 0.18, 0.13); }
}
function addPilaster(b, T, o) {
  const { H, y0, mat, gold } = o, cap = o.cap || mat;
  const bh = H - y0 - 0.42;
  const add = (geo, m, lx, y, lz) => wAdd(b, T, geo, m, lx, y, lz, { cast: false });
  add(bevelBox(0.17, bh, 0.085, 0.02, 0.014, 2, 2), mat, o.lx, y0 + 0.13 + bh / 2, 0.042);
  add(new THREE.BoxGeometry(0.24, 0.08, 0.115), mat, o.lx, y0 + 0.13, 0.057);
  add(new THREE.BoxGeometry(0.23, 0.07, 0.11), cap, o.lx, y0 + bh + 0.17, 0.055);
  add(new THREE.BoxGeometry(0.195, 0.03, 0.1), gold, o.lx, y0 + bh + 0.11, 0.05);
  add(new THREE.BoxGeometry(0.2, 0.03, 0.1), gold, o.lx, y0 + 0.15, 0.05);
}
function addWallFrame(b, T, mat, cx, y0, y1, w) {
  const fw = 0.05, fd = 0.03, zz = 0.035;
  const add = (geo, lx, y) => wAdd(b, T, geo, mat, lx, y, zz, { cast: false });
  add(new THREE.BoxGeometry(w, fw, fd), cx, y1);
  add(new THREE.BoxGeometry(w, fw, fd), cx, y0);
  add(new THREE.BoxGeometry(fw, y1 - y0 + fw, fd), cx - w / 2 + fw / 2, (y0 + y1) / 2);
  add(new THREE.BoxGeometry(fw, y1 - y0 + fw, fd), cx + w / 2 - fw / 2, (y0 + y1) / 2);
}

// -------------------------------------------------------------------- shell --
function buildShell(root, b, M, o) {
  const W = o.W ?? ROOM_W, D = o.D ?? ROOM_D, H = o.H ?? ROOM_H;
  const floorMat = M.tex('floor', {
    color: o.floorTint || '#ffffff', rough: o.floorRough ?? 0.9, metal: o.floorMetal ?? 0,
    map: o.floorFn, mapKey: o.floorKey, repeat: o.floorRepeat || [1, 1],
    normal: o.floorNormal ?? 1.5, nScale: o.floorNScale ?? 0.5, aniso: 16,
  });
  b.add(new THREE.PlaneGeometry(W, D), floorMat, { rx: -Math.PI / 2, cast: false, recv: true });
  b.add(new THREE.PlaneGeometry(W, D), o.ceilMat, { rx: Math.PI / 2, y: H, cast: false, recv: false });
  const T = 0.2, wallMat = o.wallMat;
  b.add(new THREE.BoxGeometry(W, H, T), wallMat, { y: H / 2, z: -D / 2 - T / 2, cast: false, recv: true });
  b.add(new THREE.BoxGeometry(W, H, T), wallMat, { y: H / 2, z: D / 2 + T / 2, cast: false, recv: true });
  b.add(new THREE.BoxGeometry(T, H, D), wallMat, { x: -W / 2 - T / 2, y: H / 2, cast: false, recv: true });
  b.add(new THREE.BoxGeometry(T, H, D), wallMat, { x: W / 2 + T / 2, y: H / 2, cast: false, recv: true });
  return {
    W, D, H, T,
    walls: { back: wallT('back', W, D), front: wallT('front', W, D), left: wallT('left', W, D), right: wallT('right', W, D) },
  };
}

// ----------------------------------------------------------- rug + ceiling ----
function addRug(b, M, o) {
  const { kind, w, d, x = 0, z = 0.05, y = 0.015, fringe = '#e6d8ba', binding = '#0e161e' } = o;
  const mat = M.tex('rug-' + kind, {
    map: () => rugCanvas(kind), mapKey: 'rug|' + kind, repeat: [1, 1], rough: 0.96, metal: 0,
    normal: 1.9, nScale: 0.55, aniso: 16,
  });
  b.add(new THREE.PlaneGeometry(w, d), mat, { x, y, z, rx: -Math.PI / 2, cast: false, recv: true });
  const bindMat = M.paint('rug-bind', binding, { rough: 0.85 });
  const t = 0.028, hgt = 0.01;
  b.add(new THREE.BoxGeometry(w + 2 * t, hgt, t), bindMat, { x, y: y + hgt / 2 - 0.003, z: z - d / 2 - t / 2, cast: false });
  b.add(new THREE.BoxGeometry(w + 2 * t, hgt, t), bindMat, { x, y: y + hgt / 2 - 0.003, z: z + d / 2 + t / 2, cast: false });
  b.add(new THREE.BoxGeometry(t, hgt, d), bindMat, { x: x - w / 2 - t / 2, y: y + hgt / 2 - 0.003, z, cast: false });
  b.add(new THREE.BoxGeometry(t, hgt, d), bindMat, { x: x + w / 2 + t / 2, y: y + hgt / 2 - 0.003, z, cast: false });
  if (fringe) {
    const fm = M.paint('fringe', fringe, { rough: 0.85 });
    const n = Math.round(d / 0.05);
    for (let i = 0; i < n; i++) for (const sx of [-1, 1]) {
      const zz = z - d / 2 + (i + 0.5) * (d / n);
      b.add(new THREE.BoxGeometry(0.055, 0.004, 0.011), fm, { x: x + sx * (w / 2 + 0.03 + t), y: y + 0.002, z: zz + ((i * 37) % 7 - 3) * 0.003, ry: sx * ((i % 5) - 2) * 0.035, cast: false, recv: false });
    }
  }
}

function addCeilingDetail(b, S, o) {
  const { W, D, H } = S;
  const { beamMat, goldMat, cols = 4, rows = 2, bulbMat, housingMat, trimMat, spots = true, rosette = true, spotPair = true, zMinOverride, border = false } = o;
  const zMax = o.full ? (o.zMax ?? D / 2) : Math.min(o.zMax ?? -1.35, -1.35);
  const zMin = zMinOverride ?? -D / 2;
  if (zMax - zMin < 0.7) return;
  const depth = zMax - zMin, zc = (zMin + zMax) / 2;
  const bd = 0.15, bw = 0.15;
  const header = o.header !== false;
  const beam = (geo, x, y, z) => b.add(stripUpFaces(geo), beamMat, { x, y, z, cast: false, recv: false });
  for (let r = 0; r <= rows; r++) {
    const z = zMin + (r / rows) * depth;
    // the front edge row is a deeper header beam, so the coffered zone ends on a deliberate finished edge
    const edge = header && r === rows;
    const hd = edge ? 0.24 : bd, hw = edge ? 0.26 : bw;
    beam(new THREE.BoxGeometry(W, hd, hw), 0, H - hd / 2 - 0.003, z);
    b.add(stripUpFaces(new THREE.BoxGeometry(W - 0.02, 0.02, 0.026)), goldMat, { y: H - hd - 0.008, z, cast: false, recv: false });
  }
  for (let c = 0; c <= cols; c++) {
    const x = -W / 2 + (c / cols) * W;
    beam(new THREE.BoxGeometry(bw, bd, depth), x, H - bd / 2 - 0.003, zc);
    b.add(stripUpFaces(new THREE.BoxGeometry(0.026, 0.02, depth)), goldMat, { x, y: H - bd - 0.008, z: zc, cast: false, recv: false });
  }
  if (border) {
    // perimeter beams framing the detailed ceiling tray (back wall + side walls inside the zone)
    const bh = 0.2, bwt = 0.22;
    for (const sx of [-1, 1]) beam(new THREE.BoxGeometry(bwt, bh, depth), sx * (W / 2 - bwt / 2), H - bh / 2 - 0.003, zc);
    beam(new THREE.BoxGeometry(W, bh, bwt), 0, H - bh / 2 - 0.003, zMin + bwt / 2);
  }
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const cx = -W / 2 + (c + 0.5) * (W / cols), cz = zMin + (r + 0.5) * (depth / rows);
    if (rosette) {
      b.add(new THREE.TorusGeometry(0.11, 0.016, 6, 22), goldMat, { x: cx, y: H - 0.036, z: cz, rx: Math.PI / 2, cast: false, recv: false });
      b.add(new THREE.SphereGeometry(0.05, 12, 8), goldMat, { x: cx, y: H - 0.035, z: cz, sy: 0.45, cast: false, recv: false });
    }
    if (spots) for (const dx of (spotPair ? [-0.62, 0.62] : [0])) {
      const sx = cx + dx;
      if (Math.abs(sx) > W / 2 - 0.45) continue;
      b.add(new THREE.CylinderGeometry(0.082, 0.072, 0.03, 18), housingMat, { x: sx, y: H - 0.02, z: cz, cast: false });
      b.add(new THREE.TorusGeometry(0.083, 0.011, 6, 20), trimMat, { x: sx, y: H - 0.037, z: cz, rx: Math.PI / 2, cast: false, recv: false });
      b.add(new THREE.CylinderGeometry(0.056, 0.056, 0.012, 16), bulbMat, { x: sx, y: H - 0.038, z: cz, cast: false, recv: false });
    }
  }
}

// ================================================================== LOUNGE ===
function buildLounge(opts) {
  const root = new THREE.Group(); root.name = 'room-lounge';
  const M = new MatStore(); const b = new Builder();
  const art = new THREE.Group(); root.add(art);
  const W = ROOM_W, D = ROOM_D, H = ROOM_H;

  const P = {
    gold: M.metal('lng-gold', '#d8ac52', { rough: 0.24, metal: 0.96 }),
    goldDim: M.metal('lng-goldD', '#a8853e', { rough: 0.32, metal: 0.9 }),
    goldCeil: M.metal('lng-goldC', '#b8954a', { rough: 0.62, metal: 0.38 }),
    ceilBeam: M.wood('lng-cbeam', '#1b2836', { seed: 5, repeat: [3, 1], rough: 0.82, normal: 0.8 }),
    chrome: M.metal('lng-chrome', '#c9cdd2', { rough: 0.18, metal: 0.95 }),
    dark: M.paint('lng-dark', '#0c1117', { rough: 0.45, metal: 0.35 }),
    black: M.paint('lng-black', '#070a0d', { rough: 0.55 }),
    wood: M.wood('lng-wood', '#3b2a1c', { seed: 13, repeat: [1.4, 1.4], rough: 0.45, normal: 1.3 }),
    woodD: M.wood('lng-woodD', '#241812', { seed: 17, repeat: [1.4, 1.4], rough: 0.5, normal: 1.3 }),
    woodL: M.wood('lng-woodL', '#5a3f28', { seed: 19, repeat: [1.4, 1.4], rough: 0.42, normal: 1.3 }),
    dado: M.wood('lng-dado', '#23364a', { seed: 7, repeat: [2, 2], rough: 0.55, normal: 0.9 }),
    panel: M.wood('lng-panel', '#2d465c', { seed: 9, repeat: [2, 2], rough: 0.5, normal: 0.9 }),
    frame: M.wood('lng-frame', '#1a2836', { seed: 3, repeat: [2, 2], rough: 0.5, normal: 0.9 }),
    rail: M.wood('lng-rail', '#182430', { seed: 5, repeat: [3, 1], rough: 0.4, normal: 0.8 }),
    base: M.wood('lng-base', '#0d151d', { seed: 11, repeat: [3, 1], rough: 0.55, normal: 0.8 }),
    pil: M.wood('lng-pil', '#1f3040', { seed: 23, repeat: [2, 2], rough: 0.5, normal: 0.9 }),
    ceil: M.plaster('lng-ceil', '#1d3145', { repeat: [2, 2], rough: 0.95, normal: 0.4 }),
    marble: M.marble('lng-marble', '#e6e0d4', { seed: 21, repeat: [1, 1], rough: 0.22, normal: 1.0, nScale: 0.3 }),
    marbleD: M.marble('lng-marbleD', '#22262c', { seed: 27, repeat: [1, 1], rough: 0.24, normal: 1.0, nScale: 0.3 }),
    glowWarm: M.paint('lng-glowW', '#ffe8c4', { rough: 0.6, emissive: '#ffbf72', emissiveIntensity: 2.8 }),
    glowBulb: M.paint('glow-bulb', '#fff3d8', { rough: 0.3, emissive: '#ffd48a', emissiveIntensity: 3.6 }),
    shade: M.paint('lng-shade', '#f6e3bd', { rough: 0.8, emissive: '#ffb866', emissiveIntensity: 1.6, side: THREE.DoubleSide }),
    crystal: M.paint('crystal', '#e8f4f8', { rough: 0.08, metal: 0.1, emissive: '#bfe4f2', emissiveIntensity: 0.5, transparent: true, opacity: 0.78 }),
    glass: M.glass('glass', '#d7ecf2', 0.26),
    whisky: M.plain('whisky', '#b25f1c', { rough: 0.12, transparent: true, opacity: 0.86, depthWrite: false }),
    wine: M.plain('wine', '#6e1224', { rough: 0.1, transparent: true, opacity: 0.84, depthWrite: false }),
    book1: M.paint('book1', '#7a2f2a', { rough: 0.85 }), book2: M.paint('book2', '#2e4d63', { rough: 0.85 }),
    book3: M.paint('book3', '#b8964a', { rough: 0.85 }), book4: M.paint('book4', '#e2d8c2', { rough: 0.85 }),
    book5: M.paint('book5', '#274a3c', { rough: 0.85 }),
    matBoard: M.paint('lng-mat', '#e9e1d0', { rough: 0.9 }),
    leafA: M.paint('leafA', '#24604c', { rough: 0.5, side: THREE.DoubleSide }),
    leafB: M.paint('leafB', '#33806a', { rough: 0.5, side: THREE.DoubleSide }),
    trunk: M.paint('trunk', '#4a3626', { rough: 0.85 }),
    soil: M.paint('soil', '#2a1d14', { rough: 0.95 }),
    pot: M.paint('lng-pot', '#1b2a38', { rough: 0.35, metal: 0.25 }),
    velvet: M.paint('lng-velvet', '#2a97a8', { rough: 0.92 }),
    halo: haloMat('#ffc07a', 0.5),
  };
  const lea = M.leather('lng-lea', '#223a50', { seed: 5, repeat: [2.2, 2.2], rough: 0.5, normal: 2.2 });
  const leaD = M.leather('lng-leaD', '#16293b', { seed: 9, repeat: [2.2, 2.2], rough: 0.47, normal: 2.2 });
  const stitch = M.paint('stitch', '#dcd0b4', { rough: 0.75 });
  const wallMat = M.damask('lng-wall', '#2d6179', { kind: 'lounge', repeat: [5, 2.2], rough: 0.88, normal: 1.1 });
  const S = buildShell(root, b, M, {
    floorFn: () => carpetCanvas('lounge'), floorKey: 'carpet|lounge', floorRepeat: [7, 6.5], floorRough: 0.95, floorNormal: 1.5, floorNScale: 0.55,
    wallMat, ceilMat: P.ceil,
  });
  const blobRoom = blobMat(0.56);
  const blobFurn = blobMat(0.5);
  const bottleLabels = [M.paint('lbl-cream', '#e8dcc0', { rough: 0.8 }), M.paint('lbl-dark', '#1a1a1e', { rough: 0.8 }), M.paint('lbl-gold', '#d8b25a', { rough: 0.7, metal: 0.3 })];

  // -------------------------------------------------------------- joinery
  for (const side of ['back', 'front', 'left', 'right']) {
    addWainscot(b, S.walls[side], M, { h: 1.0, dado: P.dado, panel: P.panel, frame: P.frame, rail: P.rail, base: P.base, gold: P.gold, bayW: side === 'back' || side === 'front' ? 1.45 : 1.4 });
    addCrown(b, S.walls[side], P.rail, P.gold, H);
    wAdd(b, S.walls[side], new THREE.BoxGeometry(S.walls[side].len - 0.2, 0.03, 0.03), P.glowWarm, 0, H - 0.36, 0.035, { cast: false, recv: false });
  }
  // pilasters + applied wall frames on the side walls; pilasters only on the back wall
  for (const side of ['left', 'right']) {
    const T = S.walls[side];
    for (const lx of [-2.6, 0, 2.6]) addPilaster(b, T, { lx, y0: 1.05, H, mat: P.pil, gold: P.goldDim });
    for (const cx of [-3.9, -1.3, 1.3, 3.9]) { addWallFrame(b, T, P.frame, cx, 1.42, H - 0.48, 2.05); addWallFrame(b, T, P.goldDim, cx, 1.52, H - 0.58, 1.85); }
  }
  for (const lx of [-5.42, -2.02, 2.42, 5.42]) addPilaster(b, S.walls.back, { lx, y0: 1.05, H, mat: P.pil, gold: P.goldDim });
  for (const lx of [-5.42, -2.42, 2.42, 5.42]) addPilaster(b, S.walls.front, { lx, y0: 1.05, H, mat: P.pil, gold: P.goldDim });

  // coffered ceiling (far half only: the hero/top cameras sit above the ceiling plane)
  addCeilingDetail(b, S, { beamMat: P.ceilBeam, goldMat: P.goldCeil, cols: 4, rows: 2, bulbMat: P.glowBulb, housingMat: P.dark, trimMat: P.goldCeil, spotPair: true, header: true, border: true });

  // rug + floor blobs
  addRug(b, M, { kind: 'loungeRug', w: 7.6, d: 5.35, z: 0.04, fringe: '#e8dcc0', binding: '#0c1c27' });
  blob(b, blobRoom, 6.9, 4.6, 0, 0.05, 0.019);

  // ------------------------------------------------------- back wall feature wall
  // bottle display niche (x=-3.5)
  {
    const T = S.walls.back, x = -3.5, w = 1.86, y0 = 0.80, y1 = 2.68, dep = 0.24;
    wAdd(b, T, new THREE.BoxGeometry(w + 0.1, y1 - y0 + 0.06, 0.04), M.paint('lng-niche', '#08131b', { rough: 0.35, metal: 0.35 }), x, (y0 + y1) / 2, 0.02, { cast: false });
    wAdd(b, T, bevelBox(w + 0.34, 0.1, dep + 0.12, 0.02, 0.022, 3, 2), P.woodD, x, y1 + 0.09, dep / 2 + 0.03, { cast: false });
    wAdd(b, T, bevelBox(w + 0.4, 0.07, dep + 0.16, 0.02, 0.016, 3, 2), P.gold, x, y1 + 0.165, dep / 2 + 0.04, { cast: false });
    wAdd(b, T, bevelBox(w + 0.34, 0.08, dep + 0.14, 0.02, 0.016, 3, 2), P.woodD, x, y0 - 0.04, dep / 2 + 0.05, { cast: false });
    wAdd(b, T, bevelBox(0.1, y1 - y0 + 0.14, dep + 0.04, 0.02, 0.02, 2, 2), P.woodD, x - w / 2 - 0.07, (y0 + y1) / 2 + 0.02, dep / 2, { cast: false });
    wAdd(b, T, bevelBox(0.1, y1 - y0 + 0.14, dep + 0.04, 0.02, 0.02, 2, 2), P.woodD, x + w / 2 + 0.07, (y0 + y1) / 2 + 0.02, dep / 2, { cast: false });
    // interior: warm back glow panel + shelves
    wAdd(b, T, new THREE.BoxGeometry(w - 0.04, y1 - y0 - 0.02, 0.012), M.paint('lng-nicheglow', '#2a3a48', { rough: 0.7, emissive: '#ffb866', emissiveIntensity: 0.55 }), x, (y0 + y1) / 2, 0.045, { cast: false, recv: false });
    const shelfY = [y0 + 0.02, y0 + 0.57, y0 + 1.12, y0 + 1.67];
    for (let r = 0; r < 3; r++) {
      const sy = shelfY[r + 1];
      wAdd(b, T, bevelBox(w, 0.045, dep - 0.02, 0.01, 0.01, 2, 1), P.wood, x, sy, dep / 2 + 0.03, { cast: false });
      wAdd(b, T, new THREE.BoxGeometry(w - 0.08, 0.014, 0.02), P.glowWarm, x, sy - 0.032, dep - 0.02, { cast: false, recv: false });
    }
    wAdd(b, T, new THREE.BoxGeometry(w - 0.08, 0.014, 0.02), P.glowWarm, x, y1 - 0.03, dep - 0.02, { cast: false, recv: false });
    // bottles on the shelves (world coords: back wall z = -D/2)
    const cols = ['#2f7a55', '#b3702a', '#7c2a3c', '#2a4f9a', '#c9bfa2', '#5a2f80', '#b33a2e', '#1f7d8a'];
    const bmats = cols.map((c, i) => M.plain('lng-bot' + i, c, { rough: 0.14, metal: 0.06, emissive: c, emissiveIntensity: 0.22 }));
    const labels = bottleLabels;
    let bi = 0;
    for (let r = 0; r < 3; r++) for (let i = 0; i < 8; i++) {
      const bx = x - 0.75 + i * 0.214 + ((r + i) % 2) * 0.02, by = shelfY[r + 1] + 0.028;
      const hh = 0.3 + ((i + r * 2) % 3) * 0.035;
      if ((i + r) % 5 === 3) continue; // a gap here and there
      addBottle(b, M, { x: bx, y: by, z: -D / 2 + 0.15, h: hh, mat: bmats[(i + r * 3) % bmats.length], labelMat: labels[(i + r) % 3], capMat: P.goldDim });
      bi++;
    }
    // glassware + decanter on the niche counter
    addGlass(b, M, { kind: 'wine', x: x - 0.55, y: y0 + 0.01, z: -D / 2 + 0.22, mat: P.glass, liquidMat: P.wine });
    addGlass(b, M, { kind: 'wine', x: x - 0.38, y: y0 + 0.01, z: -D / 2 + 0.2, mat: P.glass, liquidMat: P.wine });
    addGlass(b, M, { kind: 'tumbler', x: x + 0.52, y: y0 + 0.01, z: -D / 2 + 0.21, mat: P.glass, liquidMat: P.whisky });
    addVase(b, M, { x: x + 0.12, y: y0 + 0.01, z: -D / 2 + 0.18, mat: P.crystal, s: 1.05, prof: [[0, 0], [0.07, 0], [0.07, 0.01], [0.03, 0.03], [0.02, 0.12], [0.05, 0.17], [0.062, 0.26], [0.045, 0.32], [0.03, 0.35], [0.02, 0.36]] });
    blob(b, blobFurn, 2.4, 0.75, x, -D / 2 + 0.32, 0.018);
    void bi;
  }
  // art on the back wall
  addPicture(art, M, { builder: b, kind: 'abstract', w: 0.98, h: 1.24, x: -0.78, y: 2.06, z: -D / 2 + 0.075, ry: 0, frameMat: P.gold, matMat: P.matBoard, glow: 0.14 });
  addPicture(art, M, { builder: b, kind: 'city', w: 0.8, h: 1.04, x: 0.62, y: 2.04, z: -D / 2 + 0.075, ry: 0, frameMat: P.gold, matMat: P.matBoard, glow: 0.14 });
  addPicture(art, M, { builder: b, kind: 'poker', w: 0.95, h: 1.22, x: 3.92, y: 2.02, z: -D / 2 + 0.075, ry: 0, frameMat: P.gold, matMat: P.matBoard, glow: 0.2 });
  addSconce(b, M, { x: 1.78, y: 2.16, z: -D / 2 + 0.03, ry: 0, goldMat: P.gold, shadeMat: P.glowWarm, haloMat: P.halo, bulbMat: P.glowBulb, crystalMat: P.crystal });
  addSconce(b, M, { x: 2.92, y: 2.16, z: -D / 2 + 0.03, ry: 0, goldMat: P.gold, shadeMat: P.glowWarm, haloMat: P.halo, bulbMat: P.glowBulb, crystalMat: P.crystal });

  // credenza under the poker art (bay C)
  {
    const cx = 3.95, cz = -D / 2 + 0.36, w = 2.3;
    b.add(bevelBox(w, 0.62, 0.5, 0.03, 0.02, 3, 2), P.wood, { x: cx, y: 0.5, z: cz });
    b.add(bevelBox(w + 0.08, 0.05, 0.56, 0.02, 0.014, 3, 2), P.marble, { x: cx, y: 0.845, z: cz });
    b.add(new THREE.BoxGeometry(w - 0.1, 0.08, 0.44), P.woodD, { x: cx, y: 0.15, z: cz });
    for (const dx of [-0.74, 0, 0.74]) {
      b.add(bevelBox(0.68, 0.46, 0.03, 0.02, 0.014, 2, 2), P.woodL, { x: cx + dx, y: 0.5, z: cz + 0.255 });
      b.add(new THREE.CylinderGeometry(0.014, 0.014, 0.16, 10), P.gold, { x: cx + dx, y: 0.56, z: cz + 0.29, rz: Math.PI / 2 });
      for (const sx of [-0.29, 0.29]) b.add(new THREE.CylinderGeometry(0.012, 0.012, 0.03, 8), P.gold, { x: cx + dx + sx, y: 0.56, z: cz + 0.285, rx: Math.PI / 2 });
    }
    for (const [lx, lz] of [[-w / 2 + 0.12, 0.16], [w / 2 - 0.12, 0.16], [-w / 2 + 0.12, -0.16], [w / 2 - 0.12, -0.16]]) b.add(lathe([[0.02, 0], [0.035, 0.02], [0.022, 0.07], [0.032, 0.14]], 12), P.gold, { x: cx + lx, y: 0.02, z: cz + lz });
    // decor on top: decanter, glasses, books
    addVase(b, M, { x: cx - 0.72, y: 0.875, z: cz - 0.02, mat: P.crystal, s: 1.0, prof: [[0, 0], [0.06, 0], [0.062, 0.01], [0.03, 0.035], [0.022, 0.1], [0.05, 0.15], [0.06, 0.24], [0.042, 0.3], [0.03, 0.34]] });
    addGlass(b, M, { kind: 'tumbler', x: cx - 0.45, y: 0.875, z: cz + 0.04, mat: P.glass, liquidMat: P.whisky });
    addGlass(b, M, { kind: 'tumbler', x: cx - 0.31, y: 0.875, z: cz - 0.02, mat: P.glass, liquidMat: P.whisky });
    addBooksStack(b, M, { x: cx + 0.55, y: 0.872, z: cz, n: 3, ry: 0.15, mats: [P.book1, P.book3, P.book5] });
    // small table lamp on the credenza
    b.add(lathe([[0.0, 0], [0.085, 0], [0.09, 0.02], [0.05, 0.06], [0.03, 0.2], [0.045, 0.24], [0.02, 0.28]], 18), P.marbleD, { x: cx + 0.22, y: 0.875, z: cz - 0.06 });
    b.add(new THREE.CylinderGeometry(0.012, 0.012, 0.28, 8), P.gold, { x: cx + 0.22, y: 1.25, z: cz - 0.06 });
    b.add(lathe([[0.11, 0], [0.155, 0.02], [0.12, 0.24], [0.105, 0.26]], 22), P.shade, { x: cx + 0.22, y: 1.33, z: cz - 0.06, cast: false });
    b.add(new THREE.SphereGeometry(0.032, 10, 8), P.glowBulb, { x: cx + 0.22, y: 1.46, z: cz - 0.06, cast: false });
    blob(b, blobFurn, 2.7, 0.8, cx, cz + 0.05, 0.018);
  }

  // ---------------------------------------------------------------- left wall: sofa + gallery + lamp + coffee table
  addSofa(b, { wood: P.woodD, leather: lea, leatherD: leaD, brass: P.gold, stitch, accent: M.paint('lng-acc1', '#2a97a8', { rough: 0.92 }), accent2: M.paint('lng-acc2', '#e2c37a', { rough: 0.92 }) },
    { x: -W / 2 + 0.76, z: 0.45, ry: Math.PI / 2, len: 2.75, cushions: 3 });
  blob(b, blobFurn, 1.9, 3.3, -W / 2 + 0.95, 0.45, 0.019);
  // gallery wall above the sofa (left wall local x = -z)
  for (const [kind, w, h, wz, y] of [['deco', 1.25, 0.86, 0.45, 2.16], ['city', 0.6, 0.78, -0.62, 2.14], ['abstract', 0.54, 0.68, 1.42, 2.12], ['flowers', 0.52, 0.66, -1.5, 2.1]]) {
    addPicture(art, M, { builder: b, kind, w, h, x: -W / 2 + 0.075, y, z: wz, ry: Math.PI / 2, frameMat: P.gold, matMat: P.matBoard, glow: 0.13 });
  }
  // floor lamp near the sofa
  {
    const lx = -W / 2 + 0.62, lz = -1.95;
    b.add(lathe([[0.0, 0], [0.20, 0], [0.22, 0.02], [0.16, 0.05], [0.05, 0.07], [0.03, 0.1]], 22), P.marbleD, { x: lx, y: 0, z: lz });
    b.add(new THREE.CylinderGeometry(0.016, 0.02, 1.5, 12), P.gold, { x: lx, y: 0.85, z: lz });
    b.add(new THREE.TorusGeometry(0.05, 0.012, 6, 16), P.gold, { x: lx, y: 1.55, z: lz, rx: Math.PI / 2 });
    b.add(lathe([[0.17, 0], [0.21, 0.02], [0.255, 0.3], [0.265, 0.33], [0.25, 0.34]], 26), P.shade, { x: lx, y: 1.62, z: lz, cast: false });
    b.add(new THREE.SphereGeometry(0.05, 12, 10), P.glowBulb, { x: lx, y: 1.78, z: lz, cast: false });
    blob(b, blobFurn, 0.95, 0.95, lx, lz, 0.019);
  }
  // coffee table (walnut + brass + glass) with books / decanter / glasses
  {
    const cx = -W / 2 + 2.35, cz = 0.55;
    b.add(bevelBox(0.72, 0.055, 1.35, 0.03, 0.016, 3, 2), P.wood, { x: cx, y: 0.45, z: cz });
    for (const [lx, lz] of [[-0.27, 0.57], [0.27, 0.57], [-0.27, -0.57], [0.27, -0.57]]) b.add(lathe([[0.022, 0], [0.036, 0.03], [0.024, 0.1], [0.032, 0.3], [0.026, 0.39]], 12), P.woodD, { x: cx + lx, y: 0.02, z: cz + lz });
    b.add(new THREE.BoxGeometry(0.56, 0.03, 1.16), P.wood, { x: cx, y: 0.16, z: cz });
    addBooksStack(b, M, { x: cx + 0.02, y: 0.478, z: cz + 0.22, n: 2, ry: 0.25, mats: [P.book1, P.book4] });
    addVase(b, M, { x: cx - 0.1, y: 0.485, z: cz - 0.28, mat: P.crystal, s: 0.82, prof: [[0, 0], [0.06, 0], [0.062, 0.01], [0.03, 0.035], [0.022, 0.1], [0.05, 0.15], [0.06, 0.24], [0.042, 0.3], [0.03, 0.33]] });
    addGlass(b, M, { kind: 'tumbler', x: cx + 0.12, y: 0.478, z: cz - 0.22, mat: P.glass, liquidMat: P.whisky });
    addGlass(b, M, { kind: 'tumbler', x: cx - 0.14, y: 0.478, z: cz - 0.02, mat: P.glass, liquidMat: P.whisky });
    blob(b, blobFurn, 1.35, 1.95, cx, cz, 0.019);
  }
  // bookshelf is replaced by a tall display cabinet near back-left? keep corner plant instead
  addPlant(b, M, { x: -4.95, z: -4.25, s: 1.18, style: 'ficus', leafA: P.leafA, leafB: P.leafB, potMat: P.pot, rimMat: P.gold, soilMat: P.soil, trunk: P.trunk, leafScale: 1.05 });
  blob(b, blobRoom, 1.4, 1.4, -4.85, -4.15, 0.019);

  // ---------------------------------------------------------------- right wall: armchairs, side table + lamp, coffee table, bar
  for (const [az, rot] of [[-1.82, -Math.PI / 2 + 0.28], [0.42, -Math.PI / 2 - 0.22]]) {
    addClubChair(b, { wood: P.woodD, leather: lea, leatherD: leaD, stitch, brass: P.gold, dark: P.dark }, { x: W / 2 - 1.48, z: az, ry: rot, scale: 1.16, wide: 1.06 });
    blob(b, blobFurn, 1.35, 1.35, W / 2 - 1.46, az, 0.019);
  }
  // round side table + lamp near the front-right
  {
    const sx = W / 2 - 0.8, sz = 2.62;
    b.add(new THREE.CylinderGeometry(0.34, 0.34, 0.035, 30), P.marbleD, { x: sx, y: 0.6, z: sz });
    b.add(new THREE.TorusGeometry(0.33, 0.012, 6, 30), P.gold, { x: sx, y: 0.612, z: sz, rx: Math.PI / 2 });
    b.add(lathe([[0.0, 0], [0.23, 0], [0.25, 0.02], [0.18, 0.05], [0.05, 0.08], [0.025, 0.12], [0.035, 0.32], [0.05, 0.5], [0.025, 0.56]], 22), P.woodD, { x: sx, y: 0.03, z: sz });
    b.add(lathe([[0.0, 0], [0.1, 0], [0.12, 0.03], [0.06, 0.08], [0.022, 0.12]], 18), P.marbleD, { x: sx, y: 0.62, z: sz });
    b.add(new THREE.CylinderGeometry(0.012, 0.012, 0.3, 8), P.gold, { x: sx, y: 0.93, z: sz });
    b.add(lathe([[0.09, 0], [0.14, 0.03], [0.17, 0.24], [0.15, 0.27]], 22), P.shade, { x: sx, y: 1.05, z: sz, cast: false });
    b.add(new THREE.SphereGeometry(0.03, 10, 8), P.glowBulb, { x: sx, y: 1.18, z: sz, cast: false });
    blob(b, blobFurn, 1.0, 1.0, sx, sz, 0.019);
  }
  // small round coffee table between the armchairs (glass top + brass ring)
  {
    const cx = W / 2 - 2.45, cz = 1.15;
    b.add(new THREE.CylinderGeometry(0.5, 0.5, 0.04, 34), P.marbleD, { x: cx, y: 0.43, z: cz });
    b.add(new THREE.TorusGeometry(0.49, 0.014, 6, 40), P.gold, { x: cx, y: 0.455, z: cz, rx: Math.PI / 2 });
    b.add(new THREE.CylinderGeometry(0.045, 0.06, 0.4, 14), P.gold, { x: cx, y: 0.22, z: cz });
    b.add(lathe([[0.0, 0], [0.29, 0], [0.31, 0.02], [0.27, 0.04], [0.06, 0.06]], 26), P.gold, { x: cx, y: 0, z: cz });
    b.add(new THREE.CylinderGeometry(0.45, 0.46, 0.025, 34), P.glass, { x: cx, y: 0.465, z: cz, cast: false, recv: false });
    addBooksStack(b, M, { x: cx + 0.08, y: 0.492, z: cz + 0.04, n: 2, ry: 0.3, mats: [P.book1, P.book3] });
    addCandlestick(b, M, { x: cx - 0.2, y: 0.49, z: cz + 0.1, s: 0.8, mat: P.gold, candleMat: P.book4 });
    blob(b, blobFurn, 1.3, 1.3, cx, cz, 0.019);
  }
  // bar cabinet (right-back) with backlit bottles + glass shelf
  {
    const bx = W / 2 - 0.42, bz = -D / 2 + 1.72, ry = -Math.PI / 2;
    const cs = Math.cos(ry), sn = Math.sin(ry);
    const B = (geo, mat, lx, ly, lz, extra = {}) => b.add(geo, mat, { x: bx + lx * cs + lz * sn, y: ly, z: bz - lx * sn + lz * cs, ry: ry + (extra.ry || 0), rx: extra.rx || 0, rz: extra.rz || 0, sx: extra.sx ?? 1, sy: extra.sy ?? 1, sz: extra.sz ?? 1, cast: extra.cast, recv: extra.recv });
    // carcass + marble top + plinth
    B(bevelBox(1.85, 0.96, 0.48, 0.03, 0.02, 3, 2), M.wood('lng-bar', '#16222d', { seed: 29, repeat: [1.5, 1.5], rough: 0.42, normal: 1.2 }), 0, 0.52, 0);
    B(bevelBox(1.95, 0.055, 0.56, 0.02, 0.016, 3, 2), P.marbleD, 0, 1.03, 0);
    B(bevelBox(1.8, 0.08, 0.44, 0.02, 0.01, 2, 1), P.woodD, 0, 0.05, 0);
    // fluted doors
    for (const dx of [-0.58, 0, 0.58]) {
      B(bevelBox(0.52, 0.78, 0.03, 0.02, 0.014, 2, 2), P.dado, dx, 0.53, 0.25);
      for (let f = -3; f <= 3; f++) B(new THREE.CylinderGeometry(0.016, 0.016, 0.66, 10, 1, false, 0, Math.PI), P.panel, dx + f * 0.065, 0.53, 0.267, { rz: 0 });
      B(new THREE.CylinderGeometry(0.013, 0.013, 0.16, 10), P.gold, dx + 0.16, 0.62, 0.285, { rz: Math.PI / 2 });
    }
    // backlit bottle shelf unit
    B(bevelBox(1.8, 0.86, 0.03, 0.01, 0.01, 2, 1), M.paint('lng-barback', '#0a141c', { rough: 0.4, metal: 0.3 }), 0, 1.75, -0.16);
    for (const dy of [1.36, 1.76, 2.16]) {
      B(bevelBox(1.76, 0.04, 0.34, 0.01, 0.01, 2, 1), P.wood, 0, dy, -0.02);
      B(new THREE.BoxGeometry(1.7, 0.014, 0.02), P.glowWarm, 0, dy - 0.028, 0.13, { cast: false, recv: false });
    }
    B(bevelBox(1.84, 0.07, 0.38, 0.02, 0.016, 3, 2), P.woodD, 0, 2.34, -0.02);
    B(bevelBox(1.84, 0.05, 0.36, 0.02, 0.012, 2, 1), P.gold, 0, 2.4, -0.02);
    B(new THREE.BoxGeometry(0.06, 1.0, 0.34), P.woodD, -0.88, 1.78, -0.02); B(new THREE.BoxGeometry(0.06, 1.0, 0.34), P.woodD, 0.88, 1.78, -0.02);
    // bottles on the shelves (world coords)
    const cols = ['#3f8f6a', '#c98a3a', '#8a3a4a', '#3a6ac9', '#c9c2a8', '#5d3a8a', '#c9483a', '#2a8a8a'];
    for (let r = 0; r < 2; r++) for (let i = 0; i < 9; i++) {
      const lx = -0.72 + i * 0.18, ly = (r ? 1.78 : 1.38) + 0.022, lz = -0.02;
      const wx = bx + lx * cs + lz * sn, wz = bz - lx * sn + lz * cs;
      if ((i + r * 2) % 6 === 4) continue;
      addBottle(b, M, { x: wx, y: ly, z: wz, h: 0.3 + ((i + r) % 3) * 0.03, mat: M.plain('lng-botc' + ((i + r * 2) % cols.length), cols[(i + r * 2) % cols.length], { rough: 0.16, metal: 0.05, emissive: cols[(i + r * 2) % cols.length], emissiveIntensity: 0.3 }), labelMat: bottleLabels[(i + r) % 3], capMat: P.goldDim });
    }
    // glassware on the bar top
    addGlass(b, M, { kind: 'coupe', x: bx - 0.72 * sn * 0, y: 1.06, z: bz + 0.1, mat: P.glass, liquidMat: P.wine });
    addGlass(b, M, { kind: 'coupe', x: bx - 0.22, y: 1.06, z: bz + 0.12, mat: P.glass, liquidMat: P.wine });
    addGlass(b, M, { kind: 'tumbler', x: bx + 0.22, y: 1.06, z: bz + 0.12, mat: P.glass, liquidMat: P.whisky });
    addGlass(b, M, { kind: 'tumbler', x: bx + 0.72, y: 1.06, z: bz + 0.12, mat: P.glass, liquidMat: P.whisky });
    blob(b, blobFurn, 1.3, 2.3, bx - 0.1, bz, 0.019);
  }
  // plants: front-right ficus + front-left small palm
  addPlant(b, M, { x: 4.95, z: 3.5, s: 1.05, style: 'ficus', leafA: P.leafA, leafB: P.leafB, potMat: P.pot, rimMat: P.gold, soilMat: P.soil, trunk: P.trunk, leafScale: 1.0 });
  addPlant(b, M, { x: -4.85, z: 3.5, s: 0.95, style: 'palm', leafA: P.leafA, leafB: P.leafB, potMat: P.pot, rimMat: P.gold, soilMat: P.soil, trunk: P.trunk });
  blob(b, blobRoom, 1.3, 1.3, 4.88, 3.42, 0.019);
  blob(b, blobRoom, 1.3, 1.3, -4.78, 3.42, 0.019);

  // art on the front wall (visible in reverse / low director cuts)
  addPicture(art, M, { builder: b, kind: 'deco', w: 1.1, h: 1.05, x: -3.9, y: 2.1, z: D / 2 - 0.075, ry: Math.PI, frameMat: P.gold, matMat: P.matBoard, glow: 0.14 });
  addPicture(art, M, { builder: b, kind: 'city', w: 0.9, h: 1.1, x: 0, y: 2.08, z: D / 2 - 0.075, ry: Math.PI, frameMat: P.gold, matMat: P.matBoard, glow: 0.14 });
  addPicture(art, M, { builder: b, kind: 'flowers', w: 0.8, h: 1.0, x: 3.9, y: 2.1, z: D / 2 - 0.075, ry: Math.PI, frameMat: P.gold, matMat: P.matBoard, glow: 0.14 });

  // ---------------------------------------------------------------- lighting
  const hemi = new THREE.HemisphereLight('#cfe2fa', '#22303e', 0.62); root.add(hemi);
  const key = keySpot(root, '#eef6ff', 27, [-0.3, 3.28, 0.85], [0, 0.8, -0.1], opts);
  const fill = fillSpot(root, '#dcecff', 7.5, [1.0, 4.6, 3.4], [0, 0.9, 0.0]);
  const frontFill = pLight(root, '#dcecff', 4.4, 13, 0, 3.0, 1.6, 1.5);
  const rim = pLight(root, '#7fb6ff', 2.0, 10, 0.55, 1.9, -2.65, 1.6);
  const lampL = pLight(root, '#ffcf8c', 3.4, 10, -W / 2 + 0.62, 1.86, -1.95, 1.6);
  const barL = pLight(root, '#ffbe6e', 2.0, 8, W / 2 - 1.3, 1.85, -D / 2 + 1.72, 1.7);
  const nicheL = pLight(root, '#ffc27a', 2.0, 7, -3.5, 1.95, -D / 2 + 0.8, 1.7);
  const sideL = pLight(root, '#ffd192', 1.5, 6, W / 2 - 0.8, 1.15, 2.62, 1.7);
  const credL = pLight(root, '#ffcf96', 1.1, 5.5, 4.17, 1.55, -D / 2 + 0.7, 1.7);
  const seatL = pLight(root, '#ffdcae', 3.0, 8, -3.9, 1.9, 0.5, 1.6);
  const seatR = pLight(root, '#ffdcae', 2.8, 8, 3.8, 1.9, 0.0, 1.6);
  const lights = [key, fill, frontFill, rim, lampL, barL, nicheL, sideL, credL, seatL, seatR];
  return finish(root, b, lights, key, () => {
    const t = performance.now() * 0.001;
    rim.intensity = 2.0 + Math.sin(t * 0.8) * 0.2;
    frontFill.intensity = 4.4 + Math.sin(t * 1.1) * 0.1;
    nicheL.intensity = 2.0 + Math.sin(t * 2.3) * 0.08;
  });
}

// ================================================================== CASINO ===
function addChandelier(b, M, x, y, z, s, c) {
  const { gold, glow, crystal, glass } = c;
  const add = (geo, mat, lx, ly, lz, extra = {}) => b.add(geo, mat, { x: x + lx * s, y: y + ly * s, z: z + lz * s, sx: (extra.sx ?? 1) * s, sy: (extra.sy ?? 1) * s, sz: (extra.sz ?? 1) * s, ry: extra.ry || 0, rx: extra.rx || 0, rz: extra.rz || 0, cast: extra.cast });
  // chain + canopy + central baluster
  add(new THREE.CylinderGeometry(0.018, 0.018, 0.34, 8), gold, 0, -0.17, 0);
  add(lathe([[0.0, 0.06], [0.06, 0.04], [0.16, 0.02], [0.18, 0.0], [0.0, 0.0]], 20), gold, 0, -0.04, 0);
  add(lathe([[0.0, 0], [0.07, -0.02], [0.05, -0.08], [0.1, -0.16], [0.06, -0.26], [0.11, -0.36], [0.05, -0.46], [0.09, -0.54], [0.02, -0.62], [0.0, -0.64]], 18), gold, 0, -0.06, 0);
  add(new THREE.TorusGeometry(0.56, 0.03, 8, 44), gold, 0, -0.31, 0, { rx: Math.PI / 2 });
  add(new THREE.TorusGeometry(0.34, 0.025, 8, 36), gold, 0, -0.44, 0, { rx: Math.PI / 2 });
  add(new THREE.TorusGeometry(0.44, 0.014, 6, 36), gold, 0, -0.51, 0, { rx: Math.PI / 2 });
  // scroll arms + candle cups + candles + bulbs
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * TAU, a2 = a + 0.32;
    const rx1 = Math.cos(a) * 0.56, rz1 = Math.sin(a) * 0.56;
    // S-scroll from the column to the ring
    const pts = [new THREE.Vector3(0, -0.14, 0), new THREE.Vector3(Math.cos(a) * 0.16, -0.24, Math.sin(a) * 0.16), new THREE.Vector3(Math.cos(a) * 0.36, -0.20, Math.sin(a) * 0.36), new THREE.Vector3(rx1, -0.31, rz1)];
    add(tube(pts, 0.014, 7, { tubular: 14 }), gold, 0, 0, 0, { sx: 1, sy: 1, sz: 1 });
    // cup + candle + flame bulb
    add(lathe([[0.0, 0.0], [0.055, 0.0], [0.06, 0.015], [0.025, 0.03], [0.012, 0.05]], 14), gold, rx1, -0.295, rz1);
    add(new THREE.CylinderGeometry(0.011, 0.013, 0.11, 8), c.candle || glow, rx1, -0.22, rz1, { cast: false });
    add(new THREE.SphereGeometry(0.036, 10, 8), glow, rx1, -0.145, rz1, { sy: 1.35, cast: false });
    // crystal drops on the ring + inner tier
    add(new THREE.OctahedronGeometry(0.028, 0), crystal, rx1, -0.39, rz1, { sy: 1.5, cast: false });
    add(new THREE.OctahedronGeometry(0.024, 0), crystal, Math.cos(a2) * 0.34, -0.51, Math.sin(a2) * 0.34, { sy: 1.5, cast: false });
    add(new THREE.SphereGeometry(0.03, 9, 7), glow, Math.cos(a2) * 0.34, -0.43, Math.sin(a2) * 0.34, { sy: 1.3, cast: false });
    add(new THREE.OctahedronGeometry(0.02, 0), crystal, Math.cos(a) * 0.44, -0.57, Math.sin(a) * 0.44, { sy: 1.6, cast: false });
  }
  add(new THREE.SphereGeometry(0.085, 14, 12), gold, 0, -0.62, 0, { sy: 1.25 });
  add(new THREE.OctahedronGeometry(0.05, 0), crystal, 0, -0.74, 0, { sy: 1.7, cast: false });
  void glass;
}

function addCeilingRose(b, x, z, H, mat, r = 0.42) {
  // stepped plaster/brass ceiling medallion around a fixture mount (down-facing profile)
  b.add(lathe([[0.0, 0.0], [r, 0.0], [r * 1.04, -0.014], [r * 0.94, -0.034], [r * 0.66, -0.052], [r * 0.34, -0.06], [0.0, -0.062]], 34), mat, { x, y: H, z, cast: false, recv: false });
  b.add(new THREE.TorusGeometry(r * 0.96, 0.017, 7, 34), mat, { x, y: H - 0.038, z, rx: Math.PI / 2, cast: false, recv: false });
  b.add(lathe([[0.0, 0.0], [0.13, 0.0], [0.15, -0.01], [0.12, -0.032], [0.0, -0.036]], 20), mat, { x, y: H - 0.06, z, cast: false, recv: false });
}

function buildCasino(opts) {
  const root = new THREE.Group(); root.name = 'room-casino';
  const M = new MatStore(); const b = new Builder();
  const art = new THREE.Group(); root.add(art);
  const W = ROOM_W, D = ROOM_D, H = ROOM_H;
  const P = {
    gold: M.metal('cas-gold', '#dcae4c', { rough: 0.24, metal: 0.96 }),
    goldGlow: M.metal('cas-goldG', '#f5c368', { rough: 0.28, metal: 0.7, emissive: '#ffb44a', emissiveIntensity: 1.3 }),
    goldCeil: M.metal('cas-goldC', '#b9923f', { rough: 0.58, metal: 0.42 }),
    ceilBeam: M.wood('cas-cbeam', '#2b130d', { seed: 43, repeat: [3, 1], rough: 0.78, normal: 1.0 }),
    dark: M.paint('cas-dark', '#120b09', { rough: 0.5, metal: 0.3 }),
    wood: M.wood('cas-wood', '#431f15', { seed: 31, repeat: [1.5, 1.5], rough: 0.42, normal: 1.3 }),
    woodD: M.wood('cas-woodD', '#29120c', { seed: 33, repeat: [1.5, 1.5], rough: 0.48, normal: 1.3 }),
    woodL: M.wood('cas-woodL', '#6a3520', { seed: 35, repeat: [1.5, 1.5], rough: 0.4, normal: 1.3 }),
    dado: M.wood('cas-dado', '#3c1c13', { seed: 37, repeat: [2, 2], rough: 0.46, normal: 1.1 }),
    panel: M.wood('cas-panel', '#52261a', { seed: 39, repeat: [2, 2], rough: 0.42, normal: 1.1 }),
    frame: M.wood('cas-frame', '#2a120c', { seed: 41, repeat: [2, 2], rough: 0.48, normal: 1.1 }),
    rail: M.wood('cas-rail', '#2b130d', { seed: 43, repeat: [3, 1], rough: 0.4, normal: 1.0 }),
    base: M.wood('cas-base', '#1e0d09', { seed: 45, repeat: [3, 1], rough: 0.46, normal: 1.0 }),
    pil: M.wood('cas-pil', '#3a1a12', { seed: 47, repeat: [2, 2], rough: 0.44, normal: 1.1 }),
    ceil: M.plaster('cas-ceil', '#2a1216', { repeat: [2, 2], rough: 0.95, normal: 0.4 }),
    marble: M.marble('cas-marble', '#332d35', { seed: 51, repeat: [1, 1], rough: 0.22, normal: 1.2, nScale: 0.35, metal: 0.15 }),
    marbleL: M.marble('cas-marbleL', '#5a525e', { seed: 53, repeat: [1, 1], rough: 0.24, normal: 1.2, nScale: 0.35, metal: 0.12 }),
    marbleW: M.marble('cas-marbleW', '#e4dcd0', { seed: 55, repeat: [1, 1], rough: 0.2, normal: 1.0, nScale: 0.3 }),
    velvet: M.plain('cas-velvet', '#7e1220', { rough: 0.95, seed: 15, repeat: [2, 2] }),
    velvetD: M.plain('cas-velvetD', '#560c15', { rough: 0.96, seed: 17, repeat: [2, 2] }),
    glowWarm: M.paint('cas-glowW', '#ffe4b4', { rough: 0.6, emissive: '#ffbc66', emissiveIntensity: 2.9 }),
    glowBulb: M.paint('cas-bulb', '#fff2d4', { rough: 0.3, emissive: '#ffd084', emissiveIntensity: 3.6 }),
    crystal: M.paint('cas-crystal', '#f2f6f8', { rough: 0.05, metal: 0.08, emissive: '#ffe8c0', emissiveIntensity: 0.55, transparent: true, opacity: 0.72 }),
    glass: M.glass('glass', '#d7ecf2', 0.26),
    whisky: M.plain('whisky', '#b25f1c', { rough: 0.12, transparent: true, opacity: 0.86, depthWrite: false }),
    wine: M.plain('wine', '#6e1224', { rough: 0.1, transparent: true, opacity: 0.84, depthWrite: false }),
    book1: M.paint('book1', '#7a2f2a', { rough: 0.85 }), book2: M.paint('book2', '#2e4d63', { rough: 0.85 }),
    book3: M.paint('book3', '#b8964a', { rough: 0.85 }), book4: M.paint('book4', '#e2d8c2', { rough: 0.85 }),
    book5: M.paint('book5', '#274a3c', { rough: 0.85 }),
    matBoard: M.paint('cas-mat', '#2a1a12', { rough: 0.9 }),
    leafA: M.paint('leafA', '#235a37', { rough: 0.5, side: THREE.DoubleSide }),
    leafB: M.paint('leafB', '#337a4a', { rough: 0.5, side: THREE.DoubleSide }),
    trunk: M.paint('trunk', '#4a3626', { rough: 0.85 }),
    soil: M.paint('soil', '#2a1d14', { rough: 0.95 }),
    pot: M.paint('cas-pot', '#b98d3f', { rough: 0.28, metal: 0.82 }),
    rope: M.plain('cas-rope', '#a01f2a', { rough: 0.88, seed: 19 }),
    halo: haloMat('#ffc07a', 0.5),
    mirror: mirrorMat('cas-mirror'),
  };
  const lea = M.leather('cas-lea', '#4c161d', { seed: 21, repeat: [2.2, 2.2], rough: 0.48, normal: 2.2 });
  const leaD = M.leather('cas-leaD', '#2b0c11', { seed: 25, repeat: [2.2, 2.2], rough: 0.46, normal: 2.2 });
  const stitch = M.paint('stitch', '#e2ceaa', { rough: 0.75 });
  const wallMat = M.damask('cas-wall', '#6b1c28', { kind: 'casino', repeat: [5, 2.2], rough: 0.88, normal: 1.1 });
  const S = buildShell(root, b, M, {
    floorFn: () => carpetCanvas('casino'), floorKey: 'carpet|casino', floorRepeat: [5, 4.6], floorRough: 0.95, floorNormal: 1.5, floorNScale: 0.55,
    wallMat, ceilMat: P.ceil,
  });
  const blobRoom = blobMat(0.56);
  const blobFurn = blobMat(0.52);

  // joinery
  for (const side of ['back', 'front', 'left', 'right']) {
    addWainscot(b, S.walls[side], M, { h: 1.02, dado: P.dado, panel: P.panel, frame: P.frame, rail: P.rail, base: P.base, gold: P.gold, bayW: 1.3, inlay: true });
    addCrown(b, S.walls[side], P.rail, P.gold, H);
    wAdd(b, S.walls[side], new THREE.BoxGeometry(S.walls[side].len - 0.2, 0.03, 0.03), P.glowWarm, 0, H - 0.37, 0.035, { cast: false, recv: false });
  }
  for (const side of ['left', 'right']) {
    const T = S.walls[side];
    for (const lx of [-2.6, 0, 2.6]) addPilaster(b, T, { lx, y0: 1.07, H, mat: P.pil, gold: P.gold });
    for (const cx of [-3.9, -1.3, 1.3, 3.9]) { addWallFrame(b, T, P.gold, cx, 1.46, H - 0.48, 2.02); addWallFrame(b, T, P.woodD, cx, 1.58, H - 0.6, 1.8); }
  }
  for (const lx of [-5.42, -2.02, 2.02, 5.42]) addPilaster(b, S.walls.back, { lx, y0: 1.07, H, mat: P.pil, gold: P.gold });
  for (const lx of [-5.42, -2.42, 2.42, 5.42]) addPilaster(b, S.walls.front, { lx, y0: 1.07, H, mat: P.pil, gold: P.gold });

  // ceiling coffers + chandeliers
  addCeilingDetail(b, S, { beamMat: P.ceilBeam, goldMat: P.goldCeil, cols: 4, rows: 2, bulbMat: P.glowBulb, housingMat: P.dark, trimMat: P.goldCeil, spotPair: true, header: true, border: true });
  // ceiling roses under the chandelier mounts (finished junction, no blown-out canopy edge)
  addCeilingRose(b, 0, -2.75, H, P.goldCeil, 0.46);
  addCeilingRose(b, -3.3, -1.15, H, P.goldCeil, 0.36);
  addChandelier(b, M, 0, H - 0.062, -2.75, 1.08, { gold: P.gold, glow: P.glowBulb, crystal: P.crystal, glass: P.glass, candle: P.paperCandle || (P.paperCandle = M.paint('cas-candle', '#f7e3b2', { rough: 0.5, emissive: '#ffe0a0', emissiveIntensity: 1.3 })) });
  addChandelier(b, M, -3.3, H - 0.062, -1.15, 0.72, { gold: P.gold, glow: P.glowBulb, crystal: P.crystal, glass: P.glass, candle: P.paperCandle });

  // rug + floor blobs
  addRug(b, M, { kind: 'casinoRug', w: 7.9, d: 5.9, z: 0.04, fringe: '#e8d2a2', binding: '#2a080c' });
  blob(b, blobRoom, 7.1, 4.8, 0, 0.05, 0.019);

  // columns (fluted shafts, moulded bases & capitals)
  const colPos = [[-3.3, -3.7], [3.3, -3.7], [-4.6, 2.2], [4.6, 2.2]];
  for (const [cx, cz] of colPos) {
    const C = (geo, mat, x, y, z, extra = {}) => b.add(geo, mat, { x: cx + x, y, z: cz + z, rx: extra.rx || 0, ry: extra.ry || 0, rz: extra.rz || 0, sx: extra.sx ?? 1, sy: extra.sy ?? 1, sz: extra.sz ?? 1, cast: extra.cast });
    C(bevelBox(0.84, 0.2, 0.84, 0.04, 0.03, 3, 2), P.marbleL, 0, 0.1, 0);
    C(bevelBox(0.7, 0.12, 0.7, 0.03, 0.02, 3, 2), P.marbleL, 0, 0.27, 0);
    C(lathe([[0.32, 0], [0.35, 0.03], [0.31, 0.07], [0.29, 0.12], [0.27, 0.15]], 32), P.gold, 0, 0.33, 0);
    C(lathe([[0.275, 0], [0.27, 0.2], [0.262, 0.9], [0.252, 1.5], [0.27, 2.05], [0.275, 2.12]], 32), P.marble, 0, 0.47, 0);
    // fluting ribs
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * TAU;
      C(new THREE.CylinderGeometry(0.03, 0.03, 1.95, 8), P.marbleL, Math.cos(a) * 0.252, 1.5, Math.sin(a) * 0.252);
    }
    C(new THREE.TorusGeometry(0.29, 0.028, 8, 30), P.gold, 0, 1.15, 0, { rx: Math.PI / 2 });
    C(new THREE.TorusGeometry(0.3, 0.028, 8, 30), P.gold, 0, 2.24, 0, { rx: Math.PI / 2 });
    C(lathe([[0.28, 0], [0.33, 0.05], [0.36, 0.13], [0.38, 0.16]], 30), P.marbleL, 0, 2.58, 0);
    C(bevelBox(0.62, 0.12, 0.62, 0.03, 0.02, 3, 2), P.marbleL, 0, 2.79, 0);
    C(bevelBox(0.84, 0.11, 0.84, 0.04, 0.025, 3, 2), P.marbleL, 0, 2.91, 0);
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      C(new THREE.SphereGeometry(0.062, 14, 10), P.gold, sx * 0.32, 2.84, sz * 0.32, { sy: 0.85 });
    }
    C(bevelBox(0.74, 0.09, 0.74, 0.03, 0.02, 3, 2), P.marbleL, 0, 3.02, 0);
    blob(b, blobFurn, 1.7, 1.7, cx, cz, 0.019);
  }

  // back wall: sconces on the pilasters, art centred in the bays, mirrors, curtains, console
  for (const sx of [-2.02, 2.02]) addSconce(b, M, { x: sx, y: 2.26, z: -D / 2 + 0.085, ry: 0, goldMat: P.gold, shadeMat: P.glowWarm, haloMat: P.halo, bulbMat: P.glowBulb, crystalMat: P.crystal });
  for (const sx of [-1, 1]) addSconce(b, M, { x: sx * (W / 2 - 0.085), y: 2.26, z: 0, ry: sx * -Math.PI / 2, goldMat: P.gold, shadeMat: P.glowWarm, haloMat: P.halo, bulbMat: P.glowBulb, crystalMat: P.crystal });
  addPicture(art, M, { builder: b, kind: 'sunset', w: 1.0, h: 1.28, x: -3.66, y: 2.15, z: -D / 2 + 0.075, ry: 0, frameMat: P.gold, matMat: P.matBoard, glow: 0.16, profile: 'deco' });
  addPicture(art, M, { builder: b, kind: 'flowers', w: 0.86, h: 1.14, x: 3.66, y: 2.15, z: -D / 2 + 0.075, ry: 0, frameMat: P.gold, matMat: P.matBoard, glow: 0.16, profile: 'deco' });
  addMirror(b, { x: 0, y: 2.16, z: -D / 2 + 0.075, ry: 0, w: 0.96, h: 1.4, frameMat: P.goldGlow, innerMat: P.woodD, mat: P.mirror });
  // side-wall art, each centred in an applied panel bay (pilasters at lx = ±2.6 / 0)
  addPicture(art, M, { builder: b, kind: 'poker', w: 0.8, h: 1.0, x: W / 2 - 0.075, y: 2.2, z: -1.3, ry: -Math.PI / 2, frameMat: P.gold, matMat: P.matBoard, glow: 0.18, profile: 'deco' });
  addPicture(art, M, { builder: b, kind: 'abstract', w: 0.84, h: 1.04, x: -W / 2 + 0.075, y: 2.2, z: 1.3, ry: Math.PI / 2, frameMat: P.gold, matMat: P.matBoard, glow: 0.14, profile: 'deco' });
  addPicture(art, M, { builder: b, kind: 'deco', w: 0.82, h: 1.02, x: -W / 2 + 0.075, y: 2.2, z: -3.9, ry: Math.PI / 2, frameMat: P.gold, matMat: P.matBoard, glow: 0.14, profile: 'deco' });
  addMirror(b, { x: -W / 2 + 0.075, y: 2.2, z: -1.3, ry: Math.PI / 2, w: 0.74, h: 1.04, frameMat: P.goldGlow, innerMat: P.woodD, mat: P.mirror });
  // velvet curtains in the back alcoves (full-height drapes, tie-backs, pelmet)
  for (const cx of [-4.92, 4.92]) {
    const mat = P.velvet, matD = P.velvetD;
    for (const side of [-1, 1]) {
      const cg = curtainGeo(0.52, 2.36, 4, 0.055, 0.35, Math.round(cx * 7 + side));
      b.add(cg, side < 0 ? mat : matD, { x: cx + side * 0.28, y: 0.86, z: -D / 2 + 0.17, ry: 0, cast: true, recv: true });
    }
    // pelmet + rod + finials + tiebacks
    b.add(bevelBox(1.32, 0.16, 0.16, 0.03, 0.02, 3, 2), P.woodD, { x: cx, y: 3.28, z: -D / 2 + 0.17 });
    b.add(new THREE.BoxGeometry(1.24, 0.03, 0.03), P.gold, { x: cx, y: 3.2, z: -D / 2 + 0.24 });
    b.add(lathe([[0.0, 0], [0.05, 0.02], [0.075, 0.09], [0.02, 0.14]], 12), P.gold, { x: cx - 0.68, y: 3.3, z: -D / 2 + 0.17, rz: Math.PI / 2 });
    b.add(lathe([[0.0, 0], [0.05, 0.02], [0.075, 0.09], [0.02, 0.14]], 12), P.gold, { x: cx + 0.68, y: 3.3, z: -D / 2 + 0.17, rz: -Math.PI / 2 });
    b.add(new THREE.TorusGeometry(0.27, 0.02, 8, 20, Math.PI), P.gold, { x: cx, y: 1.58, z: -D / 2 + 0.235, rx: Math.PI / 2 });
    blob(b, blobFurn, 1.5, 0.8, cx, -D / 2 + 0.4, 0.019);
  }
  // back-right console with bottles + glasses
  {
    const cx = 3.38, cz = -D / 2 + 0.34, w = 1.6;
    b.add(bevelBox(w, 0.6, 0.46, 0.03, 0.02, 3, 2), P.wood, { x: cx, y: 0.5, z: cz });
    b.add(bevelBox(w + 0.08, 0.05, 0.52, 0.02, 0.014, 3, 2), P.marbleW, { x: cx, y: 0.83, z: cz });
    for (const dx of [-0.55, 0, 0.55]) {
      b.add(bevelBox(0.5, 0.44, 0.03, 0.02, 0.014, 2, 2), P.woodL, { x: cx + dx, y: 0.5, z: cz + 0.235 });
      b.add(new THREE.SphereGeometry(0.022, 10, 8), P.gold, { x: cx + dx, y: 0.5, z: cz + 0.27 });
    }
    for (const [lx, lz] of [[-w / 2 + 0.12, 0.14], [w / 2 - 0.12, 0.14], [-w / 2 + 0.12, -0.14], [w / 2 - 0.12, -0.14]]) b.add(lathe([[0.022, 0], [0.04, 0.02], [0.026, 0.08], [0.038, 0.16]], 12), P.gold, { x: cx + lx, y: 0.02, z: cz + lz });
    const cols = ['#3f8f6a', '#c98a3a', '#8a3a4a', '#3a6ac9', '#c9c2a8', '#5d3a8a'];
    for (let i = 0; i < 6; i++) {
      addBottle(b, M, { x: cx - 0.6 + i * 0.22, y: 0.858, z: cz - 0.02, h: 0.3 + (i % 3) * 0.03, mat: M.plain('cas-bot' + (i % cols.length), cols[i % cols.length], { rough: 0.15, metal: 0.05, emissive: cols[i % cols.length], emissiveIntensity: 0.24 }), labelMat: P.matBoard, capMat: P.gold });
    }
    addGlass(b, M, { kind: 'coupe', x: cx + 0.62, y: 0.858, z: cz + 0.05, mat: P.glass, liquidMat: P.wine });
    addGlass(b, M, { kind: 'tumbler', x: cx - 0.72, y: 0.858, z: cz + 0.06, mat: P.glass, liquidMat: P.whisky });
    blob(b, blobFurn, 2.1, 0.8, cx, cz + 0.05, 0.018);
  }

  // urns on plinths (back) + palms in urns
  for (const px of [-1.9, 1.9]) {
    b.add(bevelBox(0.46, 0.9, 0.46, 0.04, 0.02, 3, 2), P.marbleL, { x: px, y: 0.46, z: -D / 2 + 0.85 });
    b.add(bevelBox(0.54, 0.055, 0.54, 0.02, 0.016, 3, 2), P.gold, { x: px, y: 0.94, z: -D / 2 + 0.85 });
    b.add(bevelBox(0.54, 0.05, 0.54, 0.02, 0.016, 3, 2), P.gold, { x: px, y: 0.03, z: -D / 2 + 0.85 });
    b.add(lathe([[0.0, 0], [0.14, 0], [0.21, 0.09], [0.19, 0.26], [0.12, 0.36], [0.16, 0.42], [0.19, 0.45], [0.17, 0.47]], 24), P.gold, { x: px, y: 0.975, z: -D / 2 + 0.85 });
    b.add(new THREE.TorusGeometry(0.09, 0.022, 8, 20, Math.PI), P.gold, { x: px - 0.14, y: 1.32, z: -D / 2 + 0.85, rz: Math.PI / 2, ry: 0.2 });
    b.add(new THREE.TorusGeometry(0.09, 0.022, 8, 20, Math.PI), P.gold, { x: px + 0.14, y: 1.32, z: -D / 2 + 0.85, rz: -Math.PI / 2, ry: -0.2 });
    b.add(new THREE.SphereGeometry(0.055, 12, 10), P.gold, { x: px, y: 1.5, z: -D / 2 + 0.85 });
    blob(b, blobFurn, 1.05, 1.05, px, -D / 2 + 0.85, 0.019);
  }
  const leafA = P.leafA, leafB = P.leafB;
  for (const [px, pz, s] of [[-3.3, -3.0, 1.3], [3.3, -3.0, 1.3], [-4.65, 2.95, 1.05], [4.65, 2.95, 1.05]]) {
    addPlant(b, M, { x: px, z: pz, y: 0, s, style: 'palm', leafA, leafB, potMat: P.marbleL, rimMat: P.gold, soilMat: P.soil, trunk: P.trunk, leafScale: 1.25 });
    blob(b, blobFurn, 1.5 * s, 1.5 * s, px, pz, 0.019);
  }
  // velvet rope stanchions near the front columns
  for (const px of [-4.6, 4.6]) {
    for (const pz of [1.45, 3.05]) {
      b.add(lathe([[0.0, 0], [0.22, 0], [0.23, 0.02], [0.18, 0.05], [0.07, 0.08], [0.04, 0.12], [0.032, 0.55], [0.05, 0.9], [0.035, 0.98]], 20), P.gold, { x: px, y: 0, z: pz });
      b.add(new THREE.SphereGeometry(0.062, 14, 12), P.gold, { x: px, y: 1.05, z: pz });
      blob(b, blobFurn, 0.72, 0.72, px, pz, 0.019);
    }
    const pts = [new THREE.Vector3(px, 0.94, 1.5), new THREE.Vector3(px, 0.66, 2.25), new THREE.Vector3(px, 0.94, 3.0)];
    b.add(tube(pts, 0.032, 10, { tubular: 24 }), P.rope, {});
    // tassels
    for (const tz of [1.5, 3.0]) b.add(lathe([[0.0, 0], [0.035, 0.01], [0.05, 0.06], [0.03, 0.11], [0.0, 0.12]], 12), P.rope, { x: px, y: 0.84, z: tz });
  }
  // roulette table prop (back-left, improved)
  {
    const rx = -2.35, rz = -D / 2 + 1.55;
    const R = (geo, mat, lx, ly, lz, extra = {}) => b.add(geo, mat, { x: rx + lx, y: ly, z: rz + lz, rx: extra.rx || 0, ry: extra.ry || 0, rz: extra.rz || 0, sx: extra.sx ?? 1, sy: extra.sy ?? 1, sz: extra.sz ?? 1, cast: extra.cast });
    R(bevelBox(1.3, 0.78, 0.8, 0.04, 0.02, 3, 2), P.wood, 0, 0.42, 0);
    R(bevelBox(1.38, 0.07, 0.88, 0.03, 0.016, 3, 2), P.woodD, 0, 0.86, 0);
    R(new THREE.BoxGeometry(1.22, 0.03, 0.72), M.paint('cas-baize', '#1c5a3c', { rough: 0.92 }), 0, 0.9, 0, { cast: false });
    // bowl + turret
    R(lathe([[0.0, 0], [0.42, 0], [0.46, 0.025], [0.44, 0.07], [0.36, 0.095], [0.14, 0.075], [0.0, 0.06]], 36), P.woodL, 0.08, 0.905, 0);
    R(new THREE.TorusGeometry(0.43, 0.032, 8, 36), P.woodD, 0.08, 0.975, 0, { rx: Math.PI / 2 });
    // numbered pockets
    for (let i = 0; i < 37; i++) {
      const a = (i / 37) * TAU;
      R(new THREE.BoxGeometry(0.048, 0.012, 0.055), i % 2 ? P.dark : M.paint('cas-red', '#b8282e', { rough: 0.55 }), 0.08 + Math.cos(a) * 0.3, 0.985, Math.sin(a) * 0.3, { ry: -a });
      R(new THREE.BoxGeometry(0.012, 0.05, 0.05), P.woodD, 0.08 + Math.cos(a) * 0.335, 1.0, Math.sin(a) * 0.335, { ry: -a });
    }
    R(lathe([[0.0, 0], [0.12, 0], [0.1, 0.04], [0.05, 0.09], [0.08, 0.14], [0.04, 0.2], [0.025, 0.24], [0.03, 0.28]], 20), P.gold, 0.08, 0.98, 0);
    R(new THREE.SphereGeometry(0.05, 14, 10), P.gold, 0.08, 1.29, 0);
    // chip stacks
    const chipCols = ['#c93a36', '#2f8d5b', '#26282d', '#d8a536', '#c9302c'];
    for (const [cx2, cz2, ci] of [[-0.45, 0.24, 0], [-0.33, 0.29, 1], [-0.5, 0.08, 2], [0.52, 0.27, 3], [-0.28, 0.1, 4]]) {
      const cm = M.plain('cas-chip' + ci, chipCols[ci], { rough: 0.42, metal: 0.05 });
      for (let k = 0; k < 5 + ci; k++) R(new THREE.CylinderGeometry(0.036, 0.036, 0.013, 18), cm, cx2, 0.925 + k * 0.0135, cz2);
    }
    blob(b, blobFurn, 1.9, 1.35, rx, rz, 0.019);
  }

  // art on the front wall (reverse / low director cuts)
  addPicture(art, M, { builder: b, kind: 'deco', w: 1.0, h: 1.15, x: -3.9, y: 2.14, z: D / 2 - 0.075, ry: Math.PI, frameMat: P.gold, matMat: P.matBoard, glow: 0.15, profile: 'deco' });
  addPicture(art, M, { builder: b, kind: 'sunset', w: 1.05, h: 1.25, x: 0, y: 2.14, z: D / 2 - 0.075, ry: Math.PI, frameMat: P.gold, matMat: P.matBoard, glow: 0.15, profile: 'deco' });
  addPicture(art, M, { builder: b, kind: 'poker', w: 0.95, h: 1.2, x: 3.9, y: 2.14, z: D / 2 - 0.075, ry: Math.PI, frameMat: P.gold, matMat: P.matBoard, glow: 0.18, profile: 'deco' });

  // ---------------------------------------------------------------- lighting
  const hemi = new THREE.HemisphereLight('#ffe1c8', '#3a181c', 0.54); root.add(hemi);
  const key = keySpot(root, '#ffe7c8', 25, [0, 3.24, 0.62], [0, 0.8, -0.1], opts);
  const fill = fillSpot(root, '#ffdcb8', 8.0, [0.8, 4.6, 3.3], [0, 0.9, 0.0]);
  const chLight = pLight(root, '#ffcf8e', 3.8, 10.5, 0, 2.15, -2.55, 1.7);
  const sconceL = pLight(root, '#ffc27c', 2.3, 8, -2.02, 2.46, -D / 2 + 0.9, 1.6);
  const sconceC = pLight(root, '#ffc27c', 1.3, 7, 0, 2.5, -D / 2 + 1.0, 1.6);
  const sconceR = pLight(root, '#ffc27c', 2.3, 8, 2.02, 2.46, -D / 2 + 0.9, 1.6);
  const sideL = pLight(root, '#ffb35e', 2.2, 8.5, -W / 2 + 1.0, 2.4, 0, 1.7);
  const sideR = pLight(root, '#ffb35e', 2.2, 8.5, W / 2 - 1.0, 2.4, 0, 1.7);
  const frontFill = pLight(root, '#ffe2c2', 4.2, 13, 0, 3.0, 1.8, 1.5);
  const lights = [key, fill, chLight, sconceL, sconceC, sconceR, sideL, sideR, frontFill];
  let ch2 = -1;
  return finish(root, b, lights, key, () => {
    const t = performance.now() * 0.001;
    chLight.intensity = 3.8 + Math.sin(t * 5.1) * 0.12;
    sconceL.intensity = 2.3 + Math.sin(t * 6.3) * 0.1; sconceC.intensity = 1.3 + Math.sin(t * 7.7 + 1) * 0.06; sconceR.intensity = 2.3 + Math.sin(t * 5.9 + 2) * 0.1;
    void ch2;
  });
}

// =============================================================== APARTMENT ===
function brickCanvas() {
  const { c, ctx } = mkCanvas(512, 512);
  ctx.fillStyle = '#3a2a22'; ctx.fillRect(0, 0, 512, 512);
  const rows = 8, bh = 512 / rows;
  let s = 77; const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  for (let r = 0; r < rows; r++) {
    const off = (r % 2) * 60;
    for (let x = -64 + off; x < 512; x += 120) {
      const col = 90 + Math.floor(rnd() * 50), g = col - 26, b2 = col - 36;
      ctx.fillStyle = `rgb(${col + 28},${g + 10},${b2})`;
      ctx.fillRect(x + 3, r * bh + 3, 114, bh - 6);
      ctx.fillStyle = 'rgba(255,220,190,0.10)'; ctx.fillRect(x + 3, r * bh + 3, 114, 4);
      ctx.fillStyle = 'rgba(0,0,0,0.22)'; ctx.fillRect(x + 3, r * bh + bh - 9, 114, 5);
      for (let k = 0; k < 24; k++) { ctx.fillStyle = rnd() < 0.5 ? 'rgba(0,0,0,0.12)' : 'rgba(255,220,190,0.08)'; ctx.fillRect(x + 3 + rnd() * 110, r * bh + 3 + rnd() * (bh - 8), 2 + rnd() * 4, 2 + rnd() * 3); }
    }
  }
  return c;
}

function buildApartment(opts) {
  const root = new THREE.Group(); root.name = 'room-apartment';
  const M = new MatStore(); const b = new Builder();
  const art = new THREE.Group(); root.add(art);
  const W = ROOM_W, D = ROOM_D, H = ROOM_H;
  const P = {
    gold: M.metal('apt-gold', '#cfa64e', { rough: 0.26, metal: 0.94 }),
    brass: M.metal('apt-brass', '#c9a24a', { rough: 0.3, metal: 0.88 }),
    brassCeil: M.metal('apt-brassC', '#b08b45', { rough: 0.62, metal: 0.38 }),
    ceilBeam: M.wood('apt-cbeam', '#5a3a20', { seed: 65, repeat: [2.4, 1], rough: 0.76, normal: 1.2 }),
    lampGlass: M.paint('apt-lampG', '#fff3dd', { rough: 0.42, emissive: '#ffdaa0', emissiveIntensity: 1.15 }),
    chrome: M.metal('apt-chrome', '#c9cdd2', { rough: 0.18, metal: 0.95 }),
    dark: M.paint('apt-dark', '#1a1512', { rough: 0.5, metal: 0.3 }),
    wood: M.wood('apt-wood', '#6b4527', { seed: 61, repeat: [1.4, 1.4], rough: 0.46, normal: 1.3 }),
    woodD: M.wood('apt-woodD', '#4a2e18', { seed: 63, repeat: [1.4, 1.4], rough: 0.5, normal: 1.3 }),
    woodL: M.wood('apt-woodL', '#8d5f36', { seed: 65, repeat: [1.4, 1.4], rough: 0.42, normal: 1.3 }),
    trim: M.paint('apt-trim', '#f0e6d2', { rough: 0.55, metal: 0.01 }),
    wains: M.paint('apt-wains', '#e7dcc6', { rough: 0.55 }),
    wpanel: M.paint('apt-wpanel', '#efe6d3', { rough: 0.5 }),
    wframe: M.paint('apt-wframe', '#d9ccb2', { rough: 0.55 }),
    ceil: M.plaster('apt-ceil', '#ece0c8', { repeat: [2, 2], rough: 0.95, normal: 0.4 }),
    marbleW: M.marble('apt-marbleW', '#e8e0d2', { seed: 71, repeat: [1, 1], rough: 0.24, normal: 1.0, nScale: 0.3 }),
    marbleD: M.marble('apt-marbleD', '#3a3c40', { seed: 73, repeat: [1, 1], rough: 0.26, normal: 1.0, nScale: 0.3, metal: 0.1 }),
    brick: M.tex('apt-brick', { map: brickCanvas, mapKey: 'brick', repeat: [2, 2], rough: 0.92, metal: 0, normal: 1.4, nScale: 0.5 }),
    kitchen: M.paint('apt-kitchen', '#d8cdb6', { rough: 0.5 }),
    counter: M.paint('apt-counter', '#34373c', { rough: 0.26, metal: 0.15 }),
    firebox: M.paint('apt-firebox', '#0e0a08', { rough: 0.95 }),
    ember: M.paint('apt-ember', '#ff7a22', { rough: 0.6, emissive: '#ff6a1a', emissiveIntensity: 2.6 }),
    log: M.paint('apt-log', '#2a1a12', { rough: 0.92 }),
    glowWarm: M.paint('apt-glowW', '#ffe8c4', { rough: 0.6, emissive: '#ffbe72', emissiveIntensity: 2.8 }),
    glowBulb: M.paint('apt-bulb', '#fff3d8', { rough: 0.3, emissive: '#ffd48a', emissiveIntensity: 3.5 }),
    shade: M.paint('apt-shade', '#f6e3bd', { rough: 0.8, emissive: '#ffb866', emissiveIntensity: 1.5, side: THREE.DoubleSide }),
    glass: M.glass('glass', '#d7ecf2', 0.26),
    whisky: M.plain('whisky', '#b25f1c', { rough: 0.12, transparent: true, opacity: 0.86, depthWrite: false }),
    wine: M.plain('wine', '#6e1224', { rough: 0.1, transparent: true, opacity: 0.84, depthWrite: false }),
    book1: M.paint('book1', '#8a3b30', { rough: 0.85 }), book2: M.paint('book2', '#2e4a6a', { rough: 0.85 }),
    book3: M.paint('book3', '#c9b26a', { rough: 0.85 }), book4: M.paint('book4', '#e2d8c2', { rough: 0.85 }),
    book5: M.paint('book5', '#274a3c', { rough: 0.85 }),
    matBoard: M.paint('apt-mat', '#efe9dc', { rough: 0.9 }),
    leafA: M.paint('leafA', '#2c6a40', { rough: 0.52, side: THREE.DoubleSide }),
    leafB: M.paint('leafB', '#3f8a52', { rough: 0.52, side: THREE.DoubleSide }),
    trunk: M.paint('trunk', '#4a3626', { rough: 0.85 }),
    soil: M.paint('soil', '#2a1d14', { rough: 0.95 }),
    pot: M.paint('apt-pot', '#b8613d', { rough: 0.78 }),
    potT: M.paint('apt-potT', '#2f6b70', { rough: 0.45 }),
    windowFrame: M.wood('apt-win', '#e9dfca', { seed: 75, repeat: [1, 1], rough: 0.5, normal: 0.9 }),
    curtain: M.plain('apt-curtain', '#a64f38', { rough: 0.95, seed: 13, repeat: [2, 2], side: THREE.DoubleSide }),
    curtainD: M.plain('apt-curtainD', '#7f3a29', { rough: 0.95, seed: 15, repeat: [2, 2], side: THREE.DoubleSide }),
    blind: M.wood('apt-blind', '#b98a55', { seed: 77, repeat: [2, 1], rough: 0.55, normal: 0.8 }),
    bowl: M.paint('apt-bowl', '#3a6f74', { rough: 0.32 }),
    glowCoals: M.paint('apt-coals', '#5a2a1a', { rough: 0.9 }),
    steel: M.metal('apt-steel', '#a7afb4', { rough: 0.25, metal: 0.9 }),
  };
  const lea = M.leather('apt-lea', '#4b3325', { seed: 31, repeat: [2.2, 2.2], rough: 0.5, normal: 2.2 });
  const leaL = M.leather('apt-leaL', '#6b4c37', { seed: 35, repeat: [2.2, 2.2], rough: 0.52, normal: 2.2 });
  const stitch = M.paint('stitch', '#e8d9bc', { rough: 0.75 });
  const wallMat = M.plaster('apt-wall', '#e3d3b2', { repeat: [3, 1.6], rough: 0.92, normal: 0.8, nScale: 0.3 });
  const S = buildShell(root, b, M, {
    floorFn: () => woodFloorTexture('#a46f3f', '#7a4d29', 8, 3), floorKey: 'aptwoodfloor', floorRepeat: [7.5, 7.0], floorRough: 0.42, floorNormal: 2.4, floorNScale: 0.8,
    wallMat, ceilMat: P.ceil,
  });
  const blobRoom = blobMat(0.55);
  const blobFurn = blobMat(0.5);

  // joinery
  for (const side of ['back', 'front', 'left', 'right']) {
    addWainscot(b, S.walls[side], M, { h: 1.04, dado: P.wains, panel: P.wpanel, frame: P.wframe, rail: P.trim, base: P.trim, bayW: side === 'back' || side === 'front' ? 1.45 : 1.4 });
    addCrown(b, S.walls[side], P.trim, null, H);
  }
  for (const side of ['left', 'right', 'front']) {
    const T = S.walls[side];
    const bays = side === 'front' ? [-4.4, -2.2, 0, 2.2, 4.4] : [-3.9, -1.3, 1.3, 3.9];
    for (const cx of bays) addWallFrame(b, T, P.wframe, cx, 1.46, H - 0.46, side === 'front' ? 1.9 : 2.1);
  }
  addWallFrame(b, S.walls.back, P.wframe, 1.75, 1.46, H - 0.46, 1.9);
  addWallFrame(b, S.walls.back, P.wframe, 3.85, 1.46, H - 0.46, 1.9);

  // timber coffered ceiling (far half; cameras above the ceiling plane look through it) framed as a finished tray
  addCeilingDetail(b, S, { beamMat: P.ceilBeam, goldMat: P.brassCeil, cols: 3, rows: 2, bulbMat: P.glowBulb, housingMat: P.dark, trimMat: P.brassCeil, spots: true, rosette: false, spotPair: false, header: true, border: true });
  // flush ceiling lamp on a brass canopy: opal glass dome with a soft (non-blown) glow
  b.add(lathe([[0.0, 0.0], [0.46, 0.0], [0.47, -0.02], [0.44, -0.042], [0.40, -0.046]], 30), P.brassCeil, { x: 0, y: H, z: -2.0, cast: false, recv: false });
  b.add(lathe([[0.0, -0.002], [0.40, -0.002], [0.41, -0.024], [0.34, -0.068], [0.24, -0.098], [0.12, -0.112], [0.0, -0.114]], 30), P.lampGlass, { x: 0, y: H - 0.045, z: -2.0, cast: false, recv: false });
  b.add(new THREE.TorusGeometry(0.438, 0.014, 8, 34), P.brassCeil, { x: 0, y: H - 0.046, z: -2.0, rx: Math.PI / 2, cast: false });

  // rug + blobs
  addRug(b, M, { kind: 'apartment', w: 7.2, d: 5.2, z: 0.05, fringe: '#ecdcc0', binding: '#3a2418' });
  blob(b, blobRoom, 6.6, 4.4, 0, 0.05, 0.019);

  // ------------------------------------------------------------ back wall: window, curtains, console, art
  {
    const wx = -1.95, wy = 1.98, ww = 2.3, wh = 1.55, zb = -D / 2;
    // emissive window glass: separate mesh (needs emissiveMap = map)
    const wtex = makeTex(windowCanvas('night', 384, 512));
    const wmat = new THREE.MeshStandardMaterial({ map: wtex, roughness: 0.75, emissive: '#ffd9a0', emissiveMap: wtex, emissiveIntensity: 0.85 });
    const wp = new THREE.Mesh(new THREE.PlaneGeometry(ww, wh), wmat); wp.position.set(wx, wy, zb + 0.065); art.add(wp);
    // reveal / casing
    wAdd(b, S.walls.back, bevelBox(ww + 0.3, 0.12, 0.18, 0.02, 0.018, 3, 2), P.windowFrame, wx, wy + wh / 2 + 0.1, 0.09, { cast: false });
    wAdd(b, S.walls.back, bevelBox(ww + 0.4, 0.1, 0.24, 0.02, 0.016, 3, 2), P.windowFrame, wx, wy - wh / 2 - 0.08, 0.12, { cast: false });
    wAdd(b, S.walls.back, bevelBox(0.12, wh + 0.18, 0.18, 0.02, 0.016, 3, 2), P.windowFrame, wx - ww / 2 - 0.08, wy, 0.09, { cast: false });
    wAdd(b, S.walls.back, bevelBox(0.12, wh + 0.18, 0.18, 0.02, 0.016, 3, 2), P.windowFrame, wx + ww / 2 + 0.08, wy, 0.09, { cast: false });
    // muntins
    wAdd(b, S.walls.back, new THREE.BoxGeometry(0.045, wh, 0.05), P.windowFrame, wx, wy, 0.085, { cast: false });
    wAdd(b, S.walls.back, new THREE.BoxGeometry(ww, 0.045, 0.05), P.windowFrame, wx, wy, 0.085, { cast: false });
    // venetian blind slats (3D) across the top 2/3
    for (let i = 0; i < 22; i++) wAdd(b, S.walls.back, new THREE.BoxGeometry(ww - 0.06, 0.012, 0.04), P.blind, wx, wy + wh / 2 - 0.08 - i * 0.058, 0.13, { rx: 0.45, cast: false });
    wAdd(b, S.walls.back, bevelBox(ww + 0.1, 0.05, 0.07, 0.015, 0.012, 2, 1), P.woodD, wx, wy + wh / 2 + 0.02, 0.13, { cast: false });
    // curtain rod + rings + finials + full-height drapes
    wAdd(b, S.walls.back, new THREE.CylinderGeometry(0.024, 0.024, ww + 1.0, 12), P.woodD, wx, wy + wh / 2 + 0.24, 0.22, { rz: Math.PI / 2, cast: false });
    for (const sx of [-1, 1]) {
      wAdd(b, S.walls.back, lathe([[0.0, 0], [0.045, 0.02], [0.06, 0.08], [0.02, 0.12]], 12), P.brass, wx + sx * (ww / 2 + 0.5), wy + wh / 2 + 0.24, 0.22, { rz: sx > 0 ? -Math.PI / 2 : Math.PI / 2, cast: false });
      for (const side of [-1, 1]) {
        const cg = curtainGeo(0.58, 2.5, 4, 0.065, 0.32, Math.round(wx * 5 + side * 3 + sx));
        b.add(cg, side < 0 ? P.curtain : P.curtainD, { x: wx + sx * (ww / 2 + 0.02 + side * 0.3), y: 0.62, z: zb + 0.2, cast: true, recv: true });
      }
      // rings
      for (let k = 0; k < 5; k++) wAdd(b, S.walls.back, new THREE.TorusGeometry(0.034, 0.006, 5, 14), P.brass, wx + sx * (ww / 2 + 0.05 + k * 0.1), wy + wh / 2 + 0.24, 0.22, { cast: false });
      // tie-backs
      wAdd(b, S.walls.back, bevelBox(0.66, 0.09, 0.26, 0.03, 0.02, 3, 1), P.gold, wx + sx * (ww / 2 + 0.3), 0.82, 0.23, { cast: false });
    }
    // sill plants
    b.add(lathe([[0.0, 0], [0.085, 0], [0.095, 0.03], [0.07, 0.07], [0.085, 0.1], [0.08, 0.14], [0.07, 0.16]], 16), P.pot, { x: wx - 0.72, y: wy - wh / 2 + 0.04, z: zb + 0.16 });
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * TAU, lx = wx - 0.72 + Math.cos(a) * 0.06, lz = zb + 0.16 + Math.sin(a) * 0.05;
      b.add(new THREE.SphereGeometry(0.085, 10, 8), i % 2 ? P.leafA : P.leafB, { x: lx, y: wy - wh / 2 + 0.24 + (i % 2) * 0.04, z: lz, sx: 0.5, sy: 1.25, sz: 0.34, rz: Math.cos(a) * 0.7, cast: false });
    }
    // console sideboard
    const cx = wx, cz = zb + 0.38, cw = 2.5;
    b.add(bevelBox(cw, 0.66, 0.5, 0.03, 0.02, 3, 2), P.wood, { x: cx, y: 0.44, z: cz });
    b.add(bevelBox(cw + 0.1, 0.055, 0.58, 0.02, 0.016, 3, 2), P.woodL, { x: cx, y: 0.8, z: cz });
    b.add(bevelBox(cw - 0.06, 0.08, 0.44, 0.02, 0.01, 2, 1), P.woodD, { x: cx, y: 0.08, z: cz });
    for (const dx of [-0.8, 0, 0.8]) {
      b.add(bevelBox(0.72, 0.52, 0.03, 0.02, 0.014, 2, 2), P.woodL, { x: cx + dx, y: 0.44, z: cz + 0.255 });
      b.add(bevelBox(0.62, 0.42, 0.02, 0.02, 0.008, 2, 1), P.wood, { x: cx + dx, y: 0.44, z: cz + 0.275 });
      b.add(new THREE.SphereGeometry(0.022, 10, 8), P.brass, { x: cx + dx, y: 0.44, z: cz + 0.295 });
    }
    // lamp on console
    b.add(lathe([[0.0, 0], [0.09, 0], [0.12, 0.03], [0.07, 0.07], [0.04, 0.12], [0.025, 0.3], [0.02, 0.45]], 18), P.marbleD, { x: cx - 0.86, y: 0.83, z: cz + 0.02 });
    b.add(new THREE.CylinderGeometry(0.013, 0.013, 0.2, 8), P.brass, { x: cx - 0.86, y: 1.36, z: cz + 0.02 });
    b.add(lathe([[0.13, 0], [0.2, 0.02], [0.145, 0.24], [0.13, 0.27]], 24), P.shade, { x: cx - 0.86, y: 1.42, z: cz + 0.02, cast: false });
    b.add(new THREE.SphereGeometry(0.035, 10, 8), P.glowBulb, { x: cx - 0.86, y: 1.57, z: cz + 0.02, cast: false });
    // vase + books + candle
    addVase(b, M, { x: cx - 0.2, y: 0.83, z: cz + 0.02, mat: M.paint('apt-vase', '#2f6b70', { rough: 0.25, metal: 0.05 }), s: 1.15, prof: [[0, 0], [0.1, 0], [0.13, 0.04], [0.165, 0.16], [0.13, 0.28], [0.075, 0.34], [0.09, 0.38], [0.08, 0.4], [0.06, 0.39]] });
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * TAU, bx = cx - 0.2 + Math.cos(a) * 0.03, bz = cz + 0.02 + Math.sin(a) * 0.03;
      b.add(new THREE.CylinderGeometry(0.007, 0.007, 0.34, 5), P.trunk, { x: bx + Math.cos(a) * 0.05, y: 1.28, z: bz + Math.sin(a) * 0.04, rz: -Math.cos(a) * 0.28, rx: Math.sin(a) * 0.28, cast: false });
      b.add(new THREE.SphereGeometry(0.045, 10, 8), M.paint('apt-flower' + (i % 3), ['#e27fa3', '#e0b23c', '#ece6d8'][i % 3], { rough: 0.7 }), { x: bx + Math.cos(a) * 0.14, y: 1.46, z: bz + Math.sin(a) * 0.12, sy: 0.85 });
    }
    addBooksStack(b, M, { x: cx + 0.28, y: 0.83, z: cz + 0.02, n: 3, ry: -0.1, mats: [P.book1, P.book2, P.book3] });
    addCandlestick(b, M, { x: cx + 0.62, y: 0.83, z: cz - 0.05, s: 0.92, mat: P.brass, candleMat: P.book4 });
    blob(b, blobFurn, 3.2, 1.2, cx, cz + 0.06, 0.019);
  }
  addPicture(art, M, { builder: b, kind: 'poker', w: 0.86, h: 1.06, x: 1.05, y: 2.08, z: -D / 2 + 0.08, ry: 0, frameMat: P.woodD, matMat: P.matBoard, glow: 0.14 });
  addPicture(art, M, { builder: b, kind: 'sunset', w: 0.82, h: 1.02, x: 2.42, y: 2.02, z: -D / 2 + 0.08, ry: 0, frameMat: P.woodD, matMat: P.matBoard, glow: 0.14 });
  addPicture(art, M, { builder: b, kind: 'flowers', w: 0.56, h: 0.7, x: 3.42, y: 2.12, z: -D / 2 + 0.08, ry: 0, frameMat: P.woodD, matMat: P.matBoard, glow: 0.13 });
  // front wall art (reverse / low director cuts)
  addPicture(art, M, { builder: b, kind: 'deco', w: 1.0, h: 1.22, x: -2.2, y: 2.1, z: D / 2 - 0.08, ry: Math.PI, frameMat: P.woodD, matMat: P.matBoard, glow: 0.13 });
  addPicture(art, M, { builder: b, kind: 'sea', w: 1.24, h: 0.86, x: 0, y: 2.12, z: D / 2 - 0.08, ry: Math.PI, frameMat: P.woodD, matMat: P.matBoard, glow: 0.13 });
  addPicture(art, M, { builder: b, kind: 'abstract', w: 0.62, h: 0.8, x: 2.2, y: 2.1, z: D / 2 - 0.08, ry: Math.PI, frameMat: P.woodD, matMat: P.matBoard, glow: 0.13 });

  // ------------------------------------------------------------ kitchen bar (back-right)
  {
    const kx = 3.95, zb = -D / 2, kw = 2.4;
    b.add(bevelBox(kw, 0.86, 0.72, 0.03, 0.02, 3, 2), P.kitchen, { x: kx, y: 0.45, z: zb + 0.4 });
    b.add(bevelBox(kw + 0.14, 0.06, 0.86, 0.02, 0.016, 3, 2), P.counter, { x: kx, y: 0.915, z: zb + 0.42 });
    for (const dx of [-0.78, 0, 0.78]) {
      b.add(bevelBox(0.7, 0.68, 0.03, 0.02, 0.014, 2, 2), P.kitchen, { x: kx + dx, y: 0.44, z: zb + 0.77 });
      b.add(bevelBox(0.58, 0.54, 0.02, 0.02, 0.01, 2, 1), P.wains, { x: kx + dx, y: 0.44, z: zb + 0.79 });
      b.add(new THREE.CylinderGeometry(0.012, 0.012, 0.16, 10), P.brass, { x: kx + dx + 0.24, y: 0.62, z: zb + 0.81, rz: Math.PI / 2 });
      b.add(new THREE.SphereGeometry(0.018, 8, 8), P.brass, { x: kx + dx - 0.24, y: 0.62, z: zb + 0.81 });
    }
    // upper cabinets with frames
    b.add(bevelBox(kw - 0.3, 0.72, 0.34, 0.03, 0.02, 3, 2), P.kitchen, { x: kx - 0.12, y: 2.25, z: zb + 0.19 });
    for (const dx of [-0.68, 0, 0.68]) {
      b.add(bevelBox(0.6, 0.64, 0.02, 0.02, 0.012, 2, 2), P.wains, { x: kx - 0.12 + dx, y: 2.25, z: zb + 0.365 });
      b.add(bevelBox(0.48, 0.52, 0.02, 0.02, 0.008, 2, 1), P.kitchen, { x: kx - 0.12 + dx, y: 2.25, z: zb + 0.375 });
      b.add(new THREE.SphereGeometry(0.02, 8, 8), P.brass, { x: kx - 0.12 + dx + 0.2, y: 2.25, z: zb + 0.395 });
    }
    // splashback strip between the counter and the wall cabinets
    b.add(new THREE.BoxGeometry(kw, 0.86, 0.02), P.wpanel, { x: kx, y: 1.38, z: zb + 0.045, cast: false });
    // under-cabinet trim + warm task-light strip
    b.add(bevelBox(kw - 0.26, 0.045, 0.38, 0.02, 0.012, 2, 1), P.wood, { x: kx - 0.12, y: 1.885, z: zb + 0.2, cast: false });
    b.add(new THREE.BoxGeometry(kw - 0.4, 0.014, 0.03), P.glowWarm, { x: kx - 0.12, y: 1.86, z: zb + 0.325, cast: false, recv: false });
    // sink + tap
    b.add(bevelBox(0.56, 0.02, 0.4, 0.02, 0.004, 2, 1), P.dark, { x: kx - 0.5, y: 0.948, z: zb + 0.42, cast: false });
    const tapPts = [new THREE.Vector3(kx - 0.5, 0.95, zb + 0.22), new THREE.Vector3(kx - 0.5, 1.16, zb + 0.22), new THREE.Vector3(kx - 0.5, 1.22, zb + 0.28), new THREE.Vector3(kx - 0.5, 1.16, zb + 0.36)];
    b.add(tube(tapPts, 0.018, 8, { tubular: 16 }), P.steel, {});
    b.add(new THREE.CylinderGeometry(0.024, 0.03, 0.05, 12), P.steel, { x: kx - 0.5, y: 0.97, z: zb + 0.22 });
    // fruit bowl + bottles
    addFruitBowl(b, M, { x: kx + 0.62, y: 0.95, z: zb + 0.42, s: 1.05, mat: P.bowl, fruit: [[-0.06, 0.02, '#d9862e'], [0.05, -0.03, '#c93c3c'], [0.02, 0.06, '#e0b23c'], [-0.03, -0.06, '#6aa84a'], [0, 0, '#c9482e']] });
    b.add(new THREE.CylinderGeometry(0.036, 0.04, 0.26, 14), M.plain('apt-botA', '#3f8f6a', { rough: 0.16, metal: 0.05, emissive: '#3f8f6a', emissiveIntensity: 0.18 }), { x: kx + 1.02, y: 1.08, z: zb + 0.36 });
    b.add(new THREE.CylinderGeometry(0.014, 0.018, 0.1, 10), M.plain('apt-botA', '#3f8f6a', { rough: 0.16, metal: 0.05 }), { x: kx + 1.02, y: 1.26, z: zb + 0.36 });
    b.add(new THREE.CylinderGeometry(0.036, 0.04, 0.26, 14), M.plain('apt-botB', '#c98a3a', { rough: 0.16, metal: 0.05, emissive: '#c98a3a', emissiveIntensity: 0.18 }), { x: kx + 1.14, y: 1.08, z: zb + 0.34 });
    b.add(new THREE.CylinderGeometry(0.014, 0.018, 0.1, 10), M.plain('apt-botB', '#c98a3a', { rough: 0.16, metal: 0.05 }), { x: kx + 1.14, y: 1.26, z: zb + 0.34 });
    blob(b, blobFurn, 3.1, 1.25, kx, zb + 0.95, 0.019);
    // pendants over the bar
    addPendant(b, M, { x: kx - 0.55, z: zb + 1.1, topY: H, drop: 0.82, style: 'bar', metalMat: P.brass, glowBulbMat: P.glowBulb });
    addPendant(b, M, { x: kx + 0.55, z: zb + 1.1, topY: H, drop: 0.82, style: 'bar', metalMat: P.brass, glowBulbMat: P.glowBulb });
  }
  // bar stools (turned pedestal, padded seat, low back, footrest ring)
  for (const sx of [3.15, 4.75]) {
    const st = (geo, mat, lx, ly, lz, extra = {}) => b.add(geo, mat, { x: sx + lx, y: ly, z: -D / 2 + 1.22 + lz, rx: extra.rx || 0, ry: extra.ry || 0, rz: extra.rz || 0, sx: extra.sx ?? 1, sy: extra.sy ?? 1, sz: extra.sz ?? 1, cast: extra.cast });
    st(lathe([[0.0, 0], [0.21, 0], [0.23, 0.02], [0.17, 0.05], [0.06, 0.07], [0.035, 0.1], [0.03, 0.34], [0.045, 0.56], [0.075, 0.64]], 20), P.woodD, 0, 0.02, 0);
    st(new THREE.TorusGeometry(0.19, 0.014, 7, 26), P.brass, 0, 0.3, 0, { rx: Math.PI / 2 });
    st(bevelBox(0.44, 0.09, 0.42, 0.08, 0.03, 5, 3), leaL, 0, 0.69, 0, { ry: 0 });
    st(pipingLoop(0.43, 0.41, 0.735, 0.007, 5, 32, 5), P.brass, 0, 0, 0);
    // low curved back
    st(bevelBox(0.42, 0.2, 0.06, 0.06, 0.024, 4, 2), leaL, 0, 0.92, -0.2, { rx: 0.08 });
    st(new THREE.CylinderGeometry(0.018, 0.022, 0.24, 10), P.woodD, -0.19, 0.8, -0.19, { rx: 0.08 });
    st(new THREE.CylinderGeometry(0.018, 0.022, 0.24, 10), P.woodD, 0.19, 0.8, -0.19, { rx: 0.08 });
    blob(b, blobFurn, 0.85, 0.85, sx, -D / 2 + 1.22, 0.019);
  }

  // ------------------------------------------------------------ left wall: sofa, coffee table, bookshelf, floor lamp, gallery
  addSofa(b, { wood: P.woodD, leather: lea, leatherD: leaL, brass: P.brass, stitch, accent: M.paint('apt-acc1', '#d9b25f', { rough: 0.92 }), accent2: M.paint('apt-acc2', '#2f6b70', { rough: 0.92 }) },
    { x: -W / 2 + 0.78, z: 0.45, ry: Math.PI / 2, len: 2.6, cushions: 3, throw: M.plain('apt-throw', '#b0563c', { rough: 0.95, seed: 27, repeat: [2, 2] }) });
  blob(b, blobFurn, 1.9, 3.2, -W / 2 + 0.96, 0.45, 0.019);
  // coffee table
  {
    const cx = -W / 2 + 2.15, cz = 0.55;
    b.add(bevelBox(0.66, 0.07, 1.28, 0.04, 0.02, 3, 2), P.wood, { x: cx, y: 0.42, z: cz });
    b.add(bevelBox(0.72, 0.03, 1.34, 0.02, 0.014, 3, 2), P.woodL, { x: cx, y: 0.465, z: cz });
    for (const [lx, lz] of [[-0.27, 0.56], [0.27, 0.56], [-0.27, -0.56], [0.27, -0.56]]) b.add(lathe([[0.026, 0], [0.036, 0.03], [0.024, 0.1], [0.032, 0.3], [0.026, 0.37]], 12), P.woodD, { x: cx + lx, y: 0.01, z: cz + lz });
    b.add(new THREE.BoxGeometry(0.52, 0.035, 1.1), P.woodD, { x: cx, y: 0.17, z: cz });
    addBooksStack(b, M, { x: cx + 0.02, y: 0.482, z: cz + 0.2, n: 2, ry: 0.2, mats: [P.book1, P.book3] });
    addGlass(b, M, { kind: 'tumbler', x: cx - 0.12, y: 0.482, z: cz - 0.28, mat: P.glass, liquidMat: P.whisky });
    addVase(b, M, { x: cx + 0.06, y: 0.485, z: cz - 0.06, mat: P.potT, s: 0.8, prof: [[0, 0], [0.07, 0], [0.085, 0.03], [0.1, 0.12], [0.08, 0.22], [0.05, 0.27], [0.06, 0.3], [0.05, 0.31]] });
    blob(b, blobFurn, 1.25, 1.85, cx, cz, 0.019);
  }
  // gallery wall above the sofa
  for (const [kind, w, h, wz, y] of [['sea', 1.32, 0.9, 0.45, 2.2], ['city', 0.62, 0.8, -0.92, 2.22], ['abstract', 0.54, 0.68, 1.46, 2.18]]) {
    addPicture(art, M, { builder: b, kind, w, h, x: -W / 2 + 0.08, y, z: wz, ry: Math.PI / 2, frameMat: P.woodD, matMat: P.matBoard, glow: 0.13 });
  }
  // bookshelf near back-left with real 3D books + objects
  {
    const sx = -4.42, sz = -D / 2 + 0.3, sw = 1.8, sh = 2.42;
    // open carcass: sides, top, plinth, back panel, shelves (so the books actually show)
    b.add(bevelBox(sw + 0.12, 0.09, 0.44, 0.03, 0.02, 3, 2), P.wood, { x: sx, y: sh + 0.03, z: sz + 0.03 });
    b.add(bevelBox(sw + 0.16, 0.06, 0.48, 0.02, 0.014, 2, 1), P.woodD, { x: sx, y: sh + 0.1, z: sz + 0.04 });
    b.add(bevelBox(sw, 0.1, 0.42, 0.02, 0.014, 2, 1), P.wood, { x: sx, y: 0.08, z: sz + 0.03 });
    b.add(new THREE.BoxGeometry(sw - 0.16, sh - 0.14, 0.04), P.woodD, { x: sx, y: sh / 2 + 0.02, z: sz - 0.135 });
    for (const ex of [-1, 1]) b.add(bevelBox(0.1, sh + 0.06, 0.42, 0.02, 0.016, 3, 2), P.wood, { x: sx + ex * (sw / 2 - 0.02), y: sh / 2 + 0.02, z: sz + 0.04 });
    b.add(new THREE.BoxGeometry(0.05, sh - 0.2, 0.36), P.woodD, { x: sx - 0.44, y: sh / 2 + 0.02, z: sz + 0.05 });
    const shelfY = [0.2, 0.72, 1.24, 1.76, 2.28];
    for (let i = 0; i < 4; i++) {
      b.add(bevelBox(sw - 0.16, 0.045, 0.4, 0.01, 0.012, 2, 1), P.wood, { x: sx, y: shelfY[i + 1], z: sz + 0.05 });
      if (i !== 1) addBookRow(b, M, { x: sx + (i === 2 ? 0.05 : -0.02), y: shelfY[i] + 0.06 + 0.0, z: sz + 0.08, w: sw - 0.42, ry: 0, depth: 0.17, maxH: 0.36, seed: 11 + i * 7, mats: [P.book1, P.book2, P.book3, P.book4, P.book5], goldMat: P.brass });
    }
    // shelf 1 (index 1) objects: vase, frame, stack
    addVase(b, M, { x: sx - 0.55, y: shelfY[1] + 0.06, z: sz + 0.08, mat: P.potT, s: 0.9 });
    addBooksStack(b, M, { x: sx + 0.3, y: shelfY[1] + 0.06, z: sz + 0.08, n: 3, ry: 0.05, mats: [P.book1, P.book2, P.book4] });
    addCandlestick(b, M, { x: sx + 0.62, y: shelfY[1] + 0.06, z: sz + 0.06, s: 0.85, mat: P.brass, candleMat: P.book4 });
    // objects on top
    addVase(b, M, { x: sx - 0.5, y: sh + 0.08, z: sz + 0.06, mat: P.pot, s: 1.0 });
    addBooksStack(b, M, { x: sx + 0.25, y: sh + 0.08, z: sz + 0.06, n: 2, ry: 0.2, mats: [P.book1, P.book3] });
    blob(b, blobFurn, 2.2, 1.0, sx, sz + 0.2, 0.019);
  }
  // floor lamp near sofa (brass column + pleated shade)
  {
    const lx = -W / 2 + 0.58, lz = -1.85;
    b.add(lathe([[0.0, 0], [0.21, 0], [0.23, 0.02], [0.17, 0.05], [0.06, 0.07], [0.032, 0.12]], 22), P.marbleD, { x: lx, y: 0, z: lz });
    b.add(new THREE.CylinderGeometry(0.015, 0.02, 1.5, 12), P.brass, { x: lx, y: 0.85, z: lz });
    b.add(new THREE.TorusGeometry(0.06, 0.012, 6, 18), P.brass, { x: lx, y: 1.55, z: lz, rx: Math.PI / 2 });
    b.add(lathe([[0.17, 0], [0.215, 0.02], [0.26, 0.3], [0.27, 0.33], [0.255, 0.34]], 26), P.shade, { x: lx, y: 1.6, z: lz, cast: false });
    b.add(new THREE.SphereGeometry(0.05, 12, 10), P.glowBulb, { x: lx, y: 1.78, z: lz, cast: false });
    blob(b, blobFurn, 0.95, 0.95, lx, lz, 0.019);
  }

  // ------------------------------------------------------------ right wall: fireplace, armchair, art, plants
  {
    const fx = W / 2, fz = 0.55;
    // right wall local frame: lx along the wall (+z), lz out into the room (-x)
    const F = (geo, mat, lx, ly, lz, extra = {}) => b.add(geo, mat, { x: fx - lz, y: ly, z: fz + lx, ry: -Math.PI / 2 + (extra.ry || 0), rx: extra.rx || 0, rz: extra.rz || 0, sx: extra.sx ?? 1, sy: extra.sy ?? 1, sz: extra.sz ?? 1, cast: extra.cast });
    // chimney breast + pale stone surround
    F(bevelBox(2.0, 1.56, 0.42, 0.03, 0.02, 3, 2), M.marble('apt-stone', '#3a2c24', { seed: 79, repeat: [1.5, 1.5], rough: 0.6, normal: 1.2, nScale: 0.4 }), 0, 0.78, 0.21);
    F(bevelBox(1.72, 1.54, 0.08, 0.02, 0.016, 3, 2), P.marbleW, 0, 0.77, 0.46);
    // brick surround frame + firebox
    F(bevelBox(1.2, 1.04, 0.05, 0.02, 0.01, 2, 1), P.brick, 0, 0.55, 0.525);
    F(new THREE.BoxGeometry(0.86, 0.76, 0.3), P.firebox, 0, 0.46, 0.385);
    F(bevelBox(0.98, 0.05, 0.16, 0.02, 0.01, 2, 1), P.marbleD, 0, 0.86, 0.56);
    // mantel shelf with corbels
    F(bevelBox(2.34, 0.1, 0.64, 0.03, 0.022, 3, 2), P.woodD, 0, 1.55, 0.35);
    F(bevelBox(2.1, 0.12, 0.58, 0.02, 0.016, 3, 2), P.wood, 0, 1.45, 0.32);
    for (const px of [-0.95, 0.95]) {
      F(bevelBox(0.14, 1.42, 0.52, 0.02, 0.018, 3, 2), P.woodD, px, 0.71, 0.28);
      F(bevelBox(0.18, 0.08, 0.56, 0.02, 0.016, 3, 2), P.brass, px, 1.37, 0.28);
      F(bevelBox(0.2, 0.2, 0.34, 0.02, 0.02, 3, 2), P.wood, px * 0.72, 1.35, 0.38, {});
    }
    // logs + embers (world coords, inside the firebox)
    for (const [lx, ly, rz, ry] of [[-0.12, 0.15, 0.25, 0.15], [0.13, 0.15, -0.2, -0.14], [0.0, 0.24, 0.05, 0.02]]) {
      b.add(new THREE.CylinderGeometry(0.055, 0.065, 0.44, 10), P.log, { x: fx - 0.44, y: ly, z: fz + lx, rx: Math.PI / 2, ry, rz: 0, cast: false });
    }
    b.add(new THREE.BoxGeometry(0.26, 0.045, 0.62), P.ember, { x: fx - 0.46, y: 0.1, z: fz, cast: false });
    for (let i = 0; i < 9; i++) b.add(new THREE.SphereGeometry(0.03 + (i % 3) * 0.012, 8, 6), P.ember, { x: fx - 0.46 - (i % 2) * 0.04, y: 0.1, z: fz - 0.28 + i * 0.07, cast: false });
    // mantel decor: candlesticks, clock, vase
    for (const cz of [-0.78, 0.78]) addCandlestick(b, M, { x: fx - 0.36, y: 1.6, z: fz + cz, s: 1.0, mat: P.brass, candleMat: P.book4 });
    b.add(new THREE.CylinderGeometry(0.16, 0.16, 0.05, 26), P.woodD, { x: fx - 0.35, y: 1.76, z: fz, rz: Math.PI / 2 });
    b.add(new THREE.CircleGeometry(0.125, 26), P.matBoard, { x: fx - 0.315, y: 1.76, z: fz, ry: -Math.PI / 2, cast: false });
    addVase(b, M, { x: fx - 0.4, y: 1.6, z: fz + 0.42, mat: P.potT, s: 0.78, prof: [[0, 0], [0.06, 0], [0.075, 0.03], [0.09, 0.1], [0.07, 0.19], [0.045, 0.24], [0.055, 0.27], [0.045, 0.28]] });
    // hearth stone + contact
    b.add(bevelBox(0.6, 0.06, 1.9, 0.02, 0.016, 3, 2), P.marbleD, { x: fx - 0.68, y: 0.035, z: fz });
    blob(b, blobFurn, 1.5, 2.8, fx - 0.72, fz, 0.019);
    addPicture(art, M, { builder: b, kind: 'sea', w: 1.05, h: 0.8, x: fx - 0.45, y: 2.3, z: fz, ry: -Math.PI / 2, frameMat: P.woodD, matMat: P.matBoard, glow: 0.14 });
  }
  // armchair near fireplace
  addClubChair(b, { wood: P.woodD, leather: lea, leatherD: leaL, stitch, brass: P.brass, dark: P.dark }, { x: W / 2 - 1.72, z: 1.95, ry: -Math.PI / 2 + 0.55, scale: 1.22, wide: 1.08 });
  blob(b, blobFurn, 1.4, 1.4, W / 2 - 1.7, 1.95, 0.019);
  // plants
  addPlant(b, M, { x: W / 2 - 0.95, z: -D / 2 + 1.15, s: 1.18, style: 'ficus', leafA: P.leafA, leafB: P.leafB, potMat: P.pot, rimMat: P.pot, soilMat: P.soil, trunk: P.trunk, leafScale: 1.0 });
  addPlant(b, M, { x: -W / 2 + 0.68, z: 3.55, s: 0.95, style: 'ficus', leafA: P.leafA, leafB: P.leafB, potMat: P.potT, rimMat: P.potT, soilMat: P.soil, trunk: P.trunk });
  blob(b, blobRoom, 1.4, 1.4, W / 2 - 0.9, -D / 2 + 1.15, 0.019);
  blob(b, blobRoom, 1.2, 1.2, -W / 2 + 0.68, 3.5, 0.019);

  // animated flames (apartment fireplace)
  const flameMat = new THREE.MeshBasicMaterial({ color: '#ffb347', transparent: true, opacity: 0.92, blending: THREE.AdditiveBlending, depthWrite: false });
  const flameMat2 = new THREE.MeshBasicMaterial({ color: '#ff6a1f', transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false });
  const flames = [];
  const fx2 = W / 2 - 0.45, fz2 = 0.55;
  const flameGeo = new THREE.ConeGeometry(0.075, 0.3, 10); flameGeo.translate(0, 0.15, 0);
  for (let i = 0; i < 6; i++) {
    const f = new THREE.Mesh(flameGeo, i % 2 ? flameMat : flameMat2);
    f.position.set(fx2, 0.15, fz2 - 0.25 + i * 0.1); f.scale.setScalar(0.78 + (i % 3) * 0.22);
    root.add(f); flames.push(f);
  }

  // ---------------------------------------------------------------- lighting
  const hemi = new THREE.HemisphereLight('#ffe6c6', '#4a3626', 0.5); root.add(hemi);
  const key = keySpot(root, '#ffeacd', 25, [0.4, 3.28, 0.95], [0, 0.8, -0.1], opts);
  const fill = fillSpot(root, '#ffe3c0', 7.5, [-1.2, 4.6, 3.4], [0, 0.9, 0.0]);
  const lampLight = pLight(root, '#ffb15c', 2.4, 9, -W / 2 + 0.72, 1.8, -1.85, 1.7);
  const consoleLight = pLight(root, '#ffc98a', 1.3, 7, -2.8, 1.65, -D / 2 + 0.85, 1.7);
  const barLight = pLight(root, '#ffc87a', 2.2, 8.5, 3.95, 2.35, -D / 2 + 1.35, 1.7);
  const ceilLight = pLight(root, '#ffe3bd', 1.8, 12, 0, 3.05, -0.4, 1.6);
  const fireLight = pLight(root, '#ff8a3a', 3.4, 8.5, fx2 - 0.25, 0.55, fz2, 1.7);
  const fireFill = pLight(root, '#ff9a4a', 1.5, 6, fx2 - 0.95, 0.9, fz2 + 0.4, 1.7);
  const lights = [key, fill, lampLight, consoleLight, barLight, ceilLight, fireLight, fireFill];
  return finish(root, b, lights, key, () => {
    const t = performance.now() * 0.001;
    lampLight.intensity = 2.4 + Math.sin(t * 7.3) * 0.09 + Math.sin(t * 13.1) * 0.05;
    ceilLight.intensity = 1.8 + Math.sin(t * 1.3) * 0.06;
    const fl = 3.1 + Math.sin(t * 9.1) * 0.45 + Math.sin(t * 17.3 + 1.2) * 0.28 + Math.sin(t * 4.3 + 0.4) * 0.22;
    fireLight.intensity = fl; fireFill.intensity = fl * 0.45;
    for (let i = 0; i < flames.length; i++) {
      const f = flames[i];
      f.scale.y = (0.78 + (i % 3) * 0.22) * (0.86 + 0.22 * Math.sin(t * (9 + i * 1.7) + i * 2.1));
      f.rotation.y = t * (1.2 + i * 0.3);
    }
  });
}

// ================================================================= WARDROBE ===
const garmentGeoCache = new Map();
function garmentGeo(kind) {
  if (garmentGeoCache.has(kind)) return garmentGeoCache.get(kind);
  const s = new THREE.Shape();
  if (kind === 'shirt') {
    s.moveTo(-0.12, 0.33); s.lineTo(-0.27, 0.27); s.lineTo(-0.36, 0.14); s.lineTo(-0.28, 0.04); s.lineTo(-0.19, 0.15);
    s.lineTo(-0.17, -0.34); s.quadraticCurveTo(0, -0.36, 0.17, -0.34); s.lineTo(0.19, 0.15); s.lineTo(0.28, 0.04);
    s.lineTo(0.36, 0.14); s.lineTo(0.27, 0.27); s.lineTo(0.12, 0.33); s.quadraticCurveTo(0, 0.23, -0.12, 0.33);
  } else if (kind === 'dress') {
    s.moveTo(-0.12, 0.33); s.lineTo(-0.24, 0.27); s.lineTo(-0.29, 0.14); s.lineTo(-0.19, 0.09); s.lineTo(-0.16, 0.02);
    s.lineTo(-0.13, -0.1); s.quadraticCurveTo(-0.3, -0.3, -0.3, -0.52); s.quadraticCurveTo(0, -0.55, 0.3, -0.52);
    s.quadraticCurveTo(0.3, -0.3, 0.13, -0.1); s.lineTo(0.16, 0.02); s.lineTo(0.19, 0.09); s.lineTo(0.29, 0.14);
    s.lineTo(0.24, 0.27); s.lineTo(0.12, 0.33); s.quadraticCurveTo(0, 0.24, -0.12, 0.33);
  } else if (kind === 'jacket') {
    s.moveTo(-0.14, 0.34); s.lineTo(-0.29, 0.28); s.lineTo(-0.38, 0.08); s.lineTo(-0.28, 0.0); s.lineTo(-0.21, 0.16);
    s.lineTo(-0.2, -0.44); s.quadraticCurveTo(0, -0.46, 0.2, -0.44); s.lineTo(0.21, 0.16); s.lineTo(0.28, 0.0);
    s.lineTo(0.38, 0.08); s.lineTo(0.29, 0.28); s.lineTo(0.14, 0.34); s.lineTo(0.04, 0.22); s.lineTo(0, 0.1); s.lineTo(-0.04, 0.22); s.closePath();
  } else {
    s.moveTo(-0.17, 0.22); s.lineTo(-0.18, -0.52); s.lineTo(-0.035, -0.52); s.lineTo(0, -0.08); s.lineTo(0.035, -0.52);
    s.lineTo(0.18, -0.52); s.lineTo(0.17, 0.22); s.closePath();
  }
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.04, bevelEnabled: true, bevelThickness: 0.013, bevelSize: 0.013, bevelSegments: 3, curveSegments: 12 });
  g.translate(0, 0, -0.02);
  // give the flat cut-out real volume: wrap sleeves/chest forward and add soft drape folds toward the hem
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const bend = 0.07 * Math.pow(Math.abs(x) / 0.36, 2.1);
    const drape = 0.016 * Math.sin((0.32 - y) * 5.0 + (x > 0 ? 0.6 : -0.6)) * Math.max(0, 0.3 - y) * 3;
    pos.setZ(i, z + bend + drape);
  }
  pos.needsUpdate = true; g.computeVertexNormals();
  garmentGeoCache.set(kind, g);
  return g;
}
// closed round hat box (body + overhanging lid + ribbon band + lid pull) — used on the top shelves
function addHatBox(b, M, o) {
  const { x, y, z, r, h, col, band } = o;
  const mat = M.plain('w-box-' + col, col, { rough: 0.86, seed: 70 + Math.round(r * 100), repeat: [1.4, 1.4] });
  b.add(lathe([[0.0, 0.0], [r * 0.96, 0.0], [r, 0.02], [r, h * 0.78], [r * 1.04, h * 0.8], [r * 1.04, h * 0.97], [r * 0.92, h], [0.0, h]], 26), mat, { x, y, z });
  b.add(new THREE.CylinderGeometry(r * 1.05, r * 1.05, 0.026, 26, 1, false), M.plain('w-boxband-' + band, band, { rough: 0.68, metal: 0.14 }), { x, y: y + h * 0.82, z, cast: false });
  b.add(new THREE.SphereGeometry(r * 0.085, 10, 8), M.plain('w-boxband-' + band, band, { rough: 0.68, metal: 0.14 }), { x, y: y + h + r * 0.02, z, sy: 0.6, cast: false });
  b.add(new THREE.TorusGeometry(r * 0.5, 0.008, 5, 20), M.plain('w-boxband-' + band, band, { rough: 0.68, metal: 0.14 }), { x, y: y + h + 0.003, z, rx: Math.PI / 2, cast: false });
}

function buildWardrobe(opts) {
  const root = new THREE.Group(); root.name = 'room-wardrobe';
  const M = new MatStore(); const b = new Builder();
  const art = new THREE.Group(); root.add(art);
  const W = 8.4, D = 6.2, H = 3.1;
  const P = {
    oak: M.wood('w-oak', '#d9b57b', { seed: 81, repeat: [1.4, 1.4], rough: 0.5, normal: 1.2 }),
    oakD: M.wood('w-oakD', '#b48a52', { seed: 83, repeat: [1.4, 1.4], rough: 0.54, normal: 1.2 }),
    oakL: M.wood('w-oakL', '#ecd3a4', { seed: 85, repeat: [1.4, 1.4], rough: 0.48, normal: 1.2 }),
    trim: M.paint('w-trim', '#f8f2e6', { rough: 0.55 }),
    wains: M.wood('w-wains', '#e6d3b0', { seed: 87, repeat: [2, 2], rough: 0.6, normal: 0.8 }),
    wpanel: M.wood('w-wpanel', '#f0e2c6', { seed: 89, repeat: [2, 2], rough: 0.55, normal: 0.8 }),
    wframe: M.wood('w-wframe', '#d8c29c', { seed: 91, repeat: [2, 2], rough: 0.58, normal: 0.8 }),
    wall: M.plaster('w-wall', '#f0e6d2', { repeat: [3, 1.5], rough: 0.92, normal: 0.7, nScale: 0.3 }),
    ceil: M.plaster('w-ceil', '#f7f0e2', { repeat: [2, 2], rough: 0.95, normal: 0.35 }),
    chrome: M.metal('w-chrome', '#c9cdd2', { rough: 0.2, metal: 0.95 }),
    brass: M.metal('w-brass', '#d3ad58', { rough: 0.28, metal: 0.92 }),
    teal: M.paint('w-teal', '#2f6b6a', { rough: 0.85 }),
    dark: M.paint('w-dark', '#24272c', { rough: 0.55, metal: 0.25 }),
    glowBulb: M.paint('w-bulb', '#fff6e4', { rough: 0.3, emissive: '#ffe0ac', emissiveIntensity: 3.2 }),
    glowWarm: M.paint('w-glow', '#fff1d6', { rough: 0.6, emissive: '#ffd090', emissiveIntensity: 2.6 }),
    shade: M.paint('w-shade', '#fbf0dc', { rough: 0.75, emissive: '#ffcf8e', emissiveIntensity: 1.2, side: THREE.DoubleSide }),
    mirror: mirrorMat('w-mirror'),
    glassCase: M.paint('w-glass', '#bfe2ea', { rough: 0.06, metal: 0.1, transparent: true, opacity: 0.16, depthWrite: false }),
    matBoard: M.paint('w-mat', '#f3ead8', { rough: 0.9 }),
    leafA: M.paint('leafA', '#2e7050', { rough: 0.52, side: THREE.DoubleSide }),
    leafB: M.paint('leafB', '#43906a', { rough: 0.52, side: THREE.DoubleSide }),
    trunk: M.paint('trunk', '#5a4630', { rough: 0.85 }),
    soil: M.paint('soil', '#3a2a1c', { rough: 0.95 }),
    pot: M.paint('w-pot', '#e8dcc4', { rough: 0.5 }),
    benchPad: M.plain('w-benchpad', '#c96a7a', { rough: 0.9, seed: 29, repeat: [2, 2] }),
  };
  const S = buildShell(root, b, M, {
    W, D, H,
    floorFn: () => woodFloorTexture('#e6c895', '#c9a066', 10, 9), floorKey: 'wfloor', floorRepeat: [4.2, 3.2], floorRough: 0.45, floorNormal: 2.0, floorNScale: 0.6,
    wallMat: P.wall, ceilMat: P.ceil,
  });
  const blobFurn = blobMat(0.45);
  // trim + ceiling (wardrobe camera is below the ceiling: full coffered detail is safe)
  for (const side of ['back', 'left', 'right']) {
    addWainscot(b, S.walls[side], M, { h: 0.98, dado: P.wains, panel: P.wpanel, frame: P.wframe, rail: P.trim, base: P.trim, bayW: 1.3 });
    addCrown(b, S.walls[side], P.trim, null, H);
  }
  addCrown(b, S.walls.front, P.trim, null, H);
  // ceiling: 2 longitudinal beams + track + spots over the whole room
  for (const bz of [-1.5, 0.2, 1.9]) { b.add(new THREE.BoxGeometry(W, 0.14, 0.16), P.oakD, { y: H - 0.07, z: bz, cast: false }); b.add(new THREE.BoxGeometry(W, 0.02, 0.05), P.brass, { y: H - 0.15, z: bz, cast: false }); }
  for (const sx of [-2.4, 0, 2.4]) for (const sz of [-1.8, 0.2, 1.6]) {
    b.add(new THREE.CylinderGeometry(0.07, 0.06, 0.04, 16), P.dark, { x: sx, y: H - 0.17, z: sz, cast: false });
    b.add(new THREE.CylinderGeometry(0.05, 0.05, 0.015, 14), P.glowBulb, { x: sx, y: H - 0.195, z: sz, cast: false });
  }
  // rug (soft natural weave) + blobs
  {
    const rug = M.tex('w-rug', { map: () => rugCanvas('plain'), mapKey: 'rug|plain', repeat: [1, 1], rough: 0.97, metal: 0, normal: 1.4, nScale: 0.45 });
    b.add(new THREE.PlaneGeometry(3.6, 2.4), rug, { x: 0.1, y: 0.014, z: 0.35, rx: -Math.PI / 2, cast: false, recv: true });
    const bind = M.paint('rug-bind', '#c9b38a', { rough: 0.9 });
    for (const [sx, sz, w, d] of [[0, -1.2, 3.6, 0.03], [0, 1.2, 3.6, 0.03], [-1.8, 0, 0.03, 2.4], [1.8, 0, 0.03, 2.4]]) b.add(new THREE.BoxGeometry(w, 0.008, d), bind, { x: 0.1 + sx, y: 0.018, z: 0.35 + sz, cast: false });
  }
  blob(b, blobFurn, 2.2, 0.9, -1.7, 1.35, 0.019);

  // ---------------------------------------------------------- back wall built-in wardrobe (six bays)
  {
    const unitX0 = -3.7, unitX1 = 3.7, unitW = 7.4, zBack = -D / 2 + 0.05;
    b.add(bevelBox(unitW, 2.46, 0.06, 0.01, 0.01, 2, 1), P.teal, { x: 0, y: 1.5, z: zBack + 0.04, cast: false });
    b.add(bevelBox(unitW + 0.2, 0.16, 0.64, 0.03, 0.022, 3, 2), P.oak, { x: 0, y: 2.78, z: zBack + 0.3 });
    b.add(bevelBox(unitW + 0.26, 0.06, 0.7, 0.02, 0.014, 2, 1), P.oakL, { x: 0, y: 2.9, z: zBack + 0.32 });
    b.add(bevelBox(unitW + 0.2, 0.1, 0.62, 0.02, 0.016, 3, 2), P.oak, { x: 0, y: 2.03, z: zBack + 0.3 });
    b.add(bevelBox(unitW + 0.2, 0.5, 0.62, 0.03, 0.02, 3, 2), P.oak, { x: 0, y: 0.27, z: zBack + 0.3 });
    for (let i = 0; i <= 6; i++) b.add(bevelBox(0.1, 2.5, 0.64, 0.02, 0.014, 2, 2), P.oakD, { x: unitX0 + (i / 6) * unitW, y: 1.5, z: zBack + 0.3 });
    // colourway palettes for the folded stacks and hat boxes on the top shelves
    const foldPalettes = [['#c9483a', '#b03a2c', '#e0705c'], ['#2f6fb8', '#245596', '#5a97d8'], ['#2f9e6b', '#237c52', '#62bd8c'], ['#e0b23c', '#c19428', '#f2cf78'], ['#9a5fc4', '#7a46a0', '#b98fd8']];
    const boxCols = [['#efe6d2', '#2f6b6a'], ['#2f6b6a', '#e8dcc4'], ['#c96a7a', '#f3ead8'], ['#e0d6c2', '#8a5a36']];
    for (let i = 0; i < 6; i++) {
      const cx = unitX0 + (i + 0.5) / 6 * unitW;
      b.add(bevelBox(0.06, 0.42, 0.02, 0.015, 0.008, 2, 1), P.oakD, { x: cx, y: 0.27, z: zBack + 0.62, cast: false });
      b.add(new THREE.CylinderGeometry(0.014, 0.014, 0.2, 10), P.chrome, { x: cx, y: 0.32, z: zBack + 0.645, rz: Math.PI / 2 });
      if (i % 2 === 0) {
        // folded knit stacks: four soft layers in one colourway + a fold-over collar strip on top
        const pal = foldPalettes[(i / 2 + 1) % foldPalettes.length];
        const baseY = 2.08;
        for (let k = 0; k < 4; k++) {
          const w = 0.35 - (k === 3 ? 0.045 : 0) + (k % 2 ? 0.01 : 0);
          b.add(bevelBox(w, 0.058, 0.4 - (k === 3 ? 0.035 : 0), 0.02, 0.02, 3, 2), M.plain('w-fold' + pal[k], pal[k], { rough: 0.92, seed: 31 + k, repeat: [1.5, 1.5] }), { x: cx + (k % 2 ? 0.008 : -0.006), y: baseY + 0.029 + k * 0.06, z: zBack + 0.3, ry: k % 2 ? 0.04 : -0.03 });
        }
        b.add(bevelBox(0.21, 0.022, 0.17, 0.02, 0.01, 3, 1), M.plain('w-foldTop' + pal[2], pal[2], { rough: 0.92 }), { x: cx + 0.02, y: baseY + 0.24, z: zBack + 0.34, ry: 0.05 });
      } else {
        // hat boxes: closed round boxes with lids + ribbon bands, stacked with a folded stack beside them
        const hb = boxCols[((i - 1) / 2) % boxCols.length];
        addHatBox(b, M, { x: cx - 0.22, y: 2.08, z: zBack + 0.31, r: 0.145, h: 0.19, col: hb[0], band: hb[1] });
        addHatBox(b, M, { x: cx - 0.22, y: 2.27, z: zBack + 0.31, r: 0.105, h: 0.14, col: hb[1], band: hb[0] });
        addHatBox(b, M, { x: cx + 0.23, y: 2.08, z: zBack + 0.32, r: 0.12, h: 0.16, col: tint(hb[0], -0.12), band: hb[1] });
        const pal = foldPalettes[((i - 1) / 2 + 2) % foldPalettes.length];
        for (let k = 0; k < 2; k++) {
          b.add(bevelBox(0.25 - k * 0.03, 0.055, 0.3, 0.02, 0.018, 3, 2), M.plain('w-fold' + pal[k], pal[k], { rough: 0.92, seed: 31 + k, repeat: [1.5, 1.5] }), { x: cx + 0.23, y: 2.24 + 0.028 + k * 0.058, z: zBack + 0.32, ry: k ? 0.06 : -0.05 });
        }
      }
    }
    // colourway palettes for the folded stacks and hat boxes on the top shelves
    const cols = ['#e0b23c', '#2f6fd6', '#e9e9e6', '#e27fa3', '#2f9e6b', '#c93c3c', '#35a3b5', '#7a49b8', '#e58a3a', '#24272c', '#ded8c6', '#8a5a36', '#f0637a', '#4aa3e0', '#f2d06b'];
    const kinds = ['shirt', 'shirt', 'dress', 'shirt', 'jacket', 'shirt', 'trousers', 'shirt', 'dress', 'jacket', 'shirt', 'trousers', 'shirt', 'dress', 'shirt'];
    let gi = 0;
    for (let bay = 0; bay < 6; bay++) {
      const bx0 = unitX0 + bay / 6 * unitW + 0.14, bx1 = unitX0 + (bay + 1) / 6 * unitW - 0.14;
      const isRack = bay !== 2 && bay !== 4;
      if (isRack) {
        b.add(new THREE.CylinderGeometry(0.022, 0.022, bx1 - bx0 + 0.06, 12), P.brass, { x: (bx0 + bx1) / 2, y: 1.9, z: zBack + 0.32, rz: Math.PI / 2 });
        for (const ex of [bx0 - 0.01, bx1 + 0.01]) b.add(bevelBox(0.05, 0.1, 0.05, 0.015, 0.01, 2, 1), P.brass, { x: ex, y: 1.9, z: zBack + 0.32, cast: false });
        for (let k = 0; k < 4; k++) {
          const gx = bx0 + (k + 0.5) / 4 * (bx1 - bx0);
          const kind = kinds[gi % kinds.length]; const col = cols[gi % cols.length]; gi++;
          const gm = garmentGeo(kind);
          const sc = 0.86 + ((gi * 37) % 10) * 0.02;
          const gz = zBack + 0.32 + ((k % 2) ? 0.035 : -0.02);
          const gy = 1.9 - 0.095 - 0.34 * sc;
          b.add(gm, M.plain('w-g' + (gi % cols.length), col, { rough: 0.9, seed: 40 + (gi % cols.length), repeat: [1.2, 1.2] }), { x: gx, y: gy, z: gz, ry: ((gi * 53) % 10 - 5) * 0.03, sx: sc, sy: sc, sz: 1 });
          // wooden hanger: sloping shoulder arms + brass stem + hook curled over the rail
          const hy = gy + 0.32 * sc + 0.012, arm = 0.21 * sc;
          for (const sx of [-1, 1]) b.add(bevelBox(arm, 0.026, 0.03, 0.01, 0.008, 2, 1), P.oakL, { x: gx + sx * arm * 0.45, y: hy - 0.03, z: gz, rz: sx * 0.3, cast: false });
          b.add(new THREE.CylinderGeometry(0.006, 0.006, 0.07, 6), P.brass, { x: gx, y: hy + 0.04, z: gz, cast: false });
          b.add(new THREE.TorusGeometry(0.03, 0.005, 6, 14, Math.PI * 1.35), P.brass, { x: gx, y: 1.9, z: gz, ry: Math.PI / 2, rx: 0.25, cast: false });
          // collar, front placket and buttons so each piece reads as a real garment
          if (kind !== 'trousers') {
            const cm = M.plain('w-col' + (gi % cols.length), tint(col, -0.2), { rough: 0.9 });
            for (const sx of [-1, 1]) b.add(bevelBox(0.078 * sc, 0.05 * sc, 0.02, 0.015, 0.007, 2, 1), cm, { x: gx + sx * 0.062 * sc, y: gy + 0.292 * sc, z: gz + 0.036, rz: sx * -0.42, cast: false });
            const plkLen = (kind === 'dress' ? 0.28 : kind === 'jacket' ? 0.52 : 0.46) * sc;
            b.add(bevelBox(0.028 * sc, plkLen, 0.012, 0.008, 0.004, 1, 1), M.plain('w-plk' + (gi % cols.length), tint(col, 0.12), { rough: 0.88 }), { x: gx, y: gy + 0.23 * sc - plkLen / 2, z: gz + 0.034, cast: false });
            const nb = kind === 'jacket' ? 3 : 4;
            for (let bi = 0; bi < nb; bi++) b.add(new THREE.SphereGeometry(0.0085 * sc, 8, 6), P.brass, { x: gx, y: gy + (0.2 - bi * 0.11) * sc, z: gz + 0.043, sy: 0.6, cast: false });
          }
        }
      } else {
        b.add(bevelBox(bx1 - bx0 + 0.1, 0.06, 0.44, 0.02, 0.014, 2, 2), P.oak, { x: (bx0 + bx1) / 2, y: 1.42, z: zBack + 0.28 });
        b.add(bevelBox(bx1 - bx0 + 0.1, 0.06, 0.44, 0.02, 0.014, 2, 2), P.oak, { x: (bx0 + bx1) / 2, y: 0.86, z: zBack + 0.28 });
        const hatCols = ['#e6dcc8', '#c93c3c', '#24272c', '#e0b23c', '#2f9e6b', '#2f6fd6'];
        for (let k = 0; k < 3; k++) {
          const hx = bx0 + 0.24 + k * 0.36; const hcol = hatCols[(bay + k) % hatCols.length];
          const hm = M.plain('w-hat' + ((bay + k) % 6), hcol, { rough: 0.85, seed: 45 + (bay + k) % 6, repeat: [1.5, 1.5] });
          b.add(lathe([[0.0, 0.02], [0.15, 0.02], [0.17, 0.0], [0.17, 0.028], [0.11, 0.04], [0.1, 0.15], [0.08, 0.2], [0.0, 0.215]], 22), hm, { x: hx, y: 1.46, z: zBack + 0.3 });
          b.add(new THREE.CylinderGeometry(0.104, 0.108, 0.04, 20, 1, false), M.paint('w-hatband', '#2b2b2b', { rough: 0.8 }), { x: hx, y: 1.54, z: zBack + 0.3 });
        }
        for (let k = 0; k < 3; k++) {
          const sx = bx0 + 0.22 + k * 0.36; const scol = ['#f0f0ee', '#6b4226', '#b23a3a', '#2d5fa8'][(bay + k) % 4];
          const sm = M.plain('w-shoe' + ((bay + k) % 4), scol, { rough: 0.55, seed: 50 + (bay + k) % 4, repeat: [1.5, 1.5] });
          b.add(bevelBox(0.11, 0.07, 0.26, 0.03, 0.02, 3, 2), sm, { x: sx - 0.065, y: 0.93, z: zBack + 0.32 });
          b.add(bevelBox(0.11, 0.07, 0.26, 0.03, 0.02, 3, 2), sm, { x: sx + 0.065, y: 0.93, z: zBack + 0.32, ry: 0.06 });
          b.add(bevelBox(0.1, 0.02, 0.1, 0.016, 0.006, 2, 1), P.dark, { x: sx - 0.065, y: 0.9, z: zBack + 0.32, cast: false });
          b.add(bevelBox(0.1, 0.02, 0.1, 0.016, 0.006, 2, 1), P.dark, { x: sx + 0.065, y: 0.9, z: zBack + 0.32, cast: false });
        }
      }
    }
    blob(b, blobFurn, 7.8, 1.2, 0, -D / 2 + 0.62, 0.019);
  }

  // ---------------------------------------------------------- left wall unit (drawers + hats display)
  {
    const left = new THREE.Group(); left.position.set(-W / 2 + 0.35, 0, -0.4); left.rotation.y = Math.PI / 2;
    const L = (geo, mat, lx, ly, lz, extra = {}) => b.add(geo, mat, { x: -W / 2 + 0.35 + lz, y: ly, z: -0.4 - lx, ry: Math.PI / 2 + (extra.ry || 0), rx: extra.rx || 0, rz: extra.rz || 0, sx: extra.sx ?? 1, sy: extra.sy ?? 1, sz: extra.sz ?? 1, cast: extra.cast });
    L(bevelBox(2.6, 2.42, 0.55, 0.03, 0.02, 3, 2), P.oak, 0, 1.21, 0.0);
    L(bevelBox(2.7, 0.1, 0.62, 0.03, 0.02, 3, 2), P.oakD, 0, 2.46, 0.02);
    for (let r = 0; r < 3; r++) for (let c2 = 0; c2 < 3; c2++) {
      L(bevelBox(0.74, 0.6, 0.04, 0.02, 0.016, 3, 2), P.oakL, -0.84 + c2 * 0.84, 0.42 + r * 0.68, 0.29, { cast: false });
      L(bevelBox(0.62, 0.48, 0.02, 0.02, 0.01, 2, 1), P.oak, -0.84 + c2 * 0.84, 0.42 + r * 0.68, 0.305, { cast: false });
      L(new THREE.CylinderGeometry(0.012, 0.012, 0.2, 10), P.chrome, -0.84 + c2 * 0.84, 0.42 + r * 0.68, 0.325, {});
      L(new THREE.SphereGeometry(0.018, 8, 8), P.chrome, -0.84 + c2 * 0.84, 0.42 + r * 0.68, 0.34, {});
    }
    const hatCols2 = ['#e6dcc8', '#c93c3c', '#24272c', '#e0b23c', '#35a3b5'];
    for (let k = 0; k < 4; k++) {
      const hx = -0.95 + k * 0.63;
      L(lathe([[0.0, 0.02], [0.2, 0.02], [0.21, 0.0], [0.21, 0.03], [0.125, 0.045], [0.115, 0.15], [0.09, 0.21], [0.0, 0.225]], 22), M.plain('w-hat2' + k, hatCols2[k], { rough: 0.85, seed: 55 + k, repeat: [1.5, 1.5] }), hx, 2.51, 0.04);
      L(new THREE.CylinderGeometry(0.118, 0.12, 0.045, 20, 1, false), P.dark, hx, 2.6, 0.04);
    }
    blob(b, blobFurn, 2.9, 1.0, -W / 2 + 0.78, -0.4, 0.019);
    void left;
  }

  // ---------------------------------------------------------- right wall: shelves + big ornate mirror
  {
    const R = (geo, mat, lx, ly, lz, extra = {}) => b.add(geo, mat, { x: W / 2 - 0.35 - lz, y: ly, z: -0.6 + lx, ry: -Math.PI / 2 + (extra.ry || 0), rx: extra.rx || 0, rz: extra.rz || 0, sx: extra.sx ?? 1, sy: extra.sy ?? 1, sz: extra.sz ?? 1, cast: extra.cast });
    R(bevelBox(2.4, 2.5, 0.55, 0.03, 0.02, 3, 2), P.oak, 0, 1.25, 0.0);
    R(bevelBox(2.5, 0.1, 0.62, 0.03, 0.02, 3, 2), P.oakD, 0, 2.55, 0.02);
    // ornate framed mirror (canvas glass with soft sheen)
    addMirror(b, { x: W / 2 - 0.65, y: 1.56, z: -1.15, ry: -Math.PI / 2, w: 1.0, h: 1.46, frameMat: P.brass, innerMat: P.oakD, mat: P.mirror });
    // shelves with folded clothes (layered stacks with a lighter fold on top)
    const cols = ['#e0b23c', '#2f6fd6', '#e9e9e6', '#e27fa3', '#2f9e6b', '#c93c3c', '#35a3b5', '#7a49b8'];
    for (let r = 0; r < 4; r++) {
      R(bevelBox(1.16, 0.055, 0.5, 0.02, 0.014, 2, 2), P.oak, 0.56, 0.72 + r * 0.5, 0.03);
      for (let k = 0; k < 3; k++) {
        const col = cols[(r * 3 + k * 2 + 3) % cols.length];
        const fy = 0.79 + r * 0.5, fx = 0.21 + k * 0.36, fry = (k + r) % 2 ? 0.07 : -0.06;
        R(bevelBox(0.3, 0.085, 0.38, 0.03, 0.022, 3, 2), M.plain('w-fold2' + ((r * 3 + k) % 8), col, { rough: 0.9, seed: 60 + (r * 3 + k) % 8, repeat: [1.3, 1.3] }), fx, fy, 0.06, { ry: fry });
        R(bevelBox(0.25, 0.03, 0.32, 0.022, 0.012, 2, 1), M.plain('w-fold2t' + ((r * 3 + k) % 8), tint(col, 0.2), { rough: 0.9 }), fx + 0.008, fy + 0.057, 0.065, { ry: fry + 0.03 });
      }
    }
    blob(b, blobFurn, 2.8, 1.0, W / 2 - 0.78, -0.6, 0.019);
  }
  // ---------------------------------------------------------- display cabinet + bench + plant + art
  {
    const disp = new THREE.Group(); disp.position.set(1.55, 0, 0.85); disp.rotation.y = -0.45; root.add(disp);
    const D2 = (geo, mat, lx, ly, lz, extra = {}) => { const cs = Math.cos(-0.45), sn = Math.sin(-0.45); b.add(geo, mat, { x: 1.55 + lx * cs + lz * sn, y: ly, z: 0.85 - lx * sn + lz * cs, ry: -0.45 + (extra.ry || 0), rx: extra.rx || 0, rz: extra.rz || 0, sx: extra.sx ?? 1, sy: extra.sy ?? 1, sz: extra.sz ?? 1, cast: extra.cast }); };
    D2(bevelBox(1.25, 0.72, 0.7, 0.03, 0.02, 3, 2), P.oak, 0, 0.36, 0);
    D2(bevelBox(1.13, 0.5, 0.58, 0.02, 0.01, 2, 1), M.paint('w-disp-in', '#7a2a36', { rough: 0.85 }), 0, 0.36, 0.06);
    for (let k = 0; k < 3; k++) { D2(bevelBox(0.95, 0.14, 0.03, 0.015, 0.008, 2, 1), P.oakL, 0, 0.16 + k * 0.2, 0.36, { cast: false }); D2(new THREE.CylinderGeometry(0.01, 0.01, 0.14, 8), P.chrome, 0, 0.16 + k * 0.2, 0.385, { rz: Math.PI / 2, cast: false }); }
    D2(bevelBox(1.34, 0.06, 0.78, 0.03, 0.02, 3, 2), P.oakL, 0, 0.75, 0);
    D2(bevelBox(1.3, 0.42, 0.74, 0.01, 0.004, 2, 1), P.glassCase, 0, 0.99, 0, { cast: false });
    for (const [x, z] of [[-0.63, -0.37], [0.63, -0.37], [-0.63, 0.37], [0.63, 0.37]]) D2(new THREE.CylinderGeometry(0.016, 0.016, 0.44, 10), P.brass, x, 0.99, z);
    D2(new THREE.BoxGeometry(1.32, 0.035, 0.76), P.brass, 0, 1.21, 0);
    D2(lathe([[0.0, 0.02], [0.15, 0.02], [0.16, 0.0], [0.16, 0.028], [0.1, 0.045], [0.09, 0.13], [0.07, 0.17], [0.0, 0.18]], 22), M.paint('w-hat3', '#e6dcc8', { rough: 0.85 }), -0.3, 0.78, 0.05);
    D2(bevelBox(0.24, 0.08, 0.17, 0.02, 0.014, 2, 2), P.dark, 0.24, 0.82, 0.1, { ry: 0.3 });
    D2(new THREE.SphereGeometry(0.05, 14, 10), P.brass, 0.06, 0.83, -0.12);
    D2(bevelBox(0.3, 0.055, 0.22, 0.02, 0.014, 2, 2), P.benchPad, 0.38, 0.81, -0.16, { ry: -0.2 });
    blob(b, blobFurn, 1.9, 1.3, 1.55, 0.85, 0.019);
  }
  {
    const bx = -1.7, bz = 1.35, ry = 0.3, cs = Math.cos(ry), sn = Math.sin(ry);
    const B = (geo, mat, lx, ly, lz, extra = {}) => b.add(geo, mat, { x: bx + lx * cs + lz * sn, y: ly, z: bz - lx * sn + lz * cs, ry: ry + (extra.ry || 0), rx: extra.rx || 0, rz: extra.rz || 0, sx: extra.sx ?? 1, sy: extra.sy ?? 1, sz: extra.sz ?? 1 });
    B(bevelBox(1.34, 0.11, 0.52, 0.04, 0.02, 3, 2), P.oak, 0, 0.43, 0);
    B(bevelBox(1.22, 0.1, 0.44, 0.06, 0.035, 4, 3), P.benchPad, 0, 0.53, 0);
    for (const [lx, lz] of [[-0.56, -0.19], [0.56, -0.19], [-0.56, 0.19], [0.56, 0.19]]) B(lathe([[0.022, 0], [0.036, 0.03], [0.024, 0.1], [0.03, 0.24], [0.034, 0.36]], 12), P.oakD, lx, 0.01, lz);
    B(bevelBox(0.4, 0.1, 0.32, 0.05, 0.03, 3, 2), M.paint('w-benchcloth', '#2f6fd6', { rough: 0.9 }), -0.25, 0.63, 0.02, { ry: 0.2 });
  }
  const spain = { leafA: P.leafA, leafB: P.leafB, potMat: P.pot, rimMat: P.oakD, soilMat: P.soil, trunk: P.trunk };
  addPlant(b, M, { x: 3.55, z: 2.35, s: 0.92, style: 'ficus', ...spain });
  addPlant(b, M, { x: -3.5, z: 2.3, s: 0.85, style: 'palm', ...spain });
  blob(b, blobFurn, 1.1, 1.1, 3.5, 2.3, 0.019);
  addPicture(art, M, { builder: b, kind: 'poker', w: 0.7, h: 0.9, x: -2.9, y: 1.85, z: D / 2 - 0.12, ry: Math.PI, frameMat: P.oakD, matMat: P.matBoard, glow: 0.14 });
  addPicture(art, M, { builder: b, kind: 'city', w: 0.7, h: 0.9, x: 3.0, y: 1.85, z: D / 2 - 0.12, ry: Math.PI, frameMat: P.oakD, matMat: P.matBoard, glow: 0.14 });
  // daylight window on the right wall: framed casement with muntins, sill and a soft day-sky glass texture
  {
    const wx = W / 2, wy = 1.92, wz = 1.55, ww = 0.95, wh = 1.35;
    const dtex = makeTex(windowCanvas('day', 256, 320));
    const wmat = new THREE.MeshStandardMaterial({ map: dtex, roughness: 0.7, emissive: '#ffe9c4', emissiveMap: dtex, emissiveIntensity: 0.85 });
    wmat.name = 'w-daylight';
    b.add(new THREE.PlaneGeometry(ww, wh), wmat, { x: wx - 0.07, y: wy, z: wz, ry: -Math.PI / 2, cast: false, recv: false });
    b.add(bevelBox(ww + 0.24, 0.1, 0.14, 0.02, 0.016, 3, 2), P.oak, { x: wx - 0.05, y: wy + wh / 2 + 0.07, z: wz, ry: -Math.PI / 2, cast: false });
    b.add(bevelBox(ww + 0.3, 0.09, 0.2, 0.02, 0.014, 3, 2), P.oakL, { x: wx - 0.06, y: wy - wh / 2 - 0.05, z: wz, ry: -Math.PI / 2, cast: false });
    for (const sz of [-1, 1]) b.add(bevelBox(0.1, wh + 0.2, 0.14, 0.02, 0.014, 3, 2), P.oak, { x: wx - 0.05, y: wy, z: wz + sz * (ww / 2 + 0.05), ry: -Math.PI / 2, cast: false });
    b.add(bevelBox(0.04, wh, 0.035, 0.01, 0.008, 2, 1), P.oak, { x: wx - 0.085, y: wy, z: wz, ry: -Math.PI / 2, cast: false });
    b.add(bevelBox(ww, 0.04, 0.035, 0.01, 0.008, 2, 1), P.oak, { x: wx - 0.085, y: wy + 0.16, z: wz, ry: -Math.PI / 2, cast: false });
  }
  // pendants over the central display
  addPendant(b, M, { x: 0.2, z: 0.2, topY: H, drop: 0.55, style: 'shade', metalMat: P.brass, shadeMat: P.shade, glowBulbMat: P.glowBulb });
  addPendant(b, M, { x: -1.4, z: -0.9, topY: H, drop: 0.62, style: 'globe', metalMat: P.brass, shadeMat: P.glowWarm, glowBulbMat: P.glowBulb });

  // lighting
  const hemi = new THREE.HemisphereLight('#fff6ea', '#b89f7c', 0.66); root.add(hemi);
  const key = new THREE.SpotLight('#fff3e0', 16, 12, 0.72, 0.85, 1.6);
  key.position.set(1.3, 3.0, 2.6); key.target.position.set(0, 1.05, 0); root.add(key); root.add(key.target);
  key.castShadow = true; key.shadow.mapSize.set(opts.shadowSize || 2048, opts.shadowSize || 2048);
  key.shadow.camera.near = 0.8; key.shadow.camera.far = 8; key.shadow.bias = -0.0005; key.shadow.normalBias = 0.02; key.shadow.radius = 4;
  const fill = pLight(root, '#fff0dc', 1.8, 12, -1.8, 2.3, 2.2, 1.5);
  const rackLight = pLight(root, '#ffe9cc', 2.8, 10, 0, 2.35, -1.9, 1.6);
  const topLight = pLight(root, '#ffffff', 1.4, 9, 0.2, 2.7, 0.6, 1.6);
  const rim = fillSpot(root, '#fff6e6', 4.5, [-1.2, 2.5, -1.8], [0, 1.2, 0]);
  const lights = [key, fill, rackLight, topLight, rim];
  return finish(root, b, lights, key, () => {});
}

// ======================================================= TOURNAMENT HALL =====
// Bright tournament ballroom (G20/G21): royal-blue patterned carpet with a large POKER floor emblem, cream
// panelled walls, teal drapes, higher coffered ceiling with chandeliers, cream rails + sand chairs on the
// hero table, and two partially visible background tables with seated (static, merged) players.
function buildTournamentHall(opts) {
  const root = new THREE.Group(); root.name = 'room-tournament';
  const M = new MatStore(); const b = new Builder();
  const art = new THREE.Group(); root.add(art);
  const W = 13.2, D = 12.0, H = 4.35;

  const P = {
    gold: M.metal('trn-gold', '#d6b063', { rough: 0.28, metal: 0.92 }),
    goldDim: M.metal('trn-goldD', '#b28e46', { rough: 0.34, metal: 0.88 }),
    goldCeil: M.metal('trn-goldC', '#c2a156', { rough: 0.62, metal: 0.36 }),
    wood: M.wood('trn-wood', '#b0804a', { seed: 71, repeat: [1.5, 1.5], rough: 0.42, normal: 1.3 }),
    woodD: M.wood('trn-woodD', '#7d5630', { seed: 73, repeat: [1.5, 1.5], rough: 0.48, normal: 1.3 }),
    woodL: M.wood('trn-woodL', '#c99a62', { seed: 75, repeat: [1.5, 1.5], rough: 0.4, normal: 1.3 }),
    dado: M.paint('trn-dado', '#e9dfc8', { rough: 0.62 }),
    panel: M.paint('trn-panel', '#f2ead7', { rough: 0.58 }),
    frame: M.wood('trn-frame', '#d9c8a4', { seed: 77, repeat: [2, 2], rough: 0.55, normal: 0.8 }),
    rail: M.paint('trn-rail', '#f4ecd9', { rough: 0.5 }),
    base: M.wood('trn-base', '#a17b4c', { seed: 79, repeat: [3, 1], rough: 0.55, normal: 0.8 }),
    pil: M.paint('trn-pil', '#efe5cf', { rough: 0.55 }),
    ceil: M.plaster('trn-ceil', '#f5efdf', { repeat: [2.6, 2.3], rough: 0.95, normal: 0.32 }),
    ceilBeam: M.wood('trn-cbeam', '#c7a877', { seed: 81, repeat: [3, 1], rough: 0.66, normal: 0.9 }),
    marble: M.marble('trn-marble', '#efe8da', { seed: 83, repeat: [1, 1], rough: 0.24, normal: 1.0, nScale: 0.3 }),
    marbleD: M.marble('trn-marbleD', '#4a4f58', { seed: 85, repeat: [1, 1], rough: 0.26, normal: 1.0, nScale: 0.3, metal: 0.1 }),
    teal: M.plain('trn-teal', '#1f7d7a', { rough: 0.92, seed: 11, repeat: [2, 2] }),
    tealD: M.plain('trn-tealD', '#145a5c', { rough: 0.94, seed: 13, repeat: [2, 2] }),
    glowWarm: M.paint('trn-glowW', '#fff0d2', { rough: 0.6, emissive: '#ffd08a', emissiveIntensity: 2.4 }),
    glowBulb: M.paint('trn-bulb', '#fff6e2', { rough: 0.3, emissive: '#ffe0a6', emissiveIntensity: 3.3 }),
    crystal: M.paint('trn-crystal', '#f2f8fa', { rough: 0.06, metal: 0.08, emissive: '#ffecc8', emissiveIntensity: 0.5, transparent: true, opacity: 0.75 }),
    glass: M.glass('glass', '#d7ecf2', 0.26),
    wine: M.plain('wine', '#6e1224', { rough: 0.1, transparent: true, opacity: 0.84, depthWrite: false }),
    whisky: M.plain('whisky', '#b25f1c', { rough: 0.12, transparent: true, opacity: 0.86, depthWrite: false }),
    book1: M.paint('book1', '#8a3b30', { rough: 0.85 }), book3: M.paint('book3', '#c9b26a', { rough: 0.85 }),
    book4: M.paint('book4', '#e2d8c2', { rough: 0.85 }),
    matBoard: M.paint('trn-mat', '#f4efe2', { rough: 0.9 }),
    leafA: M.paint('leafA', '#2f7a52', { rough: 0.5, side: THREE.DoubleSide }),
    leafB: M.paint('leafB', '#42986a', { rough: 0.5, side: THREE.DoubleSide }),
    trunk: M.paint('trunk', '#5a4330', { rough: 0.85 }),
    soil: M.paint('soil', '#3a2a1c', { rough: 0.95 }),
    pot: M.paint('trn-pot', '#e8dcc2', { rough: 0.42, metal: 0.05 }),
    halo: haloMat('#ffd9a0', 0.45),
    candle: M.paint('trn-candle', '#f8e7bc', { rough: 0.5, emissive: '#ffe3a8', emissiveIntensity: 1.2 }),
  };
  const wallMat = M.damask('trn-wall', '#ecdfc6', { kind: 'tournament', repeat: [5.6, 2.2], rough: 0.88, normal: 0.9 });
  const S = buildShell(root, b, M, {
    W, D, H,
    floorFn: () => carpetCanvas('tournament'), floorKey: 'carpet|tournament', floorRepeat: [6.6, 6.0], floorRough: 0.94, floorNormal: 1.3, floorNScale: 0.5,
    wallMat, ceilMat: P.ceil,
  });
  const blobRoom = blobMat(0.5);
  const blobFurn = blobMat(0.44);

  // floor emblem inlay (large pale-blue POKER lockup + rings; the play table hides the centre)
  {
    const t = envTex('floorEmblem', floorEmblemCanvas, { repeat: [1, 1], aniso: 16 });
    const mat = new THREE.MeshStandardMaterial({ map: t, roughness: 0.95, metalness: 0, transparent: true, opacity: 0.92, depthWrite: false });
    mat.name = 'trn-floorEmblem';
    b.add(new THREE.PlaneGeometry(8.6, 6.05), mat, { x: 0, y: 0.0125, z: -0.15, rx: -Math.PI / 2, cast: false, recv: false });
    // soft contact shadow of the hero table on the carpet
    blob(b, blobRoom, 6.4, 4.1, 0, 0.0, 0.018);
  }

  // ------------------------------------------------------------- joinery ----
  for (const side of ['back', 'front', 'left', 'right']) {
    addWainscot(b, S.walls[side], M, { h: 1.15, dado: P.dado, panel: P.panel, frame: P.frame, rail: P.rail, base: P.base, gold: P.gold, bayW: side === 'back' || side === 'front' ? 1.65 : 1.6, inlay: true });
    addCrown(b, S.walls[side], P.rail, P.gold, H);
    wAdd(b, S.walls[side], new THREE.BoxGeometry(S.walls[side].len - 0.2, 0.03, 0.03), P.glowWarm, 0, H - 0.40, 0.035, { cast: false, recv: false });
  }
  for (const side of ['left', 'right']) {
    const T = S.walls[side];
    for (const lx of [-4.4, -1.5, 1.5, 4.4]) addPilaster(b, T, { lx, y0: 1.2, H, mat: P.pil, gold: P.goldDim });
    for (const cx of [-4.4, -1.5, 1.5, 4.4]) { addWallFrame(b, T, P.frame, cx, 1.62, H - 0.62, 2.15); addWallFrame(b, T, P.goldDim, cx, 1.72, H - 0.72, 1.95); }
  }
  for (const lx of [-6.1, -2.6, 0, 2.6, 6.1]) addPilaster(b, S.walls.back, { lx, y0: 1.2, H, mat: P.pil, gold: P.goldDim });
  for (const lx of [-6.1, -2.9, 2.9, 6.1]) addPilaster(b, S.walls.front, { lx, y0: 1.2, H, mat: P.pil, gold: P.goldDim });

  // ------------------------------------------------------------- ceiling ----
  addCeilingDetail(b, S, { beamMat: P.ceilBeam, goldMat: P.goldCeil, cols: 5, rows: 2, bulbMat: P.glowBulb, housingMat: P.woodD, trimMat: P.goldCeil, spotPair: true, header: true, border: true });
  addCeilingRose(b, 0, -2.2, H, P.goldCeil, 0.5);
  addCeilingRose(b, -3.7, -3.1, H, P.goldCeil, 0.38);
  addChandelier(b, M, 0, H - 0.06, -2.2, 1.16, { gold: P.gold, glow: P.glowBulb, crystal: P.crystal, glass: P.glass, candle: P.candle });
  addChandelier(b, M, -3.7, H - 0.06, -3.1, 0.80, { gold: P.gold, glow: P.glowBulb, crystal: P.crystal, glass: P.glass, candle: P.candle });

  // ------------------------------------------------- back-wall feature sign --
  {
    const T = S.walls.back, cx = 0, cy = 2.86, w = 3.0, h = 0.94;
    // applied teal panel + gold frame behind the sign
    wAdd(b, T, bevelBox(w + 0.36, h + 0.34, 0.06, 0.05, 0.02, 3, 2), P.tealD, cx, cy, 0.05, { cast: false });
    wAdd(b, T, bevelBox(w + 0.44, 0.075, 0.10, 0.03, 0.014, 3, 2), P.gold, cx, cy + h / 2 + 0.19, 0.075, { cast: false });
    wAdd(b, T, bevelBox(w + 0.44, 0.075, 0.10, 0.03, 0.014, 3, 2), P.gold, cx, cy - h / 2 - 0.19, 0.075, { cast: false });
    wAdd(b, T, bevelBox(0.075, h + 0.34, 0.10, 0.03, 0.014, 3, 2), P.gold, cx - w / 2 - 0.19, cy, 0.075, { cast: false });
    wAdd(b, T, bevelBox(0.075, h + 0.34, 0.10, 0.03, 0.014, 3, 2), P.gold, cx + w / 2 + 0.19, cy, 0.075, { cast: false });
    const dtex = envTex('tournamentSign', tournamentSignCanvas, { repeat: [1, 1], aniso: 16 });
    const smat = new THREE.MeshStandardMaterial({ map: dtex, roughness: 0.5, metalness: 0.05, emissive: '#ffffff', emissiveMap: dtex, emissiveIntensity: 0.42 });
    smat.name = 'trn-sign';
    b.add(new THREE.PlaneGeometry(w, h), smat, { x: cx, y: cy, z: -D / 2 + 0.085, ry: 0, cast: false, recv: false });
  }
  for (const sx of [-2.6, 2.6]) addSconce(b, M, { x: sx, y: 2.42, z: -D / 2 + 0.085, ry: 0, goldMat: P.gold, shadeMat: P.glowWarm, haloMat: P.halo, bulbMat: P.glowBulb, crystalMat: P.crystal });
  for (const sx of [-1, 1]) addSconce(b, M, { x: sx * (W / 2 - 0.085), y: 2.42, z: 0.6, ry: sx * -Math.PI / 2, goldMat: P.gold, shadeMat: P.glowWarm, haloMat: P.halo, bulbMat: P.glowBulb, crystalMat: P.crystal });

  // back-wall art panels + consoles between the pilasters
  addPicture(art, M, { builder: b, kind: 'poker', w: 0.86, h: 1.08, x: -4.4, y: 2.28, z: -D / 2 + 0.075, ry: 0, frameMat: P.gold, matMat: P.matBoard, glow: 0.14 });
  addPicture(art, M, { builder: b, kind: 'abstract', w: 0.86, h: 1.08, x: 4.4, y: 2.28, z: -D / 2 + 0.075, ry: 0, frameMat: P.gold, matMat: P.matBoard, glow: 0.12 });
  for (const cx of [-4.4, 4.4]) {
    const cz = -D / 2 + 0.36, cw = 1.9;
    b.add(bevelBox(cw, 0.66, 0.5, 0.03, 0.02, 3, 2), P.wood, { x: cx, y: 0.52, z: cz });
    b.add(bevelBox(cw + 0.08, 0.055, 0.56, 0.02, 0.014, 3, 2), P.marble, { x: cx, y: 0.885, z: cz });
    b.add(new THREE.BoxGeometry(cw - 0.1, 0.09, 0.44), P.woodD, { x: cx, y: 0.15, z: cz });
    for (const dx of [-0.6, 0, 0.6]) {
      b.add(bevelBox(0.54, 0.48, 0.03, 0.02, 0.014, 2, 2), P.woodL, { x: cx + dx, y: 0.52, z: cz + 0.255 });
      b.add(new THREE.SphereGeometry(0.022, 10, 8), P.gold, { x: cx + dx, y: 0.54, z: cz + 0.275 });
    }
    for (const [lx, lz] of [[-cw / 2 + 0.12, 0.16], [cw / 2 - 0.12, 0.16], [-cw / 2 + 0.12, -0.16], [cw / 2 - 0.12, -0.16]]) b.add(lathe([[0.022, 0], [0.038, 0.02], [0.026, 0.08], [0.036, 0.15]], 12), P.gold, { x: cx + lx, y: 0.02, z: cz + lz });
    // decor: big silver trophy cup (left) / vase + books (right)
    if (cx < 0) {
      b.add(lathe([[0.0, 0], [0.14, 0], [0.15, 0.025], [0.08, 0.06], [0.06, 0.12], [0.075, 0.17], [0.16, 0.26], [0.185, 0.40], [0.17, 0.46], [0.16, 0.47]], 26), P.gold, { x: cx, y: 0.915, z: cz });
      for (const sx of [-1, 1]) b.add(new THREE.TorusGeometry(0.075, 0.02, 8, 20, Math.PI * 1.3), P.gold, { x: cx + sx * 0.16, y: 1.31, z: cz, rz: sx > 0 ? -0.5 : Math.PI + 0.5, ry: 0 });
      b.add(new THREE.BoxGeometry(0.16, 0.06, 0.12), P.woodD, { x: cx, y: 0.94, z: cz });
    } else {
      addVase(b, M, { x: cx - 0.5, y: 0.915, z: cz, mat: P.teal, s: 1.05, prof: [[0, 0], [0.07, 0], [0.09, 0.03], [0.11, 0.12], [0.075, 0.22], [0.045, 0.28], [0.06, 0.32], [0.05, 0.335]] });
      addBooksStack(b, M, { x: cx + 0.42, y: 0.915, z: cz, n: 3, ry: 0.18, mats: [P.book1, P.book3, P.book4] });
      addCandlestick(b, M, { x: cx + 0.12, y: 0.915, z: cz + 0.04, s: 0.9, mat: P.gold, candleMat: P.book4 });
    }
    blob(b, blobFurn, 2.3, 0.8, cx, cz + 0.05, 0.019);
  }

  // teal velvet drapes in the back corners
  for (const cx of [-6.25, 6.25]) {
    for (const side of [-1, 1]) {
      const cg = curtainGeo(0.5, 2.6, 4, 0.055, 0.35, Math.round(cx * 7 + side));
      b.add(cg, side < 0 ? P.teal : P.tealD, { x: cx + side * 0.27, y: 0.98, z: -D / 2 + 0.17, cast: true, recv: true });
    }
    b.add(bevelBox(1.3, 0.16, 0.16, 0.03, 0.02, 3, 2), P.woodD, { x: cx, y: 3.76, z: -D / 2 + 0.17 });
    b.add(new THREE.BoxGeometry(1.22, 0.03, 0.03), P.gold, { x: cx, y: 3.68, z: -D / 2 + 0.24 });
    b.add(new THREE.TorusGeometry(0.27, 0.02, 8, 20, Math.PI), P.gold, { x: cx, y: 1.76, z: -D / 2 + 0.235, rx: Math.PI / 2 });
  }

  // ---------------------------------------------- background tournament tables
  // Two partially visible occupied tables (royal-blue hall, teal felt, cream rails, sand chairs, 5 figures each).
  const bg = {
    rail: M.leather('trn-bg-rail', '#d8c7a6', { seed: 5, repeat: [2, 2], rough: 0.62, normal: 1.8 }),
    railTop: M.leather('trn-bg-railTop', '#efe2c6', { seed: 9, repeat: [2, 2], rough: 0.52, normal: 1.8 }),
    wood: M.wood('trn-bg-wood', '#b0804a', { seed: 71, repeat: [1.5, 1.5], rough: 0.48, normal: 1.0 }),
    woodD: M.wood('trn-bg-woodD', '#7d5630', { seed: 73, repeat: [1.5, 1.5], rough: 0.52, normal: 1.0 }),
    felt: M.paint('trn-bg-felt', '#2b8a84', { rough: 0.95, metal: 0 }),
    pip: M.metal('trn-bg-pip', '#e9e2cf', { rough: 0.36, metal: 0.65 }),
    card: M.paint('trn-bg-card', '#f4f2ea', { rough: 0.6 }),
    chairSeat: M.leather('trn-bg-cseat', '#e0cfad', { seed: 31, repeat: [2, 2], rough: 0.56, normal: 1.8 }),
    chairD: M.leather('trn-bg-cdark', '#c4ad86', { seed: 35, repeat: [2, 2], rough: 0.54, normal: 1.8 }),
    stitch: M.paint('stitch', '#f2e8d0', { rough: 0.75 }),
    brass: P.gold, dark: M.paint('trn-bg-dark', '#272220', { rough: 0.6 }),
    chipA: M.paint('trn-bg-chipA', '#c9302c', { rough: 0.5 }), chipB: M.paint('trn-bg-chipB', '#2f8d5b', { rough: 0.5 }),
    chipC: M.paint('trn-bg-chipC', '#26282d', { rough: 0.5 }), chipD: M.paint('trn-bg-chipD', '#d8a536', { rough: 0.5 }),
    skinA: M.paint('trn-bg-skinA', '#e6ba94', { rough: 0.78 }), skinB: M.paint('trn-bg-skinB', '#b07c56', { rough: 0.78 }),
    hairA: M.paint('trn-bg-hairA', '#2a1d16', { rough: 0.85 }), hairB: M.paint('trn-bg-hairB', '#6b4a2c', { rough: 0.85 }), hairC: M.paint('trn-bg-hairC', '#9a9488', { rough: 0.85 }),
    cloth1: M.paint('trn-bg-cloth1', '#2b8f8a', { rough: 0.86 }), cloth2: M.paint('trn-bg-cloth2', '#8a2f3c', { rough: 0.86 }),
    cloth3: M.paint('trn-bg-cloth3', '#d6c39c', { rough: 0.86 }), cloth4: M.paint('trn-bg-cloth4', '#2c3f66', { rough: 0.86 }),
    cloth5: M.paint('trn-bg-cloth5', '#6a7078', { rough: 0.86 }),
    pants: M.paint('trn-bg-pants', '#333842', { rough: 0.88 }),
    hatA: M.paint('trn-bg-hatA', '#a52a34', { rough: 0.86 }), hatB: M.paint('trn-bg-hatB', '#1f8d88', { rough: 0.86 }),
  };
  addBackgroundTable(b, bg, { x: -3.62, z: -3.72, ry: 0.42, s: 0.86, seed: 2 });
  addBackgroundTable(b, bg, { x: 3.62, z: -3.60, ry: -0.40, s: 0.86, seed: 5 });
  blob(b, blobRoom, 3.4, 2.4, -3.55, -3.72, 0.019);
  blob(b, blobRoom, 3.4, 2.4, 3.55, -3.60, 0.019);

  // ------------------------------------------------------------ plants -------
  addPlant(b, M, { x: -5.95, z: -5.3, s: 1.18, style: 'palm', leafA: P.leafA, leafB: P.leafB, potMat: P.pot, rimMat: P.gold, soilMat: P.soil, trunk: P.trunk, leafScale: 1.05 });
  addPlant(b, M, { x: 5.95, z: -5.3, s: 1.18, style: 'palm', leafA: P.leafA, leafB: P.leafB, potMat: P.pot, rimMat: P.gold, soilMat: P.soil, trunk: P.trunk, leafScale: 1.05 });
  addPlant(b, M, { x: -5.9, z: 4.9, s: 1.05, style: 'ficus', leafA: P.leafA, leafB: P.leafB, potMat: P.pot, rimMat: P.gold, soilMat: P.soil, trunk: P.trunk });
  addPlant(b, M, { x: 5.9, z: 4.9, s: 1.05, style: 'ficus', leafA: P.leafA, leafB: P.leafB, potMat: P.pot, rimMat: P.gold, soilMat: P.soil, trunk: P.trunk });
  for (const [px, pz, r] of [[-5.85, -5.2, 1.5], [5.85, -5.2, 1.5], [-5.8, 4.82, 1.3], [5.8, 4.82, 1.3]]) blob(b, blobFurn, r, r, px, pz, 0.019);

  // front + side wall art (reverse / wide views)
  addPicture(art, M, { builder: b, kind: 'deco', w: 0.98, h: 1.12, x: -4.4, y: 2.3, z: D / 2 - 0.075, ry: Math.PI, frameMat: P.gold, matMat: P.matBoard, glow: 0.13 });
  addPicture(art, M, { builder: b, kind: 'sunset', w: 1.06, h: 1.24, x: 0, y: 2.3, z: D / 2 - 0.075, ry: Math.PI, frameMat: P.gold, matMat: P.matBoard, glow: 0.14 });
  addPicture(art, M, { builder: b, kind: 'flowers', w: 0.92, h: 1.14, x: 4.4, y: 2.3, z: D / 2 - 0.075, ry: Math.PI, frameMat: P.gold, matMat: P.matBoard, glow: 0.13 });
  addPicture(art, M, { builder: b, kind: 'city', w: 1.0, h: 1.22, x: -W / 2 + 0.075, y: 2.3, z: 0.75, ry: Math.PI / 2, frameMat: P.gold, matMat: P.matBoard, glow: 0.13 });
  addPicture(art, M, { builder: b, kind: 'poker', w: 0.94, h: 1.2, x: W / 2 - 0.075, y: 2.3, z: 0.75, ry: -Math.PI / 2, frameMat: P.gold, matMat: P.matBoard, glow: 0.16 });

  // -------------------------------------------------------------- lighting ---
  const hemi = new THREE.HemisphereLight('#fff8ec', '#cdb58f', 0.95); root.add(hemi);
  const key = keySpot(root, '#fff4e4', 30, [-0.2, 3.95, 1.15], [0, 0.8, -0.1], opts);
  const fill = fillSpot(root, '#fff2de', 12, [1.4, 5.4, 4.2], [0, 0.9, 0]);
  const frontFill = pLight(root, '#fff3e2', 5.4, 15, 0, 3.5, 2.4, 1.5);
  const chL1 = pLight(root, '#ffdca6', 5.2, 12, 0, 3.55, -2.05, 1.6);
  const chL2 = pLight(root, '#ffdca6', 3.2, 10, -3.7, 3.62, -3.05, 1.6);
  const backFill = pLight(root, '#fff0d8', 4.2, 12, 0, 3.0, -4.7, 1.5);
  const sideL = pLight(root, '#ffe6c4', 2.4, 9, -5.5, 2.7, 0.6, 1.7);
  const sideR = pLight(root, '#ffe6c4', 2.4, 9, 5.5, 2.7, 0.6, 1.7);
  const lights = [key, fill, frontFill, chL1, chL2, backFill, sideL, sideR];
  return finish(root, b, lights, key, () => {
    const t = performance.now() * 0.001;
    chL1.intensity = 5.2 + Math.sin(t * 1.3) * 0.1;
    chL2.intensity = 3.2 + Math.sin(t * 1.7 + 1.1) * 0.08;
    frontFill.intensity = 5.4 + Math.sin(t * 1.1) * 0.08;
  });
}

// ----------------------------------------------------------------- export ----
export function buildRoom(roomId, opts = {}) {
  let r;
  if (roomId === 'apartment') r = buildApartment(opts);
  else if (roomId === 'casino') r = buildCasino(opts);
  else if (roomId === 'tournament') r = buildTournamentHall(opts);
  else if (roomId === 'wardrobe') r = buildWardrobe(opts);
  else r = buildLounge(opts);
  r.roomId = roomId;
  r.group.userData.room = r;
  return r;
}
