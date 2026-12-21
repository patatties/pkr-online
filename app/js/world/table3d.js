// PKR world — high-poly oval racetrack poker table, sculpted club chairs, name plates, dealer puck,
// dealer station and layout helpers. Static geometry of table + chairs is merged per material (Builder).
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
  railTop: 0.862,
  aFelt: 1.64, bFelt: 0.79,
  aRail: 1.845, bRail: 0.995,
  boardZ: -0.29,
  boardSpacing: 0.216,
  pot: { x: 0, z: 0.18 },
  // pot amount plaque: lies flat on the felt between the pot chips and the hero's hole cards.
  // Being coplanar with the felt it can never cover a board card from any camera angle (QA issue 2b).
  potLabelZ: 0.348, potLabelW: 0.50,
  heroCardZ: 0.60,
};

const ROOM_STYLE = {
  apartment: { rail: '#503423', railTop: '#61412c', wood: '#6b4527', woodD: '#4b2f1a', woodL: '#8b5e37', cushion: '#5b3c28', chairWood: '#6d4728', chairSeat: '#5c3d29', chairD: '#3a2518', pip: '#c9a46a' },
  lounge: { rail: '#1f2c38', railTop: '#283a4c', wood: '#1a232d', woodD: '#10171e', woodL: '#2b3c4e', cushion: '#2c3e50', chairWood: '#22303d', chairSeat: '#33485c', chairD: '#1b2938', pip: '#c9a24a' },
  casino: { rail: '#3d181b', railTop: '#4f2025', wood: '#3a1e16', woodD: '#24110c', woodL: '#5c2e1f', cushion: '#521c22', chairWood: '#44241a', chairSeat: '#611f26', chairD: '#34121a', pip: '#d6a94a' },
};

function seatEllipse(n) {
  return n > 6 ? { a: 2.54, b: 1.56 } : { a: 2.28, b: 1.40 };
}

// Seat layout: hero (seat 0) sits bottom-centre, the DEALER sits top-centre on the far long side,
// so the top-centre slot is kept free. The other n-1 seats run clockwise around both long sides,
// mirrored about the hero–dealer axis (for even n the left side carries the extra seat).
// Returns theta in the old convention (x = a*sin(theta), z = b*cos(theta); clockwise = negative).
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
// nearest point on the felt edge to seat i (pulled `inset` metres toward the table centre): the spot where a
// player's chips sit on the felt within arm's reach (corner seats sit beside the oval, so the radial line is not the shortest way)
export function feltSpotFor(i, n, inset = 0.06) {
  const p = seatPos(i, n), th = seatAngle(i, n);
  let bx = 0, bz = 0, bd = 1e9;
  for (let k = -14; k <= 14; k++) {
    const ph = th + k * 0.045; const ex = TABLE.aFelt * Math.sin(ph), ez = TABLE.bFelt * Math.cos(ph);
    const d = Math.hypot(ex - p.x, ez - p.z);
    if (d < bd) { bd = d; bx = ex; bz = ez; }
  }
  const ux = (bx - p.x) / (bd || 1), uz = (bz - p.z) / (bd || 1);
  return { x: bx - ux * inset, z: bz - uz * inset, dist: bd + inset };
}
export function seatFacing(i, n) {
  const p = seatPos(i, n);
  return Math.atan2(-p.x, -p.z);
}

