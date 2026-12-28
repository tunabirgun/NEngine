import assert from 'node:assert/strict';
import { characters, core } from '../src/index.js';
import { bodyPartsOf } from '../src/validation/body_map.js';

const K = core.createAtelier();
const near = (a, b, eps = 1e-8) => assert(Math.abs(a - b) < eps, `${a} != ${b}`);
const xyz = m => [m[3], m[7], m[11]];
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
let sample;
for (const [height, yaw] of [[1.52, 0], [1.72, .6], [1.96, -.8]]) {
  const stage = new core.THREE.Group();
  stage.position.set(.2, .1, -.3);
  stage.rotation.y = .2;
  const figure = characters.createFigure(K, stage, { height });
  const base = figure.restPose({ x: .1, y: 0, z: .2, yaw });
  const times = [];
  sample = characters.sampleBodyMotion(figure, t => {
    times.push(t);
    const pose = structuredClone(base);
    pose.hands[0].pos[1] += .12 * Math.sin(t * 2);
    pose.hands[0].pos[2] += .08 * Math.sin(t * 2);
    figure.applyPose(pose);
  }, { fps: 10, frames: 4 });
  assert.deepEqual(times, [0, .1, .2, .3]);
  assert.equal(sample.format, 'nengine-motion-1');
  assert.equal(sample.fps, 10);
  assert.notDeepEqual(xyz(sample.frames[0].handR), xyz(sample.frames[3].handR));
  const scale = height / 1.72;
  for (const [side, idx] of [['R', 0], ['L', 1]]) {
    for (const [key, node] of [['hand', figure.arms[idx].rig.root], ['ankle', figure.legs[idx].end], ['toe', figure.legs[idx].toePivot], ['upper', figure.arms[idx].start], ['forearm', figure.arms[idx].joint], ['thigh', figure.legs[idx].start], ['shin', figure.legs[idx].joint]]) {
      const m = sample.frames[3][key + side], e = node.matrixWorld.elements;
      xyz(m).forEach((v, j) => near(v, e[12 + j] / scale));
    }
    // The planted toe stays at the same world position as the hand moves.
    xyz(sample.frames[0]['toe' + side]).forEach((v, j) => near(v, xyz(sample.frames[3]['toe' + side])[j]));
  }
  for (const f of sample.frames) for (const m of Object.values(f)) {
    assert.equal(m.length, 16);
    assert(m.every(Number.isFinite));
    assert.deepEqual(m.slice(12), [0, 0, 0, 1]);
    const cols = [[m[0], m[4], m[8]], [m[1], m[5], m[9]], [m[2], m[6], m[10]]];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) near(dot(cols[i], cols[j]), i === j ? 1 : 0);
    const cross = [cols[0][1]*cols[1][2]-cols[0][2]*cols[1][1], cols[0][2]*cols[1][0]-cols[0][0]*cols[1][2], cols[0][0]*cols[1][1]-cols[0][1]*cols[1][0]];
    near(dot(cross, cols[2]), 1);
  }
  assert.throws(() => characters.sampleBodyMotion(figure, () => {}, { frames: 0 }));
  assert.throws(() => characters.sampleBodyMotion(figure, () => {}, { frames: 1, fps: NaN }));
  assert.throws(() => characters.sampleBodyMotion(figure, () => { figure.root.position.x = NaN; }, { frames: 1 }));
}
console.log('body motion sampling passed');

const { createSuitcase } = await import('../src/library/bags.js');
const stage = new core.THREE.Group();
const actor = characters.createFigure(K, stage, { hands: 'articulated', upperBody: 'articulated' });
const cuff = bodyPartsOf(actor).find(part => part.name === 'forearmR').solids.find(s => s.cuff).mesh;
cuff.name = actor.name + '.cuffR';
assert.ok(cuff && bodyPartsOf(actor).find(part => part.name === 'forearmR').solids.some(s => s.mesh === cuff && s.cuff));
cuff.name = actor.name + '.cuffL';
assert.ok(bodyPartsOf(actor).unknown.includes(cuff));
cuff.name = '';
assert.equal(bodyPartsOf(actor).unknown.length, 0);
cuff.name = actor.name + '.cuffR';
const prop = createSuitcase(K, stage);
const base = actor.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
let previous = 0;
for (const massKg of [.2, 2, 8]) {
  const opts = { prop, massKg, mode: 'one_hand_hang', massTiming: true };
  const lift = characters.planLiftAndCarry(actor, base, opts);
  assert(lift.duration > previous);
  previous = lift.duration;
  const timed = characters.planLiftAndCarry(actor, base, { ...opts, liftDuration: 1 });
  near(timed.phases.lift[1] - timed.phases.lift[0], 1);
  const sampled = characters.sampleBodyMotion(actor, t => lift.apply(t), { fps: 5, frames: 12 });
  assert.equal(Object.keys(sampled.frames[0]).length, 49);
  assert.notDeepEqual(sampled.frames[0].handR_index2, sampled.frames[10].handR_index2);
  if (process.env.NENGINE_LIFT_SAMPLE && massKg === 2) {
    const { writeFileSync } = await import('node:fs');
    writeFileSync(process.env.NENGINE_LIFT_SAMPLE, JSON.stringify(sampled), { flag: 'wx' });
  }
}
console.log('Articulated export and load timing passed');
