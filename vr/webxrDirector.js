import * as THREE from 'three';
import { MASTER_SIZE } from '../js/mathEngine.js';
import { CURIOSITIES } from '../cinema/curiosities.js';
import { VRWorldEnvironment } from './vrWorldEnvironment.js';
import { HandTrackingEngine } from './handTrackingEngine.js';
import {
  UIAudio, InteractionSystem, DiegeticConsoles, PalmMenu, CinemaCard3D, Gyroscope3D, AxisHandle3D, Label3D
} from './diegeticControls3D.js';
import { TwoHandSolver, OneHandSolver, q4 } from './vrMath.js';

/**
 * V3 — Diretor WebXR (Meta Quest 2).
 *
 * Responsabilidades:
 *  • Sessão `immersive-vr` (local-floor, hand-tracking, bounded-floor), botão de entrada, fallback e restauração total
 *  • Palco central holográfico (Group "stage") que adota rootGroup, Cubo Mágico, vídeo, scanner, curva Z, etc.
 *  • Manipulação bimanual (mover/girar 360°/escalar), uma mão, explosão contínua, BOOM, Rewind, poke de notas
 *  • Giro tátil do Cubo Mágico n³ com a pinça (rubiksCube.applyWorldDragMove)
 *  • Cinema confortável (palco gira devagar, câmera nunca se move), cartão de curiosidades 3D
 *  • Teto de instâncias para a GPU móvel do Quest 2 e governador de qualidade
 */

const STAGE_TARGET = new THREE.Vector3(0, 1.25, -1.15);
const MODE_PRESETS = {
  power: { scale: 0.10, anchor: new THREE.Vector3(0, 0, 0) },
  rubiks: { scale: 0.075, anchor: new THREE.Vector3(0, 0, 0) },
  video: { scale: 0.15, anchor: new THREE.Vector3(0, 0, -4.5) },
  cinema: { scale: 0.095, anchor: new THREE.Vector3(0, 0, 0) }
};
const SCALE_MIN = 0.025;
const SCALE_MAX = 0.45;
export const VR_INSTANCE_CAP = 40000;      // dentro da faixa 35–45 mil recomendada para o Quest 2
const TWIST_MIN_DISTANCE = 0.025;          // 2,5 cm

const ACCENTS = [0x38bdf8, 0xc084fc, 0x34d399, 0xf59e0b, 0xf472b6, 0x8b5cf6, 0x22d3ee];

function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }

export class WebXRDirector {
  /**
   * @param {object} ctx
   * @param {import('../js/renderer3D.js').PowerRenderer3D} ctx.engine
   * @param {object} ctx.bridge        ponte com o app (main.js)
   * @param {object} ctx.modules       { physics, instrument, hyper4D, zCurve, rubiksCube, videoPlayer, cinema, player, spatialAudio }
   * @param {HTMLElement} ctx.button   botão "🥽 Entrar no Mundo VR (Quest 2)"
   * @param {HTMLElement} [ctx.statusEl]
   */
  constructor({ engine, bridge, modules, button, statusEl = null }) {
    this.engine = engine;
    this.renderer = engine.renderer;
    this.scene = engine.scene;
    this.camera = engine.camera;
    this.controls = engine.controls;
    this.bridge = bridge;
    this.m = modules;
    this.button = button;
    this.statusEl = statusEl;

    this.session = null;
    this.presenting = false;
    this.built = false;
    this.mode = 'power';
    this.time = 0;

    this.rig = new THREE.Group(); this.rig.name = 'V3-XRRig';
    this.vrWorld = new THREE.Group(); this.vrWorld.name = 'V3-VRWorld';
    this.stage = new THREE.Group(); this.stage.name = 'V3-Stage';
    this.stage.position.copy(STAGE_TARGET);
    this.stage.scale.setScalar(MODE_PRESETS.power.scale);

    this.userScale = {};
    this.adopted = [];
    this.saved = null;
    this.head = new THREE.Vector3(0, 1.6, 0);
    this.headFwd = new THREE.Vector3(0, 0, -1);
    this._hasFloor = true;

    this.stageSolver2 = new TwoHandSolver();
    this.stageSolver1 = new OneHandSolver();
    this.grab = { type: null, sides: [], explode0: 0, d0: 1 };
    this.twist = { left: null, right: null };
    this._prevGrabDown = { left: false, right: false };
    this._tween = null;
    this.cinemaYawRate = 0.07;
    this._toastT = 0;
    this._lastModeSeen = null;
    this._cinemaSceneRef = null;
    this._flashSlice = 0;
    this._gov = { acc: 0, n: 0, level: 0, cap: VR_INSTANCE_CAP };

    this._tmpV = new THREE.Vector3();
    this._tmpV2 = new THREE.Vector3();
    this._tmpV3 = new THREE.Vector3();
    this._tmpQ = new THREE.Quaternion();
    this._tmpQ2 = new THREE.Quaternion();
    this._tmpM = new THREE.Matrix4();

    this._bindSessionEvents();
    this._initButton();
  }

  // =============================================================================================
  // Botão de entrada + suporte
  // =============================================================================================
  async _initButton() {
    const btn = this.button;
    if (!btn) return;
    const setState = (ok, msg) => {
      btn.disabled = !ok;
      btn.dataset.vr = ok ? 'ready' : 'unavailable';
      if (msg) btn.title = msg;
      if (this.statusEl && msg) this.statusEl.textContent = msg;
    };
    if (!('xr' in navigator)) {
      setState(false, window.isSecureContext ? 'WebXR não suportado neste navegador. Abra no Meta Quest Browser.' : 'WebXR exige HTTPS (ou localhost).');
      btn.textContent = '🥽 VR indisponível';
      return;
    }
    const refresh = async () => {
      try {
        const ok = await navigator.xr.isSessionSupported('immersive-vr');
        setState(ok, ok ? 'Entrar no Santuário Matemático em realidade virtual' : 'Nenhum headset VR detectado. Abra esta página no Meta Quest Browser.');
        btn.textContent = ok ? '🥽 Entrar no Mundo VR (Quest 2)' : '🥽 VR indisponível neste dispositivo';
      } catch (e) {
        setState(false, `Falha ao consultar WebXR: ${e.message}`);
      }
    };
    await refresh();
    if (navigator.xr.addEventListener) navigator.xr.addEventListener('devicechange', refresh);
    btn.addEventListener('click', () => { if (this.presenting) this.exit(); else this.enter(); });
  }

