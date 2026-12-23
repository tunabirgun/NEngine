/**
 * NEngine Footfall Landings Reader
 *
 * Reads real foot contacts from the solved shoes (`figure.state.feet` and shoe ball) together with
 * `figure.pose.feet` across any frame-pure timeline (walks, stairs, work, turns on the spot).
 * A foot is grounded when `foot.planted || foot.rocker === 1 || foot.rocker === 4` and the solved
 * sole reaches within 3 cm of the commanded ground height. `way` is the horizontal path of the
 * shoe's ball; feet that never leave their support (lift under 1 mm) and weight shifts below
 * `least` (default 0.04 m) are ignored. Leaves the scene posed at the last evaluated frame.
 */

import { THREE } from '../core/three.js';
import { RIG } from '../characters/figures.js';
import { withChecked } from './proof.js';

// Max height of the solved sole above the commanded ground to count as touching (3 cm: adult
// bar-stool mount reaches 2.2 cm, whereas an unreached child floor hangs 18-21 cm in the air).
const AIR_GAP_MAX = 0.03;
// Min vertical clearance (1 mm) for a foot to have left its support (drops flat rung swivels).
const MIN_LIFT_CLEARANCE = 0.001;
// Lookback window (50 ms) for downward sole speed at contact, separating calm steps from stamps.
const SPEED_WINDOW_S = 0.05;

const _mStage = new THREE.Matrix4();
const _mEnd = new THREE.Matrix4();
const _ballPt = new THREE.Vector3();
const _shoeOut = { bx: 0, bz: 0, soleY: 0, cx: 0, cz: 0, airGap: 0 };

const isFigure = (obj) => Boolean(
  obj && typeof obj === 'object'
  && (typeof obj.applyPose === 'function' || Array.isArray(obj.pose?.feet) || Array.isArray(obj.legs)),
);

const isPose = (obj) => Boolean(obj && typeof obj === 'object' && obj.root && Array.isArray(obj.feet));

function normalizeFigures(figures) {
  if (figures == null || typeof figures !== 'object') {
    throw new TypeError('readLandings: expected a figure, an array of figures, or a { name: figure } map');
  }
  if (isFigure(figures)) {
    return [{ who: figures.name || 'figure', figure: figures }];
  }
  const seenFigures = new Set();
  const seenNames = new Map();
  const entries = [];
  if (Array.isArray(figures)) {
    for (let idx = 0; idx < figures.length; idx++) {
      const figure = figures[idx];
      if (!isFigure(figure)) throw new TypeError(`readLandings: invalid figure at index ${idx}`);
      if (seenFigures.has(figure)) continue;
      const who = figure.name || (figures.length === 1 ? 'figure' : `figure_${idx}`);
      if (seenNames.has(who)) {
        throw new RangeError(
          `readLandings: two different figures share the name "${who}"; give them distinct names or pass a { name: figure } map`,
        );
      }
      seenFigures.add(figure);
      seenNames.set(who, figure);
      entries.push({ who, figure });
    }
    return entries;
  }
  for (const [who, figure] of Object.entries(figures)) {
    if (!isFigure(figure)) throw new TypeError(`readLandings: invalid figure "${who}"`);
    if (seenFigures.has(figure)) continue;
    seenFigures.add(figure);
    entries.push({ who, figure });
  }
  return entries;
}

function applyPoseSafe(figure, pose) {
  if (typeof figure.applyPose !== 'function') return;
  if (!pose.hands && typeof figure.restPose === 'function') {
    figure.applyPose({ ...figure.restPose(pose.root), ...pose });
  } else {
    figure.applyPose(pose);
  }
}

function unwrapPose(val) {
  if (isPose(val)) return val;
  if (val && typeof val === 'object' && isPose(val.pose)) return val.pose;
  return null;
}

function applyEvalResult(entries, result, poseCalls) {
  if (!result || typeof result !== 'object') return;
  if (Array.isArray(result)) {
    for (let k = 0; k < entries.length; k++) {
      if (poseCalls[k] > 0) continue;
      const pose = unwrapPose(result[k]);
      if (pose) applyPoseSafe(entries[k].figure, pose);
    }
    return;
  }
  if (entries.length === 1) {
    if (poseCalls[0] > 0) return;
    const byKey = Object.hasOwn(result, entries[0].who) ? unwrapPose(result[entries[0].who]) : null;
    const pose = byKey ?? unwrapPose(result);
    if (pose) applyPoseSafe(entries[0].figure, pose);
    return;
  }
  for (let k = 0; k < entries.length; k++) {
    if (poseCalls[k] > 0 || !Object.hasOwn(result, entries[k].who)) continue;
    const pose = unwrapPose(result[entries[k].who]);
    if (pose) applyPoseSafe(entries[k].figure, pose);
  }
}

