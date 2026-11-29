import * as THREE from 'three';
import { palmFacesHead, ringAngle, wrapAngleDelta } from './vrMath.js';

/**
 * V3 — Interface 100% diegética (sem DOM): botões físicos com curso de pressão, sliders espaciais,
 * giroscópios 4D, alças de scanner/plano de corte, consoles arquitetônicos curvos, menu holográfico na
 * palma da mão esquerda e cartão de curiosidades do Modo Cinema.
 *
 * Todos os controles aceitam três ponteiros: toque do indicador (poke), pinça próxima (grab) e raio de
 * pinça à distância — com feedback visual (brilho/depressão) e sonoro (Web Audio espacializado).
 *
 * Convenção: cada widget "olha" para +Z local; a superfície de toque fica em z ≈ SURFACE.
 */

const SURFACE = 0.016;          // topo do botão em repouso
const TOUCH_BAND = 0.010;       // zona de contato acima da superfície (raio do dedo)
const TRAVEL = 0.009;           // curso do botão
const FIRE_AT = 0.8;
const REARM_AT = 0.35;

const PALETTE = {
  cyan: 0x38bdf8, purple: 0xc084fc, emerald: 0x34d399, amber: 0xf59e0b, violet: 0x8b5cf6,
  rose: 0xf472b6, slate: 0x64748b, red: 0xef4444, plate: 0x0a1020, plateEdge: 0x16233f
};

// ---------------------------------------------------------------------------------------------
// Texto em canvas
// ---------------------------------------------------------------------------------------------
function makeCanvasTexture(w, h) {
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.generateMipmaps = false;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 4;
  return { canvas, ctx: canvas.getContext('2d'), tex };
}

function wrapLines(ctx, text, maxW) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let line = '';
  for (const w of words) {
    const test = line ? `${line} ${w}` : w;
    if (ctx.measureText(test).width > maxW && line) { lines.push(line); line = w; } else line = test;
  }
  if (line) lines.push(line);
  return lines;
}

const FONT = '"Segoe UI", "Helvetica Neue", Arial, sans-serif';

/** Plano com texto dinâmico (redesenha apenas quando o texto muda). */
export class Label3D {
  constructor({ w = 0.2, h = 0.05, px = 64, text = '', color = '#e2e8f0', align = 'center', weight = 600, bg = null, lines = 1, texW = 512 } = {}) {
    this.w = w; this.h = h; this.px = px; this.color = color; this.align = align; this.weight = weight; this.bg = bg;
    this.texW = texW;
    this.texH = Math.max(32, Math.round(texW * (h / w)));
    const c = makeCanvasTexture(this.texW, this.texH);
    this.canvas = c.canvas; this.ctx = c.ctx; this.tex = c.tex;
    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, depthWrite: false, toneMapped: false })
    );
    this.text = null;
    this.setText(text);
  }
  setText(text, color = this.color) {
    const t = String(text);
    if (t === this.text && color === this._lastColor) return;
    this.text = t; this._lastColor = color;
    const { ctx, texW: W, texH: H } = this;
    ctx.clearRect(0, 0, W, H);
    if (this.bg) { ctx.fillStyle = this.bg; ctx.fillRect(0, 0, W, H); }
    ctx.fillStyle = color;
    ctx.textBaseline = 'middle';
    ctx.textAlign = this.align;
    let px = this.px * (this.texW / 512);
    ctx.font = `${this.weight} ${px}px ${FONT}`;
    const rows = t.split('\n');
    // reduz a fonte até caber
    const maxW = W * 0.94;
    while (px > 14 && (rows.some((r) => ctx.measureText(r).width > maxW) || rows.length * px * 1.18 > H * 0.96)) {
      px -= 2; ctx.font = `${this.weight} ${px}px ${FONT}`;
    }
    const lh = px * 1.18;
    const x = this.align === 'left' ? W * 0.03 : this.align === 'right' ? W * 0.97 : W / 2;
    const y0 = H / 2 - ((rows.length - 1) * lh) / 2;
    rows.forEach((r, i) => ctx.fillText(r, x, y0 + i * lh));
    this.tex.needsUpdate = true;
  }
  dispose() { this.mesh.geometry.dispose(); this.mesh.material.dispose(); this.tex.dispose(); }
}

// ---------------------------------------------------------------------------------------------
// Áudio da interface (clique mecânico espacializado)
// ---------------------------------------------------------------------------------------------
export class UIAudio {
  constructor() { this.ctx = null; this.master = null; this.enabled = true; this._lastTick = 0; }
  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = 0.55;
      this.master.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') this.ctx.resume();
  }
  updateListener(pos, forward, up) {
    if (!this.ctx) return;
    const L = this.ctx.listener;
    if (L.positionX) {
      L.positionX.value = pos.x; L.positionY.value = pos.y; L.positionZ.value = pos.z;
      L.forwardX.value = forward.x; L.forwardY.value = forward.y; L.forwardZ.value = forward.z;
      L.upX.value = up.x; L.upY.value = up.y; L.upZ.value = up.z;
    }
  }
  _voice(worldPos, fn, ttl = 0.25) {
    if (!this.enabled || !this.ctx) return;
    const ctx = this.ctx;
    const out = ctx.createPanner();
    out.panningModel = 'HRTF'; out.distanceModel = 'inverse'; out.refDistance = 0.6; out.rolloffFactor = 1;
    if (out.positionX) { out.positionX.value = worldPos.x; out.positionY.value = worldPos.y; out.positionZ.value = worldPos.z; }
    out.connect(this.master);
    fn(ctx, out, ctx.currentTime);
    setTimeout(() => { try { out.disconnect(); } catch (e) { /* já desconectado */ } }, ttl * 1000 + 120);
  }
  _blip(worldPos, f0, f1, dur, vol, type = 'triangle') {
    this._voice(worldPos, (ctx, out, t) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = type;
      o.frequency.setValueAtTime(f0, t);
      o.frequency.exponentialRampToValueAtTime(Math.max(30, f1), t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(vol, t + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(out);
      o.start(t); o.stop(t + dur + 0.02);
    }, dur);
  }
  press(p) { this._blip(p, 820, 300, 0.05, 0.22); }
  release(p) { this._blip(p, 1300, 900, 0.03, 0.08, 'sine'); }
  toggleOn(p) { this._blip(p, 520, 980, 0.09, 0.2, 'sine'); }
  toggleOff(p) { this._blip(p, 760, 380, 0.09, 0.18, 'sine'); }
  tick(p) {
    const now = performance.now();
    if (now - this._lastTick < 28) return;
    this._lastTick = now;
    this._blip(p, 1800, 1500, 0.016, 0.07, 'square');
  }
  hover(p) { this._blip(p, 2400, 2300, 0.012, 0.025, 'sine'); }
  deny(p) { this._blip(p, 150, 90, 0.12, 0.2, 'sawtooth'); }
  whoosh(p) { this._blip(p, 220, 880, 0.35, 0.16, 'sine'); }
}

// ---------------------------------------------------------------------------------------------
// Base de widgets
// ---------------------------------------------------------------------------------------------
const _s = new THREE.Vector3();

export class Widget {
  constructor(w, h) {
    this.group = new THREE.Group();
    this.w = w; this.h = h;
    this.owner = null;           // lado ('left'|'right') que está usando este widget
    this.hover = 0;
    this._hoverTarget = 0;
    this.ignoreSide = null;
    this.pokeable = true;
    this.grabbable = false;
    this.dragsOnPoke = false;
    this.ws = 1;                 // escala de mundo do widget (metros por unidade local)
    this._inv = new THREE.Matrix4();
    this.id = '';
    this.ui = null;              // referência ao InteractionSystem (áudio/háptico)
  }
  isShown() { let o = this.group; while (o) { if (!o.visible) return false; o = o.parent; } return true; }
  prepare() {
    this.group.updateWorldMatrix(true, false);
    this._inv.copy(this.group.matrixWorld).invert();
    this.ws = _s.setFromMatrixScale(this.group.matrixWorld).x || 1;
  }
  local(world, out) { return out.copy(world).applyMatrix4(this._inv); }
  worldPos(out = new THREE.Vector3()) { return out.setFromMatrixPosition(this.group.matrixWorld); }
  poke() { return 0; }
  grabTest() { return false; }
  beginDrag() {}
  drag() {}
  endDrag() { this.owner = null; }
  rayIntersect() { return null; }
  rayPress() {}
  setHover(v) { this._hoverTarget = Math.max(this._hoverTarget, v); }
  update(dt) { this.hover += (this._hoverTarget - this.hover) * (1 - Math.exp(-16 * dt)); this._hoverTarget = 0; }
  /** interseção de raio local com o plano z = SURFACE dentro da pegada (retângulo ou círculo) */
  _rayPlane(oL, dL, zPlane = SURFACE) {
    if (Math.abs(dL.z) < 1e-6) return null;
    const t = (zPlane - oL.z) / dL.z;
    if (t <= 0 || oL.z < 0) return null;
    return { t, x: oL.x + dL.x * t, y: oL.y + dL.y * t };
  }
}