  async enter() {
    if (this.presenting || !navigator.xr) return;
    try {
      this.button && (this.button.disabled = true);
      const session = await navigator.xr.requestSession('immersive-vr', {
        optionalFeatures: ['hand-tracking', 'local-floor', 'bounded-floor']
      });
      // O clique do usuário é o gesto que libera o áudio
      if (!this._uiAudio) this._uiAudio = new UIAudio();
      this._uiAudio.unlock();
      try { this.m.spatialAudio && this.m.spatialAudio._initContext && this.m.spatialAudio._initContext(); } catch (e) { /* opcional */ }

      const feats = session.enabledFeatures || [];
      this._hasFloor = feats.length ? feats.includes('local-floor') : true;
      this.renderer.xr.setReferenceSpaceType(this._hasFloor ? 'local-floor' : 'local');
      this.renderer.xr.setFramebufferScaleFactor(1.0);
      this.renderer.xr.setFoveation(0.5);
      this.session = session;
      await this.renderer.xr.setSession(session);
    } catch (err) {
      console.error('[V3] Falha ao iniciar sessão VR', err);
      if (this.statusEl) this.statusEl.textContent = `Não foi possível entrar no VR: ${err.message}`;
      if (this.button) { this.button.disabled = false; }
      this.session = null;
    }
  }

  exit() { if (this.session) this.session.end().catch(() => {}); }

  _bindSessionEvents() {
    this.renderer.xr.addEventListener('sessionstart', () => this._onSessionStart());
    this.renderer.xr.addEventListener('sessionend', () => this._onSessionEnd());
  }

  // =============================================================================================
  // Construção do mundo (uma vez)
  // =============================================================================================
  _build() {
    if (this.built) return;
    this.built = true;
    const { engine } = this;
    const m = this.m;

    this.env = new VRWorldEnvironment();
    this.vrWorld.add(this.env.group);

    this.hands = new HandTrackingEngine({ renderer: this.renderer, rig: this.rig, visualRoot: this.vrWorld });
    this.hands.onBoom = (info) => this.boom(Math.min(1.6, 0.7 + info.speed * 0.18), info.origin);
    this.hands.onRewindGesture = () => this.rewind();

    this.audio = this._uiAudio || (this._uiAudio = new UIAudio());
    this.system = new InteractionSystem({ hands: this.hands, audio: this.audio });
    this.system.haptic = (side, i, ms) => this.hands.haptic(side, i, ms);

    // ponte para os consoles (adapta a bridge do app + ações que dependem da escala do palco)
    const B = this.bridge;
    this.consoleApi = {
      ...B,
      physics: {
        toggle: () => { if (m.physics.isRunning()) this.rewind(); else this._enablePhysics(); },
        boom: () => this.boom(1.0),
        rewind: () => this.rewind()
      }
    };
    this.consoles = new DiegeticConsoles({ api: this.consoleApi, system: this.system, group: this.vrWorld });

    // Menu radial na palma esquerda
    const mk = (id, label, color, fn) => ({ id, label, color, onPress: fn });
    this.palm = new PalmMenu({
      system: this.system, group: this.vrWorld,
      items: [
        mk('power', 'bᵉ', 0x38bdf8, () => this.setMode('power')),
        mk('rubiks', 'Cubo', 0x34d399, () => this.setMode('rubiks')),
        mk('video', 'Vídeo', 0xf472b6, () => this.setMode('video')),
        mk('cinema', 'Cine', 0xc084fc, () => this.setMode('cinema')),
        mk('boom', 'BOOM', 0xef4444, () => this.boom(1.0)),
        mk('rewind', 'Rew', 0x8b5cf6, () => this.rewind()),
        mk('recenter', 'Centro', 0xf59e0b, () => this.recenter(true)),
        mk('exit', 'Sair', 0x64748b, () => this.exit())
      ]
    });

    // Giroscópios 4D ao redor do pedestal
    this.gyroXW = new Gyroscope3D({ radius: 0.50, color: 0x38bdf8, label: 'XW', onChange: (deg) => this.bridge.setXW(deg), id: 'gyro-xw' });
    this.gyroYW = new Gyroscope3D({ radius: 0.41, color: 0xc084fc, label: 'YW', onChange: (deg) => this.bridge.setYW(deg), id: 'gyro-yw' });
    this.gyroXW.group.position.set(0, 0.62, STAGE_TARGET.z);
    this.gyroYW.group.position.set(0, 0.46, STAGE_TARGET.z);
    this.vrWorld.add(this.gyroXW.group, this.gyroYW.group);
    this.system.registerAll([this.gyroXW, this.gyroYW]);

    // Alças filhas do palco: plano de corte e scanner laser
    this.sliceGhost = new THREE.Mesh(
      new THREE.PlaneGeometry(MASTER_SIZE * 1.3, MASTER_SIZE * 1.3),
      new THREE.MeshBasicMaterial({ color: 0x34d399, transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending })
    );
    this.sliceGhost.rotation.y = Math.PI / 2;
    this.sliceGhost.visible = false;
    this.sliceHandle = new AxisHandle3D({
      axis: 'x', color: 0x34d399, label: 'Corte', min: -MASTER_SIZE * 0.55, max: MASTER_SIZE * 0.6, id: 'slice-handle',
      getPosition: () => this._tmpV.set(engine.clipPlane.constant, -MASTER_SIZE * 0.62, 0),
      onDrag: (x) => this.bridge.setSlice((x + MASTER_SIZE * 0.55) / (MASTER_SIZE * 1.15))
    });
    this.scannerHandle = new AxisHandle3D({
      axis: 'y', color: 0x22d3ee, label: 'Scanner', min: -m.instrument.scanLimit, max: m.instrument.scanLimit, id: 'scanner-handle',
      getPosition: () => this._tmpV2.set(MASTER_SIZE * 0.68, m.instrument.scanY, 0),
      onDrag: (y) => m.instrument.setManualScanY(y),
      onRelease: () => m.instrument.releaseManualScan()
    });
    this.sliceRail = new THREE.Group();
    this.sliceRail.add(this.sliceGhost);
    this.sliceRail.add(this.sliceHandle.group);
    this.scannerRail = this.scannerHandle.group;
    this.system.registerAll([this.sliceHandle, this.scannerHandle]);

    this.card = new CinemaCard3D();
    this.card.group.position.set(0, 2.18, -1.6);
    this.vrWorld.add(this.card.group);

    this.toast = new Label3D({ w: 0.7, h: 0.09, px: 60, text: '', texW: 512, color: '#f8fafc' });
    this.toast.mesh.visible = false;
    this.vrWorld.add(this.toast.mesh);

    this.fistOrb = new THREE.Mesh(
      new THREE.SphereGeometry(1, 20, 14),
      new THREE.MeshBasicMaterial({ color: 0x8b5cf6, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false })
    );
    this.fistOrb.visible = false;
    this.vrWorld.add(this.fistOrb);

    // tema de acento do Cinema por categoria
    this.m.cinema.onSceneApplied = (cu) => this._onCinemaScene(cu);
  }

