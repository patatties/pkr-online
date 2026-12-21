// PKR world — env textures (high-detail procedural canvas textures for the 2027 poker-club rooms).
// Colour + normal canvases are generated once and cached (CPU RAM); THREE textures are created per room
// build so world.disposeRoomGroup() can release GPU handles safely.
import * as THREE from '../../../vendor/three/three.module.js';
import { mkCanvas, normalFromCanvas, rr, drawClubEmblem, drawPokerWord, drawSuit } from '../textures.js';

const canvasCache = new Map();
function cached(key, fn) {
  let c = canvasCache.get(key);
  if (!c) { c = fn(); canvasCache.set(key, c); }
  return c;
}
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }

export function envTex(key, makeCanvas, { repeat = [1, 1], aniso = 8 } = {}) {
  const c = cached(key, makeCanvas);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = aniso;
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat[0], repeat[1]);
  t.needsUpdate = true;
  return t;
}
export function envNormalTex(key, makeCanvas, { strength = 2, repeat = [1, 1], max = 512, aniso = 4 } = {}) {
  const nk = `${key}|n|${strength}|${max}`;
  const c = cached(nk, () => {
    const src = cached(key, makeCanvas);
    const s = Math.min(max, src.width);
    const { c: d, ctx } = mkCanvas(s, Math.round(s * src.height / src.width));
    ctx.drawImage(src, 0, 0, d.width, d.height);
    return normalFromCanvas(d, strength, true);
  });
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace; t.anisotropy = aniso;
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat[0], repeat[1]);
  t.needsUpdate = true;
  return t;
}

// ------------------------------------------------------------------- wool ----
function wool(ctx, S, seed, dark = 0.08, light = 0.06, step = 2) {
  const rnd = rng(seed);
  for (let y = 0; y < S; y += step) {
    for (let x = ((y / step) & 1) ? step : 0; x < S; x += step * 2) {
      const v = rnd();
      ctx.fillStyle = v < 0.5 ? `rgba(0,0,0,${(dark * (0.35 + v * 1.1)).toFixed(3)})` : `rgba(255,255,255,${(light * (0.35 + v * 1.2)).toFixed(3)})`;
      ctx.fillRect(x, y, step, step);
    }
  }
  for (let i = 0; i < 36; i++) {
    const x = rnd() * S, y = rnd() * S, r = 50 + rnd() * 150;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, rnd() < 0.45 ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.06)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g; ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
}
function speck(ctx, w, h, n, seed, light = 0.5, a = 0.08, max = 2.4) {
  const rnd = rng(seed);
  for (let i = 0; i < n; i++) {
    ctx.fillStyle = rnd() < light ? `rgba(255,255,255,${a * rnd()})` : `rgba(0,0,0,${a * rnd()})`;
    ctx.fillRect(rnd() * w, rnd() * h, 1 + rnd() * max, 1 + rnd() * max);
  }
}

