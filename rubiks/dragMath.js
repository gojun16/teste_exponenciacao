/**
 * V3 — Matemática pura (sem dependência do three.js) para converter um arrasto 3D em um giro de camada
 * do Cubo Mágico. Fica isolada para poder ser testada em Node e reutilizada pelo modo desktop e pelo VR.
 *
 * Convenção idêntica à do arrasto 2D original de rubiksCube.js:
 *   eixo de rotação = normal × tangente (regra da mão direita), e rubiksCube aplica
 *   pivotGroup.rotation[eixo] = dir * 90°, portanto um dir positivo gira no sentido anti-horário
 *   visto do lado +eixo.
 */

const AXIS_NAMES = ['x', 'y', 'z'];

/** Retorna o índice (0,1,2) do componente de maior módulo e seu sinal. */
export function dominantAxis(v) {
  const ax = Math.abs(v[0]);
  const ay = Math.abs(v[1]);
  const az = Math.abs(v[2]);
  if (ax >= ay && ax >= az) return { index: 0, sign: Math.sign(v[0]) || 1 };
  if (ay >= ax && ay >= az) return { index: 1, sign: Math.sign(v[1]) || 1 };
  return { index: 2, sign: Math.sign(v[2]) || 1 };
}

/**
 * @param {number[]} nLocal   normal da face tocada, no espaço local do cubo (qualquer vetor; é "snapado" ao eixo dominante)
 * @param {number[]} dLocal   deslocamento da mão, no espaço local do cubo
 * @param {{gx:number,gy:number,gz:number}} cubieGrid coordenadas inteiras do cubinho agarrado
 * @param {number} minLocal   comprimento mínimo (unidades locais) do componente tangencial; abaixo disso retorna null
 * @returns {{axis:'x'|'y'|'z', layer:number, dir:1|-1, normalAxis:string, tangentAxis:string, rotAxisSign:number}|null}
 */
export function resolveLocalDragToMove(nLocal, dLocal, cubieGrid, minLocal = 0) {
  const nDom = dominantAxis(nLocal);
  const n = [0, 0, 0];
  n[nDom.index] = nDom.sign;

  // Duas tangentes ortogonais à normal (eixos positivos), na mesma ordem usada pelo arrasto 2D original
  const tangentIdx = [0, 1, 2].filter((i) => i !== nDom.index);
  const d1 = dLocal[tangentIdx[0]];
  const d2 = dLocal[tangentIdx[1]];

  const useFirst = Math.abs(d1) >= Math.abs(d2);
  const chosenIdx = useFirst ? tangentIdx[0] : tangentIdx[1];
  const chosenDelta = useFirst ? d1 : d2;
  if (Math.abs(chosenDelta) < minLocal || Math.abs(chosenDelta) < 1e-9) return null;
  const signMove = chosenDelta >= 0 ? 1 : -1;

  const t = [0, 0, 0];
  t[chosenIdx] = 1;

  // n × t
  const rot = [
    n[1] * t[2] - n[2] * t[1],
    n[2] * t[0] - n[0] * t[2],
    n[0] * t[1] - n[1] * t[0]
  ];
  const rotDom = dominantAxis(rot);
  const axis = AXIS_NAMES[rotDom.index];
  const axisSign = rotDom.sign;

  return {
    axis,
    layer: cubieGrid[`g${axis}`],
    dir: signMove * axisSign,
    normalAxis: AXIS_NAMES[nDom.index],
    tangentAxis: AXIS_NAMES[chosenIdx],
    rotAxisSign: axisSign
  };
}

/**
 * Dado um ponto no espaço local do cubo, devolve a coordenada de grade do cubinho de casca mais próximo
 * e as faces externas expostas dele. Retorna null se o ponto estiver além da tolerância.
 *
 * @param {number[]} p        ponto local
 * @param {number} order      N do cubo N×N×N
 * @param {number} step       distância entre centros de cubinhos
 * @param {number} tolerance  folga além da superfície (unidades locais)
 */
export function latticeCubieFromLocalPoint(p, order, step, tolerance = 0) {
  const N = order;
  const offset = (N - 1) * 0.5;
  const half = (N * step) * 0.5;
  const maxAbs = Math.max(Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]));
  if (maxAbs > half + tolerance) return null;

  const g = [0, 1, 2].map((i) => {
    const gi = Math.round(p[i] / step + offset);
    return Math.min(N - 1, Math.max(0, gi));
  });

  const onShell = g.some((gi) => gi === 0 || gi === N - 1);
  if (!onShell) {
    // Ponto no miolo: projeta para a casca pela face mais próxima
    const dom = dominantAxis(p);
    g[dom.index] = dom.sign > 0 ? N - 1 : 0;
  }

  const faces = [];
  for (let i = 0; i < 3; i++) {
    if (g[i] === N - 1) faces.push({ index: i, sign: 1 });
    if (g[i] === 0) faces.push({ index: i, sign: -1 });
  }
  return { gx: g[0], gy: g[1], gz: g[2], faces };
}

/**
 * Escolhe qual das faces expostas do cubinho o usuário está tocando.
 * pontuação = quão "para fora" do plano da face o ponto de pinça está + preferência pela face voltada ao olhar.
 */
export function pickTouchedFace(p, faces, order, step, headDirLocal = null, headWeight = 0.6) {
  const half = (order * step) * 0.5;
  let best = null;
  let bestScore = -Infinity;
  for (const f of faces) {
    const outward = (p[f.index] * f.sign - half) / step; // ~0 na superfície, > 0 fora do cubo
    let score = outward;
    if (headDirLocal) score += headWeight * (headDirLocal[f.index] * f.sign);
    if (score > bestScore) { bestScore = score; best = f; }
  }
  const n = [0, 0, 0];
  if (best) n[best.index] = best.sign;
  return { normal: n, face: best };
}
