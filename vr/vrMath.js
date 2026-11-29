/**
 * V3 — Matemática pura (sem three.js) dos gestos e da manipulação bimanual do palco em VR.
 * Vetores = {x,y,z}; quaternions = {x,y,z,w}. Mantida isolada para ser testável em Node.
 */

export const v3 = {
  sub: (a, b) => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }),
  add: (a, b) => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z }),
  scale: (a, s) => ({ x: a.x * s, y: a.y * s, z: a.z * s }),
  dot: (a, b) => a.x * b.x + a.y * b.y + a.z * b.z,
  cross: (a, b) => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x }),
  len: (a) => Math.hypot(a.x, a.y, a.z),
  dist: (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z),
  norm: (a) => { const l = Math.hypot(a.x, a.y, a.z) || 1; return { x: a.x / l, y: a.y / l, z: a.z / l }; },
  lerp: (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t }),
  mid: (a, b) => ({ x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5, z: (a.z + b.z) * 0.5 })
};

export const q4 = {
  identity: () => ({ x: 0, y: 0, z: 0, w: 1 }),
  mul(a, b) {
    return {
      x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
      y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
      z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
      w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z
    };
  },
  inv: (a) => ({ x: -a.x, y: -a.y, z: -a.z, w: a.w }),
  norm(a) { const l = Math.hypot(a.x, a.y, a.z, a.w) || 1; return { x: a.x / l, y: a.y / l, z: a.z / l, w: a.w / l }; },
  rotate(q, v) {
    // v' = q * v * q^-1
    const t = v3.scale(v3.cross({ x: q.x, y: q.y, z: q.z }, v), 2);
    const c = v3.cross({ x: q.x, y: q.y, z: q.z }, t);
    return { x: v.x + q.w * t.x + c.x, y: v.y + q.w * t.y + c.y, z: v.z + q.w * t.z + c.z };
  },
  fromAxisAngle(axis, ang) {
    const a = v3.norm(axis);
    const s = Math.sin(ang * 0.5);
    return { x: a.x * s, y: a.y * s, z: a.z * s, w: Math.cos(ang * 0.5) };
  },
  fromUnitVectors(a, b) {
    const d = v3.dot(a, b);
    if (d < -0.999999) {
      // antiparalelos: eixo qualquer perpendicular
      let axis = v3.cross({ x: 1, y: 0, z: 0 }, a);
      if (v3.len(axis) < 1e-6) axis = v3.cross({ x: 0, y: 1, z: 0 }, a);
      return q4.fromAxisAngle(axis, Math.PI);
    }
    const c = v3.cross(a, b);
    return q4.norm({ x: c.x, y: c.y, z: c.z, w: 1 + d });
  },
  /** nlerp (curto caminho) — suficiente para suavização de pose por quadro */
  nlerp(a, b, t) {
    const d = a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w;
    const s = d < 0 ? -1 : 1;
    return q4.norm({
      x: a.x + (b.x * s - a.x) * t, y: a.y + (b.y * s - a.y) * t,
      z: a.z + (b.z * s - a.z) * t, w: a.w + (b.w * s - a.w) * t
    });
  },
  /** componente de guinada (rotação em torno de +Y) */
  yawOnly(q) {
    const f = q4.rotate(q, { x: 0, y: 0, z: -1 });
    const yaw = Math.atan2(-f.x, -f.z);
    return q4.fromAxisAngle({ x: 0, y: 1, z: 0 }, yaw);
  }
};

/** Pinça com histerese: fecha abaixo de `engage`, só reabre acima de `release`. */
export class PinchTracker {
  constructor({ engage = 0.022, release = 0.040 } = {}) {
    this.engage = engage;
    this.release = release;
    this.down = false;
    this.justDown = false;
    this.justUp = false;
    this.strength = 0;
    this.distance = Infinity;
  }
  update(distance, valid = true) {
    this.justDown = false;
    this.justUp = false;
    if (!valid) {
      if (this.down) this.justUp = true;
      this.down = false;
      this.strength = 0;
      this.distance = Infinity;
      return this;
    }
    this.distance = distance;
    this.strength = Math.min(1, Math.max(0, (this.release - distance) / (this.release - this.engage)));
    if (!this.down && distance < this.engage) { this.down = true; this.justDown = true; }
    else if (this.down && distance > this.release) { this.down = false; this.justUp = true; }
    return this;
  }
}

