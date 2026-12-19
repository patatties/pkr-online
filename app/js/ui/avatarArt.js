// PKR — avatar art: loads world/avatarData.js when present, with a contract-identical
// fallback (used for thumbnails and while the 3D world is not yet available).
import { store, log } from '../store.js';

export const FALLBACK_PALETTE = {
  skin: ['#f8dcc8', '#efc5a6', '#d9a37d', '#b97c53', '#8b5635', '#5f3a24'],
  hair: ['#181310', '#3a2a1c', '#6b4423', '#a86a2e', '#d9b56a', '#c9c9c9'],
  eye: ['#3b2a1a', '#3d6b8f', '#4c8a4e', '#6f6f6f'],
  clothes: ['#e9edf0', '#1f2a33', '#2f6fb0', '#3a8f5a', '#b23b3b', '#7a4fb0', '#d98f2e', '#26a6b5', '#e26fa8', '#5b6b7a', '#8a6a3a', '#111417'],
  pants: ['#2a3340', '#1b1f26', '#3d5a80', '#6b5a44', '#4a4f55', '#20242a', '#7a2f2f', '#4f6b52'],
  shoes: ['#2a2622', '#f0f0f0', '#6a3f24', '#1c1f24', '#8a2f2f', '#3a5a7a'],
};

const opt = (field, prefix, value, name, price = 0) => ({ value, id: `${prefix}.${value}`, name, price });

export const FALLBACK_CATEGORIES = [
  { id: 'skin', label: 'Skin Tone', type: 'swatch', field: 'skin', palette: 'skin' },
  { id: 'face', label: 'Face', type: 'options', field: 'face', items: [opt('face', 'face', 0, 'Oval'), opt('face', 'face', 1, 'Square'), opt('face', 'face', 2, 'Round'), opt('face', 'face', 3, 'Angular')] },
  { id: 'hairStyle', label: 'Hair', type: 'options', field: 'hairStyle', items: [opt('hairStyle', 'hair', 0, 'Bald'), opt('hairStyle', 'hair', 1, 'Short'), opt('hairStyle', 'hair', 2, 'Side Part'), opt('hairStyle', 'hair', 3, 'Spiky'), opt('hairStyle', 'hair', 4, 'Long'), opt('hairStyle', 'hair', 5, 'Top Bun', 15), opt('hairStyle', 'hair', 6, 'Curly', 20), opt('hairStyle', 'hair', 7, 'Mohawk', 30)] },
  { id: 'hairColor', label: 'Hair Colour', type: 'swatch', field: 'hairColor', palette: 'hair' },
  { id: 'facialHair', label: 'Facial Hair', type: 'options', field: 'facialHair', items: [opt('facialHair', 'facialHair', 0, 'Clean Shaven'), opt('facialHair', 'facialHair', 1, 'Stubble'), opt('facialHair', 'facialHair', 2, 'Moustache', 10), opt('facialHair', 'facialHair', 3, 'Goatee', 15), opt('facialHair', 'facialHair', 4, 'Full Beard', 20)] },
  { id: 'eyeColor', label: 'Eye Colour', type: 'swatch', field: 'eyeColor', palette: 'eye' },
  { id: 'glasses', label: 'Glasses', type: 'options', field: 'glasses', items: [opt('glasses', 'glasses', 0, 'None'), opt('glasses', 'glasses', 1, 'Spectacles', 20), opt('glasses', 'glasses', 2, 'Sunglasses', 35)] },
  { id: 'hat', label: 'Headwear', type: 'options', field: 'hat', items: [opt('hat', 'hat', 0, 'None'), opt('hat', 'hat', 1, 'Baseball Cap', 25), opt('hat', 'hat', 2, 'Beanie', 20), opt('hat', 'hat', 3, 'Cowboy Hat', 45), opt('hat', 'hat', 4, 'Top Hat', 60)] },
  { id: 'shirtStyle', label: 'Tops', type: 'options', field: 'shirt.style', items: [opt('shirt.style', 'shirt.style', 0, 'T-Shirt'), opt('shirt.style', 'shirt.style', 1, 'Polo Shirt', 35), opt('shirt.style', 'shirt.style', 2, 'Long Sleeve', 35), opt('shirt.style', 'shirt.style', 3, 'Hoodie', 50), opt('shirt.style', 'shirt.style', 4, 'Jacket', 65), opt('shirt.style', 'shirt.style', 5, 'Vest', 45)] },
  { id: 'shirtColor', label: 'Top Colour', type: 'swatch', field: 'shirt.color', palette: 'clothes' },
  { id: 'pantsStyle', label: 'Bottoms', type: 'options', field: 'pants.style', items: [opt('pants.style', 'pants.style', 0, 'Jeans'), opt('pants.style', 'pants.style', 1, 'Chinos', 25), opt('pants.style', 'pants.style', 2, 'Shorts', 20), opt('pants.style', 'pants.style', 3, 'Slacks', 30)] },
  { id: 'pantsColor', label: 'Bottom Colour', type: 'swatch', field: 'pants.color', palette: 'pants' },
  { id: 'shoesStyle', label: 'Footwear', type: 'options', field: 'shoes.style', items: [opt('shoes.style', 'shoes.style', 0, 'Sneakers'), opt('shoes.style', 'shoes.style', 1, 'Boots', 30), opt('shoes.style', 'shoes.style', 2, 'Dress Shoes', 40)] },
  { id: 'shoesColor', label: 'Shoe Colour', type: 'swatch', field: 'shoes.color', palette: 'shoes' },
  { id: 'accessory', label: 'Accessories', type: 'options', field: 'accessory', items: [opt('accessory', 'accessory', 0, 'None'), opt('accessory', 'accessory', 1, 'Gold Chain', 40), opt('accessory', 'accessory', 2, 'Wrist Watch', 35)] },
];

