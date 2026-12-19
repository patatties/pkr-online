// PKR dev world — screenshot / verification scenes for the 3D layer.
// Usage: electron . --test --page dev-world.html?scene=apartment --width 1600 --height 900 --test-shots <dir>
// `scene` may be a comma separated list: apartment,lounge,casino,hand,wardrobe,avatars,poses,dynamic,perf,fourcolor
import { PKRWorld } from './world/world.js';
import { Avatar } from './world/avatar.js';
import { randomAvatarConfig, defaultAvatarConfig } from './world/avatarData.js';

const info = await window.pkrAPI.info();
const log = (m) => { try { window.pkrAPI.log('[dev-world] ' + m); } catch (_) {} };
const hud = document.getElementById('hud');
const showHud = new URLSearchParams(location.search).has('hud');
const setHud = (t) => { if (hud && showHud) hud.textContent = t; };
window.addEventListener('error', (e) => log('ERROR ' + (e.message || e.error) + ' @' + (e.filename || '') + ':' + (e.lineno || '')));
window.addEventListener('unhandledrejection', (e) => log('REJECTION ' + (e.reason && (e.reason.stack || e.reason))));

const params = new URLSearchParams((location.search || '').replace(/^\?/, ''));
const sceneParam = params.get('scene') || 'apartment';
const scenes = sceneParam.split(',').map((s) => s.trim()).filter(Boolean);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sounds = [];
const stubAudio = {
  play(n) { sounds.push(n); }, startAmbient() {}, stopAmbient() {}, startMusic() {}, stopMusic() {},
};

const canvas = document.getElementById('gl');
// optional viewport override (for aspect tests inside a normal window): ?vw=1371&vh=588
const vw = params.get('vw'), vh = params.get('vh');
if (vw && vh) { canvas.style.inset = '0 auto auto 0'; canvas.style.width = vw + 'px'; canvas.style.height = vh + 'px'; }
const world = new PKRWorld(canvas, stubAudio);
window.__world = world; window.__PKR = { world, Avatar };

log(`info ${JSON.stringify(info)}`);
log(`scenes: ${scenes.join(', ')}`);

async function shot(name) {
  world.renderNow();
  const file = await window.pkrAPI.capture(name);
  log(`shot ${name} -> ${file}`);
  return file;
}

const NAMES = ['You', 'Maverick', 'Luna', 'BigSlick', 'Riverman', 'AceHigh', 'Dolly', 'Nutsy', 'Bluffer', 'Quads'];

const CFGS = {
  hero: { gender: 'm', skin: 2, face: 0, hairStyle: 3, hairColor: 1, facialHair: 1, eyeColor: 1, glasses: 0, hat: 0,
    shirt: { style: 2, color: 0 }, pants: { style: 0, color: 1 }, shoes: { style: 2, color: 2 }, accessory: 2 },
  female: { gender: 'f', skin: 1, face: 1, hairStyle: 4, hairColor: 3, facialHair: 0, eyeColor: 2, glasses: 1, hat: 0,
    shirt: { style: 5, color: 9 }, pants: { style: 0, color: 5 }, shoes: { style: 0, color: 0 }, accessory: 1 },
  cowboy: { gender: 'm', skin: 4, face: 3, hairStyle: 1, hairColor: 0, facialHair: 4, eyeColor: 0, glasses: 2, hat: 2,
    shirt: { style: 4, color: 7 }, pants: { style: 1, color: 4 }, shoes: { style: 1, color: 1 }, accessory: 0 },
  fedora: { gender: 'f', skin: 0, face: 0, hairStyle: 6, hairColor: 4, facialHair: 0, eyeColor: 1, glasses: 0, hat: 4,
    shirt: { style: 3, color: 1 }, pants: { style: 3, color: 2 }, shoes: { style: 0, color: 3 }, accessory: 0 },
  beanie: { gender: 'm', skin: 3, face: 2, hairStyle: 5, hairColor: 5, facialHair: 2, eyeColor: 2, glasses: 0, hat: 3,
    shirt: { style: 1, color: 4 }, pants: { style: 2, color: 0 }, shoes: { style: 0, color: 5 }, accessory: 0 },
  cap: { gender: 'f', skin: 5, face: 3, hairStyle: 7, hairColor: 0, facialHair: 0, eyeColor: 3, glasses: 0, hat: 1,
    shirt: { style: 2, color: 6 }, pants: { style: 0, color: 0 }, shoes: { style: 0, color: 4 }, accessory: 0 },
};

