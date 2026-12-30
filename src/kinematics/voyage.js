/** Displacement craft, Y up, bow +Z. Time in seconds, metres and radians. */
import { clamp, ease, tau } from '../core/math.js';
import { buildMotionTable, G_ACCEL } from './vehicle_physics.js';

function positive(x, name) {
  if (!Number.isFinite(x) || x <= 0) throw new RangeError('Expected positive ' + name);
  return x;
}

// Fit a plane under the waterplane area. Sample at symmetric stations,
// tapering towards the ends. Short crests cancel under a long hull.
function waterplane(length, beam) {
  const points = [];
  let area = 0, xx = 0, zz = 0;
  for (let i = -4; i <= 4; i++) {
    const z = length * i / 10;
    const weight = 1 - 0.55 * (i / 4) ** 2;
    for (const side of [-1, 0, 1]) {
      const x = beam * 0.36 * Math.sqrt(weight) * side;
      points.push({ x, z, weight });
      area += weight;
      xx += x * x * weight;
      zz += z * z * weight;
    }
  }
  return function fit(height, pose, time) {
    const sn = Math.sin(pose.yaw), cs = Math.cos(pose.yaw);
    let h = 0, slopeX = 0, slopeZ = 0;
    for (const { x, z, weight } of points) {
      const lift = weight * height(pose.x + cs * x + sn * z, pose.z + cs * z - sn * x, time);
      h += lift;
      slopeX += x * lift;
      slopeZ += z * lift;
    }
    return [h / area, slopeX / xx, slopeZ / zz];
  };
}

/**
 * Plan in the common parent of a ship and sea. Set sea to a sea surface or
 * field. For a multi-ship scene call sea.userData.api.update(t) once per
 * frame, then call each voyage's apply(t). endX/endZ translate a route to
 * hit a chosen berth. No frame history is retained by the player.
 */
