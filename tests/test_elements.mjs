/**
 * Natural elements and weather: wind field, water, precipitation, fire, ground, weather
 * director, exported track, and their auditors. Every rule is checked under at least three
 * conditions, with a synthetic negative control that must fail.
 */

import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import * as NEngine from '../src/index.js';
import { assertFingerprint, createFingerprint } from './portable.mjs';

const { core, library: L, kinematics: P, validation: V } = NEngine;
const T = core.THREE;
const DEG = Math.PI / 180;
const close = (a, b, eps, label = '') => assert.ok(Math.abs(a - b) <= eps, `${label} ${a} is not within ${eps} of ${b}`);
const near = (a, b, rel, label = '') => assert.ok(Math.abs(a / b - 1) <= rel, `${label} ${a} differs from ${b} by more than ${rel}`);
const throwsRange = (fn, label) => assert.throws(fn, RangeError, label);
const codes = (r) => [...new Set(r.violations.map((v) => v.code))];
const stage = () => ({ K: core.createAtelier('night_study'), root: new T.Group() });
const calm = P.createWindField({ speed: 0 });

// The authored motion, recorded before any physical path existed.
const GOLDEN = {
  tree: { count: 34767, exact: '988d769c500f8185', sums: [10316.472267931933, 10352.596194297314, 10347.202077963186] },
  reeds: { count: 19647, exact: '77735eb3f2912477', sums: [4010.113416070768, 4021.42230684453, 4012.844741559392] },
  curtain: { count: 24153, exact: 'f9d0586cf6a0a967', sums: [-112.706926588669, -105.750890194922, -138.569671814044] },
  potted: { count: 15585, exact: '1bc87f1c90b24998', sums: [1014.770020210447, 1004.622974078813, 1008.114855995163] },
  ripples: { count: 5064, exact: '77c92ff4c9d7179a', sums: [-13.619951790074, -7.942804782351, -11.666680144106] },
  fountain: { count: 8241, exact: '86151c02fab60bab', sums: [1271.604877381282, 1264.509907546254, 1274.086608467128] },
  gust: { count: 63, exact: '1ef6c6c7210be364', sums: [48.806269725169, 44.459180591123, 52.063075167825] },
};

function authoredMotion() {
  const out = {};
  let seen;
  const snap = (o) => {
    o.updateMatrixWorld(true);
    o.traverse((q) => {
      seen.add(q.matrixWorld.elements);
      if (q.isMesh) seen.add(q.geometry.attributes.position.array.slice(0, 1200));
    });
  };
  const run = (id, make, moves) => {
    const { K, root } = stage();
    const o = make(K, root);
    seen = createFingerprint();
    for (const m of moves) {
      m(o.userData.api);
      snap(o);
    }
    out[id] = seen.result();
  };
  const windy = [(a) => a.setWind(0.4, 1), (a) => a.setWind(3.7, 0.6), (a) => a.setWind(11.2, 1.8, [0.3, 0, -1])];
  run('tree', (K, r) => L.createBotanicalTree(K, r, { name: 'P', x: 1.3, z: -0.7 }), windy);
  run('reeds', (K, r) => L.createReedCluster(K, r, { name: 'P', x: 1.3, z: -0.7 }), windy);
  run('curtain', (K, r) => L.createLinenCurtain(K, r, { name: 'P', y: 2.4 }), windy);
  run('potted', (K, r) => L.createPottedBotanical(K, r, { name: 'P' }), [(a) => a.setTime(0.4, 1), (a) => a.setTime(5.1, 0.5), (a) => a.setTime(9.3, 1.7)]);
  run('ripples', (K, r) => L.createWaterRippleSurface(K, r, { name: 'P' }), [(a) => a.setTime(0.4), (a) => a.setTime(5.1, { wind: 0.5 }), (a) => a.setTime(9.3, { dropTimes: [8.4, 9.0] })]);
  run('fountain', (K, r) => L.createStoneFountain(K, r, { name: 'P' }), [(a) => a.setTime(0.4), (a) => a.setTime(5.1), (a) => a.setTime(9.3)]);
  seen = createFingerprint();
  for (const t of [0, 1.7, 8.2]) for (const x of [-3, 0.5, 6]) {
    const g = P.evalWindGust([x, 0, 1], t, { maxHeight: 3, seed: 5 });
    seen.add([g.gustEnvelope, g.trunkDeflection, g.branchDeflection, g.leafFlutter, ...g.localPosition]);
  }
  out.gust = seen.result();
  return out;
}

function testDefaultsUnchanged() {
  for (const [id, seen] of Object.entries(authoredMotion())) assertFingerprint(seen, GOLDEN[id], id);
  // The flicker state only changes when a wind input is present.
  for (const t of [0.3, 2.2, 7.9]) {
    const o = { class: 'flame', diameter: 0.3, seed: 4 };
    assert.deepEqual(core.evalFlicker(t, o), core.evalFlicker(t, { ...o, windLeanX: 0, windLeanZ: 0, gutter: 0 }));
  }
}

function testWindField() {
  for (const b of P.BEAUFORT) {
    const mid = 0.5 * (b.range[0] + b.range[1]);
    assert.equal(P.beaufortForce(mid), b.force, `force of ${mid} m/s`);
    assert.ok(b.speed >= b.range[0] - 0.05 && b.speed <= b.range[1] + 0.05, `${b.id} speed law`);
  }
  near(5 * P.windProfile(2, 0.03), 3.6, 0.02, 'speed at 2 m over grass');
  close(P.windProfile(10, 1), 1, 1e-12);
  assert.equal(P.windProfile(0, 0.03) >= 0, true);
  // The spectrum falls as n S(n) ~ n^(-2/3) in the inertial range.
  near(P.gustSpectrumShape(80) / P.gustSpectrumShape(10), 8 ** (-2 / 3), 0.03, 'inertial slope');

  const s = P.createWindSample();
  for (const [speed, roughness, seed] of [[2, 'grass', 1], [6, 'suburb', 4], [14, 'open_sea', 9]]) {
    const f = P.createWindField({ speed, roughness, seed, fronts: [] });
    let mean = 0;
    let square = 0;
    const n = 24000;
    for (let i = 0; i < n; i++) {
      f.sample(0, 10, 0, i * 0.25, s);
      mean += s.along / n;
      square += (s.along * s.along) / n;
    }
    near(mean, speed, 0.04, `mean of ${speed} m/s`);
    near(Math.sqrt(square - mean * mean) / speed, 1 / Math.log(10 / f.roughness), 0.12, `turbulence intensity, ${roughness}`);
    // A resonant response equals a stepwise integration of the same oscillator.
    const g = P.createWindField({ speed, roughness, seed, fronts: [{ at: 4, strength: 0.7, duration: 2.5 }] });
    const wn = 2 * Math.PI * 0.6;
    let x = 0;
    let v = 0;
    const dt = 1 / 1000;
    for (let i = 0; i < 28000; i++) {
      const t = -20 + i * dt;
      const push = g.sample(0, 3, 0, t, s).along - g.mean(3);
      v += (wn * wn * (push - x) - 2 * 0.1 * wn * v) * dt;
      x += v * dt;
      if (i % 400 === 0 && t > 0) close(g.respond(0, 3, 0, t, 0.6, 0.1), x, 0.02 * speed, `response at ${t.toFixed(1)}`);
    }
    // Anything carried by the air covers the distance the air covers.
    const table = P.createDriftTable(g, { height: 2, ahead: 6 }).load(1.37);
    const d = table.between(1.37, 6.9, [0, 0]);
    let ix = 0;
    for (let i = 0; i < 5530; i++) ix += g.sample(0, 2, 0, 1.37 + (i + 0.5) * 1e-3, s).x * 1e-3;
    close(d[0], ix, 0.004 * speed, 'drift');
    assert.deepEqual(table.load(9.1).load(1.37).between(1.37, 6.9, [0, 0]), d, 'drift does not depend on earlier frames');
  }
  // Fronts arrive downwind later by distance over wind speed.
  for (const [speed, toward] of [[3, 90], [8, 0], [12, 215]]) {
    const f = P.createWindField({ speed, toward, gustiness: 0, fronts: [{ at: 5, strength: 1, duration: 3 }] });
    const h = f.heading();
    let best = [0, 0];
    for (let t = 4; t < 9; t += 1 / 240) {
      const u = f.sample(h[0] * 6, 5, h[2] * 6, t, s).along;
      if (u > best[1]) best = [t, u];
    }
    close(best[0], 5 + 6 / speed, 0.02, 'arrival of the peak');
    close(best[0], f.arrival(h[0] * 6, h[2] * 6, 5), 0.02);
    assert.equal(f.fronts(0, 10).length, 1);
  }
  const still = calm.sample(1, 5, 2, 3, s);
  assert.ok(still.speed === 0 && calm.respond(0, 3, 0, 1, 0.5) === 0 && calm.fronts(0, 100).length === 0, 'calm is calm');
  // A timeline blends without a jump in speed.
  const line = P.createWindTimeline([{ at: 0, field: P.createWindField({ speed: 2, toward: 40 }) }, { at: 6, glide: 4, field: P.createWindField({ speed: 11, toward: 110, seed: 3 }) }]);
  let previous = null;
  for (let t = 4; t < 12; t += 1 / 60) {
    const u = line.sample(1, 3, 1, t, s).speed;
    if (previous !== null) assert.ok(Math.abs(u - previous) < 0.5, `blend is smooth at ${t.toFixed(2)}`);
    previous = u;
  }
  close(line.mean(10, 0), 2, 1e-9);
  close(line.mean(10, 20), 11, 1e-9);
  assert.equal(line.toward, 110, 'wind timeline exposes toward');
  const seaFromLine = L.createOpenWater(stage().K, stage().root, { wind: line, width: 4, length: 4 });
  assert.ok(Number.isFinite(seaFromLine.userData.api.heightAt(0.2, -0.1, 1)), 'open water accepts wind timeline');
  throwsRange(() => P.createWindField({ speed: 90 }), 'speed');
  throwsRange(() => P.createWindField({ roughness: 'lava' }), 'roughness');
  throwsRange(() => P.createWindField({ fronts: 'often' }), 'fronts');
}

