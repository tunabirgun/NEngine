import assert from 'node:assert/strict';
import { core, characters as C, library as L } from 'nengine';
import { auditObjectGrip } from '../src/validation/object_grips.js';

const K = core.createAtelier();
const { Matrix4, Vector3 } = core.THREE;
const make = (stage, height) => C.createFigure(K, stage, {
  height, hands: 'articulated', upperBody: 'articulated', garments: 'panels',
});

// Measure the evaluated digit spheres in prop coordinates, independently
// of the requested hand target or the fit's cached clearance report.
function contacts(person, hand, prop, distance, count = 5) {
  prop.updateWorldMatrix(true, false);
  const rig = person.arms[hand].rig;
  rig.root.updateWorldMatrix(true, false);
  const m = new Matrix4().copy(prop.matrixWorld).invert().multiply(rig.root.matrixWorld);
  const binding = person.state.hands[hand].grip;
  assert.equal(binding?.obj, prop, 'wrong vessel bound');
  const { balls, form, points } = rig.frame;
  const p = new Vector3(), scale = m.getMaxScaleOnAxis();
  const local = (array, i) => {
    p.fromArray(array, i);
    p.x *= -rig.side;
    return p.applyMatrix4(m);
  };
  const gaps = [], joints = [];
  for (let d = 0; d < 5; d++) {
    let gap = Infinity;
    for (let i = d * 64 + form.from[d] * 4; i < (d + 1) * 64; i += 4) {
      gap = Math.min(gap, distance(local(balls, i)) - balls[i + 3] * scale);
    }
    joints.push(local(points, d * 12 + 3).clone());
    gaps.push(gap);
    assert.ok(gap >= -0.001 && (d >= count || gap <= 0.002),
      `${prop.name} hand ${hand} digit ${d} gap ${gap * 1000} mm`);
  }
  if (count === 5) {
    const forward = new Vector3(0, 0, 1).transformDirection(m).setY(0).normalize();
    for (const [d, joint] of joints.entries()) {
      assert.ok(joint.dot(forward) * (d ? 1 : -1) > 0, `digit ${d} on the wrong side`);
    }
  }
  const grip = new Vector3(...(binding.localPoint ?? [0, 0, 0]));
  binding.anchor.localToWorld(grip);
  person.root.parent.worldToLocal(grip);
  assert.ok(grip.distanceTo(person.state.hands[hand].grasp) < 0.0015, 'hand slipped from vessel');
  return gaps;
}

