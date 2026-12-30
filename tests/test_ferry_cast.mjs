import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { core, characters as C, library as L, validation as V } from 'nengine';
import { planFerryCast } from '../src/characters/ferry_cast.js';

function checkCast(K, height, build, yaw, moving) {
  const scene = K.group(), stage = K.group(scene), lead = K.anchor(scene, 'outlet');
  scene.position.set(-3, 0.9, 2);
  scene.rotation.y = 0.34;
  stage.rotation.y = -0.51;
  const figure = C.createFigure(K, stage, { height, build, hands: 'articulated', upperBody: 'articulated',
    proportions: moving ? 'natural' : 'classic', armPosture: moving ? 'relaxed' : 'standard', garments: 'panels' });
  const x = 1.7, y = 0.56, z = -0.4, depart = 1, arrive = moving ? 8 : 7;
  const original = figure.pose;
  const plan = planFerryCast(K, figure, { x, y, z, yaw, depart, arrive, lead: moving ? lead : undefined });
  const { line, grips, duration, rope, bollard } = plan;
  assert.equal(duration, arrive - depart);
  assert.equal(figure.pose, original);
  assert.ok(line.isMesh && line.material.map && line === rope.mesh && line.parent === stage);
  assert.throws(() => plan.pose(NaN), RangeError);
  assert.throws(() => plan.apply(Infinity), RangeError);
  const { position, uv, normal } = line.geometry.attributes;
  let sides = 1;
  while (sides < uv.count && uv.getY(sides) < 1) sides++;
  assert.ok(sides >= 8 && sides < uv.count);
  const stride = sides + 1, rings = Array.from({ length: position.count / stride }, () => K.V());
  const p = K.V(), axis = K.V(), foot = [], wrist = [], marks = [], states = [], snapshots = new Map();
  const fps = 30, frames = duration * fps;
  const snapshot = () => [position.array.slice(), normal.array.slice(), uv.array.slice(),
    rope.splice.matrixWorld.toArray(), ...figure.arms.map(a => a.rig.frame.points.slice())];
  const up = K.V(0, 1, 0);
  function apply(frame) {
    const time = depart + frame / fps;
    lead.position.set(0.32 + 0.07 * Math.sin(time), 0.61 + 0.04 * Math.cos(time), 3.2)
      .applyAxisAngle(up, yaw).add(K.V(x, y, z)).applyQuaternion(stage.quaternion);
    const pose = plan.apply(time);
    scene.updateMatrixWorld(true);
    assert.deepEqual(pose, plan.pose(time));
  }
  let clearance;
  const posture = C.auditArmPosture(figure, frame => {
    apply(frame);
    if (frame % fps === 0) snapshots.set(frame, snapshot());
    const post = line.worldToLocal(bollard.getWorldPosition(K.V()));
    assert.ok(post.distanceTo(K.V(0, 0.258, 0.96)) < 1e-6);
    // Reconstruct each ring from rendered vertices, including the flared
    // foot of the post, where a centreline-only check can miss contact.
    clearance = Infinity;
    for (const [i, ring] of rings.entries()) {
      ring.set(0, 0, 0);
      for (let j = 0; j < sides; j++) {
        p.fromBufferAttribute(position, i * stride + j);
        assert.ok(p.y >= 0 && Number.isFinite(p.x + p.y + p.z));
        ring.add(p);
        if (p.y > 0.448) continue;
        const r = p.y < 0.104 ? 0.137 + 0.75 * (0.104 - p.y)
          : p.y < 0.315 ? 0.137 - (p.y - 0.104) * 0.019 / 0.211 : 0.22;
        clearance = Math.min(clearance, Math.hypot(p.x - post.x, p.z - post.z) - r);
      }
      ring.divideScalar(sides);
    }
    assert.ok(clearance >= 0, 'Eye clips the bollard');
    if (moving) assert.ok(line.localToWorld(p.copy(rings.at(-1))).distanceTo(lead.getWorldPosition(axis)) < 1e-5);
    const state = grips.map(g => Number(g.closed)).join('');
    if (states.at(-1) !== state) states.push(state);
    for (const [i, grip] of grips.entries()) {
      const arm = figure.state.hands[i], leg = figure.state.feet[i];
      foot[i] ??= leg.contact.clone();
      assert.ok(leg.planted && leg.residual < 1e-5 && Math.abs(leg.soleY - y) < 1e-6);
      assert.ok(leg.contact.distanceTo(foot[i]) < 1e-6, 'Foot slide');
      assert.ok(C.armDepth(figure, i, { includeHand: true, signed: true }) <= 0, 'Arm crosses coat');
      if (wrist[i]) assert.ok(wrist[i].distanceTo(arm.wrist) * fps < 2.25, 'Wrist jump');
      wrist[i] = arm.wrist.clone();
      p.fromArray(grip.origin);
      const j = rings.findIndex(point => point.distanceTo(p) < 1e-6);
      assert.ok(j > 0 && j + 1 < rings.length, 'Grip detached from rope');
      const radius = p.fromBufferAttribute(position, j * stride).distanceTo(rings[j]);
      axis.subVectors(rings[j + 1], rings[j - 1]).normalize();
      const anchor = { ...grip, radius, origin: rings[j].toArray(), y: axis.toArray() };
      const report = V.auditObjectGrip({ figure, hand: i, anchor, profile: 'wrap' });
      assert.ok(report.gaps.every(gap => gap > -0.001), 'Finger through the rope');
      if (grip.closed) {
        assert.ok(report.ok && arm.residual < 1e-5, JSON.stringify(report.violations));
        marks[i] ??= uv.getX(j * stride);
        assert.ok(Math.abs(uv.getX(j * stride) - marks[i]) < 0.001, 'Rope slides in the fist');
      }
    }
  }, 0, frames, { fps });
  assert.ok(posture.ok, JSON.stringify(posture.violations));
  assert.deepEqual(states, ['01', '11', '01', '00']);
  assert.ok(clearance < 0.001, 'Wrap stops short of the post');
  assert.deepEqual(V.auditManifolds(line).open, []);
  for (const frame of [frames, fps, 3 * fps, 0, 5 * fps, 2 * fps, 4 * fps]) {
    apply(frame);
    assert.deepEqual(snapshot(), snapshots.get(frame));
  }
  function at(t) {
    plan.apply(depart + duration * t / 6);
    return { tip: rope.splice.position.clone(), crown: K.V(...grips[0].origin).lerp(K.V(...grips[1].origin), 0.5) };
  }
  at(0);
  assert.ok(grips[1].origin[1] - grips[0].origin[1] > 0.14, 'Free side should hang lower');
  const forward = at(1.5), back = at(2.35), lifted = at(3.1), release = at(3.46);
  assert.ok(forward.tip.x - back.tip.x > 0.52 && lifted.crown.z > back.crown.z + 0.15);
  assert.ok(back.tip.y < back.crown.y - 0.2 && lifted.tip.y < lifted.crown.y - 0.1);
  assert.ok(release.tip.y > release.crown.y, 'Far end did not follow through');
  const first = at(3.56).crown.y, second = at(3.66).crown.y;
  assert.ok(Math.abs(release.crown.y - 2 * first + second + 0.0981) < 1e-6, 'Free fall');
  const loose = at(3.9), tight = at(6);
  assert.ok(loose.crown.y < 0.15 && loose.tip.y > loose.crown.y + 0.1);
  assert.ok(tight.tip.z > loose.tip.z + 0.32 && tight.tip.y > tight.crown.y + 0.1);
  assert.deepEqual(plan.pose(arrive + 1), plan.pose(arrive));
  assert.deepEqual(plan.pose(depart - 1), plan.pose(depart));
  at(1.5);
  line.position.y += 0.08;
  assert.equal(V.auditObjectGrip({ figure, hand: 0, anchor: grips[0], profile: 'wrap' }).ok, false);
}

