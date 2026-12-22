/**
 * NEngine Kinematics — Leaf, Sash, Slider, Wing and Button Dynamics
 *
 * How operable parts of a building move, from their mass and from the hand, spring or friction
 * that acts on them. A `plan*` function does all the work once and returns a frozen plan; the
 * matching `eval*` reads it at any time `t` in seconds, in any order, without allocating.
 *
 *   planLeafSwing    evalLeaf        a person opens or closes a hinged leaf, lid or casement
 *   planSlide        evalLeaf        a person moves a sliding leaf, sash, drawer or curtain
 *   planCloserSwing  evalLeaf        a door closer or spring hinge shuts the leaf on its own
 *   planRelease      evalLeaf        the hand lets go and friction, then a stop, ends the motion
 *   planRevolve      evalLeaf        a revolving door is walked round, then coasts
 *   planDoorAction   evalDoorAction  handle turn, unlatching, swing and handle return on one clock
 *   planPress        evalPress       buttons, rockers and toggles with a snap-over point
 *   auditLeafMotion                  checks any sampled motion against the measured limits
 *
 * Speed follows smoothstep ramps between constant stretches, so a leaf starts and stops with
 * zero speed and zero acceleration. A ramp lasts as long as the hand force needs to bring the
 * inertia up to speed: a bronze leaf takes seconds, a cupboard door a quarter of one. Angles are
 * radians, slides metres, moments newton metres. `T` in comments is a duration.
 */

const PI = Math.PI;
const GRAVITY = 9.80665; // m/s^2
const DEG = PI / 180;

/** Citations for the timing table, to be passed as `sources` wherever its rows are resolved. */
export const OPERATION_SOURCES = Object.freeze({
  FILM1941: 'I Want to Be a Secretary (1941), educational film, door actions timed frame by frame',
  FILM1951: 'Social Courtesy (1951), educational film, door action timed frame by frame',
  FILM1952: 'Office Courtesy (1952), educational film, door action timed frame by frame',
  FILMSTOCK: 'Licensed stock footage of handles, casements, curtains and lift buttons, timed frame by frame',
  ADA404: 'US Access Board (2010), ADA Standards, section 404.2 (door hardware, force and closing speed)',
  KALLIO2016: 'Kalliomaki, P. et al. (2016), Airflow patterns through single hinged and sliding doors',
  CHANG2007: 'Chang, S. K. & Drury, C. G. (2007), Task demands and human capabilities in door use',
  APEM: 'APEM, lift push-button data sheet (force, travel and actuation)',
  MOTIONEST: 'Working value placed between measured door, drawer and window actions',
});

const time = (value, lo, hi, basis, src) => Object.freeze({ value, lo, hi, basis, src });

/**
 * Recommended real durations in seconds, with their spread. `swingOpen` covers 85 to 90 degrees,
 * `pullOpen` about 60, `drawer` 0.3 m, `slideDoor` one leaf width, `closerSweep` 90 to 12 degrees.
 */
export const OPERATION_TIMES = Object.freeze({
  handleTurn: time(0.5, 0.4, 0.75, 'rec', 'FILMSTOCK'),
  handleTurnCareful: time(1.3, 1.1, 1.5, 'rec', 'FILMSTOCK'),
  knobTurn: time(0.6, 0.45, 0.8, 'assumed', 'MOTIONEST'),
  unlatchLag: time(0.15, 0.1, 0.2, 'rec', 'FILM1951'),
  swingOpen: time(1.5, 1.37, 1.7, 'rec', 'FILM1941'),
  pullOpen: time(1.2, 1, 1.5, 'rec', 'FILM1951'),
  handleReturn: time(0.6, 0.4, 0.9, 'rec', 'FILMSTOCK'),
  passThrough: time(1.2, 0.8, 1.6, 'rec', 'FILM1952'),
  closeBrisk: time(1, 0.8, 1.2, 'rec', 'FILM1952'),
  closeTrailing: time(2.5, 2, 3, 'rec', 'FILM1941'),
  pushEntry: time(3.5, 3, 4, 'rec', 'FILM1952'),
  pullExit: time(4.3, 3.8, 4.8, 'rec', 'FILM1941'),
  closerSweep: time(5.5, 5, 8, 'spec', 'ADA404'),
  springClose: time(1.8, 1.5, 3, 'spec', 'ADA404'),
  slideDoor: time(1.1, 0.8, 1.5, 'assumed', 'MOTIONEST'),
  cabinetDoor: time(0.7, 0.5, 0.9, 'assumed', 'MOTIONEST'),
  drawer: time(0.8, 0.6, 1, 'assumed', 'MOTIONEST'),
  sashLift: time(1.5, 1, 2, 'assumed', 'MOTIONEST'),
  casementLatch: time(3.5, 2, 4, 'rec', 'FILMSTOCK'),
  casementSwing: time(1.6, 1.2, 2, 'rec', 'FILMSTOCK'),
  curtainSweep: time(1.9, 1.45, 2.4, 'rec', 'FILMSTOCK'),
  halfTurn: time(3.6, 3, 5, 'assumed', 'MOTIONEST'),
  press: time(0.15, 0.1, 0.2, 'assumed', 'MOTIONEST'),
  pressHold: time(0.6, 0.3, 1, 'rec', 'FILMSTOCK'),
  pressRelease: time(0.25, 0.2, 0.3, 'rec', 'FILMSTOCK'),
});