/** Rests continuous cloth on all given figures during bulk posing and drapes once at the end. */
function restFigures(entries, work) {
  let run = work;
  for (let i = entries.length - 1; i >= 0; i--) {
    const rest = entries[i].figure.garments?.rest;
    if (typeof rest === 'function') {
      const next = run;
      run = () => rest(next);
    }
  }
  return run();
}

/** Reads stage-space shoe ball, sole height, landing contact, and IK air gap for one foot. */
function readShoe(figure, i, foot, out) {
  const leg = figure.legs?.[i];
  const st = figure.state?.feet?.[i];
  if (leg?.end && st && figure.root && figure.body) {
    _mStage.multiplyMatrices(figure.root.matrix, figure.body.matrix);
    _mEnd.multiplyMatrices(_mStage, leg.end.matrix);
    _ballPt.set(0, -RIG.ankleY, RIG.ball).applyMatrix4(_mEnd);
    out.bx = _ballPt.x;
    out.bz = _ballPt.z;
    out.soleY = st.soleY;
    out.cx = st.contact.x;
    out.cz = st.contact.z;
    out.airGap = st.soleY - foot.pos[1];
    return;
  }
  out.bx = foot.pos[0];
  out.bz = foot.pos[2];
  out.soleY = foot.pos[1];
  out.cx = foot.pos[0];
  out.cz = foot.pos[2];
  out.airGap = 0;
}

const isGrounded = (foot, airGap) => (
  (Boolean(foot.planted) || foot.rocker === 1 || foot.rocker === 4) && airGap <= AIR_GAP_MAX
);

/**
 * Scans one foot's recorded samples for air-to-ground transitions. For loops, starts at the first
 * grounded frame and wraps once around so a foot airborne across the join keeps its true takeoff
 * and peak height and lands once. Without loop, an airborne start at frame 0 marks its first
 * landing `partial: true`.
 */
function scanTrack({ who, foot, xs, zs, soleYs, cx, cz, down }, { start, count, fps, loop, least }, out) {
  let offset = 0;
  let steps = count - 1;
  if (loop) {
    offset = down.indexOf(1);
    if (offset === -1) return;
    steps = count;
  }
  const speedWin = Math.max(1, Math.round(SPEED_WINDOW_S * fps));
  let wasDown = down[offset] === 1;
  let startedInAir = !loop && !wasDown;
  let airFrames = wasDown ? 0 : 1;
  let prevX = xs[offset];
  let prevZ = zs[offset];
  let path = 0;
  let fromSoleY = soleYs[offset];
  let highSole = soleYs[offset];

  for (let step = 1; step <= steps; step++) {
    const idx = (offset + step) % count;
    const d = down[idx] === 1;
    const x = xs[idx];
    const z = zs[idx];
    const y = soleYs[idx];
    if (!d || !wasDown) {
      path += Math.hypot(x - prevX, z - prevZ);
    }
    if (d && !wasDown) {
      const lift = Math.max(0, highSole - y);
      const cleared = Math.max(lift, highSole - fromSoleY);
      if (cleared >= MIN_LIFT_CLEARANCE && Math.max(path, lift) >= least) {
        const back = loop
          ? Math.min(speedWin, airFrames, count - 1)
          : Math.min(speedWin, airFrames, idx);
        const prevIdx = loop ? (idx - back + count) % count : idx - back;
        const speed = back > 0 ? Math.max(0, (soleYs[prevIdx] - y) / (back / fps)) : 0;
        const frame = start + idx;
        const rec = {
          who,
          foot,
          t: frame / fps,
          frame,
          position: Object.freeze([cx[idx], y, cz[idx]]),
          way: path,
          lift,
          speed,
        };
        if (startedInAir) rec.partial = true;
        out.push(Object.freeze(rec));
      }
      startedInAir = false;
    }
    if (d) {
      path = 0;
      fromSoleY = y;
      highSole = y;
      airFrames = 0;
      startedInAir = false;
    } else {
      airFrames++;
      if (y > highSole) highSole = y;
    }
    prevX = x;
    prevZ = z;
    wasDown = d;
  }
}

/**
 * Poses every frame in order and lists every foot landing in order of time. Leaves the scene
 * standing at the last evaluated frame afterwards.
 *
 *   figures    a figure, an array of figures, or `{ name: figure }` (duplicate references count
 *              once; two different figures sharing one name throw a RangeError)
 *   evalFrame  `(frame) => pose | poses | void`, posing the figures at `frame`
 *   start      first frame (default 0)
 *   end        last frame (inclusive when `loop` is false; exclusive period end when `loop` is true)
 *   fps        frame rate (default 60)
 *   loop       when true, a foot still in the air at the end lands after the join, once
 *   least      minimum `max(way, lift)` in metres to count as a step (default 0.04)
 *
 * Returns `{ ok, violations, landings, checked: { figures, frames, landings } }` through
 * `withChecked` for figures and frames; zero landings passes for standing figures. Each landing
 * records `{ who, foot, t, frame, position, way, lift, speed }`, where `speed` is the downward
 * sole speed in m/s over the last 0.05 s before contact. A foot already in the air at `start`
 * without `loop` marks its first landing `partial: true` with `way` measured from `start`.
 */
