// PKR dev avatar — screenshot / verification scenes for the procedural avatar generator.
// Usage: electron . --test --page dev-avatar.html --width 1600 --height 900 --test-shots <dir>
// Optional: ?scene=gallery,dealer  (default: all scenes)
import * as THREE from '../vendor/three/three.module.js';
import { Avatar } from './world/avatar.js';
import { defaultAvatarConfig } from './world/avatarData.js';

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
scene.background = new THREE.Color('#171a1f');
const camera = new THREE.PerspectiveCamera(32, window.innerWidth / window.innerHeight, 0.05, 80);

// studio lights (similar balance to the lounge/wardrobe rooms)
const hemi = new THREE.HemisphereLight('#f2f6ff', '#2a2620', 0.55); scene.add(hemi);
const key = new THREE.DirectionalLight('#fff2e2', 2.35);
key.position.set(2.2, 3.6, 3.4);
key.castShadow = true;
key.shadow.mapSize.set(2048, 2048);
key.shadow.camera.left = -4; key.shadow.camera.right = 4; key.shadow.camera.top = 4; key.shadow.camera.bottom = -1;
key.shadow.camera.near = 0.5; key.shadow.camera.far = 14;
key.shadow.bias = -0.0006; key.shadow.normalBias = 0.02;
scene.add(key); scene.add(key.target);
const fill = new THREE.DirectionalLight('#cfe0ff', 0.75); fill.position.set(-2.6, 1.8, 2.6); scene.add(fill);
const rim = new THREE.DirectionalLight('#ffd9b0', 1.35); rim.position.set(-1.2, 2.6, -3.2); scene.add(rim);
const front = new THREE.PointLight('#ffe6cc', 6, 9, 1.8); front.position.set(0, 1.6, 2.4); scene.add(front);

// floor disc with soft falloff
{
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(128, 128, 10, 128, 128, 128);
  g.addColorStop(0, 'rgba(70,76,86,1)'); g.addColorStop(0.55, 'rgba(40,44,52,1)'); g.addColorStop(1, 'rgba(23,26,31,0)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const floor = new THREE.Mesh(new THREE.CircleGeometry(7.5, 48), new THREE.MeshStandardMaterial({ map: tex, transparent: true, roughness: 0.9, metalness: 0 }));
  floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);
}

// fake poker table for dealer / seated scenes
function makeTable() {
  const grp = new THREE.Group();
  const felt = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 0.05, 64), new THREE.MeshStandardMaterial({ color: '#1f4d6b', roughness: 0.92 }));
  felt.scale.set(1.55, 1, 0.82); felt.position.y = 0.735; felt.receiveShadow = true; felt.castShadow = true; grp.add(felt);
  const railShape = new THREE.Shape(); railShape.absellipse(0, 0, 1.80, 0.97, 0, Math.PI * 2, false, 0);
  const hole = new THREE.Path(); hole.absellipse(0, 0, 1.56, 0.83, 0, Math.PI * 2, true, 0); railShape.holes.push(hole);
  const rg = new THREE.ExtrudeGeometry(railShape, { depth: 0.06, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.03, bevelSegments: 4, curveSegments: 56 });
  rg.rotateX(-Math.PI / 2);
  const rail = new THREE.Mesh(rg, new THREE.MeshStandardMaterial({ color: '#33201a', roughness: 0.5 }));
  rail.position.y = 0.775; rail.castShadow = true; rail.receiveShadow = true; grp.add(rail);
  const ped = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.75, 0.72, 20), new THREE.MeshStandardMaterial({ color: '#1c130f', roughness: 0.7 }));
  ped.position.y = 0.36; grp.add(ped);
  return grp;
}
const table = makeTable(); table.visible = false; scene.add(table);

