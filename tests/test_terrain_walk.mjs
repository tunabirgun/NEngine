#!/usr/bin/env node
/**
 * NEngine Terrain Walk Suite: stairs, slopes and uneven ground
 *
 *   1. Risers and footholds read from a height function: every tread once (twice with both feet)
 *   2. Sweep: three stairs, three slopes, up and down, three statures and a child, in three headings
 *   3. Irregular stones, a hanging bag, hand on the thigh, a rail, pauses, both feet on each tread
 *   4. Placed footholds: turning on the spot, sidesteps, shuffles; standing on slope and steps
 *   5. Knee and trunk ranges against published stair gait; set time and step count; seek parity
 *   6. A failing control for every gate
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { THREE, createAtelier } from '../src/core/index.js';
import * as C from '../src/characters/index.js';
import * as K from '../src/kinematics/index.js';
import * as V from '../src/validation/index.js';

const STAIRS = { shallow: { rise: 0.1, run: 0.4, steps: 5 }, usual: { rise: 0.17, run: 0.29, steps: 5 }, steep: { rise: 0.19, run: 0.25, steps: 4 } };
const SLOPES = { gentle: 0.1, street: 0.17, steep: 0.25 };
const HEADINGS = [{ theme: 'night_study', yaw: 0 }, { theme: 'archival_paper', yaw: Math.PI / 2 }, { theme: 'night_study', yaw: -0.57 }];
const FPS = 60;
let passed = 0;
const ok = (value, message) => { assert.ok(value, message); passed++; };
const codes = (r) => [...new Set(r.violations.map((v) => `${v.code}@${(v.t ?? v.frame / FPS).toFixed(2)}:${v.measured?.toFixed(3)}`))].slice(0, 6).join(' ');
// Terrain kinematics sweeps do not inspect cloth; default to simple panels for speed (overridable via extra).
const actor = (theme, height, extra = {}) => C.createFigure(createAtelier(theme), new THREE.Group(), { name: 'Walker', height, coat: 'shirt', garments: 'panels', ...extra });

/** Ground and waypoints of one case, turned by `yaw`; `s` runs along the climb. */
function course({ stairs = null, slope = 0, yaw = 0, down = false }) {
  const sn = Math.sin(yaw), cs = Math.cos(yaw), at = (s) => [s * sn, s * cs];
  const ground = stairs ? C.flightGround({ ...stairs, yaw }) : (x, z) => slope * Math.max(0, Math.min(3, x * sn + z * cs));
  const ends = stairs ? [-1.2, stairs.run * (stairs.steps - 1) + 1.4] : [-0.9, 3.9];
  return { ground, waypoints: (down ? ends.reverse() : ends).map(at) };
}
function clean(figure, plan, label, tier = 'calm') {
  const walk = C.auditTerrainWalk(figure, plan);
  ok(walk.ok, `${label}: feet, weight and pelvis (${codes(walk)})`);
  const env = V.auditMotionEnvelope(figure, (f) => plan.pose(f), 0, plan.endFrame, { fps: FPS, tier });
  ok(env.ok, `${label}: ${tier} limits (${codes(env)})`);
}

function testReading() {
  const { rise, run, steps } = STAIRS.usual, flight = C.flightGround(STAIRS.usual), found = K.findRisers((s) => flight(0, s), 3);
  ok(found.length === steps && found.every((r, k) => Math.abs(r.s - k * run) < 1e-3 && Math.abs(r.dy - rise) < 1e-6), 'risers are found where the ground jumps');
  ok(K.findRisers((s) => 0.25 * s, 3).length === 0, 'a slope has no risers');
  ok(K.findRisers((s) => 0.012 * Math.sin(9 * s), 3).length === 0, 'uneven setts are no risers');
  const f = actor('night_study', 1.72), one = C.planTerrainWalk(f, { ground: flight, waypoints: [[0, -1.2], [0, 2.6]] }), both = C.planTerrainWalk(f, { ground: flight, waypoints: [[0, -1.2], [0, 2.6]], together: true, pace: 0.75 });
  ok(one.footholds.filter((h) => h.kind === 'up').length === steps, 'one foothold on each tread');
  const twice = both.gait.steps.filter((s) => s.tread);
  ok(twice.length === 2 * steps && twice.every((s, k) => s.foot === twice[k % 2].foot), 'both feet on each tread, the same one leading');
  ok(both.gait.duration > 1.5 * one.gait.duration, 'step by step takes its time');
  assert.throws(() => C.groundOf({}), /heightAt/); passed++;
}

