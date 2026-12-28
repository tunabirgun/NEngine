#!/usr/bin/env node
/**
 * NEngine Dynamic Pendulum Cloth Swing Test Suite (`cloth_swing.js` + `hanging_cloth.js`)
 *
 * Drives walks, 90-degree curved turns, and abrupt stops directly across shirt, jacket, skirt,
 * and heavy overcoat on 3 figure builds (1.56 m, 1.72 m, 1.88 m), writing `clothSwing()` into
 * `pose.garmentLag`, and verifies through `proveAudit()`:
 *   1. Step-cadence oscillation: hem oscillates rhythmically at step cadence rather than static lean.
 *   2. Post-stop dynamics: hem overshoots forward, rebounds backward, and settles to rest; heavy
 *      overcoat settles strictly later than light shirt (both at natural drop and matched length).
 *   3. 90-degree turn whip: measurable outward lateral centrifugal whip, axial twist, and flare
 *      with zero leg clipping (`auditBodies` exact stage + trouser clearance).
 *   4. Link integrity & smoothness: >= 95% of cloth links stay within 3% of rest length and max
 *      per-frame vertex step at 60 fps stays <= 35 mm.
 *   5. 3-order bit-exact seek parity: forward, reverse, and shuffled frame evaluation produce
 *      identical vertex bytes and identical `clothSwing()` outputs.
 *   6. Performance: extra cost per figure/frame <= 0.3 ms.
 */

import assert from 'node:assert/strict';
import * as T from 'three';
import { createAtelier, createTheme, lcg } from '../src/core/index.js';
import { createFigure } from '../src/characters/figures.js';
import { dressFigure } from '../src/characters/clothing.js';
import {
  CLOTH_SWING_FABRICS,
  clothSwing,
  resolveClothFabric,
  samplePelvisMotion,
} from '../src/characters/cloth_swing.js';
import { auditBodies } from '../src/validation/index.js';
import { proveAudit, withChecked } from '../src/validation/proof.js';

const PI = Math.PI;
const FPS = 60;
const DT = 1 / FPS;
const K = createAtelier(createTheme('night_study'));

const BUILDS = [
  { name: 'Short', height: 1.56, build: 0.96 },
  { name: 'Medium', height: 1.72, build: 1.00 },
  { name: 'Tall', height: 1.88, build: 1.06 },
];

const GARMENT_SPECS = [
  { key: 'shirt', coat: 'shirt', fabric: 'shirt', length: 0.38 },
  { key: 'jacket', coat: 'jacket', fabric: 'jacket', length: 0.52 },
  { key: 'skirt', coat: null, fabric: 'wool', length: 0.72 },
  { key: 'overcoat', coat: 'overcoat', fabric: 'overcoat', length: 0.70 },
];

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const smoothstep = (u) => {
  const x = clamp(u, 0, 1);
  return x * x * (3 - 2 * x);
};
const smoothstepInt = (u) => {
  const x = clamp(u, 0, 1);
  return x * x * x * (1 - 0.5 * x);
};

/**
 * Analytical walk -> abrupt stop trajectory (1.30 m/s along +Z, step cadence 1.90 Hz,
 * pelvis lateral sway, vertical bob, hip yaw counter-rotation, braking over 0.24 s at t = 3.0 s).
 */
function makeWalkStopScenario(scale = 1) {
  const speed = 1.30 * Math.sqrt(scale);
  const tStart = 0.0;
  const tRamp = 0.40;
  const tStop = 3.00;
  const tBrake = 0.24;
  const stepHz = 1.90; // 2 steps per stride
  const strideHz = stepHz * 0.5;

  function envAt(t) {
    if (t <= tStart) return 0;
    if (t < tStart + tRamp) return smoothstep((t - tStart) / tRamp);
    if (t <= tStop) return 1;
    if (t < tStop + tBrake) return 1 - smoothstep((t - tStop) / tBrake);
    return 0;
  }

  function zAt(t) {
    if (t <= tStart) return 0;
    const rampDist = speed * tRamp * 0.5;
    if (t < tStart + tRamp) return speed * tRamp * smoothstepInt((t - tStart) / tRamp);
    if (t <= tStop) return rampDist + speed * (t - (tStart + tRamp));
    const preStop = rampDist + speed * (tStop - (tStart + tRamp));
    if (t < tStop + tBrake) {
      const u = (t - tStop) / tBrake;
      return preStop + speed * tBrake * (u - smoothstepInt(u));
    }
    return preStop + speed * tBrake * 0.5;
  }

  function pelvisPath(t, scratch) {
    const env = envAt(t);
    const phase = 2 * PI * strideHz * Math.max(0, t);
    // Stride forward speed surge (2x stride = step cadence) + lateral sway + vertical bob.
    const zSurge = 0.018 * scale * Math.sin(2 * phase) * env;
    const xSway = 0.026 * scale * Math.sin(phase) * env;
    const yBob = -0.024 * scale * (0.5 - 0.5 * Math.cos(2 * phase)) * env;
    const yawOsc = 0.065 * Math.sin(phase) * env;
    const x = xSway;
    const y = 0.92 * scale + yBob;
    const z = zAt(t) + zSurge;
    const out = scratch || { x: 0, y: 0, z: 0, yaw: 0, pos: [0, 0, 0] };
    out.x = x;
    out.y = y;
    out.z = z;
    out.yaw = yawOsc;
    if (out.pos) { out.pos[0] = x; out.pos[1] = y; out.pos[2] = z; }
    return out;
  }

  function poseAt(figure, t, garmentLag = null) {
    const s = figure.scale;
    const env = envAt(t);
    const phase = 2 * PI * strideHz * Math.max(0, t);
    const p = pelvisPath(t);
    const root = { x: 0, y: 0, z: p.z, yaw: 0 };
    const pose = figure.restPose(root);
    const stride = Math.sin(phase) * env;
    const rawR = Math.max(0, Math.cos(phase));
    const rawL = Math.max(0, -Math.cos(phase));
    const liftR = rawR * rawR * env;
    const liftL = rawL * rawL * env;
    pose.hips.dx = p.x;
    pose.hips.dy = figure.dims.hipRest - 0.024 * s * (0.5 - 0.5 * Math.cos(2 * phase)) * env;
    pose.hips.yaw = p.yaw;
    pose.hips.roll = -0.03 * Math.sin(phase) * env;
    pose.spine.yaw = -0.09 * Math.sin(phase) * env;
    pose.spine.pitch = 0.045 * env;
    pose.feet[0].pos[2] += 0.22 * s * stride;
    pose.feet[0].pos[1] += 0.075 * s * liftR;
    pose.feet[0].planted = liftR < 0.05;
    pose.feet[1].pos[2] -= 0.22 * s * stride;
    pose.feet[1].pos[1] += 0.075 * s * liftL;
    pose.feet[1].planted = liftL < 0.05;
    // Gentle contralateral arm swing aligned with live chest frame (clear of thighs & trunk).
    const chestRest = figure.restPose({ x: p.x, y: 0, z: p.z, yaw: pose.hips.yaw + pose.spine.yaw });
    for (let i = 0; i < 2; i++) {
      const side = i ? 1 : -1;
      const h = chestRest.hands[i];
      h.pos[0] += side * 0.055 * s;
      h.pos[1] += (pose.hips.dy - figure.dims.hipRest) + 0.025 * s * Math.abs(stride);
      h.pos[2] += -side * 0.14 * s * stride;
      pose.hands[i] = h;
    }
    pose.garmentLag = garmentLag;
    return pose;
  }

  return { pelvisPath, poseAt, tStop, tBrake, stepHz };
}

