/**
 * NEngine Sculptural Architectural Figures (1:1 Metres)
 *
 * Austere plain ovoid head (silhouette-driven characterisation via hair, glasses, hats,
 * collars, tailored coats/jackets, split coat tails, and articulated 3-panel aprons),
 * fuller tailored architectural wool/linen proportions, beveled shoes with articulated
 * Perry 4-rocker forefoot toe-boxes, and seamless 2-mesh sculptural hands (`HAND_PRESETS`).
 *
 * Directly integrated with `NEngine/src/kinematics/`:
 * - White & Panjabi (1990) 3-bone spine hierarchy (`lumbar -> thoracic -> cervical -> head`)
 *   with strict +/- 8 deg lumbar facet yaw cap
 * - Tolani et al. (2000) swivel-angle 2-bone soft-reach IK (`solve2BoneSoftIK`)
 * - Perry & Burnfield (2010) 4-rocker foot roll + forefoot `toePivot` flexion
 * - Duhamel follow-through coat-tail & garment lag (`pose.garmentLag`)
 *
 * A figure is posed purely via `figure.applyPose(pose)` using plain stage-frame data so
 * poses can be blended, hashed, and replayed in any order with zero per-frame allocations.
 */

import * as T from '../core/three.js';
import { clamp, lerp, lerpAngle, glide, pi } from '../core/math.js';
import { solve2BoneSoftIK, distributeSpine } from '../kinematics/index.js';
import { tagHead } from '../validation/spatial_tags.js';
import { uid } from '../library/common.js';
import { GARMENT_CUTS, dressFigure } from './clothing.js';
import { dressHair } from './hair.js';
import { wearFootwear } from './footwear.js';
import {
  BLEND_W,
  NATURAL_HAND_SCALE,
  blendArticulatedShape,
  blendMittShapeTo,
  blendShapeTo,
  createHandShapeBuffer,
  createMittBlendBuffer,
  girthOfBuild,
  handForm,
  ownHandShape,
  rememberBlend,
} from './hand_model.js';
import { HAND_POSES } from './hand_poses.js';
import { buildArticulatedHand } from './hand_mesh.js';
import { materializeSpineDistribution } from './pose_schema.js';
import { adjustRestHands, registerApplyPose } from './body_outline.js';

/** Height of the resting hip over `RIG.hipY`, in rig units. */
const REST_RISE = 0.0083;

export const RIG = Object.freeze({
  height: 1.768,
  hipY: 0.944,
  ankleY: 0.096,
  thigh: 0.432,
  shin: 0.428,
  upperArm: 0.321,
  forearm: 0.347,
  shoulderX: 0.184,
  shoulderY: 0.46,
  lumbarY: 0.21,
  cervicalY: 0.30,
  headFromCervicalY: 0.178,
  hipX: 0.092,
  headY: 0.688,
  headR: 0.136,
  heel: 0.055,
  ball: 0.118,
  toe: 0.192,
  seatDrop: 0.082,
  stance: 0.098,
  handLength: 0.134,
});

/** Natural ANSUR II adult arm lengths at `RIG.height` (forearm/upper-arm ratio = 0.862). */
export const NATURAL_ARM = Object.freeze({ upperArm: 0.325, forearm: 0.280 });

/** Named trunk build silhouettes for `createFigure({ trunkShape })`. */
export const TRUNK_SHAPES = Object.freeze({
  slender: Object.freeze({ build: 0.88, shoulderScale: 0.94, depthScale: 0.90 }),
  average: Object.freeze({ build: 1.00, shoulderScale: 1.00, depthScale: 1.00 }),
  broad: Object.freeze({ build: 1.14, shoulderScale: 1.10, depthScale: 1.10 }),
});

/** Supported standing/seated/aged postures for `createFigure({ posture })` and `restPose()`. */
export const FIGURE_POSTURES = Object.freeze(['standing', 'seated', 'elder']);

/** Supported hat styles for `createFigure({ hat })`. */
export const HAT_STYLES = Object.freeze(['fedora', 'flatcap', 'flatCap', 'topHat', 'beret', 'sunHat']);

// Tailored architectural wool & woven-linen wardrobe tones (zero glaring flat white).
export const GARMENT_SWATCHES = Object.freeze({
  charcoal: Object.freeze({ color: '#58524B', tex: 'woolTwill', roughness: 0.88 }),
  slate: Object.freeze({ color: '#6E7C86', tex: 'woolTwill', roughness: 0.88 }),
  walnut: Object.freeze({ color: '#7A624E', tex: 'woolTwill', roughness: 0.88 }),
  ochre: Object.freeze({ color: '#A68856', tex: 'woolTwill', roughness: 0.88 }),
  umber: Object.freeze({ color: '#755D49', tex: 'woolTwill', roughness: 0.88 }),
  espresso: Object.freeze({ color: '#463C35', tex: 'woolTwill', roughness: 0.89 }),
  stone: Object.freeze({ color: '#8F867A', tex: 'linen', roughness: 0.88 }),
  oatmeal: Object.freeze({ color: '#9E9484', tex: 'linen', roughness: 0.89 }),
});

function buildGarmentMaterial(K, swatchKey) {
  const spec = GARMENT_SWATCHES[swatchKey] || GARMENT_SWATCHES.charcoal;
  const matName = `garment.${swatchKey}`;
  const map = K.tex?.[spec.tex] || null;
  if (map) {
    const m = K.mapped(map, spec.roughness, 0.01, { color: spec.color, name: matName });
    if (!m.name) m.name = matName;
    return m;
  }
  const m = K.mat(spec.color, spec.roughness, 0.01, { name: matName });
  if (!m.name) m.name = matName;
  return m;
}

const shape = (curl, cup, thumbAbduct, thumbOppose, grasp, wristPitch = 0, wristYaw = 0) =>
  Object.freeze({ curl, cup, thumbAbduct, thumbOppose, wristPitch, wristYaw, grasp: Object.freeze(grasp) });

// Hand shapes. `grasp` is the contact point in the hand frame (wrist origin, +Z fingers, -Y palm).
export const HAND_PRESETS = Object.freeze({
  relaxed: shape(0.5, 0.28, 0.12, 0.25, [0, -0.02, 0.062]),
  rest_flat: shape(0.12, 0.05, 0.25, 0.1, [0, -0.014, 0.055]),
  writing_pinch: shape(1.2, 0.45, 0.35, 1.1, [0, -0.026, 0.07]),
  type_hover: shape(0.6, 0.2, 0.25, 0.2, [0, -0.03, 0.095], -0.12),
  handle_grip: shape(1.45, 0.4, 0.22, 1.08, [0, -0.024, 0.058]),
  cup_cradle: shape(0.9, 0.55, 0.3, 0.6, [0, -0.024, 0.062]),
  book_hold: shape(0.25, 0.1, 0.4, 0.3, [0, -0.016, 0.06]),
  open_gesture: shape(0.1, 0.1, 0.6, 0.05, [0, -0.014, 0.06]),
  lever_pull: shape(1.5, 0.45, 0.2, 1.15, [0, -0.025, 0.056]),
});

export function resolveHandShape(value) {
  if (!value) return HAND_PRESETS.relaxed;
  if (typeof value === 'string') return HAND_PRESETS[value] || HAND_POSES[value] || HAND_PRESETS.relaxed;
  return value;
}

export function blendHandShape(a, b, w) {
  const A = resolveHandShape(a);
  const B = resolveHandShape(b);
  if (w <= 0) return A;
  if (w >= 1) return B;
  if (A.joints || B.joints) return blendArticulatedShape(A, B, w);
  const fingertip = lerp(A.fingertip || 0, B.fingertip || 0, w);
  // Articulated hands blend the joints of both ends; the mitt reads the fields below.
  return rememberBlend({
    ...(fingertip ? { fingertip } : null),
    curl: lerp(A.curl, B.curl, w),
    cup: lerp(A.cup, B.cup, w),
    thumbAbduct: lerp(A.thumbAbduct, B.thumbAbduct, w),
    thumbOppose: lerp(A.thumbOppose, B.thumbOppose, w),
    wristPitch: lerp(A.wristPitch, B.wristPitch, w),
    wristYaw: lerp(A.wristYaw, B.wristYaw, w),
    grasp: [lerp(A.grasp[0], B.grasp[0], w), lerp(A.grasp[1], B.grasp[1], w), lerp(A.grasp[2], B.grasp[2], w)],
  }, A, B, w);
}

/**
 * Hand shape of a reach or a release: opens from `from` by `openW`, then closes onto `to` by
 * `closeW`. The mitt blends exactly those two steps. An articulated hand reads the phase `u`
 * and the real `seconds` instead and opens only as far as its joint rates allow, with the
 * widest aperture at `peak`.
 */
export function reachHandShape(from, to, { openW, closeW, u, seconds, peak = 0.75 }) {
  const shape = blendHandShape(blendHandShape(from, HAND_PRESETS.open_gesture, openW), to, closeW);
  const a = resolveHandShape(from), b = resolveHandShape(to);
  if (!(u > 0)) return a;
  if (u >= 1) return b;
  return rememberBlend({
    ...(shape.fingertip ? { fingertip: shape.fingertip } : null),
    curl: shape.curl, cup: shape.cup, thumbAbduct: shape.thumbAbduct, thumbOppose: shape.thumbOppose, wristPitch: shape.wristPitch, wristYaw: shape.wristYaw,
    grasp: [shape.grasp[0], shape.grasp[1], shape.grasp[2]],
  }, a, b, u, seconds, peak);
}

// ── Seamless two-mesh sculptural hand (mitt + articulated thumb) ─────────────
const MITT_SEGS = 14;
const CURL_START = 0.42;
const STATION_S = [0, 0.12, 0.34, 0.56, 0.78, 0.92];
const STATION_A = [0.022, 0.0265, 0.038, 0.0375, 0.0335, 0.025];
const STATION_B = [0.019, 0.0165, 0.014, 0.012, 0.0105, 0.009];

function station(table, s) {
  if (s <= 0) return table[0];
  for (let i = 0; i < STATION_S.length - 1; i++) {
    if (s <= STATION_S[i + 1]) {
      const u = (s - STATION_S[i]) / (STATION_S[i + 1] - STATION_S[i]);
      const k = u * u * (3 - 2 * u);
      return lerp(table[i], table[i + 1], k);
    }
  }
  return table[table.length - 1];
}

const MITT_RINGS = (() => {
  const rings = [{ s: 0, back: 0.012, scale: 0.72 }];
  for (const s of [0, 0.06, 0.12, 0.23, 0.34, 0.45, 0.56, 0.67, 0.78, 0.85, 0.92]) {
    rings.push({ s, back: 0, scale: 1 });
  }
  for (const u of [0.5, 0.866]) rings.push({ s: 0.92 + 0.08 * u, back: 0, scale: Math.sqrt(1 - u * u) });
  return rings;
})();

const MITT_INDEX = (() => {
  const idx = [];
  const R = MITT_RINGS.length;
  const tip = 1 + R * MITT_SEGS;
  for (let j = 0; j < MITT_SEGS; j++) idx.push(0, 1 + ((j + 1) % MITT_SEGS), 1 + j);
  for (let r = 0; r < R - 1; r++) {
    for (let j = 0; j < MITT_SEGS; j++) {
      const a = 1 + r * MITT_SEGS + j;
      const b = 1 + r * MITT_SEGS + ((j + 1) % MITT_SEGS);
      const c = b + MITT_SEGS;
      const d = a + MITT_SEGS;
      idx.push(a, b, c, a, c, d);
    }
  }
  for (let j = 0; j < MITT_SEGS; j++) {
    idx.push(1 + (R - 1) * MITT_SEGS + j, 1 + (R - 1) * MITT_SEGS + ((j + 1) % MITT_SEGS), tip);
  }
  return idx;
})();

// Pre-allocated centreline buffers for zero-GC hand deformation.
const _handSteps = 48;
const _handYs = new Float64Array(_handSteps + 1);
const _handZs = new Float64Array(_handSteps + 1);
const _handTh = new Float64Array(_handSteps + 1);

function buildHand(K, end, material, side, name) {
  const root = K.anchor(end, `${name}.hand`);
  const count = 2 + MITT_RINGS.length * MITT_SEGS;
  const geo = new T.BufferGeometry();
  const position = new T.Float32BufferAttribute(new Float32Array(count * 3), 3);
  geo.setAttribute('position', position);
  geo.setAttribute('uv', new T.Float32BufferAttribute(new Float32Array(count * 2), 2));
  geo.setIndex(MITT_INDEX);
  const mitt = K.solid(K.mesh(root, geo, material));
  mitt.name = `${name}.mitt`;
  mitt.userData.nxDynamicGeometry = true;
  mitt.userData.nxNoBake = true;
  root.userData.nxDynamic = true;
  mitt.frustumCulled = false;

  const thumb = K.dynamic(root, `${name}.thumb`, -side * 0.027, -0.004, 0.034);
  thumb.rotation.order = 'YXZ';
  const cap = K.lathe(
    thumb,
    material,
    [
      [0, -0.0125],
      [0.0088, -0.0088],
      [0.0125, 0],
      [0.0098, 0.04],
      [0.0068, 0.047],
      [0, 0.05],
    ],
    0,
    0,
    0,
    10,
  );
  cap.rotation.x = pi / 2;
  cap.name = `${name}.thumbMesh`;

  const L = RIG.handLength;
  const rig = { root, mitt, thumb, side, shape: null, curl: null, cup: null };

  rig.setShape = (value) => {
    const p = resolveHandShape(value);
    rig.shape = p;
    root.rotation.set(p.wristPitch, -side * p.wristYaw, 0);
    thumb.rotation.set(0.75 * p.thumbOppose, -side * (0.45 + 0.5 * p.thumbAbduct), 0);
    const press = p.fingertip || 0;
    const pad = press ? p.grasp : null;
    // A pooled blend may reuse the same mutable grasp array at another weight.
    if (p.curl === rig.curl && p.cup === rig.cup && pad === rig.pad && press === rig.press) return;
    rig.pad = pad && !Object.isFrozen(pad) ? null : pad;
    rig.press = press;
    rig.curl = p.curl;
    rig.cup = p.cup;

    const arr = position.array;
    _handYs[0] = 0;
    _handZs[0] = 0;
    _handTh[0] = 0;
    for (let i = 1; i <= _handSteps; i++) {
      const sm = (i - 0.5) / _handSteps;
      const u = clamp((sm - CURL_START) / (1 - CURL_START));
      const angle = p.curl * u * u * u * (10 + u * (-15 + 6 * u));
      _handYs[i] = _handYs[i - 1] - (Math.sin(angle) * L) / _handSteps;
      _handZs[i] = _handZs[i - 1] + (Math.cos(angle) * L) / _handSteps;
      const ue = clamp((i / _handSteps - CURL_START) / (1 - CURL_START));
      _handTh[i] = p.curl * ue * ue * ue * (10 + ue * (-15 + 6 * ue));
    }

    arr[0] = 0;
    arr[1] = 0;
    arr[2] = -0.018;
    for (let r = 0; r < MITT_RINGS.length; r++) {
      const ring = MITT_RINGS[r];
      const f = clamp(ring.s) * _handSteps;
      const idx = Math.min(_handSteps - 1, Math.floor(f));
      const frac = f - idx;
      let cy = lerp(_handYs[idx], _handYs[idx + 1], frac);
      let cz = lerp(_handZs[idx], _handZs[idx + 1], frac);
      let angle = lerp(_handTh[idx], _handTh[idx + 1], frac);
      let cx = 0;
      let a = station(STATION_A, ring.s) * ring.scale;
      if (pad && ring.s > 0.45) {
        // Arch from the knuckles to the playing surface. Distribute the
        // quarter turn evenly so rings don't fold over on a short reach.
        const u = (ring.s - 0.45) / 0.55;
        const w = u * u * (3 - 2 * u);
        cx = pad[0] * w * press;
        cy = lerp(cy, pad[1] * w + 0.066 * u * u * (1 - u), press);
        cz = lerp(cz, lerp(0.45 * L, pad[2], w) + 0.55 * L * u * (1 - u) ** 2, press);
        angle = lerp(angle, 0.5 * pi * u, press);
        a *= 1 - 0.82 * Math.min(1, w * 1.5) * press;
      }
      const b = station(STATION_B, ring.s) * ring.scale;
      const env = ring.s > 0 && ring.s < 0.92 ? Math.sin((pi * ring.s) / 0.92) ** 2 : 0;
      const upY = Math.cos(angle);
      const upZ = Math.sin(angle);
      for (let j = 0; j < MITT_SEGS; j++) {
        const t = (j / MITT_SEGS) * 2 * pi;
        const ct = Math.cos(t);
        const st = Math.sin(t);
        const x = Math.sign(ct) * a * Math.abs(ct) ** 0.83;
        const y =
          Math.sign(st) * b * Math.abs(st) ** 0.83 -
          p.cup * 0.35 * a * (x / (a || 1)) ** 2 * env;
        const k = (1 + r * MITT_SEGS + j) * 3;
        arr[k] = cx + x;
        arr[k + 1] = cy + upY * y;
        arr[k + 2] = cz + upZ * y - ring.back;
      }
    }
    const k = (count - 1) * 3;
    arr[k] = pad ? pad[0] * press : 0;
    arr[k + 1] = pad ? lerp(_handYs[_handSteps], pad[1], press) : _handYs[_handSteps];
    arr[k + 2] = pad ? lerp(_handZs[_handSteps], pad[2], press) : _handZs[_handSteps];
    position.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
  };

  rig.setShape('relaxed');
  return rig;
}

// ── Sculpted tapered Oxford / dress shoe & boot with Perry 4-rocker toe pivot ─
function _extrudeSideProfile(K, shape, width, bevelSize, bevelThickness) {
  const depth = Math.max(0.008, width - 2 * bevelThickness);
  const geo = new T.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelSize,
    bevelThickness,
    bevelSegments: 4,
    curveSegments: 16,
  });
  // Shape space: X = shoe forward (+Z in foot space), Y = vertical (+Y in foot space).
  // Extrude along +Z, center on width, then rotate +90 deg around Y -> shape +X maps to foot +Z?
  // Wait: rotateY(-PI/2) maps (x, y, z) -> (-z, y, x), so shape +X -> foot +Z, centered width -> foot X.
  geo.translate(0, 0, -depth * 0.5);
  geo.rotateY(-Math.PI * 0.5);
  geo.computeVertexNormals();
  return K.ensureOutward(geo);
}

