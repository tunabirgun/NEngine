#!/usr/bin/env node
/**
 * NEngine Soul & Craft Verification Suite
 *
 * Verifies:
 *   1. `surface_craft.js` deterministic wood/stone/textile/metal/endband/page-edge/spine/cover
 *      textures, 15 historical spine grammars, 3 marbling styles, cache reuse, sRGB <= 243
 *   2. `artisan_books.js` 14-archetype permanent archive: watertight 2-manifolds, transforms,
 *      physical plausibility, anchors, determinism, high multi-axis variance, zero-overlap
 *      shelf-row packing across 8 seeds, and strict zero-anachronism `auditBooksEra` across
 *      1480, 1650, 1780, 1848, 1930, 2020 + `proveAudit` planted-anachronism fault checks
 *   3. `artisan_tables.js` watertight 2-manifolds, transforms, physical plausibility,
 *      Gothic writing desk kneehole clearance & `pairChairToDesk` compatibility
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { THREE, createAtelier } from '../src/core/index.js';
import {
  createStudyChair,
  createArmchair,
  pairChairToDesk,
  createTallowCandle,
  anchorsOf,
  materialKeyOf,
  placePropSafely,
  stackProp,
} from '../src/library/index.js';
import {
  auditManifolds,
  auditTransforms,
  auditPhysicalPlausibility,
  resolveSurface,
  proveAudit,
} from '../src/validation/index.js';
import {
  WOOD_SPECIES,
  STONE_STYLES,
  TEXTILE_TYPES,
  METAL_PATINAS,
  SPINE_GRAMMARS,
  MARBLING_STYLES,
  createWoodCraftTexture,
  makeWoodMaterial,
  createStoneCraftTexture,
  makeStoneMaterial,
  createTextileCraftTexture,
  makeLeatherBlotterMaterial,
  createMetalPatinaTexture,
  makeMetalPatinaMaterial,
  createEndbandTexture,
  createPageEdgesTexture,
  createBookSpineTexture,
  createBookCoverTexture,
  clearSurfaceCraftCache,
  getSurfaceCraftCacheSize,
} from '../src/library/surface_craft.js';
import {
  ARTISAN_BOOK_ARCHIVE,
  ARTISAN_BOOK_STYLES,
  ARTISAN_BOOK_CATALOG,
  ARTISAN_BOOK_SOURCES,
  ARTISAN_BOOK_VARIANTS,
  createArtisanBook,
  createVariedBookRow,
  createVariedBookStack,
  auditBooksEra,
  stylesForYear,
} from '../src/library/artisan_books.js';
import {
  ARTISAN_TABLE_STYLES,
  ARTISAN_TABLE_CATALOG,
  ARTISAN_TABLE_SOURCES,
  ARTISAN_TABLE_VARIANTS,
  createGothicWritingDesk,
  createArtisanTable,
} from '../src/library/artisan_tables.js';

let checks = 0;
const ok = (cond, msg) => {
  checks++;
  assert.ok(cond, msg);
};

function maxSrgbOf(tex) {
  const data = tex.image.data;
  let peak = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] > peak) peak = data[i];
    if (data[i + 1] > peak) peak = data[i + 1];
    if (data[i + 2] > peak) peak = data[i + 2];
  }
  return peak;
}

function hashTex(tex) {
  return createHash('sha256').update(tex.image.data).digest('hex');
}

function hashGeometryTree(root) {
  const h = createHash('sha256');
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    if (!o.isMesh) return;
    h.update(o.name || '');
    const p = o.geometry.attributes.position.array;
    h.update(Buffer.from(p.buffer, p.byteOffset, p.byteLength));
    const mat = o.material;
    if (mat?.map?.image?.data) h.update(mat.map.image.data);
  });
  return h.digest('hex');
}

// ── 1. Surface Craft Library ─────────────────────────────────────────────────

function testSurfaceCraft() {
  clearSurfaceCraftCache();
  const K = createAtelier('night_study');

  for (const species of Object.keys(WOOD_SPECIES)) {
    const texA = createWoodCraftTexture(species, { seed: 42 });
    const texB = createWoodCraftTexture(species, { seed: 42 });
    ok(texA === texB, `wood cache must return identical object for ${species}`);
    ok(maxSrgbOf(texA.map) <= 243, `wood ${species} sRGB must stay <= 243`);
    const mat = makeWoodMaterial(K, species, { seed: 42 });
    ok(Boolean(materialKeyOf(mat.name)), `wood ${species} material name "${mat.name}" must resolve in registry`);
  }

  for (const style of Object.keys(STONE_STYLES)) {
    const tex = createStoneCraftTexture(style, { seed: 99 });
    ok(maxSrgbOf(tex.map) <= 243, `stone ${style} sRGB must stay <= 243`);
    const mat = makeStoneMaterial(K, style, { seed: 99 });
    ok(Boolean(materialKeyOf(mat.name)), `stone ${style} material name "${mat.name}" must resolve`);
  }

  for (const type of TEXTILE_TYPES) {
    const tex = createTextileCraftTexture(type, { seed: 77 });
    ok(maxSrgbOf(tex.map) <= 243, `textile ${type} sRGB must stay <= 243`);
  }

  // Verify all 3 historical marbling styles produce distinct deterministic textures.
  const marbleHashes = new Set();
  for (const ms of Object.keys(MARBLING_STYLES)) {
    const t = createTextileCraftTexture('marbled_paper', { marblingStyle: ms, seed: 307 });
    ok(maxSrgbOf(t.map) <= 243, `marbling ${ms} sRGB must stay <= 243`);
    marbleHashes.add(hashTex(t.map));
  }
  ok(marbleHashes.size === 3, 'turkish_stone, french_shell, and dutch_comb must produce distinct marbling textures');

  const blotter = makeLeatherBlotterMaterial(K, { palette: 'oxblood', seed: 1865 });
  ok(maxSrgbOf(blotter.map) <= 243, 'leather blotter sRGB must stay <= 243');
  ok(blotter.map.wrapS === THREE.ClampToEdgeWrapping, 'leather blotter must clamp to edge');

  for (const kind of Object.keys(METAL_PATINAS)) {
    const tex = createMetalPatinaTexture(kind, { seed: 33 });
    ok(maxSrgbOf(tex.map) <= 243, `metal ${kind} sRGB must stay <= 243`);
    const mat = makeMetalPatinaMaterial(K, kind, { seed: 33 });
    ok(Boolean(materialKeyOf(mat.name)), `metal ${kind} material name "${mat.name}" must resolve`);
  }

  const eb = createEndbandTexture({ colorA: '#7A2622', colorB: '#D2B472' });
  ok(maxSrgbOf(eb.map) <= 243, 'endband sRGB must stay <= 243');
  for (const tr of ['natural', 'gilt', 'sprinkled', 'marbled']) {
    const pe = createPageEdgesTexture({ treatment: tr, seed: 55 });
    ok(maxSrgbOf(pe.map) <= 243, `page edge ${tr} sRGB must stay <= 243`);
  }

  // Verify all 15 historical spine grammars produce distinct deterministic textures.
  const grammarNames = Object.keys(SPINE_GRAMMARS);
  ok(grammarNames.length >= 14, `must define >= 14 historical spine grammars (got ${grammarNames.length})`);
  const spineHashes = new Set();
  for (const g of grammarNames) {
    const s = createBookSpineTexture({
      title: 'DE ARCHITECTURA',
      author: 'A. CLARKE',
      volume: 'III',
      grammar: g,
      labelColor: '#211D1A',
      seed: 101,
    });
    ok(maxSrgbOf(s.map) <= 243, `spine grammar ${g} sRGB must stay <= 243`);
    spineHashes.add(hashTex(s.map));
  }
  ok(spineHashes.size === grammarNames.length, 'every spine grammar must produce a distinct texture');

  const cover = createBookCoverTexture({ title: 'MODERN FORM', binding: 'modern_cloth', coverStyle: 'dust_jacket', showTitle: true, seed: 303 });
  ok(maxSrgbOf(cover.map) <= 243, 'cover texture must respect <= 243 sRGB');
  ok(getSurfaceCraftCacheSize() >= 30, `surface craft cache should track generated entries (got ${getSurfaceCraftCacheSize()})`);
}

// ── 2. 14-Archetype Archive: Manifolds, Plausibility, Determinism & Variance ─

function testArtisanBooksArchive() {
  const K = createAtelier('night_study');
  ok(ARTISAN_BOOK_STYLES.length === 14, `must export 14 archive book styles (got ${ARTISAN_BOOK_STYLES.length})`);
  ok(Object.keys(ARTISAN_BOOK_ARCHIVE).length === 14, 'ARTISAN_BOOK_ARCHIVE must contain 14 entries');
  ok(Object.keys(ARTISAN_BOOK_CATALOG).length === 3, 'book catalog must export 3 factories');
  ok(Object.keys(ARTISAN_BOOK_SOURCES).length >= 1, 'book sources must be non-empty');
  ok(Object.keys(ARTISAN_BOOK_VARIANTS).length === 16, 'book variants must include 14 archive styles + row + stack');

  // Test all 14 archive styles in both upright and flat orientations.
  for (const orientation of ['upright', 'flat']) {
    const root = new THREE.Group();
    ARTISAN_BOOK_STYLES.forEach((style, idx) => {
      const b = createArtisanBook(K, root, {
        style,
        orientation,
        seed: 400 + idx * 19,
        x: idx * 0.36,
        z: 0,
      });
      const a = anchorsOf(b);
      ok(Boolean(a?.grips?.length) && Boolean(a?.rest?.length), `${style} (${orientation}) must expose grips and rest anchors`);
      ok(
        Boolean(b.userData.anchors.grip && b.userData.anchors.spine && b.userData.anchors.rest && b.userData.anchors.top),
        `${style} (${orientation}) must expose named grip, spine, rest, top anchors`,
      );
    });

    const m = auditManifolds(root);
    ok(m.ok, `books (${orientation}) manifolds failed: open=${JSON.stringify(m.open)} inverted=${JSON.stringify(m.inverted)}`);
    const t = auditTransforms(root);
    ok(t.ok, `books (${orientation}) transforms failed: ${JSON.stringify(t.invalid)}`);
    const p = auditPhysicalPlausibility(root, { requireVariant: true });
    ok(p.ok, `books (${orientation}) physical plausibility failed: ${JSON.stringify(p.violations)}`);
  }

  // Deterministic reproducibility check: same seed -> bit-identical vertices & textures.
  const rootA = new THREE.Group();
  const rootB = new THREE.Group();
  createArtisanBook(K, rootA, { name: 'DetBook', style: 'seme_french_calf', seed: 9191 });
  createArtisanBook(K, rootB, { name: 'DetBook', style: 'seme_french_calf', seed: 9191 });
  ok(hashGeometryTree(rootA) === hashGeometryTree(rootB), 'same seed must yield bit-identical vertices & textures');

  // High multi-axis variance check across 32 different seeds.
  const heights = [];
  const thicknesses = [];
  const styles = new Set();
  const grammars = new Set();
  const titles = new Set();
  const colors = new Set();
  const sampleRoot = new THREE.Group();
  for (let i = 0; i < 32; i++) {
    const b = createArtisanBook(K, sampleRoot, { seed: 5000 + i * 73 });
    const info = b.userData.info;
    heights.push(info.height);
    thicknesses.push(info.thickness);
    styles.add(info.style);
    grammars.add(info.grammar);
    titles.add(info.title);
    colors.add(info.color);
  }
  ok(Math.max(...heights) - Math.min(...heights) >= 0.09, 'book heights must vary strongly');
  ok(Math.max(...thicknesses) - Math.min(...thicknesses) >= 0.028, 'book thicknesses must vary strongly');
  ok(styles.size >= 8, `must draw diverse archive styles (got ${styles.size})`);
  ok(grammars.size >= 8, `must draw diverse historical spine grammars (got ${grammars.size})`);
  ok(titles.size >= 18, `must draw diverse titles (got ${titles.size})`);
  ok(colors.size >= 10, `must draw diverse colors (got ${colors.size})`);
}

// ── 3. Strict Zero-Anachronism Era Engine & Planted-Fault `proveAudit` ──────

function testZeroAnachronismEras() {
  const K = createAtelier('night_study');
  const testYears = [1480, 1650, 1780, 1848, 1930, 2020];

  for (const year of testYears) {
    const root = new THREE.Group();
    const row = createVariedBookRow(K, root, {
      width: 0.96,
      maxHeight: 0.34,
      maxDepth: 0.25,
      year,
      seed: 3000 + year,
      disorder: 0.44,
      fillRatio: 0.90,
      includeStacks: true,
    });
    createVariedBookStack(K, root, { count: 4, year, seed: 6000 + year, x: 1.2 });

    const rep = auditBooksEra(root, year);
    ok(rep.ok, `year ${year} produced anachronisms: ${JSON.stringify(rep.violations)}`);
    ok(rep.checked >= 12, `year ${year} should audit >= 12 books (checked=${rep.checked})`);

    // Spot-check critical historical boundaries.
    const books = row.userData.info.books;
    if (year === 1480) {
      ok(books.every((b) => !SPINE_GRAMMARS[b.grammar].gold), '1480 medieval shelf must have zero 18th c. gold skiver tooling');
      ok(books.every((b) => !b.marblingStyle), '1480 medieval shelf must have zero marbled paper');
    } else if (year === 1848) {
      ok(books.every((b) => !['buckram_cloth', 'modern_cloth', 'dust_jacket'].includes(b.style)), '1848 shelf must exclude 20th c. bindings');
      ok(stylesForYear({ year: 1848 }).includes('paper_boards') && stylesForYear({ year: 1848 }).includes('victorian_cloth'), '1848 must include authentic paper_boards & victorian_cloth');
    } else if (year === 1780) {
      ok(books.every((b) => !['paper_boards', 'victorian_cloth', 'buckram_cloth', 'modern_cloth', 'dust_jacket'].includes(b.style)), '1780 shelf must exclude post-1780 bindings');
    }
  }

  // `proveAudit`: prove `auditBooksEra` catches planted style, grammar, and marbling anachronisms!
  const clean1848 = new THREE.Group();
  createVariedBookRow(K, clean1848, { width: 0.86, year: 1848, seed: 8848 });
  const proof1848 = proveAudit(
    () => auditBooksEra(clean1848, 1848),
    [
      {
        name: 'modern_cloth_in_1848',
        code: 'BOOK_ANACHRONISM',
        plant() {
          const bad = createArtisanBook(K, clean1848, { name: 'AnachronisticModern', style: 'modern_cloth', seed: 99, x: 1.0 });
          return () => clean1848.remove(bad);
        },
      },
      {
        name: 'buckram_1900_in_1848',
        code: 'BOOK_ANACHRONISM',
        plant() {
          const bad = createArtisanBook(K, clean1848, { name: 'AnachronisticBuckram', style: 'buckram_cloth', seed: 98, x: 1.3 });
          return () => clean1848.remove(bad);
        },
      },
    ],
    { name: 'auditBooksEra_1848' },
  );
  ok(proof1848.ok, `proveAudit(1848) failed: ${JSON.stringify(proof1848.violations)}`);

  const clean1480 = new THREE.Group();
  createVariedBookRow(K, clean1480, { width: 0.86, year: 1480, seed: 8480 });
  const proof1480 = proveAudit(
    () => auditBooksEra(clean1480, 1480),
    [
      {
        name: 'gilt_rosette_grammar_in_1480',
        code: 'BOOK_ANACHRONISM',
        plant() {
          const bad = createArtisanBook(K, clean1480, { name: 'AnachronisticGilt', style: 'folio_tome', grammar: 'gilt_extra_rosette', seed: 77, x: 1.0 });
          return () => clean1480.remove(bad);
        },
      },
      {
        name: 'dutch_comb_marbling_in_1480',
        code: 'BOOK_ANACHRONISM',
        plant() {
          const bad = createArtisanBook(K, clean1480, { name: 'AnachronisticMarble', style: 'half_leather_marbled', marblingStyle: 'dutch_comb', seed: 66, x: 1.3 });
          return () => clean1480.remove(bad);
        },
      },
    ],
    { name: 'auditBooksEra_1480' },
  );
  ok(proof1480.ok, `proveAudit(1480) failed: ${JSON.stringify(proof1480.violations)}`);
}

// ── 4. Varied Book Rows (Zero Overlaps Across 8 Seeds) & Stacks ──────────────

function testRowsAndStacks() {
  const K = createAtelier('night_study');
  let sawLeaning = 0;
  let sawHorizontalStack = 0;
  let sawSeries = 0;

  for (let s = 0; s < 8; s++) {
    const root = new THREE.Group();
    const width = 0.92;
    const maxHeight = 0.34;
    const maxDepth = 0.25;
    const row = createVariedBookRow(K, root, {
      width,
      maxHeight,
      maxDepth,
      seed: 1200 + s * 137,
      year: 1848,
      disorder: 0.48,
      fillRatio: 0.88,
      includeStacks: true,
      includeBookmarks: true,
    });

    const m = auditManifolds(root);
    ok(m.ok, `row seed ${s} manifolds failed: open=${JSON.stringify(m.open)} inverted=${JSON.stringify(m.inverted)}`);
    const t = auditTransforms(root);
    ok(t.ok, `row seed ${s} transforms failed: ${JSON.stringify(t.invalid)}`);
    const p = auditPhysicalPlausibility(root, { requireVariant: true });
    ok(p.ok, `row seed ${s} physical plausibility failed: ${JSON.stringify(p.violations)}`);
    const e = auditBooksEra(root, 1848);
    ok(e.ok, `row seed ${s} era audit failed: ${JSON.stringify(e.violations)}`);

    const placements = row.userData.info.placements;
    ok(placements.length >= 8, `row seed ${s} should pack a rich shelf of books (got ${placements.length})`);

    for (let i = 0; i < placements.length; i++) {
      const cur = placements[i];
      ok(cur.minX >= -width * 0.5 - 1e-5 && cur.maxX <= width * 0.5 + 1e-5, `row ${s} item ${i} exceeds shelf width`);
      ok(cur.minY >= -1e-5 && cur.maxY <= maxHeight + 1e-5, `row ${s} item ${i} exceeds shelf height`);
      if (i > 0) {
        const prev = placements[i - 1];
        ok(cur.minX >= prev.maxX - 1e-6, `row ${s} overlap between item ${i - 1} and ${i}`);
      }
      if (cur.kind === 'leaning') sawLeaning++;
      if (cur.kind === 'horizontal_stack') sawHorizontalStack++;
      if (cur.kind === 'series') sawSeries++;
    }

    root.updateMatrixWorld(true);
    const bb = new THREE.Box3().setFromObject(row);
    ok(bb.min.y >= -0.0005, `row ${s} dips below shelf floor (minY=${bb.min.y.toFixed(5)})`);
    ok(bb.max.y <= maxHeight + 0.003, `row ${s} exceeds maxHeight (maxY=${bb.max.y.toFixed(4)})`);
  }

  ok(sawLeaning >= 2, `expected trig-exact leaning books across 8 seeds (got ${sawLeaning})`);
  ok(sawHorizontalStack >= 2, `expected tucked horizontal mini-stacks across 8 seeds (got ${sawHorizontalStack})`);
  ok(sawSeries >= 2, `expected multi-volume matching series across 8 seeds (got ${sawSeries})`);

  // Test createVariedBookStack (closed top + open top + surface anchor resting).
  for (const topOpen of [false, true]) {
    const root = new THREE.Group();
    const stack = createVariedBookStack(K, root, { count: 4, seed: topOpen ? 3102 : 3101, year: 1848, topOpen, ribbon: true });
    const m = auditManifolds(root);
    ok(m.ok, `book stack (topOpen=${topOpen}) manifolds failed`);
    const t = auditTransforms(root);
    ok(t.ok, `book stack (topOpen=${topOpen}) transforms failed`);
    const p = auditPhysicalPlausibility(root, { requireVariant: true });
    ok(p.ok, `book stack (topOpen=${topOpen}) physical plausibility failed: ${JSON.stringify(p.violations)}`);
    const e = auditBooksEra(root, 1848);
    ok(e.ok, `book stack (topOpen=${topOpen}) era audit failed`);

    const surf = resolveSurface(stack);
    ok(Boolean(surf?.tag) && Math.abs(surf.tag.topY - stack.userData.info.height) < 1e-6, 'book stack must register exact top surface');
    const a = anchorsOf(stack);
    ok(Boolean(a?.grips?.length) && Boolean(a?.rest?.length), 'book stack must declare grips and rest anchors');
    if (!topOpen) {
      const candle = createTallowCandle(K, stack, { name: 'StackCandle' });
      stackProp(candle, stack, { x: 0, z: 0 });
      ok(Math.abs(candle.position.y - stack.userData.info.height) < 1e-4, 'candle must rest flush atop book stack surface');
    }
  }
}

// ── 5. Artisan Tables & Gothic Writing Desk ──────────────────────────────────

function testArtisanTables() {
  const K = createAtelier('night_study');
  ok(Object.keys(ARTISAN_TABLE_CATALOG).length === 2, 'table catalog must export 2 factories');
  ok(Object.keys(ARTISAN_TABLE_SOURCES).length >= 1, 'table sources must be non-empty');
  ok(Object.keys(ARTISAN_TABLE_VARIANTS).length === 5, 'table variants must include desk + 4 tables');

  const root = new THREE.Group();
  const desk = createGothicWritingDesk(K, root, { name: 'HeroDesk', wood: 'mahogany', blotter: 'oxblood', x: 0, z: 0 });
  const info = desk.userData.info;
  ok(info.kneeWidth >= 0.64, `desk kneehole width must be >= 0.64 m (got ${info.kneeWidth.toFixed(3)})`);
  ok(info.underApronY >= 0.65, `desk kneehole height must be >= 0.65 m (got ${info.underApronY.toFixed(3)})`);

  for (const key of ['seatFront', 'kneehole', 'blotterCenter', 'lampLeft', 'inkwellRight', 'paperCenter']) {
    ok(Boolean(desk.userData.anchors[key]?.isObject3D), `desk must expose anchor "${key}"`);
  }
  const deskSurf = resolveSurface(desk);
  ok(Boolean(deskSurf?.tag) && Math.abs(deskSurf.tag.topY - info.topY) < 1e-6, 'desk must tag top surface at exact topY');

  const chairA = createStudyChair(K, root, { name: 'DeskStudyChair', x: 0, z: 0.65, yaw: Math.PI });
  ok(pairChairToDesk(chairA, desk) >= 0.22, 'StudyChair knee clearance under desk must be >= 0.22 m');

  const chairB = createArmchair(K, root, { name: 'DeskArmchair', x: 2.2, z: 0.65, yaw: Math.PI });
  ok(pairChairToDesk(chairB, desk) >= 0.22, 'Armchair knee clearance under desk must be >= 0.22 m');

  ARTISAN_TABLE_STYLES.forEach((style, idx) => {
    const tbl = createArtisanTable(K, root, { style, x: (idx + 1) * 3.0, z: 0 });
    const surf = resolveSurface(tbl);
    ok(Boolean(surf?.tag) && Math.abs(surf.tag.topY - tbl.userData.info.topY) < 1e-6, `table ${style} must tag top surface`);
    const bb = new THREE.Box3().setFromObject(tbl);
    ok(Math.abs(bb.min.y) < 0.002, `table ${style} must seat flush at y = 0`);
  });

  const deskStack = createVariedBookStack(K, desk, { name: 'DeskCornerStack', count: 3, seed: 4401, year: 1848 });
  placePropSafely(deskStack, desk, { x: -0.48, z: -0.14 });
  ok(Math.abs(deskStack.position.y - info.topY) < 1e-4, 'book stack must seat flush on desk topY');

  const deskBB = new THREE.Box3().setFromObject(desk);
  ok(Math.abs(deskBB.min.y) < 0.002, 'desk must seat flush at y = 0');

  const m = auditManifolds(root);
  ok(m.ok, `tables manifolds failed: open=${JSON.stringify(m.open)} inverted=${JSON.stringify(m.inverted)}`);
  const t = auditTransforms(root);
  ok(t.ok, `tables transforms failed: ${JSON.stringify(t.invalid)}`);
  const p = auditPhysicalPlausibility(root, { requireVariant: true });
  ok(p.ok, `tables physical plausibility failed: ${JSON.stringify(p.violations)}`);
}

testSurfaceCraft();
testArtisanBooksArchive();
testZeroAnachronismEras();
testRowsAndStacks();
testArtisanTables();

console.log(`[test_soul_craft] PASS — ${checks} checks (0 manifold, transform, overlap, plausibility, or anachronism violations)`);
