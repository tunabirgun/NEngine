/**
 * NEngine Terrain & Outdoor Ground-Form Kit (1:1 Metres, Y-up)
 *
 * Complementary to `ground_elements.js` (`createDuneField`, `createSnowBlanket`, `createScree`,
 * `createRockStrata`), this module builds walkable sculpted height-field terrain slabs, layered
 * natural covers (turf, trodden earth, moss, snow), raked karesansui gravel beds, harbour quay
 * walls, stepped mountain switchback trails, Central Asian felt yurts, weathered ruined column
 * drums, garden water channels, and seated stepping stones.
 *
 * Every solid mesh is closed and outward-oriented (`auditManifolds`), every height field reports
 * the exact drawn triangle height via `api.heightAt(x, z)`, and every walkable path and repose
 * slope is verified by `auditTerrain(root)`.
 */

import {
  bar, beam, block, blockOn, concat, loft, mapSoup, move, ringAt, shell, slab, softBlock, sweep, turned, turnY,
} from './arch/geometry.js';
import {
  TERRAIN_SOURCES, REPOSE, WALK_LIMITS, DEG, TAU, atan2,
  lerp, clamp, smooth, range, scatter,
  groundMaterial, waterMaterial, positive, choice, begin, finish,
  createField, fieldSolid, layGround, layCover, relief, bend, nearest,
  rock, tuft, sow, slopeAt,
} from './terrain/kit.js';

export {
  TERRAIN_SOURCES, REPOSE, WALK_LIMITS,
  lerp, clamp, smooth,
  groundMaterial, waterMaterial,
  createField, fieldSolid, layGround, layCover, relief, bend, nearest,
  rock, tuft, sow, slopeAt,
};

const { abs, cos, hypot, max, min, round, sin, sqrt } = Math;

function maxFieldSlopeDeg(field, margin = 0.2) {
  let worst = 0;
  const e = max(0.04, min(field.dx, field.dz) * 0.5);
  for (let j = 1; j < field.nz; j++) {
    const z = field.Z(j);
    if (z < field.z0 + margin || z > field.z1 - margin) continue;
    for (let i = 1; i < field.nx; i++) {
      const x = field.X(i);
      if (x < field.x0 + margin || x > field.x1 - margin) continue;
      worst = max(worst, slopeAt(field.heightAt, x, z, e));
    }
  }
  return worst / DEG;
}

function samplePathMetrics(heightAt, pathPoints) {
  if (!Array.isArray(pathPoints) || pathPoints.length < 2) return { maxSlopeRad: 0, maxStepM: 0, samples: 0 };
  const curve = bend(pathPoints, 10);
  let maxSlopeRad = 0;
  let maxStepM = 0;
  for (let i = 1; i < curve.length; i++) {
    const [x0, z0] = curve[i - 1];
    const [x1, z1] = curve[i];
    const ds = hypot(x1 - x0, z1 - z0);
    if (ds < 1e-4) continue;
    const y0 = heightAt(x0, z0);
    const y1 = heightAt(x1, z1);
    if (!Number.isFinite(y0) || !Number.isFinite(y1)) continue;
    const dy = abs(y1 - y0);
    maxSlopeRad = max(maxSlopeRad, Math.atan2(dy, ds));
    maxStepM = max(maxStepM, dy);
  }
  return { maxSlopeRad, maxStepM, samples: curve.length };
}

// ── 1. General Sculpted Terrain Field ────────────────────────────────────────

/**
 * Sculpted height-field ground slab on a plinth body, with optional layered covers (turf,
 * trodden paths, moss, snow), scattered boulders, and grass/scrub tufts.
 *
 *   width, depth   footprint in metres (centred on origin)
 *   step           grid cell size in metres (default 0.3)
 *   height         `(x, z) => y` height function (default gentle rolling relief)
 *   material       base ground tone (default `'turf'`)
 *   bottom         plinth cut depth in metres (default `-0.42`)
 *   repose         optional key of `REPOSE` checked by `auditTerrain`
 *   covers         `[{ label, material, cover: (x, z) => m, step?, depth?, crease? }]`
 *   boulders       `[{ x, z, w, h, d, yaw?, material?, seed?, flat?, lean?, sink? }]`
 *   tufts          `{ count, material?, height?, seed?, gap?, fit? }`
 *   walkPath       optional `[[x, z], ...]` polyline checked against `WALK_LIMITS`
 */
export function createTerrainField(K, parent, opts = {}) {
  const fn = 'createTerrainField';
  const {
    width = 10,
    depth = 7.4,
    step = 0.32,
    material = 'turf',
    bottom = -0.44,
    skin = 0.08,
    crease = 0.72,
    seed = 1,
    repose = null,
    covers = [],
    boulders = [],
    tufts = null,
    walkPath = null,
  } = opts;
  positive(fn, { width, depth, skin });
  if (repose !== null) choice(fn, 'repose', repose, REPOSE);

  const heightFn = typeof opts.height === 'function'
    ? opts.height
    : (x, z) => 0.24 * relief(x, z, 4.8, seed) + 0.08 * relief(x + 3.1, z - 2.3, 2.1, seed + 17);

  const p = begin(K, parent, 'TerrainField', opts);
  const f = createField({ x0: -width / 2, x1: width / 2, z0: -depth / 2, z1: depth / 2, step }, heightFn);
  layGround(p, f, { material, bottom, skin, crease, label: 'ground' });

  const coverFields = [];
  for (let i = 0; i < covers.length; i++) {
    const c = covers[i];
    const cf = layCover(p, f, c.cover, {
      material: c.material ?? 'trodden',
      label: c.label ?? `cover.${i}`,
      step: c.step ?? null,
      crease: c.crease ?? 0.88,
      depth: c.depth ?? 0.12,
    });
    coverFields.push(cf);
  }

  const heightAt = (x, z) => {
    let h = f.heightAt(x, z);
    for (let i = 0; i < coverFields.length; i++) {
      const ch = coverFields[i].heightAt(x, z);
      if (ch > h) h = ch;
    }
    return h;
  };

  for (let i = 0; i < boulders.length; i++) {
    const b = boulders[i];
    const y = b.y ?? heightAt(b.x, b.z);
    const soup = rock(b.seed ?? seed * 31 + i + 1, b.w ?? 0.55, b.h ?? 0.38, b.d ?? 0.48, {
      sides: b.sides ?? 11,
      lean: b.lean ?? [0, 0],
      flat: b.flat ?? 0.55,
      cuts: b.cuts ?? 6,
      sink: b.sink ?? 0.08,
      x: b.x,
      y,
      z: b.z,
      yaw: b.yaw ?? 0,
    });
    p.add(b.material ?? 'granite', soup, `boulder.${i}`, { crease: 0.42 });
    if (b.solid !== false && (b.h ?? 0.38) >= 0.25) {
      const rx = (b.w ?? 0.55) * 0.44;
      const rz = (b.d ?? 0.48) * 0.44;
      p.solid(`boulder.${i}`, b.x - rx, b.x + rx, y, y + (b.h ?? 0.38), b.z - rz, b.z + rz);
    }
  }

  if (tufts && tufts.count > 0) {
    const spots = sow(f, {
      count: tufts.count,
      seed: tufts.seed ?? seed + 71,
      gap: tufts.gap ?? 0.36,
      margin: tufts.margin ?? 0.28,
      fit: tufts.fit ?? null,
    });
    const blades = spots.map(([tx, tz, u], idx) => tuft(
      (tufts.seed ?? seed) * 19 + idx,
      tx,
      heightAt(tx, tz),
      tz,
      (tufts.height ?? 0.16) * (0.72 + 0.56 * u),
      { blades: tufts.blades ?? 5, spread: tufts.spread ?? 0.11, width: tufts.width ?? 0.019 },
    ));
    if (blades.length) p.add(tufts.material ?? 'drygrass', concat(...blades), 'tufts', { crease: 0.9 });
  }

  const maxSlopeDeg = maxFieldSlopeDeg(f);
  const pathMetrics = walkPath ? samplePathMetrics(heightAt, walkPath) : null;
  p.g.userData.terrainAudit = Object.freeze({
    kind: 'terrain_field',
    repose,
    maxSlopeDeg,
    walkPath: walkPath ? { maxSlopeRad: pathMetrics.maxSlopeRad, maxStepM: pathMetrics.maxStepM } : null,
  });

  if (opts.pad !== false) {
    p.pad('ground', f.heightAt(0, 0), { minX: -width / 2, maxX: width / 2, minZ: -depth / 2, maxZ: depth / 2 });
  }

  return finish(
    p,
    'terrain.field',
    { width, depth, material, maxSlopeDeg, repose, walkPath: pathMetrics, field: f },
    {},
    { heightAt, slopeAt: (x, z) => slopeAt(heightAt, x, z) },
  );
}