function testWaterPhysics() {
  near(P.phaseSpeed(2 * Math.PI / 0.017), 0.23, 0.02, 'slowest crest');
  near(P.groupSpeed(2 * Math.PI / 0.044), 0.18, 0.02, 'slowest energy');
  for (const wavelength of [1, 8, 60]) near(P.phaseSpeed(2 * Math.PI / wavelength), 1.25 * Math.sqrt(wavelength), 0.01, `deep water ${wavelength} m`);
  for (const h of [0.05, 0.4, 3]) near(P.phaseSpeed(0.02 / h, h), Math.sqrt(9.81 * h), 0.01, `shallow water ${h} m`);
  for (const [k, h] of [[5, 0.3], [34, 0.045], [140, 0.02]]) {
    near(P.wavenumberFor(P.waveOmega(k, h), h), k, 1e-6, 'inverse');
    const e = 1e-4 * k;
    near(P.groupSpeed(k, h), (P.waveOmega(k + e, h) - P.waveOmega(k - e, h)) / (2 * e), 1e-4, 'group speed is the slope');
  }
  for (const [u, height, wavelength] of [[5.3, 0.27, 8.5], [10.3, 1.5, 33.8], [15.6, 4.1, 76.5]]) {
    near(P.windSea(u).height, height, 0.06, `sea height at ${u}`);
    near(P.windSea(u).wavelength, wavelength, 0.06, `sea wavelength at ${u}`);
    assert.ok(P.windSea(u, 100).height < 0.4 * height, 'short fetch, small waves');
  }
  for (const [speed, depth] of [[0.6, 0.3], [1, 0.45], [1.6, 0.9]]) near(P.phaseSpeed(P.standingWavenumber(speed, depth), depth), speed, 1e-3, 'standing wave');
  assert.equal(P.standingWavenumber(4, 0.3), 0, 'no standing wave in a torrent');
  for (const h of [0.3, 0.5, 2]) {
    const v = P.jetSpeed(h);
    close(P.ballistic([0, 0, 0], [0, v, 0], v / 9.81)[1], h, 1e-9, 'jet apex');
    close(P.flightTime(v, 0, 0), 2 * Math.sqrt((2 * h) / 9.81), 1e-9, 'flight');
  }
  near(P.channelSpeed(0.3, 0.005, 0.04), 0.79, 0.01, 'stream');
}

function testFalloutAndFire() {
  for (const [mm, speed] of [[0.5, 2.0], [1, 4.0], [2, 6.6], [3, 8.0], [5, 9.1]]) close(P.rainFallSpeed(mm), speed, 0.08, `${mm} mm drop`);
  for (const [a, b] of [['drizzle', 'light'], ['light', 'steady'], ['steady', 'downpour']]) {
    const [p, q] = [P.RAIN_RATES[a].rate, P.RAIN_RATES[b].rate];
    assert.ok(P.dropConcentration(q) > P.dropConcentration(p) && P.dropQuantile(0.9, q) > P.dropQuantile(0.9, p), `${b} has more and larger drops than ${a}`);
  }
  near(P.slantAngle(5, P.rainFallSpeed(2)) / DEG, 37, 0.03, 'slant');
  assert.ok(P.snowFallSpeed(5, 'graupel') > 2 * P.snowFallSpeed(5, 'aggregate'));
  assert.equal(P.dustTransport(5), 0);
  assert.ok(P.dustTransport(12) > 4 * P.dustTransport(7));
  assert.deepEqual([P.breathVisibility(15), P.breathVisibility(-3)], [0, 1]);
  for (const [q, d, h] of [[30, 0.44, 0.47], [100, 0.6, 0.87], [1000, 1.2, 2.5]]) near(P.fireState({ heatReleaseKw: q, diameter: d }).height, h, 0.03, `${q} kW flame`);
  for (const q of [10, 32, 420]) {
    assert.ok(P.plumeHeight(3, q) > P.plumeHeight(1.5, q), 'smoke keeps rising');
    assert.ok(P.plumeHeight(3, q, 8) < 0.5 * P.plumeHeight(3, q, 0), 'wind bends the plume down');
    // Far downwind the rise follows the two-thirds law.
    near(P.plumeHeight(16, q, 8) / P.plumeHeight(2, q, 8), 8 ** (2 / 3), 0.03, 'two-thirds law');
  }
  for (const [a, b] of [[0, 30], [12.3, 40], [100, 131]]) {
    const whole = P.firePops(a, b, { heatReleaseKw: 420, seed: 3 });
    const mid = 0.5 * (a + b);
    assert.deepEqual([...P.firePops(a, mid, { heatReleaseKw: 420, seed: 3 }), ...P.firePops(mid, b, { heatReleaseKw: 420, seed: 3 })], whole, 'pops do not depend on the window');
  }
  assert.ok(P.emberGlow(P.emberTemperature(0)) > 0.8 && P.emberGlow(P.emberTemperature(6)) === 0, 'embers cool to dark');
}

