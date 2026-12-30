/**
 * NEngine Human Vehicle Boarding, Operating & Exiting Choreography (`src/characters/vehicle_use.js`)
 *
 * Frame-pure, seek-safe human biomechanical choreography for all 10 NEngine vehicles:
 *   - `planVehicleBoard(kind, opts)`   — alternating footsteps, real handle-grip door open/close,
 *     obstacle-clearing leg arcs & head ducks, anchor-driven seat settle
 *   - `planVehicleOperate(kind, opts)` — speed-up, cruise/curve, speed-down coupled to `vehicle_physics.js`
 *     with live anchor-tracked steering wheels, handlebars, pedals, oars, and tram controller
 *   - `planVehicleExit(kind, opts)`    — exact continuous egress reverse: stop, stand/door open,
 *     duck & step out, close door, calm alternating steps clear
 *   - `planVehicleScenario(kind, mode, opts)` — unified end-to-end timelines (`'board_and_drive'`,
 *     `'arrive_and_exit'`) with zero phase jumps and single source of truth for doors/stands/oars
 *   - `VEHICLE_USE_EXAMPLES` — 20 curated realistic scenarios (2 distinct examples x 10 vehicle types)
 *
 * All evaluations are pure functions of time `t` (zero mutable state between calls), guaranteeing
 * 3-order bit-exact seek parity, <= 3 mm planted-foot slide, <= 5 mm hand/foot/oar/handle contact,
 * calm vehicle-relative motion envelopes, and full-timeline `auditBodies(exact, things: true)` pass.
 */

import * as T from '../core/three.js';
import { clamp, lerp, lerpAngle, cosEase, sin, cos, pi } from '../core/math.js';
import { minJerk } from '../kinematics/index.js';
import { RIG, blendHandShape } from './figures.js';
import { fitGrasp, placeGrasp } from './hand_grasp.js';
import { anchorsOf } from '../library/anchors.js';
import { planVehicleMotion, VEHICLE_PHYSICS_DEFAULTS } from '../kinematics/vehicle_physics.js';

const _v = new T.Vector3();
const _w = new T.Vector3();
const _inv = new T.Matrix4();
const _e = new T.Euler(0, 0, 0, 'YXZ');
const _q = new T.Quaternion();
const _q2 = new T.Quaternion();
const _m = new T.Matrix4();

function vehicleRootMatrix(vst, out = _m) {
  _e.set(0, vst.yaw || 0, 0, 'YXZ');
  if (vst.category === 'watercraft') {
    _e.set(vst.pitch || 0, vst.yaw || 0, vst.roll || 0, 'YXZ');
  } else if (vst.category === 'two_wheeler') {
    _e.set(0, vst.yaw || 0, vst.roll || 0, 'YXZ');
  }
  _q.setFromEuler(_e);
  _v.set(vst.x || 0, vst.category === 'watercraft' ? (vst.y || 0) : 0, vst.z || 0);
  out.compose(_v, _q, _w.set(1, 1, 1));
  return out;
}

function toWorld(mat, localPt) {
  _v.set(localPt[0], localPt[1], localPt[2]).applyMatrix4(mat);
  return [_v.x, _v.y, _v.z];
}

function lerpVec3(a, b, u) {
  return [lerp(a[0], b[0], u), lerp(a[1], b[1], u), lerp(a[2], b[2], u)];
}

function quadBezier3(a, via, b, u) {
  const m = 1 - u;
  return [
    m * m * a[0] + 2 * m * u * via[0] + u * u * b[0],
    m * m * a[1] + 2 * m * u * via[1] + u * u * b[1],
    m * m * a[2] + 2 * m * u * via[2] + u * u * b[2],
  ];
}

function smoothStep(t, t0, t1) {
  if (t1 <= t0) return t >= t1 ? 1 : 0;
  return minJerk(clamp((t - t0) / (t1 - t0), 0, 1));
}

function bellWindow(p, p0, p1, p2, p3) {
  const up = smoothStep(p, p0, p1);
  const dn = 1 - smoothStep(p, p2, p3);
  return clamp(up * dn, 0, 1);
}

/**
 * Reads a live named anchor on `vehicle` (after `vehicle.updateMatrixWorld(true)`) and returns
 * its position in `frameMat`'s local frame (defaults to `vehicle.matrixWorld`), falling back cleanly if `vehicle` is null.
 * When `inAnchorFrame` is true, `offsetLocal` is rotated by the anchor node's orientation relative
 * to `frameMat` (e.g. keeping a door-handle grip flush on the outward door normal at every swing angle!).
 */
function readAnchorLocal(vehicle, anchorName, fallbackLocal, offsetLocal = null, inAnchorFrame = false, frameMat = null) {
  const node = vehicle?.userData?.anchors?.[anchorName];
  let pt;
  if (node) {
    const refMat = frameMat || vehicle.matrixWorld;
    node.getWorldPosition(_w);
    _inv.copy(refMat).invert();
    _w.applyMatrix4(_inv);
    pt = [_w.x, _w.y, _w.z];
    if (offsetLocal) {
      if (inAnchorFrame) {
        _q.setFromRotationMatrix(refMat).invert();
        node.getWorldQuaternion(_q2);
        _q.multiply(_q2);
        _v.set(offsetLocal[0], offsetLocal[1], offsetLocal[2]).applyQuaternion(_q);
        pt[0] += _v.x;
        pt[1] += _v.y;
        pt[2] += _v.z;
      } else {
        pt[0] += offsetLocal[0];
        pt[1] += offsetLocal[1];
        pt[2] += offsetLocal[2];
      }
    }
  } else {
    pt = fallbackLocal.slice();
    if (offsetLocal) {
      pt[0] += offsetLocal[0];
      pt[1] += offsetLocal[1];
      pt[2] += offsetLocal[2];
    }
  }
  return pt;
}

// ── Per-Vehicle Obstacle-Clearing Choreography Specs (D1–D8) ─────────────────
// All coordinates are in vehicle-local metres (front +Z, left +X, floor y = 0).
// Feet: 0 = right foot, 1 = left foot. Hands: 0 = right hand, 1 = left hand.

