// PKR room-only probe — renders a single room (no table/avatars) for fast environment checks.
// Usage: --page js/world/env/roomprobe.html?mode=shots&room=apartment
import * as THREE from '../../../vendor/three/three.module.js';
import { buildRoom } from '../rooms.js';

const log = (m) => { try { window.pkrAPI.log('[roomprobe] ' + m); } catch (_) {} };
window.addEventListener('error', (e) => log('ERROR ' + (e.message || e.error) + ' @' + (e.filename || '') + ':' + (e.lineno || '')));
window.addEventListener('unhandledrejection', (e) => log('REJECTION ' + (e.reason && (e.reason.stack || e.reason))));

const params = new URLSearchParams((location.search || '').replace(/^\?/, ''));
const onlyRoom = params.get('room') || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const canvas = document.getElementById('gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(1);
renderer.setSize(1280, 800, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
const scene = new THREE.Scene();
scene.background = new THREE.Color('#04080b');
const camera = new THREE.PerspectiveCamera(42, 1280 / 800, 0.05, 60);

const CAMS = {
  hero: { tx: 0, ty: 0.80, tz: -0.30, yaw: 0.0, pitch: 0.86, dist: 5.95, fov: 42 },
  wide: { tx: 0, ty: 0.95, tz: -0.05, yaw: -0.62, pitch: 0.40, dist: 5.60, fov: 42 },
  low: { tx: 0.1, ty: 1.02, tz: -1.0, yaw: 0.42, pitch: 0.08, dist: 4.35, fov: 42 },
  low2: { tx: -0.3, ty: 1.0, tz: -0.6, yaw: -0.78, pitch: 0.07, dist: 4.1, fov: 44 },
  ceiling: { tx: 0, ty: 3.25, tz: -3.1, yaw: 0.0, pitch: -0.36, dist: 3.3, fov: 58 },
  table: { tx: 0.0, ty: 0.84, tz: 0.5, yaw: 0.42, pitch: 0.36, dist: 1.95, fov: 38 },
  back: { tx: -0.4, ty: 1.0, tz: 0.6, yaw: Math.PI - 0.55, pitch: 0.16, dist: 4.3, fov: 46 },
  store: { tx: 0.66, ty: 1.048, tz: 0.0, yaw: 0.0, pitch: 0.03, dist: 3.0, fov: 42 },
  storeL: { tx: -1.0, ty: 2.2, tz: -2.6, yaw: 0.0, pitch: 0.02, dist: 2.4, fov: 40 },
  storeR: { tx: 1.4, ty: 2.2, tz: -2.6, yaw: 0.0, pitch: 0.02, dist: 2.4, fov: 40 },
  wallR: { tx: 3.0, ty: 2.05, tz: -0.6, yaw: -1.35, pitch: 0.02, dist: 4.6, fov: 50 },
};
const ROOMS = ['lounge', 'casino', 'apartment', 'wardrobe'];
const shots = [];
const report = { rooms: {} };

function setCam(c) {
  const cp = Math.cos(c.pitch), sp = Math.sin(c.pitch);
  camera.position.set(c.tx + c.dist * Math.sin(c.yaw) * cp, c.ty + c.dist * sp, c.tz + c.dist * Math.cos(c.yaw) * cp);
  camera.fov = c.fov; camera.aspect = 1280 / 800; camera.updateProjectionMatrix();
  camera.lookAt(c.tx, c.ty, c.tz);
  camera.updateMatrixWorld(true);
}
function geomStats(obj) {
  let meshes = 0, tris = 0;
  obj.traverse((o) => { if (!o.isMesh) return; meshes++; const g = o.geometry; const n = g.index ? g.index.count : (g.attributes.position ? g.attributes.position.count : 0); tris += Math.floor(n / 3); });
  return { meshes, tris };
}
const perfMode = params.get('mode') === 'perf';
for (const id of ROOMS) {
  if (onlyRoom && onlyRoom !== id) continue;
  const room = buildRoom(id, { shadowSize: 1024 });
  scene.add(room.group);
  await sleep(120);
  report.rooms[id] = geomStats(room.group);
  log(`ROOMSTATS ${id} ` + JSON.stringify(report.rooms[id]));
  if (perfMode) {
    setCam(CAMS[id === 'wardrobe' ? 'store' : 'hero']);
    for (let k = 0; k < 3; k++) { renderer.render(scene, camera); await sleep(30); }
    let n = 0; const t0 = performance.now();
    await new Promise((res) => { const tick = () => { n++; renderer.render(scene, camera); if (performance.now() - t0 < 3000) requestAnimationFrame(tick); else res(); }; requestAnimationFrame(tick); });
    const ms = performance.now() - t0, fps = Math.round(n / (ms / 1000));
    log(`ROOMPERF ${id} fps=${fps} frames=${n} ms=${Math.round(ms)}`);
    report.rooms[id].fps = fps;
    scene.remove(room.group);
    continue;
  }
  const names = id === 'wardrobe' ? ['store', 'storeL', 'storeR', 'wallR'] : ['hero', 'wide', 'low', 'low2', 'ceiling', 'back', 'wallR'];
  for (const n of names) {
    setCam(CAMS[n]);
    if (typeof room.update === 'function') room.update();
    renderer.render(scene, camera);
    await sleep(40);
    renderer.render(scene, camera);
    const file = await window.pkrAPI.capture(`${id}-${n}`);
    shots.push(`${id}-${n}`); log(`shot ${id}-${n} -> ${file}`);
  }
  scene.remove(room.group);
}
report.shots = shots;
try { await window.pkrAPI.report('roomprobe', report); } catch (_) {}
log('ROOMPROBE done ' + JSON.stringify({ shots: shots.length }));
await sleep(120);
try { window.pkrAPI.quit(); } catch (_) {}
