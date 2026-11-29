import * as THREE from 'three';
import {
  PinchTracker, BoomDetector, HoldTimer, classifyHandPose, fingerExtensionRatio, palmNormalFromJoints
} from './vrMath.js';

/**
 * V3 — Rastreamento de mãos (Meta Quest 2) com fallback automático para os controles Quest Touch.
 *
 *  • 25 juntas XRHand → estado por mão (pulso, ponta do indicador, polegar, palma, orientação)
 *  • Pinça com histerese (engata < 2,2 cm, solta > 4,0 cm), punho fechado, mão aberta
 *  • Gesto radial "BOOM" (duas mãos abertas se afastando rápido a partir do centro)
 *  • Punho duplo sustentado (0,6 s) → rebobinar
 *  • "Poke": a ponta do indicador é o ponteiro de toque
 *  • Controles Touch: gatilho = pinça, grip = punho/agarrar, A/X = BOOM, B/Y = recentralizar, ponta virtual 4 cm à frente
 *  • Visual holográfico translúcido das 25 juntas + esferas de feedback na ponta do indicador e polegar
 *
 * Todas as posições expostas estão em coordenadas de MUNDO.
 */

export const HAND_JOINTS = [
  'wrist',
  'thumb-metacarpal', 'thumb-phalanx-proximal', 'thumb-phalanx-distal', 'thumb-tip',
  'index-finger-metacarpal', 'index-finger-phalanx-proximal', 'index-finger-phalanx-intermediate',
  'index-finger-phalanx-distal', 'index-finger-tip',
  'middle-finger-metacarpal', 'middle-finger-phalanx-proximal', 'middle-finger-phalanx-intermediate',
  'middle-finger-phalanx-distal', 'middle-finger-tip',
  'ring-finger-metacarpal', 'ring-finger-phalanx-proximal', 'ring-finger-phalanx-intermediate',
  'ring-finger-phalanx-distal', 'ring-finger-tip',
  'pinky-finger-metacarpal', 'pinky-finger-phalanx-proximal', 'pinky-finger-phalanx-intermediate',
  'pinky-finger-phalanx-distal', 'pinky-finger-tip'
];

const BONES = [
  ['wrist', 'thumb-metacarpal'], ['thumb-metacarpal', 'thumb-phalanx-proximal'],
  ['thumb-phalanx-proximal', 'thumb-phalanx-distal'], ['thumb-phalanx-distal', 'thumb-tip'],
  ['wrist', 'index-finger-metacarpal'], ['index-finger-metacarpal', 'index-finger-phalanx-proximal'],
  ['index-finger-phalanx-proximal', 'index-finger-phalanx-intermediate'],
  ['index-finger-phalanx-intermediate', 'index-finger-phalanx-distal'], ['index-finger-phalanx-distal', 'index-finger-tip'],
  ['wrist', 'middle-finger-metacarpal'], ['middle-finger-metacarpal', 'middle-finger-phalanx-proximal'],
  ['middle-finger-phalanx-proximal', 'middle-finger-phalanx-intermediate'],
  ['middle-finger-phalanx-intermediate', 'middle-finger-phalanx-distal'], ['middle-finger-phalanx-distal', 'middle-finger-tip'],
  ['wrist', 'ring-finger-metacarpal'], ['ring-finger-metacarpal', 'ring-finger-phalanx-proximal'],
  ['ring-finger-phalanx-proximal', 'ring-finger-phalanx-intermediate'],
  ['ring-finger-phalanx-intermediate', 'ring-finger-phalanx-distal'], ['ring-finger-phalanx-distal', 'ring-finger-tip'],
  ['wrist', 'pinky-finger-metacarpal'], ['pinky-finger-metacarpal', 'pinky-finger-phalanx-proximal'],
  ['pinky-finger-phalanx-proximal', 'pinky-finger-phalanx-intermediate'],
  ['pinky-finger-phalanx-intermediate', 'pinky-finger-phalanx-distal'], ['pinky-finger-phalanx-distal', 'pinky-finger-tip'],
  ['index-finger-metacarpal', 'middle-finger-metacarpal'], ['middle-finger-metacarpal', 'ring-finger-metacarpal'],
  ['ring-finger-metacarpal', 'pinky-finger-metacarpal']
];

