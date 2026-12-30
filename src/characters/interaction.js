/**
 * NEngine Interaction Layer — one timeline for a figure and the object it works
 *
 * `planInteraction(figure, object, spec)` turns a choreography into a frozen plan. Planning runs
 * the object through its own setters, reads where its handles really go, places the hands on
 * them, leans the body until the arms reach, and writes everything into tables. Playing the plan
 * only reads the tables, so it is frame-pure, allocates nothing and cannot let a hand and its
 * handle drift apart.
 *
 *   plan.seconds, plan.frames          real duration
 *   plan.sample(t, out)                pose and setter values at `t` seconds, in any order
 *   plan.drive(t)                      poses the object
 *   plan.pose(frame)                   a pose of its own, for `chainMotionPhases`
 *   plan.contacts, plan.events         what touches what, and when
 *   applyInteraction(figure, plan, frame)   object and figure together
 *
 * All positions are stage metres (the frame of `figure.root.parent`), all times seconds from the
 * start of the plan. Hand and foot 0 are the right, 1 the left, as in `figures.js`.
 *
 * A choreography lists:
 *   drives   [{ op, at }]              plans of `planOperation`, each with its start time
 *   body     [{ walk } | { steps } | { stand }]   where the feet and the pelvis go, in order
 *   lean     [{ channel, amount, at: [rise, full, ease, end] }]   trunk and pelvis on top of it
 *   gaze     [{ at, target }]          the head turns first; the figures have no eyes
 *   hands    [[...right], [...left]]   contacts, each with a frame, a grip and its times
 *
 * Timing follows filmed and measured people: the gaze leads the hand by about half a second
 * (Land, Mennie & Rusted 1999), a reach lasts 1.11 path^0.4 s and starts during the last step
 * (`planReachDuration`), and every blend is minimum-jerk (Flash & Hogan 1985).
 */

import * as T from '../core/three.js';
import { DEG, clamp, lerp, wrapAngle, pi, tau } from '../core/math.js';
import { evalReverseFoot, minJerk, planHeadTurnDuration, planReachDuration, planWalkDuration } from '../kinematics/index.js';
import { evalDoorAction, evalLeaf, evalPress } from '../kinematics/leaf_dynamics.js';
import { anchorAxis, anchorPoint, anchorsOf } from '../library/anchors.js';
import { operationOf } from '../library/openings.js';
import { RIG, resolveHandShape } from './figures.js';
import { FOOT_STEP_LIMITS, planFootSteps } from './foot_steps.js';
import { HAND_JOINT_COUNT, copyHandShape, createHandShapeBuffer } from './hand_model.js';
import { createReachGrasp, planHandTransition } from './hand_motion.js';
import { evalCosCruise, planWalk, rootPoint } from './motions.js';
import { createPoseBuffer } from './pose_schema.js';
import { clothSwingForFigure, figureClothSpec, createGarmentLagBuffer } from './cloth_swing.js';

/** Table rate in samples per second: two for every frame at 60 fps. */
export const PLAN_RATE = 120;
const DT = 1 / PLAN_RATE;
const EPS = 1e-9;

const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const UP = V(0, 1, 0);

/** Column offsets of one table row. */
const COL = (() => {
  let at = 0;
  const take = (n) => { const o = at; at += n; return o; };
  const c = { root: take(4), hips: take(6), spine: take(9), head: take(3), chest: take(1), breath: take(1), garment: take(10), feet: [take(11), take(11)], hands: [take(12), take(12)], shapes: [take(9 + HAND_JOINT_COUNT + 3), take(9 + HAND_JOINT_COUNT + 3)] };
  return Object.freeze({ ...c, stride: at });
})();

// ── Small helpers ────────────────────────────────────────────────────────────

/** Rise, hold and fall of a layered movement, `[start, full, ease, end]` in seconds. */
export const swell = (t, [a, b, c, d]) => minJerk((t - a) / Math.max(EPS, b - a)) * (1 - minJerk((t - c) / Math.max(EPS, d - c)));

// Rounded pulse on 0..1 with no speed or acceleration at either end; `p` over `q` skews its peak.
const pulse = (u, p = 3, q = 3) => {
  if (!(u > 0) || u >= 1) return 0;
  const m = p / (p + q);
  return (u ** p * (1 - u) ** q) / (m ** p * (1 - m) ** q);
};

// Hann average over `reach` samples either side.
function smooth(a, reach) {
  const n = a.length;
  const r = Math.max(1, Math.round(reach));
  const w = Float64Array.from({ length: 2 * r + 1 }, (_, i) => 1 + Math.cos((pi * (i - r)) / (r + 1)));
  let sum = 0;
  for (const v of w) sum += v;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = -r; j <= r; j++) s += w[j + r] * a[clamp(i + j, 0, n - 1)];
    out[i] = s / sum;
  }
  return out;
}

// Smooth curve that never falls below `a`: the largest value nearby, averaged over the same window.
function over(a, reach) {
  const n = a.length;
  const r = Math.max(1, Math.round(reach));
  const top = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let m = -Infinity;
    for (let j = Math.max(0, i - r); j <= Math.min(n - 1, i + r); j++) if (a[j] > m) m = a[j];
    top[i] = m;
  }
  return smooth(top, r);
}

/** Stage heading of a horizontal direction. */
export const headingOf = (dx, dz) => Math.atan2(dx, dz);

/** Place of a standing figure: floor point and heading. */
export const stance = (x, z, yaw) => ({ x, z, yaw });

/** Stage point and direction of an object-space point, for authoring. */
export function stageFrameOf(figure, object) {
  object.updateWorldMatrix(true, false);
  const stage = figure.root.parent;
  const m = object.matrixWorld.clone();
  if (stage) { stage.updateWorldMatrix(true, false); m.premultiply(stage.matrixWorld.clone().invert()); }
  const turn = Math.atan2(m.elements[8], m.elements[10]);
  const scale = Math.hypot(m.elements[0], m.elements[1], m.elements[2]);
  return {
    matrix: m, yaw: turn, scale,
    point: (p) => V(...p).applyMatrix4(m),
    direction: (d) => V(...d).transformDirection(m),
  };
}

// ── The object's side of the clock ───────────────────────────────────────────

function readDrive(d, t, out) {
  const { op } = d;
  const local = t - d.at;
  if (op.kind === 'custom') {
    out.value = op.eval(local);
    out.handle = 0;
  } else if (op.kind === 'door') {
    evalDoorAction(local, op.plan, op.state);
    out.value = op.state.angle;
    out.handle = op.state.handle;
  } else if (op.kind === 'press') {
    evalPress(local, op.plan, op.state);
    out.value = op.back ? op.travel - op.state.depth : op.sign * op.state.depth;
    out.handle = 0;
  } else {
    evalLeaf(local, op.plan, op.state);
    out.value = op.state.position;
    out.handle = 0;
  }
  return out;
}

const durationOf = (op) => op.plan.duration;

// One channel per moving part: its plans in order, and the value it holds between them.
function makeChannels(drives) {
  const channels = [];
  for (const d of drives.slice().sort((a, b) => a.at - b.at)) {
    const key = `${d.op.item.set}/${d.op.slot}`;
    let ch = channels.find((c) => c.key === key);
    if (!ch) channels.push(ch = { key, part: d.op.item.id, set: d.op.set, name: d.op.item.set, slot: d.op.slot, turn: d.op.handle, list: [] });
    ch.list.push(d);
  }
  return channels;
}

const _read = { value: 0, handle: 0 };
function readChannels(channels, t, values) {
  let handle = 0;
  for (let i = 0; i < channels.length; i++) {
    const { list } = channels[i];
    let k = 0;
    while (k < list.length - 1 && t >= list[k + 1].at) k++;
    readDrive(list[k], t, _read);
    values[i].value = _read.value;
    if (Math.abs(_read.handle) > Math.abs(handle)) handle = _read.handle;
  }
  return handle;
}

function setChannels(channels, values, handle) {
  for (let i = 0; i < channels.length; i++) {
    const ch = channels[i];
    if (ch.slot === null) ch.set(values[i].value); else ch.set(ch.slot, values[i].value);
  }
  for (let i = 0; i < channels.length; i++) {
    if (channels[i].turn) { channels[i].turn(handle); break; }
  }
}

// Local transforms of everything a setter may move, to leave the object as it was found.
function rememberPose(object) {
  const kept = [];
  object.traverse((o) => { if (o.userData.nxDynamic) kept.push([o, o.position.clone(), o.quaternion.clone(), o.scale.clone()]); });
  return () => {
    for (const [o, p, q, s] of kept) { o.position.copy(p); o.quaternion.copy(q); o.scale.copy(s); }
    object.updateMatrixWorld(true);
  };
}

// ── Where a hand can take hold ───────────────────────────────────────────────

/**
 * A place to touch, as `{ node, at, out, along }` in the node's own space: the point, the
 * direction from the object to the hand, and the axis of the gripped section. `at` may be a
 * function of time, for a hand that slides over a surface while it pushes.
 */
export function handleFrame(object, index, { shift = 0 } = {}) {
  const f = anchorsOf(object).handle[index];
  const along = f.kind === 'ring' ? f.x : f.y;
  return { node: f.node, at: f.origin.map((v, i) => v + along[i] * shift), out: f.z, along, frame: f };
}

/** A point on a hung leaf: `u` metres from the hinge line, `y` above its foot, on the `pull` or `push` face. */
export function leafFrame(object, part, { u, y, side }) {
  const item = operationOf(object).parts[part];
  const hinge = anchorsOf(object).hinge[item.index];
  const s = Math.sign(hinge.x[0]);
  const toward = Math.sign(hinge.z[2]);
  const t = object.userData.info.thickness ?? 0.04;
  const z = side === 'pull' ? 0 : -toward * t;
  const place = (d) => [s * d, y, z];
  return {
    node: item.edge.node, at: typeof u === 'function' ? (time) => place(u(time)) : place(u),
    out: [0, 0, side === 'pull' ? toward : -toward], along: [0, 1, 0], inward: [-s, 0, 0], frame: null,
  };
}

/** A fixed place in the stage, such as a wall or a spot in the air. */
export const fixedFrame = (point, out = [0, 0, 1], along = [0, 1, 0]) => ({ node: null, at: point, out, along, frame: null });

const _w = new T.Matrix4();
function readFrame(f, t, toStage, rows, k) {
  const o = k * 12;
  const p = typeof f.at === 'function' ? f.at(t) : f.at;
  const v = _fv.set(p[0], p[1], p[2]);
  const put = (d, q) => { rows[o + q] = d.x; rows[o + q + 1] = d.y; rows[o + q + 2] = d.z; };
  if (!f.node) {
    put(v, 0);
    put(v.set(...f.out).normalize(), 3);
    put(v.set(...f.along).normalize(), 6);
    put(v.set(...(f.inward || f.along)).normalize(), 9);
    return;
  }
  f.node.updateWorldMatrix(true, false);
  _w.multiplyMatrices(toStage, f.node.matrixWorld);
  put(v.applyMatrix4(_w), 0);
  // A finger on a rocking switch keeps its own direction.
  if (f.steady) { f.steady.updateWorldMatrix(true, false); _w.multiplyMatrices(toStage, f.steady.matrixWorld); }
  put(v.set(...f.out).transformDirection(_w), 3);
  put(v.set(...f.along).transformDirection(_w), 6);
  put(v.set(...(f.inward || f.along)).transformDirection(_w), 9);
}
const _fv = V();

// ── The body's side of the clock ─────────────────────────────────────────────

const FOOT_ROCK = Object.freeze({ stanceFraction: 0.61, worldAdvance: false, heelStrikeAngle: 0.28, ballLiftAngle: 0.46, toePushAngle: 0.14 });

// Heel rise of a planted foot as the body passes ahead of it, turning about the pinned ball.
function heelRise(figure, foot, x, z, out) {
  const s = figure.dims.scale;
  const behind = (x - foot.x) * Math.sin(foot.yaw) + (z - foot.z) * Math.cos(foot.yaw);
  const w = clamp((behind - 0.12 * s) / (0.34 * s));
  if (w <= 0) { out.pitch = 0; out.toe = 0; out.rocker = 2; return out; }
  const r = evalReverseFoot((0.45 + 0.47 * w * w * (3 - 2 * w)) * 0.61, 1.36 * s, 0.05 * s,
    { ankleHeight: figure.dims.ankle, heelZ: -RIG.heel * s, ballZ: RIG.ball * s, toeZ: RIG.toe * s }, FOOT_ROCK);
  out.pitch = -r.footPitch; out.toe = r.toeBend; out.rocker = r.rocker;
  return out;
}

const footAt = (figure, st, i) => {
  const side = i ? 1 : -1;
  const d = figure.dims.stance;
  return { x: st.x + side * d * Math.cos(st.yaw), z: st.z - side * d * Math.sin(st.yaw), yaw: st.yaw + side * 0.08 };
};

const STEP_MIN_TAKE = 0.45;                             // s per step (0.45..0.65 s real-life pace; clears 0.35 s at 24/30/60 fps)
const STEP_MIN_REST = FOOT_STEP_LIMITS.minRest + 0.045; // 0.145 s: clears minRest at 24/30/60 fps
const STEP_MIN_LEAD = 0.18;                             // s pre-step weight load
const STEP_MIN_SETTLE = 0.18;                           // s post-step settle
const STEP_MAX_LAT = 0.56;                              // m at 1.768 m: real-life side-step length (0.30..0.55 m) in 1 pair (2 steps)
const STEP_MAX_PAIR = 0.58;                             // m at 1.768 m: combined lateral + turn arc per pair
const STEP_MAX_FWD = 0.55;                              // m at 1.768 m: forward/back stride per step
const STEP_MAX_TURN = 95 * DEG;                         // rad per 2-step pair
const STEP_MAX_TURN3 = 148 * DEG;                       // rad for a 3-step pivot turn (stays <= 220 deg/s everyday heading rate)