// ------------------------------------------------------------------ carpet ----
// Tileable woven wool carpet per room (lounge: teal-navy art-deco fans / casino: wine + gold rosettes /
// tournament: bright royal-blue ballroom carpet with pale-blue geometric medallions & fine ivory lattice)
export function carpetCanvas(kind) {
  return cached('carpet|' + kind, () => {
    const S = 1024;
    const { c, ctx } = mkCanvas(S, S);
    const TAU = Math.PI * 2;
    if (kind === 'tournament') {
      let g = ctx.createLinearGradient(0, 0, S, S);
      g.addColorStop(0, '#245aa6'); g.addColorStop(0.5, '#1d4c92'); g.addColorStop(1, '#173f7e');
      ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
      // 2x2 large woven medallions: layered lozenges + 12-petal rosette + connecting diamonds
      const cell = S / 2;
      for (let gy = 0; gy < 2; gy++) for (let gx = 0; gx < 2; gx++) {
        const cx = gx * cell + cell / 2, cy = gy * cell + cell / 2;
        // soft outer halo square (woven tone-on-tone)
        ctx.fillStyle = 'rgba(74,132,205,0.30)';
        ctx.save(); ctx.translate(cx, cy); ctx.rotate(Math.PI / 4); ctx.fillRect(-132, -132, 264, 264); ctx.restore();
        // petal ring
        for (let k = 0; k < 12; k++) {
          const a = (k / 12) * TAU;
          const R = 104;
          ctx.save(); ctx.translate(cx + Math.cos(a) * R, cy + Math.sin(a) * R); ctx.rotate(a);
          ctx.fillStyle = k % 2 ? 'rgba(140,190,242,0.42)' : 'rgba(58,112,186,0.65)';
          ctx.beginPath(); ctx.ellipse(0, 0, 34, 13, 0, 0, TAU); ctx.fill();
          if (k % 2) { ctx.strokeStyle = 'rgba(214,232,250,0.30)'; ctx.lineWidth = 2; ctx.stroke(); }
          ctx.restore();
        }
        // inner lozenge
        ctx.strokeStyle = 'rgba(168,206,246,0.55)'; ctx.lineWidth = 5;
        ctx.beginPath(); ctx.moveTo(cx, cy - 74); ctx.lineTo(cx + 74, cy); ctx.lineTo(cx, cy + 74); ctx.lineTo(cx - 74, cy); ctx.closePath(); ctx.stroke();
        ctx.fillStyle = 'rgba(30,72,138,0.85)';
        ctx.beginPath(); ctx.moveTo(cx, cy - 56); ctx.lineTo(cx + 56, cy); ctx.lineTo(cx, cy + 56); ctx.lineTo(cx - 56, cy); ctx.closePath(); ctx.fill();
        // small club-suit trefoil at the centre (three dots + stem) in pale blue
        ctx.fillStyle = 'rgba(176,212,248,0.78)';
        for (const [dx, dy, r] of [[0, -14, 15], [-15, 6, 13], [15, 6, 13]]) { ctx.beginPath(); ctx.arc(cx + dx, cy + dy, r, 0, TAU); ctx.fill(); }
        ctx.beginPath(); ctx.moveTo(cx - 6, cy + 6); ctx.lineTo(cx + 6, cy + 6); ctx.lineTo(cx + 13, cy + 34); ctx.lineTo(cx - 13, cy + 34); ctx.closePath(); ctx.fill();
        // fine gold-ivory accent dots around the rosette
        for (let k = 0; k < 8; k++) {
          const a = (k / 8) * TAU + 0.39;
          ctx.fillStyle = 'rgba(232,226,205,0.35)';
          ctx.beginPath(); ctx.arc(cx + Math.cos(a) * 158, cy + Math.sin(a) * 158, 6, 0, TAU); ctx.fill();
        }
      }
      // lattice lines + corner diamonds (tileable)
      ctx.strokeStyle = 'rgba(150,196,244,0.16)'; ctx.lineWidth = 3;
      for (let i = 0; i <= 2; i++) {
        ctx.beginPath(); ctx.moveTo(0, i * cell); ctx.lineTo(S, i * cell); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(i * cell, 0); ctx.lineTo(i * cell, S); ctx.stroke();
      }
      for (let gy = 0; gy < 3; gy++) for (let gx = 0; gx < 3; gx++) {
        const cx = gx * cell, cy = gy * cell;
        ctx.fillStyle = 'rgba(146,192,242,0.55)';
        ctx.beginPath(); ctx.moveTo(cx, cy - 24); ctx.lineTo(cx + 24, cy); ctx.lineTo(cx, cy + 24); ctx.lineTo(cx - 24, cy); ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#1b4788';
        ctx.beginPath(); ctx.moveTo(cx, cy - 11); ctx.lineTo(cx + 11, cy); ctx.lineTo(cx, cy + 11); ctx.lineTo(cx - 11, cy); ctx.closePath(); ctx.fill();
      }
      wool(ctx, S, 517, 0.085, 0.075, 2);
      speck(ctx, S, S, 14000, 19, 0.45, 0.085, 3);
    } else if (kind === 'casino') {
      let g = ctx.createLinearGradient(0, 0, S, S);
      g.addColorStop(0, '#6a1622'); g.addColorStop(0.5, '#55101a'); g.addColorStop(1, '#460d16');
      ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
      // big medallions (2x2) with petals, scrolls and corner leaves
      const cell = S / 2;
      for (let gy = 0; gy < 2; gy++) for (let gx = 0; gx < 2; gx++) {
        const cx = gx * cell + cell / 2, cy = gy * cell + cell / 2;
        // outer ring of petal leaves
        for (let k = 0; k < 16; k++) {
          const a = (k / 16) * TAU;
          const R = k % 2 ? 122 : 100;
          ctx.save(); ctx.translate(cx + Math.cos(a) * R, cy + Math.sin(a) * R); ctx.rotate(a);
          ctx.fillStyle = k % 2 ? 'rgba(196,150,74,0.55)' : 'rgba(128,42,50,0.85)';
          ctx.beginPath(); ctx.ellipse(0, 0, k % 2 ? 36 : 28, k % 2 ? 13 : 11, 0, 0, TAU); ctx.fill();
          if (k % 2) { ctx.strokeStyle = 'rgba(232,196,128,0.35)'; ctx.lineWidth = 2; ctx.stroke(); }
          ctx.restore();
        }
        // scroll curls
        for (let k = 0; k < 8; k++) {
          const a = (k / 8) * TAU + 0.39;
          ctx.strokeStyle = 'rgba(190,140,70,0.42)'; ctx.lineWidth = 5;
          ctx.beginPath(); ctx.arc(cx + Math.cos(a) * 168, cy + Math.sin(a) * 168, 24, a, a + Math.PI * 1.35); ctx.stroke();
        }
        // centre rosette
        ctx.fillStyle = '#3d0a12'; ctx.beginPath(); ctx.arc(cx, cy, 74, 0, TAU); ctx.fill();
        ctx.strokeStyle = 'rgba(214,170,92,0.70)'; ctx.lineWidth = 6; ctx.beginPath(); ctx.arc(cx, cy, 68, 0, TAU); ctx.stroke();
        for (let k = 0; k < 8; k++) {
          const a = (k / 8) * TAU;
          ctx.fillStyle = 'rgba(204,158,82,0.62)';
          ctx.beginPath(); ctx.ellipse(cx + Math.cos(a) * 34, cy + Math.sin(a) * 34, 26, 11, a, 0, TAU); ctx.fill();
        }
        ctx.fillStyle = 'rgba(226,184,104,0.85)'; ctx.beginPath(); ctx.arc(cx, cy, 15, 0, TAU); ctx.fill();
        ctx.fillStyle = '#6d1822'; ctx.beginPath(); ctx.arc(cx, cy, 7, 0, TAU); ctx.fill();
      }
      // small diamonds at cell corners + linking lattice
      ctx.strokeStyle = 'rgba(196,150,74,0.20)'; ctx.lineWidth = 4;
      for (let i = 0; i < 2; i++) { ctx.beginPath(); ctx.moveTo(0, i * cell + cell / 2); ctx.lineTo(S, i * cell + cell / 2); ctx.stroke(); ctx.beginPath(); ctx.moveTo(i * cell + cell / 2, 0); ctx.lineTo(i * cell + cell / 2, S); ctx.stroke(); }
      for (let gy = 0; gy < 3; gy++) for (let gx = 0; gx < 3; gx++) {
        const cx = gx * cell, cy = gy * cell;
        ctx.fillStyle = 'rgba(214,170,90,0.55)';
        ctx.beginPath(); ctx.moveTo(cx, cy - 22); ctx.lineTo(cx + 22, cy); ctx.lineTo(cx, cy + 22); ctx.lineTo(cx - 22, cy); ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#5a111a'; ctx.beginPath(); ctx.moveTo(cx, cy - 11); ctx.lineTo(cx + 11, cy); ctx.lineTo(cx, cy + 11); ctx.lineTo(cx - 11, cy); ctx.closePath(); ctx.fill();
      }
      wool(ctx, S, 311, 0.10, 0.07, 2);
      speck(ctx, S, S, 16000, 13, 0.4, 0.10, 3);
    } else {
      // lounge: deep teal-navy with woven art-deco fans & gold hairlines
      let g = ctx.createLinearGradient(0, 0, S, S);
      g.addColorStop(0, '#1a3348'); g.addColorStop(0.5, '#122638'); g.addColorStop(1, '#0e2030');
      ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
      const cell = 256;
      for (let gy = 0; gy < 4; gy++) for (let gx = 0; gx < 4; gx++) {
        const cx = gx * cell + cell / 2, cy = gy * cell + cell;
        // fan / scallop stack
        for (let k = 0; k < 4; k++) {
          const r = 108 - k * 24;
          ctx.fillStyle = k % 2 ? 'rgba(52,140,166,0.20)' : 'rgba(16,42,64,0.32)';
          ctx.beginPath(); ctx.arc(cx, cy, r, Math.PI, TAU); ctx.closePath(); ctx.fill();
          ctx.strokeStyle = k === 0 ? 'rgba(201,162,74,0.38)' : 'rgba(120,190,210,0.22)'; ctx.lineWidth = k === 0 ? 3.2 : 2;
          ctx.beginPath(); ctx.arc(cx, cy, r, Math.PI, TAU); ctx.stroke();
        }
        for (let k = 0; k <= 6; k++) {
          const a = Math.PI + (k / 6) * Math.PI;
          ctx.strokeStyle = 'rgba(160,210,225,0.16)'; ctx.lineWidth = 2;
          ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * 26, cy + Math.sin(a) * 26); ctx.lineTo(cx + Math.cos(a) * 104, cy + Math.sin(a) * 104); ctx.stroke();
        }
        ctx.fillStyle = 'rgba(201,162,74,0.28)'; ctx.beginPath(); ctx.arc(cx, cy - 10, 9, 0, TAU); ctx.fill();
        // small diamond above the fan
        const dy = cy - cell + 38;
        ctx.fillStyle = 'rgba(201,162,74,0.26)';
        ctx.beginPath(); ctx.moveTo(cx, dy - 14); ctx.lineTo(cx + 14, dy); ctx.lineTo(cx, dy + 14); ctx.lineTo(cx - 14, dy); ctx.closePath(); ctx.fill();
        ctx.fillStyle = 'rgba(64,150,176,0.35)';
        ctx.beginPath(); ctx.moveTo(cx, dy - 6); ctx.lineTo(cx + 6, dy); ctx.lineTo(cx, dy + 6); ctx.lineTo(cx - 6, dy); ctx.closePath(); ctx.fill();
      }
      // subtle gold grid hairlines
      ctx.strokeStyle = 'rgba(201,162,74,0.10)'; ctx.lineWidth = 2;
      for (let i = 0; i < 4; i++) { ctx.beginPath(); ctx.moveTo(i * cell, 0); ctx.lineTo(i * cell, S); ctx.stroke(); ctx.beginPath(); ctx.moveTo(0, i * cell); ctx.lineTo(S, i * cell); ctx.stroke(); }
      wool(ctx, S, 211, 0.09, 0.055, 2);
      speck(ctx, S, S, 14000, 17, 0.35, 0.08, 3);
    }
    return c;
  });
}

