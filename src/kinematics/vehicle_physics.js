/**
 * NEngine Frame-Pure Vehicle Dynamics & Physics Validation (`src/kinematics/vehicle_physics.js`)
 *
 * Seek-safe, stateless, deterministic dynamics planners for all 10 NEngine vehicle classes:
 *   - Road 4-wheelers (`planRoadVehicleMotion`): Ackermann steering, exact non-slip wheel
 *     roll (omega = v / R), acceleration squat & braking nose-dive (deg/g), lateral curve
 *     body roll (deg/g), damped brake-stop pitch settle, and optional carriage C-spring trot.
 *   - Two-wheelers (`planTwoWheelerMotion`): centripetal curve lean phi = -atan(v^2*k / g),
 *     braking fork dive, non-slip wheel roll, bicycle crank cadence vs coast, kickstand
 *     retract before roll-off & deploy after full stop.
 *   - Watercraft (`planWatercraftMotion`): hydrodynamic bow pitch-up on acceleration,
 *     quadratic water-drag coast-down, gentle wave heave/roll, synced oar stroke & propeller.
 *   - Rail tram (`planTramMotion`): comfortable electric traction ramp (0.9..1.2 m/s^2) and
 *     service brake settle (-1.1..1.6 m/s^2) with exact bogie wheel roll.
 *   - Handcart (`planHandcartMotion`): rear drop-leg lift pitch before rolling, cobble micro-
 *     vibration while moving, smooth set-down to y = 0 at stop.
 *   - Physics audit gate (`auditVehiclePhysics`): verifies finite states, non-slip wheel
 *     rolling, longitudinal accel/brake bounds, pitch squat/dive signs, curve lean/roll
 *     signs, and kickstand/door safety locks while moving (supports `proveAudit`).
 *
 * Units: SI (metres, seconds, radians). Right-handed Y-up, vehicle forward +Z, left +X.
 * Pitch sign (about +X): pitch < 0 = nose UP (squat / bow-rise), pitch > 0 = nose DOWN (dive).
 * Roll sign (about +Z):  roll < 0 = lean LEFT (+X), roll > 0 = lean RIGHT (-X).
 */

import { clamp, lerp, cosEase, sin, cos, pi } from '../core/math.js';
import { withChecked } from '../validation/proof.js';

export const G_ACCEL = 9.80665;
const DEG = pi / 180;

export const VEHICLE_PHYSICS_DEFAULTS = Object.freeze({
  parked_car: Object.freeze({
    category: 'road', wheelbase: 2.52, trackWidth: 1.27, wheelRadius: 0.310,
    maxAccel: 2.8, maxBrake: 4.5, cruiseSpeed: 5.5,
    pitchDegPerG: 2.2, rollDegPerG: 4.6, settleHz: 1.8,
  }),
  delivery_van: Object.freeze({
    category: 'road', wheelbase: 2.88, trackWidth: 1.49, wheelRadius: 0.340,
    maxAccel: 2.2, maxBrake: 3.8, cruiseSpeed: 5.0,
    pitchDegPerG: 2.4, rollDegPerG: 5.4, settleHz: 1.6,
  }),
  city_bus: Object.freeze({
    category: 'road', wheelbase: 3.98, trackWidth: 1.88, wheelRadius: 0.450,
    maxAccel: 1.35, maxBrake: 1.95, cruiseSpeed: 4.8,
    pitchDegPerG: 1.8, rollDegPerG: 5.0, settleHz: 1.3,
  }),
  horse_carriage: Object.freeze({
    category: 'road', wheelbase: 2.08, trackWidth: 1.49, wheelRadius: 0.540,
    maxAccel: 1.25, maxBrake: 1.80, cruiseSpeed: 3.2,
    pitchDegPerG: 3.2, rollDegPerG: 6.2, settleHz: 1.5, trotHz: 2.2,
  }),
  bicycle: Object.freeze({
    category: 'two_wheeler', wheelbase: 1.08, trackWidth: 0, wheelRadius: 0.340,
    maxAccel: 1.8, maxBrake: 3.2, cruiseSpeed: 3.8,
    diveDegPerG: 2.4, maxLeanRad: 32 * DEG, hasKickstand: true,
  }),
  motor_scooter: Object.freeze({
    category: 'two_wheeler', wheelbase: 1.18, trackWidth: 0, wheelRadius: 0.220,
    maxAccel: 2.5, maxBrake: 4.0, cruiseSpeed: 5.2,
    diveDegPerG: 2.8, maxLeanRad: 34 * DEG, hasKickstand: true,
  }),
  tram_car: Object.freeze({
    category: 'tram', wheelbase: 3.12, trackWidth: 1.435, wheelRadius: 0.340,
    maxAccel: 1.30, maxBrake: 1.75, cruiseSpeed: 4.6,
    pitchDegPerG: 1.0, settleHz: 1.4,
  }),
  handcart: Object.freeze({
    category: 'handcart', wheelbase: 0.58, trackWidth: 0.87, wheelRadius: 0.330,
    maxAccel: 1.10, maxBrake: 1.60, cruiseSpeed: 1.25,
    liftPitchRad: 0.145, liftY: 0.042,
  }),
  rowboat: Object.freeze({
    category: 'watercraft', length: 3.53, wheelRadius: 0,
    maxAccel: 0.95, maxBrake: 1.20, cruiseSpeed: 1.45,
    bowRiseDegPerG: 18.0, waveHeave: 0.016, waveRollDeg: 1.9, waveHz: 0.42, dragCoeff: 0.35,
  }),
  harbor_launch: Object.freeze({
    category: 'watercraft', length: 5.10, wheelRadius: 0,
    maxAccel: 1.35, maxBrake: 1.60, cruiseSpeed: 3.4,
    bowRiseDegPerG: 14.0, waveHeave: 0.022, waveRollDeg: 1.6, waveHz: 0.36, dragCoeff: 0.12,
  }),
});

