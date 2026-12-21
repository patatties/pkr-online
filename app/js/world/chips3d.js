// PKR world — 3D chips: denomination-coloured cylinders with striped edges.
// A stack of chips is rendered with just two draw calls (one striped side cylinder
// whose canvas texture repeats per chip + one top face disc).
import * as THREE from '../../vendor/three/three.module.js';
import { chipFaceTexture, chipSideTexture } from './textures.js';

export const CHIP_R = 0.045;
export const CHIP_H = 0.0135;
// G23 fix3: high-roller chips 500K / 1M on top of the tournament ladder, plus 1K..1 for change.
export const DENOMS = [1000000, 500000, 100000, 25000, 5000, 1000, 500, 100, 25, 5, 1];
export const TMT_DENOMS = [1000000, 500000, 100000, 25000, 5000];
export const TMT_FROM = 5000;
export const TMT_MAX_CHIPS = 16;              // 16 chips = 21.6 cm still fits the existing single-stack footprint
// Cash ladder in dollars: 1000 / 500 / 100 / 25 / 5 / 1 / 0.10 / 0.05 / 0.01 (no 25c chip: $0.25 = 2x10c + 1x5c)
export const DENOMS_CASH = [1000, 500, 100, 25, 5, 1, 0.10, 0.05, 0.01];
export const DENOMS_CENTS = [100000, 50000, 10000, 2500, 500, 100, 10, 5, 1];
/** Build a denomination breakdown. Greedy largest-first with a per-denomination cap (so small change still fits)
 *  and round-half on the leftover: when the chip cap is reached the closest single chip is added (or omitted)
 *  instead of silently flooring the amount. Works in integer units (chips for tournament, cents for cash). */
function ladderBreakdown(a, ladder, maxChips, tmt) {
  const counts = new Array(ladder.length).fill(0);
  const scale = tmt ? 1 : 100;
  const target = Math.max(1, Math.round(a * scale));      // round-half to 1 chip / 1 cent
  const cap = Math.max(1, maxChips | 0);
  const limit = tmt ? Math.min(cap, TMT_MAX_CHIPS) : cap;
  let rem = target, left = limit;
  for (let i = 0; i < ladder.length; i++) {
    const v = Math.round(ladder[i] * scale);
    if (rem < v) continue;
    const capD = (v === 2500 && !tmt) ? 4 : 6;            // classic $25 piles stay a handful of chips
    let n = Math.floor(rem / v + 1e-9);
    n = Math.min(n, capD, Math.max(1, Math.min(left, capD)));
    if (n <= 0) continue;
    counts[i] = n; rem -= n * v; left -= n;
    if (left <= 0) break;
  }
  if (rem > 0) {
    // round-half: one extra chip is allowed over the cap, picking the denomination closest to the remainder
    const total = counts.reduce((s, n) => s + n, 0);
    if (total < limit + 1) {
      let best = -1, bestDiff = rem;
      for (let i = 0; i < ladder.length; i++) {
        const v = Math.round(ladder[i] * scale);
        const capD = (v === 2500 && !tmt) ? 4 : 6;
        if (counts[i] >= capD) continue;
        const diff = Math.abs(rem - v);
        if (diff < bestDiff) { bestDiff = diff; best = i; }
      }
      if (best >= 0) counts[best] += 1;
    }
  }
  const parts = [];
  for (let i = 0; i < ladder.length; i++) if (counts[i] > 0) parts.push({ denom: ladder[i], count: counts[i] });
  if (!parts.length) parts.push({ denom: tmt ? 1 : 0.05, count: 1 });
  return parts;
}

export function chipBreakdown(amount, maxChips = 14) {
  const a = Number(amount) || 0;
  if (a <= 0) return [];
  return a >= TMT_FROM ? ladderBreakdown(a, DENOMS, maxChips, true) : ladderBreakdown(a, DENOMS_CASH, maxChips, false);
}

let _sideGeo = null, _topGeo = null;
function sideGeo() {
  if (!_sideGeo) _sideGeo = new THREE.CylinderGeometry(1, 1, 1, 26, 1, true);
  return _sideGeo;
}
function topGeo() {
  if (!_topGeo) { _topGeo = new THREE.CircleGeometry(1, 28); _topGeo.rotateX(-Math.PI / 2); }
  return _topGeo;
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