/** Measured speeds and the limits an audit holds a hand-driven leaf to. */
export const LEAF_LIMITS = Object.freeze({
  measuredPeak: Object.freeze([65 * DEG, 100 * DEG]), // rad/s, room doors opened by hand
  maxSpeed: 130 * DEG, // rad/s
  maxAcceleration: 500 * DEG, // rad/s^2
  maxHandleSpeed: 180 * DEG, // rad/s
  maxSlideSpeed: 1.6, // m/s
  maxSlideAcceleration: 14, // m/s^2
  handleShare: 0.9, // of the release angle, before the leaf may leave its latch
  closerSeconds: 5, // least time from 90 to 12 degrees under a closer
  springSeconds: 1.5, // least time from 70 degrees to shut on a spring hinge
});

// Working values behind the plans; none is a measurement of its own.
const HAND = Object.freeze({
  speed: 1.15, // m/s at the handle; gives 65-100 deg/s on room doors, as filmed
  force: 45, // N for one relaxed hand
  strong: 120, // N for two hands and body weight on a heavy leaf
  maxAngular: 100 * DEG, // rad/s on leaves at least half a metre wide
  maxAngularSmall: 200 * DEG,
});

// Largest speed and acceleration of a leaf: measured for room doors, and for anything the hand
// holds closer to its hinge than 0.45 m, the angles that the same hand speed gives.
const angularLimits = (arm) => (arm && arm < 0.45
  ? [LEAF_LIMITS.maxSlideSpeed / arm, LEAF_LIMITS.maxSlideAcceleration / arm]
  : [LEAF_LIMITS.maxSpeed, LEAF_LIMITS.maxAcceleration]);

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const jerkless = (u) => u * u * u * (10 - 15 * u + 6 * u * u);
const jerklessRate = (u) => 30 * u * u * (1 - u) * (1 - u);

function positive(value, label, fn) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw new RangeError(`${fn}: ${label} must be finite and positive (got ${value})`);
  return value;
}

function finite(value, label, fn) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new RangeError(`${fn}: ${label} must be finite (got ${value})`);
  return value;
}

/** Moment of inertia of a uniform leaf about its hinge line (kg m^2). */
export const leafInertia = (mass, width) => (positive(mass, 'mass', 'leafInertia') * positive(width, 'width', 'leafInertia') ** 2) / 3;

/** Comfortable push of the hand (N): one relaxed hand up to 60 kg, body weight on heavier leaves. */
export const handForceFor = (mass) => clamp(HAND.force + 0.3 * (mass - 60), HAND.force, HAND.strong);

/**
 * Friction moment (N m) of two butt hinges or pintles carrying a leaf: the pins take the couple
 * of the overhanging weight, the lowest knuckle its thrust.
 */
export function hingeFriction({ mass, width, height, pinRadius = 0.006, mu = 0.3 }) {
  const weight = positive(mass, 'mass', 'hingeFriction') * GRAVITY;
  const spacing = 0.75 * positive(height, 'height', 'hingeFriction');
  const side = (weight * positive(width, 'width', 'hingeFriction')) / 2 / spacing;
  return mu * pinRadius * (2 * side + 1.3 * weight);
}

// ── Speed schedules ──────────────────────────────────────────────────────────

const RAMP = 0; // smoothstep from one speed to the next, or a constant stretch
const COAST = 1; // constant plus viscous deceleration

/*
 * A plan holds knots of time, travelled distance and speed. Distance never decreases; `from` and
 * `sign` map it onto the axis. A coast stops when its speed reaches zero, never earlier or later.
 */