/**
 * Analytical curved 90-degree left walk turn (`yaw: 0 -> +PI/2` over 2.2 s across ~3 curved steps).
 */
function makeTurn90Scenario(scale = 1) {
  const speed = 1.25 * Math.sqrt(scale);
  const tTurn0 = 1.20;
  const tTurnDur = 2.20;
  const tTurn1 = tTurn0 + tTurnDur;
  const stepHz = 1.85;
  const strideHz = stepHz * 0.5;
  const turnAngle = PI * 0.5; // +90 deg left turn

  // Precompute exact arc position via analytical Simpson quadrature (pure function of t).
  function headingAt(t) {
    if (t <= tTurn0) return 0;
    if (t >= tTurn1) return turnAngle;
    return turnAngle * smoothstep((t - tTurn0) / tTurnDur);
  }

  function centerPosAt(t, out) {
    const N = 24;
    const tClamped = Math.max(0, t);
    const h = tClamped / N;
    let sx = 0;
    let sz = 0;
    for (let k = 0; k <= N; k++) {
      const tk = k * h;
      const w = k === 0 || k === N ? 1 : (k & 1) ? 4 : 2;
      const yaw = headingAt(tk);
      sx += w * Math.sin(yaw);
      sz += w * Math.cos(yaw);
    }
    out.x = (speed * h / 3) * sx;
    out.z = (speed * h / 3) * sz;
    out.yaw = headingAt(tClamped);
    return out;
  }

  const _cTmp = { x: 0, z: 0, yaw: 0 };

  function pelvisPath(t, scratch) {
    centerPosAt(t, _cTmp);
    const phase = 2 * PI * strideHz * Math.max(0, t);
    const sway = 0.022 * scale * Math.sin(phase);
    const surge = 0.014 * scale * Math.sin(2 * phase);
    const yBob = -0.022 * scale * (0.5 - 0.5 * Math.cos(2 * phase));
    const cs = Math.cos(_cTmp.yaw);
    const sn = Math.sin(_cTmp.yaw);
    const x = _cTmp.x + sway * cs + surge * sn;
    const y = 0.92 * scale + yBob;
    const z = _cTmp.z - sway * sn + surge * cs;
    const yaw = _cTmp.yaw + 0.05 * Math.sin(phase);
    const out = scratch || { x: 0, y: 0, z: 0, yaw: 0, pos: [0, 0, 0] };
    out.x = x; out.y = y; out.z = z; out.yaw = yaw;
    if (out.pos) { out.pos[0] = x; out.pos[1] = y; out.pos[2] = z; }
    return out;
  }

  function poseAt(figure, t, garmentLag = null) {
    const s = figure.scale;
    const c = centerPosAt(t, { x: 0, z: 0, yaw: 0 });
    const phase = 2 * PI * strideHz * Math.max(0, t);
    const root = { x: c.x, y: 0, z: c.z, yaw: c.yaw };
    const pose = figure.restPose(root);
    const stride = Math.sin(phase);
    const rawR = Math.max(0, Math.cos(phase));
    const rawL = Math.max(0, -Math.cos(phase));
    const liftR = rawR * rawR;
    const liftL = rawL * rawL;
    const cs = Math.cos(c.yaw);
    const sn = Math.sin(c.yaw);

    // Subtle chest lead during the 90-degree curve.
    const turnBell = t > tTurn0 && t < tTurn1 ? Math.sin(PI * (t - tTurn0) / tTurnDur) : 0;
    pose.hips.dx = 0.022 * s * Math.sin(phase);
    pose.hips.dy = figure.dims.hipRest - 0.022 * s * (0.5 - 0.5 * Math.cos(2 * phase));
    pose.hips.yaw = 0.05 * Math.sin(phase);
    pose.hips.roll = -0.025 * Math.sin(phase);
    pose.spine.yaw = -0.07 * Math.sin(phase) + 0.08 * turnBell;
    pose.spine.roll = -pose.hips.roll * 0.55;
    pose.spine.pitch = 0.04;

    const footStrideR = 0.20 * s * stride;
    const footStrideL = -0.20 * s * stride;
    pose.feet[0].pos[0] += footStrideR * sn;
    pose.feet[0].pos[2] += footStrideR * cs;
    pose.feet[0].pos[1] += 0.07 * s * liftR;
    pose.feet[0].planted = liftR < 0.05;
    pose.feet[1].pos[0] += footStrideL * sn;
    pose.feet[1].pos[2] += footStrideL * cs;
    pose.feet[1].pos[1] += 0.07 * s * liftL;
    pose.feet[1].planted = liftL < 0.05;

    const chestYaw = c.yaw + pose.hips.yaw + pose.spine.yaw;
    const cCs = Math.cos(chestYaw);
    const cSn = Math.sin(chestYaw);
    const chestRest = figure.restPose({ x: c.x + pose.hips.dx * cs, y: 0, z: c.z - pose.hips.dx * sn, yaw: chestYaw });
    for (let i = 0; i < 2; i++) {
      const side = i ? 1 : -1;
      const armZ = -side * 0.12 * s * stride;
      const outX = side * 0.055 * s;
      const h = chestRest.hands[i];
      h.pos[0] += outX * cCs + armZ * cSn;
      h.pos[2] += -outX * cSn + armZ * cCs;
      h.pos[1] += (pose.hips.dy - figure.dims.hipRest) + 0.025 * s * Math.abs(stride);
      pose.hands[i] = h;
    }
    pose.garmentLag = garmentLag;
    return pose;
  }

  return { pelvisPath, poseAt, tTurn0, tTurn1 };
}