let loaded = null; // { palette, categories, fromWorld }

export async function loadAvatarData() {
  if (loaded) return loaded;
  let palette = FALLBACK_PALETTE;
  let categories = FALLBACK_CATEGORIES;
  let fromWorld = false;
  try {
    const m = await import('../world/avatarData.js');
    if (m && m.AVATAR_PALETTE && m.AVATAR_CATEGORIES) {
      palette = m.AVATAR_PALETTE;
      categories = m.AVATAR_CATEGORIES;
      fromWorld = true;
    }
  } catch (e) {
    log('avatarData fallback: ' + (e && e.message));
  }
  loaded = { palette, categories, fromWorld };
  return loaded;
}

export function avatarDataSync() {
  return loaded || { palette: FALLBACK_PALETTE, categories: FALLBACK_CATEGORIES, fromWorld: false };
}

export function paletteOf(name) {
  const d = avatarDataSync();
  return (d.palette && d.palette[name]) || FALLBACK_PALETTE[name] || ['#888888'];
}

export function getPath(obj, path) {
  return String(path).split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}
export function setPath(obj, path, value) {
  const parts = String(path).split('.');
  let o = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    if (typeof o[parts[i]] !== 'object' || o[parts[i]] == null) o[parts[i]] = {};
    o = o[parts[i]];
  }
  o[parts[parts.length - 1]] = value;
}

// ── Stylised SVG avatar (fallback preview + thumbnails) ──────────────────────
function shade(hex, f) {
  // f < 1 darkens, f > 1 lightens
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '#888888'));
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  if (f <= 1) { r = Math.round(r * f); g = Math.round(g * f); b = Math.round(b * f); }
  else { const k = f - 1; r = Math.round(r + (255 - r) * k); g = Math.round(g + (255 - g) * k); b = Math.round(b + (255 - b) * k); }
  return '#' + [r, g, b].map((x) => Math.max(0, Math.min(255, x)).toString(16).padStart(2, '0')).join('');
}

