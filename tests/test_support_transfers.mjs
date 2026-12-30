import assert from 'node:assert/strict';
import { Group, Mesh, BoxGeometry, Quaternion, Vector3 } from 'three';
import { tagAnchors } from 'nengine/anchors';
import { planSupportTransfer, setStageTransform } from 'nengine/characters';
import {
  auditScene, auditSeekParity, auditSupportTransfers, computeSceneSignature, proveAudit,
  SCENE_GATES, supportTransferGate,
} from 'nengine/validation';

function fixture({ fps = 60, turn = 0, x = 0.08, yaw = 0, bottom = 0, settle = 0.25, lift = 2.75, mu, comHeight = 0.08 } = {}) {
  const root = new Group(), support = new Group(), deck = new Group(), parent = new Group();
  const prop = new Group(), box = new Mesh(new BoxGeometry(0.24, 0.16, 0.14));
  root.add(support, parent);
  support.add(deck);
  parent.add(prop);
  prop.add(box);
  box.position.y = bottom + 0.08;
  support.name = 'cart';
  prop.name = 'case';
  parent.position.set(0.25, 0.1, -1);
  parent.rotation.y = -0.82;
  root.rotation.y = turn;
  deck.rotation.y = 0.1;
  tagAnchors(support, { rest: { node: deck, at: [0, 0.84, 0], kind: 'hand', width: 0.84, depth: 0.5,
    y: [0, 1, 0], z: [0, 0, 1] } });
  const settings = { prop, support, settle, lift, depart: 0.5, arrive: 2.5, yaw, mu,
    x, z: -0.03, footprint: { width: 0.24, depth: 0.14, bottom, comHeight } };
  const plan = planSupportTransfer(settings);
  const p = new Vector3(), q = new Quaternion();
  function evalFrame(f) {
    const t = f / fps, u = Math.min(1, Math.max(0, (t - settings.depart) / (settings.arrive - settings.depart)));
    const stroke = u * u * (3 - 2 * u);
    support.position.x = 0.7 * stroke;
    support.rotation.y = -0.55 * stroke;
    if (!plan.place(t)) {
      plan.target(p, q);
      p.y += Math.max(settle - t, t - lift) ** 2;
      setStageTransform(prop, null, p, q);
    }
  }
  const frames = Array.from({ length: 3 * fps + 1 }, (_, i) => i);
  return { root, prop, support, parent, deck, settings, plan, input: { root, frames, fps, evalFrame, supportTransfers: [plan] } };
}

const options = { gates: [supportTransferGate], expect: ['supportTransfers'] };
for (const config of [
  { fps: 24 },
  { fps: 60, turn: 1.4, yaw: -0.23, bottom: -0.08 },
  { fps: 120, turn: -0.8, yaw: 1.22, bottom: 0.01, settle: 0.251, lift: 2.749 },
]) {
  const { root, parent, prop, plan, input } = fixture(config);
  const clean = auditSupportTransfers(input);
  assert.equal(clean.ok, true, JSON.stringify(clean.violations.slice(0, 3)));
  const spec = plan.contactSpec(config.fps, 11);
  assert.deepEqual(spec, {
    kind: 'support', subject: 'case', target: 'cart',
    start_frame: 11 + Math.ceil(plan.settle * config.fps), end_frame: 11 + Math.floor(plan.lift * config.fps),
    max_gap_m: 0.002, max_slip_m: 0.0005, max_penetration_m: 0.0002,
  });
  assert.equal(clean.checked.contacts, spec.end_frame - spec.start_frame + 1);
  assert.equal(clean.checked.midpoints, clean.checked.contacts + 1);
  const scene = auditScene(input, options);
  assert.equal(scene.ok, true, JSON.stringify(scene.violations.slice(0, 3)));
  assert.deepEqual(scene.gates[0].checked, clean.checked);
  const parity = auditSeekParity((f) => {
    input.evalFrame(f);
    assert.equal(prop.parent, parent);
    return computeSceneSignature(root);
  }, input.frames);
  assert.ok(parity.ok && parity.distinct > config.fps);
  for (const t of [plan.settle, plan.lift]) {
    input.evalFrame(t * config.fps);
    const contact = prop.position.clone();
    input.evalFrame((t + (t === plan.settle ? -1 : 1) * 1e-6) * config.fps);
    assert.ok(prop.position.distanceTo(contact) < 1e-10);
  }
}

