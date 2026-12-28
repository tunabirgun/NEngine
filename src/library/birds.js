/**
 * NEngine Sculptural Perching Birds Catalog (1:1 Metres)
 *
 * Articulated, watertight 2-manifold perching birds (`raven`, `crow`, `pigeon`, `owl`)
 * designed in a clean sculptural architectural aesthetic:
 *   - Floor/perch datum strictly at `y = 0` beneath the gripping talons (local +Z forward).
 *   - Sculpted avian torso, ruffling throat/breast hackles, two-joint articulated neck & head
 *     with curved beak and rotating eyelids, two-joint folding-to-spreading wings with layered
 *     covert, secondary, and fanned primary feathers, diamond/wedge fanned tail rectrices,
 *     and digitigrade 3-front/1-rear gripping talons.
 *   - Frame-pure `api.setPose(pose)` and `api.evalIdle(t, opts)` with zero per-frame allocations
 *     and bit-exact 3-order seek parity.
 */

import * as T from '../core/three.js';
import { clamp, lerp } from '../core/math.js';
import { expose, markDynamic, seat, uid } from './common.js';
import { tagAnchors } from './anchors.js';
import { makeWoodMaterial } from './surface_craft.js';
import { beadGeometry, revolveGeometry, sweepGeometry, turnedGeometry } from './vessels/forms.js';

const PI = Math.PI;
const TAU = PI * 2;
const { sin, cos } = Math;

export const BIRD_DEFAULT_POSE = Object.freeze({
  headYaw: 0,
  headPitch: 0,
  headRoll: 0,
  wingSpread: 0,
  wingFlap: 0,
  tailFan: 0.12,
  ruffle: 0.08,
  crouch: 0,
  blink: 0,
  beakOpen: 0,
});

export const BIRD_CATALOG = Object.freeze({
  raven: Object.freeze({
    species: 'raven',
    label: 'Common Raven (Corvus corax)',
    length: 0.62,
    wingspan: 0.90,
    height: 0.34,
    scale: 1.0,
    torsoPitch: 0.44,
    torsoSlim: 0.88,
    torsoStretch: 1.14,
    headScale: [0.96, 0.94, 1.06],
    beakLength: 0.066,
    beakDepth: 0.036,
    beakCurve: 0.021,
    tailLength: 0.265,
    wingLength: 0.43,
    wingStyle: 'carved',
    legHeight: 0.088,
    hackleScale: 1.12,
    earTufts: false,
    facialDisc: false,
    colors: Object.freeze({
      plumage: '#191B22',
      sheen: '#232838',
      hackle: '#15171E',
      beak: '#121317',
      leg: '#161518',
      eye: '#0E0D10',
      eyelid: '#1C1E25',
    }),
    roughness: Object.freeze({ plumage: 0.54, sheen: 0.52, beak: 0.38, leg: 0.48 }),
  }),
  crow: Object.freeze({
    species: 'crow',
    label: 'Carrion Crow (Corvus corone)',
    length: 0.46,
    wingspan: 0.92,
    height: 0.27,
    scale: 0.8,
    torsoPitch: 0.5,
    headScale: [0.96, 0.96, 0.96],
    beakLength: 0.056,
    beakDepth: 0.019,
    beakCurve: 0.01,
    tailLength: 0.175,
    wingLength: 0.43,
    legHeight: 0.072,
    hackleScale: 0.55,
    earTufts: false,
    facialDisc: false,
    colors: Object.freeze({
      plumage: '#1F2026',
      sheen: '#282C38',
      hackle: '#1B1C22',
      beak: '#16171B',
      leg: '#19181A',
      eye: '#181412',
      glint: '#8A8478',
      eyelid: '#202228',
    }),
    roughness: Object.freeze({ plumage: 0.48, sheen: 0.38, beak: 0.3, leg: 0.64 }),
  }),
  pigeon: Object.freeze({
    species: 'pigeon',
    label: 'Rock Dove (Columba livia)',
    length: 0.34,
    wingspan: 0.64,
    height: 0.21,
    scale: 0.62,
    torsoPitch: 0.58,
    headScale: [0.84, 0.88, 0.86],
    beakLength: 0.028,
    beakDepth: 0.011,
    beakCurve: 0.005,
    tailLength: 0.125,
    wingLength: 0.295,
    legHeight: 0.056,
    hackleScale: 0.35,
    earTufts: false,
    facialDisc: false,
    colors: Object.freeze({
      plumage: '#626A75',
      sheen: '#8F96A0',
      hackle: '#3D5652',
      beak: '#2F2C2B',
      leg: '#7C4B48',
      eye: '#7C4D26',
      glint: '#C4B9A6',
      eyelid: '#5A616C',
    }),
    roughness: Object.freeze({ plumage: 0.66, sheen: 0.52, beak: 0.42, leg: 0.6 }),
  }),
  owl: Object.freeze({
    species: 'owl',
    label: 'Horned Owl (Bubo)',
    length: 0.44,
    wingspan: 0.96,
    height: 0.36,
    scale: 0.86,
    torsoPitch: 0.82,
    headScale: [1.32, 1.18, 1.12],
    beakLength: 0.032,
    beakDepth: 0.018,
    beakCurve: 0.014,
    tailLength: 0.145,
    wingLength: 0.44,
    legHeight: 0.074,
    hackleScale: 0.72,
    earTufts: true,
    facialDisc: true,
    colors: Object.freeze({
      plumage: '#635040',
      sheen: '#7C6854',
      hackle: '#9B8A72',
      beak: '#2C2824',
      leg: '#584B3E',
      eye: '#B48332',
      glint: '#D4CBB8',
      eyelid: '#5A483A',
    }),
    roughness: Object.freeze({ plumage: 0.78, sheen: 0.72, beak: 0.36, leg: 0.78 }),
  }),
});

/**
 * Watertight tapered airfoil feather blade along local +X (length `L`), width along -Z (`W`),
 * thickness along Y (`T`), with slight natural arch.
 */
function featherBladeGeometry(K, L, W, thick = 0.005, curveZ = 0, archY = 0.012) {
  const segsU = 8;
  const segsR = 8;
  const positions = [];
  const uvs = [];
  const indices = [];

  for (let i = 0; i <= segsU; i++) {
    const u = i / segsU;
    const x = u * L;
    // Taper gently from quill root -> broad vane -> rounded lance tip (never zero radius).
    const widthEnv = Math.max(0.08, sin(PI * Math.pow(u, 0.72)) * (1 - 0.12 * u) + 0.12 * (1 - u));
    const thickEnv = Math.max(0.18, 1 - 0.65 * u);
    const hw = W * 0.5 * widthEnv;
    const ht = thick * 0.5 * thickEnv;
    const yC = archY * sin(PI * u) - 0.006 * u * u;
    const zC = curveZ * u * u - hw * 0.35;

    for (let j = 0; j < segsR; j++) {
      const a = (j / segsR) * TAU;
      const cz = cos(a) * hw;
      const sy = sin(a) * ht;
      positions.push(x, yC + sy, zC + cz);
      uvs.push(u, j / segsR);
    }
  }

  for (let i = 0; i < segsU; i++) {
    for (let j = 0; j < segsR; j++) {
      const k = (j + 1) % segsR;
      const a = i * segsR + j;
      const b = i * segsR + k;
      const c = (i + 1) * segsR + k;
      const d = (i + 1) * segsR + j;
      indices.push(a, b, c, a, c, d);
    }
  }

  // Root cap (i = 0) and tip cap (i = segsU).
  const rootPole = positions.length / 3;
  positions.push(0, 0, -W * 0.04);
  uvs.push(0, 0.5);
  for (let j = 0; j < segsR; j++) {
    const k = (j + 1) % segsR;
    indices.push(rootPole, k, j);
  }

  const tipPole = positions.length / 3;
  positions.push(L, -0.006, curveZ - W * 0.02);
  uvs.push(1, 0.5);
  const tipRing = segsU * segsR;
  for (let j = 0; j < segsR; j++) {
    const k = (j + 1) % segsR;
    indices.push(tipPole, tipRing + j, tipRing + k);
  }

  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  K.ensureOutward(geo);
  return geo;
}