let holder = new THREE.Group(); scene.add(holder);
const live = [];
function clearAvatars() {
  for (const a of live) { holder.remove(a.root); a.dispose(); }
  live.length = 0;
  holder.position.set(0, 0, 0); holder.rotation.y = 0;
}
function addAvatar(cfg, opts = {}, x = 0, z = 0, ry = 0) {
  const av = new Avatar(cfg, opts);
  av.root.position.set(x, 0, z); av.root.rotation.y = ry;
  holder.add(av.root); live.push(av);
  return av;
}
function freeze(av, name, p, steps = 40) {
  av.playAction(name);
  if (!av.action) return;
  const dur = av.action.dur;
  for (let i = 0; i < steps; i++) { av.action.t = Math.max(0, p * dur - 0.004); av.update(0.004, 0.004); }
  av.update(0.0001, 0.0001);
}
function setCam(px, py, pz, tx, ty, tz, fov = 32) {
  camera.position.set(px, py, pz); camera.fov = fov; camera.updateProjectionMatrix(); camera.lookAt(tx, ty, tz);
}
async function shot(name) {
  // let the compositor present the freshly drawn frame before capturing
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  scene.updateMatrixWorld(true);
  renderer.render(scene, camera);
  await sleep(90);
  const file = await window.pkrAPI.capture(TAG + name);
  const info = renderer.info.render;
  log(`shot ${TAG + name} -> ${file} calls=${info.calls} tris=${info.triangles}`);
  return file;
}

// ------------------------------------------------------------------ configs --
const CFG = {
  hero: { gender: 'm', skin: 2, face: 0, hairStyle: 3, hairColor: 1, facialHair: 1, eyeColor: 1, glasses: 0, hat: 0, shirt: { style: 2, color: 0 }, pants: { style: 0, color: 1 }, shoes: { style: 2, color: 2 }, accessory: 2 },
  casualM: { gender: 'm', skin: 1, face: 1, hairStyle: 1, hairColor: 2, facialHair: 0, eyeColor: 1, glasses: 0, hat: 1, shirt: { style: 1, color: 1 }, pants: { style: 0, color: 2 }, shoes: { style: 0, color: 0 }, accessory: 0 },
  hoodie: { gender: 'm', skin: 4, face: 2, hairStyle: 5, hairColor: 0, facialHair: 4, eyeColor: 0, glasses: 0, hat: 4, shirt: { style: 3, color: 4 }, pants: { style: 1, color: 4 }, shoes: { style: 0, color: 5 }, accessory: 0 },
  suit: { gender: 'm', skin: 0, face: 3, hairStyle: 3, hairColor: 3, facialHair: 2, eyeColor: 2, glasses: 1, hat: 0, shirt: { style: 4, color: 7 }, pants: { style: 1, color: 2 }, shoes: { style: 1, color: 1 }, accessory: 2 },
  cowboy: { gender: 'm', skin: 3, face: 2, hairStyle: 2, hairColor: 0, facialHair: 4, eyeColor: 0, glasses: 2, hat: 2, shirt: { style: 0, color: 11 }, pants: { style: 0, color: 4 }, shoes: { style: 2, color: 2 }, accessory: 0 },
  tankM: { gender: 'm', skin: 3, face: 1, hairStyle: 7, hairColor: 1, facialHair: 3, eyeColor: 1, glasses: 0, hat: 0, shirt: { style: 5, color: 8 }, pants: { style: 2, color: 5 }, shoes: { style: 0, color: 3 }, accessory: 1 },
  femA: { gender: 'f', skin: 1, face: 0, hairStyle: 4, hairColor: 3, facialHair: 0, eyeColor: 2, glasses: 0, hat: 0, shirt: { style: 5, color: 9 }, pants: { style: 0, color: 5 }, shoes: { style: 0, color: 0 }, accessory: 1 },
  femB: { gender: 'f', skin: 0, face: 1, hairStyle: 6, hairColor: 4, facialHair: 0, eyeColor: 1, glasses: 1, hat: 4, shirt: { style: 0, color: 3 }, pants: { style: 3, color: 2 }, shoes: { style: 1, color: 0 }, accessory: 2 },
  femC: { gender: 'f', skin: 5, face: 3, hairStyle: 5, hairColor: 0, facialHair: 0, eyeColor: 3, glasses: 0, hat: 3, shirt: { style: 3, color: 2 }, pants: { style: 0, color: 0 }, shoes: { style: 0, color: 4 }, accessory: 0 },
  femD: { gender: 'f', skin: 2, face: 2, hairStyle: 3, hairColor: 1, facialHair: 0, eyeColor: 1, glasses: 0, hat: 0, shirt: { style: 2, color: 6 }, pants: { style: 1, color: 0 }, shoes: { style: 1, color: 1 }, accessory: 0 },
};

