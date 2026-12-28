/**
 * NEngine Historical Bookbinding Archive & Soulful Book Library (1:1 Metres)
 *
 * Permanent 14-archetype archive (`ARTISAN_BOOK_ARCHIVE`) spanning Medieval
 * incunabula through contemporary editions, built from conservation anatomy
 * (Ligatus Language of Bindings):
 *   - True convex rounded & backed spine cross-section with pinched French hinge grooves
 *   - Semicircular 3D raised sewing cords (single & medieval double cords) tapering into joints
 *   - Sculpted turned leather headcaps tucking over two-tone striped woven endbands
 *   - Exposed alum-tawed sewing slips & yapp fore-edge lips on Renaissance limp vellum
 *   - 15 distinct era-dated historical spine grammars (zero repeated cookie-cutter motifs)
 *   - Strict zero-anachronism `year` / `era` engine + `auditBooksEra(root, year)` gate
 *
 * All meshes are closed 2-manifolds (`auditManifolds`: 0 open edges, 0 inverted normals)
 * with verified physical plausibility and interaction anchors.
 */

import * as T from '../core/three.js';
import { clamp, lerp, ease, hashSeed, lcg, sin, cos, pi } from '../core/math.js';
import { tagProp, tagSurface } from '../validation/spatial_tags.js';
import { uid, seat, expose, gripAnchor } from './common.js';
import { bodySpec } from './bodies.js';
import { tagAnchors } from './anchors.js';
import { defineVariants } from './physical.js';
import {
  SPINE_GRAMMARS,
  MARBLING_STYLES,
  computeBandPositions,
  createBookSpineTexture,
  createBookCoverTexture,
  createEndbandTexture,
  createPageEdgesTexture,
  makeMetalPatinaMaterial,
  createTextileCraftTexture,
} from './surface_craft.js';

// ── 14-Archetype Permanent Historical Bookbinding Archive ───────────────────

export const ARTISAN_BOOK_SOURCES = Object.freeze({
  BOOKBINDING_PROPORTIONS:
    'Historical European codex, incunabula, octavo, quarto, and folio bookbinding proportions (Ligatus Language of Bindings)',
});

export const ARTISAN_BOOK_ARCHIVE = Object.freeze({
  folio_tome: Object.freeze({
    id: 'folio_tome',
    label: 'Medieval oak-board blind-tooled folio with double cords, bosses & clasps',
    eraStart: 1420,
    eraEnd: 1600,
    heirloomYears: 120,
    binding: 'tooled_leather',
    coverBinding: 'tooled_leather',
    coverStyle: 'medieval_blind',
    leatherFinish: 'blind_calf',
    grammars: ['medieval_blind_plain'],
    bands: [5, 6],
    doubleCords: true,
    frenchGroove: true,
    hasBosses: true,
    hasClasps: true,
    pageEdge: 'natural',
    dims: { h: [0.275, 0.325], d: [0.188, 0.235], t: [0.048, 0.068] },
  }),
  medieval_pigskin: Object.freeze({
    id: 'medieval_pigskin',
    label: 'Monastic alum-tawed blind-tooled pigskin volume with clasps',
    eraStart: 1440,
    eraEnd: 1640,
    heirloomYears: 120,
    binding: 'tooled_leather',
    coverBinding: 'tooled_leather',
    coverStyle: 'medieval_blind',
    leatherFinish: 'pigskin',
    grammars: ['medieval_blind_plain'],
    bands: [4, 5],
    doubleCords: false,
    frenchGroove: true,
    hasBosses: false,
    hasClasps: true,
    pageEdge: 'natural',
    dims: { h: [0.235, 0.305], d: [0.165, 0.215], t: [0.036, 0.058] },
  }),
  vellum_gothic: Object.freeze({
    id: 'vellum_gothic',
    label: 'Limp Renaissance vellum binding with yapp edges & laced sewing slips',
    eraStart: 1450,
    eraEnd: 1835,
    heirloomYears: 90,
    binding: 'aged_vellum',
    coverBinding: 'aged_vellum',
    coverStyle: 'plain',
    leatherFinish: 'blind_calf',
    grammars: ['limp_vellum_ink'],
    bands: [0, 0],
    doubleCords: false,
    frenchGroove: true,
    hasYapp: true,
    hasSewingSlips: true,
    pageEdge: 'natural',
    dims: { h: [0.195, 0.278], d: [0.140, 0.196], t: [0.024, 0.048] },
  }),
  scholar_calf: Object.freeze({
    id: 'scholar_calf',
    label: 'Blind-tooled & sprinkled scholar calf (Cambridge panel)',
    eraStart: 1580,
    eraEnd: 1865,
    heirloomYears: 95,
    binding: 'tooled_leather',
    coverBinding: 'tooled_leather',
    coverStyle: 'cambridge_panel',
    leatherFinish: 'sprinkled_calf',
    grammars: ['scholar_blind_unlabelled', 'scholar_single_skiver'],
    bands: [5, 5],
    doubleCords: false,
    frenchGroove: true,
    pageEdge: 'sprinkled',
    dims: { h: [0.195, 0.275], d: [0.138, 0.195], t: [0.026, 0.052] },
  }),
  seme_french_calf: Object.freeze({
    id: 'seme_french_calf',
    label: 'French seme gilt calf with diapered fleurs-de-lis & cord hatching',
    eraStart: 1620,
    eraEnd: 1850,
    heirloomYears: 95,
    binding: 'tooled_leather',
    coverBinding: 'tooled_leather',
    coverStyle: 'gilt_frame',
    leatherFinish: 'blind_calf',
    grammars: ['gilt_extra_seme'],
    bands: [4, 5],
    doubleCords: false,
    frenchGroove: true,
    pageEdge: 'gilt',
    dims: { h: [0.205, 0.285], d: [0.142, 0.198], t: [0.028, 0.050] },
  }),
  leather_raised_bands: Object.freeze({
    id: 'leather_raised_bands',
    label: 'Crushed morocco leather with semicircular raised bands & gilt compartments',
    eraStart: 1680,
    eraEnd: 1925,
    heirloomYears: 90,
    binding: 'tooled_leather',
    coverBinding: 'tooled_leather',
    coverStyle: 'gilt_frame',
    leatherFinish: 'morocco',
    grammars: ['gilt_extra_rosette', 'gilt_extra_fleur', 'gilt_extra_starburst', 'gilt_extra_urn', 'gilt_extra_sprigs'],
    bands: [4, 5],
    doubleCords: false,
    frenchGroove: true,
    pageEdge: 'gilt',
    dims: { h: [0.210, 0.295], d: [0.148, 0.205], t: [0.030, 0.056] },
  }),
  half_leather_marbled: Object.freeze({
    id: 'half_leather_marbled',
    label: 'Half-leather binding with corner tips & historical marbled boards',
    eraStart: 1700,
    eraEnd: 1935,
    heirloomYears: 95,
    binding: 'tooled_leather',
    coverBinding: 'marbled_paper',
    coverStyle: 'plain',
    leatherFinish: 'morocco',
    grammars: ['gilt_extra_rosette', 'gilt_extra_sprigs', 'scholar_single_skiver', 'hollow_gilt_rules'],
    bands: [4, 5],
    doubleCords: false,
    frenchGroove: true,
    hasCorners: true,
    pageEdge: 'marbled',
    dims: { h: [0.195, 0.268], d: [0.138, 0.188], t: [0.024, 0.046] },
  }),
  quarter_leather_marbled: Object.freeze({
    id: 'quarter_leather_marbled',
    label: 'Quarter-leather spine with combed or stone marbled boards',
    eraStart: 1740,
    eraEnd: 1940,
    heirloomYears: 90,
    binding: 'tooled_leather',
    coverBinding: 'marbled_paper',
    coverStyle: 'plain',
    leatherFinish: 'blind_calf',
    grammars: ['hollow_gilt_rules', 'scholar_single_skiver'],
    bands: [0, 4],
    doubleCords: false,
    frenchGroove: true,
    hasCorners: false,
    pageEdge: 'natural',
    dims: { h: [0.185, 0.255], d: [0.130, 0.180], t: [0.020, 0.038] },
  }),
  worn_octavo: Object.freeze({
    id: 'worn_octavo',
    label: 'Slender well-read pocket octavo with rubbed joints & silk ribbon',
    eraStart: 1720,
    eraEnd: 1960,
    heirloomYears: 80,
    binding: 'tooled_leather',
    coverBinding: 'tooled_leather',
    coverStyle: 'plain',
    leatherFinish: 'blind_calf',
    grammars: ['hollow_gilt_rules', 'scholar_single_skiver', 'scholar_blind_unlabelled'],
    bands: [0, 4],
    doubleCords: false,
    frenchGroove: true,
    pageEdge: 'natural',
    dims: { h: [0.155, 0.198], d: [0.115, 0.145], t: [0.016, 0.029] },
  }),
  paper_boards: Object.freeze({
    id: 'paper_boards',
    label: 'Romantic/Regency paper-covered pasteboards with printed paper spine ticket',
    eraStart: 1790,
    eraEnd: 1858,
    heirloomYears: 65,
    binding: 'paper_boards',
    coverBinding: 'paper_boards',
    coverStyle: 'plain',
    leatherFinish: 'blind_calf',
    grammars: ['paper_ticket'],
    bands: [0, 0],
    doubleCords: false,
    frenchGroove: false,
    pageEdge: 'natural',
    dims: { h: [0.185, 0.242], d: [0.128, 0.168], t: [0.020, 0.036] },
  }),
  victorian_cloth: Object.freeze({
    id: 'victorian_cloth',
    label: 'Victorian embossed publisher cloth with blind borders & gold spine stamping',
    eraStart: 1825,
    eraEnd: 1908,
    heirloomYears: 70,
    binding: 'bookcloth',
    coverBinding: 'bookcloth',
    coverStyle: 'victorian_cloth',
    clothGrains: ['ribbed', 'diaper', 'morocco_cloth'],
    grammars: ['victorian_stamped_cloth'],
    bands: [0, 0],
    doubleCords: false,
    frenchGroove: true,
    pageEdge: 'natural',
    dims: { h: [0.185, 0.258], d: [0.128, 0.178], t: [0.022, 0.044] },
  }),
  buckram_cloth: Object.freeze({
    id: 'buckram_cloth',
    label: 'Early 20th c. archival woven buckram library hardcover',
    eraStart: 1900,
    eraEnd: null,
    heirloomYears: 0,
    binding: 'bookcloth',
    coverBinding: 'bookcloth',
    coverStyle: 'plain',
    clothGrains: ['buckram'],
    grammars: ['library_buckram'],
    bands: [0, 0],
    doubleCords: false,
    frenchGroove: true,
    pageEdge: 'natural',
    dims: { h: [0.195, 0.265], d: [0.135, 0.184], t: [0.022, 0.045] },
  }),
  modern_cloth: Object.freeze({
    id: 'modern_cloth',
    label: 'Post-1925 modern cloth hardcover trade edition',
    eraStart: 1925,
    eraEnd: null,
    heirloomYears: 0,
    binding: 'modern_cloth',
    coverBinding: 'modern_cloth',
    coverStyle: 'modern_graphic',
    clothGrains: ['buckram'],
    grammars: ['modern_graphic'],
    bands: [0, 0],
    doubleCords: false,
    frenchGroove: true,
    pageEdge: 'natural',
    dims: { h: [0.190, 0.248], d: [0.132, 0.172], t: [0.018, 0.038] },
  }),
  dust_jacket: Object.freeze({
    id: 'dust_jacket',
    label: 'Contemporary graphic printed dust-jacket hardcover',
    eraStart: 1935,
    eraEnd: null,
    heirloomYears: 0,
    binding: 'modern_cloth',
    coverBinding: 'modern_cloth',
    coverStyle: 'dust_jacket',
    clothGrains: ['buckram'],
    grammars: ['modern_graphic'],
    bands: [0, 0],
    doubleCords: false,
    frenchGroove: false,
    pageEdge: 'natural',
    dims: { h: [0.195, 0.252], d: [0.135, 0.176], t: [0.020, 0.042] },
  }),
});

export const ARTISAN_BOOK_STYLES = Object.freeze(Object.keys(ARTISAN_BOOK_ARCHIVE));

// ── Strictly Era-Dated Curated OSS-Safe Titles & Authors ────────────────────

const ROMAN_NUMERALS = Object.freeze([
  'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII',
]);