function buildDressedFigure(buildSpec, garmentSpec) {
  const stage = new T.Group();
  let figure;
  if (garmentSpec.key === 'skirt') {
    figure = createFigure(K, stage, {
      name: `${buildSpec.name}_${garmentSpec.key}`,
      height: buildSpec.height,
      build: buildSpec.build,
      garments: 'panels',
      upperBody: 'articulated',
      hands: 'articulated',
      armPosture: 'relaxed',
    });
    const mat = K.mat('#6E5B4C', 0.9, 0);
    dressFigure(K, figure, { top: { material: mat, hem: -0.55, flare: 0.08, spare: 0.20, cloth: 'wool' } });
  } else {
    figure = createFigure(K, stage, {
      name: `${buildSpec.name}_${garmentSpec.key}`,
      height: buildSpec.height,
      build: buildSpec.build,
      coat: garmentSpec.coat,
      upperBody: 'articulated',
      hands: 'articulated',
      armPosture: 'relaxed',
    });
  }
  const mesh = figure.garments.parts.find((p) => p.name.endsWith('.garment'));
  const posAttr = mesh.geometry.attributes.position;
  const uv = mesh.geometry.attributes.uv;
  const columns = 49;
  const half = posAttr.count / 2;
  const rows = half / columns;
  let hung = 0;
  while (hung < rows && uv.getY(hung * columns) < 0.28) hung++;

  // Capture rest-standing vertical link lengths and rest hem centroid in body-local space.
  figure.applyPose(figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 }));
  figure.garments.drapeBody();
  const restLinks = new Float64Array(hung * columns);
  for (let k = 0; k < hung * columns; k++) {
    const k2 = k + columns;
    restLinks[k] = Math.hypot(
      posAttr.getX(k) - posAttr.getX(k2),
      posAttr.getY(k) - posAttr.getY(k2),
      posAttr.getZ(k) - posAttr.getZ(k2),
    );
  }
  const restHem = hemCentroid(posAttr, columns);
  return {
    stage,
    figure,
    mesh,
    posAttr,
    columns,
    hung,
    half,
    restLinks,
    restHem,
    buildSpec,
    garmentSpec,
  };
}

function hemCentroid(posAttr, columns) {
  let sx = 0, sy = 0, sz = 0;
  const n = columns - 1;
  for (let j = 0; j < n; j++) {
    sx += posAttr.getX(j);
    sy += posAttr.getY(j);
    sz += posAttr.getZ(j);
  }
  return { x: sx / n, y: sy / n, z: sz / n };
}

function measureLinkStretch(d) {
  const { posAttr, hung, columns, restLinks } = d;
  const total = (hung - 1) * columns;
  let within3Pct = 0;
  let worstErr = 0;
  for (let k = 0; k < total; k++) {
    const k2 = k + columns;
    const len = Math.hypot(
      posAttr.getX(k) - posAttr.getX(k2),
      posAttr.getY(k) - posAttr.getY(k2),
      posAttr.getZ(k) - posAttr.getZ(k2),
    );
    const err = Math.abs(len / restLinks[k] - 1);
    if (err <= 0.03) within3Pct++;
    if (err > worstErr) worstErr = err;
  }
  return { total, within3Pct, ratio: within3Pct / total, worstErr };
}

