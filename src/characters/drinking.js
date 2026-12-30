/**
 * NEngine Characters — Anatomically-Grounded Drinking, Pouring & Spill Choreography
 *
 * Provides:
 * - Closed-manifold, zero-wall-clipping procedural fluid visual helpers:
 *   `createFluidVesselVisual`, `createPourStreamMesh`, `createSpillPuddleMesh`
 *   (strictly watertight outward-wound meshes, never scale = 0, pass `auditManifolds`
 *   and `auditTransforms` even at `fill = 0` or inactive states)
 * - Side-effect-free `pose*` evaluators returning `{ pose, props, fluidState, contacts }`
 *   (never mutating `basePose`) paired with scene-writing `apply*` wrappers:
 *   `poseDrinkSequence` / `applyDrinkSequence`
 *   `posePourDrink` / `applyPourDrink`
 *   `poseSpillReaction` / `applySpillReaction`
 * - `DRINK_CATALOG` unified descriptor catalog
 */

import * as T from '../core/three.js';
import { clamp, lerp, glide, pi, tau } from '../core/math.js';
import {
  FLUID_PRESETS, BEVERAGE_PRESETS,
  VESSEL_PROFILES,
  vesselInnerRadiusAt,
  vesselHeightForFill,
  evalFluidSlosh,
  evalPourStream,
  evalSpillPuddle,
} from '../kinematics/fluid_dynamics.js';
import { pourFraction, pourSlope, pourSlopeBound } from '../kinematics/beverage_flow.js';
import { evalCurvedReach, evalSettleMotion } from '../kinematics/index.js';
import { HAND_PRESETS, blendHandShape, reachHandShape, clonePose } from './figures.js';
import { VESSEL_HOLDS } from './hand_grasp.js';
import { resolveDrinkHoldFit, resolveSaucerCradleFit, VESSEL_ERGONOMICS } from './vessel_grips.js';
import { armDepth, bodyOutlineOf } from './body_outline.js';
import { ARM_POSTURE_LIMITS, readArmPosture } from './arm_posture.js';
import { armAngles } from './prop_choreography.js';
import { evalCosCruise, rootPoint, setPoseGrip, setStageTransform } from './motions.js';
import { evalHeadStageFrame, skullEllipsoidClearance, pivotRimAtLip } from './lip_contact.js';
import { uid } from '../library/common.js';
import { beerHead, FLUID_APPEARANCE } from '../library/vessels/beverages.js';
import { levelLiquid } from '../library/vessels/liquid.js';
import { createProfileLiquid } from '../library/vessels/service_liquid.js';
import { clearTea } from './tea_liquid.js';
import { DRINK_DURATION, drinkProfile, sipPlan } from './sip_plan.js';

/** Supported realistic drinking-vessel holds selectable via `opts.hold` on `poseDrinkSequence`. */
export const DRINK_HOLDS = VESSEL_HOLDS;

const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const _xAxis = V(1, 0, 0);
const _yAxis = V(0, 1, 0);
const _zAxis = V(0, 0, 1);

const DRINK_FLUIDS = { ...FLUID_PRESETS, ...BEVERAGE_PRESETS };

// Default reach time for the drinking action.
const DRINK_SECONDS = 6.2;

function resolveFluidName(fluid) {
  if (typeof fluid === 'string' && Object.hasOwn(DRINK_FLUIDS, fluid)) return fluid;
  return 'water';
}

function resolveVesselName(preset) {
  if (typeof preset === 'string' && VESSEL_PROFILES[preset]) return preset;
  return 'tumbler';
}

function resolveProfile(preset) {
  if (preset && typeof preset === 'object' && Number.isFinite(preset.rBottom)) return preset;
  const key = resolveVesselName(preset);
  return VESSEL_PROFILES[key];
}

// A service piece carries its own interior and starting amount. Never
// read the previous frame's fill when replaying or scrubbing an action.
function vesselOptions(opts) {
  const api = opts.vessel?.userData?.api;
  if (!api?.fluidVisual) return opts;
  return { ...opts, preset: opts.preset ?? opts.vesselPreset ?? api.preset,
    fluidVisual: opts.fluidVisual ?? api.fluidVisual };
}

function pourOptions(opts) {
  const src = opts.sourceVessel?.userData?.api, dst = opts.targetVessel?.userData?.api;
  if (!src?.fluidVisual && !dst?.fluidVisual) return opts;
  return { ...opts, sourcePreset: opts.sourcePreset ?? src?.preset, targetPreset: opts.targetPreset ?? dst?.preset,
    sourceFluidVisual: opts.sourceFluidVisual ?? src?.fluidVisual,
    targetFluidVisual: opts.targetFluidVisual ?? dst?.fluidVisual };
}

function resolveHandIndex(hand) {
  if (hand === 1 || hand === 'left' || hand === 'L') return 1;
  return 0;
}

function defaultFluidMaterial(K, fluidKey = 'water') {
  const look = FLUID_APPEARANCE[resolveFluidName(fluidKey)] || FLUID_APPEARANCE.water;
  if (K && typeof K.mat === 'function') {
    return K.mat(look.color, look.roughness, look.metalness, {
      transparent: look.transparent,
      opacity: look.opacity,
      depthWrite: !look.transparent,
    });
  }
  return new T.MeshStandardMaterial({
    color: look.color,
    roughness: look.roughness,
    metalness: look.metalness,
    transparent: look.transparent,
    opacity: look.opacity,
    depthWrite: !look.transparent,
  });
}

function markFluidDynamicMesh(mesh) {
  mesh.userData.nxSolid = true;
  mesh.userData.nxNoBake = true;
  mesh.userData.nxDynamic = true;
  mesh.userData.nxDynamicGeometry = true;
  mesh.userData.nxDynamicVertices = true;
  mesh.userData.nxNoCollide = true;
  mesh.frustumCulled = false;
  return mesh;
}

// ============================================================================
// 1. CLOSED-MANIFOLD ZERO-WALL-CLIPPING PROCEDURAL FLUID VISUAL HELPERS
// ============================================================================

/**
 * Creates a fixed-topology watertight frustum fluid volume inside a vessel.
 *
 * Updating via `setState({ fill, tiltX, tiltZ })` computes the exact analytical
 * intersection of the tilted free surface plane with the linear inner vessel wall
 * generator, strictly clamped inside `rInnerAt(y) - 0.0005` and `[yMin, yMax]`.
 *
 * By linearity of `rInnerAt(y)` and convexity of horizontal cross-sections, every
 * vertex and triangle interior stays strictly inside the inner wall (0.000 mm clipping
 * up to 66+ deg tilt). Never sets `scale = 0`; when `fill <= 0`, hides mesh while
 * keeping non-degenerate outward-wound geometry so `auditManifolds` & `auditTransforms`
 * pass 100%.
 */
export function createFluidVesselVisual(K, parent, opts = {}) {
  const {
    preset = 'tumbler',
    fill = 0.65,
    fluid = 'water',
    material = null,
    segments = 24,
    name = null,
  } = opts;

  const profile = resolveProfile(opts.profile ?? preset);
  if (typeof fill !== 'number' || !Number.isFinite(fill)) {
    throw new RangeError(`createFluidVesselVisual: fill must be finite (got ${fill})`);
  }
  if (typeof segments !== 'number' || !Number.isFinite(segments) || segments < 3) {
    throw new RangeError(`createFluidVesselVisual: segments must be a finite number >= 3 (got ${segments})`);
  }
  if (profile.inner?.length > 2) return createProfileLiquid(K, parent, { ...opts, profile });
  const segs = Math.max(12, Math.round(segments));
  const mat = material || defaultFluidMaterial(K, fluid);
  const groupName = uid('FluidVisual', name);
  const group = K && typeof K.anchor === 'function' ? K.anchor(parent, groupName) : new T.Group();
  if (!group.parent && parent) parent.add(group);
  group.name = groupName;
  group.userData.nxDynamic = true;
  group.userData.nxNoBake = true;
  group.userData.nxNoCollide = true;

  // Fixed-topology watertight frustum:
  //   vertex 0: bottom center
  //   vertices 1 .. segs: bottom ring
  //   vertices segs+1 .. 2*segs: top ring
  //   vertex 2*segs+1: top center
  const vertCount = 2 * segs + 2;
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices = [];

  const botCenter = 0;
  const botStart = 1;
  const topStart = 1 + segs;
  const topCenter = 1 + 2 * segs;

  // Outward winding in right-handed Y-up for P(th) = (r cos th, y, r sin th):
  //   Bottom cap (-Y outward): (botCenter, bot[j], bot[j+1])
  //   Side quad (+radial outward): (bot[j], top[j], bot[j+1]) & (bot[j+1], top[j], top[j+1])
  //   Top cap (+Y outward): (topCenter, top[j+1], top[j])
  for (let j = 0; j < segs; j++) {
    const jn = (j + 1) % segs;
    const b0 = botStart + j;
    const b1 = botStart + jn;
    const t0 = topStart + j;
    const t1 = topStart + jn;
    indices.push(botCenter, b0, b1);
    indices.push(b0, t0, b1);
    indices.push(b1, t0, t1);
    indices.push(topCenter, t1, t0);
  }

  // Static radial UVs
  uvs[botCenter * 2] = 0.5;
  uvs[botCenter * 2 + 1] = 0.5;
  uvs[topCenter * 2] = 0.5;
  uvs[topCenter * 2 + 1] = 0.5;
  for (let j = 0; j < segs; j++) {
    const th = (j / segs) * tau;
    const u = 0.5 + 0.5 * Math.cos(th);
    const v = 0.5 + 0.5 * Math.sin(th);
    uvs[(botStart + j) * 2] = u;
    uvs[(botStart + j) * 2 + 1] = v;
    uvs[(topStart + j) * 2] = u;
    uvs[(topStart + j) * 2 + 1] = v;
  }

  const geo = new T.BufferGeometry();
  const posAttr = new T.Float32BufferAttribute(positions, 3);
  geo.setAttribute('position', posAttr);
  geo.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);

  const mesh = new T.Mesh(geo, mat);
  mesh.name = `${groupName}.mesh`;
  markFluidDynamicMesh(mesh);
  group.add(mesh);

  const { capacityMl, slices, brim, limit } = drinkProfile(profile);
  const yFloor = profile.yMin + 0.0001;
  const yCeil = profile.yMax - 0.0001;
  const slopeK = (profile.rTop - profile.rBottom) / (profile.yMax - profile.yMin);
  const safeRadiusAt = y => Math.max(1e-5, vesselInnerRadiusAt(profile, y) - 0.00055);
  const radius = safeRadiusAt(yFloor);
  const tea = !material && fluid === 'tea' ? clearTea(mesh, {
    wall: safeRadiusAt, floor: yFloor, high: yCeil, glow: opts.glow, strength: opts.strength,
  }) : null;
  const foam = beerHead(mesh, fluid, yFloor, safeRadiusAt);
  const normal = V();
  const level = {};
  const state = { fill: 0, tiltX: 0, tiltZ: 0, visible: false, capacityMl, fluid };

  function setState(next = {}) {
    const { tiltX = 0, tiltZ = 0, time = 0 } = next;
    const amount = next.volumeMl == null ? next.fill ?? state.fill : next.volumeMl / capacityMl;
    if (![amount, tiltX, tiltZ, time].every(Number.isFinite)) {
      throw new RangeError('Fluid visual state requires finite fill, tiltX, tiltZ and time');
    }
    const shown = clamp(amount);
    mesh.visible = shown > 0;
    // Keep an empty vessel's hidden geometry closed and non-degenerate.
    const fraction = shown || 0.04;
    const sx = Math.tan(clamp(tiltZ, -limit, limit));
    const sz = -Math.tan(clamp(tiltX, -limit, limit));
    const angle = shown ? Math.min(brim(fraction), Math.atan(Math.hypot(sx, sz))) : 0;
    const slope = Math.tan(angle);
    const direction = Math.atan2(sz, sx);
    levelLiquid(slices, fraction, angle, level, limit);
    const h = clamp(level.height, yFloor - radius * slope + 0.00005, yCeil);
    normal.set(-slope * Math.cos(direction), 1, -slope * Math.sin(direction)).normalize();

    // When the high side runs dry the floor circle becomes a segment. Both
    // rings end on the same chord, with a thin closing face along that edge.
    const arc = slope > 1e-9 ? Math.acos(clamp((yFloor - h) / (radius * slope), -1, 1)) : pi;
    const halfArc = Math.min(pi * (1 - 1 / segs), arc);
    let x0 = 0, z0 = 0, x1 = 0, y1 = 0, z1 = 0;
    for (let j = 0; j < segs; j++) {
      const a = halfArc * (2 * j / (segs - 1) - 1);
      const c = Math.cos(a + direction), s = Math.sin(a + direction);
      const m = Math.cos(a) * slope;
      const rise = (h - yFloor + radius * m) / Math.max(1e-9, 1 - slopeK * m);
      const y = clamp(yFloor + rise, yFloor + 0.000025, yCeil);
      const r = safeRadiusAt(y);
      posAttr.setXYZ(botStart + j, radius * c, yFloor, radius * s);
      posAttr.setXYZ(topStart + j, r * c, y, r * s);
      x0 += radius * c; z0 += radius * s;
      x1 += r * c; y1 += y; z1 += r * s;
    }
    posAttr.setXYZ(botCenter, x0 / segs, yFloor, z0 / segs);
    posAttr.setXYZ(topCenter, x1 / segs, y1 / segs, z1 / segs);
    posAttr.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    tea?.setSurface(h, normal);
    if (foam) state.headDepth = foam(h, normal, time, shown);
    Object.assign(state, { fill: shown, volumeMl: shown * capacityMl, tiltX, tiltZ,
      visible: mesh.visible, level: h, surfaceTilt: angle, time });
    return state;
  }

  setState({ fill, volumeMl: opts.volumeMl });

  const getState = () => ({ ...state });
  group.userData.api = { setState, getState };
  group.userData.mesh = mesh;
  group.userData.profile = profile;
  group.setState = setState;
  group.getState = getState;
  group.mesh = mesh;
  group.profile = profile;
  group.fluid = fluid;
  group.initialVolumeMl = state.volumeMl;
  return group;
}

// Ephemeral scratch vectors for zero-GC pour stream tubular framing
const _psTan = V();
const _psPrevTan = V();
const _psN = V();
const _psB = V();
const _psAxis = V();
const _psRotQ = new T.Quaternion();