  // =============================================================================================
  // Início / fim da sessão
  // =============================================================================================
  _onSessionStart() {
    this.presenting = true;
    this._build();
    const { engine, camera } = this;
    const m = this.m;

    // --- 1) guarda estado desktop
    this.saved = {
      camPos: camera.position.clone(), camQuat: camera.quaternion.clone(), camUp: camera.up.clone(),
      camScale: camera.scale.clone(), fov: camera.fov, near: camera.near, far: camera.far, zoom: camera.zoom, aspect: camera.aspect,
      target: this.controls.target.clone(), controlsEnabled: this.controls.enabled,
      pixelRatio: this.renderer.getPixelRatio(), rootScale: engine.rootGroup.scale.clone()
    };

    // --- 2) rig + modo XR no engine
    engine.setXRMode(true);
    camera.near = 0.02; camera.far = 400; camera.updateProjectionMatrix();
    this.scene.add(this.rig);
    this.rig.add(camera);
    this.rig.position.set(0, this._hasFloor ? 0 : 1.6, 0);
    this.scene.add(this.vrWorld);
    this.env.attach(this.vrWorld);
    this.env.group.visible = true;
    this.vrWorld.visible = true;
    this.scene.add(this.stage);

    // --- 3) palco adota os objetos legados
    this._adoptAll();

    // --- 4) física: piso real, arena circular, sem grade duplicada
    m.physics.showFloorGrid = false;
    m.physics.onFloorImpact = (x, y, z, speed) => {
      const w = this.stage.localToWorld(this._tmpV3.set(x, y, z));
      this.env.impact(w, speed * this.stage.scale.x * 10);
      const now = performance.now();
      if (speed > 7 && now - (this._lastThud || 0) > 110) { this._lastThud = now; this.audio._blip(w, 130, 45, 0.13, 0.12, 'sine'); }
    };

    // --- 5) instrumento: mapeia blocos para o mundo para o áudio HRTF
    m.instrument.blockMapper = (b) => {
      const boost = 1 + engine.explodeFactor;
      const w = engine.rootGroup.localToWorld(new THREE.Vector3(b.x * boost, b.y * boost, b.z * boost));
      return { ...b, x: w.x, y: w.y, z: w.z };
    };

    // --- 6) cinema / vídeo
    m.cinema.vrMode = true;
    this._setupVideoForVR(true);

    // --- 7) teto de instâncias (35–45 mil) para GPU móvel
    this._gov = { acc: 0, n: 0, level: 0, cap: VR_INSTANCE_CAP };
    this.bridge.capBudget(this._gov.cap);
    this.consoles.refs.budget.max = VR_INSTANCE_CAP;

    // --- 8) DOM → mundo
    document.body.classList.add('xr-active');
    engine.preRenderHook = () => this._preRender();

    // --- 9) taxa de quadros
    try {
      const rates = this.session && this.session.supportedFrameRates;
      if (rates && this.session.updateTargetFrameRate) {
        const target = rates.includes(90) ? 90 : rates.includes(72) ? 72 : null;
        if (target) this.session.updateTargetFrameRate(target);
      }
    } catch (e) { /* opcional */ }

    this.mode = this.bridge.getMode();
    this._lastModeSeen = null;
    this._applyMode(this.mode, true);
    this.recenter(false);
    this._toastShow('Bem-vindo ao Santuário Matemático', 3);
    if (this.button) { this.button.disabled = false; this.button.textContent = '🥽 Sair do VR'; }
  }

  _onSessionEnd() {
    if (!this.presenting) return;
    this.presenting = false;
    const { engine, camera } = this;
    const m = this.m;

    this.system.releaseAll();
    m.instrument.releaseManualScan();
    this.twist.left = this.twist.right = null;
    this.grab = { type: null, sides: [], explode0: 0, d0: 1 };

    // física / instrumento / cinema / vídeo
    m.physics.restoreDefaults();
    m.instrument.blockMapper = null;
    m.cinema.vrMode = false;
    this._setupVideoForVR(false);

    // devolve objetos à cena original
    this._releaseAll();
    this.scene.remove(this.stage);
    this.scene.remove(this.vrWorld);
    this.vrWorld.visible = false;
    this.env.detach();

    // câmera / controles
    this.rig.remove(camera);
    this.scene.remove(this.rig);
    const s = this.saved;
    if (s) {
      camera.position.copy(s.camPos); camera.quaternion.copy(s.camQuat); camera.up.copy(s.camUp); camera.scale.copy(s.camScale);
      camera.fov = s.fov; camera.near = s.near; camera.far = s.far; camera.zoom = s.zoom; camera.aspect = s.aspect;
      camera.updateProjectionMatrix();
      this.controls.target.copy(s.target);
      this.controls.enabled = s.controlsEnabled;
      engine.rootGroup.scale.copy(s.rootScale);
      engine.rootGroup.position.set(0, 0, 0);
    }
    engine.preRenderHook = null;
    if (engine.gpuUniforms && engine.gpuUniforms.uCullScale) engine.gpuUniforms.uCullScale.value = 1.0;
    engine.setXRMode(false);
    engine.audioPulseEnabled = true;
    this.controls.update();
    engine.refreshTransforms();

    // orçamento de instâncias e DOM
    this.bridge.restoreBudget();
    document.body.classList.remove('xr-active');
    this.renderer.setPixelRatio(s ? s.pixelRatio : Math.min(window.devicePixelRatio || 1, 1.5));
    engine._onResize();
    window.dispatchEvent(new Event('resize'));

    this.session = null;
    if (this.button) { this.button.disabled = false; this.button.textContent = '🥽 Entrar no Mundo VR (Quest 2)'; }
  }

