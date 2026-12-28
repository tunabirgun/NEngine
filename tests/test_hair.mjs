#!/usr/bin/env node
/**
 * NEngine Hair Test Suite (`dressHair`, `createHeadSurface`, `auditHair`, `auditVertexColors`)
 *
 * Verifies on 3 figures (child, average, tall) and both kinds of clothes:
 *   1. All 22 cuts and 6 kinds of face hair build closed, finite solids with colours in range
 *   2. Hair stays clear of head, face, hat, collar and hands while the head nods, tilts and turns
 *   3. Fingerprints: equal options agree, every option changes them, pose and name do not
 *   4. Age, density and colour do what they say; the default figure is unchanged and wrong input is refused
 *   5. Any order of frames gives the same hair, and the air makes a loop
 *   6. A hand laid on the dressed head touches it without sinking in, with a wrist people can hold
 *   7. Materials with colours in their vertices carry the guard against single dots
 *   8. Glasses sit in front of the face and along the sides of the head, not through it
 *   9. Planted faults: each check must find its own
 */

import assert from 'node:assert/strict';
import * as T from 'three';
import { createAtelier, createTheme, hasSteadyVertexColors, steadyVertexColors } from '../src/core/index.js';
import * as C from '../src/characters/index.js';
import { HAIR_LIMITS, HAIR_VIOLATION_CODES, auditHair, auditManifolds, auditTransforms, auditVertexColors, computeSceneSignature, formatHairAudit, shuffled } from '../src/validation/index.js';
import { HEAD, createPartBuilder, lock, onSkull, unit } from '../src/characters/hair_geometry.js';
import { SKULL, WRIST_RANGE } from '../src/characters/prop_choreography.js';

let checks = 0;
const ok = (value, message) => { checks++; assert.ok(value, message); };
const equal = (a, b, message) => { checks++; assert.equal(a, b, message); };
const refuses = (fn, pattern) => { checks++; assert.throws(fn, pattern); };

const BODIES = [{ height: 1.24, build: 0.95 }, { height: 1.70 }, { height: 1.88, build: 1.12 }];
const CLOTHES = [{ coat: 'shirt', garments: 'continuous' }, { coat: 'overcoat', garments: 'panels' }];
const K = createAtelier(createTheme('night_study'));
const person = (options = {}) => {
  const stage = new T.Group();
  return { stage, figure: C.createFigure(K, stage, { name: 'Head', hair: 'bald', hands: 'articulated', ...BODIES[1], ...CLOTHES[0], ...options }) };
};
const dressed = (spec, options = {}) => {
  const it = person({ ...spec.figure, ...options });
  C.dressHair(K, it.figure, spec);
  return it;
};
const codes = (report) => new Set(report.faults.map((f) => f.code));

// Head movements of a talk: nod, look up, turn, tilt, and a bend of the back
const MOVES = [[0, 0, 0, 0], [0.24, 0, 0.08, 0], [-0.25, 0.3, 0, 0], [0, -0.7, -0.1, 0], [0.1, 0.6, 0.15, 0], [-0.12, 0.2, -0.12, 0.3], [0.05, -0.2, 0, -0.08]];
const move = (figure, i) => {
  const [pitch, yaw, roll, bend] = MOVES[i % MOVES.length];
  const pose = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0.4 });
  Object.assign(pose.head, { pitch, yaw, roll });
  pose.spine.pitch = bend;
  figure.applyPose(pose);
};
const total = {};
const count = (report) => { for (const [name, c] of Object.entries(report.checks)) total[name] = (total[name] ?? 0) + c.tested; };

// ── 1 and 2: every cut on every figure ──────────────────────────────────────
equal(Object.keys(C.HAIR_STYLES).length, 23);
equal(Object.keys(C.FACE_HAIR).length, 7);
assert.deepEqual(Object.values(C.HAIR_EXAMPLES).map((e) => e.model), Object.keys(C.HAIR_STYLES));
assert.deepEqual([...HEAD], [...SKULL]);