/**
 * Exact Ackermann steering angles `{ inner, outer, left, right }` for a given center
 * bicycle-model steering angle `steerRad` (+left / -right), `wheelbase`, and `trackWidth`.
 */
export function ackermannAngles(steerRad, wheelbase, trackWidth) {
  const tanD = Math.tan(steerRad);
  if (Math.abs(tanD) < 1e-7) return { left: 0, right: 0, inner: 0, outer: 0 };
  const left = Math.atan((wheelbase * tanD) / Math.max(0.25, wheelbase - 0.5 * trackWidth * tanD));
  const right = Math.atan((wheelbase * tanD) / Math.max(0.25, wheelbase + 0.5 * trackWidth * tanD));
  const inner = steerRad >= 0 ? left : right;
  const outer = steerRad >= 0 ? right : left;
  return { left, right, inner, outer };
}

// ── Frame-Pure Smooth C^2 Speed & Trajectory Integrator ──────────────────────

/**
 * Builds a deterministic, seek-safe longitudinal speed profile from sequential segments:
 *   each segment: `{ duration, fromSpeed, toSpeed, mode?: 'hold'|'accel'|'brake'|'drag', dragCoeff? }`.
 * Pre-tabulates cumulative arc-length `s(t)`, world `(x, z, yaw)` along curvature `kappa(s)`
 * at 240 Hz with exact cubic-Hermite/linear interpolation so `at(t)` is O(1) and bit-exact
 * under any seek order!
 */
export function buildMotionTable({
  segments,
  startX = 0,
  startZ = 0,
  startYaw = 0,
  curvature = 0, // number or (s, t) => kappa (1/m; >0 turns left toward +X)
  steerEaseSec = 0.9, // D6: smooth >= 0.8 s steering curvature ramp-in / ramp-out (ZERO 1-frame snap!)
  hz = 240,
}) {
  if (!Array.isArray(segments) || segments.length === 0) {
    throw new RangeError('buildMotionTable: segments must be a non-empty array');
  }
  const segs = [];
  let tAcc = 0;
  for (const seg of segments) {
    const dur = Math.max(1e-4, Number(seg.duration));
    segs.push({
      t0: tAcc,
      t1: tAcc + dur,
      dur,
      v0: Number(seg.fromSpeed ?? 0),
      v1: Number(seg.toSpeed ?? seg.fromSpeed ?? 0),
      mode: seg.mode || (seg.toSpeed > seg.fromSpeed ? 'accel' : seg.toSpeed < seg.fromSpeed ? 'brake' : 'hold'),
      dragCoeff: seg.dragCoeff ?? 0,
    });
    tAcc += dur;
  }
  const duration = tAcc;
  const evalVelAccel = (tRaw) => {
    const t = clamp(tRaw, 0, duration);
    let seg = segs[segs.length - 1];
    for (let i = 0; i < segs.length; i++) {
      if (t <= segs[i].t1 + 1e-12) { seg = segs[i]; break; }
    }
    const u = clamp((t - seg.t0) / seg.dur, 0, 1);
    if (seg.mode === 'drag' && seg.v0 > 1e-5 && seg.dragCoeff > 0) {
      // Smooth C^1 quadratic hydrodynamic water-drag (tau=0.25s throttle-off/oar-finish onset, tapered gently to v1)!
      const dtLoc = u * seg.dur;
      const tau = 0.25;
      const expTerm = Math.exp(-dtLoc / tau);
      const rDt = dtLoc - tau * (1 - expTerm);
      const drDt = 1 - expTerm;
      const vNat = seg.v0 / (1 + seg.dragCoeff * seg.v0 * rDt);
      const aNat = -seg.dragCoeff * vNat * vNat * drDt;
      const w = clamp((u - 0.45) / 0.55, 0, 1);
      const taper = 1 - cosEase(w);
      const v = lerp(seg.v1, vNat, taper);
      const dvEnd = u > 0.45 ? -(vNat - seg.v1) * (pi / (2 * 0.55 * seg.dur)) * sin(pi * w) : 0;
      return { v, a: aNat * taper + dvEnd, mode: seg.mode };
    }
    // Raised-cosine smooth C^1/C^2 velocity ramp: zero jerk impulses at segment boundaries!
    const s = cosEase(u);
    const dsdt = (pi / (2 * seg.dur)) * sin(pi * u);
    const v = lerp(seg.v0, seg.v1, s);
    const a = (seg.v1 - seg.v0) * dsdt;
    return { v, a, mode: seg.mode };
  };

  const steps = Math.max(2, Math.ceil(duration * hz));
  const dt = duration / steps;
  const sArr = new Float64Array(steps + 1);
  const xArr = new Float64Array(steps + 1);
  const zArr = new Float64Array(steps + 1);
  const yawArr = new Float64Array(steps + 1);
  const vArr = new Float64Array(steps + 1);
  const aArr = new Float64Array(steps + 1);
  const kArr = new Float64Array(steps + 1);

  // D6: Find moving time span [tMoveStart, tMoveEnd] so constant curvature eases in & out smoothly over >= 0.8 s!
  let tMoveStart = 0;
  let tMoveEnd = duration;
  for (const seg of segs) {
    if (seg.v0 > 1e-4 || seg.v1 > 1e-4) { tMoveStart = seg.t0; break; }
  }
  for (let i = segs.length - 1; i >= 0; i--) {
    if (segs[i].v0 > 1e-4 || segs[i].v1 > 1e-4) { tMoveEnd = segs[i].t1; break; }
  }
  const easeDur = Math.max(0.8, steerEaseSec);
  const rawKappa = typeof curvature === 'function' ? curvature : () => curvature;
  const evalKappa = (sVal, tVal) => {
    const base = rawKappa(sVal, tVal);
    if (typeof curvature === 'function' || Math.abs(base) < 1e-9) return base;
    if (tVal <= tMoveStart || tVal >= tMoveEnd) return 0;
    const span = Math.max(0.1, tMoveEnd - tMoveStart);
    const e = Math.min(easeDur, span * 0.45);
    const wIn = cosEase(clamp((tVal - tMoveStart) / e, 0, 1));
    const wOut = cosEase(clamp((tMoveEnd - tVal) / e, 0, 1));
    return base * wIn * wOut;
  };
  let s = 0;
  let x = startX;
  let z = startZ;
  let yaw = startYaw;
  for (let i = 0; i <= steps; i++) {
    const t = i * dt;
    const { v, a } = evalVelAccel(t);
    const kap = evalKappa(s, t);
    sArr[i] = s;
    xArr[i] = x;
    zArr[i] = z;
    yawArr[i] = yaw;
    vArr[i] = v;
    aArr[i] = a;
    kArr[i] = kap;
    if (i < steps) {
      // Midpoint RK2 integration for exact path & wheel-roll consistency!
      const { v: vMid } = evalVelAccel(t + dt * 0.5);
      const ds = vMid * dt;
      const kMid = evalKappa(s + ds * 0.5, t + dt * 0.5);
      const yawMid = yaw + 0.5 * ds * kMid;
      s += ds;
      x += Math.sin(yawMid) * ds;
      z += Math.cos(yawMid) * ds;
      yaw += ds * kMid;
    }
  }

  const sample = (tRaw) => {
    const t = clamp(tRaw, 0, duration);
    const fx = t / dt;
    const i0 = Math.min(steps - 1, Math.floor(fx));
    const f = fx - i0;
    const { v, a, mode } = evalVelAccel(t);
    return {
      t,
      s: lerp(sArr[i0], sArr[i0 + 1], f),
      x: lerp(xArr[i0], xArr[i0 + 1], f),
      z: lerp(zArr[i0], zArr[i0 + 1], f),
      yaw: lerp(yawArr[i0], yawArr[i0 + 1], f),
      speed: v,
      accel: a,
      curvature: lerp(kArr[i0], kArr[i0 + 1], f),
      mode,
    };
  };

  return { duration, sample, segments: segs };
}