function buildShoe(K, end, { shoeMat, soleMat, trouserMat, footwear = 'formal', name }) {
  // Refined tapered ankle joint bridging trouser cuff smoothly into shoe collar.
  K.egg(end, trouserMat, 0, 0.006, -0.002, 0.043, 0.036, 0.045, 12).name = `${name}.ankleCap`;

  // Ground plane is strictly y = soleBot = -RIG.ankleY = -0.096.
  const soleBot = -RIG.ankleY;
  const isCasual = footwear === 'casual';
  const heelH = isCasual ? 0.012 : 0.018;
  const soleH = 0.010;
  const bSoleS = 0.0022;
  const bSoleT = 0.0032;

  // 1. Sleek stacked dress heel + arched waist sole (flush under upper, zero pancake overhang).
  const soleShape = new T.Shape();
  soleShape.moveTo(-0.048 + bSoleS, soleBot + bSoleS);
  soleShape.lineTo(-0.002 - bSoleS, soleBot + bSoleS);
  if (isCasual) {
    soleShape.lineTo(RIG.ball + 0.004, soleBot + bSoleS);
  } else {
    // Authentic dress-shoe arch lift between heel breast and forefoot ball
    soleShape.lineTo(0.004, soleBot + 0.007 + bSoleS);
    soleShape.lineTo(0.046, soleBot + 0.006 + bSoleS);
    soleShape.lineTo(0.068, soleBot + bSoleS);
    soleShape.lineTo(RIG.ball + 0.004, soleBot + bSoleS);
  }
  soleShape.lineTo(RIG.ball + 0.004, soleBot + soleH - bSoleS);
  soleShape.lineTo(0.004, soleBot + heelH - bSoleS);
  soleShape.lineTo(-0.048 + bSoleS, soleBot + heelH - bSoleS);
  soleShape.closePath();
  const midSoleGeo = _extrudeSideProfile(K, soleShape, 0.074, bSoleS, bSoleT);
  midSoleGeo.computeBoundingBox();
  midSoleGeo.translate(0, soleBot - midSoleGeo.boundingBox.min.y, 0);
  const midSoleMesh = K.mesh(end, midSoleGeo, soleMat);
  midSoleMesh.name = `${name}.midSole`;

  // 2. Continuous sculpted Oxford / dress shoe hindfoot, quarter & instep vamp (one clean beveled last).
  const bUpS = 0.0065;
  const bUpT = 0.0115;
  const upperShape = new T.Shape();
  const yBase = soleBot + soleH - 0.001 + bUpS;
  const yHeelSeat = soleBot + heelH - 0.002 + bUpS;
  const zBack = -0.047 + bUpS;
  const zBall = RIG.ball + 0.010 - bUpS;
  const yCollar = soleBot + (footwear === 'boot' ? 0.098 : 0.084) - bUpS;
  const yInstep = soleBot + 0.066 - bUpS;
  const yBallTop = soleBot + 0.040 - bUpS;

  upperShape.moveTo(zBack + 0.004, yHeelSeat);
  upperShape.lineTo(zBall, yBase);
  upperShape.lineTo(zBall, yBallTop);
  // Graceful Oxford instep slope from ball up to tongue / ankle throat
  upperShape.bezierCurveTo(
    zBall - 0.036,
    yBallTop + 0.008,
    0.040,
    yInstep + 0.004,
    0.026,
    yCollar - 0.004,
  );
  // Subtle concave ankle quarter dip to rounded Achilles heel counter
  upperShape.quadraticCurveTo(0.002, yCollar - 0.014, -0.028, yCollar - 0.003);
  upperShape.quadraticCurveTo(zBack - 0.004, yCollar - 0.010, zBack, yHeelSeat + 0.020);
  upperShape.quadraticCurveTo(zBack, yHeelSeat, zBack + 0.004, yHeelSeat);
  upperShape.closePath();
  const vampMesh = K.mesh(end, _extrudeSideProfile(K, upperShape, 0.076, bUpS, bUpT), shoeMat);
  vampMesh.name = `${name}.shoeVamp`;

  if (footwear === 'boot') {
    K.lathe(
      end,
      shoeMat,
      [
        [0, soleBot + 0.078],
        [0.042, soleBot + 0.080],
        [0.045, soleBot + 0.145],
        [0.047, soleBot + 0.184],
        [0, soleBot + 0.186],
      ],
      0,
      0,
      -0.004,
      16,
    ).name = `${name}.bootShaft`;
  }

  // 3. Articulated forefoot almond toe-box pivot at metatarsal ball (z = RIG.ball) for Perry Rocker 3 & 4.
  // Keep all toePivot geometry strictly at z >= 0 so upward Rocker 3/4 flexion never dips behind the pivot below y = 0.
  const toePivot = K.dynamic(end, `${name}.toePivot`, 0, soleBot, RIG.ball);

  // Flush thin forefoot sole with subtle dress toe spring at the front tip (min.y === 0.0 exact)
  const foreSoleShape = new T.Shape();
  foreSoleShape.moveTo(bSoleS, bSoleS);
  foreSoleShape.lineTo(0.048, bSoleS);
  foreSoleShape.quadraticCurveTo(0.066 - bSoleS, 0.002, 0.068 - bSoleS, 0.005 + bSoleS);
  foreSoleShape.lineTo(0.064 - bSoleS, soleH + 0.002 - bSoleS);
  foreSoleShape.lineTo(bSoleS, soleH - bSoleS);
  foreSoleShape.closePath();
  const foreSoleGeo = _extrudeSideProfile(K, foreSoleShape, 0.066, bSoleS, bSoleT);
  foreSoleGeo.computeBoundingBox();
  foreSoleGeo.translate(0, -foreSoleGeo.boundingBox.min.y, 0);
  const foreSoleMesh = K.mesh(toePivot, foreSoleGeo, soleMat);
  foreSoleMesh.name = `${name}.foreSole`;

  // Tapered sculpted almond toe cap seated strictly z >= 0 (overlapped smoothly by hindfoot zBall = RIG.ball + 0.010)
  const bToeS = 0.0055;
  const bToeT = 0.0125;
  const toeShape = new T.Shape();
  const yToeBot = soleH + 0.001 + bToeS;
  const yToeBack = 0.040 - bToeS;
  const zTip = 0.070 - bToeS;
  toeShape.moveTo(bToeS, yToeBot);
  toeShape.lineTo(zTip - 0.008, yToeBot + 0.002);
  // Crisp tapered dress-shoe toe dome
  toeShape.bezierCurveTo(
    zTip + 0.002,
    yToeBot + 0.004,
    zTip + 0.001,
    0.022,
    zTip - 0.014,
    0.026,
  );
  toeShape.bezierCurveTo(
    0.032,
    0.033,
    0.012,
    yToeBack,
    bToeS,
    yToeBack,
  );
  toeShape.closePath();
  const toeCapMesh = K.mesh(
    toePivot,
    _extrudeSideProfile(K, toeShape, 0.068, bToeS, bToeT),
    shoeMat,
  );
  toeCapMesh.name = `${name}.toeCap`;

  return toePivot;
}

// ── Headwear, hairstyles & glasses ──────────────────────────────────────────
function addHair(K, head, style, material, name) {
  const egg = (x, y, z, a, b, c, rx = 0) => {
    const o = K.egg(head, material, x, y, z, a, b, c, 16);
    o.rotation.x = rx;
    o.name = `${name}.hair`;
    return o;
  };
  if (style === 'bald') return;
  if (style === 'cropped') {
    egg(0, 0.092, -0.02, 0.103, 0.062, 0.108, 0.3);
    return;
  }
  egg(0, 0.084, -0.026, 0.106, 0.078, 0.112, 0.36);
  egg(0, 0.03, -0.074, 0.094, 0.098, 0.058, 0.22);
  if (style === 'swept') egg(0.012, 0.126, 0.03, 0.082, 0.04, 0.072, 0.1);
  if (style === 'bun') egg(0, 0.1, -0.112, 0.045, 0.045, 0.045);
  if (style === 'long') egg(0, -0.03, -0.082, 0.1, 0.15, 0.058, 0.08);
}

function addGlasses(K, head, name) {
  const { m } = K;
  for (const sx of [-1, 1]) {
    const lens = K.ring(head, m.bronzeDark, sx * 0.037, 0.012, 0.109, 0.027, 0.0026, 20);
    lens.rotation.set(0, sx * 0.16, 0);
    lens.name = `${name}.lensFrame`;
    // From the lens out to a hinge, then back along the side of the head to where the ear would be
    const arm = [[0.063, 0.014, 0.104], [0.090, 0.015, 0.074], [0.1025, 0.016, 0.036], [0.1035, 0.016, -0.002]];
    K.pipe(head, m.bronzeDark, arm.map(([x, y, z]) => [sx * x, y, z]), 0.0018, 6).name = `${name}.temple`;
  }
  K.rod(head, m.bronzeDark, [-0.011, 0.016, 0.114], [0.011, 0.016, 0.114], 0.002, 5).name = `${name}.bridge`;
}

function addHat(K, head, style, name) {
  const { m } = K;
  const hat = K.anchor(head, `${name}.hat`, 0, 0.092, 0);
  if (style === 'fedora') {
    K.egg(hat, m.recess, 0, 0, 0, 0.164, 0.014, 0.146, 20).name = `${name}.brim`;
    K.lathe(
      hat,
      m.coal,
      [
        [0, 0],
        [0.117, 0],
        [0.108, 0.084],
        [0.095, 0.108],
        [0.06, 0.109],
        [0.041, 0.082],
        [0, 0.08],
      ],
      0,
      0,
      0,
      24,
    ).name = `${name}.crown`;
    K.cylOn(hat, m.suit, 0, 0.012, 0, 0.119, 0.026, 24).name = `${name}.band`;
    hat.rotation.set(0.065, 0, 0.09);
  } else if (style === 'topHat') {
    // 1840s gentleman's stovepipe top hat: curled D'Orsay brim, tall bell-crowned silk plush body, satin band.
    const felt = K.mat('#262326', 0.68, 0.03, { name: 'topHat.felt' });
    const band = K.mat('#1B191D', 0.42, 0.05, { name: 'topHat.band' });
    const brim = K.lathe(
      hat,
      felt,
      [
        [0, -0.004],
        [0.112, -0.005],
        [0.148, -0.001],
        [0.160, 0.009],
        [0.156, 0.015],
        [0.140, 0.008],
        [0.108, 0.006],
        [0, 0.006],
      ],
      0,
      0,
      0,
      28,
    );
    brim.scale.set(0.95, 1, 1.08);
    brim.name = `${name}.brim`;
    const crown = K.lathe(
      hat,
      felt,
      [
        [0, 0.002],
        [0.105, 0.002],
        [0.101, 0.052],
        [0.105, 0.125],
        [0.112, 0.168],
        [0.104, 0.176],
        [0, 0.177],
      ],
      0,
      0,
      0,
      28,
    );
    crown.scale.set(0.96, 1, 1.05);
    crown.name = `${name}.crown`;
    const ribbon = K.cylOn(hat, band, 0, 0.008, 0, 0.106, 0.030, 28);
    ribbon.scale.set(0.96, 1, 1.05);
    ribbon.name = `${name}.band`;
    hat.rotation.set(-0.04, 0, 0.03);
  } else if (style === 'beret') {
    // Draped wool beret with asymmetric cant and central stalk.
    const wool = K.mat('#3D3438', 0.90, 0.01, { name: 'beret.wool' });
    const band = K.cylOn(hat, wool, 0, -0.008, 0, 0.103, 0.022, 24);
    band.scale.set(0.96, 1, 1.04);
    band.name = `${name}.band`;
    const cap = K.egg(hat, wool, 0.014, 0.028, -0.006, 0.144, 0.038, 0.144, 24);
    cap.rotation.set(0.08, 0, -0.22);
    cap.name = `${name}.cap`;
    const stem = K.cylOn(hat, wool, 0.024, 0.062, -0.008, 0.006, 0.018, 10);
    stem.rotation.z = -0.22;
    stem.name = `${name}.crown`;
  } else if (style === 'sunHat') {
    // Wide woven straw sun hat with gently drooping brim and ribbon band.
    const straw = K.mat('#C8B07E', 0.86, 0.01, { name: 'sunHat.straw' });
    const ribbonMat = K.mat('#4C3D35', 0.72, 0.02, { name: 'sunHat.ribbon' });
    const brim = K.lathe(
      hat,
      straw,
      [
        [0, 0.002],
        [0.104, 0.002],
        [0.155, -0.002],
        [0.210, -0.018],
        [0.216, -0.012],
        [0.160, 0.006],
        [0.108, 0.012],
        [0, 0.012],
      ],
      0,
      0,
      0,
      32,
    );
    brim.scale.set(0.97, 1, 1.05);
    brim.name = `${name}.brim`;
    const crown = K.lathe(
      hat,
      straw,
      [
        [0, 0.008],
        [0.106, 0.008],
        [0.103, 0.055],
        [0.088, 0.084],
        [0.052, 0.092],
        [0, 0.094],
      ],
      0,
      0,
      0,
      24,
    );
    crown.scale.set(0.96, 1, 1.04);
    crown.name = `${name}.crown`;
    const band = K.cylOn(hat, ribbonMat, 0, 0.012, 0, 0.108, 0.022, 24);
    band.scale.set(0.96, 1, 1.04);
    band.name = `${name}.band`;
    hat.rotation.set(-0.08, 0, 0.03);
  } else {
    // Classic flatcap (`flatcap` or `flatCap`).
    K.egg(hat, m.coal, 0, 0.022, -0.012, 0.12, 0.04, 0.128, 18).name = `${name}.cap`;
    K.egg(hat, m.coal, 0, 0.004, 0.105, 0.075, 0.008, 0.05, 14).name = `${name}.peak`;
  }
  return hat;
}

// The hand target is measured in ribcage space so turning the torso alone
// doesn't shrug the shoulders. Share this curve with the elbow predictor.
export function shoulderSocket(out, dims, pose, hand, stageToChest) {
  const side = hand ? 1 : -1;
  const x = side * dims.shoulderX / dims.scale;
  const y = RIG.shoulderY - RIG.lumbarY;
  if (!dims.articulated) return out.set(x, y, 0);
  out.fromArray(pose.hands[hand].pos).applyMatrix4(stageToChest);
  const reach = glide(.16, .65, out.z);
  const lift = glide(-.28, .42, out.y - y);
  const breath = clamp((pose.shoulderBreath || 0) / dims.scale, -.008, .008);
  return out.set(x - side * .009 * reach, y + .032 * lift + breath, .033 * reach);
}

/**
 * Builds an articulated architectural figure.
 *
 * @param {object} K - Atelier instance from `createAtelier`
 * @param {object} parent - Parent Three.js Object3D
 * Use armPosture: 'relaxed' for a torso-relative hanging elbow through casual
 * reaches. The standard posture retains the original swivel convention.
 * Set upperBody: 'articulated' to move the clavicles with breathing and
 * reaching, and lower the elbows while preserving total arm length.
 * Set hands: 'articulated' for five-digit hands driven by the same shapes; every mitt
 * preset has an articulated counterpart and `HAND_POSES` adds named postures. Their girth
 * follows `build`; `handGirth` (1 is average) and `handTaper` (0 blunt, 1 natural) override it.
 * Figures wear one-piece cloth (`garments: 'continuous'`, see `clothing.js`) by default, with
 * `figure.garments` populated and `figure.panels` holding only `null`s. Set `garments: 'panels'`
 * for the cheaper simple figure of stacked torso shells and separate coat and apron panels (e.g. for
 * crowds, distant figures, or code that drives `figure.panels`).
 * Set hair to an object such as `{ model: 'bob', color: '#43322A' }` for modelled hair (see `dressHair()` in `hair.js`).
 * Set footwear to an object such as `{ kind: 'derby', color: '#5A3420' }` for modelled shoes (see `wearFootwear()` in `footwear.js`).
 * @param {object} [opts] - `{ name, height = 1.72, build = 1, x, y, z, yaw, skin, hair = 'short',
 *   hairColor, glasses, hat: 'fedora' | 'flatcap', collar: 'band' | 'turtleneck' | 'ironGall' | 'lapel',
 *   coat: 'jacket' | 'overcoat' | 'waistcoat' | 'shirt', footwear: 'formal' | 'casual' | 'boot',
 *   wardrobe: 'charcoal' | 'slate' | 'walnut' | 'ochre' | 'umber' | 'espresso' | 'stone' | 'oatmeal',
 *   coatMat, trouserMat, shirtMat, apronMat, shoeMat, apron }`
 */
