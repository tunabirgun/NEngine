import { clamp, glide, hash01, lerp } from '../core/math.js';
import { blendPose, clonePose } from './figures.js';
import { evalIdleProfile, IDLE_PRESETS } from './idle_engine.js';
import { withIdle } from './motions.js';

// Alternate asymmetric holds. Jitter the dwell and amplitude without moving either shoe.
function supportSide(time, interval, period, seed) {
  const cycles = period ? Math.max(1, Math.round(period / (2 * interval))) : 0;
  const span = cycles ? period / (2 * cycles) : interval;
  const phase = time / span + hash01(seed, 2401);
  const index = Math.floor(phase);
  const slot = cycles ? ((index % (2 * cycles)) + 2 * cycles) % (2 * cycles) : index;
  const next = cycles ? (slot + 1) % (2 * cycles) : slot + 1;
  const side = slot % 2 === 0 ? 1 : -1;
  const amount = .55 + .45 * hash01(seed, 2411 + slot);
  const target = .55 + .45 * hash01(seed, 2411 + next);
  const start = .36 + .22 * hash01(seed, 2501 + slot);
  const duration = Math.min(.39, 1.75 / span);
  return side * lerp(amount, -target, glide(start, start + duration, phase - index));
}

/** Whether something else keeps a hand of the pose in its place. */
function isHeld(pose, profile, i) {
  const hand = pose.hands[i];
  return Boolean(pose.wristLocked || profile.wristLocked || hand.grip || hand.gripAnchor || hand.hold || hand.quat ||
    hand.floor != null || pose.gripTargets?.some(g => g?.hand === i));
}

/**
 * Shift a standing figure between supports while retaining the base foot targets.
 * Time, dwell and optional departure.at are in seconds. departure.foot identifies
 * the first swinging foot (0 right, 1 left). The caller supplies the walk start
 * pose as base for a seamless handoff. Reserve hands with freeHands: [false, true].
 */
export function poseStandingIdle(figure, base, t, options = {}) {
  const { preset = 'standing_relaxed_shift', seed = figure.name, dwell = 12,
    loopPeriod = null, departure, freeHands } = options;
  if (!Object.hasOwn(IDLE_PRESETS, preset) || IDLE_PRESETS[preset].posture === 'seated') {
    throw new RangeError('Expected a standing or shared idle preset');
  }
  if (!Number.isFinite(t) || !Number.isFinite(dwell) || dwell < 2 ||
      (loopPeriod != null && (!Number.isFinite(loopPeriod) || loopPeriod <= 0))) {
    throw new RangeError('Invalid standing idle time, dwell or loop period');
  }
  if (departure && (loopPeriod || !Number.isFinite(departure.at) || ![0, 1].includes(departure.foot))) {
    throw new RangeError('Departure requires a non-looping time and a lead foot');
  }

  if (departure && t >= departure.at) return clonePose(base);
  const time = loopPeriod ? ((t % loopPeriod) + loopPeriod) % loopPeriod : t;
  const profile = evalIdleProfile(preset, time, { ...options, seed, scale: figure.scale });
  const pose = withIdle(base, profile);
  const amp = clamp(options.amp ?? 1, 0, 1);
  const side = supportSide(time, dwell / profile.persona.weightShiftAmp, loopPeriod, seed);
  const untilStep = departure ? departure.at - t : Infinity;
  const prepare = glide(-1.05, -.38, -untilStep);
  const load = amp * lerp(side, departure?.foot === 0 ? 1 : -1, prepare);
  const lateral = .043 * load + profile.weightShift * .31;
  const forward = .006 * profile.slow + .022 * prepare * amp;
  const roll = .041 * load;
  pose.hips.dx = base.hips.dx + lateral * figure.scale;
  pose.hips.dz += forward * figure.scale;
  // Knees stay nearly straight. Only a hand that has to stay where it is needs a little more bend, as reach
  // in reserve when the loaded shoulder rises.
  const held = [0, 1].some((i) => freeHands?.[i] === false || isHeld(pose, profile, i));
  pose.hips.dy -= ((held ? .009 : .003) * amp + (held ? .005 : .004) * load * load + .013 * prepare * amp) * figure.scale;
  pose.hips.roll += roll;
  pose.spine.roll -= .80 * roll;
  pose.spine.pitch += .05 * prepare * amp;
  if (pose.spineDistribution) {
    pose.spineDistribution.thoracic.roll -= .80 * roll;
    pose.spineDistribution.thoracic.pitch += .05 * prepare * amp;
  }
  pose.head.roll -= .20 * roll;

  // Let only unoccupied arms follow the centre of the body.
  const sn = Math.sin(pose.root.yaw);
  const cs = Math.cos(pose.root.yaw);
  for (let i = 0; i < 2; i++) {
    const hand = pose.hands[i];
    if (freeHands?.[i] === false || isHeld(pose, profile, i)) continue;
    const reach = forward + (i ? 1 : -1) * .021 * load;
    hand.pos[0] += figure.scale * (lateral * cs + reach * sn);
    hand.pos[1] += pose.hips.dy - base.hips.dy + profile.shoulderBreath + .012 * amp * figure.scale;
    hand.pos[2] += figure.scale * (reach * cs - lateral * sn);
  }
  if (untilStep >= .38) return pose;
  const weight = glide(0, .38, untilStep);
  const release = blendPose(base, pose, weight);
  // Only blend the channels this layer owns. Preserve contact and grip metadata.
  for (let i = 0; i < 2; i++) pose.hands[i].pos = release.hands[i].pos;
  pose.hips = release.hips;
  pose.spine = release.spine;
  pose.head = release.head;
  pose.spineDistribution = release.spineDistribution;
  pose.chestLift = release.chestLift;
  pose.shoulderBreath = lerp(base.shoulderBreath ?? 0, pose.shoulderBreath, weight);
  return pose;
}