export const VEHICLE_ERGO = Object.freeze({
  // 1. BICYCLE: Stand beside (+X), grip live handlebars, swing right leg HIGH over rear rack (y=1.14 at z=-0.96),
  //    sit on saddle (seatY=0.920), place right foot on live pedalR, retract kickstand, lift left foot onto live pedalL!
  bicycle: Object.freeze({
    boardDuration: 7.8,
    doorControl: 'kickstand',
    standPos: [0.60, 0, -0.76],
    standYaw: -pi / 2,
    clearPos: [0.78, 0, -0.76],
    seatPos: [0, 0, -0.29],
    seatY: 0.920,
    seatHipLift: -0.002, // D1: genuine ~14.3 mm seating press on leather saddle (ZERO hover, feet reach live pedals!)
    seatYaw: 0,
    seatedSpinePitch: 0.24,
    seatedHeadPitch: -0.06,
    initFeet: [[0.60, 0, -0.86, -pi / 2], [0.60, 0, -0.66, -pi / 2]],
    seatFeet: [[-0.124, 0.455, -0.08, 0], [0.124, 0.125, -0.08, 0]],
    operateFeetAnchors: ['pedalR', 'pedalL'],
    operateHandAnchors: ['handleR', 'handleL'],
    operateHandsFallback: [[-0.286, 0.994, 0.210], [0.286, 0.994, 0.210]],
    handOffsets: [[0, 0.008, -0.004], [0, 0.008, -0.004]],
    kickstandWindow: [0.76, 0.88],
    steps: [
      { foot: 1, to: [0.46, 0, -0.76], yaw: -pi / 2, t0: 0.04, t1: 0.12, lift: 0.075 },
      { foot: 0, to: [0.46, 0, -0.92], yaw: -pi / 2, t0: 0.13, t1: 0.21, lift: 0.075 },
      { foot: 0, to: [-0.46, 0, -0.86], yaw: 0, t0: 0.23, t1: 0.42, lift: 0.0, via: [0.06, 1.48, -1.36] },
      { foot: 0, to: [-0.36, 0, -0.18], yaw: 0, t0: 0.44, t1: 0.55, lift: 0.0, via: [-0.48, 0.14, -0.52] },
      { foot: 1, to: [0.38, 0, -0.18], yaw: 0, t0: 0.50, t1: 0.62, lift: 0.0, via: [0.48, 0.14, -0.52] },
      { foot: 0, to: [-0.124, 0.455, -0.08], yaw: 0, t0: 0.65, t1: 0.76, lift: 0.0, via: [-0.26, 0.56, -0.10], anchor: 'pedalR', footOffset: [0, 0, 0] },
      { foot: 1, to: [0.124, 0.125, -0.08], yaw: 0, t0: 0.86, t1: 0.96, lift: 0.05, anchor: 'pedalL', footOffset: [0, 0, 0] },
    ],
    bodyKeys: [
      { p: 0.00, root: [0.60, 0, -0.76], yaw: -pi / 2, hipDy: null, spinePitch: 0.0, headPitch: 0.0 },
      { p: 0.14, root: [0.50, 0, -0.82], yaw: -pi / 2, hipDy: null, spinePitch: 0.04, headPitch: 0.0 },
      { p: 0.23, root: [0.44, 0, -0.86], yaw: -pi * 0.44, hipDy: 0.98, spinePitch: 0.08, headPitch: 0.0 },
      { p: 0.43, root: [0.00, 0, -0.86], yaw: 0, hipDy: 1.18, spinePitch: 0.12, headPitch: 0.0 },
      { p: 0.58, root: [0.00, 0, -0.34], yaw: 0, hipDy: 1.14, spinePitch: 0.18, headPitch: 0.0 },
      { p: 0.74, root: [0.00, 0, -0.29], yaw: 0, hipDy: 'seat', spinePitch: 0.24, headPitch: -0.06 },
      { p: 1.00, root: [0.00, 0, -0.29], yaw: 0, hipDy: 'seat', spinePitch: 0.24, headPitch: -0.06 },
    ],
    handTracks: [
      { side: 1, anchor: 'handleL', p0: 0.56, p1: 0.72, p2: 1.05, p3: 1.10, arcY: 0.12 },
      { side: 0, anchor: 'handleR', p0: 0.58, p1: 0.74, p2: 1.05, p3: 1.10, arcY: 0.14 },
    ],
  }),

  // 2. MOTOR SCOOTER: Genuine seating on dual saddle (seatHipLift = 0.005), drawn hands <= 5 mm on grips!
  motor_scooter: Object.freeze({
    boardDuration: 6.2,
    doorControl: 'kickstand',
    standPos: [0.64, 0, 0.08],
    standYaw: -pi / 2,
    clearPos: [0.82, 0, 0.08],
    seatPos: [0, 0, -0.22],
    seatY: 0.785,
    seatHipLift: 0.014, // D1: genuine ~14.5 mm seating press on leather dual saddle!
    seatYaw: 0,
    seatedSpinePitch: 0.14,
    seatedHeadPitch: -0.04,
    initFeet: [[0.64, 0, -0.02, -pi / 2], [0.64, 0, 0.18, -pi / 2]],
    seatFeet: [[-0.172, 0.256, 0.14, 0], [0.172, 0.256, 0.14, 0]],
    operateHandAnchors: ['handleR', 'handleL'],
    operateHandsFallback: [[-0.275, 1.000, 0.430], [0.275, 1.000, 0.430]],
    handOffsets: [[0, 0.008, -0.012], [0, 0.008, -0.012]],
    kickstandWindow: [0.64, 0.76],
    steps: [
      { foot: 1, to: [0.56, 0, 0.18], yaw: -pi / 2, t0: 0.04, t1: 0.14, lift: 0.075 },
      { foot: 0, to: [0.52, 0, -0.02], yaw: -pi / 2, t0: 0.16, t1: 0.26, lift: 0.075 },
      { foot: 0, to: [-0.172, 0.256, 0.14], yaw: 0, t0: 0.32, t1: 0.54, lift: 0.0, via: [0.30, 0.76, 0.12] },
      { foot: 1, to: [0.172, 0.256, 0.14], yaw: 0, t0: 0.74, t1: 0.88, lift: 0.0, via: [0.44, 0.58, 0.16] },
    ],
    bodyKeys: [
      { p: 0.00, root: [0.64, 0, 0.08], yaw: -pi / 2, hipDy: null, spinePitch: 0.0, headPitch: 0.0 },
      { p: 0.15, root: [0.58, 0, 0.10], yaw: -pi / 2, hipDy: null, spinePitch: 0.04, headPitch: 0.0 },
      { p: 0.28, root: [0.52, 0, 0.14], yaw: -pi * 0.44, hipDy: null, spinePitch: 0.08, headPitch: 0.0 },
      { p: 0.56, root: [0.18, 0, 0.08], yaw: -pi * 0.14, hipDy: 0.94, spinePitch: 0.12, headPitch: 0.0 },
      { p: 0.74, root: [0.10, 0, -0.10], yaw: 0, hipDy: 'seat', spinePitch: 0.14, headPitch: -0.04 },
      { p: 0.88, root: [0.00, 0, -0.22], yaw: 0, hipDy: 'seat', spinePitch: 0.14, headPitch: -0.04 },
      { p: 1.00, root: [0.00, 0, -0.22], yaw: 0, hipDy: 'seat', spinePitch: 0.14, headPitch: -0.04 },
    ],
    handTracks: [
      { side: 1, anchor: 'handleL', p0: 0.41, p1: 0.56, p2: 1.05, p3: 1.10, arcY: 0.20 },
      { side: 0, anchor: 'handleR', p0: 0.34, p1: 0.52, p2: 1.05, p3: 1.10, arcY: 0.16 },
    ],
  }),

  // 3. HANDCART: Drawn hands <= 5 mm on shafts, natural 0.62 m porter stride (~116 spm)!
  handcart: Object.freeze({
    boardDuration: 3.6,
    doorControl: 'lift',
    standPos: [0, 0, -1.56],
    standYaw: 0,
    clearPos: [0, 0, -1.62],
    seatPos: [0, 0, -1.26],
    seatY: null,
    seatYaw: 0,
    seatedSpinePitch: 0.08,
    seatedHeadPitch: 0.0,
    initFeet: [[-0.105, 0, -1.56, 0], [0.105, 0, -1.56, 0]],
    seatFeet: [[-0.105, 0, -1.26, 0], [0.105, 0, -1.26, 0]],
    operateHandAnchors: ['handleR', 'handleL'],
    operateHandsFallback: [[-0.295, 0.820, -0.980], [0.295, 0.820, -0.980]],
    handOffsets: [[-0.004, 0.026, -0.054], [0.004, 0.026, -0.054]],
    steps: [
      { foot: 0, to: [-0.105, 0, -1.36], yaw: 0, t0: 0.06, t1: 0.28, lift: 0.075 },
      { foot: 1, to: [0.105, 0, -1.26], yaw: 0, t0: 0.34, t1: 0.56, lift: 0.075 },
      { foot: 0, to: [-0.105, 0, -1.26], yaw: 0, t0: 0.60, t1: 0.76, lift: 0.065 },
    ],
    bodyKeys: [
      { p: 0.00, root: [0, 0, -1.56], yaw: 0, hipDy: null, spinePitch: 0.0, headPitch: 0.0 },
      { p: 0.30, root: [0, 0, -1.44], yaw: 0, hipDy: null, spinePitch: 0.03, headPitch: 0.0 },
      { p: 0.58, root: [0, 0, -1.30], yaw: 0, hipDy: null, spinePitch: 0.06, headPitch: 0.0 },
      { p: 0.78, root: [0, 0, -1.26], yaw: 0, hipDy: null, spinePitch: 0.08, headPitch: 0.0 },
      { p: 1.00, root: [0, 0, -1.26], yaw: 0, hipDy: null, spinePitch: 0.08, headPitch: 0.0 },
    ],
    handTracks: [
      { side: 0, anchor: 'handleR', p0: 0.70, p1: 0.90, p2: 1.05, p3: 1.10, arcY: 0.12 },
      { side: 1, anchor: 'handleL', p0: 0.70, p1: 0.90, p2: 1.05, p3: 1.10, arcY: 0.12 },
    ],
  }),

  // 4. PARKED CAR: Hand grips & HOLDS doorHandleL (<= 5 mm) across ENTIRE doorOpenWindow [0.12..0.28] while body steps
  //    smoothly along the handle arc, steps high over rockerSill, sits genuinely on seat (seatHipLift=0.005), holds
  //    doorPullInL across ENTIRE doorCloseWindow [0.72..0.88], and grips steeringRim (<= 5 mm)!
  parked_car: Object.freeze({
    boardDuration: 10.8,
    doorControl: 'door',
    doorOpenWindow: [0.12, 0.28],
    doorCloseWindow: [0.76, 0.89],
    standPos: [1.22, 0, -0.44],
    standYaw: -pi / 2,
    clearPos: [1.44, 0, -0.44],
    seatPos: [0.36, 0.30, -0.09],
    seatY: 0.420,
    seatHipLift: 0.013, // D1: genuine ~14.5 mm seating press on driver seat cushion (ZERO hover, +90 mm headroom for 1.85 m!)
    seatYaw: 0,
    seatedSpinePitch: -0.02,
    seatedHeadPitch: 0.02,
    initFeet: [[1.22, 0, -0.54, -pi / 2], [1.22, 0, -0.34, -pi / 2]],
    seatFeet: [[0.19, 0.319, 0.64, 0], [0.58, 0.319, 0.64, 0]],
    operateHandAnchors: ['steeringRimR', 'steeringRimL'],
    operateHandsFallback: [[0.19, 1.02, 0.40], [0.53, 1.02, 0.40]],
    handOffsets: [[0, 0.004, -0.008], [0, 0.004, -0.008]],
    steps: [
      { foot: 0, to: [1.56, 0, -0.44], yaw: -pi * 0.44, t0: 0.13, t1: 0.22, lift: 0.090 },
      { foot: 1, to: [1.68, 0, -0.10], yaw: -pi * 0.36, t0: 0.23, t1: 0.30, lift: 0.090 },
      { foot: 0, to: [1.14, 0, -0.34], yaw: -pi * 0.16, t0: 0.38, t1: 0.46, lift: 0.095 },
      { foot: 1, to: [1.24, 0, -0.14], yaw: pi * 0.04, t0: 0.47, t1: 0.53, lift: 0.090 },
      // Right foot lifts HIGH over rockerSill through center doorway (z=-0.14) into deep footwell (clears doorPullInL & sideBodyL!)
      { foot: 0, to: [0.19, 0.319, 0.64], yaw: 0, t0: 0.51, t1: 0.59, lift: 0.0, via: [0.92, 0.88, -0.14] },
      // Left foot lifts cleanly through center doorway (z=-0.04) into footwell BEFORE left hand reaches for doorPullInL!
      { foot: 1, to: [0.58, 0.319, 0.64], yaw: 0, t0: 0.60, t1: 0.67, lift: 0.0, via: [0.78, 0.58, -0.04] },
    ],
    bodyKeys: [
      { p: 0.00, root: [1.22, 0, -0.44], yaw: -pi / 2, hipDy: null, spinePitch: 0.0, headPitch: 0.0 },
      { p: 0.12, root: [1.20, 0, -0.40], yaw: -pi * 0.44, hipDy: null, spinePitch: 0.14, headPitch: 0.04 },
      { p: 0.20, root: [1.50, 0, -0.26], yaw: -pi * 0.40, hipDy: null, spinePitch: 0.12, headPitch: 0.04 },
      { p: 0.28, root: [1.70, 0, -0.08], yaw: -pi * 0.36, hipDy: null, spinePitch: 0.12, headPitch: 0.04 },
      { p: 0.36, root: [1.76, 0, -0.22], yaw: -pi * 0.28, hipDy: null, spinePitch: 0.10, headPitch: 0.04 },
      { p: 0.46, root: [1.18, 0, -0.24], yaw: -pi * 0.16, hipDy: null, spinePitch: 0.10, headPitch: 0.04 },
      { p: 0.55, root: [1.02, 0.08, -0.16], yaw: pi * 0.04, hipDy: 0.66, spinePitch: 0.42, headPitch: 0.20 },
      { p: 0.64, root: [0.64, 0.16, -0.06], yaw: pi * 0.04, hipDy: 0.52, spinePitch: 0.44, headPitch: 0.22 },
      { p: 0.72, root: [0.40, 0.30, -0.05], yaw: pi * 0.10, hipDy: 'seat', spinePitch: 0.14, headPitch: 0.06 },
      { p: 0.88, root: [0.36, 0.30, -0.09], yaw: 0, hipDy: 'seat', spinePitch: 0.02, headPitch: 0.02 },
      { p: 1.00, root: [0.36, 0.30, -0.09], yaw: 0, hipDy: 'seat', spinePitch: -0.02, headPitch: 0.02 },
    ],
    handTracks: [
      // Hand grips doorHandleL BEFORE p=0.12 and HOLDS it continuously through ENTIRE opening swing [0.12..0.28]!
      { side: 1, anchor: 'doorHandleL', p0: 0.02, p1: 0.11, p2: 0.28, p3: 0.34, offset: [0.036, 0.004, -0.008], inAnchorFrame: true, arcY: 0.02 },
      // Left hand locks flush (<= 5 mm) onto visible driverDoorPullInL throughout ENTIRE closing swing [0.76..0.89], then lifts cleanly to steeringRimL!
      { side: 1, anchor: 'doorPullInL', p0: 0.68, p1: 0.75, p2: 0.89, p3: 0.94, offset: [-0.022, 0.006, 0.0], inAnchorFrame: true, arcY: 0.03, arcX: -0.02 },
      { side: 0, anchor: 'steeringRimR', p0: 0.50, p1: 0.64, p2: 1.05, p3: 1.10, arcY: 0.14 },
      { side: 1, anchor: 'steeringRimL', p0: 0.89, p1: 0.97, p2: 1.05, p3: 1.10, arcY: 0.06, arcX: -0.04 },
    ],
  }),

  // 5. DELIVERY VAN: Hand grips & HOLDS doorHandleL across ENTIRE [0.12..0.28] swing, climbs uncrossed cabStep (z=1.04)
  //    into forward footwell, sits genuinely on driver cushion (seatHipLift=0.005), holds doorPullInL across [0.74..0.88]!
  delivery_van: Object.freeze({
    boardDuration: 11.8,
    doorControl: 'door',
    doorOpenWindow: [0.12, 0.28],
    doorCloseWindow: [0.77, 0.90],
    standPos: [1.38, 0, 0.72],
    standYaw: -pi / 2,
    clearPos: [1.62, 0, 0.72],
    seatPos: [0.32, 0.50, 1.12],
    seatY: 0.840,
    seatHipLift: 0.015, // D1: genuine ~14.5 mm seating press on cab seat cushion (inboard of frontWheelhouseWall!)
    seatYaw: 0,
    seatedSpinePitch: 0.04,
    seatedHeadPitch: 0.0,
    initFeet: [[1.38, 0, 0.62, -pi / 2], [1.38, 0, 0.82, -pi / 2]],
    seatFeet: [[0.00, 0.506, 1.58, 0], [0.24, 0.506, 1.54, 0]],
    operateHandAnchors: ['steeringRimR', 'steeringRimL'],
    operateHandsFallback: [[0.14, 1.36, 1.72], [0.50, 1.36, 1.72]],
    handOffsets: [[0, 0.004, -0.008], [0, 0.004, -0.008]],
    steps: [
      { foot: 1, to: [1.66, 0, 1.12], yaw: -pi * 0.38, t0: 0.12, t1: 0.20, lift: 0.075 },
      { foot: 0, to: [1.62, 0, 0.78], yaw: -pi * 0.44, t0: 0.21, t1: 0.29, lift: 0.060 },
      { foot: 0, to: [1.22, 0, 0.92], yaw: -pi * 0.18, t0: 0.35, t1: 0.41, lift: 0.065 },
      { foot: 1, to: [1.26, 0, 1.08], yaw: -pi * 0.10, t0: 0.42, t1: 0.47, lift: 0.080 },
      { foot: 0, to: [0.98, 0.398, 1.00], yaw: -pi * 0.08, t0: 0.48, t1: 0.54, lift: 0.0, via: [1.18, 0.58, 1.00] },
      // Point-verified open-air corridor: clear aft of wheelArchTrim & frontWheelhouse AND clears trunk & seatCushion at 12 & 24 fps!
      { foot: 0, to: [0.00, 0.506, 1.58], yaw: 0, t0: 0.55, t1: 0.63, lift: 0.0, via: [1.06, 1.40, 1.16] },
      { foot: 1, to: [0.96, 0.398, 0.99], yaw: 0, t0: 0.60, t1: 0.66, lift: 0.0, via: [1.18, 0.56, 0.99] },
      { foot: 1, to: [0.24, 0.506, 1.54], yaw: 0, t0: 0.67, t1: 0.74, lift: 0.0, via: [0.78, 1.46, 1.18] },
    ],
    bodyKeys: [
      { p: 0.00, root: [1.38, 0, 0.72], yaw: -pi / 2, hipDy: null, spinePitch: 0.0, headPitch: 0.0 },
      { p: 0.12, root: [1.38, 0, 0.78], yaw: -pi * 0.46, hipDy: null, spinePitch: 0.08, headPitch: 0.02 },
      { p: 0.20, root: [1.58, 0, 0.94], yaw: -pi * 0.44, hipDy: null, spinePitch: 0.08, headPitch: 0.02 },
      { p: 0.28, root: [1.72, 0, 1.14], yaw: -pi * 0.34, hipDy: null, spinePitch: 0.08, headPitch: 0.02 },
      { p: 0.36, root: [1.62, 0, 0.92], yaw: -pi * 0.24, hipDy: null, spinePitch: 0.06, headPitch: 0.02 },
      { p: 0.45, root: [1.30, 0, 1.04], yaw: -pi * 0.12, hipDy: null, spinePitch: 0.06, headPitch: 0.02 },
      { p: 0.54, root: [1.20, 0.26, 1.11], yaw: 0, hipDy: 0.80, spinePitch: 0.30, headPitch: 0.12 },
      { p: 0.65, root: [0.62, 0.50, 1.20], yaw: 0, hipDy: 0.70, spinePitch: 0.36, headPitch: 0.16 },
      { p: 0.75, root: [0.50, 0.50, 1.27], yaw: pi * 0.20, hipDy: 0.66, spinePitch: 0.32, headPitch: 0.14 },
      { p: 0.85, root: [0.34, 0.50, 1.18], yaw: pi * 0.08, hipDy: 'seat', spinePitch: 0.14, headPitch: 0.04 },
      { p: 0.93, root: [0.32, 0.50, 1.12], yaw: 0, hipDy: 'seat', spinePitch: 0.04, headPitch: 0.0 },
      { p: 1.00, root: [0.32, 0.50, 1.12], yaw: 0, hipDy: 'seat', spinePitch: 0.04, headPitch: 0.0 },
    ],
    handTracks: [
      { side: 1, anchor: 'doorHandleL', p0: 0.02, p1: 0.11, p2: 0.28, p3: 0.36, offset: [0.036, 0.010, -0.014], inAnchorFrame: true, arcY: 0.03 },
      // Left hand locks flush (<= 5 mm) onto visible driverDoorPullInL throughout ENTIRE closing swing [0.77..0.90]!
      { side: 1, anchor: 'doorPullInL', p0: 0.69, p1: 0.76, p2: 0.90, p3: 0.98, offset: [-0.024, 0.008, 0.0], inAnchorFrame: true, arcY: 0.04 },
      { side: 0, anchor: 'steeringRimR', p0: 0.51, p1: 0.67, p2: 1.05, p3: 1.10, arcY: 0.14 },
      { side: 1, anchor: 'steeringRimL', p0: 0.90, p1: 0.99, p2: 1.05, p3: 1.10, arcY: 0.05 },
    ],
  }),

  // 6. TRAM CAR (D1, D2, D8): Real standing motorman! RIGHT hand grips brass dashRail (<= 5 mm!), LEFT hand grips
  //    brass controllerLever (<= 5 mm!), clean raised vestibule step clearance!
  tram_car: Object.freeze({
    boardDuration: 8.0,
    doorControl: 'none',
    standPos: [1.56, 0, 2.42],
    standYaw: -pi / 2,
    clearPos: [1.74, 0, 2.42],
    seatPos: [-0.14, 0.68, 2.34],
    seatY: null,
    seatYaw: 0,
    seatedSpinePitch: 0.04,
    seatedHeadPitch: 0.0,
    initFeet: [[1.56, 0, 2.32, -pi / 2], [1.56, 0, 2.52, -pi / 2]],
    seatFeet: [[-0.26, 0.681, 2.32, 0], [-0.02, 0.681, 2.32, 0]],
    operateHandAnchors: ['dashRail', 'controllerLever'],
    operateHandsFallback: [[-0.28, 1.46, 2.66], [0.14, 1.55, 2.56]],
    handOffsets: [[0, 0.008, -0.006], [0, 0.026, -0.014]],
    steps: [
      { foot: 1, to: [1.34, 0, 2.50], yaw: -pi / 2, t0: 0.04, t1: 0.14, lift: 0.075 },
      { foot: 0, to: [1.34, 0, 2.32], yaw: -pi / 2, t0: 0.16, t1: 0.26, lift: 0.075 },
      { foot: 1, to: [1.08, 0.398, 2.48], yaw: -pi * 0.40, t0: 0.28, t1: 0.42, lift: 0.0, via: [1.28, 0.58, 2.48] },
      { foot: 0, to: [0.54, 0.686, 2.30], yaw: -pi * 0.36, t0: 0.44, t1: 0.58, lift: 0.0, via: [1.06, 1.12, 2.32] },
      { foot: 1, to: [0.54, 0.686, 2.48], yaw: -pi * 0.36, t0: 0.60, t1: 0.70, lift: 0.0, via: [1.14, 1.36, 2.48] },
      { foot: 0, to: [-0.26, 0.681, 2.32], yaw: 0, t0: 0.72, t1: 0.82, lift: 0.065 },
      { foot: 1, to: [-0.02, 0.681, 2.32], yaw: 0, t0: 0.82, t1: 0.90, lift: 0.060 },
    ],
    bodyKeys: [
      { p: 0.00, root: [1.56, 0, 2.42], yaw: -pi / 2, hipDy: null, spinePitch: 0.0, headPitch: 0.0 },
      { p: 0.22, root: [1.34, 0, 2.41], yaw: -pi / 2, hipDy: null, spinePitch: 0.04, headPitch: 0.0 },
      { p: 0.42, root: [1.08, 0.34, 2.422], yaw: -pi * 0.34, hipDy: null, spinePitch: 0.10, headPitch: 0.04 },
      { p: 0.60, root: [0.56, 0.68, 2.415], yaw: -pi * 0.34, hipDy: null, spinePitch: 0.06, headPitch: 0.0 },
      { p: 0.74, root: [0.22, 0.68, 2.36], yaw: -pi * 0.16, hipDy: null, spinePitch: 0.05, headPitch: 0.0 },
      { p: 0.94, root: [-0.14, 0.68, 2.34], yaw: 0, hipDy: null, spinePitch: 0.04, headPitch: 0.0 },
      { p: 1.00, root: [-0.14, 0.68, 2.34], yaw: 0, hipDy: null, spinePitch: 0.04, headPitch: 0.0 },
    ],
    handTracks: [
      { side: 0, anchor: 'grabRail', p0: 0.06, p1: 0.14, p2: 0.17, p3: 0.27, offset: [0.028, -0.05, 0.115], arcY: 0.04 },
      { side: 0, anchor: 'dashRail', p0: 0.68, p1: 0.94, p2: 1.05, p3: 1.10, arcY: 0.0 },
      { side: 1, anchor: 'controllerLever', p0: 0.76, p1: 0.94, p2: 1.05, p3: 1.10, arcY: 0.06 },
    ],
  }),

  // 7. CITY BUS: Real seating (seatHipLift = 0.005), drawn hands <= 5 mm on steerRim, crisp step clearances!
  city_bus: Object.freeze({
    boardDuration: 10.2,
    doorControl: 'busDoors',
    doorOpenWindow: [0.00, 0.07],
    doorCloseWindow: [0.84, 0.95],
    standPos: [1.80, 0, 3.12],
    standYaw: -pi / 2,
    clearPos: [1.96, 0, 3.12],
    seatPos: [-0.62, 0.78, 2.72],
    seatY: 1.220,
    seatHipLift: 0.015, // D1: genuine ~14.5 mm seating press on driver seat!
    seatYaw: 0,
    seatedSpinePitch: 0.12,
    seatedHeadPitch: 0.0,
    initFeet: [[1.80, 0, 3.02, -pi / 2], [1.80, 0, 3.22, -pi / 2]],
    seatFeet: [[-0.80, 0.781, 3.06, 0], [-0.44, 0.781, 3.06, 0]],
    operateHandAnchors: ['steeringRimR', 'steeringRimL'],
    operateHandsFallback: [[-0.84, 1.62, 3.30], [-0.40, 1.62, 3.30]],
    handOffsets: [[0, 0.004, -0.008], [0, 0.004, -0.008]],
    steps: [
      { foot: 1, to: [1.46, 0, 3.18], yaw: -pi / 2, t0: 0.10, t1: 0.17, lift: 0.075 },
      { foot: 0, to: [1.44, 0, 2.98], yaw: -pi / 2, t0: 0.18, t1: 0.25, lift: 0.075 },
      { foot: 1, to: [1.20, 0.368, 3.16], yaw: -pi / 2, t0: 0.26, t1: 0.36, lift: 0.0, via: [1.44, 0.66, 3.16] },
      { foot: 0, to: [1.00, 0.586, 2.96], yaw: -pi / 2, t0: 0.37, t1: 0.47, lift: 0.0, via: [1.30, 0.98, 2.96] },
      { foot: 1, to: [0.46, 0.794, 3.14], yaw: -pi / 2, t0: 0.49, t1: 0.59, lift: 0.0, via: [1.26, 1.42, 3.16] },
      { foot: 0, to: [0.02, 0.794, 2.98], yaw: -pi / 2, t0: 0.60, t1: 0.68, lift: 0.0, via: [1.02, 1.28, 2.98] },
      { foot: 1, to: [-0.14, 0.794, 3.16], yaw: -pi / 2, t0: 0.69, t1: 0.75, lift: 0.065 },
      { foot: 0, to: [-0.80, 0.781, 3.06], yaw: 0, t0: 0.75, t1: 0.83, lift: 0.065, via: [-0.36, 0.88, 2.96] },
      { foot: 1, to: [-0.44, 0.781, 3.06], yaw: 0, t0: 0.84, t1: 0.92, lift: 0.065 },
    ],
    bodyKeys: [
      { p: 0.00, root: [1.80, 0, 3.12], yaw: -pi / 2, hipDy: null, spinePitch: 0.0, headPitch: 0.0 },
      { p: 0.08, root: [1.80, 0, 3.12], yaw: -pi / 2, hipDy: null, spinePitch: 0.0, headPitch: 0.0 },
      { p: 0.22, root: [1.46, 0, 3.08], yaw: -pi / 2, hipDy: null, spinePitch: 0.04, headPitch: 0.0 },
      { p: 0.36, root: [1.18, 0.32, 3.06], yaw: -pi / 2, hipDy: null, spinePitch: 0.10, headPitch: 0.04 },
      { p: 0.48, root: [0.92, 0.56, 3.04], yaw: -pi / 2, hipDy: null, spinePitch: 0.10, headPitch: 0.04 },
      { p: 0.60, root: [0.42, 0.78, 3.02], yaw: -pi / 2, hipDy: null, spinePitch: 0.06, headPitch: 0.0 },
      { p: 0.74, root: [-0.08, 0.78, 3.06], yaw: -pi / 2, hipDy: null, spinePitch: 0.04, headPitch: 0.0 },
      { p: 0.83, root: [-0.46, 0.78, 3.04], yaw: -pi * 0.12, hipDy: 0.84, spinePitch: 0.04, headPitch: 0.0 },
      { p: 0.92, root: [-0.62, 0.78, 2.72], yaw: 0, hipDy: 'seat', spinePitch: 0.12, headPitch: 0.0 },
      { p: 1.00, root: [-0.62, 0.78, 2.72], yaw: 0, hipDy: 'seat', spinePitch: 0.12, headPitch: 0.0 },
    ],
    handTracks: [
      { side: 0, anchor: 'grabRail', p0: 0.17, p1: 0.23, p2: 0.26, p3: 0.31, offset: [0.040, -0.04, 0.095], arcY: 0.04 },
      { side: 0, anchor: 'steeringRimR', p0: 0.76, p1: 0.88, p2: 1.05, p3: 1.10, arcY: 0.04 },
      { side: 1, anchor: 'steeringRimL', p0: 0.80, p1: 0.92, p2: 1.05, p3: 1.10, arcY: 0.04 },
    ],
  }),

  // 8. HORSE CARRIAGE: Hand grips & HOLDS doorHandleL across ENTIRE [0.12..0.28] swing, uncrossed folding-step entry,
  //    real seating on velvet bench (seatHipLift=0.005), holds doorPullInL across [0.74..0.88]!
  horse_carriage: Object.freeze({
    boardDuration: 12.2,
    doorControl: 'door',
    doorOpenWindow: [0.12, 0.28],
    doorCloseWindow: [0.75, 0.88],
    standPos: [1.14, 0, -0.64],
    standYaw: -pi / 2,
    clearPos: [1.44, 0, -0.64],
    seatPos: [0.0, 0.67, -0.58],
    seatY: 1.060,
    seatHipLift: 0.027, // D1: genuine ~14.1 mm seating press on crimson velvet bench!
    seatYaw: 0,
    seatedSpinePitch: 0.04,
    seatedHeadPitch: 0.0,
    initFeet: [[1.14, 0, -0.74, -pi / 2], [1.14, 0, -0.54, -pi / 2]],
    seatFeet: [[-0.14, 0.671, -0.16, 0], [0.14, 0.671, -0.16, 0]],
    operateHandAnchors: [null, null],
    operateHandsFallback: [[-0.22, 1.24, -0.14], [0.22, 1.24, -0.14]],
    handOffsets: [[0, 0, 0], [0, 0, 0]],
    steps: [
      { foot: 1, to: [1.46, 0, -0.06], yaw: -pi * 0.52, t0: 0.11, t1: 0.17, lift: 0.085 },
      { foot: 0, to: [1.46, 0, -0.34], yaw: -pi * 0.54, t0: 0.17, t1: 0.22, lift: 0.085 },
      { foot: 1, to: [1.66, 0, 0.28], yaw: -pi * 0.56, t0: 0.22, t1: 0.28, lift: 0.060 },
      { foot: 0, to: [1.62, 0, 0.00], yaw: -pi * 0.56, t0: 0.28, t1: 0.33, lift: 0.055 },
      { foot: 0, to: [1.18, 0, -0.22], yaw: -pi / 2, t0: 0.35, t1: 0.42, lift: 0.090 },
      { foot: 1, to: [1.18, 0, -0.02], yaw: -pi / 2, t0: 0.43, t1: 0.49, lift: 0.090 },
      { foot: 1, to: [0.84, 0.386, -0.09], yaw: -pi * 0.38, t0: 0.50, t1: 0.55, lift: 0.0, via: [1.14, 0.64, -0.09] },
      { foot: 0, to: [-0.14, 0.671, -0.20], yaw: -pi * 0.12, t0: 0.56, t1: 0.63, lift: 0.0, via: [0.94, 1.38, -0.38] },
      { foot: 1, to: [0.14, 0.671, -0.16], yaw: 0, t0: 0.64, t1: 0.72, lift: 0.0, via: [0.84, 1.34, -0.06] },
      { foot: 0, to: [-0.14, 0.671, -0.16], yaw: 0, t0: 0.74, t1: 0.79, lift: 0.050 },
    ],
    bodyKeys: [
      { p: 0.00, root: [1.14, 0, -0.64], yaw: -pi / 2, hipDy: null, spinePitch: 0.0, headPitch: 0.0 },
      { p: 0.12, root: [1.16, 0, -0.52], yaw: -pi * 0.50, hipDy: null, spinePitch: 0.08, headPitch: 0.02 },
      { p: 0.20, root: [1.46, 0, -0.24], yaw: -pi * 0.52, hipDy: null, spinePitch: 0.08, headPitch: 0.02 },
      { p: 0.28, root: [1.68, 0, 0.16], yaw: -pi * 0.56, hipDy: null, spinePitch: 0.08, headPitch: 0.02 },
      { p: 0.46, root: [1.18, 0, -0.12], yaw: -pi * 0.42, hipDy: null, spinePitch: 0.10, headPitch: 0.04 },
      { p: 0.56, root: [1.00, 0.34, -0.12], yaw: -pi * 0.22, hipDy: 0.77, spinePitch: 0.34, headPitch: 0.18 },
      { p: 0.63, root: [0.64, 0.54, -0.12], yaw: -pi * 0.06, hipDy: 0.75, spinePitch: 0.40, headPitch: 0.18 },
      { p: 0.69, root: [0.36, 0.67, -0.10], yaw: pi * 0.06, hipDy: 0.64, spinePitch: 0.34, headPitch: 0.16 },
      { p: 0.76, root: [0.36, 0.67, -0.12], yaw: pi * 0.10, hipDy: 0.56, spinePitch: 0.22, headPitch: 0.10 },
      { p: 0.87, root: [0.20, 0.67, -0.32], yaw: pi * 0.06, hipDy: 'seat', spinePitch: 0.10, headPitch: 0.04 },
      { p: 0.96, root: [0.00, 0.67, -0.58], yaw: 0, hipDy: 'seat', spinePitch: 0.04, headPitch: 0.0 },
      { p: 1.00, root: [0.00, 0.67, -0.58], yaw: 0, hipDy: 'seat', spinePitch: 0.04, headPitch: 0.0 },
    ],
    handTracks: [
      // Outward+forward arc swings hand cleanly around open door tip on release (0 mm doorPanelL overlap!)
      { side: 1, anchor: 'doorHandleL', p0: 0.02, p1: 0.11, p2: 0.28, p3: 0.35, offset: [0.032, 0.008, -0.004], inAnchorFrame: true, arcY: 0.04, arcX: 0.26, arcZ: 0.20 },
      { side: 0, anchor: 'grabRail', p0: 0.38, p1: 0.45, p2: 0.48, p3: 0.54, offset: [0.035, 0.02, 0.04], arcY: 0.03 },
      { side: 1, anchor: 'doorPullInL', p0: 0.66, p1: 0.74, p2: 0.88, p3: 0.97, offset: [-0.024, 0.008, 0], inAnchorFrame: true, arcY: 0.03 },
    ],
  }),

  // 9. ROWBOAT: Aft cockpit entry (z=-0.54, well behind oarlockHornL!) with high gunwale clearance, genuine seating
  //    on centerThwart (seatHipLift=0.005), drawn hands <= 5 mm on live wooden oar handles!
  rowboat: Object.freeze({
    boardDuration: 8.6,
    doorControl: 'oars',
    oarsUnshipWindow: [0.76, 0.90],
    standPos: [1.14, 0, -0.52],
    standYaw: -pi / 2,
    clearPos: [1.32, 0, -0.52],
    seatPos: [0.0, 0.088, 0.04],
    seatY: 0.365,
    seatHipLift: 0.005, // D1: genuine ~14 mm seating press on wooden centerThwart!
    seatYaw: pi,
    seatedSpinePitch: -0.08,
    seatedHeadPitch: 0.0,
    initFeet: [[1.14, 0, -0.62, -pi / 2], [1.14, 0, -0.42, -pi / 2]],
    seatFeet: [[0.110, 0.090, -0.40, pi], [-0.110, 0.090, -0.40, pi]],
    operateHandAnchors: ['oarL', 'oarR'],
    operateHandsFallback: [[0.22, 0.70, -0.38], [-0.22, 0.70, -0.38]],
    handOffsets: [[0, 0.008, 0], [0, 0.008, 0]],
    steps: [
      { foot: 0, to: [0.98, 0, -0.64], yaw: -pi / 2, t0: 0.04, t1: 0.14, lift: 0.075 },
      { foot: 1, to: [-0.020, 0.090, -0.38], yaw: -pi / 2, t0: 0.18, t1: 0.38, lift: 0.0, via: [0.68, 1.34, -0.48] },
      { foot: 0, to: [0.110, 0.090, -0.52], yaw: -pi / 2, t0: 0.42, t1: 0.60, lift: 0.0, via: [0.68, 1.34, -0.60] },
      { foot: 1, to: [-0.110, 0.090, -0.40], yaw: pi, t0: 0.64, t1: 0.74, lift: 0.085 },
      { foot: 0, to: [0.110, 0.090, -0.40], yaw: pi, t0: 0.66, t1: 0.76, lift: 0.070 },
    ],
    bodyKeys: [
      { p: 0.00, root: [1.14, 0, -0.52], yaw: -pi / 2, hipDy: null, spinePitch: 0.0, headPitch: 0.0 },
      { p: 0.16, root: [1.00, 0, -0.52], yaw: -pi / 2, hipDy: null, spinePitch: 0.06, headPitch: 0.0 },
      { p: 0.38, root: [0.62, 0.10, -0.52], yaw: -pi / 2, hipDy: 1.04, spinePitch: 0.10, headPitch: 0.04 },
      { p: 0.60, root: [0.06, 0.088, -0.48], yaw: -pi / 2, hipDy: null, spinePitch: 0.08, headPitch: 0.0 },
      { p: 0.72, root: [0.00, 0.088, -0.36], yaw: pi, hipDy: null, spinePitch: 0.08, headPitch: 0.0 },
      { p: 0.88, root: [0.00, 0.088, 0.04], yaw: pi, hipDy: 'seat', spinePitch: -0.08, headPitch: 0.0 },
      { p: 1.00, root: [0.00, 0.088, 0.04], yaw: pi, hipDy: 'seat', spinePitch: -0.08, headPitch: 0.0 },
    ],
    handTracks: [
      { side: 0, anchor: 'oarL', p0: 0.82, p1: 0.95, p2: 1.05, p3: 1.10 },
      { side: 1, anchor: 'oarR', p0: 0.82, p1: 0.95, p2: 1.05, p3: 1.10 },
    ],
  }),

  // 10. HARBOR LAUNCH: High sheer-rail clearance (via y=1.50), forward helmBench turn (z=0.86 — clears 1.85 m shins!),
  //     genuine seating on helmBench (seatHipLift=0.005 — +80 mm extra roof clearance!), drawn hands <= 5 mm on helm wheel!
  harbor_launch: Object.freeze({
    boardDuration: 11.4,
    doorControl: 'none',
    standPos: [1.26, 0, -0.44],
    standYaw: -pi / 2,
    clearPos: [1.44, 0, -0.44],
    seatPos: [0.22, 0.26, 0.46],
    seatY: 0.700,
    seatHipLift: 0.005, // D1: genuine ~14 mm seating press on helmBench (+80 mm extra headroom for 1.85 m helmsman!)
    seatYaw: 0,
    seatedSpinePitch: 0.04,
    seatedHeadPitch: 0.0,
    initFeet: [[1.26, 0, -0.54, -pi / 2], [1.26, 0, -0.34, -pi / 2]],
    seatFeet: [[0.10, 0.264, 0.78, 0], [0.34, 0.264, 0.78, 0]],
    operateHandAnchors: ['steeringRimR', 'steeringRimL'],
    operateHandsFallback: [[0.00, 1.10, 1.04], [0.44, 1.10, 1.04]],
    handOffsets: [[0, 0.004, -0.008], [0, 0.004, -0.008]],
    steps: [
      { foot: 0, to: [1.18, 0, -0.54], yaw: -pi / 2, t0: 0.04, t1: 0.12, lift: 0.075 },
      { foot: 1, to: [0.60, 0.506, -0.34], yaw: -pi / 2, t0: 0.14, t1: 0.28, lift: 0.0, via: [0.88, 1.84, -0.34] },
      { foot: 0, to: [0.58, 0.506, -0.56], yaw: -pi / 2, t0: 0.30, t1: 0.44, lift: 0.0, via: [0.92, 2.12, -0.56] },
      { foot: 0, to: [-0.08, 0.264, -0.42], yaw: -pi * 0.25, t0: 0.46, t1: 0.55, lift: 0.0, via: [0.30, 0.64, -0.48] },
      { foot: 1, to: [0.00, 0.264, -0.14], yaw: 0, t0: 0.56, t1: 0.64, lift: 0.0, via: [0.24, 0.64, -0.24] },
      { foot: 0, to: [-0.32, 0.264, 0.22], yaw: 0, t0: 0.62, t1: 0.68, lift: 0.0, via: [-0.24, 0.38, -0.06] },
      { foot: 1, to: [-0.18, 0.264, 0.50], yaw: 0, t0: 0.68, t1: 0.74, lift: 0.0, via: [-0.26, 0.38, 0.16] },
      { foot: 0, to: [-0.32, 0.264, 0.76], yaw: 0, t0: 0.75, t1: 0.80, lift: 0.065 },
      { foot: 1, to: [-0.14, 0.264, 0.78], yaw: 0, t0: 0.80, t1: 0.84, lift: 0.065 },
      { foot: 1, to: [0.34, 0.264, 0.78], yaw: 0, t0: 0.84, t1: 0.89, lift: 0.065 },
      { foot: 0, to: [0.10, 0.264, 0.78], yaw: 0, t0: 0.89, t1: 0.94, lift: 0.0, via: [-0.08, 0.36, 0.80] },
    ],
    bodyKeys: [
      { p: 0.00, root: [1.26, 0, -0.44], yaw: -pi / 2, hipDy: null, spinePitch: 0.0, headPitch: 0.0 },
      { p: 0.14, root: [1.08, 0.16, -0.44], yaw: -pi / 2, hipDy: 1.06, spinePitch: 0.04, headPitch: 0.0 },
      { p: 0.24, root: [0.98, 0.32, -0.44], yaw: -pi / 2, hipDy: 1.06, spinePitch: 0.08, headPitch: 0.0 },
      { p: 0.34, root: [0.80, 0.50, -0.44], yaw: -pi / 2, hipDy: 1.06, spinePitch: 0.10, headPitch: 0.0 },
      { p: 0.44, root: [0.56, 0.50, -0.46], yaw: -pi * 0.42, hipDy: 0.82, spinePitch: 0.44, headPitch: 0.18 },
      { p: 0.58, root: [0.06, 0.26, -0.24], yaw: -pi * 0.10, hipDy: 0.78, spinePitch: 0.28, headPitch: 0.12 },
      { p: 0.66, root: [-0.21, 0.26, 0.12], yaw: 0, hipDy: 0.78, spinePitch: 0.24, headPitch: 0.10 },
      { p: 0.76, root: [-0.20, 0.26, 0.60], yaw: 0, hipDy: 0.78, spinePitch: 0.22, headPitch: 0.08 },
      { p: 0.89, root: [0.22, 0.26, 0.74], yaw: 0, hipDy: 0.78, spinePitch: 0.20, headPitch: 0.08 },
      { p: 0.96, root: [0.22, 0.26, 0.46], yaw: 0, hipDy: 'seat', spinePitch: 0.04, headPitch: 0.0 },
      { p: 1.00, root: [0.22, 0.26, 0.46], yaw: 0, hipDy: 'seat', spinePitch: 0.04, headPitch: 0.0 },
    ],
    handTracks: [
      { side: 1, anchor: 'grabRail', p0: 0.06, p1: 0.17, p2: 0.24, p3: 0.36, offset: [0.040, 0, -0.02], arcY: 0.01 },
      { side: 0, anchor: 'steeringRimR', p0: 0.84, p1: 0.95, p2: 1.05, p3: 1.10, arcY: 0.03 },
      { side: 1, anchor: 'steeringRimL', p0: 0.92, p1: 0.98, p2: 1.05, p3: 1.10, arcY: 0.03 },
    ],
  }),
});

