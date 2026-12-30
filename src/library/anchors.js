/**
 * NEngine Interaction Anchor Contract
 *
 * Declares where and how a character meets an object. A frame is plain data on
 * `object.userData.nx.anchors`: a parent `node` that carries any motion, an `origin` in that
 * node's metres, and right-handed unit axes `x`, `y`, `z`. No scene node is added, so digests,
 * batching and the named `userData.anchors` stay untouched. SI units and radians throughout.
 *
 * `grips`, `handle`, `hinge`, `slider` and `rest` are lists; every other frame is single.
 *
 * | Frame        | +X                        | +Y                             | +Z                                  |
 * |--------------|---------------------------|--------------------------------|-------------------------------------|
 * | `grips`      | completes the frame       | along the gripped section      | out of the object, toward the palm  |
 * | `handle`     | completes the frame       | from the pivot to the free end | operating axis, out toward the user |
 * | `hinge`      | hinge line to free edge   | along the hinge line           | side the free edge opens toward     |
 * | `slider`     | opening travel            | up                             | completes the frame                 |
 * | `revolve`    | completes the frame       | rotation axis, up              | entrance side                       |
 * | `seat`       | completes the frame       | seat normal, up                | where the sitter faces              |
 * | `rest`       | completes the frame       | out of the support surface     | toward the person using it          |
 * | `screen`     | image right               | image up                       | toward the viewer                   |
 * | `keyPlane`   | toward higher columns     | key normal, against the press  | toward the typist                   |
 * | `page`       | spine to right fore-edge  | page normal, up                | toward the reader (foot of page)    |
 * | `mouthpiece` | completes the frame       | up in use                      | draw axis, from object to mouth     |
 * | `ember`      | completes the frame       | up in use                      | out of the burning face             |
 * | `ash`        | completes the frame       | up in use                      | along the ash, away from the ember  |
 * | `suspension` | completes the frame       | pivot toward the support, up   | front of the object                 |
 * | `ferrule`    | completes the frame       | tip toward the handle          | front of the object                 |
 * | `vessel`     | completes the frame       | out of the mouth               | toward the drinking or pouring lip  |
 *
 * Origins: centre of the gripped section (`grips`), of the hand on a `handle`, whose pivot lies
 * `arm` back along -Y; the hinge line at the sill (`hinge`); the closed position (`slider`); the
 * axis at floor level (`revolve`); the seat surface under the sitter (`seat`); the middle of the
 * support (`rest`), of the lit area (`screen`), of the middle key row (`keyPlane`); the gutter at
 * the page surface (`page`); the lip contact (`mouthpiece`); the middle of the burning face
 * (`ember`); the root of the ash (`ash`); the pivot (`suspension`); the tip (`ferrule`); the
 * middle of the mouth (`vessel`). `hinge`, `slider` and `revolve` hang on the part that stays
 * still, every other frame on the part it moves with.
 *
 * Fields, in metres, kilograms and radians unless noted (`?` marks an optional one):
 *
 *   grips       radius, length, hands 1|2, role support|steady|operate, handPose; name?
 *   handle      kind, motion turn|pull|push|crank|fixed, arm (pivot to hand), min, max (`null` is
 *               unlimited), radius, length; returnTorque?, handPose?, name?
 *   hinge       min, max, width (hinge line to free edge), mass, inertia about the hinge line;
 *               closer { size 1-7, latchAngle }?, friction?, name?
 *   slider      min, max, mass; mu?, name?          revolve  wings, radius, inertia, maxSpeed
 *   seat        height above the floor, width, depth, sitters, legless, pitch, backPitch,
 *               backHeight|null, armHeight|null; sink?
 *   rest        kind forearm|elbow|hand|foot|back|head, width, depth; name?
 *   screen      width, height, curve flat|cylinder|sphere, sagitta, luminance (cd/m^2);
 *               cornerRadius?, whitePoint? [x, y], refreshHz?
 *   keyPlane    rowPitch, keyPitch, rows, columns, travel
 *   page        leafWidth, leafHeight, grammage (kg/m^2), stiffness (N m), openAngle
 *   mouthpiece  radius; bore?       ember  radius; burnable?, rate?       ash  maxLength; radius?
 *   suspension  length (pivot to centre of mass), rigid, zeta, maxAngle; equivalentLength?
 *   ferrule     radius, mu          vessel  radius (mouth), depth, capacity (m^3) or profile
 *
 * A vessel `profile` lists inner `[radius, y]` points from the floor (`y = -depth`) to the mouth
 * (`y = 0`); it supplies the capacity when none is given.
 *
 * Signs: a hinge at opening angle `q` has turned its panel by `-q` about +Y, which carries the
 * free edge toward +Z; a turned handle rotates by `+q` about its own +Z. Zero is the rest
 * position, so a handle that turns the other way has `min` below zero and `max` at zero.
 */