export function planVoyage(vessel, opts = {}) {
  const info = vessel?.userData?.info;
  const api = vessel?.userData?.api;
  const length = positive(info?.length, 'ship length');
  const beam = positive(info.beam, 'ship beam');
  const cruise = positive(opts.cruiseSpeed ?? info.cruiseSpeed, 'cruiseSpeed');
  const sea = opts.sea, field = sea?.userData?.api ?? sea;
  if (field && typeof field.heightAt !== 'function') throw new TypeError('Expected a sea field or sea surface');
  if (sea?.isObject3D && (sea.parent !== vessel.parent || sea.rotation.x || sea.rotation.z ||
      sea.scale.x !== 1 || sea.scale.y !== 1 || sea.scale.z !== 1)) {
    throw new RangeError('Ship and level, unscaled sea surface must share a parent');
  }
  const datum = opts.waterY ?? sea?.position?.y ?? vessel.position.y;
  const startX = opts.startX ?? vessel.position.x, startZ = opts.startZ ?? vessel.position.z;
  const startYaw = opts.startYaw ?? vessel.rotation.y;
  const curvature = opts.curvature ?? 0;
  if (![startX, startZ, startYaw, datum, opts.endX ?? 0, opts.endZ ?? 0].every(Number.isFinite) ||
      typeof curvature !== 'function' && !Number.isFinite(curvature)) throw new RangeError('Invalid voyage coordinates');

  const accel = positive(opts.acceleration ?? clamp(1.05 / Math.sqrt(length), 0.05, 0.46), 'acceleration');
  const ramp = Math.PI * cruise / (2 * accel);
  const segments = opts.segments ?? [
    { duration: 2, fromSpeed: 0 },
    { duration: ramp, fromSpeed: 0, toSpeed: cruise },
    { duration: opts.cruiseDuration ?? 20, fromSpeed: cruise },
    { duration: ramp * 1.14, fromSpeed: cruise, toSpeed: 0 },
    { duration: 5, fromSpeed: 0 },
  ];
  let prev, total = 0;
  if (!Array.isArray(segments) || !segments.length) throw new RangeError('Expected voyage segments');
  for (const segment of segments) {
    total += positive(segment.duration, 'segment duration');
    const from = segment.fromSpeed ?? 0, to = segment.toSpeed ?? from;
    if (![from, to].every(Number.isFinite) || Math.min(from, to) < 0 ||
        (prev != null && Math.abs(from - prev) > 1e-8)) throw new RangeError('Expected continuous nonnegative speeds');
    prev = to;
  }
  // The bare-hull turning radius grows with length and the yaw gain
  // drops at speed. Use the actual curvature for rudder, heel and wake.
  const maxCurve = 1 / Math.max(1.5 * length, cruise ** 2 / 0.52);
  function bounded(v) {
    if (!Number.isFinite(v)) throw new RangeError('Invalid voyage curvature');
    return clamp(v, -maxCurve, maxCurve);
  }
  const curve = typeof curvature === 'function' ? (s, t) => bounded(curvature(s, t)) : bounded(curvature);
  const route = buildMotionTable({ startX, startZ, startYaw, segments, curvature: curve,
    steerEaseSec: Math.max(2, 0.5 * length / cruise), hz: Math.min(60, 240000 / total) });
  const end = route.sample(total);
  const dx = (opts.endX ?? end.x) - end.x, dz = (opts.endZ ?? end.z) - end.z;
  const track = t => {
    if (!Number.isFinite(t)) throw new RangeError('Expected finite voyage time');
    const m = route.sample(t);
    m.x += dx;
    m.z += dz;
    return m;
  };
  const cs = Math.cos(sea?.rotation?.y ?? 0), sn = Math.sin(sea?.rotation?.y ?? 0);
  const height = (x, z, t) => {
    if (!field) return datum;
    x -= sea.position?.x ?? 0;
    z -= sea.position?.z ?? 0;
    return datum + field.heightAt(x * cs - z * sn, x * sn + z * cs, t);
  };
  const fit = waterplane(length, beam);
  const advance = positive(opts.advance ?? clamp(0.097 * beam, 0.5, 4.8), 'advance per revolution');
  function sample(t) {
    const m = track(t);
    let y = datum, xSlope = 0, zSlope = 0;
    if (field) {
      // A short causal average provides inertia without mutable integrator
      // state. The clock keeps running at anchor and in reverse seeks.
      y = 0;
      const lag = 0.13 * Math.sqrt(beam / G_ACCEL);
      for (let i = 0; i < 5; i++) {
        const at = t - i * lag, weight = (5 - i) / 15;
        const [h, a, b] = fit(height, i ? track(at) : m, at);
        y += weight * h;
        xSlope += weight * a;
        zSlope += weight * b;
      }
    }
    const froude = m.speed / Math.sqrt(G_ACCEL * length);
    const trim = 0.036 * clamp(froude ** 2) + 0.44 * m.accel / G_ACCEL;
    const heel = Math.atan(m.speed ** 2 * m.curvature / G_ACCEL);
    const pitch = clamp(-Math.atan(zSlope) - trim, -0.16, 0.16);
    const roll = clamp(Math.atan(xSlope) + heel, -0.23, 0.23);
    const rudder = -Math.atan(m.curvature * length * 0.77) * ease(0, 0.6, m.speed);
    return { ...m, y, roll, pitch, froude, propellerSpin: tau * m.s / advance, rudder };
  }
  const apply = t => {
    const m = sample(t);
    vessel.position.set(m.x, m.y, m.z);
    vessel.rotation.set(m.pitch, m.yaw, m.roll, 'YXZ');
    api?.setPropellerSpin?.(m.propellerSpin);
    api?.setRudder?.(m.rudder);
    api?.setRadar?.(t * tau * 0.34);
    return m;
  };
  vessel.userData.nxDynamic = true;
  return { sample, apply, track, height, length, beam, cruiseSpeed: cruise,
    duration: total, distance: end.s, segments: route.segments };
}
