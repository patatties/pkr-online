// PKR world — 3D cards: 52 canvas-drawn faces (2-colour / 4-colour), PKR card back,
// thin box meshes. World drives all deal/flip/muck tweens using these helpers.
import * as THREE from '../../vendor/three/three.module.js';
import { cardFaceTexture, cardBackTexture } from './textures.js';

export const CARD_W = 0.17;
export const CARD_H = 0.238;
export const CARD_T = 0.0036;

let _geo = null;
function cardGeo() {
  if (!_geo) _geo = new THREE.BoxGeometry(CARD_W, CARD_H, CARD_T);
  return _geo;
}

export class Cards3D {
  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'cards';
    this.fourColor = false;
    this.live = new Set();
    this._faceCache = new Map();
    this._backTex = null;
    this._backMat = null;
    this._edgeMat = new THREE.MeshStandardMaterial({ color: '#c2beb4', roughness: 0.7, metalness: 0 });
  }

  backMaterial() {
    if (!this._backMat) {
      this._backTex = cardBackTexture();
      this._backMat = new THREE.MeshStandardMaterial({ map: this._backTex, roughness: 0.42, metalness: 0.05 });
    }
    return this._backMat;
  }

  faceMaterial(card) {
    const key = `${card}|${this.fourColor ? 1 : 0}`;
    let m = this._faceCache.get(key);
    if (!m) {
      const tex = cardFaceTexture(card, this.fourColor);
      m = new THREE.MeshStandardMaterial({
        map: tex, color: '#c6c2b8', roughness: 0.55, metalness: 0.0, transparent: false, alphaTest: 0.35,
      });
      m.userData.cardTex = tex;
      this._faceCache.set(key, m);
    }
    return m;
  }

  createCard(card) {
    const edge = this._edgeMat;
    const mesh = new THREE.Mesh(cardGeo(), [edge, edge, edge, edge, this.faceMaterial(card), this.backMaterial()]);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData = { card, isCard: true, faceUp: false, yaw: 0 };
    mesh.rotation.order = 'YXZ';
    this.live.add(mesh);
    return mesh;
  }

  /** Anonymous card: both faces show the PKR card back. Nothing about the real card exists on this mesh. */
  createBack() {
    const edge = this._edgeMat, back = this.backMaterial();
    const mesh = new THREE.Mesh(cardGeo(), [edge, edge, edge, edge, back, back]);
    mesh.castShadow = true; mesh.receiveShadow = true;
    mesh.userData = { card: null, unknown: true, isCard: true, faceUp: false, yaw: 0 };
    mesh.rotation.order = 'YXZ';
    this.live.add(mesh);
    return mesh;
  }

  /** Attach a real card face to an anonymous back-only card (only allowed when the game state authorises the reveal). */
  revealCard(mesh, card) {
    if (!mesh || card === null || card === undefined) return false;
    const m = mesh.material;
    if (!Array.isArray(m) || !mesh.userData || !mesh.userData.unknown) return !!(mesh.userData && mesh.userData.card === card);
    m[4] = this.faceMaterial(card);
    mesh.userData.card = card; mesh.userData.unknown = false;
    return true;
  }

  isUnknown(mesh) { return !!(mesh && mesh.userData && mesh.userData.unknown); }

  releaseCard(mesh) {
    if (!mesh) return;
    this.live.delete(mesh);
    if (mesh.parent) mesh.parent.remove(mesh);
  }

  // orientation: lying flat; faceUp => face texture points up and reads from +z (hero)
  setOrient(mesh, faceUp, yaw = 0, x = 0, y = 0, z = 0, tiltExtra = 0) {
    mesh.rotation.set(faceUp ? -Math.PI / 2 : Math.PI / 2, yaw, 0);
    mesh.rotation.x += tiltExtra;
    mesh.position.set(x, y, z);
    mesh.userData.faceUp = faceUp;
    mesh.userData.yaw = yaw;
  }

  // card resting on the table: y is the top of the felt
  restOn(mesh, x, z, feltY, faceUp, yaw = 0, stackIndex = 0) {
    this.setOrient(mesh, faceUp, yaw, x, feltY + CARD_T * 0.5 + 0.0025 + stackIndex * (CARD_T + 0.0006), z);
  }

  setFourColor(on) {
    const b = !!on;
    if (b === this.fourColor) return;
    this.fourColor = b;
    for (const mesh of this.live) {
      const card = mesh.userData.card;
      const old = mesh.material[4];
      mesh.material[4] = this.faceMaterial(card);
      if (old && old !== mesh.material[4] && old.userData.cardTex) {
        // dispose only if no other live card uses it
        let stillUsed = false;
        for (const m of this.live) if (m !== mesh && m.material[4] === old) { stillUsed = true; break; }
        if (!stillUsed) { old.userData.cardTex.dispose(); old.dispose(); }
      }
    }
    // drop stale entries from the cache
    for (const [key, m] of [...this._faceCache.entries()]) {
      let used = false;
      for (const mesh of this.live) if (mesh.material[4] === m) { used = true; break; }
      if (!used) {
        this._faceCache.delete(key);
        if (m.userData.cardTex) m.userData.cardTex.dispose();
        m.dispose();
      }
    }
  }

  dispose() {
    for (const m of this._faceCache.values()) {
      if (m.userData.cardTex) m.userData.cardTex.dispose();
      m.dispose();
    }
    this._faceCache.clear();
    this.live.clear();
    if (this._backTex) this._backTex.dispose();
    if (this._backMat) this._backMat.dispose();
    this._edgeMat.dispose();
  }
}