export function createFigure(K, parent, opts = {}) {
  const {
    height = 1.72,
    trunkShape = 'average',
    hair = 'short',
    collar = 'band',
    coat = 'jacket',
    footwear = 'formal',
    apron = false,
    armPosture = 'standard',
    upperBody = 'classic',
    proportions = 'classic',
    posture: defaultPosture = 'standing',
    hands: handStyle = 'mitt',
    handGirth = null,
    handTaper = 1,
    garments = 'continuous',
  } = opts;
  if (!Object.hasOwn(TRUNK_SHAPES, trunkShape)) {
    throw new RangeError(`createFigure: unknown trunkShape '${trunkShape}' (expected one of ${Object.keys(TRUNK_SHAPES).join(', ')})`);
  }
  if (proportions !== 'classic' && proportions !== 'natural') {
    throw new RangeError(`createFigure: unknown proportions '${proportions}' (expected 'classic' or 'natural')`);
  }
  if (!FIGURE_POSTURES.includes(defaultPosture)) {
    throw new RangeError(`createFigure: unknown posture '${defaultPosture}' (expected one of ${FIGURE_POSTURES.join(', ')})`);
  }
  const shapeSpec = TRUNK_SHAPES[trunkShape];
  const build = opts.build ?? shapeSpec.build;
  if (garments !== 'panels' && garments !== 'continuous') {
    throw new RangeError(`createFigure: unknown garments style '${garments}' (expected 'continuous' or 'panels')`);
  }
  if (!Object.hasOwn(GARMENT_CUTS, coat)) {
    throw new RangeError(
      `createFigure: unknown coat '${coat}' (expected one of ${Object.keys(GARMENT_CUTS).map((c) => `'${c}'`).join(', ')})`,
    );
  }
  const onePiece = garments === 'continuous';
  const natural = proportions === 'natural';
  const handScale = natural ? NATURAL_HAND_SCALE : 1;
  const modelledHair = hair !== null && typeof hair === 'object';
  const modelledShoes = footwear !== null && typeof footwear === 'object';
  if (handStyle !== 'mitt' && handStyle !== 'articulated') {
    throw new RangeError(`createFigure: unknown hands style '${handStyle}'`);
  }
  const fingers = handStyle === 'articulated' ? handForm({ girth: handGirth ?? girthOfBuild(build), taper: handTaper, scale: handScale }) : null;
  const articulated = upperBody === 'articulated';
  const name = uid('Figure', opts.name);
  const { m } = K;
  const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
  const scale = height / RIG.height;

  const skin = K.mat(opts.skin || K.blend(K.palette.ash, K.palette.ember, 0.22), 0.76, 0.01);
  const hairMat = K.mat(opts.hairColor || K.palette.raised, 0.84, 0.02);

  const standingSwivel = armPosture === 'relaxed' ? -.08 : -.72;

  // Textured architectural wool & woven-linen wardrobe defaults (never bright flat white).
  const defaultCoatSwatch =
    opts.wardrobe ||
    (coat === 'overcoat' || coat === 'frockCoat'
      ? 'charcoal'
      : coat === 'waistcoat' || coat === 'cardigan'
        ? 'walnut'
        : coat === 'shirt'
          ? 'umber'
          : coat === 'dress' || coat === 'skirt'
            ? 'stone'
            : coat === 'longRobe' || coat === 'wrappedRobe'
              ? 'espresso'
              : 'slate');
  const coatMat = opts.coatMat || buildGarmentMaterial(K, defaultCoatSwatch);
  const trouserMat = opts.trouserMat || buildGarmentMaterial(K, 'espresso');
  const shirtMat = opts.shirtMat || buildGarmentMaterial(K, coat === 'shirt' ? (opts.wardrobe || 'stone') : 'stone');
  const apronMat = opts.apronMat || buildGarmentMaterial(K, 'oatmeal');
  const shoeMat = opts.shoeMat || K.mat('#2A221D', 0.56, 0.04);
  const soleMat = m.walnut;

  const root = K.dynamic(parent, name, opts.x || 0, opts.y || 0, opts.z || 0);
  root.rotation.y = opts.yaw || 0;
  root.userData.nxFigure = true;
  root.userData.figureMetrics = { s: scale };
  const body = K.anchor(root, `${name}.body`);
  body.scale.setScalar(scale);

  // White & Panjabi 3-bone spine hierarchy: hips -> lumbar -> thoracic -> cervical -> head.
  const hips = K.dynamic(body, `${name}.hips`, 0, RIG.hipY, 0);
  hips.rotation.order = 'YXZ';
  const lumbar = K.dynamic(hips, `${name}.lumbar`, 0, 0, 0);
  lumbar.rotation.order = 'YXZ';
  const thoracic = K.dynamic(lumbar, `${name}.thoracic`, 0, RIG.lumbarY, 0);
  thoracic.rotation.order = 'YXZ';
  const cervical = K.dynamic(thoracic, `${name}.cervical`, 0, RIG.cervicalY, 0.004);
  cervical.rotation.order = 'YXZ';
  const head = K.dynamic(cervical, `${name}.head`, 0, RIG.headFromCervicalY, 0.004);
  head.rotation.order = 'YXZ';

  // Legacy alias: `spine` points to the lumbar/torso root while `spineBones` exposes all 3 joints.
  const spine = lumbar;

  // Head & neck (signature clean smooth ovoid skull — silhouette-driven characterisation via hair, moustache, hats & collars).
  K.egg(head, skin, 0, 0, 0, 0.1, RIG.headR, 0.11, 24).name = `${name}.skull`;
  K.cylOn(cervical, skin, 0, -0.04, -0.004, 0.056, 0.20, 14).name = `${name}.neck`;
  addHair(K, head, modelledHair ? 'bald' : hair, hairMat, name);
  if (opts.glasses) addGlasses(K, head, name);
  const hat = opts.hat ? addHat(K, head, opts.hat, name) : null;
  tagHead(head, { id: `${name}.head`, radius: 0.125 });

  // Watertight 2-piece overlapping tailored torso (lumbar waist + thoracic ribcage) for 3-bone flexion.
  const torsoMat = coat === 'waistcoat' ? coatMat : coat === 'shirt' ? shirtMat : coatMat;
  const lowerTorso = K.lathe(
    lumbar,
    torsoMat,
    [
      [0, -0.058],
      [0.156, -0.058],
      [0.166, 0.015],
      [0.158, 0.14],
      [0.154, 0.21],
      [0.140, 0.244],
      [0.092, 0.258],
      [0, 0.262],
    ],
    0,
    0,
    0,
    26,
  );
  lowerTorso.scale.set(build, 1, 0.66 * shapeSpec.depthScale);
  lowerTorso.name = `${name}.torsoLower`;

  const upperTorso = K.lathe(
    thoracic,
    torsoMat,
    [
      [0, -0.044],
      [0.112, -0.036],
      [0.152, -0.008],
      [0.162, 0.055],
      [0.188, 0.205],
      [0.206, 0.256],
      [0.186, 0.296],
      [0.080, 0.336],
      [0, 0.336],
    ],
    0,
    0,
    0,
    26,
  );
  upperTorso.scale.set(build, 1, 0.66 * shapeSpec.depthScale);
  upperTorso.name = `${name}.torsoUpper`;

  // Pelvis / tailored trouser seat.
  K.egg(hips, trouserMat, 0, -0.006, 0, 0.164 * build, 0.096, 0.118 * shapeSpec.depthScale, 18).name = `${name}.pelvis`;

  // Collars & lapels on thoracic frame.
  const colY = 0.336;
  if (collar === 'turtleneck') {
    K.cylOn(thoracic, m.suit, 0, colY - 0.046, 0, 0.068, 0.078, 16).name = `${name}.turtleneck`;
  } else if (collar === 'ironGall') {
    K.ring(thoracic, m.ironGall, 0, colY + 0.002, 0, 0.068, 0.013, 24).name = `${name}.collar`;
  } else if (collar === 'cravat') {
    // 1840s starched standing white linen shirt collar with twin upturned wing points + wrapped silk neckband,
    // crisp sculpted flat silk knot/bow, and thin tailored draped cravat apron tucked cleanly over the waistcoat V.
    const linenMat = opts.collarMat || K.mat('#F2ECE0', 0.84, 0.0, { name: 'cravat.linen' });
    const silkMat = opts.cravatMat || K.mat('#2F222A', 0.56, 0.0, { name: 'cravat.silk' });

    // 1. High standing starched linen shirt collar framing the neck cleanly above the silk cravat (`collarBand` -> neck).
    const standCollar = K.lathe(
      thoracic,
      linenMat,
      [
        [0, colY - 0.016],
        [0.064, colY - 0.016],
        [0.066, colY + 0.012],
        [0.070, colY + 0.044],
        [0.072, colY + 0.056],
        [0.066, colY + 0.058],
        [0.060, colY + 0.048],
        [0.058, colY - 0.012],
        [0, colY - 0.012],
      ],
      0,
      0,
      -0.002,
      28,
    );
    standCollar.name = `${name}.collarBand`;

    // 2. Twin crisp starched white standing linen collar points rising cleanly along the front-side jawline.
    const collarPointGeo = (side) => {
      const steps = 8;
      const segs = 12;
      const pts = [];
      const uvs = [];
      const idx = [];
      for (let s = 0; s <= steps; s++) {
        const u = s / steps;
        const y = colY + lerp(0.014, 0.066, u);
        // Curves gently from lateral neck toward forward jaw point with crisp tapered starched peak!
        const ang = side * lerp(1.18, 0.44, Math.pow(u, 0.85));
        const rad = lerp(0.069, 0.076, u) + 0.003 * Math.sin(pi * u);
        const cx = rad * Math.sin(ang);
        const cz = rad * Math.cos(ang) + 0.004 * u;
        const halfW = lerp(0.022, 0.0085, Math.pow(u, 1.25));
        const halfT = lerp(0.0048, 0.0028, u);
        const tx = Math.cos(ang);
        const tz = -Math.sin(ang);
        const nx = Math.sin(ang);
        const nz = Math.cos(ang);
        for (let j = 0; j < segs; j++) {
          const a = (2 * pi * j) / segs;
          const cw = halfW * Math.cos(a);
          const ct = halfT * Math.sin(a);
          pts.push(cx + tx * cw + nx * ct, y, cz + tz * cw + nz * ct);
          uvs.push(j / segs, u);
        }
      }
      const botMid = pts.length / 3;
      const ang0 = side * 1.18;
      pts.push(0.069 * Math.sin(ang0), colY + 0.013, 0.069 * Math.cos(ang0));
      uvs.push(0.5, 0);
      const topMid = pts.length / 3;
      const ang1 = side * 0.44;
      pts.push(0.076 * Math.sin(ang1), colY + 0.067, 0.076 * Math.cos(ang1) + 0.004);
      uvs.push(0.5, 1);
      for (let s = 0; s < steps; s++) {
        for (let j = 0; j < segs; j++) {
          const a = s * segs + j;
          const b = s * segs + ((j + 1) % segs);
          const c = b + segs;
          const d = a + segs;
          idx.push(a, b, c, a, c, d);
        }
      }
      for (let j = 0; j < segs; j++) {
        const jn = (j + 1) % segs;
        idx.push(botMid, jn, j);
        idx.push(topMid, steps * segs + j, steps * segs + jn);
      }
      const g = new T.BufferGeometry();
      g.setAttribute('position', new T.Float32BufferAttribute(pts, 3));
      g.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
      g.setIndex(idx);
      g.computeVertexNormals();
      return K.ensureOutward(g);
    };
    for (const sx of [-1, 1]) {
      const wing = K.solid(K.mesh(thoracic, collarPointGeo(sx), linenMat));
      wing.name = `${name}.collarBand`;
    }

    // 3. Pleated wrapped silk cravat neckband hugging the lower collar cleanly so >= 26 mm white linen stands proud above it.
    const wrapBand = K.lathe(
      thoracic,
      silkMat,
      [
        [0, colY - 0.022],
        [0.073, colY - 0.022],
        [0.078, colY - 0.008],
        [0.076, colY + 0.008],
        [0.077, colY + 0.022],
        [0.072, colY + 0.029],
        [0, colY + 0.029],
      ],
      0,
      0,
      0.002,
      28,
    );
    wrapBand.name = `${name}.collarBand`;

    // 4. Crisp flat wrapped silk center knot + sleek pinched horizontal bow loops resting tightly against the throat.
    const chestZ = 0.136 * build * shapeSpec.depthScale;
    const zBandFront = 0.079 + 0.008 * shapeSpec.depthScale;
    const knotGeo = (() => {
      const steps = 8;
      const segs = 14;
      const pts = [];
      const uvs = [];
      const idx = [];
      for (let s = 0; s <= steps; s++) {
        const u = s / steps;
        const y = lerp(0.015, -0.015, u);
        const bulge = 1 + 0.18 * Math.sin(pi * u);
        const hw = lerp(0.017, 0.013, u) * bulge;
        const hd = 0.0085 * bulge;
        for (let j = 0; j < segs; j++) {
          const a = (2 * pi * j) / segs;
          pts.push(hw * Math.cos(a), y, hd * Math.sin(a));
          uvs.push(j / segs, u);
        }
      }
      const topMid = pts.length / 3;
      pts.push(0, 0.016, 0);
      uvs.push(0.5, 0);
      const botMid = pts.length / 3;
      pts.push(0, -0.016, 0);
      uvs.push(0.5, 1);
      for (let s = 0; s < steps; s++) {
        for (let j = 0; j < segs; j++) {
          const a = s * segs + j;
          const b = s * segs + ((j + 1) % segs);
          const c = b + segs;
          const d = a + segs;
          idx.push(a, d, c, a, c, b);
        }
      }
      for (let j = 0; j < segs; j++) {
        const jn = (j + 1) % segs;
        idx.push(topMid, j, jn);
        idx.push(botMid, steps * segs + jn, steps * segs + j);
      }
      const g = new T.BufferGeometry();
      g.setAttribute('position', new T.Float32BufferAttribute(pts, 3));
      g.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
      g.setIndex(idx);
      g.computeVertexNormals();
      return K.ensureOutward(g);
    })();
    const knot = K.solid(K.mesh(thoracic, knotGeo, silkMat, 0, colY + 0.004, zBandFront));
    knot.name = `${name}.collar`;

    // Sleek flat horizontal silk bow loops sweeping smoothly along the wrapped neckband curve.
    const bowLoopGeo = (side) => {
      const steps = 10;
      const segs = 12;
      const pts = [];
      const uvs = [];
      const idx = [];
      for (let s = 0; s <= steps; s++) {
        const u = s / steps;
        const x = side * lerp(0.010, 0.052, u);
        // Curves gently back around the neckband radius so bow tips never float out in front!
        const z = zBandFront - 0.015 * u * u + 0.002 * Math.sin(pi * u);
        const y = colY + 0.004 - 0.005 * u;
        const halfH = lerp(0.011, 0.019, Math.sin(pi * clamp(u * 0.92, 0.05, 0.95))) * (u > 0.85 ? lerp(1, 0.42, (u - 0.85) / 0.15) : 1);
        const halfD = lerp(0.0055, 0.0038, u);
        for (let j = 0; j < segs; j++) {
          const a = (2 * pi * j) / segs;
          pts.push(x, y + halfH * Math.cos(a), z + halfD * Math.sin(a));
          uvs.push(u, j / segs);
        }
      }
      const inMid = pts.length / 3;
      pts.push(side * 0.009, colY + 0.004, zBandFront);
      uvs.push(0, 0.5);
      const outMid = pts.length / 3;
      pts.push(side * 0.053, colY - 0.001, zBandFront - 0.015);
      uvs.push(1, 0.5);
      for (let s = 0; s < steps; s++) {
        for (let j = 0; j < segs; j++) {
          const a = s * segs + j;
          const b = s * segs + ((j + 1) % segs);
          const c = b + segs;
          const d = a + segs;
          idx.push(a, b, c, a, c, d);
        }
      }
      for (let j = 0; j < segs; j++) {
        const jn = (j + 1) % segs;
        idx.push(inMid, jn, j);
        idx.push(outMid, steps * segs + j, steps * segs + jn);
      }
      const g = new T.BufferGeometry();
      g.setAttribute('position', new T.Float32BufferAttribute(pts, 3));
      g.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
      g.setIndex(idx);
      g.computeVertexNormals();
      return K.ensureOutward(g);
    };
    for (const sx of [-1, 1]) {
      const loop = K.solid(K.mesh(thoracic, bowLoopGeo(sx), silkMat));
      loop.name = `${name}.collar`;
    }

    // 5. Thin, tailored flat overlapping silk cravat ends tucked cleanly into the waistcoat V (zero bulbous lobes).
    const tailShape = (wTop, wBot, h, zStart, zChest) => {
      const steps = 12;
      const segs = 14;
      const pts = [];
      const uvs = [];
      const idx = [];
      for (let s = 0; s <= steps; s++) {
        const u = s / steps;
        const y = -h * u;
        const halfW = lerp(wTop, wBot, Math.pow(u, 0.72)) * (u < 0.88 ? 1 : lerp(1, 0.42, (u - 0.88) / 0.12));
        const halfD = lerp(0.0048, 0.0030, u);
        const zCenter = lerp(zStart, zChest, 1 - Math.pow(1 - u, 2.8)) + 0.002 * Math.sin(pi * u);
        for (let j = 0; j < segs; j++) {
          const a = (2 * pi * j) / segs;
          pts.push(halfW * Math.cos(a), y, zCenter + halfD * Math.sin(a));
          uvs.push(j / segs, u);
        }
      }
      const topMid = pts.length / 3;
      pts.push(0, 0.002, zStart);
      uvs.push(0.5, 0);
      const botMid = pts.length / 3;
      pts.push(0, -h - 0.002, zChest);
      uvs.push(0.5, 1);
      for (let s = 0; s < steps; s++) {
        for (let j = 0; j < segs; j++) {
          const a = s * segs + j;
          const b = s * segs + ((j + 1) % segs);
          const c = b + segs;
          const d = a + segs;
          idx.push(a, d, c, a, c, b);
        }
      }
      for (let j = 0; j < segs; j++) {
        const jn = (j + 1) % segs;
        idx.push(topMid, j, jn);
        idx.push(botMid, steps * segs + jn, steps * segs + j);
      }
      const g = new T.BufferGeometry();
      g.setAttribute('position', new T.Float32BufferAttribute(pts, 3));
      g.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
      g.setIndex(idx);
      g.computeVertexNormals();
      return K.ensureOutward(g);
    };
    const zKnot = zBandFront + 0.002;
    const zChestOut = Math.max(0.132, chestZ + 0.011);
    const endL = K.solid(K.mesh(thoracic, tailShape(0.016, 0.022, 0.095, zKnot, zChestOut), silkMat));
    endL.position.set(0.008, colY - 0.006, 0);
    endL.rotation.set(0, 0.04, 0.08);
    endL.name = `${name}.collar`;
    const endR = K.solid(K.mesh(thoracic, tailShape(0.014, 0.019, 0.084, zKnot - 0.003, zChestOut - 0.004), silkMat));
    endR.position.set(-0.008, colY - 0.008, 0);
    endR.rotation.set(0, -0.04, -0.09);
    endR.name = `${name}.collar`;
  } else {
    K.cylOn(thoracic, shirtMat, 0, colY - 0.022, 0, 0.065, 0.028, 16).name = `${name}.collarBand`;
  }
  if (collar === 'lapel' || coat === 'jacket' || coat === 'overcoat' || coat === 'frockCoat') {
    const lapelMat = coat === 'overcoat' ? m.coal : buildGarmentMaterial(K, 'espresso');
    for (const sx of [-1, 1]) {
      const lap = K.box(thoracic, lapelMat, sx * 0.068 * build, 0.185, 0.122, 0.038, 0.255, 0.016);
      lap.rotation.set(0, sx * 0.4, -sx * 0.34);
      lap.name = `${name}.lapel`;
    }
  }

  // Swept thigh-envelope dynamic closed-manifold coat hems, split overcoat tails & 3-panel aprons.
  const panels = {
    tailL: null,
    tailR: null,
    coatFrontL: null,
    coatFrontR: null,
    apronFront: null,
    apronLeft: null,
    apronRight: null,
  };
  const garmentRigs = [];

  function buildSweptGarmentPanel(key, material, spec) {
    const {
      rxTop,
      rzTop,
      rxBot,
      rzBot,
      yTop = 0,
      yBot,
      thetaStart,
      thetaEnd,
      thickness = 0.007,
      segsU = 10,
      segsV = 5,
      yAttach = 0.03,
      zAttach = 0,
      kind,
      side = 0,
    } = spec;

    const panel = K.dynamic(hips, `${name}.${key}`, 0, yAttach, zAttach);
    const cols = segsU + 1;
    const rows = segsV + 1;
    const gridCount = cols * rows;
    const vertCount = gridCount * 2;
    const positions = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);
    const idx = [];

    for (let wall = 0; wall < 2; wall++) {
      const base = wall * gridCount;
      for (let iv = 0; iv <= segsV; iv++) {
        const v = iv / segsV;
        for (let iu = 0; iu <= segsU; iu++) {
          const u = iu / segsU;
          const k = (base + iv * cols + iu) * 2;
          uvs[k] = u;
          uvs[k + 1] = v;
        }
      }
    }

    const outer = 0;
    const inner = gridCount;
    for (let iv = 0; iv < segsV; iv++) {
      for (let iu = 0; iu < segsU; iu++) {
        const a = iv * cols + iu;
        const b = (iv + 1) * cols + iu;
        const c = b + 1;
        const d = a + 1;
        idx.push(outer + a, outer + b, outer + c, outer + a, outer + c, outer + d);
        idx.push(inner + a, inner + c, inner + b, inner + a, inner + d, inner + c);
      }
    }
    for (let iu = 0; iu < segsU; iu++) {
      const t0 = iu;
      const t1 = iu + 1;
      const b0 = segsV * cols + iu;
      const b1 = b0 + 1;
      idx.push(outer + t0, outer + t1, inner + t1, outer + t0, inner + t1, inner + t0);
      idx.push(outer + b0, inner + b1, outer + b1, outer + b0, inner + b0, inner + b1);
    }
    for (let iv = 0; iv < segsV; iv++) {
      const l0 = iv * cols;
      const l1 = (iv + 1) * cols;
      const r0 = l0 + segsU;
      const r1 = l1 + segsU;
      idx.push(outer + l0, inner + l1, outer + l1, outer + l0, inner + l0, inner + l1);
      idx.push(outer + r0, outer + r1, inner + r1, outer + r0, inner + r1, inner + r0);
    }

    const geo = new T.BufferGeometry();
    const posAttr = new T.Float32BufferAttribute(positions, 3);
    geo.setAttribute('position', posAttr);
    geo.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
    geo.setIndex(idx);

    const meshObj = K.solid(K.mesh(panel, geo, material));
    meshObj.name = `${name}.${key}Mesh`;
    meshObj.userData.nxDynamicGeometry = true;
    meshObj.userData.nxDynamicVertices = true;
    meshObj.userData.nxNoBake = true;
    meshObj.frustumCulled = false;

    panels[key] = panel;
    garmentRigs.push({
      key,
      panel,
      mesh: meshObj,
      geo,
      posAttr,
      rxTop,
      rzTop,
      rxBot,
      rzBot,
      yTop,
      yBot,
      thetaStart,
      thetaEnd,
      thickness,
      segsU,
      segsV,
      cols,
      rows,
      gridCount,
      yAttach,
      zAttach,
      kind,
      side,
      layerOffset: spec.layerOffset || 0,
      initialized: false,
      nextPos: new Float32Array(vertCount * 3),
      midPos: new Float64Array(gridCount * 3),
      midNrm: new Float64Array(gridCount * 3),
    });
    return panel;
  }

  const hasCoat = coat === 'overcoat' || coat === 'jacket' || coat === 'frockCoat';
  const showShirtCuff = !onePiece || coat === 'jacket' || coat === 'overcoat' || coat === 'frockCoat' || coat === 'cardigan';
  const isShirtSleeve = onePiece && !showShirtCuff;
  if (hasCoat && !onePiece) {
    const isOver = coat === 'overcoat';
    const tailDrop = isOver ? -0.40 : -0.19;
    const frontDrop = isOver ? -0.23 : -0.17;
    const rxTop = 0.194 * build;
    const rzTop = 0.136;
    const rxBot = (isOver ? 0.214 : 0.204) * build;
    const rzBot = isOver ? 0.152 : 0.144;
    for (const [key, a0, a1, side] of [
      ['tailL', 1.44, 2.98, 1],
      ['tailR', -2.98, -1.44, -1],
    ]) {
      buildSweptGarmentPanel(key, coatMat, {
        rxTop,
        rzTop,
        rxBot,
        rzBot,
        yTop: 0,
        yBot: tailDrop,
        thetaStart: a0,
        thetaEnd: a1,
        thickness: 0.007,
        segsU: 10,
        segsV: 6,
        yAttach: 0.03,
        zAttach: 0,
        kind: 'tail',
        side,
      });
    }
    for (const [key, a0, a1, side] of [
      ['coatFrontL', 0.12, 1.40, 1],
      ['coatFrontR', -1.40, -0.12, -1],
    ]) {
      buildSweptGarmentPanel(key, coatMat, {
        rxTop: rxTop + 0.002,
        rzTop: rzTop + 0.002,
        rxBot: rxBot - 0.002,
        rzBot: rzBot - 0.002,
        yTop: 0,
        yBot: frontDrop,
        thetaStart: a0,
        thetaEnd: a1,
        thickness: 0.007,
        segsU: 10,
        segsV: 6,
        yAttach: 0.03,
        zAttach: 0,
        kind: 'coatFront',
        side,
      });
    }
  }
  if (apron && !onePiece) {
    // Separate apron cleanly outside coatFrontL/R (>= 0.008 * s clear air gap between walls
    // plus combined half-thicknesses = 0.018 * s mid-surface layer separation when coat is worn).
    const apronLayer = hasCoat ? 0.018 : 0;
    const apronRadial = hasCoat ? 0.020 : 0;
    const band = K.ring(hips, apronMat, 0, 0.064, 0.004, (0.184 + apronRadial * 0.5) * build, 0.014, 24);
    band.scale.set(1, 0.76, 1);
    band.name = `${name}.apronBand`;
    const addApronPanel = (key, a0, a1, drop, segs, kind, side) => {
      buildSweptGarmentPanel(key, apronMat, {
        rxTop: (0.198 + apronRadial) * build,
        rzTop: 0.142 + apronRadial,
        rxBot: (0.214 + apronRadial) * build,
        rzBot: 0.154 + apronRadial,
        yTop: 0,
        yBot: drop,
        thetaStart: a0,
        thetaEnd: a1,
        thickness: 0.006,
        segsU: segs,
        segsV: 6,
        yAttach: 0.06,
        zAttach: 0.008 + apronLayer * 0.35,
        kind,
        side,
        layerOffset: apronLayer,
      });
    };
    addApronPanel('apronFront', -0.66, 0.66, -0.36, 10, 'apronFront', 0);
    addApronPanel('apronLeft', 0.7, hasCoat ? 1.42 : 1.48, -0.345, 7, 'apronSide', 1);
    addApronPanel('apronRight', hasCoat ? -1.42 : -1.48, -0.7, -0.345, 7, 'apronSide', -1);
  }

  // ── Tailored Sculptural Limbs + Tolani Soft-Reach 2-Bone IK ────────────────
  const limbs = [];
  const hands = [];
  const legFill = 0.94 + 0.06 * build;

  const armLink = (material, r, a, b) =>
    K.lathe(
      body,
      material,
      [
        [0, -0.5],
        [r * a * 0.9, -0.494],
        [r * 1.02, -0.32],
        [r * 0.98, -0.10],
        [r * b, 0.458],
        [r * b * 0.9, 0.496],
        [0, 0.5],
      ],
      0,
      0,
      0,
      14,
    );

  // Fuller tailored trouser thigh & sculpted calf/cuff profiles (zero spindly stick legs).
  const thighLink = (material, r) =>
    K.lathe(
      body,
      material,
      [
        [0, -0.5],
        [r * 0.84, -0.492],
        [r * 0.98, -0.36],
        [r * 1.04, -0.14],
        [r * 0.96, 0.14],
        [r * 0.86, 0.44],
        [r * 0.78, 0.494],
        [0, 0.5],
      ],
      0,
      0,
      0,
      16,
    );

  const shinLink = (material, r) =>
    K.lathe(
      body,
      material,
      [
        [0, -0.5],
        [r * 0.86, -0.494],
        [r * 1.02, -0.28],
        [r * 1.05, -0.06],
        [r * 0.94, 0.22],
        [r * 0.82, 0.44],
        [r * 0.85, 0.468],
        [r * 0.82, 0.494],
        [0, 0.5],
      ],
      0,
      0,
      0,
      16,
    );

  const UP = V(0, 1, 0);
  const FWD = V(0, 0, 1);

  function chain(side, arm) {
    const start = K.anchor(
      arm ? thoracic : hips,
      `${name}${arm ? '.shoulder' : '.hip'}${side > 0 ? 'L' : 'R'}`,
      side * (arm ? RIG.shoulderX * build : RIG.hipX),
      arm ? RIG.shoulderY - RIG.lumbarY : 0,
      0,
    );
    const sleeve = coat === 'waistcoat' || coat === 'shirt' ? shirtMat : coatMat;
    const upperMat = arm ? sleeve : trouserMat;
    const lowerMat = arm ? sleeve : trouserMat;

    const a = arm
      ? armLink(upperMat, (coat === 'overcoat' ? 0.068 : 0.062) * legFill, 0.96, 0.86)
      : thighLink(upperMat, 0.088 * legFill);
    const b = arm
      ? armLink(lowerMat, (coat === 'overcoat' ? 0.056 : 0.050) * legFill, 0.96, 0.72)
      : shinLink(lowerMat, 0.074 * legFill);
    const shoulder = K.egg(
      body,
      upperMat,
      0,
      0,
      0,
      (arm ? 0.062 : 0.080) * legFill,
      (arm ? 0.060 : 0.076) * legFill,
      (arm ? 0.060 : 0.078) * legFill,
      14,
    );
    const joint = K.egg(body, upperMat, 0, 0, 0, (arm ? 0.051 : 0.068) * legFill, undefined, undefined, 14);
    const end = K.anchor(body, `${name}${arm ? '.wrist' : '.ankle'}${side > 0 ? 'L' : 'R'}`);

    for (const o of [a, b, shoulder, joint]) {
      o.name = `${name}${arm ? '.arm' : '.leg'}`;
      o.userData.nxNoBake = true;
    }
    end.userData.nxDynamic = true;

    let rig = null;
    let toePivot = null;
    if (arm) {
      if (showShirtCuff) {
        if (onePiece) {
          // Continuous coat cuff: seated snugly inside the tapered 0.0345 coat sleeve with 11 mm exposed shirt cuff, zero air gap.
          K.lathe(
            end,
            shirtMat,
            [
              [0, -0.024],
              [0.0318, -0.024],
              [0.0332, -0.018],
              [0.0332, 0.003],
              [0.0305, 0.007],
              [0, 0.007],
            ],
            0,
            0,
            -0.003,
            16,
          ).rotation.x = pi / 2;
        } else {
          K.lathe(
            end,
            coat === 'overcoat' ? m.coal : shirtMat,
            [
              [0, -0.014],
              [0.034, -0.014],
              [0.037, -0.011],
              [0.037, 0.006],
              [0.034, 0.009],
              [0, 0.009],
            ],
            0,
            0,
            -0.004,
            14,
          ).rotation.x = pi / 2;
        }
      }
      rig = fingers
        ? buildArticulatedHand(K, end, skin, side, `${name}${side > 0 ? '.L' : '.R'}`, resolveHandShape, fingers)
        : buildHand(K, end, skin, side, `${name}${side > 0 ? '.L' : '.R'}`);
      if (handScale !== 1) rig.root.scale.setScalar(handScale);
    } else {
      end.rotation.order = 'YXZ';
      toePivot = buildShoe(K, end, {
        shoeMat,
        soleMat,
        trouserMat,
        footwear: modelledShoes ? 'formal' : footwear,
        name: `${name}${side > 0 ? '.L' : '.R'}`,
      });
    }

    // Natural proportions use anatomical ANSUR II arm lengths (0.325 / 0.280); classic redistributes for articulated.
    const elbowDrop = articulated ? .035 : 0;
    const l1 = arm ? (natural ? NATURAL_ARM.upperArm : RIG.upperArm + elbowDrop) : RIG.thigh;
    const l2 = arm ? (natural ? NATURAL_ARM.forearm : RIG.forearm - elbowDrop) : RIG.shin;

    // Pre-allocated zero-GC scratch buffers for Tolani 2-bone soft-reach IK.
    const torsoQ = new T.Quaternion();
    const relaxed = arm && armPosture === 'relaxed';
    const restDirection = V(0, -.6, .8);
    const restPole = V(side * .28, -.8, -.6).normalize();
    const transport = new T.Quaternion();
    const localDir = V();
    const origin = V();
    const dir = V();
    const pole = V();
    const mid = V();
    const eff = V();
    const low = V();
    const across = V();
    const _originArr = [0, 0, 0];
    const _targetArr = [0, 0, 0];
    const _refArr = [0, 0, 0];
    const _ikOut = {
      mid: [0, 0, 0],
      end: [0, 0, 0],
      upperDir: [0, 0, 0],
      lowerDir: [0, 0, 0],
      bendDir: [0, 0, 0],
      rawDist: 0,
      effDist: 0,
      upperAngle: 0,
      hingeAngle: 0,
      softClamped: false,
    };

    const part = {
      a,
      b,
      shoulder,
      joint,
      end,
      start,
      side,
      arm,
      l1,
      l2,
      rig,
      toePivot,
      mid,
      residual: 0,
      elbowFloor: null,
      softClamped: false,
    };

    // Use the same bend plane and floor clearance for prediction and rendering.
    if (arm) part.resolveElbow = (origin, eff, torsoQ, bendDir, swivel, floor, mid, carry = 0, spread = 0) => {
      // For relaxed arms, carry the neutral bend plane through the shortest
      // torso-local rotation to the wrist. This stays stable near a hanging arm.
      if (relaxed || floor != null || carry > 0) {
        dir.subVectors(eff, origin);
        const length = Math.max(1e-5, dir.length());
        dir.divideScalar(length);
        const along = (l1 * l1 - l2 * l2 + length * length) / (2 * length);
        const radius = Math.sqrt(Math.max(0, l1 * l1 - along * along));
        if (relaxed || carry > 0) {
          transport.copy(torsoQ).invert();
          localDir.copy(dir).applyQuaternion(transport);
          transport.setFromUnitVectors(restDirection, localDir);
          pole.copy(restPole).applyQuaternion(transport);
          // The standard rig already swivels its IK plane. Only turn the
          // carried plane too when the arm must clear a moving obstacle.
          const turn = relaxed ? swivel : spread;
          if (turn) pole.applyAxisAngle(localDir, side * turn);
          pole.applyQuaternion(torsoQ).normalize();
          if (!relaxed) {
            // `elbowCarry` turns the standard bend toward the carried one about the arm axis.
            low.fromArray(bendDir);
            const turn = Math.atan2(across.crossVectors(low, pole).dot(dir), low.dot(pole));
            pole.copy(low).applyAxisAngle(dir, Math.min(1, carry) * turn);
          }
          mid.copy(origin).addScaledVector(dir, along).addScaledVector(pole, radius);
        } else {
          pole.fromArray(bendDir).normalize();
        }
        if (floor != null && radius > 1e-4) {
          low.set(0, 1, 0).addScaledVector(dir, -dir.y);
          const spanU = low.length();
          if (spanU > 0.05) {
            low.divideScalar(spanU);
            const floorY = Math.min(floor, origin.y - 0.03);
            across.crossVectors(dir, low);
            const c = pole.dot(low);
            const lim = Math.min(0.94, (floorY - origin.y - along * dir.y) / (radius * spanU));
            const lifted = Math.min(0.94, 0.5 * (c + lim + Math.hypot(c - lim, 0.14)));
            if (lifted > c) {
              const turn = Math.sign(across.x * side) || 1;
              pole
                .copy(low)
                .multiplyScalar(lifted)
                .addScaledVector(across, turn * Math.sqrt(Math.max(0, 1 - lifted * lifted)));
              mid.copy(origin).addScaledVector(dir, along).addScaledVector(pole, radius);
            }
            return floorY;
          }
        }
      }
      return null;
    };

    part.solve = (target, bend) => {
      origin.copy(start.getWorldPosition(origin));
      body.worldToLocal(origin);

      _originArr[0] = origin.x;
      _originArr[1] = origin.y;
      _originArr[2] = origin.z;
      _targetArr[0] = target.x;
      _targetArr[1] = target.y;
      _targetArr[2] = target.z;

      // Body-local orientation of thoracic (arm) or hips (leg).
      torsoQ.copy(hips.quaternion);
      if (arm) torsoQ.multiply(lumbar.quaternion).multiply(thoracic.quaternion);

      const softZone =
        bend && bend.softZone != null
          ? bend.softZone
          : 0.004 * (l1 + l2);

      if (arm) {
        // Side-aware Tolani swivel: biases elbow slightly outward while following torso-local plane.
        const swivel = -side * (0.28 + (bend?.swivel || 0));
        solve2BoneSoftIK(_originArr, _targetArr, l1, l2, swivel, { limbType: 'arm', torsoQuat: torsoQ, softZone }, _ikOut);
        eff.set(_ikOut.end[0], _ikOut.end[1], _ikOut.end[2]);
        mid.set(_ikOut.mid[0], _ikOut.mid[1], _ikOut.mid[2]);
        part.residual = Math.abs(_ikOut.rawDist - _ikOut.effDist);
        part.softClamped = _ikOut.softClamped;
        part.elbowFloor = part.resolveElbow(origin, eff, torsoQ, _ikOut.bendDir, bend?.swivel, bend?.floor, mid, bend?.carry, bend?.spread);
      } else {
        _refArr[0] = bend.x;
        _refArr[1] = bend.y;
        _refArr[2] = bend.z;
        solve2BoneSoftIK(_originArr, _targetArr, l1, l2, 0, { limbType: 'leg', refVector: _refArr, softZone }, _ikOut);
        eff.set(_ikOut.end[0], _ikOut.end[1], _ikOut.end[2]);
        mid.set(_ikOut.mid[0], _ikOut.mid[1], _ikOut.mid[2]);
        part.residual = Math.abs(_ikOut.rawDist - _ikOut.effDist);
        part.softClamped = _ikOut.softClamped;
      }

      K.span(a, origin, mid);
      K.span(b, mid, eff);
      shoulder.position.copy(origin);
      joint.position.copy(mid);
      end.position.copy(eff);
      return part;
    };

    limbs.push(part);
    if (arm) hands[side > 0 ? 1 : 0] = rig;
    return part;
  }

  const arms = [chain(-1, true), chain(1, true)];
  const legs = [chain(-1, false), chain(1, false)];

  // ── Pose application (zero per-frame heap allocations) ─────────────────────
  const dims = Object.freeze({
    articulated,
    proportions,
    trunkShape,
    handScale,
    scale,
    height,
    hipStand: RIG.hipY * scale,
    // Hip height of the standing rest pose, with a relaxed knee of about 10 deg, and the hip-to-ankle
    // length it stands on: no controller needs a planted leg straighter than that.
    hipRest: (RIG.hipY + REST_RISE) * scale,
    legStand: (Math.hypot(RIG.hipY + REST_RISE - RIG.ankleY, RIG.stance - RIG.hipX) + 1e-4) * scale,
    ankle: RIG.ankleY * scale,
    stance: RIG.stance * scale,
    seatDrop: RIG.seatDrop * scale,
    legReach: (RIG.thigh + RIG.shin) * 0.996 * scale,
    armReach: (natural ? NATURAL_ARM.upperArm + NATURAL_ARM.forearm : RIG.upperArm + RIG.forearm) * 0.996 * scale,
    shoulderHeight: (RIG.hipY + RIG.shoulderY) * scale,
    shoulderX: RIG.shoulderX * build * scale,
    headHeight: (RIG.hipY + RIG.headY) * scale,
  });

  const state = {
    feet: [0, 1].map(() => ({
      contact: V(),
      soleY: 0,
      soleWorldY: 0,
      planted: false,
      residual: 0,
      pitch: 0,
      toeBend: 0,
      rocker: 2,
    })),
    hands: [0, 1].map(() => ({
      grasp: V(),
      elbow: V(),
      wrist: V(),
      shoulder: V(),
      residual: 0,
      elbowFloor: null,
      target: V(),
    })),
  };

  // Pre-allocated scratch variables for `applyPose` & swept garments (zero GC).
  const stageToChest = new T.Matrix4();
  const tmpA = V();
  const tmpB = V();
  const tmpC = V();
  const goalV = V();
  const wristV = V();
  const _decompPos = V();
  const _decompScale = V();
  const _solePt = V();
  const qA = new T.Quaternion();
  const qB = new T.Quaternion();
  const qLock = new T.Quaternion();
  const _footYaw = new T.Quaternion();
  const _hipsQInv = new T.Quaternion();
  const _panelQInv = new T.Quaternion();
  const mInv = new T.Matrix4();
  const mLocal = new T.Matrix4();
  const _mEndStage = new T.Matrix4();
  const _mEndWorld = new T.Matrix4();
  const _mToeStage = new T.Matrix4();
  const _mToeWorld = new T.Matrix4();
  const _hipLoc = [V(), V()];
  const _kneeLoc = [V(), V()];
  const _shinEndLoc = [V(), V()];
  const _swings = [0, 0];
  const _spreads = [0, 0];
  const _bendObj = { swivel: 0, floor: null, softZone: null, carry: 0, spread: 0 };
  const _spineOut = {
    lumbar: { pitch: 0, yaw: 0, roll: 0, phaseOffset: 0 },
    thoracic: { pitch: 0, yaw: 0, roll: 0, phaseOffset: 0 },
    cervical: { pitch: 0, yaw: 0, roll: 0, phaseOffset: 0 },
    lumbarYawClamped: false,
  };
  const _spineOptsLegacy = {
    gazeStabilize: 0,
    pitchWeights: [0.42, 0.58, 0.0],
    yawWeights: [0.14, 0.86, 0.0],
    rollWeights: [0.35, 0.65, 0.0],
    cervicalCoupling: 0,
  };

  const toBody = (p, out) => out.set(p[0], p[1], p[2]).applyMatrix4(mInv);
  const softplus = (x, k) => {
    const z = x / k;
    if (z > 30) return x;
    if (z < -30) return 0;
    return k * Math.log1p(Math.exp(z));
  };
  const softOver = (x, free, k = 0.05) => softplus(x - free, k);
  const smoothstep = (e0, e1, x) => {
    const u = clamp((x - e0) / (e1 - e0), 0, 1);
    return u * u * (3 - 2 * u);
  };
  const smoothFloor = (v, floor, k = 0.014) => floor + softplus(v - floor, k);
  const smoothCeil = (v, ceil, k = 0.014) => ceil - softplus(ceil - v, k);
  const smoothMax = (a, b, k = 0.06) => 0.5 * (a + b + Math.hypot(a - b, k));

  const _thighMaxR = 0.088 * legFill * 1.05;
  const _shinMaxR = 0.074 * legFill * 1.05;
  const _garmentClearance = 0.011; // >= 11 mm * scale in hips-local space -> guarantees >= 6 mm * scale even over facet sagitta

  function pushOutCapsule(px, py, pz, ax, ay, az, bx, by, bz, rClear, legSide, kind, th, swing, out3) {
    const abx = bx - ax;
    const aby = by - ay;
    const abz = bz - az;
    const abLenSq = abx * abx + aby * aby + abz * abz;
    let u = abLenSq > 1e-9 ? ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / abLenSq : 0;
    if (u < 0) u = 0;
    else if (u > 1) u = 1;
    const cx = ax + abx * u;
    const cy = ay + aby * u;
    const cz = az + abz * u;

    const dx = px - cx;
    const dy = py - cy;
    const dz = pz - cz;
    const distSq = dx * dx + dy * dy + dz * dz;
    if (distSq >= rClear * rClear) {
      out3[0] = px;
      out3[1] = py;
      out3[2] = pz;
      return;
    }

    const dist = Math.sqrt(distSq);
    const isBack = kind === 'tail';
    const sTh = Math.sin(th);
    const cTh = Math.cos(th);

    // C1 smooth ramps eliminate ALL hard threshold pops across capsule entry/exit,
    // medial/lateral transitions (dx * legSide = 0), and standing-to-seated swing transitions.
    const penW = smoothstep(0, 0.025, rClear - dist);
    const sitW = smoothstep(0.30, 0.60, swing);
    const latW = smoothstep(0, 0.030, dx * legSide);

    let bxTarget = dx;
    let byTarget = dy;
    let bzTarget = dz;
    if (isBack) {
      bzTarget = smoothCeil(dz, -0.035, 0.014);
      const latBack = 0.025 * smoothstep(0.0, 0.45, Math.abs(sTh));
      bxTarget = legSide * smoothFloor(dx * legSide, latBack, 0.012);
    } else {
      const byStand = dy;
      const bzStand = smoothFloor(dz, 0.035, 0.014);
      const latStand = 0.025 * smoothstep(0.25, 0.65, Math.abs(sTh));

      const topW = smoothstep(1.30, 0.90, Math.abs(th));
      const bySeat = smoothFloor(dy, 0.015 + 0.045 * topW, 0.014);
      const bzSeat = smoothFloor(dz, 0.008, 0.014);
      const latSeat = 0.035 * smoothstep(0.85, 1.15, Math.abs(th));

      byTarget = lerp(byStand, bySeat, sitW);
      bzTarget = lerp(bzStand, bzSeat, sitW);
      const latMin = lerp(latStand, latSeat, sitW);
      bxTarget = legSide * smoothFloor(dx * legSide, latMin, 0.012);
    }

    const bxOut = lerp(dx, bxTarget, penW * latW);
    const byOut = lerp(dy, byTarget, penW);
    const bzOut = lerp(dz, bzTarget, penW);

    // Medial vertices (between the two thighs) project strictly in the (Y, Z) plane so clearing
    // one thigh NEVER pushes fabric into the opposite thigh; matches 3D radial projection at dx = 0.
    if (dx * legSide <= 0 && Math.abs(dx) < rClear - 1e-4) {
      const rYZ = Math.sqrt(Math.max(1e-8, rClear * rClear - dx * dx));
      let ny = byOut;
      let nz = bzOut;
      const lenYZ = Math.hypot(ny, nz);
      if (lenYZ > 1e-6) {
        ny /= lenYZ;
        nz /= lenYZ;
      } else if (isBack) {
        ny = 0;
        nz = -1;
      } else {
        const fbLen = Math.hypot(sitW, 1 - sitW) || 1;
        ny = sitW / fbLen;
        nz = (1 - sitW) / fbLen;
      }
      out3[0] = px;
      out3[1] = cy + ny * rYZ;
      out3[2] = cz + nz * rYZ;
      return;
    }

    let rx = bxOut;
    let ry = byOut;
    let rz = bzOut;
    let len = Math.hypot(rx, ry, rz);
    if (len < 1e-6) {
      rx = sTh;
      ry = isBack ? 0 : 0.35;
      rz = cTh;
      len = Math.hypot(rx, ry, rz) || 1;
    }
    const inv = rClear / len;
    out3[0] = cx + rx * inv;
    out3[1] = cy + ry * inv;
    out3[2] = cz + rz * inv;
  }

  const _pTmp = [0, 0, 0];

  function updateGarments(pose) {
    if (garmentRigs.length === 0) return;

    // Express both thigh & upper-shin segments natively in `hips`-local space (1 unit = 1 * scale m).
    _hipsQInv.copy(hips.quaternion).invert();
    for (let li = 0; li < 2; li++) {
      const leg = legs[li];
      _hipLoc[li].set(leg.side * RIG.hipX, 0, 0);
      _kneeLoc[li].copy(leg.joint.position).sub(hips.position).applyQuaternion(_hipsQInv);
      tmpA.copy(leg.end.position).sub(hips.position).applyQuaternion(_hipsQInv);
      _shinEndLoc[li].lerpVectors(_kneeLoc[li], tmpA, 0.42);

      const dx = _kneeLoc[li].x - _hipLoc[li].x;
      const dy = _hipLoc[li].y - _kneeLoc[li].y;
      const dz = _kneeLoc[li].z - _hipLoc[li].z;
      _swings[li] = Math.atan2(dz, Math.max(0.02, dy));
      _spreads[li] = Math.atan2(leg.side * dx, Math.max(0.08, Math.hypot(dy, dz)));
    }

    const swingR = _swings[0];
    const spreadR = _spreads[0];
    const swingL = _swings[1];
    const spreadL = _spreads[1];

    const lag = pose.garmentLag;
    const trailPitch = lag ? clamp(lag.trailPitch || 0, -0.25, 0.55) : 0;
    const lateralWhip = lag ? clamp(lag.lateralWhip || 0, -0.35, 0.35) : 0;

    // Keep macro panel hinge rotations synchronized (also inspected by locomotion/apron integrity checks).
    if (panels.apronFront) {
      const pl = softOver(swingL, 0.18);
      const pr = softOver(swingR, 0.18);
      panels.apronFront.rotation.set(-clamp(0.02 + Math.max(pl, pr) * 0.96, 0.02, 1.32), 0, lateralWhip * 0.25);
      panels.apronLeft.rotation.set(
        -clamp(0.015 + pl * 0.92, 0.015, 1.26),
        0,
        0.015 + pl * 0.24 + softOver(spreadL, 0.02, 0.03) * 0.9 + Math.max(0, lateralWhip) * 0.35,
      );
      panels.apronRight.rotation.set(
        -clamp(0.015 + pr * 0.92, 0.015, 1.26),
        0,
        -(0.015 + pr * 0.24 + softOver(spreadR, 0.02, 0.03) * 0.9) + Math.min(0, lateralWhip) * 0.35,
      );
    }
    if (panels.tailL) {
      const baseL = 0.02 + softOver(-swingL, 0.1) * 0.8 + softOver(swingL, 0.5) * 0.9 + Math.max(0, trailPitch) * 0.65;
      const baseR = 0.02 + softOver(-swingR, 0.1) * 0.8 + softOver(swingR, 0.5) * 0.9 + Math.max(0, trailPitch) * 0.65;
      panels.tailL.rotation.set(clamp(baseL, 0.02, 1.25), 0, clamp(lateralWhip * 0.45, -0.32, 0.32));
      panels.tailR.rotation.set(clamp(baseR, 0.02, 1.25), 0, clamp(lateralWhip * 0.45, -0.32, 0.32));
    }
    if (panels.coatFrontL) {
      const fl = softOver(swingL, 0.18);
      const fr = softOver(swingR, 0.18);
      panels.coatFrontL.rotation.set(-clamp(0.015 + fl * 0.92, 0.015, 1.32), 0, 0.01 + fl * 0.18);
      panels.coatFrontR.rotation.set(-clamp(0.015 + fr * 0.92, 0.015, 1.32), 0, -(0.01 + fr * 0.18));
    }

    // Swept thigh-envelope vertex deformation: computes each closed double-walled garment panel
    // in `hips`-local space with >= 0.011 * scale clearance (> 6 mm * scale) outside both thighs & shins,
    // then inverse-rotates into the panel's local frame so rendered world geometry matches identically.
    for (let gIdx = 0; gIdx < garmentRigs.length; gIdx++) {
      const rig = garmentRigs[gIdx];
      const {
        panel,
        geo,
        posAttr,
        rxTop,
        rzTop,
        rxBot,
        rzBot,
        yTop,
        yBot,
        thetaStart,
        thetaEnd,
        thickness,
        segsU,
        segsV,
        cols,
        rows,
        gridCount,
        yAttach,
        zAttach,
        kind,
        side,
        layerOffset,
        nextPos,
        midPos,
        midNrm,
      } = rig;

      const halfT = thickness * 0.5;
      const rThighClear = _thighMaxR + _garmentClearance + halfT + layerOffset;
      const rShinClear = _shinMaxR + _garmentClearance + halfT + layerOffset;
      const isTail = kind === 'tail';
      const leadSwing = smoothMax(swingL, swingR, 0.06);

      // 1. Progressive contoured macro drape + 2-pass exact thigh/shin capsule clearance in `hips` space.
      for (let iv = 0; iv <= segsV; iv++) {
        const v = iv / segsV;
        const drop = -(yTop + (yBot - yTop) * v); // >= 0
        const rx = lerp(rxTop, rxBot, v);
        const rz = lerp(rzTop, rzBot, v);

        for (let iu = 0; iu <= segsU; iu++) {
          const u = iu / segsU;
          const th = lerp(thetaStart, thetaEnd, u);
          const sTh = Math.sin(th);
          const cTh = Math.cos(th);

          const sw = side > 0 ? swingL : side < 0 ? swingR : leadSwing;
          const sp = side > 0 ? spreadL : side < 0 ? spreadR : Math.max(spreadR, spreadL);

          let px;
          let py;
          let pz;
          if (isTail) {
            // Gravity drapes rear coat tails naturally down behind the hamstrings even during
            // high forward knee flexion (e.g. stair ascent); only backward leg extension (`-sw > 0.08`)
            // or forward run momentum (`trailPitch`) sweeps the tail rearward.
            const phiBack = clamp(
              0.02 + softOver(-sw, 0.08, 0.05) * 0.72 + Math.max(0, trailPitch) * 0.48,
              0.02,
              0.85,
            );
            const sPhi = Math.sin(phiBack);
            const cPhi = Math.cos(phiBack);
            const flare = 0.08 * sPhi + Math.max(0, sp) * 0.35;
            px = sTh * (rx + flare * drop) + lateralWhip * 0.11 * v;
            py = yAttach - drop * cPhi;
            pz = zAttach + cTh * rz - drop * sPhi;
          } else {
            const phi = clamp(softOver(sw, 0.12, 0.06) * 1.02, 0, 1.44);
            const sPhi = Math.sin(phi);
            const cPhi = Math.cos(phi);
            const flare = 0.10 * sPhi + Math.max(0, sp) * 0.45;
            const lapLift =
              (0.068 + layerOffset * 1.15) * sPhi * sPhi * Math.sin(Math.min(1, drop / 0.18) * (pi * 0.5));
            px = sTh * (rx + flare * drop) + lateralWhip * 0.08 * v;
            py = yAttach - drop * cPhi + lapLift;
            pz = zAttach + cTh * rz + drop * sPhi;
          }

          // Two exact projection passes against both thighs and upper shins.
          for (let pass = 0; pass < 2; pass++) {
            for (let li = 0; li < 2; li++) {
              const legSide = li === 0 ? -1 : 1;
              const hA = _hipLoc[li];
              const kB = _kneeLoc[li];
              const sC = _shinEndLoc[li];
              pushOutCapsule(px, py, pz, hA.x, hA.y, hA.z, kB.x, kB.y, kB.z, rThighClear, legSide, kind, th, _swings[li], _pTmp);
              px = _pTmp[0]; py = _pTmp[1]; pz = _pTmp[2];
              pushOutCapsule(px, py, pz, kB.x, kB.y, kB.z, sC.x, sC.y, sC.z, rShinClear, legSide, kind, th, _swings[li], _pTmp);
              px = _pTmp[0]; py = _pTmp[1]; pz = _pTmp[2];
            }
          }

          const k3 = (iv * cols + iu) * 3;
          midPos[k3] = px;
          midPos[k3 + 1] = py;
          midPos[k3 + 2] = pz;
        }
      }

      // 2. Compute smooth outward normals over the deformed mid-surface grid.
      for (let iv = 0; iv <= segsV; iv++) {
        const iv0 = Math.max(0, iv - 1);
        const iv1 = Math.min(segsV, iv + 1);
        for (let iu = 0; iu <= segsU; iu++) {
          const iu0 = Math.max(0, iu - 1);
          const iu1 = Math.min(segsU, iu + 1);
          const duA = (iv * cols + iu0) * 3;
          const duB = (iv * cols + iu1) * 3;
          const dvA = (iv0 * cols + iu) * 3;
          const dvB = (iv1 * cols + iu) * 3;

          const ux = midPos[duB] - midPos[duA];
          const uy = midPos[duB + 1] - midPos[duA + 1];
          const uz = midPos[duB + 2] - midPos[duA + 2];
          const vx = midPos[dvB] - midPos[dvA];
          const vy = midPos[dvB + 1] - midPos[dvA + 1];
          const vz = midPos[dvB + 2] - midPos[dvA + 2];

          // (dP/dv) x (dP/du) points outward when thetaStart < thetaEnd and yTop > yBot.
          let nx = vy * uz - vz * uy;
          let ny = vz * ux - vx * uz;
          let nz = vx * uy - vy * ux;
          let nLen = Math.hypot(nx, ny, nz);
          if (nLen < 1e-8) {
            const th = lerp(thetaStart, thetaEnd, iu / segsU);
            nx = Math.sin(th);
            ny = isTail ? 0 : 0.25;
            nz = Math.cos(th);
            nLen = Math.hypot(nx, ny, nz) || 1;
          }
          const invN = 1 / nLen;
          const k3 = (iv * cols + iu) * 3;
          midNrm[k3] = nx * invN;
          midNrm[k3 + 1] = ny * invN;
          midNrm[k3 + 2] = nz * invN;
        }
      }

      // 3. Emit closed double-walled outer & inner vertices transformed into `panel`-local space.
      // Compare exact quantized Float32 values before copying or dirtying GPU buffers so:
      //   - exact unchanged poses freeze `posAttr.version` for shadow dirty-hash caching
      //   - even tiny cumulative sub-millimetre steps NEVER drift without dirtying GPU buffers & normals
      panel.updateMatrix();
      _panelQInv.copy(panel.quaternion).invert();
      const arr = posAttr.array;
      let changed = !rig.initialized;
      for (let i = 0; i < gridCount; i++) {
        const k3 = i * 3;
        const mx = midPos[k3];
        const my = midPos[k3 + 1];
        const mz = midPos[k3 + 2];
        const nx = midNrm[k3];
        const ny = midNrm[k3 + 1];
        const nz = midNrm[k3 + 2];

        tmpA.set(mx + nx * halfT, my + ny * halfT - yAttach, mz + nz * halfT - zAttach).applyQuaternion(_panelQInv);
        nextPos[k3] = tmpA.x;
        nextPos[k3 + 1] = tmpA.y;
        nextPos[k3 + 2] = tmpA.z;
        if (
          !changed &&
          (nextPos[k3] !== arr[k3] ||
            nextPos[k3 + 1] !== arr[k3 + 1] ||
            nextPos[k3 + 2] !== arr[k3 + 2])
        ) {
          changed = true;
        }

        const ki3 = (gridCount + i) * 3;
        tmpB.set(mx - nx * halfT, my - ny * halfT - yAttach, mz - nz * halfT - zAttach).applyQuaternion(_panelQInv);
        nextPos[ki3] = tmpB.x;
        nextPos[ki3 + 1] = tmpB.y;
        nextPos[ki3 + 2] = tmpB.z;
        if (
          !changed &&
          (nextPos[ki3] !== arr[ki3] ||
            nextPos[ki3 + 1] !== arr[ki3 + 1] ||
            nextPos[ki3 + 2] !== arr[ki3 + 2])
        ) {
          changed = true;
        }
      }

      if (changed) {
        arr.set(nextPos);
        rig.initialized = true;
        posAttr.needsUpdate = true;
        geo.computeVertexNormals();
        geo.computeBoundingSphere();
      }
    }
  }

  let lastPose = null;
  function applyPose(pose) {
    const r = pose.root;
    const h = pose.hips;
    const sp = pose.spine;
    const hd = pose.head;

    root.position.set(r.x, r.y || 0, r.z);
    const rYaw = r.yaw || 0;
    root.rotation.set(0, rYaw, 0);
    hips.position.set((h.dx || 0) / scale, (h.dy || 0) / scale, (h.dz || 0) / scale);
    hips.rotation.set(h.pitch || 0, h.yaw || 0, h.roll || 0);

    // White & Panjabi 3-bone spine distribution (lumbar -> thoracic -> cervical -> head).
    if (pose.spineDistribution) {
      const d = pose.spineDistribution;
      lumbar.rotation.set(d.lumbar.pitch || 0, d.lumbar.yaw || 0, d.lumbar.roll || 0);
      thoracic.rotation.set(d.thoracic.pitch || 0, d.thoracic.yaw || 0, d.thoracic.roll || 0);
      cervical.rotation.set(
        (d.cervical.pitch || 0) + (hd.pitch || 0) * 0.35,
        (d.cervical.yaw || 0) + (hd.yaw || 0) * 0.35,
        (d.cervical.roll || 0) + (hd.roll || 0) * 0.35,
      );
      head.rotation.set((hd.pitch || 0) * 0.65, (hd.yaw || 0) * 0.65, (hd.roll || 0) * 0.65);
    } else {
      distributeSpine(sp.pitch || 0, sp.yaw || 0, sp.roll || 0, _spineOptsLegacy, _spineOut);
      lumbar.rotation.set(_spineOut.lumbar.pitch, _spineOut.lumbar.yaw, _spineOut.lumbar.roll);
      thoracic.rotation.set(_spineOut.thoracic.pitch, _spineOut.thoracic.yaw, _spineOut.thoracic.roll);
      cervical.rotation.set(
        _spineOut.cervical.pitch + (hd.pitch || 0) * 0.35,
        _spineOut.cervical.yaw + (hd.yaw || 0) * 0.35,
        _spineOut.cervical.roll + (hd.roll || 0) * 0.35,
      );
      head.rotation.set((hd.pitch || 0) * 0.65, (hd.yaw || 0) * 0.65, (hd.roll || 0) * 0.65);
    }

    // Thoracic respiratory chest lift rises only the ribcage/clavicles; wrists stay IK-locked!
    thoracic.position.set(0, RIG.lumbarY + (pose.chestLift || 0) / scale, 0);

    root.updateMatrix();
    body.updateMatrix();
    mLocal.multiplyMatrices(root.matrix, body.matrix);
    mInv.copy(mLocal).invert();
    if (articulated) {
      hips.updateMatrix();
      lumbar.updateMatrix();
      thoracic.updateMatrix();
      stageToChest.copy(mLocal).multiply(hips.matrix).multiply(lumbar.matrix).multiply(thoracic.matrix).invert();
      for (let i = 0; i < 2; i++) shoulderSocket(arms[i].start.position, dims, pose, i, stageToChest);
    }
    root.updateWorldMatrix(true, true);

    // Legs & Perry 4-rocker reverse-foot articulation.
    for (let i = 0; i < 2; i++) {
      const f = pose.feet[i];
      const leg = legs[i];
      const fYaw = Number.isFinite(f.yaw) ? f.yaw : rYaw;
      const yawLocal = fYaw - rYaw;
      const pitch = f.pitch || 0;
      const toeBend = f.toeBend || 0;
      const fx = Math.sin(fYaw);
      const fz = Math.cos(fYaw);

      if (f.anklePos) {
        const ao = f._ankleOff;
        if (ao && ao.length >= 6 && ao[0] === f.anklePos[0] && ao[1] === f.anklePos[1] && ao[2] === f.anklePos[2]) {
          const ds = scale - 1;
          tmpA.set(f.anklePos[0] + ds * ao[3], f.anklePos[1] + ds * ao[4], f.anklePos[2] + ds * ao[5]);
          tmpB.copy(tmpA).applyMatrix4(mInv);
        } else {
          toBody(f.anklePos, tmpB);
        }
      } else {
        const pivot = pitch > 0 ? RIG.ball * scale : pitch < 0 ? -RIG.heel * scale : 0;
        const forePitch = Math.max(0, pitch - toeBend);
        const toeExtraLen = 0.073 * scale;
        const along =
          pivot - pivot * Math.cos(pitch) + dims.ankle * Math.sin(pitch) +
          (forePitch > 1e-6 ? toeExtraLen * (1 - Math.cos(forePitch)) : 0);
        const up =
          dims.ankle * Math.cos(pitch) + pivot * Math.sin(pitch) +
          (forePitch > 1e-6 ? toeExtraLen * Math.sin(forePitch) : 0);
        tmpA.set(f.pos[0] + fx * along, f.pos[1] + up, f.pos[2] + fz * along);
        tmpB.copy(tmpA).applyMatrix4(mInv);
      }

      if (isValidKnee(f.knee)) tmpC.set(f.knee[0], f.knee[1], f.knee[2]);
      else tmpC.set(leg.side * 0.08, 0, 1).applyAxisAngle(UP, yawLocal);
      leg.solve(tmpB, tmpC);
      if (f.anklePos && isValidQuat(f.quat)) {
        leg.end.quaternion
          .set(f.quat[0], f.quat[1], f.quat[2], f.quat[3])
          .normalize()
          .premultiply(_footYaw.setFromAxisAngle(UP, -rYaw))
          .normalize();
      } else {
        leg.end.rotation.set(pitch, yawLocal, 0);
      }
      if (leg.toePivot) leg.toePivot.rotation.x = -toeBend;

      // Measure ACTUAL solved sole-bottom stage & world Y directly from solved shoe transforms
      // (never report an idealized anchor that hides IK clamping or floating soles!).
      leg.end.updateMatrix();
      _mEndStage.multiplyMatrices(mLocal, leg.end.matrix);
      _mEndWorld.multiplyMatrices(body.matrixWorld, leg.end.matrix);

      let minSoleStageY = Infinity;
      let minSoleWorldY = Infinity;
      for (const lz of [-0.056, 0, RIG.ball]) {
        _solePt.set(0, -RIG.ankleY, lz).applyMatrix4(_mEndStage);
        if (_solePt.y < minSoleStageY) minSoleStageY = _solePt.y;
        _solePt.set(0, -RIG.ankleY, lz).applyMatrix4(_mEndWorld);
        if (_solePt.y < minSoleWorldY) minSoleWorldY = _solePt.y;
      }
      if (leg.toePivot) {
        leg.toePivot.updateMatrix();
        _mToeStage.multiplyMatrices(_mEndStage, leg.toePivot.matrix);
        _mToeWorld.multiplyMatrices(_mEndWorld, leg.toePivot.matrix);
        for (const tz of [-0.009, 0.073]) {
          _solePt.set(0, 0, tz).applyMatrix4(_mToeStage);
          if (_solePt.y < minSoleStageY) minSoleStageY = _solePt.y;
          _solePt.set(0, 0, tz).applyMatrix4(_mToeWorld);
          if (_solePt.y < minSoleWorldY) minSoleWorldY = _solePt.y;
        }
      }

      const st = state.feet[i];
      const touchLocalZ = pitch >= 0 ? RIG.ball : -RIG.heel;
      _solePt.set(0, -RIG.ankleY, touchLocalZ).applyMatrix4(_mEndStage);
      st.contact.set(_solePt.x, minSoleStageY, _solePt.z);
      st.soleY = minSoleStageY;
      st.soleWorldY = minSoleWorldY;
      st.planted = Boolean(f.planted);
      st.residual = leg.residual * scale;
      st.pitch = pitch;
      st.toeBend = toeBend;
      st.rocker = f.rocker ?? (f.planted ? 2 : 0);
    }

    // Arms: 3 fixed refinement passes solve the wrist so the grasp point lands cleanly on target.
    body.getWorldQuaternion(qB);
    for (let i = 0; i < 2; i++) {
      const hnd = pose.hands[i];
      const arm = arms[i];
      const rig = arm.rig;
      const shp = resolveHandShape(hnd.shape);
      rig.setShape(shp);

      const grasp = rig.contact || shp.grasp;
      tmpA.set(grasp[0] * handScale, grasp[1] * handScale, grasp[2] * handScale).applyEuler(rig.root.rotation);
      const gx = tmpA.x;
      const gy = tmpA.y;
      const gz = tmpA.z;

      toBody(hnd.pos, goalV);
      _bendObj.swivel = hnd.swivel || 0;
      _bendObj.floor = hnd.floor == null ? null : toBody([r.x, hnd.floor, r.z], tmpB).y;
      _bendObj.softZone = hnd.softZone ?? null;
      _bendObj.carry = hnd.elbowCarry || 0;
      _bendObj.spread = hnd.elbowSpread || 0;

      let hasLockQuat = false;
      if (hnd.quat && (hnd.hold ?? 1) > 0) {
        // Decompose orthonormal rotation from scaled `mLocal` so non-unit figure scales never corrupt wrist lock!
        mLocal.decompose(_decompPos, qA, _decompScale);
        qA.normalize().invert();
        qLock.set(hnd.quat[0], hnd.quat[1], hnd.quat[2], hnd.quat[3]).normalize().premultiply(qA).normalize();
        hasLockQuat = true;
      }

      wristV.copy(goalV);
      for (let pass = 0; pass < 3; pass++) {
        arm.solve(wristV, _bendObj);
        tmpC.subVectors(arm.end.position, arm.mid).normalize();
        arm.end.quaternion.setFromUnitVectors(FWD, tmpC);
        if (hnd.roll) arm.end.rotateZ(arm.side * hnd.roll);
        if (hasLockQuat) arm.end.quaternion.slerp(qLock, clamp(hnd.hold ?? 1));
        wristV.copy(goalV).sub(tmpC.set(gx, gy, gz).applyQuaternion(arm.end.quaternion));
      }
      arm.solve(wristV, _bendObj);

      const st = state.hands[i];
      st.grasp.set(gx, gy, gz).applyQuaternion(arm.end.quaternion).add(arm.end.position).applyMatrix4(mLocal);
      st.wrist.copy(arm.end.position).applyMatrix4(mLocal);
      st.elbow.copy(arm.mid).applyMatrix4(mLocal);
      st.shoulder.copy(arm.shoulder.position).applyMatrix4(mLocal);
      st.target.set(hnd.pos[0], hnd.pos[1], hnd.pos[2]);
      st.residual = st.grasp.distanceTo(st.target);
      st.elbowFloor = hnd.floor == null ? null : hnd.floor;
      const poseGripTarget = Array.isArray(pose.gripTargets)
        ? pose.gripTargets.find((g) => g && g.hand === i) || null
        : null;
      st.grip = hnd.grip ?? hnd.gripAnchor ?? poseGripTarget ?? null;
    }

    updateGarments(pose);
    root.updateWorldMatrix(false, true);
    lastPose = pose;
    return pose;
  }

  let figure = null;

  /**
   * Neutral standing, seated, or stooped elder pose for a root placement. Pure function of its arguments.
   */
  function restPose(rootSpec, { posture = defaultPosture, seatHeight = 0.45, footForward = null } = {}) {
    const r = { x: rootSpec.x, y: rootSpec.y || 0, z: rootSpec.z, yaw: rootSpec.yaw || 0 };
    const sn = Math.sin(r.yaw);
    const cs = Math.cos(r.yaw);
    const at = (lx, ly, lz) => [r.x + lx * cs + lz * sn, r.y + ly, r.z - lx * sn + lz * cs];
    const seated = posture === 'seated';
    const elder = posture === 'elder';
    const hipY = seated ? seatHeight + dims.seatDrop : elder ? dims.hipRest - 0.024 * scale : dims.hipRest;
    const ff = footForward ?? (seated ? 0.36 * scale : 0);
    // Natural proportions hang wrists at ~48.2% of standing height (ANSUR II adult mean: 0.853 / 1.768 = 0.4825).
    const standHandDrop = natural ? 0.140 : 0.256;
    const elderSpine = elder
      ? {
          lumbar: { pitch: 0.07, yaw: 0, roll: 0 },
          thoracic: { pitch: 0.24, yaw: 0, roll: 0 },
          cervical: { pitch: -0.14, yaw: 0, roll: 0 },
        }
      : null;
    const pose = {
      root: r,
      hips: { dx: 0, dy: hipY, dz: elder ? -0.018 * scale : 0, pitch: elder ? 0.05 : 0, yaw: 0, roll: 0 },
      spine: { pitch: elder ? 0.31 : 0, yaw: 0, roll: 0 },
      head: { pitch: elder ? -0.10 : 0, yaw: 0, roll: 0 },
      chestLift: 0,
      shoulderBreath: 0,
      spineDistribution: elderSpine,
      garmentLag: null,
      feet: [-1, 1].map((side) => ({
        pos: at(side * (seated ? 0.112 : elder ? 0.106 : RIG.stance) * scale, 0, ff),
        yaw: r.yaw + side * (seated ? 0.06 : 0.09),
        pitch: 0,
        toeBend: 0,
        planted: true,
      })),
      hands: [-1, 1].map((side) => ({
        pos: seated
          ? at(side * 0.175 * scale, hipY + 0.07 * scale, 0.3 * scale)
          : at(
              side * 0.202 * build * scale,
              hipY - (standHandDrop + (elder ? 0.018 : 0)) * scale,
              (elder ? 0.092 : 0.048) * scale,
            ),
        quat: null,
        hold: 0,
        swivel: seated && armPosture !== 'relaxed' ? -.58 : standingSwivel,
        roll: seated ? 0 : -1.32,
        floor: null,
        shape: seated ? HAND_PRESETS.rest_flat : HAND_PRESETS.relaxed,
      })),
    };
    if (figure && figure.garments) {
      adjustRestHands(figure, pose, { posture: seated ? 'seated' : 'standing', seatHeight, footForward });
      if (!seated && (natural || elder)) {
        const naturalY = r.y + hipY - (standHandDrop + (elder ? 0.018 : 0)) * scale;
        for (let i = 0; i < 2; i++) pose.hands[i].pos[1] = naturalY;
      }
    }
    return pose;
  }

  applyPose(restPose({ x: opts.x || 0, y: opts.y || 0, z: opts.z || 0, yaw: opts.yaw || 0 }));

  figure = {
    name,
    root,
    body,
    hips,
    spine,
    lumbar,
    thoracic,
    cervical,
    spineBones: Object.freeze({ lumbar, thoracic, cervical }),
    standingSwivel,
    head,
    hat,
    scale,
    build,
    proportions,
    trunkShape,
    posture: defaultPosture,
    dims,
    limbs,
    arms,
    legs,
    hands,
    feetPivots: Object.freeze([legs[0].toePivot, legs[1].toePivot]),
    panels,
    state,
    applyPose,
    restPose,
    get pose() {
      return lastPose;
    },
    stagePoint(obj, out = V()) {
      obj.getWorldPosition(out);
      return root.parent ? root.parent.worldToLocal(out) : out;
    },
    stageQuat(obj, out = new T.Quaternion()) {
      obj.getWorldQuaternion(out);
      return root.parent ? out.premultiply(root.parent.getWorldQuaternion(qA).invert()) : out;
    },
  };
  root.userData.figure = figure;
  registerApplyPose(figure, applyPose);
  if (onePiece) {
    const cut = GARMENT_CUTS[coat];
    // Coat-matched self-faced lapel material (never a jarring white strip in bright themes).
    const selfLapelMat = (() => {
      const c = coatMat.color ? coatMat.color.clone().multiplyScalar(coat === 'frockCoat' ? 0.80 : 0.84) : new T.Color('#302C2A');
      return K.mat(`#${c.getHexString()}`, coat === 'frockCoat' ? 0.72 : 0.84, 0.02, { name: `${name}.lapelMat` });
    })();
    const hasLapels = Boolean(cut.lapels || hasCoat || collar === 'lapel');
    const waistcoatMat = cut.waistcoat
      ? (opts.waistcoatMat || K.mat('#2A2628', 0.74, 0.02, { name: `${name}.waistcoatMat` }))
      : null;
    const btnMat = cut.buttons
      ? (coat === 'frockCoat' ? K.mat('#221F20', 0.42, 0.18, { name: `${name}.jetBtn` }) : m.coal)
      : null;
    const waistcoatBtnMat = cut.waistcoat
      ? K.mat('#8F7648', 0.38, 0.52, { name: `${name}.brassBtn` })
      : null;
    dressFigure(K, figure, {
      top: {
        material: torsoMat,
        hem: cut.hem,
        flare: cut.flare,
        spare: cut.spare,
        cloth: cut.cloth,
        buttons: btnMat,
        lapels: hasLapels ? (opts.lapelMat || selfLapelMat) : null,
        lapelStyle: cut.lapels || 'notched',
        waistSeam: Boolean(cut.waistSeam),
        waistcoat: waistcoatMat,
        waistcoatButtons: waistcoatBtnMat,
        sash: cut.sash ? (opts.sashMat || selfLapelMat) : null,
        shirtSleeve: isShirtSleeve,
      },
      apron: apron ? { material: apronMat, bib: apron === 'waist' ? null : undefined } : null,
    });
    // Ensure restPose re-drapes cleanly after dressFigure attaches garments (e.g. elder / natural).
    if (defaultPosture !== 'standing' || natural) {
      figure.applyPose(restPose({ x: opts.x || 0, y: opts.y || 0, z: opts.z || 0, yaw: opts.yaw || 0 }));
    }
  }
  if (modelledShoes) wearFootwear(K, figure, footwear);
  if (modelledHair) dressHair(K, figure, hair);
  return figure;
}

