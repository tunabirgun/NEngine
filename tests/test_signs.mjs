/**
 * Ways of making a sign: brush hands and joined writing, ridged letters, weathering, trade pictures, the boards
 * themselves, and whether a camera sees them. Every audit is run on sound work and on planted faults.
 */

import assert from 'node:assert/strict';
import { THREE, applyCamSpec, createAtelier, createStageCamera } from '../src/core/index.js';
import * as S from '../src/library/streetscape/index.js';
import { Sheet } from '../src/library/streetscape/raster.js';
import { ridgeAt, ridgeEdges } from '../src/library/streetscape/ridge.js';
import { BRUSH_LETTERS, auditBrushLettering, auditManifolds, auditSignLegibility, auditSignsSeen, auditStreetscape, proveAudit } from '../src/validation/index.js';
import { BLADES, SIGNS, buildSigns } from '../showcase/sign_sheet.js';

const K = createAtelier();
let checks = 0;
const faults = new Set();
const yes = (value, message) => { checks++; assert(value, message); };
const same = (a, b, message) => { checks++; assert.deepEqual(a, b, message); };
const ok = (r, label) => { checks += typeof r.checked === 'number' ? r.checked : (r.checked.letters ?? 0) + (r.checked.pairs ?? 0) || (r.checked.signs ?? 1); assert(r.ok, `${label}: ${JSON.stringify(r.violations?.slice(0, 3))}`); };
const fails = (r, code) => { checks++; faults.add(code); assert(!r.ok && r.violations.some((v) => v.code === code), `expected ${code}, got ${r.violations.map((v) => v.code).slice(0, 4)}`); };
/** A proof by `proveAudit`: the sound case passes and every planted fault was found. */
const proven = (r, label) => { ok(r, label); checks += r.planted.length; for (const p of r.planted) p.codes.forEach((c) => faults.add(c)); };
const refused = (run, what) => { checks++; faults.add(`refused: ${what}`); assert.throws(run, RangeError, what); };
const test = (name, run) => { run(); console.log(`  ok  ${name}`); };

const TURKISH = 'ABCÇDEFGĞHIİJKLMNOÖPRSŞTUÜVYZ', SMALL = 'abcçdefgğhıijklmnoöprsştuüvyz';
/** A writer with one fault: change(stroke) moves or drops strokes of a line written properly. */
const faulty = (change) => (text, o) => { const t = S.strokeLine(text, o); return { ...t, strokes: t.strokes.map((s) => change(s) ?? s) }; };
const moved = (s, x, y) => ({ ...s, pts: s.pts.map(([a, b]) => [a + x, b + y]) });

test('every hand writes the whole Turkish and English alphabets, and joined writing joins', () => {
  same(S.HAND_KEYS.length, 7);
  const r = auditBrushLettering();
  ok(r, 'hands');
  yes(r.checked.letters > 400 && r.checked.pairs > 8000, JSON.stringify(r.checked));
  const few = { hands: ['script', 'quick'], letters: { capitals: 'AİĞŞ', small: 'aiğş', others: '1' } };
  const plant = (name, code, o) => ({ name, code, run: () => auditBrushLettering({ ...few, ...o }) });
  const proof = proveAudit(() => auditBrushLettering(few), [
    plant('a letter nobody writes', 'MISSING_LETTER', { letters: { capitals: 'A漢', small: 'a', others: '' } }),
    plant('a gap in joined writing', 'BROKEN_JOIN', { draw: faulty((s) => (s.i === 1 ? moved(s, 0.4, 0) : s)) }),
    plant('letters set too close', 'LETTERS_COLLIDE', { draw: faulty((s) => (s.i === 1 ? moved(s, -0.3, 0) : s)) }),
    plant('a dot that runs into its letter', 'MARK_TOUCHES', { draw: faulty((s) => (s.mark && !s.joined ? moved(s, 0, 0.2) : s)) }),
    plant('a cedilla in the air', 'LOOSE_TAIL', { draw: faulty((s) => (s.joined ? moved(s, 0, 0.2) : s)) }),
    plant('no hand at all', 'NOTHING_CHECKED', { hands: [] }),
  ], { name: 'auditBrushLettering' });
  proven(proof, 'brush lettering');
});

