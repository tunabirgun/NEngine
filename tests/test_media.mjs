#!/usr/bin/env node
/**
 * NEngine Screens, Devices & Written Media Verification Suite
 *
 *   1. Variant rows: schema, citations, real factories, coverage of eras
 *   2. Every variant built under three conditions: plausibility, interfaces, manifolds, transforms
 *   3. Every variant set down safely on a surface
 *   4. Keys: travel, pitch and addressing on three keyboards
 *   5. Screens: coordinate mapping at three sizes, scrolling in metres, cursor rate, photometry
 *   6. Power: valve set, late tube set and flat panel against their timing models
 *   7. Page turn and scroll: conserved length, contact, seek parity in three orders
 *   8. Books by leaf count, folds, telephone, typewriter, card box
 *   9. Ink traces: accumulation, tip contact, bounded cost, seek parity
 *  10. Setters allocate nothing that lasts; existing controllers drive the new books
 *  11. Synthetic negative controls for every interface gate
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as NEngine from '../src/index.js';
import { THREE, createAtelier, createExposure, createLightingRig } from '../src/core/index.js';
import * as L from '../src/library/index.js';
import * as V from '../src/validation/index.js';
import { evalConicalPageSchedule } from '../src/kinematics/index.js';
import { bendingLength, leafCurl } from '../src/library/media_forms.js';

const CONDITIONS = [
  { theme: 'night_study', yaw: 0, scale: 1 },
  { theme: 'archival_paper', yaw: Math.PI / 2, scale: 1.05 },
  { theme: 'night_study', yaw: -0.57, scale: 0.95 },
];
const TABLES = {
  SCREEN_VARIANTS: L.SCREEN_SOURCES, DEVICE_VARIANTS: L.DEVICE_SOURCES, WRITTEN_VARIANTS: L.WRITTEN_SOURCES, WRITING_VARIANTS: L.WRITING_SOURCES,
};
const ROWS = Object.keys(TABLES).flatMap((name) => Object.values(L[name]));

let passed = 0;
const ok = (value, message) => { assert.ok(value, message); passed++; };
const equal = (a, b, message) => { assert.deepEqual(a, b, message); passed++; };
const near = (a, b, tol, message) => {
  assert.ok(Math.abs(a - b) <= tol, `${message}: ${a} is not within ${tol} of ${b}`);
  passed++;
};
const throws = (fn, pattern, message) => { assert.throws(fn, pattern, message); passed++; };
const found = (report, code, subcode) => report.violations.find((v) => v.code === code && v.subcode === subcode);
const v3 = () => new THREE.Vector3();

function stage({ yaw = 0, scale = 1 } = {}) {
  const root = new THREE.Group();
  const spot = new THREE.Group();
  spot.position.set(1.3, 0, -0.8);
  spot.rotation.y = yaw;
  spot.scale.setScalar(scale);
  root.add(spot);
  return { root, spot };
}
const build = (K, row, parent, over = {}) => L[row.factory](K, parent, { ...(row.options || {}), name: 'Item', ...over });

/** Scene signature that also covers what the shared one leaves out: emission, colour and draw range. */
function signature(root) {
  const digest = V.createDigest();
  digest.mixBytes(V.computeSceneSignature(root));
  root.traverse((o) => {
    if (!o.isMesh) return;
    const { emissive, emissiveIntensity } = o.material;
    if (emissive) for (const c of [emissive.r, emissive.g, emissive.b, emissiveIntensity]) digest.mix(c);
    const color = o.userData.nxDynamicGeometry && o.geometry.attributes.color;
    if (color) for (const c of color.array) digest.mix(c);
    digest.mix(Number.isFinite(o.geometry.drawRange.count) ? o.geometry.drawRange.count : -1);
  });
  return digest.hex();
}

/** Same state at every step whichever way the steps are visited. */
function seekSafe(root, drive, steps, label) {
  const frames = Array.from({ length: steps + 1 }, (_, i) => i);
  const run = (order) => {
    const out = [];
    for (const i of order) { drive(i / steps); out[i] = signature(root); }
    return out;
  };
  const forward = run(frames);
  equal(run(frames.slice().reverse()), forward, `${label}: reverse matches forward`);
  equal(run(V.shuffled(frames, 1729)), forward, `${label}: shuffled matches forward`);
  return new Set(forward).size;
}

// ── 1. Rows ──────────────────────────────────────────────────────────────────

function testRows() {
  for (const [name, sources] of Object.entries(TABLES)) {
    for (const row of Object.values(L[name])) {
      const { ok: good, errors } = L.validateVariant(row, { sources });
      ok(good, `${row.id}: ${errors}`);
      ok(typeof L[row.factory] === 'function', `${row.id} names a real factory`);
    }
    for (const [key, citation] of Object.entries(sources)) {
      ok(citation.length > 12 && !/\/(Users|home|private|var)\/|file:|\.md\b/.test(citation), `${key}: ${citation}`);
      ok(Object.values(L[name]).some((r) => [...r.src, r.dims.src, r.mass.src].includes(key)) || Object.values(L.POWER_MODELS).some((p) => p.src === key), `${key} is cited`);
    }
  }
  const displays = ROWS.filter((r) => L.requiredAnchors(r).includes('screen'));
  const written = Object.values(L.WRITTEN_VARIANTS);
  ok(displays.length >= 12 && written.length >= 12, `${displays.length} displays and ${written.length} written media`);
  const span = (rows) => [Math.min(...rows.map((r) => r.eraStart)), Math.max(...rows.map((r) => r.eraStart))];
  ok(span(written)[0] <= -2000 && span(written)[1] >= 1930, 'written media run from the third millennium BCE to today');
  ok(span(displays)[0] <= 1949 && span(displays)[1] >= 2017, 'displays run from the late 1940s to today');
  throws(() => L.createDisplay(createAtelier(), null, { variant: 'hologram' }), /unknown variant/, 'an unknown display throws');
  throws(() => L.createCodex(createAtelier(), null, { variant: 'atlas' }), /unknown variant/, 'an unknown book throws');
  ok(NEngine.resolveCatalog('library/screens/createDisplay') === L.createDisplay && NEngine.resolveCatalog('library/written/createCodex') === L.createCodex, 'catalog routes resolve');
}

// ── 2 and 3. Builds and placement ────────────────────────────────────────────

function testBuilds() {
  for (const cond of CONDITIONS) {
    const K = createAtelier(cond.theme);
    for (const row of ROWS) {
      const { root, spot } = stage(cond);
      const item = build(K, row, spot);
      const tell = `${row.id} (${cond.theme}, scale ${cond.scale})`;
      const physical = V.auditPhysicalPlausibility(root, { requireVariant: true });
      ok(physical.ok, `${tell}: ${physical.violations.map((v) => v.message).join('; ')}`);
      const media = L.auditMediaInterfaces(root);
      ok(media.ok, `${tell}: ${media.violations.map((v) => v.message).join('; ')}`);
      ok(V.auditManifolds(root).ok, `${tell} is closed`);
      ok(V.auditTransforms(root).ok, `${tell} is finite`);
      const own = [];
      item.traverse((o) => { if (o.userData.nx?.physics?.variant?.id === row.id) own.push(o.userData.nx); });
      ok(own.length === 1 && Math.abs(own[0].physics.mass / row.mass.value - 1) < 0.08, `${tell} weighs ${own[0]?.physics.mass}, its row says ${row.mass.value}`);
      if (own[0].prop) equal(own[0].prop.com, own[0].physics.com, `${tell} places by its measured centre of mass`);
    }
  }
}

// A bench wide enough for a television, for what does not fit an ordinary desk.
function bench(K, parent, w, d) {
  const g = K.group(parent);
  g.name = 'Bench';
  K.boxOn(g, K.m.oak, 0, 0.6, 0, w, 0.04, d);
  V.tagSurface(g, { id: 'Bench.top', type: 'bench', topY: 0.64, rect: { minX: -w / 2, maxX: w / 2, minZ: -d / 2, maxZ: d / 2 } });
  return g;
}

function testPlacement() {
  let desks = 0;
  for (const cond of CONDITIONS) {
    const K = createAtelier(cond.theme);
    for (const row of ROWS) {
      const { root, spot } = stage(cond);
      const item = build(K, row, null);
      const { prop, furniture } = item.userData.nx;
      if (furniture || prop.mounted) {
        spot.add(item);
      } else {
        const small = prop.localMaxX - prop.localMinX < 0.8 && prop.localMaxZ - prop.localMinZ < 0.45 && row.dims.h < 0.5;
        const top = small ? L.createExecutiveDesk(K, spot, { name: 'Desk' }) : bench(K, spot, 2.6, 1.2);
        L.placePropSafely(item, top, { u: 0.45, v: 0.55 });
        if (small) desks++;
      }
      const report = V.auditSceneSpatial(root);
      ok(report.ok, `${row.id} rests cleanly: ${report.violations.map((v) => v.message ?? v.code).join('; ')}`);
      const collisions = V.auditCollisions(root);
      ok(collisions.ok, `${row.id} touches nothing it should not: ${collisions.violations.map((v) => v.message ?? v.code).join('; ')}`);
    }
  }
  ok(desks > 100, `${desks} placements on a real desk`);
  // Open books, scrolls and laptops are placed by what they cover when open.
  const K = createAtelier();
  for (const [make, options] of [['createCodex', { variant: 'royal_hardback', open: Math.PI }], ['createScroll', { start: 2, span: 0.4 }], ['createLaptop', { open: 1.9 }], ['createNewspaper', { unfold: 1 }], ['createWaxTablets', { open: 2.9 }], ['createCoilNotebook', { open: Math.PI }]]) {
    const { root, spot } = stage();
    const desk = L.createExecutiveDesk(K, spot, { name: 'Desk' });
    const item = L[make](K, null, { name: 'Open', ...options });
    const { prop, physics } = item.userData.nx;
    ok(prop.localMaxX - prop.localMinX > (physics.bounds.max[0] - physics.bounds.min[0]) * 1.2 || prop.localMaxY - prop.localMinY > (physics.bounds.max[1] - physics.bounds.min[1]) * 1.2 || prop.localMaxZ - prop.localMinZ > (physics.bounds.max[2] - physics.bounds.min[2]) * 1.2, `${make} grows when opened`);
    L.placePropSafely(item, desk, { u: 0.5, v: 0.6 });
    const report = V.auditSceneSpatial(root);
    ok(report.ok, `${make} open on a desk: ${report.violations.map((v) => v.message ?? v.code).join('; ')}`);
  }
}

// ── 4. Keys ──────────────────────────────────────────────────────────────────