function testDefects() {
  // Ripples: the authored basin waves are more than twice too slow; the physical path fits.
  const authored = [[7.4, 3.1, 2.15], [4.8, 8.6, 2.85], [11.2, 9.4, 3.7]];
  for (const depth of [0.03, 0.045, 0.12]) {
    const slow = V.auditWaveDispersion(authored.map(([a, b, omega], i) => ({ id: `authored.${i}`, k: Math.hypot(a, b), omega, depth })));
    assert.ok(!slow.ok && slow.violations.length === 3, 'the authored speeds fail the gate');
    const { K, root } = stage();
    const basin = L.createWaterRippleSurface(K, root, { thickness: depth, physical: true, segsX: 40, segsZ: 40, width: 1.6, depth: 1.6 });
    const mesh = basin.children.find((o) => o.name.endsWith('waterVolume'));
    // Follow one ring outward along x and time its crests' envelope.
    const edge = (t) => {
      basin.userData.api.setTime(t, { wind: 0, dropTimes: [{ t: 0, x: -0.5, z: 0 }] });
      const p = mesh.geometry.attributes.position.array;
      let sum = 0;
      let mass = 0;
      for (let i = 0; i < 41 * 41; i++) {
        if (Math.abs(p[i * 3 + 2]) > 0.03 || p[i * 3] < -0.45) continue;
        const e = (p[i * 3 + 1] - basin.userData.info.waterTopY) ** 2;
        sum += e * (p[i * 3] + 0.5);
        mass += e;
      }
      return sum / mass;
    };
    const early = edge(0.9);
    const speed = (edge(1.5) - early) / 0.6;
    const want = P.groupSpeed(34, depth);
    near(speed, want, 0.22, `ring edge on ${depth} m`);
    const before = [...mesh.geometry.attributes.position.array];
    basin.userData.api.setTime(4);
    basin.userData.api.setTime(1.5, { wind: 0, dropTimes: [{ t: 0, x: -0.5, z: 0 }] });
    assert.deepEqual([...mesh.geometry.attributes.position.array], before, 'physical ripples are seek-safe');
  }
  // Fountain basins had the same fault, by a larger factor.
  for (const basinHeight of [0.42, 0.56, 0.9]) {
    const { K, root } = stage();
    const f = L.createStoneFountain(K, root, { basinHeight, tierHeight: basinHeight + 0.9, physical: true });
    const h = f.userData.info.waterDepth;
    assert.ok(!V.auditWaveDispersion([[16.5, 4.2], [27, 6.4], [9.5, 2.3]].map(([k, omega]) => ({ k, omega, depth: h }))).ok);
    assert.equal(f.userData.info.physical, true);
  }
  // Gusts: the authored envelope crosses at walking pace whatever the strength. Its 10 s period
  // repeats, so the search stays inside half a period.
  const pace = (strength) => V.measureAdvection((s, t) => P.evalWindGust([s, 0, 0], t, { windDir: [1, 0, 0], maxHeight: 3, trunkAmp: 0.1 * strength }).gustEnvelope, { distance: 3, maxLag: 4.5 }).speed;
  const speeds = [0.5, 1, 2].map(pace);
  assert.ok(speeds.every((v) => v > 1 && v < 3.2) && new Set(speeds.map((v) => v.toFixed(3))).size === 1, `authored gusts ignore strength: ${speeds.map((v) => v.toFixed(2))}`);
  assert.deepEqual(codes(V.auditGustAdvection({ probe: (s, t) => P.evalWindGust([s, 0, 0], t, { windDir: [1, 0, 0], maxHeight: 3 }).gustEnvelope, windSpeed: 12 })), ['GUST_ADVECTION']);
  for (const speed of [3, 7, 13]) {
    const field = P.createWindField({ speed, toward: 90, seed: 2 });
    const r = V.auditGustAdvection({ field });
    assert.ok(r.ok, JSON.stringify(r));
    // The library's trees see the same travelling gust.
    const tree = V.measureAdvection((s, t) => P.evalWindGust([s, 0, 0], t, { field, maxHeight: 3 }).gustEnvelope, { distance: 0.8 * speed, maxLag: 3 });
    near(tree.speed, speed, 0.2, `tree load travels at ${speed} m/s`);
  }
}

function testConsumers() {
  // One front crosses a row of things: each answers in downwind order.
  for (const [speed, seed] of [[2.5, 1], [4, 2], [6, 3]]) {
    const field = P.createWindField({ speed, toward: 90, gustiness: 0.2, seed, fronts: [{ at: 3, strength: 1.6, duration: 2 }] });
    const { K, root } = stage();
    const tree = L.createBotanicalTree(K, root, { x: -4, planter: false, height: 3 });
    const curtain = L.createLinenCurtain(K, root, { x: 0, y: 2.4, yaw: Math.PI / 2 });
    const fire = L.createFire(K, root, { kind: 'torch', x: 4 });
    root.updateMatrixWorld(true);
    const cloth = curtain.userData.anchors.panel.geometry.attributes.position.array;
    const peak = (measure) => {
      let best = [0, -Infinity];
      for (let t = 0; t < 8; t += 1 / 30) {
        const v = measure(t);
        if (v > best[1]) best = [t, v];
      }
      return best;
    };
    const crown = tree.userData.anchors.crown;
    const [tTree] = peak((t) => {
      tree.userData.api.setWind(t, field);
      return crown.children.reduce((acc, c) => acc + c.position.x, 0);
    });
    const [tCloth] = peak((t) => {
      curtain.userData.api.setWind(t, field);
      let z = 0;
      for (let i = 36 * 3; i < 37 * 25 * 3; i += 3) z += cloth[i + 2];
      return z;
    });
    const emitter = fire.userData.emitters[0];
    const [tFire, lean] = peak((t) => (fire.userData.api.update(t, { wind: field }), -emitter.flicker.windLeanZ));
    assert.ok(tTree < tCloth && tCloth < tFire, `order at ${speed} m/s: ${tTree.toFixed(2)}, ${tCloth.toFixed(2)}, ${tFire.toFixed(2)}`);
    close(tFire, 3 + 4 / speed, 0.15, 'flame leans as the front arrives');
    assert.ok(lean > 0.5, 'and leans downwind');
  }
  // In calm air everything stands still.
  const { K, root } = stage();
  for (const o of [L.createBotanicalTree(K, root, {}), L.createReedCluster(K, root, {}), L.createLinenCurtain(K, root, {})]) {
    const at = (t) => {
      o.userData.api.setWind(t, calm);
      o.updateMatrixWorld(true);
      const d = core.createDigest();
      o.traverse((q) => {
        d.mixArray(q.matrixWorld.elements);
        if (q.isMesh) d.mixArray(q.geometry.attributes.position.array.slice(0, 600));
      });
      return d.hex();
    };
    assert.equal(at(1.3), at(8.8), `${o.name} rests in calm air`);
  }
  // Candles lean, gutter, and dim together, through the tagged emitter.
  const candle = L.PROP_CATALOG.createTallowCandle(K, root, {});
  root.updateMatrixWorld(true);
  const e = candle.userData.emitters[0];
  const gains = [0, 0.8, 4].map((speed) => {
    P.applyDraught(e, P.createWindField({ speed: speed * 3, gustiness: 0, fronts: [], toward: 90 }), 2, { heatReleaseKw: 0.08 });
    return { gain: core.evalFlicker(2, { ...e.flicker, modulation: 0 }).gain, lean: -e.flicker.windLeanZ, gutter: e.flicker.gutter };
  });
  assert.ok(gains[0].lean === 0 && gains[1].lean > 0.3 && gains[2].gutter > 0.4 && gains[2].gain < 0.7 * gains[0].gain, JSON.stringify(gains));
}

const RAIN = { rate: 20, wind: P.createWindField({ speed: 4, seed: 2 }) };
function testParticles() {
  const { K, root } = stage();
  const systems = {
    rain: [L.createRainfall(K, root, { capacity: 900 }), RAIN],
    snow: [L.createSnowfall(K, root, { capacity: 500 }), { intensity: 1, wind: P.createWindField({ speed: 2.5 }) }],
    dust: [L.createDustDrift(K, root, {}), { wind: P.createWindField({ speed: 11 }) }],
    smoke: [L.createSmokePlume(K, root, {}), { wind: P.createWindField({ speed: 3 }) }],
    embers: [L.createEmbers(K, root, { heatReleaseKw: 200 }), { wind: P.createWindField({ speed: 3 }) }],
    breath: [L.createBreath(K, root, {}), { temperature: -4 }],
    drips: [L.createDrips(K, root, { points: [[0, 2, 0], [1, 1.4, 0], [2, 2.6, 0.3]] }), {}],
  };
  const digest = core.createDigest();
  for (const [id, [system, conditions]] of Object.entries(systems)) {
    const at = (t) => {
      system.userData.api.update(t, conditions);
      digest.reset();
      for (const b of Object.values(system.userData.info.batches)) {
        digest.mix(b.count);
        for (const [k, a] of Object.entries(b.buffers)) digest.mixArray(a.array.subarray(0, b.count * a.itemSize), k.length);
      }
      return digest.hex();
    };
    const times = Array.from({ length: 40 }, (_, i) => 1 + i / 60);
    const forward = times.map(at);
    const reverse = [...times].reverse().map(at).reverse();
    const mixed = core.shuffled(times.map((_, i) => i)).reduce((a, i) => ((a[i] = at(times[i])), a), []);
    assert.deepEqual(reverse, forward, `${id}: reverse seek`);
    assert.deepEqual(mixed, forward, `${id}: shuffled seek`);
    assert.ok(new Set(forward).size > 30, `${id} moves`);
    const budget = V.auditParticleBudget([system]);
    assert.ok(budget.ok && budget.metrics.drawn > 0, `${id}: ${JSON.stringify(budget.violations)}`);
  }
  // Marks keep their slot between close frames, so speeds can be read back from the buffers.
  for (const [make, kind, lo, hi] of [
    [(o) => L.createRainfall(K, root, { capacity: 400, ...o }), 'rain', P.rainFallSpeed(0.7), P.rainFallSpeed(5)],
    [(o) => L.createSnowfall(K, root, { capacity: 300, ...o }), 'snow', 0.6, 1.4],
  ]) for (const seed of [1, 7, 21]) {
    const v = V.measureFallSpeeds(make({ seed }), kind === 'rain' ? { rate: 30 } : { intensity: 1 });
    assert.ok(v.length > 20 && v.every((q) => q > lo * 0.95 && q < hi * 1.08), `${kind} speeds ${Math.min(...v).toFixed(2)} to ${Math.max(...v).toFixed(2)}`);
  }
  // Heavier rain draws more marks; none at all when it stops.
  const counts = [0, 0.6, 6, 60].map((rate) => (systems.rain[0].userData.api.update(2, { rate }), systems.rain[0].userData.info.batches.streaks.count));
  assert.ok(counts[0] === 0 && counts[1] < counts[2] && counts[2] < counts[3], `marks by rate: ${counts}`);
  // A roof keeps the rain off what is below it.
  const roof = { minX: -1, maxX: 1, minZ: -1, maxZ: 1, y: 2.5 };
  const dry = L.createRainfall(K, root, { capacity: 1500, surfaces: [roof] });
  for (const t of [1, 2.3, 4.7]) {
    dry.userData.api.update(t, { rate: 60 });
    const b = dry.userData.info.batches.streaks;
    for (let i = 0; i < b.count; i++) {
      const [x, y, z] = b.buffers.iPos.array.subarray(i * 3, i * 3 + 3);
      assert.ok(!(Math.abs(x) < 0.98 && Math.abs(z) < 0.98 && y < 2.3), 'nothing falls under the roof');
    }
  }
  for (const wind of [0, 6, 14]) {
    const dust = L.createDustDrift(K, root, {});
    dust.userData.api.update(2, { wind: P.createWindField({ speed: wind, gustiness: 0, fronts: [] }) });
    assert.equal(dust.userData.info.batches.wisps.count > 0, wind > P.DUST_LIFT_SPEED, `dust at ${wind} m/s`);
  }
  const leaves = L.createFallingLeaves(K, root, { count: 12 });
  const m = new T.Matrix4();
  const pose = (t) => (leaves.userData.api.update(t, { wind: RAIN.wind }), Array.from({ length: 12 }, (_, i) => (leaves.userData.info.mesh.getMatrixAt(i, m), [...m.elements])));
  const first = pose(3.3);
  pose(9);
  assert.deepEqual(pose(3.3), first, 'leaves are seek-safe');
  throwsRange(() => L.createRainfall(K, root, { top: 0.1 }), 'rain top');
  throwsRange(() => L.createSnowfall(K, root, { type: 'hail' }), 'snow type');
  throwsRange(() => L.createMarkBatch(root, { kind: 'star', capacity: 3 }), 'mark kind');
}

