import { clamp, lerp, pi, tau } from '../core/math.js';
import { emit, loft, profileX } from './arch/geometry.js';
import { gripAnchor } from './common.js';
import { tagAnchors } from './anchors.js';
import { dressSurface } from './ferry_surfaces.js';
import { createFlag } from './flags.js';

export const sides = [-1, 1];
export const sample = (n, fn) => Array.from({ length: n + 1 }, (_, i) => fn(i / n, i));

export function finishes(K) {
  const paint = (name, color, roughness = 0.39, metalness = 0.12, extra) =>
    K.mat(color, roughness, metalness, { name: 'ferry.' + name, ...extra });
  return {
    ivory: paint('ivory', '#F7F4E9'), steel: paint('steel', '#B9C5C6', 0.27, 0.71),
    bronze: paint('bronze', '#B88945', 0.33, 0.66), rail: paint('rail', '#DDDCD0'),
    black: paint('coal', '#192125', 0.48), oxide: paint('oxide', '#71352E', 0.68),
    rubber: paint('rubber', '#2E3130', 0.8, 0), green: paint('boot', '#236054'),
    ochre: paint('ochre', '#EBA12D'), vermilion: paint('buoy', '#EE4E24'),
    turquoise: paint('turquoise', '#008C93'),
    glass: paint('glazing', '#274253', 0.15, 0.26),
    port: paint('port', '#FD3423', 0.18, 0.05, { emissive: 0xc31306 }),
    starboard: paint('starboard', '#15CB77', 0.18, 0.05, { emissive: 0x06a849 }),
    light: paint('masthead', '#FFFBDA', 0.19, 0.05, { emissive: 0xffdd92 }),
    wood: K.m.mahogany, deck: K.m.pine,
  };
}

// Sections are horizontal, from the keel up. Use the same stations for paint,
// fenders and deck edges so the stripes meet even on the flared shoulders.
export function courses(c, levels, stations) {
  const { K, g } = c;
  const rings = levels.map(([, , y, aft, fore, width]) => {
    const half = stations.map(t => {
      const z = lerp(aft, fore, (t + 1) / 2);
      return [width(t), typeof y === 'function' ? y(t) : y, z];
    });
    return [...half, ...half.toReversed().map(([x, h, z]) => [-x, h, z])];
  });
  for (let i = 1; i < rings.length; i++) {
    const [name, material] = levels[i];
    const mesh=emit(K, g, material, loft([rings[i - 1], rings[i]]), { name, crease: 0.82 });
    if(material===c.m.deck)dressSurface(mesh);
  }
}

export function railing(c, points, height = 1.03, metal = c.m.rail, cap = c.m.wood) {
  const { K, g } = c;
  for (const [x, y, z] of points) K.cylOn(g, metal, x, y, z, 0.026, height, 7);
  for (const h of [0.32, 0.64, 1]) {
    const line = points.map(([x, y, z]) => [x, y + h * height, z]);
    const [mat, r] = h === 1 ? [cap, 0.036] : [metal, 0.015];
    if (line.length === 2) K.rod(g, mat, ...line, r, 8);
    else K.pipe(g, mat, line, r, 7, false, line.length * 2);
  }
}

// Four reflective bands across a torus. Its hole stays open at grazing angles.
export function lifeRing({ K, g, m }, x, y, z, yaw = pi / 2) {
  const ring = K.ring(g, m.vermilion, x, y, z, 0.315, 0.068, 24, 7);
  ring.name = 'lifering';
  ring.rotation.set(0, yaw, 0);
  for (let i = 0; i < 4; i++) {
    const a = pi * (0.25 + i / 2);
    const h = 0.315 * Math.cos(a);
    const band = K.cyl(g, m.ivory, x + h * Math.cos(yaw), y + 0.315 * Math.sin(a), z - h * Math.sin(yaw), 0.071, 0.104, 9);
    band.rotation.set(0, yaw, a, 'YXZ');
  }
}

