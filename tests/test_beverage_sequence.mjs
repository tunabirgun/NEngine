import assert from 'node:assert/strict';
import { core, characters as C, library as L, validation as V } from 'nengine';
import { BEVERAGE_PRESETS, evalFluidSlosh, VESSEL_PROFILES, vesselVolumeAtHeight } from '../src/kinematics/fluid_dynamics.js';
import { sloshOf } from '../src/library/vessels/liquid.js';
import { createScene } from '../showcase/beverage_scene.js';

const near = (a, b, tolerance = 1e-8) => assert.ok(Math.abs(a - b) <= tolerance, `${a} vs ${b}`);
const K = core.createAtelier(), stage = K.group();
const motion = t => [0.02 * Math.sin(16 * t), 0, 0];
const measured = mesh => 1e6 * V.signedVolumeOf(mesh.geometry.attributes.position.array, mesh.geometry.index.array);
const v = VESSEL_PROFILES.tumbler;
const profile = [[v.rBottom, v.yMin], [v.rTop, v.yMax]];
const waves = new Set();
for (const fluid of ['water', 'tea', 'coffee', 'liquor', 'whiskey', 'vodka', 'rum', 'beer', 'lager', 'stout']) {
  const preset = BEVERAGE_PRESETS[fluid], finish = C.DRINK_CATALOG.fluids[fluid].appearance;
  const slosh = evalFluidSlosh(motion, 0.7, { fluid });
  near(slosh.damping, preset.viscosityDamping);
  const visual = C.createFluidVesselVisual(K, stage, { fluid, volumeMl: 170, segments: 64 });
  const mesh = visual.mesh;
  near(visual.getState().volumeMl, 170);
  const high = measured(mesh);
  const low = visual.setState({ volumeMl: 86, tiltX: 0.91, tiltZ: -0.19, time: 1.4 });
  near(low.volumeMl, 86);
  assert.ok(measured(mesh) < high * 0.55);
  assert.ok(V.auditManifolds(visual).ok && V.auditTransforms(visual).ok);
  if (fluid === 'tea') {
    near(mesh.material.uniforms.uLevel.value, low.level);
    assert.ok(mesh.material.uniforms.uUp.value.z > 0.5);
  } else near(mesh.material.opacity, finish.opacity);
  if (finish.head) {
    const bubbles = mesh.children.find(c => c.isInstancedMesh);
    const matrix = bubbles.instanceMatrix.array.slice(), depth = low.headDepth;
    visual.setState({ fill: low.fill, tiltX: 0.91, tiltZ: -0.19, time: 5 });
    assert.ok(bubbles.count > 0 && visual.getState().headDepth < depth);
    assert.notDeepEqual(matrix, bubbles.instanceMatrix.array);
    visual.setState({ volumeMl: 86, tiltX: 0.91, tiltZ: -0.19, time: 1.4 });
    assert.deepEqual(matrix, bubbles.instanceMatrix.array);
  }
  visual.setState({ volumeMl: -1 });
  assert.equal(mesh.visible, false);
  near(visual.setState({ volumeMl: 1e4 }).volumeMl, v.capacityMl);
  assert.throws(() => visual.setState({ time: NaN }), RangeError);

  const body = L.createLiquidBody(K, stage, profile, { name: fluid, fluid, fill: 0.5 });
  const state = body.setState(0.35, -0.14, 0, 1.5);
  near(state.volumeMl, state.capacityMl * 0.35);
  waves.add(sloshOf(body.slices, 0.35, motion, 1.2, [0, 0])[1]);
}
assert.ok(waves.size >= 7);
assert.equal(C.DRINK_CATALOG.fluids.coffee.appearance.transparent, false);