const _blendSpine = { lumbar: { pitch: 0, yaw: 0, roll: 0 }, thoracic: { pitch: 0, yaw: 0, roll: 0 }, cervical: { pitch: 0, yaw: 0, roll: 0 } };
const _blendQa = new T.Quaternion();
const _blendQb = new T.Quaternion();
const _blendEuler = new T.Euler(0, 0, 0, 'YXZ');
const _blendOffA = [0, 0, 0];
const _blendOffB = [0, 0, 0];
const _blendAnkA = [0, 0, 0];
const _blendAnkB = [0, 0, 0];
const _blendKneeA = [0, 0, 0];
const _blendKneeB = [0, 0, 0];

const _LJ_UP = new T.Vector3(0, 1, 0);
const _ljEuler = new T.Euler(0, 0, 0, 'YXZ');
const _ljHip = new T.Vector3();
const _ljTmp = new T.Vector3();
const _ljOrigin = [0, 0, 0];
const _ljTarget = [0, 0, 0];
const _ljRef = [0, 0, 0];
const _ljOpts = { limbType: 'leg', refVector: _ljRef, softZone: 0.004 * (RIG.thigh + RIG.shin) };
const _ljIkOut = { mid: [0, 0, 0], end: [0, 0, 0], upperDir: [0, 0, 0], lowerDir: [0, 0, 0], bendDir: [0, 0, 0] };

