import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { core, characters as C, validation as V } from 'nengine';

function checkTake(K, height, build, yaw, proportions, moving, fps) {
  const scene = K.group(), deck = K.group(scene), lead = K.anchor(scene, 'lead');
  scene.position.set(-4, 1, 3);
  scene.rotation.y = -0.51;
  const figure = C.createFigure(K, deck, { height, build, proportions, hands: 'articulated',
    armPosture: moving ? 'relaxed' : 'standard', upperBody: 'articulated', garments: 'panels' });
  const x = 1.7, y = 0.56, z = -0.4, depart = 1, arrive = moving ? 9 : 8, frames = fps * (arrive - depart);
  const shore = K.V(2.9, 0.57, 0.75).applyAxisAngle(K.V(0, 1, 0), yaw).add(K.V(x, y, z));
  lead.position.copy(shore);
  const plan = C.planFerryLines(K, figure, { x, y, z, yaw, lead: moving ? lead : shore.toArray(), depart, arrive });
  const { line, grips } = plan, { position, normal, uv } = line.geometry.attributes;
  assert.equal(line.parent, deck);
  assert.ok(line.isMesh && line.visible && line.material.map);
  assert.throws(() => plan.apply(NaN), RangeError);
  assert.throws(() => plan.pose(Infinity), RangeError);

  // Read the rendered tube itself, including the material coordinate and
  // ring tangents. Matching the requested pose to its own targets is insufficient.
  let sides = 1;
  while (sides < uv.count && uv.getY(sides) < 1) sides++;
  assert.ok(sides >= 8 && sides < uv.count);
  const stride = sides + 1;
  const points = Array.from({ length: position.count / stride }, () => K.V());
  const here = K.V(), axis = K.V(), other = K.V();
  const lengths = [], marks = [null, null], previous = [null, null], feet = [];
  const samples = new Map(), changes = [];
  let firstCoil, lastCoil, minSag = Infinity, maxSag = 0;
  const snapshot = () => [
    ...[line, figure.hips, figure.head, ...figure.arms.map(a => a.end)].map(o => o.matrixWorld.toArray()),
    ...[position, normal, uv].map(a => a.array.slice()), ...figure.arms.map(a => a.rig.frame.points.slice()),
  ];

  function apply(frame) {
    if (moving) {
      deck.rotation.set(0.022 * Math.sin(frame * 0.05), 0.04, 0.015 * Math.cos(frame * 0.08));
      deck.position.y = 0.066 * Math.cos(frame * 0.03);
      lead.position.x = shore.x + 0.09 * Math.sin(frame * 0.04);
    }
    const t = depart + frame * (arrive - depart) / frames;
    const pose = plan.apply(t);
    scene.updateMatrixWorld(true);
    assert.deepEqual(pose, plan.pose(t));
  }

  const audit = C.auditArmPosture(figure, frame => {
    apply(frame);
    if (frame % fps === 0) samples.set(frame, snapshot());
    let coil = 0;
    for (const [j, p] of points.entries()) {
      p.set(0, 0, 0);
      for (let k = 0; k < sides; k++) {
        here.fromBufferAttribute(position, stride * j + k);
        assert.ok(here.y >= -1e-6, 'Line through the deck');
        p.add(here);
      }
      p.divideScalar(sides);
      lengths[j] = j ? lengths[j - 1] + p.distanceTo(points[j - 1]) : 0;
      if (p.y < grips[0].radius + 1e-5) {
        assert.ok(p.x < -0.46, 'Coil underfoot');
        coil = lengths[j];
      }
      if (j > 1) {
        axis.subVectors(p, points[j - 1]);
        other.subVectors(points[j - 1], points[j - 2]);
        const turn = axis.angleTo(other);
        assert.ok(axis.length() + other.length() > 4 * grips[0].radius * Math.sin(turn / 2), 'Folded line');
      }
    }
    firstCoil ??= coil;
    lastCoil = coil;
    assert.ok(line.localToWorld(here.copy(points.at(-1))).distanceTo(lead.getWorldPosition(other)) < 1e-5);
    const closed = grips.map(g => Number(g.closed)).join('');
    assert.notEqual(closed, '00', 'Both hands released');
    if (changes.at(-1) !== closed) changes.push(closed);
    for (const [hand, g] of grips.entries()) {
      const foot = figure.state.feet[hand], arm = figure.state.hands[hand];
      assert.ok(foot.planted && Math.abs(foot.soleY - y) < 1e-6 && foot.residual < 1e-5);
      feet[hand] ??= foot.contact.clone();
      assert.ok(foot.contact.distanceTo(feet[hand]) < 1e-6, 'Foot slide');
      if (previous[hand]) assert.ok(previous[hand].distanceTo(arm.wrist) * fps < 2.25, 'Wrist jump');
      previous[hand] = arm.wrist.clone();
      if (!moving) assert.ok(C.armDepth(figure, hand, { includeHand: true, signed: true }) <= 0, 'Arm inside coat');

      here.fromArray(g.origin);
      const j = points.findIndex(p => p.distanceToSquared(here) < 1e-10);
      assert.ok(j > 0 && j < points.length - 1, 'No rope at the grip');
      axis.subVectors(points[j + 1], points[j - 1]).normalize();
      const radius = here.fromBufferAttribute(position, j * stride).distanceTo(points[j]);
      assert.ok(Math.abs(radius - g.radius) < 1e-6);
      const anchor = { ...g, radius, origin: points[j].toArray(), y: axis.toArray() };
      const report = V.auditObjectGrip({ figure, hand, anchor, profile: 'wrap' });
      assert.ok(report.gaps.every(gap => gap > -0.001), 'Finger crossed the line while changing hands');
      if (g.closed) {
        assert.ok(report.ok, JSON.stringify(report.violations));
        assert.ok(arm.residual < 1e-5);
        const mark = uv.getX(j * stride);
        marks[hand] ??= { length: lengths[j], mark };
        assert.ok(Math.abs(lengths[j] - marks[hand].length) < 0.0005, 'Line slipped through the closed hand');
        assert.ok(Math.abs(mark - marks[hand].mark) < 0.001, 'Visible strands slid in the palm');
      } else marks[hand] = null;
      if (hand === 1) {
        const tip = points.at(-1), middle = points[j + Math.floor((points.length - j) * 0.6)];
        const fraction = (middle.x - points[j].x) / (tip.x - points[j].x);
        const sag = points[j].y + (tip.y - points[j].y) * fraction - middle.y;
        minSag = Math.min(minSag, sag);
        maxSag = Math.max(maxSag, sag);
      }
    }
  }, 0, frames, { fps });
  assert.ok(audit.ok, JSON.stringify(audit.violations));
  assert.deepEqual(changes, ['01', '11', '10', '11', '01', '11', '10', '11', '01', '11', '10', '11', '01']);
  assert.ok(lastCoil - firstCoil > 0.52, 'Tail did not gather on deck');
  assert.ok(maxSag - minSag > 0.13, 'Standing part did not take up slack');
  const at = s => plan.pose(depart + s * (arrive - depart) / 7);
  assert.ok(at(1).hips.dx - at(1.85).hips.dx > 0.08 && at(1).spine.pitch > at(1.85).spine.pitch + 0.14);
  assert.ok(at(1.85).hands[0].pos[1] > at(1).hands[0].pos[1] + 0.075);
  assert.ok(at(-1).hands[0].hold === 0 && at(8).hands[0].hold === 0);
  for (const frame of [frames, fps, 3 * fps, 0, 5 * fps, 2 * fps, 4 * fps, fps]) {
    apply(frame);
    assert.deepEqual(snapshot(), samples.get(frame));
  }
}