const scene = createScene();
const { director, body, person, cup } = scene;
assert.ok(director.choreography.ok);
const expected = new Map([[0,226],[174,210],[225,194],[276,176],[327,158],[378,138],[430,118],[503,118]]);
const mids = [], settled = [];
let prev = 226, transportWave = 0, heldFrames = 0;
for (let frame = 0; frame < scene.totalFrames; frame++) {
  const { fluidState: fs, contacts, props } = scene.pose(frame);
  const drawn = body.getState();
  near(drawn.volumeMl, fs.volumeMl);
  near(fs.consumedMl + fs.volumeMl, 226);
  assert.ok(fs.volumeMl <= prev + 1e-9 && fs.volumeMl >= 0);
  if (prev - fs.volumeMl > 1e-9 || fs.flowing) {
    assert.equal(contacts.phase, 'tilt_and_sip');
    assert.ok(contacts.grasping && contacts.lipContact);
    near(contacts.rimToLipDist, 0.004);
    assert.ok(contacts.farRimSkullClearance > 0.005);
    const up = K.V(0, 1, 0).applyQuaternion(cup.quaternion.clone().invert());
    near(Math.acos(up.y), drawn.surfaceTilt, 1e-7);
    near(drawn.level + v.rTop * Math.tan(drawn.surfaceTilt), v.yMax, 0.00001);
    const rim = K.V(0, v.yMax, -v.rimOuterRadius).applyQuaternion(cup.quaternion).add(cup.position);
    near(rim.distanceTo(K.V(...contacts.lipAnchor)), 0.004);
  }
  if (props.vessel.held) {
    const hand = person.state.hands[0], { anchor, localPoint } = hand.grip;
    const grip = anchor.localToWorld(K.V(...localPoint));
    assert.ok(grip.distanceTo(hand.grasp) < 0.0015);
    heldFrames++;
  }
  if (contacts.phase === 'transport') transportWave = Math.max(transportWave, fs.slosh.tiltMag);
  // The rendered shell is inset from the wall and approximated by polygons.
  // Check its signed volume independently from the fluid-state ledger.
  near(measured(body.mesh) / fs.volumeMl, 1, 0.045);
  if (expected.has(frame)) {
    near(fs.volumeMl, expected.get(frame));
    if (fs.flowing) mids.push(drawn.surfaceTilt);
    else if (frame !== 430) settled.push(measured(body.mesh));
  }
  prev = fs.volumeMl;
}
assert.ok(heldFrames > 300 && transportWave > 0.01);
assert.ok(mids.length === 3 && mids[0] < mids[1] && mids[1] < mids[2]);
assert.ok(settled.length === 4 && settled.slice(1).every((ml, i) => ml < settled[i] - 27));
assert.ok(V.auditManifolds(scene.root).ok && V.auditTransforms(scene.root).ok);

const frames = [...expected.keys(), 121, 190, 242, 261, 362, 489];
const snapshot = frame => [director.signature(frame), body.getState(), body.mesh.children
  .find(c => c.isInstancedMesh).instanceMatrix.array.slice()];
const forward = new Map(frames.map(f => [f, snapshot(f)]));
for (const f of [...frames].reverse().concat(core.shuffled(frames, 1729), [174, 174])) {
  assert.deepEqual(snapshot(f), forward.get(f), 'seek at ' + f);
}

const base = person.restPose({ x: 0, y: 0, z: 0, yaw: 0.64 });
const frozen = JSON.stringify(base);
const pose = options => C.poseDrinkSequence(person, base, { hand: 1, u: 1, sloshTaps: 12, ...options });
const custom = { rBottom: 0.031, rTop: 0.036, yMin: 0.006, yMax: 0.084 };
const capacity = vesselVolumeAtHeight(custom, custom.yMax) * 1e6;
near(pose({ profile: custom, volumeMl: 1000, sipCount: 3, sipMl: 11 }).fluidState.volumeMl, capacity - 33);
near(pose({ volumeMl: 13, sips: [10, 15, 5] }).fluidState.volumeMl, 0);
near(pose({ preset: 'bottle', volumeMl: 90, sips: [12] }).fluidState.volumeMl, 90);
near(pose({ fluidVisual: body, sips: [12] }).fluidState.volumeMl, 214);
near(pose({ volumeMl: 110, sips: [22, 18], maxTilt: 0.01 }).fluidState.volumeMl, 110);
for (const invalid of [{ sips: [] }, { sips: [12, -1] }, { sipCount: 1.1 }, { volumeMl: NaN }]) {
  assert.throws(() => pose(invalid), RangeError);
}
assert.equal(JSON.stringify(base), frozen);
console.log('Beverage sequence passed across ten finishes, 504 frames, three sips and shuffled seeks.');