function makePlan(fn, from, sign, segments, extra) {
  const n = segments.length;
  const t = new Float64Array(n + 1);
  const x = new Float64Array(n + 1);
  const v = new Float64Array(n + 1);
  const mode = new Uint8Array(n);
  const span = new Float64Array(n);
  const goal = new Float64Array(n);
  const decel = new Float64Array(n);
  const drag = new Float64Array(n);
  v[0] = segments[0].v0 ?? 0;
  for (let i = 0; i < n; i++) {
    const s = segments[i];
    if (!(s.T >= 0) || !Number.isFinite(s.T)) throw new RangeError(`${fn}: the motion has no finite duration`);
    mode[i] = s.coast ? COAST : RAMP;
    // A ramp cut short by a release keeps the length and end speed it was heading for.
    span[i] = s.span ?? s.T;
    goal[i] = s.goal ?? s.v;
    decel[i] = s.coast ? s.decel : 0;
    drag[i] = s.coast ? s.drag : 0;
    t[i + 1] = t[i] + s.T;
    v[i + 1] = s.v;
    x[i + 1] = x[i] + (s.coast ? coastDistance(v[i], decel[i], drag[i], s.T) : rampDistance(v[i], goal[i], span[i], s.T));
  }
  let peakSpeed = 0;
  for (let i = 0; i <= n; i++) peakSpeed = Math.max(peakSpeed, v[i]);
  return Object.freeze({
    from, sign, count: n, t, x, v, mode, span, goal, decel, drag,
    phases: Object.freeze(segments.map((s) => s.phase)),
    distance: x[n], to: from + sign * x[n], duration: t[n], peakSpeed, ...extra,
  });
}

const rampDistance = (v0, v1, T, tau) => {
  const u = T > 0 ? tau / T : 0;
  return v0 * tau + (v1 - v0) * T * u * u * u * (1 - u / 2);
};
const coastSpeed = (v0, a, c, T) => (c > 1e-9 ? (v0 + a / c) * Math.exp(-c * T) - a / c : v0 - a * T);
const coastDistance = (v0, a, c, T) => (c > 1e-9 ? ((v0 + a / c) * (1 - Math.exp(-c * T))) / c - (a / c) * T : v0 * T - (a * T * T) / 2);
const coastTime = (v0, a, c) => (c > 1e-9 ? Math.log(1 + (v0 * c) / a) / c : v0 / a);

/** Reused result of `evalLeaf`. */
export const leafState = () => ({ position: 0, velocity: 0, acceleration: 0, phase: '', done: false });

/**
 * Position (rad or m), velocity and acceleration of a planned motion at time `t`. Before zero the
 * part rests at the start, after `plan.duration` at the end.
 */
export function evalLeaf(t, plan, out = null) {
  const res = out || leafState();
  const n = plan.count;
  if (!(t > 0) || t >= plan.duration) {
    const end = t > 0;
    res.position = end ? plan.to : plan.from;
    res.velocity = 0;
    res.acceleration = 0;
    res.phase = end ? 'end' : 'start';
    res.done = end;
    return res;
  }
  let i = 0;
  while (i < n - 1 && t >= plan.t[i + 1]) i++;
  const tau = t - plan.t[i];
  const v0 = plan.v[i];
  let dx;
  let v;
  let a;
  if (plan.mode[i] === COAST) {
    dx = coastDistance(v0, plan.decel[i], plan.drag[i], tau);
    v = coastSpeed(v0, plan.decel[i], plan.drag[i], tau);
    a = -plan.decel[i] - plan.drag[i] * v;
  } else {
    const T = plan.span[i];
    const dv = plan.goal[i] - v0;
    const u = tau / T;
    v = v0 + dv * u * u * (3 - 2 * u);
    a = (dv * 6 * u * (1 - u)) / T;
    dx = rampDistance(v0, plan.goal[i], T, tau);
  }
  res.position = plan.from + plan.sign * (plan.x[i] + dx);
  res.velocity = plan.sign * v;
  res.acceleration = plan.sign * a;
  res.phase = plan.phases[i];
  res.done = false;
  return res;
}

/** First time at which a plan has reached `position`, or `null` if it never does. */
export function timeAtPosition(plan, position) {
  const want = plan.sign * (position - plan.from);
  if (want <= 0) return 0;
  if (want > plan.distance + 1e-12) return null;
  let lo = 0;
  let hi = plan.duration;
  const s = leafState();
  for (let k = 0; k < 60; k++) {
    const mid = (lo + hi) / 2;
    if (plan.sign * (evalLeaf(mid, plan, s).position - plan.from) < want) lo = mid; else hi = mid;
  }
  return hi;
}

/*
 * Rest-to-rest drive over `distance`: ramp up, cruise, ramp down. A smoothstep ramp to speed V in
 * T peaks at an acceleration of 1.5 V / T, so the drive that is left after resistance fixes T.
 * Short travels never reach the cruising speed and lower V instead.
 */
