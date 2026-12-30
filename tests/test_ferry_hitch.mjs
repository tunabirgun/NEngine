import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { core, characters as C, validation as V } from 'nengine';
import * as T from '../src/core/three.js';
import { planFerryHitch } from '../src/characters/ferry_hitch.js';
import { distSegmentSegmentSq } from '../src/validation/geometry.js';

function checkLine(K, plan) {
  const { line, cleat, anchors } = plan, r = anchors.radius;
  const { position, uv } = line.geometry.attributes;
  const stride = position.count / anchors.points.length;
  assert.ok(Number.isInteger(stride) && stride >= 9 && uv.getY(stride - 1) === 1);
  const pts = anchors.points.map(() => K.V()), lengths = [0];
  const probe = K.V(), next = K.V(), last = K.V();
  let initialLength;
  return () => {
    // Reconstruct ring centres from the visible tube, excluding the UV seam.
    for (const [i, p] of pts.entries()) {
      p.set(0, 0, 0);
      for (let j = 0; j < stride - 1; j++) {
        probe.fromBufferAttribute(position, i * stride + j);
        assert.ok(probe.y + cleat.position.y >= -1e-6, 'Line below deck');
        p.add(probe);
      }
      p.divideScalar(stride - 1);
      assert.ok(p.distanceTo(anchors.points[i]) < 1e-6);
      assert.ok(Math.abs(probe.distanceTo(p) - r) < 1e-6);
      if (!i) continue;
      const a = pts[i - 1], ds = a.distanceTo(p);
      lengths[i] = lengths[i - 1] + ds;
      if (i > 1) {
        next.subVectors(p, a);
        last.subVectors(a, pts[i - 2]);
        assert.ok(ds + last.length() > 4 * r * Math.sin(next.angleTo(last) / 2), 'Folded line');
      }
      for (const x of [-0.06, 0.06]) {
        assert.ok(distSegmentSegmentSq(a.x, a.y, a.z, p.x, p.y, p.z,
          x, -0.075, 0, x, 0, 0) >= (0.019 + r) ** 2, 'Line through a post');
      }
      const x = Math.abs(p.x), z = Math.abs(p.z);
      assert.ok(Math.hypot(Math.max(0, x - 0.16), Math.max(0, p.y + 0.075), Math.max(0, z - 0.08)) >= r);
      const rise = Math.max(0, x - 0.098) * 0.21;
      assert.ok(Math.hypot(Math.max(0, x - 0.174), p.y - rise, z) >= 0.02 + r, 'Line through a horn');
      // Exclude the local bend. Distinct turns need a full diameter even
      // when the nearest points fall between the sampled rings.
      for (let k = 1; k < i && lengths[i - 1] - lengths[k] > 0.032; k++) {
        const c = pts[k - 1], b = pts[k];
        if (a.distanceToSquared(b) > (ds + lengths[k] - lengths[k - 1] + 2 * r) ** 2) continue;
        assert.ok(distSegmentSegmentSq(a.x, a.y, a.z, p.x, p.y, p.z,
          c.x, c.y, c.z, b.x, b.y, b.z) >= 4 * r * r, 'Interpenetrating turns');
      }
    }
    initialLength ??= lengths.at(-1);
    assert.ok(Math.abs(lengths.at(-1) - initialLength) < 1e-5, 'Changing line length');
    return pts;
  };
}

// Intersect the upper turns with the vertical plane through the horn bar.
function crossings(points) {
  const hits = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    if ((a.z < 0) === (b.z < 0)) continue;
    const p = a.clone().lerp(b, -a.z / (b.z - a.z));
    if (Math.abs(p.x) < 0.09 && p.y > 0) hits.push({ ...p, slope: (b.z - a.z) / (b.x - a.x) });
  }
  return hits;
}