const FINGER_SETS = [
  ['index-finger-phalanx-proximal', 'index-finger-tip'],
  ['middle-finger-phalanx-proximal', 'middle-finger-tip'],
  ['ring-finger-phalanx-proximal', 'ring-finger-tip'],
  ['pinky-finger-phalanx-proximal', 'pinky-finger-tip']
];

const COLORS = {
  idle: new THREE.Color(0x38bdf8),
  hover: new THREE.Color(0xfbbf24),
  pinch: new THREE.Color(0x34d399),
  touch: new THREE.Color(0xf472b6),
  white: new THREE.Color(0xffffff)
};

class HandState {
  constructor(side) {
    this.side = side;
    this.active = false;        // há uma fonte de entrada conectada para este lado
    this.isHand = false;        // mãos articuladas
    this.isController = false;  // controle Quest Touch
    this.tracked = false;       // pose válida neste quadro
    this.wrist = new THREE.Vector3();
    this.wristQuat = new THREE.Quaternion();
    this.wristVel = new THREE.Vector3();
    this.tip = new THREE.Vector3();        // ponta do indicador (ponteiro de toque)
    this.tipVel = new THREE.Vector3();
    this.thumbTip = new THREE.Vector3();
    this.pinchPoint = new THREE.Vector3(); // ponto médio polegar/indicador (suavizado)
    this.palmPos = new THREE.Vector3();
    this.palmNormal = new THREE.Vector3(0, 1, 0);
    this.palmUp = new THREE.Vector3(0, 0, -1); // direção pulso → dedo médio
    this.rayOrigin = new THREE.Vector3();
    this.rayDir = new THREE.Vector3(0, 0, -1);
    this.rayValid = false;
    this.pinch = new PinchTracker();
    this.open = false;
    this.fist = false;
    this.squeeze = false;
    this.buttonA = false; this.buttonAEdge = false;
    this.buttonB = false; this.buttonBEdge = false;
    this.stick = { x: 0, y: 0 };
    this.stickSnap = 0;
    this.feedback = { hover: 0, touch: 0 }; // escrito pelo sistema de UI a cada quadro
    this.rayLength = 0;                      // idem: comprimento do raio a desenhar (0 = oculto)
    this._prevTip = new THREE.Vector3();
    this._prevWrist = new THREE.Vector3();
    this._hadPrev = false;
  }
}

export class HandTrackingEngine {
  /**
   * @param {{renderer: THREE.WebGLRenderer, rig: THREE.Group, visualRoot: THREE.Group}} opts
   */
  constructor({ renderer, rig, visualRoot }) {
    this.renderer = renderer;
    this.rig = rig;
    this.visualRoot = visualRoot;
    this.hands = { left: new HandState('left'), right: new HandState('right') };
    this.slots = [null, null]; // { inputSource, side, isHand }
    this.objs = [];
    this.visuals = {};

    this.boom = new BoomDetector();
    this.fistHold = new HoldTimer(0.6, 1.6);
    this.fistProgress = 0;
    this.fistMid = new THREE.Vector3();
    this.onBoom = null;          // ({ origin: Vector3, speed })
    this.onRewindGesture = null; // ()
    this.onConnectionChange = null;
    this.time = 0;

    this._tmpA = new THREE.Vector3();
    this._tmpB = new THREE.Vector3();
    this._tmpC = new THREE.Vector3();
    this._tmpD = new THREE.Vector3();
    this._tmpE = new THREE.Vector3();
    this._tmpM = new THREE.Matrix4();
    this._tmpQ = new THREE.Quaternion();
    this._tmpS = new THREE.Vector3();
    this._joint = {};
    for (const n of HAND_JOINTS) this._joint[n] = new THREE.Vector3();

    for (let i = 0; i < 2; i++) this._setupSlot(i);
    this.visuals.left = this._buildVisual('left');
    this.visuals.right = this._buildVisual('right');
  }

