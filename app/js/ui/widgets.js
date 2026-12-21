// PKR — shared UI widgets & helpers (DOM builders, formatting, cards, modals, toasts, logo).

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs && typeof attrs === 'object' && attrs.nodeType !== 1 && !Array.isArray(attrs)) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'html') el.innerHTML = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else el.setAttribute(k, v === true ? '' : v);
    }
  } else if (attrs != null) {
    children.unshift(attrs);
  }
  for (const c of children.flat(4)) {
    if (c == null || c === false) continue;
    el.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return el;
}

// ── Formatting ───────────────────────────────────────────────────────────────
export function fmtMoney(n) {
  const v = Number(n) || 0;
  const neg = v < 0;
  const a = Math.abs(v);
  const cents = Math.round(a * 100) / 100;
  const isInt = Math.abs(cents - Math.round(cents)) < 1e-9;
  const digits = isInt ? 0 : 2;
  let s = cents.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  // show cents for fractional stakes/amounts (e.g. 0.05), hide for whole dollars
  return (neg ? '-$' : '$') + s;
}
export function fmtMoney2(n) {
  const v = Math.abs(Number(n) || 0);
  return (n < 0 ? '-$' : '$') + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
export function fmtSigned(n) {
  const v = Number(n) || 0;
  if (Math.abs(v) < 0.005) return '$0.00';
  return (v > 0 ? '+$' : '-$') + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
export function fmtChips(n) {
  return Math.round(Number(n) || 0).toLocaleString('en-US');
}
/**
 * Tournament chip shorthand for blinds/antes, exact to 2 decimals where needed (never 1,250 -> "1.3K"):
 * 10000 -> "10K", 12500 -> "12.5K", 1250 -> "1.25K", 10250 -> "10.25K", 2500 -> "2.5K", 500 -> "500".
 */
export function fmtChipsShort(n) {
  const v = Math.round(Number(n) || 0);
  const a = Math.abs(v);
  if (a >= 1000000) { const k = Math.round((v / 1000000) * 100) / 100; return (k % 1 === 0 ? k.toFixed(0) : String(k)) + 'M'; }
  if (a >= 1000) { const k = Math.round((v / 1000) * 100) / 100; return (k % 1 === 0 ? k.toFixed(0) : String(k)) + 'K'; }
  return String(v);
}
/** Signed tournament chips: +1,250 / -1,250 (no currency sign, no fractions). */
export function fmtSignedChips(n) {
  const v = Math.round(Number(n) || 0);
  return (v > 0 ? '+' : v < 0 ? '-' : '') + Math.abs(v).toLocaleString('en-US');
}
/** Clock countdown: 32 -> "32s", 317 -> "5m 17s", 298 -> "4m 58s". */
export function fmtCountdown(sec) {
  const s = Math.max(0, Math.ceil(Number(sec) || 0));
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  const r = s % 60;
  return m + 'm ' + String(r).padStart(2, '0') + 's';
}
export function fmtNum(n) {
  return (Number(n) || 0).toLocaleString('en-US');
}
export function fmtStakes(sb, bb) {
  const f = (x) => {
    const v = Number(x) || 0;
    if (Math.abs(v - Math.round(v)) < 1e-9) return '$' + Math.round(v).toLocaleString('en-US');
    return '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  };
  return f(sb) + '/' + f(bb);
}
export function fmtTime(ts) {
  const d = new Date(ts);
  const pad = (x) => String(x).padStart(2, '0');
  return pad(d.getHours()) + ':' + pad(d.getMinutes());
}
export function fmtDate(ts) {
  const d = new Date(ts);
  try { return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }); } catch (_) { return d.toDateString(); }
}
export function fmtDuration(sec) {
  const s = Math.max(0, Math.ceil(sec));
  const m = Math.floor(s / 60);
  return m + ':' + String(s % 60).padStart(2, '0');
}

export function flagEmoji(code) {
  const c = String(code || 'gb').toLowerCase();
  try { return String.fromCodePoint(...[...c.slice(0, 2)].map((ch) => 127397 + ch.charCodeAt(0))); } catch (_) { return '🏳'; }
}

/** Styled 2-letter country badge (Windows does not render flag emoji). */
export function flagBadge(code) {
  const c = String(code || 'gb').slice(0, 2).toUpperCase().replace(/[^A-Z]/g, '');
  return `<span class="flag-badge">${esc(c || 'GB')}</span>`;
}

export function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
export function delay(ms) { return new Promise((r) => setTimeout(r, ms)); }
export function nextFrame(n = 1) {
  return new Promise((res) => {
    let i = 0;
    const step = () => { i += 1; if (i >= n) res(); else requestAnimationFrame(step); };
    requestAnimationFrame(step);
  });
}

// ── Cards (card = rank*4 + suit; rank 0..12 = 2..A; suit 0=c 1=d 2=h 3=s) ─────
export const RANKS = '23456789TJQKA';
export const SUITS = 'cdhs';
export const SUIT_SYM = { c: '♣', d: '♦', h: '♥', s: '♠' };
export const SUIT_NAME = { c: 'clubs', d: 'diamonds', h: 'hearts', s: 'spades' };
export const rankOf = (c) => Math.floor(c / 4);
export const suitOf = (c) => c % 4;
export function cardToStr(c) { return RANKS[rankOf(c)] + SUITS[suitOf(c)]; }
export function cardValue(v) {
  if (typeof v === 'number' && Number.isFinite(v)) {
    const c = Math.trunc(v);
    return c >= 0 && c < 52 ? c : null;
  }
  if (typeof v === 'string' && v.length === 2) {
    const r = RANKS.indexOf(v[0].toUpperCase());
    const s = SUITS.indexOf(v[1].toLowerCase());
    if (r >= 0 && s >= 0) return r * 4 + s;
  }
  return null;
}
export function cardText(v) {
  const c = cardValue(v);
  if (c == null) return '';
  const r = RANKS[rankOf(c)];
  const su = SUITS[suitOf(c)];
  return (r === 'T' ? '10' : r) + SUIT_SYM[su];
}

// ── pip layouts for the big (lg) card faces: [x%, y%] in a 3×5 grid ─────────
const PIP_LAYOUT = {
  2: [[50, 18], [50, 82]],
  3: [[50, 16], [50, 50], [50, 84]],
  4: [[27, 18], [73, 18], [27, 82], [73, 82]],
  5: [[27, 18], [73, 18], [50, 50], [27, 82], [73, 82]],
  6: [[27, 18], [73, 18], [27, 50], [73, 50], [27, 82], [73, 82]],
  7: [[27, 18], [73, 18], [50, 34], [27, 50], [73, 50], [27, 82], [73, 82]],
  8: [[27, 18], [73, 18], [50, 34], [27, 50], [73, 50], [50, 66], [27, 82], [73, 82]],
  9: [[27, 16], [73, 16], [27, 38], [73, 38], [50, 50], [27, 62], [73, 62], [27, 84], [73, 84]],
  10: [[27, 15], [73, 15], [50, 28], [27, 40], [73, 40], [27, 60], [73, 60], [50, 72], [27, 85], [73, 85]],
};
function cardCentreHTML(r, su) {
  const sym = SUIT_SYM[su];
  const n = r === 'A' ? 14 : r === 'K' ? 13 : r === 'Q' ? 12 : r === 'J' ? 11 : Number(r);
  if (n >= 11) {
    return `<span class="pc-court"><b class="pc-court-r">${r}</b><i class="pc-court-s">${sym}</i></span>`;
  }
  const pos = PIP_LAYOUT[n] || PIP_LAYOUT[2];
  const pips = pos.map(([x, y]) => `<span class="pc-pip${y > 55 ? ' flip' : ''}" style="left:${x}%;top:${y}%">${sym}</span>`).join('');
  return `<span class="pc-pips">${pips}</span>`;
}

/** DOM playing card element. size: 'sm' | 'md' | 'lg' (lg = hero panel face with pips + corner indices) */
export function cardEl(card, size = 'md') {
  const c = cardValue(card);
  if (c == null) {
    const back = h('div', { class: `pcard back ${size}` });
    return back;
  }
  const r = RANKS[rankOf(c)];
  const su = SUITS[suitOf(c)];
  const rTxt = r === 'T' ? '10' : r;
  const sym = SUIT_SYM[su];
  const el = h('div', { class: `pcard ${size} s-${su}`, title: rTxt + ' of ' + SUIT_NAME[su] });
  if (size === 'lg') {
    el.append(
      h('span', { class: 'pc-idx tl', html: `<b>${rTxt}</b><i>${sym}</i>` }),
      h('span', { class: 'pc-idx br', html: `<b>${rTxt}</b><i>${sym}</i>` }),
      h('span', { class: 'pc-centre', html: cardCentreHTML(r, su) }),
    );
  } else {
    el.append(h('span', { class: 'pr', text: rTxt }), h('span', { class: 'ps', text: sym }));
  }
  return el;
}

export function renderCards(container, cards, size = 'md') {
  container.innerHTML = '';
  (cards || []).forEach((c) => container.append(cardEl(c, size)));
}

// ── Logo emblem: the POKER brand mark (teal disc with a black club cut-out) ──
// The mark is shipped as a transparent 512px PNG in assets/emblem-club.png; every
// `.logo-emblem` placeholder is painted with it by paintLogos().
export function emblemSVG() {
  return `<img class="emblem-img" src="assets/emblem-club.png" alt="" draggable="false" decoding="async">`;
}

export function paintLogos(root = document) {
  $$('.logo-emblem', root).forEach((el) => {
    if (!el.dataset.painted) { el.innerHTML = emblemSVG(); el.dataset.painted = '1'; }
  });
}

// ── Toasts ───────────────────────────────────────────────────────────────────
export function toast(msg, kind = 'info', ms = 2600) {
  const layer = document.getElementById('toast-layer');
  if (!layer) return;
  const el = h('div', { class: `toast ${kind}`, text: msg });
  layer.append(el);
  setTimeout(() => {
    el.classList.add('out');
    setTimeout(() => el.remove(), 350);
  }, ms);
  while (layer.children.length > 4) layer.firstChild.remove();
}

// ── Modals ───────────────────────────────────────────────────────────────────
/**
 * openModal({title, body (string|Node), buttons:[{label, kind, value, onClick, close}], dismissible, className, onClose})
 * Returns {el, close(value), promise}
 */
export function openModal(opts = {}) {
  const layer = document.getElementById('modal-layer');
  const { title = '', body = '', buttons = [], dismissible = true, className = '', onClose = null } = opts;
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  const backdrop = h('div', { class: 'modal-backdrop' });
  const modal = h('div', { class: 'modal ' + className, role: 'dialog', 'aria-modal': 'true' });
  const head = h('div', { class: 'modal-head' });
  head.append(h('h3', { text: title }));
  if (dismissible) {
    const x = h('button', { class: 'modal-x', title: 'Close', 'aria-label': 'Close', text: '✕' });
    x.addEventListener('click', () => close(null));
    head.append(x);
  }
  modal.append(head);
  const bodyEl = h('div', { class: 'modal-body' });
  if (typeof body === 'string') bodyEl.innerHTML = body; else if (body) bodyEl.append(body);
  modal.append(bodyEl);
  let closed = false;
  const close = (value = null) => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey, true);
    backdrop.remove();
    try { if (onClose) onClose(value); } catch (_) { /* noop */ }
    resolve(value);
  };
  const onKey = (e) => {
    if (e.key === 'Escape' && dismissible) { e.stopPropagation(); close(null); }
  };
  document.addEventListener('keydown', onKey, true);
  if (buttons.length) {
    const foot = h('div', { class: 'modal-foot' });
    for (const b of buttons) {
      const btn = h('button', { class: `btn ${b.kind || 'ghost'}`, text: b.label });
      btn.addEventListener('click', () => {
        let ret;
        try { ret = b.onClick ? b.onClick() : undefined; } catch (err) { console.error(err); }
        if (b.close === false || ret === false) return;
        close(b.value !== undefined ? b.value : b.label);
      });
      foot.append(btn);
    }
    modal.append(foot);
  }
  backdrop.append(modal);
  if (dismissible) {
    backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) close(null); });
  }
  layer.append(backdrop);
  return { el: modal, body: bodyEl, close, promise };
}

