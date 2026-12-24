#!/usr/bin/env node
/**
 * NEngine Continuous Clothing Test Suite (`dressFigure`, `createFigure()` default one-piece clothes)
 *
 * Verifies across 3 figures (height and build) and 5 cuts, standing, walking, on a step, in mid-swing, seated, kneeling and bending:
 *   1. Every garment is one watertight, outward, finite solid
 *   2. No thigh leaves the cloth above the hem, no hand sinks into it, and it does not enter the seat
 *   3. The surface is unbroken: neighbouring rings never separate, and the hem stays one smooth edge
 *   4. Forward, reverse and shuffled evaluation give identical geometry
 *   5. One-piece cloth is the default, `garments: 'panels'` matches its stored 200-pose digest, and invalid input is refused
 *   6. Sleeves are closed tubes from straight to folded elbows, and the collar meets the neck
 *   7. In the crook of a bent elbow or knee the two halves press together and never run through each other
 *   8. Negative controls: legs through the cloth, torn ring, flap at the hem, open collar, stray sleeve, crossed crook
 */

import assert from 'node:assert/strict';
import * as T from 'three';
import { assertFingerprint, createFingerprint } from './portable.mjs';
import { createAtelier, createTheme, createStageCamera, applyCamSpec, createDirector, composeLighting, ROOM_CAM, computeSceneSignature as computeDirectorSignature } from '../src/core/index.js';
import * as C from '../src/characters/index.js';
import * as L from '../src/library/index.js';
import * as S from '../src/library/streetscape/index.js';
import { auditOutdoorSeekParity } from '../src/library/settings_outdoor.js';
import { restClothes, assertClothesDraped } from '../src/characters/clothing.js';
import * as V from '../src/validation/index.js';
import { auditManifolds } from '../src/validation/index.js';

let checks = 0;
const ok = (value, message) => { checks++; assert.ok(value, message); };

const BODIES = [{ height: 1.22, build: 0.95 }, { height: 1.64, build: 0.94 }, { height: 1.84, build: 1.12 }];
const CUTS = [{ coat: 'shirt' }, { coat: 'waistcoat' }, { coat: 'jacket', apron: 'waist' }, { coat: 'overcoat' }, { coat: 'shirt', apron: true }];

function build(body, cut, garments = 'continuous') {
  const K = createAtelier(createTheme('night_study'));
  const stage = new T.Group();
  const figure = C.createFigure(K, stage, { name: 'Dressed', ...body, ...cut, garments });
  return { stage, figure };
}

/** Poses that move the legs and spine: `kind` is stand, stride, step or seat. */
function poseOf(figure, kind, amount = 1) {
  const s = figure.scale;
  if (kind === 'seat') return figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: 0.44 * s });
  const pose = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  if (kind === 'stride') {
    pose.hips.dy -= 0.05 * s * amount;
    pose.feet[0].pos[2] += 0.30 * s * amount;
    pose.feet[1].pos[2] -= 0.26 * s * amount;
    pose.feet[1].pitch = 0.45 * amount;
    for (const i of [0, 1]) pose.hands[i].pos[0] += (i ? 0.02 : -0.02) * s;
  }
  if (kind === 'step') {
    pose.hips.dy -= 0.03 * s * amount;
    pose.feet[1].pos[2] += 0.30 * s * amount;
    pose.feet[1].pos[1] += 0.18 * s * amount;
    pose.spine.pitch = 0.22 * amount;
    pose.spine.yaw = 0.20 * amount;
  }
  if (kind === 'swing') {
    // Climbing: one foot on the step above, the other swinging up behind with its heel high.
    pose.hips.dy -= 0.02 * s;
    pose.hips.dz = 0.06 * s;
    pose.feet[1].pos[2] += 0.26 * s;
    pose.feet[1].pos[1] += 0.15 * s;
    pose.feet[0].pos[2] -= 0.34 * s * amount;
    pose.feet[0].pos[1] += 0.10 * s * amount;
    pose.feet[0].pitch = 0.7 * amount;
    pose.spine.pitch = 0.16;
  }
  if (kind === 'kneel') {
    pose.hips.dy = 0.52 * s;
    pose.feet[0].pos[2] += 0.36 * s * amount;
    pose.feet[1].pos[1] += 0.02 * s;
    pose.feet[1].pos[2] = -0.42 * s;
    pose.feet[1].pitch = 1.2;
  }
  if (kind === 'bend') {
    pose.hips.pitch = 0.45 * amount;
    pose.hips.dz = -0.08 * s * amount;
    pose.spine.pitch = 0.75 * amount;
    for (const i of [0, 1]) pose.hands[i].pos = [(i ? 0.16 : -0.16) * s, 0.55 * s, 0.50 * s];
  }
  return pose;
}

const KINDS = ['stand', 'stride', 'step', 'swing', 'seat', 'kneel', 'bend'];
const hemOf = (cut) => C.GARMENT_CUTS[cut.coat].hem;
const cloth = (figure) => figure.garments.parts[0];
const vertex = (mesh, k, out) => out.fromBufferAttribute(mesh.geometry.attributes.position, k).applyMatrix4(mesh.matrixWorld);

const ray = new T.Ray();
const [ta, tb, tc, hit] = Array.from({ length: 4 }, () => new T.Vector3());
/** Net number of outer walls left behind along one ray; a fold lying over another counts twice. */
function crossesOut(mesh, point, direction) {
  const half = mesh.geometry.attributes.position.count / 2;
  const ix = mesh.geometry.index.array;
  ray.set(point, direction);
  let net = 0;
  for (let i = 0; i < ix.length; i += 3) {
    if (ix[i] >= half || ix[i + 1] >= half || ix[i + 2] >= half) continue;
    vertex(mesh, ix[i], ta);
    vertex(mesh, ix[i + 1], tb);
    vertex(mesh, ix[i + 2], tc);
    if (ray.intersectTriangle(ta, tb, tc, false, hit)) net += Math.sign(tb.sub(ta).cross(tc.sub(ta)).dot(direction));
  }
  return net > 0;
}

const RAYS = [[1, 0.05, 0.03], [-1, 0.04, 0.06], [0.04, 0.05, 1], [0.03, 0.06, -1], [0.7, 0.1, 0.7], [-0.7, 0.1, 0.7], [0.05, -1, 0.04]].map((d) => new T.Vector3(...d).normalize());
/**
 * Is a point inside the garment? A vote over seven rays, since a ray may leave through the collar or the hem.
 * A point outside is enclosed along none of them, or one that grazes a fold; between the legs three remain.
 */
function enclosed(mesh, point) {
  let votes = 0;
  for (const d of RAYS) if (crossesOut(mesh, point, d)) votes++;
  return votes >= 3;
}