// Large woven floor inlay for the tournament hall: pale-blue POKER lockup + oval rings on transparent ground.
export function floorEmblemCanvas(W = 1024, H = 720) {
  return cached(`floorEmblem|${W}|${H}`, () => {
    const { c, ctx } = mkCanvas(W, H);
    const cx = W / 2, cy = H / 2;
    ctx.clearRect(0, 0, W, H);
    // concentric woven rings (the play table hides the middle; the rings frame it on the carpet)
    const ring = (rx, ry, lw, a) => { ctx.strokeStyle = `rgba(146,196,246,${a})`; ctx.lineWidth = lw; ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2); ctx.stroke(); };
    ring(496, 346, 10, 0.62); ring(478, 330, 4, 0.42); ring(404, 272, 3, 0.30);
    // diamond ornaments around the ring
    ctx.fillStyle = 'rgba(190,220,250,0.55)';
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2; if (Math.abs(Math.cos(a)) > 0.86 && Math.sin(a) < 0) continue;
      const x = cx + Math.cos(a) * 437, y = cy + Math.sin(a) * 311, s = k % 2 ? 8 : 12;
      ctx.save(); ctx.translate(x, y); ctx.rotate(a + Math.PI / 4); ctx.fillRect(-s, -s, 2 * s, 2 * s); ctx.restore();
    }
    // top lockup: club bubble emblem + big italic POKER wordmark (reads from the hero camera, +z looking -z)
    const wordH = 92, wordW = wordH * 993 / 168, embR = 58;
    const total = embR * 2 + 26 + wordW, sx = cx - total / 2, wy = 118;
    ctx.save();
    ctx.shadowColor = 'rgba(8,24,52,0.45)'; ctx.shadowBlur = 10; ctx.shadowOffsetY = 4;
    drawClubEmblem(ctx, sx + embR, wy, embR, { alpha: 0.92, cut: '#1d4b90' });
    drawPokerWord(ctx, sx + embR * 2 + 26, wy, wordH, { alpha: 0.86, color: '#d7e8fb' });
    ctx.restore();
    // bottom caption
    ctx.save();
    ctx.font = '700 44px "Segoe UI", Arial, sans-serif'; ctx.fillStyle = 'rgba(206,228,250,0.68)';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    if ('letterSpacing' in ctx) ctx.letterSpacing = '26px';
    ctx.fillText('TOURNAMENT', cx, H - 92);
    ctx.restore();
    // woven wear over everything
    ctx.save(); ctx.globalCompositeOperation = 'source-atop';
    let s = 91; const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
    for (let i = 0; i < 5200; i++) {
      ctx.fillStyle = rnd() < 0.5 ? `rgba(10,30,70,${0.05 + rnd() * 0.06})` : `rgba(150,195,245,${0.04 + rnd() * 0.05})`;
      ctx.fillRect(rnd() * W, rnd() * H, 1 + rnd() * 3, 1 + rnd() * 2);
    }
    ctx.restore();
    return c;
  });
}

// Back-wall feature sign for the tournament hall: deep-teal panel, gold trim, white POKER lockup + caption.
export function tournamentSignCanvas(W = 1024, H = 320) {
  return cached(`tournamentSign|${W}|${H}`, () => {
    const { c, ctx } = mkCanvas(W, H);
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#11565c'); g.addColorStop(0.55, '#0d4850'); g.addColorStop(1, '#093a42');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    // subtle vertical silk sheen + damask dots
    for (let i = 0; i < 40; i++) { ctx.fillStyle = i % 2 ? 'rgba(255,255,255,0.025)' : 'rgba(0,0,0,0.04)'; ctx.fillRect(i * (W / 40), 0, W / 80, H); }
    ctx.strokeStyle = 'rgba(214,178,96,0.9)'; ctx.lineWidth = 8; ctx.strokeRect(14, 14, W - 28, H - 28);
    ctx.strokeStyle = 'rgba(214,178,96,0.45)'; ctx.lineWidth = 2; ctx.strokeRect(28, 28, W - 56, H - 56);
    const wordH = 118, wordW = wordH * 993 / 168, embR = 76;
    const total = embR * 2 + 30 + wordW, sx = (W - total) / 2, wy = H * 0.44;
    ctx.save(); ctx.shadowColor = 'rgba(0,0,0,0.45)'; ctx.shadowBlur = 14; ctx.shadowOffsetY = 5;
    drawClubEmblem(ctx, sx + embR, wy, embR, { alpha: 0.98, cut: '#0d4850' });
    drawPokerWord(ctx, sx + embR * 2 + 30, wy, wordH, { alpha: 0.97, color: '#ffffff' });
    ctx.restore();
    ctx.font = '700 38px "Segoe UI", Arial, sans-serif'; ctx.fillStyle = 'rgba(226,196,128,0.95)';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    if ('letterSpacing' in ctx) ctx.letterSpacing = '22px';
    ctx.fillText('TOURNAMENT SERIES', W / 2, H - 56);
    return c;
  });
}