/**
 * Watertight capped tubular mesh updating in-place from `evalPourStream` samples.
 * Never sets `scale = 0`; toggles `mesh.visible = false` while keeping valid closed
 * outward-wound manifold geometry when inactive.
 */
export function createPourStreamMesh(K, parent, opts = {}) {
  const {
    samples = 16,
    radialSegments = 12,
    fluid = 'water',
    material = null,
    name = null,
  } = opts;

  const S = Math.max(2, Math.round(samples));
  const M = Math.max(6, Math.round(radialSegments));
  const mat = material || defaultFluidMaterial(K, fluid);
  const groupName = uid('PourStream', name);
  const group = K && typeof K.anchor === 'function' ? K.anchor(parent, groupName) : new T.Group();
  if (!group.parent && parent) parent.add(group);
  group.name = groupName;
  group.userData.nxDynamic = true;
  group.userData.nxNoBake = true;
  group.userData.nxNoCollide = true;

  // Vertex layout:
  //   0: start cap center
  //   1 .. S*M: S rings of M vertices
  //   1 + S*M: end cap center
  const vertCount = 2 + S * M;
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices = [];

  const startCenter = 0;
  const ringBase = 1;
  const endCenter = 1 + S * M;

  // Outward winding for right-handed frame (N, B, T) where N x B = T:
  //   Start cap (-T outward): (startCenter, ring[0, j+1], ring[0, j])
  //   Side quads (+radial outward): (ring[i, j], ring[i, j+1], ring[i+1, j+1]) & (ring[i, j], ring[i+1, j+1], ring[i+1, j])
  //   End cap (+T outward): (endCenter, ring[S-1, j], ring[S-1, j+1])
  for (let j = 0; j < M; j++) {
    const jn = (j + 1) % M;
    indices.push(startCenter, ringBase + jn, ringBase + j);
  }
  for (let i = 0; i < S - 1; i++) {
    const r0 = ringBase + i * M;
    const r1 = ringBase + (i + 1) * M;
    for (let j = 0; j < M; j++) {
      const jn = (j + 1) % M;
      indices.push(r0 + j, r0 + jn, r1 + jn);
      indices.push(r0 + j, r1 + jn, r1 + j);
    }
  }
  const lastRing = ringBase + (S - 1) * M;
  for (let j = 0; j < M; j++) {
    const jn = (j + 1) % M;
    indices.push(endCenter, lastRing + j, lastRing + jn);
  }

  for (let i = 0; i < S; i++) {
    const v = i / (S - 1);
    for (let j = 0; j < M; j++) {
      const idx = ringBase + i * M + j;
      uvs[idx * 2] = j / M;
      uvs[idx * 2 + 1] = v;
    }
  }
  uvs[startCenter * 2] = 0.5;
  uvs[startCenter * 2 + 1] = 0;
  uvs[endCenter * 2] = 0.5;
  uvs[endCenter * 2 + 1] = 1;

  const cosTable = new Float64Array(M);
  const sinTable = new Float64Array(M);
  for (let j = 0; j < M; j++) {
    const th = (j / M) * tau;
    cosTable[j] = Math.cos(th);
    sinTable[j] = Math.sin(th);
  }

  const geo = new T.BufferGeometry();
  const posAttr = new T.Float32BufferAttribute(positions, 3);
  geo.setAttribute('position', posAttr);
  geo.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);

  const mesh = new T.Mesh(geo, mat);
  mesh.name = `${groupName}.mesh`;
  markFluidDynamicMesh(mesh);
  group.add(mesh);

  function writeInactivePlaceholder() {
    const arr = posAttr.array;
    const r = 0.0022;
    const len = 0.012;
    arr[startCenter * 3] = 0;
    arr[startCenter * 3 + 1] = len;
    arr[startCenter * 3 + 2] = 0;
    for (let i = 0; i < S; i++) {
      const y = len * (1 - i / (S - 1));
      for (let j = 0; j < M; j++) {
        // T = (0, -1, 0), N = (1, 0, 0), B = T x N? Wait: N x B = T => (1,0,0) x (0,0,-1) = (0,1,0); need N x B = (0,-1,0) => N=(1,0,0), B=(0,0,1)!
        const k = (ringBase + i * M + j) * 3;
        arr[k] = r * cosTable[j];
        arr[k + 1] = y;
        arr[k + 2] = r * sinTable[j];
      }
    }
    arr[endCenter * 3] = 0;
    arr[endCenter * 3 + 1] = 0;
    arr[endCenter * 3 + 2] = 0;
    posAttr.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
  }

  function setState(pourState) {
    if (!pourState || !pourState.active || !pourState.points || pourState.points.length < 2) {
      mesh.visible = false;
      writeInactivePlaceholder();
      return;
    }

    const pts = pourState.points;
    const rads = pourState.radii;
    const pCount = pts.length;
    const arr = posAttr.array;

    // Check total arc length to prevent degenerate tube if endpoints coincide
    const pFirst = pts[0];
    const pLast = pts[pCount - 1];
    const chord = Math.hypot(pLast[0] - pFirst[0], pLast[1] - pFirst[1], pLast[2] - pFirst[2]);
    if (chord < 1e-4) {
      mesh.visible = false;
      writeInactivePlaceholder();
      return;
    }

    mesh.visible = true;

    const samplePoint = (idx, outArr) => {
      const f = (idx / (S - 1)) * (pCount - 1);
      const i0 = Math.min(pCount - 2, Math.floor(f));
      const frac = f - i0;
      const a = pts[i0];
      const b = pts[i0 + 1];
      outArr[0] = a[0] + (b[0] - a[0]) * frac;
      outArr[1] = a[1] + (b[1] - a[1]) * frac;
      outArr[2] = a[2] + (b[2] - a[2]) * frac;
      const r0 = rads ? rads[i0] : 0.004;
      const r1 = rads ? rads[i0 + 1] : 0.004;
      return Math.max(0.0014, r0 + (r1 - r0) * frac);
    };

    const pCur = [0, 0, 0];
    const pNext = [0, 0, 0];
    const pPrev = [0, 0, 0];

    for (let i = 0; i < S; i++) {
      const r = samplePoint(i, pCur);
      if (i === 0) {
        samplePoint(1, pNext);
        _psTan.set(pNext[0] - pCur[0], pNext[1] - pCur[1], pNext[2] - pCur[2]);
      } else if (i === S - 1) {
        samplePoint(S - 2, pPrev);
        _psTan.set(pCur[0] - pPrev[0], pCur[1] - pPrev[1], pCur[2] - pPrev[2]);
      } else {
        samplePoint(i - 1, pPrev);
        samplePoint(i + 1, pNext);
        _psTan.set(pNext[0] - pPrev[0], pNext[1] - pPrev[1], pNext[2] - pPrev[2]);
      }
      if (_psTan.lengthSq() < 1e-12) _psTan.set(0, -1, 0);
      else _psTan.normalize();

      if (i === 0) {
        // Initialize orthonormal frame (N, B, T) with N x B = T
        const ref = Math.abs(_psTan.x) < 0.85 ? _xAxis : _zAxis;
        _psB.crossVectors(_psTan, ref).normalize();
        _psN.crossVectors(_psB, _psTan).normalize();
      } else {
        // Parallel transport frame from previous tangent to current tangent (twist-free)
        const dot = clamp(_psPrevTan.dot(_psTan), -1, 1);
        if (dot < 0.999999) {
          _psAxis.crossVectors(_psPrevTan, _psTan);
          if (_psAxis.lengthSq() > 1e-12) {
            _psAxis.normalize();
            _psRotQ.setFromAxisAngle(_psAxis, Math.acos(dot));
            _psN.applyQuaternion(_psRotQ);
          }
        }
        // Re-orthonormalize strictly: N perp T, B = T x N => N x B = T
        _psN.addScaledVector(_psTan, -_psN.dot(_psTan)).normalize();
        _psB.crossVectors(_psTan, _psN).normalize();
      }
      _psPrevTan.copy(_psTan);

      if (i === 0) {
        arr[startCenter * 3] = pCur[0];
        arr[startCenter * 3 + 1] = pCur[1];
        arr[startCenter * 3 + 2] = pCur[2];
      }
      if (i === S - 1) {
        arr[endCenter * 3] = pCur[0];
        arr[endCenter * 3 + 1] = pCur[1];
        arr[endCenter * 3 + 2] = pCur[2];
      }

      for (let j = 0; j < M; j++) {
        const cj = cosTable[j] * r;
        const sj = sinTable[j] * r;
        const k = (ringBase + i * M + j) * 3;
        arr[k] = pCur[0] + _psN.x * cj + _psB.x * sj;
        arr[k + 1] = pCur[1] + _psN.y * cj + _psB.y * sj;
        arr[k + 2] = pCur[2] + _psN.z * cj + _psB.z * sj;
      }
    }

    posAttr.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
  }

  writeInactivePlaceholder();
  mesh.visible = false;

  group.userData.api = { setState };
  group.userData.mesh = mesh;
  group.setState = setState;
  group.mesh = mesh;
  return group;
}

/**
 * Watertight thin extruded/beveled lobed spill puddle disk + fixed closed droplet pool.
 * Updates in-place from `evalSpillPuddle`, strictly keeping `min.y >= surfaceY - 1e-4`
 * (in fact `>= surfaceY`) and never setting `scale = 0`.
 */
export function createSpillPuddleMesh(K, parent, opts = {}) {
  const {
    lobeSamples = 72,
    dropletCount = 12,
    fluid = 'water',
    material = null,
    surfaceY = 0,
    name = null,
  } = opts;

  const N = Math.max(12, Math.round(lobeSamples));
  const D = Math.max(0, Math.round(dropletCount));
  const mat = material || defaultFluidMaterial(K, fluid);
  const groupName = uid('SpillPuddle', name);
  const group = K && typeof K.anchor === 'function' ? K.anchor(parent, groupName) : new T.Group();
  if (!group.parent && parent) parent.add(group);
  group.name = groupName;
  group.userData.nxDynamic = true;
  group.userData.nxNoBake = true;
  group.userData.nxNoCollide = true;

  // Watertight lobed disk (2N + 2 vertices, same outward-wound topology as fluid frustum)
  const vertCount = 2 * N + 2;
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices = [];

  const botCenter = 0;
  const botStart = 1;
  const topStart = 1 + N;
  const topCenter = 1 + 2 * N;

  for (let j = 0; j < N; j++) {
    const jn = (j + 1) % N;
    const b0 = botStart + j;
    const b1 = botStart + jn;
    const t0 = topStart + j;
    const t1 = topStart + jn;
    indices.push(botCenter, b0, b1);
    indices.push(b0, t0, b1);
    indices.push(b1, t0, t1);
    indices.push(topCenter, t1, t0);
  }

  const cosTable = new Float64Array(N);
  const sinTable = new Float64Array(N);
  uvs[botCenter * 2] = 0.5;
  uvs[botCenter * 2 + 1] = 0.5;
  uvs[topCenter * 2] = 0.5;
  uvs[topCenter * 2 + 1] = 0.5;
  for (let j = 0; j < N; j++) {
    const th = (j / N) * tau;
    cosTable[j] = Math.cos(th);
    sinTable[j] = Math.sin(th);
    const u = 0.5 + 0.5 * cosTable[j];
    const v = 0.5 + 0.5 * sinTable[j];
    uvs[(botStart + j) * 2] = u;
    uvs[(botStart + j) * 2 + 1] = v;
    uvs[(topStart + j) * 2] = u;
    uvs[(topStart + j) * 2 + 1] = v;
  }

  const geo = new T.BufferGeometry();
  const posAttr = new T.Float32BufferAttribute(positions, 3);
  geo.setAttribute('position', posAttr);
  geo.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);

  const puddleMesh = new T.Mesh(geo, mat);
  puddleMesh.name = `${groupName}.disk`;
  markFluidDynamicMesh(puddleMesh);
  group.add(puddleMesh);

  // Fixed pool of watertight closed droplet meshes (IcosahedronGeometry = exact closed 2-manifold)
  const droplets = [];
  const dropGeo = new T.IcosahedronGeometry(1, 1);
  for (let i = 0; i < D; i++) {
    const dm = new T.Mesh(dropGeo, mat);
    dm.name = `${groupName}.drop.${i}`;
    markFluidDynamicMesh(dm);
    dm.scale.setScalar(0.0025);
    dm.position.set(0, surfaceY + 0.0025, 0);
    dm.visible = false;
    group.add(dm);
    droplets.push(dm);
  }

  function writeDisk(cx, yBase, cz, radiiSrc, thickness) {
    const arr = posAttr.array;
    const hCenter = Math.max(0.0018, thickness);
    const hRim = Math.max(0.0012, hCenter * 0.72);
    const srcLen = radiiSrc ? radiiSrc.length : 0;

    arr[botCenter * 3] = cx;
    arr[botCenter * 3 + 1] = yBase;
    arr[botCenter * 3 + 2] = cz;

    arr[topCenter * 3] = cx;
    arr[topCenter * 3 + 1] = yBase + hCenter;
    arr[topCenter * 3 + 2] = cz;

    for (let j = 0; j < N; j++) {
      let rj = 0.0035;
      if (srcLen > 0) {
        const f = (j / N) * srcLen;
        const i0 = Math.floor(f) % srcLen;
        const i1 = (i0 + 1) % srcLen;
        const frac = f - Math.floor(f);
        rj = Math.max(0.0025, radiiSrc[i0] + (radiiSrc[i1] - radiiSrc[i0]) * frac);
      }
      const cj = cosTable[j];
      const sj = sinTable[j];
      const bi = (botStart + j) * 3;
      arr[bi] = cx + rj * cj;
      arr[bi + 1] = yBase;
      arr[bi + 2] = cz + rj * sj;

      const rTop = rj * 0.94;
      const ti = (topStart + j) * 3;
      arr[ti] = cx + rTop * cj;
      arr[ti + 1] = yBase + hRim;
      arr[ti + 2] = cz + rTop * sj;
    }

    posAttr.needsUpdate = true;
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
  }

  function setState(puddleState) {
    if (!puddleState || !puddleState.active) {
      const yBase = puddleState && Number.isFinite(puddleState.surfaceY) ? puddleState.surfaceY : surfaceY;
      puddleMesh.visible = false;
      writeDisk(0, yBase, 0, null, 0.002);
      for (let i = 0; i < droplets.length; i++) {
        droplets[i].visible = false;
        droplets[i].scale.setScalar(0.0025);
        droplets[i].position.set(0, yBase + 0.0025, 0);
      }
      return;
    }

    const cx = puddleState.center ? puddleState.center[0] : 0;
    const yBase = Number.isFinite(puddleState.surfaceY) ? puddleState.surfaceY : surfaceY;
    const cz = puddleState.center ? puddleState.center[2] : 0;
    const thick = clamp(puddleState.currentThickness ?? puddleState.filmThickness ?? 0.003, 0.0018, 0.012);

    puddleMesh.visible = true;
    writeDisk(cx, yBase, cz, puddleState.radii, thick);

    const srcDrops = puddleState.droplets || [];
    for (let i = 0; i < droplets.length; i++) {
      const dm = droplets[i];
      const sd = i < srcDrops.length ? srcDrops[i] : null;
      if (sd && sd.active) {
        const r = Math.max(0.002, sd.radius ?? 0.003);
        dm.visible = true;
        dm.scale.setScalar(r);
        // Guarantee bottom of droplet sphere strictly >= surfaceY
        dm.position.set(sd.pos[0], Math.max(yBase + r, sd.pos[1]), sd.pos[2]);
      } else {
        dm.visible = false;
        dm.scale.setScalar(0.0025);
        dm.position.set(cx, yBase + 0.0025, cz);
      }
    }
  }

  writeDisk(0, surfaceY, 0, null, 0.002);
  puddleMesh.visible = false;

  group.userData.api = { setState };
  group.userData.puddleMesh = puddleMesh;
  group.userData.droplets = droplets;
  group.setState = setState;
  group.puddleMesh = puddleMesh;
  group.droplets = droplets;
  return group;
}

