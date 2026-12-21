// PKR — in-table HUD (DOM overlay on the 3D table): header, info panel, player list, hero cards,
// action panel, chat + hand history + emotes, banners, bottom strip, interface/camera popovers.
import { store } from '../store.js';
import { $, $$, h, esc, fmtMoney, fmtMoney2, fmtChips, fmtChipsShort, fmtNum, fmtStakes, fmtCountdown, flagBadge, cardEl, clamp } from './widgets.js';

export const EMOTES = [
  { id: 'applaud', emoji: '👏', label: 'Applaud' },
  { id: 'goodhand', emoji: '👍', label: 'Good hand' },
  { id: 'goodcall', emoji: '👌', label: 'Good call' },
  { id: 'goodfold', emoji: '✋', label: 'Good fold' },
  { id: 'goodluck', emoji: '🍀', label: 'Good luck' },
  { id: 'badluck', emoji: '😞', label: 'Bad luck' },
  { id: 'laugh', emoji: '😂', label: 'Laugh' },
  { id: 'cry', emoji: '😢', label: 'Cry' },
  { id: 'cool', emoji: '😎', label: 'Cool' },
  { id: 'tilt', emoji: '🤬', label: 'Tilt' },
  { id: 'zzz', emoji: '😴', label: 'Zzz' },
  { id: 'thanks', emoji: '🙏', label: 'Thanks' },
  { id: 'oops', emoji: '😬', label: 'Oops' },
  { id: 'grr', emoji: '😠', label: 'Grr' },
  { id: 'party', emoji: '🎉', label: 'Party' },
  { id: 'shipit', emoji: '🚢', label: 'Ship it' },
];

export const SOCIAL_EMOTES = new Set(['applaud', 'thanks', 'goodcall', 'goodfold', 'goodluck', 'badluck']);

export const CAMERA_PRESETS = [
  { id: 'hero', label: 'Default' },
  { id: 'top', label: 'Overhead' },
  { id: 'wide', label: 'Wide' },
  { id: 'close', label: 'Close' },
];

const esc4 = esc;

/**
 * F4: the hero's amounts for the action panel, from the legal action + the presented state.
 * - state.seats[0] is the hero (stack / current street bet). A MISSING stack is never read as 0 or as infinite:
 *   the call is then simply the full amount due, with no all-in label and no all-in preset (guest / partial state).
 * - "all in X" only when raising to the max really uses the whole stack (heroStack + heroBet <= maxRaiseTo).
 */
export function actionAmounts(legal, state) {
  const l = legal || {};
  const canCheck = !!l.canCheck, canCall = !!l.canCall, canRaise = !!l.canRaise;
  const minTo = Number(l.minRaiseTo), maxTo = Number(l.maxRaiseTo);
  const callDue = Math.max(0, Number(l.callAmount) || 0);
  const heroSeat = state && Array.isArray(state.seats) ? state.seats[0] : null;
  const rawStack = heroSeat && heroSeat.stack != null ? Number(heroSeat.stack) : NaN;
  const haveStack = Number.isFinite(rawStack) && rawStack >= 0;
  const heroStack = haveStack ? rawStack : Infinity;
  const heroBet = Math.max(0, Number(heroSeat && heroSeat.bet) || 0);
  const callAmt = callDue > 0 ? (haveStack ? Math.min(callDue, Math.round(heroStack * 100) / 100) : callDue) : 0;
  const callIsAllIn = canCall && callDue > 0 && haveStack && callAmt < callDue - 1e-9;
  const canRaiseUsable = canRaise && Number.isFinite(minTo) && Number.isFinite(maxTo) && maxTo >= minTo && maxTo > 0;
  const allInMax = canRaiseUsable && haveStack && (heroStack + heroBet) <= maxTo + 1e-6;
  return { canCheck, canCall, canRaise, canRaiseUsable, minTo, maxTo, callDue, callAmt, callIsAllIn, heroStack, heroBet, haveStack, allInMax };
}

export class TableHud {
  constructor(session) {
    this.session = session;
    this.root = document.getElementById('table-root');
    this.moneyMode = true;
    this.kind = 'cash';
    this.handNo = 0;
    this.camera = 'hero';
    this.vis = { info: true, players: true, chat: true };
    this.pop = null;           // open popover element
    this.bannerTimer = null;
    this.timerRaf = 0;
    this.destroyed = false;
    this.prevActive = -1;
    this.players = [];
    this.emoteTarget = '';
    this.result = null;            // G13: current result panel model
    this.resultChoice = null;      // G10: { pending: true } while Show / Don't show waits for the hero
    this.preAction = null;         // G15: { kind, amount } preselected by the hero
    this.seatPanels = new Map();   // G14: seat → { el, action, kind, eq, cards, timers }
    this.overlayDirty = true;
    this.root.innerHTML = '';
    this.build();
    this.bindGlobal();
  }

  // G14: same seat angles as the 3D layout (world/table3d seatAngle), so the 2D overlay panels sit
  // around the seats on the same ellipse when the world offers no seat→screen projection.
  static seatAngle(i, n) {
    if (i <= 0) return 0;
    const cfg = n > 6 ? { phiMin: 30, h: 24 } : { phiMin: 52, h: 28 };
    const a = Math.ceil((n - 1) / 2), b = (n - 1) - a;
    const span = 180 - cfg.h - cfg.phiMin;
    let phi;
    if (i <= a) { const k = i - 1; phi = a > 1 ? cfg.phiMin + k * span / (a - 1) : 180 - cfg.h; }
    else { const k = i - a - 1; phi = b > 1 ? 180 + cfg.h + k * span / (b - 1) : 180 + cfg.h; }
    return -(phi * Math.PI) / 180;
  }
  /** Fixed fallback seat screen position (fractions of the table-root box) for an elliptical table view. */
  static seatFrac(i, n) {
    if (i <= 0) return { x: 0.415, y: 0.70 };
    const th = TableHud.seatAngle(i, n);
    const cx = 0.415, cy = 0.455, rx = 0.275, ry = 0.225;
    return { x: cx + rx * Math.sin(th), y: cy - ry * Math.cos(th) };
  }

  // ── callbacks the session assigns ──────────────────────────────────────────
  // onAction(action, amount), onSitOut(bool), onChat(text), onEmote(id), onLeave(), onAddChips(),
  // onHelp(), onCamera(preset), onDynamicCamera(bool), onInterface(kind, visible)