test('dotted and dotless i, plain and marked letters differ in every hand', () => {
  const ink = (hand, ch) => JSON.stringify(S.strokeContours(S.strokeLine(ch, { hand, cap: 1 })));
  for (const hand of S.HAND_KEYS) for (const [a, b] of ['Iİ', 'SŞ', 'GĞ', 'CÇ', 'OÖ', 'UÜ', ...(hand === 'script' ? ['ıi', 'sş', 'gğ', 'cç', 'oö', 'uü'] : [])]) yes(ink(hand, a) !== ink(hand, b), `${hand}: ${a} and ${b} look the same`);
  for (const hand of S.HAND_KEYS) { // letters of a decomposed text are the same letters
    same(ink(hand, 'ÇİĞ'.normalize('NFD')), ink(hand, 'ÇİĞ'), hand);
    same(S.missingStrokes(hand, 'ÀÁÂÃÄÅÇÈÉÊËÌÍÎÏÑÒÓÔÕÖÙÚÛÜÝŐŰČŠŽĄĘŘȘȚ'), [], hand);
  }
  for (const hand of S.HAND_KEYS.filter((k) => k !== 'script')) { // the dot of a capital İ stays under the line of the capitals
    const [top] = S.strokeReach(S.strokeCaps('İ', { hand, cap: 1, dance: 0 })), [open] = S.strokeReach(S.strokeCaps('İ', { hand, cap: 1, dance: 0, dotInside: false }));
    yes(top > -1.04 && open < -1.1, `${hand} ${top} ${open}`);
  }
  refused(() => S.strokeCaps('漢', {}), 'a letter no hand writes');
  refused(() => S.strokeCaps('A', { hand: 'nobody' }), 'an unknown hand');
  refused(() => S.registerHand('quick', {}), 'a hand that exists');
  refused(() => S.registerHand('broken', { s: 2 }), 'a brush wider than the letter');
  S.registerHand('test_hand', { W: 0.5, s: 0.1 });
  yes(S.strokeCaps('AB', { hand: 'test_hand', cap: 0.1 }).width > 0);
});

test('a line fits its width, is widened on request and repeats exactly', () => {
  for (const hand of S.HAND_KEYS) for (const width of [0.2, 0.6, 3]) {
    const t = S.strokeLine('Çarşı'.toUpperCase(), { hand, cap: 0.1, width }), f = S.strokeLine('ÇARŞI', { hand, cap: 0.1, width, fill: true }), plain = S.strokeLine('ÇARŞI', { hand, cap: 0.1 });
    yes(t.width <= width + 1e-9 && t.width <= plain.width + 1e-9); yes(f.width <= width + 1e-9 && f.width >= t.width - 1e-9 && f.width <= plain.width * 1.4 + 1e-9);
    same(S.strokeLine('ÇARŞI', { hand, cap: 0.1, width }), S.strokeLine('ÇARŞI', { hand, cap: 0.1, width }));
  }
  const w = S.strokeWidths(S.strokeScript('l', { cap: 1 }).strokes[0]);
  yes(Math.max(...w) > 2.2 * w[2], 'the brush does not press on the way down');
});

