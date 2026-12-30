import * as T from '../core/three.js';
import { glide, lerp } from '../core/math.js';
import { sweep } from './seating/forms.js';
import { sweepMooringLine } from './mooring_line.js';

// Local origin on the axis of the horn bar. Millimetres in the fair curves
// below keep the 18 mm line and its two levels of crossings easy to compare.
const radius = 0.009, stations = 6, letGo = 7.36;
const point = (x, y, z) => new T.Vector3(x, y, z).multiplyScalar(0.001);

function fitting(K, cleat, height) {
  const paint = K.mat('#204255', 0.55, 0.23), iron = K.mat('#47565e', 0.39, 0.64);
  const steel = K.mat('#98a7ad', 0.29, 0.68), rim = K.mat('#24333a', 0.63, 0.43);
  const box = (m, y, w, h, d) => K.roundedBox(cleat, m, 0, y, 0, w, h, d, { radius: 0.006 });
  box(paint, -height + 0.012, 0.286, 0.024, 0.216).name = 'deckFlange';
  K.cylOn(cleat, paint, 0, -height + 0.023, 0, 0.083, height - 0.143, 32, 0.069);
  K.cylOn(cleat, paint, 0, -0.153, 0, 0.072, 0.034, 32, 0.092);
  box(paint, -0.106, 0.32, 0.03, 0.16).name = 'capPlate';
  box(iron, -0.084, 0.278, 0.018, 0.105).name = 'cleatFoot';
  for (const s of [-1, 1]) {
    for (const z of [-1, 1]) {
      K.cylOn(cleat, iron, s * 0.111, -height + 0.024, z * 0.078, 0.013, 0.013, 6);
      K.cylOn(cleat, rim, s * 0.114, -0.075, z * 0.03, 0.010, 0.002, 16);
      K.cylOn(cleat, steel, s * 0.114, -0.073, z * 0.03, 0.007, 0.005, 6);
    }
    K.cylOn(cleat, iron, s * 0.06, -0.075, 0, 0.019, 0.075, 32).name = 'cleatPost';
  }
  const half = [[0.076, 0, 0], [0.098, 0.001, 0], [0.126, 0.005, 0], [0.174, 0.017, 0]];
  sweep(K, cleat, iron, [...half.map(([x, y]) => [-x, y, 0]).reverse(), ...half], {
    r: u => 0.02 - 0.005 * glide(0.22, 0.5, Math.abs(u - 0.5)), cap: 0.014, segments: 32,
  }).name = 'cleatHorns';
}

// Uniform cubic B-spline. A bend stays inside its supports, with continuous
// curvature even where the moving part meets the seated turns.
function fair(controls) {
  const path = [];
  for (let i = 0; i < controls.length - 1; i++) {
    const b = controls[i], c = controls[i + 1];
    const a = controls[i - 1] || b.clone().lerp(c, -1);
    const d = controls[i + 2] || c.clone().lerp(b, -1);
    for (let j = 0; j < stations; j++) {
      const t = j / stations, u = 1 - t;
      path.push(new T.Vector3().addScaledVector(a, u ** 3 / 6)
        .addScaledVector(b, (4 - 6 * t * t + 3 * t ** 3) / 6)
        .addScaledVector(c, (4 - 6 * u * u + 3 * u ** 3) / 6)
        .addScaledVector(d, t ** 3 / 6));
    }
  }
  path.push(controls.at(-1));
  return path;
}

// Straight part across the knuckles. As a turn runs home this shortens
// to the tangent at the post. The hand leaves before the rope can slide in.
function palm(c, at, axis, span = 78) {
  const index = (c.length + 2) * stations;
  for (let i = -2; i <= 2; i++) c.push(at.clone().addScaledVector(axis, 0.0005 * span * i));
  return index;
}