/** Smooth damped-spring brake settle impulse right after a brake segment terminates. */
function brakeStopSettle(t, segs, settleHz = 1.6, amp = 0.008) {
  let out = 0;
  for (const seg of segs) {
    if (seg.mode === 'brake' && seg.v1 < 0.05 && t >= seg.t1 && t <= seg.t1 + 1.4) {
      const dt = t - seg.t1;
      out += amp * Math.exp(-3.4 * dt) * Math.sin(2 * pi * settleHz * dt);
    }
  }
  return out;
}

// ── 1. Four-Wheel Road Vehicles (Car, Delivery Van, City Bus, Horse Carriage)

export function planRoadVehicleMotion(opts = {}) {
  const kind = opts.kind || 'parked_car';
  const def = VEHICLE_PHYSICS_DEFAULTS[kind] || VEHICLE_PHYSICS_DEFAULTS.parked_car;
  const wheelbase = opts.wheelbase ?? def.wheelbase;
  const trackWidth = opts.trackWidth ?? def.trackWidth;
  const wheelRadius = opts.wheelRadius ?? def.wheelRadius;
  const pitchDegPerG = opts.pitchDegPerG ?? def.pitchDegPerG;
  const rollDegPerG = opts.rollDegPerG ?? def.rollDegPerG;
  const settleHz = opts.settleHz ?? def.settleHz;
  const trotHz = opts.trotHz ?? def.trotHz ?? 0;

  const accelDur = Math.max(2.6, (pi / 2) * def.cruiseSpeed / (def.maxAccel * 0.80));
  const brakeDur = Math.max(2.4, (pi / 2) * def.cruiseSpeed / (def.maxBrake * 0.80));
  const segments = opts.segments || [
    { duration: 0.8, fromSpeed: 0, toSpeed: 0, mode: 'hold' },
    { duration: accelDur, fromSpeed: 0, toSpeed: def.cruiseSpeed, mode: 'accel' },
    { duration: 2.0, fromSpeed: def.cruiseSpeed, toSpeed: def.cruiseSpeed, mode: 'hold' },
    { duration: brakeDur, fromSpeed: def.cruiseSpeed, toSpeed: 0, mode: 'brake' },
    { duration: kind === 'horse_carriage' ? 1.65 : 1.0, fromSpeed: 0, toSpeed: 0, mode: 'hold' },
  ];
  const table = buildMotionTable({
    segments,
    startX: opts.startX ?? 0,
    startZ: opts.startZ ?? 0,
    startYaw: opts.startYaw ?? 0,
    curvature: opts.curvature ?? 0,
  });

  const at = (t) => {
    const m = table.sample(t);
    const latAccel = m.speed * m.speed * m.curvature; // >0 on left turn
    // Acceleration (+a) squats rear -> nose UP (pitch < 0). Braking (-a) dives nose DOWN (pitch > 0).
    const pitchBase = -(m.accel / G_ACCEL) * pitchDegPerG * DEG;
    const pitchSettle = brakeStopSettle(m.t, table.segments, settleHz, 0.007);
    const trot = trotHz > 0 && m.speed > 0.15 ? 0.0025 * Math.min(1, m.speed / 2.0) * sin(2 * pi * trotHz * m.t) : 0;
    const pitch = pitchBase + pitchSettle + trot;
    // Outward suspension roll away from turn center: left turn (latAccel > 0) rolls right (+roll)!
    const roll = (latAccel / G_ACCEL) * rollDegPerG * DEG;
    const steer = Math.atan(wheelbase * m.curvature);
    const ack = ackermannAngles(steer, wheelbase, trackWidth);
    const wheelRoll = m.s / wheelRadius;
    const heave = trotHz > 0 && m.speed > 0.15 ? 0.009 * Math.min(1, m.speed / 2.0) * Math.abs(sin(pi * trotHz * m.t)) : 0;
    return {
      ...m,
      kind,
      category: 'road',
      y: heave,
      pitch,
      roll,
      steer,
      ackermann: ack,
      wheelRoll,
      wheelRadius,
      latAccel,
      kickstand: 0,
      doorOpen: 0,
    };
  };

  let horse = null;
  if (kind === 'horse_carriage') {
    const moving = table.segments.filter((g) => g.v0 > 1e-4 || g.v1 > 1e-4);
    const last = moving[moving.length - 1];
    const stop = last && last.v1 < 1e-4 ? last.t1 - 0.05 : Infinity;
    const total = table.sample(table.duration).s;
    const path = Array.from({ length: 161 }, (_, i) => table.sample((i / 160) * table.duration));
    const along = (key, d) => {
      let i = 1;
      while (i < 160 && path[i].s < d) i++;
      const a = path[i - 1], b = path[i];
      return b.s - a.s < 1e-6 ? a[key] : lerp(a[key], b[key], clamp((d - a.s) / (b.s - a.s), 0, 1));
    };
    const yawAt = (d) => along('yaw', d);
    const ease = (x) => { const c = clamp(x, 0, 1); return c * c * (3 - 2 * c); };
    const ramp = Math.min(2.2, Math.max(0.5, total * 0.35));
    const steerAt = typeof opts.curvature === 'function'
      ? (d) => Math.atan(wheelbase * along('curvature', d))
      : (d) => Math.atan(wheelbase * (opts.curvature ?? 0)) * ease(d / ramp) * ease((total - d) / ramp);
    horse = { stop, yawAt, steerAt, settle: Math.min(1.6, Math.max(0.3, table.duration - stop)) };
  }

  const apply = (vehicle, t) => {
    const st = at(t);
    // D10: Keep root planted flat at y = 0 so ALL 4 tires stay 0.00 mm on ground; pitch/roll ONLY sprung body!
    vehicle.position.set(st.x, 0, st.z);
    vehicle.rotation.order = 'YXZ';
    if (vehicle.userData?.api?.setSuspension) {
      vehicle.rotation.set(0, st.yaw, 0);
      vehicle.userData.api.setSuspension(st.pitch, st.roll, st.y);
    } else {
      vehicle.position.y = st.y;
      vehicle.rotation.set(st.pitch, st.yaw, st.roll);
    }
    vehicle.userData?.api?.setRoll?.(st.wheelRoll);
    vehicle.userData?.api?.setSteer?.(st.steer);
    if (kind === 'horse_carriage') {
      const steer = horse.steerAt(st.s);
      vehicle.userData?.api?.setSteer?.(steer);
      vehicle.userData?.api?.setHorseGait?.(st.s, st.speed, {
        stopSettle: (st.t - horse.stop) / horse.settle,
        curvature: st.curvature,
        yaw: st.yaw,
        yawAt: horse.yawAt,
        steer,
        steerAt: horse.steerAt,
      });
    }
    return st;
  };

  return { kind, category: 'road', duration: table.duration, at, apply, spec: { ...def, wheelbase, trackWidth, wheelRadius } };
}

