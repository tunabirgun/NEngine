#!/usr/bin/env node
/**
 * NEngine Physical Lighting Suite
 *
 * Verifies, each under at least three parameterised conditions:
 *   1. Photometric unit conversions and scene-referred exposure
 *   2. Era source library: bases, references, ranges, availability
 *   3. Flicker: puffing rate from burner size, steady classes, seek parity
 *   4. Daylight: illuminance, colour trends, twilight, moon, handover continuity
 *   5. Light colour: Duv, white balance, filters, schemes, house envelope
 *   6. Atmosphere, area lights, and optional rig channels
 *   7. Emitter contract and fixed-slot pool; mesh, light, and bounce coupling
 *   8. Regressions: street-lamp bridge, declared flux, flame coupling, puffing by size,
 *      shadow-cache stability
 *   9. Existing looks unchanged: authored light descriptors and rig state digests
 *  10. Every lighting auditor, each with a synthetic negative control
 */

import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import * as NEngine from '../src/index.js';

const { core, library, validation } = NEngine;
const T = core.THREE;

const close = (a, b, eps, label) =>
  assert.ok(Math.abs(a - b) <= eps, `${label}: ${a} differs from ${b} by more than ${eps}`);
const near = (a, b, rel, label) => close(a / b, 1, rel, label);
const throwsRange = (fn, label) => assert.throws(fn, RangeError, `${label} must throw RangeError`);
const codes = (r) => r.violations.map((v) => v.code);

const P = library.PROP_CATALOG;
const emitterScene = (build) => {
  const K = core.createAtelier('night_study');
  const root = new T.Group();
  const made = build(K, root);
  root.updateMatrixWorld(true);
  return { K, root, made };
};

// Digest of numbers quantised to 1e-7, so golden values survive a different math library.
function roundedDigest(values) {
  const d = core.createDigest();
  const visit = (v) => {
    if (typeof v === 'number') d.mix(Math.round(v * 1e7) / 1e7);
    else if (typeof v === 'string') d.mixBytes(v);
    else if (Array.isArray(v)) v.forEach(visit);
    else if (v && typeof v === 'object') for (const k of Object.keys(v)) {
      d.mixBytes(k);
      visit(v[k]);
    }
  };
  visit(values);
  return d.hex();
}

function testPhotometry() {
  for (const [lumens, angle] of [[13, core.FULL_SPHERE], [800, core.coneSolidAngle(0.6)], [1608, Math.PI]]) {
    near(core.candelaToLumens(core.lumensToCandela(lumens, angle), angle), lumens, 1e-12, 'lm-cd round trip');
  }
  for (const [nits, w, h] of [[80, 0.32, 0.24], [150, 0.6, 0.34], [9000, 1.2, 0.12]]) {
    const area = core.emitterArea('rect', w, h);
    near(core.lumensToNits(core.nitsToLumens(nits, area), area), nits, 1e-12, 'nit-lm round trip');
  }
  for (const [d, lux] of [[0.5, 4], [1, 1], [2, 0.25]]) close(core.luxAtDistance(1, d), lux, 1e-12, 'inverse square');
  near(core.coneSolidAngle(Math.PI), core.FULL_SPHERE, 1e-12, 'full cone is a sphere');
  // Closed-room bounce rises with reflectance and falls with area.
  assert.ok(core.interreflectedLux(100, 80, 0.5) > core.interreflectedLux(100, 80, 0.2));
  close(core.penumbraWidth(0.012, 0.5, 1), 0.024, 1e-12, 'candle penumbra');

  assert.equal(core.EXPOSURE_KNEE, core.SHOULDER_KNEE, 'exposure knee mirrors the display shoulder');
  for (const keyLux of [32, 500, 100000]) {
    const e = core.createExposure({ keyLux });
    // Lambertian radiance of the reference albedo under the key.
    close((core.REFERENCE_ALBEDO * keyLux * e.scale) / Math.PI, core.SHOULDER_KNEE, 1e-9, `key ${keyLux} lx lands on the knee`);
    close(core.ev100ToLux(e.ev100), keyLux, 1e-6 * keyLux, 'EV round trip');
  }
  near(core.createExposure({ keyLux: 10, biasStops: -1 }).scale * 2, core.createExposure({ keyLux: 10 }).scale, 1e-12, 'one stop halves');
  const a = core.createExposure({ keyLux: 100000 });
  const b = core.createExposure({ keyLux: 10 });
  close(core.blendExposure(a, b, 0.5).keyLux, 1000, 1e-6, 'exposure blends in stops');
  throwsRange(() => core.createExposure({ keyLux: 0 }), 'zero key');
  throwsRange(() => core.emitterSolidAngle('cube'), 'unknown shape');
}

function testSourceLibrary() {
  const refs = Object.keys(core.LIGHT_SOURCE_REFERENCES);
  assert.ok(core.LIGHT_SOURCE_KEYS.length >= 26);
  for (const key of [
    'sun', 'sky', 'moon', 'hearth', 'torch', 'rushlight', 'tallow_candle', 'beeswax_candle', 'olive_oil_lamp',
    'whale_oil_lamp', 'kerosene_lamp', 'argand_lamp', 'gas_flame', 'gas_mantle', 'limelight', 'carbon_arc',
    'carbon_filament', 'tungsten', 'halogen', 'fluorescent', 'sodium_low', 'sodium_high', 'mercury', 'neon',
    'crt_screen', 'flat_panel', 'led_warm', 'led_cool', 'ember',
  ]) core.resolveLightSource(key);
  for (const key of core.LIGHT_SOURCE_KEYS) {
    const s = core.LIGHT_SOURCES[key];
    assert.ok(Object.isFrozen(s) && Object.isFrozen(s.flicker), `${key} is frozen`);
    for (const v of [s.kelvin, s.lumens].filter(Boolean)) {
      assert.ok(core.VALUE_BASES.includes(v.basis) && refs.includes(v.ref), `${key}: basis and reference`);
    }
    assert.ok(core.VALUE_BASES.includes(s.yearsBasis) && core.VALUE_BASES.includes(s.sizeBasis) && core.VALUE_BASES.includes(s.mountBasis));
    assert.ok(s.kelvin.value >= s.kelvinRange[0] && s.kelvin.value <= s.kelvinRange[1], `${key}: kelvin inside its range`);
    if (s.lumens) assert.ok(s.lumens.value >= s.lumensRange[0] && s.lumens.value <= s.lumensRange[1], `${key}: flux inside its range`);
    assert.ok(s.years[1] === null || s.years[1] > s.years[0], `${key}: years ordered`);
    assert.ok(core.FLICKER_CLASSES.includes(s.flicker.class));
  }
  // Measured anchors survive edits: nozzle lamp, candle, and gas burner.
  assert.equal(core.LIGHT_SOURCES.olive_oil_lamp.kelvin.basis, 'measured');
  near(core.sourcePhotometry('beeswax_candle').candela, 1.03, 0.02, 'one candle is about one candela');
  near(core.sourcePhotometry('gas_flame').candela, 16, 0.01, 'open burner is 16 candle-power');
  for (const [year, has, lacks] of [[-400, 'olive_oil_lamp', 'gas_flame'], [1870, 'gas_flame', 'tungsten'], [1985, 'crt_screen', 'led_warm']]) {
    const list = core.listLightSources({ year });
    assert.ok(list.includes(has) && !list.includes(lacks), `${year}: ${has} yes, ${lacks} no`);
  }
  assert.equal(core.lightEraOf(1870).id, 'industrial');
  assert.ok(core.listLightSources({ era: 'antiquity', family: 'flame' }).includes('olive_oil_lamp'));
  throwsRange(() => core.resolveLightSource('plasma'), 'unknown source');
  throwsRange(() => core.sourcePhotometry('sun'), 'sky photometry');
}

