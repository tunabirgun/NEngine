import assert from 'node:assert/strict';
import { createScene, flights } from 'nengine/tasting-flights';
import { BEVERAGE_PRESETS } from 'nengine/kinematics';

const scene = createScene();
assert.deepEqual(new Set(flights.flat()), new Set(Object.keys(BEVERAGE_PRESETS)));
const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) < tol, a + ' vs ' + b);
for (let i = 0; i < flights.length; i++) {
  const start = i * scene.frames;
  const last = start + scene.frames - 1;
  scene.director.evaluate(start);
  assert.deepEqual(scene.rows.map(r => r.group.visible), flights.map((_, k) => i === k));
  let previous = [0, 0, 0, 0];
  for (let frame = start; frame <= last; frame += 3) {
    const cups = scene.pour(frame);
    for (const [k, { fluid, state, stream }] of cups.entries()) {
      assert.equal(fluid, flights[i][k]);
      assert.ok(state.volumeMl >= previous[k] - 1e-8);
      previous[k] = state.volumeMl;
      near((stream.volumeSource + stream.volumeInFlight) * 1e6 + state.volumeMl, 202);
      if (stream.active && stream.volumeArrived) near(state.level, stream.impactPoint[1], 0.0008);
    }
  }
  previous.forEach(v => near(v, 202));
  const before = scene.pour(start + 63).map(c => [c.state.volumeMl, c.stream.flowRate]);
  scene.pour(last);
  assert.deepEqual(scene.pour(start + 63).map(c => [c.state.volumeMl, c.stream.flowRate]), before);
}
const [water, juice, smoothie] = scene.pour(Math.round(2.2 * scene.fps));
near(water.state.volumeMl, 202);
assert.ok(juice.state.volumeMl > smoothie.state.volumeMl && smoothie.stream.active);
console.log('All 31 drinks fill to the mark, with repeatable jet and glass levels.');
