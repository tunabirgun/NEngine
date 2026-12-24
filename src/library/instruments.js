/**
 * NEngine Mechanical & Precision Instruments Catalog (13 Instruments)
 *
 * Every instrument rests on local y = 0, tags its footprint with `tagProp`, and exposes
 * seek-safe pure mechanical setters on `prop.userData.api`.
 */

import { tagProp } from '../validation/spatial_tags.js';
import { clamp, glide } from '../core/math.js';
import { uid, seat, expose, gripAnchor } from './common.js';
import { bodySpec } from './bodies.js';
import { tagAnchors } from './anchors.js';
import { defineVariants, designRow } from './physical.js';

const pi = Math.PI;
const tau = Math.PI * 2;
const sin = Math.sin;
const cos = Math.cos;

function begin(K, parent, prefix, opts) {
  const name = uid(prefix, opts.name);
  return { name, g: seat(K.anchor(parent, name), opts), m: K.m };
}

function hoop(K, parent, material, x, y, z, r, t, segs = 28) {
  const o = K.ring(parent, material, x, y, z, r, t, segs);
  o.rotation.set(0, 0, 0);
  return o;
}

/**
 * Equal-arm precision brass balance. `setTilt(a)` rocks the beam while pans remain level.
 */
export function createBrassScales(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'BrassScales', opts);
  K.roundedSlab(g, m.walnut, 0, 0, 0, 0.3, 0.03, 0.14, 0.012).name = `${name}.base`;
  K.lathe(
    g,
    m.brass,
    [
      [0, 0.03],
      [0.03, 0.03],
      [0.028, 0.045],
      [0.012, 0.07],
      [0.01, 0.38],
      [0.016, 0.39],
      [0.01, 0.4],
      [0, 0.4],
    ],
    0,
    0,
    0,
    18,
  ).name = `${name}.column`;

  const beam = K.dynamic(g, `${name}.beam`, 0, 0.4, 0);
  K.box(beam, m.brass, 0, 0, 0, 0.44, 0.01, 0.012).name = `${name}.bar`;
  K.egg(beam, m.gold, 0, 0.004, 0, 0.012, 0.012, 0.012, 10).name = `${name}.fulcrum`;
  K.rod(beam, m.gold, [0, 0.008, 0], [0, 0.06, 0], 0.0025, 6).name = `${name}.pointer`;

  const pans = [-1, 1].map((sx) => {
    const pan = K.dynamic(beam, `${name}${sx < 0 ? '.panL' : '.panR'}`, sx * 0.2, 0, 0);
    K.lathe(
      pan,
      m.brass,
      [
        [0, -0.2],
        [0.05, -0.2],
        [0.06, -0.188],
        [0.058, -0.186],
        [0.048, -0.196],
        [0, -0.196],
      ],
      0,
      0,
      0,
      20,
    ).name = `${name}.dish`;
    for (let i = 0; i < 3; i++) {
      const a = (i * tau) / 3 + 0.5;
      K.rod(pan, m.gold, [0, -0.004, 0], [cos(a) * 0.057, -0.187, sin(a) * 0.057], 0.0012, 5).name = `${name}.hanger`;
    }
    return pan;
  });

  function setTilt(a) {
    const t = clamp(a, -0.2, 0.2);
    beam.rotation.z = t;
    for (const pan of pans) pan.rotation.z = -t;
  }
  tagProp(g, { id: name, key: true, instrument: true, ...bodySpec(g, INSTRUMENT_VARIANTS['instrument.brass_scales']) });
  return expose(g, { setTilt }, { beam, panL: pans[0], panR: pans[1] }, { panDropY: 0.204 });
}

/**
 * Marble funnel, escapement counting wheel, and deep void-drop chute.
 */