// ── 2. Raked Karesansui Gravel Bed ───────────────────────────────────────────

/**
 * Japanese *karesansui* dry-landscape raked gravel sea with raised triangular ridge waves,
 * concentric ripples wrapping around boulder islands, velvety moss collars, and dressed granite
 * curbing. Inspired by Ryoan-ji's compositional proportions (`TERRAIN_SOURCES.RYOANJI`).
 */
export function createRakedGravelBed(K, parent, opts = {}) {
  const fn = 'createRakedGravelBed';
  const {
    width = 6.8,
    depth = 4.6,
    step = 0.065,
    ridgePitch = 0.16,
    ridgeAmp = 0.015,
    curbHeight = 0.08,
    curbWidth = 0.11,
    bottom = -0.34,
    seed = 7,
    islands = [
      { x: -1.75, z: -0.45, radius: 0.78, stones: [{ dx: 0, dz: 0, w: 0.78, h: 0.74, d: 0.62, yaw: 0.3, flat: 0.35 }, { dx: 0.44, dz: 0.24, w: 0.44, h: 0.34, d: 0.38, yaw: 1.1, flat: 0.62 }, { dx: -0.38, dz: 0.22, w: 0.36, h: 0.26, d: 0.32, yaw: 2.1, flat: 0.7 }] },
      { x: 0.62, z: -0.92, radius: 0.68, stones: [{ dx: 0, dz: 0, w: 0.72, h: 0.56, d: 0.52, yaw: -0.5, flat: 0.48 }, { dx: -0.42, dz: 0.14, w: 0.38, h: 0.28, d: 0.32, yaw: 0.8, flat: 0.65 }] },
      { x: 1.65, z: 0.78, radius: 0.62, stones: [{ dx: 0, dz: 0, w: 0.64, h: 0.42, d: 0.48, yaw: 0.9, flat: 0.55 }, { dx: 0.36, dz: -0.18, w: 0.32, h: 0.22, d: 0.28, yaw: 1.8, flat: 0.72 }] },
    ],
  } = opts;
  positive(fn, { width, depth, ridgePitch, ridgeAmp });

  const p = begin(K, parent, 'RakedGravel', opts);
  const k = TAU / ridgePitch;

  const gravelHeight = (x, z) => {
    // Primary parallel waves running along X, gently bending near island rings.
    let ringW = 0;
    let ringVal = 0;
    for (let i = 0; i < islands.length; i++) {
      const isl = islands[i];
      const d = hypot(x - isl.x, z - isl.z);
      const outer = isl.radius + ridgePitch * 3.1;
      const w = 1 - smooth(isl.radius * 0.78, outer, d);
      if (w > ringW) {
        ringW = w;
        const innerFade = smooth(isl.radius * 0.58, isl.radius * 0.95, d);
        ringVal = innerFade * sin(k * (d - isl.radius));
      }
    }
    const baseWave = sin(k * (z + 0.04 * sin(x * 0.55)));
    const blended = lerp(baseWave, ringVal, smooth(0.08, 0.75, ringW));
    // Crisp triangular rake crest profile (slightly sharper crests, softer valleys).
    const shaped = blended + 0.18 * sin(2 * Math.asin(clamp(blended, -1, 1)));
    const edgeFade = smooth(0, 0.18, width / 2 - abs(x)) * smooth(0, 0.18, depth / 2 - abs(z));
    return ridgeAmp * shaped * edgeFade;
  };

  const f = createField({ x0: -width / 2, x1: width / 2, z0: -depth / 2, z1: depth / 2, step }, gravelHeight);
  layGround(p, f, { material: 'gravel', bottom, skin: 0.075, crease: 0.55, label: 'gravel' });

  // Velvety moss cushions ringing each boulder cluster.
  const mossCover = (x, z) => {
    let best = -0.05;
    for (let i = 0; i < islands.length; i++) {
      const isl = islands[i];
      const d = hypot(x - isl.x, z - isl.z);
      const wob = 1 + 0.16 * relief(x + i * 3.7, z - i * 2.1, 0.75, seed + i * 13);
      const r = isl.radius * 0.84 * wob;
      if (d < r + 0.18) {
        const lift = 0.055 * (1 - smooth(r * 0.35, r, d)) - 0.045 * smooth(r * 0.88, r + 0.14, d);
        if (lift > best) best = lift;
      }
    }
    return best;
  };
  const mossField = layCover(p, f, mossCover, { material: 'moss', label: 'moss', step: 0.11, crease: 0.92, depth: 0.11 });

  const heightAt = (x, z) => max(f.heightAt(x, z), mossField.heightAt(x, z));

  // Dressed granite border curbing framing the raked sea (0.002 m miter separation keeps shells distinct).
  const cw = curbWidth;
  const ch = curbHeight;
  const hw = width / 2;
  const hd = depth / 2;
  const curbs = concat(
    softBlock(-hw - cw, hw + cw, -0.04, ch, -hd - cw, -hd, 0.012),
    softBlock(-hw - cw, hw + cw, -0.04, ch, hd, hd + cw, 0.012),
    softBlock(-hw - cw, -hw, -0.04, ch, -hd + 0.002, hd - 0.002, 0.012),
    softBlock(hw, hw + cw, -0.04, ch, -hd + 0.002, hd - 0.002, 0.012),
  );
  p.add('granite', curbs, 'curb', { crease: 0.45 });

  // Sculptural karesansui granite boulders nestled into the moss islands.
  let idx = 0;
  for (let i = 0; i < islands.length; i++) {
    const isl = islands[i];
    for (const s of isl.stones) {
      const sx = isl.x + (s.dx ?? 0);
      const sz = isl.z + (s.dz ?? 0);
      const sy = heightAt(sx, sz) - 0.025;
      const soup = rock(seed * 41 + idx * 7 + 3, s.w, s.h, s.d, {
        sides: 12,
        lean: s.lean ?? [(scatter(seed, idx, 'lx') - 0.5) * 0.14, (scatter(seed, idx, 'lz') - 0.5) * 0.12],
        flat: s.flat ?? 0.42,
        cuts: 7,
        sink: 0.1,
        x: sx,
        y: sy,
        z: sz,
        yaw: s.yaw ?? 0,
      });
      p.add(s.material ?? 'schist', soup, `stone.${idx}`, { crease: 0.38 });
      p.solid(`stone.${idx}`, sx - s.w * 0.46, sx + s.w * 0.46, sy, sy + s.h, sz - s.d * 0.46, sz + s.d * 0.46);
      idx++;
    }
  }

  p.g.userData.terrainAudit = Object.freeze({
    kind: 'raked_gravel',
    repose: 'gravel',
    maxSlopeDeg: maxFieldSlopeDeg(f, 0.15),
    walkPath: null,
  });

  return finish(
    p,
    'terrain.raked_gravel',
    { width, depth, ridgePitch, ridgeAmp, islands: islands.length, stones: idx },
    {},
    { heightAt, slopeAt: (x, z) => slopeAt(heightAt, x, z) },
  );
}

