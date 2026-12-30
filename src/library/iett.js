/** City buses in metres, +Z forward, +X driver's left. The origin is at ground level. */
import { BufferGeometry, DynamicDrawUsage, Float32BufferAttribute } from '../core/three.js';
import { clamp, cosEase, lerp, pi, tau } from '../core/math.js';
import { ackermannAngles, planRoadVehicleMotion, VEHICLE_PHYSICS_DEFAULTS } from '../kinematics/vehicle_physics.js';
import { expose } from './common.js';
import { IETT_BUSES, buildBusBody } from './iett_coachwork.js';

export { IETT_BUSES };

const halfGap = 0.48;
const boardingTime = 3.2;

function finite(...values) {
  if (!values.every(Number.isFinite)) throw new RangeError('Bus controls require finite numbers');
}

// A pressed steel wheel, recessed on twin-tyre axles. Only the front knuckles steer.
function wheel(K, parent, spec, key, z, side, front) {
  const { wheelRadius: r, tyreWidth, trackWidth } = spec;
  const pivot = K.dynamic(parent, key + 'Knuckle', side * trackWidth / 2, r, z);
  const hub = K.dynamic(pivot, key + 'Wheel');
  const rubber = K.mat('#232426', 0.86), recess = K.mat('#101216', 0.72);
  const steel = K.mat('#b6bdc1', 0.38, 0.46), cap = K.mat('#747c82', 0.33, 0.48);
  const w = tyreWidth / 2, rim = r * 0.60;
  const profile = [[rim - 0.006, -w * 0.79], [rim + 0.018, -w * 0.97], [r * 0.82, -w],
    [r * 0.94, -w * 0.97], [r - 0.006, -w * 0.90], [r, -w * 0.79]];
  for (const a of [-0.5, 0, 0.5]) {
    profile.push([r, w * a - 0.005], [r - 0.01, w * a], [r, w * a + 0.005]);
  }
  for (let i = 5; i >= 0; i--) profile.push([profile[i][0], -profile[i][1]]);
  profile.push(profile[0]);
  const tyre = K.lathe(hub, rubber, profile, 0, 0, 0, 80);
  tyre.rotation.z = pi / 2;
  tyre.name = key + 'Tyre';
  const metal = K.group(hub);
  function disc(mat, offset, radius, depth, segments = 40) {
    const part = K.cyl(metal, mat, side * offset, 0, 0, radius, depth, segments);
    part.rotation.z = pi / 2;
    return part;
  }
  if (!front) {
    const twin = tyre.clone();
    twin.name = key + 'InnerTyre';
    twin.position.x = -side * (tyreWidth + 0.018);
    hub.add(twin);
    disc(recess, -tyreWidth - 0.018, rim, tyreWidth * 0.88);
  }
  const face = w * (front ? 0.87 : 0.09);
  const dish = [[rim, -w * 0.82], [rim, w * 0.89], [rim + 0.011, w * 0.93],
    [rim, w * 0.99], [rim * 0.94, w * 0.94], [rim * 0.88, face - 0.016],
    [rim * 0.78, face], [rim * 0.36, face], [rim * 0.36, -w * 0.82], [rim, -w * 0.82]];
  K.lathe(metal, steel, dish, 0, 0, 0, 48).rotation.z = -side * pi / 2;
  disc(cap, face * 0.5, rim * 0.39, w * 1.85);
  disc(steel, face * 0.5 + w * 0.94, rim * 0.31, 0.016);
  const count = spec.variant === 'midibus' ? 8 : 10;
  for (let i = 0; i < count; i++) {
    const a = tau * i / count;
    const vent = disc(recess, face, rim * 0.093, 0.005, 16);
    vent.position.y = rim * 0.69 * Math.sin(a);
    vent.position.z = rim * 0.69 * Math.cos(a);
    const nut = disc(cap, face + 0.012, 0.017, 0.032, 6);
    nut.position.y = rim * 0.49 * Math.sin(a + pi / count);
    nut.position.z = rim * 0.49 * Math.cos(a + pi / count);
  }
  K.bakeStaticGroup(metal);
  return { pivot, hub, tyre };
}

