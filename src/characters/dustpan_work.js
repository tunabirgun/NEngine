/**
 * NEngine Dustpan Sweeping (`crouch` & `long_handle`)
 *
 * Complete seek-safe, frame-pure choreography for sweeping floor litter into a dustpan and
 * emptying it cleanly into a waste bin:
 *   - `'crouch'` mode: staggered crouch with rear heel lift and balanced forward trunk lean,
 *     short-handle dustpan lip pressed flush on `y = 0` (`<= 1.0 mm`), 3–4 crisp hand-brush
 *     strokes pulling litter over the front lip into the pan interior, a final "last line of
 *     dust" pullback with subtle raised-handle tilt, smooth upright rise carrying the filled pan
 *     level, foot-by-foot turn/step to the waste bin, and clean pouring tilt over the bin rim.
 *   - `'long_handle'` mode: upright lobby sweeping holding a long-handle dustpan grounded
 *     (`<= 1.0 mm` from `y = 0`) in the off-hand and a fitted broom in the sweeping hand, short
 *     controlled broom strokes pulling litter over the lip, final pullback stroke, level lift,
 *     foot-by-foot turn/step to the bin, and clean emptying tilt over the bin rim.
 *
 * Physical litter continuity is solved analytically per particle as a pure function of time `t`:
 * grounded on `y = 0` -> swept over the front lip (never clipping beneath the pan) -> seated in
 * a compact mound inside the pan -> carried rigidly during lift/turn -> slides down the tilted
 * floor -> ballistic fall strictly inside the bin opening -> settled flat on the bin floor with
 * zero pieces remaining on the ground.
 */

import * as T from '../core/three.js';
import { clamp, DEG, hash01, hashSeed, lerp, wrapAngle } from '../core/math.js';
import { minJerk } from '../kinematics/springs.js';
import { RIG, clonePose } from './figures.js';
import { createPoseBuffer, clonePoseInto } from './pose_schema.js';
import {
  armAngles,
  comfortSpin,
  copyPose,
  createBodyFrames,
  createHold,
  placeKey,
  tryPoses,
  wristStrain,
  writeKey,
} from './prop_choreography.js';
import { setStageTransform } from './motions.js';
import { planFootSteps, planTurnInPlace } from './foot_steps.js';
import { restClothes } from './clothing.js';
import { ARM_POSTURE_LIMITS, readArmPosture } from './arm_posture.js';
import { armDepth, bodyOutlineOf } from './body_outline.js';
import { expose, gripAnchor, markDynamic, seat, uid } from '../library/common.js';
import { tagAnchors } from '../library/anchors.js';
import { withChecked } from '../validation/proof.js';

const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const Q = () => new T.Quaternion();
const M4 = () => new T.Matrix4();

/** Supported dustpan sweeping modes. */
export const DUSTPAN_MODES = Object.freeze(['crouch', 'long_handle']);

/** Audit thresholds for `auditDustpanSweep()`. */
export const DUSTPAN_LIMITS = Object.freeze({
  lipMaxGap: 0.001,        // 1.0 mm max lip height above floor while sweeping
  lipMaxUnder: 0.001,      // 1.0 mm max lip penetration below floor
  grip: 0.002,             // 2.0 mm max hand-to-handle residual
  wrist: 1.25,             // max normalized wrist strain
  litterUnderFloor: 0.004, // 4.0 mm max litter penetration under floor
  litterUnderPan: 0.002,   // 2.0 mm max litter dip below pan floor once inside pan
  litterRemainingMax: 0,   // zero litter pieces left on floor at end
});

// Zero-GC scratch objects reused across evaluation loops.
const _v0 = V(), _v1 = V(), _v2 = V(), _v3 = V(), _v4 = V(), _v5 = V();
const _q0 = Q(), _q1 = Q(), _q2 = Q(), _q3 = Q();
const _m0 = M4();
const _posture = {};
const _angles = { flex: 0, dev: 0, twist: 0, elbow: 0 };
const _frames = createBodyFrames();

function s5(u) {
  const x = clamp(u, 0, 1);
  return x * x * x * (10 + x * (6 * x - 15));
}

function windowEase(t, start, dur) {
  if (!(dur > 1e-9)) return t >= start ? 1 : 0;
  return s5((t - start) / dur);
}

function localToStage(root, lx, ly, lz, out) {
  const yaw = root.yaw || 0;
  const cs = Math.cos(yaw);
  const sn = Math.sin(yaw);
  out[0] = root.x + lx * cs + lz * sn;
  out[1] = (root.y || 0) + ly;
  out[2] = root.z - lx * sn + lz * cs;
  return out;
}

function stageToLocal(root, sx, sy, sz, out) {
  const yaw = root.yaw || 0;
  const cs = Math.cos(yaw);
  const sn = Math.sin(yaw);
  const dx = sx - root.x;
  const dz = sz - root.z;
  out[0] = dx * cs - dz * sn;
  out[1] = sy - (root.y || 0);
  out[2] = dx * sn + dz * cs;
  return out;
}

function ensureLegsGrounded(pose, fig, wStep = 1) {
  if (!(wStep > 1e-6)) return;
  const s = fig.dims.scale;
  const maxReach = (RIG.thigh + RIG.shin) * 0.992 * s;
  const root = pose.root;
  const rYaw = root.yaw || 0;
  let maxHipY = Infinity;
  const fLoc = [0, 0, 0];
  for (let i = 0; i < 2; i++) {
    const f = pose.feet[i];
    const side = i ? 1 : -1;
    stageToLocal(root, f.pos[0], f.pos[1], f.pos[2], fLoc);
    const pitch = f.pitch || 0;
    const toeBend = f.toeBend || 0;
    const fYawLocal = (Number.isFinite(f.yaw) ? f.yaw : rYaw) - rYaw;
    const pivot = pitch > 0 ? RIG.ball * s : pitch < 0 ? -RIG.heel * s : 0;
    const forePitch = Math.max(0, pitch - toeBend);
    const along = pivot - pivot * Math.cos(pitch) + fig.dims.ankle * Math.sin(pitch) +
      (forePitch > 1e-6 ? 0.073 * s * (1 - Math.cos(forePitch)) : 0);
    const up = fig.dims.ankle * Math.cos(pitch) + pivot * Math.sin(pitch) +
      (forePitch > 1e-6 ? 0.073 * s * Math.sin(forePitch) : 0);
    const ax = fLoc[0] + Math.sin(fYawLocal) * along;
    const ay = fLoc[1] + up;
    const az = fLoc[2] + Math.cos(fYawLocal) * along;
    const hx = (pose.hips.dx || 0) + side * RIG.hipX * s;
    const hz = pose.hips.dz || 0;
    const horizSq = (ax - hx) * (ax - hx) + (az - hz) * (az - hz);
    const dyMax = Math.sqrt(Math.max(0.01 * s * s, maxReach * maxReach - horizSq));
    const cap = ay + dyMax;
    if (cap < maxHipY) maxHipY = cap;
  }
  const excess = pose.hips.dy - maxHipY;
  if (excess > -0.025 * s) {
    const clamped = clamp((excess + 0.025 * s) / (0.05 * s), 0, 1);
    const softDrop = excess > 0.025 * s
      ? excess
      : 0.025 * s * clamped * clamped * (3 - 2 * clamped) * 0.5 + Math.max(0, excess) * 0.5;
    pose.hips.dy -= Math.max(0, softDrop) * wStep;
  }
}

// ── Watertight Procedural Cleaning Props ─────────────────────────────────────

function buildSolidPrism(K, parent, partName, a, b, mat) {
  const n = a.length;
  const pos = [];
  for (const ring of [a, b]) for (const q of ring) pos.push(q[0], q[1], q[2]);
  const idx = [];
  for (let i = 1; i + 1 < n; i++) idx.push(0, i + 1, i, n, n + i, n + i + 1);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    idx.push(i, j, n + i, j, n + j, n + i);
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  K.ensureOutward(geo);
  const flat = geo.toNonIndexed();
  flat.computeVertexNormals();
  K.applyBoxProjectedUVs(flat, 0.25);
  const m = K.solid(K.mesh(parent, flat, mat));
  m.name = partName;
  return m;
}

/**
 * Watertight short-handle dustpan for crouch sweeping.
 * Origin at the center of the front rubber lip on `y = 0`; pan interior extends along `+Z`,
 * handle extends rearward along `+Z` tilted gently upward for comfortable floor-level grip.
 */
export function createHandDustpan(K, parent, opts = {}) {
  const {
    width = 0.22,
    depth = 0.20,
    height = 0.056,
    handleLength = 0.145,
    handlePitch = 26 * DEG,
  } = opts;
  if (!(width > 0.10 && width < 0.50) || !(depth > 0.08 && depth < 0.45) || !(height > 0.025 && height < 0.18)) {
    throw new RangeError('createHandDustpan: expected width 0.10..0.50 m, depth 0.08..0.45 m, height 0.025..0.18 m');
  }
  if (!(handleLength > 0.06 && handleLength < 0.40)) {
    throw new RangeError('createHandDustpan: expected handleLength 0.06..0.40 m');
  }

  const g = markDynamic(seat(K.anchor(parent, uid('HandDustpan', opts.name)), opts));
  const { name } = g;
  const panMat = opts.panMat ?? K.mat('#4C6673', 0.46, 0.28);
  const lipMat = opts.lipMat ?? K.mat('#2A2E32', 0.88, 0.04);
  const woodMat = opts.woodMat ?? K.mat('#9B764E', 0.78, 0.02);

  const t = 0.003;
  const lipDepth = 0.016;
  const lipFrontY = 0.0008;
  const lipBackY = 0.0020;
  const backTop = 0.0045;
  const hw = 0.5 * width;

  const floor = (z) => {
    if (z <= lipDepth) return lerp(lipFrontY, lipBackY, clamp(z / lipDepth, 0, 1));
    return lerp(lipBackY, backTop, clamp((z - lipDepth) / Math.max(1e-4, depth - lipDepth), 0, 1));
  };

  // Rubber front lip flush at y = 0.
  buildSolidPrism(
    K, g, `${name}.lip`,
    [[-hw, 0, 0], [hw, 0, 0], [hw, 0, lipDepth], [-hw, 0, lipDepth]],
    [[-hw, lipFrontY, 0], [hw, lipFrontY, 0], [hw, lipBackY, lipDepth], [-hw, lipBackY, lipDepth]],
    lipMat,
  );

  // Main pan floor sitting flat on y = 0 behind the rubber lip.
  buildSolidPrism(
    K, g, `${name}.floor`,
    [[-hw, 0, lipDepth], [hw, 0, lipDepth], [hw, 0, depth], [-hw, 0, depth]],
    [[-hw, lipBackY, lipDepth], [hw, lipBackY, lipDepth], [hw, backTop, depth], [-hw, backTop, depth]],
    panMat,
  );

  // Tapered closed side walls on top of the floor.
  const zRise = Math.min(0.042, 0.24 * depth);
  const noseH = Math.min(0.024, 0.48 * height);
  const sideProfile = (x) => [
    [x, floor(lipDepth), lipDepth],
    [x, noseH, zRise],
    [x, height, depth],
    [x, floor(depth), depth],
  ];
  buildSolidPrism(K, g, `${name}.side.left`, sideProfile(-hw), sideProfile(-hw + t), panMat);
  buildSolidPrism(K, g, `${name}.side.right`, sideProfile(hw - t), sideProfile(hw), panMat);

  // Back wall closing the rear of the pan.
  buildSolidPrism(
    K, g, `${name}.back`,
    [[-hw, 0, depth], [hw, 0, depth], [hw, height, depth], [-hw, height, depth]],
    [[-hw, 0, depth + t], [hw, 0, depth + t], [hw, height, depth + t], [-hw, height, depth + t]],
    panMat,
  );

  // Angled rear wooden handle with steel ferrule.
  const radius = 0.0115;
  const hY0 = height - 0.011;
  const hZ0 = depth + t - 0.002;
  const ay = Math.sin(handlePitch);
  const az = Math.cos(handlePitch);
  const rotX = Math.PI * 0.5 - handlePitch;

  const ferrule = K.cyl(g, panMat, 0, hY0 + 0.013 * ay, hZ0 + 0.013 * az, 0.0138, 0.028, 16);
  ferrule.rotation.x = rotX;
  ferrule.name = `${name}.ferrule`;

  const stick = K.cyl(
    g, woodMat,
    0, hY0 + (0.018 + 0.5 * handleLength) * ay,
    hZ0 + (0.018 + 0.5 * handleLength) * az,
    radius, handleLength, 16,
  );
  stick.rotation.x = rotX;
  stick.name = `${name}.handle`;

  // Grip anchor named 'top' to unify interface with `library.createDustpan()`.
  const gDist = 0.018 + 0.54 * handleLength;
  const gx = 0;
  const gy = hY0 + gDist * ay;
  const gz = hZ0 + gDist * az;
  const grip = {
    name: 'top',
    node: gripAnchor(K, g, `${name}.top`, gx, gy, gz, 'power_16'),
    y: [0, ay, az],
    z: [0, az, -ay],
    radius,
    length: 0.095,
    hands: 1,
    role: 'operate',
    handPose: 'power_16',
  };
  tagAnchors(g, { grips: [grip] });

  return expose(g, {}, {}, {
    kind: 'dustpan',
    variant: 'hand',
    width,
    depth,
    height,
    handleLength,
    handlePitch,
    stick: handleLength,
    floor,
    gripLocal: Object.freeze([gx, gy, gz]),
  });
}