// ── 3. Historic Stone Quay Wall & Mooring Edge ───────────────────────────────

/**
 * Dressed-granite harbour quay deck and retaining wall facing `+Z` over harbour water, with
 * heavy coping stones, recessed stone landing steps descending to the waterline, weathered
 * timber fender pilings, iron mooring rings, and stout timber/stone bollards.
 */
export function createQuayWall(K, parent, opts = {}) {
  const fn = 'createQuayWall';
  const {
    width = 10.6,
    deckDepth = 4.6,
    deckY = 1.15,
    waterlineY = 0.0,
    bedY = -0.82,
    stepsWidth = 1.45,
    stepsX = 2.6,
    bollards = [-3.6, -1.2, 0.9, 4.2],
    seed = 5,
  } = opts;
  positive(fn, { width, deckDepth, stepsWidth });
  if (!(deckY > waterlineY + 0.35)) throw new RangeError(`${fn}: deckY must stand at least 0.35 m above waterlineY`);

  const p = begin(K, parent, 'QuayWall', opts);
  const hw = width / 2;
  const frontZ = 0; // Quay face stands at z = 0; deck runs back to -deckDepth.
  const backZ = -deckDepth;

  // Main coursed ashlar retaining wall face along z = 0, split cleanly around recessed landing steps.
  const s0 = stepsX - stepsWidth / 2;
  const s1 = stepsX + stepsWidth / 2;
  const stepDepth = 1.18;
  const spans = [];
  if (s0 > -hw + 0.2) spans.push([-hw, s0]);
  if (s1 < hw - 0.2) spans.push([s1, hw]);

  // Substructure masonry plinth below the entire quay deck.
  for (let si = 0; si < spans.length; si++) {
    const [ax, bx] = spans[si];
    // Lower damp sea-washed stone courses below and just above waterline.
    p.add('dampstone', softBlock(ax, bx, bedY, waterlineY + 0.36, backZ, frontZ, 0.014), `wetWall.${si}`);
    // Upper dry dressed granite masonry courses.
    const courses = 4;
    const yStart = waterlineY + 0.35;
    const courseH = (deckY - 0.14 - yStart) / courses;
    const blocks = [];
    for (let c = 0; c < courses; c++) {
      const y0 = yStart + c * courseH;
      const y1 = y0 + courseH;
      const count = max(1, round((bx - ax) / 0.95));
      const bw = (bx - ax) / count;
      for (let k = 0; k < count; k++) {
        const x0 = ax + k * bw + 0.004;
        const x1 = ax + (k + 1) * bw - 0.004;
        const reliefZ = 0.012 * (scatter(seed, si * 10 + c, k) - 0.5);
        blocks.push(softBlock(x0, x1, y0 + 0.004, y1 - 0.004, backZ, frontZ + reliefZ, 0.012));
      }
    }
    p.add('granite', concat(...blocks), `wall.${si}`);
    // Heavy projecting granite coping slabs along the quay edge.
    const nCope = max(1, round((bx - ax) / 0.85));
    const cw = (bx - ax) / nCope;
    const copes = range(nCope, (k) => softBlock(ax + k * cw + 0.003, ax + (k + 1) * cw - 0.003, deckY - 0.14, deckY, -0.58, frontZ + 0.055, 0.016));
    p.add('limestone', concat(...copes), `coping.${si}`);
  }

  // Rear masonry body behind the recessed landing steps.
  p.add('granite', softBlock(s0 - 0.02, s1 + 0.02, bedY, deckY - 0.12, backZ, -stepDepth, 0.014), 'stepsBacking');

  // Recessed stepped granite landing cascading smoothly downward from deckY into the harbour water.
  const nSteps = 6;
  const totalRise = deckY - (waterlineY - 0.10);
  const rise = totalRise / nSteps;
  const going = stepDepth / nSteps;
  const stepTreads = [];
  for (let i = 0; i < nSteps; i++) {
    const sy = deckY - (i + 1) * rise;
    const sz0 = -stepDepth;
    const sz1 = -stepDepth + (i + 1) * going;
    const mat = sy < waterlineY + 0.34 ? 'dampstone' : 'granite';
    p.add(mat, softBlock(s0 + 0.004, s1 - 0.004, bedY, sy, sz0, sz1, 0.01), `landingStep.${i}`);
    stepTreads.push({ minX: s0, maxX: s1, minZ: sz1 - going, maxZ: sz1, y: sy });
  }

  // Flagstone paved quay apron surface behind coping slabs.
  const flagCountX = max(4, round(width / 0.82));
  const flagCountZ = max(3, round((deckDepth - 0.56) / 0.72));
  const fx = width / flagCountX;
  const fz = (deckDepth - 0.56) / flagCountZ;
  const flags = [];
  for (let iz = 0; iz < flagCountZ; iz++) {
    const z0 = backZ + iz * fz;
    const z1 = z0 + fz;
    for (let ix = 0; ix < flagCountX; ix++) {
      const x0 = -hw + ix * fx;
      const x1 = x0 + fx;
      // Leave the recessed stair cutout open on the front strip.
      if (z1 > -stepDepth - 0.02 && x1 > s0 + 0.02 && x0 < s1 - 0.02) continue;
      const drop = 0.005 * (scatter(seed + 13, ix, iz) - 0.5);
      flags.push(softBlock(x0 + 0.005, x1 - 0.005, deckY - 0.14, deckY + drop, z0 + 0.005, z1 - 0.005, 0.01));
    }
  }
  p.add('fieldstone', concat(...flags), 'deckFlags');
  p.add('granite', block(-hw, hw, bedY, deckY - 0.135, backZ, -stepDepth), 'deckCore');

  // Weathered timber fender pilings bolted along the harbour wall face.
  const pileXs = [-hw + 0.65, -2.2, 0.15, s0 - 0.38, s1 + 0.38, hw - 0.65].filter((x) => x > -hw + 0.3 && x < hw - 0.3);
  const piles = [];
  const bands = [];
  for (const px of pileXs) {
    piles.push(turned([[0.11, bedY], [0.108, waterlineY + 0.25], [0.102, deckY + 0.24], [0.088, deckY + 0.30], [0.02, deckY + 0.32]], 12, px, frontZ + 0.11));
    bands.push(blockOn(px, deckY - 0.22, frontZ + 0.06, 0.25, 0.055, 0.14));
  }
  p.add('weathered', concat(...piles), 'fenderPiles');
  p.add('iron', concat(...bands), 'fenderStraps');

  // Stout cast-iron / granite mooring bollards with coiled hemp hawser rope.
  const bolMetal = [];
  const ropes = [];
  for (let i = 0; i < bollards.length; i++) {
    const bx = bollards[i];
    const bz = -0.34;
    if (bx > s0 - 0.25 && bx < s1 + 0.25) continue;
    bolMetal.push(turned([
      [0.16, deckY], [0.16, deckY + 0.05], [0.11, deckY + 0.08], [0.095, deckY + 0.34],
      [0.135, deckY + 0.38], [0.135, deckY + 0.44], [0.11, deckY + 0.47], [0.02, deckY + 0.48],
    ], 18, bx, bz));
    // Two snug hemp mooring wraps around the bollard neck as closed toroidal lofts.
    for (let r = 0; r < 2; r++) {
      const ry = deckY + 0.14 + r * 0.045;
      const rings = range(18, (k) => {
        const a = (k / 18) * TAU;
        const cx = cos(a), cz = sin(a);
        return range(8, (j) => {
          const b = (j / 8) * TAU;
          const rad = 0.118 + 0.019 * cos(b);
          return [bx + rad * cx, ry + 0.019 * sin(b), bz + rad * cz];
        });
      });
      ropes.push(loft(rings, { loop: true }));
    }
    p.solid(`bollard.${i}`, bx - 0.16, bx + 0.16, deckY, deckY + 0.48, bz - 0.16, bz + 0.16);
  }
  if (bolMetal.length) p.add('iron', concat(...bolMetal), 'bollards');
  if (ropes.length) p.add('hemp', concat(...ropes), 'hawsers');

  p.pad('quayDeck', deckY, { minX: -hw, maxX: hw, minZ: backZ, maxZ: -stepDepth });
  const heightAt = (x, z) => {
    if (x < -hw || x > hw || z < backZ || z > frontZ) return -Infinity;
    if (x >= s0 && x <= s1 && z > -stepDepth) {
      const idx = clamp(Math.floor((z + stepDepth) / going), 0, nSteps - 1);
      return deckY - (idx + 1) * rise;
    }
    return deckY;
  };

  p.g.userData.terrainAudit = Object.freeze({ kind: 'quay_wall', repose: null, maxSlopeDeg: 0, walkPath: { maxSlopeRad: 0, maxStepM: rise } });
  return finish(
    p,
    'terrain.quay_wall',
    { width, deckDepth, deckY, waterlineY, bedY, stepsRange: [s0, s1], stepTreads, bollards },
    {},
    { heightAt },
  );
}