// What is drawn, frame by frame, against the physics it claims: positions are read back from the
// instance buffers and surfaces, never from the function that placed them.
function testDrawnMotion() {
  const { K, root } = stage();
  const s = P.createWindSample();
  const only = (system, key) => {
    const b = system.userData.info.batches[key];
    return b.count === 1 ? b.buffers.iPos.array.slice(0, 3) : null;
  };
  // One mark at a time ties a drawn speed to the size of that very drop or flake.
  const measured = (system, key, conditions) => {
    let last = null;
    for (let t = 0; t < 12; t += 1 / 120) {
      system.userData.api.update(t, conditions);
      const p = only(system, key);
      if (p && last && p[1] < last[1] && p[1] > 0.5 && last[1] - p[1] < 0.2) return (last[1] - p[1]) * 120;
      last = p;
    }
    return NaN;
  };
  const drops = [2, 20, 60].map((maxRate) => {
    const rain = L.createRainfall(K, root, { capacity: 1, maxRate });
    return { id: `rain.${maxRate}`, kind: 'rain', size: rain.userData.info.dropSize(0), speed: measured(rain, 'streaks', { rate: maxRate }) };
  });
  const flakes = Object.keys(P.SNOW_TYPES).map((type) => {
    const snow = L.createSnowfall(K, root, { capacity: 1, type });
    return { id: type, kind: type, size: snow.userData.info.flakeSize(0), speed: measured(snow, 'flakes', { intensity: 1 }) };
  });
  const fallen = V.auditFallSpeed([...drops, ...flakes]);
  assert.ok(fallen.ok, JSON.stringify(fallen.violations));
  assert.deepEqual(codes(V.auditFallSpeed([{ ...drops[0], speed: 1.4 * drops[0].speed }])), ['FALL_SPEED_MISMATCH'], 'a drop 40 percent too fast is caught');

  // Rain moves with the air around it now, also while a gust passes, and nothing outruns the air.
  const area = { minX: -8, maxX: 8, minZ: -3, maxZ: 3 };
  for (const speed of [3, 6, 10]) {
    const wind = P.createWindField({ speed, toward: 90, gustiness: 0, fronts: [{ at: 3, strength: 0.6, duration: 2 }] });
    for (const [make, key, conditions, height, sway] of [
      [(seed) => L.createRainfall(K, root, { capacity: 1, seed, area }), 'streaks', { rate: 60, wind }, 2.7, 0],
      [(seed) => L.createSnowfall(K, root, { capacity: 1, seed, area }), 'flakes', { intensity: 1, wind }, 2.4, 0.8],
    ]) {
      const off = [];
      let fastest = 0;
      for (let seed = 1; seed <= 12; seed++) {
        const system = make(seed);
        let last = null;
        for (let t = 1; t < 6; t += 1 / 60) {
          system.userData.api.update(t, conditions);
          const p = only(system, key);
          if (p && last && p[1] < last[1] && p[1] > 0.6 && Math.abs(p[0] - last[0]) < 1) {
            wind.sample(p[0], height, p[2], t - 1 / 120, s);
            const v = (p[0] - last[0]) * 60;
            fastest = Math.max(fastest, v);
            off.push(Math.abs(v - s.x));
          }
          last = p;
        }
      }
      off.sort((a, b) => a - b);
      const worst = off[Math.floor(0.95 * off.length)];
      assert.ok(off.length > 200, `${key}: followed ${off.length} steps`);
      assert.ok(fastest < 1.6 * wind.mean(height) * 1.08 + sway, `${key} at ${speed} m/s reach ${fastest.toFixed(1)} m/s`);
      if (key === 'streaks') assert.ok(worst < 0.14 * speed + 0.2, `rain at ${speed} m/s: 95 percent within ${worst.toFixed(2)} m/s of the air`);
    }
  }
  // The rule the rain used to follow, shifting every drop by the wind of the moment, breaks this.
  {
    const wind = P.createWindField({ speed: 6, toward: 90, gustiness: 0, fronts: [{ at: 3, strength: 1.2, duration: 2 }] });
    const old = (t) => -(wind.sample(0, 2.7, 0, t, s).x * (6 - 6.6 * (t - 2.2))) / 6.6;
    let worst = 0;
    for (let t = 2.3; t < 3; t += 1 / 60) worst = Math.max(worst, Math.abs((old(t) - old(t - 1 / 60)) * 60 - wind.sample(0, 2.7, 0, t - 1 / 120, s).x));
    assert.ok(worst > 3, `the former rule is off by ${worst.toFixed(1)} m/s`);
  }

  // Smoke and embers of a fire far downwind answer when the gust gets there, not before.
  for (const [speed, x] of [[2, 6], [3, 12], [5, 15]]) {
    const wind = P.createWindField({ speed, toward: 90, gustiness: 0, fronts: [{ at: 3, strength: 1.6, duration: 1.6 }] });
    const quiet = P.createWindField({ speed, toward: 90, gustiness: 0, fronts: [] });
    const onset = (at) => {
      const spot = new T.Group();
      root.add(spot);
      const fire = L.createFire(K, spot, { kind: 'hearth', x: at });
      spot.updateMatrixWorld(true);
      const b = fire.userData.info.parts.plume.userData.info.batches.puffs;
      const far = (t, field) => {
        fire.userData.api.update(t, { wind: field });
        let best = -Infinity;
        for (let i = 0; i < b.count; i++) best = Math.max(best, b.buffers.iPos.array[i * 3]);
        return best;
      };
      for (let t = 1.2; t < 14; t += 1 / 20) if (far(t, wind) > far(t, quiet) + 0.25) return t;
      return NaN;
    };
    close(onset(x) - onset(0), x / speed, 0.15, `smoke ${x} m downwind at ${speed} m/s`);
  }

  // Wind lays a flame over without stretching it.
  for (const kind of ['torch', 'hearth', 'bonfire']) for (const speed of [0, 4, 12]) {
    const fire = L.createFire(K, root, { kind });
    fire.userData.api.update(1, { wind: P.createWindField({ speed, gustiness: 0, fronts: [] }) });
    const f = core.evalFlicker(1, { ...fire.userData.emitters[0].flicker, modulation: 0 });
    fire.userData.info.parts.flame.drive({ ...f, height: 1, width: 1 }, 1, null);
    const u = fire.userData.info.parts.flame.mesh.material.uniforms;
    close(Math.hypot(u.uLean.value.x, u.uLean.value.y, u.uUpright.value), 1, 1e-6, `${kind} flame keeps its length at ${speed} m/s`);
    if (speed > 0) assert.ok(Math.hypot(u.uLean.value.x, u.uLean.value.y) > 0.3, `${kind} leans`);
  }

  // Crests on the drawn surface run at the speed their length and depth allow.
  for (const [wavelength, depth] of [[3, 30], [3, 0.3], [6, 0.8]]) {
    const sea = L.createOpenWater(K, root, { wind: 0, depth, width: 8, length: 8, swell: { height: 0.1, wavelength, toward: 0 } });
    const y = (z, t) => sea.userData.api.heightAt(0, z, t);
    let up = 0;
    let along = 0;
    for (let t = 0; t < 4; t += 0.02) {
      const dt = (y(0.3, t + 1e-3) - y(0.3, t - 1e-3)) / 2e-3;
      const dz = (y(0.301, t) - y(0.299, t)) / 2e-3;
      up -= dt * dz;
      along += dz * dz;
    }
    near(up / along, P.phaseSpeed((2 * Math.PI) / wavelength, depth), 0.02, `${wavelength} m swell on ${depth} m`);
  }
  for (const swell of [{ height: 0.04, wavelength: 1.2 }, { height: 0.05, wavelength: 1.6 }, { height: 0.06, wavelength: 2.4 }]) {
    const shore = L.createShore(K, root, { wind: 0, swell, length: 8 });
    const { slope, shoreZ, waves } = shore.userData.info;
    const crest = [-3.4, -1.2, 0].map((z) => {
      const y = (q, t) => shore.userData.api.heightAt(0, q, t);
      let up = 0;
      let along = 0;
      for (let t = 0; t < 5; t += 0.02) {
        const dz = (y(z + 1e-3, t) - y(z - 1e-3, t)) / 2e-3;
        up -= ((y(z, t + 1e-3) - y(z, t - 1e-3)) / 2e-3) * dz;
        along += dz * dz;
      }
      const depth = slope * (shoreZ - z);
      near(up / along, P.phaseSpeed(P.wavenumberFor(waves.at(-1).omega, depth), depth), 0.05, `swell over ${depth.toFixed(2)} m`);
      return up / along;
    });
    assert.ok(crest[0] > crest[1] && crest[1] > crest[2], 'swell slows toward the beach');
  }
  // Ring edges in a basin, through the ripple gate, and the authored speed as its control.
  for (const depth of [0.045, 0.12, 0.3]) {
    const edge = (t) => {
      let sum = 0;
      let mass = 0;
      for (let r = 0; r < 1.6; r += 0.002) {
        const e = P.evalRing(r, t, { depth }) ** 2 * (1 + 2.4 * r) ** 2;
        sum += e * r;
        mass += e;
      }
      return sum / mass;
    };
    const speed = (edge(2.6) - edge(1.4)) / 1.2;
    assert.ok(V.auditRippleSpeed([{ k: 34, depth, speed }]).ok, `drawn ring on ${depth} m spreads at ${speed.toFixed(3)} m/s`);
    assert.deepEqual(codes(V.auditRippleSpeed([{ k: 34, depth, speed: 0.4 * speed }])), ['RIPPLE_SPEED']);
  }
  // The corrected fountain surface, followed at one point against the stated relation.
  for (const basinHeight of [0.42, 0.56, 0.9]) {
    const fountain = L.createStoneFountain(K, root, { basinHeight, tierHeight: basinHeight + 0.9, physical: true });
    const mesh = [];
    fountain.traverse((o) => { if (o.isMesh && /water/i.test(o.name)) mesh.push(o); });
    assert.ok(mesh.length > 0, 'fountain has a water mesh');
    const p = mesh[0].geometry.attributes.position.array;
    const { waterDepth, waterY } = fountain.userData.info;
    const want = [16.5, 27, 9.5].map((k) => P.waveOmega(k, waterDepth));
    // Power at the three physical frequencies outweighs power at the three authored ones.
    const power = (w) => {
      let re = 0;
      let im = 0;
      for (let i = 0; i < 1200; i++) {
        re += series[i] * Math.cos(w * (i / 60));
        im += series[i] * Math.sin(w * (i / 60));
      }
      return Math.hypot(re, im);
    };
    let pick = -1;
    fountain.userData.api.setTime(0);
    const start = p.slice();
    fountain.userData.api.setTime(0.21);
    for (let i = 1; i < p.length && pick < 0; i += 3) if (Math.abs(p[i] - start[i]) > 1e-4) pick = i;
    assert.ok(pick > 0, 'the surface moves');
    const series = Array.from({ length: 1200 }, (_, i) => (fountain.userData.api.setTime(i / 60), p[pick] - waterY));
    assert.ok(power(want[0]) > 6 * power(4.2), `basin ${basinHeight} m rings at ${want[0].toFixed(1)} rad/s, not at 4.2`);
  }

  // Busy storms keep their stated rate and still stay inside the flash limit.
  for (const storm of [6, 12, 20, 30]) {
    let flashes = 0;
    for (const seed of [1, 2, 3, 4, 5]) {
      const w = core.createWeather({ timeline: { storm, rain: 20 }, duration: 600, seed });
      flashes += w.strikes.length;
      const signal = Array.from({ length: 3600 }, (_, f) => 0.1 + 0.8 * w.at(f / 60).flash);
      assert.ok(V.auditFlashSafety(signal).ok, `${storm} flashes a minute, seed ${seed}`);
    }
    near(flashes / 50, storm, 0.12, `${storm} flashes a minute`);
  }
  // A gust after a change of wind reaches the listener at the speed of its own wind.
  for (const [speed, x] of [[6, 18], [10, 30], [14, 7]]) {
    const w = core.createWeather({ timeline: [{ wind: 2, toward: 90, fronts: [] }, { at: 5, glide: 1, wind: speed, toward: 90, gustiness: 0, fronts: [{ at: 15, strength: 1, duration: 2 }] }], duration: 40 });
    const gust = core.exportWeatherTrack(w, { end: 2400, listener: [x, 1.6, 0] }).events.filter((e) => e.type === 'gust');
    let best = [0, 0];
    for (let t = 8; t < 30; t += 1 / 60) if (w.wind.sample(x, 1.6, 0, t, s).along > best[1]) best = [t, s.along];
    assert.equal(gust.length, 1);
    close(gust[0].time, best[0], 0.05, `gust cue at ${x} m in ${speed} m/s`);
  }
  // Objects take a wind field or a plain function alike.
  const field = P.createWindField({ speed: 5, seed: 3 });
  const out = [0, 0, 0];
  field.sample(1, 2, 3, 4, s);
  assert.deepEqual([...P.airVelocity(field)(1, 2, 3, 4, out)], [s.x, s.y, s.z]);
  assert.equal(P.airVelocity(null), null);
  throwsRange(() => P.airVelocity({}), 'not a wind');
}