/**
 * Watertight sculptural avian torso (oriented along local +Y, rotated onto the perched spine).
 * Broad keel breast on +Z, sleek arched mantle on -Z, tapered rump at y = 0.
 */
function buildTorsoGeometry(K, rx, len, rz, carved = false) {
  const profile = [
    [0, 0, 0, 1],
    [rx * 0.24, len * 0.04, rz * 0.22, 0],
    [rx * 0.54, len * 0.16, rz * 0.52, 0],
    [rx * 0.84, len * 0.34, rz * 0.84, 0],
    [rx * 1.0, len * 0.54, rz * 1.04, 0],
    [rx * 0.94, len * 0.72, rz * 0.96, 0],
    [rx * 0.72, len * 0.88, rz * 0.74, 0],
    [rx * 0.42, len * 0.97, rz * 0.42, 0],
    [0, len, 0, 1],
  ];
  return revolveGeometry(K, profile, {
    segs: 24,
    warp(p, row, th) {
      const v = clamp(p[1] / len, 0, 1);
      // Forward keel prominence on chest (+Z) and smooth spinal contour along upper back (-Z).
      const front = Math.max(0, cos(th));
      const back = Math.max(0, -cos(th));
      p[2] += rz * 0.22 * front * sin(PI * Math.pow(v, 0.85));
      if (carved) {
        // Integrated continuous dorsal mantle arch (zero separate ledge on the upper back).
        const arch = Math.pow(sin(PI * clamp((v - 0.14) / 0.82, 0, 1)), 1.45);
        p[2] -= rz * 0.10 * back * arch;
      } else {
        p[2] += rz * 0.08 * back * sin(PI * v);
      }
    },
  });
}

/**
 * Builds one gripping foot (3 forward curved toes + 1 rear hallux) whose pad underside
 * kisses y = 0 with 0.00 mm clearance so perched birds sit solidly on any perch anchor.
 */
function buildFoot(K, parent, legMat, beakMat, s, name) {
  const foot = K.anchor(parent, `${name}.foot`, 0, 0, 0);
  const padR = 0.0048 * s;
  // Ankle pad resting directly flush on y = 0.
  const pad = K.solid(K.mesh(foot, beadGeometry(padR * 1.3, padR * 0.8, padR * 1.4, 10), legMat, 0, padR * 0.8, 0));
  pad.name = `${name}.pad`;

  const toeSpecs = [
    // [yaw, length, clawDrop] — tighter corvid toe splay so every toe grips a narrow stone crest or branch solidly!
    [-0.26, 0.038 * s, 0.005 * s],
    [0.0, 0.048 * s, 0.006 * s],
    [0.26, 0.038 * s, 0.005 * s],
    [PI, 0.032 * s, 0.004 * s], // hallux rear gripping toe
  ];

  for (let i = 0; i < toeSpecs.length; i++) {
    const [yaw, len, drop] = toeSpecs[i];
    const dirX = sin(yaw);
    const dirZ = cos(yaw);
    const pts = [
      [dirX * 0.003 * s, 0.0036 * s, dirZ * 0.003 * s],
      [dirX * len * 0.42, 0.0048 * s, dirZ * len * 0.42],
      [dirX * len * 0.82, 0.0036 * s, dirZ * len * 0.82],
      [dirX * len, 0.0024 * s, dirZ * len],
    ];
    const toeGeo = sweepGeometry(K, pts, {
      width: (u) => (0.0064 - 0.0024 * u) * s,
      thick: (u) => (0.0054 - 0.0018 * u) * s,
      side: [cos(yaw), 0, -sin(yaw)],
      radial: 8,
      tubular: 10,
    });
    const toe = K.solid(K.mesh(foot, toeGeo, legMat));
    toe.name = `${name}.toe${i}`;

    // Curved gripping talon claw tip pressing right onto the perch plane y = 0.0004.
    const clawPts = [
      [dirX * len * 0.94, 0.0032 * s, dirZ * len * 0.94],
      [dirX * (len + 0.008 * s), Math.max(0.0014 * s, 0.0032 * s - drop * 0.35), dirZ * (len + 0.008 * s)],
      [dirX * (len + 0.012 * s), Math.max(0.0009 * s, 0.0022 * s - drop * 0.55), dirZ * (len + 0.012 * s)],
    ];
    const clawGeo = sweepGeometry(K, clawPts, {
      width: (u) => Math.max(0.0012 * s, (0.0042 - 0.0028 * u) * s),
      thick: (u) => Math.max(0.0012 * s, (0.0044 - 0.003 * u) * s),
      side: [cos(yaw), 0, -sin(yaw)],
      radial: 6,
      tubular: 6,
    });
    const claw = K.solid(K.mesh(foot, clawGeo, beakMat));
    claw.name = `${name}.claw${i}`;
  }
  return foot;
}

/**
 * Builds one two-joint articulated wing (`shoulder` -> `elbow` -> `hand`) for `side` (-1 right, +1 left)
 * inside `torsoTilt` local space (+Y toward neck, -Y toward tail, -Z dorsal back, ±X lateral).
 *
 * Folded (`wingSpread = 0`) wraps sleekly along the flank pointing toward the tail (-Y);
 * spread (`wingSpread = 1`) extends smoothly along ±X with continuous overlapping plumage.
 */
function buildWing(K, parent, side, spec, plumageMat, sheenMat, name) {
  const s = spec.scale;
  const tag = side > 0 ? 'wingL' : 'wingR';
  const upperLen = spec.wingLength * 0.34;
  const foreLen = spec.wingLength * 0.36;
  const handLen = spec.wingLength * 0.44;

  // Mount high on the upper mantle/shoulder flank so folded wings hug the body seamlessly.
  const shoulder = K.anchor(parent, `${name}.${tag}.shoulder`, side * 0.052 * s, 0.168 * s, -0.012 * s);

  // Scapular / shoulder rounding cap bridging torso to wing root cleanly in both folded & spread poses.
  const capMesh = K.solid(K.mesh(shoulder, beadGeometry(0.018 * s, 0.026 * s, 0.016 * s, 12), sheenMat, side * 0.004 * s, -0.004 * s, 0.002 * s));
  capMesh.name = `${name}.${tag}.shoulderCap`;

  // Upper arm covert shell (humerus): starts cleanly inside shoulder so zero dorsal horn protrudes when folded.
  const upperGeo = featherBladeGeometry(K, upperLen * 1.04, 0.072 * s, 0.020 * s, 0, 0.008 * s);
  upperGeo.rotateX(PI * 0.5); // blade width lies in XY plane (trailing edge toward -Y, thickness along Z)
  if (side < 0) {
    upperGeo.scale(-1, 1, 1);
    K.flipWinding(upperGeo);
    K.ensureOutward(upperGeo);
  }
  const upperMesh = K.solid(K.mesh(shoulder, upperGeo, sheenMat, side * 0.004 * s, -0.006 * s, 0.002 * s));
  upperMesh.name = `${name}.${tag}.covert`;

  const elbow = K.anchor(shoulder, `${name}.${tag}.elbow`, side * (upperLen * 0.86), 0, 0);

  // Forearm covert overlapping elbow smoothly (zero bowtie pinch when spread, flush dorsal edge when folded).
  const foreCovertGeo = featherBladeGeometry(K, foreLen * 1.12, 0.078 * s, 0.016 * s, 0, 0.007 * s);
  foreCovertGeo.rotateX(PI * 0.5);
  if (side < 0) {
    foreCovertGeo.scale(-1, 1, 1);
    K.flipWinding(foreCovertGeo);
    K.ensureOutward(foreCovertGeo);
  }
  const foreMesh = K.solid(K.mesh(elbow, foreCovertGeo, sheenMat, -side * 0.012 * s, -0.005 * s, 0));
  foreMesh.name = `${name}.${tag}.foreCovert`;

  // 5 layered secondary flight feathers trailing toward -Y (tail) when spread, folding flat when tucked.
  const secondaries = [];
  for (let i = 0; i < 5; i++) {
    const f = i / 4;
    const len = (0.145 + 0.028 * sin(PI * f)) * s;
    const fGeo = featherBladeGeometry(K, len, 0.036 * s, 0.006 * s, 0, 0.006 * s);
    fGeo.rotateX(PI * 0.5);
    if (side < 0) {
      fGeo.scale(-1, 1, 1);
      K.flipWinding(fGeo);
      K.ensureOutward(fGeo);
    }
    const piv = K.anchor(elbow, `${name}.${tag}.sec${i}`, side * (0.008 + f * foreLen * 0.78), -0.018 * s, -0.004 * s - i * 0.0008 * s);
    const fm = K.solid(K.mesh(piv, fGeo, plumageMat));
    fm.name = `${name}.${tag}.secMesh${i}`;
    secondaries.push({ piv, f });
  }

  // Hand / wrist pivot with 6 graduated primary flight feathers fanning smoothly.
  const hand = K.anchor(elbow, `${name}.${tag}.hand`, side * (foreLen * 0.88), 0, 0);
  const primaries = [];
  const primCount = 6;
  for (let i = 0; i < primCount; i++) {
    const f = i / (primCount - 1);
    const len = handLen * (0.76 + 0.24 * sin(PI * (0.28 + 0.56 * f)));
    const w = (0.034 - 0.008 * f) * s;
    const pGeo = featherBladeGeometry(K, len, w, 0.005 * s, 0, 0.006 * s);
    pGeo.rotateX(PI * 0.5);
    if (side < 0) {
      pGeo.scale(-1, 1, 1);
      K.flipWinding(pGeo);
      K.ensureOutward(pGeo);
    }
    const piv = K.anchor(hand, `${name}.${tag}.prim${i}`, -side * 0.014 * s, -0.005 * s * i, -0.003 * s * i);
    const pm = K.solid(K.mesh(piv, pGeo, i < 2 ? sheenMat : plumageMat));
    pm.name = `${name}.${tag}.primMesh${i}`;
    primaries.push({ piv, f });
  }

  return { shoulder, elbow, hand, secondaries, primaries, side };
}