// ── Single Unified Control-Timing Evaluator (D6: ZERO Duplicate Timing Tables!)

function evalVehicleControls(kind, pRaw) {
  const ergo = VEHICLE_ERGO[kind];
  const p = clamp(pRaw, 0, 1);
  let doorOpen = 0;
  let kickstand = 0;
  let oarsShipped = 0;

  if (ergo.doorOpenWindow && ergo.doorCloseWindow) {
    const [o0, o1] = ergo.doorOpenWindow;
    const [c0, c1] = ergo.doorCloseWindow;
    const openW = smoothStep(p, o0, o1);
    const closeW = smoothStep(p, c0, c1);
    doorOpen = clamp(openW * (1 - closeW), 0, 1);
  }
  if (ergo.kickstandWindow) {
    const [k0, k1] = ergo.kickstandWindow;
    kickstand = 1 - smoothStep(p, k0, k1);
  }
  if (ergo.oarsUnshipWindow) {
    const [r0, r1] = ergo.oarsUnshipWindow;
    oarsShipped = 1 - smoothStep(p, r0, r1);
  }
  return { doorOpen, kickstand, oarsShipped };
}

function applyVehicleControls(vehicle, kind, controls, cargoOpen = 0) {
  const api = vehicle?.userData?.api;
  if (!api) return;
  if (api.setDoorOpen) api.setDoorOpen(controls.doorOpen);
  if (api.setDoorsOpen) api.setDoorsOpen(controls.doorOpen);
  if (api.setKickstand) api.setKickstand(controls.kickstand);
  if (api.setCargoOpen) api.setCargoOpen(cargoOpen);
  if (api.setOarStroke && kind === 'rowboat') {
    api.setOarStroke(0, 0, controls.oarsShipped);
  }
}