export function bench({ K, g, m, anchors }, x, y, z, facing, length = 2.6) {
  for (const sign of sides) {
    const end = z + sign * (length / 2 - 0.18);
    for (const offset of sides) K.cylOn(g, m.rail, x + offset * 0.16, y, end, 0.035, 0.427, 7);
    K.box(g, m.rail, x, y + 0.39, end, 0.49, 0.06, 0.07);
    K.rod(g, m.rail, [x - facing * 0.224, y + 0.39, end], [x - facing * 0.294, y + 0.91, end], 0.028);
  }
  for (let i = 0; i < 4; i++)
    K.box(g, m.wood, x + (i - 1.5) * 0.116, y + 0.44, z, 0.105, 0.04, length).name = 'benchSlat';
  for (let i = 0; i < 3; i++)
    K.box(g, m.wood, x - facing * (0.213 + i * 0.017), y + 0.586 + i * 0.131, z, 0.04, 0.112, length).rotation.z = facing * 0.134;
  const seat = K.anchor(g, g.name + '.bench' + anchors.seats.length, x, y + 0.46, z);
  seat.rotation.y = facing * pi / 2;
  anchors.seats.push(seat);
}

export function lightPair({ K, g, m, anchors }, x, y, z) {
  for (const sign of sides) {
    const key = sign === 1 ? 'starboard' : 'port';
    const mount = K.anchor(g, g.name + '.' + key + 'Light', sign * x, y, z);
    anchors[key + 'Light'] = mount;
    K.box(mount, m.black, -sign * 0.075, 0, 0, 0.09, 0.22, 0.29);
    K.cyl(mount, m[key], 0, 0, 0, 0.083, 0.145, 12).name = key + 'Lens';
    for (const dir of sides) K.cyl(mount, m.black, 0, dir * 0.088, 0, 0.099, 0.033, 12);
  }
}

// Turn about the raked staff so the whole sleeve stays on it at every yaw.
export function ensign(c, y, z, size) {
  const { K, g, m, anchors, spec } = c;
  const top = [0, y + 2.65 * size, z - 0.48 * size];
  K.rod(g, m.steel, [0, y, z], top, 0.028 * size);
  K.egg(g, m.bronze, ...top, 0.059 * size);
  const flag = K.dynamic(g, g.name + '.flag', ...top);
  flag.rotation.x = -Math.atan2(0.48, 2.65);
  anchors.flag = flag;
  c.ensign = createFlag(K, flag, {
    name: g.name + '.ensign', variant: 'turkish', seed: spec.label, wind: spec.cruiseSpeed,
    width: 1.5 * size, height: size, y: -1.07 * size, yaw: pi / 2,
  });
}

/** Opposed leaves swing inboard on the two end posts. */
export function landing({ K, g, m, gates, anchors }, sign, x, y, z, width) {
  const side = sign === 1 ? 'starboard' : 'port';
  const step = K.anchor(g, g.name + '.' + side + 'Landing', sign * x, y, z);
  anchors[side + 'Landing'] = step;
  K.box(g, m.steel, sign * (x - 0.18), y - 0.019, z, 0.53, 0.038, width + 0.1).name = 'sill';
  tagAnchors(g, { rest: { node: step, at: [0, 0, 0], y: [0, 1, 0], z: [sign, 0, 0],
    name: side + 'Landing', kind: 'foot', width, depth: 0.48 } });
  const span = width / 2;
  for (const end of sides) {
    const post = [sign * x, y, z + end * span];
    K.cylOn(g, m.steel, ...post, 0.048, 1.09, 9);
    const handle = gripAnchor(K, g, g.name + '.' + side + 'Grab' + end, sign * x, y + 0.86, post[2]);
    tagAnchors(g, { grips: { node: handle, at: [0, 0, 0], y: [0, 1, 0], z: [sign, 0, 0], radius: 0.048,
      length: 0.31, hands: 1, handPose: 'handle_grip', role: 'support', name: side + end } });
    const panel = K.dynamic(g, g.name + '.' + side + 'Gate' + end, ...post);
    gates.push({ side, panel, direction: sign * end });
    for (const h of [0.14, 1.01]) K.cyl(panel, m.rail, 0, h, 0, 0.062, 0.093, 10);
    for (const h of [0.14, 0.43, 0.72, 1.01])
      K.box(panel, h > 1 ? m.ochre : m.rail, 0, h, -end * span / 2, 0.06, 0.053, span - 0.008);
    for (const u of sample(Math.ceil(span / 0.65), t => t))
      K.box(panel, m.rail, 0, 0.574, -end * lerp(0.035, span - 0.035, u), 0.056, 0.94, 0.054);
  }
}