function turn(c, side, hand, angle, seat, sag, twist = 1) {
  const free = 1 - seat, width = (31 - (hand.z * 1000 + 31) * free) * twist;
  const axis = new T.Vector3(side * Math.cos(angle * free), Math.sin(angle * free), 0);
  const entry = point(side * 50, -34, -31).lerp(hand, free);
  const index = palm(c, entry, axis, 18 + 60 * free);
  const edge = c.at(-1), r = (side < 0 ? 27 : 31) + (side < 0 ? 20 : 24 * twist) * free;
  for (let i = 1; i <= 8; i++) {
    const a = i * Math.PI / 8, u = (1 - Math.cos(a)) / 2;
    const run = r * Math.sin(a);
    c.push(edge.clone().add(point(axis.x * run, axis.y * run * (1 - u) - sag * free * u, 2 * width * u)));
  }
  return index;
}

// A hanging span between supports at different heights. Solve the offset
// of the catenary from the endpoint rise. Tension is horizontal force
// per unit weight, in metres.
function span(a, b, tension) {
  const length = Math.hypot(b.x - a.x, b.z - a.z);
  const run = length / tension;
  const offset = Math.asinh((b.y - a.y) / (2 * tension * Math.sinh(run / 2))) - run / 2;
  return u => {
    const p = a.clone().lerp(b, u);
    p.y = a.y + tension * (Math.cosh(offset + u * run) - Math.cosh(offset));
    return p;
  };
}

// Ease the last two centimetres of lift as the line meets the bar.
function liftAbove(mm) {
  if (mm <= -20) return 0;
  return mm >= 20 ? mm : (mm + 20) ** 2 / 80;
}

