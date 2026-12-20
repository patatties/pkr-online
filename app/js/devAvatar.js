// PKR dev avatar — studio / verification scenes for the seat-avatar package integration
// (Rocketbox GLB rigs bm04 Lars + fp02 Nora, HAR1 hair library, glasses) through the catalog-driven
// Avatar wrapper (js/world/avatar.js + avatarData.js v2).
// Usage: electron . --test --page dev-avatar.html --width 1600 --height 900 --test-shots <dir>
// Optional: ?scene=nora,lars,hair,glasses,expressions,actions,switch,detail   (default: all)
import * as THREE from '../vendor/three/three.module.js';
import { Avatar } from './world/avatar.js';
import { loadAvatarAssets, avatarAssets } from './world/seat/avatarAssets.js';
import { validateAvatarConfig, defaultAvatarConfig, AVATAR_CATALOG, catalogItemsFor } from './world/avatarData.js';

const log = (m) => { try { window.pkrAPI.log('[dev-avatar] ' + m); } catch (_) { /* ignore */ } };
window.addEventListener('error', (e) => log('ERROR ' + (e.message || e.error) + ' @' + (e.filename || '') + ':' + (e.lineno || '')));
window.addEventListener('unhandledrejection', (e) => log('REJECTION ' + (e.reason && (e.reason.stack || e.reason))));
const params = new URLSearchParams(location.search || '');
const only = params.get('scene') ? params.get('scene').split(',').map((s) => s.trim()).filter(Boolean) : null;
const TAG = params.get('tag') ? params.get('tag') + '-' : '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const canvas = document.getElementById('gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.95;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
const scene = new THREE.Scene();
scene.background = new THREE.Color('#10151b');
const camera = new THREE.PerspectiveCamera(32, window.innerWidth / window.innerHeight, 0.05, 60);

// ---- studio: soft key from front-left, cool fill, warm rim, gentle front fill -----------------
const hemi = new THREE.HemisphereLight('#f3f7ff', '#2a2620', 0.62); scene.add(hemi);
const key = new THREE.DirectionalLight('#fff1e0', 2.5); key.position.set(1.9, 3.4, 3.2); key.castShadow = true;
key.shadow.mapSize.set(2048, 2048); key.shadow.camera.left = -3; key.shadow.camera.right = 3; key.shadow.camera.top = 3.6; key.shadow.camera.bottom = -0.4; key.shadow.camera.near = 0.5; key.shadow.camera.far = 12;
key.shadow.bias = -0.0005; key.shadow.normalBias = 0.02; scene.add(key); scene.add(key.target);
const fill = new THREE.DirectionalLight('#cfe0ff', 0.72); fill.position.set(-2.6, 1.7, 2.4); scene.add(fill);
const rim = new THREE.DirectionalLight('#ffd6a8', 1.35); rim.position.set(-1.4, 2.7, -3.0); scene.add(rim);
const front = new THREE.PointLight('#ffe7cf', 2.6, 9, 1.7); front.position.set(0, 1.5, 2.2); scene.add(front);
{
  const c = document.createElement('canvas'); c.width = c.height = 256; const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(128, 128, 8, 128, 128, 128);
  g.addColorStop(0, 'rgba(66,74,86,1)'); g.addColorStop(0.5, 'rgba(36,42,50,1)'); g.addColorStop(1, 'rgba(16,21,27,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const floor = new THREE.Mesh(new THREE.CircleGeometry(6.5, 48), new THREE.MeshStandardMaterial({ map: tex, transparent: true, roughness: 0.92 }));
  floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);
}
// simple studio stool (the GLB rigs are seated)
const stool = new THREE.Group(); scene.add(stool);
{
  const mat = new THREE.MeshStandardMaterial({ color: '#2b313a', roughness: 0.85 });
  const seat = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.25, 0.07, 28), mat); seat.position.y = 0.525; seat.castShadow = true; seat.receiveShadow = true; stool.add(seat);
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.09, 0.49, 16), mat); post.position.y = 0.245; post.castShadow = true; stool.add(post);
  const base = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.34, 0.04, 28), mat); base.position.y = 0.02; stool.add(base);
}
stool.visible = false;