export function createMarbleFunnelCounter(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'MarbleFunnelCounter', opts);
  const count = 5;
  const railEnd = [0.17, 0.6, 0.05];
  const chuteTop = 0.44;

  K.roundedSlab(g, m.walnut, 0, 0, 0, 0.56, 0.06, 0.4, 0.012).name = `${name}.base`;
  for (const sx of [-1, 1]) {
    K.boxOn(g, m.walnut, sx * 0.21, 0.06, -0.14, 0.04, 1.02, 0.04).name = `${name}.post`;
  }
  K.box(g, m.walnut, 0, 0.94, -0.14, 0.46, 0.04, 0.03).name = `${name}.crossbar`;
  K.rod(g, m.brass, [0, 0.94, -0.125], [0, 0.94, -0.03], 0.006, 8).name = `${name}.bracket`;
  K.ring(g, m.brass, 0, 0.94, 0, 0.034, 0.005, 20).name = `${name}.collar`;
  K.lathe(
    g,
    m.brass,
    [
      [0.018, 0.86],
      [0.024, 0.86],
      [0.165, 1.05],
      [0.165, 1.06],
      [0.158, 1.06],
      [0.018, 0.868],
      [0.018, 0.86],
    ],
    0,
    0,
    0,
    32,
  ).name = `${name}.funnel`;
  for (const dz of [-0.014, 0.014]) {
    K.rod(g, m.steel, [0.0, 0.845, dz + 0.01], [railEnd[0], railEnd[1], railEnd[2] + dz], 0.003, 6).name = `${name}.rail`;
  }
  K.rod(g, m.steel, [0.09, 0.06, 0.03], [0.09, 0.725, 0.03], 0.004, 6).name = `${name}.railStay`;

  const wheel = K.dynamic(g, `${name}.wheel`, 0.17, 0.53, -0.02);
  const disc = K.cyl(wheel, m.brass, 0, 0, 0, 0.07, 0.014, 28);
  disc.rotation.x = pi / 2;
  for (let i = 0; i < 10; i++) {
    K.box(
      wheel,
      m.ink2,
      sin((i * tau) / 10) * 0.058,
      cos((i * tau) / 10) * 0.058,
      0.0076,
      0.004,
      0.012,
      0.001,
    ).rotation.z = -(i * tau) / 10;
  }
  K.rod(g, m.walnut, [0.17, 0.06, -0.045], [0.17, 0.53, -0.045], 0.012, 8).name = `${name}.wheelPost`;
  K.rod(g, m.steel, [0.17, 0.53, -0.05], [0.17, 0.53, 0.0], 0.004, 6).name = `${name}.axle`;

  const cx = railEnd[0] + 0.03;
  const cz = railEnd[2];
  const half = 0.06;
  const wall = 0.008;
  for (const sx of [-1, 1]) {
    K.boxOn(g, m.night, cx + sx * (half - wall / 2), 0.06, cz, wall, chuteTop - 0.06, 2 * half).name = `${name}.chuteWall`;
    K.boxOn(g, m.night, cx, 0.06, cz + sx * (half - wall / 2), 2 * half - 2 * wall, chuteTop - 0.06, wall).name = `${name}.chuteWall`;
    K.rod(g, m.brass, [cx - half, chuteTop, cz + sx * half], [cx + half, chuteTop, cz + sx * half], 0.004, 6).name = `${name}.bezel`;
    K.rod(g, m.brass, [cx + sx * half, chuteTop, cz - half], [cx + sx * half, chuteTop, cz + half], 0.004, 6).name = `${name}.bezel`;
  }
  K.boxOn(g, m.night, cx, 0.06, cz, 2 * half - 2 * wall, 0.004, 2 * half - 2 * wall).name = `${name}.chuteFloor`;

  const marbles = [];
  for (let i = 0; i < count; i++) {
    const marble = K.dynamic(g, `${name}.marble.${i}`, 0, 0, 0);
    K.egg(marble, i % 2 ? m.ironGall : m.gold, 0, 0, 0, 0.011, 0.011, 0.011, 10).name = `${name}.ball`;
    marbles.push(marble);
  }
  const returnPts = [
    [cx, 0.08, cz],
    [cx, 0.08, -0.14],
    [0.21, 0.24, -0.14],
    [0.21, 0.94, -0.14],
    [0.14, 1.055, -0.14],
    [0.0, 1.06, -0.14],
    [0.0, 1.053, -0.136],
  ];
  K.pipe(g, m.brass, returnPts, 0.014, 8).name = `${name}.returnTube`;
  const returnCurve = new K.T.CatmullRomCurve3(returnPts.map(([x, y, z]) => new K.T.Vector3(x, y, z)), false, 'centripetal', 0.5);
  const _retPt = new K.T.Vector3();

  function setProgress(u) {
    for (let i = 0; i < count; i++) {
      const phase = u - i / count;
      const f = phase - Math.floor(phase);
      const marble = marbles[i];
      marble.visible = true;
      if (f < 0.4) {
        const k = f / 0.4;
        const r = 0.13 * (1 - k) ** 1.5 + 0.006;
        const a = -pi / 2 + 7.5 * pi * k * k;
        marble.position.set(cos(a) * r, 0.868 + (r - 0.006) * 1.34 + 0.011, sin(a) * r);
      } else if (f < 0.46) {
        const k = glide(0.4, 0.46, f);
        marble.position.set(-0.006 * (1 - k), 0.879 - 0.024 * k, 0.01 * k);
      } else if (f < 0.72) {
        const k = (f - 0.46) / 0.26;
        const e = k * k * (0.4 + 0.6 * k);
        marble.position.set(railEnd[0] * e, 0.855 + (railEnd[1] + 0.012 - 0.855) * e, 0.01 + (railEnd[2] - 0.01) * e);
      } else if (f < 0.82) {
        const k = (f - 0.72) / 0.1;
        const dropH = railEnd[1] + 0.012 - 0.08;
        marble.position.set(railEnd[0] + (cx - railEnd[0]) * glide(0, 0.6, k), railEnd[1] + 0.012 - dropH * k * k, railEnd[2]);
      } else {
        returnCurve.getPoint(clamp((f - 0.82) / 0.18), _retPt);
        marble.position.copy(_retPt);
      }
    }
    const fed = u * count - 0.6 * count;
    const whole = Math.floor(fed);
    wheel.rotation.z = (-(whole + glide(0, 0.22, fed - whole)) * tau) / 10;
  }
  setProgress(0);
  tagProp(g, { id: name, key: true, instrument: true, ...bodySpec(g, INSTRUMENT_VARIANTS['instrument.marble_funnel']) });
  return expose(g, { setProgress }, { funnelMouth: K.anchor(g, `${name}.mouth`, 0, 1.08, 0) }, { marbles: count, chuteTop });
}

/**
 * Electromagnetic relay breadboard with 12 latched armatures and pilot lamps.
 */
export function createRelayBoard(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'RelayBoard', opts);
  const lampOn = m.amber.clone();
  const lampOff = m.amber.clone();
  lampOn.emissiveIntensity = 0.9;
  lampOff.emissiveIntensity = 0.04;

  K.roundedSlab(g, m.walnut, 0, 0, 0, 0.46, 0.025, 0.3, 0.01).name = `${name}.base`;
  K.boxOn(g, m.slate, 0, 0.025, 0, 0.42, 0.006, 0.26).name = `${name}.board`;

  const relays = [];
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 4; c++) {
      const x = -0.15 + c * 0.1;
      const z = -0.085 + r * 0.085;
      K.cylOn(g, m.copper, x, 0.031, z, 0.012, 0.03, 14).name = `${name}.coil`;
      K.cylOn(g, m.steel, x, 0.031, z, 0.004, 0.036, 8).name = `${name}.core`;
      K.boxOn(g, m.steel, x + 0.024, 0.031, z, 0.004, 0.044, 0.014).name = `${name}.yoke`;
      const arm = K.dynamic(g, `${name}.armature.${relays.length}`, x + 0.024, 0.076, z);
      arm.userData.nxAnimated = true;
      K.box(arm, m.steel, -0.017, 0, 0, 0.038, 0.003, 0.012).name = `${name}.armaturePlate`;
      K.rod(g, m.brass, [x - 0.022, 0.031, z + 0.022], [x - 0.022, 0.07, z + 0.022], 0.002, 6).name = `${name}.contact`;
      const lamp = K.egg(g, lampOff, x, 0.037, z + 0.034, 0.006, 0.006, 0.006, 8);
      lamp.name = `${name}.lamp`;
      lamp.userData.nxNoBake = true;
      lamp.userData.nxAnimated = true;
      relays.push({ arm, lamp });
    }
  }
  for (let c = 0; c < 3; c++) {
    K.pipe(
      g,
      m.copper,
      [
        [-0.15 + c * 0.1, 0.034, -0.11],
        [-0.1 + c * 0.1, 0.05, -0.118],
        [-0.05 + c * 0.1, 0.034, -0.11],
      ],
      0.0016,
      6,
    ).name = `${name}.wire`;
  }

  function setRelay(i, on) {
    const relay = relays[i];
    if (!relay) return;
    relay.arm.rotation.z = on ? 0 : 0.2;
    relay.lamp.material = on ? lampOn : lampOff;
  }
  function setPattern(bits) {
    for (let i = 0; i < relays.length; i++) setRelay(i, Boolean((bits >> i) & 1));
  }
  setPattern(0);
  tagProp(g, { id: name, key: true, instrument: true, ...bodySpec(g, INSTRUMENT_VARIANTS['instrument.relay_board']) });
  return expose(g, { setRelay, setPattern }, {}, { relays: relays.length });
}

/**
 * Steel tuning fork mounted on an open wooden resonance box.
 */