const MARGIN = 0.085; // a band this wide at the hem is not counted: there the edge itself lies across the thigh
/** Points on the thighs' surface above the hem that the cloth does not cover. */
function legsInside(figure, hem) {
  const mesh = cloth(figure);
  mesh.updateMatrixWorld(true);
  const s = figure.scale;
  const [a, b, axis, across, over, d, q] = Array.from({ length: 7 }, () => new T.Vector3());
  let bad = 0;
  let seen = 0;
  const mean = new T.Vector3();
  for (const leg of figure.legs) mean.add(a.setFromMatrixPosition(leg.joint.matrixWorld).sub(b.setFromMatrixPosition(leg.start.matrixWorld)).normalize());
  mean.normalize();
  const hips = new T.Vector3().setFromMatrixPosition(figure.hips.matrixWorld);
  for (const leg of figure.legs) {
    a.setFromMatrixPosition(leg.start.matrixWorld);
    b.setFromMatrixPosition(leg.joint.matrixWorld);
    axis.subVectors(b, a);
    const length = axis.length();
    axis.normalize();
    across.set(1, 0, 0).applyQuaternion(figure.hips.getWorldQuaternion(new T.Quaternion())).addScaledVector(axis, -across.dot(axis)).normalize();
    over.crossVectors(axis, across);
    for (let u = 0.10; u <= 1; u += 0.06) {
      // The hem lies square to the mean line of both legs, so it covers less of a leg that departs from it.
      if (u * length * axis.dot(mean) > (-hem - MARGIN) * s) break;
      if (axis.dot(mean) < 0.85 && u > 0.55) break; // the knee of a kneeling leg comes out under the hem
      for (let k = 0; k < 8; k++) {
        const angle = (k / 8) * 2 * Math.PI + 0.1;
        d.copy(across).multiplyScalar(Math.cos(angle)).addScaledVector(over, Math.sin(angle));
        q.lerpVectors(a, b, u).addScaledVector(d, 0.076 * s);
        if (tc.copy(q).sub(hips).dot(mean) > (-hem - 0.045) * s) continue;
        seen++;
        if (!enclosed(mesh, q)) bad++;
      }
    }
  }
  return { bad, seen };
}

const kindIsSeat = (figure) => figure.state.hands[0].grasp.z > 0.12 * figure.scale;

/** Palms that have sunk into the garment or an apron lying on it. */
function handsInside(figure) {
  let bad = 0;
  figure.state.hands.forEach((h, i) => {
    // The plain rest pose already holds a palm 6 mm from the bare thigh, and cloth lies outside the drawn trousers
    // and their wall (8 mm); so 16 mm of contact is allowed.
    const point = h.grasp.clone().applyMatrix4(figure.root.parent.matrixWorld);
    point.x += (i ? 0.016 : -0.016) * figure.scale;
    point.y += kindIsSeat(figure) ? 0.012 * figure.scale : 0;
    if (enclosed(cloth(figure), point)) bad++;
  });
  return bad;
}

/** Deepest any cloth goes below the seat's top while over the seat. */
function belowSeat(figure, seatY, back, front) {
  const v = new T.Vector3();
  let deep = 0;
  for (const part of figure.garments.parts) for (let k = 0; k < part.geometry.attributes.position.count; k++) {
    vertex(part, k, v);
    if (v.z > back && v.z < front) deep = Math.max(deep, seatY - v.y);
  }
  return deep;
}

/** Longest edge of the outer wall relative to figure scale: a tear shows as a long edge. */
function longestEdge(figure) {
  const mesh = cloth(figure);
  const p = mesh.geometry.attributes.position;
  const ix = mesh.geometry.index.array;
  let most = 0;
  for (let i = 0; i < ix.length; i += 3) for (let k = 0; k < 3; k++) {
    const [m, n] = [ix[i + k], ix[i + ((k + 1) % 3)]];
    if (m >= p.count / 2 || n >= p.count / 2) continue; // the lining may fold behind a raised knee, out of sight
    most = Math.max(most, Math.hypot(p.getX(m) - p.getX(n), p.getY(m) - p.getY(n), p.getZ(m) - p.getZ(n)));
  }
  return most;
}

/**
 * The hem as a line: the sharpest turn along the edge, and the sharpest fold of the cloth just above it, in
 * degrees. A smooth hem turns only as much as its outline does; a torn flap doubles back.
 */
function hemShape(figure) {
  const p = cloth(figure).geometry.attributes.position;
  const columns = 48;
  const closed = Math.hypot(p.getX(columns) - p.getX(0), p.getY(columns) - p.getY(0), p.getZ(columns) - p.getZ(0)) < 1e-5;
  const at = (i, j) => new T.Vector3().fromBufferAttribute(p, i * (columns + 1) + (closed ? (j + columns) % columns : j));
  const bend = (a, b, c) => (b.clone().sub(a).angleTo(c.sub(b)) * 180) / Math.PI;
  let turn = 0;
  let fold = 0;
  for (let j = 0; j < columns; j++) {
    // A coat that is open in front has two corners there; they are not part of the line.
    if (closed || (j > 0 && j < columns - 1)) turn = Math.max(turn, bend(at(0, j - 1), at(0, j), at(0, j + 1)));
    for (let i = 0; i < 3; i++) fold = Math.max(fold, bend(at(i, j), at(i + 1, j), at(i + 2, j)));
  }
  return { turn, fold };
}

/** Widest gap between the collar's edge and the neck, and the sharpest fold along either sleeve's outer side. */
function collarGap(figure) {
  const mesh = cloth(figure);
  const p = mesh.geometry.attributes.position;
  const neck = figure.cervical.getWorldPosition(new T.Vector3());
  const up = new T.Vector3(0, 1, 0).applyQuaternion(figure.cervical.getWorldQuaternion(new T.Quaternion()));
  const v = new T.Vector3();
  let gap = 0;
  for (let k = p.count / 2 - 49; k < p.count / 2; k++) {
    vertex(mesh, k, v).sub(neck);
    gap = Math.max(gap, v.addScaledVector(up, -v.dot(up)).length() - 0.056 * figure.scale);
  }
  return gap / figure.scale;
}
const sleevesOf = (figure) => figure.garments.parts.filter((part) => /\.sleeve$/.test(part.name));
/** Farthest any point of the arm's bones lies outside its sleeve's own radius: a hollow elbow would show it. */
function sleeveSlack(figure) {
  let worst = 0;
  sleevesOf(figure).forEach((mesh, i) => {
    const arm = figure.arms[i];
    for (const bone of [arm.shoulder.position, arm.joint.position]) {
      let near = Infinity;
      const p = mesh.geometry.attributes.position;
      for (let k = 0; k < p.count / 2; k++) near = Math.min(near, Math.hypot(p.getX(k) - bone.x, p.getY(k) - bone.y, p.getZ(k) - bone.z));
      worst = Math.max(worst, near);
    }
  });
  return worst;
}

/**
 * How far the two halves of a sleeve or trouser leg reach across the plane that halves the bend, and how many of
 * their points near the joint are shaded from within. Crossed halves show their inner side as a bright crack.
 */
function crookOf(figure) {
  const limbs = figure.limbs.filter((limb) => limb.a.material === limb.b.material);
  const tubes = figure.garments.parts.filter((part) => /\.(sleeve|trouser)$/.test(part.name));
  const [d1, d2, plane, q, n] = Array.from({ length: 5 }, () => new T.Vector3());
  let across = 0;
  let inward = 0;
  let seen = 0;
  let bend = 0;
  tubes.forEach((mesh, i) => {
    const { shoulder, joint, end } = limbs[i];
    d1.subVectors(joint.position, shoulder.position);
    d2.subVectors(end.position, joint.position);
    const upper = d1.length();
    const long = upper + d2.length() - (limbs[i].arm ? 0.012 : 0.004);
    d1.normalize();
    d2.normalize();
    plane.addVectors(d1, d2).normalize();
    bend = Math.max(bend, d1.angleTo(d2) * 180 / Math.PI);
    const p = mesh.geometry.attributes.position;
    const N = mesh.geometry.attributes.normal;
    const ring = p.count / 2 / 47;
    for (let k = 0; k < p.count / 2; k++) {
      const along = long * (1 - Math.floor(k / ring) / 46 / 0.8); // distance from shoulder or hip
      if (along < 0) continue;
      q.fromBufferAttribute(p, k).sub(joint.position);
      seen++;
      across = Math.max(across, (along < upper ? 1 : -1) * q.dot(plane));
      if (Math.abs(along - upper) > 0.12) continue;
      const bone = along < upper ? d1 : d2;
      q.addScaledVector(bone, -q.dot(bone));
      if (q.length() > 0.02 && q.normalize().dot(n.fromBufferAttribute(N, k)) < 0) inward++;
    }
  });
  return { across, inward, seen, bend };
}