const live = [];
function clearAvatars() { for (const a of live) { scene.remove(a.root); a.dispose(); } live.length = 0; }
function addAvatar(cfg, opts = {}, x = 0, z = 0, ry = 0) {
  const av = new Avatar(cfg, { pose: 'sit', forward: 0, ...opts });
  av.root.position.set(x, 0, z); av.root.rotation.y = ry;
  scene.add(av.root); live.push(av);
  return av;
}
function setCam(px, py, pz, tx, ty, tz, fov = 32) {
  camera.position.set(px, py, pz); camera.fov = fov; camera.updateProjectionMatrix(); camera.lookAt(tx, ty, tz);
}
async function shot(name) {
  const av0 = live[0];
  if (av0) av0.update(0.0001, 0.0001);
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  scene.updateMatrixWorld(true);
  renderer.render(scene, camera);
  await sleep(80);
  const file = await window.pkrAPI.capture(TAG + name);
  const info = renderer.info.render;
  log(`shot ${TAG + name} -> ${file} calls=${info.calls} tris=${info.triangles}`);
  return file;
}
// advance all live avatars by `seconds` in small steps (to freeze animation moments for captures)
function advance(seconds, step = 0.02) {
  let left = seconds;
  while (left > 0) { const d = Math.min(step, left); for (const a of live) a.update(d, d); left -= d; }
}

const LOOK = {
  noraWave: { v: 2, model: 'fp02', slots: { hair: { id: 'hair.wave', color: 'chestnut' }, glasses: { id: 'glasses.none' } } },
  noraCrop: { v: 2, model: 'fp02', slots: { hair: { id: 'hair.crop', color: 'chestnut' }, glasses: { id: 'glasses.none' } } },
  noraKnot: { v: 2, model: 'fp02', slots: { hair: { id: 'hair.knot', color: 'chestnut' }, glasses: { id: 'glasses.none' } } },
  lars: { v: 2, model: 'bm04', slots: { hair: { id: 'hair.crop', color: 'espresso' }, glasses: { id: 'glasses.none' } } },
  larsKnot: { v: 2, model: 'bm04', slots: { hair: { id: 'hair.knot', color: 'espresso' }, glasses: { id: 'glasses.none' } } },
  larsNone: { v: 2, model: 'bm04', slots: { hair: { id: 'hair.none' }, glasses: { id: 'glasses.none' } } },
  larsWave: { v: 2, model: 'bm04', slots: { hair: { id: 'hair.wave', color: 'espresso' }, glasses: { id: 'glasses.none' } } },
};