// ── 2. Two-Wheelers (Bicycle & Motor Scooter) ────────────────────────────────

export function planTwoWheelerMotion(opts = {}) {
  const kind = opts.kind || 'bicycle';
  const def = VEHICLE_PHYSICS_DEFAULTS[kind] || VEHICLE_PHYSICS_DEFAULTS.bicycle;
  const wheelbase = opts.wheelbase ?? def.wheelbase;
  const wheelRadius = opts.wheelRadius ?? def.wheelRadius;
  const diveDegPerG = opts.diveDegPerG ?? def.diveDegPerG;
  const maxLeanRad = opts.maxLeanRad ?? def.maxLeanRad;
  const standRetractEnd = opts.standRetractEnd ?? 0.65;
  const standDeployStart = opts.standDeployStart ?? null;

  const accelDur = Math.max(2.6, (pi / 2) * def.cruiseSpeed / (def.maxAccel * 0.80));
  const brakeDur = Math.max(2.2, (pi / 2) * def.cruiseSpeed / (def.maxBrake * 0.80));
  const segments = opts.segments || [
    { duration: 0.9, fromSpeed: 0, toSpeed: 0, mode: 'hold' },
    { duration: accelDur, fromSpeed: 0, toSpeed: def.cruiseSpeed, mode: 'accel' },
    { duration: 2.0, fromSpeed: def.cruiseSpeed, toSpeed: def.cruiseSpeed, mode: 'hold' },
    { duration: brakeDur, fromSpeed: def.cruiseSpeed, toSpeed: 0, mode: 'brake' },
    { duration: 1.0, fromSpeed: 0, toSpeed: 0, mode: 'hold' },
  ];
  const table = buildMotionTable({
    segments,
    startX: opts.startX ?? 0,
    startZ: opts.startZ ?? 0,
    startYaw: opts.startYaw ?? 0,
    curvature: opts.curvature ?? 0,
  });

  // Automatically determine safe kickstand deploy window after final stop if not specified.
  const autoDeployStart = standDeployStart ?? Math.max(table.duration - 0.85, table.segments[table.segments.length - 1].t0 + 0.10);

  const at = (t) => {
    const m = table.sample(t);
    const latAccel = m.speed * m.speed * m.curvature;
    // Centripetal lean INTO the turn: left turn (latAccel > 0) leans LEFT (roll < 0)!
    const rawLean = -Math.atan(latAccel / G_ACCEL);
    const roll = clamp(rawLean, -maxLeanRad, maxLeanRad);
    // Braking fork dive (a < 0 -> pitch > 0 nose down); gentle rear squat under accel (a > 0 -> pitch < 0).
    const pitch = -(m.accel / G_ACCEL) * diveDegPerG * DEG;
    const steer = Math.atan(wheelbase * m.curvature);
    const wheelRoll = m.s / wheelRadius;
    // Kickstand smoothly retracts BEFORE roll-off and deploys ONLY AFTER full stop (v = 0)!
    let kickstand = 0;
    if (m.speed < 0.01) {
      if (m.t < standRetractEnd) {
        kickstand = 1 - cosEase(clamp(m.t / Math.max(0.1, standRetractEnd), 0, 1));
      } else if (m.t >= autoDeployStart && m.t <= table.duration) {
        kickstand = cosEase(clamp((m.t - autoDeployStart) / 0.55, 0, 1));
      }
    }
    return {
      ...m,
      kind,
      category: 'two_wheeler',
      y: 0,
      pitch,
      roll,
      steer,
      wheelRoll,
      wheelRadius,
      latAccel,
      kickstand,
      doorOpen: 0,
    };
  };

  const apply = (vehicle, t) => {
    const st = at(t);
    // D10: Lean around tire ground line (y = 0) with rounded-crown lift; braking fork dive moves sprung frame while tires stay flush at y = 0!
    vehicle.position.set(st.x, 0, st.z);
    vehicle.rotation.order = 'YXZ';
    if (vehicle.userData?.api?.setSuspension) {
      vehicle.rotation.set(0, st.yaw, st.roll);
      vehicle.userData.api.setSuspension(st.pitch, st.roll, 0);
    } else {
      vehicle.rotation.set(st.pitch, st.yaw, st.roll);
    }
    vehicle.userData?.api?.setRoll?.(st.wheelRoll);
    vehicle.userData?.api?.setSteer?.(st.steer);
    vehicle.userData?.api?.setKickstand?.(st.kickstand);
    return st;
  };

  return { kind, category: 'two_wheeler', duration: table.duration, at, apply, spec: { ...def, wheelbase, wheelRadius } };
}