export function runFerryLinesTests() {
  const K = core.createAtelier();
  checkTake(K, 1.57, 0.91, -0.86, 'natural', true, 24);
  checkTake(K, 1.72, 1, 0, 'classic', false, 30);
  checkTake(K, 1.89, 1.12, 1.31, 'classic', true, 60);
  const stage = K.group();
  const figure = C.createFigure(K, stage, { hands: 'articulated', proportions: 'natural', build: 1.15 });
  const mitts = C.createFigure(K, stage, { garments: 'panels' });
  assert.throws(() => C.planFerryLines(K, mitts), /articulated/);
  assert.throws(() => C.planFerryLines(K, figure, { arrive: 0 }), RangeError);
  assert.throws(() => C.planFerryLines(K, figure, { yaw: NaN }), RangeError);
  assert.throws(() => C.planFerryLines(K, figure, { lead: [4, NaN, 2] }), TypeError);
  const original = figure.pose;
  const plan = C.planFerryLines(K, figure);
  assert.equal(figure.pose, original);
  for (const t of [0, 0.6, 1.5, 2.7, 4.1, 5.22, 6.8, 7]) {
    plan.apply(t);
    for (let i = 0; i < 2; i++) assert.ok(C.armDepth(figure, i, { includeHand: true, signed: true }) <= 0);
  }
  plan.apply(1.5);
  plan.line.position.y += 0.08;
  assert.equal(V.auditObjectGrip({ figure, hand: 0, anchor: plan.grips[0], profile: 'wrap' }).ok, false);
  console.log('pass  ferry line grips, slack recovery, grounded stance, moving fairlead and shuffled seeks');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) runFerryLinesTests();
