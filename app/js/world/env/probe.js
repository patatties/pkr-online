// PKR env probe — room screenshots (hero / wide / low / ceiling / table close-up), perf samples and
// geometry diagnostics for the environment upgrade. Run with --page js/world/env/probe.html.
import * as THREE from '../../../vendor/three/three.module.js';
import { PKRWorld } from '../world.js';
import { randomAvatarConfig } from '../avatarData.js';

const log = (m) => { try { window.pkrAPI.log('[envprobe] ' + m); } catch (_) {} };
window.addEventListener('error', (e) => log('ERROR ' + (e.message || e.error) + ' @' + (e.filename || '') + ':' + (e.lineno || '')));
window.addEventListener('unhandledrejection', (e) => log('REJECTION ' + (e.reason && (e.reason.stack || e.reason))));

const params = new URLSearchParams((location.search || '').replace(/^\?/, ''));
const mode = params.get('mode') || 'shots';
const onlyRoom = params.get('room') || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stubAudio = { play() {}, playChips() {}, startAmbient() {}, stopAmbient() {}, startMusic() {}, stopMusic() {} };
const canvas = document.getElementById('gl');
const world = new PKRWorld(canvas, stubAudio);
window.__world = world;
const info = await window.pkrAPI.info();
const shots = [];
async function shot(name) {
  world.renderNow();
  const file = await window.pkrAPI.capture(name);
  shots.push(name); log(`shot ${name} -> ${file}`); return file;
}
const NAMES = ['You', 'Maverick', 'Luna', 'BigSlick', 'Riverman', 'AceHigh', 'Dolly', 'Nutsy', 'Bluffer', 'Quads'];
function makeSeats(n, seed = 1) {
  const out = [];
  for (let i = 0; i < n; i++) out.push({ name: NAMES[i % NAMES.length], avatarConfig: randomAvatarConfig(seed * 31 + i * 7), flag: ['us', 'gb', 'de', 'fr', 'se', 'ca', 'au', 'es', 'nl', 'br'][i % 10], isHero: i === 0 });
  return out;
}
const hole = [[51, 46], [48, 44], [41, 42], [39, 36], [29, 25], [22, 20], [16, 13], [10, 7], [5, 4], [2, 1]];
const board = [49, 40, 37, 34, 31];
async function stage(room, n, o = {}) {
  await world.showTable(room, n);
  world.enableDealer(o.dealer !== false);
  const seats = makeSeats(n, o.seed || 1);
  await world.setSeats(seats);
  world.setStacks(seats.map((_, i) => 950 + ((i * 373 + 137) % 1900)));
  world.setDealer(2);
  for (let i = 0; i < n; i++) await world.dealHole(i, hole[i % hole.length], i === 0 || i === 1);
  await world.dealBoard(board.slice(0, o.boardCount ?? 4));
  for (const [s, amt] of (o.bets || [[1, 100], [3, 100], [n - 2, 100]])) await world.bet(s, amt);
  world.setPot(o.pot ?? 400);
  world.setActive(o.active ?? 0);
  world.setDynamicCamera(false);
  world.setCameraPreset('hero');
  await sleep(400);
}

const CAMS = {
  hero: null,
  wide: null,
  low: { tx: 0.1, ty: 1.02, tz: -1.0, yaw: 0.42, pitch: 0.08, dist: 4.35, fov: 42 },
  low2: { tx: -0.3, ty: 1.0, tz: -0.6, yaw: -0.78, pitch: 0.07, dist: 4.1, fov: 44 },
  ceiling: { tx: 0, ty: 3.25, tz: -3.1, yaw: 0.0, pitch: -0.36, dist: 3.3, fov: 58 },
  table: { tx: 0.0, ty: 0.84, tz: 0.5, yaw: 0.42, pitch: 0.36, dist: 1.95, fov: 38 },
  back: { tx: -0.4, ty: 1.0, tz: 0.6, yaw: Math.PI - 0.55, pitch: 0.16, dist: 4.3, fov: 46 },
};
const ROOMS = [['lounge', 6], ['casino', 10], ['apartment', 6]];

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
function findObjectsNear(box) {
  const out = [];
  const v = new THREE.Vector3();
  world.scene.traverse((o) => {
    if (!o.isMesh && !o.isSprite) return;
    if (!o.geometry) return;
    if (o.isSprite) return;
    const g = o.geometry; if (!g.boundingBox) g.computeBoundingBox();
    if (!g.boundingBox) return;
    const bb = g.boundingBox.clone().applyMatrix4(o.matrixWorld);
    if (bb.max.x < box.x0 || bb.min.x > box.x1 || bb.max.z < box.z0 || bb.min.z > box.z1 || bb.max.y < box.y0 || bb.min.y > box.y1) return;
    out.push({ name: o.name || '(mesh)', mat: o.material && o.material.name, parent: o.parent && o.parent.name, y: [+bb.min.y.toFixed(2), +bb.max.y.toFixed(2)], x: [+bb.min.x.toFixed(2), +bb.max.x.toFixed(2)], z: [+bb.min.z.toFixed(2), +bb.max.z.toFixed(2)] });
    void v;
  });
  return out.slice(0, 12);
}

const report = { mode, rooms: {}, perf: {}, diag: {} };