// Area rugs under the tables: full non-tiled design with borders, medallion & corner motifs.
export function rugCanvas(kind) {
  return cached('rug|' + kind, () => {
    const W = 1024, H = 724;
    const { c, ctx } = mkCanvas(W, H);
    const TAU = Math.PI * 2;
    const m = 26; // outer margin in px
    const bands = (cols, w) => { let o = m; for (const col of cols) { ctx.strokeStyle = col; ctx.lineWidth = w; ctx.strokeRect(o + w / 2, o + w / 2, W - 2 * o - w, H - 2 * o - w); o += w; } return o; };
    const motifDiamond = (x, y, r, col) => { ctx.fillStyle = col; ctx.beginPath(); ctx.moveTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r, y); ctx.closePath(); ctx.fill(); };
    if (kind === 'loungeRug' || kind === 'lounge') {
      // deep teal field, cream/gold stepped deco medallion
      const g = ctx.createRadialGradient(W / 2, H / 2, 40, W / 2, H / 2, 620);
      g.addColorStop(0, '#1d4c5e'); g.addColorStop(0.55, '#143a4c'); g.addColorStop(1, '#0d2a39');
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      // field: fine stepped diamonds
      ctx.strokeStyle = 'rgba(140,205,220,0.10)'; ctx.lineWidth = 2;
      for (let y = 90; y < H - 80; y += 46) for (let x = 90; x < W - 80; x += 46) {
        ctx.beginPath(); ctx.moveTo(x, y - 13); ctx.lineTo(x + 13, y); ctx.lineTo(x, y + 13); ctx.lineTo(x - 13, y); ctx.closePath(); ctx.stroke();
      }
      // art-deco medallion (stacked stepped lozenges + sunburst)
      const cx = W / 2, cy = H / 2;
      const loz = (rx, ry, fill, stroke) => {
        ctx.beginPath(); ctx.moveTo(cx, cy - ry); ctx.lineTo(cx + rx * 0.62, cy - ry * 0.42); ctx.lineTo(cx + rx, cy); ctx.lineTo(cx + rx * 0.62, cy + ry * 0.42); ctx.lineTo(cx, cy + ry); ctx.lineTo(cx - rx * 0.62, cy + ry * 0.42); ctx.lineTo(cx - rx, cy); ctx.lineTo(cx - rx * 0.62, cy - ry * 0.42); ctx.closePath();
        if (fill) { ctx.fillStyle = fill; ctx.fill(); }
        if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 4; ctx.stroke(); }
      };
      loz(300, 250, 'rgba(201,162,74,0.30)', '#c9a24a');
      loz(268, 222, '#17475a', 'rgba(226,196,130,0.65)');
      loz(214, 178, 'rgba(53,140,160,0.42)', 'rgba(226,196,130,0.55)');
      loz(150, 124, '#0e2f3f', '#c9a24a');
      loz(86, 72, 'rgba(201,162,74,0.55)', null);
      loz(38, 32, '#123a4a', '#e6c887');
      for (let k = 0; k < 24; k++) { const a = (k / 24) * TAU; ctx.strokeStyle = 'rgba(226,196,130,0.28)'; ctx.lineWidth = 3; ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * 170, cy + Math.sin(a) * 140); ctx.lineTo(cx + Math.cos(a) * 250, cy + Math.sin(a) * 208); ctx.stroke(); }
      // corner fans
      for (const [qx, qy] of [[0, 0], [W, 0], [0, H], [W, H]]) {
        for (let k = 0; k < 5; k++) { ctx.strokeStyle = k % 2 ? 'rgba(201,162,74,0.45)' : 'rgba(90,170,190,0.35)'; ctx.lineWidth = 5; ctx.beginPath(); ctx.arc(qx, qy, 150 + k * 34, 0, TAU); ctx.stroke(); }
      }
      bands(['#0a1c27', '#c9a24a', '#e8dcc0', '#2a97a8', '#102c3c'], 11);
      // border motif: diamonds & dots
      const o = m + 5 * 11;
      for (let x = o + 40; x < W - o - 20; x += 44) { motifDiamond(x, o - 26, 8, '#d8c08a'); motifDiamond(x, H - o + 26, 8, '#d8c08a'); }
      for (let y = o + 40; y < H - o - 20; y += 44) { motifDiamond(o - 26, y, 8, '#d8c08a'); motifDiamond(W - o + 26, y, 8, '#d8c08a'); }
      wool(ctx, W, 521, 0.07, 0.05, 2);
      speck(ctx, W, H, 12000, 23, 0.4, 0.08, 3);
    } else if (kind === 'casino' || kind === 'casinoRug') {
      const g = ctx.createRadialGradient(W / 2, H / 2, 40, W / 2, H / 2, 640);
      g.addColorStop(0, '#8a1c28'); g.addColorStop(0.55, '#68131d'); g.addColorStop(1, '#4c0c14');
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      // field floral trellis
      for (let y = 110; y < H - 100; y += 72) for (let x = 110 + ((Math.round(y / 72) % 2) ? 36 : 0); x < W - 90; x += 72) {
        ctx.strokeStyle = 'rgba(206,160,84,0.20)'; ctx.lineWidth = 2.5;
        for (let k = 0; k < 4; k++) { const a = k * Math.PI / 2 + 0.35; ctx.beginPath(); ctx.ellipse(x + Math.cos(a) * 13, y + Math.sin(a) * 13, 12, 6, a, 0, TAU); ctx.stroke(); }
        ctx.fillStyle = 'rgba(206,160,84,0.35)'; ctx.beginPath(); ctx.arc(x, y, 4, 0, TAU); ctx.fill();
      }
      // central oval medallion
      const cx = W / 2, cy = H / 2;
      ctx.save(); ctx.translate(cx, cy);
      const ell = (rx, ry, fill, stroke, lw = 5) => { ctx.beginPath(); ctx.ellipse(0, 0, rx, ry, 0, 0, TAU); if (fill) { ctx.fillStyle = fill; ctx.fill(); } if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke(); } };
      ell(330, 250, 'rgba(60,10,16,0.65)', '#c99c4e', 6);
      ell(302, 224, '#5a1019', 'rgba(230,190,116,0.7)', 4);
      for (let k = 0; k < 20; k++) { const a = (k / 20) * TAU; ctx.fillStyle = k % 2 ? 'rgba(204,158,82,0.55)' : 'rgba(150,44,54,0.8)'; ctx.beginPath(); ctx.ellipse(Math.cos(a) * 238, Math.sin(a) * 172, 34, 12, a, 0, TAU); ctx.fill(); }
      ell(190, 136, 'rgba(30,6,10,0.5)', '#c99c4e', 5);
      for (let k = 0; k < 12; k++) { const a = (k / 12) * TAU; ctx.fillStyle = 'rgba(214,170,92,0.6)'; ctx.beginPath(); ctx.ellipse(Math.cos(a) * 96, Math.sin(a) * 66, 48, 15, a, 0, TAU); ctx.fill(); }
      ell(56, 40, '#68131d', '#e6c37f', 4);
      ctx.fillStyle = '#d6ae66'; ctx.beginPath(); ctx.arc(0, 0, 14, 0, TAU); ctx.fill();
      ctx.restore();
      for (const [qx, qy] of [[0, 0], [W, 0], [0, H], [W, H]]) {
        ctx.fillStyle = 'rgba(44,8,12,0.85)'; ctx.beginPath(); ctx.arc(qx, qy, 210, 0, TAU); ctx.fill();
        ctx.strokeStyle = '#c99c4e'; ctx.lineWidth = 6; ctx.beginPath(); ctx.arc(qx, qy, 204, 0, TAU); ctx.stroke();
        ctx.fillStyle = 'rgba(206,160,84,0.5)'; ctx.beginPath(); ctx.arc(qx, qy, 150, 0, TAU); ctx.fill();
        ctx.fillStyle = '#5a1019'; ctx.beginPath(); ctx.arc(qx, qy, 120, 0, TAU); ctx.fill();
      }
      bands(['#33080d', '#c99c4e', '#efe0c2', '#8a1c28', '#c99c4e', '#33080d'], 10);
      const o = m + 6 * 10;
      for (let x = o + 40; x < W - o - 20; x += 46) { motifDiamond(x, o - 26, 8, '#e2c489'); motifDiamond(x, H - o + 26, 8, '#e2c489'); }
      for (let y = o + 40; y < H - o - 20; y += 46) { motifDiamond(o - 26, y, 8, '#e2c489'); motifDiamond(W - o + 26, y, 8, '#e2c489'); }
      wool(ctx, W, 411, 0.08, 0.06, 2);
      speck(ctx, W, H, 12000, 31, 0.4, 0.09, 3);
    } else {
      // apartment: warm persian-inspired rug
      ctx.fillStyle = '#b59a72'; ctx.fillRect(0, 0, W, H);
      const g = ctx.createRadialGradient(W / 2, H / 2, 60, W / 2, H / 2, 640);
      g.addColorStop(0, 'rgba(226,205,165,0.55)'); g.addColorStop(0.6, 'rgba(160,126,86,0.25)'); g.addColorStop(1, 'rgba(74,46,28,0.35)');
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = 'rgba(110,66,42,0.34)';
      for (let y = 0; y < 13; y++) for (let x = 0; x < 19; x++) {
        const cx = 70 + x * 50 + (y % 2) * 25, cy = 78 + y * 48;
        if (cx > 60 && cx < W - 60 && cy > 64 && cy < H - 64) { ctx.beginPath(); ctx.moveTo(cx, cy - 9); ctx.lineTo(cx + 9, cy); ctx.lineTo(cx, cy + 9); ctx.lineTo(cx - 9, cy); ctx.closePath(); ctx.fill(); }
      }
      const cx = W / 2, cy = H / 2;
      ctx.fillStyle = '#8a4a34'; ctx.beginPath(); ctx.ellipse(cx, cy, 250, 200, 0, 0, TAU); ctx.fill();
      ctx.fillStyle = '#2f6468'; ctx.beginPath(); ctx.ellipse(cx, cy, 236, 186, 0, 0, TAU); ctx.fill();
      ctx.strokeStyle = '#e6d6b6'; ctx.lineWidth = 6; ctx.beginPath(); ctx.ellipse(cx, cy, 176, 138, 0, 0, TAU); ctx.stroke();
      ctx.fillStyle = '#d7b37a';
      const med = (rx, ry) => { ctx.beginPath(); ctx.moveTo(cx, cy - ry); ctx.quadraticCurveTo(cx + rx * 0.42, cy - ry * 0.3, cx + rx, cy); ctx.quadraticCurveTo(cx + rx * 0.42, cy + ry * 0.3, cx, cy + ry); ctx.quadraticCurveTo(cx - rx * 0.42, cy + ry * 0.3, cx - rx, cy); ctx.quadraticCurveTo(cx - rx * 0.42, cy - ry * 0.3, cx, cy - ry); ctx.fill(); };
      med(104, 86); ctx.fillStyle = '#8a3a2c'; med(54, 44); ctx.fillStyle = '#e9dcc0';
      for (let k = 0; k < 14; k++) { const a = (k / 14) * TAU; ctx.beginPath(); ctx.arc(cx + Math.cos(a) * 142, cy + Math.sin(a) * 112, 7, 0, TAU); ctx.fill(); }
      for (const [qx, qy] of [[0, 0], [W, 0], [0, H], [W, H]]) {
        ctx.fillStyle = '#5f4a36'; ctx.beginPath(); ctx.arc(qx, qy, 190, 0, TAU); ctx.fill();
        ctx.fillStyle = '#b98d54'; ctx.beginPath(); ctx.arc(qx, qy, 150, 0, TAU); ctx.fill();
        ctx.fillStyle = '#2f6468'; ctx.beginPath(); ctx.arc(qx, qy, 102, 0, TAU); ctx.fill();
        ctx.fillStyle = '#d9c59e'; ctx.beginPath(); ctx.arc(qx, qy, 46, 0, TAU); ctx.fill();
      }
      const o = bands(['#33251a', '#8a4a30', '#d9c59e', '#2f6468', '#b07a42'], 12);
      for (let x = o + 46; x < W - o - 20; x += 52) { motifDiamond(x, o - 30, 8, '#f0e0c0'); motifDiamond(x, H - o + 30, 8, '#f0e0c0'); }
      for (let y = o + 46; y < H - o - 20; y += 52) { motifDiamond(o - 30, y, 8, '#f0e0c0'); motifDiamond(W - o + 30, y, 8, '#f0e0c0'); }
      wool(ctx, W, 611, 0.07, 0.05, 2);
      speck(ctx, W, H, 12000, 41, 0.45, 0.09, 3);
    }
    return c;
  });
}