/**
 * Razão de extensão de um dedo = |ponta − pulso| / |articulação da base (MCP) − pulso|.
 * Estendido ≈ 2.0; curvado em punho ≈ 0.6–1.0.
 */
export function fingerExtensionRatio(wrist, knuckle, tip) {
  const base = v3.dist(knuckle, wrist) || 1e-6;
  return v3.dist(tip, wrist) / base;
}

export const FINGER_OPEN_RATIO = 1.65;
export const FINGER_CURL_RATIO = 1.25;

/** @param {number[]} ratios razões de [indicador, médio, anelar, mínimo] */
export function classifyHandPose(ratios) {
  const open = ratios.every((r) => r > FINGER_OPEN_RATIO);
  const fist = ratios.every((r) => r < FINGER_CURL_RATIO);
  return { open, fist };
}

/** Normal da palma (apontando para fora da palma). side = 'left' | 'right'. */
export function palmNormalFromJoints(wrist, indexMeta, pinkyMeta, side) {
  const a = v3.sub(indexMeta, wrist);
  const b = v3.sub(pinkyMeta, wrist);
  const n = v3.norm(v3.cross(a, b));
  return side === 'left' ? v3.scale(n, -1) : n;
}

/**
 * Detector do gesto "BOOM": as duas mãos abertas, partindo juntas (centro) e se afastando
 * rapidamente. Mantém um histórico curto da separação entre os pulsos.
 */
export class BoomDetector {
  constructor({ window = 0.28, startMax = 0.38, gain = 0.32, minSpeed = 1.5, cooldown = 1.4, maxStep = 0.16 } = {}) {
    this.maxStep = maxStep; // salto máximo de separação entre quadros; acima disso é glitch de rastreamento, não gesto
    this.window = window;
    this.startMax = startMax;
    this.gain = gain;
    this.minSpeed = minSpeed;
    this.cooldown = cooldown;
    this.hist = [];
    this.lastFire = -Infinity;
  }
  reset() { this.hist.length = 0; }
  /** @returns {null|{separation:number, speed:number}} */
  update(t, leftWrist, rightWrist, bothOpen) {
    if (!bothOpen || !leftWrist || !rightWrist) { this.hist.length = 0; return null; }
    const sep = v3.dist(leftWrist, rightWrist);
    const prev = this.hist[this.hist.length - 1];
    if (prev && Math.abs(sep - prev.sep) > this.maxStep) this.hist.length = 0; // reaquisição/teleporte: descarta histórico
    this.hist.push({ t, sep });
    while (this.hist.length > 1 && t - this.hist[0].t > this.window) this.hist.shift();
    if (t - this.lastFire < this.cooldown || this.hist.length < 3) return null;
    let minSep = Infinity, minT = t;
    for (const h of this.hist) if (h.sep < minSep) { minSep = h.sep; minT = h.t; }
    const gain = sep - minSep;
    const dt = Math.max(1e-3, t - minT);
    const speed = gain / dt;
    if (minSep < this.startMax && gain > this.gain && speed > this.minSpeed) {
      this.lastFire = t;
      this.hist.length = 0;
      return { separation: sep, speed };
    }
    return null;
  }
}

/** Acumula tempo com a condição verdadeira; dispara uma vez ao atingir `hold`. */
export class HoldTimer {
  constructor(hold = 0.6, cooldown = 1.5) { this.hold = hold; this.cooldown = cooldown; this.t = 0; this.cd = 0; }
  update(dt, cond) {
    this.cd = Math.max(0, this.cd - dt);
    if (!cond || this.cd > 0) { this.t = 0; return { progress: 0, fired: false }; }
    this.t += dt;
    if (this.t >= this.hold) { this.t = 0; this.cd = this.cooldown; return { progress: 1, fired: true }; }
    return { progress: this.t / this.hold, fired: false };
  }
}

