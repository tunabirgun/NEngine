/**
 * NEngine Clicking & Pointing Choreography Controller
 *
 * Drives pointing, clicking, scrolling, and physical control actuation across the media and
 * device catalogs with articulated hands (and clean mitt degradation):
 * - Mouse (`planMouseUse` / `poseMouse` / `applyMouse`): contoured wheel mouse and vintage
 *   two-button block mouse — arched palm grip (`mouseGrip`) clearing the desk at all heights,
 *   Fitts-law curved pointer moves, left/right clicks, double-click, click-and-drag, and
 *   index scroll-wheel motion (`mouseScroll` + `setWheel` + optional screen scroll sync).
 * - Trackpad (`planTrackpad` / `poseTrackpad` / `applyTrackpad`): standalone glass trackpad
 *   and laptop pad — smooth 20-60 mm index glides, crisp taps (`pressPad`), and scroll swipes.
 * - Physical controls, remotes & touchscreens (`planPressControl` / `posePressControl` /
 *   `applyPressControl`): wall switches/buttons/bell-pull/thermostat (`createWallControl`),
 *   infrared remote control (`createRemoteControl`), and touchscreens (`createDisplay` /
 *   `createHandheld` / `createLaptop`), with gaze leading the hand and object state driven
 *   strictly from fingertip contact depth.
 */

import * as T from '../core/three.js';
import { clamp, hash01, lerp } from '../core/math.js';
import { anchorsOf } from '../library/anchors.js';
import { HAND_PRESETS } from './figures.js';
import { HAND_POSES } from './hand_poses.js';
import { fitGrasp, placeGrasp } from './hand_grasp.js';
import { createFingerPress, createGripDrift, planHandTransition } from './hand_motion.js';
import { createHandShapeBuffer } from './hand_model.js';
import {
  PI,
  RAD,
  ACTIVITY_HAND_POSES,
  minJerk,
  minJerkWindow,
  smoothBell,
  isArticulated,
  cloneBasePose,
  setPropHeld,
  deskElbowFloor,
  setHandPos,
  setHandQuat,
  worldToStage,
  createStageFrame,
  anchorStageFrame,
  nodeStageFrame,
  alignPropAnchor,
  handQuatFromAxes,
  handQuatFromDorsalAndFingers,
  applyGazeToward,
  applyReachLean,
  applyDeskBreath,
  applyStandingSway,
  figureBasis,
} from './activity_kit.js';

// Pre-allocated scratch variables (zero per-call heap allocations in hot loops).
const _fwd = new T.Vector3();
const _right = new T.Vector3();
const _up = new T.Vector3(0, 1, 0);
const _hX = new T.Vector3();
const _hY = new T.Vector3();
const _hZ = new T.Vector3();
const _pX = new T.Vector3();
const _pY = new T.Vector3();
const _pZ = new T.Vector3();
const _vA = new T.Vector3();
const _vB = new T.Vector3();
const _vC = new T.Vector3();
const _vHandPos = new T.Vector3();
const _vRestPos = new T.Vector3();
const _vHoverPos = new T.Vector3();
const _vPressPos = new T.Vector3();
const _vGaze = new T.Vector3();
const _vRemotePos = new T.Vector3();
const _qHand = new T.Quaternion();
const _qRest = new T.Quaternion();
const _qRemote = new T.Quaternion();
const _qBlend = new T.Quaternion();
const _mBasis = new T.Matrix4();
const _frameA = createStageFrame();
const _frameB = createStageFrame();
const _breathDesk = { rateHz: 0.19, wristLock: true };
const _breathFree = { rateHz: 0.19, wristLock: false };
const _swayOpts = { amp: 0.45 };
const _gazeOpts = { weight: 0.85, maxYaw: 0.42, maxPitch: 0.36, thoraxShare: 0.15 };
const _placeOpts = { hand: 0 };
const _defaultPadUV = Object.freeze([0.50, 0.50]);

function padStartUV(ev) { return ev.kind === 'tap' ? null : ev.from; }
function padEndUV(ev) { return ev.kind === 'tap' ? null : ev.to; }
function touchScreenPt(sf, sw, sh, u, v, dist, outV) {
  return outV.copy(sf.origin)
    .addScaledVector(sf.x, (u - 0.5) * sw)
    .addScaledVector(sf.y, (v - 0.5) * sh)
    .addScaledVector(sf.z, dist);
}

// Fitts-law movement time in seconds for travel `dist` (m) to target width `width` (m).
function fittsDuration(dist, width = 0.014, minDur = 0.34) {
  const id = Math.log2(Math.max(0, dist) / Math.max(0.004, width) + 1);
  return Math.max(minDur, 0.14 + id / 4.2);
}

// ── 1. Mouse Controller ──────────────────────────────────────────────────────

/**
 * Plans a deterministic mouse-use timeline (`move`, `click`, `right_click`, `double_click`,
 * `drag`, `scroll`) on a catalog `createMouse` prop (`contour_mouse_2012` or `block_mouse_1985`).
 */