export function formatChips(n) {
  const v = Math.abs(Number(n) || 0);
  if (Math.abs(v - Math.round(v)) > 0.004) {
    return '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  return '$' + Math.round(v).toLocaleString('en-US');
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
      // chair leather (pebbled, full PBR maps)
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
    const S = this.style, T = TABLE, b = this._b, mm = this.mat;

    // ---- felt (cloth with weave normal map; exact same radius / height as before)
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

    // ---- padded leather rail (multi-layer: wooden trim, main rail, soft top pad, pipings, stitches)
    // wooden outer trim ring under the rail
    b.add(ellipseBand(T.aRail - 0.005, T.bRail - 0.005, T.aRail - 0.085, T.bRail - 0.085, 0.075, 0.012, 3, 104), mm.wood, { y: 0.652 });
    // brass bead under the wooden trim
    b.add(ellipseTube(T.aRail - 0.035, T.bRail - 0.035, 0.662, 0.011, 120, 6), mm.pip, { });
    // main padded rail
    b.add(ellipseBand(T.aRail - 0.03, T.bRail - 0.03, T.aFelt + 0.005, T.bFelt + 0.005, 0.055, 0.03, 5, 104), mm.rail, { y: 0.775 });
    // soft top pad
    b.add(ellipseBand(T.aRail - 0.085, T.bRail - 0.085, T.aFelt + 0.055, T.bFelt + 0.055, 0.018, 0.018, 4, 104), mm.railTop, { y: 0.842 });
    // inner leather bead where the felt meets the rail
    b.add(ellipseTube(T.aFelt + 0.022, T.bFelt + 0.022, T.feltY + 0.012, 0.017, 112, 8), mm.chairD, {});
    // gold piping rings on the pad
    b.add(ellipseTube(T.aRail - 0.155, T.bRail - 0.15, 0.8775, 0.012, 130, 8), mm.pip, {});
    b.add(ellipseTube(T.aFelt + 0.052, T.bFelt + 0.052, 0.8765, 0.0075, 120, 6), mm.pip, {});
    // cream rolled-leather seam between pad and rail
    b.add(ellipseTube(T.aRail - 0.118, T.bRail - 0.118, 0.872, 0.006, 120, 5), mm.stitch, { cast: false });

    // saddle-stitch rows (instanced: 2 rows on top + 1 vertical row on the rail flank)
    {
      const topGeo = new THREE.BoxGeometry(0.0075, 0.0045, 0.034);
      const sideGeo = new THREE.BoxGeometry(0.006, 0.032, 0.0075);
      const rows = [
        { a: T.aFelt + 0.045, b: T.bFelt + 0.045, y: 0.8792, n: 170 },
        { a: T.aRail - 0.10, b: T.bRail - 0.10, y: 0.8792, n: 170 },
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
      const ea = T.aRail - 0.004, eb = T.bRail - 0.004;
      for (let k = 0; k < nS; k++) {
        const t = (k / nS) * TAU;
        q.setFromAxisAngle(up, Math.atan2(ea * Math.cos(t), -eb * Math.sin(t)));
        pos.set(ea * Math.sin(t), 0.812, eb * Math.cos(t));
        m4.compose(pos, q, sc); instS.setMatrixAt(k, m4);
      }
      instS.instanceMatrix.needsUpdate = true; instS.castShadow = false; instS.receiveShadow = false; instS.name = 't-stitch-side';
      this.static.add(instS);
    }

    // ---- apron (table skirt) with raised panels, brass inlay lines and medallions
    b.add(ellipseBand(T.aRail - 0.06, T.bRail - 0.06, T.aRail - 0.15, T.bRail - 0.15, 0.30, 0.012, 2, 104), mm.woodD, { y: 0.34 });
    {
      const nP = 26, pa = T.aRail - 0.05, pb = T.bRail - 0.05;
      for (let k = 0; k < nP; k++) {
        const t = (k / nP) * TAU + 0.06;
        const x = pa * Math.sin(t), z = pb * Math.cos(t);
        // outward normal of the ellipse at t
        const nx = Math.sin(t) / pa, nz = Math.cos(t) / pb, l = Math.hypot(nx, nz) || 1;
        const ry = Math.atan2(nx / l, nz / l);
        b.add(bevelBox(0.27, 0.2, 0.024, 0.02, 0.012, 2, 2), mm.woodL, { x, y: 0.494, z, ry });
        b.add(new THREE.BoxGeometry(0.32, 0.025, 0.018), mm.woodD, { x: x + (nx / l) * 0.008, y: 0.607, z: z + (nz / l) * 0.008, ry, cast: false });
        b.add(new THREE.BoxGeometry(0.32, 0.025, 0.018), mm.woodD, { x: x + (nx / l) * 0.008, y: 0.381, z: z + (nz / l) * 0.008, ry, cast: false });
      }
      // brass inlay lines along the apron
      b.add(ellipseTube(T.aRail - 0.044, T.bRail - 0.044, 0.638, 0.0085, 130, 6), mm.pip, {});
      b.add(ellipseTube(T.aRail - 0.044, T.bRail - 0.044, 0.348, 0.0085, 130, 6), mm.pip, {});
      // 4 brass medallions (front/back/left/right)
      for (const [mx, mz, ry] of [[0, T.bRail - 0.04, 0], [0, -(T.bRail - 0.04), Math.PI], [T.aRail - 0.04, 0, Math.PI / 2], [-(T.aRail - 0.04), 0, -Math.PI / 2]]) {
        b.add(new THREE.CylinderGeometry(0.072, 0.072, 0.022, 26), mm.pip, { x: mx, y: 0.494, z: mz, rx: Math.PI / 2, ry });
        b.add(new THREE.CylinderGeometry(0.052, 0.052, 0.026, 24), mm.woodD, { x: mx, y: 0.494, z: mz, rx: Math.PI / 2, ry, cast: false });
        b.add(new THREE.TorusGeometry(0.06, 0.008, 6, 24), mm.pip, { x: mx, y: 0.494, z: mz + (mz > 0 ? 0.012 : mz < 0 ? -0.012 : 0), rx: Math.PI / 2, ry: ry + Math.PI / 2, cast: false });
      }
    }

    // ---- cup holders beside every seat (dark recess + brass rim + leather coaster)
    for (let i = 0; i < this.seatCount; i++) {
      const th = seatAngle(i, this.seatCount) + 0.11;
      const cx = (T.aRail - 0.102) * Math.sin(th), cz = (T.bRail - 0.102) * Math.cos(th);
      b.add(new THREE.CylinderGeometry(0.058, 0.052, 0.018, 20), mm.cupDark, { x: cx, y: 0.879, z: cz, cast: false });
      b.add(new THREE.TorusGeometry(0.057, 0.008, 6, 24), mm.pip, { x: cx, y: 0.889, z: cz, rx: Math.PI / 2, cast: false });
      b.add(new THREE.CylinderGeometry(0.05, 0.05, 0.004, 20), mm.chairD, { x: cx, y: 0.8895, z: cz, cast: false });
    }

    // ---- drinks & bottle on the felt (kept between the betting positions, same spots as before)
    {
      const drink = (x, z, filled) => {
        addGlass(b, this.M, { kind: 'tumbler', x, y: T.feltY + 0.002, z, mat: mm.glass, liquidMat: filled ? mm.whisky : null });
      };
      const mid = seatAngle(1, this.seatCount) / 2, r = 0.93;
      drink(T.aFelt * r * Math.sin(mid), T.bFelt * r * Math.cos(mid), 1);
      drink(-T.aFelt * r * Math.sin(mid), T.bFelt * r * Math.cos(mid), 1);
      const ba = (seatAngle(1, this.seatCount) + seatAngle(2, this.seatCount)) / 2;
      const bx = T.aFelt * 0.86 * Math.sin(ba), bz = T.bFelt * 0.86 * Math.cos(ba);
      addBottle(b, this.M, { x: bx, y: T.feltY + 0.004, z: bz, h: 0.31, mat: mm.bottle, labelMat: mm.label, capMat: mm.pip });
    }

    // ---- pedestal: moulded plinth, turned & fluted column, under-table collar, brass trim, padded footrest ring
    b.add(lathe([[0.0, 0.0], [0.95, 0.0], [0.97, 0.02], [0.93, 0.055], [0.86, 0.08], [0.78, 0.088]], 44), mm.woodD, { y: 0.012, sz: 0.6 });
    b.add(ellipseBand(0.975, 0.585, 0.90, 0.54, 0.022, 0.008, 2, 64), mm.pip, { y: 0.078 });
    // turned column
    b.add(lathe([[0.40, 0.0], [0.43, 0.025], [0.36, 0.06], [0.28, 0.11], [0.255, 0.16], [0.29, 0.22], [0.36, 0.27], [0.46, 0.3], [0.52, 0.31]], 36), mm.wood, { y: 0.095 });
    // fluting ribs around the column
    for (let k = 0; k < 18; k++) {
      const a = (k / 18) * TAU;
      b.add(new THREE.CylinderGeometry(0.024, 0.024, 0.19, 8), mm.woodD, { x: Math.cos(a) * 0.278, y: 0.185, z: Math.sin(a) * 0.278 });
    }
    b.add(new THREE.TorusGeometry(0.30, 0.018, 8, 30), mm.pip, { x: 0, y: 0.118, z: 0, rx: Math.PI / 2 });
    b.add(new THREE.TorusGeometry(0.30, 0.016, 8, 30), mm.pip, { x: 0, y: 0.262, z: 0, rx: Math.PI / 2 });
    // under-table collar (flattened dome)
    b.add(lathe([[0.0, 0.0], [0.99, 0.0], [0.94, 0.028], [0.64, 0.072], [0.46, 0.086]], 40), mm.woodD, { y: 0.252, sz: 0.56 });
    // padded footrest ring around the pedestal, brass core + spokes
    b.add(ellipseTube(0.95, 0.60, 0.168, 0.036, 84, 10), mm.railTop, {});
    b.add(ellipseTube(0.985, 0.625, 0.168, 0.012, 84, 6), mm.pip, {});
    b.add(ellipseTube(0.915, 0.575, 0.168, 0.012, 84, 6), mm.pip, {});
    for (const a of [0.7, Math.PI - 0.7, Math.PI + 0.7, -0.7]) {
      b.add(new THREE.BoxGeometry(0.56, 0.045, 0.05), mm.woodD, { x: Math.cos(a) * 0.52, y: 0.168, z: Math.sin(a) * 0.34, ry: -a + Math.PI / 2 });
    }
    // soft contact shadow under the table
    const blobMat = new THREE.MeshBasicMaterial({ map: makeTex(contactShadowTexture()), transparent: true, opacity: 0.55, depthWrite: false, color: '#000000' });
    b.add(new THREE.PlaneGeometry(1, 1), blobMat, { y: 0.019, rx: -Math.PI / 2, sx: 4.4, sy: 2.9, cast: false, recv: false });
  }

  _buildDealerButton() {
    const tex = dealerButtonTexture();
    const side = new THREE.MeshStandardMaterial({ color: '#f2efe4', roughness: 0.45 });
    const top = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.45 });
    const geo = new THREE.CylinderGeometry(0.052, 0.052, 0.018, 32);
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
    const S = this.style, n = this.seatCount, b = this._b, mm = this.mat;
    const chairM = { wood: mm.chairWood, leather: mm.chairSeat, leatherD: mm.chairD, stitch: mm.stitch, brass: mm.pip, dark: mm.dark };
    const blobMat = new THREE.MeshBasicMaterial({ map: makeTex(contactShadowTexture()), transparent: true, opacity: 0.55, depthWrite: false, color: '#000000' });
    for (let i = 0; i < n; i++) {
      const p = seatPos(i, n);
      addClubChair(b, chairM, { x: p.x, z: p.z, ry: seatFacing(i, n), scale: 1.02, wide: 1.0 });
      b.add(new THREE.PlaneGeometry(1, 1), blobMat, { x: p.x, y: 0.019, z: p.z + 0.02, rx: -Math.PI / 2, sx: 1.28, sy: 1.28, cast: false, recv: false });
    }
    void S;
  }

  // ------------------------------------------------------- dealer station -----
  _buildDealerStation() {
    const S = this.style, T = TABLE;
    const g = new THREE.Group(); g.name = 'dealer-station'; g.visible = false; this.group.add(g); this.dealerStation = g;
    const M = new MatStore();
    const wood = M.wood('d-wood', S.wood, { seed: 13, repeat: [1.2, 1.2], rough: 0.42, normal: 1.2 });
    const woodD = M.wood('d-woodD', S.woodD, { seed: 17, repeat: [1.2, 1.2], rough: 0.48, normal: 1.2 });
    const pipM = M.metal('d-pip', S.pip, { rough: 0.26, metal: 0.95 });
    const cSeat = M.leather('d-seat', S.chairSeat, { seed: 33, repeat: [2.2, 2.2], rough: 0.5, normal: 2.2 });
    const cLeaD = M.leather('d-leaD', S.chairD, { seed: 37, repeat: [2.2, 2.2], rough: 0.48, normal: 2.2 });
    const cWood = M.wood('d-chairWood', S.chairWood, { seed: 23, repeat: [1.6, 1.6], rough: 0.46, normal: 1.2 });
    const stitch = M.paint('d-stitch', '#efe3c8', { rough: 0.72 });
    const dark = M.paint('d-dark', '#090c10', { rough: 0.5, metal: 0.3 });
    const b = new Builder();
    addClubChair(b, { wood: cWood, leather: cSeat, leatherD: cLeaD, stitch, brass: pipM, dark }, { x: 0, z: 0, ry: 0, scale: 1.0 });
    // card shoe (dealer's right) — bevelled wooden body, brass fittings, sloped card-back deck
    const PAD_Y = 0.878;
    const shoe = (px, pz, ry) => {
      const cs = Math.cos(ry), sn = Math.sin(ry);
      const A = (geo, mat, lx, ly, lz, extra = {}) => b.add(geo, mat, { x: px + lx * cs + lz * sn, y: ly, z: pz - lx * sn + lz * cs, ry: ry + (extra.ry || 0), rx: extra.rx || 0, rz: extra.rz || 0, cast: extra.cast });
      A(bevelBox(0.23, 0.024, 0.33, 0.03, 0.01, 2, 1), woodD, 0, PAD_Y - 0.004, 0);
      A(bevelBox(0.18, 0.09, 0.25, 0.025, 0.014, 3, 2), wood, 0, PAD_Y + 0.05, 0);
      A(bevelBox(0.15, 0.016, 0.2, 0.02, 0.008, 2, 1), woodD, 0, PAD_Y + 0.092, -0.01, { rx: -0.16 });
      A(bevelBox(0.15, 0.02, 0.03, 0.01, 0.008, 2, 1), pipM, 0, PAD_Y + 0.086, 0.12);
      A(new THREE.CylinderGeometry(0.01, 0.01, 0.12, 8), pipM, 0.095, PAD_Y + 0.05, 0, { rx: Math.PI / 2 });
    };
    shoe(0.52, 0.305, -0.30);
    // discard rack (dealer's left): shallow tray, felt liner, mucked cards + cut card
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
    drop(-0.52, 0.305, 0.28);
    b.finalize(g);
    // card-back props (unique textures -> separate meshes)
    const backTex = cardBackTexture();
    const cardMat = new THREE.MeshStandardMaterial({ map: backTex, roughness: 0.42 });
    const deck = new THREE.Group(); deck.position.set(0.52, PAD_Y + 0.098, 0.305); deck.rotation.y = -0.30; g.add(deck);
    const dt = new THREE.Mesh(new THREE.PlaneGeometry(0.13, 0.2), cardMat); dt.rotation.x = -Math.PI / 2 - 0.16; dt.position.set(0, 0.0, -0.01); deck.add(dt);
    const cf = new THREE.Mesh(new THREE.PlaneGeometry(0.13, 0.055), cardMat); cf.position.set(0, -0.035, 0.12); cf.rotation.x = -0.12; deck.add(cf);
    const discMat = new THREE.MeshStandardMaterial({ map: backTex, roughness: 0.42, color: '#d9d6cf' });
    const cutMat = new THREE.MeshStandardMaterial({ color: '#f1e2a8', roughness: 0.7 });
    for (let k = 0; k < 5; k++) {
      const card = new THREE.Mesh(new THREE.PlaneGeometry(0.105, 0.152), discMat);
      card.rotation.x = -Math.PI / 2 + (k % 2 ? 0.035 : -0.02); card.rotation.z = (k - 2) * 0.15;
      card.position.set(-0.52 + (k - 1.5) * 0.007 * Math.cos(0.28) + 0.003, PAD_Y + 0.043 + k * 0.0022, 0.305 + (k - 2) * 0.007 * Math.sin(0.28));
      card.rotation.y = 0.28 - Math.PI / 2 + Math.PI / 2;
      g.add(card);
    }
    const cut = new THREE.Mesh(new THREE.PlaneGeometry(0.105, 0.034), cutMat);
    cut.rotation.x = -Math.PI / 2; cut.rotation.z = 0.5; cut.position.set(-0.51, PAD_Y + 0.056, 0.302); g.add(cut);
    // contact shadow under the dealer chair
    const blob = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: makeTex(contactShadowTexture()), transparent: true, opacity: 0.55, depthWrite: false, color: '#000000' }));
    blob.rotation.x = -Math.PI / 2; blob.scale.set(1.3, 1.3, 1); blob.position.set(0, 0.019, 0.02); blob.renderOrder = 1; g.add(blob);
  }

  setDealerStation(on, x = 0, z = -1.16, ry = 0) {
    if (on) {
      if (!this.dealerStation) this._buildDealerStation();
      this.dealerStation.visible = true; this.dealerStation.position.set(x, 0, z); this.dealerStation.rotation.y = ry;
    } else if (this.dealerStation) this.dealerStation.visible = false;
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
    // name plates are ~20% smaller than before so every seat fits comfortably in the HUD-safe area
    const o = this._makeSprite(c, 0.70, 0.20);
    o.sprite.renderOrder = 12;
    o.mat.depthTest = false;   // plates always stay readable in front of avatars/rail
    // The hero's own 3D plate is hidden (the HUD shows the hero's stack in its bottom panel).
    o.hidden = i === 0;
    o.baseY = 1.07;
    if (!o.hidden) {
      // plate hovers between the player and the table centre, in front of the rail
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
    const n = this.seatCount, th = seatAngle(seatIndex, n);
    const thOff = th - 0.32; // sit on the button's right side toward the next seat
    const x = 1.36 * Math.sin(thOff), z = 0.64 * Math.cos(thOff);
    this.button.position.set(x, TABLE.feltY + 0.010, z);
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
      const bp = this.betPos(i);
      const lo = this.labelPos(i); o.sprite.position.set(lo.x, TABLE.feltY + 0.265, lo.z);
      o.sprite.visible = false; o.sprite.renderOrder = 11;
      this.ui.add(o.sprite);
      this.betLabels.push(o);
    }
  }
  _buildPotLabel() {
    // Flat "Pot $X" plaque printed on the felt (was a floating billboard sprite that covered board cards
    // in low oblique camera shots). Rounded pill drawn on the canvas, laid flat just above the felt cloth.
    const c = document.createElement('canvas'); c.width = 360; c.height = 100;
    const tex = makeTex(c); tex.anisotropy = 8;
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false });
    const w = TABLE.potLabelW, h = w * (c.height / c.width);
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(TABLE.pot.x, TABLE.feltY + 0.0045, TABLE.potLabelZ);
    mesh.visible = false; mesh.renderOrder = 11;
    mesh.name = 'pot-label';
    this.ui.add(mesh);
    this.potLabel = { sprite: mesh, tex, canvas: c, ctx: c.getContext('2d'), mat, worldW: w, worldH: h };
  }
  _buildHoverLabels() {
    // hidden helper: gives sprites a slight float anchor
    this._t = 0;
  }

  setBetLabel(i, text) {
    if (i < 0 || i >= this.seatCount) return;
    const o = this.betLabels[i];
    if (text === null || text === undefined || text === '') { o.sprite.visible = false; return; }
    drawPill(o.canvas, text, { size: 54, border: 'rgba(255,215,120,0.75)', bg: 'rgba(10,14,18,0.90)' });
    o.tex.needsUpdate = true;
    o.sprite.visible = true;
    const lo = this.labelPos(i); o.sprite.position.set(lo.x, TABLE.feltY + 0.265, lo.z);
  }
  // label anchor: higher than before (clears the flat pot plaque) and the hero's label sits beside his cards, not on them
  labelPos(i) {
    const bp = this.betPos(i);
    if (i === 0) return { x: bp.x + 0.17, z: bp.z - 0.03 };
    return { x: bp.x, z: bp.z - 0.03 };
  }
  setPotLabel(text) {
    const o = this.potLabel;
    if (text === null || text === undefined || text === '') { o.sprite.visible = false; return; }
    drawPill(o.canvas, text, { size: 62, border: 'rgba(255,215,120,0.85)', bg: 'rgba(10,14,18,0.92)', color: '#ffe7a8' });
    o.tex.needsUpdate = true;
    o.sprite.visible = true;
  }

  // -------------------------------------------------------------- layout -----
  betPos(i) {
    // bet spots sit inside the arm's reach of the seated players (the hand really pushes the chips there)
    if (i === 0) return { x: 0.27, z: 0.55 };
    const sp = feltSpotFor(i, this.seatCount, 0.15);
    return { x: sp.x, z: sp.z };
  }
  // resting place for a hole card (k of count), plus yaw
  holeCardPos(i, k, count, isHero) {
    const n = this.seatCount, th = seatAngle(i, n);
    const spacing = 0.095;
    const fan = count > 2 ? 0.145 : 0.15; // hero cards fanned wide enough to read both from the pulled-back hero camera
    if (i === 0) {
      const x = (k - (count - 1) / 2) * fan;
      return { x, z: TABLE.heroCardZ - Math.abs(k - (count - 1) / 2) * 0.018, yaw: (k - (count - 1) / 2) * 0.09 };
    }
    const dirX = Math.sin(th), dirZ = Math.cos(th);
    const tx = -dirZ, tz = dirX; // tangent (to the right when looking from seat)
    const cx = 0.80 * TABLE.aFelt * dirX, cz = 0.80 * TABLE.bFelt * dirZ;
    const half = (k - (count - 1) / 2) * spacing;
    return { x: cx + tx * half, z: cz + tz * half, yaw: Math.atan2(dirX, dirZ) };
  }
  boardPos(k) {
    return { x: (k - 2) * TABLE.boardSpacing, z: TABLE.boardZ };
  }
  potPos() { return { x: TABLE.pot.x, z: TABLE.pot.z }; }
  platePos(i) { const p = seatPos(i, this.seatCount); return { x: p.x * 0.8, z: p.z * 0.8 }; }

  update(dt) {
    this._t += dt;
    if (this.activeRing.visible) {
      const s = 1 + Math.sin(this._t * 4.2) * 0.07;
      this.activeRing.scale.set(s, 1, s);
      this.activeRing.material.emissiveIntensity = 1.1 + Math.sin(this._t * 4.2) * 0.5;
    }
    // gentle plate bob for the active player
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