// ---------------------------------------------------------------------------------------------
// Botão físico 3D
// ---------------------------------------------------------------------------------------------
const _plateGeoCache = new Map();
function boxGeo(w, h, d) {
  const k = `${w.toFixed(4)}|${h.toFixed(4)}|${d.toFixed(4)}`;
  if (!_plateGeoCache.has(k)) _plateGeoCache.set(k, new THREE.BoxGeometry(w, h, d));
  return _plateGeoCache.get(k);
}
const _cylGeoCache = new Map();
function cylGeo(r, d) {
  const k = `${r.toFixed(4)}|${d.toFixed(4)}`;
  if (!_cylGeoCache.has(k)) {
    const g = new THREE.CylinderGeometry(r, r, d, 32);
    g.rotateX(Math.PI / 2);
    _cylGeoCache.set(k, g);
  }
  return _cylGeoCache.get(k);
}

export class Button3D extends Widget {
  /**
   * @param {{label?:string, w?:number, h?:number, color?:number, shape?:'rect'|'round', toggle?:boolean,
   *          onPress?:Function, px?:number, id?:string}} o
   */
  constructor({ label = '', w = 0.1, h = 0.055, color = PALETTE.cyan, shape = 'rect', toggle = false, onPress = null, px = 64, id = '' } = {}) {
    super(w, h);
    this.id = id;
    this.shape = shape;
    this.toggle = toggle;
    this.latched = false;
    this.onPress = onPress;
    this.color = new THREE.Color(color);
    this.press = 0;
    this._armed = true;
    this._flash = 0;
    this.enabled = true;
    this._rayPressTimer = 0;

    const plateMat = new THREE.MeshBasicMaterial({ color: PALETTE.plate });
    const capMat = new THREE.MeshBasicMaterial({ color: this.color.clone().multiplyScalar(0.3) });
    if (shape === 'round') {
      const r = w / 2;
      this.plate = new THREE.Mesh(cylGeo(r + 0.004, 0.004), plateMat);
      this.cap = new THREE.Mesh(cylGeo(r - 0.002, 0.012), capMat);
    } else {
      this.plate = new THREE.Mesh(boxGeo(w + 0.008, h + 0.008, 0.004), plateMat);
      this.cap = new THREE.Mesh(boxGeo(w - 0.002, h - 0.002, 0.012), capMat);
    }
    this.plate.position.z = 0.002;
    this.cap.position.z = 0.010;
    this.label = new Label3D({ w: w * 0.92, h: h * 0.7, px, text: label, texW: 256 });
    this.label.mesh.position.z = 0.0165;
    this.group.add(this.plate, this.cap, this.label.mesh);
  }

  setLabel(t) { this.label.setText(t); }
  setLatched(v) { this.latched = Boolean(v); }
  setEnabled(v) { this.enabled = v; }
  setColor(hex) { this.color.set(hex); }

  _inside(x, y, margin = 0.003) {
    if (this.shape === 'round') return Math.hypot(x, y) <= this.w / 2 + margin;
    return Math.abs(x) <= this.w / 2 + margin && Math.abs(y) <= this.h / 2 + margin;
  }

  _fire(hand, viaRay = false) {
    if (!this.enabled) { if (this.ui) this.ui.audio.deny(this.worldPos()); return; }
    this._flash = 1;
    if (this.toggle) this.latched = !this.latched;
    if (this.ui) {
      const p = this.worldPos();
      if (this.toggle) (this.latched ? this.ui.audio.toggleOn(p) : this.ui.audio.toggleOff(p)); else this.ui.audio.press(p);
      this.ui.haptic(hand, 0.5, 30);
    }
    if (viaRay) this._rayPressTimer = 0.12;
    if (this.onPress) this.onPress(this, hand);
  }

  poke(hand, t, dt) {
    if (!this.enabled && this.press <= 0.01) { /* ainda detecta para tocar "negado" */ }
    const inside = this._inside(t.x, t.y) && t.z > -0.004;
    const depth = inside ? (SURFACE + TOUCH_BAND - t.z) / TRAVEL : 0;
    const target = Math.min(1.15, Math.max(0, depth));
    if (target > 0) {
      this.press = Math.max(this.press, Math.min(1, target));
      this.setHover(0.7);
      if (this._armed && this.press >= FIRE_AT) { this._armed = false; this._fire(hand.side); }
    } else if (!this._armed && this.press < REARM_AT) {
      this._armed = true;
      if (this.ui) this.ui.audio.release(this.worldPos());
    }
    return target > 0 ? Math.min(1, target + 0.2) : 0;
  }

  rayIntersect(oL, dL) {
    const h = this._rayPlane(oL, dL);
    if (!h || !this._inside(h.x, h.y, 0.004)) return null;
    return h;
  }
  rayPress(hand) { this._fire(hand.side, true); }

  update(dt) {
    super.update(dt);
    if (this._rayPressTimer > 0) { this._rayPressTimer -= dt; this.press = Math.max(this.press, 0.9); }
    // retorno elástico do botão
    this._flash = Math.max(0, this._flash - dt * 4);
    this.press = Math.max(0, this.press - dt * 7.5);
    if (!this._armed && this.press < REARM_AT) { this._armed = true; }
    this.cap.position.z = 0.010 - this.press * TRAVEL;
    this.label.mesh.position.z = 0.0165 - this.press * TRAVEL;
    const glow = 0.28 + this.hover * 0.35 + (this.latched ? 0.5 : 0) + this._flash * 0.6 + this.press * 0.2;
    const c = this.cap.material.color;
    c.copy(this.color).multiplyScalar(this.enabled ? glow : 0.12);
    this.plate.material.color.setHex(this.latched ? 0x10294a : PALETTE.plate);
  }
}

// ---------------------------------------------------------------------------------------------
// Slider espacial 3D
// ---------------------------------------------------------------------------------------------
export class Slider3D extends Widget {
  constructor({ label = '', min = 0, max = 1, step = 0, value = 0, w = 0.26, color = PALETTE.cyan, format = null, onChange = null, id = '' } = {}) {
    super(w, 0.07);
    this.id = id;
    this.min = min; this.max = max; this.step = step;
    this.value = value; this.norm = 0;
    this.format = format || ((v) => (Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2)));
    this.onChange = onChange;
    this.labelText = label;
    this.dragging = false;
    this.dragsOnPoke = true;
    this.grabbable = true;
    this.color = new THREE.Color(color);
    this._lastStepIdx = null;

