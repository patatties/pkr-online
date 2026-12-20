/**
 * Three.js r187. This module owns only its cloned characters and their shared GLB.
 * It has no renderer, camera, network, DOM, Electron or game-state dependencies.
 */
import { AnimationMixer, Group, LoopOnce, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneRig } from 'three/addons/utils/SkeletonUtils.js';

export const models = Object.freeze({
  bm04: new URL('./assets/bm04.glb', import.meta.url).href,
  fp02: new URL('./assets/fp02.glb', import.meta.url).href
});

function releaseSkeletons(root) {
  const rigs = new Set();
  root.traverse(o => { if (o.isSkinnedMesh) rigs.add(o.skeleton); });
  for (const rig of rigs) rig.dispose();
}

function releaseTemplate(root) {
  const geometries = new Set(), materials = new Set(), maps = new Set(), images = new Set();
  root.traverse(o => {
    if (!o.isMesh) return;
    geometries.add(o.geometry);
    for (const m of [o.material].flat()) materials.add(m);
  });
  for (const m of materials) for (const t of Object.values(m)) if (t?.isTexture) maps.add(t);
  for (const t of maps) { images.add(t.source.data); t.dispose(); }
  for (const img of images) img?.close?.();
  for (const g of geometries) g.dispose();
  for (const m of materials) m.dispose();
  releaseSkeletons(root);
}

/** Load once per model. The optional source is a URL or the bytes of a complete, self-contained GLB. */
export async function loadSeatModel(id, source = Object.hasOwn(models,id) ? models[id] : undefined) {
  if (!Object.hasOwn(models,id) || !source) throw new RangeError('Unknown seat model: ' + id);
  const loader = new GLTFLoader();
  const bytes = ArrayBuffer.isView(source)
    ? source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength)
    : source;
  const gltf = bytes instanceof ArrayBuffer
    ? await loader.parseAsync(bytes, '')
    : await loader.loadAsync(String(source));
  const clips = new Map(gltf.animations.map(c => [c.name,c]));
  let rigCount = 0, canBlink = false;
  gltf.scene.traverse(o => {
    if (o.isSkinnedMesh) ++rigCount;
    if (o.morphTargetDictionary?.EyeBlinkLeft != null && o.morphTargetDictionary?.EyeBlinkRight != null) canBlink = true;
  });
  if (!rigCount || !canBlink || ['Idle','Check','Glance'].some(name => !clips.has(name))) {
    releaseTemplate(gltf.scene);
    throw new Error(id + ' has no usable skin, eyelids or required clips');
  }
  let live = 0, closed = false;
  return {
    id,
    get instanceCount() { return live; },
    /** Local Y up, nose along -Z. Origin on floor below the pelvis. phase in [0,1). */
    create({ phase = Math.random(), shadows = true } = {}) {
      if (closed) throw new Error('Already disposed');
      const root = new Group();
      root.name = 'Seat_' + id;
      const body = cloneRig(gltf.scene);
      root.add(body);
      const faces = [], bones = new Map();
      body.traverse(o => {
        if (o.isBone) bones.set(o.name.replaceAll(' ','_'),o);
        if (!o.isMesh) return;
        o.castShadow = o.receiveShadow = shadows;
        if (o.morphTargetDictionary) faces.push(o);
      });
      const head = bones.get('Bip01_Head');
      const mixer = new AnimationMixer(body);
      const cycle = mixer.clipAction(clips.get('Idle')).play();
      phase = ((phase % 1) + 1) % 1;
      cycle.time = phase * clips.get('Idle').duration;
      let active = null, remaining = 0, disposed = false, idleW = 1;
      let t = 0, next = 0.9 + phase*3.1, smile = 0, targetSmile = 0;
      const setShape = (key, weight) => {
        for (const face of faces) {
          const index = face.morphTargetDictionary[key];
          if (index != null) face.morphTargetInfluences[index] = weight;
        }
      };
      function update(dt) {
        if (disposed || !Number.isFinite(dt) || dt < 0) return;
        t += dt;
        if (active) {
          remaining -= dt;
          const elapsed = active.getClip().duration - remaining;
          const weight = Math.max(0, Math.min(1, elapsed / 0.11, remaining / 0.15));
          cycle.setEffectiveWeight((1 - weight) * idleW);
          active.setEffectiveWeight(weight * idleW);   // standing (idleW 0) also silences Check/Glance (no seated flash)
          if (remaining <= 0) {
            active.stop();
            cycle.setEffectiveWeight(idleW);
            active = null;
          }
        }
        mixer.update(dt);
        if (t > next + 0.18) next = t + 2.8 + (0.5+0.5*Math.sin(phase*43+t*9.1))*2.4;
        const u = (t-next)/0.18;
        const blink = u >= 0 && u <= 1 ? Math.sin(Math.PI * u)**2 : 0;
        const down = active?.getClip().name === 'Glance' ? Math.min(1,Math.max(0,Math.min(2.4-remaining,remaining)/0.65)) : 0;
        smile += (targetSmile-smile)*(1-Math.exp(-7*dt));
        for (const side of ['Left','Right']) {
          setShape('EyeBlink'+side, blink + (1-blink)*0.085*down);
          setShape('MouthSmile'+side, 0.045 + smile * (side==='Left' ? 0.53 : 0.37));
          setShape('CheekSquint'+side, smile * 0.28);
          setShape('EyeSquint'+side, smile * 0.16);
        }
      }
      update(0);
      ++live;
      return {
        modelId: id, root, head, bones, update,
        /** Call only from an explicit cosmetic input or an already public action. No queue. */
        play(name) {
          if (disposed || active || idleW <= 0 || (name !== 'Check' && name !== 'Glance')) return false;
          active = mixer.clipAction(clips.get(name)).reset().setLoop(LoopOnce,1);
          active.clampWhenFinished = true;
          remaining = active.getClip().duration;
          active.setEffectiveWeight(0).play();
          return true;
        },
        setSmile(value) { if (Number.isFinite(value)) targetSmile = Math.max(0,Math.min(1,value)); },
        /** base Idle clip weight: 0 freezes the seated Idle so an external additive pose (standing) owns the skeleton. */
        setIdleWeight(w) { idleW = Math.max(0, Math.min(1, Number(w) || 0)); if (!active) cycle.setEffectiveWeight(idleW); },
        eyePosition(out = new Vector3()) {
          const left = bones.get('Bip01_LEye'), right = bones.get('Bip01_REye');
          if (!left || !right) return head.getWorldPosition(out);
          return left.getWorldPosition(out).lerp(right.getWorldPosition(new Vector3()),0.5);
        },
        get action() { return active?.getClip().name ?? 'Idle'; },
        dispose() {
          if (disposed) return;
          disposed = true;
          root.removeFromParent();
          mixer.stopAllAction();
          mixer.uncacheRoot(body);
          releaseSkeletons(body);
          --live;
        }
      };
    },
    dispose() {
      if (closed) return;
      if (live) throw new Error('Dispose all instances of ' + id + ' first');
      closed = true;
      releaseTemplate(gltf.scene);
    }
  };
}