// ---------------------------------------------------------------------------
// 1. Unit & API sanity checks for cloth_swing.js
// ---------------------------------------------------------------------------
{
  // Fabric table & resolver
  for (const key of ['shirt', 'cotton', 'linen', 'wool', 'jacket', 'overcoat', 'heavy_wool', 'velvet', 'silk', 'drape']) {
    const prof = resolveClothFabric(key);
    assert.ok(prof && prof.damping > 0 && prof.defaultLength > 0, `fabric profile "${key}" resolves`);
  }
  assert.ok(Object.keys(CLOTH_SWING_FABRICS).length >= 10, 'CLOTH_SWING_FABRICS exposes full fabric set');
  // Softness-table cloth names also resolve cleanly
  assert.ok(resolveClothFabric('woollenTweedHeavyOvercoatCloth').key === 'overcoat');
  assert.ok(resolveClothFabric('denim').damping > 0);
  assert.throws(() => resolveClothFabric('unknown_fabric_xyz'), RangeError);

  // Stationary path gives exact zero lean, twist, flare
  const stillPath = () => ({ pos: [1.2, 0.92, -0.5], yaw: 0.4 });
  const still = clothSwing(stillPath, { fabric: 'overcoat', length: 0.70 }, 2.0);
  assert.equal(still.kind, 'clothSwing');
  assert.ok(Math.abs(still.midX) < 1e-12 && Math.abs(still.midZ) < 1e-12, 'still path mid lean is zero');
  assert.ok(Math.abs(still.hemX) < 1e-12 && Math.abs(still.hemZ) < 1e-12, 'still path hem lean is zero');
  assert.ok(Math.abs(still.twist) < 1e-12 && Math.abs(still.flare) < 1e-12, 'still path twist/flare is zero');

  // samplePelvisMotion accepts { x, y, z, yaw }, { pos, yaw }, and full pose { root, hips }
  const kinA = samplePelvisMotion((tau) => ({ x: 0.5 * tau, y: 0.9, z: 1.2 * tau, yaw: 0.3 * tau }), 1.5);
  const kinB = samplePelvisMotion((tau) => ({ pos: [0.5 * tau, 0.9, 1.2 * tau], yaw: 0.3 * tau }), 1.5);
  assert.ok(Math.abs(kinA.speed - Math.hypot(0.5, 1.2)) < 1e-6, 'samplePelvisMotion speed matches');
  assert.ok(Math.abs(kinA.yawRate - 0.3) < 1e-6, 'samplePelvisMotion yawRate matches');
  assert.ok(Math.abs(kinA.velFwd - kinB.velFwd) < 1e-12, 'samplePelvisMotion supports {pos,yaw} and {x,y,z,yaw}');

  // Zero-allocation reuse when `out` is supplied
  const reusable = {};
  const r1 = clothSwing(stillPath, { fabric: 'shirt' }, 1.0, reusable);
  const r2 = clothSwing(stillPath, { fabric: 'overcoat' }, 1.0, reusable);
  assert.strictEqual(r1, reusable);
  assert.strictEqual(r2, reusable);

  // Matched-length fabric ordering: overcoat settles strictly later than wool/jacket and shirt
  const matchedPath = makeWalkStopScenario(1.0).pelvisPath;
  const settleAtSameLength = (fabric) => {
    let lastActive = 0;
    for (let f = 180; f <= 420; f++) {
      const s = clothSwing(matchedPath, { fabric, length: 0.55 }, f * DT);
      if (Math.abs(s.hemZ) > 0.015) lastActive = f * DT - 3.0;
    }
    return lastActive;
  };
  const tShirtSame = settleAtSameLength('shirt');
  const tWoolSame = settleAtSameLength('wool');
  const tVelvetSame = settleAtSameLength('velvet');
  const tOvercoatSame = settleAtSameLength('overcoat');
  console.log(
    `[cloth_swing] matched-length (0.55 m) settle after stop: shirt ${tShirtSame.toFixed(2)}s, ` +
    `wool ${tWoolSame.toFixed(2)}s, velvet ${tVelvetSame.toFixed(2)}s, overcoat ${tOvercoatSame.toFixed(2)}s`,
  );
  assert.ok(tOvercoatSame > tWoolSame + 0.15, `overcoat (${tOvercoatSame}s) settles strictly later than wool (${tWoolSame}s)`);
  assert.ok(tWoolSame > tShirtSame + 0.10, `wool (${tWoolSame}s) settles strictly later than shirt (${tShirtSame}s)`);
  assert.ok(tVelvetSame > tShirtSame + 0.15, `velvet (${tVelvetSame}s) settles strictly later than shirt (${tShirtSame}s)`);
}

// ---------------------------------------------------------------------------
// 2. Build all 3 statures x 4 garments (12 dressed figures)
// ---------------------------------------------------------------------------
const DRESSED = [];
for (const b of BUILDS) {
  for (const g of GARMENT_SPECS) {
    DRESSED.push(buildDressedFigure(b, g));
  }
}

const byKey = (heightName, garmentKey) =>
  DRESSED.find((d) => d.buildSpec.name === heightName && d.garmentSpec.key === garmentKey);

// ---------------------------------------------------------------------------
// 3. Full dynamic audit with proveAudit() planted faults
// ---------------------------------------------------------------------------
const metricsSummary = {
  overshootMm: {},
  reboundMm: {},
  plumbCrossMs: {},
  settleSec: {},
  walkOscMm: {},
  turnWhipMm: {},
  minLinkWithin3Pct: 1,
  maxVertexStepMm: 0,
};