  // =============================================================================================
  // Palco: adoção/liberação de objetos
  // =============================================================================================
  _adoptAll() {
    const { engine } = this;
    const m = this.m;
    const list = [
      engine.rootGroup, engine.masterWireframe, engine.axesHelper,
      m.hyper4D && (m.hyper4D.tesseractWireframe || m.hyper4D.cageGroup || m.hyper4D.group),
      m.instrument.scannerGroup, m.physics.floorGroup, m.zCurve && m.zCurve.group,
      m.rubiksCube.cubeGroup, m.videoPlayer.stageGroup
    ].filter(Boolean);
    this.adopted = [];
    for (const obj of list) {
      if (!obj.parent) continue;
      this.adopted.push({ obj, parent: obj.parent });
      this.stage.add(obj);
    }
    // luz do núcleo acompanha o palco (intensidade compensada por escala em _preRender)
    const core = engine.lights && engine.lights.coreLight;
    if (core) {
      this.adopted.push({ obj: core, parent: core.parent });
      this.stage.add(core);
      this._coreBase = { intensity: core.intensity, distance: core.distance };
    }
    this.stage.add(this.sliceRail);
    this.sliceRail.visible = true;
    this.stage.add(this.scannerRail);
  }

  _releaseAll() {
    for (const { obj, parent } of this.adopted) { if (parent) parent.add(obj); }
    this.adopted = [];
    this.stage.remove(this.sliceRail);
    this.stage.remove(this.scannerRail);
    const core = this.engine.lights && this.engine.lights.coreLight;
    if (core && this._coreBase) { core.intensity = this._coreBase.intensity; core.distance = this._coreBase.distance; }
  }

  /** Video: o domo reativo vira céu fixo no mundo (não gira com o palco); grade de piso do vídeo some. */
  _setupVideoForVR(on) {
    const v = this.m.videoPlayer;
    if (!v) return;
    if (on) {
      if (v.reactiveDome) {
        this._videoDomeParent = v.reactiveDome.parent;
        this.vrWorld.add(v.reactiveDome);
      }
      this._videoGridWasVisible = v.stageGrid ? v.stageGrid.visible : null;
      this._videoStageModeBackup = v.stageMode;
    } else {
      if (v.reactiveDome && this._videoDomeParent) {
        this._videoDomeParent.add(v.reactiveDome);
        v.reactiveDome.scale.set(1, 1, 1);
        v.reactiveDome.position.set(0, 0, 0);
      }
      if (v.stageGrid && this._videoGridWasVisible !== null) v.stageGrid.visible = this._videoGridWasVisible;
      if (this._videoStageModeBackup) v.setStageMode(this._videoStageModeBackup);
      this.bridge.capVideoVoxels(null);
    }
  }

  // =============================================================================================
  // Modos
  // =============================================================================================
  setMode(mode) {
    if (mode === this.bridge.getMode()) return;
    this.bridge.setMode(mode);
    this._applyMode(this.bridge.getMode());
  }

  _applyMode(mode, force = false) {
    if (!force && mode === this._lastModeSeen) return;
    this._lastModeSeen = mode;
    this.mode = mode;
    this.consoles.setMode(mode);
    const preset = MODE_PRESETS[mode] || MODE_PRESETS.power;
    const m = this.m;

    // visibilidade dos acessórios por modo
    const isPower = mode === 'power';
    this.gyroXW.group.visible = isPower;
    this.gyroYW.group.visible = isPower;
    this.sliceRail.visible = isPower;
    this.card.group.visible = mode === 'cinema';
    this.env.setSkyMode(mode !== 'video');

    if (mode === 'video') {
      const v = m.videoPlayer;
      v.setStageMode('curved'); // palco confortável por padrão em VR
      this.bridge.capVideoVoxels(VR_INSTANCE_CAP);
      if (v.stageGrid) v.stageGrid.visible = false;
    }
    if (mode === 'cinema') this._onCinemaScene(this.m.cinema.history.length ? CURIOSITIES[this.m.cinema.history[this.m.cinema.historyCursor]] : null);
    else this.env.setAccent(0x38bdf8);

    // física só faz sentido no cubo de exponenciação / cinema
    if (!isPower && mode !== 'cinema' && m.physics.isRunning()) this.bridge.physics.reset();

    this.recenter(true, this.userScale[mode] || preset.scale);
    this.consoles.sync(1);
    this.palm.setLabel({ power: 'bᵉ', rubiks: 'Cubo n³', video: 'Voxel Vídeo', cinema: 'Cinema' }[mode] || '');
    this._toastShow({ power: 'Cubo de Exponenciação', rubiks: 'Cubo Mágico n³', video: 'Voxel Video 3D', cinema: 'Modo Cinema' }[mode] || '', 2);
  }

  // =============================================================================================
  // Pose do palco
  // =============================================================================================
  _anchorLocal() { return (MODE_PRESETS[this.mode] || MODE_PRESETS.power).anchor; }