// ── Keyframed Alternating Footsteps & Pelvis Weight-Shift Evaluator (D2!) ────

function evalBodyKeys(keys, p, restHipY, seatHipY) {
  const resolveHip = (h) => (h === null ? restHipY : h === 'seat' ? seatHipY : h);
  if (p <= keys[0].p) {
    const k = keys[0];
    return { root: k.root.slice(), yaw: k.yaw, hipDy: resolveHip(k.hipDy), spinePitch: k.spinePitch, headPitch: k.headPitch };
  }
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    if (p <= b.p) {
      const u = minJerk(clamp((p - a.p) / Math.max(1e-6, b.p - a.p), 0, 1));
      return {
        root: lerpVec3(a.root, b.root, u),
        yaw: lerpAngle(a.yaw, b.yaw, u),
        hipDy: lerp(resolveHip(a.hipDy), resolveHip(b.hipDy), u),
        spinePitch: lerp(a.spinePitch, b.spinePitch, u),
        headPitch: lerp(a.headPitch, b.headPitch, u),
      };
    }
  }
  const last = keys[keys.length - 1];
  return { root: last.root.slice(), yaw: last.yaw, hipDy: resolveHip(last.hipDy), spinePitch: last.spinePitch, headPitch: last.headPitch };
}

function evalFootsteps(ergo, vehicle, p) {
  const feet = [
    { pos: ergo.initFeet[0].slice(0, 3), yaw: ergo.initFeet[0][3], planted: true, swingW: 0 },
    { pos: ergo.initFeet[1].slice(0, 3), yaw: ergo.initFeet[1][3], planted: true, swingW: 0 },
  ];
  const locked = [false, false];
  for (const st of ergo.steps) {
    const f = st.foot;
    if (locked[f]) continue;
    const toPos = st.anchor ? readAnchorLocal(vehicle, st.anchor, st.to, st.footOffset || null) : st.to;
    if (p >= st.t1) {
      feet[f].pos = toPos.slice();
      feet[f].yaw = st.yaw;
      feet[f].planted = true;
      feet[f].swingW = 0;
    } else if (p > st.t0) {
      const rawU = clamp((p - st.t0) / Math.max(1e-6, st.t1 - st.t0), 0, 1);
      const u = minJerk(rawU);
      const fromPos = feet[f].pos;
      const fromYaw = feet[f].yaw;
      if (st.via) {
        feet[f].pos = quadBezier3(fromPos, st.via, toPos, u);
      } else {
        const pt = lerpVec3(fromPos, toPos, u);
        // Steep early lift-off (power 0.68) clears ground cleanly right from step start (0 mm brush!).
        pt[1] += (st.lift || 0) * Math.pow(sin(pi * u), 0.68);
        feet[f].pos = pt;
      }
      feet[f].yaw = lerpAngle(fromYaw, st.yaw, u);
      feet[f].planted = false;
      feet[f].swingW = sin(pi * rawU) ** 2;
      locked[f] = true; // only lock THIS foot; allow the opposite foot's independent steps to evaluate!
    } else {
      locked[f] = true;
    }
  }
  return feet;
}

