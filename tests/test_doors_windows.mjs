#!/usr/bin/env node
/**
 * NEngine Doors, Windows, Wall Controls & Leaf Dynamics Verification Suite
 *
 *   1. Variant rows: schema, citations, eras, and built masses against recorded ones
 *   2. Every variant built in three conditions passes every audit, before and after baking
 *   3. Anchors and setters: axis conventions, motion signs, handedness, clamping, switching points
 *   4. Hand forces for three door masses against closer moments and access limits
 *   5. Leaf dynamics: measured speed band, rest at both ends, closers, friction, seek safety
 *   6. Operating record: every part can be planned and driven by its own data
 *   7. Every hung leaf clears its own frame through its whole swing; fitting into existing shells,
 *      with a direct measure of masonry overlap
 *   8. Swept volumes flag furniture and props left in the way
 *   9. Negative controls: each check is shown the defect it guards against
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as NEngine from '../src/index.js';
import { THREE, createAtelier } from '../src/core/index.js';
import * as D from '../src/kinematics/leaf_dynamics.js';
import * as L from '../src/library/index.js';
import * as V from '../src/validation/index.js';
import { countTriangleIntersections } from '../src/validation/geometry.js';

const DEG = Math.PI / 180;
const CONDITIONS = [
  { theme: 'night_study', yaw: 0, scale: 1 },
  { theme: 'archival_paper', yaw: Math.PI / 2, scale: 1.05 },
  { theme: 'night_study', yaw: -0.57, scale: 0.95 },
];
const TABLES = [L.DOOR_VARIANTS, L.WINDOW_VARIANTS, L.WALL_CONTROL_VARIANTS];
const SOURCES = [L.DOOR_SOURCES, L.WINDOW_SOURCES, L.WALL_CONTROL_SOURCES];
const ROWS = TABLES.flatMap((t) => Object.values(t));

let passed = 0;
const ok = (value, message) => { assert.ok(value, message); passed++; };
const equal = (a, b, message) => { assert.deepEqual(a, b, message); passed++; };
const near = (a, b, tol, message) => { assert.ok(Math.abs(a - b) <= tol, `${message}: ${a} is not within ${tol} of ${b}`); passed++; };
const within = (v, [lo, hi], message) => { assert.ok(v >= lo && v <= hi, `${message}: ${v} is outside [${lo}, ${hi}]`); passed++; };
const throws = (fn, pattern, message) => { assert.throws(fn, pattern, message); passed++; };
const has = (report, code) => report.violations.some((v) => v.code === code);
const clean = (report, message) => ok(report.ok, `${message}: ${JSON.stringify((report.violations || report.open)?.slice(0, 3))}`);

function stage({ yaw = 0, scale = 1 } = {}) {
  const root = new THREE.Group();
  const spot = new THREE.Group();
  spot.position.set(1.3, 0, -0.8);
  spot.rotation.y = yaw;
  spot.scale.setScalar(scale);
  root.add(spot);
  return { root, spot };
}
const build = (K, parent, row, opts = {}) => L[row.factory](K, parent, { ...(row.options || {}), name: 'Piece', ...opts });
const point = (frame) => L.anchorPoint(frame, new THREE.Vector3());
const axis = (frame, k) => L.anchorAxis(frame, k, new THREE.Vector3());

// ── 1. Rows ──────────────────────────────────────────────────────────────────

function testRows() {
  TABLES.forEach((table, i) => {
    for (const row of Object.values(table)) {
      const { ok: valid, errors } = L.validateVariant(row, { sources: SOURCES[i] });
      ok(valid, `${row.id}: ${errors.join('; ')}`);
      assert.ok(typeof L[row.factory] === 'function', `${row.id} names a real factory`);
    }
    for (const [key, text] of Object.entries(SOURCES[i])) assert.ok(text.length > 20 && !/\/(Users|home|private|var)\/|file:|\.md\b/.test(text), `${key}: ${text}`);
  });
  const doors = L.queryVariants(L.DOOR_VARIANTS, { family: 'door' });
  const windows = L.queryVariants(L.WINDOW_VARIANTS, { family: 'window' });
  ok(doors.length >= 12 && windows.length >= 10 && Object.keys(L.WALL_CONTROL_VARIANTS).length >= 6, `${doors.length} doors, ${windows.length} windows`);
  ok(Math.min(...doors.map((r) => r.eraStart)) <= 1300 && doors.some((r) => r.eraEnd === null), 'doors span the Middle Ages to now');
  ok(new Set([...doors, ...windows].flatMap((r) => r.culture)).size >= 15, 'and many cultures');
  equal(L.queryVariants(L.DOOR_VARIANTS, { culture: 'japanese' }).map((r) => r.id), ['door.shoji_pair'], 'query by culture');

  // Leaves weigh what a museum's scales say, within the spread of timber.
  const K = createAtelier();
  const weigh = (row, opts) => L.anchorsOf(build(K, null, row, opts)).hinge.reduce((s, h) => s + h.mass, 0);
  near(weigh(L.DOOR_VARIANTS['door.plank_great']), 81, 81 * 0.1, 'plank door leaf against its recorded mass');
  within(weigh(L.DOOR_VARIANTS['door.carved_leaf']), [57.6 * 0.75, 57.6 * 1.1], 'carved leaf against its recorded mass');
  within(weigh(L.DOOR_VARIANTS['door.star_pair']), [36, 54], 'star pair inside the museum estimate');
  within(weigh(L.DOOR_VARIANTS['door.flush_lever']), [31.8, 72.6], 'flush steel leaf inside the published range');
  within(weigh(L.DOOR_VARIANTS['door.glass_leaf']), [47, 66], 'toughened glass leaf with its fittings');
  near(build(K, null, L.WINDOW_VARIANTS['window.jali']).userData.nx.physics.mass, 96.6, 96.6 * 0.06, 'marble jali against its recorded mass');

  equal(NEngine.resolveCatalog('library/door/createDoor'), L.createDoor, 'the door catalog is routed');
  ok(['library/window/createWindow', 'library/wall_control/createWallControl'].every((r) => NEngine.resolveCatalog(r)), 'as are windows and controls');
  throws(() => L.createDoor(K, null, { variant: 'saloon' }), /unknown variant "saloon"/, 'an unknown door throws');
  throws(() => L.createWindow(K, null, { variant: 'porthole' }), /porthole/, 'an unknown window throws');
  throws(() => L.createWallControl(K, null, { variant: 'dimmer' }), /dimmer/, 'an unknown control throws');
  throws(() => L.createDoor(K, null, { variant: 'six_panel', leafWidth: 2.4 }), /made from/, 'a leaf beyond its type throws');
}

// ── 2. Builds ────────────────────────────────────────────────────────────────

function testBuilds() {
  const sizes = {};
  for (const cond of CONDITIONS) {
    const K = createAtelier(cond.theme);
    for (const row of ROWS) {
      const tell = `${row.id} (${cond.theme}, yaw ${cond.yaw.toFixed(2)}, scale ${cond.scale})`;
      const { root, spot } = stage(cond);
      const o = build(K, spot, row);
      const audit = (when) => {
        clean(V.auditPhysicalPlausibility(root), `${tell} physical plausibility ${when}`);
        clean(V.auditManifolds(root), `${tell} manifolds ${when}`);
        clean(L.auditOperation(root), `${tell} operation ${when}`);
      };
      audit('as built');
      clean(V.auditSceneSpatial(root), `${tell} spatial`);
      clean(V.auditPhysicalBorders(root), `${tell} borders`);
      ok(V.auditTransforms(root).ok, `${tell} transforms`);
      equal(o.userData.nx.physics.variant.id, row.id, 'the object carries its row');
      equal((o.userData.nx.furniture || o.userData.nx.prop).com, o.userData.nx.physics.com, 'margins use the measured centre of mass');
      sizes[row.id] = o.userData.nx.physics.mass;
      K.bakeStaticGroup(root);
      audit('after baking');
    }
    // Both hands of every single leaf.
    for (const id of ['plank_great', 'oak_panelled', 'six_panel', 'carved_leaf', 'deco_metal', 'flush_lever', 'glass_leaf', 'barn_slider']) {
      const { root, spot } = stage(cond);
      const o = L.createDoor(K, spot, { variant: id, hinge: 'right', name: 'Right' });
      clean(L.auditOperation(root), `${id} hung right`);
      clean(V.auditPhysicalPlausibility(root), `${id} hung right`);
      if (id !== 'barn_slider') equal(o.userData.info.operation.parts[0].handing, 'right', `${id} says so`);
    }
  }
  ok(sizes['door.bronze_pair'] > 10 * sizes['door.six_panel'], 'bronze weighs an order more than mahogany');
  // Named builds do not depend on what was built before them.
  const digest = () => { const { root, spot } = stage(); const K = createAtelier(); build(K, spot, L.DOOR_VARIANTS['door.bronze_pair']); build(K, spot, L.WINDOW_VARIANTS['window.jali']); root.updateMatrixWorld(true); return V.computeSceneSignature(root); };
  equal(digest(), digest(), 'builds are deterministic');
}

// ── 3. Anchors and setters ───────────────────────────────────────────────────

function testAnchors() {
  for (const cond of CONDITIONS) {
    const K = createAtelier(cond.theme);
    for (const hinge of ['left', 'right']) {
      const { root, spot } = stage(cond);
      const door = L.createDoor(K, spot, { variant: 'flush_lever', hinge, name: 'Door' });
      root.updateMatrixWorld(true);
      const { hinge: [line], handle } = L.anchorsOf(door);
      const { parts: [part] } = L.operationOf(door);
      const api = door.userData.api;
      const before = point(handle[0]);
      api.setOpen(0.7);
      root.updateMatrixWorld(true);
      const moved = point(handle[0]).sub(before);
      ok(moved.dot(axis(line, 'z')) > 0.3 * cond.scale && moved.dot(axis(line, 'x')) < 0, `${hinge}: the leaf opens toward +Z of its hinge`);
      api.setOpen(9);
      near(Math.abs(door.userData.anchors.leaf.rotation.y), line.max, 1e-12, `${hinge}: the leaf stops at its limit`);
      api.setOpen(-1);
      equal(Math.abs(door.userData.anchors.leaf.rotation.y), 0, `${hinge}: and at the frame`);
      root.updateMatrixWorld(true);
      // Pressing works both levers downward, each inside its own range.
      const drop = handle.map((h) => point(h).y);
      api.setHandle(0.6);
      root.updateMatrixWorld(true);
      handle.forEach((h, i) => {
        ok(point(h).y < drop[i] - 0.02 * cond.scale, `${hinge}: ${h.name} dips`);
        const own = part.handles[i].sign * 0.6;
        ok(own >= h.min && own <= h.max, `${hinge}: ${h.name} turns inside [${h.min}, ${h.max}]`);
      });
      api.setHandle(5);
      near(Math.abs(handle[0].node.rotation.z), part.latch.release, 1e-12, 'the lever stops when the bolt is free');
      api.setDoorState(0, 0);
      root.updateMatrixWorld(true);
      // From the pull side, hinges on the left leave the handle to the right hand.
      const [pull, push] = part.handles;
      equal([part.handing, pull.side, pull.lead, push.side, push.lead], hinge === 'left' ? ['left', 'pull', 'right', 'push', 'left'] : ['right', 'pull', 'left', 'push', 'right'], `${hinge}: sides and hands`);
      // The hand really lies on that side of someone standing at the stated spot.
      for (const h of part.handles) {
        const facing = new THREE.Vector3(...h.toward);
        const right = facing.clone().cross(new THREE.Vector3(0, 1, 0));
        const local = door.worldToLocal(point(handle[h.index]));
        const hingeLocal = new THREE.Vector3(...line.origin);
        equal(local.clone().sub(hingeLocal).dot(right) > 0 ? 'right' : 'left', h.lead, `${hinge}: ${h.side} side leads with the hand by the latch`);
        const clear = Math.hypot(h.stand[0] - line.origin[0], h.stand[2] - line.origin[2]);
        if (h.side === 'pull') ok(clear > line.width, `${hinge}: the pull side stands clear of the swing`);
        ok((h.stand[2] - line.origin[2]) * -h.toward[2] > 0, 'and faces the leaf');
      }
      ok(line.closer.size === L.closerFor(line.width, 46).size && line.friction > 0, 'the closer suits the leaf');
      near(line.inertia, (line.mass * line.width ** 2) / 3, 0.15 * line.inertia, 'a flush leaf turns like a uniform plate');
    }
  }

  // Sills, heads, slides and wings follow the same contract.
  const K = createAtelier();
  const { root, spot } = stage();
  const hopper = L.createWindow(K, spot, { variant: 'clerestory', name: 'Hopper' });
  const vent = L.createWindow(K, spot, { variant: 'curtain_wall', name: 'Vent', x: 5 });
  const sash = L.createWindow(K, spot, { variant: 'georgian_sash', name: 'Sash', x: 9 });
  const wheel = L.createDoor(K, spot, { variant: 'revolving', name: 'Wheel', x: 12 });
  root.updateMatrixWorld(true);
  const track = (o, set) => { const f = L.anchorsOf(o).handle[0]; const a = point(f); set(); root.updateMatrixWorld(true); return point(f).sub(a); };
  const tilt = track(hopper, () => hopper.userData.api.setOpen(0.4));
  ok(tilt.z > 0.1 && tilt.y < 0, 'a hopper leans into the room');
  const lifted = track(vent, () => vent.userData.api.setOpen(0.3));
  ok(lifted.z < -0.1 && lifted.y > 0, 'a top-hung vent swings out and up');
  near(track(sash, () => sash.userData.api.setSlide(0, 0.25)).y, 0.25, 1e-9, 'a sash rises by what it is given');
  equal(L.anchorsOf(sash).slider.length, 2, 'both sashes slide');
  near(L.anchorsOf(sash).slider[0].mass, 2 * L.measureBody(sash, L.WINDOW_VARIANTS['window.georgian_sash'].body, { under: sash.userData.anchors.lower }).mass, 1e-9, 'and carry their counterweights with them');
  const turned = track(wheel, () => wheel.userData.api.setTurn(0.2));
  const bar = L.anchorsOf(wheel).handle[0];
  ok(turned.length() > 0.1 && turned.dot(axis(bar, 'z')) < 0, 'a wing moves away from the hand that pushes it');
  throws(() => L.createDoor(K, null, { variant: 'revolving', wings: 6 }), /3 or 4 wings/, 'a revolving door has three or four wings');

  // Controls: the state follows the depth, never the clock.
  for (const row of Object.values(L.WALL_CONTROL_VARIANTS)) {
    const o = build(K, spot, row, { y: 1.1 });
    const { api } = o.userData;
    for (const part of L.operationOf(o).parts) {
      ok(part.actuation > 0 && part.actuation < part.travel, `${row.id}: ${part.id} switches inside its travel`);
      const [below, above] = [part.actuation * 0.98, part.actuation * 1.02];
      if (part.id !== 'off') ok(api.stateOf(below) !== api.stateOf(above), `${row.id}: ${part.id} changes state at its threshold`);
      equal([part.states[0].to, part.states[1].from], [part.actuation, part.actuation], `${row.id}: states meet at the threshold`);
      within(part.force[1], [0.5, 22.2], `${row.id}: force within reach of one hand`);
    }
    const frame = L.anchorsOf(o).handle[0];
    ok(['push', 'turn', 'pull'].includes(frame.motion), `${row.id}: ${frame.motion}`);
  }
  const lift = build(K, spot, L.WALL_CONTROL_VARIANTS['device.lift_call'], { name: 'Lift' });
  near(L.operationOf(lift).parts[0].travel, 0.002, 1e-12, 'lift button travel as published');
}

// ── 4. Forces ────────────────────────────────────────────────────────────────

function testForces() {
  // Three door masses: the smallest closer that fits, and the hand that works against it.
  for (const [mass, width, size] of [[20, 0.75, 1], [38, 0.85, 2], [58, 0.95, 3]]) {
    const closer = L.closerFor(width, mass);
    equal(closer.size, size, `${mass} kg on ${width} m takes size ${size}`);
    const arm = width - 0.07;
    const [lo, hi] = [L.handleForce(closer.closing[0], arm), L.handleForce(closer.opening, arm)];
    const friction = L.handleForce(D.hingeFriction({ mass, width, height: 2 }), arm);
    within(friction, [0.2, L.OPENING_FORCE_LIMITS.interior.value], `${mass} kg without a closer opens inside the interior limit`);
    ok(lo > friction && lo < L.OPENING_FORCE_LIMITS.first30Degrees.value && hi < 55, `${mass} kg: ${lo.toFixed(1)} to ${hi.toFixed(1)} N against the closer`);
    const free = D.planLeafSwing({ mass, width, to: 90 * DEG });
    const held = D.planLeafSwing({ mass, width, to: 90 * DEG, resist: closer.closing[1] });
    ok(held.duration > free.duration && held.peakForce > free.peakForce * 0.9, `${mass} kg: a closer slows the hand`);
    within(free.peakForce, [15, 50], `${mass} kg: one relaxed hand is enough`);
  }
  ok(L.handleForce(47, 0.95 - 0.07) > L.OPENING_FORCE_LIMITS.first30Degrees.value, 'a size 3 closer at its limit is beyond the accessible force');
  equal([D.handForceFor(30), D.handForceFor(1000)], [45, 120], 'heavy leaves get body weight, up to a limit');
  throws(() => D.leafInertia(-1, 0.8), RangeError, 'a negative mass throws');
}

// ── 5. Dynamics ──────────────────────────────────────────────────────────────

const LEAVES = [[20.6, 0.762], [27, 0.762], [40, 0.9]];

function testDynamics() {
  const s = D.leafState();
  const angleOf = (plan) => (t) => D.evalLeaf(t, plan, s).position;
  for (const [mass, width] of LEAVES) {
    const tell = `${mass} kg, ${width} m`;
    const swing = D.planLeafSwing({ mass, width, to: 85 * DEG, resist: D.hingeFriction({ mass, width, height: 2 }) });
    const report = D.auditLeafMotion(angleOf(swing), { seconds: swing.duration });
    clean(report, `${tell} opens`);
    within(report.stats.peakSpeed, D.LEAF_LIMITS.measuredPeak, `${tell} peak speed in the filmed band`);
    within(swing.duration, [1, 1.75], `${tell} takes as long as the filmed doors`);
    const pull = D.planLeafSwing({ mass, width, to: 60 * DEG });
    within(pull.duration, [D.OPERATION_TIMES.pullOpen.lo - 0.05, D.OPERATION_TIMES.pullOpen.hi], `${tell} pulled to 60 degrees`);
    const brisk = D.planLeafSwing({ mass, width, from: 70 * DEG, to: 0, pace: 1.35 });
    within(brisk.duration, [0.8, 1.35], `${tell} closed briskly`);
    clean(D.auditLeafMotion(angleOf(brisk), { seconds: brisk.duration }), `${tell} closes`);

    // At rest at both ends, and its velocity is the slope of its position throughout.
    for (const plan of [swing, pull, brisk]) {
      const [a, b] = [D.evalLeaf(0, plan), D.evalLeaf(plan.duration, plan)];
      equal([a.position, a.velocity, b.position, b.velocity], [plan.from, 0, plan.to, 0], `${tell} rests exactly at both ends`);
      const e = 1e-5;
      ok(Math.abs(D.evalLeaf(e, plan).velocity) < 1e-4 && Math.abs(D.evalLeaf(plan.duration - e, plan).velocity) < 1e-4, `${tell} leaves and arrives without speed`);
      let worst = 0;
      for (let i = 1; i < 400; i++) {
        const t = (plan.duration * i) / 400;
        const slope = (D.evalLeaf(t + e, plan).position - D.evalLeaf(t - e, plan).position) / (2 * e);
        worst = Math.max(worst, Math.abs(slope - D.evalLeaf(t, plan).velocity));
      }
      ok(worst < 1e-4, `${tell} velocity matches position (${worst})`);
    }

    const closer = D.planCloserSwing({ from: 90 * DEG, inertia: D.leafInertia(mass, width), moment: L.closerFor(width, mass).closing[0] });
    const shut = D.auditLeafMotion(angleOf(closer), { seconds: closer.duration, driver: 'closer' });
    clean(shut, `${tell} shuts under its closer`);
    ok(shut.stats.sweepTime >= 5 && closer.latchSpeed > closer.sweepSpeed, `${tell} sweeps for ${shut.stats.sweepTime.toFixed(2)} s, then picks up to latch`);
    const spring = D.planCloserSwing({ from: 90 * DEG, inertia: D.leafInertia(mass, width), moment: 13, spring: true });
    clean(D.auditLeafMotion(angleOf(spring), { seconds: spring.duration, driver: 'spring' }), `${tell} on a spring hinge`);

    // Let go halfway: friction stops the leaf, and a stop catches it softly.
    const loose = D.planRelease(swing, { at: 0.6, decel: 1.2, drag: 0.3 });
    clean(D.auditLeafMotion(angleOf(loose), { seconds: loose.duration }), `${tell} released`);
    equal(D.evalLeaf(0.4, loose).position, D.evalLeaf(0.4, swing).position, `${tell} is the driven swing until the hand lets go`);
    const caught = D.planRelease(swing, { at: 0.6, decel: 0.3, limit: 100 * DEG });
    near(caught.to, 100 * DEG, 1e-9, `${tell} settles on its stop`);
    clean(D.auditLeafMotion(angleOf(caught), { seconds: caught.duration }), `${tell} against its stop`);
  }

  // Heavier is slower, everything else equal.
  const T = [5, 20, 40, 80, 160, 400].map((mass) => D.planLeafSwing({ mass, width: 0.9, to: 90 * DEG }).duration);
  ok(T.every((t, i) => i === 0 || t >= T[i - 1]) && T[5] > 1.6 * T[0], `mass slows a leaf: ${T.map((t) => t.toFixed(2)).join(', ')} s`);
  const hingeOf = (id) => L.anchorsOf(build(createAtelier(), null, L.DOOR_VARIANTS[id])).hinge[0];
  const [bronze, cupboard] = [hingeOf('door.bronze_pair'), hingeOf('storage.cabinet_unit')];
  ok(D.planLeafSwing({ ...bronze, to: 80 * DEG }).duration > 3 * D.planLeafSwing({ ...cupboard, to: 80 * DEG }).duration, 'a bronze leaf does not swing like a cupboard');

  // Slides, sashes and drawers in their recommended times.
  const slide = (spec, band, name) => {
    const plan = D.planSlide(spec);
    clean(D.auditLeafMotion(angleOf(plan), { seconds: plan.duration, unit: 'm' }), name);
    within(plan.duration, band, `${name} time`);
    return plan;
  };
  slide({ mass: 4, to: 0.86, mu: 0.3 }, [0.8, 1.5], 'a paper screen');
  slide({ mass: 4, to: 0.3, mu: 0.3 }, [0.6, 1], 'a drawer');
  const sash = slide({ mass: 30, to: 0.6, friction: 45, pace: 0.75 }, [1, 2], 'a sash');
  const settle = D.planRelease(sash, { at: 0.7, decel: 45 / 30, limit: 0.6 });
  ok(settle.to > 0.1 && settle.to < 0.6, 'a balanced sash stays where friction leaves it');
  clean(D.auditLeafMotion(angleOf(settle), { seconds: settle.duration, unit: 'm' }), 'a released sash');
  const roll = D.planRelease(D.planSlide({ mass: 45, to: 1.05, mu: 0.02 }), { at: 1, decel: 0.02 * L.GRAVITY, limit: 1.05 });
  near(roll.to, 1.05, 1e-9, 'a barn slider rolls on to its stop');
  ok(roll.phases.includes('cushion'), 'and is caught there');

  const turn = D.planRevolve({ inertia: 90, radius: 1 });
  clean(D.auditLeafMotion(angleOf(turn), { seconds: turn.duration }), 'a revolving door');
  ok(turn.peakSpeed <= 1.2 && turn.to > Math.PI && turn.phases.at(-1) === 'coast', 'is walked through half a turn and coasts on');
  let speed = Infinity;
  for (let t = turn.releasedAt; t <= turn.duration; t += 0.05) { const v = D.evalLeaf(t, turn, s).velocity; assert.ok(v <= speed + 1e-12, 'coasting never gains speed'); speed = v; }
  passed++;

  // Handle first, then the bolt, then the leaf.
  const action = D.planDoorAction({ mass: 27, width: 0.762, to: 90 * DEG, release: 40 * DEG });
  const st = D.doorActionState();
  clean(D.auditLeafMotion((t) => D.evalDoorAction(t, action, st), { seconds: action.duration, release: 40 * DEG }), 'handle and leaf');
  equal([D.evalDoorAction(action.turnT - 1e-6, action, st).angle, D.evalDoorAction(action.start, action, st).angle], [0, 0], 'the leaf waits for the bolt');
  within(action.start - action.turnT, [0.1, 0.2], 'for a tenth or two of a second');
  equal(D.evalDoorAction(action.duration, action, st).handle, 0, 'the handle has sprung back at the end');
  const closing = D.planDoorAction({ mass: 27, width: 0.762, from: 90 * DEG, to: 0, release: 40 * DEG });
  ok(!D.evalDoorAction(0.5, closing, st).latched && D.evalDoorAction(9, closing, st).latched, 'a closed leaf latches');

  // Buttons and switches.
  const ps = D.pressState();
  const button = D.planPress({ travel: 0.002, actuation: 0.0013 });
  ok(!D.evalPress(0.02, button, ps).actuated && D.evalPress(0.15, button, ps).actuated && D.evalPress(9, button, ps).depth === 0, 'a button calls and returns');
  const flick = D.planPress({ travel: 50 * DEG, snapAt: 25 * DEG });
  ok(flick.duration < 0.2 && D.evalPress(9, flick, ps).depth === 50 * DEG && ps.actuated, 'a toggle snaps over and stays');
  for (let i = 0; i <= 200; i++) { const p = D.evalPress((flick.duration * i) / 200, flick, ps); assert.ok(p.actuated === p.depth >= 25 * DEG && p.depth <= 50 * DEG + 1e-12); }
  passed++;

  // Any order of evaluation gives the same bits, and nothing new is allocated.
  for (const plan of [D.planLeafSwing({ mass: 27, width: 0.762, to: 1.5 }), turn, settle, D.planCloserSwing({ from: 1.57, inertia: 9, moment: 13 })]) {
    const frames = Array.from({ length: 240 }, (_, i) => i);
    const run = (order) => { const out = new Float64Array(480); const o = D.leafState(); for (const f of order) { D.evalLeaf(f / 60, plan, o); out[2 * f] = o.position; out[2 * f + 1] = o.velocity; } return Buffer.from(out.buffer).toString('base64'); };
    const forward = run(frames);
    equal([run(frames.slice().reverse()), run(V.shuffled(frames, 1729))], [forward, forward], 'forward, reverse and shuffled agree');
    ok(D.evalLeaf(0.3, plan, s) === s, 'the caller keeps its own state object');
    ok(Object.isFrozen(plan), 'a plan cannot drift');
  }
  for (const [name, row] of Object.entries(D.OPERATION_TIMES)) {
    ok(row.lo <= row.value && row.value <= row.hi && L.BASIS.includes(row.basis) && D.OPERATION_SOURCES[row.src], `${name} is a sourced time`);
  }
  throws(() => D.planLeafSwing({ mass: 20, width: 0.8, to: 0 }), RangeError, 'a swing through nothing throws');
  throws(() => D.planRelease(sash, { at: 99, decel: 1 }), /inside the driven motion/, 'a release after the end throws');
  throws(() => D.planCloserSwing({ from: 1, inertia: 9, moment: 0 }), /moment/, 'a closer without a moment throws');
}

// ── 6. Operating records ─────────────────────────────────────────────────────

function testOperation() {
  for (const cond of CONDITIONS) {
    const K = createAtelier(cond.theme);
    let parts = 0;
    for (const row of ROWS) {
      const { root, spot } = stage(cond);
      const o = build(K, spot, row);
      const op = L.operationOf(o);
      if (!op) { ok(row.family === 'window' && !L.anchorsOf(o)?.hinge, `${row.id} is fixed and says so`); continue; }
      ok(Object.isFrozen(op) && op.gaze.length > 0, `${row.id} records its operation`);
      op.parts.forEach((part, i) => {
        parts++;
        ok(typeof o.userData.api[part.set] === 'function' && Object.keys(part.times).length > 0, `${row.id} ${part.id} names its setter and times`);
        const control = part.frame === 'handle';
        const plan = L.planOperation(o, { part: i, action: control ? 'press' : 'open' });
        const seconds = L.operationSeconds(plan);
        const frame = control ? null : part.frame === 'revolve' ? L.anchorsOf(o).revolve : L.anchorsOf(o)[part.frame][part.index];
        const unit = part.frame === 'slider' ? 'm' : 'rad';
        if (!control) {
          const report = D.auditLeafMotion((t) => { const st = L.driveOperation(plan, t); return { position: st.position, handle: st.handle ?? null }; }, { seconds, unit, arm: plan.plan.swing?.arm, release: part.latch?.release ?? 0 });
          clean(report, `${row.id} ${part.id} opens as real parts do`);
          if (part.frame === 'hinge') near(report.stats.duration > 0.3 ? 1 : 0, 1, 0, `${row.id} ${part.id} takes real time`);
          const end = L.driveOperation(plan, seconds + 1).position;
          near(end, part.frame === 'revolve' ? plan.plan.to : frame.max, 1e-9, `${row.id} ${part.id} reaches its limit`);
        } else ok(L.driveOperation(plan, seconds * 0.999).depth >= 0, `${row.id} ${part.id} can be worked`);
        // Seek safety of the posed object, not only of the numbers.
        const sign = (t) => { L.driveOperation(plan, t); root.updateMatrixWorld(true); return V.computeSceneSignature(root); };
        const ts = [0, 0.31, 0.62, 0.93].map((u) => u * seconds);
        const forward = ts.map(sign);
        equal(ts.slice().reverse().map(sign).reverse(), forward, `${row.id} ${part.id} poses alike in reverse`);
        assert.ok(new Set(forward).size > 1, `${row.id} ${part.id} moves`);
      });
    }
    ok(parts > 40, `${parts} parts driven (${cond.theme})`);
  }
  const K = createAtelier();
  const door = L.createDoor(K, null, { variant: 'flush_lever', name: 'Closer' });
  const shut = L.planOperation(door, { action: 'closer', from: 90 * DEG });
  within(L.operationSeconds(shut), [6, 9], 'the closer takes its time');
  L.driveOperation(shut, 99);
  equal(Math.abs(door.userData.anchors.leaf.rotation.y), 0, 'and shuts the door');
  throws(() => L.planOperation(L.createDoor(K, null, { variant: 'six_panel' }), { action: 'closer' }), /no closer/, 'a door without a closer cannot shut itself');
  throws(() => L.planOperation(L.createWindow(K, null, { variant: 'picture' })), /no operable part/, 'a fixed window cannot be opened');
  // The two links of the closer arm keep their length through the whole swing.
  const joint = (part, x) => { door.updateMatrixWorld(true); let hit; door.traverse((o) => { if (o.name === `Closer.${part}`) hit = o; }); return new THREE.Vector3(x, 0, 0).applyMatrix4(hit.matrixWorld); };
  for (let q = 0; q <= 100; q += 10) {
    door.userData.api.setOpen(q * DEG);
    const gap = joint('closerArm', 0.235).setY(0).distanceTo(joint('closerFore', 0).setY(0));
    assert.ok(gap < 1e-9, `the arm stays joined at ${q} degrees: ${gap}`);
  }
  passed++;
}

// ── 7. Clearance and fitting ─────────────────────────────────────────────────

// Hinges, pins and the closer join leaf to frame, so only they may touch both.
const JOINTS = /butts|pin|strap|pintle|closer|\.arm|\.fore|floorSpring/;
const under = (o, node) => { for (let q = o; q; q = q.parent) if (q === node) return true; return false; };

function clashes(o, root, slot, angles) {
  const nodes = L.operationOf(o).parts.map((p) => o.userData.anchors[`${p.id}Node`]);
  const soup = (keep) => {
    const out = [];
    const v = new THREE.Vector3();
    o.traverse((mesh) => {
      if (!mesh.isMesh || JOINTS.test(mesh.name) || !keep(mesh)) return;
      const { position } = mesh.geometry.attributes;
      const { index } = mesh.geometry;
      for (let i = 0; i < (index ? index.count : position.count); i++) out.push(...v.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(mesh.matrixWorld).toArray());
    });
    return new Float32Array(out);
  };
  const hits = [];
  for (const q of angles) {
    o.userData.api.setLeaf(slot, q);
    root.updateMatrixWorld(true);
    if (countTriangleIntersections(soup((m) => under(m, nodes[slot])), soup((m) => !nodes.some((n) => under(m, n))), 1)) hits.push(Math.round(q / DEG));
  }
  o.userData.api.setLeaf(slot, 0);
  return hits;
}

function testClearance() {
  const K = createAtelier();
  let leaves = 0;
  for (const row of ROWS) for (const hinge of row.family === 'door' ? ['left', 'right'] : ['left']) {
    const { root, spot } = stage();
    const o = build(K, spot, row, { hinge });
    if (!L.anchorsOf(o)?.hinge) continue;
    L.anchorsOf(o).hinge.forEach((h, i) => {
      leaves++;
      equal(clashes(o, root, i, [0.08, 0.25, 0.5, 0.75, 0.9, 1].map((u) => u * h.max)), [], `${row.id} ${h.name}, hinges ${hinge}, clears its frame`);
    });
  }
  ok(leaves > 25, `${leaves} leaves swung`);
  // Control: a leaf hung 20 mm out of place runs into its jamb.
  for (const variant of ['six_panel', 'flush_lever', 'plank_great']) {
    const { root, spot } = stage();
    const o = L.createDoor(K, spot, { variant, name: 'Askew' });
    o.userData.anchors.leaf.position.x -= 0.02;
    ok(clashes(o, root, 0, [0.3, 0.8]).length > 0, `${variant} hung askew is caught`);
  }
}

const FITS = [
  ['createStudyShell', 'window', 'createWindow', { variant: 'georgian_sash' }], ['createStudyShell', 'window', 'createWindow', { variant: 'mullioned_casement' }],
  ['createStudyShell', 'window', 'createWindow', { variant: 'oriel' }], ['createStudyShell', 'window', 'createWindow', { variant: 'mashrabiya' }],
  ['createStudyShell', 'window', 'createWindow', { variant: 'shutters', swing: 'out', keep: true }], ['createStudyShell', 'window', 'createWindow', { variant: 'curtain', keep: true }],
  ['createLectureHallShell', 'clerestory.1', 'createWindow', { variant: 'clerestory' }], ['createLectureHallShell', 'clerestory.0', 'createWindow', { variant: 'lancet' }],
  ['createGlassCorridorShell', 'door', 'createDoor', { variant: 'flush_lever' }], ['createGlassCorridorShell', 'door', 'createDoor', { variant: 'six_panel', swing: 'out', hinge: 'right' }],
  ['createGlassCorridorShell', 'door', 'createDoor', { variant: 'barn_slider' }], ['createVaultedArchiveShell', 'gate', 'createDoor', { variant: 'plank_great' }],
];

function testFitting() {
  for (const theme of ['night_study', 'archival_paper', 'night_study']) {
    const K = createAtelier(theme);
    for (const [make, id, factory, opts] of FITS) {
      const tell = `${opts.variant} in ${make}`;
      const { root, spot } = stage(theme === 'archival_paper' ? CONDITIONS[1] : CONDITIONS[2]);
      const shell = L[make](K, spot, { name: 'Shell' });
      const opening = L.openingsOf(shell).find((o) => o.id.endsWith(id));
      const o = L.fitOpening(K, shell, id, L[factory], { ...opts, name: 'Fitted' });
      const { fit } = o.userData.info;
      ok(o.parent === shell && fit.opening === opening.id && (opts.keep ? fit.removed.length === 0 : fit.removed.length > 0), `${tell}: takes the place of what was there`);
      ok(L.masonryOverlap(shell, o) < 0.001, `${tell}: ${(L.masonryOverlap(shell, o) * 1000).toFixed(2)} mm into the wall`);
      clean(V.auditSceneSpatial(root, { profile: 'hard' }), `${tell} spatial`);
      clean(V.auditPhysicalBorders(root), `${tell} borders`);
      clean(V.auditPhysicalPlausibility(root), `${tell} physical`);
      clean(V.auditManifolds(root), `${tell} manifolds`);
      clean(L.auditOperation(root), `${tell} operation`);
      // `in` opens into the room, along the wall's own normal.
      const hinge = L.anchorsOf(o)?.hinge?.[0];
      if (hinge && ['six_panel', 'flush_lever', 'plank_great'].includes(opts.variant)) {
        root.updateMatrixWorld(true);
        const inward = new THREE.Vector3(...opening.normal).transformDirection(shell.matrixWorld);
        near(axis(hinge, 'z').dot(inward), opts.swing === 'out' ? -1 : 1, 1e-6, `${tell}: opens ${opts.swing || 'in'}`);
      }
    }
  }
  const K = createAtelier();
  // An arch over a square leaf becomes a lunette; the leaf stays below the springing line.
  const arched = { w: 1.3, h: 3, arch: 'round', depth: 0.2, sill: 0 };
  const door = L.createDoor(K, null, { variant: 'six_panel', leafWidth: undefined, opening: { ...arched, w: 1.05 } });
  ok(door.userData.info.leafHeight < 3 - 1.05 / 2, 'a square leaf keeps to the springing line');
  near(door.userData.nx.physics.bounds.max[1], 3, 0.01, 'and the lunette fills the arch');
  const pair = L.createDoor(K, null, { variant: 'salon_pair', opening: { ...arched, w: 1.6, h: 3.6 } });
  clean(V.auditManifolds(pair), 'a lunette over double doors');
  const { spot } = stage();
  const study = L.createStudyShell(K, spot, { name: 'Study' });
  throws(() => L.fitOpening(K, study, 'cellar', L.createDoor), /no opening "cellar"/, 'an unknown opening throws');
  throws(() => L.fitOpening(K, study, 'window', L.createWindow, { variant: 'curtain_wall' }), /made from/, 'a window that cannot be that small throws');
  ok(study.children.some((c) => c.name === 'Study.window.glass'), 'and leaves the shell as it was');
  const hall = L.createLectureHallShell(K, spot, { name: 'Hall' });
  throws(() => L.fitOpening(K, hall, 'clerestory.2', L.createWindow, { variant: 'georgian_sash' }), /arched head/, 'a square sash does not go under an arch');

  // Control: a window drawn 40 mm too wide for its hole is measured in the masonry.
  const bad = L.fitOpening(K, study, 'window', (k, p, o) => L.createWindow(k, p, { ...o, opening: { ...o.opening, w: o.opening.w + 0.08 } }), { variant: 'picture', name: 'TooWide' });
  near(L.masonryOverlap(study, bad), 0.04, 0.002, 'an oversized window is caught');
  throws(() => L.masonryOverlap(study, L.createWindow(K, null, { variant: 'picture' })), /not fitted/, 'a loose window has no hole to compare with');
}

// ── 8. Swept volumes ─────────────────────────────────────────────────────────

function testSweeps() {
  const flagged = (root) => ({ swing: has(V.auditSceneSpatial(root), 'DOOR_SWING_BLOCKED'), zone: has(V.auditPhysicalBorders(root), 'EXCLUSION_ZONE_BREACH') });
  for (const cond of CONDITIONS) {
    const K = createAtelier(cond.theme);
    for (const [variant, hinge] of [['six_panel', 'left'], ['flush_lever', 'right'], ['salon_pair', 'left']]) {
      const scene = (x, z, opts = {}) => { const { root, spot } = stage(cond); L.createDoor(K, spot, { variant, hinge, name: 'Door', ...opts }); L.createStudyChair(K, spot, { name: 'Chair', x, z }); return root; };
      const tell = `${variant} hung ${hinge} (yaw ${cond.yaw.toFixed(2)})`;
      equal(flagged(scene(0, 0.55)), { swing: true, zone: true }, `${tell}: a chair in the swing is flagged twice`);
      equal(flagged(scene(0, 1.6)), { swing: false, zone: false }, `${tell}: a chair beyond the swing is not`);
      equal(flagged(scene(0, -0.6)), { swing: false, zone: false }, `${tell}: nor one on the push side`);
      equal(flagged(scene(0, 0.55, { clearance: false })), { swing: false, zone: false }, `${tell}: a door can waive its clearance`);
    }
    const zone = (make, opts, x, z, thing = 'createStudyChair') => { const { root, spot } = stage(cond); L[make](K, spot, { name: 'Unit', ...opts }); L[thing](K, spot, { name: 'Thing', x, z }); return flagged(root).zone; };
    ok(zone('createWindow', { variant: 'shutters', y: 0.4 }, -0.7, 0.3) && !zone('createWindow', { variant: 'shutters', y: 1.2 }, -0.7, 0.3), 'a chair blocks low shutters and passes below high ones');
    ok(zone('createDoor', { variant: 'barn_slider' }, 1.2, 0.22) && !zone('createDoor', { variant: 'barn_slider' }, 1.2, 0.8), 'the wall beside a slider must stay clear');
    ok(zone('createDrawerUnit', {}, 0, 0.5) && !zone('createDrawerUnit', {}, 0, 1.1), 'drawers need room to come out');
    ok(zone('createCabinetUnit', {}, 0.2, 0.55) && !zone('createCabinetUnit', {}, 0.2, 1.1), 'and cupboard doors to swing');
    ok(zone('createDoor', { variant: 'revolving' }, 0.2, 0.7) && !zone('createDoor', { variant: 'revolving' }, 0, 1.8), 'nothing stands in a revolving door');
  }
}

// ── 9. Negative controls ─────────────────────────────────────────────────────

function testControls() {
  const audit = (fn, opts = {}) => D.auditLeafMotion(fn, { seconds: 1.2, ...opts });
  const ramp = (t, T = 1.2) => Math.min(1, Math.max(0, t / T));
  for (const angle of [75 * DEG, 90 * DEG, 105 * DEG]) {
    // A leaf that leaves the latch at full speed, as an ease-out curve makes it do.
    ok(has(audit((t) => angle * (1 - (1 - ramp(t)) ** 3)), 'LEAF_START_SPEED'), 'an ease-out leaf starts at speed');
    ok(has(audit((t) => angle * ramp(t) ** 3), 'LEAF_END_SPEED'), 'an ease-in leaf stops dead');
    ok(has(audit((t) => angle * ramp(t)), 'LEAF_START_SPEED'), 'a linear leaf does both');
    ok(has(audit((t) => { const u = ramp(t, 0.75); return angle * u ** 3 * (10 - 15 * u + 6 * u * u); }), 'LEAF_OVERSPEED'), 'a smooth but hurried leaf is too fast');
  }
  const jump = audit((t) => (t < 0.6 ? 0 : 1.2));
  ok(has(jump, 'LEAF_ACCELERATION') && has(jump, 'LEAF_START_SPEED'), 'a leaf that jumps is caught');
  ok(has(audit((t) => 0.4 * Math.sin(Math.PI * 2 * ramp(t)) * ramp(t)), 'LEAF_BELOW_STOP'), 'a leaf that passes its stop is caught');
  ok(has(audit((t) => ({ angle: 1.2 * ramp(t) ** 2 * (3 - 2 * ramp(t)), handle: 0 }), { release: 0.7 }), 'LEAF_BEFORE_HANDLE'), 'a leaf that ignores its latch is caught');
  ok(has(audit((t) => ({ angle: 0, handle: t > 0.5 ? 0.7 : 0 }), { release: 0.7 }), 'HANDLE_OVERSPEED'), 'a handle that jumps is caught');
  const hasty = D.planCloserSwing({ from: 90 * DEG, inertia: 9, moment: 13, sweepSeconds: 2.5 });
  ok(has(D.auditLeafMotion((t) => D.evalLeaf(t, hasty).position, { seconds: hasty.duration, driver: 'closer' }), 'CLOSER_TOO_FAST'), 'a hasty closer is caught');

  // The operating record against the object: each fault on its own.
  for (const cond of CONDITIONS) {
    const K = createAtelier(cond.theme);
    const fault = (spoil, variant = 'flush_lever') => {
      const { root, spot } = stage(cond);
      const door = L.createDoor(K, spot, { variant, name: 'Door' });
      const nx = door.userData.nx;
      const { operation } = door.userData.info;
      const copy = { ...operation, parts: operation.parts.map((p) => ({ ...p, handles: p.handles.map((h) => ({ ...h })) })) };
      const anchors = { ...nx.anchors, handle: nx.anchors.handle.map((h) => ({ ...h })), hinge: nx.anchors.hinge.map((h) => ({ ...h })) };
      spoil({ door, parts: copy.parts, anchors });
      door.userData.info = { ...door.userData.info, operation: copy };
      nx.anchors = anchors;
      return L.auditOperation(root);
    };
    clean(fault(() => {}), 'an untouched door passes');
    const { side, hinge, threshold, setter, missing } = L.OPERATION_CODES;
    ok(has(fault(({ parts }) => { const [a, b] = parts[0].handles; [a.side, b.side] = [b.side, a.side]; }), side), 'handles listed for the wrong sides are caught');
    ok(has(fault(({ anchors }) => { const h = anchors.handle[0]; h.origin = [h.origin[0], h.origin[1], -h.origin[2] - 0.1]; h.z = [0, 0, -1]; h.x = h.x.map((v) => -v); }), side), 'a handle on the wrong face is caught');
    ok(has(fault(({ anchors }) => { anchors.handle[0].origin = [-0.8, 0, 0.05]; }), hinge), 'a handle by the hinges is caught');
    ok(has(fault(({ parts }) => { parts[0].latch = { release: 2, angle: 0.05 }; }), threshold), 'a latch the handle cannot reach is caught');
    ok(has(fault(({ door }) => { const { setLeaf } = door.userData.api; door.userData.api = { ...door.userData.api, setLeaf: (i, q) => setLeaf(i, -q + 0.9) }; }), setter), 'a setter that turns the leaf the other way is caught');
    ok(has(fault(({ parts }) => { parts[0].set = 'setGhost'; }), setter), 'a setter that does not exist is caught');
    ok(has(fault(({ parts }) => { parts[0].index = 4; }), missing), 'a missing frame is caught');
    // The general anchor gate still rejects a handle in mid-air.
    const { root, spot } = stage(cond);
    const door = L.createDoor(K, spot, { variant: 'six_panel', name: 'Door' });
    door.userData.nx.anchors = { ...door.userData.nx.anchors, handle: [{ ...door.userData.nx.anchors.handle[0], origin: [0, 0, 0.4] }] };
    ok(V.auditAnchorContract(root).violations.some((v) => v.subcode === 'GRIP_OFF_SURFACE'), 'a handle in mid-air is caught');
  }
}

export async function runDoorWindowTests() {
  passed = 0;
  testRows();
  testBuilds();
  testAnchors();
  testForces();
  testDynamics();
  testOperation();
  testClearance();
  testFitting();
  testSweeps();
  testControls();
  console.log(`Doors, windows, wall controls and leaf dynamics passed (${passed} checks, 3-condition sweep).`);
  return passed;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await runDoorWindowTests();