/**
 * Watertight short wooden-backed hand brush (dustpan whisk brush) with flexing closed-prism
 * bristle bundles. Origin at bottom center of bristle tips (`y = 0`); wide bristle head runs
 * along `X`, sweeps along `+Z`, and wooden handle extends rearward along `-Z` tilted gently upward.
 */
export function createHandBrush(K, parent, opts = {}) {
  const {
    width = 0.150,
    bristles = 0.056,
    handleLength = 0.165,
    handlePitch = 18 * DEG,
  } = opts;
  if (!(width > 0.07 && width < 0.35) || !(bristles > 0.025 && bristles < 0.14)) {
    throw new RangeError('createHandBrush: expected width 0.07..0.35 m and bristles 0.025..0.14 m');
  }
  if (!(handleLength > 0.05 && handleLength < 0.30)) {
    throw new RangeError('createHandBrush: expected handleLength 0.05..0.30 m');
  }

  const g = markDynamic(seat(K.anchor(parent, uid('HandBrush', opts.name)), opts));
  const { name } = g;
  const woodMat = opts.woodMat ?? K.mat('#9E7548', 0.78, 0.02);
  const bristleMat = opts.bristleMat ?? K.mat('#C6A264', 0.94, 0);

  // Closed 5-sided bristle bundles (watertight, deform via `api.settle`).
  const rows = 3;
  const cols = 10;
  const SIDES = 5;
  const RINGS = 4;
  const pos = [];
  const share = [];
  const foot = [];
  const index = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const key = hashSeed(name, 100 * r + c);
      const u = (c + 0.5 + 0.22 * (hash01(key, 1) - 0.5)) / cols - 0.5;
      const v = (r + 0.5) / rows - 0.5;
      const cut = 0.002 * hash01(key, 2);
      const first = pos.length / 3;
      for (let k = 0; k < RINGS; k++) {
        const w = k / (RINGS - 1);
        const y = lerp(cut, bristles, w);
        const x = u * lerp(width * 0.96, width * 0.88, w);
        const z = v * lerp(0.032, 0.024, w);
        const thick = lerp(0.0052, 0.0042, w);
        for (let s = 0; s < SIDES; s++) {
          const a = (2 * Math.PI * (s + 0.5 * k)) / SIDES;
          pos.push(x + thick * Math.cos(a), y, z + thick * Math.sin(a));
          share.push(w);
          foot.push(cut);
        }
      }
      for (let k = 0; k + 1 < RINGS; k++) {
        for (let s = 0; s < SIDES; s++) {
          const a = first + k * SIDES + s;
          const b = first + k * SIDES + ((s + 1) % SIDES);
          index.push(a, a + SIDES, b, b, a + SIDES, b + SIDES);
        }
      }
      const last = first + (RINGS - 1) * SIDES;
      for (let s = 1; s + 1 < SIDES; s++) {
        index.push(first, first + s, first + s + 1);
        index.push(last, last + s + 1, last + s);
      }
    }
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geo.setIndex(index);
  K.ensureOutward(geo);
  geo.computeVertexNormals();
  const head = K.mesh(g, geo, bristleMat);
  head.name = `${name}.bristles`;

  // Wooden brush stock on top of bristles.
  const stockH = 0.022;
  const stockD = 0.036;
  K.boxOn(g, woodMat, 0, bristles - 0.002, 0, width, stockH, stockD).name = `${name}.stock`;

  // Angled wooden handle extending rearward along -Z from the back center of the stock.
  const radius = 0.0115;
  const ay = Math.sin(handlePitch);
  const az = -Math.cos(handlePitch);
  const hY0 = bristles + stockH * 0.52;
  const hZ0 = -0.5 * stockD + 0.004;
  const rotX = -(Math.PI * 0.5 - handlePitch);
  const handle = K.cyl(
    g, woodMat,
    0,
    hY0 + 0.5 * handleLength * ay,
    hZ0 + 0.5 * handleLength * az,
    radius, handleLength, 16,
  );
  handle.rotation.x = rotX;
  handle.name = `${name}.handle`;

  const rest = Float32Array.from(pos);
  function settle([nx, ny, nz, d] = [0, 1, 0, 0], bend = 0) {
    const b = clamp(bend, -0.55 * bristles, 0.55 * bristles);
    const p = geo.attributes.position;
    const invNy = Math.abs(ny) > 1e-4 ? 1 / ny : 1;
    for (let i = 0; i < p.count; i++) {
      const w = share[i];
      const low = (1 - w) * (1 - w);
      const x = rest[3 * i];
      const z = rest[3 * i + 2] + b * low;
      const gY = -(d + nx * x + nz * (rest[3 * i + 2] + b)) * invNy;
      p.setY(i, lerp(Math.min(Math.max(foot[i], gY), 0.78 * bristles), bristles, w));
      p.setZ(i, z);
    }
    p.needsUpdate = true;
  }

  const gDist = 0.54 * handleLength;
  const gy = hY0 + gDist * ay;
  const gz = hZ0 + gDist * az;
  const grip = {
    name: 'grip',
    node: gripAnchor(K, g, `${name}.grip`, 0, gy, gz, 'power_16'),
    y: [0, ay, az],
    z: [0, -az, ay],
    radius,
    length: 0.095,
    hands: 1,
    role: 'operate',
    handPose: 'power_16',
  };
  tagAnchors(g, { grips: [grip] });

  return expose(g, { settle }, {}, {
    kind: 'hand_brush',
    width,
    bristles,
    handleLength,
    shaftRadius: radius,
    gripLocal: Object.freeze([0, gy, gz]),
    tips: { sides: SIDES, rings: RINGS, bundles: rows * cols },
  });
}

/**
 * Watertight open-top tapered waste bin with a real hollow interior so poured litter falls cleanly
 * inside and rests on the inner bottom floor.
 */
export function createWasteBin(K, parent, opts = {}) {
  const {
    height = 0.40,
    radiusTop = 0.165,
    radiusBottom = 0.130,
    wall = 0.009,
    floorThick = 0.015,
    segs = 28,
  } = opts;
  if (!(height > 0.18 && height < 1.1) || !(radiusTop > 0.08 && radiusTop < 0.45)) {
    throw new RangeError('createWasteBin: expected height 0.18..1.1 m and radiusTop 0.08..0.45 m');
  }
  if (!(radiusBottom > 0.05 && radiusBottom <= radiusTop) || !(wall > 0.002 && wall < 0.04)) {
    throw new RangeError('createWasteBin: invalid bottom radius or wall thickness');
  }

  const g = markDynamic(seat(K.anchor(parent, uid('WasteBin', opts.name)), opts));
  const { name } = g;
  const bodyMat = opts.bodyMat ?? K.mat('#545C62', 0.56, 0.32);
  const rimMat = opts.rimMat ?? K.mat('#3A4046', 0.45, 0.42);

  const rimH = 0.008;
  const rOutRim = radiusTop + 0.005;
  const rInTop = radiusTop - wall;
  const rInBot = radiusBottom - wall;

  // Closed revolution profile (strictly non-self-intersecting, single 2-manifold).
  // Pole at bottom center -> outer base -> outer wall -> rolled top rim -> inner wall -> inner base -> inner pole.
  const rings = [
    [radiusBottom, 0],
    [radiusTop, height - rimH],
    [rOutRim, height],
    [rOutRim, height + rimH],
    [rInTop, height + rimH],
    [rInTop, height - rimH],
    [rInBot, floorThick],
  ];
  const nR = rings.length;
  const pos = [];
  const idx = [];

  // Bottom outer center pole (0) and inner floor center pole (1).
  pos.push(0, 0, 0);
  pos.push(0, floorThick, 0);

  for (let r = 0; r < nR; r++) {
    const [rad, y] = rings[r];
    for (let s = 0; s < segs; s++) {
      const a = (2 * Math.PI * s) / segs;
      pos.push(rad * Math.cos(a), y, rad * Math.sin(a));
    }
  }

  const ringStart = (r) => 2 + r * segs;

  // Bottom outer cap (normal pointing -Y).
  for (let s = 0; s < segs; s++) {
    const sNext = (s + 1) % segs;
    idx.push(0, ringStart(0) + s, ringStart(0) + sNext);
  }
  // Quads connecting consecutive profile rings.
  for (let r = 0; r < nR - 1; r++) {
    const a0 = ringStart(r);
    const b0 = ringStart(r + 1);
    for (let s = 0; s < segs; s++) {
      const sNext = (s + 1) % segs;
      idx.push(a0 + s, b0 + s, a0 + sNext);
      idx.push(a0 + sNext, b0 + s, b0 + sNext);
    }
  }
  // Inner floor cap (normal pointing +Y).
  const lastRing = ringStart(nR - 1);
  for (let s = 0; s < segs; s++) {
    const sNext = (s + 1) % segs;
    idx.push(1, lastRing + sNext, lastRing + s);
  }

  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  K.ensureOutward(geo);
  geo.computeVertexNormals();
  K.applyBoxProjectedUVs(geo, 0.3);
  const mesh = K.solid(K.mesh(g, geo, bodyMat));
  mesh.name = `${name}.body`;

  // Subtle decorative base ring collar (separate closed solid, strictly outside outer wall).
  const baseBand = K.cylOn(g, rimMat, 0, 0, 0, radiusBottom + 0.002, 0.022, segs);
  baseBand.name = `${name}.baseRing`;

  return expose(g, {}, {}, {
    kind: 'waste_bin',
    height,
    rimY: height + rimH,
    radius: rOutRim,
    innerRadius: rInTop,
    innerBotRadius: rInBot,
    floorY: floorThick,
  });
}

// ── Bin Descriptor Helper ────────────────────────────────────────────────────

function resolveBinSpec(bin, root) {
  if (!bin) {
    // Default bin to the figure's left-front (~68 deg left, 0.62 m away).
    const p = localToStage(root, 0.56, 0, 0.24, [0, 0, 0]);
    return Object.freeze({ x: p[0], y: p[1], z: p[2], rimY: 0.408, radius: 0.17, innerRadius: 0.156, innerBotRadius: 0.121, floorY: 0.015 });
  }
  if (bin.isObject3D) {
    bin.updateWorldMatrix(true, false);
    const wp = bin.getWorldPosition(V());
    const info = bin.userData?.info;
    if (info && Number.isFinite(info.rimY)) {
      return Object.freeze({
        x: wp.x,
        y: wp.y,
        z: wp.z,
        rimY: wp.y + info.rimY,
        radius: info.radius ?? 0.17,
        innerRadius: info.innerRadius ?? 0.14,
        innerBotRadius: info.innerBotRadius ?? info.innerRadius ?? 0.11,
        floorY: wp.y + (info.floorY ?? 0.015),
      });
    }
    const box = new T.Box3().setFromObject(bin);
    const r = 0.5 * Math.min(box.max.x - box.min.x, box.max.z - box.min.z);
    return Object.freeze({
      x: 0.5 * (box.min.x + box.max.x),
      y: box.min.y,
      z: 0.5 * (box.min.z + box.max.z),
      rimY: box.max.y,
      radius: r,
      innerRadius: r * 0.88,
      innerBotRadius: r * 0.72,
      floorY: box.min.y + 0.018,
    });
  }
  if (typeof bin === 'object' && Number.isFinite(bin.x) && Number.isFinite(bin.z)) {
    const r = bin.radius ?? 0.165;
    return Object.freeze({
      x: bin.x,
      y: bin.y ?? 0,
      z: bin.z,
      rimY: (bin.y ?? 0) + (bin.rimY ?? 0.408),
      radius: r,
      innerRadius: bin.innerRadius ?? r * 0.90,
      innerBotRadius: bin.innerBotRadius ?? r * 0.74,
      floorY: (bin.y ?? 0) + (bin.floorY ?? 0.015),
    });
  }
  throw new TypeError('planDustpanSweep: bin must be a WasteBin Object3D or { x, z, rimY, radius } descriptor');
}

// ── Swivel & Hold Optimization ───────────────────────────────────────────────

function makeCanonicalBase(base) {
  const canon = clonePose(base);
  const rYaw = base.root.yaw || 0;
  canon.root = { x: 0, y: 0, z: 0, yaw: 0 };
  for (let i = 0; i < 2; i++) {
    stageToLocal(base.root, base.feet[i].pos[0], base.feet[i].pos[1], base.feet[i].pos[2], canon.feet[i].pos);
    canon.feet[i].yaw = (base.feet[i].yaw || 0) - rYaw;
    if (base.feet[i].anklePos) {
      stageToLocal(base.root, base.feet[i].anklePos[0], base.feet[i].anklePos[1], base.feet[i].anklePos[2], canon.feet[i].anklePos);
    }
    stageToLocal(base.root, base.hands[i].pos[0], base.hands[i].pos[1], base.hands[i].pos[2], canon.hands[i].pos);
    if (base.hands[i].quat) {
      _q0.setFromAxisAngle(_v5.set(0, 1, 0), -rYaw).multiply(_q1.fromArray(base.hands[i].quat)).normalize();
      canon.hands[i].quat = _q0.toArray();
    }
  }
  return canon;
}