/** Closed live loft: N+1 stations of R loop points plus two cap centres; `fill(i, j, out)` writes one vertex. Allocation-free refresh. */
function liveLoft(K, parent, mat, name, N, R, fill, uvScale) {
  const n = (N + 1) * R + 2;
  const pos = new Float32Array(n * 3);
  const nor = new Float32Array(n * 3);
  const uv = new Float32Array(n * 2);
  const idx = [];
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < R; j++) {
      const k = (j + 1) % R;
      const a = i * R + j;
      const b = i * R + k;
      idx.push(a, b, b + R, a, b + R, a + R);
    }
  }
  for (let j = 0; j < R; j++) {
    const k = (j + 1) % R;
    idx.push(n - 2, k, j, n - 1, N * R + j, N * R + k);
  }
  for (let i = 0; i <= N; i++) {
    for (let j = 0; j < R; j++) {
      uv[(i * R + j) * 2] = (i / N) * uvScale[0];
      uv[(i * R + j) * 2 + 1] = ((j < R / 2 ? j : R - j) / R) * uvScale[1];
    }
  }
  const g = new T.BufferGeometry();
  const o = new Float64Array(3);
  g.setAttribute('position', new T.BufferAttribute(pos, 3));
  g.setAttribute('normal', new T.BufferAttribute(nor, 3));
  g.setAttribute('uv', new T.BufferAttribute(uv, 2));
  function place() {
    for (let i = 0; i <= N; i++) {
      for (let j = 0; j < R; j++) {
        fill(i, j, o);
        const q = (i * R + j) * 3;
        pos[q] = o[0];
        pos[q + 1] = o[1];
        pos[q + 2] = o[2];
      }
    }
    for (let e = 0; e < 2; e++) {
      const row = e * N * R;
      const c = (n - 2 + e) * 3;
      for (let a = 0; a < 3; a++) {
        let t = 0;
        for (let j = 0; j < R; j++) t += pos[(row + j) * 3 + a];
        pos[c + a] = t / R;
      }
    }
  }
  function refresh() {
    place();
    nor.fill(0);
    for (let i = 0; i < idx.length; i += 3) {
      const a = idx[i] * 3;
      const b = idx[i + 1] * 3;
      const c = idx[i + 2] * 3;
      const ux = pos[b] - pos[a];
      const uy = pos[b + 1] - pos[a + 1];
      const uz = pos[b + 2] - pos[a + 2];
      const vx = pos[c] - pos[a];
      const vy = pos[c + 1] - pos[a + 1];
      const vz = pos[c + 2] - pos[a + 2];
      const x = uy * vz - uz * vy;
      const y = uz * vx - ux * vz;
      const z = ux * vy - uy * vx;
      nor[a] += x; nor[a + 1] += y; nor[a + 2] += z;
      nor[b] += x; nor[b + 1] += y; nor[b + 2] += z;
      nor[c] += x; nor[c + 1] += y; nor[c + 2] += z;
    }
    for (let i = 0; i < nor.length; i += 3) {
      const l = Math.sqrt(nor[i] ** 2 + nor[i + 1] ** 2 + nor[i + 2] ** 2) || 1;
      nor[i] /= l;
      nor[i + 1] /= l;
      nor[i + 2] /= l;
    }
    g.attributes.position.needsUpdate = true;
    g.attributes.normal.needsUpdate = true;
    g.boundingBox = null;
    g.boundingSphere = null;
  }
  // Orient outward once from the signed volume of the first placement.
  place();
  let vol = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3;
    const b = idx[i + 1] * 3;
    const c = idx[i + 2] * 3;
    vol +=
      pos[a] * (pos[b + 1] * pos[c + 2] - pos[b + 2] * pos[c + 1]) -
      pos[a + 1] * (pos[b] * pos[c + 2] - pos[b + 2] * pos[c]) +
      pos[a + 2] * (pos[b] * pos[c + 1] - pos[b + 1] * pos[c]);
  }
  if (vol < 0) {
    for (let i = 0; i < idx.length; i += 3) {
      const a = idx[i];
      idx[i] = idx[i + 2];
      idx[i + 2] = a;
    }
  }
  g.setIndex(idx);
  refresh();
  const mesh = K.solid(K.mesh(parent, g, mat, 0, 0, 0));
  mesh.name = name;
  mesh.frustumCulled = false;
  return refresh;
}

