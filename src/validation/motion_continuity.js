/**
 * NEngine Motion Continuity Audits: Hand Flips and Layers That Are Cut Off
 *
 * Two faults that pass overlap, range, and speed checks and still catch the eye:
 *
 *   hand flip    a grip or the turn of a hand changes within one frame, or for one frame only
 *   layer cut    a movement laid over a pose is switched on or off before it has reached zero
 *
 * Limbs that dart out and back are found by `auditDarts`. The limits are working values, set on rendered films at 60 frames a second and about 150 pixels
 * per metre. They are not measurements of people. A figure is judged only while it is visible, so a
 * change behind a closed door is free. Every report states what it `checked`.
 */

import { THREE } from '../core/three.js';
import { restClothes } from '../characters/clothing.js';
import { readAuditInput } from './audit_input.js';
import {
  CLOTH_INTEGRITY_CODES,
  CLOTH_INTEGRITY_LIMITS,
  auditClothIntegrity,
  poseFigures,
} from './motion_envelope.js';
import { withChecked } from './proof.js';
import { auditObjectGrip } from './object_grips.js';

export { CLOTH_INTEGRITY_CODES, CLOTH_INTEGRITY_LIMITS, auditClothIntegrity };

export const CONTINUITY_VIOLATION_CODES = Object.freeze(['GRIP_FLIP', 'WRIST_FLIP', 'HAND_TURN_FLIP', 'LAYER_POPS_IN', 'LAYER_CUT_OFF', 'NON_FINITE_LAYER']);

const DEG = Math.PI / 180;
const round = (v, digits = 2) => Number(v.toFixed(digits));

// ── Shared sampling ──────────────────────────────────────────────────────────

function sampleFrames(fn, start, end, loop) {
  if (!Number.isFinite(start) || !(end > start)) throw new RangeError(`${fn}: expected end > start`);
  const count = Math.floor(end - start + 1e-9) + (loop ? 0 : 1);
  return Array.from({ length: count }, (_, i) => start + i);
}

const checkRate = (fn, fps) => { if (!(fps > 0)) throw new RangeError(`${fn}: expected a positive frame rate`); };
const inView = (figure) => { for (let o = figure.root; o; o = o.parent) if (!o.visible) return false; return true; };
const wasCut = (cuts, from, to) => cuts?.some((c) => c > from && c <= to) ?? false;

// ── Hand flips ───────────────────────────────────────────────────────────────

/**
 * Smallest step from one frame to the next that counts, at 60 frames a second; slower timelines
 * scale it up. `ratio` is how far it must stand out from the steps around it.
 *
 *   grip    mm, farthest travel of the skin within the hand
 *   wrist   deg, direction of the forearm as the hand sees it
 *   turn    deg, rotation of the hand in the frame of the body
 */
export const HAND_FLIP_LIMITS = Object.freeze({ grip: 6, wrist: 7, turn: 9, ratio: 2.5, blipReturn: 0.35 });

const FLIP_CODE = { grip: 'GRIP_FLIP', wrist: 'WRIST_FLIP', turn: 'HAND_TURN_FLIP' };
const FLIP_UNIT = { grip: 'mm', wrist: 'deg', turn: 'deg' };
const SKIN_SAMPLES = 240;

const _m = new THREE.Matrix4();
const _n = new THREE.Matrix4();
const _v = new THREE.Vector3();
const _w = new THREE.Vector3();

function handReader(figure, hand) {
  const arm = figure.arms[hand];
  const skins = [];
  arm.rig.root.traverse((o) => { if (o.isMesh) skins.push(o); });
  if (!skins.length) throw new RangeError(`auditHandFlips: ${figure.name || 'figure'} has no hand mesh on side ${hand}`);
  const total = skins.reduce((s, o) => s + o.geometry.attributes.position.count, 0);
  const every = Math.max(1, Math.floor(total / SKIN_SAMPLES));
  return () => {
    _m.copy(arm.end.matrixWorld).invert();
    const skin = [];
    for (const o of skins) {
      _n.multiplyMatrices(_m, o.matrixWorld);
      const p = o.geometry.attributes.position;
      for (let i = 0; i < p.count; i += every) {
        _v.fromBufferAttribute(p, i).applyMatrix4(_n);
        skin.push(_v.x, _v.y, _v.z);
      }
    }
    const st = figure.state.hands[hand];
    _v.subVectors(st.wrist, st.elbow).applyQuaternion(figure.root.quaternion.clone().invert()).normalize();
    const turn = arm.end.quaternion.clone();
    return { shown: inView(figure), grip: skin, wrist: _v.clone().applyQuaternion(turn.clone().invert()), turn };
  };
}