// Smooth curve over `path` stances, used both by `createScript.rootAt` and by `makeSteps`.
function stepsCurve(path, seconds, ramp = 0.42, t0 = 0) {
  const from = path[0];
  const yaws = [from.yaw];
  for (let i = 1; i < path.length; i++) yaws.push(yaws[i - 1] + wrapAngle(path[i].yaw - yaws[i - 1]));
  const pts = path.map((p) => V(p.x, 0, p.z));
  const still = pts.every((p) => p.distanceTo(pts[0]) < 1e-6);
  const curve = still ? null : pts.length === 2 ? new T.LineCurve3(pts[0], pts[1]) : new T.CatmullRomCurve3(pts, false, 'centripetal');
  const knots = pts.map((_, i) => i / (pts.length - 1));
  let pathLen = 0;
  if (curve) {
    const lengths = curve.getLengths(200);
    pathLen = lengths[200];
    if (pts.length > 2) for (let i = 1; i < pts.length - 1; i++) knots[i] = lengths[Math.round((200 * i) / (pts.length - 1))] / pathLen;
  }
  const slope = (j) => (j === 0 || j === knots.length - 1 ? 0 : (yaws[j + 1] - yaws[j - 1]) / (knots[j + 1] - knots[j - 1]));
  const placeU = (p) => {
    const u = clamp(p, 0, 1);
    let i = 0;
    while (i < knots.length - 2 && u > knots[i + 1]) i++;
    const h = knots[i + 1] - knots[i];
    const v = clamp((u - knots[i]) / Math.max(EPS, h));
    const v2 = v * v;
    const v3 = v2 * v;
    const yaw = knots.length === 2 ? yaws[0] + (yaws[1] - yaws[0]) * u
      : (2 * v3 - 3 * v2 + 1) * yaws[i] + (v3 - 2 * v2 + v) * h * slope(i) + (3 * v2 - 2 * v3) * yaws[i + 1] + (v3 - v2) * h * slope(i + 1);
    const q = curve ? curve.getPointAt(u) : pts[0];
    return { x: q.x, z: q.z, yaw };
  };
  let latLen = 0;
  let totalTurn = 0;
  let prev = placeU(0);
  for (let i = 1; i <= 16; i++) {
    const cur = placeU(i / 16);
    const dx = cur.x - prev.x;
    const dz = cur.z - prev.z;
    const midYaw = 0.5 * (prev.yaw + cur.yaw);
    latLen += Math.abs(dx * Math.cos(midYaw) - dz * Math.sin(midYaw));
    totalTurn += Math.abs(cur.yaw - prev.yaw);
    prev = cur;
  }
  const place = (time) => placeU(evalCosCruise(clamp((time - t0) / Math.max(EPS, seconds)), ramp));
  return { placeU, place, pathLen, latLen, totalTurn, end: path[path.length - 1] };
}

// Minimum step count and mode needed for `planFootSteps` to walk `path` at real-life pace.
// Short lateral/diagonal shifts use a 2-step lead-then-close pair; 95..148 deg turns use a 3-step
// pivot turn; longer forward/back paths use alternating strides.
function stepCountOf(figure, info, seconds = 0) {
  const s = figure.dims.scale;
  const effDist = info.pathLen + figure.dims.stance * info.totalTurn;
  if (info.totalTurn > STEP_MAX_TURN && info.totalTurn <= STEP_MAX_TURN3 && info.pathLen <= 0.58 * s) {
    return { mode: 'turn3', pairs: 0, nSteps: 3, stepDist: info.pathLen, turnStep: info.totalTurn };
  }
  const pairsMode = info.latLen > 0.55 * info.pathLen
    || (info.totalTurn > 45 * DEG && info.totalTurn / Math.max(0.1, info.pathLen / s) > 95 * DEG)
    || info.pathLen <= 0.55 * s;
  if (pairsMode) {
    const pairs = Math.max(
      1,
      Math.ceil(info.latLen / (STEP_MAX_LAT * s) - 1e-6),
      Math.ceil(effDist / (STEP_MAX_PAIR * s) - 1e-6),
      Math.ceil(info.totalTurn / STEP_MAX_TURN - 1e-6),
    );
    return { mode: 'pairs', pairs, nSteps: 2 * pairs, stepDist: info.pathLen / pairs, turnStep: info.totalTurn / pairs };
  }
  let nSteps = Math.max(
    2,
    Math.ceil(effDist / (STEP_MAX_FWD * s) - 1e-6) + 1,
    Math.ceil(info.totalTurn / (55 * DEG) - 1e-6) + 1,
  );
  // Long curved walks paced to a moving object (e.g. a revolving door) keep short steps at a cadence of ~0.7 s.
  if (info.pathLen > 0.70 * s && seconds > 2.8) {
    nSteps = Math.max(nSteps, Math.round((seconds - STEP_MIN_LEAD - STEP_MIN_SETTLE) / 0.7));
  }
  return { mode: 'alt', pairs: 0, nSteps, stepDist: info.pathLen / Math.max(1, nSteps - 1), turnStep: info.totalTurn / Math.max(1, nSteps - 1) };
}

// Step take in 0.45..0.65 s scaled to stride length and turn angle so everyday heading/root limits hold.
const minStepTake = (stepDist = 0, turnStep = 0, scale = 1) => Math.max(
  STEP_MIN_TAKE,
  Math.min(0.65, Math.max(0.34 + 0.55 * (stepDist / Math.max(0.5, scale)), Math.sqrt((5.7735 * 0.5 * stepDist) / 2.8))),
  (1.875 * 0.5 * turnStep) / (155 * DEG),
);
const minStepsDuration = (nSteps, stepDist = 0, turnStep = 0, scale = 1) =>
  STEP_MIN_LEAD + STEP_MIN_SETTLE + nSteps * minStepTake(stepDist, turnStep, scale) + (nSteps - 1) * STEP_MIN_REST;

// Smallest ankle/ball distance between two foot placements (m).
function feetPairGap(a, b, ballLen) {
  let least = Infinity;
  for (const ia of [0, ballLen]) for (const ib of [0, ballLen]) {
    const d = Math.hypot(
      a.x + ia * Math.sin(a.yaw) - b.x - ib * Math.sin(b.yaw),
      a.z + ia * Math.cos(a.yaw) - b.z - ib * Math.cos(b.yaw),
    );
    if (d < least) least = d;
  }
  return least;
}

/*
 * Steps in any direction planned with `planFootSteps` from `foot_steps.js`: feet lift one at a
 * time (>= 0.35 s, >= 0.10 s both down between steps), weight shifts over the standing foot, and
 * ankles stay clear while passing. Straight walking stays with `planWalk`.
 */
function makeSteps(figure, spec, t0, feet0) {
  const { path, seconds, ramp = 0.42 } = spec;
  const from = path[0];
  const to = path[path.length - 1];
  const s = figure.dims.scale;
  const ballLen = 0.12 * s;
  const info = stepsCurve(path, seconds, ramp, t0);
  const base = figure.restPose({ x: from.x, y: 0, z: from.z, yaw: from.yaw });
  for (let i = 0; i < 2; i++) {
    base.feet[i].pos = [feet0[i].x, 0, feet0[i].z];
    base.feet[i].yaw = feet0[i].yaw;
    base.feet[i].planted = true;
  }

  const buildList = (mode, pairs, nSteps, stepDist, turnStep, dur, flipLead = false) => {
    const baseTake = minStepTake(stepDist, turnStep, s);
    const minDur = minStepsDuration(nSteps, stepDist, turnStep, s);
    const extra = Math.max(0, dur - minDur);
    const lead = Math.min(0.28, STEP_MIN_LEAD + extra * 0.08);
    const settle = Math.min(0.30, STEP_MIN_SETTLE + extra * 0.08);
    const used = lead + settle;
    const avail = Math.max(nSteps * baseTake + (nSteps - 1) * STEP_MIN_REST, dur - used);
    const scaleT = avail / (nSteps * baseTake + (nSteps - 1) * STEP_MIN_REST);
    const take = baseTake * scaleT;
    const rest = STEP_MIN_REST * scaleT;
    const curFoot = [
      { x: feet0[0].x, z: feet0[0].z, yaw: feet0[0].yaw },
      { x: feet0[1].x, z: feet0[1].z, yaw: feet0[1].yaw },
    ];
    const targetFoot = (foot, st, extraW = 0) => {
      const side = foot ? 1 : -1;
      const d = figure.dims.stance + extraW;
      const f = { x: st.x + side * d * Math.cos(st.yaw), z: st.z - side * d * Math.sin(st.yaw), yaw: st.yaw + side * 0.08 };
      return { x: f.x, z: f.z, yaw: curFoot[foot].yaw + wrapAngle(f.yaw - curFoot[foot].yaw) };
    };
    const list = [];
    let curT = lead;
    if (mode === 'turn3') {
      const st0 = info.placeU(0);
      const stMid = info.placeU(0.55);
      const stEnd = info.placeU(1);
      const dYaw = stEnd.yaw - st0.yaw;
      let near = dYaw >= 0 ? 1 : 0;
      if (flipLead) near = 1 - near;
      const far = 1 - near;
      const f1 = targetFoot(near, stMid, 0.055 * s);
      const f2 = targetFoot(far, stEnd, 0);
      const f3 = targetFoot(near, stEnd, 0);
      const t1 = Math.max(STEP_MIN_TAKE, take * 0.88);
      const t2 = Math.max(minStepTake(stepDist, Math.abs(dYaw), s), take * 1.08);
      const t3 = Math.max(STEP_MIN_TAKE, take * 0.86);
      list.push(
        { foot: near, at: curT, take: t1, x: f1.x, z: f1.z, yaw: f1.yaw, ball: false },
        { foot: far, at: curT + t1 + rest, take: t2, x: f2.x, z: f2.z, yaw: f2.yaw, ball: false },
        { foot: near, at: curT + t1 + rest + t2 + rest, take: t3, x: f3.x, z: f3.z, yaw: f3.yaw, ball: false },
      );
    } else if (mode === 'pairs') {
      let prevSt = info.placeU(0);
      for (let j = 0; j < pairs; j++) {
        const st = info.placeU((j + 1) / pairs);
        const f0 = targetFoot(0, st);
        const f1 = targetFoot(1, st);
        const gap0 = feetPairGap(f0, curFoot[1], ballLen);
        const gap1 = feetPairGap(f1, curFoot[0], ballLen);
        const dYaw = st.yaw - prevSt.yaw;
        let leadFoot;
        if (Math.abs(gap0 - gap1) > 0.008 * s) leadFoot = gap0 > gap1 ? 0 : 1;
        else if (Math.abs(dYaw) > 0.05) leadFoot = dYaw > 0 ? 1 : 0;
        else leadFoot = spec.first ?? (j % 2);
        if (flipLead) leadFoot = 1 - leadFoot;
        const trailFoot = 1 - leadFoot;
        const fLead = leadFoot ? f1 : f0;
        const fTrail = trailFoot ? f1 : f0;
        const dx = st.x - prevSt.x;
        const dz = st.z - prevSt.z;
        const ball = Math.abs(dYaw) > 25 * DEG && Math.hypot(dx, dz) < 0.15 * s;
        list.push(
          { foot: leadFoot, at: curT, take, x: fLead.x, z: fLead.z, yaw: fLead.yaw, ball: false },
          { foot: trailFoot, at: curT + take + rest, take, x: fTrail.x, z: fTrail.z, yaw: fTrail.yaw, ball },
        );
        curFoot[leadFoot] = fLead;
        curFoot[trailFoot] = fTrail;
        curT += 2 * (take + rest);
        prevSt = st;
      }
    } else {
      const st1 = info.placeU(1 / (nSteps - 1));
      const gap0 = feetPairGap(targetFoot(0, st1), curFoot[1], ballLen);
      const gap1 = feetPairGap(targetFoot(1, st1), curFoot[0], ballLen);
      let first = spec.first ?? (Math.abs(gap0 - gap1) > 0.008 * s ? (gap0 > gap1 ? 0 : 1) : 0);
      if (flipLead) first = 1 - first;
      const room = (spec.wide ?? (info.totalTurn > 100 * DEG ? 0.016 : 0)) * s; // feet a little apart, on a tight arc or where asked, so that the legs pass
      for (let k = 0; k < nSteps; k++) {
        const foot = (first + k) % 2;
        const u = k >= nSteps - 2 ? 1 : (k + 1) / (nSteps - 1);
        const st = info.placeU(u);
        const f = targetFoot(foot, st, k < nSteps - 2 ? room : 0);
        list.push({ foot, at: curT, take, x: f.x, z: f.z, yaw: f.yaw, ball: false });
        curFoot[foot] = f;
        curT += take + rest;
      }
    }
    return { list, lead, settle };
  };

  const baseMode = stepCountOf(figure, info, seconds);
  const effDist = info.pathLen + figure.dims.stance * info.totalTurn;
  const pFallback = Math.max(
    (baseMode.pairs || 1) + 1,
    Math.ceil(info.latLen / (STEP_MAX_LAT * s)),
    Math.ceil(effDist / (STEP_MAX_PAIR * s)),
    Math.ceil(info.totalTurn / STEP_MAX_TURN),
  );
  const tries = [
    { ...baseMode, flip: false },
    { ...baseMode, flip: true },
    { mode: 'pairs', pairs: pFallback, nSteps: 2 * pFallback, stepDist: info.pathLen / pFallback, turnStep: info.totalTurn / pFallback, flip: false },
    { mode: 'pairs', pairs: pFallback + 1, nSteps: 2 * (pFallback + 1), stepDist: info.pathLen / (pFallback + 1), turnStep: info.totalTurn / (pFallback + 1), flip: false },
  ];
  let fsPlan = null;
  let lastErr = null;
  for (const tr of tries) {
    const dur = Math.max(seconds, minStepsDuration(tr.nSteps, tr.stepDist, tr.turnStep, s));
    const { list, lead, settle } = buildList(tr.mode, tr.pairs, tr.nSteps, tr.stepDist, tr.turnStep, dur, tr.flip);
    // The outer foot of a pivot turn must not have to stride further than a real step.
    if (tr.mode === 'turn3' && Math.hypot(list[1].x - feet0[list[1].foot].x, list[1].z - feet0[list[1].foot].z) > STEP_MAX_FWD * s) continue;
    try {
      fsPlan = planFootSteps(figure, base, list, { lead: Math.max(0.32, lead), settle, chestLead: 0, headLead: 0, legRoom: 0.006 });
      break;
    } catch (err) {
      if (!(err instanceof RangeError)) throw err;
      lastErr = err;
    }
  }
  if (!fsPlan) throw lastErr;
  const endFeet = [footAt(figure, to, 0), footAt(figure, to, 1)];
  return { t0, t1: t0 + seconds, place: info.place, fsPlan, end: to, endFeet };
}

