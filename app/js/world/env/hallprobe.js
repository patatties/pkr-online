// PKR tournament-hall probe — world-level screenshots / perf / chip + avatar checks.
// Usage: electron . --test --page "js/world/env/hallprobe.html?mode=shots&room=tournament&seats=10"
import * as THREE from '../../../vendor/three/three.module.js';
import { PKRWorld } from '../world.js';
import { randomAvatarConfig, botPersonaLook, BOT_LOOKS } from '../avatarData.js';
import { BOTS } from '../../engine/botData.js';

const log = (m) => { try { window.pkrAPI.log('[hallprobe] ' + m); } catch (_) {} };
window.addEventListener('error', (e) => { log('ERROR ' + (e.message || e.error) + ' @' + (e.filename || '') + ':' + (e.lineno || '')); setTimeout(() => { try { window.pkrAPI.quit(); } catch (_) {} }, 700); });
window.addEventListener('unhandledrejection', (e) => log('REJECTION ' + (e.reason && (e.reason.stack || e.reason))));

const params = new URLSearchParams((location.search || '').replace(/^\?/, ''));
const mode = params.get('mode') || 'shots';
const onlyRoom = params.get('room') || '';
const seatsArg = parseInt(params.get('seats') || '0', 10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const canvas = document.getElementById('gl');
const stubAudio = { play() {}, playChips() {}, startAmbient() {}, stopAmbient() {}, startMusic() {}, stopMusic() {} };
const shots = [];

async function shot(name) {
  await window.pkrAPI.capture(name);
  shots.push(name); log(`shot ${name}`);
}

// ---------------------------------------------------------------- head probe --
if (mode === 'headprobe') {
  const { loadAvatarAssets, avatarAssets } = await import('../seat/avatarAssets.js');
  await loadAvatarAssets();
  const A = avatarAssets();
  const scene = new THREE.Scene();
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setSize(1280, 800, false);
  const out = {};
  for (const id of ['bm04', 'fp02']) {
    const actor = A.templates[id].create({ phase: 0, shadows: false });
    scene.add(actor.root);
    actor.root.updateMatrixWorld(true);
    actor.update(0);
    actor.root.updateMatrixWorld(true);
    const head = actor.head;
    head.updateWorldMatrix(true, true);
    const inv = new THREE.Matrix4().copy(head.matrixWorld).invert();
    const bb = new THREE.Box3();
    let meshInfo = null;
    const v = new THREE.Vector3();
    actor.root.traverse((o) => {
      if (!o.isSkinnedMesh) return;
      const mname = o.material && o.material.name;
      if (mname !== 'head') return;
      const pos = o.geometry.attributes.position;
      const step = Math.max(1, Math.floor(pos.count / 4000));
      let n = 0;
      for (let i = 0; i < pos.count; i += step) {
        o.getVertexPosition(i, v);
        v.applyMatrix4(o.matrixWorld);
        v.applyMatrix4(inv);
        bb.expandByPoint(v); n++;
      }
      meshInfo = { name: mname, verts: pos.count, sampled: n, material: o.material.name };
    });
    const lp = (bone) => { const b = actor.bones.get(bone); if (!b) return null; const p = b.getWorldPosition(new THREE.Vector3()); inv.multiply ? null : null; p.applyMatrix4(inv); return [+p.x.toFixed(4), +p.y.toFixed(4), +p.z.toFixed(4)]; };
    const bones = [];
    for (const k of actor.bones.keys()) if (/Head|Scalp|Eye|Neck|Hair/i.test(k)) bones.push(k);
    const eyeL = lp('Bip01_LEye'), eyeR = lp('Bip01_REye');
    const mid = eyeL && eyeR ? [(eyeL[0] + eyeR[0]) / 2, (eyeL[1] + eyeR[1]) / 2, (eyeL[2] + eyeR[2]) / 2] : null;
    out[id] = {
      headMesh: meshInfo,
      headLocalBox: { min: bb.min.toArray().map((x) => +x.toFixed(4)), max: bb.max.toArray().map((x) => +x.toFixed(4)) },
      eyeL, eyeR, eyeMid: mid, eyeDist: eyeL && eyeR ? +Math.hypot(eyeL[0] - eyeR[0], eyeL[1] - eyeR[1], eyeL[2] - eyeR[2]).toFixed(4) : null,
      bones,
      boneLocal: Object.fromEntries(['Bip01_HeadNub', 'Bip01_Neck', 'Bip01_Head'].filter((b) => actor.bones.has(b)).map((b) => [b, lp(b)])),
    };
    scene.remove(actor.root);
    actor.dispose();
  }
  log('HEADPROBE ' + JSON.stringify(out));
  try { await window.pkrAPI.report('headprobe', out); } catch (_) {}
  await window.pkrAPI.quit();
}

if (mode === 'headmeasure') {
  // measure head mesh, hair and headwear bounds in Bip01_Head local space on real Avatar instances
  const { loadAvatarAssets, avatarAssets } = await import('../seat/avatarAssets.js');
  const { Avatar } = await import('../avatar.js');
  await loadAvatarAssets();
  const out = {};
  const cases = {
    bm04_cap: { model: 'bm04', slots: { hair: { id: 'hair.crop', color: 'black' }, glasses: { id: 'glasses.none' }, headwear: { id: 'headwear.cap', color: 'crimson' } } },
    bm04_none: { model: 'bm04', slots: { hair: { id: 'hair.crop', color: 'black' }, glasses: { id: 'glasses.none' } } },
    fp02_beanie: { model: 'fp02', slots: { hair: { id: 'hair.wave', color: 'copper' }, glasses: { id: 'glasses.none' }, headwear: { id: 'headwear.beanie', color: 'teal' } } },
    fp02_none: { model: 'fp02', slots: { hair: { id: 'hair.wave', color: 'copper' }, glasses: { id: 'glasses.none' } } },
  };
  for (const [name, cfg] of Object.entries(cases)) {
    const av = new Avatar(cfg, { pose: 'stand', detail: 'close', phase: 0.2 });
    av.root.updateMatrixWorld(true);
    const head = av.actor.head; head.updateWorldMatrix(true, true);
    const inv = new THREE.Matrix4().copy(head.matrixWorld).invert();
    const box = (pred) => {
      const bb = new THREE.Box3(); const v = new THREE.Vector3(); const n = [];
      av.actor.root.traverse((o) => {
        if (!o.isMesh || !pred(o)) return;
        n.push(o.name || (o.material && o.material.name));
        const pos = o.geometry.attributes.position; const step = Math.max(1, Math.floor(pos.count / 1500));
        for (let i = 0; i < pos.count; i += step) {
          if (o.isSkinnedMesh) o.getVertexPosition(i, v); else v.fromBufferAttribute(pos, i);
          v.applyMatrix4(o.matrixWorld); v.applyMatrix4(inv);
          bb.expandByPoint(v);
        }
      });
      return { n, min: bb.min.toArray().map((x) => +x.toFixed(3)), max: bb.max.toArray().map((x) => +x.toFixed(3)) };
    };
    const eyeL = head.worldToLocal(av.actor.bones.get('Bip01_LEye').getWorldPosition(new THREE.Vector3()));
    out[name] = {
      eyeL: eyeL.toArray().map((x) => +x.toFixed(3)),
      head: box((o) => o.material && o.material.name === 'head'),
      hair: box((o) => o.name === 'StrandHair'),
      headwear: box((o) => o.name === 'Headwear' || (o.parent && o.parent.name === 'Headwear')),
    };
    av.dispose();
  }
  log('HEADMEASURE ' + JSON.stringify(out));
  try { await window.pkrAPI.report('headmeasure', out); } catch (_) {}
  await window.pkrAPI.quit();
}

const world = mode === 'lineup' || mode === 'headprobe' || mode === 'headmeasure' || mode === 'audiochk' ? null : new PKRWorld(canvas, stubAudio);
if (world) window.__world = world;
const info = await window.pkrAPI.info();
function geomStats(obj) {
  let meshes = 0, tris = 0, instTris = 0, instCount = 0;
  obj.traverse((o) => {
    if (!o.isMesh) return;
    meshes++;
    const g = o.geometry; if (!g) return;
    const n = g.index ? g.index.count : (g.attributes.position ? g.attributes.position.count : 0);
    const t = Math.floor(n / 3);
    if (o.isInstancedMesh) { instTris += t * o.count; instCount += o.count; }
    else tris += t;
  });
  return { meshes, tris: tris + instTris, instanced: instCount };
}
const BOT_NAMES = BOTS.map((b) => b.name);
function makeSeats(n, seed = 1, real = false) {
  const out = [];
  for (let i = 0; i < n; i++) {
    let avatarConfig;
    if (i === 0) avatarConfig = randomAvatarConfig(seed * 31 + 1);
    else if (real) { const bn = BOT_NAMES[(i * 7 + 3) % BOT_NAMES.length]; avatarConfig = botPersonaLook(bn, BOT_NAMES.indexOf(bn)); }
    else avatarConfig = randomAvatarConfig(seed * 31 + i * 7);
    out.push({ name: i === 0 ? 'You' : BOT_NAMES[(i * 7 + 3) % BOT_NAMES.length], avatarConfig, flag: ['gb', 'us', 'de', 'fr', 'se', 'ca', 'au', 'es', 'nl', 'br'][i % 10], isHero: i === 0 });
  }
  return out;
}
const hole = [[51, 46], [48, 44], [41, 42], [39, 36], [29, 25], [22, 20], [16, 13], [10, 7], [5, 4], [2, 1]];
const board = [49, 40, 37, 34, 31];
async function stage(room, n, o = {}) {
  await world.showTable(room, n);
  world.enableDealer(o.dealer !== false);
  const seats = makeSeats(n, o.seed || 1, o.real);
  if (o.seatOverride) Object.assign(seats, o.seatOverride);
  await world.setSeats(seats);
  world.setStacks(seats.map((_, i) => (o.stacks ? o.stacks[i % o.stacks.length] : 950 + ((i * 373 + 137) % 1900))));
  world.setDealer(o.dealerSeat ?? 2);
  if (o.noCards !== true) {
    for (let i = 0; i < n; i++) await world.dealHole(i, hole[i % hole.length], i === 0 || i === 1);
    await world.dealBoard(board.slice(0, o.boardCount ?? 4));
  }
  for (const [s, amt] of (o.bets || [[1, 100], [3, 100], [n - 2, 100]])) if (s < n) await world.bet(s, amt);
  world.setPot(o.pot ?? 400);
  world.setActive(o.active ?? 0);
  world.setDynamicCamera(false);
  world.setCameraPreset('hero');
  await sleep(450);
}
const CAMS = {
  hero: null,
  wide: 'wide',
  top: 'top',
  low: { tx: 0.1, ty: 1.02, tz: -1.0, yaw: 0.42, pitch: 0.08, dist: 4.35, fov: 42 },
  low2: { tx: -0.3, ty: 1.0, tz: -0.6, yaw: -0.78, pitch: 0.07, dist: 4.1, fov: 44 },
  ceiling: { tx: 0, ty: 3.45, tz: -2.6, yaw: 0.0, pitch: -0.34, dist: 3.9, fov: 60 },
  table: { tx: 0.0, ty: 0.84, tz: 0.5, yaw: 0.42, pitch: 0.36, dist: 1.95, fov: 38 },
  back: { tx: -0.4, ty: 1.05, tz: 0.5, yaw: Math.PI - 0.62, pitch: 0.14, dist: 4.6, fov: 48 },
  bgtables: { tx: 0.0, ty: 1.05, tz: -3.0, yaw: 0.0, pitch: 0.24, dist: 4.8, fov: 52 },
  bgL: { tx: -3.4, ty: 1.0, tz: -3.7, yaw: 0.35, pitch: 0.3, dist: 3.4, fov: 46 },
  bgR: { tx: 3.4, ty: 1.0, tz: -3.5, yaw: -0.35, pitch: 0.3, dist: 3.4, fov: 46 },
};
async function setCam(c) {
  if (!c) { world.setCameraPreset('hero'); world.camK = 60; await sleep(750); return; }
  if (typeof c === 'string') { world.setCameraPreset(c); world.camK = 60; await sleep(750); return; }
  world.camGoal = { ...c }; world.camK = 60; await sleep(500);
}

const report = { mode, rooms: {}, perf: {}, shots };

if (mode === 'shots') {
  const room = onlyRoom || 'tournament';
  const n = seatsArg || 10;
  await stage(room, n, { seed: 5, real: true, boardCount: 5, pot: 10250, bets: [[1, 500], [3, 500], [n - 2, 500]] });
  await sleep(600);
  const rs = geomStats(world.room.group), ts = geomStats(world.table.static);
  const d = world.getDebugInfo();
  report.rooms[room] = { room: rs, tableStatic: ts, draws: d.drawCalls, tris: d.triangles, fps: d.fps };
  log(`HALLSTATS ${room}-${n} roomMeshes=${rs.meshes} roomTris=${rs.tris} tableMesh=${ts.meshes} draws=${d.drawCalls} tris=${d.triangles}`);
  const camNames = (params.get('cams') || 'hero,wide,low,back,bgtables,ceiling').split(',');
  for (const name of camNames) {
    if (!(name in CAMS)) continue;
    await setCam(CAMS[name]);
    await shot(`${room}${n}-${name}`);
  }
} else if (mode === 'perf') {
  const list = [['tournament', 10], ['lounge', 6], ['casino', 10]];
  for (const [room, n] of list) {
    if (onlyRoom && onlyRoom !== room) continue;
    await stage(room, n, { seed: 21, real: room === 'tournament', boardCount: 5, bets: [[1, 200], [3, 200], [5, 200]], pot: 900, active: 2 });
    await sleep(1700);
    const s = []; for (let k = 0; k < 10; k++) { await sleep(500); s.push(world.getDebugInfo().fps); }
    const d = world.getDebugInfo();
    const rec = { fps: s, avg: Math.round(s.reduce((a, b) => a + b, 0) / s.length), min: Math.min(...s), drawCalls: d.drawCalls, triangles: d.triangles, canvas: `${world.renderer.domElement.width}x${world.renderer.domElement.height}`, dpr: world.renderer.getPixelRatio(), post: d.post };
    report.perf[`${room}-${n}+dealer`] = rec;
    log(`HALLPERF ${room}-${n} fps=${s.join(',')} avg=${rec.avg} min=${rec.min} draws=${rec.drawCalls} tris=${rec.triangles}`);
    const rm = geomStats(world.room.group);
    log(`HALLPERF-ROOM ${room} meshes=${rm.meshes} tris=${rm.tris}`);
  }
} else if (mode === 'chips') {
  // fix3 denomination ladder: 507,384 / 1.2M / 1.5M / 1M / 500K / 250K / 75K / 25K on seats 0..7
  const amounts = [507384, 1200000, 1500000, 1000000, 500000, 250000, 75000, 25000, 5000, 3000];
  await stage('tournament', 10, { seed: 5, real: true, stacks: amounts, pot: 507384, bets: [], boardCount: 5 });
  world.setChipFormatter((v) => Math.round(Number(v) || 0).toLocaleString('en-US'));
  world.setStacks(amounts); world.setPot(507384);
  await sleep(700);
  const info = world.getDebugInfo();
  const heights = (world.reserves || []).map((r) => (r && r.group ? +((r.group.userData.height || 0).toFixed(4)) : 0));
  const parts = (world.reserves || []).map((r) => (r && r.group && r.group.userData.parts) || []);
  report.chips = { amounts, heights, parts, draws: info.drawCalls };
  log('CHIPS ' + JSON.stringify({ amounts, heights }));
  await setCam(null); await shot('chips-10-hero');
  await setCam({ tx: 0.2, ty: 0.82, tz: 0.15, yaw: 0.25, pitch: 1.02, dist: 3.6, fov: 42 }); await shot('chips-10-top');
  await setCam({ tx: 0.4, ty: 0.82, tz: 0.35, yaw: 0.8, pitch: 0.38, dist: 2.5, fov: 40 }); await shot('chips-10-close');
  // cash ladder: $0.25 -> 2x10c + 1x5c, $10 -> 2x5, plus a few odd amounts
  const cash = [0.25, 10, 2.5, 0.75, 0.1, 0.05, 37, 15, 0.13, 924.5];
  await stage('lounge', 10, { seed: 5, stacks: cash, pot: 2.5, bets: [], boardCount: 5, real: false });
  world.setStacks(cash);
  await sleep(700);
  world.highlightBoard(null);
  report.cash = { amounts: cash, heights: (world.reserves || []).map((r) => (r && r.group ? +((r.group.userData.height || 0).toFixed(4)) : 0)), parts: (world.reserves || []).map((r) => (r && r.group && r.group.userData.parts) || []) };
  log('CHIPS-CASH ' + JSON.stringify({ amounts: cash, parts: report.cash.parts }));
  await setCam(null); await shot('chips-cash-hero');
  await setCam({ tx: 0.2, ty: 0.82, tz: 0.15, yaw: 0.25, pitch: 1.02, dist: 3.6, fov: 42 }); await shot('chips-cash-top');
  await setCam({ tx: 0.4, ty: 0.82, tz: 0.35, yaw: 0.8, pitch: 0.38, dist: 2.5, fov: 40 }); await shot('chips-cash-close');
} else if (mode === 'camtour') {
  // G19 camera probe: default / action / showdown / result / emote-off states in the tournament hall (6 + 10 seats)
  report.cam = {};
  for (const n of (seatsArg ? [seatsArg] : [6, 10])) {
    await stage('tournament', n, { seed: 5, real: true, boardCount: 5, pot: 183768, bets: [[1, 12500], [3, 12500]], active: 1 });
    world.setChipFormatter((v) => Math.round(Number(v) || 0).toLocaleString('en-US'));
    world.setPot(world.potAmount); world.setStacks(world.stacks);
    await sleep(500);
    await shot(`cam-${n}-default`);
    const cdef = world.getDebugInfo().camera;
    await shot(`cam-${n}-action`);
    // showdown framing (all hole cards face-up for the two players in the hand)
    await world.revealHole(1, world.holeCards[1]); await world.revealHole(n - 2, world.holeCards[n - 2]);
    await sleep(300); await shot(`cam-${n}-showdown`);
    // result / winner shot exactly as awardPot sets it (dynamic director ON path, wide showdown frame)
    world._eventCam = true; world._dynPlate(null);
    await world._camGo(world._bustGoal(1), 9, 800);
    const b = world.board.slice();
    world.highlightBoard(b.slice(0, 3)); world._restoreBoardDimForProbe = null;
    await sleep(250);
    await shot(`cam-${n}-result`);
    const cres = world.getDebugInfo();
    const resPlateK = +(world.table._plateK || 1);
    world.highlightBoard(null);
    // emote with the dynamic camera OFF: camera must stay on the default hero framing (no automatic zoom)
    world._eventCam = false; world.setCameraPreset('hero'); world.camK = 40; await sleep(700);
    const before = { ...world.camState };
    world.emote(1, 'applaud').catch(() => {});
    await sleep(650);
    const during = { ...world.camState };
    await shot(`cam-${n}-emote-off`);
    await sleep(2600);
    const moved = Math.abs(during.dist - before.dist) + Math.abs(during.yaw - before.yaw) + Math.abs(during.pitch - before.pitch) + Math.abs(during.tx - before.tx);
    report.cam[n] = { hero: cdef, resultCam: cres.camera, resultPlateScale: resPlateK, emote: { beforeDist: +before.dist.toFixed(3), duringDist: +during.dist.toFixed(3), moved: +moved.toFixed(4) }, dynamic: world.dynamic };
    log(`CAMTOUR-${n} ` + JSON.stringify(report.cam[n]));
    await sleep(300);
  }
} else if (mode === 'persona') {
  // G22 fix3: same bot name -> same look, no matter who else busts / refills / changes seat
  const n = 10;
  await stage('tournament', n, { seed: 5, real: true, boardCount: 5, pot: 9500, bets: [[1, 250]], });
  await sleep(500);
  world.setChipFormatter((v) => Math.round(Number(v) || 0).toLocaleString('en-US'));
  const names = makeSeats(n, 5, true).map((s) => s.name);
  const readSigs = () => { const o = {}; for (let i = 0; i < n; i++) { const av = world.avatars[i]; if (av) o[world.seats[i].name] = lookSigOf(av.cfg); } return o; };
  const lookSigOf = (c) => [c.model, c.slots.hair.id, c.slots.hair.color || '', c.slots.glasses.id, c.slots.headwear ? c.slots.headwear.id : '', c.slots.headwear ? c.slots.headwear.color || '' : '', c.slots.clothing ? c.slots.clothing.color || '' : ''].join('|');
  const before = readSigs();
  await shot('persona-before');
  // seat 3 busts (null), seat 5 is replaced by a different bot (refill), seat 7 refills with another bot
  const seatsA = makeSeats(n, 5, true);
  seatsA[3] = null;
  seatsA[5] = { ...seatsA[5], name: BOT_NAMES[1], avatarConfig: botPersonaLook(BOT_NAMES[1], 1) };
  await world.setSeats(seatsA); await sleep(400);
  const afterBust = readSigs();
  await shot('persona-busted');
  const seatsB = makeSeats(n, 5, true);
  seatsB[5] = { ...seatsB[5], name: BOT_NAMES[2], avatarConfig: botPersonaLook(BOT_NAMES[2], 2) };   // refill: another new bot
  seatsB[7] = { ...seatsB[7], name: BOT_NAMES[3], avatarConfig: botPersonaLook(BOT_NAMES[3], 3) };
  await world.setSeats(seatsB); await sleep(400);
  const afterRefill = readSigs();
  await shot('persona-refill');
  const stable = [];
  for (const k of Object.keys(afterRefill)) if (before[k] && afterBust[k] && afterRefill[k]) stable.push({ name: k, same: before[k] === afterRefill[k] });
  const uniqBefore = new Set(Object.values(before)).size, uniqAfter = new Set(Object.values(afterRefill)).size;
  report.persona = { before, afterBust, afterRefill, stable, uniqBefore, uniqAfter, names };
  log('PERSONA ' + JSON.stringify({ stable: stable.filter((s) => !s.same), uniqBefore, uniqAfter }));
} else if (mode === 'refund') {
  // G1 fix4: bet 1,130 -> lowered to 230 (session refundExcessBeforeCollect) -> collectBets -> pot shows 230
  report.refund = {};
  for (const n of [6, 10]) {
    await stage('tournament', n, { seed: 5, real: true, boardCount: 0, noCards: true, pot: 0, bets: [], active: 1 });
    world.setChipFormatter((v) => Math.round(Number(v) || 0).toLocaleString('en-US'));
    world.setPot(0);
    const s = 1;
    const res0 = world.reserves[s] ? world.reserves[s].amount : 0;
    await world.bet(s, 1130);
    await sleep(560);
    const mid = { bet: world.bets[s] && world.bets[s].amount, res: world.reserves[s] && world.reserves[s].amount, h: +(world.bets[s] && world.bets[s].stack.userData.height || 0).toFixed(4) };
    await shot(`g1-${n}-bet1130`);
    await world.bet(s, 230);
    await sleep(350);
    const low = { bet: world.bets[s] && world.bets[s].amount, res: world.reserves[s] && world.reserves[s].amount, h: +(world.bets[s] && world.bets[s].stack.userData.height || 0).toFixed(4), labelVisible: !!(world.table.betLabels[s] && world.table.betLabels[s].sprite.visible) };
    await shot(`g1-${n}-bet230`);
    await world.collectBets();
    await sleep(500);
    const pot = world.potAmount;
    const potH = world.potStack ? world.potStack.children.map((c) => +(c.userData.height || 0).toFixed(4)) : [];
    const potVis = !!(world.table.potLabel && world.table.potLabel.sprite.visible);
    await shot(`g1-${n}-pot`);
    // cancel path: a posted bet pulled back to 0 returns its chips to the reserve stack
    await stage('tournament', n, { seed: 5, real: true, boardCount: 0, noCards: true, pot: 0, bets: [], active: 2, stacks: [50000, 60000, 70000, 80000, 90000, 100000] });
    world.setChipFormatter((v) => Math.round(Number(v) || 0).toLocaleString('en-US')); world.setPot(0);
    const r0 = world.reserves[2] ? world.reserves[2].amount : 0;
    await world.bet(2, 5000); await sleep(540);
    const r1 = world.reserves[2] ? world.reserves[2].amount : 0;
    await world.bet(2, 0); await sleep(260);
    const r2 = world.reserves[2] ? world.reserves[2].amount : 0, b2 = world.bets[2] ? world.bets[2].amount : null;
    report.refund[n] = { startRes: res0, mid, low, pot, potH, potLabelVisible: potVis, cancel: { r0, r1, r2, betAfter: b2 } };
    log(`REFUND-${n} ` + JSON.stringify(report.refund[n]));
  }
} else if (mode === 'bets') {
  // fix4: a bet on EVERY seat (big stacks) — bet labels must stay readable above the name plates
  report.bets = {};
  const list = [['tournament', 6], ['tournament', 9], ['tournament', 10], ['lounge', 6], ['casino', 10], ['apartment', 6]];
  const tmtAmts = [12500, 600, 100000, 230, 75000, 5000, 32500, 175000, 9900, 1130];
  const cashAmts = [250, 600, 1130, 230, 5000, 125, 75, 150, 80, 40];
  for (const [room, n] of list) {
    const tmt = room === 'tournament';
    const amts = tmt ? tmtAmts : cashAmts;
    const stacks = tmt ? [500000, 200000, 1000000, 150000, 750000, 50000, 325000, 1500000, 99000, 113000] : [5000, 2000, 10000, 1500, 7500, 500, 3250, 12000, 990, 1130];
    await stage(room, n, { seed: 7, real: tmt, stacks, pot: 0, bets: [], boardCount: 5, active: 1 });
    if (tmt) world.setChipFormatter((v) => Math.round(Number(v) || 0).toLocaleString('en-US'));
    world.setPot(0);
    for (let i = 0; i < n; i++) await world.bet(i, amts[i % amts.length]);
    await sleep(250);
    await setCam(null);
    await shot(`bets-${room}-${n}-hero`);
    await setCam('top');
    await shot(`bets-${room}-${n}-top`);
    report.bets[`${room}-${n}`] = { amts: amts.slice(0, n), bets: world.bets.map((b) => (b ? b.amount : null)) };
    log(`BETS ${room}-${n} ` + JSON.stringify(report.bets[`${room}-${n}`].bets));
  }
} else if (mode === 'w3w4') {
  // W3 board highlight + W4 seatScreen projection markers on 6 / 9 / 10 seats (+ resize & DPR)
  const nList = seatsArg ? [seatsArg] : [6, 9, 10];
  report.w3 = {}; report.w4 = {};
  const markers = document.createElement('div');
  markers.id = 'probe-markers';
  markers.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:99;';
  document.body.appendChild(markers);
  const drawMarkers = (n) => {
    markers.innerHTML = '';
    const pts = [];
    for (let i = 0; i < n; i++) {
      const p = world.seatScreen(i);
      pts.push(p ? { i, x: Math.round(p.x), y: Math.round(p.y) } : { i, x: null, y: null });
      if (!p) continue;
      const d = document.createElement('div');
      d.textContent = 'S' + i;
      d.style.cssText = `position:absolute;left:${p.x}px;top:${p.y}px;transform:translate(-50%,-100%) translateY(-2px);padding:2px 6px;border-radius:6px;background:rgba(255,196,60,0.95);color:#241a00;font:700 12px Arial;white-space:nowrap;box-shadow:0 0 6px rgba(0,0,0,0.6)`;
      markers.appendChild(d);
      const ring = document.createElement('div');
      ring.style.cssText = `position:absolute;left:${p.x}px;top:${p.y}px;width:6px;height:6px;margin:-3px 0 0 -3px;border-radius:50%;background:#ff3b30;box-shadow:0 0 4px #000`;
      markers.appendChild(ring);
    }
    return pts;
  };
  for (const n of nList) {
    await stage('tournament', n, { seed: 5, real: true, boardCount: 5, pot: 123456, bets: [[1, 5000], [3, 5000]], board: board });
    await sleep(350);
    const b = world.board.slice();
    const winIds = n === 6 ? [b[0], b[1], b[2], b[4]] : b.slice(0, 5);
    world.highlightBoard(winIds);
    await sleep(450);
    const hi = world.getDebugInfo().boardHi, dimN = world._boardDim ? world._boardDim.size : 0;
    await setCam(null); await sleep(250);
    const pts = drawMarkers(n);
    await sleep(150);
    await shot(`w3w4-${n}-highlight-hero`);
    await setCam({ tx: 0, ty: 0.82, tz: -0.28, yaw: 0, pitch: 1.05, dist: 2.0, fov: 40 });
    await shot(`w3w4-${n}-highlight-board`);
    world.highlightBoard(null);
    await sleep(350);
    const off = world.getDebugInfo().boardHi;
    await shot(`w3w4-${n}-off`);
    markers.innerHTML = '';
    await setCam(null);
    report.w3[n] = { board: b, winIds, halosOn: hi, halosOff: off, dim: dimN, dimAfterOff: world._boardDim ? world._boardDim.size : -1 };
    report.w4[n] = { pts };
    // resize + high-DPI check on the 10-seat table only
    if (n === 10) {
      const rect0 = world.canvas.getBoundingClientRect();
      await window.pkrAPI.win('setMode', { mode: 'windowed', width: 1024, height: 700 });
      await sleep(700);
      window.dispatchEvent(new Event('resize'));
      world.resize(); await sleep(350);
      const ptsResized = drawMarkers(n);
      const rect1 = world.canvas.getBoundingClientRect();
      await sleep(150);
      await shot(`w3w4-${n}-markers-1024`);
      world.renderer.setPixelRatio(1.5); world.resize(); await sleep(350);
      const ptsDpr = drawMarkers(n);
      await sleep(250);
      await shot(`w3w4-${n}-markers-dpr15`);
      world.renderer.setPixelRatio(1); world.resize();
      await window.pkrAPI.win('setMode', { mode: 'windowed', width: 1280, height: 800 });
      await sleep(700);
      window.dispatchEvent(new Event('resize'));
      world.resize(); await sleep(300);
      report.w4.resize = { rect0: { w: rect0.width, h: rect0.height }, rect1: { w: rect1.width, h: rect1.height }, ptsResized, ptsDpr };
    }
    await sleep(200);
  }
  markers.remove();
  log('W3W4 ' + JSON.stringify({ w3: report.w3, w4: report.w4 }));
} else if (mode === 'audiochk') {
  // ambience check: startAmbient('tournament') must use its own bed (not fall back to lounge)
  const { PKRAudio } = await import('../../audio/audio.js');
  const au = new PKRAudio({ muted: true });
  await au.unlock();
  const okT = au.startAmbient('tournament');
  const roomT = au._ambient && au._ambient.room;
  const okL = au.startAmbient('lounge');
  const roomL = au._ambient && au._ambient.room;
  report.audio = { okT, roomT, okL, roomL, errors: (au.errors || []).slice(-4), lastError: au.lastError || null };
  log('AUDIOCHK ' + JSON.stringify(report.audio));
  au.stopAmbient(0);
} else if (mode === 'mttlabels') {
  // W1/W2 (G7): MTT chip formatter hook + readable 6-digit pot label on the felt
  const fmt = (v) => Math.round(Number(v) || 0).toLocaleString('en-US');
  const amounts = [507384, 1250000, 75000, 250000, 500000, 1000000, 3000, 32500, 175000, 9900];
  await stage('tournament', 10, { seed: 5, real: true, stacks: amounts, pot: 507384, bets: [[1, 12500], [4, 25000], [7, 5000]], boardCount: 5 });
  world.setChipFormatter(fmt);                 // session calls this in MTT/SNG (null in cash) — must refresh live labels
  world.setPot(507384);
  await sleep(700);
  const plates = (world.table._platesData || []).map((d) => d.stackText);
  const betLabels = (world.table.betLabels || []).map((b) => !!(b.sprite && b.sprite.visible));
  report.mtt = { plates, dollarInPlates: plates.some((t) => String(t).includes('$')), potVisible: !!(world.table.potLabel && world.table.potLabel.sprite.visible), fmtSet: typeof world._chipFmt === 'function', drawCalls: world.getDebugInfo().drawCalls };
  log('MTTLABELS ' + JSON.stringify(report.mtt));
  await setCam(null); await shot('mtt-labels-hero');
  await setCam({ tx: 0, ty: 0.8, tz: 0.22, yaw: 0, pitch: 1.18, dist: 2.2, fov: 40 }); await shot('mtt-labels-pot');
  // cash fallback: null restores the default '$' formatter
  world.setChipFormatter(null); world.setPot(925);
  await sleep(250);
  report.mtt.cashPlates = (world.table._platesData || []).map((d) => d.stackText);
  log('MTTLABELS-cash ' + JSON.stringify(report.mtt.cashPlates));
} else if (mode === 'lineup') {
  // NOTE: no PKRWorld here (one WebGL renderer per canvas) — own studio canvas instead of #gl.
  canvas.style.display = 'none';
  const gl2 = document.createElement('canvas'); gl2.id = 'studio';
  gl2.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;display:block';
  document.body.appendChild(gl2);
  // 10 fixed bot personas standing in a row on a plain studio backdrop (silhouette + clothing/headwear check)
  const { loadAvatarAssets, avatarAssets } = await import('../seat/avatarAssets.js');
  const { Avatar } = await import('../avatar.js');
  await loadAvatarAssets();
  const A = avatarAssets();
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#cfd6da');
  const renderer = new THREE.WebGLRenderer({ canvas: gl2, antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(1); renderer.setSize(1280, 800, false);
  renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const cam = new THREE.PerspectiveCamera(30, 1280 / 800, 0.05, 40);
  const setStudioCam = (yaw, pitch, dist, ty) => {
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    cam.position.set(dist * Math.sin(yaw) * cp, ty + dist * sp, dist * Math.cos(yaw) * cp);
    cam.lookAt(0, ty, 0); cam.updateProjectionMatrix();
  };
  const hemi = new THREE.HemisphereLight('#ffffff', '#8a94a0', 1.35); scene.add(hemi);
  const key = new THREE.DirectionalLight('#fff2e0', 2.2); key.position.set(2.5, 4.2, 4.5); key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048); key.shadow.camera.left = -4; key.shadow.camera.right = 4; key.shadow.camera.top = 3; key.shadow.camera.bottom = -1; scene.add(key);
  const fill = new THREE.DirectionalLight('#dfe8ff', 0.9); fill.position.set(-3, 2.5, 2.5); scene.add(fill);
  const rim = new THREE.DirectionalLight('#ffffff', 1.1); rim.position.set(0, 3, -4); scene.add(rim);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(20, 12), new THREE.MeshStandardMaterial({ color: '#aab3b8', roughness: 0.95 }));
  floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);

  const looks = (params.get('looks') === 'roster') ? BOT_LOOKS : BOT_LOOKS;
  report.looks = looks.map((l) => ({ id: l.id, name: l.name, model: l.cfg.model, hair: l.cfg.slots.hair, glasses: l.cfg.slots.glasses.id, headwear: l.cfg.slots.headwear ? l.cfg.slots.headwear.id : null, tint: l.cfg.slots.clothing ? l.cfg.slots.clothing.color : null }));
  const avs = [];
  const N = Math.min(10, looks.length);
  const spacing = N > 8 ? 0.64 : 0.78;
  for (let i = 0; i < N; i++) {
    const cfg = looks[i].cfg;
    const av = new Avatar(cfg, { pose: 'stand', detail: 'close', forward: 0, phase: 0.21 + i * 0.13, bubbleRoot: null });
    av.root.position.set((i - (N - 1) / 2) * spacing, 0, 0);
    av.root.rotation.y = 0.0;
    scene.add(av.root); avs.push(av);
  }
  const settle = async (frames = 90) => { for (let k = 0; k < frames; k++) { for (const av of avs) av.update(1 / 60, 1 / 60); renderer.render(scene, cam); await sleep(1); } };
  setStudioCam(0, 0.08, 7.4, 1.0); await settle(70);
  renderer.render(scene, cam); await shot('lineup-front');
  setStudioCam(0.55, 0.10, 7.4, 1.0); await settle(6); renderer.render(scene, cam); await shot('lineup-3q');
  setStudioCam(Math.PI, 0.10, 7.4, 1.0); await settle(6); renderer.render(scene, cam); await shot('lineup-back');
  // close-up of headwear seats
  const closeups = looks.map((l, i) => ({ l, i })).filter(({ l }) => l.cfg.slots.headwear && l.cfg.slots.headwear.id !== 'headwear.none');
  for (const { l, i } of closeups.slice(0, 4)) {
    const px = (i - (N - 1) / 2) * spacing;
    setStudioCam(0.32, 0.06, 1.9, 1.62);
    cam.position.x += px; cam.lookAt(px, 1.62, 0);
    await settle(4); renderer.render(scene, cam); await shot(`lineup-close-${l.id}`);
  }
} else if (mode === 'wardrobe') {
  await world.showWardrobe(randomAvatarConfig(3));
  await sleep(1200);
  await shot('wardrobe-avatar');
}

try { await window.pkrAPI.report('hallprobe-' + mode, report); } catch (_) {}
log('HALLPROBE done ' + mode + ' shots=' + shots.length);
await sleep(150);
try { window.pkrAPI.quit(); } catch (_) {}