export function readLandings(figures, evalFrame, { start = 0, end, fps = 60, loop = false, least = 0.04 } = {}) {
  const entries = normalizeFigures(figures);
  if (typeof evalFrame !== 'function') throw new TypeError('readLandings: expected an evalFrame function');
  if (!Number.isFinite(start) || !Number.isFinite(end) || !(end > start)) {
    throw new RangeError('readLandings: expected finite start and end with end > start');
  }
  if (!Number.isFinite(fps) || !(fps > 0)) {
    throw new RangeError(`readLandings: expected a positive frame rate (got ${String(fps)})`);
  }
  if (!Number.isFinite(least) || least < 0) {
    throw new RangeError(`readLandings: least must be a non-negative finite number (got ${String(least)})`);
  }

  const count = Math.floor(end - start + 1e-9) + (loop ? 0 : 1);
  if (count < 1) throw new RangeError('readLandings: frame range must cover at least one frame');

  if (!entries.length) {
    const empty = withChecked({ ok: true, violations: [], landings: [] }, { figures: 0, frames: 0 }, { name: 'readLandings' });
    return { ...empty, checked: Object.freeze({ ...empty.checked, landings: 0 }) };
  }

  // Flat typed buffers per figure and foot keep the posing loop allocation-free.
  const tracks = entries.map(({ who }) => [0, 1].map((foot) => ({
    who,
    foot,
    xs: new Float64Array(count),
    zs: new Float64Array(count),
    soleYs: new Float64Array(count),
    cx: new Float64Array(count),
    cz: new Float64Array(count),
    down: new Uint8Array(count),
  })));

  // Wrap applyPose temporarily to count calls inside evalFrame so each frame poses every figure
  // exactly once, even when evalFrame returns an already-applied pose or a reused pose buffer.
  const origApply = entries.map((e) => e.figure.applyPose);
  const poseCalls = new Int32Array(entries.length);
  for (let i = 0; i < entries.length; i++) {
    const fn = origApply[i];
    if (typeof fn === 'function') {
      entries[i].figure.applyPose = function countApplyPose(pose) {
        poseCalls[i]++;
        return fn.call(this, pose);
      };
    }
  }

  try {
    restFigures(entries, () => {
      for (let k = 0; k < count; k++) {
        const frame = start + k;
        poseCalls.fill(0);
        applyEvalResult(entries, evalFrame(frame), poseCalls);
        for (let fi = 0; fi < entries.length; fi++) {
          const entry = entries[fi];
          const feet = entry.figure.pose?.feet;
          if (!Array.isArray(feet) || feet.length < 2) {
            throw new RangeError(`readLandings: "${entry.who}" has no pose.feet at frame ${frame}`);
          }
          for (let i = 0; i < 2; i++) {
            const ft = feet[i];
            const pos = ft?.pos;
            if (!Array.isArray(pos) || pos.length < 3 || !Number.isFinite(pos[0]) || !Number.isFinite(pos[1]) || !Number.isFinite(pos[2])) {
              throw new RangeError(`readLandings: "${entry.who}" foot ${i} has invalid pos at frame ${frame}`);
            }
            readShoe(entry.figure, i, ft, _shoeOut);
            const tr = tracks[fi][i];
            tr.xs[k] = _shoeOut.bx;
            tr.zs[k] = _shoeOut.bz;
            tr.soleYs[k] = _shoeOut.soleY;
            tr.cx[k] = _shoeOut.cx;
            tr.cz[k] = _shoeOut.cz;
            tr.down[k] = isGrounded(ft, _shoeOut.airGap) ? 1 : 0;
          }
        }
      }
    });
  } finally {
    for (let i = 0; i < entries.length; i++) {
      if (typeof origApply[i] === 'function') entries[i].figure.applyPose = origApply[i];
    }
  }

  const landings = [];
  const scanOpts = { start, count, fps, loop, least };
  for (let fi = 0; fi < tracks.length; fi++) {
    scanTrack(tracks[fi][0], scanOpts, landings);
    scanTrack(tracks[fi][1], scanOpts, landings);
  }

  landings.sort((a, b) => (
    a.t - b.t
    || a.frame - b.frame
    || (a.who < b.who ? -1 : a.who > b.who ? 1 : 0)
    || a.foot - b.foot
  ));

  const report = withChecked(
    { ok: true, violations: [], landings },
    { figures: entries.length, frames: count },
    { name: 'readLandings' },
  );
  return { ...report, checked: Object.freeze({ ...report.checked, landings: landings.length }) };
}