  // ------------------------------------------------------------------ conexões
  _setupSlot(i) {
    const xr = this.renderer.xr;
    const controller = xr.getController(i);
    const grip = xr.getControllerGrip(i);
    const hand = xr.getHand(i);
    this.rig.add(controller, grip, hand);
    this.objs[i] = { controller, grip, hand };

    const onConnected = (event) => {
      const src = event.data;
      if (!src) return;
      const side = src.handedness === 'left' || src.handedness === 'right' ? src.handedness : (i === 0 ? 'left' : 'right');
      this.slots[i] = { inputSource: src, side, isHand: Boolean(src.hand) };
      const st = this.hands[side];
      st.active = true;
      st.isHand = Boolean(src.hand);
      st.isController = !src.hand;
      st._hadPrev = false;
      if (this.onConnectionChange) this.onConnectionChange(side, st);
    };
    const onDisconnected = () => {
      const slot = this.slots[i];
      if (slot) {
        const st = this.hands[slot.side];
        st.active = false; st.tracked = false; st.isHand = false; st.isController = false;
        st.pinch.update(0, false);
        if (this.onConnectionChange) this.onConnectionChange(slot.side, st);
      }
      this.slots[i] = null;
    };
    // O WebXRManager despacha 'connected' no controller, no grip e na mão; ouvimos em todos (idempotente)
    [controller, grip, hand].forEach((o) => {
      o.addEventListener('connected', onConnected);
      o.addEventListener('disconnected', onDisconnected);
    });
  }

