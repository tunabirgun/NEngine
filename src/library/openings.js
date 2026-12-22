/**
 * NEngine Openings — operating doors, windows and controls, and fitting them into shells
 *
 * `userData.info.operation` is what a character reads to work an object. It names the contract
 * frames of `anchors.js` rather than repeating them:
 *
 *   { type, parts: [{ id, frame, index, set, slot, handing, latch, handles, push, edge, times }],
 *     sweep: [...], gaze: [[x, y, z], ...] }
 *
 *   type     hinged | double | sliding | revolving | sash | casement | shutters | drawer |
 *            curtain | control
 *   frame    hinge | slider | revolve | handle: the anchor list that `index` points into
 *   set      name of the setter on `userData.api`; `slot` is its first argument, or null when the
 *            setter takes only the value. Values are radians, metres, or a press depth in metres
 *   handing  left | right: where the hinges are, seen by someone the leaf opens toward
 *   latch    { release, angle } | null: handle rotation that frees the bolt, and the leaf angle
 *            within which it can catch again
 *   handles  [{ index, side, lead, trail, sign, stand, toward }]: `side` is pull (the leaf comes
 *            to you), push or both; `lead` the hand nearest the latch, `trail` the hand nearest
 *            the hinges, which filmed people use to follow and to close; `sign` turns a positive
 *            `setHandle` value into the frame's own angle; `stand` a spot on the floor and
 *            `toward` the direction to face from it. `at`, `palm`, `along` and `pivot` are the
 *            hand's place, the way out of the object, the line of the grip and the centre a
 *            turning handle turns about, all with the object at rest and in object metres
 *   joint    how a value moves the part: `{ kind: 'hinge', at, axis, width, height, thickness }`
 *            turns by minus the value, with the hinge line on the face the leaf opens toward,
 *            `{ kind: 'slide', along, box }` shifts, `{ kind: 'turn', at, axis }` turns by the
 *            value, `{ kind: 'press', along }` shifts a control
 *   push     { side, inset, height }: where a palm drives the leaf once it is free
 *   states   [{ name, from, to }]: thresholds of a control on its own travel
 *   times    recommended seconds, taken from `OPERATION_TIMES`
 *   sweep    space the parts pass through: sector, box or cylinder, in object metres
 *   gaze     points worth a look, in order
 */

import * as T from '../core/three.js';
import {
  OPERATION_TIMES, evalDoorAction, evalLeaf, evalPress, doorActionState, leafState, pressState,
  hingeFriction, planCloserSwing, planDoorAction, planLeafSwing, planPress, planRevolve, planSlide,
} from '../kinematics/leaf_dynamics.js';
import { tagDoorSwing, tagExclusionZone, tagFurniture } from '../validation/spatial_tags.js';
import { anchorAxis, anchorPoint, anchorsOf, tagAnchors } from './anchors.js';
import { bodySpec, measureBody } from './bodies.js';
import { expose, gripAnchor, seat, uid } from './common.js';
import { CLOSER_SIZES, inertiaAboutAxis } from './physical.js';

const PI = Math.PI;
const UP = Object.freeze([0, 1, 0]);
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** Clearance below a leaf, in metres. */
export const UNDER = 0.008;

/** Seconds from `OPERATION_TIMES` by name, as an operating record lists them. */
export const recommendedTimes = (...names) => Object.freeze(Object.fromEntries(names.map((n) => [n, OPERATION_TIMES[n].value])));

function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value) && !value.isObject3D) {
    Object.freeze(value);
    for (const key of Object.keys(value)) freeze(value[key]);
  }
  return value;
}

/** Operating record of an object, or `null`. */
export const operationOf = (obj) => obj?.userData?.info?.operation ?? null;

// ── Handles ──────────────────────────────────────────────────────────────────

/**
 * Contract frame and controller notes for one handle on a hinged leaf. `turn` is the largest
 * rotation in the direction that works the latch, `sign` that direction about +Z of the leaf.
 */
export function leafHandle(built, { name, motion, turn = 0, sign = 1, both = false, returnTorque = null }) {
  const face = built.frame.z[2];
  const own = sign * face;
  const range = motion !== 'turn' ? { min: null, max: null } : both ? { min: -turn, max: turn } : own > 0 ? { min: 0, max: turn } : { min: -turn, max: 0 };
  return {
    anchor: { ...built.frame, name, motion, ...range, returnTorque },
    note: { face, sign: motion === 'turn' ? own : 0 },
    pivot: built.pivot,
    sign: motion === 'turn' ? sign : 0,
  };
}

/** Sets every latch handle of a leaf to the pressed angle `q`; allocates nothing. */
export function turnHandles(list, q) {
  for (let i = 0; i < list.length; i++) if (list[i].pivot && list[i].sign) list[i].pivot.rotation.z = list[i].sign * q;
}

const _rest = new T.Matrix4();
const _root = new T.Matrix4();
const _place = new T.Vector3();