// ── 4. Stepped Alpine Switchback Trail & Dry-Stone Parapet ───────────────────

/**
 * High-altitude sculpted mountain pass terrain with a walkable stepped switchback trail
 * (`slope <= WALK_LIMITS.slope`), layered snow blanket drifts, dry-stone parapet retaining wall,
 * stacked stone trail cairn, and weathered timber pass waymarker post.
 */
export function createSwitchbackTrail(K, parent, opts = {}) {
  const fn = 'createSwitchbackTrail';
  const {
    width = 10.4,
    depth = 7.6,
    step = 0.28,
    bottom = -0.58,
    snowCover = 0.72,
    seed = 11,
  } = opts;
  positive(fn, { width, depth });

  const p = begin(K, parent, 'SwitchbackTrail', opts);

  // Switchback centreline rising gently from front-right (y ≈ 0.05) toward back-left (y ≈ 1.15).
  const rawTrail = [
    [4.4, 2.55],
    [1.4, 1.95],
    [-1.4, 1.05],
    [-3.1, -0.35],
    [-1.2, -1.65],
    [1.8, -2.25],
    [4.2, -2.55],
  ];
  const trail = bend(rawTrail, 14);
  const trailWidth = 1.52;
  const trailY = (s) => 0.08 + 0.78 * smooth(0.02, 0.98, s);

  const terrainH = (x, z) => {
    const { d, s } = nearest(trail, x, z);
    // Natural mountain ridge rising smoothly toward back-left (-X, -Z), dropping gently front-right.
    const slopeBase = 0.50 - 0.068 * x - 0.105 * z + 0.15 * relief(x, z, 4.4, seed) + 0.05 * relief(x + 4, z - 2, 2.2, seed + 5);
    const ty = trailY(s);
    const onPath = 1 - smooth(trailWidth * 0.48, trailWidth * 2.15, d);
    return lerp(slopeBase, ty, onPath);
  };

  const f = createField({ x0: -width / 2, x1: width / 2, z0: -depth / 2, z1: depth / 2, step }, terrainH);
  layGround(p, f, { material: 'schist', bottom, skin: 0.09, crease: 0.56, label: 'rockBed' });

  // Trodden gravelly stone trail surface standing slightly proud along the path, cleanly inset from plinth walls.
  const pathField = layCover(p, f, (x, z) => {
    const rim = min(width / 2 - abs(x), depth / 2 - abs(z));
    if (rim < 0.24) return -0.05;
    const { d } = nearest(trail, x, z);
    const edge = smooth(0.24, 0.44, rim);
    return edge * (0.042 * (1 - smooth(trailWidth * 0.34, trailWidth * 0.56, d))) - 0.05 * (1 - edge * (1 - smooth(trailWidth * 0.52, trailWidth * 0.72, d)));
  }, { material: 'gravel', label: 'trailBed', step: 0.22, crease: 0.85, depth: 0.10 });

  // Layered wind-drifted alpine snow blanket off the trodden centreline, fading cleanly inside the plinth cut edge.
  let snowField = null;
  if (snowCover > 0.02) {
    snowField = layCover(p, f, (x, z) => {
      const rim = min(width / 2 - abs(x), depth / 2 - abs(z));
      if (rim < 0.24) return -0.05;
      const { d } = nearest(trail, x, z);
      const border = smooth(0.24, 0.52, rim);
      const offTrail = smooth(trailWidth * 0.38, trailWidth * 0.84, d);
      const drift = 0.5 + 0.5 * relief(x * 0.9, z * 0.9, 2.4, seed + 33);
      const slope = slopeAt(f.heightAt, clamp(x, f.x0 + 0.1, f.x1 - 0.1), clamp(z, f.z0 + 0.1, f.z1 - 0.1), 0.12);
      const cling = 1 - smooth(32 * DEG, REPOSE.snow.value * DEG, slope);
      return border * (0.085 * snowCover * offTrail * (0.45 + 0.65 * drift) * cling) - 0.05 * (1 - border * offTrail * cling);
    }, { material: 'snow', label: 'snowDrifts', step: 0.24, crease: 0.94, depth: 0.12 });
  }

  const heightAt = (x, z) => {
    let h = max(f.heightAt(x, z), pathField.heightAt(x, z));
    if (snowField) h = max(h, snowField.heightAt(x, z));
    return h;
  };

  // Broad flat stepped stone trail slabs embedded cleanly along the switchback curve.
  const stones = [];
  for (let i = 2; i < trail.length - 2; i += 3) {
    const [x, z] = trail[i];
    const [nx, nz] = trail[min(trail.length - 1, i + 1)];
    const yaw = atan2(nx - x, nz - z);
    const sy = heightAt(x, z);
    const slabW = 1.08 + 0.14 * (scatter(seed, i, 'w') - 0.5);
    const slabD = 0.48 + 0.08 * (scatter(seed, i, 'd') - 0.5);
    const s = softBlock(-slabW / 2, slabW / 2, -0.08, 0.025, -slabD / 2, slabD / 2, 0.012);
    stones.push(move(turnY(s, yaw), x, sy, z));
  }
  p.add('granite', concat(...stones), 'trailSlabs', { crease: 0.5 });

  // Dry-stone parapet wall lining the outer lower switchback shoulder (front-left bend).
  const parapetPts = [
    [3.8, 3.18],
    [1.3, 2.66],
    [-1.4, 1.82],
    [-3.55, 0.55],
  ];
  const paraCurve = bend(parapetPts, 6);
  const parapetBlocks = [];
  for (let i = 0; i < paraCurve.length - 1; i++) {
    const [ax, az] = paraCurve[i];
    const [bx, bz] = paraCurve[i + 1];
    const len = hypot(bx - ax, bz - az);
    if (len < 0.05) continue;
    const mx = (ax + bx) / 2;
    const mz = (az + bz) / 2;
    const my = heightAt(clamp(mx, f.x0 + 0.1, f.x1 - 0.1), clamp(mz, f.z0 + 0.1, f.z1 - 0.1));
    const yaw = atan2(bx - ax, bz - az);
    const wallSeg = softBlock(-0.22, 0.22, -0.18, 0.62, -len * 0.52, len * 0.52, 0.018);
    const capSeg = softBlock(-0.26, 0.26, 0.60, 0.70, -len * 0.53, len * 0.53, 0.016);
    parapetBlocks.push(move(turnY(wallSeg, yaw), mx, my, mz), move(turnY(capSeg, yaw), mx, my, mz));
  }
  p.add('fieldstone', concat(...parapetBlocks), 'parapet', { crease: 0.42 });

  // Stacked alpine trail cairn near the hairpin turn.
  const cx = -3.75;
  const cz = -0.42;
  const cy = heightAt(cx, cz);
  const cairnTiers = [
    [0.54, 0.22, 0.48, 0],
    [0.42, 0.18, 0.38, 0.18],
    [0.32, 0.15, 0.29, 0.34],
    [0.23, 0.13, 0.21, 0.47],
    [0.15, 0.11, 0.14, 0.58],
  ];
  const cairnSoups = cairnTiers.map(([w, h, d, offY], k) => rock(seed * 29 + k, w, h, d, {
    sides: 9, flat: 0.78, cuts: 5, sink: 0.06, x: cx + (k % 2 ? 0.015 : -0.012), y: cy + offY, z: cz + (k % 3 - 1) * 0.01, yaw: k * 0.85,
  }));
  p.add('granite', concat(...cairnSoups), 'cairn', { crease: 0.4 });
  p.solid('cairn', cx - 0.28, cx + 0.28, cy, cy + 0.70, cz - 0.28, cz + 0.28);

  // Weathered timber pass waymarker signpost anchored in a stone socket beside the upper trail.
  const wx = -0.32;
  const wz = -0.95;
  const wy = heightAt(wx, wz);
  p.add('granite', rock(seed + 91, 0.46, 0.22, 0.44, { flat: 0.8, x: wx, y: wy, z: wz }), 'waymarkerPlinth');
  const postWood = concat(
    softBlock(wx - 0.065, wx + 0.065, wy + 0.08, wy + 2.18, wz - 0.065, wz + 0.065, 0.01),
    // Pointed finger-board pointing up-pass (+X / -Z).
    move(turnY(softBlock(-0.04, 0.68, -0.08, 0.08, -0.02, 0.02, 0.006), -0.32), wx, wy + 1.88, wz),
    // Secondary finger-board pointing down-pass.
    move(turnY(softBlock(-0.56, 0.04, -0.075, 0.075, -0.02, 0.02, 0.006), 0.48), wx, wy + 1.66, wz),
    // Timber roof cap protecting the post top from mountain snow.
    move(softBlock(-0.14, 0.14, 0, 0.06, -0.14, 0.14, 0.012), wx, wy + 2.17, wz),
  );
  p.add('weathered', postWood, 'waymarkerPost');
  p.solid('waymarker', wx - 0.22, wx + 0.22, wy, wy + 2.22, wz - 0.22, wz + 0.22);

  // Scattered angular alpine boulders flanking the switchback.
  const rockSpots = [
    [-4.35, 1.85, 0.92, 0.62, 0.78, 0.4],
    [2.75, 0.32, 0.78, 0.48, 0.64, 1.3],
    [-2.15, -2.55, 1.05, 0.72, 0.82, 2.2],
    [3.85, -0.85, 0.74, 0.46, 0.60, 0.9],
  ];
  for (let i = 0; i < rockSpots.length; i++) {
    const [rx, rz, rw, rh, rd, yaw] = rockSpots[i];
    const ry = heightAt(rx, rz);
    p.add('schist', rock(seed * 17 + i, rw, rh, rd, { flat: 0.45, sink: 0.12, x: rx, y: ry, z: rz, yaw }), `boulder.${i}`, { crease: 0.36 });
    p.solid(`boulder.${i}`, rx - rw * 0.42, rx + rw * 0.42, ry, ry + rh, rz - rd * 0.42, rz + rd * 0.42);
  }

  const pathMetrics = samplePathMetrics(heightAt, rawTrail);
  const maxSlopeDeg = maxFieldSlopeDeg(f);
  p.g.userData.terrainAudit = Object.freeze({
    kind: 'switchback_trail',
    repose: 'crushed_stone',
    maxSlopeDeg,
    walkPath: { maxSlopeRad: pathMetrics.maxSlopeRad, maxStepM: pathMetrics.maxStepM },
  });

  return finish(
    p,
    'terrain.switchback_trail',
    { width, depth, trail: rawTrail, maxSlopeDeg, walkPath: pathMetrics, cairn: [cx, cy, cz], waymarker: [wx, wy, wz] },
    {},
    { heightAt, slopeAt: (x, z) => slopeAt(heightAt, x, z) },
  );
}