const { input, prop, support, settings, plan } = fixture();
const change = (edit) => ({ ...input, evalFrame(f) { input.evalFrame(f); edit(f, prop, support); } });
const run = (edit) => auditSupportTransfers(change(edit));
const controls = [
  ['gradual translation', 'SUPPORT_DRIFT', (f, p) => { p.position.x += Math.max(0, f - 15) * 0.000005; }],
  ['gradual rotation', 'SUPPORT_ROTATION', (f, p) => { p.rotation.y += Math.max(0, f - 15) * 0.00004; }],
  ['early lift', 'SUPPORT_EARLY_RELEASE', (f, p) => { if (f === 160) p.position.y += 0.0021; }],
  ['raised base', 'SUPPORT_GAP', (f, p) => { p.position.y += 0.0021; }],
  ['sunken base', 'SUPPORT_PENETRATION', (f, p) => { p.position.y -= 0.00021; }],
  ['overhang', 'SUPPORT_EDGE', (f, p) => { if (f === 60) p.position.x += 0.5; }],
  ['approach step', 'SUPPORT_JUMP', (f, p) => { if (f === 14) p.position.x += 0.1; }],
  ['pickup snap', 'SUPPORT_SPIN', (f, p) => { if (f === 166) p.rotation.y += 0.2; }],
  ['missed placement', 'SUPPORT_PLACEMENT', (f, p) => { p.position.x += 0.005; }],
  ['wrong bearing', 'SUPPORT_ORIENTATION', (f, p) => { p.rotation.y += 0.02; }],
];
const faults = controls.map(([name, code, edit]) => ({ name, code, run: () => run(edit) }));
function moveTogether(f, p, cart) {
  if (f === 22) cart.position.x += 0.001;
  if (f === 156) cart.rotation.y += 0.002;
  plan.place(f / input.fps);
}
const parked = run(moveTogether);
assert.ok(!parked.violations.some((v) => v.code === 'SUPPORT_DRIFT'));
const frozen = auditSupportTransfers({ ...input, evalFrame(f) {
  input.evalFrame(Math.min(f, input.fps * plan.depart));
} });
assert.deepEqual(frozen.violations.map((v) => v.code), ['SUPPORT_STATIONARY']);
// At the midpoint the long diagonal faces the edge. Both endpoint footprints fit.
const sweep = fixture({ x: 0.42 - Math.hypot(0.12, 0.07) + 0.00001, yaw: Math.atan2(0.07, 0.12) - 0.04 });
const crossing = auditSupportTransfers({ ...sweep.input, evalFrame(f) {
  sweep.input.evalFrame(f);
  if (f === 90) sweep.prop.rotateY(0.08);
} });
assert.deepEqual(crossing.violations.filter((v) => v.code === 'SUPPORT_EDGE').map((v) => v.frame), [89.5, 90.5]);
faults.push(
  { name: 'frozen travel', code: 'SUPPORT_STATIONARY', run: () => frozen },
  { name: 'between-frame overhang', code: 'SUPPORT_EDGE', run: () => crossing },
  { name: 'moving at set-down', code: 'SUPPORT_MOVING', run: () => parked },
  { name: 'turning at pickup', code: 'SUPPORT_TURNING', run: () => parked },
  { name: 'no friction', code: 'SUPPORT_SLIP', run: () => auditSupportTransfers(fixture({ mu: 0 }).input) },
  { name: 'top-heavy load', code: 'SUPPORT_TIP', run: () => auditSupportTransfers(fixture({ comHeight: 2 }).input) },
  { name: 'negative normal force', code: 'SUPPORT_UNLOADED', run: () => run((f, p) => { if (f === 90) p.position.y += 0.0018; }) },
);
const proof = proveAudit(() => auditSupportTransfers(input), faults);
assert.equal(proof.ok, true, JSON.stringify(proof.violations));
assert.equal(auditScene(change(moveTogether), options).gates[0].state, 'found');
assert.equal(auditScene({ ...input, frames: [14, 15, 16] }, options).gates[0].state, 'blind');
assert.equal(auditScene({ ...input, frames: [14, 16] }, options).gates[0].state, 'blind');
assert.equal(auditScene({ ...input, supportTransfers: [] }, options).gates[0].state, 'blind');
assert.equal(auditScene({ ...input, supportTransfers: null }, { gates: [supportTransferGate] }).gates[0].state, 'not needed');
assert.equal(auditScene(input).gates.find((g) => g.name === 'supportTransfers').state, 'clean');
assert.ok(!SCENE_GATES.includes(supportTransferGate));
assert.throws(() => planSupportTransfer({ ...settings, arrive: plan.lift }), /parked/);
assert.throws(() => planSupportTransfer({ ...settings, yaw: Math.PI / 2, z: 0.15 }), /footprint/);
assert.throws(() => planSupportTransfer({ ...settings, mu: NaN }), /mu/);
assert.throws(() => plan.contactSpec(0), /fps/);
const unbalanced = fixture();
unbalanced.prop.userData.nx = { prop: { com: [0.121, 0.08, 0] } };
assert.ok(auditSupportTransfers(unbalanced.input).violations.some((v) => v.code === 'SUPPORT_TIP'));
assert.throws(() => run((f, p) => { if (f === 90) p.position.x = NaN; }), /finite/);
assert.throws(() => run((f, p) => { if (f === 90) p.visible = false; }), /hidden/);
console.log(`Support transfers passed 3 seek orders, 3 rigs and ${proof.planted.length} planted faults.`);
