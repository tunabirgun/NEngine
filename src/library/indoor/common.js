/**
 * NEngine Reusable Indoor Era Settings — Shared Builder, Contract & Period Accents
 *
 * Supplies the common plain-data contract, frame-pure animation/wind/weather hookup,
 * lighting preset helper, slot filling, staging anchors, and watertight period accents
 * shared by all ten indoor era settings.
 *
 * Contract attached to every setting shell:
 *   userData.info.dressing         { placed: [{ id, family, variant }], slots: [...] }
 *   userData.info.lightingPresets  { <name>: <createPhysicalLighting-compatible spec> }
 *   userData.info.views            [{ id, target, halfHeight, azimuth, elevation }]
 *   userData.info.acoustics        { space: 'indoor', volume, surfaces, openings, typicalSources }
 *   userData.info.staging          { seats: [...], standing: [...], walkPath }
 *   userData.api.setLighting(name)
 *   userData.api.fillSlot(id, object)
 *   userData.api.setTime(t, opts)
 *   userData.api.setWind(windField)
 *   userData.api.setWeather(weather)
 *   userData.api.createLighting(name, opts)
 */

import * as T from '../../core/three.js';
import {
  createPhysicalLighting,
  createWindowLight,
  evalDaylight,
  createDaylightState,
  createExposure,
  roomSurfaceArea,
  tagEmitter,
  collectEmitters,
  buildLightScheme,
  applyLightScheme,
} from '../../core/lighting.js';
import { createWeather } from '../../core/weather.js';
import { createWindField, createWindSample, applyDraught } from '../../kinematics/wind_field.js';
import { tagFurniture, tagProp, tagSurface } from '../../validation/spatial_tags.js';
import { uid, seat, expose, solidSpan } from '../common.js';
import { tagAnchors } from '../anchors.js';
import { placePropSafely } from '../placement.js';
import { fitOpening } from '../openings.js';
import { createDrape } from '../drapery.js';
import { createGlassLight, floorOf } from '../glass_light.js';
import { hangFixture, createCandleHolder } from '../hanging_lights.js';
import { placeVesselSafely } from '../vessels.js';
import { createOpenWater } from '../water_elements.js';
import { createFire } from '../fire_elements.js';
import { createDustDrift } from '../weather_elements.js';
import { createSunbeamDustMotes } from '../organics.js';

import { ARCH_KIT_VARIANTS } from '../arch/variants.js';
import { SEATING_VARIANTS } from '../seating.js';
import { DOOR_VARIANTS } from '../doors.js';
import { WINDOW_VARIANTS } from '../windows.js';
import { WALL_CONTROL_VARIANTS } from '../wall_controls.js';
import { VESSEL_VARIANTS } from '../vessels.js';
import { HANGING_LIGHT_VARIANTS, CANDLE_HOLDER_VARIANTS } from '../hanging_lights.js';
import { SCREEN_VARIANTS } from '../screens.js';
import { DEVICE_VARIANTS } from '../devices.js';
import { WRITTEN_VARIANTS } from '../written_media.js';
import { WRITING_VARIANTS } from '../writing_instruments.js';
import { FURNITURE_VARIANTS } from '../furniture.js';
import { PROP_VARIANTS } from '../props.js';
import { VENUE_VARIANTS } from '../venue.js';
import { HOSPITALITY_VARIANTS } from '../hospitality.js';

const PI = Math.PI;
const DEG = PI / 180;

/** Combined read-only lookup across every variant table in NEngine. */
export const ALL_VARIANT_ROWS = Object.freeze({
  ...ARCH_KIT_VARIANTS,
  ...SEATING_VARIANTS,
  ...DOOR_VARIANTS,
  ...WINDOW_VARIANTS,
  ...WALL_CONTROL_VARIANTS,
  ...VESSEL_VARIANTS,
  ...HANGING_LIGHT_VARIANTS,
  ...CANDLE_HOLDER_VARIANTS,
  ...SCREEN_VARIANTS,
  ...DEVICE_VARIANTS,
  ...WRITTEN_VARIANTS,
  ...WRITING_VARIANTS,
  ...FURNITURE_VARIANTS,
  ...PROP_VARIANTS,
  ...VENUE_VARIANTS,
  ...HOSPITALITY_VARIANTS,
});

/** Resolves a variant row from a bare key or `family.key` id. */
export function resolveVariantRow(key, family = null) {
  if (!key || typeof key !== 'string') return null;
  if (ALL_VARIANT_ROWS[key]) return ALL_VARIANT_ROWS[key];
  if (family && ALL_VARIANT_ROWS[`${family}.${key}`]) return ALL_VARIANT_ROWS[`${family}.${key}`];
  for (const prefix of ['vessel', 'chandelier', 'lamp', 'door', 'window', 'device', 'screen', 'book', 'chair', 'sofa', 'table', 'storage', 'stand', 'decor']) {
    if (ALL_VARIANT_ROWS[`${prefix}.${key}`]) return ALL_VARIANT_ROWS[`${prefix}.${key}`];
  }
  return null;
}

/**
 * Checks every variant-bearing object inside a composed indoor setting against `year`.
 * Items listed in `allow` (by variant id or object name) are permitted explicitly.
 */
