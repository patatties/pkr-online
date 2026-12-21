// PKR world — procedural canvas textures (no external assets).
import * as THREE from '../../vendor/three/three.module.js';

// ---------------------------------------------------------------- helpers ----
export function mkCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return { c, ctx: c.getContext('2d') };
}

export function makeTex(canvas, opts = {}) {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = opts.aniso ?? 8;
  if (opts.repeat) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(opts.repeat[0], opts.repeat[1]);
  }
  if (opts.wrap) { t.wrapS = t.wrapT = THREE.RepeatWrapping; }
  t.needsUpdate = true;
  return t;
}

// Convert a painted canvas into a tangent-space normal map (Sobel on luminance).
// Gives the procedural surfaces real PBR relief (plank seams, leather grain, weave, stitches).
export function normalFromCanvas(src, strength = 2.2, wrap = true) {
  const w = src.width, h = src.height;
  const { c, ctx } = mkCanvas(w, h);
  const sctx = src.getContext('2d');
  const sd = sctx.getImageData(0, 0, w, h).data;
  const out = ctx.createImageData(w, h);
  const od = out.data;
  const lum = (x, y) => {
    if (wrap) { x = (x + w) % w; y = (y + h) % h; }
    else { x = Math.max(0, Math.min(w - 1, x)); y = Math.max(0, Math.min(h - 1, y)); }
    const i = (y * w + x) * 4;
    return (sd[i] * 0.299 + sd[i + 1] * 0.587 + sd[i + 2] * 0.114) / 255;
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (lum(x + 1, y - 1) + 2 * lum(x + 1, y) + lum(x + 1, y + 1)) - (lum(x - 1, y - 1) + 2 * lum(x - 1, y) + lum(x - 1, y + 1));
      const dy = (lum(x - 1, y + 1) + 2 * lum(x, y + 1) + lum(x + 1, y + 1)) - (lum(x - 1, y - 1) + 2 * lum(x, y - 1) + lum(x + 1, y - 1));
      let nx = -dx * strength * 0.5, ny = dy * strength * 0.5, nz = 1;
      const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx /= l; ny /= l; nz /= l;
      const i = (y * w + x) * 4;
      od[i] = (nx * 0.5 + 0.5) * 255; od[i + 1] = (ny * 0.5 + 0.5) * 255; od[i + 2] = (nz * 0.5 + 0.5) * 255; od[i + 3] = 255;
    }
  }
  ctx.putImageData(out, 0, 0);
  return c;
}
export function makeNormalTex(srcCanvas, strength = 2.2, repeat = null) {
  const t = new THREE.CanvasTexture(normalFromCanvas(srcCanvas, strength));
  t.colorSpace = THREE.NoColorSpace;
  t.anisotropy = 4;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat[0], repeat[1]); }
  t.needsUpdate = true;
  return t;
}

// Soft radial contact-shadow blob (multiplied as a dark transparent plane on the floor).
export function contactShadowTexture() {
  const S = 128; const { c, ctx } = mkCanvas(S, S);
  const g = ctx.createRadialGradient(S / 2, S / 2, 2, S / 2, S / 2, S / 2);
  g.addColorStop(0, 'rgba(0,0,0,0.85)'); g.addColorStop(0.45, 'rgba(0,0,0,0.55)'); g.addColorStop(0.78, 'rgba(0,0,0,0.18)'); g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
  return c;
}

// Pebbled leather (rail / chairs) — tileable.
export function leatherTexture(base = '#4e3322', seed = 5, S = 512) {
  const { c, ctx } = mkCanvas(S, S);
  ctx.fillStyle = base; ctx.fillRect(0, 0, S, S);
  let s = seed >>> 0;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  // pebble cells: soft light/dark speckles with wrap copies
  for (let i = 0; i < 5200; i++) {
    const x = rnd() * S, y = rnd() * S, r = 1.2 + rnd() * 3.4;
    const light = rnd() < 0.5;
    ctx.fillStyle = light ? `rgba(255,235,210,${0.035 + rnd() * 0.06})` : `rgba(0,0,0,${0.05 + rnd() * 0.10})`;
    for (const [ox, oy] of [[0, 0], [S, 0], [-S, 0], [0, S], [0, -S]]) {
      ctx.beginPath(); ctx.ellipse(x + ox, y + oy, r * 1.25, r, rnd() * 3, 0, Math.PI * 2); ctx.fill();
    }
  }
  // broad soft sheen variations
  for (let i = 0; i < 14; i++) {
    const x = rnd() * S, y = rnd() * S, r = 60 + rnd() * 120;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, rnd() < 0.5 ? 'rgba(255,220,180,0.07)' : 'rgba(0,0,0,0.10)'); g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
  }
  return c;
}

