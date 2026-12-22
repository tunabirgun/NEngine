/**
 * Flames, mantles and lamps carried by a fixture, tied to the emitter contract.
 *
 * A bank owns every luminous point of one fixture. Its points are pooled into one emitter (or a
 * few, for wide fixtures seen close up), so a branch of 24 candles takes one light slot while each
 * flame still burns, leans and is lit or snuffed by itself.
 */

import * as T from '../../core/three.js';
import { createEmitterState, paintGlow, tagEmitter } from '../../core/emitter_tags.js';
import { createFlickerState, evalFlicker } from '../../core/flicker.js';
import { resolveLightSource } from '../../core/light_sources.js';
import { hashSeed } from '../../core/math.js';
import { flameDraught } from '../../kinematics/wind_field.js';
import { densityOf } from '../physical.js';
import { createCollector, placed, revolveGeometry, smoothProfile, turnedGeometry } from '../vessels/forms.js';

/** Wax burnt by one candle, kg/s: 0.1 g per minute (compiled value for an ordinary candle). */
export const CANDLE_BURN = 0.1e-3 / 60;

/** Speed in m/s at which a candle of `radius` metres gets shorter. */
export const candleBurnRate = (radius, wax = 'beeswax') => CANDLE_BURN / (densityOf(wax) * Math.PI * radius * radius);

/** Seconds a person needs per source, by the way it is lit or put out. */
export const LIGHTING_TIMES = Object.freeze({
  taper: Object.freeze({ light: 3, extinguish: 2 }), // lighting pole or taper, then a snuffer
  oil: Object.freeze({ light: 4, extinguish: 2 }),
  gas: Object.freeze({ light: 2.5, extinguish: 1 }), // tap and match
  switch: Object.freeze({ light: 0, extinguish: 0 }),
  tube: Object.freeze({ light: 0, extinguish: 0 }),
});

const FLAME_PROFILE = [[0.001, 0, null, 1], [0.0028, 0.0025], [0.004, 0.0085], [0.0036, 0.0145], [0.0021, 0.021], [0.0008, 0.0262], [0.0002, 0.028, null, 1]];

// Teardrop for wicks; an open gas burner spreads its flame into a flat fan.
function flameGeometry(K, fan) {
  const path = [[0, 0], ...smoothProfile(FLAME_PROFILE, 0.004), [0, 0.028]];
  const geo = revolveGeometry(K, path, { segs: 14 });
  if (fan) {
    const p = geo.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const u = p.getY(i) / 0.028;
      p.setXYZ(i, p.getX(i) * (1.2 + 7.5 * u * (1.25 - u)), p.getY(i) * (1.8 - 0.35 * Math.min(1, Math.abs(p.getX(i)) / 0.004)), p.getZ(i) * 0.9);
    }
    geo.computeVertexNormals();
  }
  return geo;
}

/**
 * Burning soot seen by a camera set for the room it lights: pale gold, however deep the colour of
 * its light. Mixing that colour with white instead would turn the flame pink.
 */
const FLAME_GOLD = [1, 0.74, 0.36];
function paintFlame(material, glow, amount) {
  const c = glow.color;
  material.emissive.setRGB(c[0] + (FLAME_GOLD[0] - c[0]) * 0.75, c[1] + (FLAME_GOLD[1] - c[1]) * 0.75, c[2] + (FLAME_GOLD[2] - c[2]) * 0.75);
  material.emissiveIntensity = glow.radiance * amount;
}

const glowOf = (K, name, color, intensity, opts = {}) => {
  const m = new T.MeshStandardMaterial({ color, roughness: 0.5, metalness: 0, emissive: new T.Color(color), emissiveIntensity: intensity, ...opts });
  m.name = name;
  return m;
};

/**
 * Adds the luminous points of a fixture and declares its emitters.
 *
 *   points     `[{ x, y, z }]` in `parent` metres: socket top for candles, burner or lamp centre
 *   kind       `candle`, `oil`, `gas`, `bulb` or `panel` (its meshes come in `panels`)
 *   source     key of `LIGHT_SOURCES`; `lumens` per point, default the source's own
 *   candle     `{ radius, height, wax }` for candles
 *   emit       how the flux leaves: `[{ share, beam?, axis?, at?, shape?, size? }]`, default all
 *              of it freely from the mean position
 *   clusters   number of sectors pooled apart, each taking a light slot of its own
 */