export function createTuningFork(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'TuningFork', opts);
  K.boxOn(g, m.oak, 0, 0, 0, 0.18, 0.006, 0.07).name = `${name}.boxFloor`;
  K.boxOn(g, m.oak, 0, 0.044, 0, 0.18, 0.006, 0.07).name = `${name}.boxLid`;
  for (const sz of [-1, 1]) {
    K.boxOn(g, m.oak, 0, 0.006, sz * 0.032, 0.18, 0.038, 0.006).name = `${name}.boxSide`;
  }
  K.cylOn(g, m.steel, 0, 0.05, 0, 0.004, 0.036, 10).name = `${name}.stem`;
  K.boxOn(g, m.steel, 0, 0.086, 0, 0.031, 0.012, 0.007).name = `${name}.bridge`;
  const tines = [-1, 1].map((sx) => {
    const tine = K.dynamic(g, `${name}${sx < 0 ? '.tineL' : '.tineR'}`, sx * 0.012, 0.098, 0);
    K.boxOn(tine, m.steel, 0, 0, 0, 0.007, 0.13, 0.007).name = `${name}.tine`;
    return tine;
  });

  function setVibration(phase, amp = 1) {
    const a = 0.012 * amp * sin(phase);
    tines[0].rotation.z = a;
    tines[1].rotation.z = -a;
  }
  tagProp(g, { id: name, key: Boolean(opts.key), instrument: true, ...bodySpec(g, INSTRUMENT_VARIANTS['instrument.tuning_fork']) });
  return expose(g, { setVibration }, {}, { tipY: 0.228 });
}

/**
 * Exact pin-in-slot driven angle of an external `n`-slot Geneva wheel for continuous driver angle `theta`.
 */
export function genevaAngle(theta, n = 4, centre = 0.06) {
  const r = centre * sin(pi / n);
  const step = tau / n;
  const half = pi / 2 - pi / n;
  const turns = Math.floor((theta + pi) / tau);
  const phi = theta - turns * tau;
  let progress;
  if (phi <= -half) progress = 0;
  else if (phi >= half) progress = step;
  else progress = Math.atan2(r * sin(phi), centre - r * cos(phi)) + step / 2;
  return turns * step + progress;
}

/**
 * Geneva drive indexing a paper tape between supply and take-up reels.
 */
export function createGenevaTapeMechanism(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'GenevaTape', opts);
  const n = 4;
  const a = 0.06;
  const crank = a * sin(pi / n);
  const R = a * cos(pi / n);
  const pinR = 0.004;
  const deck = 0.024;

  K.roundedSlab(g, m.walnut, 0, 0, 0, 0.36, 0.02, 0.24, 0.01).name = `${name}.base`;
  K.boxOn(g, m.brass, 0, 0.02, 0, 0.32, 0.004, 0.2).name = `${name}.plate`;

  const driver = K.dynamic(g, `${name}.driver`, -0.03, deck, 0.045);
  K.cylOn(driver, m.brass, 0, 0, 0, 0.026, 0.006, 24).name = `${name}.driverDisc`;
  K.boxOn(driver, m.brass, crank / 2, 0.006, 0, crank, 0.004, 0.012).name = `${name}.crank`;
  K.cylOn(driver, m.steel, crank, 0.006, 0, pinR, 0.016, 10).name = `${name}.pin`;
  K.cylOn(driver, m.steel, 0, 0.006, 0, 0.005, 0.02, 10).name = `${name}.driverArbor`;

  const wheel = K.dynamic(g, `${name}.geneva`, -0.03 + a, deck, 0.045);
  const outline = [];
  const step = tau / n;
  const w = pinR + 0.0008;
  const rIn = a - crank - pinR - 0.0012;
  const delta = Math.asin(w / R);
  for (let j = 0; j < n; j++) {
    const lam = pi + step / 2 + j * step;
    const dx = cos(lam);
    const dz = sin(lam);
    outline.push([cos(lam - step / 2) * R * 0.7, sin(lam - step / 2) * R * 0.7]);
    outline.push([cos(lam - delta) * R, sin(lam - delta) * R]);
    outline.push([dx * rIn + dz * w, dz * rIn - dx * w]);
    outline.push([dx * rIn - dz * w, dz * rIn + dx * w]);
    outline.push([cos(lam + delta) * R, sin(lam + delta) * R]);
  }
  K.extrudePlan(wheel, m.gold, outline, 0.008, 0.014).name = `${name}.genevaWheel`;
  K.cylOn(wheel, m.steel, 0, 0, 0, 0.005, 0.03, 10).name = `${name}.genevaArbor`;

  const reels = [-1, 1].map((sx) => {
    const reel = K.dynamic(g, `${name}${sx < 0 ? '.reelSupply' : '.reelTake'}`, sx * 0.1, deck, -0.055);
    K.cylOn(reel, m.brass, 0, 0, 0, 0.04, 0.003, 24).name = `${name}.flange`;
    K.cylOn(reel, m.paper, 0, 0.003, 0, sx < 0 ? 0.034 : 0.022, 0.016, 24).name = `${name}.spool`;
    K.cylOn(reel, m.brass, 0, 0.019, 0, 0.04, 0.003, 24).name = `${name}.flange`;
    for (let i = 0; i < 3; i++) {
      K.cylOn(reel, m.ink2, cos((i * tau) / 3) * 0.024, 0.022, sin((i * tau) / 3) * 0.024, 0.005, 0.0008, 8);
    }
    return reel;
  });
  K.boxOn(g, m.paper, 0, deck + 0.004, -0.019, 0.2, 0.014, 0.0012).name = `${name}.tape`;
  K.boxOn(g, m.steel, 0, deck, -0.012, 0.03, 0.022, 0.012).name = `${name}.readHead`;

  function setAngle(theta) {
    const omega = genevaAngle(theta, n, a);
    driver.rotation.y = -theta;
    wheel.rotation.y = omega;
    reels[0].rotation.y = -omega * 1.5;
    reels[1].rotation.y = -omega * 1.5;
  }
  setAngle(0);
  tagProp(g, { id: name, key: true, instrument: true, ...bodySpec(g, INSTRUMENT_VARIANTS['instrument.geneva_tape']) });
  return expose(g, { setAngle }, { driver, wheel }, { slots: n });
}

/**
 * Three-stylus kymograph drum recorder.
 */
