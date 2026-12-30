import { clamp, glide, lerp } from '../core/math.js';
import { BEVERAGE_PRESETS, vesselVolumeAtHeight } from '../kinematics/fluid_dynamics.js';
import { minJerkDeriv } from '../kinematics/springs.js';
import { sliceVessel, volumeUnder } from '../library/vessels/liquid.js';

const profiles = new WeakMap();
const STEPS = 256;
const REPEAT = 0.34;
const FLOW = 0.08;
export const DRINK_DURATION = 5.6;

// Tabulate the inverse of the brim-volume curve once. The slosh convolution
// needs hundreds of historical poses per sample, including earlier sips.
export function drinkProfile(profile) {
  const { yMin, yMax, rBottom, rTop } = profile;
  const cached = profiles.get(profile);
  if (cached && cached.yMin === yMin && cached.yMax === yMax &&
      cached.rBottom === rBottom && cached.rTop === rTop && cached.inner === profile.inner) return cached;
  const capacityMl = profile.inner && profile.capacityMl || 1e6 * vesselVolumeAtHeight(profile, yMax);
  const slices = sliceVessel(profile.inner ?? [[rBottom, yMin], [rTop, yMax]], 0);
  // A flared glass drains when its wall is horizontal. A narrow neck
  // traps liquid until inverted, beyond this action's upright range.
  const limit = rTop < rBottom ? 1.45 :
    Math.min(Math.PI / 2 - 1e-5, Math.atan2(yMax - yMin, rTop - rBottom));
  function heldAt(angle) {
    return volumeUnder(slices, yMax - rTop * Math.tan(angle), angle) / slices.capacity;
  }
  const table = Float64Array.from({ length: STEPS + 1 }, (_, i) => heldAt(i * limit / STEPS));
  function brim(fill) {
    let lo = 0, hi = STEPS;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (table[mid] > fill) lo = mid;
      else hi = mid;
    }
    return (lo + clamp((table[lo] - fill) / Math.max(1e-12, table[lo] - table[hi]))) * limit / STEPS;
  }
  const result = { yMin, yMax, rBottom, rTop, inner: profile.inner, capacityMl, slices, brim, heldAt, limit };
  profiles.set(profile, result);
  return result;
}

function finite(value, name) {
  if (!Number.isFinite(value)) throw new RangeError(name + ' must be finite');
  return value;
}

/** Each additional drink repeats the lip, swallow and return arc while keeping the grip. */
export function sipPlan(profile, options) {
  const { sips, sipMl, sipCount, volumeMl, initialMl } = options;
  const key = options.fluid ?? options.fluidVisual?.fluid ?? options.fluidVisual?.slices?.fluid;
  const beverage = Object.hasOwn(BEVERAGE_PRESETS, key) ? BEVERAGE_PRESETS[key] : null;
  // Unspecified drinks and fractional single sips keep the original gesture.
  if ((!beverage || options.sipAmount != null) &&
      [sips, sipMl, sipCount, volumeMl, initialMl].every(v => v == null)) return null;
  const { capacityMl, brim, heldAt, limit: maxAngle } = drinkProfile(profile);
  const fill = options.fillStart ?? options.fill;
  const initial = fill == null ? options.fluidVisual?.initialVolumeMl ?? 0.72 * capacityMl : fill * capacityMl;
  const start = clamp(finite(volumeMl ?? initialMl ?? initial, 'volumeMl'), 0, capacityMl);
  const amounts = Array.isArray(sips) ? sips : Array.isArray(sipMl) ? sipMl : null;
  const count = amounts?.length ?? sips ?? sipCount ?? 1;
  if (!Number.isInteger(count) || count < 1 || count > 256) throw new RangeError('Expected 1 to 256 sips');
  const limit = clamp(finite(options.maxTilt ?? maxAngle, 'maxTilt'), 0, maxAngle);
  const reserve = limit === maxAngle && profile.rTop >= profile.rBottom ? 0 : heldAt(limit) * capacityMl;
  const volumes = [start];
  const defaultMl = options.sipAmount != null ? options.sipAmount * capacityMl :
    beverage?.sipMl ?? 0.08 * capacityMl;
  for (let i = 0; i < count; i++) {
    const amount = finite(amounts ? amounts[i] : sipMl ?? defaultMl, 'sipMl');
    if (amount < 0) throw new RangeError('sipMl cannot be negative');
    const prev = volumes[i];
    volumes.push(Math.min(prev, Math.max(reserve, prev - amount)));
  }
  // Stretch only the sealed-lip interval. An authored list keeps its beats.
  const width = beverage && !amounts && options.sipAmount == null ? beverage.sipSeconds / DRINK_DURATION : FLOW;
  const extra = width - FLOW;
  const repeat = REPEAT + extra;
  const span = 1 + REPEAT * (count - 1) + count * extra;
  function sample(progress) {
    const beat = clamp(progress) * span;
    const index = clamp(Math.floor((beat - 0.49) / repeat), 0, count - 1);
    const clock = beat - index * repeat;
    const local = clock - extra * clamp((clock - 0.54) / width);
    const returning = index + 1 < count && local > 0.75;
    const u = returning ? 1.50 - local : local;
    const fraction = clamp(glide(0.54, 0.62, u));
    const volume = lerp(volumes[index], volumes[index + 1], fraction);
    const fill = volume / capacityMl;
    const contact = glide(0.49, 0.54, u) * (1 - glide(0.62, 0.67, u));
    const tilt = volumes[index] > volumes[index + 1] ? Math.min(limit, brim(fill)) * contact : 0;
    const flowing = fraction > 0 && fraction < 1 && volumes[index] > volumes[index + 1];
    const rate = flowing ? (volumes[index] - volumes[index + 1]) * minJerkDeriv((u - 0.54) / FLOW) * span / width : 0;
    return { u, index, returning, volume, fill, contact, tilt, flowing, rate };
  }
  return { count, start, capacityMl, span, sample, brim };
}