const CURATED_TITLES = Object.freeze([
  // Medieval & Incunabula Latin (1400–1640)
  { text: 'CHRONICA MUNDI', eraStart: 1400, eraEnd: 1700, kind: 'classical' },
  { text: 'SPECULUM COELI', eraStart: 1400, eraEnd: 1720, kind: 'classical' },
  { text: 'CODEX HERBARIUS', eraStart: 1400, eraEnd: 1750, kind: 'classical' },
  { text: 'DE ANIMA', eraStart: 1400, eraEnd: 1850, kind: 'classical' },
  { text: 'OPERA OMNIA', eraStart: 1400, eraEnd: 1900, kind: 'classical' },
  { text: 'COMMENTARII', eraStart: 1400, eraEnd: 1880, kind: 'classical' },
  { text: 'EPISTOLAE MORALES', eraStart: 1400, eraEnd: 1880, kind: 'classical' },
  { text: 'DE ARCHITECTURA', eraStart: 1400, eraEnd: 1900, kind: 'classical' },
  { text: 'HISTORIA NATURALIS', eraStart: 1400, eraEnd: 1880, kind: 'classical' },
  { text: 'DE NATURA RERUM', eraStart: 1400, eraEnd: 1900, kind: 'classical' },
  { text: 'ARS BOTANICA', eraStart: 1450, eraEnd: 1860, kind: 'classical' },
  { text: 'DE HARMONIA', eraStart: 1440, eraEnd: 1850, kind: 'classical' },
  { text: 'ORBIS TERRARUM', eraStart: 1470, eraEnd: 1860, kind: 'classical' },
  { text: 'DE RE METALLICA', eraStart: 1556, eraEnd: 1880, kind: 'classical' },
  { text: 'COSMOGRAPHIA', eraStart: 1544, eraEnd: 1880, kind: 'classical' },
  { text: 'THEATRUM ORBIS', eraStart: 1570, eraEnd: 1880, kind: 'classical' },
  // Scientific Revolution & Enlightenment (1600–1890)
  { text: 'ASTRONOMIA NOVA', eraStart: 1609, eraEnd: 1890, kind: 'classical' },
  { text: 'GEOMETRIA PRACTICA', eraStart: 1620, eraEnd: 1880, kind: 'classical' },
  { text: 'DIALOGI DE MOTU', eraStart: 1638, eraEnd: 1880, kind: 'classical' },
  { text: 'MEDITATIONS', eraStart: 1640, eraEnd: null, kind: 'literary' },
  { text: 'LEXICON ANTIQUUM', eraStart: 1650, eraEnd: 1920, kind: 'classical' },
  { text: 'TRACTATUS PHYSICUS', eraStart: 1660, eraEnd: 1890, kind: 'classical' },
  { text: 'ATLAS COELESTIS', eraStart: 1660, eraEnd: 1900, kind: 'classical' },
  { text: 'THE HERBALIST', eraStart: 1660, eraEnd: 1920, kind: 'literary' },
  { text: 'PRINCIPIA OPTICA', eraStart: 1680, eraEnd: 1900, kind: 'classical' },
  { text: 'TABULAE SOLARES', eraStart: 1680, eraEnd: 1900, kind: 'classical' },
  { text: 'LIVES OF PAINTERS', eraStart: 1680, eraEnd: 1930, kind: 'literary' },
  { text: 'TREATISE ON LIGHT', eraStart: 1690, eraEnd: 1920, kind: 'literary' },
  { text: 'FABLES IN VERSE', eraStart: 1690, eraEnd: 1920, kind: 'literary' },
  { text: 'MAPS OF ANTIQUITY', eraStart: 1700, eraEnd: 1930, kind: 'literary' },
  { text: 'LETTERS ON OPTICS', eraStart: 1710, eraEnd: 1920, kind: 'literary' },
  { text: 'VOYAGES AT SEA', eraStart: 1710, eraEnd: 1930, kind: 'literary' },
  { text: 'ESSAYS ON REASON', eraStart: 1720, eraEnd: 1930, kind: 'literary' },
  { text: 'MARITIME CHARTS', eraStart: 1720, eraEnd: 1930, kind: 'literary' },
  { text: 'THE CARTOGRAPHER', eraStart: 1720, eraEnd: 1940, kind: 'literary' },
  { text: 'FLORA EUROPAEA', eraStart: 1735, eraEnd: 1940, kind: 'classical' },
  { text: 'THE OBSERVATORY', eraStart: 1740, eraEnd: 1940, kind: 'literary' },
  { text: 'SOLAR TABLES', eraStart: 1740, eraEnd: 1920, kind: 'literary' },
  { text: 'ANNALS OF SCIENCE', eraStart: 1750, eraEnd: 1950, kind: 'literary' },
  { text: 'MECHANICAL ARTS', eraStart: 1750, eraEnd: 1930, kind: 'literary' },
  { text: 'PRINCIPLES OF SOUND', eraStart: 1760, eraEnd: 1940, kind: 'literary' },
  // Romantic & Early Victorian (1790–1920)
  { text: 'ANCIENT RUINS', eraStart: 1790, eraEnd: 1930, kind: 'literary' },
  { text: 'BIRDS OF THE NORTH', eraStart: 1795, eraEnd: 1940, kind: 'literary' },
  { text: 'NORTHERN BALLADS', eraStart: 1800, eraEnd: 1940, kind: 'literary' },
  { text: 'ELEMENTS OF GEOLOGY', eraStart: 1805, eraEnd: 1940, kind: 'literary' },
  { text: 'NOTES ON MINERALS', eraStart: 1805, eraEnd: 1935, kind: 'literary' },
  { text: 'LETTERS FROM ROME', eraStart: 1805, eraEnd: 1940, kind: 'literary' },
  { text: 'HARMONIC MOTION', eraStart: 1810, eraEnd: 1950, kind: 'literary' },
  { text: 'WINTER SONNETS', eraStart: 1810, eraEnd: 1950, kind: 'literary' },
  { text: 'WOODLAND TREES', eraStart: 1810, eraEnd: 1950, kind: 'literary' },
  { text: 'GARDENS OF EUROPE', eraStart: 1810, eraEnd: 1950, kind: 'literary' },
  { text: 'DRAWINGS IN INK', eraStart: 1810, eraEnd: 1950, kind: 'literary' },
  { text: 'STUDIES IN STONE', eraStart: 1815, eraEnd: 1950, kind: 'literary' },
  { text: 'GOTHIC ARCHWAYS', eraStart: 1815, eraEnd: 1940, kind: 'literary' },
  { text: 'THE CLOCKMAKER', eraStart: 1815, eraEnd: 1940, kind: 'literary' },
  { text: 'MEMORY & TIME', eraStart: 1815, eraEnd: null, kind: 'literary' },
  { text: 'SONGS OF AUTUMN', eraStart: 1815, eraEnd: 1940, kind: 'literary' },
  { text: 'ART OF BOOKBINDING', eraStart: 1818, eraEnd: null, kind: 'literary' },
  { text: 'THE NIGHT WATCH', eraStart: 1820, eraEnd: null, kind: 'literary' },
  { text: 'HISTORY OF GLASS', eraStart: 1820, eraEnd: null, kind: 'literary' },
  { text: 'STARS OF WINTER', eraStart: 1820, eraEnd: 1950, kind: 'literary' },
  { text: 'ARCHITECTURAL FORMS', eraStart: 1820, eraEnd: null, kind: 'literary' },
  { text: 'FIELD BOTANY', eraStart: 1820, eraEnd: null, kind: 'literary' },
  { text: 'ON BRIDGES', eraStart: 1820, eraEnd: 1950, kind: 'literary' },
  { text: 'ALPINE SKETCHES', eraStart: 1822, eraEnd: 1940, kind: 'literary' },
  { text: 'TIDES & CURRENTS', eraStart: 1825, eraEnd: null, kind: 'literary' },
  { text: 'THE PAPER MILL', eraStart: 1825, eraEnd: 1940, kind: 'literary' },
  { text: 'THE LANTERN MAKER', eraStart: 1825, eraEnd: 1940, kind: 'literary' },
  { text: 'COASTAL FLORA', eraStart: 1825, eraEnd: null, kind: 'literary' },
  { text: 'WINTER JOURNALS', eraStart: 1828, eraEnd: null, kind: 'literary' },
  { text: 'CHRONICLES OF IRON', eraStart: 1830, eraEnd: 1940, kind: 'literary' },
  { text: 'THE SILENT HARBOR', eraStart: 1830, eraEnd: null, kind: 'literary' },
  // 20th & 21st Century Modern (1925+)
  { text: 'OPTICAL STUDIES', eraStart: 1925, eraEnd: null, kind: 'modern' },
  { text: 'MODERN FORM', eraStart: 1928, eraEnd: null, kind: 'modern' },
  { text: 'COLOR THEORY', eraStart: 1930, eraEnd: null, kind: 'modern' },
  { text: 'DESIGN & CRAFT', eraStart: 1930, eraEnd: null, kind: 'modern' },
  { text: 'CIVIC ARCHITECTURE', eraStart: 1930, eraEnd: null, kind: 'modern' },
  { text: 'STRUCTURE & SPACE', eraStart: 1932, eraEnd: null, kind: 'modern' },
  { text: 'ESSAYS ON FORM', eraStart: 1932, eraEnd: null, kind: 'modern' },
  { text: 'NORTHERN ESSAYS', eraStart: 1935, eraEnd: null, kind: 'modern' },
  { text: 'TIMBER & STEEL', eraStart: 1935, eraEnd: null, kind: 'modern' },
  { text: 'THE QUIET CITY', eraStart: 1940, eraEnd: null, kind: 'modern' },
  { text: 'URBAN GEOMETRY', eraStart: 1945, eraEnd: null, kind: 'modern' },
  { text: 'LIGHT IN DESIGN', eraStart: 1950, eraEnd: null, kind: 'modern' },
  { text: 'NOTES ON MOTION', eraStart: 1955, eraEnd: null, kind: 'modern' },
  { text: 'SYSTEMS OF LIGHT', eraStart: 1960, eraEnd: null, kind: 'modern' },
  { text: 'SPATIAL STUDIES', eraStart: 1968, eraEnd: null, kind: 'modern' },
  { text: 'MATERIAL MEMORY', eraStart: 1975, eraEnd: null, kind: 'modern' },
]);

const AUTHORS_POOL = Object.freeze([
  'H. ALDRICH', 'C. VANCE', 'E. MARLOWE', 'L. STERLING', 'W. PENN',
  'A. CLARKE', 'F. HALLEY', 'M. LINDEN', 'R. HUTTON', 'S. MERCER',
  'G. VERNON', 'T. BELL', 'J. KEPLER', 'D. MORROW', 'P. ASHTON',
  'N. BRAMWELL', 'K. SUTTON', 'O. RENWICK', 'V. LANGLEY', 'B. HENDERSON',
]);

// ── Curated Historical Color Palettes ────────────────────────────────────────

const MOROCCO_PALETTE = Object.freeze([
  { base: '#5A221D', label: '#1F1B18', label2: '#23362C', ink: '#D4B062' },
  { base: '#4C2B1D', label: '#6B2420', label2: '#1F2A36', ink: '#D2AC5E' },
  { base: '#22362B', label: '#66241E', label2: '#201D1A', ink: '#D0AA5C' },
  { base: '#232E3E', label: '#6B2620', label2: '#2A3A2E', ink: '#D4B166' },
  { base: '#3A251B', label: '#24382D', label2: '#62231E', ink: '#CCA65A' },
  { base: '#693420', label: '#201D1B', label2: '#26382E', ink: '#D6B46A' },
  { base: '#3D232C', label: '#1E2A36', label2: '#5E241E', ink: '#D2AE60' },
  { base: '#503923', label: '#5C221E', label2: '#1F2A36', ink: '#CFA85A' },
]);

const CALF_PALETTE = Object.freeze([
  { base: '#7B5434', label: '#5E221D', ink: '#D2AE62' },
  { base: '#6A472C', label: '#211D1A', ink: '#CFA95D' },
  { base: '#86603C', label: '#64241E', ink: '#D4B268' },
  { base: '#5B3D26', label: '#25382C', ink: '#CEAA5E' },
  { base: '#6E4C32', label: '#5A201C', ink: '#D0AC60' },
]);

const PIGSKIN_PALETTE = Object.freeze(['#C4B494', '#B9A785', '#CCBC9B', '#B29F7E']);
const VELLUM_PALETTE = Object.freeze(['#C8B999', '#BFB08F', '#CFC0A0', '#B8A887']);

const PAPER_BOARD_PALETTE = Object.freeze([
  '#6E7B84', // Regency blue-grey
  '#9A8F7A', // Drab buff
  '#7D847B', // Sage stone
  '#8C7E6A', // Warm putty
  '#6A727B', // Slate mist
]);

const VICTORIAN_CLOTH_PALETTE = Object.freeze([
  { base: '#582528', ink: '#D6B368' }, // Deep claret
  { base: '#243D30', ink: '#D2B064' }, // Bottle green
  { base: '#25354A', ink: '#D4B268' }, // Royal indigo
  { base: '#493126', ink: '#CFA95E' }, // Chocolate brown
  { base: '#442838', ink: '#D4B266' }, // Victorian plum
  { base: '#35453E', ink: '#D2AF64' }, // Myrtle green
]);

const BUCKRAM_PALETTE = Object.freeze([
  { base: '#642D27', ink: '#D4B268', inkStyle: 'gold' },
  { base: '#2D3E4E', ink: '#D0AE66', inkStyle: 'gold' },
  { base: '#364A39', ink: '#D2B066', inkStyle: 'gold' },
  { base: '#8B6B38', ink: '#261E16', inkStyle: 'ink' },
  { base: '#543E2E', ink: '#D2AE64', inkStyle: 'gold' },
  { base: '#343230', ink: '#CFC7B4', inkStyle: 'cream' },
]);

const MODERN_PALETTE = Object.freeze([
  { base: '#2B4256', accent: '#DFD4BE', band: '#8F3E32', inkStyle: 'cream' },
  { base: '#7B342A', accent: '#E0D5BE', band: '#283848', inkStyle: 'cream' },
  { base: '#344A3D', accent: '#DCC27C', band: '#6B4E2E', inkStyle: 'gold' },
  { base: '#8E6F3A', accent: '#231E1A', band: '#2E3A44', inkStyle: 'ink' },
  { base: '#363433', accent: '#D8CBB2', band: '#8A3C2E', inkStyle: 'cream' },
  { base: '#533644', accent: '#DFD4BC', band: '#2D4250', inkStyle: 'cream' },
]);