// ============================================================================
// 2. VESSEL PLACEMENT HELPERS
// ============================================================================

/**
 * Computes lowest stage Y of a vessel's circular base + top rim given its transform.
 */
function vesselLowestY(pos, quat, profile) {
  const up = V(0, 1, 0).applyQuaternion(quat);
  const sinTilt = Math.sqrt(Math.max(0, 1 - up.y * up.y));
  const rBase = profile.baseOuterRadius ?? profile.rBottom + 0.004;
  const rRim = profile.rimOuterRadius ?? profile.rTop + 0.004;
  const baseLow = pos.y - rBase * sinTilt;
  const rimCenterY = pos.y + up.y * profile.yMax;
  const rimLow = rimCenterY - rRim * sinTilt;
  return Math.min(baseLow, rimLow);
}

function defaultTableSurfaceY(figure, basePose) {
  const s = figure.dims.scale;
  const seated = basePose.hips.dy < figure.dims.hipStand * 0.82;
  return seated ? basePose.hips.dy + 0.21 * s : basePose.hips.dy + 0.06 * s;
}

function setVesselHeldTag(obj, held) {
  if (obj?.userData?.nx?.prop) obj.userData.nx.prop.held = Boolean(held);
}

function resolvePropAnchorGripLocal(vesselObj, profile) {
  if (vesselObj?.userData?.anchors?.grip) {
    const g = vesselObj.userData.anchors.grip;
    return [g.position.x, g.position.y, g.position.z];
  }
  return [0, profile.gripY ?? (profile.yMin + 0.5 * (profile.yMax - profile.yMin)), 0];
}

// Convert the contact from the action's unscaled upright frame to the
// prop's own frame. This keeps slip checks independent of the IK target.
function bindVessel(pose, hand, obj, point, yaw = 0) {
  if (!obj?.isObject3D || pose.hands[hand].hold !== 1) return;
  const localPoint = V(...point).applyAxisAngle(_yAxis, -yaw).divide(obj.scale).toArray();
  setPoseGrip(pose, hand, { obj, hand, anchor: obj, localPoint });
}

function vesselOrientation(quat, fit) {
  return fit?.handleYaw
    ? quat.clone().multiply(new T.Quaternion().setFromAxisAngle(_yAxis, fit.handleYaw)).toArray()
    : quat.toArray();
}

// ── Multi-hold & saucer-cradle cache (per figure, zero per-frame allocations) ─

const _drinkSwivelCache = new WeakMap();
const DRINK_SWIVELS = Object.freeze([-0.08, 0.04, 0.16, 0.28, 0.42, 0.56, 0.72, 0.88, 1.04]);
const _drArmPosture = {};
const _drWrist = { flex: 0, dev: 0, twist: 0, elbow: 0 };

function probeClearSwivel(figure, basePose, hand, targets, cacheKey) {
  let map = _drinkSwivelCache.get(figure);
  if (!map) { map = new Map(); _drinkSwivelCache.set(figure, map); }
  if (map.has(cacheKey)) return map.get(cacheKey);

  const before = figure.pose;
  const probe = clonePose(basePose);
  const outline = figure.garments ? bodyOutlineOf(figure) : null;
  let bestSw = basePose.hands[hand].swivel ?? 0;
  let bestScore = Infinity;

  const run = () => {
    if (outline) {
      figure.applyPose(probe);
      outline.update(null, { unpressed: true });
    }
    for (const sw of DRINK_SWIVELS) {
      let score = 0;
      for (const tg of targets) {
        const hs = probe.hands[hand];
        hs.pos = [tg.pos.x, tg.pos.y, tg.pos.z];
        hs.quat = tg.quat ? [tg.quat.x, tg.quat.y, tg.quat.z, tg.quat.w] : null;
        hs.hold = tg.quat ? 1 : 0;
        hs.swivel = sw;
        hs.roll = 0;
        hs.elbowCarry = 0;
        hs.shape = tg.shape;
        figure.applyPose(probe);
        readArmPosture(figure, hand, _drArmPosture);
        armAngles(figure, hand, _drWrist);
        const pen = outline ? armDepth(figure, hand, { outline, includeHand: true, skipUpdate: true }) : 0;
        const devDeg = Math.abs(_drWrist.dev) * (180 / pi);
        const flexDeg = Math.abs(_drWrist.flex) * (180 / pi);
        score += 8000 * pen;
        if (pen > 0.001) score += 160;
        if (devDeg > 55) score += 18 * (devDeg - 55);
        if (devDeg > 72) score += 120 * (devDeg - 72);
        if (flexDeg > 65) score += 8 * (flexDeg - 65);
        if (_drArmPosture.inside > 0) score += 1000 * _drArmPosture.inside;
        if (_drArmPosture.abduction > 55) score += 180 * (_drArmPosture.abduction - 55);
        if (_drArmPosture.flexion > 92) score += 8 * (_drArmPosture.flexion - 92);
        if (_drArmPosture.level > -0.04) score += 200 * (_drArmPosture.level + 0.04);
        if (_drArmPosture.drawnIn > ARM_POSTURE_LIMITS.drawnIn - 0.06) score += 200 * (_drArmPosture.drawnIn - (ARM_POSTURE_LIMITS.drawnIn - 0.06));
        if (_drArmPosture.drawnIn > ARM_POSTURE_LIMITS.drawnIn && _drArmPosture.goesOut > ARM_POSTURE_LIMITS.goesOut) score += 500;
        score += (figure.state.hands[hand].residual / 0.004) ** 2;
      }
      if (score < bestScore) { bestScore = score; bestSw = sw; }
    }
    if (before) figure.applyPose(before);
  };
  if (figure.garments?.rest) figure.garments.rest(run);
  else run();

  map.set(cacheKey, bestSw);
  return bestSw;
}

// ============================================================================
// 3. CHOREOGRAPHY 1: DRINK SEQUENCE (Rim-Pivot, 10 Phases, Seated/Standing)
// ============================================================================

const DRINK_PHASES = Object.freeze([
  { name: 'idle', a: 0.00, b: 0.05 },
  { name: 'reach', a: 0.05, b: 0.19 },
  { name: 'grasp', a: 0.19, b: 0.25 },
  { name: 'lift', a: 0.25, b: 0.34 },
  { name: 'transport', a: 0.34, b: 0.49 },
  { name: 'tilt_and_sip', a: 0.49, b: 0.67 },
  { name: 'swallow_settle', a: 0.67, b: 0.75 },
  { name: 'lower', a: 0.75, b: 0.87 },
  { name: 'rim_settle', a: 0.87, b: 0.94 },
  { name: 'release', a: 0.94, b: 1.00 },
]);

function drinkPhaseAt(u) {
  for (let i = 0; i < DRINK_PHASES.length; i++) {
    if (u < DRINK_PHASES[i].b || i === DRINK_PHASES.length - 1) return DRINK_PHASES[i].name;
  }
  return 'release';
}

/**
 * Pure side-effect-free drinking choreography evaluator.
 *
 * Works seated AND standing, left OR right hand, across `tumbler`, `mug`, `wine_glass`,
 * `bottle`, and `pitcher`. Implements the near-rim lip pivot with cervical
 * extension split (`thetaHead = min(0.35, 0.4 * thetaReq)`, `thetaVesselRel = thetaReq - thetaHead`),
 * strict >= 5 mm far-rim skull clearance, natural elbow-down swivel, progressive drain
 * strictly during `tilt_and_sip`, coupled `evalFluidSlosh`, swallow `chestLift`, and
 * non-penetrating rim-pivot table setdown (`evalSettleMotion`).
 *
 * Never mutates `basePose`. Returns `{ pose, props, fluidState, contacts }`.
 * Supply `volumeMl` and `sips: [18, 22, 15]` (millilitres), or `sipCount` and
 * `sipMl`, for a measured sequence. A named beverage supplies a default
 * sip size and cadence. Duration covers the entire action.
 */