// Use the evaluated skin and clothing, including the fingers while the
// wrist is changing direction. Grip-centred cylinders alone miss these.
function meshClearance(K, plan, mesh, points) {
  const local = plan.line.matrixWorld.clone().invert().multiply(mesh.matrixWorld);
  const position = mesh.geometry.attributes.position;
  const bounds = new T.Box3(), segment = new T.Line3(), range = new T.Box3();
  const vertices = [], closest = K.V();
  for (let i = 0; i < position.count; i++) {
    const v = K.V().fromBufferAttribute(position, i).applyMatrix4(local);
    bounds.expandByPoint(v);
    vertices.push(v);
  }
  let gap = 0.05;
  for (let j = 1; j < points.length; j++) {
    segment.set(points[j - 1], points[j]);
    range.makeEmpty().expandByPoint(segment.start).expandByPoint(segment.end).expandByScalar(gap);
    if (!range.intersectsBox(bounds)) continue;
    for (const v of vertices) {
      if (!range.containsPoint(v)) continue;
      segment.closestPointToPoint(v, true, closest);
      gap = Math.min(gap, v.distanceTo(closest));
    }
  }
  return gap - plan.anchors.radius;
}

function checkMotion(K, plan, fps) {
  const previous = plan.anchors.points.map(() => K.V());
  const velocity = previous.map(() => K.V()), step = K.V();
  const tip = plan.anchors.end.clone();
  let bend, fold;
  return (pts, frame) => {
    const s = frame / fps;
    assert.ok(pts.at(-1).distanceTo(tip) < 1e-6, 'Free end skated across the deck');
    for (let j = 1; j < pts.length; j++) {
      const p = pts[j];
      step.subVectors(p, previous[j]).multiplyScalar(fps);
      if (frame) assert.ok(step.length() < 1.2, 'Rope jumped');
      if (frame > 1) assert.ok(step.distanceTo(velocity[j]) * fps < 7, 'Rope snapped taut');
      if (frame && p.y < 0.01 - plan.cleat.position.y) assert.ok(step.length() < 0.6, 'Deck slack jerked');
      previous[j].copy(p);
      velocity[j].copy(step);
      // Above the seated crossing, only a hand may support a crest.
      if (s < 7.22 && p.y > 0.06 && p.y > pts[j - 1].y && p.y >= pts[j + 1].y) {
        assert.ok(plan.grips.some(g => g.closed && p.distanceTo(K.V(...g.origin)) < 0.095), 'Unsupported crest');
      }
    }
    // The outside bend stays planted after release. Check the loose fold
    // on the deck separately from the fixed rope tip.
    if (s >= 7.375) {
      let outside = Infinity, near = Infinity;
      for (const p of pts) {
        if (p.y + plan.cleat.position.y > plan.anchors.radius + 1e-5) continue;
        outside = Math.min(outside, p.x);
        near = Math.min(near, p.z);
      }
      bend ??= outside;
      fold ??= near;
      assert.ok(Math.abs(outside - bend) < 0.001, 'Outside bend slid during the release');
      if (s === 8) assert.ok(fold - near > 0.09, 'Slack did not fall into the near fold');
    }
    const { first, second, tail } = plan.anchors;
    if (s >= 3.125 && s <= 3.3) {
      assert.ok(pts[first].y < -0.04, 'First turn suspended after release');
      assert.ok(velocity[second].length() > 0.025, 'Left hand stationary while taking slack');
    }
    if (s >= 6.125 && s <= 6.3) {
      assert.ok(pts[second].y < -0.045, 'Locking turn suspended after release');
      assert.ok(velocity[tail].x < -0.035, 'Right hand stationary while drawing tight');
    }
    if (s >= 3.1 && s < 3.25) {
      const hits = crossings(pts);
      assert.equal(hits.length, 2, 'Second bight formed before the hand turned it');
      assert.ok(hits.every(h => h.y < 0.032), 'Floating bridge across the horn');
      assert.ok(pts.slice(first, second).some(p => p.y < pts[first].y - 0.065), 'First bight did not sag');
    }
    if (s >= 6 && s <= 6.2) {
      assert.ok(pts.slice(second, tail).some(p => p.y < pts[second].y - 0.065), 'Locking bight did not sag');
    }
  };
}

