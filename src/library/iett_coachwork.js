/** City buses in metres, +Z forward, +X driver's left. Both halves use the same rest frame. */
import { clamp, lerp, pi } from '../core/math.js';
import { curve, loft, shell, sweep } from './seating/forms.js';
import { roadFinishes } from './road_coachwork.js';
import { busEnds, busInterior, busLabels, roofEquipment } from './iett_fittings.js';

// Dimensional envelopes from the 2018 Karsan ATAK and Conecto / Conecto G
// technical sheets. Each model uses an estimated common track and pivot setback.
function design(variant, length, width, height, overhang, wheelbase, trackWidth, wheelRadius, tyreWidth,
  paint, route, destination, fleet) {
  const frontZ = length / 2 - overhang, rearZ = frontZ - wheelbase;
  return Object.freeze({ variant, length, width, height, frontZ, rearZ, wheelbase, trackWidth,
    wheelRadius, tyreWidth, paint, route, destination, fleet,
    ...(variant === 'articulated' && { hingeZ: rearZ - 1.84, trailerAxleZ: rearZ - 5.99 }) });
}

export const IETT_BUSES = Object.freeze({
  midibus: design('midibus', 8.154, 2.436, 3.07, 1.955, 4.58, 2.04, .391, .225, '#FBC62B', '48N', 'TAKSİM', 'A-948'),
  solo: design('solo', 12.134, 2.55, 3.12, 2.818, 5.9, 2.08, .478, .275, '#FFCA26', '15F', 'KADIKÖY', 'M4002'),
  articulated: design('articulated', 18.124, 2.55, 3.12, 2.818, 5.9, 2.08, .478, .275, '#FFC315', '30D', 'YENİKAPI', 'M4705'),
});

// A common mould line for the return of the windscreen, side windows, wheel
// openings and roof skirt. The front has a deeper crown and more rake than the tail.
function mould(spec) {
  const compact = spec.variant === 'midibus', bend = spec.variant === 'articulated';
  const half = spec.width / 2, end = spec.length / 2;
  const belt = compact ? 1.127 : 1.207, sill = .225, eave = 2.665;
  const width = y => half - .014 - .039 * clamp((.57 - y) / .345) ** 3
    - .013 * clamp((y - 1.02) / .19) ** 2 - .022 * clamp((y - 1.72) / 1.05) ** 2;
  const setback = (s, x, y) => {
    const top = clamp((y - 1.19) / 1.49), skirt = clamp((.65 - y) / .425);
    const curve = s > 0 ? (compact ? .123 : .102) : .060;
    return .037 + curve * x * x + (s > 0 ? .102 : .028) * top * top + .021 * skirt * skirt;
  };
  const corner = s => s > 0 ? .405 : .316;
  // t in [-1,1] measures distance around the end, including both corner radii.
  const face = (s, t, y, offset = 0) => {
    const a = Math.abs(t), w = width(y), shoulder = w - .225;
    const f = clamp((a - .75) * 4) * pi / 2;
    const x = shoulder * Math.min(1, a / .75) + .225 * Math.sin(f);
    const d = lerp(setback(s, x, y), corner(s), 1 - Math.cos(f));
    return [Math.sign(t) * (x + offset * Math.sin(f)), y, s * (end - d + offset * Math.cos(f))];
  };
  return { compact, bend, half, end, belt, sill, eave, width, setback, corner, face };
}

function canopy(c, p, from, to, nose, tail) {
  const { K, m, face, width, eave } = c;
  const levels = [[eave - .006, 0], [eave + .014, 0], [2.730, .006], [2.779, .025],
    [2.821, .062], [2.853, .121], [2.874, .213], [2.895, .45], [2.90, .708]];
  const rows = levels.map(([y, inset]) => {
    const rim = [], w = width(eave) + .011;
    for (const s of [1, -1]) {
      const rounded = s > 0 ? nose : tail;
      const z = s > 0 ? to : from;
      for (let i = -16; i <= 16; i++) {
        const [x,, f] = face(s, s * i / 16, eave);
        rim.push([x * (w - inset) / width(eave), y,
          rounded ? f + s * (.012 - inset) : z]);
      }
    }
    return rim;
  });
  const n = rows.length - 1, count = rows[0].length;
  loft(K, p, m.roof, (u, v) => rows[Math.round(u * n)][Math.round(v * count)], { nu: n, nv: count }).name = 'crownedRoof';
  for (const side of [-1, 1]) {
    K.box(p, m.dark, side * (width(eave) + .007), eave - .006, (from + to) / 2, .018, .023, to - from);
  }
  roofEquipment(c, p, from, to, nose, tail);
}