function testKeys() {
  const boards = [
    ['createKeyboard', { variant: 'terminal_keyboard_1978' }, L.KEY_UNIT, 0.0038],
    ['createLaptop', { variant: 'laptop_2025' }, 0.0181, 0.001],
    ['createPortableTypewriter', {}, L.KEY_UNIT, 0.013],
  ];
  boards.forEach(([make, options, unit, travel], n) => {
    const cond = CONDITIONS[n];
    const K = createAtelier(cond.theme);
    const { root, spot } = stage(cond);
    const board = L[make](K, spot, { name: 'Board', ...options });
    root.updateMatrixWorld(true);
    const { api, info: { keyboard } } = board.userData;
    const frame = L.anchorsOf(board).keyPlane;
    const s = cond.scale;
    near(frame.keyPitch, unit, 1e-12, `${make} declares its pitch`);
    near(frame.travel, travel, 1e-12, `${make} declares its travel`);
    const home = keyboard.home;
    for (const c of [2, 3, 4, 5]) near(api.keyPoint(home, c, v3()).distanceTo(api.keyPoint(home, c + 1, v3())), unit * s, 1e-9, `${make} key spacing`);
    // Rows lie one pitch apart along the frame's own +Z, toward the typist.
    const z = L.anchorAxis(frame, 'z', v3());
    near(api.keyPoint(home + 1, 3, v3()).sub(api.keyPoint(home, 3, v3())).dot(z), frame.rowPitch * s, 1e-9, `${make} row spacing`);
    const origin = L.anchorPoint(frame, v3());
    const up = L.anchorAxis(frame, 'y', v3());
    near(api.keyPoint(home, 4, v3()).sub(origin).dot(up), 0, 1e-9, `${make} caps lie in the key plane`);

    const mesh = board.userData.anchors.keys;
    const rest = Float32Array.from(mesh.geometry.attributes.position.array);
    const [row, col] = api.keyOf('f');
    for (const share of [0.25, 0.5, 1]) {
      api.releaseKeys();
      const before = api.keyPoint(row, col, v3());
      api.pressKey(row, col, travel * share);
      near(before.sub(api.keyPoint(row, col, v3())).dot(up), travel * share * s, 1e-9, `${make} sinks ${share} of its travel`);
      const now = mesh.geometry.attributes.position.array;
      const moved = [];
      for (let i = 1; i < now.length; i += 3) if (now[i] !== rest[i]) moved.push(rest[i] - now[i]);
      ok(moved.length > 0 && moved.every((d) => Math.abs(d - travel * share) < 1e-6), `${make} moves the whole cap and nothing else`);
      ok(moved.length < rest.length / 3 / 20, `${make} leaves the other keys up`);
    }
    api.pressKey(row, col, 1);
    near(api.keyDepth(row, col), travel, 1e-12, `${make} stops at the end of its travel`);
    api.pressKey(row, col, -1);
    equal(api.keyDepth(row, col), 0, `${make} cannot be pulled up`);
    api.pressKey(1, 1);
    api.pressKey(row, col, travel / 3);
    api.releaseKeys();
    equal(Array.from(mesh.geometry.attributes.position.array), Array.from(rest), `${make} returns to rest exactly`);
    throws(() => api.pressKey(40, 0), RangeError, `${make} has no fortieth row`);
    throws(() => api.keyOf('é'), RangeError, `${make} reports a missing character`);
    // Letters lie in reading order and under the fingers that type them.
    const [qr, qc] = api.keyOf('q'), [pr, pc] = api.keyOf('p');
    ok(qr === pr && pc - qc === 9 && api.keyOf(' ')[0] > api.keyOf('b')[0], `${make} letters are laid out in order`);
    seekSafe(root, (u) => { api.releaseKeys(); api.pressKey(home, 1 + Math.floor(u * 8), travel * Math.abs(Math.sin(u * 20))); }, 24, `${make} typing`);
  });
  equal([L.touchTypingFinger('f'), L.touchTypingFinger('j'), L.touchTypingFinger(' '), L.touchTypingFinger('A')],
    [{ hand: 1, finger: 1 }, { hand: 0, finger: 1 }, { hand: 0, finger: 0 }, { hand: 1, finger: 4 }], 'touch-typing fingers');
}

// ── 5. Screens ───────────────────────────────────────────────────────────────

function testScreens() {
  const sizes = [['createHandheld', { variant: 'slab_phone_2024' }], ['createDisplay', { variant: 'console_1955' }], ['createProjectionScreen', { variant: 'cinema_scope' }]];
  sizes.forEach(([make, options], n) => {
    const cond = CONDITIONS[n];
    const K = createAtelier(cond.theme);
    const { root, spot } = stage(cond);
    const item = L[make](K, spot, { name: 'Screen', ...options });
    root.updateMatrixWorld(true);
    const { api } = item.userData;
    const f = L.anchorsOf(item).screen;
    const [x, y, z] = ['x', 'y', 'z'].map((k) => L.anchorAxis(f, k, v3()));
    const origin = L.anchorPoint(f, v3());
    const s = cond.scale;
    for (const [u, v] of [[0.5, 0.5], [0, 0], [1, 0], [1, 1], [0, 1], [0.25, 0.8]]) {
      const p = api.screenPoint(u, v, v3()).sub(origin);
      near(p.dot(x), (u - 0.5) * f.width * s, 1e-9, `${make} (${u}, ${v}) across`);
      near(p.dot(y), (v - 0.5) * f.height * s, 1e-9, `${make} (${u}, ${v}) up`);
      ok(p.dot(z) <= 1e-9 && p.dot(z) >= -f.sagitta * s - 1e-9, `${make} (${u}, ${v}) lies on the glass`);
      for (const above of [0, 0.004]) {
        const back = api.screenCoords(api.screenPoint(u, v, v3(), above), v3());
        near(back.x, u, 1e-9, 'u survives the round trip');
        near(back.y, v, 1e-9, 'v survives the round trip');
        near(back.z, above, 1e-9, 'so does the height above the glass');
      }
    }
    near(api.screenPoint(0, 0, v3()).sub(origin).dot(z), -f.sagitta * s, 1e-9, `${make} is ${f.sagitta} m deep at its corner`);
    // The mapped point meets the modelled face, so a fingertip placed there touches it.
    const caster = new THREE.Raycaster(api.screenPoint(0.3, 0.6, v3(), 0.05), z.clone().negate());
    const hit = caster.intersectObject(item.userData.anchors.screenFace)[0];
    ok(hit && Math.abs(hit.distance - 0.05 * s) < 0.0016 * s, `${make} contact point is on the lit face (${hit?.distance})`);
  });

  const K = createAtelier();
  const root = new THREE.Group();
  const phone = L.createHandheld(K, root, { variant: 'slab_phone_2024', name: 'Phone' });
  const { api, info } = phone.userData;
  const content = () => { let mesh; phone.traverse((o) => { if (o.name.endsWith('.screenContent')) mesh = o; }); return mesh.geometry; };
  // Scrolling moves what is on the glass by the finger's own distance.
  api.setContent('list');
  const topOf = () => { const p = content().attributes.position.array; const ys = []; for (let i = 0; i < content().drawRange.count / 6; i++) ys.push(p[i * 12 + 1]); return ys; };
  const row = 3;
  api.setScroll(0);
  const at0 = topOf()[row * 3];
  for (const d of [0.001, 0.0035, 0.0052]) {
    api.setScroll(d);
    ok(topOf().some((y) => Math.abs(y - at0 - d) < 1e-6), `the list follows the finger by ${d} m`);
  }
  const { height, rowPitch } = info.screen;
  for (const metres of [0, 0.02, 3.1, 400]) {
    api.setScroll(metres);
    const p = content().attributes.position.array;
    let inside = true;
    for (let i = 0; i < content().drawRange.count / 6 * 4; i++) if (Math.abs(p[i * 3 + 1]) > height / 2 + 1e-9) inside = false;
    ok(inside && content().drawRange.count > 0, `content stays on the glass at ${metres} m`);
  }
  ok(rowPitch > 0.009, 'list rows are tall enough for a thumb');
  seekSafe(root, (u) => { api.setContent(u < 0.5 ? 'list' : 'message'); api.setScroll(u * 0.4); api.setHighlight(Math.floor(u * 9)); api.setTyped(Math.floor(u * 60)); api.setTime(u * 9); }, 30, 'phone interface');
  const key = api.softKey('g');
  ok(key[0] > 0.4 && key[0] < 0.6 && key[1] > 0.02 && key[1] < 0.38, 'a soft key maps to the lower part of the screen');
  throws(() => api.setContent('hologram'), RangeError, 'an unknown content mode throws');

  // Cursor: 1.875 blinks a second, on for half of each.
  const terminal = L.createDisplay(K, root, { variant: 'video_terminal_1978', name: 'Terminal' });
  let shapes;
  terminal.traverse((o) => { if (o.name.endsWith('.screenContent')) shapes = o.geometry; });
  terminal.userData.api.setTyped(120);
  let edges = 0, lit = 0, last = null;
  const fps = 960;
  for (let i = 0; i < 8 * fps; i++) {
    terminal.userData.api.setTime(i / fps);
    const n = shapes.drawRange.count;
    if (last !== null && n > last) edges++;
    last = n;
    lit += n;
  }
  near(edges, 8 * 1.875, 1, 'the cursor blinks 1.875 times a second');
  const counts = [0, 0.5].map((p) => { terminal.userData.api.setTime(p / 1.875 + 0.01); return shapes.drawRange.count; });
  ok(counts[0] > counts[1], 'it is lit in the first half of each blink');

  // Photometry: emission is proportional to set luminance over the reference white.
  const set = L.createDisplay(K, root, { variant: 'plasma_2008', name: 'Set' });
  const face = set.userData.anchors.screenFace;
  set.userData.api.setContent('blank');
  const luma = () => face.material.emissiveIntensity * (0.2126 * face.material.emissive.r + 0.7152 * face.material.emissive.g + 0.0722 * face.material.emissive.b);
  for (const cd of [40, 100, 200]) {
    set.userData.api.setBrightness(cd);
    near(luma(), cd / L.REFERENCE_WHITE, 1e-6, `${cd} cd/m^2 maps to emission`);
    near(set.userData.info.display.mean, cd, 1e-6, `${cd} cd/m^2 is reported`);
  }
  set.userData.api.setBrightness(1e5);
  near(set.userData.info.display.white, L.anchorsOf(set).screen.luminance, 1e-9, 'a panel cannot exceed its peak');
  for (const [name, [x, y]] of Object.entries(L.WHITE_POINTS)) {
    const [r, g, b] = L.whiteToLinear(x, y);
    near(0.2126 * r + 0.7152 * g + 0.0722 * b, 1, 1e-9, `${name} has unit luminance`);
  }
  const [r, g, b] = L.whiteToLinear(...L.WHITE_POINTS.d65);
  ok(Math.max(r, g, b) - Math.min(r, g, b) < 0.02, 'D65 is neutral');
  ok(L.whiteToLinear(...L.WHITE_POINTS.p31)[1] > 1.2, 'P31 is green');
  near(L.tubeSagitta(0.4318), 0.031, 0.001, 'a 17-inch tube of standard radius is 31 mm deep');
}