export function runFerryCastTests() {
  const K = core.createAtelier();
  checkCast(K, 1.57, 0.91, -0.86, true);
  checkCast(K, 1.72, 1, 0, false);
  checkCast(K, 1.89, 1.12, 1.31, true);
  const stage = K.group();
  const { deck, bollards } = L.createFerryPier(K, stage, { yaw: 0.72 }).userData.anchors;
  const bollard = bollards[0], { x, z } = bollard.parent.position;
  const figure = C.createFigure(K, deck, { hands: 'articulated' });
  assert.throws(() => planFerryCast(K, C.createFigure(K, deck)), /articulated/);
  assert.throws(() => planFerryCast(K, figure, { arrive: 0 }), RangeError);
  assert.throws(() => planFerryCast(K, figure, { yaw: NaN }), RangeError);
  assert.throws(() => planFerryCast(K, figure, { lead: [4, NaN, 2] }), TypeError);
  assert.throws(() => planFerryCast(K, figure, { bollard: {} }), TypeError);
  const plan = planFerryCast(K, figure, { x, z: z - 0.96, bollard, lead: [x, 0.6, z + 2.5] });
  assert.equal(plan.bollard, bollard);
  plan.apply(6);
  const post = plan.line.worldToLocal(bollard.getWorldPosition(K.V()));
  const points = plan.rope.points;
  let angle = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1].clone().sub(post), b = points[i].clone().sub(post);
    angle += Math.atan2(a.x * b.z - b.x * a.z, a.x * b.x + a.z * b.z);
  }
  assert.ok(Math.abs(Math.abs(angle) - 2 * Math.PI) < 0.03, 'Expected one turn around the post');
  console.log('pass  ferry cast, articulated grips, moving lead, gravity, bollard clearance and seated eye');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) runFerryCastTests();