export function createPolygraphDrum(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'PolygraphDrum', opts);
  K.roundedSlab(g, m.walnut, 0, 0, 0, 0.36, 0.03, 0.2, 0.01).name = `${name}.base`;
  K.boxOn(g, m.brass, -0.11, 0.03, 0.02, 0.1, 0.07, 0.1).name = `${name}.clockwork`;
  K.cylOn(g, m.steel, -0.11, 0.1, 0.02, 0.012, 0.012, 12).name = `${name}.windingKey`;

  const drum = K.dynamic(g, `${name}.drum`, 0.07, 0.03, 0);
  K.cylOn(drum, m.brass, 0, 0, 0, 0.064, 0.008, 28).name = `${name}.flangeLower`;
  K.cylOn(drum, m.ruledPaper, 0, 0.008, 0, 0.06, 0.16, 32).name = `${name}.chart`;
  K.cylOn(drum, m.brass, 0, 0.168, 0, 0.064, 0.008, 28).name = `${name}.flangeUpper`;
  K.cylOn(drum, m.steel, 0, 0.176, 0, 0.006, 0.03, 8).name = `${name}.spindle`;
  K.cylOn(g, m.steel, -0.03, 0.03, -0.07, 0.006, 0.19, 8).name = `${name}.stylusPost`;

  const styli = [0.07, 0.115, 0.16].map((y, i) => {
    const arm = K.dynamic(g, `${name}.stylus.${i}`, -0.03, y, -0.07);
    const reach = Math.hypot(0.1, 0.07) - 0.061;
    arm.rotation.y = -Math.atan2(0.07, 0.1);
    K.rod(arm, i === 1 ? m.ironGall : m.steel, [0, 0, 0], [reach, 0, 0], 0.0022, 6).name = `${name}.stylusArm`;
    K.egg(arm, m.ink2, reach, 0, 0, 0.003, 0.003, 0.003, 6).name = `${name}.stylusTip`;
    return { arm, rest: -Math.atan2(0.07, 0.1) };
  });

  function setTime(t) {
    drum.rotation.y = -0.35 * t;
    styli.forEach((st, i) => {
      const signal =
        0.6 * sin(tau * (0.31 + 0.07 * i) * t + i * 1.9) +
        0.4 * sin(tau * (0.83 + 0.11 * i) * t + i * 0.7);
      st.arm.rotation.z = 0.05 * signal;
      st.arm.rotation.y = st.rest;
    });
  }
  setTime(0);
  tagProp(g, { id: name, key: true, instrument: true, ...bodySpec(g, INSTRUMENT_VARIANTS['instrument.polygraph_drum']) });
  return expose(g, { setTime }, { drum }, {});
}

/**
 * Three stacked hoppers feeding one another with a glass return lift tube.
 */
export function createRecursiveBinHopper(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'RecursiveBinHopper', opts);
  const count = 8;
  const tiers = [
    [1.28, 0.17],
    [0.94, 0.14],
    [0.6, 0.11],
  ];

  K.roundedSlab(g, m.walnut, 0, 0, 0, 0.6, 0.06, 0.44, 0.012).name = `${name}.base`;
  for (const sx of [-1, 1]) {
    K.boxOn(g, m.walnut, sx * 0.24, 0.06, -0.16, 0.04, 1.42, 0.04).name = `${name}.post`;
  }
  K.box(g, m.walnut, 0, 1.46, -0.16, 0.52, 0.04, 0.04).name = `${name}.lintel`;
  for (const [y, r] of tiers) {
    K.lathe(
      g,
      m.brass,
      [
        [0.02, y - 0.2],
        [0.026, y - 0.2],
        [r, y],
        [r, y + 0.012],
        [r - 0.007, y + 0.012],
        [0.02, y - 0.19],
        [0.02, y - 0.2],
      ],
      0,
      0,
      0,
      28,
    ).name = `${name}.hopper`;
    K.rod(g, m.brass, [0, y - 0.06, -0.145], [0, y - 0.06, -(r * 0.55)], 0.006, 8).name = `${name}.stay`;
  }
  K.lathe(
    g,
    m.bronzeDark,
    [
      [0, 0.06],
      [0.13, 0.06],
      [0.15, 0.2],
      [0.142, 0.2],
      [0.124, 0.07],
      [0, 0.07],
    ],
    0,
    0,
    0,
    24,
  ).name = `${name}.bin`;
  K.pipe(
    g,
    m.clearGlass,
    [
      [0.14, 0.1, 0.06],
      [0.22, 0.16, 0.08],
      [0.25, 0.7, 0.08],
      [0.25, 1.3, 0.08],
      [0.2, 1.42, 0.05],
      [0.06, 1.4, 0.02],
    ],
    0.016,
    10,
  ).name = `${name}.liftTube`;

  const marbles = [];
  for (let i = 0; i < count; i++) {
    const marble = K.dynamic(g, `${name}.marble.${i}`, 0, 0, 0);
    K.egg(marble, i % 3 === 0 ? m.ironGall : m.gold, 0, 0, 0, 0.011, 0.011, 0.011, 10).name = `${name}.ball`;
    marbles.push(marble);
  }
  const lift = [
    [0.14, 0.1, 0.06],
    [0.22, 0.16, 0.08],
    [0.25, 0.7, 0.08],
    [0.25, 1.3, 0.08],
    [0.2, 1.42, 0.05],
    [0.06, 1.4, 0.02],
    [0.03, 1.3, 0.0],
  ];
  const liftCurve = new K.T.CatmullRomCurve3(lift.map(([x, y, z]) => new K.T.Vector3(x, y, z)), false, 'centripetal', 0.5);
  const _hopPt = new K.T.Vector3();
  function setProgress(u) {
    for (let i = 0; i < count; i++) {
      const phase = u - i / count;
      const f = phase - Math.floor(phase);
      const marble = marbles[i];
      if (f < 0.6) {
        const k = (f / 0.6) * 3;
        const tier = Math.min(2, Math.floor(k));
        const t = k - tier;
        const [y, r] = tiers[tier];
        const entryEnd = 0.16;
        const ang0 = i * 0.9 + tier;
        const rad0 = r - 0.02;
        const entryY = y - 0.19 + (rad0 - 0.004) * (0.2 / (r - 0.02)) + 0.014;
        if (t < entryEnd) {
          const e = glide(0, entryEnd, t);
          const fromX = tier === 0 ? lift[lift.length - 1][0] : 0;
          const fromY = tier === 0 ? lift[lift.length - 1][1] : tiers[tier - 1][0] - 0.19;
          const fromZ = tier === 0 ? lift[lift.length - 1][2] : 0;
          marble.position.set(
            fromX + (cos(ang0) * rad0 - fromX) * e,
            fromY + (entryY - fromY) * e,
            fromZ + (sin(ang0) * rad0 - fromZ) * e,
          );
        } else {
          const s = (t - entryEnd) / (1 - entryEnd);
          const rad = rad0 * (1 - s) ** 1.4;
          const ang = 5 * pi * s * s + ang0;
          const spiralY = y - 0.19 + Math.max(0, rad - 0.004) * (0.2 / (r - 0.02)) + 0.014 * (1 - s * s);
          marble.position.set(cos(ang) * rad, spiralY, sin(ang) * rad);
        }
      } else if (f < 0.68) {
        const t = (f - 0.6) / 0.08;
        const e = glide(0, 1, t);
        const startY = tiers[2][0] - 0.19;
        marble.position.set(lift[0][0] * e, startY + (lift[0][1] - startY) * (t * t), lift[0][2] * e);
      } else {
        liftCurve.getPoint(clamp((f - 0.68) / 0.32), _hopPt);
        marble.position.copy(_hopPt);
      }
    }
  }
  setProgress(0);
  tagProp(g, { id: name, key: true, instrument: true, ...bodySpec(g, INSTRUMENT_VARIANTS['instrument.bin_hopper']) });
  return expose(g, { setProgress }, {}, { marbles: count, tiers: tiers.length });
}

/**
 * Standing cheval glass mirror with planar reflection metadata (`userData.nxMirror`). `age` from 0 to 1 greys the silver;
 * `beyond` is the colour, or low and high colour, of what lies past the end of the scene.
 */
