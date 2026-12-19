// PKR — welcome / profile creation (first run)
import { store, createProfile, saveProfile, emit, log } from '../store.js';
import { $, h, flagEmoji, toast } from './widgets.js';
import { COUNTRIES } from './lobbyData.js';

let bound = false;

export function initWelcome() {
  const sel = $('#welcome-flag');
  if (sel && !sel.options.length) {
    for (const c of COUNTRIES) {
      const o = document.createElement('option');
      o.value = c.code;
      o.textContent = `${flagEmoji(c.code)}  ${c.name}`;
      sel.append(o);
    }
    sel.value = 'gb';
  }
  if (bound) return;
  bound = true;
  const input = $('#welcome-name');
  const btn = $('#welcome-create');
  if (btn) btn.addEventListener('click', submit);
  if (input) {
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
    input.addEventListener('input', () => { const m = $('#welcome-msg'); if (m) { m.textContent = ''; m.classList.remove('ok'); } });
  }
}

function submit() {
  const input = $('#welcome-name');
  const msg = $('#welcome-msg');
  const sel = $('#welcome-flag');
  let name = (input && input.value ? input.value : '').trim().replace(/\s+/g, ' ');
  if (name.length < 2) {
    if (msg) { msg.classList.remove('ok'); msg.textContent = 'Please choose a nickname of at least 2 characters.'; }
    if (input) input.focus();
    return;
  }
  if (!/^[A-Za-z0-9 _.\-]+$/.test(name)) {
    if (msg) { msg.classList.remove('ok'); msg.textContent = 'Nicknames can only use letters, numbers, spaces, _ . -'; }
    return;
  }
  if (name.length > 16) name = name.slice(0, 16);
  const flag = (sel && sel.value) || 'gb';
  store.profile = createProfile(name, flag);
  store.hasProfile = true;
  saveProfile();
  log('profile created: ' + name + ' (' + flag + ')');
  if (msg) { msg.classList.add('ok'); msg.textContent = 'Welcome, ' + name + '!'; }
  emit('profile-created', store.profile);
}

/** Reset the welcome form (called before showing the screen). */
export function resetWelcome() {
  const m = $('#welcome-msg'); if (m) { m.textContent = ''; m.classList.remove('ok'); }
  const input = $('#welcome-name'); if (input) { input.value = ''; }
}
