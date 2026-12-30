/** Metres, +Z forward and +X driver's left. The root sits under the body centre. */
import { clamp, cosEase, lerp } from '../core/math.js';
import { ackermannAngles, planRoadVehicleMotion, VEHICLE_PHYSICS_DEFAULTS } from '../kinematics/vehicle_physics.js';
import { expose } from './common.js';
import { buildCoachwork, roadFinishes, buildRoadWheel } from './road_coachwork.js';

// Original bodies using Egea sedan, Transit L3 H2 and Clio V dimensional envelopes.
// Width excludes mirrors. Height excludes roof equipment. Each design uses one track for both axles.
function design(variant, kind, paint, length, width, height, wheelbase, frontOverhang, trackWidth, wheelRadius, tyreWidth) {
  const frontZ = length / 2 - frontOverhang;
  return Object.freeze({ variant, kind, paint, length, width, height, wheelbase, frontOverhang,
    trackWidth, wheelRadius, tyreWidth, frontZ, rearZ: frontZ - wheelbase });
}

export const ROAD_TRANSPORT = Object.freeze({
  istanbul_taxi: design('istanbul_taxi', 'parked_car', '#F4B52C', 4.532, 1.792, 1.497, 2.636, 0.893, 1.5425, 0.316, 0.205),
  dolmus: design('dolmus', 'delivery_van', '#62AEB8', 5.981, 2.059, 2.50, 3.750, 1.023, 1.74, 0.356, 0.235),
  city_hatch: design('city_hatch', 'parked_car', '#A33C30', 4.053, 1.798, 1.440, 2.583, 0.833, 1.51, 0.310, 0.195),
});

function finite(...values) {
  if (!values.every(Number.isFinite)) throw new RangeError('Road transport requires finite numbers');
}