function driveSegments({ distance, load, drive, resist, cruise, startT, brakeT }) {
  const up = Math.max(drive - resist, drive / 2);
  const down = drive + resist;
  const riseOf = (V) => Math.max(startT, (1.5 * V * load) / up);
  const fallOf = (V) => Math.max(brakeT, (1.5 * V * load) / down);
  const ramps = (V) => (V * (riseOf(V) + fallOf(V))) / 2;
  let V = cruise;
  if (ramps(V) > distance) {
    let lo = 0;
    for (let hi = V, k = 0; k < 80; k++) {
      const mid = (lo + hi) / 2;
      if (ramps(mid) > distance) hi = mid; else lo = mid;
    }
    V = lo;
  }
  const rise = riseOf(V);
  const fall = fallOf(V);
  const cruiseT = Math.max(0, (distance - ramps(V)) / V);
  return {
    segments: [{ T: rise, v: V, phase: 'accelerate' }, { T: cruiseT, v: V, phase: 'cruise' }, { T: fall, v: 0, phase: 'brake' }],
    peakPush: (1.5 * V * load) / rise + resist,
  };
}

// ── A person at work ─────────────────────────────────────────────────────────

/**
 * Swing of a hinged leaf by hand from `from` to `to`. Give `width` and either `inertia` or
 * `mass`; `arm` is the hinge line to the hand and defaults to 0.07 m inside the free edge.
 * `resist` is the moment against the motion: hinge friction, plus a closer while opening. `pace`
 * scales the whole motion in time, 0.7 careful to 1.35 brisk, and the hand force with its square,
 * as moving the same mass faster takes. `peakForce` on the plan is what the hand
 * has to supply at its worst moment.
 */
export function planLeafSwing({ mass = null, width, inertia = null, arm = width - 0.07, from = 0, to, resist = 0, pace = 1, force = null, peakSpeed = null }) {
  const fn = 'planLeafSwing';
  positive(width, 'width', fn);
  positive(arm, 'arm', fn);
  positive(pace, 'pace', fn);
  const angle = finite(to, 'to', fn) - finite(from, 'from', fn);
  const I = inertia ?? leafInertia(mass, width);
  positive(I, 'inertia', fn);
  positive(Math.abs(angle), 'angle', fn);
  const push = positive(force ?? handForceFor(mass ?? (3 * I) / width ** 2) * pace * pace, 'force', fn);
  const cap = width >= 0.5 ? HAND.maxAngular : HAND.maxAngularSmall;
  const cruise = peakSpeed ?? Math.min(Math.min(cap, HAND.speed / arm) * pace, cap * 1.25);
  // Long enough for the body behind the hand, and for the limits an audit will apply.
  const topAcc = angularLimits(arm)[1];
  const startT = Math.max((0.15 + 0.27 * arm) / pace, (1.5 * cruise) / (0.9 * topAcc));
  const { segments, peakPush } = driveSegments({ distance: Math.abs(angle), load: I, drive: push * arm, resist: Math.max(0, resist), cruise, startT, brakeT: startT * 1.1 });
  return makePlan(fn, from, Math.sign(angle), segments, { to, unit: 'rad', driver: 'hand', arm, inertia: I, peakForce: peakPush / arm });
}

/**
 * Travel of a sliding part by hand, in metres: `mass` includes any counterweights that move with
 * it. `friction` is a force in newtons, or give `mu` for a part whose weight rests on its track.
 */
export function planSlide({ mass, from = 0, to, mu = 0, friction = null, pace = 1, force = null, peakSpeed = null }) {
  const fn = 'planSlide';
  positive(mass, 'mass', fn);
  positive(pace, 'pace', fn);
  const travel = finite(to, 'to', fn) - finite(from, 'from', fn);
  positive(Math.abs(travel), 'travel', fn);
  const resist = friction ?? mu * mass * GRAVITY;
  const push = positive(force ?? Math.max(handForceFor(mass) * pace * pace, resist * 1.6), 'force', fn);
  const cruise = peakSpeed ?? Math.min(1.1, 0.5 + 0.5 * Math.abs(travel)) * pace;
  const { segments, peakPush } = driveSegments({ distance: Math.abs(travel), load: mass, drive: push, resist, cruise, startT: 0.25 / pace, brakeT: 0.3 / pace });
  return makePlan(fn, from, Math.sign(travel), segments, { to, unit: 'm', driver: 'hand', mass, friction: resist, peakForce: peakPush });
}

// ── Springs, closers and friction ────────────────────────────────────────────

/**
 * A leaf shut by its closer. The sweep runs at the speed that takes `sweepSeconds` from 90 to 12
 * degrees, then the leaf picks up to its latching speed, which the last `latchAngle` needs to
 * push the bolt home, and meets the stop at rest. `moment` is what the closer supplies (N m), the
 * least closing moment of its size. `spring: true` is a spring hinge, which has no hydraulic
 * sweep and is only held to 1.5 s from 70 degrees.
 */