function skinTravel(a, b) {
  let most = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 3) most = Math.max(most, Math.hypot(a[i] - b[i], a[i + 1] - b[i + 1], a[i + 2] - b[i + 2]));
  return most * 1000;
}

const APART = {
  grip: skinTravel,
  wrist: (a, b) => a.angleTo(b) / DEG,
  turn: (a, b) => a.angleTo(b) / DEG,
};

/** Steps that stand alone: `at` is the index of the sample they lead to. */
function lonelySteps(step, back, limit, { ratio, blipReturn }, loop) {
  const n = step.length;
  const get = (i) => (loop ? step[(i + n) % n] : step[i] ?? NaN);
  const out = [];
  const stands = (s, around) => around.every((v) => !(s <= ratio * v));
  for (let i = 0; i < n; i++) {
    const s = step[i];
    if (!(s > limit)) continue;
    if (stands(s, [get(i - 1), get(i + 1)])) out.push({ at: i, size: s, blip: false });
    // In and out again within a frame: the next step undoes this one.
    else if (get(i + 1) > 0.5 * s && back[i] <= blipReturn * s && stands(s, [get(i - 1), get(i + 2)])) out.push({ at: i, size: s, blip: true });
  }
  return out;
}

/**
 * Finds hands whose grip or turn changes within one frame.
 *
 *   figures, evalFrame   as for `auditMotionEnvelope`
 *   start, end           frames of the timeline at its own rate; with `loop` the frame `end` is the
 *                        frame `start` again and the step across the join is checked too
 *   cuts                 first frame after each deliberate change of shot
 */
export function auditHandFlips(figures, evalFrame, start, end, { fps = 60, loop = false, cuts = null, limits = null } = {}) {
  const fn = 'auditHandFlips';
  checkRate(fn, fps);
  const list = Object.values(readAuditInput({ figures }, { name: fn }).figures);
  const table = { ...HAND_FLIP_LIMITS, ...limits };
  const violations = [];
  let loadedDigits = 0;
  const frames = sampleFrames(fn, start, end, loop);
  const hands = list.flatMap((figure) => [0, 1].map((hand) => ({ figure: figure.name || 'figure', side: hand ? 'left' : 'right', read: handReader(figure, hand), rows: [] })));
  restClothes(list, () => {
    for (const frame of frames) {
      poseFigures(list, evalFrame(frame));
      for (const figure of list) {
        figure.root.updateWorldMatrix(true, true);
        if (!inView(figure)) continue;
        for (let hand = 0; hand < 2; hand++) {
          const anchor = figure.state?.hands?.[hand]?.grip?.contactFrame;
          if (!anchor || !figure.arms[hand].rig.articulated) continue;
          const grip = auditObjectGrip({ figure, hand, anchor });
          loadedDigits += grip.checked.digits;
          for (const v of grip.violations) violations.push({ ...v, frame, hand, figure: figure.name });
        }
      }
      for (const h of hands) h.rows.push(h.read());
    }
  });
  const n = frames.length;
  const peaks = {};
  let steps = 0;
  for (const h of hands) {
    for (const channel of Object.keys(FLIP_CODE)) {
      const apart = APART[channel];
      const value = (i) => h.rows[(i + n) % n][channel];
      const step = [];
      const back = [];
      for (let i = 0; i < n; i++) {
        const joined = (i > 0 ? !wasCut(cuts, frames[i - 1], frames[i]) : loop) && h.rows[i].shown && h.rows[(i - 1 + n) % n].shown;
        step.push(joined && n > 1 ? apart(value(i - 1), value(i)) : NaN);
        back.push((i > 0 && i < n - 1) || loop ? apart(value(i - 1), value(i + 1)) : Infinity);
        if (channel === 'grip' && Number.isFinite(step[i])) steps++;
      }
      const limit = table[channel] * Math.max(1, 60 / fps);
      step.forEach((s, i) => { if (s > (peaks[channel]?.value ?? -1)) peaks[channel] = { value: s, frame: frames[i], figure: h.figure, side: h.side, unit: FLIP_UNIT[channel] }; });
      for (const { at, size, blip } of lonelySteps(step, back, limit, table, loop)) {
        violations.push({
          code: FLIP_CODE[channel], figure: h.figure, side: h.side, frame: frames[at], measured: round(size), limit: round(limit), unit: FLIP_UNIT[channel], blip,
          message: `${h.figure} ${h.side} hand: ${channel} ${blip ? 'changes for one frame' : 'jumps within one frame'} at frame ${frames[at]} by ${round(size, 1)} ${FLIP_UNIT[channel]}`,
          suggestedFix: { action: 'blendHand', frame: frames[at], channel },
        });
      }
    }
  }
  const checked = { hands: hands.length, steps };
  if (loadedDigits) checked.loadedDigits = loadedDigits;
  return withChecked({ ok: violations.length === 0, violations, peaks }, checked, { name: fn });
}