export function auditSettingEra(setting, { year = null, allow = null } = {}) {
  const info = setting?.userData?.info;
  const targetYear = year ?? info?.setting?.year;
  if (!Number.isFinite(targetYear)) {
    throw new RangeError('auditSettingEra: setting has no numeric setting.year');
  }
  const permitted = new Set([...(info?.allow || []), ...(allow || [])]);
  const violations = [];
  const checked = [];

  const verify = (id, rawVariant, familyHint) => {
    if (!rawVariant || permitted.has(id) || permitted.has(rawVariant)) return;
    const row = resolveVariantRow(rawVariant, familyHint);
    if (!row) return;
    if (permitted.has(row.id)) return;
    checked.push({ id, variant: row.id, eraStart: row.eraStart, eraEnd: row.eraEnd });
    const ok = targetYear >= row.eraStart && (row.eraEnd === null || targetYear <= row.eraEnd);
    if (!ok) {
      violations.push({
        code: 'ERA_MISMATCH',
        id,
        variant: row.id,
        year: targetYear,
        years: [row.eraStart, row.eraEnd],
        message: `${id}: ${row.label || row.id} (${row.eraStart} to ${row.eraEnd ?? 'now'}) cannot stand in ${targetYear}`,
        suggestedFix: { action: 'replaceVariant', id, year: targetYear },
      });
    }
  };

  const seen = new Set();
  setting.traverse((o) => {
    const v1 = o.userData?.info?.variant;
    const v2 = o.userData?.nx?.physics?.variant?.id;
    const family = o.userData?.nx?.physics?.variant?.family ?? null;
    const key = v2 || v1;
    if (!key) return;
    const sig = `${o.name}|${key}`;
    if (seen.has(sig)) return;
    seen.add(sig);
    verify(o.name, key, family);
  });

  for (const item of info?.dressing?.placed || []) {
    if (!item.variant) continue;
    const sig = `placed|${item.id}|${item.variant}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    verify(item.id, item.variant, item.family);
  }

  return { ok: violations.length === 0, violations, checked: checked.length, year: targetYear };
}

/** Computes plain SI acoustics data for a composed indoor shell. */
export function computeAcoustics(shellInfo, { floorMaterial = 'limestone', wallMaterial = 'plaster', ceilingMaterial = 'plaster', extraSurfaces = [], typicalSources = [] } = {}) {
  const { width, depth, height } = shellInfo;
  const floorArea = Number((width * depth).toFixed(2));
  const wallArea = Number((2 * (width + depth) * height).toFixed(2));
  const openings =
    (shellInfo.backOpenings?.length || 0) +
    (shellInfo.leftOpenings?.length || 0) +
    (shellInfo.rightOpenings?.length || 0) +
    (shellInfo.frontOpenings?.length || 0);
  const surfaces = [
    { material: floorMaterial, area: floorArea },
    { material: wallMaterial, area: wallArea },
    { material: ceilingMaterial, area: floorArea },
    ...extraSurfaces.map((s) => ({ material: s.material, area: Number(s.area.toFixed(2)) })),
  ];
  return Object.freeze({
    space: 'indoor',
    volume: Number((width * depth * height).toFixed(2)),
    surfaces: Object.freeze(surfaces.map((s) => Object.freeze(s))),
    openings,
    typicalSources: Object.freeze([...typicalSources]),
  });
}

/**
 * Helper to derive room light-catching planes (floor + back + left wall) for `createGlassLight`.
 */
export function roomCatchSurfaces(shell, { floorAlbedo = 0.28, wallAlbedo = 0.24 } = {}) {
  const { width, depth, height } = shell.userData.info;
  return [
    floorOf(shell, { albedo: floorAlbedo }),
    // Inner face of back wall (z = -depth/2, facing +Z)
    { origin: [-width / 2, 0, -depth / 2], u: [1, 0, 0], v: [0, 1, 0], width, height, albedo: wallAlbedo },
    // Inner face of left wall (x = -width/2, facing +X)
    { origin: [-width / 2, 0, depth / 2], u: [0, 0, -1], v: [0, 1, 0], width: depth, height, albedo: wallAlbedo },
  ];
}

/**
 * Builds the dressing, dynamic elements, lighting presets, staging anchors, and API
 * contract on top of a `composeShell` shell.
 */
export function createSettingBuilder(K, shell, { wind: windOpts = null, weather: weatherOpts = null } = {}) {
  const info = shell.userData.info;
  const anchors = shell.userData.anchors;
  const placed = [];
  const slots = [];
  const slotMap = new Map();
  const seatAnchors = {};
  const standAnchors = {};
  const seatMeta = [];
  const standMeta = [];
  const fittedOpenings = {};
  const fixtures = {};
  const elements = {};
  const drapes = [];
  const hangingEntries = [];
  const candleEntries = [];
  const glassLights = [];
  const fireEntries = [];
  const waterEntries = [];
  const dustEntries = [];
  const motesEntries = [];
  const extraUpdaters = [];
  const screenEntries = [];

  // Shared wind field and weather director (zero-GC sample scratch reused on every call)
  let weather = weatherOpts
    ? (weatherOpts.evaluate ? weatherOpts : createWeather(weatherOpts))
    : createWeather({
        timeline: [{
          at: 0,
          wind: windOpts?.speed ?? 1.4,
          toward: windOpts?.toward ?? 52,
          gustiness: windOpts?.gustiness ?? 0.65,
          roughness: windOpts?.roughness ?? 'suburb',
        }],
        duration: 180,
        seed: windOpts?.seed ?? 7,
      });
  let wind = windOpts?.isWindField ? windOpts : (windOpts ? createWindField(windOpts) : weather.wind);

  const _windSample = createWindSample();
  const _airVec = [0, 0, 0];
  const _skyState = createDaylightState();
  const _tones = { zenith: [0.35, 0.38, 0.44], horizon: [0.42, 0.43, 0.46], sun: [0.85, 0.78, 0.68], sunDir: [0.4, 0.7, 0.5], lamps: [] };
  const _tmpPos = new T.Vector3();

  // Indoor air transfer: attenuates outdoor wind field smoothly into interior draught.
  let indoorDraughtScale = windOpts?.indoorScale ?? 0.35;

  const airAt = (x, y, z, t, out) => {
    wind.sample(x, Math.max(0.5, y), z, t, _windSample);
    out[0] = _windSample.x * indoorDraughtScale;
    out[1] = 0;
    out[2] = _windSample.z * indoorDraughtScale;
    return out;
  };

  const localWindAt = (obj) => {
    obj.getWorldPosition(_tmpPos);
    const px = _tmpPos.x;
    const py = Math.max(0.5, _tmpPos.y);
    const pz = _tmpPos.z;
    return (t, out) => {
      wind.sample(px, py, pz, t, _windSample);
      out[0] = _windSample.x * indoorDraughtScale;
      out[1] = 0;
      out[2] = _windSample.z * indoorDraughtScale;
      return out;
    };
  };

  function variantOf(obj, override = null) {
    if (override) return override;
    return obj?.userData?.nx?.physics?.variant?.id ?? obj?.userData?.info?.variant ?? null;
  }

  function recordPlaced(id, family, obj, variantOverride = null) {
    placed.push(Object.freeze({ id, family, variant: variantOf(obj, variantOverride) }));
    anchors.parts[id] = obj;
    return obj;
  }

  function fit(id, openingId, make, opts = {}, family = 'opening') {
    const obj = fitOpening(K, shell, openingId, make, opts);
    fittedOpenings[id] = obj;
    recordPlaced(id, family, obj);
    return obj;
  }

  function seatOn(id, family, obj, host, placeOpts = {}) {
    const isVessel = Boolean(obj?.userData?.info?.inner);
    if (isVessel && obj.userData.info.rest === 'none') {
      placeVesselSafely(obj, host, placeOpts);
    } else {
      placePropSafely(obj, host, placeOpts);
    }
    return recordPlaced(id, family, obj);
  }

  function addSlot(spec) {
    const { id, family, surface = null, at = null, yaw = 0, clearance = 0.25, note = '' } = spec;
    if (!id || !family) throw new RangeError('addSlot: id and family are required');
    if (slotMap.has(id)) throw new RangeError(`addSlot: duplicate slot "${id}"`);
    const entry = {
      id,
      family,
      ...(surface ? { surface } : {}),
      ...(at ? { at: Object.freeze([...at]) } : {}),
      yaw,
      clearance,
      note,
      filled: false,
      occupant: null,
    };
    slotMap.set(id, entry);
    slots.push(entry);
    return entry;
  }

  function addSeat(id, placeOrObj, label = id) {
    const place = placeOrObj?.userData?.anchors?.places?.[0] ?? placeOrObj;
    seatAnchors[id] = place;
    place.updateWorldMatrix(true, false);
    const p = new T.Vector3();
    place.getWorldPosition(p);
    seatMeta.push(Object.freeze({ id, label, at: Object.freeze([Number(p.x.toFixed(3)), Number(p.y.toFixed(3)), Number(p.z.toFixed(3))]) }));
    return place;
  }

  function addSeatsFrom(prefix, piece, labelPrefix = prefix) {
    const list = piece?.userData?.anchors?.places || [];
    if (!list.length) return [addSeat(prefix, piece, labelPrefix)];
    return list.map((pl, idx) => addSeat(list.length === 1 ? prefix : `${prefix}_${idx + 1}`, pl, list.length === 1 ? labelPrefix : `${labelPrefix} ${idx + 1}`));
  }

  function addStand(id, at, yaw = 0, label = id) {
    const node = K.anchor(shell, `${shell.name}.stand.${id}`, at[0], at[1], at[2]);
    node.rotation.y = yaw;
    standAnchors[id] = node;
    standMeta.push(Object.freeze({ id, label, at: Object.freeze(at.map((v) => Number(v.toFixed(3)))), yaw: Number(yaw.toFixed(3)) }));
    return node;
  }

  function addHangingLight(id, variant, opts = {}) {
    const { swingDisturbance = null, windScale = 0.85, ...hangOpts } = opts;
    const obj = hangFixture(K, shell, { variant, name: `${shell.name}.${id}`, ...hangOpts });
    fixtures[id] = obj;
    recordPlaced(id, 'chandelier', obj);
    const sampleAir = localWindAt(obj);
    const buildPlan = () => obj.userData.api.planSwing({
      duration: 60,
      wind: (t, out) => {
        sampleAir(t, out);
        out[0] *= windScale;
        out[2] *= windScale;
        return out;
      },
      ...(swingDisturbance ? { disturbances: swingDisturbance } : {}),
    });
    const entry = { id, obj, buildPlan, plan: buildPlan(), windScale, sampleAir };
    hangingEntries.push(entry);
    obj.userData.api.poseSwing(entry.plan, 0);
    obj.userData.api.setTime(0, 0, 0);
    return obj;
  }

  function addCandleHolder(id, variant, opts = {}) {
    const obj = createCandleHolder(K, shell, { variant, name: `${shell.name}.${id}`, ...opts });
    fixtures[id] = obj;
    recordPlaced(id, 'lamp', obj);
    candleEntries.push({ id, obj, sampleAir: localWindAt(obj) });
    obj.userData.api.setTime(0, 0, 0);
    return obj;
  }

  function addDrapePanel(id, parent, material, opts = {}) {
    const drape = createDrape(K, parent, material, opts);
    elements[id] = drape;
    drapes.push({ id, drape, gather: opts.gather ?? opts.w * 0.42 });
    if (opts.gather !== undefined) drape.shape(opts.gather);
    return drape;
  }

  function addGlassLight(id, win, opts = {}) {
    const gl = createGlassLight(K, shell, win, {
      surfaces: opts.surfaces ?? roomCatchSurfaces(shell),
      throwLength: opts.throwLength ?? 3.4,
      transmission: opts.transmission ?? 1,
      glow: opts.glow ?? 1.05,
      name: `${shell.name}.${id}`,
    });
    elements[id] = gl;
    glassLights.push({ id, gl, win });
    return gl;
  }

  function addFire(id, opts = {}) {
    const fire = createFire(K, shell, { name: `${shell.name}.${id}`, ...opts });
    elements[id] = fire;
    fixtures[id] = fire;
    fireEntries.push({ id, fire, baseLevel: opts.level ?? 1 });
    recordPlaced(id, 'fire', fire, null);
    return fire;
  }

  function addWater(id, opts = {}) {
    const water = createOpenWater(K, shell, { name: `${shell.name}.${id}`, ...opts });
    elements[id] = water;
    waterEntries.push({ id, water });
    recordPlaced(id, 'water', water, null);
    return water;
  }

  function addDust(id, opts = {}) {
    const dust = createDustDrift(K, shell, { name: `${shell.name}.${id}`, ...opts });
    elements[id] = dust;
    dustEntries.push({ id, dust, dryness: opts.dryness ?? 1 });
    return dust;
  }

  function addSunbeamMotes(id, opts = {}) {
    const motes = createSunbeamDustMotes(K, shell, { name: `${shell.name}.${id}`, ...opts });
    // Sunbeam dust motes are atmospheric air volumes, not solid colliding furniture.
    if (motes.userData.nx) delete motes.userData.nx.furniture;
    motes.traverse((o) => { o.userData.nxNoCollide = true; });
    elements[id] = motes;
    motesEntries.push({ id, motes });
    return motes;
  }

  function addScreen(id, obj, { mode = 'text', on = true, typed = Infinity } = {}) {
    screenEntries.push({ id, obj, mode, on, typed });
    if (obj.userData.api?.setContent) obj.userData.api.setContent(mode);
    if (obj.userData.api?.setTyped && Number.isFinite(typed)) obj.userData.api.setTyped(typed);
    if (obj.userData.api?.setPower) obj.userData.api.setPower(on, 40);
    return obj;
  }

  function addUpdater(fn) {
    extraUpdaters.push(fn);
  }

  function finalize({
    id,
    label,
    notes = '',
    lightingPresets,
    defaultLighting,
    views,
    acoustics,
    windScale = null,
    customAllow = [],
  }) {
    if (windScale !== null) indoorDraughtScale = windScale;
    const presetNames = Object.keys(lightingPresets);
    if (presetNames.length < 2) {
      throw new RangeError(`indoor setting "${id}": at least two lightingPresets are required`);
    }
    let activeName = defaultLighting ?? presetNames[0];
    if (!lightingPresets[activeName]) {
      throw new RangeError(`indoor setting "${id}": unknown defaultLighting "${activeName}"`);
    }

    // Merge any setting-level allow entries into shell info.
    if (customAllow.length) {
      info.allow = [...new Set([...(info.allow || []), ...customAllow])];
    }

    function applyPresetState(name) {
      const preset = lightingPresets[name];
      if (!preset) {
        throw new RangeError(`${shell.name}.setLighting: unknown preset "${name}" (expected ${presetNames.join(', ')})`);
      }
      activeName = name;
      info.activeLighting = name;

      if (preset.glow !== undefined) shell.userData.api?.setGlow?.(preset.glow);

      // Update fixture levels according to preset.fixtureLevels or preset.artificialLevel
      const art = preset.artificialLevel ?? 1;
      for (const h of hangingEntries) {
        const lvl = preset.fixtureLevels?.[h.id] ?? art;
        h.obj.userData.api?.setLevel?.(lvl);
      }
      for (const c of candleEntries) {
        const lvl = preset.fixtureLevels?.[c.id] ?? art;
        c.obj.userData.api?.setLevel?.(lvl);
      }
      for (const f of fireEntries) {
        const lvl = preset.fixtureLevels?.[f.id] ?? (preset.fireLevel ?? art);
        f.level = lvl;
        f.fire.userData.api.update(0, { wind, tones: _tones, level: lvl });
      }
      for (const s of screenEntries) {
        const on = preset.screenLevels?.[s.id] ?? (preset.screensOn ?? true);
        s.obj.userData.api?.setPower?.(Boolean(on), 40);
      }

      // Sync daylight & stained glass projections immediately
      if (preset.daylight) {
        evalDaylight(preset.daylight, _skyState);
        const exp = preset.exposure?.keyLux
          ? createExposure(preset.exposure)
          : createExposure({ keyLux: Math.max(50, _skyState.sunLux * 0.4 + _skyState.skyLux), biasStops: preset.exposure?.biasStops ?? 0 });
        _tones.zenith[0] = _skyState.skyColor[0] * 0.45;
        _tones.zenith[1] = _skyState.skyColor[1] * 0.45;
        _tones.zenith[2] = _skyState.skyColor[2] * 0.45;
        _tones.horizon[0] = _skyState.skyColor[0] * 0.55;
        _tones.horizon[1] = _skyState.skyColor[1] * 0.55;
        _tones.horizon[2] = _skyState.skyColor[2] * 0.55;
        _tones.sun[0] = _skyState.sunColor[0];
        _tones.sun[1] = _skyState.sunColor[1];
        _tones.sun[2] = _skyState.sunColor[2];
        _tones.sunDir[0] = _skyState.sunDir[0];
        _tones.sunDir[1] = _skyState.sunDir[1];
        _tones.sunDir[2] = _skyState.sunDir[2];
        for (const g of glassLights) g.gl.update(_skyState, exp);
      } else {
        evalDaylight({ sunElevation: -18, sunAzimuth: 0 }, _skyState);
        const exp = createExposure({ keyLux: 25 });
        for (const g of glassLights) g.gl.update(_skyState, exp);
      }
      return preset;
    }

    const _fireOpts = { wind: null, tones: _tones, level: 1 };
    const _waterOpts = { tones: _tones };
    const _dustOpts = { wind: null, tones: _tones, dryness: 1 };
    const _extraCtx = { wind: null, tones: _tones, preset: null };
    const _draughtOpts = { shelter: 0 };

    // Collect flame/oil/hearth emitters once so wind draught coherently drives every indoor flame
    shell.updateMatrixWorld(true);
    const flameEmitters = collectEmitters(shell).filter(
      (e) => e.flicker && (e.flicker.class === 'candle' || e.flicker.class === 'oil' || e.flicker.class === 'hearth'),
    );

    function setTime(t, opts = {}) {
      if (!Number.isFinite(t)) throw new RangeError(`${shell.name}.setTime: t must be finite`);
      const activeWind = opts.wind ?? wind;
      const prevWind = wind;
      wind = activeWind;

      // Feed room wind draught into every candle/oil-lamp/hearth emitter coherently
      _draughtOpts.shelter = Math.max(0, Math.min(0.95, 1 - indoorDraughtScale));
      for (let i = 0; i < flameEmitters.length; i++) {
        applyDraught(flameEmitters[i], activeWind, t, _draughtOpts);
      }

      for (let i = 0; i < drapes.length; i++) {
        drapes[i].drape.air(t, airAt);
      }
      for (let i = 0; i < hangingEntries.length; i++) {
        const h = hangingEntries[i];
        h.obj.userData.api.poseSwing(h.plan, t);
        h.obj.userData.api.setTime(t, h.sampleAir);
      }
      for (let i = 0; i < candleEntries.length; i++) {
        const c = candleEntries[i];
        c.sampleAir(t, _airVec);
        c.obj.userData.api.setTime(t, _airVec[0], _airVec[2]);
      }
      _fireOpts.wind = activeWind;
      for (let i = 0; i < fireEntries.length; i++) {
        const f = fireEntries[i];
        _fireOpts.level = f.level ?? f.baseLevel;
        f.fire.userData.api.update(t, _fireOpts);
      }
      for (let i = 0; i < waterEntries.length; i++) {
        waterEntries[i].water.userData.api.update(t, _waterOpts);
      }
      _dustOpts.wind = activeWind;
      for (let i = 0; i < dustEntries.length; i++) {
        const d = dustEntries[i];
        _dustOpts.dryness = d.dryness;
        d.dust.userData.api.update(t, _dustOpts);
      }
      for (let i = 0; i < motesEntries.length; i++) {
        motesEntries[i].motes.userData.api.setTime(t);
      }
      for (let i = 0; i < screenEntries.length; i++) {
        screenEntries[i].obj.userData.api?.setTime?.(t);
      }
      _extraCtx.wind = activeWind;
      _extraCtx.preset = lightingPresets[activeName];
      for (let i = 0; i < extraUpdaters.length; i++) {
        extraUpdaters[i](t, _extraCtx);
      }
      wind = prevWind;
      return shell;
    }

    function setWind(nextWind) {
      wind = nextWind?.isWindField ? nextWind : createWindField(nextWind);
      for (let i = 0; i < hangingEntries.length; i++) {
        hangingEntries[i].plan = hangingEntries[i].buildPlan();
      }
      info.wind = Object.freeze({ speed: wind.speed, toward: wind.toward, gustiness: wind.gustiness, indoorScale: indoorDraughtScale });
      return wind;
    }

    function setWeather(nextWeather) {
      weather = nextWeather?.evaluate ? nextWeather : createWeather(nextWeather);
      setWind(weather.wind);
      return weather;
    }

    function fillSlot(slotId, object) {
      const slot = slotMap.get(slotId);
      if (!slot) {
        throw new RangeError(`${shell.name}.fillSlot: unknown slot "${slotId}" (expected ${[...slotMap.keys()].join(', ') || 'none'})`);
      }
      if (slot.filled) {
        throw new RangeError(`${shell.name}.fillSlot: slot "${slotId}" is already filled`);
      }
      if (!object || !object.isObject3D) {
        throw new TypeError(`${shell.name}.fillSlot: object must be a Three.js Object3D`);
      }
      if (slot.surface) {
        const host = anchors.parts[slot.surface] || shell;
        const placeOpts = { yaw: slot.yaw, ...(slot.surfaceId ? { surfaceId: slot.surfaceId } : {}), ...(slot.uv ? { u: slot.uv[0], v: slot.uv[1] } : {}) };
        if (object.userData?.info?.inner && object.userData.info.rest === 'none') {
          placeVesselSafely(object, host, placeOpts);
        } else {
          placePropSafely(object, host, placeOpts);
        }
      } else if (slot.at) {
        shell.add(object);
        object.position.set(slot.at[0], slot.at[1], slot.at[2]);
        object.rotation.y = slot.yaw ?? 0;
      } else {
        shell.add(object);
      }
      slot.filled = true;
      slot.occupant = object.name || slotId;
      placed.push(Object.freeze({ id: slotId, family: slot.family, variant: variantOf(object) }));
      anchors.parts[slotId] = object;
      return object;
    }

    /**
     * Instantiates `createPhysicalLighting` for the named (or active) lighting preset,
     * applying hue scheme tinting, soft shadows, window shafts, and `createGlassLight` updates.
     */
    function createLighting(name = activeName, overrides = {}) {
      const preset = applyPresetState(name);
      shell.updateMatrixWorld(true);
      const physSpec = {
        emitters: shell,
        daylight: preset.daylight ?? null,
        daylightFactor: preset.daylightFactor ?? (preset.daylight ? 0.14 : 0),
        groundAlbedo: preset.groundAlbedo ?? 0.24,
        room: preset.room ?? { surfaceArea: roomSurfaceArea(info), reflectance: 0.30 },
        exposure: preset.exposure ?? { keyLux: 120, biasStops: 0 },
        white: preset.white ?? 4600,
        adaptation: preset.adaptation ?? 0.78,
        constrained: preset.constrained ?? true,
        strength: preset.strength ?? 'restrained',
        softShadows: preset.softShadows ?? true,
        focus: preset.focus ?? [0, 1.2, 0],
        maxAreas: preset.maxAreas ?? 2,
        maxSpots: preset.maxSpots ?? (preset.daylight && preset.windowShafts !== false ? 1 : 2),
        maxPoints: preset.maxPoints ?? 8,
        label: preset.label ?? name,
        ...overrides,
      };
      const phys = createPhysicalLighting(physSpec);
      const scheme = preset.hue ? buildLightScheme(preset.hue, { strength: preset.strength ?? 'restrained' }) : null;
      const glassTone = glassLights.length ? glassLights[0].gl.tone(phys.tone) : phys.tone;

      const evaluate = (t, extras = {}) => {
        let winLight = null;
        if (preset.daylight && preset.windowShafts !== false) {
          evalDaylight(preset.daylight, phys.sky);
          const opening = preset.windowOpening ?? info.lightEntries.find((e) => e.kind === 'window' || e.kind === 'oculus');
          if (opening && opening.kind === 'window') {
            const normal = opening.direction;
            const up = [0, 1, 0];
            const right = [normal[2], 0, -normal[0]];
            const center = [
              opening.position[0] + normal[0] * (info.wallT + 0.35),
              opening.position[1],
              opening.position[2] + normal[2] * (info.wallT + 0.35),
            ];
            winLight = createWindowLight(
              {
                center,
                right,
                up,
                normal,
                width: opening.width,
                height: opening.height,
                reveal: info.wallT || 0.2,
                cols: preset.shaftCols ?? 2,
                rows: preset.shaftRows ?? 3,
              },
              {
                sky: phys.sky,
                exposure: phys.exposure,
                tone: glassTone,
                target: preset.focus ?? [0, 1.0, 0],
                transmission: preset.windowTransmission ?? 0.75,
                visibility: preset.shaftVisibility ?? 26,
                reach: preset.shaftReach ?? 2.8,
                shaftGain: preset.shaftGain ?? 1.0,
              },
            );
          }
          for (const g of glassLights) g.gl.update(phys.sky, phys.exposure, phys.tone);
        }
        const state = phys.evaluate(t, {
          ...(winLight ? { window: winLight } : {}),
          ...extras,
        });
        // Subtle scheme tinting on fill/ambient when a hue scheme is specified on a physical rig
        if (scheme && preset.hueBlend > 0) {
          const b = preset.hueBlend;
          for (let c = 0; c < 3; c++) {
            state.hemi.sky[c] = state.hemi.sky[c] * (1 - b) + scheme.ambient[c] * b;
          }
        }
        return state;
      };

      const update = (t) => {
        setTime(t);
        phys.update(t);
      };

      return { lighting: phys, preset, scheme, evaluate, update };
    }

    // Attach required plain-data contract fields on userData.info
    const frozenPresets = Object.freeze(
      Object.fromEntries(Object.entries(lightingPresets).map(([k, v]) => [k, Object.freeze({ softShadows: true, ...v })])),
    );

    Object.assign(info, {
      id,
      label,
      notes,
      dressing: { placed, slots },
      lightingPresets: frozenPresets,
      activeLighting: activeName,
      views: Object.freeze(views.map((v) => Object.freeze({ ...v, target: Object.freeze([...v.target]) }))),
      acoustics,
      staging: Object.freeze({
        seats: Object.freeze(seatMeta),
        standing: Object.freeze(standMeta),
        walkPath: info.walkPath,
      }),
      wind: Object.freeze({ speed: wind.speed, toward: wind.toward, gustiness: wind.gustiness, indoorScale: indoorDraughtScale }),
    });

    Object.assign(anchors, {
      fittedOpenings,
      fixtures,
      elements,
      staging: { seats: seatAnchors, standing: standAnchors },
    });

    const prevApi = shell.userData.api || {};
    shell.userData.api = {
      ...prevApi,
      setLighting: applyPresetState,
      fillSlot,
      setTime,
      setWind,
      setWeather,
      createLighting,
      getWind: () => wind,
      getWeather: () => weather,
      applyLightScheme: (moodOrName, schemeName, opts) => applyLightScheme(moodOrName, schemeName, opts),
    };

    // Initialize default lighting state and t = 0 cleanly
    applyPresetState(activeName);
    setTime(0);
    return shell;
  }

  return {
    shell,
    info,
    anchors,
    place: recordPlaced,
    fit,
    seatOn,
    addSlot,
    addSeat,
    addSeatsFrom,
    addStand,
    addHangingLight,
    addCandleHolder,
    addDrapePanel,
    addGlassLight,
    addFire,
    addWater,
    addDust,
    addSunbeamMotes,
    addScreen,
    addUpdater,
    getWind: () => wind,
    getWeather: () => weather,
    airAt,
    finalize,
  };
}

// ── Watertight Period-Accurate Architectural Accents & Furniture Helpers ─────
// Used where no exact period counterpart exists in a catalog without creating an
// anachronism (e.g., 1st-c. bronze oil lamp stand, medieval sloped carrel desk,
// 15th-c. iron sanctuary pricket torchère, 16th-c. walnut intarsia & brass
// candelabrum, 18th-c. marble chimneypiece, 1980s EIA-310 magnetic tape rack).

function flameCone(K, parent, x, y, z, r, name) {
  const mat = K.mat('#FFE2A8', 0.35, 0, { emissive: '#FFA94D', emissiveIntensity: 2.0, unique: true });
  const mesh = K.lathe(
    parent,
    mat,
    [[0, 0], [r * 0.72, r * 0.55], [r, r * 1.45], [r * 0.52, r * 3.0], [0, r * 4.4]],
    x,
    y,
    z,
    14,
  );
  mesh.name = name;
  mesh.userData.nxNoShadow = true;
  mesh.userData.nxNoBake = true;
  return { mesh, mat };
}

/**
 * Roman tripod bronze oil-lamp stand with twin-nozzle terracotta/bronze oil lamp.
 * Photometrically tagged with `olive_oil_lamp` (2 nozzles x 14 lm = 28 lm).
 */
export function buildBronzeOilLampStand(K, parent, opts = {}) {
  const name = uid('BronzeOilLamp', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const h = opts.height ?? 1.24;
  const bronze = K.m.bronzeDark;
  const clay = K.m.clay;

  // Tripod base + fluted bronze stem + saucer dish
  K.lathe(g, bronze, [
    [0, 0], [0.16, 0], [0.15, 0.025], [0.06, 0.065],
    [0.022, 0.14], [0.018, h - 0.08], [0.032, h - 0.04],
    [0.105, h - 0.015], [0.108, h], [0, h],
  ], 0, 0, 0, 22).name = `${name}.stand`;

  // Twin-nozzle Roman oil lamp reservoir
  K.lathe(g, clay, [
    [0, h], [0.048, h], [0.072, h + 0.024], [0.062, h + 0.046], [0.022, h + 0.042], [0, h + 0.042],
  ], 0, 0, 0, 20).name = `${name}.lamp`;
  for (const sx of [-1, 1]) {
    const noz = K.cyl(g, clay, sx * 0.072, h + 0.028, 0, 0.014, 0.055, 10, 0.018);
    noz.rotation.z = PI / 2;
    noz.name = `${name}.nozzle.${sx > 0 ? 'r' : 'l'}`;
  }
  const fL = flameCone(K, g, -0.095, h + 0.038, 0, 0.0095, `${name}.flameL`);
  const fR = flameCone(K, g, 0.095, h + 0.038, 0, 0.0095, `${name}.flameR`);
  const anchor = K.anchor(g, `${name}.glow`, 0, h + 0.065, 0);
  const emitter = tagEmitter(g, {
    source: 'olive_oil_lamp',
    count: 2,
    lumens: 28,
    anchor,
    group: opts.group ?? null,
    look: { color: '#EAA254', intensity: 1.5, distance: 4.8, decay: 2 },
    drive(f, level) {
      const s = Math.max(0.05, f.height * level);
      fL.mesh.scale.set(f.width, s, f.width);
      fR.mesh.scale.set(f.width, s, f.width);
      fL.mesh.rotation.set(f.leanX, 0, f.leanZ);
      fR.mesh.rotation.set(f.leanX, 0, f.leanZ);
      fL.mat.emissiveIntensity = 1.9 * f.gain * level;
      fR.mat.emissiveIntensity = 1.9 * f.gain * level;
      fL.mesh.visible = level > 0.02;
      fR.mesh.visible = level > 0.02;
    },
  });
  tagFurniture(g, {
    id: name,
    kind: 'lamp_stand',
    grounded: true,
    corridorExempt: true,
    solids: [solidSpan('stand', -0.16, 0.16, 0, h + 0.06, -0.16, 0.16)],
  });
  const setLevel = (u) => { emitter.state.level = Math.max(0, u); };
  return expose(g, { setLevel }, { glow: anchor }, { height: h + 0.05 });
}

/**
 * Forged-iron Gothic floor sanctuary pricket torchère (14th–15th c., `beeswax_candle`).
 */
export function buildGothicPricketTorchere(K, parent, opts = {}) {
  const name = uid('GothicTorchere', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const h = opts.height ?? 1.38;
  const iron = K.m.castIron;
  const wax = K.mat('#DFD4B8', 0.72, 0, { name: 'beeswaxTaper' });

  K.lathe(g, iron, [
    [0, 0], [0.18, 0], [0.165, 0.032], [0.068, 0.09], [0.024, 0.18],
    [0.020, h * 0.52], [0.045, h * 0.56], [0.020, h * 0.60],
    [0.018, h - 0.08], [0.095, h - 0.02], [0.102, h], [0, h],
  ], 0, 0, 0, 18).name = `${name}.stem`;
  K.cylOn(g, wax, 0, h, 0, 0.026, 0.28, 16).name = `${name}.candle`;
  const flame = flameCone(K, g, 0, h + 0.28, 0, 0.011, `${name}.flame`);
  const anchor = K.anchor(g, `${name}.glow`, 0, h + 0.31, 0);
  const emitter = tagEmitter(g, {
    source: 'beeswax_candle',
    count: 1,
    lumens: 14,
    anchor,
    group: opts.group ?? null,
    look: { color: '#EAA65A', intensity: 1.2, distance: 4.5, decay: 2 },
    drive(f, level) {
      flame.mesh.scale.set(f.width, Math.max(0.05, f.height * level), f.width);
      flame.mesh.rotation.set(f.leanX, 0, f.leanZ);
      flame.mat.emissiveIntensity = 1.9 * f.gain * level;
      flame.mesh.visible = level > 0.02;
    },
  });
  tagFurniture(g, {
    id: name,
    kind: 'lamp_stand',
    grounded: true,
    corridorExempt: true,
    solids: [solidSpan('torchere', -0.18, 0.18, 0, h + 0.29, -0.18, 0.18)],
  });
  return expose(g, { setLevel: (u) => { emitter.state.level = Math.max(0, u); } }, { glow: anchor }, { height: h + 0.28 });
}

/**
 * Small medieval forged-iron desk pricket candlestick (`beeswax_candle`).
 */
export function buildPricketCandle(K, parent, opts = {}) {
  const name = uid('PricketCandle', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const iron = K.m.castIron;
  const wax = K.mat('#DFD4B8', 0.72, 0, { name: 'beeswaxDesk' });
  K.lathe(g, iron, [
    [0, 0], [0.055, 0], [0.052, 0.014], [0.018, 0.036], [0.012, 0.11], [0.044, 0.132], [0.046, 0.14], [0, 0.14],
  ], 0, 0, 0, 18).name = `${name}.base`;
  K.cylOn(g, wax, 0, 0.14, 0, 0.014, 0.15, 14).name = `${name}.wax`;
  const flame = flameCone(K, g, 0, 0.29, 0, 0.008, `${name}.flame`);
  const anchor = K.anchor(g, `${name}.glow`, 0, 0.31, 0);
  const emitter = tagEmitter(g, {
    source: 'beeswax_candle',
    count: 1,
    lumens: 13,
    anchor,
    group: opts.group ?? null,
    look: { color: '#EAA65A', intensity: 0.9, distance: 3.4, decay: 2 },
    drive(f, level) {
      flame.mesh.scale.set(f.width, Math.max(0.05, f.height * level), f.width);
      flame.mesh.rotation.set(f.leanX, 0, f.leanZ);
      flame.mat.emissiveIntensity = 1.9 * f.gain * level;
      flame.mesh.visible = level > 0.02;
    },
  });
  tagProp(g, { id: name, key: Boolean(opts.key) });
  return expose(g, { setLevel: (u) => { emitter.state.level = Math.max(0, u); } }, { glow: anchor }, { height: 0.30 });
}

/**
 * 16th-century Renaissance three-branch bronze candelabrum (`beeswax_candle` x 3 = 39 lm).
 */
export function buildRenaissanceCandelabrum(K, parent, opts = {}) {
  const name = uid('RenaissanceCandelabrum', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const brass = K.m.brass;
  const wax = K.mat('#DFD4B8', 0.72, 0, { name: 'beeswaxRen' });
  K.lathe(g, brass, [
    [0, 0], [0.072, 0], [0.068, 0.022], [0.024, 0.06], [0.016, 0.18],
    [0.032, 0.22], [0.016, 0.26], [0.022, 0.32], [0.038, 0.34], [0, 0.34],
  ], 0, 0, 0, 20).name = `${name}.stem`;
  const flames = [];
  for (const sx of [-1, 1]) {
    K.rod(g, brass, [0, 0.23, 0], [sx * 0.11, 0.29, 0], 0.008, 10).name = `${name}.arm.${sx > 0 ? 'r' : 'l'}`;
    K.lathe(g, brass, [[0, 0.28], [0.028, 0.295], [0.030, 0.31], [0, 0.31]], sx * 0.11, 0, 0, 14).name = `${name}.bobeche.${sx > 0 ? 'r' : 'l'}`;
    K.cylOn(g, wax, sx * 0.11, 0.31, 0, 0.011, 0.14, 12).name = `${name}.candle.${sx > 0 ? 'r' : 'l'}`;
    flames.push(flameCone(K, g, sx * 0.11, 0.45, 0, 0.0075, `${name}.flame.${sx > 0 ? 'r' : 'l'}`));
  }
  K.cylOn(g, wax, 0, 0.34, 0, 0.012, 0.15, 12).name = `${name}.candleC`;
  flames.push(flameCone(K, g, 0, 0.49, 0, 0.008, `${name}.flameC`));
  const anchor = K.anchor(g, `${name}.glow`, 0, 0.48, 0);
  const emitter = tagEmitter(g, {
    source: 'beeswax_candle',
    count: 3,
    lumens: 39,
    anchor,
    group: opts.group ?? null,
    look: { color: '#EAA65A', intensity: 1.4, distance: 4.2, decay: 2 },
    drive(f, level) {
      for (const fl of flames) {
        fl.mesh.scale.set(f.width, Math.max(0.05, f.height * level), f.width);
        fl.mesh.rotation.set(f.leanX, 0, f.leanZ);
        fl.mat.emissiveIntensity = 1.9 * f.gain * level;
        fl.mesh.visible = level > 0.02;
      }
    },
  });
  tagProp(g, { id: name, key: Boolean(opts.key) });
  return expose(g, { setLevel: (u) => { emitter.state.level = Math.max(0, u); } }, { glow: anchor }, { height: 0.49 });
}

/**
 * Carved oak medieval scriptorium trestle writing desk with rear book-shelf lip and
 * compliant >= 220 mm under-apron clearance.
 */
export function buildScriptoriumDesk(K, parent, opts = {}) {
  const name = uid('ScriptoriumDesk', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const w = opts.width ?? 1.38;
  const d = opts.depth ?? 0.72;
  const topY = opts.topY ?? 0.76;
  const underApronY = topY - 0.06;
  const wood = K.m[opts.wood ?? 'oak'];

  // Slab tabletop + rear raised manuscript shelf + heavy trestle standards & stretcher
  K.roundedBox(g, wood, 0, topY - 0.025, 0, w, 0.05, d, { radius: 0.008 }).name = `${name}.top`;
  K.boxOn(g, wood, 0, topY, -d / 2 + 0.035, w - 0.04, 0.055, 0.05).name = `${name}.rearLip`;
  for (const sx of [-1, 1]) {
    const lx = sx * (w / 2 - 0.14);
    K.boxOn(g, wood, lx, 0, 0, 0.08, 0.065, d - 0.10).name = `${name}.foot.${sx > 0 ? 'r' : 'l'}`;
    K.boxOn(g, wood, lx, 0.065, 0, 0.065, underApronY - 0.065, d - 0.22).name = `${name}.standard.${sx > 0 ? 'r' : 'l'}`;
  }
  K.boxOn(g, wood, 0, 0.18, -0.06, w - 0.34, 0.065, 0.055).name = `${name}.stretcher`;

  const surfaceId = `${name}.top`;
  tagSurface(g, {
    id: surfaceId,
    type: 'desk',
    topY,
    underApronY,
    rect: { minX: -w / 2, maxX: w / 2, minZ: -d / 2 + 0.065, maxZ: d / 2 },
    edges: { minX: 'free', maxX: 'free', minZ: 'bounded', maxZ: 'user_edge' },
  });
  tagFurniture(g, {
    id: name,
    kind: 'desk',
    grounded: true,
    solids: [
      solidSpan('top', -w / 2, w / 2, underApronY, topY, -d / 2, d / 2),
      solidSpan('leftLeg', -w / 2 + 0.10, -w / 2 + 0.18, 0, underApronY, -d / 2 + 0.05, d / 2 - 0.05),
      solidSpan('rightLeg', w / 2 - 0.18, w / 2 - 0.10, 0, underApronY, -d / 2 + 0.05, d / 2 - 0.05),
    ],
  });
  return expose(g, {}, {}, { width: w, depth: d, topY, underApronY, surfaceId });
}

/**
 * Carved oak monastic or Gothic choir bench with poppyhead-style ends and tagged sitter places.
 */
export function buildTimberBench(K, parent, opts = {}) {
  const name = uid('TimberBench', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const w = opts.width ?? 1.48;
  const d = opts.depth ?? 0.44;
  const seatY = opts.seatY ?? 0.45;
  const backH = opts.backed ? (opts.backH ?? 0.96) : 0;
  const wood = K.m[opts.wood ?? 'oak'];

  K.roundedBox(g, wood, 0, seatY - 0.022, 0, w, 0.044, d, { radius: 0.007 }).name = `${name}.seat`;
  for (const sx of [-1, 1]) {
    const ex = sx * (w / 2 - 0.065);
    K.boxOn(g, wood, ex, 0, 0, 0.055, seatY - 0.044, d - 0.04).name = `${name}.end.${sx > 0 ? 'r' : 'l'}`;
    if (opts.backed) {
      K.boxOn(g, wood, ex, seatY, -d / 2 + 0.035, 0.058, backH - seatY, 0.062).name = `${name}.post.${sx > 0 ? 'r' : 'l'}`;
      K.lathe(g, wood, [[0, 0], [0.026, 0.02], [0.034, 0.06], [0.018, 0.11], [0, 0.135]], ex, backH, -d / 2 + 0.035, 14).name = `${name}.finial.${sx > 0 ? 'r' : 'l'}`;
    }
  }
  K.boxOn(g, wood, 0, 0.14, 0, w - 0.18, 0.05, 0.045).name = `${name}.stretcher`;
  if (opts.backed) {
    K.boxOn(g, wood, 0, seatY + 0.06, -d / 2 + 0.032, w - 0.16, backH - seatY - 0.11, 0.032).name = `${name}.backPanel`;
    K.boxOn(g, wood, 0, backH - 0.05, -d / 2 + 0.036, w - 0.10, 0.052, 0.056).name = `${name}.crestRail`;
  }

  const placeCount = Math.max(1, Math.floor(w / 0.62));
  const places = [];
  for (let i = 0; i < placeCount; i++) {
    const px = placeCount === 1 ? 0 : ((i / (placeCount - 1)) - 0.5) * (w - 0.60);
    const node = K.anchor(g, `${name}.place.${i}`, px, 0, 0);
    tagAnchors(node, {
      seat: {
        node,
        at: [0, seatY, 0.02],
        y: [0, 1, 0],
        z: [0, 0, 1],
        height: seatY,
        width: w / placeCount,
        depth: d,
        backHeight: backH || seatY,
        sitters: 1,
        legless: false,
        pitch: 0,
        backPitch: 0,
        armHeight: null,
      },
    });
    node.userData.info = { seatY, seatFrontZ: d / 2, ahead: d / 2 - 0.02 };
    places.push(node);
  }
  tagAnchors(g, {
    seat: {
      node: g,
      at: [0, seatY, 0.02],
      y: [0, 1, 0],
      z: [0, 0, 1],
      height: seatY,
      width: w,
      depth: d,
      backHeight: backH || seatY,
      sitters: placeCount,
      legless: false,
      pitch: 0,
      backPitch: 0,
      armHeight: null,
    },
  });
  tagFurniture(g, {
    id: name,
    kind: 'bench',
    grounded: true,
    solids: [
      solidSpan('seat', -w / 2, w / 2, 0, seatY, -d / 2, d / 2),
      ...(opts.backed ? [solidSpan('back', -w / 2, w / 2, seatY, backH + 0.12, -d / 2, -d / 2 + 0.07)] : []),
    ],
  });
  return expose(g, {}, { places }, { width: w, depth: d, seatY, seatFrontZ: d / 2, seatWidth: w, sitZ: 0.02 });
}

/**
 * Carved walnut Renaissance panelled scholar's table-desk or 18th-c. salon table
 * with compliant >= 220 mm knee clearance and tagged tabletop surface.
 */
export function buildPeriodTable(K, parent, opts = {}) {
  const name = uid('PeriodTable', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const w = opts.width ?? 1.48;
  const d = opts.depth ?? 0.78;
  const topY = opts.topY ?? 0.76;
  const apronH = opts.apronH ?? 0.075;
  const underApronY = topY - 0.036 - apronH;
  const wood = K.m[opts.wood ?? 'walnut'];
  const trim = K.m[opts.trim ?? 'brass'];

  K.roundedBox(g, wood, 0, topY - 0.018, 0, w, 0.036, d, { radius: 0.008 }).name = `${name}.top`;
  // Recessed apron frame
  K.boxOn(g, wood, 0, underApronY, -d / 2 + 0.055, w - 0.14, apronH, 0.032).name = `${name}.apronBack`;
  K.boxOn(g, wood, 0, underApronY, d / 2 - 0.055, w - 0.14, apronH, 0.032).name = `${name}.apronFront`;
  for (const sx of [-1, 1]) {
    K.boxOn(g, wood, sx * (w / 2 - 0.065), underApronY, 0, 0.032, apronH, d - 0.12).name = `${name}.apronSide.${sx > 0 ? 'r' : 'l'}`;
    for (const sz of [-1, 1]) {
      const lx = sx * (w / 2 - 0.085);
      const lz = sz * (d / 2 - 0.085);
      K.lathe(g, wood, [
        [0, 0], [0.024, 0], [0.028, 0.04], [0.020, 0.12], [0.032, 0.24],
        [0.022, 0.36], [0.030, underApronY - 0.04], [0.034, underApronY + apronH], [0, underApronY + apronH],
      ], lx, 0, lz, 14).name = `${name}.leg.${sx > 0 ? 'r' : 'l'}.${sz > 0 ? 'f' : 'b'}`;
    }
  }
  if (opts.drawerPulls !== false) {
    for (const sx of [-0.28, 0.28]) {
      K.egg(g, trim, sx * w, underApronY + apronH * 0.5, d / 2 - 0.034, 0.012, 0.012, 0.014, 10).name = `${name}.pull`;
    }
  }
  const surfaceId = `${name}.top`;
  tagSurface(g, {
    id: surfaceId,
    type: opts.surfaceType ?? 'table',
    topY,
    underApronY,
    rect: { minX: -w / 2, maxX: w / 2, minZ: -d / 2, maxZ: d / 2 },
    edges: { minX: 'free', maxX: 'free', minZ: 'free', maxZ: 'user_edge' },
  });
  tagFurniture(g, {
    id: name,
    kind: 'table',
    grounded: true,
    solids: [
      solidSpan('top', -w / 2, w / 2, underApronY, topY, -d / 2, d / 2),
      solidSpan('legFL', -w / 2 + 0.05, -w / 2 + 0.12, 0, underApronY, d / 2 - 0.12, d / 2 - 0.05),
      solidSpan('legFR', w / 2 - 0.12, w / 2 - 0.05, 0, underApronY, d / 2 - 0.12, d / 2 - 0.05),
      solidSpan('legBL', -w / 2 + 0.05, -w / 2 + 0.12, 0, underApronY, -d / 2 + 0.05, -d / 2 + 0.12),
      solidSpan('legBR', w / 2 - 0.12, w / 2 - 0.05, 0, underApronY, -d / 2 + 0.05, -d / 2 + 0.12),
    ],
  });
  return expose(g, {}, {}, { width: w, depth: d, topY, underApronY, surfaceId });
}

/**
 * Roman carved limestone/marble side table (mensa) with tagged top surface.
 */
export function buildStoneMensa(K, parent, opts = {}) {
  const name = uid('StoneMensa', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const w = opts.width ?? 0.92;
  const d = opts.depth ?? 0.56;
  const topY = opts.topY ?? 0.62;
  const stone = K.m.ashlar;
  K.roundedBox(g, stone, 0, topY - 0.028, 0, w, 0.056, d, { radius: 0.008 }).name = `${name}.slab`;
  for (const sx of [-1, 1]) {
    K.boxOn(g, stone, sx * (w / 2 - 0.12), 0, 0, 0.085, topY - 0.056, d - 0.10).name = `${name}.trapezophoron.${sx > 0 ? 'r' : 'l'}`;
  }
  const surfaceId = `${name}.top`;
  tagSurface(g, {
    id: surfaceId,
    type: 'table',
    topY,
    underApronY: topY - 0.056,
    rect: { minX: -w / 2, maxX: w / 2, minZ: -d / 2, maxZ: d / 2 },
    edges: { minX: 'free', maxX: 'free', minZ: 'free', maxZ: 'free' },
  });
  tagFurniture(g, {
    id: name,
    kind: 'table',
    grounded: true,
    solids: [solidSpan('mensa', -w / 2, w / 2, 0, topY, -d / 2, d / 2)],
  });
  return expose(g, {}, {}, { width: w, depth: d, topY, surfaceId });
}

/**
 * Sculpted 18th-century marble fireplace surround with hearth slab, mantel shelf surface,
 * and arched gilded overmantel mirror frame.
 */
export function buildFireplaceSurround(K, parent, opts = {}) {
  const name = uid('FireplaceSurround', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const w = opts.width ?? 1.62;
  const h = opts.height ?? 1.24;
  const d = opts.depth ?? 0.56;
  const openW = 0.96;
  const openH = 0.88;
  const marble = K.mat('#686E74', 0.42, 0.04, { name: 'salonMarble' });
  const firebox = K.m.castIron;
  const brass = K.m.brass;

  // Low marble hearth curb framing the front of the firebox (fire rests directly on floor y = 0)
  K.boxOn(g, marble, 0, 0, d + 0.14, w + 0.24, 0.022, 0.26).name = `${name}.hearthSlab`;
  K.boxOn(g, firebox, 0, 0, 0.022, openW + 0.04, openH + 0.02, 0.036).name = `${name}.fireback`;
  const pierW = (w - openW) / 2;
  for (const sx of [-1, 1]) {
    K.boxOn(g, marble, sx * (openW / 2 + pierW / 2), 0, d / 2, pierW, h - 0.07, d).name = `${name}.jamb.${sx > 0 ? 'r' : 'l'}`;
  }
  K.boxOn(g, marble, 0, openH, d / 2, openW + 0.02, h - 0.07 - openH, d).name = `${name}.frieze`;
  K.roundedBox(g, marble, 0, h - 0.035, d / 2 + 0.025, w + 0.14, 0.07, d + 0.05, { radius: 0.008 }).name = `${name}.mantel`;

  // Overmantel framed mirror above the shelf
  const mirW = w * 0.72;
  const mirH = 1.18;
  K.boxOn(g, brass, 0, h + 0.08, 0.032, mirW + 0.09, mirH + 0.09, 0.045).name = `${name}.mirrorFrame`;
  K.boxOn(g, K.m.mirror, 0, h + 0.125, 0.056, mirW, mirH, 0.012).name = `${name}.mirrorGlass`;

  const surfaceId = `${name}.mantel`;
  tagSurface(g, {
    id: surfaceId,
    type: 'ledge',
    topY: h,
    rect: { minX: -(w + 0.10) / 2, maxX: (w + 0.10) / 2, minZ: 0.02, maxZ: d + 0.04 },
    edges: { minX: 'free', maxX: 'free', minZ: 'wall_backed', maxZ: 'free' },
  });
  tagFurniture(g, {
    id: name,
    kind: 'fireplace',
    grounded: true,
    wallBacked: true,
    corridorExempt: true,
    solids: [
      solidSpan('jambL', -w / 2, -openW / 2, 0, h, 0, d),
      solidSpan('jambR', openW / 2, w / 2, 0, h, 0, d),
      solidSpan('mantel', -(w + 0.14) / 2, (w + 0.14) / 2, openH, h, 0, d + 0.05),
    ],
  });
  return expose(g, {}, {}, { width: w, height: h, depth: d, topY: h, surfaceId });
}

/**
 * Hammered Ottoman brass circular serving tray (sini) resting on a low table.
 */
export function buildBrassTray(K, parent, opts = {}) {
  const name = uid('BrassTray', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const r = opts.radius ?? 0.22;
  K.lathe(g, K.m.brass, [
    [0, 0], [r * 0.88, 0], [r, 0.022], [r * 0.96, 0.026], [r * 0.85, 0.008], [0, 0.008],
  ], 0, 0, 0, 28).name = `${name}.dish`;
  tagProp(g, { id: name, key: Boolean(opts.key) });
  return expose(g, {}, {}, { radius: r, height: 0.026 });
}

/**
 * Suspended acoustic ceiling T-bar grid for 1980s institutional interiors (stage cutaway).
 */
export function buildAcousticCeilingGrid(K, parent, { width, depth, y = 2.85, module = 0.61, name = 'AcousticGrid' } = {}) {
  const g = seat(K.anchor(parent, uid(name)), { y });
  const barMat = K.m.stainless;
  const tileMat = K.mat('#9B9890', 0.90, 0, { name: 'acousticTile' });
  // Stage cut keeps back and left strips of acoustic tiles + exposed steel T-bars.
  const nx = Math.max(2, Math.round(width / module));
  const nz = Math.max(2, Math.round(depth / module));
  const dx = width / nx;
  const dz = depth / nz;
  for (let i = 0; i <= nx; i++) {
    const x = -width / 2 + i * dx;
    const keepZ = i <= Math.ceil(nx * 0.45) ? depth * 0.92 : depth * 0.42;
    K.boxOn(g, barMat, x, 0, -depth / 2 + keepZ / 2, 0.032, 0.046, keepZ).name = `${g.name}.barZ.${i}`;
  }
  for (let j = 0; j <= nz; j++) {
    const z = -depth / 2 + j * dz;
    const keepX = j <= Math.ceil(nz * 0.42) ? width * 0.94 : width * 0.45;
    K.boxOn(g, barMat, -width / 2 + keepX / 2, 0, z, keepX, 0.046, 0.032).name = `${g.name}.barX.${j}`;
  }
  for (let i = 0; i < nx; i++) {
    for (let j = 0; j < nz; j++) {
      if (i > Math.floor(nx * 0.42) && j > Math.floor(nz * 0.38)) continue;
      const x = -width / 2 + (i + 0.5) * dx;
      const z = -depth / 2 + (j + 0.5) * dz;
      K.boxOn(g, tileMat, x, 0.014, z, dx - 0.044, 0.022, dz - 0.044).name = `${g.name}.tile.${i}.${j}`;
    }
  }
  return expose(g, {}, {}, { width, depth, y, module });
}

/**
 * 1980s EIA-310 19-inch minicomputer & magnetic tape-drive equipment rack (42U = 1.87 m).
 */
export function buildTapeRack1980s(K, parent, opts = {}) {
  const name = uid('TapeRack1980s', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const w = 0.60;
  const d = 0.64;
  const h = 1.87;
  const bodyMat = K.mat('#4C535C', 0.58, 0.18, { name: 'rackEnamel' });
  const faceMat = K.mat('#272B30', 0.52, 0.22, { name: 'rackFace' });
  const beigeMat = K.mat('#CFC7B4', 0.62, 0.04, { name: 'rackBeige' });
  const reelMat = K.mat('#9AA2AA', 0.35, 0.5, { name: 'tapeReel' });
  const ledGreen = K.mat('#46E07B', 0.25, 0, { emissive: '#3BE876', emissiveIntensity: 1.5, unique: true });
  const ledAmber = K.mat('#F2A63C', 0.25, 0, { emissive: '#F29A2E', emissiveIntensity: 1.2, unique: true });

  K.roundedBox(g, bodyMat, 0, h / 2, 0, w, h, d, { radius: 0.014 }).name = `${name}.chassis`;
  K.boxOn(g, faceMat, 0, 0.08, d / 2 + 0.004, w - 0.08, h - 0.16, 0.016).name = `${name}.bezel`;
  // Upper magnetic tape drive window with twin 10.5-inch reels
  K.boxOn(g, beigeMat, 0, 1.18, d / 2 + 0.012, w - 0.12, 0.52, 0.022).name = `${name}.tapeBay`;
  const reels = [];
  for (const sx of [-0.115, 0.115]) {
    const pivot = K.dynamic(g, `${name}.reel.${sx > 0 ? 'r' : 'l'}`, sx, 1.44, d / 2 + 0.032);
    const disc = K.cyl(pivot, reelMat, 0, 0, 0, 0.095, 0.016, 24);
    disc.rotation.x = PI / 2;
    disc.name = `${name}.reelDisc`;
    K.box(pivot, faceMat, 0, 0, 0.009, 0.14, 0.018, 0.004).name = `${name}.reelSpoke`;
    reels.push(pivot);
  }
  // Control strip with status indicators
  K.boxOn(g, beigeMat, 0, 0.96, d / 2 + 0.014, w - 0.12, 0.16, 0.02).name = `${name}.controlStrip`;
  for (let i = 0; i < 6; i++) {
    K.boxOn(g, i % 3 === 0 ? ledAmber : ledGreen, -0.15 + i * 0.06, 1.03, d / 2 + 0.028, 0.016, 0.010, 0.006).name = `${name}.led.${i}`;
  }
  // Lower ventilated server module bands
  for (let k = 0; k < 4; k++) {
    K.boxOn(g, beigeMat, 0, 0.18 + k * 0.18, d / 2 + 0.014, w - 0.12, 0.13, 0.018).name = `${name}.module.${k}`;
  }
  tagFurniture(g, {
    id: name,
    kind: 'cabinet',
    grounded: true,
    wallBacked: true,
    solids: [solidSpan('rack', -w / 2, w / 2, 0, h, -d / 2, d / 2 + 0.04)],
  });
  const setTime = (t) => {
    reels[0].rotation.z = t * 0.7;
    reels[1].rotation.z = t * 0.7 + 0.4;
  };
  return expose(g, { setTime }, {}, { width: w, depth: d, height: h });
}

/**
 * Minimal Japanese tokonoma hanging scroll (kakemono) mounted flush on a back wall.
 */
export function buildKakemonoScroll(K, parent, opts = {}) {
  const name = uid('Kakemono', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const w = opts.width ?? 0.44;
  const h = opts.height ?? 1.06;
  const silk = K.mat('#CFC7B3', 0.88, 0, { name: 'kakemonoSilk' });
  const border = K.mat('#6E6454', 0.86, 0, { name: 'kakemonoMount' });
  const ink = K.m.night;
  const rod = K.m.walnut;
  K.boxOn(g, border, 0, 0, 0.008, w, h, 0.008).name = `${name}.mount`;
  K.boxOn(g, silk, 0, h * 0.16, 0.013, w * 0.78, h * 0.62, 0.006).name = `${name}.paper`;
  // Calm enso brush circle motif in dark sumi ink, flat vertically on the paper surface
  const enso = K.ring(g, ink, 0, h * 0.47, 0.017, w * 0.22, 0.011, 28, 6);
  enso.rotation.x = 0;
  enso.name = `${name}.enso`;
  for (const [ry, r] of [[0, 0.013], [h, 0.009]]) {
    const roller = K.cyl(g, rod, 0, ry, 0.014, r, w + 0.07, 14);
    roller.rotation.z = PI / 2;
    roller.name = `${name}.roller.${ry > 0 ? 'top' : 'bot'}`;
  }
  return expose(g, {}, {}, { width: w, height: h });
}

/**
 * Watertight 1980s horizontal aluminum Venetian slatted blind with tiltable slats,
 * headrail valance, ladder cords, bottom rail, tilt wand, and deterministic draught sway.
 */
export function buildVenetianBlind(K, parent, opts = {}) {
  const name = uid('VenetianBlind', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const w = opts.width ?? 2.30;
  const drop = opts.drop ?? 1.04;
  const slatCount = opts.slatCount ?? 18;
  const baseTilt = opts.tilt ?? 36 * DEG;
  const railMat = K.mat(opts.color ?? '#DCD8CE', 0.42, 0.22, { name: 'venetianRail' });
  const slatMat = K.mat(opts.slatColor ?? '#E4E1D8', 0.36, 0.18, { name: 'venetianSlat' });
  const cordMat = K.mat('#B9B5AA', 0.85, 0, { name: 'venetianCord' });

  // Headrail box at y = 0
  K.box(g, railMat, 0, 0, 0, w, 0.036, 0.040).name = `${name}.headrail`;

  // Sway pivot hung just below the headrail so HVAC / window draught gently swings the blind
  const hang = K.dynamic(g, `${name}.hang`, 0, -0.022, 0);
  const slats = [];
  const pitch = (drop - 0.05) / slatCount;
  for (let i = 0; i < slatCount; i++) {
    const sy = -0.028 - i * pitch;
    const pivot = K.dynamic(hang, `${name}.slat.${i}`, 0, sy, 0);
    const blade = K.box(pivot, slatMat, 0, 0, 0, w - 0.024, 0.0028, 0.025);
    blade.name = `${name}.blade.${i}`;
    pivot.rotation.x = baseTilt;
    slats.push(pivot);
  }
  // Bottom weighted rail + ladder tapes + acrylic tilt wand
  K.box(hang, railMat, 0, -(drop - 0.024), 0, w - 0.016, 0.014, 0.026).name = `${name}.bottomRail`;
  for (const fx of [-0.38, 0, 0.38]) {
    K.box(hang, cordMat, fx * w, -(drop - 0.024) / 2, 0.013, 0.005, drop - 0.028, 0.002).name = `${name}.tapeF`;
    K.box(hang, cordMat, fx * w, -(drop - 0.024) / 2, -0.013, 0.005, drop - 0.028, 0.002).name = `${name}.tapeB`;
  }
  K.cyl(hang, slatMat, -w / 2 + 0.055, -drop * 0.34, 0.022, 0.0045, drop * 0.64, 8).name = `${name}.wand`;

  g.traverse((o) => { o.userData.nxNoCollide = true; });
  let tiltAngle = baseTilt;
  const _air = [0, 0, 0];
  const setTilt = (rad) => {
    tiltAngle = Math.max(-65 * DEG, Math.min(65 * DEG, rad));
    for (let i = 0; i < slats.length; i++) slats[i].rotation.x = tiltAngle;
  };
  const setWind = (t, airAt) => {
    let sway = 0;
    let flutter = 0;
    if (airAt) {
      g.updateWorldMatrix(true, false);
      const e = g.matrixWorld.elements;
      airAt(e[12], e[13] - drop * 0.5, e[14], t, _air);
      const mag = Math.hypot(_air[0], _air[2]);
      const push = Math.min(0.08, 0.032 * mag);
      sway = push * (0.65 + 0.35 * Math.sin(t * 2.1 + 0.4));
      flutter = Math.min(0.045, 0.018 * mag) * Math.sin(t * 3.7 + 1.1);
    }
    hang.rotation.x = sway;
    for (let i = 0; i < slats.length; i++) {
      slats[i].rotation.x = tiltAngle + flutter * (0.4 + 0.6 * (i / slats.length));
    }
  };
  return expose(g, { setTilt, setWind }, {}, { width: w, drop, slatCount });
}

/**
 * Watertight Japanese woven bamboo sun-blind (`sudare`) hung across an upper veranda opening,
 * gently swaying in the garden breeze.
 */
export function buildBambooSudare(K, parent, opts = {}) {
  const name = uid('BambooSudare', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const w = opts.width ?? 1.56;
  const drop = opts.drop ?? 0.48;
  const reedCount = opts.reedCount ?? 22;
  const bamboo = K.mat('#A88B56', 0.72, 0, { name: 'sudareBamboo' });
  const trim = K.mat('#3A332A', 0.88, 0, { name: 'sudareTape' });

  // Upper mounting batten at y = 0
  K.box(g, trim, 0, 0, 0, w + 0.04, 0.022, 0.018).name = `${name}.headBatten`;
  const hang = K.dynamic(g, `${name}.hang`, 0, -0.014, 0);
  const pitch = (drop - 0.03) / reedCount;
  for (let i = 0; i < reedCount; i++) {
    const sy = -0.012 - i * pitch;
    const reed = K.cyl(hang, bamboo, 0, sy, 0, 0.0042, w, 6);
    reed.rotation.z = PI / 2;
    reed.name = `${name}.reed.${i}`;
  }
  // Rolled bottom bamboo cylinder + vertical woven cotton binding bands
  const roll = K.cyl(hang, bamboo, 0, -(drop - 0.014), 0, 0.016, w + 0.01, 12);
  roll.rotation.z = PI / 2;
  roll.name = `${name}.bottomRoll`;
  for (const fx of [-0.36, 0, 0.36]) {
    K.box(hang, trim, fx * w, -(drop - 0.014) / 2, 0, 0.018, drop - 0.02, 0.011).name = `${name}.bind`;
  }
  g.traverse((o) => { o.userData.nxNoCollide = true; });
  const _air = [0, 0, 0];
  const setWind = (t, airAt) => {
    if (!airAt) { hang.rotation.x = 0; return; }
    g.updateWorldMatrix(true, false);
    const e = g.matrixWorld.elements;
    airAt(e[12], e[13] - drop * 0.5, e[14], t, _air);
    const mag = Math.hypot(_air[0], _air[2]);
    hang.rotation.x = Math.min(0.14, 0.055 * mag) * (0.65 + 0.35 * Math.sin(t * 1.9 + 0.7));
  };
  return expose(g, { setWind }, {}, { width: w, drop, reedCount });
}

export { PI, DEG };