// Lays the body phases end to end and samples them.
function buildBody(figure, phases, n) {
  const d = figure.dims;
  const s = d.scale;
  const zero = () => new Float64Array(n);
  const B = {
    x: zero(), y: zero(), z: zero(), yaw: zero(), hip: Array.from({ length: 6 }, zero), spine: Array.from({ length: 9 }, zero), head: Array.from({ length: 3 }, zero),
    garment: [zero(), zero()], feet: [0, 1].map(() => Array.from({ length: 11 }, zero)), free: [0, 1].map(() => Array.from({ length: 5 }, zero)), walking: zero(), stepping: zero(),
  };
  const rest = figure.restPose({ x: 0, z: 0, yaw: 0 });
  // Where a free hand hangs, `hip` high: beside the cloth of a dressed figure, as at rest.
  const hanging = (root, i, hip) => {
    const [x, y, z] = rest.hands[i].pos;
    return figure.garments
      ? rootPoint(root, x, y + hip - d.hipRest, z)
      : rootPoint(root, (i ? 1 : -1) * 0.206 * figure.build * s, hip - 0.246 * s, 0.052 * s);
  };
  const foot = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0, toe: 0, planted: 1, rocker: 2, kx: 0, ky: 0, kz: 0 };
  const stepBuf = createPoseBuffer();
  const marks = [];
  let last = null;
  let feet = null;
  let t0 = 0;
  const put = (k, f, i) => {
    const q = B.feet[i];
    q[0][k] = f.x; q[1][k] = f.y; q[2][k] = f.z; q[3][k] = f.yaw; q[4][k] = f.pitch; q[5][k] = f.toe; q[6][k] = f.planted; q[7][k] = f.rocker;
    q[8][k] = f.kx || 0; q[9][k] = f.ky || 0; q[10][k] = f.kz || 0;
  };
  for (const phase of phases) {
    const span = phase.seconds;
    const i0 = Math.round(t0 * PLAN_RATE);
    const i1 = Math.min(n - 1, Math.round((t0 + span) * PLAN_RATE));
    marks.push({ kind: phase.walk ? 'walk' : phase.steps ? 'steps' : 'stand', from: t0, to: t0 + span });
    if (phase.walk) {
      const { plan } = phase.walk;
      for (let k = i0; k <= i1; k++) {
        const p = plan.pose(clamp(plan.startFrame + (k * DT - t0) * 60, plan.startFrame, plan.endFrame));
        B.x[k] = p.root.x; B.z[k] = p.root.z; B.yaw[k] = p.root.yaw; B.y[k] = p.root.y || 0; B.walking[k] = 1;
        ['dx', 'dy', 'dz', 'pitch', 'yaw', 'roll'].forEach((key, j) => { B.hip[j][k] = p.hips[key]; });
        const sd = p.spineDistribution;
        if (sd) {
          ['lumbar', 'thoracic', 'cervical'].forEach((seg, j) => { B.spine[3 * j][k] = sd[seg].pitch; B.spine[3 * j + 1][k] = sd[seg].yaw; B.spine[3 * j + 2][k] = sd[seg].roll; });
        } else {
          for (let j = 0; j < 9; j++) B.spine[j][k] = 0;
        }
        B.head[0][k] = p.head.pitch; B.head[1][k] = p.head.yaw; B.head[2][k] = p.head.roll;
        B.garment[0][k] = p.garmentLag?.trailPitch ?? 0; B.garment[1][k] = p.garmentLag?.lateralWhip ?? 0;
        for (let i = 0; i < 2; i++) {
          const f = p.feet[i];
          const kn = f.knee;
          put(k, { x: f.pos[0], y: f.pos[1], z: f.pos[2], yaw: f.yaw, pitch: f.pitch || 0, toe: f.toeBend || 0, planted: f.planted ? 1 : 0, rocker: f.rocker ?? (f.planted ? 2 : 0), kx: kn ? kn[0] : 0, ky: kn ? kn[1] : 0, kz: kn ? kn[2] : 0 }, i);
          const h = p.hands[i];
          B.free[i][0][k] = h.pos[0]; B.free[i][1][k] = h.pos[1]; B.free[i][2][k] = h.pos[2]; B.free[i][3][k] = h.swivel || 0; B.free[i][4][k] = h.roll || 0;
        }
      }
      const e = plan.pose(plan.endFrame);
      last = stance(e.root.x, e.root.z, e.root.yaw);
      feet = e.feet.map((f) => ({ x: f.pos[0], z: f.pos[2], yaw: f.yaw }));
    } else if (phase.steps) {
      if (!last) { const st = phase.steps.path[0]; last = st; feet = [footAt(figure, st, 0), footAt(figure, st, 1)]; }
      const go = phase.steps.go || makeSteps(figure, { ...phase.steps, seconds: span }, t0, feet);
      const { fsPlan } = go;
      for (let k = i0; k <= i1; k++) {
        const p = fsPlan.pose(clamp(((k * DT - t0) / Math.max(EPS, span)) * fsPlan.duration, 0, fsPlan.duration), stepBuf);
        B.x[k] = p.root.x; B.z[k] = p.root.z; B.yaw[k] = p.root.yaw; B.y[k] = p.root.y || 0; B.walking[k] = 0; B.stepping[k] = 1;
        ['dx', 'dy', 'dz', 'pitch', 'yaw', 'roll'].forEach((key, j) => { B.hip[j][k] = p.hips[key]; });
        for (let j = 0; j < 9; j++) B.spine[j][k] = 0;
        for (let j = 0; j < 3; j++) B.head[j][k] = 0;
        B.garment[0][k] = 0; B.garment[1][k] = 0;
        for (let i = 0; i < 2; i++) {
          const f = p.feet[i];
          put(k, { x: f.pos[0], y: f.pos[1], z: f.pos[2], yaw: f.yaw, pitch: f.pitch || 0, toe: f.toeBend || 0, planted: f.planted ? 1 : 0, rocker: f.rocker ?? (f.planted ? 2 : 0), kx: 0, ky: 0, kz: 0 }, i);
          const h = hanging(p.root, i, B.hip[1][k]);
          for (let j = 0; j < 3; j++) B.free[i][j][k] = h[j];
          B.free[i][3][k] = rest.hands[i].swivel; B.free[i][4][k] = rest.hands[i].roll;
        }
      }
      last = go.end;
      feet = go.endFeet;
    } else {
      if (!last) { const st = phase.stand; last = st; feet = [footAt(figure, st, 0), footAt(figure, st, 1)]; }
      const at = last;
      for (let k = i0; k <= i1; k++) {
        B.x[k] = at.x; B.z[k] = at.z; B.yaw[k] = at.yaw; B.y[k] = 0; B.walking[k] = 0;
        for (let j = 0; j < 6; j++) B.hip[j][k] = 0;
        for (let j = 0; j < 9; j++) B.spine[j][k] = 0;
        for (let j = 0; j < 3; j++) B.head[j][k] = 0;
        B.garment[0][k] = 0; B.garment[1][k] = 0;
        B.hip[1][k] = d.hipRest;
        for (let i = 0; i < 2; i++) {
          heelRise(figure, feet[i], at.x, at.z, foot);
          put(k, { ...feet[i], y: 0, pitch: foot.pitch, toe: foot.toe, planted: 1, rocker: 2, kx: 0, ky: 0, kz: 0 }, i);
          const h = hanging(at, i, B.hip[1][k]);
          for (let j = 0; j < 3; j++) B.free[i][j][k] = h[j];
          B.free[i][3][k] = rest.hands[i].swivel; B.free[i][4][k] = rest.hands[i].roll;
        }
      }
    }
    t0 += span;
  }
  // The heading runs on through +-180 degrees instead of jumping.
  for (const a of [B.yaw, B.feet[0][3], B.feet[1][3]]) for (let k = 1; k < n; k++) a[k] = a[k - 1] + wrapAngle(a[k] - a[k - 1]);
  // Someone at a door stands as tall as at rest, as far as both shoes allow; a walk rides lower.
  // `planFootSteps` already sets the pelvis height for `steps` phases, so leave stepping heights untouched.
  const tall = d.hipRest;
  const want = new Float64Array(n);
  for (let k = 1; k < n - 1; k++) {
    if (B.stepping[k]) continue;
    const speed = B.walking[k] ? (Math.hypot(B.x[k + 1] - B.x[k - 1], B.z[k + 1] - B.z[k - 1]) * PLAN_RATE) / 2 : 0;
    want[k] = Math.max(0, tall - B.hip[1][k]) * (1 - minJerk(speed / 0.45));
  }
  const rise = smooth(want, 0.24 * PLAN_RATE);
  const over0 = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    rise[k] *= minJerk((k * DT) / 0.6) * minJerk(((n - 1 - k) * DT) / 0.6) * (1 - B.stepping[k]);
    B.hip[1][k] += rise[k];
    over0[k] = Math.max(0, Math.min(rise[k], B.hip[1][k] - legRoom(figure, B, k)));
  }
  const back = over(over0, 0.16 * PLAN_RATE);
  for (let k = 0; k < n; k++) {
    const down = Math.min(back[k], rise[k]);
    B.hip[1][k] -= down;
    for (let i = 0; i < 2; i++) B.free[i][1][k] += rise[k] - down;
  }
  B.marks = marks;
  B.end = last;
  B.endFeet = feet;
  return B;
}

// ── Pose arithmetic ──────────────────────────────────────────────────────────

const _e = new T.Euler(0, 0, 0, 'YXZ');
const _q = new T.Quaternion();
const _ma = new T.Matrix4();
const _mb = new T.Matrix4();
const _pv = V();
const _sv = V();

// Stage matrix of the thorax at sample `k`, as `applyPose` builds it.
function thoraxAt(figure, B, k, out) {
  const s = figure.dims.scale;
  _e.set(0, B.yaw[k], 0, 'YXZ');
  out.compose(_pv.set(B.x[k], B.y[k], B.z[k]), _q.setFromEuler(_e), _sv.set(s, s, s));
  _e.set(B.hip[3][k], B.hip[4][k], B.hip[5][k], 'YXZ');
  out.multiply(_ma.compose(_pv.set(B.hip[0][k] / s, B.hip[1][k] / s, B.hip[2][k] / s), _q.setFromEuler(_e), _sv.set(1, 1, 1)));
  _e.set(B.spine[0][k], B.spine[1][k], B.spine[2][k], 'YXZ');
  out.multiply(_ma.makeRotationFromEuler(_e));
  _e.set(B.spine[3][k], B.spine[4][k], B.spine[5][k], 'YXZ');
  return out.multiply(_ma.makeRotationFromEuler(_e).setPosition(0, RIG.lumbarY, 0));
}

const shoulderAt = (figure, B, k, i, out) =>
  out.set(((i ? 1 : -1) * figure.dims.shoulderX) / figure.dims.scale, RIG.shoulderY - RIG.lumbarY, 0).applyMatrix4(thoraxAt(figure, B, k, _mb));

const headAt = (figure, B, k, out) => out.set(0, RIG.cervicalY + RIG.headFromCervicalY, 0.008).applyMatrix4(thoraxAt(figure, B, k, _mb));

// Highest the pelvis can be with both shoes where they are.
function legRoom(figure, B, k, share = 0.9965) {
  const d = figure.dims;
  const s = d.scale;
  const reach = d.legReach * share;
  const yaw = B.yaw[k] + B.hip[4][k];
  const cs = Math.cos(yaw);
  const sn = Math.sin(yaw);
  const px = B.x[k] + B.hip[0][k] * Math.cos(B.yaw[k]) + B.hip[2][k] * Math.sin(B.yaw[k]);
  const pz = B.z[k] - B.hip[0][k] * Math.sin(B.yaw[k]) + B.hip[2][k] * Math.cos(B.yaw[k]);
  let best = Infinity;
  for (let i = 0; i < 2; i++) {
    const [fx, fy, fz, fyaw, p, toe] = [0, 1, 2, 3, 4, 5].map((j) => B.feet[i][j][k]);
    const side = i ? 1 : -1;
    const pivot = p > 0 ? RIG.ball * s : p < 0 ? -RIG.heel * s : 0;
    const fore = Math.max(0, p - toe);
    const ahead = pivot - pivot * Math.cos(p) + d.ankle * Math.sin(p) + (fore > 1e-6 ? 0.073 * s * (1 - Math.cos(fore)) : 0);
    const up = d.ankle * Math.cos(p) + pivot * Math.sin(p) + (fore > 1e-6 ? 0.073 * s * Math.sin(fore) : 0);
    const flat = Math.hypot(fx + Math.sin(fyaw) * ahead - px - side * RIG.hipX * s * cs, fz + Math.cos(fyaw) * ahead - pz + side * RIG.hipX * s * sn);
    const tilt = side * RIG.hipX * s * Math.sin(B.hip[5][k]);
    best = Math.min(best, fy + up + Math.sqrt(Math.max(0.01, reach * reach - flat * flat)) - tilt);
  }
  return best;
}