export function poseDrinkSequence(figure, basePose, opts = {}) {
  opts = vesselOptions(opts);
  const s = figure.dims.scale;
  const hand = resolveHandIndex(opts.hand ?? 0);
  const side = hand ? 1 : -1;
  const presetKey = resolveVesselName(opts.preset ?? opts.vesselPreset ?? 'tumbler');
  const profile = resolveProfile(opts.profile ?? opts.fluidVisual?.profile ?? presetKey);
  const fluidKey = resolveFluidName(opts.fluid ?? opts.fluidVisual?.fluid ?? opts.fluidVisual?.slices?.fluid);
  const ergo = VESSEL_ERGONOMICS[presetKey] || VESSEL_ERGONOMICS.tumbler;

  const holdOpt = opts.hold ?? null;
  if (holdOpt !== null && !DRINK_HOLDS.includes(holdOpt)) {
    throw new RangeError(`poseDrinkSequence: unknown hold "${holdOpt}" (expected ${DRINK_HOLDS.join(', ')})`);
  }
  const saucerHand = Boolean(opts.saucerHand || holdOpt === 'saucer_two_hand');
  const resolvedHold = holdOpt ?? (saucerHand ? 'saucer_two_hand' : null);
  const holdFit = resolveDrinkHoldFit(figure, presetKey, profile, resolvedHold, hand, opts.vessel);
  const useFittedHold = Boolean(holdFit || resolvedHold);

  const plan = sipPlan(profile, opts);
  const duration = Math.max(0.5, opts.duration ?? DRINK_DURATION * (plan?.span ?? 1));
  const tStart = opts.tStart ?? 0;
  let u;
  let tSec;
  if (opts.u !== undefined && opts.u !== null) {
    u = clamp(opts.u, 0, 1);
    tSec = tStart + u * duration;
  } else {
    tSec = opts.t ?? 0;
    u = clamp((tSec - tStart) / duration, 0, 1);
  }

  const progress = u;
  const sip = plan?.sample(progress);
  if (sip) u = sip.u;
  const fillStart = clamp(opts.fillStart ?? opts.fill ?? 0.72, 0, 1);
  const sipAmount = clamp(opts.sipAmount ?? Math.min(0.24, fillStart * 0.4), 0, fillStart);
  const surfaceY = opts.surfaceY !== undefined ? opts.surfaceY : defaultTableSurfaceY(figure, basePose);
  const homePos = opts.homePos
    ? [opts.homePos[0], opts.homePos[1], opts.homePos[2]]
    : rootPoint(basePose.root, side * (useFittedHold ? 0.16 : 0.14) * s, surfaceY, (useFittedHold ? 0.36 : 0.34) * s);
  const vesselYaw = opts.vesselYaw !== undefined ? opts.vesselYaw : basePose.root.yaw;
  const gripLocal = opts.gripLocal
    ? opts.gripLocal
    : holdFit
      ? holdFit.gripLocal
      : resolvePropAnchorGripLocal(opts.vessel, profile);

  const rimY = profile.yMax;
  const rRim = profile.rimOuterRadius ?? profile.rTop + 0.004;
  const baseWidth = 2 * (profile.baseOuterRadius ?? profile.rBottom + 0.004);
  const nearRimLocal = V(0, rimY, -rRim);
  const farRimLocal = V(0, rimY, rRim);
  const gripLocalV = V(gripLocal[0], gripLocal[1], gripLocal[2]);

  // The pose and the slosh history must sample the same vessel trajectory.
  const evalVesselAtU = (uVal, step = null) => {
    const uc = clamp(uVal, 0, 1);
    const drainU = glide(0.515, 0.63, uc);
    const curFill = step?.fill ?? (fillStart - sipAmount * drainU);

    // Sip tilt bell inside tilt_and_sip [0.49, 0.67]
    const sipUp = glide(0.49, 0.565, uc);
    const sipDown = 1 - glide(0.585, 0.67, uc);
    const sipTiltEnv = step?.contact ?? (sipUp * sipDown);

    // Required vessel tilt depends on fill level (emptier glass requires deeper tilt)
    const thetaReqBase = opts.maxTilt !== undefined
      ? clamp(opts.maxTilt, 0.28, 1.05)
      : clamp(0.46 + (1 - curFill) * 0.38, 0.42, 0.88);
    const thetaReq = step?.tilt ?? (thetaReqBase * sipTiltEnv);

    // Critical cervical/vessel tilt split
    const thetaHead = Math.min(0.35, 0.4 * thetaReq);
    const thetaVesselRel = thetaReq - thetaHead;

    // Swallow settle nod & chest lift during swallow_settle [0.67, 0.75]
    const swallowEnv = step?.returning ? 0 : glide(0.67, 0.705, uc) * (1 - glide(0.715, 0.75, uc));
    const headPitchDelta = -thetaHead + 0.045 * swallowEnv;
    const spinePitchDelta = 0.025 * glide(0.25, 0.49, uc) * (1 - glide(0.75, 0.90, uc));

    // Evaluate head stage frame WITH updated cervical extension so lip anchor tracks the tilted head!
    const tmpPose = {
      root: basePose.root,
      hips: basePose.hips,
      spine: {
        pitch: (basePose.spine.pitch || 0) + spinePitchDelta,
        yaw: basePose.spine.yaw || 0,
        roll: basePose.spine.roll || 0,
      },
      head: {
        pitch: (basePose.head.pitch || 0) + headPitchDelta,
        yaw: basePose.head.yaw || 0,
        roll: basePose.head.roll || 0,
      },
      chestLift: (basePose.chestLift || 0) + 0.004 * s * swallowEnv,
      spineDistribution: null,
    };
    const headFrame = evalHeadStageFrame(figure, tmpPose);

    // Upright vessel orientation aligned with figure heading
    const qUpright = new T.Quaternion().setFromAxisAngle(_yAxis, vesselYaw);

    // Exact rim-pivoted vessel pose at the lower-lip anchor. The glass follows the head only as far as
    // the sip has begun, so the upright glass meets the lip without a turn.
    const lipClearance = 0.004;
    // A measured drink needs the brim angle in gravity coordinates, even
    // when the starting neck pose is inclined. Follow the head's yaw only.
    const pivot = step ? { ...headFrame, headQuat: new T.Quaternion().setFromAxisAngle(_yAxis,
      Math.atan2(headFrame.headForward.x, headFrame.headForward.z)) } : headFrame;
    const { basePos: sipBasePos, quat: qSipVessel } = pivotRimAtLip(pivot, {
      qUpright, follow: sipTiltEnv, tilt: step ? thetaReq : thetaVesselRel, rimY, rimRadius: rRim, gap: lipClearance,
    });

    // Upright lip-ready pose (u = 0.49 & u = 0.67 exact match!)
    const uprightLipFrame = evalHeadStageFrame(figure, {
      ...tmpPose,
      head: { ...basePose.head },
      chestLift: basePose.chestLift || 0,
    });
    const nearRimReady = uprightLipFrame.lipStage.clone().addScaledVector(uprightLipFrame.headForward, lipClearance);
    const readyBasePos = nearRimReady.clone().sub(nearRimLocal.clone().applyQuaternion(qUpright));

    // Lifted hover pose above table home
    const liftHeight = Math.min(0.11 * s, Math.max(0.055 * s, (readyBasePos.y - homePos[1]) * 0.32));
    const liftedPos = V(homePos[0], homePos[1] + liftHeight, homePos[2]);

    // Slightly lowered post-sip hold during swallow_settle
    const swallowHoldPos = readyBasePos
      .clone()
      .addScaledVector(uprightLipFrame.headForward, 0.045 * s)
      .add(V(0, -0.045 * s, 0));

    // Approach hover before rim-pivot settle
    const preSettlePos = V(homePos[0], homePos[1] + 0.075 * s, homePos[2]);

    let vPos = V(homePos[0], homePos[1], homePos[2]);
    let vQuat = qUpright.clone();
    let worldTiltPitch = 0; // positive = tilted toward drinker (-Z rim lower -> liquid rises at -Z)
    let worldTiltRoll = 0;

    if (uc <= 0.25) {
      // idle, reach, grasp: vessel rests untouched on table
      vPos.set(homePos[0], homePos[1], homePos[2]);
      vQuat.copy(qUpright);
    } else if (uc <= 0.34) {
      // lift: vertical smooth lift off table
      const w = glide(0.25, 0.34, uc);
      vPos.lerpVectors(V(homePos[0], homePos[1], homePos[2]), liftedPos, w);
      vQuat.copy(qUpright);
    } else if (uc <= 0.49) {
      // transport: curved arc from lifted table position to upright lip-ready pose
      const w = glide(0.34, 0.49, uc);
      vPos.lerpVectors(liftedPos, readyBasePos, w);
      vPos.y += 0.024 * s * Math.sin(pi * w);
      vPos.x += side * 0.015 * s * Math.sin(pi * w) * Math.cos(vesselYaw);
      vQuat.copy(qUpright);
    } else if (uc <= 0.67) {
      // tilt_and_sip: exact near-rim pivot!
      vPos.copy(sipBasePos);
      vQuat.copy(qSipVessel);
      worldTiltPitch = thetaReq;
    } else if (uc <= 0.75) {
      // swallow_settle: ease gently forward & slightly down from lip
      const w = glide(0.67, 0.75, uc);
      vPos.lerpVectors(readyBasePos, swallowHoldPos, w);
      vQuat.copy(qUpright);
    } else if (uc <= 0.87) {
      // lower: return smoothly to pre-settle hover above table
      const w = glide(0.75, 0.87, uc);
      vPos.lerpVectors(swallowHoldPos, preSettlePos, w);
      vPos.y += 0.016 * s * Math.sin(pi * w);
      vQuat.copy(qUpright);
    } else if (uc <= 0.94) {
      // rim_settle: non-penetrating rim-pivot table setdown via evalSettleMotion!
      const settle = evalSettleMotion(uc, {
        preset: presetKey === 'mug' ? 'ceramic' : 'ceramic',
        tStart: 0.87,
        tLand: 0.915,
        startPos: [preSettlePos.x, preSettlePos.y, preSettlePos.z],
        landPos: [homePos[0], homePos[1], homePos[2]],
        surfaceY,
        baseWidth,
      });
      vPos.set(settle.position[0], settle.position[1], settle.position[2]);
      const qRock = new T.Quaternion().setFromAxisAngle(_zAxis, settle.rockAngle);
      vQuat.copy(qUpright).multiply(qRock);
      worldTiltRoll = -settle.rockAngle;
    } else {
      // release: vessel resting stably at home
      vPos.set(homePos[0], homePos[1], homePos[2]);
      vQuat.copy(qUpright);
    }

    return {
      vPos,
      vQuat,
      curFill,
      thetaReq,
      thetaHead,
      thetaVesselRel,
      worldTiltPitch,
      worldTiltRoll,
      headPitchDelta,
      spinePitchDelta,
      swallowEnv,
      headFrame,
    };
  };

  // Evaluate current frame vessel & head kinematics
  const cur = evalVesselAtU(u, sip);
  const phase = sip?.returning ? 'return_to_lip' : drinkPhaseAt(u);

  // Coupled Duhamel fluid slosh driven by the analytical vessel trajectory
  const sloshMotionFn = (tauSec) => {
    const uTau = clamp((tauSec - tStart) / duration, 0, 1);
    const step = plan?.sample(uTau);
    return evalVesselAtU(step?.u ?? uTau, step).vPos;
  };

  const slosh = evalFluidSlosh(sloshMotionFn, tSec, {
    vessel: profile,
    fluid: fluidKey,
    fill: cur.curFill,
    damping: opts.damping,
    gravity: opts.gravity,
    taps: opts.sloshTaps,
  });

  // Transform world dynamic slosh into vessel-local yaw frame + combine with static vessel tilt
  const cy = Math.cos(vesselYaw);
  const sy = Math.sin(vesselYaw);
  const dynLocalTiltX = slosh.tiltX * cy - slosh.tiltZ * sy;
  const dynLocalTiltZ = slosh.tiltX * sy + slosh.tiltZ * cy;
  let fluidTiltX = cur.worldTiltPitch + dynLocalTiltX;
  let fluidTiltZ = cur.worldTiltRoll + dynLocalTiltZ;
  if (sip) {
    // Settle the free surface onto the drinking edge as the lips seal.
    // Elsewhere bound the wave by the available headroom so nothing is lost.
    const gain = (1 - sip.contact) / Math.hypot(1, slosh.tiltMag / 0.20);
    const up = V(-Math.tan(slosh.tiltZ * gain), 1, Math.tan(slosh.tiltX * gain))
      .applyQuaternion(cur.vQuat.clone().invert()).applyAxisAngle(_yAxis, -(holdFit?.handleYaw ?? 0));
    const flat = Math.hypot(up.x, up.z);
    const slope = Math.tan(Math.min(plan.brim(cur.curFill), Math.atan2(flat, up.y))) / Math.max(flat, 1e-12);
    fluidTiltX = Math.atan(up.z * slope);
    fluidTiltZ = -Math.atan(up.x * slope);
  }

  // Compute vessel landmarks in stage space
  const gripStage = gripLocalV.clone().applyQuaternion(cur.vQuat).add(cur.vPos);
  const nearRimStage = nearRimLocal.clone().applyQuaternion(cur.vQuat).add(cur.vPos);
  const farRimStage = farRimLocal.clone().applyQuaternion(cur.vQuat).add(cur.vPos);
  const minY = vesselLowestY(cur.vPos, cur.vQuat, profile);

  // Clone basePose (strictly never mutate basePose!)
  const pose = clonePose(basePose);
  pose.spine.pitch = (basePose.spine.pitch || 0) + cur.spinePitchDelta;
  pose.head.pitch = (basePose.head.pitch || 0) + cur.headPitchDelta;
  pose.chestLift = (basePose.chestLift || 0) + 0.004 * s * cur.swallowEnv;
  pose.spineDistribution = null;

  // Hand kinematics: curved reach -> grasp -> track vessel grip -> release back to rest
  const baseHand = basePose.hands[hand];
  const holdShape = holdFit ? holdFit.shape : (HAND_PRESETS[ergo.gripPreset] || HAND_PRESETS.cup_cradle);

  // Unit outward approach/retreat normal in stage XZ so reach & release never pass through the vessel.
  const qUpright = new T.Quaternion().setFromAxisAngle(_yAxis, vesselYaw);
  const outStageDir = V(gripLocalV.x, 0, gripLocalV.z);
  if (outStageDir.lengthSq() < 1e-6) outStageDir.set(side * 0.6, 0, 0.8);
  outStageDir.normalize().applyQuaternion(qUpright);

  let handPos;
  let handShape;
  let isGrasping = false;

  if (u <= 0.05) {
    handPos = baseHand.pos.slice();
    handShape = baseHand.shape;
  } else if (u < 0.19) {
    const reachU = (u - 0.05) / (0.19 - 0.05);
    const rc = evalCurvedReach(baseHand.pos, [gripStage.x, gripStage.y, gripStage.z], reachU, {
      scale: s,
      side: hand ? 'left' : 'right',
      arcLift: 0.045,
      arcBow: 0.022,
      objectWidth: 2 * profile.rTop,
    });
    handPos = rc.position.slice();
    if (holdFit) {
      const clearBell = Math.sin(pi * reachU);
      const outPush = (0.072 * s) * clearBell;
      handPos[0] += outStageDir.x * outPush;
      handPos[1] += (0.022 * s) * clearBell;
      handPos[2] += outStageDir.z * outPush;
      handShape = blendHandShape(baseHand.shape, holdShape, glide(0, 1, reachU));
    } else {
      const openW = clamp((rc.gripApertureRatio - 1.0) / 0.25, 0, 1);
      const closeW = glide(0.62, 1.0, reachU);
      handShape = reachHandShape(baseHand.shape, holdShape, { openW: openW * 0.9, closeW, u: reachU, seconds: 0.14 * DRINK_SECONDS });
    }
  } else if (u <= (holdFit ? 0.915 : 0.935)) {
    handPos = [gripStage.x, gripStage.y, gripStage.z];
    handShape = holdShape;
    isGrasping = true;
  } else {
    const relStart = holdFit ? 0.915 : 0.935;
    const relU = (u - relStart) / (1.0 - relStart);
    const rc = evalCurvedReach([gripStage.x, gripStage.y, gripStage.z], baseHand.pos, relU, {
      scale: s,
      side: hand ? 'left' : 'right',
      arcLift: 0.035,
      arcBow: 0.018,
    });
    handPos = rc.position.slice();
    if (holdFit) {
      const clearBell = Math.sin(pi * relU);
      if (holdFit.effective === 'handle_loop') {
        // Lift smoothly up and outward off the handle loop, clear of both the handle ring and cup body.
        const outDirX = rootPoint(basePose.root, side, 0, 0)[0] - basePose.root.x;
        const outDirZ = rootPoint(basePose.root, side, 0, 0)[2] - basePose.root.z;
        handPos[0] += outDirX * (0.068 * s * clearBell) + outStageDir.x * (0.035 * s * clearBell);
        handPos[1] += (0.088 * s) * clearBell;
        handPos[2] += outDirZ * (0.068 * s * clearBell) + outStageDir.z * (0.035 * s * clearBell);
      } else {
        const outPush = (0.092 * s) * clearBell;
        handPos[0] += outStageDir.x * outPush;
        handPos[1] += (0.048 * s) * clearBell;
        handPos[2] += outStageDir.z * outPush;
      }
      handShape = blendHandShape(holdShape, baseHand.shape, glide(0, 1, relU));
    } else {
      const openW = glide(0, 0.35, relU) * (1 - glide(0.55, 1.0, relU));
      handShape = reachHandShape(holdShape, baseHand.shape, { openW, closeW: glide(0.35, 1.0, relU), u: relU, seconds: 0.065 * DRINK_SECONDS, peak: 0.35 });
    }
  }

  const activeArmW = glide(0.05, 0.19, u) * (1 - glide(holdFit ? 0.915 : 0.935, 1.0, u));
  if (holdFit) {
    // Exact vessel-aligned hand quaternion with smooth hold ramp (zero wrist/hand flips) and
    // body-outline-cleared swivel across dressed shirt, jacket & overcoat figures.
    const qHand = cur.vQuat.clone().multiply(holdFit.qHandInVessel);
    const holdRamp = glide(0.05, 0.19, u) * (1 - glide(0.915, 1, u));
    const qHomeHand = qUpright.clone().multiply(holdFit.qHandInVessel);
    const homeGrip = gripLocalV.clone().applyQuaternion(qUpright).add(V(homePos[0], homePos[1], homePos[2]));
    const midProbe = evalVesselAtU(0.40);
    const midGrip = gripLocalV.clone().applyQuaternion(midProbe.vQuat).add(midProbe.vPos);
    const qMidHand = midProbe.vQuat.clone().multiply(holdFit.qHandInVessel);
    const lastSip = plan?.sample(1 - (1 - 0.62) / plan.span);
    const sipProbe = evalVesselAtU(lastSip?.u ?? 0.575, lastSip);
    const sipGrip = gripLocalV.clone().applyQuaternion(sipProbe.vQuat).add(sipProbe.vPos);
    const qSipHand = sipProbe.vQuat.clone().multiply(holdFit.qHandInVessel);
    const swKey = ['drink', presetKey, holdFit.effective, hand, ...homePos, vesselYaw, ...gripLocal, basePose.hips.dy, ...sipGrip.toArray()].join('|');
    const clearSw = probeClearSwivel(figure, basePose, hand, [
      { pos: homeGrip, quat: qHomeHand, shape: holdShape },
      { pos: midGrip, quat: qMidHand, shape: holdShape },
      { pos: sipGrip, quat: qSipHand, shape: holdShape },
    ], swKey);
    // Align unconstrained forearm roll toward mid-pronation so hold ramp transitions smoothly
    // without forearm twist spikes.
    const targetRoll = holdFit.effective === 'handle_loop' ? -0.45 : -1.05;
    const naturalRoll = lerp(baseHand.roll || 0, targetRoll, activeArmW);
    pose.hands[hand] = {
      ...baseHand,
      pos: handPos,
      quat: holdRamp > 1e-4 ? [qHand.x, qHand.y, qHand.z, qHand.w] : (baseHand.quat ? baseHand.quat.slice() : null),
      hold: holdRamp > 1e-4 ? holdRamp : (baseHand.hold || 0),
      swivel: lerp(baseHand.swivel ?? 0, clearSw, activeArmW),
      roll: naturalRoll,
      floor: opts.floor ?? baseHand.floor,
      shape: handShape,
    };
  } else {
    // Natural elbow-down swivel throughout all phases (swivel ~ -0.18 keeps elbow well below shoulder)
    const drinkSwivel = lerp(baseHand.swivel ?? -0.58, -0.18, activeArmW);
    const drinkRoll = lerp(baseHand.roll || 0, -0.35 - 0.45 * cur.worldTiltPitch, activeArmW);

    pose.hands[hand] = {
      ...baseHand,
      pos: handPos,
      quat: null,
      hold: 0,
      swivel: drinkSwivel,
      roll: drinkRoll,
      floor: opts.floor ?? baseHand.floor,
      shape: handShape,
    };
  }

  // Genuine second-hand saucer support (`saucerHand: true` or `hold: 'saucer_two_hand'`):
  // Off-hand cradles the saucer edge cleanly under the lifted cup/glass during sipping while
  // staying clear of the dressed chest and opposite forearm.
  let saucerPropState = null;
  let saucerContactState = null;
  if (saucerHand) {
    const otherHand = 1 - hand;
    const otherSide = -side;
    const offBase = basePose.hands[otherHand];
    let autoSaucerR = 0.056;
    let autoSaucerH = 0.0135;
    if (opts.saucer && opts.saucerRadius == null) {
      const sInfo = opts.saucer.userData?.info;
      if (Number.isFinite(sInfo?.saucerRadius)) {
        autoSaucerR = sInfo.saucerRadius;
      } else {
        const sBox = new T.Box3().setFromObject(opts.saucer);
        if (!sBox.isEmpty()) {
          const sz = new T.Vector3();
          sBox.getSize(sz);
          autoSaucerR = clamp(Math.max(sz.x, sz.z) * 0.5, 0.045, 0.095);
          autoSaucerH = clamp(sz.y, 0.008, 0.028);
        }
      }
    }
    const saucerR = opts.saucerRadius ?? autoSaucerR;
    const saucerRimY = opts.saucerHeight ?? autoSaucerH;
    const saucerWellY = opts.saucerWell ?? 0.0045;
    const qSaucer = new T.Quaternion().setFromAxisAngle(_yAxis, vesselYaw);
    const saucerHome = V(homePos[0], surfaceY - saucerWellY, homePos[2]);
    // Chest-level cradle height clear of dressed torso/overcoat and clear of the opposite forearm.
    const coatExtra = 0.048 * Math.max(0, (figure.build ?? 1) - 0.88);
    const saucerChest = rootPoint(
      basePose.root,
      otherSide * (0.155 + 0.03 * Math.max(0, (figure.build ?? 1) - 0.9)) * s,
      Math.max(surfaceY + 0.11 * s, (basePose.root.y || 0) + basePose.hips.dy + 0.255 * s),
      (0.39 + coatExtra) * s,
    );
    const saucerChestV = V(saucerChest[0], saucerChest[1], saucerChest[2]);
    const liftEnv = glide(0.26, 0.44, u) * (1 - glide(0.73, 0.87, u));
    const sPos = saucerHome.clone().lerp(saucerChestV, liftEnv);
    const offEngage = glide(0.05, 0.21, u) * (1 - glide(0.92, 0.995, u));
    const offArt = Boolean(figure.arms?.[otherHand]?.rig?.articulated);
    const saucerFit = offArt ? resolveSaucerCradleFit(figure, otherHand, saucerR, saucerRimY, saucerWellY) : null;
    const edgeLocalV = saucerFit
      ? V(saucerFit.edgeLocal[0], saucerFit.edgeLocal[1], saucerFit.edgeLocal[2])
      : V(otherSide * saucerR * 0.85, saucerRimY, -saucerR * 0.45);
    const edgeStage = edgeLocalV.clone().applyQuaternion(qSaucer).add(sPos);
    const qOffHand = saucerFit ? qSaucer.clone().multiply(saucerFit.qHandInSaucer) : null;
    const offShape = saucerFit ? saucerFit.shape : HAND_PRESETS.cup_cradle;

    const fwdDir = rootPoint(basePose.root, 0, 0, 1);
    const fwdX = fwdDir[0] - basePose.root.x;
    const fwdZ = fwdDir[2] - basePose.root.z;
    const latDir = rootPoint(basePose.root, otherSide, 0, 0);
    const latX = latDir[0] - basePose.root.x;
    const latZ = latDir[2] - basePose.root.z;

    let offPos;
    let offCurShape;
    if (u <= 0.05) {
      offPos = offBase.pos.slice();
      offCurShape = offBase.shape;
    } else if (u < 0.21) {
      const ru = (u - 0.05) / (0.21 - 0.05);
      const rc = evalCurvedReach(offBase.pos, [edgeStage.x, edgeStage.y, edgeStage.z], ru, {
        scale: s,
        side: otherHand ? 'left' : 'right',
        arcLift: 0.04,
        arcBow: 0.02,
      });
      const bow = Math.sin(pi * ru);
      offPos = [
        rc.position[0] + (fwdX * 0.12 + latX * 0.075) * s * bow,
        rc.position[1] + 0.015 * s * bow,
        rc.position[2] + (fwdZ * 0.12 + latZ * 0.075) * s * bow,
      ];
      offCurShape = blendHandShape(offBase.shape, offShape, glide(0, 1, ru));
    } else if (u <= 0.90) {
      offPos = [edgeStage.x, edgeStage.y, edgeStage.z];
      offCurShape = offShape;
    } else {
      const ru = (u - 0.90) / (1.0 - 0.90);
      const rc = evalCurvedReach([edgeStage.x, edgeStage.y, edgeStage.z], offBase.pos, ru, {
        scale: s,
        side: otherHand ? 'left' : 'right',
        arcLift: 0.03,
        arcBow: 0.015,
      });
      const bow = Math.sin(pi * ru);
      offPos = [
        rc.position[0] + (fwdX * 0.12 + latX * 0.075) * s * bow,
        rc.position[1] + 0.015 * s * bow,
        rc.position[2] + (fwdZ * 0.12 + latZ * 0.075) * s * bow,
      ];
      offCurShape = blendHandShape(offShape, offBase.shape, glide(0, 1, ru));
    }

    const offHomeEdge = edgeLocalV.clone().applyQuaternion(qSaucer).add(saucerHome);
    const offLiftEdge = edgeLocalV.clone().applyQuaternion(qSaucer).add(saucerChestV);
    const offSwKey = `saucer|${otherHand}|${Math.round(surfaceY * 100)}|${Math.round(basePose.hips.dy * 100)}`;
    const offSw = probeClearSwivel(figure, basePose, otherHand, [
      { pos: offHomeEdge, quat: qOffHand, shape: offShape },
      { pos: offLiftEdge, quat: qOffHand, shape: offShape },
    ], offSwKey);
    const offHold = qOffHand ? glide(0.08, 0.20, u) * (1 - glide(0.925, 0.99, u)) : 0;

    pose.hands[otherHand] = {
      ...offBase,
      pos: offPos,
      quat: offHold > 1e-4 && qOffHand ? [qOffHand.x, qOffHand.y, qOffHand.z, qOffHand.w] : (offBase.quat ? offBase.quat.slice() : null),
      hold: offHold > 1e-4 ? offHold : (offBase.hold || 0),
      swivel: lerp(offBase.swivel ?? 0, offSw, offEngage),
      roll: lerp(offBase.roll || 0, 0, offEngage),
      floor: opts.floor ?? offBase.floor,
      shape: offCurShape,
    };

    saucerPropState = {
      pos: [sPos.x, sPos.y, sPos.z],
      quat: [qSaucer.x, qSaucer.y, qSaucer.z, qSaucer.w],
      minY: sPos.y,
      held: liftEnv > 1e-3,
    };
    saucerContactState = {
      hand: otherHand,
      holding: u >= 0.21 && u <= 0.90,
      elevated: liftEnv > 0.05,
      gaps: saucerFit ? saucerFit.gaps : null,
    };
    if (saucerFit && saucerContactState.holding) bindVessel(pose, otherHand, opts.saucer, saucerFit.edgeLocal);
  }

  const isHeld = u > 0.25 && u < 0.915;
  const isSipping = u >= 0.49 && u <= 0.67;
  const rimToLipDist = nearRimStage.distanceTo(cur.headFrame.lipStage);
  const farRimSkullClearance = skullEllipsoidClearance([farRimStage.x, farRimStage.y, farRimStage.z], cur.headFrame);
  const nearRimSkullClearance = skullEllipsoidClearance([nearRimStage.x, nearRimStage.y, nearRimStage.z], cur.headFrame);

  if (holdFit && isGrasping) bindVessel(pose, hand, opts.vessel, gripLocal, holdFit.handleYaw);

  return {
    pose,
    props: {
      vessel: {
        pos: [cur.vPos.x, cur.vPos.y, cur.vPos.z],
        quat: vesselOrientation(cur.vQuat, holdFit),
        nearRim: [nearRimStage.x, nearRimStage.y, nearRimStage.z],
        farRim: [farRimStage.x, farRimStage.y, farRimStage.z],
        gripPos: [gripStage.x, gripStage.y, gripStage.z],
        minY,
        held: isHeld,
        preset: presetKey,
      },
      ...(saucerPropState ? { saucer: saucerPropState } : {}),
    },
    fluidState: {
      fill: cur.curFill,
      volumeMl: sip?.volume ?? cur.curFill * profile.capacityMl,
      ...(sip ? { fluid: fluidKey, capacityMl: plan.capacityMl, consumedMl: plan.start - sip.volume,
        sipIndex: sip.index, sipCount: plan.count, flowing: sip.flowing, flowRateMl: sip.rate / duration,
        time: tSec - tStart, duration } : {}),
      slosh,
      tiltX: fluidTiltX,
      tiltZ: fluidTiltZ,
      thetaHead: cur.thetaHead,
      thetaVesselRel: cur.thetaVesselRel,
      phase,
      u: progress,
    },
    contacts: {
      phase,
      hand,
      grasping: isGrasping,
      lipContact: isSipping,
      lipAnchor: [cur.headFrame.lipStage.x, cur.headFrame.lipStage.y, cur.headFrame.lipStage.z],
      rimToLipDist,
      farRimSkullClearance,
      nearRimSkullClearance,
      tableContact: !isHeld,
      surfaceY,
      ...(resolvedHold ? { hold: resolvedHold } : {}),
      ...(holdFit ? { effectiveHold: holdFit.effective, holdGaps: holdFit.gaps } : resolvedHold ? { holdGaps: null } : {}),
      ...(saucerContactState ? { saucerHand: saucerContactState } : {}),
    },
  };
}