const MARBLED_BOARD_PALETTES = Object.freeze([
  ['#7A4644', '#566773', '#BC985C', '#CCC1AA'], // 1720 Leiden
  ['#2E4254', '#7B382D', '#C09A56', '#CEC2A8'],
  ['#264033', '#682D27', '#B49150', '#CBC0A6'],
  ['#3E2B3D', '#2D4456', '#B88D4D', '#C9BFA9'],
  ['#513426', '#314842', '#B5894E', '#CFC3AA'],
]);

const ENDBAND_PAIRS = Object.freeze([
  ['#7A2622', '#D2B472'],
  ['#243A4E', '#CFC3AA'],
  ['#284232', '#D0B26E'],
  ['#5A3624', '#CBBFA6'],
  ['#4B2432', '#D0B26E'],
]);

const RIBBON_COLORS = Object.freeze([
  '#7A2222', '#264434', '#2A3A54', '#9C7834', '#5A2634',
]);

// ── Variant Rows (All 14 Archive Styles + Row + Stack) ──────────────────────

function bookRow(id, label, eraStart, eraEnd, style, size, kg, range, materials, tipMin = 0.04, extra = {}) {
  return {
    id,
    family: 'book',
    form: extra.form ?? 'codex',
    label,
    factory: extra.factory ?? 'createArtisanBook',
    eraStart,
    eraEnd,
    culture: ['european'],
    style,
    status: 'reconstruction',
    dims: { w: size[0], d: size[1], h: size[2], basis: 'calc', src: 'BOOKBINDING_PROPORTIONS', range },
    mass: { value: kg, lo: kg * 0.50, hi: kg * 1.70, basis: 'calc', src: 'BOOKBINDING_PROPORTIONS' },
    materials,
    src: ['BOOKBINDING_PROPORTIONS'],
    tipMin,
    ...(extra.anchors ? { anchors: extra.anchors } : {}),
    body: {
      fallback: 'paper',
      mesh: {
        ribbon: { mode: 'skip' },
        ...(extra.bodyMesh || {}),
      },
    },
  };
}

export const ARTISAN_BOOK_VARIANTS = defineVariants(
  [
    bookRow('book.artisan_folio_tome', 'Medieval oak-board folio tome with double cords, brass bosses & clasps', 1420, 1600, 'folio_tome', [0.215, 0.058, 0.305], 3.25, { w: [0.15, 0.28], d: [0.028, 0.36], h: [0.028, 0.36] }, ['leather', 'oak', 'paper', 'brass'], 0.06),
    bookRow('book.artisan_medieval_pigskin', 'Monastic alum-tawed blind-tooled pigskin binding', 1440, 1640, 'medieval_pigskin', [0.190, 0.046, 0.270], 2.05, { w: [0.13, 0.27], d: [0.022, 0.34], h: [0.022, 0.34] }, ['leather', 'oak', 'paper', 'brass'], 0.05),
    bookRow('book.artisan_vellum_gothic', 'Limp Renaissance vellum volume with yapp edges & laced slips', 1450, 1835, 'vellum_gothic', [0.172, 0.036, 0.242], 1.54, { w: [0.11, 0.26], d: [0.014, 0.34], h: [0.014, 0.34] }, ['parchment', 'paper'], 0.04),
    bookRow('book.artisan_scholar_calf', 'Blind-tooled & sprinkled scholar calf binding', 1580, 1865, 'scholar_calf', [0.168, 0.038, 0.238], 1.28, { w: [0.11, 0.26], d: [0.014, 0.34], h: [0.014, 0.34] }, ['leather', 'cardboard', 'paper'], 0.04),
    bookRow('book.artisan_seme_french_calf', 'French seme gilt calf volume with raised cords', 1620, 1850, 'seme_french_calf', [0.170, 0.038, 0.245], 1.34, { w: [0.11, 0.26], d: [0.014, 0.34], h: [0.014, 0.34] }, ['leather', 'cardboard', 'paper'], 0.04),
    bookRow('book.artisan_leather_raised_bands', 'Crushed morocco leather volume with raised spine bands', 1680, 1925, 'leather_raised_bands', [0.175, 0.042, 0.255], 1.50, { w: [0.11, 0.26], d: [0.014, 0.34], h: [0.014, 0.34] }, ['leather', 'cardboard', 'paper'], 0.04),
    bookRow('book.artisan_half_leather_marbled', 'Half-leather volume with historical marbled boards', 1700, 1935, 'half_leather_marbled', [0.165, 0.036, 0.235], 1.14, { w: [0.11, 0.25], d: [0.014, 0.34], h: [0.014, 0.34] }, ['leather', 'paper', 'cardboard'], 0.04),
    bookRow('book.artisan_quarter_leather_marbled', 'Quarter-leather spine volume with marbled boards', 1740, 1940, 'quarter_leather_marbled', [0.156, 0.030, 0.222], 0.88, { w: [0.105, 0.25], d: [0.014, 0.32], h: [0.014, 0.32] }, ['leather', 'paper', 'cardboard'], 0.04),
    bookRow('book.artisan_worn_octavo', 'Slender well-read pocket octavo with ribbon bookmark', 1720, 1960, 'worn_octavo', [0.132, 0.022, 0.184], 0.43, { w: [0.10, 0.20], d: [0.014, 0.24], h: [0.014, 0.24] }, ['leather', 'cardboard', 'paper', 'silk'], 0.035),
    bookRow('book.artisan_paper_boards', 'Romantic/Regency paper-covered pasteboard volume with paper ticket', 1790, 1858, 'paper_boards', [0.148, 0.028, 0.214], 0.72, { w: [0.105, 0.24], d: [0.014, 0.30], h: [0.014, 0.30] }, ['cardboard', 'paper'], 0.04),
    bookRow('book.artisan_victorian_cloth', 'Victorian embossed publisher cloth hardcover', 1825, 1908, 'victorian_cloth', [0.155, 0.034, 0.224], 0.96, { w: [0.105, 0.25], d: [0.014, 0.32], h: [0.014, 0.32] }, ['linen', 'cardboard', 'paper'], 0.04),
    bookRow('book.artisan_buckram_cloth', 'Archival woven buckram library hardcover', 1900, null, 'buckram_cloth', [0.160, 0.034, 0.228], 0.98, { w: [0.105, 0.25], d: [0.014, 0.34], h: [0.014, 0.34] }, ['linen', 'cardboard', 'paper'], 0.04),
    bookRow('book.artisan_modern_cloth', 'Modern cloth hardcover trade edition', 1925, null, 'modern_cloth', [0.155, 0.030, 0.225], 0.84, { w: [0.105, 0.24], d: [0.014, 0.32], h: [0.014, 0.32] }, ['linen', 'cardboard', 'paper'], 0.04),
    bookRow('book.artisan_dust_jacket', 'Contemporary graphic dust-jacketed hardcover', 1935, null, 'dust_jacket', [0.158, 0.032, 0.228], 0.90, { w: [0.105, 0.24], d: [0.014, 0.32], h: [0.014, 0.32] }, ['paper', 'cardboard'], 0.04),
    bookRow('book.artisan_row', 'Varied shelf row of bound volumes', 1420, null, 'mixed_binding', [0.82, 0.22, 0.28], 16.3, { w: [0.12, 2.8], d: [0.11, 0.36], h: [0.14, 0.42] }, ['leather', 'linen', 'parchment', 'cardboard', 'paper', 'brass'], 0.03, { form: 'row', factory: 'createVariedBookRow', anchors: [] }),
    bookRow('book.artisan_stack', 'Organically stacked desk pile of bound volumes', 1420, null, 'stacked_volumes', [0.26, 0.24, 0.14], 4.2, { w: [0.12, 0.42], d: [0.12, 0.42], h: [0.02, 0.38] }, ['leather', 'linen', 'parchment', 'cardboard', 'paper', 'brass'], 0.12, { form: 'codex', factory: 'createVariedBookStack', anchors: ['grips', 'rest'] }),
  ],
  { sources: ARTISAN_BOOK_SOURCES },
);

// ── Conservation-Grade Watertight 3D Spine Anatomy ──────────────────────────

/**
 * Shared convex rounded & backed spine profile with pinched French hinge grooves.
 * Returns X offset relative to `spineShoulderX` for normalized spine parameter `u in [0, 1]`.
 */
function spineCurveX(u, spineShoulderX, bulge, grooveDepth) {
  const gL = Math.exp(-Math.pow((u - 0.065) / 0.032, 2));
  const gR = Math.exp(-Math.pow((u - 0.935) / 0.032, 2));
  const archU = clamp((u - 0.075) / 0.85, 0, 1);
  const arch = bulge * Math.pow(sin(pi * archU), 0.78);
  return spineShoulderX + arch - grooveDepth * (gL + gR);
}

/**
 * Watertight 2-manifold convex rounded spine with pinched French hinge grooves
 * and sculpted turned leather headcaps at head (y = H) and tail (y = 0).
 */
function buildCurvedSpineGeometry(spineShoulderX, height, thickness, bulge, shellThick, grooveDepth, segs = 18) {
  const halfT = thickness * 0.5;
  const innerHalfT = Math.max(0.001, halfT - shellThick);
  const loopN = (segs + 1) * 2;
  // Vertical stations for smooth turned headcap roll at bottom and top of spine.
  const yFracs = [0.0, 0.008, 0.025, 0.5, 0.975, 0.992, 1.0];
  const pos = [];
  const uvs = [];
  const idx = [];

  for (let r = 0; r < yFracs.length; r++) {
    const vf = yFracs[r];
    const baseY = vf * height;
    const isEndCap = r === 0 || r === yFracs.length - 1;
    const isNearCap = r === 1 || r === yFracs.length - 2;
    const capTuck = isEndCap ? 0.0014 : isNearCap ? 0.0004 : 0;

    // Outer rounded spine arc u in [0, 1] (z = +halfT -> -halfT).
    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      const z = (0.5 - u) * thickness;
      const archFactor = sin(pi * clamp((u - 0.08) / 0.84, 0, 1));
      const x = spineCurveX(u, spineShoulderX, bulge, grooveDepth) - capTuck * archFactor;
      // Headcap gently arches upward at top / stays strictly >= 0 at bottom!
      const capLift = (r === yFracs.length - 1 ? 0.0012 : r === yFracs.length - 2 ? 0.0005 : 0) * archFactor;
      pos.push(x, baseY + capLift, z);
      uvs.push(u, vf);
    }
    // Inner spine return (u = 1 -> 0) forming clean closed leather wall thickness.
    for (let i = segs; i >= 0; i--) {
      const u = i / segs;
      const z = (0.5 - u) * (innerHalfT * 2);
      const x = spineShoulderX - shellThick + bulge * 0.42 * sin(pi * u);
      pos.push(x, baseY, z);
      uvs.push(0.02, vf);
    }
  }

  for (let r = 0; r < yFracs.length - 1; r++) {
    const a0 = r * loopN;
    const b0 = (r + 1) * loopN;
    for (let i = 0; i < loopN; i++) {
      const j = (i + 1) % loopN;
      idx.push(a0 + i, a0 + j, b0 + j, a0 + i, b0 + j, b0 + i);
    }
  }

  // Watertight bottom and top fan caps.
  const cx = spineShoulderX + bulge * 0.28 - shellThick * 0.35;
  const botC = pos.length / 3;
  pos.push(cx, 0, 0);
  uvs.push(0.5, 0);
  const topC = pos.length / 3;
  pos.push(cx, height, 0);
  uvs.push(0.5, 1);

  const lastRow = (yFracs.length - 1) * loopN;
  for (let i = 0; i < loopN; i++) {
    const j = (i + 1) % loopN;
    idx.push(botC, j, i);
    idx.push(topC, lastRow + i, lastRow + j);
  }

  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);
  return geo;
}

/**
 * Watertight 2-manifold semicircular 3D raised sewing cord wrapping continuously
 * across the convex spine arch and tapering naturally into the French hinge grooves!
 */
function buildRaisedBandGeometry(spineShoulderX, yCenter, thickness, bulge, grooveDepth, bandHeight, bandRise, segs = 16) {
  const halfT = thickness * 0.5 - 0.0004;
  const innerHalfT = Math.max(0.001, halfT - 0.0024);
  const halfH = bandHeight * 0.5;
  // 7 vertical profile stations for a true smooth semicircular cord cross-section.
  const profN = 7;
  const loopN = (segs + 1) * 2;
  const pos = [];
  const uvs = [];
  const idx = [];

  for (let p = 0; p < profN; p++) {
    const t = p / (profN - 1);
    const dy = (t - 0.5) * bandHeight;
    const y = yCenter + dy;
    const cordArch = sin(pi * t); // smooth semicircular ridge!
    const rise = bandRise * Math.pow(cordArch, 0.85);

    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      const z = (0.5 - u) * (halfT * 2);
      // Taper cord height down gracefully into the pinched French hinge grooves.
      const grooveTaper = ease(0.04, 0.16, u) * ease(0.96, 0.84, u);
      const baseSpineX = spineCurveX(u, spineShoulderX, bulge, grooveDepth);
      const x = baseSpineX + rise * grooveTaper - 0.0003;
      pos.push(x, y, z);
      uvs.push(u, t);
    }
    for (let i = segs; i >= 0; i--) {
      const u = i / segs;
      const z = (0.5 - u) * (innerHalfT * 2);
      const x = spineShoulderX - 0.0022 + bulge * 0.45 * sin(pi * u);
      pos.push(x, y, z);
      uvs.push(u, t);
    }
  }

  for (let p = 0; p < profN - 1; p++) {
    const rowA = p * loopN;
    const rowB = (p + 1) * loopN;
    for (let i = 0; i < loopN; i++) {
      const j = (i + 1) % loopN;
      idx.push(rowA + i, rowA + j, rowB + j, rowA + i, rowB + j, rowB + i);
    }
  }

  const cx = spineShoulderX + bulge * 0.30;
  const botC = pos.length / 3;
  pos.push(cx, yCenter - halfH, 0);
  uvs.push(0.5, 0);
  const topC = pos.length / 3;
  pos.push(cx, yCenter + halfH, 0);
  uvs.push(0.5, 1);

  const lastRow = (profN - 1) * loopN;
  for (let i = 0; i < loopN; i++) {
    const j = (i + 1) % loopN;
    idx.push(botC, j, i);
    idx.push(topC, lastRow + i, lastRow + j);
  }

  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);
  return geo;
}

