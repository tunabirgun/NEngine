import assert from 'node:assert/strict';
import { characters as C, core, library as L, validation as V } from 'nengine';
import { createScene } from '../showcase/street_service_scene.js';

const scene = createScene({ fps: 30 });
const { root, director, fps, handover, supportTransfers, trolley, porter, box, push } = scene;
const [plan] = supportTransfers;
const stage = box.parent;
const contact = new core.THREE.Vector3();
const grips = L.anchorsOf(trolley).grips;
const route = V.auditTrolleyRoute(push, scene.stops);
assert.ok(route.ok, JSON.stringify(route.violations.slice(0, 2)));
// Changing the exchange's location and heading cannot change how fingers meet the case.
for (const angle of [0, 0.75, -1.2]) {
  stage.rotation.y = angle;
  stage.updateMatrixWorld(true);
  const check = C.auditHandover(handover, { fps });
  assert.ok(check.ok, JSON.stringify(check.violations.slice(0, 2)));
}
stage.rotation.y = 0;
stage.updateMatrixWorld(true);
// The scene plays the exchange in reverse, with extra time at deck contact.
// Observe the final directed poses, including elbow clearance and hand offsets.
const directed = C.auditHandover(handover, { fps, observe: {
  duration: scene.seconds - plan.arrive,
  events: { laid: scene.seconds - plan.lift },
  apply: t => scene.pose(scene.seconds - t),
} });
assert.ok(directed.ok, JSON.stringify(directed.violations.slice(0, 3)));
assert.ok(directed.metrics.sharedSec * fps >= 4);
const expect = ['motion', 'hands', 'arms', 'bodies', 'collisions', 'purity'];
const directedScene = V.auditScene({
  root, director, fps, camera: director.camera, width: 1280, height: 720,
  start: 0, end: scene.totalFrames, evalFrame: f => { director.evaluate(f); },
}, { gates: V.SCENE_GATES.filter(g => expect.includes(g.name)), expect });
assert.ok(directedScene.ok, JSON.stringify(directedScene.violations.slice(0, 3)));
const report = V.auditSupportTransfers({
  root, supportTransfers, start: 0, end: scene.totalFrames, fps,
  evalFrame(f) {
    director.evaluate(f);
    const grip = V.auditTrolleyGrip(push);
    assert.ok(grip.ok, JSON.stringify(grip.violations));
    for (let i = 0; i < 2; i++) {
      assert.ok(porter.state.hands[i].grasp.distanceTo(L.anchorPoint(grips[i], contact)) <= 0.0015);
    }
  },
});
assert.ok(report.ok, JSON.stringify(report.violations.slice(0, 2)));
assert.equal(scene.damp(plan.depart), 0);
assert.ok(scene.damp(plan.lift) > 0);
const frames = [0, plan.settle, plan.depart, (plan.depart + plan.arrive) / 2, plan.arrive, plan.lift,
  scene.seconds - handover.events.taken, (scene.totalFrames - 1) / fps].map(t => Math.round(t * fps));
const seek = V.auditSeekParity(director, frames);
assert.ok(seek.ok && seek.distinct === frames.length, JSON.stringify(seek.mismatches));
console.log('PASS handovers, directed pickup, four-body clearance, route, grip and seek parity', report.checked);