  /** Reposiciona o palco para o ponto de honra à frente do usuário, de frente para ele. */
  recenter(animate = true, scale = null) {
    const preset = MODE_PRESETS[this.mode] || MODE_PRESETS.power;
    const S = scale || this.userScale[this.mode] || preset.scale;
    const q = new THREE.Quaternion(); // palco "de frente"
    const anchorWorld = STAGE_TARGET.clone();
    if (this.m.physics.isRunning()) anchorWorld.y = Math.max(anchorWorld.y, 0.9);
    const pos = anchorWorld.clone().sub(this._anchorLocal().clone().multiplyScalar(S).applyQuaternion(q));
    if (animate) this._tween = { pos, quat: q, scale: S, t: 0 };
    else {
      this.stage.position.copy(pos); this.stage.quaternion.copy(q); this.stage.scale.setScalar(S); this._tween = null;
    }
    if (animate && this.audio) this.audio.whoosh(this.stage.position);
  }

  _stepTween(dt) {
    const tw = this._tween;
    if (!tw) return;
    tw.t += dt;
    const k = 1 - Math.exp(-9 * dt);
    this.stage.position.lerp(tw.pos, k);
    this.stage.quaternion.slerp(tw.quat, k);
    const s = this.stage.scale.x + (tw.scale - this.stage.scale.x) * k;
    this.stage.scale.setScalar(s);
    if (tw.t > 1.2 || (this.stage.position.distanceTo(tw.pos) < 0.002 && Math.abs(s - tw.scale) < 0.0005)) {
      this.stage.position.copy(tw.pos); this.stage.quaternion.copy(tw.quat); this.stage.scale.setScalar(tw.scale);
      this._tween = null;
    }
  }

  _poseObj() {
    const p = this.stage.position, q = this.stage.quaternion;
    return { pos: { x: p.x, y: p.y, z: p.z }, quat: { x: q.x, y: q.y, z: q.z, w: q.w }, scale: this.stage.scale.x };
  }

  _applySolved(sol, dt, snap = false) {
    const k = snap ? 1 : 1 - Math.exp(-34 * dt);
    this.stage.position.lerp(this._tmpV.set(sol.pos.x, sol.pos.y, sol.pos.z), k);
    this.stage.quaternion.slerp(this._tmpQ.set(sol.quat.x, sol.quat.y, sol.quat.z, sol.quat.w), k);
    const s = this.stage.scale.x + (sol.scale - this.stage.scale.x) * k;
    this.stage.scale.setScalar(THREE.MathUtils.clamp(s, SCALE_MIN, SCALE_MAX));
    this.userScale[this.mode] = this.stage.scale.x;
  }

  _uprightStage() {
    const q = q4.yawOnly({ x: this.stage.quaternion.x, y: this.stage.quaternion.y, z: this.stage.quaternion.z, w: this.stage.quaternion.w });
    this.stage.quaternion.set(q.x, q.y, q.z, q.w);
  }

  /** Centro do palco (âncora) em coordenadas de mundo */
  _stageCenterWorld(out = new THREE.Vector3()) {
    out.copy(this._anchorLocal()).multiplyScalar(this.stage.scale.x).applyQuaternion(this.stage.quaternion).add(this.stage.position);
    return out;
  }
  _stageReach() { return MASTER_SIZE * 0.5 * Math.sqrt(3) * this.stage.scale.x; }

  // =============================================================================================
  // Ações compartilhadas (gestos, menu, consoles)
  // =============================================================================================
  _enablePhysics() {
    this._uprightStage();
    this.bridge.physics.enable({ velocityScale: this.env.physicsVelocityScale(this.stage.scale.x) });
    this.env.syncPhysicsFloor(this.m.physics, this.stage, this.stage.scale.x);
  }

  /** Detonação física: enable() + applyShockwave() no núcleo do cubo. */
  boom(power = 1, originWorld = null) {
    if (!this.presenting) return;
    const mode = this.mode;
    const S = this.stage.scale.x;
    this.env.flash(1.0);
    const center = this._stageCenterWorld();
    this.env.pulse(new THREE.Vector3(center.x, 0, center.z), 1.5);
    this.audio.whoosh(center);
    if (mode !== 'power' && mode !== 'cinema') { this._toastShow('BOOM só afeta o Cubo de Exponenciação', 1.6); return; }
    if (this.m.physics.rewinding) return;
    if (!this.m.physics.isRunning()) this._enablePhysics();
    this.env.syncPhysicsFloor(this.m.physics, this.stage, S);
    // núcleo do cubo = origem do espaço local do rootGroup; velocidades calibradas em m/s reais (÷ escala)
    const strength = (4.2 * power) / S;
    this.m.physics.applyShockwave(new THREE.Vector3(0, 0, 0), strength, { upBias: 0.9 / S, spin: 9, lift: 0.8 });
    if (this.m.player && this.m.player.triggerDimensionChime) { try { this.m.player.triggerDimensionChime(5); } catch (e) { /* opcional */ } }
    this.hands.haptic('left', 0.9, 90); this.hands.haptic('right', 0.9, 90);
    this._toastShow('BOOM!', 1.1);
  }

  rewind() {
    if (!this.presenting) return;
    if (!this.m.physics.isRunning()) { this._toastShow('Nada para rebobinar', 1.0); return; }
    this.bridge.physics.rewind();
    this.env.pulse(new THREE.Vector3(this._stageCenterWorld().x, 0, this._stageCenterWorld().z), 1.0);
    this.audio.whoosh(this._stageCenterWorld());
    this._toastShow('Rebobinando o tempo…', 1.4);
  }

  _toastShow(text, secs = 1.8) {
    if (!this.toast || !text) return;
    this.toast.setText(text);
    this.toast.mesh.visible = true;
    this._toastT = secs;
  }

  _onCinemaScene(cu) {
    if (!this.card) return;
    const idx = this.m.cinema.history[this.m.cinema.historyCursor];
    this.card.setCuriosity(cu, idx !== undefined ? `${idx + 1} / ${CURIOSITIES.length}` : '');
    if (cu) {
      const hue = ACCENTS[hashStr(cu.category || cu.title || '') % ACCENTS.length];
      this.env.setAccent(hue);
      this.env.flash(0.5);
    }
  }

