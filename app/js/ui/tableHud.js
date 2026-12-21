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
    this.root.innerHTML = '';
    this.build();
    this.bindGlobal();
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

      <div class="hud-chat" id="hud-chat">
        <div class="chat-tabs">
          <button class="chat-tab on" data-ct="chat">Chat</button>
          <button class="chat-tab" data-ct="history">Hand History</button>
        </div>
        <div class="chat-log" id="chat-log"></div>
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
  }

  destroy() {
    this.destroyed = true;
    document.removeEventListener('keydown', this._onKey);
    document.removeEventListener('mousedown', this._onDocClick);
    clearTimeout(this.bannerTimer);
    cancelAnimationFrame(this.timerRaf);
    this.root.innerHTML = '';
  }

  // ── header / info ──────────────────────────────────────────────────────────
  setKind(kind) {
    this.kind = kind;
    const add = $('#hud-addchips', this.root);
    if (add) add.classList.toggle('hidden', kind !== 'cash');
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
  showWaiting(nameHtml) {
    const el = $('#hud-action', this.root);
    if (!el) return;
    this.actionState = null;
    this._heroTurn = false;
    el.innerHTML = `<div class="act-wait"><span class="spinner"></span><span>Waiting for <b>${nameHtml}</b>…</span></div>`;
  }

  showBetween({ sitOut = false, text = 'Waiting for next hand…' } = {}) {
    const el = $('#hud-action', this.root);
    if (!el) return;
    this.actionState = null;
    this._heroTurn = false;
    el.innerHTML = '';
    const wrap = h('div', { class: 'act-between' });
    wrap.append(h('div', { class: 'ab-txt', html: sitOut ? `<b>You are sitting out.</b> The game goes on without you.` : esc(text) }));
    const btns = h('div', { class: 'ab-btns' });
    const b = h('button', { class: 'btn ' + (sitOut ? 'primary' : 'ghost'), id: 'act-sitout', text: sitOut ? "I'm back" : 'Sit out' });
    b.addEventListener('click', () => { if (this.onSitOut) this.onSitOut(!sitOut); });
    btns.append(b);
    wrap.append(btns);
    el.append(wrap);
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
    const canCheck = !!legal.canCheck;
    const canCall = !!legal.canCall;
    const canRaise = !!legal.canRaise;
    const minTo = Number(legal.minRaiseTo);
    const maxTo = Number(legal.maxRaiseTo);
    const step = Number(legal.raiseUnit) || Math.max(0.01, Math.min(1, bb / 2));
    const callAmt = Number(legal.callAmount) || 0;
    const curBet = Number(state && state.currentBet) || 0;
    const pot = Number(state && state.pot) || 0;
    const canRaiseUsable = canRaise && Number.isFinite(minTo) && Number.isFinite(maxTo) && maxTo >= minTo && maxTo > 0;
    this.actionState = { legal, state, minTo: canRaiseUsable ? minTo : 0, maxTo: canRaiseUsable ? maxTo : 0, step, canRaiseUsable, canFold, canCheck, canCall, canCallAmt: callAmt, curBet, pot };
    this._heroTurn = true;

    el.innerHTML = '';
    const buttons = h('div', { class: 'act-buttons' });
    const foldBtn = h('button', { class: 'act-btn fold', id: 'act-fold' }, 'Fold', h('small', { text: 'F' }));
    const ccLabel = canCheck ? 'Check' : (canCall ? `Call ${this.money(callAmt)}` : 'Check');
    const ccBtn = h('button', { class: 'act-btn check', id: 'act-check' }, ccLabel, h('small', { text: 'C' }));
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
      const presets = [
        ['min', 'Min', () => minTo],
        ['half', '½ Pot', () => this.halfPotRaise()],
        ['pot', 'Pot', () => this.potRaise()],
        ['max', 'Max', () => maxTo],
      ];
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

  halfPotRaise() {
    const a = this.actionState; if (!a) return a ? a.minTo : 0;
    const call = a.canCall ? a.canCallAmt : 0;
    // raise-to = current bet + fraction × (pot after calling); the call amount must not be counted twice
    return a.curBet + 0.5 * (a.pot + call);
  }
  potRaise() {
    const a = this.actionState; if (!a) return 0;
    const call = a.canCall ? a.canCallAmt : 0;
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
    const allIn = Math.abs(v - a.maxTo) < 1e-6;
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
    if (!this._heroTurn || !this.actionState) return;
    const ae = document.activeElement;
    if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT')) return;
    if (document.querySelector('.modal-backdrop')) return;
    if (e.ctrlKey || e.altKey || e.metaKey) return;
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
    $$('.chat-tab', this.root).forEach((b) => b.classList.toggle('on', b.dataset.ct === tab));
    const cl = $('#chat-log', this.root); const hl = $('#hh-log', this.root);
    if (cl) cl.classList.toggle('hidden', tab !== 'chat');
    if (hl) hl.classList.toggle('hidden', tab !== 'history');
    const log = tab === 'chat' ? cl : hl;
    if (log) log.scrollTop = log.scrollHeight;
    this.chatTab = tab;
  }

  chatLine(kind, who, text) {
    const log = $('#chat-log', this.root);
    if (!log) return;
    const line = h('div', { class: 'cl-line ' + (kind || 'sys') });
    if (who) line.append(h('span', { class: 'who', text: kind === 'act' ? who : who + ':' }));
    line.append(document.createTextNode((kind === 'act' ? ' ' : ' ') + text));
    log.append(line);
    while (log.children.length > 120) log.firstChild.remove();
    log.scrollTop = log.scrollHeight;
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
