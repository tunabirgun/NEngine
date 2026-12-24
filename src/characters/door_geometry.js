/**
 * NEngine Door Geometry (internal) — a hinged part seen from its hinge line
 *
 * Every hinged leaf is worked in one plan: `a` metres from the hinge line toward the free edge
 * and `n` metres out on the side it opens to. Left and right hung doors, and doors that open the
 * other way, then differ only in this frame, so a choreography is written once. Read from
 * `userData.info.operation` and the anchor contract alone.
 */

import * as T from '../core/three.js';
import { evalLeaf, leafState, timeAtPosition } from '../kinematics/leaf_dynamics.js';
import { anchorsOf } from '../library/anchors.js';
import { operationOf, planOperation } from '../library/openings.js';
import { guideOperation } from '../library/operation_guide.js';
import { FIG_CAP_COUNT, FIG_CAP_NAMES, FIG_CAP_STRIDE, snapshotCollisionState } from '../validation/collision_gates.js';
import { OBB_STRIDE, distSegmentOBBSq, packOBB } from '../validation/geometry.js';
import { auditInteraction, frameBoxes, leafBoxes } from '../validation/interaction_audit.js';
import { armAngles } from './prop_choreography.js';
import { auditMotionEnvelope } from '../validation/motion_envelope.js';
import { applyInteraction, handlePlace, headingOf, stageFrameOf, stance } from './interaction.js';

const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
export const sideOf = (name) => (name === 'left' ? 1 : 0);

export function hingedPart(figure, object, part = 0) {
  const op = operationOf(object);
  const item = op?.parts[part];
  if (!item || item.frame !== 'hinge') throw new RangeError(`${object?.name || 'object'} has no hinged part ${part}`);
  const hinge = anchorsOf(object).hinge[item.index];
  const f = stageFrameOf(figure, object);
  const H = f.point(hinge.origin);
  const A = f.direction(hinge.x);
  const N = f.direction(hinge.z);
  const at = (a, n, y = 0) => V(H.x + A.x * a + N.x * n, y, H.z + A.z * a + N.z * n);
  const heading = (a, n) => headingOf(A.x * a + N.x * n, A.z * a + N.z * n);
  const local = (p) => { const dx = p.x - H.x; const dz = p.z - H.z; return [dx * A.x + dz * A.z, dx * N.x + dz * N.z]; };
  const t = (object.userData.info.thickness ?? 0.04) * f.scale;
  const handle = (side) => {
    const note = item.handles.find((h) => h.side === side);
    if (!note) return null;
    const place = handlePlace(figure, object, note.index);
    const [a, n] = local(place.point);
    return { ...note, lead: sideOf(note.lead), trail: sideOf(note.trail), a, n, y: place.point.y, place };
  };
  return {
    /** Stage direction of `a` along the closed leaf and `n` out of it, as an array. */
    direction: (a, n) => V(A.x * a + N.x * n, 0, A.z * a + N.z * n).normalize().toArray(),
    object, item, hinge, part, w: hinge.width * f.scale, thickness: t, scale: f.scale, at, heading, local,
    way: (a, n) => { const p = at(a, n); return [p.x, p.z]; },
    stance: (a, n, da, dn) => { const p = at(a, n); return stance(p.x, p.z, heading(da, dn)); },
    pull: handle('pull'), push: handle('push'),
    /** Place of a point of the leaf, `u` out and `off` from its pull face, at an opening angle. */
    leafPoint: (u, off, q) => at(u * Math.cos(q) - off * Math.sin(q), u * Math.sin(q) + off * Math.cos(q)),
  };
}

const _s = leafState();
/** Seconds after the start of an operation at which its part passes `position`. */
export const momentOf = (op, position) => (op.plan.start ?? 0) + (timeAtPosition(op.plan.swing || op.plan, position) ?? (op.plan.swing || op.plan).duration);
/** Position of the part `t` seconds into an operation. */
export const positionAt = (op, t) => evalLeaf(t - (op.plan.start ?? 0), op.plan.swing || op.plan, _s).position;

/**
 * Re-plans an opening operation so its swing or slide phase lasts at least `targetSwing` seconds
 * without altering the latch/handle turn (`op.plan.start`).
 */
export function fitOperation(object, spec, op, targetSwing) {
  const start = op.plan.start ?? 0;
  let cur = op;
  for (let i = 0; i < 3; i++) {
    const swing = cur.plan.duration - start;
    if (swing >= targetSwing - 0.08) return cur;
    const leaf = cur.plan.swing || cur.plan;
    const speed = leaf.peakSpeed * Math.max(0.18, swing / targetSwing);
    cur = planOperation(object, { ...spec, peakSpeed: speed });
  }
  return cur;
}

/**
 * Calls `guideOperation` in object metres and projects its stand position, pass-through waypoints,
 * reachability verdict (`reach.ok`), hand selection and `keepOut` query into stage space.
 */
