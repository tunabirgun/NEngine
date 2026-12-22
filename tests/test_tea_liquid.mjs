#!/usr/bin/env node
/**
 * NEngine Tea Liquid Test Suite (`clearTea`, `teaPath`, `teaLight`, the material side of `createTeaSet`)
 *
 * The picture itself needs a GPU; here the same sight line is followed on the CPU and the draw setup checked:
 *   1. Path lengths match the exact chord of the glass at three heights and three fills
 *   2. The belly is deeper than the waist, a fuller glass deeper than an emptier one, seen from above
 *   3. No light is counted twice: a wall seen through the surface is left to the surface
 *   4. Colour: every depth lets through more red than green than blue, and darker with depth
 *   5. Both passes multiply or add, write no depth and cast no shadow, so order does not matter
 *   6. The surface follows fill and tilt; the warm patch lies on the saucer, never under it
 *   7. Negative controls for 1, 3, 5 and 6
 */

import assert from 'node:assert/strict';
import * as T from 'three';
import { createAtelier, createTheme } from '../src/core/index.js';
import * as C from '../src/characters/index.js';

let checks = 0;
const ok = (value, message) => { checks++; assert.ok(value, message); };
const G = C.TEA_GLASS;
const wall = (y) => C.teaGlassRadius(y) - 0.0014;
const vessel = { wall, floor: G.floor, high: G.height };
const level = (share) => C.teaLevelFor(share * C.TEA_CAPACITY, 0);
const FILLS = [0.84, 0.45, 0.2];

// 1. Across the axis at a height the path is the inner width there.
const straight = (y, share, o = vessel) => C.teaPath([-wall(y), y, 0], [1, 0, 0], { ...o, level: level(share) });
for (const [y, fill] of [[0.021, 0.84], [0.046, 0.84], [0.060, 0.84], [0.021, 0.45], [0.018, 0.45], [0.0125, 0.2]]) {
  ok(Math.abs(straight(y, fill) - 2 * wall(y)) < 0.0035, `path at ${y} m, fill ${fill}: ${straight(y, fill).toFixed(4)} for ${(2 * wall(y)).toFixed(4)}`);
}
ok(straight(0.070, 0.45) < 0.001, 'no tea above the surface');

// 2. and 4.
const seen = (path) => C.TEA_ABSORPTION.map((a) => Math.exp(-a * path));
ok(straight(0.021, 0.84) > straight(0.046, 0.84) + 0.006, 'the belly is deeper than the waist');
const above = (share) => C.teaPath([0, level(share), 0], [0, -1, 0], { ...vessel, level: level(share) });
ok(above(0.84) > above(0.45) && above(0.45) > above(0.2), 'a fuller glass is deeper from above');
let last = [1, 1, 1];
for (const path of [0.004, 0.015, 0.03, 0.046]) {
  const c = seen(path);
  ok(c[0] > c[1] && c[1] > c[2], `red before green before blue at ${path} m`);
  ok(c.every((v, i) => v < last[i]), `darker with depth at ${path} m`);
  last = c;
}
ok(seen(0.046)[0] > 0.3 && seen(0.046)[1] < 0.08, 'a full belly over white is red-amber');

// 3. From 30 degrees above, points of the lower back wall lie behind the surface.
const down = [0, -Math.sin(Math.PI / 3), Math.cos(Math.PI / 3)];
for (const fill of FILLS) {
  const y = G.floor + 0.004;
  ok(C.teaPath([0, y, wall(y)], down, { ...vessel, level: level(fill) }) === -1, `fill ${fill}: a wall behind the tea is not drawn again`);
  ok(C.teaPath([0, level(fill), 0], down, { ...vessel, level: level(fill) }) > 0, `fill ${fill}: the surface itself is drawn`);
}

// 5. and 6. The set as built.
const K = createAtelier(createTheme('night_study'));
const stage = new T.Group();
const sun = [0.42, 0.79, 0.45];
const set = C.createTeaSet(K, stage, { fill: 0.84, sun });
K.applyShadowDefaults(stage);
stage.updateMatrixWorld(true);
const passes = [];
stage.traverse((o) => { if (o.isMesh && /\.tea(\.glow)?$/.test(o.name)) passes.push(o); });
const orderFree = (m) => m.transparent && !m.depthWrite && m.blending === T.CustomBlending && m.blendEquation === T.AddEquation
  && ((m.blendSrc === T.ZeroFactor && m.blendDst === T.SrcColorFactor) || (m.blendSrc === T.OneFactor && m.blendDst === T.OneFactor));
ok(passes.length === 2, `two passes, found ${passes.length}`);
for (const o of passes) {
  ok(orderFree(o.material), `${o.name}: multiplies or adds and writes no depth`);
  ok(!o.castShadow && !o.receiveShadow, `${o.name}: no solid shadow`);
}
ok(passes[0].renderOrder < passes[1].renderOrder, 'light is taken out before it is added');
stage.traverse((o) => { if (o.isMesh && /\.glass\.(body|rim|foot)$/.test(o.name)) ok(!o.material.transmission && !o.material.depthWrite, `${o.name}: never hides the tea`); });

const uniforms = passes[0].material.uniforms;
const levels = FILLS.map((fill) => { set.glass.userData.api.setTea(fill * C.TEA_CAPACITY); return uniforms.uLevel.value; });
ok(levels[0] > levels[1] && levels[1] > levels[2], 'the shader follows the fill');
set.glass.userData.api.setTea(0.45 * C.TEA_CAPACITY, new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), 0.6));
ok(Math.abs(uniforms.uUp.value.angleTo(new T.Vector3(0, 1, 0)) - 0.6) < 1e-6, 'the shader follows the tilt');
ok(passes[1].material.uniforms.uUp.value.equals(uniforms.uUp.value), 'both passes share one surface');

const lift = (mesh) => { const p = mesh.geometry.attributes.position; let low = Infinity; for (let i = 0; i < p.count; i++) low = Math.min(low, p.getY(i) - C.teaSaucerTop(Math.hypot(p.getX(i), p.getZ(i)))); return low; };
const patch = stage.getObjectByName(`${set.id}.saucer.light`);
ok(lift(patch) > 0, `the warm patch lies on the saucer (${(lift(patch) * 1000).toFixed(2)} mm)`);
{ const p = patch.geometry.attributes.position; let x = 0; let z = 0; for (let i = 0; i < p.count; i++) { x += p.getX(i); z += p.getZ(i); } ok(x * sun[0] + z * sun[2] < 0, 'and away from the sun'); }

// 7. Controls.
ok(Math.abs(straight(0.021, 0.84, { ...vessel, wall: () => 0.015 }) - 2 * wall(0.021)) > 0.0035, 'control: a wrong profile is caught');
ok(C.teaPath([0, G.floor + 0.004, wall(G.floor + 0.004)], down, { ...vessel, level: G.floor + 0.0041 }) !== -1, 'control: with no tea in front the wall is drawn');
ok(!orderFree(new T.MeshStandardMaterial({ transparent: true, opacity: 0.7 })), 'control: flat opacity is caught');
patch.geometry.translate(0, -0.002, 0);
ok(lift(patch) < 0, 'control: a patch under the saucer is caught');

console.log(`[nengine:tea_liquid] PASS (${checks} checks, ${FILLS.length} fills)`);