// ── 3. Watercraft (Rowboat & Harbor Launch) ──────────────────────────────────

export function planWatercraftMotion(opts = {}) {
  const kind = opts.kind || 'rowboat';
  const def = VEHICLE_PHYSICS_DEFAULTS[kind] || VEHICLE_PHYSICS_DEFAULTS.rowboat;
  const bowRiseDegPerG = opts.bowRiseDegPerG ?? def.bowRiseDegPerG;
  const waveHeave = opts.waveHeave ?? def.waveHeave;
  const waveRollRad = (opts.waveRollDeg ?? def.waveRollDeg) * DEG;
  const waveHz = opts.waveHz ?? def.waveHz;
  const dragCoeff = opts.dragCoeff ?? def.dragCoeff;

  const accelDur = Math.max(2.8, (pi / 2) * def.cruiseSpeed / (def.maxAccel * 0.78));
  const dragDur = Math.max(3.6, (pi / 2) * def.cruiseSpeed / (def.maxBrake * 0.65));
  const segments = opts.segments || [
    { duration: 0.8, fromSpeed: 0, toSpeed: 0, mode: 'hold' },
    { duration: accelDur, fromSpeed: 0, toSpeed: def.cruiseSpeed, mode: 'accel' },
    { duration: 2.0, fromSpeed: def.cruiseSpeed, toSpeed: def.cruiseSpeed, mode: 'hold' },
    { duration: dragDur, fromSpeed: def.cruiseSpeed, toSpeed: 0, mode: 'drag', dragCoeff },
    { duration: 0.8, fromSpeed: 0, toSpeed: 0, mode: 'hold' },
  ];
  const table = buildMotionTable({
    segments,
    startX: opts.startX ?? 0,
    startZ: opts.startZ ?? 0,
    startYaw: opts.startYaw ?? 0,
    curvature: opts.curvature ?? 0,
  });

  // D4: Find rowing window (active during accel & cruise, stopping smoothly before drag coast!)
  const strokePeriod = 2.5; // 24 strokes/min (40% drive, 60% recovery!)
  const driveFrac = 0.40;
  let tRowStart = 0;
  let tRowEnd = 0;
  for (const seg of table.segments) {
    if (seg.mode === 'accel' || (seg.mode === 'hold' && seg.v0 > 0.25)) {
      if (tRowEnd === 0) tRowStart = seg.t0;
      tRowEnd = seg.t1;
    }
  }

  const at = (t) => {
    const m = table.sample(t);
    // D4: Time-driven rowing stroke (24 strokes/min, 40% drive in water, 60% lifted recovery, stops in coast!).
    let oarStroke = 0;
    let oarLift = 0;
    let strokeSurge = 0;
    if (kind === 'rowboat') {
      const rowEnv = tRowEnd > tRowStart
        ? cosEase(clamp((m.t - tRowStart) / 0.45, 0, 1)) * cosEase(clamp((tRowEnd - m.t) / 0.55, 0, 1))
        : 0;
      if (rowEnv > 1e-4) {
        const cyc = ((m.t - tRowStart) % strokePeriod + strokePeriod) % strokePeriod / strokePeriod;
        if (cyc < driveFrac) {
          // Drive phase (0..0.40): blades buried in water (lift = 0), sweeping smoothly catch (-0.38) -> finish (+0.38)!
          const ud = cyc / driveFrac;
          oarStroke = lerp(-0.38, 0.38, cosEase(ud)) * rowEnv;
          oarLift = 0;
          strokeSurge = 0.14 * sin(pi * ud) * rowEnv;
        } else {
          // Recovery phase (0.40..1.00): blades lifted clear of water (lift peaks at 1.0), returning finish -> catch!
          const ur = (cyc - driveFrac) / (1 - driveFrac);
          oarStroke = lerp(0.38, -0.38, cosEase(ur)) * rowEnv;
          oarLift = (sin(pi * ur) ** 2) * rowEnv;
        }
      }
    }
    const effSpeed = m.speed + strokeSurge;
    // Hydrodynamic bow pitch-up on acceleration & planing speed (pitch < 0 = bow UP!).
    const accelPitch = -(m.accel / G_ACCEL) * bowRiseDegPerG * DEG;
    const speedTrim = -0.022 * Math.min(1, (effSpeed / Math.max(0.5, def.cruiseSpeed)) ** 2);
    // Smooth dock envelope so boat rests level (y=0, pitch=0, roll=0) at boarding (t=0) & disembark (t=duration)!
    const dockEnv = cosEase(clamp(m.t / 0.50, 0, 1)) * cosEase(clamp((table.duration - m.t) / 0.50, 0, 1));
    const wavePitch = 0.010 * sin(2 * pi * waveHz * m.t + 0.6) * dockEnv;
    const pitch = accelPitch + speedTrim + wavePitch;
    const heave = waveHeave * sin(2 * pi * waveHz * m.t) * dockEnv;
    const roll = waveRollRad * sin(2 * pi * waveHz * 0.85 * m.t + 1.1) * dockEnv + clamp(effSpeed * effSpeed * m.curvature * 0.08, -0.14, 0.14);
    const propellerSpin = kind === 'harbor_launch' ? m.s * 14.0 : 0;
    const rudder = clamp(-m.curvature * 2.5, -0.55, 0.55);
    return {
      ...m,
      speed: effSpeed,
      kind,
      category: 'watercraft',
      y: heave,
      pitch,
      roll,
      steer: rudder,
      wheelRoll: 0,
      wheelRadius: 0,
      latAccel: effSpeed * effSpeed * m.curvature,
      oarStroke,
      oarLift,
      strokeSurge,
      propellerSpin,
      rudder,
      kickstand: 0,
      doorOpen: 0,
    };
  };

  const apply = (vehicle, t) => {
    const st = at(t);
    vehicle.position.set(st.x, st.y, st.z);
    vehicle.rotation.order = 'YXZ';
    vehicle.rotation.set(st.pitch, st.yaw, st.roll);
    vehicle.userData?.api?.setOarStroke?.(st.oarStroke, st.oarLift, 0);
    vehicle.userData?.api?.setPropellerSpin?.(st.propellerSpin);
    vehicle.userData?.api?.setRudder?.(st.rudder);
    return st;
  };

  return { kind, category: 'watercraft', duration: table.duration, at, apply, spec: { ...def } };
}