    const backplate = new THREE.Mesh(boxGeo(w + 0.03, 0.07, 0.004), new THREE.MeshBasicMaterial({ color: PALETTE.plate }));
    backplate.position.z = 0.002;
    this.group.add(backplate);
    this.track = new THREE.Mesh(boxGeo(w, 0.008, 0.006), new THREE.MeshBasicMaterial({ color: 0x1e2c4a }));
    this.track.position.set(0, -0.012, 0.007);
    this.fill = new THREE.Mesh(boxGeo(1, 0.010, 0.007), new THREE.MeshBasicMaterial({ color: this.color }));
    this.fill.position.z = 0.0085;
    this.knob = new THREE.Mesh(new THREE.SphereGeometry(0.0145, 20, 14), new THREE.MeshBasicMaterial({ color: this.color.clone().multiplyScalar(0.9) }));
    this.knob.position.z = 0.016;
    this.title = new Label3D({ w: w, h: 0.032, px: 58, align: 'left', text: '', texW: 512 });
    this.title.mesh.position.set(0, 0.018, 0.0055);
    this.group.add(this.track, this.fill, this.knob, this.title.mesh);
    this.setValue(value, true);
  }

  _quant(v) {
    let r = Math.min(this.max, Math.max(this.min, v));
    if (this.step > 0) r = Math.round((r - this.min) / this.step) * this.step + this.min;
    return Math.min(this.max, Math.max(this.min, r));
  }

  _refresh() {
    const n = (this.value - this.min) / (this.max - this.min || 1);
    this.norm = Math.min(1, Math.max(0, n));
    const x = (this.norm - 0.5) * this.w;
    this.knob.position.x = x;
    const fw = Math.max(0.0001, this.norm * this.w);
    this.fill.scale.x = fw;
    this.fill.position.x = -this.w / 2 + fw / 2;
    this.fill.position.y = -0.012;
    this.knob.position.y = -0.012;
    this.title.setText(`${this.labelText}   ${this.format(this.value)}`);
  }

  /** Atualização externa (sincronia com o estado do app); ignorada durante o arrasto. */
  setValue(v, force = false) {
    if (this.dragging && !force) return;
    this.value = this._quant(v);
    this._refresh();
  }
  setLabel(t) { this.labelText = t; this._refresh(); }

  _setFromLocalX(x) {
    const n = Math.min(1, Math.max(0, x / this.w + 0.5));
    const v = this._quant(this.min + n * (this.max - this.min));
    if (v !== this.value) {
      this.value = v;
      this._refresh();
      if (this.ui) { this.ui.audio.tick(this.worldPos()); this.ui.haptic(this.owner, 0.15, 8); }
      if (this.onChange) this.onChange(v, this);
    }
  }

  poke(hand, t) {
    const near = Math.abs(t.x) <= this.w / 2 + 0.018 && Math.abs(t.y + 0.012) <= 0.032 && t.z > -0.004;
    if (this.dragging && this.owner === hand.side) {
      // arrasto por toque continua até afastar o dedo
      if (t.z > 0.045 || Math.abs(t.y + 0.012) > 0.07) return 0;
      this._setFromLocalX(t.x);
      return 1;
    }
    if (near && t.z < SURFACE + 0.010 && (!this.owner || this.owner === hand.side)) {
      this.owner = hand.side;
      this.dragging = true;
      this._setFromLocalX(t.x);
      return 1;
    }
    if (near) this.setHover(0.5);
    return 0;
  }

  grabTest(p) {
    const dx = p.x - this.knob.position.x, dy = p.y - this.knob.position.y, dz = p.z - this.knob.position.z;
    return Math.hypot(dx, dy, dz) * this.ws < 0.05 || (Math.abs(p.y + 0.012) < 0.03 && Math.abs(p.x) < this.w / 2 + 0.02 && p.z < 0.06 && p.z > -0.02);
  }
  beginDrag(hand, mode) { this.owner = hand.side; this.dragging = true; this._mode = mode; }
  drag(hand, mode, sys) {
    if (mode === 'ray') {
      const h = sys.rayInWidget(this, hand, 0.0085);
      if (h) this._setFromLocalX(h.x);
    } else {
      this._setFromLocalX(this.local(hand.pinchPoint, sys._v1).x);
    }
  }
  endDrag() { this.dragging = false; this.owner = null; }

  rayIntersect(oL, dL) {
    const h = this._rayPlane(oL, dL, 0.0085);
    if (!h || Math.abs(h.x) > this.w / 2 + 0.02 || Math.abs(h.y + 0.004) > 0.036) return null;
    return h;
  }
  rayPress(hand, hit, sys) {
    this.beginDrag(hand, 'ray');
    this._setFromLocalX(hit.x);
    sys.setGrab(hand.side, this, 'ray');
  }

  update(dt) {
    super.update(dt);
    const g = 0.7 + this.hover * 0.3 + (this.dragging ? 0.5 : 0);
    this.knob.material.color.copy(this.color).multiplyScalar(g);
    const s = 1 + (this.dragging ? 0.25 : this.hover * 0.12);
    this.knob.scale.setScalar(s);
  }
}

// ---------------------------------------------------------------------------------------------
// Giroscópio 4D (anel rotativo ao redor do pedestal)
// ---------------------------------------------------------------------------------------------
export class Gyroscope3D extends Widget {
  constructor({ radius = 0.42, color = PALETTE.cyan, label = 'XW', onChange = null, id = '' } = {}) {
    super(radius * 2, radius * 2);
    this.id = id;
    this.R = radius;
    this.grabbable = true;
    this.dragsOnPoke = true;
    this.onChange = onChange;
    this.color = new THREE.Color(color);
    this.angle = 0;            // rad
    this.dragging = false;
    this._off = 0;
    this._lastRaw = 0;

    this.spin = new THREE.Group();
    this.torusMat = new THREE.MeshBasicMaterial({ color: this.color, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false });
    const torus = new THREE.Mesh(new THREE.TorusGeometry(radius, 0.009, 10, 96), this.torusMat);
    torus.rotation.x = Math.PI / 2;
    this.spin.add(torus);
    // marcadores a cada 30° e uma "joia" de referência em 0°
    const tick = new THREE.BoxGeometry(0.006, 0.02, 0.02);
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      const m = new THREE.Mesh(tick, this.torusMat);
      m.position.set(Math.sin(a) * radius, 0, Math.cos(a) * radius);
      m.rotation.y = a;
      this.spin.add(m);
    }
    this.gem = new THREE.Mesh(new THREE.OctahedronGeometry(0.03, 0), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending }));
    this.gem.position.set(0, 0, radius);
    this.spin.add(this.gem);
    this.group.add(this.spin);

    this.label = new Label3D({ w: 0.2, h: 0.05, px: 70, text: label, texW: 256 });
    this.label.mesh.position.set(0, 0.07, radius + 0.05);
    this.group.add(this.label.mesh);
    this.labelBase = label;
  }

  setAngle(rad, force = false) {
    if (this.dragging && !force) return;
    this.angle = rad;
    this.spin.rotation.y = rad;
  }
  _deg() { return ((THREE.MathUtils.radToDeg(this.angle) % 360) + 360) % 360; }
  _apply(rawAngle) {
    const d = wrapAngleDelta(rawAngle - this._off - this.angle);
    this.angle += d;
    this.spin.rotation.y = this.angle;
    this.label.setText(`${this.labelBase}  ${Math.round(this._deg())}°`);
    if (this.ui) { this.ui.audio.tick(this.worldPos()); }
    if (this.onChange) this.onChange(this._deg(), this);
  }
  _near(p, tol) {
    const r = Math.hypot(p.x, p.z);
    return Math.abs(r - this.R) < tol && Math.abs(p.y) < tol * 1.2;
  }
  _beginAt(p, hand, mode) {
    this.owner = hand.side; this.dragging = true; this._mode = mode;
    this._off = ringAngle(p, { x: 0, y: 0, z: 0 }) - this.angle;
  }
  poke(hand, t) {
    if (this.dragging && this.owner === hand.side && this._mode === 'poke') {
      if (!this._near(t, 0.09)) return 0;
      this._apply(ringAngle(t, { x: 0, y: 0, z: 0 }));
      return 1;
    }
    if (this._near(t, 0.028) && !this.owner) {
      this._beginAt(t, hand, 'poke');
      return 1;
    }
    if (this._near(t, 0.07)) this.setHover(0.6);
    return 0;
  }
  grabTest(p) { return this._near(p, 0.06 / this.ws); }
  beginDrag(hand, mode) { this._beginAt(mode === 'ray' ? this._rayPt || hand.pinchPoint : this.local(hand.pinchPoint, new THREE.Vector3()), hand, mode); }
  drag(hand, mode, sys) {
    if (mode === 'ray') {
      const h = sys.rayInWidgetPlaneY(this, hand);
      if (h) this._apply(ringAngle(h, { x: 0, y: 0, z: 0 }));
    } else {
      this._apply(ringAngle(this.local(hand.pinchPoint, sys._v1), { x: 0, y: 0, z: 0 }));
    }
  }
  endDrag() { this.dragging = false; this.owner = null; }
  rayIntersect(oL, dL) {
    if (Math.abs(dL.y) < 1e-6) return null;
    const t = -oL.y / dL.y;
    if (t <= 0) return null;
    const x = oL.x + dL.x * t, z = oL.z + dL.z * t;
    if (Math.abs(Math.hypot(x, z) - this.R) > 0.07) return null;
    return { t, x, y: 0, z };
  }
  rayPress(hand, hit, sys) {
    this._rayPt = new THREE.Vector3(hit.x, 0, hit.z);
    this._beginAt(this._rayPt, hand, 'ray');
    sys.setGrab(hand.side, this, 'ray');
  }
  update(dt) {
    super.update(dt);
    this.torusMat.opacity = 0.5 + this.hover * 0.3 + (this.dragging ? 0.3 : 0);
    this.gem.rotation.y += dt * 2;
  }
}

