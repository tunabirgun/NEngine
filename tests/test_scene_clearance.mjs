import assert from 'node:assert/strict';
import { core, validation as V } from 'nengine';
import { createAuditHarness } from './test_collision_gates.mjs';
import { createScene } from 'nengine/grasp-transition';

const T = core.THREE;
const collisions = V.SCENE_GATES.find(g => g.name === 'collisions');
for (const at of [1, 3, 6]) {
  const run = (fault = false) => {
    const { root, evaluate } = createAuditHarness({ injectTunnelingAtFrame: fault ? at : -1 });
    return V.auditScene({ root, evalFrame: evaluate, frames: [0, 1, 2, 3, 4, 5, 6], fps: 60 }, { gates: [collisions] });
  };
  const proof = V.proveAudit(run, [{ name: 'held object crosses glass', code: 'SWEPT_TUNNELING_COLLISION', run: () => run(true) }]);
  assert.ok(proof.ok, JSON.stringify(proof.violations));
  assert.equal(proof.gates[0].checked.frames, 7);
  assert.ok(run(true).violations.some(v => v.frame === at));
}

const root = new T.Group();
const a = new T.Mesh(new T.BoxGeometry(0.4, 0.4, 0.004));
const b = new T.Mesh(new T.BoxGeometry(0.1, 0.06, 0.002));
root.add(a, b);
const surfacePairs = [{ a, b, id: 'coat and strap', clearance: 0.001 }];
const check = (end, opts = {}) => V.auditScene({ root, frames: [0, 1, 2], fps: 60, surfacePairs,
  evalFrame: f => { b.position.z = f < 2 ? -0.07 : end; }, ...opts }, { gates: [V.surfaceClearanceGate] });
const proof = V.proveAudit(() => check(-0.006), [
  { name: 'too little space between layers', code: 'SURFACE_OVERLAP', run: () => check(-0.0035) },
  { name: 'layers exchange sides', code: 'SURFACE_PASS_THROUGH', run: () => check(0.18) },
]);
assert.ok(proof.ok, JSON.stringify(proof.violations));
assert.equal(check(-0.006, { surfacePairs: [] }).ok, false, 'empty checks must not pass');
assert.equal(check(-0.006, { frames: [0, 2] }).ok, false, 'missing frames must not pass');
assert.equal(check(-0.006).gates[0].checked.pairs, 3);
const automatic = V.auditScene({ root, frames: [0, 1], fps: 60, surfacePairs,
  evalFrame: f => { b.position.z = f ? -0.07 : 0.19; } });
assert.ok(automatic.violations.some(v => v.gate === 'surfaceClearance' && v.code === 'SURFACE_PASS_THROUGH'));

// A resting item must have a previous transform on its first pickup frame.
{
  const room = new T.Group();
  const load = new T.Mesh(new T.BoxGeometry(0.1, 0.1, 0.1));
  const panel = new T.Mesh(new T.BoxGeometry(0.01, 0.4, 0.4));
  room.add(load, panel);
  V.tagProp(load, { id: 'load' });
  V.tagProp(panel, { id: 'panel' });
  const r = V.auditScene({ root: room, frames: [0, 1, 2], fps: 60, evalFrame: f => {
    load.userData.nx.prop.held = f === 2;
    load.position.x = f === 2 ? 0.28 : -0.15;
  } }, { gates: [collisions] });
  assert.ok(r.violations.some(v => v.code === 'SWEPT_TUNNELING_COLLISION' && v.frame === 2));
}

// Worn straps are checked automatically, without a hand-authored surface pair.
{
  const { root, figure, pack, pose } = createScene({ fps: 48 });
  root.visible = true;
  const strap = pack.children.find(m => m.name.endsWith('.strap'));
  const x = strap.position.x;
  const run = (fault = false) => V.auditScene({
    root, figures: [figure], fps: 48, frames: [85, 86, 87],
    evalFrame(f) {
      strap.position.x = x;
      pose(f);
      if (fault && f === 87) strap.position.x += 0.45;
    },
  }, { gates: [collisions] });
  const proof = V.proveAudit(run, [{ name: 'strap jumps across torso', code: 'SURFACE_PASS_THROUGH', run: () => run(true) }]);
  assert.ok(proof.ok && proof.gates[0].checked.sweptStraps > 0, JSON.stringify(proof.violations));
}
console.log('PASS scene checks for held props, selected surfaces, clearance margins, missing data and between-frame crossings');
