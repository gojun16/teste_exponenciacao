import * as THREE from 'three';

/**
 * V3 — Santuário / Observatório Matemático em escala real de sala (reference space `local-floor`).
 *
 *  • Plataforma octogonal de obsidiana e vidro escuro com o topo em y = 0 (o piso real do usuário)
 *  • Malha de coordenadas luminosa (cartesiana + polar) com ondas de impacto e brilho reativo ao áudio
 *  • Pedestal holográfico e feixe sob o palco; pilares/monólitos, anéis de horizonte e fragmentos flutuantes
 *  • Domo celeste com nebulosa procedural (textura gerada em CPU) + estrelas, reativo a player.getAudioEnergy()
 *  • Iluminação espacial (hemisférica + luz de palco)
 *  • Sincronia do piso físico: physics.floorY ⇄ y = 0 do mundo (ver syncPhysicsFloor)
 */

const PLATFORM_RADIUS = 3.4;

function hash3(x, y, z) {
  const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return s - Math.floor(s);
}
function smooth(t) { return t * t * (3 - 2 * t); }
function noise3(x, y, z) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = smooth(x - xi), yf = smooth(y - yi), zf = smooth(z - zi);
  const l = (a, b, t) => a + (b - a) * t;
  const c = (dx, dy, dz) => hash3(xi + dx, yi + dy, zi + dz);
  return l(
    l(l(c(0, 0, 0), c(1, 0, 0), xf), l(c(0, 1, 0), c(1, 1, 0), xf), yf),
    l(l(c(0, 0, 1), c(1, 0, 1), xf), l(c(0, 1, 1), c(1, 1, 1), xf), yf),
    zf
  );
}
function fbm3(x, y, z) {
  let a = 0.5, f = 1, sum = 0;
  for (let o = 0; o < 4; o++) { sum += a * noise3(x * f, y * f, z * f); f *= 2.03; a *= 0.5; }
  return sum;
}