const digest = (figure) => {
  let h = 0x811c9dc5;
  for (const part of figure.garments.parts) for (const v of new Uint32Array(part.geometry.attributes.position.array.buffer)) h = Math.imul(h ^ v, 0x01000193) >>> 0;
  return h;
};

for (const body of BODIES) {
  for (const cut of CUTS) {
    const label = `${body.height} m ${cut.coat}${cut.apron ? ' + apron' : ''}`;
    const { stage, figure } = build(body, cut);
    for (const kind of KINDS) {
      figure.applyPose(poseOf(figure, kind));
      stage.updateMatrixWorld(true);
      for (const part of figure.garments.parts) ok(part.geometry.attributes.position.array.every(Number.isFinite), `${label} ${kind}: finite cloth`);
      const audit = auditManifolds(stage);
      ok(audit.ok, `${label} ${kind}: closed and outward (${(audit.open || []).length} open, ${(audit.inverted || []).length} inverted)`);
      // Kneeling, the hem steps over the calf lying behind, one row of faces wide; elsewhere nothing is that long.
      const limit = kind === 'kneel' ? 0.145 : 0.10;
      ok(longestEdge(figure) < limit, `${label} ${kind}: unbroken surface (${longestEdge(figure).toFixed(3)})`);
      // Garments that hang below the hip crease: a shirt tail ends inside that crease, where cloth does fold,
      // and a seat presses the hem flat. Round a knee on the ground the edge turns more, but never back.
      if (hemOf(cut) < -0.15 && kind !== 'seat') {
        const edge = hemShape(figure);
        // Hanging cloth stands in flutes, so its edge winds; that is not a flap as long as the cloth above does not fold.
        const [turn, fold] = kind === 'kneel' ? [90, 65] : [55, 40];
        ok(edge.turn < turn && edge.fold < fold, `${label} ${kind}: hem turns ${edge.turn.toFixed(0)} and folds ${edge.fold.toFixed(0)} degrees`);
      }
      const legs = legsInside(figure, hemOf(cut));
      ok(legs.bad === 0, `${label} ${kind}: ${legs.bad} of ${legs.seen} thigh points outside the cloth`);
      ok(handsInside(figure) === 0, `${label} ${kind}: a hand has sunk into the cloth`);
      if (kind === 'seat') {
        const s = figure.scale;
        const deep = belowSeat(figure, 0.44 * s, -0.12 * s, 0.10 * s);
        ok(deep <= 0.016 * s, `${label}: cloth ${(deep * 1000).toFixed(1)} mm into the seat`);
      }
    }
    const poses = ['stand', 'stride', 'step', 'seat', 'stride', 'step'].map((k, i) => poseOf(figure, k, 0.5 + 0.1 * i));
    const run = (order) => { const out = []; for (const i of order) { figure.applyPose(poses[i]); out[i] = digest(figure); } return out.join(); };
    const forward = run([0, 1, 2, 3, 4, 5]);
    ok(forward === run([5, 4, 3, 2, 1, 0]) && forward === run([3, 0, 5, 1, 4, 2]), `${label}: same geometry in any order`);
  }
}

// The rear leg passes through its whole swing without catching the hem.
for (const body of BODIES) {
  const { figure } = build(body, { coat: 'overcoat' });
  for (let i = 0; i <= 12; i++) {
    figure.applyPose(poseOf(figure, 'swing', i / 12));
    const edge = hemShape(figure);
    ok(edge.turn < 55 && edge.fold < 40, `${body.height} m overcoat, swing ${i}/12: hem turns ${edge.turn.toFixed(0)}, folds ${edge.fold.toFixed(0)} degrees`);
  }
}

// Arms from straight to folded, low and high: the sleeve stays one closed tube round the elbow.
for (const body of BODIES) {
  const { stage, figure } = build(body, { coat: 'overcoat' });
  const s = figure.scale;
  ok(sleevesOf(figure).length === 2, `${body.height} m: two sleeves`);
  for (const [x, y, z] of [[0.24, 0.62, 0.05], [0.26, 1.02, 0.42], [0.12, 1.30, 0.20], [0.10, 1.12, 0.14], [0.34, 1.85, 0.10], [0.70, 1.40, 0.05]]) {
    const pose = poseOf(figure, 'stand');
    for (const i of [0, 1]) pose.hands[i].pos = [(i ? x : -x) * s, y * s, z * s];
    figure.applyPose(pose);
    stage.updateMatrixWorld(true);
    const label = `${body.height} m, hand at ${x} ${y} ${z}`;
    const audit = auditManifolds(stage);
    ok(audit.ok, `${label}: closed sleeves (${(audit.open || []).length} open, ${(audit.inverted || []).length} inverted)`);
    ok(sleeveSlack(figure) < 0.075, `${label}: sleeve follows shoulder and elbow (${sleeveSlack(figure).toFixed(3)})`);
    // The rig's neck band stands 9 mm off the neck and the cloth lies over it.
    ok(collarGap(figure) < 0.017, `${label}: collar closes on the neck (${collarGap(figure).toFixed(3)})`);
  }
}

// Elbows and knees from straight to sharply bent: the crook closes like a fold.
let crooks = 0;
let sharpest = 0;
for (const body of BODIES) {
  const { figure } = build(body, { coat: 'shirt' });
  const s = figure.scale;
  const hands = [[0.20, 0.70, 0.05], [0.20, 0.95, 0.35], [0.20, 1.15, 0.30], [0.20, 1.30, 0.20], [0.20, 1.40, 0.14], [0.10, 1.12, 0.14]];
  for (const pose of [...hands.map(([x, y, z]) => { const p = poseOf(figure, 'stand'); for (const i of [0, 1]) p.hands[i].pos = [(i ? x : -x) * s, y * s, z * s]; return p; }), ...KINDS.map((kind) => poseOf(figure, kind))]) {
    figure.applyPose(pose);
    const crook = crookOf(figure);
    ok(crook.across < 0.001, `${body.height} m, ${crook.bend.toFixed(0)} degrees: the halves cross by ${(crook.across * 1000).toFixed(1)} mm`);
    ok(crook.inward === 0, `${body.height} m, ${crook.bend.toFixed(0)} degrees: ${crook.inward} points are shaded from within`);
    crooks += crook.seen;
    sharpest = Math.max(sharpest, crook.bend);
  }
}
ok(crooks > 100000 && sharpest > 140, `only ${crooks} points up to ${sharpest.toFixed(0)} degrees`);

// Follow-through moves the hem back and never forward onto the legs.
{
  const { figure } = build(BODIES[1], { coat: 'overcoat' });
  const back = () => { let z = Infinity; const p = cloth(figure).geometry.attributes.position; for (let k = 0; k < 49; k++) z = Math.min(z, p.getZ(k)); return z; };
  figure.applyPose(poseOf(figure, 'stand'));
  const still = back();
  figure.applyPose({ ...poseOf(figure, 'stand'), garmentLag: { trailPitch: 0.3, lateralWhip: 0 } });
  // It leans the whole cloth back instead of blowing out its rear, so the hem moves less than the old shell's.
  ok(back() < still - 0.02, 'garmentLag trails the hem');
}

