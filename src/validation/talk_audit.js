/**
 * NEngine Talk Audit (Pure CPU)
 *
 * Measures what a posed figure does while it talks, listens or works, from the solved rig rather than from
 * the plan, and checks it against `TALK_LIMITS`. Speeds and accelerations are left to `auditMotionEnvelope()`,
 * cloth and furniture to the overlap audits. There is no limit on the length of a rest.
 *
 * The audit cannot tell whether a gesture suits its words, the person and the place. Watch the clip at normal
 * speed and size: a pass here is not a pass of the scene.
 *
 * Positions are metres of a 1.768 m figure on the axes of its own root, so a walk is not counted as a gesture.
 */

import * as T from '../core/three.js';
import { DEG, clamp } from '../core/math.js';
import { MOTION_LIMITS } from '../kinematics/biomech.js';
import { ARM_POSTURE_LIMITS, elbowLine } from '../characters/arm_posture.js';
import { restClothes } from '../characters/clothing.js';

/**
 * Limits and where they come from. V: seen or measured in films of unposed talk. M: pooled motion capture.
 * A: published value. E: own estimate, checked against what viewers of finished films reported.
 */
export const TALK_LIMITS = Object.freeze({
  swingRuns: { value: [[5, 0.15], [8, 0.25]], from: 'V: pauses between hand movements differed by 27 to 87 percent of their mean. Five turns in a row may fall evenly by chance, so they need 15 percent, eight need 25 (E)' },
  swingRunsBody: { value: [[7, 0.15], [10, 0.22]], from: 'E: head and trunk go with the voice, which has a rhythm of its own, so they need more turns' },
  swingHand: { value: 0.008, from: 'E: m, smallest turn counted' },
  swingAngle: { value: 1.0, from: 'E: deg, smallest turn counted' },
  toneCycles: { value: 3.8, from: 'E: a shorter stretch with three nods in it always looks like a beat; of 75 planned lines 24 were flagged at 2.5' },
  toneShare: { value: 0.70, from: 'E: share of a movement that one frequency between 0.4 and 2.5 Hz may explain' },
  stillSeconds: { value: 0.6, from: 'V: head, trunk and raised hands of a speaker are never quite still' },
  stillHand: { value: 0.004, from: 'E: m' },
  stillHead: { value: 0.6, from: 'E: deg' },
  stillTrunk: { value: 0.2, from: 'E: deg' },
  strokeOff: { value: 0.16, from: 'A: gestures arrive 3 ms before the vowel, SD 79 ms (Franich and Keupdjio 2022, Speech Prosody); two SD' },
  kink: { value: 15, from: 'E: change of acceleration from one frame to the next, m/s2; a 0.5 m stroke in 0.45 s needs 5.5' },
  mirror: { value: 0.94, from: 'E: likeness of both hand velocities; in the films one hand leads even when both open' },
  repeatPath: { value: 0.012, from: 'E: m, mean distance of two strokes of one person' },
  repeatTime: { value: 0.06, from: 'E: s, difference of their lengths' },
  alikePeak: { value: 0.07, from: 'E: spread of the moment of highest speed as a share of the move' },
  alikeTake: { value: 0.12, from: 'E: spread of the lengths of the moves' },
  spread: { value: 3, from: 'V: head and trunk start before the hand and fingers open last; the least spread of 3 frames is E' },
  wristBack: { value: 60, from: 'A: largest bends in 24 daily tasks, deg (Ryu et al. 1991, doi 10.1016/0363-5023(91)90006-w)' },
  wristIn: { value: 54, from: 'A: the same' },
  wristSide: { value: 40, from: 'A: the same' },
  elbowOut: { value: 62, from: 'E: deg, upper arm out of the vertical plane of the body' },
  elbowUnder: { value: 0.12, from: 'V: the elbow of an ordinary gesture stays below the breast line; m under the shoulder along the trunk' },
  elbowBehind: { value: 0.24, from: 'V: no elbow stood behind the plane of the back; m behind the shoulder, with room for a hand on the hip (E)' },
  bendTurn: { value: 75, from: 'E: deg the bend of an arm may turn about the line from shoulder to wrist in 0.25 s' },
  elbowSpeed: { value: 2.6, from: 'E: m/s against the shoulder' },
  parkedSeconds: { value: 0.75, from: 'V: moves were followed by a rest at home or another move after 0.1 to 0.75 s' },
  parkedWithin: { value: 0.035, from: 'E: m' },
  toSelf: { value: 0.82, from: 'E: cosine between the palm and the way to the own face' },
  sinks: { value: 0.010, from: 'E: m a hand may go below the table, sill or knee it rests on' },
  inBody: { value: 0.004, from: 'E: m of a hand inside trunk or head of anybody' },
  faceShare: { value: 0.0021, from: 'V: the face goes 4 to 8 cm with a phrase; viewers called less than 0.0017 of the picture height frozen' },
  handShare: { value: 0.0083, from: 'E: way of the hand in a main stroke as a share of the picture height; smaller strokes were not noticed' },
  headRate: { value: MOTION_LIMITS.headRate.calm, from: 'M: deg/s against the chest' },
  dartSeconds: { value: 0.40, from: 'E: a limb that goes out and back in this time looks like a twitch' },
  dartWay: { value: 0.04, from: 'E: m a hand or foot goes out' },
  dartKnee: { value: 0.1, from: 'E: m a knee goes out; a straight knee comes 5 cm forward when its foot rises by 1 cm' },
  dartBack: { value: 0.25, from: 'E: share of the way out that may be missing on return' },
  dartLegRest: { value: 0.034, from: 'V: s a leg lies still before and after; a foot that has only just been put down already looks wrong when it darts' },
  dartArmRest: { value: 0.15, from: 'E: s a hand lies still before and after; quick strokes are common in talk and work' },
  dartDrift: { value: 0.04, from: 'E: share of the way out, at least 6 mm, that a limb may drift while it lies still' },
  dartTrunk: { value: 4, from: 'V: deg the chest may turn; with a trunk that moves as well it is a step or a shrug, not a twitch' },
  dartHips: { value: 0.12, from: 'V: share of the way out, at least 8 mm, that the hips may move' },
  dartSeries: { value: 3, from: 'E: so many strokes in a row, at most 0.25 s apart, are work such as knocking' },
  turnsAfter: { value: 1.2, from: 'V: s from the end of the first word until a listener faces the speaker' },
  facing: { value: 45, from: 'E: deg between the face and the way to the other head' },
  staysTurned: { value: 0.85, from: 'E: share of the rest of the line' },
  asideSeen: { value: 95, from: 'E: deg from the pelvis and chest; a speaker further round who is not looked at is heard from the side' },
  reactsChest: { value: 2.2, from: 'E: deg parent-relative pitch or roll span of a listener after a 0.1 s running median; calibrated on 134 healthy listeners (calm leans from 2.31 deg, 14 demo listeners 6.2 to 12.7 deg) vs 144 mere non-nodding idles (median 0.8 to 1.1 deg, 0 healthy false alarms)' },
  reactsHead: { value: 3.0, from: 'E: deg parent-relative pitch or roll span of a listener after a 0.1 s running median; calibrated on 134 healthy listeners (calm nods, tilts and conversation_listener; 14 demo listeners 11.3 to 31.7 deg) vs 144 mere non-nodding idles (median 1.0 to 1.2 deg, 0 healthy false alarms)' },
  deadSeconds: { value: 1.5, from: 'E: s a listener may stand completely still during a line before being reported as LISTENER_STILL' },
  deadChest: { value: 0.08, from: 'E: deg parent-relative chest pitch or roll span below breathing over deadSeconds (healthy and breathing listeners reach at least 0.10 deg)' },
  deadHead: { value: 0.2, from: 'E: deg parent-relative head pitch or roll span below breathing over deadSeconds (healthy listeners reach at least 0.37 deg)' },
});
const limit = (name) => TALK_LIMITS[name].value;