function lineAt(t, draw = 0, haul = 0) {
  const base = glide(0.12, 1.96, t), reach = glide(0.18, 2.13, t);
  const drop = glide(1.72, 2.97, t), seat = glide(2.98, 4.4, t);
  const carry = glide(3.04, 4.97, t), lower = glide(4.78, 5.96, t);
  const lock = glide(5.98, 7.18, t), pull = glide(6.51, 7.16, t);
  const take = glide(4.13, 5.04, t), release = glide(letGo, 8, t);
  const c = [
    point(1680, 15, 532), point(865, -56, 299), point(270, -61, 126),
    point(20, -61, 53), point(-60, -61, 29),
  ];
  for (let i = 1; i <= 12; i++) {
    const a = i * Math.PI / 12;
    c.push(point(-60 - 29 * Math.sin(a), -61, 29 * Math.cos(a)));
  }
  c.push(point(0, -61, -29));
  for (let i = 0; i <= 10; i++) {
    const a = i * Math.PI / 10;
    const r = lerp(29 + 15 * Math.sin(a) + 5 * Math.sin(a / 2), 29, base);
    c.push(point(60 + r * Math.sin(a), -61 + (1 - base) * i, -r * Math.cos(a)));
  }
  c.push(point(32, -55 + 10 * (1 - base), 33 + 4 * (1 - base)));

  const right = point(-165 - 52 * reach - draw * 1000, 149 + 50 * reach - 211 * drop, -66 - 19 * reach);
  const gather = glide(2.69, 3.98, t);
  const left = point(118 + 36 * gather + 65 * carry, 220 - 32 * reach + 25 * gather - 20 * carry - 207 * lower,
    25 - 120 * carry);
  const roll = -0.34 - 0.03 * carry + 0.16 * glide(4.57, 5.65, t);
  const lift = liftAbove(right.y * 1000 - 42);
  c.push(point(21, -26, 35), point(26, 1 + 0.12 * lift, 34), point(30, 21 + 0.22 * lift, 29),
    point(17, 30 + 0.27 * lift, 22), point(-13, 30 + 0.36 * lift, 4), point(-43, 30 + 0.45 * lift, -14));
  const dip = -0.24 * drop;
  // After the fingers clear, the unsupported crown falls below the
  // wrist. Take the weight back onto the horn as the opening narrows.
  const fall = glide(2.93, 3.23, t) - glide(3.26, 3.87, t);
  const lowerRight = right.clone().add(point(0, -43 * fall, 0));
  const entry = lowerRight.clone().add(point(78 * Math.cos(dip), -78 * Math.sin(dip), 0));
  const crown = c.at(-1);
  c.push(crown.clone().lerp(entry, 0.22).add(point(0, -3, -7)).lerp(point(-49, 21, -28), seat),
    crown.clone().lerp(entry, 0.53).add(point(0, -7, -10)).lerp(point(-37, 2, -34), seat),
    crown.clone().lerp(entry, 0.8).add(point(0, -5, -5)).lerp(point(-21, -22, -32), seat));
  const first = turn(c, -1, lowerRight, dip, seat, 58 + 12 * drop);

  // Only the strand between the two hands passes above the bar. It comes
  // to rest against the first turn as the second hand lowers.
  const spill = glide(5.91, 6.21, t) - glide(6.24, 6.68, t);
  const lowerLeft = left.clone().add(point(0, -44 * spill, 0));
  const approach = lowerLeft.clone().add(point(-78 * Math.cos(roll), -78 * Math.sin(roll), 0));
  const loose = span(c.at(-1), approach, 0.29);
  c.push(loose(0.1).lerp(point(-45, -27, 34), seat),
    loose(0.2).lerp(point(-42, 8, 34), seat), loose(0.3).lerp(point(-38, 32, 31), seat));
  const across = span(c.at(-1), approach, 0.34);
  const lay = glide(4.44, 5.12, t);
  c.push(across(1 / 7).lerp(point(-25, 48, 17), lay), across(2 / 7).lerp(point(0, 48.8, 0), lay),
    across(3 / 7).lerp(point(25, 48, -17), lay), across(4 / 7).lerp(point(39, 32, -31), lay));
  const under = span(c.at(-1), approach, 0.32);
  c.push(under(1 / 3).lerp(point(37, 2, -34), lock), under(2 / 3).lerp(point(21, -22, -32), lock));
  const second = turn(c, 1, lowerLeft, roll, lock, 110 - 55 * carry + 16 * lower, carry);

  // The running end drapes over the bar below the crossing. Lift it from
  // the near side, pull back to lock, then let it fall clear of the hand.
  const edge = c.at(-1);
  const guide = point(64, 3 + 0.72 * liftAbove(edge.y * 1000 - 18), 34);
  c.push(edge.clone().lerp(guide, 0.34).lerp(point(52, -29, 34), lock),
    edge.clone().lerp(guide, 0.72).lerp(point(51, -11, 38), lock));
  c.push(guide, point(56, 24 + 0.36 * liftAbove(1000 * guide.y - 24), 26),
    point(42, 30, 13), point(13, 30, -5), point(-17, 30, -23));
  const drawBack = glide(5.56, 7.17, t);
  const tail = point(-100 - 37 * take - 90 * drawBack - 100 * pull - haul * 1000 + 120 * release,
    -50 + 115 * take + 14 * pull - 145 * release, -129 - 22 * take - 12 * pull);
  const axis = new T.Vector3(-0.65 - 0.35 * take + 0.46 * release, -0.8 + 0.97 * take - 1.04 * release,
    -0.11 - 0.16 * take).normalize();
  const start = tail.clone().addScaledVector(axis, -0.078);
  c.push(point(-39, 27 + 5 * take - 4 * release, -52));
  const running = span(c.at(-1), start, 0.31 + 0.31 * pull);
  c.push(running(1 / 3), running(2 / 3));
  const end = palm(c, tail, axis);
  const last = c.at(-1);
  c.push(last.clone().addScaledVector(axis, 0.052).add(point(0, -9, 0)),
    last.clone().addScaledVector(axis, 0.071).add(point(0, -89, 0)),
    last.clone().addScaledVector(axis, 0.071).add(point(0, -158, 0)));
  return { path: fair(c), first, second, end, roll, dip, right, left, release };
}

function mark(frame, key) {
  let length = 0;
  for (let j = 1; j <= frame[key]; j++) length += frame.path[j].distanceTo(frame.path[j - 1]);
  return length;
}

// Hold the same strand through the draw and the final pull. Solve against
// the swept chords (also the texture coordinate), independently on every seek.
const startMark = mark(lineAt(0), 'first'), lockMark = mark(lineAt(7.22), 'end');

function hold(frame, key, target, sample) {
  let offset = 0, slope = 1, error = target - mark(frame, key);
  for (let i = 0; i < 5 && Math.abs(error) > 1e-7; i++) {
    const step = error / slope;
    offset += step;
    frame = sample(offset);
    const next = target - mark(frame, key);
    slope = (error - next) / step;
    error = next;
  }
  return frame;
}