// ── 5. Central Asian Circular Felt Yurt (Ger) ────────────────────────────────

/**
 * Circular nomadic felt yurt (*ger*): cylindrical felt wall (~2.1 m eaves) rising in a gentle
 * conical dome (+1.05 m) to a spoked timber smoke-ring crown (*toono*), encircled by woven madder
 * and saffron bands, tension ropes pegged to stakes, and a painted low timber doorway facing +Z.
 * Proportions cite `TERRAIN_SOURCES.YURT_HEIGHT` and `TERRAIN_SOURCES.YURT_CALC`.
 */
export function createYurt(K, parent, opts = {}) {
  const fn = 'createYurt';
  const {
    radius = 2.15,
    wallHeight = 1.85,
    crownHeight = 2.95,
    crownRadius = 0.56,
    trimColor = 'madder',
    accentColor = 'saffron',
    doorOpen = false,
  } = opts;
  positive(fn, { radius, wallHeight, crownHeight, crownRadius });
  if (!(crownHeight > wallHeight + 0.35)) throw new RangeError(`${fn}: crownHeight must rise above wallHeight`);

  const p = begin(K, parent, 'Yurt', opts);
  const segs = 36;

  // Low timber & compacted earth skirt ring so the felt wall seats flush on uneven steppe ground.
  p.add('weathered', turned([[radius + 0.05, -0.06], [radius + 0.05, 0.14], [radius - 0.04, 0.14], [radius - 0.04, -0.06]], segs), 'baseSkirt');

  // Main felt wall drum + softly cambered domed roof rising to the smoke-ring crown collar.
  const domeSteps = 8;
  const feltProfile = [
    [radius - 0.02, 0.10],
    [radius + 0.01, 0.20],
    [radius + 0.02, wallHeight * 0.52],
    [radius + 0.015, wallHeight],
    ...range(domeSteps, (i) => {
      const u = (i + 1) / domeSteps;
      const r = lerp(radius + 0.015, crownRadius + 0.06, u);
      // Slight convex belly over the uni roof poles.
      const y = lerp(wallHeight, crownHeight - 0.08, u) + 0.09 * sin(Math.PI * u);
      return [r, y];
    }),
    [crownRadius, crownHeight - 0.06],
    [crownRadius, crownHeight - 0.16],
    [0.02, crownHeight - 0.22],
  ];
  p.add('felt', turned(feltProfile, segs), 'feltBody', { crease: 0.95 });

  // Woven encircling tension bands (madder-red & saffron-ochre decorative belly & eave bands).
  const band = (y0, y1, rOut) => turned([[rOut - 0.018, y0], [rOut, y0], [rOut, y1], [rOut - 0.018, y1]], segs);
  p.add(trimColor, concat(band(wallHeight - 0.20, wallHeight - 0.04, radius + 0.036), band(0.54, 0.66, radius + 0.034)), 'trimBands');
  p.add(accentColor, concat(band(wallHeight - 0.04, wallHeight + 0.03, radius + 0.038), band(1.16, 1.24, radius + 0.033)), 'accentBands');

  // Subtle exterior vertical khana lattice impression & roof-pole ribs under tension ropes.
  const ropeRibs = [];
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU + 0.13;
    const c = cos(a);
    const s = sin(a);
    // Keep guy-ropes clear of the +Z entrance doorway.
    if (s > 0.86) continue;
    ropeRibs.push(bar([c * (radius + 0.02), wallHeight - 0.06, s * (radius + 0.02)], [c * (radius + 0.62), -0.02, s * (radius + 0.62)], 0.010, 6));
  }
  p.add('hemp', concat(...ropeRibs), 'guyRopes');

  // Wooden pegs anchoring the guy ropes.
  const pegs = [];
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU + 0.13;
    if (sin(a) > 0.86) continue;
    const px = cos(a) * (radius + 0.64);
    const pz = sin(a) * (radius + 0.64);
    pegs.push(bar([px, -0.06, pz], [px + cos(a) * 0.06, 0.18, pz + sin(a) * 0.06], 0.022, 6));
  }
  p.add('weathered', concat(...pegs), 'stakes');

  // Wooden smoke-ring crown (toono / shanyrak) with arched cross-ribs on top of the dome.
  const crownRim = turned([
    [crownRadius - 0.05, crownHeight - 0.12],
    [crownRadius + 0.07, crownHeight - 0.12],
    [crownRadius + 0.07, crownHeight + 0.08],
    [crownRadius - 0.05, crownHeight + 0.08],
  ], 24);
  const crownSpokes = [];
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI;
    const pts = range(9, (k) => {
      const t = (k / 8) * 2 - 1;
      const r = t * crownRadius;
      return [r * cos(a), crownHeight + 0.04 + 0.19 * (1 - t * t), r * sin(a)];
    });
    crownSpokes.push(sweep(pts, [[-0.018, -0.018], [0.018, -0.018], [0.018, 0.018], [-0.018, 0.018]], [0, 1, 0]));
  }
  p.add('madder', concat(crownRim, ...crownSpokes), 'crownRing');

  // Painted low timber door frame projecting slightly at +Z with recessed double-panelled wooden door.
  const dz = radius - 0.06;
  const dw = 0.96;
  const dh = 1.54;
  const frame = concat(
    softBlock(-dw / 2 - 0.10, -dw / 2, 0.144, dh - 0.004, dz - 0.076, dz + 0.156, 0.012),
    softBlock(dw / 2, dw / 2 + 0.10, 0.144, dh - 0.004, dz - 0.076, dz + 0.156, 0.012),
    softBlock(-dw / 2 - 0.12, dw / 2 + 0.12, dh, dh + 0.13, dz - 0.10, dz + 0.18, 0.014),
    softBlock(-dw / 2 - 0.10, dw / 2 + 0.10, -0.04, 0.14, dz - 0.08, dz + 0.16, 0.012),
  );
  p.add(trimColor, frame, 'doorFrame');

  // Recessed interior shadow backing + painted wooden door leaves (partially ajar or closed).
  p.add('tar', block(-dw / 2 + 0.01, dw / 2 - 0.01, 0.12, dh, dz - 0.12, dz - 0.04), 'doorShadow');
  const leafW = dw / 2 - 0.02;
  const leafH = dh - 0.16;
  const leftLeaf = softBlock(0, leafW, 0.14, 0.14 + leafH, -0.022, 0.022, 0.008);
  const rightLeaf = softBlock(-leafW, 0, 0.14, 0.14 + leafH, -0.022, 0.022, 0.008);
  const openAng = doorOpen ? 0.42 : 0.0;
  p.add('saffron', concat(
    move(turnY(leftLeaf, -openAng), -dw / 2 + 0.01, 0, dz + 0.04),
    move(turnY(rightLeaf, openAng * 0.5), dw / 2 - 0.01, 0, dz + 0.04),
  ), 'doorLeaves');

  p.solid('yurtBody', -radius, radius, 0, crownHeight, -radius, radius + 0.18);
  const entrance = p.K.anchor(p.g, `${p.name}.entrance`, 0, 0, radius + 0.55);

  return finish(
    p,
    'terrain.yurt',
    { radius, wallHeight, crownHeight, crownRadius },
    { entrance },
    {},
  );
}