function testFlicker() {
  for (const [D, hz] of [[0.02, 10.61], [0.1, 4.74], [0.3, 2.74], [0.44, 2.26], [1, 1.5]]) {
    near(core.puffingFrequency(D), hz, 0.01, `puffing at ${D} m`);
    const r = validation.auditFlicker({ class: 'flame', diameter: D, seed: 3 });
    near(r.metrics.frequency, hz, 0.12, `measured peak at ${D} m`);
    close(r.metrics.mean, 1, 0.03, `mean gain at ${D} m`);
  }
  // A lone candle in still air barely moves; a draught wakes it.
  const calm = validation.auditFlicker({ class: 'candle', diameter: 0.012, draught: 0 }).metrics.depth;
  const windy = validation.auditFlicker({ class: 'candle', diameter: 0.012, draught: 1 }).metrics.depth;
  assert.ok(calm < 0.025 && windy > 3 * calm, `calm ${calm} against windy ${windy}`);
  assert.equal(core.flickerGain(3.3, { class: 'steady' }), 1);
  assert.equal(core.flickerGain(3.3, { class: 'tube' }), 1, 'healthy tubes render steady');
  assert.ok(Array.from({ length: 600 }, (_, i) => core.flickerGain(i / 60, { class: 'tube', fault: 1, seed: 5 })).some((v) => v < 0.5));
  // Pooling n independent flames reduces modulation as 1 / sqrt(n).
  const depth = (flames) => validation.auditFlicker({ class: 'flame', diameter: 0.3, flames }).metrics.depth;
  near(depth(1) / depth(9), 3, 0.08, 'pooled flames');

  const frames = Array.from({ length: 240 }, (_, i) => i);
  for (const spec of [
    { class: 'candle', diameter: 0.012, draught: 0.4, seed: 7 },
    { class: 'flame', diameter: 0.44, seed: 11 },
    { class: 'arc', seed: 2 },
    { class: 'gas', diameter: 0.04, draught: 1, seed: 5 },
  ]) {
    const state = core.createFlickerState();
    const parity = validation.auditSeekParity((f) => {
      core.evalFlicker(f / 60, spec, state);
      return Object.values(state).join();
    }, frames);
    assert.ok(parity.ok && parity.distinct > 200, `${spec.class}: seek parity`);
  }
  near(core.flameHeight(30, 0.44), 0.47, 0.03, '30 kW hearth flame height');
  throwsRange(() => core.puffingFrequency(0), 'zero burner');
  throwsRange(() => core.evalFlicker(0, { class: 'plasma' }), 'unknown class');
}