const prints = new Map();
const heads = [
  ...Object.values(C.HAIR_EXAMPLES),
  ...Object.keys(C.FACE_HAIR).map((face) => ({ model: 'crop', face, seed: 5 })),
  { model: 'fade', skinSides: true }, { model: 'bob', fringe: true }, { model: 'brushedBack', length: 1.9 }, { model: 'curly', volume: 1.5, short: false, line: 'woman' },
];
for (const [n, spec] of heads.entries()) {
  for (const [b, body] of BODIES.entries()) {
    const { stage, figure } = dressed(spec, { ...body, ...CLOTHES[(n + b) % 2] });
    const label = `${spec.model} ${spec.face ?? ''} on figure ${b}`;
    const shapes = new T.Group();
    shapes.children = figure.hair.meshes; // look at the hair alone
    const solids = auditManifolds(shapes);
    ok(solids.ok && solids.checked === figure.hair.meshes.length, `${label}: open or inverted`);
    ok(auditTransforms(stage).ok, `${label}: not finite`);
    ok(figure.hair.meshes.every((m) => m.geometry.attributes.color.array.every((v) => v >= 0 && v <= 1.35)), `${label}: colours`);
    ok(figure.hair.triangles > 1500 && figure.hair.triangles < 9000, `${label}: ${figure.hair.triangles} triangles`);
    const report = auditHair(figure, { frames: MOVES.length, evaluate: (i) => move(figure, i) });
    ok(report.ok, `${label}\n${formatHairAudit(report)}`);
    count(report);
    if (b === 1) prints.set(n, C.hairFingerprint(figure.hair));
    ok(auditVertexColors(stage).ok, `${label}: unguarded`);
  }
}
equal(new Set(prints.values()).size, heads.length, 'two heads look alike');
// A scarf meets itself at the back, also while it lies on the shoulders
for (const [model, columns] of [['scarfChin', 46], ['scarfNape', 48], ['scarfShawl', 50]]) {
  const { figure } = dressed({ model });
  const p = figure.hair.meshes[0].geometry.attributes.position;
  const [a, b] = [new T.Vector3(), new T.Vector3()];
  for (const i of [0, 2, 5]) {
    move(figure, i);
    let gap = 0;
    for (let k = 0; k < 9 * (columns + 1); k += columns + 1) gap = Math.max(gap, a.fromBufferAttribute(p, k).distanceTo(b.fromBufferAttribute(p, k + columns)));
    ok(gap < 1e-6, `${model}: the seam stands ${(gap * 1000).toFixed(1)} mm open`);
  }
}
// Any cut can go under a hat
for (const hat of ['flatcap', 'fedora']) {
  for (const model of ['underCap', 'crop', 'curly', 'bob']) {
    const report = auditHair(dressed({ model }, { hat }).figure);
    ok(report.ok, `${model} under a ${hat}\n${formatHairAudit(report)}`);
    count(report);
  }
}

// ── 3: fingerprints ─────────────────────────────────────────────────────────
const base = { model: 'shoulder', color: '#4A3728', seed: 8 };
const print = (spec, options) => C.hairFingerprint(dressed(spec, options).figure.hair);
const first = print(base);
equal(print(base, { name: 'Somebody', height: 1.5 }), first, 'name or size changed the fingerprint');
for (const change of [{ seed: 9 }, { color: '#4A3729' }, { grey: 0.2 }, { density: 0.8 }, { length: 0.9 }, { tips: '#80603F' }, { face: 'stubble' }, { age: 60 }]) {
  ok(print({ ...base, ...change }) !== first, `${JSON.stringify(change)} left no trace`);
}
{
  const { figure } = dressed(base);
  move(figure, 2);
  figure.hair.setAir(1);
  equal(C.hairFingerprint(figure.hair), first, 'the pose changed the fingerprint');
}