const SCENES = {
  // ---- 10 varied avatars in two rows of five
  async gallery() {
    table.visible = false;
    const list = [CFG.hero, CFG.femA, CFG.casualM, CFG.suit, CFG.cowboy, CFG.hoodie, CFG.femB, CFG.tankM, CFG.femC, CFG.femD];
    setCam(0, 1.15, 4.3, 0, 1.02, 0, 34);
    for (let row = 0; row < 2; row++) {
      clearAvatars();
      for (let i = 0; i < 5; i++) {
        const cfg = list[row * 5 + i];
        addAvatar(cfg, { pose: 'stand' }, (i - 2) * 0.86, 0, (i - 2) * -0.06);
      }
      await shot(`gallery-${row + 1}`);
    }
    clearAvatars();
    // hero 3/4 at larger scale
    addAvatar(CFG.hero, { pose: 'stand' }, 0, 0, -0.25);
    setCam(0.55, 1.18, 2.6, 0, 1.02, 0, 32);
    await shot('gallery-hero');
    clearAvatars();
  },

  // ---- dealer behind the table
  async dealer() {
    table.visible = true; clearAvatars();
    const dcfg = { ...CFG.hero, gender: 'm', skin: 1, face: 0, hairStyle: 3, hairColor: 1, facialHair: 0, glasses: 0, hat: 0 };
    addAvatar(dcfg, { pose: 'stand', dealer: true }, 0, -1.35, 0);
    setCam(0, 1.45, 2.6, 0, 1.12, -0.3, 34);
    await shot('dealer-table');
    setCam(0.35, 1.62, 0.95, 0, 1.5, -1.35, 26);
    await shot('dealer-closeup');
    clearAvatars(); table.visible = false;
  },

  // ---- head close-ups
  async closeups() {
    table.visible = false;
    const shots = [['closeup-male', CFG.hero], ['closeup-female', CFG.femA], ['closeup-beard-glasses', CFG.hoodie], ['closeup-female-curly', CFG.femC], ['closeup-suit', CFG.suit]];
    for (const [name, cfg] of shots) {
      clearAvatars();
      addAvatar(cfg, { pose: 'stand' }, 0, 0, -0.22);
      setCam(0.22, 1.66, 1.18, 0, 1.6, 0.02, 24);
      await shot(name);
    }
    clearAvatars();
  },

  // ---- expressions grid (7 heads)
  async expressions() {
    table.visible = false; clearAvatars();
    const ex = ['neutral', 'smile', 'frown', 'surprised', 'angry', 'sad', 'laugh'];
    ex.forEach((n, i) => {
      const av = addAvatar({ ...CFG.hero, hat: 0, glasses: 0 }, { pose: 'stand' }, (i - 3) * 0.44, 0, 0);
      av.setExpression(n);
      for (let k = 0; k < 60; k++) av.update(0.008, 0.008);
    });
    setCam(0, 1.66, 3.5, 0, 1.655, 0, 30);
    await shot('expressions');
    clearAvatars();
  },

  // ---- hair styles, facial hair, hats, glasses, face shapes
  async headsets() {
    table.visible = false;
    const row = async (name, cfgs, dist, y = 1.62, fov = 26) => {
      clearAvatars();
      const n = cfgs.length;
      cfgs.forEach((cfg, i) => {
        const av = addAvatar({ ...cfg, shirt: { style: 1, color: 7 } }, { pose: 'stand' }, (i - (n - 1) / 2) * 0.50, 0, 0);
        for (let k = 0; k < 3; k++) av.update(0.01, 0.01);
      });
      const d = Math.max(dist, (0.25 * n + 0.20) / (Math.tan((fov * Math.PI) / 360) * (window.innerWidth / window.innerHeight)));
      setCam(0, y, d, 0, y - 0.02, 0, fov);
      await shot(name);
    };
    await row('hair-styles', [0, 1, 2, 3, 4, 5, 6, 7].map((v) => ({ ...CFG.hero, hairStyle: v, facialHair: 0 })), 4.35);
    await row('facial-hair', [0, 1, 2, 3, 4].map((v) => ({ ...CFG.hero, hairStyle: 1, facialHair: v })), 2.9);
    await row('hats', [0, 1, 2, 3, 4].map((v) => ({ ...CFG.hero, hat: v })), 3.0);
    await row('glasses', [0, 1, 2].map((v) => ({ ...CFG.hero, glasses: v })), 2.0);
    await row('face-shapes', [0, 1, 2, 3].map((v) => ({ ...CFG.hero, face: v, hairStyle: 1, facialHair: 0 })), 2.5);
    clearAvatars();
  },

  // ---- full body outfit line-up
  async outfits() {
    table.visible = false;
    const tops = { m: ['Polo', 'Tee', 'Shirt', 'Hoodie', 'Suit', 'Tank'], f: ['Polo', 'Tee', 'Shirt', 'Hoodie', 'Suit', 'Dress'] };
    for (const g of ['m', 'f']) {
      clearAvatars();
      const cf = [];
      for (let i = 0; i < 6; i++) {
        const base = g === 'm' ? { ...CFG.hero, facialHair: 1, hat: 0, glasses: 0 } : { ...CFG.femD, facialHair: 0, hat: 0, glasses: 0 };
        cf.push({ ...base, shirt: { style: i, color: [2, 1, 0, 4, 7, 9][i] }, pants: { style: i === 5 && g === 'f' ? 0 : [0, 1, 0, 1, 1, 2][i], color: [1, 1, 2, 2, 2, 1][i] }, shoes: { style: i === 4 ? 1 : 0, color: i === 4 ? 1 : 0 } });
      }
      cf.forEach((cfg, i) => addAvatar(cfg, { pose: 'stand' }, (i - 2.5) * 0.72, 0, 0));
      setCam(0, 1.12, 4.4, 0, 0.98, 0, 34);
      await shot(`outfits-${g}`);
    }
    clearAvatars();
  },

  // ---- seated at the table (hero view style)
  async seated() {
    table.visible = true; clearAvatars();
    const seats = [
      { x: 0, z: 1.72, ry: Math.PI, cfg: CFG.hero },
      { x: -1.95, z: 0.95, ry: Math.PI * 0.72, cfg: CFG.femA },
      { x: 1.95, z: 0.95, ry: -Math.PI * 0.72, cfg: CFG.casualM },
      { x: -1.55, z: -0.85, ry: Math.PI * 0.28, cfg: CFG.suit },
      { x: 1.55, z: -0.85, ry: -Math.PI * 0.28, cfg: CFG.femB },
    ];
    for (const s of seats) {
      const av = addAvatar(s.cfg, { pose: 'sit' }, s.x, s.z, s.ry);
      for (let k = 0; k < 4; k++) av.update(0.01, 0.01);
    }
    addAvatar({ ...CFG.hero, skin: 1 }, { pose: 'stand', dealer: true }, 0, -1.85, 0);
    setCam(0, 2.15, 4.35, 0, 0.82, 0.15, 40);
    await shot('seated-table');
    // closer on the hero seat
    setCam(-0.9, 1.55, 3.3, -0.1, 0.95, 1.6, 32);
    await shot('seated-hero-close');
    // side view of a seated player
    setCam(-2.9, 1.25, 2.6, -1.9, 0.85, 1.0, 32);
    await shot('seated-side');
    clearAvatars(); table.visible = false;
  },

  // ---- action / pose strip
  async poses() {
    table.visible = false;
    const groups = [
      ['poses-1', [['peek', 0.62], ['deal', 0.52], ['collect', 0.80], ['push', 0.56]]],
      ['poses-2', [['trick', 0.40], ['win', 0.66], ['lose', 0.50], ['laugh', 0.30]]],
      ['poses-3', [['call', 0.55], ['raise', 0.50], ['fold', 0.50], ['think', 0.50]]],
      ['poses-4', [['applaud', 0.36], ['cry', 0.50], ['cool', 0.50], ['shipit', 0.50]]],
    ];
    for (const [name, list] of groups) {
      clearAvatars();
      list.forEach(([act, p], i) => {
        const cfg = i % 2 === 0 ? CFG.hero : CFG.femD;
        const av = addAvatar({ ...cfg, hat: 0, glasses: 0 }, { pose: 'sit' }, (i - 1.5) * 0.80, 0, 0);
        freeze(av, act, p);
      });
      setCam(0, 1.35, 3.15, 0, 0.85, 0, 32);
      await shot(name);
    }
    clearAvatars();
  },

  // ---- speech + emote bubbles
  async bubbles() {
    table.visible = false; clearAvatars();
    const a = addAvatar(CFG.hero, { pose: 'stand' }, -0.55, 0, 0.15);
    const b = addAvatar(CFG.femA, { pose: 'stand' }, 0.55, 0, -0.15);
    a.say('Nice call!', 6); b.emote('laugh');
    for (let k = 0; k < 24; k++) { a.update(0.05, 0.05); b.update(0.05, 0.05); }
    setCam(0, 1.35, 3.4, 0, 1.15, 0, 34);
    await shot('bubbles');
    clearAvatars();
  },

  // ---- perf: 10 avatars, fps + draw calls
  async perf() {
    table.visible = true; clearAvatars();
    const cfgs = [CFG.hero, CFG.femA, CFG.casualM, CFG.suit, CFG.cowboy, CFG.hoodie, CFG.femB, CFG.tankM, CFG.femC, CFG.femD];
    for (let i = 0; i < 10; i++) {
      const ang = (i / 10) * Math.PI * 2 + Math.PI;
      addAvatar(cfgs[i], { pose: 'sit' }, Math.sin(ang) * 2.35, -Math.cos(ang) * 1.55, ang + Math.PI);
    }
    setCam(0, 2.4, 4.9, 0, 0.8, 0, 44);
    for (let k = 0; k < 30; k++) for (const a of live) a.update(0.016, 0.016);
    // fps measurement
    let frames = 0; const t0 = performance.now();
    while (performance.now() - t0 < 2500) {
      for (const a of live) a.update(0.016, 0.016);
      scene.updateMatrixWorld(true);
      renderer.render(scene, camera);
      frames++;
      await sleep(0);
    }
    const fps = Math.round((frames / (performance.now() - t0)) * 1000);
    const info = renderer.info.render;
    log(`PERF avatars=10 fps=${fps} calls=${info.calls} tris=${info.triangles} textures=${renderer.info.memory.textures} geos=${renderer.info.memory.geometries}`);
    await shot('perf-10-avatars');
    clearAvatars(); table.visible = false;
  },
};

async function main() {
  log('dev-avatar start ' + JSON.stringify(await window.pkrAPI.info().catch(() => ({}))));
  const names = only || Object.keys(SCENES);
  for (const n of names) {
    if (!SCENES[n]) { log('unknown scene ' + n); continue; }
    try { await SCENES[n](); log('scene ' + n + ' ok'); }
    catch (err) { log('scene ' + n + ' FAILED ' + (err && (err.stack || err))); }
  }
  log('dev-avatar done');
  await sleep(120);
  try { window.pkrAPI.quit(); } catch (_) { /* ignore */ }
}
main();