/** Single-surface sculpted carved-wood wing morphing smoothly from snug folded flank to cambered soaring flight. */
function buildCarvedWing(K, parent, side, spec, plumageMat, sheenMat, name, torsoLen) {
  const s = spec.scale;
  const L = spec.wingLength * 0.98;
  const tag = side > 0 ? 'wingL' : 'wingR';
  const N = 60;
  const M = 8;
  const R = 2 * M;
  const STEPS = 11;
  const A = [];
  const sm = (a, b, x) => {
    const t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  };
  for (let i = 0; i <= N; i++) {
    A.push({ p: new Float64Array(3), c: new Float64Array(3), n: new Float64Array(3), len: 0, th: 0, k: 0, u: i / N });
  }
  let refresh = () => {};
  let lastSpread = NaN;
  let lastFlap = NaN;
  function morph(spread, flapRad) {
    if (spread === lastSpread && flapRad === lastFlap) return;
    lastSpread = spread;
    lastFlap = flapRad;
    const sx = side * lerp(0.044, 0.050, spread) * s;
    const sy = lerp(torsoLen * 0.70, torsoLen * 0.72, spread);
    const sz = lerp(0.010, -0.016, spread) * s;
    let x = sx;
    let y = sy;
    let z = sz;
    for (let i = 0; i <= N; i++) {
      const a = A[i];
      const u = a.u;
      const w = sm(0, 1, clamp(spread * 1.30 - 0.30 * u, 0, 1));
      // Spine heading in torso plane: folded hugs flank then converges smoothly inward over lower back & tail root;
      // open extends out with wrist slightly forward and primary tip swept cleanly back.
      const open = 0.16 - 0.80 * sm(0.36, 1.0, u);
      const shut = -1.44 - 0.38 * sm(0.28, 0.92, u);
      const ang = lerp(shut, open, w);
      const foldedLift = 0.055 + 0.50 * sm(0.36, 0.78, u);
      const lift = w * (0.20 - 0.26 * sm(0.1, 0.5, u) + 0.20 * sm(0.6, 1, u) + flapRad * (0.55 + 0.55 * u)) + (1 - w) * foldedLift;
      const step = (i ? 1 : 0) * (L / N) * lerp(0.70, 1.0, w);
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      const cl = Math.cos(lift);
      const sl = Math.sin(lift);
      const bulge = (1 - w) * 0.016 * s * Math.PI * Math.cos(Math.PI * Math.min(1, u * 1.15)) * (i ? 1 / N : 0);
      x += side * (ca * cl * step + bulge);
      y += sa * cl * step;
      z -= sl * step;
      a.p[0] = x;
      a.p[1] = y;
      a.p[2] = z;
      // Chord: open = square to spine toward tail; folded = wraps tightly around flank & hugs dorsal back within <= 8 mm.
      const ox = side * sa * 0.92;
      const oy = -ca;
      const foldIn = sm(0.26, 0.88, u);
      const fx = -side * lerp(0.54, 0.90, foldIn);
      const fz = -lerp(0.84, 0.44, foldIn);
      let cx = lerp(fx, ox, w);
      let cy = lerp(-0.10, oy, w);
      let cz = lerp(fz, 0.02, w);
      let l = Math.sqrt(cx * cx + cy * cy + cz * cz) || 1;
      cx /= l; cy /= l; cz /= l;
      const tx = side * ca * cl;
      const ty = sa * cl;
      const tz = -sl;
      let nx = ty * cz - tz * cy;
      let ny = tz * cx - tx * cz;
      let nz = tx * cy - ty * cx;
      l = (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1) * (side > 0 ? 1 : -1);
      nx /= l; ny /= l; nz /= l;
      a.c[0] = cx; a.c[1] = cy; a.c[2] = cz;
      a.n[0] = nx; a.n[1] = ny; a.n[2] = nz;
      const q = u * STEPS;
      const k = q - Math.floor(Math.min(q, STEPS - 1e-6));
      a.k = k;
      const tip = Math.sqrt(Math.max(0.0025, 1 - Math.pow(u, 5)));
      const root = lerp(0.62, 1, sm(0, 0.16, u));
      const plan = lerp(0.150, 0.088, sm(0.34, 0.96, u)) * s;
      a.len = plan * tip * root * lerp(0.52, 1, w) * (1 - lerp(0.45, 1, w) * (0.05 + 0.13 * u) * Math.pow(Math.min(1, k), 2.4));
      a.th = lerp(0.0105, 0.0042, u) * s * Math.max(0.35, tip);
      a.camb = 0.010 * s * w;
      a.wrap = (1 - w) * 0.024 * s * (1 - 0.85 * sm(0.30, 0.95, u));
    }
    refresh();
  }
  const shoulder = K.anchor(parent, `${name}.${tag}.shoulder`, 0, 0, 0);
  const elbow = K.anchor(shoulder, `${name}.${tag}.elbow`, 0, 0, 0);
  const hand = K.anchor(elbow, `${name}.${tag}.hand`, 0, 0, 0);
  morph(0, 0);
  refresh = liveLoft(K, parent, plumageMat, `${name}.${tag}.carved`, N, R, (i, j, o) => {
    const a = A[i];
    const top = j <= M;
    const v = top ? j / M : (R - j) / M;
    const h = 1.4845 * Math.sqrt(v) - 0.63 * v - 1.758 * v * v + 1.4215 * v ** 3 - 0.5075 * v ** 4 + 0.06 * v;
    const groove = top ? 0.0016 * s * Math.exp(-((a.k - 0.04) ** 2) / 0.006) * sm(0.25, 0.7, v) * (1 - v) * 3 : 0;
    const d = v * a.len;
    const off = (top ? 1 : -0.7) * a.th * h - groove - a.wrap * v * v + a.camb * 4 * v * (1 - v);
    for (let q = 0; q < 3; q++) o[q] = a.p[q] + a.c[q] * d + a.n[q] * off;
  }, [L * 9, 1.6]);
  return { shoulder, elbow, hand, secondaries: [], primaries: [], side, morph };
}

/** One carved tail wedge with shallow scalloped feather ends. */
function buildCarvedTail(K, parent, spec, mat, name) {
  const s = spec.scale;
  const N = 42;
  const M = 7;
  const R = 2 * M;
  const F = 7;
  const len = spec.tailLength * 0.96;
  let half = 0.1;
  const refresh = liveLoft(K, parent, mat, `${name}.tailCarved`, N, R, (i, j, o) => {
    const a = (i / N) * 2 - 1;
    const top = j <= M;
    const v = top ? j / M : (R - j) / M;
    const q = (i / N) * F;
    const k = Math.abs((q % 1) - 0.5) * 2 * (i === N ? 0 : 1) + (i === N ? 1 : 0);
    const r = v * len * (1 - 0.13 * a * a) * (1 - 0.05 * k ** 3);
    const ang = a * half;
    const rootW = 0.020 * s * a;
    const crown = 0.010 * s * (1 - a * a);
    const t =
      0.0052 * (1 - 0.55 * v) * Math.min(1, Math.sqrt(v * 6 + 0.1)) * Math.min(1, Math.sqrt((1 - v) * 9 + 0.03)) * (1 - 0.45 * a ** 4) * s -
      (top ? 0.0011 * s * k ** 10 * v : 0);
    o[0] = rootW + Math.sin(ang) * r;
    o[1] = -Math.cos(ang) * r;
    o[2] = -crown + (top ? -t : t * 0.7);
  }, [1.2, 2.4]);
  let lastFan = NaN;
  const set = (fan) => {
    if (fan === lastFan) return;
    lastFan = fan;
    half = lerp(0.085, 0.46, fan);
    refresh();
  };
  set(0.12);
  return set;
}

/** Sculpted tapered carved-hackle breast bib blending the throat smoothly into the upper chest. */
function buildCarvedHackleBib(K, torsoRx, torsoLen, torsoRz, s) {
  const bibH = 0.095 * s;
  const profile = [
    [0, 0, 0, 1],
    [torsoRx * 0.34, bibH * 0.12, torsoRz * 0.24, 0],
    [torsoRx * 0.62, bibH * 0.36, torsoRz * 0.50, 0],
    [torsoRx * 0.74, bibH * 0.66, torsoRz * 0.62, 0],
    [torsoRx * 0.64, bibH * 0.90, torsoRz * 0.58, 0],
    [0, bibH, 0, 1],
  ];
  return revolveGeometry(K, profile, {
    segs: 24,
    warp(p, row, th) {
      const v = clamp(p[1] / bibH, 0, 1);
      const front = Math.max(0, cos(th));
      // Subtle carved longitudinal hackle flutes along front throat, tapering flush into chest at bottom.
      const flute = 0.0022 * s * sin(th * 9) * front * sin(PI * v);
      p[2] += flute + torsoRz * 0.14 * front * sin(PI * v);
      // Taper lower bib back slightly along chest slope so it merges seamlessly with zero step.
      p[2] -= torsoRz * 0.16 * (1 - v) * (1 - v);
    },
  });
}