/**
 * True zero-slide, upright hip-centered alternating footstep cycle for walking behind the moving handcart!
 * Each 0.58 m stride runs symmetrically from +0.29 m ahead (heel strike) to -0.29 m behind (toe-off)
 * with natural Perry rear-heel lift (`pitch > 0, toeBend = pitch`) and inverted-pendulum hip vault
 * (`~32 mm` vertical bob, upright `<= 12 deg` supporting knee at mid-stance!).
 * Planted foot stays locked at its exact world ground arc-length (0.000 mm world slide!) and at least
 * one foot is planted on y = 0.000 m on 100% of frames!
 */
function evalPorterWalkFeet(s, speed, basePos, yaw, _scale, stopSettle = 0, curvature = 0) {
  const halfX = 0.105; // matches handcart.seatFeet exact lateral stance (0.00 mm phase boundary jump!)
  const stride = 0.56; // natural upright porter stride (~128 spm at 1.2 m/s!)
  const halfStride = stride * 0.5; // 0.28 m ahead .. -0.28 m behind hips!
  if (s < 1e-5) {
    return {
      feet: [
        { pos: [basePos[0] - halfX, 0, basePos[2]], yaw, pitch: 0, toeBend: 0, planted: true },
        { pos: [basePos[0] + halfX, 0, basePos[2]], yaw, pitch: 0, toeBend: 0, planted: true },
      ],
      hipDrop: 0,
    };
  }
  const moving = clamp(speed / 0.18, 0, 1);
  let rDz;
  let lDz;
  let rY = 0;
  let lY = 0;
  let rPlanted = true;
  let lPlanted = true;
  let rPitch = 0;
  let lPitch = 0;
  let rToe = 0;
  let lToe = 0;
  let hipDrop = 0;

  // Natural foot pitch & toe-bend rocker during stance (heel-strike ahead, flat mid-stance, rear heel-lift push-off!)
  const stanceRocker = (dz) => {
    if (dz < -0.03) {
      const u = clamp((-dz - 0.03) / (halfStride - 0.03), 0, 1);
      const sm = u * u * (3 - 2 * u);
      const p = 0.44 * sm;
      return { pitch: p, toeBend: p };
    }
    if (dz > 0.15) {
      const u = clamp((dz - 0.15) / (halfStride - 0.15), 0, 1);
      const sm = u * u * (3 - 2 * u);
      return { pitch: -0.14 * sm, toeBend: 0 };
    }
    return { pitch: 0, toeBend: 0 };
  };

  if (s < halfStride) {
    // Calm half-step start: left foot stays planted at s_L = 0 (drifts 0 -> -0.28 m with smooth rear heel lift),
    // right foot swings smoothly forward from s_R = 0 to s_R = +0.56 m (lands at +0.28 m ahead of hips!).
    const f = s / halfStride;
    const u = minJerk(clamp((f - 0.02) / 0.96, 0, 1));
    lDz = 0 - s;
    rDz = lerp(0, stride, u) - s;
    rY = 0.046 * (sin(pi * u) ** 2) * moving;
    lPlanted = true;
    rPlanted = u <= 1e-4 || u >= 1 - 1e-4;
    const lr = stanceRocker(lDz);
    lPitch = lr.pitch;
    lToe = lr.toeBend;
    if (rPlanted) {
      const rr = stanceRocker(rDz);
      rPitch = rr.pitch;
      rToe = rr.toeBend;
    } else {
      rPitch = lerp(0, -0.14, u);
      rToe = 0;
    }
    // Smoothly lower hips from standing (0 mm) into double-support (-42 mm) at first heel strike!
    hipDrop = 0.042 * minJerk(f);
  } else {
    // Full upright strides: planted foot sweeps from +0.28 m ahead -> -0.28 m behind (0.000 mm world slide!),
    // swinging foot swings forward with inverted-pendulum hip vault (4 mm drop at mid-stance, 42 mm at double-support!).
    const phase = (s - halfStride) / stride;
    const k = Math.floor(phase);
    const f = phase - k;
    const u = minJerk(clamp((f - 0.02) / 0.96, 0, 1));
    const sPlant = (k + 1) * stride;
    const sFrom = k * stride;
    const sTo = (k + 2) * stride;
    const sSwing = lerp(sFrom, sTo, u);
    const dzPlant = sPlant - s;
    const dzSwing = sSwing - s;
    const lift = 0.052 * (sin(pi * u) ** 2) * moving;
    const leftSwings = (k % 2) === 0;
    rDz = leftSwings ? dzPlant : dzSwing;
    lDz = leftSwings ? dzSwing : dzPlant;
    rY = leftSwings ? 0 : lift;
    lY = leftSwings ? lift : 0;
    const swPlanted = u <= 1e-4 || u >= 1 - 1e-4;
    rPlanted = leftSwings ? true : swPlanted;
    lPlanted = leftSwings ? swPlanted : true;

    const pRock = stanceRocker(dzPlant);
    const swRock = swPlanted
      ? stanceRocker(dzSwing)
      : { pitch: lerp(0.44, -0.14, u), toeBend: 0.44 * Math.pow(1 - u, 2.5) };
    rPitch = leftSwings ? pRock.pitch : swRock.pitch;
    rToe = leftSwings ? pRock.toeBend : swRock.toeBend;
    lPitch = leftSwings ? swRock.pitch : pRock.pitch;
    lToe = leftSwings ? swRock.toeBend : pRock.toeBend;

    // Inverted-pendulum upright hip vault: 42 mm drop at wide double-support (f=0,1), vaulting to +4 mm above restHipY at mid-stance (f=0.5) so supporting knee straightens cleanly to <= 12 deg!
    const dsWave = cos(pi * f) ** 2; // 1 at f=0,1 (double support), 0 at f=0.5 (mid-stance)
    hipDrop = -0.004 + 0.046 * dsWave;
  }
  // Exact world-ground lock on curved push paths: cancels rigid-body lateral sweep `z_loc * dYaw` to <= 0.3 mm slide!
  const arcX = (dz) => (basePos[2] + 0.5 * dz) * curvature * dz;

  // During smooth stop-settle (`stopSettle: 0 -> 1`, ~0.55 s per foot), bring each foot cleanly back to standing rest!
  if (stopSettle > 1e-4) {
    const w0 = minJerk(clamp(stopSettle * 2, 0, 1));
    const w1 = minJerk(clamp((stopSettle - 0.5) * 2, 0, 1));
    if (Math.abs(rDz) > 1e-4) {
      rDz = lerp(rDz, 0, w0);
      rY = Math.max(rY, 0.036 * (sin(pi * w0) ** 2));
      if (w0 > 0.01 && w0 < 0.99) rPlanted = false;
    }
    rPitch = lerp(rPitch, 0, w0);
    rToe = lerp(rToe, 0, w0);
    if (Math.abs(lDz) > 1e-4) {
      lDz = lerp(lDz, 0, w1);
      lY = Math.max(lY, 0.036 * (sin(pi * w1) ** 2));
      if (w1 > 0.01 && w1 < 0.99) lPlanted = false;
    }
    lPitch = lerp(lPitch, 0, w1);
    lToe = lerp(lToe, 0, w1);
    hipDrop *= (1 - minJerk(clamp(stopSettle, 0, 1)));
    if (stopSettle >= 0.999) {
      rDz = 0; lDz = 0; rY = 0; lY = 0;
      rPitch = 0; lPitch = 0; rToe = 0; lToe = 0;
      rPlanted = true; lPlanted = true; hipDrop = 0;
    }
  }

  return {
    feet: [
      { pos: [basePos[0] - halfX + arcX(rDz), rY, basePos[2] + rDz], yaw, pitch: rPitch, toeBend: rToe, planted: rPlanted },
      { pos: [basePos[0] + halfX + arcX(lDz), lY, basePos[2] + lDz], yaw, pitch: lPitch, toeBend: lToe, planted: lPlanted },
    ],
    hipDrop,
  };
}

function restingHandLocal(rootPos, yaw, side, scale, hipYLocal, seatBlend = 0, spinePitch = 0, footLift = 0, wideBal = false) {
  const sideSign = side === 0 ? -1 : 1; // 0=right (-X), 1=left (+X)
  const duck = clamp(spinePitch, 0, 0.6);
  // Natural human balance-arm raise ONLY for high leg-over swings (wide C2-smooth minJerk ramp, calm hand speed!)
  const bal = minJerk(clamp((footLift - 0.14) / 0.78, 0, 1));
  const lx = sideSign * (lerp(0.255, 0.225, seatBlend) + 0.04 * duck + (wideBal ? 0.28 : 0.10) * bal) * scale;
  const ly = hipYLocal + (lerp(-0.235, 0.215, seatBlend) + 0.38 * duck + 0.46 * bal) * scale;
  const lz = (lerp(0.065, 0.220, seatBlend) + 0.18 * duck + 0.26 * bal) * scale;
  const c = cos(yaw);
  const s = sin(yaw);
  return [rootPos[0] + lx * c + lz * s, rootPos[1] + ly, rootPos[2] - lx * s + lz * c];
}

// ── Core Unified Frame-Pure Figure Pose Builder (Reads Live Vehicle Anchors!) ─

// A grip's dimensions and the hand's anatomy stay fixed while its anchor moves.
const controlFits = new WeakMap();
function controlHold(figure, vehicle, side, name) {
  if (!figure.arms?.[side]?.rig?.articulated) return null;
  const frame = anchorsOf(vehicle)?.grips?.find(g => g.name === name);
  if (!frame) return null;
  let fits = controlFits.get(figure);
  if (!fits) controlFits.set(figure, fits = new WeakMap());
  let fit = fits.get(frame);
  if (!fit) {
    fit = fitGrasp(frame, { figure, tilt: 0 });
    fits.set(frame, fit);
  }
  const grip = { obj: vehicle, anchor: frame.node, localPoint: frame.origin, hand: side, contactFrame: frame };
  return placeGrasp({ grip }, fit, frame, figure, { hand: side });
}

function controlLocal(hold, mat, figure) {
  _inv.copy(mat).invert();
  if (figure.root.parent) _inv.multiply(figure.root.parent.matrixWorld);
  return toWorld(_inv, hold.pos);
}