// One-piece cloth is the default; `garments: 'panels'` matches its portable 200-pose fingerprint; bad input is refused.
// Weighted-sum reference via `tests/portable.mjs` over 200 poses x 4,606,000 world vertices (13,818,000 numbers):
// tolerates last-bit V8/libm differences across Node 22/25 and arm64/x64 (1e-8) while catching any 1e-5 shift.
const PANELS_200 = { count: 13818000, exact: '15953f484a424706', sums: [3049199.1935824626, 3048664.973703518, 3049880.707241448] };
const PANEL_KEYS = ['tailL', 'tailR', 'coatFrontL', 'coatFrontR', 'apronFront', 'apronLeft', 'apronRight'];
const HAND_NAMES = Object.keys(C.HAND_PRESETS);
function explicit200Poses(figure) {
  const s = figure.scale;
  const poses = [];
  for (let i = 0; i < 200; i++) {
    const u = i / 199;
    const phase = (i / 25) * Math.PI * 2;
    const mode = i % 4;
    const sit = mode === 1 ? 0.5 - 0.5 * Math.cos(phase) : 0;
    const stride = mode === 0 ? Math.sin(phase) : mode === 2 ? Math.cos(phase) * 0.7 : 0;
    const stepUp = mode === 2 ? Math.max(0, Math.sin(phase)) * 0.17 * s : 0;
    const bend = mode === 3 ? 0.35 * (0.5 - 0.5 * Math.cos(phase)) : 0;
    const yaw = (i % 7 - 3) * 0.18;
    const hipY = (0.944 - 0.04 * Math.abs(stride) - 0.38 * sit - 0.08 * bend) * s;
    const pose = {
      root: { x: 0.15 * Math.sin(u * 6), y: 0, z: 0.2 * Math.cos(u * 4), yaw },
      hips: { dx: 0.02 * Math.sin(phase) * s, dy: hipY, dz: (-0.06 * sit - 0.05 * bend) * s, pitch: 0.28 * bend + 0.12 * sit, yaw: 0.09 * stride, roll: 0.04 * Math.cos(phase) },
      spine: { pitch: 0.42 * bend + 0.08 * sit, yaw: 0.14 * Math.sin(phase * 0.5), roll: 0.05 * Math.sin(phase) },
      head: { pitch: 0.12 * Math.sin(phase), yaw: 0.25 * Math.cos(phase * 0.5), roll: 0.06 * Math.sin(phase * 0.5) },
      chestLift: 0.004 * Math.sin(phase),
      shoulderBreath: 0.002 * Math.cos(phase),
      garmentLag: { trailPitch: 0.16 * Math.abs(stride) + 0.05 * Math.sin(phase), lateralWhip: 0.08 * Math.cos(phase) },
      feet: [
        { pos: [(-0.098 - 0.01 * sit) * s, Math.max(0, -stride) * 0.04 * s, (0.28 * stride + 0.22 * sit) * s], yaw: 0.04 * stride, pitch: Math.max(0, -stride) * 0.35, toeBend: Math.max(0, -stride) * 0.3, planted: stride >= 0 },
        { pos: [(0.098 + 0.01 * sit) * s, stepUp + Math.max(0, stride) * 0.04 * s, (-0.26 * stride + 0.22 * sit + (mode === 2 ? 0.24 : 0) * s)], yaw: -0.04 * stride, pitch: Math.max(0, stride) * 0.35, toeBend: Math.max(0, stride) * 0.3, planted: stride <= 0 && stepUp === 0 },
      ],
      hands: [
        { pos: [(-0.22 - 0.05 * Math.sin(phase)) * s, (0.78 + 0.28 * bend + 0.12 * Math.cos(phase)) * s, (0.08 - 0.16 * stride + 0.28 * sit + 0.30 * bend) * s], swivel: -0.72 + 0.25 * Math.sin(phase), roll: 0.2 * Math.cos(phase), shape: HAND_NAMES[i % HAND_NAMES.length] },
        { pos: [(0.22 + 0.05 * Math.cos(phase)) * s, (0.78 + 0.20 * sit + 0.12 * Math.sin(phase)) * s, (0.08 + 0.16 * stride + 0.28 * sit + 0.22 * bend) * s], swivel: -0.72 - 0.25 * Math.cos(phase), roll: -0.2 * Math.sin(phase), shape: HAND_NAMES[(i + 3) % HAND_NAMES.length] },
      ],
    };
    const sn = Math.sin(yaw);
    const cs = Math.cos(yaw);
    for (const part of [...pose.feet, ...pose.hands]) {
      const [lx, ly, lz] = part.pos;
      part.pos = [pose.root.x + lx * cs + lz * sn, pose.root.y + ly, pose.root.z - lx * sn + lz * cs];
    }
    poses.push(pose);
  }
  return poses;
}
function meshFingerprint(figure, stage, poses) {
  const seen = createFingerprint();
  const v = new T.Vector3();
  for (const pose of poses) {
    figure.applyPose(pose);
    stage.updateMatrixWorld(true);
    figure.root.traverse((o) => {
      if (!o.isMesh) return;
      for (let q = o; q; q = q.parent) if (!q.visible) return;
      const pos = o.geometry.attributes.position;
      seen.add(o.name);
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld);
        seen.add(v.x, v.y, v.z);
      }
    });
  }
  return seen.result();
}
function visibleMeshesMatching(figure, re) {
  const out = [];
  figure.root.traverse((o) => {
    if (!o.isMesh) return;
    for (let q = o; q; q = q.parent) if (!q.visible) return;
    if (re.test(o.name)) out.push(o);
  });
  return out;
}
function trisOfMesh(mesh) {
  const v = new T.Vector3();
  const pos = mesh.geometry.attributes.position;
  const idx = mesh.geometry.index;
  const n = idx ? idx.count : pos.count;
  const out = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    v.fromBufferAttribute(pos, idx ? idx.getX(i) : i).applyMatrix4(mesh.matrixWorld);
    out[i * 3] = v.x;
    out[i * 3 + 1] = v.y;
    out[i * 3 + 2] = v.z;
  }
  return out;
}
function assertPanelsNull(figure, label) {
  assert.deepEqual(Object.keys(figure.panels).sort(), [...PANEL_KEYS].sort(), `${label}: panel keys preserved`);
  checks++;
  ok(Object.values(figure.panels).every((v) => v === null), `${label}: figure.panels holds only plain nulls`);
  ok(Object.entries(figure.panels).length === PANEL_KEYS.length, `${label}: Object.entries(figure.panels) succeeds`);
  const copy = { ...figure.panels };
  ok(copy.apronFront === null && JSON.stringify(figure.panels).includes('"apronFront":null'), `${label}: spread & JSON.stringify succeed`);
}
function minWallGap(figure) {
  let best = Infinity;
  for (const part of figure.garments.parts) {
    if (!/\.(garment|apron)$/.test(part.name)) continue;
    const pos = part.geometry.attributes.position;
    const half = pos.count / 2;
    for (let i = 0; i < half; i++) {
      const d = Math.hypot(pos.getX(i) - pos.getX(i + half), pos.getY(i) - pos.getY(i + half), pos.getZ(i) - pos.getZ(i + half)) * figure.scale;
      if (d < best) best = d;
    }
  }
  return best;
}
{
  const K = createAtelier(createTheme('night_study'));
  const stDefault = new T.Group();
  const stCont = new T.Group();
  const stPanels = new T.Group();
  const opts = { name: 'DigestFig', coat: 'overcoat', apron: true, height: 1.72, collar: 'lapel', glasses: true, hat: 'fedora' };
  const figDefault = C.createFigure(K, stDefault, opts);
  const figCont = C.createFigure(K, stCont, { ...opts, garments: 'continuous' });
  const figPanels = C.createFigure(K, stPanels, { ...opts, garments: 'panels' });
  ok(Boolean(figDefault.garments), 'default figure wears one-piece cloth');
  assertPanelsNull(figDefault, 'default figure');
  assertPanelsNull(figCont, 'explicit continuous figure');
  ok(!figPanels.garments && figPanels.panels.tailL && figPanels.panels.apronFront, 'garments: panels keeps the simple panel construction');
  const poses200 = explicit200Poses(figPanels);
  assertFingerprint(meshFingerprint(figPanels, stPanels, poses200), PANELS_200, 'garments: panels 200-pose fingerprint');
  checks++;
  assert.deepEqual(meshFingerprint(figDefault, stDefault, poses200.slice(0, 20)), meshFingerprint(figCont, stCont, poses200.slice(0, 20)));
  checks++;

  // Simple panel figures emit BUILT_OF_PIECES in auditBodies() warnings.
  {
    const pStand = figPanels.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    const panelRep = V.auditBodies({ root: stPanels, figures: [figPanels], evalFrame: () => figPanels.applyPose(pStand), frames: [0], fps: 60, stage: 'quick', things: false });
    const pieceWarn = panelRep.warnings.find((w) => w.code === 'BUILT_OF_PIECES' && w.id === figPanels.name);
    ok(Boolean(pieceWarn) && /one-piece|continuous/i.test(pieceWarn.message), 'garments: panels emits BUILT_OF_PIECES warning in auditBodies()');
  }

  // Three bodies, five cuts, standing, sitting, and on stairs with the default (no garments option):
  // checks expected garment/apron/lapel/button parts (M4/M5), closed manifolds, and body gate (0 PART_UNKNOWN, 0 BUILT_OF_PIECES).
  for (const body of BODIES) {
    for (const cut of CUTS) {
      const stage = new T.Group();
      const fig = C.createFigure(K, stage, { name: 'DefaultCut', ...body, ...cut });
      const label = `default ${body.height} m ${cut.coat}${cut.apron ? ` apron=${cut.apron}` : ''}`;
      ok(Boolean(fig.garments), `${label}: dressed in one piece`);
      ok(fig.panels.apronFront === null, `${label}: figure.panels holds plain nulls`);

      const expectLapels = cut.coat === 'jacket' || cut.coat === 'overcoat' || cut.collar === 'lapel' ? 2 : 0;
      const expectButtons = C.GARMENT_CUTS[cut.coat].buttons;
      const expectApron = cut.apron ? 1 : 0;
      const expectStraps = cut.apron && cut.apron !== 'waist' ? 2 : 0;
      ok(visibleMeshesMatching(fig, /\.garment$/).length === 1, `${label}: has .garment`);
      ok(visibleMeshesMatching(fig, /\.sleeve$/).length === 2, `${label}: has 2 .sleeve tubes`);
      ok(visibleMeshesMatching(fig, /\.trouser$/).length === 2, `${label}: has 2 .trouser tubes`);
      ok(visibleMeshesMatching(fig, /\.apron$/).length === expectApron, `${label}: expected ${expectApron} .apron`);
      ok(visibleMeshesMatching(fig, /\.apronTie$/).length === expectApron, `${label}: expected ${expectApron} .apronTie`);
      ok(visibleMeshesMatching(fig, /\.apronStrap$/).length === expectStraps, `${label}: expected ${expectStraps} .apronStrap`);
      ok(visibleMeshesMatching(fig, /\.lapelCloth$/).length === expectLapels, `${label}: expected ${expectLapels} .lapelCloth`);
      const btnCount = visibleMeshesMatching(fig, /\.button$/).length;
      ok(expectButtons ? btnCount >= 4 : btnCount === 0, `${label}: buttons=${btnCount} (expected ${expectButtons ? '>=4' : '0'})`);

      const climb = C.planStairClimb(fig, { base: [0, 0, 0], yaw: 0, rise: 0.17, run: 0.29, steps: 3, startFrame: 0, endFrame: 60 });
      const triPoses = [['stand', poseOf(fig, 'stand')], ['seat', poseOf(fig, 'seat')], ['stairs', climb.pose(30)]];
      for (const [poseName, pose] of triPoses) {
        fig.applyPose(pose);
        stage.updateMatrixWorld(true);
        const audit = auditManifolds(stage);
        ok(audit.ok, `${label} ${poseName}: closed manifold`);
      }
      const gateRep = V.auditBodies({
        root: stage,
        figures: [fig],
        evalFrame: (f) => fig.applyPose(triPoses[f][1]),
        start: 0,
        end: triPoses.length - 1,
        fps: 60,
        stage: 'quick',
        things: false,
      });
      const unknownParts = gateRep.violations.filter((v) => v.code === 'PART_UNKNOWN');
      const pieceWarns = gateRep.warnings.filter((w) => w.code === 'BUILT_OF_PIECES');
      ok(gateRep.checked.parts >= 15 && unknownParts.length === 0 && pieceWarns.length === 0, `${label}: body gate maps all parts (parts=${gateRep.checked.parts}, unknown=${unknownParts.length}, pieceWarns=${pieceWarns.length})`);
    }
  }

  // Quickstart StudyChair + six named regression seats + three more seats: both measured
  // and plain (`seatFloor`) sit-stand poses remain watertight manifolds with inner/outer wall gap >= 0.5 mm.
  {
    const seatCases = [
      ['chair.savonarola', (st) => L.createSeating(K, st, 'chair.savonarola', {}), 1.72, [0, 0.15, 0.35]],
      ['chair.glastonbury', (st) => L.createSeating(K, st, 'chair.glastonbury', {}), 1.88, [0, 0.35]],
      ['chair.task_mesh', (st) => L.createSeating(K, st, 'chair.task_mesh', {}), 1.72, [0, 0.05, 0.35]],
      ['sofa.panelled_settle', (st) => L.createSeating(K, st, 'sofa.panelled_settle', {}), 1.88, [0, 0.15, 0.35]],
      ['sofa.camelback_settee', (st) => L.createSeating(K, st, 'sofa.camelback_settee', {}), 2.05, [0, 0.15, 0.35]],
      ['sofa.caned_daybed', (st) => L.createSeating(K, st, 'sofa.caned_daybed', {}), 1.72, [0, 0.30, 0.35]],
      ['StudyChair', (st) => L.FURNITURE_CATALOG.createStudyChair(K, st, { name: 'StudyChair' }), 1.72, [0, 0.35, 0.40, 0.50, 1.0]],
      ['Armchair', (st) => L.FURNITURE_CATALOG.createArmchair(K, st, { name: 'Armchair' }), 1.88, [0, 0.25, 0.35]],
      ['ParkBench', (st) => L.createParkBench(K, st, { name: 'ParkBench' }), 1.40, [0, 0.20, 0.35]],
      ['chair.klismos', (st) => L.createSeating(K, st, 'chair.klismos', {}), 1.56, [0, 0.25, 0.35]],
    ];
    for (const [seatId, makeSeat, height, us] of seatCases) {
      const scStage = new T.Group();
      const seatObj = makeSeat(scStage);
      const fig = C.createFigure(K, scStage, { name: 'Sitter', coat: 'overcoat', apron: seatId === 'chair.glastonbury', height });
      scStage.updateMatrixWorld(true);
      const measured = C.seatSpecOf(fig, seatObj);
      const plain = { x: measured.x, y: measured.y, z: measured.z, yaw: measured.yaw, floorY: measured.floorY };
      for (const u of us) {
        for (const [mode, seat] of [['measured', measured], ['plain', plain]]) {
          fig.applyPose(C.poseSitStand(fig, { seat, u }));
          scStage.updateMatrixWorld(true);
          const audit = auditManifolds(seatId === 'StudyChair' && mode === 'measured' ? scStage : fig.root);
          ok(audit.ok, `${seatId} (${mode}) h=${height} u=${u}: closed manifold (${JSON.stringify(audit.open)})`);
          const wallGap = minWallGap(fig);
          ok(wallGap >= 0.0005, `${seatId} (${mode}) h=${height} u=${u}: inner/outer wall gap ${(wallGap * 1000).toFixed(3)} mm >= 0.5 mm`);
        }
      }
    }
  }

  // `collar: 'lapel'` on `shirt` and `waistcoat` builds two watertight `.lapelCloth` meshes on the default.
  for (const coat of ['shirt', 'waistcoat']) {
    const lStage = new T.Group();
    const fig = C.createFigure(K, lStage, { name: `Lapel_${coat}`, coat, collar: 'lapel' });
    fig.applyPose(fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }));
    lStage.updateMatrixWorld(true);
    ok(visibleMeshesMatching(fig, /\.lapelCloth$/).length === 2, `${coat} + collar: 'lapel' builds 2 .lapelCloth meshes`);
    ok(auditManifolds(lStage).ok, `${coat} + collar: 'lapel' is a closed manifold`);
  }

  // Buttoned coats & lapels with bib or waist apron: apron lies outside placket, lapels, and buttons with 0 intersections,
  // and tapers back flush where there are no buttons (no waist shelf on waist aprons, snug hem below lowest button).
  const frontZBand = (mesh, yWorld, tol, innerWall) => {
    const v = new T.Vector3();
    const pos = mesh.geometry.attributes.position;
    const start = innerWall ? pos.count / 2 : 0;
    const end = innerWall ? pos.count : pos.count / 2;
    let best = -Infinity;
    for (let i = start; i < end; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      if (Math.abs(v.x) < 0.025 && Math.abs(v.y - yWorld) < tol && v.z > best) best = v.z;
    }
    return best;
  };
  for (const cfg of [
    { coat: 'waistcoat', apron: true },
    { coat: 'waistcoat', apron: 'waist' },
    { coat: 'waistcoat', collar: 'lapel', apron: true },
    { coat: 'waistcoat', collar: 'lapel', apron: 'waist' },
    { coat: 'shirt', collar: 'lapel', apron: true },
    { coat: 'jacket', apron: true },
    { coat: 'jacket', apron: 'waist' },
    { coat: 'overcoat', apron: true },
    { coat: 'overcoat', apron: 'waist' },
  ]) {
    const caStage = new T.Group();
    const fig = C.createFigure(K, caStage, { name: 'CoatApronDefault', height: 1.72, ...cfg });
    const w = C.planWalk(fig, { waypoints: [[0, 0], [0, 2.4]], startFrame: 0, endFrame: 120 });
    const poses = [['stand', poseOf(fig, 'stand')], ['walk30', w.pose(30)], ['walk60', w.pose(60)], ['bend', poseOf(fig, 'bend')]];
    let hits = 0;
    for (const [poseName, p] of poses) {
      fig.applyPose(p);
      caStage.updateMatrixWorld(true);
      const apronParts = visibleMeshesMatching(fig, /\.apron(Tie|Strap)?$/);
      const underParts = visibleMeshesMatching(fig, /\.(garment|lapelCloth|button)$/);
      for (const a of apronParts) {
        const at = trisOfMesh(a);
        for (const u of underParts) hits += V.countTriangleIntersections(trisOfMesh(u), at, 1);
      }
      if (poseName === 'stand') {
        const hy = fig.hips.getWorldPosition(new T.Vector3()).y;
        const gMesh = visibleMeshesMatching(fig, /\.garment$/)[0];
        const aMesh = visibleMeshesMatching(fig, /\.apron$/)[0];
        const tMesh = visibleMeshesMatching(fig, /\.apronTie$/)[0];
        if (cfg.apron === 'waist' && (cfg.coat !== 'waistcoat' || cfg.collar === 'lapel')) {
          const tieGap = frontZBand(tMesh, hy + 0.117, 0.005, true) - frontZBand(gMesh, hy + 0.117, 0.012, false);
          const waistGap = frontZBand(aMesh, hy + 0.117, 0.006, true) - frontZBand(gMesh, hy + 0.117, 0.012, false);
          ok(tieGap <= 0.005 && waistGap <= 0.004, `${cfg.coat}${cfg.collar ? `+${cfg.collar}` : ''} waist apron has no waist shelf (tie=${(tieGap * 1000).toFixed(1)} mm, apron=${(waistGap * 1000).toFixed(1)} mm)`);
        }
        if (cfg.coat === 'waistcoat') {
          const hipGap = frontZBand(aMesh, hy - 0.04, 0.012, true) - frontZBand(gMesh, hy - 0.04, 0.012, false);
          ok(hipGap <= 0.004, `${cfg.coat} apron=${cfg.apron} sits snug below lowest button (hip=${(hipGap * 1000).toFixed(1)} mm)`);
        }
        if (cfg.coat === 'overcoat') {
          const hemGap = frontZBand(aMesh, hy - 0.34, 0.012, true) - frontZBand(gMesh, hy - 0.34, 0.012, false);
          ok(hemGap <= 0.004, `overcoat apron=${cfg.apron} sits snug at lower hem (hem=${(hemGap * 1000).toFixed(1)} mm)`);
        }
      }
    }
    ok(hits === 0, `default ${cfg.coat}${cfg.collar ? `+${cfg.collar}` : ''} + apron=${cfg.apron}: apron lies over placket, lapels & buttons (hits=${hits})`);
  }

  // Time of applyPose() for both constructions on a jacket figure, printed for reference.
  const timings = {};
  for (const style of ['panels', 'continuous']) {
    const st = new T.Group();
    const f = C.createFigure(K, st, { name: `Time_${style}`, coat: 'jacket', garments: style });
    const w = C.planWalk(f, { waypoints: [[0, 0], [0, 4]], startFrame: 0 });
    const walkPoses = Array.from({ length: 120 }, (_, i) => C.clonePose(w.pose(i)));
    for (const p of walkPoses) f.applyPose(p);
    const runs = [];
    for (let r = 0; r < 3; r++) {
      const t0 = performance.now();
      for (const p of walkPoses) f.applyPose(p);
      runs.push((performance.now() - t0) / walkPoses.length);
    }
    runs.sort((a, b) => a - b);
    timings[style] = runs[1];
  }
  ok(timings.panels > 0 && timings.continuous > 0, `applyPose timing measured (panels=${timings.panels.toFixed(3)} ms, continuous=${timings.continuous.toFixed(3)} ms)`);
  console.log(`[nengine:clothing] applyPose median (jacket): panels=${timings.panels.toFixed(3)} ms/frame, continuous=${timings.continuous.toFixed(3)} ms/frame`);

  // Helpful errors for upgrading callers: each names what to write.
  assert.throws(
    () => build(BODIES[1], {}, 'knitted'),
    (err) => err instanceof RangeError && /'continuous'/.test(err.message) && /'panels'/.test(err.message),
  ); checks++;
  for (const style of ['continuous', 'panels']) {
    assert.throws(
      () => build(BODIES[1], { coat: 'cloak' }, style),
      (err) => err instanceof RangeError && /'shirt'/.test(err.message) && /'waistcoat'/.test(err.message) && /'jacket'/.test(err.message) && /'overcoat'/.test(err.message),
    ); checks++;
  }
  const dressed = build(BODIES[1], { coat: 'shirt' });
  assert.throws(
    () => C.dressFigure(K, dressed.figure, { top: { material: K.mat('#D8CFC0') } }),
    (err) => err instanceof Error && /already dressed/.test(err.message) && /garments:\s*'panels'/.test(err.message),
  ); checks++;
  assert.throws(
    () => C.dressFigure(K, figPanels, { top: {} }),
    (err) => err instanceof TypeError && /top\.material/.test(err.message),
  ); checks++;
  assert.throws(
    () => C.dressFigure(K, figPanels, { top: { material: K.mat('#D8CFC0') }, apron: { material: null } }),
    (err) => err instanceof TypeError && /apron\.material/.test(err.message),
  ); checks++;
}