// A separate well lining reaches in to the floor. The painted skin and lip
// follow the same arch, leaving the volume below it clear for the steered tyre.
function arch(c, p, side, z) {
  const { K, m, spec, width, belt, sill, radius } = c;
  const r = spec.wheelRadius;
  const boundary = u => [z - radius * Math.cos(pi * u), r + radius * Math.sin(pi * u)];
  shell(K, p, m.paint, (u, v) => {
    const [a, h] = boundary(u), y = lerp(h, belt, v);
    return [side * (width(y) + .0025 * (1 - v) ** 2), y, a];
  }, { nu: 28, nv: 7, thickness: .023 }).name = 'bodyPanel';
  shell(K, p, m.well, (u, v) => {
    const [a, h] = boundary(u);
    return [side * lerp(width(h) - .016, .525, v), h, a];
  }, { nu: 28, nv: 1, thickness: .023 }).name = 'wheelArch';
  shell(K, p, m.well, (u, v) => {
    const [a, h] = boundary(u);
    return [side * .538, lerp(sill, h, v), a];
  }, { nu: 28, nv: 1, thickness: .019 });
  const lip = [[z - radius, sill + .014], ...Array.from({ length: 29 }, (_, i) => boundary(i / 28)),
    [z + radius, sill + .014]];
  sweep(K, p, m.dark, lip.map(([a,y]) => [side * (width(y) + .01), y, a]),
    { r: .018, segments: 8, up: [1,0,0] });
  for (const a of [z - radius, z + radius]) {
    K.box(p, m.well, side * .846, (r + sill) / 2, a, .608, r - sill, .027);
  }
}

function flank(c, p, side, from, to, axles) {
  const { K, m, belt, sill, eave, width, radius, compact } = c;
  const strip = (material, a, b, bottom, top, offset, thickness, nv) =>
    shell(K, p, material, (u, v) => {
      const y = lerp(bottom, top, v);
      return [side * (width(y) + offset), y, lerp(a, b, u)];
    }, { nu: 1, nv, thickness });
  const skirt = (a, b) => {
    if (b - a < .001) return;
    strip(m.paint, a, b, sill, belt, 0, .024, 12).name = 'bodyPanel';
    strip(m.dark, a, b, sill, sill + .048, .006, .018, 2);
    strip(m.seal, a, b, .366, .382, .011, .008, 1);
    const bays = Math.ceil((b - a) / 1.56);
    for (let i = 1; i < bays; i++) {
      const z = lerp(a, b, i / bays);
      strip(m.seam, z - .004, z + .004, .385, belt - .108, .012, .004, 8);
    }
    if (b - a > .24) {
      K.egg(p, m.amber, side * (width(.49) + .015), .49, b - .144, .014, .024, .056, 10);
    }
  };
  let start = from;
  for (const z of axles) if (z > from && z < to) {
    skirt(start, z - radius);
    arch(c, p, side, z);
    start = z + radius;
  }
  skirt(start, to);
  strip(m.seal, from, to, belt - .018, belt + .061, 0, .034, 2);
  strip(m.glass, from, to, belt + .047, 2.535, -.002, .015, 8).name = 'sideGlazing';
  strip(m.seal, from, to, 2.51, eave, 0, .024, 3);
  // Tilt-open ventilators sit inside the bonded window band.
  const n = Math.max(1, Math.round((to - from) / (compact ? 1.355 : 1.57)));
  for (let i = 0; i <= n; i++) {
    const z = lerp(from, to, i / n), edge = i === 0 || i === n;
    const a = Math.max(from, z - .044), b = Math.min(to, z + .044);
    strip(m.seal, a, b, belt + .035, 2.526, .001, .026, 6);
    if (!edge) strip(m.dark, z - .008, z + .008, belt + .046, 2.52, .017, .009, 6);
    if (i < n && !(i % 2) && to - from > .91) {
      const span = (to - from) / n;
      strip(m.seal, b, z + span - .044, 2.225, 2.269, .004, .025, 1);
      K.box(p, m.alloy, side * (width(2.25) + .021), 2.248, z + span / 2, .011, .017, .16);
    }
  }
  c.labels.side(p, side, from, to);
  if (side > 0 && from < -c.end + .4) {
    // The high radiator intake sits on the engine side, opposite the exit.
    const a = from + .093, b = a + (compact ? .645 : 1.271);
    strip(m.seal, a, b, .51, .995, .016, .014, 2);
    for (let i = 0; i < 9; i++) {
      const y = .538 + .052 * i;
      strip(m.dark, a + .018, b - .018, y, y + .023, .025, .018, 1);
    }
  }
}