function makeSeats(n, seed = 1, heroCfg = CFGS.hero) {
  const out = [];
  for (let i = 0; i < n; i++) {
    if (i === 0) { out.push({ name: NAMES[0], avatarConfig: heroCfg, flag: 'gb', isHero: true }); continue; }
    const cfg = i === 1 && n >= 6 ? CFGS.female : randomAvatarConfig(seed * 31 + i * 7);
    out.push({ name: NAMES[i % NAMES.length], avatarConfig: cfg, flag: ['us', 'gb', 'de', 'fr', 'se', 'ca', 'au', 'es', 'nl', 'br'][i % 10], isHero: false });
  }
  return out;
}

function pickCards() {
  // As Kh | board Ad Qc Jd Th 9s | opponents: Ac Kc, Qd Qh, Js Jc, 9d 8d, 7h 7c, 6s 5s, 4h 3h, 2c 2d? keep unique
  const hole = [[51, 46], [48, 44], [41, 42], [39, 36], [29, 25], [22, 20], [16, 13], [10, 7], [5, 4], [2, 1]];
  const board = [49, 40, 37, 34, 31];
  return { hole, board };
}

async function stageTable(o) {
  const n = o.seats || 6;
  world.showTable(o.room, n);
  world.enableDealer(!!o.dealerOn);
  const seats = makeSeats(n, o.seed || 1, o.heroCfg || CFGS.hero);
  world.setSeats(seats);
  const stacks = [];
  for (let i = 0; i < n; i++) stacks.push(seats[i] ? 950 + ((i * 373 + (o.seed || 1) * 137) % 1900) : null);
  world.setStacks(stacks);
  world.setDealer(o.dealer ?? 2);
  const { hole, board } = pickCards();
  const revealed = new Set(o.revealed || []);
  for (let i = 0; i < n; i++) {
    if (!seats[i]) continue;
    await world.dealHole(i, hole[i % hole.length], i === 0 || revealed.has(i));
  }
  const nb = o.boardCount ?? 0;
  if (nb > 0) await world.dealBoard(board.slice(0, nb));
  if (o.bets) for (const [s, amt] of o.bets) await world.bet(s, amt);
  if (o.pot) world.setPot(o.pot);
  log(`staged ${o.room} n=${n} pot=${world.potAmount} potVisible=${!!(world.potStack && world.potStack.parent)} label=${world.table.potLabel.sprite.visible} dealer=${!!world._dealerAvatar} post=${world.postStatus}`);
  world.setActive(o.active ?? -1);
  return { seats, stacks, board, hole };
}