// ---------------------------------------------------------------------------------------------
// Alça de eixo (scanner laser / plano de corte), filha do palco: o eixo é o do espaço local do palco
// ---------------------------------------------------------------------------------------------
export class AxisHandle3D extends Widget {
  /**
   * @param {{axis:'x'|'y', color:number, label:string, getValue:()=>number, getPosition:()=>THREE.Vector3,
   *          min:number, max:number, onDrag:(v:number)=>void, onRelease?:()=>void, radiusMeters?:number}} o
   */
  constructor({ axis = 'y', color = PALETTE.emerald, label = '', getPosition, min, max, onDrag, onRelease = null, radiusMeters = 0.035, id = '' }) {
    super(0.1, 0.1);
    this.id = id;
    this.axis = axis; this.min = min; this.max = max;
    this.getPosition = getPosition; this.onDrag = onDrag; this.onRelease = onRelease;
    this.radiusMeters = radiusMeters;
    this.grabbable = true; this.pokeable = false;
    this.color = new THREE.Color(color);
    this.dragging = false;
    this.mesh = new THREE.Mesh(
      new THREE.SphereGeometry(1, 20, 14),
      new THREE.MeshBasicMaterial({ color: this.color, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false })
    );
    this.halo = new THREE.Mesh(
      new THREE.TorusGeometry(1.7, 0.1, 8, 32),
      new THREE.MeshBasicMaterial({ color: this.color, transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false })
    );
    this.mesh.add(this.halo);
    this.group.add(this.mesh);
    this.label = new Label3D({ w: 0.26, h: 0.05, px: 66, text: label, texW: 256 });
    this.mesh.add(this.label.mesh);
    this.baseLabel = label;
  }
  _applyPose() {
    const p = this.getPosition();
    this.mesh.position.copy(p);
    const k = this.radiusMeters / (this.ws || 1);
    this.mesh.scale.setScalar(k);
    // o rótulo mantém tamanho físico independente da escala do palco
    this.label.mesh.scale.setScalar(1 / k);
    this.label.mesh.position.set(0, 2.5, 0);
  }
  grabTest(p) {
    return p.distanceTo(this.mesh.position) * this.ws < 0.075;
  }
  beginDrag(hand) { this.owner = hand.side; this.dragging = true; }
  drag(hand, mode, sys) {
    let pLocal;
    if (mode === 'ray') {
      const hit = sys.rayToHandlePlane(this, hand);
      if (!hit) return;
      pLocal = hit;
    } else pLocal = this.local(hand.pinchPoint, sys._v1);
    const v = this.axis === 'y' ? pLocal.y : pLocal.x;
    this.onDrag(Math.min(this.max, Math.max(this.min, v)));
  }
  endDrag() { this.dragging = false; this.owner = null; if (this.onRelease) this.onRelease(); }
  rayIntersect(oL, dL) {
    // esfera de seleção ampliada
    const c = this.mesh.position;
    const rr = (this.radiusMeters * 1.9) / (this.ws || 1);
    const ox = oL.x - c.x, oy = oL.y - c.y, oz = oL.z - c.z;
    const b = ox * dL.x + oy * dL.y + oz * dL.z;
    const cc = ox * ox + oy * oy + oz * oz - rr * rr;
    const disc = b * b - cc;
    if (disc < 0) return null;
    const t = -b - Math.sqrt(disc);
    if (t <= 0) return null;
    return { t, x: oL.x + dL.x * t, y: oL.y + dL.y * t, z: oL.z + dL.z * t };
  }
  rayPress(hand, hit, sys) { this.beginDrag(hand); sys.setGrab(hand.side, this, 'ray'); }
  update(dt) {
    super.update(dt);
    this._applyPose();
    this.mesh.material.opacity = 0.55 + this.hover * 0.3 + (this.dragging ? 0.35 : 0);
    this.halo.rotation.x += dt * 1.5;
    this.halo.rotation.y += dt * 0.9;
  }
}

// ---------------------------------------------------------------------------------------------
// Sistema de interação (poke + pinça próxima + raio)
// ---------------------------------------------------------------------------------------------
export class InteractionSystem {
  constructor({ hands, audio }) {
    this.hands = hands;
    this.audio = audio;
    this.widgets = [];
    this.grabs = { left: null, right: null };
    this._v1 = new THREE.Vector3();
    this._v2 = new THREE.Vector3();
    this._o = new THREE.Vector3();
    this._d = new THREE.Vector3();
    this._lastHover = { left: null, right: null };
  }
  register(w) { w.ui = this; this.widgets.push(w); return w; }
  registerAll(list) { list.forEach((w) => this.register(w)); }
  haptic(side, i, ms) { if (side) this.hands.haptic(side, i, ms); }
  setGrab(side, widget, mode) { this.grabs[side] = { widget, mode }; }

  _localRay(w, hand) {
    this._o.copy(hand.rayOrigin).applyMatrix4(w._inv);
    this._d.copy(hand.rayDir).transformDirection(w._inv);
    return [this._o, this._d];
  }
  /** raio da mão → plano z = zPlane do widget (coords locais) */
  rayInWidget(w, hand, zPlane) {
    const [o, d] = this._localRay(w, hand);
    return w._rayPlane(o, d, zPlane) || null;
  }
  /** raio da mão → plano y = 0 do widget */
  rayInWidgetPlaneY(w, hand) {
    const [o, d] = this._localRay(w, hand);
    if (Math.abs(d.y) < 1e-6) return null;
    const t = -o.y / d.y;
    if (t <= 0) return null;
    return { x: o.x + d.x * t, y: 0, z: o.z + d.z * t };
  }
  /** raio da mão → ponto mais próximo do eixo da alça (ponto no plano perpendicular ao raio que passa pela alça) */
  rayToHandlePlane(w, hand) {
    const [o, d] = this._localRay(w, hand);
    const c = w.mesh.position;
    const t = (c.x - o.x) * d.x + (c.y - o.y) * d.y + (c.z - o.z) * d.z;
    return new THREE.Vector3(o.x + d.x * t, o.y + d.y * t, o.z + d.z * t);
  }