// -------------------------------------------------------------------- wood ----
// Neutral-toned grain map (tinted via material.color) — tileable.
export function woodGrainCanvas(seed = 5, S = 512, contrast = 1) {
  return cached(`woodgrain|${seed}|${S}|${contrast}`, () => {
    const { c, ctx } = mkCanvas(S, S);
    const rnd = rng(seed);
    ctx.fillStyle = '#d2cabd'; ctx.fillRect(0, 0, S, S);
    // long horizontal grain bands (tileable in x)
    for (let i = 0; i < 74; i++) {
      const y = rnd() * S, amp = 1 + rnd() * 5, freq = 1 + Math.floor(rnd() * 3), ph = rnd() * 6.28;
      const dark = rnd() < 0.6;
      ctx.strokeStyle = dark ? `rgba(58,36,16,${(0.06 + rnd() * 0.16) * contrast})` : `rgba(255,246,228,${(0.05 + rnd() * 0.1) * contrast})`;
      ctx.lineWidth = 0.7 + rnd() * 2.4;
      for (const oy of [0, -S, S]) {
        ctx.beginPath();
        for (let x = 0; x <= S; x += 16) {
          const yy = y + oy + Math.sin((x / S) * Math.PI * 2 * freq + ph) * amp;
          if (x === 0) ctx.moveTo(x, yy); else ctx.lineTo(x, yy);
        }
        ctx.stroke();
      }
    }
    // cathedral arches
    for (let i = 0; i < 3; i++) {
      const cx = 60 + rnd() * (S - 120), cy = 60 + rnd() * (S - 120);
      for (let k = 0; k < 7; k++) {
        ctx.strokeStyle = `rgba(52,32,14,${(0.10 + k * 0.02) * contrast})`; ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.ellipse(cx, cy, 22 + k * 15, 10 + k * 6, rnd() * 0.3, 0, Math.PI * 2); ctx.stroke();
      }
    }
    // pores
    for (let i = 0; i < 900; i++) {
      ctx.fillStyle = `rgba(40,24,10,${(0.05 + rnd() * 0.12) * contrast})`;
      ctx.fillRect(rnd() * S, rnd() * S, 1 + rnd() * 4, 1);
    }
    return c;
  });
}

// ------------------------------------------------------------------ marble ----
export function marbleCanvas(seed = 9, S = 512) {
  return cached(`marble|${seed}|${S}`, () => {
    const { c, ctx } = mkCanvas(S, S);
    const rnd = rng(seed);
    ctx.fillStyle = '#d9d8d6'; ctx.fillRect(0, 0, S, S);
    // soft cloudy base
    for (let i = 0; i < 26; i++) {
      const x = rnd() * S, y = rnd() * S, r = 50 + rnd() * 130;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, rnd() < 0.5 ? 'rgba(255,255,255,0.22)' : 'rgba(70,70,78,0.16)'); g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g; ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
    // vein networks
    for (let i = 0; i < 14; i++) {
      let x = rnd() * S, y = rnd() * S, a = rnd() * 6.28;
      ctx.strokeStyle = `rgba(40,40,46,${0.25 + rnd() * 0.4})`; ctx.lineWidth = 0.8 + rnd() * 1.8;
      ctx.beginPath(); ctx.moveTo(x, y);
      for (let k = 0; k < 26; k++) { a += (rnd() - 0.5) * 0.9; x += Math.cos(a) * 14; y += Math.sin(a) * 14; ctx.lineTo(x, y); }
      ctx.stroke();
      // secondary thin vein
      ctx.strokeStyle = 'rgba(90,90,100,0.22)'; ctx.lineWidth = 0.6; ctx.beginPath(); ctx.moveTo(x + 6, y - 4);
      for (let k = 0; k < 10; k++) { x += Math.cos(a + 0.6) * 12; y += Math.sin(a + 0.6) * 12; ctx.lineTo(x, y); } ctx.stroke();
    }
    speck(ctx, S, S, 2600, seed + 3, 0.4, 0.1, 2);
    return c;
  });
}

// ----------------------------------------------------------------- plaster ----
export function plasterCanvas(S = 512) {
  return cached('plaster', () => {
    const { c, ctx } = mkCanvas(S, S);
    ctx.fillStyle = '#dcd8d0'; ctx.fillRect(0, 0, S, S);
    const rnd = rng(77);
    for (let i = 0; i < 40; i++) {
      const x = rnd() * S, y = rnd() * S, r = 40 + rnd() * 110;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, rnd() < 0.5 ? 'rgba(255,252,244,0.10)' : 'rgba(60,52,40,0.07)'); g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g; ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
    speck(ctx, S, S, 9000, 51, 0.5, 0.07, 2);
    return c;
  });
}

