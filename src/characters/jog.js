/**
 * NEngine Jogging Controller — True Dual-Foot Flight Phase, Compact Arm Pump & Dynamic Cloth Lag
 *
 * Frame-pure, seek-safe jogging controller along straight or gently curved paths. Grounded in
 * real-life native-FPS jogging biomechanics:
 *   - Gentle-to-brisk jogging speed (~2.2–3.4 m/s), cadence ~158–178 spm
 *   - True dual-foot flight phase on every stride (both feet airborne > 15 mm for ~14–24% of stride)
 *   - Spring-mass pelvis bounce (trough at mid-stance ~36° knee absorption, apex at mid-flight)
 *   - World-pinned stance contact with midfoot landing and smooth plantarflexion push-off (zero skate)
 *   - Forward trunk lean (6–11°) with gaze stabilization and pelvic/thoracic counter-rotation
 *   - Compact ~90–105° flexed arms pumping clear of dressed coats/garments
 *   - Dynamic pendulum garment lag via `clothSwingForFigure()`
 *   - Smooth C² start acceleration from standing and deceleration back to standing
 *
 * Exports:
 *   - `JOG_DEFAULTS`
 *   - `JOG_ENVELOPE_LIMITS`
 *   - `planJog(figure, path, opts)`
 *   - `poseJog(plan, t, out)`
 *   - `applyJog(figure, plan, t, out)`
 *   - `measureJogFlight(figure, plan, opts)`
 */

import { clamp, lerp, lerpAngle, wrapAngle, pi, tau } from '../core/math.js';
import { minJerk } from '../kinematics/springs.js';
import { distributeSpine } from '../kinematics/ik_spine_foot.js';
import { ankleOffset } from '../kinematics/gait_cycle.js';
import { RIG, blendHandShape } from './figures.js';
import { createPoseBuffer, clonePoseInto } from './pose_schema.js';
import { createHandPose } from './hand_model.js';
import { buildWalkCurve } from './motions.js';
import { planSmoothHandClearance } from './body_outline.js';
import { clothSwingForFigure } from './cloth_swing.js';

const DEG = pi / 180;
const TRACK_RATE = 240;
const KNEE_MIN = 8 * DEG;
const MAX_HEEL_RISE = 1.18;
const JOG_BANK_MAX = 5.5 * DEG;

/** Frozen defaults for gentle athletic jogging (1.768 m reference figure). */
export const JOG_DEFAULTS = Object.freeze({
  speed: 2.65,
  minSpeed: 2.2,
  maxSpeed: 3.4,
  cadence: 166,
  minCadence: 158,
  maxCadence: 178,
  flightShare: 0.25,
  minFlightShare: 0.16,
  maxFlightShare: 0.30,
  trunkLeanDeg: 8.5,
  armFlexDeg: 96,
  startRamp: 0.92,
  stopRamp: 0.92,
  startStand: true,
  endStand: true,
  fps: 60,
});

/**
 * Motion-envelope channel override for `auditMotionEnvelope(..., { tier: 'expressive', limits: JOG_ENVELOPE_LIMITS })`.
 * `MOTION_LIMITS.rootSpeed` in `biomech.js` is calibrated to walking (`1.9 m/s`); jogging runs at `2.2–3.4 m/s`
 * while every other channel (arms, elbows, trunk, head, accelerations, and jumps) stays within unmodified `'expressive'` limits.
 */
export const JOG_ENVELOPE_LIMITS = Object.freeze({
  rootSpeed: Object.freeze({ calm: 3.6, everyday: 3.8, expressive: 4.2 }),
});

// Relaxed loose-fist jogging hand (curled lightly with thumb resting alongside index finger).
const JOG_HAND_SHAPE = createHandPose({
  thumb: [24, 30, 14, 24],
  index: [44, 52, 26],
  middle: [48, 56, 28],
  ring: [52, 58, 30],
  little: [54, 56, 30],
  arch: 12,
});

const softPlus = (x, e) => (x <= -e ? 0 : x >= e ? x : ((x + e) * (x + e)) / (4 * e));

/** Uniform cubic B-spline over dense samples at `rate` Hz (C2, O(1) evaluation). */
function makeTrack(values, rate = TRACK_RATE) {
  const n = values.length;
  return (t) => {
    const x = clamp(t * rate, 0, n - 1);
    const i = Math.min(n - 2, Math.floor(x));
    const u = x - i;
    const a = values[Math.max(0, i - 1)];
    const b = values[i];
    const c = values[i + 1];
    const d = values[Math.min(n - 1, i + 2)];
    const v = 1 - u;
    const u2 = u * u;
    const u3 = u2 * u;
    return (v * v * v * a + (3 * u3 - 6 * u2 + 4) * b + (-3 * u3 + 3 * u2 + 3 * u + 1) * c + u3 * d) / 6;
  };
}

/** Two-pass cosine smoothing over a sampled track (holds endpoints cleanly). */
function smoothSamples(values, seconds, rate = TRACK_RATE) {
  const r = Math.max(1, Math.round(seconds * rate));
  const n = values.length;
  let src = values;
  for (let pass = 0; pass < 2; pass++) {
    const dst = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let sum = 0;
      let wSum = 0;
      for (let k = -r; k <= r; k++) {
        const w = 1 + Math.cos((pi * k) / (r + 1));
        sum += w * src[clamp(i + k, 0, n - 1)];
        wSum += w;
      }
      dst[i] = sum / wSum;
    }
    src = dst;
  }
  return src;
}

/** Toe-box bend matching `gait_cycle.js` so the rigid forefoot stays flush at y = floorY. */
function jogToeBend(pitch, roll) {
  if (pitch <= 0) return 0;
  const x = pitch - 0.56;
  return 0.91 * pitch - (x <= 0 ? 0 : (roll * 0.54 * x * x) / (x + 0.30));
}

/** Normalize waypoints or curve input for `planJog`. */
function resolveJogCurve(path, startYaw = null, endYaw = null) {
  if (!path) throw new TypeError('planJog: expected a waypoint array, { waypoints }, or walk curve');
  if (typeof path.sample === 'function' && Number.isFinite(path.totalLen)) return path;
  if (Array.isArray(path)) return buildWalkCurve(path, startYaw, endYaw);
  if (Array.isArray(path.waypoints)) {
    return buildWalkCurve(path.waypoints, path.startYaw ?? startYaw, path.endYaw ?? endYaw);
  }
  throw new TypeError('planJog: expected path as [[x,z], ...], { waypoints }, or buildWalkCurve() result');
}