function testSweep() {
  for (const [k, height] of [1.24, 1.55, 1.72, 1.89].entries()) {
    const { theme, yaw } = HEADINGS[k % 3], figure = actor(theme, height);
    for (const down of [false, true]) {
      for (const [name, stairs] of Object.entries(STAIRS)) {
        const plan = C.planTerrainWalk(figure, course({ stairs, yaw, down }));
        clean(figure, plan, `${name} stairs ${down ? 'down' : 'up'}, ${height} m`);
      }
      for (const [name, slope] of Object.entries(SLOPES)) clean(figure, C.planTerrainWalk(figure, course({ slope, yaw, down })), `${name} slope ${down ? 'down' : 'up'}, ${height} m`);
    }
  }
}

const STONES = (() => { let y = 0, z = 0; return [[0.12, 0.37], [0.14, 0.34], [0.115, 0.4], [0.15, 0.33], [0.125, 0.38], [0.13, 9]].map(([rise, run]) => { y += rise; const from = z; z += run; return { y, from, to: run > 1 ? Infinity : z }; }); })();
const STONE_WALK = [[0, -1.1], [0, 2.8]];

function testStyles() {
  const f = actor('night_study', 1.64, { coat: 'overcoat', garments: 'continuous', armPosture: 'relaxed', hands: 'articulated' }), ground = C.flightGround({ treads: STONES }), bag = { carry: 0.46, height: 0.24, width: 0.28, depth: 0.12, kg: 4 };
  for (const down of [false, true]) {
    const plan = C.planTerrainWalk(f, { ground, waypoints: down ? STONE_WALK.slice().reverse() : STONE_WALK, pace: 0.92, hands: ['thigh', bag] });
    clean(f, plan, `irregular stones ${down ? 'down' : 'up'} with a bag`, 'everyday');
    let onThigh = 0;
    for (let k = 0; k <= plan.endFrame; k += 2) {
      const pose = plan.pose(k);
      if (pose.hands[0].hold > 0.99) { f.applyPose(pose); onThigh++; ok(f.state.hands[0].residual < 0.004, 'the hand reaches the thigh'); }
    }
    ok(down ? onThigh === 0 : onThigh > 10, 'the hand pushes on the thigh going up only');
  }
  // Heavier loads lean the trunk further away and swing less.
  const midRoll = (kg, hand) => { const hands = [null, null]; hands[hand] = { ...bag, kg }; const p = C.planTerrainWalk(f, { ground, waypoints: STONE_WALK, hands }); let roll = 0, swing = [Infinity, -Infinity]; for (let k = 60; k < p.endFrame - 60; k++) { const q = p.pose(k); roll += q.spine.roll / (p.endFrame - 120); const z = q.hands[hand].pos[2] - q.root.z; swing = [Math.min(swing[0], z), Math.max(swing[1], z)]; } return { roll, swing: swing[1] - swing[0] }; };
  const light = midRoll(2, 1), heavy = midRoll(8, 1), right = midRoll(8, 0);
  ok(heavy.roll > light.roll + 0.03 && right.roll < -0.03, `the trunk leans away from the load (${light.roll.toFixed(3)}, ${heavy.roll.toFixed(3)}, ${right.roll.toFixed(3)})`);
  ok(heavy.swing < light.swing, 'a heavy load swings less');
  const plan = C.planTerrainWalk(f, { ground, waypoints: STONE_WALK, hands: [null, bag] });
  const moved = (dx, dy) => C.auditTerrainWalk(f, plan, { observe: (k) => { const q = C.clonePose(plan.pose(k)); q.hands[1].pos[0] += dx; q.hands[1].pos[1] += dy; f.applyPose(q); } });
  ok(moved(0, -0.04).violations.some((v) => v.code === 'LOAD_NEAR_TREAD'), 'control: a bag 40 mm lower is caught');
  const opened = C.auditTerrainWalk(f, plan, { observe: (k) => { const q = C.clonePose(plan.pose(k)); q.hands[1].shape = C.resolveHandShape('palm_open'); f.applyPose(q); } });
  ok(opened.violations.some((v) => v.code === 'HAND_NOT_CLOSED'), `control: an open hand on the handles is caught (${codes(opened)})`);
  const bent = C.auditTerrainWalk(f, plan, { observe: (k) => { const q = C.clonePose(plan.pose(k)); q.hands[1].quat = [0, 0, 0, 1]; q.hands[1].hold = 1; f.applyPose(q); } });
  ok(bent.violations.some((v) => v.code === 'WRIST_BENT_UNDER_LOAD'), `control: a wrist bent back under the load is caught (${codes(bent)})`);
  ok(moved(-0.09, 0).violations.some((v) => v.code === 'LOAD_IN_LEG'), 'control: a bag against the leg is caught');
  const flight = STAIRS.usual, rail = [[-0.42, 0.9, 0], [-0.42, 0.9 + 4 * 0.17, 4 * 0.29]], up = course({ stairs: flight });
  const railed = C.planTerrainWalk(f, { ...up, pace: 0.8, stoop: 0.08, hands: [C.railHand({ line: rail }), null] });
  clean(f, railed, 'old and careful with a rail', 'everyday');
  let held = 0;
  for (let k = 0; k <= railed.endFrame; k += 3) {
    const h = railed.pose(k).hands[0];
    if (h.hold < 0.99) continue;
    held++;
    const s = (h.pos[2] - rail[0][2]) / (rail[1][2] - rail[0][2]), y = rail[0][1] + s * (rail[1][1] - rail[0][1]);
    ok(Math.abs(h.pos[0] + 0.42) < 0.03 && h.pos[1] - y > 0.01 && h.pos[1] - y < 0.09, 'the hand stays on the rail');
  }
  ok(held > 20, 'the rail is used');
  const elder = C.planTerrainWalk(f, { ...up, pace: 0.72, together: true, stoop: 0.09, hands: [C.railHand({ line: rail }), null] });
  clean(f, elder, 'step by step on a rail', 'everyday');
  clean(f, C.planTerrainWalk(f, { ...up, pace: 0.75, together: true }), 'both feet on each tread');
  const rested = C.planTerrainWalk(f, { ...up, pauses: [{ after: 4, seconds: 2 }] }), straight = C.planTerrainWalk(f, up);
  ok(Math.abs(rested.gait.duration - straight.gait.duration - 2) < 1e-6, 'a pause adds its own time');
  clean(f, rested, 'a pause for breath');
}