export function planCloserSwing({ from, inertia, moment = 18, latchAngle = 12 * DEG, sweepSeconds = null, latchSeconds = null, spring = false }) {
  const fn = 'planCloserSwing';
  positive(from, 'from', fn);
  positive(inertia, 'inertia', fn);
  positive(latchAngle, 'latchAngle', fn);
  positive(moment, 'moment', fn);
  const sweep = (78 * DEG) / positive(sweepSeconds ?? (spring ? OPERATION_TIMES.springClose.value : OPERATION_TIMES.closerSweep.value), 'sweepSeconds', fn);
  const latch = latchAngle / positive(latchSeconds ?? (spring ? 0.42 : 0.8), 'latchSeconds', fn);
  // The closer has to supply the acceleration as well, however slow it is.
  const riseT = Math.max(spring ? 0.35 : 0.7, (1.5 * sweep * inertia) / moment);
  const blendT = 0.35;
  const landing = Math.min(latchAngle * 0.25, 2.5 * DEG);
  const landT = (2 * landing) / latch;
  const early = (sweep * riseT) / 2;
  const blend = ((sweep + latch) / 2) * blendT;
  const inLatch = latchAngle - landing - blend / 2;
  const inSweep = from - latchAngle - early - blend / 2;
  if (inSweep >= 0 && inLatch >= 0) {
    return makePlan(fn, from, -1, [
      { T: riseT, v: sweep, phase: 'release' },
      { T: inSweep / sweep, v: sweep, phase: 'sweep' },
      { T: blendT, v: latch, phase: 'latching' },
      { T: inLatch / latch, v: latch, phase: 'latching' },
      { T: landT, v: 0, phase: 'land' },
    ], { to: 0, unit: 'rad', driver: spring ? 'spring' : 'closer', moment, sweepSpeed: sweep, latchSpeed: latch });
  }
  // Let go close to the frame: one slow motion straight into the latch.
  const { segments } = driveSegments({ distance: from, load: inertia, drive: moment, resist: 0, cruise: Math.min(sweep, latch), startT: 0.35, brakeT: 0.3 });
  return makePlan(fn, from, -1, segments, { to: 0, unit: 'rad', driver: spring ? 'spring' : 'closer', moment, sweepSpeed: sweep, latchSpeed: latch });
}

/**
 * Cuts a hand-driven plan at time `at` and lets the part run on under friction: `decel` is
 * friction over inertia (`mu * g` for a slider, moment over inertia for a leaf), `drag` a rate
 * for grease, brushes and air. The part may travel to `limit`; a `cushion` before it brings
 * the part to rest there instead of letting it strike.
 */
export function planRelease(plan, { at, decel, drag = 0, limit = null, cushion = null }) {
  const fn = 'planRelease';
  positive(decel, 'decel', fn);
  if (!(drag >= 0)) throw new RangeError(`${fn}: drag must be zero or positive`);
  if (!(at > 0 && at < plan.duration)) throw new RangeError(`${fn}: at must lie inside the driven motion`);
  let i = 0;
  while (i < plan.count - 1 && at >= plan.t[i + 1]) i++;
  if (plan.mode[i] === COAST) throw new RangeError(`${fn}: the part has already been released`);
  const s = evalLeaf(at, plan);
  const v0 = Math.abs(s.velocity);
  const gone = plan.sign * (s.position - plan.from);
  positive(v0, 'speed at release', fn);
  const segments = [];
  for (let k = 0; k < i; k++) segments.push({ T: plan.t[k + 1] - plan.t[k], v: plan.v[k + 1], phase: plan.phases[k] });
  segments.push({ T: at - plan.t[i], v: v0, span: plan.span[i], goal: plan.goal[i], phase: plan.phases[i] });
  const free = coastTime(v0, decel, drag);
  const reach = gone + coastDistance(v0, decel, drag, free);
  const room = limit === null ? Infinity : plan.sign * (limit - plan.from);
  if (room < gone) throw new RangeError(`${fn}: the limit lies behind the release point`);
  if (reach <= room) {
    segments.push({ T: free, v: 0, coast: true, decel, drag, phase: 'coast' });
  } else {
    // Long enough to stop within the acceleration limit, as far as the room allows.
    const gentle = (0.95 * v0 * v0) / (plan.unit === 'rad' ? LEAF_LIMITS.maxAcceleration : LEAF_LIMITS.maxSlideAcceleration);
    const soft = Math.min(cushion ?? Math.max(gentle, plan.unit === 'rad' ? 4 * DEG : 0.02), (room - gone) * 0.98);
    let lo = 0;
    let hi = free;
    for (let k = 0; k < 60; k++) {
      const mid = (lo + hi) / 2;
      if (gone + coastDistance(v0, decel, drag, mid) < room - soft) lo = mid; else hi = mid;
    }
    const vc = coastSpeed(v0, decel, drag, lo);
    const left = room - gone - coastDistance(v0, decel, drag, lo);
    segments.push({ T: lo, v: vc, coast: true, decel, drag, phase: 'coast' }, { T: (2 * left) / vc, v: 0, phase: 'cushion' });
  }
  return makePlan(fn, plan.from, plan.sign, segments, { unit: plan.unit, driver: 'friction', releasedAt: at });
}