// ── Recording ────────────────────────────────────────────────────────────────

const _a = new T.Vector3();
const _b = new T.Vector3();
const _c = new T.Vector3();
const _q = new T.Quaternion();
const _q2 = new T.Quaternion();
const _turn = new T.Quaternion();
const _up = new T.Vector3(0, 1, 0);

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const size = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => {
  const l = size(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const arc = (x) => Math.acos(clamp(x, -1, 1)) / DEG;

/** Trunk and head of the rig as capsules and an ellipsoid, in metres of a 1.768 m figure. */
const TRUNK = [['lumbar', -0.01, 0.18, 0.106], ['thoracic', 0.04, 0.24, 0.122]];
const SKULL = [0.10, 0.136, 0.11];

/** Depth of a stage point in trunk or head of a figure in metres, negative outside. */
function depthIn(figure, p) {
  const s = figure.dims.scale;
  let deep = -Infinity;
  for (const [bone, y0, y1, r] of TRUNK) {
    figure[bone].localToWorld(_a.set(0, y0, 0));
    figure[bone].localToWorld(_b.set(0, y1, 0)).sub(_a);
    const u = clamp(_c.copy(p).sub(_a).dot(_b) / _b.lengthSq(), 0, 1);
    deep = Math.max(deep, r * s - _c.addScaledVector(_b, -u).length());
  }
  figure.head.worldToLocal(_c.copy(p));
  const q = Math.hypot(_c.x / SKULL[0], _c.y / SKULL[1], _c.z / SKULL[2]);
  return Math.max(deep, (1 - q) * SKULL[0] * s);
}

const inView = (figure) => { for (let o = figure.root; o; o = o.parent) if (!o.visible) return false; return true; };
const inWorld = (figure) => {
  let world = null;
  for (let o = figure.root.parent; o; o = o.parent) if (o.parent?.isScene) { world = o; break; }
  for (let o = figure.root; o && o !== world; o = o.parent) if (!o.visible) return false;
  return true;
};

function readFigure(figure) {
  figure.root.updateWorldMatrix(true, true);
  const s = figure.dims.scale;
  const r = figure.pose.root;
  const c = Math.cos(r.yaw || 0);
  const n = Math.sin(r.yaw || 0);
  const own = (v) => {
    const x = v.x - r.x;
    const z = v.z - r.z;
    return [(x * c - z * n) / s, (v.y - (r.y || 0)) / s, (x * n + z * c) / s];
  };
  _turn.setFromAxisAngle(_up, -(r.yaw || 0));
  const axes = (o) => {
    o.getWorldQuaternion(_q).premultiply(_turn);
    return { x: _a.set(1, 0, 0).applyQuaternion(_q).toArray(), y: _a.set(0, 1, 0).applyQuaternion(_q).toArray(), z: _a.set(0, 0, 1).applyQuaternion(_q).toArray() };
  };
  const angles = ({ y, z }) => {
    const yaw = Math.atan2(z[0], z[2]);
    return [-Math.asin(clamp(z[1], -1, 1)) / DEG, yaw / DEG, -Math.asin(clamp(y[0] * Math.cos(yaw) - y[2] * Math.sin(yaw), -1, 1)) / DEG];
  };
  const rel = (parent, child) => {
    parent.getWorldQuaternion(_q2).invert().multiply(child.getWorldQuaternion(_q));
    return angles({
      y: _a.set(0, 1, 0).applyQuaternion(_q2).toArray(),
      z: _b.set(0, 0, 1).applyQuaternion(_q2).toArray(),
    });
  };
  const lumRel = rel(figure.hips, figure.lumbar);
  const thoRel = rel(figure.lumbar, figure.thoracic);
  const cerRel = rel(figure.thoracic, figure.cervical);
  const hdRel = rel(figure.cervical, figure.head);
  const chestRel = [lumRel[0] + thoRel[0], lumRel[1] + thoRel[1], lumRel[2] + thoRel[2]];
  const headRel = [cerRel[0] + hdRel[0], cerRel[1] + hdRel[1], cerRel[2] + hdRel[2]];
  const hipsDir = figure.hips.getWorldDirection(_a);
  const heading = Math.hypot(hipsDir.x, hipsDir.z) > 1e-4 ? Math.atan2(hipsDir.x, hipsDir.z) : (r.yaw || 0);
  const chestDir = figure.thoracic.getWorldDirection(_b);
  const chestHeading = Math.hypot(chestDir.x, chestDir.z) > 1e-4 ? Math.atan2(chestDir.x, chestDir.z) : heading;
  const chest = axes(figure.thoracic);
  const head = axes(figure.head);
  const hands = figure.arms.map((arm, i) => {
    const st = figure.state.hands[i];
    const [palm, wrist, elbow, shoulder] = [own(st.grasp), own(st.wrist), own(st.elbow), own(st.shoulder)];
    const hand = axes(arm.rig.root);
    const upper = unit(sub(elbow, shoulder));
    const fore = unit(sub(wrist, elbow));
    const side = i ? 1 : -1;
    const local = [dot(fore, hand.x), dot(fore, hand.y), dot(fore, hand.z)];
    const joints = arm.rig.shape?.joints;
    let curl = (arm.rig.shape?.curl ?? 0) / DEG;
    if (joints) {
      curl = 0;
      for (let d = 1; d < 5; d++) curl += (joints[4 * d] + joints[4 * d + 1] + joints[4 * d + 2]) / DEG / 4;
    }
    const rel = sub(elbow, shoulder);
    return {
      palm, wrist, elbow, shoulder, upper, palmward: hand.y.map((x) => -x),
      drop: dot(rel, chest.y), back: -dot(rel, chest.z), bend: Math.atan2(local[1], local[2]) / DEG, side: (side * Math.atan2(local[0], local[2])) / DEG, curl, deep: -Infinity, inside: null,
    };
  });
  return {
    root: [r.x, r.z], heading, chestHeading, hips: own(figure.hips.getWorldPosition(_b)), shown: inView(figure), inWorld: inWorld(figure), chest: angles(chest), head: angles(head), chestRel, headRel, eyes: own(figure.head.getWorldPosition(_b)), hands,
    neck: [dot(head.z, chest.x), dot(head.z, chest.y), dot(head.z, chest.z)], look: figure.head.getWorldDirection(_b).toArray(),
    feet: figure.legs.map((leg) => own(leg.end.getWorldPosition(_b))), knees: figure.legs.map((leg) => own(_b.copy(leg.mid).applyMatrix4(figure.body.matrixWorld))),
    headAt: figure.head.getWorldPosition(_b).toArray(), face: figure.head.localToWorld(_b.set(0, 0, 0.1)).toArray(), bust: figure.thoracic.localToWorld(_b.set(0, 0.2, 0.1)).toArray(),
    palms: figure.state.hands.map((h) => h.grasp.toArray()), ankles: figure.legs.map((leg) => leg.end.getWorldPosition(_b).toArray()),
  };
}

/**
 * Reads figures over `[start, end]` in frames. `figures`: `{ who: figure }`; `evalFrame(frame)` poses all of
 * them. Returns `{ start, end, fps, rows: { who: [row] } }` for `auditTalk()`.
 */
export function recordTalk(figures, evalFrame, start, end, { fps = 60 } = {}) {
  if (!(end > start) || !(fps > 0)) throw new RangeError('Expected end > start and a positive frame rate');
  const names = Object.keys(figures);
  if (!names.length) throw new RangeError('Expected at least one figure');
  const rows = Object.fromEntries(names.map((k) => [k, []]));
  const p = new T.Vector3();
  restClothes(Object.values(figures), () => {
    for (let f = start; f <= end; f++) {
      evalFrame(f);
      for (const k of names) rows[k].push(readFigure(figures[k]));
      // Deepest place of palm, knuckles and fingertips in anybody within reach.
      for (const k of names) figures[k].arms.forEach((arm, i) => {
        const h = rows[k].at(-1).hands[i];
        for (const z of [0.04, 0.09, 0.14]) {
          arm.rig.root.localToWorld(p.set(0, 0, z));
          for (const other of names) {
            if (other !== k && Math.hypot(p.x - figures[other].root.position.x, p.z - figures[other].root.position.z) > 1.2) continue;
            const d = depthIn(figures[other], p);
            if (d > h.deep) { h.deep = d; h.inside = other; }
          }
        }
      });
    }
  });
  return { start, end, fps, rows };
}

// ── Series ───────────────────────────────────────────────────────────────────

const mean = (x) => x.reduce((a, b) => a + b, 0) / x.length;
const spread = (x) => Math.max(...x) - Math.min(...x);
function spanIn(x, from, len) {
  let lo = x[from];
  let hi = lo;
  for (let i = from + 1, end = from + len; i < end; i++) {
    if (x[i] < lo) lo = x[i];
    if (x[i] > hi) hi = x[i];
  }
  return hi - lo;
}
/** Running median over about 0.1 s (odd window, at least 3 frames at any frame rate) so brief twitches are discarded. */
function medianFilter(x, fps) {
  const n = x.length;
  if (n < 3) return x.slice();
  const win = Math.max(3, Math.round(0.1 * fps) | 1);
  const w = n >= win ? win : (n % 2 ? n : n - 1);
  const half = w >> 1;
  const buf = new Array(w);
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const s = clamp(i - half, 0, n - w);
    for (let j = 0; j < w; j++) buf[j] = x[s + j];
    buf.sort((a, b) => a - b);
    out[i] = buf[half];
  }
  return out;
}
const variation = (x) => {
  const m = mean(x);
  return Math.sqrt(mean(x.map((q) => (q - m) ** 2))) / m;
};
const peakOf = (x) => x.reduce((k, v, i) => (v > x[k] ? i : k), 0);

/** Speed of a series of numbers or points by central differences. */
function speedOf(x, fps) {
  const last = x.length - 1;
  return x.map((_, i) => {
    const a = x[Math.max(0, i - 1)];
    const b = x[Math.min(last, i + 1)];
    return ((Array.isArray(a) ? size(sub(b, a)) : Math.abs(b - a)) * fps) / 2;
  });
}

const LIMBS = [...['right', 'left'].map((s, i) => [`${s} hand`, (r) => r.hands[i].palm]), ...['right', 'left'].flatMap((s, i) => [[`${s} foot`, (r) => r.feet[i]], [`${s} knee`, (r) => r.knees[i]]])];

/**
 * Every time a hand, foot or knee leaves a place where it lay still and is back within a moment while hips and chest stay
 * quiet. `index` is the farthest point; `from` and `to` are the samples of leaving and returning.
 */
function findDarts(rows, fps, loop = false) {
  const n = rows.length;
  const longest = Math.round(limit('dartSeconds') * fps);
  const at = (i) => (loop ? rows[((i % n) + n) % n] : rows[i]);
  const found = [];
  const legs = []; // a knee that goes along with its foot is the same dart
  for (const [name, f] of LIMBS) {
    const least = limit(/knee/.test(name) ? 'dartKnee' : 'dartWay');
    const hold = Math.max(1, Math.round(limit(/hand/.test(name) ? 'dartArmRest' : 'dartLegRest') * fps));
    const p = rows.map((r) => sub(f(r), r.hips));
    const foot = (r) => r.feet[/left/.test(name) ? 1 : 0];
    const spot = (i) => (loop ? p[((i % n) + n) % n] : p[i]);
    // How far the limb drifts from where it is at `a`; endless out of sight or beyond the recording.
    const drift = (a, b) => {
      let most = 0;
      for (let i = a; i <= b; i++) {
        if (!at(i)?.shown || !at(a)?.shown) return Infinity;
        most = Math.max(most, size(sub(spot(i), spot(a))));
      }
      return most;
    };
    const strokes = [];
    for (let k = loop ? 0 : hold; k < n - (loop ? 0 : 2); k++) {
      const before = drift(k - hold, k);
      if (before > 0.06) continue;
      let out = 0;
      let hips = 0;
      let index = k;
      for (let j = k + 1; j <= k + longest && at(j)?.shown; j++) {
        if (Math.hypot(...[0, 1, 2].map((c) => at(j).chest[c] - at(k).chest[c])) > limit('dartTrunk')) break;
        const d = size(sub(spot(j), spot(k)));
        if (d > out) { out = d; index = j; }
        hips = Math.max(hips, size(sub(at(j).hips, at(k).hips)));
        const slack = Math.max(0.006, limit('dartDrift') * out);
        if (out < least || d > limit('dartBack') * out || before > slack || drift(j, j + hold) > slack) continue;
        // A knee bends with every small step; it darts only when its foot stays where it was.
        const stepped = /knee/.test(name) && size(sub(foot(at(j)), foot(at(k)))) > 0.03;
        if (!stepped && hips <= Math.max(0.008, limit('dartHips') * out)) strokes.push({ name, index: index % n, from: k, to: j, out, least });
        k = j;
        break;
      }
    }
    for (let a = 0; a < strokes.length;) {
      let b = a + 1;
      while (b < strokes.length && strokes[b].from - strokes[b - 1].to <= 0.25 * fps) b++;
      if (b - a < limit('dartSeries')) {
        for (const s of strokes.slice(a, b)) {
          const side = name.split(' ')[0];
          if (/knee/.test(name) && legs.some((q) => q.side === side && s.from <= q.to && s.to >= q.from)) continue;
          if (/foot/.test(name)) legs.push({ side, ...s });
          found.push(s);
        }
      }
      a = b;
    }
  }
  return found;
}

/**
 * Looks for hands, feet and knees that dart out and back while the trunk stays still, in a recording of any activity
 * (see `recordTalk()`). With `loop` the last frame is the first one again and the join is looked at too. `allow` names
 * quick movements that are wanted: `[{ who, limb, start, end }]` in frames, `who` and `limb` may be left out. A figure is
 * judged only while it is visible. Returns `{ ok, violations, checked }`.
 */
export function auditDarts({ rows, fps, start }, { loop = false, allow = null } = {}) {
  const violations = [];
  const checked = { people: 0, limbs: 0, frames: 0 };
  for (const [who, own] of Object.entries(rows)) {
    checked.people++;
    checked.limbs += LIMBS.length;
    checked.frames += own.length;
    const read = loop ? own.slice(0, own.length - 1) : own;
    for (const { name, index, from, to, out, least } of findDarts(read, fps, loop)) {
      const [first, last] = [start + from, start + to];
      if (allow?.some((w) => (w.who == null || w.who === who) && (w.limb == null || w.limb === name) && first <= w.end && last >= w.start)) continue;
      violations.push({ code: 'DART', who, limb: name, frame: start + index, from: first, to: last, value: out, limit: least, message: `${who}: ${name} darts out ${(100 * out).toFixed(0)} cm and back at frame ${start + index} while the trunk stays still` });
    }
  }
  if (checked.frames <= Math.round(limit('dartSeconds') * fps) * checked.people) violations.push({ code: 'NOTHING_CHECKED', value: checked.frames, limit: 1, message: 'the recording is too short to show a dart' });
  return { ok: violations.length === 0, violations, checked };
}

/** Turning points of a series that move at least `least`, as indices. */
function turnsOf(x, least) {
  const out = [];
  let last = 0;
  let dir = 0;
  for (let i = 1; i < x.length; i++) {
    const d = x[i] - x[last];
    if (dir === 0) {
      if (Math.abs(d) >= least) { dir = Math.sign(d); out.push(last); last = i; }
    } else if (Math.sign(d) === dir || d === 0) last = i;
    else if (Math.abs(d) >= least) { out.push(last); dir = -dir; last = i; }
  }
  return out;
}

/** The points along the straight line on which they spread most. */
function along(points) {
  const m = [0, 1, 2].map((k) => mean(points.map((p) => p[k])));
  let v = [0.577, 0.577, 0.577];
  for (let n = 0; n < 24; n++) {
    const w = [0, 0, 0];
    for (const p of points) {
      const d = sub(p, m);
      const s = dot(d, v);
      for (let k = 0; k < 3; k++) w[k] += s * d[k];
    }
    v = unit(w);
  }
  return points.map((p) => dot(sub(p, m), v));
}

/** Largest share of a detrended series that one frequency between 0.4 and 2.5 Hz explains. */
function toneOf(x, fps, least) {
  const n = x.length;
  const m = mean(x);
  const u = x.map((_, k) => k / (n - 1) - 0.5);
  const slope = u.reduce((q, w, k) => q + w * (x[k] - m), 0) / u.reduce((q, w) => q + w * w, 0);
  const y = x.map((v, k) => v - m - slope * u[k]);
  const all = y.reduce((q, v) => q + v * v, 0);
  let best = { share: 0, hz: 0 };
  if (Math.sqrt(all / n) < least) return best;
  for (let f = Math.max(0.4, (limit('toneCycles') * fps) / n); f <= 2.5; f += 0.04) {
    let a = 0;
    let b = 0;
    for (let k = 0; k < n; k++) {
      const w = (2 * Math.PI * f * k) / fps;
      a += y[k] * Math.cos(w);
      b += y[k] * Math.sin(w);
    }
    const share = (2 * (a * a + b * b)) / (n * all);
    if (share > best.share) best = { share, hz: f };
  }
  return best;
}

/** Single movements of a hand as `[from, peak, until]`. */
function strokesOf(rows, i, fps, least) {
  const v = speedOf(rows.map((r) => r.hands[i].palm), fps);
  const out = [];
  for (let k = 2; k < v.length - 2; k++) {
    if (v[k] < least || v[k] < v[k - 1] || v[k] <= v[k + 1] || Math.max(...v.slice(Math.max(0, k - 5), k + 6)) > v[k]) continue;
    let a = k;
    let b = k;
    while (a > 0 && v[a] > 0.1 * v[k] && (v[a - 1] <= v[a] || v[a] > 0.6 * v[k])) a--;
    while (b < v.length - 1 && v[b] > 0.12 * v[k] && (v[b + 1] <= v[b] || v[b] > 0.6 * v[k])) b++;
    out.push([a, k, b]);
  }
  return out;
}

const SIDE = ['right', 'left'];

// ── Audit ────────────────────────────────────────────────────────────────────

/**
 * Checks a recording against the talk that moved it.
 *
 * `talk` comes from `createTalk()`. `project(point)` returns the pixel position of a stage point
 * (`createProjector()` in `core`) and `height` is the picture height in pixels; without them the size of
 * the movement in the picture is not checked and `checked.sizes` is 0. `still` names listeners who may keep
 * still or look elsewhere: `[[line, who]]`.
 *
 * Returns `{ ok, violations, warnings, checked, rest }`. `checked` counts what was looked at; an audit that
 * looked at no speech, or at none of the planned hands or listeners, fails with `NOTHING_CHECKED`. `rest`
 * is the share of each line during which both hands were quiet, for information only.
 */
export function auditTalk(recording, talk, { project = null, height = null, still = [] } = {}) {
  if (project && !((height ??= project.height) > 0)) throw new RangeError('auditTalk: project needs a positive picture height');
  const { rows: all, fps, start } = recording;
  const violations = [];
  const warnings = [];
  const checked = { people: Object.keys(all).length, frames: recording.end - start + 1, lines: 0, listeners: 0, aside: 0, still: 0, shortLines: 0, hidden: 0, hands: 0, strokes: 0, sizes: 0, limbs: 0 };
  const rest = {};
  const stillList = still ?? [];
  const anyShown = Object.values(all).some((rows) => rows.some((r) => r.shown));
  const isShown = (r) => (anyShown ? r.shown : (r.inWorld ?? r.shown));
  const add = (code, who, where, at, value, max, message, list = violations) => list.push({ code, who, where, at, value, limit: max, message: `${who}, ${where}: ${message}` });
  // A recording of a whole loop is read on across its join.
  const loop = Number.isFinite(talk.loop) ? Math.round(talk.loop * fps) : 0;
  const round = loop > 0 && recording.end - start + 1 >= loop;
  const cut = (who, a, b) => {
    const rows = [];
    let x = Math.round(a * fps) - start;
    let y = Math.round(b * fps) - start;
    if (!round) { x = Math.max(0, x); y = Math.min(recording.end - start, y); }
    for (let k = x; k <= y; k++) rows.push(all[who][round ? ((k % loop) + loop) % loop : k]);
    return { rows, time: (k) => (x + k + start) / fps };
  };
  const recorded = (a, b) => round || (a * fps >= start - 1e-6 && b * fps <= recording.end + 1e-6);
  const walks = (rows) => rows.length > 1 && Math.hypot(rows.at(-1).root[0] - rows[0].root[0], rows.at(-1).root[1] - rows[0].root[1]) > 0.15;

  function evenSwing({ rows, time }, who, where, hands) {
    // Whoever walks has the beat of the steps in the whole body.
    if (rows.length < 0.5 * fps || walks(rows)) return;
    const series = [
      ...hands.map((i) => [`${SIDE[i]} hand`, along(rows.map((r) => r.hands[i].palm)), limit('swingHand')]),
      ...['nodding', 'turning', 'tilting'].map((n, k) => [`head ${n}`, rows.map((r) => r.head[k]), limit('swingAngle')]),
      ...['leaning', 'twisting', 'tilting'].map((n, k) => [`trunk ${n}`, rows.map((r) => r.chest[k]), limit('swingAngle')]),
    ];
    for (const [name, x, least] of series) {
      const turns = turnsOf(x, least);
      const gaps = turns.slice(1).map((q, i) => (q - turns[i]) / fps);
      let found = false;
      for (const [need, max] of limit(name.endsWith('hand') ? 'swingRuns' : 'swingRunsBody')) for (let i = 0; !found && i + need - 1 <= gaps.length; i++) {
        const g = gaps.slice(i, i + need - 1);
        const cv = variation(g);
        if (cv < max) {
          found = true;
          add('EVEN_SWING', who, where, time(turns[i]), cv, max, `${name} swings evenly at ${(0.5 / mean(g)).toFixed(2)} Hz from ${time(turns[i]).toFixed(2)} s`);
        }
      }
      if (found || name.startsWith('trunk')) continue;
      const tone = toneOf(x, fps, 0.35 * least);
      if (tone.share > limit('toneShare')) add('EVEN_SWING', who, where, time(0), tone.share, limit('toneShare'), `${name} follows a beat of ${tone.hz.toFixed(2)} Hz`);
    }
  }

  function stillness({ rows, time }, who, where) {
    const n = Math.round(limit('stillSeconds') * fps);
    for (const [name, key, max] of [['head', 'head', limit('stillHead')], ['trunk', 'chest', limit('stillTrunk')]]) {
      for (let k = 0; k + n < rows.length; k += 3) {
        const w = rows.slice(k, k + n);
        if (![0, 1, 2].every((c) => spread(w.map((r) => r[key][c])) < max)) continue;
        add('STILL_SPEAKER', who, where, time(k), 0, max, `${name} does not move from ${time(k).toFixed(2)} s on`);
        break;
      }
    }
  }

  function kinks({ rows, time }, who, where, hands) {
    for (const i of hands) {
      const p = rows.map((r) => r.hands[i].palm);
      let worst = [0, 0];
      for (let k = 2; k + 1 < p.length; k++) {
        const jerk = size([0, 1, 2].map((c) => p[k + 1][c] - 3 * p[k][c] + 3 * p[k - 1][c] - p[k - 2][c])) * fps * fps;
        if (jerk > worst[0]) worst = [jerk, k];
      }
      if (worst[0] > limit('kink')) add('HAND_KINK', who, where, time(worst[1]), worst[0], limit('kink'), `${SIDE[i]} hand changes its acceleration by ${worst[0].toFixed(0)} m/s2 in one frame at ${time(worst[1]).toFixed(2)} s`);
    }
    const v = speedOf(rows.map((r) => r.neck), fps).map((x) => x / DEG);
    const k = peakOf(v);
    if (v[k] > limit('headRate')) add('HEAD_FLIP', who, where, time(k), v[k], limit('headRate'), `head turns at ${v[k].toFixed(0)} deg/s at ${time(k).toFixed(2)} s`);
  }

  /** In a stroke the parts of the body start one after the other. */
  function together({ rows, time }, who, where, hands) {
    for (const i of hands) for (const [s, , e] of strokesOf(rows, i, fps, 0.45)) {
      const w0 = Math.max(0, s - 18);
      const parts = [
        rows.map((r) => r.head[0] + 0.6 * r.head[1]), rows.map((r) => r.chest[0] + r.chest[1]), rows.map((r) => r.hands[i].upper.map((x) => x / DEG)),
        rows.map((r) => r.hands[i].bend + 0.5 * r.hands[i].side), rows.map((r) => r.hands[i].curl),
      ].map((x) => speedOf(x, fps).slice(w0, e + 12)).filter((v) => Math.max(...v) >= 6);
      const begins = [speedOf(rows.map((r) => r.hands[i].palm), fps).slice(w0, e + 12), ...parts].map((v) => {
        let k = peakOf(v);
        const top = v[k];
        while (k > 0 && v[k] > 0.08 * top) k--;
        return k;
      });
      if (begins.length >= 3 && spread(begins) < limit('spread')) add('PARTS_TOGETHER', who, where, time(s), spread(begins), limit('spread'), `all parts of the body start at once at ${time(s).toFixed(2)} s`);
    }
  }

  function mirrored({ rows, time }, who, where) {
    const v = [0, 1].map((i) => rows.map((r, k) => sub(rows[Math.min(rows.length - 1, k + 1)].hands[i].palm, rows[Math.max(0, k - 1)].hands[i].palm).map((x) => (x * fps) / 2)));
    const n = Math.round(0.4 * fps);
    for (let k = 0; k + n < rows.length; k += 6) {
      for (const flip of [-1, 1]) {
        let s = 0;
        let r2 = 0;
        let l2 = 0;
        for (let j = k; j < k + n; j++) {
          const x = v[0][j];
          const y = v[1][j];
          s += flip * x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
          r2 += dot(x, x);
          l2 += dot(y, y);
        }
        const like = s / Math.sqrt(r2 * l2 + 1e-12);
        if (Math.sqrt(Math.min(r2, l2) / n) <= 0.12 || like <= limit('mirror') || Math.max(r2, l2) >= 1.7 * Math.min(r2, l2)) continue;
        add('HANDS_MIRRORED', who, where, time(k), like, limit('mirror'), `both hands do the same at ${time(k).toFixed(2)} s`);
        return;
      }
    }
  }

  function arms({ rows, time }, who, where, wide) {
    const n = Math.round(0.25 * fps);
    for (const i of [0, 1]) {
      const name = SIDE[i];
      checked.limbs++;
      const over = (code, max, f, text) => {
        const x = rows.map(f);
        const k = peakOf(x);
        if (x[k] > max) add(code, who, where, time(k), x[k], max, `${name} ${text(x[k])} at ${time(k).toFixed(2)} s`);
      };
      over('WRIST_RANGE', limit('wristBack'), (r) => -r.hands[i].bend, (v) => `wrist bent back by ${v.toFixed(0)} deg`);
      over('WRIST_RANGE', limit('wristIn'), (r) => r.hands[i].bend, (v) => `wrist bent in by ${v.toFixed(0)} deg`);
      over('WRIST_RANGE', limit('wristSide'), (r) => Math.abs(r.hands[i].side), (v) => `wrist bent sideways by ${v.toFixed(0)} deg`);
      over('HAND_IN_BODY', limit('inBody'), (r) => r.hands[i].deep, (v) => `hand is ${(1000 * v).toFixed(0)} mm inside a body`);
      const line = { drawnIn: 0, goesOut: 0 };
      let insideOut = [-Infinity, 0, 0];
      for (let k = 0; k < rows.length; k++) {
        const h = rows[k].hands[i];
        elbowLine(h.shoulder, rows[k].hands[1 - i].shoulder, h.elbow, h.wrist, line);
        if (line.drawnIn > ARM_POSTURE_LIMITS.drawnIn && line.goesOut > ARM_POSTURE_LIMITS.goesOut && line.drawnIn > insideOut[0]) {
          insideOut = [line.drawnIn, k, line.goesOut];
        }
      }
      if (insideOut[0] > ARM_POSTURE_LIMITS.drawnIn) {
        add('ELBOW_INSIDE_OUT', who, where, time(insideOut[1]), insideOut[0], ARM_POSTURE_LIMITS.drawnIn, `${name} elbow drawn inside its shoulder (${insideOut[0].toFixed(2)}) while forearm goes out (${insideOut[2].toFixed(2)}) at ${time(insideOut[1]).toFixed(2)} s`);
      }
      if (!wide[i]) {
        over('ELBOW_OUT', limit('elbowOut'), (r) => Math.asin(clamp((i ? 1 : -1) * r.hands[i].upper[0], -1, 1)) / DEG, (v) => `elbow lifted out by ${v.toFixed(0)} deg`);
        over('ELBOW_UP', -limit('elbowUnder'), (r) => r.hands[i].drop, (v) => `elbow only ${(-100 * v).toFixed(0)} cm under the shoulder`);
        over('ELBOW_BACK', limit('elbowBehind'), (r) => r.hands[i].back, (v) => `elbow ${(100 * v).toFixed(0)} cm behind the shoulder`);
      }
      const rel = rows.map((r) => sub(r.hands[i].elbow, r.hands[i].shoulder));
      const bow = rows.map((r, k) => {
        const u = unit(sub(r.hands[i].wrist, r.hands[i].shoulder));
        const d = dot(rel[k], u);
        return rel[k].map((x, c) => x - d * u[c]);
      });
      let flip = [0, 0];
      let fast = [0, 0];
      for (let k = 0; k < rows.length; k++) {
        const q = bow[k + n];
        if (q && size(bow[k]) > 0.05 && size(q) > 0.05) {
          const turn = arc(dot(unit(bow[k]), unit(q)));
          if (turn > flip[0]) flip = [turn, k];
        }
        if (k > 1) {
          const v = (size(sub(rel[k], rel[k - 2])) * fps) / 2;
          if (v > fast[0]) fast = [v, k];
        }
      }
      if (flip[0] > limit('bendTurn')) add('ELBOW_TURNS_OVER', who, where, time(flip[1]), flip[0], limit('bendTurn'), `the bend of the ${name} arm turns by ${flip[0].toFixed(0)} deg in 0.25 s at ${time(flip[1]).toFixed(2)} s`);
      if (fast[0] > limit('elbowSpeed')) add('ELBOW_TURNS_OVER', who, where, time(fast[1]), fast[0], limit('elbowSpeed'), `${name} elbow moves at ${fast[0].toFixed(1)} m/s at ${time(fast[1]).toFixed(2)} s`);
    }
  }

  function darts({ rows, time }, who, where) {
    if (walks(rows)) return;
    checked.limbs += LIMBS.length;
    for (const { name, index, out } of findDarts(rows, fps)) add('DART', who, where, time(index), out, limit('dartWay'), `${name} darts out ${(100 * out).toFixed(0)} cm and back at ${time(index).toFixed(2)} s while the trunk stays still`);
  }

  function strokes(act, i, moves) {
    const { who, label: where } = act;
    const said = act.line && act.role === 'speaker' ? talk.words.of(act.line).filter((q) => q.stress).map((q) => q.on) : [];
    for (const m of moves) {
      if (m.kind !== 'stroke' || m.hit == null) continue;
      const a = m.start - 0.05;
      const part = cut(who, a, m.start + m.take + 0.35);
      const { rows } = part;
      if (rows.length < 4) continue;
      checked.strokes++;
      const v = speedOf(rows.map((r) => r.hands[i].palm), fps);
      const k = peakOf(v.slice(0, Math.round((m.take + 0.05) * fps)));
      const word = m.word ? ` on "${m.word}"` : '';
      if (v[k] < 0.08) {
        add('STROKE_MISSING', who, where, m.hit, v[k], 0.08, `no movement of the ${SIDE[i]} hand for the stroke${word}`);
        continue;
      }
      if (said.length) {
        // It has arrived when it has slowed to 35 percent of its peak and needs about 0.03 s more, or when it
        // is slowest before the next move takes over.
        let e = k;
        while (e < v.length - 1 && v[e] > 0.35 * v[k] && !(v[e] < 0.7 * v[k] && v[e + 1] > v[e])) e++;
        const when = part.time(e) + 0.03;
        const off = said.reduce((q, s) => (Math.abs(when - s) < Math.abs(q) ? when - s : q), Infinity);
        if (Math.abs(off) > limit('strokeOff')) add('STROKE_OFF_SYLLABLE', who, where, when, off, limit('strokeOff'), `the stroke${word} arrives ${(1000 * off).toFixed(0)} ms from the nearest stressed vowel`);
      }
      if (project && !m.calm && m.in !== 'home') {
        const p = rows.slice(0, Math.round((m.take + 0.15) * fps)).map((r) => project(r.palms[i]).slice(0, 2));
        const way = Math.hypot(spread(p.map((q) => q[0])), spread(p.map((q) => q[1])));
        checked.sizes++;
        if (way < limit('handShare') * height) add('TOO_SMALL', who, where, m.hit, way, limit('handShare') * height, `the stroke${word} travels ${way.toFixed(0)} pixels and needs ${(limit('handShare') * height).toFixed(0)}`, warnings);
      }
      if (m.calm || m.stay || m.in === 'world') continue;
      const after = cut(who, m.hit + 0.08, m.hit + 0.08 + limit('parkedSeconds')).rows;
      if (after.length < 2) continue;
      const h = after[0].hands[i];
      if (after.every((r) => size(sub(r.hands[i].palm, h.palm)) < limit('parkedWithin'))) add('HAND_PARKED', who, where, m.hit, limit('parkedSeconds'), limit('parkedSeconds'), `${SIDE[i]} hand waits in the air after the stroke${word}`);
      const facing = dot(unit(sub(after[0].eyes, h.palm)), h.palmward);
      if (!m.self && m.in !== 'head' && h.palm[1] > h.shoulder[1] - 0.2 && facing > limit('toSelf')) add('PALM_TO_SELF', who, where, m.hit, facing, limit('toSelf'), `${SIDE[i]} palm looks at the own face${word}`);
    }
  }

  function heldHand(act, i, moves) {
    // A hand at the own face, or one that is being looked at, may keep still.
    if (moves.some((m) => m.self || m.in === 'head')) return;
    const { who, label: where } = act;
    const n = Math.round(limit('stillSeconds') * fps);
    const { rows, time } = cut(who, moves[0].start + moves[0].take, moves.at(-1).start);
    for (let k = 0; k + n < rows.length; k += 3) {
      const w = rows.slice(k, k + n).map((r) => r.hands[i].palm);
      if (![0, 1, 2].every((c) => spread(w.map((p) => p[c])) < limit('stillHand'))) continue;
      add('HAND_FROZEN', who, where, time(k), 0, limit('stillHand'), `${SIDE[i]} hand stands still in the air at ${time(k).toFixed(2)} s`);
      break;
    }
  }

  function restingHand(act, i, moves) {
    if (moves.some((m) => !m.home && m.in !== 'home')) return;
    const { rows, time } = cut(act.who, moves[0].start, moves.at(-1).start + moves.at(-1).take);
    if (rows.length < 2) return;
    const y = rows.map((r) => r.hands[i].palm[1]);
    const low = Math.min(y[0], y[y.length - 1]);
    const k = y.indexOf(Math.min(...y));
    if (y[k] < low - limit('sinks')) add('HAND_SINKS', act.who, act.label, time(k), low - y[k], limit('sinks'), `${SIDE[i]} hand sinks ${(1000 * (low - y[k])).toFixed(0)} mm below its resting place at ${time(k).toFixed(2)} s`);
  }

  function alike({ rows, time }, who, where, i) {
    const got = strokesOf(rows, i, fps, 0.2).map(([s, k, e]) => [(k - s) / Math.max(1, e - s), (e - s) / fps]);
    if (got.length >= 3 && spread(got.map((g) => g[0])) < limit('alikePeak') && variation(got.map((g) => g[1])) < limit('alikeTake')) add('STROKES_ALIKE', who, where, time(0), got.length, 3, `${got.length} movements of the ${SIDE[i]} hand share one speed curve`);
  }

  const paths = [];
  function collectPaths({ rows, time }, who, hands) {
    for (const i of hands) for (const [s, , e] of strokesOf(rows, i, fps, 0.3)) {
      const p = Array.from({ length: 16 }, (_, k) => {
        const x = s + ((e - s) * k) / 15;
        const j = Math.floor(x);
        const [q, r] = [rows[j], rows[Math.min(rows.length - 1, j + 1)]].map((w) => w.hands[i].palm);
        return q.map((v, c) => v + (r[c] - v) * (x - j));
      });
      if (size(sub(p[15], p[0])) > 0.05) paths.push({ who, hand: i, at: time(s), take: (e - s) / fps, p: p.map((q) => sub(q, p[0])) });
    }
  }

  function seen(act, rows0) {
    if (!project || walks(rows0)) return;
    const stressed = talk.words.of(act.line);
    const top = Math.max(0, ...stressed.map((q) => q.stress));
    const ways = stressed.filter((q) => top && q.stress === top).map((q) => {
      const p = cut(act.who, q.on - 0.35, q.on + 0.35).rows.map((r) => project(r.face).slice(0, 2));
      return p.length < 2 ? 0 : Math.hypot(spread(p.map((x) => x[0])), spread(p.map((x) => x[1])));
    });
    if (!ways.length) return;
    checked.sizes++;
    const mid = mean(ways);
    const need = limit('faceShare') * height;
    if (mid < need) add('TOO_SMALL', act.who, act.label, act.first, mid, need, `the face travels ${mid.toFixed(1)} pixels around a stressed word and needs ${need.toFixed(1)}`);
  }

  function listens(act) {
    const speaker = act.to[0];
    if (act.still || stillList.some(([l, w]) => l === act.line && w === act.who)) {
      checked.still++;
      return;
    }
    const { rows, time } = cut(act.who, act.first, act.last);
    const visIdx = [];
    for (let k = 0; k < rows.length; k++) if (isShown(rows[k])) visIdx.push(k);
    if (!visIdx.length) {
      checked.hidden++;
      return;
    }
    // Lines shorter than 0.8 s leave too little time to turn or react; count them once in shortLines.
    if (act.last - act.first < 0.8 - 1e-9) {
      checked.shortLines++;
      return;
    }
    if (!all[speaker]) {
      add('NOT_RECORDED', act.who, act.label, act.first, 0, 0, `speaker ${speaker} is not in the recording`, warnings);
      return;
    }
    if (visIdx.length < 2) {
      checked.hidden++;
      return;
    }
    const other = cut(speaker, act.first, act.last).rows;
    const yawDiff = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))) / DEG;
    const angle = visIdx.map((k) => {
      const r = rows[k];
      const d = unit(sub(other[k].headAt, r.headAt));
      const to = Math.atan2(d[0], d[2]);
      return { k, face: arc(dot(d, r.look)), hips: yawDiff(to, r.heading), chest: yawDiff(to, r.chestHeading ?? r.heading) };
    });
    if (angle.every((q) => q.hips > limit('asideSeen') && q.chest > limit('asideSeen') && q.face >= limit('facing'))) {
      checked.aside++;
      add('LISTENER_ASIDE', act.who, act.label, act.first, Math.min(...angle.map((q) => Math.min(q.hips, q.chest))), limit('asideSeen'), `hears ${speaker} from the side and does not turn`, warnings);
    } else {
      checked.listeners++;
      const k = angle.findIndex((q) => q.face < limit('facing'));
      const due = talk.words.firstWord(act.line) + limit('turnsAfter');
      // A line shorter than the time to turn is over before anybody has turned.
      if (k < 0 || time(angle[k].k) > due) {
        if (act.last > due) add('LISTENER_LATE', act.who, act.label, due, k < 0 ? Infinity : time(angle[k].k) - act.first, limit('turnsAfter'), k < 0 ? `never turns to ${speaker}` : `turns to ${speaker} only at ${time(angle[k].k).toFixed(2)} s`);
      } else {
        const later = angle.slice(k);
        const share = later.filter((q) => q.face < limit('facing')).length / later.length;
        if (share < limit('staysTurned')) add('LISTENER_TURNS_AWAY', act.who, act.label, time(angle[k].k), share, limit('staysTurned'), `faces ${speaker} for only ${(100 * share).toFixed(0)} percent of the line`);
      }
    }
    // Reaction window runs through 0.8 s after the last word, clipped when the listener begins to speak or walks away.
    let wantEnd = act.last + 0.8;
    const shifts = Number.isFinite(talk.loop) ? [0, talk.loop, -talk.loop] : [0];
    for (const a of talk.acts) {
      if (a.role !== 'speaker' || a.who !== act.who) continue;
      for (const sh of shifts) {
        const sf = a.first + sh;
        const sl = a.last + sh;
        if (sf < wantEnd && sl > act.last) wantEnd = Math.min(wantEnd, Math.max(act.last, sf));
      }
    }
    const cutReact = cut(act.who, act.first, wantEnd);
    const lineLast = rows.length - 1;
    let reactEnd = cutReact.rows.length;
    let walkedAway = false;
    const r0 = cutReact.rows[lineLast]?.root;
    if (r0) {
      for (let k = lineLast + 1; k < reactEnd; k++) {
        if (Math.hypot(cutReact.rows[k].root[0] - r0[0], cutReact.rows[k].root[1] - r0[1]) > 0.03) {
          reactEnd = k;
          walkedAway = true;
          break;
        }
      }
    }
    if (!walkedAway && !round && wantEnd * fps > recording.end + 1e-6) {
      add('NOT_RECORDED', act.who, act.label, recording.end / fps, recording.end / fps, wantEnd, `recording ends at ${(recording.end / fps).toFixed(2)} s before the reaction window ends at ${wantEnd.toFixed(2)} s`, warnings);
    }
    const visReact = [];
    let lineVisCount = 0;
    for (let k = 0; k < reactEnd; k++) {
      const row = cutReact.rows[k];
      if (!isShown(row)) continue;
      visReact.push({ idx: k, row });
      if (k <= lineLast) lineVisCount++;
    }
    if (visReact.length < 2) return;
    // Parent-relative pitch and roll after a ~0.1 s running median (yaw is checked by gaze turning above).
    const cp = medianFilter(visReact.map((q) => (q.row.chestRel ?? q.row.chest)[0]), fps);
    const cr = medianFilter(visReact.map((q) => (q.row.chestRel ?? q.row.chest)[2]), fps);
    const hp = medianFilter(visReact.map((q) => (q.row.headRel ?? q.row.head)[0]), fps);
    const hr = medianFilter(visReact.map((q) => (q.row.headRel ?? q.row.head)[2]), fps);
    const chest = Math.max(spread(cp), spread(cr));
    const head = Math.max(spread(hp), spread(hr));
    if (chest < limit('reactsChest') && head < limit('reactsHead')) {
      add('LISTENER_STILL', act.who, act.label, act.first, chest, limit('reactsChest'), `chest moves only ${chest.toFixed(1)} deg and head ${head.toFixed(1)} deg while listening to ${speaker}`);
      return;
    }
    const deadN = Math.round(limit('deadSeconds') * fps) + 1;
    if (lineVisCount >= deadN) {
      const dChest = limit('deadChest');
      const dHead = limit('deadHead');
      for (let k = 0; k + deadN <= lineVisCount; k++) {
        if (visReact[k + deadN - 1].idx - visReact[k].idx !== deadN - 1) continue;
        const cSpan = Math.max(spanIn(cp, k, deadN), spanIn(cr, k, deadN));
        const hSpan = Math.max(spanIn(hp, k, deadN), spanIn(hr, k, deadN));
        if (cSpan < dChest && hSpan < dHead) {
          const at = cutReact.time(visReact[k].idx);
          add('LISTENER_STILL', act.who, act.label, at, cSpan, dChest, `chest (${cSpan.toFixed(2)} deg) and head (${hSpan.toFixed(2)} deg) stand still for ${limit('deadSeconds').toFixed(1)} s from ${at.toFixed(2)} s while listening to ${speaker}`);
          break;
        }
      }
    }
  }

  for (const act of talk.acts) {
    if (!all[act.who]) continue;
    const hands = [0, 1].filter((i) => act.hands[i]);
    if (!recorded(act.first, act.last)) {
      add('NOT_RECORDED', act.who, act.label, act.first, 0, 0, 'lies outside the recorded frames', warnings);
      continue;
    }
    if (act.role === 'speaker') {
      const span = cut(act.who, act.first, act.last);
      const wider = cut(act.who, act.first - 0.2, act.last + 0.2);
      checked.lines++;
      evenSwing(wider, act.who, act.label, [0, 1]);
      if (!act.still) stillness(span, act.who, act.label);
      seen(act, span.rows);
      const v = [0, 1].map((i) => speedOf(span.rows.map((r) => r.hands[i].palm), fps));
      rest[act.label] = v[0].filter((_, k) => Math.max(v[0][k], v[1][k]) < 0.12).length / v[0].length;
    } else if (act.role === 'listener') {
      listens(act);
      evenSwing(cut(act.who, act.first, act.last + 0.6), act.who, act.label, hands);
    }
    const whole = cut(act.who, act.from, act.until);
    if (whole.rows.length < 4) continue;
    const wide = [0, 1].map((i) => Boolean(act.hands[i]?.moves.some((m) => m.wide)));
    arms(whole, act.who, act.label, wide);
    darts(whole, act.who, act.label);
    kinks(whole, act.who, act.label, hands);
    if (!hands.length) continue;
    together(whole, act.who, act.label, hands);
    if (hands.length === 2) mirrored(whole, act.who, act.label);
    collectPaths(whole, act.who, hands);
    for (const i of hands) {
      const { moves } = act.hands[i];
      checked.hands++;
      restingHand(act, i, moves);
      if (moves[0].keep) continue;
      strokes(act, i, moves);
      heldHand(act, i, moves);
      alike(whole, act.who, act.label, i);
    }
  }
  for (let i = 0; i < paths.length; i++) for (let j = i + 1; j < paths.length; j++) {
    const [x, y] = [paths[i], paths[j]];
    if (x.who !== y.who || x.hand !== y.hand || Math.abs(x.at - y.at) < 0.2 || Math.abs(x.take - y.take) >= limit('repeatTime')) continue;
    const d = mean(x.p.map((q, k) => size(sub(q, y.p[k]))));
    if (d < limit('repeatPath')) add('GESTURE_REPEATED', x.who, `${x.at.toFixed(2)} s`, x.at, d, limit('repeatPath'), `the same movement of the ${SIDE[x.hand]} hand again at ${y.at.toFixed(2)} s`);
  }

  // A check that looked at nothing has not passed.
  const planned = { lines: 0, listeners: 0, hands: 0 };
  for (const act of talk.acts) {
    if (act.role === 'speaker') planned.lines++;
    if (act.role === 'listener') planned.listeners++;
    planned.hands += act.hands.filter(Boolean).length;
  }
  for (const [name, want] of Object.entries(planned)) {
    const got = name === 'listeners' ? checked.listeners + checked.aside + checked.still + checked.shortLines + checked.hidden : checked[name];
    if (want && !got) add('NOTHING_CHECKED', '-', 'audit', null, 0, want, `none of ${want} planned ${name} was checked`);
  }
  if (!talk.acts.length) add('NOTHING_CHECKED', '-', 'audit', null, 0, 1, 'the talk is empty');
  return { ok: violations.length === 0, violations, warnings, checked, rest };
}