// Negative controls.
{
  const { stage, figure } = build(BODIES[1], { coat: 'overcoat' });
  figure.applyPose(poseOf(figure, 'stand'));
  stage.updateMatrixWorld(true);
  const p = cloth(figure).geometry.attributes.position;
  for (let k = 0; k < p.count; k++) if (p.getY(k) < figure.hips.position.y) p.setX(k, p.getX(k) * 0.45);
  ok(legsInside(figure, -0.40).bad > 0, 'control: legs through a shrunken skirt are caught');
  figure.applyPose(poseOf(figure, 'stand'));
  for (let k = 0; k < 49; k++) p.setY(k, p.getY(k) - 0.2);
  ok(longestEdge(figure) > 0.10, 'control: a torn ring is caught');
  figure.applyPose(poseOf(figure, 'stand'));
  for (let k = p.count / 2 - 49; k < p.count / 2; k++) p.setX(k, p.getX(k) * 1.4);
  ok(collarGap(figure) > 0.017, 'control: an open collar is caught');
  const sleeve = sleevesOf(figure)[0].geometry.attributes.position;
  for (let k = 0; k < sleeve.count; k++) sleeve.setX(k, sleeve.getX(k) - 0.3);
  ok(sleeveSlack(figure) > 0.075, 'control: a sleeve beside its arm is caught');
  // Upper sleeve pushed 8 mm down the arm, into the lower one
  const bent = poseOf(figure, 'stand');
  for (const i of [0, 1]) bent.hands[i].pos = [i ? 0.2 : -0.2, 1.2, 0.3];
  figure.applyPose(bent);
  ok(crookOf(figure).across < 0.001, 'clean before the fault');
  const { shoulder, joint, end } = figure.arms[0];
  const down = joint.position.clone().sub(shoulder.position).normalize().add(end.position.clone().sub(joint.position).normalize()).normalize();
  for (let k = 0; k < sleeve.count; k++) sleeve.setXYZ(k, sleeve.getX(k) + 0.008 * down.x, sleeve.getY(k) + 0.008 * down.y, sleeve.getZ(k) + 0.008 * down.z);
  ok(crookOf(figure).across > 0.005, 'control: halves of a sleeve that cross are caught');
  // The fault this gate was written for: in mid-swing the hem over the calf is pushed off it, point by point.
  figure.applyPose(poseOf(figure, 'swing', 0.4));
  ok(hemShape(figure).fold < 40, 'swing pose is smooth before it is tampered with');
  const calf = figure.legs[0].end.getWorldPosition(new T.Vector3()).applyMatrix4(cloth(figure).matrixWorld.clone().invert());
  let nearest = 0;
  for (let k = 1; k < 48; k++) if (new T.Vector3().fromBufferAttribute(p, k).distanceTo(calf) < new T.Vector3().fromBufferAttribute(p, nearest).distanceTo(calf)) nearest = k;
  p.setZ(nearest, p.getZ(nearest) - 0.05);
  p.setY(nearest, p.getY(nearest) + 0.04);
  ok(hemShape(figure).fold > 40 || hemShape(figure).turn > 55, 'control: a flap at the hem is caught');
}