// Blade sections twist from the boss to a swept tip. The shafts counter-rotate.
export function propulsion({ K, g, m, anchors, spec, taxi }) {
  const { length, beam, draft } = spec;
  const radius = draft * 0.354, y = -0.597 * draft, z = -length * (taxi ? 0.388 : 0.427);
  const stock = z - 0.99 * draft;
  for (const sign of sides) {
    const x = sign * beam * 0.191;
    K.rod(g, m.black, [x, y, z], [x, y + draft * 0.32, -0.292 * length], radius * 0.154, 10);
    K.rod(g, m.steel, [x, y, z + 0.43 * radius], [0.69 * x, 0, z + 1.03 * radius], radius * 0.09, 8);
    const screw = K.dynamic(g, g.name + '.propeller' + sign, x, y, z);
    anchors.propellers.push(screw);
    K.cyl(screw, m.bronze, 0, 0, 0, 0.19 * radius, radius * 0.64, 14, 0.14 * radius).rotation.x = -pi / 2;
    for (let i = 0; i < 4; i++) {
      const sections = [[0.1, 0.085, 0], [0.42, 0.195, 0.035], [0.73, 0.236, 0.11], [0.89, 0.167, 0.17], [0.97, 0.045, 0.195]];
      const blade = loft(sections.map(([r, w, offset]) => Array.from({ length: 10 }, (_, j) => {
        const a = tau * j / 10, pitch = sign * (0.86 - 0.59 * r);
        const u = w * Math.cos(a), v = 0.032 * Math.sin(a);
        return [radius * (sign * offset + u * Math.cos(pitch) - v * Math.sin(pitch)), r * radius,
          radius * (u * Math.sin(pitch) + v * Math.cos(pitch))];
      })));
      emit(K, screw, m.bronze, blade, { name: 'screwBlade' }).rotation.z = i * pi / 2;
    }
    const rudder = K.dynamic(g, g.name + '.rudder' + sign, x, 0, stock);
    anchors.rudders.push(rudder);
    K.cyl(rudder, m.black, 0, -0.235 * draft, 0, 0.057 * draft, 0.88 * draft, 12);
    const fin = [[0.1, -0.12], [0.12, -0.78], [-0.18, -0.91], [-0.35, -0.76], [-0.32, -0.13]];
    emit(K, rudder, m.black, profileX(fin.map(([u, v]) => [u * draft, v * draft]), draft * 0.086), { name: 'rudderBlade' });
  }
}

export function finite(value, field) {
  if (!Number.isFinite(value)) throw new RangeError('createIstanbulFerry: ' + field + ' must be finite');
  return value;
}

export function controls({ anchors, gates, ensign }) {
  return {
    setPropellerSpin(rad) {
      finite(rad, 'propellerSpin');
      anchors.propellerPort.rotation.z = rad;
      anchors.propellerStarboard.rotation.z = -rad;
    },
    setRudder(rad) {
      const angle = clamp(finite(rad, 'rudder'), -0.61, 0.61);
      for (const rudder of anchors.rudders) rudder.rotation.y = angle;
    },
    setGate(fraction, side = 'both') {
      if (!['both', 'port', 'starboard'].includes(side)) throw new RangeError('setGate: invalid side');
      const open = clamp(finite(fraction, 'gate'));
      for (const gate of gates) {
        if (side === 'both' || gate.side === side) gate.panel.rotation.y = gate.direction * open * pi / 2;
      }
    },
    setRadar(rad) { anchors.radar.rotation.y = finite(rad, 'radar'); },
    setFlagYaw(rad) { anchors.flag.rotation.y = finite(rad, 'flagYaw'); },
    setFlagTime(t, wind) { ensign.userData.api.update(t, { wind }); },
  };
}