const kneesOf = (figure) => { figure.root.updateWorldMatrix(true, true); return figure.legs.map((leg) => { const [a, b, c] = [leg.start, leg.joint, leg.end].map((n) => n.getWorldPosition(new THREE.Vector3())); return (b.clone().sub(a).angleTo(c.sub(b)) * 180) / Math.PI; }); };

/** Given footholds: turning on the spot, sidesteps and shuffles on 25% setts; standing on slope and steps. */
/** The simple stair climb at every body height: no foot comes off its place while the body rises to stand. */
function testClimbHeights() {
  let frames = 0;
  let worst = 0;
  let control = 0;
  for (const [rise, run] of [[0.17, 0.29], [0.19, 0.26]]) for (let height = 1.5; height < 1.97; height += 0.02) {
    const figure = actor('night_study', height);
    const climb = C.planStairClimb(figure, { base: [0, 0, 0], yaw: 0, rise, run, steps: 5, startFrame: 0, endFrame: 360 });
    const off = (pose) => { figure.applyPose(pose); return Math.max(...figure.state.feet.map((f) => f.residual)); };
    for (let f = 0; f <= 360; f += 1) {
      worst = Math.max(worst, off(climb.pose(f)));
      frames++;
      if (f < 290 || f > 330 || f % 4) continue;
      const tall = C.clonePose(climb.pose(f));
      tall.hips.dy += 0.0203 * figure.scale;
      control = Math.max(control, off(tall));
    }
  }
  ok(worst < 0.001, `feet stay on their places at 24 heights on a usual and a steep stair (${(1000 * worst).toFixed(2)} mm, ${frames} frames)`);
  ok(control > 0.004, `control: standing height before the second foot is down pulls a foot off (${(1000 * control).toFixed(1)} mm)`);
}