  // ------------------------------------------------------------------ visual
  _buildVisual(side) {
    const group = new THREE.Group();
    group.name = `V3-hand-${side}`;
    group.visible = false;

    const jointGeo = new THREE.IcosahedronGeometry(1, 1);
    const jointMat = new THREE.MeshBasicMaterial({
      color: 0x7dd3fc, transparent: true, opacity: 0.42, depthWrite: false, blending: THREE.AdditiveBlending
    });
    const joints = new THREE.InstancedMesh(jointGeo, jointMat, HAND_JOINTS.length);
    joints.frustumCulled = false;
    joints.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    group.add(joints);

    const bonePos = new Float32Array(BONES.length * 2 * 3);
    const boneGeo = new THREE.BufferGeometry();
    boneGeo.setAttribute('position', new THREE.BufferAttribute(bonePos, 3).setUsage(THREE.DynamicDrawUsage));
    const boneMat = new THREE.LineBasicMaterial({
      color: 0xa5f3fc, transparent: true, opacity: 0.7, depthWrite: false, blending: THREE.AdditiveBlending
    });
    const bones = new THREE.LineSegments(boneGeo, boneMat);
    bones.frustumCulled = false;
    group.add(bones);

    const tipGeo = new THREE.SphereGeometry(1, 20, 14);
    const mkTip = () => {
      const m = new THREE.Mesh(tipGeo, new THREE.MeshBasicMaterial({
        color: COLORS.idle, transparent: true, opacity: 0.8, depthWrite: false, blending: THREE.AdditiveBlending
      }));
      m.frustumCulled = false;
      group.add(m);
      return m;
    };
    const indexTip = mkTip();
    const thumbTip = mkTip();

    // controle Touch: cápsula luminosa + anel
    const ctrl = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.CylinderGeometry(0.012, 0.017, 0.12, 14),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false })
    );
    body.rotation.x = Math.PI / 2;
    ctrl.add(body);
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.036, 0.004, 8, 28),
      new THREE.MeshBasicMaterial({ color: 0xc084fc, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false })
    );
    ring.position.z = -0.06;
    ctrl.add(ring);
    ctrl.visible = false;
    group.add(ctrl);

    // raio laser + retículo
    const rayGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 0, -1)]);
    const rayMat = new THREE.LineBasicMaterial({ color: 0x67e8f9, transparent: true, opacity: 0.75, depthWrite: false, blending: THREE.AdditiveBlending });
    const ray = new THREE.Line(rayGeo, rayMat);
    ray.frustumCulled = false;
    ray.visible = false;
    group.add(ray);
    const reticle = new THREE.Mesh(
      new THREE.SphereGeometry(0.008, 12, 10),
      new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.9, depthWrite: false, blending: THREE.AdditiveBlending })
    );
    reticle.visible = false;
    group.add(reticle);

    this.visualRoot.add(group);
    return { group, joints, jointMat, bones, boneGeo, bonePos, indexTip, thumbTip, ctrl, ctrlBody: body, ray, rayMat, reticle };
  }

  // ------------------------------------------------------------------ atualização
  /** Chamar a cada quadro, depois de rig.updateMatrixWorld(true). */
  update(dt, time, headWorld) {
    this.time = time;
    this.rig.updateMatrixWorld(true);
    for (let i = 0; i < 2; i++) {
      const slot = this.slots[i];
      if (!slot) continue;
      const st = this.hands[slot.side];
      if (slot.isHand) this._updateHand(i, st, dt);
      else this._updateController(i, slot, st, dt);
      // ponteiro (raio de apontar) vem do espaço targetRay em ambos os casos
      this._updateRay(i, st);
    }
    // se a fonte sumiu sem evento, garante estado limpo
    for (const side of ['left', 'right']) {
      const st = this.hands[side];
      if (!this.slots.some((s) => s && s.side === side)) {
        st.active = false; st.tracked = false;
        if (st.pinch.down) st.pinch.update(0, false);
      }
    }
    this._updateGestures(dt, time);
    this._updateVisuals(dt, headWorld);
  }

  _jointPos(handObj, name, out) {
    const j = handObj.joints[name];
    if (!j || !j.visible) return null;
    return out.setFromMatrixPosition(j.matrixWorld);
  }

  _updateHand(i, st, dt) {
    const handObj = this.objs[i].hand;
    const J = this._joint;
    let ok = true;
    for (const n of HAND_JOINTS) {
      if (!this._jointPos(handObj, n, J[n])) { ok = false; }
    }
    st.tracked = ok;
    if (!ok) {
      st.pinch.update(0, false);
      st.open = false; st.fist = false; st._hadPrev = false;
      return;
    }

    const w = J['wrist'];
    const wj = handObj.joints['wrist'];
    wj.matrixWorld.decompose(this._tmpA, st.wristQuat, this._tmpS);
    st.wrist.copy(w);

    const tip = J['index-finger-tip'];
    const thumb = J['thumb-tip'];
    st.tip.copy(tip);
    st.thumbTip.copy(thumb);

    // velocidades
    if (st._hadPrev && dt > 1e-4) {
      st.tipVel.copy(tip).sub(st._prevTip).multiplyScalar(1 / dt);
      st.wristVel.copy(w).sub(st._prevWrist).multiplyScalar(1 / dt);
    } else {
      st.tipVel.set(0, 0, 0); st.wristVel.set(0, 0, 0);
    }
    st._prevTip.copy(tip); st._prevWrist.copy(w); st._hadPrev = true;

    // pinça
    const dist = tip.distanceTo(thumb);
    st.pinch.update(dist, true);
    const mid = this._tmpB.copy(tip).add(thumb).multiplyScalar(0.5);
    if (st.pinch.justDown || !st._pinchInit) { st.pinchPoint.copy(mid); st._pinchInit = true; }
    else st.pinchPoint.lerp(mid, 1 - Math.exp(-45 * dt));

    // palma
    st.palmPos.copy(J['index-finger-metacarpal']).add(J['pinky-finger-metacarpal']).add(w).add(J['middle-finger-metacarpal']).multiplyScalar(0.25);
    const n = palmNormalFromJoints(w, J['index-finger-metacarpal'], J['pinky-finger-metacarpal'], st.side);
    st.palmNormal.set(n.x, n.y, n.z);
    st.palmUp.copy(J['middle-finger-metacarpal']).sub(w).normalize();

    // pose da mão (aberta / punho)
    const ratios = FINGER_SETS.map(([base, tipName]) => fingerExtensionRatio(w, J[base], J[tipName]));
    const pose = classifyHandPose(ratios);
    st.open = pose.open && !st.pinch.down;
    st.fist = pose.fist;
    st.squeeze = pose.fist;
  }

  _updateController(i, slot, st, dt) {
    const o = this.objs[i];
    const src = slot.inputSource;
    const gp = src && src.gamepad;
    st.tracked = Boolean(o.grip.visible || o.controller.visible);
    if (!st.tracked) { st.pinch.update(0, false); return; }

    o.grip.updateWorldMatrix(true, false);
    o.grip.matrixWorld.decompose(st.wrist, st.wristQuat, this._tmpS);

    // ponta virtual 4 cm à frente do raio de apontar
    o.controller.updateWorldMatrix(true, false);
    const origin = this._tmpA.setFromMatrixPosition(o.controller.matrixWorld);
    const dir = this._tmpB.set(0, 0, -1).transformDirection(o.controller.matrixWorld);
    st.tip.copy(origin).addScaledVector(dir, 0.04);
    st.thumbTip.copy(st.tip);
    if (st._hadPrev && dt > 1e-4) {
      st.tipVel.copy(st.tip).sub(st._prevTip).multiplyScalar(1 / dt);
      st.wristVel.copy(st.wrist).sub(st._prevWrist).multiplyScalar(1 / dt);
    } else { st.tipVel.set(0, 0, 0); st.wristVel.set(0, 0, 0); }
    st._prevTip.copy(st.tip); st._prevWrist.copy(st.wrist); st._hadPrev = true;
    st.pinchPoint.copy(st.tip);

    const b = gp ? gp.buttons : [];
    const trig = Boolean(b[0] && (b[0].pressed || b[0].value > 0.6));
    const sq = Boolean(b[1] && (b[1].pressed || b[1].value > 0.6));
    const a = Boolean(b[4] && b[4].pressed);
    const bb = Boolean(b[5] && b[5].pressed);
    st.buttonAEdge = a && !st.buttonA; st.buttonA = a;
    st.buttonBEdge = bb && !st.buttonB; st.buttonB = bb;
    // gatilho = pinça: distância sintética para reaproveitar a histerese
    st.pinch.update(trig ? 0.005 : 0.08, true);
    st.squeeze = sq;
    st.fist = false; // punho/rewind por gesto é exclusivo de mãos articuladas; no controle o grip é "agarrar o palco"
    st.open = !trig && !sq;
    st.palmPos.copy(st.wrist);
    st.palmNormal.set(0, 1, 0).applyQuaternion(st.wristQuat);
    st.palmUp.set(0, 0, -1).applyQuaternion(st.wristQuat);
    const ax = gp && gp.axes ? gp.axes : [];
    st.stick.x = ax[2] || 0;
    st.stick.y = ax[3] || 0;
  }

  _updateRay(i, st) {
    const c = this.objs[i].controller;
    st.rayValid = Boolean(st.tracked && (c.visible || st.isController));
    if (!st.rayValid) return;
    c.updateWorldMatrix(true, false);
    st.rayOrigin.setFromMatrixPosition(c.matrixWorld);
    st.rayDir.set(0, 0, -1).transformDirection(c.matrixWorld);
  }

  _updateGestures(dt, time) {
    const L = this.hands.left, R = this.hands.right;
    const both = L.tracked && R.tracked;

    // BOOM: mãos abertas se afastando rapidamente a partir do centro (apenas mãos articuladas)
    if (both && L.isHand && R.isHand) {
      const res = this.boom.update(time, L.wrist, R.wrist, L.open && R.open);
      if (res && this.onBoom) {
        const origin = this._tmpC.copy(L.palmPos).add(R.palmPos).multiplyScalar(0.5).clone();
        this.onBoom({ origin, speed: res.speed });
      }
    } else {
      this.boom.reset();
    }
    // Controles: botão A (controle direito) dispara o BOOM; B/X/Y são tratados pelo WebXRDirector
    if (R.isController && R.buttonAEdge && this.onBoom) {
      this.onBoom({ origin: R.tip.clone(), speed: 3 });
    }

    // Punho duplo (ou duplo grip) sustentado → rebobinar
    const closed = both && L.fist && R.fist && !L.pinch.down && !R.pinch.down;
    const r = this.fistHold.update(dt, closed);
    this.fistProgress = r.progress;
    if (closed) this.fistMid.copy(L.palmPos).add(R.palmPos).multiplyScalar(0.5);
    if (r.fired && this.onRewindGesture) this.onRewindGesture();
  }

  // ------------------------------------------------------------------ visuais
  _updateVisuals(dt, headWorld) {
    for (const side of ['left', 'right']) {
      const st = this.hands[side];
      const v = this.visuals[side];
      const show = st.active && st.tracked;
      v.group.visible = show;
      if (!show) continue;

      const showHand = st.isHand;
      v.joints.visible = showHand;
      v.bones.visible = showHand;
      v.ctrl.visible = st.isController;

      if (showHand) {
        const slotIdx = this.slots.findIndex((s) => s && s.side === side);
        const handObj = this.objs[slotIdx].hand;
        for (let k = 0; k < HAND_JOINTS.length; k++) {
          const name = HAND_JOINTS[k];
          const p = this._joint[name];
          const j = handObj.joints[name];
          const rad = Math.max(0.004, (j.jointRadius || 0.006) * 1.15);
          this._tmpM.makeScale(rad, rad, rad).setPosition(p);
          v.joints.setMatrixAt(k, this._tmpM);
        }
        v.joints.instanceMatrix.needsUpdate = true;
        for (let b = 0; b < BONES.length; b++) {
          const a = this._joint[BONES[b][0]], c = this._joint[BONES[b][1]];
          const o = b * 6;
          v.bonePos[o] = a.x; v.bonePos[o + 1] = a.y; v.bonePos[o + 2] = a.z;
          v.bonePos[o + 3] = c.x; v.bonePos[o + 4] = c.y; v.bonePos[o + 5] = c.z;
        }
        v.boneGeo.attributes.position.needsUpdate = true;
      } else {
        v.ctrl.position.copy(st.wrist);
        v.ctrl.quaternion.copy(st.wristQuat);
      }

      // esferas de feedback (indicador + polegar)
      const pinchK = st.pinch.strength;
      const touch = st.feedback.touch;
      const hover = st.feedback.hover;
      const col = this._tmpD;
      const tint = (target) => {
        target.material.color.copy(COLORS.idle);
        if (hover > 0.01) target.material.color.lerp(COLORS.hover, hover);
        if (pinchK > 0.01) target.material.color.lerp(COLORS.pinch, pinchK);
        if (pinchK > 0.95) target.material.color.lerp(COLORS.white, 0.5 + 0.5 * Math.sin(this.time * 18) * 0.4);
        if (touch > 0.01) target.material.color.lerp(COLORS.touch, touch);
      };
      const k = 0.0085 + 0.006 * pinchK + 0.007 * touch + 0.003 * hover;
      v.indexTip.position.copy(st.tip);
      v.indexTip.scale.setScalar(k);
      v.indexTip.material.opacity = 0.55 + 0.4 * Math.max(pinchK, touch, hover);
      tint(v.indexTip);
      v.thumbTip.visible = showHand;
      v.thumbTip.position.copy(st.thumbTip);
      v.thumbTip.scale.setScalar(0.0075 + 0.005 * pinchK);
      v.thumbTip.material.opacity = 0.5 + 0.4 * pinchK;
      tint(v.thumbTip);
      void col;

      // raio de apontar
      const len = st.rayLength;
      if (len > 0.01 && st.rayValid) {
        v.ray.visible = true;
        v.ray.position.copy(st.rayOrigin);
        v.ray.quaternion.setFromUnitVectors(this._tmpE.set(0, 0, -1), st.rayDir);
        v.ray.scale.set(1, 1, len);
        v.rayMat.opacity = 0.35 + 0.5 * Math.max(pinchK, hover);
        v.reticle.visible = true;
        v.reticle.position.copy(st.rayOrigin).addScaledVector(st.rayDir, len);
        v.reticle.scale.setScalar(1 + pinchK * 0.9);
      } else {
        v.ray.visible = false;
        v.reticle.visible = false;
      }
    }
    void headWorld;
  }

  // ------------------------------------------------------------------ utilidades
  /** Vibra o controle Touch do lado indicado (mãos articuladas não têm háptico). */
  haptic(side, intensity = 0.4, ms = 25) {
    const slot = this.slots.find((s) => s && s.side === side);
    const gp = slot && slot.inputSource && slot.inputSource.gamepad;
    if (!gp) return;
    try {
      const act = gp.hapticActuators && gp.hapticActuators[0];
      if (act && act.pulse) { act.pulse(intensity, ms); return; }
      if (gp.vibrationActuator && gp.vibrationActuator.playEffect) {
        gp.vibrationActuator.playEffect('dual-rumble', { duration: ms, strongMagnitude: intensity, weakMagnitude: intensity });
      }
    } catch (e) { /* háptico é opcional */ }
  }

  anyTracked() { return this.hands.left.tracked || this.hands.right.tracked; }

  dispose() {
    for (const side of ['left', 'right']) {
      const v = this.visuals[side];
      this.visualRoot.remove(v.group);
      v.group.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
    }
    for (const o of this.objs) { this.rig.remove(o.controller, o.grip, o.hand); }
  }
}