  update(dt) {
    const shown = [];
    for (const w of this.widgets) {
      if (w.isShown()) { w.prepare(); shown.push(w); }
    }

    for (const side of ['left', 'right']) {
      const H = this.hands.hands[side];
      H.feedback.touch = 0; H.feedback.hover = 0; H.rayLength = 0; H.uiCaptured = false;
      const grab = this.grabs[side];

      if (!H.tracked) {
        if (grab) { grab.widget.endDrag(H); this.grabs[side] = null; }
        continue;
      }

      // 1) arrasto em andamento
      if (grab) {
        const w = grab.widget;
        let keep = false;
        if (!w.isShown()) keep = false;
        else if (grab.mode === 'poke') {
          w.prepare();
          const c = w.poke(H, w.local(H.tip, this._v1), dt);
          keep = c > 0; H.feedback.touch = c;
        } else {
          keep = H.pinch.down;
          if (keep) { w.prepare(); w.drag(H, grab.mode, this); H.feedback.hover = 1; }
        }
        H.uiCaptured = true;
        if (!keep) { w.endDrag(H); this.grabs[side] = null; }
        continue;
      }

      // 2) poke (ponta do indicador)
      let touch = 0, touched = null;
      for (const w of shown) {
        if (!w.pokeable || w.ignoreSide === side) continue;
        if (w.owner && w.owner !== side) continue;
        const c = w.poke(H, w.local(H.tip, this._v1), dt);
        if (c > touch) { touch = c; touched = w; }
        if (w.dragging && w.owner === side && w.dragsOnPoke) { this.grabs[side] = { widget: w, mode: 'poke' }; break; }
      }
      H.feedback.touch = touch;
      if (this.grabs[side]) { H.uiCaptured = true; continue; }
      if (touched) { H.uiCaptured = touch > 0.05; continue; }

      // 3) pinça próxima em um controle agarrável
      if (H.pinch.justDown) {
        for (const w of shown) {
          if (!w.grabbable || w.ignoreSide === side || (w.owner && w.owner !== side)) continue;
          if (w.grabTest(w.local(H.pinchPoint, this._v2))) {
            w.beginDrag(H, 'pinch');
            this.grabs[side] = { widget: w, mode: 'pinch' };
            H.uiCaptured = true;
            this.audio.press(w.worldPos());
            this.haptic(side, 0.4, 25);
            break;
          }
        }
        if (this.grabs[side]) continue;
      }

      // 4) raio de pinça à distância
      if (H.rayValid && !H.fist) {
        let bestW = null, bestHit = null, bestDist = Infinity;
        for (const w of shown) {
          if (w.ignoreSide === side || (w.owner && w.owner !== side)) continue;
          const [o, d] = this._localRay(w, H);
          const hit = w.rayIntersect(o, d);
          if (!hit) continue;
          const dist = hit.t * w.ws;
          if (dist > 0.12 && dist < bestDist) { bestDist = dist; bestW = w; bestHit = hit; }
        }
        if (bestW) {
          bestW.setHover(1);
          H.feedback.hover = 1;
          H.rayLength = bestDist;
          if (this._lastHover[side] !== bestW) { this.audio.hover(bestW.worldPos()); this._lastHover[side] = bestW; }
          if (H.pinch.justDown) { bestW.rayPress(H, bestHit, this); H.uiCaptured = true; }
        } else this._lastHover[side] = null;
      }
    }
    for (const w of this.widgets) w.update(dt);
  }