export function createSourceBank(K, owner, parent, {
  name, points, kind, source, lumens = null, kelvin = null, candle = null, emit = [{ share: 1 }], clusters = 1, priority = 0, look = null, bulb = null, panels = [], count = null, years = null, flameScale = 1,
}) {
  const src = resolveLightSource(source);
  const each = lumens ?? src.lumens.value;
  const n = points.length;
  const levels = new Float64Array(n).fill(1);
  const flames = [];
  const seeds = [];
  const flaming = kind === 'candle' || kind === 'oil' || kind === 'gas';
  const tiers = [];
  const wax = candle ? { radius: 0.011, height: 0.16, wax: 'beeswax', ...candle } : null;
  const rate = wax ? candleBurnRate(wax.radius, wax.wax) : 0;
  const nominal = resolveLightSource(source).kelvin.value;
  const tone = nominal < 2300 ? '#FFC070' : nominal < 3300 ? '#FFDFAE' : '#F2F6EA';
  const base = flaming ? 1.5 : 1.15;
  // A flame gives light and takes none, so the lamps around it must not tint it.
  const material = glowOf(K, `${name}.glow`, tone, base, flaming ? { color: '#000000', emissive: new T.Color(tone) } : {});
  const lit = [material, ...panels.map((p) => p.material)];
  const strength = [base, ...panels.map((p) => p.rest ?? p.material.emissiveIntensity)];

  if (flaming) {
    const flame = flameGeometry(K, kind === 'gas');
    const byHeight = new Map();
    points.forEach((p, i) => {
      const key = p.y.toFixed(4);
      if (!byHeight.has(key)) byHeight.set(key, []);
      byHeight.get(key).push(i);
    });
    for (const [key, list] of byHeight) {
      const y = Number(key);
      const tier = { y, body: null, tops: K.dynamic(parent, `${name}.tops`, 0, y + (wax ? wax.height : 0), 0) };
      if (wax) {
        tier.body = K.dynamic(parent, `${name}.candles`, 0, y, 0);
        const r = wax.radius;
        const stick = turnedGeometry(K, [[0, 0], [r, 0], [r, wax.height * 0.94], [r * 0.92, wax.height * 0.985], [r * 0.55, wax.height], [0, wax.height]].map((p, i) => (i === 1 ? [...p, null, 1] : p)), 16, 0.05);
        const c = createCollector(K, tier.body, name);
        for (const i of list) c.add('wax', K.m.wax, stick, placed(points[i].x, 0, points[i].z));
        c.flush({ nxNoBake: true });
        const w = createCollector(K, tier.tops, name);
        const wick = turnedGeometry(K, [[0, -0.002], [0.0009, -0.002], [0.0008, 0.006], [0, 0.0065]], 6);
        for (const i of list) w.add('wick', K.m.ink2, wick, placed(points[i].x, 0, points[i].z));
        w.flush({ nxNoCollide: true, nxNoShadow: true });
      }
      for (const i of list) {
        const node = K.dynamic(tier.tops, `${name}.flame.${i}`, points[i].x, wax ? 0.0035 : 0, points[i].z);
        const mesh = K.solid(K.mesh(node, flame, material));
        mesh.name = `${name}.flame`;
        if (points[i].turn) mesh.rotation.y = points[i].turn;
        Object.assign(mesh.userData, { nxNoCollide: true, nxNoShadow: true, nxNoBake: true });
        flames[i] = node;
        seeds[i] = { ...src.flicker, flames: 1, seed: hashSeed(`${name}.${i}`) % 65521 };
      }
      tiers.push(tier);
    }
  } else if (kind === 'bulb') {
    const c = createCollector(K, parent, name);
    for (const p of points) c.add('lamp', material, bulb, placed(p.x, p.y, p.z, p.rx || 0, p.ry || 0, p.rz || 0));
    c.flush({ nxNoShadow: true, nxNoBake: true });
  }

  // Sources split into sectors by azimuth; every sector and every part of the flux is one emitter.
  const parts = Math.max(1, Math.min(clusters, n));
  const order = points.map((_, i) => i).sort((a, b) => Math.atan2(points[a].x, points[a].z) - Math.atan2(points[b].x, points[b].z) || a - b);
  const sectors = Array.from({ length: parts }, (_, k) => order.filter((_, i) => Math.floor((i * parts) / n) === k));
  const own = createFlickerState();
  let now = 0;
  let burnt = 0;
  let burnedOut = false;
  const emitters = [];

  function moveFlames(list, flick) {
    let mean = 0;
    for (let q = 0; q < list.length; q++) mean += (deviation[list[q]] = evalFlicker(now, seeds[list[q]], own).height - 1);
    mean /= list.length;
    for (let q = 0; q < list.length; q++) {
      const i = list[q];
      const node = flames[i];
      const u = burnedOut ? 0 : levels[i];
      node.visible = u > 0.001;
      if (!node.visible) continue;
      // The sector's flames average to the pooled height, so mesh and light stay in step.
      const size = flameScale * Math.max(0.25, Math.min(1.3, 0.35 + 0.65 * u));
      const tall = Math.max(0.3, flick.height + deviation[i] - mean);
      node.scale.set(size * flick.width, size * tall, size * flick.width);
      node.rotation.set(flick.leanX * (0.7 + 0.6 * (i % 3) * 0.5) + bend[1], 0, flick.leanZ - bend[0]);
    }
  }
  const deviation = new Float64Array(n);
  const _draught = { draught: 0, leanX: 0, leanZ: 0, gutter: 0, speed: 0 };
  const bend = [0, 0];

  sectors.forEach((list, k) => {
    const mid = [0, 0, 0];
    for (const i of list) {
      mid[0] += points[i].x / list.length;
      mid[1] += (points[i].y + (flaming ? 0.012 : 0)) / list.length;
      mid[2] += points[i].z / list.length;
    }
    // Candle light sinks with the wax, so its anchor rides on a flame tier.
    const host = wax ? tiers[0].tops : parent;
    emit.forEach((e, j) => {
      const at = e.at || [mid[0], mid[1] - (wax ? tiers[0].y : 0), mid[2]];
      const anchor = K.anchor(host, `${name}.light${k || j ? `.${k}.${j}` : ''}`, at[0], at[1], at[2]);
      const state = createEmitterState((u) => { for (const i of list) levels[i] = u; show(); });
      const emitter = tagEmitter(owner, {
        id: `${owner.name}${k || j ? `.${k}.${j}` : ''}`, source, anchor, lumens: each * list.length * e.share, count: count ?? list.length, state, priority, years, kelvin,
        ...(e.axis ? { axis: e.axis } : {}), ...(e.beam ? { beam: e.beam } : {}), ...(e.shape ? { shape: e.shape } : {}), ...(e.size ? { size: e.size } : {}),
        look: look && j === 0 ? { ...look, intensity: look.intensity / parts } : null,
        drive: j === 0 ? (flick, level, glow) => {
          if (flaming) moveFlames(list, flick);
          for (let q = 0; q < lit.length; q++) {
            if (glow && flaming && q === 0) paintFlame(material, glow, 0.6 + 0.4 * flick.gain);
            else if (glow) paintGlow(lit[q], glow, (q ? strength[q] : 1) * (flaming ? 0.6 + 0.4 * flick.gain : flick.gain * level), flaming ? 0.45 : 0.3);
            else lit[q].emissiveIntensity = strength[q] * (flaming ? 1 : level * flick.gain);
          }
        } : null,
      });
      emitters.push({ emitter, state, list });
    });
  });

  // Mean level of every sector goes to its emitters; meshes follow at once.
  function show() {
    for (let eIdx = 0; eIdx < emitters.length; eIdx++) {
      const { state, list } = emitters[eIdx];
      let sum = 0;
      if (!burnedOut) for (let q = 0; q < list.length; q++) sum += levels[list[q]];
      state.set(sum / list.length);
    }
    if (flaming) for (let i = 0; i < n; i++) flames[i].visible = !burnedOut && levels[i] > 0.001;
    else for (let q = 0; q < lit.length; q++) lit[q].emissiveIntensity = strength[q] * levels[0];
  }

  /** Lights sources one after another as `u` runs from 0 (dark) to 1 (all lit). */
  function setLit(u) {
    const v = Math.min(1, Math.max(0, u)) * n;
    for (let i = 0; i < n; i++) levels[order[i]] = Math.min(1, Math.max(0, v - i));
    show();
  }
  function setLevel(u) {
    const v = Math.min(2, Math.max(0, u));
    for (let i = 0; i < n; i++) levels[i] = v;
    show();
  }
  function setSource(i, u) {
    if (!(i >= 0 && i < n)) throw new RangeError(`setSource: index ${i} is outside 0..${n - 1}`);
    levels[i] = Math.min(2, Math.max(0, u));
    show();
  }
  /** Candle length after `seconds` of burning; a candle down to its last centimetre goes out. */
  function setBurn(seconds) {
    if (!wax) throw new RangeError('setBurn: this fixture burns no candles');
    if (!Number.isFinite(seconds) || seconds < 0) throw new RangeError('setBurn: seconds must be finite and >= 0');
    burnt = seconds;
    const left = Math.max(0.01, wax.height - rate * burnt);
    for (let k = 0; k < tiers.length; k++) {
      const t = tiers[k];
      t.body.scale.y = left / wax.height;
      t.tops.position.y = t.y + left;
    }
    burnedOut = left <= 0.01 + 1e-12;
    show();
    return left;
  }
  /**
   * Time for the individual flames, and the air `[x, z]` in m/s, in the fixture's own axes, that
   * bends them, stirs them, and near 3 m/s all but blows them out.
   */
  function setTime(t, vx = 0, vz = 0) {
    now = t;
    if (!flaming) return;
    const speed = Math.hypot(vx, vz);
    // Same law as every other small flame in moving air; a glass around it keeps most of it off.
    const d = flameDraught(null, vx, 0, vz, t, { heatReleaseKw: kind === 'gas' ? 1.5 : 0.08, shelter: panels.length ? 0.85 : 0 }, _draught);
    bend[0] = -d.leanZ;
    bend[1] = d.leanX;
    for (let k = 0; k < emitters.length; k++) emitters[k].emitter.flicker.gutter = d.gutter;
    const draught = Math.min(1.6, (src.flicker.draught ?? 0) + 2.2 * speed);
    for (let k = 0; k < emitters.length; k++) emitters[k].emitter.flicker.draught = draught;
    for (let i = 0; i < n; i++) seeds[i].draught = draught;
  }

  return {
    materials: lit, count: n, levels, flames, tiers, emitters: emitters.map((e) => e.emitter), wax, rate, burnable: wax ? wax.height - 0.01 : 0,
    setLit, setLevel, setSource, setBurn, setTime,
    burnt: () => burnt,
  };
}

/**
 * Start of a fluorescent tube on a glow starter, `t` seconds after the switch: cathodes glow, the
 * tube strikes two or three times, then holds. Slower than 3 Hz, so it never strobes on screen.
 */
export function tubeStart(t) {
  if (t <= 0) return 0;
  if (t < 0.45) return 0.04;
  if (t < 0.62) return 0.55 * Math.sin((Math.PI * (t - 0.45)) / 0.17);
  if (t < 1.05) return 0.06;
  if (t < 1.25) return 0.75 * Math.sin((Math.PI * (t - 1.05)) / 0.2);
  if (t < 1.5) return 0.08;
  return Math.min(1, 0.82 + 0.18 * (1 - Math.exp(-(t - 1.5) / 25)));
}

/** Warm-up of a filament after the switch: a tenth of a second for small lamps. */
export const filamentStart = (t, tau = 0.09) => (t <= 0 ? 0 : 1 - Math.exp(-t / tau));