/** Scale=1 Perry 4-rocker ankle offset from a foot ground contact `(pos, yaw, pitch, toeBend)`. */
function footAnkleOffsetUnit(f, fallbackYaw, out) {
  const pitch = f.pitch || 0;
  const toeBend = f.toeBend || 0;
  const yaw = Number.isFinite(f.yaw) ? f.yaw : (fallbackYaw || 0);
  const pivot = pitch > 0 ? RIG.ball : pitch < 0 ? -RIG.heel : 0;
  const forePitch = Math.max(0, pitch - toeBend);
  const along =
    pivot - pivot * Math.cos(pitch) + RIG.ankleY * Math.sin(pitch) +
    (forePitch > 1e-6 ? 0.073 * (1 - Math.cos(forePitch)) : 0);
  const up =
    RIG.ankleY * Math.cos(pitch) + pivot * Math.sin(pitch) +
    (forePitch > 1e-6 ? 0.073 * Math.sin(forePitch) : 0);
  out[0] = Math.sin(yaw) * along;
  out[1] = up;
  out[2] = Math.cos(yaw) * along;
  return out;
}

/** True iff `k` is a finite non-zero 3-vector suitable for knee aim. */
function isValidKnee(k) {
  if (!k || k.length < 3) return false;
  const x = k[0], y = k[1], z = k[2];
  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) && (x * x + y * y + z * z) > 1e-12;
}