const PITCH = 0;
const YAW = 1;
const ROLL = 2;
function bendTrunk(B, k, axis, a) {
  const [low, high] = axis === PITCH ? [0.42, 0.58] : axis === YAW ? [0.14, 0.86] : [0.35, 0.65];
  B.spine[axis][k] += low * a;
  B.spine[3 + axis][k] += high * a;
}

// ── Grips ────────────────────────────────────────────────────────────────────

const _X = V();
const _Y = V();
const _Z = V();
const _n = V();
const _a = V();
const _hint = V();
const _from = V();
const _mb2 = new T.Matrix4();
const _mc = new T.Matrix4();

/*
 * Hand orientation on a contact. `f` is the direction of the forearm: a bar leaves the hand free
 * to turn about its axis and a knob to approach from anywhere, so the wrist stays near straight.
 *   bar     the section runs across the palm, which faces `palm`
 *   knob    fingers past the rim; the frame's own axis carries the turn of the wrist
 *   pinch   fingertips at a small knob or a thing to pick up, by the axes `fit` of its grasp
 *   palm    flat on a surface with the fingers up
 *   finger  the index meets the surface a little from below, on the soft side of its tip
 *   edge    fingers along one face of a leaf, thumb on the other
 */
const BAR_SLANT = 0.5; // rad
function gripTurn(grip, side, rows, k, f, out) {
  const o = k * 12;
  _n.set(rows[o + 3], rows[o + 4], rows[o + 5]);
  _a.set(rows[o + 6], rows[o + 7], rows[o + 8]);
  if (grip.kind === 'palm') {
    _Z.copy(f).addScaledVector(_n, -f.dot(_n)).addScaledVector(UP, grip.tilt ?? 0.55);
    if (grip.aside) _Z.addScaledVector(_a.set(...grip.aside), 1);
    _Z.addScaledVector(_n, -_Z.dot(_n));
    if (_Z.lengthSq() < 1e-6) _Z.copy(UP).addScaledVector(_n, -UP.dot(_n));
    _Z.normalize();
    // The heel of the hand stands off, so the wrist and its cuff stay clear of the surface.
    const c = Math.cos(grip.pitch ?? 0);
    const q = Math.sin(grip.pitch ?? 0);
    _Y.copy(_n).multiplyScalar(c).addScaledVector(_Z, q);
    _Z.multiplyScalar(c).addScaledVector(_n, -q);
    _X.crossVectors(_Y, _Z);
  } else if (grip.kind === 'edge') {
    // Fingers lie along one face of the leaf and point toward its hinge, thumb on the other.
    _Z.set(rows[o + 9], rows[o + 10], rows[o + 11]);
    _X.copy(_a).multiplyScalar(grip.thumb ?? 1);
    _Z.addScaledVector(_X, -_Z.dot(_X)).normalize();
    _Y.crossVectors(_Z, _X);
  } else if (grip.kind === 'finger') {
    // Along the forearm in plan, rising at a set angle so the soft side of the tip lands.
    _Z.copy(_n).multiplyScalar(-1).addScaledVector(f, grip.follow ?? 0.5).setY(0).normalize();
    const c = Math.cos(grip.rise ?? 0);
    _Z.multiplyScalar(c).setY(Math.sin(grip.rise ?? 0));
    _Y.copy(UP).addScaledVector(_Z, -_Z.y).normalize();
    if (grip.roll) _Y.applyAxisAngle(_Z, side ? -grip.roll : grip.roll);
    _X.crossVectors(_Y, _Z);
  } else if (grip.kind === 'pinch') {
    // Fingertips straight at the object, as the grasp was fitted; round that axis the hand lies along
    // the forearm, and tips after it as far as the fingertips allow.
    const m = side ? -1 : 1;
    _from.set(m * grip.fit.palm[0], grip.fit.palm[1], grip.fit.palm[2]);
    _hint.set(-_from.x * _from.z, -_from.y * _from.z, 1 - _from.z * _from.z).normalize();
    _mc.makeBasis(_X.crossVectors(_from, _hint), _from, _hint).transpose();
    _Z.copy(f).addScaledVector(_n, -f.dot(_n)).addScaledVector(UP, -0.12);
    _Z.addScaledVector(_n, -_Z.dot(_n)).normalize();
    _mb2.makeBasis(_X.crossVectors(_n, _Z), _n, _Z).multiply(_mc);
    out.setFromRotationMatrix(_mb2);
    const tip = 0.75 * Math.tanh(Math.max(0, Math.asin(clamp(-f.dot(_n), -1, 1))) / 0.9);
    return out.premultiply(_q.setFromAxisAngle(_X, tip)).normalize();
  } else if (grip.kind === 'knob') {
    _Z.copy(_n).multiplyScalar(-1).addScaledVector(f, grip.follow ?? 0.5).normalize();
    _hint.copy(_a);
    if (grip.roll) _hint.applyAxisAngle(_n, grip.roll);
    _Y.copy(_hint).addScaledVector(_Z, -_hint.dot(_Z)).normalize();
    _X.crossVectors(_Y, _Z);
  } else {
    _Z.copy(_n).multiplyScalar(-(1 - (grip.follow ?? 0.55))).addScaledVector(f, grip.follow ?? 0.55);
    _Z.addScaledVector(_a, -_Z.dot(_a)).normalize();
    _hint.set(...grip.palm);
    _X.copy(_a);
    _Y.crossVectors(_Z, _X);
    if (_Y.dot(_hint) > 0) { _X.multiplyScalar(-1); _Y.multiplyScalar(-1); }
    // Fingers hook over a bar at a slant as readily as square to it, which spares the wrist.
    const slant = Math.atan2(f.dot(_X), Math.max(0.05, f.dot(_Z)));
    const give = grip.slant ?? BAR_SLANT;
    const turn = give * Math.tanh(slant / give);
    _Z.multiplyScalar(Math.cos(turn)).addScaledVector(_X, Math.sin(turn));
    _X.crossVectors(_Y, _Z);
  }
  return out.setFromRotationMatrix(_ma.makeBasis(_X, _Y, _Z)).normalize();
}

// Share of the hanging elbow plane a contact keeps; the rest lets `swivel` place the elbow.
const carryOf = (c, t) => (typeof c.carry === 'function' ? c.carry(t) : c.carry ?? 1);

/** Point of a hand shape that lands on its target, in the hand frame of the given side. */
const contactOf = (figure, shape, side, out) => {
  const c = figure.hands[side].articulated ? shape.contact || shape.grasp : shape.grasp;
  return out.set(figure.hands[side].articulated ? (side ? -1 : 1) * c[0] : c[0], c[1], c[2]);
};

// ── Planning ─────────────────────────────────────────────────────────────────

const need = (ok, message) => { if (!ok) throw new RangeError(`planInteraction: ${message}`); };

/** Walk phase from `planWalk`, using natural upright leg-driven cadence. */
export function walkPhase(figure, waypoints, { startYaw = null, endYaw = null, pace = 1.1, seconds = null, cruise = 0.3, lift = 0.075 } = {}) {
  let length = 0;
  for (let i = 1; i < waypoints.length; i++) length += Math.hypot(waypoints[i][0] - waypoints[i - 1][0], waypoints[i][1] - waypoints[i - 1][1]);
  const time = seconds ?? Math.max(1.0, planWalkDuration(length, { height: figure.dims.height, pace, cruise }));
  const plan = planWalk(figure, { waypoints, startYaw, endYaw, startFrame: 0, endFrame: Math.max(12, Math.round(time * 60)), cruise, lift, exactPath: true });
  return { walk: { plan }, seconds: plan.endFrame / 60 };
}

/**
 * Plans a choreography. See the head of this file for the fields of `spec`; `seconds` defaults to
 * the end of the last movement plus a short settle. Throws when an arm cannot reach a contact.
 */
