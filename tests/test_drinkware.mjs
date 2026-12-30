import assert from 'node:assert/strict';
import { core, characters as C, kinematics as P, library as L, validation as V } from 'nengine';
import { auditObjectGrip } from '../src/validation/object_grips.js';

const K = core.createAtelier(), stage = K.group();
const near = (a, b, eps = 1e-8) => assert.ok(Math.abs(a - b) < eps, a + ' vs ' + b);
const point = K.V();
const make = { cup: L.createCup, carafe: L.createCarafe };
const rows = Object.values(L.DRINKWARE);
assert.ok(rows.filter(row => row.kind === 'cup').length >= 5);
assert.ok(rows.filter(row => row.kind === 'carafe').length >= 3);

for (const { id, kind, profile, capacityMl, preset } of rows) {
  const obj = make[kind](K, stage, { variant: id, name: id, x: 0.3, y: 0.5, z: 1, yaw: 0.7,
    saucer: kind === 'cup', volumeMl: 0.45 * capacityMl });
  const { api, anchors } = obj.userData;
  const { fluidVisual: visual, saucer } = api;
  assert.equal(api.preset, preset);
  assert.equal(visual.profile, profile);
  assert.equal(obj.name, id);
  near(obj.position.x, 0.3);
  near(obj.position.z, 1);
  near(obj.rotation.y, 0.7);
  near(obj.position.y, 0.5 + (saucer ? 0.0045 : 0));
  const { vessel, grips } = L.anchorsOf(obj);
  assert.deepEqual(L.frameErrors('vessel', vessel), []);
  assert.deepEqual(L.frameErrors('grips', grips[0]), []);
  assert.equal(grips[0].node, anchors.grip);
  near(anchors.grip.position.y, profile.gripY);
  near(vessel.capacity * 1e6, capacityMl);
  near(vessel.depth, profile.yMax - profile.yMin);

  // Integrate the anchor's independent mouth-relative sections.
  let ml = 0;
  for (let i = 1; i < vessel.profile.length; i++) {
    const [a, y] = vessel.profile[i - 1], [b, h] = vessel.profile[i];
    assert.ok(h > y && a > 0 && b > 0);
    ml += 1e6 * Math.PI * (h - y) * (a * a + a * b + b * b) / 3;
  }
  near(ml, capacityMl);
  assert.ok(kind === 'cup' ? ml > 55 && ml < 450 : ml > 750 && ml < 1600);
  const body = obj.getObjectByName(id + '.body');
  const wall = body.geometry.attributes.position;
  const nearest = p => {
    let gap = Infinity;
    for (let i = 0; i < wall.count; i++) gap = Math.min(gap, point.fromBufferAttribute(wall, i).distanceTo(p));
    return gap;
  };
  for (const [r, y] of profile.inner) near(nearest(K.V(0, y, r)), 0, 1e-7);
  if (kind === 'carafe') {
    assert.ok(profile.spoutLocal[0] < -profile.rimOuterRadius);
    assert.deepEqual(anchors.spout.position.toArray(), profile.spoutLocal);
    near(nearest(anchors.spout.position), 0, 1e-7);
  } else {
    assert.equal(saucer.parent, stage);
    const at = saucer.position.clone();
    obj.position.y += 0.2;
    assert.deepEqual(saucer.position, at);
    near(obj.position.y - 0.2, at.y + saucer.userData.info.saucerWell);
    assert.equal(obj.userData.nx.prop.stackParentId, saucer.name);
  }

  near(visual.getState().volumeMl, 0.45 * capacityMl);
  const frame = { fill: 0.55, tiltX: 0.28, tiltZ: -0.11, time: 3 };
  visual.setState(frame);
  const geometry = visual.mesh.geometry;
  const pos = geometry.attributes.position;
  const snapshot = pos.array.slice();
  const rendered = V.signedVolumeOf(snapshot, geometry.index.array) * 1e6;
  // The liquid mesh leaves roughly half a millimetre of wall clearance.
  near(rendered / (capacityMl * frame.fill), 1, 0.08);
  for (const fill of [0, 0.07, 0.4, 1]) {
    visual.setState({ fill, tiltZ: 1.04, time: 5 });
    assert.equal(visual.mesh.visible, fill > 0);
    assert.ok(V.auditManifolds(visual).ok, id);
    for (let i = 0; i < pos.count; i++) {
      point.fromBufferAttribute(pos, i);
      assert.ok(point.y >= profile.yMin && point.y <= profile.yMax + 1e-7, id);
      assert.ok(Math.hypot(point.x, point.z) <= P.vesselInnerRadiusAt(profile, point.y) + 1e-7, id);
    }
  }
  visual.setState(frame);
  assert.deepEqual(pos.array, snapshot);
  near(api.setVolumeMl(2 * capacityMl).volumeMl, capacityMl);
  near(api.setVolumeMl(-1).volumeMl, 0);
  near(visual.initialVolumeMl, 0);
  assert.throws(() => api.setVolumeMl(NaN), RangeError);
  assert.throws(() => visual.setState({ tiltX: Infinity }), RangeError);
}
assert.ok(V.auditManifolds(stage).ok && V.auditTransforms(stage).ok);
assert.throws(() => L.createCup(K, stage, { variant: 'pitcher' }), RangeError);
assert.throws(() => L.createCarafe(K, stage, { variant: 'latte' }), RangeError);
assert.throws(() => L.createCup(K, stage, { fluid: 'unknown' }), RangeError);