function updateLiquid(visual, fill, tiltX, tiltZ, time) {
  if (visual.slices && typeof visual.setUp === 'function') {
    const up = V(-Math.tan(tiltZ), 1, Math.tan(tiltX)).normalize();
    visual.setUp(fill, up.x, up.y, up.z, time);
  } else {
    visual.setState({ fill, tiltX, tiltZ, time });
  }
}

/**
 * Applies `poseDrinkSequence` to `figure`, optional `opts.vessel` Three.js prop,
 * and optional `opts.fluidVisual` (or legacy `setLevel`).
 */
export function applyDrinkSequence(figure, basePose, opts = {}) {
  opts = vesselOptions(opts);
  const res = poseDrinkSequence(figure, basePose, opts);
  figure.applyPose(res.pose);
  const stage = figure.root.parent;

  if (opts.vessel?.isObject3D) {
    const v = res.props.vessel;
    setStageTransform(
      opts.vessel,
      stage,
      V(v.pos[0], v.pos[1], v.pos[2]),
      new T.Quaternion(v.quat[0], v.quat[1], v.quat[2], v.quat[3]),
    );
    setVesselHeldTag(opts.vessel, v.held);
  }
  if (opts.saucer?.isObject3D && res.props.saucer) {
    const sc = res.props.saucer;
    setStageTransform(
      opts.saucer,
      stage,
      V(sc.pos[0], sc.pos[1], sc.pos[2]),
      new T.Quaternion(sc.quat[0], sc.quat[1], sc.quat[2], sc.quat[3]),
    );
    setVesselHeldTag(opts.saucer, sc.held);
  }

  const fVis = opts.fluidVisual?.setState ? opts.fluidVisual : opts.vessel?.userData?.api;
  if (typeof fVis?.setState === 'function') {
    const { fill, tiltX, tiltZ, time } = res.fluidState;
    const elapsed = time ?? (opts.u != null ? res.fluidState.u * (opts.duration ?? DRINK_DURATION) : (opts.t ?? 0) - (opts.tStart ?? 0));
    if (opts.fluidVisual && opts.vessel?.userData?.liquid?.isMesh &&
        opts.vessel.userData.liquid !== fVis.mesh) opts.vessel.userData.liquid.visible = false;
    updateLiquid(fVis, fill, tiltX, tiltZ, elapsed);
  } else if (typeof opts.vessel?.userData?.api?.setLevel === 'function') {
    opts.vessel.userData.api.setLevel(res.fluidState.fill);
  }

  return res;
}

