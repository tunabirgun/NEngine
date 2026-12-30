#!/usr/bin/env node
/**
 * NEngine Door, Window, Curtain & Wall-Control Choreography Verification Suite
 *
 *   1. Exports and timing registrations
 *   2. Every controller on real doors, windows and controls: three heights, both handings, pull and
 *      push, three and more leaf masses, both kinds of hands. Each plan passes `auditInteraction`
 *      and the everyday motion envelope, takes its registered time and leaves the object as found
 *   3. Refusals: what has no room or is out of reach throws instead of clipping
 *   4. Body mechanics: the step back of a pull, the lean of a push, the head before the hand
 *   5. Fingers in range, gait of the approach
 *   6. Forward, reverse and shuffled seeks agree on figure and object, bit for bit
 *   7. Chaining with other motions
 *   8. Negative controls: a sound plan, spoilt in one way at a time, fails with the matching code
 *
 * Cases are spread over worker threads; each builds its own scene, so the order cannot matter.
 */

import assert from 'node:assert/strict';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import * as NEngine from '../src/index.js';
import { THREE, createAtelier } from '../src/core/index.js';
import * as C from '../src/characters/index.js';
import * as L from '../src/library/index.js';
import * as V from '../src/validation/index.js';

const DEG = Math.PI / 180;
const HEIGHTS = [1.55, 1.72, 1.89];
const FPS = 60;

let passed = 0;
const ok = (value, message) => { assert.ok(value, message); passed++; };
const equal = (a, b, message) => { assert.deepEqual(a, b, message); passed++; };
const issues = (list) => list.slice(0, 4).map((v) => `${v.code}@${v.frame} ${v.message || v.channel} (${typeof v.measured === 'number' ? v.measured.toFixed(3) : v.measured})`).join('; ');

// ── Cases ────────────────────────────────────────────────────────────────────

const MAKE = { door: 'createDoor', window: 'createWindow', control: 'createWallControl', cabinet: 'createCabinetUnit', drawer: 'createDrawerUnit' };
const CASES = [];
const add = (plan, kind, built, options = {}, { h = 1.72, hands = 'articulated', timing = options } = {}) => CASES.push({ plan, kind, built, options, h, hands, timing });

for (const h of HEIGHTS) {
  for (const side of ['pull', 'push']) {
    for (const hinge of ['left', 'right']) add('planDoorPassage', 'door', { variant: 'flush_lever', hinge }, { side, after: 'leave' }, { h });
    add('planDoorPassage', 'door', { variant: 'flush_lever', hinge: h === 1.72 ? 'right' : 'left' }, { side, after: 'close' }, { h });
    add('planDoorHold', 'door', { variant: 'flush_lever' }, { side }, { h });
  }
  add('planDoubleDoors', 'door', { variant: 'bronze_pair' }, { side: 'push' }, { h });
  add('planSlidingPassage', 'door', { variant: 'shoji_pair' }, {}, { h });
  add('planRevolvingPassage', 'door', { variant: 'revolving' }, {}, { h });
  add('planCupboardFetch', 'cabinet', {}, { part: 0 }, { h });
  add('planCupboardFetch', 'drawer', {}, { part: 0 }, { h, timing: { drawer: true } });
  for (const action of ['open', 'close']) {
    add('planCasementWindow', 'window', { variant: 'mullioned_casement', y: 0.9 }, { action }, { h });
    add('planShutters', 'window', { variant: 'shutters', y: 0.9 }, { action }, { h });
    add('planCurtainDraw', 'window', { variant: 'curtain' }, { action }, { h });
    add('planShojiWindow', 'window', { variant: 'shoji_screen', y: 0.45 }, { action }, { h });
  }
  add('planSashWindow', 'window', { variant: 'georgian_sash', y: 0.85 }, { action: 'open' }, { h });
  add('planHatchVent', 'window', { variant: 'clerestory', y: 1 }, {}, { h, timing: null });
  add('planSwitchFlick', 'control', { variant: 'toggle_switch', y: 1.15 }, { direction: h === 1.72 ? -1 : 1 }, { h });
  add('planButtonPress', 'control', { variant: 'lift_call', y: 1.05 }, { part: h > 1.8 ? 1 : 0 }, { h, timing: { lift: true } });
  add('planDoorbell', 'control', { variant: 'doorbell', y: 1.2 }, {}, { h });
  add('planThermostatDial', 'control', { variant: 'thermostat', y: 1.35 }, { temperature: h > 1.8 ? 18 : 22 }, { h });
}
// Leaf masses, handles and hands: 28 kg to 82 kg; knob, ring, bar and lever.
for (const [variant, side, hands] of [
  ['glass_leaf', 'pull'], ['glass_leaf', 'push'], ['six_panel', 'pull'], ['six_panel', 'push'], ['six_panel', 'pull', 'mitt'], ['carved_leaf', 'pull'],
  ['oak_panelled', 'pull'], ['deco_metal', 'pull'], ['plank_great', 'pull'], ['plank_great', 'push'], ['flush_lever', 'push', 'mitt'],
]) add('planDoorPassage', 'door', { variant, hinge: 'left' }, { side, after: 'leave' }, { hands });
for (const side of ['pull', 'push']) {
  add('planDoorPassage', 'door', { variant: 'flush_lever' }, { side, after: 'closer' });
  add('planDoorPassage', 'door', { variant: 'flush_lever', x: 1.4, z: -2.2, yaw: 2.3 }, { side, after: 'leave', approach: 0, depart: 0 }, { timing: null });
  add('planDoorPassage', 'door', { variant: 'flush_lever' }, { side, after: 'leave', pace: 1.2 });
  add('planDoorClose', 'door', { variant: 'flush_lever' }, { side });
  add('planDoorPeek', 'door', { variant: 'flush_lever' }, { side });
  add('planDoorKnock', 'door', { variant: 'flush_lever' }, { side });
  add('planDoorHold', 'door', { variant: 'flush_lever' }, { side, after: 'closer' }, { timing: null });
  add('planDoubleDoors', 'door', { variant: 'salon_pair' }, { side });
}
add('planDoorPassage', 'door', { variant: 'six_panel' }, { side: 'push', after: 'close' });
add('planDoorPassage', 'door', { variant: 'glass_leaf' }, { side: 'pull', after: 'close' });
add('planDoubleDoors', 'door', { variant: 'bronze_pair' }, { side: 'pull' });
add('planSlidingPassage', 'door', { variant: 'shoji_pair' }, { after: 'close' });
add('planSlidingPassage', 'door', { variant: 'barn_slider' });
add('planSlidingPassage', 'door', { variant: 'barn_slider' }, { side: 'back' });
add('planSlidingPassage', 'door', { variant: 'barn_slider', hinge: 'right' }, { side: 'back', after: 'close' }, { h: 1.89 });
add('planSlidingPassage', 'door', { variant: 'barn_slider' }, { after: 'close' }, { h: 1.55 });
add('planCupboardFetch', 'cabinet', {}, { part: 1 });
add('planCupboardFetch', 'cabinet', {}, { part: 0 }, { hands: 'mitt' });
for (const part of [1, 2, 3]) add('planCupboardFetch', 'drawer', {}, { part }, { timing: { drawer: true } });
add('planSashWindow', 'window', { variant: 'georgian_sash', y: 0.85 }, { action: 'close' });
add('planSashWindow', 'window', { variant: 'victorian_sash', y: 0.85 }, { action: 'open' }, { hands: 'mitt' });
add('planCasementWindow', 'window', { variant: 'mullioned_casement', y: 0.9 }, { part: 1 });
add('planHatchVent', 'window', { variant: 'mashrabiya', y: 0.9 });
add('planSwitchFlick', 'control', { variant: 'toggle_switch', y: 1.15 }, { inPassing: false });
add('planSwitchFlick', 'control', { variant: 'rocker_switch', y: 1.15 }, { action: 'on' });
add('planSwitchFlick', 'control', { variant: 'rocker_switch', y: 1.15 }, { action: 'off' });
add('planSwitchFlick', 'control', { variant: 'toggle_switch', y: 1.15 }, {}, { hands: 'mitt' });
add('planButtonPress', 'control', { variant: 'push_button', y: 1.05 });
add('planDoorbell', 'control', { variant: 'bell_pull', y: 1.2 });