// A closed sleeve through the joint. Corresponding points of the two end frames
// define a line for each pleat to follow, so the inside folds compress in a bend.
function buildBellows(K, body, spec) {
  const rings = [], index = [], uv = [];
  const folds = 14, corners = 4, arcSteps = 4, count = corners * (arcSteps + 1);
  function ring(t, inset) {
    const radius = 0.135 - inset;
    const points = [];
    for (let corner = 0; corner < corners; corner++) {
      const cx = (corner === 1 || corner === 2 ? -1 : 1) * (spec.width / 2 - 0.135);
      const cy = corner < 2 ? 2.90 - 0.135 : 0.225 + 0.135;
      for (let j = 0; j <= arcSteps; j++) {
        const a = (corner + j / arcSteps) * pi / 2;
        points.push([cx + radius * Math.cos(a), cy + radius * Math.sin(a)]);
        uv.push(t, (points.length - 1) / count);
      }
    }
    rings.push({ t, points });
  }
  for (let i = 0; i <= 2 * folds; i++) ring(i / (2 * folds), i % 2 ? 0.074 : 0.018);
  ring(1, 0.11);
  ring(0, 0.11);
  for (let j = 0; j < rings.length; j++) {
    const u = j * count, v = (j + 1) % rings.length * count;
    for (let i = 0; i < count; i++) {
      const k = (i + 1) % count;
      index.push(u + i, v + i, u + k, u + k, v + i, v + k);
    }
  }
  const geometry = new BufferGeometry();
  const pos = new Float32BufferAttribute(rings.length * count * 3, 3).setUsage(DynamicDrawUsage);
  geometry.setAttribute('position', pos);
  geometry.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  geometry.setIndex(index);
  const mesh = K.solid(K.mesh(body, geometry, K.mat('#494a4b', 0.81, 0.02, { flatShading: true }), 0, 0, spec.hingeZ));
  mesh.name = 'bellows';
  Object.assign(mesh.userData, { nxDynamicVertices: true, nxNoBake: true });
  let lastAngle;
  function bend(angle) {
    if (angle === lastAngle) return;
    // Bury the cuffs 6 mm into the coach ends to keep the seams covered.
    const c = Math.cos(angle), s = Math.sin(angle), end = halfGap + 0.006;
    let i = 0;
    for (const { t, points } of rings) {
      for (const [x, y] of points) {
        pos.setXYZ(i++, lerp(x, x * c - end * s, t), y, lerp(end, -x * s - end * c, t));
      }
    }
    pos.needsUpdate = true;
    geometry.computeVertexNormals();
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    lastAngle = angle;
  }
  bend(0);
  return { mesh, bend };
}

// Full-width, square-ended bodies meet on the inside of a sufficiently tight turn.
function checkBend(spec, angle) {
  finite(angle);
  const max = spec.hingeZ == null ? 0 : 2 * Math.atan(halfGap / (spec.width / 2)) - 0.02;
  if (Math.abs(angle) > max) throw new RangeError('Turn exceeds bus articulation limit');
}