// ============================================================================
// 4. CHOREOGRAPHY 2: POUR DRINK (Bottle/Pitcher -> Glass + Stabilize Modes)
// ============================================================================

function pourPhaseAt(u) {
  if (u < 0.05) return 'idle';
  if (u < 0.18) return 'reach';
  if (u < 0.30) return 'lift_to_pour';
  if (u < 0.72) return 'pour';
  if (u < 0.84) return 'right_vessel';
  if (u < 0.93) return 'lower_settle';
  return 'release';
}

/**
 * Pure side-effect-free pouring choreography evaluator.
 *
 * Dominant hand lifts & tilts a bottle or pitcher above the target glass rim while the
 * non-dominant hand stabilizes via `stabilizeMode: 'hold_glass' | 'steady_base' | 'rest_table'`.
 * Couples `evalPourStream` directly from the tilted spout into the target glass inner rim
 * with exact `< 1e-9` volume conservation (`sourceVolume + inFlightVolume + targetVolume === totalVolume`).
 *
 * Never mutates `basePose`. Returns `{ pose, props, fluidState, contacts }`.
 */
export function posePourDrink(figure, basePose, opts = {}) {
  opts = pourOptions(opts);
  const s = figure.dims.scale;
  const hand = resolveHandIndex(opts.hand ?? 0);
  const otherHand = 1 - hand;
  const side = hand ? 1 : -1;
  const otherSide = -side;

  const sourcePreset = resolveVesselName(opts.sourcePreset ?? 'bottle');
  const targetPreset = resolveVesselName(opts.targetPreset ?? 'tumbler');
  const srcProfile = resolveProfile(opts.sourceProfile ?? opts.sourceFluidVisual?.profile ?? sourcePreset);
  const dstProfile = resolveProfile(opts.targetProfile ?? opts.targetFluidVisual?.profile ?? targetPreset);
  const fluidKey = resolveFluidName(opts.fluid ?? opts.sourceFluidVisual?.fluid ?? opts.sourceFluidVisual?.slices?.fluid ?? 'wine');
  const fluid = DRINK_FLUIDS[fluidKey];
  const { pourSkew: skew = 0, pourPulse: pulse = 0, splash = 1, density } = fluid;
  const stabilizeMode = opts.stabilizeMode ?? 'hold_glass';
  if (!['hold_glass', 'steady_base', 'rest_table'].includes(stabilizeMode)) {
    throw new RangeError(`Unknown stabilizeMode "${stabilizeMode}"`);
  }

  const uPourStart = 0.34;
  const uPourEnd = 0.66;
  const duration = Math.max(0.8, opts.duration ?? Math.max(5, (fluid.pourSeconds ?? 1.5) / (uPourEnd - uPourStart)));
  const tStart = opts.tStart ?? 0;
  let u;
  let tSec;
  if (opts.u !== undefined && opts.u !== null) {
    u = clamp(opts.u, 0, 1);
    tSec = tStart + u * duration;
  } else {
    tSec = opts.t ?? 0;
    u = clamp((tSec - tStart) / duration, 0, 1);
  }

  const surfaceY = opts.surfaceY !== undefined ? opts.surfaceY : defaultTableSurfaceY(figure, basePose);
  const yaw = basePose.root.yaw || 0;
  const sn = Math.sin(yaw);
  const cs = Math.cos(yaw);

  const srcHome = opts.sourceHomePos
    ? [opts.sourceHomePos[0], opts.sourceHomePos[1], opts.sourceHomePos[2]]
    : rootPoint(basePose.root, side * 0.21 * s, surfaceY, 0.34 * s);
  const dstHome = opts.targetHomePos
    ? [opts.targetHomePos[0], opts.targetHomePos[1], opts.targetHomePos[2]]
    : rootPoint(basePose.root, otherSide * 0.05 * s, surfaceY, 0.36 * s);

  const srcCap = (srcProfile.capacityMl ?? drinkProfile(srcProfile).capacityMl) * 1e-6;
  const dstCap = (dstProfile.capacityMl ?? drinkProfile(dstProfile).capacityMl) * 1e-6;
  const srcFillStart = clamp(opts.sourceFillStart ?? (opts.sourceFluidVisual?.initialVolumeMl != null
    ? opts.sourceFluidVisual.initialVolumeMl * 1e-6 / srcCap : 0.80));
  const dstFillStart = clamp(opts.targetFillStart ?? (opts.targetFluidVisual?.initialVolumeMl != null
    ? opts.targetFluidVisual.initialVolumeMl * 1e-6 / dstCap : 0.10));
  const vSrc0 = srcFillStart * srcCap;
  const vDst0 = dstFillStart * dstCap;
  const requestedPour = opts.pourVolume !== undefined
    ? opts.pourVolume
    : opts.pourVolumeMl !== undefined
      ? opts.pourVolumeMl * 1e-6
      : Math.min(1.4e-4, vSrc0 * 0.5, (dstCap - vDst0) * 0.85);
  const lip = srcProfile.spoutLocal;
  const source = lip && drinkProfile(srcProfile);
  const reserve = source ? source.heldAt(source.limit) * srcCap : 0;
  const vPour = clamp(requestedPour, 0, Math.max(0, Math.min(vSrc0 - reserve, dstCap - vDst0)));

  // Pour stream timing window inside `pour` phase [0.30, 0.72]
  const tPourStart = tStart + uPourStart * duration;
  const tPourEnd = tStart + uPourEnd * duration;
  const pourDuration = tPourEnd - tPourStart;

  // Target glass inner rim & pour geometry
  const dstRimY = dstHome[1] + dstProfile.yMax;
  const spoutHoverClearance = opts.pourHeight ?? 0.095; // ~9.5 cm above target glass rim
  const spoutOffsetLat = side * 0.032; // slight horizontal offset toward dominant hand side
  const spoutTargetPos = [
    dstHome[0] + spoutOffsetLat * cs,
    dstRimY + spoutHoverClearance,
    dstHome[2] - spoutOffsetLat * sn,
  ];

  // Aim at the middle fill level. Choose enough downward velocity for the
  // peak discharge to fit inside the spout throughout the pour.
  const g = opts.gravity ?? 9.81;
  const approxTargetLiquidY = dstHome[1] + vesselHeightForFill(dstProfile, clamp(dstFillStart + 0.5 * (vPour / dstCap), 0, 1));
  const dropH = Math.max(0.01, spoutTargetPos[1] - approxTargetLiquidY);
  const spoutRadius = opts.spoutRadius ?? srcProfile.spoutRadius ?? 0.006;
  const slopeBound = pourSlopeBound(skew, pulse);
  const peak = vPour * slopeBound / pourDuration;
  const down = peak / (pi * spoutRadius * spoutRadius);
  const tFlightAim = 2 * dropH / (down + Math.sqrt(down * down + 2 * g * dropH));
  const spoutVel = [
    (dstHome[0] - spoutTargetPos[0]) / tFlightAim,
    -down,
    (dstHome[2] - spoutTargetPos[2]) / tFlightAim,
  ];

  // Intersect the fixed trajectory with the rising free surface. Each
  // iteration recomputes the level from only the liquid that has landed.
  const flightAt = time => {
    let flight = tFlightAim;
    for (let i = 0; i < 12; i++) {
      const launch = (time - flight - tPourStart) / pourDuration;
      const fill = dstFillStart + vPour / dstCap * pourFraction(launch, skew, pulse);
      const drop = spoutTargetPos[1] - dstHome[1] - vesselHeightForFill(dstProfile, fill);
      const next = 2 * drop / (down + Math.sqrt(down * down + 2 * g * drop));
      if (Math.abs(next - flight) < 1e-12) return next;
      flight = next;
    }
    return flight;
  };
  const flight = flightAt(tSec);
  const targetY = spoutTargetPos[1] - flight * (down + 0.5 * g * flight);
  const pourStream = evalPourStream(spoutTargetPos, spoutVel, targetY, tSec, {
    tStart: tPourStart,
    tEnd: tPourEnd,
    volume: vPour,
    fluid,
    spoutRadius,
    gravity: g,
    samples: opts.streamSamples ?? 16,
  });

  // Exact conservation: sourceVolume + inFlightVolume + targetVolume === vSrc0 + vDst0 (< 1e-16 error!)
  const sourceVolume = vSrc0 - pourStream.volumeReleased;
  const inFlightVolume = pourStream.volumeInFlight;
  const targetVolume = vDst0 + pourStream.volumeArrived;
  const totalVolume = vSrc0 + vDst0;
  const sourceFill = clamp(sourceVolume / srcCap, 0, 1);
  const targetFill = clamp(targetVolume / dstCap, 0, 1);
  // The rising surface sweeps through the falling column. Its receipt rate
  // includes this displacement in addition to the flux at a fixed plane.
  const radius = vesselInnerRadiusAt(dstProfile, targetY - dstHome[1]);
  const crossing = pi * radius * radius * (down + g * flight);
  if (crossing > pourStream.arrivingRate) pourStream.arrivingRate /= 1 - pourStream.arrivingRate / crossing;

  // Source vessel tilt angle (tilts sideways toward target glass in figure's X-Y plane!)
  const pourTiltEnv = glide(0.28, 0.34, u) * (1 - glide(0.66, 0.74, u));
  // Increase the tilt as a carafe empties. Pivot around the pouring lip,
  // so the jet stays attached while the base and gripping hand rise.
  const maxPourTilt = opts.pourTilt ?? (source ? source.brim(sourceFill) : 1.08);
  const curTilt = maxPourTilt * pourTiltEnv;

  // Source vessel local spout & grip anchors
  const srcFit = resolveDrinkHoldFit(figure, sourcePreset, srcProfile, null, hand, opts.sourceVessel, 'pour');
  const srcYaw = lip ? (hand ? 0 : pi) : srcFit?.handleYaw ?? 0;
  const srcSpoutLocal = lip ? V(...lip).applyAxisAngle(_yAxis, srcYaw) : V(0, srcProfile.yMax, 0);
  const dstFit = stabilizeMode === 'rest_table' ? null : resolveDrinkHoldFit(figure, targetPreset, dstProfile,
    stabilizeMode === 'steady_base' && targetPreset === 'tumbler' ? 'base_cupped' : null, otherHand, opts.targetVessel, 'pour');
  const srcGripLocal = V(...(srcFit?.gripLocal ?? resolvePropAnchorGripLocal(opts.sourceVessel, srcProfile)));
  if (lip && !srcFit) srcGripLocal.applyAxisAngle(_yAxis, srcYaw);
  const qUpright = new T.Quaternion().setFromAxisAngle(_yAxis, yaw);

  // Tilt sideways toward the target glass:
  // If right hand (side = -1, vessel on -X side), tilting toward +X (glass) is negative Z rotation (-curTilt).
  // If left hand (side = +1, vessel on +X side), tilting toward -X (glass) is positive Z rotation (+curTilt).
  const tiltAxisZ = side * curTilt;
  const qPourQuat = qUpright.clone().multiply(new T.Quaternion().setFromAxisAngle(_zAxis, tiltAxisZ));
  const qFullPourQuat = qUpright.clone().multiply(new T.Quaternion().setFromAxisAngle(_zAxis, side * maxPourTilt));

  // Full-tilt pouring base position (spout lands strictly at spoutTargetPos while base stays well above table)
  const fullPourBasePos = V(spoutTargetPos[0], spoutTargetPos[1], spoutTargetPos[2]).sub(
    srcSpoutLocal.clone().applyQuaternion(qFullPourQuat),
  );
  // Upright hover position beside the glass before tilting into pour
  const uprightHoverPos = V(
    dstHome[0] + side * 0.14 * cs,
    Math.max(surfaceY + 0.08 * s, fullPourBasePos.y + 0.03),
    dstHome[2] - side * 0.14 * sn,
  );
  const preSettleHover = V(srcHome[0], surfaceY + 0.09 * s, srcHome[2]);

  let srcPos = V(srcHome[0], srcHome[1], srcHome[2]);
  let srcQuat = qUpright.clone();
  if (u <= 0.18) {
    srcPos.set(srcHome[0], srcHome[1], srcHome[2]);
    srcQuat.copy(qUpright);
  } else if (u <= 0.28) {
    const w = glide(0.18, 0.28, u);
    srcPos.lerpVectors(V(srcHome[0], srcHome[1], srcHome[2]), uprightHoverPos, w);
    srcPos.y += 0.035 * s * Math.sin(pi * w);
    srcQuat.copy(qUpright);
  } else if (u <= 0.74) {
    // Smoothly tilt from uprightHoverPos into fullPourBasePos (spout locked to spoutTargetPos over [0.34, 0.66])
    srcPos.lerpVectors(uprightHoverPos, fullPourBasePos, pourTiltEnv);
    srcQuat.copy(qPourQuat);
  } else if (u <= 0.84) {
    const w = glide(0.74, 0.84, u);
    srcPos.lerpVectors(uprightHoverPos, preSettleHover, w);
    srcPos.y += 0.02 * s * Math.sin(pi * w);
    srcQuat.copy(qUpright);
  } else if (u <= 0.93) {
    const settle = evalSettleMotion(u, {
      preset: 'ceramic',
      tStart: 0.84,
      tLand: 0.90,
      startPos: [preSettleHover.x, preSettleHover.y, preSettleHover.z],
      landPos: [srcHome[0], srcHome[1], srcHome[2]],
      surfaceY,
      baseWidth: 2 * (srcProfile.baseOuterRadius ?? srcProfile.rBottom + 0.004),
    });
    srcPos.set(settle.position[0], settle.position[1], settle.position[2]);
    srcQuat.copy(qUpright).multiply(new T.Quaternion().setFromAxisAngle(_zAxis, settle.rockAngle));
  } else {
    srcPos.set(srcHome[0], srcHome[1], srcHome[2]);
    srcQuat.copy(qUpright);
  }

  // Enforce non-penetrating table clearance across all carried phases
  const curLowY = vesselLowestY(srcPos, srcQuat, srcProfile);
  if (curLowY < surfaceY) {
    srcPos.y += surfaceY - curLowY;
  }

  const liveSpoutPos = srcSpoutLocal.clone().applyQuaternion(srcQuat).add(srcPos);
  const srcGripStage = srcGripLocal.clone().applyQuaternion(srcQuat).add(srcPos);

  // Drive the receiving mode with a small equivalent displacement along
  // the pour axis, saturating at 0.24 mm for a 100 mL/s mean discharge.
  const ripplePosition = [...dstHome];
  const amplitude = 0.00024 * Math.min(1, vPour / pourDuration / 1e-4) * splash / slopeBound;
  const targetSlosh = evalFluidSlosh(
    tauSec => {
      const launch = (tauSec - flightAt(tauSec) - tPourStart) / pourDuration;
      const ripple = amplitude * pourSlope(launch, skew, pulse) * Math.sin(24 * (tauSec - tPourStart));
      ripplePosition[0] = dstHome[0] - side * cs * ripple;
      ripplePosition[2] = dstHome[2] + side * sn * ripple;
      return ripplePosition;
    },
    tSec,
    { vessel: dstProfile, fluid: fluidKey, fill: targetFill, gravity: g, taps: opts.sloshTaps ?? 140 },
  );

  // Build pure pose without mutating basePose
  const pose = clonePose(basePose);
  const activeW = glide(0.05, 0.18, u) * (1 - glide(0.92, 1.0, u));
  pose.head.pitch = (basePose.head.pitch || 0) + 0.16 * activeW;
  pose.spine.pitch = (basePose.spine.pitch || 0) + 0.045 * activeW;
  pose.spineDistribution = null;

  // Dominant hand drives the bottle/pitcher grip
  const domBase = basePose.hands[hand];
  const sourceShape = srcFit?.shape ?? HAND_PRESETS.handle_grip;
  let domPos;
  let domShape;
  if (u <= 0.05) {
    domPos = domBase.pos.slice();
    domShape = domBase.shape;
  } else if (u < 0.18) {
    const ru = (u - 0.05) / (0.18 - 0.05);
    const rc = evalCurvedReach(domBase.pos, [srcGripStage.x, srcGripStage.y, srcGripStage.z], ru, {
      scale: s,
      side: hand ? 'left' : 'right',
      arcLift: 0.045,
      arcBow: 0.02,
    });
    domPos = rc.position.slice();
    domShape = reachHandShape(domBase.shape, sourceShape, { openW: 0, closeW: glide(0.55, 1.0, ru), u: ru, seconds: 0.13 * duration });
  } else if (u <= 0.92) {
    domPos = [srcGripStage.x, srcGripStage.y, srcGripStage.z];
    domShape = sourceShape;
  } else {
    const ru = (u - 0.92) / (1.0 - 0.92);
    const rc = evalCurvedReach([srcGripStage.x, srcGripStage.y, srcGripStage.z], domBase.pos, ru, {
      scale: s,
      side: hand ? 'left' : 'right',
      arcLift: 0.035,
      arcBow: 0.015,
    });
    domPos = rc.position.slice();
    domShape = reachHandShape(sourceShape, domBase.shape, { openW: 0, closeW: glide(0.25, 1.0, ru), u: ru, seconds: 0.08 * duration, peak: 0.4 });
  }

  pose.hands[hand] = {
    ...domBase,
    pos: domPos,
    quat: srcFit && activeW ? srcQuat.clone().multiply(srcFit.qHandInVessel).toArray() : null,
    hold: srcFit ? activeW : 0,
    swivel: lerp(domBase.swivel ?? -0.58, -0.18, activeW),
    roll: lerp(domBase.roll || 0, -0.25 - 0.65 * curTilt, activeW),
    floor: opts.floor ?? domBase.floor,
    shape: domShape,
  };

  // Non-dominant hand stabilization mode: 'hold_glass' | 'steady_base' | 'rest_table'
  const offBase = basePose.hands[otherHand];
  const offEngage = glide(0.10, 0.24, u) * (1 - glide(0.82, 0.96, u));
  let offTarget;
  let offShape;
  if (dstFit) {
    offTarget = V(...dstFit.gripLocal).applyQuaternion(qUpright).add(V(...dstHome)).toArray();
    offShape = blendHandShape(offBase.shape, dstFit.shape, offEngage);
  } else if (stabilizeMode === 'hold_glass') {
    const dstGripY = dstHome[1] + (dstProfile.gripY ?? 0.042);
    const sideOff = otherSide * (dstProfile.rTop + 0.004);
    offTarget = [dstHome[0] + sideOff * cs, dstGripY, dstHome[2] - sideOff * sn];
    offShape = blendHandShape(offBase.shape, HAND_PRESETS.cup_cradle, offEngage);
  } else if (stabilizeMode === 'steady_base') {
    const sideOff = otherSide * (dstProfile.baseOuterRadius + 0.025);
    offTarget = [dstHome[0] + sideOff * cs, surfaceY + 0.022 * s, dstHome[2] - sideOff * sn];
    offShape = blendHandShape(offBase.shape, HAND_PRESETS.rest_flat, offEngage);
  } else {
    // 'rest_table'
    offTarget = rootPoint(basePose.root, otherSide * 0.21 * s, surfaceY + 0.02 * s, 0.28 * s);
    offShape = blendHandShape(offBase.shape, HAND_PRESETS.rest_flat, offEngage);
  }

  const offPos = [
    lerp(offBase.pos[0], offTarget[0], offEngage),
    lerp(offBase.pos[1], offTarget[1], offEngage) + 0.02 * s * Math.sin(pi * offEngage),
    lerp(offBase.pos[2], offTarget[2], offEngage),
  ];

  // The glass stays on the table. Choose the supporting elbow once for
  // its fitted grasp, then ease into that swivel along with the fingers.
  const targetQuat = dstFit && qUpright.clone().multiply(dstFit.qHandInVessel);
  const supportSwivel = dstFit ? probeClearSwivel(figure, basePose, otherHand, [
    { pos: V(...offTarget), quat: targetQuat, shape: dstFit.shape },
  ], `pour|${otherHand}|${targetPreset}|${stabilizeMode}|${offTarget}|${targetQuat.toArray()}|${basePose.hips.dy}`) : -0.22;
  pose.hands[otherHand] = {
    ...offBase,
    pos: offPos,
    quat: targetQuat && offEngage ? targetQuat.toArray() : null,
    hold: dstFit ? offEngage : 0,
    swivel: lerp(offBase.swivel ?? -0.58, supportSwivel, offEngage),
    roll: lerp(offBase.roll || 0, stabilizeMode === 'hold_glass' ? -0.35 : 0, offEngage),
    floor: opts.floor ?? offBase.floor,
    shape: offShape,
  };

  if (srcFit) bindVessel(pose, hand, opts.sourceVessel, srcFit.gripLocal, srcFit.handleYaw);
  if (dstFit) bindVessel(pose, otherHand, opts.targetVessel, dstFit.gripLocal, dstFit.handleYaw);
  const impactDistFromRimCenter = Math.hypot(
    pourStream.impactPoint[0] - dstHome[0],
    pourStream.impactPoint[2] - dstHome[2],
  );
  const srcMinY = vesselLowestY(srcPos, srcQuat, srcProfile);

  return {
    pose,
    props: {
      source: {
        pos: [srcPos.x, srcPos.y, srcPos.z],
        quat: vesselOrientation(srcQuat, { handleYaw: srcYaw }),
        spoutPos: [liveSpoutPos.x, liveSpoutPos.y, liveSpoutPos.z],
        gripPos: [srcGripStage.x, srcGripStage.y, srcGripStage.z],
        minY: srcMinY,
        held: u > 0.18 && u < 0.90,
        preset: sourcePreset,
      },
      target: {
        pos: [dstHome[0], dstHome[1], dstHome[2]],
        quat: vesselOrientation(qUpright, dstFit),
        ...(dstFit ? { gripPos: offTarget } : {}),
        rimCenter: [dstHome[0], dstRimY, dstHome[2]],
        minY: dstHome[1],
        held: false,
        preset: targetPreset,
      },
    },
    fluidState: {
      fluid: fluidKey,
      time: tSec - tStart,
      duration,
      sourceFill,
      targetFill,
      sourceVolume,
      inFlightVolume,
      targetVolume,
      totalVolume,
      sourceMass: sourceVolume * density,
      inFlightMass: inFlightVolume * density,
      targetMass: targetVolume * density,
      totalMass: totalVolume * density,
      pourStream,
      sourceTiltZ: lip ? -tiltAxisZ * Math.cos(srcYaw) : -tiltAxisZ,
      targetSlosh,
      phase: pourPhaseAt(u),
      u,
    },
    contacts: {
      phase: pourPhaseAt(u),
      dominantHand: hand,
      stabilizeHand: otherHand,
      stabilizeMode,
      sourceHold: srcFit?.effective ?? null,
      targetHold: dstFit?.effective ?? null,
      streamActive: pourStream.active,
      impactInsideRim: impactDistFromRimCenter < dstProfile.rTop - 0.002,
      impactDistFromRimCenter,
      surfaceY,
    },
  };
}