function testPlaces() {
  const setts = (x, z) => -0.25 * z + 0.006 * Math.sin(31 * x) * Math.sin(27 * z);
  for (const [k, height] of [1.22, 1.64, 1.89].entries()) {
    const figure = actor(HEADINGS[k].theme, height), s = figure.dims.scale, w = figure.dims.stance;
    const foot = (i, x, z, yaw) => ({ foot: i, x: x + (i ? w : -w) * Math.cos(yaw), z: z - (i ? w : -w) * Math.sin(yaw), yaw: yaw + (i ? 0.08 : -0.08) });
    const routes = {
      'turn on the spot': [[1, 0, 0, 0.55], [0, 0, 0, 0.55], [1, 0, 0, 1.1], [0, 0, 0, 1.1], [1, 0, 0, 1.57], [0, 0, 0, 1.57]],
      sidesteps: [[1, 0.22 * s, 0, 0], [0, 0.2 * s, 0, 0], [1, 0.42 * s, 0, 0], [0, 0.4 * s, 0, 0]],
      shuffle: [[1, 0.02, 0.12 * s, 0.1], [0, 0.03, 0.14 * s, 0.1], [1, 0.03, 0.16 * s, 0.1]],
    };
    for (const [name, list] of Object.entries(routes)) {
      const plan = C.planTerrainWalk(figure, { ground: setts, feet: [foot(0, 0, 0, 0), foot(1, 0, 0, 0)], places: list.map((q) => foot(...q)) });
      ok(plan.footholds.length === list.length && plan.footholds.every((h, j) => Math.abs(h.pos[0] - foot(...list[j]).x) < 1e-9), `${name}: feet land where they were placed`);
      clean(figure, plan, `${name} on setts, ${height} m`);
      ok(Math.abs(plan.endPose().root.yaw - list[list.length - 1][3]) < 0.02, `${name}: the body ends facing with the feet`);
    }
    figure.applyPose(figure.restPose({ x: 0, z: 0 }));
    ok(kneesOf(figure).every((q) => q > 3 && q < 14), `a relaxed knee is nearly straight, ${height} m (${kneesOf(figure).map((q) => q.toFixed(0)).join(' ')})`);
    const crouched = figure.restPose({ x: 0, z: 0 });
    crouched.hips.dy -= 0.0203 * s;
    figure.applyPose(crouched);
    ok(kneesOf(figure).every((q) => q > 20), 'control: the former rest height bends the knees past 20 deg');
    // The higher foot's knee bent on uneven ground, with the trunk upright.
    for (const [name, spec] of Object.entries({ uphill: { ground: setts, yaw: Math.PI }, across: { ground: setts, yaw: Math.PI / 2 }, 'one foot a step up': { ground: C.flightGround(STAIRS.usual), z: 0.02, stagger: 0.33 * s } })) {
      const pose = C.groundStandPose(figure, spec);
      figure.applyPose(pose);
      const knees = kneesOf(figure), high = pose.feet[0].pos[1] > pose.feet[1].pos[1] ? 0 : 1, gap = Math.abs(pose.feet[0].pos[1] - pose.feet[1].pos[1]);
      ok(figure.state.feet.every((q) => q.residual < 2e-3), `standing ${name}: both feet reach the ground`);
      ok(Math.min(...knees) < 16 && (gap < 0.03 || knees[high] > knees[1 - high] + 8), `standing ${name}: the higher knee bends (${knees.map((q) => q.toFixed(0)).join(' ')})`);
      const a = figure.hips.getWorldPosition(new THREE.Vector3()), b = figure.cervical.getWorldPosition(new THREE.Vector3());
      ok(Math.hypot(a.x - b.x, a.z - b.z) < 0.09 * (b.y - a.y), `standing ${name}: the trunk is upright`);
    }
  }
}