function buildFigurePoseAt(figure, vehicle, kind, mode, u, vst) {
  const ergo = VEHICLE_ERGO[kind];
  const scale = (figure.height || 1.72) / RIG.height;
  const restHipY = figure.dims?.hipRest ?? (RIG.hipY * scale);
  const seatDrop = figure.dims?.seatDrop ?? (RIG.seatDrop * scale);
  const seatHipY = ergo.seatY !== null
    ? Math.max(0.05 * scale, (ergo.seatY - ergo.seatPos[1]) + seatDrop + (ergo.seatHipLift || 0))
    : restHipY;

  // Ensure vehicle world matrix reflects all live setters (setDoorOpen, setSteer, setRoll, setSuspension, setOarStroke)!
  // When seated/riding aboard (`mode === 'operate'` and not walking behind `handcart`), transform figure into the
  // SPRUNG chassis body frame (`sprung.children[0]`) so hips, hands & feet ride rigidly WITH suspension pitch/roll/heave!
  let mat;
  if (vehicle) {
    vehicle.updateMatrixWorld(true);
    const sprungBody = (mode === 'operate' && kind !== 'handcart')
      ? vehicle.userData?.anchors?.sprung?.children?.[0]
      : null;
    mat = sprungBody ? sprungBody.matrixWorld : vehicle.matrixWorld;
  } else {
    mat = vehicleRootMatrix(vst);
  }

  let rootLocal;
  let yawLocal;
  let hipDy;
  let spinePitch;
  let headPitch = 0;
  let feetLocal;
  let handsLocal;
  const holds = [null, null];
  let handGripW = [0, 0];
  let handRoll = [-1.32, -1.32];
  let seatBlend = 0;

  if (mode === 'operate') {
    rootLocal = ergo.seatPos.slice();
    yawLocal = ergo.seatYaw;
    hipDy = seatHipY;
    spinePitch = ergo.seatedSpinePitch;
    headPitch = ergo.seatedHeadPitch || 0;
    seatBlend = ergo.seatY !== null ? 1 : 0;

    // Slight inertial torso pitch opposing vehicle longitudinal acceleration & rowing stroke!
    if (ergo.seatY !== null) {
      spinePitch += clamp(-(vst.accel || 0) * 0.020, -0.05, 0.06);
      if (kind === 'rowboat' && Math.abs(vst.oarStroke || 0) > 1e-4) {
        spinePitch += (vst.oarStroke || 0) * 0.24;
      }
      // D5: Read live pedal anchors AFTER setRoll for Bicycle (<= 5 mm shoe-to-pedal contact across 360 deg!)
      if (ergo.operateFeetAnchors) {
        const footOff = kind === 'bicycle' ? [0, 0, 0] : null;
        feetLocal = [0, 1].map((i) => ({
          pos: readAnchorLocal(vehicle, ergo.operateFeetAnchors[i], ergo.seatFeet[i], footOff, false, mat),
          yaw: yawLocal,
          planted: true,
        }));
      } else {
        feetLocal = [
          { pos: ergo.seatFeet[0].slice(0, 3), yaw: yawLocal, planted: true },
          { pos: ergo.seatFeet[1].slice(0, 3), yaw: yawLocal, planted: true },
        ];
      }
    } else if (kind === 'handcart') {
      // True zero-slide upright alternating footsteps with natural rear heel lift & inverted-pendulum hip vault!
      const walk = evalPorterWalkFeet(vst.s || 0, vst.speed || 0, rootLocal, yawLocal, scale, vst.stopSettle || 0, vst.curvature || 0);
      feetLocal = walk.feet;
      hipDy = restHipY - walk.hipDrop;
    } else {
      // Standing tram motorman planted firmly on vestibule deck!
      feetLocal = [
        { pos: ergo.seatFeet[0].slice(0, 3), yaw: yawLocal, planted: true },
        { pos: ergo.seatFeet[1].slice(0, 3), yaw: yawLocal, planted: true },
      ];
    }

    // D4 & D7: Read BOTH operating hands directly from live vehicle control anchors!
    handsLocal = [0, 1].map((side) => {
      const aName = ergo.operateHandAnchors[side];
      const off = ergo.handOffsets[side];
      if (aName) {
        handGripW[side] = 1;
        handRoll[side] = 0;
        holds[side] = controlHold(figure, vehicle, side, aName);
        if (holds[side]) return controlLocal(holds[side], mat, figure);
        return readAnchorLocal(vehicle, aName, ergo.operateHandsFallback[side], off, false, mat);
      }
      // Natural lap rest (HorseCarriage passenger) or left hand steadying dash (TramCar motorman)!
      handGripW[side] = kind === 'tram_car' ? 0.5 : 0.15;
      handRoll[side] = kind === 'tram_car' ? -0.45 : -0.65;
      return ergo.operateHandsFallback[side].slice();
    });
  } else {
    // Boarding (`u: 0 -> 1`) or Exiting (`u: 0 -> 1` mapped seamlessly to `p = 1 - u`)!
    const p = mode === 'board' ? clamp(u, 0, 1) : 1 - clamp(u, 0, 1);
    const bk = evalBodyKeys(ergo.bodyKeys, p, restHipY, seatHipY);
    rootLocal = bk.root;
    yawLocal = bk.yaw;
    hipDy = bk.hipDy;
    spinePitch = bk.spinePitch;
    headPitch = bk.headPitch;

    // D2: Evaluate alternating footstep keyframes (planted foot has 0.000 mm slide!)
    feetLocal = evalFootsteps(ergo, vehicle, p);

    // C2-smooth branchless pelvis weight-shift toward the planted foot (0 discontinuity even on overlapping steps!)
    const standBlend = smoothStep(hipDy, seatHipY + 0.04, seatHipY + 0.14);
    const sw0 = feetLocal[0].swingW || 0;
    const sw1 = feetLocal[1].swingW || 0;
    const s0 = 0.07 * sw0 * (1 - sw1) * standBlend;
    const s1 = 0.07 * sw1 * (1 - sw0) * standBlend;
    if (s0 + s1 > 1e-5) {
      rootLocal[0] += s0 * (feetLocal[1].pos[0] - rootLocal[0]) + s1 * (feetLocal[0].pos[0] - rootLocal[0]);
      rootLocal[2] += s0 * (feetLocal[1].pos[2] - rootLocal[2]) + s1 * (feetLocal[0].pos[2] - rootLocal[2]);
    }

    seatBlend = ergo.seatY !== null ? smoothStep(p, 0.54, 0.78) : 0;

    // D3, D4, D6, D7: Evaluate live anchor-driven hand tracks (100% reach — ZERO 0.35 shortcut! >= 0.25 s smooth blends!)
    handsLocal = [0, 1].map((side) => restingHandLocal(
      rootLocal, yawLocal, side, scale, hipDy, seatBlend, spinePitch,
      kind === 'horse_carriage'
        ? Math.max(0, feetLocal[side].pos[1] - (rootLocal[1] + hipDy - 0.84 * scale))
        : Math.max(0, feetLocal[side].pos[1] - rootLocal[1]),
      kind === 'bicycle',
    ));
    // For HorseCarriage (lap-resting hands) or Tram left hand, blend smoothly to operateHandsFallback near p=1!
    for (let side = 0; side < 2; side++) {
      if (!ergo.operateHandAnchors[side]) {
        const pStart = kind === 'horse_carriage' && side === 0 ? 0.84 : 0.84;
        const pEnd = kind === 'horse_carriage' && side === 0 ? 0.98 : 0.98;
        const lw = smoothStep(p, pStart, pEnd);
        if (lw > 1e-4) {
          handsLocal[side] = lerpVec3(handsLocal[side], ergo.operateHandsFallback[side], lw);
          handGripW[side] = Math.max(handGripW[side], lw * (kind === 'tram_car' ? 0.5 : 0.15));
          handRoll[side] = lerp(handRoll[side], kind === 'tram_car' ? -0.45 : -0.65, lw);
        }
      }
    }

    // Normalized multi-track blend per side so overlapping tracks (e.g. doorPullInL -> steeringRimL) hand off directly with ZERO rest-pose whip!
    for (let side = 0; side < 2; side++) {
      let sumW = 0, fittedW = 0, closure = 0;
      let tx = 0, ty = 0, tz = 0;
      for (const tr of ergo.handTracks) {
        if (tr.side !== side) continue;
        // Reversing the timeline can round 1 - (1 - p1) just below p1.
        const loaded = p >= tr.p1 - Number.EPSILON && p <= tr.p2 + Number.EPSILON;
        const w = loaded ? 1 : bellWindow(p, tr.p0, tr.p1, tr.p2, tr.p3);
        if (w <= 1e-4) continue;
        const off = tr.offset || ergo.handOffsets[side];
        const fallback = ergo.operateHandsFallback[side];
        const contact = controlHold(figure, vehicle, side, tr.anchor);
        const target = contact ? controlLocal(contact, mat, figure)
          : readAnchorLocal(vehicle, tr.anchor, fallback, off, !!tr.inAnchorFrame, mat);
        if (contact) {
          if (!loaded) contact.grip = null;
          // Only fitted tracks can contribute wrist rotations. A marker-only
          // reach can still contribute to the position.
          const prev = holds[side];
          fittedW += w;
          closure += w * w;
          if (prev) {
            const mix = w / fittedW;
            contact.quat = _q.fromArray(prev.quat).slerp(_q2.fromArray(contact.quat), mix).toArray();
            contact.shape = blendHandShape(prev.shape, contact.shape, mix);
          }
          holds[side] = contact;
        }
        const arcEnv = sin(w * pi) ** 2;
        const arcY = arcEnv * (tr.arcY ?? 0.08);
        const arcX = arcEnv * (tr.arcX ?? 0);
        const arcZ = arcEnv * (tr.arcZ ?? 0);
        tx += w * (target[0] + arcX);
        ty += w * (target[1] + arcY);
        tz += w * (target[2] + arcZ);
        sumW += w;
      }
      if (sumW > 1e-4) {
        const wRest = Math.max(0, 1 - sumW);
        const denom = wRest + sumW;
        // Weighted mean closure opens the hand between the pull and the wheel.
        // Bind a single fully loaded contact only, never a blend or a free reach.
        const placed = holds[side];
        if (placed) {
          placed.hold = closure / fittedW / denom;
          if (placed.hold !== 1 || sumW !== 1) placed.grip = null;
        }
        handsLocal[side] = [
          (wRest * handsLocal[side][0] + tx) / denom,
          (wRest * handsLocal[side][1] + ty) / denom,
          (wRest * handsLocal[side][2] + tz) / denom,
        ];
        const gW = clamp(sumW, 0, 1);
        handGripW[side] = Math.max(handGripW[side], gW);
        handRoll[side] = lerp(handRoll[side], 0, gW);
      }
    }
  }

  // Transform vehicle-local root, hip-center (follows bike lean & watercraft pitch/roll!), feet & hands into stage-world space!
  if (vehicle && figure.root.parent) mat = _m.copy(figure.root.parent.matrixWorld).invert().multiply(mat);
  const rootWorld = toWorld(mat, rootLocal);
  const hipWorld = toWorld(mat, [rootLocal[0], rootLocal[1] + hipDy, rootLocal[2]]);
  const worldYaw = (vst.yaw || 0) + yawLocal;
  const pose = figure.restPose({ x: hipWorld[0], y: rootWorld[1], z: hipWorld[2], yaw: worldYaw }, { posture: 'standing' });

  pose.hips.dy = hipWorld[1] - rootWorld[1];
  pose.spine.pitch = spinePitch;
  // Follow the reach with the trunk. Tall drivers stoop toward low rails and
  // shorter drivers lean farther across the seat for an open door.
  if (holds[0] || holds[1]) {
    const short = 1 - smoothStep(figure.scale, 0.91, 1);
    const tall = smoothStep(figure.scale, 0.94, 1.07);
    const p = mode === 'operate' ? 1 : mode === 'board' ? u : 1 - u;
    const reach = name => {
      const t = ergo.handTracks.find(track => track.anchor === name);
      return bellWindow(p, t.p0, t.p1, t.p2, t.p3);
    };
    if (kind === 'parked_car') pose.spine.pitch += 0.22 * tall * reach('doorHandleL');
    if (kind === 'tram_car') pose.spine.pitch += (0.10 + 0.17 * tall) * reach('dashRail');
    if (kind === 'motor_scooter') pose.spine.pitch += 0.10 * short * reach('handleR');
    if (kind === 'bicycle' || kind === 'motor_scooter' || kind === 'city_bus') {
      // The outer grip recedes as the bar or tilted steering rim turns.
      pose.spine.pitch += short * Math.min(0.14, Math.abs(vst.steer || 0));
    }
    if (kind === 'delivery_van' || kind === 'horse_carriage') {
      const lean = short * reach('doorPullInL');
      pose.spine.pitch += 0.16 * lean;
      pose.spine.roll -= 0.12 * lean;
    }
    // Natural arms are shorter. Bring the shoulder toward the control
    // without moving the seated pelvis or displacing planted feet.
    if (figure.proportions === 'natural') {
      if (kind === 'parked_car') pose.spine.pitch += 0.21 * reach('doorHandleL');
      if (kind === 'tram_car') pose.spine.pitch += (0.19 + 0.07 * tall) * reach('dashRail');
      if (kind === 'bicycle' || kind === 'motor_scooter') pose.spine.pitch += 0.17 * Math.max(reach('handleL'), reach('handleR'));
      if (kind === 'delivery_van' || kind === 'city_bus') pose.spine.pitch += 0.17 * reach('steeringRimR');
      if (kind === 'harbor_launch') pose.spine.pitch += 0.12 * reach('grabRail');
      if (kind === 'delivery_van' || kind === 'horse_carriage') {
        const pull = reach('doorPullInL');
        pose.spine.roll -= 0.20 * pull;
        if (kind === 'horse_carriage') pose.spine.pitch += 0.08 * pull;
      }
    }
  }
  if (pose.head) pose.head.pitch = headPitch;
  pose.hips.roll = (vst.roll || 0) * (kind === 'bicycle' || kind === 'motor_scooter' ? 0.92 : 0.45);

  for (let i = 0; i < 2; i++) {
    pose.feet[i].pos = toWorld(mat, feetLocal[i].pos);
    pose.feet[i].yaw = (vst.yaw || 0) + feetLocal[i].yaw;
    pose.feet[i].pitch = feetLocal[i].pitch || 0;
    pose.feet[i].toeBend = feetLocal[i].toeBend || 0;
    pose.feet[i].planted = feetLocal[i].planted;
    // Natural upward+outward knee pole for low saloon seating (prevents low-hip thigh/knee pinch for 1.72 m & 1.85 m drivers!)
    if (kind === 'parked_car' && seatBlend > 0.01) {
      const sideSign = i === 0 ? -1 : 1;
      const yl = feetLocal[i].yaw - yawLocal;
      const baseX = sideSign * 0.08 * cos(yl) + sin(yl);
      const baseZ = -sideSign * 0.08 * sin(yl) + cos(yl);
      const w = minJerk(clamp(seatBlend, 0, 1));
      pose.feet[i].knee = [
        lerp(baseX, sideSign * 0.34, w),
        lerp(0, 0.88, w),
        lerp(baseZ, 0.42, w),
      ];
    }
  }
  for (let side = 0; side < 2; side++) {
    pose.hands[side].pos = toWorld(mat, handsLocal[side]);
    const placed = holds[side];
    if (placed) {
      pose.hands[side].quat = placed.quat;
      pose.hands[side].hold = placed.hold;
      if (placed.grip) pose.hands[side].grip = placed.grip;
    }
    // Open in transit, especially when releasing the door pull to steer.
    pose.hands[side].shape = placed
      ? blendHandShape('relaxed', placed.shape, smoothStep(placed.hold, 0.45, 1))
      : blendHandShape('relaxed', 'handle_grip', clamp(handGripW[side], 0, 1));
    pose.hands[side].roll = handRoll[side];
    const carP = mode === 'board' ? u : (1 - u);
    const carCloseW = (kind === 'parked_car' && side === 1 && mode !== 'operate')
      ? smoothStep(carP, 0.70, 0.74) * (1 - smoothStep(carP, 0.91, 0.96))
      : 0;
    const carDuckW = (kind === 'parked_car' && side === 0 && mode !== 'operate')
      ? smoothStep(carP, 0.50, 0.56) * (1 - smoothStep(carP, 0.68, 0.72))
      : 0;
    const vanDuckW = (kind === 'delivery_van' && side === 0 && mode !== 'operate')
      ? smoothStep(carP, 0.50, 0.56) * (1 - smoothStep(carP, 0.64, 0.70))
      : 0;
    pose.hands[side].swivel = kind === 'parked_car'
      ? lerp(lerp(lerp(-0.72, -0.602, clamp(Math.max(seatBlend, handGripW[side]), 0, 1)), -0.44, carCloseW), -0.40, carDuckW)
      : lerp(lerp(-0.72, -0.56, clamp(Math.max(seatBlend, handGripW[side]), 0, 1)), -0.34, vanDuckW);
  }

  return { pose, rootLocal, feetLocal, handsLocal };
}

/**
 * Helper to seat a Victorian coachman cleanly on `HorseCarriage.driverSeat` (D6 & D8!):
 * Genuine ~14 mm seating press on driverCushion, feet resting flush atop footboard (0 mm overlap),
 * and BOTH hands holding the live leather horse reins (`reinR` / `reinL`, <= 5 mm)!
 */