export function planMouseUse({
  mouse,
  hand = 0,
  screen = null,
  actions = null,
  seed = 'mouse',
} = {}) {
  if (!mouse) throw new RangeError('planMouseUse: mouse is required');
  if (hand !== 0 && hand !== 1) throw new RangeError('planMouseUse: hand must be 0 or 1');
  const info = mouse.userData.info || {};
  const btnTravel = info.button?.travel ?? 0.0008;
  const hasWheel = !info.variant?.includes('block') && mouse.getObjectByName(`${mouse.name}.wheel`) != null;

  // Record initial local position & orientation so seek parity is bit-exact.
  const restLocalPos = mouse.position.clone();
  const restLocalQuat = mouse.quaternion.clone();

  // Primary click uses index (1), secondary uses middle (2) for right hand (swapped for left).
  const leftBtnDigit = hand === 0 ? 1 : 2;
  const rightBtnDigit = hand === 0 ? 2 : 1;
  const pressLeft = createFingerPress(ACTIVITY_HAND_POSES.mouseGrip, leftBtnDigit, {
    travel: 0.0042, down: 0.34, hold: 0.28, enslave: 0.35,
  });
  const pressRight = createFingerPress(ACTIVITY_HAND_POSES.mouseGrip, rightBtnDigit, {
    travel: 0.0042, down: 0.34, hold: 0.28, enslave: 0.35,
  });
  const pressScroll = createFingerPress(ACTIVITY_HAND_POSES.mouseScroll, 1, {
    travel: 0.0055, down: 0.38, hold: 0.16, enslave: 0.22,
  });
  const minClickDur = Math.max(
    pressLeft.minimum('everyday'),
    pressRight.minimum('everyday'),
  ) * 1.25;
  const clickDur = Math.max(0.24, minClickDur);
  const toScroll = planHandTransition(ACTIVITY_HAND_POSES.mouseGrip, ACTIVITY_HAND_POSES.mouseScroll, {
    duration: 0.36, tier: 'everyday',
  });
  const fromScroll = planHandTransition(ACTIVITY_HAND_POSES.mouseScroll, ACTIVITY_HAND_POSES.mouseGrip, {
    duration: 0.36, tier: 'everyday',
  });

  const specs = actions || [
    { kind: 'move', to: [0.032, -0.024] },
    { kind: 'click' },
    { kind: 'move', to: [-0.026, -0.012] },
    { kind: 'double_click' },
    { kind: 'drag', to: [0.028, 0.020] },
    ...(hasWheel ? [{ kind: 'scroll', cycles: 3, angle: 4.2 }] : []),
    { kind: 'move', to: [-0.010, -0.018] },
    { kind: 'right_click' },
    { kind: 'move', to: [0, 0] },
  ];

  const timeline = [];
  let curX = 0;
  let curZ = 0;
  let clock = 0.35;

  for (let i = 0; i < specs.length; i++) {
    const a = specs[i];
    if (a.kind === 'move') {
      const tx = clamp(a.to?.[0] ?? 0, -0.09, 0.09);
      const tz = clamp(a.to?.[1] ?? 0, -0.07, 0.07);
      const dist = Math.hypot(tx - curX, tz - curZ);
      const dur = a.duration ?? fittsDuration(dist, a.targetWidth ?? 0.014, 0.36);
      const bow = (hash01(`${seed}.mb`, i) - 0.5) * Math.min(0.012, dist * 0.28);
      timeline.push({
        kind: 'move',
        from: [curX, curZ],
        to: [tx, tz],
        bow,
        tStart: clock,
        tEnd: clock + dur,
        duration: dur,
      });
      curX = tx;
      curZ = tz;
      clock += dur + 0.14;
    } else if (a.kind === 'click' || a.kind === 'right_click') {
      const dur = Math.max(clickDur, a.duration ?? clickDur);
      timeline.push({
        kind: a.kind,
        button: a.kind === 'right_click' ? 1 : 0,
        pos: [curX, curZ],
        tStart: clock,
        tEnd: clock + dur,
        duration: dur,
      });
      clock += dur + 0.18;
    } else if (a.kind === 'double_click') {
      const gap = 0.04;
      const d1 = Math.max(clickDur, 0.24);
      timeline.push({
        kind: 'double_click',
        pos: [curX, curZ],
        tStart: clock,
        tMid1: clock + d1,
        tStart2: clock + d1 + gap,
        tEnd: clock + 2 * d1 + gap,
        clickDur: d1,
        duration: 2 * d1 + gap,
      });
      clock += 2 * d1 + gap + 0.22;
    } else if (a.kind === 'drag') {
      const tx = clamp(a.to?.[0] ?? 0, -0.09, 0.09);
      const tz = clamp(a.to?.[1] ?? 0, -0.07, 0.07);
      const dist = Math.hypot(tx - curX, tz - curZ);
      const tDown = Math.max(0.14, clickDur * 0.48);
      const tGlide = a.duration ?? fittsDuration(dist, a.targetWidth ?? 0.016, 0.52);
      const tUp = Math.max(0.14, clickDur * 0.48);
      const bow = (hash01(`${seed}.db`, i) - 0.5) * Math.min(0.010, dist * 0.2);
      timeline.push({
        kind: 'drag',
        from: [curX, curZ],
        to: [tx, tz],
        bow,
        tStart: clock,
        tPressEnd: clock + tDown,
        tGlideEnd: clock + tDown + tGlide,
        tEnd: clock + tDown + tGlide + tUp,
        duration: tDown + tGlide + tUp,
      });
      curX = tx;
      curZ = tz;
      clock += tDown + tGlide + tUp + 0.20;
    } else if (a.kind === 'scroll') {
      const cycles = Math.max(1, Math.round(a.cycles ?? 3));
      const cycleDur = Math.max(0.38, pressScroll.minimum('everyday') * 1.45);
      const anglePerCycle = (a.angle ?? (cycles * 1.4)) / cycles;
      const tIn = toScroll.duration;
      const tRoll = cycles * cycleDur;
      const tOut = fromScroll.duration;
      timeline.push({
        kind: 'scroll',
        pos: [curX, curZ],
        cycles,
        cycleDur,
        anglePerCycle,
        scrollPerCycle: a.scrollPerCycle ?? 0.026,
        tStart: clock,
        tRollStart: clock + tIn,
        tRollEnd: clock + tIn + tRoll,
        tEnd: clock + tIn + tRoll + tOut,
        duration: tIn + tRoll + tOut,
      });
      clock += tIn + tRoll + tOut + 0.18;
    }
  }

  return {
    mouse,
    hand,
    screen,
    hasWheel,
    btnTravel,
    restLocalPos,
    restLocalQuat,
    pressLeft,
    pressRight,
    pressScroll,
    toScroll,
    fromScroll,
    drift: createGripDrift(ACTIVITY_HAND_POSES.mouseGrip, { amplitude: 0.45, period: 3.8, seed: 83 }),
    shapeBuf: createHandShapeBuffer(),
    timeline,
    duration: clock + 0.25,
    seed,
  };
}

/**
 * Evaluates a frame-pure mouse-use pose at time `t` (seconds) along `plan`.
 */