// ── 6. Weathered Ruined Classical Column & Fallen Drums ──────────────────────

/**
 * Weathered classical fluted stone column for ruined settings:
 *   state: `'broken'` (standing fractured shaft on plinth) | `'fallen'` (tumbled fluted drums
 *          half-embedded in sand/earth) | `'architrave'` (broken lintel block resting on sand)
 */
export function createRuinedColumn(K, parent, opts = {}) {
  const fn = 'createRuinedColumn';
  const {
    state = 'broken',
    diameter = 0.56,
    height = 2.05,
    flutes = 20,
    material = 'sandstone',
    seed = 3,
  } = opts;
  choice(fn, 'state', state, ['broken', 'fallen', 'architrave']);
  positive(fn, { diameter, height });

  const p = begin(K, parent, 'RuinedColumn', opts);
  const R = diameter / 2;

  const flutedDrum = (h, rBot, rTop, tiltTop = 0) => {
    const steps = 6;
    const rings = range(steps + 1, (s) => {
      const u = s / steps;
      const r = lerp(rBot, rTop, u);
      const pts = [];
      for (let i = 0; i < flutes; i++) {
        for (const ph of [0, 0.25, 0.5, 0.75]) {
          const a = ((i + ph) / flutes) * TAU;
          const depth = 0.075 * sin(Math.PI * ph);
          const rad = r * (1 - depth);
          const yOff = u === 1 ? tiltTop * (0.5 + 0.5 * cos(a - 0.6)) : 0;
          pts.push([rad * cos(a), u * h + yOff, rad * sin(a)]);
        }
      }
      return pts;
    });
    return loft(rings);
  };

  if (state === 'broken') {
    // Moulded square plinth + Attic torus base + fractured standing fluted shaft.
    p.add(material, concat(
      softBlock(-R * 1.38, R * 1.38, -0.06, 0.18, -R * 1.38, R * 1.38, 0.018),
      turned([[R * 1.24, 0.17], [R * 1.26, 0.24], [R * 1.08, 0.30], [R * 1.14, 0.36], [R * 1.02, 0.42]], 28),
    ), 'base');
    p.add(material, move(flutedDrum(height - 0.40, R, R * 0.90, 0.24), 0, 0.40, 0), 'shaft', { crease: 0.48 });
    p.solid('shaft', -R * 1.38, R * 1.38, 0, height, -R * 1.38, R * 1.38);
  } else if (state === 'fallen') {
    // Three tumbled fluted column drums lying in a broken train half-buried in sand.
    const drumCount = opts.drums ?? 3;
    for (let i = 0; i < drumCount; i++) {
      const dLen = 0.68 + 0.14 * scatter(seed, i, 'l');
      const r = R * (0.96 - 0.04 * i);
      const soup = flutedDrum(dLen, r, r * 0.985, 0.03);
      // Lay drum horizontally along +X, slightly buried into y = 0.
      const laid = mapSoup(soup, ([x, y, z]) => [y - dLen / 2, z + r * 0.72, -x]);
      const ox = (i - (drumCount - 1) / 2) * (dLen + 0.16);
      const oz = (scatter(seed, i, 'z') - 0.5) * 0.26;
      const yaw = (scatter(seed, i, 'y') - 0.5) * 0.42;
      p.add(material, move(turnY(laid, yaw), ox, 0, oz), `drum.${i}`, { crease: 0.48 });
    }
    const spanX = (drumCount * 0.84) / 2;
    p.solid('fallenDrums', -spanX, spanX, 0, R * 1.72, -R - 0.22, R + 0.22);
  } else {
    // Fallen carved sandstone architrave / frieze block partially buried at an oblique rest.
    const len = opts.length ?? 2.15;
    const h = opts.blockHeight ?? 0.52;
    const d = opts.blockDepth ?? 0.58;
    const blockSoup = concat(
      softBlock(-len / 2, len / 2, -0.05, h * 0.72, -d / 2, d / 2, 0.022),
      softBlock(-len / 2 - 0.04, len / 2 + 0.04, h * 0.70, h, -d / 2 - 0.05, d / 2 + 0.05, 0.02),
    );
    p.add(material, blockSoup, 'architraveBlock', { crease: 0.42 });
    p.solid('architrave', -len / 2, len / 2, 0, h, -d / 2, d / 2);
  }

  return finish(p, `terrain.ruined_column.${state}`, { state, diameter, height, flutes }, {}, {});
}