test('ridged letters take their light from the nearest outline, in every face', () => {
  for (const face of S.FACE_KEYS) {
    const t = S.setText(face, TURKISH, { cap: 0.1 });
    for (const g of t.glyphs) {
      const E = ridgeEdges(g.contours), P = g.contours.flat(), box = [0, 1].map((k) => [Math.min(...P.map((p) => p[k])), Math.max(...P.map((p) => p[k]))]);
      let n = 0;
      for (let i = 1; i < 8; i++) for (let j = 1; j < 8; j++) { // a step along the normal leads out of the letter, a shorter one does not
        const x = box[0][0] + ((box[0][1] - box[0][0]) * i) / 8, y = box[1][0] + ((box[1][1] - box[1][0]) * j) / 8, { distance, normal } = ridgeAt(E, x, y);
        if (!Number.isFinite(distance) || distance < 1e-4) continue;
        n++; if (Math.abs(Math.hypot(...normal) - 1) > 1e-9) assert.fail(`${face} ${g.ch}: normal is not of unit length`);
      }
      yes(E.length >= 3 && n > 0, `${face} ${g.ch}`);
    }
  }
  const halves = (sun) => { const s = new Sheet(0.1, 0.14, 1000); s.each(() => [0, 0, 0]); const t = S.setText('grotesque', 'l', { cap: 0.1 }), P = t.contours.flat().map((p) => p[0]), mid = (Math.min(...P) + Math.max(...P)) / 2 + 0.03; S.paintRidged(s, t, 0.03, 0.12, { sun }); const at = (d) => s.data[(70 * s.W + Math.round((mid + d) * 1000)) * 4]; return at(-0.005) - at(0.005); };
  yes(halves([-1, 0]) > 40, 'the side towards the sun is not lighter'); yes(halves([1, 0]) < -40, 'light from the other side'); yes(Math.abs(halves([0, -1])) < 6, 'light along the limb');
});

const sheetOf = (colour) => { const s = new Sheet(0.6, 0.3, 300); s.each(() => colour); return s; };
const changed = (a, b) => { let n = 0; for (let i = 0; i < a.data.length; i += 4) if (Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]) > 24) n++; return n; };
test('each effect of the weather marks the sheet, more of it more, none of it not at all', () => {
  const base = [190, 60, 50], nails = [[0.03, 0.03], [0.57, 0.03]];
  same(S.WEATHER_EFFECTS.length, 8);
  for (const key of S.WEATHER_EFFECTS) {
    const run = (a, seed = 4) => S.weatherSheet(sheetOf(base), [[key, a]], { nails, seed }), clean = sheetOf(base), n = [0, 0.3, 1].map((a) => changed(clean, run(a)));
    yes(n[0] === 0 && n[2] > 0 && n[2] >= n[1], `${key} ${n}`); same(changed(run(0.8), run(0.8)), 0, `${key} is not repeatable`);
  }
  const fade = (c) => { const s = S.weatherSheet(sheetOf(c), [['sun', 1]]); let d = 0; for (let i = 0; i < s.data.length; i += 4) d += Math.abs(s.data[i] - c[0]) + Math.abs(s.data[i + 1] - c[1]) + Math.abs(s.data[i + 2] - c[2]); return d; };
  yes(fade([190, 40, 40]) > 1.5 * fade([40, 40, 190]), 'red does not fade faster than blue');
  const all = [0, 0, 0.6, 0.3], whole = S.weatherSheet(sheetOf(base), [['breaks', 1]], { keepOff: [-1, -1, 3, 3] });
  same(changed(whole, sheetOf(base)), 0, `breaks inside a protected field ${all}`);
  same(S.weatherOf(S.evalAgeing('oil_paint_tin', { years: 0 })).reduce((a, [, q]) => a + q, 0), 0);
  refused(() => S.weatherSheet(sheetOf(base), [['hail', 0.5]]), 'an unknown effect'); refused(() => S.weatherSheet(sheetOf(base), [['sun', 2]]), 'too much of an effect');
  refused(() => S.registerWeather('sun', () => {}), 'an effect that exists');
});