  releaseAll() {
    for (const side of ['left', 'right']) {
      const g = this.grabs[side];
      if (g) g.widget.endDrag(this.hands.hands[side]);
      this.grabs[side] = null;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Consoles arquitetônicos curvos (esquerdo: matemática/4D/cubo; direito: áudio/física/vídeo)
// ---------------------------------------------------------------------------------------------
const ROW0 = 1.215;
const ROW_STEP = 0.085;
const rowY = (r) => ROW0 - r * ROW_STEP; // aceita linhas fracionárias
const CONSOLE_R = 0.64;
const HEAD_TARGET = new THREE.Vector3(0, 1.4, 0.12);

export class DiegeticConsoles {
  /**
   * @param {{api:object, system:InteractionSystem, group:THREE.Group}} o
   * api: ponte com o app (ver WebXRDirector / main.js)
   */
  constructor({ api, system, group }) {
    this.api = api;
    this.system = system;
    this.group = group;
    this.pages = { left: {}, right: {} };
    this.syncables = [];
    this._syncTimer = 0;
    this.mode = 'power';
    this.refs = {};

    this.left = new THREE.Group(); this.left.name = 'V3-ConsoleLeft';
    this.right = new THREE.Group(); this.right.name = 'V3-ConsoleRight';
    this.group.add(this.left, this.right);
    this._buildPlinths();
    this._buildLeft();
    this._buildRight();
    this.setMode('power');
  }

  _buildPlinths() {
    const mat = new THREE.MeshStandardMaterial({ color: 0x070b14, roughness: 0.25, metalness: 0.75 });
    const trimMat = new THREE.MeshBasicMaterial({ color: PALETTE.cyan, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false });
    this.trimMat = trimMat;
    for (const side of [-1, 1]) {
      const g = side < 0 ? this.left : this.right;
      const c = side * 72 * Math.PI / 180;
      // coluna do pedestal
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.11, 0.62, 20), mat);
      col.position.set(Math.sin(c) * (CONSOLE_R + 0.03), 0.31, -Math.cos(c) * (CONSOLE_R + 0.03));
      g.add(col);
      // arcos luminosos (base e topo do painel curvo)
      for (const y of [0.735, 1.265]) {
        const arc = new THREE.Mesh(new THREE.TorusGeometry(CONSOLE_R, 0.004, 6, 48, 1.05), trimMat);
        arc.rotation.x = Math.PI / 2;
        arc.rotation.z = c - 0.525 - Math.PI / 2; // arco centrado no ângulo c (x = sin a, z = −cos a)
        arc.position.y = y;
        g.add(arc);
      }
      // casca escura curva atrás dos widgets
      const shell = new THREE.Mesh(
        new THREE.CylinderGeometry(CONSOLE_R + 0.04, CONSOLE_R + 0.04, 0.5, 40, 1, true, 0, 1.05),
        new THREE.MeshStandardMaterial({ color: 0x050811, roughness: 0.3, metalness: 0.6, transparent: true, opacity: 0.8, side: THREE.DoubleSide })
      );
      shell.position.y = 1.0;
      // CylinderGeometry: theta=0 em +Z; queremos o setor centrado em ângulo c (medido de −Z para +X)
      shell.rotation.y = Math.PI - c - 0.525;
      g.add(shell);
    }
  }

  /** posiciona um widget na superfície curva: u = metros ao longo do arco, row = 0..5 */
  _place(w, side, u, row, page) {
    const c = (side === 'left' ? -72 : 72) * Math.PI / 180;
    const a = c + u / CONSOLE_R;
    w.group.position.set(Math.sin(a) * CONSOLE_R, rowY(row), -Math.cos(a) * CONSOLE_R);
    w.group.lookAt(HEAD_TARGET);
    const root = side === 'left' ? this.left : this.right;
    this._pageGroup(side, page, root).add(w.group);
    this.system.register(w);
    return w;
  }
  _pageGroup(side, page, root) {
    if (!this.pages[side][page]) {
      const g = new THREE.Group(); g.name = `page-${side}-${page}`;
      root.add(g);
      this.pages[side][page] = g;
    }
    return this.pages[side][page];
  }
  _btn(side, page, u, row, o) { return this._place(new Button3D(o), side, u, row, page); }
  _sld(side, page, u, row, o) { return this._place(new Slider3D(o), side, u, row, page); }
  _lbl(side, page, u, row, o) {
    const l = new Label3D(o);
    const holder = new Widget(o.w || 0.2, o.h || 0.05);
    holder.pokeable = false;
    holder.group.add(l.mesh);
    holder.label = l;
    this._place(holder, side, u, row, page);
    return l;
  }

  // ------------------------------------------------------------------ console esquerdo
  _buildLeft() {
    const A = this.api, S = 'left';
    const R = this.refs;

    // ---------- página POWER (expoente)
    R.baseLabel = this._lbl(S, 'power', -0.165, 0, { w: 0.1, h: 0.05, px: 70, text: 'Base 3' });
    this._btn(S, 'power', -0.24, 0, { label: '−', w: 0.055, h: 0.05, px: 120, color: PALETTE.slate, onPress: () => A.setBase(A.getParams().base - 1) });
    this._btn(S, 'power', -0.09, 0, { label: '+', w: 0.055, h: 0.05, px: 120, color: PALETTE.cyan, onPress: () => A.setBase(A.getParams().base + 1) });
    R.expLabel = this._lbl(S, 'power', 0.105, 0, { w: 0.1, h: 0.05, px: 70, text: 'Exp 3' });
    this._btn(S, 'power', 0.03, 0, { label: '−', w: 0.055, h: 0.05, px: 120, color: PALETTE.slate, onPress: () => A.setExp(A.getParams().exp - 1) });
    this._btn(S, 'power', 0.18, 0, { label: '+', w: 0.055, h: 0.05, px: 120, color: PALETTE.purple, onPress: () => A.setExp(A.getParams().exp + 1) });

    R.gap = this._sld(S, 'power', -0.13, 1, { label: 'Espaçamento', min: 0, max: 0.28, step: 0.01, value: 0.06, w: 0.23, color: PALETTE.cyan, onChange: (v) => A.setGap(v) });
    R.explode = this._sld(S, 'power', 0.135, 1, { label: 'Explosão', min: 0, max: 1.5, step: 0.02, value: 0, w: 0.23, color: PALETTE.amber, onChange: (v) => A.setExplode(v) });
    R.slice = this._sld(S, 'power', -0.13, 2, { label: 'Corte Raio-X', min: 0, max: 1, step: 0.01, value: 1, w: 0.23, color: PALETTE.emerald, onChange: (v) => A.setSlice(v) });
    R.budget = this._sld(S, 'power', 0.135, 2, { label: 'Limite GPU', min: 1000, max: 45000, step: 1000, value: 12000, w: 0.23, color: PALETTE.rose, format: (v) => `${Math.round(v / 1000)}k`, onChange: (v) => A.setBudget(v) });
    R.xw = this._sld(S, 'power', -0.13, 3, { label: 'Rotação 4D XW', min: 0, max: 360, step: 1, value: 0, w: 0.23, color: PALETTE.cyan, format: (v) => `${Math.round(v)}°`, onChange: (v) => A.setXW(v) });
    R.yw = this._sld(S, 'power', 0.135, 3, { label: 'Rotação 4D YW', min: 0, max: 360, step: 1, value: 0, w: 0.23, color: PALETTE.purple, format: (v) => `${Math.round(v)}°`, onChange: (v) => A.setYW(v) });

    R.filters = {};
    [['all', 'Todos', -0.165], ['shell', 'Casca', -0.055], ['primes', 'Primos', 0.055], ['menger', 'Menger', 0.165]].forEach(([id, txt, u]) => {
      R.filters[id] = this._btn(S, 'power', u, 4, { label: txt, w: 0.098, h: 0.05, px: 62, color: PALETTE.violet, toggle: false, onPress: () => A.setFilter(id) });
    });
    R.spin4D = this._btn(S, 'power', -0.15, 5, { label: 'Auto 4D', w: 0.13, h: 0.05, px: 60, color: PALETTE.purple, toggle: true, onPress: () => A.toggleSpin4D() });
    R.zcurve = this._btn(S, 'power', 0.0, 5, { label: 'Curva Z', w: 0.13, h: 0.05, px: 60, color: PALETTE.cyan, toggle: true, onPress: () => A.toggleZCurve() });
    R.cubes = this._btn(S, 'power', 0.15, 5, { label: 'Ocultar', w: 0.13, h: 0.05, px: 60, color: PALETTE.slate, toggle: true, onPress: () => A.toggleCubes() });

    // ---------- página RUBIKS
    R.rbOrder = this._lbl(S, 'rubiks', -0.14, 0, { w: 0.2, h: 0.055, px: 66, text: 'Ordem 3×3×3' });
    this._btn(S, 'rubiks', -0.255, 0, { label: '−', w: 0.055, h: 0.05, px: 120, color: PALETTE.slate, onPress: () => A.setBase(A.getParams().base - 1) });
    this._btn(S, 'rubiks', -0.025, 0, { label: '+', w: 0.055, h: 0.05, px: 120, color: PALETTE.emerald, onPress: () => A.setBase(A.getParams().base + 1) });
    R.rbGap = this._sld(S, 'rubiks', 0.17, 0, { label: 'Espaçamento', min: 0, max: 0.25, step: 0.01, value: 0.06, w: 0.2, color: PALETTE.cyan, onChange: (v) => A.setGap(v) });
    this._btn(S, 'rubiks', -0.165, 1, { label: 'Embaralhar', w: 0.098, h: 0.05, px: 52, color: PALETTE.amber, onPress: () => A.rubiks.scramble() });
    this._btn(S, 'rubiks', -0.055, 1, { label: 'Resolver', w: 0.098, h: 0.05, px: 56, color: PALETTE.emerald, onPress: () => A.rubiks.autoSolve() });
    this._btn(S, 'rubiks', 0.055, 1, { label: 'Desfazer', w: 0.098, h: 0.05, px: 56, color: PALETTE.cyan, onPress: () => A.rubiks.undo() });
    this._btn(S, 'rubiks', 0.165, 1, { label: 'Resetar', w: 0.098, h: 0.05, px: 56, color: PALETTE.rose, onPress: () => A.rubiks.reset() });
    R.rbSpeed = this._btn(S, 'rubiks', -0.12, 2, { label: 'Velocidade', w: 0.2, h: 0.05, px: 52, color: PALETTE.violet, onPress: () => A.rubiks.cycleSpeed() });
    R.rbSound = this._btn(S, 'rubiks', 0.07, 2, { label: 'Som mecânico', w: 0.16, h: 0.05, px: 48, color: PALETTE.cyan, toggle: true, onPress: () => A.rubiks.toggleSound() });
    R.rbStatus = this._lbl(S, 'rubiks', -0.0, 3.5 - 0.0, { w: 0.5, h: 0.14, px: 54, text: '', lines: 3 });
    this._lbl(S, 'rubiks', 0, 5, { w: 0.5, h: 0.05, px: 38, text: 'Pince um cubinho e arraste para girar a camada', color: '#94a3b8', weight: 500 });

    // ---------- página VIDEO
    R.vdBase = this._lbl(S, 'video', -0.12, 0, { w: 0.2, h: 0.05, px: 62, text: 'Base 3' });
    this._btn(S, 'video', -0.24, 0, { label: '−', w: 0.055, h: 0.05, px: 120, color: PALETTE.slate, onPress: () => A.video.setRes(-1, 0) });
    this._btn(S, 'video', 0.0, 0, { label: '+', w: 0.055, h: 0.05, px: 120, color: PALETTE.cyan, onPress: () => A.video.setRes(1, 0) });
    R.vdExp = this._lbl(S, 'video', 0.19, 0, { w: 0.2, h: 0.05, px: 62, text: 'Exp 8' });
    this._btn(S, 'video', 0.09, 0, { label: '−', w: 0.055, h: 0.05, px: 120, color: PALETTE.slate, onPress: () => A.video.setRes(0, -1) });
    this._btn(S, 'video', 0.285, 0, { label: '+', w: 0.055, h: 0.05, px: 120, color: PALETTE.purple, onPress: () => A.video.setRes(0, 1) });
    R.vdRes = this._lbl(S, 'video', 0, 1, { w: 0.5, h: 0.05, px: 56, text: '' });
    R.vdStage = this._btn(S, 'video', -0.12, 2, { label: 'Palco', w: 0.22, h: 0.055, px: 52, color: PALETTE.violet, onPress: () => A.video.cycleStage() });
    R.vdColor = this._btn(S, 'video', 0.12, 2, { label: 'Cor', w: 0.22, h: 0.055, px: 52, color: PALETTE.rose, onPress: () => A.video.cycleColor() });
    R.vdRelief = this._sld(S, 'video', 0, 3, { label: 'Relevo', min: 0, max: 2, step: 0.05, value: 1, w: 0.3, color: PALETTE.amber, onChange: (v) => A.video.setRelief(v) });
    this._lbl(S, 'video', 0, 5, { w: 0.5, h: 0.08, px: 36, text: 'Carregue um MP4 no desktop antes de entrar\n(no VR roda a demonstração ou o vídeo já aberto)', color: '#94a3b8', weight: 500 });

    // ---------- página CINEMA
    this._btn(S, 'cinema', -0.15, 1, { label: 'Anterior', w: 0.13, h: 0.055, px: 54, color: PALETTE.slate, onPress: () => A.cinema.prev() });
    R.cmPause = this._btn(S, 'cinema', 0.0, 1, { label: 'Pausar', w: 0.13, h: 0.055, px: 54, color: PALETTE.amber, onPress: () => A.cinema.pause() });
    this._btn(S, 'cinema', 0.15, 1, { label: 'Próxima', w: 0.13, h: 0.055, px: 54, color: PALETTE.cyan, onPress: () => A.cinema.next() });
    R.cmInfo = this._lbl(S, 'cinema', 0, 2.4, { w: 0.5, h: 0.1, px: 46, text: 'Modo Cinema em VR\nA câmera não se move: o palco gira suavemente', color: '#cbd5e1', weight: 500 });
  }

  // ------------------------------------------------------------------ console direito
  _buildRight() {
    const A = this.api, S = 'right';
    const R = this.refs;
    const COMMON = 'common';

    R.prev = this._btn(S, COMMON, -0.23, 0, { label: '⏮', w: 0.06, h: 0.05, px: 100, color: PALETTE.slate, onPress: () => A.audio.prev() });
    R.play = this._btn(S, COMMON, -0.15, 0, { label: '▶', w: 0.09, h: 0.05, px: 100, color: PALETTE.emerald, onPress: () => A.audio.toggle() });
    R.next = this._btn(S, COMMON, -0.07, 0, { label: '⏭', w: 0.06, h: 0.05, px: 100, color: PALETTE.slate, onPress: () => A.audio.next() });
    R.vol = this._sld(S, COMMON, 0.15, 0, { label: 'Volume', min: 0, max: 1, step: 0.02, value: 0.45, w: 0.22, color: PALETTE.emerald, onChange: (v) => A.audio.setVolume(v) });
    R.track = this._lbl(S, COMMON, 0, 1, { w: 0.52, h: 0.055, px: 52, text: '—' });
    R.tuning = this._btn(S, COMMON, -0.15, 2, { label: 'Afinação', w: 0.2, h: 0.05, px: 50, color: PALETTE.violet, onPress: () => A.cycleTuning() });
    R.spatial = this._btn(S, COMMON, 0.09, 2, { label: 'Áudio 3D', w: 0.16, h: 0.05, px: 54, color: PALETTE.cyan, toggle: true, onPress: () => A.toggleSpatial() });

    // física + scanner (modos power e cinema)
    R.scanner = this._btn(S, 'physics', -0.17, 3, { label: 'Scanner', w: 0.12, h: 0.05, px: 56, color: PALETTE.emerald, toggle: true, onPress: () => A.toggleScanner() });
    R.gravity = this._btn(S, 'physics', -0.04, 3, { label: 'Gravidade', w: 0.12, h: 0.05, px: 52, color: PALETTE.amber, toggle: true, onPress: () => A.physics.toggle() });
    R.boom = this._btn(S, 'physics', 0.09, 3, { label: 'BOOM', w: 0.11, h: 0.05, px: 66, color: PALETTE.red, onPress: () => A.physics.boom() });
    R.rewind = this._btn(S, 'physics', 0.21, 3, { label: 'Rewind', w: 0.11, h: 0.05, px: 56, color: PALETTE.violet, onPress: () => A.physics.rewind() });
    this._lbl(S, 'physics', 0, 4.1, { w: 0.5, h: 0.045, px: 36, text: 'BOOM: abra as duas mãos rápido • Rewind: feche os dois punhos', color: '#94a3b8', weight: 500 });

    // vídeo
    R.vdPlay = this._btn(S, 'video', -0.17, 3, { label: '▶', w: 0.1, h: 0.055, px: 100, color: PALETTE.emerald, onPress: () => A.video.toggle() });
    this._btn(S, 'video', -0.06, 3, { label: '−10s', w: 0.09, h: 0.055, px: 60, color: PALETTE.slate, onPress: () => A.video.seekBy(-10) });
    this._btn(S, 'video', 0.04, 3, { label: '+10s', w: 0.09, h: 0.055, px: 60, color: PALETTE.slate, onPress: () => A.video.seekBy(10) });
    R.vdMute = this._btn(S, 'video', 0.16, 3, { label: 'Mudo', w: 0.1, h: 0.055, px: 56, color: PALETTE.cyan, toggle: true, onPress: () => A.video.toggleMute() });
    R.vdSeek = this._sld(S, 'video', 0, 4, { label: '0:00 / 0:00', min: 0, max: 100, step: 0, value: 0, w: 0.48, color: PALETTE.rose, format: () => '', onChange: (v) => A.video.seekTo(v) });
    R.vdTitle = this._lbl(S, 'video', 0, 5, { w: 0.5, h: 0.05, px: 44, text: '', color: '#94a3b8', weight: 500 });
  }

  // ------------------------------------------------------------------ modos e sincronia
  setMode(mode) {
    this.mode = mode;
    const L = this.pages.left, Rr = this.pages.right;
    for (const k of Object.keys(L)) L[k].visible = (k === mode);
    for (const k of Object.keys(Rr)) {
      if (k === 'common') Rr[k].visible = true;
      else if (k === 'physics') Rr[k].visible = (mode === 'power' || mode === 'cinema');
      else if (k === 'video') Rr[k].visible = (mode === 'video');
      else Rr[k].visible = false;
    }
  }

  /** Lê o estado do app e atualiza rótulos/sliders (≈ 8×/s). */
  sync(dt) {
    this._syncTimer -= dt;
    if (this._syncTimer > 0) return;
    this._syncTimer = 0.12;
    const A = this.api, R = this.refs;
    const P = A.getParams();
    const au = A.audio.state();

    R.play.setLabel(au.playing ? '⏸' : '▶');
    R.play.setLatched(au.playing);
    R.track.setText(au.title ? `${au.title}` : '—');
    R.vol.setValue(au.volume);
    R.spatial.setLatched(P.spatial);
    R.tuning.setLabel(`Afinação: ${P.tuningLabel}`);

    if (this.mode === 'power' || this.mode === 'cinema') {
      R.scanner.setLatched(P.scanner);
      R.gravity.setLatched(P.physicsActive);
      R.rewind.setEnabled(P.physicsActive);
    }
    if (this.mode === 'power') {
      R.baseLabel.setText(`Base ${P.base}`);
      R.expLabel.setText(`Exp ${P.exp}`);
      R.gap.setValue(P.gap); R.explode.setValue(P.explode); R.slice.setValue(P.slice);
      R.budget.setValue(P.budget); R.xw.setValue(P.xw); R.yw.setValue(P.yw);
      for (const id of Object.keys(R.filters)) R.filters[id].setLatched(P.filter === id);
      R.spin4D.setLatched(P.spin4D);
      R.zcurve.setLatched(P.zCurve);
      R.cubes.setLatched(!P.cubesVisible);
      R.cubes.setLabel(P.cubesVisible ? 'Ocultar' : 'Mostrar');
    } else if (this.mode === 'rubiks') {
      const rb = A.rubiks.status();
      R.rbOrder.setText(`Ordem ${rb.order}×${rb.order}×${rb.order}`);
      R.rbGap.setValue(P.gap);
      const state = rb.scrambling ? 'Embaralhando…' : rb.solving ? `Auto-resolvendo ${Math.round(rb.solveProgress * 100)}%` : rb.solved ? '✓ Resolvido' : `Embaralhado (${rb.historyLength} passos)`;
      const t = rb.elapsed;
      const mm = String(Math.floor(t / 60)).padStart(2, '0');
      const ss = (t % 60).toFixed(1).padStart(4, '0');
      R.rbStatus.setText(`${state}\nMovimentos: ${rb.moves}   Tempo: ${mm}:${ss}\nVelocidade: ${rb.speedLabel}`);
      R.rbSound.setLatched(rb.sound);
    } else if (this.mode === 'video') {
      const v = A.video.state();
      R.vdBase.setText(`Base ${v.base}`);
      R.vdExp.setText(`Exp ${v.exp}`);
      R.vdRes.setText(`${v.base}^${v.exp} = ${v.voxels.toLocaleString('pt-BR')} voxels${v.capped ? ' (limitado)' : ''}`);
      R.vdStage.setLabel(`Palco: ${v.stageLabel}`);
      R.vdColor.setLabel(`Cor: ${v.colorLabel}`);
      R.vdPlay.setLabel(v.paused ? '▶' : '⏸');
      R.vdPlay.setLatched(!v.paused);
      R.vdMute.setLatched(v.muted);
      R.vdTitle.setText(v.title);
      const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
      R.vdSeek.max = Math.max(1, v.duration);
      R.vdSeek.setValue(v.time);
      R.vdSeek.setLabel(`${fmt(v.time)} / ${fmt(v.duration)}`);
    } else if (this.mode === 'cinema') {
      const c = A.cinema.state();
      R.cmPause.setLabel(c.paused ? 'Retomar' : 'Pausar');
    }
  }

  dispose() {
    this.group.remove(this.left, this.right);
  }
}

// ---------------------------------------------------------------------------------------------
// Menu holográfico radial na palma esquerda
// ---------------------------------------------------------------------------------------------
export class PalmMenu {
  /**
   * @param {{system:InteractionSystem, group:THREE.Group, items:Array<{id:string,label:string,color?:number,toggle?:boolean,onPress:Function}>}} o
   */
  constructor({ system, group, items }) {
    this.system = system;
    this.root = new THREE.Group();
    this.root.name = 'V3-PalmMenu';
    this.root.visible = false;
    group.add(this.root);
    this.buttons = {};
    this.shown = 0;       // 0..1 animação
    this.wantShown = false;
    this._onTimer = 0; this._offTimer = 0;
    this._pos = new THREE.Vector3();
    this._quat = new THREE.Quaternion();
    this._init = false;
    this._x = new THREE.Vector3(); this._y = new THREE.Vector3(); this._z = new THREE.Vector3();
    this._m = new THREE.Matrix4();
    this._toggleLatch = false;

    const R = 0.066;
    // disco holográfico de base + anel
    this.disc = new THREE.Mesh(
      new THREE.CircleGeometry(R + 0.03, 48),
      new THREE.MeshBasicMaterial({ color: 0x0b1a33, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide })
    );
    this.disc.position.z = -0.004;
    this.rim = new THREE.Mesh(
      new THREE.TorusGeometry(R + 0.03, 0.0016, 6, 64),
      new THREE.MeshBasicMaterial({ color: PALETTE.cyan, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false })
    );
    this.root.add(this.disc, this.rim);

    this.center = new Label3D({ w: 0.075, h: 0.04, px: 64, text: '', texW: 256 });
    this.center.mesh.position.z = 0.002;
    this.root.add(this.center.mesh);

    const n = items.length;
    items.forEach((it, i) => {
      const a = (i / n) * Math.PI * 2;
      const b = new Button3D({ label: it.label, w: 0.04, h: 0.04, shape: 'round', color: it.color || PALETTE.cyan, toggle: Boolean(it.toggle), px: 40, id: it.id, onPress: it.onPress });
      b.group.position.set(Math.sin(a) * R, Math.cos(a) * R, 0);
      b.ignoreSide = 'left';
      this.root.add(b.group);
      system.register(b);
      this.buttons[it.id] = b;
    });
  }