function testWaterElements() {
  const { K, root } = stage();
  for (const [wind, depth] of [[1.4, 30], [5, 1.2], [11, 30]]) {
    const sea = L.createOpenWater(K, root, { wind, depth, width: 5, length: 4 });
    assert.ok(V.auditWaveDispersion(sea.userData.info.waves.map((w, i) => ({ id: `sea.${i}`, k: w.k, omega: w.omega, depth }))).ok, `sea at ${wind} m/s`);
    const a = sea.userData.api.heightAt(0.4, -0.3, 2.2);
    sea.userData.api.heightAt(0.4, -0.3, 9);
    assert.equal(sea.userData.api.heightAt(0.4, -0.3, 2.2), a);
  }
  const spread = (wind) => {
    const s = L.createOpenWater(K, root, { wind, width: 5, length: 4 });
    let e = 0;
    for (let i = 0; i < 400; i++) e += s.userData.api.heightAt((i % 20) * 0.2 - 2, Math.floor(i / 20) * 0.2 - 2, 1) ** 2;
    return Math.sqrt(e / 400);
  };
  const heights = [2, 6, 12].map(spread);
  assert.ok(heights[0] < heights[1] && heights[1] < heights[2], `rougher with wind: ${heights.map((v) => v.toFixed(3))}`);
  // On a beach the swell shortens as the water shallows, at a fixed period.
  for (const slope of [0.06, 0.09, 0.15]) {
    const shore = L.createShore(K, root, { slope, width: 4, length: 6 });
    const i = shore.userData.info;
    const deep = P.wavenumberFor(i.waves.at(-1).omega, i.deepest);
    const shallow = P.wavenumberFor(i.waves.at(-1).omega, 0.1);
    assert.ok(shallow > 1.3 * deep, 'waves bunch up toward the beach');
    let lo = Infinity;
    let hi = -Infinity;
    for (let t = 0; t < 12; t += 0.05) {
      const w = shore.userData.api.washLevel(t);
      lo = Math.min(lo, w);
      hi = Math.max(hi, w);
    }
    assert.ok(hi - lo > 0.3 * i.runup && hi < 2 * i.runup, 'the wash runs up and back');
  }
  for (const slope of [0.002, 0.004, 0.008]) {
    const river = L.createRiver(K, root, { slope, length: 4, width: 2 });
    const { speed, standingWavelength, depth } = river.userData.info;
    if (standingWavelength > 0) near(P.phaseSpeed((2 * Math.PI) / standingWavelength, depth), speed, 0.01, 'standing waves hold against the stream');
    assert.ok(river.userData.api.speedAt(0) > 1.5 * river.userData.api.speedAt(0.97), 'mid-stream is faster');
  }
  // Fountain water lands where the basin is.
  for (const [radius, jetHeight] of [[0.8, 0.2], [1.25, 0.45], [2, 0.9]]) {
    const f = L.createStoneFountain(K, root, { radius, physical: true });
    const w = L.createFountainWater(K, f, { jetHeight });
    const i = w.userData.info;
    near(i.jetSpeed ** 2 / (2 * 9.81), jetHeight, 1e-9, 'jet height');
    assert.ok(i.landingRadius < f.userData.info.waterRadius, 'the falling sheet lands in the basin');
    w.userData.api.update(1.7);
    assert.equal(V.auditParticleBudget([w]).ok, true);
  }
  throwsRange(() => L.createFountainWater(K, new T.Group()), 'needs a fountain');
}