/** Confirm dialog → Promise<boolean>. */
export function confirmDialog({ title = 'Confirm', text = '', okLabel = 'OK', cancelLabel = 'Cancel', danger = false } = {}) {
  return new Promise((resolve) => {
    const m = openModal({
      title,
      body: `<p>${text}</p>`,
      buttons: [
        { label: cancelLabel, kind: 'ghost', value: false },
        { label: okLabel, kind: danger ? 'danger' : 'primary', value: true },
      ],
      onClose: (v) => resolve(v === true),
    });
    return m;
  });
}

/** Simple info dialog. */
export function infoDialog({ title, body, okLabel = 'Close' }) {
  return openModal({ title, body, buttons: [{ label: okLabel, kind: 'primary', value: true }] }).promise;
}

// ── Sounds (routed through main → PKRAudio) ─────────────────────────────────
let soundHook = null;
export function setSoundHook(fn) { soundHook = fn; }
export function sfx(name) {
  try { if (soundHook) soundHook(name); } catch (_) { /* noop */ }
}

/** Wire a click/hover sound on all buttons inside root. */
export function wireButtonSounds(root = document) {
  root.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('button, .trow, .av-item, .av-swatch, .av-cat');
    if (b && !b.disabled) sfx('click');
  });
  let lastHover = 0;
  root.addEventListener('mouseover', (e) => {
    const b = e.target.closest && e.target.closest('button');
    if (b && !b.disabled) {
      const now = performance.now();
      if (now - lastHover > 90) { lastHover = now; sfx('hover'); }
    }
  });
}