  build() {
    const r = this.root;
    r.innerHTML = `
      <div class="hud-header">
        <div class="hh-left">
          <div class="hh-title" id="hud-title"></div>
          <div class="hh-sub" id="hud-sub"></div>
        </div>
        <div class="hh-right">
          <button class="btn ghost" id="hud-addchips">Add chips</button>
          <button class="btn ghost" id="hud-help">Help</button>
          <button class="btn danger" id="hud-leave">Lobby</button>
        </div>
      </div>

      <div class="hud-rightcol" id="hud-rightcol">
        <div class="hud-info glass" id="hud-info">
          <h4>Table info <span id="hud-info-tag"></span></h4>
          <div id="hud-info-rows"></div>
        </div>
        <div class="hud-players glass" id="hud-players"></div>
      </div>

      <div class="hud-hero glass" id="hud-hero">
        <div class="hero-cards" id="hero-cards"><span class="pc-empty">No hand yet</span></div>
        <div class="hero-meta">
          <div class="hm-lbl">Your hand</div>
          <div class="hm-strong" id="hero-strength">—</div>
          <div class="hm-odds" id="hero-odds"></div>
          <div class="hm-seat" id="hero-seat"></div>
        </div>
      </div>

      <div class="hud-action glass" id="hud-action"></div>

      <!-- G13: PKR-style hand result panel in the action slot (calm stacked lines + the cards) -->
      <div class="hud-result hidden" id="hud-result"></div>

      <!-- F3: persistent sit-out control — always visible/clickable while sitting out, also above the result -->
      <div class="hud-sitback hidden" id="hud-sitback">
        <span class="sb-txt">You are sitting out.</span>
        <button class="btn primary" id="hud-imback">I'm back</button>
      </div>

      <!-- G14: temporary per-seat presentation panels (SB/BB, Check, Call X, Raise to X, All-in, Wins X, Win%) -->
      <div class="seat-overlay" id="seat-overlay"></div>

      <div class="hud-chat" id="hud-chat">
        <div class="chat-tabs">
          <button class="chat-tab on" data-ct="chat">Chat</button>
          <button class="chat-tab" data-ct="last">Last hand</button>
          <button class="chat-tab" data-ct="actions">Actions</button>
        </div>
        <div class="chat-log" id="chat-log"></div>
        <div class="last-log hidden" id="last-log"></div>
        <div class="hh-log hidden" id="hh-log"></div>
        <div class="emote-pop hidden" id="emote-grid">
          <div class="emote-to" id="emote-to"></div>
          <div class="emote-cells" id="emote-cells"></div>
        </div>
        <div class="chat-row">
          <input id="chat-input" type="text" maxlength="120" placeholder="Say something…" autocomplete="off" spellcheck="false">
          <button id="chat-emote" class="emote-btn" title="Emotes">☺</button>
          <button id="chat-send">Send</button>
        </div>
      </div>

      <div class="hud-banner" id="hud-banner">
        <div class="bn-title" id="bn-title"></div>
        <div class="bn-sub" id="bn-sub"></div>
        <div class="banner-hands" id="banner-hands"></div>
      </div>

      <div class="hud-notice" id="hud-notice"></div>

      <div class="hud-strip">
        <button class="strip-btn" id="hud-interface-btn">Interface <span class="caret">▲</span></button>
        <button class="strip-btn" id="hud-camera-btn">Camera <span class="caret">▲</span></button>
        <!-- F3: sit-out toggle — always reachable (also while the result panel is up); reads "I'm back" when sitting out -->
        <button class="strip-btn" id="hud-sitout-btn">Sit out</button>
        <div class="strip-spacer"></div>
        <div class="strip-item">Hand <b id="hud-handno">0</b></div>
        <div class="strip-item" id="hud-ver"></div>
      </div>
    `;

    // static wiring
    $('#hud-leave', r).addEventListener('click', () => this.onLeave && this.onLeave());
    $('#hud-addchips', r).addEventListener('click', () => { this.closePop(); this.onAddChips && this.onAddChips(); });
    $('#hud-help', r).addEventListener('click', () => this.onHelp && this.onHelp());
    $('#hud-interface-btn', r).addEventListener('click', (e) => { e.stopPropagation(); this.toggleInterfacePop(); });
    $('#hud-camera-btn', r).addEventListener('click', (e) => { e.stopPropagation(); this.toggleCameraPop(); });
    $('#hud-imback', r).addEventListener('click', () => { if (this.onSitOut) this.onSitOut(false); });
    $('#hud-sitout-btn', r).addEventListener('click', () => { if (this.onSitOut) this.onSitOut(!this.sitOutOn); });

    // chat tabs
    $$('.chat-tab', r).forEach((b) => b.addEventListener('click', () => this.switchChatTab(b.dataset.ct)));
    const send = $('#chat-send', r);
    const input = $('#chat-input', r);
    send.addEventListener('click', () => this.sendChat());
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); this.sendChat(); }
      e.stopPropagation();
    });
    $('#chat-emote', r).addEventListener('click', (e) => { e.stopPropagation(); this.toggleEmotes(); });

    // emote grid (REVIEW Astra #6: social emotes can be aimed at a seat — compact recipient row on top)
    const cells = $('#emote-cells', r);
    for (const em of EMOTES) {
      const b = h('button', { class: 'emote', title: em.label, dataset: { id: em.id } });
      b.append(h('b', { text: em.emoji }), h('span', { text: em.label }));
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        this.closeEmotes();
        const target = (SOCIAL_EMOTES.has(em.id) && this.emoteTarget != null && this.emoteTarget !== '') ? Number(this.emoteTarget) : null;
        if (this.onEmote) this.onEmote(em.id, target);
      });
      cells.append(b);
    }
    this.refreshEmoteTo();

    const ver = $('#hud-ver', r);
    ver.textContent = 'v' + ((store.info && store.info.version) || '1.0.0');
  }

  bindGlobal() {
    this._onKey = (e) => this.handleKey(e);
    document.addEventListener('keydown', this._onKey);
    this._onDocClick = (e) => {
      if (this.pop && !e.target.closest('.hud-pop') && !e.target.closest('#hud-interface-btn') && !e.target.closest('#hud-camera-btn')) this.closePop();
      if (!e.target.closest('#emote-grid') && !e.target.closest('#chat-emote')) this.closeEmotes();
    };
    document.addEventListener('mousedown', this._onDocClick);
    this._onResize = () => { this.layoutSeatPanels(); };
    window.addEventListener('resize', this._onResize);
  }

  destroy() {
    this.destroyed = true;
    document.removeEventListener('keydown', this._onKey);
    document.removeEventListener('mousedown', this._onDocClick);
    clearTimeout(this.bannerTimer);
    cancelAnimationFrame(this.timerRaf);
    for (const sp of this.seatPanels.values()) { clearTimeout(sp.fadeTimer); clearTimeout(sp.eqTimer); }
    try { window.removeEventListener('resize', this._onResize); } catch (e) { /* ignore */ }
    this.root.innerHTML = '';
  }

  // ── header / info ──────────────────────────────────────────────────────────
  setKind(kind) {
    this.kind = kind;
    const add = $('#hud-addchips', this.root);
    if (add) add.classList.toggle('hidden', kind !== 'cash');
    // G19: calm, slightly narrower HUD profile for tournament tables (more room for the table)
    this.compact = (kind === 'mtt' || kind === 'sng');
    this.root.classList.toggle('hud-compact', this.compact);
  }

  /** Recompute every visible seat panel's position (after a resize / camera preset change). */
  layoutSeatPanels() {
    for (const [seat, sp] of this.seatPanels) this.positionSeatPanel(seat, sp);
  }
  /**
   * F3: keep the temporary seat panels glued to the avatars while the camera moves (director close-ups,
   * camera presets, dynamic camera). A light rAF loop runs only while at least one panel is visible.
   */
  /** Cheap camera signature (view + projection matrix): the panels are only re-projected when the camera moved. */
  seatCamSig() {
    try {
      const w = store.world;
      if (!w || !w.camera || !w.camera.matrixWorld) return '';
      const m = w.camera.matrixWorld.elements, pj = w.camera.projectionMatrix ? w.camera.projectionMatrix.elements : null;
      const a = [m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8], m[9], m[10], m[12], m[13], m[14]];
      if (pj) a.push(pj[0], pj[5], pj[8], pj[9]);
      return a.map((x) => Math.round(x * 1e4)).join(',');
    } catch (e) { return ''; }
  }
  startSeatLoop() {
    if (this.seatRaf || this.destroyed || typeof requestAnimationFrame !== 'function') return;
    const step = () => {
      this.seatRaf = 0;
      if (this.destroyed) return;
      let any = false;
      for (const sp of this.seatPanels.values()) { if (sp.el && sp.el.classList.contains('show') && !sp.el.classList.contains('offscreen')) { any = true; break; } }
      if (!any) for (const sp of this.seatPanels.values()) { if (sp.el && sp.el.classList.contains('show')) { any = true; break; } }
      if (!any) return;
      // F3: re-project only when the camera actually moved (throttled): a full seatScreen() per panel per frame
      // (each one updates an avatar skeleton) would starve the main thread and slow every hand down.
      const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      const sig = this.seatCamSig();
      if (sig !== this._seatCamSig && (now - (this._seatCamAt || 0)) >= 45) {
        this._seatCamSig = sig; this._seatCamAt = now;
        for (const [seat, sp] of this.seatPanels) if (sp.el && sp.el.classList.contains('show')) this.positionSeatPanel(seat, sp);
      }
      this.seatRaf = requestAnimationFrame(step);
    };
    this._seatCamSig = this.seatCamSig();
    this.seatRaf = requestAnimationFrame(step);
  }
  /** F3: drop the panels of seats that no longer hold a live player (bust / empty seat). */
  pruneSeatPanels(live) {
    if (!Array.isArray(live)) return;
    for (const [seat, sp] of this.seatPanels) {
      if (seat < live.length && live[seat]) continue;
      clearTimeout(sp.fadeTimer);
      sp.action = ''; sp.kind = ''; sp.eq = ''; sp.cards = null; sp.timer = false;
      this.refreshSeatPanel(sp);
    }
  }
  /** Pot label zone (CSS px) the seat panels must stay clear of; null when unknown. */
  potZone() {
    if (!this.session || typeof this.session.potScreenPos !== 'function') return null;
    const p = this.session.potScreenPos();
    if (!p) return null;
    const rect = this.root.getBoundingClientRect ? this.root.getBoundingClientRect() : { left: 0, top: 0 };
    const x = p.x - (rect.left || 0), y = p.y - (rect.top || 0);
    return { l: x - 78, r: x + 78, t: y - 30, b: y + 34 };
  }
  /** Pick the panel box (top-left) around anchor (ax, ay) — above the head, pushed outward when it would cover the pot. */
  placePanel(ax, ay, pw, ph, pot, w, h2) {
    const overlap = (l, t) => {
      if (!pot) return false;
      return !(l + pw <= pot.l + 1 || l >= pot.r - 1 || t + ph <= pot.t + 1 || t >= pot.b - 1);
    };
    const clampBox = (l, t) => {
      const minL = 64, maxL = w - pw - 262;           // stay clear of the right column
      const minT = 66, maxT = h2 - 70;
      return { l: Math.round(clamp(l, minL, Math.max(minL, maxL))), t: Math.round(clamp(t, minT, Math.max(minT, maxT))) };
    };
    let l = ax - pw / 2, t = ay - ph - 3;
    if (pot && overlap(l, t)) {
      // push the panel radially outward from the pot centre until it is clear
      const cx = (pot.l + pot.r) / 2, cy = (pot.t + pot.b) / 2;
      const px = l + pw / 2, py = t + ph / 2;
      let dx = px - cx, dy = py - cy;
      const len = Math.hypot(dx, dy) || 1;
      dx /= len; dy /= len;
      for (let k = 14; k <= 150; k += 14) {
        const c = clampBox(l + dx * k, t + dy * k);
        if (!overlap(c.l, c.t)) { l = c.l; t = c.t; break; }
        if (k === 150) { l = c.l; t = c.t; }
      }
    } else {
      const c = clampBox(l, t);
      l = c.l; t = c.t;
    }
    return { l, t };
  }
  positionSeatPanel(seat, sp) {
    const el = sp && sp.el; if (!el) return;
    const rect = this.root.getBoundingClientRect ? this.root.getBoundingClientRect() : { width: 1280, height: 800, left: 0, top: 0 };
    const w = rect.width || 1280, h2 = rect.height || 800;
    let x, y, fixedBox = null;
    const ext = (this.session && typeof this.session.seatScreenPos === 'function') ? this.session.seatScreenPos(seat) : null;
    if (ext && Number.isFinite(ext.x) && Number.isFinite(ext.y)) {
      x = ext.x - (rect.left || 0); y = ext.y - (rect.top || 0);
      // F3: during an event close-up the other seats project off-screen — hide their panels instead of
      // clamping them to the screen edge, where they would look attached to the wrong player
      if (seat !== 0 && (x < -30 || x > w + 30 || y < -30 || y > h2 + 30)) {
        if (!sp._off) { sp._off = true; el.classList.add('offscreen'); sp._box = null; }
        return;
      }
      if (sp._off) { sp._off = false; el.classList.remove('offscreen'); sp._box = null; }
    }
    else if (seat === 0) {
      // the hero's own panel sits right above the hero hole-card panel (bottom left)
      const heroEl = $('#hud-hero', this.root);
      const hr = heroEl && heroEl.getBoundingClientRect ? heroEl.getBoundingClientRect() : null;
      if (hr && hr.width) { x = hr.left - (rect.left || 0) + hr.width / 2; y = hr.top - (rect.top || 0) - 8; }
      else { x = 0.12 * w; y = h2 - 150; }
    } else {
      const f = TableHud.seatFrac(seat, (this.session && this.session.maxSeats) || 6);
      x = f.x * w; y = f.y * h2;
    }
    const pw = el.offsetWidth || 96, ph = el.offsetHeight || 44;
    const box = this.placePanel(x, y, pw, ph, this.potZone(), w, h2);
    const key = box.l + ',' + box.t;
    if (sp._box === key) return;
    sp._box = key;
    el.style.left = box.l + 'px';
    el.style.top = box.t + 'px';
  }

  setHeader(html, sub) {
    const t = $('#hud-title', this.root); if (t) t.innerHTML = html;
    const s = $('#hud-sub', this.root); if (s) s.innerHTML = sub || '';
  }

  setInfo(rows, tag = '') {
    const wrap = $('#hud-info-rows', this.root);
    const tg = $('#hud-info-tag', this.root);
    if (tg) tg.textContent = tag || '';
    if (!wrap) return;
    wrap.innerHTML = '';
    for (const r of rows) {
      if (!r) continue;
      wrap.append(h('div', { class: 'row' },
        h('span', { class: 'k', text: r.k }),
        h('span', { class: 'v ' + (r.cls || ''), text: String(r.v) })));
    }
  }

  setMoneyMode(on) { this.moneyMode = !!on; }
  money(v) { return this.moneyMode ? fmtMoney2(v) : fmtChips(v); }

  // ── player list ────────────────────────────────────────────────────────────
  setPlayers(players) {
    this.players = players || [];
    const wrap = $('#hud-players', this.root);
    if (!wrap) return;
    wrap.innerHTML = '';
    wrap.classList.toggle('many', this.players.length > 8);
    for (const p of this.players) {
      const row = h('div', {
        class: 'pl-row' + (p.isHero ? ' hero' : '') + (p.active ? ' active' : '') + (p.folded ? ' folded' : '') + (p.out ? ' out' : ''),
        title: p.name + (p.sitout ? ' (sitting out)' : ''),
      });
      row.append(h('span', { class: 'pl-flag', html: flagBadge(p.flag) }));
      row.append(h('span', { class: 'pl-name', text: p.name }));
      if (p.sitout) row.append(h('span', { class: 'pl-tag', text: 'Sit out' }));
      else if (p.out) row.append(h('span', { class: 'pl-tag out', text: 'Out' }));
      if (p.bet > 0 && !p.folded) row.append(h('span', { class: 'pl-bet', text: this.money(p.bet) }));
      row.append(h('span', { class: 'pl-chip', 'aria-hidden': 'true' }), h('span', { class: 'pl-stack', text: this.money(p.stack) }));
      wrap.append(row);
    }
  }

  // ── hero cards ─────────────────────────────────────────────────────────────
  setHero({ cards, strength, winPct, seatLabel } = {}) {
    const wrap = $('#hero-cards', this.root);
    if (wrap) {
      wrap.innerHTML = '';
      const list = cards || [];
      if (!list.length) wrap.append(h('span', { class: 'pc-empty', text: 'No hand yet' }));
      else {
        const size = list.length > 2 ? 'md' : 'lg';
        for (const c of list) wrap.append(cardEl(c, size));
      }
    }
    const st = $('#hero-strength', this.root); if (st) st.textContent = strength || '—';
    const od = $('#hero-odds', this.root);
    if (od) od.textContent = (winPct != null && store.settings.showOdds) ? `Win ${winPct}%` : '';
    const sl = $('#hero-seat', this.root); if (sl) sl.textContent = seatLabel || '';
  }

  setHandNo(n) {
    this.handNo = n || 0;
    const el = $('#hud-handno', this.root); if (el) el.textContent = String(this.handNo);
  }

  // ── action panel ───────────────────────────────────────────────────────────
  showWaiting(nameHtml, pre = null) {
    const el = $('#hud-action', this.root);
    if (!el) return;
    this.actionState = null;
    this._heroTurn = false;
    this.waitInfo = (pre && typeof pre === 'object') ? pre : null;
    this.betweenSitOut = false; this.applySitControls();
    el.innerHTML = `<div class="act-wait"><span class="spinner"></span><span>Waiting for <b>${esc(nameHtml)}</b>…</span></div>`;
    if (this.waitInfo && this.waitInfo.canPre !== false) el.append(this.preRowEl());
  }

  /** G15: preselection row under the waiting spinner (Check/Fold · Call any · Call X). */
  preRowEl() {
    const info = this.waitInfo || {};
    const callAmt = Number(info.callAmount) || 0;
    const row = h('div', { class: 'pre-row', id: 'pre-row' });
    row.append(h('span', { class: 'pre-lbl', text: 'Pre-select' }));
    const opts = [['checkfold', 'Check/Fold'], ['callany', 'Call any']];
    if (callAmt > 0) opts.push(['call', `Call ${this.money(callAmt)}`]);
    const cur = this.preAction ? this.preAction.kind : null;
    for (const [kind] of opts) {
      const on = cur === kind;
      const lab = h('label', { class: 'pre-chk' + (on ? ' on' : '') });
      const cb = h('input', { type: 'checkbox', dataset: { pre: kind } });
      cb.checked = on;
      cb.addEventListener('change', () => {
        let next = null;
        if (cb.checked) next = { kind, amount: kind === 'call' ? callAmt : undefined };
        this.preAction = next;
        for (const o of opts) {
          const c = row.querySelector(`input[data-pre="${o[0]}"]`);
          if (c) c.checked = !!next && next.kind === o[0];
          const l = c && c.closest ? c.closest('label') : null;
          if (l) l.classList.toggle('on', !!next && next.kind === o[0]);
        }
        if (this.onPreAction) this.onPreAction(next);
      });
      lab.append(cb, document.createTextNode(opts.find((o) => o[0] === kind)[1]));
      row.append(lab);
    }
    return row;
  }

  /** F3: drop whatever the action panel shows (called when the next deal starts — no stale "Sit out" button). */
  clearAction() {
    const el = $('#hud-action', this.root);
    this.actionState = null;
    this._heroTurn = false;
    this.waitInfo = null;
    this.preAction = null;
    this.betweenSitOut = false;
    this.applySitControls();
    if (el) el.innerHTML = '';
  }

  /** F3: the "I'm back" bar above the result shows while sitting out, unless the between panel already carries it. */
  applySitControls() {
    const el = $('#hud-sitback', this.root);
    if (el) el.classList.toggle('hidden', !(this.sitOutOn && !this.betweenSitOut));
    const sb = $('#hud-sitout-btn', this.root);
    if (sb) { sb.textContent = this.sitOutOn ? "I'm back" : 'Sit out'; sb.classList.toggle('on', !!this.sitOutOn); }
  }

  /** F3: the persistent sit-out controls: the strip toggle ("Sit out" ↔ "I'm back") and the bar above the result. */
  setSitOut(on) {
    this.sitOutOn = !!on;
    this.applySitControls();
  }

  showBetween({ sitOut = false, text = 'Waiting for next hand…', breakInfo = null } = {}) {
    const el = $('#hud-action', this.root);
    if (!el) return;
    this.actionState = null;
    this._heroTurn = false;
    this.waitInfo = null;
    el.innerHTML = '';
    const wrap = h('div', { class: 'act-between' + (breakInfo ? ' is-break' : '') });
    wrap.append(h('div', { class: 'ab-txt', id: 'act-between-txt', html: sitOut ? `<b>You are sitting out.</b> The game goes on without you.` : esc(text) }));
    const btns = h('div', { class: 'ab-btns' });
    if (breakInfo) {
      const sk = h('button', { class: 'btn ghost', id: 'act-skipbreak', text: 'Skip break' });
      sk.addEventListener('click', () => { if (this.onSkipBreak) this.onSkipBreak(); });
      btns.append(sk);
    }
    const b = h('button', { class: 'btn ' + (sitOut ? 'primary' : 'ghost'), id: 'act-sitout', text: sitOut ? "I'm back" : 'Sit out' });
    b.addEventListener('click', () => { if (this.onSitOut) this.onSitOut(!sitOut); });
    btns.append(b);
    wrap.append(btns);
    el.append(wrap);
    this.betweenSitOut = !!sitOut;
    if (sitOut) this.sitOutOn = true;
    this.applySitControls();
  }

  /** F3: break overlay — visible between hands (result dismissed), with a live countdown and a Skip break button. */
  showBreak({ secs = 300, afterLevel = null } = {}) {
    this.breakEndsAt = Date.now() + Math.max(1, Number(secs) || 0) * 1000;
    this.showBetween({ sitOut: false, breakInfo: { secs, afterLevel }, text: `Break · ${fmtCountdown(secs)} — the next hand starts when the break ends.` });
  }
  updateBreak(secs) {
    const el = $('#act-between-txt', this.root);
    if (el) el.textContent = `Break · ${fmtCountdown(secs)} — the next hand starts when the break ends.`;
  }

  /**
   * Render the hero action controls for a legal-action object.
   * legal: {canFold, canCheck, canCall, callAmount, canRaise, minRaiseTo, maxRaiseTo, raiseUnit?}
   */
  showAction(legal, state) {
    const el = $('#hud-action', this.root);
    if (!el) return;
    const bb = (this.session && this.session.bb) ? this.session.bb() : 0.1;
    const canFold = !!legal.canFold;
    const step = Number(legal.raiseUnit) || Math.max(0.01, Math.min(1, bb / 2));
    // F4: shared helper — a missing hero stack falls back to the full call (no 0 / no all-in label); see actionAmounts
    const am = actionAmounts(legal, state);
    const { canCheck, canCall, canRaise, minTo, maxTo, callDue, callAmt, callIsAllIn, allInMax, canRaiseUsable } = am;
    const curBet = Number(state && state.currentBet) || 0;
    const pot = Number(state && state.pot) || 0;
    const street = String((state && state.street) || 'preflop');
    this.betweenSitOut = false; this.applySitControls();
    this.actionState = { legal, state, minTo: canRaiseUsable ? minTo : 0, maxTo: canRaiseUsable ? maxTo : 0, step, canRaiseUsable, canFold, canCheck, canCall, canCallAmt: callAmt, callDue, callIsAllIn, allInMax, curBet, pot, street, bb };
    this._heroTurn = true;
    this.waitInfo = null;
    this.preAction = null;          // G15: consumed by the session when the turn started

    el.innerHTML = '';
    const buttons = h('div', { class: 'act-buttons' });
    const foldBtn = h('button', { class: 'act-btn fold', id: 'act-fold' }, 'Fold', h('small', { text: 'F' }));
    const ccLabel = canCheck ? 'Check' : (canCall ? `Call ${this.money(callAmt)}` : 'Check');
    const ccBtn = h('button', { class: 'act-btn check' + (callIsAllIn ? ' allincall' : ''), id: 'act-check' }, ccLabel, h('small', { text: callIsAllIn ? 'all-in' : 'C' }));
    const raiseBtn = h('button', { class: 'act-btn raise', id: 'act-raise' });
    buttons.append(foldBtn, ccBtn, raiseBtn);
    foldBtn.disabled = !canFold;
    ccBtn.disabled = !(canCheck || canCall);
    raiseBtn.disabled = !canRaiseUsable;

    let slider = null, sliderVal = null, presetsEl = null, row = null;
    if (canRaiseUsable) {
      const init = this.roundTo(clamp(minTo, minTo, maxTo), step, minTo, maxTo);
      row = h('div', { class: 'act-slider-row' });
      slider = h('input', { type: 'range', id: 'act-slider', min: String(minTo), max: String(maxTo), step: String(step), value: String(init) });
      sliderVal = h('div', { class: 'act-slider-val', id: 'act-slider-val', text: this.money(init) });
      row.append(slider, sliderVal);
      presetsEl = h('div', { class: 'act-presets' });
      // G15: context-sensitive presets — preflop 2.5× / 3× / 4× / Pot, postflop ½ / ⅔ / ¾ Pot; Min, Max, All in
      const bettingLimit = !!(this.session && this.session.table && this.session.table.v && this.session.table.v.betting === 'limit');
      const presets = [['min', 'Min', () => minTo]];
      if (street === 'preflop') {
        presets.push(['x25', '2.5×', () => 2.5 * bb], ['x3', '3×', () => 3 * bb], ['x4', '4×', () => 4 * bb], ['pot', 'Pot', () => this.potRaise()]);
      } else {
        presets.push(['half', '½ Pot', () => this.fracPotRaise(0.5)], ['two3', '⅔ Pot', () => this.fracPotRaise(2 / 3)], ['three4', '¾ Pot', () => this.fracPotRaise(0.75)], ['pot', 'Pot', () => this.potRaise()]);
      }
      presets.push(['max', 'Max', () => maxTo]);
      if (!bettingLimit && allInMax) presets.push(['allin', 'All in', () => maxTo]);
      for (const [key, label, fn] of presets) {
        const b = h('button', { dataset: { preset: key }, text: label });
        b.addEventListener('click', () => {
          const v = this.roundTo(fn(), step, minTo, maxTo);
          slider.value = String(v);
          this.updateRaise();
        });
        presetsEl.append(b);
      }
      slider.addEventListener('input', () => this.updateRaise());
    }

    foldBtn.addEventListener('click', () => this.fireAction('fold'));
    ccBtn.addEventListener('click', () => this.fireAction(canCheck ? 'check' : 'call'));
    raiseBtn.addEventListener('click', () => { if (canRaiseUsable) this.fireAction('raise', Number(slider ? slider.value : minTo)); });

    el.append(buttons);
    if (slider) el.append(row);
    if (presetsEl) el.append(presetsEl);
    if (canRaiseUsable) this.updateRaise();
    // G3: the running clock above the buttons — "Time (30)" like the original action panel.
    const secs = this.session && this.session.heroDeadline ? Math.max(1, Math.ceil((this.session.heroDeadline - Date.now()) / 1000)) : 30;
    el.append(h('div', { class: 'act-time-row' }, h('div', { class: 'act-time', id: 'act-time', text: `Time (${Math.min(30, secs)})` })));
    el.append(h('div', { class: 'act-timer' }, h('div', { class: 'act-timer-bar', id: 'act-timer-bar' })));
    el.append(h('div', { class: 'act-kbd', html: '<b>F</b> fold &middot; <b>C</b> check / call &middot; <b>R</b> raise &middot; <b>Enter</b> confirm' }));
  }

  roundTo(v, step, minTo, maxTo) {
    let x = Number(v);
    if (!Number.isFinite(x)) x = minTo;
    if (step > 0) x = Math.round(x / step) * step;
    x = Math.round(x * 100) / 100;
    return clamp(x, minTo, maxTo);
  }

  fracPotRaise(frac) {
    const a = this.actionState; if (!a) return a ? a.minTo : 0;
    const call = a.canCall ? (Number(a.callDue) || 0) : 0;      // pot maths uses the full call due, not a short all-in call
    // raise-to = current bet + fraction × (pot after calling); the call amount must not be counted twice
    return a.curBet + frac * (a.pot + call);
  }
  halfPotRaise() {
    const a = this.actionState; if (!a) return a ? a.minTo : 0;
    const call = a.canCall ? (Number(a.callDue) || 0) : 0;
    return a.curBet + 0.5 * (a.pot + call);
  }
  potRaise() {
    const a = this.actionState; if (!a) return 0;
    const call = a.canCall ? (Number(a.callDue) || 0) : 0;
    return a.curBet + (a.pot + call);
  }

  updateRaise() {
    const a = this.actionState; if (!a) return;
    const slider = $('#act-slider', this.root);
    const valEl = $('#act-slider-val', this.root);
    const raiseBtn = $('#act-raise', this.root);
    if (!slider) return;
    let v = Number(slider.value);
    if (!Number.isFinite(v)) v = a.minTo;
    v = clamp(v, a.minTo, a.maxTo);
    const allIn = a.allInMax && Math.abs(v - a.maxTo) < 1e-6;
    if (valEl) valEl.textContent = this.money(v);
    if (raiseBtn) {
      raiseBtn.innerHTML = '';
      const isBet = !(Number(a.curBet) > 0);          // no outstanding bet on this street → "Bet", otherwise "Raise to"
      const lbl = allIn ? `All in ${this.money(v)}` : (isBet ? `Bet ${this.money(v)}` : `Raise to ${this.money(v)}`);
      raiseBtn.append(document.createTextNode(lbl), h('small', { text: 'R' }));
    }
  }

  fireAction(action, amount) {
    const a = this.actionState;
    if (!a || !this._heroTurn) return;
    if (action === 'fold' && !a.canFold) return;
    if (action === 'check' && !a.canCheck) return;
    if (action === 'call' && !a.canCall) return;
    if (action === 'raise' && !a.canRaiseUsable) return;
    if (action === 'raise') amount = clamp(Number(amount) || a.minTo, a.minTo, a.maxTo);
    this._heroTurn = false;
    if (this.onAction) this.onAction(action, amount);
  }

  setTimer(frac, low, secs = null) {
    const bar = $('#act-timer-bar', this.root);
    if (bar) {
      bar.style.transform = `scaleX(${clamp(frac, 0, 1)})`;
      bar.classList.toggle('low', !!low);
    }
    // G14: the hero's seat panel carries the same timer bar (the original shows it at the seat)
    const sb = this.root.querySelector ? this.root.querySelector('.sp[data-seat="0"] .sp-bar i') : null;
    if (sb) { sb.style.transform = `scaleX(${clamp(frac, 0, 1)})`; sb.classList.toggle('low', !!low); }
    if (secs != null) {
      const el = $('#act-time', this.root);
      if (el) el.textContent = `Time (${Math.max(0, Math.round(Number(secs) || 0))})`;
    }
  }

  /** Transient one-line notice above the action panel (eliminations, level changes, breaks). */
  showNotice(text, kind = 'info', ms = 3200) {
    const el = $('#hud-notice', this.root);
    if (!el) return;
    el.className = 'hud-notice ' + (kind || 'info');
    el.textContent = String(text || '');
    el.classList.add('show');
    clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => { try { el.classList.remove('show'); } catch (e) { /* ignore */ } }, Math.max(400, ms));
  }

  handleKey(e) {
    if (this.destroyed) return;
    const ae = document.activeElement;
    if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT')) return;
    if (document.querySelector('.modal-backdrop')) return;
    if (e.ctrlKey || e.altKey || e.metaKey) return;
    // G10: Show / Don't show — S shows, D / N / Esc keeps the cards hidden (never captured when not offered)
    if (this.resultChoice && this.resultChoice.pending) {
      const k0 = String(e.key || '').toLowerCase();
      if (k0 === 's') { e.preventDefault(); this.answerShow(true); return; }
      if (k0 === 'd' || k0 === 'n' || e.key === 'Escape') { e.preventDefault(); this.answerShow(false); return; }
    }
    if (!this._heroTurn || !this.actionState) return;
    const k = e.key.toLowerCase();
    if (k === 'f') { e.preventDefault(); this.fireAction('fold'); }
    else if (k === 'c') { e.preventDefault(); this.fireAction(this.actionState.canCheck ? 'check' : 'call'); }
    else if (k === 'r') {
      e.preventDefault();
      const slider = $('#act-slider', this.root);
      if (this.actionState.canRaiseUsable) this.fireAction('raise', slider ? Number(slider.value) : this.actionState.minTo);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const slider = $('#act-slider', this.root);
      if (this.actionState.canRaiseUsable && slider) this.fireAction('raise', Number(slider.value));
      else if (this.actionState.canCheck) this.fireAction('check');
      else if (this.actionState.canCall) this.fireAction('call');
    } else if (e.key === 'Escape') { this.closeEmotes(); this.closePop(); }
  }

  // ── G13: hand result panel (bottom centre, where the action buttons were) ──
  /**
   * model: { kind:'win'|'lose'|'folded'|'info', title, lines:[{key?, cls?, text}], winCards?, winBoard?,
   *          board?, hero:{cards, faceDown}, summary?, showChoice? }
   */
  showResult(model) {
    this.result = model || null;
    this.lastHandModel = model || null;
    this.resultChoice = null;
    const el = $('#hud-result', this.root);
    if (!el) return;
    this.root.classList.add('showing-result');
    el.innerHTML = '';
    el.className = 'hud-result ' + ((model && model.kind) || 'info');
    const m = model || {};
    el.append(h('div', { class: 'rs-title', id: 'rs-title', text: m.title || '' }));
    const body = h('div', { class: 'rs-body' });
    const lines = h('div', { class: 'rs-lines', id: 'rs-lines' });
    for (const ln of m.lines || []) lines.append(h('div', { class: 'rs-line ' + (ln.cls || ''), 'data-line': ln.key || '', text: ln.text }));
    if (m.lines && m.lines.length) body.append(lines);
    const cards = h('div', { class: 'rs-cards' });
    const winSet = new Set(m.winCards || []);
    if (m.winCards && m.winCards.length) {
      const row = h('div', { class: 'rs-row win5' });
      row.append(h('span', { class: 'rs-lbl', text: 'Winning five' }));
      for (const c of m.winCards) row.append(cardEl(c, 'sm'));
      cards.append(row);
    }
    if (m.hero && m.hero.cards && m.hero.cards.length) {
      const row = h('div', { class: 'rs-row own' });
      row.append(h('span', { class: 'rs-lbl', text: 'Your hand' }));
      for (const c of m.hero.cards) {
        if (m.hero.faceDown) { row.append(cardEl(null, 'sm')); continue; }
        const ce = cardEl(c, 'sm');
        // F3: cards that are not part of the winning five are clearly dimmed
        if (winSet.size && !winSet.has(c)) ce.classList.add('dim');
        row.append(ce);
      }
      cards.append(row);
    }
    if (m.board && m.board.length) {
      const row = h('div', { class: 'rs-row board' });
      row.append(h('span', { class: 'rs-lbl', text: 'Board' }));
      const hl = new Set(m.winBoard || []);
      for (const c of m.board) {
        const ce = cardEl(c, 'sm');
        if (hl.has(c)) ce.classList.add('win');
        else if (hl.size) ce.classList.add('dim');       // F3: unused board cards dimmed
        row.append(ce);
      }
      cards.append(row);
    }
    if (cards.children.length) body.append(cards);
    el.append(body);
    if (m.showChoice) {
      const ch = h('div', { class: 'rs-choice', id: 'rs-choice' });
      const bShow = h('button', { class: 'rs-btn show', id: 'rs-show' }, 'Show', h('small', { text: 'S' }));
      const bHide = h('button', { class: 'rs-btn hide', id: 'rs-hide' }, "Don't show", h('small', { text: 'D' }));
      bShow.addEventListener('click', () => this.answerShow(true));
      bHide.addEventListener('click', () => this.answerShow(false));
      ch.append(bShow, bHide);
      el.append(ch);
      this.resultChoice = { pending: true };
    }
    el.classList.remove('hidden');
    // F3: an open "Last hand" tab refreshes itself as soon as a new result arrives
    if (this.chatTab === 'last') this.renderLastHand();
  }

  hideResult() {
    this.result = null;
    this.resultChoice = null;
    const el = $('#hud-result', this.root);
    if (el) { el.classList.add('hidden'); el.innerHTML = ''; }
    this.root.classList.remove('showing-result');
  }

  /** Update one result line in place (the show line after the Show / Don't show decision). */
  setResultLine(key, text, cards = null) {
    const el = $('#hud-result', this.root);
    if (!el) return;
    const line = el.querySelector(`.rs-line[data-line="${key}"]`);
    if (!line) return;
    line.textContent = text;
    if (cards && cards.length) {
      const wrap = h('span', { class: 'cl-cards' });
      for (const c of cards) wrap.append(cardEl(c, 'sm'));
      line.append(wrap);
    }
  }

  /** The hero clicked Show / Don't show (or pressed S / D). */
  answerShow(show) {
    if (!this.resultChoice || !this.resultChoice.pending) return;
    this.resultChoice.pending = false;
    if (this.onShowChoice) this.onShowChoice(!!show);
  }

  /** Drop the choice buttons, rewrite the show line and turn the own cards face-up when shown. */
  resolveShowChoice(shown, cards = null) {
    this.resultChoice = null;
    const el = $('#hud-result', this.root);
    const ch = el && el.querySelector ? el.querySelector('#rs-choice') : null;
    if (ch) ch.remove();
    // F3: no second copy of the cards on the show line — the "Your hand" row turns face-up right below
    this.setResultLine('show', shown ? 'You show' : "You didn't show", null);
    if (shown && cards && cards.length && el) {
      const row = el.querySelector ? el.querySelector('.rs-row.own') : null;
      if (row) {
        row.innerHTML = '';
        row.append(h('span', { class: 'rs-lbl', text: 'Your hand' }));
        for (const c of cards) row.append(cardEl(c, 'sm'));
      }
      if (this.result && this.result.hero) this.result.hero.faceDown = false;
    }
  }

  // ── G14: per-seat overlay panels ───────────────────────────────────────────
  seatPanelEl(seat) {
    let sp = this.seatPanels.get(seat);
    if (sp && sp.el && sp.el.parentNode) return sp;
    const overlay = $('#seat-overlay', this.root);
    if (!overlay) return null;
    const el = h('div', { class: 'sp', dataset: { seat: String(seat) } });
    el.append(h('div', { class: 'sp-bar' }, h('i')));
    el.append(h('div', { class: 'sp-cards hidden' }));
    el.append(h('div', { class: 'sp-eq' }));
    el.append(h('div', { class: 'sp-action' }));
    overlay.append(el);
    sp = { el, seat, action: '', kind: '', eq: '', cards: null, timer: false, fadeTimer: null };
    this.seatPanels.set(seat, sp);
    this.positionSeatPanel(seat, sp);
    return sp;
  }

  refreshSeatPanel(sp) {
    const el = sp.el;
    const act = el.querySelector('.sp-action');
    if (act) { act.textContent = sp.action || ''; act.className = 'sp-action ' + (sp.kind || ''); }
    const eq = el.querySelector('.sp-eq');
    if (eq) eq.textContent = sp.eq || '';
    const cards = el.querySelector('.sp-cards');
    if (cards) {
      const sig = sp.cards ? sp.cards.join(',') : '';
      if (cards.dataset.sig !== sig) { cards.dataset.sig = sig; cards.innerHTML = ''; for (const c of (sp.cards || [])) cards.append(cardEl(c, 'xs')); }
      cards.classList.toggle('hidden', !(sp.cards && sp.cards.length));
    }
    el.classList.toggle('show', !!(sp.action || sp.eq || (sp.cards && sp.cards.length) || sp.timer));
    el.classList.toggle('winner', sp.kind === 'win');
    el.classList.toggle('folded', sp.kind === 'fold');
    el.classList.toggle('timing', !!sp.timer);         // F3: the CSS bar only shows with .timing on the panel
    if (el.classList.contains('show')) {
      // content changed → re-measure and place once (the rAF loop only follows camera moves afterwards)
      const sig = `${sp.action}|${sp.kind}|${sp.eq}|${sp.timer ? 1 : 0}|${sp.cards ? sp.cards.join(',') : ''}`;
      if (sig !== sp._sig) { sp._sig = sig; sp._box = null; this.positionSeatPanel(sp.seat, sp); }
      this.startSeatLoop();
    } else { sp._sig = ''; }
  }

  /** G14: temporary action word at a seat. sticky=true stays until replaced / cleared at the next deal. */
  seatAction(seat, text, { kind = 'act', sticky = true, ms = 0 } = {}) {
    const sp = this.seatPanelEl(Number(seat));
    if (!sp) return;
    sp.action = String(text || '');
    sp.kind = kind;
    clearTimeout(sp.fadeTimer);
    if (!sticky) {
      const txt = sp.action, kd = kind;
      sp.fadeTimer = setTimeout(() => { try { if (sp.action === txt && sp.kind === kd) { sp.action = ''; sp.kind = ''; this.refreshSeatPanel(sp); } } catch (e) { /* ignore */ } }, Math.max(200, ms || 2400));
    }
    this.refreshSeatPanel(sp);
  }

  /** G12: public win% per revealed seat ({seat: winPct}); sticky until the hand is over. */
  seatEquity(map) {
    const have = map || {};
    for (const [seat, sp] of this.seatPanels) {
      if (!(seat in have) && sp.eq) { sp.eq = ''; this.refreshSeatPanel(sp); }
    }
    for (const k of Object.keys(have)) {
      const sp = this.seatPanelEl(Number(k));
      if (!sp) continue;
      sp.eq = have[k] == null ? '' : `Win ${Math.round(Number(have[k]) || 0)}%`;
      this.refreshSeatPanel(sp);
    }
  }

  seatCards(seat, cards) {
    const sp = this.seatPanelEl(Number(seat));
    if (!sp) return;
    sp.cards = cards ? cards.slice() : null;
    this.refreshSeatPanel(sp);
  }

  seatTimer(seat, on) {
    const sp = this.seatPanelEl(Number(seat));
    if (!sp) return;
    sp.timer = !!on;
    this.refreshSeatPanel(sp);
  }

  clearSeatPanels() {
    for (const [, sp] of this.seatPanels) {
      clearTimeout(sp.fadeTimer);
      sp.action = ''; sp.kind = ''; sp.eq = ''; sp.cards = null; sp.timer = false;
      this.refreshSeatPanel(sp);
    }
  }
  /** Seats with any visible panel (harness / tests). */
  visibleSeatPanels() {
    const out = [];
    for (const [seat, sp] of this.seatPanels) if (sp.el && sp.el.classList.contains('show')) out.push(seat);
    return out;
  }

  // ── banner ────────────────────────────────────────────────────────────────
  showBanner({ text = '', sub = '', kind = 'info', hands = [], duration = 4200 } = {}) {
    const el = $('#hud-banner', this.root);
    if (!el) return;
    el.classList.remove('win', 'lose', 'info');
    el.classList.add(kind);
    const t = $('#bn-title', el); if (t) t.textContent = text;
    const s = $('#bn-sub', el); if (s) s.textContent = sub || '';
    const handsEl = $('#banner-hands', el);
    if (handsEl) {
      handsEl.innerHTML = '';
      for (const hd of hands) {
        const row = h('div', { class: 'bhand' + (hd.win ? ' win' : '') });
        row.append(h('span', { class: 'bh-name', text: hd.name }));
        const cards = h('span', { class: 'bh-cards' });
        for (const c of hd.cards || []) cards.append(cardEl(c, 'sm'));
        row.append(cards);
        if (hd.handName) row.append(h('span', { class: 'bh-hand', text: hd.handName }));
        handsEl.append(row);
      }
    }
    el.classList.add('show');
    clearTimeout(this.bannerTimer);
    this.bannerTimer = setTimeout(() => this.hideBanner(), duration);
    this.bannerKind = kind;
    this.bannerAt = Date.now();
  }

  hideBanner() {
    const el = $('#hud-banner', this.root);
    if (el) el.classList.remove('show');
    clearTimeout(this.bannerTimer);
  }

  // ── chat / hand history ───────────────────────────────────────────────────
  switchChatTab(tab) {
    if (tab === 'history') tab = 'actions';              // older callers/tests
    if (!['chat', 'last', 'actions'].includes(tab)) tab = 'chat';
    $$('.chat-tab', this.root).forEach((b) => b.classList.toggle('on', b.dataset.ct === tab));
    const cl = $('#chat-log', this.root); const ll = $('#last-log', this.root); const hl = $('#hh-log', this.root);
    if (cl) cl.classList.toggle('hidden', tab !== 'chat');
    if (ll) ll.classList.toggle('hidden', tab !== 'last');
    if (hl) hl.classList.toggle('hidden', tab !== 'actions');
    if (tab === 'last') this.renderLastHand();
    const log = tab === 'chat' ? cl : tab === 'last' ? ll : hl;
    if (log) log.scrollTop = tab === 'last' ? 0 : log.scrollHeight;   // last hand reads from the top
    this.chatTab = tab;
  }

  /** G16: chat line; optional `cards` renders compact mini cards after the text (e.g. Dealing Flop [3 cards]). */
  chatLine(kind, who, text, cards = null) {
    const log = $('#chat-log', this.root);
    if (!log) return;
    const line = h('div', { class: 'cl-line ' + (kind || 'sys') });
    if (who) line.append(h('span', { class: 'who', text: kind === 'act' ? who : who + ':' }));
    line.append(document.createTextNode((kind === 'act' ? ' ' : ' ') + String(text == null ? '' : text)));
    if (cards && cards.length) {
      const wrap = h('span', { class: 'cl-cards' });
      for (const c of cards) wrap.append(cardEl(c, 'xs'));
      line.append(wrap);
    }
    log.append(line);
    while (log.children.length > 120) log.firstChild.remove();
    log.scrollTop = log.scrollHeight;
  }

  /** G16: "Last hand" tab — rendered from the same result model as the result panel. */
  setLastHand(model) {
    this.lastHandModel = model || null;
    if (this.chatTab === 'last') this.renderLastHand();
  }

  renderLastHand() {
    const el = $('#last-log', this.root);
    if (!el) return;
    el.innerHTML = '';
    const m = this.lastHandModel;
    if (!m) { el.append(h('div', { class: 'hl-empty', text: 'No hand yet.' })); return; }
    const box = h('div', { class: 'hl-card' });
    box.append(h('div', { class: 'hl-title ' + (m.kind || ''), text: m.title || '' }));
    for (const ln of m.lines || []) box.append(h('div', { class: 'hl-line ' + (ln.cls || ''), text: ln.text }));
    if (m.board && m.board.length) {
      const row = h('div', { class: 'hl-row' });
      row.append(h('span', { class: 'hl-lbl', text: 'Board' }));
      for (const c of m.board) row.append(cardEl(c, 'sm'));
      box.append(row);
    }
    if (m.hero && m.hero.cards && m.hero.cards.length) {
      const row = h('div', { class: 'hl-row' });
      row.append(h('span', { class: 'hl-lbl', text: 'Your cards' }));
      for (const c of m.hero.cards) row.append(m.hero.faceDown ? cardEl(null, 'sm') : cardEl(c, 'sm'));
      box.append(row);
    }
    if (m.summary) box.append(h('div', { class: 'hl-sum', text: m.summary }));
    el.append(box);
  }

  clearChat() {
    const log = $('#chat-log', this.root); if (log) log.innerHTML = '';
    const hl = $('#hh-log', this.root); if (hl) hl.innerHTML = '';
  }

  handHistoryLine(html) {
    const log = $('#hh-log', this.root);
    if (!log) return;
    log.append(h('div', { class: 'hl', html }));
    while (log.children.length > 80) log.firstChild.remove();
    log.scrollTop = log.scrollHeight;
  }

  sendChat() {
    const input = $('#chat-input', this.root);
    if (!input) return;
    const text = (input.value || '').trim().slice(0, 120);
    input.value = '';
    if (!text) return;
    if (this.onChat) this.onChat(text);
    input.blur();
  }

  toggleEmotes() {
    const g = $('#emote-grid', this.root);
    if (!g) return;
    g.classList.toggle('hidden');
    if (!g.classList.contains('hidden')) this.refreshEmoteTo();
    else this.emoteTarget = '';
  }
  closeEmotes() {
    const g = $('#emote-grid', this.root);
    if (g) g.classList.add('hidden');
    this.emoteTarget = '';
  }

  /**
   * Recipient row for the social emotes: "Auto" (the winner for Applaud/Thanks) plus every other occupied seat.
   * Only social emotes (Applaud, Thanks, Good call/fold/luck, Bad luck) carry the target to the table.
   */
  refreshEmoteTo() {
    const row = $('#emote-to', this.root);
    if (!row) return;
    row.innerHTML = '';
    row.append(h('span', { class: 'eto-lbl', text: 'To' }));
    const mk = (val, label, title) => {
      const b = h('button', { class: 'eto-chip' + ((this.emoteTarget == null ? '' : String(this.emoteTarget)) === String(val) ? ' on' : ''), title: title || label, text: label });
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        this.emoteTarget = val === '' ? '' : String(val);
        this.refreshEmoteTo();
      });
      return b;
    };
    row.append(mk('', 'Auto (winner)', 'Applaud / Thanks go to the winner; other emotes to the whole table'));
    for (const p of (this.players || [])) {
      if (p.isHero || p.out || p.seat === 0) continue;
      const nm = String(p.name || ('Seat ' + (p.seat + 1)));
      row.append(mk(p.seat, (p.seat + 1) + ' · ' + nm, nm));
    }
  }

  /** Programmatic target selection (harness / keyboard): seat number or ''. */
  setEmoteTarget(seat) {
    this.emoteTarget = (seat === '' || seat == null) ? '' : String(seat);
    this.refreshEmoteTo();
  }

  // ── popovers ──────────────────────────────────────────────────────────────
  closePop() {
    if (this.pop) { this.pop.remove(); this.pop = null; }
    const ib = $('#hud-interface-btn', this.root); if (ib) ib.classList.remove('on');
    const cb = $('#hud-camera-btn', this.root); if (cb) cb.classList.remove('on');
  }

  toggleInterfacePop() {
    const wasInterface = this.pop && this.pop.dataset.kind === 'interface';
    this.closePop();
    if (wasInterface) return;
    const pop = h('div', { class: 'hud-pop', dataset: { kind: 'interface' }, style: { left: '0.5rem' } });
    pop.append(h('h5', { text: 'Show / hide' }));
    for (const [key, label] of [['info', 'Table info'], ['players', 'Player list'], ['chat', 'Chat & history']]) {
      const lab = h('label', { class: 'pop-check' });
      const cb = h('input', { type: 'checkbox' });
      cb.checked = !!this.vis[key];
      cb.addEventListener('change', () => {
        this.vis[key] = cb.checked;
        this.applyVisibility();
        if (this.onInterface) this.onInterface(key, cb.checked);
      });
      lab.append(cb, document.createTextNode(label));
      pop.append(lab);
    }
    this.root.append(pop);
    this.pop = pop;
    const ib = $('#hud-interface-btn', this.root); if (ib) ib.classList.add('on');
  }

  applyVisibility() {
    const info = $('#hud-info', this.root); if (info) info.classList.toggle('hidden', !this.vis.info);
    const pl = $('#hud-players', this.root); if (pl) pl.classList.toggle('hidden', !this.vis.players);
    const ch = $('#hud-chat', this.root); if (ch) ch.classList.toggle('hidden', !this.vis.chat);
  }

  toggleCameraPop() {
    const wasCamera = this.pop && this.pop.dataset.kind === 'camera';
    this.closePop();
    if (wasCamera) return;
    const pop = h('div', { class: 'hud-pop', dataset: { kind: 'camera' }, style: { left: '7rem' } });
    pop.append(h('h5', { text: 'Camera angle' }));
    for (const p of CAMERA_PRESETS) {
      const b = h('button', { class: 'pop-item' + (this.camera === p.id ? ' on' : ''), text: p.label });
      b.addEventListener('click', () => {
        this.camera = p.id;
        this.closePop();
        if (this.onCamera) this.onCamera(p.id);
      });
      pop.append(b);
    }
    pop.append(h('div', { class: 'pop-sep' }));
    const lab = h('label', { class: 'pop-check' });
    const cb = h('input', { type: 'checkbox' });
    cb.checked = !!(store.settings && store.settings.dynamicCamera);
    cb.addEventListener('change', () => { if (this.onDynamicCamera) this.onDynamicCamera(cb.checked); });
    lab.append(cb, document.createTextNode('Dynamic camera'));
    pop.append(lab);
    this.root.append(pop);
    this.pop = pop;
    const cbtn = $('#hud-camera-btn', this.root); if (cbtn) cbtn.classList.add('on');
  }
}