// ── 6. Power ─────────────────────────────────────────────────────────────────

function testPower() {
  const K = createAtelier();
  for (const [variant, model] of [['console_1955', 'valve_tube'], ['tube_television_1996', 'blanked_tube'], ['thin_panel_2024', 'emissive_panel']]) {
    const root = new THREE.Group();
    const item = L.createDisplay(K, root, { variant, name: 'Set' });
    const { api, info: { display } } = item.userData;
    const m = L.POWER_MODELS[model];
    const f = L.anchorsOf(item).screen;
    const steady = display.luminance;
    ok(steady > 0 && display.level === 1, `${variant} starts warm`);
    const onAt = 2, offAt = 40;
    api.setPowerAt(1.99, onAt, offAt);
    equal(display.level, 0, `${variant} is dark before the switch`);
    api.setPowerAt(onAt + m.delay * 0.98, onAt, offAt);
    equal(display.level, 0, `${variant} shows nothing for ${m.delay} s`);
    let previous = 0;
    for (let i = 1; i <= 20; i++) {
      api.setPowerAt(onAt + m.delay + (m.rise * i) / 20, onAt, offAt);
      ok(display.level >= previous, `${variant} only brightens`);
      previous = display.level;
    }
    near(display.level, 1, 1e-9, `${variant} is up after ${m.delay + m.rise} s`);
    near(display.rasterWidth, f.width, 1e-9, `${variant} fills its face`);
    if (m.kind === 'tube') {
      api.setPowerAt(onAt + m.delay + m.rise * 0.1, onAt, offAt);
      ok(display.rasterWidth < f.width * 0.999, `${variant} opens from a smaller raster`);
      // Collapse: height first, then width, then a dot that fades with its own time constant.
      api.setPowerAt(offAt + m.collapse * 0.4, onAt, offAt);
      ok(display.rasterHeight / f.height < 0.25 && display.rasterWidth / f.width > 0.8, `${variant} shrinks to a line`);
      ok(display.level > 1, `${variant} brightens as the raster closes`);
      api.setPowerAt(offAt + m.collapse, onAt, offAt);
      ok(display.rasterWidth < f.width * 0.05 && Math.abs(display.rasterWidth / display.rasterHeight - 1) < 1e-6, `${variant} ends as a round dot`);
      const first = display.level;
      api.setPowerAt(offAt + m.collapse + m.fade, onAt, offAt);
      near(display.level / first, Math.exp(-1), 1e-6, `${variant} dot decays with ${m.fade} s`);
      api.setPowerAt(offAt + m.collapse + m.fade * 12, onAt, offAt);
    } else {
      api.setPowerAt(offAt + m.fall * 0.5, onAt, offAt);
      near(display.rasterWidth, f.width, 1e-9, `${variant} goes out without shrinking`);
      api.setPowerAt(offAt + m.fall, onAt, offAt);
    }
    equal(display.level, 0, `${variant} ends dark`);
    ok(item.userData.anchors.screenFace.material.emissiveIntensity === 0, `${variant} emits nothing when dark`);
    // Switched off before it has warmed up, a set has nothing to collapse.
    api.setPowerAt(onAt + m.delay * 0.5 + 0.0001, onAt, onAt + m.delay * 0.5);
    ok(m.delay === 0 || display.level === 0, `${variant} switched off cold shows no dot`);
    seekSafe(root, (u) => { api.setPowerAt(u * 45, onAt, offAt); api.setTime(u * 45); }, 36, `${variant} power cycle`);
  }
  ok(L.POWER_MODELS.valve_tube.delay > 5 && L.POWER_MODELS.emissive_panel.rise < 0.05, 'valve sets take seconds, panels do not');
  throws(() => L.evalDisplayPower('candle', true, 1), RangeError, 'an unknown power model throws');
}

// ── 7. Page turn and scroll ──────────────────────────────────────────────────

function sheetLength(point, from, to, steps = 240) {
  let length = 0;
  const p = v3(), q = v3();
  point(from, p);
  for (let i = 1; i <= steps; i++) { point(from + ((to - from) * i) / steps, q); length += p.distanceTo(q); p.copy(q); }
  return length;
}

function testPagesAndScrolls() {
  const books = [['createCodex', { variant: 'royal_hardback', open: Math.PI, reading: 90 }], ['createCodex', { variant: 'monumental_codex_700', open: 2.7, reading: 700 }], ['createCoilNotebook', { open: Math.PI, reading: 20 }], ['createSheaf', { variant: 'legal_pad', reading: 5 }], ['createSheaf', { variant: 'manuscript_sheets', reading: 3 }]];
  books.forEach(([make, options], n) => {
    const cond = CONDITIONS[n % 3];
    const K = createAtelier(cond.theme);
    const { root, spot } = stage(cond);
    const book = L[make](K, spot, { name: 'Book', ...options });
    root.updateMatrixWorld(true);
    const { api, info, anchors } = book.userData;
    const label = `${make} ${options.variant ?? ''}`;
    // A pad's sheet runs from its head, so its bound edge is the page's width.
    const [long, wide] = info.boundEdge === 'head' ? [info.pageDepth, info.pageWidth] : [info.pageWidth, info.pageDepth];
    const s = cond.scale;
    let stretch = 0, lowest = Infinity, slip = 0;
    for (let i = 0; i <= 24; i++) {
      const u = i / 24;
      api.setPageTurn(u);
      for (const v of [0, 0.5, 1]) stretch = Math.max(stretch, Math.abs(sheetLength((l, out) => api.leafPoint(l, v, out), 0, long) / (long * s) - 1));
      stretch = Math.max(stretch, Math.abs(sheetLength((v, out) => api.leafPoint(long, v, out), 0, 1) / (wide * s) - 1));
      for (const l of [0.3, 0.6, 1]) for (const v of [0, 0.5, 1]) lowest = Math.min(lowest, api.leafPoint(long * l, v, v3()).y);
      slip = Math.max(slip, api.leafPoint(0.92 * long, 0.86, v3()).distanceTo(api.getLeafCornerWorld(u, v3())));
      root.updateMatrixWorld(true);
      slip = Math.max(slip, anchors.pageCorner.getWorldPosition(v3()).distanceTo(api.getLeafCornerWorld(u, v3())));
    }
    ok(stretch < 2e-4, `${label} leaf keeps its size (${stretch})`);
    ok(lowest > -5e-4, `${label} leaf never sinks through the desk (${lowest})`);
    ok(slip < 1e-6, `${label} corner stays under the finger (${slip})`);
    // It starts on one page and lands on the other.
    const start = api.getLeafCornerWorld(0, v3()), land = api.getLeafCornerWorld(1, v3());
    near(start.distanceTo(land), 2 * 0.92 * long * s * Math.sin((options.open ?? Math.PI) / 2), 0.32 * long * s, `${label} leaf crosses the book`);
    const states = seekSafe(root, (u) => { api.setReading(options.reading + 3 * u); if (api.setOpen) api.setOpen((options.open) * (0.9 + 0.1 * u)); }, 30, `${label} reading`);
    ok(states > 25, `${label} keeps moving (${states} distinct states)`);
  });

  // Reuse of the shared model: the generic schedule and the book's own turn are the same motion.
  const K = createAtelier();
  const root = new THREE.Group();
  const book = L.createCodex(K, root, { name: 'Book', open: Math.PI, reading: 90 });
  const { api, info } = book.userData;
  for (const u of [0.2, 0.5, 0.85]) {
    api.setPageTurn(u);
    const own = signature(root);
    const { theta, rho, apexY } = evalConicalPageSchedule(u, info.pageDepth);
    api.setConicalPage(theta, rho, apexY);
    const at = v3().copy(api.leafPoint(0.92 * info.pageWidth, 0.86));
    ok(at.distanceTo(api.getLeafCornerWorld(u, v3())) < 1e-9, `raw cone parameters reach the same corner at ${u}`);
    api.setPageTurn(u);
    equal(signature(root), own, 'and leave no trace behind');
  }
  // Stiffness: board turns nearly flat, thin paper curls.
  const curl = (D, g, w) => leafCurl(D, g, w);
  near(curl(3.8e-4, 0.08, 0.212), 0.62, 1e-9, 'the reference leaf keeps the model\'s own curl');
  ok(curl(7.6e-3, 0.25, 0.2) > curl(2.2e-4, 0.08, 0.2) && curl(2.2e-4, 0.08, 0.15) > curl(2.2e-4, 0.08, 0.3), 'stiffer and smaller leaves curl less');
  near(bendingLength(2.2e-4, 0.08), 0.065, 0.002, 'office paper bends over about 65 mm');

  // Scrolls: whatever is laid open has left the rolls.
  for (const [n, variant] of ['papyrus_roll', 'parchment_scroll', 'papyrus_roll'].entries()) {
    const cond = CONDITIONS[n];
    const { root: r2, spot } = stage(cond);
    const scroll = L.createScroll(createAtelier(cond.theme), spot, { variant, name: 'Scroll' });
    const { api: a, info: i, anchors } = scroll.userData;
    const spiral = (radius) => (Math.PI * (radius * radius - i.core * i.core)) / i.winding;
    for (const [start, span] of [[0, 0], [0, 0.3], [2.5, 0.6], [5, 0.2], [i.length - 0.4, 0.4], [99, 0.5]]) {
      a.setScroll(start, span);
      r2.updateMatrixWorld(true);
      near(i.scroll.left + i.scroll.span + i.scroll.right, i.length, 1e-12, `${variant} keeps its sheet at ${start} + ${span}`);
      near(spiral(i.scroll.radiusLeft) + i.scroll.span + spiral(i.scroll.radiusRight), i.length, 1e-9, `${variant} rolls hold what they should`);
      if (span) near(anchors.rollRight.getWorldPosition(v3()).distanceTo(anchors.rollLeft.getWorldPosition(v3())), Math.hypot(i.scroll.span, i.scroll.radiusRight - i.scroll.radiusLeft) * cond.scale, 1e-9, `${variant} rolls stand at the ends of the open sheet`);
    }
    const states = seekSafe(r2, (u) => a.setScroll(u * 5, 0.1 + 0.5 * u), 30, `${variant} winding`);
    ok(states === 31, `${variant} moves at every step`);
  }
}