/** Place and directions of a handle frame in the metres of `g`, which must be at rest. */
export function restOf(g, frame) {
  g.updateWorldMatrix(true, true);
  _rest.multiplyMatrices(_root.copy(g.matrixWorld).invert(), frame.node.matrixWorld);
  const dir = (v) => _place.fromArray(v).transformDirection(_rest).toArray();
  const at = _place.fromArray(frame.origin).applyMatrix4(_rest).toArray();
  const along = dir(frame.y);
  return { at, palm: dir(frame.z), along, pivot: at.map((v, i) => v - along[i] * frame.arm) };
}

// Which hand meets a handle: face it, and see on which side of the hinge line it lies.
function handsFor(face, s) {
  const lead = face * s > 0 ? 'right' : 'left';
  return { lead, trail: lead === 'right' ? 'left' : 'right' };
}

// ── Assembly ─────────────────────────────────────────────────────────────────

/** Named, seated group of a new object, with the shorthand its builder works in. */
export function begin(K, parent, opts, prefix, row) {
  const name = uid(prefix, opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const n = (mesh, part) => { mesh.name = `${name}.${part}`; return mesh; };
  return { K, m: K.m, g, name, row, opts, n };
}

/**
 * One leaf on its pivot. The hinge line lies on the face the leaf opens toward, as a butt hinge
 * does, so the leaf clears its own frame. Content is drawn in `b`, centred across the leaf, foot
 * at y = 0 and faces at z = -t/2 and +t/2; `s` points from the hinges to the free edge. With
 * `axis` 'sill' or 'head' the leaf tilts about its foot or its head, which lies at `y`.
 */
export function hang(ctx, id, { s = 1, x, y = 0, z, w, h, t, max, toward = 1, y0 = UNDER, axis = 'jamb' }) {
  const { K, g, name } = ctx;
  const upright = axis === 'jamb';
  const node = K.dynamic(g, `${name}.${id}`, x, upright ? y0 : y, z);
  const b = K.group(node, upright ? (s * w) / 2 : 0, axis === 'head' ? -h : 0, (-toward * t) / 2);
  b.name = `${name}.${id}Body`;
  return { id, node, b, s, x, y, z, w, h, t, max, toward, y0, axis, handles: [], latch: null, closer: null };
}

/** The same handle on both faces of a leaf, sharing one spindle. */
export function bothFaces(leaf, make, spec, faces = [1, -1]) {
  for (const face of faces) {
    const built = make(face, (face * leaf.t) / 2);
    leaf.handles.push(leafHandle(built, { ...spec, name: `${leaf.id}.${face > 0 ? 'front' : 'back'}`, sign: spec.sign ?? leaf.s }));
  }
}

/** Setters of hung leaves; angles are clamped to each leaf's range and nothing is allocated. */
export function swingSetters(leaves) {
  const setLeaf = (i, q) => {
    const leaf = leaves[i];
    if (!leaf) return;
    const a = clamp(q, 0, leaf.max);
    if (leaf.axis === 'jamb') leaf.node.rotation.y = -leaf.s * leaf.toward * a;
    else leaf.node.rotation.x = (leaf.axis === 'sill' ? 1 : -1) * leaf.toward * a;
    if (leaf.follow) leaf.follow(a);
  };
  const setOpen = (q, second = q) => { setLeaf(0, q); if (leaves.length > 1) setLeaf(1, second); };
  const setHandle = (q) => { for (let i = 0; i < leaves.length; i++) turnHandles(leaves[i].handles, clamp(q, 0, leaves[i].latch?.release ?? 0)); };
  const setDoorState = (q, handle = 0) => { setOpen(q); setHandle(handle); };
  setOpen(0);
  return { setOpen, setLeaf, setHandle, setDoorState };
}

/**
 * Tags a finished door or window: measures it and each moving part, writes the contract frames,
 * the operating record and the swept volumes, and exposes the setters.
 *
 * `leaves`   [{ id, node, s, x, z, w, h, y0, max, handles, latch, closer, axis }] hinged parts.
 *            `s` is +1 when the leaf runs from its hinge toward +X. `axis: 'sill'` is a hopper
 *            hung along its foot, `'head'` a hatch hung along its head
 * `slides`   [{ id, node, x, y, z, along, min, max, handles, mu, friction, balanced, w, h, d }]
 * `rotor`    { node, wings, radius, height, maxSpeed, handles }
 */
export function finishOpening(ctx, { type, api, leaves = [], slides = [], rotor = null, solids, times, gaze, info = {}, anchors = {}, kind = 'door', grounded = true }) {
  const { g, name, row, opts } = ctx;
  const body = bodySpec(g, row);
  tagFurniture(g, {
    ...body, id: name, kind, com: 'measured', solids, grounded, corridorExempt: true,
    allowContactWith: opts.allowContactWith, wallBacked: opts.wallBacked, cabinetry: kind === 'cabinet',
  });

  const frames = { hinge: [], slider: [], handle: [] };
  const parts = [];
  const sweep = [];
  const measure = (node) => measureBody(g, row.body, { under: node });
  const addHandles = (list, side, stand) => list.map((h, k) => {
    frames.handle.push(h.anchor);
    return { index: frames.handle.length - 1, side: side(h, k), sign: h.note.sign, ...stand(h, k) };
  });

  leaves.forEach((leaf, i) => {
    const { s = 1, x, z = 0, y0 = 0, w, h, max, axis = 'jamb' } = leaf;
    const own = measure(leaf.node);
    const line = axis === 'jamb' ? [x, y0, z] : [x, leaf.y, z];
    const dir = axis === 'jamb' ? UP : [1, 0, 0];
    const width = axis === 'jamb' ? w : h;
    const frame = axis === 'jamb'
      ? { x: [s, 0, 0], z: [0, 0, leaf.toward ?? 1] }
      : { x: [0, axis === 'sill' ? 1 : -1, 0], z: [0, 0, leaf.toward ?? 1] };
    frames.hinge.push({
      name: leaf.id, at: line, ...frame, min: 0, max, width, mass: own.mass, inertia: inertiaAboutAxis(own, line, dir),
      closer: leaf.closer ? { size: leaf.closer.size, latchAngle: leaf.closer.latchAngle } : null,
      friction: hingeFriction({ mass: own.mass, width, height: axis === 'jamb' ? h : w }),
    });
    const toward = leaf.toward ?? 1;
    parts.push({
      id: leaf.id, frame: 'hinge', index: i, set: leaf.set || 'setLeaf', slot: leaf.set ? null : i,
      handing: axis === 'jamb' ? (s * toward > 0 ? 'left' : 'right') : null,
      latch: leaf.latch || null,
      handles: addHandles(leaf.handles, (hd) => (hd.note.face * toward > 0 ? 'pull' : 'push'), (hd) => {
        const face = hd.note.face;
        // Clear of the leaf's own arc on the pull side, one short step off on the push side.
        const off = face * toward > 0 ? Math.min(0.7, 0.35 + 0.4 * w) : 0.5;
        const beside = x + s * (w + (face * toward > 0 ? 0.12 : -0.12));
        return { ...handsFor(face, s), stand: [beside, 0, z + face * off], toward: [0, 0, -face] };
      }),
      push: axis === 'jamb' && w > 0.5 ? { side: 'push', inset: [0.25, 0.35], height: [1, 1.5] } : null,
      edge: { node: leaf.node, at: [s * w, h / 2, 0] },
      joint: { kind: 'hinge', at: line, axis: null, width, height: axis === 'jamb' ? h : w, thickness: leaf.t ?? 0.03 },
      times: times[leaf.id] || times,
    });
    if (axis === 'jamb') {
      const from = s > 0 ? 0 : PI;
      const to = s * toward > 0 ? from + max : from - max;
      sweep.push({ part: leaf.id, shape: 'sector', hinge: [x, z], radius: w, from, to, y0, y1: y0 + h });
    } else {
      const reach = h * Math.sin(Math.min(max, PI / 2));
      sweep.push({ part: leaf.id, shape: 'box', min: [x - w / 2, axis === 'sill' ? leaf.y : leaf.y - h, Math.min(z, z + toward * reach)], max: [x + w / 2, axis === 'sill' ? leaf.y + h : leaf.y, Math.max(z, z + toward * reach)] });
    }
  });

  slides.forEach((slide, i) => {
    const own = measure(slide.node);
    // Counterweights weigh as much as the sash they balance and move with it.
    const mass = own.mass * (slide.balanced ? 2 : 1);
    const { along, x = 0, y = 0, z = 0, min, max, w, h, d } = slide;
    // +Y is up unless the part itself travels upward.
    const frame = Math.abs(along[1]) > 0.5 ? { x: along, z: [0, 0, 1] } : { x: along, y: UP };
    frames.slider.push({ name: slide.id, at: [x, y, z], ...frame, min, max, mass, mu: slide.mu ?? 0 });
    parts.push({
      id: slide.id, frame: 'slider', index: i, set: slide.set || 'setSlide', slot: slide.set ? null : i, handing: null, latch: null,
      friction: slide.friction ?? null,
      handles: addHandles(slide.handles, () => 'both', (hd) => {
        const face = hd.anchor.z[2] < 0 ? -1 : 1;
        const right = face * along[0] > 0 ? 'left' : 'right';
        const vertical = Math.abs(along[0]) < 0.5;
        return { lead: vertical ? 'right' : right, trail: vertical ? 'left' : right === 'right' ? 'left' : 'right', stand: [x + hd.anchor.at[0] * 0.9, 0, z + face * 0.5], toward: [0, 0, -face] };
      }),
      push: null, edge: null, times: times[slide.id] || times,
      joint: { kind: 'slide', along, box: { min: [x - w / 2, y, z - d / 2], max: [x + w / 2, y + h, z + d / 2] } },
    });
    if (slide.sweep !== false) {
      const lo = [x - w / 2, y, z - d / 2];
      const hi = [x + w / 2, y + h, z + d / 2];
      for (let k = 0; k < 3; k++) { if (along[k] > 0) hi[k] += max * along[k]; else lo[k] += max * along[k]; }
      sweep.push({ part: slide.id, shape: 'box', min: lo, max: hi });
    }
  });

  if (rotor) {
    const own = measure(rotor.node);
    frames.revolve = { y: UP, z: [0, 0, 1], wings: rotor.wings, radius: rotor.radius, inertia: inertiaAboutAxis(own, [0, 0, 0], UP), maxSpeed: rotor.maxSpeed };
    parts.push({
      id: 'rotor', frame: 'revolve', index: 0, set: 'setTurn', slot: null, handing: null, latch: null,
      handles: addHandles(rotor.handles, () => 'push', () => ({ lead: 'right', trail: 'left', stand: [rotor.radius * 0.45, 0, rotor.radius + 0.6], toward: [0, 0, -1] })),
      push: { side: 'push', inset: [0.2, 0.4], height: [0.9, 1.3] }, edge: null, times,
      joint: { kind: 'turn', at: [0, 0, 0], axis: [0, 1, 0], width: rotor.radius, height: rotor.height },
    });
    sweep.push({ part: 'rotor', shape: 'cylinder', center: [0, 0], radius: rotor.radius, y0: 0, y1: rotor.height });
  }

  tagAnchors(g, Object.fromEntries(Object.entries(frames).filter(([, v]) => (Array.isArray(v) ? v.length : v))));
  const made = anchorsOf(g);
  for (const part of parts) {
    if (part.frame === 'hinge') part.joint.axis = made.hinge[part.index].y.slice();
    part.handles = part.handles.map((h) => ({ ...h, ...restOf(g, made.handle[h.index]) }));
  }
  const operation = parts.length ? freeze({ type, parts, sweep, gaze: gaze || [] }) : null;
  if (opts.clearance !== false && operation) declareSweep(g, name, operation.sweep, kind);
  expose(g, api, anchors, { ...info, variant: row.id, operation });
  for (const part of parts) if (part.edge) expose(g, {}, { [`${part.id}Node`]: part.edge.node });
  // The names the plain hinged door uses, so existing door actions can take these handles too.
  if (kind === 'door' && leaves.length) {
    for (const [key, face] of [['handleFront', 1], ['handleBack', -1]]) {
      const held = leaves.flatMap((l) => l.handles).find((h) => h.note.face === face);
      if (held) expose(g, {}, { [key]: gripAnchor(ctx.K, held.anchor.node, `${name}.${key}`, ...held.anchor.at, held.anchor.handPose) });
    }
  }
  return g;
}

// ── Swept volumes ────────────────────────────────────────────────────────────

/**
 * Hands the swept volumes to the validators that already exist: a sector on the floor becomes a
 * door swing (`DOOR_SWING_BLOCKED`), and every volume an exclusion zone for furniture and props
 * (`EXCLUSION_ZONE_BREACH`). People and walking corridors may pass; they move with the leaf.
 */
export function declareSweep(obj, name, sweep, kind = 'door') {
  const own = { ignore: [name], appliesTo: ['furniture', 'props'] };
  for (const v of sweep) {
    const id = `${name}.${v.part}.clear`;
    if (v.shape === 'sector') {
      if (kind === 'door') tagDoorSwing(obj, { id: `${name}.${v.part}.swing`, hinge: v.hinge, radius: v.radius, fromAngle: v.from, toAngle: v.to, ignore: [name] });
      const steps = Math.max(6, Math.ceil(Math.abs(v.to - v.from) / 0.14));
      const polygon = [v.hinge.slice()];
      for (let i = 0; i <= steps; i++) {
        const a = v.from + ((v.to - v.from) * i) / steps;
        polygon.push([v.hinge[0] + v.radius * Math.cos(a), v.hinge[1] + v.radius * Math.sin(a)]);
      }
      tagExclusionZone(obj, { id, shape: 'polygon', polygon, yMin: v.y0, yMax: v.y1, ...own });
    } else if (v.shape === 'box') tagExclusionZone(obj, { id, shape: 'box', min: v.min, max: v.max, ...own });
    else tagExclusionZone(obj, { id, shape: 'cylinder', center: v.center, radius: v.radius, yMin: v.y0, yMax: v.y1, ...own });
  }
}

// ── Working an object ────────────────────────────────────────────────────────

/**
 * Plan for one part of an object, with mass, friction, latch and hand position read from its own
 * frames. `action` is `open`, `close`, `closer` (the leaf shuts itself), `turn` for a revolving
 * door or `press` for a control. `from` and `to` override the ends of the range, `pace` the hand
 * speed. Pass the result to `driveOperation`.
 */
export function planOperation(obj, { part = 0, action = 'open', from = null, to = null, pace = 1, ...rest } = {}) {
  const op = operationOf(obj);
  const item = op?.parts[part];
  if (!item) throw new RangeError(`planOperation: ${obj?.name || 'object'} has no operable part ${part}`);
  const anchors = anchorsOf(obj);
  const frame = item.frame === 'revolve' ? anchors.revolve : anchors[item.frame][item.index];
  const base = { item, set: obj.userData.api[item.set], handle: obj.userData.api.setHandle || null, slot: item.slot };
  if (item.frame === 'hinge') {
    const open = action === 'open';
    const a = from ?? (open ? frame.min : frame.max);
    const b = to ?? (open ? frame.max : frame.min);
    if (action === 'closer') {
      if (!frame.closer) throw new RangeError(`planOperation: ${obj.name} part ${item.id} has no closer`);
      return { ...base, kind: 'leaf', plan: planCloserSwing({ from: a, inertia: frame.inertia, moment: CLOSER_SIZES[frame.closer.size - 1].closing[0], latchAngle: frame.closer.latchAngle, ...rest }), state: leafState() };
    }
    const grip = item.handles.length ? anchors.handle[item.handles[0].index] : null;
    const arm = grip ? Math.max(0.15, Math.abs(frame.width - gripInset(frame, grip))) : frame.width * 0.85;
    const closer = open && frame.closer ? CLOSER_SIZES[frame.closer.size - 1].closing[1] : 0;
    const swing = planLeafSwing({ mass: frame.mass, inertia: frame.inertia, width: frame.width, arm, from: a, to: b, resist: frame.friction + closer, pace, ...rest });
    const knob = grip?.kind === 'knob';
    const plan = planDoorAction({ swing, release: item.latch?.release ?? 0, latchAngle: item.latch?.angle, handleSeconds: (knob ? OPERATION_TIMES.knobTurn : OPERATION_TIMES.handleTurn).value / pace });
    return { ...base, kind: 'door', plan, state: doorActionState() };
  }
  if (item.frame === 'slider') {
    const open = action !== 'close';
    const plan = planSlide({ mass: frame.mass, from: from ?? (open ? frame.min : frame.max), to: to ?? (open ? frame.max : frame.min), mu: frame.mu, friction: item.friction, pace: pace * (item.times.sashLift ? 0.75 : 1), ...rest });
    return { ...base, kind: 'leaf', plan, state: leafState() };
  }
  if (item.frame === 'revolve') {
    return { ...base, kind: 'leaf', plan: planRevolve({ inertia: frame.inertia, radius: frame.radius, maxSpeed: frame.maxSpeed, from: from ?? 0, ...rest }), state: leafState() };
  }
  // A dial goes to any angle and stays; a switch or button runs its whole travel.
  const dial = item.stays && !item.snap;
  const travel = dial && to !== null ? Math.abs(to) : item.travel;
  const plan = planPress({ travel, actuation: Math.min(item.actuation, travel), snapAt: item.snap ? item.actuation : null, stays: dial, press: (dial ? OPERATION_TIMES.knobTurn : OPERATION_TIMES.press).value / pace, ...rest });
  return { ...base, kind: 'press', plan, back: action === 'close', sign: dial && to < 0 ? -1 : 1, travel, state: pressState() };
}

// Distance from the free edge to the hand, along the leaf, from the handle's place on its node.
const _hand = new T.Vector3();
const _line = new T.Vector3();
const _axis = new T.Vector3();
function gripInset(hinge, handle) {
  hinge.node.updateWorldMatrix(true, false);
  handle.node.updateWorldMatrix(true, false);
  anchorPoint(handle, _hand).sub(anchorPoint(hinge, _line));
  const up = anchorAxis(hinge, 'y', _axis);
  _hand.addScaledVector(up, -_hand.dot(up));
  const scale = _line.setFromMatrixColumn(hinge.node.matrixWorld, 0).length();
  return hinge.width - _hand.length() / scale;
}

/** Poses the object at time `t` of a plan and returns the plan's reused state. */
export function driveOperation(plan, t) {
  const { state, set, slot } = plan;
  let value;
  if (plan.kind === 'door') {
    evalDoorAction(t, plan.plan, state);
    value = state.angle;
    if (plan.handle) plan.handle(state.handle);
  } else if (plan.kind === 'press') {
    evalPress(t, plan.plan, state);
    value = plan.back ? plan.travel - state.depth : plan.sign * state.depth;
  } else {
    evalLeaf(t, plan.plan, state);
    value = state.position;
  }
  if (slot === null) set(value); else set(slot, value);
  return state;
}

/** Whole length of a plan in seconds. */
export const operationSeconds = (plan) => plan.plan.duration;

// ── Fitting ──────────────────────────────────────────────────────────────────

/**
 * Openings a shell declares on its walls, in shell metres: `at` is the middle of the wall
 * thickness at the foot of the opening, `yaw` turns +Z of a fitted object into the room.
 */
export function openingsOf(shell) {
  const list = [];
  for (const wall of shell?.userData?.nx?.walls || []) {
    const [nx, , nz] = wall.normal;
    const tangent = wall.tangent || [nz, 0, -nx];
    for (const op of wall.openings) {
      if (op.kind === 'niche' || op.kind === 'alcove') continue;
      const back = wall.thickness / 2;
      list.push({
        id: op.id, kind: op.kind, wallId: wall.id, w: op.w, h: op.h, sill: op.v, arch: op.arch ? 'round' : 'square',
        depth: wall.thickness, normal: [nx, 0, nz], yaw: Math.atan2(nx, nz),
        at: [wall.point[0] + tangent[0] * op.u - nx * back, wall.point[1] + op.v, wall.point[2] + tangent[2] * op.u - nz * back],
      });
    }
  }
  return list;
}

const _box = new T.Box3();
const _inverse = new T.Matrix4();
const _local = new T.Matrix4();

// Direct children of the shell that lie wholly within an opening: its built-in glazing or gate.
function fillersOf(shell, op) {
  shell.updateWorldMatrix(true, true);
  _inverse.copy(shell.matrixWorld).invert();
  const along = [op.normal[2], -op.normal[0]];
  const found = [];
  for (const child of shell.children) {
    _box.makeEmpty();
    child.traverse((o) => {
      if (!o.isMesh) return;
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      _box.union(o.geometry.boundingBox.clone().applyMatrix4(_local.multiplyMatrices(_inverse, o.matrixWorld)));
    });
    if (_box.isEmpty()) continue;
    const { min, max } = _box;
    let inside = min.y > op.at[1] - 0.06 && max.y < op.at[1] + op.h + 0.06;
    for (const x of [min.x, max.x]) for (const z of [min.z, max.z]) {
      const u = (x - op.at[0]) * along[0] + (z - op.at[2]) * along[1];
      const d = (x - op.at[0]) * op.normal[0] + (z - op.at[2]) * op.normal[2];
      if (Math.abs(u) > op.w / 2 + 0.12 || Math.abs(d) > op.depth / 2 + 0.16) inside = false;
    }
    if (inside) found.push(child);
  }
  return found;
}

// Setters of the plain hinged door that shells build in, by what they were given.
const LEGACY = Object.freeze({
  setOpen: (f) => (u) => f.share(u),
  setDoorAngle: (f) => (rad) => f.turn(rad),
  setHandle: (f) => (rad) => f.call('setHandle', Math.abs(rad)),
  setDoorState: (f) => (rad, handle = 0) => { f.turn(rad); if (f.api.setHandle) f.api.setHandle(Math.abs(handle)); },
});

/*
 * Keeps scene code that drove the old piece working. A shell setter that moved it now moves the
 * fitted piece by the same share of its travel; one that has nothing left to move throws, and so
 * do the setters of the removed piece itself. Which setters those are is found by trying each
 * once and putting everything back, so it holds for shells written later.
 */
function handOver(shell, removed, fitted) {
  const api = fitted.userData.api || {};
  const part = operationOf(fitted)?.parts[0];
  const frames = anchorsOf(fitted);
  const frame = part && (part.frame === 'revolve' ? null : frames[part.frame]?.[part.index]);
  const missing = (name) => { throw new Error(`${name} drove the piece that ${fitted.name} replaced, and ${fitted.name} (${fitted.userData.info.variant}) has nothing for it to move`); };
  const to = {
    api,
    share: (u, name = 'setOpen') => (frame && api.setOpen ? api.setOpen(clamp(u, 0, 1) * frame.max) : missing(name)),
    call: (name, v) => (api[name] ? api[name](v) : missing(name)),
  };
  const nodes = [];
  for (const root of [shell, ...removed]) root.traverse((o) => nodes.push([o, o.position.clone(), o.quaternion.clone(), o.scale.clone()]));
  const inside = (o) => { for (let q = o; q; q = q.parent) if (removed.includes(q)) return true; return false; };
  const forwarded = [];
  for (const [name, fn] of Object.entries(shell.userData.api || {})) {
    if (typeof fn !== 'function' || !name.startsWith('set')) continue;
    let moved = false;
    try {
      fn(0);
      const rest = nodes.map(([o]) => [o.position.clone(), o.quaternion.clone()]);
      fn(0.63);
      moved = nodes.some(([o], i) => inside(o) && (o.position.distanceToSquared(rest[i][0]) > 1e-10 || o.quaternion.angleTo(rest[i][1]) > 1e-6));
    } catch {
      moved = false;
    } finally {
      for (const [o, position, quaternion, scale] of nodes) { o.position.copy(position); o.quaternion.copy(quaternion); o.scale.copy(scale); }
    }
    if (!moved) continue;
    shell.userData.api[name] = (u) => to.share(u, `${shell.name}.${name}`);
    forwarded.push(name);
  }
  for (const piece of removed) {
    // Radians mean the same to another hinged leaf; anything else takes the share of the swing.
    const full = piece.userData.info?.maxAngle ?? PI / 2;
    const own = { ...to, turn: (rad) => (part?.frame === 'hinge' ? to.call('setOpen', rad) : to.share(rad / full, `${piece.name}.setDoorAngle`)) };
    for (const name of Object.keys(piece.userData.api || {})) piece.userData.api[name] = LEGACY[name] ? LEGACY[name](own) : () => missing(`${piece.name}.${name}`);
  }
  for (const [name, value] of Object.entries(shell.userData.anchors || {})) if (value?.isObject3D && inside(value)) shell.userData.anchors[name] = fitted;
  return forwarded;
}

/**
 * Builds a door or window to the size of a shell's declared opening and sets it in the wall.
 * `make` is a catalog factory such as `createDoor`; its options pass through. `swing: 'in'` opens
 * into the room, `'out'` away from it. Arched openings hand their head to the factory, which
 * shapes the leaf or fills the arch above it. Glazing or a gate the shell built there itself is
 * taken out first and listed in `info.fit.removed`; `keep: true` leaves it, for curtains and
 * shutters. Setters and named anchors of the shell that belonged to it pass to the fitted piece
 * and are listed in `info.fit.forwarded`; if that piece cannot move, they throw. Run it before
 * static batching.
 */
export function fitOpening(K, shell, openingId, make, { swing = 'in', keep = false, inset = 0, ...opts } = {}) {
  const list = openingsOf(shell);
  const op = list.find((o) => o.id === openingId) || list.find((o) => o.id.endsWith(`.${openingId}`));
  if (!op) throw new RangeError(`fitOpening: ${shell?.name || 'shell'} declares no opening "${openingId}" (it has ${list.map((o) => o.id).join(', ') || 'none'})`);
  if (swing !== 'in' && swing !== 'out') throw new RangeError(`fitOpening: swing must be 'in' or 'out' (got ${swing})`);
  const removed = keep ? [] : fillersOf(shell, op);
  const face = swing === 'in' ? 1 : -1;
  const fitted = make(K, shell, {
    ...opts, opening: { w: op.w, h: op.h, arch: op.arch, depth: op.depth, sill: op.sill },
    x: op.at[0] + op.normal[0] * inset, y: op.at[1], z: op.at[2] + op.normal[2] * inset, yaw: op.yaw + (face > 0 ? 0 : PI),
  });
  const forwarded = removed.length ? handOver(shell, removed, fitted) : [];
  for (const child of removed) shell.remove(child);
  // Shells tag a window hole as solid wall, so their audits would report any window in it. Doors
  // stay under the wall and room audits; for a window, `masonryOverlap` measures the fit itself.
  if (op.kind === 'window') {
    const nx = shell.userData.nx;
    for (const wall of nx.walls) if (wall.id === op.wallId) wall.ignore.push(fitted.name);
    for (const room of nx.enclosures || []) room.ignore.push(fitted.name);
  }
  expose(fitted, {}, {}, { fit: freeze({ opening: op.id, wall: op.wallId, depth: op.depth, swing, removed: removed.map((o) => o.name), forwarded }) });
  return fitted;
}

const _v = new T.Vector3();

/**
 * How far a fitted object reaches into the wall around its opening, in metres: the deepest vertex
 * that lies inside the wall's thickness but outside the hole, arch included. Zero is a clean fit.
 */
export function masonryOverlap(shell, fitted) {
  const op = openingsOf(shell).find((o) => o.id === fitted.userData.info?.fit?.opening);
  if (!op) throw new RangeError(`masonryOverlap: ${fitted.name} was not fitted into ${shell.name}`);
  shell.updateWorldMatrix(true, true);
  _inverse.copy(shell.matrixWorld).invert();
  let worst = 0;
  fitted.traverse((o) => {
    if (!o.isMesh) return;
    const pos = o.geometry.attributes.position;
    _local.multiplyMatrices(_inverse, o.matrixWorld);
    for (let i = 0; i < pos.count; i++) {
      _v.fromBufferAttribute(pos, i).applyMatrix4(_local);
      const [dx, dy, dz] = [_v.x - op.at[0], _v.y - op.at[1], _v.z - op.at[2]];
      if (Math.abs(dx * op.normal[0] + dz * op.normal[2]) > op.depth / 2 - 0.001) continue;
      const u = Math.abs(dx * op.normal[2] - dz * op.normal[0]);
      const spring = op.arch === 'square' ? op.h : op.h - op.w / 2;
      const out = dy > spring && op.arch !== 'square' ? Math.hypot(u, dy - spring) - op.w / 2 : Math.max(u - op.w / 2, dy - op.h, -dy);
      if (out > worst) worst = out;
    }
  });
  return worst;
}

// ── Audit ────────────────────────────────────────────────────────────────────

export const OPERATION_CODES = Object.freeze({
  side: 'HANDLE_WRONG_SIDE',
  hinge: 'HANDLE_NEAR_HINGE',
  threshold: 'LATCH_UNREACHABLE',
  setter: 'SETTER_DISAGREES',
  missing: 'NO_OPERATION',
});

const _o = new T.Vector3();
const _h = new T.Vector3();
const _p = new T.Vector3();
const _q = new T.Vector3();
const _hx = new T.Vector3();
const _hy = new T.Vector3();
const _hz = new T.Vector3();
const _n = new T.Vector3();

/**
 * Checks what the general anchor audit cannot know: that each handle faces the side it is said to
 * serve and stands proud of that face, that it sits on the free half of the leaf, that its
 * travel reaches the latch or switching point, and that the named setter moves the part the way
 * its hinge or slider frame describes. Every object is left in the pose it was found in.
 */
export function auditOperation(root) {
  const violations = [];
  let checked = 0;
  root.updateMatrixWorld(true);
  const targets = [];
  root.traverseVisible((o) => {
    const a = anchorsOf(o);
    if (operationOf(o)) targets.push(o);
    else if ((a?.hinge || a?.slider || a?.revolve) && ['door', 'window'].includes(o.userData.nx?.physics?.variant?.family) && o.userData.info?.variant) {
      violations.push({ code: OPERATION_CODES.missing, ids: [o.name], message: `${o.name} moves but says nothing about how` });
    }
  });
  for (const obj of targets) {
    const anchors = anchorsOf(obj);
    const api = obj.userData.api;
    const pose = [];
    const meshes = [];
    obj.traverse((o) => {
      if (o.userData.nxDynamic) pose.push([o, o.position.clone(), o.quaternion.clone(), o.scale.clone()]);
      if (o.isMesh && o.userData.nxNoBake && o.geometry?.attributes?.position) {
        const g = o.geometry;
        meshes.push([g, g.attributes.position.array.slice(), g.attributes.normal?.array.slice() || null, g.boundingBox ? g.boundingBox.clone() : null]);
      }
    });
    for (const part of operationOf(obj).parts) {
      checked++;
      const fail = (code, measured, required, message) => violations.push({ code, ids: [obj.name], part: part.id, measured, required, message: `${obj.name} ${part.id}: ${message}` });
      const put = (v) => { if (part.slot === null) api[part.set]?.(v); else api[part.set]?.(part.slot, v); };
      if (typeof api[part.set] !== 'function') { fail(OPERATION_CODES.setter, part.set, 'function', `names the setter ${part.set}, which does not exist`); continue; }
      const frame = part.frame === 'revolve' ? anchors.revolve : anchors[part.frame]?.[part.index];
      if (!frame) { fail(OPERATION_CODES.missing, null, part.frame, 'points at a frame that does not exist'); continue; }
      const grips = part.handles.map((h) => ({ note: h, frame: anchors.handle[h.index] }));
      if (part.frame === 'handle') {
        if (!(part.actuation > 0 && part.actuation <= part.travel)) fail(OPERATION_CODES.threshold, part.actuation, part.travel, 'switches outside its own travel');
        put(0);
        obj.updateMatrixWorld(true);
        const before = anchorPoint(frame, _p).clone();
        const facing = anchorAxis(frame, 'y', _hx).clone();
        put(part.travel);
        obj.updateMatrixWorld(true);
        if (anchorPoint(frame, _q).distanceTo(before) < part.travel * 0.2 && anchorAxis(frame, 'y', _n).distanceTo(facing) < 0.02) fail(OPERATION_CODES.setter, 0, part.travel, 'does not move when its setter is called');
        continue;
      }
      put(0);
      obj.updateMatrixWorld(true);
      if (part.frame === 'hinge') {
        anchorPoint(frame, _o);
        anchorAxis(frame, 'x', _hx);
        anchorAxis(frame, 'z', _hz);
        for (const { note, frame: hf } of grips) {
          anchorPoint(hf, _h).sub(_o);
          anchorAxis(hf, 'z', _n);
          const want = note.side === 'pull' ? 1 : -1;
          const turned = _n.dot(_hz) * want;
          const proud = _h.dot(_hz) * want;
          if (part.handing && (turned < 0.9 || proud < -0.1 || (want > 0 && proud < 0))) fail(OPERATION_CODES.side, Number(turned.toFixed(3)), 1, `its ${note.side} handle faces or stands on the other side of the leaf`);
          const out = _h.dot(_hx) / frame.width;
          if (out < 0.5) fail(OPERATION_CODES.hinge, Number(out.toFixed(3)), 0.5, 'a handle this near the hinge line cannot swing the leaf');
          if (part.latch && hf.motion === 'turn' && Math.max(Math.abs(hf.min ?? Infinity), Math.abs(hf.max ?? Infinity)) < part.latch.release) fail(OPERATION_CODES.threshold, hf.max, part.latch.release, 'its handle stops before the bolt is free');
        }
      }
      if (!grips.length || part.frame === 'revolve') continue;
      // Move the part and compare with the rotation or translation its frame promises.
      const q = Math.min(0.4, frame.max * 0.5);
      const hf = grips[0].frame;
      anchorPoint(hf, _p);
      const expected = _p.clone();
      const scale = _h.setFromMatrixColumn(obj.matrixWorld, 0).length();
      if (part.frame === 'hinge') expected.sub(_o).applyAxisAngle(anchorAxis(frame, 'y', _hy), -q).add(_o);
      else expected.addScaledVector(anchorAxis(frame, 'x', _hx), q * scale);
      put(q);
      obj.updateMatrixWorld(true);
      const off = anchorPoint(hf, _q).distanceTo(expected);
      if (off > 0.004 * scale) fail(OPERATION_CODES.setter, Number(off.toFixed(4)), 0.004, `${part.set} does not move it as its ${part.frame} frame says`);
    }
    for (const [o, position, quaternion, size] of pose) { o.position.copy(position); o.quaternion.copy(quaternion); o.scale.copy(size); }
    for (const [g, pos, nrm, box] of meshes) {
      g.attributes.position.array.set(pos);
      g.attributes.position.needsUpdate = true;
      if (nrm && g.attributes.normal) { g.attributes.normal.array.set(nrm); g.attributes.normal.needsUpdate = true; }
      if (box && g.boundingBox) g.boundingBox.copy(box); else g.boundingBox = box;
    }
    obj.updateMatrixWorld(true);
  }
  return { ok: violations.length === 0, violations, stats: { checked, objects: targets.length } };
}