export function createChevalOpticalMirror(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'ChevalMirror', opts);
  const { width = 0.56, height = 1.36, pivotY = 0.98, age = 0, beyond = null } = opts;

  for (const sx of [-1, 1]) {
    K.boxOn(g, m.walnut, sx * (width / 2 + 0.05), 0, 0, 0.06, 0.05, 0.5).name = `${name}.foot`;
    K.lathe(
      g,
      m.walnut,
      [
        [0, 0.05],
        [0.03, 0.05],
        [0.034, 0.08],
        [0.022, 0.14],
        [0.026, 0.6],
        [0.02, 1.0],
        [0.026, 1.5],
        [0.03, 1.54],
        [0.016, 1.58],
        [0, 1.6],
      ],
      sx * (width / 2 + 0.05),
      0,
      0,
      14,
    ).name = `${name}.post`;
    const knob = K.cyl(g, m.brass, sx * (width / 2 + 0.05), pivotY, 0, 0.016, 0.07, 12);
    knob.rotation.z = pi / 2;
    knob.name = `${name}.pivotKnob`;
  }
  K.box(g, m.walnut, 0, 0.2, 0, width + 0.1, 0.03, 0.03).name = `${name}.stretcher`;

  const tilt = K.dynamic(g, `${name}.tilt`, 0, pivotY, 0);
  const fy = height / 2;
  const fx = width / 2;
  const bar = 0.04;
  for (const sy of [-1, 1]) {
    K.box(tilt, m.walnut, 0, sy * (fy - bar / 2), 0, width, bar, 0.036).name = `${name}.frameRail`;
  }
  for (const sx of [-1, 1]) {
    K.box(tilt, m.walnut, sx * (fx - bar / 2), 0, 0, bar, height - 2 * bar, 0.036).name = `${name}.frameStile`;
  }
  K.box(tilt, m.oak, 0, 0, -0.012, width - 2 * bar, height - 2 * bar, 0.008).name = `${name}.backboard`;
  const face = K.box(tilt, m.mirror, 0, 0, 0.004, width - 2 * bar, height - 2 * bar, 0.004);
  face.name = `${name}.glass`;
  face.userData.nxMirror = { normal: [0, 0, 1], offset: 0.002, age, beyond };
  face.userData.nxNoBake = true;

  function setTilt(a) {
    tilt.rotation.x = clamp(a, -0.35, 0.35);
  }
  setTilt(opts.tilt ?? -0.06);
  tagProp(g, { id: name, key: true, ...bodySpec(g, INSTRUMENT_VARIANTS['instrument.cheval_mirror']) });
  return expose(g, { setTilt }, { face, tilt }, { width, height });
}

/**
 * Pedestal chess table with a brass two-link articulated arm (`setArmTarget`, `reachSquare`).
 */
export function createChessTableSet(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'ChessTable', opts);
  const topY = 0.74;
  const sq = 0.05;
  const boardY = topY + 0.012;
  const L1 = 0.22;
  const L2 = 0.22;

  K.lathe(
    g,
    m.walnut,
    [
      [0, 0],
      [0.2, 0],
      [0.2, 0.03],
      [0.08, 0.07],
      [0.045, 0.14],
      [0.04, 0.6],
      [0.09, 0.68],
      [0.09, 0.7],
      [0, 0.7],
    ],
    0,
    0,
    0,
    24,
  ).name = `${name}.pedestal`;
  K.roundedSlab(g, m.walnut, 0, 0.7, 0, 0.62, 0.04, 0.62, 0.02).name = `${name}.top`;
  K.boxOn(g, m.oak, 0, topY, 0, 0.42, 0.012, 0.42).name = `${name}.board`;

  for (let f = 0; f < 8; f++) {
    for (let r = 0; r < 8; r++) {
      if ((f + r) % 2) continue;
      K.boxOn(g, m.recess, (f - 3.5) * sq, boardY, (r - 3.5) * sq, sq, 0.0012, sq).name = `${name}.square`;
    }
  }
  const piece = (mat, f, r, h) =>
    K.lathe(
      g,
      mat,
      [
        [0, 0],
        [0.014, 0],
        [0.015, 0.006],
        [0.007, 0.014],
        [0.006, h - 0.016],
        [0.011, h - 0.008],
        [0.006, h],
        [0, h],
      ],
      (f - 3.5) * sq,
      boardY + 0.0012,
      (r - 3.5) * sq,
      12,
    );
  for (const [f, r, h, dark] of [
    [4, 0, 0.07, 0],
    [3, 1, 0.045, 0],
    [5, 2, 0.05, 0],
    [2, 3, 0.045, 0],
    [4, 7, 0.07, 1],
    [4, 5, 0.045, 1],
    [6, 5, 0.05, 1],
    [1, 6, 0.045, 1],
  ]) {
    piece(dark ? m.ink2 : m.ash, f, r, h).name = `${name}.piece`;
  }

  const shoulder = [-0.265, topY + 0.2, -0.265];
  K.cylOn(g, m.brass, shoulder[0], topY, shoulder[2], 0.014, 0.2, 12).name = `${name}.armPost`;
  const yaw = K.dynamic(g, `${name}.armYaw`, ...shoulder);
  K.egg(yaw, m.gold, 0, 0, 0, 0.02, 0.02, 0.02, 10).name = `${name}.shoulderJoint`;
  const upper = K.dynamic(yaw, `${name}.upper`, 0, 0, 0);
  K.box(upper, m.brass, 0, 0, L1 / 2, 0.016, 0.016, L1).name = `${name}.upperLink`;
  const elbow = K.dynamic(upper, `${name}.elbow`, 0, 0, L1);
  K.egg(elbow, m.gold, 0, 0, 0, 0.015, 0.015, 0.015, 10).name = `${name}.elbowJoint`;
  K.box(elbow, m.brass, 0, 0, L2 / 2, 0.013, 0.013, L2).name = `${name}.foreLink`;
  const wrist = K.anchor(elbow, `${name}.wrist`, 0, 0, L2);
  for (const sx of [-1, 1]) {
    K.box(wrist, m.steel, sx * 0.008, 0, 0.012, 0.003, 0.012, 0.028).name = `${name}.jaw`;
  }

  function setArmTarget(x, y, z) {
    const dx = x - shoulder[0];
    const dy = y - shoulder[1];
    const dz = z - shoulder[2];
    const flat = Math.hypot(dx, dz);
    const reach = clamp(Math.hypot(flat, dy), 0.06, L1 + L2 - 0.004);
    const lift = Math.atan2(dy, flat) + Math.acos(clamp((L1 * L1 + reach * reach - L2 * L2) / (2 * L1 * reach), -1, 1));
    const bend = Math.acos(clamp((L1 * L1 + L2 * L2 - reach * reach) / (2 * L1 * L2), -1, 1));
    yaw.rotation.y = Math.atan2(dx, dz);
    upper.rotation.x = -lift;
    elbow.rotation.x = pi - bend;
  }
  function reachSquare(file, rank, lift = 0.1) {
    setArmTarget((file - 3.5) * sq, boardY + 0.03 + lift, (rank - 3.5) * sq);
  }
  reachSquare(3, 3, 0.14);
  tagProp(g, { id: name, key: true, instrument: true, ...bodySpec(g, INSTRUMENT_VARIANTS['table.chess_table']) });
  return expose(g, { setArmTarget, reachSquare }, { wrist }, { topY, square: sq, boardY });
}