/**
 * A revolving door walked through `through` radians and left to coast. The walker's hand meets
 * the wing at `arm`; `friction` is the moment of seals and bearing, `drag` their viscous part.
 */
export function planRevolve({ inertia, radius, arm = radius * 0.72, from = 0, through = PI, walkSpeed = 0.68, maxSpeed = 1.2, friction = 12, drag = 0.08, force = 60 }) {
  const fn = 'planRevolve';
  positive(inertia, 'inertia', fn);
  positive(arm, 'arm', fn);
  positive(through, 'through', fn);
  const cruise = Math.min(positive(walkSpeed, 'walkSpeed', fn) / arm, positive(maxSpeed, 'maxSpeed', fn));
  const net = Math.max(force * arm - friction, 0.5 * force * arm);
  const riseT = Math.min(Math.max(0.5, (1.5 * cruise * inertia) / net), (2 * through) / cruise);
  const steady = Math.max(0, through / cruise - riseT / 2);
  const decel = positive(friction, 'friction', fn) / inertia;
  return makePlan(fn, from, 1, [
    { T: riseT, v: cruise, phase: 'push' },
    { T: steady, v: cruise, phase: 'walk' },
    { T: coastTime(cruise, decel, drag), v: 0, coast: true, decel, drag, phase: 'coast' },
  ], { unit: 'rad', driver: 'walker', arm, inertia, releasedAt: riseT + steady, peakForce: ((1.5 * cruise * inertia) / riseT + friction) / arm });
}

// ── Handle and leaf on one clock ─────────────────────────────────────────────

/** Reused result of `evalDoorAction`. */
export const doorActionState = () => ({ position: 0, done: false, angle: 0, velocity: 0, acceleration: 0, handle: 0, handleVelocity: 0, latched: true, phase: '' });

/**
 * Opening or closing with the handle on the same clock. Opening turns the handle to `release`
 * (the angle that frees the bolt), waits `lag`, then swings; the handle springs back once the
 * leaf has left `latchAngle`. Closing swings to the stop and latches there. Pass `swing` (any
 * leaf plan) or the options of `planLeafSwing`; `release: 0` is a leaf with no latch.
 */
export function planDoorAction({ swing = null, release = 0, latchAngle = 3 * DEG, handleSeconds = OPERATION_TIMES.handleTurn.value, lag = OPERATION_TIMES.unlatchLag.value, returnSeconds = OPERATION_TIMES.handleReturn.value, ...leaf }) {
  const fn = 'planDoorAction';
  const motion = swing || planLeafSwing(leaf);
  const opening = motion.sign > 0;
  const turns = release !== 0 && opening;
  // A long turn takes as long as the wrist needs at its own top speed.
  const wrist = (1.875 * Math.abs(release)) / (0.92 * LEAF_LIMITS.maxHandleSpeed);
  const turnT = turns ? Math.max(positive(handleSeconds, 'handleSeconds', fn), wrist) : 0;
  const start = turnT + (turns ? Math.max(0, lag) : 0);
  const clear = turns ? start + (timeAtPosition(motion, motion.from + latchAngle) ?? 0) : 0;
  const returnT = turns ? Math.max(positive(returnSeconds, 'returnSeconds', fn), wrist) : 0;
  return Object.freeze({
    swing: motion, release: turns ? release : 0, latchAngle, turnT, start, clear, returnT, opening,
    duration: Math.max(start + motion.duration, clear + returnT),
  });
}

/** Leaf angle and handle rotation at time `t`; allocates nothing when `out` is given. */
export function evalDoorAction(t, plan, out = null) {
  const res = out || doorActionState();
  const tau = t - plan.start;
  evalLeaf(tau, plan.swing, res);
  res.angle = res.position;
  let handle = 0;
  let rate = 0;
  if (plan.release !== 0 && t > 0) {
    if (t < plan.turnT) {
      handle = jerkless(t / plan.turnT);
      rate = jerklessRate(t / plan.turnT) / plan.turnT;
    } else if (t < plan.clear) handle = 1;
    else if (t < plan.clear + plan.returnT) {
      const u = (t - plan.clear) / plan.returnT;
      handle = 1 - jerkless(u);
      rate = -jerklessRate(u) / plan.returnT;
    }
  }
  res.handle = plan.release * handle;
  res.handleVelocity = plan.release * rate;
  res.latched = plan.opening ? t < plan.turnT && plan.release !== 0 : res.done && plan.swing.to <= 1e-9;
  if (t > 0 && tau <= 0) res.phase = t < plan.turnT ? 'handle' : 'unlatch';
  return res;
}