/** True iff `q` is a finite non-zero 4-component quaternion. */
function isValidQuat(q) {
  if (!q || q.length < 4) return false;
  const x = q[0], y = q[1], z = q[2], w = q[3];
  return Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) && Number.isFinite(w) && (x * x + y * y + z * z + w * w) > 1e-12;
}

/** Unit knee direction in root frame from `foot.knee` or default `(side * 0.08, 0, 1)` rotated by local foot yaw. */
function footKneeUnit(f, side, rootYaw, out) {
  if (isValidKnee(f.knee)) {
    const x = f.knee[0], y = f.knee[1], z = f.knee[2];
    const len = Math.hypot(x, y, z);
    out[0] = x / len; out[1] = y / len; out[2] = z / len;
    return out;
  }
  const rYaw = rootYaw || 0;
  const fYaw = Number.isFinite(f.yaw) ? f.yaw : rYaw;
  const yawLocal = fYaw - rYaw;
  const cs = Math.cos(yawLocal), sn = Math.sin(yawLocal);
  const rx = side * 0.08 * cs + sn;
  const rz = -side * 0.08 * sn + cs;
  const inv = 1 / Math.hypot(rx, rz);
  out[0] = rx * inv; out[1] = 0; out[2] = rz * inv;
  return out;
}

/** Stage-frame shoe quaternion from `foot.quat` (only when `foot.anklePos` is set) or ground `(pitch, yaw)`. */
function footStageQuat(f, fallbackYaw, qOut) {
  if (f.anklePos && isValidQuat(f.quat)) return qOut.set(f.quat[0], f.quat[1], f.quat[2], f.quat[3]).normalize();
  const fYaw = Number.isFinite(f.yaw) ? f.yaw : (fallbackYaw || 0);
  return qOut.setFromEuler(_blendEuler.set(f.pitch || 0, fYaw, 0, 'YXZ'));
}