function solveSwivelForKeys(figure, outline, poseBuf, hand, keyList, { preferSwivel = 0, maxAbd = 46 } = {}) {
  const s = figure.dims.scale;
  let bestSw = preferSwivel;
  let bestCost = Infinity;

  // Evaluate per-key outline once (trunk/legs do not depend on arm swivel!), cutting planning time ~10x.
  const evalSw = (sw) => {
    let worst = 0;
    for (let k = 0; k < keyList.length; k++) {
      const { body, key } = keyList[k];
      copyPose(poseBuf, body);
      writeKey(poseBuf.hands[hand], key, _frames);
      poseBuf.hands[hand].swivel = sw;
      poseBuf.hands[hand].shape = key.shape;
      figure.applyPose(poseBuf);
      figure.root.updateMatrixWorld(true);
      if (outline) outline.update(null, { unpressed: true });
      readArmPosture(figure, hand, _posture);
      const w = wristStrain(armAngles(figure, hand, _angles));
      const dBody = outline ? armDepth(figure, hand, { outline, includeHand: false, from06: false, signed: true, skipUpdate: true }) : -0.02;
      const resid = figure.state.hands[hand].residual;
      const overBody = Math.max(0, dBody + 0.005 * s);
      const overAbd = Math.max(0, _posture.abduction - maxAbd);
      const overBeh = Math.max(0, _posture.behind - 0.20);
      const overInside = Math.max(0, _posture.inside + 0.004);
      const insideOut = _posture.drawnIn > 0.36 && _posture.goesOut > 0.18 ? 1 : 0;
      const overLevel = _posture.level > 0.35 && _posture.raised < 0.06 ? 1 : 0;
      const overWrist = Math.max(0, w - 1.05);
      const cost =
        overBody * 2400 +
        overInside * 2200 +
        insideOut * 2800 +
        overLevel * 500 +
        overAbd * 35 +
        overBeh * 450 +
        overWrist * 900 +
        Math.max(0, resid - 0.001) * 1200 +
        Math.abs(sw - preferSwivel) * 0.15;
      if (cost > worst) worst = cost;
    }
    if (worst < bestCost) {
      bestCost = worst;
      bestSw = sw;
    }
  };

  for (let sw = -1.40; sw <= 1.20; sw += 0.15) evalSw(sw);
  const c = bestSw;
  for (let sw = c - 0.15; sw <= c + 0.15; sw += 0.03) evalSw(sw);
  return bestSw;
}

// ── Main Planner: `planDustpanSweep` ─────────────────────────────────────────

/**
 * Plans a complete dustpan sweeping + bin emptying sequence.
 *
 * @param {object} figure - NEngine figure from `createFigure()`.
 * @param {object} base - Standing pose of the figure.
 * @param {object} opts
 * @param {'crouch'|'long_handle'} [opts.mode='crouch']
 * @param {THREE.Object3D} opts.dustpan - `createHandDustpan()` (crouch) or `createDustpan()` (long_handle).
 * @param {THREE.Object3D} opts.broom - `createHandBrush()` (crouch) or `createBroom()` (long_handle).
 * @param {THREE.Object3D|object} [opts.bin] - `createWasteBin()` or `{ x, z, rimY, radius }`.
 * @param {THREE.Object3D} [opts.litter] - `createLitter()` floor particles.
 * @param {number} [opts.strokes=4] - Number of sweep strokes (3 main + 1 last-line stroke by default).
 * @param {number} [opts.pace=1] - Speed multiplier (> 0).
 * @param {string|number} [opts.seed] - Deterministic seed.
 */