function testDaylight() {
  // Rows of the published table that are not interpolation anchors.
  for (const [el, lux] of [[-10, 0.0421], [-5, 10.4], [-1, 405], [1, 1270], [5, 4540], [12, 14300], [25, 36300], [50, 87400]]) {
    close(Math.log10(core.horizontalIlluminance(el) / lux), 0, 0.07, `illuminance at ${el} deg`);
  }
  const s = core.createDaylightState();
  let last = -Infinity;
  for (let el = -20; el <= 90; el += 1) {
    core.evalDaylight({ sunElevation: el }, s);
    assert.ok(s.totalLux >= last - 1e-9, `total light rises with the sun at ${el} deg`);
    last = s.totalLux;
    for (const c of [s.sunColor, s.skyColor, s.zenithColor, s.horizonColor, s.antiHorizonColor]) {
      assert.ok(c.every((v) => Number.isFinite(v) && v >= 0 && v <= 1 + 1e-9), `finite colour at ${el} deg`);
    }
  }
  // The beam reddens toward the horizon while the twilight zenith stays blue.
  let ratio = Infinity;
  for (const el of [60, 30, 12, 5, 2]) {
    core.evalDaylight({ sunElevation: el }, s);
    assert.ok(s.sunColor[2] / s.sunColor[0] < ratio, `beam reddens by ${el} deg`);
    ratio = s.sunColor[2] / s.sunColor[0];
  }
  for (const el of [-3, -5, -7]) {
    core.evalDaylight({ sunElevation: el }, s);
    assert.ok(s.zenithColor[2] > 1.15 * s.zenithColor[0], `blue zenith at ${el} deg`);
    assert.equal(s.sunLux, 0, 'no beam below the horizon');
  }
  for (const [el, phase] of [[50, 'day'], [6, 'golden_hour'], [-6, 'blue_hour'], [-10, 'nautical_twilight'], [-40, 'night']]) {
    assert.equal(core.daylightPhase(el), phase);
  }
  for (const el of [20, 45, 70]) {
    const clear = core.evalDaylight({ sunElevation: el });
    const grey = core.evalDaylight({ sunElevation: el, cloud: 1 });
    assert.ok(grey.sunLux === 0 && grey.totalLux < 0.25 * clear.totalLux, 'overcast hides the disc');
    near(grey.zenithNits / grey.horizonNits, 3, 0.02, 'overcast dome is three times brighter overhead');
  }
  for (const [phase, lo, hi] of [[1, 0.1, 0.32], [0.5, 0.01, 0.08], [0, 0, 1e-9]]) {
    const n = core.evalDaylight({ sunElevation: -40, moonElevation: 55, moonPhase: phase });
    assert.ok(n.moonLux >= lo && n.moonLux <= hi, `moon at phase ${phase}: ${n.moonLux}`);
  }
  // Physical moonlight is not blue; the convention is explicit and only acts at night.
  const plain = core.evalDaylight({ sunElevation: -40, moonElevation: 40 });
  const blue = core.evalDaylight({ sunElevation: -40, moonElevation: 40, nightBlue: 1 });
  const noon = core.evalDaylight({ sunElevation: 60, moonElevation: 40, nightBlue: 1 });
  assert.ok(plain.moonColor[0] > plain.moonColor[2] && blue.moonColor[2] > blue.moonColor[0]);
  assert.deepEqual(noon.moonColor, core.evalDaylight({ sunElevation: 60, moonElevation: 40 }).moonColor);

  for (const [lat, day, hour, el, az] of [[41, 172, 12, 72.4, 0], [41, 355, 12, 25.6, 0], [0, 80, 6, 0, 90]]) {
    const p = core.evalSolarPosition({ latitude: lat, dayOfYear: day, solarHour: hour });
    close(p.elevation, el, 0.6, `solar elevation at ${lat}, day ${day}`);
    close(p.azimuth, az, 1.5, `solar azimuth at ${lat}, day ${day}`);
  }

  // Moods stay composable, and sun-to-moon handover never jumps the total light.
  const exposure = core.createExposure({ keyLux: 5 });
  let previous = null;
  for (let el = -4; el >= -12; el -= 0.05) {
    const m = core.daylightMood(core.evalDaylight({ sunElevation: el, sunAzimuth: -60, moonElevation: 40, moonAzimuth: 70 }), { exposure });
    const st = core.composeLighting(m);
    const lux = core.illuminanceAt(st, [0, 1, 0], { exposureScale: exposure.scale, normal: [0, 1, 0] });
    if (previous !== null) near(lux, previous, 0.09, `continuous light at ${el.toFixed(2)} deg`);
    previous = lux;
    assert.ok(m.keyShadow.intensity >= 0 && m.keyShadow.intensity <= 1);
  }
  const day = core.composeLighting(core.daylightMood(core.evalDaylight({ sunElevation: 40 })));
  const mid = core.glideLighting(core.composeLighting('lectureHall'), day, 0.5);
  assert.ok(mid.keyShadow.intensity > 0.8 && mid.dirs.length === 2, 'daylight glides against an authored mood');
  throwsRange(() => core.evalDaylight({ sunElevation: 120 }), 'elevation');
  throwsRange(() => core.evalDaylight({ cloud: 2 }), 'cloud');

  const { K, root } = emitterScene(() => null);
  const sky = core.createSkyBackdrop(K, root, {});
  assert.ok(sky.frustumCulled === false && sky.material.depthWrite === false && sky.castShadow === false);
  for (const el of [50, 5, -6]) {
    const st = core.evalDaylight({ sunElevation: el, sunAzimuth: -60 });
    sky.userData.api.setDaylight(st, { exposure: core.createExposure({ keyLux: st.totalLux }) });
    const u = sky.material.uniforms;
    assert.ok([u.uZenith, u.uHorizon, u.uAntiHorizon, u.uGround].every((q) => Number.isFinite(q.value.r + q.value.g + q.value.b)));
  }
  assert.ok(!/projectionMatrix/.test(sky.material.vertexShader), 'backdrop ignores the orthographic projection');
}

function testLightColor() {
  const oklch = (c) => NEngine.themes.oklabToOklch(NEngine.themes.linearToOklab(core.peakNormalize(c)));
  for (const kelvin of [2700, 4100, 6500]) {
    const base = core.chromaticityToLinear({ kelvin });
    const green = core.chromaticityToLinear({ kelvin, duv: 0.015 });
    const pink = core.chromaticityToLinear({ kelvin, duv: -0.015 });
    const g = (c) => c[1] / (c[0] + c[2]);
    assert.ok(g(green) > g(base) && g(base) > g(pink), `duv sign at ${kelvin} K`);
    const neutral = core.whiteBalance(base, kelvin, 1);
    close(Math.max(...neutral) - Math.min(...neutral), 0, 0.02 * Math.max(...neutral), `white balance neutralises ${kelvin} K`);
    near(core.linearLuminance(core.whiteBalance(base, 4000, 0.7)), core.linearLuminance(base), 1e-9, 'white balance keeps luminance');
  }
  for (const [kelvin, gel, target] of [[5500, 'cto_full', 2867], [3200, 'ctb_full', 5510], [3200, 'ctb_half', 4090]]) {
    near(core.shiftKelvin(kelvin, core.GELS[gel].mired), target, 0.01, `${gel} shifts ${kelvin} K`);
    const r = core.applyGel(core.chromaticityToLinear({ kelvin }), gel);
    near(r.transmission, core.GELS[gel].transmission, 0.02, `${gel} transmission`);
    const want = core.chromaticityToLinear({ kelvin: target });
    r.color.forEach((v, i) => close(v, want[i], 0.03, `${gel} colour channel ${i}`));
  }
  const stack = core.applyGel([1, 1, 1], ['cto_half', 'cto_half']);
  near(stack.transmission, 0.73 * 0.73, 0.25, 'stacked filters multiply');

  // A slow filter sweep must not lurch: output may move at most four times the input step.
  const step = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  let previous = null;
  for (let h = 0; h <= 360; h += 5) {
    const raw = NEngine.themes.oklabToLinear(NEngine.themes.oklchToOklab([0.8, 0.16, h % 360]));
    const from = core.peakNormalize(raw.map((v) => Math.max(0, v)));
    const to = core.constrainLightColor(from);
    assert.ok(core.isWithinHouseLook(to, { tolerance: 0.012 }), `hue ${h} stays inside the house envelope`);
    if (previous) {
      const rate = step(to, previous.to) / step(from, previous.from);
      assert.ok(rate < 4, `constraint moves ${rate.toFixed(2)}x the input at hue ${h}`);
    }
    previous = { from, to };
  }
  for (const m of [...Object.values(core.MOODS), ...Object.values(core.EXTENDED_MOODS)]) {
    for (const c of [m.key.color, m.practical.color]) assert.ok(core.isWithinHouseLook(c, { tolerance: 0.03 }), `${m.label} lies in the envelope`);
  }
  for (const name of Object.keys(core.LIGHT_SCHEMES)) {
    const s = core.buildLightScheme(name);
    for (const c of [s.key, s.fill, s.practical]) assert.ok(core.isWithinHouseLook(c, { tolerance: 0.02 }), `${name} constrained`);
  }
  for (const name of ['complementary', 'analogous', 'split_complementary']) {
    const s = core.buildLightScheme(name, { constrained: false, chroma: 0.09 });
    const want = core.LIGHT_SCHEMES[name].offsets[1];
    const gap = ((oklch(s.fill)[2] - oklch(s.key)[2] + 540) % 360) - 180;
    close(Math.abs(gap), Math.abs(want), 4, `${name} hue offset`);
  }
  // Negative control: a free triad leaves the envelope, so the constraint is doing work.
  const free = core.buildLightScheme('triadic', { constrained: false, chroma: 0.16, keyHue: 20 });
  assert.ok(!core.isWithinHouseLook(free.fill), 'free schemes may leave the house look');
  for (const mood of ['lectureHall', 'candlelitIntimate', 'clinicalGlass']) {
    const base = core.MOODS[mood] ?? core.EXTENDED_MOODS[mood];
    const graded = core.applyLightScheme(mood, 'complementary');
    for (const k of ['key', 'fill', 'practical']) {
      near(core.linearLuminance(graded[k].color) * graded[k].intensity, core.linearLuminance(base[k].color) * base[k].intensity, 1e-9, `${mood}.${k} output`);
    }
    assert.ok(Object.isFrozen(graded.key.color));
  }
  throwsRange(() => core.applyGel([1, 1, 1], 'neon_pink'), 'unknown filter');
  throwsRange(() => core.buildLightScheme('tetradic'), 'unknown scheme');
}