export function rr(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function hexToRgb(col) {
  if (typeof col === 'string' && col.startsWith('rgb')) {
    const m = col.match(/[\d.]+/g) || [0, 0, 0];
    return [Number(m[0]) || 0, Number(m[1]) || 0, Number(m[2]) || 0];
  }
  const h = String(col).replace('#', '');
  const s = h.length === 3 ? h.split('').map((x) => x + x).join('') : h;
  return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
}
export function shade(hex, f) {
  // f > 0 lighten toward white, f < 0 darken toward black
  const [r, g, b] = hexToRgb(hex);
  const t = f > 0 ? 255 : 0; const p = Math.abs(f);
  const m = (v) => Math.round(v + (t - v) * p);
  return `rgb(${m(r)},${m(g)},${m(b)})`;
}
export function rgba(hex, a) {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
}
function speckle(ctx, w, h, n, light = 0.5, seed = 7, maxSize = 2) {
  let s = seed >>> 0;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  for (let i = 0; i < n; i++) {
    const x = rnd() * w, y = rnd() * h, a = rnd() * 0.09;
    ctx.fillStyle = rnd() < light ? `rgba(255,255,255,${a})` : `rgba(0,0,0,${a})`;
    ctx.fillRect(x, y, 1 + rnd() * maxSize, 1 + rnd() * maxSize);
  }
}

// ------------------------------------------------------------- PKR brand ----
export function drawPkrSwirl(ctx, cx, cy, r, color, alpha = 1) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineCap = 'round';
  for (let i = 0; i < 4; i++) {
    const rad = r * (1 - i * 0.2);
    const w = r * 0.15 * (1 - i * 0.1);
    const a0 = 0.35 + i * 0.42;
    const a1 = a0 + Math.PI * (1.5 - i * 0.17);
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(2, rad - w * 0.5), a0, a1);
    ctx.stroke();
  }
  // outer flare + centre dot
  ctx.beginPath(); ctx.arc(0, 0, r * 0.1, 0, Math.PI * 2); ctx.fill();
  ctx.beginPath(); ctx.arc(r * 0.48, -r * 0.72, r * 0.085, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

export function drawPkrWordmark(ctx, x, y, s, color, alpha = 1) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  ctx.font = `italic 900 ${Math.round(s)}px "Arial Black", "Segoe UI", Arial, sans-serif`;
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  const prev = ctx.letterSpacing;
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${-s * 0.03}px`;
  ctx.fillText('PKR', x, y);
  if ('letterSpacing' in ctx && prev !== undefined) ctx.letterSpacing = prev;
  ctx.restore();
}

// --------------------------------------------------------------- surfaces ----
// ------------------------------------------------- new POKER brand (2026) ----
// Official logo: teal bubble-disc with a club cut-out + bold italic "POKER" wordmark.
// Uses the PNG assets from app/assets when they are loaded (crisp); procedural fallback otherwise.
const LOGO_SRC = {
  emblem: 'assets/emblem-club.png', wordWhite: 'assets/poker-word-white.png', wordBlack: 'assets/poker-word-black.png',
  lockWhite: 'assets/poker-logo-white.png', lockBlack: 'assets/poker-logo-black.png',
};
const LOGOS = {};
export function preloadLogos() {
  if (typeof Image === 'undefined') return;
  for (const k of Object.keys(LOGO_SRC)) {
    if (LOGOS['_' + k]) continue;
    const im = new Image();
    im.onload = () => { LOGOS[k] = im; };
    im.src = LOGO_SRC[k];
    LOGOS['_' + k] = im;
  }
}
function logoImg(key) { const im = LOGOS[key]; return (im && im.complete && im.naturalWidth) ? im : null; }
export function logosReady() { return !!logoImg('emblem'); }

// Teal bubble-disc emblem with a club cut-out (cut = colour painted into the cut-out when the PNG is not loaded)
export function drawClubEmblem(ctx, cx, cy, r, opts = {}) {
  const im = logoImg('emblem');
  ctx.save();
  ctx.globalAlpha *= (opts.alpha ?? 1);
  if (im) { ctx.drawImage(im, cx - r, cy - r, r * 2, r * 2); ctx.restore(); return; }
  const teal = opts.teal || '#18c4be', teal2 = opts.teal2 || '#3fdbd1';
  const g = ctx.createLinearGradient(cx - r, cy - r, cx + r, cy + r);
  g.addColorStop(0, teal2); g.addColorStop(1, teal);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(cx, cy - r * 0.02, r * 0.93, Math.PI * 0.60, Math.PI * 2.40, false);
  ctx.lineTo(cx - r * 1.0, cy + r * 0.98);
  ctx.closePath(); ctx.fill();
  const cut = opts.cut || '#0b2632';
  ctx.fillStyle = cut;
  const cr = r * 0.34, cc = (x, y, rr) => { ctx.beginPath(); ctx.arc(x, y, rr, 0, Math.PI * 2); ctx.fill(); };
  cc(cx - cr * 0.92, cy + cr * 0.22, cr * 0.92); cc(cx + cr * 0.92, cy + cr * 0.22, cr * 0.92); cc(cx, cy - cr * 0.66, cr * 1.02);
  ctx.beginPath(); ctx.moveTo(cx - cr * 0.44, cy + cr * 0.5); ctx.lineTo(cx + cr * 0.44, cy + cr * 0.5);
  ctx.lineTo(cx + r * 0.42, cy + r * 0.98); ctx.lineTo(cx - r * 0.72, cy + r * 0.98); ctx.closePath(); ctx.fill();
  ctx.restore();
}

// Bold italic POKER wordmark. (x, y) = left edge / vertical centre, h = cap height. Returns drawn width.
export function drawPokerWord(ctx, x, y, h, opts = {}) {
  const dark = !!opts.dark;
  const w = h * 993 / 168;
  const im = logoImg(dark ? 'wordBlack' : 'wordWhite');
  ctx.save();
  ctx.globalAlpha *= (opts.alpha ?? 1);
  if (im) { ctx.drawImage(im, x, y - h / 2, w, h); ctx.restore(); return w; }
  ctx.translate(x, y); ctx.transform(1, 0, -0.21, 1, 0, 0);
  ctx.font = `900 ${Math.round(h * 1.38)}px "Arial Black", "Segoe UI Black", Impact, sans-serif`;
  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = opts.color || (dark ? '#111418' : '#ffffff');
  ctx.fillText('POKER', 0, h * 0.44);
  ctx.restore();
  return w;
}

export function woodFloorTexture(base = '#b07a48', dark = '#8a5a32', planks = 8, seed = 3) {
  const S = 1024;
  const { c, ctx } = mkCanvas(S, S);
  let s = seed >>> 0;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const ph = S / planks;
  for (let row = 0; row < planks; row++) {
    const offset = (row % 2) * (S / 3) + rnd() * 140;
    const joints = [0, (S * (0.3 + rnd() * 0.25)), (S * (0.62 + rnd() * 0.2))].map((v) => (v + offset) % S).sort((a, b) => a - b);
    // four spans tile the full row width 0..S: [0, j0], [j0, j1], [j1, j2], [j2, S] (the last one used to be left black)
    const spans = [[0, joints[0]], [joints[0], joints[1]], [joints[1], joints[2]], [joints[2], S]];
    for (let k = 0; k < spans.length; k++) {
      const x0 = spans[k][0]; const x1 = spans[k][1];
      if (x1 - x0 < 1) continue;
      const drawPlank = (xa, xb) => {
        const f = (rnd() - 0.5) * 0.15;
        const col = shade(f > 0 ? base : dark, Math.abs(f));
        const lg = ctx.createLinearGradient(0, row * ph, 0, row * ph + ph);
        lg.addColorStop(0, shade(col, 0.06)); lg.addColorStop(0.5, col); lg.addColorStop(1, shade(col, -0.08));
        ctx.fillStyle = lg; ctx.fillRect(xa, row * ph, xb - xa, ph);
        // cathedral grain: long wavy bands + fine pores
        const bands = 10 + Math.floor(rnd() * 8);
        for (let g = 0; g < bands; g++) {
          const gy = row * ph + 8 + rnd() * (ph - 16);
          const amp = 2 + rnd() * 7, freq = 1 + rnd() * 2.2, ph0 = rnd() * 6.28;
          ctx.strokeStyle = `rgba(${rnd() < 0.35 ? '255,225,180' : '48,26,10'},${0.05 + rnd() * 0.11})`;
          ctx.lineWidth = 0.8 + rnd() * 2.2;
          ctx.beginPath();
          for (let x = xa; x <= xb; x += 16) {
            const y = gy + Math.sin((x / (xb - xa)) * 6.28 * freq + ph0) * amp * Math.sin((x - xa) / (xb - xa) * 3.1416);
            if (x === xa) ctx.moveTo(x, y); else ctx.lineTo(x, y);
          }
          ctx.stroke();
        }
        // knots
        if (rnd() < 0.3) {
          const kx = xa + 40 + rnd() * Math.max(20, xb - xa - 80), ky = row * ph + 20 + rnd() * (ph - 40);
          for (let r = 14; r > 0; r -= 3.5) {
            ctx.strokeStyle = `rgba(40,22,8,${0.10 + (14 - r) * 0.012})`; ctx.lineWidth = 1.6;
            ctx.beginPath(); ctx.ellipse(kx, ky, r * 1.7, r, 0.2, 0, Math.PI * 2); ctx.stroke();
          }
        }
        // bevel highlight & shadow along the long edges
        ctx.fillStyle = 'rgba(255,230,190,0.13)'; ctx.fillRect(xa, row * ph + 1.5, xb - xa, 3);
        ctx.fillStyle = 'rgba(20,10,4,0.24)'; ctx.fillRect(xa, row * ph + ph - 5, xb - xa, 5);
      };
      drawPlank(x0, x1);
      // dark joint line at the start of every plank (wraps over the row seam at x=0..1.4)
      ctx.fillStyle = 'rgba(30,16,6,0.5)'; ctx.fillRect(x0 - 1.4, row * ph, 2.8, ph);
    }
    ctx.fillStyle = 'rgba(28,14,6,0.55)'; ctx.fillRect(0, row * ph - 1.2, S, 2.4);
    ctx.fillStyle = 'rgba(255,235,200,0.10)'; ctx.fillRect(0, row * ph + 2, S, 2);
  }
  const g = ctx.createLinearGradient(0, 0, S, S);
  g.addColorStop(0, 'rgba(255,232,196,0.12)'); g.addColorStop(0.45, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(16,8,0,0.20)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
  speckle(ctx, S, S, 3200, 0.4, seed + 5, 2);
  return c;
}

export function rugTexture(kind) {
  const S = 512;
  const { c, ctx } = mkCanvas(S, S);
  const TAU = Math.PI * 2;
  const rndSeed = (seed) => { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; };
  const borderBands = (cols, w = 22) => {
    let inset = 0;
    for (const col of cols) {
      ctx.strokeStyle = col; ctx.lineWidth = w;
      ctx.strokeRect(inset + w / 2, inset + w / 2, S - inset * 2 - w, S - inset * 2 - w);
      inset += w;
    }
    return inset;
  };
  if (kind === 'apartment') {
    // warm persian-inspired rug: cream field, terracotta/teal medallion, decorative borders
    ctx.fillStyle = '#a68d68'; ctx.fillRect(0, 0, S, S);
    const rnd = rndSeed(11);
    // field lattice of small diamonds
    ctx.fillStyle = 'rgba(110,66,42,0.34)';
    for (let y = 0; y < 12; y++) for (let x = 0; x < 12; x++) {
      const cx = 44 + x * 38.5 + (y % 2) * 19, cy = 44 + y * 38.5;
      ctx.beginPath(); ctx.moveTo(cx, cy - 7); ctx.lineTo(cx + 7, cy); ctx.lineTo(cx, cy + 7); ctx.lineTo(cx - 7, cy); ctx.closePath(); ctx.fill();
    }
    // central medallion
    const grad = ctx.createRadialGradient(S / 2, S / 2, 10, S / 2, S / 2, 170);
    grad.addColorStop(0, '#2f6468'); grad.addColorStop(0.55, '#3c7377'); grad.addColorStop(1, '#8a4a34');
    ctx.fillStyle = grad;
    const med = (rx, ry) => { ctx.beginPath(); ctx.moveTo(S / 2, S / 2 - ry); ctx.quadraticCurveTo(S / 2 + rx * 0.4, S / 2 - ry * 0.3, S / 2 + rx, S / 2); ctx.quadraticCurveTo(S / 2 + rx * 0.4, S / 2 + ry * 0.3, S / 2, S / 2 + ry); ctx.quadraticCurveTo(S / 2 - rx * 0.4, S / 2 + ry * 0.3, S / 2 - rx, S / 2); ctx.quadraticCurveTo(S / 2 - rx * 0.4, S / 2 - ry * 0.3, S / 2, S / 2 - ry); ctx.fill(); };
    med(176, 150);
    ctx.strokeStyle = '#e6d6b6'; ctx.lineWidth = 5; ctx.beginPath(); ctx.ellipse(S / 2, S / 2, 118, 98, 0, 0, TAU); ctx.stroke();
    ctx.fillStyle = '#d7b37a'; med(64, 52);
    ctx.fillStyle = '#8a3a2c'; med(30, 24);
    ctx.fillStyle = '#e9dcc0';
    for (let k = 0; k < 12; k++) { const a = k / 12 * TAU; ctx.beginPath(); ctx.arc(S / 2 + Math.cos(a) * 92, S / 2 + Math.sin(a) * 77, 6, 0, TAU); ctx.fill(); }
    // corner spandrels
    ctx.fillStyle = '#5f4a36';
    for (const [cx, cy] of [[0, 0], [S, 0], [0, S], [S, S]]) { ctx.beginPath(); ctx.arc(cx, cy, 112, 0, TAU); ctx.fill(); }
    ctx.fillStyle = '#b98d54';
    for (const [cx, cy] of [[0, 0], [S, 0], [0, S], [S, S]]) { ctx.beginPath(); ctx.arc(cx, cy, 86, 0, TAU); ctx.fill(); }
    ctx.fillStyle = '#2f6468';
    for (const [cx, cy] of [[0, 0], [S, 0], [0, S], [S, S]]) { ctx.beginPath(); ctx.arc(cx, cy, 56, 0, TAU); ctx.fill(); }
    // borders
    const ins = borderBands(['#33251a', '#8a4a30', '#d9c59e', '#2f6468', '#b07a42'], 12);
    // border motif dots
    ctx.fillStyle = '#e8d8b8';
    for (let i = 0; i < 28; i++) {
      const p = ins - 24 + 12 + i * ((S - 2 * (ins - 12)) / 27);
      for (const [x, y] of [[p, ins - 12], [p, S - ins + 12], [ins - 12, p], [S - ins + 12, p]]) { ctx.beginPath(); ctx.arc(x, y, 3.4, 0, TAU); ctx.fill(); }
    }
    // fringe (top & bottom)
    ctx.strokeStyle = 'rgba(236,224,196,0.9)'; ctx.lineWidth = 2.4;
    for (let i = 0; i < 64; i++) {
      const x = 4 + i * 8; const jl = 7 + rnd() * 7;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x + (rnd() - 0.5) * 5, jl); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x, S); ctx.lineTo(x + (rnd() - 0.5) * 5, S - jl); ctx.stroke();
    }
    speckle(ctx, S, S, 9000, 0.4, 13, 3);
  } else if (kind === 'lounge') {
    const g = ctx.createLinearGradient(0, 0, S, S);
    g.addColorStop(0, '#33495e'); g.addColorStop(1, '#22344a');
    ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
    // woven stripe carpet
    for (let i = 0; i < 128; i++) {
      ctx.fillStyle = `rgba(150,185,220,${0.04 + (i % 4) * 0.016})`;
      ctx.fillRect(0, i * 4, S, 1.6);
    }
    ctx.strokeStyle = 'rgba(0,0,0,0.30)'; ctx.lineWidth = 3;
    for (let i = 0; i <= 4; i++) { ctx.beginPath(); ctx.moveTo(i * 128, 0); ctx.lineTo(i * 128, S); ctx.stroke(); ctx.beginPath(); ctx.moveTo(0, i * 128); ctx.lineTo(S, i * 128); ctx.stroke(); }
    ctx.strokeStyle = 'rgba(201,162,74,0.10)'; ctx.lineWidth = 2;
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { ctx.strokeRect(i * 128 + 26, j * 128 + 26, 76, 76); }
    speckle(ctx, S, S, 9000, 0.25, 21, 3);
  } else if (kind === 'loungeRug') {
    const g = ctx.createLinearGradient(0, 0, S, S);
    g.addColorStop(0, '#48657e'); g.addColorStop(1, '#2a3f55');
    ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
    // art-deco stepped pattern
    ctx.strokeStyle = 'rgba(160,220,236,0.30)'; ctx.lineWidth = 5;
    for (let i = 0; i < 7; i++) {
      ctx.beginPath(); ctx.moveTo(S / 2, 80 + i * 22); ctx.lineTo(S - 70 - i * 26, S / 2); ctx.lineTo(S / 2, S - 80 - i * 22); ctx.lineTo(70 + i * 26, S / 2); ctx.closePath(); ctx.stroke();
    }
    ctx.fillStyle = 'rgba(214,178,96,0.45)';
    for (let k = 0; k < 16; k++) { const a = k / 16 * TAU; ctx.beginPath(); ctx.arc(S / 2 + Math.cos(a) * 150, S / 2 + Math.sin(a) * 150, 9, 0, TAU); ctx.fill(); }
    borderBands(['#16222e', '#c9a24a', '#3f93a8', '#16222e'], 12);
    speckle(ctx, S, S, 9000, 0.3, 27, 3);
  } else if (kind === 'casino') {
    // ornate wine-red casino carpet: gold rosettes + medallions on dark field
    ctx.fillStyle = '#5e121b'; ctx.fillRect(0, 0, S, S);
    const grad = ctx.createRadialGradient(S / 2, S / 2, 20, S / 2, S / 2, S * 0.7);
    grad.addColorStop(0, 'rgba(150,40,50,0.35)'); grad.addColorStop(1, 'rgba(40,8,12,0.35)');
    ctx.fillStyle = grad; ctx.fillRect(0, 0, S, S);
    const cell = S / 2;
    for (let gy = 0; gy < 2; gy++) for (let gx = 0; gx < 2; gx++) {
      const cx = gx * cell + cell / 2, cy = gy * cell + cell / 2;
      // rosette
      ctx.fillStyle = 'rgba(214,164,76,0.55)';
      for (let k = 0; k < 8; k++) {
        const a = k / 8 * TAU;
        ctx.beginPath(); ctx.ellipse(cx + Math.cos(a) * 44, cy + Math.sin(a) * 44, 30, 13, a, 0, TAU); ctx.fill();
      }
      ctx.fillStyle = '#7c1a24'; ctx.beginPath(); ctx.arc(cx, cy, 34, 0, TAU); ctx.fill();
      ctx.strokeStyle = 'rgba(226,178,92,0.75)'; ctx.lineWidth = 5;
      ctx.beginPath(); ctx.arc(cx, cy, 26, 0, TAU); ctx.stroke();
      ctx.fillStyle = 'rgba(226,178,92,0.8)'; ctx.beginPath(); ctx.arc(cx, cy, 9, 0, TAU); ctx.fill();
      // corner flourishes
      for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
        ctx.strokeStyle = 'rgba(214,164,76,0.45)'; ctx.lineWidth = 5;
        ctx.beginPath(); ctx.arc(cx + sx * cell / 2, cy + sy * cell / 2, 42, 0, TAU); ctx.stroke();
        ctx.beginPath(); ctx.arc(cx + sx * cell / 2, cy + sy * cell / 2, 20, 0, TAU); ctx.stroke();
      }
    }
    speckle(ctx, S, S, 9000, 0.35, 31, 3);
  } else {
    ctx.fillStyle = '#d8c9ad'; ctx.fillRect(0, 0, S, S);
    speckle(ctx, S, S, 4000, 0.4, 41, 3);
  }
  return c;
}

export function wallTexture(kind) {
  const S = 512;
  const { c, ctx } = mkCanvas(S, S);
  const TAU = Math.PI * 2;
  const rndSeed = (seed) => { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; };
  if (kind === 'apartment') {
    // warm striped wallpaper with a small damask motif
    const g = ctx.createLinearGradient(0, 0, 0, S);
    g.addColorStop(0, '#dcc8a2'); g.addColorStop(1, '#cbb086');
    ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
    for (let i = 0; i < 16; i++) { ctx.fillStyle = i % 2 ? 'rgba(255,244,220,0.10)' : 'rgba(120,86,44,0.07)'; ctx.fillRect(i * 32, 0, 16, S); }
    ctx.fillStyle = 'rgba(150,110,62,0.22)';
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      const cx = 32 + x * 64 + (y % 2) * 32, cy = 32 + y * 64;
      ctx.beginPath(); ctx.moveTo(cx, cy - 15); ctx.quadraticCurveTo(cx + 11, cy, cx, cy + 15); ctx.quadraticCurveTo(cx - 11, cy, cx, cy - 15); ctx.fill();
      ctx.beginPath(); ctx.arc(cx, cy, 3.2, 0, TAU); ctx.fill();
    }
    speckle(ctx, S, S, 6000, 0.55, 3, 3);
  } else if (kind === 'lounge') {
    const g = ctx.createLinearGradient(0, 0, 0, S);
    g.addColorStop(0, '#41586e'); g.addColorStop(1, '#2a3d50');
    ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
    for (let i = 0; i < 260; i++) {
      ctx.fillStyle = `rgba(${i % 2 ? '255,255,255' : '0,0,0'},${0.02 + (i % 5) * 0.006})`;
      ctx.fillRect((i * 37) % S, 0, 1 + (i % 3), S);
    }
    // subtle quatrefoil emboss
    ctx.strokeStyle = 'rgba(160,190,215,0.10)'; ctx.lineWidth = 3;
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) { ctx.beginPath(); ctx.arc(64 + x * 128, 64 + y * 128, 26, 0, TAU); ctx.stroke(); }
  } else if (kind === 'casino') {
    const g = ctx.createLinearGradient(0, 0, 0, S);
    g.addColorStop(0, '#6e1a26'); g.addColorStop(1, '#4a0f19');
    ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
    for (let i = 0; i < 16; i++) { ctx.fillStyle = i % 2 ? 'rgba(255,200,170,0.045)' : 'rgba(0,0,0,0.06)'; ctx.fillRect(i * 32, 0, 16, S); }
    const cell = S / 2;
    for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) {
      const cx = x * cell + cell / 2, cy = y * cell + cell / 2;
      ctx.strokeStyle = 'rgba(224,170,90,0.30)'; ctx.lineWidth = 4;
      for (let k = 0; k < 2; k++) {
        ctx.beginPath(); ctx.ellipse(cx, cy, cell * (0.36 - k * 0.17), cell * (0.26 - k * 0.11), k ? Math.PI / 4 : -Math.PI / 4, 0, TAU); ctx.stroke();
      }
      ctx.fillStyle = 'rgba(224,170,90,0.34)'; ctx.beginPath(); ctx.arc(cx, cy, 13, 0, TAU); ctx.fill();
      ctx.fillStyle = 'rgba(224,170,90,0.30)';
      for (let k = 0; k < 4; k++) { const a = k / 4 * TAU + Math.PI / 4; ctx.beginPath(); ctx.ellipse(cx + Math.cos(a) * 60, cy + Math.sin(a) * 60, 16, 6, a, 0, TAU); ctx.fill(); }
    }
  } else {
    ctx.fillStyle = '#efe2cc'; ctx.fillRect(0, 0, S, S);
    speckle(ctx, S, S, 5000, 0.6, 5, 3);
  }
  return c;
}

export function panelTexture() {
  // fluted dark blue-grey wall panelling with a subtle sheen gradient (lounge)
  const S = 512;
  const { c, ctx } = mkCanvas(S, S);
  const g = ctx.createLinearGradient(0, 0, S, S);
  g.addColorStop(0, '#3c546b'); g.addColorStop(0.5, '#2b3f53'); g.addColorStop(1, '#203040');
  ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
  for (let i = 0; i < 8; i++) {
    const x0 = i * 64;
    const lg = ctx.createLinearGradient(x0, 0, x0 + 64, 0);
    lg.addColorStop(0, 'rgba(0,0,0,0.28)'); lg.addColorStop(0.18, 'rgba(255,255,255,0.08)'); lg.addColorStop(0.5, 'rgba(255,255,255,0.02)');
    lg.addColorStop(0.82, 'rgba(0,0,0,0.12)'); lg.addColorStop(1, 'rgba(0,0,0,0.3)');
    ctx.fillStyle = lg; ctx.fillRect(x0, 0, 64, S);
  }
  ctx.strokeStyle = 'rgba(150,180,205,0.10)'; ctx.lineWidth = 8;
  for (let i = 0; i < 4; i++) {
    ctx.beginPath();
    for (let x = 0; x <= S; x += 8) {
      const y = 64 + i * 128 + Math.sin((x / S) * Math.PI * 2 + i) * 26;
      x === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  speckle(ctx, S, S, 2500, 0.4, 9, 2);
  return c;
}

// ------------------------------------------------------------------- felt ----

const FELT_PAL = {
  apartment: { light: '#8c5a34', base: '#714528', dark: '#4c2d17', ink: '#e6d8c0' },
  lounge:    { light: '#21709f', base: '#155678', dark: '#0b3650', ink: '#d4e6f2' },
  casino:    { light: '#a02c35', base: '#7d1b24', dark: '#4e0f17', ink: '#f0dfcc' },
  // G21 fix3: deeper, greener teal matching the Astra reference felt (less minty, darker; white oval/labels keep
  // full contrast). Rendered median ~#2f6a61 under the bright ballroom lighting.
  tournament: { light: '#26766d', base: '#185650', dark: '#0b3936', ink: '#eaf2ee' },
};
export function feltTexture(roomId) {
  const pal = FELT_PAL[roomId] || FELT_PAL.lounge;
  const W = 2048, H = 1024;
  const { c, ctx } = mkCanvas(W, H);
  let s = 1337; const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  ctx.clearRect(0, 0, W, H);
  const g = ctx.createRadialGradient(W / 2, H / 2, 40, W / 2, H / 2, 1060);
  g.addColorStop(0, pal.light); g.addColorStop(0.5, pal.base); g.addColorStop(1, pal.dark);
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  // cloth nap: fine directional fibre noise
  for (let i = 0; i < 38000; i++) {
    const x = rnd() * W, y = rnd() * H;
    ctx.fillStyle = rnd() < 0.5 ? `rgba(255,255,255,${0.02 + rnd() * 0.035})` : `rgba(0,0,0,${0.03 + rnd() * 0.05})`;
    ctx.fillRect(x, y, 2 + rnd() * 4, 1.2 + rnd());
  }
  // soft darker halo where the rail shadows the felt
  ctx.save();
  ctx.strokeStyle = 'rgba(0,0,0,0.42)'; ctx.lineWidth = 120; ctx.filter = 'blur(30px)';
  ctx.beginPath(); ctx.ellipse(W / 2, H / 2, 980, 474, 0, 0, Math.PI * 2); ctx.stroke();
  ctx.restore();
  // betting line (double arc near the rail) as painted on PKR felt
  const ink = pal.ink;
  ctx.save();
  ctx.strokeStyle = rgba(ink, 0.55); ctx.lineWidth = 11;
  ctx.beginPath(); ctx.ellipse(W / 2, H / 2, 818, 404, 0, 0, Math.PI * 2); ctx.stroke();
  ctx.strokeStyle = rgba(ink, 0.32); ctx.lineWidth = 5;
  ctx.beginPath(); ctx.ellipse(W / 2, H / 2, 862, 430, 0, 0, Math.PI * 2); ctx.stroke();
  ctx.restore();
  // big PKR swirl + wordmark (cream/white, slightly worn like screen print)
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.35)'; ctx.shadowBlur = 14; ctx.shadowOffsetY = 6;
  // new POKER lockup: teal club emblem + bold italic wordmark, printed calmly so the detail stays readable
  // (printed slightly toward the hero so the pot / pot-label never hides the wordmark from the hero camera)
  ctx.filter = 'brightness(0.88)';
  drawClubEmblem(ctx, 716, 646, 92, { alpha: 0.94, cut: pal.base });
  drawPokerWord(ctx, 828, 648, 114, { alpha: 0.90, color: ink });
  ctx.filter = 'none';
  ctx.restore();
  ctx.save();
  ctx.font = '700 36px "Segoe UI", Arial, sans-serif';
  ctx.fillStyle = rgba(ink, 0.50);
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  if ('letterSpacing' in ctx) ctx.letterSpacing = '17px';
  ctx.fillText('POKER', 902, 608);
  ctx.restore();
  // worn-print mottling over the logo
  ctx.save();
  ctx.globalCompositeOperation = 'source-atop';
  for (let i = 0; i < 900; i++) {
    const x = 590 + rnd() * 940, y = 560 + rnd() * 180;
    ctx.fillStyle = rnd() < 0.5 ? `rgba(0,0,0,${0.03 + rnd() * 0.05})` : rgba(pal.light, 0.10 + rnd() * 0.12);
    ctx.fillRect(x, y, 1 + rnd() * 3, 1 + rnd() * 2.5);
  }
  ctx.restore();
  return c;
}

// ------------------------------------------------------------------ cards ----
export const SUIT_NAMES = ['clubs', 'diamonds', 'hearts', 'spades'];
export function suitColor(suit, fourColor) {
  if (suit === 1) return fourColor ? '#1f4fd0' : '#d4242c';
  if (suit === 2) return '#d4242c';
  if (suit === 3) return fourColor ? '#1b8a44' : '#161616';
  return '#161616';
}

export function drawSuit(ctx, suit, cx, cy, s, color) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.fillStyle = color; ctx.strokeStyle = color;
  ctx.beginPath();
  if (suit === 2) { // heart
    ctx.moveTo(0, 0.42 * s);
    ctx.bezierCurveTo(-0.62 * s, -0.02 * s, -0.54 * s, -0.54 * s, -0.2 * s, -0.5 * s);
    ctx.bezierCurveTo(-0.07 * s, -0.48 * s, 0, -0.38 * s, 0, -0.28 * s);
    ctx.bezierCurveTo(0, -0.38 * s, 0.07 * s, -0.48 * s, 0.2 * s, -0.5 * s);
    ctx.bezierCurveTo(0.54 * s, -0.54 * s, 0.62 * s, -0.02 * s, 0, 0.42 * s);
    ctx.fill();
  } else if (suit === 1) { // diamond
    ctx.moveTo(0, -0.5 * s);
    ctx.quadraticCurveTo(0.12 * s, -0.22 * s, 0.4 * s, 0);
    ctx.quadraticCurveTo(0.12 * s, 0.22 * s, 0, 0.5 * s);
    ctx.quadraticCurveTo(-0.12 * s, 0.22 * s, -0.4 * s, 0);
    ctx.quadraticCurveTo(-0.12 * s, -0.22 * s, 0, -0.5 * s);
    ctx.fill();
  } else if (suit === 3) { // spade
    ctx.moveTo(0, -0.52 * s);
    ctx.bezierCurveTo(0.1 * s, -0.32 * s, 0.5 * s, -0.16 * s, 0.48 * s, 0.12 * s);
    ctx.bezierCurveTo(0.46 * s, 0.34 * s, 0.18 * s, 0.38 * s, 0.05 * s, 0.18 * s);
    ctx.lineTo(0.15 * s, 0.46 * s); ctx.lineTo(-0.15 * s, 0.46 * s); ctx.lineTo(-0.05 * s, 0.18 * s);
    ctx.bezierCurveTo(-0.18 * s, 0.38 * s, -0.46 * s, 0.34 * s, -0.48 * s, 0.12 * s);
    ctx.bezierCurveTo(-0.5 * s, -0.16 * s, -0.1 * s, -0.32 * s, 0, -0.52 * s);
    ctx.fill();
  } else { // club
    const r = 0.225 * s;
    ctx.arc(0, -0.25 * s, r, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(-0.235 * s, 0.05 * s, r, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(0.235 * s, 0.05 * s, r, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath();
    ctx.moveTo(0, -0.02 * s); ctx.lineTo(0.16 * s, 0.48 * s); ctx.lineTo(-0.16 * s, 0.48 * s); ctx.closePath(); ctx.fill();
  }
  ctx.restore();
}

const RANK_CHARS = '23456789TJQKA';
const CW = 256, CH = 358;

// pip layout: [x, y, flipped]
function pipLayout(rank) {
  const L = 96, R = 160, C = 128;
  const T = 84, B = 274, MT = 138, MB = 220, M = 179;
  switch (rank) {
    case 0: return [[C, T, 0], [C, B, 1]];
    case 1: return [[C, T, 0], [C, M, 0], [C, B, 1]];
    case 2: return [[L, T, 0], [R, T, 0], [L, B, 1], [R, B, 1]];
    case 3: return [[L, T, 0], [R, T, 0], [C, M, 0], [L, B, 1], [R, B, 1]];
    case 4: return [[L, T, 0], [R, T, 0], [L, M, 0], [R, M, 0], [L, B, 1], [R, B, 1]];
    case 5: return [[L, T, 0], [R, T, 0], [L, M, 0], [R, M, 0], [L, B, 1], [R, B, 1], [C, 132, 0]];
    case 6: return [[L, T, 0], [R, T, 0], [L, M, 0], [R, M, 0], [L, B, 1], [R, B, 1], [C, 132, 0], [C, 226, 1]];
    case 7: return [[L, 78, 0], [R, 78, 0], [L, 146, 0], [R, 146, 0], [C, M, 0], [L, 212, 1], [R, 212, 1], [L, 280, 1], [R, 280, 1]];
    case 8: return [[L, 78, 0], [R, 78, 0], [L, 130, 0], [R, 130, 0], [L, 228, 1], [R, 228, 1], [L, 280, 1], [R, 280, 1], [C, 153, 0], [C, 205, 1]];
    default: return [];
  }
}

export function drawCardFace(ctx, card, fourColor, w = CW, h = CH) {
  const rank = Math.floor(card / 4), suit = card % 4;
  const col = suitColor(suit, fourColor);
  const sx = w / CW, sy = h / CH;
  ctx.save();
  ctx.scale(sx, sy);
  ctx.clearRect(0, 0, CW, CH);
  // rounded white card stock with a soft paper gradient
  rr(ctx, 2, 2, CW - 4, CH - 4, 26);
  const g = ctx.createLinearGradient(0, 0, CW, CH);
  g.addColorStop(0, '#ffffff'); g.addColorStop(0.55, '#fbfaf6'); g.addColorStop(1, '#eeede7');
  ctx.fillStyle = g; ctx.fill();
  ctx.save(); ctx.clip();
  ctx.fillStyle = 'rgba(0,0,0,0.022)';
  ctx.beginPath(); ctx.moveTo(0, CH); ctx.lineTo(CW * 0.9, 0); ctx.lineTo(CW, 0); ctx.lineTo(0, CH * 1.15); ctx.fill();
  // faint guilloche lines around the edge for a premium card look
  ctx.strokeStyle = rgba(col, 0.10); ctx.lineWidth = 2;
  rr(ctx, 12, 12, CW - 24, CH - 24, 18); ctx.stroke();
  ctx.restore();
  ctx.lineWidth = 3.5; ctx.strokeStyle = 'rgba(30,30,34,0.42)';
  rr(ctx, 2, 2, CW - 4, CH - 4, 26); ctx.stroke();

  const rc = RANK_CHARS[rank];
  // corner indices (top-left + rotated bottom-right)
  const drawIndex = (x, y, flip) => {
    ctx.save(); ctx.translate(x, y); if (flip) ctx.rotate(Math.PI);
    ctx.fillStyle = col; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = '800 64px "Segoe UI", Arial, sans-serif';
    ctx.fillText(rc, 0, -18);
    drawSuit(ctx, suit, 0, 34, 44, col);
    ctx.restore();
  };
  drawIndex(41, 48, false);
  drawIndex(CW - 41, CH - 48, true);

  if (rank >= 9) {
    drawCourtCard(ctx, rank, suit, col, fourColor);
  } else if (rank === 12) {
    // Ace: large suit with a soft halo ring
    ctx.save();
    ctx.strokeStyle = rgba(col, 0.22); ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(CW / 2, CH / 2 + 6, 92, 0, Math.PI * 2); ctx.stroke();
    ctx.restore();
    drawSuit(ctx, suit, CW / 2, CH / 2 + 6, 132, col);
  } else {
    const pips = pipLayout(rank);
    const ps = rank === 9 ? 42 : 46;
    for (const [x, y, flip] of pips) {
      ctx.save(); ctx.translate(x, y); if (flip) ctx.rotate(Math.PI);
      drawSuit(ctx, suit, 0, 0, ps, col); ctx.restore();
    }
  }
  ctx.restore();
}

// Classic double-headed court card art (J / Q / K): crown, stylised bust, robe & ornament.
function drawCourtCard(ctx, rank, suit, col, fourColor) {
  const X0 = 62, Y0 = 56, W = 132, H = 246;
  const accent = '#c99a3a', blue = '#274a86', cream = '#f6eedb', dark = '#1b1a20';
  const isRed = suit === 2 || (suit === 1 && !fourColor);
  const robe = isRed ? '#b8262e' : (suit === 1 ? '#2a56b8' : (suit === 3 && fourColor ? '#1c8a48' : '#26262e'));
  // frame
  ctx.save();
  rr(ctx, X0, Y0, W, H, 12);
  const bg = ctx.createLinearGradient(0, Y0, 0, Y0 + H);
  bg.addColorStop(0, '#fdf8ea'); bg.addColorStop(0.5, '#f3e7c9'); bg.addColorStop(1, '#fdf8ea');
  ctx.fillStyle = bg; ctx.fill();
  ctx.lineWidth = 4; ctx.strokeStyle = rgba(col, 0.7); ctx.stroke();
  rr(ctx, X0 + 6, Y0 + 6, W - 12, H - 12, 8); ctx.lineWidth = 1.6; ctx.strokeStyle = rgba(col, 0.45); ctx.stroke();
  ctx.save(); ctx.clip();
  // top half bust (mirrored for the bottom half)
  const drawBust = () => {
    const cx = X0 + W / 2, top = Y0 + 6;
    // robe / shoulders
    ctx.fillStyle = robe;
    ctx.beginPath(); ctx.moveTo(cx - 62, top + 122); ctx.quadraticCurveTo(cx - 48, top + 74, cx - 22, top + 68); ctx.lineTo(cx + 22, top + 68); ctx.quadraticCurveTo(cx + 48, top + 74, cx + 62, top + 122); ctx.closePath(); ctx.fill();
    // gold trim + pattern
    ctx.strokeStyle = accent; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.moveTo(cx - 40, top + 86); ctx.lineTo(cx - 10, top + 108); ctx.lineTo(cx - 22, top + 122); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cx + 40, top + 86); ctx.lineTo(cx + 10, top + 108); ctx.lineTo(cx + 22, top + 122); ctx.stroke();
    ctx.fillStyle = accent;
    for (let i = 0; i < 5; i++) { ctx.beginPath(); ctx.arc(cx - 46 + i * 23, top + 114 - Math.abs(i - 2) * 3, 3, 0, Math.PI * 2); ctx.fill(); }
    // collar
    ctx.fillStyle = cream; ctx.strokeStyle = rgba(col, 0.8); ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(cx - 20, top + 70); ctx.lineTo(cx, top + 86); ctx.lineTo(cx + 20, top + 70); ctx.lineTo(cx + 14, top + 60); ctx.lineTo(cx - 14, top + 60); ctx.closePath(); ctx.fill(); ctx.stroke();
    // hair (K/Q longer)
    ctx.fillStyle = rank === 12 ? dark : (isRed ? '#7a3a1c' : '#2a2018');
    if (rank === 12) { // Queen: hair sides
      ctx.beginPath(); ctx.ellipse(cx - 24, top + 42, 12, 26, 0.15, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.ellipse(cx + 24, top + 42, 12, 26, -0.15, 0, Math.PI * 2); ctx.fill();
    }
    // face
    ctx.fillStyle = '#f2d3b3'; ctx.strokeStyle = '#8a5a36'; ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.ellipse(cx, top + 44, 20, 24, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    // hair fringe / cap
    ctx.fillStyle = rank === 12 ? dark : (isRed ? '#7a3a1c' : '#2a2018');
    ctx.beginPath(); ctx.moveTo(cx - 21, top + 38); ctx.quadraticCurveTo(cx - 16, top + 16, cx, top + 18); ctx.quadraticCurveTo(cx + 16, top + 16, cx + 21, top + 38); ctx.quadraticCurveTo(cx + 8, top + 28, cx, top + 30); ctx.quadraticCurveTo(cx - 8, top + 28, cx - 21, top + 38); ctx.fill();
    // eyes / brows / moustache (K)
    ctx.fillStyle = dark;
    ctx.beginPath(); ctx.arc(cx - 8, top + 44, 2.6, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(cx + 8, top + 44, 2.6, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = dark; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(cx - 12, top + 38); ctx.lineTo(cx - 4, top + 37); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cx + 12, top + 38); ctx.lineTo(cx + 4, top + 37); ctx.stroke();
    if (rank === 11) { // King: beard + moustache
      ctx.fillStyle = '#e9e2d2';
      ctx.beginPath(); ctx.moveTo(cx - 17, top + 56); ctx.quadraticCurveTo(cx, top + 86, cx + 17, top + 56); ctx.quadraticCurveTo(cx, top + 64, cx - 17, top + 56); ctx.fill();
      ctx.strokeStyle = '#e9e2d2'; ctx.lineWidth = 4;
      ctx.beginPath(); ctx.moveTo(cx - 12, top + 58); ctx.quadraticCurveTo(cx, top + 52, cx + 12, top + 58); ctx.stroke();
    } else if (rank === 10) { // Queen: necklace
      ctx.strokeStyle = accent; ctx.lineWidth = 2.2;
      ctx.beginPath(); ctx.arc(cx, top + 62, 12, 0.2, Math.PI - 0.2); ctx.stroke();
      ctx.fillStyle = accent; ctx.beginPath(); ctx.arc(cx, top + 74, 3.2, 0, Math.PI * 2); ctx.fill();
    } else { // Jack: feather / cap
      ctx.fillStyle = accent; ctx.beginPath(); ctx.moveTo(cx + 16, top + 26); ctx.quadraticCurveTo(cx + 40, top + 6, cx + 46, top + 24); ctx.quadraticCurveTo(cx + 32, top + 26, cx + 22, top + 34); ctx.fill();
    }
    ctx.fillStyle = '#b8564e'; ctx.beginPath(); ctx.ellipse(cx, top + 58, 6, 2.6, 0, 0, Math.PI * 2); ctx.fill();
    // crown
    ctx.fillStyle = accent; ctx.strokeStyle = '#7a5a1c'; ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(cx - 20, top + 18); ctx.lineTo(cx - 24, top - 2); ctx.lineTo(cx - 10, top + 8); ctx.lineTo(cx, top - 8); ctx.lineTo(cx + 10, top + 8); ctx.lineTo(cx + 24, top - 2); ctx.lineTo(cx + 20, top + 18); ctx.closePath();
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = robe; ctx.beginPath(); ctx.arc(cx, top + 11, 3, 0, Math.PI * 2); ctx.fill();
    // suit emblem on the chest
    drawSuit(ctx, suit, cx, top + 96, 22, col);
  };
  drawBust();
  // mirror for the bottom half
  ctx.save(); ctx.translate(0, Y0 * 2 + H); ctx.scale(1, -1); drawBust(); ctx.restore();
  // centre divider
  ctx.fillStyle = rgba(col, 0.75); ctx.fillRect(X0, Y0 + H / 2 - 2, W, 4);
  ctx.fillStyle = accent; ctx.fillRect(X0, Y0 + H / 2 - 6, W, 2); ctx.fillRect(X0, Y0 + H / 2 + 4, W, 2);
  ctx.restore();
  ctx.restore();
  // rank letter badge in the opposite corners for instant readability
  ctx.save();
  ctx.fillStyle = col; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = '800 40px Georgia, "Times New Roman", serif';
  ctx.fillText(RANK_CHARS[rank], CW - 40, 46);
  ctx.restore();
  ctx.restore();
}

export function cardFaceTexture(card, fourColor) {
  const { c, ctx } = mkCanvas(CW, CH);
  drawCardFace(ctx, card, fourColor);
  return makeTex(c);
}

export function cardBackTexture() {
  const { c, ctx } = mkCanvas(CW, CH);
  rr(ctx, 2, 2, CW - 4, CH - 4, 26);
  const g = ctx.createLinearGradient(0, 0, CW, CH);
  g.addColorStop(0, '#0d3b4a'); g.addColorStop(0.5, '#07232e'); g.addColorStop(1, '#0b3340');
  ctx.fillStyle = g; ctx.fill();
  ctx.save(); ctx.clip();
  // lattice of small teal club emblems (brand pattern)
  ctx.strokeStyle = 'rgba(70,214,208,0.10)'; ctx.lineWidth = 3;
  for (let i = -10; i < 16; i++) {
    ctx.beginPath(); ctx.moveTo(i * 30, 0); ctx.lineTo(i * 30 + 190, CH); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(i * 30 + 190, 0); ctx.lineTo(i * 30, CH); ctx.stroke();
  }
  for (let y = 0; y < 9; y++) for (let x = 0; x < 7; x++) drawClubEmblem(ctx, 14 + x * 38 + (y % 2) * 19, 16 + y * 38, 13, { alpha: 0.26, cut: '#0a2a35' });
  ctx.fillStyle = 'rgba(5,22,30,0.52)'; ctx.fillRect(20, 20, CW - 40, CH - 40);
  ctx.restore();
  // teal + white double frame with corner diamonds
  ctx.strokeStyle = '#3ad6cd'; ctx.lineWidth = 7;
  rr(ctx, 18, 18, CW - 36, CH - 36, 18); ctx.stroke();
  ctx.strokeStyle = 'rgba(236,250,250,0.55)'; ctx.lineWidth = 2.5;
  rr(ctx, 30, 30, CW - 60, CH - 60, 12); ctx.stroke();
  for (const [x, y] of [[40, 40], [CW - 40, 40], [40, CH - 40], [CW - 40, CH - 40]]) {
    ctx.fillStyle = '#3ad6cd'; ctx.beginPath(); ctx.moveTo(x, y - 10); ctx.lineTo(x + 10, y); ctx.lineTo(x, y + 10); ctx.lineTo(x - 10, y); ctx.closePath(); ctx.fill();
  }
  // centre medallion: emblem + wordmark
  const mg = ctx.createRadialGradient(CW / 2, CH / 2 - 20, 6, CW / 2, CH / 2, 112);
  mg.addColorStop(0, '#0f4456'); mg.addColorStop(1, '#061c26');
  ctx.fillStyle = mg; ctx.strokeStyle = '#3ad6cd'; ctx.lineWidth = 4;
  ctx.beginPath(); ctx.ellipse(CW / 2, CH / 2, 92, 118, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  ctx.strokeStyle = 'rgba(236,250,250,0.35)'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.ellipse(CW / 2, CH / 2, 82, 108, 0, 0, Math.PI * 2); ctx.stroke();
  drawClubEmblem(ctx, CW / 2, CH / 2 - 32, 54, { cut: '#0a2a36' });
  drawPokerWord(ctx, CW / 2 - 83, CH / 2 + 64, 28, { alpha: 0.97 });
  return makeTex(c);
}

// chip colour styles: base, edge-stripe accent, text
const CHIP_STYLE = {
  0.25: { base: '#4f8f8a', accent: '#f1eee4', text: '#ffffff' },
  0.10: { base: '#d9822b', accent: '#f7f2e6', text: '#1d1d1f' },
  0.05: { base: '#e3d9c6', accent: '#3a5f8f', text: '#1d1d1f' },
  0.01: { base: '#8f9aa8', accent: '#f1eee4', text: '#1d1d1f' },
  1:    { base: '#f1eee4', accent: '#c9302c', text: '#1d1d1f' },
  5:    { base: '#c9302c', accent: '#f1eee4', text: '#ffffff' },
  25:   { base: '#2f8d5b', accent: '#f1eee4', text: '#ffffff' },
  100:  { base: '#26282d', accent: '#e6e6e2', text: '#ffffff' },
  500:  { base: '#6b3fa0', accent: '#f1eee4', text: '#ffffff' },
  1000: { base: '#d8a536', accent: '#3a2a12', text: '#1d1d1f' },
  // G23 tournament denominations (distinct hues + high-contrast edge spots so piles stay readable at 720p)
  5000:    { base: '#e2761f', accent: '#f8ecd4', text: '#ffffff' },
  25000:   { base: '#c22f7f', accent: '#fbe9f4', text: '#ffffff' },
  100000:  { base: '#142a55', accent: '#f2c14e', text: '#f6e4ac' },
  // G23 fix3: high-roller tournament chips so 1.2M and 1.5M differ (violet 500K, charcoal+gold 1M)
  500000:  { base: '#5b2d82', accent: '#f4e4bd', text: '#fff3d6' },
  1000000: { base: '#1f232a', accent: '#ffd76a', text: '#ffe6a3' },
};

export function chipFaceTexture(denom) {
  const S = 128; const st = CHIP_STYLE[denom] || CHIP_STYLE[1];
  const { c, ctx } = mkCanvas(S, S);
  ctx.clearRect(0, 0, S, S);
  ctx.fillStyle = st.base; ctx.beginPath(); ctx.arc(64, 64, 62, 0, Math.PI * 2); ctx.fill();
  // 8 edge stripes with a soft inner bevel
  ctx.fillStyle = st.accent;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(64 + Math.cos(a - 0.17) * 48, 64 + Math.sin(a - 0.17) * 48);
    ctx.lineTo(64 + Math.cos(a - 0.19) * 64, 64 + Math.sin(a - 0.19) * 64);
    ctx.arc(64, 64, 64, a - 0.19, a + 0.19);
    ctx.lineTo(64 + Math.cos(a + 0.17) * 48, 64 + Math.sin(a + 0.17) * 48);
    ctx.arc(64, 64, 48, a + 0.17, a - 0.17, true);
    ctx.closePath(); ctx.fill();
  }
  // inner disc with emboss ring
  const ig = ctx.createRadialGradient(56, 52, 4, 64, 64, 46);
  ig.addColorStop(0, shade(st.base, 0.16)); ig.addColorStop(1, shade(st.base, -0.10));
  ctx.fillStyle = ig; ctx.beginPath(); ctx.arc(64, 64, 44, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,0.35)'; ctx.lineWidth = 3; ctx.beginPath(); ctx.arc(64, 64, 44, 0, Math.PI * 2); ctx.stroke();
  ctx.strokeStyle = rgba(st.accent, 0.95); ctx.lineWidth = 3.5;
  ctx.beginPath(); ctx.arc(64, 64, 40, 0, Math.PI * 2); ctx.stroke();
  // little dashes around the ring
  ctx.setLineDash([5, 5]); ctx.lineWidth = 2; ctx.strokeStyle = rgba(st.accent, 0.7);
  ctx.beginPath(); ctx.arc(64, 64, 34, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
  // denomination + micro text
  ctx.fillStyle = st.text; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const label = denom >= 1000000 ? `${+(denom / 1000000).toFixed(1)}M` : denom >= 1000 ? `${Math.round(denom / 1000)}K` : (denom > 0 && denom < 1 ? (denom < 0.02 ? '1c' : String(Math.round(denom * 100))) : String(denom));
  ctx.font = `800 ${label.length >= 4 ? 24 : label.length > 2 ? 30 : 36}px "Segoe UI", Arial, sans-serif`;
  ctx.fillText(label, 64, 64);
  ctx.font = '700 8px "Segoe UI", Arial, sans-serif';
  ctx.fillStyle = rgba(st.text, 0.75);
  ctx.fillText('POKER', 64, 90);
  // lighting: top-left highlight, bottom-right shade
  const g = ctx.createLinearGradient(0, 0, S, S);
  g.addColorStop(0, 'rgba(255,255,255,0.28)'); g.addColorStop(0.45, 'rgba(255,255,255,0)'); g.addColorStop(1, 'rgba(0,0,0,0.28)');
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(64, 64, 62, 0, Math.PI * 2); ctx.fill();
  return makeTex(c);
}

export function chipSideTexture(denom, count = 1) {
  const W = 128, rh = 28; const st = CHIP_STYLE[denom] || CHIP_STYLE[1];
  const { c, ctx } = mkCanvas(W, rh * count);
  for (let k = 0; k < count; k++) {
    const y = k * rh;
    ctx.fillStyle = st.base; ctx.fillRect(0, y, W, rh);
    ctx.fillStyle = st.accent;
    for (let i = 0; i < 8; i++) ctx.fillRect(i * 16 + 4, y + 3, 8, rh - 8);
    // top bevel highlight, bottom groove
    ctx.fillStyle = 'rgba(255,255,255,0.30)'; ctx.fillRect(0, y, W, 2.5);
    ctx.fillStyle = 'rgba(0,0,0,0.50)'; ctx.fillRect(0, y + rh - 4, W, 4);
    // cylinder shading
    const g = ctx.createLinearGradient(0, 0, W, 0);
    g.addColorStop(0, 'rgba(0,0,0,0.50)'); g.addColorStop(0.22, 'rgba(255,255,255,0.20)');
    g.addColorStop(0.5, 'rgba(255,255,255,0.04)'); g.addColorStop(0.76, 'rgba(0,0,0,0.20)'); g.addColorStop(1, 'rgba(0,0,0,0.56)');
    ctx.fillStyle = g; ctx.fillRect(0, y, W, rh);
  }
  const t = makeTex(c); return t;
}

// ------------------------------------------------------- labels & bubbles ----
export function drawPlate(canvas, o) {
  const ctx = canvas.getContext('2d'); const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = 16; ctx.shadowOffsetY = 5;
  rr(ctx, 10, 10, W - 20, H - 20, 28);
  const g = ctx.createLinearGradient(0, 0, 0, H);
  if (o.status === 'winner') { g.addColorStop(0, 'rgba(74,54,14,0.94)'); g.addColorStop(1, 'rgba(28,20,6,0.94)'); }
  else if (o.active) { g.addColorStop(0, 'rgba(64,46,12,0.94)'); g.addColorStop(1, 'rgba(24,17,5,0.94)'); }
  else { g.addColorStop(0, 'rgba(20,26,33,0.92)'); g.addColorStop(1, 'rgba(8,11,15,0.92)'); }
  ctx.fillStyle = g; ctx.fill();
  ctx.restore();
  rr(ctx, 10, 10, W - 20, H - 20, 28);
  ctx.lineWidth = (o.active || o.status === 'winner') ? 7 : 3.5;
  ctx.strokeStyle = (o.active || o.status === 'winner') ? '#f4c95c' : (o.isHero ? '#49c6db' : 'rgba(255,255,255,0.30)');
  ctx.stroke();
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillStyle = (o.active || o.status === 'winner') ? '#ffe6a6' : (o.isHero ? '#9be7f2' : '#a9c4cb');
  let nm = String(o.name || 'Player');
  if (nm.length > 16) nm = nm.slice(0, 15) + '…';
  // auto-shrink the name until it fits inside the plate with padding
  let nmSize = 42;
  ctx.font = `700 ${nmSize}px "Segoe UI", Arial, sans-serif`;
  while (nmSize > 20 && ctx.measureText(nm).width > W - 64) {
    nmSize -= 2; ctx.font = `700 ${nmSize}px "Segoe UI", Arial, sans-serif`;
  }
  ctx.fillText(nm, W / 2, 41);
  ctx.fillStyle = '#ffffff';
  let txt = o.stackText ?? '';
  if (o.status === 'sitout') txt = 'Sit out';
  if (o.status === 'out') txt = 'Out';
  // auto-shrink long stacks so they always fit inside the plate
  let stSize = 66;
  ctx.font = `800 ${stSize}px "Segoe UI", Arial, sans-serif`;
  while (stSize > 30 && ctx.measureText(txt).width > W - 56) {
    stSize -= 4; ctx.font = `800 ${stSize}px "Segoe UI", Arial, sans-serif`;
  }
  ctx.fillText(txt, W / 2, 97);
}

export function drawPill(canvas, text, o = {}) {
  const ctx = canvas.getContext('2d'); const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.5)'; ctx.shadowBlur = 10; ctx.shadowOffsetY = 3;
  rr(ctx, 6, 6, W - 12, H - 12, (H - 12) / 2);
  ctx.fillStyle = o.bg || 'rgba(8,14,20,0.86)'; ctx.fill();
  ctx.restore();
  rr(ctx, 6, 6, W - 12, H - 12, (H - 12) / 2);
  ctx.lineWidth = 3; ctx.strokeStyle = o.border || 'rgba(255,255,255,0.28)'; ctx.stroke();
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillStyle = o.color || '#ffffff';
  // auto-shrink long amounts (e.g. "Pot 507,384") so the text always fits inside the pill
  let size = Number(o.size) || 52;
  const maxW = W - 40;
  ctx.font = `800 ${size}px "Segoe UI", Arial, sans-serif`;
  while (size > 26 && ctx.measureText(String(text)).width > maxW) { size -= 3; ctx.font = `800 ${size}px "Segoe UI", Arial, sans-serif`; }
  ctx.fillText(text, W / 2, H / 2 + 3);
}

export function dealerButtonTexture() {
  const S = 128; const { c, ctx } = mkCanvas(S, S);
  ctx.clearRect(0, 0, S, S);
  ctx.fillStyle = '#f6f3ea'; ctx.beginPath(); ctx.arc(64, 64, 60, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#18c4be'; ctx.lineWidth = 6; ctx.beginPath(); ctx.arc(64, 64, 54, 0, Math.PI * 2); ctx.stroke();
  ctx.strokeStyle = 'rgba(0,0,0,0.22)'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(64, 64, 46, 0, Math.PI * 2); ctx.stroke();
  drawClubEmblem(ctx, 64, 47, 27, { cut: '#f6f3ea' });
  ctx.fillStyle = '#102028'; ctx.font = '900 19px "Segoe UI", Arial, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  if ('letterSpacing' in ctx) ctx.letterSpacing = '1px';
  ctx.fillText('DEALER', 64, 93);
  return makeTex(c);
}

// bubble: draws onto passed canvas (512x256). Returns nothing; text wrapped.
export function drawBubble(canvas, text, o = {}) {
  const ctx = canvas.getContext('2d'); const W = canvas.width, H = canvas.height;
  ctx.clearRect(0, 0, W, H);
  const padX = 26, padY = 20;
  const bigEmoji = o.emojiFront ? 76 : 0;
  const lines = [];
  ctx.font = '800 40px "Segoe UI", Arial, sans-serif';
  const maxW = W - padX * 2 - 40;
  for (const para of String(text || '').split('\n')) {
    const words = para.split(/\s+/);
    let line = '';
    for (const w of words) {
      const test = line ? line + ' ' + w : w;
      if (ctx.measureText(test).width > maxW && line) { lines.push(line); line = w; } else line = test;
    }
    lines.push(line);
  }
  if (lines.length > 5) { lines.length = 5; lines[4] = lines[4].slice(0, 24) + '…'; }
  const lineH = 48;
  const textW = Math.max(...lines.map((l) => ctx.measureText(l).width), 40);
  const bw = Math.min(W - 8, Math.max(textW + 58, bigEmoji ? 150 : 110));
  const bh = padY * 2 + lines.length * lineH + bigEmoji;
  const tipY = H - 6;
  const by = tipY - 26 - bh;
  const bx = (W - bw) / 2;
  // PKR-style warm yellow bubble
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = 14; ctx.shadowOffsetY = 5;
  rr(ctx, bx, by, bw, bh, Math.min(30, bh / 2));
  const g = ctx.createLinearGradient(0, by, 0, by + bh);
  g.addColorStop(0, '#fff5b8'); g.addColorStop(0.55, '#ffe680'); g.addColorStop(1, '#f6c93a');
  ctx.fillStyle = g; ctx.fill();
  ctx.restore();
  // tail
  ctx.fillStyle = '#f3c338';
  ctx.beginPath();
  ctx.moveTo(W / 2 - 22, by + bh - 2); ctx.lineTo(W / 2, tipY); ctx.lineTo(W / 2 + 22, by + bh - 2); ctx.closePath(); ctx.fill();
  // border + inner highlight
  rr(ctx, bx, by, bw, bh, Math.min(30, bh / 2));
  ctx.lineWidth = 6; ctx.strokeStyle = o.border || '#8a6412'; ctx.stroke();
  ctx.lineWidth = 2.5; ctx.strokeStyle = 'rgba(255,255,255,0.55)';
  rr(ctx, bx + 7, by + 6, bw - 14, bh - 15, Math.min(22, bh / 2 - 6)); ctx.stroke();
  // content
  let ty = by + padY;
  if (bigEmoji) {
    ctx.font = '64px "Segoe UI Emoji", "Apple Color Emoji", sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(o.emojiFront, W / 2, ty + 40);
    ty += bigEmoji;
  }
  ctx.font = '800 40px "Segoe UI", Arial, sans-serif';
  ctx.fillStyle = o.color || '#241a06';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  lines.forEach((l, i) => ctx.fillText(l, W / 2, ty + lineH * i + lineH / 2 + 2));
}

// ------------------------------------------------------------- room art ------
export function pictureTexture(kind) {
  const W = 256, H = 320; const { c, ctx } = mkCanvas(W, H);
  const g = ctx.createLinearGradient(0, 0, 0, H);
  if (kind === 'sunset') {
    g.addColorStop(0, '#3a2a5e'); g.addColorStop(0.45, '#d8683c'); g.addColorStop(0.7, '#f2b35a'); g.addColorStop(1, '#2a2a4a');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#fbe08a'; ctx.beginPath(); ctx.arc(150, 168, 34, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#2b2340'; ctx.beginPath(); ctx.moveTo(0, 240); ctx.lineTo(70, 180); ctx.lineTo(120, 225); ctx.lineTo(180, 170); ctx.lineTo(W, 235); ctx.lineTo(W, H); ctx.lineTo(0, H); ctx.fill();
    ctx.fillStyle = '#3a2f55'; ctx.fillRect(0, 262, W, 58);
    ctx.fillStyle = 'rgba(251,224,138,0.5)';
    for (let i = 0; i < 8; i++) ctx.fillRect(120, 270 + i * 6, 60 - i * 5, 3);
  } else if (kind === 'sea') {
    g.addColorStop(0, '#9fc7e6'); g.addColorStop(0.5, '#e8f1f4'); g.addColorStop(0.52, '#2c6f95'); g.addColorStop(1, '#143b56');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.moveTo(108, 170); ctx.lineTo(150, 96); ctx.lineTo(150, 170); ctx.fill();
    ctx.fillStyle = '#c9483a'; ctx.beginPath(); ctx.moveTo(150, 104); ctx.lineTo(150, 168); ctx.lineTo(206, 168); ctx.fill();
    ctx.fillStyle = '#3a2a22'; ctx.fillRect(70, 168, 130, 12);
    ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 3;
    for (let i = 0; i < 6; i++) { ctx.beginPath(); ctx.moveTo(30 + (i % 3) * 60, 210 + i * 16); ctx.lineTo(110 + (i % 3) * 50, 210 + i * 16); ctx.stroke(); }
  } else if (kind === 'abstract') {
    ctx.fillStyle = '#efe6d2'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#1f6b75'; ctx.fillRect(28, 36, 110, 150);
    ctx.fillStyle = '#d99a3a'; ctx.beginPath(); ctx.arc(165, 110, 56, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#b8402f'; ctx.fillRect(70, 170, 150, 40);
    ctx.fillStyle = '#22262b'; ctx.fillRect(40, 236, 176, 16);
    ctx.fillStyle = '#8a5a36'; ctx.fillRect(28, 232, 24, 60);
  } else if (kind === 'poker') {
    // brand art: new POKER lockup on deep navy with teal frame
    const bg2 = ctx.createLinearGradient(0, 0, 0, H);
    bg2.addColorStop(0, '#0d3a49'); bg2.addColorStop(1, '#04161f');
    ctx.fillStyle = bg2; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#2ecdc5'; ctx.lineWidth = 5; ctx.strokeRect(14, 14, W - 28, H - 28);
    ctx.strokeStyle = 'rgba(236,250,250,0.35)'; ctx.lineWidth = 1.5; ctx.strokeRect(24, 24, W - 48, H - 48);
    drawClubEmblem(ctx, W / 2, 128, 62, { cut: '#0a2a36' });
    drawPokerWord(ctx, W / 2 - 84, 236, 28, { alpha: 0.97 });
    drawSuit(ctx, 2, 74, 276, 26, '#e0503f'); drawSuit(ctx, 0, 128, 276, 26, '#5fe0d8'); drawSuit(ctx, 3, 182, 276, 26, '#e6eef2');
  } else if (kind === 'city') {
    g.addColorStop(0, '#2b2f5c'); g.addColorStop(0.6, '#c96a5a'); g.addColorStop(1, '#241c2c');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    const hs = [120, 170, 90, 200, 140, 180, 110];
    hs.forEach((h, i) => {
      ctx.fillStyle = i % 2 ? '#1a1a30' : '#23233f';
      ctx.fillRect(8 + i * 35, H - h, 30, h);
      ctx.fillStyle = 'rgba(255,214,120,0.85)';
      for (let r = 0; r < h / 26; r++) for (let cc = 0; cc < 3; cc++) if ((i + r * 3 + cc) % 3) ctx.fillRect(13 + i * 35 + cc * 9, H - h + 12 + r * 24, 5, 9);
    });
  } else { // flowers still life
    ctx.fillStyle = '#2e3b34'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#6a4a30'; ctx.beginPath(); ctx.ellipse(128, 250, 60, 54, 0, 0, Math.PI * 2); ctx.fill();
    const cols = ['#e2607a', '#f2c84b', '#e8e2d0', '#d65a3a', '#b27ad0'];
    for (let i = 0; i < 7; i++) {
      const a = -2.6 + i * 0.6, x = 128 + Math.cos(a) * (36 + (i % 2) * 18), y = 150 + Math.sin(a) * 44;
      ctx.strokeStyle = '#4a8a4a'; ctx.lineWidth = 5; ctx.beginPath(); ctx.moveTo(128, 220); ctx.lineTo(x, y); ctx.stroke();
      ctx.fillStyle = cols[i % cols.length]; ctx.beginPath(); ctx.arc(x, y, 18 + (i % 3) * 5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.35)'; ctx.beginPath(); ctx.arc(x - 4, y - 5, 6, 0, Math.PI * 2); ctx.fill();
    }
  }
  ctx.fillStyle = 'rgba(0,0,0,0.10)'; ctx.fillRect(0, 0, W, H);
  return c;
}

export function bookRowTexture(seed = 1, w = 512, h = 192) {
  const { c, ctx } = mkCanvas(w, h);
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#241a12'; ctx.fillRect(0, 0, w, h);
  let s = (seed * 7919 + 13) >>> 0;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const cols = ['#8e3b34', '#31556e', '#b58a3c', '#3e6a4a', '#6a4a7a', '#c96a3a', '#d8cdb8', '#2c3a52', '#7a3a4a', '#46828a'];
  let x = 4;
  while (x < w - 6) {
    const bw = 18 + rnd() * 30; const bh = h * (0.62 + rnd() * 0.36);
    const col = cols[Math.floor(rnd() * cols.length)];
    const y = h - bh;
    ctx.fillStyle = col; ctx.fillRect(x, y, bw - 3, bh);
    ctx.fillStyle = 'rgba(0,0,0,0.25)'; ctx.fillRect(x + bw - 6, y, 3, bh);
    ctx.fillStyle = 'rgba(255,255,255,0.25)'; ctx.fillRect(x + 3, y + bh * 0.16, bw - 9, 4);
    ctx.fillStyle = 'rgba(255,240,200,0.55)'; ctx.fillRect(x + 3, y + bh * 0.7, bw - 9, 3);
    if (rnd() < 0.5) { ctx.fillStyle = 'rgba(255,255,255,0.18)'; ctx.fillRect(x + 3, y + bh * 0.1, 3, bh * 0.8); }
    x += bw;
  }
  ctx.fillStyle = 'rgba(0,0,0,0.25)'; ctx.fillRect(0, 0, w, 8);
  return c;
}

export function windowTexture(kind = 'night') {
  const W = 256, H = 384; const { c, ctx } = mkCanvas(W, H);
  if (kind === 'night') {
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#0c1c34'); g.addColorStop(0.6, '#274b6e'); g.addColorStop(1, '#6a5a48');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    let s = 5; const rnd = () => { s = (s * 1103515245 + 12345) >>> 0; return s / 4294967296; };
    for (let i = 0; i < 40; i++) { ctx.fillStyle = `rgba(255,236,190,${0.4 + rnd() * 0.5})`; ctx.fillRect(rnd() * W, H * 0.5 + rnd() * H * 0.42, 3 + rnd() * 6, 4 + rnd() * 7); }
    ctx.fillStyle = '#141a28';
    for (let i = 0; i < 6; i++) { const bh = 60 + rnd() * 120; ctx.fillRect(i * 44, H - bh - 30, 40, bh + 30); }
  } else {
    ctx.fillStyle = '#cfe3ee'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#a8c4d6'; ctx.fillRect(0, H * 0.6, W, H * 0.4);
  }
  // blinds
  for (let y = 0; y < H; y += 22) {
    ctx.fillStyle = 'rgba(120,84,50,0.90)'; ctx.fillRect(0, y, W, 11);
    ctx.fillStyle = 'rgba(0,0,0,0.28)'; ctx.fillRect(0, y + 11, W, 4);
    ctx.fillStyle = 'rgba(255,230,190,0.18)'; ctx.fillRect(0, y + 1, W, 2);
  }
  return c;
}

export function fabricNoiseTexture(base, seed = 1) {
  const S = 128; const { c, ctx } = mkCanvas(S, S);
  ctx.fillStyle = base; ctx.fillRect(0, 0, S, S);
  speckle(ctx, S, S, 2500, 0.5, seed, 2);
  return c;
}

export function skyTexture() { return null; }

/** W3: gold border + soft glow overlay for a winning board card (transparent centre; sits on the card face).
 *  Drawn for the card at 84%/85% of a 1.20 x 1.18 halo plane (geometry created in world.js). */
export function cardHighlightTexture() {
  const W = 256, H = 352; const { c, ctx } = mkCanvas(W, H);
  ctx.clearRect(0, 0, W, H);
  const x = 21, y = 27, w = 214, h = 298, r = 16;      // card perimeter inside the 1.20 x 1.18 halo plane
  // warm golden wash over the card face (reads at hero distance; pip/rank contrast stays good)
  ctx.fillStyle = 'rgba(255,214,120,0.25)'; rr(ctx, x, y, w, h, r); ctx.fill();
  rr(ctx, x, y, w, h, r); ctx.strokeStyle = 'rgba(255,214,120,0.88)'; ctx.lineWidth = 4; ctx.stroke();
  // bright gold ring just outside the card edge on the felt: strong contrast on the teal cloth + soft glow
  ctx.save();
  ctx.shadowColor = 'rgba(255,196,84,0.98)'; ctx.shadowBlur = 16;
  rr(ctx, 9, 14, 238, 324, 22);
  ctx.strokeStyle = 'rgba(255,214,112,0.98)'; ctx.lineWidth = 10.5; ctx.stroke();
  ctx.stroke();
  ctx.restore();
  rr(ctx, 9, 14, 238, 324, 22); ctx.strokeStyle = '#ffd05a'; ctx.lineWidth = 6.5; ctx.stroke();
  rr(ctx, 11.5, 16.5, 233, 319, 20); ctx.strokeStyle = 'rgba(255,249,220,0.94)'; ctx.lineWidth = 2.2; ctx.stroke();
  return c;
}

/** W3: gold glow plate behind a highlighted board card (soft warm pool on the felt under the card). */
export function cardHighlightGlowTexture() {
  const W = 256, H = 352; const { c, ctx } = mkCanvas(W, H);
  ctx.clearRect(0, 0, W, H);
  const g = ctx.createRadialGradient(W / 2, H / 2, 30, W / 2, H / 2, W * 0.62);
  g.addColorStop(0, 'rgba(255,212,116,0.34)'); g.addColorStop(0.6, 'rgba(255,192,80,0.16)'); g.addColorStop(1, 'rgba(255,192,80,0)');
  ctx.fillStyle = g; rr(ctx, 4, 4, W - 8, H - 8, 36); ctx.fill();
  return c;
}