if (mode === 'shots') {
  for (const [room, n] of ROOMS) {
    if (onlyRoom && onlyRoom !== room) continue;
    await stage(room, n, { seed: room === 'casino' ? 7 : room === 'apartment' ? 3 : 5, boardCount: room === 'apartment' ? 4 : 5, pot: room === 'casino' ? 1250 : 600, active: room === 'casino' ? 9 : 5 });
    await sleep(700);
    const rs = geomStats(world.room.group);
    const ts = geomStats(world.table.static);
    const tsAll = geomStats(world.table.group);
    report.rooms[room] = { room: rs, tableStatic: ts, tableGroup: tsAll, draws: world.getDebugInfo().drawCalls, tris: world.getDebugInfo().triangles, fps: world.getDebugInfo().fps };
    log(`ENVSTATS ${room} roomMeshes=${rs.meshes} roomTris=${rs.tris} inst=${rs.instanced} tableMeshes=${ts.meshes} tableTris=${ts.tris} inst=${ts.instanced} totalDraws=${world.getDebugInfo().drawCalls} totalTris=${world.getDebugInfo().triangles}`);
    for (const [name, cam] of Object.entries(CAMS)) {
      if (cam) { world.camGoal = { ...cam }; world.camK = 60; await sleep(420); }
      else { world.setCameraPreset(name); world.camK = 60; await sleep(700); }
      await shot(`${room}-${name}`);
    }
    if (room === 'casino') {
      // diagnostic: what sits near the top-centre of the table (above the rail, behind the felt)?
      report.diag.nearTop = findObjectsNear({ x0: -0.35, x1: 0.35, z0: -1.25, z1: -0.75, y0: 0.75, y1: 1.5 });
      log('DIAG nearTop ' + JSON.stringify(report.diag.nearTop));
    }
    if (room === 'lounge') {
      // diagnostic: raycast from the table close-up camera through the shiny ball near the foreground chair arm
      world.camGoal = { ...CAMS.table }; world.camK = 60; await sleep(450);
      world.camera.updateMatrixWorld(true);
      const rc = new THREE.Raycaster();
      const hits = [];
      for (const [nx, ny] of [[-0.8875, -0.1125], [-0.86, -0.09], [-0.91, -0.14]]) {
        rc.setFromCamera(new THREE.Vector2(nx, ny), world.camera);
        const h = rc.intersectObjects(world.scene.children, true).filter((x) => x.object.isMesh && x.object.visible);
        hits.push({ ndc: [nx, ny], hit: h.slice(0, 3).map((x) => ({ name: x.object.name, mat: x.object.material && x.object.material.name, d: +x.distance.toFixed(3), p: x.point ? [+x.point.x.toFixed(2), +x.point.y.toFixed(2), +x.point.z.toFixed(2)] : null })) });
      }
      report.diag.loungeRay = hits; log('DIAG loungeRay ' + JSON.stringify(hits));
      world.setCameraPreset('hero');
    }
    world.setCameraPreset('hero');
  }
  // wardrobe
  if (!onlyRoom || onlyRoom === 'wardrobe') {
    await world.showWardrobe(randomAvatarConfig(5));
    await sleep(900);
    const rs = geomStats(world.wardrobe.room.group);
    report.rooms.wardrobe = { room: rs, draws: world.getDebugInfo().drawCalls, tris: world.getDebugInfo().triangles, fps: world.getDebugInfo().fps };
    log(`ENVSTATS wardrobe roomMeshes=${rs.meshes} roomTris=${rs.tris} inst=${rs.instanced} draws=${world.getDebugInfo().drawCalls} tris=${world.getDebugInfo().triangles}`);
    await shot('wardrobe-view');
  }
} else if (mode === 'perf') {
  for (const [room, n] of [['lounge', 6], ['casino', 10]]) {
    await stage(room, n, { seed: 21, boardCount: 5, bets: [[1, 200], [3, 200], [5, 200]], pot: 900, active: 2 });
    await sleep(1600);
    const s = []; for (let k = 0; k < 10; k++) { await sleep(500); s.push(world.getDebugInfo().fps); }
    const d = world.getDebugInfo();
    const rec = { fps: s, avg: Math.round(s.reduce((a, b) => a + b, 0) / s.length), min: Math.min(...s), drawCalls: d.drawCalls, triangles: d.triangles, canvas: `${world.renderer.domElement.width}x${world.renderer.domElement.height}`, dpr: world.renderer.getPixelRatio(), post: d.post };
    report.perf[`${room}-${n}+dealer`] = rec;
    log(`ENVPERF ${room}-${n}+dealer fps=${s.join(',')} avg=${rec.avg} min=${rec.min} drawCalls=${rec.drawCalls} tris=${rec.triangles} canvas=${rec.canvas} dpr=${rec.dpr} post=${rec.post}`);
    // wide preset as extra sample
    world.setCameraPreset('wide'); await sleep(1300);
    const s2 = []; for (let k = 0; k < 4; k++) { await sleep(500); s2.push(world.getDebugInfo().fps); }
    const d2 = world.getDebugInfo();
    log(`ENVPERF wide ${room}-${n} fps=${s2.join(',')} drawCalls=${d2.drawCalls} tris=${d2.triangles}`);
    report.perf[`wide-${room}-${n}`] = { fps: s2, drawCalls: d2.drawCalls, triangles: d2.triangles };
    world.setCameraPreset('hero');
  }
}

report.shots = shots;
try { await window.pkrAPI.report('envprobe-' + mode, report); } catch (_) {}
log('ENVPROBE done ' + JSON.stringify({ shots: shots.length, mode }));
await sleep(150);
try { window.pkrAPI.quit(); } catch (_) {}