/** Nebulosa equirretangular sem emendas (amostrada em 3D sobre a esfera). */
function createNebulaTexture(w = 256, h = 128) {
  const data = new Uint8Array(w * h * 4);
  for (let j = 0; j < h; j++) {
    const lat = (j / (h - 1) - 0.5) * Math.PI;
    for (let i = 0; i < w; i++) {
      const lon = (i / w) * Math.PI * 2;
      const x = Math.cos(lat) * Math.cos(lon), y = Math.sin(lat), z = Math.cos(lat) * Math.sin(lon);
      const n1 = fbm3(x * 2.1 + 3.1, y * 2.1 + 1.7, z * 2.1 + 9.2);
      const n2 = fbm3(x * 3.6 + 11.0, y * 3.6 + 5.0, z * 3.6 + 2.0);
      const dens = Math.max(0, n1 - 0.38) * 2.1;
      const band = Math.exp(-Math.pow(y * 2.4 + (n2 - 0.5) * 0.9, 2));
      const k = dens * (0.35 + band * 0.9);
      // paleta: índigo profundo → ciano → magenta
      const r = (0.10 + 0.55 * n2) * k * 0.9;
      const g = (0.16 + 0.35 * n1) * k * 0.8;
      const b = (0.34 + 0.45 * (1 - n2)) * k;
      const o = (j * w + i) * 4;
      data[o] = Math.min(255, r * 255);
      data[o + 1] = Math.min(255, g * 255);
      data[o + 2] = Math.min(255, b * 255);
      data[o + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

export class VRWorldEnvironment {
  constructor() {
    this.group = new THREE.Group();
    this.group.name = 'V3-WorldEnvironment';
    this.platformRadius = PLATFORM_RADIUS;
    this.floorWorldY = 0;
    this.time = 0;
    this.bass = 0;
    this.mid = 0;
    this.flashLevel = 0;
    this.skyVisible = true;
    this.accent = new THREE.Color(0x38bdf8);
    this._accentTarget = new THREE.Color(0x38bdf8);
    this._accent2 = new THREE.Color(0xc084fc);
    this._pulses = [];
    this._pulseSlot = 0;
    this._lastImpactPulse = 0;
    this._tmp = new THREE.Object3D();

    this._buildLights();
    this._buildPlatform();
    this._buildGrid();
    this._buildPedestal();
    this._buildPillars();
    this._buildHorizonRings();
    this._buildShards();
    this._buildSky();
  }

  // ----------------------------------------------------------------- construção
  _buildLights() {
    this.hemi = new THREE.HemisphereLight(0x8fb4ff, 0x120a24, 0.45);
    this.group.add(this.hemi);
    this.stageGlow = new THREE.PointLight(0x7dd3fc, 0.4, 5, 2);
    this.stageGlow.position.set(0, 1.25, -1.15);
    this.group.add(this.stageGlow);
  }

  _buildPlatform() {
    const mat = new THREE.MeshStandardMaterial({
      color: 0x04060c, roughness: 0.16, metalness: 0.65, transparent: true, opacity: 0.9
    });
    const slab = new THREE.Mesh(new THREE.CylinderGeometry(PLATFORM_RADIUS, PLATFORM_RADIUS, 0.14, 8, 1), mat);
    slab.position.y = -0.07; // topo exatamente em y = 0
    this.group.add(slab);

    // camada inferior de vidro escuro (borda translúcida)
    const glass = new THREE.Mesh(
      new THREE.CylinderGeometry(PLATFORM_RADIUS + 0.12, PLATFORM_RADIUS + 0.2, 0.22, 8, 1, true),
      new THREE.MeshStandardMaterial({ color: 0x0b1b33, roughness: 0.05, metalness: 0.3, transparent: true, opacity: 0.35, side: THREE.DoubleSide })
    );
    glass.position.y = -0.19;
    this.group.add(glass);

    // aro luminoso da borda
    this.edgeMat = new THREE.MeshBasicMaterial({ color: this.accent, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    const edge = new THREE.Mesh(new THREE.RingGeometry(PLATFORM_RADIUS - 0.07, PLATFORM_RADIUS, 8, 1), this.edgeMat);
    edge.rotation.x = -Math.PI / 2;
    edge.position.y = 0.004;
    this.group.add(edge);

    // 8 pilaretes baixos nos vértices
    this.postMat = new THREE.MeshBasicMaterial({ color: this.accent, blending: THREE.AdditiveBlending, transparent: true, opacity: 0.85 });
    const postGeo = new THREE.CylinderGeometry(0.018, 0.018, 0.5, 8);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2;
      const post = new THREE.Mesh(postGeo, this.postMat);
      post.position.set(Math.sin(a) * PLATFORM_RADIUS, 0.25, Math.cos(a) * PLATFORM_RADIUS);
      this.group.add(post);
    }
  }

  _buildGrid() {
    this.gridUniforms = {
      uTime: { value: 0 }, uBass: { value: 0 }, uMid: { value: 0 },
      uRadius: { value: PLATFORM_RADIUS },
      uColor: { value: this.accent.clone() }, uColor2: { value: this._accent2.clone() },
      uPulse: { value: [new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()] }
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.gridUniforms,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
      vertexShader: `
        varying vec2 vP;
        void main(){ vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }
      `,
      fragmentShader: `
        uniform float uTime, uBass, uMid, uRadius;
        uniform vec3 uColor, uColor2;
        uniform vec4 uPulse[4];
        varying vec2 vP;
        void main(){
          vec2 p = vP; float r = length(p);
          vec2 q = p / 0.25; vec2 gq = abs(fract(q - 0.5) - 0.5) / fwidth(q);
          float minor = 1.0 - min(min(gq.x, gq.y), 1.0);
          vec2 q2 = p; vec2 g2 = abs(fract(q2 - 0.5) - 0.5) / fwidth(q2);
          float major = 1.0 - min(min(g2.x, g2.y), 1.0);
          float rr = r / 0.85; float rg = abs(fract(rr - 0.5) - 0.5) / fwidth(rr);
          float rings = 1.0 - min(rg, 1.0);
          float edge = 1.0 - smoothstep(uRadius - 0.6, uRadius, r);
          float breathe = 0.5 + uBass * 1.6 + uMid * 0.4;
          float lum = (minor * 0.26 + major * 0.72 + rings * 0.5) * edge * breathe;
          float sweep = (1.0 - smoothstep(0.0, 0.07, abs(fract(r * 0.22 - uTime * 0.1) - 0.5) - 0.43)) * 0.10 * edge;
          vec3 col = mix(uColor, uColor2, clamp(r / uRadius, 0.0, 1.0)) * (lum + sweep);
          for (int i = 0; i < 4; i++) {
            vec4 pu = uPulse[i];
            if (pu.w > 0.0) {
              float age = uTime - pu.z;
              float d = distance(p, pu.xy);
              float w = exp(-pow((d - age * 3.2) * 4.5, 2.0)) * exp(-age * 1.25) * pu.w;
              col += vec3(1.0, 0.72, 0.35) * w * 1.7 * edge;
            }
          }
          gl_FragColor = vec4(col, 1.0);
        }
      `
    });
    const grid = new THREE.Mesh(new THREE.CircleGeometry(PLATFORM_RADIUS, 8), mat);
    grid.rotation.x = -Math.PI / 2;
    grid.position.y = 0.003;
    this.group.add(grid);
    this.gridMesh = grid;
  }

  _buildPedestal() {
    this.pedestal = new THREE.Group();
    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(0.3, 0.36, 0.08, 40),
      new THREE.MeshStandardMaterial({ color: 0x070b14, roughness: 0.2, metalness: 0.8 })
    );
    base.position.y = 0.04;
    this.pedestal.add(base);
    this.pedestalRimMat = new THREE.MeshBasicMaterial({ color: this.accent, blending: THREE.AdditiveBlending, transparent: true, opacity: 0.95 });
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.3, 0.007, 8, 64), this.pedestalRimMat);
    rim.rotation.x = Math.PI / 2;
    rim.position.y = 0.085;
    this.pedestal.add(rim);

    this.beamUniforms = { uColor: { value: this.accent.clone() }, uAmp: { value: 0.5 }, uTime: { value: 0 } };
    this.beam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.24, 0.30, 1, 32, 1, true),
      new THREE.ShaderMaterial({
        uniforms: this.beamUniforms, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
        vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
        fragmentShader: `
          uniform vec3 uColor; uniform float uAmp, uTime; varying vec2 vUv;
          void main(){
            float fall = pow(1.0 - vUv.y, 1.6);
            float scan = 0.65 + 0.35 * sin(vUv.y * 60.0 - uTime * 3.0);
            gl_FragColor = vec4(uColor * fall * scan * (0.16 + uAmp * 0.34), 1.0);
          }`
      })
    );
    this.beam.position.y = 0.08;
    this.pedestal.add(this.beam);
    this.pedestal.position.set(0, 0, -1.15);
    this.group.add(this.pedestal);
  }

  _buildPillars() {
    this.pillars = new THREE.Group();
    this.pillarEdgeMat = new THREE.LineBasicMaterial({ color: this.accent, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false });
    const mat = new THREE.MeshStandardMaterial({ color: 0x070b14, roughness: 0.25, metalness: 0.75, emissive: 0x0a1226, emissiveIntensity: 1 });
    const capGeo = new THREE.OctahedronGeometry(0.22, 0);
    this.capMat = new THREE.MeshBasicMaterial({ color: this.accent, blending: THREE.AdditiveBlending, transparent: true, opacity: 0.9 });
    this.caps = [];
    const count = 14;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + (i % 2) * 0.11;
      const rad = 8.5 + (i % 3) * 1.6 + hash3(i, 1, 2) * 1.2;
      const h = 3.2 + hash3(i, 5, 7) * 6.0;
      const w = 0.45 + hash3(i, 9, 3) * 0.45;
      const geo = new THREE.BoxGeometry(w, h, w * (0.7 + hash3(i, 2, 8) * 0.5));
      const p = new THREE.Mesh(geo, mat);
      p.position.set(Math.sin(a) * rad, h / 2 - 0.2, Math.cos(a) * rad);
      p.rotation.y = hash3(i, 4, 4) * Math.PI;
      p.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo), this.pillarEdgeMat));
      this.pillars.add(p);
      const cap = new THREE.Mesh(capGeo, this.capMat);
      cap.position.set(p.position.x, h + 0.9, p.position.z);
      cap.userData.baseY = cap.position.y;
      cap.userData.phase = i * 0.7;
      this.pillars.add(cap);
      this.caps.push(cap);
    }
    this.group.add(this.pillars);
  }

  _buildHorizonRings() {
    this.rings = [];
    this.ringMat = new THREE.MeshBasicMaterial({ color: this.accent, transparent: true, opacity: 0.28, blending: THREE.AdditiveBlending, depthWrite: false });
    [[14, 0.02, 0.0, 0], [19, 0.018, 0.5, 0.3], [25, 0.016, -0.4, -0.2]].forEach(([r, t, tiltX, tiltZ], i) => {
      const m = new THREE.Mesh(new THREE.TorusGeometry(r, t, 6, 160), this.ringMat);
      m.rotation.set(Math.PI / 2 + tiltX, 0, tiltZ);
      m.position.y = 2.2 + i * 1.4;
      this.group.add(m);
      this.rings.push(m);
    });
  }

  _buildShards() {
    const n = 36;
    this.shards = new THREE.InstancedMesh(
      new THREE.TetrahedronGeometry(0.28, 0),
      new THREE.MeshBasicMaterial({ color: 0x93c5fd, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false, wireframe: true }),
      n
    );
    this.shards.frustumCulled = false;
    this._shardSeed = [];
    for (let i = 0; i < n; i++) {
      this._shardSeed.push({
        a: hash3(i, 1, 1) * Math.PI * 2, r: 6 + hash3(i, 2, 2) * 18,
        y: 1.2 + hash3(i, 3, 3) * 9, s: 0.5 + hash3(i, 4, 4) * 1.6, sp: 0.1 + hash3(i, 5, 5) * 0.3
      });
    }
    this.group.add(this.shards);
  }

  _buildSky() {
    this.skyUniforms = {
      uTex: { value: createNebulaTexture() },
      uTime: { value: 0 }, uBass: { value: 0 }, uMid: { value: 0 }, uFlash: { value: 0 },
      uAccent: { value: this.accent.clone() }
    };
    this.dome = new THREE.Mesh(
      new THREE.SphereGeometry(90, 48, 32),
      new THREE.ShaderMaterial({
        uniforms: this.skyUniforms, side: THREE.BackSide, depthWrite: false,
        vertexShader: `varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
        fragmentShader: `
          uniform sampler2D uTex; uniform float uTime, uBass, uMid, uFlash; uniform vec3 uAccent; varying vec3 vDir;
          void main(){
            vec3 d = normalize(vDir);
            float u = fract(atan(d.z, d.x) / 6.2831853 + uTime * 0.0015);
            float v = asin(clamp(d.y, -1.0, 1.0)) / 3.14159265 + 0.5;
            vec3 neb = texture2D(uTex, vec2(u, v)).rgb;
            float horizon = exp(-abs(d.y) * 5.5);
            vec3 col = vec3(0.004, 0.006, 0.017) + neb * (0.5 + uBass * 1.5);
            col += uAccent * horizon * (0.10 + uBass * 0.42);
            float band = smoothstep(0.965, 1.0, sin(d.y * 38.0 - uTime * 0.55)) * uMid * 0.22;
            col += uAccent * band * (1.0 - abs(d.y));
            col += vec3(1.0, 0.78, 0.5) * uFlash * (0.25 + horizon * 0.75);
            gl_FragColor = vec4(col, 1.0);
          }`
      })
    );
    this.dome.renderOrder = -10;
    this.group.add(this.dome);

    // estrelas nítidas
    const n = 1400;
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const u = hash3(i, 1, 9) * 2 - 1, a = hash3(i, 2, 9) * Math.PI * 2, s = Math.sqrt(1 - u * u);
      pos[i * 3] = Math.cos(a) * s * 80; pos[i * 3 + 1] = u * 80; pos[i * 3 + 2] = Math.sin(a) * s * 80;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.stars = new THREE.Points(g, new THREE.PointsMaterial({
      color: 0xdbeafe, size: 1.6, sizeAttenuation: false, transparent: true, opacity: 0.85, depthWrite: false, blending: THREE.AdditiveBlending
    }));
    this.group.add(this.stars);
  }

  // ----------------------------------------------------------------- API
  attach(scene) { if (!this.group.parent) scene.add(this.group); this.group.visible = true; }
  detach() { if (this.group.parent) this.group.parent.remove(this.group); }

  /** Mostra/oculta céu e decoração distante (no Voxel Video o domo reativo do vídeo assume). */
  setSkyMode(visible) {
    this.skyVisible = visible;
    this.dome.visible = visible;
    this.stars.visible = visible;
    this.pillars.visible = visible;
    this.shards.visible = visible;
    this.rings.forEach((r) => { r.visible = visible; });
  }

  setAccent(hex) { this._accentTarget.set(hex); }

  /** Onda de choque luminosa no piso (coordenadas de MUNDO). */
  pulse(worldPoint, strength = 1) {
    const slot = this._pulseSlot++ % 4;
    this._pulses[slot] = { x: worldPoint.x, z: -worldPoint.z, t: this.time, k: strength };
    // mundo (x, z) → local do círculo rotacionado (x, y = -z)
    this.gridUniforms.uPulse.value[slot].set(worldPoint.x, -worldPoint.z, this.time, strength);
  }

  flash(level = 1) { this.flashLevel = Math.max(this.flashLevel, level); }

  /** Impacto de bloco no piso: pulsos limitados a ~8/s. */
  impact(worldPoint, speed) {
    if (this.time - this._lastImpactPulse < 0.12) return;
    this._lastImpactPulse = this.time;
    this.pulse(worldPoint, Math.min(1.2, 0.3 + speed * 0.04));
  }

  /**
   * SINCRONIA DE PISO: o piso físico dos blocos passa a ser o piso real da plataforma (y = 0).
   * Válido porque o palco só gira em torno do eixo vertical enquanto a física roda
   * (o WebXRDirector força isso), então local-Y == mundo-Y.
   *   floorY_local = (floorWorldY − palco.y) / palco.escala
   * Também ajusta gravidade (≈ 0,85 g reais em metros/s²) e o raio da arena à plataforma.
   */
  syncPhysicsFloor(physics, stage, stageScale) {
    if (!physics || stageScale <= 0) return;
    physics.setFloorY((this.floorWorldY - stage.position.y) / stageScale);
    physics.gravity = (9.81 * 0.85) / stageScale;
    const off = Math.hypot(stage.position.x, stage.position.z);
    physics.arenaRadius = Math.max(0.6, (PLATFORM_RADIUS - 0.18 - off) / stageScale);
  }

  /** Quanto a física deve escalar velocidades para se comportar bem em metros reais. */
  physicsVelocityScale(stageScale) { return 0.12 / Math.max(0.02, stageScale); }

  update(dt, time, audio, stageWorldPos, stageScale, audioPlaying = false) {
    this.time = time;
    const b = audio ? audio.bass || 0 : 0;
    const m = audio ? audio.mid || 0 : 0;
    const k = 1 - Math.exp(-12 * dt);
    this.bass += (b - this.bass) * k;
    this.mid += (m - this.mid) * k;
    this.flashLevel = Math.max(0, this.flashLevel - dt * 1.8);

    this.accent.lerp(this._accentTarget, 1 - Math.exp(-3 * dt));
    const A = this.accent;
    this.edgeMat.color.copy(A); this.postMat.color.copy(A); this.pedestalRimMat.color.copy(A);
    this.pillarEdgeMat.color.copy(A); this.capMat.color.copy(A); this.ringMat.color.copy(A);
    this.gridUniforms.uColor.value.copy(A);
    this.beamUniforms.uColor.value.copy(A);
    this.skyUniforms.uAccent.value.copy(A);
    this.stageGlow.color.copy(A);

    const idle = audioPlaying ? 0 : 0.08 + 0.05 * Math.sin(time * 0.8); // respiração sem música
    this.gridUniforms.uTime.value = time;
    this.gridUniforms.uBass.value = this.bass + idle;
    this.gridUniforms.uMid.value = this.mid;
    this.skyUniforms.uTime.value = time;
    this.skyUniforms.uBass.value = this.bass + idle * 0.5;
    this.skyUniforms.uMid.value = this.mid;
    this.skyUniforms.uFlash.value = this.flashLevel;
    this.beamUniforms.uTime.value = time;
    this.beamUniforms.uAmp.value = 0.4 + this.bass * 1.2;
    this.capMat.opacity = 0.55 + this.bass * 0.8;

    // luz de palco acompanha o palco; intensidade escala com a distância (decay 2)
    if (stageWorldPos) {
      this.stageGlow.position.copy(stageWorldPos);
      this.stageGlow.intensity = 0.35 + this.bass * 0.9 + this.flashLevel * 1.2;
      // pedestal e feixe seguem o palco no plano XZ e esticam até a base do cubo
      this.pedestal.position.x += (stageWorldPos.x - this.pedestal.position.x) * (1 - Math.exp(-8 * dt));
      this.pedestal.position.z += (stageWorldPos.z - this.pedestal.position.z) * (1 - Math.exp(-8 * dt));
      const bottom = Math.max(0.25, stageWorldPos.y - 0.5 * 10 * (stageScale || 0.1) - 0.1);
      this.beam.scale.y = bottom;
      this.beam.position.y = 0.08 + bottom / 2;
    }

    if (this.pillars.visible) {
      for (const c of this.caps) {
        c.rotation.y += dt * 0.6;
        c.position.y = c.userData.baseY + Math.sin(time * 0.7 + c.userData.phase) * 0.18;
      }
      this.rings.forEach((r, i) => { r.rotation.z += dt * 0.02 * (i % 2 ? -1 : 1); });
      for (let i = 0; i < this._shardSeed.length; i++) {
        const s = this._shardSeed[i];
        const a = s.a + time * s.sp * 0.1;
        this._tmp.position.set(Math.sin(a) * s.r, s.y + Math.sin(time * 0.4 + i) * 0.3, Math.cos(a) * s.r);
        this._tmp.rotation.set(time * s.sp, time * s.sp * 0.7 + i, 0);
        this._tmp.scale.setScalar(s.s * (1 + this.bass * 0.4));
        this._tmp.updateMatrix();
        this.shards.setMatrixAt(i, this._tmp.matrix);
      }
      this.shards.instanceMatrix.needsUpdate = true;
    }
  }

  dispose() {
    this.group.traverse((o) => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) { (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose()); }
    });
    this.skyUniforms.uTex.value.dispose();
  }
}
