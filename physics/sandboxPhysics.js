import * as THREE from 'three';
import { MASTER_SIZE } from '../js/mathEngine.js';

/**
 * Módulo Isolado: Física Sandbox (F = ma), Onda de Choque Radial e Rebobinar Tempo
 */
export class SandboxPhysics {
  constructor(scene) {
    this.scene = scene;
    this.active = false;
    this.rewinding = false;
    this.bodies = [];

    this.gravity = 24.0;
    this.restitution = 0.62;
    this.floorY = -MASTER_SIZE * 0.72;
    this.onRewindComplete = null;

    // V3: parâmetros ajustáveis pelo modo WebXR (piso real da sala, arena circular, grade do piso opcional)
    this.defaults = { gravity: this.gravity, floorY: this.floorY, arenaLimit: 22 };
    this.arenaLimit = 22;
    this.arenaRadius = 0; // > 0 => arena circular (raio em unidades locais); 0 => paredes quadradas
    this.showFloorGrid = true;
    this.onFloorImpact = null; // (x, y, z, speed) — usado pelo mundo VR para ondas de impacto no piso

    this.floorGroup = null;
    this._floorGrid = null;
    this._floorPlane = null;
    this._initFloorMesh();
  }

  /**
   * V3: move o piso físico (colisão + malha de debug) para uma nova altura local.
   * Em VR o piso da plataforma está em y = 0 do mundo; o diretor chama isto a cada frame com
   * floorY = (0 - palco.y) / palco.escala, mantendo os blocos quicando no chão real da sala.
   */
  setFloorY(y) {
    if (!Number.isFinite(y)) return;
    this.floorY = y;
    if (this._floorGrid) this._floorGrid.position.y = y;
    if (this._floorPlane) this._floorPlane.position.y = y - 0.02;
  }

  /** V3: restaura gravidade, piso e arena originais da V2 (ao sair do VR). */
  restoreDefaults() {
    this.gravity = this.defaults.gravity;
    this.arenaLimit = this.defaults.arenaLimit;
    this.arenaRadius = 0;
    this.showFloorGrid = true;
    this.setFloorY(this.defaults.floorY);
    this.onFloorImpact = null;
    if (this.floorGroup) this.floorGroup.visible = this.active || this.rewinding;
  }

  _initFloorMesh() {
    this.floorGroup = new THREE.Group();

    const grid = new THREE.GridHelper(36, 18, 0xf59e0b, 0x1e293b);
    grid.position.y = this.floorY;
    grid.material.transparent = true;
    grid.material.opacity = 0.45;

    const planeGeo = new THREE.PlaneGeometry(36, 36);
    const planeMat = new THREE.MeshBasicMaterial({
      color: 0x0f172a,
      transparent: true,
      opacity: 0.35,
      side: THREE.DoubleSide
    });
    const plane = new THREE.Mesh(planeGeo, planeMat);
    plane.rotation.x = -Math.PI / 2;
    plane.position.y = this.floorY - 0.02;

    this._floorGrid = grid;
    this._floorPlane = plane;
    this.floorGroup.add(grid);
    this.floorGroup.add(plane);
    this.floorGroup.visible = false;
    this.scene.add(this.floorGroup);
  }

  isRunning() {
    return this.active || this.rewinding;
  }

  enable(blocksData, radialBoost = 1, { velocityScale = 1 } = {}) {
    if (!blocksData || blocksData.length === 0) return false;

    this.bodies = blocksData.map((b) => {
      const hx = b.x * radialBoost;
      const hy = b.y * radialBoost;
      const hz = b.z * radialBoost;

      // Pequeno impulso inicial para a estrutura desmoronar de forma orgânica
      const dist = Math.hypot(hx, hz) || 0.1;
      return {
        x: hx,
        y: hy,
        z: hz,
        homeX: hx,
        homeY: hy,
        homeZ: hz,
        vx: ((hx / dist) * (0.6 + Math.random() * 1.4) + (Math.random() - 0.5) * 0.8) * velocityScale,
        vy: Math.random() * 1.8 * velocityScale,
        vz: ((hz / dist) * (0.6 + Math.random() * 1.4) + (Math.random() - 0.5) * 0.8) * velocityScale,
        rx: 0,
        ry: 0,
        rz: 0,
        avx: (Math.random() - 0.5) * 2.5,
        avy: (Math.random() - 0.5) * 2.5,
        avz: (Math.random() - 0.5) * 2.5,
        sx: b.sx,
        sy: b.sy,
        sz: b.sz
      };
    });

    this.active = true;
    this.rewinding = false;
    this.floorGroup.visible = this.showFloorGrid;
    return true;
  }

  startRewind() {
    if (!this.active) return false;
    this.rewinding = true;
    return true;
  }

