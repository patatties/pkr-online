// PKR world — 3D chips: denomination-coloured cylinders with striped edges.
// A stack of chips is rendered with just two draw calls (one striped side cylinder
// whose canvas texture repeats per chip + one top face disc).
import * as THREE from '../../vendor/three/three.module.js';
import { chipFaceTexture, chipSideTexture } from './textures.js';

export const CHIP_R = 0.045;
export const CHIP_H = 0.0135;
export const DENOMS = [100000, 25000, 5000, 1000, 500, 100, 25, 5, 1];
// G23: tournament ladder (5,000 / 25,000 / 100,000) becomes active from 5,000 chips upward, so 25k/75k/250k/
// 500k/1M stay compact and distinct (1 / 3 / 4 / 5 / 10 chips, max height 13.5 cm — inside the hand/card target).
export const TMT_DENOMS = [100000, 25000, 5000];
export const TMT_FROM = 5000;

let _sideGeo = null, _topGeo = null;
function sideGeo() {
  if (!_sideGeo) _sideGeo = new THREE.CylinderGeometry(1, 1, 1, 26, 1, true);
  return _sideGeo;
}
function topGeo() {
  if (!_topGeo) { _topGeo = new THREE.CircleGeometry(1, 28); _topGeo.rotateX(-Math.PI / 2); }
  return _topGeo;
}

// Cash games use cent blinds ($0.05 / $0.10 / $0.25), so the breakdown works in cents and knows the
// fractional denominations 0.25 / 0.10 / 0.05 next to the classic 1 / 5 / 25 / 100 / 500 / 1000 chips.
export const DENOMS_CENTS = [100000, 50000, 10000, 2500, 1000, 500, 100, 25, 10, 5, 1];
const DENOM_OF_CENTS = { 100000: 1000, 50000: 500, 10000: 100, 2500: 25, 1000: 5, 500: 1, 100: 0.25, 25: 0.10, 10: 0.05, 5: 0.01, 1: 0.01 };

export function chipBreakdown(amount, maxChips = 14) {
  const parts = [];
  const a = Number(amount) || 0;
  if (a <= 0) return parts;
  if (a >= TMT_FROM) {
    // tournament chip ladder: greedy 100K / 25K / 5K / 1K / ... capped at 12 chips (16.2 cm) so a single
    // stack keeps a compact footprint inside the felt layout zone (LAYOUT_STACK_R 0.055) and under hand reach.
    let rem = Math.round(a);
    let left = Math.max(1, Math.min(maxChips | 0, 12));
    for (const d of DENOMS) {
      if (rem <= 0) break;
      if (rem < d) continue;
      let n = Math.floor(rem / d + 1e-9);
      n = Math.min(n, Math.max(1, left));
      parts.push({ denom: d, count: n });
      rem -= n * d; left -= n;
      if (left <= 0) break;
    }
    if (!parts.length) parts.push({ denom: 1, count: 1 });
    return parts;
  }
  let rem = Math.max(1, Math.round(a * 100));          // cents
  let left = Math.max(1, maxChips | 0);
  for (const c of DENOMS_CENTS) {
    if (rem <= 0) break;
    if (rem < c) continue;
    let n = Math.floor(rem / c + 1e-9);
    if (c === 2500 && n > 4) n = 4;                    // keep classic $25 piles to a handful of chips
    n = Math.min(n, Math.max(1, Math.min(6, left)));
    parts.push({ denom: DENOM_OF_CENTS[c], count: n });
    rem -= n * c; left -= n;
    if (left <= 0) break;
  }
  if (!parts.length) parts.push({ denom: 0.05, count: 1 });
  return parts;
}

export class Chips3D {
  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'chips';
    this._tops = new Map();
    this._sides = new Map();
    this._sideMats = new Map();
    this._sideGeo = sideGeo();
    this._topGeo = topGeo();
  }

  _topMat(denom) {
    let m = this._tops.get(denom);
    if (!m) {
      const tex = chipFaceTexture(denom);
      m = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.42, metalness: 0.05 });
      m.userData.tex = tex;
      this._tops.set(denom, m);
    }
    return m;
  }

  _sideMat(denom, count) {
    const key = `${denom}|${count}`;
    let m = this._sideMats.get(key);
    if (!m) {
      let tex = this._sides.get(key);
      if (!tex) { tex = chipSideTexture(denom, count); this._sides.set(key, tex); }
      m = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.5, metalness: 0.05 });
      this._sideMats.set(key, m);
    }
    return m;
  }

  _denomStack(denom, count, jitterSeed = 0) {
    const g = new THREE.Group();
    const h = count * CHIP_H;
    const side = new THREE.Mesh(this._sideGeo, this._sideMat(denom, count));
    side.scale.set(CHIP_R, h, CHIP_R);
    side.position.y = h / 2;
    side.castShadow = true; side.receiveShadow = true;
    g.add(side);
    const top = new THREE.Mesh(this._topGeo, this._topMat(denom));
    top.scale.set(CHIP_R * 0.995, 1, CHIP_R * 0.995);
    top.position.y = h + 0.0004;
    // tiny deterministic offset so stacked piles look hand-stacked
    const jx = Math.sin(jitterSeed * 12.9898) * 0.0035, jz = Math.cos(jitterSeed * 78.233) * 0.0035;
    top.position.x = jx; top.position.z = jz;
    top.rotation.y = jitterSeed * 1.7;
    top.castShadow = false; top.receiveShadow = true;
    g.add(top);
    g.userData.height = h;
    return g;
  }

  // Build a chip pile for an amount. Returns Group with userData {amount, height}.
  createStack(amount, opts = {}) {
    const g = new THREE.Group();
    const parts = chipBreakdown(amount, opts.maxChips || 14);
    let y = 0; let i = 0;
    // largest denominations at the bottom
    for (const p of parts) {
      const s = this._denomStack(p.denom, p.count, (opts.seed || 1) * 3.1 + i * 1.37);
      s.position.set(Math.sin(i * 2.1 + (opts.seed || 0)) * 0.004, y, Math.cos(i * 1.7 + (opts.seed || 0)) * 0.004);
      g.add(s);
      y += p.count * CHIP_H + 0.0006;
      i++;
    }
    g.userData.amount = amount;
    g.userData.height = y;
    g.userData.parts = parts;
    return g;
  }

  dispose() {
    for (const m of this._tops.values()) { if (m.userData.tex) m.userData.tex.dispose(); m.dispose(); }
    for (const t of this._sides.values()) t.dispose();
    for (const m of this._sideMats.values()) m.dispose();
    this._tops.clear(); this._sides.clear(); this._sideMats.clear();
  }
}