const SCENES = {
  // ---- single character turnarounds (Nora + Lars) in full 'close' hair detail -----------------
  async nora() {
    stool.visible = true;
    const av = addAvatar(LOOK.noraWave, { detail: 'close', phase: 0.13 });
    advance(0.6);
    setCam(0, 1.12, 2.55, 0, 0.98, 0, 32); await shot('nora-front');
    setCam(1.28, 1.2, 2.05, 0, 0.98, 0, 32); await shot('nora-3q');
    setCam(0.55, 1.28, -2.25, 0, 0.98, 0, 32); await shot('nora-back');
    setCam(0.22, 2.3, 0.78, 0, 1.1, -0.02, 34); await shot('nora-crown');
    setCam(0.17, 1.3, 0.92, 0, 1.22, -0.04, 30); await shot('nora-portrait');
    setCam(-1.9, 1.15, 0.25, 0, 1.05, 0, 32); await shot('nora-side');
    log(`NORA model=${av.modelId} look=${JSON.stringify(av.look)} head=${av.getHeadWorldPos().toArray().map((v) => +v.toFixed(3))}`);
    clearAvatars();
  },
  async lars() {
    stool.visible = true;
    const av = addAvatar(LOOK.lars, { detail: 'close', phase: 0.31 });
    advance(0.6);
    setCam(0, 1.16, 2.55, 0, 1.02, 0, 32); await shot('lars-front');
    setCam(1.28, 1.24, 2.05, 0, 1.02, 0, 32); await shot('lars-3q');
    setCam(0.55, 1.32, -2.25, 0, 1.02, 0, 32); await shot('lars-back');
    setCam(0.22, 2.38, 0.78, 0, 1.16, -0.02, 34); await shot('lars-crown');
    setCam(0.19, 1.39, 1.12, 0, 1.29, -0.04, 30); await shot('lars-portrait');
    setCam(-1.9, 1.18, 0.25, 0, 1.08, 0, 32); await shot('lars-side');
    log(`LARS model=${av.modelId} look=${JSON.stringify(av.look)} head=${av.getHeadWorldPos().toArray().map((v) => +v.toFixed(3))}`);
    clearAvatars();
  },

  // ---- hair styles from the same oblique-top angle (reference: Kapsels.png) --------------------
  async hair() {
    stool.visible = true;
    const av = addAvatar(LOOK.noraWave, { detail: 'close', phase: 0.13 });
    advance(0.4);
    setCam(0.95, 1.82, 1.42, 0, 1.08, 0, 33);
    for (const [name, cfg] of [['nora-hair-wave', LOOK.noraWave], ['nora-hair-crop', LOOK.noraCrop], ['nora-hair-knot', LOOK.noraKnot]]) {
      av.updateLook(cfg); advance(0.05); await shot(name);
    }
    // colours on the same person (wave)
    av.updateLook(LOOK.noraWave);
    for (const col of ['black', 'espresso', 'copper', 'honey', 'silver']) {
      av.setLook({ hairColor: col }); advance(0.05); await shot('nora-colour-' + col);
    }
    av.setLook({ hairColor: 'chestnut' });
    clearAvatars();
    const lv = addAvatar(LOOK.lars, { detail: 'close', phase: 0.31 });
    advance(0.4);
    setCam(0.95, 1.9, 1.42, 0, 1.14, 0, 33);
    for (const [name, cfg] of [['lars-hair-crop', LOOK.lars], ['lars-hair-knot', LOOK.larsKnot], ['lars-hair-wave', LOOK.larsWave], ['lars-hair-none', LOOK.larsNone]]) {
      lv.updateLook(cfg); advance(0.05); await shot(name);
    }
    clearAvatars();
  },

  // ---- glasses: catalog-driven items (incl. the catalog-only 'glasses.amber') -----------------
  async glasses() {
    stool.visible = true;
    const items = catalogItemsFor('glasses', 'fp02').map((i) => i.id);
    log(`CATALOG glasses(fp02)=${items.join(', ')}  hair(fp02)=${catalogItemsFor('hair', 'fp02').map((i) => i.id).join(', ')}  hair(bm04)=${catalogItemsFor('hair', 'bm04').map((i) => i.id).join(', ')}`);
    const av = addAvatar(LOOK.noraWave, { detail: 'close', phase: 0.13 });
    advance(0.4);
    setCam(0.42, 1.32, 1.15, 0.0, 1.24, -0.04, 31);
    for (const id of items) {
      av.setLook({ glasses: id }); advance(0.05); await shot('nora-' + id.replace('.', '-'));
    }
    av.setLook({ glasses: 'glasses.none' });
    clearAvatars();
    const lv = addAvatar(LOOK.lars, { detail: 'close', phase: 0.31 });
    advance(0.3); setCam(0.42, 1.38, 1.15, 0, 1.3, -0.04, 31);
    for (const id of ['glasses.classic', 'glasses.sunglasses', 'glasses.amber']) {
      lv.setLook({ glasses: id }); advance(0.05); await shot('lars-' + id.replace('.', '-'));
    }
    clearAvatars();
  },

  // ---- expressions, smiles and speech / emote bubbles ------------------------------------------
  async expressions() {
    stool.visible = true;
    const av = addAvatar(LOOK.noraWave, { detail: 'close', phase: 0.13 });
    advance(0.4);
    setCam(0.3, 1.28, 1.55, 0, 1.12, 0, 31);
    av.setExpression('neutral'); advance(0.35); await shot('expr-neutral');
    av.setExpression('smile'); advance(0.5); await shot('expr-smile');
    av.emote('laugh'); advance(0.42); await shot('emote-laugh');
    av.say('Good luck at the table!', 4); advance(0.1);
    setCam(0.3, 1.32, 3.05, 0, 1.3, 0, 31); await shot('bubble-say');
    av.emote('cool'); advance(0.5); await shot('emote-cool');
    av.setExpression('sleepy'); advance(0.5); await shot('expr-sleepy');
    clearAvatars();
  },

  // ---- actions: check (5 moments), glance, think, fold, win, lose -------------------------------
  async actions() {
    stool.visible = true;
    const av = addAvatar(LOOK.noraWave, { detail: 'close', phase: 0.13 });
    advance(0.5);
    setCam(1.55, 1.32, 1.55, 0, 0.92, 0, 33);
    // check: the two taps (clip duration 1.0 s)
    av.playAction('check');
    advance(0.01); await shot('action-check-00');
    advance(0.21); await shot('action-check-22');
    advance(0.14); await shot('action-check-36');
    advance(0.14); await shot('action-check-50');
    advance(0.15); await shot('action-check-65');
    advance(0.36); await shot('action-check-100');
    // glance (1.1 s in)
    av.playAction('peek'); advance(1.1); await shot('action-glance-110');
    advance(1.4);
    // micro actions
    av.playAction('think'); advance(0.55); await shot('action-think'); advance(1.0);
    av.playAction('fold'); advance(0.5); await shot('action-fold'); advance(0.8);
    av.playAction('win'); advance(0.55); await shot('action-win'); advance(1.0);
    av.playAction('lose'); advance(0.6); await shot('action-lose'); advance(1.0);
    av.playAction('raise'); advance(0.45); await shot('action-raise'); advance(0.9);
    log(`ACTION unknown returns=${av.playAction('nonsense')} (expect 0/false)`);
    clearAvatars();
  },

  // ---- live switching on two instances of the same base model, mid animation -------------------
  async switch() {
    stool.visible = false;
    const a = addAvatar(LOOK.noraWave, { detail: 'close', phase: 0.13 }, -0.62, 0, 0.12);
    const b = addAvatar(LOOK.noraWave, { detail: 'close', phase: 0.47 }, 0.62, 0, -0.12);
    advance(0.4);
    setCam(0.35, 1.34, 2.05, 0, 1.02, 0, 33);
    await shot('switch-before');
    // B starts a Glance (looks down); while it runs we change A's colour and B's style
    b.playAction('peek'); advance(0.9);
    a.setLook({ hairColor: 'copper' });           // colour only on A
    b.setLook({ hairStyle: 'knot' });              // style only on B, mid-glance
    a.setLook({ glasses: 'glasses.amber' });
    advance(0.05);
    await shot('switch-mid');
    log(`SWITCH a=${JSON.stringify(a.look)} b=${JSON.stringify(b.look)} bAction=${JSON.stringify(b.action)}`);
    advance(1.2);
    b.setLook({ hairStyle: 'crop', hairColor: 'honey' });
    b.setLook({ glasses: 'glasses.classic' });
    advance(0.1); await shot('switch-after');
    // independence check: A untouched by B's changes
    log(`SWITCH independent a=${JSON.stringify(a.look)} b=${JSON.stringify(b.look)}`);
    clearAvatars();
  },

  // ---- hair detail levels (wide / table / close) from the same angle ----------------------------
  async detail() {
    stool.visible = true;
    const av = addAvatar(LOOK.noraWave, { detail: 'table', phase: 0.13 });
    advance(0.4);
    setCam(0.55, 1.7, 1.35, 0, 1.12, 0, 33);
    av.setHairDetail('wide'); advance(0.05); await shot('detail-wide');
    av.setHairDetail('table'); advance(0.05); await shot('detail-table');
    av.setHairDetail('close'); advance(0.05); await shot('detail-close');
    setCam(0.3, 1.3, 2.3, 0, 1.05, 0, 32);
    av.setHairDetail('table'); advance(0.05); await shot('detail-table-far');
    av.setHairDetail('close'); advance(0.05); await shot('detail-close-far');
    clearAvatars();
    stool.visible = false;
  },
};