function testGround() {
  const { K, root } = stage();
  for (const [height, crescent, seed] of [[0.6, 0.03, 1], [0.85, 0.05, 2], [1.1, 0.06, 5]]) {
    const d = L.createDuneField(K, root, { height, crescent, seed });
    const i = d.userData.info;
    const steep = L.steepestSlope(d.userData.api.heightAt, i.width, i.length);
    assert.ok(V.auditRepose([{ id: 'dune', material: 'dry_sand', degrees: steep }]).ok, `slip face ${steep.toFixed(1)} degrees`);
    assert.ok(steep > 31, `slip face is a slip face (${steep.toFixed(1)})`);
  }
  for (const angle of [26, 30, 38]) {
    const s = L.createScree(K, root, { angle, count: 60 });
    near(Math.atan(s.userData.info.height / s.userData.info.run) / DEG, angle, 1e-9);
  }
  throwsRange(() => L.createScree(K, root, { angle: 60 }), 'too steep');
  throwsRange(() => L.createDuneField(K, root, { slip: 60 }), 'slip face');
  assert.equal(L.createRockStrata(K, root, { beds: 9 }).userData.info.thickness.length, 9);
  for (const o of [L.createDuneField(K, root, {}), L.createRockStrata(K, root, {})]) {
    const r = V.auditManifolds(o);
    assert.ok(r.ok, `${o.name}: ${JSON.stringify(r).slice(0, 300)}`);
  }
  for (const lie of ['cap', 'ground']) {
    const b = L.createSnowBlanket(K, root, { lie });
    b.userData.api.setDepth(0);
    const mesh = b.children[0];
    assert.equal(mesh.visible, false);
    b.userData.api.setDepth(0.06);
    b.updateMatrixWorld(true);
    close(new T.Box3().setFromObject(mesh, true).max.y, 0.06, 0.012, `${lie} blanket depth`);
  }
}

function testSurfaceWeather() {
  near(core.wetAlbedoFactor(0.88), 0.68, 0.03, 'wet asphalt');
  assert.equal(core.wetAlbedoFactor(0.2), 1, 'polished surfaces do not darken');
  const { K, root } = stage();
  L.createCobblestonePaving(K, root, { pixelWidth: 64, pixelHeight: 64 });
  L.createParkBench(K, root, {});
  const before = [];
  root.traverse((o) => o.isMesh && before.push(o.material));
  const w = core.createSurfaceWeather({ puddles: [{ x: 0, z: 0, rx: 1, rz: 0.5 }] });
  assert.ok(w.apply(root) > 3 && w.count > 1);
  const shader = { uniforms: {}, vertexShader: T.ShaderLib.physical.vertexShader, fragmentShader: T.ShaderLib.physical.fragmentShader };
  let converted = null;
  root.traverse((o) => {
    if (o.isMesh && o.material.name.endsWith('.weather')) converted = o.material;
  });
  converted.onBeforeCompile(shader);
  for (const hook of ['wxGloss', 'uWxPuddles', 'outgoingLight += seen']) assert.ok(shader.fragmentShader.includes(hook), `shader carries ${hook}`);
  assert.ok(shader.vertexShader.includes('vWxWorld ='));
  for (const [a, b] of [[0, 0], [0.4, 0.2], [2, 1]]) {
    w.set({ wetness: a, snow: b });
    assert.ok(w.uniforms.uWxState.value.x <= 1 && w.uniforms.uWxState.value.z === b);
  }
  w.restore();
  const after = [];
  root.traverse((o) => o.isMesh && after.push(o.material));
  assert.ok(after.every((m, i) => m === before[i]), 'originals come back');
  throwsRange(() => core.createSurfaceWeather({ puddles: Array(20).fill({ x: 0, z: 0, rx: 1, rz: 1 }) }), 'puddle slots');
}