/**
 * Watertight curved woven silk/linen endband (headband/tailband) hugging the
 * inner spine curve right atop the textblock inside the turned leather headcap.
 */
function buildCurvedEndbandGeometry(spineShoulderX, yCenter, pageThick, bulge, endRadius, segs = 12) {
  const halfT = pageThick * 0.48;
  const loopN = (segs + 1) * 2;
  const profN = 5;
  const pos = [];
  const uvs = [];
  const idx = [];

  for (let p = 0; p < profN; p++) {
    const t = p / (profN - 1);
    const dy = (t - 0.5) * (endRadius * 2);
    const bulgeE = sin(pi * t) * endRadius * 0.75;
    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      const z = (0.5 - u) * (halfT * 2);
      const x = spineShoulderX - 0.0012 + bulge * 0.52 * sin(pi * u) + bulgeE;
      pos.push(x, yCenter + dy, z);
      uvs.push(u * 2.5, t);
    }
    for (let i = segs; i >= 0; i--) {
      const u = i / segs;
      const z = (0.5 - u) * (halfT * 1.9);
      const x = spineShoulderX - 0.0042 + bulge * 0.35 * sin(pi * u);
      pos.push(x, yCenter + dy, z);
      uvs.push(u * 2.5, t);
    }
  }

  for (let p = 0; p < profN - 1; p++) {
    const a0 = p * loopN;
    const b0 = (p + 1) * loopN;
    for (let i = 0; i < loopN; i++) {
      const j = (i + 1) % loopN;
      idx.push(a0 + i, a0 + j, b0 + j, a0 + i, b0 + j, b0 + i);
    }
  }

  const cx = spineShoulderX - 0.0025 + bulge * 0.3;
  const botC = pos.length / 3;
  pos.push(cx, yCenter - endRadius, 0);
  uvs.push(0.5, 0);
  const topC = pos.length / 3;
  pos.push(cx, yCenter + endRadius, 0);
  uvs.push(0.5, 1);
  const lastRow = (profN - 1) * loopN;
  for (let i = 0; i < loopN; i++) {
    const j = (i + 1) % loopN;
    idx.push(botC, j, i);
    idx.push(topC, lastRow + i, lastRow + j);
  }

  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);
  return geo;
}

function buildCoverBoardGeometry(wX, hY, tZ) {
  return new T.BoxGeometry(wX, hY, tZ);
}

function buildCornerTipGeometry(sizeX, sizeY, thickness, cornerSignY) {
  const shape = new T.Shape();
  if (cornerSignY > 0) {
    shape.moveTo(0, 0);
    shape.lineTo(sizeX, 0);
    shape.lineTo(0, -sizeY);
  } else {
    shape.moveTo(0, 0);
    shape.lineTo(0, sizeY);
    shape.lineTo(sizeX, 0);
  }
  shape.closePath();
  const geo = new T.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false });
  geo.translate(0, 0, -thickness * 0.5);
  return geo;
}

function buildRibbonGeometry(points, halfWidth = 0.0042, halfThick = 0.00055) {
  const n = points.length;
  const pos = [];
  const uvs = [];
  const idx = [];

  for (let i = 0; i < n; i++) {
    const [x, y, z] = points[i];
    const prev = points[Math.max(0, i - 1)];
    const next = points[Math.min(n - 1, i + 1)];
    let tx = next[0] - prev[0];
    let ty = next[1] - prev[1];
    let tz = next[2] - prev[2];
    const tLen = Math.hypot(tx, ty, tz) || 1;
    tx /= tLen; ty /= tLen; tz /= tLen;

    let nx = -ty;
    let ny = tx;
    const nLen = Math.hypot(nx, ny);
    if (nLen > 1e-5) { nx /= nLen; ny /= nLen; }
    else { nx = 1; ny = 0; }

    const u = i / Math.max(1, n - 1);
    const w = halfWidth * (i === n - 1 ? 0.85 : 1.0);
    pos.push(
      x + nx * halfThick, y + ny * halfThick, z - w,
      x + nx * halfThick, y + ny * halfThick, z + w,
      x - nx * halfThick, y - ny * halfThick, z + w,
      x - nx * halfThick, y - ny * halfThick, z - w,
    );
    uvs.push(0, u, 1, u, 1, u, 0, u);
  }

  for (let i = 0; i < n - 1; i++) {
    const a = i * 4;
    const b = (i + 1) * 4;
    for (let k = 0; k < 4; k++) {
      const k2 = (k + 1) % 4;
      idx.push(a + k, a + k2, b + k2, a + k, b + k2, b + k);
    }
  }
  idx.push(0, 2, 1, 0, 3, 2);
  const last = (n - 1) * 4;
  idx.push(last, last + 1, last + 2, last, last + 2, last + 3);

  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);
  return geo;
}

// ── Strict Zero-Anachronism Era Engine ──────────────────────────────────────

/**
 * Resolves `year` / `era` options into `{ minYear, maxYear, targetYear }`.
 * When `year` is supplied, `maxYear === year` (hard zero-anachronism ceiling).
 */
export function resolveBookEra(opts = {}) {
  if (typeof opts.year === 'number' && Number.isFinite(opts.year)) {
    const y = Math.round(opts.year);
    return { minYear: y, maxYear: y, targetYear: y };
  }
  if (Array.isArray(opts.era) && opts.era.length === 2) {
    return { minYear: Math.round(opts.era[0]), maxYear: Math.round(opts.era[1]), targetYear: Math.round(opts.era[1]) };
  }
  if (typeof opts.era === 'number' && Number.isFinite(opts.era)) {
    const y = Math.round(opts.era);
    return { minYear: y, maxYear: y, targetYear: y };
  }
  return { minYear: null, maxYear: null, targetYear: null };
}

/**
 * Returns period-authentic styles eligible for `opts` (`year` / `era`), with zero future
 * anachronisms (`eraStart <= maxYear`) and natural historical obsolescence filtering.
 */
export function stylesForYear(opts = {}) {
  const { minYear, maxYear } = resolveBookEra(opts);
  if (maxYear === null) return ARTISAN_BOOK_STYLES.slice();
  const allowHeirlooms = Boolean(opts.allowHeirlooms);
  const list = ARTISAN_BOOK_STYLES.filter((id) => {
    const arch = ARTISAN_BOOK_ARCHIVE[id];
    if (arch.eraStart > maxYear) return false;
    if (arch.eraEnd !== null) {
      const cutoff = arch.eraEnd + (allowHeirlooms ? arch.heirloomYears : 25);
      if (minYear > cutoff) return false;
    }
    return true;
  });
  return list.length ? list : ARTISAN_BOOK_STYLES.filter((id) => ARTISAN_BOOK_ARCHIVE[id].eraStart <= maxYear);
}

function pickWeightedStyle(eligible, maxYear, rng) {
  if (eligible.length === 1) return eligible[0];
  if (maxYear === null) return eligible[Math.floor(rng() * eligible.length)];
  // Weight styles that are actively contemporary at `maxYear` higher than fading heirlooms.
  const weights = eligible.map((id) => {
    const a = ARTISAN_BOOK_ARCHIVE[id];
    if (a.eraEnd === null && maxYear >= 1950 && a.eraStart >= 1925) return 3.2;
    if (a.eraEnd !== null && maxYear > a.eraEnd) return 0.45; // surviving heirloom
    if (maxYear - a.eraStart <= 120) return 2.0; // contemporary period style
    return 1.1;
  });
  const total = weights.reduce((s, w) => s + w, 0);
  let r = rng() * total;
  for (let i = 0; i < eligible.length; i++) {
    r -= weights[i];
    if (r <= 0) return eligible[i];
  }
  return eligible[eligible.length - 1];
}

function pickEraTitle(style, maxYear, rng) {
  const isModern = style === 'modern_cloth' || style === 'dust_jacket';
  const isEarly = style === 'folio_tome' || style === 'medieval_pigskin' || style === 'vellum_gothic';
  const valid = CURATED_TITLES.filter((t) => {
    if (maxYear !== null && t.eraStart > maxYear) return false;
    if (maxYear !== null && t.eraEnd !== null && maxYear > t.eraEnd + 90) return false;
    return true;
  });
  const pool = valid.filter((t) => {
    if (isModern) return t.kind === 'modern' || t.eraStart >= 1815;
    if (isEarly) return t.kind === 'classical';
    return t.kind !== 'modern';
  });
  const chosen = pool.length ? pool : valid.length ? valid : [CURATED_TITLES[0]];
  return chosen[Math.floor(rng() * chosen.length)];
}

function pickEraGrammar(arch, maxYear, rng, requestedGrammar = null) {
  if (requestedGrammar && SPINE_GRAMMARS[requestedGrammar]) {
    const g = SPINE_GRAMMARS[requestedGrammar];
    if (maxYear === null || g.eraStart <= maxYear) return requestedGrammar;
  }
  const allowed = arch.grammars.filter((g) => maxYear === null || SPINE_GRAMMARS[g].eraStart <= maxYear);
  if (allowed.length) return allowed[Math.floor(rng() * allowed.length)];
  // Fallback strictly respecting eraStart <= maxYear.
  if (maxYear !== null && maxYear < 1660) return arch.binding === 'aged_vellum' ? 'limp_vellum_ink' : 'medieval_blind_plain';
  return arch.grammars[0];
}

function pickEraMarbling(maxYear, rng, requested = null) {
  if (requested && MARBLING_STYLES[requested]) {
    if (maxYear === null || MARBLING_STYLES[requested].eraStart <= maxYear) return requested;
  }
  const eligible = Object.keys(MARBLING_STYLES).filter((k) => maxYear === null || MARBLING_STYLES[k].eraStart <= maxYear);
  if (!eligible.length) return 'turkish_stone';
  return eligible[Math.floor(rng() * eligible.length)];
}