// ── 4. Rail Tram Motion ──────────────────────────────────────────────────────

export function planTramMotion(opts = {}) {
  const def = VEHICLE_PHYSICS_DEFAULTS.tram_car;
  const wheelRadius = opts.wheelRadius ?? def.wheelRadius;
  const accelDur = Math.max(3.6, (pi / 2) * def.cruiseSpeed / (def.maxAccel * 0.78));
  const brakeDur = Math.max(3.4, (pi / 2) * def.cruiseSpeed / (def.maxBrake * 0.78));
  const segments = opts.segments || [
    { duration: 0.8, fromSpeed: 0, toSpeed: 0, mode: 'hold' },
    { duration: accelDur, fromSpeed: 0, toSpeed: def.cruiseSpeed, mode: 'accel' },
    { duration: 1.8, fromSpeed: def.cruiseSpeed, toSpeed: def.cruiseSpeed, mode: 'hold' },
    { duration: brakeDur, fromSpeed: def.cruiseSpeed, toSpeed: 0, mode: 'brake' },
    { duration: 1.0, fromSpeed: 0, toSpeed: 0, mode: 'hold' },
  ];
  const table = buildMotionTable({
    segments,
    startX: opts.startX ?? 0,
    startZ: opts.startZ ?? 0,
    startYaw: opts.startYaw ?? 0,
    curvature: opts.curvature ?? 0,
  });

  const at = (t) => {
    const m = table.sample(t);
    const pitch = -(m.accel / G_ACCEL) * def.pitchDegPerG * DEG + brakeStopSettle(m.t, table.segments, def.settleHz, 0.004);
    const wheelRoll = m.s / wheelRadius;
    return {
      ...m,
      kind: 'tram_car',
      category: 'tram',
      y: 0,
      pitch,
      roll: 0,
      steer: 0,
      wheelRoll,
      wheelRadius,
      latAccel: m.speed * m.speed * m.curvature,
      pantograph: opts.pantograph ?? 0.78,
      kickstand: 0,
      doorOpen: 0,
    };
  };

  const apply = (vehicle, t) => {
    const st = at(t);
    // D10 & D12: Wheelsets stay planted on rail tread y = 0; pitch ONLY sprung car body!
    vehicle.position.set(st.x, 0, st.z);
    vehicle.rotation.order = 'YXZ';
    if (vehicle.userData?.api?.setSuspension) {
      vehicle.rotation.set(0, st.yaw, 0);
      vehicle.userData.api.setSuspension(st.pitch, st.roll, 0);
    } else {
      vehicle.rotation.set(st.pitch, st.yaw, st.roll);
    }
    vehicle.userData?.api?.setRoll?.(st.wheelRoll);
    vehicle.userData?.api?.setPantograph?.(st.pantograph);
    return st;
  };

  return { kind: 'tram_car', category: 'tram', duration: table.duration, at, apply, spec: { ...def, wheelRadius } };
}