// ── 4: age, density, colour, defaults, wrong input ──────────────────────────
const mean = (figure, channel = null) => {
  let sum = 0;
  let n = 0;
  for (const m of figure.hair.meshes) for (const [i, v] of m.geometry.attributes.color.array.entries()) if (channel === null || i % 3 === channel) { sum += v; n++; }
  return sum / n;
};
const greys = [25, 45, 60, 80].map((age) => C.hairAtAge(age));
ok(greys.every((g, i) => i === 0 || (g.grey > greys[i - 1].grey && g.density < greys[i - 1].density)), 'age');
ok(Math.abs(C.hairAtAge(55).grey - 0.74 * 0.27) < 0.005, 'mean grey share between 45 and 65 years');
ok(Math.abs(C.hairAtAge(70).density - 211 / 293) < 0.005, 'density at 70 against 35 years');
const bright = [0, 0.3, 0.6, 1].map((grey) => mean(dressed({ model: 'curly', color: '#2A1F1A', grey }).figure));
ok(bright.every((v, i) => i === 0 || v > bright[i - 1] * 1.1), `grey: ${bright}`);
ok(mean(dressed({ model: 'curly', color: '#8A4322' }).figure, 0) > 2 * mean(dressed({ model: 'curly', color: '#8A4322' }).figure, 2), 'red hair is not red');
const high = [1.4, 1, 0.7, 0.4].map((density) => {
  const { figure } = dressed({ model: 'crop', density });
  figure.hair.meshes[0].geometry.computeBoundingBox();
  return figure.hair.meshes[0].geometry.boundingBox.max.y;
});
ok(high.every((v, i) => i === 0 || v < high[i - 1]), `density: ${high}`);
{
  const signature = (options) => computeSceneSignature(person(options).stage);
  for (const hair of ['short', 'cropped', 'swept', 'bun', 'long']) {
    const { figure } = person({ hair });
    ok(!figure.hair && figure.head.children.some((o) => o.name === 'Head.hair' && o.geometry), `simple hair '${hair}' is gone`);
  }
  equal(signature({ hair: 'short' }), signature({ hair: undefined }), 'the default hair changed');
  const { figure } = person({ hair: { model: 'bob', seed: 3 } });
  equal(figure.hair.model, 'bob');
  equal(C.hairFingerprint(figure.hair), print({ model: 'bob', seed: 3 }), 'createFigure and dressHair disagree');
  C.dressHair(K, figure, { model: 'scarfShawl' });
  C.dressHair(K, figure, { model: 'crop' });
  let left = 0;
  figure.root.traverse((o) => { if (o.isMesh && C.HAIR_NAME.test(o.name)) left++; });
  equal(left, 1, 'old hair stayed on the figure');
  C.dressHair(K, figure, { model: 'none' });
  equal(figure.hair.triangles, 0);
}
{
  const { figure } = person();
  refuses(() => C.dressHair(K, figure, { model: 'mohican' }), RangeError);
  refuses(() => C.dressHair(K, figure, { model: 'toString' }), RangeError);
  refuses(() => C.dressHair(K, figure, { face: 'mask' }), RangeError);
  refuses(() => C.dressHair(K, figure, { grey: 1.2 }), RangeError);
  refuses(() => C.dressHair(K, figure, { density: 0.1 }), RangeError);
  refuses(() => C.dressHair(K, figure, { model: 'scarfNape', scarf: { motif: 'paisley' } }), RangeError);
  refuses(() => C.hairAtAge(-1), RangeError);
  refuses(() => auditHair(person().figure), /no hair/);
}

// ── 5: order of frames, loop of the air ─────────────────────────────────────
const shapeOf = (figure) => {
  figure.root.updateMatrixWorld(true);
  return figure.hair.meshes.map((m) => `${m.matrixWorld.elements.join()}|${m.geometry.attributes.position.array.join()}`).join();
};
for (const name of ['shoulder', 'plait', 'scarfChin']) {
  const { figure } = dressed(C.HAIR_EXAMPLES[name]);
  const frames = Array.from({ length: 21 }, (_, i) => i);
  const at = (i) => {
    figure.hair.setAir((2 * Math.PI * i) / 21);
    move(figure, i);
    return shapeOf(figure);
  };
  const forward = frames.map(at);
  for (const order of [frames.slice().reverse(), shuffled(frames)]) ok(order.every((i) => at(i) === forward[i]), `${name}: the order of frames shows`);
  if (name !== 'scarfChin') {
    move(figure, 0);
    const turnAt = (phase, ...swing) => {
      figure.hair.setAir(phase, ...swing);
      return figure.head.children.find((o) => /\.loose$/.test(o.name)).rotation.toArray().slice(0, 3);
    };
    const [a, b, c] = [turnAt(0), turnAt(2 * Math.PI), turnAt(1)];
    ok(a.every((v, i) => Math.abs(v - b[i]) < 1e-12), `${name}: the air does not close its loop`);
    ok(a.some((v, i) => Math.abs(v - c[i]) > 1e-3), `${name}: no air`);
    const baseline = shapeOf(figure);
    for (const [pitch, roll] of [[0.04, 0], [0, -0.05], [-0.06, 0.02]]) {
      const expected = [c[0] + pitch, c[1], c[2] + roll];
      const angles = turnAt(1, pitch, roll);
      ok(angles.every((v, i) => Math.abs(v - expected[i]) < 1e-12), `${name}: incorrect walking swing`);
      const pose = shapeOf(figure);
      turnAt(1, pitch, roll);
      equal(shapeOf(figure), pose, `${name}: repeated swing accumulated`);
      turnAt(1);
      equal(shapeOf(figure), baseline, `${name}: swing persisted on returning to rest`);
    }
  }
}