// ── 7. Courtyard Water Channels (Rills) & Stepping Stones ────────────────────

/**
 * Carved marble/limestone courtyard water channels (e.g. Nasrid/Ottoman four-channel runnels)
 * radiating from a central basin along X and Z, each with recessed stone channel walls and a
 * thin reflective water strip.
 */
export function createWaterChannel(K, parent, opts = {}) {
  const fn = 'createWaterChannel';
  const {
    length = 3.2,
    channelWidth = 0.22,
    curbWidth = 0.09,
    curbHeight = 0.065,
    waterY = 0.032,
    material = 'statuary',
    label = 'channel',
  } = opts;
  positive(fn, { length, channelWidth, curbWidth, curbHeight });

  const p = begin(K, parent, 'WaterChannel', opts);
  const hl = length / 2;
  const hw = channelWidth / 2;
  const cw = curbWidth;
  // Floor bed + left and right moulded marble kerbs.
  const stone = concat(
    softBlock(-hl, hl, -0.02, 0.015, -hw - cw, hw + cw, 0.008),
    softBlock(-hl, hl, 0.01, curbHeight, -hw - cw, -hw, 0.01),
    softBlock(-hl, hl, 0.01, curbHeight, hw, hw + cw, 0.01),
  );
  p.add(material, stone, `${label}.stone`, { crease: 0.45 });
  p.water(block(-hl + 0.01, hl - 0.01, 0.016, waterY, -hw + 0.004, hw - 0.004), waterY, {
    minX: -hl, maxX: hl, minZ: -hw, maxZ: hw,
  }, `${label}.water`);

  return finish(p, 'terrain.water_channel', { length, channelWidth, curbHeight, waterY }, {}, {});
}