function resolveBookSpec(opts = {}) {
  const seedNum = hashSeed(opts.seed ?? 1001, 13);
  const rng = lcg(seedNum);
  const eraInfo = resolveBookEra(opts);
  const eligibleStyles = stylesForYear(opts);

  let style;
  if (opts.style && ARTISAN_BOOK_ARCHIVE[opts.style]) {
    style = opts.style;
  } else {
    style = pickWeightedStyle(eligibleStyles, eraInfo.maxYear, rng);
  }
  const arch = ARTISAN_BOOK_ARCHIVE[style];

  const height = clamp(opts.height ?? lerp(arch.dims.h[0], arch.dims.h[1], rng()), 0.148, 0.34);
  const depth = clamp(opts.depth ?? lerp(arch.dims.d[0], arch.dims.d[1], rng()), 0.11, 0.25);
  const thickness = clamp(opts.thickness ?? lerp(arch.dims.t[0], arch.dims.t[1], rng()), 0.015, 0.072);

  const titleEntry = opts.title
    ? { text: String(opts.title), eraStart: Math.min(arch.eraStart, eraInfo.maxYear ?? arch.eraStart), eraEnd: null }
    : pickEraTitle(style, eraInfo.maxYear, rng);
  const title = titleEntry.text;
  const author = opts.author !== undefined
    ? opts.author
    : AUTHORS_POOL[Math.floor(rng() * AUTHORS_POOL.length)];
  const volume = opts.volume !== undefined
    ? opts.volume
    : (rng() < 0.28 ? ROMAN_NUMERALS[Math.floor(rng() * 6)] : '');

  const grammar = pickEraGrammar(arch, eraInfo.maxYear, rng, opts.grammar);
  const grammarMeta = SPINE_GRAMMARS[grammar];
  const marblingStyle = arch.coverBinding === 'marbled_paper'
    ? pickEraMarbling(eraInfo.maxYear, rng, opts.marblingStyle)
    : null;
  const marblingMeta = marblingStyle ? MARBLING_STYLES[marblingStyle] : null;

  const wear = clamp(
    opts.wear ?? (
      style === 'worn_octavo' ? lerp(0.50, 0.78, rng())
        : style === 'folio_tome' || style === 'medieval_pigskin' ? lerp(0.40, 0.65, rng())
        : style === 'modern_cloth' || style === 'dust_jacket' ? lerp(0.04, 0.16, rng())
        : lerp(0.18, 0.48, rng())
    ),
    0,
    1,
  );
  const aging = clamp(
    opts.aging ?? (
      arch.eraStart <= 1650 ? lerp(0.50, 0.85, rng())
        : arch.eraStart >= 1925 ? lerp(0.05, 0.25, rng())
        : lerp(0.20, 0.58, rng())
    ),
    0,
    1,
  );

  // Pick authentic period color, skiver label(s), ink, cloth grain, and band count.
  let baseColor = opts.color || null;
  let labelColor = opts.labelColor !== undefined ? opts.labelColor : null;
  let secondLabelColor = opts.secondLabelColor !== undefined ? opts.secondLabelColor : null;
  let inkColor = opts.inkColor || '#D4AF62';
  let inkStyle = 'gold';
  let marbledPalette = opts.marbledPalette || null;
  let clothGrain = opts.clothGrain || (arch.clothGrains ? arch.clothGrains[Math.floor(rng() * arch.clothGrains.length)] : 'buckram');
  let leatherFinish = opts.leatherFinish || arch.leatherFinish || 'morocco';

  if (style === 'folio_tome') {
    const fCols = ['#4A2A1D', '#3D2318', '#563222', '#352017'];
    baseColor = baseColor || fCols[Math.floor(rng() * fCols.length)];
    labelColor = null;
    inkStyle = 'blind';
  } else if (style === 'medieval_pigskin') {
    baseColor = baseColor || PIGSKIN_PALETTE[Math.floor(rng() * PIGSKIN_PALETTE.length)];
    labelColor = null;
    inkStyle = 'blind';
  } else if (style === 'vellum_gothic') {
    baseColor = baseColor || VELLUM_PALETTE[Math.floor(rng() * VELLUM_PALETTE.length)];
    labelColor = null;
    inkColor = '#30241B';
    inkStyle = 'ink';
  } else if (style === 'scholar_calf') {
    const p = CALF_PALETTE[Math.floor(rng() * CALF_PALETTE.length)];
    baseColor = baseColor || p.base;
    if (opts.labelColor === undefined) labelColor = grammar === 'scholar_single_skiver' ? p.label : null;
    inkColor = opts.inkColor || p.ink;
    leatherFinish = opts.leatherFinish || (rng() < 0.62 ? 'sprinkled_calf' : 'blind_calf');
  } else if (style === 'seme_french_calf') {
    const p = CALF_PALETTE[Math.floor(rng() * CALF_PALETTE.length)];
    baseColor = baseColor || p.base;
    labelColor = null; // direct gold stamping onto calf (British Library G8907)
    inkColor = opts.inkColor || p.ink;
  } else if (style === 'leather_raised_bands') {
    const p = MOROCCO_PALETTE[Math.floor(rng() * MOROCCO_PALETTE.length)];
    baseColor = baseColor || p.base;
    if (opts.labelColor === undefined) labelColor = rng() < 0.78 ? p.label : null;
    if (opts.secondLabelColor === undefined && grammar === 'gilt_extra_fleur') secondLabelColor = p.label2;
    inkColor = opts.inkColor || p.ink;
  } else if (style === 'half_leather_marbled' || style === 'quarter_leather_marbled') {
    const p = MOROCCO_PALETTE[Math.floor(rng() * MOROCCO_PALETTE.length)];
    baseColor = baseColor || p.base;
    if (opts.labelColor === undefined) labelColor = rng() < 0.58 ? p.label : null;
    inkColor = opts.inkColor || p.ink;
    marbledPalette = marbledPalette || MARBLED_BOARD_PALETTES[Math.floor(rng() * MARBLED_BOARD_PALETTES.length)];
  } else if (style === 'worn_octavo') {
    const oct = [
      { base: '#465048', ink: '#CEAE68', label: null }, // weathered slate-green
      { base: '#5E3828', ink: '#CEAA60', label: '#221E1B' },
      { base: '#4A362C', ink: '#C9A45A', label: null },
      { base: '#383F4B', ink: '#CFC3A8', label: '#5E241E' },
      { base: '#69342C', ink: '#D0AC62', label: null },
    ];
    const p = oct[Math.floor(rng() * oct.length)];
    baseColor = baseColor || p.base;
    if (opts.labelColor === undefined) labelColor = p.label;
    inkColor = opts.inkColor || p.ink;
  } else if (style === 'paper_boards') {
    baseColor = baseColor || PAPER_BOARD_PALETTE[Math.floor(rng() * PAPER_BOARD_PALETTE.length)];
    labelColor = null;
    inkColor = '#28221D';
    inkStyle = 'ink';
  } else if (style === 'victorian_cloth') {
    const p = VICTORIAN_CLOTH_PALETTE[Math.floor(rng() * VICTORIAN_CLOTH_PALETTE.length)];
    baseColor = baseColor || p.base;
    labelColor = null;
    inkColor = opts.inkColor || p.ink;
  } else if (style === 'buckram_cloth') {
    const p = BUCKRAM_PALETTE[Math.floor(rng() * BUCKRAM_PALETTE.length)];
    baseColor = baseColor || p.base;
    labelColor = null;
    inkColor = opts.inkColor || p.ink;
    inkStyle = p.inkStyle;
  } else {
    // modern_cloth or dust_jacket
    const p = MODERN_PALETTE[Math.floor(rng() * MODERN_PALETTE.length)];
    baseColor = baseColor || p.base;
    labelColor = opts.labelColor ?? p.band;
    inkColor = opts.inkColor || p.accent;
    inkStyle = p.inkStyle;
  }

  // Band count: hollow-back grammars never place raised bands.
  let bands = 0;
  if (opts.bands !== undefined) {
    bands = opts.bands;
  } else if (grammar === 'hollow_gilt_rules' || arch.bands[1] === 0) {
    bands = 0;
  } else {
    bands = arch.bands[0] + Math.floor(rng() * (arch.bands[1] - arch.bands[0] + 1));
  }

  const hasRibbon = opts.ribbon !== undefined
    ? Boolean(opts.ribbon)
    : (style === 'worn_octavo' ? rng() < 0.72 : rng() < 0.12);
  const ribbonColor = opts.ribbonColor || RIBBON_COLORS[Math.floor(rng() * RIBBON_COLORS.length)];
  const endbandPair = ENDBAND_PAIRS[Math.floor(rng() * ENDBAND_PAIRS.length)];

  // Authentic deeper convex spine rounding for leather/vellum vs gentle rounding for cloth/modern!
  const defaultBulge = (arch.binding === 'tooled_leather' || arch.binding === 'aged_vellum')
    ? clamp(thickness * lerp(0.16, 0.22, rng()), 0.0042, 0.0125)
    : clamp(thickness * lerp(0.08, 0.13, rng()), 0.0022, 0.0060);
  const spineBulge = clamp(opts.spineBulge ?? defaultBulge, 0.0020, 0.0135);
  const grooveDepth = arch.frenchGroove ? clamp(thickness * 0.042, 0.0010, 0.0024) : 0.0005;

  return {
    seedNum,
    style,
    arch,
    height,
    depth,
    thickness,
    title,
    titleEraStart: titleEntry.eraStart,
    author,
    volume,
    grammar,
    grammarEraStart: grammarMeta.eraStart,
    marblingStyle,
    marblingEraStart: marblingMeta ? marblingMeta.eraStart : null,
    styleEraStart: arch.eraStart,
    styleEraEnd: arch.eraEnd,
    wear,
    aging,
    baseColor,
    labelColor,
    secondLabelColor,
    inkColor,
    inkStyle,
    marbledPalette,
    binding: arch.binding,
    coverBinding: arch.coverBinding,
    coverStyle: arch.coverStyle,
    leatherFinish,
    clothGrain,
    bands,
    doubleCords: Boolean(arch.doubleCords),
    hasRibbon,
    ribbonColor,
    endbandPair,
    pageEdge: opts.pageEdge || arch.pageEdge || 'natural',
    spineBulge,
    grooveDepth,
  };
}

// ── Book Geometry Assembly ───────────────────────────────────────────────────