import * as T from '../core/three.js';
import { ANCHOR_KINDS, liquidPart } from './physical.js';
import { GRASP_TYPES } from '../characters/grasp_types.js';

const LISTS = Object.freeze(['grips', 'handle', 'hinge', 'slider', 'rest']);

const positive = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const atLeastZero = (v) => finite(v) && v >= 0;
const count = (v) => Number.isInteger(v) && v >= 1;
const flag = (v) => typeof v === 'boolean';
const text = (v) => typeof v === 'string' && v.length > 0;
const limit = (v) => v === null || finite(v);
const orNull = (test) => (v) => v === null || test(v);
const oneOf = (...names) => Object.assign((v) => names.includes(v), { names });
const pair = (v) => Array.isArray(v) && v.length === 2 && v.every(finite);
const profile = (v) => Array.isArray(v) && v.length >= 2 && v.every((p) => pair(p) && p[0] >= 0);
const closer = (v) => v !== null && typeof v === 'object' && Number.isInteger(v.size) && v.size >= 1 && v.size <= 7 && atLeastZero(v.latchAngle);

/** Required (`need`) and optional (`may`) fields of every frame. */
const gripOptions = Object.freeze({
  graspType: v => GRASP_TYPES.some(t => t.id === v || t.name === v),
  gripShape: oneOf('bar', 'cylinder', 'sphere', 'disk', 'disc', 'prism', 'slab', 'sheet', 'key', 'strap', 'pen', 'ring'),
  task: text, width: positive, thickness: positive,
});
const FIELDS = Object.freeze({
  grips: {
    need: { radius: positive, length: positive, hands: oneOf(1, 2), role: oneOf('support', 'steady', 'operate'), handPose: text },
    may: { name: text, ...gripOptions },
  },
  handle: {
    need: {
      kind: oneOf('lever', 'knob', 'ring', 'pull', 'bar', 'crank', 'chain', 'latch'),
      motion: oneOf('turn', 'pull', 'push', 'crank', 'fixed'), arm: atLeastZero, min: limit, max: limit, radius: positive, length: positive,
    },
    may: { name: text, returnTorque: orNull(atLeastZero), handPose: text, ...gripOptions },
  },
  hinge: {
    need: { min: finite, max: finite, width: positive, mass: positive, inertia: positive },
    may: { name: text, closer: orNull(closer), friction: atLeastZero },
  },
  slider: { need: { min: finite, max: finite, mass: positive }, may: { name: text, mu: atLeastZero } },
  revolve: { need: { wings: count, radius: positive, inertia: positive, maxSpeed: positive }, may: {} },
  seat: {
    need: {
      height: atLeastZero, width: positive, depth: positive, sitters: count, legless: flag,
      pitch: finite, backPitch: finite, backHeight: orNull(positive), armHeight: orNull(positive),
    },
    may: { sink: atLeastZero },
  },
  rest: { need: { kind: oneOf('forearm', 'elbow', 'hand', 'foot', 'back', 'head'), width: positive, depth: positive }, may: { name: text } },
  screen: {
    need: { width: positive, height: positive, curve: oneOf('flat', 'cylinder', 'sphere'), sagitta: atLeastZero, luminance: positive },
    may: { cornerRadius: atLeastZero, whitePoint: pair, refreshHz: positive },
  },
  keyPlane: { need: { rowPitch: positive, keyPitch: positive, rows: count, columns: count, travel: positive }, may: {} },
  page: { need: { leafWidth: positive, leafHeight: positive, grammage: positive, stiffness: positive, openAngle: finite }, may: {} },
  mouthpiece: { need: { radius: positive }, may: { bore: positive } },
  ember: { need: { radius: positive }, may: { burnable: positive, rate: atLeastZero } },
  ash: { need: { maxLength: positive }, may: { radius: positive } },
  suspension: { need: { length: positive, rigid: flag, zeta: atLeastZero, maxAngle: positive }, may: { equivalentLength: positive } },
  ferrule: { need: { radius: positive, mu: positive }, may: {} },
  vessel: { need: { radius: positive, depth: positive, capacity: positive }, may: { profile } },
});