export function objectGuide(figure, object, opts = {}) {
  const f = stageFrameOf(figure, object);
  const floorObj = f.matrix.elements[13] ? -f.matrix.elements[13] / f.scale : null;
  const g = guideOperation(object, {
    height: figure.dims.height / f.scale,
    ...(floorObj !== null && opts.floor === undefined ? { floor: floorObj } : {}),
    ...opts,
  });
  const toStageXZ = (xz) => {
    const p = f.point([xz[0], 0, xz[1]]);
    return [p.x, p.z];
  };
  const standP = f.point([g.stand.at[0], 0, g.stand.at[1]]);
  const standDir = f.direction([Math.sin(g.stand.yaw), 0, Math.cos(g.stand.yaw)]);
  const stand = stance(standP.x, standP.z, headingOf(standDir.x, standDir.z));
  const path = g.path ? { ...g.path, waypoints: g.path.points.map(toStageXZ) } : null;
  return {
    guide: g,
    frame: f,
    stand,
    path,
    reach: g.reach,
    hands: { lead: sideOf(g.hands.lead), trail: g.hands.trail ? sideOf(g.hands.trail) : null, both: g.hands.both },
    timeline: g.timeline,
    values: g.values,
    at: (t, out) => g.at(t, out),
    keepOut: (t, horizon, out) => g.keepOut(t, horizon, out),
    point: (p) => f.point(p),
    direction: (d) => f.direction(d),
    way: toStageXZ,
    stanceOf: (xz, yaw) => {
      const p = f.point([xz[0], 0, xz[1]]);
      const dir = f.direction([Math.sin(yaw), 0, Math.cos(yaw)]);
      return stance(p.x, p.z, headingOf(dir.x, dir.z));
    },
  };
}

const _snap = { props: new Map(), figures: new Map(), _propPool: [], _figPool: [] };
const _box = new Float64Array(OBB_STRIDE);
const ROOM = 0.014; // m the body keeps from every leaf
const WRIST = 1.2; // rad between hand and forearm past which a hand would rather let go
const _angles = { flex: 0, dev: 0, twist: 0, elbow: 0 };
const SLEEVE = 0.022; // m the capsule of a working arm may overlap, and a little to spare

function rememberObject(object) {
  const kept = [];
  object.traverse((o) => { if (o.userData.nxDynamic) kept.push([o, o.position.clone(), o.quaternion.clone(), o.scale.clone()]); });
  return () => {
    for (const [o, p, q, s] of kept) { o.position.copy(p); o.quaternion.copy(q); o.scale.copy(s); }
    object.updateMatrixWorld(true);
  };
}

/**
 * Least clearance in metres of the figure's 15 capsules from the hinged leaves of the object, from
 * where those leaves will be `lookAhead` seconds later, and from the jambs beside them, over
 * `[from, to]`. `bent` holds the first moment at which each wrist is bent past comfort in a contact.
 * Leaves object and figure as it found them.
 */