// Measure the on-screen bounding box of the table, all avatars and all name plates in
// screen fractions (x right, y down) using the real three.js camera + view offset.
function measureFrame(world) {
  const cam = world.camera, n = world.seatCount;
  const v = new world.camera.position.constructor();
  const right = new world.camera.position.constructor(), up = new world.camera.position.constructor(), fwd = new world.camera.position.constructor();
  cam.matrixWorld.extractBasis(right, up, fwd);
  let lo = [9, 9, 9, 9]; let hi = [-9, -9, -9, -9]; let who = ['', '', '', ''];
  const cons = (name, x, y, z) => {
    v.set(x, y, z).project(cam);
    const sx = (v.x + 1) / 2, sy = (1 - v.y) / 2;
    if (sx < lo[0]) { lo[0] = sx; who[0] = name; }
    if (sx > hi[0]) { hi[0] = sx; who[1] = name; }
    if (sy < lo[1]) { lo[1] = sy; who[2] = name; }
    if (sy > hi[1]) { hi[1] = sy; who[3] = name; }
  };
  const corners = (name, c, hw, hh) => {
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) cons(name, c.x + right.x * hw * sx + up.x * hh * sy, c.y + right.y * hw * sx + up.y * hh * sy, c.z + right.z * hw * sx + up.z * hh * sy);
  };
  for (let i = 0; i < n; i++) {
    const av = world.avatars[i]; if (!av) continue;
    const p = av.root.position, rot = av.root.rotation.y, f = [Math.sin(rot), Math.cos(rot)], sd = [Math.cos(rot), -Math.sin(rot)];
    const W2 = (lx, y, lz) => [p.x + sd[0] * lx + f[0] * lz, y, p.z + sd[1] * lx + f[1] * lz];
    cons('av' + i + '-headtop', ...W2(0, 1.50, 0.02));
    cons('av' + i + '-htopL', ...W2(-0.14, 1.47, 0.02)); cons('av' + i + '-htopR', ...W2(0.14, 1.47, 0.02));
    cons('av' + i + '-headL', ...W2(-0.21, 1.40, 0.02)); cons('av' + i + '-headR', ...W2(0.21, 1.40, 0.02));
    cons('av' + i + '-shL', ...W2(-0.36, 1.02, 0.04)); cons('av' + i + '-shR', ...W2(0.36, 1.02, 0.04));
    if (i === 0) { cons('av0-shLowL', ...W2(-0.38, 0.92, 0.16)); cons('av0-shLowR', ...W2(0.38, 0.92, 0.16)); }
    const pl = world.table.plates[i];
    if (i > 0) corners('plate' + i, pl.sprite.position, 0.70 * 0.5, 0.20 * 0.5);
    const bl = world.table.betLabels[i];
    if (bl.sprite.visible) corners('bet' + i, bl.sprite.position, 0.56 * 0.5, 0.168 * 0.5);
  }
  for (let k = 0; k < 36; k++) {
    const a = k / 36 * Math.PI * 2;
    for (const y of [0.70, 0.80, 0.875]) cons('rail', 1.855 * Math.sin(a), y, 1.005 * Math.cos(a));
  }
  for (const sx of [-0.52, 0.52]) for (const sz of [-0.42, -0.16]) cons('board', sx, 0.765, sz);
  for (const hx of [-0.19, 0.19]) for (const hz of [0.47, 0.73]) cons('herocards', hx, 0.745, hz);
  corners('pot', world.table.potLabel.sprite.position, 0.72 * 0.5, 0.20 * 0.5);
  if (world._dealerAvatar) {
    const p = world._dealerAvatar.root.position, rot = world._dealerAvatar.root.rotation.y, sd = [Math.cos(rot), -Math.sin(rot)];
    const D = (lx, y) => cons('dealer', p.x + sd[0] * lx, y, p.z + sd[1] * lx);
    // seated dealer: head top ~1.58, shoulders ~1.02
    D(0, 1.58); D(-0.17, 1.54); D(0.17, 1.54); D(-0.34, 1.02); D(0.34, 1.02);
  }
  // HUD-safe area: x 0.02..0.79, y 0.11..0.79
  const viol = Math.max(0.02 - lo[0], hi[0] - 0.79, 0.11 - lo[1], hi[1] - 0.79);
  return { lo, hi, who, viol };
}

function clearExtraAvatars() {
  if (world._devAvatars) { for (const a of world._devAvatars) { world.scene.remove(a.root); a.dispose(); } }
  world._devAvatars = [];
}