const CORE_KEYS = new Set(['node', 'at', 'x', 'y', 'z', 'origin']);

/** Problems in one frame's own fields, without looking at the scene around it. */
export function frameErrors(kind, frame) {
  const errors = [];
  const spec = FIELDS[kind];
  if (!spec) return [`unknown frame "${kind}"`];
  for (const axis of ['x', 'y', 'z']) {
    const a = frame[axis];
    if (!Array.isArray(a) || a.length !== 3 || !a.every(finite) || Math.abs(Math.hypot(...a) - 1) > 1e-6) errors.push(`${axis} must be a unit axis`);
  }
  if (!Array.isArray(frame.origin) || frame.origin.length !== 3 || !frame.origin.every(finite)) errors.push('origin must be three finite metres');
  if (!errors.length) {
    const { x, y, z } = frame;
    const cross = [y[1] * z[2] - y[2] * z[1], y[2] * z[0] - y[0] * z[2], y[0] * z[1] - y[1] * z[0]];
    if (Math.hypot(cross[0] - x[0], cross[1] - x[1], cross[2] - x[2]) > 1e-6) errors.push('axes must be orthogonal and right-handed');
  }
  for (const [name, test] of Object.entries(spec.need)) {
    if (frame[name] === undefined) errors.push(`${name} is required`);
    else if (!test(frame[name])) errors.push(`${name} has invalid value ${JSON.stringify(frame[name])}${test.names ? ` (expected ${test.names.join(', ')})` : ''}`);
  }
  for (const [name, test] of Object.entries(spec.may)) {
    if (frame[name] !== undefined && !test(frame[name])) errors.push(`${name} has invalid value ${JSON.stringify(frame[name])}`);
  }
  for (const name of Object.keys(frame)) {
    if (!CORE_KEYS.has(name) && !spec.need[name] && !spec.may[name]) errors.push(`${name} is not a field of ${kind}`);
  }
  if (finite(frame.min) && finite(frame.max) && !(frame.min < frame.max)) errors.push('min must be below max');
  if (kind === 'vessel' && frame.profile && profile(frame.profile)) {
    const [floor, lip] = [frame.profile[0], frame.profile[frame.profile.length - 1]];
    if (Math.abs(lip[1]) > 1e-3 || Math.abs(floor[1] + frame.depth) > 1e-3) errors.push('profile must run from -depth at the floor to 0 at the mouth');
  }
  if (kind === 'handle' && (frame.motion === 'turn' || frame.motion === 'crank') && frame.arm === 0 && frame.kind !== 'knob') errors.push('a turning handle needs a positive arm');
  return errors;
}

const unit = (v) => {
  const n = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / n, v[1] / n, v[2] / n];
};
const crossOf = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

