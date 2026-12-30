import assert from 'node:assert/strict';
import { core, characters as C, library as L, validation as V } from 'nengine';
import { restClothes } from '../src/characters/clothing.js';

const K = core.createAtelier();
const cases = [
  [1.56, 0.90, 'shirt', 'standard'],
  [1.72, 1, 'overcoat', 'relaxed'],
  [1.88, 1.12, 'jacket', 'standard'],
];
for (const [height, build, coat, armPosture] of cases) {
  const stage = K.group();
  const figure = C.createFigure(K, stage, {
    height, build, coat, armPosture, hands: 'articulated', upperBody: 'articulated', garments: 'continuous',
  });
  const prop = L.createBackpack(K, stage);
  const straps = prop.children.filter(o => o.name.endsWith('.strap'));
  const buckle = prop.children.find(o => o.name.endsWith('.buckle'));
  const root = { x: 0.4, y: 0.1, z: -0.2, yaw: 0.3 };
  const measure = () => V.auditStrapClearance({ figure, prop });
  const check = label => {
    assert.equal(figure.pose.carryProp.prop, prop);
    const audit = measure();
    assert.ok(audit.ok, `${coat} ${label} ${JSON.stringify(audit.violations)}`);
    assert.equal(audit.checked.straps, 2);
    assert.ok(audit.checked.garments >= 5);
  };
  const geometry = () => straps.map(m => m.geometry.attributes.position.array.slice());
  const home = figure.restPose(root);
  const held = C.applyCarry(figure, home, { prop });
  assert.ok(new core.THREE.Vector3(...held.carryProp.pos).distanceTo(prop.position) < 1e-9);
  check('standing');
  const original = geometry();
  C.applyCarry(figure, figure.restPose(root, { posture: 'seated' }), { prop });
  check('seated');
  assert.notDeepEqual(geometry(), original, 'the returning straps must respond to the seated coat');

  for (const [pitch, yaw, roll] of [[0.50, 0, 0], [0, 0.55, 0], [0.21, -0.40, 0.26]]) {
    const p = C.clonePose(home);
    Object.assign(p.spine, { pitch, yaw, roll });
    C.applyCarry(figure, p, { prop });
    check('lean and twist');
  }
  const shoulder = height * 0.80;
  for (const xyz of [[-0.17, shoulder + 0.34, 0.22], [0.16, shoulder - 0.12, 0.27],
    [-0.32, shoulder - 0.25, -0.23], [-0.20, shoulder - 0.15, 0.48]]) {
    const p = C.clonePose(home);
    p.spine.yaw = 0.17;
    p.hands[0].pos = C.rootPoint(root, ...xyz);
    p.hands[0].hold = 1;
    C.applyCarry(figure, p, { prop });
    assert.deepEqual(figure.pose.hands[0].pos, p.hands[0].pos);
    check('reach');
  }

  const fps = 30;
  const walk = C.planWalk(figure, { waypoints: [[0, 0], [0.2, 0.9], [1.1, 1.5]], startFrame: 0, endFrame: 70, fps });
  const carry = C.planCarry(figure, walk, { prop, fps });
  const frame = f => {
    carry.apply(f / fps);
    return [prop.matrixWorld.toArray(), buckle.matrixWorld.toArray(), ...geometry()];
  };
  const reference = new Map();
  let previous;
  for (let i = 0; i <= 70; i++) {
    const current = frame(i);
    if (previous) {
      for (let j = 2; j < current.length; j++) {
        for (let k = 0; k < current[j].length; k++)
          assert.ok(Math.abs(current[j][k] - previous[j][k]) < 0.006, 'strap jumped relative to pack');
      }
    }
    previous = current;
    if ([0, 12, 36, 54, 70].includes(i)) {
      reference.set(i, current);
      check('walking');
    }
  }
  for (const i of [54, 0, 70, 12, 36]) assert.deepEqual(frame(i), reference.get(i), 'seek changed straps');
  restClothes(figure, () => {
    frame(12);
    frame(54);
    assert.throws(measure, /resting/);
  });
  assert.deepEqual(geometry(), reference.get(54).slice(2), 'last pose must refit after deferred draping');
  assert.ok(V.auditManifolds(prop).ok);

  const shell = figure.garments.parts.find(o => o.name.endsWith('.garment'));
  const sleeves = figure.garments.parts.filter(o => o.name.endsWith('.sleeve'));
  const sweep = V.createSurfaceClearanceProbe(straps.flatMap((strap, i) => [shell, sleeves[i]].map(mesh =>
    ({ a: strap, b: mesh, clearance: 0.001 }))));
  for (let f = 31; f <= 34; f++) {
    frame(f);
    sweep.frame(f);
  }
  const swept = sweep.report();
  assert.ok(swept.ok, JSON.stringify(swept.violations.slice(0, 3)));

  const fault = (name, mesh, axis, amount, code) => ({
    name, code, plant() {
      const before = mesh.position[axis];
      mesh.position[axis] += amount;
      return () => { mesh.position[axis] = before; };
    },
  });
  const proof = V.proveAudit(measure, [
    fault('webbing through shoulder', straps[0], 'y', -0.025, 'STRAP_CLEARANCE'),
    fault('back pads through jacket', prop, 'z', 0.045, 'STRAP_CLEARANCE'),
    fault('unsupported webbing', straps[1], 'x', 0.80, 'STRAP_FLOAT'),
  ]);
  assert.ok(proof.ok, JSON.stringify(proof.violations));
}

// Coarse torso panels have only a few rows of vertices between shoulder
// and waist. The webbing must clear the triangles between them as well.
{
  const stage = K.group();
  const figure = C.createFigure(K, stage, {
    height: 1.72, coat: 'overcoat', upperBody: 'articulated', hands: 'articulated',
    armPosture: 'relaxed', garments: 'panels',
  });
  const prop = L.createBackpack(K, stage);
  const pose = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  pose.spine.yaw = 0.17;
  pose.hands[0].hold = 1;
  pose.hands[0].pos = [0.16, 1.256, 0.27];
  C.applyCarry(figure, pose, { prop });
  const audit = V.auditStrapClearance({ figure, prop });
  assert.ok(audit.ok, JSON.stringify(audit.violations));
}
console.log('PASS posed backpack straps and pads, garment sweeps, deferred drape, seek parity and planted faults');