test('trade pictures paint within their square', () => {
  same(S.PICTURE_KEYS.length, 8);
  for (const key of S.PICTURE_KEYS) { const s = new Sheet(1.6, 1.6, 100); S.drawPicture(s, key, 0.8, 0.8, 1); let n = 0, out = 0; for (let y = 0; y < s.H; y++) for (let x = 0; x < s.W; x++) if (s.data[(y * s.W + x) * 4 + 3] > 20) { n++; if (Math.max(Math.abs(x - 80), Math.abs(y - 80)) > 62) out++; } yes(n > 400 && out === 0, `${key} ${n} ${out}`); }
  refused(() => S.drawPicture(new Sheet(1, 1, 10), 'nothing', 0, 0, 1), 'an unknown picture'); refused(() => S.registerPicture('key', () => {}), 'a picture that exists');
});

const CRAFTS = ['brushed_tin', 'script_panel', 'domed_enamel', 'ridged_glass', 'film_panel', 'shaped_blade', 'district_plate', 'house_number', 'hand_prices', 'window_brush', 'felt_card', 'tray_sign'];
test('the boards are closed, legible for years and take Turkish texts', () => {
  for (const variant of CRAFTS) for (const years of variant === 'felt_card' ? [0, 0.3] : [0, 12, 30]) {
    const root = new THREE.Group(), g = S.createSign(K, root, { variant, years }); ok(auditSignLegibility(root), `${variant} after ${years} years`); ok(auditManifolds(root), variant);
    yes(g.userData.nx.sign.fields.length > 0, `${variant} does not say where its lettering stands`);
  }
  const lines = [{ text: 'GÖĞÜŞ' }, { text: 'ÇIĞLIK İŞİ' }], script = [{ text: 'Ilık Çığ', hand: 'script' }];
  for (const [variant, o] of [['brushed_tin', { lines, side: [{ text: 'ŞÖLEN' }] }], ['script_panel', { lines: script }], ['domed_enamel', { lines }], ['ridged_glass', { text: 'ÇĞİÖŞÜ', sub: 'ÖĞÜŞ' }], ['film_panel', { lines: [{ text: 'ÇĞİ' }], side: [{ text: 'ÖŞÜ' }] }], ['shaped_blade', { lines }], ['district_plate', { text: 'ÖĞÜŞ', sub: 'ÇIKMAZI' }], ['hand_prices', { rows: [['ÇİĞ BÖREK', '45'], ['ŞÜKÜFE', '9']] }], ['window_brush', { lines: script }], ['felt_card', { lines, years: 0 }], ['tray_sign', { lines: [{ text: 'ÇÖP ŞİŞ' }, { text: 'ĞÜZ' }] }]]) {
    const root = new THREE.Group(); S.createSign(K, root, { variant, years: 5, ...o }); ok(auditSignLegibility(root), `${variant} in Turkish`);
    refused(() => S.createSign(K, new THREE.Group(), { variant, ...(o.text ? { sub: '漢' } : o.rows ? { rows: [['漢', '1']] } : { lines: [{ text: '漢', hand: 'square' }] }), ...(variant === 'district_plate' ? { text: '漢' } : {}) }), 'a letter the sign cannot carry');
  }
  { const root = new THREE.Group(); S.createSign(K, root, { variant: 'brushed_tin', ink: '#DDDFC8', lines: [{ text: 'PALE' }], side: null }); fails(auditSignLegibility(root), 'LOW_CONTRAST'); }
});

test('a board of any outline points away from the wall on both sides', () => {
  const faces = (shape) => { const atlas = S.createSheetAtlas(K, { width: 1024 }), root = new THREE.Group(), g = S.createSign(K, root, { variant: 'shaped_blade', shape, atlas }), { faces: n } = atlas.finish(root); return { n, g }; };
  const even = faces('shield').n;
  same(faces('disc').n, even); same(faces('arch').n, even); same(faces('tongue').n, even + 1); // a mirrored outline needs a sheet of its own
  const far = (y) => { const { g } = faces({ outline: (w, h) => [[0, 0], [w * 0.7, 0], [w, h / 2], [w * 0.7, h], [0, h]] }); let z = 0; g.updateMatrixWorld(true); const v = new THREE.Vector3(); g.traverse((o) => { if (!o.isMesh || o.material.name === 'sheet.metal') return; const p = o.geometry.attributes.position; for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld); if (Math.abs(v.y - y) < 0.01) z = Math.max(z, v.z); } }); return z; };
  yes(far(0) > far(-0.28) + 0.1, 'the point turns towards the wall');
  refused(() => faces('cloud'), 'an unknown outline');
});