export function planDustpanSweep(figure, base, opts = {}) {
  if (!figure?.root || !Array.isArray(figure.arms) || !Array.isArray(figure.legs)) {
    throw new TypeError('planDustpanSweep: expected a figure from createFigure()');
  }
  if (!base?.root || !Array.isArray(base.feet) || !Array.isArray(base.hands)) {
    throw new TypeError('planDustpanSweep: expected a valid standing base pose');
  }

  const mode = opts.mode ?? 'crouch';
  if (!DUSTPAN_MODES.includes(mode)) {
    throw new RangeError(`planDustpanSweep: expected mode 'crouch' or 'long_handle' (got "${mode}")`);
  }
  const dustpan = opts.dustpan;
  const broom = opts.broom;
  if (!dustpan?.userData?.info || dustpan.userData.info.kind !== 'dustpan') {
    throw new RangeError('planDustpanSweep: expected a dustpan from createHandDustpan() or createDustpan()');
  }
  const broomKind = broom?.userData?.info?.kind;
  if (mode === 'crouch' && broomKind !== 'hand_brush') {
    throw new RangeError('planDustpanSweep: crouch mode expects a hand brush from createHandBrush()');
  }
  if (mode === 'long_handle' && broomKind !== 'broom') {
    throw new RangeError('planDustpanSweep: long_handle mode expects an upright broom from createBroom()');
  }

  const strokeCount = opts.strokes ?? 4;
  if (!Number.isInteger(strokeCount) || strokeCount < 2 || strokeCount > 6) {
    throw new RangeError('planDustpanSweep: strokes must be an integer between 2 and 6');
  }
  const pace = opts.pace ?? 1;
  if (!Number.isFinite(pace) || pace <= 0) {
    throw new RangeError('planDustpanSweep: pace must be a positive finite number');
  }
  const seed = hashSeed(opts.seed ?? figure.name ?? 1);
  const litter = opts.litter ?? null;
  if (litter && litter.userData?.info?.kind !== 'litter') {
    throw new TypeError('planDustpanSweep: expected litter from createLitter()');
  }

  const panInfo = dustpan.userData.info;
  const broomInfo = broom.userData.info;
  const s = figure.dims.scale;
  const build = figure.build ?? 1;
  const root0 = { x: base.root.x || 0, y: base.root.y || 0, z: base.root.z || 0, yaw: base.root.yaw || 0 };
  const floorY = root0.y;
  const binSpec = resolveBinSpec(opts.bin, root0);

  // Left hand (1) holds the dustpan; right hand (0) holds the brush / broom.
  const panHand = 1;
  const broomHand = 0;

  // ── 1. Timing Schedule ────────────────────────────────────────────────────
  const invP = 1 / pace;
  const isCrouch = mode === 'crouch';

  // Phase 1: approach & ground dustpan lip (crouch descends with staggered feet).
  const stepDur = isCrouch ? 0.58 * invP : 0;
  const descendDur = isCrouch ? 1.32 * invP : 1.05 * invP;
  const tDescStart = isCrouch ? stepDur * 0.78 : 0;
  const tSweepStart = tDescStart + descendDur + 0.14 * invP;

  // Phase 2: sweeping strokes (3 main + 1 final "last line of dust" stroke).
  const strokes = [];
  let cursor = tSweepStart;
  for (let k = 0; k < strokeCount; k++) {
    const isLast = k === strokeCount - 1;
    const pullbackDur = isLast ? 0.42 * invP : 0;
    if (isLast) cursor += pullbackDur;
    const pullDur = (isLast ? 0.62 : (isCrouch ? 0.65 : 0.60)) * invP;
    const backDur = (isLast ? 0.52 : (isCrouch ? 0.54 : 0.50)) * invP;
    const r = (q) => hash01(hashSeed(seed, k + 17), q);
    const startXOffset = isLast
      ? -0.06 * s
      : lerp(-0.20, -0.14, k / Math.max(1, strokeCount - 2)) * s + (r(1) - 0.5) * 0.018 * s;
    const zOffset = (r(2) - 0.5) * 0.025 * s;
    strokes.push(Object.freeze({
      index: k,
      isLast,
      pullbackStart: isLast ? cursor - pullbackDur : cursor,
      pullbackDur,
      t: cursor,
      pull: pullDur,
      back: backDur,
      until: cursor + pullDur + backDur,
      startXOffset,
      zOffset,
    }));
    cursor += pullDur + backDur + (isLast ? 0.14 : 0.06) * invP;
  }
  const tSweepEnd = cursor;

  // Phase 3: rise (crouch) or lift filled dustpan level.
  const riseDur = isCrouch ? 1.55 * invP : 1.05 * invP;
  const stepBackDur = isCrouch ? 0.58 * invP : 0;
  const tRiseEnd = tSweepEnd + riseDur;
  const tStepBackStart = isCrouch ? tRiseEnd - stepBackDur * 0.18 : tRiseEnd;
  const tStandReady = isCrouch ? tStepBackStart + stepBackDur + 0.12 * invP : tRiseEnd + 0.10 * invP;

  // Phase 4: turn (and optionally step closer) to face the waste bin cleanly via `planFootSteps` / `planTurnInPlace`.
  // In long_handle mode, aim slightly right of the bin (~40 deg) so the bin sits at left-front (`+X`),
  // keeping the left upper arm strictly clear of the chest/overcoat while tipping the tall lobby dustpan!
  const binDx = binSpec.x - root0.x;
  const binDz = binSpec.z - root0.z;
  const binDist = Math.hypot(binDx, binDz);
  const binYawWorld = Math.atan2(binDx, binDz);
  const targetFaceYaw = isCrouch ? wrapAngle(binYawWorld - 0.16) : wrapAngle(binYawWorld - 0.72);
  const targetRelTurn = wrapAngle(targetFaceYaw - root0.yaw);
  const idealStandDist = clamp((isCrouch ? 0.54 : 0.62) * s + binSpec.radius * 0.25, 0.48 * s, 0.82 * s);
  const standBase = clonePose(base);

  let turnPlan;
  const needStepDist = binDist - idealStandDist;
  if (Math.abs(needStepDist) <= 0.14 * s) {
    // Pure foot-by-foot turn in place!
    turnPlan = planTurnInPlace(figure, standBase, targetRelTurn, { pace: pace * 0.92, most: 55 * DEG });
  } else {
    // First turn toward bin, then take 1–2 calm forward steps to the ideal pouring stand-off!
    const turnOnly = planTurnInPlace(figure, standBase, targetRelTurn, { pace: pace * 0.92, most: 55 * DEG });
    const afterTurn = turnOnly.pose(turnOnly.duration);
    const stepLen = clamp(needStepDist, -0.35 * s, 0.90 * s);
    const dirX = Math.sin(binYawWorld);
    const dirZ = Math.cos(binYawWorld);
    const nPairs = Math.max(1, Math.ceil(Math.abs(stepLen) / (0.34 * s)));
    const steps = [];
    let stT = turnOnly.duration + 0.16 * invP;
    const fYaw = [afterTurn.feet[0].yaw, afterTurn.feet[1].yaw];
    for (let p = 0; p < nPairs; p++) {
      const frac = (p + 1) / nPairs;
      const move = stepLen * frac;
      for (const foot of [1, 0]) {
        const take = 0.54 * invP;
        const nx = afterTurn.feet[foot].pos[0] + dirX * move;
        const nz = afterTurn.feet[foot].pos[2] + dirZ * move;
        steps.push({ foot, at: stT, take, x: nx, z: nz, yaw: fYaw[foot], lift: 0.022 });
        stT += take + 0.14 * invP;
      }
    }
    const walkSteps = planFootSteps(figure, afterTurn, steps, { lead: 0.28 * invP, settle: 0.34 * invP });
    const totalDur = walkSteps.duration;
    turnPlan = Object.freeze({
      duration: totalDur,
      pose(lt, out) {
        if (lt <= turnOnly.duration) return turnOnly.pose(lt, out);
        return walkSteps.pose(lt - turnOnly.duration, out);
      },
    });
  }

  const tTurnStart = tStandReady;
  const tTurnEnd = tTurnStart + turnPlan.duration;
  const endStandPose = clonePose(turnPlan.pose(turnPlan.duration));
  const rootEnd = {
    x: endStandPose.root.x,
    y: endStandPose.root.y || 0,
    z: endStandPose.root.z,
    yaw: endStandPose.root.yaw || 0,
  };

  // Phase 5: raise filled pan over bin rim -> pour tilt -> hold/shake -> level -> lower to relaxed carry.
  const reachBinDur = 0.95 * invP;
  const tipDownDur = 0.92 * invP;
  const pourHoldDur = 0.72 * invP;
  const tipBackDur = 0.85 * invP;
  const retractDur = 0.95 * invP;
  const settleDur = 0.45 * invP;

  const tReachEnd = tTurnEnd + reachBinDur;
  const tTipPeakStart = tReachEnd + tipDownDur;
  const tTipPeakEnd = tTipPeakStart + pourHoldDur;
  const tLevelEnd = tTipPeakEnd + tipBackDur;
  const tRetractEnd = tLevelEnd + retractDur;
  const duration = tRetractEnd + settleDur;

  const timings = Object.freeze({
    stepDur,
    descendDur,
    tDescStart,
    tSweepStart,
    tSweepEnd,
    riseDur,
    stepBackDur,
    tRiseEnd,
    tStepBackStart,
    tStandReady,
    tTurnStart,
    tTurnEnd,
    tReachEnd,
    tTipPeakStart,
    tTipPeakEnd,
    tLevelEnd,
    tRetractEnd,
    duration,
  });

  // ── 2. Stance & Work-Zone Geometry (Figure-Local Frame) ───────────────────
  // Front foot = left (1), rear foot = right (0) in crouch mode (matching low_work.js):
  // stepping the right foot back opens the entire right sweeping corridor clear of shins & coat!
  const frontFoot = 1;
  const rearFoot = 0;
  const canonBase = makeCanonicalBase(base);
  const rearFootLocal = [
    -Math.max(Math.abs(canonBase.feet[rearFoot].pos[0]), 0.132 * s),
    0,
    canonBase.feet[rearFoot].pos[2] - 0.255 * s,
  ];
  const rearYawLocal = -0.11;
  // Balanced crouch: hips low (`0.405 s`) & gently back (`-0.045 s`) so knees & overcoat hem stay
  // behind the workspace while shoulders easily reach the floor with 0.00 mm grip residual!
  const crouchHipY = lerp(canonBase.hips.dy, 0.405 * s, 1.0);
  const crouchHipDx = 0.010 * s;
  const crouchHipDz = -0.045 * s;
  const crouchHipPitch = 0.34;
  const crouchSpinePitch = 0.40;
  const rearHeelPitch = 0.52; // ~8.2 cm rear heel lift, toes flat (toeBend === pitch)

  // Grip offset in pan local space (works identically for `createHandDustpan` and `createDustpan`).
  const panGripLocal = V(
    0,
    isCrouch ? panInfo.gripLocal[1] : (panInfo.height + panInfo.stick - 0.06),
    isCrouch ? panInfo.gripLocal[2] : (panInfo.depth - 0.012),
  );

  // Dustpan floor-work placement in figure-local space (gently widens with `build` for broad coats):
  const buildExtra = Math.max(0, build - 1.0);
  const panWorkYawLocal = Math.PI * 0.5 + (isCrouch ? 0.32 : 0.06);
  const panWorkX0 = (isCrouch ? (0.048 + 0.28 * buildExtra) : 0.095) * s;
  const panWorkZ0 = (isCrouch ? (0.455 + 0.06 * buildExtra) : 0.495) * s;
  const lastLinePullback = (isCrouch ? 0.032 : 0.056) * s;
  const lastLineTiltRad = (isCrouch ? 6.0 : 4.2) * DEG;

  // Carry placement computed directly from a close, coat-clear waist-front grip target!
  // `panCarryYawLocal = PI/2 + 0.46` puts the pan body well forward of shinL while staying close to work & pour yaw!
  const panCarryYawLocal = isCrouch ? (Math.PI * 0.5 + 0.46) : (Math.PI * 0.5 - 0.10);
  const panCarryTilt = (isCrouch ? 8.0 : 2.0) * DEG;
  const carryPanQ = Q()
    .setFromAxisAngle(V(0, 1, 0), panCarryYawLocal)
    .multiply(Q().setFromAxisAngle(V(1, 0, 0), panCarryTilt));
  const carryGripOff = panGripLocal.clone().applyQuaternion(carryPanQ);
  const panCarryGripX = (isCrouch ? 0.295 : 0.285) * build * s;
  const panCarryGripY = (isCrouch ? 0.80 : 0.92) * s;
  const panCarryGripZ = (isCrouch ? 0.325 : 0.355) * s;
  const panCarryX = panCarryGripX - carryGripOff.x;
  const panCarryY = Math.max(0.12 * s, panCarryGripY - carryGripOff.y);
  const panCarryZ = panCarryGripZ - carryGripOff.z;
  // Re-sync exact carry grip position after clamping `panCarryY` so tTurnEnd has ZERO discontinuity!
  const panCarryGripYExact = panCarryY + carryGripOff.y;

  // Broom / brush carry rest in figure-local space (strictly clear of coat/hips/thighs).
  const brushCarryYawLocal = isCrouch ? (panWorkYawLocal - 0.14) : 0.20;
  const brushCarryX = -(isCrouch ? 0.220 : 0.285) * build * s;
  const brushCarryZ = (isCrouch ? 0.340 : 0.445) * s;
  const brushCarryY = isCrouch ? 0.72 * s : 0.07 * s;

  // Target pan placement over waste bin rim in `rootEnd` local space.
  // In crouch mode, combining nose-down pitch (`-29 deg`) with gentle inward roll (`+20 deg`)
  // yields a steep ~35 deg pouring slope while keeping wrist strain well below 1.0!
  const binInEndLocal = stageToLocal(rootEnd, binSpec.x, binSpec.rimY, binSpec.z, [0, 0, 0]);
  const panPourYawLocal = isCrouch ? (80 * DEG) : (Math.PI * 0.5 - 0.16);
  const pourTiltRad = (isCrouch ? 25 : 40) * DEG;
  const pourRollRad = isCrouch ? (24 * DEG) : 0;
  // Scale crouch pour height with stature so tall figures never over-reach downward toward a low bin!
  const pourLipY = isCrouch
    ? Math.max(binSpec.rimY - rootEnd.y + 0.10, 0.375 * figure.dims.height)
    : (binSpec.rimY - rootEnd.y + 0.065);
  const panPourX = isCrouch
    ? clamp(binInEndLocal[0] + 0.04 * s, 0.08 * s, 0.28 * s)
    : clamp(binInEndLocal[0] + 0.08 * s, 0.30 * s, 0.56 * s);
  const panPourZ = isCrouch
    ? clamp(binInEndLocal[2] - 0.03 * s, 0.36 * s, 0.46 * s)
    : clamp(binInEndLocal[2] - 0.03 * s, 0.36 * s, 0.52 * s);
  // Precompute exact pour-peak grip position in `rootEnd` local space (clear of chest AND comfortably in reach!).
  const pourPeakPanQ = Q()
    .setFromAxisAngle(V(0, 1, 0), panPourYawLocal)
    .multiply(Q().setFromAxisAngle(V(1, 0, 0), -pourTiltRad))
    .multiply(Q().setFromAxisAngle(V(0, 0, 1), pourRollRad));
  const pourPeakGripOff = panGripLocal.clone().applyQuaternion(pourPeakPanQ);
  const panPourGripX = isCrouch
    ? clamp(panPourX + pourPeakGripOff.x, 0.265 * build * s, 0.340 * build * s)
    : Math.max(0.290 * build * s, panPourX + pourPeakGripOff.x);
  const panPourGripY = pourLipY + pourPeakGripOff.y;
  const panPourGripZ = isCrouch
    ? clamp(panPourZ + pourPeakGripOff.z, 0.31 * s, 0.39 * s)
    : Math.max(0.32 * s, panPourZ + pourPeakGripOff.z);
  // Intermediate arrival grip over bin.
  const prePourTiltRad = isCrouch ? 0 : 16 * DEG;
  const prePourPanQ = Q()
    .setFromAxisAngle(V(0, 1, 0), panPourYawLocal)
    .multiply(Q().setFromAxisAngle(V(1, 0, 0), -prePourTiltRad));
  const prePourGripOff = panGripLocal.clone().applyQuaternion(prePourPanQ);
  const panPreGripX = isCrouch
    ? clamp(panPourX + prePourGripOff.x, 0.265 * build * s, 0.340 * build * s)
    : lerp(panCarryGripX, panPourGripX, 0.55);
  const panPreGripY = isCrouch ? (pourLipY + prePourGripOff.y) : lerp(panCarryGripYExact, panPourGripY, 0.72);
  const panPreGripZ = isCrouch
    ? clamp(panPourZ + prePourGripOff.z, 0.31 * s, 0.39 * s)
    : lerp(panCarryGripZ, panPourGripZ, 0.65);

  // ── 3. Pose & Prop Trajectory Functions (Zero-GC Analytical) ──────────────

  /** Evaluates the base lower-body + root + trunk pose at time `t` into `out` (before arms/hands). */
  function evalBodyPose(t, out) {
    if (t < tTurnStart) {
      clonePoseInto(out, base);
      const rYaw = root0.yaw;
      if (isCrouch) {
        // Stagger step + crouch descent/hold/rise (reusing low_work.js biomechanics).
        const stepIn = windowEase(t, 0, stepDur);
        const stepOut = windowEase(t, tStepBackStart, stepBackDur);
        const wStep = clamp(stepIn * (1 - stepOut), 0, 1);

        const liftIn = stepIn > 1e-4 && stepIn < 1 - 1e-4 ? Math.sin(Math.PI * stepIn) : 0;
        const liftOut = stepOut > 1e-4 && stepOut < 1 - 1e-4 ? Math.sin(Math.PI * stepOut) : 0;
        const stepLift = Math.max(liftIn, liftOut) * 0.040 * s;

        const rf = out.feet[rearFoot];
        const bRear = canonBase.feet[rearFoot].pos;
        localToStage(
          out.root,
          lerp(bRear[0], rearFootLocal[0], wStep),
          stepLift,
          lerp(bRear[2], rearFootLocal[2], wStep),
          rf.pos,
        );
        rf.yaw = lerp(base.feet[rearFoot].yaw || rYaw, rYaw + rearYawLocal, wStep);
        rf.planted = stepLift < 1e-4;

        const wDown = windowEase(t, tDescStart, descendDur);
        const wUp = windowEase(t, tSweepEnd, riseDur);
        const wCrouch = clamp(wDown * (1 - wUp), 0, 1);
        // Trunk leads slightly into the crouch descent and unfolds slightly later on rise (authentic CoM balance!).
        const wTrunkDown = windowEase(t, Math.max(0, tDescStart - 0.14 * invP), descendDur * 0.90);
        const wTrunkUp = windowEase(t, tSweepEnd + riseDur * 0.10, riseDur * 0.90);
        const wTrunk = clamp(wTrunkDown * (1 - wTrunkUp), 0, 1);

        const heelW = s5(clamp((wCrouch - 0.12) / 0.88, 0, 1));
        rf.pitch = rearHeelPitch * heelW;
        rf.toeBend = rf.pitch;

        const stepHipDz = rearFootLocal[2] * 0.42 * wStep;
        const stepHipDrop = 0.020 * s * wStep * (1 - wCrouch);
        out.hips.dx = lerp(base.hips.dx || 0, crouchHipDx, wCrouch);
        out.hips.dy = lerp(base.hips.dy - stepHipDrop, crouchHipY, wCrouch);
        out.hips.dz = lerp(stepHipDz, crouchHipDz, wCrouch);
        ensureLegsGrounded(out, figure, wStep);

        out.hips.pitch = lerp(base.hips.pitch || 0, crouchHipPitch, wTrunk);
        const spPitch = lerp(base.spine.pitch || 0, crouchSpinePitch, wTrunk);
        const spDelta = spPitch - (base.spine.pitch || 0);
        out.spine.pitch = spPitch;
        if (out.spineDistribution) {
          out.spineDistribution.lumbar.pitch += spDelta * 0.42;
          out.spineDistribution.thoracic.pitch += spDelta * 0.58;
        }
        out.head.pitch = lerp(base.head.pitch || 0, 0.34, wTrunk);
        out.head.yaw = lerp(base.head.yaw || 0, 0.05, wTrunk);
      } else {
        // Upright long-handle stance: gentle forward lean & gaze down at lobby pan during sweep.
        const wEngage = windowEase(t, 0, descendDur) * (1 - windowEase(t, tSweepEnd, riseDur));
        const spDelta = 0.14 * wEngage;
        out.spine.pitch += spDelta;
        out.hips.dy -= 0.010 * s * wEngage;
        if (out.spineDistribution) {
          out.spineDistribution.lumbar.pitch += spDelta * 0.35;
          out.spineDistribution.thoracic.pitch += spDelta * 0.65;
        }
        out.head.pitch += 0.32 * wEngage;
        out.head.yaw += 0.08 * wEngage;
      }

      // Subtle stroke-synchronized trunk yaw & gaze follow during sweeping.
      const sw = evalSweepPhase(t);
      if (sw.active > 1e-4) {
        const yawDelta = 0.10 * sw.bodyFollow * sw.active;
        out.spine.yaw += yawDelta;
        if (out.spineDistribution) {
          out.spineDistribution.lumbar.yaw += 0.25 * yawDelta;
          out.spineDistribution.thoracic.yaw += 0.75 * yawDelta;
        }
        out.head.yaw += 0.14 * sw.bodyFollow * sw.active;
      }
      return out;
    }

    if (t <= tTurnEnd) {
      turnPlan.pose(t - tTurnStart, out);
      // Slight glance down at bin as turn completes.
      const wLook = windowEase(t, tTurnStart + turnPlan.duration * 0.4, turnPlan.duration * 0.6);
      out.head.pitch += 0.22 * wLook;
      return out;
    }

    // At the waste bin: natural forward lean & soft knee bend while pouring cleanly into the bin.
    clonePoseInto(out, endStandPose);
    const wPourEngage = windowEase(t, tTurnEnd, reachBinDur) * (1 - windowEase(t, tLevelEnd, retractDur));
    const leanPitch = (isCrouch ? 0.24 : 0.12) * wPourEngage;
    if (isCrouch) {
      out.hips.dy -= 0.045 * s * wPourEngage;
      out.hips.pitch += 0.10 * wPourEngage;
    }
    out.spine.pitch += leanPitch;
    if (out.spineDistribution) {
      out.spineDistribution.lumbar.pitch += 0.35 * leanPitch;
      out.spineDistribution.thoracic.pitch += 0.65 * leanPitch;
    }
    out.head.pitch += 0.22 + 0.22 * wPourEngage;
    return out;
  }

  const _swState = {
    active: 0,
    sweeping: false,
    strokeIndex: -1,
    isLast: false,
    pullU: 0,
    backU: 0,
    pullbackW: 0,
    brushX: 0,
    brushY: 0,
    brushZ: 0,
    brushSpeed: 0,
    bodyFollow: 0,
  };

  /** Evaluates the sweeping stroke kinematics in figure-local space (zero-GC). */
  function evalSweepPhase(t, out = _swState) {
    const first = strokes[0];
    const last = strokes[strokes.length - 1];
    const wIn = windowEase(t, tDescStart + descendDur * 0.55, descendDur * 0.45 + 0.14 * invP);
    const wOut = windowEase(t, tSweepEnd, riseDur * 0.45);
    out.active = clamp(wIn * (1 - wOut), 0, 1);

    // Pullback weight for the final "last line of dust" stroke (stays active until sweep finishes!).
    out.pullbackW = windowEase(t, last.pullbackStart, last.pullbackDur) * (1 - windowEase(t, tSweepEnd, riseDur * 0.55));

    // Active stroke lookup.
    let activeIdx = -1;
    for (let k = 0; k < strokes.length; k++) {
      if (t >= strokes[k].t) activeIdx = k;
    }
    const st = activeIdx >= 0 ? strokes[activeIdx] : first;
    const next = activeIdx >= 0 && activeIdx + 1 < strokes.length ? strokes[activeIdx + 1] : st;

    const dt = t - st.t;
    const isSweeping = activeIdx >= 0 && dt > 0 && dt < st.pull;
    const uPull = activeIdx < 0 ? 0 : clamp(dt / st.pull, 0, 1);
    const uBack = activeIdx < 0 ? 0 : clamp((dt - st.pull) / st.back, 0, 1);

    // Current dustpan front lip center in figure-local space (shifts left by pullback on last stroke).
    const pbX = lastLinePullback * Math.sin(panWorkYawLocal) * out.pullbackW;
    const pbZ = lastLinePullback * Math.cos(panWorkYawLocal) * out.pullbackW;
    const lipX = panWorkX0 + pbX;
    const lipZ = panWorkZ0 + pbZ;

    // Brush sweeps from right (`-X`) cleanly onto the dustpan front lip without crossing midline into coat!
    const xBeginBase = (isCrouch ? (-0.20 - 0.36 * buildExtra) : -0.22) * s;
    const xBegin = xBeginBase + st.startXOffset * 0.20 + pbX * 0.5;
    const xEnd = isCrouch
      ? Math.min(lipX - 0.016 * s, (0.055 - 0.42 * buildExtra) * s)
      : (lipX + 0.055 * s);
    const nextBegin = xBeginBase + next.startXOffset * 0.20 + pbX * 0.5;

    const mPull = minJerk(uPull);
    const mBack = minJerk(uBack);
    const bx = lerp(lerp(xBegin, xEnd, mPull), nextBegin, mBack);
    const bz = lipZ + lerp(st.zOffset, next.zOffset, mBack) + 0.012 * s * Math.sin(Math.PI * mPull);
    const liftArc = (isCrouch ? 0.042 : 0.055) * s * Math.sin(Math.PI * mBack);
    const preLift = (isCrouch ? 0.030 : 0.040) * s * (1 - windowEase(t, first.t - 0.28 * invP, 0.28 * invP));
    const postLift = (isCrouch ? 0.030 : 0.040) * s * windowEase(t, last.until, 0.25 * invP);

    out.sweeping = isSweeping;
    out.strokeIndex = activeIdx;
    out.isLast = activeIdx === strokes.length - 1;
    out.pullU = uPull;
    out.backU = uBack;
    out.brushX = bx;
    out.brushY = Math.max(liftArc, preLift, postLift);
    out.brushZ = bz;
    out.brushSpeed = isSweeping ? ((xEnd - xBegin) / st.pull) * 30 * uPull * uPull * (1 - uPull) * (1 - uPull) : 0;
    const refMid = 0.5 * (xBeginBase + panWorkX0);
    const refSpan = Math.max(0.18 * s, panWorkX0 - xBeginBase);
    out.bodyFollow = clamp((bx - refMid) / refSpan, -1, 1);
    return out;
  }

  /** Evaluates world `(position, quaternion, tiltRad, lipGapM)` of the dustpan at time `t` (zero-GC). */
  function evalPanTransform(t, bodyPose, outPos, outQuat) {
    const r = bodyPose.root;
    const rYaw = r.yaw || 0;
    const sw = evalSweepPhase(t);

    let lx, ly, lz, lYaw, lTiltX, lRollZ = 0;
    if (t < tTurnStart) {
      // Synchronized with hip descent/rise + outward/forward knee-clearance bow so pan clears shinL & coat!
      const wGround = windowEase(t, tDescStart, descendDur) * (1 - windowEase(t, tSweepEnd, riseDur));
      const kneeArc = isCrouch ? Math.sin(Math.PI * wGround) ** 2 : 0;
      const stepIn = isCrouch ? windowEase(t, 0, stepDur) : 0;
      const stepOut = isCrouch ? windowEase(t, tStepBackStart, stepBackDur) : 0;
      const wStepOnly = clamp(stepIn * (1 - stepOut), 0, 1) * (1 - wGround);
      const hipShiftZ = isCrouch ? (bodyPose.hips.dz || 0) * wStepOnly * (1 - kneeArc) : 0;
      const pbX = lastLinePullback * Math.sin(panWorkYawLocal) * sw.pullbackW;
      const pbZ = lastLinePullback * Math.cos(panWorkYawLocal) * sw.pullbackW;
      const workX = panWorkX0 + pbX;
      const workZ = panWorkZ0 + pbZ;

      // Smooth outward `+X/+Z` arc clears both front shinL and broad overcoat hem while staying strictly in reach!
      lx = lerp(panCarryX, workX, wGround) + (0.044 * build + 0.24 * buildExtra) * s * kneeArc;
      lz = lerp(panCarryZ, workZ, wGround) + hipShiftZ + (0.052 + 0.12 * buildExtra) * s * kneeArc;
      ly = lerp(panCarryY, 0, wGround);
      lYaw = lerp(panCarryYawLocal, panWorkYawLocal, wGround);
      lTiltX = lerp(panCarryTilt, -lastLineTiltRad * sw.pullbackW, wGround);
    } else if (t <= tTurnEnd) {
      // Carried level in figure-local frame during foot-by-foot turn to bin!
      const chestYaw = bodyPose.spine?.yaw || 0;
      const cs = Math.cos(chestYaw);
      const sn = Math.sin(chestYaw);
      lx = panCarryX * cs + panCarryZ * sn;
      lz = -panCarryX * sn + panCarryZ * cs;
      ly = panCarryY;
      lYaw = panCarryYawLocal + chestYaw;
      lTiltX = panCarryTilt;
    } else {
      // At the bin: grip-driven smooth swing keeps hand clear of chest & in reach for BOTH modes!
      const wReach = windowEase(t, tTurnEnd, reachBinDur) * (1 - windowEase(t, tLevelEnd, retractDur));
      const wTip = windowEase(t, tReachEnd, tipDownDur) * (1 - windowEase(t, tTipPeakEnd, tipBackDur));
      const wShakeEnv = windowEase(t, tTipPeakStart + 0.08 * invP, 0.16 * invP) *
        (1 - windowEase(t, tTipPeakEnd - 0.18 * invP, 0.16 * invP));
      const shakeTilt = 2.0 * DEG * wShakeEnv * Math.sin(2 * Math.PI * 3.0 * (t - tTipPeakStart));

      const dYaw = wrapAngle(panPourYawLocal - panCarryYawLocal);
      lYaw = panCarryYawLocal + dYaw * wReach;
      const baseTilt = lerp(panCarryTilt, -prePourTiltRad, wReach);
      lTiltX = lerp(baseTilt, -pourTiltRad, wTip) - shakeTilt;
      lRollZ = pourRollRad * wTip;

      const gx = lerp(lerp(panCarryGripX, panPreGripX, wReach), panPourGripX, wTip);
      const gy = lerp(lerp(panCarryGripYExact, panPreGripY, wReach), panPourGripY, wTip);
      const gz = lerp(lerp(panCarryGripZ, panPreGripZ, wReach), panPourGripZ, wTip);
      _q0.setFromAxisAngle(_v4.set(0, 1, 0), lYaw);
      _q1.setFromAxisAngle(_v4.set(1, 0, 0), lTiltX);
      _q0.multiply(_q1);
      if (lRollZ !== 0) {
        _q1.setFromAxisAngle(_v4.set(0, 0, 1), lRollZ);
        _q0.multiply(_q1);
      }
      _v5.copy(panGripLocal).applyQuaternion(_q0);
      lx = gx - _v5.x;
      ly = gy - _v5.y;
      lz = gz - _v5.z;
    }

    const posArr = localToStage(r, lx, ly, lz, [0, 0, 0]);
    outPos.set(posArr[0], posArr[1], posArr[2]);
    _q0.setFromAxisAngle(_v4.set(0, 1, 0), rYaw + lYaw);
    _q1.setFromAxisAngle(_v4.set(1, 0, 0), lTiltX);
    outQuat.copy(_q0).multiply(_q1);
    if (lRollZ !== 0) {
      _q1.setFromAxisAngle(_v4.set(0, 0, 1), lRollZ);
      outQuat.multiply(_q1);
    }
    outQuat.normalize();

    return { tiltRad: -lTiltX, lipGapM: Math.abs(posArr[1] - floorY) };
  }

  /** Evaluates world `(position, quaternion, bend)` of the hand brush / upright broom at time `t`. */
  function evalBroomTransform(t, bodyPose, outPos, outQuat) {
    const r = bodyPose.root;
    const rYaw = r.yaw || 0;
    const sw = evalSweepPhase(t);
    let bend = 0;

    if (isCrouch) {
      let lx, ly, lz, lYaw, lRoll;
      if (t < tTurnStart) {
        const wWork = windowEase(t, tDescStart, descendDur) * (1 - windowEase(t, tSweepEnd, riseDur));
        const kneeArc = Math.sin(Math.PI * wWork) ** 2;
        const stepIn = windowEase(t, 0, stepDur);
        const stepOut = windowEase(t, tStepBackStart, stepBackDur);
        const wStepOnly = clamp(stepIn * (1 - stepOut), 0, 1) * (1 - wWork);
        const hipShiftZ = (bodyPose.hips.dz || 0) * wStepOnly * (1 - kneeArc);
        lx = lerp(brushCarryX, sw.brushX, wWork) - 0.018 * s * kneeArc;
        lz = lerp(brushCarryZ, sw.brushZ, wWork) + hipShiftZ + 0.018 * s * kneeArc;
        ly = lerp(brushCarryY, sw.brushY, wWork);
        // Brush +Z faces directly into the pan mouth (`panWorkYawLocal`); rear handle (-Z) points right (-X)!
        const workYaw = panWorkYawLocal;
        const carryYaw = brushCarryYawLocal;
        lYaw = lerp(carryYaw, workYaw, wWork);
        lRoll = lerp(-0.18, sw.sweeping ? -0.06 * Math.sin(Math.PI * sw.pullU) : 0, wWork);
        bend = sw.sweeping ? -Math.min(0.024, 0.030 * sw.brushSpeed) : 0;
      } else {
        // Carried comfortably clear at right side; relaxes downward smoothly during forward pour lean!
        const chestYaw = (t <= tTurnEnd ? (bodyPose.spine?.yaw || 0) : 0);
        const wPourDrop = t > tTurnEnd
          ? windowEase(t, tTurnEnd, reachBinDur) * (1 - windowEase(t, tLevelEnd, retractDur))
          : 0;
        const cs = Math.cos(chestYaw);
        const sn = Math.sin(chestYaw);
        lx = brushCarryX * cs + brushCarryZ * sn;
        lz = -brushCarryX * sn + brushCarryZ * cs + 0.02 * s * wPourDrop;
        ly = brushCarryY - 0.08 * s * wPourDrop;
        lYaw = brushCarryYawLocal + chestYaw;
        lRoll = -0.18;
      }
      const pArr = localToStage(r, lx, ly, lz, [0, 0, 0]);
      outPos.set(pArr[0], pArr[1], pArr[2]);
      _q0.setFromAxisAngle(_v4.set(0, 1, 0), rYaw + lYaw);
      _q1.setFromAxisAngle(_v4.set(1, 0, 0), lRoll);
      outQuat.copy(_q0).multiply(_q1).normalize();
      return bend;
    }

    // Long-handle upright broom (held by right hand at 'lower' grip, kept well clear of trunk & right arm!).
    const gripDist = broomInfo.grips.lower;
    let tipX, tipY, tipZ, topX, topZ;
    if (t < tTurnStart) {
      const wWork = windowEase(t, 0, descendDur) * (1 - windowEase(t, tSweepEnd, riseDur));
      tipX = lerp(brushCarryX, sw.brushX, wWork);
      tipZ = lerp(brushCarryZ, sw.brushZ, wWork);
      tipY = lerp(brushCarryY, sw.brushY, wWork);
      // Right hand stays well forward (`z ~ 0.34 s`) & clear of the overcoat/chest while steering strokes!
      topX = lerp(brushCarryX - 0.02 * s, sw.brushX * 0.35 - 0.24 * build * s, wWork);
      topZ = lerp(brushCarryZ - 0.06 * s, Math.max(0.34 * s, sw.brushZ - 0.14 * s), wWork);
      bend = sw.sweeping ? -Math.min(0.065, 0.045 * sw.brushSpeed) : 0;
    } else {
      const chestYaw = t <= tTurnEnd ? (bodyPose.spine?.yaw || 0) : 0;
      const cs = Math.cos(chestYaw);
      const sn = Math.sin(chestYaw);
      const bx0 = brushCarryX;
      const bz0 = brushCarryZ;
      tipX = bx0 * cs + bz0 * sn;
      tipZ = -bx0 * sn + bz0 * cs;
      tipY = brushCarryY;
      topX = (bx0 - 0.02 * s) * cs + (bz0 - 0.06 * s) * sn;
      topZ = -(bx0 - 0.02 * s) * sn + (bz0 - 0.06 * s) * cs;
    }

    const pTip = localToStage(r, tipX, tipY, tipZ, [0, 0, 0]);
    const pTop = localToStage(r, topX, 0, topZ, [0, 0, 0]);
    const d2 = (pTop[0] - pTip[0]) ** 2 + (pTop[2] - pTip[2]) ** 2;
    pTop[1] = pTip[1] + Math.sqrt(Math.max(0.08, gripDist * gripDist - d2));

    _v0.set(pTip[0], pTip[1], pTip[2]);
    _v1.set(pTop[0], pTop[1], pTop[2]);
    _v2.subVectors(_v1, _v0).normalize(); // handle +Y axis
    const faceYaw = rYaw + panWorkYawLocal;
    _v3.set(Math.sin(faceYaw), 0, Math.cos(faceYaw));
    _v3.addScaledVector(_v2, -_v3.dot(_v2)).normalize(); // local Z
    _v4.crossVectors(_v2, _v3).normalize(); // local X
    outQuat.setFromRotationMatrix(_m0.makeBasis(_v4, _v2, _v3));
    // Smooth C^2 bristle press envelope (eliminates any 1-frame step jump at stroke start/end!).
    const pressEnv = sw.strokeIndex >= 0
      ? s5(clamp(sw.pullU / 0.18, 0, 1)) * (1 - s5(clamp((sw.pullU - 0.82) / 0.18, 0, 1))) * (1 - s5(clamp(sw.backU / 0.12, 0, 1)))
      : 0;
    const press = 0.011 * pressEnv * (1 - minJerk(clamp(tipY / 0.04)));
    outPos.copy(_v0).y -= press;
    return bend;
  }

  // ── 4. Fit Hand Holds, Comfort Spins & Per-Phase Body-Clear Swivels ──────
  // Search both handle orientations (`flip: false` and `flip: true`) + tilts so thumb points
  // naturally along the shaft, then solve per-phase body-clear swivels (`carry`, `work`, `pour`)
  // and blend smoothly between phases so arms stay 100% clear of trunk, coat, thighs, and shins!
  const holds = [null, null];
  const phaseSwivels = [
    { carry: 0, work: 0, pour: 0, tip: 0 },
    { carry: 0, work: 0, pour: 0, tip: 0 },
  ];
  const spins = Array.from({ length: 12 }, (_, i) => (i * Math.PI) / 6 - Math.PI);
  const checkBody = Boolean(figure.garments);
  const outline = checkBody ? bodyOutlineOf(figure) : null;

  // Compact 6-probe set: [0]=carry, [1]=sweepStart, [2]=sweepMid, [3]=sweepLastEnd, [4]=pourArrival, [5]=pourPeak.
  const probeTimes = [
    0.05,
    strokes[0].t,
    strokes[0].t + 0.5 * strokes[0].pull,
    strokes[strokes.length - 1].until,
    tReachEnd,
    tTipPeakStart + 0.25 * pourHoldDur,
  ];

  const savedPose = figure.pose ? clonePose(figure.pose) : null;
  const probeBuf = createPoseBuffer();
  const panP = V(), panQ = Q(), brP = V(), brQ = Q();

  restClothes(figure, () => {
    const bodies = probeTimes.map((t) => evalBodyPose(t, createPoseBuffer()));
    const panTransforms = probeTimes.map((t, i) => {
      const p = V(), q = Q();
      evalPanTransform(t, bodies[i], p, q);
      return { p, q };
    });
    const broomTransforms = probeTimes.map((t, i) => {
      const p = V(), q = Q();
      evalBroomTransform(t, bodies[i], p, q);
      return { p, q };
    });

    const solvedPenalty = (fig, hand) => {
      const w = wristStrain(armAngles(fig, hand, _angles));
      let pen = w > 1.05 ? 65 * (w - 1.05) ** 2 : 0;
      const res = fig.state.hands[hand].residual;
      if (res > 0.001) pen += 1200 * (res - 0.001);
      if (outline) {
        const d = armDepth(fig, hand, { outline, includeHand: false, from06: false, skipUpdate: true });
        if (d > 0.001 * s) pen += 2600 * (d - 0.001 * s);
      }
      readArmPosture(fig, hand, _posture);
      if (_posture.abduction > 46) pen += 3.0 * (_posture.abduction - 46) ** 2;
      if (_posture.behind > 0.20) pen += 200 * (_posture.behind - 0.20);
      if (_posture.drawnIn > 0.42 && _posture.goesOut > 0.22) pen += 80;
      return pen;
    };

    const pickBestHold = (hand, prop, gripName, tilts, transforms) => {
      let best = null;
      for (const flip of [false, true]) {
        for (const tilt of tilts) {
          const candHold = createHold(figure, hand, prop, gripName, { tilt, flip });
          const found = comfortSpin(
            figure,
            bodies[1],
            hand,
            (spin) => {
              candHold.setSpin(spin);
              return transforms.map((tr) => placeKey(candHold, tr.p, tr.q));
            },
            { spins, body: outline, bodies, solved: solvedPenalty },
          );
          candHold.setSpin(found.spin);
          let maxW = 0, maxR = 0, maxD = 0;
          for (let k = 0; k < transforms.length; k++) {
            copyPose(probeBuf, bodies[k]);
            writeKey(probeBuf.hands[hand], placeKey(candHold, transforms[k].p, transforms[k].q), _frames);
            probeBuf.hands[hand].swivel = found.swivel;
            probeBuf.hands[hand].shape = candHold.shape;
            figure.applyPose(probeBuf);
            figure.root.updateMatrixWorld(true);
            maxW = Math.max(maxW, wristStrain(armAngles(figure, hand, _angles)));
            maxR = Math.max(maxR, figure.state.hands[hand].residual);
            if (outline) {
              outline.update(null, { unpressed: true });
              maxD = Math.max(maxD, armDepth(figure, hand, { outline, includeHand: false, from06: false, skipUpdate: true }));
            }
          }
          const score = maxW * 12 + maxR * 5000 + Math.max(0, maxD) * 2600;
          if (!best || score < best.score) {
            best = { hold: candHold, swivel: found.swivel, score };
          }
        }
      }
      const keys = transforms.map((tr, i) => ({
        body: bodies[i],
        key: { ...placeKey(best.hold, tr.p, tr.q), shape: best.hold.shape },
      }));
      const swCarry = solveSwivelForKeys(figure, outline, probeBuf, hand, [keys[0]], { preferSwivel: best.swivel, maxAbd: 44 });
      const swWork = solveSwivelForKeys(figure, outline, probeBuf, hand, [keys[1], keys[2], keys[3]], { preferSwivel: swCarry, maxAbd: 44 });
      const swPour = solveSwivelForKeys(figure, outline, probeBuf, hand, [keys[4]], { preferSwivel: swCarry, maxAbd: 44 });
      const swTip = solveSwivelForKeys(figure, outline, probeBuf, hand, [keys[5]], { preferSwivel: swPour, maxAbd: 44 });
      return { hold: best.hold, swivels: { carry: swCarry, work: swWork, pour: swPour, tip: swTip } };
    };

    const panChoice = pickBestHold(panHand, dustpan, 'top', isCrouch ? [-18, 0, 14, 24] : [-30, -22, -14], panTransforms);
    holds[panHand] = panChoice.hold;
    phaseSwivels[panHand] = panChoice.swivels;

    const broomChoice = pickBestHold(
      broomHand,
      broom,
      isCrouch ? 'grip' : 'lower',
      isCrouch ? [-18, -6, 8] : [-22, -12],
      broomTransforms,
    );
    holds[broomHand] = broomChoice.hold;
    phaseSwivels[broomHand] = broomChoice.swivels;

    if (savedPose) {
      figure.applyPose(savedPose);
      figure.root.updateMatrixWorld(true);
    }
  });

  function swivelAt(hand, t) {
    const sw = phaseSwivels[hand];
    const wWork = windowEase(t, tDescStart, descendDur) * (1 - windowEase(t, tSweepEnd, riseDur));
    const wPour = windowEase(t, tTurnEnd, reachBinDur) * (1 - windowEase(t, tLevelEnd, retractDur));
    const wTip = windowEase(t, tReachEnd, tipDownDur) * (1 - windowEase(t, tTipPeakEnd, tipBackDur));
    return sw.carry + (sw.work - sw.carry) * wWork + (sw.pour - sw.carry) * wPour + (sw.tip - sw.pour) * wTip;
  }

  // ── 5. Physical Litter Continuity Table (100% Capture, Zero Clip, Zero Left) ──
  let litterTable = null;
  if (litter) {
    const starts = litter.userData.info.start;
    const count = starts.length;
    const leafR = 0.5 * (litter.userData.info.size ?? 0.042);
    const hw = 0.5 * panInfo.width;
    const wallMargin = 0.012 + 0.52 * leafR;
    const maxSlotX = Math.max(0.025, hw - wallMargin);
    const minSlotZ = 0.042;
    const maxSlotZ = Math.max(minSlotZ + 0.03, panInfo.depth - wallMargin);

    // Measure work-time pan frame for ordering particles right-to-left & assigning strokes.
    const workBody0 = evalBodyPose(strokes[0].t, createPoseBuffer());
    const workPanP0 = V(), workPanQ0 = Q();
    evalPanTransform(strokes[0].t, workBody0, workPanP0, workPanQ0);
    const invPanQ0 = workPanQ0.clone().invert();

    // Pre-sort particles by distance in front of the pan lip so earlier strokes sweep the far/right
    // pile and the final "last line of dust" stroke sweeps the last strip right beside the lip!
    const ranked = starts.map((st, idx) => {
      _v0.set(st[0] - workPanP0.x, 0, st[1] - workPanP0.z).applyQuaternion(invPanQ0);
      return { idx, distAhead: -_v0.z, lateral: _v0.x };
    });
    ranked.sort((a, b) => b.distAhead - a.distAhead);

    const strokeOf = new Int32Array(count);
    const lastLineCount = Math.max(1, Math.round(count * 0.20));
    const mainCount = count - lastLineCount;
    const mainStrokes = strokeCount - 1;
    for (let rIdx = 0; rIdx < count; rIdx++) {
      const pIdx = ranked[rIdx].idx;
      if (rIdx >= mainCount) {
        strokeOf[pIdx] = strokeCount - 1;
      } else {
        strokeOf[pIdx] = Math.min(mainStrokes - 1, Math.floor((rIdx / Math.max(1, mainCount)) * mainStrokes));
      }
    }

    // Evaluate pan transform at pouring peak so ballistic exit velocities aim cleanly into bin interior!
    const pourBody = evalBodyPose(tTipPeakStart + 0.25 * pourHoldDur, createPoseBuffer());
    const pourPanP = V(), pourPanQ = Q();
    evalPanTransform(tTipPeakStart + 0.25 * pourHoldDur, pourBody, pourPanP, pourPanQ);

    const binSafeR = Math.max(0.025, binSpec.innerBotRadius - leafR * 0.95);
    const golden = 2.399963229728653;

    litterTable = starts.map((st, i) => {
      const r = (q) => hash01(hashSeed(seed, i * 31 + 7), q);
      const k = strokeOf[i];
      const stroke = strokes[k];

      // Capture timing inside stroke k: starts smoothly as brush reaches piece, finishes cleanly before stroke pull ends!
      const tHit = stroke.t + stroke.pull * lerp(0.10, 0.44, r(1));
      const tCaptured = stroke.t + stroke.pull * lerp(0.78, 0.98, r(2));

      // Non-overlapping mound slot strictly inside the dustpan interior.
      const frac = (i + 0.5) / count;
      const slotZ = lerp(minSlotZ, maxSlotZ, clamp(0.15 + 0.78 * r(3), 0, 1));
      const slotX = (r(4) * 2 - 1) * maxSlotX;
      const layer = Math.floor(frac * 3) * 0.0014 + r(5) * 0.0012;
      const slotY = panInfo.floor(slotZ) + 0.0030 + layer;
      const slotYaw = 2 * Math.PI * r(6);
      const slotPitch = (r(7) - 0.5) * 0.14;
      const slotRoll = (r(8) - 0.5) * 0.14;
      const slotQuat = Q().setFromEuler(new T.Euler(slotPitch, slotYaw, slotRoll, 'YXZ')).toArray();

      // Pour release timing: begins once pan tilt crosses ~26 deg (staggered smoothly over 0.48 s; front leaves exit first).
      const zNorm = clamp((slotZ - minSlotZ) / Math.max(1e-4, maxSlotZ - minSlotZ), 0, 1);
      const tSlideStart = tReachEnd + tipDownDur * 0.46 + (zNorm * 0.26 + r(9) * 0.22) * invP;
      const slideDur = lerp(0.14, 0.22, zNorm) * invP;
      const tLipExit = tSlideStart + slideDur;

      // Evaluate exact world pan transform at `tLipExit` so exit clears cleanly past the front lip!
      const exitBody = evalBodyPose(tLipExit, createPoseBuffer());
      const exitPanP = V(), exitPanQ = Q();
      evalPanTransform(tLipExit, exitBody, exitPanP, exitPanQ);
      const exitLocal = V(slotX * 0.65, panInfo.floor(0.002) + 0.003, -0.014);
      const exitWorld = exitLocal.clone().applyQuaternion(exitPanQ).add(exitPanP);

      // Final landing spot strictly inside the waste bin bottom!
      const rad = binSafeR * Math.sqrt(clamp(0.05 + 0.90 * ((i + 0.5) / count), 0, 1));
      const ang = i * golden + r(10) * 0.35;
      const binLandX = binSpec.x + rad * Math.cos(ang);
      const binLandZ = binSpec.z + rad * Math.sin(ang);
      const binLandY = binSpec.floorY + 0.0012 + Math.floor(frac * 4) * 0.0015 + r(11) * 0.0012;
      const binLandYaw = 2 * Math.PI * r(12);
      const binLandQuat = Q().setFromAxisAngle(V(0, 1, 0), binLandYaw).toArray();

      // Ballistic fall duration under g = 9.81 m/s^2 (ensuring clean downward fall into bin opening).
      const dropH = Math.max(0.05, exitWorld.y - binLandY);
      const vInitDown = 0.28 + 0.14 * r(13);
      const gAcc = 9.81;
      const fallDur = (-vInitDown + Math.sqrt(vInitDown * vInitDown + 2 * gAcc * dropH)) / gAcc;
      const tLand = tLipExit + fallDur;

      // Ensure landing finishes well before the plan ends!
      return Object.freeze({
        startX: st[0],
        startZ: st[1],
        startTurn: st[2],
        strokeIndex: k,
        tHit,
        tCaptured,
        slotPos: Object.freeze([slotX, slotY, slotZ]),
        slotQuat: Object.freeze(slotQuat),
        tSlideStart,
        slideDur,
        tLipExit,
        exitWorld: Object.freeze([exitWorld.x, exitWorld.y, exitWorld.z]),
        exitPanQuat: Object.freeze(exitPanQ.toArray()),
        vInitDown,
        fallDur,
        tLand,
        binLandPos: Object.freeze([binLandX, binLandY, binLandZ]),
        binLandQuat: Object.freeze(binLandQuat),
        tumbleAxis: Object.freeze([r(14) - 0.5, 0.3, r(15) - 0.5]),
        tumbleSpin: lerp(2.2, 5.2, r(16)),
      });
    });
  }

  // Zero-GC litter evaluator for particle `i` at time `t`.
  const _lp = V(), _lq = Q(), _lq2 = Q(), _invPanQ = Q(), _locP = V(), _tAxis = V();
  function evalLitterPiece(i, t, curPanPos, curPanQuat, outPos, outQuat) {
    const item = litterTable[i];

    // 1. Stationary on the floor before capture stroke reaches it.
    if (t <= item.tHit) {
      outPos.set(item.startX, floorY, item.startZ);
      outQuat.setFromAxisAngle(_v5.set(0, 1, 0), item.startTurn);
      return 'floor';
    }

    // 2. Sweeping over the floor & UP over the dustpan front lip into its pan slot!
    if (t < item.tCaptured) {
      const u = clamp((t - item.tHit) / Math.max(1e-6, item.tCaptured - item.tHit), 0, 1);
      const m = minJerk(u);
      // Target world slot inside current dustpan frame.
      _lp.set(item.slotPos[0], item.slotPos[1], item.slotPos[2]).applyQuaternion(curPanQuat).add(curPanPos);
      const wx = lerp(item.startX, _lp.x, m);
      const wz = lerp(item.startZ, _lp.z, m);

      // Transform candidate world XZ into pan local frame to enforce strict lip-climbing height!
      _invPanQ.copy(curPanQuat).invert();
      _locP.set(wx - curPanPos.x, 0, wz - curPanPos.z).applyQuaternion(_invPanQ);
      const zPan = _locP.z;

      let wy;
      if (zPan <= -0.015) {
        // Still on the floor in front of the dustpan lip.
        wy = floorY + 0.003 * Math.sin(Math.PI * u);
        outPos.set(wx, wy, wz);
      } else if (zPan < 0.025) {
        // Climbing smoothly OVER the front lip (never under the pan!).
        const overU = s5((zPan + 0.015) / 0.040);
        const panFloorHere = panInfo.floor(Math.max(0, zPan));
        _locP.y = lerp(0.001, panFloorHere + 0.0035, overU) + 0.0025 * Math.sin(Math.PI * overU);
        outPos.copy(_locP).applyQuaternion(curPanQuat).add(curPanPos);
        if (outPos.y < floorY) outPos.y = floorY;
      } else {
        // Inside the pan interior: compute in pan-local coordinates so tilted last-line pan NEVER clips!
        const panFloorHere = panInfo.floor(clamp(zPan, 0, panInfo.depth));
        const targetLocalY = lerp(panFloorHere + 0.0035, item.slotPos[1], s5((u - 0.5) * 2));
        _locP.y = Math.max(panFloorHere + 0.0030, targetLocalY);
        outPos.copy(_locP).applyQuaternion(curPanQuat).add(curPanPos);
      }
      _lq.setFromAxisAngle(_v5.set(0, 1, 0), item.startTurn);
      _lq2.copy(curPanQuat).multiply(_q3.fromArray(item.slotQuat));
      if (_lq.dot(_lq2) < 0) _lq2.set(-_lq2.x, -_lq2.y, -_lq2.z, -_lq2.w);
      outQuat.copy(_lq).slerp(_lq2, m).normalize();
      return 'sweeping';
    }

    // 3. Riding rigidly inside the dustpan (through pullback, rise, carry, turn, reach over bin).
    if (t <= item.tSlideStart) {
      outPos.set(item.slotPos[0], item.slotPos[1], item.slotPos[2]).applyQuaternion(curPanQuat).add(curPanPos);
      outQuat.copy(curPanQuat).multiply(_q3.fromArray(item.slotQuat)).normalize();
      return 'inPan';
    }

    // 4a. Sliding forward along the tilted dustpan floor cleanly past the front lip edge.
    if (t < item.tLipExit) {
      const u = clamp((t - item.tSlideStart) / Math.max(1e-6, item.slideDur), 0, 1);
      const su = u * u; // smooth acceleration down the tilted pan
      const lx = lerp(item.slotPos[0], item.slotPos[0] * 0.65, su);
      const lz = lerp(item.slotPos[2], -0.014, su);
      const ly = panInfo.floor(clamp(lz, 0, panInfo.depth)) + 0.003 + (1 - su) * (item.slotPos[1] - panInfo.floor(item.slotPos[2]));
      outPos.set(lx, ly, lz).applyQuaternion(curPanQuat).add(curPanPos);
      outQuat.copy(curPanQuat).multiply(_q3.fromArray(item.slotQuat)).normalize();
      return 'pouring';
    }

    // 4b. Free-falling ballistically inside the open waste bin mouth under gravity!
    if (t < item.tLand) {
      const dt = t - item.tLipExit;
      const u = clamp(dt / Math.max(1e-6, item.fallDur), 0, 1);
      // Horizontal ease smoothly channels every leaf cleanly inside the bin opening and down onto its floor slot!
      const hu = 1 - (1 - u) * (1 - u);
      const wx = lerp(item.exitWorld[0], item.binLandPos[0], hu);
      const wz = lerp(item.exitWorld[2], item.binLandPos[2], hu);
      const wy = Math.max(item.binLandPos[1], item.exitWorld[1] - item.vInitDown * dt - 0.5 * 9.81 * dt * dt);
      outPos.set(wx, wy, wz);

      // Gentle tumbling quaternion that levels smoothly onto the bin floor.
      _lq.fromArray(item.exitPanQuat).multiply(_q3.fromArray(item.slotQuat)).normalize();
      _tAxis.set(item.tumbleAxis[0], item.tumbleAxis[1], item.tumbleAxis[2]).normalize();
      _lq2.setFromAxisAngle(_tAxis, item.tumbleSpin * dt * (1 - 0.5 * u));
      _lq.premultiply(_lq2).normalize();
      _q3.fromArray(item.binLandQuat);
      if (_lq.dot(_q3) < 0) _q3.set(-_q3.x, -_q3.y, -_q3.z, -_q3.w);
      outQuat.copy(_lq).slerp(_q3, s5(clamp((u - 0.55) / 0.45, 0, 1))).normalize();
      return 'pouring';
    }

    // 5. Settled cleanly inside the bottom of the waste bin!
    outPos.set(item.binLandPos[0], item.binLandPos[1], item.binLandPos[2]);
    outQuat.fromArray(item.binLandQuat);
    return 'inBin';
  }

  // ── 6. Frame-Pure Pose & Apply Evaluators ─────────────────────────────────
  const buffer = createPoseBuffer();
  const stage = figure.root.parent;

  function sample(t, outBuf = buffer) {
    if (!Number.isFinite(t)) throw new RangeError(`planDustpanSweep: time t must be finite (got ${t})`);
    const tc = clamp(t, 0, duration);
    const p = evalBodyPose(tc, outBuf);
    evalPanTransform(tc, p, panP, panQ);
    evalBroomTransform(tc, p, brP, brQ);

    writeKey(p.hands[panHand], placeKey(holds[panHand], panP, panQ), _frames);
    p.hands[panHand].swivel = swivelAt(panHand, tc);
    p.hands[panHand].shape = holds[panHand].shape;

    writeKey(p.hands[broomHand], placeKey(holds[broomHand], brP, brQ), _frames);
    p.hands[broomHand].swivel = swivelAt(broomHand, tc);
    p.hands[broomHand].shape = holds[broomHand].shape;

    return p;
  }

  const _groundN = V();
  const _invBroomQ = Q();
  const _litPos = V();
  const _litQuat = Q();

  function apply(t, outBuf = buffer) {
    const tc = clamp(t, 0, duration);
    const p = sample(tc, outBuf);
    figure.applyPose(p);
    setStageTransform(dustpan, stage, panP, panQ);
    setStageTransform(broom, stage, brP, brQ);

    // Flex bristles against the floor (and over the lip during strokes!).
    const bend = evalBroomTransform(tc, p, brP, brQ);
    if (broom.userData?.api?.settle) {
      _groundN.set(0, 1, 0).applyQuaternion(_invBroomQ.copy(brQ).invert());
      broom.userData.api.settle([_groundN.x, _groundN.y, _groundN.z, brP.y - floorY], bend);
    }

    if (litterTable) {
      for (let i = 0; i < litterTable.length; i++) {
        const st = evalLitterPiece(i, tc, panP, panQ, _litPos, _litQuat);
        if (st === 'floor') {
          litter.userData.api.place(i, litterTable[i].startX, litterTable[i].startZ, litterTable[i].startTurn, 0);
        } else {
          litter.userData.api.put(i, _litPos, _litQuat);
        }
      }
    }
    return p;
  }

  // Diagnostic scan for non-silent warnings (same pattern as `planSweep`).
  const warnings = [];
  tryPoses(figure, () => {
    const before = figure.pose ? clonePose(figure.pose) : null;
    const scanBuf = createPoseBuffer();
    let maxGrip = 0;
    let maxWrist = 0;
    let maxLipGap = 0;
    const endF = Math.ceil(duration * 30);
    for (let f = 0; f <= endF; f++) {
      const t = f / 30;
      const p = sample(t, scanBuf);
      figure.applyPose(p);
      figure.root.updateWorldMatrix(true, true);
      for (const h of [0, 1]) {
        maxGrip = Math.max(maxGrip, figure.state.hands[h].residual);
        maxWrist = Math.max(maxWrist, wristStrain(armAngles(figure, h, _angles)));
      }
      const sw = evalSweepPhase(t);
      if (sw.sweeping) {
        const pt = evalPanTransform(t, p, panP, panQ);
        maxLipGap = Math.max(maxLipGap, pt.lipGapM);
      }
    }
    if (before) {
      figure.applyPose(before);
      figure.root.updateWorldMatrix(true, true);
    }
    if (maxGrip > DUSTPAN_LIMITS.grip) {
      warnings.push(`GRIP_GAP: hand is ${(1000 * maxGrip).toFixed(1)} mm off handle (limit ${(1000 * DUSTPAN_LIMITS.grip).toFixed(1)} mm)`);
    }
    if (maxWrist > DUSTPAN_LIMITS.wrist) {
      warnings.push(`WRIST_STRAIN: peak wrist strain ${maxWrist.toFixed(2)} exceeds ${DUSTPAN_LIMITS.wrist}`);
    }
    if (maxLipGap > DUSTPAN_LIMITS.lipMaxGap) {
      warnings.push(`LIP_OFF_FLOOR: dustpan lip rose ${(1000 * maxLipGap).toFixed(2)} mm during sweeping (limit 1.0 mm)`);
    }
  });

  function state(t) {
    const tc = clamp(t, 0, duration);
    const body = evalBodyPose(tc, createPoseBuffer());
    const pP = V(), pQ = Q(), bP = V(), bQ = Q();
    const panMeta = evalPanTransform(tc, body, pP, pQ);
    evalBroomTransform(tc, body, bP, bQ);
    const sw = evalSweepPhase(tc, { ..._swState });

    let phase = 'settle';
    if (tc < tSweepStart) phase = isCrouch ? 'crouch_descend' : 'ready';
    else if (tc < tSweepEnd) phase = sw.isLast ? 'sweep_last_line' : 'sweep';
    else if (tc < tTurnStart) phase = isCrouch ? 'rise_carry' : 'lift_carry';
    else if (tc < tTurnEnd) phase = 'turn_to_bin';
    else if (tc < tLevelEnd) phase = 'pour_into_bin';
    else if (tc < tRetractEnd) phase = 'retract';

    const litterCounts = { floor: 0, sweeping: 0, inPan: 0, pouring: 0, inBin: 0 };
    if (litterTable) {
      for (let i = 0; i < litterTable.length; i++) {
        const st = evalLitterPiece(i, tc, pP, pQ, _litPos, _litQuat);
        litterCounts[st]++;
      }
    }

    return {
      phase,
      sweeping: sw.sweeping,
      stroke: sw.strokeIndex,
      lastLine: sw.isLast && tc >= strokes[strokes.length - 1].pullbackStart && tc <= tSweepEnd,
      lipGapM: panMeta.lipGapM,
      panPosition: pP,
      panQuaternion: pQ,
      panTiltDeg: panMeta.tiltRad / DEG,
      broomPosition: bP,
      broomQuaternion: bQ,
      litterCounts,
    };
  }

  const plan = {
    kind: 'dustpan_sweep',
    mode,
    figure,
    base: clonePose(base),
    dustpan,
    broom,
    bin: binSpec,
    litter,
    holds: Object.freeze(holds),
    panHand,
    broomHand,
    strokes: Object.freeze(strokes),
    timings,
    duration,
    warnings: Object.freeze(warnings),
    sample,
    pose: (t, outBuf = null) => (outBuf ? sample(t, outBuf) : clonePose(sample(t, buffer))),
    apply,
    state,
    litterAt: litterTable
      ? (i, t) => {
          const tc = clamp(t, 0, duration);
          const body = evalBodyPose(tc, createPoseBuffer());
          const pP = V(), pQ = Q();
          evalPanTransform(tc, body, pP, pQ);
          const pos = V(), quat = Q();
          const st = evalLitterPiece(i, tc, pP, pQ, pos, quat);
          return { state: st, pos: pos.toArray(), quat: quat.toArray() };
        }
      : null,
  };
  return Object.freeze(plan);
}

