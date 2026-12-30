import assert from 'node:assert/strict';
import { characters as C, core, kinematics as K, validation as V } from 'nengine';
import { posePourSequence, applyPourSequence } from '../src/characters/drinking.js';

const near = (a, b, tolerance = 1e-10) => assert.ok(Math.abs(a - b) <= tolerance, `${a} vs ${b}`);
const names = [
  'water', 'coffee', 'tea', 'wine', 'whiskey', 'liquor', 'vodka', 'rum', 'beer', 'lager', 'stout',
  'espresso', 'cappuccino', 'latte', 'hotChocolate', 'matcha', 'milk', 'oatMilk', 'orangeJuice',
  'appleJuice', 'lemonade', 'smoothie', 'milkshake', 'ayran', 'sparklingWater', 'cola', 'gingerAle',
  'champagne', 'whiteWine', 'roseWine', 'cider',
];
assert.deepEqual(Object.keys(K.BEVERAGE_PRESETS).sort(), [...names].sort());
assert.deepEqual(Object.keys(K.FLUID_PRESETS).sort(), ['coffee', 'syrup', 'water', 'whiskey', 'wine']);
const jet = (fluid, time, out) => K.evalPourStream([0, 1, 0], [0.2, -0.7, 0], 0.7, time,
  { fluid, tStart: 0.2, tEnd: 1.6, volumeMl: 140, samples: 9 }, out);
const puddle = fluid => K.evalSpillPuddle({ volumeMl: 90 }, 0.33, { fluid });
const wave = fluid => K.evalFluidSlosh(t => [0.001 * Math.sin(22 * t), 0, 0], 0.7, { fluid });
const overflow = fluid => K.evalFluidSlosh(() => [0, 0, 0], 0.5, { fluid, vesselTiltX: 1.1, taps: 8 });
const epsilon = 1e-5;
const derivative = (fn, t) => (fn(t + epsilon) - fn(t - epsilon)) / (2 * epsilon);

for (const fluid of names) {
  const preset = K.BEVERAGE_PRESETS[fluid];
  assert.ok(Object.isFrozen(preset));
  near(wave(fluid).damping, preset.viscosityDamping);
  const p = puddle(fluid);
  near(p.filmThickness, preset.filmThickness);
  near(p.area * p.currentThickness + p.vesselRemaining, 90e-6);

  const out = jet(fluid, 0);
  let previous = 0;
  for (let i = 0; i <= 100; i++) {
    const t = i / 50;
    const j = jet(fluid, t, out);
    assert.equal(j, out);
    near(j.volumeSource + j.volumeInFlight + j.volumeArrived, 140e-6);
    near(j.massSource + j.massInFlight + j.massArrived, 140e-6 * preset.density);
    assert.ok(j.volumeInFlight >= 0 && j.volumeArrived >= previous && j.flowRate >= 0);
    previous = j.volumeArrived;
    if (t <= 0.2 + j.tFlight) near(j.volumeArrived, 0);
    if (!j.active) assert.ok(j.radii.every(r => r === 0));
  }
  near(previous, 140e-6);

  // Differentiate delivered volume independently of the analytic rates.
  const t = 0.77, j = jet(fluid, t);
  near(derivative(time => jet(fluid, time).volumeReleased, t), j.flowRate);
  near(derivative(time => jet(fluid, time).volumeArrived, t), j.arrivingRate);
  near(jet(fluid, t - j.tFlight).flowRate, j.arrivingRate);
  for (const i of [0, 4, 8]) {
    const age = j.points[i][0] / 0.2;
    const speed = Math.hypot(0.2, 0.7 + 9.81 * age);
    near(Math.PI * j.radii[i] ** 2 * speed, jet(fluid, t - age).flowRate);
  }
  assert.deepEqual(jet(fluid, t, out), j);
  assert.deepEqual(jet(preset, t), j);
}
assert.throws(() => jet('unknown', 1), RangeError);
assert.throws(() => jet({ pourPulse: 0.8, pourSkew: 0.4 }, 1), RangeError);
assert.ok(wave('water').tiltMag > wave('stout').tiltMag && wave('stout').tiltMag > wave('milkshake').tiltMag);
assert.ok(overflow('water').spillRate > overflow('milkshake').spillRate);
assert.ok(puddle('water').radius > puddle('milk').radius && puddle('milk').radius > puddle('smoothie').radius);
assert.ok(jet('milkshake', 0.8).flowRate < jet('water', 0.8).flowRate);
assert.ok(jet('water', 0.8).radii[0] > jet('water', 0.4).radii[0]);
assert.ok(jet('cola', 0.9).flowRate < jet('cola', 0.76).flowRate);
assert.ok(jet('water', 1.64).active && !jet('water', 1.64).flowRate && jet('water', 1.64).arrivingRate > 0);