export function poseMouse(figure, base, {
  plan,
  t = 0,
  deskTopY = null,
  drive = true,
  gazeWeight = 0.85,
  out = null,
} = {}) {
  if (!plan) throw new RangeError('poseMouse: plan from planMouseUse is required');
  const pose = cloneBasePose(base, out);
  const stage = figure.root.parent;
  const s = figure.dims.scale;
  const tc = clamp(t, 0, plan.duration);
  const hand = plan.hand;
  const api = plan.mouse.userData.api || {};
  const floor = deskElbowFloor(deskTopY, s);

  applyDeskBreath(figure, pose, tc, _breathDesk);

  // Evaluate cumulative mouse displacement `[dx, dz]` (in mouse rest local XZ), button depths,
  // wheel angle, and articulated finger shape purely from `tc`.
  let dx = 0;
  let dz = 0;
  let leftDepth = 0;
  let rightDepth = 0;
  let wheelAngle = 0;
  let screenScroll = 0;
  let activeKind = 'rest';
  let shapeAssigned = false;

  const list = plan.timeline;
  for (let i = 0; i < list.length; i++) {
    const ev = list[i];
    if (tc >= ev.tEnd) {
      if (ev.kind === 'move' || ev.kind === 'drag') {
        dx = ev.to[0];
        dz = ev.to[1];
      } else if (ev.kind === 'scroll') {
        wheelAngle += ev.cycles * ev.anglePerCycle;
        screenScroll += ev.cycles * ev.scrollPerCycle;
      }
      continue;
    }
    if (tc < ev.tStart) break;

    activeKind = ev.kind;
    if (ev.kind === 'move') {
      const u = clamp((tc - ev.tStart) / Math.max(1e-9, ev.duration), 0, 1);
      const k = minJerk(u);
      const ex = ev.to[0] - ev.from[0];
      const ez = ev.to[1] - ev.from[1];
      const len = Math.hypot(ex, ez) || 1;
      const b = smoothBell(u) * ev.bow;
      dx = lerp(ev.from[0], ev.to[0], k) - (ez / len) * b;
      dz = lerp(ev.from[1], ev.to[1], k) + (ex / len) * b;
    } else if (ev.kind === 'click' || ev.kind === 'right_click') {
      dx = ev.pos[0];
      dz = ev.pos[1];
      const u = clamp((tc - ev.tStart) / Math.max(1e-9, ev.duration), 0, 1);
      const press = ev.button === 0 ? plan.pressLeft : plan.pressRight;
      const d = press.depth(u);
      if (ev.button === 0) leftDepth = d;
      else rightDepth = d;
      if (isArticulated(figure)) {
        press.sample(u, plan.shapeBuf);
        shapeAssigned = true;
      }
    } else if (ev.kind === 'double_click') {
      dx = ev.pos[0];
      dz = ev.pos[1];
      let u = -1;
      if (tc <= ev.tMid1) u = clamp((tc - ev.tStart) / ev.clickDur, 0, 1);
      else if (tc >= ev.tStart2) u = clamp((tc - ev.tStart2) / ev.clickDur, 0, 1);
      if (u >= 0) {
        leftDepth = plan.pressLeft.depth(u);
        if (isArticulated(figure)) {
          plan.pressLeft.sample(u, plan.shapeBuf);
          shapeAssigned = true;
        }
      }
    } else if (ev.kind === 'drag') {
      if (tc < ev.tPressEnd) {
        dx = ev.from[0];
        dz = ev.from[1];
        const u = clamp((tc - ev.tStart) / Math.max(1e-9, ev.tPressEnd - ev.tStart), 0, 1) * 0.42;
        leftDepth = plan.pressLeft.depth(u);
        if (isArticulated(figure)) {
          plan.pressLeft.sample(u, plan.shapeBuf);
          shapeAssigned = true;
        }
      } else if (tc <= ev.tGlideEnd) {
        const u = clamp((tc - ev.tPressEnd) / Math.max(1e-9, ev.tGlideEnd - ev.tPressEnd), 0, 1);
        const k = minJerk(u);
        const ex = ev.to[0] - ev.from[0];
        const ez = ev.to[1] - ev.from[1];
        const len = Math.hypot(ex, ez) || 1;
        const b = smoothBell(u) * ev.bow;
        dx = lerp(ev.from[0], ev.to[0], k) - (ez / len) * b;
        dz = lerp(ev.from[1], ev.to[1], k) + (ex / len) * b;
        leftDepth = 1;
        if (isArticulated(figure)) {
          plan.pressLeft.sample(0.48, plan.shapeBuf);
          shapeAssigned = true;
        }
      } else {
        dx = ev.to[0];
        dz = ev.to[1];
        const u = lerp(0.58, 1.0, clamp((tc - ev.tGlideEnd) / Math.max(1e-9, ev.tEnd - ev.tGlideEnd), 0, 1));
        leftDepth = plan.pressLeft.depth(u);
        if (isArticulated(figure)) {
          plan.pressLeft.sample(u, plan.shapeBuf);
          shapeAssigned = true;
        }
      }
    } else if (ev.kind === 'scroll') {
      dx = ev.pos[0];
      dz = ev.pos[1];
      if (tc < ev.tRollStart) {
        const u = clamp((tc - ev.tStart) / Math.max(1e-9, ev.tRollStart - ev.tStart), 0, 1);
        if (isArticulated(figure)) {
          plan.toScroll.sample(u * plan.toScroll.duration, plan.shapeBuf);
          shapeAssigned = true;
        }
      } else if (tc <= ev.tRollEnd) {
        const elapsed = tc - ev.tRollStart;
        const cIdx = Math.min(ev.cycles - 1, Math.floor(elapsed / ev.cycleDur));
        const cu = clamp((elapsed - cIdx * ev.cycleDur) / ev.cycleDur, 0, 1);
        // Wheel rotates strictly during the downward finger-roll stroke (first 55% of cycle).
        const rollProg = minJerk(clamp(cu / 0.55, 0, 1));
        wheelAngle += (cIdx + rollProg) * ev.anglePerCycle;
        screenScroll += (cIdx + rollProg) * ev.scrollPerCycle;
        if (isArticulated(figure)) {
          plan.pressScroll.sample(cu, plan.shapeBuf);
          shapeAssigned = true;
        }
      } else {
        wheelAngle += ev.cycles * ev.anglePerCycle;
        screenScroll += ev.cycles * ev.scrollPerCycle;
        const u = clamp((tc - ev.tRollEnd) / Math.max(1e-9, ev.tEnd - ev.tRollEnd), 0, 1);
        if (isArticulated(figure)) {
          plan.fromScroll.sample(u * plan.fromScroll.duration, plan.shapeBuf);
          shapeAssigned = true;
        }
      }
    }
    break;
  }

  // Apply deterministic mouse prop transform in parent local space (preserves desk yaw!).
  if (drive) {
    _vA.set(dx, 0, dz).applyQuaternion(plan.restLocalQuat);
    plan.mouse.position.copy(plan.restLocalPos).add(_vA);
    plan.mouse.quaternion.copy(plan.restLocalQuat);
    plan.mouse.updateMatrix();
    plan.mouse.updateWorldMatrix(false, true);
    if (typeof api.pressButton === 'function') {
      api.pressButton(0, leftDepth * plan.btnTravel);
      api.pressButton(1, rightDepth * plan.btnTravel);
    }
    if (typeof api.setWheel === 'function') {
      api.setWheel(wheelAngle);
    }
    if (plan.screen && typeof plan.screen.userData?.api?.setScroll === 'function') {
      plan.screen.userData.api.setScroll(screenScroll);
    }
  }

  // Place arched palm directly over the mouse's `palm` anchor with zero desk clipping across heights.
  const palmNode = plan.mouse.userData.anchors?.palm || plan.mouse;
  nodeStageFrame(palmNode, stage, _frameA);
  // Mouse nose is `-Z`, hump normal is `+Y`. Subtle lift ensures all fingertips stay > 1.5 mm above desk at 1.89 m.
  _vHandPos.copy(_frameA.origin).addScaledVector(_frameA.y, 0.002 * s);
  _hZ.copy(_frameA.z).negate().normalize();
  handQuatFromDorsalAndFingers(_frameA.y, _hZ, _qHand);

  const hState = pose.hands[hand];
  setHandPos(hState, _vHandPos.x, _vHandPos.y, _vHandPos.z);
  setHandQuat(hState, _qHand, 1);
  hState.floor = floor;
  hState.swivel = -0.50;
  if (isArticulated(figure)) {
    if (!shapeAssigned) {
      plan.drift.sample(tc, plan.shapeBuf);
    }
    hState.shape = plan.shapeBuf;
  } else {
    hState.shape = HAND_PRESETS.rest_flat;
  }

  // Gaze stays on the monitor/screen (never staring down at the mouse).
  if (plan.screen && anchorsOf(plan.screen)?.screen) {
    anchorStageFrame(anchorsOf(plan.screen).screen, stage, _frameB);
    _vGaze.copy(_frameB.origin)
      .addScaledVector(_frameB.x, dx * 0.6)
      .addScaledVector(_frameB.y, -dz * 0.6);
  } else {
    figureBasis(pose, _fwd, _right);
    _vGaze.set(
      pose.root.x + _fwd.x * 0.65 * s,
      (pose.root.y || 0) + (pose.hips.dy || 0) + 0.56 * s,
      pose.root.z + _fwd.z * 0.65 * s,
    );
  }
  pose.spine.pitch = (pose.spine.pitch || 0) + 0.06;
  applyReachLean(figure, pose, hand, _vHandPos, 1, 0.18);
  _gazeOpts.weight = gazeWeight;
  _gazeOpts.maxYaw = 0.42;
  _gazeOpts.maxPitch = 0.36;
  _gazeOpts.thoraxShare = 0.15;
  applyGazeToward(figure, pose, _vGaze, _gazeOpts);

  pose.activity = pose._actBuf || (pose._actBuf = { kind: 'mouse', action: activeKind, dx: 0, dz: 0, leftDepth: 0, rightDepth: 0, wheelAngle: 0 });
  pose.activity.kind = 'mouse';
  pose.activity.action = activeKind;
  pose.activity.dx = dx;
  pose.activity.dz = dz;
  pose.activity.leftDepth = leftDepth;
  pose.activity.rightDepth = rightDepth;
  pose.activity.wheelAngle = wheelAngle;
  return pose;
}