// ── 8. Other mechanisms ──────────────────────────────────────────────────────

function testMechanisms() {
  const K = createAtelier();
  const lowest = (o) => { o.updateWorldMatrix(true, true); return new THREE.Box3().setFromObject(o, true).min.y; };
  for (const variant of ['octavo_1720', 'press_folio_1455', 'b_format_paperback']) {
    const root = new THREE.Group();
    const book = L.createCodex(K, root, { variant, name: 'Book' });
    const { api, info } = book.userData;
    const { cover } = info.paper;
    near(book.userData.nx.physics.mass, info.paper.leaves * info.pageWidth * info.pageDepth * info.paper.grammage + cover, 0.05 * book.userData.nx.physics.mass, `${variant} weighs its leaves and cover`);
    api.setOpen(99);
    near(info.book.openAngle, info.maxOpen, 1e-9, `${variant} opens no further than its spine allows`);
    for (const reading of [0, info.paper.leaves * 0.3, info.paper.leaves - 1]) {
      api.setReading(reading);
      near(info.book.thicknessLeft + info.book.thicknessRight, info.paper.leaves * info.paper.caliper, 1e-12, `${variant} neither gains nor loses leaves at ${reading}`);
      for (const open of [0, 0.7, 1.9, info.maxOpen]) {
        api.setOpen(open);
        ok(lowest(book) > -0.0045, `${variant} lies on the desk at ${open} rad (${lowest(book)})`);
        ok(V.auditManifolds(root).ok, `${variant} stays closed as a solid at ${open} rad`);
      }
    }
    // Held, the same book opens evenly about its spine.
    api.setReading(info.paper.leaves / 2); api.setHeld(1); api.setOpen(1.6);
    root.updateMatrixWorld(true);
    const right = L.anchorAxis(L.anchorsOf(book).page, 'x', v3());
    near(Math.atan2(right.y, right.x), (Math.PI - 1.6) / 2, 1e-6, `${variant} held rises evenly on both sides`);
  }

  const coil = L.createCoilNotebook(K, new THREE.Group(), { name: 'Coil' });
  for (const angle of [0, 1, Math.PI, 4, 5.5, 2 * Math.PI]) {
    coil.userData.api.setOpen(angle);
    ok(lowest(coil) > -0.001, `coil notebook clears the desk at ${angle.toFixed(2)} rad (${lowest(coil)})`);
  }
  const stood = coil.userData.info.book.rise;
  coil.userData.api.setReading(60);
  near(coil.userData.info.book.rise - stood, 36 * coil.userData.info.paper.caliper, 1e-4, 'folded back, it stands on its own turned leaves');

  const paper = L.createNewspaper(K, new THREE.Group(), { name: 'Paper' });
  const box = (o) => { o.updateWorldMatrix(true, true); return new THREE.Box3().setFromObject(o, true).getSize(v3()); };
  for (const [u, w, d] of [[0, 0.3745, 0.2985], [1, 0.3745, 0.597], [2, 0.749, 0.597]]) {
    paper.userData.api.setUnfold(u);
    const size = box(paper);
    near(size.x, w, 0.002, `newspaper width at stage ${u}`);
    near(size.z, d, 0.002, `newspaper height at stage ${u}`);
  }
  for (let i = 0; i <= 20; i++) { paper.userData.api.setUnfold(i / 10); ok(lowest(paper) > -1e-3, `newspaper clears the desk at stage ${i / 10}`); }

  for (const variant of ['laptop_1991', 'laptop_2025']) {
    const root = new THREE.Group();
    const laptop = L.createLaptop(K, root, { variant, name: 'Laptop' });
    const { hinge: [hinge], screen } = L.anchorsOf(laptop);
    laptop.userData.api.setLid(0);
    root.updateMatrixWorld(true);
    ok(L.anchorAxis(screen, 'z', v3()).y < -0.99, `${variant} shut, its screen faces the keys`);
    const free = () => laptop.userData.anchors.lid.localToWorld(v3().set(0, 0, hinge.width)).sub(L.anchorPoint(hinge, v3()));
    const before = free();
    const q = 0.6;
    laptop.userData.api.setLid(q);
    root.updateMatrixWorld(true);
    ok(free().distanceTo(before.clone().applyAxisAngle(L.anchorAxis(hinge, 'y', v3()), -q)) < 1e-9, `${variant} lid turns by -q about its hinge`);
    laptop.userData.api.setLid(1.95);
    root.updateMatrixWorld(true);
    const out = L.anchorAxis(screen, 'z', v3());
    ok(out.z > 0.9 && out.y > 0.2 && L.anchorAxis(screen, 'y', v3()).y > 0.9, `${variant} open, its screen looks at the typist`);
  }

  // Telephone: the cord follows the handset, and higher digits take longer.
  for (const variant of ['dial_telephone_1937', 'push_button_telephone_1975']) {
    const root = new THREE.Group();
    const phone = L.createDeskTelephone(K, root, { variant, name: 'Telephone' });
    const { anchors, api } = phone.userData;
    let cord;
    phone.traverse((o) => { if (o.name.endsWith('.cord')) cord = o; });
    anchors.handset.position.y += 0.3; anchors.handset.rotation.z = 0.8;
    api.followHandset();
    const p = cord.geometry.attributes.position;
    const end = v3();
    for (let i = p.count - 6; i < p.count; i++) end.add(v3().fromBufferAttribute(p, i));
    ok(end.divideScalar(6).distanceTo(anchors.handset.userData.anchors.cordEnd.getWorldPosition(v3())) < 1e-3, `${variant} cord ends at the handset`);
    ok(anchors.ear.getWorldPosition(v3()).distanceTo(anchors.mic.getWorldPosition(v3())) > 0.13, `${variant} ear and mouth are a face apart`);
    if (api.dialTravel) {
      const order = [1, 2, 3, 4, 5, 6, 7, 8, 9, 0].map((d) => api.dialTravel(d));
      ok(order.every((t, i) => i === 0 || Math.abs(t - order[i - 1] - Math.PI / 6) < 1e-9), 'each digit is one hole further round');
      const stop = api.dialPoint(1, v3());
      api.setDial(api.dialTravel(5));
      const five = api.dialPoint(5, v3());
      api.setDial(api.dialTravel(1));
      ok(five.distanceTo(api.dialPoint(1, v3())) < 1e-6 && five.distanceTo(stop) > 0.01, 'every digit is dialled to the same stop');
    }
  }

  const machine = L.createPortableTypewriter(K, new THREE.Group(), { name: 'Machine' });
  const { api, anchors, info } = machine.userData;
  api.setTyped(0);
  const left = anchors.carriage.position.x;
  api.setTyped(10);
  near(left - anchors.carriage.position.x, 10 * info.characterPitch, 1e-12, 'the carriage steps left one pitch per character');
  api.setTyped(info.columns);
  near(anchors.carriage.position.x, left, 1e-12, 'and stands at the right again on a new line');
  seekSafe(machine.parent, (u) => { api.setTyped(Math.floor(u * 400)); api.setReturnLever(u); api.releaseKeys(); api.pressKey(2, Math.floor(u * 9), 0.013 * u); }, 24, 'typewriter');

  for (const variant of ['block_mouse_1985', 'contour_mouse_2012']) {
    const mouse = L.createMouse(K, new THREE.Group(), { variant, name: 'Mouse' });
    const { api: a, anchors: at, info: i } = mouse.userData;
    const drop = (key, other) => {
      const y = () => at[key].getWorldPosition(v3()).y, z = () => at[other].getWorldPosition(v3()).y;
      const [y0, z0] = [y(), z()];
      a.pressButton(key === 'pressLeft' ? 0 : 1, i.button.travel);
      const out = [y0 - y(), z0 - z()];
      a.pressButton(0, 0); a.pressButton(1, 0);
      return out;
    };
    for (const pair of [['pressLeft', 'pressRight'], ['pressRight', 'pressLeft']]) {
      const [own, other] = drop(...pair);
      ok(own > i.button.travel * 0.5 && own <= i.button.travel && other === 0, `${variant} ${pair[0]} clicks alone (${own})`);
    }
  }

  const box2 = L.createIndexCardBox(K, new THREE.Group(), { name: 'Cards', lid: 1.8 });
  box2.userData.api.setBrowse(180);
  const card = box2.userData.api.cardPoint(180, v3());
  box2.userData.api.setCard(0.03);
  near(box2.userData.api.cardPoint(180, v3()).y - card.y, 0.03, 1e-9, 'a card is drawn up by its lift');
}

// ── 9. Ink ───────────────────────────────────────────────────────────────────