export function planInteraction(figure, object, { name = 'interaction', drives = [], body, lean = [], gaze = [], hands = [[], []], seconds = null, breath = 1, events = {}, reachShare = 0.955, settle = 0.25 }) {
  need(body?.length, 'the body needs at least one phase');
  const bodySpan = body.reduce((t, p) => t + p.seconds, 0);
  let total = seconds ?? Math.max(bodySpan, ...drives.map((d) => d.at + durationOf(d.op)), ...hands.flat().map((h) => h.to + (h.retreat ?? 0.6))) + settle;
  const n = Math.ceil(total * PLAN_RATE - 1e-6) + 1;
  total = (n - 1) * DT;
  const s = figure.dims.scale;
  const phases = bodySpan < total ? [...body, { stand: null, seconds: total - bodySpan + DT }] : body;
  const B = buildBody(figure, phases, n);
  const shoulder = [V(), V()];
  const plainHipX = Float64Array.from(B.hip[0]);
  const plainHipZ = Float64Array.from(B.hip[2]);
  const plainSh = [0, 1].map((i) => {
    const arr = new Float64Array(n * 3);
    for (let k = 0; k < n; k++) {
      shoulderAt(figure, B, k, i, shoulder[0]);
      arr[3 * k] = shoulder[0].x; arr[3 * k + 1] = shoulder[0].y; arr[3 * k + 2] = shoulder[0].z;
    }
    return arr;
  });

  // Object: run it once and note where every contact goes.
  const channels = makeChannels(drives);
  const values = channels.map((c) => ({ part: c.part, set: c.name, slot: c.slot, value: 0 }));
  const toStage = new T.Matrix4();
  const stage = figure.root.parent;
  if (stage) { stage.updateWorldMatrix(true, false); toStage.copy(stage.matrixWorld).invert(); }
  const contacts = hands.flatMap((list, side) => list.map((h) => ({ reach: 0.7, retreat: 0.6, clear: 0.05, lift: 0.02, ...h, side, shape: resolveHandShape(h.shape) })));
  const restore = object ? rememberPose(object) : () => {};
  const frames = [...new Set(contacts.map((c) => c.frame))];
  const rows = new Map(frames.map((f) => [f, new Float64Array(n * 12)]));
  try {
    if (object) object.updateWorldMatrix(true, false);
    for (let k = 0; k < n; k++) {
      const handle = readChannels(channels, k * DT, values);
      setChannels(channels, values, handle);
      for (const f of frames) readFrame(f, k * DT, toStage, rows.get(f), k);
    }
  } finally { restore(); }

  // Layered trunk and pelvis movement.
  const stepW = smooth(over(B.stepping, 0.22 * PLAN_RATE), 0.16 * PLAN_RATE);
  const CH = { pitch: 0, yaw: 1, roll: 2 };
  for (const l of lean) {
    for (let k = 0; k < n; k++) {
      const a = l.amount * swell(k * DT, l.at);
      if (a === 0) continue;
      if (l.channel in CH) bendTrunk(B, k, CH[l.channel], a);
      else if (l.channel === 'aside') B.hip[0][k] += a * s * (1 - stepW[k]);
      else if (l.channel === 'ahead') B.hip[2][k] += a * s * (1 - stepW[k]);
      else if (l.channel === 'bow') B.hip[3][k] += a;
      else if (l.channel === 'hipYaw') B.hip[4][k] += a;
      else if (l.channel === 'tilt') B.hip[5][k] += a;
      else if (l.channel === 'sink') B.hip[1][k] -= a * s * (1 - stepW[k]);
      else need(false, `unknown lean channel "${l.channel}"`);
    }
  }
  const chest = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const t = k * DT;
    const w = breath * minJerk(t / 0.5) * minJerk((total - t) / 0.5);
    chest[k] = 0.0035 * s * w * (1 - Math.cos((tau * t) / 3.9)) * 0.5;
    B.hip[0][k] += 0.0028 * s * w * Math.sin((tau * t) / 5.3) * (1 - B.walking[k]) * (1 - stepW[k]);
  }

  // Free arms hang from shoulders that have moved, a moment behind them.
  const hang = [0, 1].map(() => [0, 1, 2].map(() => new Float64Array(n)));
  const freeOf = [0, 1].map((i) => [0, 1, 2].map((j) => Float64Array.from(B.free[i][j])));
  const settleArms = () => {
    for (let i = 0; i < 2; i++) {
      const sh0 = plainSh[i];
      for (let k = 0; k < n; k++) {
        shoulderAt(figure, B, k, i, shoulder[0]);
        hang[i][0][k] = shoulder[0].x - sh0[3 * k];
        hang[i][1][k] = shoulder[0].y - sh0[3 * k + 1];
        hang[i][2][k] = shoulder[0].z - sh0[3 * k + 2];
      }
      for (let j = 0; j < 3; j++) {
        const soft = smooth(hang[i][j], 0.11 * PLAN_RATE);
        for (let k = 0; k < n; k++) freeOf[i][j][k] = B.free[i][j][k] + soft[Math.max(0, k - 6)];
      }
    }
  };

  // ── Hands ──
  const plans = [0, 1].map((side) => contacts.filter((c) => c.side === side).sort((a, b) => a.from - b.from));

  // ── Hand shapes ──
  const relaxed = resolveHandShape('relaxed');
  const shapeBuffer = createHandShapeBuffer();
  const warnings = [];
  const fmtS = (v, span = Infinity) => (span < 0.01 || (v > 0 && v < 0.01) ? (v > 0 && v < 0.001 ? v.toFixed(4) : v.toFixed(3)) : v.toFixed(2));
  const samplers = [0, 1].map((side) => {
    const handName = side ? 'left' : 'right';
    const list = plans[side];
    const items = [];
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      const prev = items[i - 1] || null;
      const before = prev ? prev.c : null;
      need(
        Number.isFinite(c.from) && Number.isFinite(c.to) && c.to >= c.from,
        `${handName} hand contact ends at ${fmtS(Number(c.to), Math.abs(c.to - c.from))} s before it begins at ${fmtS(Number(c.from), Math.abs(c.to - c.from))} s`,
      );
      if (before) {
        const overlap = before.to - c.from;
        need(
          c.from >= before.to - 1e-6,
          `${handName} hand contacts overlap: previous ends at ${fmtS(before.to, Math.abs(overlap))} s, next begins at ${fmtS(c.from, Math.abs(overlap))} s`,
        );
      }
      const gap = before ? c.from - before.to : c.from;
      let passed = Boolean(before && gap <= before.retreat + c.reach);
      const prevOutDur = prev?.out ? prev.out.duration : 0;
      const close = passed ? gap : c.reach;
      const plainShape = c.grip.kind === 'palm' || c.grip.kind === 'finger' || passed;
      let into = null;
      let from = 0;
      if (!passed) {
        const availAfterOut = Math.max(0, gap - prevOutDur);
        const cand = plainShape
          ? planHandTransition(relaxed, c.shape, { duration: Math.min(close * 0.9, availAfterOut), figure })
          : createReachGrasp({ from: relaxed, grasp: c.shape, duration: close, overshoot: c.open ?? 0.028, figure });
        if (cand.duration <= availAfterOut + 1e-6) {
          into = cand;
          from = c.from - into.duration;
        } else {
          // Try dropping overshoot first; if still overlapping `prev.out`, pass directly from `before.shape`.
          const directRelax = planHandTransition(relaxed, c.shape, { duration: Math.min(close, availAfterOut), figure });
          if (directRelax.duration <= availAfterOut + 1e-6) {
            into = directRelax;
            from = c.from - into.duration;
          } else if (before) {
            passed = true;
            prev.out = null;
          } else {
            into = directRelax;
            from = 0;
          }
        }
      }
      if (passed) {
        if (prev) prev.out = null;
        into = planHandTransition(before.shape, c.shape, { duration: Math.max(0, gap), figure });
        from = before.to;
      }
      const finish = from + into.duration;
      const late = into.minimum > 0 && finish > c.from + 1e-6;
      const done = late ? Math.min(finish, c.to) : c.from;
      if (late) {
        const has = Math.max(0, c.from - from);
        const needs = into.duration;
        const missing = finish - c.to;
        need(
          missing <= 1e-6,
          `${handName} hand grip change ends at ${fmtS(finish, missing)} s, after contact ends at ${fmtS(c.to, missing)} s (needs ${fmtS(needs)} s, has ${fmtS(Math.max(0, c.to - from))} s; ${fmtS(missing)} s missing)`,
        );
        warnings.push(Object.freeze({
          code: 'GRIP_LATE',
          side,
          at: c.from,
          needs,
          has,
          message: `${handName} hand grip change at ${fmtS(c.from)} s needs ${fmtS(needs)} s, has ${fmtS(has)} s: begin the contact ${fmtS(finish - c.from)} s later`,
        }));
      }
      const holdShape = copyHandShape(createHandShapeBuffer(), into.sample(into.duration, shapeBuffer));
      items.push({
        c, from, done, into, holdShape,
        out: planHandTransition(holdShape, relaxed, { duration: Math.min(c.retreat, 0.55), figure }),
      });
    }
    return items;
  });
  const shapeAt = (side, t) => {
    const list = samplers[side];
    let cur = null;
    for (const q of list) if (t >= q.from) cur = q;
    if (!cur) return relaxed;
    if (t < cur.done) return cur.into.sample(Math.max(0, t - cur.from), shapeBuffer);
    if (t <= cur.c.to || !cur.out) return cur.holdShape;
    return cur.out.sample(t - cur.c.to, shapeBuffer);
  };
  const lateShapeAt = (side, t) => {
    const list = samplers[side];
    let cur = null;
    for (const q of list) if (t >= q.from) cur = q;
    return cur && cur.done > cur.c.from && t < cur.done ? cur.into.sample(Math.max(0, t - cur.from), shapeBuffer) : null;
  };
  const H = [0, 1].map(() => ({ pos: [0, 1, 2].map(() => new Float64Array(n)), quat: new Float64Array(n * 4), hold: new Float64Array(n), engage: new Float64Array(n), carry: new Float64Array(n), swivel: new Float64Array(n), roll: new Float64Array(n), touch: new Int16Array(n).fill(-1) }));
  const fore = [0, 1].map(() => new Float64Array(n * 3));
  // The same for an arm that hangs and swings free, whatever the hand is doing at the time.
  const hung = [0, 1].map(() => new Float64Array(n * 3));
  const [l1, l2] = [figure.arms[0].l1 * s, figure.arms[0].l2 * s];
  const wrist = V();
  const dir = V();
  const pole = V();
  const qa = new T.Quaternion();
  const qb = new T.Quaternion();
  const qc = new T.Quaternion();
  const qr = new T.Quaternion();
  const qz = new T.Quaternion();
  const FWD = V(0, 0, 1);
  const off = V();

  // Slerp along the hemisphere `a` and `b` already share, never snapping when dot crosses 0.
  const slerpNoFlip = (a, b, w, out) => {
    const d = clamp(a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w, -1, 1);
    if (d > 0.9999) return out.set(lerp(a.x, b.x, w), lerp(a.y, b.y, w), lerp(a.z, b.z, w), lerp(a.w, b.w, w)).normalize();
    if (d < -0.9999) {
      // Antipodal fallback: rotate smoothly about an orthogonal axis.
      const ang = pi * w;
      return out.set(a.x * Math.cos(ang) - a.w * Math.sin(ang), a.y * Math.cos(ang) + a.z * Math.sin(ang), a.z * Math.cos(ang) - a.y * Math.sin(ang), a.w * Math.cos(ang) + a.x * Math.sin(ang)).normalize();
    }
    const theta = Math.acos(d);
    const inv = 1 / Math.sin(theta);
    const wa = Math.sin((1 - w) * theta) * inv;
    const wb = Math.sin(w * theta) * inv;
    return out.set(a.x * wa + b.x * wb, a.y * wa + b.y * wb, a.z * wa + b.z * wb, a.w * wa + b.w * wb).normalize();
  };

  // Stage-space quaternion matching `figures.js` free forearm orientation when hanging/forward,
  // using a sagittal right-axis basis (`X_hint = (1,0,0)`) so trailing arms passing through `-Z`
  // never hit the `setFromUnitVectors((0,0,1), (0,0,-1))` 180 deg singularity.
  const freeHandQuat = (k, side, roll, out, arm = fore) => {
    const fx = arm[side][3 * k];
    const fy = arm[side][3 * k + 1];
    const fz = arm[side][3 * k + 2];
    const yaw = B.yaw[k];
    const cs = Math.cos(yaw);
    const sn = Math.sin(yaw);
    if (fx * fx + fy * fy + fz * fz > 1e-8) {
      off.set(fx * cs - fz * sn, fy, fx * sn + fz * cs).normalize();
    } else {
      off.set(0, -1, 0);
    }
    _Z.copy(off);
    // Blend X-hint smoothly away from (1,0,0) only if the forearm points almost pure sideways (`|off.x| > 0.85`).
    const sideShare = clamp((Math.abs(off.x) - 0.8) / 0.18, 0, 1);
    _hint.set(1 - sideShare, 0, sideShare * (off.x >= 0 ? -1 : 1)).normalize();
    _Y.crossVectors(_Z, _hint).normalize();
    _X.crossVectors(_Y, _Z);
    out.setFromRotationMatrix(_ma.makeBasis(_X, _Y, _Z)).normalize();
    if (roll) {
      qz.setFromAxisAngle(FWD, (side ? 1 : -1) * roll);
      out.multiply(qz);
    }
    qr.setFromAxisAngle(UP, yaw);
    return out.premultiply(qr).normalize();
  };

  // Direction of the forearm to a point, with the elbow hanging down and a little out.
  const forearm = (k, side, target, out) => {
    const from = shoulderAt(figure, B, k, side, shoulder[0]);
    dir.subVectors(target, from);
    const L = clamp(dir.length(), 0.12, (l1 + l2) * 0.995);
    dir.normalize();
    const along = (l1 * l1 - l2 * l2 + L * L) / (2 * L);
    const lx = (side ? 1 : -1) * Math.cos(B.yaw[k]);
    const lz = -(side ? 1 : -1) * Math.sin(B.yaw[k]);
    pole.set(0.45 * lx, -0.85, 0.45 * lz);
    pole.addScaledVector(dir, -pole.dot(dir)).normalize();
    const elbow = off.copy(from).addScaledVector(dir, along).addScaledVector(pole, Math.sqrt(Math.max(0, l1 * l1 - along * along)));
    return out.subVectors(target, elbow).normalize();
  };

  const target = V();
  const f = V();
  // Contact arcs are specified in the walker's moving frame. Follow the
  // forearm during the free part of a turn, never at either contact.
  function arcOffset(k, side, amount, out, ahead) {
    const x = (side ? 1 : -1) * out;
    const sn = Math.sin(B.yaw[k]), cs = Math.cos(B.yaw[k]);
    target.x += amount * s * (ahead * sn + x * cs);
    target.z += amount * s * (ahead * cs - x * sn);
  }
  function followForearm(k, side, weight) {
    if (weight <= 0) return;
    dir.fromArray(fore[side], 3 * k);
    if (dir.lengthSq() < 0.9) return; // No estimate on the first pass.
    off.copy(FWD).applyQuaternion(qa);
    qa.premultiply(qz.setFromUnitVectors(off, dir).slerp(qr.identity(), 1 - weight));
  }
  const qFreeBuf = new Float64Array(n * 4);
  const solveHands = () => {
    for (let side = 0; side < 2; side++) {
      const list = plans[side];
      const out = H[side];
      // Continuous free-hand orientation across the whole timeline.
      for (let k = 0; k < n; k++) {
        freeHandQuat(k, side, B.free[side][4][k], qc);
        const p = 4 * k;
        if (k && qc.x * qFreeBuf[p - 4] + qc.y * qFreeBuf[p - 3] + qc.z * qFreeBuf[p - 2] + qc.w * qFreeBuf[p - 1] < 0) qc.set(-qc.x, -qc.y, -qc.z, -qc.w);
        qFreeBuf[p] = qc.x; qFreeBuf[p + 1] = qc.y; qFreeBuf[p + 2] = qc.z; qFreeBuf[p + 3] = qc.w;
      }
      // Precompute exact contact orientations at every contact's arrival (`kFrom`) and release (`kTo`)
      // so `reach` and `leave` slerp smoothly to/from the true contact orientation instead of chasing
      // a hanging/retreating forearm through `gripTurn`.
      const qContact = new Map();
      const evalTurnAt = (c, kIdx, w) => {
        f.fromArray(fore[side], 3 * kIdx);
        gripTurn(c.grip, side, rows.get(c.frame), kIdx, f, w);
        return w;
      };
      for (const c of list) {
        const kFrom = clamp(Math.round(c.from * PLAN_RATE), 0, n - 1);
        const kTo = clamp(Math.round(c.to * PLAN_RATE), 0, n - 1);
        const r = rows.get(c.frame);
        const pEnd = V(r[12 * kTo], r[12 * kTo + 1], r[12 * kTo + 2]);
        const kPrev = Math.max(kFrom, kTo - 1);
        const vEnd = V(
          (r[12 * kTo] - r[12 * kPrev]) * PLAN_RATE,
          (r[12 * kTo + 1] - r[12 * kPrev + 1]) * PLAN_RATE,
          (r[12 * kTo + 2] - r[12 * kPrev + 2]) * PLAN_RATE,
        );
        if (vEnd.length() > 1.4) vEnd.setLength(1.4);
        const qStart = evalTurnAt(c, kFrom, new T.Quaternion());
        // Walk continuity across `[kFrom, kTo]` so `qEnd` shares the exact hemisphere reached at `kTo`.
        const qEnd = qStart.clone();
        for (let kk = kFrom + 1; kk <= kTo; kk++) {
          evalTurnAt(c, kk, qb);
          if (qb.dot(qEnd) < 0) qb.set(-qb.x, -qb.y, -qb.z, -qb.w);
          qEnd.copy(qb);
        }
        qContact.set(c, { start: qStart, end: qEnd, pStart: V().fromArray(r, 12 * kFrom), pEnd, vEnd });
      }
      // Track hemisphere sign per transition so `slerpNoFlip` never jumps at 180 deg.
      let segKey = '';
      let segSign = 1;
      const lastGoal = new Map();
      for (let k = 0; k < n; k++) {
        const t = k * DT;
        // The contact in force, or the two ends of the movement between contacts.
        let a = null;
        let b = null;
        for (const c of list) { if (c.from <= t + EPS) a = c; else { b = c; break; } }
        const held = a && t <= a.to + EPS;
        let u = 0;
        let mode = 'free';
        if (held) mode = 'hold';
        else if (a && b && b.from - a.to <= a.retreat + b.reach) { mode = 'pass'; u = (t - a.to) / (b.from - a.to); }
        else if (b && t > b.from - b.reach) { mode = 'reach'; u = 1 - (b.from - t) / b.reach; }
        else if (a && t < a.to + a.retreat) { mode = 'leave'; u = (t - a.to) / a.retreat; }
        const free = freeOf[side];
        const point = (c, w) => { const r = rows.get(c.frame); return w.set(r[12 * k], r[12 * k + 1], r[12 * k + 2]); };
        const turnOf = (c, w) => {
          f.fromArray(fore[side], 3 * k);
          gripTurn(c.grip, side, rows.get(c.frame), k, f, w);
          const prev = lastGoal.get(c);
          if (prev) {
            if (w.x * prev[0] + w.y * prev[1] + w.z * prev[2] + w.w * prev[3] < 0) w.set(-w.x, -w.y, -w.z, -w.w);
            prev[0] = w.x; prev[1] = w.y; prev[2] = w.z; prev[3] = w.w;
          } else {
            lastGoal.set(c, [w.x, w.y, w.z, w.w]);
          }
          return w;
        };
        const outward = (c, w, m, phase) => {
          const r = rows.get(c.frame);
          const raw = (phase === 'reach' ? c.reachAway : phase === 'leave' ? c.leaveAway : null) ?? c.away;
          const d = typeof raw === 'function' ? raw(t) : raw;
          if (d) { w.x += d[0] * m; w.y += d[1] * m; w.z += d[2] * m; }
          else { w.x += r[12 * k + 3] * m; w.y += r[12 * k + 4] * m; w.z += r[12 * k + 5] * m; }
        };
        // Unwind the resting elbow before lifting the guiding hand.
        const prep = b?.reachArc?.over ? minJerk(1 + (t - b.from + b.reach) / 0.4) : 0;
        const homeSwivel = B.free[side][3][k] * (1 - prep);
        const homeRoll = B.free[side][4][k];
        const rollOf = (c) => c.roll ?? (c.grip.kind === 'bar' && Math.abs(c.grip.palm[1]) < 0.5 ? -1.32 : 0);
        const swivelOf = (c) => c.swivel ?? -0.5;
        target.set(free[0][k], free[1][k], free[2][k]);
        if (b?.leaveArc) {
          const approach = minJerk(t / 0.5) * minJerk((b.from - b.reach - t) / 0.5);
          arcOffset(k, side, approach, 0.022, 0.01);
        }
        if (b?.reachArc?.over) {
          // Let the waiting hand hang clear of the coat before lifting it.
          arcOffset(k, side, minJerk(t / 0.55), 0.045, 0);
        }
        if (a?.reachArc) {
          const freeSwing = minJerk((t - a.to - 0.6) / 0.65) * minJerk((total - t) / 0.65);
          arcOffset(k, side, freeSwing, 0.015, 0.045);
        }
        const p = 4 * k;
        qc.set(qFreeBuf[p], qFreeBuf[p + 1], qFreeBuf[p + 2], qFreeBuf[p + 3]);
        let hold = 0;
        let engage = 0;
        let swivel = homeSwivel;
        let roll = homeRoll;
        qa.copy(qc);
        out.touch[k] = -1;
        const key = `${mode}/${a ? contacts.indexOf(a) : -1}/${b ? contacts.indexOf(b) : -1}`;
        if (mode === 'hold') {
          point(a, target);
          turnOf(a, qa);
          hold = 1; engage = 1; swivel = swivelOf(a); roll = rollOf(a);
          out.touch[k] = contacts.indexOf(a);
          segKey = key;
        } else if (mode === 'pass') {
          const e = minJerk(u);
          point(a, target).lerp(point(b, wrist), e);
          outward(a, target, a.clear * pulse(u, 3, 5), 'leave');
          outward(b, target, b.clear * pulse(u, 5, 3), 'reach');
          qa.copy(qContact.get(a).end); qb.copy(qContact.get(b).start);
          if (segKey !== key) {
            segKey = key;
            segSign = qa.dot(qb) < 0 ? -1 : 1;
          }
          if (segSign < 0) qb.set(-qb.x, -qb.y, -qb.z, -qb.w);
          slerpNoFlip(qa, qb, minJerk(clamp(u / 0.9)), qa);
          hold = 1; engage = 1; swivel = lerp(swivelOf(a), swivelOf(b), e); roll = lerp(rollOf(a), rollOf(b), e);
        } else if (mode === 'reach') {
          const e = minJerk(u);
          const arc = b.reachArc;
          point(b, wrist);
          if (arc?.over) wrist.lerp(qContact.get(b).pStart, 1 - e);
          if (arc && !arc.over) arcOffset(k, side, pulse(u, 3, 4), arc.out, arc.ahead);
          target.lerp(wrist, e);
          outward(b, target, b.clear * pulse(u, 5, 3), 'reach');
          target.y += b.lift * pulse(u);
          if (arc?.lift) target.y += arc.lift * pulse(u, 7, 2);
          if (arc?.over) arcOffset(k, side, pulse(u, 3, 4), arc.out, arc.ahead);
          qb.copy(qContact.get(b).start);
          if (segKey !== key) {
            segKey = key;
            segSign = qc.dot(qb) < 0 ? -1 : 1;
          }
          if (segSign < 0) qb.set(-qb.x, -qb.y, -qb.z, -qb.w);
          slerpNoFlip(qc, qb, e, qa);
          if (arc?.over) followForearm(k, side, swell(u, [0.1, 0.38, 0.65, 1]));
          hold = minJerk(u / 0.14);
          engage = minJerk((u - 0.35) / 0.65);
          swivel = arc?.over
            ? lerp(homeSwivel, swivelOf(b) + arc.over, minJerk(u / 0.5)) - arc.over * minJerk((u - 0.6) / 0.4)
            : lerp(homeSwivel, swivelOf(b), e);
          roll = lerp(homeRoll, rollOf(b), e);
        } else if (mode === 'leave') {
          const e = minJerk(u);
          const { pEnd, vEnd } = qContact.get(a);
          // Retreat from the frozen release spot `pEnd` while decaying pre-release velocity `vEnd` smoothly to rest
          // so a snapping switch never yanks the hand and a moving leaf release stays C^1 velocity-continuous.
          // With `ride` the hand draws off a part that is still coming after it, so it goes along at first.
          if (a.ride) target.lerp(point(a, wrist), 1 - e);
          else {
            target.lerp(pEnd, 1 - e);
            const dtLeave = u * a.retreat;
            const carry = dtLeave * Math.exp(-dtLeave / 0.14) * (1 - u) * (1 - u);
            target.x += vEnd.x * carry;
            target.y += vEnd.y * carry;
            target.z += vEnd.z * carry;
          }
          outward(a, target, a.clear * pulse(u, 3, 4), 'leave');
          // An articulated grip rolls off the lever around the palm. Once
          // the leaf clears, allow for the extra width of a broad torso.
          if (a.leaveArc) {
            arcOffset(k, side, pulse(u, 5, 3), a.leaveArc.out, a.leaveArc.ahead);
            if (a.leaveArc.lift) target.y += a.leaveArc.lift * pulse(u, 2, a.leaveArc.liftDecay ?? 6);
          } else if (a.ride && figure.hands[side].articulated && u > 0.35) {
            const extra = Math.max(0, figure.dims.shoulderX - RIG.shoulderX * figure.dims.scale);
            const ahead = extra * pulse((u - 0.35) / 0.65);
            target.x += Math.sin(B.yaw[k]) * ahead;
            target.z += Math.cos(B.yaw[k]) * ahead;
          }
          qa.copy(qContact.get(a).end);
          // A level hand turns straight to where it will hang, as the forearm may swing right round on
          // its way; one with its fingers up has to come over with the forearm.
          const level = off.set(0, 0, 1).applyQuaternion(qa).y < 0.2;
          if (level) freeHandQuat(k, side, B.free[side][4][k], qc, hung);
          if (segKey !== key) {
            segKey = key;
            segSign = qa.dot(qc) < 0 ? -1 : 1;
          }
          if (segSign < 0) qc.set(-qc.x, -qc.y, -qc.z, -qc.w);
          slerpNoFlip(qa, qc, minJerk(u / (level ? 0.9 : 0.78)), qa);
          if (a.leaveArc) followForearm(k, side, swell(u, [0, 0.34, 0.65, 1]));
          hold = 1 - minJerk((u - 0.86) / 0.14);
          engage = 1 - minJerk(u / 0.65);
          swivel = lerp(swivelOf(a), homeSwivel, a.reachArc ? minJerk((u - 0.18) / 0.82) : e);
          roll = lerp(rollOf(a), homeRoll, e);
        } else {
          segKey = key;
        }
        out.pos[0][k] = target.x; out.pos[1][k] = target.y; out.pos[2][k] = target.z;
        if (k && qa.x * out.quat[p - 4] + qa.y * out.quat[p - 3] + qa.z * out.quat[p - 2] + qa.w * out.quat[p - 1] < 0) qa.set(-qa.x, -qa.y, -qa.z, -qa.w);
        out.quat[p] = qa.x; out.quat[p + 1] = qa.y; out.quat[p + 2] = qa.z; out.quat[p + 3] = qa.w;
        out.hold[k] = hold; out.engage[k] = engage; out.swivel[k] = swivel; out.roll[k] = roll;
        // Carry the hanging elbow plane through low/trailing reaches to stay clear of the downward IK pole;
        // fade out smoothly only when the arm reaches near-vertical overhead (`upShare > 0.78`).
        shoulderAt(figure, B, k, side, shoulder[0]);
        dir.subVectors(target, shoulder[0]);
        const upShare = dir.lengthSq() > 1e-6 ? dir.y / dir.length() : -1;
        const held0 = a && (mode === 'hold' || mode === 'leave' || mode === 'pass') ? carryOf(a, t) : 1;
        const held1 = b && (mode === 'reach' || mode === 'pass') ? carryOf(b, t) : 1;
        out.carry[k] = (1 - minJerk((upShare - 0.78) / 0.2)) * lerp(1, mode === 'pass' ? lerp(held0, held1, minJerk(u)) : held0 * held1, mode === 'hold' ? 1 : engage);
      }
      const softCarry = smooth(out.carry, 0.25 * PLAN_RATE);
      for (let k = 0; k < n; k++) out.carry[k] = clamp(softCarry[k], 0, 1);
    }
  };
  const aimForearms = () => {
    for (let side = 0; side < 2; side++) {
      const raw = [0, 1, 2].map(() => new Float64Array(n));
      for (let k = 0; k < n; k++) {
        target.set(H[side].pos[0][k], H[side].pos[1][k], H[side].pos[2][k]);
        forearm(k, side, target, f);
        raw[0][k] = f.x; raw[1][k] = f.y; raw[2][k] = f.z;
      }
      const soft = raw.map((r) => smooth(r, 0.1 * PLAN_RATE));
      for (let k = 0; k < n; k++) { f.set(soft[0][k], soft[1][k], soft[2][k]).normalize().toArray(fore[side], 3 * k); }
      for (let k = 0; k < n; k++) forearm(k, side, target.set(freeOf[side][0][k], freeOf[side][1][k], freeOf[side][2][k]), f).toArray(hung[side], 3 * k);
    }
  };

  // ── Reaching with the body ──
  // How far the wrist lies outside a comfortably bent arm, along the way to it.
  const gapAt = (k, side, share, out) => {
    const from = shoulderAt(figure, B, k, side, shoulder[0]);
    const h = H[side];
    const p = 4 * k;
    const touchIdx = h.touch[k];
    const c = contacts[touchIdx] ?? plans[side].find((q) => q.from > k * DT) ?? plans[side].at(-1);
    const shape = (touchIdx >= 0 && lateShapeAt(side, k * DT)) || c.shape;
    qa.set(h.quat[p], h.quat[p + 1], h.quat[p + 2], h.quat[p + 3]);
    contactOf(figure, shape, side, wrist).multiplyScalar(s).applyQuaternion(qa);
    wrist.set(h.pos[0][k] - wrist.x, h.pos[1][k] - wrist.y, h.pos[2][k] - wrist.z);
    out.subVectors(wrist, from);
    return out.length() - share * (l1 + l2);
  };
  const vac = V();
  const assist = () => {
    for (let side = 0; side < 2; side++) {
      if (!plans[side].length) continue;
      const ahead = new Float64Array(n);
      const aside = new Float64Array(n);
      let most = 0;
      for (let k = 0; k < n; k++) {
        if (H[side].engage[k] < 0.05) continue;
        const e = gapAt(k, side, reachShare, vac) * H[side].engage[k];
        if (e <= 0) continue;
        most = Math.max(most, e);
        // The body closes the gap along the floor, so a high or low target needs a little more.
        const flat = Math.hypot(vac.x, vac.z) || 1;
        const more = Math.min(1.8, vac.length() / flat);
        const sn = Math.sin(B.yaw[k]);
        const cs = Math.cos(B.yaw[k]);
        ahead[k] = ((vac.x * sn + vac.z * cs) / flat) * e * more;
        aside[k] = ((vac.x * cs - vac.z * sn) / flat) * e * more;
      }
      if (most < 5e-4) continue;
      const window = 0.3 * PLAN_RATE;
      const [fw, bw, lf, rt] = [ahead.map((v) => Math.max(0, v)), ahead.map((v) => Math.max(0, -v)), aside.map((v) => Math.max(0, v)), aside.map((v) => Math.max(0, -v))].map((v) => over(v, window));
      const arm = side ? -1 : 1;
      const softCap = (v, lim) => lim * Math.tanh(v / lim);
      const softAdd = (raw, cur, lim) => {
        if (raw >= 0) { const room = Math.max(0, lim - cur); return room > 1e-6 ? room * Math.tanh(raw / room) : 0; }
        const room = Math.max(0, lim + cur);
        return room > 1e-6 ? -room * Math.tanh(-raw / room) : 0;
      };
      for (let k = 0; k < n; k++) {
        const z = fw[k] - bw[k];
        const x = lf[k] - rt[k];
        // A turn of the ribs brings one shoulder forward; the pelvis and a lean do the rest.
        // While stepping on one foot, reach with the trunk rather than pulling the pelvis off the standing foot.
        const maxRoll = 0.22;
        const maxPitch = 0.36;
        const curPitch = B.spine[PITCH][k] + B.spine[3 + PITCH][k];
        const curRoll = B.spine[ROLL][k] + B.spine[3 + ROLL][k];
        const sw = stepW[k];
        const hipShare = lerp(0.3, 0, sw);
        const trunkBoost = lerp(1, 1.45, sw);
        bendTrunk(B, k, YAW, softCap((0.3 * trunkBoost * z) / (0.184 * s), lerp(0.26, 0.50, sw)) * arm);
        B.hip[2][k] += softCap(hipShare * z, 0.09 * s);
        bendTrunk(B, k, PITCH, softAdd((0.5 * trunkBoost * z) / (0.46 * s), curPitch, maxPitch));
        B.hip[0][k] += softCap(hipShare * x, 0.08 * s);
        bendTrunk(B, k, ROLL, softAdd((-0.75 * trunkBoost * x) / (0.46 * s), curRoll, maxRoll));
      }
    }
  };
  const seatPelvis = () => {
    const gap = new Float64Array(n);
    for (let k = 0; k < n; k++) {
      // Preserve upright leg-driven gait height on pure walking stretches where no lean shifts the pelvis.
      // `planFootSteps` already handles leg reach inside `steps` phases unless lean/assist shifts the hips.
      const plainBody = (B.stepping[k]
        ? Math.abs(B.hip[2][k] - plainHipZ[k]) < 0.02 * s && Math.abs(B.hip[0][k] - plainHipX[k]) < 0.02 * s
        : Math.abs(B.hip[2][k] - plainHipZ[k]) < 1e-4 && Math.abs(B.hip[0][k] - plainHipX[k]) < 1e-4);
      gap[k] = B.stepping[k] && plainBody ? 0 : Math.max(0, B.hip[1][k] - legRoom(figure, B, k, plainBody ? 1.0015 : 0.9965));
    }
    const drop = over(gap, 0.22 * PLAN_RATE);
    for (let k = 0; k < n; k++) if (!B.stepping[k] || gap[k] > 0) B.hip[1][k] -= drop[k];
  };

  seatPelvis();
  for (let pass = 0; pass < 6; pass++) {
    settleArms();
    solveHands();
    aimForearms();
    solveHands();
    assist();
    seatPelvis();
  }
  settleArms();
  solveHands();
  let short = 0;
  let shortAt = 0;
  for (let side = 0; side < 2; side++) for (let k = 0; k < n; k++) if (H[side].touch[k] >= 0) { const e = gapAt(k, side, 0.99, vac); if (e > short) { short = e; shortAt = k * DT; } }
  need(short < 0.002, `${figure.name} cannot reach ${object?.name || 'the target'}: ${(short * 1000).toFixed(0)} mm short at ${shortAt.toFixed(2)} s`);

  // ── Head ──
  aimHead(figure, B, gaze, rows, n);

  // ── Dynamic Cloth Swing over finalized full-body timeline ──
  const clothSpec = figureClothSpec(figure);
  const sampleBodyCloth = (tau, scratch) => {
    const x = clamp(tau, 0, total) * PLAN_RATE;
    let i = Math.floor(x);
    let w = x - i;
    if (i >= n - 1) { i = n - 1; w = 0; }
    const j = w ? i + 1 : i;
    const v = 1 - w;
    const rx = B.x[i] * v + B.x[j] * w;
    const ry = B.y[i] * v + B.y[j] * w;
    const rz = B.z[i] * v + B.z[j] * w;
    const ryaw = B.yaw[i] * v + B.yaw[j] * w;
    const hdx = B.hip[0][i] * v + B.hip[0][j] * w;
    const hdy = B.hip[1][i] * v + B.hip[1][j] * w;
    const hdz = B.hip[2][i] * v + B.hip[2][j] * w;
    const hyaw = B.hip[4][i] * v + B.hip[4][j] * w;
    const spPitch = (B.spine[0][i] + B.spine[3][i]) * v + (B.spine[0][j] + B.spine[3][j]) * w;
    const spYaw = (B.spine[1][i] + B.spine[4][i]) * v + (B.spine[1][j] + B.spine[4][j]) * w;
    const spRoll = (B.spine[2][i] + B.spine[5][i]) * v + (B.spine[2][j] + B.spine[5][j]) * w;
    const lx = hdx - 0.20 * s * Math.sin(spRoll);
    const lz = hdz + 0.20 * s * Math.sin(spPitch);
    const cs = Math.cos(ryaw);
    const sn = Math.sin(ryaw);
    const o = scratch || { x: 0, y: 0, z: 0, yaw: 0 };
    o.x = rx + lx * cs + lz * sn;
    o.y = ry + hdy - 0.20 * s * (1 - Math.cos(spPitch));
    o.z = rz - lx * sn + lz * cs;
    o.yaw = ryaw + hyaw + 0.45 * spYaw;
    if (o.pos) { o.pos[0] = o.x; o.pos[1] = o.y; o.pos[2] = o.z; }
    return o;
  };
  const swingBuf = createGarmentLagBuffer();

  // ── Table ──
  const S = COL.stride;
  const table = new Float64Array(n * S);
  const shapeOut = createHandShapeBuffer();
  for (let k = 0; k < n; k++) {
    const o = k * S;
    const t = k * DT;
    table[o] = B.x[k]; table[o + 1] = B.y[k]; table[o + 2] = B.z[k]; table[o + 3] = B.yaw[k];
    for (let j = 0; j < 6; j++) table[o + COL.hips + j] = B.hip[j][k];
    for (let j = 0; j < 9; j++) table[o + COL.spine + j] = B.spine[j][k];
    for (let j = 0; j < 3; j++) table[o + COL.head + j] = B.head[j][k];
    table[o + COL.chest] = chest[k];
    clothSwingForFigure(figure, sampleBodyCloth, t, { dt: 1 / 60 }, swingBuf);
    const gOff = o + COL.garment;
    table[gOff] = swingBuf.midX;
    table[gOff + 1] = swingBuf.midZ;
    table[gOff + 2] = swingBuf.hemX;
    table[gOff + 3] = swingBuf.hemZ;
    table[gOff + 4] = swingBuf.twist;
    table[gOff + 5] = swingBuf.flare;
    table[gOff + 6] = swingBuf.turnRate;
    table[gOff + 7] = swingBuf.speed;
    table[gOff + 8] = swingBuf.trailPitch;
    table[gOff + 9] = swingBuf.lateralWhip;
    for (let i = 0; i < 2; i++) {
      for (let j = 0; j < 11; j++) table[o + COL.feet[i] + j] = B.feet[i][j][k];
      const h = o + COL.hands[i];
      for (let j = 0; j < 3; j++) table[h + j] = H[i].pos[j][k];
      for (let j = 0; j < 4; j++) table[h + 3 + j] = H[i].quat[4 * k + j];
      table[h + 7] = H[i].hold[k]; table[h + 8] = H[i].swivel[k]; table[h + 9] = H[i].roll[k]; table[h + 10] = H[i].touch[k]; table[h + 11] = H[i].carry[k];
      copyHandShape(shapeOut, shapeAt(i, t));
      const q = o + COL.shapes[i];
      table[q] = shapeOut.curl; table[q + 1] = shapeOut.cup; table[q + 2] = shapeOut.thumbAbduct; table[q + 3] = shapeOut.thumbOppose; table[q + 4] = shapeOut.wristPitch; table[q + 5] = shapeOut.wristYaw;
      for (let j = 0; j < 3; j++) { table[q + 6 + j] = shapeOut.grasp[j]; table[q + 9 + HAND_JOINT_COUNT + j] = shapeOut.contact[j]; }
      for (let j = 0; j < HAND_JOINT_COUNT; j++) table[q + 9 + j] = shapeOut.joints[j];
    }
  }
  return makePlayer({ name, figure, object, table, n, total, channels, values, contacts, marks: B.marks, events, warnings: Object.freeze(warnings), end: B.end, clothSpec });
}