// ── Layers ───────────────────────────────────────────────────────────────────

/** Share of its own peak that a layer may still have at the ends of its window. */
export const LAYER_END_SHARE = 0.01;

const NOT_A_MOVEMENT = new Set(['grip', 'gripAnchor', 'gripTargets', 'contact', 'planted']);

function flatten(value, out, against) {
  if (typeof value === 'number') out.push(value - (typeof against === 'number' ? against : 0));
  else if (value && typeof value === 'object') {
    for (const key of Object.keys(value)) if (!NOT_A_MOVEMENT.has(key)) flatten(value[key], out, against?.[key]);
  }
  return out;
}

/** What a layer adds to a pose: every number of `pose` minus the same number of `base`. */
export const poseOffsets = (base, pose) => flatten(pose, [], base);

const magnitude = (value) => {
  let most = 0;
  for (const x of typeof value === 'number' ? [value] : value) {
    if (!Number.isFinite(x)) return NaN;
    most = Math.max(most, Math.abs(x));
  }
  return most;
};

/**
 * Checks that every layer is zero where its window opens and closes. A layer that is switched off
 * while it still holds a hundredth of its movement leaves a jump of a few pixels, seconds after the
 * action the eye was following.
 *
 *   layers   `{ name, start, end, value, visible }`: a window in seconds, `value(t)` as a number or
 *            a list of numbers (see `poseOffsets`), and optionally the smallest value that shows
 */
export function auditLayerEnds(layers, { fps = 60, share = LAYER_END_SHARE } = {}) {
  const fn = 'auditLayerEnds';
  checkRate(fn, fps);
  if (!Array.isArray(layers)) throw new TypeError(`${fn}: layers must be an array`);
  const violations = [];
  const peaks = {};
  let samples = 0;
  layers.forEach((layer, i) => {
    const id = layer.name ?? `layer.${i}`;
    if (!(layer.end > layer.start) || typeof layer.value !== 'function') throw new RangeError(`${fn}: "${id}" needs start < end and a value function`);
    const n = Math.max(2, Math.ceil((layer.end - layer.start) * fps));
    const size = Array.from({ length: n + 1 }, (_, k) => magnitude(layer.value(layer.start + ((layer.end - layer.start) * k) / n)));
    samples += size.length;
    const bad = size.findIndex((v) => Number.isNaN(v));
    if (bad >= 0) {
      const t = layer.start + ((layer.end - layer.start) * bad) / n;
      violations.push({ code: 'NON_FINITE_LAYER', id, time: round(t, 3), measured: NaN, limit: 0, message: `${id} is not a finite number at ${round(t)} s`, suggestedFix: { action: 'repairLayer', id } });
      return;
    }
    const peak = Math.max(...size);
    peaks[id] = peak;
    const limit = Math.max(layer.visible ?? 0, share * peak);
    for (const [code, k, says] of [['LAYER_POPS_IN', 0, 'starts at'], ['LAYER_CUT_OFF', n, 'is cut off at']]) {
      if (size[k] > limit) {
        violations.push({
          code, id, time: k ? layer.end : layer.start, measured: size[k], limit,
          message: `${id} ${says} ${round((100 * size[k]) / peak, 1)}% of its largest value`, suggestedFix: { action: k ? 'endAtZero' : 'startAtZero', id },
        });
      }
    }
  });
  return withChecked({ ok: violations.length === 0, violations, peaks }, { layers: layers.length, samples }, { name: fn });
}