function auditClothSwing({
  staticLeanFault = false,
  overStretchFault = false,
  vertexJumpFault = false,
  orderFault = false,
  subset = null,
} = {}) {
  const violations = [];
  let checkedFrames = 0;
  let checkedLinks = 0;
  let checkedParityBytes = 0;

  const subjects = subset || [
    byKey('Short', 'shirt'),
    byKey('Short', 'overcoat'),
    byKey('Medium', 'shirt'),
    byKey('Medium', 'jacket'),
    byKey('Medium', 'skirt'),
    byKey('Medium', 'overcoat'),
    byKey('Tall', 'shirt'),
    byKey('Tall', 'jacket'),
    byKey('Tall', 'overcoat'),
  ];

  const isCleanRun = !staticLeanFault && !overStretchFault && !vertexJumpFault && !orderFault;
  const swingScratch = {};

  for (const d of subjects) {
    const id = `${d.buildSpec.height.toFixed(2)}m_${d.garmentSpec.key}`;
    const walkStop = makeWalkStopScenario(d.figure.scale);
    const turn90 = makeTurn90Scenario(d.figure.scale);
    const swingOpts = { fabric: d.garmentSpec.fabric, length: d.garmentSpec.length * d.figure.scale };

    // (A) Walk + sudden stop + settle (t = 1.4 s .. 5.8 s at 60 fps)
    let walkHemZMin = Infinity;
    let walkHemZMax = -Infinity;
    let walkHemXMin = Infinity;
    let walkHemXMax = -Infinity;
    let walkLagZMin = Infinity;
    let walkLagZMax = -Infinity;
    let walkSignChanges = 0;
    let prevWalkSlope = 0;
    let prevWalkZ = null;

    let stopPeakForwardMm = -Infinity;
    let stopPeakForwardT = 0;
    let stopPlumbCrossT = 0;
    let stopPeakReboundMm = Infinity;
    let stopSettleT = 0;
    let prevVerts = null;
    let maxStepMm = 0;
    let minWithin3 = 1;

    const fStart = Math.round(1.4 * FPS);
    const fStop = Math.round(walkStop.tStop * FPS);
    const fEnd = Math.round(5.8 * FPS);

    for (let f = fStart; f <= fEnd; f++) {
      const t = f * DT;
      const lag = staticLeanFault
        ? { trailPitch: 0.4376, lateralWhip: 0 }
        : clothSwing(walkStop.pelvisPath, swingOpts, t, swingScratch);

      d.figure.applyPose(walkStop.poseAt(d.figure, t, lag));
      d.figure.garments.drapeBody();

      if (overStretchFault && f === fStart + 20) {
        // Planted fault: stretch the lower 4 rows (>10% of links) well beyond 3%.
        for (let r = 0; r < Math.min(4, d.hung - 1); r++) {
          const drop = 0.015 * (4 - r);
          for (let j = 0; j < d.columns; j++) {
            const k = r * d.columns + j;
            d.posAttr.setY(k, d.posAttr.getY(k) - drop);
          }
        }
      }
      if (vertexJumpFault && f === fStart + 25) {
        d.posAttr.setZ(10, d.posAttr.getZ(10) + 0.055);
      }

      checkedFrames++;
      const hem = hemCentroid(d.posAttr, d.columns);
      const dzMm = (hem.z - d.restHem.z) * 1000;
      const dxMm = (hem.x - d.restHem.x) * 1000;

      // Measure walk cadence oscillation (steady walk window t = 1.5 .. 2.9 s)
      if (t >= 1.5 && t <= 2.9) {
        const lagZ = lag.kind === 'clothSwing' ? lag.hemZ : -(lag.trailPitch || 0);
        if (lagZ < walkLagZMin) walkLagZMin = lagZ;
        if (lagZ > walkLagZMax) walkLagZMax = lagZ;
        if (dzMm < walkHemZMin) walkHemZMin = dzMm;
        if (dzMm > walkHemZMax) walkHemZMax = dzMm;
        if (dxMm < walkHemXMin) walkHemXMin = dxMm;
        if (dxMm > walkHemXMax) walkHemXMax = dxMm;
        if (prevWalkZ !== null) {
          const slope = dzMm - prevWalkZ;
          if (prevWalkSlope !== 0 && slope * prevWalkSlope < 0) walkSignChanges++;
          if (Math.abs(slope) > 0.02) prevWalkSlope = slope;
        }
        prevWalkZ = dzMm;
      }

      // Measure post-stop overshoot, plumb crossing, rebound, and settle (t >= tStop)
      if (f >= fStop) {
        if (dzMm > stopPeakForwardMm) {
          stopPeakForwardMm = dzMm;
          stopPeakForwardT = t - walkStop.tStop;
          stopPlumbCrossT = 0;
        }
        if (stopPeakForwardMm > 4 && stopPlumbCrossT === 0 && t > walkStop.tStop + stopPeakForwardT + 0.05 && dzMm <= 0) {
          stopPlumbCrossT = t - (walkStop.tStop + walkStop.tBrake * 0.5);
        }
        if (t > walkStop.tStop + stopPeakForwardT + 0.10 && dzMm < stopPeakReboundMm) {
          stopPeakReboundMm = dzMm;
        }
        const amp = Math.hypot(dzMm, dxMm);
        if (amp > 2.5) stopSettleT = t - walkStop.tStop;
      }

      // Link stretch check (every 6th frame to keep suite snappy while checking thousands of links)
      if ((f - fStart) % 6 === 0 || (overStretchFault && f === fStart + 20)) {
        const stretch = measureLinkStretch(d);
        checkedLinks += stretch.total;
        if (stretch.ratio < minWithin3) minWithin3 = stretch.ratio;
        if (stretch.ratio < 0.95) {
          violations.push({
            code: 'CLOTH_LINK_STRETCH',
            id: `${id}@f${f}`,
            message: `only ${(stretch.ratio * 100).toFixed(1)}% of links within 3% (worst ${(stretch.worstErr * 100).toFixed(1)}%)`,
          });
        }
      }

      // Per-frame vertex step check (body-local space at 60 fps)
      const curArr = d.posAttr.array;
      const nFloats = d.half * 3;
      if (prevVerts) {
        let frameMaxMm = 0;
        for (let k = 0; k < nFloats; k += 3) {
          const stepMm = Math.hypot(
            curArr[k] - prevVerts[k],
            curArr[k + 1] - prevVerts[k + 1],
            curArr[k + 2] - prevVerts[k + 2],
          ) * 1000;
          if (stepMm > frameMaxMm) frameMaxMm = stepMm;
        }
        if (frameMaxMm > maxStepMm) maxStepMm = frameMaxMm;
        if (frameMaxMm > 35) {
          violations.push({
            code: 'CLOTH_VERTEX_JUMP',
            id: `${id}@f${f}`,
            message: `vertex jumped ${frameMaxMm.toFixed(1)} mm in one 60 fps step (limit 35 mm)`,
          });
        }
      } else {
        prevVerts = new Float32Array(nFloats);
      }
      prevVerts.set(curArr.subarray(0, nFloats));
    }

    const walkOscZ = walkHemZMax - walkHemZMin;
    const walkOscX = walkHemXMax - walkHemXMin;
    const walkLagSpan = walkLagZMax - walkLagZMin;
    if (walkLagSpan < 0.02 || walkOscZ < 2.5 || walkSignChanges < 2 || (!staticLeanFault && walkOscX < 2.0)) {
      violations.push({
        code: 'CLOTH_STATIC_LEAN',
        id,
        message: `hem failed step-cadence oscillation (lagSpan=${walkLagSpan.toFixed(3)}, dZ=${walkOscZ.toFixed(1)}mm, dX=${walkOscX.toFixed(1)}mm, reversals=${walkSignChanges})`,
      });
    }
    if (stopPeakForwardMm < 5.0) {
      violations.push({
        code: 'CLOTH_NO_OVERSHOOT',
        id,
        message: `hem failed post-stop forward overshoot (peak +${stopPeakForwardMm.toFixed(1)} mm)`,
      });
    }
    if (stopPeakReboundMm > -1.0) {
      violations.push({
        code: 'CLOTH_NO_REBOUND',
        id,
        message: `hem failed post-stop backward rebound (min ${stopPeakReboundMm.toFixed(1)} mm)`,
      });
    }
    // Verify settled by end of window (t = 5.8 s, i.e., 2.8 s after stop)
    const finalHem = hemCentroid(d.posAttr, d.columns);
    const finalResidMm = Math.hypot(finalHem.z - d.restHem.z, finalHem.x - d.restHem.x) * 1000;
    if (finalResidMm > 4.0) {
      violations.push({
        code: 'CLOTH_NO_SETTLE',
        id,
        message: `hem did not settle after stop (residual ${finalResidMm.toFixed(1)} mm)`,
      });
    }

    // (B) 90-degree curved turn (t = 1.0 .. 4.0 s) — centrifugal whip, twist, stretch, step
    let maxOutwardWhipMm = 0;
    let maxAbsTwist = 0;
    let maxFlare = 0;
    prevVerts = null;

    for (let f = Math.round(1.0 * FPS); f <= Math.round(4.0 * FPS); f++) {
      const t = f * DT;
      const lag = staticLeanFault
        ? { trailPitch: 0.4376, lateralWhip: 0 }
        : clothSwing(turn90.pelvisPath, swingOpts, t, swingScratch);

      d.figure.applyPose(turn90.poseAt(d.figure, t, lag));
      d.figure.garments.drapeBody();
      checkedFrames++;

      const hem = hemCentroid(d.posAttr, d.columns);
      // Left turn (+yaw) flings hem outward to the right (-X_local -> dx < 0)
      const outwardMm = -(hem.x - d.restHem.x) * 1000;
      if (outwardMm > maxOutwardWhipMm) maxOutwardWhipMm = outwardMm;
      if (!staticLeanFault) {
        if (Math.abs(lag.twist) > maxAbsTwist) maxAbsTwist = Math.abs(lag.twist);
        if (lag.flare > maxFlare) maxFlare = lag.flare;
      }

      if (f % 10 === 0) {
        const stretch = measureLinkStretch(d);
        checkedLinks += stretch.total;
        if (stretch.ratio < minWithin3) minWithin3 = stretch.ratio;
        if (stretch.ratio < 0.95) {
          violations.push({
            code: 'CLOTH_LINK_STRETCH',
            id: `${id}_turn@f${f}`,
            message: `turn link stretch: only ${(stretch.ratio * 100).toFixed(1)}% within 3%`,
          });
        }
      }

      const curArr = d.posAttr.array;
      const nFloats = d.half * 3;
      if (prevVerts) {
        for (let k = 0; k < nFloats; k += 3) {
          const stepMm = Math.hypot(
            curArr[k] - prevVerts[k],
            curArr[k + 1] - prevVerts[k + 1],
            curArr[k + 2] - prevVerts[k + 2],
          ) * 1000;
          if (stepMm > maxStepMm) maxStepMm = stepMm;
          if (stepMm > 35) {
            violations.push({
              code: 'CLOTH_VERTEX_JUMP',
              id: `${id}_turn@f${f}`,
              message: `turn vertex jump ${stepMm.toFixed(1)} mm (limit 35 mm)`,
            });
          }
        }
      } else {
        prevVerts = new Float32Array(nFloats);
      }
      prevVerts.set(curArr.subarray(0, nFloats));
    }

    if (maxOutwardWhipMm < 4.0 || (!staticLeanFault && (maxAbsTwist < 0.04 || maxFlare < 0.01))) {
      violations.push({
        code: 'CLOTH_NO_TURN_WHIP',
        id,
        message: `90-deg turn lacked lateral whip/twist (outward=${maxOutwardWhipMm.toFixed(1)}mm, twist=${maxAbsTwist.toFixed(3)}, flare=${maxFlare.toFixed(3)})`,
      });
    }

    if (isCleanRun) {
      metricsSummary.overshootMm[id] = stopPeakForwardMm;
      metricsSummary.reboundMm[id] = stopPeakReboundMm;
      metricsSummary.plumbCrossMs[id] = stopPlumbCrossT * 1000;
      metricsSummary.settleSec[id] = stopSettleT;
      metricsSummary.walkOscMm[id] = walkOscZ;
      metricsSummary.turnWhipMm[id] = maxOutwardWhipMm;
      if (minWithin3 < metricsSummary.minLinkWithin3Pct) metricsSummary.minLinkWithin3Pct = minWithin3;
      if (maxStepMm > metricsSummary.maxVertexStepMm) metricsSummary.maxVertexStepMm = maxStepMm;
    }
  }

  // (C) Heavy overcoat settles strictly later than light shirt on every tested stature
  if (isCleanRun) {
    for (const b of BUILDS) {
      const shirtId = `${b.height.toFixed(2)}m_shirt`;
      const coatId = `${b.height.toFixed(2)}m_overcoat`;
      const tShirt = metricsSummary.settleSec[shirtId];
      const tCoat = metricsSummary.settleSec[coatId];
      if (tShirt !== undefined && tCoat !== undefined && !(tCoat > tShirt + 0.25)) {
        violations.push({
          code: 'CLOTH_SETTLE_ORDER',
          id: `${b.height.toFixed(2)}m`,
          message: `overcoat (${tCoat.toFixed(2)}s) must settle strictly later than shirt (${tShirt.toFixed(2)}s)`,
        });
      }
    }
  }

  // (D) 3-order bit-exact seek parity (forward, reverse, shuffled)
  const paritySubjects = isCleanRun ? [byKey('Medium', 'shirt'), byKey('Medium', 'overcoat')] : [subjects[0]];
  const parityFrames = [100, 145, 180, 195, 210, 235, 265, 310];
  const rand = lcg(20261225);
  const shuffledOrder = parityFrames.map((_, i) => i);
  for (let i = shuffledOrder.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [shuffledOrder[i], shuffledOrder[j]] = [shuffledOrder[j], shuffledOrder[i]];
  }
  const orders = [
    { name: 'forward', idx: parityFrames.map((_, i) => i) },
    { name: 'reverse', idx: parityFrames.map((_, i) => i).reverse() },
    { name: 'shuffled', idx: shuffledOrder },
  ];

  for (const d of paritySubjects) {
    const walkStop = makeWalkStopScenario(d.figure.scale);
    const swingOpts = { fabric: d.garmentSpec.fabric, length: d.garmentSpec.length * d.figure.scale };
    const baselinePos = new Array(parityFrames.length);
    const baselineNrm = new Array(parityFrames.length);
    const baselineSwing = new Array(parityFrames.length);

    for (const ord of orders) {
      for (const idx of ord.idx) {
        const f = parityFrames[idx];
        const t = f * DT;
        const sw = clothSwing(walkStop.pelvisPath, swingOpts, t);
        d.figure.applyPose(walkStop.poseAt(d.figure, t, sw));
        if (orderFault && ord.name === 'shuffled' && idx === 3) {
          d.posAttr.array[18] += 1e-6;
        }
        const posCopy = d.posAttr.array.slice();
        const nrmCopy = d.mesh.geometry.attributes.normal.array.slice();
        checkedParityBytes += posCopy.byteLength + nrmCopy.byteLength;

        if (!baselinePos[idx]) {
          baselinePos[idx] = posCopy;
          baselineNrm[idx] = nrmCopy;
          baselineSwing[idx] = { ...sw };
        } else {
          for (let k = 0; k < posCopy.length; k++) {
            if (!Object.is(posCopy[k], baselinePos[idx][k])) {
              violations.push({
                code: 'CLOTH_ORDER_MISMATCH',
                id: `${d.buildSpec.name}_${d.garmentSpec.key}:${ord.name}@f${f}`,
                message: `position float ${k} differed in ${ord.name} order`,
              });
              break;
            }
          }
          for (let k = 0; k < nrmCopy.length; k++) {
            if (!Object.is(nrmCopy[k], baselineNrm[idx][k])) {
              violations.push({
                code: 'CLOTH_ORDER_MISMATCH',
                id: `${d.buildSpec.name}_${d.garmentSpec.key}:${ord.name}@f${f}`,
                message: `normal float ${k} differed in ${ord.name} order`,
              });
              break;
            }
          }
          for (const ch of ['midX', 'midZ', 'hemX', 'hemZ', 'twist', 'flare']) {
            if (!Object.is(sw[ch], baselineSwing[idx][ch])) {
              violations.push({
                code: 'CLOTH_ORDER_MISMATCH',
                id: `${d.buildSpec.name}_${d.garmentSpec.key}:${ord.name}@f${f}`,
                message: `clothSwing.${ch} differed in ${ord.name} order`,
              });
              break;
            }
          }
        }
      }
    }
  }

  return withChecked(
    { ok: violations.length === 0, violations },
    { checkedFrames, checkedLinks, checkedParityBytes },
    { name: 'auditClothSwing' },
  );
}