// ------------------------------------------------------------------ run -------
try {
  const A = await loadAvatarAssets();
  log(`assets ready: ${JSON.stringify(avatarAssets().stats)}`);
  log(`catalog v${AVATAR_CATALOG.version} items=${Object.keys(AVATAR_CATALOG.items).join(', ')}`);
  log(`validate legacy {gender:'f',hairStyle:4,hairColor:3,glasses:2} -> ${JSON.stringify(validateAvatarConfig({ gender: 'f', hairStyle: 4, hairColor: 3, glasses: 2 }).slots)} model=${validateAvatarConfig({ gender: 'f' }).model}`);
  log(`validate junk {model:'zzz',slots:{hair:{id:'hair.none',color:'pink'},glasses:{id:'glasses.laser'}}} -> ${JSON.stringify(validateAvatarConfig({ model: 'zzz', slots: { hair: { id: 'hair.none', color: 'pink' }, glasses: { id: 'glasses.laser' } } }).slots)}`);
  log(`default=${JSON.stringify(defaultAvatarConfig().slots)}`);
  const names = only || Object.keys(SCENES);
  for (const name of names) {
    if (!SCENES[name]) { log(`unknown scene ${name}`); continue; }
    log(`--- scene ${name} ---`);
    const t0 = performance.now();
    await SCENES[name]();
    log(`scene ${name} done in ${Math.round(performance.now() - t0)}ms`);
  }
  clearAvatars();
  log('DEVAVATAR done');
} catch (e) {
  log('FAILED ' + ((e && e.stack) || e));
}
try { await window.pkrAPI.quit(); } catch (_) {}