function testInk() {
  const hosts = [['createSheaf', { variant: 'manuscript_sheets' }, 'dip_pen'], ['createSheaf', { variant: 'legal_pad', reading: 0 }, 'ballpoint'], ['createWaxTablets', { open: 2.9 }, 'bronze_stylus']];
  hosts.forEach(([make, options, tool], n) => {
    const cond = CONDITIONS[n];
    const K = createAtelier(cond.theme);
    const { root, spot } = stage(cond);
    const host = L[make](K, spot, { name: 'Host', ...options });
    const pen = L.createWritingInstrument(K, spot, { variant: tool, name: 'Pen', held: true });
    const node = host.userData.anchors.pageRight;
    const { lines } = host.userData.info;
    ok(lines.length > 5 && lines.every((l) => l.length > 0.08), `${make} offers writing lines`);
    const strokes = L.cursiveStrokes(lines.slice(0, 5), { seed: tool });
    equal(L.cursiveStrokes(lines.slice(0, 5), { seed: tool }), strokes, 'handwriting is deterministic');
    const trace = L.createInkTrace(K, node, strokes, { tip: pen.userData.info.tip });
    root.updateMatrixWorld(true);
    const frame = L.anchorsOf(host).page;
    const up = L.anchorAxis(frame, 'y', v3()), origin = L.anchorPoint(frame, v3());
    const shown = () => (trace.mesh.visible ? trace.mesh.geometry.drawRange.count : 0);

    let previous = -1;
    for (let i = 0; i <= 40; i++) { trace.setProgress(i / 40); ok(shown() >= previous, 'ink only accumulates'); previous = shown(); }
    equal(shown(), (trace.points - strokes.length + 1) * 6, 'the finished page shows every segment');
    trace.setTime(-1);
    equal(shown(), 0, 'nothing is written before the first contact');

    // The tip touches the paper exactly while ink is laid and lifts between strokes.
    const tip = v3();
    let down = 0, raised = 0;
    const box = new THREE.Vector3();
    for (let i = 0; i <= 300; i++) {
      const t = (trace.duration * i) / 300;
      const height = trace.nibPoint(t, tip).clone().sub(origin).dot(up) / cond.scale;
      if (trace.isDown(t)) {
        down++;
        near(height, 0.00024, 2.5e-4, 'the nib is on the page while it writes');
        // Growing end of the ribbon and nib coincide.
        trace.setTime(t);
        const p = trace.mesh.geometry.attributes.position;
        const k = trace.points * 2;
        box.fromBufferAttribute(p, k + 1).add(v3().fromBufferAttribute(p, k + 2)).multiplyScalar(0.5).applyMatrix4(node.matrixWorld);
        ok(box.distanceTo(tip) < 2e-5 || i % 300 === 0, `ink ends at the nib (${box.distanceTo(tip)})`);
      } else if (height > 0.0008) raised++;
    }
    ok(down > 60 && raised > 40, `${tool} both writes and lifts (${down}, ${raised})`);
    const rate = trace.length / trace.duration;
    ok(rate > 0.004 && rate < 0.0297, `overall pace ${rate} m/s stays below the pen-down speed`);
    const pace = (lines[0].length * 5) / trace.duration;
    ok(pace > 0.003 && pace < 0.0085, `the hand moves along the line at a human ${pace} m/s`);

    // Instrument posed on that point: tip on target, shaft along the asked direction.
    const local = spot.worldToLocal(trace.nibPoint(trace.duration * 0.4, v3()));
    const shaft = L.shaftDirection(pen.userData.info.tip.lean[1], 0.6);
    for (const roll of [0, 0.5]) {
      L.poseInstrument(pen, local, shaft, roll);
      root.updateMatrixWorld(true);
      ok(spot.worldToLocal(pen.userData.anchors.nib.getWorldPosition(v3())).distanceTo(local) < 1e-9, `${tool} tip lands on the contact point`);
      const along = v3().set(0, 1, 0).applyQuaternion(pen.userData.anchors.nib.getWorldQuaternion(new THREE.Quaternion()));
      ok(along.dot(shaft.clone().applyQuaternion(spot.getWorldQuaternion(new THREE.Quaternion()))) > 1 - 1e-9, `${tool} leans as asked`);
    }

    // Cost: one step rewrites the four vertices of the growing end, however long the text.
    const array = trace.mesh.geometry.attributes.position.array;
    trace.setProgress(0.5);
    const held = Float32Array.from(array);
    trace.setProgress(0.62);
    let changed = 0;
    for (let i = 0; i < array.length; i++) if (array[i] !== held[i]) changed++;
    ok(changed > 0 && changed <= 12, `a step rewrites ${changed} numbers of ${array.length}`);
    seekSafe(root, (u) => trace.setTime(u * trace.duration), 40, `${tool} writing`);
  });

  const K = createAtelier();
  const node = K.group(null);
  const stroke = Array.from({ length: L.TRACE_LIMIT + 1 }, (_, i) => [i * 1e-4, 0]);
  throws(() => L.createInkTrace(K, node, [stroke]), /limit/, 'a runaway stroke list throws');
  throws(() => L.createInkTrace(K, node, []), /at least one/, 'an empty one too');
  throws(() => L.createInkTrace(K, node, [[[0, 0, 1], [0.01, 0, 0.5]]]), /decrease/, 'and times that run backwards');
  // Broad nib: thick on one diagonal, hairline on the other.
  const width = (dx, dz) => {
    const t = L.createInkTrace(K, node, [[[0, 0], [dx, dz]]], { tip: { kind: 'broad', width: 0.0009, hair: 0.0002, angle: Math.PI / 4, ink: 'ironGall' }, progress: 1 });
    const p = t.mesh.geometry.attributes.position;
    return v3().fromBufferAttribute(p, 0).distanceTo(v3().fromBufferAttribute(p, 1));
  };
  near(width(0.01, -0.01), 0.0002, 1e-7, 'along the nib edge a broad pen draws a hairline');
  near(width(0.01, 0.01), 0.0009, 1e-7, 'across it, its full width');
}

// ── 10. Allocation and existing controllers ──────────────────────────────────

/** A scene with one of each live object and a pure function that drives it all to frame `i`. */
function liveScene() {
  const K = createAtelier();
  const root = new THREE.Group();
  const phone = L.createHandheld(K, root, { name: 'Phone' });
  const set = L.createDisplay(K, root, { variant: 'console_1955', name: 'Set' });
  const board = L.createKeyboard(K, root, { name: 'Board' });
  const mouse = L.createMouse(K, root, { variant: 'contour_mouse_2012', name: 'Mouse' });
  const tel = L.createDeskTelephone(K, root, { variant: 'push_button_telephone_1975', name: 'Tel' });
  const book = L.createCodex(K, root, { name: 'Book', open: Math.PI });
  const paper = L.createNewspaper(K, root, { name: 'Paper', unfold: 2 });
  const scroll = L.createScroll(K, root, { name: 'Scroll' });
  const sheet = L.createSheaf(K, root, { variant: 'manuscript_sheets', name: 'Sheet' });
  const trace = L.createInkTrace(K, sheet.userData.anchors.pageRight, L.cursiveStrokes(sheet.userData.info.lines.slice(0, 4)));
  const pen = L.createWritingInstrument(K, root, { name: 'Pen' });
  root.updateMatrixWorld(true);
  const screenLight = L.createScreenLight([set, phone], {
    exposure: { keyLux: 10, biasStops: -0.2 },
    room: { surfaceArea: 42, reflectance: 0.28 },
  });
  const at = v3(), shaft = L.shaftDirection(0.9);
  const handsetY0 = tel.userData.anchors.handset.position.y;
  const drive = (i) => {
    const u = (i % 500) / 500;
    phone.userData.api.setScroll(u * 0.3); phone.userData.api.screenPoint(u, 0.4, at);
    set.userData.api.setPowerAt(u * 30, 1, 25); set.userData.api.setTime(u);
    board.userData.api.releaseKeys(); board.userData.api.pressKey(2, i % 11, 0.002);
    mouse.userData.api.setWheel(u * 6); mouse.userData.api.pressButton(0, 0.0005 * u);
    tel.userData.anchors.handset.position.y = handsetY0 + 0.12 * u; tel.userData.api.followHandset();
    book.userData.api.setReading(100 + u * 4); book.userData.api.getLeafCornerWorld(u, at);
    paper.userData.api.setUnfold(1 + u); paper.userData.api.setHeld(u);
    scroll.userData.api.setScroll(u * 4, 0.4);
    trace.setTime(u * trace.duration); trace.nibPoint(u * trace.duration, at);
    L.poseInstrument(pen, at, shaft);
    screenLight.update(u * 10);
    screenLight.evaluate(u * 10);
  };
  return { root, drive };
}

/**
 * Bytes per frame still held after a full collection, with and without a deliberate leak. Runs in its own process.
 * The first round of 3000 frames keeps about 1 MB once (compiled code and what it learnt), on Node 22 the second
 * another 150 kB. After that nothing grows: 24000 frames keep 1 kB on Node 22 and 6 kB on Node 25. So the rounds
 * after those are measured, by the frame.
 */
function heapProbe() {
  const FRAMES = 3000;
  const { drive } = liveScene();
  const retained = (frame) => {
    globalThis.gc();
    const start = process.memoryUsage().heapUsed;
    for (let i = 0; i < FRAMES; i++) frame(i);
    globalThis.gc();
    return (process.memoryUsage().heapUsed - start) / FRAMES;
  };
  for (let round = 0; round < 3; round++) retained(drive);
  const clean = Math.min(retained(drive), retained(drive));
  const hoard = [];
  const leaking = retained((i) => { drive(i); hoard.push(v3()); });
  return { clean, leaking, kept: hoard.length };
}

function testRuntime() {
  const K = createAtelier();
  const { root, drive } = liveScene();
  const uuids = () => { const out = []; root.traverse((o) => { if (o.isMesh) out.push(o.geometry.uuid, o.material.uuid, o.geometry.attributes.position.array.length); }); return out.join(); };
  const buffers = () => { const out = new Set(); root.traverse((o) => { if (o.isMesh) out.add(o.geometry.attributes.position.array); }); return out; };
  const [before, kept] = [uuids(), buffers()];
  for (let i = 0; i < 400; i++) drive(i);
  equal(uuids(), before, 'setters never replace a geometry or material');
  equal([...buffers()].every((b) => kept.has(b)), true, 'nor a vertex buffer');
  // Measured in a child process: switching the collector's flag on in a running one upsets later suites.
  const child = spawnSync(process.execPath, ['--expose-gc', '--single-threaded', fileURLToPath(import.meta.url), '--heap-probe'], { encoding: 'utf8' });
  equal(child.status, 0, `the heap probe runs: ${child.stderr}`);
  const { clean, leaking } = JSON.parse(child.stdout);
  ok(clean < 10, `every frame keeps ${clean.toFixed(1)} bytes`);
  ok(leaking > 40, `one vector kept per frame is noticed (${leaking.toFixed(1)} bytes a frame)`);

  // Controllers already in the engine meet the new books at the right place.
  const M = NEngine.characters;
  for (const variant of ['royal_hardback', 'octavo_1720', 'book_of_hours_1410']) {
    const stageRoot = new THREE.Group();
    const desk = L.createExecutiveDesk(K, stageRoot, { name: 'Desk', yaw: Math.PI });
    const chair = L.createStudyChair(K, stageRoot, { name: 'Chair', z: -0.62 });
    L.pairChairToDesk(chair, desk);
    const reader = M.createFigure(K, stageRoot, { name: 'Reader' });
    const volume = L.placePropSafely(L.createCodex(K, null, { variant, name: 'Volume', open: Math.PI, reading: 60 }), desk, { u: 0.5, v: 0.72 });
    stageRoot.updateMatrixWorld(true);
    const base = M.poseSitStand(reader, { seat: M.seatSpecOf(reader, chair), u: 0 });
    for (const u of [0.35, 0.5, 0.65]) {
      reader.applyPose(M.poseBookTurn(reader, base, { hand: 1, book: volume, u, driveBook: true }));
      stageRoot.updateMatrixWorld(true);
      const corner = volume.userData.anchors.pageCorner;
      ok(V.measureGripSlip(reader, 1, corner) < 0.0015 || !Number.isFinite(V.measureGripSlip(reader, 1, corner)), `${variant}: the turning hand holds the corner at ${u}`);
      const progress = (u - 0.26) / 0.52;
      ok(corner.getWorldPosition(v3()).distanceTo(volume.userData.api.getLeafCornerWorld(progress, v3())) < 1e-6, `${variant}: book and controller agree on the corner at ${u}`);
    }
    M.poseOpenCloseBook(reader, base, { book: volume, u: 1, mode: 'close' });
    equal(volume.userData.info.book.openAngle, 0, `${variant} is shut by the existing controller`);
  }
}