const quickSub = [byKey('Medium', 'overcoat')];
const proof = proveAudit(
  () => auditClothSwing(),
  [
    { name: 'static constant lean', code: 'CLOTH_STATIC_LEAN', run: () => auditClothSwing({ staticLeanFault: true, subset: quickSub }) },
    { name: 'hem links over-stretched', code: 'CLOTH_LINK_STRETCH', run: () => auditClothSwing({ overStretchFault: true, subset: quickSub }) },
    { name: 'single-frame 55mm vertex jump', code: 'CLOTH_VERTEX_JUMP', run: () => auditClothSwing({ vertexJumpFault: true, subset: quickSub }) },
    { name: 'shuffled-order bit drift', code: 'CLOTH_ORDER_MISMATCH', run: () => auditClothSwing({ orderFault: true, subset: quickSub }) },
  ],
  { name: 'auditClothSwing' },
);
assert.ok(
  proof.ok,
  `auditClothSwing proof failed: ${proof.violations.slice(0, 6).map((v) => `[${v.code}] ${v.id} ${v.message}`).join(' | ')}`,
);
console.log(
  `[cloth_swing] core audit PASS (4 planted faults caught; checked ${JSON.stringify(proof.checked)})`,
);

// ---------------------------------------------------------------------------
// 4. Exact-stage `auditBodies()` on 90-degree turn and abrupt stop across 3 statures
// ---------------------------------------------------------------------------
{
  let totalBodyPairsChecked = 0;
  const bodySubjects = [
    byKey('Short', 'shirt'),
    byKey('Medium', 'jacket'),
    byKey('Medium', 'skirt'),
    byKey('Tall', 'overcoat'),
  ];
  for (const d of bodySubjects) {
    const turn90 = makeTurn90Scenario(d.figure.scale);
    const walkStop = makeWalkStopScenario(d.figure.scale);
    const swingOpts = { fabric: d.garmentSpec.fabric, length: d.garmentSpec.length * d.figure.scale };

    // 90-degree turn body audit (exact stage, key turn peak & exit frames)
    const turnReport = auditBodies({
      root: d.stage,
      figures: [d.figure],
      evalFrame: (frame) => {
        const t = 1.5 + frame * (2.0 / 24);
        const lag = clothSwing(turn90.pelvisPath, swingOpts, t);
        d.figure.applyPose(turn90.poseAt(d.figure, t, lag));
      },
      start: 0,
      end: 24,
      fps: 12,
      stage: 'exact',
      things: true,
    });
    assert.ok(
      turnReport.ok,
      `auditBodies exact failed on 90-deg turn (${d.buildSpec.name} ${d.garmentSpec.key}): ` +
      turnReport.violations.slice(0, 4).map((v) => `${v.partA}/${v.partB} ${v.depthMm ?? v.depth ?? ''}mm @f${v.frame}`).join(' | '),
    );
    assert.ok((turnReport.checked?.pairs ?? 0) > 0, 'turn auditBodies checked non-zero pairs');
    totalBodyPairsChecked += turnReport.checked.pairs;

    // Abrupt stop + overshoot + rebound body audit (exact stage)
    const stopReport = auditBodies({
      root: d.stage,
      figures: [d.figure],
      evalFrame: (frame) => {
        const t = 2.8 + frame * (1.8 / 24);
        const lag = clothSwing(walkStop.pelvisPath, swingOpts, t);
        d.figure.applyPose(walkStop.poseAt(d.figure, t, lag));
      },
      start: 0,
      end: 24,
      fps: 12,
      stage: 'exact',
      things: true,
    });
    assert.ok(
      stopReport.ok,
      `auditBodies exact failed on walk-stop (${d.buildSpec.name} ${d.garmentSpec.key}): ` +
      stopReport.violations.slice(0, 4).map((v) => `${v.partA}/${v.partB} ${v.depthMm ?? v.depth ?? ''}mm @f${v.frame}`).join(' | '),
    );
    totalBodyPairsChecked += stopReport.checked.pairs;
  }
  console.log(`[cloth_swing] auditBodies exact PASS across 3 statures x turn/stop (${totalBodyPairsChecked} pair checks, 0 clips)`);
}