  // =============================================================================================
  // Quadro
  // =============================================================================================
  _readHead() {
    const xrCam = this.renderer.xr.getCamera();
    if (xrCam && xrCam.position && (xrCam.position.lengthSq() > 1e-6)) {
      this.head.copy(xrCam.position).applyMatrix4(this.rig.matrixWorld);
      this.headFwd.set(0, 0, -1).applyQuaternion(xrCam.quaternion).transformDirection(this.rig.matrixWorld).normalize();
    } else {
      this.camera.getWorldPosition(this.head);
      this.camera.getWorldDirection(this.headFwd);
    }
  }

  /** Chamado todo quadro pelo loop principal ANTES de engine.render(). */
  update(dt, time, audioEnergy = { bass: 0, mid: 0 }) {
    if (!this.presenting) return;
    this.time = time;
    dt = Math.min(dt, 0.1);
    const m = this.m;
    this._readHead();
    this.rig.updateMatrixWorld(true);

    // modo mudou por fora (ex.: desktop ou Cinema interno)?
    const appMode = this.bridge.getMode();
    if (appMode !== this._lastModeSeen) this._applyMode(appMode);

    // entradas
    this.hands.update(dt, time, this.head);
    this.audio.updateListener(this.head, this.headFwd, this._tmpV3.set(0, 1, 0));

    // controles de console/palma/giroscópios/alças
    this._updateAccessories(dt);
    const L = this.hands.hands.left;
    this.palm.update(L, this.head, dt, L.isController && L.buttonAEdge);
    this.system.update(dt);
    this.consoles.sync(dt);

    // botões dos controles Touch
    const R = this.hands.hands.right;
    if (R.isController && R.buttonBEdge) this.rewind();
    if (L.isController && L.buttonBEdge) this.recenter(true);

    // manipulação direta (palco, giro do cubo, explosão, poke)
    this._updateManipulation(dt);
    this._stepTween(dt);

    // câmera cinematográfica confortável
    if (this.mode === 'cinema' && m.cinema.active && !m.cinema.paused && !this.grab.type) this._cinemaDrift(dt);
    if (this.mode === 'cinema') {
      this.card.group.lookAt(this.head.x, this.card.group.position.y, this.head.z); // +Z do plano encara o usuário
      this.card.setProgress(m.cinema.sceneElapsed / Math.max(1, m.cinema.sceneDuration));
    }

    // piso físico ⇄ piso real
    const S = this.stage.scale.x;
    if (this.mode === 'power' || this.mode === 'cinema') {
      this.env.syncPhysicsFloor(m.physics, this.stage, S);
      if (m.physics.isRunning()) this._uprightStage();
    }

    // mundo reativo
    const center = this._stageCenterWorld(this._tmpV2);
    this.env.update(dt, time, audioEnergy, center, S, m.player && m.player.isPlaying !== undefined ? m.player.isPlaying : audioEnergy.bass > 0.01);
    this._updateVideoDome(S);

    // Toast / punho
    this._updateToast(dt);
    this._updateFistOrb();

    // Rubik: realce da fatia girada
    this._updateSliceFlash(dt);

    this._governor(dt);
  }

  _updateAccessories(dt) {
    const m = this.m;
    // pedestal e giroscópios seguem o palco em XZ
    const c = this._stageCenterWorld(this._tmpV);
    const gx = this.gyroXW.group, gy = this.gyroYW.group;
    const k = 1 - Math.exp(-10 * dt);
    gx.position.x += (c.x - gx.position.x) * k; gx.position.z += (c.z - gx.position.z) * k;
    gy.position.x += (c.x - gy.position.x) * k; gy.position.z += (c.z - gy.position.z) * k;
    this.gyroXW.setAngle(m.hyper4D.angleXW);
    this.gyroYW.setAngle(m.hyper4D.angleYW);

    // alças
    this.scannerRail.visible = this.mode === 'power' && m.instrument.scannerActive;
    const sliceActive = this.mode === 'power';
    this.sliceHandle.group.visible = sliceActive;
    this.sliceGhost.visible = sliceActive && (this.engine.clipPlane.constant < MASTER_SIZE * 0.55 || this.sliceHandle.dragging);
    this.sliceGhost.position.x = this.engine.clipPlane.constant;
  }

  _updateVideoDome(S) {
    const v = this.m.videoPlayer;
    if (!v || !v.reactiveDome) return;
    const active = this.mode === 'video' && v.active;
    v.reactiveDome.visible = active;
    if (active) {
      // céu panorâmico fixo no mundo (não gira nem treme junto com o palco: conforto)
      v.reactiveDome.position.copy(STAGE_TARGET);
      v.reactiveDome.scale.setScalar(0.13);
    }
  }

  _updateToast(dt) {
    if (this._toastT > 0) {
      this._toastT -= dt;
      const t = this.toast.mesh;
      t.position.set(this.head.x + this.headFwd.x * 1.1, this.head.y - 0.38, this.head.z + this.headFwd.z * 1.1);
      t.lookAt(this.head);
      t.material.opacity = Math.min(1, this._toastT * 2.5);
      if (this._toastT <= 0) t.visible = false;
    }
  }

  _updateFistOrb() {
    const p = this.hands.fistProgress;
    const o = this.fistOrb;
    o.visible = p > 0.02;
    if (o.visible) {
      o.position.copy(this.hands.fistMid);
      o.scale.setScalar(0.02 + 0.07 * p);
      o.material.opacity = 0.25 + 0.6 * p;
    }
  }

  /** Cinema em VR: apenas o palco gira bem devagar em torno do eixo vertical (sem mover a câmera). */
  _cinemaDrift(dt) {
    const S = this.stage.scale.x;
    const anchor = this._anchorLocal();
    const aw = this._stageCenterWorld(this._tmpV);
    const dq = this._tmpQ.setFromAxisAngle(this._tmpV2.set(0, 1, 0), this.cinemaYawRate * dt);
    this.stage.quaternion.premultiply(dq).normalize();
    this.stage.position.copy(aw).sub(this._tmpV3.copy(anchor).multiplyScalar(S).applyQuaternion(this.stage.quaternion));
  }

  // =============================================================================================
  // Manipulação direta
  // =============================================================================================
  _grabDown(H) { return H.isController ? H.squeeze : H.pinch.down; }