export function createIETTBus(K, parent, opts = {}) {
  const { variant = 'solo', x = 0, y = 0, z = 0, yaw = 0, name = variant, paint } = opts;
  if (!Object.hasOwn(IETT_BUSES, variant)) throw new RangeError('Unknown bus variant');
  const spec = IETT_BUSES[variant];
  finite(x, y, z, yaw);
  if (typeof name !== 'string' || (paint != null && !/^#[\da-f]{6}$/i.test(paint))) {
    throw new TypeError('Expected a name and #RRGGBB paint');
  }
  const root = K.dynamic(null, name, x, y, z);
  root.rotation.y = yaw;
  const { frontZ, rearZ, hingeZ, trailerAxleZ, trackWidth, wheelRadius, wheelbase } = spec;
  const suspension = K.dynamic(root, 'suspension', 0, wheelRadius, 0);
  const body = K.anchor(suspension, 'coachwork', 0, -wheelRadius, 0);
  const front = K.anchor(body, 'front');
  // The body and running gear turn at the same pin. Only the body pitches and rolls.
  const hinge = hingeZ == null ? null : K.dynamic(body, 'hinge', 0, 0, hingeZ);
  const rear = hinge ? K.anchor(hinge, 'rear', 0, 0, -hingeZ) : front;
  const bogie = hinge ? K.dynamic(root, 'trailerPivot', 0, 0, hingeZ) : null;
  const flex = hinge ? buildBellows(K, body, spec) : null;
  const { doors, setDoors, setBrake, steering } = buildBusBody(K, front, rear, spec, opts);
  const wheels = {}, axles = {};
  function axle(parent, key, z) {
    const beam = K.cyl(parent, K.mat('#24272b', 0.69, 0.14), 0, 0.242, z, 0.058, trackWidth, 16);
    beam.name = key + 'Axle';
    beam.rotation.z = pi / 2;
    axles[key] = beam;
    for (const side of [-1, 1]) {
      const id = key + (side === 1 ? 'Left' : 'Right');
      wheels[id] = wheel(K, parent, spec, id, z, side, key === 'front');
    }
  }
  axle(root, 'front', frontZ);
  axle(root, 'rear', rearZ);
  if (bogie) axle(K.group(bogie, 0, 0, -hingeZ), 'trailer', trailerAxleZ);
  const api = {
    setDoors(value) { finite(value); setDoors(clamp(value)); },
    setBrake(value) { finite(value); setBrake(clamp(value)); },
    setSuspension(pitch, roll, heave = 0) {
      finite(pitch, roll, heave);
      suspension.rotation.set(pitch, 0, roll);
      suspension.position.y = wheelRadius + heave;
    },
    setSteer(angle) {
      finite(angle);
      const a = ackermannAngles(angle, wheelbase, trackWidth);
      wheels.frontLeft.pivot.rotation.y = a.left;
      wheels.frontRight.pivot.rotation.y = a.right;
      steering.rotation.z = -angle * 18;
    },
    setRoll(angle, individual = {}) {
      finite(angle, ...Object.values(individual));
      for (const [key, part] of Object.entries(wheels)) part.hub.rotation.x = individual[key] ?? angle;
    },
    setArticulation(angle) {
      checkBend(spec, angle);
      if (!hinge) return;
      hinge.rotation.y = bogie.rotation.y = angle;
      flex.bend(angle);
    },
  };
  expose(root, api, { suspension, body, front, rear, hinge, bellows: flex?.mesh, wheels, axles, steering, doors },
    { ...spec, kind: 'city_bus', paint: paint ?? spec.paint, route: opts.route ?? spec.route,
      destination: opts.destination ?? spec.destination, fleet: opts.fleet ?? spec.fleet });
  parent?.add(root);
  return root;
}

// Accumulate wheel distances at the road planner's integration rate. The path
// describes the axle behind the driver, including on the three-axle bus.
function runningGear(path, spec) {
  const { trackWidth, wheelRadius, wheelbase, hingeZ, rearZ, trailerAxleZ } = spec;
  const n = Math.max(2, Math.ceil(path.duration * 240));
  const left = new Float64Array(n + 1), right = new Float64Array(n + 1);
  const bend = hingeZ == null ? null : new Float64Array(n + 1);
  const trailer = bend && new Float64Array(n + 1);
  const offset = bend && rearZ - hingeZ, drawbar = bend && hingeZ - trailerAxleZ;
  let from = path.at(0);
  const startYaw = from.yaw;
  for (let i = 1; i <= n; i++) {
    const to = path.at(i * path.duration / n);
    const ds = to.s - from.s, dyaw = to.yaw - from.yaw;
    const half = dyaw * trackWidth / 2;
    left[i] = left[i - 1] + Math.hypot(ds - half, dyaw * wheelbase);
    right[i] = right[i - 1] + Math.hypot(ds + half, dyaw * wheelbase);
    if (bend) {
      // Altafini's off-axle hitch model, with angle = trailer yaw - tractor yaw.
      // Resolve the pin displacement along and across the trailer at mid-step.
      const side = -offset * dyaw;
      const turn = a => (side * Math.cos(a) - ds * Math.sin(a)) / drawbar - dyaw;
      const a = bend[i - 1], mid = a + turn(a) / 2;
      bend[i] = a + turn(mid);
      checkBend(spec, bend[i]);
      trailer[i] = trailer[i - 1] + ds * Math.cos(mid) + side * Math.sin(mid);
    }
    from = to;
  }
  return ({ t, s, yaw }) => {
    const f = n * t / path.duration, i = Math.min(n - 1, Math.floor(f));
    const read = data => lerp(data[i], data[i + 1], f - i);
    const half = (yaw - startYaw) * trackWidth / 2;
    const wheelRolls = {
      frontLeft: read(left) / wheelRadius, frontRight: read(right) / wheelRadius,
      rearLeft: (s - half) / wheelRadius, rearRight: (s + half) / wheelRadius,
    };
    const articulation = bend ? read(bend) : 0;
    if (bend) {
      const travel = read(trailer), delta = (yaw - startYaw + articulation) * trackWidth / 2;
      wheelRolls.trailerLeft = (travel - delta) / wheelRadius;
      wheelRolls.trailerRight = (travel + delta) / wheelRadius;
    }
    return { wheelRolls, articulation, trailerYaw: yaw + articulation };
  };
}

function busSegments(opts) {
  const def = VEHICLE_PHYSICS_DEFAULTS.city_bus;
  const { cruiseSpeed = def.cruiseSpeed, cruiseDuration = 2.5 } = opts;
  finite(cruiseSpeed, cruiseDuration);
  if (cruiseSpeed < 0 || cruiseDuration < 0) throw new RangeError('Negative speed or duration');
  const ramp = limit => Math.max(1, pi * cruiseSpeed / (1.6 * limit));
  const segments = opts.segments ?? [
    { duration: 0.6 },
    { duration: ramp(def.maxAccel), toSpeed: cruiseSpeed },
    ...(cruiseDuration ? [{ duration: cruiseDuration }] : []),
    { duration: ramp(def.maxBrake), toSpeed: 0 },
    { duration: 1.5 },
  ];
  if (!Array.isArray(segments) || !segments.length) throw new RangeError('Expected bus trip segments');
  let speed = segments[0].fromSpeed ?? 0;
  const route = segments.map(({ duration, fromSpeed = speed, toSpeed = fromSpeed }) => {
    finite(duration, fromSpeed, toSpeed);
    if (duration < 0.0001 || fromSpeed !== speed || Math.min(fromSpeed, toSpeed) < 0) {
      throw new RangeError('Invalid bus trip segment');
    }
    speed = toSpeed;
    return { duration, fromSpeed, toSpeed };
  });
  if (opts.boarding) {
    if (speed !== 0) throw new RangeError('Boarding requires a full stop');
    route.push({ duration: boardingTime, fromSpeed: 0, toSpeed: 0 });
  }
  return route;
}

/** Curvature in inverse metres or (distance, seconds) => curvature.
 * Optional boarding appends a door cycle at the final stop. */
export function planBusTrip(bus, opts = {}) {
  const spec = bus?.userData?.info, api = bus?.userData?.api;
  if (!Object.hasOwn(IETT_BUSES, spec?.variant) || !api?.setDoors) throw new TypeError('Expected an İETT bus');
  const { startX = bus.position.x, startZ = bus.position.z, startYaw = bus.rotation.y,
    curvature = 0, boarding = false } = opts;
  const y = bus.position.y;
  finite(startX, y, startZ, startYaw);
  const { kind, wheelbase, wheelRadius, trackWidth, rearZ } = spec;
  const checked = value => {
    finite(value);
    if (Math.abs(value) * wheelbase > 0.65) throw new RangeError('Turn exceeds steering lock');
    return value;
  };
  const path = planRoadVehicleMotion({
    kind, wheelbase, wheelRadius, trackWidth, segments: busSegments(opts),
    startX: startX + rearZ * Math.sin(startYaw), startZ: startZ + rearZ * Math.cos(startYaw), startYaw,
    curvature: typeof curvature === 'function' ? (s, t) => checked(curvature(s, t)) : checked(curvature),
  });
  const { duration } = path;
  const gear = runningGear(path, spec);
  function sample(t) {
    finite(t);
    const state = path.at(t);
    const remaining = duration - state.t;
    const doorOpen = boarding && state.speed === 0
      ? cosEase(Math.min(remaining, boardingTime - remaining) / 0.85) : 0;
    return {
      ...state, ...gear(state), variant: spec.variant, y, x: state.x - rearZ * Math.sin(state.yaw),
      z: state.z - rearZ * Math.cos(state.yaw), doorOpen, brake: clamp(-state.accel / 0.45),
    };
  }
  function apply(t) {
    const state = sample(t);
    bus.position.set(state.x, y, state.z);
    bus.rotation.set(0, state.yaw, 0);
    api.setSuspension(state.pitch, state.roll);
    api.setSteer(state.steer);
    api.setRoll(state.wheelRoll, state.wheelRolls);
    api.setArticulation(state.articulation);
    api.setBrake(state.brake);
    api.setDoors(state.doorOpen);
    return state;
  }
  return { duration, sample, at: sample, apply, kind, category: 'road', spec };
}