/**
 * Flat dressed stepping stones seated along `(x, z)` points on any `heightAt(x, z)` surface.
 */
export function createSteppingStones(K, parent, opts = {}) {
  const fn = 'createSteppingStones';
  const {
    stones = [[0, 0]],
    heightAt = () => 0,
    radius = 0.28,
    thickness = 0.065,
    material = 'granite',
    seed = 5,
  } = opts;
  if (!Array.isArray(stones) || !stones.length) throw new RangeError(`${fn}: stones must list at least one [x, z] pair`);

  const p = begin(K, parent, 'SteppingStones', opts);
  const soups = [];
  for (let i = 0; i < stones.length; i++) {
    const entry = stones[i];
    const [sx, sz] = Array.isArray(entry) ? entry : [entry.x, entry.z];
    const r = (Array.isArray(entry) ? radius : entry.r ?? radius) * (0.88 + 0.24 * scatter(seed, i, 'r'));
    const sy = heightAt(sx, sz);
    const poly = range(9, (k) => {
      const a = (k / 9) * TAU + scatter(seed, i, k) * 0.18;
      const rad = r * (0.86 + 0.22 * scatter(seed + 7, i, k));
      return [sx + rad * cos(a), sz + rad * sin(a)];
    });
    soups.push(slab(poly, sy - 0.03, sy + thickness));
  }
  p.add(material, concat(...soups), 'stones', { crease: 0.48 });
  return finish(p, 'terrain.stepping_stones', { count: stones.length, radius, thickness }, {}, {});
}

// ── Terrain Audit & Catalog ──────────────────────────────────────────────────

/**
 * Audits every terrain part under `root` for angle-of-repose limits (`REPOSE`) and walkable
 * path slope / step limits (`WALK_LIMITS`).
 */
export function auditTerrain(root) {
  const violations = [];
  const checked = [];
  root.traverse((o) => {
    const rec = o.userData?.terrainAudit;
    if (!rec) return;
    checked.push({ id: o.name, ...rec });
    if (rec.repose && REPOSE[rec.repose]) {
      const lim = REPOSE[rec.repose].hi + 2.0;
      if (rec.maxSlopeDeg > lim) {
        violations.push({
          code: 'TERRAIN_REPOSE_EXCEEDED',
          id: o.name,
          measured: Number(rec.maxSlopeDeg.toFixed(2)),
          limit: lim,
          message: `${o.name}: slope ${rec.maxSlopeDeg.toFixed(1)} deg exceeds ${rec.repose} repose limit (${lim.toFixed(1)} deg)`,
          suggestedFix: { action: 'flattenSlope', id: o.name, maxSlopeDeg: lim },
        });
      }
    }
    if (rec.walkPath) {
      if (rec.walkPath.maxSlopeRad > WALK_LIMITS.slope.hi + 0.01) {
        violations.push({
          code: 'TERRAIN_WALK_SLOPE',
          id: o.name,
          measured: Number(rec.walkPath.maxSlopeRad.toFixed(3)),
          limit: WALK_LIMITS.slope.hi,
          message: `${o.name}: walkable trail slope ${rec.walkPath.maxSlopeRad.toFixed(3)} rad exceeds ${WALK_LIMITS.slope.hi} rad`,
          suggestedFix: { action: 'lengthenTrail', id: o.name },
        });
      }
      if (rec.walkPath.maxStepM > WALK_LIMITS.step.hi + 0.005) {
        violations.push({
          code: 'TERRAIN_WALK_STEP',
          id: o.name,
          measured: Number(rec.walkPath.maxStepM.toFixed(3)),
          limit: WALK_LIMITS.step.hi,
          message: `${o.name}: step height ${rec.walkPath.maxStepM.toFixed(3)} m exceeds ${WALK_LIMITS.step.hi} m`,
          suggestedFix: { action: 'addSteps', id: o.name },
        });
      }
    }
  });
  return { ok: violations.length === 0, violations, checked };
}

export const TERRAIN_CATALOG = Object.freeze({
  createTerrainField,
  createRakedGravelBed,
  createQuayWall,
  createSwitchbackTrail,
  createYurt,
  createRuinedColumn,
  createWaterChannel,
  createSteppingStones,
});