  setLabel(t) { this.center.setText(t); }

  /** @param {HandState} H mão esquerda; head = posição da cabeça (mundo) */
  update(H, head, dt, menuToggleEdge = false) {
    let want = false;
    if (H && H.tracked && H.isHand) {
      want = !H.fist && !H.pinch.down && palmFacesHead(H.palmPos, H.palmNormal, head, 0.55);
    } else if (H && H.tracked && H.isController) {
      if (menuToggleEdge) this._toggleLatch = !this._toggleLatch;
      want = this._toggleLatch;
    }
    if (want) { this._onTimer += dt; this._offTimer = 0; } else { this._offTimer += dt; this._onTimer = 0; }
    if (!this.wantShown && this._onTimer > 0.15) this.wantShown = true;
    if (this.wantShown && this._offTimer > 0.25) this.wantShown = false;

    this.shown += ((this.wantShown ? 1 : 0) - this.shown) * (1 - Math.exp(-14 * dt));
    const vis = this.shown > 0.02 && H && H.tracked;
    this.root.visible = Boolean(vis);
    if (!vis) { this._init = false; return; }

    // pose: z = normal da palma (rumo ao rosto), y = direção pulso→dedos projetada
    let z = this._z, y = this._y, x = this._x;
    const pos = this._pos.copy(H.palmPos);
    if (H.isHand) {
      z.copy(H.palmNormal);
      pos.addScaledVector(z, 0.085);
    } else {
      z.copy(head).sub(pos).normalize();
      pos.y += 0.13;
    }
    y.copy(H.isHand ? H.palmUp : new THREE.Vector3(0, 1, 0));
    y.addScaledVector(z, -y.dot(z)).normalize();
    x.crossVectors(y, z).normalize();
    this._m.makeBasis(x, y, z);
    const q = new THREE.Quaternion().setFromRotationMatrix(this._m);
    if (!this._init) { this.root.position.copy(pos); this.root.quaternion.copy(q); this._init = true; }
    else {
      const k = 1 - Math.exp(-24 * dt);
      this.root.position.lerp(pos, k);
      this.root.quaternion.slerp(q, k);
    }
    const s = 0.4 + 0.6 * this.shown;
    this.root.scale.setScalar(s);
    this.rim.rotation.z += dt * 0.4;
  }
}

// ---------------------------------------------------------------------------------------------
// Cartão de curiosidade do Modo Cinema (substitui o pop-up HTML)
// ---------------------------------------------------------------------------------------------
export class CinemaCard3D {
  constructor() {
    this.group = new THREE.Group();
    this.group.visible = false;
    const W = 1024, H = 600;
    const c = makeCanvasTexture(W, H);
    this.c = c; this.W = W; this.H = H;
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.96, 0.5625), new THREE.MeshBasicMaterial({ map: c.tex, transparent: true, depthWrite: false, toneMapped: false }));
    this.barBg = new THREE.Mesh(new THREE.PlaneGeometry(0.96, 0.012), new THREE.MeshBasicMaterial({ color: 0x16233f }));
    this.barBg.position.set(0, -0.2925, 0.001);
    this.bar = new THREE.Mesh(new THREE.PlaneGeometry(0.96, 0.012), new THREE.MeshBasicMaterial({ color: PALETTE.cyan }));
    this.bar.position.set(0, -0.2925, 0.002);
    this.group.add(this.mesh, this.barBg, this.bar);
    this._cur = null;
    this.setProgress(0);
  }
  setCuriosity(cu, counter = '') {
    this._cur = cu;
    const { ctx, W, H } = this.c;
    ctx.clearRect(0, 0, W, H);
    const grd = ctx.createLinearGradient(0, 0, W, H);
    grd.addColorStop(0, 'rgba(8,14,30,0.92)'); grd.addColorStop(1, 'rgba(20,12,44,0.92)');
    ctx.fillStyle = grd;
    ctx.beginPath(); ctx.roundRect(8, 8, W - 16, H - 16, 36); ctx.fill();
    ctx.strokeStyle = 'rgba(56,189,248,0.7)'; ctx.lineWidth = 4; ctx.stroke();
    if (!cu) { this.c.tex.needsUpdate = true; return; }
    ctx.textBaseline = 'top'; ctx.textAlign = 'left';
    ctx.fillStyle = '#7dd3fc'; ctx.font = `600 30px ${FONT}`;
    ctx.fillText(cu.category || '', 48, 40);
    ctx.textAlign = 'right'; ctx.fillStyle = '#c084fc'; ctx.font = `700 44px ${FONT}`;
    ctx.fillText(cu.formula || '', W - 48, 34);
    ctx.textAlign = 'left'; ctx.fillStyle = '#f8fafc'; ctx.font = `700 56px ${FONT}`;
    let ty = 100;
    wrapLines(ctx, cu.title || '', W - 96).forEach((l) => { ctx.fillText(l, 48, ty); ty += 64; });
    ctx.fillStyle = '#cbd5e1'; ctx.font = `500 34px ${FONT}`;
    ty += 10;
    wrapLines(ctx, cu.text || '', W - 96).slice(0, 6).forEach((l) => { ctx.fillText(l, 48, ty); ty += 44; });
    ctx.fillStyle = '#34d399'; ctx.font = `600 30px ${FONT}`;
    ty = Math.max(ty + 10, H - 150);
    wrapLines(ctx, `Na simulação agora: ${cu.visualCue || ''}`, W - 96).slice(0, 2).forEach((l) => { ctx.fillText(l, 48, ty); ty += 38; });
    ctx.fillStyle = '#64748b'; ctx.font = `500 26px ${FONT}`; ctx.textAlign = 'right';
    ctx.fillText(counter, W - 48, H - 50);
    this.c.tex.needsUpdate = true;
  }
  setProgress(p) {
    const k = Math.min(1, Math.max(0.0001, p));
    this.bar.scale.x = k;
    this.bar.position.x = -0.48 + 0.48 * k;
  }
}