/**
 * Manipulação com duas mãos (reposicionar + girar 360° + escalar o palco), ancorada no ponto médio.
 * pose = { pos, quat, scale }.
 */
export class TwoHandSolver {
  begin(a, b, pose, upA = null, upB = null) {
    this.a0 = a; this.b0 = b;
    this.mid0 = v3.mid(a, b);
    this.d0 = v3.sub(b, a);
    this.len0 = Math.max(1e-4, v3.len(this.d0));
    this.pose0 = { pos: { ...pose.pos }, quat: { ...pose.quat }, scale: pose.scale };
    this.up0 = (upA && upB) ? v3.norm(v3.add(upA, upB)) : null;
  }
  solve(a, b, { yawOnly = false, minScale = 0.025, maxScale = 0.45, lockScale = false, upA = null, upB = null } = {}) {
    const d = v3.sub(b, a);
    const len = Math.max(1e-4, v3.len(d));
    const mid = v3.mid(a, b);
    let k = lockScale ? 1 : len / this.len0;
    const s0 = this.pose0.scale;
    const s = Math.min(maxScale, Math.max(minScale, s0 * k));
    k = s / s0;

    let dq;
    if (yawOnly) {
      const d0h = v3.norm({ x: this.d0.x, y: 0, z: this.d0.z });
      const dh = v3.norm({ x: d.x, y: 0, z: d.z });
      dq = (v3.len({ x: this.d0.x, y: 0, z: this.d0.z }) > 1e-3 && v3.len({ x: d.x, y: 0, z: d.z }) > 1e-3)
        ? q4.fromUnitVectors(d0h, dh) : q4.identity();
    } else {
      dq = q4.fromUnitVectors(v3.norm(this.d0), v3.norm(d));
      if (this.up0 && upA && upB) {
        // rolagem em torno do eixo entre as mãos, a partir da média das normais das palmas
        const axis = v3.norm(d);
        const up0r = q4.rotate(dq, this.up0);
        const up1 = v3.norm(v3.add(upA, upB));
        const p0 = v3.norm(v3.sub(up0r, v3.scale(axis, v3.dot(up0r, axis))));
        const p1 = v3.norm(v3.sub(up1, v3.scale(axis, v3.dot(up1, axis))));
        const ang = Math.atan2(v3.dot(axis, v3.cross(p0, p1)), v3.dot(p0, p1));
        if (Number.isFinite(ang)) dq = q4.mul(q4.fromAxisAngle(axis, ang * 0.6), dq);
      }
    }
    const quat = q4.norm(q4.mul(dq, this.pose0.quat));
    const rel = v3.scale(v3.sub(this.pose0.pos, this.mid0), k);
    const pos = v3.add(mid, q4.rotate(dq, rel));
    return { pos, quat, scale: s };
  }
}

/** Manipulação com uma mão: o palco acompanha a pose rígida da mão (posição + orientação). */
export class OneHandSolver {
  begin(handPos, handQuat, pose) {
    this.h0 = { ...handPos };
    this.hq0 = { ...handQuat };
    this.pose0 = { pos: { ...pose.pos }, quat: { ...pose.quat }, scale: pose.scale };
  }
  solve(handPos, handQuat, { yawOnly = false } = {}) {
    let dq = q4.norm(q4.mul(handQuat, q4.inv(this.hq0)));
    if (yawOnly) dq = q4.yawOnly(dq);
    const rel = v3.sub(this.pose0.pos, this.h0);
    return {
      pos: v3.add(handPos, q4.rotate(dq, rel)),
      quat: q4.norm(q4.mul(dq, this.pose0.quat)),
      scale: this.pose0.scale
    };
  }
}

/** Ângulo (rad) de um ponto em torno do eixo vertical de um anel centrado em c. */
export function ringAngle(p, c) {
  return Math.atan2(p.x - c.x, p.z - c.z);
}
export function wrapAngleDelta(d) {
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** Faz a palma "olhar" para o rosto? */
export function palmFacesHead(palmPos, palmNormal, head, threshold = 0.6) {
  const toHead = v3.norm(v3.sub(head, palmPos));
  return v3.dot(palmNormal, toHead) > threshold;
}