/**
 * Three nested gimbal rings on a brass fork enclosing a gold core.
 */
export function createToleranceGimbal(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'ToleranceGimbal', opts);
  const cy = 0.19;

  K.lathe(
    g,
    m.walnut,
    [
      [0, 0],
      [0.09, 0],
      [0.09, 0.012],
      [0.06, 0.03],
      [0, 0.03],
    ],
    0,
    0,
    0,
    24,
  ).name = `${name}.base`;
  K.pipe(
    g,
    m.brass,
    [
      [-0.116, cy, 0],
      [-0.116, 0.09, 0],
      [-0.07, 0.04, 0],
      [0, 0.03, 0],
      [0.07, 0.04, 0],
      [0.116, 0.09, 0],
      [0.116, cy, 0],
    ],
    0.006,
    8,
    false,
    36,
  ).name = `${name}.fork`;

  const outer = K.dynamic(g, `${name}.outer`, 0, cy, 0);
  hoop(K, outer, m.brass, 0, 0, 0, 0.1, 0.005).name = `${name}.ringOuter`;
  for (const sx of [-1, 1]) {
    K.rod(outer, m.steel, [sx * 0.1, 0, 0], [sx * 0.118, 0, 0], 0.003, 6).name = `${name}.trunnion`;
  }
  const middle = K.dynamic(outer, `${name}.middle`, 0, 0, 0);
  hoop(K, middle, m.ironGall, 0, 0, 0, 0.082, 0.0045).name = `${name}.ringMiddle`;
  for (const sy of [-1, 1]) {
    K.rod(middle, m.steel, [0, sy * 0.082, 0], [0, sy * 0.097, 0], 0.0025, 6).name = `${name}.pivot`;
  }
  const inner = K.dynamic(middle, `${name}.inner`, 0, 0, 0);
  hoop(K, inner, m.brass, 0, 0, 0, 0.064, 0.004).name = `${name}.ringInner`;
  for (const sx of [-1, 1]) {
    K.rod(inner, m.steel, [sx * 0.064, 0, 0], [sx * 0.079, 0, 0], 0.0022, 6).name = `${name}.pivot`;
  }
  K.egg(inner, m.gold, 0, 0, 0, 0.03, 0.03, 0.03, 16).name = `${name}.core`;
  K.rod(inner, m.steel, [-0.064, 0, 0], [0.064, 0, 0], 0.0018, 6).name = `${name}.axle`;

  function setAngles(a, b, c) {
    outer.rotation.x = a;
    middle.rotation.y = b;
    inner.rotation.x = c;
  }
  function setTime(t) {
    setAngles(0.5 * sin(0.31 * t) + 0.35, 0.7 * sin(0.23 * t + 1.1) + 0.6, 0.9 * sin(0.41 * t + 2.3));
  }
  setTime(0);
  tagProp(g, { id: name, key: true, instrument: true, ...bodySpec(g, INSTRUMENT_VARIANTS['instrument.tolerance_gimbal']) });
  return expose(g, { setAngles, setTime }, { core: inner }, { centreY: cy });
}

/**
 * Pendant bronze ceiling oculus hung on three brass rods from a ceiling rose.
 */
export function createCeilingOculus(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'CeilingOculus', opts);
  const { radius = 0.46, drop = 0.42 } = opts;

  K.lathe(
    g,
    m.bronzeDark,
    [
      [0, 0],
      [0.12, 0],
      [0.11, -0.03],
      [0.04, -0.045],
      [0, -0.045],
    ],
    0,
    0,
    0,
    24,
  ).name = `${name}.rose`;
  K.lathe(
    g,
    m.bronzeDark,
    [
      [radius - 0.04, -drop + 0.08],
      [radius + 0.04, -drop + 0.08],
      [radius + 0.04, -drop + 0.02],
      [radius, -drop],
      [radius - 0.04, -drop + 0.02],
      [radius - 0.04, -drop + 0.08],
    ],
    0,
    0,
    0,
    40,
  ).name = `${name}.ring`;
  K.cyl(g, m.nightGlass, 0, -drop + 0.06, 0, radius - 0.04, 0.006, 40).name = `${name}.glass`;

  for (let i = 0; i < 3; i++) {
    const a = (i * tau) / 3 + 0.4;
    K.rod(g, m.brass, [cos(a) * 0.09, -0.03, sin(a) * 0.09], [cos(a) * radius, -drop + 0.08, sin(a) * radius], 0.005, 6).name = `${name}.rod`;
  }
  for (let i = 0; i < 3; i++) {
    const a = (i * pi) / 3;
    K.rod(
      g,
      m.brass,
      [cos(a) * (radius - 0.04), -drop + 0.05, sin(a) * (radius - 0.04)],
      [-cos(a) * (radius - 0.04), -drop + 0.05, -sin(a) * (radius - 0.04)],
      0.005,
      6,
    ).name = `${name}.mullion`;
  }

  const light = K.anchor(g, `${name}.light`, 0, -drop + 0.02, 0);
  tagProp(g, { id: name, mounted: true, ...bodySpec(g, INSTRUMENT_VARIANTS['decor.ceiling_oculus']) });
  return expose(
    g,
    {},
    { light },
    { light: { color: '#B9CADB', intensity: 9, distance: 7, angle: 0.5, penumbra: 0.7, kind: 'spot' }, radius, drop },
  );
}

/**
 * Upright piano key facade with three octaves of pivoting keys (`pressKey`, `reset`).
 */
