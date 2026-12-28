/**
 * NEngine Individual Walk Manner Profiles
 *
 * Pure deterministic variation of walking cadence, step length, arm swing range, forearm roll,
 * posture, head carriage, and trunk sway from `{ seed, age, energy }`, bounded strictly within
 * natural upright human gait and everyday motion limits.
 */

import { clamp, DEG } from '../core/math.js';
import { WALK_PACES } from '../kinematics/index.js';

/** Valid input and output bounds for individual walking manner profiles. */
export const WALK_MANNER_LIMITS = Object.freeze({
  age: Object.freeze([16, 90]),
  energy: Object.freeze([0, 1]),
  cadenceScale: Object.freeze([0.86, 1.14]),
  stepLengthScale: Object.freeze([0.86, 1.14]),
  paceScale: Object.freeze([0.78, 1.22]),
  armSwing: Object.freeze([0.11, 0.25]),
  armAsymmetry: Object.freeze([-0.14, 0.14]),
  elbowCarry: Object.freeze([-0.05, 0.08]),
  forearmRollRange: Object.freeze([0.10, 0.24]),
  wristLag: Object.freeze([0.05, 0.13]),
  trunkPitchBias: Object.freeze([-0.015, 0.055]),
  headPitchBias: Object.freeze([-0.07, 0.08]),
  headRollBias: Object.freeze([-0.045, 0.045]),
  swayScale: Object.freeze([0.84, 1.22]),
  thoraxScale: Object.freeze([0.82, 1.22]),
  pelvisTurnScale: Object.freeze([0.84, 1.18]),
  liftScale: Object.freeze([0.86, 1.16]),
  turnPaceScale: Object.freeze([0.85, 1.16]),
});

/** Neutral walking manner used when no `manner` option is supplied. */
export const DEFAULT_WALK_MANNER = Object.freeze({
  active: false,
  seed: 0,
  age: 35,
  energy: 0.5,
  cadenceScale: 1,
  stepLengthScale: 1,
  paceScale: 1,
  armSwing: 0.18,
  armAsymmetry: 0,
  elbowCarry: 0,
  forearmRollRange: 0.16,
  wristLag: 0.08,
  trunkPitchBias: 0,
  headPitchBias: 0,
  headRollBias: 0,
  swayScale: 1,
  thoraxScale: 1,
  pelvisTurnScale: 1,
  liftScale: 1,
  turnPaceScale: 1,
});

/** Deterministic 32-bit hash of a numeric or string seed combined with a channel salt. */
function hashSeed(seed, salt) {
  let h = (2166136261 ^ salt) >>> 0;
  const text = typeof seed === 'string' ? seed : `n:${seed}`;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 2246822507) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 3266489909) >>> 0;
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}

/** Deterministic bipolar draw in [-1, +1] for `(seed, channel)`. */
function signedDraw(seed, channel) {
  return hashSeed(seed, Math.imul(channel + 1, 2654435761) >>> 0) * 2 - 1;
}

function clampRange(value, pair) {
  return clamp(value, pair[0], pair[1]);
}

/**
 * Resolves an optional `manner` specification (`{ seed, age, energy }`) into a validated,
 * frozen walking profile. Passing `null` or `undefined` returns `DEFAULT_WALK_MANNER`.
 *
 * @param {object|null|undefined} manner
 * @param {number|string} [manner.seed=0] - Deterministic character seed.
 * @param {number} [manner.age=35] - Age in years within [16, 90].
 * @param {number} [manner.energy=0.5] - Energy level in [0, 1].
 * @returns {Readonly<object>}
 */