  _updateManipulation(dt) {
    const hs = this.hands.hands;
    const reach = this._stageReach();
    const center = this._stageCenterWorld(new THREE.Vector3());
    const R = this.m.rubiksCube;

    // ---------- giro tátil do Cubo Mágico (um cubinho por mão)
    for (const side of ['left', 'right']) {
      const H = hs[side];
      const tw = this.twist[side];
      if (tw) {
        if (!H.tracked || !H.pinch.down) { this.twist[side] = null; continue; }
        const delta = this._tmpV.copy(H.pinchPoint).sub(tw.start);
        if (!tw.fired && delta.length() >= TWIST_MIN_DISTANCE) {
          tw.fired = true;
          const move = R.applyWorldDragMove(tw.cubie, tw.worldNormal, delta, { minDistance: TWIST_MIN_DISTANCE });
          if (move) {
            this.audio.press(H.pinchPoint);
            this.hands.haptic(side, 0.7, 40);
            this._flashSlice = 0.45;
            this._showSliceHighlight(move);
          } else this.audio.deny(H.pinchPoint);
        }
        continue;
      }
      if (this.mode === 'rubiks' && R.active && H.tracked && H.pinch.justDown && !H.uiCaptured) {
        if (R.isBusy()) { this.audio.deny(H.pinchPoint); }
        else {
          const hit = R.pickCubieAtWorldPoint(H.pinchPoint, { tolerance: 0.05, headWorld: this.head });
          if (hit) {
            this.twist[side] = { cubie: hit.cubie, worldNormal: hit.worldNormal.clone(), start: H.pinchPoint.clone(), fired: false };
            H._grabClaimed = true;
            this.audio.toggleOn(H.pinchPoint);
            this.hands.haptic(side, 0.3, 15);
          }
        }
      }
    }

    // ---------- agarrar o palco (1 ou 2 mãos) / explosão contínua
    const wants = {};
    for (const side of ['left', 'right']) {
      const H = hs[side];
      const down = H.tracked && this._grabDown(H);
      const justDown = down && !this._prevGrabDown[side];
      this._prevGrabDown[side] = down;
      wants[side] = { H, down, justDown };
      if (!down) { H._grabClaimed = false; }
    }

    const eligible = (side) => {
      const w = wants[side];
      return w.down && !this.twist[side] && !this.system.grabs[side] && !w.H._uiBlocked;
    };

    // classifica início de agarre
    for (const side of ['left', 'right']) {
      const w = wants[side];
      w.H._uiBlocked = w.justDown ? Boolean(w.H.uiCaptured || w.H._grabClaimed) : w.H._uiBlocked;
      w.H._nearStage = w.H.pinchPoint.distanceTo(center) < reach * 1.25;
    }

    const active = ['left', 'right'].filter((s) => eligible(s));
    const both = active.length === 2;
    const single = active.length === 1 ? active[0] : null;

    const desired = both ? 'two' : single ? 'one' : null;
    // uma mão só pode mover o palco se o ponto de pinça estiver perto dele (evita puxões acidentais)
    const oneOk = single && hs[single]._nearStage;

    if (this.grab.type && (this.grab.sides.length !== active.length || !this.grab.sides.every((s) => active.includes(s)))) {
      this._endGrab();
    }
    if (!this.grab.type && ((desired === 'two') || (desired === 'one' && oneOk))) {
      this._beginGrab(desired === 'two' ? ['left', 'right'] : [single]);
    }
    if (this.grab.type) this._stepGrab(dt);

    // ---------- poke de notas nos voxels (indicador) ou raio (controles)
    this._updatePoke(dt, center, reach);
  }

  _beginGrab(sides) {
    const hs = this.hands.hands;
    this._tween = null;
    const pose = this._poseObj();
    if (sides.length === 2) {
      const A = hs.left.pinchPoint, B = hs.right.pinchPoint;
      const bothNear = A.distanceTo(this._stageCenterWorld(this._tmpV)) < this._stageReach() * 1.2 &&
                       B.distanceTo(this._tmpV) < this._stageReach() * 1.2;
      const explode = this.mode === 'power' && bothNear && !this.m.physics.isRunning();
      if (explode) {
        this.grab = { type: 'explode', sides, d0: Math.max(0.05, A.distanceTo(B)), explode0: this.bridge.getParams().explode, lastTick: 0 };
      } else {
        this.grab = { type: 'two', sides };
        this.stageSolver2.begin(A, B, pose, hs.left.palmNormal, hs.right.palmNormal);
      }
    } else {
      const H = hs[sides[0]];
      this.grab = { type: 'one', sides };
      this.stageSolver1.begin(H.pinchPoint, H.wristQuat, pose);
      this._oneOff = null;
    }
    this.audio.toggleOn(this._stageCenterWorld(this._tmpV));
    sides.forEach((s) => this.hands.haptic(s, 0.35, 20));
  }

  _endGrab() {
    if (this.grab.type) this.audio.release(this._stageCenterWorld(this._tmpV));
    this.grab = { type: null, sides: [] };
  }

  _stepGrab(dt) {
    const hs = this.hands.hands;
    const physicsOn = this.m.physics.isRunning();
    if (this.grab.type === 'two') {
      const A = hs.left, B = hs.right;
      const sol = this.stageSolver2.solve(A.pinchPoint, B.pinchPoint, {
        yawOnly: physicsOn, minScale: SCALE_MIN, maxScale: SCALE_MAX, upA: A.palmNormal, upB: B.palmNormal
      });
      this._applySolved(sol, dt);
    } else if (this.grab.type === 'one') {
      const H = hs[this.grab.sides[0]];
      const sol = this.stageSolver1.solve(H.pinchPoint, H.wristQuat, { yawOnly: physicsOn });
      this._applySolved(sol, dt);
    } else if (this.grab.type === 'explode') {
      const d = hs.left.pinchPoint.distanceTo(hs.right.pinchPoint);
      const S = this.stage.scale.x;
      const range = 1.5;
      const e = THREE.MathUtils.clamp(this.grab.explode0 + ((d - this.grab.d0) / (MASTER_SIZE * S)) * range, 0, range);
      this.bridge.setExplode(e);
      const step = Math.round(e / 0.1);
      if (step !== this.grab.lastTick) {
        this.grab.lastTick = step;
        this.audio.tick(this._stageCenterWorld(this._tmpV));
        this.hands.haptic('left', 0.1, 6); this.hands.haptic('right', 0.1, 6);
      }
    }
  }