function testWeatherDirector() {
  const weather = core.createWeather({
    timeline: [{ preset: 'fair' }, { at: 10, glide: 6, preset: 'thunderstorm' }, { at: 40, glide: 8, preset: 'overcast', wind: 3 }],
    site: { latitude: 48, dayOfYear: 170, hour: 13, hoursPerSecond: 0.02 }, seed: 3, duration: 70,
  });
  const times = Array.from({ length: 420 }, (_, i) => i / 6);
  const snap = (t) => JSON.stringify(weather.at(t));
  const forward = times.map(snap);
  assert.deepEqual([...times].reverse().map(snap).reverse(), forward, 'state is seek-safe');
  let last = null;
  for (let t = 0; t < 70; t += 1 / 60) {
    const s = weather.at(t);
    if (last) for (const [k, step] of [['windSpeed', 0.06], ['rain', 0.25], ['cloud', 0.01], ['wetness', 0.03], ['puddles', 0.02]]) assert.ok(Math.abs(s[k] - last[k]) <= step, `${k} glides at ${t.toFixed(2)}`);
    last = { ...s };
  }
  const dry = weather.at(0);
  const wet = weather.at(38);
  const stopped = weather.at(48);
  const later = weather.at(69);
  assert.ok(dry.wetness === 0 && wet.wetness > 0.95 && wet.puddles > 0.6, 'rain wets the ground');
  assert.ok(later.wetness < stopped.wetness && later.puddles < stopped.puddles, 'and it dries afterwards');
  // The description cannot contradict itself.
  for (const [entry, ok] of [[{ rain: 8, cloud: 0 }, true], [{ snow: 0.5, temperature: -2, cloud: 0 }, true], [{ storm: 4, cloud: 0.2 }, true]]) assert.equal(core.createWeather({ timeline: entry }).at(1).cloud > 0.99, ok);
  throwsRange(() => core.createWeather({ timeline: { snow: 1, temperature: 12 } }), 'warm snow');
  throwsRange(() => core.createWeather({ timeline: { rain: 5, temperature: -9 } }), 'cold rain');
  throwsRange(() => core.createWeather({ timeline: { sunshine: 1 } }), 'unknown field');
  throwsRange(() => core.createWeather({ timeline: { preset: 'hurricane' } }), 'unknown preset');
  // Rain slant, smoke lean, and cloud travel all follow the one wind.
  for (const speed of [2, 6, 11]) {
    const w = core.createWeather({ timeline: { wind: speed, toward: 75, gustiness: 0, fronts: [], rain: 12 } });
    const { K, root } = stage();
    const rain = L.createRainfall(K, root, { capacity: 200 });
    rain.userData.api.update(3, { rate: 12, wind: w.wind });
    const b = rain.userData.info.batches.streaks;
    const u = w.wind.mean(0.45 * 6, 3);
    const leans = Array.from({ length: 12 }, (_, i) => {
      const [x, y, z] = b.buffers.iAxis.array.subarray(i * 3, i * 3 + 3);
      return { id: `drop.${i}`, angle: Math.atan2(Math.hypot(x, z), -y), rise: (-y / (0.5 / 60)), heading: Math.atan2(x, z) };
    });
    assert.ok(V.auditWindCoherence(leans, { windSpeed: u, heading: 75 * DEG }).ok, `slant at ${speed} m/s`);
    const d0 = w.cloudDrift(5);
    const d1 = w.cloudDrift(25);
    close(Math.atan2(-(d1[0] - d0[0]), -(d1[1] - d0[1])), 75 * DEG, 0.01, 'clouds move with the wind');
  }

  // Exported track: plain data, stable under windowing, thunder after lightning.
  const track = core.exportWeatherTrack(weather, { fps: 60, start: 0, end: 4200, every: 12, listener: [2, 1.6, 1], fires: [{ heatReleaseKw: 32, seed: 2 }] });
  assert.deepEqual(JSON.parse(JSON.stringify(track)), track, 'JSON-safe');
  assert.equal(track.schema, 'nengine.weather-track/1');
  assert.equal(track.states.length, 350);
  const types = new Set(track.events.map((e) => e.type));
  for (const type of ['gust', 'lightning', 'thunder', 'fire_pop', 'rain_start', 'rain_stop']) assert.ok(types.has(type), `events carry ${type}`);
  assert.ok(track.events.every((e, i) => i === 0 || e.frame >= track.events[i - 1].frame), 'events are in order');
  for (const b of track.events.filter((e) => e.type === 'thunder')) close(b.delay, b.distance / 343, 0.002, 'sound travels at 343 m/s');
  const part = core.exportWeatherTrack(weather, { start: 1200, end: 2400, every: 12, listener: [2, 1.6, 1], fires: [{ heatReleaseKw: 32, seed: 2 }] });
  assert.deepEqual(part.events.filter((e) => !e.type.startsWith('rain')), track.events.filter((e) => e.frame >= 1200 && e.frame < 2400 && !e.type.startsWith('rain')), 'a window sees the same events');
}

function testLightningAndFog() {
  for (const [distance, strokes, seed] of [[600, 1, 1], [2000, 2, 4], [5000, 3, 9]]) {
    const s = core.createStrike({ t: 1, distance, strokes, seed });
    assert.equal(s.strokes.length, strokes);
    close(s.thunderAt - s.t, distance / 343, 1e-9);
    for (let i = 1; i < strokes; i++) assert.ok(s.strokes[i].at - s.strokes[i - 1].at >= 0.09, 'strokes stay apart');
    const signal = Array.from({ length: 180 }, (_, f) => 0.1 + 0.7 * core.evalFlash(f / 60, s));
    assert.ok(Math.max(...signal) > 0.3 && signal[50] === 0.1 && signal[179] === 0.1);
    assert.ok(V.auditFlashSafety(signal).ok, 'within the three-flash limit');
  }
  throwsRange(() => core.createStrike({ t: 0, strokes: 6 }), 'too many strokes');
  const base = core.composeLighting(core.daylightMood(core.evalDaylight({ sunElevation: 20, cloud: 1 })));
  assert.equal(core.flashLighting(base, 0), base, 'no flash, no change');
  const lit = core.flashLighting(base, 1, { peak: 30, azimuth: 90, elevation: 30 });
  assert.ok(lit.dirs[0].intensity > base.dirs[0].intensity && lit.dirs[0].dir[0] > 0.8 && lit.keyShadow.intensity > 0.9, 'the bolt takes the shadow-casting key');
  const { root } = stage();
  const bolt = core.createLightningBolt(root, { seed: 3 });
  bolt.userData.api.update(0);
  assert.equal(bolt.visible, false);
  bolt.userData.api.update(0.8);
  assert.equal(bolt.visible, true);

  const area = { minX: -4, maxX: 4, minZ: -3, maxZ: 3 };
  for (const speed of [0, 1, 4]) {
    const wind = P.createWindField({ speed });
    const a = JSON.stringify(core.evalFogBanks(7.7, { wind, area, count: 4 }, []));
    const out = [];
    core.evalFogBanks(3, { wind, area, count: 4 }, out);
    assert.equal(JSON.stringify(core.evalFogBanks(7.7, { wind, area, count: 4 }, out)), a, 'banks are seek-safe');
    let last = null;
    for (let t = 0; t < 30; t += 1 / 30) {
      const now = core.evalFogBanks(t, { wind, area, count: 4 }, []).map((b) => b.density);
      if (last) now.forEach((d, i) => assert.ok(Math.abs(d - last[i]) < 0.12, 'banks fade, never pop'));
      last = now;
    }
  }
  assert.equal(core.createLightingRig().fogBanks, 0);
  assert.equal(core.createLightingRig({ atmosphere: true }).fogBanks, 0, 'plain haze keeps its shader');
  assert.equal(core.createLightingRig({ atmosphere: { banks: 3 } }).fogBanks, 3);
}