// ── 6: the dressed head as a surface for hands ──────────────────────────────
const SPOTS = [{ hand: 0, phi: -100, y: 0.05 }, { hand: 1, phi: 80, y: -0.03 }, { hand: 0, phi: -20, y: 0.08 }];
let rests = 0;
for (const [n, name] of ['wavy', 'curly', 'underCap', 'scarfChin', 'shoulder'].entries()) {
  const { stage, figure } = dressed(C.HAIR_EXAMPLES[name], { ...BODIES[n % 3], hands: n % 2 ? 'mitt' : 'articulated' });
  stage.position.set(2, 0, -1); // the pose is given in the frame of the stage, wherever that stands
  stage.rotation.y = 0.7;
  const surface = C.createHeadSurface(figure);
  for (const { hand, ...spot } of SPOTS) {
    const pose = figure.restPose({ x: 0.3, y: 0, z: 0, yaw: 0.5 });
    pose.head.yaw = 0.25;
    pose.head.pitch = 0.1;
    const laid = C.layHandOnHead(figure, surface, pose, hand, spot);
    const label = `${name}, hand ${hand} at ${spot.phi}`;
    ok(laid.gap > 0 && laid.gap < 0.003, `${label}: ${(laid.gap * 1000).toFixed(1)} mm`);
    ok(laid.strain < 1, `${label}: wrist strain ${laid.strain.toFixed(2)}`);
    const report = auditHair(figure, { touch: hand });
    ok(report.ok, `${label}\n${formatHairAudit(report)}`);
    const again = figure.restPose({ x: 0.3, y: 0, z: 0, yaw: 0.5 });
    Object.assign(again.head, pose.head);
    C.layHandOnHead(figure, surface, again, hand, { ...spot, turn: laid.turn, swivel: laid.swivel });
    assert.deepEqual(again.hands[hand].pos, pose.hands[hand].pos);
    rests++;
  }
  for (const x of [-0.12, -0.05]) {
    const pose = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    pose.hands[0].pos = [x * figure.scale, 1.60 * figure.scale, 0.05 * figure.scale];
    figure.applyPose(pose);
    figure.root.updateMatrixWorld(true);
    ok(surface.clearance(0) < -0.02, 'the hand was meant to be inside');
    ok(C.keepHandOffHead(figure, surface, pose, 0) >= 0.0019, `${name}: the hand stayed inside`);
    ok(auditHair(figure).ok, `${name}: the hand is still in the hair`);
  }
}
ok(Object.values(WRIST_RANGE).every((v) => v > 0));

// ── 7: the guard against dots ───────────────────────────────────────────────
{
  const plain = new T.MeshStandardMaterial({ vertexColors: true });
  ok(!hasSteadyVertexColors(plain));
  let ran = 0;
  plain.onBeforeCompile = () => { ran++; };
  steadyVertexColors(plain);
  ok(hasSteadyVertexColors(plain) && steadyVertexColors(plain) === plain);
  const { vertexShader, fragmentShader } = T.ShaderLib.standard;
  const shader = { vertexShader, fragmentShader };
  plain.onBeforeCompile(shader);
  ok(ran === 1 && shader.fragmentShader.includes('clamp( vColor.rgb') && shader.fragmentShader.includes('vec3 facing'), 'the guard is not in the shader');
  ok([shader.vertexShader, shader.fragmentShader].every((code) => /centroid varying vec[34] vColor/.test(code) && /centroid varying vec3 vNormal/.test(code)), 'colour and normal are still read outside');
  refuses(() => plain.onBeforeCompile({ vertexShader, fragmentShader: 'void main() {}' }), /has no/);
  refuses(() => steadyVertexColors(new T.MeshStandardMaterial()), /no vertex colors/);
}