/**
 * Full standing avatar as inline SVG. cfg = avatar config.
 * opts: { pal, simple } — pal defaults to the loaded palette.
 */
export function avatarSVG(cfg, opts = {}) {
  const pal = opts.pal || avatarDataSync().palette || FALLBACK_PALETTE;
  const c = cfg || {};
  const skin = (pal.skin && pal.skin[c.skin]) || pal.skin[1];
  const hair = (pal.hair && pal.hair[c.hairColor]) || pal.hair[2];
  const eye = (pal.eye && pal.eye[c.eyeColor]) || pal.eye[1];
  const shirt = (pal.clothes && pal.clothes[c.shirt ? c.shirt.color : 2]) || pal.clothes[2];
  const pants = (pal.pants && pal.pants[c.pants ? c.pants.color : 1]) || pal.pants[1];
  const shoes = (pal.shoes && pal.shoes[c.shoes ? c.shoes.color : 0]) || pal.shoes[0];
  const skinD = shade(skin, 0.86);
  const female = c.gender === 'f';
  const shirtStyle = (c.shirt && c.shirt.style) || 0;
  const pantsStyle = (c.pants && c.pants.style) || 0;
  const shoesStyle = (c.shoes && c.shoes.style) || 0;
  const hairStyle = c.hairStyle || 0;
  const beard = c.facialHair || 0;
  const glasses = c.glasses || 0;
  const hat = c.hat || 0;
  const access = c.accessory || 0;
  const face = c.face || 0;

  // head shape
  const hrx = face === 1 ? 28 : face === 2 ? 29.5 : face === 3 ? 24.5 : (female ? 25 : 26);
  const hry = face === 1 ? 29 : face === 2 ? 27 : face === 3 ? 32 : 30;
  // long sleeves for styles 2 (long sleeve), 3 (hoodie), 4 (jacket); vest 5 sleeveless
  const longSleeve = shirtStyle === 2 || shirtStyle === 3 || shirtStyle === 4;
  const sleeveless = shirtStyle === 5;
  const sleeveColor = shirtStyle === 4 ? shade(shirt, 0.82) : shirt;
  const arm = (side) => {
    const a = longSleeve
      ? `<path d="M74 136 C64 152 60 172 58 194 L72 196 C74 178 78 158 86 142 Z" fill="${sleeveColor}"/><path d="M58 194 L72 196 L72 212 L60 212 Z" fill="${skin}"/><circle cx="66" cy="219" r="9" fill="${skin}"/>`
      : sleeveless
        ? `<path d="M76 140 C68 156 64 172 62 190 L74 192 C76 176 80 160 86 146 Z" fill="${skin}"/><circle cx="66" cy="216" r="9" fill="${skin}"/>`
        : `<path d="M72 134 C62 148 58 162 57 172 L73 175 C75 164 79 152 86 142 Z" fill="${sleeveColor}"/><path d="M57 172 L73 175 L72 194 L58 192 Z" fill="${skin}"/><circle cx="65" cy="202" r="9" fill="${skin}"/>`;
    return side === 'L' ? a : `<g transform="translate(220 0) scale(-1 1)">${a}</g>`;
  };

  // hair
  let hairSvg = '';
  switch (hairStyle) {
    case 1: hairSvg = `<path d="M84 68 Q86 43 110 43 Q134 43 136 68 Q127 53 110 53 Q93 53 84 68 Z" fill="${hair}"/>`; break;
    case 2: hairSvg = `<path d="M83 70 Q84 42 110 42 Q136 42 137 70 Q134 56 120 52 Q104 47 92 60 Q87 64 83 70 Z" fill="${hair}"/><path d="M120 52 Q128 54 134 64 L130 66 Q126 58 120 56 Z" fill="${shade(hair, 1.15)}"/>`; break;
    case 3: hairSvg = `<path d="M84 66 L88 42 L95 52 L100 34 L106 50 L112 30 L118 50 L124 36 L129 52 L135 44 L136 68 Q126 54 110 54 Q94 54 84 66 Z" fill="${hair}"/>`; break;
    case 4: hairSvg = `<path d="M82 70 Q80 40 110 40 Q140 40 138 70 L141 128 Q132 122 131 96 Q132 70 127 58 Q118 52 110 52 Q102 52 93 58 Q88 70 89 96 Q88 122 79 128 Z" fill="${hair}"/>`; break;
    case 5: hairSvg = `<path d="M84 68 Q86 43 110 43 Q134 43 136 68 Q127 53 110 53 Q93 53 84 68 Z" fill="${hair}"/><circle cx="110" cy="33" r="11" fill="${hair}"/><circle cx="106" cy="30" r="4" fill="${shade(hair, 1.18)}"/>`; break;
    case 6: hairSvg = `<g fill="${hair}"><circle cx="96" cy="44" r="13"/><circle cx="110" cy="40" r="14"/><circle cx="124" cy="44" r="13"/><circle cx="85" cy="58" r="10"/><circle cx="135" cy="58" r="10"/><circle cx="86" cy="72" r="7"/><circle cx="134" cy="72" r="7"/></g>`; break;
    case 7: hairSvg = `<path d="M101 50 L104 26 L108 42 L110 20 L113 42 L117 28 L119 50 Z" fill="${hair}"/><path d="M100 52 L120 52 L119 62 L101 62 Z" fill="${shade(hair, 0.85)}"/>`; break;
    default: hairSvg = '';
  }

  // facial hair
  let beardSvg = '';
  if (beard === 1) beardSvg = `<ellipse cx="110" cy="94" rx="${hrx - 4}" ry="${hry * 0.55}" fill="${hair}" opacity=".22"/>`;
  else if (beard === 2) beardSvg = `<path d="M98 93 Q110 86 122 93 Q110 98 98 93 Z" fill="${hair}"/>`;
  else if (beard === 3) beardSvg = `<path d="M102 97 Q110 94 118 97 L116 112 Q110 118 104 112 Z" fill="${hair}"/><path d="M100 93 Q110 88 120 93 Q110 96 100 93 Z" fill="${hair}"/>`;
  else if (beard === 4) beardSvg = `<path d="M84 84 Q86 118 110 118 Q134 118 136 84 Q128 102 110 102 Q92 102 84 84 Z" fill="${hair}"/><path d="M97 92 Q110 86 123 92 Q110 97 97 92 Z" fill="${hair}"/>`;

  let glassesSvg = '';
  if (glasses === 1) glassesSvg = `<g fill="none" stroke="#1d2226" stroke-width="2.2"><circle cx="99" cy="77" r="9"/><circle cx="121" cy="77" r="9"/><path d="M108 77 Q110 74 112 77"/><path d="M90 76 L84 74"/><path d="M130 76 L136 74"/></g>`;
  else if (glasses === 2) glassesSvg = `<g fill="#10161a" opacity=".92"><rect x="88" y="69" width="21" height="15" rx="5"/><rect x="111" y="69" width="21" height="15" rx="5"/><path d="M109 75 L111 75" stroke="#10161a" stroke-width="2.5"/></g>`;

  let hatSvg = '';
  if (hat === 1) hatSvg = `<path d="M82 58 Q84 30 110 30 Q136 30 138 58 Z" fill="${shirtStyle === 0 ? '#2a6fb0' : shirt}"/><path d="M138 54 Q170 56 172 65 Q142 69 134 61 Z" fill="${shade('#2a6fb0', 0.8)}"/><circle cx="110" cy="30" r="3.5" fill="${shade('#2a6fb0', 0.7)}"/>`;
  else if (hat === 2) hatSvg = `<path d="M82 62 Q82 30 110 30 Q138 30 138 62 Z" fill="#b23b3b"/><rect x="81" y="52" width="58" height="11" rx="5" fill="#8f2c2c"/><circle cx="110" cy="27" r="7" fill="#d5d5d5"/>`;
  else if (hat === 3) hatSvg = `<ellipse cx="110" cy="52" rx="52" ry="10" fill="#7a5a34"/><path d="M90 52 Q88 24 110 24 Q132 24 130 52 Z" fill="#8a683c"/><path d="M88 46 Q110 40 132 46 L131 52 Q110 46 89 52 Z" fill="#3a2a18"/>`;
  else if (hat === 4) hatSvg = `<ellipse cx="110" cy="46" rx="40" ry="6.5" fill="#15181c"/><rect x="86" y="8" width="48" height="40" rx="4" fill="#1c2026"/><rect x="86" y="36" width="48" height="8" fill="#b23b3b"/>`;

  let accessSvg = '';
  if (access === 1) accessSvg = `<path d="M94 118 Q110 142 126 118" fill="none" stroke="#e6bb5c" stroke-width="3.2" stroke-linecap="round"/><circle cx="110" cy="136" r="4" fill="#e6bb5c"/>`;
  else if (access === 2) accessSvg = `<circle cx="63" cy="200" r="5.5" fill="#e6bb5c" stroke="#8a6a1e" stroke-width="1.5"/>`;

  let shirtDetail = '';
  if (shirtStyle === 1) shirtDetail = `<path d="M100 122 L110 134 L120 122 L116 120 L110 127 L104 120 Z" fill="${shade(shirt, 0.72)}"/>`;
  else if (shirtStyle === 3) shirtDetail = `<path d="M92 122 Q110 134 128 122 L128 132 Q110 142 92 132 Z" fill="${shade(shirt, 0.8)}"/><path d="M100 138 L100 152 M120 138 L120 152" stroke="${shade(shirt, 1.25)}" stroke-width="2.4"/>`;
  else if (shirtStyle === 4) shirtDetail = `<path d="M110 126 L110 200" stroke="${shade(shirt, 0.6)}" stroke-width="3"/><path d="M100 122 L110 136 L120 122 L112 118 L110 124 L108 118 Z" fill="${shade(shirt, 1.35)}"/>`;
  else if (shirtStyle === 5) shirtDetail = `<path d="M96 122 L110 150 L124 122" fill="none" stroke="${shade(shirt, 0.7)}" stroke-width="3"/>`;

  const torso = `<path d="M74 134 Q110 116 146 134 L141 196 Q110 205 79 196 Z" fill="${shirt}"/>${shirtDetail}${hatSvg.includes('Baseball') ? '' : ''}`;
  const collar = `<path d="M99 118 Q110 128 121 118 L118 124 Q110 132 102 124 Z" fill="${shade(shirt, 0.78)}"/>`;

  // legs
  let legsSvg = '';
  if (pantsStyle === 3) {
    legsSvg = `<polygon points="80,192 140,192 150,252 70,252" fill="${pants}"/><rect x="80" y="186" width="60" height="12" rx="5" fill="${pants}"/>`;
  } else if (pantsStyle === 2) {
    legsSvg = `<rect x="84" y="190" width="22" height="46" rx="7" fill="${pants}"/><rect x="114" y="190" width="22" height="46" rx="7" fill="${pants}"/><rect x="86" y="232" width="18" height="40" rx="6" fill="${skin}"/><rect x="116" y="232" width="18" height="40" rx="6" fill="${skin}"/>`;
  } else {
    legsSvg = `<rect x="84" y="190" width="22" height="80" rx="8" fill="${pants}"/><rect x="114" y="190" width="22" height="80" rx="8" fill="${pants}"/><path d="M94 200 L94 266 M126 200 L126 266" stroke="${shade(pants, 1.22)}" stroke-width="1.4" opacity=".6"/>`;
  }
  legsSvg += `<rect x="81" y="186" width="58" height="13" rx="5" fill="${pants}"/>`;

  // shoes
  let shoesSvg = '';
  if (shoesStyle === 1) shoesSvg = `<rect x="82" y="250" width="26" height="32" rx="7" fill="${shoes}"/><rect x="112" y="250" width="26" height="32" rx="7" fill="${shoes}"/><rect x="82" y="274" width="26" height="8" rx="4" fill="${shade(shoes, 0.6)}"/><rect x="112" y="274" width="26" height="8" rx="4" fill="${shade(shoes, 0.6)}"/>`;
  else if (shoesStyle === 2) shoesSvg = `<path d="M82 272 Q80 286 92 288 L108 288 Q112 278 106 272 Z" fill="${shoes}"/><path d="M138 272 Q140 286 128 288 L112 288 Q108 278 114 272 Z" fill="${shoes}"/><path d="M92 276 L104 276 M116 276 L128 276" stroke="${shade(shoes, 1.4)}" stroke-width="2"/>`;
  else shoesSvg = `<path d="M82 266 Q80 284 90 286 L108 286 Q112 276 106 266 Z" fill="${shoes}"/><path d="M138 266 Q140 284 130 286 L112 286 Q108 276 114 266 Z" fill="${shoes}"/><path d="M84 282 L108 282 M112 282 L136 282" stroke="${shade(shoes, 0.55)}" stroke-width="3"/>`;

  const brows = `<path d="M92 67 Q99 63 106 67 M114 67 Q121 63 128 67" stroke="${shade(hair, 0.85)}" stroke-width="2.4" fill="none" stroke-linecap="round"/>`;
  const eyes = `<ellipse cx="99" cy="77" rx="6" ry="4.4" fill="#ffffff"/><ellipse cx="121" cy="77" rx="6" ry="4.4" fill="#ffffff"/><circle cx="99.6" cy="77" r="2.7" fill="${eye}"/><circle cx="120.4" cy="77" r="2.7" fill="${eye}"/><circle cx="99.6" cy="77" r="1.2" fill="#0a0c0e"/><circle cx="120.4" cy="77" r="1.2" fill="#0a0c0e"/><circle cx="98.6" cy="75.8" r=".8" fill="#fff"/><circle cx="119.4" cy="75.8" r=".8" fill="#fff"/>`;
  const nose = `<path d="M110 80 Q108 88 111 90" stroke="${skinD}" stroke-width="2" fill="none" stroke-linecap="round"/>`;
  const mouth = female
    ? `<path d="M101 97 Q110 104 119 97 Q110 100 101 97 Z" fill="#b34a52"/>`
    : `<path d="M101 97 Q110 103 119 97" stroke="#6d2e2a" stroke-width="2.2" fill="none" stroke-linecap="round"/>`;

  return `<svg viewBox="0 0 220 330" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
  <ellipse cx="110" cy="322" rx="64" ry="9" fill="rgba(0,0,0,.35)"/>
  <ellipse cx="110" cy="320" rx="44" ry="5" fill="rgba(0,0,0,.28)"/>
  <g${female ? ' transform="translate(110 0) scale(0.94 1) translate(-110 0)"' : ''}>
    ${sleeveless ? arm('L') + arm('R') : ''}
    ${legsSvg}
    ${shoesSvg}
    ${hairStyle === 4 ? `<path d="M82 70 Q80 40 110 40 Q140 40 138 70 L142 130 Q132 124 131 98 Q132 70 127 58 Q118 52 110 52 Q102 52 93 58 Q88 70 89 98 Q88 124 78 130 Z" fill="${hair}" opacity=".9"/>` : ''}
    ${longSleeve || !sleeveless ? arm('L') + arm('R') : ''}
    ${torso}
    ${collar}
    <rect x="101" y="100" width="18" height="24" rx="6" fill="${skinD}"/>
    <circle cx="${110 - hrx + 1}" cy="80" r="5" fill="${skin}"/><circle cx="${110 + hrx - 1}" cy="80" r="5" fill="${skin}"/>
    <ellipse cx="110" cy="78" rx="${hrx}" ry="${hry}" fill="${skin}"/>
    ${hairSvg}
    ${brows}
    ${eyes}
    ${nose}
    ${mouth}
    ${beardSvg}
    ${glassesSvg}
    ${accessSvg}
  </g>
</svg>`;
}