// ── 11. Negative controls ────────────────────────────────────────────────────

function testNegativeControls() {
  const C = L.MEDIA_VIOLATION_CODES;
  for (const cond of CONDITIONS) {
    const K = createAtelier(cond.theme);
    const spoil = (make, options, edit) => {
      const { root, spot } = stage(cond);
      const item = L[make](K, spot, { name: 'Item', ...options });
      ok(L.auditMediaInterfaces(root).ok, `${make} is sound before it is spoiled`);
      edit(item, item.userData.nx.anchors);
      return L.auditMediaInterfaces(root);
    };
    const refit = (item, kind, over) => { item.userData.nx.anchors = { ...item.userData.nx.anchors, [kind]: { ...item.userData.nx.anchors[kind], ...over } }; };

    for (const [make, options] of [['createDisplay', { variant: 'tube_monitor_1999' }], ['createHandheld', { variant: 'tablet_2025' }], ['createProjectionScreen', {}]]) {
      const back = found(spoil(make, options, (item) => refit(item, 'screen', { x: [-1, 0, 0], z: [0, 0, -1] })), C.screen, 'BACKWARDS');
      ok(back && back.measured < -0.9 && back.suggestedFix.action === 'flip_frame', `${make}: a screen facing backwards is caught`);
      ok(found(spoil(make, options, (item, a) => refit(item, 'screen', { origin: [0, 0, a.screen.width] })), C.screen, 'OFF_FACE'), `${make}: a frame off the glass is caught`);
      const wide = found(spoil(make, options, (item, a) => refit(item, 'screen', { width: a.screen.width * 1.25 })), C.screen, 'SIZE');
      ok(wide && Math.abs(wide.measured * 1.25 / wide.required - 1) < 0.03, `${make}: a false width is caught`);
      ok(found(spoil(make, options, (item) => refit(item, 'screen', { luminance: 90000 })), C.screen, 'LUMINANCE'), `${make}: a screen brighter than a lamp is caught`);
      ok(found(spoil(make, options, (item) => refit(item, 'screen', { sagitta: 0.09 })), C.screen, 'SAGITTA'), `${make}: a false bulge is caught`);
    }
    for (const [make, options] of [['createKeyboard', {}], ['createLaptop', {}], ['createPortableTypewriter', {}]]) {
      const giant = spoil(make, options, (item) => refit(item, 'keyPlane', { keyPitch: 0.031 }));
      ok(found(giant, C.keys, 'PITCH')?.suggestedFix.to === 0.0205, `${make}: a 31 mm pitch is caught`);
      ok(found(giant, C.keys, 'SPACING'), `${make}: and does not match the caps`);
      ok(found(spoil(make, options, (item) => refit(item, 'keyPlane', { keyPitch: 0.009 })), C.keys, 'PITCH'), `${make}: a 9 mm pitch is caught`);
      ok(found(spoil(make, options, (item) => refit(item, 'keyPlane', { travel: 0.05 })), C.keys, 'TRAVEL'), `${make}: 50 mm of travel is caught`);
    }
    for (const [make, options] of [['createCodex', { variant: 'royal_hardback' }], ['createCodex', { variant: 'monumental_codex_700' }], ['createSheaf', { variant: 'legal_pad' }]]) {
      const thin = found(spoil(make, options, (item) => { item.userData.info.paper = { ...item.userData.info.paper, leaves: Math.round(item.userData.info.paper.leaves / 2) }; }), C.paper, 'PAGE_MASS');
      ok(thin && thin.measured > thin.required, `${make}: a book too heavy for its pages is caught`);
      ok(found(spoil(make, options, (item) => { item.userData.nx.physics.mass *= 0.5; }), C.paper, 'PAGE_MASS')?.suggestedFix.factor > 1.8, `${make}: so is one too light`);
      ok(found(spoil(make, options, (item) => { item.userData.info.paper = { ...item.userData.info.paper, caliper: item.userData.info.paper.caliper * 4 }; }), C.paper, 'THICKNESS'), `${make}: and one too thin for its paper`);
    }
    for (const variant of ['quill', 'pencil', 'chalk']) {
      const off = found(spoil('createWritingInstrument', { variant }, (item) => { item.userData.anchors.nib.position.y = 0.012; }), C.tip, 'OFF_TIP');
      ok(off && Math.abs(off.measured - 0.012) < 1e-3, `${variant}: a tip marked short of the point is caught`);
      ok(found(spoil('createWritingInstrument', { variant }, (item, a) => { item.userData.nx.anchors = { ...a, grips: [{ ...a.grips[0], origin: [0, 0.06, 0] }] }; }), C.tip, 'GRIP_REACH'), `${variant}: a grip far up the shaft is caught`);
    }
  }
  // The gates also read objects from elsewhere in the library.
  const { root, spot } = stage();
  L.createManuscriptFolio(createAtelier(), spot, { name: 'Folio' });
  equal(L.auditMediaInterfaces(root).stats, { screens: 0, keyboards: 0, papers: 0, tips: 0 }, 'an object that makes no claims is left alone');
}

// ── 12. Polish geometry & screen-to-lighting coupling ────────────────────────