  reset() {
    this.active = false;
    this.rewinding = false;
    this.bodies = [];
    if (this.floorGroup) {
      this.floorGroup.visible = false;
    }
  }

  /**
   * Dispara uma onda de choque radial a partir do ponto clicado no espaço 3D
   */
  applyShockwave(origin, strength = 24, { upBias = 4.5, spin = 9, lift = 0.8 } = {}) {
    if (!this.active || this.rewinding || this.bodies.length === 0) return;

    const ox = origin ? origin.x : 0;
    const oy = origin ? origin.y : this.floorY;
    const oz = origin ? origin.z : 0;

    for (let i = 0; i < this.bodies.length; i++) {
      const b = this.bodies[i];
      const dx = b.x - ox;
      const dy = b.y - oy + lift; // leve viés para cima para arremessar os blocos
      const dz = b.z - oz;
      const dist = Math.hypot(dx, dy, dz) || 0.25;

      const falloff = strength / (1 + dist * 0.28);
      b.vx += (dx / dist) * falloff;
      b.vy += (dy / dist) * falloff + upBias;
      b.vz += (dz / dist) * falloff;

      b.avx += (Math.random() - 0.5) * spin;
      b.avy += (Math.random() - 0.5) * spin;
      b.avz += (Math.random() - 0.5) * spin;
    }
  }

  update(dt) {
    if (!this.isRunning() || this.bodies.length === 0) return false;

    // Modo Rebobinar Tempo: retorno suave até a posição original
    if (this.rewinding) {
      const blend = 1 - Math.exp(-6.5 * dt);
      let maxRemaining = 0;

      for (let i = 0; i < this.bodies.length; i++) {
        const b = this.bodies[i];
        b.x += (b.homeX - b.x) * blend;
        b.y += (b.homeY - b.y) * blend;
        b.z += (b.homeZ - b.z) * blend;

        b.rx += (0 - b.rx) * blend;
        b.ry += (0 - b.ry) * blend;
        b.rz += (0 - b.rz) * blend;

        const dist = Math.hypot(b.homeX - b.x, b.homeY - b.y, b.homeZ - b.z);
        if (dist > maxRemaining) maxRemaining = dist;
      }

      if (maxRemaining < 0.015) {
        this.reset();
        if (this.onRewindComplete) this.onRewindComplete();
      }
      return true;
    }

    // Simulação F = ma com colisão no chão e paredes da arena
    const arenaLimit = this.arenaLimit;
    const arenaRadius = this.arenaRadius;
    let strongestImpact = 0;
    let impX = 0, impZ = 0;
    for (let i = 0; i < this.bodies.length; i++) {
      const b = this.bodies[i];

      b.vy -= this.gravity * dt;

      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.z += b.vz * dt;

      b.rx += b.avx * dt;
      b.ry += b.avy * dt;
      b.rz += b.avz * dt;

      // Colisão com o chão
      const minY = this.floorY + b.sy * 0.5;
      if (b.y < minY) {
        b.y = minY;
        if (this.onFloorImpact && -b.vy > strongestImpact) {
          strongestImpact = -b.vy;
          impX = b.x;
          impZ = b.z;
        }
        if (Math.abs(b.vy) > 0.4) {
          b.vy = -b.vy * this.restitution;
        } else {
          b.vy = 0;
        }

        // Atrito no piso
        b.vx *= 0.91;
        b.vz *= 0.91;
        b.avx *= 0.84;
        b.avy *= 0.84;
        b.avz *= 0.84;
      }

      // Paredes invisíveis para manter os blocos dentro da câmera
      if (arenaRadius > 0) {
        // V3: arena circular que acompanha a plataforma octogonal/circular do mundo VR
        const rr = Math.hypot(b.x, b.z);
        if (rr > arenaRadius) {
          const nx = b.x / rr, nz = b.z / rr;
          b.x = nx * arenaRadius;
          b.z = nz * arenaRadius;
          const vn = b.vx * nx + b.vz * nz;
          if (vn > 0) {
            b.vx -= 1.6 * vn * nx;
            b.vz -= 1.6 * vn * nz;
          }
        }
      } else {
        if (b.x > arenaLimit) { b.x = arenaLimit; b.vx *= -0.6; }
        if (b.x < -arenaLimit) { b.x = -arenaLimit; b.vx *= -0.6; }
        if (b.z > arenaLimit) { b.z = arenaLimit; b.vz *= -0.6; }
        if (b.z < -arenaLimit) { b.z = -arenaLimit; b.vz *= -0.6; }
      }
    }

    if (this.onFloorImpact && strongestImpact > 3.0) {
      this.onFloorImpact(impX, this.floorY, impZ, strongestImpact);
    }

    return true;
  }
}