export function createPianoKeyFacade(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'PianoKeyFacade', opts);
  const white = 21;
  const pitch = 0.0235;
  const keyY = 0.7;
  const span = white * pitch;

  for (const sx of [-1, 1]) {
    K.boxOn(g, m.walnut, sx * (span / 2 + 0.04), 0, 0.02, 0.04, 0.82, 0.38).name = `${name}.cheek`;
  }
  K.boxOn(g, m.walnut, 0, 0.66, 0.02, span + 0.04, 0.04, 0.36).name = `${name}.keybed`;
  K.boxOn(g, m.walnut, 0, 0, -0.15, span + 0.04, 0.98, 0.03).name = `${name}.back`;
  K.boxOn(g, m.oak, 0, 0.74, -0.105, span + 0.04, 0.16, 0.05).name = `${name}.fallboard`;
  K.boxOn(g, m.gold, 0, 0.83, -0.079, 0.12, 0.012, 0.002).name = `${name}.maker`;
  for (const sx of [-1, 1]) {
    K.boxOn(g, m.walnut, sx * (span / 2 - 0.02), 0, 0.14, 0.05, 0.66, 0.05).name = `${name}.leg`;
  }

  const keys = [];
  for (let i = 0; i < white; i++) {
    const key = K.dynamic(g, `${name}.white.${i}`, -span / 2 + (i + 0.5) * pitch, keyY, -0.08);
    K.boxOn(key, m.ink, 0, 0, 0.07, pitch - 0.0012, 0.018, 0.14).name = `${name}.whiteKey`;
    keys.push({ key, travel: 0.062 });
  }
  for (let i = 0; i < white - 1; i++) {
    if ([2, 6].includes(i % 7)) continue;
    const key = K.dynamic(g, `${name}.black.${i}`, -span / 2 + (i + 1) * pitch, keyY + 0.018, -0.08);
    K.boxOn(key, m.ink2, 0, 0, 0.045, 0.012, 0.012, 0.09).name = `${name}.blackKey`;
    keys.push({ key, travel: 0.05 });
  }

  function pressKey(i, u) {
    if (keys[i]) keys[i].key.rotation.x = keys[i].travel * clamp(u);
  }
  function reset() {
    for (const k of keys) k.key.rotation.x = 0;
  }

  tagProp(g, { id: name, key: true, instrument: true, ...bodySpec(g, INSTRUMENT_VARIANTS['instrument.piano_keys']) });
  return expose(
    g,
    { pressKey, reset },
    { middleKey: keys[10].key },
    { keys: keys.length, whiteKeys: white, keyTopY: keyY + 0.018, playerSpot: [0, 0, 0.62] },
  );
}

/**
 * Hand-cranked balance automaton in brass, walnut, and slate accent: turning the crank
 * spins a spoked flywheel and drives a linkage rocking the twin-pin balance beam.
 */
export function createHandCrankAutomaton(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'HandCrankAutomaton', opts);
  const beamY = 0.42;
  const crankC = [0.17, 0.16, 0.09];
  const crankR = 0.045;

  K.roundedSlab(g, m.walnut, 0, 0, 0, 0.56, 0.04, 0.28, 0.014).name = `${name}.base`;
  K.roundedSlab(g, m.brass, 0, 0.04, 0, 0.5, 0.004, 0.22, 0.01).name = `${name}.deck`;
  K.lathe(
    g,
    m.brass,
    [
      [0, 0.044],
      [0.04, 0.044],
      [0.036, 0.06],
      [0.016, 0.09],
      [0.013, beamY - 0.03],
      [0.022, beamY - 0.012],
      [0.012, beamY],
      [0, beamY],
    ],
    0,
    0,
    0,
    20,
  ).name = `${name}.column`;

  const beam = K.dynamic(g, `${name}.beam`, 0, beamY, 0);
  K.box(beam, m.brass, 0, 0, 0, 0.46, 0.012, 0.016).name = `${name}.bar`;
  K.egg(beam, m.gold, 0, 0.006, 0, 0.014, 0.014, 0.014, 12).name = `${name}.knife`;

  const pin = (mat, collar, x) => {
    const p = K.dynamic(beam, `${name}.pinSeat`, x, 0.006, 0);
    K.lathe(
      p,
      mat,
      [
        [0, 0],
        [0.026, 0],
        [0.028, 0.008],
        [0.016, 0.03],
        [0.02, 0.085],
        [0.013, 0.11],
        [0.017, 0.13],
        [0, 0.142],
      ],
      0,
      0,
      0,
      18,
    ).name = `${name}.pin`;
    if (collar) K.ring(p, m.ironGall, 0, 0.098, 0, 0.0165, 0.0045, 20).name = `${name}.collar`;
    return p;
  };
  const pins = [pin(m.ash, true, -0.19), pin(m.ash, false, 0.19)];

  const flywheel = K.dynamic(g, `${name}.flywheel`, -0.15, 0.17, 0.085);
  hoop(K, flywheel, m.brass, 0, 0, 0, 0.085, 0.01, 36).name = `${name}.rim`;
  for (let i = 0; i < 6; i++) {
    K.rod(flywheel, m.brass, [0, 0, 0], [cos((i * pi) / 3) * 0.08, sin((i * pi) / 3) * 0.08, 0], 0.004, 6).name = `${name}.spoke`;
  }
  const hub = K.cyl(flywheel, m.gold, 0, 0, 0, 0.016, 0.03, 12);
  hub.rotation.x = pi / 2;

  for (const x of [-0.15, crankC[0]]) {
    K.boxOn(g, m.walnut, x, 0.044, 0.05, 0.03, 0.14, 0.02).name = `${name}.bearing`;
  }
  K.rod(g, m.steel, [-0.15, 0.17, 0.04], [-0.15, 0.17, 0.1], 0.005, 8).name = `${name}.flyAxle`;
  K.rod(g, m.steel, [crankC[0], crankC[1], 0.04], [crankC[0], crankC[1], 0.1], 0.005, 8).name = `${name}.crankAxle`;

  const crank = K.dynamic(g, `${name}.crank`, ...crankC);
  K.box(crank, m.brass, crankR / 2, 0, 0, crankR + 0.016, 0.014, 0.008).name = `${name}.crankArm`;
  const knob = K.cyl(crank, m.walnut, crankR, 0, 0.03, 0.01, 0.05, 12);
  knob.rotation.x = pi / 2;
  knob.name = `${name}.crankKnob`;
  const grip = gripAnchor(K, crank, `${name}.crankGrip`, crankR, 0, 0.034, 'handle_grip');

  const link = K.dynamic(g, `${name}.link`, 0, 0, 0);
  const linkBar = K.cyl(link, m.steel, 0, 0, 0, 0.003, 1, 6);
  linkBar.name = `${name}.linkBar`;
  const from = new K.T.Vector3();
  const to = new K.T.Vector3();

  function setCrank(theta) {
    const rock = 0.1 * sin(theta);
    crank.rotation.z = theta;
    flywheel.rotation.z = -3 * theta;
    beam.rotation.z = rock;
    for (const p of pins) p.rotation.z = -rock;
    from.set(crankC[0] + crankR * 0.5 * cos(theta), crankC[1] + crankR * 0.5 * sin(theta), crankC[2] - 0.012);
    to.set(0.12 * cos(rock), beamY + 0.12 * sin(rock), 0.012);
    K.span(linkBar, from, to);
  }
  setCrank(opts.crank ?? 0.6);
  tagProp(g, { id: name, key: true, instrument: true, ...bodySpec(g, INSTRUMENT_VARIANTS['instrument.hand_crank_automaton']) });
  tagAnchors(g, {
    handle: {
      node: grip, y: [1, 0, 0], z: [0, 0, 1], kind: 'crank', motion: 'crank', arm: crankR, min: null, max: null,
      radius: 0.01, length: 0.05, handPose: 'handle_grip',
    },
  });
  return expose(g, { setCrank }, { grip, beam, crank }, { crankRadius: crankR });
}