function writeStagePt(dst, x, y, z) {
  if (dst && typeof dst.set === 'function') { dst.set(x, y, z); return dst; }
  if (dst) { dst[0] = x; dst[1] = y; dst[2] = z; return dst; }
  return [x, y, z];
}

function ensureFootPool(out) {
  if (out._pool) return out._pool;
  if (out._blendFootPool) return out._blendFootPool;
  const fp = {
    anklePos: [[0, 0, 0], [0, 0, 0]],
    footKnee: [[0, 0, 0], [0, 0, 0]],
    footQuat: [[0, 0, 0, 1], [0, 0, 0, 1]],
    ankleOff: [[0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0]],
  };
  Object.defineProperty(out, '_blendFootPool', { enumerable: false, writable: false, value: fp });
  return fp;
}

/**
 * Blends optional free-foot fields (`anklePos`, `_ankleOff`, `knee`, `quat`) from `fa` -> `fb`
 * into `fo` at weight `t`. Uses `pool` when provided (zero allocations), allocates fresh arrays
 * when `pool` is null (no reference sharing), and never writes `knee: null` or `quat: null` onto
 * plain feet that carry none.
 */
export function blendFreeFootExtras(fa, fb, raYaw, rbYaw, i, t, fo, pool = null) {
  const side = i ? 1 : -1;
  const omt = 1 - t;

  if (t <= 0 || t >= 1) {
    const src = t <= 0 ? fa : fb;
    if (src.anklePos) {
      const ab = pool ? pool.anklePos[i] : [0, 0, 0];
      ab[0] = src.anklePos[0]; ab[1] = src.anklePos[1]; ab[2] = src.anklePos[2];
      fo.anklePos = ab;
      const ao = src._ankleOff;
      if (ao && ao.length >= 6 && ao[0] === src.anklePos[0] && ao[1] === src.anklePos[1] && ao[2] === src.anklePos[2]) {
        const dstOff = pool ? pool.ankleOff[i] : [0, 0, 0, 0, 0, 0];
        for (let k = 0; k < 6; k++) dstOff[k] = ao[k];
        fo._ankleOff = dstOff;
      } else if ('_ankleOff' in fo) delete fo._ankleOff;
    } else {
      if ('anklePos' in fo) fo.anklePos = null;
      if ('_ankleOff' in fo) delete fo._ankleOff;
    }
    if (isValidKnee(src.knee)) {
      const kb = pool ? pool.footKnee[i] : [0, 0, 0];
      kb[0] = src.knee[0]; kb[1] = src.knee[1]; kb[2] = src.knee[2];
      fo.knee = kb;
    } else if ('knee' in fo) delete fo.knee;
    if (src.anklePos && isValidQuat(src.quat)) {
      const qb = pool ? pool.footQuat[i] : [0, 0, 0, 1];
      qb[0] = src.quat[0]; qb[1] = src.quat[1]; qb[2] = src.quat[2]; qb[3] = src.quat[3];
      fo.quat = qb;
    } else if ('quat' in fo) delete fo.quat;
    return;
  }

  // Free ankle position (and stature-scaling _ankleOff when blending with a grounded foot)
  if (fa.anklePos || fb.anklePos) {
    let hasOff = false;
    const readEnd = (f, rYaw, ankOut, offOut) => {
      if (f.anklePos) {
        ankOut[0] = f.anklePos[0]; ankOut[1] = f.anklePos[1]; ankOut[2] = f.anklePos[2];
        const ao = f._ankleOff;
        if (ao && ao.length >= 6 && ao[0] === f.anklePos[0] && ao[1] === f.anklePos[1] && ao[2] === f.anklePos[2]) {
          offOut[0] = ao[3]; offOut[1] = ao[4]; offOut[2] = ao[5];
          hasOff = true;
        } else { offOut[0] = 0; offOut[1] = 0; offOut[2] = 0; }
      } else {
        footAnkleOffsetUnit(f, rYaw, offOut);
        ankOut[0] = f.pos[0] + offOut[0]; ankOut[1] = f.pos[1] + offOut[1]; ankOut[2] = f.pos[2] + offOut[2];
        hasOff = true;
      }
    };
    readEnd(fa, raYaw, _blendAnkA, _blendOffA);
    readEnd(fb, rbYaw, _blendAnkB, _blendOffB);
    const ab = pool ? pool.anklePos[i] : [0, 0, 0];
    ab[0] = _blendAnkA[0] * omt + _blendAnkB[0] * t;
    ab[1] = _blendAnkA[1] * omt + _blendAnkB[1] * t;
    ab[2] = _blendAnkA[2] * omt + _blendAnkB[2] * t;
    fo.anklePos = ab;
    if (hasOff) {
      const dstOff = pool ? pool.ankleOff[i] : [0, 0, 0, 0, 0, 0];
      dstOff[0] = ab[0]; dstOff[1] = ab[1]; dstOff[2] = ab[2];
      dstOff[3] = _blendOffA[0] * omt + _blendOffB[0] * t;
      dstOff[4] = _blendOffA[1] * omt + _blendOffB[1] * t;
      dstOff[5] = _blendOffA[2] * omt + _blendOffB[2] * t;
      fo._ankleOff = dstOff;
    } else if ('_ankleOff' in fo) delete fo._ankleOff;
  } else {
    if ('anklePos' in fo) fo.anklePos = null;
    if ('_ankleOff' in fo) delete fo._ankleOff;
  }

  // Foot knee direction (never attach null onto plain feet)
  if (isValidKnee(fa.knee) || isValidKnee(fb.knee)) {
    footKneeUnit(fa, side, raYaw, _blendKneeA);
    footKneeUnit(fb, side, rbYaw, _blendKneeB);
    let kx = _blendKneeA[0] * omt + _blendKneeB[0] * t;
    let ky = _blendKneeA[1] * omt + _blendKneeB[1] * t;
    let kz = _blendKneeA[2] * omt + _blendKneeB[2] * t;
    let kl = Math.hypot(kx, ky, kz);
    if (kl < 1e-6) { kx = side * 0.08; ky = 0; kz = 1; kl = Math.hypot(kx, kz); }
    const kb = pool ? pool.footKnee[i] : [0, 0, 0];
    kb[0] = kx / kl; kb[1] = ky / kl; kb[2] = kz / kl;
    fo.knee = kb;
  } else if ('knee' in fo) delete fo.knee;

  // Foot shoe quaternion (only counts together with anklePos; never attach null onto plain feet)
  if ((fa.anklePos && isValidQuat(fa.quat)) || (fb.anklePos && isValidQuat(fb.quat))) {
    footStageQuat(fa, raYaw, _blendQa);
    footStageQuat(fb, rbYaw, _blendQb);
    _blendQa.slerp(_blendQb, t).normalize();
    const qb = pool ? pool.footQuat[i] : [0, 0, 0, 1];
    qb[0] = _blendQa.x; qb[1] = _blendQa.y; qb[2] = _blendQa.z; qb[3] = _blendQa.w;
    fo.quat = qb;
  } else if ('quat' in fo) delete fo.quat;
}

/**
 * Exact stage-frame `{ hip, knee, ankle }` of leg `i` (`0` right, `1` left) for `pose`,
 * solving the same 2-bone IK that `figure.applyPose(pose)` draws. Zero allocations when
 * `out` is supplied with pre-allocated `{ hip, knee, ankle }` arrays or `Vector3`s.
 */
export function legJoints(figure, pose, i, out = null) {
  const side = i ? 1 : -1;
  const scale = figure.dims.scale;
  const invScale = 1 / scale;
  const r = pose.root;
  const h = pose.hips;
  const f = pose.feet[i];
  const rYaw = r.yaw || 0;
  const rY = r.y || 0;
  const cs = Math.cos(rYaw);
  const sn = Math.sin(rYaw);

  _ljEuler.set(h.pitch || 0, h.yaw || 0, h.roll || 0, 'YXZ');
  _ljHip.set(side * RIG.hipX, 0, 0).applyEuler(_ljEuler);
  _ljOrigin[0] = _ljHip.x + (h.dx || 0) * invScale;
  _ljOrigin[1] = _ljHip.y + (h.dy || 0) * invScale;
  _ljOrigin[2] = _ljHip.z + (h.dz || 0) * invScale;

  const fYaw = Number.isFinite(f.yaw) ? f.yaw : rYaw;
  let sx, sy, sz;
  if (f.anklePos) {
    const ao = f._ankleOff;
    if (ao && ao.length >= 6 && ao[0] === f.anklePos[0] && ao[1] === f.anklePos[1] && ao[2] === f.anklePos[2]) {
      const ds = scale - 1;
      sx = f.anklePos[0] + ds * ao[3];
      sy = f.anklePos[1] + ds * ao[4];
      sz = f.anklePos[2] + ds * ao[5];
    } else {
      sx = f.anklePos[0]; sy = f.anklePos[1]; sz = f.anklePos[2];
    }
  } else {
    const pitch = f.pitch || 0;
    const toeBend = f.toeBend || 0;
    const pivot = pitch > 0 ? RIG.ball * scale : pitch < 0 ? -RIG.heel * scale : 0;
    const forePitch = Math.max(0, pitch - toeBend);
    const toeExtraLen = 0.073 * scale;
    const along =
      pivot - pivot * Math.cos(pitch) + figure.dims.ankle * Math.sin(pitch) +
      (forePitch > 1e-6 ? toeExtraLen * (1 - Math.cos(forePitch)) : 0);
    const up =
      figure.dims.ankle * Math.cos(pitch) + pivot * Math.sin(pitch) +
      (forePitch > 1e-6 ? toeExtraLen * Math.sin(forePitch) : 0);
    sx = f.pos[0] + Math.sin(fYaw) * along;
    sy = f.pos[1] + up;
    sz = f.pos[2] + Math.cos(fYaw) * along;
  }

  const dx = sx - r.x;
  const dy = sy - rY;
  const dz = sz - r.z;
  _ljTarget[0] = (dx * cs - dz * sn) * invScale;
  _ljTarget[1] = dy * invScale;
  _ljTarget[2] = (dx * sn + dz * cs) * invScale;

  if (isValidKnee(f.knee)) {
    _ljRef[0] = f.knee[0]; _ljRef[1] = f.knee[1]; _ljRef[2] = f.knee[2];
  } else {
    _ljTmp.set(side * 0.08, 0, 1).applyAxisAngle(_LJ_UP, fYaw - rYaw);
    _ljRef[0] = _ljTmp.x; _ljRef[1] = _ljTmp.y; _ljRef[2] = _ljTmp.z;
  }

  solve2BoneSoftIK(_ljOrigin, _ljTarget, RIG.thigh, RIG.shin, 0, _ljOpts, _ljIkOut);

  const res = out || { hip: [0, 0, 0], knee: [0, 0, 0], ankle: [0, 0, 0] };
  const ox = _ljOrigin[0], oy = _ljOrigin[1], oz = _ljOrigin[2];
  const kx = _ljIkOut.mid[0], ky = _ljIkOut.mid[1], kz = _ljIkOut.mid[2];
  const ex = _ljIkOut.end[0], ey = _ljIkOut.end[1], ez = _ljIkOut.end[2];
  res.hip = writeStagePt(res.hip, r.x + scale * (ox * cs + oz * sn), rY + scale * oy, r.z + scale * (-ox * sn + oz * cs));
  res.knee = writeStagePt(res.knee, r.x + scale * (kx * cs + kz * sn), rY + scale * ky, r.z + scale * (-kx * sn + kz * cs));
  res.ankle = writeStagePt(res.ankle, r.x + scale * (ex * cs + ez * sn), rY + scale * ey, r.z + scale * (-ex * sn + ez * cs));
  return res;
}