export function bodyRoom(plan, { from = 0, to = plan.seconds, fps = 30, lookAhead = 0.12 } = {}) {
  const { figure, object } = plan;
  const leaves = leafBoxes(object);
  const fixed = frameBoxes(object).filter((b) => !b.part);
  const slabs = frameBoxes(object).filter((b) => b.part).map((b) => ({ ...b, channel: plan.channels.findIndex((c) => c.part === b.part.id) }));
  const restoreObj = rememberObject(object);
  const savedPose = figure.pose;
  const scene = figure.root.parent || figure.root;
  const caps = new Float64Array(FIG_CAP_COUNT * FIG_CAP_STRIDE);
  const res = { least: Infinity, when: 0, what: '', bent: [Infinity, Infinity] };
  const keep = (room, t, what) => { if (room < res.least) { res.least = room; res.when = t; res.what = what; } };
  const core = (c) => { const o = c * FIG_CAP_STRIDE; return Math.sqrt(Math.max(0, distSegmentOBBSq(caps[o], caps[o + 1], caps[o + 2], caps[o + 3], caps[o + 4], caps[o + 5], _box, 0))); };
  const radius = (c) => caps[c * FIG_CAP_STRIDE + 6];
  try {
    for (let f = Math.floor(from * fps); f <= Math.ceil(to * fps); f++) {
      const t = Math.min(plan.seconds, f / fps);
      applyInteraction(figure, plan, t * 60, 60);
      scene.updateMatrixWorld(true);
      snapshotCollisionState(figure.root, [figure], _snap);
      caps.set(_snap.figures.values().next().value.caps);
      for (const side of [0, 1]) {
        const q = plan.contacts[plan.state.touch[side]];
        if (!q || t < q.from + 0.05 || res.bent[side] < q.to) continue;
        const { flex, dev } = armAngles(figure, side, _angles);
        if (Math.hypot(flex, dev) > WRIST) res.bent[side] = t;
      }
      for (const b of fixed) {
        packOBB(...b.lo, ...b.hi, b.node.matrixWorld.elements, _box, 0);
        // What stands still needs no margin: clear of it is clear.
        for (let c = 0; c < FIG_CAP_COUNT; c++) if (radius(c) > 0 && (b.limbs || c < 3 || c > 8)) {
          const side = c >= 5 && c <= 8 ? (c - 3) % 2 : -1;
          const works = side >= 0 && plan.contacts.some((q) => q.side === side && t > q.from - 0.3 && t < q.to + 0.3);
          const gap = core(c) - radius(c) + (works ? 0.01 : 0);
          keep(gap > 0 ? gap + ROOM : gap + 0.002, t, `${FIG_CAP_NAMES[c]} ${b.name}`);
        }
      }
      for (const b of slabs) {
        // Slabs that slide, with the hands and forearms that work them left out.
        const v = b.channel >= 0 ? plan.state.values[b.channel].value : 0;
        packOBB(...b.lo.map((q, i) => q + b.along[i] * v), ...b.hi.map((q, i) => q + b.along[i] * v), b.node.matrixWorld.elements, _box, 0);
        for (let c = 0; c < FIG_CAP_COUNT; c++) if (radius(c) > 0 && (c < 3 || c > 8)) {
          const gap = core(c) - radius(c);
          keep(gap > 0 ? gap + ROOM : gap + 0.002, t, `${FIG_CAP_NAMES[c]} ${b.name}`);
        }
      }
      for (const phase of [0, 1]) {
        if (phase) { plan.drive(Math.min(plan.seconds, t + lookAhead)); scene.updateMatrixWorld(true); }
        for (const leaf of leaves) {
          packOBB(...leaf.lo, ...leaf.hi, leaf.node.matrixWorld.elements, _box, 0);
          for (let c = 0; c < FIG_CAP_COUNT; c++) {
            const r = radius(c);
            if (r <= 0) continue;
            const side = c >= 3 && c <= 8 ? (c - 3) % 2 : -1;
            if (side >= 0 && plan.contacts.some((q) => q.side === side && t > q.from - 0.3 && t < q.to + 0.3)) {
              // An arm at work touches the leaf with its hand; the sleeve behind it keeps off.
              if (!phase && c < 7) keep(core(c) - r + SLEEVE, t, `${FIG_CAP_NAMES[c]} ${leaf.part.id}`);
            } else keep(core(c) - r, t, `${FIG_CAP_NAMES[c]} ${leaf.part.id}${phase ? ' ahead' : ''}`);
          }
        }
      }
      plan.drive(t);
    }
  } finally {
    restoreObj();
    if (savedPose) figure.applyPose(savedPose);
  }
  return res;
}

// Speed limits of everyday movement that a plan breaks.
function hurried(plan) {
  const { figure } = plan;
  const before = figure.pose;
  const restore = rememberObject(plan.object);
  try {
    return auditMotionEnvelope(figure, (f) => applyInteraction(figure, plan, f), 0, plan.frames(), { fps: 60, tier: 'everyday' }).violations.length;
  } finally {
    restore();
    if (before) figure.applyPose(before);
  }
}

/** True when `plan` has none of the requested 60 fps `auditInteraction` violations, leaving figure and object untouched. */
export function planPasses(plan, codes) {
  const { figure, object } = plan;
  const before = figure.pose;
  const restore = rememberObject(object);
  try {
    const rep = auditInteraction(figure, object, plan, {
      apply: (f) => { plan.drive(f / 60); applyInteraction(figure, plan, f, 60); },
      fps: 60,
      swept: codes.includes('BODY_IN_SWEEP'),
      codes,
    });
    return !rep.violations.some((v) => codes.includes(v.code));
  } finally {
    restore();
    if (before) figure.applyPose(before);
  }
}

/**
 * Repeats a build with small adjustments until the whole figure keeps clear of leaves and jambs. Each
 * try is told how the one before it went. `build(i, last)` returns `{ plan, room, bent, why }`.
 */
export function untilClear(build, tries = 9) {
  let best = null;
  let lastErr = null;
  let last = null;
  for (let i = 0; i < tries; i++) {
    try {
      const made = last = build(i, last);
      // A bent wrist is mended by letting go sooner next time; it counts, but less than a collision.
      const strained = made.bent?.some(Number.isFinite) ? 0.01 : made.room >= ROOM ? 0.002 * Math.min(4, hurried(made.plan)) : 0;
      made.score = Math.min(made.room, ROOM) - strained;
      if (!best || made.score > best.score) best = made;
      if (made.score >= ROOM) return made.plan;
    } catch (err) {
      lastErr = err;
    }
  }
  if (!best) throw lastErr;
  if (!(best.room > -0.004)) throw new RangeError(`${best.plan.name}: no room for the body beside the leaf (${(best.room * 1000).toFixed(0)} mm${best.why ? `, ${best.why}` : ''})`);
  return best.plan;
}