const CONTROLLERS = [...new Set(CASES.map((c) => c.plan))];
const nameOf = (c) => `${c.plan} ${c.built.variant || c.kind} ${JSON.stringify({ ...c.built, ...c.options, variant: undefined })} h=${c.h} ${c.hands}`;

const newAtelier = () => createAtelier({ theme: 'night_study' });
function setUp(K, { plan, kind, built, options = {}, h = 1.72, hands = 'articulated', garments = 'panels' }) {
  const g = new THREE.Group();
  const fig = C.createFigure(K, g, { height: h, hands, garments });
  const obj = L[MAKE[kind]](K, g, built);
  return { g, fig, obj, plan: C[plan](fig, obj, options) };
}

// The far side of a door a figure starts from, as the audit wants it.
function beyondOf(fig, obj, { plan, options }) {
  if (plan === 'planSlidingPassage' || plan === 'planRevolvingPassage') return { point: [0, 0, 0], direction: [0, 0, options.side === 'back' ? 1 : -1] };
  if (plan !== 'planDoorPassage' && plan !== 'planDoubleDoors') return null;
  if (options.depart === 0) return null;
  const d = C.hingedPart(fig, obj, 0);
  return { point: d.at(0.5 * d.w, 0).toArray(), direction: d.direction(0, options.side === 'pull' ? -1 : 1) };
}

const audit = (s, plan = s.plan, extra = {}) => V.auditInteraction(s.fig, s.obj, plan, { apply: (f) => C.applyInteraction(s.fig, s.plan, f, FPS), contactPoint: C.contactPoint, fps: FPS, ...extra });

function placesOf(obj) {
  const list = [];
  obj.updateMatrixWorld(true);
  obj.traverse((o) => { if (o.userData.nxDynamic) list.push(...o.matrixWorld.elements); });
  return list;
}

function checkCase(K, c) {
  const label = nameOf(c);
  const g = new THREE.Group();
  // Capsule/envelope sweep over 131 plans reads no cloth; testChaining() still uses the default.
  const fig = C.createFigure(K, g, { height: c.h, hands: c.hands, garments: 'panels' });
  const obj = L[MAKE[c.kind]](K, g, c.built);
  const found = placesOf(obj);
  const s = { g, fig, obj, plan: C[c.plan](fig, obj, c.options) };
  equal(placesOf(obj), found, `${label}: planning leaves the object as it was`);
  const { events } = s.plan;

  const res = audit(s, s.plan, { beyond: beyondOf(fig, obj, c) });
  ok(res.ok, `${label}: ${issues(res.violations)}`);
  const env = V.auditMotionEnvelope(fig, (f) => C.applyInteraction(fig, s.plan, f, FPS), 0, s.plan.frames(FPS), { fps: FPS, tier: 'everyday' });
  ok(env.ok, `${label} everyday envelope: ${issues(env.violations)}`);
  if (c.timing) {
    const { seconds, min } = C.motionDuration(c.plan, c.timing);
    ok(Math.abs(s.plan.seconds / seconds - 1) < 0.18, `${label} takes ${s.plan.seconds.toFixed(1)} s, registered ${seconds.toFixed(1)} s`);
    ok(s.plan.seconds > min * (c.options.pace ? 1 / c.options.pace : 1) * 0.99, `${label} is not faster than its registered least time`);
  }
  if (c.kind === 'control') {
    const part = L.operationOf(obj).parts[c.options.part ?? 0];
    C.applyInteraction(fig, s.plan, 0, FPS);
    const start = s.plan.state.values.map((v) => v.value);
    if (events.inPassing) {
      const speed = (t) => { const a = { ...s.plan.sample(t - 0.05, s.plan.state).pose.root }; const b = s.plan.sample(t + 0.05, s.plan.state).pose.root; return Math.hypot(b.x - a.x, b.z - a.z) / 0.1; };
      ok(events.reachStart < events.lastStepStart && events.touch > events.lastStepStart && events.touch < events.lastStepEnd, `${label}: the hand is on its way before the last step and arrives within it`);
      ok(Math.min(...[-0.6, -0.3, 0, 0.3].map((dt) => speed(events.touch + dt))) > 0.6, `${label}: and the walk does not stop for it`);
    }
    if (c.plan === 'planButtonPress' && c.built.variant === 'lift_call') {
      const lit = s.plan.channels.findIndex((ch) => ch.part.endsWith('.lit'));
      const at = (t) => { C.applyInteraction(fig, s.plan, t * FPS, FPS); return s.plan.state.values[lit].value; };
      equal([start[lit], at(events.actuated - 1e-3), at(events.actuated + 0.12), at(0)], [0, 0, 1, 0], `${label}: the halo follows the depth of the button and nothing else`);
    }
    if (c.plan === 'planThermostatDial') {
      C.applyInteraction(fig, s.plan, s.plan.frames(FPS), FPS);
      ok(Math.abs(s.plan.state.values[0].value - events.to) < 1e-6 && part, `${label}: the dial stops at the temperature asked for`);
    }
  }
}

// ── 1. Surface ───────────────────────────────────────────────────────────────

function testSurface() {
  equal(CONTROLLERS.length, 19, 'every controller has a case');
  for (const name of CONTROLLERS) {
    ok(typeof C[name] === 'function' && NEngine[name] === C[name], `${name} is exported from the engine and from characters`);
    const d = C.motionDuration(C[name]);
    ok(d.phase === 'frame' && d.min > 0 && d.seconds >= d.min, `${name} has a registered time`);
  }
  for (const code of ['BODY_IN_SWEEP', 'BODY_IN_FRAME', 'WRIST_BENT', 'PRESS_TIMING', 'REVOLVING_WING', 'GRIP_SNAP']) ok(V.INTERACTION_CODES.includes(code), `${code} is listed`);
  const K = newAtelier();
  const s = setUp(K, { plan: 'planButtonPress', kind: 'control', built: { variant: 'push_button', y: 1.05 } });
  const out = C.interactionState(s.plan);
  const parts = [out.pose, out.pose.hands[0].pos, out.pose.hands[0].shape, out.pose.feet[1].pos, out.values];
  s.plan.sample(1.2, out);
  const after = [out.pose, out.pose.hands[0].pos, out.pose.hands[0].shape, out.pose.feet[1].pos, out.values];
  ok(parts.every((p, i) => p === after[i]), 'sampling writes into the buffers it was given');
}