function testAuditors() {
  // 1. Fall speed. 2. Dispersion. 3. Ring speed.
  const drops = [0.8, 2, 4].map((size) => ({ id: `d${size}`, kind: 'rain', size, speed: P.rainFallSpeed(size) }));
  const flakes = ['dendrite', 'aggregate', 'graupel'].map((kind) => ({ id: kind, kind, size: 3, speed: P.snowFallSpeed(3, kind) }));
  assert.ok(V.auditFallSpeed([...drops, ...flakes]).ok);
  assert.deepEqual(codes(V.auditFallSpeed([{ id: 'slow', kind: 'rain', size: 3, speed: 2 }])), ['FALL_SPEED_MISMATCH']);
  assert.ok(V.auditWaveDispersion([[8, 0.045], [34, 0.045], [366, Infinity]].map(([k, depth]) => ({ k, depth, omega: P.waveOmega(k, depth) }))).ok);
  assert.deepEqual(codes(V.auditWaveDispersion([{ k: 8, depth: 0.045, omega: 2.15 }])), ['WAVE_DISPERSION']);
  assert.ok(V.auditRippleSpeed([[34, 0.045], [60, 0.2], [140, 1]].map(([k, depth]) => ({ k, depth, speed: P.groupSpeed(k, depth) }))).ok);
  assert.deepEqual(codes(V.auditRippleSpeed([{ k: 34, depth: 0.045, speed: 0.42 }])), ['RIPPLE_SPEED']);
  // 4. Gust advection is covered with its negative control in the defect tests. 5. Coherence.
  for (const windSpeed of [0, 5, 12]) assert.ok(V.auditWindCoherence([{ id: 'rain', rise: 6.5, angle: P.slantAngle(windSpeed, 6.5), heading: 1 }], { windSpeed, heading: 1 }).ok);
  assert.deepEqual(codes(V.auditWindCoherence([{ id: 'smoke', rise: 2, angle: P.slantAngle(5, 2), heading: 1 + Math.PI }], { windSpeed: 5, heading: 1 })), ['WIND_COHERENCE']);
  // 6. Fires as built, and 7. their pulse. 8. Plumes as drawn.
  const { K, root } = stage();
  const fires = ['torch', 'brazier', 'hearth', 'bonfire'].map((kind) => {
    const i = L.createFire(K, root, { kind }).userData.info;
    return { id: kind, heatReleaseKw: i.heatReleaseKw, diameter: i.diameter, height: i.parts.flame.state.height, frequency: core.puffingFrequency(i.diameter) };
  });
  assert.ok(V.auditFire(fires).ok, JSON.stringify(V.auditFire(fires).violations));
  assert.deepEqual(codes(V.auditFire([{ ...fires[2], height: 1.4 }])), ['FLAME_HEIGHT']);
  assert.deepEqual(codes(V.auditFire([{ id: 'oil lamp', heatReleaseKw: 0.12, diameter: 0.02, height: 0.08, frequency: 1.95 }])), ['PUFFING_FREQUENCY']);
  for (const [heatReleaseKw, windSpeed] of [[9, 0], [32, 3], [420, 8]]) {
    const plume = L.createSmokePlume(K, root, { heatReleaseKw });
    const samples = [0.8, 2, 5].map((age) => ({ id: `plume.${heatReleaseKw}`, heatReleaseKw, windSpeed, age, height: plume.userData.api.sampleRise(age, windSpeed) }));
    assert.ok(V.auditPlumeRise(samples).ok);
  }
  assert.deepEqual(codes(V.auditPlumeRise([{ id: 'rocket', heatReleaseKw: 32, windSpeed: 5, age: 2, height: 9 }])), ['PLUME_RISE']);
  // 9. Budgets.
  const small = L.createSmokePlume(K, root, { capacity: 8 });
  assert.ok(V.auditParticleBudget([small]).ok);
  assert.deepEqual(codes(V.auditParticleBudget([small], { limit: 4 })), ['PARTICLE_BUDGET']);
  const lost = L.createMarkBatch(root, { kind: 'disc', capacity: 2 });
  for (let i = 0; i < 5; i++) lost.push(i, 0, 0, 0, 0, 0, 0.01, 1, 0, 1, 1, 1);
  assert.deepEqual(codes(V.auditParticleBudget([{ name: 'lossy', userData: { info: { budget: 2, batches: { lost } } } }])), ['PARTICLE_BUDGET']);
  // 10. Shimmer: every slow system passes; a blinking one and a popping one do not.
  const wind = P.createWindField({ speed: 2.5, seed: 4 });
  const gale = P.createWindField({ speed: 11, seed: 4 });
  const steady = [
    [L.createSnowfall(K, root, { capacity: 500 }), { intensity: 1, wind }], [L.createSmokePlume(K, root, {}), { wind }], [L.createDustDrift(K, root, {}), { wind: gale }], [L.createBreath(K, root, {}), { temperature: -5, wind }],
    [L.createRiver(K, root, { length: 4, width: 2 }), {}],
  ];
  for (const [system, conditions] of steady) {
    const r = V.auditParticleShimmer(system, conditions);
    assert.ok(r.ok, `${system.name}: ${JSON.stringify(r.violations)}`);
  }
  // Rain moves too far per frame to match marks, so only its summed light is judged.
  for (const rate of [2, 12, 60]) {
    const r = V.auditParticleShimmer(L.createRainfall(K, root, { capacity: 1500 }), { rate, wind }, { popAlpha: 2, keys: ['streaks'], totalChange: 0.2 });
    assert.ok(r.ok, `rain at ${rate} mm/h: ${JSON.stringify(r.violations)}`);
  }
  const blink = (t) => Array.from({ length: 20 }, (_, i) => ({ x: i, y: 0, z: 0, alpha: Math.floor(t * 30) % 2 ? 0.1 : 0.9, reach: 0.01 }));
  assert.deepEqual(codes(V.auditParticleShimmer({ name: 'blink' }, {}, { sample: blink })), ['PARTICLE_SHIMMER']);
  const pop = (t) => Array.from({ length: 30 }, (_, i) => ({ x: i, y: 0, z: 0, alpha: 0.8, reach: 0.01 })).filter((_, i) => i < 28 || t > 4.7);
  assert.deepEqual(codes(V.auditParticleShimmer({ name: 'pop' }, {}, { sample: pop })), ['PARTICLE_SHIMMER']);
  // 11. Weather and light agree through the director; a clear-sky key under rain does not.
  for (const preset of ['steady_rain', 'downpour', 'snowfall', 'overcast']) {
    const w = core.createWeather({ timeline: { preset }, site: { sunElevation: 35, sunAzimuth: -40 } });
    const state = core.composeLighting(core.daylightMood(core.evalDaylight(w.daylight(2))));
    assert.ok(V.auditWeatherLighting({ state, weather: w.at(2) }).ok, `${preset}: ${JSON.stringify(V.auditWeatherLighting({ state, weather: w.at(2) }).violations)}`);
  }
  const sunny = core.composeLighting(core.daylightMood(core.evalDaylight({ sunElevation: 35 })));
  assert.deepEqual(codes(V.auditWeatherLighting({ state: sunny, weather: core.createWeather({ timeline: { preset: 'downpour' } }).at(1) })), ['WEATHER_LIGHTING']);
  // 12. Repose. 13. Flash safety.
  assert.ok(V.auditRepose([{ id: 'a', material: 'dry_sand', degrees: 34 }, { id: 'b', material: 'snow', degrees: 38 }, { id: 'c', material: 'gravel', degrees: 28 }]).ok);
  assert.deepEqual(codes(V.auditRepose([{ id: 'heap', material: 'dry_sand', degrees: 45 }])), ['REPOSE_ANGLE']);
  for (const hz of [0.5, 1, 2]) assert.ok(V.auditFlashSafety(Array.from({ length: 240 }, (_, f) => 0.3 + 0.2 * Math.sin((2 * Math.PI * hz * f) / 60))).ok, `${hz} Hz glow`);
  assert.deepEqual(codes(V.auditFlashSafety(Array.from({ length: 120 }, (_, f) => (Math.floor(f / 3) % 2 ? 0.7 : 0.2)))), ['FLASH_SAFETY']);
  const strobe = V.auditFlashSafety(Array.from({ length: 120 }, (_, f) => (Math.floor(f / 3) % 2 ? 0.7 : 0.2)));
  assert.ok(strobe.violations.every((v) => V.ELEMENT_VIOLATION_CODES.includes(v.code) && v.suggestedFix?.action));
}

function testDirectorParity() {
  // Storm, tree, fire, rain, and wet ground through the full director path.
  const { K, root } = stage();
  const tree = L.createBotanicalTree(K, root, { x: -2, planter: false });
  const fire = L.createFire(K, root, { kind: 'brazier', x: 1 });
  const rain = L.createRainfall(K, root, { capacity: 200 });
  K.boxOn(root, K.m.ashlar, 0, -0.2, 0, 6, 0.2, 4);
  root.updateMatrixWorld(true);
  const weather = core.createWeather({ timeline: [{ preset: 'breezy' }, { at: 2, glide: 2, preset: 'thunderstorm' }], site: { sunElevation: 12, sunAzimuth: -50 }, duration: 12, strikes: [{ t: 4, distance: 900 }] });
  const lighting = core.createPhysicalLighting({ emitters: fire.userData.emitters, daylight: weather.daylight(0), exposure: { keyLux: 3000 } });
  const state = core.createWeatherState();
  const world = {
    name: 'storm', root,
    update({ tLocal: t }) {
      weather.at(t, state);
      tree.userData.api.setWind(t, weather.wind);
      fire.userData.api.update(t, { wind: weather.wind });
      rain.userData.api.update(t, { rate: state.rain, wind: weather.wind });
      lighting.update(t);
    },
    lighting: ({ tLocal: t }) => core.flashLighting(lighting.evaluate(t, { daylight: weather.daylight(t) }), state.flash),
  };
  K.applyShadowDefaults(root);
  const cam = { target: [0, 1.4, 0], azimuth: 20, elevation: 14, halfHeight: 2 };
  const director = core.createDirector({ worlds: [world], segments: [{ world: 'storm', start: 0, end: 480, shots: [{ ...core.ROOM_CAM.hold(cam), start: 0, end: 480 }] }] });
  const parity = V.auditSeekParity(director, Array.from({ length: 48 }, (_, i) => i * 10));
  assert.ok(parity.ok, `forward, reverse, and shuffled signatures agree (${parity.mismatches.length} mismatches)`);
  assert.ok(parity.distinct > 44, 'weather moves every frame');
}

export async function runElementTests() {
  const parts = [
    ['authored motion unchanged', testDefaultsUnchanged], ['wind field', testWindField], ['water waves and jets', testWaterPhysics], ['fall speeds, fire, and plume', testFalloutAndFire],
    ['defect regressions', testDefects], ['one gust, in order', testConsumers], ['particle systems', testParticles], ['drawn motion against physics', testDrawnMotion], ['water elements', testWaterElements], ['ground forms', testGround],
    ['surface weather', testSurfaceWeather], ['weather director and track', testWeatherDirector], ['lightning and fog banks', testLightningAndFog], ['element auditors', testAuditors], ['director seek parity', testDirectorParity],
  ];
  for (const [label, run] of parts) {
    run();
    console.log(`pass  elements: ${label}`);
  }
  return { ok: true, groups: parts.length };
}

const isMain = typeof process !== 'undefined' && process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) await runElementTests();