function testAtmosphereAndRig() {
  for (const [v, d, t] of [[100, 12, 0.625], [200, 60, 0.309], [1000, 60, 0.791]]) {
    close(core.fogTransmittance(v, d), t, 0.002, `transmittance at ${v} m`);
  }
  const daylight = core.evalDaylight({ sunElevation: 30, sunAzimuth: -40 });
  const exposure = core.createExposure({ keyLux: 90000 });
  for (const preset of ['haze', 'mist', 'fog']) {
    const a = core.createAtmosphereState({ preset, daylight, exposure, viewAzimuth: 20, viewElevation: 12 });
    assert.ok(a.extinction.every((v) => v > 0) && a.airlight.every((v) => v > 0 && v < 3), preset);
  }
  const [r, , b] = core.createAtmosphereState({ preset: 'clear', airlight: [0, 0, 0] }).extinction;
  assert.ok(b > r, 'thin haze scatters blue more');
  const grey = core.createAtmosphereState({ preset: 'fog', airlight: [0, 0, 0] }).extinction;
  close(grey[0], grey[2], 1e-12, 'fog is grey');
  // Looking toward the sun is brighter than looking away from it.
  const toward = core.createAtmosphereState({ preset: 'haze', daylight, exposure, viewAzimuth: 140, viewElevation: 10 });
  const away = core.createAtmosphereState({ preset: 'haze', daylight, exposure, viewAzimuth: -40, viewElevation: 10 });
  assert.ok(toward.airlight[0] > 2 * away.airlight[0], 'forward scattering');
  const beam = (visibility) => core.physicalBeam({ from: [0, 3, 0], to: [0, 0, 0], radius: 0.4, lux: 50000, exposure, visibility }).alpha;
  assert.ok(beam(20) > beam(60) && beam(60) > beam(400), 'shafts brighten with haze');

  assert.ok(!/uFogBeta/.test(core.FINISH_FRAGMENT), 'default finish shader is untouched');
  assert.ok(/applyAtmosphere\(c, uNear/.test(core.FINISH_ATMOSPHERE_FRAGMENT));

  const plain = core.createLightingRig();
  assert.deepEqual(plain.counts(), { hemi: 1, dir: 2, point: 8, spot: 2, lightsInScene: 13 });
  assert.equal(plain.hasAtmosphere, false);
  for (const n of [1, 2, 4]) {
    const rig = core.createLightingRig({ areaLights: n, atmosphere: true });
    assert.equal(rig.counts().lightsInScene, 13 + n);
    const area = { color: [1, 1, 1], intensity: 40, pos: [0, 2, 0], target: [0, 0, 0], width: 1.2, height: 0.12 };
    const lit = core.composeLighting('lectureHall', { areas: [area] });
    const dark = core.composeLighting('lectureHall');
    rig.apply(core.glideLighting(dark, lit, 0.25));
    close(rig.areas[0].intensity, 10, 1e-9, 'area light glides in place');
    assert.equal(rig.group.children.length, plain.group.children.length + n, 'slot count is fixed at creation');
    rig.apply(dark);
    assert.equal(rig.areas[0].intensity, 0);
  }
  throwsRange(() => core.createLightingRig({ areaLights: 9 }), 'area slots');
  // Optional channels never leak into authored states.
  assert.deepEqual(Object.keys(core.composeLighting('lectureHall')), ['mood', 'hemi', 'dirs', 'points', 'spots', 'beams', 'ribbons', 'shadowSpan']);
  assert.deepEqual(
    Object.keys(core.glideLighting(core.composeLighting('lectureHall'), core.composeLighting('blueHourDusk' in core.MOODS ? 'blueHourDusk' : core.EXTENDED_MOODS.blueHourDusk), 0.4)),
    ['mood', 'hemi', 'dirs', 'points', 'spots', 'beams', 'ribbons', 'shadowSpan'],
  );
}

const TAGGED = {
  banker: [(K, r) => P.createBankerLamp(K, r, {}), 'tungsten'],
  candle: [(K, r) => P.createTallowCandle(K, r, {}), 'tallow_candle'],
  gas: [(K, r) => P.createVictorianGasLamp(K, r, {}), 'gas_mantle'],
  gasBracket: [(K, r) => P.createVictorianGasLamp(K, r, { mount: 'bracket' }), 'gas_mantle'],
  lantern: [(K, r) => P.createEmberLantern(K, r, {}), 'beeswax_candle'],
  tableLamp: [(K, r) => library.createShadedTableLamp(K, r, {}), 'tungsten'],
  oilLamp: [(K, r) => library.createLivingFlameAndEmbers(K, r, { kind: 'oil_lamp' }), 'olive_oil_lamp'],
  hearth: [(K, r) => library.createLivingFlameAndEmbers(K, r, { kind: 'hearth' }), 'hearth'],
  brazier: [(K, r) => library.createLivingFlameAndEmbers(K, r, { kind: 'brazier' }), 'brazier'],
  street: [(K, r) => library.createStreetLamp(K, r, {}), 'gas_mantle'],
  pendant: [(K, r) => core.createPendantLamp(K, r, {}), 'tungsten'],
  sconce: [(K, r) => core.createWallSconce(K, r, {}), 'tungsten'],
  festoon: [(K, r) => core.createFestoonStringLights(K, r, {}), 'tungsten'],
  torchiere: [(K, r) => core.createFloorTorchiere(K, r, {}), 'tungsten'],
};

function testEmitterContract() {
  for (const [name, [make, source]] of Object.entries(TAGGED)) {
    const { root, made } = emitterScene(make);
    const list = core.collectEmitters(root);
    assert.equal(list.length, 1, `${name} declares one emitter`);
    const e = list[0];
    assert.equal(e.source, source, name);
    assert.deepEqual(Object.keys(e).sort(), [...core.EMITTER_FIELDS].sort(), `${name}: exact field set`);
    assert.deepEqual(core.validateEmitter(e), []);
    let lights = 0;
    made.traverse((o) => { if (o.isLight) lights++; });
    assert.equal(lights, 0, `${name} owns no THREE.Light`);

    // Look mode reproduces the authored light exactly.
    const pool = core.createEmitterPool(root, { flicker: false });
    const p = pool.evaluate(1.3).points[0];
    const look = made.userData.info.light ?? { ...made.userData.practical };
    assert.equal(p.intensity, look.intensity, `${name}: authored intensity`);
    assert.equal(p.distance, look.distance);
    assert.equal(p.decay, look.decay);
    assert.deepEqual(p.color, typeof look.color === 'string' ? core.hexToLinear(look.color) : look.color);

    // Dimming reaches light output; off means zero.
    core.setEmitterState(made, { level: 0.5 });
    close(pool.evaluate(0).points[0].intensity, look.intensity * 0.5, 1e-9, `${name}: half level`);
    core.setEmitterState(made, { on: false });
    assert.equal(pool.evaluate(0).points[0].intensity, 0, `${name}: off`);
    core.setEmitterState(made, { on: true, level: 1 });
    close(pool.evaluate(0).points[0].intensity, look.intensity, 1e-9, `${name}: restored`);
  }

  // Setters and descriptor state agree in both directions.
  const { made: lamp } = emitterScene((K, r) => core.createPendantLamp(K, r, {}));
  lamp.userData.api.setDimmer(0.4);
  close(lamp.userData.emitters[0].state.level, 0.4, 1e-12, 'dimmer reaches the descriptor');
  lamp.userData.api.setKelvin(4000);
  assert.equal(lamp.userData.emitters[0].kelvin, 4000, 'live colour temperature');

  // Static slot order: priority, then id; brightness and creation order do not matter.
  for (const order of [[0, 1, 2], [2, 0, 1], [1, 2, 0]]) {
    const root = new T.Group();
    const specs = [['b', 1], ['a', 1], ['c', 9]];
    for (const i of order) {
      const o = new T.Group();
      o.name = specs[i][0];
      root.add(o);
      core.tagEmitter(o, { source: 'beeswax_candle', priority: specs[i][1], state: { on: i !== 2, level: 1 } });
    }
    assert.deepEqual(core.collectEmitters(root).map((e) => e.id), ['c', 'a', 'b']);
  }
  const o = new T.Group();
  o.name = 'probe';
  throwsRange(() => core.tagEmitter(o, { source: 'beeswax_candle', watts: 5 }), 'unknown field');
  throwsRange(() => core.tagEmitter(o, { source: 'sun' }), 'sky source');
  throwsRange(() => core.tagEmitter(o, { source: 'beeswax_candle', lumens: -1 }), 'negative flux');
  throwsRange(() => core.tagEmitter(o, { source: 'beeswax_candle', beam: { angle: 3 } }), 'beam angle');
  assert.equal(o.userData.emitters, undefined, 'failed tags leave no descriptor');
  throwsRange(() => core.createEmitterPool(o, { mode: 'physical' }), 'physical pool without exposure');

  // Physical flux reaches the slots: a candle, a beam, and an area source.
  const exposure = core.createExposure({ keyLux: 50 });
  for (const spec of [
    { source: 'beeswax_candle' },
    { source: 'tungsten', beam: { angle: 0.7 }, axis: [0, -1, 0] },
    { source: 'flat_panel' },
    { source: 'gas_flame', gel: 'cto_half', count: 3 },
  ]) {
    const root = new T.Group();
    const h = new T.Group();
    h.name = 'src';
    h.position.set(0, 2, 0);
    root.add(h);
    core.tagEmitter(h, spec);
    root.updateMatrixWorld(true);
    const pool = core.createEmitterPool(root, { mode: 'physical', exposure, maxAreas: 1, flicker: false });
    assert.ok(validation.auditFluxPlausibility(validation.poolFluxRecords(pool, 0, exposure), { tolerance: 0.01 }).ok, `${spec.source} flux`);
    assert.equal(pool.evaluate(0.1), pool.evaluate(0.2), 'evaluation reuses its output');
  }

  // Groups merge at the flux centroid; overflow is reported, never merged silently.
  const crowd = new T.Group();
  for (let i = 0; i < 12; i++) {
    const c = new T.Group();
    c.name = `candle.${String(i).padStart(2, '0')}`;
    c.position.set(i, 1, 0);
    crowd.add(c);
    core.tagEmitter(c, { source: 'beeswax_candle', group: i < 6 ? 'chandelier' : null });
  }
  crowd.updateMatrixWorld(true);
  const pool = core.createEmitterPool(crowd, { mode: 'physical', exposure, maxPoints: 4, flicker: false });
  assert.deepEqual(pool.counts(), { point: 4, spot: 0, area: 0, dropped: 3 });
  close(pool.evaluate(0).points[0].pos[0], 2.5, 1e-9, 'group centroid');
  close(pool.evaluate(0).points[0].intensity / pool.evaluate(0).points[1].intensity, 6, 1e-6, 'group flux adds');

  for (const extra of [{}, { mood: 'candlelitIntimate' }, { white: 3000, constrained: true }]) {
    const lit = core.createPhysicalLighting({ emitters: crowd, exposure: { meterAt: [0, 1, 1] }, room: { surfaceArea: 90 }, maxPoints: 4, ...extra });
    const rig = core.createLightingRig();
    rig.apply(lit.evaluate(0.5));
    assert.equal(rig.counts().lightsInScene, 13);
  }
  const bare = core.createEmitterPool(crowd, { mode: 'look' });
  assert.equal(bare.dropped.length, 12, 'look mode reports emitters without an authored look');
  assert.deepEqual(bare.evaluate(0.5).points, []);
  const metered = core.createPhysicalLighting({ emitters: crowd, exposure: { meterAt: [0, 1, 1] }, maxPoints: 4, flicker: false });
  near(metered.meter(0, [0, 1, 1]), metered.exposure.keyLux, 1e-9, 'meter anchors exposure');
  throwsRange(() => core.createPhysicalLighting({ emitters: crowd }), 'missing exposure');
}

function testFlameCoupling() {
  const cases = [
    ['candle', (K, r) => P.createTallowCandle(K, r, {}), (o) => o.userData.anchors.flame],
    ['oil lamp', (K, r) => library.createLivingFlameAndEmbers(K, r, { kind: 'oil_lamp' }), (o) => o.userData.anchors.flame.children[1]],
    ['brazier', (K, r) => library.createLivingFlameAndEmbers(K, r, { kind: 'brazier' }), (o) => o.userData.anchors.flame.children[1]],
    ['hearth', (K, r) => library.createLivingFlameAndEmbers(K, r, { kind: 'hearth' }), (o) => o.userData.anchors.flame.children[1]],
    ['large hearth', (K, r) => library.createLivingFlameAndEmbers(K, r, { kind: 'hearth', scale: 2.4 }), (o) => o.userData.anchors.flame.children[1]],
  ];
  const exposure = core.createExposure({ keyLux: 20 });
  const rates = [];
  for (const [name, make, flameOf] of cases) {
    const { root, made } = emitterScene(make);
    const e = made.userData.emitters[0];
    e.flicker.draught = 1;
    const pool = core.createEmitterPool(root, { mode: 'physical', exposure });
    const heights = [];
    const gains = [];
    const bounce = [];
    for (let i = 0; i < 1200; i++) {
      pool.update(i / 60);
      heights.push(flameOf(made).scale.y);
      gains.push(pool.evaluate(i / 60).points[0].intensity);
      bounce.push(pool.roomBounce(90).lux);
    }
    assert.ok(validation.auditFlameCoupling({ id: name, heights, gains }).ok, `${name}: mesh and light move together`);
    assert.ok(validation.auditFlameCoupling({ id: name, heights: gains, gains: bounce }).ok, `${name}: bounce follows the light`);
    const mean = gains.reduce((a, v) => a + v) / gains.length;
    const hz = validation.analyzeFlickerSignal(gains.map((v) => v / mean)).frequency;
    near(hz, core.puffingFrequency(e.flicker.diameter), 0.15, `${name}: rate follows the burner`);
    rates.push(hz);

    // Negative control: the authored motion beside a constant light is caught.
    const authored = [];
    for (let i = 0; i < 600; i++) {
      (made.userData.api.setFlame ?? made.userData.api.setTime)(i / 60);
      authored.push(flameOf(made).scale.y);
    }
    const fixed = authored.map(() => made.userData.info.light.intensity);
    assert.deepEqual(codes(validation.auditFlameCoupling({ heights: authored, gains: fixed })), ['FLICKER_DECOUPLED']);
    // The authored motion now has a matching light curve of its own.
    const matched = authored.map((_, i) => made.userData.api.lightGain(i / 60));
    assert.ok(validation.auditFlameCoupling({ heights: authored, gains: matched }).ok, `${name}: authored light gain`);
  }
  assert.ok(rates[1] > 3 * rates[3] && rates[3] > 1.3 * rates[4], `sizes separate: ${rates.map((v) => v.toFixed(2))}`);
}

function testDefectRegressions() {
  // Street lamp bridge used to throw on every variant.
  for (const opts of [{}, { variant: 'double', style: 'globe', height: 4.2 }, { style: 'globe', height: 2.4, x: 3, yaw: 1 }]) {
    const { made } = emitterScene((K, r) => library.createStreetLamp(K, r, opts));
    const d = core.createPracticalFixtureLight(made);
    assert.equal(d.point.intensity, opts.variant === 'double' ? 14 : 10);
    close(d.point.pos[1], made.userData.info.lightY, 1e-6, 'bridge finds the lamp head');
    assert.equal(core.assignPracticalSlots([made]).assignedIds.length, 1);
    made.userData.api.setGlow(0.5);
    close(core.createPracticalFixtureLight(made).point.intensity, d.point.intensity / 2, 1e-9, 'bridge follows the glow');
  }
  // Declared flux drives intensity when asked; the authored default does not move.
  for (const lumens of [600, 1800, 6000]) {
    const { made } = emitterScene((K, r) => library.createStreetLamp(K, r, { lumens }));
    assert.equal(made.userData.info.light.intensity, 10, 'authored look keeps 10 cd');
    const real = emitterScene((K, r) => library.createStreetLamp(K, r, { lumens, photometric: true })).made;
    const rec = { id: 'lamp', lumens, intensity: real.userData.info.light.intensity };
    assert.ok(validation.auditFluxPlausibility([rec], { tolerance: 1e-6 }).ok, `${lumens} lm reaches the light`);
    assert.equal(real.userData.info.light.distance, 0, 'photometric lamps fall off without a cutoff');
  }

  // Shadow maps depend on pose, never on brightness or colour.
  const scene = new T.Scene();
  const rig = core.createLightingRig();
  scene.add(rig.group);
  const box = new T.Mesh(new T.BoxGeometry(1, 1, 1), new T.MeshStandardMaterial());
  box.castShadow = true;
  scene.add(box);
  const state = (key, spot) => core.composeLighting('lectureHall', { key, spots: [{ pos: [0, 3, 0], target: [0, 0, 0], intensity: 8, color: '#FFFFFF', ...spot }] });
  const flick = (i) => core.flickerGain(i / 60, { class: 'flame', diameter: 0.3 });
  for (const [label, make] of [
    ['key intensity', (i) => state({ intensity: 1.5 * flick(i) }, {})],
    ['spot intensity', (i) => state({}, { intensity: 8 * flick(i) })],
    ['spot colour', (i) => state({}, { color: [1, 0.5 + 0.4 * flick(i) * 0.5, 0.2] })],
    ['key colour', (i) => state({ color: [1, 0.4 + 0.3 * flick(i), 0.3] }, {})],
  ]) {
    const r = validation.auditShadowCacheStability({ scene, rig, states: make, count: 24 });
    assert.ok(r.ok, `${label} keeps the shadow cache`);
  }
  for (const [label, make] of [
    ['spot position', (i) => state({}, { pos: [0.01 * i, 3, 0] })],
    ['spot angle', (i) => state({}, { angle: 0.4 + 0.01 * i })],
    ['key direction', (i) => state({ dir: [0.1 * i, 1, 0.3] }, {})],
    ['spot switched on', (i) => state({}, { intensity: i % 2 ? 8 : 0 })],
  ]) {
    assert.deepEqual(codes(validation.auditShadowCacheStability({ scene, rig, states: make, count: 4 })), ['SHADOW_CACHE_UNSTABLE'], `${label} must redraw`);
  }
}

// Authored descriptors and digests recorded before the physical layer existed.
const AUTHORED = {
  banker: { color: '#DFBA88', intensity: 1.7, distance: 2.8, decay: 1.6 },
  candle: { color: '#E8A060', intensity: 0.9, distance: 1.9, decay: 1.6 },
  gas: { color: '#DDB877', intensity: 2.3, distance: 4.4, decay: 1.6 },
  lantern: { color: '#D98A4E', intensity: 1.6, distance: 2.6, decay: 1.6 },
  tableLamp: { color: '#FFB775', intensity: 1.14, distance: 2.45, decay: 1.5 },
  oilLamp: { color: '#E29754', intensity: 1.15, distance: 2.4, decay: 1.6 },
  hearth: { color: '#E29754', intensity: 2.4, distance: 4.2, decay: 1.6 },
  brazier: { color: '#E29754', intensity: 1.85, distance: 4.2, decay: 1.6 },
  street: { color: '#E8C58E', intensity: 10, distance: 7.48, angle: 0.68, penumbra: 0.74, decay: 2 },
};
const GOLDEN = {
  moods: 'bf14ee00b9805fcd',
  glides: '44cb3f5fcbab5d5c',
  rig: '7340d9ed2911edd0',
  flames: 'c2d7f15abdf4c6f6',
};

function authoredDigests() {
  const extras = {
    points: [{ pos: [0.4, 1.1, -0.2] }, { pos: [-1, 2, 1], color: '#E8A060', intensity: 0.9, distance: 1.9, decay: 1.6 }],
    spots: [{ pos: [0, 3, 0], target: [0.2, 0.7, 0.1], intensity: 11.5, angle: 0.48, penumbra: 0.85 }],
    beams: [{ from: [-2, 2, 0], to: [0, 0, 0], radius: 0.6 }],
    ribbons: [{ origin: [0, 1, 0], seed: 2 }],
    shadowSpan: 5.4,
  };
  const moods = [...Object.values(core.MOODS), ...Object.values(core.EXTENDED_MOODS)].map((m) => core.composeLighting(m, extras));
  const glides = moods.map((m, i) => core.glideLighting(m, moods[(i + 3) % moods.length], 0.37));
  const rig = core.createLightingRig();
  const applied = moods.map((m) => {
    rig.apply(m, { focus: [0.1, 1, 0.2], tLocal: 1.7 });
    const l = [...rig.dirs, ...rig.points, ...rig.spots];
    return [
      ...l.flatMap((q) => [q.intensity, q.color.r, q.color.g, q.color.b, q.position.x, q.position.y, q.position.z]),
      rig.key.shadow.radius, rig.key.shadow.intensity, rig.spots[0].shadow.radius, rig.spots[0].shadow.intensity,
    ];
  });
  const flames = [];
  for (const name of ['candle', 'oilLamp', 'hearth', 'brazier']) {
    const { made } = emitterScene(TAGGED[name][0]);
    for (const t of [0, 0.31, 1.7, 4.2]) {
      (made.userData.api.setFlame ?? made.userData.api.setTime)(t);
      made.updateMatrixWorld(true);
      made.userData.anchors.flame.traverse((q) => flames.push(...q.matrixWorld.elements));
    }
  }
  return { moods: roundedDigest(moods), glides: roundedDigest(glides), rig: roundedDigest(applied), flames: roundedDigest(flames) };
}

function testAuthoredLooksUnchanged() {
  for (const [name, want] of Object.entries(AUTHORED)) {
    const { made } = emitterScene(TAGGED[name][0]);
    assert.deepEqual(made.userData.info.light, want, `${name}: authored light descriptor`);
  }
  assert.deepEqual(authoredDigests(), GOLDEN, 'authored moods, glides, rig state, and flame motion');
}

function testAuditors() {
  // 1. Flux against intensity.
  for (const [lumens, solidAngle, scale] of [[12.57, core.FULL_SPHERE, 1], [1608, core.FULL_SPHERE, 0.02], [800, core.coneSolidAngle(0.7), 3]]) {
    const rec = { id: 'ok', lumens, solidAngle, intensity: (lumens / solidAngle) * scale, exposureScale: scale };
    assert.ok(validation.auditFluxPlausibility([rec]).ok);
  }
  const bad = validation.auditFluxPlausibility([{ id: 'street', lumens: 1800, intensity: 10 }]);
  assert.deepEqual(codes(bad), ['FLUX_INTENSITY_MISMATCH']);
  near(bad.violations[0].suggestedFix.intensity, 143.24, 0.001, 'fix gives the right candela');

  // 2. Source ranges.
  const tag = (spec) => {
    const g = new T.Group();
    g.name = 'src';
    core.tagEmitter(g, spec);
    return g;
  };
  for (const spec of [{ source: 'olive_oil_lamp' }, { source: 'tungsten', kelvin: 2800 }, { source: 'sodium_high', lumens: 9000 }]) {
    assert.ok(validation.auditSourceRanges(tag(spec)).ok, spec.source);
  }
  assert.deepEqual(codes(validation.auditSourceRanges(tag({ source: 'olive_oil_lamp', kelvin: 3200 }))), ['COLOR_TEMPERATURE_RANGE']);
  assert.deepEqual(codes(validation.auditSourceRanges(tag({ source: 'beeswax_candle', lumens: 800 }))), ['SOURCE_FLUX_RANGE']);
  assert.ok(validation.auditSourceRanges(tag({ source: 'beeswax_candle', lumens: 78, count: 6 })).ok, 'flux is judged per element');

  // 3. Flicker frequency and depth.
  for (const key of core.LIGHT_SOURCE_KEYS) assert.ok(validation.auditFlicker(core.LIGHT_SOURCES[key].flicker, { id: key }).ok, `${key} flicker`);
  const slow = Array.from({ length: 1200 }, (_, i) => 1 + 0.1 * Math.sin((2 * Math.PI * 1.95 * i) / 60));
  assert.deepEqual(codes(validation.auditFlicker({ class: 'candle', diameter: 0.02 }, { signal: slow })), ['FLICKER_FREQUENCY']);
  assert.deepEqual(codes(validation.auditFlicker({ class: 'flame', diameter: 0.44, modulation: 0.9 })), ['FLICKER_DEPTH']);

  // 4. Illuminance at the subject.
  const candleAt = (d, count = 1) => {
    const g = tag({ source: 'beeswax_candle', count });
    g.position.set(0, 1.2, d);
    g.updateMatrixWorld(true);
    const lit = core.createPhysicalLighting({ emitters: g, exposure: { keyLux: 10 }, flicker: false });
    return [lit.evaluate(0), lit.exposure];
  };
  const day = core.createPhysicalLighting({ daylight: { sunElevation: 55 }, exposure: { keyLux: 100000 } });
  const night = core.createPhysicalLighting({ daylight: { sunElevation: -40, moonElevation: 50 }, exposure: { keyLux: 0.2 } });
  for (const [[state, exposure], setting] of [
    [candleAt(0.5), 'candlelit_room'],
    [[day.evaluate(0), day.exposure], 'direct_sun'],
    [[night.evaluate(0), night.exposure], 'moonlit'],
  ]) assert.ok(validation.auditIlluminance(state, { subject: [0, 1.2, 0], setting, exposure }).ok, setting);
  const [flood, exposure] = candleAt(0.5, 400);
  assert.deepEqual(codes(validation.auditIlluminance(flood, { subject: [0, 1.2, 0], setting: 'candlelit_room', exposure })), ['ILLUMINANCE_OUT_OF_BAND']);
  near(validation.auditIlluminance(candleAt(1)[0], { subject: [0, 1.2, 0], setting: [0.5, 2], exposure: candleAt(1)[1] }).metrics.lux, 1.03, 0.02, 'one candle at one metre');

  // 5. Era consistency.
  for (const [source, year] of [['olive_oil_lamp', -400], ['gas_flame', 1870], ['crt_screen', 1985]]) {
    assert.ok(validation.auditEraConsistency(tag({ source }), { year }).ok, `${source} in ${year}`);
  }
  const early = validation.auditEraConsistency(tag({ source: 'gas_mantle' }), { year: 1750 });
  assert.deepEqual(codes(early), ['ANACHRONISTIC_SOURCE']);
  assert.ok(early.violations[0].suggestedFix.candidates.includes('beeswax_candle'));
  assert.ok(validation.auditEraConsistency(tag({ source: 'gas_mantle' }), { year: 1750, allow: ['gas_mantle'] }).ok, 'explicit allowance');
  assert.ok(validation.auditEraConsistency(tag({ source: 'gas_mantle', years: [1700, 1800] }), { year: 1750 }).ok, 'descriptor override');

  // 6. Light budget. Shadow-cache and coupling gates have their controls above.
  const crowd = (n) => Array.from({ length: n }, (_, i) => {
    const g = new T.Group();
    g.name = `lamp.${i}`;
    return core.tagEmitter(g, { source: 'tungsten', look: { color: '#FFFFFF', intensity: 1 } });
  });
  for (const n of [1, 5, 8]) assert.ok(validation.auditLightBudget(core.createEmitterPool(crowd(n))).ok, `${n} lamps fit`);
  const over = validation.auditLightBudget(core.createEmitterPool(crowd(11)));
  assert.deepEqual(codes(over), ['LIGHT_BUDGET_EXCEEDED']);
  assert.equal(over.violations[0].dropped.length, 3);

  // 7. Whole-scene audit over the tagged catalog.
  const { root } = emitterScene((K, r) => {
    P.createTallowCandle(K, r, { name: 'Candle' });
    library.createLivingFlameAndEmbers(K, r, { name: 'Hearth', kind: 'hearth', x: 2 });
  });
  const e = core.createExposure({ keyLux: 10 });
  const pool = core.createEmitterPool(root, { mode: 'physical', exposure: e });
  const ok = validation.auditLighting({ pool, exposure: e, year: 1650 });
  assert.ok(ok.ok, JSON.stringify(ok.violations));
  assert.deepEqual(codes(validation.auditLighting({ pool, exposure: e, year: 1950 })), ['ANACHRONISTIC_SOURCE']);
  for (const v of [...bad.violations, ...early.violations, ...over.violations]) {
    assert.ok(validation.LIGHTING_VIOLATION_CODES.includes(v.code) && v.suggestedFix?.action, `${v.code} carries a fix`);
  }
}

function testDirectorParity() {
  // Candle, hearth, animated dusk, haze, and an area light through the full director path.
  const K = core.createAtelier('night_study');
  const root = new T.Group();
  const candle = P.createTallowCandle(K, root, { name: 'Candle', y: 0.8 });
  const hearth = library.createLivingFlameAndEmbers(K, root, { name: 'Hearth', kind: 'hearth', x: 1.5 });
  const flag = core.createLightFlag(K, root, { y: 2.8 });
  assert.ok(flag.castShadow && flag.material.colorWrite === false);
  K.box(root, K.m.oak, 0, 0.4, 0, 0.8);
  const lighting = core.createPhysicalLighting({
    emitters: root, daylight: { sunElevation: 10 }, daylightFactor: 0.1, exposure: { keyLux: 200 },
    room: { surfaceArea: 80 }, white: 3200, constrained: true, focus: [0, 1, 0],
  });
  const world = {
    name: 'dusk',
    root,
    update({ tLocal }) {
      hearth.userData.api.setTime(tLocal);
      lighting.update(tLocal);
    },
    lighting({ tLocal }) {
      const daylight = { sunElevation: 6 - 3 * tLocal, sunAzimuth: -70, moonElevation: 30, moonAzimuth: 60 };
      const st = lighting.evaluate(tLocal, { daylight, areas: [{ color: [1, 1, 1], intensity: 2, pos: [-2, 1.5, 0], target: [0, 1, 0], width: 1, height: 1 }] });
      st.atmosphere = core.createAtmosphereState({ preset: 'mist', daylight: lighting.sky, exposure: lighting.exposure });
      return st;
    },
  };
  K.applyShadowDefaults(root);
  const cam = { target: [0, 1, 0], azimuth: 30, elevation: 18, halfHeight: 1.6 };
  const director = core.createDirector({
    worlds: [world], lighting: { areaLights: 1, atmosphere: true },
    segments: [{ world: 'dusk', start: 0, end: 360, shots: [{ ...core.ROOM_CAM.hold(cam), start: 0, end: 360 }] }],
  });
  assert.equal(director.rig.counts().lightsInScene, 14);
  const parity = validation.auditSeekParity(director, Array.from({ length: 60 }, (_, i) => i * 6));
  assert.ok(parity.ok, `forward, reverse, and shuffled signatures agree (${parity.mismatches.length} mismatches)`);
  assert.ok(parity.distinct > 55, 'light and flame change from frame to frame');
  assert.ok(candle.userData.anchors.flame.visible);
}

export async function runLightingTests() {
  const parts = [
    ['photometry and exposure', testPhotometry],
    ['era source library', testSourceLibrary],
    ['flicker models', testFlicker],
    ['daylight, twilight, and moon', testDaylight],
    ['light colour, filters, and schemes', testLightColor],
    ['atmosphere, area lights, and rig channels', testAtmosphereAndRig],
    ['emitter contract and pool', testEmitterContract],
    ['flame, light, and bounce coupling', testFlameCoupling],
    ['defect regressions', testDefectRegressions],
    ['authored looks unchanged', testAuthoredLooksUnchanged],
    ['lighting auditors', testAuditors],
    ['director seek parity', testDirectorParity],
  ];
  for (const [label, run] of parts) {
    run();
    console.log(`pass  lighting: ${label}`);
  }
  return { ok: true, groups: parts.length };
}

const isMain =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) await runLightingTests();