// ── 8: glasses ──────────────────────────────────────────────────────────────
/** Points of the glasses, how close they come to the skull (negative inside), and how far back their arms reach. */
function glassesOf(figure) {
  const v = new T.Vector3();
  const out = { points: 0, parts: 0, nearest: Infinity, back: Infinity, front: -Infinity };
  for (const m of figure.head.children) {
    if (!/\.(lensFrame|temple|bridge)$/.test(m.name)) continue;
    m.updateMatrix();
    out.parts++;
    const p = m.geometry.attributes.position;
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(m.matrix);
      out.points++;
      out.nearest = Math.min(out.nearest, (Math.hypot(v.x / HEAD[0], v.y / HEAD[1], v.z / HEAD[2]) - 1) * HEAD[0]);
      out.back = Math.min(out.back, v.z);
      out.front = Math.max(out.front, v.z);
    }
  }
  return out;
}
let glassPoints = 0;
for (const options of [{}, { hat: 'flatcap', ...BODIES[0] }, { hat: 'fedora', ...BODIES[2] }]) {
  const { figure } = person({ glasses: true, ...options });
  const g = glassesOf(figure);
  glassPoints += g.points;
  equal(g.parts, 5);
  ok(g.nearest > 0.0005 && g.nearest < 0.004, `glasses ${(g.nearest * 1000).toFixed(1)} mm from the head`);
  ok(g.back < 0.005 && g.front < HEAD[2] + 0.012, 'the arms of the glasses end too early, or the lenses stand too far off');
}
{
  // The fault this check was written for: arms straight from the lens to the ear, through the temple
  const { figure } = person({ glasses: true });
  for (const m of figure.head.children.filter((o) => /\.temple$/.test(o.name))) figure.head.remove(m);
  for (const x of [-1, 1]) K.rod(figure.head, K.m.bronzeDark, [x * 0.064, 0.014, 0.1], [x * 0.098, 0.016, 0], 0.0018, 5).name = 'Head.temple';
  ok(glassesOf(figure).nearest < -0.002, 'arms through the head went unnoticed');
}