export function applyMouse(figure, base, opts) {
  return figure.applyPose(poseMouse(figure, base, opts));
}

// ── 2. Trackpad Controller (standalone & laptop) ─────────────────────────────

/**
 * Plans a deterministic sequence of trackpad glides, taps, and scroll swipes on a catalog
 * `createTrackpad` or `createLaptop` prop.
 */
export function planTrackpad({
  trackpad,
  hand = 0,
  screen = null,
  actions = null,
  seed = 'trackpad',
} = {}) {
  if (!trackpad) throw new RangeError('planTrackpad: trackpad is required');
  if (hand !== 0 && hand !== 1) throw new RangeError('planTrackpad: hand must be 0 or 1');
  const api = trackpad.userData.api || {};
  if (typeof api.padPoint !== 'function') {
    throw new RangeError('planTrackpad: trackpad must expose padPoint(u, v) (createTrackpad or createLaptop)');
  }
  const info = trackpad.userData.info || {};
  const padW = info.pad?.width ?? 0.13;
  const padD = info.pad?.depth ?? 0.08;
  const travel = info.pad?.travel ?? 0.0003;
  const targetScreen = screen || (anchorsOf(trackpad)?.screen ? trackpad : null);

  const specs = actions || [
    { kind: 'move', from: [0.32, 0.44], to: [0.68, 0.58] },
    { kind: 'tap', u: 0.68, v: 0.58 },
    { kind: 'swipe', from: [0.50, 0.30], to: [0.50, 0.72] },
    { kind: 'move', from: [0.50, 0.62], to: [0.38, 0.48] },
    { kind: 'tap', u: 0.38, v: 0.48 },
  ];

  const timeline = [];
  let clock = 0.40;
  for (let i = 0; i < specs.length; i++) {
    const a = specs[i];
    if (a.kind === 'move') {
      const from = a.from || [0.45, 0.45];
      const to = a.to || [0.60, 0.55];
      const dist = Math.hypot((to[0] - from[0]) * padW, (to[1] - from[1]) * padD);
      const dur = a.duration ?? fittsDuration(dist, 0.012, 0.42);
      timeline.push({ kind: 'move', from, to, tStart: clock, tTouch: clock + 0.14, tLift: clock + 0.14 + dur, tEnd: clock + 0.28 + dur });
      clock += 0.28 + dur + 0.24;
    } else if (a.kind === 'swipe') {
      const from = a.from || [0.50, 0.30];
      const to = a.to || [0.50, 0.72];
      const dur = a.duration ?? 0.52;
      timeline.push({
        kind: 'swipe',
        from,
        to,
        scrollDist: a.scrollDist ?? 0.036,
        tStart: clock,
        tTouch: clock + 0.16,
        tLift: clock + 0.16 + dur,
        tEnd: clock + 0.32 + dur,
      });
      clock += 0.32 + dur + 0.28;
    } else {
      const dwell = a.dwell ?? 0.10; // ~100 ms tap dwell
      const dip = 0.16;
      timeline.push({
        kind: 'tap',
        u: a.u ?? 0.5,
        v: a.v ?? 0.5,
        tStart: clock,
        tTouch: clock + dip,
        tLift: clock + dip + dwell,
        tEnd: clock + 2 * dip + dwell,
      });
      clock += 2 * dip + dwell + 0.28 + 0.12 * hash01(`${seed}.tp`, i);
    }
  }

  return {
    trackpad,
    hand,
    screen: targetScreen,
    padW,
    padD,
    travel,
    timeline,
    duration: clock + 0.30,
    seed,
  };
}

/**
 * Evaluates a frame-pure trackpad pose at time `t` (seconds) along `plan`.
 */
export function poseTrackpad(figure, base, {
  plan,
  t = 0,
  deskTopY = null,
  drive = true,
  gazeWeight = 0.85,
  out = null,
} = {}) {
  if (!plan) throw new RangeError('poseTrackpad: plan from planTrackpad is required');
  const pose = cloneBasePose(base, out);
  const stage = figure.root.parent;
  const s = figure.dims.scale;
  const tc = clamp(t, 0, plan.duration);
  const hand = plan.hand;
  const api = plan.trackpad.userData.api || {};
  const sideSign = hand === 0 ? 1 : -1;

  applyDeskBreath(figure, pose, tc, _breathDesk);

  const hoverH = 0.018;
  const contactH = 0.0006;
  let curU = 0.50;
  let curV = 0.50;
  let lift = hoverH;
  let pressDepth = 0;
  let scrollTotal = 0;
  let phase = 'hover';

  const list = plan.timeline;
  let handled = false;
  for (let i = 0; i < list.length; i++) {
    const ev = list[i];
    if (tc >= ev.tEnd) {
      if (ev.kind === 'swipe') scrollTotal += ev.scrollDist;
      continue;
    }
    if (tc < ev.tStart) {
      const prev = i > 0 ? list[i - 1] : null;
      const fp = prev ? padEndUV(prev) : _defaultPadUV;
      const fx = fp ? fp[0] : prev.u;
      const fy = fp ? fp[1] : prev.v;
      const tp = padStartUV(ev);
      const tx = tp ? tp[0] : ev.u;
      const ty = tp ? tp[1] : ev.v;
      const t0 = prev ? prev.tEnd : 0;
      const u = clamp((tc - t0) / Math.max(1e-6, ev.tStart - t0), 0, 1);
      const k = minJerk(u);
      curU = lerp(fx, tx, k);
      curV = lerp(fy, ty, k);
      lift = hoverH + smoothBell(u) * 0.008;
      phase = 'travel';
      handled = true;
      break;
    }
    const touchW = minJerkWindow(tc, ev.tStart, ev.tTouch, ev.tLift, ev.tEnd);
    lift = lerp(hoverH, contactH, touchW);
    if (ev.kind === 'tap') {
      curU = ev.u;
      curV = ev.v;
      pressDepth = touchW;
      phase = touchW > 0.7 ? 'tap_contact' : 'tap';
    } else {
      const slideU = minJerk(clamp((tc - ev.tTouch) / Math.max(1e-6, ev.tLift - ev.tTouch), 0, 1));
      curU = lerp(ev.from[0], ev.to[0], slideU);
      curV = lerp(ev.from[1], ev.to[1], slideU);
      if (ev.kind === 'swipe') scrollTotal += ev.scrollDist * slideU;
      phase = touchW > 0.7 ? (ev.kind === 'swipe' ? 'swipe_contact' : 'move_contact') : ev.kind;
    }
    handled = true;
    break;
  }
  if (!handled && list.length > 0) {
    const last = list[list.length - 1];
    const lp = padEndUV(last);
    curU = lp ? lp[0] : last.u;
    curV = lp ? lp[1] : last.v;
    lift = hoverH;
  }

  if (drive) {
    if (typeof api.pressPad === 'function') api.pressPad(pressDepth * plan.travel);
    if (plan.screen && typeof plan.screen.userData?.api?.setScroll === 'function') {
      plan.screen.userData.api.setScroll(scrollTotal);
    }
  }

  // Read live surface point & pad normal directly from `padPoint` and pad plate node.
  const padNode = plan.trackpad.userData.anchors?.plate || plan.trackpad.userData.anchors?.pointer || plan.trackpad;
  nodeStageFrame(padNode, stage, _frameA);
  api.padPoint(curU, curV, _vHandPos);
  worldToStage(stage, _vHandPos, _vHandPos);
  _vHandPos.addScaledVector(_frameA.y, lift);

  // Pitch pointing hand ~30 deg above pad so ONLY the index fingertip meets the glass cleanly.
  _hZ.copy(_frameA.z).multiplyScalar(-0.78).addScaledVector(_frameA.x, -sideSign * 0.34).addScaledVector(_frameA.y, -0.52).normalize();
  _hY.copy(_frameA.y).addScaledVector(_hZ, -_frameA.y.dot(_hZ)).normalize();
  _hX.crossVectors(_hY, _hZ).normalize();
  handQuatFromAxes(_hX, _hY, _hZ, _qHand);

  const hState = pose.hands[hand];
  setHandPos(hState, _vHandPos.x, _vHandPos.y, _vHandPos.z);
  setHandQuat(hState, _qHand, 1);
  // Keep the sleeve above the worktop while the fingertip follows the pad.
  hState.floor = deskTopY == null ? null : deskTopY + 0.034 * s;
  hState.swivel = -0.46;
  hState.shape = isArticulated(figure) ? ACTIVITY_HAND_POSES.tabletPoint : HAND_PRESETS.writing_pinch;

  // Gaze stays on laptop / desk screen.
  if (plan.screen && anchorsOf(plan.screen)?.screen) {
    anchorStageFrame(anchorsOf(plan.screen).screen, stage, _frameB);
    _vGaze.copy(_frameB.origin);
  } else {
    figureBasis(pose, _fwd, _right);
    _vGaze.set(
      pose.root.x + _fwd.x * 0.62 * s,
      (pose.root.y || 0) + (pose.hips.dy || 0) + 0.54 * s,
      pose.root.z + _fwd.z * 0.62 * s,
    );
  }
  pose.spine.pitch = (pose.spine.pitch || 0) + 0.08;
  applyReachLean(figure, pose, hand, _vHandPos, 1, 0.22);
  _gazeOpts.weight = gazeWeight;
  _gazeOpts.maxYaw = 0.42;
  _gazeOpts.maxPitch = 0.44;
  _gazeOpts.thoraxShare = 0.15;
  applyGazeToward(figure, pose, _vGaze, _gazeOpts);

  pose.activity = pose._actBuf || (pose._actBuf = { kind: 'trackpad', phase, u: curU, v: curV, lift, pressDepth, scroll: scrollTotal });
  pose.activity.kind = 'trackpad';
  pose.activity.phase = phase;
  pose.activity.u = curU;
  pose.activity.v = curV;
  pose.activity.lift = lift;
  pose.activity.pressDepth = pressDepth;
  pose.activity.scroll = scrollTotal;
  return pose;
}