const glassWall = p => Math.max(Math.hypot(p.x, p.z) - 0.035 - p.y * 0.009 / 0.084, -p.y, p.y - 0.084);
for (const [height, hand, yaw] of [[1.56, 1, 0.6], [1.72, 0, 0], [1.88, 0, -1.2]]) {
  const stage = K.group(), person = make(stage, height);
  const base = person.restPose({ x: 0, y: 0, z: 0, yaw });
  person.applyPose(base);
  const snapshot = JSON.stringify(base);
  const glass = L.createTumbler(K, stage);
  const bottle = L.createBottle(K, stage, { variant: hand });
  const radius = L.anchorsOf(bottle).grips[0].radius;
  const drink = u => C.applyDrinkSequence(person, base, { hand, vessel: glass, u });
  const sip = drink(0.56);
  assert.equal(sip.contacts.effectiveHold, 'wrap_body');
  for (const u of [0.25, 0.4, 0.9, 0.915, 0.56]) {
    const r = drink(u);
    assert.equal(r.pose.hands[hand].hold, 1);
    contacts(person, hand, glass, glassWall);
  }
  assert.deepEqual(drink(0.56).pose, sip.pose);
  // A correct wrist target must not hide a displaced glass.
  glass.position.x += 0.025;
  assert.throws(() => contacts(person, hand, glass, glassWall), /gap/);
  assert.equal(drink(1).pose.hands[hand].hold || 0, 0);

  for (const u of [0.18, 0.32, 0.5, 0.74, 0.9]) {
    const pour = C.applyPourDrink(person, base, { hand, sourceVessel: bottle, targetVessel: glass, u });
    assert.equal(pour.pose.hands[hand].hold, 1);
    contacts(person, hand, bottle, p => Math.hypot(p.x, p.z) - radius);
    if (u >= 0.24 && u <= 0.82) contacts(person, 1 - hand, glass, glassWall);
  }
  // A long, vertical handle, offset behind the pitcher body.
  const jug = K.group();
  stage.add(jug);
  L.tagAnchors(jug, { grips: {
    at: [0, 0.105, -0.095], y: [0, 1, 0], z: [0, 0, -1], radius: 0.012, length: 0.12,
    hands: 1, role: 'operate', handPose: 'handle_grip',
  } });
  const pitcher = C.applyPourDrink(person, base, {
    hand, sourcePreset: 'pitcher', sourceVessel: jug, targetVessel: glass, stabilizeMode: 'steady_base', u: 0.5,
  });
  assert.equal(pitcher.contacts.sourceHold, 'handle_loop');
  assert.equal(pitcher.contacts.targetHold, 'base_cupped');
  assert.ok(new Vector3(...pitcher.props.source.gripPos).distanceTo(person.state.hands[hand].grasp) < 0.0015);
  const jugGrip = auditObjectGrip({ figure: person, hand, anchor: L.anchorsOf(jug).grips[0], profile: 'wrap' });
  assert.ok(jugGrip.ok, JSON.stringify(jugGrip.violations));
  contacts(person, 1 - hand, glass, glassWall);
  const rest = C.posePourDrink(person, base, { hand, stabilizeMode: 'rest_table', u: 0.5 });
  assert.equal(rest.pose.hands[1 - hand].hold, 0);

  const spill = u => C.applySpillReaction(person, base, { hand, mode: 'over_tilt', vessel: glass, u });
  assert.equal(spill(0.02).props.vessel.held, false);
  for (const u of [0.18, 0.32, 0.48, 0.69]) {
    assert.ok(spill(u).props.vessel.held);
    contacts(person, hand, glass, glassWall);
  }
  assert.equal(spill(0.86).pose.hands[hand].hold, 0);
  assert.equal(C.poseSpillReaction(person, base, { hand, mode: 'bump_tip', u: 0.18 }).pose.hands[hand].hold, 0);
  for (const mode of ['over_tilt', 'bump_tip']) {
    const at = u => C.poseSpillReaction(person, base, { hand, mode, u }).pose;
    for (const u of [0, 1]) {
      const idle = at(u);
      assert.equal(idle.head.pitch, base.head.pitch);
      assert.equal(idle.spine.pitch, base.spine.pitch);
      assert.ok(new Vector3(...idle.hands[hand].pos).distanceTo(new Vector3(...base.hands[hand].pos)) < 1e-8);
    }
    for (const u of [0.02, 0.16, 0.72, 0.86, 0.999]) {
      const a = at(u - 0.001).hands[hand], b = at(u + 0.001).hands[hand];
      assert.ok(new Vector3(...a.pos).distanceTo(new Vector3(...b.pos)) < 0.005, 'spill hand jumped');
      assert.ok(Math.abs(a.hold - b.hold) < 0.01);
    }
  }

  const set = L.createCoffeeCupAndSaucer(K, stage);
  const cup = set.userData.anchors.cup;
  const ear = cup.children.find(c => c.name.endsWith('.handle'));
  const { radius: loop, tube } = ear.geometry.parameters;
  const handle = p => Math.hypot(Math.hypot(p.x - ear.position.x, p.y - ear.position.y) - loop, p.z) - tube;
  const home = {
    pos: new Vector3(...C.rootPoint(base.root, hand ? 0.15 : -0.15, base.hips.dy + 0.06, 0.36)),
    quat: new core.THREE.Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yaw + (hand ? 0 : Math.PI)),
  };
  for (const u of [0.26, 0.55, 0.81]) {
    C.applyCupSip(person, base, { hand, cup, home, u });
    contacts(person, hand, cup, handle, 2);
  }
  // With the ear across the cup, measure against the rounded body. The
  // grip anchor on the ear cannot describe where the lower fingers land.
  const away = { ...home, quat: new core.THREE.Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), yaw + (hand ? Math.PI : 0)) };
  C.applyCupSip(person, base, { hand, cup, home: away, u: 0.55 });
  const profile = cup.children.find(c => c.name.endsWith('.body')).geometry.parameters.points;
  contacts(person, hand, cup, p => {
    const sample = new core.THREE.Vector2(Math.hypot(p.x, p.z), p.y);
    let distance = Infinity;
    for (let i = 2; i <= 5; i++) {
      const a = profile[i - 1], delta = profile[i].clone().sub(a);
      const t = sample.clone().sub(a).dot(delta) / delta.lengthSq();
      distance = Math.min(distance, a.clone().addScaledVector(delta, Math.max(0, Math.min(1, t))).distanceTo(sample));
    }
    return distance;
  });
  const two = C.applyDrinkSequence(person, base, { hand, preset: 'mug', vessel: cup, saucerHand: true, u: 0.56 });
  contacts(person, hand, cup, handle, 2);
  assert.ok(two.contacts.saucerHand.holding && two.pose.hands[1 - hand].hold === 1);
  const wine = C.poseDrinkSequence(person, base, { hand, preset: 'wine_glass', u: 0.56 });
  assert.equal(wine.contacts.effectiveHold, 'stem_pinch');
  assert.ok(wine.contacts.holdGaps.slice(3).every(g => g > 0.004));

  const partner = make(stage, 1.72);
  const [x, y, z] = C.rootPoint(base.root, 0, 0, 0.9);
  const other = partner.restPose({ x, y, z, yaw: yaw + Math.PI });
  const second = L.createTumbler(K, stage);
  for (const u of [0, 0.24, 0.45, 0.75, 1, 0.45]) {
    C.applyGlassToast(person, partner, base, other, glass, second, u, { handA: hand, handB: 1 - hand });
    contacts(person, hand, glass, glassWall);
    contacts(partner, 1 - hand, second, glassWall);
  }
  assert.equal(JSON.stringify(base), snapshot);
}
console.log('PASS vessel contact, thumb opposition, support, release, replay and displaced glass');