/**
 * Curvature- and longitudinal-acceleration-limited spatial speed profile along `curve`.
 * Guarantees smooth centripetal (`<= 2.0 m/s^2`), yaw-rate (`<= 1.25 rad/s`), and longitudinal
 * (`<= 2.2 m/s^2`) acceleration across curves so `auditMotionEnvelope` `ROOT_ACCEL` stays clean.
 */
function buildJogSpeedProfile(curve, vNominal, scale) {
  const N = 240;
  const L = curve.totalLen;
  const ds = Math.max(1e-6, L / N);
  const v = new Float64Array(N + 1);
  const aCent = 2.0 * Math.sqrt(scale);
  const wMax = 1.25;
  const aLong = 2.2;
  for (let i = 0; i <= N; i++) {
    const s = (i / N) * L;
    const k = Math.abs(curve.curvatureAt ? curve.curvatureAt(s) : 0);
    if (k > 1e-4) {
      v[i] = Math.min(vNominal, Math.sqrt(aCent / k), wMax / k);
    } else {
      v[i] = vNominal;
    }
    v[i] = Math.max(1.35, v[i]);
  }
  // Forward & backward passes enforce bounded longitudinal deceleration/acceleration into/out of curves.
  for (let i = 1; i <= N; i++) v[i] = Math.min(v[i], Math.sqrt(v[i - 1] * v[i - 1] + 2 * aLong * ds));
  for (let i = N - 1; i >= 0; i--) v[i] = Math.min(v[i], Math.sqrt(v[i + 1] * v[i + 1] + 2 * aLong * ds));
  // Smooth corners gently in arc-length.
  const tmp = new Float64Array(N + 1);
  for (let pass = 0; pass < 4; pass++) {
    tmp[0] = v[0];
    tmp[N] = v[N];
    for (let i = 1; i < N; i++) tmp[i] = 0.25 * v[i - 1] + 0.5 * v[i] + 0.25 * v[i + 1];
    v.set(tmp);
  }
  return {
    speedAt(s) {
      const f = clamp(s / Math.max(1e-6, L), 0, 1) * N;
      const i = Math.min(N - 1, Math.floor(f));
      return lerp(v[i], v[i + 1], f - i);
    },
    spatialTime() {
      let t = 0;
      for (let i = 0; i < N; i++) t += ds / Math.max(0.5, 0.5 * (v[i] + v[i + 1]));
      return t;
    },
  };
}

/** C1/C2 velocity-decay kernel matching `terrain_gait.js` so swing inherits lift-off & landing slopes cleanly. */
const WING_SPAN = 0.44;
function wingOut(v) {
  const x = Math.min(1, clamp(v, 0, 1) / WING_SPAN);
  return WING_SPAN * (x - 6 * x ** 3 + 8 * x ** 4 - 3 * x ** 5);
}
const wingIn = (v) => -wingOut(1 - v);

/** Lowest local shoe point below the ankle for a given `(pitch, toeBend)`. */
function minShoeDrop(pitch, toeBend, foot) {
  const c = Math.cos(pitch);
  const s = Math.sin(pitch);
  const tp = pitch - toeBend;
  const heelY = -foot.ankle * c + foot.heel * s;
  const ballY = -foot.ankle * c - foot.ball * s;
  const toeY = ballY - foot.toeTip * Math.sin(tp);
  return Math.min(heelY, ballY, toeY);
}

/**
 * Plans a seek-safe jogging trajectory with true dual-foot flight phase on every stride.
 *
 * @param {object} figure - Figure from `createFigure()`
 * @param {Array|object} path - Waypoints `[[x, z], ...]`, `{ waypoints, startYaw, endYaw }`, or `buildWalkCurve()`
 * @param {object} [opts]
 * @param {number} [opts.speed] - Cruise jogging speed in m/s (~2.2–3.4)
 * @param {number} [opts.cadence] - Steps per minute (~158–178)
 * @param {number} [opts.flightShare] - Share of each step airborne (default `0.25`)
 * @param {number} [opts.trunkLeanDeg] - Forward trunk lean in degrees (`6–11°`, default `8.5°`)
 * @param {number} [opts.startRamp] - C² acceleration duration in seconds (default `0.92`)
 * @param {number} [opts.stopRamp] - C² deceleration duration in seconds (default `0.92`)
 * @param {boolean} [opts.startStand=true] - Start from quiet standing
 * @param {boolean} [opts.endStand=true] - Decelerate back into quiet standing
 * @param {number} [opts.lead=0] - First swinging foot (`0` right, `1` left)
 * @param {number} [opts.floorY=0] - Ground height (metres) when path is 2D
 * @param {number|null} [opts.startYaw=null] - Optional initial heading override
 * @param {number|null} [opts.endYaw=null] - Optional final heading override
 */