export function resolveWalkManner(manner = null) {
  if (manner == null) return DEFAULT_WALK_MANNER;
  if (typeof manner !== 'object' || Array.isArray(manner)) {
    throw new TypeError('resolveWalkManner: expected an object { seed, age, energy } or null');
  }
  const seed = manner.seed ?? 0;
  if (typeof seed !== 'string' && !(typeof seed === 'number' && Number.isFinite(seed))) {
    throw new RangeError(`resolveWalkManner: seed must be a finite number or string (got ${String(seed)})`);
  }
  const age = manner.age ?? 35;
  if (typeof age !== 'number' || !Number.isFinite(age) || age < WALK_MANNER_LIMITS.age[0] || age > WALK_MANNER_LIMITS.age[1]) {
    throw new RangeError(`resolveWalkManner: age must be in [${WALK_MANNER_LIMITS.age[0]}, ${WALK_MANNER_LIMITS.age[1]}] (got ${age})`);
  }
  const energy = manner.energy ?? 0.5;
  if (typeof energy !== 'number' || !Number.isFinite(energy) || energy < WALK_MANNER_LIMITS.energy[0] || energy > WALK_MANNER_LIMITS.energy[1]) {
    throw new RangeError(`resolveWalkManner: energy must be in [0, 1] (got ${energy})`);
  }

  const L = WALK_MANNER_LIMITS;
  const ageOlder = Math.max(0, (age - 35) / 55);
  const ageYoung = Math.max(0, (35 - age) / 19);
  const energyBias = (energy - 0.5) * 2; // [-1, +1]

  const uCadence = signedDraw(seed, 1);
  const uStep = signedDraw(seed, 2);
  const uArm = signedDraw(seed, 3);
  const uAsym = signedDraw(seed, 4);
  const uTrunk = signedDraw(seed, 5);
  const uHeadP = signedDraw(seed, 6);
  const uHeadR = signedDraw(seed, 7);
  const uSway = signedDraw(seed, 8);
  const uThorax = signedDraw(seed, 9);
  const uElbow = signedDraw(seed, 10);
  const uRoll = signedDraw(seed, 11);
  const uLift = signedDraw(seed, 12);

  const cadenceScale = clampRange(1 + 0.065 * energyBias - 0.055 * ageOlder + 0.025 * ageYoung + 0.065 * uCadence, L.cadenceScale);
  const stepLengthScale = clampRange(1 + 0.055 * energyBias - 0.075 * ageOlder + 0.025 * ageYoung + 0.065 * uStep, L.stepLengthScale);
  const paceScale = clampRange(cadenceScale * stepLengthScale, L.paceScale);

  const armSwing = clampRange(0.18 + 0.040 * energyBias - 0.032 * ageOlder + 0.012 * ageYoung + 0.042 * uArm, L.armSwing);
  const armAsymmetry = clampRange(0.10 * uAsym, L.armAsymmetry);
  const elbowCarry = clampRange(0.025 * energyBias + 0.018 * ageOlder + 0.035 * uElbow, L.elbowCarry);
  const forearmRollRange = clampRange(0.16 + 0.035 * energyBias - 0.020 * ageOlder + 0.038 * uRoll, L.forearmRollRange);
  const wristLag = clampRange(0.08 + 0.020 * energyBias + 0.018 * uRoll, L.wristLag);

  const trunkPitchBias = clampRange(1.4 * DEG * ageOlder - 0.5 * DEG * energyBias + 1.3 * DEG * uTrunk, L.trunkPitchBias);
  const headPitchBias = clampRange(1.6 * DEG * ageOlder - 1.5 * DEG * energyBias + 2.4 * DEG * uHeadP, L.headPitchBias);
  const headRollBias = clampRange(2.1 * DEG * uHeadR, L.headRollBias);

  const swayScale = clampRange(1 + 0.08 * ageOlder - 0.03 * energyBias + 0.14 * uSway, L.swayScale);
  const thoraxScale = clampRange(1 + 0.07 * energyBias - 0.07 * ageOlder + 0.12 * uThorax, L.thoraxScale);
  const pelvisTurnScale = clampRange(1 + 0.05 * energyBias - 0.06 * ageOlder + 0.10 * uThorax, L.pelvisTurnScale);
  const liftScale = clampRange(1 + 0.04 * energyBias - 0.06 * ageOlder + 0.09 * uLift, L.liftScale);
  const turnPaceScale = clampRange(1 + 0.09 * energyBias - 0.09 * ageOlder + 0.05 * uCadence, L.turnPaceScale);

  return Object.freeze({
    active: true,
    seed,
    age,
    energy,
    cadenceScale,
    stepLengthScale,
    paceScale,
    armSwing,
    armAsymmetry,
    elbowCarry,
    forearmRollRange,
    wristLag,
    trunkPitchBias,
    headPitchBias,
    headRollBias,
    swayScale,
    thoraxScale,
    pelvisTurnScale,
    liftScale,
    turnPaceScale,
  });
}

/**
 * Adjusts a requested walking `pace` ('slow', 'usual', 'medium', 'fast' or m/s) by a resolved
 * manner profile while keeping the resulting speed inside safe natural walking limits.
 */
export function walkMannerPace(pace, profile = DEFAULT_WALK_MANNER) {
  if (!profile || !profile.active) return pace;
  const base = typeof pace === 'number' ? pace : WALK_PACES[pace];
  if (!Number.isFinite(base) || base <= 0) return pace;
  return clamp(base * profile.paceScale, 0.58, 1.72);
}