export function createRoadTransport(K, parent, { variant = 'istanbul_taxi', x = 0, y = 0, z = 0, yaw = 0, paint, name = variant } = {}) {
  if (!Object.hasOwn(ROAD_TRANSPORT, variant)) throw new RangeError('Unknown road transport variant');
  const spec = ROAD_TRANSPORT[variant];
  finite(x, y, z, yaw);
  if (typeof name !== 'string' || !/^#[\da-f]{6}$/i.test(paint ?? spec.paint)) throw new TypeError('Expected a name and #RRGGBB paint');
  const root = K.dynamic(null, name, x, y, z);
  root.rotation.y = yaw;
  const materials = roadFinishes(K, paint ?? spec.paint);
  const suspension = K.dynamic(root, 'suspension', 0, spec.wheelRadius, 0);
  const body = K.anchor(suspension, 'coachwork', 0, -spec.wheelRadius, 0);
  const { door, steering, setDoor } = buildCoachwork(K, body, spec, materials);
  const wheels = {};
  for (const front of [true, false]) for (const side of [1, -1]) {
    const key = (front ? 'front' : 'rear') + (side > 0 ? 'Left' : 'Right');
    wheels[key] = buildRoadWheel(K, root, spec, materials, key, front, side);
  }
  const api = {
    setDoorOpen(value) { finite(value); setDoor(value); },
    setSuspension(pitch, roll, heave = 0) {
      finite(pitch, roll, heave);
      suspension.rotation.set(pitch, 0, roll);
      suspension.position.y = spec.wheelRadius + heave;
    },
    setSteer(angle) {
      finite(angle);
      const a = ackermannAngles(angle, spec.wheelbase, spec.trackWidth);
      wheels.frontLeft.pivot.rotation.y = a.left;
      wheels.frontRight.pivot.rotation.y = a.right;
      steering.rotation.z = -angle * 15;
    },
    setRoll(angle, individual = {}) {
      finite(angle, ...Object.values(individual));
      for (const [key, wheel] of Object.entries(wheels)) wheel.hub.rotation.x = individual[key] ?? angle;
    },
    setBrake(amount) {
      finite(amount);
      materials.brake.emissiveIntensity = 0.12 + 1.8 * clamp(amount);
    },
  };
  expose(root, api, { suspension, body, door, steering, wheels }, { ...spec, paint: paint ?? spec.paint });
  parent?.add(root);
  return root;
}

// The planner integrates the rear axle midpoint. For the front wheels accumulate
// hypotenuse lengths in the local frame, including lateral travel from yaw.
function wheelTravel(path, spec) {
  const { wheelRadius, trackWidth, wheelbase } = spec;
  const n = Math.ceil(path.duration * 240);
  const left = new Float64Array(n + 1), right = new Float64Array(n + 1);
  let from = path.at(0);
  const heading = from.yaw;
  for (let i = 1; i <= n; i++) {
    const to = path.at(path.duration * i / n);
    const dy = to.yaw - from.yaw, ds = to.s - from.s;
    const half = dy * trackWidth / 2;
    left[i] = left[i - 1] + Math.hypot(ds - half, dy * wheelbase);
    right[i] = right[i - 1] + Math.hypot(ds + half, dy * wheelbase);
    from = to;
  }
  return ({ t, s, yaw }) => {
    const index = t * n / path.duration, i = Math.min(n - 1, Math.floor(index));
    const half = (yaw - heading) * trackWidth / 2;
    return {
      frontLeft: lerp(left[i], left[i + 1], index - i) / wheelRadius,
      frontRight: lerp(right[i], right[i + 1], index - i) / wheelRadius,
      rearLeft: (s - half) / wheelRadius, rearRight: (s + half) / wheelRadius,
    };
  };
}

function itinerary(spec, opts) {
  const def = VEHICLE_PHYSICS_DEFAULTS[spec.kind];
  const { cruiseSpeed = def.cruiseSpeed, cruiseDuration = 2.5 } = opts;
  finite(cruiseSpeed, cruiseDuration);
  if (cruiseSpeed < 0 || cruiseDuration < 0) throw new RangeError('Negative speed or duration');
  const ramp = limit => Math.max(1, Math.PI * cruiseSpeed / (1.6 * limit));
  const segments = opts.segments ?? [
    { duration: 0.6, fromSpeed: 0, toSpeed: 0 },
    { duration: ramp(def.maxAccel), fromSpeed: 0, toSpeed: cruiseSpeed },
    ...(cruiseDuration ? [{ duration: cruiseDuration, fromSpeed: cruiseSpeed, toSpeed: cruiseSpeed }] : []),
    { duration: ramp(def.maxBrake), fromSpeed: cruiseSpeed, toSpeed: 0 },
    { duration: 1.5, fromSpeed: 0, toSpeed: 0 },
  ];
  if (!Array.isArray(segments) || !segments.length) throw new RangeError('Expected road trip segments');
  let speed = segments[0].fromSpeed ?? 0;
  const route = segments.map(({ duration, fromSpeed = speed, toSpeed = fromSpeed }) => {
    finite(duration, fromSpeed, toSpeed);
    if (duration < 0.0001 || fromSpeed !== speed || Math.min(fromSpeed, toSpeed) < 0) throw new RangeError('Invalid road trip segment');
    speed = toSpeed;
    return { duration, fromSpeed, toSpeed };
  });
  if (opts.boarding) {
    if (speed !== 0) throw new RangeError('Boarding requires a full stop');
    route.push({ duration: 3.2, fromSpeed: 0, toSpeed: 0 });
  }
  return route;
}

/** Curvature is signed inverse metres or (distance, seconds) => inverse metres.
 * Optional boarding appends a 3.2 s door cycle after the final stop.
 * Custom segments are contiguous {duration, fromSpeed?, toSpeed?} in SI units. */
export function planRoadTrip(vehicle, opts = {}) {
  const spec = vehicle?.userData?.info, api = vehicle?.userData?.api;
  if (!Object.hasOwn(ROAD_TRANSPORT, spec?.variant) || !api?.setBrake) throw new TypeError('Expected a road transport vehicle');
  const { startX = vehicle.position.x, startZ = vehicle.position.z, startYaw = vehicle.rotation.y,
    curvature = 0, boarding = false } = opts;
  const y = vehicle.position.y;
  finite(startX, y, startZ, startYaw);
  const checked = value => {
    finite(value);
    if (Math.abs(value) * spec.wheelbase > 0.65) throw new RangeError('Turn exceeds steering lock');
    return value;
  };
  const steering = typeof curvature === 'function' ? (s, t) => checked(curvature(s, t)) : checked(curvature);
  const segments = itinerary(spec, opts);
  const { rearZ, wheelbase, trackWidth, wheelRadius, kind } = spec;
  const path = planRoadVehicleMotion({ kind, wheelbase, trackWidth, wheelRadius, segments, curvature: steering,
    startX: startX + rearZ * Math.sin(startYaw), startZ: startZ + rearZ * Math.cos(startYaw), startYaw });
  const { duration } = path;
  const rolls = wheelTravel(path, spec);
  const sample = t => {
    finite(t);
    const state = path.at(t);
    const remaining = duration - state.t;
    const doorOpen = boarding ? cosEase(clamp(Math.min(remaining, 3.2 - remaining) / 0.85, 0, 1)) : 0;
    return { ...state, variant: spec.variant, y, x: state.x - rearZ * Math.sin(state.yaw),
      z: state.z - rearZ * Math.cos(state.yaw), wheelRolls: rolls(state), doorOpen,
      brake: clamp(-state.accel / 0.45, 0, 1) };
  };
  const apply = t => {
    const state = sample(t);
    vehicle.position.set(state.x, y, state.z);
    vehicle.rotation.set(0, state.yaw, 0);
    api.setSuspension(state.pitch, state.roll);
    api.setSteer(state.steer);
    api.setRoll(state.wheelRoll, state.wheelRolls);
    api.setBrake(state.brake);
    api.setDoorOpen(state.doorOpen);
    return state;
  };
  return { duration, sample, apply, at: sample, kind, category: 'road', spec };
}