const A = core.createAtelier(), root = A.group();
const person = C.createFigure(A, root, { height: 1.72 });
const base = person.restPose({ x: 0, y: 0, z: 0, yaw: 0.2 });
const frozen = JSON.stringify(base);
const sip = opts => C.poseDrinkSequence(person, base, { sloshTaps: 16, ...opts });
const durations = new Set();
for (const fluid of names) {
  const amount = K.BEVERAGE_PRESETS[fluid].sipMl;
  const mid = sip({ fluid, u: 0.58 });
  assert.ok(mid.contacts.lipContact && mid.fluidState.flowing && mid.fluidState.flowRateMl > 0);
  near(mid.contacts.rimToLipDist, 0.004);
  near(sip({ fluid, u: 1 }).fluidState.consumedMl, amount);
  near(sip({ fluid, volumeMl: 120, sipCount: 3, u: 1 }).fluidState.volumeMl, 120 - 3 * amount);
  durations.add(mid.fluidState.duration);
  const rate = derivative(t => sip({ fluid, t }).fluidState.consumedMl, mid.fluidState.time);
  near(rate, mid.fluidState.flowRateMl, 1e-5);
}
assert.ok(durations.size >= 5);
near(sip({ u: 1 }).fluidState.fill, 0.48);
near(sip({ fluid: 'milkshake', u: 1, sipAmount: 0.21 }).fluidState.fill, 0.51);
near(sip({ fluid: 'espresso', u: 1, volumeMl: 80, sipMl: 13, sipCount: 2 }).fluidState.volumeMl, 54);
near(sip({ fluid: 'milkshake', u: 1, volumeMl: 80, sips: [11, 21] }).fluidState.volumeMl, 48);

for (const fluid of ['water', 'cola', 'milkshake']) {
  const src = C.createFluidVesselVisual(A, root, { preset: 'bottle', fluid, volumeMl: 350 });
  const dst = C.createFluidVesselVisual(A, root, { fluid, volumeMl: 25 });
  const mesh = C.createPourStreamMesh(A, root, { fluid });
  const opts = { sourceFluidVisual: src, targetFluidVisual: dst, pourStreamMesh: mesh,
    pourVolumeMl: 160, sloshTaps: 24 };
  const pour = u => applyPourSequence(person, base, { ...opts, u });
  const mid = pour(0.5), state = mid.fluidState;
  assert.equal(state.fluid, fluid);
  assert.ok(mesh.mesh.visible && mid.contacts.impactInsideRim);
  const points = mesh.mesh.geometry.attributes.position.array.slice();
  const at = u => posePourSequence(person, base, { ...opts, u }).fluidState;
  near(at(0.32).targetSlosh.tiltMag, 0);
  assert.ok([0.45, 0.5, 0.6].some(u => at(u).targetSlosh.tiltMag > 1e-5), fluid + ' missing impact motion');
  near(derivative(u => at(u).targetVolume, 0.5) / state.duration, state.pourStream.arrivingRate);
  for (const u of [0, 0.37, 0.5, 0.63, 0.67, 1]) {
    const { fluidState: fs, props } = pour(u);
    near(fs.sourceVolume + fs.inFlightVolume + fs.targetVolume, 375e-6);
    near(fs.sourceMass + fs.inFlightMass + fs.targetMass, 375e-6 * K.BEVERAGE_PRESETS[fluid].density);
    near(src.getState().volumeMl, fs.sourceVolume * 1e6);
    near(dst.getState().volumeMl, fs.targetVolume * 1e6);
    near(fs.pourStream.impactPoint[1], props.target.pos[1] + K.vesselHeightForFill('tumbler', fs.targetFill));
    if (fs.pourStream.flowRate > 0) props.source.spoutPos.forEach((x, i) => near(x, fs.pourStream.points[0][i]));
  }
  near(src.getState().volumeMl, 190);
  near(dst.getState().volumeMl, 185);
  assert.deepEqual(pour(0.5).fluidState, state);
  assert.deepEqual(mesh.mesh.geometry.attributes.position.array, points);
  const drink = u => C.applyDrinkSequence(person, base, { u, fluidVisual: dst, volumeMl: 185, sipCount: 2, sloshTaps: 24 });
  const first = drink(0.43);
  assert.ok(first.fluidState.flowing && first.contacts.lipContact);
  near(drink(1).fluidState.volumeMl, 185 - 2 * K.BEVERAGE_PRESETS[fluid].sipMl);
  assert.deepEqual(drink(0.43).fluidState, first.fluidState);
  near(dst.getState().volumeMl, first.fluidState.volumeMl);
  assert.ok(V.auditManifolds(mesh).ok && V.auditTransforms(mesh).ok);
}
for (const mode of ['bump_tip', 'over_tilt']) for (const fluid of ['water', 'cola', 'milkshake']) {
  const spill = u => C.poseSpillReaction(person, base, { mode, fluid, u, fillStart: 0.61 });
  const end = spill(1).fluidState;
  assert.ok(end.spilledVolume > 0 && !end.spilling && end.puddle.active);
  let previous = 0;
  for (let i = 0; i <= 100; i++) {
    const { fluidState: state, props: { vessel } } = spill(i / 100);
    near(state.spilledVolume + state.vesselVolume, state.totalVolume);
    assert.ok(state.spilledVolume >= previous - 1e-12);
    if (state.spilling) assert.ok(vessel.tipAngle >= vessel.spillAngle - 1e-8);
    if (state.puddle.active) assert.deepEqual(state.puddle.center, end.puddle.center);
    if (mode === 'over_tilt' && i >= 56) {
      near(state.spilledVolume, end.spilledVolume);
      assert.equal(state.spilling, false);
    }
    previous = state.spilledVolume;
  }
}
assert.equal(JSON.stringify(base), frozen);
console.log(`Beverage flows passed for ${names.length} presets, including pour, arrival, spill and sip checks.`);