/**
 * Weighted blend of two poses (`w = 0` yields `a`, `w = 1` yields `b`).
 */
export function blendPose(a, b, w) {
  if (w <= 0) return a;
  if (w >= 1) return b;
  const num = (x, y) => lerp(x || 0, y || 0, w);
  const vec = (p, q) => [lerp(p[0], q[0], w), lerp(p[1], q[1], w), lerp(p[2], q[2], w)];
  const rot = (p, q) => ({
    pitch: num(p.pitch, q.pitch),
    yaw: lerpAngle(p.yaw || 0, q.yaw || 0, w),
    roll: num(p.roll, q.roll),
  });
  const qa = _blendQa;
  const qb = _blendQb;

  // When only one pose spells out its spine segments, the other gives the shares it is posed with.
  let spineDistribution = null;
  if (a.spineDistribution || b.spineDistribution) {
    const da = a.spineDistribution || materializeSpineDistribution(a, _blendSpine);
    const db = b.spineDistribution || materializeSpineDistribution(b, _blendSpine);
    spineDistribution = {
      lumbar: rot(da.lumbar, db.lumbar),
      thoracic: rot(da.thoracic, db.thoracic),
      cervical: rot(da.cervical, db.cervical),
    };
  }

  let garmentLag = null;
  if (a.garmentLag || b.garmentLag) {
    garmentLag = {
      trailPitch: num(a.garmentLag?.trailPitch, b.garmentLag?.trailPitch),
      lateralWhip: num(a.garmentLag?.lateralWhip, b.garmentLag?.lateralWhip),
    };
  }

  return {
    root: {
      x: num(a.root.x, b.root.x),
      y: num(a.root.y, b.root.y),
      z: num(a.root.z, b.root.z),
      yaw: lerpAngle(a.root.yaw, b.root.yaw, w),
    },
    hips: { dx: num(a.hips.dx, b.hips.dx), dy: num(a.hips.dy, b.hips.dy), dz: num(a.hips.dz, b.hips.dz), ...rot(a.hips, b.hips) },
    spine: rot(a.spine, b.spine),
    head: rot(a.head, b.head),
    chestLift: num(a.chestLift, b.chestLift),
    shoulderBreath: num(a.shoulderBreath, b.shoulderBreath),
    spineDistribution,
    garmentLag,
    feet: [0, 1].map((i) => {
      const fa = a.feet[i];
      const fb = b.feet[i];
      const fo = {
        pos: vec(fa.pos, fb.pos),
        yaw: lerpAngle(fa.yaw, fb.yaw, w),
        pitch: num(fa.pitch, fb.pitch),
        toeBend: num(fa.toeBend, fb.toeBend),
        planted:
          fa.planted &&
          fb.planted &&
          Math.hypot(
            fa.pos[0] - fb.pos[0],
            fa.pos[1] - fb.pos[1],
            fa.pos[2] - fb.pos[2],
          ) < 1e-9,
      };
      blendFreeFootExtras(fa, fb, a.root.yaw || 0, b.root.yaw || 0, i, w, fo, null);
      return fo;
    }),
    hands: [0, 1].map((i) => {
      const p = a.hands[i];
      const q = b.hands[i];
      let quat = null;
      let hold = 0;
      if (p.quat && q.quat) {
        quat = qa.fromArray(p.quat).slerp(qb.fromArray(q.quat), w).toArray();
        hold = num(p.hold ?? 1, q.hold ?? 1);
      } else if (p.quat) {
        quat = p.quat;
        hold = (p.hold ?? 1) * (1 - w);
      } else if (q.quat) {
        quat = q.quat;
        hold = (q.hold ?? 1) * w;
      }
      return {
        pos: vec(p.pos, q.pos),
        quat,
        hold,
        swivel: num(p.swivel, q.swivel),
        elbowCarry: num(p.elbowCarry, q.elbowCarry),
        elbowSpread: num(p.elbowSpread, q.elbowSpread),
        roll: num(p.roll, q.roll),
        floor:
          p.floor == null
            ? q.floor == null
              ? null
              : q.floor
            : q.floor == null
              ? p.floor
              : lerp(p.floor, q.floor, w),
        shape: blendHandShape(p.shape, q.shape, w),
      };
    }),
  };
}

/**
 * Deep copy so a controller can modify a pose without mutating its source.
 */
export function clonePose(p) {
  return {
    root: { ...p.root },
    hips: { ...p.hips },
    spine: { ...p.spine },
    head: { ...p.head },
    chestLift: p.chestLift || 0,
    shoulderBreath: p.shoulderBreath || 0,
    wristLocked: Boolean(p.wristLocked),
    spineDistribution: p.spineDistribution
      ? {
          lumbar: { ...p.spineDistribution.lumbar },
          thoracic: { ...p.spineDistribution.thoracic },
          cervical: { ...p.spineDistribution.cervical },
        }
      : null,
    garmentLag: p.garmentLag ? { ...p.garmentLag } : null,
    gripTargets: Array.isArray(p.gripTargets) ? p.gripTargets.map((g) => (g ? { ...g } : g)) : undefined,
    feet: p.feet.map((f) => {
      const c = {
        ...f,
        pos: f.pos.slice(),
        anklePos: f.anklePos ? Array.from(f.anklePos) : undefined,
        contactPoint: f.contactPoint ? f.contactPoint.slice() : undefined,
      };
      if (f.knee) c.knee = Array.from(f.knee);
      else if ('knee' in c) delete c.knee;
      if (f.quat) c.quat = Array.from(f.quat);
      else if ('quat' in c) delete c.quat;
      if (f._ankleOff) c._ankleOff = Array.from(f._ankleOff);
      else if ('_ankleOff' in c) delete c._ankleOff;
      return c;
    }),
    hands: p.hands.map((h) => {
      const c = { ...h, pos: h.pos.slice(), quat: h.quat ? h.quat.slice() : null };
      // A shape may live in a reused buffer; the clone keeps its own copy.
      if (h.shape) c.shape = ownHandShape(h.shape);
      return c;
    }),
  };
}

/**
 * Zero-GC in-place pose blend into a preallocated `out` pose buffer (`w = 0 -> a`, `w = 1 -> b`).
 * Produces bit-identical values to `blendPose(a, b, w)` while reusing nested objects and arrays.
 */
export function blendPoseInto(out, a, b, w) {
  if (!out || typeof out !== 'object') {
    throw new TypeError('blendPoseInto: preallocated out pose buffer is required');
  }
  const t = w <= 0 ? 0 : w >= 1 ? 1 : w;
  const omt = 1 - t;

  const ra = a.root, rb = b.root, ro = out.root;
  ro.x = (ra.x || 0) * omt + (rb.x || 0) * t;
  ro.y = (ra.y || 0) * omt + (rb.y || 0) * t;
  ro.z = (ra.z || 0) * omt + (rb.z || 0) * t;
  ro.yaw = t === 0 ? ra.yaw : t === 1 ? rb.yaw : lerpAngle(ra.yaw, rb.yaw, t);

  const ha = a.hips, hb = b.hips, ho = out.hips;
  ho.dx = (ha.dx || 0) * omt + (hb.dx || 0) * t;
  ho.dy = (ha.dy || 0) * omt + (hb.dy || 0) * t;
  ho.dz = (ha.dz || 0) * omt + (hb.dz || 0) * t;
  ho.pitch = (ha.pitch || 0) * omt + (hb.pitch || 0) * t;
  ho.yaw = t === 0 ? (ha.yaw || 0) : t === 1 ? (hb.yaw || 0) : lerpAngle(ha.yaw || 0, hb.yaw || 0, t);
  ho.roll = (ha.roll || 0) * omt + (hb.roll || 0) * t;

  const sa = a.spine, sb = b.spine, so = out.spine;
  so.pitch = (sa.pitch || 0) * omt + (sb.pitch || 0) * t;
  so.yaw = t === 0 ? (sa.yaw || 0) : t === 1 ? (sb.yaw || 0) : lerpAngle(sa.yaw || 0, sb.yaw || 0, t);
  so.roll = (sa.roll || 0) * omt + (sb.roll || 0) * t;

  const hda = a.head, hdb = b.head, hdo = out.head;
  hdo.pitch = (hda.pitch || 0) * omt + (hdb.pitch || 0) * t;
  hdo.yaw = t === 0 ? (hda.yaw || 0) : t === 1 ? (hdb.yaw || 0) : lerpAngle(hda.yaw || 0, hdb.yaw || 0, t);
  hdo.roll = (hda.roll || 0) * omt + (hdb.roll || 0) * t;

  out.chestLift = (a.chestLift || 0) * omt + (b.chestLift || 0) * t;
  out.shoulderBreath = (a.shoulderBreath || 0) * omt + (b.shoulderBreath || 0) * t;

  if (t === 0) {
    out.spineDistribution = a.spineDistribution || null;
  } else if (t === 1) {
    out.spineDistribution = b.spineDistribution || null;
  } else if (a.spineDistribution || b.spineDistribution) {
    const da = a.spineDistribution || materializeSpineDistribution(a, _blendSpine);
    const db = b.spineDistribution || materializeSpineDistribution(b, _blendSpine);
    let sd = out._sdBuf;
    if (!sd) {
      sd = out._sdBuf = {
        lumbar: { pitch: 0, yaw: 0, roll: 0 },
        thoracic: { pitch: 0, yaw: 0, roll: 0 },
        cervical: { pitch: 0, yaw: 0, roll: 0 },
      };
    }
    const la = da.lumbar, lb = db.lumbar;
    sd.lumbar.pitch = (la.pitch || 0) * omt + (lb.pitch || 0) * t;
    sd.lumbar.yaw = lerpAngle(la.yaw || 0, lb.yaw || 0, t);
    sd.lumbar.roll = (la.roll || 0) * omt + (lb.roll || 0) * t;
    const ta = da.thoracic, tb = db.thoracic;
    sd.thoracic.pitch = (ta.pitch || 0) * omt + (tb.pitch || 0) * t;
    sd.thoracic.yaw = lerpAngle(ta.yaw || 0, tb.yaw || 0, t);
    sd.thoracic.roll = (ta.roll || 0) * omt + (tb.roll || 0) * t;
    const ca = da.cervical, cb = db.cervical;
    sd.cervical.pitch = (ca.pitch || 0) * omt + (cb.pitch || 0) * t;
    sd.cervical.yaw = lerpAngle(ca.yaw || 0, cb.yaw || 0, t);
    sd.cervical.roll = (ca.roll || 0) * omt + (cb.roll || 0) * t;
    out.spineDistribution = sd;
  } else {
    out.spineDistribution = null;
  }

  if (a.garmentLag || b.garmentLag) {
    let gl = out._glBuf;
    if (!gl) gl = out._glBuf = { trailPitch: 0, lateralWhip: 0 };
    gl.trailPitch = (a.garmentLag?.trailPitch || 0) * omt + (b.garmentLag?.trailPitch || 0) * t;
    gl.lateralWhip = (a.garmentLag?.lateralWhip || 0) * omt + (b.garmentLag?.lateralWhip || 0) * t;
    out.garmentLag = gl;
  } else {
    out.garmentLag = null;
  }

  for (let i = 0; i < 2; i++) {
    const fa = a.feet[i];
    const fb = b.feet[i];
    const fo = out.feet[i];
    const fap = fa.pos, fbp = fb.pos, fop = fo.pos;
    fop[0] = fap[0] * omt + fbp[0] * t;
    fop[1] = fap[1] * omt + fbp[1] * t;
    fop[2] = fap[2] * omt + fbp[2] * t;
    fo.yaw = t === 0 ? fa.yaw : t === 1 ? fb.yaw : lerpAngle(fa.yaw, fb.yaw, t);
    fo.pitch = (fa.pitch || 0) * omt + (fb.pitch || 0) * t;
    fo.toeBend = (fa.toeBend || 0) * omt + (fb.toeBend || 0) * t;
    if (t === 0) {
      fo.planted = Boolean(fa.planted);
    } else if (t === 1) {
      fo.planted = Boolean(fb.planted);
    } else if (fa.planted && fb.planted) {
      const dx = fap[0] - fbp[0], dy = fap[1] - fbp[1], dz = fap[2] - fbp[2];
      fo.planted = dx * dx + dy * dy + dz * dz < 1e-18;
    } else {
      fo.planted = false;
    }
    if (fa.anklePos || fb.anklePos || fa.knee || fb.knee || fa.quat || fb.quat || 'knee' in fo || 'quat' in fo || '_ankleOff' in fo) {
      blendFreeFootExtras(fa, fb, ra.yaw || 0, rb.yaw || 0, i, t, fo, ensureFootPool(out));
    } else if ('anklePos' in fo) {
      fo.anklePos = null;
    }

    const p = a.hands[i];
    const q = b.hands[i];
    const hOut = out.hands[i];
    const pp = p.pos, qp = q.pos, hp = hOut.pos;
    hp[0] = pp[0] * omt + qp[0] * t;
    hp[1] = pp[1] * omt + qp[1] * t;
    hp[2] = pp[2] * omt + qp[2] * t;

    const pq = p.quat, qq = q.quat;
    if (t === 0) {
      if (pq) {
        const qb = hOut._qBuf || (hOut._qBuf = [0, 0, 0, 1]);
        qb[0] = pq[0]; qb[1] = pq[1]; qb[2] = pq[2]; qb[3] = pq[3];
        hOut.quat = qb;
      } else {
        hOut.quat = null;
      }
      hOut.hold = p.hold ?? (pq ? 1 : 0);
    } else if (t === 1) {
      if (qq) {
        const qb = hOut._qBuf || (hOut._qBuf = [0, 0, 0, 1]);
        qb[0] = qq[0]; qb[1] = qq[1]; qb[2] = qq[2]; qb[3] = qq[3];
        hOut.quat = qb;
      } else {
        hOut.quat = null;
      }
      hOut.hold = q.hold ?? (qq ? 1 : 0);
    } else if (pq && qq) {
      _blendQa.set(pq[0], pq[1], pq[2], pq[3]);
      _blendQb.set(qq[0], qq[1], qq[2], qq[3]);
      _blendQa.slerp(_blendQb, t);
      const qb = hOut._qBuf || (hOut._qBuf = [0, 0, 0, 1]);
      qb[0] = _blendQa.x; qb[1] = _blendQa.y; qb[2] = _blendQa.z; qb[3] = _blendQa.w;
      hOut.quat = qb;
      hOut.hold = (p.hold ?? 1) * omt + (q.hold ?? 1) * t;
    } else if (pq) {
      const qb = hOut._qBuf || (hOut._qBuf = [0, 0, 0, 1]);
      qb[0] = pq[0]; qb[1] = pq[1]; qb[2] = pq[2]; qb[3] = pq[3];
      hOut.quat = qb;
      hOut.hold = (p.hold ?? 1) * omt;
    } else if (qq) {
      const qb = hOut._qBuf || (hOut._qBuf = [0, 0, 0, 1]);
      qb[0] = qq[0]; qb[1] = qq[1]; qb[2] = qq[2]; qb[3] = qq[3];
      hOut.quat = qb;
      hOut.hold = (q.hold ?? 1) * t;
    } else {
      hOut.quat = null;
      hOut.hold = 0;
    }

    hOut.swivel = (p.swivel || 0) * omt + (q.swivel || 0) * t;
    hOut.elbowCarry = (p.elbowCarry || 0) * omt + (q.elbowCarry || 0) * t;
    hOut.elbowSpread = (p.elbowSpread || 0) * omt + (q.elbowSpread || 0) * t;
    hOut.roll = (p.roll || 0) * omt + (q.roll || 0) * t;
    hOut.floor =
      t === 0
        ? (p.floor ?? null)
        : t === 1
          ? (q.floor ?? null)
          : p.floor == null
            ? q.floor == null
              ? null
              : q.floor
            : q.floor == null
              ? p.floor
              : p.floor * omt + q.floor * t;
    if (t === 0 || p.shape === q.shape) hOut.shape = p.shape;
    else if (t === 1) hOut.shape = q.shape;
    else {
      const sa = resolveHandShape(p.shape), sb = resolveHandShape(q.shape);
      BLEND_W[0] = t;
      if (sa.joints || sb.joints) blendShapeTo(sa, sb, hOut.shape = hOut._shapeBuf || (hOut._shapeBuf = createHandShapeBuffer()));
      else blendMittShapeTo(sa, sb, hOut.shape = hOut._mittBuf || (hOut._mittBuf = createMittBlendBuffer()));
    }
  }
  return out;
}