// ── 5. Handcart Push / Pull Motion ───────────────────────────────────────────

export function planHandcartMotion(opts = {}) {
  const def = VEHICLE_PHYSICS_DEFAULTS.handcart;
  const wheelRadius = opts.wheelRadius ?? def.wheelRadius;
  const liftEnd = opts.liftEnd ?? 0.55;
  const segments = opts.segments || [
    { duration: 0.7, fromSpeed: 0, toSpeed: 0, mode: 'hold' },
    { duration: 1.6, fromSpeed: 0, toSpeed: def.cruiseSpeed, mode: 'accel' },
    { duration: 2.0, fromSpeed: def.cruiseSpeed, toSpeed: def.cruiseSpeed, mode: 'hold' },
    { duration: 1.5, fromSpeed: def.cruiseSpeed, toSpeed: 0, mode: 'brake' },
    { duration: 0.8, fromSpeed: 0, toSpeed: 0, mode: 'hold' },
  ];
  const table = buildMotionTable({
    segments,
    startX: opts.startX ?? 0,
    startZ: opts.startZ ?? 0,
    startYaw: opts.startYaw ?? 0,
    curvature: opts.curvature ?? 0,
  });
  const lowerStart = opts.lowerStart ?? Math.max(table.duration - 0.70, table.segments[table.segments.length - 1].t0 + 0.08);

  const at = (t) => {
    const m = table.sample(t);
    // Lift rear drop-legs cleanly off cobbles before rolling; lower smoothly back to y=0 after stop!
    let lift = 1;
    if (m.t < liftEnd) lift = cosEase(clamp(m.t / Math.max(0.1, liftEnd), 0, 1));
    else if (m.t >= lowerStart) lift = 1 - cosEase(clamp((m.t - lowerStart) / 0.55, 0, 1));
    const vib = m.speed > 0.05 ? 0.0025 * Math.min(1, m.speed / 0.8) * sin(m.s * 24.0) : 0;
    const pitch = lift * def.liftPitchRad + vib;
    const wheelRoll = m.s / wheelRadius;
    return {
      ...m,
      kind: 'handcart',
      category: 'handcart',
      y: lift * def.liftY * 0.25,
      pitch,
      roll: 0,
      steer: 0,
      wheelRoll,
      wheelRadius,
      latAccel: m.speed * m.speed * m.curvature,
      lift,
      kickstand: 0,
      doorOpen: 0,
    };
  };

  const apply = (vehicle, t) => {
    const st = at(t);
    // D11: Rotate cart body cleanly about its axle (y = 0.330, z = 0.160) so wheels have 0.00 mm sink!
    vehicle.position.set(st.x, 0, st.z);
    vehicle.rotation.order = 'YXZ';
    if (vehicle.userData?.api?.setSuspension) {
      vehicle.rotation.set(0, st.yaw, 0);
      vehicle.userData.api.setSuspension(st.pitch, 0, 0);
    } else {
      const axleY = vehicle.userData?.info?.axleY ?? 0.330;
      const axleZ = vehicle.userData?.info?.axleZ ?? 0.160;
      const yLift = axleY - (axleY * cos(st.pitch) - axleZ * sin(st.pitch));
      vehicle.position.y = yLift;
      vehicle.rotation.set(st.pitch, st.yaw, st.roll);
    }
    vehicle.userData?.api?.setRoll?.(st.wheelRoll);
    return st;
  };

  return { kind: 'handcart', category: 'handcart', duration: table.duration, at, apply, spec: { ...def, wheelRadius } };
}

/** Convenience dispatcher building the right physics motion plan for any of the 10 vehicles. */
export function planVehicleMotion(kind, opts = {}) {
  const def = VEHICLE_PHYSICS_DEFAULTS[kind];
  if (!def) throw new RangeError(`planVehicleMotion: unknown vehicle kind "${kind}"`);
  if (def.category === 'road') return planRoadVehicleMotion({ ...opts, kind });
  if (def.category === 'two_wheeler') return planTwoWheelerMotion({ ...opts, kind });
  if (def.category === 'watercraft') return planWatercraftMotion({ ...opts, kind });
  if (def.category === 'tram') return planTramMotion(opts);
  return planHandcartMotion(opts);
}

// ── Vehicle Physics Validation Gate (`auditVehiclePhysics`) ──────────────────

export const VEHICLE_PHYSICS_CODES = Object.freeze([
  'NON_FINITE_STATE',
  'WHEEL_SLIP',
  'EXCESS_ACCEL',
  'EXCESS_BRAKE',
  'WRONG_PITCH_SIGN',
  'WRONG_LEAN_SIGN',
  'KICKSTAND_MOVING',
  'DOOR_OPEN_MOVING',
]);