// restClothes: single, list, map, plain figures, return value, error cleanup, nesting, exact final drape.
{
  const { figure: a } = build(BODIES[0], { coat: 'shirt' });
  const { figure: b } = build(BODIES[1], { coat: 'jacket' });
  const { figure: c } = build(BODIES[2], { coat: 'overcoat' });
  const { figure: plain } = build(BODIES[1], { coat: 'shirt' }, 'panels');
  const snapshot = (fig) => fig.garments.parts.map((part) => Float32Array.from(part.geometry.attributes.position.array));
  const version = (fig) => fig.garments.parts[0].geometry.attributes.position.version;

  // Single figure, list, map, and plain figure without garments.
  a.applyPose(poseOf(a, 'stand'));
  b.applyPose(poseOf(b, 'stand'));
  const vA0 = version(a);
  const vB0 = version(b);
  const res = restClothes({ A: a, B: b, Plain: plain }, () => {
    a.applyPose(poseOf(a, 'bend'));
    b.applyPose(poseOf(b, 'stride'));
    plain.applyPose(poseOf(plain, 'stride'));
    ok(version(a) === vA0 && version(b) === vB0, 'restClothes suppresses draping inside work');
    a.applyPose(poseOf(a, 'stride'));
    b.applyPose(poseOf(b, 'bend'));
    return 42;
  });
  ok(res === 42, 'restClothes returns work() result');
  ok(version(a) === vA0 + 1 && version(b) === vB0 + 1, 'restClothes drapes each figure once at the end');
  const afterRestA = snapshot(a);
  const afterRestB = snapshot(b);
  a.applyPose(poseOf(a, 'stride'));
  b.applyPose(poseOf(b, 'bend'));
  assert.deepEqual(afterRestA, snapshot(a), 'cloth after restClothes matches posing last frame anew (A)'); checks++;
  assert.deepEqual(afterRestB, snapshot(b), 'cloth after restClothes matches posing last frame anew (B)'); checks++;

  // Single figure form & plain figure alone.
  const vA1 = version(a);
  ok(restClothes(a, () => { a.applyPose(poseOf(a, 'stand')); return 'ok'; }) === 'ok', 'restClothes accepts a single figure');
  ok(version(a) === vA1 + 1, 'single figure drapes once');
  ok(restClothes([plain], () => 'plain') === 'plain', 'figures without continuous cloth pass through');

  // Error inside work still drapes once at the end and propagates the error.
  const vA2 = version(a);
  assert.throws(() => restClothes([a, b], () => {
    a.applyPose(poseOf(a, 'bend'));
    throw new Error('boom');
  }), /boom/); checks++;
  ok(version(a) === vA2 + 1, 'restClothes drapes on thrown error');
  const afterErrA = snapshot(a);
  a.applyPose(poseOf(a, 'bend'));
  assert.deepEqual(afterErrA, snapshot(a), 'cloth after thrown error matches last pose'); checks++;

  // Nested restClothes must not drape an already-resting figure early.
  c.applyPose(poseOf(c, 'stand'));
  const vA3 = version(a);
  const vC0 = version(c);
  restClothes([a, b], () => {
    a.applyPose(poseOf(a, 'stride'));
    restClothes([a, c], () => {
      a.applyPose(poseOf(a, 'bend'));
      c.applyPose(poseOf(c, 'bend'));
      ok(version(a) === vA3 && version(c) === vC0, 'nested restClothes keeps both resting');
    });
    ok(version(a) === vA3, 'outer figure must NOT drape when inner restClothes ends');
    ok(version(c) === vC0 + 1, 'inner-only figure drapes once when inner restClothes ends');
    a.applyPose(poseOf(a, 'stand'));
  });
  ok(version(a) === vA3 + 1, 'outer figure drapes once when outer restClothes ends');

  assert.throws(() => restClothes([a], null), TypeError); checks++;

  // garments.resting is exposed read-only, tracks rest()/restClothes(), and resets on errors.
  ok(Object.keys(a.garments).includes('resting'), 'garments.resting is enumerable');
  ok(a.garments.resting === false, 'garments.resting is false outside restClothes');
  assert.throws(() => { a.garments.resting = true; }, TypeError); checks++;
  assert.throws(() => Object.defineProperty(a.garments, 'resting', { value: true }), TypeError); checks++;
  restClothes(a, () => {
    ok(a.garments.resting === true, 'garments.resting is true inside restClothes');
    assert.throws(() => { a.garments.resting = false; }, TypeError); checks++;
  });
  ok(a.garments.resting === false, 'garments.resting is false after restClothes');
  assert.throws(() => restClothes(a, () => {
    ok(a.garments.resting === true, 'garments.resting is true before throw');
    throw new Error('fail-inside-rest');
  }), /fail-inside-rest/); checks++;
  ok(a.garments.resting === false, 'garments.resting resets to false on throw');

  // restClothes unwraps ES6 Map values and rejects async callbacks / Promises.
  const vAMap = version(a);
  const vBMap = version(b);
  restClothes(new Map([['A', a], ['B', b]]), () => {
    ok(a.garments.resting === true && b.garments.resting === true, 'Map values are rested');
    a.applyPose(poseOf(a, 'bend'));
    b.applyPose(poseOf(b, 'stride'));
    ok(version(a) === vAMap && version(b) === vBMap, 'Map figures do not drape while resting');
  });
  ok(version(a) === vAMap + 1 && version(b) === vBMap + 1, 'Map figures drape once at end');
  // Re-applying an identical pose keeps `position.version` frozen for shadow-map caching.
  const vStill = version(a);
  a.applyPose(poseOf(a, 'bend'));
  ok(version(a) === vStill, 'unchanged pose leaves garment position.version frozen');
  assert.throws(() => restClothes(a, async () => {}), TypeError); checks++;
  assert.throws(() => restClothes(a, () => Promise.resolve(1)), TypeError); checks++;
  assert.throws(() => a.garments.rest(async () => {}), TypeError); checks++;
  assert.throws(() => a.garments.rest(() => Promise.resolve(1)), TypeError); checks++;
}