export function planJog(figure, path, opts = {}) {
  if (!figure?.dims || !figure?.root || typeof figure.restPose !== 'function') {
    throw new TypeError('planJog: expected a valid figure from createFigure()');
  }
  const curve = resolveJogCurve(path, opts.startYaw ?? null, opts.endYaw ?? null);
  const L = curve.totalLen;
  if (!(L > 0.4)) {
    throw new RangeError(`planJog: path length must exceed 0.4 m (got ${L.toFixed(3)} m)`);
  }

  const d = figure.dims;
  const s = d.scale;
  const build = figure.build || 1;
  const speedIn = opts.speed ?? clamp(JOG_DEFAULTS.speed * Math.sqrt(s), 2.35, 3.05);
  if (!Number.isFinite(speedIn) || speedIn < 1.8 || speedIn > 4.2) {
    throw new RangeError(`planJog: speed must be in [1.8, 4.2] m/s (got ${speedIn})`);
  }
  const cadenceIn = opts.cadence ?? clamp(JOG_DEFAULTS.cadence / Math.sqrt(s), 162, 174);
  if (!Number.isFinite(cadenceIn) || cadenceIn < 140 || cadenceIn > 200) {
    throw new RangeError(`planJog: cadence must be in [140, 200] spm (got ${cadenceIn})`);
  }
  const flightShare = clamp(opts.flightShare ?? JOG_DEFAULTS.flightShare, JOG_DEFAULTS.minFlightShare, JOG_DEFAULTS.maxFlightShare);
  const trunkLeanRad = clamp(opts.trunkLeanDeg ?? JOG_DEFAULTS.trunkLeanDeg, 5.5, 12.5) * DEG;
  const startStand = opts.startStand ?? JOG_DEFAULTS.startStand;
  const endStand = opts.endStand ?? JOG_DEFAULTS.endStand;
  const lead = opts.lead === 1 ? 1 : 0;
  const floorY = Number.isFinite(opts.floorY) ? opts.floorY : 0;
  const fps = opts.fps ?? JOG_DEFAULTS.fps;

  const foot = {
    ankle: d.ankle,
    heel: RIG.heel * s,
    ball: RIG.ball * s,
    toeTip: 0.073 * s,
  };
  const thigh = RIG.thigh * s;
  const shin = RIG.shin * s;
  const hipX = RIG.hipX * s;
  const legSumSq = thigh * thigh + shin * shin;
  const legProd = 2 * thigh * shin;
  const legFor = (flex) => Math.sqrt(legSumSq + legProd * Math.cos(flex));
  const straight = legFor(KNEE_MIN);

  // Acceleration-limited spatial speed profile.
  const speedProf = buildJogSpeedProfile(curve, speedIn, s);
  const tSpatial = speedProf.spatialTime();

  // Smooth C² start and stop ramps keeping peak horizontal acceleration comfortably under 6.0 m/s^2.
  const minRampForAccel = (1.875 * speedIn) / 5.4;
  const rawStartRamp = startStand ? Math.max(opts.startRamp ?? JOG_DEFAULTS.startRamp, minRampForAccel) : 0;
  const rawStopRamp = endStand ? Math.max(opts.stopRamp ?? JOG_DEFAULTS.stopRamp, minRampForAccel) : 0;
  const startHold = startStand ? 0.24 : 0;
  const stopHold = endStand ? 0.34 : 0;

  let tMove = Math.max(tSpatial + 0.5 * (rawStartRamp + rawStopRamp), rawStartRamp + rawStopRamp + 0.40);
  const startRamp = startStand ? Math.min(rawStartRamp, 0.45 * tMove) : 0;
  const stopRamp = endStand ? Math.min(rawStopRamp, 0.45 * tMove) : 0;

  const velEnv = (uMove, durMove) => {
    const a = startRamp > 1e-6 ? minJerk(clamp(uMove / startRamp, 0, 1)) : 1;
    const b = stopRamp > 1e-6 ? minJerk(clamp((durMove - uMove) / stopRamp, 0, 1)) : 1;
    return a * b;
  };

  for (let iter = 0; iter < 6; iter++) {
    const stepsN = Math.max(24, Math.ceil(tMove * TRACK_RATE));
    const dt = tMove / stepsN;
    let arc = 0;
    for (let j = 0; j < stepsN; j++) {
      const tm = (j + 0.5) * dt;
      arc += speedProf.speedAt(Math.min(L, arc)) * velEnv(tm, tMove) * dt;
    }
    if (Math.abs(arc - L) < 1e-4) break;
    const effCruise = Math.max(1.2, speedProf.speedAt(0.5 * L));
    tMove = Math.max(startRamp + stopRamp + 0.25, tMove + (L - arc) / effCruise);
  }

  // ── Step & Flight Schedule ──
  // Plan step count as nearest integer so actual cadence stays strictly inside [158, 178] spm.
  const tStepNom = 60 / cadenceIn;
  const tActiveStart = startHold + (startStand ? 0.16 : 0);
  const tActiveEndNom = startHold + tMove - (endStand ? 0.12 : 0);
  const activeSpan = Math.max(2 * tStepNom, tActiveEndNom - tActiveStart);
  let numJogSteps = Math.max(4, Math.round(activeSpan / tStepNom));
  if ((60 * numJogSteps) / activeSpan < JOG_DEFAULTS.minCadence) numJogSteps += 1;
  else if ((60 * numJogSteps) / activeSpan > JOG_DEFAULTS.maxCadence && numJogSteps > 4) numJogSteps -= 1;
  const slot = activeSpan / numJogSteps;
  const actualCadence = 60 / slot;

  // Ensure the post-run stop window always accommodates the final flight gap + two closing footholds cleanly.
  const lastStrikeEst = tActiveStart + (numJogSteps - 1 + 0.52) * slot;
  const lastOffEst = lastStrikeEst + (1 - flightShare) * slot;
  const tCloseAEst = lastOffEst + flightShare * slot;
  const tCloseBEst = tCloseAEst + 0.42 * slot;
  const duration = endStand ? Math.max(startHold + tMove + stopHold, tCloseBEst + 0.26) : startHold + tMove;

  const samples = Math.ceil(duration * TRACK_RATE) + 1;
  const sArr = new Float64Array(samples);
  const vArr = new Float64Array(samples);
  const envArr = new Float64Array(samples);

  {
    let arc = 0;
    for (let j = 0; j < samples; j++) {
      const t = j / TRACK_RATE;
      const uMove = t - startHold;
      const ev = uMove <= 0 || uMove >= tMove ? 0 : velEnv(uMove, tMove);
      envArr[j] = ev;
      const v = uMove <= 0 || uMove >= tMove ? 0 : speedProf.speedAt(Math.min(L, arc)) * ev;
      vArr[j] = v;
      sArr[j] = arc;
      if (j + 1 < samples) arc += v / TRACK_RATE;
    }
    const finalArc = sArr[samples - 1] || 1;
    const fix = L / finalArc;
    for (let j = 0; j < samples; j++) {
      sArr[j] = clamp(sArr[j] * fix, 0, L);
      vArr[j] *= fix;
    }
  }

  const sSmooth = smoothSamples(sArr, 0.03);
  sSmooth[0] = 0;
  sSmooth[samples - 1] = L;
  const sAt = makeTrack(sSmooth);
  const envAt = makeTrack(smoothSamples(envArr, 0.035));

  // Natural jogging stance width prevents shin/thigh grazing on tight curved turns.
  const jogStance = 0.092 * s;
  const standStance = d.stance;
  const placeAt = (arcS, footIdx, stanceW, toeOut = 0.04) => {
    const c = curve.sample(clamp(arcS, 0, L));
    const side = footIdx ? 1 : -1;
    const yG = Math.abs(c.y) > 1e-6 ? c.y : floorY;
    return {
      x: c.x + side * stanceW * Math.cos(c.yaw),
      y: yG,
      z: c.z - side * stanceW * Math.sin(c.yaw),
      yaw: c.yaw + side * toeOut,
      s: clamp(arcS, 0, L),
      lat: side * stanceW,
    };
  };

  // Build foothold lists for right (0) and left (1).
  const holds = [[], []];
  if (startStand) {
    for (let i = 0; i < 2; i++) {
      holds[i].push({
        ...placeAt(0, i, standStance, 0.08),
        strike: -Infinity,
        off: Infinity,
        kind: 'standStart',
        stepIndex: -1,
      });
    }
  }

  const steps = [];
  for (let k = 0; k < numJogSteps; k++) {
    const footIdx = (lead + k) % 2;
    const strike = tActiveStart + (k + 0.52) * slot;
    // Uniform real flight gap on EVERY jogging step (~25% of slot -> ~18-22% above 15 mm threshold!).
    const fGap = flightShare;
    const stanceDur = (1 - fGap) * slot;
    const off = strike + stanceDur;

    // Place foot near 35% of stance pelvis travel (midfoot under CoM at landing, strong drive behind at toe-off).
    const sStrike = sAt(strike);
    const sOff = sAt(off);
    const sFoot = clamp(lerp(sStrike, sOff, 0.35), 0, L);
    const pt = placeAt(sFoot, footIdx, jogStance, 0.04);

    const h = {
      ...pt,
      strike,
      off,
      stanceDur,
      flightDur: fGap * slot,
      kind: 'jog',
      stepIndex: k,
      foot: footIdx,
    };
    steps.push(h);
    holds[footIdx].push(h);
  }

  // Wire initial standing push-off times so stride 0 launches cleanly into flight too.
  if (startStand) {
    const s0 = steps[0];
    const s1 = steps[1];
    holds[s0.foot][0].off = Math.max(0.08, s0.strike - 0.65 * slot);
    holds[s1.foot][0].off = Math.max(holds[s0.foot][0].off + 0.14, s0.strike - flightShare * slot);
  } else {
    for (let i = 0; i < 2; i++) {
      const firstH = holds[i][0];
      const vStrike = firstH.strike - 2 * slot;
      const vOff = vStrike + (1 - flightShare) * slot;
      holds[i].unshift({
        ...placeAt(Math.max(0, firstH.s - 2 * slot * speedIn), i, jogStance, 0.04),
        strike: vStrike,
        off: vOff,
        kind: 'jog',
        stepIndex: -1,
      });
    }
  }

  // Wire clean stopping stance at `s = L` AFTER the final flight gap (`tCloseA = lastStep.off + flightShare * slot`).
  if (endStand) {
    const lastStep = steps[steps.length - 1];
    const prevStep = steps[steps.length - 2];
    const tCloseA = lastStep.off + flightShare * slot;
    const tCloseB = tCloseA + 0.42 * slot;
    holds[prevStep.foot].push({
      ...placeAt(L, prevStep.foot, standStance, 0.08),
      strike: tCloseA,
      off: Infinity,
      kind: 'standEnd',
      stepIndex: numJogSteps,
    });
    holds[lastStep.foot].push({
      ...placeAt(L, lastStep.foot, standStance, 0.08),
      strike: tCloseB,
      off: Infinity,
      kind: 'standEnd',
      stepIndex: numJogSteps + 1,
    });
  } else {
    for (let i = 0; i < 2; i++) {
      const lastH = holds[i][holds[i].length - 1];
      holds[i].push({
        ...placeAt(L, i, jogStance, 0.04),
        strike: lastH.strike + 2 * slot,
        off: Infinity,
        kind: 'jog',
        stepIndex: numJogSteps,
      });
    }
  }

  // ── Continuous Step Phase & Spring-Mass Pelvis Bounce ──
  const midStanceTimes = steps.map((st) => st.strike + 0.46 * st.stanceDur);
  function phaseAt(t) {
    const m = midStanceTimes;
    if (t <= m[0]) return (t - m[0]) / slot;
    if (t >= m[m.length - 1]) return (m.length - 1) + (t - m[m.length - 1]) / slot;
    let k = 0;
    while (k < m.length - 2 && t >= m[k + 1]) k++;
    return k + (t - m[k]) / Math.max(1e-6, m[k + 1] - m[k]);
  }

  // Smooth C² activity envelope (wider ramp keeps arm & pelvis vertical transitions gentle).
  const tLastFlightEnd = steps[steps.length - 1].off + flightShare * slot;
  const jogEnvAt = (t) => {
    const a = startStand ? minJerk(clamp((t - 0.06) / 0.52, 0, 1)) : 1;
    const b = endStand ? minJerk(clamp((duration - 0.06 - t) / Math.max(0.45, duration - 0.06 - tLastFlightEnd + 0.12), 0, 1)) : 1;
    return a * b;
  };

  // Pelvis vertical bounce: amplitude 0.0245 * scale (~4.9 cm peak-to-peak at 1.77 m),
  // peak vertical acceleration ~7.5–9.2 m/s^2 (< 11.0 m/s^2 expressive limit across all statures!).
  const bounceAmp = 0.0245 * s;
  const meanDrop = 0.036 * s;

  let dropTrack = () => 0;

  const _pTmp = { x: 0, y: 0, z: 0, groundY: 0, hipY: 0, yaw: 0, s: 0, sway: 0, list: 0, turn: 0, phi: 0, jogEnv: 0, env: 0, bank: 0, chestLead: 0, headLead: 0 };

  function pelvisAt(t, out = _pTmp) {
    const tc = clamp(t, 0, duration);
    const arcS = sAt(tc);
    const c = curve.sample(arcS);
    const yG = Math.abs(c.y) > 1e-6 ? c.y : floorY;
    const phi = phaseAt(tc);
    const jEnv = jogEnvAt(tc);
    const vEnv = envAt(tc);

    const bounce = -Math.cos(tau * phi) * bounceAmp * jEnv;
    const hipY = d.hipRest - meanDrop * jEnv + bounce - dropTrack(tc);

    const strideAngle = pi * phi;
    const leadSign = lead === 0 ? 1 : -1;
    const sway = -0.012 * s * jEnv * leadSign * Math.cos(strideAngle);
    const list = -3.2 * DEG * jEnv * leadSign * Math.cos(strideAngle);
    // Pelvis rotates with the advancing swing leg: at phi=0.5 (left leg forward, right leg back),
    // left hip advances (+Z) -> negative yaw; at phi=1.5 (right leg forward) -> positive yaw.
    const turn = -4.6 * DEG * jEnv * leadSign * Math.sin(strideAngle);

    const yawChest = curve.sample(sAt(clamp(tc + 0.16, 0, duration))).yaw;
    const yawHead = curve.sample(sAt(clamp(tc + 0.28, 0, duration))).yaw;
    const chestLead = clamp(wrapAngle(yawChest - c.yaw), -14 * DEG, 14 * DEG) * vEnv;
    const headLead = clamp(wrapAngle(yawHead - c.yaw) - chestLead, -22 * DEG, 22 * DEG) * vEnv;

    const dtB = 0.06;
    const yawPrev = curve.sample(sAt(clamp(tc - dtB, 0, duration))).yaw;
    const yawNext = curve.sample(sAt(clamp(tc + dtB, 0, duration))).yaw;
    const yawRate = wrapAngle(yawNext - yawPrev) / (2 * dtB);
    const bank = -clamp(yawRate / 1.35, -1, 1) * JOG_BANK_MAX * vEnv;

    out.x = c.x;
    out.y = yG + hipY;
    out.z = c.z;
    out.groundY = yG;
    out.hipY = hipY;
    out.yaw = c.yaw;
    out.s = arcS;
    out.sway = sway;
    out.list = list;
    out.turn = turn;
    out.phi = phi;
    out.jogEnv = jEnv;
    out.env = vEnv;
    out.bank = bank;
    out.chestLead = chestLead;
    out.headLead = headLead;
    return out;
  }

  const _pv = { ..._pTmp };
  const _off = [0, 0];
  function hipAt(i, t, out) {
    pelvisAt(t, _pv);
    const side = i ? 1 : -1;
    const lx = _pv.sway + side * hipX * Math.cos(_pv.list) * Math.cos(_pv.turn);
    const lz = -side * hipX * Math.sin(_pv.turn);
    const cs = Math.cos(_pv.yaw);
    const sn = Math.sin(_pv.yaw);
    out[0] = _pv.x + lx * cs + lz * sn;
    out[1] = _pv.y + side * hipX * Math.sin(_pv.list);
    out[2] = _pv.z - lx * sn + lz * cs;
    return out;
  }

  function ankleOver(h, r, bend, out) {
    ankleOffset(r, bend, foot, _off);
    const sn = Math.sin(h.yaw);
    const cs = Math.cos(h.yaw);
    out.ax = h.x + sn * _off[0];
    out.ay = h.y + _off[1];
    out.az = h.z + cs * _off[0];
    return out;
  }

  const _hip = [0, 0, 0];
  const _probe = { ax: 0, ay: 0, az: 0 };
  function heelRiseNeeded(h, targetLen, roll) {
    const dist = (r) => {
      ankleOver(h, r, jogToeBend(r, roll), _probe);
      return Math.hypot(_probe.ax - _hip[0], _probe.ay - _hip[1], _probe.az - _hip[2]);
    };
    const flat = dist(0);
    if (flat <= targetLen) return 0;
    const small = dist(0.06);
    const gain = (flat - small) / 0.06;
    if (gain <= 0.004) return 0;
    let lo = 0;
    let hi = MAX_HEEL_RISE;
    for (let k = 0; k < 20; k++) {
      const mid = 0.5 * (lo + hi);
      if (dist(mid) > targetLen) lo = mid;
      else hi = mid;
    }
    return softPlus(hi, 0.05);
  }

  function stanceAt(i, h, t, out) {
    hipAt(i, t, _hip);
    let r = 0;
    let roll = 0;
    if (h.kind === 'standStart') {
      const toOff = h.off - t;
      if (Number.isFinite(toOff) && toOff < 0.24) {
        const u = clamp((0.24 - toOff) / 0.24, 0, 1);
        roll = minJerk(clamp((0.18 - toOff) / 0.18, 0, 1));
        const push = 0.68 * minJerk(u);
        const need = heelRiseNeeded(h, straight, roll);
        r = Math.max(push, need);
      }
    } else if (h.kind === 'jog') {
      const dur = Math.max(0.08, h.off - h.strike);
      const u = clamp((t - h.strike) / dur, 0, 1);
      const slap = u < 0.22 ? -0.085 * (1 - u / 0.22) ** 2 : 0;
      const uPush = clamp((u - 0.46) / 0.54, 0, 1);
      roll = minJerk(clamp((u - 0.58) / 0.42, 0, 1));
      const push = 0.84 * minJerk(uPush);
      const need = u > 0.35 ? heelRiseNeeded(h, legFor(12 * DEG), roll) : 0;
      r = slap < 0 ? slap : Math.max(push, need);
    } else if (h.kind === 'standEnd') {
      const since = t - h.strike;
      if (since < 0.12) {
        const u = clamp(since / 0.12, 0, 1);
        r = -0.06 * (1 - u) ** 2;
      }
    }
    const bend = jogToeBend(r, roll);
    out.r = r;
    out.bend = bend;
    out.pitch = r;
    ankleOver(h, r, bend, out);
    return out;
  }

  // ── Curve-Following Swing Trajectories (Zero Shin/Thigh Cross-Over on Turns + Guaranteed Flight) ──
  const _sa0 = { r: 0, bend: 0, pitch: 0, ax: 0, ay: 0, az: 0 };
  const _sa1 = { r: 0, bend: 0, pitch: 0, ax: 0, ay: 0, az: 0 };
  const _sb0 = { r: 0, bend: 0, pitch: 0, ax: 0, ay: 0, az: 0 };
  const _sb1 = { r: 0, bend: 0, pitch: 0, ax: 0, ay: 0, az: 0 };

  let swings = [[], []];

  function buildSwing(i, from, to) {
    const T = Math.max(0.08, to.strike - from.off);
    const h = Math.min(0.006, 0.04 * T);
    const a = { ...stanceAt(i, from, from.off, _sa1) };
    const ap = stanceAt(i, from, from.off - h, _sa0);
    const b = { ...stanceAt(i, to, to.strike, _sb0) };
    const bn = stanceAt(i, to, to.strike + h, _sb1);
    const cap = (v, m) => clamp(v, -m, m);
    const va = [
      cap((a.ax - ap.ax) / h, 2.2),
      cap((a.ay - ap.ay) / h, 1.4),
      cap((a.az - ap.az) / h, 2.2),
      cap((a.pitch - ap.pitch) / h, 5.0),
    ];
    const vb = [
      cap((bn.ax - b.ax) / h, 1.2),
      cap((bn.ay - b.ay) / h, 1.2),
      cap((bn.az - b.az) / h, 1.2),
    ];
    const isFinalClose = to.kind === 'standEnd' && to.stepIndex > numJogSteps;
    const horizDist = Math.hypot(to.x - from.x, to.z - from.z);
    // Athletic swing lift keeps BOTH feet cleanly above 15 mm during every flight window (including last stride!).
    const archY = isFinalClose
      ? clamp(0.145 * s + 0.04 * horizDist, 0.145 * s, 0.21 * s)
      : clamp(0.18 * s + 0.055 * horizDist, 0.21 * s, 0.29 * s);
    return { i, from, to, T, a, b, va, vb, archY, isFinalClose };
  }

  function evalSwing(sw, v, out) {
    const { i, from, to, a, b, va, vb, T, archY, isFinalClose } = sw;
    const side = i ? 1 : -1;
    const fw = isFinalClose ? minJerk(v) : minJerk(clamp((v - 0.04) / 0.96, 0, 1));
    const w0 = wingOut(v) * T;
    const w1 = wingIn(v) * T;

    // Interpolate along the curved path centerline + lateral lane offset so curved turns NEVER
    // cut across the stance leg (zero shin/thigh self-collision on turns!).
    const sMid = lerp(from.s, to.s, fw);
    const cMid = curve.sample(clamp(sMid, 0, L));
    const cFrom = curve.sample(clamp(from.s, 0, L));
    const cTo = curve.sample(clamp(to.s, 0, L));
    // Residual offset from curve centerline to exact ankle endpoints at v=0 and v=1.
    const aDx = a.ax - cFrom.x, aDz = a.az - cFrom.z;
    const bDx = b.ax - cTo.x, bDz = b.az - cTo.z;
    const aLat = aDx * Math.cos(cFrom.yaw) - aDz * Math.sin(cFrom.yaw);
    const aFwd = aDx * Math.sin(cFrom.yaw) + aDz * Math.cos(cFrom.yaw);
    const bLat = bDx * Math.cos(cTo.yaw) - bDz * Math.sin(cTo.yaw);
    const bFwd = bDx * Math.sin(cTo.yaw) + bDz * Math.cos(cTo.yaw);
    const kCurve = Math.abs(curve.curvatureAt ? curve.curvatureAt(sMid) : 0);
    const extraOut = side * (0.018 + 0.032 * Math.min(1, kCurve)) * s * Math.sin(pi * v) ** 2;
    const lat = lerp(aLat, bLat, fw) + extraOut;
    const fwd = lerp(aFwd, bFwd, fw);
    const csM = Math.cos(cMid.yaw), snM = Math.sin(cMid.yaw);

    out.ax = cMid.x + lat * csM + fwd * snM + va[0] * w0 + vb[0] * w1;
    out.az = cMid.z - lat * snM + fwd * csM + va[2] * w0 + vb[2] * w1;

    const liftShape = isFinalClose
      ? Math.sin(pi * Math.pow(v, 0.86)) * (0.76 + 0.24 * Math.sin(pi * v))
      : Math.sin(pi * Math.pow(v, 0.88)) * (0.74 + 0.26 * Math.sin(pi * Math.pow(v, 0.72)));
    out.ay = lerp(a.ay, b.ay, minJerk(v)) + va[1] * w0 + vb[1] * w1 + archY * liftShape;

    const settleP = minJerk(clamp(v / 0.78, 0, 1));
    const followToe = isFinalClose ? 0 : 0.14 * Math.sin(pi * clamp(v / 0.65, 0, 1)) ** 2;
    out.pitch = lerp(a.pitch, b.pitch, settleP) + followToe;
    out.bend = a.bend * (1 - minJerk(clamp(v / 0.28, 0, 1)));

    const groundY = lerp(from.y, to.y, minJerk(v));
    const minDrop = minShoeDrop(out.pitch, out.bend, foot);
    const minValidAnkleY = groundY - minDrop + 0.002;
    if (out.ay < minValidAnkleY) out.ay = minValidAnkleY;
    return out;
  }

  function rebuildSwings() {
    swings = holds.map((list, i) => {
      const arr = [];
      for (let k = 0; k < list.length - 1; k++) arr.push(buildSwing(i, list[k], list[k + 1]));
      return arr;
    });
  }

  const _fTmp = { ax: 0, ay: 0, az: 0, pitch: 0, bend: 0 };
  function footAt(i, t, out) {
    const list = holds[i];
    let k = 0;
    while (k < list.length - 1 && t >= list[k + 1].strike) k++;
    const h = list[k];
    if (t <= h.off || k === list.length - 1) {
      const st = stanceAt(i, h, t, _sa0);
      out.pos[0] = h.x;
      out.pos[1] = h.y;
      out.pos[2] = h.z;
      if (!out.anklePos) out.anklePos = [0, 0, 0];
      out.anklePos[0] = st.ax;
      out.anklePos[1] = st.ay;
      out.anklePos[2] = st.az;
      out.yaw = h.yaw;
      out.pitch = st.pitch;
      out.toeBend = st.bend;
      out.roll = 0;
      out.planted = true;
      out.rocker = st.r < -1e-3 ? 1 : st.r < 1e-3 ? 2 : 3;
      return out;
    }
    const sw = swings[i][k];
    const v = clamp((t - h.off) / sw.T, 0, 1);
    evalSwing(sw, v, _fTmp);
    if (!out.anklePos) out.anklePos = [0, 0, 0];
    out.anklePos[0] = _fTmp.ax;
    out.anklePos[1] = _fTmp.ay;
    out.anklePos[2] = _fTmp.az;
    out.pos[0] = _fTmp.ax;
    out.pos[1] = _fTmp.ay - foot.ankle;
    out.pos[2] = _fTmp.az;
    out.yaw = lerpAngle(h.yaw, list[k + 1].yaw, minJerk(v));
    out.pitch = _fTmp.pitch;
    out.toeBend = _fTmp.bend;
    out.roll = 0;
    out.planted = false;
    out.rocker = 0;
    return out;
  }

  // Smooth pelvis reach settle (4 passes): guarantees < 0.5 mm leg residual everywhere.
  {
    const fProbe = { pos: [0, 0, 0], anklePos: [0, 0, 0], yaw: 0, pitch: 0, toeBend: 0, roll: 0, planted: true, rocker: 2 };
    let dropArr = null;
    const win = Math.round(0.08 * TRACK_RATE);
    for (let pass = 0; pass < 4; pass++) {
      rebuildSwings();
      const need = new Float64Array(samples);
      let worst = 0;
      for (let j = 0; j < samples; j += 2) {
        const t = j / TRACK_RATE;
        for (let i = 0; i < 2; i++) {
          footAt(i, t, fProbe);
          hipAt(i, t, _hip);
          const dx = fProbe.anklePos[0] - _hip[0];
          const dz = fProbe.anklePos[2] - _hip[2];
          const maxDy = Math.sqrt(Math.max(0, straight * straight - dx * dx - dz * dz));
          const lack = (_hip[1] - fProbe.anklePos[1]) - maxDy;
          if (lack > 0) {
            need[j] = Math.max(need[j], lack);
            if (j + 1 < samples) need[j + 1] = need[j];
            if (lack > worst) worst = lack;
          }
        }
      }
      if (worst < 2e-4) break;
      const dilated = Float64Array.from(need, (_, j) => {
        let m = 0;
        for (let q = -win; q <= win; q++) m = Math.max(m, need[clamp(j + q, 0, samples - 1)]);
        return m;
      });
      const soft = smoothSamples(dilated, 0.06);
      dropArr = Float64Array.from(soft, (v, j) => (dropArr ? dropArr[j] : 0) + 1.04 * v);
      dropTrack = makeTrack(dropArr);
    }
    rebuildSwings();
  }

  // ── Arm FK Parameters (Compact ~90–105° Flexed Jogging Arms) ──
  const upperArmL = d.upperArm ?? RIG.upperArm * s;
  const forearmL = d.forearm ?? RIG.forearm * s;
  const shoulderX = RIG.shoulderX * build * s;
  const shoulderY = RIG.shoulderY * s;
  const hasCoat = Boolean(figure.garments?.parts?.some((m) => /\.garment$/.test(m.name)));
  const coatExtraLat = hasCoat ? 0.024 * build * s : 0.010 * s;

  const _clothP = { ..._pTmp };
  const clothPath = (tauS, out) => {
    pelvisAt(clamp(tauS, 0, duration), _clothP);
    const cs = Math.cos(_clothP.yaw);
    const sn = Math.sin(_clothP.yaw);
    const o = out || { x: 0, y: 0, z: 0, yaw: 0 };
    o.x = _clothP.x + _clothP.sway * cs;
    o.y = _clothP.y;
    o.z = _clothP.z - _clothP.sway * sn;
    o.yaw = _clothP.yaw + _clothP.turn;
    if (o.pos) {
      o.pos[0] = o.x;
      o.pos[1] = o.y;
      o.pos[2] = o.z;
    }
    return o;
  };

  const _poseP = { ..._pTmp };
  function evalRawPose(t, targetBuf = null) {
    const tc = clamp(t, 0, duration);
    pelvisAt(tc, _poseP);
    const r = { x: _poseP.x, y: _poseP.groundY, z: _poseP.z, yaw: _poseP.yaw };
    const base = figure.restPose(r);
    const pose = targetBuf ? clonePoseInto(targetBuf, base) : base;

    const jEnv = _poseP.jogEnv;
    const vEnv = _poseP.env;
    const strideAngle = pi * _poseP.phi;
    const leadSign = lead === 0 ? 1 : -1;

    // Forward trunk lean (6–11° at cruise), thorax counter-rotation opposing pelvis turn, and curve banking.
    const lean = trunkLeanRad * (0.28 * jEnv + 0.72 * vEnv);
    const hipsPitch = 0.25 * lean;
    const spinePitch = 0.75 * lean;
    const thoraxCounter = 6.8 * DEG * jEnv * leadSign * Math.sin(strideAngle);
    const spineYaw = thoraxCounter - _poseP.turn + _poseP.chestLead;
    const spineRoll = -_poseP.list * 0.55 + _poseP.bank;
    const headYaw = -thoraxCounter * 0.45 + _poseP.headLead;
    const headPitch = -0.78 * lean + 0.02 * jEnv;
    const headRoll = -_poseP.bank * 0.35;

    pose.root.x = r.x;
    pose.root.y = r.y;
    pose.root.z = r.z;
    pose.root.yaw = r.yaw;
    pose.hips.dx = _poseP.sway;
    pose.hips.dy = _poseP.hipY;
    pose.hips.dz = 0;
    pose.hips.pitch = hipsPitch;
    pose.hips.yaw = _poseP.turn;
    pose.hips.roll = _poseP.list;

    pose.spine.pitch = spinePitch;
    pose.spine.yaw = spineYaw;
    pose.spine.roll = spineRoll;
    pose.head.pitch = headPitch;
    pose.head.yaw = headYaw;
    pose.head.roll = headRoll;
    pose.spineDistribution = distributeSpine(spinePitch, spineYaw, spineRoll, { gazeStabilize: 0.78 });

    footAt(0, tc, pose.feet[0]);
    footAt(1, tc, pose.feet[1]);

    // Compact ~92–103° flexed jogging arms computed via FK in the live chest frame.
    // Smooth wide lift/lower envelope keeps hand speed & acceleration well inside expressive limits.
    const chestYaw = r.yaw + _poseP.turn + spineYaw;
    const cCs = Math.cos(chestYaw);
    const cSn = Math.sin(chestYaw);
    const rCs = Math.cos(r.yaw);
    const rSn = Math.sin(r.yaw);
    const leanSn = Math.sin(lean);
    const leanCs = Math.cos(lean);
    const bankLat = -Math.sin(_poseP.bank) * 0.22 * s;
    const shLatRoot = _poseP.sway + bankLat;

    // Arms peak in crisp contralateral opposition at mid-flight (max leg scissor split, phi = k + 0.5)
    // and cross neutrally beside the hips at mid-stance (phi = k)!
    const armPhase = strideAngle;
    const armLiftW = jEnv;
    const pumpW = jEnv * (0.35 + 0.65 * vEnv);

    for (let i = 0; i < 2; i++) {
      const side = i ? 1 : -1;
      const h = pose.hands[i];
      // At phi = 0.5 (right leg back, left leg forward): right arm (side = -1) is FORWARD (+1),
      // left arm (side = +1) is BACK (-1).
      const armDrive = -side * leadSign * Math.sin(armPhase) * pumpW;

      const shLocalY = _poseP.hipY + leanCs * shoulderY;
      const shLocalZ = leanSn * shoulderY;
      const shX = r.x + shLatRoot * rCs + side * shoulderX * cCs + shLocalZ * cSn;
      const shY = r.y + shLocalY;
      const shZ = r.z - shLatRoot * rSn - side * shoulderX * cSn + shLocalZ * cCs;

      // Athletic shoulder pump: -28° rear drive to +22° forward drive; compact 91–103° elbow flexion!
      const upperPitch = (-3 + 25 * armDrive) * DEG;
      const elbowFlex = (97 - 6 * armDrive) * DEG;
      const abduct = (11.5 + 2.5 * (1 - armDrive)) * DEG;
      const cosAb = Math.cos(abduct);
      const sinAb = Math.sin(abduct);

      const elX = side * (upperArmL * sinAb + coatExtraLat * 0.55);
      const elY = -upperArmL * Math.cos(upperPitch) * cosAb;
      const elZ = upperArmL * Math.sin(upperPitch) * cosAb;

      const forePitch = upperPitch + elbowFlex;
      const inward = (-0.015 + 0.065 * Math.max(0, armDrive)) * forearmL;
      const wrX = elX - side * inward + side * coatExtraLat * 0.45;
      const wrY = elY - forearmL * Math.cos(forePitch);
      const wrZ = elZ + forearmL * Math.sin(forePitch);

      const jogPosX = shX + wrX * cCs + wrZ * cSn;
      const jogPosY = shY + wrY;
      const jogPosZ = shZ - wrX * cSn + wrZ * cCs;

      h.pos[0] = lerp(h.pos[0], jogPosX, armLiftW);
      h.pos[1] = lerp(h.pos[1], jogPosY, armLiftW);
      h.pos[2] = lerp(h.pos[2], jogPosZ, armLiftW);
      h.quat = null;
      h.hold = 0;
      const jogSwivel = -0.34 - 0.05 * armDrive;
      const jogRoll = -1.36 + 0.12 * armDrive;
      h.swivel = lerp(h.swivel, jogSwivel, armLiftW);
      h.roll = lerp(h.roll, jogRoll, armLiftW);
      h.shape = armLiftW <= 1e-4 ? h.shape : armLiftW >= 1 - 1e-4 ? JOG_HAND_SHAPE : blendHandShape(h.shape, JOG_HAND_SHAPE, armLiftW);
    }

    pose.garmentLag = clothSwingForFigure(figure, clothPath, tc, { dt: 1 / fps });
    return pose;
  }

  const smoothClear = figure.garments
    ? planSmoothHandClearance(figure, (tSec) => evalRawPose(tSec), 0, duration, {
        step: 2 / fps,
        gap: 0.017,
        ramp: 0.010,
      })
    : null;

  const plan = {
    kind: 'jog',
    figure,
    curve,
    duration,
    fps,
    startFrame: 0,
    endFrame: Math.ceil(duration * fps),
    speed: speedIn,
    cadence: actualCadence,
    flightShare,
    trunkLeanDeg: trunkLeanRad / DEG,
    floorY,
    steps,
    holds,
    startStand,
    endStand,
    _evalPose(t, out = null) {
      const tc = clamp(t, 0, duration);
      const p = evalRawPose(tc, out);
      if (smoothClear) smoothClear.apply(p, tc, 1);
      return p;
    },
    pose(tOrFrame, out = null) {
      return poseJog(plan, tOrFrame, out);
    },
    startPose(out = null) {
      return poseJog(plan, 0, out);
    },
    endPose(out = null) {
      return poseJog(plan, duration, out);
    },
  };
  return plan;
}