// Turns the head from target to target, the ribs following a little.
function aimHead(figure, B, gaze, rows, n) {
  const list = gaze.slice().sort((a, b) => a.at - b.at);
  if (!list.length) return;
  const at = V();
  const look = V();
  const want = (g, k, out) => {
    const body = B.yaw[k] + B.hip[4][k] + B.spine[1][k] + B.spine[4][k] + B.spine[7][k];
    if (!g || !g.target) { out[0] = 0; out[1] = 0.05; return out; }
    headAt(figure, B, k, at);
    const p = typeof g.target === 'function' ? g.target(k * DT) : g.target.node !== undefined && rows.has(g.target) ? rows.get(g.target).subarray(12 * k, 12 * k + 3) : g.target;
    look.set(p[0] - at.x, p[1] - at.y, p[2] - at.z);
    const flat = Math.hypot(look.x, look.z);
    // Damp horizontal gaze yaw when looking nearly straight down or when a target passes directly behind the head
    // so neither zenith nor +-180 deg ever produces a snap.
    const rawYaw = wrapAngle(Math.atan2(look.x, look.z) - body);
    const backTaper = 1 - minJerk((Math.abs(rawYaw) - 1.65) / 1.15);
    out[0] = rawYaw * clamp((flat - 0.06) / 0.24, 0, 1) * backTaper;
    const nod = Math.atan2(-look.y, Math.max(0.05, flat)) - B.hip[3][k] - B.spine[0][k] - B.spine[3][k] - B.spine[6][k];
    // Eyes would cover part of the way down, so the head does not go all of it.
    out[1] = clamp(nod * 0.72, -0.7, 0.62);
    return out;
  };
  const soft = (a, limit) => limit * Math.tanh(a / limit);
  const a = [0, 0];
  const b = [0, 0];
  const spans = list.map((g) => {
    const k = clamp(Math.round(g.at * PLAN_RATE), 0, n - 1);
    const i = list.indexOf(g);
    want(list[i - 1], k, a);
    want(g, k, b);
    return g.seconds ?? Math.max(0.32, 1.15 * planHeadTurnDuration(Math.hypot(wrapAngle(b[0] - a[0]), b[1] - a[1])));
  });
  const yaw = new Float64Array(n);
  const nod = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    const t = k * DT;
    let y = 0;
    let p = 0.05;
    for (let i = 0; i < list.length; i++) {
      const w = minJerk((t - list[i].at) / spans[i]);
      if (w <= 0) break;
      want(list[i], k, b);
      y += wrapAngle(soft(b[0], 1.5) - y) * w;
      p += (b[1] - p) * w;
    }
    yaw[k] = y;
    nod[k] = p;
  }
  // Targets pass behind the head now and then; a short average keeps that a turn, not a snap.
  const ys = smooth(yaw, 0.12 * PLAN_RATE);
  const ps = smooth(nod, 0.12 * PLAN_RATE);
  for (let k = 0; k < n; k++) {
    const share = 0.2 * ys[k];
    bendTrunk(B, k, YAW, share);
    B.head[1][k] += ys[k] - share;
    B.head[0][k] += ps[k];
    B.head[2][k] += clamp(-0.05 * ys[k], -0.07, 0.07);
  }
}