/** Evaluates a dustpan sweep plan's figure pose at time `t` (seconds). */
export function poseDustpanSweep(plan, t = 0, outBuf = null) {
  if (!plan || plan.kind !== 'dustpan_sweep') {
    throw new TypeError('poseDustpanSweep: expected a plan from planDustpanSweep()');
  }
  return plan.pose(t, outBuf);
}

/** Applies a dustpan sweep plan's figure pose, dustpan, broom/brush, and litter at time `t`. */
export function applyDustpanSweep(plan, t = 0, outBuf = null) {
  if (!plan || plan.kind !== 'dustpan_sweep') {
    throw new TypeError('applyDustpanSweep: expected a plan from planDustpanSweep()');
  }
  return plan.apply(t, outBuf);
}

// ── Audit Gate (`auditDustpanSweep`) ─────────────────────────────────────────

/**
 * Audits a dustpan sweeping + bin emptying plan frame by frame from live world geometry:
 *   - Dustpan front lip grounded `<= 1.0 mm` from `y = 0` throughout all sweeping strokes
 *   - Both hands locked to tool grips within `DUSTPAN_LIMITS.grip` & wrists within `DUSTPAN_LIMITS.wrist`
 *   - Litter grounded on floor before sweep, never clips beneath dustpan floor while sweeping/riding,
 *     and leaves `0` pieces remaining on the floor at the end (100% captured & emptied into the bin)
 */
