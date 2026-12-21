// PKR — MY PKR screen: player card, statistics, last 30 hands.
import { store, on, emit, getBankroll } from '../store.js';
import { $, h, esc, fmtMoney, fmtMoney2, fmtSigned, fmtSignedChips, fmtNum, fmtTime, fmtDate, flagBadge, cardEl, nextFrame, toast } from './widgets.js';
import { avatarSVG } from './avatarArt.js';
import { legacyViewOf } from './lookCatalog.js';
import { VARIANT_INFO } from './lobbyData.js';

let bound = false;

export function initMyPkr() {
  if (bound) return;
  bound = true;
  const edit = $('#mp-edit-avatar'); if (edit) edit.addEventListener('click', () => emit('navigate', 'avatar'));
  const lobby = $('#mp-to-lobby'); if (lobby) lobby.addEventListener('click', () => emit('navigate', 'lobby'));
  on('profile', () => { if (store.screen === 'mypkr') refreshMyPkr(); });
  on('bankroll', () => { if (store.screen === 'mypkr') refreshMyPkr(); });
  on('hands', () => { if (store.screen === 'mypkr') refreshMyPkr(); });
}

function pct(a, b) { return b > 0 ? Math.round((a / b) * 100) + '%' : '0%'; }

function statTile(label, value, cls = '', sub = '') {
  return h('div', { class: 'stat' },
    h('small', { text: label }),
    h('b', { class: cls }, value, sub ? h('sub', { text: ' ' + sub }) : null));
}

export function refreshMyPkr() {
  const p = store.profile;
  if (!p) return;
  const st = p.stats || {};
  const av = $('#mp-avatar');
  if (av) av.innerHTML = avatarSVG(legacyViewOf(p.avatar));
  const flag = $('#mp-flag'); if (flag) flag.innerHTML = flagBadge(p.flag);
  const nm = $('#mp-name'); if (nm) nm.textContent = p.name;
  const since = $('#mp-since'); if (since) since.textContent = 'Member since ' + fmtDate(p.createdAt);
  const br = $('#mp-bankroll'); if (br) br.textContent = fmtMoney2(getBankroll());
  const pts = $('#mp-points'); if (pts) pts.textContent = fmtNum(p.points);
  const best = $('#mp-besthand'); if (best) best.textContent = st.bestHand || 'No showdown won yet';

  const grid = $('#mp-stats');
  if (grid) {
    grid.innerHTML = '';
    grid.append(
      statTile('Hands played', fmtNum(st.handsPlayed)),
      statTile('Hands won', fmtNum(st.handsWon), 'green'),
      statTile('Win rate', pct(st.handsWon, st.handsPlayed), '', 'of hands'),
      statTile('Showdowns won', fmtNum(st.showdownsWon)),
      // F3: cash pots are money; tournament pots are chips (no $, no fractions)
      statTile('Biggest pot', Number(st.biggestPot) > 0 ? fmtMoney(st.biggestPot) : (Number(st.biggestPotChips) > 0 ? fmtNum(Math.round(st.biggestPotChips)) + ' chips' : '—'), 'gold'),
      statTile('Sit & Go played', fmtNum(st.sngPlayed)),
      statTile('Sit & Go won', fmtNum(st.sngWon), 'gold'),
      statTile('Tournaments played', fmtNum(st.mttPlayed)),
      statTile('Tournaments won', fmtNum(st.mttWon), 'gold'),
      statTile('Best MTT finish', st.mttBest ? '#' + st.mttBest : '—', st.mttBest === 1 ? 'gold' : ''),
    );
  }

  // last 30 hands (most recent first)
  const hands = (store.hands || []).slice(-30).reverse();
  const count = $('#mp-hands-count'); if (count) count.textContent = `${store.hands.length} recorded`;
  const body = $('#mp-hands');
  if (body) {
    body.innerHTML = '';
    if (!hands.length) {
      body.append(h('div', { class: 'hh-empty', text: 'No hands played yet. Join a table in the lobby and your hand history will appear here.' }));
    }
    for (const e of hands) {
      const delta = Number(e.heroDelta) || 0;
      const cls = delta > 0.004 ? 'r-win' : (delta < -0.004 ? 'r-loss' : 'r-even');
      const chipMode = e.mode === 'chips' || !!e.chips;      // F3: tournament hands in chips (no $, no fractions)
      const row = h('div', { class: 'hh-row' });
      row.append(
        h('span', { text: fmtTime(e.ts) }),
        h('span', { text: e.table || '—' }),
        h('span', { text: (VARIANT_INFO[e.variant] && VARIANT_INFO[e.variant].short) || e.variant || '—' }),
        h('span', { text: e.stakes || '—' }),
        h('span', { class: cls, text: chipMode ? fmtSignedChips(delta) : fmtSigned(delta) }),
        h('span', { class: 'hh-cards' }, ...(e.heroCards || []).map((c) => cardEl(c, 'sm'))),
        h('span', { class: 'hh-cards' }, ...(e.board || []).map((c) => cardEl(c, 'sm'))),
      );
      if (e.summary) row.title = e.summary;
      body.append(row);
    }
  }
}

export async function showMyPkr() {
  refreshMyPkr();
  await nextFrame(1);
}

export function myPkrButton(label) { return h('button', { class: 'btn ghost small', text: label }); }