// ---------------------------------------------------------------------------
// 5. Performance gate: extra cost per figure/frame <= 0.3 ms
// ---------------------------------------------------------------------------
{
  const d = byKey('Medium', 'overcoat');
  const walkStop = makeWalkStopScenario(d.figure.scale);
  const swingOpts = { fabric: 'overcoat', length: 0.70 };
  const N = 180;
  const legacyLag = { trailPitch: 0.25, lateralWhip: 0.05 };
  const swingOut = {};

  // Warmup JIT
  for (let i = 0; i < 40; i++) {
    const t = 2.5 + i * DT;
    d.figure.applyPose(walkStop.poseAt(d.figure, t, legacyLag));
    clothSwing(walkStop.pelvisPath, swingOpts, t, swingOut);
    d.figure.applyPose(walkStop.poseAt(d.figure, t, swingOut));
  }

  // Measure standalone clothSwing()
  const tSwing0 = performance.now();
  for (let i = 0; i < N * 5; i++) {
    clothSwing(walkStop.pelvisPath, swingOpts, 2.5 + (i % N) * DT, swingOut);
  }
  const swingOnlyMs = (performance.now() - tSwing0) / (N * 5);

  // Measure full applyPose + drapeBody: legacy vs clothSwing (interleaved to cancel thermal drift)
  let legacyTotal = 0;
  let swingTotal = 0;
  const ROUNDS = 3;
  for (let r = 0; r < ROUNDS; r++) {
    const a0 = performance.now();
    for (let i = 0; i < N; i++) {
      const t = 2.0 + i * DT;
      d.figure.applyPose(walkStop.poseAt(d.figure, t, legacyLag));
    }
    legacyTotal += performance.now() - a0;

    const b0 = performance.now();
    for (let i = 0; i < N; i++) {
      const t = 2.0 + i * DT;
      const lag = clothSwing(walkStop.pelvisPath, swingOpts, t, swingOut);
      d.figure.applyPose(walkStop.poseAt(d.figure, t, lag));
    }
    swingTotal += performance.now() - b0;
  }
  const legacyMs = legacyTotal / (ROUNDS * N);
  const swingMs = swingTotal / (ROUNDS * N);
  const deltaMs = swingMs - legacyMs;

  console.log(
    `[cloth_swing] perf: clothSwing()=${swingOnlyMs.toFixed(4)} ms, ` +
    `legacy=${legacyMs.toFixed(3)} ms/f, dynamic=${swingMs.toFixed(3)} ms/f, delta=${deltaMs >= 0 ? '+' : ''}${deltaMs.toFixed(3)} ms/f (limit <= 0.300 ms)`,
  );
  assert.ok(swingOnlyMs <= 0.15, `standalone clothSwing() too slow (${swingOnlyMs.toFixed(4)} ms)`);
  assert.ok(deltaMs <= 0.30, `extra cost per figure/frame ${deltaMs.toFixed(3)} ms exceeds 0.300 ms limit`);
}

// ---------------------------------------------------------------------------
// 6. Summary diagnostics
// ---------------------------------------------------------------------------
console.log('[cloth_swing] summary metrics:');
for (const id of Object.keys(metricsSummary.overshootMm)) {
  console.log(
    `  ${id}: walkOsc=${metricsSummary.walkOscMm[id].toFixed(1)}mm, ` +
    `overshoot=+${metricsSummary.overshootMm[id].toFixed(1)}mm, ` +
    `plumbCross=${metricsSummary.plumbCrossMs[id].toFixed(0)}ms, ` +
    `rebound=${metricsSummary.reboundMm[id].toFixed(1)}mm, ` +
    `settle=${metricsSummary.settleSec[id].toFixed(2)}s, ` +
    `turnWhip=${metricsSummary.turnWhipMm[id].toFixed(1)}mm`,
  );
}
console.log(
  `[cloth_swing] link integrity: min ${(metricsSummary.minLinkWithin3Pct * 100).toFixed(2)}% within 3% (limit >= 95%), ` +
  `max vertex step ${metricsSummary.maxVertexStepMm.toFixed(1)} mm/frame (limit <= 35 mm)`,
);
console.log('[nengine:cloth_swing] PASS');