const drinks = Object.keys(P.BEVERAGE_PRESETS);
assert.equal(drinks.length, 31);
for (const fluid of drinks) {
  const cup = L.createCup(K, null, { variant: 'teaGlass', fluid, volumeMl: 90 });
  const { fluidVisual: visual } = cup.userData.api;
  assert.equal(visual.fluid, fluid);
  near(visual.getState().volumeMl, 90);
  const appearance = C.DRINK_CATALOG.fluids[fluid].appearance;
  if (appearance.foam) assert.ok(visual.getState().headDepth > 0);
  if (appearance.gas) assert.ok(visual.mesh.children.some(m => m.isInstancedMesh));
  if (fluid === 'tea') near(visual.mesh.material.uniforms.uLevel.value, visual.getState().level);
  else near(visual.mesh.material.opacity, appearance.opacity);
}

const set = K.group();
const figure = C.createFigure(K, set, { height: 1.72, hands: 'articulated', upperBody: 'articulated' });
const base = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
figure.applyPose(base);
const jug = L.createCarafe(K, set, { volumeMl: 810 });
const mug = L.createCup(K, set, { fluid: 'water', volumeMl: 110 });
for (const hand of [0, 1]) {
  const pour = u => C.applyPourDrink(figure, base, {
    hand, sourceVessel: jug, targetVessel: mug, stabilizeMode: 'rest_table', pourVolumeMl: 95, u,
  });
  const middle = pour(0.5);
  const grip = auditObjectGrip({ figure, hand, anchor: L.anchorsOf(jug).grips[0], profile: 'wrap' });
  assert.ok(grip.ok, JSON.stringify(grip.violations));
  const level = jug.userData.api.getState().level;
  pour(1);
  near(jug.userData.api.getState().volumeMl, 715);
  near(mug.userData.api.getState().volumeMl, 205);
  near(pour(0.5).fluidState.sourceVolume, middle.fluidState.sourceVolume);
  near(jug.userData.api.getState().level, level);
  const sip = C.applyDrinkSequence(figure, base, { hand, vessel: mug, u: 0.56 });
  near(mug.userData.api.getState().volumeMl, sip.fluidState.volumeMl);
  near(mug.userData.anchors.grip.getWorldPosition(point).distanceTo(figure.state.hands[hand].grasp), 0, 0.0015);
}
for (const { id, kind, fluid, capacityMl, profile } of rows) {
  const amount = 0.68 * capacityMl;
  const vessel = make[kind](K, set, { variant: id, volumeMl: amount });
  const dst = L.createCup(K, set, { variant: 'teaGlass', fluid, volumeMl: 0 });
  for (const hand of [0, 1]) {
    if (kind === 'cup') {
      const drink = u => C.applyDrinkSequence(figure, base, { hand, vessel, u, sips: [7, 8, 6] });
      assert.ok(drink(0.58 / 1.68).contacts.lipContact);
      near(vessel.userData.anchors.grip.getWorldPosition(point).distanceTo(figure.state.hands[hand].grasp), 0, 0.0015);
      near(drink(1).fluidState.volumeMl, amount - 21);
      near(vessel.userData.api.getState().volumeMl, amount - 21);
      near(drink(0).fluidState.volumeMl, amount);
    } else {
      const pour = u => C.applyPourSequence(figure, base, { u, hand, sourceVessel: vessel, targetVessel: dst,
        pourVolumeMl: 90, stabilizeMode: 'rest_table', sloshTaps: 24 });
      for (const u of [0.35, 0.45, 0.55, 0.65]) {
        const { fluidState: state, contacts } = pour(u);
        const jet = state.pourStream;
        assert.ok(jet.active && contacts.impactInsideRim, id);
        near(vessel.userData.anchors.spout.getWorldPosition(point).distanceTo(K.V(...jet.points[0])), 0, 1e-6);
        near(vessel.userData.anchors.grip.getWorldPosition(point).distanceTo(figure.state.hands[hand].grasp), 0, 0.0015);
        near(state.sourceVolume + state.targetVolume + state.inFlightVolume, amount * 1e-6);
      }
      pour(1);
      near(vessel.userData.api.getState().volumeMl, amount - 90);
      near(dst.userData.api.getState().volumeMl, 90);
      near(pour(0).fluidState.sourceVolume * 1e6, amount);
    }
  }
  for (const f of [0.01, 0.23, 0.74, 0.98]) {
    near(P.vesselVolumeAtHeight(profile, P.vesselHeightForFill(profile, f)) * 1e6, f * capacityMl);
  }
}
console.log('PASS drinkware profiles, solids, saucers, spouts, beverage fills, grips and seek');