// ------------------------------------------------------------------ damask ----
export function damaskCanvas(kind = 'lounge', S = 512) {
  return cached('damask|' + kind, () => {
    const { c, ctx } = mkCanvas(S, S);
    const rnd = rng(91);
    ctx.fillStyle = '#c9c9c9'; ctx.fillRect(0, 0, S, S);
    // fine vertical silk stripes
    for (let i = 0; i < 32; i++) { ctx.fillStyle = i % 2 ? 'rgba(255,255,255,0.05)' : 'rgba(0,0,0,0.05)'; ctx.fillRect(i * 16, 0, 8, S); }
    const gold = kind === 'casino';
    const hi = kind === 'tournament' ? 'rgba(255,250,236,0.36)' : gold ? 'rgba(255,226,170,0.30)' : 'rgba(190,236,250,0.26)';
    const lo = kind === 'tournament' ? 'rgba(122,100,66,0.20)' : gold ? 'rgba(52,8,14,0.30)' : 'rgba(8,24,40,0.30)';
    // ogee lattice of mirrored leaves
    const cell = S / 2;
    for (let gy = 0; gy < 2; gy++) for (let gx = 0; gx < 2; gx++) {
      const cx = gx * cell + cell / 2, cy = gy * cell + cell / 2;
      const drawMotif = (col, off, sc) => {
        ctx.save(); ctx.translate(cx, cy + off); ctx.scale(sc, sc);
        ctx.fillStyle = col;
        // central finial
        ctx.beginPath(); ctx.moveTo(0, -66); ctx.quadraticCurveTo(18, -40, 0, 18); ctx.quadraticCurveTo(-18, -40, 0, -66); ctx.fill();
        // side leaves (mirrored)
        for (const sx of [-1, 1]) {
          ctx.beginPath(); ctx.moveTo(0, 10); ctx.quadraticCurveTo(46 * sx, -16, 66 * sx, -48); ctx.quadraticCurveTo(30 * sx, -30, 12 * sx, 26); ctx.quadraticCurveTo(24 * sx, 36, 0, 58); ctx.fill();
          ctx.beginPath(); ctx.ellipse(46 * sx, 22, 10, 24, sx * 0.7, 0, Math.PI * 2); ctx.fill();
          ctx.beginPath(); ctx.arc(70 * sx, 2, 8, 0, Math.PI * 2); ctx.fill();
        }
        ctx.restore();
      };
      drawMotif(lo, 2, 1); drawMotif(hi, -2, 0.96);
    }
    // small dots
    ctx.fillStyle = hi;
    for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) { ctx.beginPath(); ctx.arc(x * cell, y * cell, 5, 0, Math.PI * 2); ctx.fill(); }
    speck(ctx, S, S, 5000, 93, 0.5, 0.06, 2);
    return c;
  });
}