function testRanges() {
  const figure = actor('night_study', 1.72), knees = {}, leans = {};
  for (const down of [false, true]) {
    const plan = C.planTerrainWalk(figure, course({ stairs: { rise: 0.18, run: 0.285, steps: 5 }, down })), key = down ? 'down' : 'up', a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    knees[key] = 0; leans[key] = [];
    const flight = plan.gait.steps.filter((s) => s.tread);
    for (let t = flight[0].strike; t < flight[flight.length - 1].strike; t += 1 / 30) {
      figure.applyPose(plan.pose(t * FPS));
      figure.root.updateWorldMatrix(true, true);
      for (const leg of figure.legs) { leg.start.getWorldPosition(a); leg.joint.getWorldPosition(b); leg.end.getWorldPosition(c); knees[key] = Math.max(knees[key], (b.clone().sub(a).angleTo(c.sub(b)) * 180) / Math.PI); }
      figure.hips.getWorldPosition(a); figure.cervical.getWorldPosition(b);
      leans[key].push((Math.atan2(b.z - a.z, b.y - a.y) * 180 * (down ? -1 : 1)) / Math.PI);
    }
  }
  // Peak knee flexion 83 to 102 deg up and 83 to 105 down over seven studies (references in terrain_gait.js).
  ok(knees.up > 80 && knees.up < 112 && knees.down > 72 && knees.down < 108, `knee ranges as measured (${knees.up.toFixed(0)} up, ${knees.down.toFixed(0)} down)`);
  // Livingston et al.: trunk flexed throughout ascent, 4 to 18 deg.
  const mean = (l) => l.reduce((p, q) => p + q, 0) / l.length;
  ok(Math.min(...leans.up) > 2 && Math.max(...leans.up) < 24, `forward all the way up (${Math.min(...leans.up).toFixed(0)} to ${Math.max(...leans.up).toFixed(0)} deg)`);
  ok(mean(leans.down) < 0.6 * mean(leans.up), `closer to upright going down (${mean(leans.down).toFixed(1)} against ${mean(leans.up).toFixed(1)} deg)`);
  const leanOn = (slope) => { const p = C.planTerrainWalk(figure, course({ slope })); return p.pose(Math.round(0.55 * p.endFrame)).spine.pitch; };
  ok(leanOn(0.25) > leanOn(0.1) + 0.03 && leanOn(0.1) > leanOn(0), 'the steeper the slope, the deeper the lean');
  const timed = C.planTerrainWalk(figure, { ...course({ slope: 0.17 }), startFrame: 30, endFrame: 630, steps: 11 });
  ok(timed.endFrame === 630 && timed.gait.steps.length === 11, 'time and step count are kept when set');
}