// ── Playing ──────────────────────────────────────────────────────────────────

/** Reusable result of `plan.sample`: a pose with its own shape buffers, and the setter values. */
export function interactionState(plan) {
  const pose = createPoseBuffer();
  pose.spineDistribution = pose._pool.spineDistribution;
  pose.garmentLag = pose._pool.garmentLag;
  pose._kneeBuf = [[0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < 2; i++) {
    pose.hands[i].quat = [0, 0, 0, 1];
    pose.hands[i].shape = createHandShapeBuffer();
  }
  return { t: 0, pose, values: plan.channels.map((c) => ({ part: c.part, set: c.name, slot: c.slot, value: 0 })), handle: 0, touch: [-1, -1] };
}

function makePlayer({ name, figure, object, table, n, total, channels, contacts, marks, events, warnings, end, clothSpec }) {
  const S = COL.stride;
  const spread = [0, 1].map(side => contacts.some(c => c.side === side && c.reachArc));
  // Grip records in the engine's own form, so motion audits can measure slip.
  const grips = contacts.map((c) => (c.frame.node && typeof c.frame.at !== 'function' ? { obj: object, hand: c.side, anchor: c.frame.node, localPoint: Array.from(c.frame.at) } : null));
  const plan = {
    name, figure, object, seconds: total, channels, contacts, marks, end,
    events: Object.freeze({ ...events }),
    warnings,
    /** Whole frames of the plan at a frame rate. */
    frames: (fps = 60) => Math.ceil(total * fps - 1e-6),
    /** Pose and setter values at `t` seconds. Allocates nothing when `out` is given. */
    sample(t, out = interactionState(plan)) {
      const x = clamp(t, 0, total) * PLAN_RATE;
      let i = Math.floor(x + 1e-7);
      let w = x - i;
      if (i >= n - 1) { i = n - 1; w = 0; }
      if (w < 1e-6) w = 0;
      const a = i * S;
      const b = w ? a + S : a;
      const v = 1 - w;
      const { pose } = out;
      const q = table;
      const r = pose.root;
      r.x = q[a] * v + q[b] * w; r.y = q[a + 1] * v + q[b + 1] * w; r.z = q[a + 2] * v + q[b + 2] * w; r.yaw = q[a + 3] * v + q[b + 3] * w;
      let c = COL.hips;
      const h = pose.hips;
      h.dx = q[a + c] * v + q[b + c] * w; h.dy = q[a + c + 1] * v + q[b + c + 1] * w; h.dz = q[a + c + 2] * v + q[b + c + 2] * w;
      h.pitch = q[a + c + 3] * v + q[b + c + 3] * w; h.yaw = q[a + c + 4] * v + q[b + c + 4] * w; h.roll = q[a + c + 5] * v + q[b + c + 5] * w;
      c = COL.spine;
      const { lumbar, thoracic, cervical } = pose.spineDistribution;
      lumbar.pitch = q[a + c] * v + q[b + c] * w; lumbar.yaw = q[a + c + 1] * v + q[b + c + 1] * w; lumbar.roll = q[a + c + 2] * v + q[b + c + 2] * w;
      thoracic.pitch = q[a + c + 3] * v + q[b + c + 3] * w; thoracic.yaw = q[a + c + 4] * v + q[b + c + 4] * w; thoracic.roll = q[a + c + 5] * v + q[b + c + 5] * w;
      cervical.pitch = q[a + c + 6] * v + q[b + c + 6] * w; cervical.yaw = q[a + c + 7] * v + q[b + c + 7] * w; cervical.roll = q[a + c + 8] * v + q[b + c + 8] * w;
      pose.spine.pitch = lumbar.pitch + thoracic.pitch; pose.spine.yaw = lumbar.yaw + thoracic.yaw; pose.spine.roll = lumbar.roll + thoracic.roll;
      c = COL.head;
      pose.head.pitch = q[a + c] * v + q[b + c] * w; pose.head.yaw = q[a + c + 1] * v + q[b + c + 1] * w; pose.head.roll = q[a + c + 2] * v + q[b + c + 2] * w;
      pose.chestLift = q[a + COL.chest] * v + q[b + COL.chest] * w;
      c = COL.garment;
      const gl = pose.garmentLag;
      gl.kind = 'clothSwing';
      gl.fabric = clothSpec.fabric;
      gl.length = clothSpec.length;
      gl.midX = q[a + c] * v + q[b + c] * w;
      gl.midZ = q[a + c + 1] * v + q[b + c + 1] * w;
      gl.hemX = q[a + c + 2] * v + q[b + c + 2] * w;
      gl.hemZ = q[a + c + 3] * v + q[b + c + 3] * w;
      gl.twist = q[a + c + 4] * v + q[b + c + 4] * w;
      gl.flare = Math.max(0, q[a + c + 5] * v + q[b + c + 5] * w);
      gl.turnRate = q[a + c + 6] * v + q[b + c + 6] * w;
      gl.speed = Math.max(0, q[a + c + 7] * v + q[b + c + 7] * w);
      gl.trailPitch = q[a + c + 8] * v + q[b + c + 8] * w;
      gl.lateralWhip = q[a + c + 9] * v + q[b + c + 9] * w;
      for (let k = 0; k < 2; k++) {
        c = COL.feet[k];
        const f = pose.feet[k];
        for (let j = 0; j < 3; j++) f.pos[j] = q[a + c + j] * v + q[b + c + j] * w;
        f.yaw = q[a + c + 3] * v + q[b + c + 3] * w; f.pitch = q[a + c + 4] * v + q[b + c + 4] * w; f.toeBend = q[a + c + 5] * v + q[b + c + 5] * w;
        f.planted = q[a + c + 6] > 0.5 && q[b + c + 6] > 0.5; f.rocker = q[a + c + 7];
        const kx = q[a + c + 8] * v + q[b + c + 8] * w;
        const ky = q[a + c + 9] * v + q[b + c + 9] * w;
        const kz = q[a + c + 10] * v + q[b + c + 10] * w;
        const kl = kx * kx + ky * ky + kz * kz;
        if (kl > 1e-8) {
          const invK = 1 / Math.sqrt(kl);
          const kb = pose._kneeBuf[k];
          kb[0] = kx * invK; kb[1] = ky * invK; kb[2] = kz * invK;
          f.knee = kb;
        } else {
          f.knee = null;
        }
        c = COL.hands[k];
        const hand = pose.hands[k];
        for (let j = 0; j < 3; j++) hand.pos[j] = q[a + c + j] * v + q[b + c + j] * w;
        let l = 0;
        for (let j = 0; j < 4; j++) { const z = q[a + c + 3 + j] * v + q[b + c + 3 + j] * w; hand.quat[j] = z; l += z * z; }
        l = l > 1e-12 ? 1 / Math.sqrt(l) : 1;
        for (let j = 0; j < 4; j++) hand.quat[j] *= l;
        hand.hold = q[a + c + 7] * v + q[b + c + 7] * w; hand.swivel = q[a + c + 8] * v + q[b + c + 8] * w; hand.roll = q[a + c + 9] * v + q[b + c + 9] * w;
        hand.elbowCarry = q[a + c + 11] * v + q[b + c + 11] * w;
        hand.elbowSpread = spread[k] ? Math.max(0, hand.swivel) : 0;
        const touch = q[a + c + 10] === q[b + c + 10] ? q[a + c + 10] : -1;
        out.touch[k] = touch;
        hand.grip = touch >= 0 ? grips[touch] : null;
        c = COL.shapes[k];
        const m = hand.shape;
        m.curl = q[a + c] * v + q[b + c] * w; m.cup = q[a + c + 1] * v + q[b + c + 1] * w; m.thumbAbduct = q[a + c + 2] * v + q[b + c + 2] * w; m.thumbOppose = q[a + c + 3] * v + q[b + c + 3] * w;
        m.wristPitch = q[a + c + 4] * v + q[b + c + 4] * w; m.wristYaw = q[a + c + 5] * v + q[b + c + 5] * w;
        for (let j = 0; j < 3; j++) { m.grasp[j] = q[a + c + 6 + j] * v + q[b + c + 6 + j] * w; m.contact[j] = q[a + c + 9 + HAND_JOINT_COUNT + j] * v + q[b + c + 9 + HAND_JOINT_COUNT + j] * w; }
        for (let j = 0; j < HAND_JOINT_COUNT; j++) m.joints[j] = q[a + c + 9 + j] * v + q[b + c + 9 + j] * w;
      }
      out.t = t;
      out.handle = readChannels(channels, t, out.values);
      return out;
    },
    /** Poses the object at `t` seconds and returns the handle angle. */
    drive(t) {
      const handle = readChannels(channels, t, plan.state.values);
      setChannels(channels, plan.state.values, handle);
      return handle;
    },
    /** A pose with memory of its own, for `chainMotionPhases` and other callers that keep several. */
    pose: (frame, fps = 60) => plan.sample(frame / fps).pose,
  };
  plan.state = interactionState(plan);
  return Object.freeze(plan);
}

/** Poses the object, then the figure, at a frame of the plan. Allocates no pose data. */
export function applyInteraction(figure, plan, frame, fps = 60) {
  const t = frame / fps;
  plan.sample(t, plan.state);
  setChannels(plan.channels, plan.state.values, plan.state.handle);
  return figure.applyPose(plan.state.pose);
}

const _frameRow = new Float64Array(12);
const _toStage = new T.Matrix4();

/** Stage point that contact `index` asks its hand to hold at `t`, read from the posed object. */
export function contactPoint(plan, index, t, out = V()) {
  const stage = plan.figure.root.parent;
  _toStage.identity();
  if (stage) { stage.updateWorldMatrix(true, false); _toStage.copy(stage.matrixWorld).invert(); }
  readFrame(plan.contacts[index].frame, t, _toStage, _frameRow, 0);
  return out.set(_frameRow[0], _frameRow[1], _frameRow[2]);
}

// ── Reading handles ──────────────────────────────────────────────────────────

/** World place of a handle in its object's closed state, in stage metres, with its outward direction. */
export function handlePlace(figure, object, index) {
  const f = anchorsOf(object).handle[index];
  f.node.updateWorldMatrix(true, false);
  const p = anchorPoint(f, V());
  const out = anchorAxis(f, 'z', V());
  const stage = figure.root.parent;
  if (stage) {
    stage.updateWorldMatrix(true, false);
    const inv = stage.matrixWorld.clone().invert();
    p.applyMatrix4(inv);
    out.transformDirection(inv);
  }
  return { point: p, out, frame: f };
}

/** Reach time for a hand path, at least `floor` seconds. */
export const reachSeconds = (distance, floor = 0.5) => Math.max(floor, planReachDuration(distance));

// ── Writing a choreography ───────────────────────────────────────────────────

/**
 * Notebook for a choreography: it keeps the clock and the place while the body phases are laid
 * end to end, and hands everything to `planInteraction`.
 *
 *   walk(points, opts)   steps(path, seconds, opts)   stand(seconds)   standUntil(t)
 *   drive(op, at)   touch(side, contact)   look(at, target)   bend(channel, amount, times)
 *   rootAt(t)       place of the body at a time already laid down
 */
export function createScript(figure, object, name) {
  const spec = { name, body: [], drives: [], lean: [], gaze: [], hands: [[], []], events: {} };
  const s = {
    spec, clock: 0, at: null, feet: null, tracks: new Map(),
    walk(points, opts) {
      const phase = walkPhase(figure, points, opts);
      spec.body.push(phase);
      s.clock += phase.seconds;
      const e = phase.walk.plan.pose(phase.walk.plan.endFrame);
      s.at = stance(e.root.x, e.root.z, e.root.yaw);
      s.feet = e.feet.map((f) => ({ x: f.pos[0], z: f.pos[2], yaw: f.yaw }));
      return s.clock;
    },
    steps(path, seconds, opts = {}) {
      const fullPath = s.at ? [s.at, ...path] : path;
      const feet0 = s.feet || [footAt(figure, fullPath[0], 0), footAt(figure, fullPath[0], 1)];
      const go = makeSteps(figure, { path: fullPath, seconds, ...opts }, s.clock, feet0);
      const dur = Math.max(seconds, go.fsPlan.duration);
      spec.body.push({ steps: { path: fullPath, ...opts, go }, seconds: dur });
      s.at = go.end;
      s.feet = go.endFeet;
      s.clock += dur;
      return s.clock;
    },
    stand(seconds, place = null) {
      if (place) { s.at = place; if (!s.feet) s.feet = [footAt(figure, place, 0), footAt(figure, place, 1)]; }
      if (seconds > 1e-6) { spec.body.push({ stand: s.at, seconds }); s.clock += seconds; }
      return s.clock;
    },
    standUntil: (t) => s.stand(Math.max(0, t - s.clock)),
    drive(op, at) { spec.drives.push({ op, at }); return at + durationOf(op); },
    touch(side, contact) { spec.hands[side].push(contact); return contact; },
    look(at, target, seconds) { spec.gaze.push({ at: Math.max(0, at), target, seconds }); },
    bend(channel, amount, at) { spec.lean.push({ channel, amount, at }); },
    mark(events) { Object.assign(spec.events, events); },
    rootAt(t) {
      let t0 = 0;
      let last = s.at;
      for (const p of spec.body) {
        if (t <= t0 + p.seconds || p === spec.body.at(-1)) {
          if (p.walk) { const { plan } = p.walk; const r = plan.pose(clamp(plan.startFrame + (t - t0) * 60, plan.startFrame, plan.endFrame)).root; return stance(r.x, r.z, r.yaw); }
          if (p.stand) return p.stand;
          if (p.steps.go?.fsPlan) {
            const { fsPlan } = p.steps.go;
            const r = fsPlan.pose(clamp(((t - t0) / Math.max(EPS, p.seconds)) * fsPlan.duration, 0, fsPlan.duration)).root;
            return stance(r.x, r.z, r.yaw);
          }
          const { path } = p.steps;
          if (!s.tracks.has(p)) s.tracks.set(p, stepsCurve(path, p.seconds, p.steps.ramp ?? 0.42));
          return s.tracks.get(p).place(t - t0);
        }
        t0 += p.seconds;
        last = p.stand || last;
      }
      return last;
    },
    /** First time from `t` on at which `test(root)` holds, up to `end`. */
    when(test, t = 0, end = s.clock) {
      for (let q = t; q <= end; q += 1 / 60) if (test(s.rootAt(q), q)) return q;
      return end;
    },
    /** Distance in plan from the shoulder of `side` to a point, for a body at `r`. */
    apart(side, p, r) {
      const w = (side ? 1 : -1) * figure.dims.shoulderX;
      return Math.hypot(p.x - r.x - w * Math.cos(r.yaw), p.z - r.z + w * Math.sin(r.yaw));
    },
    /**
     * Last time up to `end` at which the shoulder of `side` is within `reach` metres of `point(t)`,
     * in plan, and the point no less than `ahead` metres in front of the body.
     */
    within(side, point, t, end, reach = 0.56, ahead = -0.24) {
      for (let q = t; q <= end; q += 1 / 60) {
        const r = s.rootAt(q);
        const p = point(q);
        const front = (p.x - r.x) * Math.sin(r.yaw) + (p.z - r.z) * Math.cos(r.yaw);
        if (front < ahead * figure.scale) return q;
        if (s.apart(side, p, r) > reach * figure.scale) return q;
      }
      return end;
    },
    plan: (extra = {}) => planInteraction(figure, object, { ...spec, ...extra, events: { ...spec.events, ...extra.events } }),
  };
  return s;
}