/**
 * Applies `posePourDrink` to `figure`, optional `sourceVessel`, `targetVessel`,
 * `sourceFluidVisual`, `targetFluidVisual`, and `pourStreamMesh`.
 */
export function applyPourDrink(figure, basePose, opts = {}) {
  opts = pourOptions(opts);
  const res = posePourDrink(figure, basePose, opts);
  figure.applyPose(res.pose);
  const stage = figure.root.parent;

  if (opts.sourceVessel?.isObject3D) {
    const sv = res.props.source;
    setStageTransform(
      opts.sourceVessel,
      stage,
      V(sv.pos[0], sv.pos[1], sv.pos[2]),
      new T.Quaternion(sv.quat[0], sv.quat[1], sv.quat[2], sv.quat[3]),
    );
    setVesselHeldTag(opts.sourceVessel, sv.held);
  }
  if (opts.targetVessel?.isObject3D) {
    const tv = res.props.target;
    setStageTransform(
      opts.targetVessel,
      stage,
      V(tv.pos[0], tv.pos[1], tv.pos[2]),
      new T.Quaternion(tv.quat[0], tv.quat[1], tv.quat[2], tv.quat[3]),
    );
    setVesselHeldTag(opts.targetVessel, tv.held);
  }
  if (opts.sourceFluidVisual && typeof opts.sourceFluidVisual.setState === 'function') {
    const { sourceFill, sourceTiltZ, time } = res.fluidState;
    updateLiquid(opts.sourceFluidVisual, sourceFill, 0, sourceTiltZ, time);
  }
  if (opts.targetFluidVisual && typeof opts.targetFluidVisual.setState === 'function') {
    const { targetFill, targetSlosh, time } = res.fluidState;
    updateLiquid(opts.targetFluidVisual, targetFill, targetSlosh.tiltX, targetSlosh.tiltZ, time);
  } else if (typeof opts.targetVessel?.userData?.api?.setLevel === 'function') {
    opts.targetVessel.userData.api.setLevel(res.fluidState.targetFill);
  }
  if (opts.pourStreamMesh && typeof opts.pourStreamMesh.setState === 'function') {
    opts.pourStreamMesh.setState(res.fluidState.pourStream);
  }
  return res;
}

// ============================================================================
// 5. CHOREOGRAPHY 3: SPILL REACTION ('bump_tip' | 'over_tilt')
// ============================================================================

function spillPhaseAt(u) {
  if (u < 0.14) return 'approach';
  if (u < 0.30) return 'tip_spill';
  if (u < 0.44) return 'startle_recoil';
  return 'gaze_recover';
}

/**
 * Pure side-effect-free accidental spill & startle choreography evaluator.
 *
 * Supports `mode: 'bump_tip' | 'over_tilt'`:
 * - Tips or over-tilts the vessel past `spillAngle`
 * - Triggers `evalSpillPuddle` conserving total fluid volume (`< 1e-9`)
 * - After human reaction latency (~0.14 s), snaps the hand upward & backward in a startle
 *   pullback, directs head gaze downward (`head.pitch > +0.15`), and applies subtle backward
 *   torso recoil (`spine.pitch < 0`).
 *
 * Never mutates `basePose`. Returns `{ pose, props, fluidState, contacts }`.
 */