// ── Buttons, rockers and toggles ─────────────────────────────────────────────

/** Reused result of `evalPress`. */
export const pressState = () => ({ position: 0, acceleration: 0, done: false, depth: 0, velocity: 0, actuated: false, phase: '' });

/**
 * A press through `travel` (metres, or radians for a toggle). A button follows the finger, stays
 * down for `hold` and springs back. With `snapAt`, the contact is over-centre: past that point
 * its spring throws it to the far side in a few hundredths of a second, where it stays. `stays`
 * is a part with no spring at all, such as a dial.
 */
export function planPress({ travel, actuation = travel * 0.6, press = OPERATION_TIMES.press.value, hold = 0.12, release = 0.16, snapAt = null, snapSeconds = 0.03, stays = false }) {
  const fn = 'planPress';
  positive(travel, 'travel', fn);
  positive(press, 'press', fn);
  if (!(actuation > 0 && actuation <= travel)) throw new RangeError(`${fn}: actuation must lie inside the travel`);
  if (snapAt === null) {
    if (stays) return Object.freeze({ snap: null, travel, actuation, press, hold: Infinity, release: 1, duration: press });
    return Object.freeze({ snap: null, travel, actuation, press, hold: Math.max(0, hold), release: positive(release, 'release', fn), duration: press + Math.max(0, hold) + release });
  }
  if (!(snapAt > 0 && snapAt < travel)) throw new RangeError(`${fn}: snapAt must lie inside the travel`);
  const v1 = (2 * snapAt) / press;
  const a = snapSeconds * 0.4;
  const b = snapSeconds * 0.6;
  const v2 = Math.max(v1, (2 * (travel - snapAt) - a * v1) / (a + b));
  const segments = [{ T: press, v: v1, phase: 'press' }, { T: a, v: v2, phase: 'snap' }, { T: (2 * (travel - snapAt - (a * (v1 + v2)) / 2)) / v2, v: 0, phase: 'snap' }];
  const snap = makePlan(fn, 0, 1, segments, { unit: 'press', driver: 'finger' });
  return Object.freeze({ snap, travel, actuation: snapAt, press, hold: 0, release: 0, duration: snap.duration });
}

/** Depth of a press at time `t`; `actuated` follows the depth, never the clock. */
export function evalPress(t, plan, out = null) {
  const res = out || pressState();
  if (plan.snap) {
    evalLeaf(t, plan.snap, res);
    res.depth = res.position;
  } else {
    const back = t - plan.press - plan.hold;
    if (!(t > 0) || back >= plan.release) {
      res.depth = 0; res.velocity = 0; res.phase = t > 0 ? 'end' : 'start';
    } else if (t < plan.press) {
      res.depth = plan.travel * jerkless(t / plan.press); res.velocity = (plan.travel * jerklessRate(t / plan.press)) / plan.press; res.phase = 'press';
    } else if (back <= 0) {
      res.depth = plan.travel; res.velocity = 0; res.phase = 'hold';
    } else {
      res.depth = plan.travel * (1 - jerkless(back / plan.release)); res.velocity = (-plan.travel * jerklessRate(back / plan.release)) / plan.release; res.phase = 'return';
    }
  }
  res.actuated = res.depth >= plan.actuation;
  return res;
}

// ── Audit ────────────────────────────────────────────────────────────────────

/**
 * Samples a motion as a viewer would see it and reports what no real leaf does. `sample(t)`
 * returns the position, or `{ position | angle, handle }`; it must rest before 0 and after
 * `seconds`. A room door is held to the measured limits, a smaller leaf of hand radius `arm` to
 * the same speed at the hand. Codes: `LEAF_START_SPEED`, `LEAF_END_SPEED`, `LEAF_OVERSPEED`,
 * `LEAF_ACCELERATION`, `LEAF_BELOW_STOP`, `LEAF_BEFORE_HANDLE`, `HANDLE_OVERSPEED`,
 * `CLOSER_TOO_FAST`. Options: `unit` 'rad' or 'm', `release` (handle angle that frees the
 * bolt), `latchAngle`, `driver` ('closer' or 'spring' adds their closing-time rule).
 */