// ── 3. Refusals ──────────────────────────────────────────────────────────────

function testRefusals() {
  const K = newAtelier();
  for (const [why, spec, message] of [
    ['a ring 36 mm from its jamb leaves no room for the forearm', { plan: 'planDoorPassage', kind: 'door', built: { variant: 'oak_panelled' }, options: { side: 'push' } }, /no room/],
    ['a great door is too wide to be drawn shut in passing', { plan: 'planDoorPassage', kind: 'door', built: { variant: 'plank_great' }, options: { side: 'pull', after: 'close' } }, /too wide/],
    ['a barn slider opened a hand width lets nobody through', { plan: 'planSlidingPassage', kind: 'door', built: { variant: 'barn_slider' }, options: { side: 'back', open: 0.3 } }, /no room/],
    ['a high clerestory is out of reach', { plan: 'planHatchVent', kind: 'window', built: { variant: 'clerestory', y: 2.2 } }, /reach/],
    ['a knob door has no closer', { plan: 'planDoorPassage', kind: 'door', built: { variant: 'six_panel' }, options: { after: 'closer' } }, /no closer/],
  ]) { assert.throws(() => setUp(K, spec), (e) => e instanceof RangeError && message.test(e.message), why); passed++; }
}

// ── 4. Body mechanics ────────────────────────────────────────────────────────

function testMechanics() {
  const K = newAtelier();
  const head = new THREE.Vector3();
  const face = new THREE.Vector3();
  const aim = new THREE.Vector3();
  for (const h of HEIGHTS) {
    for (const side of ['pull', 'push']) {
      const s = setUp(K, { plan: 'planDoorPassage', kind: 'door', built: { variant: 'flush_lever' }, options: { side }, h });
      const { fig, plan, g, obj } = s;
      const e = plan.events;
      const d = C.hingedPart(fig, obj, 0);
      const at = (t) => { C.applyInteraction(fig, plan, t * FPS, FPS); g.updateMatrixWorld(true); return fig.pose; };
      const place = (t) => { const p = at(t); return d.local(p.root); };
      const label = `${side} h=${h}`;
      if (side === 'pull') {
        const back = place(e.go)[1] - place(e.turn)[1];
        ok(back > 0.25 * fig.scale && back < 0.65 * fig.scale, `${label}: one step back while pulling (${back.toFixed(2)} m)`);
        // The body gives way before the leaf has come half way.
        const swing = plan.channels[0].list[0];
        let half = e.start;
        while (swing.op.eval === undefined && (C.applyInteraction(fig, plan, half * FPS, FPS), plan.state.values[0].value) < 30 * DEG) half += 1 / 60;
        ok(place(half)[1] - place(e.turn)[1] > 0.5 * back, `${label}: the body moves with the leaf, not after it`);
        const trunk = (t) => { const p = at(t); return p.spine.pitch + p.hips.pitch; };
        ok(trunk((e.start + e.release) / 2) < 10 * DEG, `${label}: pulls with the body behind it, not bent over the handle`);
      } else {
        const p = at(e.start + 0.35);
        ok(p.spine.pitch + p.hips.pitch > 1.5 * DEG, `${label}: leans into the leaf as it starts`);
        // The body never gets past the palm that holds the leaf.
        let level = true;
        for (let t = e.start; t < e.hold; t += 0.05) { const [, n] = place(t); if (n > d.w * Math.sin(plan.state.values[0].value) + 0.05) level = false; }
        ok(level, `${label}: follows the leaf, never overtakes it`);
      }
      // Head before hand.
      const lead = d[side].lead;
      const grip = plan.contacts.find((q) => q.side === lead);
      const off = (t) => {
        at(t);
        fig.head.getWorldPosition(head);
        fig.head.getWorldDirection(face);
        C.contactPoint(plan, plan.contacts.indexOf(grip), t, aim).sub(head);
        return face.angleTo(aim) / DEG;
      };
      ok(off(e.touch - 0.8 * grip.reach) < 24, `${label}: the head faces the handle before the hand sets out for it`);
      ok(off(e.release) > off(e.touch) + 8, `${label}: and has left it for the way through before the hand lets go`);
    }
  }
}

// ── 5. Fingers and gait ──────────────────────────────────────────────────────

function testHandsAndGait() {
  const K = newAtelier();
  for (const spec of [
    { plan: 'planDoorPassage', kind: 'door', built: { variant: 'flush_lever' }, options: { side: 'pull', after: 'leave' } },
    { plan: 'planDoorPassage', kind: 'door', built: { variant: 'six_panel' }, options: { side: 'push' } },
    { plan: 'planCupboardFetch', kind: 'cabinet', built: {}, options: { part: 0 } },
    { plan: 'planSashWindow', kind: 'window', built: { variant: 'georgian_sash', y: 0.85 } },
    { plan: 'planCurtainDraw', kind: 'window', built: { variant: 'curtain' } },
    { plan: 'planSwitchFlick', kind: 'control', built: { variant: 'toggle_switch', y: 1.15 } },
  ]) {
    const { plan } = setUp(K, spec);
    const label = `${spec.plan} ${spec.built.variant || spec.kind}`;
    for (const side of [0, 1]) {
      const rate = V.auditHandRates((t) => plan.sample(t, plan.state).pose.hands[side].shape, { duration: plan.seconds, fps: FPS, tier: 'everyday' });
      ok(rate.ok, `${label} fingers of side ${side}: ${issues(rate.violations)}`);
    }
    for (const c of plan.contacts) {
      const { shape } = plan.sample((c.from + c.to) / 2, plan.state).pose.hands[c.side];
      ok(V.auditHandRange(shape).ok && V.auditHandSelfOverlap(shape).ok, `${label} holds with a hand that exists`);
    }
  }
  const s = setUp(K, { plan: 'planDoorPassage', kind: 'door', built: { variant: 'flush_lever' }, options: { side: 'pull', approach: 6.5 } });
  const gait = V.auditGaitPosture(s.fig, (f) => C.applyInteraction(s.fig, s.plan, f, FPS), 0, Math.floor((s.plan.events.touch - 0.8) * FPS), { fps: FPS });
  ok(gait.ok && gait.strides.length >= 2, `the approach is an ordinary walk (${gait.strides.length} strides): ${issues(gait.violations)}`);
}

// ── 6. Seeking ───────────────────────────────────────────────────────────────

