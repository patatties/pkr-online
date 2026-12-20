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
  play(n) { sounds.push(n); }, playChips(n, opts) { sounds.push(['chips', n, opts || null]); }, startAmbient() {}, stopAmbient() {}, startMusic() {}, stopMusic() {},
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

// AvatarConfig v2 looks (catalog: avatarData.js AVATAR_CATALOG) — models bm04 Lars / fp02 Nora.
const L = (model, hair, color, glasses = 'glasses.none', extra = {}) => ({ v: 2, model, slots: { hair: { id: hair, ...(color ? { color } : {}) }, glasses: { id: glasses } }, ...extra });
const CFGS = {
  hero:    L('bm04', 'hair.crop', 'espresso'),                                   // default hero look (Lars, short crop espresso)
  nora:    L('fp02', 'hair.wave', 'chestnut'),                                   // Nora, wavy bob chestnut
  female:  L('fp02', 'hair.wave', 'chestnut', 'glasses.classic'),                // seat 1 in dev scenes
  noraKnot: L('fp02', 'hair.knot', 'copper', 'glasses.amber'),
  noraCrop: L('fp02', 'hair.crop', 'honey', 'glasses.sunglasses'),
  larsKnot: L('bm04', 'hair.knot', 'black', 'glasses.classic'),
  larsWave: L('bm04', 'hair.wave', 'copper'),
  larsBald: L('bm04', 'hair.none', null, 'glasses.sunglasses'),
  larsSilver: L('bm04', 'hair.crop', 'silver'),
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
  await world.showTable(o.room, n);
  world.enableDealer(!!o.dealerOn);
  const seats = makeSeats(n, o.seed || 1, o.heroCfg || CFGS.hero);
  await world.setSeats(seats);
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
  log(`staged ${o.room} n=${n} pot=${world.potAmount} potVisible=${!!(world.potStack && world.potStack.parent)} label=${world.table.potLabel.sprite.visible} dealer=${!!world._dealerAvatar} post=${world.postStatus} avatar=${world.getDebugInfo().avatar} hair=${JSON.stringify(world.getDebugInfo().hair)}`);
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
  const V = world.camera.position.constructor;
  for (let i = 0; i < n; i++) {
    const av = world.avatars[i]; if (!av) continue;
    const p = av.root.position, rot = av.root.rotation.y, f = [Math.sin(rot), Math.cos(rot)], sd = [Math.cos(rot), -Math.sin(rot)];
    const h = av.getHeadWorldPos(new V());
    const tall = av.modelId === 'bm04';
    const top = tall ? 0.235 : 0.22, hw = tall ? 0.125 : 0.112;
    const W2 = (lx, y, lz) => [p.x + sd[0] * lx + f[0] * lz, y, p.z + sd[1] * lx + f[1] * lz];
    cons('av' + i + '-headtop', h.x, h.y + top, h.z);
    for (const sg of [-1, 1]) {
      cons('av' + i + '-htop' + sg, h.x + sd[0] * hw * 0.8 * sg, h.y + top - 0.03, h.z + sd[1] * hw * 0.8 * sg);
      cons('av' + i + '-head' + sg, h.x + sd[0] * hw * sg, h.y + 0.04, h.z + sd[1] * hw * sg);
      cons('av' + i + '-sh' + sg, ...W2(0.30 * sg, h.y - 0.42, 0.12));
    }
    if (i === 0) { cons('av0-lowL', ...W2(-0.33, 0.90, 0.30)); cons('av0-lowR', ...W2(0.33, 0.90, 0.30)); }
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
    // seated dealer (GLB rig, head bone ~1.26/1.35 + 0.23): head top ~1.55, shoulders ~0.92
    const dh = world._dealerAvatar.getHeadWorldPos(new V());
    cons('dealer-headtop', dh.x, dh.y + 0.235, dh.z); cons('dealer-hL', dh.x - 0.13, dh.y + 0.04, dh.z); cons('dealer-hR', dh.x + 0.13, dh.y + 0.04, dh.z);
    D(-0.32, dh.y - 0.42); D(0.32, dh.y - 0.42);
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

  // wardrobe framing probe: projects the seated figure (hair top incl. knot, stool, elbows) through the real
  // wardrobe camera for both models / hairstyles at the current canvas size (?vw=&vh= for aspect tests).
  async wframe() {
    const V = world.camera.position.constructor;
    const looks = [['larsCrop', CFGS.hero], ['larsKnot', CFGS.larsKnot], ['noraWave', CFGS.nora], ['noraKnot', CFGS.noraKnot]];
    for (const [name, cfg] of looks) {
      await world.showWardrobe(cfg);
      await sleep(450);
      const cam = world.camera, av = world.wardrobe.avatar;
      const h = av.getHeadWorldPos(new V());
      const knot = cfg.slots.hair.id === 'hair.knot', tall = cfg.model === 'bm04';
      const top = knot ? (tall ? 0.30 : 0.275) : (tall ? 0.235 : 0.22);
      const pts = [['top', 0, h.y + top, 0], ['bunL', -0.11, h.y + top - 0.06, 0], ['bunR', 0.11, h.y + top - 0.06, 0], ['stoolL', -0.26, 0.02, 0.02], ['stoolR', 0.26, 0.02, 0.02], ['elbL', -0.36, 0.86, 0.1], ['elbR', 0.36, 0.86, 0.1], ['base', 0, 0.0, 0.0]];
      let x0 = 9, x1 = -9, y0 = 9, y1 = -9, w = ['', '', '', ''];
      for (const [n, x, y, z] of pts) { const p = new V(x, y, z).project(cam); const sx = (p.x + 1) / 2, sy = (1 - p.y) / 2; if (sx < x0) { x0 = sx; w[0] = n; } if (sx > x1) { x1 = sx; w[1] = n; } if (sy < y0) { y0 = sy; w[2] = n; } if (sy > y1) { y1 = sy; w[3] = n; } }
      log(`WFRAME ${name} canvas=${world.renderer.domElement.width}x${world.renderer.domElement.height} x=[${x0.toFixed(3)} ${w[0]} .. ${x1.toFixed(3)} ${w[1]}] y=[${y0.toFixed(3)} ${w[2]} .. ${y1.toFixed(3)} ${w[3]}]`);
      if (name === 'larsKnot' || name === 'noraKnot') await shot('wframe-' + name);
    }
  },

  async wardrobe() {
    await world.showWardrobe(CFGS.hero);
    await sleep(700);
    await shot('wardrobe-male');
    await world.updateWardrobeAvatar(CFGS.nora);       // live model swap (bm04 -> fp02)
    await sleep(700);
    world.dragWardrobe(-40, 0);
    await sleep(300);
    await shot('wardrobe-female');
    await world.updateWardrobeAvatar(CFGS.noraKnot);   // same model: live hair.set + glasses (amber) only
    await sleep(500);
    await shot('wardrobe-fedora');
    await world.updateWardrobeAvatar(CFGS.noraCrop);
    await sleep(500);
    await shot('wardrobe-crop');
    log(`WARDROBE avatar=${JSON.stringify(world.wardrobe.avatar.look)} hairDetail=${world.wardrobe.avatar.hairDetail} model=${world.wardrobe.avatar.modelId}`);
  },

  // ONE integrated player (Nora, wave/chestnut) at the hero seat + probe cameras around her.
  async single() {
    const room = params.get('room') || 'lounge';
    await world.showTable(room, 6);
    world.enableDealer(false);
    await world.setSeats([{ name: 'Nora', avatarConfig: CFGS.nora, flag: 'gb', isHero: true }]);
    world.setStacks([1500]);
    await world.dealHole(0, [51, 46], true);
    await sleep(300);
    await shot('single-hero');
    const av = world.avatars[0], V = world.camera.position.constructor;
    const h = av.getHeadWorldPos(new V()), R = 1.46;
    const probe = async (name, tx, ty, tz, yaw, pitch, dist, fov) => {
      world.camGoal = { tx, ty, tz, yaw, pitch, dist, fov }; world.camK = 8;
      await sleep(900); await shot(name);
    };
    await probe('single-front-full', h.x, 0.98, h.z, Math.PI, 0.12, 2.1, 32);
    await probe('single-front-close', h.x, h.y + 0.02, h.z, Math.PI, 0.05, 0.82, 30);
    await probe('single-front-34', h.x, h.y + 0.02, h.z, Math.PI - 0.55, 0.09, 0.9, 30);
    await probe('single-side', h.x, 0.98, h.z, Math.PI / 2, 0.1, 1.9, 32);
    await probe('single-side-close', h.x, h.y - 0.05, h.z, Math.PI / 2, 0.05, 1.0, 30);
    await probe('single-back', h.x, 1.06, h.z, 0.0, 0.5, 1.9, 32);
    await probe('single-top', h.x, 0.9, h.z - 0.05, 0.0, 1.05, 2.3, 34);
    // hands / rail contact from the hero-side low angle
    await probe('single-rail-side', 0.0, 0.86, R - 0.35, Math.PI / 2, 0.08, 0.85, 34);
    // check clip at the table: do the taps land on the rail pad (t=0.36 s and 0.50 s)?
    world.camGoal = { tx: 0.0, ty: 0.86, tz: R - 0.45, yaw: Math.PI / 2 - 0.35, pitch: 0.10, dist: 1.05, fov: 34 }; world.camK = 8; await sleep(700);
    av.playAction('check'); await sleep(350); await shot('single-check-36'); await sleep(150); await shot('single-check-50'); await sleep(600);
    world.setCameraPreset('hero'); await sleep(1200);
    const rm = measureFrame(world);
    log(`SINGLE ${room} head=${h.toArray().map((q) => +q.toFixed(3))} frame hero=${rm.hero ? JSON.stringify(rm.hero) : JSON.stringify(rm)}`);
    log(`SINGLE look=${JSON.stringify(av.look)} hairDetail=${av.hairDetail} fps=${world.getDebugInfo().fps}`);
  },

  async avatars() {
    // full table with diverse catalog looks: hero = Nora (wave/chestnut), seat 1 = Lars (crop/espresso),
    // seat 2 = Nora (knot/copper + amber glasses), seat 3 = Lars (knot/black + classic), seat 4 = Nora (crop/honey + sunglasses), seat 5 = Lars (bald + sunglasses)
    await world.showTable('lounge', 6);
    world.enableDealer(true);
    const looks = [CFGS.nora, CFGS.hero, CFGS.noraKnot, CFGS.larsKnot, CFGS.noraCrop, CFGS.larsBald];
    const seats = looks.map((cfg, i) => ({ name: NAMES[i], avatarConfig: cfg, flag: 'gb', isHero: i === 0 }));
    await world.setSeats(seats);
    world.setStacks([1000, 1250, 980, 1560, 1120, 890]);
    const { hole, board } = pickCards();
    for (let i = 0; i < 6; i++) await world.dealHole(i, hole[i], i === 0);
    await world.dealBoard(board.slice(0, 3));
    world.setPot(240); world.setActive(2);
    world.say(0, 'Nice table!');
    await sleep(400);
    await shot('avatars-table-hero');
    world.setCameraPreset('close');
    await sleep(1500);
    await shot('avatars-table-close');
    world.setCameraPreset('wide');
    await sleep(1600);
    await shot('avatars-table-wide');
    world.setCameraPreset('top');
    await sleep(1600);
    await shot('avatars-table-top');
    world.setCameraPreset('hero');
    await sleep(1200);
    // actions with the new rigs: seat 2 checks, seat 4 smiles
    const p = [world.act(2, 'check'), world.act(4, 'call')];
    await sleep(420);
    await shot('avatars-table-check');
    await Promise.all(p);
    await world.say(2, 'Check.');
    await sleep(200);
  },

  async poses() {
    await world.showTable('apartment', 6);
    const seats = makeSeats(6, 21);
    await world.setSeats(seats);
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
    await world.showTable('lounge', 6);
    world.enableDealer(true);
    const seats = makeSeats(6, 71);
    await world.setSeats(seats);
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
    const dhv = world._dealerAvatar.getHeadWorldPos(new (world.camera.position.constructor)());
    const cx2 = dhv.x + fx * 1.55 + Math.cos(ry) * 0.36, cz2 = dhv.z + fz * 1.55 - Math.sin(ry) * 0.36;
    const dx2 = cx2 - dhv.x, dz2 = cz2 - dhv.z, dh2 = Math.hypot(dx2, dz2);
    world.camGoal = { tx: dhv.x, ty: dhv.y + 0.02, tz: dhv.z, yaw: Math.atan2(dx2, dz2), pitch: Math.atan2(0.02, dh2), dist: dh2, fov: 30 };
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

  // pot-award strip: chips fly from the pot to the winner's stack origin, sound length == animation length.
  // Captures at ~0.1/0.4/0.8/1.15/1.5/2.0 s for a bot win, a hero win (dynamic win-cam on) and a split pot.
  async winaward() {
    const runStrip = async (seats, prefix, marks) => {
      sounds.length = 0;
      const t0 = performance.now();
      const p = world.awardPot(seats);
      let logged = false; let k = 0;
      for (const m of marks) {
        const waitMs = m * 1000 - (performance.now() - t0);
        if (waitMs > 0) await sleep(waitMs);
        const el = ((performance.now() - t0) / 1000).toFixed(2);
        if (!logged && world.winInfo) {
          const snd = sounds.filter((x) => Array.isArray(x) && x[0] === 'chips').pop();
          log(`WINAWARD ${prefix} amount=${world.winInfo.amount} winners=${world.winInfo.winners.join('+')} piles=${world.winInfo.piles} chipCount=${world.winInfo.chipCount} D=${world.winInfo.D}s audio=${JSON.stringify(snd)} allSounds=${JSON.stringify(sounds)}`);
          logged = true;
        }
        await shot(`${prefix}-${k}-${el}s`); k++;
      }
      await p;
      log(`WINAWARD ${prefix} done at ${((performance.now() - t0) / 1000).toFixed(2)}s winStacks=${world._winStacks.length} pot=${world.potAmount} handActive=${world._handActive}`);
    };
    await stageTable({ room: 'casino', seats: 6, seed: 5, boardCount: 5, bets: [[1, 150], [2, 150], [0, 100]], pot: 420, active: 1, revealed: [1], dealerOn: true });
    await sleep(400);
    await runStrip([1], 'winaward-bot', [0.1, 0.4, 0.8, 1.15, 1.5, 2.0]);
    // hero win with the dynamic win-cam
    await stageTable({ room: 'casino', seats: 6, seed: 9, boardCount: 5, bets: [[0, 600], [2, 600], [3, 600]], pot: 2140, active: 0, revealed: [0], dealerOn: true });
    world.setDynamicCamera(true); await sleep(500);
    await runStrip([0], 'winaward-hero', [0.1, 0.4, 0.8, 1.15, 1.5, 2.0, 2.6, 3.2]);
    world.setDynamicCamera(false);
    // split pot: two winners alternate
    await stageTable({ room: 'lounge', seats: 6, seed: 12, boardCount: 5, bets: [[1, 900], [4, 900], [0, 700], [0, 700]], pot: 8500, active: 1, revealed: [1, 4], dealerOn: true });
    await sleep(500);
    await runStrip([0, 4], 'winaward-split', [0.1, 0.4, 0.8, 1.15, 1.5, 1.9, 2.3]);
    // timing table across pot sizes (deterministic values logged)
    for (const [amt, nw] of [[0.05, 1], [2, 1], [40, 1], [420, 1], [2140, 1], [8500, 1], [8500, 2], [30000, 1], [120000, 3]]) {
      const t = world._winTiming(amt, nw);
      log(`WINTIME amount=${amt} winners=${nw} piles=${t.piles} chipCount=${t.chipCount} D=${t.D}s`);
    }
  },

  // ---- EDITIE 2 (PKR 2027) showcase dev scenes ----
  async standprobe() {
    const V = world.camera.position.constructor;
    const probe = (tag) => {
      const av = world.wardrobe.avatar; const b = av.actor.bones;
      const y = (n) => { const bn = b.get(n.replaceAll(' ', '_')); if (!bn) return NaN; return +bn.getWorldPosition(new V()).y.toFixed(3); };
      const h = av.getHeadWorldPos(new V());
      const x = (n) => +b.get(n.replaceAll(' ', '_')).getWorldPosition(new V()).x.toFixed(3);
      log(`STANDX ${tag} Rsh=${x('Bip01 R UpperArm')} Relb=${x('Bip01 R Forearm')} Rhand=${x('Bip01 R Hand')} Rfing=${x('Bip01 R Finger2')} Lhand=${x('Bip01 L Hand')} Lfing=${x('Bip01 L Finger2')} zHand=${+b.get('Bip01_R_Hand').getWorldPosition(new V()).z.toFixed(3)} zSh=${+b.get('Bip01_R_UpperArm').getWorldPosition(new V()).z.toFixed(3)}`);
      log(`STAND ${tag} model=${av.modelId} standing=${av.standing} headY=${h.y.toFixed(3)} pelvis=${y('Bip01 Pelvis')} knee=${y('Bip01 R Calf')} ankle=${y('Bip01 R Foot')} toeR=${y('Bip01 R Toe0')} toeL=${y('Bip01 L Toe0')} handR=${y('Bip01 R Hand')} handL=${y('Bip01 L Hand')} elbowR=${y('Bip01 R Forearm')} rootY=${av.sway.position.y.toFixed(3)} sway=(${av.sway.position.x.toFixed(3)},${av.sway.position.z.toFixed(3)}) info=${JSON.stringify(av.standInfo)}`);
    };
    await world.showWardrobe(CFGS.hero);
    await sleep(1500); probe('bm04'); await shot('stand-bm04');
    world.wardrobeYaw = 0.85; await sleep(400); await shot('stand-bm04-side'); world.wardrobeYaw = 0.16; await sleep(300);
    await world.updateWardrobeAvatar(CFGS.nora);
    await sleep(1500); probe('fp02'); await shot('stand-fp02');
    world.wardrobeYaw = 0.85; await sleep(400); await shot('stand-fp02-side'); world.wardrobeYaw = 0.16; await sleep(300);
    // expressions in standing mode (smile / sleepy)
    const av = world.wardrobe.avatar;
    av.setExpression('smile'); await sleep(450); await shot('stand-fp02-smile');
    av.setExpression('neutral');
  },

  // ================= POLISH ROUND (qa2027/review-fixes2) dev probes =================
  // 1) soft social cam from the normal hero overview (dynamic camera OFF)
  async social() {
    await stageTable({ room: 'lounge', seats: 6, seed: 4, boardCount: 3, bets: [[1, 2]], pot: 4.5, active: 2, revealed: [], dealerOn: true });
    world.setDynamicCamera(false); world.setCameraPreset('hero'); await sleep(800);
    const g0 = { ...world.camGoal };
    await shot('social-0-before');
    const seat = +(params.get('seat') || 3), id = params.get('id') || 'applaud';
    const pe = world.emote(seat, id, 0);
    await sleep(500); await shot('social-1-zoom-0_5'); log(`SOCIAL seat=${seat} id=${id} @0.5 socialCam=${!!world._socialCam} goalDist=${world.camGoal.dist.toFixed(2)} curDist=${world.camState.dist.toFixed(2)} plate=${world._dynPlateSeat}`);
    await sleep(600); await shot('social-2-zoom-1_1');
    await sleep(500); await shot('social-3-zoom-1_6'); log(`SOCIAL @1.6 socialCam=${!!world._socialCam} goalDist=${world.camGoal.dist.toFixed(2)} curDist=${world.camState.dist.toFixed(2)}`);
    await pe; await sleep(800); await shot('social-4-after');
    const g2 = world.camGoal;
    log(`SOCIAL restored same=${Math.abs(g2.dist - g0.dist) < 1e-6 && Math.abs(g2.yaw - g0.yaw) < 1e-6 && Math.abs(g2.tx - g0.tx) < 1e-6} goalDist=${g2.dist.toFixed(2)} curDist=${world.camState.dist.toFixed(2)} (before ${g0.dist.toFixed(2)}) socialCam=${!!world._socialCam} plate=${world._dynPlateSeat}`);
    // hero-turn guard: social cam runs, then the hero becomes active -> cancelled immediately, hero camera returns
    const pe2 = world.emote(seat, 'laugh', 0); await sleep(450);
    const d1 = { sc: !!world._socialCam, dist: world.camGoal.dist };
    world.setActive(0); await sleep(1000); await shot('social-5-herturn');
    log(`SOCIAL herturn-guard before sc=${d1.sc} dist=${d1.dist.toFixed(2)} -> after setActive(0): sc=${!!world._socialCam} goalDist=${world.camGoal.dist.toFixed(2)} heroTurn=${world._heroTurn}`);
    await pe2; world.setActive(-1);
  },

  // 4) lean: side view of the pick/push pose; pelvis stays on the chair (root shift <= 0.04), reach unchanged
  async leantest() {
    const V = world.camera.position.constructor;
    const TABLE = { feltY: 0.76 };
    await stageTable({ room: 'lounge', seats: 6, seed: 4, boardCount: 0, bets: [], pot: 0, active: -1, revealed: [], dealerOn: true });
    world.setDynamicCamera(false); world.table.ui.visible = false; await sleep(400);
    world.setStacks([10, 12.5, 8, 15, 6.25, 9.75]); await sleep(160);
    for (const seat of (params.get('seats') || '3,2').split(',').map(Number)) {
      const av = world.avatars[seat];
      const pel = () => av.actor.bones.get('Bip01_Pelvis').getWorldPosition(new V());
      const th = Math.atan2(av.root.position.x, av.root.position.z);
      const sd = world._seatDir(seat);
      av.engine.stop(true); await sleep(250); const pr0 = pel();
      const co = world._chipOrigin(seat), bp = world.table.betPos(seat);
      const resH = world.reserves[seat] && world.reserves[seat].group ? (world.reserves[seat].group.userData.height || 0.05) : 0.05;
      const pickY = TABLE.feltY + 0.02 + Math.max(0.03, Math.min(0.12, resH * 0.6));
      const pickT = world._rootLocal(av, co.x, pickY, co.z), pushT = world._rootLocal(av, bp.x, TABLE.feltY + 0.03, bp.z);
      const a1 = world._lookTo(seat, co.x, co.z, TABLE.feltY), a2 = world._lookTo(seat, bp.x, bp.z, TABLE.feltY);
      const loc = (side) => { const b = av.actor.bones.get(`Bip01_${side}_Hand`); const v = b.getWorldPosition(new V()); av.root.worldToLocal(v); return [v.x, v.y, v.z]; };
      const dist3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      for (const [tag, side] of [['sideR', 1], ['sideL', -1]]) {
        world.camGoal = { tx: av.root.position.x * 0.93, ty: 0.93, tz: av.root.position.z * 0.93, yaw: th + side * (Math.PI / 2), pitch: 0.09, dist: 2.55, fov: 36 }; world.camK = 50; await sleep(420);
        for (const [nm, tr, tm] of [['rest', 'raise', 0.0], ['pick', 'raise', 0.48], ['push', 'betPush', 0.44], ['back', 'betPush', 0.78]]) {
          av.engine.stop(true); av.engine.play(tr, { freeze: tm, pickT, pushT, chipYaw: a1.yaw, betYaw: a2.yaw }); await sleep(240);
          const p1 = pel(); const dx = p1.x - pr0.x, dz = p1.z - pr0.z; const fwd = dx * sd.dx + dz * sd.dz;
          const wl = loc('R'); const wt = nm === 'push' ? dist3(wl, pushT) : nm === 'pick' ? dist3(wl, pickT) : -1;
          log(`LEAN seat=${seat} ${av.modelId} ${tag} ${nm} pelvisFwd=${fwd.toFixed(3)}m pelvisDy=${(p1.y - pr0.y).toFixed(3)} r2=${av.engine.P.r[2].toFixed(3)} wristErr=${wt < 0 ? '-' : wt.toFixed(3)}`);
          await shot(`lean-${seat}-${av.modelId}-${tag}-${nm}`);
        }
      }
      av.engine.stop(true); await sleep(200);
    }
    world.table.ui.visible = true; world.camK = 5;
  },

  // 3) trick props: Roll / Flick get real chip meshes in the hand, Shuffle a temporary pad; plus the store P:trick
  async trickfx() {
    const V = world.camera.position.constructor;
    await stageTable({ room: 'lounge', seats: 6, seed: 4, boardCount: 3, bets: [], pot: 1.5, active: -1, revealed: [], dealerOn: true });
    world.setDynamicCamera(false); await sleep(400);
    const seat = +(params.get('seat') || 2);
    const av = world.avatars[seat];
    const th = Math.atan2(av.root.position.x, av.root.position.z);
    world.table.ui.visible = false;
    world.camGoal = { tx: av.root.position.x * 0.93, ty: 1.00, tz: av.root.position.z * 0.93, yaw: th + Math.PI - 0.34, pitch: 0.20, dist: 2.0, fov: 34 }; world.camK = 50;
    await sleep(450);
    for (const kind of ['roll', 'flick', 'shuffle']) {
      const p = world.act(seat, kind);
      await sleep(300); await shot(`trick-${av.modelId}-${kind}-0_3`); log(`TRICKFX kind=${kind} @0.3 g=${av.engine.g ? av.engine.g.name + ':' + av.engine.ctx.trickKind : 'null'} fxVisible=${av._fx ? av._fx.g.visible : '-'} hand=${av._fx && av._fx.hand.visible} pad=${av._fx && av._fx.pad.visible}`);
      await sleep(260); await shot(`trick-${av.modelId}-${kind}-0_56`); log(`TRICKFX kind=${kind} @0.56 hand=${av._fx && av._fx.hand.visible} pad=${av._fx && av._fx.pad.visible}`);
      await sleep(240); await shot(`trick-${av.modelId}-${kind}-0_8`);
      await p; await sleep(1000); await shot(`trick-${av.modelId}-${kind}-after`);
      log(`TRICKFX kind=${kind} after fxVisible=${av._fx ? av._fx.g.visible : '-'} hand=${av._fx && av._fx.hand.visible} pad=${av._fx && av._fx.pad.visible} g=${av.engine.g ? av.engine.g.name : 'null'}`);
    }
    world.table.ui.visible = true; world.camK = 5;
    await world.showWardrobe(CFGS[params.get('model') === 'nora' ? 'nora' : 'hero']); await sleep(1100);
    const wav = world.wardrobe.avatar;
    world.presentLook('trick', 'roll'); await sleep(750); await shot('trick-wardrobe-0_75');
    log(`TRICKFX wardrobe present=${wav.stand && wav.stand.present ? wav.stand.present.kind : 'null'} fxVisible=${wav._fx ? wav._fx.g.visible : '-'} hand=${wav._fx && wav._fx.hand.visible}`);
    await sleep(700); await shot('trick-wardrobe-1_45');
    await sleep(1500); log(`TRICKFX wardrobe after fxVisible=${wav._fx ? wav._fx.g.visible : '-'}`);
  },

  // ================= REVIEW FIX ROUND (qa2027/review-fixes) dev probes =================
  // 1) card privacy: face-down deals are anonymous backs, muck stays face-down, authorised reveal works
  async fixcards() {
    const V = world.camera.position.constructor;
    await stageTable({ room: 'lounge', seats: 6, seed: 4, boardCount: 0, bets: [], pot: 0, active: -1, revealed: [], dealerOn: true });
    world.setDynamicCamera(false); world.setCameraPreset('hero'); await sleep(500);
    const c = world.cards, back = c.backMaterial();
    const state = (i) => { const arr = world.holeCards[i] || []; let unk = 0, face = 0, xmin = 9, xmax = -9; for (const m of arr) { if (c.isUnknown(m)) unk++; if (m.material[4] !== back) face++; xmin = Math.min(xmin, m.rotation.x); xmax = Math.max(xmax, m.rotation.x); } return `n=${arr.length} unknown=${unk} withFace=${face} rotX=[${xmin === 9 ? '-' : xmin.toFixed(2)},${xmax === -9 ? '-' : xmax.toFixed(2)}] up=${!!world.holeFaceUp[i]}`; };
    // opponents: 2 cards (NLHE) and 4 cards (Omaha), face-down
    await world.dealHole(1, ['As', 'Kh'], false);
    await world.dealHole(2, ['2c', '7d', '9h', 'Js'], false);
    log(`PRIV dealt seat1 ${state(1)} | seat2(4c) ${state(2)} | hero-ish seat0 n/a`);
    // muck of the unrevealed cards: sample the rotation + face during the animation
    const mine1 = world.holeCards[1].slice();
    const p1 = world.muckHole(1); let mx1 = -9, up1 = 0;
    for (let k = 0; k < 8; k++) { await sleep(40); for (const m of mine1) { if (m.rotation.x > mx1) mx1 = m.rotation.x; if (m.material[4] !== back) up1++; } }
    await p1;
    log(`PRIV muck seat1 maxRotX=${mx1.toFixed(2)} (must stay >= +1.57; -1.57 would be face-up) meshesWithFaceDuringMuck=${up1}`);
    const mine2 = world.holeCards[2].slice();
    const p2 = world.muckHole(2); let mx2 = -9, up2 = 0;
    for (let k = 0; k < 8; k++) { await sleep(40); for (const m of mine2) { if (m.rotation.x > mx2) mx2 = m.rotation.x; if (m.material[4] !== back) up2++; } }
    await p2;
    log(`PRIV muck seat2(4c) maxRotX=${mx2.toFixed(2)} meshesWithFaceDuringMuck=${up2}`);
    // authorised reveal: 4-card Omaha seat 2 (meshes exist, anonymous -> faces attached), seat 4 without meshes (LAN guest path)
    await world.dealHole(2, ['2c', '7d', '9h', 'Js'], false);
    const ok2 = await world.revealHole(2, ['2c', '7d', '9h', 'Js']);
    log(`PRIV reveal seat2(4c) -> ${ok2} ${state(2)}`);
    const ok4 = await world.revealHole(4, ['Ac', 'Kc']);
    log(`PRIV reveal seat4(no meshes) -> ${ok4} ${state(4)}`);
    const okNope = await world.revealHole(5, null);
    const okMaybe = await world.revealHole(3, ['Qh', 'Qs']);
    log(`PRIV reveal seat5(no cards, no meshes) -> ${okNope} | reveal seat3(no meshes, with cards) -> ${okMaybe} ${state(3)}`);
    world.setCameraPreset('top'); await sleep(500); await shot('fixcards-top');
    world.setCameraPreset('hero'); await sleep(300);
  },

  // 2) delayed animations vs clearHand (gate holds the async world method open while clearHand runs)
  async fixdelay() {
    await stageTable({ room: 'lounge', seats: 6, seed: 4, boardCount: 0, bets: [], pot: 0, active: -1, revealed: [], dealerOn: true });
    world.setDynamicCamera(true); await sleep(300);
    world.setStacks([10, 10, 10, 10, 10, 10]);
    let release = null; world._testGate = (tag) => { log(`GATE hold ${tag}`); return new Promise((res) => { release = res; }); };
    const rel = () => { const r = release; release = null; if (r) r(); };
    const D = () => world.getDebugInfo();
    // (a) flop deal held open -> clearHand -> resume
    const pA = world.dealBoard(['As', 'Kd', 'Qc']); await sleep(350);
    const before = D(); world.clearHand(); const mid = D(); rel();
    log(`DLY dealBoard held: gate=${!!release === false ? 'reached' : '?'} beforeBoard=${before.boardN} afterClear boardN=${mid.boardN} boardMeshes=${world.boardMeshes.length} holeToken=${mid.handToken}`);
    await sleep(700); const after = D();
    log(`DLY dealBoard after resume: boardN=${after.boardN} boardMeshes=${world.boardMeshes.length} liveCards=${world.cards.live.size} eventCam=${after.eventCam} labelsHidden=${after.labelsHidden}`);
    await shot('fixdelay-board');
    // (b) hole deal held open -> clearHand -> resume
    world._testGate = (tag) => { log(`GATE hold ${tag}`); return new Promise((res) => { release = res; }); };
    const pB = world.dealHole(2, ['2s', '3d'], false); await sleep(260);
    const b2 = D(); world.clearHand(); rel(); await sleep(600); const a2 = D();
    log(`DLY dealHole seat2: before=${b2.holeN[2]} afterClear+resume=${a2.holeN[2]} holeCards=${world.holeCards[2].length} liveCards=${world.cards.live.size}`);
    // (c) awardPot held open (win cam + hidden labels) -> clearHand -> resume
    world._testGate = (tag) => { log(`GATE hold ${tag}`); return new Promise((res) => { release = res; }); };
    world.setPot(30);
    const pC = world.awardPot([0]); await sleep(380);
    const c1 = D();
    world.clearHand(); const c2 = D(); rel(); await sleep(900); const c3 = D();
    log(`DLY awardPot held: during eventCam=${c1.eventCam} labelsHidden=${c1.labelsHidden} | afterClear eventCam=${c2.eventCam} labelsHidden=${c2.labelsHidden} dynPlate=${c2.dynPlate} | afterResume eventCam=${c3.eventCam} labelsHidden=${c3.labelsHidden} dynPlate=${c3.dynPlate} pot=${c3.pot} potVis=${c3.potVisible} winStacks=${(world._winStacks || []).length} camGoalDist=${c3.camGoal ? c3.camGoal.dist : '-'}`);
    await shot('fixdelay-award');
    world._testGate = null;
    await Promise.allSettled([pA, pB, pC]);
  },

  // 3) real reserve stack + single continuous bet: wrist reaches the exact stack / bet spot (both models, several seats)
  async fixbet() {
    const V = world.camera.position.constructor;
    await stageTable({ room: 'lounge', seats: 6, seed: 4, boardCount: 0, bets: [], pot: 0, active: -1, revealed: [], dealerOn: true });
    world.setDynamicCamera(false); await sleep(400);
    world.setStacks([10, 12.5, 8, 15, 6.25, 9.75]);
    await sleep(200);
    log(`BET reserves=${JSON.stringify(world.getDebugInfo().reserves)} heights=${JSON.stringify(world.reserves.map((r) => (r && r.group ? +(r.group.userData.height || 0).toFixed(3) : 0)))}`);
    const seats = (params.get('seats') || '3,2').split(',').map(Number);
    for (const seat of seats) {
      const av = world.avatars[seat];
      const h = av.getHeadWorldPos(new V()); const p = av.root.position; const th = Math.atan2(p.x, p.z);
      world.table.ui.visible = false;   // evidence: plates off so the hands, reserve stack and chips stay visible
      world.camGoal = { tx: av.root.position.x, ty: 0.86, tz: av.root.position.z, yaw: th + Math.PI - 0.30, pitch: 0.46, dist: 2.1, fov: 36 }; world.camK = 50;
      await sleep(450);
      const loc = (side) => { const b = av.actor.bones.get(`Bip01_${side}_Hand`); const v = b.getWorldPosition(new V()); av.root.worldToLocal(v); return [v.x, v.y, v.z]; };
      const dist3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      let target = null, best = { d: 9, t: 0 }, t0 = 0, prevP = null, trans = false, maxJumpTrans = 0;
      world._frameHook = (sdt) => { const p = loc('R'); if (prevP) { const dj = dist3(p, prevP); if (trans && dj > 0.06) log(`BETJ dj=${dj.toFixed(3)} p=(${loc('R').map((u) => u.toFixed(3))}) g=${av.engine.g ? av.engine.g.name + '@' + av.engine.g.t.toFixed(2) : 'null'} outT=${av.engine.outT.toFixed(2)} fadeIn=${av.engine._fadeIn.toFixed(2)}`); if (trans && dj > maxJumpTrans) maxJumpTrans = dj; } prevP = p; if (!target) return; const d = dist3(p, target); if (d < best.d) best = { d, t: (performance.now() - t0) / 1000 }; };
      // ---- real flow (no stop in between): act('raise') → hold at the stack → bet() pushes; measure reach + jump
      av.engine.stop(true); await sleep(140);
      best = { d: 9, t: 0 };
      const pr = world.act(seat, 'raise');
      target = av.engine.ctx.pickT.slice(); t0 = performance.now(); best = { d: 9, t: 0 };
      const pickT = av.engine.ctx.pickT.slice(), pushT = av.engine.ctx.pushT.slice(), cy = av.engine.ctx.chipYaw, by = av.engine.ctx.betYaw;
      await pr; await sleep(160);
      const pickBest = best; target = null;
      log(`BETFLOW seat=${seat} model=${av.modelId} pick: minWristToPickT=${pickBest.d.toFixed(3)}m at t=${pickBest.t.toFixed(2)}s pickT=(${pickT.map((u) => +u.toFixed(3))})`);
      const resBefore = world.getDebugInfo().reserves[seat];
      best = { d: 9, t: 0 }; trans = true; maxJumpTrans = 0;
      const pb = world.bet(seat, 2.40);
      target = av.engine.ctx.pushT ? av.engine.ctx.pushT.slice() : pushT; t0 = performance.now();
      await pb; await sleep(700);
      const pushBest = best; target = null; trans = false; world._frameHook = null;
      log(`BETPUSH seat=${seat} model=${av.modelId} minWristToPushT=${pushBest.d.toFixed(3)}m at t=${pushBest.t.toFixed(2)}s maxWristJumpInTransition=${maxJumpTrans.toFixed(3)}m pushT=(${pushT.map((u) => +u.toFixed(3))}) reserve ${resBefore}->${world.getDebugInfo().reserves[seat]} betLabel=${world.bets[seat] ? world.bets[seat].amount : '-'} mode=${av.engine.ctx.pushMode}`);
      // frozen stills (afterwards, so they do not disturb the real flow)
      av.engine.stop(true); await sleep(200);
      av.engine.play('raise', { freeze: 0.48, pickT, pushT, chipYaw: cy, betYaw: by }); await sleep(260); await shot(`bet-${seat}-${av.modelId}-pick`);
      for (const tm of [0.12, 0.30, 0.48, 0.70]) { av.engine.stop(true); av.engine.play('betPush', { freeze: tm, pickT, pushT, chipYaw: cy, betYaw: by }); await sleep(220); await shot(`bet-${seat}-${av.modelId}-push-${String(tm).replace('.', '_')}`); }
      av.engine.stop(true); await sleep(200);
      world.clearHand(); await sleep(250); world.setStacks([10, 12.5, 8, 15, 6.25, 9.75]); await sleep(150);
    }
    world.table.ui.visible = true;
    world.camK = 5;
  },

  // 4) applause palm contact + thanks hand-on-chest measurements (frozen poses) + emote plate hidden in hero camera
  async fixappl() {
    const V = world.camera.position.constructor;
    const seat = +(params.get('seat') || 3);
    await stageTable({ room: 'lounge', seats: 6, seed: 4, boardCount: 3, bets: [], pot: 0.5, active: seat, revealed: [seat], dealerOn: true });
    world.setDynamicCamera(false); await sleep(400);
    const av = world.avatars[seat];
    const loc = (n) => { const b = av.actor.bones.get(n); const v = b.getWorldPosition(new V()); av.root.worldToLocal(v); return [v.x, v.y, v.z]; };
    const h = av.getHeadWorldPos(new V()); const p = av.root.position; const th = Math.atan2(p.x, p.z);
    world.table.ui.visible = false;
    world.camGoal = { tx: h.x, ty: h.y - 0.05, tz: h.z, yaw: th + Math.PI - 0.30, pitch: 0.24, dist: 2.0, fov: 34 }; world.camK = 50;
    await sleep(450);
    const tgt = world._emoteTarget(seat, 0);
    for (const tm of [0.45, 0.64, 0.80, 1.23, 1.93, 2.30, 2.60]) {
      av.engine.stop(true); av.engine.play('applaud', { freeze: tm, yaw: tgt.yaw, pitch: tgt.pitch });
      await sleep(140);
      const wr = loc('Bip01_R_Hand'), wl = loc('Bip01_L_Hand'), fr = loc('Bip01_R_Finger2'), fl = loc('Bip01_L_Finger2');
      const dx = Math.abs(wl[0] - wr[0]), dz = Math.abs(wl[2] - wr[2]), dy = Math.abs(wl[1] - wr[1]);
      const palmGap = dx - 0.030;                     // palms face each other: wrist centre distance minus the two palm half-thicknesses (~15 mm each)
      log(`PALM t=${tm.toFixed(2)} wR=(${wr.map((u) => u.toFixed(3))}) wL=(${wl.map((u) => u.toFixed(3))}) wristDx=${dx.toFixed(3)} dz=${dz.toFixed(3)} dy=${dy.toFixed(3)} palmGap~${palmGap.toFixed(3)}m tipGap=${Math.hypot(fr[0] - fl[0], fr[1] - fl[1], fr[2] - fl[2]).toFixed(3)}`);
      await shot(`palm-${av.modelId}-${tm.toFixed(2).replace('.', '_')}`);
    }
    for (const tm of [0.5, 1.0, 1.9, 2.25]) {
      av.engine.stop(true); av.engine.play('thanks', { freeze: tm, yaw: tgt.yaw, pitch: tgt.pitch });
      await sleep(140);
      const wr = loc('Bip01_R_Hand'), ch = loc('Bip01_Spine2');
      log(`THANKS t=${tm.toFixed(2)} wrist=(${wr.map((u) => u.toFixed(3))}) spine2=(${ch.map((u) => u.toFixed(3))}) wristToSpine dz=${(wr[2] - ch[2]).toFixed(3)} dy=${(wr[1] - ch[1]).toFixed(3)}`);
      await shot(`thanks2-${av.modelId}-${tm.toFixed(2).replace('.', '_')}`);
    }
    av.engine.stop(true); await sleep(300);
    world.table.ui.visible = true;
    // real emote flow from the hero camera: plate hidden while the gesture plays
    world.camK = 5; world.setCameraPreset('hero'); await sleep(500);
    const pe = world.emote(seat, 'applaud', 0);
    await sleep(640); await shot(`hero-applaud-${av.modelId}-0_64`); log(`EMOTEPLATE seat=${seat} dynPlate=${world.getDebugInfo().dynPlate} (== seat means hidden) labelsHidden=${world.getDebugInfo().labelsHidden}`);
    await sleep(400); await shot(`hero-applaud-${av.modelId}-1_0`);
    await pe; await sleep(200);
    log(`EMOTEPLATE after: dynPlate=${world.getDebugInfo().dynPlate}`);
  },

  // 5) morph base restoration + interrupt continuity (wrist jump per frame)
  async fixmorph() {
    const V = world.camera.position.constructor;
    const seat = +(params.get('seat') || 3);
    await stageTable({ room: 'lounge', seats: 6, seed: 4, boardCount: 3, bets: [], pot: 0.5, active: seat, revealed: [seat], dealerOn: true });
    world.setDynamicCamera(false); await sleep(400);
    const av = world.avatars[seat];
    const face = av.engine.rig.faces[0];
    const M = (n) => { const i = face.morphTargetDictionary[n]; return i == null ? NaN : +face.morphTargetInfluences[i].toFixed(3); };
    const dump = (tag) => log(`MORPH ${tag} model=${av.modelId} JawOpen=${M('JawOpen')} BrowInnerUp=${M('BrowInnerUp')} BrowOuterUpL=${M('BrowOuterUpLeft')} MouthDimpleL=${M('MouthDimpleLeft')} EyeWideL=${M('EyeWideLeft')} MouthFrownL=${M('MouthFrownLeft')} MouthSmileL=${M('MouthSmileLeft')}`);
    dump('base');
    const t0 = performance.now();
    av.emote('applaud', { yaw: -0.3, pitch: 0.08 });
    await sleep(900); dump('t=0.9');
    await sleep(2300); dump('t=3.2');
    await sleep(1500); dump('t=4.7 (after gesture)');
    // interrupt near the end of applaud -> check: wrist jump per frame
    const wr = () => { const b = av.actor.bones.get('Bip01_R_Hand'); const v = b.getWorldPosition(new V()); return v; };
    await sleep(500);
    av.engine.stop(true); await sleep(200);
    let last = null, maxJump = 0, maxT = 0, frames = 0, cut = false, maxAfter = 0, maxAfterT = 0, maxDt = 0, jAtCut = 0;
    const hook = (sdt) => { const p = wr(); maxDt = Math.max(maxDt, sdt); if (last) { const d = p.distanceTo(last); if (d > 0.045 && frames < 160) log(`INTDBG f=${frames} d=${d.toFixed(3)} p=(${p.x.toFixed(3)},${p.y.toFixed(3)},${p.z.toFixed(3)}) prev=(${last.x.toFixed(3)},${last.y.toFixed(3)},${last.z.toFixed(3)}) g=${av.engine.active} gt=${av.engine.g ? av.engine.g.t.toFixed(3) : '-'}`); if (d > maxJump) { maxJump = d; maxT = frames; } if (cut) { if (d > maxAfter) { maxAfter = d; maxAfterT = frames; } if (frames - cutAt < 3) jAtCut = Math.max(jAtCut, d); } } last = p; frames++; };
    let cutAt = 0;
    world._frameHook = hook;
    av.emote('applaud', { yaw: -0.3, pitch: 0.08 });
    await sleep(2550);
    const before = maxJump, bf = frames, maxDtBefore = maxDt;
    cutAt = frames; cut = true;
    av.playAction('check');
    await sleep(1200);
    world._frameHook = null;
    log(`INTJUMP seat=${seat} model=${av.modelId} applaud: maxFrameJump=${before.toFixed(4)}m at frame ${maxT} (maxDt=${maxDtBefore.toFixed(3)}s) | interrupt at frame ${cutAt}: maxFrameJump after interrupt=${maxAfter.toFixed(4)}m at frame ${maxAfterT} firstFrames=${jAtCut.toFixed(4)}m totalFrames=${frames}`);
    await shot('fixmorph-after');
  },

  // 6) wardrobe: move B continuity (no pelvis jump), foot contact, F planner over a long idle run (via seq and autopilot)
  async fixward() {
    const V = world.camera.position.constructor;
    await world.showWardrobe(params.get('model') === 'nora' ? CFGS.nora : CFGS.hero);
    await sleep(1200);
    const av = world.wardrobe.avatar, st = av.stand;
    const toe = (s) => { const b = av.actor.bones.get(`Bip01_${s}_Toe0`); const v = b.getWorldPosition(new V()); return +v.y.toFixed(4); };
    log(`WARD model=${av.modelId} standing=${av.standing} rootY=${av.sway.position.y.toFixed(4)} toeR_y=${toe('R')} toeL_y=${toe('L')} (dyFix=${av.modelId === 'fp02' ? '+0.015' : '-0.006'})`);
    st.present = null; st.deck = []; st.move = null; st.nextAt = 1e9;
    // move B from shift 0 -> +1: record the pelvis (sway) x per frame
    let lastX = null, maxDx = 0, frames = 0;
    world._frameHook = () => { const x = av.sway.position.x; if (lastX != null) { const d = Math.abs(x - lastX); if (d > maxDx) maxDx = d; } lastX = x; frames++; };
    st.startMove('B', 3.8);
    const samples = [];
    for (let k = 0; k < 16; k++) { await sleep(250); samples.push(`${(k * 0.25 + 0.25).toFixed(2)}:${av.sway.position.x.toFixed(3)}/${st.shift.toFixed(2)}`); if (k === 6 || k === 11) await shot(`ward-B-${av.modelId}-${k}`); }
    world._frameHook = null;
    log(`WARD-B model=${av.modelId} maxPelvisDxPerFrame=${maxDx.toFixed(4)}m frames=${frames} path=${samples.join(' ')}`);
    await sleep(600);
    await shot('ward-end');
  },

  // IK diagnostic: apply one raw IK solve to the rig and compare world wrist against the target
  async ik1() {
    const V = world.camera.position.constructor;
    const RS = await import('./world/anim/rigspace.js');
    await stageTable({ room: 'lounge', seats: 6, seed: 4, boardCount: 0, bets: [], pot: 0, active: -1, revealed: [], dealerOn: false });
    await sleep(500);
    const seat = +(params.get('seat') || 3);
    const av = world.avatars[seat]; const eng = av.engine; const rig = eng.rig;
    eng.stop(true); eng.muted = true;
    eng.ik.rest('R');
    // freeze everything: set avatar engine to a static pose we build here
    const P = RS.makePose();
    const T = (params.get('t') || '-0.085,1.075,0.30').split(',').map(Number);
    eng.ik.solve(P, 'R', T, [-0.6, -0.55, -0.05], [0.48, 0.86, 0.25]);
    // apply directly (same code path as apply() for qf bones)
    for (const info of rig.list) {
      const idx = info.index;
      if (!P.qf[idx]) continue;
      const o = idx * 4;
      info.qChar.set(P.q[o], P.q[o + 1], P.q[o + 2], P.q[o + 3]).normalize();
      info.qOff.copy(info.wpInv).multiply(info.qChar).multiply(info.wp);
      info.bone.quaternion.copy(info.qOff).multiply(info.base);
    }
    av.actor.root.updateMatrixWorld(true);
    const loc = (n) => { const v = av.actor.bones.get(n).getWorldPosition(new V()); av.root.worldToLocal(v); return [+v.x.toFixed(3), +v.y.toFixed(3), +v.z.toFixed(3)]; };
    log(`IK1 seat=${seat} model=${av.modelId} T=(${T}) wrist=(${loc('Bip01_R_Hand')}) elbow=(${loc('Bip01_R_Forearm')}) tip=(${loc('Bip01_R_Finger2')})`);
    const s = eng.ik.sides.R;
    log(`IK1 side R S=(${s.S.toArray().map((v) => v.toFixed(3))}) L1=${s.L1.toFixed(3)} L2=${s.L2.toFixed(3)} restW=(${s.restW.map((v) => v.toFixed(3))})`);
    { const I = rig.byName; const qq = (n) => Array.from(P.q.slice(I[n].index * 4, I[n].index * 4 + 4)).map((v) => v.toFixed(3)); log(`IK1-Q ua=(${qq('Bip01 R UpperArm')}) fa=(${qq('Bip01 R Forearm')}) hd=(${qq('Bip01 R Hand')})`); }
    await shot('ik1');
    // now through the engine track path
    const calls2 = []; const origIk = eng.ctx.ik; eng.ctx.ik = (P, side, T, pole, dir) => { calls2.push([side, +T[0].toFixed(3), +T[1].toFixed(3), +T[2].toFixed(3), dir ? dir.map((v) => +v.toFixed(2)) : null]); origIk(P, side, T, pole, dir); };
    eng.play('applaud', { freeze: 0.64, yaw: -0.35, pitch: 0.08 });
    await sleep(60);
    eng.ctx.ik = origIk;
    log(`IK2-CALLS n=${calls2.length} ${JSON.stringify(calls2.slice(-4))}`);
    { const I = rig.byName; const qq = (n, src) => Array.from((src || eng.P).q.slice(I[n].index * 4, I[n].index * 4 + 4)).map((v) => v.toFixed(3)); log(`IK2-Q ua=(${qq('Bip01 R UpperArm')}) fa=(${qq('Bip01 R Forearm')}) hd=(${qq('Bip01 R Hand')}) | PA ua=(${qq('Bip01 R UpperArm', eng.PA)}) fa=(${qq('Bip01 R Forearm', eng.PA)}) | g=${eng.g ? eng.g.name + ' t=' + eng.g.t.toFixed(3) + ' freeze=' + eng.g.freeze : 'null'} yaw=${eng.ctx.yaw} layers=${eng.layers.length} fout=${eng.outT}`); }
    log(`IK2 wrist=(${loc('Bip01_R_Hand')}) elbow=(${loc('Bip01_R_Forearm')}) tip=(${loc('Bip01_R_Finger2')}) qfUA=${eng.P.qf[rig.byName['Bip01 R UpperArm'].index]} qfFA=${eng.P.qf[rig.byName['Bip01 R Forearm'].index]} q=(${Array.from(eng.P.q.slice(rig.byName['Bip01 R Forearm'].index * 4, rig.byName['Bip01 R Forearm'].index * 4 + 4)).map((v) => v.toFixed(3))}) b=(${Array.from(eng.P.b.slice(rig.byName['Bip01 R UpperArm'].index * 4, rig.byName['Bip01 R UpperArm'].index * 4 + 3)).map((v) => v.toFixed(3))}) outT=${eng.outT.toFixed(3)}`);
    await shot('ik2');
    const TR = await import('./world/anim/tracks.js');
    const P3 = RS.makePose(); const calls = [];
    const c3 = { yaw: -0.35, pitch: 0.08, dur: 2.85, ik: (P, side, T, pole, dir) => { calls.push([side, +T[0].toFixed(3), +T[1].toFixed(3), +T[2].toFixed(3), pole ? pole.map((v) => +v.toFixed(2)) : null, dir ? dir.map((v) => +v.toFixed(2)) : null]); eng.ik.solve(P, side, T, pole, dir); }, restW: (sd) => eng.ik.rest(sd) };
    TR.TRACKS.applaud.pose(0.64, c3, P3);
    { const I = rig.byName; const qq = (n) => Array.from(P3.q.slice(I[n].index * 4, I[n].index * 4 + 4)).map((v) => v.toFixed(3)); log(`IK3 calls=${JSON.stringify(calls)} ua=(${qq('Bip01 R UpperArm')}) fa=(${qq('Bip01 R Forearm')}) hd=(${qq('Bip01 R Hand')})`); }
  },

  // frozen exact pose at given track times (no capture-timing drift) — plates hidden; used to calibrate the gesture tracks
  async poseat() {
    const V = world.camera.position.constructor;
    const seat = +(params.get('seat') || 3);
    const track = params.get('track') || 'applaud';
    const times = (params.get('times') || '0.16,0.45,0.64,0.80,0.95,2.2,2.6').split(',').map(Number);
    await stageTable({ room: 'lounge', seats: 6, seed: 4, boardCount: 5, bets: [[1, 0.25], [2, 0.25]], pot: 0.5, active: seat, revealed: [seat], dealerOn: true });
    world.setDynamicCamera(false);
    world.table.ui.visible = false;
    await sleep(400);
    const av = world.avatars[seat];
    const h = av.getHeadWorldPos(new V());
    const p = av.root.position; const th = Math.atan2(p.x, p.z);
    world.camGoal = { tx: h.x, ty: h.y - 0.04, tz: h.z, yaw: th + Math.PI + +(params.get('yawoff') || -0.30), pitch: +(params.get('pitch') || 0.24), dist: +(params.get('dist') || 2.05), fov: 34 }; world.camK = 50;
    await sleep(450);
    const yawTarget = +(params.get('yaw') || -0.35), pitchTarget = +(params.get('pitchT') || 0.08);
    const tag = params.get('tag') || track;
    for (const tm of times) {
      av.engine.stop(true);
      av.engine.play(track, { freeze: tm, yaw: yawTarget, pitch: pitchTarget, chipYaw: +(params.get('cy') || -0.8), betYaw: +(params.get('by') || -0.25) });
      await sleep(150);
      { const b = av.actor.bones; const loc = (n) => { const bn = b.get(n.replaceAll(' ', '_')); if (!bn) return [0, 0, 0]; const v = bn.getWorldPosition(new V()); av.root.worldToLocal(v); return [+v.x.toFixed(3), +v.y.toFixed(3), +v.z.toFixed(3)]; };
        const R = loc('Bip01 R Finger2'), L = loc('Bip01 L Finger2'), RSH = loc('Bip01 R UpperArm'), RCL = loc('Bip01 R Clavicle'), RH = loc('Bip01 R Hand'), LH = loc('Bip01 L Hand'), RE = loc('Bip01 R Forearm'), LE = loc('Bip01 L Forearm'), HD = loc('Bip01 Head');
        log(`POSE ${tag} ${av.modelId} t=${tm.toFixed(2)} Rtip=(${R}) Ltip=(${L}) gap=${(Math.hypot(R[0] - L[0], R[1] - L[1], R[2] - L[2])).toFixed(3)} Rwri=(${RH}) Rsh=(${RSH}) Rcl=(${RCL}) Relb=(${RE}) head=(${HD})`); }
      await shot(`pose-${tag}-${av.modelId}-${tm.toFixed(2).replace('.', '_')}`);
    }
    av.engine.stop(true);
    world.table.ui.visible = true;
    world.camK = 5;
  },

  async gest() {
    const V = world.camera.position.constructor;
    const seat = +(params.get('seat') || 3);
    const which = (params.get('emotes') || 'applaud,thanks,laugh').split(',');
    await stageTable({ room: 'lounge', seats: 6, seed: 4, boardCount: 5, bets: [[1, 0.25], [2, 0.25]], pot: 0.5, active: seat, revealed: [seat], dealerOn: true });
    world.setDynamicCamera(false);
    await sleep(500);
    const av = world.avatars[seat];
    const h = av.getHeadWorldPos(new V());
    const p = av.root.position; const th = Math.atan2(p.x, p.z);
    world.camGoal = { tx: h.x, ty: h.y - 0.10, tz: h.z, yaw: th + Math.PI - 0.30, pitch: 0.30, dist: 2.2, fov: 34 }; world.camK = 50;
    await sleep(450);
    const marks = { applaud: [0.16, 0.45, 0.64, 0.80, 0.95, 1.23, 1.53, 1.93, 2.25, 2.62], thanks: [0.3, 0.6, 0.95, 1.3, 1.9, 2.2], laugh: [0.15, 0.4, 0.8, 1.2, 1.6, 2.1], party: [0.15, 0.45, 0.9, 1.4], cool: [0.2, 0.5, 0.9, 1.5], tilt: [0.15, 0.4, 1.0, 1.5], grr: [0.15, 0.4, 1.0, 1.4], oops: [0.15, 0.45, 0.9], cry: [0.3, 0.6, 1.0, 1.4], zzz: [0.3, 0.8, 1.3, 1.7], goodhand: [0.2, 0.5, 0.9], goodcall: [0.2, 0.5, 0.9], goodfold: [0.2, 0.5, 0.8], goodluck: [0.2, 0.5, 0.9], badluck: [0.2, 0.5, 1.0], shipit: [0.2, 0.5, 1.0, 1.4] };
    for (const id of which) {
      const tg = world._emoteTarget(seat, null);
      sounds.length = 0;
      const t0 = performance.now();
      const ms = av.emote(id, { yaw: tg.yaw, pitch: tg.pitch, targetSeat: tg.seat });
      log(`GEST ${id} seat=${seat} model=${av.modelId} ms=${ms} target=${tg.seat} yaw=${tg.yaw.toFixed(2)} pitch=${tg.pitch.toFixed(2)}`);
      for (const tm of (marks[id] || [0.3, 0.6, 1.0])) { const w = tm * 1000 - (performance.now() - t0); if (w > 0) await sleep(w); await shot(`gest-${id}-${tm.toFixed(2).replace('.', '_')}`); }
      const w2 = ms + 150 - (performance.now() - t0); if (w2 > 0) await sleep(w2);
      log(`GEST ${id} done cues=${JSON.stringify(sounds.slice())}`);
    }
    if (params.get('hero') !== '0') {
      world.setCameraPreset('hero'); world.camK = 50; await sleep(600);
      sounds.length = 0;
      const t0 = performance.now();
      av.emote('applaud', { yaw: world._emoteTarget(seat, null).yaw, pitch: 0.12 });
      for (const tm of [0.45, 0.64, 0.95, 1.9, 2.4]) { const w = tm * 1000 - (performance.now() - t0); if (w > 0) await sleep(w); await shot(`gest-hero-applaud-${tm.toFixed(2).replace('.', '_')}`); }
      await sleep(700);
      // interrupted applause: break mid-clap at 0.80 s
      sounds.length = 0;
      const t1 = performance.now();
      av.emote('applaud', { yaw: 0, pitch: 0.1 });
      await sleep(800);
      const before = sounds.length;
      av.playAction('check');
      await sleep(1500);
      log(`GEST interrupted cuesBefore=${before} cuesAfter=${sounds.length} cues=${JSON.stringify(sounds.slice())} gesture=${av.gestureName} action=${JSON.stringify(av.action)}`);
      await shot('gest-interrupted');
      await sleep(500);
    }
    world.camK = 5;
  },

  async actstrip() {
    const V = world.camera.position.constructor;
    const seat = +(params.get('seat') || 3);
    await stageTable({ room: 'lounge', seats: 6, seed: 4, boardCount: 3, bets: [], pot: 0.3, active: seat, revealed: [seat], dealerOn: true });
    world.setDynamicCamera(false);
    await sleep(500);
    const av = world.avatars[seat];
    const h = av.getHeadWorldPos(new V());
    const p = av.root.position; const th = Math.atan2(p.x, p.z);
    // camera across the table from the hero side looking at the top seat (seat 3) so the felt + hand are visible
    world.camGoal = { tx: p.x, ty: 0.88, tz: p.z + 0.15, yaw: +(params.get('yaw') || 0.0), pitch: +(params.get('pitch') || 0.42), dist: +(params.get('dist') || 2.75), fov: 36 }; world.camK = 50;
    await sleep(450);
    const strip = async (name, action, marks, extra) => {
      const t0 = performance.now();
      const pr = world.act(seat, action);
      for (const tm of marks) { const w = tm * 1000 - (performance.now() - t0); if (w > 0) await sleep(w); await shot(`act-${name}-${tm.toFixed(2).replace('.', '_')}`); }
      await pr;
      if (extra) await extra();
      await sleep(500);
    };
    await strip('check', 'check', [0.1, 0.24, 0.36, 0.5, 0.72]);
    await strip('fold', 'fold', [0.15, 0.4, 0.62, 0.85]);
    // raise: act (look at stack, pick, push) then world.bet: real stack flies from the origin
    await strip('raise', 'raise', [0.1, 0.28, 0.5, 0.72, 0.95], async () => {
      const t0 = performance.now();
      const bp = world.bet(seat, 2.4);
      for (const tm of [0.1, 0.24, 0.44, 0.8]) { const w = tm * 1000 - (performance.now() - t0); if (w > 0) await sleep(w); await shot(`act-bet-${tm.toFixed(2).replace('.', '_')}`); }
      await bp;
    });
    await strip('call', 'call', [0.1, 0.5, 0.9], async () => { await world.bet(seat, 0.4); });
    await strip('allin', 'allin', [0.15, 0.45, 0.8, 1.1]);
    world.camK = 5;
  },

  // wardrobe autopilot: 62 s without input -> contact sheet + event log; then the selection presentations
  async autopilot() {
    await world.showWardrobe(params.get('model') === 'nora' ? CFGS.nora : CFGS.hero);
    await sleep(800);
    const av = world.wardrobe.avatar; const st = av.stand;
    log(`AUTO start model=${av.modelId} standing=${av.standing}`);
    const seq = params.get('seq');
    if (seq) {   // forced move sequence for evidence shots (A–F individually)
      for (const nm of seq.split(',')) {
        const dur = nm === 'A' ? 6.5 : nm === 'E' ? 6.0 : 4.2;
        st.move = null; st.present = null; st.deck = []; st.nextAt = 1e9;
        st.startMove(nm, dur);
        for (const tm of [0.5, 1.3, 2.4, dur - 0.3]) { await sleep(Math.max(0, tm * 1000 - (st.move ? st.move.t * 1000 : 0))); await shot(`seq-${nm}-${tm.toFixed(1).replace('.', '_')}`); }
        await sleep(400);
      }
      return;
    }
    const t0 = performance.now(); let last = 0; let i = 0;
    const secs = +(params.get('secs') || 62);
    for (let t = 2; t <= secs; t += 3) {
      const w = t * 1000 - (performance.now() - t0); if (w > 0) await sleep(w);
      const d = world.getDebugInfo();
      log(`AUTO t=${t}s shift=${d.stand.shift} move=${d.stand.move} present=${d.stand.present} last=${d.stand.last.join('/')}`);
      await shot(`auto-${String(i).padStart(2, '0')}-${t}s`); i++;
    }
    const ev = st.events.filter((e) => e.kind === 'move').map((e) => `${e.t}:${e.name}`);
    log(`AUTO moves=${ev.join(' ')} count=${ev.length} restAfter=${st.movesTotal || ''}`);
    const uniq = [...new Set(ev.map((x) => x.split(':')[1]))];
    log(`AUTO distinctMoves=${uniq.join(',')} n=${uniq.length}`);
  },

  async present() {
    await world.showWardrobe(params.get('model') === 'nora' ? CFGS.nora : CFGS.hero);
    await sleep(900);
    const av = world.wardrobe.avatar;
    const list = (params.get('kinds') || 'hair,top,lower,face,voice,trick').split(',').filter(Boolean);
    log(`PRESENT start events=${JSON.stringify(av.stand.events.slice(-2))}`);
    for (const k of list) {
      const t0 = performance.now();
      world.presentLook(k, k === 'trick' ? (params.get('trick') || 'roll') : 'x');
      const marks = k === 'voice' ? [0.4, 0.9, 1.4] : [0.45, 0.85, 1.25, 1.8];
      for (const tm of marks) { const w = tm * 1000 - (performance.now() - t0); if (w > 0) await sleep(w); await shot(`present-${k}-${tm.toFixed(2).replace('.', '_')}`); }
      await sleep(900);
      log(`PRESENT ${k} done`);
    }
    // rapid clicking: three presents within 250 ms -> only the last one plays
    world.presentLook('hair', 'x'); await sleep(80); world.presentLook('top', 'x'); await sleep(80); world.presentLook('face', 'x');
    for (let k = 0; k < 6; k++) { await sleep(150); log(`PRESENT rapid+${(k + 1) * 150}ms -> ${JSON.stringify(av.standInfo)} ev=${JSON.stringify(av.stand.events.slice(-3).map((e) => e.t + ':' + e.kind + (e.kind === 'present' ? ':' + e.detail : e.kind === 'move' ? ':' + e.name : '')))}`); }
    await shot('present-rapid-face');
    await sleep(400);
  },

  // HEAD-TURN INVESTIGATION: logs per-frame world-space rotation of Head/Neck/Spine2 and the right arm during
  // the real tableSession sequence for a bot raise/call: act(seat,'think') nowait -> act(seat,'raise'|'call').
  async headprobe() {
    const V = world.camera.position.constructor;
    const Q = world.camera.quaternion.constructor;
    await stageTable({ room: 'lounge', seats: 6, seed: 3, boardCount: 3, bets: [], pot: 0, active: -1, revealed: [], dealerOn: false });
    await sleep(700);
    const seat = +(params.get('seat') || 3);
    const av = world.avatars[seat];
    const bone = (n) => av.actor.bones.get(n);
    const names = ['Bip01_Head', 'Bip01_Neck', 'Bip01_Spine2', 'Bip01_R_UpperArm', 'Bip01_R_Forearm', 'Bip01_R_Hand', 'Bip01_L_UpperArm'];
    const ref = {}; for (const n of names) { const b = bone(n); ref[n] = b ? b.getWorldQuaternion(new Q()) : null; }
    const rot = av.root.rotation.y; const fwd = new V(Math.sin(rot), 0, Math.cos(rot)); const right = new V(Math.cos(rot), 0, -Math.sin(rot));
    const probe = () => {
      const out = [];
      for (const n of names) {
        const b = bone(n); if (!b) continue;
        const q = b.getWorldQuaternion(new Q()); const d = ref[n].clone().invert().multiply(q);
        let ang = 2 * Math.acos(Math.min(1, Math.abs(d.w))) * 180 / Math.PI;
        const s = Math.sqrt(Math.max(1e-9, 1 - d.w * d.w)); const ax = new V(d.x / s, d.y / s, d.z / s);
        // signed components in avatar root space: yaw (about up), sideways (about fwd), twist (about right)
        out.push(`${n.replace('Bip01_', '')}=${ang.toFixed(0)}°(up:${(ax.y * ang).toFixed(0)},side:${(ax.dot(fwd) * ang).toFixed(0)},tw:${(ax.dot(right) * ang).toFixed(0)})`);
      }
      return out.join(' ');
    };
    const mode = params.get('mode') || 'think+raise';
    log(`HEADPROBE seat=${seat} model=${av.modelId} mode=${mode} rest: ${probe()}`);
    // reviewer-like fixed side camera (manual camera on the actor, from the table side)
    const h = av.getHeadWorldPos(new V());
    world.camGoal = { tx: h.x, ty: 1.0, tz: h.z, yaw: Math.atan2(-h.x, -h.z - 0.01) + 0.5, pitch: 0.42, dist: 2.1, fov: 34 }; world.camK = 50;
    await sleep(400);
    const t0 = performance.now();
    let pA = null;
    if (mode.includes('think')) pA = world.act(seat, 'think');
    const startAct = async (ms) => { const w = ms - (performance.now() - t0); if (w > 0) await sleep(w); return world.act(seat, mode.endsWith('call') ? 'call' : mode.endsWith('fold') ? 'fold' : mode.endsWith('check') ? 'check' : mode.endsWith('allin') ? 'allin' : 'raise'); };
    const delay = +(params.get('delay') || 450);
    let pB = null, started = false;
    const shots = (params.get('shots') || '0.10,0.40,0.69,0.85,1.10').split(',').map(Number);
    let shotIdx = 0;
    for (let i = 0; i < 28; i++) {
      await sleep(50);
      const t = (performance.now() - t0) / 1000;
      if (!started && t >= delay / 1000) { started = true; pB = startAct(0); }
      log(`HP t=${t.toFixed(2)} action=${JSON.stringify(av.action)} micro=${av._microAct ? av._microAct.kind : '-'} ${probe()}`);
      if (shotIdx < shots.length && t >= shots[shotIdx]) { await shot(`headprobe-${shotIdx}-${shots[shotIdx].toFixed(2)}s`); shotIdx++; }
    }
    await Promise.all([pA, pB].filter(Boolean));
    await sleep(600);
    log(`HP-END rest-check: ${probe()}`);
  },

  // QA issue 2: the hero is deciding  // QA issue 2: the hero is deciding (flop, ½-pot bet). With the dynamic camera ON the director must stay
  // pinned on the hero overview for the whole decision (no avatar close-up), and clearHand() must reset cleanly.
  async heroturn() {
    const V = world.camera.position.constructor;
    const heroP = () => world._heroGoal();
    const camErr = () => { const c = world.camState, p = heroP(); return Math.abs(c.tx - p.tx) + Math.abs(c.ty - p.ty) + Math.abs(c.tz - p.tz) + Math.abs(c.dist - p.dist) + Math.abs(c.yaw - p.yaw) + Math.abs(c.pitch - p.pitch) + Math.abs(c.fov - p.fov) * 0.02; };
    await stageTable({ room: 'lounge', seats: 6, seed: 7, boardCount: 3, bets: [[1, 0.25], [2, 0.25]], pot: 0.50, active: -1, revealed: [0], dealerOn: true });
    world.setDynamicCamera(true);
    await sleep(300);
    // a director close-up is in progress when the hero's turn starts (worst case)
    world._nextDynShot();
    world.dynTimer = 8;
    await sleep(350);
    const before = world.getDebugInfo();
    log(`HEROTURN pre-closeup kind=${before.lastDynShot && before.lastDynShot.kind} camGoalDist=${before.camGoal.dist.toFixed(2)} err2hero=${camErr().toFixed(2)}`);
    // hero turn starts (showAction): setActive(0)
    world.setActive(0);
    const t0 = performance.now();
    await sleep(380);
    log(`HEROTURN +380ms heroTurn=${world.getDebugInfo().heroTurn} activeSeat=${world.getDebugInfo().activeSeat} camGoalDist=${world.getDebugInfo().camGoal.dist.toFixed(2)} camErr2hero=${camErr().toFixed(3)}`);
    await shot('heroturn-0.4s');
    // hero picks ½ Pot (0.25): its own bet stack flies to the bet spot while the turn is still open
    const actP = world.act(0, 'call');
    await world.bet(0, 0.25);
    const lastShot0 = world.lastDynShot && world.lastDynShot.t;
    const marks = [[1.5, '1.5s'], [3.0, '3.0s'], [4.5, '4.5s'], [6.5, '6.5s'], [8.6, '8.6s']];
    let last = 0;
    for (const [t, name] of marks) {
      const w = t * 1000 - (performance.now() - t0); if (w > 0) await sleep(w);
      const d = world.getDebugInfo();
      const changed = (d.lastDynShot && d.lastDynShot.t) !== lastShot0;
      log(`HEROTURN +${name} heroTurn=${d.heroTurn} activeSeat=${d.activeSeat} camGoalDist=${d.camGoal.dist.toFixed(2)} err2hero=${camErr().toFixed(3)} lastDyn=${d.lastDynShot ? d.lastDynShot.kind : '-'} dynChanged=${changed} pot=${d.pot.toFixed(2)} potLabel=${world.table.potLabel.sprite.visible}`);
      await shot('heroturn-' + name.replace('.', '_'));
      last = t;
    }
    await actP;
    // director resumes after the hero acted (activeSeat moves on)
    world.setActive(2);
    await sleep(2600);
    const d2 = world.getDebugInfo();
    log(`HEROTURN after-hero-acted heroTurn=${d2.heroTurn} camGoalDist=${d2.camGoal.dist.toFixed(2)} lastDyn=${d2.lastDynShot ? d2.lastDynShot.kind : '-'} dynChanged=${(d2.lastDynShot && d2.lastDynShot.t) !== lastShot0}`);
    await shot('heroturn-after-acted');
    // clearHand(): resets the previous hand cleanly (board, bets, hole cards, pot, win stacks, token)
    world.setActive(-1);
    world._winStacks.push(new (world.table.group.constructor)());   // simulate leftover landed win piles
    const tk0 = world._handToken || 0;
    world.clearHand();
    const d3 = world.getDebugInfo();
    log(`CLEARHAND token ${tk0}->${d3.handToken} board=${world.board.length} boardMeshes=${world.boardMeshes.length} bets=${world.bets.filter(Boolean).length} pot=${d3.pot} potVisible=${d3.potVisible} potLabel=${world.table.potLabel.sprite.visible} hole0=${(world.holeCards[0] || []).length} winStacks=${world._winStacks.length} handActive=${world._handActive} betLabels=${world.table.betLabels.filter((b) => b.sprite.visible).length}`);
    await sleep(300);
    await shot('clearhand');
    // stale award/bet guard: a bet started before clearHand must not set its label afterwards
    await stageTable({ room: 'lounge', seats: 6, seed: 3, boardCount: 0, pot: 0, active: -1, revealed: [], dealerOn: false });
    const betP = world.bet(5, 0.40); world.clearHand(); await betP; await sleep(120);
    log(`CLEARHAND stale-bet bet5=${!!world.bets[5]} label5=${world.table.betLabels[5].sprite.visible} potLabel=${world.table.potLabel.sprite.visible} pot=${world.potAmount}`);
    world.setDynamicCamera(false);
  },

  // QA issue 2b: the pot plaque (flat on the felt) must never overlap a community card from any camera.
  async potlabel() {
    const V = world.camera.position.constructor;
    await stageTable({ room: 'casino', seats: 6, seed: 5, boardCount: 5, bets: [[1, 100], [2, 250], [3, 250], [0, 100]], pot: 700, active: 1, revealed: [1], dealerOn: true });
    await sleep(350);
    const cam = world.camera;
    // pts are already projected (NDC vectors)
    const rectOf = (pts) => { let x0 = 9, x1 = -9, y0 = 9, y1 = -9; for (const q of pts) { if (q.x < x0) x0 = q.x; if (q.x > x1) x1 = q.x; if (q.y < y0) y0 = q.y; if (q.y > y1) y1 = q.y; } return { x0, x1, y0, y1 }; };
    const overlap = (a, b) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) > 1e-4 && Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0)) > 1e-4;
    const sep = (A, B) => {
      for (const P of [A, B]) for (let i = 0; i < P.length; i++) {
        const a = P[i], b = P[(i + 1) % P.length]; const nx = b.y - a.y, ny = a.x - b.x;
        let mnA = 1e9, mxA = -1e9, mnB = 1e9, mxB = -1e9;
        for (const p of A) { const d = p.x * nx + p.y * ny; if (d < mnA) mnA = d; if (d > mxA) mxA = d; }
        for (const p of B) { const d = p.x * nx + p.y * ny; if (d < mnB) mnB = d; if (d > mxB) mxB = d; }
        if (mxA <= mnB + 1e-5 || mxB <= mnA + 1e-5) return true;
      }
      return false;
    };
    const measure = (label) => {
      world.renderNow(); cam.updateMatrixWorld(true); cam.updateProjectionMatrix();
      const quads = [], quadsP = [];
      for (const m of world.boardMeshes) {
        if (!m) continue; const q = [];
        for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) q.push(new V(sx * 0.085 * 0.9, sy * 0.119 * 0.9, 0).applyMatrix4(m.matrixWorld).project(cam));
        quads.push(q); quadsP.push(q);
      }
      const pl = world.table.potLabel; const pm = pl.sprite; const hw = pl.worldW / 2, hd = pl.worldH / 2;
      const pq = [];
      for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) pq.push(new V(sx * hw, sz * hd, 0).applyMatrix4(pm.matrixWorld).project(cam));
      const rb = quads.length ? rectOf(quadsP.flat()) : null, rp = rectOf(pq);
      let hit = false; for (const q of quadsP) if (!sep(q, pq)) hit = true;
      const inView = rp.x1 > -1 && rp.x0 < 1 && rp.y1 > -1 && rp.y0 < 1;
      log(`POTLBL ${label} cards=${quads.length} board=${JSON.stringify(rb ? { x0: +rb.x0.toFixed(2), x1: +rb.x1.toFixed(2), y0: +rb.y0.toFixed(2), y1: +rb.y1.toFixed(2) } : null)} plaque=${JSON.stringify({ x0: +rp.x0.toFixed(2), x1: +rp.x1.toFixed(2), y0: +rp.y0.toFixed(2), y1: +rp.y1.toFixed(2) })} overlap=${hit ? 'YES' : 'no'} inView=${inView} labelVis=${pl.sprite.visible}`);
    };
    measure('hero'); await shot('potlabel-hero');
    const goals = [
      ['low-left', { tx: 0, ty: 0.88, tz: -0.05, yaw: -0.95, pitch: 0.12, dist: 3.4, fov: 42 }],
      ['low-right', { tx: 0, ty: 0.88, tz: -0.05, yaw: 0.95, pitch: 0.12, dist: 3.4, fov: 42 }],
      ['low-front', { tx: 0, ty: 0.88, tz: -0.05, yaw: 0.15, pitch: 0.10, dist: 3.2, fov: 42 }],
      ['low-evidence', { tx: 0, ty: 0.86, tz: -0.05, yaw: -0.55, pitch: 0.22, dist: 3.05, fov: 42 }],
      ['low-back', { tx: 0, ty: 0.88, tz: -0.05, yaw: 2.9, pitch: 0.12, dist: 3.3, fov: 42 }],
      ['tableclose', { tx: 0, ty: 0.82, tz: -0.12, yaw: 0.35, pitch: 1.02, dist: 2.2, fov: 40 }],
      ['potcam', { tx: 0, ty: 0.88, tz: 0.02, yaw: 0.25, pitch: 0.62, dist: 1.4, fov: 34 }],
      ['overshoulder', { tx: -0.5, ty: 0.88, tz: -0.3, yaw: -0.7, pitch: 0.55, dist: 3.5, fov: 36 }],
      ['top', null],
      ['wide', null],
    ];
    for (const [name, g] of goals) {
      if (g) { world.camGoal = { ...g }; world.camK = 40; await sleep(280); }
      else { world.setCameraPreset(name); await sleep(900); }
      measure(name);
      if (['low-left', 'low-right', 'low-evidence', 'tableclose', 'potcam', 'top'].includes(name)) await shot('potlabel-' + name);
    }
    world.setCameraPreset('hero'); await sleep(700);
  },

  // QA issue 3b: speech bubbles stay fully inside the frame in tight close-ups; emote close-up framing.
  async bubbleclamp() {
    const V = world.camera.position.constructor;
    const rectOf = (av) => {
      const sp = av.bubble; if (!sp) return null;
      const cam = world.camera; cam.updateMatrixWorld(true);
      const e = cam.matrixWorld.elements; const right = new V(e[0], e[1], e[2]), up = new V(e[4], e[5], e[6]);
      let x0 = 9, x1 = -9, y0 = 9, y1 = -9;
      for (const sx of [0, 1]) for (const sy of [0, 1]) {
        const p = sp.position.clone().addScaledVector(right, (sx - 0.5) * sp.scale.x).addScaledVector(up, sy * sp.scale.y).project(cam);
        if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y;
      }
      return { x0, x1, y0, y1 };
    };
    const logRect = (tag, av) => {
      const r = rectOf(av);
      const ok = r && r.x0 >= -0.999 && r.x1 <= 0.999 && r.y0 >= -0.999 && r.y1 <= 0.999;
      log(`BUBBLE ${tag} rect=${r ? `x[${r.x0.toFixed(3)},${r.x1.toFixed(3)}] y[${r.y0.toFixed(3)},${r.y1.toFixed(3)}]` : 'none'} inFrame=${ok ? 'YES' : 'NO'} scale=${av.bubble ? av.bubble.scale.x.toFixed(2) : '-'} clamped=${av.bubble ? !!av.bubble.userData.clamped : '-'} dbg=${JSON.stringify(av.bubble ? av.bubble.userData.dbg : null)}`);
      return ok;
    };
    await stageTable({ room: 'lounge', seats: 6, seed: 9, boardCount: 3, bets: [[1, 50]], pot: 150, active: 1, revealed: [1], dealerOn: true });
    await sleep(300);
    world.setDynamicCamera(true);
    // 1) bot emote with the director on -> brief close-up on the emoter, bubble fully in frame
    const ep = world.emote(2, 'applaud');
    await sleep(650); await shot('bubble-emote-0.65s'); logRect('emote-close(2)@0.65', world.avatars[2]);
    await sleep(500); await shot('bubble-emote-1.15s'); logRect('emote-close(2)@1.15', world.avatars[2]);
    await ep; await sleep(400);
    // 2) forced tight close-up with the head near the top edge -> the bubble must be pulled into frame
    world._eventCam = true; world._dynPlate(null);
    const av1 = world.avatars[1]; const h = av1.getHeadWorldPos(new V());
    const p = av1.root.position;
    world.camGoal = { tx: h.x, ty: h.y - 0.16, tz: h.z, yaw: Math.atan2(-p.x, -p.z) + 0.3, pitch: 0.08, dist: 1.25, fov: 30 }; world.camK = 50;
    await sleep(300);
    av1.say('Good luck at the table!', 6);
    await sleep(250);
    logRect('tight-closeup-top', av1);
    world.renderNow(); await sleep(120); await shot('bubble-clamp-tight');
    // 3) emote during the hero's turn: no director cut (hero turn pin wins), bubble still in frame
    world._eventCam = false; world.setCameraPreset('hero'); world.camK = 50; await sleep(500);
    world.setActive(0);
    await sleep(150);
    const e2 = world.emote(3, 'laugh');
    await sleep(700); await shot('bubble-emote-herturn'); logRect('emote-herturn(3)', world.avatars[3]);
    const dd = world.getDebugInfo();
    log(`BUBBLE herturn-cut=${dd.lastDynShot ? dd.lastDynShot.kind : '-'} camGoalDist=${dd.camGoal.dist.toFixed(2)} heroTurn=${dd.heroTurn}`);
    await e2;
    world.setActive(-1);
    world.setDynamicCamera(false);
    world.camK = 5;
  },

  // perf with the seat-avatar package: 6+dealer (lounge) and 10+dealer (casino), hero preset, hair 'table'
  async perf2() {
    for (const [room, n] of [['lounge', 6], ['casino', 10]]) {
      await stageTable({ room, seats: n, seed: 21, boardCount: 5, bets: [[1, 200], [3, 200], [5, 200]], pot: 900, active: 2, revealed: [1], dealerOn: true });
      await sleep(1600);
      const s = []; for (let k = 0; k < 8; k++) { await sleep(500); s.push(world.getDebugInfo().fps); }
      const d = world.getDebugInfo();
      log(`PERF-AV ${room}-${n}+dealer canvas=${world.renderer.domElement.width}x${world.renderer.domElement.height} dpr=${window.devicePixelRatio} fps=${s.join(',')} avg=${Math.round(s.reduce((a, b) => a + b, 0) / s.length)} drawCalls=${d.drawCalls} tris=${d.triangles} hair=${d.hair} dealer=${d.dealerReady} post=${d.post}`);
      // wide preset (hair 'wide') for comparison
      world.setCameraPreset('wide'); await sleep(1400);
      const s2 = []; for (let k = 0; k < 4; k++) { await sleep(500); s2.push(world.getDebugInfo().fps); }
      const d2 = world.getDebugInfo();
      log(`PERF-AV wide ${room}-${n} fps=${s2.join(',')} drawCalls=${d2.drawCalls} tris=${d2.triangles} hair=${d2.hair}`);
      world.setCameraPreset('hero');
      // close-up cut (hair 'close' on one seat, 'wide' on the rest)
      world._setHair('wide', 2, 'close'); await sleep(1000);
      const d3 = world.getDebugInfo();
      log(`PERF-AV event ${room}-${n} drawCalls=${d3.drawCalls} tris=${d3.triangles} hair=${d3.hair} fps=${d3.fps}`);
      world._setHair('table', -1);
    }
    await shot('perf-av-end');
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
    await world.showTable('apartment', 6);
    await world.setSeats(makeSeats(6, 4));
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