function buildFrame(owner, kind, input) {
  const label = `tagAnchors ${owner.name || 'object'}.${kind}`;
  const { node = owner, at = [0, 0, 0], x, y, z, ...fields } = input;
  if (!node?.isObject3D) throw new RangeError(`${label}: node must be a scene object`);
  // Batching swaps meshes for merged buffers, so a frame has to hang on a group or anchor.
  if (node.isMesh) throw new RangeError(`${label}: node must be a group or anchor, not a mesh`);
  let up = node;
  while (up && up !== owner) up = up.parent;
  if (!up) throw new RangeError(`${label}: node lies outside the object`);
  const given = [x, y, z].filter(Boolean).length;
  if (given < 2) throw new RangeError(`${label}: give at least two of the axes x, y and z`);
  const ay = y ? unit(y) : null;
  const az = z ? unit(z) : null;
  const ax = x ? unit(x) : unit(crossOf(ay, az));
  const frame = { node, origin: at.slice(), x: ax, y: ay || unit(crossOf(az, ax)), z: az || unit(crossOf(ax, ay)), ...fields };
  if (kind === 'vessel' && frame.capacity === undefined && frame.profile) frame.capacity = liquidPart(frame.profile, 0).capacity;
  const errors = frameErrors(kind, frame);
  if (errors.length) throw new RangeError(`${label}: ${errors.join('; ')}`);
  return Object.freeze(frame);
}

/**
 * Attaches interaction frames to `obj`. Each frame takes `node` (default `obj`), `at`, two or
 * three of the axes `x`, `y`, `z` in node space, and its own fields. List frames accept one
 * frame or an array and append to earlier ones; single frames replace. Throws on a bad frame.
 */
export function tagAnchors(obj, spec) {
  const nx = obj.userData.nx || (obj.userData.nx = {});
  const next = { ...(nx.anchors || {}) };
  for (const [kind, value] of Object.entries(spec)) {
    if (!ANCHOR_KINDS.includes(kind)) throw new RangeError(`tagAnchors ${obj.name || 'object'}: unknown frame "${kind}"`);
    if (LISTS.includes(kind)) {
      const added = (Array.isArray(value) ? value : [value]).map((f) => buildFrame(obj, kind, f));
      next[kind] = Object.freeze([...(next[kind] || []), ...added]);
    } else {
      next[kind] = buildFrame(obj, kind, value);
    }
  }
  nx.anchors = Object.freeze(next);
  return nx.anchors;
}

/** Contract frames of an object, or `null` when it declares none. */
export const anchorsOf = (obj) => obj?.userData?.nx?.anchors ?? null;

/** Visits every frame as `(kind, frame, index)`; single frames have index 0. */
export function eachAnchor(obj, visit) {
  const anchors = anchorsOf(obj);
  if (!anchors) return;
  for (const kind of ANCHOR_KINDS) {
    const value = anchors[kind];
    if (!value) continue;
    if (LISTS.includes(kind)) for (let i = 0; i < value.length; i++) visit(kind, value[i], i);
    else visit(kind, value, 0);
  }
}

const _basis = new T.Matrix4();
const _x = new T.Vector3();
const _y = new T.Vector3();
const _z = new T.Vector3();
const _scale = new T.Vector3();

/** World point of a frame's origin. Uses the node's current `matrixWorld`; allocates nothing. */
export function anchorPoint(frame, out) {
  return out.fromArray(frame.origin).applyMatrix4(frame.node.matrixWorld);
}

/** World direction of a frame axis (`'x'`, `'y'` or `'z'`), normalised. Allocates nothing. */
export function anchorAxis(frame, axis, out) {
  return out.fromArray(frame[axis]).transformDirection(frame.node.matrixWorld);
}

/** World position and orientation of a frame, free of scale. Allocates nothing. */
export function anchorPose(frame, outPosition, outQuaternion) {
  _basis.makeBasis(_x.fromArray(frame.x), _y.fromArray(frame.y), _z.fromArray(frame.z));
  _basis.setPosition(frame.origin[0], frame.origin[1], frame.origin[2]);
  _basis.premultiply(frame.node.matrixWorld);
  _basis.decompose(outPosition, outQuaternion, _scale);
  return outPosition;
}
