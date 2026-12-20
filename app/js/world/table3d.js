// PKR world — oval racetrack poker table, chairs, name plates, dealer puck, layout helpers.
import * as THREE from '../../vendor/three/three.module.js';
import {
  makeTex, feltTexture, drawPlate, drawPill, dealerButtonTexture, leatherTexture, normalFromCanvas,
  contactShadowTexture, cardBackTexture, mkCanvas,
} from './textures.js';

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
  apartment: { rail: '#4e3322', railTop: '#5d3e29', wood: '#6b4527', woodD: '#4b2f1a', cushion: '#5b3c28', chairWood: '#6d4728', chairSeat: '#5a3b27', pip: '#c9a46a' },
  lounge: { rail: '#1f2c38', railTop: '#273748', wood: '#1a232d', woodD: '#10171e', cushion: '#2c3e50', chairWood: '#22303d', chairSeat: '#33485c', pip: '#c9a24a' },
  casino: { rail: '#3a171a', railTop: '#4a1e22', wood: '#3a1e16', woodD: '#24110c', cushion: '#521c22', chairWood: '#44241a', chairSeat: '#5e1e25', pip: '#d6a94a' },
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

function ellipseShape(a, b) {
  const s = new THREE.Shape();
  s.absellipse(0, 0, a, b, 0, Math.PI * 2, false, 0);
  return s;
}
function ellipseHole(a, b) {
  const p = new THREE.Path();
  p.absellipse(0, 0, a, b, 0, Math.PI * 2, true, 0);
  return p;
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
    this._buildTable();
    this._buildDealerButton();
    this._buildActiveRing();
    this._buildChairs();
    for (let i = 0; i < seatCount; i++) this._buildPlate(i);
    this._buildBetLabels();
    this._buildPotLabel();
    this._buildHoverLabels();
  }

  // --------------------------------------------------------------- static ----
  _buildTable() {
    const S = this.style, T = TABLE;
    // pebbled leather for the padded rail (extrude UVs are in metres -> repeat scales the grain)
    const mkLeather = (col, seed, rough) => {
      const cv = leatherTexture(col, seed);
      const t = makeTex(cv, { repeat: [2.4, 2.4] });
      const m = new THREE.MeshStandardMaterial({ map: t, roughness: rough, metalness: 0.04 });
      m.normalMap = new THREE.CanvasTexture(normalFromCanvas(cv, 2.6)); m.normalMap.colorSpace = THREE.NoColorSpace;
      m.normalMap.wrapS = m.normalMap.wrapT = THREE.RepeatWrapping; m.normalMap.repeat.set(2.4, 2.4);
      m.normalScale = new THREE.Vector2(0.55, 0.55);
      return m;
    };
    const railMat = mkLeather(S.rail, 5, 0.56);
    const railTopMat = mkLeather(S.railTop, 9, 0.46);
    const woodMat = new THREE.MeshStandardMaterial({ color: S.wood, roughness: 0.42, metalness: 0.06 });
    const woodDMat = new THREE.MeshStandardMaterial({ color: S.woodD, roughness: 0.5, metalness: 0.06 });
    const pipMat = new THREE.MeshStandardMaterial({ color: S.pip, roughness: 0.3, metalness: 0.82 });

    // rail (padded leather ring)
    const railShape = ellipseShape(T.aRail - 0.03, T.bRail - 0.03);
    railShape.holes.push(ellipseHole(T.aFelt + 0.005, T.bFelt + 0.005));
    const railGeo = new THREE.ExtrudeGeometry(railShape, { depth: 0.055, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.028, bevelSegments: 5, curveSegments: 72 });
    railGeo.rotateX(-Math.PI / 2);
    const rail = new THREE.Mesh(railGeo, railMat);
    rail.position.y = 0.775; rail.castShadow = true; rail.receiveShadow = true; this.static.add(rail);
    // soft top pad
    const padShape = ellipseShape(T.aRail - 0.085, T.bRail - 0.085);
    padShape.holes.push(ellipseHole(T.aFelt + 0.055, T.bFelt + 0.055));
    const padGeo = new THREE.ExtrudeGeometry(padShape, { depth: 0.018, bevelEnabled: true, bevelThickness: 0.018, bevelSize: 0.018, bevelSegments: 4, curveSegments: 72 });
    padGeo.rotateX(-Math.PI / 2);
    const pad = new THREE.Mesh(padGeo, railTopMat);
    pad.position.y = 0.842; pad.castShadow = true; pad.receiveShadow = true; this.static.add(pad);
    // gold piping ring on the rail
    const pipShape = ellipseShape(T.aRail - 0.155, T.bRail - 0.15);
    pipShape.holes.push(ellipseHole(T.aRail - 0.172, T.bRail - 0.167));
    const pipGeo = new THREE.ExtrudeGeometry(pipShape, { depth: 0.006, bevelEnabled: false, curveSegments: 64 });
    pipGeo.rotateX(-Math.PI / 2);
    const pip = new THREE.Mesh(pipGeo, pipMat); pip.position.y = 0.876; pip.castShadow = false; this.static.add(pip);

    // felt (cloth weave normal map derived from a downscaled copy of the printed cloth)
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
    const feltGeo = new THREE.CircleGeometry(1, 96); feltGeo.rotateX(-Math.PI / 2);
    const felt = new THREE.Mesh(feltGeo, feltMat);
    felt.scale.set(T.aFelt, 1, T.bFelt); felt.position.y = T.feltY; felt.receiveShadow = true; this.static.add(felt);
    this.felt = felt;

    // wooden outer trim ring under the rail
    const trimShape = ellipseShape(T.aRail - 0.005, T.bRail - 0.005);
    trimShape.holes.push(ellipseHole(T.aRail - 0.085, T.bRail - 0.085));
    const trimGeo = new THREE.ExtrudeGeometry(trimShape, { depth: 0.075, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.014, bevelSegments: 3, curveSegments: 72 });
    trimGeo.rotateX(-Math.PI / 2);
    const trim = new THREE.Mesh(trimGeo, woodMat);
    trim.position.y = 0.652; trim.castShadow = true; trim.receiveShadow = true; this.static.add(trim);

    // apron (table skirt)
    const apronShape = ellipseShape(T.aRail - 0.075, T.bRail - 0.075);
    apronShape.holes.push(ellipseHole(T.aRail - 0.14, T.bRail - 0.14));
    const apronGeo = new THREE.ExtrudeGeometry(apronShape, { depth: 0.34, bevelEnabled: false, curveSegments: 72 });
    apronGeo.rotateX(-Math.PI / 2);
    const apron = new THREE.Mesh(apronGeo, woodDMat);
    apron.position.y = 0.32; apron.castShadow = true; apron.receiveShadow = true; this.static.add(apron);

    // stitched seams along the padded rail (two rows of cream stitches, one instanced draw call)
    {
      const stitchMat = new THREE.MeshStandardMaterial({ color: '#efe3c8', roughness: 0.72 });
      const seams = [[T.aFelt + 0.024, T.bFelt + 0.024, 0.8805], [T.aRail - 0.105, T.bRail - 0.105, 0.8805]];
      const per = 150;
      const inst = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), stitchMat, per * seams.length);
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3(), pos = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
      let si = 0;
      for (const [ea, eb, ey] of seams) {
        for (let k = 0; k < per; k++) {
          const t = (k / per) * Math.PI * 2;
          q.setFromAxisAngle(up, Math.atan2(ea * Math.cos(t), -eb * Math.sin(t)));
          pos.set(ea * Math.sin(t), ey, eb * Math.cos(t)); sc.set(0.0075, 0.005, 0.038);
          m4.compose(pos, q, sc); inst.setMatrixAt(si++, m4);
        }
      }
      inst.instanceMatrix.needsUpdate = true; inst.castShadow = false; inst.receiveShadow = false;
      this.static.add(inst);
    }
    // cup holders on the rail beside every seat + drinks on the felt
    {
      const cupDark = new THREE.MeshStandardMaterial({ color: '#0b0b0c', roughness: 0.45, metalness: 0.25 });
      const rimGeo = new THREE.TorusGeometry(0.056, 0.0075, 6, 22), cupGeo = new THREE.CylinderGeometry(0.055, 0.05, 0.014, 22);
      for (let i = 0; i < this.seatCount; i++) {
        const th = seatAngle(i, this.seatCount) + 0.11;
        const cx = (T.aRail - 0.102) * Math.sin(th), cz = (T.bRail - 0.102) * Math.cos(th);
        const cup = new THREE.Mesh(cupGeo, cupDark); cup.position.set(cx, 0.882, cz); cup.receiveShadow = true; this.static.add(cup);
        const rim = new THREE.Mesh(rimGeo, pipMat); rim.rotation.x = Math.PI / 2; rim.position.set(cx, 0.889, cz); this.static.add(rim);
      }
      const glassMat = new THREE.MeshStandardMaterial({ color: '#e2f1f5', roughness: 0.04, metalness: 0.0, transparent: true, opacity: 0.3, depthWrite: false });
      const whiskyMat = new THREE.MeshStandardMaterial({ color: '#b25f1c', roughness: 0.1, metalness: 0.0, transparent: true, opacity: 0.86 });
      const glassGeo = new THREE.CylinderGeometry(0.046, 0.038, 0.105, 20, 1, true);
      const liqGeo = new THREE.CylinderGeometry(0.039, 0.034, 0.045, 18);
      const baseGeo = new THREE.CylinderGeometry(0.038, 0.038, 0.014, 18);
      const drink = (x, z, filled) => {
        const gl = new THREE.Mesh(glassGeo, glassMat); gl.position.set(x, T.feltY + 0.0555, z); this.static.add(gl);
        const bs = new THREE.Mesh(baseGeo, glassMat); bs.position.set(x, T.feltY + 0.007, z); this.static.add(bs);
        if (filled) { const lq = new THREE.Mesh(liqGeo, whiskyMat); lq.position.set(x, T.feltY + 0.035, z); this.static.add(lq); }
      };
      const mid = seatAngle(1, this.seatCount) / 2, r = 0.93;
      drink(T.aFelt * r * Math.sin(mid), T.bFelt * r * Math.cos(mid), 1);
      drink(-T.aFelt * r * Math.sin(mid), T.bFelt * r * Math.cos(mid), 1);
      // bottle between the two seats left of hero
      const ba = (seatAngle(1, this.seatCount) + seatAngle(2, this.seatCount)) / 2;
      const bx = T.aFelt * 0.86 * Math.sin(ba), bz = T.bFelt * 0.86 * Math.cos(ba);
      const bottleMat = new THREE.MeshStandardMaterial({ color: '#1f4a2c', roughness: 0.08, metalness: 0.05, transparent: true, opacity: 0.9 });
      const bb = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.044, 0.21, 18), bottleMat); bb.position.set(bx, T.feltY + 0.105, bz); bb.castShadow = true; this.static.add(bb);
      const nb = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.022, 0.095, 12), bottleMat); nb.position.set(bx, T.feltY + 0.255, bz); this.static.add(nb);
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.02, 12), pipMat); cap.position.set(bx, T.feltY + 0.31, bz); this.static.add(cap);
      const lbl = new THREE.Mesh(new THREE.CylinderGeometry(0.0455, 0.0455, 0.075, 18, 1, true), new THREE.MeshStandardMaterial({ color: '#e8dcc0', roughness: 0.8 })); lbl.position.set(bx, T.feltY + 0.1, bz); this.static.add(lbl);
    }

    // pedestal + feet
    const ped = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.46, 0.5, 28), woodMat);
    ped.position.y = 0.3; ped.castShadow = true; ped.receiveShadow = true; this.static.add(ped);
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.5, 0.1, 28), woodMat);
    collar.position.y = 0.56; collar.scale.z = 0.62; collar.castShadow = true; this.static.add(collar);
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.86, 0.94, 0.1, 36), woodDMat);
    base.position.y = 0.06; base.scale.z = 0.6; base.castShadow = true; base.receiveShadow = true; this.static.add(base);
    const baseTrim = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 0.9, 0.025, 36), pipMat);
    baseTrim.position.y = 0.115; baseTrim.scale.z = 0.6; this.static.add(baseTrim);
  }

  _buildDealerButton() {
    const tex = dealerButtonTexture();
    const side = new THREE.MeshStandardMaterial({ color: '#f2efe4', roughness: 0.45 });
    const top = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.45 });
    const geo = new THREE.CylinderGeometry(0.052, 0.052, 0.018, 28);
    const m = new THREE.Mesh(geo, [side, top, side]);
    m.castShadow = true; m.receiveShadow = true; m.visible = false;
    this.group.add(m);
    this.button = m;
  }

  _buildActiveRing() {
    const g = new THREE.TorusGeometry(0.15, 0.010, 8, 40); g.rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: '#ffd76a', roughness: 0.3, metalness: 0.4, emissive: '#ffb733', emissiveIntensity: 1.4 }));
    m.visible = false; m.position.y = TABLE.feltY + 0.004; this.group.add(m);
    this.activeRing = m;
  }

  _buildChairs() {
    const S = this.style, n = this.seatCount;
    const chairWood = new THREE.MeshStandardMaterial({ color: S.chairWood, roughness: 0.5, metalness: 0.05 });
    const chairSeatCv = leatherTexture(S.chairSeat, 13);
    const chairSeat = new THREE.MeshStandardMaterial({ map: makeTex(chairSeatCv, { repeat: [1.5, 1.5] }), roughness: 0.55 });
    chairSeat.normalMap = new THREE.CanvasTexture(normalFromCanvas(chairSeatCv, 2.4)); chairSeat.normalMap.colorSpace = THREE.NoColorSpace;
    chairSeat.normalMap.wrapS = chairSeat.normalMap.wrapT = THREE.RepeatWrapping; chairSeat.normalMap.repeat.set(1.5, 1.5);
    chairSeat.normalScale = new THREE.Vector2(0.5, 0.5);
    const chairSeatD = new THREE.MeshStandardMaterial({ color: S.chairSeat, roughness: 0.62 });
    const brass = new THREE.MeshStandardMaterial({ color: S.pip, roughness: 0.32, metalness: 0.8 });
    const legs = new THREE.BoxGeometry(0.06, 0.42, 0.06);
    const seatBase = new THREE.BoxGeometry(0.6, 0.07, 0.56);
    const cushion = new THREE.BoxGeometry(0.55, 0.09, 0.52);
    const post = new THREE.BoxGeometry(0.065, 0.7, 0.065);
    const topRail = new THREE.BoxGeometry(0.64, 0.1, 0.075);
    const crest = new THREE.CylinderGeometry(0.058, 0.058, 0.6, 10);
    const backPad = new THREE.BoxGeometry(0.5, 0.62, 0.085);
    const backPad2 = new THREE.BoxGeometry(0.44, 0.34, 0.05);
    const button = new THREE.SphereGeometry(0.02, 8, 6);
    const armPad = new THREE.BoxGeometry(0.065, 0.05, 0.5);
    const armPost = new THREE.BoxGeometry(0.05, 0.24, 0.05);
    const blobTex = contactShadowTexture();
    const blobGeoTex = makeTex(blobTex);
    const mk = (geo, mat, x, y, z, rx = 0, rz = 0) => {
      const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.rotation.x = rx; m.rotation.z = rz;
      m.castShadow = true; m.receiveShadow = true; return m;
    };
    for (let i = 0; i < n; i++) {
      const p = seatPos(i, n);
      const ch = new THREE.Group();
      ch.position.set(p.x, 0, p.z); ch.rotation.y = seatFacing(i, n);
      for (const [lx, lz] of [[-0.26, 0.23], [0.26, 0.23], [-0.26, -0.2], [0.26, -0.2]]) ch.add(mk(legs, chairWood, lx, 0.21, lz));
      ch.add(mk(seatBase, chairWood, 0, 0.43, 0));
      ch.add(mk(cushion, chairSeat, 0, 0.49, 0.02));
      // piped seat edge
      const piping = new THREE.Mesh(new THREE.BoxGeometry(0.57, 0.018, 0.54), brass); piping.position.set(0, 0.447, 0.02); piping.castShadow = false; ch.add(piping);
      // tall tufted back (slightly reclined), crest rail, brass nail heads
      const back = new THREE.Group(); back.position.set(0, 0.46, -0.28); back.rotation.x = -0.11; ch.add(back);
      back.add(mk(post, chairWood, -0.28, 0.37, 0));
      back.add(mk(post, chairWood, 0.28, 0.37, 0));
      back.add(mk(topRail, chairWood, 0, 0.73, 0));
      const cr = mk(crest, chairWood, 0, 0.77, -0.005, 0, Math.PI / 2); cr.scale.set(1, 1, 1); back.add(cr);
      back.add(mk(backPad, chairSeat, 0, 0.39, 0.03));
      back.add(mk(backPad2, chairSeatD, 0, 0.45, 0.082));
      for (const [bx, by] of [[-0.13, 0.58], [0, 0.58], [0.13, 0.58], [-0.13, 0.3], [0, 0.3], [0.13, 0.3]]) { const b = mk(button, chairWood, bx, by, 0.112); b.castShadow = false; back.add(b); }
      for (let k = 0; k < 5; k++) { const nh = mk(button, brass, -0.24 + k * 0.12, 0.708, 0.045); nh.castShadow = false; nh.scale.setScalar(0.6); back.add(nh); }
      // slim wooden armrests
      for (const sx of [-1, 1]) {
        back.add(mk(armPad, chairWood, sx * 0.315, 0.25, 0.22));
        back.add(mk(armPost, chairWood, sx * 0.315, 0.13, 0.42));
      }
      this.static.add(ch);
      // soft contact shadow blob under the chair / sitter
      const blob = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: blobGeoTex, transparent: true, opacity: 0.55, depthWrite: false, color: '#000000' }));
      blob.rotation.x = -Math.PI / 2; blob.scale.set(1.25, 1.25, 1); blob.position.set(p.x, 0.019, p.z + 0.02); blob.renderOrder = 1; this.static.add(blob);
    }
  }

  // ------------------------------------------------------- dealer station -----
  _buildDealerStation() {
    const S = this.style, T = TABLE;
    const g = new THREE.Group(); g.name = 'dealer-station'; g.visible = false; this.group.add(g); this.dealerStation = g;
    const wood = new THREE.MeshStandardMaterial({ color: S.wood, roughness: 0.46, metalness: 0.06 });
    const woodD = new THREE.MeshStandardMaterial({ color: S.woodD, roughness: 0.55, metalness: 0.06 });
    const pipM = new THREE.MeshStandardMaterial({ color: S.pip, roughness: 0.3, metalness: 0.82 });
    const cSeat = new THREE.MeshStandardMaterial({ color: S.chairSeat, roughness: 0.55 });
    const cWood = new THREE.MeshStandardMaterial({ color: S.chairWood, roughness: 0.5 });
    const mkBox = (parent, w, h, d, mat, x, y, z) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; parent.add(m); return m; };
    // dealer chair (same family as the player chairs; local +z faces the table)
    const chair = new THREE.Group(); g.add(chair);
    mkBox(chair, 0.6, 0.07, 0.56, cWood, 0, 0.43, 0); mkBox(chair, 0.55, 0.09, 0.52, cSeat, 0, 0.49, 0.02);
    for (const [lx, lz] of [[-0.26, 0.23], [0.26, 0.23], [-0.26, -0.2], [0.26, -0.2]]) mkBox(chair, 0.06, 0.42, 0.06, cWood, lx, 0.21, lz);
    const back = new THREE.Group(); back.position.set(0, 0.46, -0.28); back.rotation.x = -0.11; chair.add(back);
    mkBox(back, 0.065, 0.7, 0.065, cWood, -0.28, 0.35, 0); mkBox(back, 0.065, 0.7, 0.065, cWood, 0.28, 0.35, 0);
    mkBox(back, 0.64, 0.1, 0.075, cWood, 0, 0.7, 0); mkBox(back, 0.5, 0.6, 0.085, cSeat, 0, 0.37, 0.03);
    mkBox(back, 0.58, 0.1, 0.08, cWood, 0, 0.74, 0);
    // Card-only dealer station (a dealer deals cards, he has NO chip tray / chip stacks):
    // card shoe on the dealer's side + a small discard rack on the other side, both on the padded rail
    // well outside the dealer's forearms (hands rest at |x| <= 0.25, z_local 0.49..0.62).
    const PAD_Y = 0.878;                                  // padded rail top
    const mkRiser = (parent, w, d) => mkBox(parent, w, 0.022, d, woodD, 0, PAD_Y - 0.007, 0);
    // card shoe (dealer's side): wooden body with a sloped card-back deck and the dealt-card lip
    const shoe = new THREE.Group(); shoe.position.set(0.52, PAD_Y + 0.004, 0.305); shoe.rotation.y = -0.30; g.add(shoe);
    mkRiser(shoe, 0.21, 0.30);
    mkBox(shoe, 0.17, 0.085, 0.24, woodD, 0, 0.044, 0);
    const backTex = cardBackTexture();
    const cardMat = new THREE.MeshStandardMaterial({ map: backTex, roughness: 0.42 });
    const ct = new THREE.Mesh(new THREE.PlaneGeometry(0.13, 0.2), cardMat); ct.rotation.x = -Math.PI / 2 - 0.16; ct.position.set(0, 0.094, -0.005); shoe.add(ct);
    const cf = new THREE.Mesh(new THREE.PlaneGeometry(0.13, 0.06), cardMat); cf.position.set(0, 0.060, 0.122); cf.rotation.x = -0.12; shoe.add(cf);
    const shoeEdge = mkBox(shoe, 0.14, 0.018, 0.03, new THREE.MeshStandardMaterial({ color: S.pip, roughness: 0.3, metalness: 0.82 }), 0, 0.093, 0.115); shoeEdge.castShadow = false;
    // discard rack (other side): shallow wooden tray with a few face-down mucked cards and a cut card
    const drop = new THREE.Group(); drop.position.set(-0.52, PAD_Y + 0.004, 0.305); drop.rotation.y = 0.28; g.add(drop);
    mkRiser(drop, 0.19, 0.26);
    mkBox(drop, 0.16, 0.016, 0.22, woodD, 0, 0.008, 0);
    mkBox(drop, 0.16, 0.026, 0.014, woodD, 0, 0.026, 0.103); mkBox(drop, 0.16, 0.026, 0.014, woodD, 0, 0.026, -0.103);
    mkBox(drop, 0.014, 0.026, 0.22, woodD, 0.073, 0.026, 0); mkBox(drop, 0.014, 0.026, 0.22, woodD, -0.073, 0.026, 0);
    const liner2 = new THREE.Mesh(new THREE.PlaneGeometry(0.132, 0.192), new THREE.MeshStandardMaterial({ color: S.railTop, roughness: 0.95 }));
    liner2.rotation.x = -Math.PI / 2; liner2.position.set(0, 0.017, 0); drop.add(liner2);
    const discMat = new THREE.MeshStandardMaterial({ map: backTex, roughness: 0.42, color: '#d9d6cf' });
    for (let k = 0; k < 4; k++) {
      const card = new THREE.Mesh(new THREE.PlaneGeometry(0.105, 0.152), discMat);
      card.rotation.x = -Math.PI / 2 + (k % 2 ? 0.035 : -0.02); card.rotation.z = (k - 1.5) * 0.16;
      card.position.set((k - 1.5) * 0.008, 0.021 + k * 0.0022, (k - 1.5) * 0.006); drop.add(card);
    }
    const cut = new THREE.Mesh(new THREE.PlaneGeometry(0.105, 0.036), new THREE.MeshStandardMaterial({ color: '#f1e2a8', roughness: 0.7 }));
    cut.rotation.x = -Math.PI / 2; cut.rotation.z = 0.5; cut.position.set(0.012, 0.0335, -0.004); drop.add(cut);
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