export const INSTRUMENT_CATALOG = Object.freeze({
  createBrassScales,
  createMarbleFunnelCounter,
  createRelayBoard,
  createTuningFork,
  createGenevaTapeMechanism,
  createPolygraphDrum,
  createRecursiveBinHopper,
  createChevalOpticalMirror,
  createChessTableSet,
  createToleranceGimbal,
  createCeilingOculus,
  createPianoKeyFacade,
  createHandCrankAutomaton,
});

/** Variant rows of the instrument factories. Mechanisms keep their drawn solid parts. */
export const INSTRUMENT_VARIANTS = defineVariants([
  designRow({
    id: 'instrument.brass_scales', family: 'instrument', label: 'Equal-arm brass balance',
    factory: 'createBrassScales', eraStart: 1750, eraEnd: 1950, culture: ['european'], style: 'laboratory',
    size: [0.52, 0.14, 0.46], kg: 3.9, materials: ['walnut', 'brass'],
  }),
  designRow({
    id: 'instrument.marble_funnel', family: 'instrument', label: 'Marble funnel counter',
    factory: 'createMarbleFunnelCounter', eraStart: 1900, eraEnd: null, culture: ['european'], style: 'demonstration',
    size: [0.56, 0.4, 1.08], kg: 19, materials: ['walnut', 'brass', 'steel', 'pine'],
    body: {
      mesh: {
        funnel: { fill: 0.4 }, returnTube: { fill: 0.18 }, chuteWall: { material: 'pine' }, chuteFloor: { material: 'pine' }, ball: { material: 'sodaGlass' },
      },
      material: { ink2: { mode: 'skip' } },
    },
  }),
  designRow({
    id: 'instrument.relay_board', family: 'instrument', label: 'Relay breadboard',
    factory: 'createRelayBoard', eraStart: 1930, eraEnd: 1970, culture: ['american', 'european'], style: 'laboratory',
    size: [0.46, 0.3, 0.078], kg: 5, materials: ['walnut', 'bakelite', 'copper', 'steel', 'brass', 'sodaGlass'],
    body: { mesh: { board: { material: 'bakelite' }, lamp: { material: 'sodaGlass' } } },
  }),
  designRow({
    id: 'instrument.tuning_fork', family: 'instrument', label: 'Tuning fork on a resonance box',
    factory: 'createTuningFork', eraStart: 1830, eraEnd: null, culture: ['european'], style: 'acoustic',
    size: [0.18, 0.07, 0.228], kg: 0.3, materials: ['steel', 'oak'],
  }),
  designRow({
    id: 'instrument.geneva_tape', family: 'instrument', label: 'Geneva-drive tape mechanism',
    factory: 'createGenevaTapeMechanism', eraStart: 1880, eraEnd: 1970, culture: ['european'], style: 'telegraph',
    size: [0.36, 0.24, 0.054], kg: 4.4, materials: ['walnut', 'brass', 'steel', 'paper'],
    body: { material: { ink2: { mode: 'skip' } } },
  }),
  designRow({
    id: 'instrument.polygraph_drum', family: 'instrument', label: 'Kymograph drum recorder',
    factory: 'createPolygraphDrum', eraStart: 1847, eraEnd: 1960, culture: ['german', 'european'], style: 'physiology',
    size: [0.36, 0.2, 0.236], kg: 5.6, materials: ['walnut', 'brass', 'steel', 'paper'],
    body: { mesh: { clockwork: { fill: 0.35 }, chart: { fill: 0.15 }, stylusTip: { mode: 'skip' }, stylusArm: { material: 'steel' } } },
  }),
  designRow({
    id: 'instrument.bin_hopper', family: 'instrument', label: 'Recursive bin hopper',
    factory: 'createRecursiveBinHopper', eraStart: 1900, eraEnd: null, culture: ['european'], style: 'demonstration',
    size: [0.6, 0.44, 1.48], kg: 37, materials: ['walnut', 'brass', 'bronze', 'sodaGlass'],
    body: { mesh: { hopper: { fill: 0.4 }, bin: { fill: 0.6 }, ball: { material: 'sodaGlass' } } },
  }),
  designRow({
    id: 'instrument.cheval_mirror', family: 'instrument', label: 'Standing cheval mirror',
    factory: 'createChevalOpticalMirror', eraStart: 1790, eraEnd: null, culture: ['french', 'british'], style: 'cheval',
    size: [0.73, 0.5, 1.66], range: { w: [0.5, 1.2], d: [0.35, 0.8], h: [1.2, 2.2] }, kg: 19, materials: ['walnut', 'oak', 'sodaGlass', 'brass'],
  }),
  designRow({
    id: 'table.chess_table', family: 'table', label: 'Pedestal chess table with an articulated arm',
    factory: 'createChessTableSet', anchors: [], eraStart: 1770, eraEnd: null, culture: ['european'], style: 'pedestal',
    size: [0.62, 0.62, 1.085], kg: 20.7, materials: ['walnut', 'oak', 'brass', 'steel', 'beech'],
    body: { mesh: { square: { material: 'beech' }, piece: { material: 'beech' } } },
  }),
  designRow({
    id: 'instrument.tolerance_gimbal', family: 'instrument', label: 'Three-ring gimbal',
    factory: 'createToleranceGimbal', eraStart: 1550, eraEnd: null, culture: ['european'], style: 'navigation',
    size: [0.253, 0.18, 0.289], kg: 3.7, materials: ['walnut', 'brass', 'steel'],
    body: { mesh: { ringMiddle: { material: 'steel' } } },
  }),
  designRow({
    id: 'decor.ceiling_oculus', family: 'decor', label: 'Hanging bronze oculus',
    factory: 'createCeilingOculus', eraStart: 1920, eraEnd: null, culture: ['european'], style: 'modernist',
    size: [1, 1, 0.42], kg: 30, materials: ['bronze', 'sodaGlass', 'brass'],
    body: { mesh: { ring: { fill: 0.12 }, rose: { fill: 0.25 } } },
  }),
  designRow({
    id: 'instrument.piano_keys', family: 'instrument', label: 'Three-octave piano key facade',
    factory: 'createPianoKeyFacade', eraStart: 1830, eraEnd: null, culture: ['european'], style: 'upright',
    size: [0.613, 0.38, 0.98], kg: 35.5, materials: ['walnut', 'oak', 'spruce', 'ebony', 'brass'],
    body: { mesh: { whiteKey: { material: 'spruce' }, blackKey: { material: 'ebony' } } },
  }),
  designRow({
    id: 'instrument.hand_crank_automaton', family: 'instrument', label: 'Hand-cranked balance automaton',
    factory: 'createHandCrankAutomaton', anchors: ['handle'], eraStart: 1770, eraEnd: null, culture: ['european'], style: 'automaton',
    size: [0.56, 0.285, 0.579], kg: 16, materials: ['walnut', 'brass', 'steel'],
    body: { mesh: { collar: { material: 'steel' }, pin: { material: 'steel' } } },
  }),
]);