function testSeek() {
  // Keep one-piece cloth in movement seek parity so dynamic cloth vertices are hashed across seek orders.
  const figure = actor('night_study', 1.72, { garments: 'continuous' }), plan = C.planTerrainWalk(figure, course({ stairs: STAIRS.usual })), frames = Array.from({ length: 13 }, (_, k) => (k * plan.endFrame) / 12);
  const run = (order) => { const out = []; for (const k of order) { figure.applyPose(plan.pose(frames[k])); out[k] = V.computeSceneSignature(figure.root); } return out; };
  const list = frames.map((_, k) => k), forward = run(list);
  assert.deepEqual(run(list.slice().reverse()), forward); passed++;
  assert.deepEqual(run(V.shuffled(list, 1729)), forward); passed++;
}

function testControls() {
  const figure = actor('night_study', 1.72), up = C.planTerrainWalk(figure, course({ stairs: STAIRS.usual })), flight = up.gait.steps.filter((s) => s.kind === 'up');
  const caught = (code, label, change, plan = up) => {
    const r = C.auditTerrainWalk(figure, plan, change ? { observe: (f) => figure.applyPose(change(C.clonePose(plan.pose(f)), f / FPS)) } : {});
    ok(r.violations.some((v) => v.code === code), `control: ${label} raises ${code} (${codes(r)})`);
  };
  const shiftFeet = (pose, test, dx, dy, dz) => { for (const f of pose.feet) if (test(f)) { f.anklePos = [f.anklePos[0] + dx, f.anklePos[1] + dy, f.anklePos[2] + dz]; } return pose; };
  caught('PLANTED_FOOT_DRIFT', 'feet that creep forward', (p, t) => shiftFeet(p, (f) => f.planted, 0, 0, 0.02 * Math.sin(6 * t)));
  caught('FOOT_THROUGH_GROUND', 'a shoe 15 mm in the tread', (p) => shiftFeet(p, (f) => f.planted, 0, -0.015, 0));
  caught('NOSING_CLEARANCE', 'a swing 25 mm lower', (p) => shiftFeet(p, (f) => !f.planted, 0, -0.025, 0));
  caught('FOOT_OUT_OF_REACH', 'a pelvis 120 mm too high', (p) => { p.hips.dy += 0.12; return p; });
  // The old way of gliding: the pelvis rises evenly along the flight.
  const rampOf = (p, t) => { const a = flight[0], b = flight[flight.length - 1], u = Math.max(0, Math.min(1, (t - a.strike) / (b.strike + b.T - a.strike))); p.root.y = up.pose(a.strike * FPS).root.y + u * STAIRS.usual.rise * STAIRS.usual.steps; return p; };
  caught('PELVIS_RAMP', 'a pelvis drawn up a ramp', rampOf);
  caught('PELVIS_NEVER_RESTS', 'a pelvis drawn up a ramp', rampOf);
  caught('LIFT_BEFORE_WEIGHT', 'a body that rises behind the leading foot', (p) => { p.root.z -= 0.26; return p; });
  const onEdge = { ...up, gait: { ...up.gait, steps: up.gait.steps.map((s) => (s.kind === 'up' ? { ...s, place: { ...s.place, z: s.place.z - 0.13 } } : s)) } };
  caught('TREAD_SUPPORT', 'half the shoe over the edge', null, onEdge);
}

export async function runTerrainWalkTests({ part = null } = {}) {
  passed = 0;
  const parts = { reading: testReading, sweep: testSweep, styles: testStyles, places: testPlaces, climb: testClimbHeights, ranges: testRanges, seek: testSeek, controls: testControls };
  for (const [name, run] of Object.entries(parts)) if (!part || part === name) run();
  console.log(`Terrain walk passed (${passed} checks${part ? `, ${part} only` : ', 3 stairs, 3 slopes, 4 statures, 3 headings'}).`);
  return passed;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await runTerrainWalkTests({ part: process.argv[2] ?? null });
