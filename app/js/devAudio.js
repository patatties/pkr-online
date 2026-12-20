// PKR — dev page driver for the audio engine (dev-audio.html)
// Test mode (--test): exercises every PKRAudio call on a muted and an unmuted instance,
// logs AUDIO-TEST lines via pkrAPI.log, captures work/audio-shots/audio-dev-check.png, quits.
// Manual mode: interactive soundboard (unlocks audio on first click).
import { PKRAudio, SFX_NAMES } from './audio/audio.js';
import { chipMovePlan, scheduleChipMove, chipRmsTarget, chipMoveDuration } from './audio/chipsynth.js';

const info = await window.pkrAPI.info();
const $ = (s) => document.querySelector(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ROOMS = ['apartment', 'lounge', 'casino'];
const results = [];
const winErrors = [];
let passed = 0;
let failed = 0;

window.addEventListener('error', (e) => winErrors.push(String(e.message || e.error || e)));
window.addEventListener('unhandledrejection', (e) => winErrors.push('unhandledrejection: ' + String(e.reason)));

function logLine(msg) {
  try { window.pkrAPI.log(msg); } catch (_) { /* ignore */ }
}

function record(name, ok, detail = '') {
  ok = !!ok;
  if (ok) passed++; else failed++;
  results.push({ name, ok, detail });
  logLine(`AUDIO-TEST ${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
  renderResults();
  return ok;
}

function renderResults() {
  const el = $('#results');
  if (!el) return;
  el.innerHTML = results.map((r) =>
    `<div class="row ${r.ok ? 'ok' : 'bad'}"><span class="mark">${r.ok ? '✓' : '✗'}</span>` +
    `<span class="nm">${esc(r.name)}</span><span class="dt">${esc(r.detail)}</span></div>`).join('');
  const sp = $('#sumPass'), sf = $('#sumFail'), st = $('#sumTotal'), sn = $('#sumNote');
  if (sp) sp.textContent = passed;
  if (sf) sf.textContent = failed;
  if (st) st.textContent = results.length;
  if (sn) sn.textContent = results.length ? (failed ? 'see failing rows below' : 'all checks green on the real module') : '';
  const badge = $('#badge');
  if (badge) {
    badge.textContent = failed ? `FAIL ${failed}` : (results.length ? `PASS ${passed}` : 'RUNNING');
    badge.className = 'badge ' + (failed ? 'bad' : (results.length ? 'ok' : ''));
  }
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function makeButton(parent, label, onClick, cls = '') {
  const b = document.createElement('button');
  b.className = 'btn ' + cls;
  b.textContent = label;
  b.addEventListener('click', onClick);
  parent.appendChild(b);
  return b;
}

// ------------------------------------------------------------------ automated suite (test mode)
async function runSuite() {
  logLine('AUDIO-TEST start ' + JSON.stringify({ version: info.version, isTest: info.isTest, mute: info.mute, electron: info.electron }));
  record('info', true, `v${info.version} electron ${info.electron} test=${info.isTest} mute=${info.mute}`);

  // ---------- 1) muted instance ----------
  const m = new PKRAudio({ muted: true });
  record('muted/ctor', m.muted === true, 'muted=true');
  let r;
  try { r = await m.unlock(); } catch (e) { r = 'threw ' + e; }
  const dm0 = m.getDebugInfo();
  record('muted/unlock', typeof r === 'boolean' && (dm0.hasContext === false || dm0.masterGain === 0),
    `unlock()=${r} ctx=${dm0.state} masterGain=${dm0.masterGain}`);
  record('muted/masterGain-is-zero', dm0.masterGain === 0 || dm0.masterGain === null, 'masterGain=' + dm0.masterGain);

  m.setVolumes({ master: 0.7, sfx: 0.8, music: 0.5 });
  let mutedPlays = 0, mutedPlayThrows = 0;
  for (const name of SFX_NAMES) {
    try { if (m.play(name) === false) mutedPlays++; } catch (_) { mutedPlayThrows++; }
  }
  record('muted/play x' + SFX_NAMES.length, mutedPlays === SFX_NAMES.length && mutedPlayThrows === 0,
    `${mutedPlays}/${SFX_NAMES.length} returned false, ${mutedPlayThrows} threw, playCount=${m.playCount}`);

  // ambient while muted (graph is built, master gain 0 -> silent)
  for (const room of ROOMS) {
    const okStart = m.startAmbient(room);
    await sleep(280);
    const d = m.getDebugInfo();
    record(`muted/ambient ${room}`, okStart === true && d.ambient === room && d.ambientNodes >= 8 && d.masterGain === 0,
      `active=${d.ambient} nodes=${d.ambientNodes} masterGain=${d.masterGain}`);
    m.stopAmbient();
    await sleep(120);
    record(`muted/ambient ${room} stop`, m.getDebugInfo().ambient === null, 'active=' + m.getDebugInfo().ambient);
  }
  // music while muted
  const okML = m.startMusic('lobby');
  await sleep(900);
  let d = m.getDebugInfo();
  record('muted/music lobby', okML === true && d.music === 'lobby' && d.musicStep > 0 && d.masterGain === 0,
    `active=${d.music} step=${d.musicStep} timer=${d.timer} masterGain=${d.masterGain}`);
  m.stopMusic();
  await sleep(150);
  record('muted/music lobby stop', m.getDebugInfo().music === null, 'active=' + m.getDebugInfo().music);
  m.startMusic('table');
  await sleep(350);
  d = m.getDebugInfo();
  record('muted/music table', d.music === 'table' && d.musicStep > 0, `active=${d.music} step=${d.musicStep}`);
  m.stopMusic();
  await sleep(150);
  record('muted/music table stop + timer off', m.getDebugInfo().music === null && m.getDebugInfo().timer === false,
    `music=${m.getDebugInfo().music} timer=${m.getDebugInfo().timer}`);

  // mute toggle on the muted instance (nothing playing now -> no audible risk)
  m.setVolumes({ master: 0.6, sfx: 0.8, music: 0.5 });
  m.setMuted(false);
  await sleep(120);
  const up = m.getDebugInfo().masterGain;
  m.setMuted(true);
  await sleep(120);
  const down = m.getDebugInfo().masterGain;
  record('muted/setMuted toggle', Math.abs(up - 0.6) < 0.02 && down === 0, `unmuted masterGain=${up} remuted masterGain=${down}`);

  // voices while muted: no fetch, no decode, no playback, no errors (m is muted again here)
  let mvLoad = null, mvDealer = null, mvPlayer = null, mvPreview = null, mvThrew = false;
  try {
    mvLoad = await m.loadVoices();
    mvDealer = m.dealerVoice('d_flop');
    mvPlayer = m.playerVoice('m1', 'check');
    mvPreview = m.previewVoice('f4');
    m.stopVoices();
  } catch (_) { mvThrew = true; }
  await sleep(200);
  const mvd = m.getDebugInfo().voices;
  record('muted/voices silent no-op', mvLoad === false && mvDealer === false && mvPlayer === false && mvPreview === false && !mvThrew
    && mvd.loaded === false && mvd.decoded === 0 && mvd.buffered === 0 && mvd.pending === 0 && mvd.active === 0
    && m.voiceLog.length === 0 && m.listVoices().length === 0,
    `loadVoices()=${mvLoad} dealer=${mvDealer} player=${mvPlayer} preview=${mvPreview} loaded=${mvd.loaded} decoded=${mvd.decoded} buffered=${mvd.buffered} voiceLog=${m.voiceLog.length}`);
  let mc1 = null, mc2 = null, mc3 = null, mc4 = null, mc5 = null, mcThrew = false;
  try {
    mc1 = m.playChips(10);
    mc2 = m.play('chip');
    mc3 = m.play('chips_win');
    m.playChips(2, { variant: 'b' });
    mc4 = m.playChips(100, { duration: 0.9 });
    mc5 = m.playChips(1000);
  } catch (_) { mcThrew = true; }
  await sleep(150);
  const mcd = m.getDebugInfo().chips;
  record('muted/chips silent no-op', mc1 === false && mc2 === false && mc3 === false && mc4 === false && mc5 === false && !mcThrew
    && mcd.buffered === 0 && mcd.pending === 0 && mcd.active === 0 && mcd.played === 0 && mcd.dynPlayed === 0 && mcd.grains === 0
    && mcd.grainsFailed === 0 && m.chipLog.length === 0,
    `playChips(10)=${mc1} play('chip')=${mc2} play('chips_win')=${mc3} dyn=${mc4}/${mc5} buffered=${mcd.buffered} grains=${mcd.grains} played=${mcd.played} chipLog=${m.chipLog.length}`);
  record('muted/no errors', m.errors.length === 0 && m.playCount === 0,
    `errors=${m.errors.length}${m.lastError ? ' last=' + m.lastError : ''}`);

  // ---------- 2) unmuted instance (graph creation, inaudible test sink: volume 0.001) ----------
  const u = new PKRAudio({ muted: false });
  let unlockOk = false;
  try { unlockOk = await u.unlock(); } catch (e) { record('live/unlock threw', false, String(e)); }
  d = u.getDebugInfo();
  record('live/unlock', d.hasContext === true && d.available === true && u.muted === false,
    `unlock()=${unlockOk} ctx=${d.state} hasContext=${d.hasContext} masterGain=${d.masterGain}`);

  // set the test sink BEFORE making any sound: master 0.001 x sfx 0.001 = 1e-6 (~ -120 dB, inaudible)
  u.setVolumes({ master: 0.001, sfx: 0.001, music: 0.001 });
  await sleep(120);
  d = u.getDebugInfo();
  record('live/setVolumes (test sink)', Math.abs(d.masterGain - 0.001) < 0.0004 && d.volumes.master === 0.001,
    `masterGain=${d.masterGain} volumes=${JSON.stringify(d.volumes)}`);

  let liveOk = 0, liveBad = [];
  for (const name of SFX_NAMES) {
    let ok = false;
    try { ok = u.play(name) === true; } catch (e) { liveBad.push(name + ':threw'); }
    if (ok) liveOk++; else if (!liveBad.some((x) => x.startsWith(name + ':'))) liveBad.push(name + ':false');
    await sleep(45);
  }
  record('live/play x' + SFX_NAMES.length, liveOk === SFX_NAMES.length,
    `${liveOk}/${SFX_NAMES.length} scheduled${liveBad.length ? ', failed: ' + liveBad.join(',') : ''}`);
  await sleep(180);

  // unknown / missing names never throw
  let unkFalse = false, unkThrew = false;
  try { unkFalse = u.play('no-such-sound') === false && u.play() === false; } catch (_) { unkThrew = true; }
  record('live/unknown names return false', unkFalse && !unkThrew, `lastUnknown=${u.lastUnknown}`);

  // volumes clamp
  const clamped = u.setVolumes({ master: 5, sfx: -1 });
  u.setVolumes({ master: 0.001, sfx: 0.001, music: 0.001 });
  record('live/volume clamp 0..1', clamped.master === 1 && clamped.sfx === 0 && clamped.music === 0.001,
    JSON.stringify(clamped));

  // ambient per room on the live graph
  for (const room of ROOMS) {
    const okStart = u.startAmbient(room);
    await sleep(520);
    d = u.getDebugInfo();
    record(`live/ambient ${room}`, okStart === true && d.ambient === room && d.ambientNodes >= 8 && d.timer === true,
      `active=${d.ambient} nodes=${d.ambientNodes} timer=${d.timer} errors=${u.errors.length}`);
    u.stopAmbient();
    await sleep(160);
    record(`live/ambient ${room} stop`, u.getDebugInfo().ambient === null, 'active=' + u.getDebugInfo().ambient);
  }
  // switching rooms directly (apartment -> casino) restarts cleanly
  u.startAmbient('apartment');
  await sleep(200);
  const sw = u.startAmbient('casino');
  await sleep(260);
  d = u.getDebugInfo();
  record('live/ambient switch room', sw === true && d.ambient === 'casino', `active=${d.ambient} nodes=${d.ambientNodes}`);
  u.stopAmbient();
  await sleep(160);

  // music: lobby loop, then table variant
  const okLobby = u.startMusic('lobby');
  await sleep(1600);
  d = u.getDebugInfo();
  record('live/music lobby', okLobby === true && d.music === 'lobby' && d.musicStep >= 2 && d.timer === true,
    `active=${d.music} step=${d.musicStep} timer=${d.timer}`);
  u.stopMusic();
  await sleep(200);
  record('live/music lobby stop', u.getDebugInfo().music === null, 'active=' + u.getDebugInfo().music);
  u.startMusic('table');
  await sleep(700);
  d = u.getDebugInfo();
  record('live/music table', d.music === 'table' && d.musicStep >= 1, `active=${d.music} step=${d.musicStep}`);
  u.stopMusic();
  await sleep(200);
  record('live/music table stop + timer off', u.getDebugInfo().music === null && u.getDebugInfo().timer === false,
    `music=${u.getDebugInfo().music} timer=${u.getDebugInfo().timer}`);

  // stop without start is a no-op; restart after stop works
  let noopOk = true;
  try { u.stopMusic(); u.stopAmbient(); u.stopMusic(); } catch (_) { noopOk = false; }
  u.startMusic('lobby');
  await sleep(500);
  const restarted = u.getDebugInfo().music === 'lobby' && u.getDebugInfo().musicStep >= 1;
  u.stopMusic();
  await sleep(150);
  record('live/stop no-op + restart', noopOk && restarted, `restarted=${restarted}`);

  // mute on live instance: master -> 0, then back
  u.setMuted(true);
  await sleep(100);
  const mg0 = u.getDebugInfo().masterGain;
  let playWhileMuted = null;
  try { playWhileMuted = u.play('click'); } catch (_) { playWhileMuted = 'threw'; }
  u.setMuted(false);
  await sleep(100);
  const mg1 = u.getDebugInfo().masterGain;
  record('live/setMuted', mg0 === 0 && playWhileMuted === false && Math.abs(mg1 - 0.001) < 0.0004,
    `muted masterGain=${mg0} play()=${playWhileMuted} unmuted masterGain=${mg1}`);

  let voicesSummary = null;
  let chipsSummary = null;

  // ---------- 3) level probe: output amplitude at masterGain, extrapolated to default volumes ----------
  try {
    const p = new PKRAudio({ muted: false });
    await p.unlock();
    p.setVolumes({ master: 0.001, sfx: 0.001, music: 0.001 }); // 1e-6 sink -> inaudible, linear scaling below
    await sleep(400); // let setTargetAtTime (tau 25 ms) settle ~fully before measuring
    const an = p.ctx.createAnalyser();
    an.fftSize = 2048;
    p.masterGain.connect(an);
    const buf = new Float32Array(an.fftSize);
    let peak = 0;
    const probe = () => {
      an.getFloatTimeDomainData(buf);
      for (let i = 0; i < buf.length; i++) { const v = Math.abs(buf[i]); if (v > peak) peak = v; }
    };
    const timer = setInterval(probe, 18);
    // sink scale 1e-6 -> default output: master*sfx = .7*.8 = .56 ; master*music = .7*.5 = .35
    const SFX_SCALE = 5.6e5, MUS_SCALE = 3.5e5;
    const db = (v) => (v > 0 ? 20 * Math.log10(v) : -120);
    const r1 = (v) => Math.round(v * 10) / 10;

    const sfxPeaks = [];
    for (const name of SFX_NAMES) {
      peak = 0;
      p.play(name);
      await sleep(420);
      probe();
      sfxPeaks.push({ name, db: r1(db(peak * SFX_SCALE)) });
    }
    const loudest = sfxPeaks.reduce((m, s) => (s.db > m.db ? s : m), sfxPeaks[0]);
    const quietest = sfxPeaks.reduce((m, s) => (s.db < m.db ? s : m), sfxPeaks[0]);
    record('level/sfx peaks @ default vols', loudest.db < -4 && quietest.db > -48,
      `loudest ${loudest.name} ${loudest.db} dBFS; quietest ${quietest.name} ${quietest.db} dBFS; ` +
      sfxPeaks.map((s) => `${s.name}:${s.db}`).join(' '));

    for (const room of ROOMS) {
      p.startAmbient(room);
      await sleep(350);
      peak = 0;
      await sleep(2300);
      probe();
      const dba = r1(db(peak * MUS_SCALE));
      p.stopAmbient();
      await sleep(260);
      record(`level/ambient ${room}`, dba < -18 && dba > -48, `peak ${dba} dBFS at default volumes (master .7, music .5)`);
    }

    p.startMusic('lobby');
    await sleep(400);
    peak = 0;
    await sleep(5200);
    probe();
    const dbm = r1(db(peak * MUS_SCALE));
    p.stopMusic();
    await sleep(260);
    record('level/music lobby', dbm < -12 && dbm > -36, `peak ${dbm} dBFS at default volumes (master .7, music .5)`);

    p.startMusic('table');
    await sleep(400);
    peak = 0;
    await sleep(4200);
    probe();
    const dbt = r1(db(peak * MUS_SCALE));
    p.stopMusic();
    await sleep(200);
    record('level/music table', dbt < -14 && dbt > -40 && dbt < dbm + 0.5, `peak ${dbt} dBFS (softer than lobby ${dbm})`);

    clearInterval(timer);
    record('level/probe no errors', p.errors.length === 0, `errors=${p.errors.length}${p.lastError ? ' last=' + p.lastError : ''}`);
    try { await p.ctx.close(); } catch (_) { /* ignore */ }
  } catch (e) {
    record('level/probe', false, 'threw ' + e);
  }

  // ---------- 4) voices: manifest, resolution, real Ogg decode + playback (inaudible sink) ----------
  try {
    const v = new PKRAudio({ muted: false });
    await v.unlock();
    v.setVolumes({ master: 0.001, sfx: 0.001, music: 0.001 }); // 1e-6 sink -> inaudible
    await sleep(350);
    const r1v = (x) => Math.round(x * 10) / 10;
    const vSeen = [];
    const waitLog = async (pred, timeout = 6000) => {
      const t = performance.now();
      while (performance.now() - t < timeout) {
        const hit = v.voiceLog.find(pred);
        if (hit) {
          if (!vSeen.includes(hit)) vSeen.push(hit);
          return hit;
        }
        await sleep(40);
      }
      return null;
    };
    const waitDone = async (entry) => {
      if (!entry) return;
      const ms = entry.at + entry.dur * 1000 + 230 - Date.now();
      if (ms > 0) await sleep(Math.min(ms, 7000));
    };

    // manifest (fast, manifest only — no audio decoded yet)
    const t0 = performance.now();
    let okLoad = false;
    try { okLoad = await v.loadVoices(); } catch (_) { okLoad = false; }
    const loadMs = Math.round(performance.now() - t0);
    let list = [];
    try { list = v.listVoices(); } catch (_) { list = []; }
    let vd = v.getDebugInfo().voices;
    record('voices/load manifest', okLoad === true && list.length === 17 && vd.loaded === true && vd.dealerLines === 64 && vd.playerLines === 141
      && loadMs < 1500 && vd.decoded === 0,
      `loadVoices()=${okLoad} in ${loadMs} ms; voices=${list.length} dealerLines=${vd.dealerLines} playerLines=${vd.playerLines} decodedBeforeUse=${vd.decoded}`);
    record('voices/list order + labels', list.length === 17 && list[0].id === 'dealer' && list[0].dealer === true && list[0].label === 'Dealer' && list[0].gender === 'd'
      && list.slice(1).every((x) => x.dealer === false && x.label && (x.gender === 'f' || x.gender === 'm'))
      && list.filter((x) => x.dealer).length === 1 && list.slice(1, 9).every((x) => x.gender === 'f') && list.slice(9).every((x) => x.gender === 'm'),
      list.map((x) => `${x.id}:${x.label}:${x.gender}`).join(', '));

    // required keys from the contract
    const DEALER_REQ = ['d_flop', 'd_turn', 'd_river', 'd_showdown', 'd_wins', 'd_win_you', 'd_split', 'd_your_turn', 'c_As', 'c_2c'];
    const PLAYER_REQ = ['check_0', 'call_0', 'raise_0', 'fold_0', 'allin_0', 'win_0', 'win_big_0', 'bust_0', 'nice_hand_0', 'unlucky_0', 'greet_0'];
    const missD = DEALER_REQ.filter((k) => v.voiceLine('dealer', k) !== k);
    const missP = PLAYER_REQ.filter((k) => v.voiceLine('m1', k) !== k);
    record('voices/dealer lines present', missD.length === 0, `dealer_lines=${vd.dealerLines}; required ${DEALER_REQ.join(' ')}${missD.length ? ' — MISSING ' + missD.join(',') : ' all present'}`);
    record('voices/player lines present', missP.length === 0, `lines=${vd.playerLines}; required ${PLAYER_REQ.join(' ')}${missP.length ? ' — MISSING ' + missP.join(',') : ' all present'}`);

    // numberLine
    const numCases = [[25, ['n25']], [100, ['hundred']], [125, ['hundred', 'n25']], [1000, ['thousand']], [999, ['n9', 'hundred', 'n99']], [2500, ['n2', 'thousand', 'n5', 'hundred']]];
    const numBad = numCases.filter(([n, want]) => JSON.stringify(v.numberLine(n)) !== JSON.stringify(want));
    record('voices/numberLine', numBad.length === 0 && v.numberLine(0).length === 0, numCases.map(([n]) => `${n}→${v.numberLine(n).join('+')}`).join('  '));

    // raw fetch of a .vox over pkr:// (Ogg container check)
    try {
      const rr = await fetch('assets/voices/dealer/d_flop.vox');
      const ab = await rr.arrayBuffer();
      const magic = String.fromCharCode(...new Uint8Array(ab.slice(0, 4)));
      record('voices/fetch .vox via pkr://', rr.ok && ab.byteLength > 1000 && magic === 'OggS', `dealer/d_flop.vox ${ab.byteLength} bytes, magic=${magic}`);
    } catch (e) { record('voices/fetch .vox via pkr://', false, 'threw ' + e); }

    // dealer sample decode (WebAudio decodeAudioData)
    v.voiceLog.length = 0;
    const okD = v.dealerVoice('d_flop');
    const eD = await waitLog((e) => e.voice === 'dealer' && e.line === 'd_flop');
    const ctxSr = v.ctx.sampleRate;
    record('voices/dealer decode d_flop', okD === true && !!eD && eD.sr === ctxSr && eD.dur > 0.2 && eD.gain === 1,
      eD ? `decodeAudioData ok: ${eD.sr} Hz (ctx rate; source Ogg 44.1 kHz mono), ${eD.dur} s, gain ${eD.gain}, tag ${eD.tag}` : 'no playback within 6 s');
    await waitDone(eD);

    // player sample decode m1 + base resolution check_0..2
    v.voiceLog.length = 0;
    const okM1 = v.playerVoice('m1', 'check');
    const eM1 = await waitLog((e) => e.voice === 'm1');
    record('voices/playerVoice(m1, check)', okM1 === true && !!eM1 && ['check_0', 'check_1', 'check_2'].includes(eM1.line) && eM1.sr === ctxSr && eM1.gain === 0.8,
      eM1 ? `played m1/${eM1.line} (base 'check' → variant), ${eM1.sr} Hz, ${eM1.dur} s, gain ${eM1.gain}` : 'no playback within 6 s');
    await waitDone(eM1);

    // player sample decode f4 with exact key
    v.voiceLog.length = 0;
    const okF4 = v.playerVoice('f4', 'nice_hand_0');
    const eF4 = await waitLog((e) => e.voice === 'f4');
    record('voices/playerVoice(f4, nice_hand_0)', okF4 === true && !!eF4 && eF4.line === 'nice_hand_0' && eF4.sr === ctxSr,
      eF4 ? `decodeAudioData ok: ${eF4.sr} Hz, ${eF4.dur} s, gain ${eF4.gain}` : 'no playback within 6 s');
    await waitDone(eF4);

    // invalid names never throw
    let invOk = true;
    try {
      invOk = v.playerVoice('m1', 'no_such_base') === false && v.playerVoice('nobody', 'check') === false && v.playerVoice('dealer', 'check') === false
        && v.dealerVoice('no_such_line') === false && v.previewVoice('zz') === false;
    } catch (_) { invOk = false; }
    record('voices/invalid names return false', invOk, "playerVoice('m1','no_such_base') / unknown voice / dealer('nope') / preview('zz') → false, no throw");

    // warm d_new_hand (so the queue/stop checks below are deterministic: both clips cached)
    v.voiceLog.length = 0;
    v.dealerVoice('d_new_hand');
    const eWarm = await waitLog((e) => e.line === 'd_new_hand');
    await waitDone(eWarm);

    // dealer queue: second line waits politely for the first to finish
    v.voiceLog.length = 0;
    const okQ1 = v.dealerVoice('d_new_hand');
    const okQ2 = v.dealerVoice('d_flop');
    const eQ1 = await waitLog((e) => e.line === 'd_new_hand');
    const eQ2 = await waitLog((e) => e.line === 'd_flop');
    const qGap = eQ1 && eQ2 ? eQ2.at - eQ1.at : -1;
    record('voices/dealer queue polite', okQ1 === true && okQ2 === true && !!eQ1 && !!eQ2 && qGap >= Math.round((eQ1 ? eQ1.dur : 0) * 1000 - 150),
      eQ1 && eQ2 ? `d_new_hand ${eQ1.dur} s → d_flop started ${qGap} ms later (after it finished)` : 'entries: ' + v.voiceLog.map((e) => e.line).join(','));
    await waitDone(eQ2);

    // dealer force pre-empt: {force:true} cuts the current line
    v.voiceLog.length = 0;
    v.dealerVoice('d_new_hand');
    const eS = await waitLog((e) => e.line === 'd_new_hand');
    await sleep(120);
    const okF = v.dealerVoice('d_turn', { force: true });
    const eT = await waitLog((e) => e.line === 'd_turn');
    const fGap = eS && eT ? eT.at - eS.at : -1;
    record('voices/dealer force pre-empt', okF === true && !!eT && fGap >= 0 && fGap < (eS ? eS.dur * 1000 : 0),
      eS && eT ? `d_new_hand ${eS.dur} s cut after ${fGap} ms by forced d_turn` : 'entries: ' + v.voiceLog.map((e) => e.line).join(','));
    await waitDone(eT);

    // max 3 concurrent voices (4 player requests at once)
    v.voiceLog.length = 0;
    const calls4 = ['m1', 'm2', 'm3', 'm4'].map((id) => v.playerVoice(id, 'win_0'));
    await sleep(350);
    const d4 = v.getDebugInfo().voices;
    record('voices/max 3 concurrent', calls4.every(Boolean) && d4.active >= 1 && d4.active <= 3 && v.voiceLog.length <= 3,
      `4 player lines requested at once → ${v.voiceLog.length} started (${v.voiceLog.map((e) => e.voice).join(',')}), active=${d4.active}`);
    v.stopVoices();
    await sleep(150);
    record('voices/stopVoices clears', v.getDebugInfo().voices.active === 0 && v.getDebugInfo().voices.dealerActive === null, 'active=' + v.getDebugInfo().voices.active);

    // stopVoices: cuts active dealer + discards the queued line
    v.voiceLog.length = 0;
    v.dealerVoice('d_new_hand');
    v.dealerVoice('d_flop');
    const eSt = await waitLog((e) => e.line === 'd_new_hand');
    await sleep(150);
    v.stopVoices();
    await sleep(120);
    const dSt = v.getDebugInfo().voices;
    const logAtStop = v.voiceLog.length;
    await sleep(900);
    record('voices/stopVoices', !!eSt && dSt.active === 0 && dSt.dealerActive === null && dSt.dealerQueued === null && v.voiceLog.length === logAtStop && logAtStop === 1,
      `d_new_hand + queued d_flop → stop: active=${dSt.active} dealerActive=${dSt.dealerActive} dealerQueued=${dSt.dealerQueued}, started=[${v.voiceLog.map((e) => e.line).join(',')}]`);

    // previewVoice (avatar editor): greet line for players, d_new_hand for the dealer
    v.voiceLog.length = 0;
    const okPv = v.previewVoice('f2');
    const ePv = await waitLog((e) => e.tag === 'preview' && e.voice === 'f2');
    record('voices/previewVoice(f2)', okPv === true && !!ePv && ['greet_0', 'greet_1', 'greet_2'].includes(ePv.line),
      ePv ? `played f2/${ePv.line} tag=preview ${ePv.dur} s` : 'no preview within 6 s');
    const okPvD = v.previewVoice('dealer');
    const ePvD = await waitLog((e) => e.tag === 'preview' && e.voice === 'dealer');
    record('voices/previewVoice(dealer)', okPvD === true && !!ePvD && ePvD.line === 'd_new_hand', ePvD ? `played dealer/${ePvD.line} tag=preview` : 'no dealer preview');
    await waitDone(ePvD);

    // levels at default volumes (dealer 1.0 vs player 0.8 into sfxBus): extrapolated from the 1e-6 sink
    const anV = v.ctx.createAnalyser();
    anV.fftSize = 2048;
    v.masterGain.connect(anV);
    const vb = new Float32Array(anV.fftSize);
    let vpk = 0;
    const vprobe = () => { anV.getFloatTimeDomainData(vb); for (let i = 0; i < vb.length; i++) { const x = Math.abs(vb[i]); if (x > vpk) vpk = x; } };
    const vTimer = setInterval(vprobe, 18);
    const vScale = 5.6e5; // sink 1e-6 → default master .7 x sfx .8
    v.voiceLog.length = 0; vpk = 0;
    v.dealerVoice('d_win_you');
    const eLd = await waitLog((e) => e.line === 'd_win_you');
    await waitDone(eLd); vprobe();
    const dDb = r1v(20 * Math.log10(Math.max(1e-9, vpk * vScale)));
    await sleep(120);
    v.voiceLog.length = 0; vpk = 0;
    v.playerVoice('m1', 'win_0');
    const eLp = await waitLog((e) => e.line === 'win_0');
    await waitDone(eLp); vprobe();
    const pDb = r1v(20 * Math.log10(Math.max(1e-9, vpk * vScale)));
    clearInterval(vTimer);
    record('voices/levels dealer vs player', !!eLd && !!eLp && eLd.gain === 1 && eLp.gain === 0.8 && dDb < -3 && pDb < -3 && dDb > -32 && pDb > -32,
      `dealer d_win_you peak ${dDb} dBFS (gain ${eLd ? eLd.gain : '?'}) vs player m1/win_0 peak ${pDb} dBFS (gain ${eLp ? eLp.gain : '?'}) at default volumes — no clipping; dealer path +1.9 dB by gain`);

    await sleep(120);
    vd = v.getDebugInfo().voices;
    record('voices/no errors', v.errors.length === 0 && vd.failed === 0,
      `errors=${v.errors.length} decodeFailed=${vd.failed} decoded=${vd.decoded} buffered=${vd.buffered} played=${vd.played}${v.lastVoiceError ? ' lastVoiceError=' + v.lastVoiceError : ''}`);
    voicesSummary = { debug: vd, log: vSeen.map((e) => ({ voice: e.voice, line: e.line, tag: e.tag, dur: e.dur, sr: e.sr, gain: e.gain })) };
    try { await v.ctx.close(); } catch (_) { /* ignore */ }
  } catch (e) {
    record('voices/suite', false, 'threw ' + (e && e.stack || e));
  }

  // ---------- 5) chip sounds: 10 WAVs decode, playChips buckets, SFX remap (inaudible sink) ----------
  try {
    const cs = new PKRAudio({ muted: false });
    await cs.unlock();
    cs.setVolumes({ master: 0.001, sfx: 0.001, music: 0.001 }); // 1e-6 sink -> inaudible
    await sleep(350);
    const csr = cs.ctx.sampleRate;
    const NAMES = ['chip2_a', 'chip2_b', 'chip2_c', 'chip10_a', 'chip10_b', 'chip10_c', 'chip10_d', 'chip100_a', 'chip100_b', 'chip100_c'];
    const t0c = performance.now();
    let loadedN = 0;
    try { loadedN = await cs.loadChipSounds(); } catch (_) { loadedN = -1; }
    const loadMsC = Math.round(performance.now() - t0c);
    const cd0 = cs.getDebugInfo().chips;
    record('chips/load 10 WAVs + 8 grains', loadedN === 10 && cd0.buffered === 10 && cd0.failed === 0 && cd0.grains === 8 && cd0.grainsFailed === 0 && loadMsC < 5000,
      `loadChipSounds()=${loadedN}/10 clips + ${cd0.grains}/8 grains decoded in ${loadMsC} ms; buffered=${cd0.buffered} failed=${cd0.failed} grainsFailed=${cd0.grainsFailed}`);

    const chipsIdle = async (timeout = 3000) => {
      const t = performance.now();
      while (performance.now() - t < timeout) {
        if (cs.getDebugInfo().chips.active === 0) return true;
        await sleep(35);
      }
      return false;
    };
    const lastChip = () => cs.chipLog[cs.chipLog.length - 1] || null;
    // chipLog is capped at 24 entries, so detect a new play via the monotonic `played` counter instead of log length
    const chipCount = () => cs.getDebugInfo().chips.played;

    // play all 10 variants explicitly (one after the other) -> chipLog carries decodeAudioData duration + sampleRate
    const seen = [];
    for (const [bucket, letters] of [[2, ['a', 'b', 'c']], [10, ['a', 'b', 'c', 'd']], [100, ['a', 'b', 'c']]]) {
      for (const L of letters) {
        await chipsIdle();
        const p0 = chipCount();
        cs.playChips(bucket, { variant: L, tag: 'variant' });
        await sleep(35);
        const e = lastChip();
        if (e && chipCount() > p0) seen.push(e);
      }
    }
    await chipsIdle();
    const seenNames = seen.map((e) => e.name);
    const allTen = seen.length === 10 && NAMES.every((n) => seenNames.includes(n));
    const dursOk = seen.every((e) => e.dur >= 0.07 && e.dur <= 1.1 && e.sr === csr);
    const dyn100 = seen.filter((e) => e.bucket === 100).every((e) => e.dyn === true && e.events === 38 && e.vibrato > 0.3);
    const meanDur = (b) => {
      const xs = seen.filter((e) => e.bucket === b).map((e) => e.dur);
      return xs.reduce((a, b2) => a + b2, 0) / Math.max(1, xs.length);
    };
    record('chips/10 variants decode + play', allTen && dursOk && dyn100 && new Set(seenNames).size === 10,
      seen.map((e) => `${e.name}:${e.dur}s${e.dyn ? '(dyn ' + e.events + 'ev vib ' + e.vibrato + ')' : ''}`).join(' ') + ` | mean 2ch=${meanDur(2).toFixed(2)}s 10ch=${meanDur(10).toFixed(2)}s 100ch=${meanDur(100).toFixed(2)}s @ ${csr} Hz`);

    // buckets by count
    const bucketOf = async (count, opts) => {
      await chipsIdle();
      const p0 = chipCount();
      const ok = cs.playChips(count, opts);
      await sleep(30);
      const e = chipCount() > p0 ? lastChip() : null;
      return { ok, name: e ? e.name : null, bucket: e ? e.bucket : null, tag: e ? e.tag : null, dur: e ? e.dur : null, dyn: !!(e && e.dyn), count: e ? e.count : null, events: e ? e.events : null };
    };
    const b1 = await bucketOf(2);
    const b2 = await bucketOf(9);
    const b3 = await bucketOf(25);
    const b4 = await bucketOf(1200);
    const b5 = await bucketOf();
    record('chips/playChips buckets', b1.ok && b1.bucket === 2 && !b1.dyn && b2.ok && b2.bucket === 10 && !b2.dyn && b3.ok && b3.bucket === 100 && b3.dyn && b3.count === 25
      && b4.ok && b4.bucket === 100 && b4.dyn && b4.count === 1200 && b5.ok && b5.bucket === 10,
      `2→${b1.name}, 9→${b2.name}, 25→${b3.name} (dyn, ${b3.dur}s), 1200→${b4.name} (dyn, clamp ${b4.count}, ${b4.dur}s), undefined→${b5.name}`);

    // variant pinning (index / letter / full name / mod 3 for the dynamic synth)
    const v1 = await bucketOf(10, { variant: 3 });
    const v2 = await bucketOf(2, { variant: 'b' });
    const v3 = await bucketOf(100, { variant: 'chip100_c' });
    const v4 = await bucketOf(100, { variant: 5 });
    const v5 = await bucketOf(100, { variant: 'a' });
    record('chips/variant select', v1.name === 'chip10_d' && v2.name === 'chip2_b' && v3.name === 'chip100_c' && v4.name === 'chip100_c' && v5.name === 'chip100_a',
      `${v1.name}, ${v2.name}, ${v3.name} (dyn ${v3.dur}s), ${v4.name}, ${v5.name}`);

    // SFX names remapped onto the WAV buckets (no more tonal _clink / sine chimes)
    const sfxBucket = async (nm) => {
      await chipsIdle();
      const p0 = chipCount();
      const ok = cs.play(nm);
      await sleep(30);
      const e = chipCount() > p0 ? lastChip() : null;
      return { ok, name: e ? e.name : null, bucket: e ? e.bucket : null, tag: e ? e.tag : null, dyn: !!(e && e.dyn) };
    };
    const s1 = await sfxBucket('chip');
    const s2 = await sfxBucket('chips_push');
    const s3 = await sfxBucket('chips_win');
    record("chips/SFX remap 'chip' 'chips_push' 'chips_win'", s1.ok && s1.bucket === 2 && s1.tag === 'sfx' && s2.ok && s2.bucket === 10 && s3.ok && s3.bucket === 100 && s3.dyn,
      `'chip'→${s1.name} (${s1.bucket}), 'chips_push'→${s2.name} (${s2.bucket}), 'chips_win'→${s3.name} (${s3.bucket}, dyn)`);

    // random variants differ
    const seen2 = new Set();
    for (let i = 0; i < 12; i++) { const r = await bucketOf(2); if (r.name) seen2.add(r.name); }
    record('chips/random variants differ', seen2.size >= 2 && [...seen2].every((n) => NAMES.includes(n)), '2-chip set over 12 calls: ' + [...seen2].sort().join(', '));
    // dynamic synth: random 100-chip takes vary as well (3 concurrent calls fit under the 6-voice cap)
    const seenD = new Set();
    for (let i = 0; i < 5; i++) { await chipsIdle(); const r = await bucketOf(100); if (r.name) seenD.add(r.name); }
    record('chips/random dyn variants differ', seenD.size >= 2 && [...seenD].every((n) => ['chip100_a', 'chip100_b', 'chip100_c'].includes(n)), '100-chip dyn set over 5 calls: ' + [...seenD].sort().join(', '));
    await chipsIdle();

    // levels at default volumes (WAV peaks -11.3..-10 dBFS -> master .7 x sfx .8)
    const anC = cs.ctx.createAnalyser();
    anC.fftSize = 2048;
    cs.masterGain.connect(anC);
    const cb = new Float32Array(anC.fftSize);
    let cpk = 0;
    const cprobe = () => { anC.getFloatTimeDomainData(cb); for (let i = 0; i < cb.length; i++) { const x = Math.abs(cb[i]); if (x > cpk) cpk = x; } };
    const cTimer = setInterval(cprobe, 16);
    await chipsIdle(); cpk = 0;
    cs.playChips(100, { variant: 'c' }); await sleep(950); cprobe();
    const dB100 = Math.round(20 * Math.log10(Math.max(1e-9, cpk * 5.6e5)) * 10) / 10;
    await chipsIdle(); await sleep(60); cpk = 0;
    cs.playChips(2, { variant: 'a' }); await sleep(300); cprobe();
    const dB2 = Math.round(20 * Math.log10(Math.max(1e-9, cpk * 5.6e5)) * 10) / 10;
    clearInterval(cTimer);
    record('chips/levels at default volumes', dB100 < -6 && dB100 > -24 && dB2 < -6 && dB2 > -26,
      `100-chip dyn (variant c, 0.86 s) peak ${dB100} dBFS, chip2_a peak ${dB2} dBFS (master .7 x sfx .8, no clipping)`);

    // ---- dynamic grain synth: render every key count offline with the real grains and check the scaling law
    // (duration saturates, RMS/mass rises with the stack, peaks never clip thanks to the soft limiter)
    const dynTable = [];
    try {
      const grains = cs.getChipGrains();
      const sr = csr;
      const KEYC = [1, 2, 5, 10, 25, 50, 100, 250, 500, 1000];
      for (const cnt of KEYC) {
        const plan = chipMovePlan(cnt);
        const len = Math.ceil(sr * (plan.duration + 0.6));
        const oc = new OfflineAudioContext(1, len, sr);
        const t0 = 0.02;
        scheduleChipMove(oc, oc.destination, grains, cnt, t0);
        const buf = await oc.startRendering();
        const x = buf.getChannelData(0);
        let pk = 0, sq = 0, lastLoud = 0;
        const i0 = Math.floor(t0 * sr), i1 = Math.min(x.length, Math.floor((t0 + plan.duration) * sr));
        for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > pk) pk = a; if (a > 0.003) lastLoud = i; }
        for (let i = i0; i < i1; i++) sq += x[i] * x[i];
        const rms = Math.sqrt(sq / Math.max(1, i1 - i0));
        dynTable.push({
          count: plan.count, dur: plan.duration, events: plan.events.length, vib: plan.vibrato.depth,
          peakDb: Math.round(20 * Math.log10(pk + 1e-12) * 10) / 10,
          rmsDb: Math.round(20 * Math.log10(rms + 1e-12) * 10) / 10,
          targetDb: Math.round(chipRmsTarget(plan.count) * 10) / 10,
          loudSec: Math.round((lastLoud / sr - t0) * 100) / 100,
        });
      }
      const byC = Object.fromEntries(dynTable.map((r) => [r.count, r]));
      const rmsOk = dynTable.every((r) => Math.abs(r.rmsDb - r.targetDb) <= 1.5);
      const rmsRising = dynTable.every((r, i) => i === 0 || r.rmsDb > dynTable[i - 1].rmsDb - 0.2) && byC[1000].rmsDb > byC[100].rmsDb + 3 && byC[100].rmsDb > byC[2].rmsDb + 6;
      const rmsAnchors = byC[2].rmsDb <= -30 && byC[2].rmsDb >= -32 && byC[10].rmsDb <= -26 && byC[10].rmsDb >= -28.2 && byC[100].rmsDb <= -22 && byC[100].rmsDb >= -24.2 && byC[1000].rmsDb <= -17.4 && byC[1000].rmsDb >= -19.6;
      const peakOk = dynTable.every((r) => r.peakDb <= -2.4) && byC[1000].peakDb >= -4.2 && byC[100].peakDb >= -7.5 && byC[100].peakDb <= -4.5 && byC[2].peakDb <= -9;
      const durOk = dynTable.every((r) => Math.abs(r.dur - chipMoveDuration(r.count)) < 0.002) && dynTable.every((r, i) => i === 0 || r.dur > dynTable[i - 1].dur);
      record('chips/dyn synth scales (OfflineAudioContext, real grains)', rmsOk && rmsRising && rmsAnchors && peakOk && durOk,
        dynTable.map((r) => `${r.count}ch:${r.dur}s ${r.events}ev rms ${r.rmsDb} (tgt ${r.targetDb}) pk ${r.peakDb}`).join(' | '));
    } catch (e) {
      record('chips/dyn synth scales (OfflineAudioContext, real grains)', false, 'threw ' + (e && e.stack || e));
    }

    // ---- forced duration: playChips(300, {duration: 1.2}) -> the timeline is scaled to fit 1.2 s
    await chipsIdle();
    const fp0 = chipCount();
    const fdOk = cs.playChips(300, { duration: 1.2, variant: 'b', tag: 'forced' });
    await sleep(30);
    const fe = chipCount() > fp0 ? lastChip() : null;
    const fPlan = chipMovePlan(300, { duration: 1.2 });
    const fLast = fPlan.events[fPlan.events.length - 1].t;
    const fBedEnd = Math.max(...fPlan.beds.map((b) => b.t + b.dur));
    const fShort = cs.playChips(300, { duration: 0.65, tag: 'forced' });
    await sleep(30);
    const fe2 = lastChip();
    record('chips/dyn forced duration', fdOk === true && !!fe && fe.dyn === true && fe.dur === 1.2 && fe.count === 300 && fe.name === 'chip100_b'
      && fLast <= 1.2 + 1e-9 && fBedEnd <= 1.2 + 1e-6 && fe.events === fPlan.events.length && fShort === true && !!fe2 && fe2.dur === 0.65,
      `playChips(300,{duration:1.2}) → ${fe ? fe.name + ' dyn ' + fe.dur + 's ' + fe.events + ' clacks' : 'none'}; plan last clack ${fLast}s, beds end ${fBedEnd.toFixed(3)}s; forced 0.65 → ${fe2 ? fe2.dur + 's' : 'none'}`);
    await chipsIdle();

    const cdf = cs.getDebugInfo().chips;
    record('chips/no errors', cs.errors.length === 0 && cdf.failed === 0 && cdf.grainsFailed === 0 && cdf.dynPlayed >= 10,
      `errors=${cs.errors.length} failed=${cdf.failed} grainsFailed=${cdf.grainsFailed} decoded=${cdf.buffered} grains=${cdf.grains} played=${cdf.played} dyn=${cdf.dynPlayed}${cdf.lastError ? ' last=' + cdf.lastError : ''}`);
    chipsSummary = { debug: cdf, log: cs.chipLog.slice(-14), dynTable };
    try { await cs.ctx.close(); } catch (_) { /* ignore */ }
  } catch (e) {
    record('chips/suite', false, 'threw ' + (e && e.stack || e));
  }

  await sleep(120);
  d = u.getDebugInfo();
  record('live/no errors', u.errors.length === 0, `errors=${u.errors.length}${u.lastError ? ' last=' + u.lastError : ''} plays=${u.playCount}`);
  record('no window errors', winErrors.length === 0, winErrors.length ? winErrors.join(' | ') : '0 uncaught errors');

  const summary = {
    ok: failed === 0,
    passed, failed, total: results.length,
    when: new Date().toISOString(),
    version: info.version,
    mutedInstance: m.getDebugInfo(),
    liveInstance: u.getDebugInfo(),
    voices: voicesSummary,
    chips: chipsSummary,
    winErrors,
    results,
  };
  logLine(`AUDIO-TEST SUMMARY ${JSON.stringify({ ok: summary.ok, passed, failed, total: results.length })}`);
  try { await window.pkrAPI.write('cache/dev-audio-report.json', JSON.stringify(summary, null, 1)); } catch (_) { /* ignore */ }

  const badge = $('#badge');
  if (badge) {
    badge.textContent = failed ? `FAIL — ${failed} of ${results.length}` : `PASS — ${passed}/${results.length} checks`;
    badge.className = 'badge ' + (failed ? 'bad' : 'ok');
  }
  document.body.classList.add('done');
  await sleep(250);
  try { await window.pkrAPI.capture('audio-dev-check'); } catch (_) { /* ignore */ }
  logLine('AUDIO-TEST screenshot captured, quitting');
  await sleep(100);
  await window.pkrAPI.quit();
}

// ------------------------------------------------------------------ interactive soundboard (manual mode)
function buildBoard(interactive = true) {
  const sfxGrid = $('#sfx');
  const ambRow = $('#amb');
  const musRow = $('#mus');
  const mix = $('#mix');
  if (!sfxGrid) return;

  let audio = null;
  const getAudio = async () => {
    if (!audio) {
      audio = new PKRAudio({ muted: false });
      await audio.unlock();
    }
    return audio;
  };
  const setStatus = (txt) => { const s = $('#manualStatus'); if (s) s.textContent = txt; };

  SFX_NAMES.forEach((name) => makeButton(sfxGrid, name, async () => {
    const a = await getAudio();
    a.play(name);
    setStatus('play("' + name + '") → ' + JSON.stringify({ plays: a.playCount, ctx: a.ctx && a.ctx.state }));
  }));

  // ---- chip sounds: 10 WAV variants (2 / 10 / 100 chips)
  const chipRow = $('#chips');
  const CHIP_BTNS = [[2, 'a'], [2, 'b'], [2, 'c'], [10, 'a'], [10, 'b'], [10, 'c'], [10, 'd'], [100, 'a'], [100, 'b'], [100, 'c']];
  if (chipRow) {
    CHIP_BTNS.forEach(([bucket, letter]) => makeButton(chipRow, `${bucket} · ${letter.toUpperCase()}`, async () => {
      const a = await getAudio();
      const ok = a.playChips(bucket, { variant: letter, tag: 'board' });
      const last = a.chipLog[a.chipLog.length - 1];
      setStatus(`playChips(${bucket}, {variant:'${letter}'}) → ${ok}${last ? ' — ' + last.name + ' ' + last.dur + 's' + (last.dyn ? ' (dyn ' + last.events + ' clacks, analog mass)' : '') : ''}`);
    }, 'chipbtn chip' + bucket));
    // dynamic grain synth: any chip count 1..1000 (+ optional forced duration) scales duration / mass / vibrato
    const dynWrap = document.createElement('span');
    dynWrap.className = 'dynwrap';
    dynWrap.innerHTML = '<input id="chipDynCount" type="number" min="1" max="1000" step="1" value="100" title="chip count (1..1000)">'
      + '<input id="chipDynDur" type="number" min="0.05" max="8" step="0.05" placeholder="auto" title="optional forced duration (s)">';
    chipRow.appendChild(dynWrap);
    makeButton(chipRow, 'PLAY n chips', async () => {
      const a = await getAudio();
      const cnt = Number(($('#chipDynCount') || {}).value) || 100;
      const dv = Number(($('#chipDynDur') || {}).value);
      const opts = { tag: 'board' };
      if (Number.isFinite(dv) && dv > 0) opts.duration = dv;
      const ok = a.playChips(cnt, opts);
      const last = a.chipLog[a.chipLog.length - 1];
      setStatus(`playChips(${cnt}${opts.duration ? ', {duration:' + opts.duration + '}' : ''}) → ${ok}${last ? ' — ' + last.name + ' ' + last.dur + 's, ' + last.events + ' clacks, vib ' + last.vibrato : ''}`);
    }, 'chipbtn chipdyn');
  }

  let ambBtn = {};
  ROOMS.forEach((room) => {
    const b = makeButton(ambRow, room, async () => {
      const a = await getAudio();
      if (a._ambient && a._ambient.room === room) { a.stopAmbient(); setStatus('ambient stopped'); }
      else { a.startAmbient(room); setStatus('ambient → ' + room); }
      Object.entries(ambBtn).forEach(([k, el]) => el.classList.toggle('on', !!(a._ambient && a._ambient.room === k)));
    }, 'amb');
    ambBtn[room] = b;
  });

  let musicOn = false;
  makeButton(musRow, 'lobby loop', async (ev) => {
    const a = await getAudio();
    if (musicOn && a._music && a._music.track === 'lobby') { a.stopMusic(); musicOn = false; ev.target.classList.remove('on'); setStatus('music stopped'); }
    else { a.startMusic('lobby'); musicOn = true; ev.target.classList.add('on'); setStatus('music → lobby'); }
  }, 'mus');
  makeButton(musRow, 'table (soft)', async (ev) => {
    const a = await getAudio();
    if (musicOn && a._music && a._music.track === 'table') { a.stopMusic(); musicOn = false; ev.target.classList.remove('on'); setStatus('music stopped'); }
    else { a.startMusic('table'); musicOn = true; ev.target.classList.add('on'); setStatus('music → table'); }
  }, 'mus');
  makeButton(musRow, 'stop music', async () => { const a = await getAudio(); a.stopMusic(); musicOn = false; musRow.querySelectorAll('.btn').forEach((b) => b.classList.remove('on')); setStatus('music stopped'); }, 'mus');

  const sliders = [
    ['master', 0.7], ['sfx', 0.8], ['music', 0.5],
  ];
  sliders.forEach(([key, def]) => {
    const wrap = document.createElement('label');
    wrap.className = 'slider';
    wrap.innerHTML = `<span>${key}</span><input type="range" min="0" max="1" step="0.01" value="${def}" data-vol="${key}"><em>${def.toFixed(2)}</em>`;
    mix.appendChild(wrap);
    const input = wrap.querySelector('input');
    const em = wrap.querySelector('em');
    input.addEventListener('input', async () => {
      em.textContent = Number(input.value).toFixed(2);
      const a = await getAudio();
      a.setVolumes({ [key]: Number(input.value) });
    });
  });

  // ---- voices (ElevenLabs pack, 17 voices; manifest loads lazily on first use)
  const voiceSel = $('#voiceSel');
  const voiceBase = $('#voiceBase');
  const voiceDealer = $('#voiceDealer');
  const voiceNum = $('#voiceNum');
  let voicesReady = null;
  const ensureVoices = async () => {
    const a = await getAudio();
    if (!a.voicesLoaded) {
      if (!voicesReady) {
        voicesReady = a.loadVoices().then((ok) => {
          if (ok && voiceSel && !voiceSel.options.length) {
            for (const vv of a.listVoices()) {
              const o = document.createElement('option');
              o.value = vv.id;
              o.textContent = vv.dealer ? 'Dealer' : `${vv.id.toUpperCase()} — ${vv.label}`;
              voiceSel.appendChild(o);
            }
            voiceSel.value = 'm1';
          }
          setStatus('voices loaded=' + ok + ' (' + a.listVoices().length + ' voices)');
          return ok;
        });
      }
      await voicesReady;
    }
    return a;
  };
  const curVoice = () => (voiceSel && voiceSel.value) || 'm1';
  const lastLine = (a) => { const l = a.voiceLog[a.voiceLog.length - 1]; return l ? `${l.voice}/${l.line} ${l.dur}s` : '—'; };
  const PLAYER_BASES = ['check', 'call', 'raise', 'fold', 'allin', 'bet', 'callallin', 'raise_to', 'think', 'win', 'win_big', 'bust', 'nice_hand', 'unlucky', 'greet', 'split', 'fold_chat'];
  const DEALER_KEYS = ['d_new_hand', 'd_flop', 'd_turn', 'd_river', 'd_showdown', 'd_wins', 'd_win_you', 'd_split', 'd_your_turn', 'd_pot', 'd_you', 'd_seat', 'c_As', 'c_Kd', 'c_Th', 'c_2c'];
  if (voiceBase) {
    PLAYER_BASES.forEach((b) => makeButton(voiceBase, b, async () => {
      const a = await ensureVoices();
      const ok = a.playerVoice(curVoice(), b);
      setStatus(`playerVoice(${curVoice()}, '${b}') → ${ok}${ok ? ' — ' + lastLine(a) : ''}`);
    }, 'vox'));
  }
  if (voiceDealer) {
    DEALER_KEYS.forEach((k) => makeButton(voiceDealer, k.replace(/^d_/, '').replace('_', ' '), async () => {
      const a = await ensureVoices();
      const ok = a.dealerVoice(k);
      setStatus(`dealerVoice('${k}') → ${ok}`);
    }, 'vox'));
    makeButton(voiceDealer, 'preview voice', async () => {
      const a = await ensureVoices();
      const ok = a.previewVoice(curVoice());
      setStatus(`previewVoice(${curVoice()}) → ${ok}`);
    }, 'vox');
    makeButton(voiceDealer, 'stop voices', async () => {
      const a = await getAudio();
      a.stopVoices();
      setStatus('stopVoices()');
    }, 'vox');
  }
  const sayNumber = async (n) => {
    const a = await ensureVoices();
    const keys = a.numberLine(n);
    const vid = curVoice();
    keys.forEach((k, i) => setTimeout(() => { try { a.playerVoice(vid, k); } catch (_) { /* ignore */ } }, i * 720));
    setStatus(`numberLine(${n}) → ${keys.join(' + ') || '(none)'} via ${vid}`);
  };
  if (voiceNum) {
    makeButton(voiceNum, 'say', async () => {
      const inp = $('#voiceNumIn');
      await sayNumber(Math.max(1, Math.min(9999, Math.floor(Number(inp && inp.value) || 0))));
    }, 'vox');
  }
  const numPresets = [10, 25, 100, 125, 500, 1000, 2500];
  if (voiceNum) numPresets.forEach((n) => makeButton(voiceNum, 'n=' + n, async () => { await sayNumber(n); }, 'vox'));
  window.__pkrVoiceBoard = { bases: PLAYER_BASES.length, dealer: DEALER_KEYS.length, nums: numPresets.length + 1, ok: !!(voiceSel && voiceBase && voiceDealer && voiceNum) };

  const muteWrap = document.createElement('label');
  muteWrap.className = 'chk';
  muteWrap.innerHTML = '<input type="checkbox" id="muteChk"> <span>Mute</span>';
  mix.appendChild(muteWrap);
  muteWrap.querySelector('input').addEventListener('change', async (e) => {
    const a = await getAudio();
    a.setMuted(e.target.checked);
    setStatus('muted=' + e.target.checked);
  });

  if (!interactive) {
    document.querySelectorAll('.panel.board .btn, .panel.board input, .panel.board select').forEach((el) => { el.disabled = true; });
    document.querySelector('.panel.board').classList.add('inactive');
    const st = $('#manualStatus');
    if (st) st.textContent = 'test mode — soundboard controls are inactive';
  } else {
    const badge = $('#badge');
    if (badge) { badge.textContent = 'MANUAL'; badge.className = 'badge'; }
  }
}

// ------------------------------------------------------------------ boot
renderResults();
const forceManual = /[?&]manual=1/.test(location.search || '');
buildBoard(!info.isTest || forceManual);
if (info.isTest && forceManual) {
  // test-mode check of the interactive soundboard layout (no sound is triggered automatically)
  const counts = {
    sfx: document.querySelectorAll('#sfx .btn').length,
    chips: document.querySelectorAll('#chips .btn').length,
    chipDynInputs: document.querySelectorAll('#chips .dynwrap input').length,
    voiceBase: document.querySelectorAll('#voiceBase .btn').length,
    voiceDealer: document.querySelectorAll('#voiceDealer .btn').length,
    voiceNum: document.querySelectorAll('#voiceNum .btn').length,
    ambient: document.querySelectorAll('#amb .btn').length,
    music: document.querySelectorAll('#mus .btn').length,
    sliders: document.querySelectorAll('#mix input[type=range]').length,
    enabled: document.querySelectorAll('.panel.board .btn:not(:disabled)').length,
    total: document.querySelectorAll('.panel.board .btn').length,
  };
  record('manual board built', counts.sfx === SFX_NAMES.length && counts.chips === 11 && counts.chipDynInputs === 2 && counts.voiceBase === 17 && counts.voiceDealer === 18 && counts.voiceNum === 8
    && counts.ambient === 3 && counts.music === 3 && counts.sliders === 3 && counts.enabled === counts.total,
    JSON.stringify(counts));
  logLine('AUDIO-DEV manual board ready ' + JSON.stringify(counts));
  await sleep(250);
  try { await window.pkrAPI.capture('audio-dev-manual'); } catch (_) { /* ignore */ }
  await sleep(120);
  await window.pkrAPI.quit();
} else if (info.isTest) {
  logLine('AUDIO-TEST page loaded (test mode)');
  runSuite().catch(async (e) => {
    record('suite crashed', false, String(e && e.stack || e));
    logLine('AUDIO-TEST suite crashed: ' + String(e && e.stack || e));
    try { await window.pkrAPI.capture('audio-dev-check'); } catch (_) { /* ignore */ }
    try { await window.pkrAPI.quit(); } catch (_) { /* ignore */ }
  });
} else {
  logLine('AUDIO-DEV manual mode ready');
}