function assembleBookMeshes(K, target, name, spec, { showCoverTitle = false, ribbonStyle = 'shelf' } = {}) {
  const {
    style, arch, height: H, depth: D, thickness: T_tot,
    title, author, volume, grammar, wear, aging,
    baseColor, labelColor, secondLabelColor, inkColor, inkStyle, marbledPalette,
    binding, coverBinding, coverStyle, leatherFinish, clothGrain, marblingStyle,
    bands, doubleCords, hasRibbon, ribbonColor, endbandPair, pageEdge,
    spineBulge, grooveDepth, seedNum,
  } = spec;

  const boardT = (style === 'folio_tome' || style === 'medieval_pigskin') ? 0.0054
    : style === 'vellum_gothic' ? 0.0024
    : style === 'worn_octavo' ? 0.0022
    : style === 'paper_boards' ? 0.0024
    : 0.0032;
  // Authentic board squares (overhang beyond textblock at head, tail, and fore-edge).
  const overhang = style === 'vellum_gothic' ? 0.0052
    : (style === 'folio_tome' || style === 'medieval_pigskin') ? 0.0050
    : 0.0038;
  const boardDepth = D - spineBulge;
  const spineShoulderX = D * 0.5 - spineBulge;
  const pageH = Math.max(0.08, H - overhang * 2);
  const pageD = Math.max(0.06, boardDepth - overhang - boardT * 0.6);
  const pageT = Math.max(0.008, T_tot - boardT * 2);

  const registryBinding = binding === 'aged_vellum' ? 'parchment'
    : binding === 'paper_boards' ? 'paper'
    : (binding === 'bookcloth' || binding === 'modern_cloth') ? 'linen'
    : 'leather';

  // Spine PBR material driven by historical grammar & authentic leather/cloth/vellum grain.
  const spineTex = createBookSpineTexture({
    title,
    author,
    volume,
    grammar,
    binding,
    leatherFinish,
    clothGrain,
    marblingStyle: marblingStyle || 'dutch_comb',
    baseColor,
    labelColor,
    secondLabelColor,
    inkColor,
    inkStyle,
    spineWidth: T_tot,
    spineHeight: H,
    bands,
    wear,
    seed: seedNum,
  });
  const spineMat = new T.MeshStandardMaterial({
    name: registryBinding,
    color: '#FFFFFF',
    map: spineTex.map,
    roughnessMap: spineTex.roughnessMap,
    bumpMap: spineTex.bumpMap,
    bumpScale: spineTex.bumpScale,
    roughness: 1.0,
    metalness: inkStyle === 'gold' && SPINE_GRAMMARS[grammar]?.gold ? 0.08 : 0.02,
  });

  // Cover board PBR material.
  const coverTex = createBookCoverTexture({
    title,
    author,
    binding: coverBinding,
    coverStyle,
    leatherFinish,
    clothGrain,
    marblingStyle: marblingStyle || 'dutch_comb',
    baseColor,
    accentColor: inkColor,
    palette: marbledPalette,
    showTitle: showCoverTitle || style === 'modern_cloth' || style === 'dust_jacket',
    showBorder: coverBinding !== 'marbled_paper' && coverBinding !== 'paper_boards',
    wear,
    seed: seedNum + 31,
  });
  const coverMat = new T.MeshStandardMaterial({
    name: coverBinding === 'marbled_paper' || coverBinding === 'paper_boards' ? 'cardboard' : registryBinding,
    color: '#FFFFFF',
    map: coverTex.map,
    roughnessMap: coverTex.roughnessMap,
    bumpMap: coverTex.bumpMap,
    bumpScale: coverTex.bumpScale,
    roughness: 1.0,
    metalness: 0.03,
  });

  // Matching leather/vellum/cloth trim material for raised cords, corners, hinges & yapp lips.
  const trimType = binding === 'aged_vellum' ? 'aged_vellum'
    : binding === 'paper_boards' ? 'paper_boards'
    : (binding === 'bookcloth' || binding === 'modern_cloth') ? 'bookcloth'
    : 'tooled_leather';
  const trimCraft = createTextileCraftTexture(trimType, {
    seed: (seedNum & 0x3f) + 400,
    width: 128,
    height: 128,
    leatherFinish,
    clothGrain,
    color: baseColor,
    wear,
  });
  const trimMat = new T.MeshStandardMaterial({
    name: registryBinding,
    color: '#FFFFFF',
    map: trimCraft.map,
    roughnessMap: trimCraft.roughnessMap,
    bumpMap: trimCraft.bumpMap,
    bumpScale: trimCraft.bumpScale,
    roughness: 1.0,
    metalness: 0.02,
  });

  // Page block with fine leaf striations & historical edge treatment (natural / gilt / sprinkled / marbled).
  const pageCraft = createPageEdgesTexture({ treatment: pageEdge, aging, seed: seedNum });
  const pageMat = new T.MeshStandardMaterial({
    name: 'paper',
    color: '#FFFFFF',
    map: pageCraft.map,
    roughnessMap: pageCraft.roughnessMap,
    bumpMap: pageCraft.bumpMap,
    bumpScale: 0.0016,
    roughness: 1.0,
    metalness: pageCraft.metalness,
  });

  // 1. Convex rounded & backed spine with pinched French grooves & sculpted turned headcaps!
  const spineGeo = buildCurvedSpineGeometry(
    spineShoulderX, H, T_tot, spineBulge, Math.max(0.0024, boardT * 0.88), grooveDepth, 18,
  );
  K.ensureOutward(spineGeo);
  K.solid(K.mesh(target, spineGeo, spineMat)).name = `${name}.spine`;

  // 2. Front (-Z) and back (+Z) cover boards (recessed cleanly when bosses/corners sit flush at ±T/2).
  const boardCenterX = -spineBulge * 0.5;
  const surfaceInset = arch.hasBosses ? 0.0018 : arch.hasCorners ? 0.0005 : 0;
  const effBoardT = Math.max(0.0018, boardT - surfaceInset);
  const frontZ = -T_tot * 0.5 + surfaceInset + effBoardT * 0.5;
  const backZ = T_tot * 0.5 - surfaceInset - effBoardT * 0.5;

  if (style === 'folio_tome' || style === 'medieval_pigskin') {
    const makeBevelBoard = (isFront) => {
      const geo = T.RoundedBoxGeometry
        ? new T.RoundedBoxGeometry(boardDepth, H, effBoardT, 2, 0.0014)
        : buildCoverBoardGeometry(boardDepth, H, effBoardT);
      const pos = geo.attributes.position;
      const uv = geo.attributes.uv;
      for (let i = 0; i < pos.count; i++) {
        const px = pos.getX(i);
        const py = pos.getY(i);
        uv.setXY(
          i,
          isFront ? clamp(0.5 - px / boardDepth, 0, 1) : clamp(0.5 + px / boardDepth, 0, 1),
          clamp(0.5 + py / H, 0, 1),
        );
      }
      uv.needsUpdate = true;
      K.ensureOutward(geo);
      return geo;
    };
    K.solid(K.mesh(target, makeBevelBoard(true), coverMat, boardCenterX, H * 0.5, frontZ)).name = `${name}.boardFront`;
    K.solid(K.mesh(target, makeBevelBoard(false), coverMat, boardCenterX, H * 0.5, backZ)).name = `${name}.boardBack`;
  } else {
    const fGeo = buildCoverBoardGeometry(boardDepth, H, effBoardT);
    K.ensureOutward(fGeo);
    K.solid(K.mesh(target, fGeo, coverMat, boardCenterX, H * 0.5, frontZ)).name = `${name}.boardFront`;
    const bGeo = buildCoverBoardGeometry(boardDepth, H, effBoardT);
    K.ensureOutward(bGeo);
    K.solid(K.mesh(target, bGeo, coverMat, boardCenterX, H * 0.5, backZ)).name = `${name}.boardBack`;
  }

  // 3. Recessed aged/gilt/sprinkled/marbled page block nestled cleanly inside the board squares.
  const pageX = spineShoulderX - boardT * 0.5 - pageD * 0.5 + 0.001;
  K.boxOn(target, pageMat, pageX, overhang, 0, pageD, pageH, pageT).name = `${name}.pages`;

  // 4. Curved two-tone striped woven silk/linen endbands tucked inside the headcap at head & tail!
  if (style !== 'paper_boards') {
    const ebTex = createEndbandTexture({ colorA: endbandPair[0], colorB: endbandPair[1] });
    const ebMat = new T.MeshStandardMaterial({
      name: 'linen',
      color: '#FFFFFF',
      map: ebTex.map,
      roughnessMap: ebTex.roughnessMap,
      bumpMap: ebTex.bumpMap,
      bumpScale: 0.0016,
      roughness: 1.0,
      metalness: 0.02,
    });
    const endR = clamp(overhang * 0.64, 0.0020, 0.0030);
    for (const [ey, lift] of [[overhang - endR * 0.35, 0], [H - overhang + endR * 0.68, 0]]) {
      const ebGeo = buildCurvedEndbandGeometry(spineShoulderX + 0.0004, ey + lift, pageT, spineBulge, endR, 14);
      K.ensureOutward(ebGeo);
      K.solid(K.mesh(target, ebGeo, ebMat)).name = `${name}.endband`;
    }
  }

  // 5. True semicircular 3D raised sewing bands (single or medieval double cords) wrapping into French grooves!
  if (bands > 0) {
    const bandFracs = computeBandPositions(bands);
    const bandH = doubleCords ? 0.0052 : (style === 'medieval_pigskin' ? 0.0068 : 0.0058);
    const bandRise = doubleCords ? 0.0038 : (style === 'medieval_pigskin' ? 0.0038 : 0.0030);
    for (const bf of bandFracs) {
      const cy = (1 - bf) * H; // bf = 0 at top of spine texture -> y = H!
      if (doubleCords) {
        // Authentic medieval double raised cords (Bodleian Opera incunabulum)!
        for (const offset of [-0.0034, 0.0034]) {
          const bGeo = buildRaisedBandGeometry(spineShoulderX, cy + offset, T_tot, spineBulge, grooveDepth, bandH, bandRise, 16);
          K.ensureOutward(bGeo);
          K.solid(K.mesh(target, bGeo, trimMat)).name = `${name}.band`;
        }
      } else {
        const bGeo = buildRaisedBandGeometry(spineShoulderX, cy, T_tot, spineBulge, grooveDepth, bandH, bandRise, 16);
        K.ensureOutward(bGeo);
        K.solid(K.mesh(target, bGeo, trimMat)).name = `${name}.band`;
      }
    }
  }

  // 6. Half-leather / quarter-leather spine hinge wrap & triangular leather corner tips.
  if (style === 'half_leather_marbled' || style === 'quarter_leather_marbled') {
    const hingeW = style === 'half_leather_marbled' ? boardDepth * 0.21 : boardDepth * 0.14;
    const tipThick = boardT;
    for (const sz of [-1, 1]) {
      const z = sz * (T_tot * 0.5 - tipThick * 0.5);
      K.boxOn(target, trimMat, spineShoulderX - hingeW * 0.5, 0, z, hingeW, H, tipThick).name = `${name}.leatherHinge`;
      if (arch.hasCorners) {
        const cornerSize = Math.min(boardDepth, H) * 0.19;
        const foreX = -D * 0.5;
        const topTip = buildCornerTipGeometry(cornerSize, cornerSize, tipThick, 1);
        K.ensureOutward(topTip);
        K.solid(K.mesh(target, topTip, trimMat, foreX, H, z)).name = `${name}.cornerTip`;
        const botTip = buildCornerTipGeometry(cornerSize, cornerSize, tipThick, -1);
        K.ensureOutward(botTip);
        K.solid(K.mesh(target, botTip, trimMat, foreX, 0, z)).name = `${name}.cornerTip`;
      }
    }
  }

  // 7. Limp Renaissance vellum: overhanging fore-edge yapp lip + exposed laced alum-tawed sewing slips!
  if (arch.hasYapp) {
    const yappW = 0.0034;
    const yappFold = Math.min(0.0058, pageT * 0.26);
    const foreX = -D * 0.5 + yappW * 0.5;
    for (const sz of [-1, 1]) {
      const zInner = sz * (T_tot * 0.5 - boardT - yappFold * 0.5 + 0.0005);
      K.boxOn(target, trimMat, foreX, 0.001, zInner, yappW, H - 0.002, yappFold).name = `${name}.yappLip`;
    }
  }
  if (arch.hasSewingSlips) {
    const slipMat = K.mat('#D8CCB0', 0.72, 0.0, { name: 'parchment' });
    const slipFracs = [0.18, 0.40, 0.62, 0.84];
    for (const sf of slipFracs) {
      const sy = sf * H;
      for (const sz of [-1, 1]) {
        // Two tiny laced alum-tawed sewing slip stubs straddling the joint hinge on each board!
        const zSlip = sz * (T_tot * 0.5 - 0.0006);
        K.roundedBox(target, slipMat, spineShoulderX - 0.008, sy, zSlip, 0.011, 0.0036, 0.0012, { radius: 0.0004, segments: 2 }).name = `${name}.sewingSlip`;
      }
    }
  }

  // 8. Medieval brass bosses (4 corners + 1 center boss, Bodleian Opera) & fore-edge brass clasps!
  if (arch.hasBosses || arch.hasClasps) {
    const brassMat = makeMetalPatinaMaterial(K, 'tarnished_brass', { seed: (seedNum & 0x1f) + 610 });
    if (arch.hasBosses) {
      const bossR = 0.0125;
      const bossH = 0.0022;
      for (const sz of [-1, 1]) {
        const zFace = sz * (T_tot * 0.5 - bossH * 0.5);
        const pts = [
          [-D * 0.5 + 0.024, 0.026],
          [-D * 0.5 + 0.024, H - 0.026],
          [spineShoulderX - 0.026, 0.026],
          [spineShoulderX - 0.026, H - 0.026],
          [(spineShoulderX - D * 0.5) * 0.5, H * 0.5], // center boss!
        ];
        for (const [cx, cy] of pts) {
          const boss = K.cyl(target, brassMat, cx, cy, zFace, bossR, bossH, 12, bossR * 0.58);
          boss.rotation.x = sz > 0 ? pi * 0.5 : -pi * 0.5;
          boss.name = `${name}.brassBoss`;
        }
      }
    }
    if (arch.hasClasps) {
      const claspX = -D * 0.5 - 0.0014;
      for (const frac of [0.27, 0.73]) {
        const cy = H * frac;
        K.box(target, brassMat, claspX, cy, 0, 0.0038, 0.015, T_tot - 0.0004).name = `${name}.clasp`;
        for (const sz of [-1, 1]) {
          K.box(target, brassMat, claspX + 0.010, cy, sz * (T_tot * 0.5 - 0.0010), 0.018, 0.013, 0.0020).name = `${name}.claspHinge`;
        }
      }
    }
  }

  // 9. Optional draping silk ribbon bookmark (closed 2-manifold ribbon, never dipping below y = 0).
  if (hasRibbon) {
    const ribMat = K.mat(ribbonColor, 0.52, 0.04, { name: 'silk' });
    const zOffset = ((seedNum % 7) - 3) * 0.0012;
    const pts = ribbonStyle === 'flat'
      ? [
          [pageX - pageD * 0.5 + 0.018, H * 0.42, zOffset],
          [pageX - pageD * 0.5 - 0.004, H * 0.44, zOffset],
          [pageX - pageD * 0.5 - 0.016, H * 0.50, zOffset + 0.003],
          [pageX - pageD * 0.5 - 0.024, H * 0.58, zOffset + 0.006],
        ]
      : [
          [spineShoulderX - 0.018, overhang + 0.022, zOffset],
          [spineShoulderX - 0.002, overhang + 0.004, zOffset],
          [spineShoulderX + spineBulge + 0.006, 0.008, zOffset + 0.002],
          [spineShoulderX + spineBulge + 0.016, 0.0025, zOffset + 0.004],
        ];
    const rGeo = buildRibbonGeometry(pts, 0.0042, 0.00055);
    K.ensureOutward(rGeo);
    const rib = K.solid(K.mesh(target, rGeo, ribMat));
    rib.name = `${name}.ribbon`;
    rib.userData.nxNoCollide = true;
  }

  return { boardT, overhang, pageH, pageD, pageT, spineShoulderX };
}

function buildBookEraRecord(id, spec) {
  return Object.freeze({
    id,
    style: spec.style,
    title: spec.title,
    grammar: spec.grammar,
    marblingStyle: spec.marblingStyle,
    styleEraStart: spec.styleEraStart,
    styleEraEnd: spec.styleEraEnd,
    grammarEraStart: spec.grammarEraStart,
    titleEraStart: spec.titleEraStart,
    marblingEraStart: spec.marblingEraStart,
  });
}

// ── 1. Single Artisan Book ───────────────────────────────────────────────────

/**
 * Builds a single deterministic, watertight 2-manifold book from the 14-archetype
 * historical archive, strictly enforcing `year` / `era` against anachronisms.
 */