// -------------------------------------------------------------------- arts ----
export function artCanvas(kind, W = 384, H = 480) {
  return cached(`art|${kind}|${W}|${H}`, () => {
    const { c, ctx } = mkCanvas(W, H);
    const TAU = Math.PI * 2;
    const rnd = rng(kind.length * 53 + 7);
    const vg = () => { const g = ctx.createRadialGradient(W / 2, H / 2, H * 0.2, W / 2, H / 2, H * 0.78); g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,0.34)'); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H); };
    if (kind === 'poker') {
      const bg = ctx.createLinearGradient(0, 0, 0, H); bg.addColorStop(0, '#0d3a49'); bg.addColorStop(1, '#04161f');
      ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
      ctx.strokeStyle = '#2ecdc5'; ctx.lineWidth = 6; ctx.strokeRect(14, 14, W - 28, H - 28);
      ctx.strokeStyle = 'rgba(236,250,250,0.35)'; ctx.lineWidth = 2; ctx.strokeRect(26, 26, W - 52, H - 52);
      drawClubEmblem(ctx, W / 2, H * 0.36, 76, { cut: '#0a2a36' });
      drawPokerWord(ctx, W / 2 - 112, H * 0.68, 38, { alpha: 0.97 });
      drawSuit(ctx, 2, W * 0.26, H * 0.85, 30, '#e0503f'); drawSuit(ctx, 0, W * 0.5, H * 0.85, 30, '#5fe0d8'); drawSuit(ctx, 3, W * 0.74, H * 0.85, 30, '#e6eef2');
    } else if (kind === 'deco') {
      const bg = ctx.createLinearGradient(0, 0, 0, H); bg.addColorStop(0, '#0c2433'); bg.addColorStop(1, '#071521');
      ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
      // sunburst fans
      const cx = W / 2, cy = H * 0.7;
      for (let k = 0; k < 9; k++) {
        ctx.fillStyle = k % 2 ? '#c9a24a' : '#1f6b7a';
        ctx.beginPath(); ctx.moveTo(cx, cy); ctx.arc(cx, cy, H * 0.52, Math.PI + (k / 9) * Math.PI, Math.PI + ((k + 1) / 9) * Math.PI); ctx.closePath(); ctx.fill();
      }
      for (let k = 0; k < 3; k++) { ctx.strokeStyle = 'rgba(240,214,150,0.85)'; ctx.lineWidth = 4; ctx.beginPath(); ctx.arc(cx, cy, 80 + k * 54, Math.PI, TAU); ctx.stroke(); }
      ctx.fillStyle = '#071521'; ctx.fillRect(0, cy, W, H - cy);
      for (let k = 0; k < 5; k++) { ctx.fillStyle = k % 2 ? '#c9a24a' : '#e9dfc8'; ctx.fillRect(W / 2 - 108 + k * 20, cy + 12 + k * 16, 216 - k * 40, 8); }
    } else if (kind === 'sunset') {
      const g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, '#2a2356'); g.addColorStop(0.42, '#b8506a'); g.addColorStop(0.62, '#ec8a4a'); g.addColorStop(0.78, '#f6c46a'); g.addColorStop(0.8, '#2b3550'); g.addColorStop(1, '#131c30');
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#ffe7a0'; ctx.beginPath(); ctx.arc(W * 0.6, H * 0.64, 42, 0, TAU); ctx.fill();
      for (let i = 0; i < 5; i++) { ctx.fillStyle = 'rgba(255,214,160,0.22)'; ctx.beginPath(); ctx.ellipse(W * (0.2 + i * 0.15), H * (0.2 + (i % 2) * 0.1), 70, 16, 0, 0, TAU); ctx.fill(); }
      ctx.fillStyle = '#1a2138'; ctx.beginPath(); ctx.moveTo(0, H * 0.8); ctx.lineTo(0, H * 0.66); ctx.lineTo(70, H * 0.56); ctx.lineTo(130, H * 0.68); ctx.lineTo(190, H * 0.6); ctx.lineTo(W, H * 0.72); ctx.lineTo(W, H * 0.8); ctx.closePath(); ctx.fill();
      ctx.fillStyle = 'rgba(255,224,150,0.45)'; for (let i = 0; i < 9; i++) ctx.fillRect(W * 0.6 - 60 + i * 6, H * 0.82 + i * 9, 120 - i * 12, 4);
      // tiny sail boat
      ctx.fillStyle = '#131c30'; ctx.beginPath(); ctx.moveTo(W * 0.28, H * 0.79); ctx.lineTo(W * 0.42, H * 0.79); ctx.lineTo(W * 0.4, H * 0.82); ctx.lineTo(W * 0.3, H * 0.82); ctx.fill();
      ctx.fillStyle = '#f6e9cc'; ctx.beginPath(); ctx.moveTo(W * 0.355, H * 0.79); ctx.lineTo(W * 0.355, H * 0.62); ctx.lineTo(W * 0.41, H * 0.77); ctx.fill();
    } else if (kind === 'sea') {
      const g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, '#8fbcdc'); g.addColorStop(0.46, '#e9f0ee'); g.addColorStop(0.5, '#2c7a9e'); g.addColorStop(1, '#0f3a55');
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      for (let i = 0; i < 8; i++) { ctx.fillStyle = 'rgba(255,255,255,0.22)'; ctx.beginPath(); ctx.ellipse(40 + i * 46, 60 + (i % 3) * 34, 46, 15, 0, 0, TAU); ctx.fill(); }
      ctx.fillStyle = '#f4efe2'; ctx.beginPath(); ctx.moveTo(W * 0.36, H * 0.5); ctx.lineTo(W * 0.36, H * 0.22); ctx.lineTo(W * 0.5, H * 0.47); ctx.fill();
      ctx.fillStyle = '#b8402f'; ctx.beginPath(); ctx.moveTo(W * 0.5, H * 0.47); ctx.lineTo(W * 0.5, H * 0.26); ctx.lineTo(W * 0.64, H * 0.47); ctx.fill();
      ctx.fillStyle = '#2c2018'; ctx.beginPath(); ctx.moveTo(W * 0.24, H * 0.5); ctx.lineTo(W * 0.7, H * 0.5); ctx.lineTo(W * 0.64, H * 0.56); ctx.lineTo(W * 0.3, H * 0.56); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 3;
      for (let i = 0; i < 9; i++) { ctx.beginPath(); ctx.moveTo(30 + (i % 3) * 60, H * 0.62 + i * 14); ctx.lineTo(150 + (i % 4) * 46, H * 0.62 + i * 14); ctx.stroke(); }
    } else if (kind === 'city') {
      const g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, '#1c2450'); g.addColorStop(0.55, '#8a4e72'); g.addColorStop(0.8, '#e6926a'); g.addColorStop(1, '#1e1a30');
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      const hs = [0.42, 0.6, 0.34, 0.72, 0.5, 0.66, 0.38, 0.56];
      for (let i = 0; i < hs.length; i++) {
        const bh = H * hs[i], bw = W / hs.length - 4, bx = 4 + i * (W / hs.length);
        ctx.fillStyle = i % 2 ? '#16162c' : '#1d1c38'; ctx.fillRect(bx, H - bh, bw, bh);
        ctx.fillStyle = 'rgba(255,214,120,0.85)';
        for (let r = 0; r < bh / 30; r++) for (let cc = 0; cc < 3; cc++) if ((i + r * 3 + cc) % 3) ctx.fillRect(bx + 8 + cc * (bw / 3.4), H - bh + 14 + r * 28, 7, 11);
      }
      ctx.fillStyle = 'rgba(255,230,180,0.5)'; ctx.beginPath(); ctx.arc(W * 0.76, H * 0.3, 28, 0, TAU); ctx.fill();
    } else if (kind === 'abstract') {
      ctx.fillStyle = '#ece3cf'; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#1f6b75'; ctx.fillRect(30, 42, 160, 210);
      ctx.fillStyle = '#d99a3a'; ctx.beginPath(); ctx.arc(244, 150, 78, 0, TAU); ctx.fill();
      ctx.fillStyle = '#b8402f'; ctx.fillRect(96, 250, 210, 56);
      ctx.fillStyle = '#22262b'; ctx.fillRect(54, 340, 250, 22);
      ctx.strokeStyle = '#22262b'; ctx.lineWidth = 6; ctx.beginPath(); ctx.moveTo(54, 210); ctx.quadraticCurveTo(180, 150, 320, 240); ctx.stroke();
      ctx.fillStyle = '#8a5a36'; ctx.fillRect(30, 336, 30, 86);
      ctx.fillStyle = 'rgba(255,255,255,0.25)'; ctx.beginPath(); ctx.arc(70, 90, 26, 0, TAU); ctx.fill();
    } else if (kind === 'flowers') {
      ctx.fillStyle = '#28352e'; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#3a4a3e'; ctx.fillRect(0, H * 0.66, W, H * 0.34);
      ctx.fillStyle = '#6a4a30'; ctx.beginPath(); ctx.moveTo(W * 0.36, H * 0.74); ctx.quadraticCurveTo(W * 0.28, H * 0.6, W * 0.33, H * 0.5); ctx.lineTo(W * 0.67, H * 0.5); ctx.quadraticCurveTo(W * 0.72, H * 0.6, W * 0.64, H * 0.74); ctx.closePath(); ctx.fill();
      ctx.fillStyle = 'rgba(255,230,190,0.25)'; ctx.fillRect(W * 0.36, H * 0.53, 16, 90);
      const cols = ['#e2607a', '#f2c84b', '#efe8d8', '#d65a3a', '#b27ad0', '#e88a9a'];
      for (let i = 0; i < 9; i++) {
        const a = -2.7 + i * 0.42, x = W * 0.5 + Math.cos(a) * (50 + (i % 2) * 30), y = H * 0.36 + Math.sin(a) * 62;
        ctx.strokeStyle = '#4a8a4a'; ctx.lineWidth = 6; ctx.beginPath(); ctx.moveTo(W * 0.5, H * 0.52); ctx.lineTo(x, y); ctx.stroke();
        ctx.fillStyle = cols[i % cols.length]; ctx.beginPath(); ctx.arc(x, y, 20 + (i % 3) * 6, 0, TAU); ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.4)'; ctx.beginPath(); ctx.arc(x - 5, y - 6, 7, 0, TAU); ctx.fill();
      }
    } else if (kind === 'cards') {
      const g = ctx.createRadialGradient(W / 2, H * 0.55, 20, W / 2, H * 0.55, H * 0.6);
      g.addColorStop(0, '#1e6b55'); g.addColorStop(1, '#0c2c24');
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.beginPath(); ctx.ellipse(W / 2, H * 0.78, 130, 26, 0, 0, TAU); ctx.fill();
      // three cards fanned
      const cards = [[-52, 0.16, '#d4242c'], [0, 0, '#161616'], [52, -0.16, '#d4242c']];
      for (const [dx, rot, col] of cards) {
        ctx.save(); ctx.translate(W / 2 + dx, H * 0.52); ctx.rotate(rot);
        ctx.fillStyle = '#faf7ee'; rr(ctx, -46, -70, 92, 140, 10); ctx.fill();
        ctx.strokeStyle = 'rgba(40,40,46,0.5)'; ctx.lineWidth = 3; ctx.stroke();
        drawSuit(ctx, 2, 0, 4, 52, col);
        ctx.restore();
      }
      // chips
      ctx.fillStyle = '#2f8d5b'; ctx.beginPath(); ctx.ellipse(W * 0.22, H * 0.8, 46, 16, 0, 0, TAU); ctx.fill();
      ctx.fillStyle = '#c9302c'; ctx.beginPath(); ctx.ellipse(W * 0.22, H * 0.77, 46, 16, 0, 0, TAU); ctx.fill();
      ctx.fillStyle = '#f1eee4'; ctx.beginPath(); ctx.ellipse(W * 0.22, H * 0.77, 32, 10, 0, 0, TAU); ctx.fill();
      ctx.fillStyle = '#26282d'; ctx.beginPath(); ctx.ellipse(W * 0.78, H * 0.82, 44, 15, 0, 0, TAU); ctx.fill();
      ctx.fillStyle = '#d8a536'; ctx.beginPath(); ctx.ellipse(W * 0.78, H * 0.79, 44, 15, 0, 0, TAU); ctx.fill();
      ctx.fillStyle = 'rgba(30,30,35,0.7)'; ctx.font = '800 20px Arial'; ctx.textAlign = 'center'; ctx.fillText('100', W * 0.78, H * 0.8 + 5);
    } else {
      // fallback still-life gradient
      const g = ctx.createLinearGradient(0, 0, W, H); g.addColorStop(0, '#334'); g.addColorStop(1, '#112'); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    }
    // canvas weave + vignette
    for (let y = 0; y < H; y += 3) { ctx.fillStyle = `rgba(0,0,0,${0.03 + rnd() * 0.02})`; ctx.fillRect(0, y, W, 1); }
    for (let x = 0; x < W; x += 3) { ctx.fillStyle = `rgba(255,255,255,${0.015 + rnd() * 0.015})`; ctx.fillRect(x, 0, 1, H); }
    speck(ctx, W, H, 4200, 61, 0.5, 0.06, 2);
    vg();
    return c;
  });
}