function testSeek() {
  const K = newAtelier();
  // Keep default one-piece cloth in seek parity so dynamic garment vertices match across forward/reverse/shuffled seeks.
  for (const spec of [
    { plan: 'planDoorPassage', kind: 'door', built: { variant: 'flush_lever' }, options: { side: 'pull' }, garments: 'continuous' },
    { plan: 'planDoorPassage', kind: 'door', built: { variant: 'six_panel' }, options: { side: 'push', after: 'close' }, garments: 'continuous' },
    { plan: 'planSlidingPassage', kind: 'door', built: { variant: 'shoji_pair' }, garments: 'continuous' },
    { plan: 'planSashWindow', kind: 'window', built: { variant: 'georgian_sash', y: 0.85 }, garments: 'continuous' },
    { plan: 'planCurtainDraw', kind: 'window', built: { variant: 'curtain' }, garments: 'continuous' },
    { plan: 'planButtonPress', kind: 'control', built: { variant: 'lift_call', y: 1.05 }, garments: 'continuous' },
    { plan: 'planThermostatDial', kind: 'control', built: { variant: 'thermostat', y: 1.35 }, options: { temperature: 21 }, garments: 'continuous' },
  ]) {
    const { fig, plan, g } = setUp(K, spec);
    const frames = Array.from({ length: 24 }, (_, i) => Math.round((plan.frames(FPS) * i) / 23));
    const digest = (f) => { C.applyInteraction(fig, plan, f, FPS); g.updateMatrixWorld(true); return V.computeSceneSignature(g); };
    const forward = frames.map(digest);
    const reverse = frames.slice().reverse().map(digest).reverse();
    const shuffled = [];
    for (const i of V.shuffled(frames.map((_, k) => k), 1729)) shuffled[i] = digest(frames[i]);
    equal(reverse, forward, `${spec.plan} reads the same backwards`);
    equal(shuffled, forward, `${spec.plan} reads the same in any order`);
    ok(new Set(forward).size > 12, `${spec.plan} moves`);
  }
  // Two plans from the same scene are the same plan.
  const spec = { plan: 'planDoorPassage', kind: 'door', built: { variant: 'carved_leaf' }, options: { side: 'pull' } };
  const [a, b] = [setUp(K, spec).plan, setUp(K, spec).plan];
  equal(a.seconds, b.seconds, 'planning twice gives the same length');
  const hands = (plan, t) => plan.sample(t).pose.hands.map((h) => [h.pos, h.quat, h.hold, h.shape]);
  for (const t of [0.7, 2.6, 3.4, 5.1]) equal(hands(a, t), hands(b, t), `and the same hands at ${t} s`);
}

// ── 7. Chaining ──────────────────────────────────────────────────────────────

function testChaining() {
  const K = newAtelier();
  const g = new THREE.Group();
  const fig = C.createFigure(K, g, { hands: 'articulated' });
  const door = L.createDoor(K, g, { variant: 'flush_lever' });
  const pass = C.planDoorPassage(fig, door, { side: 'pull', approach: 1, depart: 1 });
  const length = pass.frames(FPS);
  const start = fig.restPose({ x: pass.pose(0).root.x, z: pass.pose(0).root.z, yaw: pass.pose(0).root.yaw });
  const { end } = pass;
  const away = C.planWalk(fig, { waypoints: [[end.x, end.z], [end.x + 1.6 * Math.sin(end.yaw), end.z + 1.6 * Math.cos(end.yaw)]], startYaw: end.yaw, endYaw: end.yaw, startFrame: 0 });
  const chain = C.chainMotionPhases([
    { start: 0, end: 30, pose: () => start },
    { start: 30, end: 30 + length, pose: (f) => pass.pose(f - 30, FPS) },
    { start: 30 + length, end: 30 + length + away.endFrame, pose: (f) => away.pose(f - 30 - length) },
  ], { blend: 20, mode: 'inertialize' });
  const res = V.auditMotionEnvelope(fig, (f) => fig.applyPose(chain(f)), 0, 30 + length + away.endFrame, { fps: FPS, tier: 'everyday' });
  ok(res.ok, `standing, passing a door and walking on is one movement: ${issues(res.violations)}`);
}

// ── 8. Negative controls ─────────────────────────────────────────────────────

function testNegativeControls() {
  const K = newAtelier();
  const s = setUp(K, { plan: 'planDoorPassage', kind: 'door', built: { variant: 'flush_lever', hinge: 'left' }, options: { side: 'pull', after: 'leave' } });
  const e = s.plan.events;
  const good = audit(s, s.plan, { beyond: beyondOf(s.fig, s.obj, { plan: 'planDoorPassage', options: { side: 'pull' } }) });
  ok(good.ok, 'the plan to be spoilt is sound');
  const d = C.hingedPart(s.fig, s.obj, 0);

  // `spoil(pose, t)` changes one thing about each frame of the sound plan.
  const spoilt = (what, code, spoil, extra = {}) => {
    const res = audit(s, s.plan, {
      apply: (f) => {
        const { plan, fig } = s;
        plan.drive(f / FPS);
        const out = plan.sample(f / FPS, plan.state);
        spoil(out.pose, f / FPS, out);
        fig.applyPose(out.pose);
      },
      ...extra,
    });
    ok(res.violations.some((v) => v.code === code), `negative control, ${what}: expected ${code}, got ${[...new Set(res.violations.map((v) => v.code))].join(', ') || 'nothing'}`);
  };
  const shift = (pose, x, z) => {
    pose.root.x += x; pose.root.z += z;
    for (const f of pose.feet) { f.pos[0] += x; f.pos[2] += z; }
  };
  const before = s.plan.sample(e.turn).pose.root;
  const stood = { x: before.x, z: before.z };
  spoilt('no step back on a pull', 'BODY_IN_SWEEP', (pose, t) => { if (t > e.turn && t < e.opened) shift(pose, stood.x - pose.root.x, stood.z - pose.root.z); });
  spoilt('a line through the jamb', 'BODY_IN_FRAME', (pose, t) => { if (t > e.opened) { const [x, , z] = d.direction(1, 0); shift(pose, 0.3 * x, 0.3 * z); } });
  spoilt('a hand 1 cm off the handle', 'CONTACT_LOST', (pose, t) => { if (t > e.touch && t < e.release) pose.hands[d.pull.lead].pos[1] += 0.01; });
  spoilt('a hand bent back on its forearm', 'WRIST_BENT', (pose, t) => {
    if (t < e.touch || t > e.release) return;
    const h = pose.hands[d.pull.lead];
    new THREE.Quaternion(...h.quat).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 1.6)).toArray(h.quat);
  });
  spoilt('sliding shoes', 'FOOT_SLIP', (pose, t) => { for (const f of pose.feet) if (f.planted) f.pos[0] += 0.004 * Math.sin(40 * t); });
  spoilt('a leaf that opens by itself', 'LEAF_UNATTENDED', (pose, t, out) => { out.touch[0] = -1; out.touch[1] = -1; });
  spoilt('a leaf that moves on its latch', 'LEAF_BEFORE_LATCH', (pose, t, out) => { out.handle *= 0.4; });
  spoilt('a passage that turns back', 'WRONG_SIDE', (pose, t) => { if (t > e.opened + 1) { const [x, , z] = d.direction(0, 1); shift(pose, 3 * x, 3 * z); } }, { beyond: beyondOf(s.fig, s.obj, { plan: 'planDoorPassage', options: { side: 'pull' } }) });

  // The door action this replaces never moves the body and drags the arm across the leaf.
  const base = s.fig.restPose({ x: 0.25, z: 0.42, yaw: Math.PI });
  const still = { seconds: 3.6, contacts: [], state: { touch: [-1, -1], values: [], handle: 0 }, channels: [] };
  const legacy = V.auditInteraction(s.fig, s.obj, still, { apply: (f) => s.fig.applyPose(C.poseDoorAction(s.fig, base, { hand: 0, door: s.obj, handle: 'handleFront', u: f / 216, open: 0.72, mode: 'open', duration: 1.6 })) });
  const codes = new Set(legacy.violations.map((v) => v.code));
  ok(codes.has('ARM_THROUGH_LEAF') && codes.has('BODY_IN_SWEEP'), `negative control, the older door action: ${[...codes].join(', ')}`);

  // Drawers and wings.
  const low = setUp(K, { plan: 'planCupboardFetch', kind: 'drawer', built: {}, options: { part: 0 } });
  const near = audit(low, low.plan, { apply: (f) => { low.plan.drive(f / FPS); const { pose } = low.plan.sample(f / FPS, low.plan.state); shift(pose, 0, -0.25); low.fig.applyPose(pose); } });
  ok(near.violations.some((v) => v.code === 'BODY_IN_FRAME'), 'negative control, knees in the drawer');
  const turn = setUp(K, { plan: 'planRevolvingPassage', kind: 'door', built: { variant: 'revolving' } });
  const late = audit(turn, turn.plan, { apply: (f) => { turn.plan.drive(Math.max(0, f / FPS - 1.2)); const out = turn.plan.sample(f / FPS, turn.plan.state); out.values[0].value = turn.plan.sample(Math.max(0, f / FPS - 1.2)).values[0].value; turn.fig.applyPose(out.pose); } });
  ok(late.violations.some((v) => v.code === 'REVOLVING_WING'), 'negative control, out of step with the wing');

  // Presses.
  const flick = setUp(K, { plan: 'planSwitchFlick', kind: 'control', built: { variant: 'toggle_switch', y: 1.15 } });
  const tardy = audit(flick, { ...flick.plan, events: { ...flick.plan.events, reachStart: flick.plan.events.lastStepEnd + 0.15 } }, { checkPressTiming: true });
  ok(tardy.violations.some((v) => v.code === 'PRESS_TIMING'), 'negative control, a reach that waits for the last step to end');
  const press = setUp(K, { plan: 'planButtonPress', kind: 'control', built: { variant: 'push_button', y: 1.05 } });
  const pressed = (share) => audit(press, press.plan, { apply: (f) => { const out = press.plan.sample(f / FPS, press.plan.state); press.plan.drive(f / FPS); out.values[0].value = press.plan.sample(f / FPS).values[0].value * share; press.fig.applyPose(out.pose); } }).violations.map((v) => v.code);
  ok(!pressed(1).length, 'the press to be spoilt is sound');
  ok(pressed(1.6).includes('PRESS_OVERTRAVEL'), 'negative control, a button driven past its stop');
  ok(pressed(0.3).includes('PRESS_SHORT'), 'negative control, a button that never switches');
}