export function createArtisanBook(K, parent, opts = {}) {
  const spec = resolveBookSpec(opts);
  const orientation = opts.orientation === 'flat' ? 'flat' : 'upright';
  const name = uid('ArtisanBook', opts.name);
  const g = K.anchor(parent, name);

  if (orientation === 'upright') {
    seat(g, { x: opts.x ?? 0, y: opts.y ?? 0, z: opts.z ?? 0, yaw: (opts.yaw ?? 0) - pi * 0.5 });
    assembleBookMeshes(K, g, name, spec, { showCoverTitle: Boolean(opts.showCoverTitle), ribbonStyle: 'shelf' });
  } else {
    seat(g, { x: opts.x ?? 0, y: opts.y ?? 0, z: opts.z ?? 0, yaw: opts.yaw ?? 0 });
    const body = K.anchor(g, `${name}.flatBody`, 0, spec.thickness * 0.5, 0);
    body.rotation.order = 'YXZ';
    body.rotation.set(pi * 0.5, pi, 0);
    const inner = K.anchor(body, `${name}.centered`, 0, -spec.height * 0.5, 0);
    assembleBookMeshes(K, inner, name, spec, { showCoverTitle: true, ribbonStyle: 'flat' });
  }

  const D = spec.depth;
  const H = spec.height;
  const T_tot = spec.thickness;

  const grip = orientation === 'upright'
    ? gripAnchor(K, g, `${name}.grip`, D * 0.5, H * 0.5, 0, 'book_hold')
    : gripAnchor(K, g, `${name}.grip`, D * 0.5, T_tot * 0.5, 0, 'book_hold');
  const spineAnchor = orientation === 'upright'
    ? K.anchor(g, `${name}.spineAnchor`, D * 0.5, H * 0.5, 0)
    : K.anchor(g, `${name}.spineAnchor`, -D * 0.5, T_tot * 0.5, 0);
  const restAnchor = orientation === 'upright'
    ? K.anchor(g, `${name}.restAnchor`, 0, H, 0)
    : K.anchor(g, `${name}.restAnchor`, 0, T_tot, 0);
  const topAnchor = orientation === 'upright'
    ? K.anchor(g, `${name}.topAnchor`, 0, H, 0)
    : K.anchor(g, `${name}.topAnchor`, 0, T_tot, 0);

  const eraRecord = buildBookEraRecord(name, spec);
  g.userData.nx = { ...(g.userData.nx || {}), bookEra: eraRecord };

  if (!opts._untagged) {
    const variantId = `book.artisan_${spec.style}`;
    const variant = ARTISAN_BOOK_VARIANTS[variantId];
    tagProp(g, {
      id: name,
      key: Boolean(opts.key),
      ...(orientation === 'flat'
        ? { stackTop: { y: T_tot, rect: { minX: -D * 0.5, maxX: D * 0.5, minZ: -H * 0.5, maxZ: H * 0.5 }, kind: 'book' } }
        : {}),
      ...bodySpec(g, variant),
    });

    if (orientation === 'upright') {
      tagAnchors(g, {
        grips: {
          at: [D * 0.5, H * 0.5, 0],
          y: [0, 1, 0],
          z: [1, 0, 0],
          radius: T_tot * 0.5,
          length: H,
          hands: 1,
          role: 'support',
          handPose: 'book_hold',
          name: 'spine',
        },
        rest: {
          at: [0, H, 0],
          y: [0, 1, 0],
          z: [1, 0, 0],
          kind: 'hand',
          width: T_tot,
          depth: D,
          name: 'top',
        },
      });
    } else {
      tagAnchors(g, {
        grips: {
          at: [D * 0.5, T_tot * 0.5, 0],
          y: [0, 0, 1],
          z: [1, 0, 0],
          radius: T_tot * 0.5,
          length: H,
          hands: 1,
          role: 'support',
          handPose: 'book_hold',
          name: 'foreEdge',
        },
        rest: {
          at: [0, T_tot, 0],
          y: [0, 1, 0],
          z: [0, 0, 1],
          kind: 'hand',
          width: D,
          depth: H,
          name: 'top',
        },
      });
    }
  }

  return expose(
    g,
    {},
    { grip, spine: spineAnchor, rest: restAnchor, top: topAnchor },
    {
      style: spec.style,
      title: spec.title,
      author: spec.author,
      volume: spec.volume,
      grammar: spec.grammar,
      marblingStyle: spec.marblingStyle,
      eraStart: spec.styleEraStart,
      eraEnd: spec.styleEraEnd,
      titleEraStart: spec.titleEraStart,
      grammarEraStart: spec.grammarEraStart,
      marblingEraStart: spec.marblingEraStart,
      height: H,
      depth: D,
      thickness: T_tot,
      orientation,
      color: spec.baseColor,
      labelColor: spec.labelColor,
      bands: spec.bands,
      hasRibbon: spec.hasRibbon,
    },
  );
}

// ── 2. Varied Shelf Book Row (Zero-Overlap, Zero-Anachronism Packing) ────────

export function createVariedBookRow(K, parent, opts = {}) {
  const {
    width = 0.90,
    maxHeight = 0.34,
    maxDepth = 0.25,
    seed = 1001,
    year = null,
    era = null,
    allowHeirlooms = false,
    disorder = 0.38,
    fillRatio = 0.90,
    includeStacks = true,
    includeBookmarks = true,
    name: optName,
  } = opts;

  const name = uid('VariedBookRow', optName);
  const g = seat(K.anchor(parent, name), opts);
  const rng = lcg(hashSeed(seed, 211));
  const clampedDisorder = clamp(disorder, 0, 1);
  const targetFill = clamp(fillRatio, 0.35, 0.99);
  const eraOpts = { year, era, allowHeirlooms };
  const eraInfo = resolveBookEra(eraOpts);
  const allowedStyles = stylesForYear(eraOpts);

  const safeMaxH = Math.max(0.165, maxHeight - 0.006);
  const safeMaxD = Math.max(0.125, maxDepth - 0.008);
  const shelfMinX = -width * 0.5;
  const shelfMaxX = width * 0.5;
  const fillLimitX = shelfMinX + width * targetFill;
  const GAP = 0.0014;
  const zJitterMax = 0.014 * (0.35 + 0.65 * clampedDisorder);

  const placements = [];
  const booksMeta = [];
  let cursorX = shelfMinX + 0.003;
  let lastVertical = null;
  let hasHorizontalStack = false;
  let seriesCount = 0;
  let bookIdx = 0;

  function sampleDims(style) {
    const a = ARTISAN_BOOK_ARCHIVE[style];
    return {
      height: clamp(lerp(a.dims.h[0], a.dims.h[1], rng()), 0.155, safeMaxH),
      depth: clamp(lerp(a.dims.d[0], a.dims.d[1], rng()), 0.115, safeMaxD),
      thickness: clamp(lerp(a.dims.t[0], a.dims.t[1], rng()), 0.016, 0.068),
    };
  }

  function zForDepth(d) {
    const nominalFront = safeMaxD * 0.5 - 0.014;
    const jitter = (rng() * 2 - 1) * zJitterMax;
    const spineZ = clamp(nominalFront + jitter, -safeMaxD * 0.5 + d, safeMaxD * 0.5);
    return spineZ - d * 0.5;
  }

  while (cursorX < fillLimitX - 0.028) {
    const remaining = fillLimitX - cursorX;
    const totalRemaining = shelfMaxX - cursorX - 0.004;

    // 1. Tucked horizontal mini-stack (2–3 flat books).
    if (
      includeStacks
      && !hasHorizontalStack
      && placements.length >= 3
      && remaining >= 0.21
      && rng() < (0.24 + 0.22 * clampedDisorder)
    ) {
      const stackSpan = Math.min(0.215, remaining - 0.03, safeMaxH);
      const stackCount = rng() < 0.55 ? 3 : 2;
      let sy = 0;
      let maxFlatW = 0;
      const stackEntries = [];
      let prevW = stackSpan;
      let prevD = Math.min(0.168, safeMaxD - 0.008);

      for (let si = 0; si < stackCount; si++) {
        const sStyle = pickWeightedStyle(allowedStyles, eraInfo.maxYear, rng);
        const flatW = clamp(prevW - si * lerp(0.006, 0.014, rng()), 0.155, prevW);
        const flatD = clamp(prevD - si * lerp(0.004, 0.010, rng()), 0.115, prevD);
        const flatT = clamp(lerp(0.022, 0.038, rng()), 0.018, 0.044);
        if (sy + flatT > safeMaxH - 0.02) break;
        stackEntries.push({ style: sStyle, height: flatW, depth: flatD, thickness: flatT, y: sy });
        sy += flatT;
        maxFlatW = Math.max(maxFlatW, flatW);
        prevW = flatW;
        prevD = flatD;
      }

      if (stackEntries.length >= 2 && cursorX + maxFlatW + GAP <= shelfMaxX - 0.004) {
        const cx = cursorX + maxFlatW * 0.5;
        const cz = zForDepth(stackEntries[0].depth);
        for (let si = 0; si < stackEntries.length; si++) {
          const e = stackEntries[si];
          const subYaw = pi * 0.5 + (rng() - 0.5) * 0.06 * clampedDisorder;
          const b = createArtisanBook(K, g, {
            _untagged: true,
            name: `${name}.flat.${bookIdx++}`,
            orientation: 'flat',
            style: e.style,
            height: e.height,
            depth: e.depth,
            thickness: e.thickness,
            ...eraOpts,
            ribbon: false,
            seed: hashSeed(seed, 500 + bookIdx * 17),
            x: cx,
            y: e.y,
            z: cz,
            yaw: subYaw,
          });
          booksMeta.push(b.userData.info);
        }
        placements.push({ kind: 'horizontal_stack', minX: cursorX, maxX: cursorX + maxFlatW, minY: 0, maxY: sy, count: stackEntries.length });
        cursorX += maxFlatW + GAP + 0.003;
        lastVertical = null;
        hasHorizontalStack = true;
        continue;
      }
    }

    // 2. Multi-volume matching series (2–3 consecutive Roman numerals I, II, III).
    if (seriesCount < 2 && remaining >= 0.12 && rng() < 0.22) {
      const volCount = remaining >= 0.17 && rng() < 0.55 ? 3 : 2;
      const seriesPool = allowedStyles.filter((s) => s !== 'paper_boards' && s !== 'dust_jacket');
      const seriesStyle = pickWeightedStyle(seriesPool.length ? seriesPool : allowedStyles, eraInfo.maxYear, rng);
      const dims = sampleDims(seriesStyle);
      const volT = clamp(dims.thickness, 0.026, 0.044);
      const totalSeriesW = volCount * (volT + GAP);
      if (cursorX + totalSeriesW <= fillLimitX) {
        const seriesSeed = hashSeed(seed, 800 + bookIdx * 23);
        const seriesRng = lcg(seriesSeed);
        const sharedTitleObj = pickEraTitle(seriesStyle, eraInfo.maxYear, seriesRng);
        const sharedAuthor = AUTHORS_POOL[Math.floor(seriesRng() * AUTHORS_POOL.length)];
        const arch = ARTISAN_BOOK_ARCHIVE[seriesStyle];
        const sharedGrammar = pickEraGrammar(arch, eraInfo.maxYear, seriesRng);
        const sharedSpec = resolveBookSpec({ style: seriesStyle, grammar: sharedGrammar, seed: seriesSeed, ...eraOpts });
        const sharedZ = zForDepth(dims.depth);

        for (let vi = 0; vi < volCount; vi++) {
          const cx = cursorX + volT * 0.5;
          const b = createArtisanBook(K, g, {
            _untagged: true,
            name: `${name}.series.${bookIdx++}`,
            style: seriesStyle,
            grammar: sharedGrammar,
            title: sharedTitleObj.text,
            author: sharedAuthor,
            volume: ROMAN_NUMERALS[vi],
            color: sharedSpec.baseColor,
            labelColor: sharedSpec.labelColor,
            secondLabelColor: sharedSpec.secondLabelColor,
            inkColor: sharedSpec.inkColor,
            marblingStyle: sharedSpec.marblingStyle,
            marbledPalette: sharedSpec.marbledPalette,
            height: clamp(dims.height + (rng() - 0.5) * 0.0014, 0.155, safeMaxH),
            depth: dims.depth,
            thickness: volT,
            ...eraOpts,
            ribbon: false,
            seed: seriesSeed + vi * 7,
            x: cx,
            y: 0,
            z: sharedZ + (rng() - 0.5) * 0.0025,
          });
          // Preserve exact titleEraStart on series items.
          b.userData.nx.bookEra = Object.freeze({ ...b.userData.nx.bookEra, titleEraStart: sharedTitleObj.eraStart });
          b.userData.info.titleEraStart = sharedTitleObj.eraStart;
          booksMeta.push(b.userData.info);
          placements.push({ kind: 'series', minX: cursorX, maxX: cursorX + volT, minY: 0, maxY: dims.height });
          lastVertical = { rightX: cursorX + volT, height: dims.height };
          cursorX += volT + GAP;
        }
        seriesCount++;
        continue;
      }
    }

    // 3. Trig-exact leaning end-book touching neighbor & shelf with ZERO overlap or float!
    const roomLeft = shelfMaxX - cursorX - 0.005;
    if (lastVertical && clampedDisorder >= 0.15 && cursorX >= fillLimitX - 0.11 && roomLeft >= 0.065) {
      const leanStyle = pickWeightedStyle(allowedStyles, eraInfo.maxYear, rng);
      const rawDims = sampleDims(leanStyle);
      const leanH = clamp(Math.min(rawDims.height, lastVertical.height - 0.006), 0.155, safeMaxH - 0.008);
      const leanT = clamp(rawDims.thickness, 0.018, 0.036);
      const maxAngle = Math.min(0.28, 0.10 + 0.18 * clampedDisorder);
      let theta = lerp(0.11, maxAngle, rng());
      while (theta > 0.07 && (leanH * sin(theta) + leanT * cos(theta) + GAP > roomLeft || leanT * sin(theta) + leanH * cos(theta) > safeMaxH)) {
        theta -= 0.02;
      }
      const spanX = leanH * sin(theta) + leanT * cos(theta);
      const spanY = leanT * sin(theta) + leanH * cos(theta);
      if (theta >= 0.07 && spanX + GAP <= roomLeft && spanY <= safeMaxH) {
        const xPivot = lastVertical.rightX + GAP + leanH * sin(theta);
        const zCenter = zForDepth(rawDims.depth);
        const pivot = K.anchor(g, `${name}.leanPivot.${bookIdx}`, xPivot, 0, zCenter);
        pivot.rotation.z = theta;
        const b = createArtisanBook(K, pivot, {
          _untagged: true,
          name: `${name}.lean.${bookIdx++}`,
          style: leanStyle,
          height: leanH,
          depth: rawDims.depth,
          thickness: leanT,
          ...eraOpts,
          ribbon: false,
          seed: hashSeed(seed, 1200 + bookIdx * 31),
          x: leanT * 0.5,
          y: 0,
          z: 0,
        });
        booksMeta.push(b.userData.info);
        placements.push({ kind: 'leaning', minX: lastVertical.rightX + GAP, maxX: xPivot + leanT * cos(theta), minY: 0, maxY: spanY, angleRad: theta });
        cursorX = xPivot + leanT * cos(theta) + GAP;
        break;
      }
    }

    // 4. Standard upright varied volume.
    const style = pickWeightedStyle(allowedStyles, eraInfo.maxYear, rng);
    const dims = sampleDims(style);
    if (cursorX + dims.thickness > Math.min(fillLimitX, shelfMaxX - 0.004)) {
      if (totalRemaining >= 0.018 && cursorX + 0.018 <= fillLimitX) {
        dims.thickness = Math.min(dims.thickness, fillLimitX - cursorX - GAP);
      } else {
        break;
      }
    }
    if (dims.thickness < 0.016) break;

    const cx = cursorX + dims.thickness * 0.5;
    const cz = zForDepth(dims.depth);
    const giveRibbon = includeBookmarks && (style === 'worn_octavo' ? rng() < 0.45 : rng() < 0.07);
    const b = createArtisanBook(K, g, {
      _untagged: true,
      name: `${name}.vol.${bookIdx++}`,
      style,
      height: dims.height,
      depth: dims.depth,
      thickness: dims.thickness,
      ...eraOpts,
      ribbon: giveRibbon,
      seed: hashSeed(seed, 2000 + bookIdx * 43),
      x: cx,
      y: 0,
      z: cz,
    });
    booksMeta.push(b.userData.info);
    placements.push({ kind: 'upright', minX: cursorX, maxX: cursorX + dims.thickness, minY: 0, maxY: dims.height });
    lastVertical = { rightX: cursorX + dims.thickness, height: dims.height };
    cursorX += dims.thickness + GAP;
  }

  if (booksMeta.length === 0) {
    const b = createArtisanBook(K, g, {
      _untagged: true,
      name: `${name}.vol.0`,
      style: allowedStyles[0],
      height: clamp(0.22, 0.155, safeMaxH),
      depth: clamp(0.15, 0.115, safeMaxD),
      thickness: Math.min(0.032, width - 0.006),
      ...eraOpts,
      seed: hashSeed(seed, 3001),
      x: 0,
      y: 0,
      z: 0,
    });
    booksMeta.push(b.userData.info);
    placements.push({ kind: 'upright', minX: -0.016, maxX: 0.016, minY: 0, maxY: 0.22 });
  }

  tagProp(g, {
    id: name,
    shelfRow: opts.shelfRow || null,
    ...bodySpec(g, ARTISAN_BOOK_VARIANTS['book.artisan_row']),
  });

  return expose(
    g,
    {},
    {
      left: K.anchor(g, `${name}.left`, shelfMinX, 0, 0),
      right: K.anchor(g, `${name}.right`, shelfMaxX, 0, 0),
    },
    {
      width,
      usedWidth: cursorX - shelfMinX,
      maxHeight,
      maxDepth,
      year: eraInfo.targetYear,
      bookCount: booksMeta.length,
      placements,
      books: booksMeta,
    },
  );
}