/**
 * Creates an articulated, watertight sculptural perching bird (`raven`, `crow`, `pigeon`, `owl`).
 *
 * Local origin `(0, 0, 0)` lies at the exact perch contact plane beneath the gripping talons.
 * Faces `+Z`. Exposes frame-pure `api.setPose(pose)` and `api.evalIdle(t, opts)`.
 */
export function createPerchingBird(K, parent, opts = {}) {
  const speciesKey = opts.species || 'raven';
  const spec = BIRD_CATALOG[speciesKey];
  if (!spec) {
    throw new RangeError(`createPerchingBird: unknown species "${speciesKey}" (expected ${Object.keys(BIRD_CATALOG).join(', ')})`);
  }

  const name = uid(speciesKey === 'raven' ? 'Raven' : `Bird_${speciesKey}`, opts.name);
  const g = markDynamic(seat(K.anchor(parent, name), opts));
  const scaleMul = opts.scale ?? 1.0;
  if (scaleMul !== 1.0) g.scale.setScalar(scaleMul);
  const s = spec.scale;
  const carved = (opts.wingStyle ?? spec.wingStyle) === 'carved';

  let plumageMat;
  let sheenMat;
  let hackleMat;
  let beakMat;
  let legMat;
  let eyelidMat;
  if (opts.plumageMaterial) {
    plumageMat = opts.plumageMaterial;
    sheenMat = opts.plumageMaterial;
    hackleMat = opts.plumageMaterial;
  } else if (carved && !opts.color) {
    // Rich hand-rubbed matte-satin carved ebony wood (grain running along U / wingspan; no bronze glare).
    const ebonyWood = makeWoodMaterial(K, 'ebony', {
      tint: '#D8CFC8',
      roughness: spec.roughness.plumage,
      metalness: 0.01,
      name: `${speciesKey}_ebony_wood`,
    });
    ebonyWood.roughnessMap = null;
    plumageMat = ebonyWood;
    sheenMat = ebonyWood;
    hackleMat = ebonyWood;
  } else {
    plumageMat = K.mat(opts.color || spec.colors.plumage, spec.roughness.plumage, carved ? 0.01 : 0.14, { name: `${speciesKey}_plumage` });
    sheenMat = K.mat(opts.sheenColor || spec.colors.sheen, spec.roughness.sheen, carved ? 0.02 : 0.22, { name: `${speciesKey}_sheen` });
    hackleMat = K.mat(spec.colors.hackle, spec.roughness.plumage + 0.04, carved ? 0.01 : 0.1, { name: `${speciesKey}_hackle` });
  }
  if (carved && !opts.color) {
    const darkEbonyBeak = makeWoodMaterial(K, 'ebony', {
      tint: '#948B84',
      roughness: spec.roughness.beak,
      metalness: 0.02,
      name: `${speciesKey}_ebony_beak`,
    });
    darkEbonyBeak.roughnessMap = null;
    const darkEbonyLeg = makeWoodMaterial(K, 'ebony', {
      tint: '#A29992',
      roughness: spec.roughness.leg,
      metalness: 0.01,
      name: `${speciesKey}_ebony_leg`,
    });
    darkEbonyLeg.roughnessMap = null;
    beakMat = darkEbonyBeak;
    legMat = darkEbonyLeg;
    eyelidMat = plumageMat;
  } else {
    beakMat = K.mat(spec.colors.beak, spec.roughness.beak, 0.12, { name: `${speciesKey}_beak` });
    legMat = K.mat(spec.colors.leg, spec.roughness.leg, 0.06, { name: `${speciesKey}_leg` });
    eyelidMat = K.mat(spec.colors.eyelid, spec.roughness.plumage + 0.1, 0.04, { name: `${speciesKey}_eyelid` });
  }
  const eyeMat = K.mat(spec.colors.eye, 0.06, 0.18, { name: `${speciesKey}_eye` });

  // ── Grounded Feet & Digitigrade Legs ────────────────────────────────────────
  // Narrow natural perched corvid stance (±17 mm) so both feet plant squarely ON TOP of
  // narrow perches (classical bust crests, branches, window sills) with zero overhanging toes!
  const footSpacing = (opts.footSpacing ?? 0.017) * s;
  const footL = buildFoot(K, g, legMat, beakMat, s, `${name}.L`);
  const footR = buildFoot(K, g, legMat, beakMat, s, `${name}.R`);
  footL.position.set(footSpacing, 0, 0);
  footR.position.set(-footSpacing, 0, 0);

  const tarsusLen = spec.legHeight * 0.54;
  const tibiaLen = spec.legHeight * 0.56;
  const legs = [];
  for (const [side, foot] of [[1, footL], [-1, footR]]) {
    const anklePivot = K.anchor(foot, `${name}.${side > 0 ? 'L' : 'R'}.ankle`, 0, 0.004 * s, 0);
    const tarsus = K.cylOn(anklePivot, legMat, 0, 0, 0, 0.0048 * s, tarsusLen, 10, 0.0058 * s);
    tarsus.name = `${name}.${side > 0 ? 'L' : 'R'}.tarsus`;
    const kneePivot = K.anchor(anklePivot, `${name}.${side > 0 ? 'L' : 'R'}.knee`, 0, tarsusLen, 0);
    const tibia = K.cylOn(kneePivot, plumageMat, 0, 0, 0, 0.016 * s, tibiaLen, 12, 0.025 * s);
    tibia.name = `${name}.${side > 0 ? 'L' : 'R'}.tibia`;
    legs.push({ anklePivot, kneePivot });
  }

  // ── Body / Torso Assembly ───────────────────────────────────────────────────
  const restHipY = spec.legHeight * 1.14;
  const bodyRoot = K.anchor(g, `${name}.body`, 0, restHipY, -0.015 * s);
  const torsoTilt = K.anchor(bodyRoot, `${name}.torsoTilt`, 0, 0, 0);

  const torsoLen = 0.25 * (spec.torsoStretch ?? 1.0) * s;
  const torsoRx = 0.068 * (spec.torsoSlim ?? 1.0) * s;
  const torsoRz = 0.072 * (spec.torsoSlim ?? 1.0) * s;
  const torsoGeo = buildTorsoGeometry(K, torsoRx, torsoLen, torsoRz, carved);
  // Shift rump slightly behind hip so breast projects gracefully forward.
  const torsoMesh = K.solid(K.mesh(torsoTilt, torsoGeo, plumageMat, 0, -0.03 * s, 0));
  torsoMesh.name = `${name}.torso`;

  // Sculpted glossy mantle saddle over upper back (integrated directly into torso contour when carved).
  if (!carved) {
    const mantleGeo = beadGeometry(torsoRx * 0.94, torsoLen * 0.36, torsoRz * 0.56, 14);
    const mantleMesh = K.solid(K.mesh(torsoTilt, mantleGeo, sheenMat, 0, torsoLen * 0.54, -torsoRz * 0.48));
    mantleMesh.name = `${name}.mantle`;
  }

  // ── Layered Throat / Breast Hackles (Carved Tapered Bib vs Layered Feathers) ─
  const hackleGroup = K.anchor(torsoTilt, `${name}.hackles`, 0, torsoLen * 0.78, torsoRz * 0.44);
  const hackleBlades = [];
  if (carved) {
    const bibPivot = K.anchor(torsoTilt, `${name}.hackleBibPivot`, 0, torsoLen * 0.58, torsoRz * 0.24);
    const bibGeo = buildCarvedHackleBib(K, torsoRx, torsoLen, torsoRz, s);
    const bibMesh = K.solid(K.mesh(bibPivot, bibGeo, hackleMat, 0, 0, 0));
    bibMesh.name = `${name}.hackleBib`;
    hackleBlades.push({ piv: bibPivot, basePitch: 0.04, scale: 0.14 });
  } else {
    const hScale = spec.hackleScale * s;
    const hackleGeo = featherBladeGeometry(K, 0.054 * hScale, 0.014 * hScale, 0.0044 * hScale, 0, 0.004 * hScale);
    for (let tier = 0; tier < 2; tier++) {
      const count = tier === 0 ? 7 : 6;
      for (let i = 0; i < count; i++) {
        const f = i / (count - 1) - 0.5;
        const ang = f * (tier === 0 ? 2.1 : 1.75);
        const piv = K.anchor(
          hackleGroup,
          `${name}.hackle${tier}_${i}`,
          sin(ang) * (0.031 - tier * 0.003) * s,
          (0.016 - tier * 0.022 - Math.abs(f) * 0.020) * s,
          cos(ang) * (0.022 + tier * 0.003) * s,
        );
        const hm = K.solid(K.mesh(piv, hackleGeo, tier === 0 ? hackleMat : sheenMat));
        hm.name = `${name}.hackleMesh${tier}_${i}`;
        hm.rotation.z = -PI * 0.5;
        hm.rotation.y = PI * 0.5;
        piv.rotation.y = ang;
        hackleBlades.push({ piv, basePitch: 0.24 + tier * 0.06 + 0.12 * Math.abs(f), scale: 1.0 });
      }
    }
  }

  // ── Articulated Neck & Head ────────────────────────────────────────────────
  const neckPivot = K.anchor(torsoTilt, `${name}.neck`, 0, torsoLen * 0.85, 0.014 * s);
  const neckProfile = carved
    ? [
        [0, -0.044 * s],
        [0.034 * s, -0.028 * s],
        [0.045 * s, -0.004 * s],
        [0.041 * s, 0.022 * s],
        [0.036 * s, 0.050 * s],
        [0.032 * s, 0.068 * s],
        [0.022 * s, 0.080 * s],
        [0, 0.086 * s],
      ]
    : [
        [0, -0.01 * s],
        [0.044 * s, 0, null, 1],
        [0.038 * s, 0.032 * s],
        [0.033 * s, 0.064 * s],
        [0, 0.072 * s],
      ];
  const neckMesh = K.solid(K.mesh(neckPivot, turnedGeometry(K, neckProfile, 18), plumageMat));
  neckMesh.name = `${name}.neckMesh`;

  const headPivot = K.anchor(neckPivot, `${name}.head`, 0, 0.062 * s, 0.012 * s);
  const [hsx, hsy, hsz] = spec.headScale;
  const craniumGeo = beadGeometry((carved ? 0.0375 : 0.036) * s * hsx, (carved ? 0.036 : 0.034) * s * hsy, (carved ? 0.048 : 0.046) * s * hsz, 18);
  const cranium = K.solid(K.mesh(headPivot, craniumGeo, plumageMat, 0, 0.013 * s, 0.005 * s));
  cranium.name = `${name}.cranium`;

  // Distinct slightly flattened sculptural crown & nape feathers (subtly flush on carved wood).
  const crownGeo = beadGeometry((carved ? 0.030 : 0.032) * s * hsx, (carved ? 0.016 : 0.018) * s * hsy, (carved ? 0.041 : 0.042) * s * hsz, 14);
  const crown = K.solid(K.mesh(headPivot, crownGeo, sheenMat, 0, (carved ? 0.028 : 0.031) * s * hsy, 0.002 * s));
  crown.name = `${name}.crown`;

  if (spec.facialDisc) {
    for (const sx of [-1, 1]) {
      const disc = K.solid(K.mesh(headPivot, beadGeometry(0.026 * s, 0.028 * s, 0.014 * s, 14), hackleMat, sx * 0.02 * s, 0.016 * s, 0.034 * s));
      disc.name = `${name}.disc${sx > 0 ? 'L' : 'R'}`;
    }
  }
  if (spec.earTufts) {
    for (const sx of [-1, 1]) {
      const tuftGeo = sweepGeometry(K, [
        [sx * 0.026 * s, 0.032 * s, 0.01 * s],
        [sx * 0.042 * s, 0.056 * s, 0.002 * s],
        [sx * 0.05 * s, 0.074 * s, -0.006 * s],
      ], { width: (u) => (0.014 - 0.01 * u) * s, thick: (u) => (0.009 - 0.006 * u) * s, side: [0, 0, 1], radial: 8, tubular: 8 });
      K.solid(K.mesh(headPivot, tuftGeo, plumageMat)).name = `${name}.tuft${sx > 0 ? 'L' : 'R'}`;
    }
  }

  // Curved stout upper beak + articulated lower mandible.
  const bLen = spec.beakLength;
  const bDep = spec.beakDepth;
  const bCur = spec.beakCurve;
  const beakBaseZ = 0.042 * s * hsz;
  const beakBaseY = 0.012 * s * hsy;

  const upperBeakGeo = sweepGeometry(K, [
    [0, beakBaseY + bDep * 0.16, beakBaseZ - 0.008 * s],
    [0, beakBaseY + bDep * 0.20, beakBaseZ + bLen * 0.38],
    [0, beakBaseY + bDep * 0.05 - bCur * 0.34, beakBaseZ + bLen * 0.76],
    [0, beakBaseY - bCur, beakBaseZ + bLen],
  ], {
    width: (u) => Math.max(0.0024 * s, bDep * (carved ? 0.66 : 0.96) * (1 - 0.84 * Math.pow(u, 1.15))),
    thick: (u) => Math.max(0.0022 * s, bDep * (carved ? 0.84 : 0.72) * (1 - 0.80 * Math.pow(u, 1.32))),
    side: [1, 0, 0],
    radial: 10,
    tubular: 12,
  });
  const upperBeak = K.solid(K.mesh(headPivot, upperBeakGeo, beakMat));
  upperBeak.name = `${name}.upperBeak`;

  // Subtle nasal bristles along upper culmen base (classic raven feature).
  if (speciesKey === 'raven' || speciesKey === 'crow') {
    const bristleGeo = sweepGeometry(K, [
      [0, beakBaseY + bDep * 0.44, beakBaseZ - 0.004 * s],
      [0, beakBaseY + bDep * 0.41, beakBaseZ + bLen * 0.36],
    ], { width: (u) => (0.014 - 0.008 * u) * s, thick: (u) => (0.006 - 0.003 * u) * s, side: [1, 0, 0], radial: 8, tubular: 6 });
    K.solid(K.mesh(headPivot, bristleGeo, hackleMat)).name = `${name}.bristles`;
  }

  const lowerMandiblePivot = K.anchor(headPivot, `${name}.lowerMandible`, 0, beakBaseY - bDep * 0.18, beakBaseZ - 0.004 * s);
  const lowerBeakGeo = sweepGeometry(K, [
    [0, 0, 0],
    [0, -0.002 * s, bLen * 0.45],
    [0, -bCur * 0.55, bLen * 0.86],
  ], {
    width: (u) => Math.max(0.002 * s, bDep * (carved ? 0.56 : 0.78) * (1 - 0.84 * u)),
    thick: (u) => Math.max(0.0018 * s, bDep * (carved ? 0.52 : 0.42) * (1 - 0.78 * u)),
    side: [1, 0, 0],
    radial: 8,
    tubular: 8,
  });
  K.solid(K.mesh(lowerMandiblePivot, lowerBeakGeo, beakMat)).name = `${name}.lowerBeak`;

  const beakTipAnchor = K.anchor(headPivot, `${name}.beakTip`, 0, beakBaseY - bCur, beakBaseZ + bLen);

  // Subtle sculpted supraorbital brow ridges & glossy dark obsidian eyes (natural specular, zero pasted dots!).
  const eyelids = [];
  const eyeX = (spec.facialDisc ? 0.022 : 0.027) * s * hsx;
  const eyeY = 0.021 * s * hsy;
  const eyeZ = (spec.facialDisc ? 0.042 : 0.028) * s * hsz;
  const eyeR = (spec.facialDisc ? 0.0092 : 0.0058) * s;
  for (const sx of [-1, 1]) {
    const sideName = sx > 0 ? 'L' : 'R';
    const eyePivot = K.anchor(headPivot, `${name}.eye${sideName}`, sx * eyeX, eyeY, eyeZ);
    K.solid(K.mesh(eyePivot, beadGeometry(eyeR, eyeR, eyeR, 14), eyeMat)).name = `${name}.eyeball${sideName}`;
    // Sculpted avian supraorbital brow ridge hooding the eye naturally.
    const browGeo = sweepGeometry(K, [
      [sx * eyeR * 0.35, eyeR * 0.85, -eyeR * 0.9],
      [sx * eyeR * 0.72, eyeR * 0.98, 0.0],
      [sx * eyeR * 0.42, eyeR * 0.72, eyeR * 0.95],
    ], { width: 0.0055 * s, thick: 0.0042 * s, side: [0, 1, 0], radial: 6, tubular: 8 });
    K.solid(K.mesh(eyePivot, browGeo, plumageMat)).name = `${name}.eyeBrow${sideName}`;

    // Upper eyelid rotates forward-downward over the eyeball on blink (always valid scale = 1).
    const lidPivot = K.anchor(eyePivot, `${name}.lid${sideName}`, 0, 0, 0);
    const lidGeo = beadGeometry(eyeR * 1.12, eyeR * 0.68, eyeR * 1.12, 10);
    K.solid(K.mesh(lidPivot, lidGeo, eyelidMat, 0, eyeR * 0.56, 0)).name = `${name}.eyelid${sideName}`;
    eyelids.push({ lidPivot, sx });
  }

  // ── Articulated Wings (Carved Single-Surface or Multi-Feather Two-Joint) ───
  const wingBuilder = carved ? buildCarvedWing : buildWing;
  const wingL = wingBuilder(K, torsoTilt, 1, spec, plumageMat, sheenMat, name, torsoLen);
  const wingR = wingBuilder(K, torsoTilt, -1, spec, plumageMat, sheenMat, name, torsoLen);

  // ── Diamond / Wedge Corvid Tail (Carved Scalloped Wedge or 9 Rectrices) ────
  const tailPivot = K.anchor(torsoTilt, `${name}.tail`, 0, 0.008 * s, -0.016 * s);
  const carvedTail = carved ? buildCarvedTail(K, tailPivot, spec, plumageMat, name) : null;
  const tailFeathers = [];
  const tailCount = carvedTail ? 0 : 9;
  for (let i = 0; i < tailCount; i++) {
    const f = i / (tailCount - 1) - 0.5; // -0.5 .. +0.5
    // Classic Corvus corax diamond/wedge tail: long central rectrices stepping cleanly down toward outer feathers.
    const len = spec.tailLength * (1 - 0.34 * Math.pow(Math.abs(f * 2), 1.15));
    const tGeo = featherBladeGeometry(K, len, 0.032 * s, 0.0048 * s, 0, 0.006 * s);
    tGeo.rotateX(PI * 0.5);
    const piv = K.anchor(tailPivot, `${name}.tailF${i}`, f * 0.026 * s, 0, -Math.abs(f) * 0.003 * s);
    const tm = K.solid(K.mesh(piv, tGeo, Math.abs(f) < 0.22 ? sheenMat : plumageMat));
    tm.name = `${name}.tailMesh${i}`;
    tm.rotation.z = -PI * 0.5;
    tailFeathers.push({ piv, f });
  }

  // Mark every mesh nxNoBake so articulated rig stays dynamic and batching-safe.
  g.traverse((o) => {
    if (o.isMesh) {
      o.userData.nxNoBake = true;
      if (carved && (o.name.endsWith('.carved') || o.name.endsWith('.tailCarved'))) {
        o.userData.nxDynamicVertices = true;
      }
    }
  });

  // ── Frame-Pure Zero-Allocation Pose Setter ──────────────────────────────────
  const poseScratch = { ...BIRD_DEFAULT_POSE };
  const wings = [wingL, wingR];
  const idleOmega = (loopPeriod, targetPeriod) => {
    if (loopPeriod > 0) {
      const cycles = Math.max(1, Math.round(loopPeriod / targetPeriod));
      return (TAU * cycles) / loopPeriod;
    }
    return TAU / targetPeriod;
  };

  function setPose(input = null) {
    const headYaw = input?.headYaw ?? BIRD_DEFAULT_POSE.headYaw;
    const headPitch = input?.headPitch ?? BIRD_DEFAULT_POSE.headPitch;
    const headRoll = input?.headRoll ?? BIRD_DEFAULT_POSE.headRoll;
    const wingSpread = clamp(input?.wingSpread ?? BIRD_DEFAULT_POSE.wingSpread, 0, 1);
    const wingFlap = clamp(input?.wingFlap ?? BIRD_DEFAULT_POSE.wingFlap, -1, 1);
    const tailFan = clamp(input?.tailFan ?? BIRD_DEFAULT_POSE.tailFan, 0, 1);
    const ruffle = clamp(input?.ruffle ?? BIRD_DEFAULT_POSE.ruffle, 0, 1);
    const crouch = clamp(input?.crouch ?? BIRD_DEFAULT_POSE.crouch, 0, 1);
    const blink = clamp(input?.blink ?? BIRD_DEFAULT_POSE.blink, 0, 1);
    const beakOpen = clamp(input?.beakOpen ?? BIRD_DEFAULT_POSE.beakOpen, 0, 1);

    // 1. Crouch leg flexion keeping feet locked strictly at y = 0.
    const ankleBend = -0.34 - crouch * 0.42;
    const kneeBend = 0.72 + crouch * 0.76;
    for (let i = 0; i < legs.length; i++) {
      legs[i].anklePivot.rotation.x = ankleBend;
      legs[i].kneePivot.rotation.x = kneeBend;
    }
    const hipY = restHipY - crouch * 0.042 * s;
    const hipZ = -0.015 * s + crouch * 0.018 * s;
    bodyRoot.position.set(0, hipY, hipZ);

    // 2. Torso pitch (tilts more horizontal as bird crouches or spreads wings for flight).
    const baseTorsoX = (PI * 0.5 - spec.torsoPitch) + crouch * 0.34 + wingSpread * 0.26;
    torsoTilt.rotation.set(baseTorsoX, 0, 0);

    // 3. Two-joint neck + head counter-stabilization & orientation.
    const neckCompX = -(baseTorsoX * 0.62);
    neckPivot.rotation.set(neckCompX + headPitch * 0.35, headYaw * 0.38, headRoll * 0.25);
    headPivot.rotation.set(headPitch * 0.65 - baseTorsoX * 0.32, headYaw * 0.62, headRoll * 0.75);

    // 4. Beak opening & eyelid blink (pure rotation, zero degenerate scaling).
    lowerMandiblePivot.rotation.x = beakOpen * 0.38;
    for (let i = 0; i < eyelids.length; i++) {
      eyelids[i].lidPivot.rotation.x = -0.58 + blink * 1.12;
      eyelids[i].lidPivot.rotation.z = eyelids[i].sx * (-0.32 + blink * 0.44);
    }

    // 5. Hackle ruffling.
    for (let i = 0; i < hackleBlades.length; i++) {
      const hb = hackleBlades[i];
      hb.piv.rotation.x = hb.basePitch + (ruffle * 0.55 + beakOpen * 0.16) * (hb.scale ?? 1.0);
    }

    // 6. Articulated two-joint wings inside `torsoTilt` space (+Y neck, -Y tail, -Z dorsal back, ±X lateral):
    // Folded (0): sleek tucked corvid flanks with layered overlapping primaries;
    // Spread (1): graceful cambered gull-dihedral soaring wing arc (inner wing rises slightly,
    // forearm arches smoothly, swept wrist with subtly upturned slotted primary tips!).
    const flapRad = wingFlap * (0.12 + 0.52 * wingSpread);
    for (let wi = 0; wi < wings.length; wi++) {
      const wing = wings[wi];
      if (wing.morph) {
        wing.morph(wingSpread, flapRad);
        continue;
      }
      const sd = wing.side;
      // Z rotation swings wing from ±X down along flank (-1.56) when perched, slight natural sweep-back (-0.08) in soaring flight.
      const shRoll = sd * lerp(-1.56, -0.08, wingSpread);
      // Y rotation wraps folded wing smoothly against lateral flank (+0.62) without protruding dorsal points; in flight gives dihedral (+0.26) + flap!
      const shYaw = sd * (lerp(0.62, 0.26, wingSpread) - flapRad);
      const shPitch = lerp(0.12, -0.18, wingSpread) - wingFlap * 0.14 * wingSpread;
      wing.shoulder.rotation.set(shPitch, shYaw, shRoll);
      wing.shoulder.position.set(sd * lerp(0.036, 0.056, wingSpread) * s, lerp(torsoLen * 0.62, torsoLen * 0.70, wingSpread), lerp(-0.008, -0.020, wingSpread) * s);

      // Z-fold wing compaction when perched so folded wingtips rest neatly above the tail base (strictly above y = 0).
      const shFoldScale = lerp(0.52, 1.0, wingSpread);
      const elFoldScale = lerp(0.66, 1.0, wingSpread);
      wing.shoulder.scale.set(shFoldScale, 1, 1);
      wing.elbow.scale.set(elFoldScale, 1, 1);

      // Cambered gull-wing bend at elbow in soaring flight (-0.28 downward camber + gentle rearward sweep)!
      const elRoll = sd * lerp(-0.02, -0.14, wingSpread);
      const elYaw = sd * (lerp(-0.04, -0.28, wingSpread) + flapRad * 0.28);
      wing.elbow.rotation.set(0, elYaw, elRoll);

      // Swept wrist / hand with slight aerodynamic washout & upturned soaring wingtips.
      const haRoll = sd * lerp(-0.02, -0.18, wingSpread);
      const haYaw = sd * (lerp(-0.04, 0.16, wingSpread) + flapRad * 0.36);
      wing.hand.rotation.set(0, haYaw, haRoll);

      // Secondaries tuck sleekly when folded, fan rearward (-Y) into a continuous cambered airfoil when spread.
      for (let i = 0; i < wing.secondaries.length; i++) {
        const sc = wing.secondaries[i];
        sc.piv.rotation.z = sd * lerp(-0.04, -1.16 + 0.14 * sc.f, wingSpread);
        sc.piv.rotation.y = sd * lerp(0.02, 0.08, wingSpread);
      }

      // Slotted primary flight feathers bundle into a sleek layered tip when folded, and splay with
      // subtle upward thermal curl at the outermost tips when soaring!
      for (let i = 0; i < wing.primaries.length; i++) {
        const pr = wing.primaries[i];
        const fanZ = lerp(-0.03 * pr.f, 0.18 - 0.72 * pr.f, wingSpread);
        pr.piv.rotation.z = sd * fanZ;
        pr.piv.rotation.y = sd * lerp(0, 0.14 * (1 - pr.f), wingSpread);
      }
    }

    // 7. Tail balance pitch and broad corvid wedge fan (sleek downward-sweeping wedge when perched, strictly above y = 0!).
    const tailPitch = 0.44 - wingSpread * 0.40 - crouch * 0.10;
    tailPivot.rotation.set(tailPitch, 0, 0);
    if (carvedTail) {
      carvedTail(tailFan);
    } else {
      const maxFan = 0.05 + tailFan * 0.82;
      for (let i = 0; i < tailFeathers.length; i++) {
        const tf = tailFeathers[i];
        tf.piv.rotation.z = tf.f * maxFan;
      }
    }
  }

  /**
   * Frame-pure, zero-allocation perched idle motion.
   * When `loopPeriod > 0`, all harmonic frequencies snap to exact integer cycles for bit-exact
   * seamless loop closure.
   */
  function evalIdle(t, optsIdle = null) {
    const loopPeriod = optsIdle?.loopPeriod ?? 0;
    const seed = optsIdle?.seed ?? 0;
    const ph = seed * 1.6180339887;
    // Wrap time strictly onto [0, loopPeriod) when periodic so t = 0 and t = k * loopPeriod
    // are bit-identical and C^infinity continuous across every integer-harmonic channel.
    const time = loopPeriod > 0 ? ((t % loopPeriod) + loopPeriod) % loopPeriod : t;

    const wBreath = idleOmega(loopPeriod, 3.4);
    const wLook1 = idleOmega(loopPeriod, 11.0);
    const wLook2 = idleOmega(loopPeriod, 6.7);
    const wRoll = idleOmega(loopPeriod, 22.0);
    const wBlink = idleOmega(loopPeriod, 4.8);
    const wRuffle = idleOmega(loopPeriod, 15.0);

    const breath = 0.5 + 0.5 * sin(wBreath * time + ph);
    // Inquisitive corvid head turns: smooth plateaus with lively tilted curiosity.
    const lookWave = sin(wLook1 * time + ph * 0.7) + 0.45 * sin(wLook2 * time + ph * 1.9);
    const headYaw = clamp(lookWave * 0.34, -0.58, 0.58);
    const headPitch = -0.06 + 0.12 * sin(wLook2 * time + ph * 1.1) - 0.04 * breath;
    const headRoll = 0.16 * sin(wRoll * time + ph * 2.3) * Math.max(0, sin(wLook2 * time + ph));

    // Periodic crisp eye blink (~140 ms blink window every ~4.8 s).
    const blinkCycle = ((wBlink * time + ph) % TAU + TAU) % TAU;
    const blinkWindow = blinkCycle < 0.24 ? sin((blinkCycle / 0.24) * PI) : 0;

    // Subtle throat hackle breathing & occasional feather settle.
    const ruffleWave = Math.max(0, sin(wRuffle * time + ph * 0.4));
    const ruffle = 0.08 + 0.06 * breath + 0.24 * Math.pow(ruffleWave, 8);

    poseScratch.headYaw = headYaw;
    poseScratch.headPitch = headPitch;
    poseScratch.headRoll = headRoll;
    poseScratch.wingSpread = 0.015 * Math.pow(ruffleWave, 8);
    poseScratch.wingFlap = 0;
    poseScratch.tailFan = 0.1 + 0.06 * breath;
    poseScratch.ruffle = ruffle;
    poseScratch.crouch = 0.03 * breath;
    poseScratch.blink = blinkWindow;
    poseScratch.beakOpen = 0;

    setPose(poseScratch);
    return poseScratch;
  }

  // Apply clean perched rest pose immediately so initial state is valid.
  setPose(BIRD_DEFAULT_POSE);

  const perchAnchor = K.anchor(g, `${name}.perch`, 0, 0, 0);
  tagAnchors(g, {
    rest: [
      {
        name: 'leftTalonContact',
        at: [footSpacing, 0, 0],
        y: [0, 1, 0],
        z: [0, 0, 1],
        kind: 'foot',
        width: 0.04 * s,
        depth: 0.07 * s,
      },
      {
        name: 'rightTalonContact',
        at: [-footSpacing, 0, 0],
        y: [0, 1, 0],
        z: [0, 0, 1],
        kind: 'foot',
        width: 0.04 * s,
        depth: 0.07 * s,
      },
    ],
  });

  return expose(
    g,
    { setPose, evalIdle },
    {
      perch: perchAnchor,
      beakTip: beakTipAnchor,
      head: headPivot,
      leftFoot: footL,
      rightFoot: footR,
      tail: tailPivot,
    },
    {
      species: spec.species,
      label: spec.label,
      length: spec.length * scaleMul,
      wingspan: spec.wingspan * scaleMul,
      height: spec.height * scaleMul,
    },
  );
}

/**
 * Convenience constructor for a sculptural glossy-black Common Raven (`length ~0.58 m`,
 * `wingspan ~1.15 m`) ready to perch on a bust, cornice, or window sill.
 */
export function createRaven(K, parent, opts = {}) {
  return createPerchingBird(K, parent, { ...opts, species: 'raven' });
}