// window at night: city skyline with warm lights, moon glow, mullion-free glass art
export function windowCanvas(kind = 'night', W = 384, H = 512) {
  return cached(`window|${kind}`, () => {
    const { c, ctx } = mkCanvas(W, H);
    const rnd = rng(29);
    if (kind === 'night') {
      const g = ctx.createLinearGradient(0, 0, 0, H);
      g.addColorStop(0, '#07152b'); g.addColorStop(0.5, '#1c3d63'); g.addColorStop(0.8, '#7a5a4a'); g.addColorStop(1, '#2a1e1c');
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      // moon
      const mg = ctx.createRadialGradient(W * 0.72, H * 0.2, 4, W * 0.72, H * 0.2, 80);
      mg.addColorStop(0, 'rgba(255,244,214,0.95)'); mg.addColorStop(0.25, 'rgba(230,226,200,0.5)'); mg.addColorStop(1, 'rgba(255,240,200,0)');
      ctx.fillStyle = mg; ctx.fillRect(0, 0, W, H * 0.5);
      ctx.fillStyle = '#f4eccf'; ctx.beginPath(); ctx.arc(W * 0.72, H * 0.2, 20, 0, Math.PI * 2); ctx.fill();
      // far skyline + near skyline
      for (const layer of [0, 1]) {
        for (let i = 0; i < 14; i++) {
          const bw = 20 + rnd() * 34, bh = (layer ? 110 : 170) + rnd() * 130, bx = i * (W / 13) - 10 + rnd() * 12;
          ctx.fillStyle = layer ? '#0d1322' : '#1a2438'; ctx.fillRect(bx, H - bh, bw, bh + 4);
          if (layer && rnd() < 0.3) { ctx.fillStyle = '#0d1322'; ctx.fillRect(bx + bw * 0.4, H - bh - 26, 3, 26); }
          const cols = Math.max(1, Math.floor(bw / 9)), rows = Math.max(1, Math.floor(bh / 12));
          for (let r = 0; r < rows; r++) for (let cc = 0; cc < cols; cc++) {
            if (rnd() < (layer ? 0.42 : 0.28)) { ctx.fillStyle = `rgba(255,${200 + Math.floor(rnd() * 40)},${110 + Math.floor(rnd() * 60)},${0.5 + rnd() * 0.45})`; ctx.fillRect(bx + 4 + cc * 9, H - bh + 8 + r * 12, 4, 6); }
          }
        }
      }
      // street glow
      const sg = ctx.createLinearGradient(0, H * 0.86, 0, H); sg.addColorStop(0, 'rgba(255,170,90,0)'); sg.addColorStop(1, 'rgba(255,150,70,0.35)');
      ctx.fillStyle = sg; ctx.fillRect(0, H * 0.86, W, H * 0.14);
    } else {
      const g = ctx.createLinearGradient(0, 0, 0, H); g.addColorStop(0, '#bcd9ee'); g.addColorStop(0.6, '#e6eef0'); g.addColorStop(1, '#a8c0c8');
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = 'rgba(120,150,120,0.5)'; ctx.fillRect(0, H * 0.7, W, H * 0.3);
      for (let i = 0; i < 12; i++) { ctx.fillStyle = 'rgba(50,80,55,0.6)'; ctx.beginPath(); ctx.arc(rnd() * W, H * 0.7 + rnd() * 30, 30 + rnd() * 40, 0, Math.PI * 2); ctx.fill(); }
    }
    return c;
  });
}

// wall-mirror glass canvas: cool dim reflection gradient, soft diagonal sheen bands, warm room glows, edge falloff
export function mirrorCanvas(W = 256, H = 384) {
  return cached(`mirror|${W}|${H}`, () => {
    const { c, ctx } = mkCanvas(W, H);
    const g = ctx.createLinearGradient(0, 0, W, H);
    g.addColorStop(0, '#9fb9c6'); g.addColorStop(0.35, '#d6e6ec'); g.addColorStop(0.52, '#7e99a8');
    g.addColorStop(0.78, '#a9c3cf'); g.addColorStop(1, '#5f7a89');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    for (const [x, y, r, col] of [[0.28, 0.78, 0.55, 'rgba(255,196,120,0.24)'], [0.72, 0.62, 0.5, 'rgba(255,220,170,0.15)'], [0.5, 0.16, 0.55, 'rgba(38,56,76,0.4)']]) {
      const rg = ctx.createRadialGradient(W * x, H * y, 2, W * x, H * y, W * r);
      rg.addColorStop(0, col); rg.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = rg; ctx.fillRect(0, 0, W, H);
    }
    ctx.save(); ctx.translate(W / 2, H / 2); ctx.rotate(-0.5);
    for (const [xx, ww, a] of [[-46, 24, 0.22], [6, 10, 0.15], [64, 36, 0.1]]) {
      const lg = ctx.createLinearGradient(xx - ww, 0, xx + ww, 0);
      lg.addColorStop(0, 'rgba(255,255,255,0)'); lg.addColorStop(0.5, `rgba(255,255,255,${a})`); lg.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = lg; ctx.fillRect(xx - ww, -H, ww * 2, H * 2);
    }
    ctx.restore();
    const vg = ctx.createLinearGradient(0, 0, 0, H);
    vg.addColorStop(0, 'rgba(10,18,24,0.42)'); vg.addColorStop(0.12, 'rgba(0,0,0,0)');
    vg.addColorStop(0.88, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(10,18,24,0.34)');
    ctx.fillStyle = vg; ctx.fillRect(0, 0, W, H);
    return c;
  });
}

// soft radial glow disc used behind wall sconces (alpha falls off to zero, no hard circle edge)
export function haloCanvas(S = 128) {
  return cached('halo-soft', () => {
    const { c, ctx } = mkCanvas(S, S);
    const g = ctx.createRadialGradient(S / 2, S / 2, 2, S / 2, S / 2, S / 2);
    g.addColorStop(0, 'rgba(255,255,255,0.85)'); g.addColorStop(0.35, 'rgba(255,255,255,0.38)');
    g.addColorStop(0.7, 'rgba(255,255,255,0.10)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
    return c;
  });
}

// extra wood floor with a bit more contrast for the apartment (uses the classic plank texture but richer)
export function herringFilter(px) { return px; }