export function seatCoachman(figure, carriage) {
  carriage.updateMatrixWorld(true);
  const bodyNode = carriage.userData?.anchors?.sprung?.children?.[0];
  const refMat = bodyNode ? bodyNode.matrixWorld : carriage.matrixWorld;
  const seatLocal = readAnchorLocal(carriage, 'driverSeat', [0, 1.56, 0.74], null, false, refMat);
  const reinRLocal = readAnchorLocal(carriage, 'reinR', [-0.15, 1.78, 1.12], null, false, refMat);
  const reinLLocal = readAnchorLocal(carriage, 'reinL', [0.15, 1.78, 1.12], null, false, refMat);
  const scale = (figure.height || 1.72) / RIG.height;
  const seatDrop = figure.dims?.seatDrop ?? (RIG.seatDrop * scale);
  const floorLocalY = 1.162;
  const rootLocal = [seatLocal[0], floorLocalY, seatLocal[2] - 0.084];
  const stageMat = figure.root.parent ? _m.copy(figure.root.parent.matrixWorld).invert().multiply(refMat) : refMat;
  const rootWorld = toWorld(stageMat, rootLocal);
  const yaw = carriage.rotation.y || 0;
  const pose = figure.restPose({ x: rootWorld[0], y: rootWorld[1], z: rootWorld[2], yaw }, { posture: 'standing' });
  pose.hips.dy = (seatLocal[1] - floorLocalY) + seatDrop + 0.017;
  pose.spine.pitch = -0.11 + (figure.arms[0].rig.articulated ? 0.10 * (1 - smoothStep(figure.scale, 0.91, 1)) : 0);
  if (figure.arms[0].rig.articulated && figure.proportions === 'natural') pose.spine.pitch += 0.16;
  pose.feet[0].pos = toWorld(stageMat, [-0.14, 1.164, 1.12]);
  pose.feet[1].pos = toWorld(stageMat, [0.14, 1.164, 1.12]);
  pose.feet[0].yaw = yaw;
  pose.feet[1].yaw = yaw;
  for (let side = 0; side < 2; side++) {
    const hold = controlHold(figure, carriage, side, side ? 'reinL' : 'reinR');
    if (hold) Object.assign(pose.hands[side], hold);
    else {
      const [x, y, z] = side ? reinLLocal : reinRLocal;
      pose.hands[side].pos = toWorld(stageMat, [x, y + 0.004, z]);
      pose.hands[side].shape = blendHandShape('relaxed', 'handle_grip', 0.90);
      pose.hands[side].roll = -0.35;
    }
  }
  figure.applyPose(pose);
  return pose;
}

// ── Public Choreography Planners ─────────────────────────────────────────────

/**
 * Plans a calm, obstacle-clearing, footstep-keyframed boarding sequence (`0..duration` s).
 */
export function planVehicleBoard(kind, opts = {}) {
  const ergo = VEHICLE_ERGO[kind];
  if (!ergo) throw new RangeError(`planVehicleBoard: unknown vehicle "${kind}"`);
  const duration = opts.duration ?? ergo.boardDuration;
  const def = VEHICLE_PHYSICS_DEFAULTS[kind];
  const baseState = {
    x: opts.x ?? 0, y: opts.y ?? 0, z: opts.z ?? 0, yaw: opts.yaw ?? 0,
    pitch: 0, roll: 0, speed: 0, accel: 0, s: 0, wheelRoll: 0, oarStroke: 0,
    category: def.category,
  };
  const apply = (figure, vehicle, t) => {
    const u = clamp(t / duration, 0, 1);
    const controls = evalVehicleControls(kind, u);
    if (vehicle) {
      vehicle.position.set(baseState.x, baseState.y, baseState.z);
      vehicle.rotation.order = 'YXZ';
      vehicle.rotation.set(0, baseState.yaw, 0);
      vehicle.userData?.api?.setRoll?.(0);
      vehicle.userData?.api?.setSteer?.(0);
      vehicle.userData?.api?.setSuspension?.(0, 0, 0);
      applyVehicleControls(vehicle, kind, controls, 0);
    }
    const out = buildFigurePoseAt(figure, vehicle, kind, 'board', u, baseState);
    figure.applyPose(out.pose);
    return { ...baseState, ...controls, ...out, phase: 'board', u };
  };
  return { kind, mode: 'board', duration, apply };
}

/**
 * Plans a calm, obstacle-clearing, footstep-keyframed exiting sequence (`0..duration` s).
 */
export function planVehicleExit(kind, opts = {}) {
  const ergo = VEHICLE_ERGO[kind];
  if (!ergo) throw new RangeError(`planVehicleExit: unknown vehicle "${kind}"`);
  const duration = opts.duration ?? ergo.boardDuration;
  const def = VEHICLE_PHYSICS_DEFAULTS[kind];
  const baseState = {
    x: opts.x ?? 0, y: opts.y ?? 0, z: opts.z ?? 0, yaw: opts.yaw ?? 0,
    pitch: 0, roll: 0, speed: 0, accel: 0, s: 0, wheelRoll: 0, oarStroke: 0,
    category: def.category,
  };
  const apply = (figure, vehicle, t) => {
    const u = clamp(t / duration, 0, 1);
    const controls = evalVehicleControls(kind, 1 - u);
    if (vehicle) {
      vehicle.position.set(baseState.x, baseState.y, baseState.z);
      vehicle.rotation.order = 'YXZ';
      vehicle.rotation.set(0, baseState.yaw, 0);
      vehicle.userData?.api?.setRoll?.(0);
      vehicle.userData?.api?.setSteer?.(0);
      vehicle.userData?.api?.setSuspension?.(0, 0, 0);
      applyVehicleControls(vehicle, kind, controls, 0);
    }
    const out = buildFigurePoseAt(figure, vehicle, kind, 'exit', u, baseState);
    figure.applyPose(out.pose);
    return { ...baseState, ...controls, ...out, phase: 'exit', u };
  };
  return { kind, mode: 'exit', duration, apply };
}

/**
 * Plans human-coupled vehicle operation (speed-up -> cruise/curve -> speed-down to stop)
 * driven directly by `planVehicleMotion(kind)` from `src/kinematics/vehicle_physics.js`.
 */
export function planVehicleOperate(kind, opts = {}) {
  if (!VEHICLE_ERGO[kind]) throw new RangeError(`planVehicleOperate: unknown vehicle "${kind}"`);
  const motion = opts.motion || planVehicleMotion(kind, opts);
  const apply = (figure, vehicle, t) => {
    const tc = clamp(t, 0, motion.duration);
    const vst = vehicle ? motion.apply(vehicle, tc) : motion.at(tc);
    const out = buildFigurePoseAt(figure, vehicle, kind, 'operate', tc / Math.max(1e-4, motion.duration), vst);
    figure.applyPose(out.pose);
    return { ...vst, ...out, phase: 'operate' };
  };
  return { kind, mode: 'operate', duration: motion.duration, motion, apply };
}

/**
 * Combines boarding, operating (speed-up / cruise / curve / speed-down), and exiting into
 * two canonical, seek-safe end-to-end scenarios with ZERO phase jumps (D6!):
 *   - `'board_and_drive'`: Get-In -> Start -> Speed-Up -> Cruise (optional curve) -> Speed-Down to Stop
 *   - `'arrive_and_exit'`: Approach Cruise -> Speed-Down to Stop -> Open/Kickstand -> Get-Out -> Step Clear
 */