// ── 9: planted faults ───────────────────────────────────────────────────────
const found = [];
/** The check must be silent before the fault is planted, and name it afterwards. */
function plant(code, { figure }, spoil, options = {}) {
  ok(auditHair(figure, options.before ?? {}).ok, `${code}: not clean before the fault`);
  spoil(figure);
  const report = auditHair(figure, options.after ?? {});
  ok(codes(report).has(code), `${code} went unnoticed\n${formatHairAudit(report)}`);
  found.push(code);
}
const extra = (figure, path, width = 0.004, suffix = '') => {
  const part = createPartBuilder();
  lock(part, path, { width, thick: width, tint: () => [0.1, 0.1, 0.1] });
  figure.hair.meshes.push(part.mesh(K, figure.head, figure.hair.meshes[0].material, `${figure.name}.hair${suffix}`));
};
const shift = (mesh, x, y, z) => {
  mesh.geometry.translate(x, y, z);
};
plant('LOOSE_PART', dressed({ model: 'crop' }), (f) => extra(f, [[0, 0.20, 0], [0.02, 0.21, 0], [0.04, 0.20, 0]].map((p) => new T.Vector3(...p)), 0.01));
plant('IN_HEAD', dressed({ model: 'ponytail' }), (f) => shift(f.hair.meshes.find((m) => /length$/.test(m.name)), 0, -0.02, 0.11));
plant('IN_NECK', dressed({ model: 'plait' }), (f) => shift(f.hair.meshes.find((m) => /length$/.test(m.name)), 0, 0, 0.09));
// One thin strand beside the nose, the fault that every overlap check had passed
plant('OVER_FACE', dressed({ model: 'looseBun' }), (f) => extra(f, [[34, 0.7], [31, 0.4], [29, 0], [28, -0.4]].map(([phi, y]) => onSkull(unit(phi, y), 0.003))));
plant('THROUGH_HAT', dressed({ model: 'underCap', figure: { hat: 'flatcap' } }), (f) => {
  const { hat } = f;
  f.hat = null; // full curls grown without a thought for the hat
  C.dressHair(K, f, { model: 'curly', volume: 1.3 });
  f.hat = hat;
});
plant('THROUGH_CLOTHES', dressed({ model: 'shoulder' }), (f) => shift(f.hair.meshes.find((m) => /length$/.test(m.name)), 0, -0.05, 0.03));
plant('THROUGH_CLOTHES', dressed({ model: 'crop', face: 'fullBeard' }), (f) => shift(f.hair.meshes.find((m) => /beard$/.test(m.name)), 0, -0.05, 0));
const reach = (x, y, z) => (f) => {
  const pose = f.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  pose.hands[0].pos = [x, y, z].map((v) => v * f.scale);
  f.applyPose(pose);
};
plant('HAND_IN_HEAD', dressed({ model: 'crop' }), reach(-0.03, 1.60, 0.05));
{
  const it = dressed({ model: 'curly', volume: 1.5, short: false });
  const surface = C.createHeadSurface(it.figure);
  plant('HAND_IN_HAIR', it, (f) => {
    const pose = f.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    C.layHandOnHead(f, surface, pose, 0, { phi: -120, y: 0.03, gap: -0.022 });
  });
}
{
  const it = dressed({ model: 'underCap', figure: { hat: 'fedora' } });
  const surface = C.createHeadSurface(it.figure);
  plant('HAND_IN_HAT', it, (f) => {
    const pose = f.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    C.layHandOnHead(f, surface, pose, 0, { phi: -70, y: 0.12, gap: -0.030 });
  });
}
plant('NO_CONTACT', dressed({ model: 'crop' }), () => {}, { after: { touch: 0 } });
// Somebody else's hand counts as well
{
  const it = dressed({ model: 'crop' });
  const other = C.createFigure(K, it.stage, { name: 'Other', hair: 'bald', hands: 'articulated', height: 1.7, z: -0.45 });
  const options = { others: [other] };
  plant('HAND_IN_HEAD', it, () => {
    const pose = other.restPose({ x: 0, y: 0, z: -0.45, yaw: 0 });
    pose.hands[0].pos = [0, 1.60, -0.02];
    other.applyPose(pose);
  }, { before: options, after: options });
}
// A check that looks at nothing must not pass: a figure whose clothes and hands carry unknown names
plant('NOTHING_TESTED', dressed({ model: 'bob' }), (f) => f.root.traverse((o) => { if (/garment|collar|torso|skin/i.test(o.name)) o.name = 'x'; }));
{
  const { stage, figure } = dressed({ model: 'curly' });
  ok(auditVertexColors(stage).ok);
  figure.hair.meshes[0].material = figure.hair.meshes[0].material.clone(); // a clone loses the guard
  const report = auditVertexColors(stage);
  equal(report.faults[0]?.code, 'UNGUARDED_COLORS');
  ok(report.tested > 1000 && report.faults[0].narrow > 0);
  found.push('UNGUARDED_COLORS');
}
ok(Object.values(HAIR_LIMITS).every((v) => v > 0));
assert.deepEqual([...new Set(found)].sort(), [...HAIR_VIOLATION_CODES].sort(), 'a kind of fault was never planted');

const names = { head: 'head', face: 'face', hat: 'hat', collar: 'clothes', hands: 'hands' };
for (const [key, n] of Object.entries(total)) ok(n > 1000, `${key} measured only ${n} points`);
console.log(`points measured against ${Object.entries(total).map(([k, n]) => `${names[k]} ${n.toLocaleString('en')}`).join(', ')}`);
console.log(`${heads.length} heads on ${BODIES.length} figures in ${MOVES.length} poses, ${rests} resting hands, ${glassPoints} points of glasses, ${found.length + 1} planted faults found (${new Set(found).size + 1} kinds)`);
console.log(`[test_hair] PASS — ${checks} checks`);