  _updatePoke(dt, center, reach) {
    if (this.mode !== 'power' || this.m.physics.rewinding) return;
    const E = this.engine;
    if (!E.instancedMesh || !E.instancedMesh.visible || !E.cubesVisible) return;
    const hs = this.hands.hands;
    const now = performance.now();
    for (const side of ['left', 'right']) {
      const H = hs[side];
      if (now < (H._touchUntil || 0)) H.feedback.touch = Math.max(H.feedback.touch, 1);
      if (!H.tracked || H.uiCaptured) { H._lastBlock = -1; continue; }
      if (H.pinch.down || this.grab.sides.includes(side)) { H._lastBlock = -1; continue; }

      let pt = null;
      let viaRay = false;
      if (H.tip.distanceTo(center) < reach * 1.15) pt = H.tip;
      // controles: o gatilho a distância toca o voxel apontado
      let rayHit = null;
      if (!pt && H.isController && H.rayValid && H.pinch.justDown && !this.system.grabs[side]) {
        const o = E.rootGroup.worldToLocal(this._tmpV.copy(H.rayOrigin));
        const d = this._tmpV2.copy(H.rayDir).transformDirection(this._tmpM.copy(E.rootGroup.matrixWorld).invert());
        rayHit = E.pickBlockIndexByLocalRay(o.x, o.y, o.z, d.x, d.y, d.z);
        viaRay = Boolean(rayHit);
      }
      if (!pt && !viaRay) { H._lastBlock = -1; continue; }

      let idx = -1;
      let localPt = null;
      if (viaRay) { idx = rayHit.index; }
      else {
        localPt = E.rootGroup.worldToLocal(this._tmpV.copy(pt));
        const rad = 0.007 / (this.stage.scale.x * E.rootGroup.scale.x);
        idx = E.pickBlockIndexByLocalPoint(localPt.x, localPt.y, localPt.z, rad);
      }
      if (idx >= 0 && idx !== H._lastBlock && now - (H._lastBlockT || 0) > 85) {
        H._lastBlock = idx; H._lastBlockT = now;
        H._touchUntil = now + 220;
        H.feedback.touch = 1;
        if (this.m.physics.active) {
          const lp = localPt ? localPt.clone() : new THREE.Vector3(...[0, 0, 0]);
          this.m.physics.applyShockwave(lp, 2.4 / this.stage.scale.x, { upBias: 0.4 / this.stage.scale.x, spin: 6, lift: 0.4 });
        } else {
          this.m.instrument.playBlock(E.getBlockAt(idx));
        }
        this.hands.haptic(side, 0.35, 18);
      } else if (idx < 0) {
        H._lastBlock = -1;
      }
    }
  }

  // ---------- realce da fatia girada no Cubo Mágico
  _showSliceHighlight(move) {
    const R = this.m.rubiksCube;
    if (!this._sliceHL) {
      this._sliceHL = new THREE.Mesh(
        new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.0, depthWrite: false, blending: THREE.AdditiveBlending })
      );
    }
    const step = R.getLatticeStep();
    const span = step * R.order * 1.04;
    const off = (R.order - 1) / 2;
    const c = (move.layer - off) * step;
    const hl = this._sliceHL;
    hl.scale.set(move.axis === 'x' ? step * 1.04 : span, move.axis === 'y' ? step * 1.04 : span, move.axis === 'z' ? step * 1.04 : span);
    hl.position.set(move.axis === 'x' ? c : 0, move.axis === 'y' ? c : 0, move.axis === 'z' ? c : 0);
    R.cubeGroup.add(hl);
    hl.visible = true;
  }
  _updateSliceFlash(dt) {
    if (!this._sliceHL) return;
    if (this._flashSlice > 0) {
      this._flashSlice -= dt;
      this._sliceHL.material.opacity = Math.max(0, this._flashSlice) * 0.6;
      if (this._flashSlice <= 0) { this._sliceHL.visible = false; }
    }
  }

  // =============================================================================================
  // Pré-render: compensações de luz/escala (rodam depois de todos os update() de cada módulo)
  // =============================================================================================
  _preRender() {
    const S = this.stage.scale.x;
    const E = this.engine;
    if (E.gpuUniforms && E.gpuUniforms.uCullScale) E.gpuUniforms.uCullScale.value = Math.max(0.02, S * E.rootGroup.scale.x);
    const core = E.lights && E.lights.coreLight;
    if (core && this._coreBase) {
      // Luz pontual decai com a distância em METROS; dentro de um palco escalado a intensidade equivalente é I·S²
      core.intensity = this._coreBase.intensity * S * S * 1.6;
      core.distance = this._coreBase.distance * S;
    }
    const v = this.m.videoPlayer;
    if (v && v.active && v.silhouetteLight) {
      v.silhouetteLight.intensity *= Math.pow(S, 1.4); // decay = 1.4 nessa luz
      v.silhouetteLight.distance = 24 * S;
    }
  }

  // =============================================================================================
  // Governador de qualidade (72 Hz no Quest 2)
  // =============================================================================================
  _governor(dt) {
    const g = this._gov;
    if (dt > 0.08) return; // pausa/oclusão
    g.acc += dt; g.n++;
    if (g.n < 150) return;
    const avg = g.acc / g.n;
    g.acc = 0; g.n = 0;
    if (avg <= (1 / 72) * 1.3) return;
    if (g.level === 0) {
      g.level = 1;
      this.renderer.xr.setFoveation(1.0);
    } else if (g.level === 1 || g.level === 2) {
      g.level = 2;
      const next = Math.max(8000, Math.floor(g.cap * 0.65));
      if (next < g.cap) {
        g.cap = next;
        this.bridge.capBudget(next);
        this.consoles.refs.budget.max = next;
        this._toastShow(`Qualidade adaptativa: limite ${Math.round(next / 1000)}k voxels`, 2.4);
      }
    }
  }
}