/**
 * Pure-CPU validation gate for vehicle dynamics trajectories. Accepts either a motion plan
 * `{ kind, category, duration, at(t), spec }` or a pre-sampled array of states with `dt`.
 * Wrapped in `withChecked` so `proveAudit()` planted-fault tests verify real coverage!
 */
export function auditVehiclePhysics(plan, { fps = 60, slipLimit = 0.045 } = {}) {
  const dt = 1 / fps;
  const samples = Array.isArray(plan)
    ? plan
    : Array.from({ length: Math.max(3, Math.ceil(plan.duration * fps) + 1) }, (_, i) => plan.at(Math.min(plan.duration, i * dt)));
  const kind = plan.kind || samples[0]?.kind || 'parked_car';
  const def = VEHICLE_PHYSICS_DEFAULTS[kind] || VEHICLE_PHYSICS_DEFAULTS.parked_car;
  const category = plan.category || samples[0]?.category || def.category;
  const violations = [];
  const add = (code, frame, measured, required, message) => {
    violations.push({ code, frame, kind, measured, required, message });
  };

  let slipChecked = 0;
  let pitchChecked = 0;
  let leanChecked = 0;

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    const nums = [s.x, s.y ?? 0, s.z, s.yaw, s.pitch ?? 0, s.roll ?? 0, s.speed, s.accel, s.wheelRoll ?? 0];
    if (!nums.every(Number.isFinite)) {
      add('NON_FINITE_STATE', i, nums, 'finite', `${kind} frame ${i} has non-finite state`);
      continue;
    }

    // 1. Longitudinal acceleration & braking envelopes.
    if (s.accel > def.maxAccel * 1.15 + 0.05) {
      add('EXCESS_ACCEL', i, Number(s.accel.toFixed(3)), def.maxAccel, `${kind} accel ${s.accel.toFixed(2)} m/s^2 exceeds ${def.maxAccel}`);
    }
    if (s.accel < -(def.maxBrake * 1.15 + 0.05)) {
      add('EXCESS_BRAKE', i, Number(s.accel.toFixed(3)), -def.maxBrake, `${kind} brake ${s.accel.toFixed(2)} m/s^2 exceeds -${def.maxBrake}`);
    }

    // 2. Exact non-slip wheel roll (omega * R == speed) for all wheeled vehicles.
    if (s.wheelRadius > 0 && i > 0 && i < samples.length - 1) {
      slipChecked++;
      const dTheta = (samples[i + 1].wheelRoll - samples[i - 1].wheelRoll) / (2 * dt);
      const wheelV = dTheta * s.wheelRadius;
      const slip = Math.abs(wheelV - s.speed);
      if (slip > slipLimit) {
        add('WHEEL_SLIP', i, Number(slip.toFixed(4)), slipLimit, `${kind} wheel slip ${slip.toFixed(3)} m/s > ${slipLimit}`);
      }
    }

    // 3. Longitudinal squat/dive sign check (except handcart whose pitch is porter handle-lift!).
    if (category !== 'handcart' && Math.abs(s.accel) > 0.35) {
      pitchChecked++;
      if (s.accel > 0.35 && s.pitch > 0.004) {
        add('WRONG_PITCH_SIGN', i, Number(s.pitch.toFixed(4)), '< 0 (nose up)', `${kind} pitched nose-down during acceleration`);
      }
      if (s.accel < -0.35 && category !== 'watercraft' && s.pitch < -0.004) {
        add('WRONG_PITCH_SIGN', i, Number(s.pitch.toFixed(4)), '> 0 (nose down)', `${kind} pitched nose-up during braking`);
      }
    }

    // 4. Lateral curve lean/roll sign check.
    const lat = s.latAccel ?? (s.speed * s.speed * (s.curvature ?? 0));
    if (Math.abs(lat) > 0.35) {
      leanChecked++;
      if (category === 'two_wheeler') {
        // Two-wheelers MUST lean INTO the turn (lat > 0 -> roll < 0).
        if (lat * s.roll > 0.002) {
          add('WRONG_LEAN_SIGN', i, Number(s.roll.toFixed(4)), 'lean into turn', `${kind} leaned outward on curve`);
        }
      } else if (category === 'road') {
        // Suspended 4-wheelers roll OUTWARD away from turn center (lat > 0 -> roll > 0).
        if (lat * s.roll < -0.002) {
          add('WRONG_LEAN_SIGN', i, Number(s.roll.toFixed(4)), 'roll outward', `${kind} rolled inward on curve`);
        }
      }
    }

    // 5. Kickstand & door safety interlocks while moving!
    if ((s.kickstand ?? 0) > 0.05 && s.speed > 0.08) {
      add('KICKSTAND_MOVING', i, { kickstand: s.kickstand, speed: s.speed }, 0, `${kind} moving with kickstand deployed`);
    }
    if ((s.doorOpen ?? 0) > 0.05 && s.speed > 0.15) {
      add('DOOR_OPEN_MOVING', i, { doorOpen: s.doorOpen, speed: s.speed }, 0, `${kind} moving with door open`);
    }
  }

  // D13: Report true, honest checked counts without Math.max(1, ...) padding!
  const checked = { frames: samples.length };
  if (slipChecked > 0) checked.wheelSlip = slipChecked;
  if (pitchChecked > 0) checked.pitch = pitchChecked;
  if (leanChecked > 0) checked.lean = leanChecked;

  return withChecked(
    { ok: violations.length === 0, violations, kind, category },
    checked,
    { name: 'auditVehiclePhysics' },
  );
}