// ── 9. Close grip changes and GRIP_SNAP audit proof ──────────────────────────

function testGripChanges() {
  const K = newAtelier();
  const buildTwoGrips = (h, side, secondLen = 0.7) => {
    const s = h / 1.768;
    const g = new THREE.Group();
    const fig = C.createFigure(K, g, { name: `Grip_${h}_${side}`, height: h, hands: 'articulated', coat: 'shirt', garments: 'panels' });
    const sx = side ? 1 : -1;
    const spotA = C.fixedFrame([sx * 0.22 * s, 1.05 * s, 0.35 * s], [0, 1, 0], [1, 0, 0]);
    const spotB = C.fixedFrame([sx * 0.18 * s, 1.05 * s, 0.35 * s], [0, 1, 0], [1, 0, 0]);
    const hands = [[], []];
    hands[side] = [
      { frame: spotA, shape: C.HAND_POSES.power_10, grip: { kind: 'palm' }, from: 0.8, to: 1.3, reach: 0.6, retreat: 0.5 },
      { frame: spotB, shape: C.HAND_POSES.pinch, grip: { kind: 'palm' }, from: 1.5, to: 1.5 + secondLen, reach: 0.6, retreat: 0.5 },
    ];
    const plan = C.planInteraction(fig, null, {
      name: 'two_grips',
      body: [{ stand: C.stance(0, 0, 0), seconds: 3.0 }],
      hands,
    });
    return { g, fig, plan };
  };

  for (const h of HEIGHTS) {
    for (const side of [0, 1]) {
      const label = `close grips h=${h} side=${side}`;
      const { fig, plan } = buildTwoGrips(h, side, 0.7);
      ok(Array.isArray(plan.warnings) && Object.isFrozen(plan.warnings), `${label}: plan.warnings is a frozen list`);
      equal(plan.warnings.length, 1, `${label}: exactly one GRIP_LATE warning`);
      const w = plan.warnings[0];
      ok(Object.isFrozen(w), `${label}: warning entry is frozen`);
      equal(w.code, 'GRIP_LATE', `${label}: warning code`);
      equal(w.side, side, `${label}: warning side`);
      ok(Math.abs(w.at - 1.5) < 1e-6 && Math.abs(w.has - 0.2) < 1e-6 && w.needs > 0.6, `${label}: warning times`);
      ok(w.message.includes((w.needs - w.has).toFixed(2)), `${label}: warning message names delay`);

      const end = plan.frames(FPS);
      const flips = V.auditHandFlips(fig, (f) => { C.applyInteraction(fig, plan, f, FPS); }, 0, end, { fps: FPS });
      ok(flips.ok && !flips.violations.some((v) => v.code === 'GRIP_FLIP'), `${label}: no GRIP_FLIP (${issues(flips.violations)})`);
      const rates = V.auditHandRates((t) => plan.sample(t, plan.state).pose.hands[side].shape, { duration: plan.seconds, fps: FPS, tier: 'everyday' });
      ok(rates.ok, `${label}: auditHandRates passes (${JSON.stringify(rates.violations.slice(0, 2))})`);
      const inter = V.auditInteraction(fig, null, plan, {
        apply: (f) => C.applyInteraction(fig, plan, f, FPS),
        contactPoint: C.contactPoint,
        fps: FPS,
      });
      ok(inter.ok, `${label}: auditInteraction passes (${issues(inter.violations)})`);
      ok(inter.stats.contact <= V.INTERACTION_LIMITS.contact, `${label}: contact within limit (${(inter.stats.contact * 1000).toFixed(2)} mm)`);
      equal(inter.checked, { frames: end + 1, hands: 2, fingerHands: 2 }, `${label}: checked counts`);
    }
  }

  // Same-shape close contacts need no transition time: no RangeError and no GRIP_LATE.
  for (const secondLen of [0.02, 0.5]) {
    const g = new THREE.Group();
    const fig = C.createFigure(K, g, { name: `SameShape_${secondLen}`, height: 1.72, hands: 'articulated', coat: 'shirt', garments: 'panels' });
    const spotA = C.fixedFrame([-0.22, 1.05, 0.35], [0, 1, 0], [1, 0, 0]);
    const spotB = C.fixedFrame([-0.20, 1.05, 0.35], [0, 1, 0], [1, 0, 0]);
    const plan = C.planInteraction(fig, null, {
      name: 'same_shape',
      body: [{ stand: C.stance(0, 0, 0), seconds: 2.5 }],
      hands: [[
        { frame: spotA, shape: C.HAND_POSES.power_10, grip: { kind: 'palm' }, from: 0.8, to: 1.3, reach: 0.6, retreat: 0.5 },
        { frame: spotB, shape: C.HAND_POSES.power_10, grip: { kind: 'palm' }, from: 1.31, to: 1.31 + secondLen, reach: 0.6, retreat: 0.5 },
      ], []],
    });
    equal(plan.warnings.length, 0, `same-shape close contacts (${secondLen} s) emit no GRIP_LATE`);
    const inter = V.auditInteraction(fig, null, plan, {
      apply: (f) => C.applyInteraction(fig, plan, f, FPS),
      contactPoint: C.contactPoint,
      fps: FPS,
    });
    ok(inter.ok, `same-shape close contacts (${secondLen} s) pass auditInteraction (${issues(inter.violations)})`);
  }

  // Inverted and overlapping contacts on one hand are refused, naming both times.
  {
    const g = new THREE.Group();
    const fig = C.createFigure(K, g, { name: 'BadTimes', height: 1.72, hands: 'articulated', coat: 'shirt', garments: 'panels' });
    const spot = C.fixedFrame([-0.20, 1.05, 0.35], [0, 1, 0], [1, 0, 0]);
    assert.throws(() => C.planInteraction(fig, null, {
      name: 'inverted',
      body: [{ stand: C.stance(0, 0, 0), seconds: 3.0 }],
      hands: [[{ frame: spot, shape: C.HAND_POSES.power_10, grip: { kind: 'palm' }, from: 2.5, to: 2.2, reach: 0.5, retreat: 0.5 }], []],
    }), (e) => e instanceof RangeError && /right/.test(e.message) && /2\.50/.test(e.message) && /2\.20/.test(e.message), 'inverted contact throws RangeError naming both times');
    passed++;
    assert.throws(() => C.planInteraction(fig, null, {
      name: 'overlap',
      body: [{ stand: C.stance(0, 0, 0), seconds: 3.0 }],
      hands: [[
        { frame: spot, shape: C.HAND_POSES.power_10, grip: { kind: 'palm' }, from: 0.8, to: 1.3, reach: 0.5, retreat: 0.5 },
        { frame: spot, shape: C.HAND_POSES.pinch, grip: { kind: 'palm' }, from: 1.1, to: 2.2, reach: 0.5, retreat: 0.5 },
      ], []],
    }), (e) => e instanceof RangeError && /right/.test(e.message) && /1\.30/.test(e.message) && /1\.10/.test(e.message), 'overlapping contacts throw RangeError naming both times');
    passed++;
  }

  // Stretched reach during a late grip change stays within INTERACTION_LIMITS.contact (solved from the shape of that moment).
  {
    const g = new THREE.Group();
    const fig = C.createFigure(K, g, { name: 'StretchLate', height: 1.72, hands: 'articulated', coat: 'shirt' });
    const spotA = C.fixedFrame([-0.20, 1.25, 0.72], [0, 1, 0], [1, 0, 0]);
    const spotB = C.fixedFrame([-0.18, 1.25, 1.22], [0, 1, 0], [1, 0, 0]);
    const plan = C.planInteraction(fig, null, {
      name: 'stretched_late',
      body: [{ stand: C.stance(0, 0, 0), seconds: 3.0 }],
      hands: [[
        { frame: spotA, shape: C.HAND_POSES.power_10, grip: { kind: 'palm' }, from: 0.8, to: 1.3, reach: 0.6, retreat: 0.5 },
        { frame: spotB, shape: C.HAND_POSES.pinch, grip: { kind: 'palm' }, from: 1.5, to: 2.2, reach: 0.6, retreat: 0.5 },
      ], []],
    });
    const inter = V.auditInteraction(fig, null, plan, {
      apply: (f) => C.applyInteraction(fig, plan, f, FPS),
      contactPoint: C.contactPoint,
      fps: FPS,
    });
    ok(inter.ok && inter.stats.contact <= V.INTERACTION_LIMITS.contact, `stretched late grip holds contact (${(inter.stats.contact * 1000).toFixed(2)} mm): ${issues(inter.violations)}`);
  }

  // First contact beginning too early (`from = 0` path) plays to completion with GRIP_LATE, and throws when even `to` is too short.
  {
    const g = new THREE.Group();
    const fig = C.createFigure(K, g, { name: 'EarlyFirst', height: 1.72, hands: 'articulated', coat: 'shirt', garments: 'panels' });
    const spot = C.fixedFrame([-0.20, 1.05, 0.35], [0, 1, 0], [1, 0, 0]);
    const early = C.planInteraction(fig, null, {
      name: 'early_first',
      body: [{ stand: C.stance(0, 0, 0), seconds: 2.0 }],
      hands: [[{ frame: spot, shape: C.HAND_POSES.power_10, grip: { kind: 'palm' }, from: 0.15, to: 1.2, reach: 0.5, retreat: 0.5 }], []],
    });
    equal(early.warnings.length, 1, 'early first contact emits one GRIP_LATE');
    equal(early.warnings[0].code, 'GRIP_LATE', 'early first contact code is GRIP_LATE');
    const flips = V.auditHandFlips(fig, (f) => { C.applyInteraction(fig, early, f, FPS); }, 0, early.frames(FPS), { fps: FPS });
    ok(flips.ok, `early first contact has no GRIP_FLIP (${issues(flips.violations)})`);
    assert.throws(() => C.planInteraction(fig, null, {
      name: 'too_short_first',
      body: [{ stand: C.stance(0, 0, 0), seconds: 2.0 }],
      hands: [[{ frame: spot, shape: C.HAND_POSES.power_10, grip: { kind: 'palm' }, from: 0.15, to: 0.35, reach: 0.5, retreat: 0.5 }], []],
    }), (e) => e instanceof RangeError && /right/.test(e.message) && /\d+\.\d{2}\s*s/.test(e.message), 'first contact shorter than grip transition throws RangeError');
    passed++;
  }

  // Second contact only 0.3 s long: transition would end after the contact is over -> RangeError naming side, both times and missing seconds.
  for (const side of [0, 1]) {
    const handWord = side ? /left/ : /right/;
    assert.throws(
      () => buildTwoGrips(1.72, side, 0.3),
      (e) => e instanceof RangeError && handWord.test(e.message) && /0\.1[78]\s*s/.test(e.message),
      `side ${side} second contact 0.3 s long throws RangeError naming missing time`,
    );
    passed++;
  }

  // proveAudit on auditInteraction: plant even/odd cuts and near-limit (1.65x) even/odd blips -> must report GRIP_SNAP.
  {
    const { fig, plan } = buildTwoGrips(1.72, 0, 0.7);
    const w = plan.warnings[0];
    const halfFrame = Math.round((1.3 + 0.5 * w.needs) * FPS) + 1;
    const cutEven = halfFrame % 2 === 0 ? halfFrame : halfFrame + 1;
    const cutOdd = halfFrame % 2 === 1 ? halfFrame : halfFrame + 1;
    const buf0 = plan.state.pose.hands[0].shape;
    const blipStep = (1.65 * C.HAND_RATE_LIMITS.everyday[0]) / FPS;
    let mode = null;
    const run = () => V.auditInteraction(fig, null, plan, {
      apply: (f) => {
        plan.state.pose.hands[0].shape = buf0;
        const out = plan.sample(f / FPS, plan.state);
        if (mode === 'cutEven' && f >= cutEven) out.pose.hands[0].shape = C.HAND_POSES.pinch;
        else if (mode === 'cutOdd' && f >= cutOdd) out.pose.hands[0].shape = C.HAND_POSES.pinch;
        else if (mode === 'blipEven' && f === 60) out.pose.hands[0].shape.joints[0] += blipStep;
        else if (mode === 'blipOdd' && f === 61) out.pose.hands[0].shape.joints[0] += blipStep;
        fig.applyPose(out.pose);
      },
      contactPoint: C.contactPoint,
      fps: FPS,
    });
    const plantMode = (m) => () => { mode = m; return () => { mode = null; plan.state.pose.hands[0].shape = buf0; }; };
    const proof = V.proveAudit(run, [
      { name: 'grip cut short on even frame', code: 'GRIP_SNAP', plant: plantMode('cutEven') },
      { name: 'grip cut short on odd frame', code: 'GRIP_SNAP', plant: plantMode('cutOdd') },
      { name: 'near-limit 1.65x blip on even frame', code: 'GRIP_SNAP', plant: plantMode('blipEven') },
      { name: 'near-limit 1.65x blip on odd frame', code: 'GRIP_SNAP', plant: plantMode('blipOdd') },
    ], { name: 'auditInteraction' });
    ok(proof.ok && proof.planted.every((p) => p.found), `proveAudit catches all 4 GRIP_SNAP faults (${issues(proof.violations)})`);
    ok(proof.checked.frames > 0 && proof.checked.hands === 2 && proof.checked.fingerHands === 2, 'proveAudit reports positive checked counts');

    // Articulated hands posed via HAND_PRESETS objects, preset strings, or blendHandShape must also be caught by GRIP_SNAP.
    ok(C.HAND_PRESETS.open_gesture && C.HAND_PRESETS.handle_grip, 'HAND_PRESETS.open_gesture and handle_grip exist');
    for (const [label, shapeA, shapeB] of [
      ['preset object', C.HAND_PRESETS.open_gesture, C.HAND_PRESETS.handle_grip],
      ['preset name', 'open_gesture', 'handle_grip'],
      ['blended presets', C.blendHandShape(C.HAND_PRESETS.open_gesture, C.HAND_PRESETS.handle_grip, 0.05), C.blendHandShape(C.HAND_PRESETS.open_gesture, C.HAND_PRESETS.handle_grip, 0.95)],
    ]) {
      const ag = new THREE.Group();
      const afig = C.createFigure(K, ag, { name: `ArtPreset_${label}`, height: 1.72, hands: 'articulated', coat: 'shirt', garments: 'panels' });
      const abase = afig.restPose({ x: 0, z: 0, yaw: 0 });
      const aplan = { seconds: 0.3, contacts: [], state: { touch: [-1, -1], values: [], handle: 0 }, channels: [] };
      const arep = V.auditInteraction(afig, null, aplan, {
        apply: (f) => {
          const p = C.clonePose(abase);
          p.hands[0].shape = f >= 9 ? shapeB : shapeA;
          afig.applyPose(p);
        },
        fps: FPS,
      });
      ok(!arep.ok && arep.violations.some((v) => v.code === 'GRIP_SNAP'), `articulated ${label} 1-frame snap caught by GRIP_SNAP (${issues(arep.violations)})`);
      equal(arep.checked.fingerHands, 2, `articulated ${label} reports fingerHands=2`);
    }

    // Zero-frame and 1-frame audits fail with NOTHING_CHECKED (no neighbouring finger step on 1 frame).
    const empty = V.auditInteraction(fig, null, plan, { apply: () => {}, fps: FPS, from: 10, to: 5 });
    ok(!empty.ok && empty.violations.some((v) => v.code === 'NOTHING_CHECKED'), 'zero-frame audit fails with NOTHING_CHECKED');
    const oneFrame = V.auditInteraction(fig, null, plan, { apply: (f) => C.applyInteraction(fig, plan, f, FPS), contactPoint: C.contactPoint, fps: FPS, from: 5, to: 5 });
    ok(!oneFrame.ok && oneFrame.violations.some((v) => v.code === 'NOTHING_CHECKED' && v.what === 'fingerHands'), '1-frame articulated audit fails with NOTHING_CHECKED on fingerHands');

    // Mitt hands: skipped cleanly by GRIP_SNAP when another active check runs, but fail NOTHING_CHECKED when GRIP_SNAP is requested or nothing touches.
    const mg = new THREE.Group();
    const mfig = C.createFigure(K, mg, { name: 'MittSkip', height: 1.72, hands: 'mitt', coat: 'shirt', garments: 'panels' });
    const mbase = mfig.restPose({ x: 0, z: 0, yaw: 0 });
    const mplanTouch = { seconds: 0.2, contacts: [], state: { touch: [0, -1], values: [], handle: 0 }, channels: [] };
    const mApply = (f) => {
      const p = C.clonePose(mbase);
      p.hands[0].shape = f > 5 ? C.HAND_PRESETS.handle_grip : C.HAND_PRESETS.open_gesture;
      mfig.applyPose(p);
    };
    const mrep = V.auditInteraction(mfig, null, mplanTouch, { apply: mApply, fps: FPS });
    ok(mrep.ok && mrep.checked.frames === 13 && mrep.checked.hands === 1 && mrep.stats.gripSnapHands === 0, `mitt hand with active touch passes and reports 0 fingerHands (${issues(mrep.violations)})`);
    const mrepGripOnly = V.auditInteraction(mfig, null, mplanTouch, { apply: mApply, fps: FPS, codes: ['GRIP_SNAP'] });
    ok(!mrepGripOnly.ok && mrepGripOnly.violations.some((v) => v.code === 'NOTHING_CHECKED' && v.what === 'fingerHands'), 'mitt hand asked for GRIP_SNAP fails with NOTHING_CHECKED');
    const mplanIdle = { seconds: 0.2, contacts: [], state: { touch: [-1, -1], values: [], handle: 0 }, channels: [] };
    const mrepIdle = V.auditInteraction(mfig, null, mplanIdle, { apply: mApply, fps: FPS });
    ok(!mrepIdle.ok && mrepIdle.violations.some((v) => v.code === 'NOTHING_CHECKED' && v.what === 'hands'), 'mitt hand with no contacts fails with NOTHING_CHECKED');

    // WRIST_BENT and REACH_SHORT are checked even when contactPoint is omitted (only CONTACT_LOST needs contactPoint).
    {
      const wg = new THREE.Group();
      const wfig = C.createFigure(K, wg, { name: 'NoContactPt', height: 1.72, hands: 'articulated', coat: 'shirt', garments: 'panels' });
      const spotA = C.fixedFrame([-0.22, 1.05, 0.35], [0, 0, -1], [0, 1, 0]);
      const wplan = C.planInteraction(wfig, null, {
        name: 'bent_wrist',
        body: [{ stand: C.stance(0, 0, 0), seconds: 2.0 }],
        hands: [[{ frame: spotA, shape: C.HAND_POSES.power_10, grip: { kind: 'palm' }, from: 0.8, to: 1.4, reach: 0.6, retreat: 0.5 }], []],
      });
      const wrep = V.auditInteraction(wfig, null, wplan, { apply: (f) => C.applyInteraction(wfig, wplan, f, FPS), fps: FPS });
      ok(!wrep.ok && wrep.violations.some((v) => v.code === 'WRIST_BENT'), `WRIST_BENT caught without contactPoint (${issues(wrep.violations)})`);

      const rbase = wfig.restPose({ x: 0, z: 0, yaw: 0 });
      const rplan = { seconds: 0.2, contacts: [], state: { touch: [0, -1], values: [], handle: 0 }, channels: [] };
      const rrep = V.auditInteraction(wfig, null, rplan, {
        apply: () => {
          const p = C.clonePose(rbase);
          p.hands[0].pos = [0, 1.4, 2.0];
          wfig.applyPose(p);
        },
        fps: FPS,
      });
      ok(!rrep.ok && rrep.violations.some((v) => v.code === 'REACH_SHORT'), `REACH_SHORT caught without contactPoint (${issues(rrep.violations)})`);
    }

    // Non-unit builds (0.75..1.3) must plan built-in interactions against their own hand form without crashing or snapping.
    {
      const buildCases = [
        [0.75, 1.55, 'planCupboardFetch', 'drawer', {}, { part: 0 }],
        [0.75, 1.72, 'planDoubleDoors', 'door', { variant: 'bronze_pair' }, { side: 'push' }],
        [0.85, 1.72, 'planDoorPassage', 'door', { variant: 'flush_lever' }, { side: 'pull', after: 'leave' }],
        [0.90, 1.89, 'planCupboardFetch', 'drawer', {}, { part: 0 }],
        [1.15, 1.55, 'planSashWindow', 'window', { variant: 'georgian_sash', y: 0.85 }, { action: 'open' }],
        [1.25, 1.72, 'planCupboardFetch', 'drawer', {}, { part: 0 }],
        [1.25, 1.72, 'planShutters', 'window', { variant: 'shutters', y: 0.9 }, { action: 'open' }],
        [1.30, 1.89, 'planSashWindow', 'window', { variant: 'georgian_sash', y: 0.85 }, { action: 'open' }],
      ];
      for (const [build, h, planFn, kind, built, options] of buildCases) {
        const bg = new THREE.Group();
        const bfig = C.createFigure(K, bg, { height: h, build, hands: 'articulated', garments: 'panels' });
        const bobj = L[MAKE[kind]](K, bg, built);
        const bplan = C[planFn](bfig, bobj, options);
        const brep = V.auditInteraction(bfig, bobj, bplan, {
          apply: (f) => { bplan.drive(f / FPS); C.applyInteraction(bfig, bplan, f, FPS); },
          contactPoint: C.contactPoint,
          fps: FPS,
          swept: false,
          codes: ['GRIP_SNAP'],
        });
        ok(brep.ok, `build ${build} h=${h} ${planFn} passes GRIP_SNAP (peak=${brep.stats.gripSnap.toFixed(3)}, ${issues(brep.violations)})`);
      }
      // Non-unit shutter and flush-lever builds must clear both leaf sweep and wrist limits in full audit.
      const fullBuildCases = [
        [1.20, 1.88, 'planDoorPassage', 'door', { variant: 'flush_lever', hinge: 'left' }, { side: 'pull', after: 'leave' }],
        [0.80, 1.72, 'planShutters', 'window', { variant: 'shutters', y: 0.9 }, { action: 'close' }],
        [0.90, 1.72, 'planShutters', 'window', { variant: 'shutters', y: 0.9 }, { action: 'close' }],
        [0.85, 1.55, 'planShutters', 'window', { variant: 'shutters', y: 0.9 }, { action: 'open' }],
        [0.95, 1.89, 'planDoorPassage', 'door', { variant: 'flush_lever', hinge: 'left' }, { side: 'pull', after: 'leave' }],
        [0.95, 1.89, 'planDoorPassage', 'door', { variant: 'flush_lever', hinge: 'right' }, { side: 'pull', after: 'leave' }],
      ];
      for (const [build, h, planFn, kind, built, options] of fullBuildCases) {
        const bg = new THREE.Group();
        const bfig = C.createFigure(K, bg, { height: h, build, hands: 'articulated', garments: 'panels' });
        const bobj = L[MAKE[kind]](K, bg, built);
        const bplan = C[planFn](bfig, bobj, options);
        const beyond = beyondOf(bfig, bobj, { plan: planFn, options });
        const brep = V.auditInteraction(bfig, bobj, bplan, {
          apply: (f) => { bplan.drive(f / FPS); C.applyInteraction(bfig, bplan, f, FPS); },
          contactPoint: C.contactPoint,
          beyond,
          fps: FPS,
        });
        ok(brep.ok, `build ${build} h=${h} ${planFn} passes full audit (${issues(brep.violations)})`);
      }
    }
  }
}