export function applyTrackpad(figure, base, opts) {
  return figure.applyPose(poseTrackpad(figure, base, opts));
}

// ── 3. Physical Button, Wall Control, Remote & Touchscreen Controller ────────

function detectControlKind(target) {
  const anchors = target?.userData?.anchors || {};
  const contract = anchorsOf(target) || {};
  const info = target?.userData?.info || {};
  if (anchors.beam && contract.keyPlane) return 'remote';
  if (info.operation?.type === 'control' && Array.isArray(contract.handle)) return 'wall';
  if (contract.screen) return 'touchscreen';
  throw new RangeError('planPressControl: target must be a wall control, remote control, or touchscreen');
}

/**
 * Plans a deterministic control interaction on a wall switch/button/bell-pull/thermostat
 * (`createWallControl`), an infrared remote (`createRemoteControl`), or a touchscreen
 * (`createDisplay`, `createHandheld`, `createLaptop`).
 */
export function planPressControl({
  target,
  hand = 0,
  partIndex = 0,
  screen = null,
  standing = false,
  keys = null,
  points = null,
  dwell = 0.28,
  seed = 'press',
} = {}) {
  if (!target) throw new RangeError('planPressControl: target is required');
  if (hand !== 0 && hand !== 1) throw new RangeError('planPressControl: hand must be 0 or 1');
  const kind = detectControlKind(target);
  const info = target.userData.info || {};
  const contract = anchorsOf(target) || {};

  if (kind === 'remote') {
    const api = target.userData.api || {};
    const travel = info.keyboard?.travel ?? 0.0012;
    const pressThumb = createFingerPress(ACTIVITY_HAND_POSES.remoteHold, 0, {
      travel: 0.0045, down: 0.34, hold: 0.28, enslave: 0.20,
    });
    const minDur = pressThumb.minimum('everyday') * 1.25;
    const keySpecs = keys || [[0, 0], [2, 1], [3, 2], [4, 0]];
    const taps = [];
    let clock = 0.55;
    for (let i = 0; i < keySpecs.length; i++) {
      const spec = keySpecs[i];
      let row = 2, col = 1;
      if (Array.isArray(spec)) { row = spec[0]; col = spec[1]; }
      else if (typeof spec === 'string' && typeof api.keyOf === 'function') {
        const rc = api.keyOf(spec);
        row = rc[0]; col = rc[1];
      }
      const dur = Math.max(0.28, minDur);
      taps.push({ index: i, row, col, tStart: clock, tEnd: clock + dur, duration: dur });
      clock += dur + 0.42 + 0.16 * hash01(`${seed}.rm`, i);
    }
    return {
      target,
      kind,
      hand,
      screen,
      standing,
      travel,
      pressThumb,
      drift: createGripDrift(ACTIVITY_HAND_POSES.remoteHold, { amplitude: 0.65, period: 3.7, seed: 91 }),
      shapeBuf: createHandShapeBuffer(),
      taps,
      duration: clock + 0.35,
      seed,
    };
  }

  if (kind === 'wall') {
    const parts = info.operation.parts;
    const idx = clamp(partIndex, 0, parts.length - 1);
    const part = parts[idx];
    const handleAnchor = contract.handle[part.index];
    const motion = handleAnchor.motion || 'push'; // 'push' | 'pull' | 'turn'
    const isPush = motion === 'push';

    // Comfortable everyday timing: gaze leads -> reach (0.95 s) -> actuate -> dwell -> release -> return (0.95 s).
    const tReachEnd = 0.95;
    const tActDur = motion === 'pull' ? 0.65 : motion === 'turn' ? 0.55 : 0.24;
    const tActEnd = tReachEnd + tActDur;
    const tDwellEnd = tActEnd + Math.max(0.22, dwell);
    const tRelDur = motion === 'pull' ? 0.55 : motion === 'turn' ? 0.35 : 0.22;
    const tRelEnd = tDwellEnd + tRelDur;
    const tEnd = tRelEnd + 0.95;

    const toPoint = planHandTransition(HAND_POSES.relaxed, ACTIVITY_HAND_POSES.tabletPoint, {
      duration: tReachEnd, tier: 'everyday',
    });
    const fromPoint = planHandTransition(ACTIVITY_HAND_POSES.tabletPoint, HAND_POSES.relaxed, {
      duration: 0.95, tier: 'everyday',
    });
    const graspCache = new WeakMap();

    return {
      target,
      kind,
      hand,
      standing,
      part,
      handleAnchor,
      motion,
      isPush,
      tReachEnd,
      tActEnd,
      tDwellEnd,
      tRelEnd,
      tEnd,
      toPoint,
      fromPoint,
      graspCache,
      shapeBuf: createHandShapeBuffer(),
      duration: tEnd,
      seed,
    };
  }

  // Touchscreen pointing & tapping (`createDisplay`, `createHandheld`, `createLaptop`).
  const screenAnchor = contract.screen;
  const pts = points || [[0.42, 0.56], [0.58, 0.44]];
  const tReachEnd = 0.90;
  const toPoint = planHandTransition(HAND_POSES.relaxed, ACTIVITY_HAND_POSES.tabletPoint, {
    duration: tReachEnd, tier: 'everyday',
  });
  const fromPoint = planHandTransition(ACTIVITY_HAND_POSES.tabletPoint, HAND_POSES.relaxed, {
    duration: 0.90, tier: 'everyday',
  });
  const taps = [];
  let clock = tReachEnd;
  for (let i = 0; i < pts.length; i++) {
    const dip = 0.18;
    const hold = Math.max(0.10, dwell * 0.45);
    taps.push({
      index: i,
      u: pts[i][0],
      v: pts[i][1],
      tStart: clock,
      tTouch: clock + dip,
      tLift: clock + dip + hold,
      tEnd: clock + 2 * dip + hold,
    });
    clock += 2 * dip + hold + (i + 1 < pts.length ? 0.48 : 0.10);
  }
  const tReturnStart = clock;
  const tEnd = tReturnStart + 0.90;

  return {
    target,
    kind,
    hand,
    standing,
    screenAnchor,
    tReachEnd,
    tReturnStart,
    toPoint,
    fromPoint,
    taps,
    shapeBuf: createHandShapeBuffer(),
    duration: tEnd,
    seed,
  };
}

