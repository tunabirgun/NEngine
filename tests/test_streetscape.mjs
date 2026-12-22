/**
 * Streetscape: signs, lettering, street lamps, fixings and patched surfaces.
 * Every behaviour is checked under at least three conditions, and every audit with a defect it must catch.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { THREE, createAtelier } from '../src/core/index.js';
import { collectEmitters } from '../src/core/emitter_tags.js';
import { measureBody } from '../src/library/bodies.js';
import * as S from '../src/library/streetscape/index.js';
import {
  auditClearance, auditLineEnds, auditManifolds, auditMounting, auditSignLegibility, auditStreetEra,
  auditStreetscape, auditTransforms, auditWalkableRepairs,
} from '../src/validation/index.js';

const K = createAtelier();
const ok = (r, label) => assert(r.ok, `${label}: ${JSON.stringify(r.violations?.slice(0, 2) ?? r)}`);
const fails = (r, code) => { assert(!r.ok, `expected ${code}`); assert(r.violations.some((v) => v.code === code), `expected ${code}, got ${r.violations.map((v) => v.code)}`); };
const block = (root, w, h, d, x, y, z) => { const m = K.solid(K.mesh(root, new THREE.BoxGeometry(w, h, d), K.mat('#999999', 0.9, 0), x, y, z)); m.name = 'block'; return m; };
const wallBehind = (root, gap = 0) => block(root, 12, 9, 0.2, 0, 2.5, -0.1 - gap);
const paintOf = (root) => { let map = null; root.traverse((o) => { map ??= o.material?.map ?? null; }); return map.image; };
function digest(root) {
  const h = createHash('sha256');
  root.updateMatrixWorld(true);
  root.traverse((o) => { if (!o.isMesh) return; h.update(Buffer.from(new Float64Array(o.matrixWorld.elements).buffer)); for (const k of ['position', 'uv']) h.update(Buffer.from(new Float32Array(o.geometry.attributes[k].array).buffer)); });
  h.update(paintOf(root).data);
  return h.digest('hex');
}
let passed = 0;
const test = (name, run) => { run(); passed++; console.log(`  ok  ${name}`); };

test('every face sets the letters of the European Latin alphabets', () => {
  const alphabets = {
    turkish: 'ABCÇDEFGĞHIİJKLMNOÖPRSŞTUÜVYZabcçdefgğhıijklmnoöprsştuüvyz',
    german: 'ÄÖÜäöüß', polish: 'ĄĆĘŁŃÓŚŹŻąćęłńóśźż', czech: 'ÁČĎÉĚÍŇÓŘŠŤÚŮÝŽáčďéěíňóřšťúůýž',
    romanian: 'ĂÂÎȘȚăâîșț', french: 'ÀÂÆÇÉÈÊËÎÏÔŒÙÛÜŸàâæçéèêëîïôœùûüÿ', portuguese: 'ÃÕÁÉÍÓÚÂÊÔãõáéíóúâêô',
    icelandic: 'ÐÞÆÖðþæö', hungarian: 'ŐŰőű', latvian: 'ĀČĒĢĪĶĻŅŠŪŽāčēģīķļņšūž', maltese: 'ĊĠĦŻċġħż', signs: '0123456789.,:;!?&()-/',
  };
  assert.equal(S.FACE_KEYS.length, 14);
  for (const face of S.FACE_KEYS) for (const [name, letters] of Object.entries(alphabets)) {
    assert.deepEqual(S.missingGlyphs(face, letters), [], `${face} lacks ${name} letters`);
    assert(S.setText(face, letters, { cap: 0.1 }).contours.length >= [...letters].length);
  }
  // dotted and dotless i, plain and marked letters are different drawings in every face
  for (const face of S.FACE_KEYS) for (const [a, b] of [['I', 'İ'], ['i', 'ı'], ['S', 'Ş'], ['g', 'ğ']]) assert.notDeepEqual(S.setText(face, a).contours, S.setText(face, b).contours, `${face}: ${a} and ${b} look the same`);
  // failing control: a letter no face has
  assert.deepEqual(S.missingGlyphs('roman', 'A漢'), ['漢']);
  assert.throws(() => S.setText('roman', '漢'), RangeError);
  assert.throws(() => S.createSign(K, null, { variant: 'tin_board', face: 'slab', text: '漢' }), RangeError);
});

test('case follows the language, not the host', () => {
  for (const [text, locale, want] of [['kilim ışığı', 'tr', 'KİLİM IŞIĞI'], ['kilim', 'en', 'KILIM'], ['Lilie', 'de-AT', 'LILIE'], ['bakı', 'az', 'BAKI']]) assert.equal(S.upper(text, locale), want);
  for (const [text, locale, want] of [['IŞIK İPLİK', 'tr', 'ışık iplik'], ['INN', 'en', 'inn'], ['ISI', 'tr-TR', 'ısı']]) assert.equal(S.lower(text, locale), want);
  assert.equal(S.upper('Straße', 'de'), 'STRASSE');
  assert.notEqual(S.upper('iplik', 'en'), S.upper('iplik', 'tr'));
});

test('lettering fits its board and rejects unknown faces', () => {
  for (const [face, text, width] of [['roman', 'IRONMONGER', 1.2], ['script', 'Şekerci', 0.5], ['condensed', 'MM', 0.05]]) {
    const t = S.fitText(face, text, width, { cap: 0.3 });
    assert(t.width <= width + 1e-9 && t.cap <= 0.3 && t.cap > 0);
  }
  assert.throws(() => S.setText('nosuch', 'A'), RangeError);
  assert.throws(() => S.registerFace('roman', { cap: 1, parts: [], glyphs: {} }), RangeError);
});

test('all sign variants: closed solids, legible, held by a wall, mass as registered', () => {
  assert(S.SIGN_KEYS.length >= 37);
  for (const variant of S.SIGN_KEYS) {
    const root = new THREE.Group(), g = S.createSign(K, root, { variant, name: `sign.${variant}`, y: 2 });
    wallBehind(root);
    const report = auditStreetscape(root);
    ok(report, variant); ok(auditManifolds(root), variant); ok(auditTransforms(root), variant);
    const { mount, mounts, contrast, text } = g.userData.nx.sign;
    if (text) assert(contrast >= 3, `${variant} ${contrast}`);
    if (['screwed', 'bracket', 'hung'].includes(mount)) assert(mounts.length > 0, variant);
    let draws = 0;
    g.traverse((o) => { if (o.isMesh) draws++; });
    assert(draws <= 3, `${variant} takes ${draws} draws`);
    const row = S.SIGN_VARIANTS[`sign.${variant}`], matter = S.signMatter(variant);
    if (row.form !== 'painted') { const m = measureBody(g, matter).mass; assert(Math.abs(m - row.mass.value) <= 0.03 * m + 0.01, `${variant}: ${m} kg against ${row.mass.value}`); }
  }
});

test('contrast is measured on the painted, aged sheet', () => {
  for (const [variant, years] of [['tin_board', 0], ['enamel_trade', 25], ['plastic_plate', 10]]) {
    const root = new THREE.Group();
    S.createSign(K, root, { variant, years });
    const r = auditSignLegibility(root);
    assert.equal(r.checked, 1); ok(r, `${variant} after ${years} years`);
  }
  // failing controls: ink like its ground, and lettering nobody has painted yet
  for (const [ground, ink] of [['#CFC19C', '#B5A988'], ['#24452C', '#2E5238'], ['#8E3026', '#7A2A26']]) {
    const root = new THREE.Group();
    S.createSign(K, root, { variant: 'tin_board', ground, ink, accent: ink });
    fails(auditSignLegibility(root), 'LOW_CONTRAST');
  }
  { const root = new THREE.Group(); S.createSign(K, root, { variant: 'plastic_plate', years: 60 }); fails(auditSignLegibility(root), 'LOW_CONTRAST'); } // its small red line has faded
  // accents and cedillas stay on the board; a line painted too low is caught
  for (const [variant, text] of [['tin_board', 'Çiçekçi Şükrü'], ['gilded_fascia', 'ÅŠŻÇ ĞÜZEL'], ['street_plate', 'ÖĞÜŞ']]) {
    const root = new THREE.Group(), g = S.createSign(K, root, { variant, text });
    ok(auditSignLegibility(root), text); assert(g.userData.nx.sign.margin > 0.02, `${text} ${g.userData.nx.sign.margin}`);
  }
  for (const text of ['ÇINARLI', 'ŞEYH ÇIĞ', 'GÖĞÜŞ']) { // cedillas over the breve of the next line
    const root = new THREE.Group(), g = S.createSign(K, root, { variant: 'street_plate_banded', text, sub: 'SOKAĞI' });
    ok(auditSignLegibility(root), text); assert(g.userData.nx.sign.margin > 0.008, `${text} ${g.userData.nx.sign.margin}`);
  }
  { const root = new THREE.Group(); S.createSign(K, root, { variant: 'painted_shutter', text: 'Yorgancı', sub: 'HALLAÇ · YASTIK' }); ok(auditSignLegibility(root), 'second line under a tail'); }
  for (const lift of [-0.02, 0.001, 0.1]) {
    const root = new THREE.Group(); S.createSign(K, root, { variant: 'taped_notice', lines: [{ text: 'Çay', face: 'grotesque', cap: 0.46 * 0.7 + lift, wobble: 0, ink: '#8E211B' }], w: 1.2 });
    fails(auditSignLegibility(root), 'CUT_OFF');
  }
  { const root = new THREE.Group(); S.createSign(K, root, { variant: 'taped_notice', h: 0.6, lines: [{ text: 'ŞŞŞ', face: 'grotesque', cap: 0.05, wobble: 0 }, { text: 'ĞĞĞ', face: 'grotesque', cap: 0.07, wobble: 0 }] }); fails(auditSignLegibility(root), 'CUT_OFF'); } // two lines set too close
  // a new plate has no chips, an old one has
  const chips = (years) => { const root = new THREE.Group(); S.createSign(K, root, { variant: 'enamel_trade', years }); const { data } = paintOf(root); let n = 0; for (let i = 0; i < data.length; i += 4) if (data[i] > 90 && data[i] > data[i + 1] * 1.4 && data[i + 1] > data[i + 2]) n++; return n; };
  const [fresh, some, many] = [0, 25, 70].map(chips);
  assert(fresh === 0 && some > 50 && many > some, `${[fresh, some, many]}`);
  const root = new THREE.Group(), atlas = S.createSheetAtlas(K, { width: 1024 });
  S.createSign(K, root, { variant: 'tin_board', atlas });
  fails(auditSignLegibility(root), 'NOT_PAINTED');
  atlas.finish(root);
  ok(auditSignLegibility(root), 'finished atlas');
});

test('fixings meet the wall, and a sign held off it is caught', () => {
  for (const variant of ['street_plate', 'hanging_blade', 'plank']) {
    const root = new THREE.Group(), g = S.createSign(K, root, { variant, name: variant, y: 2, x: 0.4 });
    fails(auditMounting(root), 'FLOATING'); // no wall at all
    const wall = wallBehind(root);
    ok(auditMounting(root), variant);
    wall.position.z -= 0.05; fails(auditMounting(root), 'FLOATING'); wall.position.z += 0.05;
    g.userData.nx.sign.mounts = []; fails(auditMounting(root), 'NO_FIXING');
  }
});

test('ropes and wires end on fixings', () => {
  for (const [ax, sag, r] of [[-1, 0.05, 0.004], [-2, 0.2, 0.006], [-0.4, 0.01, 0.0018]]) {
    const root = new THREE.Group(), A = [ax, 2, 0], B = [-ax, 2.1, 0];
    const a = S.screwEye(K, root, { at: A, normal: [1, 0, 0], pull: S.pullOf(A, B, sag), r }), b = S.hookKnot(K, root, { at: B, normal: [-1, 0, 0], pull: S.pullOf(B, A, sag), r });
    const rope = S.line(K, root, a, b, { sag, r });
    assert(rope.point(0).every((v, i) => Math.abs(v - a.attach[i]) < 1e-12) && rope.point(1).every((v, i) => Math.abs(v - b.attach[i]) < 1e-12));
    ok(auditLineEnds(root), 'line'); ok(auditManifolds(root), 'line');
    S.line(K, root, a, [0, 1.2, 0.3], { sag: 0, r }); // failing control: ends in the air
    fails(auditLineEnds(root), 'LOOSE_END');
  }
  assert.equal(Object.keys(S.FIXING_CATALOG).length, 15);
});

test('signs do not pass through each other or the building', () => {
  for (const [variant, other, gap] of [['tin_board', 'hanging_blade', 1.1], ['street_plate', 'brass_plate', 0.7], ['light_box', 'barber_pole', 1.4]]) {
    const build = (dx) => { const root = new THREE.Group(), atlas = S.createSheetAtlas(K); S.createSign(K, root, { variant, name: 'one', atlas, y: 2 }); S.createSign(K, root, { variant: other, name: 'two', atlas, x: dx, y: 2 }); wallBehind(root); return { root, atlas }; };
    const good = build(gap), bad = build(0.08);
    ok(auditClearance(good.atlas, good.root), `${variant} beside ${other}`);
    fails(auditClearance(bad.atlas, bad.root), 'PASSES_THROUGH');
    block(good.root, 0.3, 0.3, 0.3, 0, 2, 0.05).name = 'pipe';
    fails(auditClearance(good.atlas, good.root), 'PASSES_THROUGH');
  }
});

test('the same call gives the same sign, lamp and paint', () => {
  for (const make of [
    (root) => S.createSign(K, root, { variant: 'gilded_fascia', text: 'Çiçekçi', years: 30 }),
    (root) => S.createSign(K, root, { variant: 'rotulo', name: 'r' }),
    (root) => S.createPeriodStreetLamp(K, root, { variant: 'strung_disc' }),
  ]) {
    const twice = [0, 1].map(() => { const root = new THREE.Group(); make(root); return digest(root); });
    assert.equal(twice[0], twice[1]);
  }
  const of = (o) => { const root = new THREE.Group(); S.createSign(K, root, { variant: 'tin_board', ...o }); return digest(root); };
  assert.notEqual(of({ years: 2 }), of({ years: 40 })); assert.notEqual(of({ seed: 1 }), of({ seed: 2 }));
});

test('ageing grows with years and exposure and depends on the finish', () => {
  for (const finish of Object.keys(S.FINISHES)) {
    let last = null;
    for (const years of [0, 5, 20, 80]) {
      const w = S.evalAgeing(finish, { years, sun: 1, rain: 1, salt: 1 });
      for (const k of ['bleach', 'flake', 'dirt', 'rust']) { assert(w[k] >= 0 && w[k] <= 1); if (last) assert(w[k] >= last[k]); if (years === 0) assert.equal(w[k], 0); }
      last = w;
    }
  }
  const shade = S.evalAgeing('oil_paint_tin', { years: 20, sun: 0.1, rain: 0.1 }), open = S.evalAgeing('oil_paint_tin', { years: 20 }), sea = S.evalAgeing('oil_paint_tin', { years: 20, salt: 2 });
  assert(shade.bleach < open.bleach && shade.rust < open.rust && open.rust < sea.rust);
  assert(S.evalAgeing('enamel', { years: 20 }).bleach < open.bleach);
  assert.throws(() => S.evalAgeing('nosuch', {}), RangeError);
});

test('repairs follow their cause and are walkable where people walk', () => {
  const surface = { kind: 'asphalt', w: 3, h: 2, seed: 4 };
  const lay = (events, sheet = surface) => { const root = new THREE.Group(), atlas = S.createSheetAtlas(K, { width: 1024 }), f = atlas.ground(root, 0, 0, 0); S.applyPatches(atlas, f, sheet, events); return root; };
  for (const [cause, kind, age] of [['pipeTrench', 'asphalt', 2], ['manhole', 'cubes', 15], ['overlay', 'flagstone', 1]]) {
    const p = S.planPatch({ ...surface, kind }, { cause, age });
    assert(p.why.length > 10 && p.walkable && p.edge.width > 0 && p.wear >= 0 && p.wear <= 1);
    assert.deepEqual(S.planPatch({ ...surface, kind }, { cause, age }).size, p.size);
    const r = auditWalkableRepairs(lay([{ cause, age }], { ...surface, kind }));
    assert.equal(r.checked, 1); ok(r, cause);
  }
  assert(S.planPatch(surface, { cause: 'pipeTrench', age: 0 }).heightStep > 0 && S.planPatch(surface, { cause: 'pipeTrench', age: 30 }).heightStep < 0); // a fill settles
  // failing controls: lifted by a root, one step just above the limit, and the same step off the path
  fails(auditWalkableRepairs(lay([{ cause: 'root', age: 10 }])), 'TRIP');
  fails(auditWalkableRepairs(lay([{ cause: 'pothole', heightStep: S.LEVEL_CHANGE_MAX + 0.001 }])), 'TRIP');
  ok(auditWalkableRepairs(lay([{ cause: 'pothole', heightStep: S.LEVEL_CHANGE_MAX }])), 'at the limit');
  ok(auditWalkableRepairs(lay([{ cause: 'root' }]), { paths: [{ minX: 5, maxX: 6, minZ: 0, maxZ: 1 }] }), 'off the path');
  assert.throws(() => S.planPatch(surface, { cause: 'nosuch' }), RangeError);
});

test('mended steps stay in line with their neighbours', () => {
  for (const [kind, rise, run] of [['concrete', 0.1, 0.4], ['brick', 0.15, 0.3], ['marble', 0.18, 0.28]]) {
    const root = new THREE.Group(), atlas = S.createSheetAtlas(K, { width: 1024 }), stair = atlas.anchor(root, 'stair', 0, 0, 0);
    const r = S.createStepRepair(atlas, stair, { kind, w: 1.2, rise, run, from: 0.3, to: 0.8 });
    assert(r.heightStep <= S.LEVEL_CHANGE_MAX && Math.abs(r.width - 0.6) < 1e-9);
    const top = new THREE.Box3().setFromObject(stair).max.y;
    assert(Math.abs(top - rise - r.heightStep) < 0.002, `${kind}: ${top} on a rise of ${rise}`);
    ok(auditWalkableRepairs(root), kind);
    S.createCartRamp(atlas, stair, { rise, run });
    fails(auditWalkableRepairs(root), 'TRIP'); // a ramp strip is not for walking
  }
});

test('all street lamps: closed solids, held, one emitter of their period', () => {
  assert.equal(S.STREET_LAMP_KEYS.length, 12);
  for (const variant of S.STREET_LAMP_KEYS) {
    const root = new THREE.Group(), row = S.STREET_LAMP_VARIANTS[`streetlamp.${variant}`], lamp = S.createPeriodStreetLamp(K, root, { variant, name: `lamp.${variant}`, y: row.form === 'bracket' ? 3 : 0 });
    if (row.form === 'bracket') wallBehind(root);
    if (row.form === 'strung') for (const s of [-1, 1]) block(root, 0.2, 9, 4, s * 3.1, 4.5, 0);
    ok(auditStreetscape(root, { year: row.eraStart + 5 }), variant); ok(auditManifolds(root), variant);
    if (row.form === 'strung') { root.children.at(-1).position.x += 0.1; fails(auditMounting(root), 'FLOATING'); }
    const [e, ...more] = collectEmitters(root);
    assert(e && !more.length, variant);
    let lights = 0; root.traverse((o) => { lights += o.isLight ? 1 : 0; }); assert.equal(lights, 0);
    // level is state, not history
    const { setLit } = lamp.userData.api, seen = new Map(), glow = () => { const out = []; lamp.traverse((o) => { if (o.isMesh && o.material.emissive) out.push(o.material.emissiveIntensity); }); return JSON.stringify([out, e.state?.level, e.state?.on]); };
    for (const u of [0, 0.4, 1, 0.4, 0, 1]) { setLit(u); const now = glow(); if (seen.has(u)) assert.equal(now, seen.get(u)); seen.set(u, now); }
    assert.notEqual(seen.get(0), seen.get(1));
    assert.throws(() => setLit(-1), RangeError);
  }
  assert.throws(() => S.createPeriodStreetLamp(K, null, { variant: 'gas_post', height: 9 }), RangeError);
  assert.throws(() => S.createPeriodStreetLamp(K, null, { variant: 'nosuch' }), RangeError);
});

test('signs and lamps out of their time are caught', () => {
  for (const [variant, good, bad] of [['gas_post', 1870, 1750], ['led_post', 2020, 1960], ['dish_bracket', 1935, 1880]]) {
    const root = new THREE.Group(); S.createPeriodStreetLamp(K, root, { variant, name: 'lamp' });
    ok(auditStreetEra(root, { year: good }), variant); fails(auditStreetEra(root, { year: bad }), 'ANACHRONISM');
  }
  for (const [variant, good, bad] of [['light_box', 1985, 1920], ['neon_tube', 1950, 1890], ['guild_blade', 1650, 1300]]) {
    const root = new THREE.Group(); S.createSign(K, root, { variant, name: 'sign' });
    ok(auditStreetEra(root, { year: good }), variant); fails(auditStreetEra(root, { year: bad }), 'ANACHRONISM');
    ok(auditStreetEra(root, { year: bad, allow: ['sign'] }), 'allowed');
  }
  const root = new THREE.Group(); S.createPeriodStreetLamp(K, root, { variant: 'gas_post', source: 'led_cool' }); // new light in an old post
  fails(auditStreetEra(root, { year: 1890 }), 'LIGHT_SOURCE_ERA');
  assert.throws(() => auditStreetEra(root, {}), RangeError);
});

test('another place or time is added as data', () => {
  const square = [[0, 0], [600, 0], [600, 700], [0, 700]], path = (c) => `M${c[0].join(' ')}${c.slice(1).map((p) => `L${p.join(' ')}`).join('')}`;
  S.registerFace('test_blocks', { label: 'Blocks', cap: 700, parts: [path(square)], glyphs: { '永': [700, [[0, 0, 0]]], '安': [700, [[0, 0, 0]]] } });
  S.registerEmblem('test_kite', () => [{ tone: 'a', contours: [[[0, -0.4], [0.3, 0], [0, 0.4], [-0.3, 0]]] }]);
  S.registerSurface('test_boards', (o) => { const at = (u) => (Math.floor(u / 0.2) % 2 ? [150, 110, 70] : [130, 95, 60]); at.cell = (u, v) => [Math.floor(u / 0.2) * 0.2 + 0.1, v]; void o; return at; });
  S.registerCause('test_plank', { why: 'a rotten plank of the walkway was replaced', shape: 'rect', edge: 'unit', w: 0.2, l: 1, h: [0.003, 0.001], material: 'test_boards' });
  S.registerSign('test_shop_board', { body: 'tinSign', mount: 'screwed', finish: 'oil_paint_timber', form: 'board', era: [1700, 1900], culture: ['chinese'], materials: ['pine'], label: 'Upright lacquered shop board', defaults: { face: 'test_blocks', text: '永安', mark: 'test_kite', ground: '#1C1A18', ink: '#D9B45A', accent: '#D9B45A' }, measured: [1.6, 0.06, 0.42, 9] });
  const root = new THREE.Group(); S.createSign(K, root, { variant: 'test_shop_board', y: 2 }); wallBehind(root);
  ok(auditStreetscape(root, { year: 1820 }), 'registered sign'); ok(auditManifolds(root), 'registered sign');
  assert(S.planPatch({ kind: 'test_boards', w: 2, h: 2 }, { cause: 'test_plank', age: 3 }).walkable);
  // data that cannot work is refused
  assert.throws(() => S.registerSign('test_shop_board', {}), RangeError);
  assert.throws(() => S.registerEmblem('test_kite', () => []), RangeError);
  assert.throws(() => S.registerSurface('test_bad', () => () => [0, 0, 0]), RangeError);
  assert.throws(() => S.registerCause('test_bad', { why: 'x', shape: 'star', edge: 'cut', h: [0, 0] }), RangeError);
  assert.throws(() => S.createSign(K, null, { variant: 'nosuch' }), RangeError);
  const places = new Set(Object.values(S.SIGN_VARIANTS).flatMap((r) => r.culture));
  for (const p of ['english', 'french', 'german', 'japanese', 'mexican', 'portuguese', 'turkish', 'american']) assert(places.has(p), p);
});

console.log(`Streetscape checks passed (${passed})`);