export function auditDustpanSweep(figure, plan, { fps = 60, from = 0, to = plan.duration, observe = null } = {}) {
  if (!plan || plan.kind !== 'dustpan_sweep') {
    throw new TypeError('auditDustpanSweep: expected a plan from planDustpanSweep()');
  }
  const { dustpan, litter, holds, bin } = plan;
  const panInfo = dustpan.userData.info;
  const L = DUSTPAN_LIMITS;
  const floorY = plan.base.root.y || 0;

  const violations = new Map();
  const add = (code, t, value, limit, message) => {
    const cur = violations.get(code);
    if (!cur) violations.set(code, { code, at: t, value, limit, count: 1, message });
    else {
      cur.count++;
      if (Math.abs(value - limit) > Math.abs(cur.value - limit)) Object.assign(cur, { at: t, value, limit, message });
    }
  };

  const worst = {
    lipGapM: 0,
    lipUnderM: 0,
    gripM: 0,
    wrist: 0,
    litterUnderFloorM: 0,
    litterUnderPanM: 0,
    litterRemaining: 0,
    litterInBinPct: 100,
  };
  const checked = { frames: 0, sweepingFrames: 0, hands: 0, litterChecks: 0 };

  const apply = observe ?? ((t) => plan.apply(t));
  const lipPts = [V(-0.45 * panInfo.width, 0, 0), V(0, 0, 0), V(0.45 * panInfo.width, 0, 0)];
  const pW = V();
  const invPanMat = M4();
  const pLocal = V();
  const ang = { flex: 0, dev: 0, twist: 0, elbow: 0 };

  const fStart = Math.round(from * fps);
  const fEnd = Math.round(to * fps);
  for (let f = fStart; f <= fEnd; f++) {
    const t = f / fps;
    apply(t);
    figure.root.updateWorldMatrix(true, true);
    dustpan.updateWorldMatrix(true, true);
    checked.frames++;

    // 1. Hand grip & wrist strain.
    for (const hold of holds) {
      hold.frame.node.getWorldPosition(pW);
      const gap = figure.state.hands[hold.hand].grasp.distanceTo(pW);
      const strain = wristStrain(armAngles(figure, hold.hand, ang));
      worst.gripM = Math.max(worst.gripM, gap);
      worst.wrist = Math.max(worst.wrist, strain);
      checked.hands++;
      if (gap > L.grip) {
        add('HAND_OFF_HANDLE', t, gap, L.grip, `hand ${hold.hand} is ${(1000 * gap).toFixed(2)} mm off handle at ${t.toFixed(2)} s`);
      }
      if (strain > L.wrist) {
        add('WRIST_STRAIN', t, strain, L.wrist, `hand ${hold.hand} wrist strain ${strain.toFixed(2)} > ${L.wrist} at ${t.toFixed(2)} s`);
      }
    }

    // 2. Dustpan front lip grounded <= 1.0 mm on y = 0 during sweeping strokes!
    const st = plan.state(t);
    if (st.sweeping) {
      checked.sweepingFrames++;
      for (let k = 0; k < lipPts.length; k++) {
        pW.copy(lipPts[k]).applyMatrix4(dustpan.matrixWorld);
        const h = pW.y - floorY;
        if (h > worst.lipGapM) worst.lipGapM = h;
        if (-h > worst.lipUnderM) worst.lipUnderM = -h;
        if (h > L.lipMaxGap) {
          add('LIP_OFF_FLOOR', t, h, L.lipMaxGap, `dustpan lip is ${(1000 * h).toFixed(2)} mm above floor at ${t.toFixed(2)} s (limit 1.0 mm)`);
        }
        if (h < -L.lipMaxUnder) {
          add('LIP_UNDER_FLOOR', t, -h, L.lipMaxUnder, `dustpan lip penetrates floor by ${(-1000 * h).toFixed(2)} mm at ${t.toFixed(2)} s`);
        }
      }
    }

    // 3. Litter physical continuity (sampled every 3rd frame + final frame).
    if (litter && (f % 3 === 0 || f === fEnd)) {
      litter.updateWorldMatrix(true, true);
      invPanMat.copy(dustpan.matrixWorld).invert();
      const count = litter.userData.info.count;
      const meshes = litter.children.filter((o) => o.isMesh && o.geometry?.attributes?.position);
      const totalVerts = meshes.reduce((sum, m) => sum + m.geometry.attributes.position.count, 0);
      const stride = Math.round(totalVerts / Math.max(1, count));

      let remainingFloor = 0;
      let insideBin = 0;
      for (const m of meshes) {
        const pos = m.geometry.attributes.position;
        for (let baseV = 0; baseV < pos.count; baseV += stride) {
          let minY = Infinity;
          let cx = 0, cy = 0, cz = 0;
          for (let j = 0; j < stride; j++) {
            pW.fromBufferAttribute(pos, baseV + j).applyMatrix4(m.matrixWorld);
            if (pW.y < minY) minY = pW.y;
            cx += pW.x; cy += pW.y; cz += pW.z;
          }
          cx /= stride; cy /= stride; cz /= stride;
          checked.litterChecks++;

          const underFloor = floorY - minY;
          if (underFloor > worst.litterUnderFloorM) worst.litterUnderFloorM = underFloor;
          if (underFloor > L.litterUnderFloor) {
            add('LITTER_UNDER_FLOOR', t, underFloor, L.litterUnderFloor, `litter dipped ${(1000 * underFloor).toFixed(2)} mm under floor at ${t.toFixed(2)} s`);
          }

          // Check that particles inside pan XZ bounds never clip underneath the pan floor while sweeping/riding!
          if (t <= plan.timings.tReachEnd) {
            pLocal.set(cx, cy, cz).applyMatrix4(invPanMat);
            if (
              pLocal.z > 0.020 &&
              pLocal.z < panInfo.depth - 0.005 &&
              Math.abs(pLocal.x) < 0.5 * panInfo.width - 0.004 &&
              pLocal.y < panInfo.height &&
              pLocal.y > -0.025
            ) {
              const underPan = panInfo.floor(pLocal.z) - pLocal.y;
              if (underPan > worst.litterUnderPanM) worst.litterUnderPanM = underPan;
              if (underPan > L.litterUnderPan) {
                add('LITTER_UNDER_PAN', t, underPan, L.litterUnderPan, `litter clipped ${(1000 * underPan).toFixed(2)} mm under dustpan floor at ${t.toFixed(2)} s`);
              }
            }
          }

          if (f === fEnd) {
            const dBin = Math.hypot(cx - bin.x, cz - bin.z);
            if (dBin <= bin.innerRadius && cy >= bin.floorY - 0.005 && cy <= bin.rimY + 0.02) {
              insideBin++;
            } else {
              remainingFloor++;
            }
          }
        }
      }

      if (f === fEnd) {
        worst.litterRemaining = remainingFloor;
        worst.litterInBinPct = (100 * insideBin) / Math.max(1, count);
        if (remainingFloor > L.litterRemainingMax) {
          add('LITTER_LEFT_BEHIND', t, remainingFloor, L.litterRemainingMax, `${remainingFloor} litter pieces left outside the bin at end (${t.toFixed(2)} s)`);
        }
      }
    }
  }

  return withChecked(
    { ok: violations.size === 0, violations: [...violations.values()], worst },
    checked,
    { name: 'auditDustpanSweep' },
  );
}