/** Small wardrobe-room backdrop used while the 3D world is not present. */
export function wardrobeBackdropSVG() {
  return `<svg viewBox="0 0 1600 900" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="wbWall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e9dcc0"/><stop offset="1" stop-color="#c9b48d"/></linearGradient>
    <linearGradient id="wbFloor" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#b98a55"/><stop offset="1" stop-color="#7a5228"/></linearGradient>
    <radialGradient id="wbGlow" cx=".5" cy=".42" r=".62"><stop offset="0" stop-color="rgba(255,246,220,.55)"/><stop offset="1" stop-color="rgba(40,30,15,.35)"/></radialGradient>
    <linearGradient id="wbRack" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#9a7442"/><stop offset="1" stop-color="#6a4a24"/></linearGradient>
  </defs>
  <rect width="1600" height="620" fill="url(#wbWall)"/>
  <rect y="600" width="1600" height="300" fill="url(#wbFloor)"/>
  <g opacity=".5" stroke="#5f3f1c" stroke-width="2">${Array.from({ length: 14 }, (_, i) => `<line x1="${i * 122}" y1="900" x2="${i * 90 - 120}" y2="600"/>`).join('')}</g>
  <g opacity=".55" stroke="#7a5a30" stroke-width="3">${Array.from({ length: 5 }, (_, i) => `<path d="M0 ${630 + i * 62} H1600"/>`).join('')}</g>
  <!-- clothes rack left -->
  <g>
    <rect x="60" y="90" width="360" height="470" rx="14" fill="#c9b48d" opacity=".55"/>
    <rect x="90" y="130" width="300" height="14" rx="6" fill="url(#wbRack)"/>
    ${['#2f4a7a', '#7a2f2f', '#3a6a4a', '#d9d2c4', '#5a3a6a'].map((c, i) => `<rect x="${110 + i * 56}" y="146" width="42" height="150" rx="8" fill="${c}" opacity=".85"/>`).join('')}
    <rect x="90" y="340" width="300" height="12" rx="6" fill="url(#wbRack)"/>
    ${['#6a4a2a', '#c9a24a', '#3a4a5a', '#8a3a4a'].map((c, i) => `<rect x="${118 + i * 68}" y="356" width="50" height="120" rx="8" fill="${c}" opacity=".8"/>`).join('')}
  </g>
  <!-- clothes rack right -->
  <g>
    <rect x="1180" y="90" width="360" height="470" rx="14" fill="#c9b48d" opacity=".55"/>
    <rect x="1210" y="130" width="300" height="14" rx="6" fill="url(#wbRack)"/>
    ${['#3a7a8a', '#8a5a2a', '#4a4a8a', '#b23b3b', '#e9edf0'].map((c, i) => `<rect x="${1230 + i * 56}" y="146" width="42" height="150" rx="8" fill="${c}" opacity=".85"/>`).join('')}
    <g>${[0, 1, 2, 3].map((i) => `<ellipse cx="${1260 + i * 68}" cy="${400 + (i % 2) * 30}" rx="30" ry="20" fill="${['#8a683c', '#d9b56a', '#4a4a4a', '#b23b3b'][i]}" opacity=".85"/>`).join('')}</g>
  </g>
  <!-- drawers -->
  <g><rect x="520" y="420" width="260" height="220" rx="10" fill="#a07a48"/><rect x="538" y="438" width="224" height="56" rx="6" fill="#8a6738"/><rect x="538" y="504" width="224" height="56" rx="6" fill="#8a6738"/><circle cx="650" cy="466" r="7" fill="#e6bb5c"/><circle cx="650" cy="532" r="7" fill="#e6bb5c"/></g>
  <rect width="1600" height="900" fill="url(#wbGlow)"/>
</svg>`;
}