export function poseSpillReaction(figure, basePose, opts = {}) {
  opts = vesselOptions(opts);
  const s = figure.dims.scale;
  const hand = resolveHandIndex(opts.hand ?? 0);
  const side = hand ? 1 : -1;
  const mode = opts.mode ?? 'bump_tip';
  if (mode !== 'bump_tip' && mode !== 'over_tilt') {
    throw new RangeError(`Unknown spill reaction mode "${mode}" (expected 'bump_tip' or 'over_tilt')`);
  }

  const presetKey = resolveVesselName(opts.preset ?? 'tumbler');
  const profile = resolveProfile(opts.profile ?? opts.fluidVisual?.profile ?? presetKey);
  const fluidKey = resolveFluidName(opts.fluid ?? opts.fluidVisual?.fluid ?? opts.fluidVisual?.slices?.fluid ?? 'wine');

  const duration = Math.max(0.8, opts.duration ?? 3.6);
  const tStart = opts.tStart ?? 0;
  let u;
  let tSec;
  if (opts.u !== undefined && opts.u !== null) {
    u = clamp(opts.u, 0, 1);
    tSec = tStart + u * duration;
  } else {
    tSec = opts.t ?? 0;
    u = clamp((tSec - tStart) / duration, 0, 1);
  }

  const surfaceY = opts.surfaceY !== undefined ? opts.surfaceY : defaultTableSurfaceY(figure, basePose);
  const yaw = basePose.root.yaw || 0;
  const sn = Math.sin(yaw);
  const cs = Math.cos(yaw);

  const homePos = opts.homePos
    ? [opts.homePos[0], opts.homePos[1], opts.homePos[2]]
    : rootPoint(basePose.root, side * 0.13 * s, surfaceY, 0.35 * s);

  const capacity = profile.capacityMl * 1e-6;
  const initial = opts.fluidVisual?.initialVolumeMl;
  const fillStart = clamp(opts.fillStart ?? (initial == null ? 0.72 : initial / profile.capacityMl), 0, 1);
  const initialVolume = fillStart * capacity;
  const spillFraction = clamp(opts.spillFraction ?? (mode === 'bump_tip' ? 0.78 : 0.45), 0.1, 0.95);
  const section = drinkProfile(profile);
  const spillAngle = section.brim(fillStart);
  const bumped = mode === 'bump_tip';
  const maxTip = bumped ? Math.max(1.42, spillAngle) :
    Math.min(section.limit, Math.max(1.15, section.brim(fillStart * (1 - spillFraction))));
  const available = Math.max(0, fillStart - section.heldAt(maxTip)) * capacity;
  const maxSpillVolume = Math.min(initialVolume * spillFraction, available);

  // The first drop leaves when this fill reaches this rim. Use the same
  // clock as the tip animation. End the flow before the hand turns back.
  const uBump = 0.16;
  const uTipFull = bumped ? 0.32 : 0.28;
  let lo = uBump, hi = uTipFull;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (maxTip * glide(uBump, uTipFull, mid) < spillAngle) lo = mid;
    else hi = mid;
  }
  const tSpillOnset = tStart + hi * duration;
  const tSpillEnd = tStart + (bumped ? 0.62 : 0.40) * duration;
  const reactionLatency = opts.reactionLatency ?? 0.14;
  const tReactionStart = tSpillOnset + reactionLatency;
  const spillFit = mode === 'over_tilt' ? resolveDrinkHoldFit(figure, presetKey, profile, null, hand, opts.vessel, 'spill') : null;
  const gripWeight = glide(0.02, uBump, u) * (1 - glide(0.72, 0.86, u));
  const pullW = glide(tReactionStart, tReactionStart + 0.20, tSec);

  const qUpright = new T.Quaternion().setFromAxisAngle(_yAxis, yaw);
  const rRim = profile.rimOuterRadius ?? profile.rTop + 0.004;

  let tipAngle = 0;
  let vPos = V(homePos[0], homePos[1], homePos[2]);
  let vQuat = qUpright.clone();
  // The patch belongs to the tabletop, even after the wrist recoils.
  const offset = rRim * Math.cos(spillAngle) + profile.yMax * Math.sin(spillAngle);
  const firstTip = spillAngle / maxTip;
  const distance = offset + (bumped ? (0.04 + 0.045 * firstTip) * firstTip : 0);
  const puddleCenter = [homePos[0] + distance * (bumped ? sn : side * cs), surfaceY,
    homePos[2] + distance * (bumped ? cs : -side * sn)];

  if (mode === 'bump_tip') {
    // Tips forward (+Z local = away from figure) past spillAngle onto its side on the table
    const tipProg = glide(uBump, uTipFull, u);
    tipAngle = maxTip * tipProg;
    // Tip forward (+X rotation pitches +Y toward +Z)
    vQuat.copy(qUpright).multiply(new T.Quaternion().setFromAxisAngle(_xAxis, tipAngle));

    // Pivot cleanly about the front base rim so lowest point NEVER penetrates surfaceY
    const fwdShift = (0.04 + 0.045 * tipProg) * tipProg;
    vPos.set(homePos[0] + fwdShift * sn, homePos[1], homePos[2] + fwdShift * cs);
    const lowY = vesselLowestY(vPos, vQuat, profile);
    if (lowY < surfaceY) {
      vPos.y += surfaceY - lowY;
    }
  } else {
    // 'over_tilt': hand lifts glass slightly and over-tilts sideways past spillAngle before recoiling upright
    const liftW = glide(spillFit ? uBump : 0.06, spillFit ? 0.24 : 0.18, u) * (1 - glide(0.52, 0.72, u));
    const overTiltEnv = glide(0.16, 0.28, u) * (1 - glide(0.40, 0.56, u));
    tipAngle = maxTip * overTiltEnv;
    vQuat.copy(qUpright).multiply(new T.Quaternion().setFromAxisAngle(_zAxis, -side * tipAngle));
    vPos.set(homePos[0], homePos[1] + 0.095 * s * liftW, homePos[2]);
    if (spillFit) {
      // Recoil with the glass, then put it down before opening the fingers.
      const recoil = pullW * (1 - glide(0.5, 0.68, u)) * s;
      vPos.x -= 0.12 * sn * recoil;
      vPos.y += 0.06 * recoil;
      vPos.z -= 0.12 * cs * recoil;
    }
    const lowY = vesselLowestY(vPos, vQuat, profile);
    if (lowY < surfaceY) vPos.y += surfaceY - lowY;
  }

  // Evaluate puddle with exact conserved volume: vesselVolume + spilledVolume === initialVolume!
  const puddle = evalSpillPuddle(
    { totalVolume: maxSpillVolume, tStart: tSpillOnset, tEnd: tSpillEnd },
    tSec,
    {
      fluid: fluidKey,
      surfaceY,
      center: puddleCenter,
      seed: opts.seed ?? 1729,
      lobeSamples: opts.lobeSamples ?? 72,
      dropletCount: opts.dropletCount ?? 12,
    },
  );

  const spilledVolume = puddle.volume;
  const vesselVolume = initialVolume - spilledVolume;
  const fill = clamp(vesselVolume / capacity, 0, 1);

  const slosh = evalFluidSlosh(
    () => ({
      x: vPos.x,
      y: vPos.y,
      z: vPos.z,
      tiltX: mode === 'bump_tip' ? -tipAngle : 0,
      tiltZ: mode === 'over_tilt' ? side * tipAngle : 0,
    }),
    tSec,
    { vessel: profile, fluid: fluidKey, fill, taps: 140 },
  );

  // Startle reaction envelope AFTER human visual/tactile latency
  const startleRise = glide(tReactionStart, tReactionStart + 0.22, tSec);
  const recover = glide(0.58, 1, u);
  const startleEnv = startleRise * (1 - recover);

  // Build pure pose without mutating basePose
  const pose = clonePose(basePose);
  // Downward head gaze onto spill (head.pitch > +0.15 during reaction!)
  pose.head.pitch = (basePose.head.pitch || 0) + 0.34 * startleEnv;
  // Slight backward torso recoil (spine.pitch < 0 away from spill!)
  pose.spine.pitch = (basePose.spine.pitch || 0) - 0.11 * startleEnv;
  pose.chestLift = (basePose.chestLift || 0) + 0.005 * s * glide(tReactionStart, tReactionStart + 0.16, tSec)
    * (1 - glide(tReactionStart + 0.45, tReactionStart + 0.9, tSec)) * (1 - recover);
  pose.spineDistribution = null;

  // Dominant hand: clips/holds vessel -> rapid startle pullback UPWARD (+Y) and BACKWARD (-Z local)!
  const domBase = basePose.hands[hand];
  const bumpPoint = [
    homePos[0] + side * 0.03 * cs,
    homePos[1] + (profile.gripY ?? 0.045),
    homePos[2] - side * 0.03 * sn,
  ];
  const recoilTarget = rootPoint(
    basePose.root,
    side * 0.23 * s,
    surfaceY + 0.22 * s,
    0.16 * s,
  );

  let handPos;
  let handShape;
  if (spillFit) {
    const grip = V(...spillFit.gripLocal).applyQuaternion(vQuat).add(vPos);
    // Ease outward before lowering the open hand back to its idle position.
    const travel = u > 0.72 ? 1 - evalCosCruise((u - 0.72) / 0.28, 0.2) : gripWeight;
    const bend = s * Math.sin(pi * travel);
    handPos = V(...domBase.pos).lerp(grip, travel).toArray();
    handPos[0] += side * 0.06 * cs * bend;
    handPos[1] += 0.05 * bend;
    handPos[2] -= side * 0.06 * sn * bend;
    const open = u > 0.72 ? blendHandShape(HAND_PRESETS.open_gesture, domBase.shape, recover) : domBase.shape;
    handShape = blendHandShape(open, spillFit.shape, gripWeight);
  } else if (tSec < tReactionStart) {
    const appW = glide(0.02, uBump, u);
    const gripWorld = V(0, profile.gripY ?? 0.045, 0).applyQuaternion(vQuat).add(vPos);
    const targetPt = mode === 'over_tilt' ? [gripWorld.x, gripWorld.y, gripWorld.z] : bumpPoint;
    handPos = [
      lerp(domBase.pos[0], targetPt[0], appW),
      lerp(domBase.pos[1], targetPt[1], appW) + 0.02 * s * Math.sin(pi * appW),
      lerp(domBase.pos[2], targetPt[2], appW),
    ];
    handShape = blendHandShape(domBase.shape, mode === 'over_tilt' ? HAND_PRESETS.cup_cradle : HAND_PRESETS.open_gesture, appW);
  } else {
    const startPt = mode === 'over_tilt'
      ? V(0, profile.gripY ?? 0.045, 0).applyQuaternion(vQuat).add(vPos).toArray()
      : bumpPoint;
    handPos = [
      lerp(startPt[0], recoilTarget[0], pullW),
      lerp(startPt[1], recoilTarget[1], pullW),
      lerp(startPt[2], recoilTarget[2], pullW),
    ];
    handShape = mode === 'bump_tip' ? HAND_PRESETS.open_gesture
      : blendHandShape(HAND_PRESETS.cup_cradle, HAND_PRESETS.open_gesture, pullW);
    for (let i = 0; i < 3; i++) handPos[i] = lerp(handPos[i], domBase.pos[i], recover);
    handShape = blendHandShape(handShape, domBase.shape, recover);
  }

  pose.hands[hand] = {
    ...domBase,
    pos: handPos,
    quat: spillFit && gripWeight ? vQuat.clone().multiply(spillFit.qHandInVessel).toArray() : null,
    hold: spillFit ? gripWeight : 0,
    swivel: lerp(domBase.swivel ?? -0.58, -0.20, glide(0.02, uBump, u) * (1 - recover)),
    roll: lerp(domBase.roll || 0, 0.35, startleEnv),
    floor: opts.floor ?? domBase.floor,
    shape: handShape,
  };

  // Non-dominant hand also lifts slightly in sympathetic startle
  const offHand = 1 - hand;
  const offBase = basePose.hands[offHand];
  if (startleEnv > 1e-4) {
    pose.hands[offHand] = {
      ...offBase,
      pos: [
        offBase.pos[0] - 0.03 * s * startleEnv * sn,
        offBase.pos[1] + 0.06 * s * startleEnv,
        offBase.pos[2] - 0.03 * s * startleEnv * cs,
      ],
      shape: blendHandShape(offBase.shape, HAND_PRESETS.open_gesture, startleEnv * 0.75),
    };
  }

  if (spillFit) bindVessel(pose, hand, opts.vessel, spillFit.gripLocal, spillFit.handleYaw);
  const minY = vesselLowestY(vPos, vQuat, profile);

  return {
    pose,
    props: {
      vessel: {
        pos: [vPos.x, vPos.y, vPos.z],
        quat: vesselOrientation(vQuat, spillFit),
        minY,
        tipAngle,
        spillAngle,
        held: spillFit ? u >= uBump && u < 0.72 : mode === 'over_tilt' && tSec < tReactionStart,
        preset: presetKey,
      },
    },
    fluidState: {
      fill,
      fluid: fluidKey,
      time: tSec - tStart,
      vesselVolume,
      spilledVolume,
      totalVolume: initialVolume,
      slosh,
      puddle,
      spilling: maxSpillVolume > 0 && tSec > tSpillOnset && tSec < tSpillEnd,
      phase: spillPhaseAt(u),
      u,
    },
    contacts: {
      phase: spillPhaseAt(u),
      mode,
      hand,
      startleActive: tSec >= tReactionStart && u < 1,
      reactionLatency,
      tSpillOnset,
      tSpillEnd,
      tReactionStart,
      puddleCenter,
      surfaceY,
    },
  };
}

/**
 * Applies `poseSpillReaction` to `figure`, optional `vessel`, `fluidVisual`, and `puddleMesh`.
 */
export function applySpillReaction(figure, basePose, opts = {}) {
  opts = vesselOptions(opts);
  const res = poseSpillReaction(figure, basePose, opts);
  figure.applyPose(res.pose);
  const stage = figure.root.parent;

  if (opts.vessel?.isObject3D) {
    const v = res.props.vessel;
    setStageTransform(
      opts.vessel,
      stage,
      V(v.pos[0], v.pos[1], v.pos[2]),
      new T.Quaternion(v.quat[0], v.quat[1], v.quat[2], v.quat[3]),
    );
    setVesselHeldTag(opts.vessel, v.held);
  }
  if (opts.saucer?.isObject3D && res.props.saucer) {
    const sc = res.props.saucer;
    setStageTransform(
      opts.saucer,
      stage,
      V(sc.pos[0], sc.pos[1], sc.pos[2]),
      new T.Quaternion(sc.quat[0], sc.quat[1], sc.quat[2], sc.quat[3]),
    );
    setVesselHeldTag(opts.saucer, sc.held);
  }
  if (opts.fluidVisual && typeof opts.fluidVisual.setState === 'function') {
    const { fill, slosh, time } = res.fluidState;
    const up = V(-Math.tan(slosh.tiltZ), 1, Math.tan(slosh.tiltX))
      .applyQuaternion(new T.Quaternion(...res.props.vessel.quat).invert());
    updateLiquid(opts.fluidVisual, fill, Math.atan2(up.z, up.y), -Math.atan2(up.x, up.y), time);
  } else if (typeof opts.vessel?.userData?.api?.setLevel === 'function') {
    opts.vessel.userData.api.setLevel(res.fluidState.fill);
  }
  if (opts.puddleMesh && typeof opts.puddleMesh.setState === 'function') {
    opts.puddleMesh.setState(res.fluidState.puddle);
  }
  return res;
}

// ============================================================================
// 6. UNIFIED DRINK CATALOG
// ============================================================================

export const posePourSequence = posePourDrink;
export const applyPourSequence = applyPourDrink;

export const DRINK_CATALOG = Object.freeze({
  holds: DRINK_HOLDS,
  fluids: Object.freeze(
    Object.fromEntries(
      Object.keys(DRINK_FLUIDS).map((k) => [
        k,
        Object.freeze({ ...DRINK_FLUIDS[k], appearance: FLUID_APPEARANCE[k] }),
      ]),
    ),
  ),
  vessels: Object.freeze(
    Object.fromEntries(
      Object.keys(VESSEL_PROFILES).map((k) => [
        k,
        Object.freeze({ ...VESSEL_PROFILES[k], ergonomics: VESSEL_ERGONOMICS[k] }),
      ]),
    ),
  ),
  visuals: Object.freeze({
    createFluidVesselVisual,
    createPourStreamMesh,
    createSpillPuddleMesh,
  }),
  actions: Object.freeze({
    poseDrinkSequence,
    applyDrinkSequence,
    posePourDrink,
    applyPourDrink,
    posePourSequence,
    applyPourSequence,
    poseSpillReaction,
    applySpillReaction,
  }),
});