// ------------------------------------------------------------------ scenes --
const SCENES = {
  async apartment() {
    await stageTable({ room: 'apartment', seats: 6, seed: 3, dealer: 2, boardCount: 4, bets: [[1, 75], [2, 150], [3, 150], [4, 75]], pot: 600, active: 5, revealed: [2] });
    world.say(3, 'Nice flop!');
    await sleep(250);
    await shot('room-apartment-hero');
    world.setCameraPreset('wide');
    await sleep(1700);
    await shot('room-apartment-wide');
    world.setCameraPreset('close');
    await sleep(1500);
    await shot('room-apartment-close');
  },

  async lounge() {
    await stageTable({ room: 'lounge', seats: 6, seed: 5, dealer: 1, boardCount: 3, bets: [[2, 50], [4, 50]], pot: 175, active: 0, revealed: [] });
    world.say(1, 'Good luck all');
    await sleep(250);
    await shot('room-lounge-hero');
    world.setCameraPreset('wide');
    await sleep(1700);
    await shot('room-lounge-wide');
  },

  async casino() {
    await stageTable({ room: 'casino', seats: 10, seed: 7, dealer: 3, boardCount: 5, bets: [[2, 250], [4, 250], [6, 250], [8, 250]], pot: 1250, active: 9, revealed: [6] });
    world.say(6, 'All in next!');
    await sleep(250);
    await shot('room-casino-10-hero');
    world.setCameraPreset('wide');
    await sleep(1700);
    await shot('room-casino-10-wide');
    world.setCameraPreset('top');
    await sleep(1600);
    await shot('room-casino-10-top');
  },

  async hand() {
    await stageTable({ room: 'lounge', seats: 10, seed: 11, dealer: 4, boardCount: 5, bets: [[1, 400], [3, 400], [6, 400], [8, 400]], pot: 2850, active: 8, revealed: [1, 6] });
    world.say(1, 'I call.');
    world.say(6, 'Show me what you got');
    world.emote(3, 'goodluck');
    await sleep(900);
    await shot('hand-hero');
    world.setCameraPreset('close');
    await sleep(1500);
    await shot('hand-close');
    world.setCameraPreset('top');
    await sleep(1600);
    await shot('hand-top');
  },

  async wardrobe() {
    world.showWardrobe(CFGS.hero);
    await sleep(600);
    await shot('wardrobe-male');
    world.updateWardrobeAvatar(CFGS.female);
    await sleep(600);
    world.dragWardrobe(-40, 0);
    await sleep(300);
    await shot('wardrobe-female');
    world.updateWardrobeAvatar(CFGS.fedora);
    await sleep(500);
    await shot('wardrobe-fedora');
  },

  async avatars() {
    // line-up of six different configs in the wardrobe room
    world.showWardrobe(CFGS.hero);
    if (world.wardrobe.avatar) world.wardrobe.avatar.setVisible(false);
    const list = [CFGS.hero, CFGS.female, CFGS.cowboy, CFGS.fedora, CFGS.beanie, CFGS.cap];
    const xs = [-1.62, -0.97, -0.33, 0.33, 0.97, 1.62];
    world._devSetCam({ tx: 0, ty: 0.92, tz: 0, yaw: 0, pitch: 0.04, dist: 2.95, fov: 52 });
    clearExtraAvatars();
    list.forEach((cfg, i) => {
      const av = new Avatar(cfg, { pose: 'stand' });
      av.root.position.set(xs[i], 0, (i % 2) * 0.12);
      av.root.rotation.y = (i % 2 ? -1 : 1) * 0.16;
      av.setExpression(i % 3 === 0 ? 'happy' : i % 3 === 1 ? 'smile' : 'cool');
      world.scene.add(av.root);
      world._devAvatars.push(av);
    });
    await sleep(900);
    await shot('avatars-lineup');
    // close-ups
    clearExtraAvatars();
    const closeCfg = [['avatar-closeup-male', CFGS.hero], ['avatar-closeup-female', CFGS.female], ['avatar-closeup-cowboy', CFGS.cowboy], ['avatar-closeup-beanie', CFGS.beanie]];
    for (const [name, cfg] of closeCfg) {
      const av = new Avatar(cfg, { pose: 'stand' });
      av.setExpression(cfg === CFGS.female ? 'smile' : cfg === CFGS.cowboy ? 'cool' : 'smile');
      world.scene.add(av.root);
      world._devAvatars.push(av);
      world._devSetCam({ tx: 0, ty: 1.6, tz: 0.02, yaw: 0.16, pitch: 0.035, dist: 1.02, fov: 32 });
      await sleep(350);
      await shot(name);
      clearExtraAvatars();
    }
    world._devSetCam({ tx: 0.36, ty: 0.95, tz: 0, yaw: 0, pitch: 0.05, dist: 3.05, fov: 36 });
  },

  async poses() {
    world.showTable('apartment', 6);
    const seats = makeSeats(6, 21);
    world.setSeats(seats);
    world.setStacks([1500, 1240, 980, 2100, 760, 1320]);
    world.setDealer(3);
    const { hole, board } = pickCards();
    for (let i = 0; i < 6; i++) await world.dealHole(i, hole[i], i === 0 || i === 2);
    await world.dealBoard(board.slice(0, 3));
    world.setPot(450); world.setActive(3);
    // low-ish camera that shows far-side avatars face-on
    // (target shifted left/down to compensate the HUD view offset so the table sits centred in this dev shot)
    world._devSetCam({ tx: -0.58, ty: 0.77, tz: -0.15, yaw: 0.0, pitch: 0.34, dist: 4.5, fov: 42 });
    await sleep(500);
    // pose group 1
    const p1 = [world.act(1, 'raise'), world.act(2, 'think'), world.act(3, 'win'), world.act(4, 'check'), world.act(5, 'call')];
    world.emote(2, 'laugh');
    world.say(1, 'Raise!');
    await sleep(750);
    await shot('poses-raise-win-laugh');
    await Promise.all(p1);
    await sleep(2400);
    // pose group 2
    const p2 = [world.act(1, 'fold'), world.act(2, 'lose'), world.act(3, 'show'), world.act(4, 'allin'), world.act(5, 'think')];
    world.emote(1, 'tilt'); world.emote(3, 'applaud'); world.emote(4, 'shipit');
    await sleep(820);
    await shot('poses-fold-lose-allin');
    await Promise.all(p2);
    await sleep(2300);
    // side/high shot with more emote poses
    const p3 = [world.emote(1, 'cool'), world.emote(2, 'cry'), world.emote(3, 'party'), world.emote(4, 'zzz'), world.emote(5, 'thanks')];
    await sleep(1000);
    await shot('poses-emotes');
    await Promise.all(p3);
  },

  async dynamic() {
    await stageTable({ room: 'lounge', seats: 6, seed: 13, dealer: 2, boardCount: 4, bets: [[1, 100], [2, 100], [4, 100]], pot: 450, active: 3, revealed: [4] });
    world.say(4, 'Interesting…');
    world.setDynamicCamera(true);
    await sleep(1900);
    await shot('dynamic-cam-1');
    await sleep(5200);
    await shot('dynamic-cam-2');
    await sleep(5600);
    await shot('dynamic-cam-3');
    await sleep(5600);
    await shot('dynamic-cam-4');
    world.setDynamicCamera(false);
  },

  async dealer() {
    for (const [room, n, seed] of [['apartment', 6, 3], ['lounge', 10, 41], ['casino', 6, 43]]) {
      await stageTable({ room, seats: n, seed, dealer: 2, dealerOn: true, boardCount: 3, bets: [[1, 75], [2, 150]], pot: 420, active: 1, revealed: [2] });
      world.say(2, 'Good luck!');
      await sleep(320);
      await shot(`dealer-${room}-${n}-hero`);
      const m = measureFrame(world);
      log(`FRAME-DEALER ${room} n=${n} hero x=[${m.lo[0].toFixed(3)} ${m.who[0]} .. ${m.hi[0].toFixed(3)} ${m.who[1]}] y=[${m.lo[1].toFixed(3)} ${m.who[2]} .. ${m.hi[1].toFixed(3)} ${m.who[3]}] viol=${m.viol.toFixed(3)}`);
      const dg = world.getDebugInfo();
      log(`DEALER ${room} n=${n} dealer=${dg.dealer} dealerReady=${dg.dealerReady} post=${dg.post} pos=${JSON.stringify(world._dealerAvatar ? world._dealerAvatar.root.position : null)} calls=${dg.drawCalls}`);
      world.setCameraPreset('wide');
      await sleep(1700);
      await shot(`dealer-${room}-${n}-wide`);
    }
    world.setCameraPreset('hero');
    await sleep(1500);
  },

  async peek() {
    await stageTable({ room: 'lounge', seats: 6, seed: 47, dealer: 2, dealerOn: true, boardCount: 3, bets: [[3, 50]], pot: 200, active: 0, revealed: [] });
    world.setDynamicCamera(true);
    await sleep(300);
    // non-hero peek: seat 1
    const p1 = world.peekCards(1);
    await sleep(900);
    await shot('peek-cam-seat1');
    log(`PEEK seat1 mid eventCam=${world.getDebugInfo().eventCam} cam=${JSON.stringify(world.getDebugInfo().camera)}`);
    await p1;
    await sleep(300);
    log(`PEEK seat1 done eventCam=${world.getDebugInfo().eventCam} cam=${JSON.stringify(world.getDebugInfo().camera)}`);
    // hero peek
    const p0 = world.peekCards(0);
    await sleep(950);
    await shot('peek-cam-hero');
    await p0;
    await sleep(300);
    await shot('peek-cam-after');
    log(`PEEK hero done eventCam=${world.getDebugInfo().eventCam} preset=${world.getDebugInfo().preset} cam=${JSON.stringify(world.getDebugInfo().camera)}`);
    world.setDynamicCamera(false);
  },

  async dealcam() {
    await stageTable({ room: 'lounge', seats: 6, seed: 53, dealer: 2, dealerOn: true, boardCount: 0, bets: [[1, 100], [2, 100], [4, 100]], pot: 350, active: 3, revealed: [1] });
    world.setDynamicCamera(true);
    await sleep(400);
    const { board } = pickCards();
    const dp = world.dealBoard(board.slice(0, 5));
    await sleep(950);
    await shot('deal-cam-flip1');
    log(`DEALCAM mid eventCam=${world.getDebugInfo().eventCam} cam=${JSON.stringify(world.getDebugInfo().camera)}`);
    await sleep(420);
    await shot('deal-cam-flip2');
    await sleep(420);
    await shot('deal-cam-flip3');
    await dp;
    await sleep(500);
    await shot('deal-cam-after');
    log(`DEALCAM done eventCam=${world.getDebugInfo().eventCam} preset=${world.getDebugInfo().preset} cam=${JSON.stringify(world.getDebugInfo().camera)} board=${world.board.length}`);
    world.setDynamicCamera(false);
  },

  async wincam() {
    await stageTable({ room: 'apartment', seats: 6, seed: 59, dealer: 2, dealerOn: true, boardCount: 5, bets: [], pot: 850, active: 2, revealed: [2] });
    world.setDynamicCamera(true);
    await sleep(400);
    const w1 = world.act(2, 'win');
    const a1 = world.awardPot([2]);
    await sleep(900);
    await shot('wincam-seat2');
    log(`WINCAM mid eventCam=${world.getDebugInfo().eventCam} cam=${JSON.stringify(world.getDebugInfo().camera)}`);
    await Promise.all([w1, a1]);
    await sleep(400);
    log(`WINCAM done eventCam=${world.getDebugInfo().eventCam} preset=${world.getDebugInfo().preset} cam=${JSON.stringify(world.getDebugInfo().camera)}`);
    // hero wins
    world.setPot(1200);
    await sleep(200);
    const w0 = world.act(0, 'win');
    const a0 = world.awardPot([0]);
    await sleep(950);
    await shot('wincam-hero');
    await Promise.all([w0, a0]);
    await sleep(400);
    await shot('wincam-after');
    world.setDynamicCamera(false);
  },

  async guard() {
    // Director gating test: before a hand → hero view; after a bot acts → cut to that bot;
    // hero to act → hero view; after awardPot → hero view and no more cuts until the next hand.
    world.showTable('lounge', 6);
    world.enableDealer(true);
    const seats = makeSeats(6, 71);
    world.setSeats(seats);
    world.setStacks([1000, 950, 1100, 1025, 980, 1200]);
    world.setDynamicCamera(true);
    const cam = () => { const g = world.camGoal; return `${g.dist.toFixed(2)}/${g.fov}/${g.tx.toFixed(2)},${g.tz.toFixed(2)} dcam=${world.getDebugInfo().eventCam} hand=${!!world._handActive}`; };
    await sleep(4500);
    const pre = cam(); log(`GUARD pre-hand camGoal=${pre} (expect 5.95/42 hero)`);
    await shot('guard-1-prehand-hero');
    const { hole, board } = pickCards();
    for (let i = 0; i < 6; i++) await world.dealHole(i, hole[i], i === 0);
    await sleep(800);
    log(`GUARD after-deal camGoal=${cam()} (expect hero)`);
    await world.act(1, 'call');
    await sleep(700);
    const afterAct = cam(); log(`GUARD after-act1 camGoal=${afterAct} (expect ~1.5-1.8/31 close-up on seat 1)`);
    await shot('guard-2-bot-action-cut');
    await world.act(2, 'raise');
    await sleep(900);
    await shot('guard-2b-bot-action-cut');
    world.setActive(0);
    await sleep(1100);
    log(`GUARD hero-turn camGoal=${cam()} (expect hero)`);
    await shot('guard-3-hero-turn');
    world.setPot(350);
    await sleep(600);
    log(`GUARD before-award camGoal=${cam()} (expect hero, no random cut while hero acts)`);
    await world.awardPot([1]);
    await sleep(400);
    log(`GUARD after-award camGoal=${cam()} hand=${!!world._handActive} (expect hero, hand=false)`);
    await sleep(5200);
    log(`GUARD idle camGoal=${cam()} (expect hero)`);
    await shot('guard-4-idle-hero');
    world.setDynamicCamera(false);
    // dealer close-up look check (camera in front of the dealer)
    await sleep(300);
    const d = world._dealerAvatar.root.position, ry = world._dealerAvatar.root.rotation.y;
    const fx = Math.sin(ry), fz = Math.cos(ry);
    const cx = d.x + fx * 2.15 + Math.cos(ry) * 0.55, cz = d.z + fz * 2.15 - Math.sin(ry) * 0.55;
    const dx = cx - d.x, dz = cz - d.z, dh = Math.hypot(dx, dz);
    world.camGoal = { tx: d.x, ty: 1.2, tz: d.z, yaw: Math.atan2(dx, dz), pitch: Math.atan2(0.04, dh), dist: Math.hypot(dh, 0.04), fov: 30 };
    world.camState = { ...world.camGoal };
    await sleep(500);
    await shot('guard-5-dealer-closeup');
  },

  async dyndebug() {
    await stageTable({ room: 'casino', seats: 6, seed: 61, dealer: 2, dealerOn: true, boardCount: 3, bets: [[1, 0.05], [3, 0.05]], pot: 0.15, active: 2, revealed: [] });
    const orig = world._nextDynShot.bind(world);
    world._nextDynShot = () => {
      orig();
      const g = world.camGoal; const d = world._dealerAvatar ? world._dealerAvatar.root.position : null;
      const avs = [];
      for (let i = 0; i < world.seatCount; i++) if (world.avatars[i]) avs.push(Math.hypot(g.tx - world.avatars[i].root.position.x, g.tz - world.avatars[i].root.position.z).toFixed(2));
      log(`DYNSHOT kind=${world.dynLastKind} seat=${world.dynLastSeat} goal={tx:${g.tx.toFixed(2)},ty:${g.ty.toFixed(2)},tz:${g.tz.toFixed(2)},yaw:${g.yaw.toFixed(2)},pitch:${g.pitch.toFixed(2)},dist:${g.dist.toFixed(2)},fov:${g.fov}} dealerXZdist=${d ? Math.hypot(g.tx - d.x, g.tz - d.z).toFixed(2) : '-'} avatarXZdists=[${avs.join(',')}]`);
    };
    world.setDynamicCamera(true);
    await sleep(22000);
    world.setDynamicCamera(false);
  },

  async perf() {
    await stageTable({ room: 'casino', seats: 10, seed: 17, dealer: 5, boardCount: 5, bets: [[1, 200], [3, 200], [5, 200], [7, 200], [9, 200]], pot: 2100, active: 2, revealed: [5] });
    await sleep(1200);
    const samples = [];
    for (let k = 0; k < 8; k++) { await sleep(500); samples.push(world.getDebugInfo().fps); }
    const dbg = world.getDebugInfo();
    log(`PERF casino-10 1600x900 dpr${window.devicePixelRatio} fps samples=${samples.join(',')} avg=${Math.round(samples.reduce((a, b) => a + b, 0) / samples.length)} drawCalls=${dbg.drawCalls} tris=${dbg.triangles} post=${dbg.post} dealer=${dbg.dealer}`);
    world.setQuality('low'); await sleep(900);
    const loS = []; for (let k = 0; k < 4; k++) { await sleep(400); loS.push(world.getDebugInfo().fps); }
    log(`PERF-LOW casino-10 fps samples=${loS.join(',')} drawCalls=${world.getDebugInfo().drawCalls} post=${world.getDebugInfo().post} canvas=${JSON.stringify(world.getDebugInfo().camera)} dpr=${world.renderer.getPixelRatio()}`);
    world.setQuality('high'); await sleep(900);
    setHud(`fps ${samples.join(' / ')} avg ${Math.round(samples.reduce((a, b) => a + b, 0) / samples.length)} | calls ${dbg.drawCalls}`);
    await shot('perf-casino-10');
  },

  async fourcolor() {
    world.setFourColorDeck(true);
    await stageTable({ room: 'apartment', seats: 6, seed: 23, dealer: 0, boardCount: 5, bets: [[2, 50], [5, 50]], pot: 225, active: 0, revealed: [] });
    await sleep(300);
    await shot('fourcolor-deck-hero');
    world.setCameraPreset('close');
    await sleep(1500);
    await shot('fourcolor-deck-close');
    world.setFourColorDeck(false);
  },

  async frame() {
    for (const n of [6, 10]) {
      const seed = n === 6 ? 31 : 37;
      await stageTable({ room: 'lounge', seats: n, seed, dealer: 2, boardCount: 5, bets: [[1, 125], [Math.min(2, n - 1), 125], [n - 2, 125]], pot: 1125, active: 1, revealed: [2] });
      world.say(1, 'Call.');
      for (const preset of ['hero', 'top', 'wide', 'close']) {
        world.setCameraPreset(preset);
        await sleep(1700);
        const m = measureFrame(world);
        log(`FRAME n=${n} ${preset} x=[${m.lo[0].toFixed(3)} ${m.who[0]} .. ${m.hi[0].toFixed(3)} ${m.who[1]}] y=[${m.lo[1].toFixed(3)} ${m.who[2]} .. ${m.hi[1].toFixed(3)} ${m.who[3]}] viol=${m.viol.toFixed(3)}`);
        if (preset !== 'close') await shot(`frame-${n}-${preset}`);
      }
      world.setCameraPreset('hero');
      await sleep(1600);
    }
  },

  async quality() {
    await stageTable({ room: 'apartment', seats: 6, seed: 29, dealer: 1, boardCount: 3, bets: [[2, 100], [4, 100]], pot: 325, active: 2, revealed: [] });
    await sleep(400);
    await shot('quality-high');
    const hi = world.getDebugInfo();
    world.setQuality('low');
    await sleep(500);
    await shot('quality-low');
    const lo = world.getDebugInfo();
    log(`QUALITY high dpr=${world.renderer.getPixelRatio()} shadowHigh=${hi.quality} -> low fps=${lo.fps} drawCalls=${lo.drawCalls} avatars=${lo.avatars} pot=${lo.pot}`);
    world.setQuality('high');
    await sleep(500);
    log(`QUALITY back to high: ${JSON.stringify(world.getDebugInfo())}`);
    await shot('quality-high-again');
    shutdownCheck();
  },

  async speedtest() {
    // exercise the public API end-to-end at fast speed
    world.setSpeed(1.6);
    world.showTable('apartment', 6);
    world.setSeats(makeSeats(6, 4));
    world.setStacks([1000, 1000, 1000, 1000, 1000, 1000]);
    world.setDealer(0); world.setActive(1);
    const { hole, board } = pickCards();
    for (let i = 0; i < 6; i++) await world.dealHole(i, hole[i], i === 0);
    await world.dealBoard(board.slice(0, 3));
    await world.bet(1, 20); await world.bet(2, 40); await world.bet(0, 40);
    await world.collectBets(); world.setPot(120);
    await world.dealBoard(board.slice(0, 5));
    await world.revealHole(2, hole[2]);
    await world.setPot(240);
    await world.awardPot([0, 2]);
    world.setStacks([1240, 980, 1020, 1000, 1000, 1000]);
    await world.act(0, 'win'); await world.act(1, 'lose'); await world.act(2, 'show');
    await world.muckHole(1);
    world.setStatus(3, 'sitout'); world.setStatus(4, 'out');
    world.say(0, 'Ship it!'); world.emote(2, 'goodhand');
    await sleep(1200);
    world.setCameraPreset('wide'); await sleep(1400);
    await shot('speedtest-end');
    log(`speedtest ok ${JSON.stringify(world.getDebugInfo())} sounds=${[...new Set(sounds)].join(',')}`);
    world.setSpeed(1);
  },
};

// dev-only direct camera setter (instant) used for close-ups / line-ups
world._devSetCam = (p) => { world._setCamGoal(p, true); world._applyCamera(); };
function shutdownCheck() {
  world.hideAll();
  const d = world.getDebugInfo();
  log(`hideAll -> mode=${d.mode} ready=${d.ready} avatars=${d.avatars}`);
}

async function main() {
  for (const name of scenes) {
    if (!SCENES[name]) { log(`unknown scene ${name}`); continue; }
    setHud(`scene: ${name}`);
    log(`--- scene ${name} ---`);
    try {
      await SCENES[name]();
      log(`scene ${name} done: ${JSON.stringify(world.getDebugInfo())}`);
    } catch (err) {
      log(`scene ${name} FAILED: ${err && (err.stack || err)}`);
      try { await shot('error-' + name); } catch (_) {}
    }
  }
  log('DEVWORLD done ' + JSON.stringify(world.getDebugInfo()));
  await sleep(150);
  try { window.pkrAPI.quit(); } catch (_) {}
}
main();
