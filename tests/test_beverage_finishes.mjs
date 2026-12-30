import assert from 'node:assert/strict';
import { characters as C, core, library as L, validation as V } from 'nengine';
import { Color, ShaderLib } from '../src/core/three.js';
import { BEVERAGE_PRESETS, VESSEL_PROFILES } from '../src/kinematics/fluid_dynamics.js';
import { FLUID_APPEARANCE as looks } from '../src/library/vessels/beverages.js';

const K = core.createAtelier(), stage = K.group();
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `${a} vs ${b}`);
const fluids = [...Object.keys(BEVERAGE_PRESETS), 'syrup'];
const fizzy = ['beer', 'lager', 'stout', 'sparklingWater', 'cola', 'gingerAle', 'champagne', 'cider'];
const foamy = ['beer', 'lager', 'stout', 'espresso', 'cappuccino', 'latte', 'hotChocolate',
  'matcha', 'milkshake', 'ayran', 'cola', 'cider'];
const sample = { fill: 0.63, tiltZ: 0.26, time: 2.4 };
assert.deepEqual(Object.keys(looks).sort(), fluids.sort());
assert.ok(looks.cappuccino.head > looks.latte.head && looks.latte.head > 0);
assert.ok(looks.orangeJuice.opacity > looks.appleJuice.opacity);
assert.ok(looks.smoothie.roughness > looks.milk.roughness);
assert.ok(looks.stout.foam.halfLife > looks.lager.foam.halfLife);
assert.ok(looks.beer.foam.halfLife > looks.cola.foam.halfLife);
assert.notEqual(looks.espresso.foam.color, looks.latte.foam.color);

function parts(mesh) {
  return { foam: mesh.getObjectByName(mesh.name + '.head'), gas: mesh.getObjectByName(mesh.name + '.bubbles') };
}

// Check whole spheres, including the wall's slope, in local vessel coordinates.
function checkBubbles(gas, profile, level, tilt, depth) {
  const { yMin, yMax, rBottom, rTop } = profile;
  const slope = (rTop - rBottom) / (yMax - yMin);
  const a = gas.instanceMatrix.array;
  assert.equal(gas.visible, gas.count > 0);
  for (let i = 0; i < gas.count * 16; i += 16) {
    const r = a[i], x = a[i + 12], y = a[i + 13], z = a[i + 14];
    assert.ok(r > 0 && r === a[i + 5] && r === a[i + 10]);
    assert.ok(y - r >= yMin && y + r <= yMax);
    assert.ok(Math.hypot(x, z) + r * Math.hypot(1, slope) <= rBottom + slope * (y - yMin));
    assert.ok((level - y) * Math.cos(tilt) + x * Math.sin(tilt) >= r + depth);
  }
}

for (const fluid of fluids) {
  const visual = C.createFluidVesselVisual(K, stage, { fluid, segments: 12 });
  const { mesh, profile } = visual, look = looks[fluid], { foam, gas } = parts(mesh);
  assert.equal(C.DRINK_CATALOG.fluids[fluid].appearance, look);
  assert.equal(!!foam, foamy.includes(fluid), fluid);
  assert.equal(!!gas, fizzy.includes(fluid), fluid);
  if (fluid !== 'tea') {
    near(mesh.material.opacity, look.opacity);
    assert.equal(mesh.material.transparent, look.opacity < 1);
    assert.equal(mesh.material.depthWrite, !look.transparent);
  }
  const shader = { ...ShaderLib.standard, uniforms: {} };
  if (foam) {
    assert.equal(foam.geometry, mesh.geometry);
    assert.ok(foam.material.color.equals(new Color(look.foam.color)));
    foam.material.onBeforeCompile(shader);
    assert.ok(shader.vertexShader.includes('vFoamAt = position'));
    assert.ok(shader.fragmentShader.includes('dot(vFoamAt, foamUp)'));
    near(visual.getState().headDepth, look.head);
    near(visual.setState({ time: look.foam.halfLife }).headDepth, look.head / 2);
  }
  const state = { ...visual.setState(sample) };
  const matrix = gas?.instanceMatrix.array.slice();
  if (foam) {
    const { foamPlane, foamDepth, foamUp } = shader.uniforms;
    near(foamUp.value.x, -Math.sin(sample.tiltZ));
    near(foamPlane.value, state.level * Math.cos(sample.tiltZ));
    near(foamDepth.value, state.headDepth);
  }
  if (gas) {
    const bubbleShader = { ...ShaderLib.standard, uniforms: {} };
    gas.material.onBeforeCompile(bubbleShader);
    assert.ok(bubbleShader.fragmentShader.includes('float facing'));
    assert.ok(gas.count > 0 && (!foam || gas.renderOrder < foam.renderOrder));
    checkBubbles(gas, profile, state.level, state.surfaceTilt, state.headDepth);
    visual.setState({ ...sample, time: sample.time + 0.04 });
    assert.notDeepEqual(gas.instanceMatrix.array, matrix);
  }
  const empty = visual.setState({ fill: 0, time: 19 });
  assert.ok(!mesh.visible && !foam?.visible && !gas?.visible);
  assert.equal(empty.headDepth ?? 0, 0);
  if (gas) assert.equal(gas.count, 0);
  assert.deepEqual(visual.setState(sample), state);
  if (foam) {
    assert.ok(foam.visible);
    near(shader.uniforms.foamDepth.value, state.headDepth);
  }
  if (gas) {
    assert.ok(gas.visible && gas.count > 0);
    assert.deepEqual(gas.instanceMatrix.array, matrix);
  }
}
assert.ok(V.auditTransforms(stage).ok && V.auditManifolds(stage).ok);

for (const fluid of fizzy) {
  const profile = VESSEL_PROFILES.bottle;
  const visual = C.createFluidVesselVisual(K, stage, { fluid, preset: 'bottle' });
  const { gas } = parts(visual.mesh);
  for (const fill of [1, 0.82, 0.33, 0.05, 0.001]) {
    const state = visual.setState({ fill, tiltZ: 1.4, time: 6.2 });
    checkBubbles(gas, profile, state.level, state.surfaceTilt, state.headDepth);
  }
  const body = L.createLiquidBody(K, stage, [[profile.rBottom, profile.yMin], [profile.rTop, profile.yMax]],
    { name: fluid, fluid });
  const bubbles = parts(body.mesh).gas;
  const state = body.setState(sample.fill, 0, -sample.tiltZ, sample.time);
  assert.ok(bubbles.count > 0);
  checkBubbles(bubbles, profile, state.height, sample.tiltZ, state.headDepth);
  body.setState(0);
  assert.equal(bubbles.count, 0);
}

// Compare the same central nucleation site before its first bead wraps.
function firstBead(fluid) {
  const visual = C.createFluidVesselVisual(K, stage, { fluid });
  visual.setState({ time: 0.32 });
  const a = parts(visual.mesh).gas.instanceMatrix.array;
  return { radius: a[0], y: a[13], drift: Math.hypot(a[12], a[14]) };
}
const water = firstBead('sparklingWater'), wine = firstBead('champagne');
const stout = firstBead('stout'), lager = firstBead('lager');
assert.ok(water.drift > wine.drift * 10 && water.radius > wine.radius);
assert.ok(stout.y < lager.y && stout.radius < lager.radius);
console.log(`Beverage finishes passed for ${fluids.length} liquids and ${fizzy.length} bubble profiles.`);