function getControlGrasp(plan, figure) {
  let entry = plan.graspCache.get(figure);
  if (!entry) {
    const fit = fitGrasp(plan.handleAnchor, { figure });
    const toGrasp = planHandTransition(HAND_POSES.relaxed, fit.shape, { duration: plan.tReachEnd, tier: 'everyday', figure });
    const fromGrasp = planHandTransition(fit.shape, HAND_POSES.relaxed, { duration: 0.95, tier: 'everyday', figure });
    entry = { fit, toGrasp, fromGrasp };
    plan.graspCache.set(figure, entry);
  }
  return entry;
}

/**
 * Evaluates a frame-pure physical-button, wall-control, remote, or touchscreen pose at `t` (s).
 */
export function posePressControl(figure, base, {
  plan,
  t = 0,
  deskTopY = null,
  drive = true,
  gazeWeight = 0.9,
  out = null,
} = {}) {
  if (!plan) throw new RangeError('posePressControl: plan from planPressControl is required');
  const pose = cloneBasePose(base, out);
  const stage = figure.root.parent;
  const s = figure.dims.scale;
  const tc = clamp(t, 0, plan.duration);
  const hand = plan.hand;
  const sideSign = hand === 0 ? 1 : -1;
  const api = plan.target.userData.api || {};

  if (plan.standing) applyStandingSway(figure, pose, tc, _swayOpts);
  applyDeskBreath(figure, pose, tc, _breathFree);

  // ── A. Infrared Remote Control ─────────────────────────────────────────────
  if (plan.kind === 'remote') {
    figureBasis(pose, _fwd, _right);
    const chestY = (pose.root.y || 0) + (pose.hips.dy || 0) + 0.34 * s;
    _vRemotePos.set(
      pose.root.x + _fwd.x * 0.34 * s + _right.x * sideSign * 0.14 * s,
      chestY,
      pose.root.z + _fwd.z * 0.34 * s + _right.z * sideSign * 0.14 * s,
    );

    // Aim remote `-Z` (IR sender) gently toward `plan.screen` (or slightly upward forward ~18 deg).
    if (plan.screen && anchorsOf(plan.screen)?.screen) {
      anchorStageFrame(anchorsOf(plan.screen).screen, stage, _frameB);
      _vGaze.copy(_frameB.origin);
      _pZ.subVectors(_vRemotePos, _vGaze).normalize(); // remote `-Z` faces screen -> `+Z` away from screen
    } else {
      _vGaze.set(pose.root.x + _fwd.x * 2.5, chestY + 0.35 * s, pose.root.z + _fwd.z * 2.5);
      _pZ.copy(_fwd).multiplyScalar(-0.96).addScaledVector(_up, -0.28).normalize();
    }
    _pX.crossVectors(_up, _pZ).normalize();
    _pY.crossVectors(_pZ, _pX).normalize();
    _mBasis.makeBasis(_pX, _pY, _pZ);
    _qRemote.setFromRotationMatrix(_mBasis);

    // Find active button press.
    let activeTap = null;
    let pressDepth = 0;
    for (let i = 0; i < plan.taps.length; i++) {
      const ev = plan.taps[i];
      if (tc >= ev.tStart && tc <= ev.tEnd) {
        activeTap = ev;
        const u = clamp((tc - ev.tStart) / Math.max(1e-9, ev.duration), 0, 1);
        pressDepth = plan.pressThumb.depth(u);
        break;
      }
      if (ev.tStart > tc) break;
    }

    if (drive) {
      const gripNode = anchorsOf(plan.target)?.grips?.[0]?.node || plan.target;
      alignPropAnchor(plan.target, gripNode, stage, _vRemotePos, _qRemote);
      setPropHeld(plan.target, true);
      if (typeof api.releaseKeys === 'function') api.releaseKeys();
      if (activeTap && pressDepth > 0.05 && typeof api.pressKey === 'function') {
        api.pressKey(activeTap.row, activeTap.col, pressDepth * plan.travel);
      }
    }

    // Cradle remote in palm: dorsal (`+Y_hand`) faces DOWN (`-_pY`), fingers wrap across bottom
    // toward opposite edge (`-sideSign * _pX`), thumb sits directly above the keypad (`+_pY`).
    _hY.copy(_pY).negate();
    _hZ.copy(_pX).multiplyScalar(-sideSign * 0.94).addScaledVector(_pZ, -0.34).normalize();
    _hX.crossVectors(_hY, _hZ).normalize();
    handQuatFromAxes(_hX, _hY, _hZ, _qHand);

    _vHandPos.copy(_vRemotePos).addScaledVector(_pY, 0.013).addScaledVector(_pZ, 0.015);
    const hState = pose.hands[hand];
    setHandPos(hState, _vHandPos.x, _vHandPos.y, _vHandPos.z);
    setHandQuat(hState, _qHand, 1);
    hState.floor = null;
    hState.swivel = -0.44;
    if (isArticulated(figure)) {
      if (activeTap) {
        const u = clamp((tc - activeTap.tStart) / Math.max(1e-9, activeTap.duration), 0, 1);
        plan.pressThumb.sample(u, plan.shapeBuf);
        plan.shapeBuf.joints[0] += (activeTap.col - 1) * 0.06 * pressDepth;
      } else {
        plan.drift.sample(tc, plan.shapeBuf);
      }
      hState.shape = plan.shapeBuf;
    } else {
      hState.shape = HAND_PRESETS.cup_cradle;
    }

    // Gaze remains on the TV/screen, not on the remote.
    _gazeOpts.weight = gazeWeight;
    _gazeOpts.maxYaw = 0.45;
    _gazeOpts.maxPitch = 0.30;
    _gazeOpts.thoraxShare = 0.15;
    applyGazeToward(figure, pose, _vGaze, _gazeOpts);

    pose.activity = pose._actBuf || (pose._actBuf = { kind: 'remote', activeKey: null, pressDepth: 0 });
    pose.activity.kind = 'remote';
    if (activeTap) {
      const kb = pose._actKeyBuf || (pose._actKeyBuf = [0, 0]);
      kb[0] = activeTap.row;
      kb[1] = activeTap.col;
      pose.activity.activeKey = kb;
    } else {
      pose.activity.activeKey = null;
    }
    pose.activity.pressDepth = pressDepth;
    return pose;
  }

  // ── B. Wall Controls (`createWallControl`) ─────────────────────────────────
  if (plan.kind === 'wall') {
    const part = plan.part;
    // Compute normalized actuation `actU` in [0, 1].
    let actU = 0;
    let phase = 'reach';
    if (tc < plan.tReachEnd) {
      phase = 'reach';
      actU = 0;
    } else if (tc < plan.tActEnd) {
      phase = 'actuate';
      actU = minJerk((tc - plan.tReachEnd) / Math.max(1e-9, plan.tActEnd - plan.tReachEnd));
    } else if (tc < plan.tDwellEnd) {
      phase = 'dwell';
      actU = 1;
    } else if (tc < plan.tRelEnd) {
      phase = 'release';
      actU = part.stays ? 1 : 1 - minJerk((tc - plan.tDwellEnd) / Math.max(1e-9, plan.tRelEnd - plan.tDwellEnd));
    } else {
      phase = 'return';
      actU = part.stays ? 1 : 0;
    }

    // Drive control state deterministically BEFORE querying the moving handle anchor!
    const rawValue = actU * part.travel;
    if (drive) {
      const setter = api[part.set];
      if (typeof setter === 'function') {
        if (part.slot != null) setter(part.slot, rawValue);
        else setter(rawValue);
      }
      if (typeof api.setLit === 'function' && part.slot != null) {
        const isLit = rawValue >= part.actuation || (phase === 'return' && tc >= plan.tActEnd) ? 1 : 0;
        api.setLit(part.slot, isLit);
      }
    }

    // Read live handle anchor frame in stage space.
    plan.target.updateWorldMatrix(true, true);
    anchorStageFrame(plan.handleAnchor, stage, _frameA);

    const basePos = base.hands[hand].pos;
    _vRestPos.set(basePos[0], basePos[1], basePos[2]);
    // Hover 42 mm out in front of the wall plate along `+Z` of the control.
    const wallNormal = _vA.set(0, 0, 1).applyQuaternion(plan.target.getWorldQuaternion(_qBlend));
    if (stage) {
      stage.getWorldQuaternion(_qRest);
      wallNormal.applyQuaternion(_qRest.invert());
    }
    wallNormal.normalize();

    const hState = pose.hands[hand];

    if (plan.isPush || plan.motion === 'turn' && plan.handleAnchor.kind === 'lever') {
      // Index-finger pressing / toggling: align fingertip directly onto handle surface along `-wallNormal`.
      _vPressPos.copy(_frameA.origin).addScaledVector(wallNormal, 0.0008);
      _vHoverPos.copy(_vPressPos).addScaledVector(wallNormal, 0.042);

      // Hand fingers point horizontally toward the wall (`-wallNormal`), dorsal up & slightly lateral.
      _hZ.copy(wallNormal).negate().addScaledVector(_up, -0.14).normalize();
      _hY.copy(_up).addScaledVector(_hZ, -_up.dot(_hZ)).normalize();
      _hX.crossVectors(_hY, _hZ).normalize();
      handQuatFromAxes(_hX, _hY, _hZ, _qHand);

      let holdW = 1;
      if (tc < plan.tReachEnd) {
        const u = clamp(tc / Math.max(1e-9, plan.tReachEnd), 0, 1);
        const k = minJerk(u);
        _vHandPos.lerpVectors(_vRestPos, _vHoverPos, k);
        _vHandPos.y += smoothBell(u) * 0.03;
        holdW = minJerk(clamp((u - 0.1) / 0.9, 0, 1));
        if (isArticulated(figure)) {
          plan.toPoint.sample(u * plan.toPoint.duration, plan.shapeBuf);
          hState.shape = plan.shapeBuf;
        } else {
          hState.shape = HAND_PRESETS.writing_pinch;
        }
      } else if (tc < plan.tActEnd) {
        const k = minJerk((tc - plan.tReachEnd) / Math.max(1e-9, plan.tActEnd - plan.tReachEnd));
        _vHandPos.lerpVectors(_vHoverPos, _vPressPos, k);
        hState.shape = isArticulated(figure) ? ACTIVITY_HAND_POSES.tabletPoint : HAND_PRESETS.writing_pinch;
      } else if (tc < plan.tDwellEnd) {
        _vHandPos.copy(_vPressPos);
        hState.shape = isArticulated(figure) ? ACTIVITY_HAND_POSES.tabletPoint : HAND_PRESETS.writing_pinch;
      } else if (tc < plan.tRelEnd) {
        const k = minJerk((tc - plan.tDwellEnd) / Math.max(1e-9, plan.tRelEnd - plan.tDwellEnd));
        _vHandPos.lerpVectors(_vPressPos, _vHoverPos, k);
        hState.shape = isArticulated(figure) ? ACTIVITY_HAND_POSES.tabletPoint : HAND_PRESETS.writing_pinch;
      } else {
        const u = clamp((tc - plan.tRelEnd) / Math.max(1e-9, plan.tEnd - plan.tRelEnd), 0, 1);
        const k = minJerk(u);
        _vHandPos.lerpVectors(_vHoverPos, _vRestPos, k);
        _vHandPos.y += smoothBell(u) * 0.03;
        holdW = 1 - minJerk(clamp(u / 0.9, 0, 1));
        if (isArticulated(figure)) {
          plan.fromPoint.sample(u * plan.fromPoint.duration, plan.shapeBuf);
          hState.shape = plan.shapeBuf;
        } else {
          hState.shape = HAND_PRESETS.relaxed;
        }
      }
      setHandPos(hState, _vHandPos.x, _vHandPos.y, _vHandPos.z);
      setHandQuat(hState, _qHand, holdW);
    } else {
      // Pull (`bell_pull`) or knob turn (`thermostat`): fitted grasp tracking moving handle anchor!
      const { fit, toGrasp, fromGrasp } = getControlGrasp(plan, figure);
      _placeOpts.hand = hand;
      placeGrasp(hState, fit, plan.handleAnchor, figure, _placeOpts);
      _vPressPos.set(hState.pos[0], hState.pos[1], hState.pos[2]);
      _qHand.set(hState.quat[0], hState.quat[1], hState.quat[2], hState.quat[3]);

      let holdW = 1;
      if (tc < plan.tReachEnd) {
        const u = clamp(tc / Math.max(1e-9, plan.tReachEnd), 0, 1);
        const k = minJerk(u);
        _vHandPos.lerpVectors(_vRestPos, _vPressPos, k);
        _vHandPos.y += smoothBell(u) * 0.03;
        holdW = minJerk(clamp((u - 0.1) / 0.9, 0, 1));
        if (isArticulated(figure)) {
          toGrasp.sample(u * toGrasp.duration, plan.shapeBuf);
          hState.shape = plan.shapeBuf;
        } else {
          hState.shape = HAND_PRESETS.handle_grip;
        }
      } else if (tc <= plan.tRelEnd) {
        _vHandPos.copy(_vPressPos);
        hState.shape = isArticulated(figure) ? fit.shape : HAND_PRESETS.handle_grip;
      } else {
        const u = clamp((tc - plan.tRelEnd) / Math.max(1e-9, plan.tEnd - plan.tRelEnd), 0, 1);
        const k = minJerk(u);
        _vHandPos.lerpVectors(_vPressPos, _vRestPos, k);
        _vHandPos.y += smoothBell(u) * 0.03;
        holdW = 1 - minJerk(clamp(u / 0.9, 0, 1));
        if (isArticulated(figure)) {
          fromGrasp.sample(u * fromGrasp.duration, plan.shapeBuf);
          hState.shape = plan.shapeBuf;
        } else {
          hState.shape = HAND_PRESETS.relaxed;
        }
      }
      setHandPos(hState, _vHandPos.x, _vHandPos.y, _vHandPos.z);
      setHandQuat(hState, _qHand, holdW);
    }

    hState.floor = null;
    hState.swivel = -0.38;
    const eng = minJerkWindow(tc, 0, plan.tReachEnd, plan.tRelEnd, plan.tEnd);
    applyReachLean(figure, pose, hand, _vPressPos, eng, 0.24);

    // Gaze leads hand to the wall control ~0.35 s early, holds through check, returns cleanly.
    const gazeEng = minJerkWindow(tc, 0, plan.tReachEnd * 0.65, plan.tDwellEnd + 0.15, plan.tEnd);
    _gazeOpts.weight = gazeWeight * gazeEng;
    _gazeOpts.maxYaw = 0.56;
    _gazeOpts.maxPitch = 0.45;
    _gazeOpts.thoraxShare = 0.18;
    applyGazeToward(figure, pose, _frameA.origin, _gazeOpts);

    pose.activity = pose._actBuf || (pose._actBuf = { kind: 'wall_control', phase, actuation: rawValue, state: null });
    pose.activity.kind = 'wall_control';
    pose.activity.phase = phase;
    pose.activity.actuation = rawValue;
    pose.activity.state = typeof api.stateOf === 'function' ? api.stateOf(rawValue) : null;
    return pose;
  }

  // ── C. Touchscreen Pointing & Pressing ─────────────────────────────────────
  anchorStageFrame(plan.screenAnchor, stage, _frameA);
  const { origin: sO, x: sX, y: sY, z: sZ } = _frameA;
  const sw = plan.screenAnchor.width;
  const sh = plan.screenAnchor.height;

  const basePos = base.hands[hand].pos;
  _vRestPos.set(basePos[0], basePos[1], basePos[2]);
  const hoverD = 0.036;
  const contactD = 0.0006;

  // Hand fingers aim toward the glass (`-sZ`) tilted slightly so ONLY the index tip touches.
  _hZ.copy(sZ).multiplyScalar(-0.84).addScaledVector(sY, 0.34).addScaledVector(sX, -sideSign * 0.24).normalize();
  _hY.copy(_up).addScaledVector(_hZ, -_up.dot(_hZ));
  if (_hY.lengthSq() < 1e-6) _hY.copy(sZ);
  _hY.normalize();
  _hX.crossVectors(_hY, _hZ).normalize();
  handQuatFromAxes(_hX, _hY, _hZ, _qHand);

  const hState = pose.hands[hand];
  let holdW = 1;
  let phase = 'hover';
  let highlight = -1;
  const firstTap = plan.taps[0];
  const lastTap = plan.taps[plan.taps.length - 1];

  if (tc < plan.tReachEnd) {
    phase = 'reach';
    const u = clamp(tc / Math.max(1e-9, plan.tReachEnd), 0, 1);
    const k = minJerk(u);
    touchScreenPt(_frameA, sw, sh, firstTap.u, firstTap.v, hoverD, _vHoverPos);
    _vHandPos.lerpVectors(_vRestPos, _vHoverPos, k);
    _vHandPos.y += smoothBell(u) * 0.028;
    holdW = minJerk(clamp((u - 0.1) / 0.9, 0, 1));
    if (isArticulated(figure)) {
      plan.toPoint.sample(u * plan.toPoint.duration, plan.shapeBuf);
      hState.shape = plan.shapeBuf;
    } else {
      hState.shape = HAND_PRESETS.writing_pinch;
    }
  } else if (tc <= plan.tReturnStart) {
    let curU = lastTap.u, curV = lastTap.v, dist = hoverD;
    for (let i = 0; i < plan.taps.length; i++) {
      const ev = plan.taps[i];
      if (tc >= ev.tEnd) continue;
      if (tc < ev.tStart) {
        const prev = plan.taps[i - 1];
        const u = clamp((tc - prev.tEnd) / Math.max(1e-6, ev.tStart - prev.tEnd), 0, 1);
        curU = lerp(prev.u, ev.u, minJerk(u));
        curV = lerp(prev.v, ev.v, minJerk(u));
        dist = hoverD + smoothBell(u) * 0.010;
        phase = 'travel';
        break;
      }
      curU = ev.u;
      curV = ev.v;
      const w = minJerkWindow(tc, ev.tStart, ev.tTouch, ev.tLift, ev.tEnd);
      dist = lerp(hoverD, contactD, w);
      if (w > 0.7) highlight = ev.index;
      phase = w > 0.7 ? 'contact' : 'tap';
      break;
    }
    touchScreenPt(_frameA, sw, sh, curU, curV, dist, _vHandPos);
    hState.shape = isArticulated(figure) ? ACTIVITY_HAND_POSES.tabletPoint : HAND_PRESETS.writing_pinch;
  } else {
    phase = 'return';
    const u = clamp((tc - plan.tReturnStart) / Math.max(1e-9, plan.duration - plan.tReturnStart), 0, 1);
    const k = minJerk(u);
    touchScreenPt(_frameA, sw, sh, lastTap.u, lastTap.v, hoverD, _vHoverPos);
    _vHandPos.lerpVectors(_vHoverPos, _vRestPos, k);
    _vHandPos.y += smoothBell(u) * 0.028;
    holdW = 1 - minJerk(clamp(u / 0.9, 0, 1));
    if (isArticulated(figure)) {
      plan.fromPoint.sample(u * plan.fromPoint.duration, plan.shapeBuf);
      hState.shape = plan.shapeBuf;
    } else {
      hState.shape = HAND_PRESETS.relaxed;
    }
  }

  if (drive && typeof api.setHighlight === 'function') {
    api.setHighlight(highlight);
  }

  setHandPos(hState, _vHandPos.x, _vHandPos.y, _vHandPos.z);
  setHandQuat(hState, _qHand, holdW);
  hState.floor = null;
  hState.swivel = -0.40;
  const eng = minJerkWindow(tc, 0, plan.tReachEnd, plan.tReturnStart, plan.duration);
  applyReachLean(figure, pose, hand, _vHandPos, eng, 0.26);
  _gazeOpts.weight = gazeWeight * minJerkWindow(tc, 0, plan.tReachEnd * 0.6, plan.tReturnStart, plan.duration);
  _gazeOpts.maxYaw = 0.52;
  _gazeOpts.maxPitch = 0.52;
  _gazeOpts.thoraxShare = 0.16;
  applyGazeToward(figure, pose, sO, _gazeOpts);

  pose.activity = pose._actBuf || (pose._actBuf = { kind: 'touchscreen', phase, highlight });
  pose.activity.kind = 'touchscreen';
  pose.activity.phase = phase;
  pose.activity.highlight = highlight;
  return pose;
}

export function applyPressControl(figure, base, opts) {
  return figure.applyPose(posePressControl(figure, base, opts));
}

export const POINTING_ACTIVITY_CATALOG = Object.freeze({
  planMouseUse,
  poseMouse,
  applyMouse,
  planTrackpad,
  poseTrackpad,
  applyTrackpad,
  planPressControl,
  posePressControl,
  applyPressControl,
});