function checkTake(K, options, full) {
  const stage = K.group(), deck = K.group(stage);
  stage.position.set(-1.9, 0.68, -2.5);
  stage.rotation.y = -0.63;
  const figure = C.createFigure(K, deck, { hands: 'articulated', upperBody: 'articulated', garments: 'panels', ...options });
  const original = figure.pose, depart = 1.5, arrive = full ? 9.5 : 11;
  const plan = planFerryHitch(K, figure, { x: 0.86, y: 0.12, z: -1.1, yaw: 1.17, depart, arrive });
  assert.equal(figure.pose, original);
  assert.equal(plan.duration, arrive - depart);
  assert.equal(plan.line, plan.rope);
  assert.ok(plan.line.material.map && plan.cleat.getObjectByName('cleatHorns'));
  assert.throws(() => plan.apply(NaN), RangeError);
  assert.throws(() => plan.pose(Infinity), RangeError);
  assert.deepEqual(plan.pose(-2), plan.pose(depart));
  assert.deepEqual(plan.pose(arrive + 1), plan.pose(arrive));
  const fps = full ? 24 : 8, read = checkLine(K, plan), reference = new Map(), previous = [], feet = [];
  const { first, second, tail } = plan.anchors, { position, normal, uv } = plan.line.geometry.attributes;
  const motion = checkMotion(K, plan, fps), marks = [], stride = position.count / plan.anchors.points.length;
  const snapshot = () => [position.array.slice(), normal.array.slice(), uv.array.slice(),
    ...[figure.hips, figure.head, ...figure.arms.map(a => a.end)].map(o => o.matrixWorld.toArray()),
    ...figure.arms.map(a => a.rig.frame.points.slice())];
  const at = frame => {
    const t = depart + frame / (8 * fps) * plan.duration;
    deck.rotation.set(0.01 * Math.sin(frame / fps), 0.18, 0.025 * Math.cos(frame / fps));
    const pose = plan.apply(t);
    stage.updateMatrixWorld(true);
    assert.deepEqual(plan.pose(t), pose);
  };
  const audit = C.auditArmPosture(figure, frame => {
    at(frame);
    const s = frame / fps, pts = full ? read() : plan.anchors.points;
    motion(pts, frame);
    if (frame % fps === 0) reference.set(frame, snapshot());
    for (const [i, grip] of plan.grips.entries()) {
      const hand = figure.state.hands[i], foot = figure.state.feet[i];
      assert.ok(foot.planted && foot.residual < 1e-5 && hand.residual < 1e-5);
      feet[i] ??= foot.contact.clone();
      assert.ok(foot.contact.distanceTo(feet[i]) < 1e-6);
      if (previous[i]) assert.ok(previous[i].distanceTo(hand.wrist) * fps < 1.2, 'Wrist jump');
      previous[i] = hand.wrist.clone();
      const leg = figure.legs[i];
      for (const mesh of [leg.a, leg.joint, leg.b]) {
        assert.ok(meshClearance(K, plan, mesh, pts) > 0.02, 'Hanging line caught in trousers');
      }
      const arm = figure.arms[i];
      const forearm = arm.end.getWorldPosition(K.V()).sub(arm.joint.getWorldPosition(K.V()));
      const forward = K.V(0, 0, 1).transformDirection(arm.rig.root.matrixWorld);
      assert.ok(forward.angleTo(forearm) < 35 * Math.PI / 180, 'Wrist folded back against the forearm');
      const skin = arm.rig.root.children.find(o => o.isMesh);
      const gap = meshClearance(K, plan, skin, pts);
      assert.ok(gap >= 0, 'Rope inside the hand mesh');
      assert.ok(meshClearance(K, plan, arm.b, pts) > 0.01, 'Rope inside the sleeve');
      if ((!i && s >= 3.125 && s <= 3.8) || (i && s >= 6.1) || s >= 7.5) {
        assert.ok(!grip.closed && gap > 0.025, 'Open hand caught in the rope');
      }
      if (!i && (s <= 2.75 || (s >= 6.91 && s <= 7.22))) {
        assert.ok(grip.closed && !grip.guiding, 'Expected a firm hold while drawing tight');
      }
      if (!grip.closed || grip.guiding) marks[i] = undefined;
      if (!grip.closed) continue;
      assert.ok(gap < 0.002);
      const j = i ? second : s < 3.5 ? first : tail;
      if (!grip.guiding) {
        let length = 0;
        for (let k = 1; k <= j; k++) length += pts[k].distanceTo(pts[k - 1]);
        const mark = uv.getX(j * stride);
        marks[i] ??= { length, mark };
        assert.ok(Math.abs(mark - marks[i].mark) < 0.001, 'Strands slid through a firm grip');
        assert.ok(Math.abs(length - marks[i].length) < 0.0005, 'Changing length to the hand');
      }
      const axis = K.V().subVectors(pts[j + 1], pts[j - 1]).normalize();
      const report = V.auditObjectGrip({ figure, hand: i, anchor: { ...grip, origin: pts[j].toArray(), y: axis.toArray() } });
      assert.ok(report.ok, JSON.stringify(report.violations));
    }
    if (s < 7.22) assert.ok(plan.grips.some(g => g.closed));
    if (s === 0) assert.ok(pts[first].y > 0.14 && pts[second].y > 0.17);
    if (s === 3) assert.ok(pts[first].x < -0.2 && pts[first].y < 0);
    if (s === 4.5) {
      assert.ok(pts[first].x > -0.1 && pts[first].y < -0.03 && pts[second].y > 0.15);
      assert.ok(crossings(pts)[0].y < 0.032 && plan.grips[1].y[1] < -0.3);
    }
    if (s === 6) assert.ok(pts[second].x > 0.2 && pts[second].y < 0);
    if (s === 8) {
      assert.ok(!plan.grips.some(g => g.closed));
      assert.ok(pts[second].x < 0.105 && pts[second].y < -0.03);
      const hits = crossings(pts);
      assert.equal(hits.length, 3);
      const [a, b, c] = hits;
      assert.ok(a.x < b.x && b.x < c.x && a.slope > 0 && c.slope > 0 && b.slope < 0);
      assert.ok(Math.abs(a.slope - c.slope) < 0.08 && Math.abs(a.y - c.y) < 0.002);
      assert.ok(b.y - Math.max(a.y, c.y) > 2 * plan.anchors.radius, 'Missing locking turn');
    }
  }, 0, fps * 8, { fps });
  assert.ok(audit.ok, JSON.stringify(audit.violations));
  for (const s of [8, 2, 4, 0, 7, 3, 1, 6, 5, 2]) {
    at(s * fps);
    assert.deepEqual(snapshot(), reference.get(s * fps));
  }
}

export function runFerryHitchTests() {
  const K = core.createAtelier();
  checkTake(K, { height: 1.72 }, true);
  checkTake(K, { height: 1.57, proportions: 'natural', build: 0.91 }, false);
  checkTake(K, { height: 1.89, build: 1.12 }, false);
  const stage = K.group();
  assert.throws(() => planFerryHitch(K, C.createFigure(K, stage)), /articulated/);
  const figure = C.createFigure(K, stage, { hands: 'articulated' });
  const plan = planFerryHitch(K, figure), fps = 120;
  assert.equal(plan.duration, 8);
  // Check subframes too. Sharp contact transitions can hide between frames.
  const motion = checkMotion(K, plan, fps);
  for (let frame = 0; frame <= fps * plan.duration; frame++) {
    plan.apply(frame / fps);
    motion(plan.anchors.points, frame);
  }
  assert.throws(() => planFerryHitch(K, figure, { arrive: 0 }), RangeError);
  assert.throws(() => planFerryHitch(K, figure, { yaw: NaN }), RangeError);
  console.log('pass  cleat hitch, layered turns, line clearance, articulated grips and shuffled seeks');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) runFerryHitchTests();