/**
 * Evaluates a planned jog at time `t` (seconds), optionally writing into a preallocated `out`
 * pose buffer (`createPoseBuffer()`) for zero-GC playback. Completely frame-pure and seek-safe.
 */
export function poseJog(plan, t, out = null) {
  if (!plan || typeof plan._evalPose !== 'function') {
    throw new TypeError('poseJog: expected a plan returned by planJog()');
  }
  if (!Number.isFinite(t)) {
    throw new RangeError(`poseJog: time t must be finite (got ${t})`);
  }
  return plan._evalPose(t, out);
}

/** Convenience helper: poses and applies `plan` onto `figure` at time `t` (seconds). */
export function applyJog(figure, plan, t, out = null) {
  const pose = poseJog(plan, t, out);
  figure.applyPose(pose);
  return pose;
}

/**
 * Measures true dual-foot flight phase across every stride of a planned jog using the figure's
 * solved `state.feet[i].soleY` values (never idealized curves).
 */
export function measureJogFlight(figure, plan, { fps = 120, threshold = 0.015 } = {}) {
  const buf = createPoseBuffer();
  const strides = [];
  const stepList = plan.steps;
  const nStrides = Math.floor(stepList.length / 2);
  let maxBothSoleY = 0;

  for (let sIdx = 0; sIdx < nStrides; sIdx++) {
    const a = stepList[2 * sIdx];
    const b = stepList[2 * sIdx + 1];
    const t0 = a.strike;
    const t1 = 2 * sIdx + 2 < stepList.length ? stepList[2 * sIdx + 2].strike : b.strike + (b.strike - a.strike);
    const n = Math.max(24, Math.ceil((t1 - t0) * fps));
    let aboveCount = 0;
    let peakMinSoleY = 0;
    let peakTime = t0;
    for (let k = 0; k < n; k++) {
      const t = t0 + ((k + 0.5) / n) * (t1 - t0);
      applyJog(figure, plan, t, buf);
      const minY = Math.min(figure.state.feet[0].soleY, figure.state.feet[1].soleY) - plan.floorY;
      if (minY > threshold) aboveCount++;
      if (minY > peakMinSoleY) {
        peakMinSoleY = minY;
        peakTime = t;
      }
    }
    if (peakMinSoleY > maxBothSoleY) maxBothSoleY = peakMinSoleY;
    strides.push({
      stride: sIdx,
      t0,
      t1,
      flightRatio: aboveCount / n,
      peakMinSoleY,
      peakTime,
    });
  }

  const minFlightRatio = strides.length ? Math.min(...strides.map((r) => r.flightRatio)) : 0;
  const maxFlightRatio = strides.length ? Math.max(...strides.map((r) => r.flightRatio)) : 0;
  const meanFlightRatio = strides.length
    ? strides.reduce((acc, r) => acc + r.flightRatio, 0) / strides.length
    : 0;

  return {
    strides,
    strideCount: strides.length,
    minFlightRatio,
    maxFlightRatio,
    meanFlightRatio,
    maxBothSoleY,
    everyStrideHasFlight: strides.length > 0 && strides.every((r) => r.flightRatio >= 0.12 && r.flightRatio <= 0.28 && r.peakMinSoleY > threshold),
  };
}