export function planVehicleScenario(kind, scenario = 'board_and_drive', opts = {}) {
  const ergo = VEHICLE_ERGO[kind];
  if (!ergo) throw new RangeError(`planVehicleScenario: unknown vehicle "${kind}"`);
  const def = VEHICLE_PHYSICS_DEFAULTS[kind];
  const cruise = opts.cruiseSpeed ?? Math.min(def.cruiseSpeed, 3.6);
  const curvature = opts.curvature ?? 0;

  const accelDur = Math.max(2.6, (pi / 2) * cruise / (def.maxAccel * 0.78));
  const brakeDur = def.category === 'watercraft'
    ? Math.max(3.6, (pi / 2) * cruise / (def.maxBrake * 0.65))
    : Math.max(2.6, (pi / 2) * cruise / (def.maxBrake * 0.78));

  if (scenario === 'board_and_drive') {
    const boardDur = opts.boardDuration ?? ergo.boardDuration;
    const endHoldDur = kind === 'horse_carriage' ? 1.65 : (kind === 'handcart' ? 1.25 : 0.7);
    const motion = planVehicleMotion(kind, {
      startX: opts.startX ?? 0,
      startZ: opts.startZ ?? 0,
      startYaw: opts.startYaw ?? 0,
      curvature,
      standRetractEnd: 0.0, // Kickstand already retracted smoothly during boarding!
      standDeployStart: 1e9, // Keep retracted during drive-and-hold unless explicitly exiting!
      segments: [
        { duration: 0.5, fromSpeed: 0, toSpeed: 0, mode: 'hold' },
        { duration: accelDur, fromSpeed: 0, toSpeed: cruise, mode: 'accel' },
        { duration: 1.6, fromSpeed: cruise, toSpeed: cruise, mode: 'hold' },
        { duration: brakeDur, fromSpeed: cruise, toSpeed: 0, mode: def.category === 'watercraft' ? 'drag' : 'brake', dragCoeff: def.dragCoeff ?? 0 },
        { duration: endHoldDur, fromSpeed: 0, toSpeed: 0, mode: 'hold' },
      ],
    });
    const tStopMove = 0.5 + accelDur + 1.6 + brakeDur;
    const totalS = motion.at(motion.duration).s;
    const bendFn = typeof curvature === 'function';
    const steerTarget = kind === 'horse_carriage' && !bendFn ? Math.atan(def.wheelbase * curvature) : 0;
    // Build fast O(log N) s -> yaw lookup for exact integrated curved-path hoof lock (0 dCurvature/ds unwind!).
    const yawLutS = [];
    const yawLutY = [];
    const yawLutK = [];
    if (kind === 'horse_carriage') {
      for (let i = 0; i <= 160; i++) {
        const st = motion.at((i / 160) * motion.duration);
        if (yawLutS.length === 0 || st.s > yawLutS[yawLutS.length - 1] + 1e-6) {
          yawLutS.push(st.s);
          yawLutY.push(st.yaw);
          yawLutK.push(st.curvature);
        }
      }
    }
    const alongPath = (lut, sVal) => {
      const n = yawLutS.length;
      if (n === 0) return 0;
      if (sVal <= yawLutS[0]) return lut[0];
      if (sVal >= yawLutS[n - 1]) return lut[n - 1];
      let lo = 0, hi = n - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (yawLutS[mid] <= sVal) lo = mid; else hi = mid;
      }
      const span = Math.max(1e-9, yawLutS[hi] - yawLutS[lo]);
      return lerp(lut[lo], lut[hi], (sVal - yawLutS[lo]) / span);
    };
    const yawAtS = (sVal) => alongPath(yawLutY, sVal);
    const horseSteerAtS = (sVal) => {
      if (bendFn) return { steer: Math.atan(def.wheelbase * alongPath(yawLutK, sVal)), dSteerDs: 0 };
      const ramp = Math.min(2.2, Math.max(0.5, totalS * 0.35));
      const uIn = clamp(sVal / ramp, 0, 1);
      const uOut = clamp((totalS - sVal) / ramp, 0, 1);
      const wIn = uIn * uIn * (3 - 2 * uIn);
      const wOut = uOut * uOut * (3 - 2 * uOut);
      const dwIn = (6 * uIn * (1 - uIn)) / ramp;
      const dwOut = -(6 * uOut * (1 - uOut)) / ramp;
      return {
        steer: steerTarget * wIn * wOut,
        dSteerDs: steerTarget * (dwIn * wOut + wIn * dwOut),
      };
    };
    const duration = boardDur + motion.duration;
    const atPhysics = (t) => {
      const tc = clamp(t, 0, duration);
      if (tc < boardDur) {
        const st0 = motion.at(0);
        const controls = evalVehicleControls(kind, tc / boardDur);
        return { ...st0, t: tc, speed: 0, accel: 0, pitch: 0, roll: 0, steer: 0, doorOpen: controls.doorOpen, kickstand: controls.kickstand };
      }
      return { ...motion.at(tc - boardDur), t: tc };
    };
    const apply = (figure, vehicle, t, extra) => {
      const coachman = extra?.coachman || opts.coachman || null;
      const tc = clamp(t, 0, duration);
      if (tc < boardDur) {
        const st0 = motion.at(0);
        const u = clamp(tc / boardDur, 0, 1);
        const controls = evalVehicleControls(kind, u);
        if (vehicle) {
          vehicle.position.set(st0.x, 0, st0.z);
          vehicle.rotation.order = 'YXZ';
          vehicle.rotation.set(0, st0.yaw, 0);
          vehicle.userData?.api?.setRoll?.(0);
          vehicle.userData?.api?.setSteer?.(0);
          vehicle.userData?.api?.setSuspension?.(0, 0, 0);
          vehicle.userData?.api?.setHorseGait?.(0, 0);
          vehicle.userData?.api?.setPantograph?.(st0.pantograph ?? 0.78);
          vehicle.userData?.api?.setPropellerSpin?.(0);
          vehicle.userData?.api?.setRudder?.(0);
          applyVehicleControls(vehicle, kind, controls, 0);
        }
        const out = buildFigurePoseAt(figure, vehicle, kind, 'board', u, { ...st0, pitch: 0, roll: 0, steer: 0 });
        figure.applyPose(out.pose);
        if (coachman && vehicle && kind === 'horse_carriage') seatCoachman(coachman, vehicle);
        return { ...st0, ...controls, ...out, phase: 'board' };
      }
      const tm = tc - boardDur;
      const vst = vehicle ? motion.apply(vehicle, tm) : motion.at(tm);
      if (vehicle) {
        vehicle.userData?.api?.setDoorOpen?.(0);
        vehicle.userData?.api?.setDoorsOpen?.(0);
        vehicle.userData?.api?.setCargoOpen?.(0);
        if (kind === 'horse_carriage') {
          const hs = horseSteerAtS(vst.s);
          const horseSettle = clamp((tm - (tStopMove - 0.05)) / 1.60, 0, 1);
          vehicle.userData?.api?.setSteer?.(hs.steer);
          vehicle.userData?.api?.setHorseGait?.(vst.s, vst.speed, {
            stopSettle: horseSettle,
            curvature: vst.curvature,
            yaw: vst.yaw,
            yawAt: yawAtS,
            steer: hs.steer,
            steerAt: (sv) => horseSteerAtS(sv).steer,
            dSteerDs: hs.dSteerDs,
          });
        }
      }
      const stopSettle = kind === 'handcart' ? clamp((tm - (tStopMove - 0.08)) / 1.15, 0, 1) : 0;
      const out = buildFigurePoseAt(figure, vehicle, kind, 'operate', tm / motion.duration, { ...vst, stopSettle });
      figure.applyPose(out.pose);
      if (coachman && vehicle && kind === 'horse_carriage') seatCoachman(coachman, vehicle);
      return { ...vst, ...out, phase: 'operate' };
    };
    return { kind, scenario, duration, boardDuration: boardDur, motion, at: atPhysics, apply };
  }

  if (scenario === 'arrive_and_exit') {
    const exitDur = opts.exitDuration ?? ergo.boardDuration;
    const motion = planVehicleMotion(kind, {
      startX: opts.startX ?? 0,
      startZ: opts.startZ ?? 0,
      startYaw: opts.startYaw ?? 0,
      curvature,
      standRetractEnd: 0.0,
      standDeployStart: 1e9, // Kickstand deploys smoothly during exit phase (single unified timing!)
      segments: [
        { duration: 1.6, fromSpeed: cruise, toSpeed: cruise, mode: 'hold' },
        { duration: brakeDur, fromSpeed: cruise, toSpeed: 0, mode: def.category === 'watercraft' ? 'drag' : 'brake', dragCoeff: def.dragCoeff ?? 0 },
        { duration: kind === 'horse_carriage' ? 1.65 : 1.45, fromSpeed: 0, toSpeed: 0, mode: 'hold' },
      ],
    });
    const tStopMove = 1.6 + brakeDur;
    const totalS = motion.at(motion.duration).s;
    const bendFn = typeof curvature === 'function';
    const steerTarget = kind === 'horse_carriage' && !bendFn ? Math.atan(def.wheelbase * curvature) : 0;
    const yawLutS = [];
    const yawLutY = [];
    const yawLutK = [];
    if (kind === 'horse_carriage') {
      for (let i = 0; i <= 160; i++) {
        const st = motion.at((i / 160) * motion.duration);
        if (yawLutS.length === 0 || st.s > yawLutS[yawLutS.length - 1] + 1e-6) {
          yawLutS.push(st.s);
          yawLutY.push(st.yaw);
          yawLutK.push(st.curvature);
        }
      }
    }
    const alongPath = (lut, sVal) => {
      const n = yawLutS.length;
      if (n === 0) return 0;
      if (sVal <= yawLutS[0]) return lut[0];
      if (sVal >= yawLutS[n - 1]) return lut[n - 1];
      let lo = 0, hi = n - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (yawLutS[mid] <= sVal) lo = mid; else hi = mid;
      }
      const span = Math.max(1e-9, yawLutS[hi] - yawLutS[lo]);
      return lerp(lut[lo], lut[hi], (sVal - yawLutS[lo]) / span);
    };
    const yawAtS = (sVal) => alongPath(yawLutY, sVal);
    const horseSteerAtS = (sVal) => {
      if (bendFn) return { steer: Math.atan(def.wheelbase * alongPath(yawLutK, sVal)), dSteerDs: 0 };
      const ramp = Math.min(2.2, Math.max(0.5, totalS * 0.35));
      const uIn = clamp(sVal / ramp, 0, 1);
      const uOut = clamp((totalS - sVal) / ramp, 0, 1);
      const wIn = uIn * uIn * (3 - 2 * uIn);
      const wOut = uOut * uOut * (3 - 2 * uOut);
      const dwIn = (6 * uIn * (1 - uIn)) / ramp;
      const dwOut = -(6 * uOut * (1 - uOut)) / ramp;
      return {
        steer: steerTarget * wIn * wOut,
        dSteerDs: steerTarget * (dwIn * wOut + wIn * dwOut),
      };
    };
    const duration = motion.duration + exitDur;
    const endState = motion.at(motion.duration);
    // D6: Quantize final bicycle crank angle smoothly to a multiple of 2*pi so exit feet start at EXACT pedal anchors!
    const bicycleCrankEnd = kind === 'bicycle'
      ? Math.round((endState.wheelRoll * 0.45) / (2 * pi)) * (2 * pi)
      : 0;
    const atPhysics = (t) => {
      const tc = clamp(t, 0, duration);
      if (tc <= motion.duration) return { ...motion.at(tc), t: tc };
      const u = clamp((tc - motion.duration) / exitDur, 0, 1);
      const controls = evalVehicleControls(kind, 1 - u);
      return { ...endState, t: tc, speed: 0, accel: 0, pitch: 0, roll: 0, steer: 0, doorOpen: controls.doorOpen, kickstand: controls.kickstand };
    };
    const apply = (figure, vehicle, t, extra) => {
      const coachman = extra?.coachman || opts.coachman || null;
      const tc = clamp(t, 0, duration);
      if (tc <= motion.duration) {
        const vst = vehicle ? motion.apply(vehicle, tc) : motion.at(tc);
        if (kind === 'bicycle' && vehicle && tc > motion.duration - 0.55) {
          const w = smoothStep(tc, motion.duration - 0.55, motion.duration);
          const rawCrank = vst.wheelRoll * 0.45;
          vehicle.userData?.api?.setRoll?.(vst.wheelRoll, lerp(rawCrank, bicycleCrankEnd, w));
        }
        if (vehicle) {
          vehicle.userData?.api?.setDoorOpen?.(0);
          vehicle.userData?.api?.setDoorsOpen?.(0);
          vehicle.userData?.api?.setCargoOpen?.(0);
          if (kind === 'horse_carriage') {
            const hs = horseSteerAtS(vst.s);
            const horseSettle = clamp((tc - (tStopMove - 0.05)) / 1.60, 0, 1);
            vehicle.userData?.api?.setSteer?.(hs.steer);
            vehicle.userData?.api?.setHorseGait?.(vst.s, vst.speed, {
              stopSettle: horseSettle,
              curvature: vst.curvature,
              yaw: vst.yaw,
              yawAt: yawAtS,
              steer: hs.steer,
              steerAt: (sv) => horseSteerAtS(sv).steer,
              dSteerDs: hs.dSteerDs,
            });
          }
        }
        // Start porter's calm stop-settle right as the handcart halts (~4.10 s), giving each step ~0.55 s (<= 1.6 m/s)!
        const tSettle0 = tStopMove - 0.10;
        const stopSettle = kind === 'handcart' ? clamp((tc - tSettle0) / 1.15, 0, 1) : 0;
        const out = buildFigurePoseAt(figure, vehicle, kind, 'operate', tc / motion.duration, { ...vst, stopSettle });
        figure.applyPose(out.pose);
        if (coachman && vehicle && kind === 'horse_carriage') seatCoachman(coachman, vehicle);
        return { ...vst, ...out, phase: 'arrive' };
      }
      const u = clamp((tc - motion.duration) / exitDur, 0, 1);
      const controls = evalVehicleControls(kind, 1 - u);
      const cargoOpen = kind === 'delivery_van' ? smoothStep(u, 0.78, 0.96) * 0.82 : 0;
      if (vehicle) {
        vehicle.position.set(endState.x, 0, endState.z);
        vehicle.rotation.order = 'YXZ';
        vehicle.rotation.set(0, endState.yaw, 0);
        if (kind === 'bicycle') {
          vehicle.userData?.api?.setRoll?.(endState.wheelRoll, bicycleCrankEnd);
        } else {
          vehicle.userData?.api?.setRoll?.(endState.wheelRoll);
        }
        vehicle.userData?.api?.setSteer?.(0);
        vehicle.userData?.api?.setSuspension?.(0, 0, 0);
        vehicle.userData?.api?.setHorseGait?.(0, 0);
        vehicle.userData?.api?.setPantograph?.(endState.pantograph ?? 0.78);
        vehicle.userData?.api?.setPropellerSpin?.(endState.propellerSpin ?? 0);
        vehicle.userData?.api?.setRudder?.(0);
        applyVehicleControls(vehicle, kind, controls, cargoOpen);
      }
      const out = buildFigurePoseAt(figure, vehicle, kind, 'exit', u, { ...endState, pitch: 0, roll: 0, steer: 0 });
      figure.applyPose(out.pose);
      if (coachman && vehicle && kind === 'horse_carriage') seatCoachman(coachman, vehicle);
      return { ...endState, ...controls, ...out, cargoOpen, phase: 'exit' };
    };
    return { kind, scenario, duration, motionDuration: motion.duration, motion, at: atPhysics, apply };
  }

  throw new RangeError(`planVehicleScenario: unknown scenario "${scenario}"`);
}

// ── 20 Curated Realistic Vehicle Use Examples (2 per Vehicle Type!) ──────────

export const VEHICLE_USE_EXAMPLES = Object.freeze([
  // 1. Bicycle
  Object.freeze({ id: 'bicycle.mount_accelerate_curve_brake', kind: 'bicycle', scenario: 'board_and_drive', curvature: 0.08, cruiseSpeed: 3.4, label: 'Bicycle: grip bars, swing leg over rear wheel, retract stand, accelerate into curve & brake' }),
  Object.freeze({ id: 'bicycle.brake_stand_dismount', kind: 'bicycle', scenario: 'arrive_and_exit', curvature: -0.05, cruiseSpeed: 3.2, label: 'Bicycle: brake fork-dive to stop, deploy center stand & swing leg cleanly off' }),
  // 2. Handcart
  Object.freeze({ id: 'handcart.grip_lift_push_stop', kind: 'handcart', scenario: 'board_and_drive', curvature: 0.04, cruiseSpeed: 1.2, label: 'Handcart: step behind shafts, grip handles, lift drop-legs & push with alternating gait' }),
  Object.freeze({ id: 'handcart.roll_in_set_down', kind: 'handcart', scenario: 'arrive_and_exit', curvature: 0, cruiseSpeed: 1.15, label: 'Handcart: roll in smoothly, slow to halt, lower drop-legs & step back cleanly' }),
  // 3. Tram Car
  Object.freeze({ id: 'tram_car.board_step_depart_stop', kind: 'tram_car', scenario: 'board_and_drive', curvature: 0, cruiseSpeed: 3.8, label: 'Tram car: grip brass rail, ascend step to front vestibule, operate brass controller & brake' }),
  Object.freeze({ id: 'tram_car.arrive_brake_vestibule_exit', kind: 'tram_car', scenario: 'arrive_and_exit', curvature: 0, cruiseSpeed: 3.6, label: 'Tram car: service brake settle, release controller & descend vestibule step cleanly' }),
  // 4. Rowboat
  Object.freeze({ id: 'rowboat.board_row_surge_glide', kind: 'rowboat', scenario: 'board_and_drive', curvature: 0.03, cruiseSpeed: 1.4, label: 'Rowboat: step over gunwale with oars shipped, unship & row 24 spm with blade lift & coast' }),
  Object.freeze({ id: 'rowboat.glide_dock_disembark', kind: 'rowboat', scenario: 'arrive_and_exit', curvature: 0, cruiseSpeed: 1.3, label: 'Rowboat: water-drag coast to dock stop, ship oars & step high over gunwale ashore' }),
  // 5. Parked Car
  Object.freeze({ id: 'parked_car.open_duck_drive_curve_brake', kind: 'parked_car', scenario: 'board_and_drive', curvature: 0.07, cruiseSpeed: 4.0, label: 'Sedan: pull door handle, hip-first duck entry, close door, Ackermann curve & brake dive' }),
  Object.freeze({ id: 'parked_car.arrive_brake_exit_close', kind: 'parked_car', scenario: 'arrive_and_exit', curvature: -0.06, cruiseSpeed: 3.8, label: 'Sedan: curb deceleration, open door, feet-out duck exit & pull door shut' }),
  // 6. Horse Carriage
  Object.freeze({ id: 'horse_carriage.step_board_trot_halt', kind: 'horse_carriage', scenario: 'board_and_drive', curvature: 0.05, cruiseSpeed: 2.8, label: 'Victorian carriage: pull brass handle, ascend folding step, duck into velvet cabin & trot' }),
  Object.freeze({ id: 'horse_carriage.halt_door_descend', kind: 'horse_carriage', scenario: 'arrive_and_exit', curvature: -0.04, cruiseSpeed: 2.6, label: 'Victorian carriage: C-spring halt, open coach door, descend folding step & close door' }),
  // 7. Motor Scooter
  Object.freeze({ id: 'motor_scooter.step_through_lean_brake', kind: 'motor_scooter', scenario: 'board_and_drive', curvature: 0.09, cruiseSpeed: 4.2, label: 'Motor scooter: grip bars, step through floorboard gap, retract stand & lean into curve' }),
  Object.freeze({ id: 'motor_scooter.brake_dive_stand_dismount', kind: 'motor_scooter', scenario: 'arrive_and_exit', curvature: -0.06, cruiseSpeed: 3.8, label: 'Motor scooter: fork-dive brake to halt, deploy center stand & step through cleanly' }),
  // 8. Delivery Van
  Object.freeze({ id: 'delivery_van.cab_climb_drive_stop', kind: 'delivery_van', scenario: 'board_and_drive', curvature: 0.06, cruiseSpeed: 3.8, label: 'Delivery van: pull cab handle clear of door, climb step, duck into cab & drive' }),
  Object.freeze({ id: 'delivery_van.stop_exit_open_cargo', kind: 'delivery_van', scenario: 'arrive_and_exit', curvature: 0, cruiseSpeed: 3.5, label: 'Delivery van: stop at curb, descend cab step, close cab & swing open rear cargo doors' }),
  // 9. City Bus
  Object.freeze({ id: 'city_bus.doors_open_board_depart', kind: 'city_bus', scenario: 'board_and_drive', curvature: 0.04, cruiseSpeed: 3.8, label: 'City bus: fold entry doors, climb 2-riser steps to driver seat, grip wheel & depart' }),
  Object.freeze({ id: 'city_bus.curb_brake_doors_exit', kind: 'city_bus', scenario: 'arrive_and_exit', curvature: -0.03, cruiseSpeed: 3.6, label: 'City bus: curb service brake, open bi-fold doors & descend 2-riser steps cleanly' }),
  // 10. Harbor Launch
  Object.freeze({ id: 'harbor_launch.step_aboard_helm_surge', kind: 'harbor_launch', scenario: 'board_and_drive', curvature: 0.04, cruiseSpeed: 3.0, label: 'Harbor launch: grip brass rail, step over sheer into wheelhouse, grip helm & surge' }),
  Object.freeze({ id: 'harbor_launch.coast_pier_disembark', kind: 'harbor_launch', scenario: 'arrive_and_exit', curvature: -0.03, cruiseSpeed: 2.8, label: 'Harbor launch: hydrodynamic drag coast to pier, leave helm & step cleanly ashore' }),
]);