// ── 3. Varied Desk Book Stack ────────────────────────────────────────────────

function buildTopOpenSpread(K, parent, name, D, H, seed) {
  const matCover = new T.MeshStandardMaterial({ name: 'leather', color: '#4E241E', roughness: 0.52, metalness: 0.02 });
  const pageCraft = createPageEdgesTexture({ treatment: 'natural', aging: 0.35, seed });
  const matPage = new T.MeshStandardMaterial({ name: 'paper', color: '#FFFFFF', map: pageCraft.map, roughnessMap: pageCraft.roughnessMap, bumpMap: pageCraft.bumpMap, bumpScale: 0.0014, roughness: 1.0, metalness: 0.0 });
  const spreadW = D * 1.85;
  const boardT = 0.003;
  const pageT = 0.009;
  K.boxOn(parent, matCover, 0, 0, 0, spreadW, boardT, H).name = `${name}.openCover`;
  K.boxOn(parent, matPage, -spreadW * 0.24, boardT, 0, spreadW * 0.45, pageT, H - 0.008).name = `${name}.openPageL`;
  K.boxOn(parent, matPage, spreadW * 0.24, boardT, 0, spreadW * 0.45, pageT, H - 0.008).name = `${name}.openPageR`;
  K.boxOn(parent, matPage, 0, boardT, 0, spreadW * 0.06, pageT * 0.55, H - 0.008).name = `${name}.openGutter`;
  return { totalH: boardT + pageT, topW: spreadW, topD: H };
}

export function createVariedBookStack(K, parent, opts = {}) {
  const {
    count = 4,
    seed = 2001,
    year = null,
    era = null,
    allowHeirlooms = false,
    topOpen = false,
    ribbon = true,
    name: optName,
  } = opts;

  const n = clamp(Math.round(count), 1, 7);
  const name = uid('VariedBookStack', optName);
  const g = seat(K.anchor(parent, name), opts);
  const rng = lcg(hashSeed(seed, 313));
  const eraOpts = { year, era, allowHeirlooms };
  const eraInfo = resolveBookEra(eraOpts);
  const allowed = stylesForYear(eraOpts);

  let prevH = lerp(0.255, 0.305, rng());
  let prevD = lerp(0.180, 0.220, rng());
  let y = 0;
  let topInfo = null;
  const booksMeta = [];

  for (let i = 0; i < n; i++) {
    const frac = n > 1 ? i / (n - 1) : 0;
    let style;
    if (i === 0 && allowed.includes('leather_raised_bands') && rng() < 0.55) {
      style = 'leather_raised_bands';
    } else if (i === n - 1 && allowed.includes('worn_octavo') && rng() < 0.45) {
      style = 'worn_octavo';
    } else {
      style = pickWeightedStyle(allowed, eraInfo.maxYear, rng);
    }

    const bH = i === 0 ? prevH : clamp(prevH * lerp(0.84, 0.96, rng()), 0.158, prevH);
    const bD = i === 0 ? prevD : clamp(prevD * lerp(0.85, 0.96, rng()), 0.118, prevD);
    const bT = clamp(lerp(0.044, 0.022, frac) + (rng() - 0.5) * 0.008, 0.018, 0.056);

    const ox = i === 0 ? 0 : (rng() - 0.5) * Math.min(0.014, (prevH - bH) * 0.5 + 0.004);
    const oz = i === 0 ? 0 : (rng() - 0.5) * Math.min(0.012, (prevD - bD) * 0.5 + 0.004);
    const yaw = pi * 0.5 + (rng() - 0.5) * (i === 0 ? 0.12 : 0.26);

    const b = createArtisanBook(K, g, {
      _untagged: true,
      name: `${name}.book.${i}`,
      orientation: 'flat',
      style,
      height: bH,
      depth: bD,
      thickness: bT,
      ...eraOpts,
      ribbon: ribbon && i === n - 1 && !topOpen,
      showCoverTitle: true,
      seed: hashSeed(seed, 4100 + i * 29),
      x: ox,
      y,
      z: oz,
      yaw,
    });

    booksMeta.push({ ...b.userData.info, baseY: y, topY: y + bT, x: ox, z: oz, yaw });
    topInfo = { x: ox, z: oz, w: bH, d: bD, y: y + bT, yaw };
    y += bT;
    prevH = bH;
    prevD = bD;
  }

  if (topOpen) {
    const openAnchor = K.anchor(g, `${name}.topOpen`, topInfo.x, y, topInfo.z);
    openAnchor.rotation.y = (rng() - 0.5) * 0.14;
    const openSpec = buildTopOpenSpread(K, openAnchor, name, Math.min(0.135, topInfo.d * 0.72), Math.min(0.195, topInfo.w * 0.85), hashSeed(seed, 4999));
    y += openSpec.totalH;
    topInfo = { x: topInfo.x, z: topInfo.z, w: openSpec.topW, d: openSpec.topD, y, yaw: openAnchor.rotation.y };
  }

  const surfHalfW = topInfo.w * 0.44;
  const surfHalfD = topInfo.d * 0.44;
  const surface = tagSurface(g, {
    id: `${name}.top`,
    type: 'pedestal',
    topY: y,
    rect: { minX: topInfo.x - surfHalfW, maxX: topInfo.x + surfHalfW, minZ: topInfo.z - surfHalfD, maxZ: topInfo.z + surfHalfD },
    edges: { minX: 'free', maxX: 'free', minZ: 'free', maxZ: 'free' },
  });

  const baseBook = booksMeta[0];
  const topAnchor = K.anchor(g, `${name}.top`, topInfo.x, y, topInfo.z);
  const restAnchor = K.anchor(g, `${name}.rest`, topInfo.x, y, topInfo.z);
  const spineAnchor = K.anchor(g, `${name}.spine`, 0, y * 0.5, baseBook.depth * 0.5);
  const grip = gripAnchor(K, g, `${name}.grip`, 0, y * 0.5, baseBook.depth * 0.5, 'book_hold');

  tagProp(g, {
    id: name,
    key: Boolean(opts.key),
    stackTop: {
      y,
      rect: { minX: topInfo.x - surfHalfW, maxX: topInfo.x + surfHalfW, minZ: topInfo.z - surfHalfD, maxZ: topInfo.z + surfHalfD },
      kind: 'book',
    },
    ...bodySpec(g, ARTISAN_BOOK_VARIANTS['book.artisan_stack']),
  });

  tagAnchors(g, {
    grips: {
      at: [0, baseBook.thickness * 0.5, baseBook.depth * 0.5],
      y: [1, 0, 0],
      z: [0, 0, 1],
      radius: Math.max(0.012, baseBook.thickness * 0.5),
      length: baseBook.height,
      hands: 1,
      role: 'support',
      handPose: 'book_hold',
      name: 'base',
    },
    rest: {
      at: [topInfo.x, y, topInfo.z],
      y: [0, 1, 0],
      z: [0, 0, 1],
      kind: 'hand',
      width: topInfo.w * 0.85,
      depth: topInfo.d * 0.85,
      name: 'top',
    },
  });

  return expose(
    g,
    {},
    { grip, spine: spineAnchor, rest: restAnchor, top: topAnchor },
    {
      height: y,
      count: booksMeta.length,
      topOpen: Boolean(topOpen),
      year: eraInfo.targetYear,
      surfaceId: surface.id,
      books: booksMeta,
    },
  );
}

// ── 4. Zero-Anachronism Era Audit Gate (`auditBooksEra`) ────────────────────

/**
 * Audits every artisan book under `root` (standalone, in rows, or in stacks)
 * against a target historical `year`, flagging any future binding style,
 * spine decoration grammar, marbling style, or title as a hard `BOOK_ANACHRONISM`.
 */
export function auditBooksEra(root, year, opts = {}) {
  if (typeof year !== 'number' || !Number.isFinite(year)) {
    throw new RangeError(`auditBooksEra: year must be a finite number (got ${year})`);
  }
  const violations = [];
  let checked = 0;

  root.traverseVisible((obj) => {
    const rec = obj.userData?.nx?.bookEra;
    if (!rec) return;
    checked++;
    if (rec.styleEraStart > year) {
      violations.push({
        code: 'BOOK_ANACHRONISM',
        subcode: 'STYLE_FUTURE',
        severity: 'hard',
        ids: [rec.id],
        measured: rec.styleEraStart,
        required: `<= ${year}`,
        message: `${rec.id} uses binding style "${rec.style}" (from ${rec.styleEraStart}) in a ${year} scene`,
      });
    }
    if (rec.grammarEraStart > year) {
      violations.push({
        code: 'BOOK_ANACHRONISM',
        subcode: 'GRAMMAR_FUTURE',
        severity: 'hard',
        ids: [rec.id],
        measured: rec.grammarEraStart,
        required: `<= ${year}`,
        message: `${rec.id} uses spine grammar "${rec.grammar}" (from ${rec.grammarEraStart}) in a ${year} scene`,
      });
    }
    if (rec.titleEraStart > year) {
      violations.push({
        code: 'BOOK_ANACHRONISM',
        subcode: 'TITLE_FUTURE',
        severity: 'hard',
        ids: [rec.id],
        measured: rec.titleEraStart,
        required: `<= ${year}`,
        message: `${rec.id} uses title "${rec.title}" (from ${rec.titleEraStart}) in a ${year} scene`,
      });
    }
    if (rec.marblingStyle && rec.marblingEraStart > year) {
      violations.push({
        code: 'BOOK_ANACHRONISM',
        subcode: 'MARBLING_FUTURE',
        severity: 'hard',
        ids: [rec.id],
        measured: rec.marblingEraStart,
        required: `<= ${year}`,
        message: `${rec.id} uses marbling "${rec.marblingStyle}" (from ${rec.marblingEraStart}) in a ${year} scene`,
      });
    }
    if (opts.strictActive && rec.styleEraEnd !== null) {
      const arch = ARTISAN_BOOK_ARCHIVE[rec.style];
      const slack = opts.heirloomSlack ?? arch?.heirloomYears ?? 60;
      if (year > rec.styleEraEnd + slack) {
        violations.push({
          code: 'BOOK_ANACHRONISM',
          subcode: 'STYLE_OBSOLETE',
          severity: 'hard',
          ids: [rec.id],
          measured: rec.styleEraEnd,
          required: `>= ${year - slack}`,
          message: `${rec.id} uses obsolete binding style "${rec.style}" (ended ${rec.styleEraEnd}) in a ${year} scene`,
        });
      }
    }
  });

  const counts = {};
  for (const v of violations) counts[v.code] = (counts[v.code] || 0) + 1;
  return {
    ok: violations.length === 0,
    year,
    checked,
    violations,
    counts,
    stats: { checked, year },
  };
}

export const ARTISAN_BOOK_CATALOG = Object.freeze({
  createArtisanBook,
  createVariedBookRow,
  createVariedBookStack,
});