export function auditLeafMotion(sample, { seconds, fps = 120, unit = 'rad', release = 0, latchAngle = 1 * DEG, arm = null, driver = 'hand', maxSpeed = null, maxAcceleration = null } = {}) {
  positive(seconds, 'seconds', 'auditLeafMotion');
  const [speedLimit, accLimit] = unit === 'm' ? [LEAF_LIMITS.maxSlideSpeed, LEAF_LIMITS.maxSlideAcceleration] : angularLimits(arm);
  const topSpeed = maxSpeed ?? speedLimit;
  const topAcc = maxAcceleration ?? accLimit;
  const dt = 1 / fps;
  const n = Math.ceil(seconds * fps);
  const violations = [];
  const seen = new Set();
  const add = (code, t, measured, required, message) => {
    if (seen.has(code)) return;
    seen.add(code);
    violations.push({ code, t, measured, required, message });
  };
  const read = (t) => {
    const r = sample(t);
    return typeof r === 'number' ? { x: r, h: null } : { x: r.angle ?? r.position, h: r.handle ?? null };
  };
  const first = read(-dt);
  let prev = first;
  let vPrev = 0;
  let peakSpeed = 0;
  let peakAcceleration = 0;
  let began = null;
  let ended = 0;
  let at90 = null;
  let at70 = null;
  let at12 = null;
  let shut = null;
  for (let i = 0; i <= n + 2; i++) {
    const t = i * dt;
    const s = read(t);
    if (!Number.isFinite(s.x)) { add('LEAF_START_SPEED', t, s.x, 'finite', 'the position is not a number'); break; }
    const v = (s.x - prev.x) / dt;
    const a = (v - vPrev) / dt;
    if (began === null && Math.abs(s.x - first.x) > 1e-9) began = t;
    if (Math.abs(v) > 1e-6) ended = t;
    peakSpeed = Math.max(peakSpeed, Math.abs(v));
    peakAcceleration = Math.max(peakAcceleration, Math.abs(a));
    // One frame of the allowed acceleration is the most speed a first or last frame may show.
    const step = topAcc * dt;
    if (vPrev === 0 && Math.abs(v) > step) add('LEAF_START_SPEED', t, Math.abs(v), step, 'the leaf is already moving fast on its first frame');
    if (Math.abs(vPrev) > step && Math.abs(v) < 1e-6) add('LEAF_END_SPEED', t, Math.abs(vPrev), step, 'the leaf stops dead from speed');
    if (i === n + 2 && Math.abs(v) > 1e-6) add('LEAF_END_SPEED', t, Math.abs(v), 0, 'the leaf is still moving at the end');
    if (Math.abs(v) > topSpeed) add('LEAF_OVERSPEED', t, Math.abs(v), topSpeed, 'the leaf moves faster than a hand can drive it');
    if (Math.abs(a) > topAcc * 1.02) add('LEAF_ACCELERATION', t, Math.abs(a), topAcc, 'the leaf changes speed too abruptly');
    if (s.x < -1e-9) add('LEAF_BELOW_STOP', t, s.x, 0, 'the leaf passes through its stop');
    if (s.h !== null) {
      const hv = Math.abs(s.h - (prev.h ?? s.h)) / dt;
      if (hv > LEAF_LIMITS.maxHandleSpeed) add('HANDLE_OVERSPEED', t, hv, LEAF_LIMITS.maxHandleSpeed, 'the handle turns faster than a wrist');
      if (release !== 0 && first.x < latchAngle && prev.x <= latchAngle && s.x > latchAngle * 0.2 && Math.abs(s.h) < LEAF_LIMITS.handleShare * Math.abs(release)) {
        add('LEAF_BEFORE_HANDLE', t, Math.abs(s.h), LEAF_LIMITS.handleShare * Math.abs(release), 'the leaf leaves its latch before the handle has turned');
      }
    }
    if (at90 === null && s.x <= 90 * DEG) at90 = t;
    if (at70 === null && s.x <= 70 * DEG) at70 = t;
    if (at12 === null && s.x <= 12 * DEG) at12 = t;
    if (shut === null && s.x <= 1e-6) shut = t;
    prev = s;
    vPrev = v;
  }
  if (driver === 'closer' && first.x >= 90 * DEG - 1e-9 && at12 - at90 < LEAF_LIMITS.closerSeconds - dt) add('CLOSER_TOO_FAST', at12, at12 - at90, LEAF_LIMITS.closerSeconds, 'the closer sweeps faster than access rules allow');
  if (driver === 'spring' && first.x >= 70 * DEG && shut - at70 < LEAF_LIMITS.springSeconds - dt) add('CLOSER_TOO_FAST', shut, shut - at70, LEAF_LIMITS.springSeconds, 'the spring hinge shuts faster than access rules allow');
  return { ok: violations.length === 0, violations, stats: { peakSpeed, peakAcceleration, began, duration: began === null ? 0 : ended - began + dt, sweepTime: at12 !== null && at90 !== null ? at12 - at90 : null } };
}