const draw = t => hold(lineAt(t), 'first', startMark, d => lineAt(t, d));
const released = lineAt(2.98).right.x - draw(2.98).right.x;

export function hitchPath(t) {
  if (t < 2.98) return draw(t);
  const frame = lineAt(t, released);
  if (t <= 6.7 || t >= 7.18) return frame;
  const target = lerp(mark(frame, 'end'), lockMark, glide(6.7, 6.9, t));
  return hold(frame, 'end', target, d => lineAt(t, released, d));
}

/** Raised two-post fitting and a single swept boat line in the same local frame. */
export function createCleatHitch(K, root, height, reach) {
  const cleat = K.anchor(root, 'boatCleat', 0, height, reach);
  fitting(K, cleat, height);
  const initial = hitchPath(0);
  const fall = 22, bend = 12, turn = 24, run = 48;
  const count = initial.path.length - 1 + fall + bend + turn + 2 * run;
  const points = Array.from({ length: count + 1 }, () => K.V());
  const tube = sweepMooringLine(K, cleat, radius, points);
  const line = tube.mesh;
  line.name = 'boatLine';
  line.material.map.repeat.x = 2.6;
  const anchors = { first: initial.first, second: initial.second,
    tail: initial.end, radius, points, lead: points[0], end: points.at(-1) };
  const lineLength = 4.65 + height;
  const wave = Array.from({ length: run + 1 }, (_, i) => {
    const a = Math.PI * i / run;
    return -Math.sin(2 * a) * Math.sin(a);
  });
  function foldLength(width, depth) {
    let length = 0;
    for (let i = 1; i <= run; i++) length += Math.hypot(width / run, depth * (wave[i] - wave[i - 1]));
    return length;
  }
  const relaxed = foldLength(1, 0.16);
  function fill({ path }, fixedWidth) {
    // Pay spare line out along the deck, maintaining the same total length.
    const tip = path.at(-1), floor = radius - height;
    let n = 0, length = 0;
    function append(p) {
      if (n) length += points[n - 1].distanceTo(p);
      points[n++].copy(p);
    }
    for (const p of path) append(p);
    // Gravity straightens the hanging part into a fixed touchdown. A
    // round flake takes up the balance without dragging the tip backwards.
    const foot = K.V(-0.344, floor + 0.092, -0.137);
    for (let i = 1; i <= fall; i++) {
      const u = i / fall;
      const p = tip.clone().lerp(foot, u * u * (3 - 2 * u));
      p.y = lerp(tip.y, foot.y, u);
      append(p);
    }
    for (let i = 1; i <= bend; i++) {
      const a = i * Math.PI / (2 * bend);
      append(K.V(foot.x - 0.092 * (1 - Math.cos(a)), floor + 0.092 * (1 - Math.sin(a)), foot.z));
    }
    const deck = points[n - 1], loopRadius = 0.094, endX = -0.51;
    const arc = 2 * loopRadius * turn * Math.sin(Math.PI / (2 * turn));
    // After the final pull friction holds the outside bend. The falling
    // line feeds a deeper S at the foot of the hanging part.
    const available = lineLength - length - arc + deck.x - endX;
    const out = fixedWidth ?? available / (1 + relaxed);
    let depth = 0.16 * out;
    if (fixedWidth != null) {
      let low = depth, high = 0.24;
      for (let i = 0; i < 26; i++) {
        depth = (low + high) / 2;
        if (foldLength(out, depth) < available - out) low = depth;
        else high = depth;
      }
    }
    for (let i = 1; i <= run; i++) append(K.V(deck.x - out * i / run, floor, deck.z + depth * wave[i]));
    for (let i = 1; i <= turn; i++) {
      const a = i * Math.PI / turn;
      append(K.V(deck.x - out - loopRadius * Math.sin(a), floor, deck.z + loopRadius * (1 - Math.cos(a))));
    }
    const back = points[n - 1];
    for (let i = 1; i <= run; i++) append(K.V(lerp(back.x, endX, i / run), floor, back.z));
    return out;
  }
  const restingWidth = fill(hitchPath(letGo));
  function update(frame) {
    fill(frame, frame.release ? restingWidth : undefined);
    tube.update();
  }
  update(initial);
  return { cleat, line, anchors, update };
}