function testPolishAndScreenLight() {
  // 12a. Broadsheet natural drape, unfold=2 spatial compliance (coplanar fix), held droop & seek parity.
  for (const cond of CONDITIONS) {
    const K = createAtelier(cond.theme);
    const { root, spot } = stage(cond);
    const top = bench(K, spot, 1.4, 1.0);
    const spread = L.createNewspaper(K, null, { name: 'Spread', unfold: 2 });
    ok(spread.userData.info.paperState.crestHeight >= 0.005, `unfold=2 crest height (${spread.userData.info.paperState.crestHeight}) clears 3 mm coplanar gate`);
    L.placePropSafely(spread, top, { u: 0.5, v: 0.5 });
    const spatial = V.auditSceneSpatial(root);
    ok(spatial.ok, `newspaper unfold=2 on bench passes spatial audit (${cond.theme}): ${spatial.violations.map((v) => v.code).join('; ')}`);
    ok(V.auditManifolds(root).ok, `newspaper unfold=2 is watertight (${cond.theme})`);
    ok(V.auditCollisions(root).ok, `newspaper unfold=2 clears collisions (${cond.theme})`);
  }
  {
    const K = createAtelier();
    const root = new THREE.Group();
    const paper = L.createNewspaper(K, root, { name: 'HeldPaper', unfold: 2, held: false });
    const upperRight = paper.getObjectByName('HeldPaper.upper.0').getObjectByName('HeldPaper.sheet');
    const upperLeft = paper.getObjectByName('HeldPaper.upper.1').getObjectByName('HeldPaper.sheet');
    const outerTopY = (mesh) => {
      const p = mesh.geometry.attributes.position;
      let maxX = -Infinity, minZ = Infinity, atY = 0;
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), z = p.getZ(i);
        if (x > maxX - 1e-4 && z < minZ + 1e-4) { maxX = Math.max(maxX, x); minZ = Math.min(minZ, z); atY = p.getY(i); }
      }
      return atY;
    };
    const flatY = outerTopY(upperRight);
    paper.userData.api.setHeld(1);
    const heldY = outerTopY(upperRight);
    ok(flatY - heldY > 0.02, `held newspaper upper outer corner droops by ${((flatY - heldY) * 1e3).toFixed(1)} mm`);
    // Left & right halves stay cleanly joined along the centre spine fold when held in a V-dihedral.
    root.updateMatrixWorld(true);
    const spineMid = (mesh) => {
      const p = mesh.geometry.attributes.position, best = v3();
      let bestScore = Infinity;
      for (let i = 0; i < p.count; i++) {
        const score = Math.abs(p.getX(i)) + Math.abs(p.getZ(i));
        if (score < bestScore) { bestScore = score; best.set(p.getX(i), p.getY(i), p.getZ(i)); }
      }
      return mesh.localToWorld(best);
    };
    ok(spineMid(upperRight).distanceTo(spineMid(upperLeft)) < 0.004, 'held newspaper halves stay joined along the spine crease');
    const states = seekSafe(root, (u) => { paper.userData.api.setUnfold(u * 2); paper.userData.api.setHeld(Math.sin(Math.PI * u)); }, 24, 'newspaper unfold+held');
    ok(states > 20, `newspaper unfold+held moves smoothly (${states} distinct states)`);
  }

  // 12b. Shut paperbacks & books: cover bands, spine title rules, recessed curved fore-edge.
  {
    const K = createAtelier();
    for (const variant of ['b_format_paperback', 'a_format_paperback', 'quarto_1600', 'royal_hardback', 'bound_notebook_1900']) {
      const root = new THREE.Group();
      const book = L.createCodex(K, root, { variant, name: 'Vol', open: 0 });
      const cover = book.getObjectByName('Vol.coverMarks');
      const label = book.getObjectByName('Vol.label');
      const spine = book.getObjectByName('Vol.spineMarks');
      if (variant === 'quarto_1600') ok(label, `${variant} has blind-tooled frame and fore-edge ties`);
      else ok(cover && cover.geometry.drawRange.count > 0, `${variant} has cover bands/rules`);
      ok(spine && spine.geometry.drawRange.count > 0, `${variant} has spine marks`);
      ok(V.auditManifolds(root).ok, `${variant} shut manifold is closed`);
      if (variant === 'b_format_paperback' || variant === 'royal_hardback') {
        // Measure concave/curved fore-edge variation along the closed page block's outer edge.
        const blocks = [];
        book.traverse((o) => { if (o.isMesh && o.name === 'Vol.block') blocks.push(o); });
        const foreSpan = () => {
          const ys = [];
          for (const b of blocks) {
            const p = b.geometry.attributes.position;
            let maxY = -Infinity;
            for (let i = 0; i < p.count; i++) maxY = Math.max(maxY, p.getY(i));
            // Fore-edge profile vertices lie near the top of the block (y > maxY - 0.008) on the z = +H/2 endcap.
            for (let i = 0; i < p.count; i++) if (p.getZ(i) > 0 && p.getY(i) > maxY - 0.008) ys.push(p.getY(i));
          }
          return ys.length ? Math.max(...ys) - Math.min(...ys) : 0;
        };
        const closedCurve = foreSpan();
        ok(closedCurve > 0.0005, `${variant} shut fore-edge has curved recess (${(closedCurve * 1e3).toFixed(2)} mm)`);
        book.userData.api.setOpen(Math.PI);
        ok(V.auditManifolds(root).ok, `${variant} open manifold stays closed`);
      }
    }
  }

  // 12c. Sculpted mice & 1975 push-button telephone coiled cord.
  {
    const K = createAtelier();
    const root = new THREE.Group();
    const tel = L.createDeskTelephone(K, root, { variant: 'push_button_telephone_1975', name: 'PushTel' });
    ok(tel.getObjectByName('PushTel.fasciaBezel') && tel.getObjectByName('PushTel.card'), '1975 telephone has chamfered keypad fascia and number card');
    const cord = tel.getObjectByName('PushTel.cord');
    // Helical coil excursion: measure transverse radial amplitude around the middle of the resting cord.
    const coilExcursion = () => {
      const p = cord.geometry.attributes.position;
      const rings = p.count / 6;
      const centres = [];
      for (let i = 0; i < rings; i++) {
        const c = v3();
        for (let j = 0; j < 6; j++) c.add(v3().fromBufferAttribute(p, i * 6 + j));
        centres.push(c.divideScalar(6));
      }
      let maxDev = 0;
      for (let i = 12; i < rings - 12; i++) {
        // Smooth local axis over 12 rings (~1 full helical turn) and measure radial offset from it.
        const avg = v3();
        for (let k = i - 6; k <= i + 6; k++) avg.add(centres[k]);
        avg.divideScalar(13);
        maxDev = Math.max(maxDev, centres[i].distanceTo(avg));
      }
      return maxDev;
    };
    const slackCoil = coilExcursion();
    ok(slackCoil > 0.0025, `1975 coiled cord has real helical coil radius (${(slackCoil * 1e3).toFixed(2)} mm)`);
    // On the hook its middle lies on the desk instead of floating over it, and never sinks in.
    {
      const p = cord.geometry.attributes.position;
      let low = Infinity;
      let lying = 0;
      for (let i = 0; i < p.count; i++) low = Math.min(low, p.getY(i));
      for (let i = 0; i < p.count; i++) if (p.getY(i) < 0.018) lying++;
      ok(low > -1e-4 && low < 0.004 && lying > 0.25 * p.count, `slack cord rests on the desk (lowest ${(low * 1e3).toFixed(1)} mm, ${((100 * lying) / p.count).toFixed(0)} percent down)`);
    }
    const y0 = tel.userData.anchors.handset.position.y;
    tel.userData.anchors.handset.position.y = y0 + 0.45;
    tel.userData.api.followHandset();
    const tautCoil = coilExcursion();
    ok(tautCoil < slackCoil, `coiled cord tightens smoothly when stretched (${(tautCoil * 1e3).toFixed(2)} < ${(slackCoil * 1e3).toFixed(2)} mm)`);
    tel.userData.anchors.handset.position.y = y0;
    seekSafe(root, (u) => {
      tel.userData.anchors.handset.position.y = y0 + 0.28 * u;
      tel.userData.anchors.handset.rotation.z = 0.6 * u;
      tel.userData.api.followHandset();
    }, 20, '1975 telephone coiled cord');

    const mRoot = new THREE.Group();
    const mouse = L.createMouse(K, mRoot, { variant: 'contour_mouse_2012', name: 'Contour' });
    ok(mouse.getObjectByName('Contour.wheelTrim') && mouse.getObjectByName('Contour.tyre'), '2012 contour mouse has grooved scroll wheel and collar trim');
    // Check buttons stay strictly inside the sculpted body width envelope (no protruding corners).
    const bodyBox = new THREE.Box3().setFromObject(mouse.getObjectByName('Contour.body'));
    mouse.traverse((o) => {
      if (o.name === 'Contour.buttonCap') {
        const cb = new THREE.Box3().setFromObject(o);
        ok(cb.min.x >= bodyBox.min.x - 1e-4 && cb.max.x <= bodyBox.max.x + 1e-4, 'contour mouse button caps conform inside shell width');
      }
    });
    // Its glides stay under the sole.
    for (const variant of ['block_mouse_1985', 'contour_mouse_2012']) {
      const one = L.createMouse(K, new THREE.Group(), { variant, name: 'Sole' });
      one.updateMatrixWorld(true);
      const outline = [];
      const v = v3();
      one.traverse((o) => { if (o.isMesh && /\.(body|base)$/.test(o.name)) { const p = o.geometry.attributes.position; for (let i = 0; i < p.count; i++) outline.push(v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld).clone()); } });
      const widthAt = (z) => Math.max(...outline.filter((q) => Math.abs(q.z - z) < 0.006).map((q) => Math.abs(q.x)));
      one.traverse((o) => { if (!o.isMesh || !o.name.endsWith('.glide')) return; const p = o.geometry.attributes.position; for (let i = 0; i < p.count; i++) { v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld); assert.ok(Math.abs(v.x) < widthAt(v.z), `${variant} glide stays under the body`); } });
      passed++;
    }
    // Verify smooth sub-millimetre normals (not 10mm-quantized facets) across the rear palm dome.
    const bodyGeo = mouse.getObjectByName('Contour.body').geometry;
    const bp = bodyGeo.attributes.position, bn = bodyGeo.attributes.normal;
    const distinctNormals = new Set();
    for (let i = 0; i < bp.count; i++) {
      if (bp.getY(i) < -0.025 && bp.getZ(i) > -0.015) {
        distinctNormals.add(`${bn.getX(i).toFixed(2)},${bn.getY(i).toFixed(2)},${bn.getZ(i).toFixed(2)}`);
      }
    }
    ok(distinctNormals.size > 40, `contour mouse palm dome has smooth un-quantized normals (${distinctNormals.size} distinct rear normals)`);
    const wheelStates = seekSafe(mRoot, (u) => { mouse.userData.api.setWheel(u * 2 * Math.PI); mouse.userData.api.pressButton(0, 0.0007 * u); }, 18, 'contour mouse wheel+click');
    ok(wheelStates > 15, `contour mouse wheel and clicks animate cleanly (${wheelStates} states)`);
  }

  // 12d. Every display variant tags a valid physical emitter passing range & era audits.
  {
    const K = createAtelier();
    const displayRows = ROWS.filter((r) => L.requiredAnchors(r).includes('screen'));
    ok(displayRows.length >= 20, `auditing ${displayRows.length} display variants for screen emitters`);
    for (const row of displayRows) {
      const root = new THREE.Group();
      const item = build(K, row, root);
      const em = L.screenEmitterOf(item);
      ok(em && em.source && em.lumens > 0, `${row.id} tags a physical screen emitter (${em?.source}, ${em?.lumens?.toFixed(2)} lm)`);
      const ranges = V.auditSourceRanges(root);
      ok(ranges.ok, `${row.id} emitter within physical source ranges: ${ranges.violations.map((v) => v.message).join('; ')}`);
      const eraYear = Math.max(row.eraStart, 1950);
      const era = V.auditEraConsistency(root, { year: eraYear });
      ok(era.ok, `${row.id} emitter era-consistent in ${eraYear}: ${era.violations.map((v) => v.message).join('; ')}`);
    }
  }

  // The ranges the gate allows fit the sets that exist: no wider than the catalog needs.
  {
    const K = createAtelier();
    const spread = {};
    for (const row of ROWS.filter((r) => L.requiredAnchors(r).includes('screen'))) {
      const e = L.screenEmitterOf(build(K, row, new THREE.Group()));
      (spread[e.source] ??= []).push(e.lumens);
    }
    for (const id of ['crt_screen', 'flat_panel']) {
      const [lo, hi] = NEngine.core.LIGHT_SOURCES[id].lumensRange;
      ok(lo > 0.5 * Math.min(...spread[id]) && hi < 1.3 * Math.max(...spread[id]), `${id} range ${lo} to ${hi} lm follows sets of ${Math.min(...spread[id]).toFixed(1)} to ${Math.max(...spread[id]).toFixed(0)} lm`);
    }
    for (const id of ['crt_screen', 'crt_green']) equal(NEngine.core.LIGHT_SOURCES[id].kelvinRange[0], 6000, `${id} keeps its colour range`);
  }

  // 12e. Live display setter coupling to emitter state, chromaticity, and laptop lid gating.
  {
    const K = createAtelier();
    const root = new THREE.Group();
    const tv = L.createDisplay(K, root, { variant: 'console_1955', name: 'TV55' });
    const tvEm = L.screenEmitterOf(tv);
    const V1 = L.POWER_MODELS.valve_tube;
    tv.userData.api.setPowerAt(0.5, 1, 30);
    equal(tvEm.state.on, false, 'CRT emitter is off before warm-up');
    equal(tvEm.state.level, 0, 'CRT emitter level is 0 when off');
    tv.userData.api.setPowerAt(1 + V1.delay + V1.rise * 0.4, 1, 30);
    const warmLevel = tvEm.state.level;
    ok(tvEm.state.on && warmLevel > 0, `CRT emitter glows during warm-up (${warmLevel.toFixed(3)})`);
    tv.userData.api.setPowerAt(28, 1, 30);
    const fullLevel = tvEm.state.level;
    ok(fullLevel > warmLevel, `CRT emitter rises from warm-up (${warmLevel.toFixed(3)}) to steady (${fullLevel.toFixed(3)})`);
    tv.userData.api.setPowerAt(30 + V1.collapse + V1.fade * 12, 1, 30);
    equal(tvEm.state.on, false, 'CRT emitter turns off after phosphor decay');
    // Chromaticity shift: switching to P31 green phosphor updates emitter color live.
    tv.userData.api.setPower(true);
    tv.userData.api.setWhitePoint(...L.WHITE_POINTS.p31);
    ok(tvEm.color[1] > tvEm.color[0] * 1.3 && tvEm.color[1] > tvEm.color[2] * 1.3, 'CRT emitter color follows P31 green phosphor');

    const osc = L.createDisplay(K, root, { variant: 'oscilloscope_1960', name: 'Scope' });
    const oscEm = L.screenEmitterOf(osc);
    equal(oscEm.source, 'crt_green', 'oscilloscope uses crt_green source');
    osc.userData.api.setWave(2, 0.2);
    const lowAmp = oscEm.state.level;
    osc.userData.api.setWave(6, 0.95);
    ok(oscEm.state.level > lowAmp, 'oscilloscope emitter flux increases with waveform trace length/amplitude');

    const lap = L.createLaptop(K, root, { variant: 'laptop_2025', name: 'Lap' });
    const lapEm = L.screenEmitterOf(lap);
    lap.userData.api.setLid(0);
    equal(lapEm.state.on, false, 'shut laptop gates screen light emitter off');
    equal(lapEm.state.level, 0, 'shut laptop emits zero room flux');
    lap.userData.api.setLid(1.95);
    ok(lapEm.state.on && lapEm.state.level > 0, 'open laptop emits room spill');

    const phone = L.createHandheld(K, root, { variant: 'slab_phone_2024', name: 'Phone' });
    const phEm = L.screenEmitterOf(phone);
    phone.userData.api.setContent('blank');
    phone.userData.api.setBrightness(200);
    const b200 = phEm.state.level;
    phone.userData.api.setBrightness(600);
    near(phEm.state.level / b200, 3, 1e-6, 'handheld emitter level scales linearly with luminance');
  }

  // 12f. Dark-room screen-spill verification + lighting_audit gates across 4 display classes & 3 conditions.
  const darkCases = [
    { label: '1955 CRT dark room', make: 'createDisplay', opts: { variant: 'console_1955' }, year: 1955, brightness: 120, subject: [0, 0.56, 0.72], normal: [0, 0.5, -0.86] },
    { label: '1984 monitor dark desk', make: 'createDisplay', opts: { variant: 'composite_monitor_1984' }, year: 1984, brightness: 160, subject: [0, 0.22, 0.50], normal: [0, 0.3, -0.95] },
    { label: '2025 laptop dark desk', make: 'createLaptop', opts: { variant: 'laptop_2025', open: 1.98 }, year: 2025, brightness: 220, subject: [0, 0.24, 0.42], normal: [0, 0.2, -0.98] },
    { label: '2024 phone face dark', make: 'createHandheld', opts: { variant: 'slab_phone_2024', content: 'message', held: true }, year: 2024, brightness: 550, subject: [0, 0.28, 0.0], normal: [0, -1, 0] },
  ];
  darkCases.forEach((tc, idx) => {
    const cond = CONDITIONS[idx % CONDITIONS.length];
    const K = createAtelier(cond.theme);
    const root = new THREE.Group();
    const item = L[tc.make](K, root, { name: 'Screen', ...tc.opts });
    item.userData.api.setBrightness(tc.brightness);
    root.updateMatrixWorld(true);
    const sl = L.createScreenLight(root, {
      exposure: { meterAt: tc.subject, biasStops: -0.2 },
      room: { surfaceArea: 42, reflectance: 0.28 },
      softShadows: true,
    });
    sl.update(10);
    const state = sl.compose(10, null, { shadowSpan: 3.5 });
    const fullAudit = V.auditLighting({
      root,
      pool: sl.pool,
      year: tc.year,
      state,
      subject: tc.subject,
      setting: 'screen_lit',
      exposure: sl.exposure,
      t: 10,
    });
    ok(fullAudit.ok, `${tc.label} passes full auditLighting: ${fullAudit.violations.map((v) => `${v.code}:${v.message}`).join('; ')}`);
    const flux = V.auditFluxPlausibility(V.poolFluxRecords(sl.pool, 10, sl.exposure));
    ok(flux.ok, `${tc.label} passes flux plausibility: ${flux.violations.map((v) => v.message).join('; ')}`);
    const budget = V.auditLightBudget(sl.pool);
    ok(budget.ok, `${tc.label} stays inside rig light budget`);
    const illum = V.auditIlluminance(state, { subject: tc.subject, setting: 'screen_lit', exposure: sl.exposure, normal: tc.normal });
    ok(illum.ok, `${tc.label} delivers screen_lit illuminance (${illum.illuminance?.toFixed(2)} lx): ${illum.violations.map((v) => v.message).join('; ')}`);
    // Highlight-preserving exposure adaptation keeps steady screen white below washout knee.
    const setWhite = item.userData.info.display.white;
    const whiteGain = setWhite / item.userData.info.display.referenceWhite;
    ok(whiteGain > 0.7 && whiteGain <= 1.25, `${tc.label} adapts display white cleanly without washout (gain=${whiteGain.toFixed(3)})`);
  });

  // Daylight linear photometry: adaptScreenExposure uses exact linear gain in bright daylight.
  {
    const K = createAtelier();
    const tv = L.createDisplay(K, new THREE.Group(), { variant: 'console_1955', name: 'DayTV' });
    tv.userData.api.setBrightness(120);
    const dayExp = createExposure({ keyLux: 10000 });
    const ref = L.adaptScreenExposure(tv, dayExp);
    near(120 / ref, 120 * dayExp.scale, 1e-6, 'adaptScreenExposure preserves exact linear photometry in bright daylight');
  }

  // Shadow cache stability & seek parity for createScreenLight over CRT power + brightness changes.
  {
    const K = createAtelier();
    const scene = new THREE.Scene();
    const tv = L.createDisplay(K, scene, { variant: 'console_1955', name: 'CacheTV' });
    scene.updateMatrixWorld(true);
    const sl = L.createScreenLight(tv, {
      exposure: { keyLux: 10, biasStops: -0.2 },
      room: { surfaceArea: 42, reflectance: 0.28 },
      softShadows: true,
    });
    const rig = createLightingRig();
    scene.add(rig.group);
    const states = [80, 120, 160, 100].map((cd, i) => {
      tv.userData.api.setBrightness(cd);
      tv.userData.api.setTime(i * 2);
      sl.update(i * 2);
      return sl.compose(i * 2, null, { shadowSpan: 3.5 });
    });
    const cache = V.auditShadowCacheStability({ scene, rig, states });
    ok(cache.ok, `screen light brightness/content changes keep shadow cache stable: ${cache.violations.map((v) => v.message).join('; ')}`);

    // Seek parity across CRT warm-up/on/collapse/off + pool spot slot output.
    const V1 = L.POWER_MODELS.valve_tube;
    const snap = (t) => {
      tv.userData.api.setPowerAt(t, 1, 22);
      tv.userData.api.setTime(t);
      sl.update(t);
      const ev = sl.evaluate(t);
      const s0 = ev.spots[0];
      return `${signature(scene)}|${s0.intensity.toFixed(6)}|${s0.color.map((c) => c.toFixed(5)).join(',')}|${ev.bounce.lux.toFixed(6)}`;
    };
    const ts = Array.from({ length: 25 }, (_, i) => i * 1.4);
    const fwd = ts.map(snap);
    equal(ts.slice().reverse().map(snap).reverse(), fwd, 'createScreenLight reverse seek matches forward');
    const shuf = V.shuffled(ts.map((_, i) => i), 42);
    const shufOut = [];
    for (const idx of shuf) shufOut[idx] = snap(ts[idx]);
    equal(shufOut, fwd, 'createScreenLight shuffled seek matches forward');
    ok(new Set(fwd).size > 15, `createScreenLight tracks live tube curve (${new Set(fwd).size} distinct states)`);
    void V1;
  }

  // 12g. Synthetic negative controls for screen lighting gates.
  {
    const K = createAtelier();
    // Out-of-range screen flux is caught by auditSourceRanges.
    const badFluxRoot = new THREE.Group();
    const badTv = L.createDisplay(K, badFluxRoot, { variant: 'console_1955', name: 'BadFlux' });
    L.screenEmitterOf(badTv).lumens = 99999;
    const fluxReport = V.auditSourceRanges(badFluxRoot);
    ok(!fluxReport.ok && fluxReport.violations.some((v) => v.code === 'SOURCE_FLUX_RANGE'), 'synthetic over-bright screen emitter fails auditSourceRanges');

    // Modern flat panel and smartphone placed in 1950 are caught by auditEraConsistency.
    for (const [make, variant] of [['createDisplay', 'thin_panel_2024'], ['createHandheld', 'slab_phone_2024']]) {
      const anachronRoot = new THREE.Group();
      L[make](K, anachronRoot, { variant, name: 'Future' });
      const eraReport = V.auditEraConsistency(anachronRoot, { year: 1950 });
      ok(!eraReport.ok && eraReport.violations.some((v) => v.code === 'ANACHRONISTIC_SOURCE'), `${variant} in 1950 fails auditEraConsistency`);
    }

    // Screen switched OFF or laptop lid SHUT drops dark-room spill to 0 lx -> caught by auditIlluminance.
    const darkOffRoot = new THREE.Group();
    const tvOff = L.createDisplay(K, darkOffRoot, { variant: 'console_1955', name: 'OffTV' });
    const slOff = L.createScreenLight(darkOffRoot, { exposure: { keyLux: 8 }, room: { surfaceArea: 42, reflectance: 0.28 } });
    tvOff.userData.api.setPower(false);
    slOff.update(5);
    const offIllum = V.auditIlluminance(slOff.compose(5), { subject: [0, 0.56, 0.72], setting: 'screen_lit', exposure: slOff.exposure, normal: [0, 0.5, -0.86] });
    ok(!offIllum.ok && offIllum.violations.some((v) => v.code === 'ILLUMINANCE_OUT_OF_BAND'), 'powered-off CRT fails dark-room screen_lit illuminance gate');

    const shutLapRoot = new THREE.Group();
    const shutLap = L.createLaptop(K, shutLapRoot, { variant: 'laptop_2025', name: 'ShutLap', open: 1.98 });
    const slLap = L.createScreenLight(shutLapRoot, { exposure: { keyLux: 8 }, room: { surfaceArea: 42, reflectance: 0.28 } });
    shutLap.userData.api.setLid(0);
    slLap.update(5);
    const shutIllum = V.auditIlluminance(slLap.compose(5), { subject: [0, 0.24, 0.42], setting: 'screen_lit', exposure: slLap.exposure, normal: [0, 0.2, -0.98] });
    ok(!shutIllum.ok && shutIllum.violations.some((v) => v.code === 'ILLUMINANCE_OUT_OF_BAND'), 'shut laptop fails dark-room screen_lit illuminance gate');

    // Invalid API arguments throw RangeError.
    throws(() => L.createScreenLight(null), RangeError, 'createScreenLight rejects null target');
    throws(() => L.createScreenLight(new THREE.Group()), RangeError, 'createScreenLight rejects group with no tagged screens');
    throws(() => slOff.compose(0, 'nonexistent_mood'), RangeError, 'createScreenLight.compose rejects unknown mood');
    throws(() => L.adaptScreenExposure(new THREE.Group(), createExposure({ keyLux: 10 })), RangeError, 'adaptScreenExposure rejects non-display');
    throws(() => L.adaptScreenExposure(tvOff, { scale: 0 }), RangeError, 'adaptScreenExposure rejects invalid exposure');
  }
}

export async function runMediaTests() {
  passed = 0;
  testRows();
  testBuilds();
  testPlacement();
  testKeys();
  testScreens();
  testPower();
  testPagesAndScrolls();
  testMechanisms();
  testInk();
  testRuntime();
  testNegativeControls();
  testPolishAndScreenLight();
  console.log(`Screens, devices, written media and ink passed (${passed} checks, ${ROWS.length} variants, 3-condition sweep).`);
  return passed;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain && process.argv.includes('--heap-probe')) console.log(JSON.stringify(heapProbe()));
else if (isMain) await runMediaTests();