// ── Running ──────────────────────────────────────────────────────────────────

const GROUPS = [testSurface, testRefusals, testMechanics, testHandsAndGait, testSeek, testChaining, testNegativeControls, testGripChanges];
const JOBS = GROUPS.length + CASES.length;

function runJob(i, K) {
  passed = 0;
  if (i < GROUPS.length) GROUPS[i](); else checkCase(K, CASES[i - GROUPS.length]);
  return passed;
}

export async function runDoorActionTests(maxWorkers = 8) {
  assert.ok(Number.isSafeInteger(maxWorkers) && maxWorkers > 0);
  const count = Math.max(1, Math.min(maxWorkers, 8, availableParallelism() - 2, JOBS));
  let next = 0;
  let total = 0;
  const failures = [];
  await Promise.all(Array.from({ length: count }, () => new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { doorActions: true } });
    const hand = () => { if (next < JOBS) worker.postMessage(next++); else worker.terminate().then(resolve); };
    worker.on('message', (m) => {
      if (m.error) failures.push(m.error);
      total += m.passed || 0;
      hand();
    });
    worker.on('error', reject);
  })));
  assert.equal(failures.length, 0, `${failures.length} failed:\n${failures.join('\n')}`);
  console.log(`Door, window, curtain and wall-control choreography passed (${total} checks, ${CASES.length} plans).`);
  return total;
}

if (!isMainThread && workerData?.doorActions) {
  const K = newAtelier();
  parentPort.on('message', (i) => {
    try { parentPort.postMessage({ passed: runJob(i, K) }); } catch (err) { parentPort.postMessage({ error: err.message || String(err) }); }
  });
  parentPort.postMessage({ passed: 0 });
} else if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await runDoorActionTests();