test('every sign says where its lettering stands', () => {
  const ray = new THREE.Raycaster();
  for (const variant of S.SIGN_KEYS) {
    const root = new THREE.Group(), g = S.createSign(K, root, { variant, y: 1.7, x: 0.4, yaw: 0.6 }), { fields, text } = g.userData.nx.sign;
    root.updateMatrixWorld(true);
    yes(!text || fields.length > 0, `${variant} does not say where "${text}" stands`);
    if (text) ok(auditSignsSeen(root, { view: { direction: variant.includes('blade') ? [Math.cos(0.6), 0.1, -Math.sin(0.6)] : [Math.sin(0.6), 0.1, Math.cos(0.6)] } }), `${variant} hides its own lettering`);
    for (const f of fields) {
      const [a, b, c] = f.map((q) => new THREE.Vector3(...q).applyMatrix4(g.matrixWorld)), n = c.clone().sub(a).cross(b.clone().sub(a)).normalize(), mid = b.clone().add(c).multiplyScalar(0.5);
      ray.set(mid.clone().addScaledVector(n, 0.5), n.clone().negate()); const hit = ray.intersectObject(root, true)[0];
      yes(hit && Math.abs(hit.distance - 0.5) < 0.09, `${variant}: lettering ${text} is not on the drawn surface (${hit?.distance})`);
    }
  }
});

test('the showcase wall: all signs hold, read and are seen; hidden ones are found', () => {
  const root = new THREE.Group(); buildSigns(K, root);
  ok({ ...auditStreetscape(root), checked: SIGNS.length + BLADES.length }, 'wall');
  const view = { direction: [0.24, 0.17, 0.96] }, free = auditSignsSeen(root, { view });
  ok(free, 'seen'); yes(free.checked.signs >= 16 && free.checked.rays >= 48 * free.checked.signs, JSON.stringify(free.checked));
  const block = K.solid(K.mesh(root, new THREE.BoxGeometry(0.9, 0.5, 0.05), K.mat('#777777', 0.9, 0), -1.95, 2.95, 9)); block.name = 'cart roof';
  const evaluate = (f) => { block.position.z = f === 30 ? 0.6 : -4; }, loop = { view, evaluate, frames: [0, 10, 20, 30, 40] };
  const r = auditSignsSeen(root, loop); fails(r, 'COVERED');
  const tin = r.signs.find((s) => s.id === 'tin');
  yes(tin.at === 30 && tin.lowest < 0.7 && tin.by[0].includes('cart roof'), JSON.stringify(tin)); same(r.violations.length, 1, 'only the covered sign is reported');
  ok(auditSignsSeen(root, { ...loop, spare: 0.25 }), 'one frame in five may be covered');
  block.material = K.mat('#8899AA', 0.1, 0, { unique: true, transparent: true, opacity: 0.2 }); ok(auditSignsSeen(root, loop), 'glass hides nothing');
  ok(auditSignsSeen(root, { view: { position: [0.5, 2, 9] }, names: ['tin', 'script'] }), 'from one point');
  proven(proveAudit(() => auditSignsSeen(root, { view, names: ['tin'] }), [
    { name: 'a cart roof in front', code: 'COVERED', plant: () => { const m = block.material, z = block.position.z; block.material = K.mat('#777777', 0.9, 0); block.position.z = 0.6; return () => { block.material = m; block.position.z = z; }; } },
    { name: 'a name no sign has', code: 'UNKNOWN_SIGN', run: () => auditSignsSeen(root, { view, names: ['tin', 'nowhere'] }) },
    { name: 'a camera behind the wall', code: 'FACES_AWAY', run: () => auditSignsSeen(root, { view: { direction: [0, 0, -1] }, names: ['tin'] }) },
    { name: 'a scene without signs', code: 'NOTHING_CHECKED', run: () => auditSignsSeen(new THREE.Group(), { view }) },
  ], { name: 'auditSignsSeen' }), 'hidden signs');
  refused(() => auditSignsSeen(root, {}), 'no camera'); refused(() => auditSignsSeen(root, { view, frames: [0, 1] }), 'a loop nobody moves');
});