function doorway(c, p, z, span) {
  const { K, m, pivots, half, eave } = c;
  const x = -half + .039, w = span / 2, h = 2.119;
  K.box(p, m.seal, x + .035, 2.55, z, .135, 2 * (eave - 2.55), span);
  K.box(p, m.dark, x + .187, .27, z, .46, .105, span);
  K.box(p, m.alloy, x, .315, z, .105, .021, span);
  K.box(p, m.rail, x + .025, .327, z, .041, .005, span);
  for (const s of [-1, 1]) {
    K.box(p, m.seal, x + .033, 1.38, z + s * (w - .022), .139, 2.16, .054);
    const leaf = K.dynamic(p, 'passengerDoor' + (pivots.length + 1), x, 0, z + s * w / 2);
    pivots.push({ leaf, sign: s, reach: w / 2 - .058, x, z: leaf.position.z });
    const edge = w / 2 - .043;
    K.box(leaf, m.glass, 0, 1.375, 0, .025, h - .106, w - .069);
    for (const d of [-1,1]) K.box(leaf, m.seal, 0, 1.38, d * edge, .068, h, .076);
    for (const y of [.388, 2.372]) K.box(leaf, m.seal, 0, y, 0, .069, .135, w - .016);
    K.box(leaf, m.alloy, -.036, .396, 0, .007, .042, w - .044);
    K.box(leaf, m.dark, 0, 1.066, 0, .044, .052, w - .088);
    // The bowed handrail rotates with the leaf, visible behind the smoked pane.
    sweep(K, leaf, m.rail, curve([[.025, 1.50, s * edge], [.067, 1.494, s * edge * .62],
      [.068, 1.43, -s * edge * .34], [.062, 1.32, -s * edge * .89], [.024, 1.22, -s * edge]], 10),
      { r: .015, segments: 8 });
  }
}

function section(c, parent, nose, tail, axles, stops) {
  const { K, spec, end, corner, m, half } = c;
  const p = K.group(parent);
  const min = tail ? -end : spec.hingeZ + .48, max = nose ? end : spec.hingeZ - .48;
  const from = min + (tail ? corner(-1) : 0), to = max - (nose ? corner(1) : 0);
  canopy(c, p, from, to, nose, tail);
  flank(c, p, 1, from, to, axles);
  let next = to;
  for (const [z, span] of stops) {
    flank(c, p, -1, z + span / 2, next, axles);
    doorway(c, p, z, span);
    next = z - span / 2;
  }
  flank(c, p, -1, from, next, axles);
  busInterior(c, p, from, to, axles, stops, nose, tail);
  if (nose) busEnds(c, p, 1);
  if (tail) busEnds(c, p, -1);
  if (c.bend) {
    const z = nose ? min + .022 : max - .022;
    K.roundedBox(p, m.dark, 0, 1.535, z, 2 * half - .045, 2.61, .044, { radius: .018, segments: 2 });
  }
  K.bakeStaticGroup(p);
  p.traverse(o => {
    if (!o.isMesh) return;
    if (o.material === m.brake) o.name = 'brakeLamp';
    else if (o.material === m.paint) o.name = 'bodyPanel';
    else if (o.material.name) o.name = o.material.name;
  });
}

export function buildBusBody(K, front, rear, spec, opts = {}) {
  const m = roadFinishes(K, opts.paint ?? spec.paint);
  m.glass.opacity = .79;
  m.roof = K.mat('#F2F1E7', .35, .15);
  m.seal = K.mat('#11181E', .34, .17);
  m.seam = K.mat('#80682B', .48);
  m.rail = K.mat('#FFB90D', .36, .17);
  m.fabric = K.mat('#234064', .86);
  const pivots = [];
  const c = { K, m, spec, ...mould(spec), radius: spec.wheelRadius + .101, pivots };
  c.labels = busLabels(c, opts);
  const { compact, bend, end } = c;
  const stops = compact ? [[end - .925, .89], [-1.051, 1.20]] :
    [[end - 1.277, 1.32], [spec.frontZ - 3.38, 1.32]];
  const last = [-end + 1.657, 1.32];
  if (!compact && !bend) stops.push(last);
  section(c, front, true, !bend, [spec.rearZ, spec.frontZ], stops);
  if (bend) section(c, rear, false, true, [spec.trailerAxleZ], [[spec.hingeZ - 1.81, 1.32], last]);
  const doors = pivots.map(({ leaf }) => leaf);
  function setDoors(value) {
    const a = clamp(value) * pi / 2;
    for (const { leaf, sign, reach, x, z } of pivots) {
      leaf.rotation.y = -sign * a;
      leaf.position.x = x + reach * Math.sin(a);
      leaf.position.z = z + sign * reach * (1 - Math.cos(a));
    }
  }
  function setBrake(value) { m.brake.emissiveIntensity = .12 + 1.8 * clamp(value); }
  return { doors, setDoors, setBrake, steering: c.steering };
}