// assertClothesDraped + every cloth-reading audit refuses resting figures with a clear error.
{
  const K = createAtelier(createTheme('night_study'));
  const stage = new T.Group();
  stage.name = 'RestingCheckStage';
  const ada = C.createFigure(K, stage, {
    name: 'Ada',
    garments: 'continuous',
    coat: 'overcoat',
    footwear: { kind: 'chelsea', color: '#22201F' },
    hands: 'articulated',
  });
  C.dressHair(K, ada, { model: 'sidePart', color: '#4A3A2E', seed: 3 });
  const base = ada.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  const bent = poseOf(ada, 'bend');
  ada.applyPose(base);

  const crate = new T.Mesh(new T.BoxGeometry(0.4, 0.4, 0.4), K.mat('#887766'));
  crate.name = 'Crate';
  crate.position.set(0, 0.9, 0.5);
  stage.add(crate);

  const mirrorGlass = new T.Mesh(new T.PlaneGeometry(0.4, 0.5), K.mat('#CCCCCC'));
  mirrorGlass.name = 'MirrorGlass';
  mirrorGlass.position.set(0, 1.1, -0.6);
  mirrorGlass.userData.nxMirror = { normal: [0, 0, 1], age: 0.2 };
  stage.add(mirrorGlass);

  const handleBox = L.createDoor(K, stage, { name: 'DoorWithHandle', x: 2, z: 0 });

  const signAtlas = S.createSheetAtlas(K, { width: 512 });
  S.createSign(K, stage, { variant: 'tin_board', lines: [{ text: 'OPEN' }], atlas: signAtlas, x: 1.5, y: 2.0 });

  const theme = createTheme('night_study');
  const cam = createStageCamera();
  const shot = { target: [0, 1, 0], azimuth: 0, elevation: 25, halfHeight: 1.6 };
  applyCamSpec(cam, shot, 16 / 9);
  const director = createDirector({
    theme,
    width: 640,
    height: 360,
    worlds: [{
      name: 'w',
      root: stage,
      update: () => { ada.applyPose(base); },
      lighting: () => composeLighting('nightStudyWarmHearth'),
    }],
    segments: [{ world: 'w', start: 0, end: 10, shots: [{ ...ROOM_CAM.hold({ ...shot, distance: 10 }), start: 0, end: 10 }] }],
  });
  director.evaluate(0);

  // Helper works on every target shape when draped, and refuses every target shape when resting.
  assertClothesDraped(ada, 'helper');
  assertClothesDraped([ada], 'helper');
  assertClothesDraped(new Set([ada]), 'helper');
  assertClothesDraped(new Map([['Ada', ada]]), 'helper');
  assertClothesDraped({ Ada: ada }, 'helper');
  assertClothesDraped(stage, 'helper');
  assertClothesDraped(ada.garments.parts[0], 'helper');
  checks += 7;

  const expectRefused = (name, fn) => {
    let err = null;
    try { fn(); } catch (e) { err = e; }
    ok(err instanceof Error, `${name} must throw inside restClothes()`);
    assert.match(err.message, /Ada/, `${name} error must name the resting figure`);
    assert.match(err.message, /resting|restClothes/i, `${name} error must explain resting state`);
    assert.match(err.message, /outside restClothes/i, `${name} error must tell the caller what to do`);
    checks += 3;
  };

  restClothes(ada, () => {
    for (const [label, target] of [
      ['helper(figure)', ada],
      ['helper(array)', [ada]],
      ['helper(Set)', new Set([ada])],
      ['helper(Map)', new Map([['Ada', ada]])],
      ['helper(map)', { Ada: ada }],
      ['helper(stage)', stage],
      ['helper(garmentMesh)', ada.garments.parts[0]],
    ]) {
      expectRefused(label, () => assertClothesDraped(target, label));
    }

    expectRefused('auditOverlaps', () => V.auditOverlaps({ Ada: ada.root, Crate: crate }));
    expectRefused('auditMovingParts', () => V.auditMovingParts(ada.root, { poses: [() => ada.applyPose(base), () => ada.applyPose(bent)] }));
    expectRefused('auditHair', () => V.auditHair(ada, { frames: 1 }));
    expectRefused('auditWornFootwear', () => V.auditWornFootwear(ada, { frames: 1 }));
    expectRefused('auditAppearances', () => V.auditAppearances({ root: stage, camera: cam, evalFrame: () => {}, frames: [0, 1], width: 320, height: 180, watch: { Ada: ada.root } }));
    expectRefused('findHidden', () => V.findHidden({ root: stage, camera: cam, evalFrame: () => {}, frames: [0, 1], width: 320, height: 180, watch: { Ada: ada.root } }, 'Ada'));
    expectRefused('auditFrameSpatial', () => V.auditFrameSpatial(stage, cam));
    expectRefused('auditWorld', () => V.auditWorld(stage, [cam]));
    expectRefused('auditManifolds', () => V.auditManifolds(stage));
    expectRefused('auditManifolds(part)', () => V.auditManifolds(ada.garments.parts[0]));
    expectRefused('auditTransforms', () => V.auditTransforms(stage));
    expectRefused('computeSceneSignature(val)', () => V.computeSceneSignature(stage));
    expectRefused('computeSceneSignature(val, includeDynamicVertices=false)', () => V.computeSceneSignature(stage, { includeDynamicVertices: false }));
    expectRefused('computeSceneSignature(director)', () => computeDirectorSignature(director, 0));
    expectRefused('auditSeekParity', () => V.auditSeekParity(director, [0, 1]));
    expectRefused('auditOutdoorSeekParity', () => auditOutdoorSeekParity(stage, { update: () => {}, evaluateLighting: () => ({}) }, [0]));
    expectRefused('fingerprintScene', () => V.fingerprintScene(() => {}, { root: stage, frames: [0] }));
    expectRefused('auditMirrors', () => V.auditMirrors(stage, { camera: { azimuth: 0, elevation: 25, halfHeight: 1.5 } }));
    expectRefused('auditSignsSeen', () => V.auditSignsSeen(stage, { view: { direction: [0, 0, 1] }, frames: [0] }));
    expectRefused('auditLooseParts', () => V.auditLooseParts(ada.root));
    expectRefused('auditConnections', () => V.auditConnections(stage));
    expectRefused('auditHandleAccess', () => V.auditHandleAccess(handleBox, { around: [ada.root] }));
    expectRefused('auditMounting', () => V.auditMounting(stage));
    expectRefused('auditStreetscape', () => V.auditStreetscape(stage));
    expectRefused('auditClearance', () => V.auditClearance(signAtlas, stage));
    expectRefused('auditVertexColors', () => V.auditVertexColors(stage));
  });
}

console.log(`[nengine:clothing] PASS (${checks} checks, ${BODIES.length} bodies, ${CUTS.length} cuts)`);