test('single-sided walls block only from their drawn side, under parallel and perspective cameras', () => {
  const root = new THREE.Group();
  const sign = S.createSign(K, root, { variant: 'brushed_tin', x: 0, y: 2.0, z: 0, lines: [{ text: 'BAKERY' }] });
  sign.name = 'bakerySign';
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(4, 2), new THREE.MeshStandardMaterial({ color: '#555555', side: THREE.FrontSide }));
  wall.name = 'frontSideAwning';
  wall.position.set(0, 2.0, 0.8);
  root.add(wall);
  const ortho = createStageCamera();
  applyCamSpec(ortho, { target: [0, 2.0, 0], azimuth: 0, elevation: 0, halfHeight: 2, distance: 10 }, 16 / 9);
  const persp = new THREE.PerspectiveCamera(40, 16 / 9, 0.1, 40);
  persp.position.set(0, 2.0, 8);
  persp.lookAt(0, 2.0, 0);
  const views = [
    ['parallel direction', { view: { direction: [0, 0, 1] } }],
    ['perspective position', { view: { position: [0, 2.0, 8] } }],
    ['parallel camera', { camera: ortho, width: 1280, height: 720 }],
    ['perspective camera', { camera: persp, width: 1280, height: 720 }],
  ];
  for (const [label, opts] of views) {
    // Clean case: undrawn FrontSide wall facing away from camera leaves sign readable
    wall.rotation.y = Math.PI;
    const before = wall.material.side;
    const proof = proveAudit(
      () => auditSignsSeen(root, { ...opts, names: ['bakerySign'] }),
      [{ name: `FrontSide wall facing camera (${label})`, code: 'COVERED', plant: () => { wall.rotation.y = 0; return () => { wall.rotation.y = Math.PI; }; } }],
      { name: 'auditSignsSeen' },
    );
    proven(proof, label);
    same(wall.material.side, before, `${label}: material side mutated`);
    yes(proof.signs[0].mean === 1, `${label}: undrawn wall hid sign`);
  }
  // Switched-off stage throws a clear message
  root.visible = false;
  refused(() => auditSignsSeen(root, { view: { direction: [0, 0, 1] }, names: ['bakerySign'] }), 'switched-off stage');
  root.visible = true;

  // Mirrored sign (scale.x = -1) still faces the camera and is not falsely marked FACES_AWAY
  wall.visible = false;
  sign.scale.x = -1;
  const mirroredProof = proveAudit(
    () => auditSignsSeen(root, { camera: ortho, width: 1280, height: 720, names: ['bakerySign'] }),
    [{ name: 'wall before mirrored sign', code: 'COVERED', plant: () => { wall.visible = true; wall.rotation.y = 0; return () => { wall.visible = false; }; } }],
    { name: 'auditSignsSeen' },
  );
  proven(mirroredProof, 'mirrored sign');
  sign.scale.x = 1;
});

console.log(`signs: ${checks} checks, ${faults.size} kinds of planted fault found, ${[...BRUSH_LETTERS.capitals, ...BRUSH_LETTERS.small].length} letters`);
