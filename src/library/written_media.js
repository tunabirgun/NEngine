/**
 * NEngine Written Media Catalog (1:1 Metres)
 *
 *   createCodex          sewn and glued books, from a monumental parchment codex to a paperback
 *   createCoilNotebook   wire-bound notebook that folds back on itself
 *   createSheaf          legal pad (sheets flip over the top) and loose manuscript sheets
 *   createScroll         papyrus and parchment rolls whose sheet length is conserved
 *   createNewspaper      broadsheet with a cross fold and a spine fold
 *   createInscribedClay, createWaxTablets, createIndexCardBox
 *
 * The reader sits toward +Z. Book state is physical and pure:
 *
 *   setOpen(angle)         angle between the covers, 0 shut, pi lying flat; `info.maxOpen` limits it
 *   setReading(leaf)       12.4 means twelve leaves turned and the thirteenth 40% over
 *   setPageTurn(u)         progress of the leaf now turning, on the conical page-turn model
 *   setHeld(u)             0 lying on its back cover, 1 held open about its spine
 *
 * `page` hangs on the right-hand page, `anchors.pageLeft` on the other, both with +X toward the
 * right, +Y out of the paper and +Z toward the foot. `getLeafCornerWorld(u)` is the corner a
 * finger follows. Mass follows from leaves, page size and grammage (`info.paper`).
 */

import * as T from '../core/three.js';
import { refreshPropGeometry, tagProp } from '../validation/spatial_tags.js';
import { clamp, hash01, lerp } from '../core/math.js';
import { expose, seat, uid } from './common.js';
import { bodySpec } from './bodies.js';
import { tagAnchors } from './anchors.js';
import { defineVariants, densityOf } from './physical.js';
import { createCurvedSlab, createLeaf, createQuadLayer, createSection, leafCurl, loft, recomputeNormals, setBar, setTone } from './media_forms.js';

const PI = Math.PI;
const HALF = PI / 2;
const smooth = (u) => { const t = clamp(u, 0, 1); return t * t * (3 - 2 * t); };

function stock(K) {
  const { m, palette: P } = K;
  const named = (name, color, rough, metal = 0, extra = {}) => K.mat(color, rough, metal, { name, ...extra });
  return {
    ...m,
    calf: named('bookCalf', '#5A3B26', 0.55),
    calfDark: named('bookCalfDark', '#33221A', 0.5),
    vellum: named('bookVellum', '#B7A582', 0.62),
    tooling: named('bookTooling', '#22150E', 0.6),
    clothBlue: named('bookCloth', K.blend(P.blueShade, P.coal, 0.45), 0.86),
    clothRed: named('bookClothRed', '#6B3A2E', 0.84),
    wrapper: named('bookWrapper', K.blend('#B98A54', P.coal, 0.25), 0.6),
    wrapperPale: named('bookWrapperPale', '#A9A08D', 0.6),
    parchment: named('leafParchment', '#CDBD98', 0.78),
    rag: named('leafRag', '#CDC1A6', 0.86),
    white: named('leafWhite', '#D3CDBF', 0.86),
    cream: named('leafCream', '#CFC3AA', 0.86),
    canary: named('leafCanary', '#D2BE7C', 0.86),
    newsprint: named('leafNews', '#B5AFA2', 0.92),
    papyrus: named('leafPapyrus', '#B79A66', 0.9),
    tape: named('padTape', K.blend(P.coal, '#5B2A22', 0.7), 0.7),
    waxBlack: named('tabletWax', '#1D1916', 0.42),
  };
}

const overlay = (color) => new T.MeshStandardMaterial({ color, vertexColors: true, roughness: 0.9, metalness: 0, name: 'pageInk', side: T.DoubleSide });

function pick(table, variant, fn) {
  const id = variant.includes('.') ? variant : `book.${variant}`;
  if (!Object.prototype.hasOwnProperty.call(table, id)) throw new RangeError(`${fn}: unknown variant "${variant}" (expected one of: ${Object.keys(table).join(', ')})`);
  return id;
}

// ── Page layouts ─────────────────────────────────────────────────────────────

/**
 * Calls `bar(x0, x1, z, height, tone)` for each word or rule of a page `width` by `height`, with x from
 * the gutter and z from the head. `side` is +1 for a right-hand page. Tones: 0 ink, 1 accent, 2 rule.
 */
function layoutPage(print, page, side, width, height, bar) {
  if (!print) return;
  const { lines, columns = 1, inner = 0.12, outer = 0.17, head = 0.11, foot = 0.17, weight = 0.42, opener = 0, accent = false } = print;
  const top = head * height, pitch = (height * (1 - head - foot)) / lines;
  const left = (side > 0 ? inner : outer) * width, right = width - (side > 0 ? outer : inner) * width;
  // Bars are placed left to right on the page; the left-hand page is measured back from the gutter.
  const place = (a, b, z, h, tone) => (side > 0 ? bar(a, b, z, h, tone) : bar(width - b, width - a, z, h, tone));
  if (print.ruled) {
    for (let i = 0; i < lines; i++) place(left * 0.3, width - left * 0.12, top + (i + 1) * pitch, 0.00035, 2);
    if (accent) place(left, left + 0.0004, height * 0.02 + (height * 0.96) / 2, height * 0.96, 1);
    return;
  }
  const gap = 0.055 * width;
  const col = (right - left - gap * (columns - 1)) / columns;
  for (let c = 0; c < columns; c++) {
    const x0 = left + c * (col + gap);
    const start = opener && page % opener === 1 && c === 0 ? Math.floor(lines * 0.28) : 0;
    for (let i = start; i < lines; i++) {
      const key = page * 97 + c * 41 + i;
      const last = hash01('para', key) > 0.86 && !print.solid;
      const end = last ? 0.3 + 0.5 * hash01('end', key) : print.solid ? 1 : 0.975 + 0.025 * hash01('ragged', key);
      const cap = print.initial && i - start < 3 && page % 2 === 0 && c === 0 ? (3 * pitch) / col : 0;
      let at = cap;
      for (let k = 0; at < end - 0.02; k++) {
        const len = Math.min(end - at, 0.07 + 0.13 * hash01('w', key * 13 + k));
        place(x0 + at * col, x0 + (at + len) * col, top + (i + 0.5) * pitch, pitch * weight, accent && i === start && k < 2 ? 1 : 0);
        at += len + (print.solid ? 0.018 : 0.026);
      }
    }
    if (print.initial && page % 2 === 0 && c === 0) place(x0, x0 + 2.6 * pitch, top + (start + 1.45) * pitch, 2.5 * pitch, 1);
  }
}

const BARS = 640;

/** Bars of one laid-out page, `[x0, x1, z, height, tone]` each; laid out again only for a new page. */
function pageLayout(print, side, width, height) {
  const bars = new Float64Array(BARS * 5);
  const out = { bars, count: 0, page: NaN };
  const add = (x0, x1, z, h, tone) => {
    if (out.count >= BARS) return;
    const o = out.count++ * 5;
    bars[o] = x0; bars[o + 1] = x1; bars[o + 2] = z; bars[o + 3] = h; bars[o + 4] = tone;
  };
  out.show = (page) => {
    if (out.page === page) return;
    out.page = page;
    out.count = 0;
    if (page >= 0) layoutPage(print, page, side, width, height, add);
  };
  return out;
}

// ── Codex ────────────────────────────────────────────────────────────────────

const PARCHMENT_D = 7.6e-3;
const RAG_D = 5e-4;
const BOOK_D = 2.2e-4;

/**
 * `leaf` width and height, leaf count, grammage (kg/m^2), caliper (m) and bending stiffness across
 * the turn (N m); `board` thickness, overhang and material; `maxOpen` where the spine stops giving.
 */
const CODICES = {
  'book.monumental_codex_700': {
    leaf: [0.325, 0.478], leaves: 1030, grammage: 0.189, caliper: 1.515e-4, stiffness: PARCHMENT_D, page: 'parchment',
    board: { t: 0.012, over: 0.006, kg: 'oak', skin: 'calf' }, bands: 5, round: 0.004, foreCurve: 0.0024, maxOpen: 2.75, frame: 2, clasps: true,
    print: { lines: 22, columns: 2, inner: 0.1, outer: 0.16, foot: 0.2, weight: 0.4, solid: true },
  },
  'book.book_of_hours_1410': {
    leaf: [0.15, 0.21], leaves: 180, grammage: 0.17, caliper: 1.5e-4, stiffness: PARCHMENT_D * 0.5, page: 'parchment',
    board: { t: 0.005, over: 0.003, kg: 'oak', skin: 'clothRed' }, bands: 4, round: 0.003, foreCurve: 0.0014, maxOpen: 2.9, clasps: true, frame: 1, spine: 'giltBand',
    print: { lines: 11, inner: 0.17, outer: 0.31, head: 0.14, foot: 0.3, weight: 0.46, initial: true, accent: true, solid: true },
  },
  'book.press_folio_1455': {
    leaf: [0.286, 0.4], leaves: 324, grammage: 0.12, caliper: 2e-4, stiffness: RAG_D * 2, page: 'rag',
    board: { t: 0.009, over: 0.005, kg: 'oak', skin: 'calfDark' }, bands: 5, round: 0.006, foreCurve: 0.0022, maxOpen: PI, frame: 2, clasps: true,
    print: { lines: 28, columns: 2, inner: 0.11, outer: 0.2, head: 0.09, foot: 0.2, weight: 0.5, solid: true, initial: true, accent: true },
  },
  'book.quarto_1600': {
    leaf: [0.168, 0.222], leaves: 112, grammage: 0.09, caliper: 1.35e-4, stiffness: RAG_D, page: 'rag',
    board: { t: 0.0014, over: 0.0034, kg: 'parchment', skin: 'vellum' }, bands: 3, bandRise: 0.0014, round: 0.002, foreCurve: 0.0022, maxOpen: PI, frame: 1, ties: true, spine: 'inkTitle',
    print: { lines: 26, inner: 0.13, outer: 0.2, foot: 0.18, opener: 24 },
  },
  'book.printed_folio_1623': {
    leaf: [0.212, 0.328], leaves: 454, grammage: 0.085, caliper: 1.04e-4, stiffness: RAG_D, page: 'rag',
    board: { t: 0.0038, over: 0.003, kg: 'cardboard', skin: 'calf' }, bands: 6, round: 0.005, foreCurve: 0.0028, maxOpen: PI, frame: 1, spine: 'giltBand',
    print: { lines: 34, columns: 2, inner: 0.1, outer: 0.13, head: 0.08, foot: 0.12, weight: 0.45 },
  },
  'book.octavo_1720': {
    leaf: [0.115, 0.185], leaves: 208, grammage: 0.085, caliper: 1.2e-4, stiffness: RAG_D, page: 'rag',
    board: { t: 0.0025, over: 0.0024, kg: 'cardboard', skin: 'calf' }, bands: 5, round: 0.004, foreCurve: 0.0022, maxOpen: 2.95, frame: 1, spine: 'giltBand',
    print: { lines: 24, inner: 0.13, outer: 0.18, opener: 30 },
  },
  'book.royal_hardback': {
    leaf: [0.156, 0.234], leaves: 240, grammage: 0.08, caliper: 1.0e-4, stiffness: BOOK_D, page: 'cream',
    board: { t: 0.0025, over: 0.0036, kg: 'cardboard', skin: 'clothBlue' }, bands: 0, round: 0.0034, foreCurve: 0.003, maxOpen: PI, title: 'gold', spine: 'clothGilt',
    print: { lines: 28, inner: 0.14, outer: 0.14, opener: 32 },
  },
  'book.b_format_paperback': {
    leaf: [0.129, 0.198], leaves: 160, grammage: 0.07, caliper: 9.7e-5, stiffness: BOOK_D * 0.7, page: 'cream',
    board: { t: 0.00055, over: 0.0016, kg: 'cardboard', skin: 'wrapper' }, bands: 0, round: 0.0017, foreCurve: 0.0028, maxOpen: 2.5, title: 'paperbackWarm', spine: 'paperbackWarm', crease: true,
    print: { lines: 28, inner: 0.15, outer: 0.13, opener: 24 },
  },
  'book.a_format_paperback': {
    leaf: [0.111, 0.178], leaves: 160, grammage: 0.06, caliper: 7.8e-5, stiffness: BOOK_D * 0.45, page: 'newsprint',
    board: { t: 0.0005, over: 0.0014, kg: 'cardboard', skin: 'wrapperPale' }, bands: 0, round: 0.0015, foreCurve: 0.0025, maxOpen: 2.35, title: 'paperbackSlate', spine: 'paperbackSlate', crease: true,
    print: { lines: 30, inner: 0.14, outer: 0.11, opener: 24 },
  },
  'book.bound_notebook_1900': {
    leaf: [0.14, 0.21], leaves: 96, grammage: 0.08, caliper: 1.02e-4, stiffness: BOOK_D, page: 'white',
    board: { t: 0.002, over: 0.0025, kg: 'cardboard', skin: 'calfDark' }, bands: 0, round: 0.0018, foreCurve: 0.0018, maxOpen: PI, frame: 1, title: 'notebook', spine: 'notebook',
    print: { ruled: true, lines: 21, inner: 0.12, outer: 0.12, head: 0.11, foot: 0.06 },
  },
};

const blockThickness = (spec) => spec.leaves * spec.caliper;

/** Size `[w, d, h]` of a shut book lying on its back cover. */
function codexSize(spec) {
  const [w, h] = spec.leaf;
  const { t, over } = spec.board;
  return [w + over + t + spec.round + (spec.bands ? (spec.bandRise ?? 0.003) : 0), h + 2 * over, blockThickness(spec) + 2 * t];
}

/** Mass from leaf count, page size, grammage and the covering, without looking at the model (kg). */
function codexMass(spec) {
  const [w, h] = spec.leaf;
  const { t, over, kg } = spec.board;
  const paper = spec.leaves * w * h * spec.grammage;
  const cover = (2 * (w + over) + blockThickness(spec)) * (h + 2 * over) * t * densityOf(kg);
  return { paper, cover, total: paper + cover };
}

const ARC = 8;

/**
 * Sewn or glued book. In section, the leaves stand on the flexing spine strip and bend over it in
 * concentric arcs about each cover's hinge, so every leaf keeps its length, the fore-edge slants
 * as the book opens and the gutter is as deep as the pages beside it are thick.
 */
export function createCodex(K, parent, opts = {}) {
  const id = pick(CODICES, opts.variant || 'royal_hardback', 'createCodex');
  const spec = CODICES[id];
  const [W, H] = spec.leaf;
  const { t: board, over } = spec.board;
  const thick = blockThickness(spec);
  const name = uid('Codex', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const m = stock(K);
  const page = m[spec.page];
  const spread = K.dynamic(g, `${name}.spread`);

  const FORE_SEGS = 6;
  const casing = createSection(K, spread, `${name}.casing`, m[spec.board.skin], 17);
  const right = createSection(K, spread, `${name}.block`, page, ARC + 3, { endCurve: FORE_SEGS });
  const left = createSection(K, spread, `${name}.block`, page, ARC + 3, { mirror: true, endCurve: FORE_SEGS });
  const bands = spec.bands ? createSection(K, spread, `${name}.bands`, m[spec.board.skin], 13, { spans: spec.bands }) : null;
  const turning = page.clone();
  turning.side = T.DoubleSide;
  turning.name = page.name;
  const curl = leafCurl(spec.stiffness, spec.grammage, W);
  const leaf = createLeaf(K, spread, `${name}.turningLeaf`, turning, { width: W, height: H, curl });

  const coverRight = K.anchor(spread, `${name}.coverRight`);
  const coverLeft = K.anchor(spread, `${name}.coverLeft`);
  const pageRight = K.anchor(spread, `${name}.pageRight`);
  const pageLeft = K.anchor(spread, `${name}.pageLeft`);
  const pageCorner = K.anchor(spread, `${name}.pageCorner`);
  const coverEdge = K.anchor(coverLeft, `${name}.coverEdge`, W * 0.96, board, H * 0.12);

  // Restrained architectural cover bands, rules, and hinge creases on front boards (zero extra mass).
  const coverPaint = overlay('#FFFFFF');
  const coverMarks = (spec.title || spec.crease) ? createQuadLayer(K, coverLeft, `${name}.coverMarks`, coverPaint, 36) : null;
  if (coverMarks) {
    const cw = W + over, ch = H + 2 * over;
    const creamCol = new T.Color('#E3DAC6');
    const slateCol = new T.Color(m.clothBlue.color);
    const inkCol = new T.Color('#2A221B');
    const goldCol = new T.Color(m.gold.color);
    const creaseCol = new T.Color(m[spec.board.skin].color).lerp(new T.Color('#19120D'), 0.45);
    const putRect = (x0, x1, z0, z1, col, layerIdx = 0) => {
      setTone(coverMarks, col);
      setBar(coverMarks, x0, x1, board + 0.00016 + layerIdx * 0.00012, (z0 + z1) / 2, Math.abs(z1 - z0));
      coverMarks.push();
    };
    coverMarks.begin();
    if (spec.title === 'paperbackWarm') {
      // Tripartite literary paperback cover: crisp cream centre panel, dark divider rules, title bars.
      const zA = -ch * 0.24, zB = ch * 0.24;
      putRect(0.001, cw - 0.0005, zA, zB, creamCol, 0);
      putRect(0.001, cw - 0.0005, zA - 0.0022, zA - 0.0004, inkCol, 1);
      putRect(0.001, cw - 0.0005, zB + 0.0004, zB + 0.0022, inkCol, 1);
      putRect(cw * 0.14, cw * 0.86, zA + 0.006, zA + 0.0072, inkCol, 1);
      putRect(cw * 0.14, cw * 0.86, zB - 0.0072, zB - 0.006, inkCol, 1);
      // Title & subtitle rules in centre band, quiet publisher rule in lower band.
      putRect(cw * 0.18, cw * 0.82, -ch * 0.11, -ch * 0.075, inkCol, 1);
      putRect(cw * 0.26, cw * 0.74, -ch * 0.045, -ch * 0.028, inkCol, 1);
      putRect(cw * 0.34, cw * 0.66, ch * 0.13, ch * 0.142, inkCol, 1);
      putRect(cw * 0.40, cw * 0.60, ch * 0.36, ch * 0.382, creamCol, 0);
    } else if (spec.title === 'paperbackSlate') {
      // Classic pocket edition: slate-blue upper & lower bands framing pale stone central title block.
      const zA = -ch * 0.26, zB = ch * 0.27;
      putRect(0.001, cw - 0.0005, -ch / 2 + 0.0004, zA, slateCol, 0);
      putRect(0.001, cw - 0.0005, zB, ch / 2 - 0.0004, slateCol, 0);
      putRect(0.001, cw - 0.0005, zA + 0.0012, zA + 0.0024, inkCol, 1);
      putRect(0.001, cw - 0.0005, zB - 0.0024, zB - 0.0012, inkCol, 1);
      putRect(cw * 0.16, cw * 0.84, -ch * 0.12, -ch * 0.085, inkCol, 1);
      putRect(cw * 0.26, cw * 0.74, -ch * 0.055, -ch * 0.036, inkCol, 1);
      putRect(cw * 0.30, cw * 0.70, ch * 0.14, ch * 0.152, slateCol, 1);
      putRect(cw * 0.38, cw * 0.62, ch * 0.37, ch * 0.39, creamCol, 1);
    } else if (spec.title === 'gold') {
      // Restrained gilt title rule and perimeter fillet on cloth hardback.
      const ins = Math.min(W, H) * 0.07;
      const line = 0.0014;
      putRect(ins, cw - ins, -ch / 2 + ins, -ch / 2 + ins + line, goldCol, 0);
      putRect(ins, cw - ins, ch / 2 - ins - line, ch / 2 - ins, goldCol, 0);
      putRect(ins, ins + line, -ch / 2 + ins, ch / 2 - ins, goldCol, 0);
      putRect(cw - ins - line, cw - ins, -ch / 2 + ins, ch / 2 - ins, goldCol, 0);
      putRect(cw * 0.22, cw * 0.78, -ch * 0.25, -ch * 0.225, goldCol, 1);
      putRect(cw * 0.33, cw * 0.67, -ch * 0.19, -ch * 0.175, goldCol, 1);
    } else if (spec.title === 'notebook') {
      // Minimal dark-bound notebook: elastic/ribbon keeper band near fore-edge & subtle top title rule.
      const bandX = cw * 0.86;
      putRect(bandX - 0.0036, bandX + 0.0036, -ch / 2 + 0.0003, ch / 2 - 0.0003, inkCol, 0);
      putRect(cw * 0.28, cw * 0.66, -ch * 0.24, -ch * 0.226, goldCol, 0);
    }
    if (spec.crease) {
      // Pressed longitudinal hinge score 5.5 mm from the paperback spine.
      const gx = 0.0055;
      putRect(gx - 0.0008, gx + 0.0008, -ch / 2 + 0.0004, ch / 2 - 0.0004, creaseCol, 2);
      putRect(gx + 0.001, gx + 0.0016, -ch / 2 + 0.0004, ch / 2 - 0.0004, creamCol, 1);
    }
    coverMarks.end();
    recomputeNormals(coverMarks.mesh.geometry);
  }

  if (spec.frame) {
    // Blind-tooled frames pressed into the front board.
    for (let k = 0; k < spec.frame; k++) {
      const inset = Math.min(W, H) * (0.07 + 0.13 * k), hw = (W + over) / 2 - inset, hd = H / 2 + over - inset, line = 0.0009 + W * 0.0022;
      for (const q of [-1, 1]) {
        K.box(coverLeft, m.tooling, (W + over) / 2, board + 0.0001, q * hd, 2 * hw, 0.0004, line).name = `${name}.label`;
        K.box(coverLeft, m.tooling, (W + over) / 2 + q * hw, board + 0.0001, 0, line, 0.0004, 2 * hd - line).name = `${name}.label`;
      }
    }
  }
  if (spec.ties) {
    // Delicate vellum/ribbon tie stubs at the fore-edge of a limp vellum quarto.
    for (const q of [-1, 1]) {
      K.box(coverLeft, m.vellum, W + over - 0.004, board + 0.0004, q * H * 0.23, 0.011, 0.0007, 0.0045).name = `${name}.label`;
    }
  }
  if (spec.clasps) {
    for (const q of [-1, 1]) {
      const size = Math.min(0.03, W * 0.09);
      K.box(coverLeft, m.brass, W + over - size * 0.55, board + 0.0003, q * H * 0.27, size * 1.3, 0.0016, size * 0.6).name = `${name}.clasp`;
      K.box(coverLeft, m.brass, W + over + 0.0004, board * 0.5, q * H * 0.27, 0.0016, board, size * 0.6).name = `${name}.clasp`;
    }
  }

  // Spine title rules & bands riding directly on the flexing outer spine curve (zero per-frame alloc).
  const spineMarks = spec.spine ? createQuadLayer(K, spread, `${name}.spineMarks`, coverPaint, 160) : null;
  const spineCream = new T.Color('#E3DAC6');
  const spineSlate = new T.Color(m.clothBlue.color);
  const spineInk = new T.Color('#2A221B');
  const spineGold = new T.Color(m.gold.color);
  const spineCrimson = new T.Color('#5A2820');
  const spineCreaseCol = new T.Color(m[spec.board.skin].color).lerp(new T.Color('#19120D'), 0.42);

  // Ink on the two standing pages and on both sides of the turning leaf.
  const ink = new T.Color(page.color).lerp(new T.Color(K.m.ink2.color), spec.print?.ruled ? 0.3 : 0.62);
  const rubric = new T.Color('#7E3B28').lerp(new T.Color(page.color), 0.1);
  const rule = new T.Color(page.color).lerp(new T.Color(K.m.ironGall.color), 0.55);
  const tones = [ink, rubric, rule];
  const paint = overlay('#FFFFFF');
  const printed = [0, 1, 2, 3].map((i) => createQuadLayer(K, spread, `${name}.print.${i}`, paint, spec.print?.ruled ? 220 : 900));

  // Gatherings show as fine lines round the edges of the block and follow its bend.
  const gather = new T.Color(page.color).lerp(new T.Color('#2A2018'), 0.34);
  const edges = createQuadLayer(K, spread, `${name}.edges`, paint, 560);

  const s = { open: 0, turned: Math.floor(spec.leaves / 2), turn: 0, held: 0, theta: null, rho: 0, apexY: 0 };
  const shape = { x: 0, y: 0, rise: HALF, right: 0, left: PI, arcRight: 0, arcLeft: 0 };
  let beta = 0, tR = thick, tL = 0;
  const live = { openAngle: 0, leaf: 0, thicknessLeft: 0, thicknessRight: 0, page: 0 };
  const p3 = [0, 0, 0];

  // Smooth concave fore-edge curve across the closed page-block thickness; straightens when opened.
  function foreRecess(side, r) {
    const bow = spec.foreCurve ?? 0.0014;
    if (!(bow > 0)) return 0;
    const flat = Math.cos(beta);
    if (flat <= 1e-4) return 0;
    const u = clamp(side > 0 ? r / thick : 1 - r / thick, 0, 1);
    return bow * flat * flat * 4 * u * (1 - u);
  }

  // Leaf at height `r` above its cover: arc about the hinge, then straight. Side +1 is right.
  function sheetPoint(side, r, l, out) {
    const t = side > 0 ? tR : tL;
    const bend = beta * r;
    const a = bend > 1e-12 ? Math.min(l / r, beta) : beta;
    const rest = Math.max(0, l - bend);
    out[0] = side * (t - r * Math.cos(a) + rest * Math.sin(beta));
    out[1] = r * Math.sin(a) + rest * Math.cos(beta);
    return out;
  }
  function fillPath(path, side, r, innerL) {
    const t = side > 0 ? tR : tL;
    for (let i = 0; i <= ARC; i++) {
      const a = (beta * i) / ARC;
      path[i * 2] = side * (t - r * Math.cos(a));
      path[i * 2 + 1] = r * Math.sin(a);
    }
    sheetPoint(side, r, innerL, p3);
    path[(ARC + 1) * 2] = p3[0]; path[(ARC + 1) * 2 + 1] = p3[1];
    sheetPoint(side, r, W - foreRecess(side, r), p3);
    path[(ARC + 2) * 2] = p3[0]; path[(ARC + 2) * 2 + 1] = p3[1];
  }
  function fillBlock(section, side) {
    const t = side > 0 ? tR : tL;
    const innerL = Math.min(W - 0.004, Math.max(beta * t + 0.002, W - 0.012));
    fillPath(section.lower, side, 0, innerL);
    fillPath(section.upper, side, t, innerL);
    for (let k = 0; k <= FORE_SEGS; k++) {
      const r = (t * k) / FORE_SEGS;
      sheetPoint(side, r, W - foreRecess(side, r), p3);
      section.cap[k * 2] = p3[0];
      section.cap[k * 2 + 1] = p3[1];
    }
    section.write(-H / 2, H / 2);
  }

  // Cover as one bent strip: left board, rounded corner, spine, rounded corner, right board.
  let at = 0;
  const put = (ix, iy, ox, oy) => {
    casing.upper[at] = ix; casing.upper[at + 1] = iy;
    casing.lower[at] = ox; casing.lower[at + 1] = oy;
    at += 2;
  };
  function fillSpineMarks() {
    if (!spineMarks) return;
    const { lower, upper } = casing;
    const ch = H + 2 * over;
    const v = spineMarks.corners;
    // Paints one strip wrapping across spine stations c0..c1 (indices 4..12 span the spine curve).
    const wrap = (z0, z1, col, lift = 0.00022, c0 = 4, c1 = 12) => {
      setTone(spineMarks, col);
      for (let c = c0; c < c1; c++) {
        const ax = lower[c * 2], ay = lower[c * 2 + 1];
        const bx = lower[(c + 1) * 2], by = lower[(c + 1) * 2 + 1];
        const nax = ax - upper[c * 2], nay = ay - upper[c * 2 + 1];
        const na = Math.hypot(nax, nay) || 1;
        const nbx = bx - upper[(c + 1) * 2], nby = by - upper[(c + 1) * 2 + 1];
        const nb = Math.hypot(nbx, nby) || 1;
        const x0 = ax + (nax / na) * lift, y0 = ay + (nay / na) * lift;
        const x1 = bx + (nbx / nb) * lift, y1 = by + (nby / nb) * lift;
        v[0] = x0; v[1] = y0; v[2] = z0;
        v[3] = x1; v[4] = y1; v[5] = z0;
        v[6] = x1; v[7] = y1; v[8] = z1;
        v[9] = x0; v[10] = y0; v[11] = z1;
        spineMarks.push();
      }
    };
    spineMarks.begin();
    if (spec.spine === 'paperbackWarm') {
      const zA = -ch * 0.24, zB = ch * 0.24;
      wrap(zA, zB, spineCream, 0.00022);
      wrap(zA - 0.0022, zA - 0.0004, spineInk, 0.00032);
      wrap(zB + 0.0004, zB + 0.0022, spineInk, 0.00032);
      // Spine title bar running along the centre of the spine & small tail rule.
      wrap(-ch * 0.16, ch * 0.12, spineInk, 0.00034, 7, 9);
      wrap(ch * 0.36, ch * 0.382, spineCream, 0.00024);
      // Subtle vertical reading crease down the paperback spine.
      wrap(-ch * 0.48, ch * 0.48, spineCreaseCol, 0.00026, 6, 7);
    } else if (spec.spine === 'paperbackSlate') {
      const zA = -ch * 0.26, zB = ch * 0.27;
      wrap(-ch / 2 + 0.001, zA, spineSlate, 0.00022);
      wrap(zB, ch / 2 - 0.001, spineSlate, 0.00022);
      wrap(zA + 0.0012, zA + 0.0024, spineInk, 0.00032);
      wrap(zB - 0.0024, zB - 0.0012, spineInk, 0.00032);
      wrap(-ch * 0.17, ch * 0.12, spineInk, 0.00034, 7, 9);
      wrap(ch * 0.37, ch * 0.39, spineCream, 0.00032);
      wrap(-ch * 0.48, ch * 0.48, spineCreaseCol, 0.00026, 6, 7);
    } else if (spec.spine === 'clothGilt') {
      // Paired gilt head/tail rules & spine title rules.
      wrap(-ch * 0.44, -ch * 0.43, spineGold, 0.00024);
      wrap(-ch * 0.415, -ch * 0.408, spineGold, 0.00024);
      wrap(-ch * 0.27, -ch * 0.255, spineGold, 0.00026, 5, 11);
      wrap(-ch * 0.22, -ch * 0.21, spineGold, 0.00026, 6, 10);
      wrap(ch * 0.415, ch * 0.425, spineGold, 0.00024);
      wrap(ch * 0.438, ch * 0.448, spineGold, 0.00024);
    } else if (spec.spine === 'giltBand') {
      // Dark title label & gilt rules seated between the first and second raised bands.
      wrap(-H * 0.31, -H * 0.16, spineCrimson, 0.00024, 5, 11);
      wrap(-H * 0.26, -H * 0.24, spineGold, 0.00032, 6, 10);
      wrap(-H * 0.22, -H * 0.208, spineGold, 0.00032, 6, 10);
    } else if (spec.spine === 'inkTitle') {
      // Hand-inked title lines near head of a limp vellum quarto spine.
      wrap(-H * 0.30, -H * 0.285, spineInk, 0.00024, 6, 10);
      wrap(-H * 0.26, -H * 0.248, spineInk, 0.00024, 6, 10);
    } else if (spec.spine === 'notebook') {
      wrap(-ch * 0.43, -ch * 0.42, spineGold, 0.00024);
      wrap(ch * 0.42, ch * 0.43, spineGold, 0.00024);
      wrap(-ch * 0.24, -ch * 0.224, spineGold, 0.00026, 6, 10);
    }
    spineMarks.end();
    recomputeNormals(spineMarks.mesh.geometry);
  }
  function fillCasing() {
    const { lower, upper } = casing;
    const reach = W + over;
    const swell = spec.round * Math.cos(beta);
    at = 0;
    const sb = Math.sin(beta), cb = Math.cos(beta);
    put(-tL - reach * sb, reach * cb, -tL - reach * sb - board * cb, reach * cb - board * sb);
    for (let k = 0; k <= 4; k++) { const a = lerp(beta, HALF, k / 4); put(-tL, 0, -tL - board * Math.cos(a), -board * Math.sin(a)); }
    for (let k = 1; k <= 5; k++) { const u = k / 6; put(lerp(-tL, tR, u), 0, lerp(-tL, tR, u), -board - swell * 4 * u * (1 - u)); }
    for (let k = 0; k <= 4; k++) { const a = lerp(HALF, beta, k / 4); put(tR, 0, tR + board * Math.cos(a), -board * Math.sin(a)); }
    put(tR + reach * sb, reach * cb, tR + reach * sb + board * cb, reach * cb - board * sb);
    casing.write(-H / 2 - over, H / 2 + over);
    fillSpineMarks();
    if (!bands) return;
    // Raised cords ride on the spine and die out at the hinges.
    const bandH = spec.bandRise ?? 0.0032;
    for (let k = 0; k < 13; k++) {
      const c = 2 + k;
      const rise = bandH * Math.sin((PI * (k + 0.6)) / 13.2);
      const nx = lower[c * 2] - upper[c * 2], ny = lower[c * 2 + 1] - upper[c * 2 + 1];
      const n = Math.hypot(nx, ny) || 1;
      bands.upper[k * 2] = lower[c * 2] - (nx / n) * 0.0006; bands.upper[k * 2 + 1] = lower[c * 2 + 1] - (ny / n) * 0.0006;
      bands.lower[k * 2] = lower[c * 2] + (nx / n) * rise; bands.lower[k * 2 + 1] = lower[c * 2 + 1] + (ny / n) * rise;
    }
    for (let k = 0; k < spec.bands; k++) {
      const z = lerp(-H * 0.36, H * 0.36, k / (spec.bands - 1));
      bands.write(z - 0.0035, z + 0.0035, k);
    }
  }

  const INK = 0.00018;
  // Gatherings: a few leaves of each half traced round the head, tail and curved fore-edge.
  const p0 = [0, 0, 0];
  const trimmed = Math.min(0.00042, Math.max(0.00022, thick * 0.012));
  function hairline(z) {
    // From p0 to p3 on the head or tail, facing outward.
    const dx0 = p3[0] - p0[0], dy0 = p3[1] - p0[1];
    const n = (Math.hypot(dx0, dy0) || 1) / trimmed;
    const flip = z < 0 ? -1 : 1;
    const dx = (-dy0 / n) * flip, dy = (dx0 / n) * flip;
    const v = edges.corners;
    v[0] = p0[0] - dx; v[1] = p0[1] - dy; v[3] = p3[0] - dx; v[4] = p3[1] - dy;
    v[6] = p3[0] + dx; v[7] = p3[1] + dy; v[9] = p0[0] + dx; v[10] = p0[1] + dy;
    v[2] = v[5] = v[8] = v[11] = z;
    edges.push();
  }
  function edgesOf(side) {
    const t = side > 0 ? tR : tL;
    const count = Math.min(8, Math.max(3, Math.floor(t / 0.0012)));
    const steps = beta > 0.02 ? 5 : 0;
    for (let k = 1; k <= count; k++) {
      const r = (t * k) / (count + 1);
      const endL = W - foreRecess(side, r);
      for (let face = -1; face <= 1; face += 2) {
        for (let i = 0; i <= steps; i++) {
          const from = side > 0 ? p0 : p3, to = side > 0 ? p3 : p0;
          sheetPoint(side, r, steps ? (beta * r * i) / steps : 0, from);
          sheetPoint(side, r, i < steps ? (beta * r * (i + 1)) / steps : endL, to);
          hairline(face * (H / 2 + INK));
        }
      }
      sheetPoint(side, r, endL + INK, p3);
      const ux = side * Math.cos(beta) * trimmed, uy = Math.sin(beta) * trimmed;
      const v = edges.corners;
      v[0] = v[3] = p3[0] + ux; v[1] = v[4] = p3[1] - uy;
      v[6] = v[9] = p3[0] - ux; v[7] = v[10] = p3[1] + uy;
      v[2] = v[11] = (side * H) / 2; v[5] = v[8] = (-side * H) / 2;
      edges.push();
    }
  }
  setTone(edges, gather);

  const pages = [1, -1, 1, -1].map((side) => pageLayout(spec.print, side, W, H));
  const seenAt = pages.map(() => ({ beta: NaN, t: NaN, page: NaN }));
  const spot = new Float64Array(3);
  // Standing page: the bar follows the shoulder of the block, then runs straight.
  function printPage(i, page) {
    const side = i ? -1 : 1, t = side > 0 ? tR : tL, seen = seenAt[i];
    const want = page < spec.leaves * 2 ? page : -1;
    if (seen.page === want && seen.beta === beta && seen.t === t) return;
    seen.page = want; seen.beta = beta; seen.t = t;
    const layer = printed[i], layout = pages[i], v = layer.corners;
    layout.show(want);
    layer.begin();
    for (let k = 0; k < layout.count; k++) {
      const o = k * 5, x0 = layout.bars[o], x1 = layout.bars[o + 1], z = layout.bars[o + 2] - H / 2, hz = layout.bars[o + 3] / 2;
      setTone(layer, tones[layout.bars[o + 4]]);
      const parts = x0 < beta * t ? 4 : 1;
      for (let j = 0; j < parts; j++) {
        // The ink lies a hair above the outermost leaf, on the arc concentric with it.
        sheetPoint(side, t + INK, x0 + ((x1 - x0) * j) / parts + beta * INK, p0);
        sheetPoint(side, t + INK, x0 + ((x1 - x0) * (j + 1)) / parts + beta * INK, p3);
        v[0] = v[9] = p0[0]; v[1] = v[10] = p0[1]; v[3] = v[6] = p3[0]; v[4] = v[7] = p3[1];
        v[2] = v[5] = z + hz; v[8] = v[11] = z - hz;
        layer.push();
      }
    }
    layer.end();
  }
  // Turning leaf: corners are read from the drawn sheet, one side up, the other down.
  function printLeaf(i, page) {
    const layer = printed[i], layout = pages[i], v = layer.corners, lift = i === 2 ? INK : -INK;
    layout.show(page < spec.leaves * 2 ? page : -1);
    layer.begin();
    for (let k = 0; k < layout.count; k++) {
      const o = k * 5, x0 = layout.bars[o], x1 = layout.bars[o + 1], mid = 1 - layout.bars[o + 2] / H, hv = layout.bars[o + 3] / 2 / H;
      setTone(layer, tones[layout.bars[o + 4]]);
      for (let j = 0; j < 2; j++) {
        for (let c = 0; c < 4; c++) {
          const far = c === 1 || c === 2;
          spot[0] = x0 + ((x1 - x0) * (far ? j + 1 : j)) / 2;
          spot[1] = c < 2 ? mid - hv : mid + hv;
          spot[2] = lift;
          leaf.sample(spot);
          v[c * 3] = spot[0]; v[c * 3 + 1] = spot[1]; v[c * 3 + 2] = spot[2];
        }
        layer.push();
      }
    }
    layer.end();
  }

  function fillShape() {
    const gap = 0.0004;
    shape.right = HALF - beta; shape.left = HALF + beta;
    shape.arcRight = beta * (tR + gap); shape.arcLeft = beta * (tL + gap);
  }
  const node = (o, x, y, angle) => { o.position.set(x, y, 0); o.rotation.z = angle; };

  function draw() {
    beta = clamp(s.open, 0, spec.maxOpen) / 2;
    const progress = s.theta === null ? s.turn : s.rho / PI;
    const passed = clamp((s.turned + progress) / spec.leaves, 0, 1);
    // An endpaper always stays with each board.
    const least = Math.min(0.0004, thick * 0.1);
    tL = lerp(least, thick - least, passed);
    tR = thick - tL;
    fillBlock(right, 1);
    fillBlock(left, -1);
    fillCasing();
    edges.begin();
    edgesOf(1);
    edgesOf(-1);
    edges.end();
    const sb = Math.sin(beta), cb = Math.cos(beta);
    node(coverRight, tR, 0, HALF - beta);
    node(coverLeft, -tL, 0, HALF + beta);
    node(pageRight, tR - tR * cb - tR * sb * sb, tR * sb - tR * sb * cb, HALF - beta);
    node(pageLeft, -tL + tL * cb + tL * sb * sb, tL * sb - tL * sb * cb, beta - HALF);

    const tilt = (beta - HALF) * (1 - s.held);
    spread.rotation.z = tilt;
    // Lying down, the back cover never moves; held, the spine stays under the hand.
    spread.position.set(lerp(-tR * sb, (tL - tR) / 2, s.held), lerp(board + tR * cb, board + spec.round * cb, s.held), 0);

    fillShape();
    const active = beta > 0.15 && progress > 1e-4 && progress < 1 - 1e-4;
    // Drawn even while hidden, so no earlier shape lingers in its buffer.
    if (s.theta === null) leaf.pose(s.turn, shape);
    else leaf.poseCone(s.theta, s.rho, s.apexY, shape);
    leaf.pointAt(0.92 * W, 0.86, p3);
    pageCorner.position.set(p3[0], p3[1], p3[2]);
    leaf.mesh.visible = active;
    const n = s.turned;
    const seen = beta > 0.05;
    const landed = progress >= 1 - 1e-4;
    printPage(0, seen ? 2 * n + (active || landed ? 2 : 0) : -1);
    printPage(1, seen ? 2 * n - 1 + (landed ? 2 : 0) : -1);
    printLeaf(2, active ? 2 * n : -1);
    printLeaf(3, active ? 2 * n + 1 : -1);
    live.openAngle = 2 * beta;
    live.leaf = n + progress;
    live.thicknessLeft = tL;
    live.thicknessRight = tR;
    live.page = 2 * n;
  }

  const cornerOut = new T.Vector3();
  const api = {
    setOpen(angle = 0) { const a = clamp(angle, 0, spec.maxOpen); if (a !== s.open) { s.open = a; draw(); } },
    setCoverOpen(u = 0) { api.setOpen(clamp(u, 0, 1) * spec.maxOpen); },
    setReading(position = 0) {
      const x = clamp(position, 0, spec.leaves - 1);
      const turned = Math.floor(x + 1e-9);
      const turn = Math.max(0, x - turned);
      if (s.turned === turned && s.turn === turn && s.theta === null) return;
      s.turned = turned; s.turn = turn; s.theta = null;
      draw();
    },
    setPageTurn(u = 0) { const t = clamp(u, 0, 1); if (s.turn !== t || s.theta !== null) { s.turn = t; s.theta = null; draw(); } },
    setConicalPage(theta, rho, apexY) {
      if (s.theta === theta && s.rho === rho && s.apexY === apexY) return;
      s.theta = theta; s.rho = clamp(rho, 0, PI); s.apexY = apexY;
      draw();
    },
    setHeld(u = 0) { const h = clamp(u, 0, 1); if (h !== s.held) { s.held = h; draw(); } },
    leafPoint(l, v, out = new T.Vector3()) {
      leaf.pointAt(clamp(l, 0, W), clamp(v, 0, 1), p3);
      spread.updateWorldMatrix(true, false);
      return out.fromArray(p3).applyMatrix4(spread.matrixWorld);
    },
    getLeafCornerWorld(u, out = cornerOut) {
      fillShape();
      leaf.pose(clamp(u, 0, 1), shape, false);
      const at = leaf.pointAt(0.92 * W, 0.86, p3);
      spread.updateWorldMatrix(true, false);
      out.set(at[0], at[1], at[2]).applyMatrix4(spread.matrixWorld);
      if (s.theta === null) leaf.pose(s.turn, shape, false); else leaf.poseCone(s.theta, s.rho, s.apexY, shape, false);
      return out;
    },
  };

  draw();
  const [w, d, h] = codexSize(spec);
  tagProp(g, {
    id: name, key: Boolean(opts.key), held: Boolean(opts.held), com: 'measured', ...bodySpec(g, WRITTEN_VARIANTS[id]),
    stackTop: { y: h, rect: { minX: 0, maxX: W, minZ: -H / 2, maxZ: H / 2 }, kind: 'book' },
  });
  tagAnchors(g, {
    page: {
      node: pageRight, at: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1], leafWidth: W, leafHeight: H, grammage: spec.grammage, stiffness: spec.stiffness,
      openAngle: opts.open ?? spec.maxOpen,
    },
    grips: [
      { node: spread, at: [0, -board, H * 0.08], y: [0, 0, 1], z: [0, -1, 0], radius: Math.max(0.006, thick / 2), length: Math.min(0.09, H * 0.5), hands: 1, role: 'support', handPose: 'book_hold', name: 'spine' },
      { node: coverLeft, at: [W * 0.86, board, H * 0.12], y: [0, 0, 1], z: [0, 1, 0], radius: 0.01, length: Math.min(0.09, H * 0.5), hands: 2, role: 'support', handPose: 'book_hold', name: 'left' },
      { node: coverRight, at: [W * 0.86, -board, H * 0.12], y: [0, 0, 1], z: [0, -1, 0], radius: 0.01, length: Math.min(0.09, H * 0.5), hands: 2, role: 'support', handPose: 'book_hold', name: 'right' },
      { node: coverRight, at: [W + over, thick / 2, 0], y: [0, 0, 1], z: [1, 0, 0], radius: h / 2, length: Math.min(0.1, H * 0.6), hands: 1, role: 'support', handPose: 'book_hold', name: 'foreEdge' },
    ],
  });
  api.setReading(opts.reading ?? spec.leaves * 0.42);
  api.setHeld(opts.held ? 1 : 0);
  api.setOpen(opts.open ?? 0);
  if (opts.open) refreshPropGeometry(g);
  const lines = [];
  if (spec.print?.ruled) layoutPage(spec.print, 0, 1, W, H, (x0, x1, z, _, tone) => { if (tone === 2) lines.push({ x0, z: z - H / 2, length: x1 - x0 }); });
  return expose(g, api, { pageRight, pageLeft, page: pageRight, pageCorner, turningLeaf: spread, coverEdge, coverRight, coverLeft, spread }, {
    width: w, depth: d, height: h, pageWidth: W, pageDepth: H, maxOpen: spec.maxOpen, staysOpen: spec.maxOpen > 3, lines, book: live,
    paper: { leaves: spec.leaves, pages: spec.leaves * 2, leafWidth: W, leafHeight: H, grammage: spec.grammage, caliper: spec.caliper, stiffness: spec.stiffness, cover: codexMass(spec).cover },
    curl,
    turn: { reach: 0.65, separate: 1.3, sweep: [0.4, 0.75], smooth: [0.5, 0.75], back: 0.8 },
    use: h > 0.06 || W > 0.25
      ? { viewingDistance: [0.4, 0.5, 0.7], hands: 2, posture: 'on a desk or lectern, trunk 15-25 degrees forward, both hands flat on the page edges' }
      : { viewingDistance: [0.32, 0.4, 0.5], hands: W > 0.14 ? 2 : 1, posture: 'one hand under the spine with the thumb in the gutter, or both covers held; the free hand turns' },
  });
}

// ── Coil notebook ────────────────────────────────────────────────────────────

const COIL = {
  leaf: [0.21, 0.297], leaves: 80, grammage: 0.07, caliper: 9e-5, stiffness: BOOK_D, cover: 0.0007, back: 0.0012, wire: 0.0006, clear: 0.0014,
  print: { ruled: true, lines: 31, inner: 0.17, outer: 0.04, head: 0.09, foot: 0.05, accent: true },
};

/**
 * Wire-bound notebook. `setOpen(angle)` carries the front cover and the turned leaves round the
 * coil: pi lies flat, 2 pi is folded back underneath. While a fold passes below the desk plane the
 * whole notebook rises by as much as it needs, as it would in the hand.
 */
export function createCoilNotebook(K, parent, opts = {}) {
  const spec = COIL;
  const [W, H] = spec.leaf;
  const name = uid('CoilNotebook', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const m = stock(K);
  const thick = spec.leaves * spec.caliper;
  const total = thick + spec.cover + spec.back;
  const radius = total / 2 + spec.clear;
  const y0 = radius + spec.wire - total / 2;
  const axis = y0 + total / 2;
  const inset = 0.006;
  const body = K.dynamic(g, `${name}.body`);
  const slab = (p, material, part, height) => { const o = K.box(p, material, W / 2 + inset - 0.003, 0, 0, W, 1, H); o.scale.y = height; o.name = `${name}.${part}`; return o; };
  const rightBlock = slab(body, m.white, 'block', thick);
  const back = slab(body, m.charcoal || m.bookSlate, 'cover', spec.back);
  back.position.y = y0 + spec.back / 2;
  const flap = K.dynamic(body, `${name}.flap`, 0, axis, 0);
  const leftBlock = slab(flap, m.white, 'block', thick / 2);
  const front = slab(flap, m.clothBlue, 'cover', spec.cover);
  const rings = 34;
  for (let i = 0; i < rings; i++) {
    const ring = K.ring(body, m.steel, 0, axis, lerp(-H / 2 + 0.012, H / 2 - 0.012, i / (rings - 1)), radius, spec.wire, 14, 6);
    ring.rotation.set(0, 0, 0);
    ring.name = `${name}.coil`;
  }
  const page = m.white.clone();
  page.side = T.DoubleSide;
  page.name = m.white.name;
  const leaf = createLeaf(K, body, `${name}.turningLeaf`, page, { width: W, height: H, curl: leafCurl(spec.stiffness, spec.grammage, W) });
  const pageRight = K.anchor(body, `${name}.pageRight`);
  const pageCorner = K.anchor(body, `${name}.pageCorner`);
  const rule = new T.Color(page.color).lerp(new T.Color(K.m.ironGall.color), 0.55);
  const margin = new T.Color(page.color).lerp(new T.Color('#7E3B28'), 0.6);
  const lines = [];
  const ruled = createQuadLayer(K, pageRight, `${name}.print.0`, overlay('#FFFFFF'), 64);
  ruled.begin();
  layoutPage(spec.print, 0, 1, W, H, (x0, x1, z, h, tone) => {
    const c = tone === 1 ? margin : rule;
    if (tone === 2) lines.push({ x0: Math.max(x0, spec.print.inner * W + 0.003), z: z - H / 2, length: x1 - Math.max(x0, spec.print.inner * W + 0.003) });
    setTone(ruled, c);
    setBar(ruled, x0, x1, 0.0002, z - H / 2, h);
    ruled.push();
  });
  ruled.end();

  const s = { open: 0, turned: 0, turn: 0 };
  const shape = { x: 0, y: 0, rise: 0, right: 0, left: PI, arcRight: 0, arcLeft: 0 };
  const live = { openAngle: 0, leaf: 0, rise: 0 };
  const p3 = [0, 0, 0];
  function draw() {
    const passed = clamp((s.turned + s.turn) / spec.leaves, 0, 1);
    const least = spec.caliper;
    const tL = lerp(least, thick - least, passed), tR = thick - tL;
    const top = y0 + spec.back + tR;
    rightBlock.scale.y = tR; rightBlock.position.y = y0 + spec.back + tR / 2;
    leftBlock.scale.y = tL;
    // Stacked height of the flap over the coil axis; it slides round the wire past the flat.
    const under = smooth((s.open - PI) / PI);
    const flapT = tL + spec.cover;
    const base = lerp(top - axis, -flapT - (axis - y0) - 0.0002, under);
    leftBlock.position.y = base + tL / 2;
    front.position.y = base + tL + spec.cover / 2;
    flap.rotation.z = s.open;
    // Lowest corner of the flap decides how far the notebook has to be lifted.
    let low = 0;
    const reach = W + inset - 0.003;
    for (let i = 0; i < 4; i++) {
      const x = i & 1 ? reach : inset - 0.003, y = base + (i & 2 ? flapT : 0);
      low = Math.min(low, axis + x * Math.sin(s.open) + y * Math.cos(s.open));
    }
    const rise = s.open > PI + 1e-6 ? -low : 0;
    body.position.y = rise;
    pageRight.position.set(inset - 0.003, top, 0);
    shape.x = 0; shape.y = lerp(top, y0 + spec.cover + tL, s.turn) + 0.0004;
    const active = s.open > PI - 0.4 && s.open < PI + 0.4 && s.turn > 1e-4 && s.turn < 1 - 1e-4;
    leaf.pose(s.turn, shape);
    leaf.mesh.visible = active;
    leaf.pointAt(0.92 * W, 0.86, p3);
    pageCorner.position.fromArray(p3);
    live.openAngle = s.open; live.leaf = s.turned + s.turn; live.rise = rise;
  }
  const corner = new T.Vector3();
  const api = {
    setOpen(angle = 0) { const a = clamp(angle, 0, 2 * PI); if (a !== s.open) { s.open = a; draw(); } },
    setCoverOpen(u = 0) { api.setOpen(clamp(u, 0, 1) * PI); },
    setReading(position = 0) {
      const x = clamp(position, 0, spec.leaves - 1), turned = Math.floor(x + 1e-9), turn = Math.max(0, x - turned);
      if (s.turned !== turned || s.turn !== turn) { s.turned = turned; s.turn = turn; draw(); }
    },
    setPageTurn(u = 0) { const t = clamp(u, 0, 1); if (s.turn !== t) { s.turn = t; draw(); } },
    getLeafCornerWorld(u, out = corner) {
      leaf.pose(clamp(u, 0, 1), shape, false);
      const at = leaf.pointAt(0.92 * W, 0.86, p3);
      body.updateWorldMatrix(true, false);
      out.set(at[0], at[1], at[2]).applyMatrix4(body.matrixWorld);
      leaf.pose(s.turn, shape, false);
      return out;
    },
    leafPoint(l, v, out = new T.Vector3()) {
      leaf.pointAt(clamp(l, 0, W), clamp(v, 0, 1), p3);
      body.updateWorldMatrix(true, false);
      return out.fromArray(p3).applyMatrix4(body.matrixWorld);
    },
  };
  draw();
  tagProp(g, { id: name, key: Boolean(opts.key), com: 'measured', ...bodySpec(g, WRITTEN_VARIANTS['book.coil_notebook']) });
  tagAnchors(g, {
    page: { node: pageRight, at: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1], leafWidth: W, leafHeight: H, grammage: spec.grammage, stiffness: spec.stiffness, openAngle: PI },
    grips: [
      { node: body, at: [W + inset - 0.003, axis, H * 0.2], y: [0, 0, 1], z: [1, 0, 0], radius: 0.008, length: 0.09, hands: 1, role: 'support', handPose: 'book_hold', name: 'foreEdge' },
      { node: body, at: [W * 0.5, y0, H / 2 - 0.05], y: [1, 0, 0], z: [0, -1, 0], radius: 0.01, length: 0.09, hands: 1, role: 'support', handPose: 'rest_flat', name: 'under' },
    ],
  });
  api.setReading(opts.reading ?? 24);
  api.setOpen(opts.open ?? 0);
  if (opts.open) refreshPropGeometry(g);
  return expose(g, api, { pageRight, page: pageRight, pageCorner, turningLeaf: body, flap }, {
    pageWidth: W, pageDepth: H, maxOpen: 2 * PI, lines, book: live, coilRadius: radius,
    paper: { leaves: spec.leaves, pages: spec.leaves * 2, leafWidth: W, leafHeight: H, grammage: spec.grammage, caliper: spec.caliper, stiffness: spec.stiffness, cover: coilCover(spec) },
    use: { viewingDistance: [0.35, 0.42, 0.5], hands: 2, posture: 'flat on the desk for writing, or folded back and held on the forearm' },
  });
}
const coilCover = (spec) => spec.leaf[0] * spec.leaf[1] * (spec.cover + spec.back) * densityOf('cardboard') + 0.02;

// ── Pads and loose sheets ────────────────────────────────────────────────────

const SHEAVES = {
  'book.legal_pad': {
    leaf: [0.216, 0.356], leaves: 50, grammage: 0.06, caliper: 8.2e-5, stiffness: BOOK_D * 0.8, page: 'canary', top: true, back: 0.0009, reading: 6,
    print: { ruled: true, lines: 34, inner: 0.15, outer: 0.02, head: 0.1, foot: 0.03, accent: true },
  },
  'book.manuscript_sheets': {
    leaf: [0.21, 0.297], leaves: 32, grammage: 0.09, caliper: 1.15e-4, stiffness: 3.8e-4, page: 'rag', top: false, back: 0, reading: 0, loose: true,
    print: { ruled: true, lines: 24, inner: 0.13, outer: 0.1, head: 0.11, foot: 0.07, blank: true },
  },
};

/**
 * Pile of sheets turned one at a time: over the top edge of a pad, to lie sloping behind it, or
 * from a loose pile onto a second one to its left. `setReading` and `setPageTurn` as for a book.
 */
export function createSheaf(K, parent, opts = {}) {
  const id = pick(SHEAVES, opts.variant || 'legal_pad', 'createSheaf');
  const spec = SHEAVES[id];
  const [pageW, pageH] = spec.leaf;
  // In the turning frame the sheet runs from its bound edge along +X; a pad is turned a quarter.
  const [W, H] = spec.top ? [pageH, pageW] : [pageW, pageH];
  const name = uid('Sheaf', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const m = stock(K);
  const sheet = m[spec.page];
  const thick = spec.leaves * spec.caliper;
  const turnFrame = K.anchor(g, `${name}.turnFrame`, 0, 0, spec.top ? -pageH / 2 : 0);
  turnFrame.rotation.y = spec.top ? -HALF : 0;
  const origin = spec.top ? 0 : -W / 2;
  const pile = K.anchor(turnFrame, `${name}.pile`, origin, 0, 0);

  const block = K.box(pile, sheet, W / 2, 0, 0, W, 1, H);
  block.name = `${name}.block`;
  if (spec.back) {
    K.boxOn(pile, m.cardboard || m.bookOlive, W / 2, 0, 0, W, spec.back, H).name = `${name}.backing`;
    K.boxOn(pile, m.tape, 0.0085, 0.0001, 0, 0.0185, spec.back + thick + 0.0004, H + 0.0008).name = `${name}.tape`;
  }
  // Loose sheets never lie square: a few strays break the edge of the pile.
  const strays = [];
  if (spec.loose) {
    for (let i = 0; i < 4; i++) {
      const o = K.box(pile, sheet, W / 2 + (hash01('strayx', i) - 0.5) * 0.007, 0, (hash01('strayz', i) - 0.5) * 0.008, W, spec.caliper, H);
      o.rotation.y = (hash01('strayr', i) - 0.5) * 0.05;
      o.name = `${name}.stray`;
      strays.push(o);
    }
  }
  const over = K.dynamic(pile, `${name}.over`);
  const turned = K.box(over, sheet, 0, 0, 0, W, 1, H);
  turned.name = `${name}.turned`;
  // Counted as an obstacle only once there are turned sheets lying there.
  turned.userData.nxNoCollide = true;
  const page = sheet.clone();
  page.side = T.DoubleSide;
  page.name = sheet.name;
  const leaf = createLeaf(K, pile, `${name}.turningLeaf`, page, { width: W, height: H, curl: leafCurl(spec.stiffness, spec.grammage, W) });
  const pageNode = K.anchor(g, `${name}.pageRight`);
  const pageCorner = K.anchor(pile, `${name}.pageCorner`);

  const lines = [];
  const rule = new T.Color(sheet.color).lerp(new T.Color(K.m.ironGall.color), 0.5);
  const margin = new T.Color(sheet.color).lerp(new T.Color('#7E3B28'), 0.6);
  const ruled = createQuadLayer(K, pageNode, `${name}.print.0`, overlay('#FFFFFF'), 64);
  ruled.begin();
  layoutPage(spec.print, 0, 1, pageW, pageH, (x0, x1, z, h, tone) => {
    const c = tone === 1 ? margin : rule;
    const from = Math.max(x0, spec.print.inner * pageW + 0.003);
    const shift = spec.top ? -pageW / 2 : 0;
    if (tone === 2) lines.push({ x0: from + shift, z: z - (spec.top ? 0 : pageH / 2), length: x1 - from - 0.006 });
    if (spec.print.blank) return;
    setTone(ruled, c);
    setBar(ruled, x0 + shift, x1 + shift, 0.0002, z - (spec.top ? 0 : pageH / 2), h);
    ruled.push();
  });
  ruled.end();

  const s = { turned: 0, turn: 0 };
  const shape = { x: 0, y: 0, rise: 0, right: 0, left: PI, arcRight: 0, arcLeft: 0 };
  const live = { leaf: 0, thicknessLeft: 0, thicknessRight: 0, pageTop: 0 };
  const p3 = [0, 0, 0];
  function draw() {
    const passed = clamp((s.turned + s.turn) / spec.leaves, 0, 1);
    const tL = Math.max(1e-5, thick * passed);
    const tR = Math.max(spec.caliper, thick - tL);
    const top = spec.back + tR;
    block.scale.y = tR; block.position.y = spec.back + tR / 2;
    strays.forEach((o, i) => { o.position.y = tR * (0.18 + i * 0.21); });
    turned.visible = s.turned + s.turn > 0.5;
    turned.scale.y = tL;
    // Over the head of a pad the turned sheets slope from the crease down to the desk.
    const slope = spec.top ? Math.asin(clamp(top / W, 0, 0.5)) : 0;
    const gap = spec.top ? 0 : 0.012;
    over.position.set(-gap, spec.top ? top : 0, 0);
    over.rotation.z = slope;
    turned.position.set(-W / 2, (spec.top ? 0.0002 : 0) + tL / 2, 0);
    shape.x = -gap * smooth(s.turn);
    shape.y = lerp(top, spec.top ? top + tL : tL, s.turn) + 0.0003;
    shape.left = PI + slope;
    shape.arcRight = 0; shape.arcLeft = 0;
    const active = s.turn > 1e-4 && s.turn < 1 - 1e-4;
    leaf.pose(s.turn, shape);
    leaf.mesh.visible = active;
    leaf.pointAt(0.92 * W, 0.86, p3);
    pageCorner.position.fromArray(p3);
    pageNode.position.set(spec.top ? 0 : origin, top, spec.top ? -pageH / 2 : 0);
    live.leaf = s.turned + s.turn; live.thicknessLeft = tL; live.thicknessRight = tR; live.pageTop = top;
  }
  const corner = new T.Vector3();
  const api = {
    setReading(position = 0) {
      const x = clamp(position, 0, spec.leaves - 1), n = Math.floor(x + 1e-9), u = Math.max(0, x - n);
      if (s.turned !== n || s.turn !== u) { s.turned = n; s.turn = u; draw(); }
    },
    setPageTurn(u = 0) { const t = clamp(u, 0, 1); if (s.turn !== t) { s.turn = t; draw(); } },
    getLeafCornerWorld(u, out = corner) {
      leaf.pose(clamp(u, 0, 1), shape, false);
      const at = leaf.pointAt(0.92 * W, 0.86, p3);
      pile.updateWorldMatrix(true, false);
      out.set(at[0], at[1], at[2]).applyMatrix4(pile.matrixWorld);
      leaf.pose(s.turn, shape, false);
      return out;
    },
    leafPoint(l, v, out = new T.Vector3()) {
      leaf.pointAt(clamp(l, 0, W), clamp(v, 0, 1), p3);
      pile.updateWorldMatrix(true, false);
      return out.fromArray(p3).applyMatrix4(pile.matrixWorld);
    },
  };
  draw();
  turned.visible = false;
  tagProp(g, { id: name, key: Boolean(opts.key), held: Boolean(opts.held), com: 'measured', ...bodySpec(g, WRITTEN_VARIANTS[id]) });
  tagAnchors(g, {
    page: { node: pageNode, at: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1], leafWidth: pageW, leafHeight: pageH, grammage: spec.grammage, stiffness: spec.stiffness, openAngle: PI },
    grips: [
      { at: [-pageW / 2, (thick + spec.back) / 2, pageH * 0.12], y: [0, 0, 1], z: [-1, 0, 0], radius: 0.008, length: 0.08, hands: 2, role: 'support', handPose: 'book_hold', name: 'left' },
      { at: [pageW / 2, (thick + spec.back) / 2, pageH * 0.12], y: [0, 0, 1], z: [1, 0, 0], radius: 0.008, length: 0.08, hands: 2, role: 'support', handPose: 'book_hold', name: 'right' },
    ],
  });
  api.setReading(opts.reading ?? spec.reading);
  if (s.turned > 0) { turned.userData.nxNoCollide = false; refreshPropGeometry(g); }
  return expose(g, api, { pageRight: pageNode, page: pageNode, pageCorner, turningLeaf: pile }, {
    pageWidth: pageW, pageDepth: pageH, pageTop: thick + spec.back, lines, book: live, boundEdge: spec.top ? 'head' : 'none',
    paper: { leaves: spec.leaves, pages: spec.leaves * 2, leafWidth: pageW, leafHeight: pageH, grammage: spec.grammage, caliper: spec.caliper, stiffness: spec.stiffness, cover: sheafCover(spec) },
    use: { viewingDistance: [0.35, 0.42, 0.5], hands: 2, posture: spec.top ? 'flat on the desk, forearm across the sheet; the free hand lifts the lower corner and carries it over the top' : 'forearms on the desk, free hand steadies the sheet; finished sheets go to the left-hand pile' },
  });
}
const sheafCover = (spec) => (spec.back ? spec.leaf[0] * spec.leaf[1] * spec.back * densityOf('cardboard') + 0.012 : 4 * spec.leaf[0] * spec.leaf[1] * spec.grammage);

// ── Scrolls ──────────────────────────────────────────────────────────────────

const SCROLLS = {
  'book.papyrus_roll': { length: 6.4, height: 0.24, grammage: 0.16, caliper: 2.6e-4, winding: 3.4e-4, stiffness: 4e-3, core: 0.007, page: 'papyrus', column: 0.19, gap: 0.028, lines: 14, seam: 0.32 },
  'book.parchment_scroll': { length: 7.34, height: 0.262, grammage: 0.26, caliper: 2.4e-4, winding: 3e-4, stiffness: PARCHMENT_D, core: 0.008, page: 'parchment', column: 0.115, gap: 0.022, lines: 22, seam: 0.43 },
};

/**
 * Radius of a roll holding `length` metres around a `core`, one turn every `winding` metres. Hand
 * winding leaves air between the turns, so `winding` exceeds the thickness of the sheet.
 */
export const rollRadius = (length, winding, core) => Math.sqrt(core * core + (winding * Math.max(0, length)) / PI);

/**
 * Horizontal scroll read between two rolls. `setScroll(start, span)` lays `span` metres open from
 * `start` metres into the text: the left roll holds `start`, the right roll the rest, so the sheet
 * never gains or loses length. `anchors.rollLeft` and `rollRight` follow the rolls.
 */
export function createScroll(K, parent, opts = {}) {
  const id = pick(SCROLLS, opts.variant || 'papyrus_roll', 'createScroll');
  const spec = SCROLLS[id];
  const { length: L, height: H, caliper, winding, core } = spec;
  const name = uid('Scroll', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const m = stock(K);
  const sheet = m[spec.page];
  const dark = K.mat(new T.Color(sheet.color).lerp(new T.Color('#1C140D'), 0.55), 0.95, 0, { name: 'rollHollow' });
  const roll = (side) => {
    const o = K.dynamic(g, `${name}.roll.${side}`);
    const body = K.cyl(o, sheet, 0, 0, 0, 1, H, 40);
    body.rotation.x = HALF;
    body.name = `${name}.roll`;
    // Turns of the sheet read as two fine steps on each end, round a dark hollow.
    const ends = K.dynamic(o, `${name}.ends.${side}`);
    for (const z of [-1, 1]) {
      const hollow = K.cyl(ends, dark, 0, 0, z * (H / 2 + 0.0004), core * 0.8, 0.0012, 20);
      hollow.rotation.x = HALF;
      hollow.name = `${name}.hollow`;
    }
    return { o, body, ends };
  };
  const rolls = [roll('left'), roll('right')];
  const flat = K.box(g, sheet, 0, caliper / 2, 0, 1, caliper, H);
  flat.name = `${name}.open`;
  flat.userData.nxDynamic = true;
  // Loose edge that shows on each roll where the sheet comes round.
  const lip = [0, 1].map((i) => { const o = K.box(g, sheet, 0, 0, 0, 0.0016, 0.0011, H + 0.0006); o.name = `${name}.lip`; o.userData.nxDynamic = true; o.userData.nxNoCollide = true; o.visible = i > 0; return o; });

  const ink = new T.Color(sheet.color).lerp(new T.Color(K.m.ink2.color), 0.68);
  const rubric = new T.Color('#7E3B28');
  const seam = new T.Color(sheet.color).lerp(new T.Color('#3B2A18'), 0.3);
  const text = createQuadLayer(K, g, `${name}.print.0`, overlay('#FFFFFF'), 900);
  // Eleven columns of `[line, from, to]` triples repeat along the sheet.
  const columns = Array.from({ length: 11 }, (_, c) => {
    const out = [];
    for (let i = 0; i < spec.lines; i++) {
      const end = 0.9 + 0.1 * hash01('column', c * 53 + i);
      for (let k = 0, u = 0; u < end - 0.03; k++) {
        const len = Math.min(end - u, 0.1 + 0.2 * hash01('sign', c * 911 + i * 17 + k));
        out.push(i, u, u + len);
        u += len + 0.03;
      }
    }
    return Float64Array.from(out);
  });
  // Bar between two places along the sheet, cut off at the edges of the open part.
  function bar(from, to, z, h) {
    const a = Math.max(from, s.start), b = Math.min(to, s.start + s.span);
    if (b - a < 1e-4) return;
    const shift = -s.start - s.span / 2;
    setBar(text, a + shift, b + shift, caliper + 0.0002, z, h);
    text.push();
  }
  const pageNode = K.anchor(g, `${name}.page`);
  const s = { start: -1, span: -1 };
  const live = { start: 0, span: 0, left: 0, right: L, radiusLeft: core, radiusRight: 0, length: L };

  function draw() {
    const { start, span } = s;
    const rest = L - start - span;
    const rl = rollRadius(start, winding, core), rr = rollRadius(rest, winding, core);
    const half = span / 2;
    const place = (r, x, radius, held) => {
      r.o.position.set(x, radius + (span > 0 ? caliper : 0), 0);
      const drawn = held ? radius : 1e-4;
      r.body.scale.set(drawn, 1, drawn);
      r.o.visible = held;
    };
    // A roll thinner than one turn round the core has not begun: its end simply lies flat.
    place(rolls[0], -half, rl, start > 2 * PI * core * 0.5);
    place(rolls[1], half, rr, rest > 2 * PI * core * 0.5);
    flat.visible = span > 1e-4;
    flat.scale.x = Math.max(1e-4, span);
    const turnsL = start / (PI * (rl + core)), turnsR = rest / (PI * (rr + core));
    rolls[0].ends.rotation.z = -2 * PI * (turnsL % 1);
    rolls[1].ends.rotation.z = 2 * PI * (turnsR % 1);
    lip[0].visible = false;
    lip[1].visible = span < 1e-4;
    lip[1].position.set(rr * 0.72, 2 * rr * 0.848, 0);
    lip[1].rotation.z = -0.77;

    text.begin();
    if (span > 0.01) {
      const pitch = spec.column + spec.gap;
      setTone(text, seam);
      for (let i = Math.max(1, Math.floor(start / spec.seam)); i * spec.seam < start + span; i++) bar(i * spec.seam - 0.0009, i * spec.seam + 0.0009, 0, H * 0.995);
      const band = H * 0.76, line = band / spec.lines;
      for (let c = Math.max(0, Math.floor((start - 0.06) / pitch)); 0.06 + c * pitch < start + span; c++) {
        const x0 = 0.06 + c * pitch;
        const words = columns[c % columns.length];
        for (let k = 0; k < words.length; k += 3) {
          const i = words[k];
          if (k === 0 || i !== words[k - 3]) setTone(text, i === 0 && c % 3 === 0 ? rubric : ink);
          bar(x0 + words[k + 1] * spec.column, x0 + words[k + 2] * spec.column, -band / 2 + (i + 0.5) * line, line * 0.4);
        }
      }
    }
    text.end();
    pageNode.position.set(-half, caliper, 0);
    live.start = start; live.span = span; live.left = start; live.right = rest; live.radiusLeft = rl; live.radiusRight = rr;
  }
  const api = {
    setScroll(start = 0, span = 0) {
      const w = clamp(span, 0, L), a = clamp(start, 0, L - w);
      if (a === s.start && w === s.span) return;
      s.start = a; s.span = w;
      draw();
    },
  };
  api.setScroll(0, 0);
  tagProp(g, { id: name, key: Boolean(opts.key), held: Boolean(opts.held), com: 'measured', ...bodySpec(g, WRITTEN_VARIANTS[id]) });
  tagAnchors(g, {
    page: { node: pageNode, at: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1], leafWidth: L, leafHeight: H, grammage: spec.grammage, stiffness: spec.stiffness, openAngle: PI },
    grips: [
      { node: rolls[1].o, at: [0, 0, H * 0.18], y: [0, 0, 1], z: [1, 0, 0], radius: rollRadius(L, winding, core), length: 0.09, hands: 2, role: 'support', handPose: 'cup_cradle', name: 'rightRoll' },
      { node: rolls[0].o, at: [0, 0, H * 0.18], y: [0, 0, 1], z: [-1, 0, 0], radius: rollRadius(L / 2, winding, core), length: 0.09, hands: 2, role: 'support', handPose: 'cup_cradle', name: 'leftRoll' },
    ],
  });
  if (opts.span) { api.setScroll(opts.start ?? 0, opts.span); refreshPropGeometry(g); }
  return expose(g, api, { rollLeft: rolls[0].o, rollRight: rolls[1].o, page: pageNode, pageRight: pageNode }, {
    length: L, sheetHeight: H, winding, core, scroll: live, column: spec.column + spec.gap, firstColumn: 0.06,
    paper: { leaves: 1, pages: 1, leafWidth: L, leafHeight: H, grammage: spec.grammage, caliper, stiffness: spec.stiffness, cover: 0 },
    use: { viewingDistance: [0.35, 0.42, 0.55], hands: 2, posture: 'both hands on the rolls, palms outward; the sheet keeps its curl and needs holding or weights' },
  });
}

// ── Newspaper ────────────────────────────────────────────────────────────────

// Loosely folded newsprint: each leaf takes up nearly twice its own thickness.
const PAPER = { leaf: [0.3745, 0.597], leaves: 24, grammage: 0.045, caliper: 7e-5, spacing: 1.3e-4, stiffness: 6e-5 };

/**
 * Broadsheet. `setUnfold(u)`: 0 folded across the middle, 1 the front page open in full, 2 the centre
 * spread laid flat. `setHeld(h)`: 0 lying with natural crease loft and table waves, 1 held by its outer
 * edges with sag between the hands and soft newsprint droop. The second fold only opens once the first
 * is out, and while the lower half swings from underneath the paper rises clear of the desk.
 */
export function createNewspaper(K, parent, opts = {}) {
  const { leaf: [W, H], leaves, caliper } = PAPER;
  const hh = H / 2;
  const name = uid('Newspaper', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const m = stock(K);
  const half = (leaves * PAPER.spacing) / 2;
  const body = K.dynamic(g, `${name}.body`);
  const front = K.dynamic(body, `${name}.front`, -W / 2, half, 0);
  const NX = 12, NZ = 8;
  const swings = [];
  // Back (i=0) and front (i=1) halves of the gathering, each hinged at the horizontal cross fold.
  const layers = [[body, -W / 2, 0], [front, 0, 0]].map(([p, x, y], i) => {
    const upper = K.anchor(p, `${name}.upper.${i}`, x, y, 0);
    const upperSlab = createCurvedSlab(K, upper, `${name}.sheet`, m.newsprint, NX, NZ);
    // Both lower halves turn about the under side of the cross fold, so the front page ends outermost.
    const lower = K.dynamic(p, `${name}.lower.${i}`, x, -i * half, 0);
    const lowerSlab = createCurvedSlab(K, lower, `${name}.sheet`, m.newsprint, NX, NZ);
    swings.push(lower);
    return { upper, lower, upperSlab, lowerSlab, lift: i * half, index: i };
  });

  const ink = new T.Color(m.newsprint.color).lerp(new T.Color(K.m.ink2.color), 0.62);
  const faint = new T.Color(m.newsprint.color).lerp(new T.Color(K.m.ink2.color), 0.34);
  const creaseTone = new T.Color(m.newsprint.color).lerp(new T.Color('#3B2F22'), 0.14);
  const edgeTone = new T.Color(m.newsprint.color).lerp(new T.Color('#2A2118'), 0.44);
  const tones = [ink, faint, creaseTone];
  const paint = overlay('#FFFFFF');

  // Pre-build subdivided bar tables per page half so print conforms to the curved sheet with zero alloc.
  const buildPageRecords = (pair, pageIndex, up, onTop) => {
    const specs = [[], []]; // [upperBars, lowerBars]
    const pushSeg = (halfIdx, x0, x1, z0, z1, toneIdx) => {
      const lx0 = up ? x0 : W - x1;
      const lx1 = up ? x1 : W - x0;
      const nx = Math.max(1, Math.ceil((lx1 - lx0) / 0.024));
      const nz = Math.max(1, Math.ceil((z1 - z0) / 0.024));
      for (let j = 0; j < nz; j++) {
        const za = lerp(z0, z1, j / nz) - hh;
        const zb = lerp(z0, z1, (j + 1) / nz) - hh;
        for (let i = 0; i < nx; i++) {
          specs[halfIdx].push(lerp(lx0, lx1, i / nx), lerp(lx0, lx1, (i + 1) / nx), za, zb, toneIdx);
        }
      }
    };
    const bar = (x0, x1, z0, z1, toneIdx) => {
      for (let i = 0; i < 2; i++) {
        const a = Math.max(z0, i ? hh : 0), b = Math.min(z1, i ? H : hh);
        if (b - a >= 1e-5) pushSeg(i, x0, x1, a, b, toneIdx);
      }
    };
    const u = W / 100;
    const cols = 5;
    const colW = (W - 8 * u) / cols;
    // Soft crease-shadow depth strips along spine fold (x near 0) and horizontal cross fold (z near hh).
    pushSeg(0, 0.0005, 0.009, 0.004, hh - 0.002, 2);
    pushSeg(1, 0.0005, 0.009, hh + 0.002, H - 0.004, 2);
    pushSeg(0, 0.004, W - 0.004, hh - 0.0055, hh - 0.0005, 2);
    pushSeg(1, 0.004, W - 0.004, hh + 0.0005, hh + 0.0055, 2);
    if (pageIndex === 0) { bar(18 * u, 82 * u, 3.4 * u, 10.4 * u, 0); bar(4 * u, 96 * u, 13 * u, 13.4 * u, 0); }
    const start = pageIndex === 0 ? 17 * u : 6 * u;
    bar(4 * u, (pageIndex === 0 ? 76 : 58) * u, start, start + 4.2 * u, 0);
    if (pageIndex === 0) bar(4 * u, 58 * u, start + 6 * u, start + 9 * u, 0);
    const text = start + (pageIndex === 0 ? 12 : 8) * u;
    const box = pageIndex === 0 ? [2, 4.94, text, text + 34 * u] : [0, 1.94, H * 0.55, H * 0.55 + 30 * u];
    bar(4 * u + box[0] * colW, 4 * u + box[1] * colW, box[2], box[3], 1);
    for (let c = 0; c < cols; c++) {
      for (let z = text; z < H - 6 * u; z += 2.7 * u) {
        if (c >= box[0] && c < box[1] && z > box[2] - 2 * u && z < box[3] + 1.4 * u) continue;
        if (hash01('gap', pageIndex * 7 + c * 131 + Math.round(z * 900)) > 0.955) continue;
        bar(4 * u + c * colW, 4 * u + (c + 0.9 - 0.25 * (hash01('news', c * 71 + Math.round(z * 1000)) > 0.85 ? 1 : 0)) * colW, z, z + 0.95 * u, 1);
      }
    }
    return [0, 1].map((halfIdx) => {
      const host = halfIdx ? pair.lower : pair.upper;
      const data = Float64Array.from(specs[halfIdx]);
      const quadCount = data.length / 5;
      const quadLayer = createQuadLayer(K, host, `${name}.print.${pageIndex}.${halfIdx}`, paint, Math.max(16, quadCount));
      return { pair, halfIdx, onTop, data, count: quadCount, layer: quadLayer };
    });
  };
  const pageMeshes = [
    ...buildPageRecords(layers[1], 0, true, true),
    ...buildPageRecords(layers[1], 1, false, false),
    ...buildPageRecords(layers[0], 2, true, true),
  ];

  // Layered multi-sheet edge lines along the outer fore-edge and head/foot edges of each half-pack.
  const edgeLayers = layers.flatMap((pair) => [0, 1].map((halfIdx) =>
    createQuadLayer(K, halfIdx ? pair.lower : pair.upper, `${name}.edges.${pair.index}.${halfIdx}`, paint, (NX + NZ) * 4),
  ));

  const pageNode = K.anchor(body, `${name}.page`, -W / 2, 2 * half, 0);
  const live = { unfold: 0, held: 0, rise: 0, width: W, height: hh, crestHeight: 2 * half };
  const s = { unfold: -1, held: -1 };

  // World-up wave, soft fold crest, and held sag/droop evaluated cleanly at (u, v) in [0, 1]^2.
  // Boundary-continuous along both u=0 (spine fold) and v=0 (cross fold) so halves never split.
  function drapeOffset(layerIdx, isLower, u, v, openCross, spreadW, held) {
    const onTable = 1 - held;
    // Residual horizontal cross-fold tent ridge (peaks softly along z = 0 when opened).
    const crossRidge = openCross * onTable * 0.0034 * Math.exp(-v * 4.8) * (1 - 0.12 * u);
    // Soft vertical spine crease: rounded multi-sheet loft when folded, arch crest when spread open.
    const spineFoldLoft = (1 - spreadW) * onTable * (layerIdx ? 0.0020 : 0.0006) * Math.exp(-u * 5.2);
    const spineSpreadArch = spreadW * onTable * 0.0068 * Math.exp(-u * 4.2) * (1 - 0.12 * v);
    // Gentle broadsheet table waves: soft organic drape & corner lift on the oak surface.
    const foldCornerLift = (1 - openCross) * onTable * (layerIdx ? 0.0018 : 0.0005) * (u * u * 0.65 + 0.35) * (v * v);
    const tableWave = openCross * onTable * (
      0.0028 * Math.sin(PI * u) * Math.sin(PI * v * 0.88) +
      0.0032 * u * u * (0.25 + 0.75 * v * v) * (isLower ? 0.85 : 1.08) +
      (layerIdx ? 0.0007 * (1 - spreadW) * Math.sin(PI * u) : 0)
    );
    // Held in two hands at the outer edges: anchored cleanly along the folded spine (u = 0) so both
    // halves stay joined at any dihedral angle, curving toward the reader at the held edges (u = 1)
    // while the free upper corners droop naturally under gravity.
    const heldSag = held * (0.024 * spreadW + 0.008 * (1 - spreadW)) * Math.pow(u, 1.45) * (0.72 + 0.28 * (1 - v));
    const heldDroop = -held * openCross * (isLower ? 0.018 : 0.064) * Math.pow(v, 2.05) * (0.04 + 0.96 * Math.pow(u, 0.8));
    const heldFoldSoft = held * 0.0025 * Math.exp(-u * 5.5) * (1 - spreadW);
    return crossRidge + spineFoldLoft + spineSpreadArch + foldCornerLift + tableWave + heldSag + heldDroop + heldFoldSoft;
  }

  function fillSlab(layer, isLower, openCross, spreadW, held, upSign) {
    const slab = isLower ? layer.lowerSlab : layer.upperSlab;
    const baseY = isLower ? layer.lift : 0;
    const zSign = isLower ? 1 : -1;
    const { top, bot, cols } = slab;
    for (let j = 0; j <= NZ; j++) {
      const z = isLower ? (j / NZ) * hh : -hh + (j / NZ) * hh;
      const v = clamp(Math.abs(z) / hh, 0, 1);
      for (let i = 0; i <= NX; i++) {
        const u = i / NX;
        const x = u * W;
        const hWorld = drapeOffset(layer.index, isLower, u, v, openCross, spreadW, held);
        const yOff = baseY + upSign * hWorld;
        // Longitudinal foreshortening when upper newsprint edge droops under gravity in the hands.
        const droopDrop = held * openCross * (isLower ? 0.006 : 0.020) * Math.pow(v, 2.5);
        const zOut = z - zSign * droopDrop;
        const k = (j * cols + i) * 3;
        bot[k] = x; bot[k + 1] = yOff; bot[k + 2] = zOut;
        top[k] = x; top[k + 1] = yOff + half; top[k + 2] = zOut;
      }
    }
    slab.write();
  }

  const _pt = [0, 0, 0];
  function sampleSlab(slab, x, z, isLower, onTop, liftY, out) {
    const u = clamp(x / W, 0, 1);
    const vGrid = isLower ? clamp(z / hh, 0, 1) : clamp((z + hh) / hh, 0, 1);
    const fi = u * NX, fj = vGrid * NZ;
    const i0 = Math.min(NX - 1, Math.floor(fi)), j0 = Math.min(NZ - 1, Math.floor(fj));
    const ax = fi - i0, az = fj - j0;
    const src = onTop ? slab.top : slab.bot;
    const c = slab.cols;
    const k00 = (j0 * c + i0) * 3, k10 = k00 + 3, k01 = k00 + c * 3, k11 = k01 + 3;
    const w00 = (1 - ax) * (1 - az), w10 = ax * (1 - az), w01 = (1 - ax) * az, w11 = ax * az;
    out[0] = src[k00] * w00 + src[k10] * w10 + src[k01] * w01 + src[k11] * w11;
    out[1] = src[k00 + 1] * w00 + src[k10 + 1] * w10 + src[k01 + 1] * w01 + src[k11 + 1] * w11 + liftY;
    out[2] = src[k00 + 2] * w00 + src[k10 + 2] * w10 + src[k01 + 2] * w01 + src[k11 + 2] * w11;
  }

  function redrawPrint() {
    for (let r = 0; r < pageMeshes.length; r++) {
      const rec = pageMeshes[r];
      const slab = rec.halfIdx ? rec.pair.lowerSlab : rec.pair.upperSlab;
      const liftY = rec.onTop ? 0.00045 : -0.00045;
      const { layer, data, count } = rec;
      const v = layer.corners;
      layer.begin();
      for (let k = 0; k < count; k++) {
        const o = k * 5;
        const x0 = data[o], x1 = data[o + 1], z0 = data[o + 2], z1 = data[o + 3];
        setTone(layer, tones[data[o + 4]]);
        if (rec.onTop) {
          // CCW facing +Y in local slab frame.
          sampleSlab(slab, x0, z1, rec.halfIdx, true, liftY, _pt);
          v[0] = _pt[0]; v[1] = _pt[1]; v[2] = _pt[2];
          sampleSlab(slab, x1, z1, rec.halfIdx, true, liftY, _pt);
          v[3] = _pt[0]; v[4] = _pt[1]; v[5] = _pt[2];
          sampleSlab(slab, x1, z0, rec.halfIdx, true, liftY, _pt);
          v[6] = _pt[0]; v[7] = _pt[1]; v[8] = _pt[2];
          sampleSlab(slab, x0, z0, rec.halfIdx, true, liftY, _pt);
          v[9] = _pt[0]; v[10] = _pt[1]; v[11] = _pt[2];
        } else {
          // CCW facing -Y in local slab frame -> flips to WORLD +Y when front swings open by PI.
          sampleSlab(slab, x0, z1, rec.halfIdx, false, liftY, _pt);
          v[0] = _pt[0]; v[1] = _pt[1]; v[2] = _pt[2];
          sampleSlab(slab, x0, z0, rec.halfIdx, false, liftY, _pt);
          v[3] = _pt[0]; v[4] = _pt[1]; v[5] = _pt[2];
          sampleSlab(slab, x1, z0, rec.halfIdx, false, liftY, _pt);
          v[6] = _pt[0]; v[7] = _pt[1]; v[8] = _pt[2];
          sampleSlab(slab, x1, z1, rec.halfIdx, false, liftY, _pt);
          v[9] = _pt[0]; v[10] = _pt[1]; v[11] = _pt[2];
        }
        layer.push();
      }
      layer.end();
      recomputeNormals(layer.mesh.geometry);
    }
    // Fine multi-sheet edge lines along the fore-edge (i = NX) and outer head/foot edge.
    let eIdx = 0;
    const stripe = half * 0.14;
    for (let li = 0; li < layers.length; li++) {
      for (let hi = 0; hi < 2; hi++) {
        const slab = hi ? layers[li].lowerSlab : layers[li].upperSlab;
        const el = edgeLayers[eIdx++];
        const v = el.corners;
        el.begin();
        setTone(el, edgeTone);
        for (let line = 1; line <= 2; line++) {
          const f = line / 3;
          for (let j = 0; j < NZ; j++) {
            const ka = (j * slab.cols + NX) * 3, kb = ((j + 1) * slab.cols + NX) * 3;
            const ya = lerp(slab.bot[ka + 1], slab.top[ka + 1], f);
            const yb = lerp(slab.bot[kb + 1], slab.top[kb + 1], f);
            v[0] = slab.bot[ka] + 0.00018; v[1] = ya - stripe; v[2] = slab.bot[ka + 2];
            v[3] = slab.bot[kb] + 0.00018; v[4] = yb - stripe; v[5] = slab.bot[kb + 2];
            v[6] = slab.bot[kb] + 0.00018; v[7] = yb + stripe; v[8] = slab.bot[kb + 2];
            v[9] = slab.bot[ka] + 0.00018; v[10] = ya + stripe; v[11] = slab.bot[ka + 2];
            el.push();
          }
          const rowJ = hi ? NZ : 0;
          const dz = hi ? 0.00018 : -0.00018;
          for (let i = 0; i < NX; i++) {
            const ka = (rowJ * slab.cols + i) * 3, kb = ka + 3;
            const ya = lerp(slab.bot[ka + 1], slab.top[ka + 1], f);
            const yb = lerp(slab.bot[kb + 1], slab.top[kb + 1], f);
            v[0] = slab.bot[ka]; v[1] = ya - stripe; v[2] = slab.bot[ka + 2] + dz;
            v[3] = slab.bot[kb]; v[4] = yb - stripe; v[5] = slab.bot[kb + 2] + dz;
            v[6] = slab.bot[kb]; v[7] = yb + stripe; v[8] = slab.bot[kb + 2] + dz;
            v[9] = slab.bot[ka]; v[10] = ya + stripe; v[11] = slab.bot[ka + 2] + dz;
            el.push();
          }
        }
        el.end();
        recomputeNormals(el.mesh.geometry);
      }
    }
  }

  function draw() {
    const x = s.unfold;
    const held = s.held;
    const openCross = smooth(x);
    const spreadW = smooth(x - 1);
    const down = PI * (1 - openCross);
    // Held open in two hands, the two halves sit in a natural soft V-dihedral (~18 deg) rather than flat.
    const over = (PI - 0.32 * held * spreadW) * spreadW;
    for (const l of swings) l.rotation.x = down;
    front.rotation.z = over;

    const cDown = Math.cos(down);
    const cOver = Math.cos(over);
    // Keep curved slabs aligned with world-up across both folds; during mid-swing keep slabs nearly flat.
    const settledCross = Math.abs(cDown) > 0.85 ? (cDown >= 0 ? 1 : -1) : 0;
    const settledSpread = Math.abs(cOver) > 0.85 ? (cOver >= 0 ? 1 : -1) : 0;
    fillSlab(layers[0], false, openCross, spreadW, held, 1);
    fillSlab(layers[0], true, openCross, spreadW, held, settledCross);
    fillSlab(layers[1], false, openCross, spreadW, held, settledSpread);
    fillSlab(layers[1], true, openCross, spreadW, held, settledSpread * settledCross);
    redrawPrint();

    // Compute exact ground clearance so no part dips below y = 0 at any fold angle on the table.
    const baseRise = down > 1e-9 ? Math.max(hh * Math.sin(down) + 2 * half * Math.max(0, -cDown), 0) : 0;
    body.position.y = baseRise;
    if (held < 0.01) {
      // Check lowest Y in body frame analytically across the 4 slabs' extreme fold corners.
      let minY = Infinity, maxY = -Infinity;
      const checkSlab = (slab, yShift, flipX, flipZ) => {
        const arrA = slab.bot, arrB = slab.top;
        for (let k = 0; k < arrA.length; k += 3) {
          for (const arr of [arrA, arrB]) {
            const lx = arr[k], ly = arr[k + 1], lz = arr[k + 2];
            // Local lower swing rotation about X by `down`: y' = ly*cos(down) - lz*sin(down)
            const y1 = flipX ? ly * cDown - lz * Math.sin(down) : ly;
            const y2 = flipZ ? half - (y1 * cOver + lx * Math.sin(over)) : y1 + yShift;
            if (y2 < minY) minY = y2;
            if (y2 > maxY) maxY = y2;
          }
        }
      };
      checkSlab(layers[0].upperSlab, 0, false, false);
      checkSlab(layers[0].lowerSlab, 0, true, false);
      // front is at y = half, rotated by over about Z: world y = half + lx*sin(over) + y1*cos(over)
      const checkFront = (slab, isLower) => {
        const arrA = slab.bot, arrB = slab.top;
        const sDown = Math.sin(down), sOver = Math.sin(over);
        for (let k = 0; k < arrA.length; k += 3) {
          for (const arr of [arrA, arrB]) {
            const lx = arr[k], ly = arr[k + 1], lz = arr[k + 2];
            const y1 = isLower ? -half + ly * cDown - lz * sDown : ly;
            const y2 = half + lx * sOver + y1 * cOver;
            if (y2 < minY) minY = y2;
            if (y2 > maxY) maxY = y2;
          }
        }
      };
      checkFront(layers[1].upperSlab, false);
      checkFront(layers[1].lowerSlab, true);
      const lift = minY < 0 ? -minY : 0;
      body.position.y = Math.max(baseRise, lift);
      live.crestHeight = maxY - minY;
    }
    pageNode.position.y = lerp(2 * half, half, spreadW) + drapeOffset(1, false, 0.5, 0.5, openCross, spreadW, held);
    live.unfold = x;
    live.held = held;
    live.rise = body.position.y;
    live.width = W * (x > 1 ? 2 : 1);
    live.height = x > 0 ? H : hh;
  }

  function setUnfold(u = 0) {
    const x = clamp(u, 0, 2);
    if (x === s.unfold) return;
    s.unfold = x;
    draw();
  }
  function setHeld(u = 0) {
    const h = clamp(u, 0, 1);
    if (h === s.held) return;
    s.held = h;
    draw();
  }
  s.held = 0;
  setUnfold(0);
  tagProp(g, { id: name, key: Boolean(opts.key), held: Boolean(opts.held), com: 'measured', ...bodySpec(g, WRITTEN_VARIANTS['book.broadsheet_newspaper']) });
  tagAnchors(g, {
    page: { node: pageNode, at: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1], leafWidth: W, leafHeight: H, grammage: PAPER.grammage, stiffness: PAPER.stiffness, openAngle: PI },
    grips: [
      { node: front, at: [W, half / 2, -H * 0.1], y: [0, 0, 1], z: [1, 0, 0], radius: 0.006, length: 0.08, hands: 2, role: 'support', handPose: 'book_hold', name: 'left' },
      { node: body, at: [W / 2, half / 2, -H * 0.1], y: [0, 0, 1], z: [1, 0, 0], radius: 0.006, length: 0.08, hands: 2, role: 'support', handPose: 'book_hold', name: 'right' },
    ],
  });
  setHeld(opts.held ? 1 : 0);
  setUnfold(opts.unfold ?? 0);
  if (opts.unfold || opts.held) refreshPropGeometry(g);
  return expose(g, { setUnfold, setHeld }, { page: pageNode, front, lower: swings[1] }, {
    pageWidth: W, pageDepth: H, paperState: live, turn: { spread: [1, 1.25], refold: 6 },
    paper: { leaves, pages: leaves * 2, leafWidth: W, leafHeight: H, grammage: PAPER.grammage, caliper, stiffness: PAPER.stiffness, cover: 0 },
    use: { viewingDistance: [0.4, 0.5, 0.65], hands: 2, posture: 'arms abducted, both outer edges held, the whole head scans the wide sheet' },
  });
}

// ── Tablets ──────────────────────────────────────────────────────────────────

const CLAY = {
  'book.clay_letter': { size: [0.03, 0.049, 0.017], lines: 7, wedge: 0.0024 },
  'book.clay_tablet_large': { size: [0.102, 0.089, 0.036], lines: 12, wedge: 0.0034 },
};

/** Pillow-shaped clay tablet, `size` as width, depth and thickness, with impressed wedges in lines. */
export function createInscribedClay(K, parent, opts = {}) {
  const id = pick(CLAY, opts.variant || 'clay_letter', 'createInscribedClay');
  const spec = CLAY[id];
  const [w, d, h] = spec.size;
  const name = uid('InscribedClay', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const m = stock(K);
  const turn = K.group(g);
  turn.rotation.x = -HALF;
  const r = Math.min(w, d) * 0.2;
  const step = [[0, 0.8, 0.8], [0.09, 0.9, 1], [0.28, 0.985, 1], [0.5, 1, 1], [0.72, 0.985, 1], [0.91, 0.9, 1], [1, 0.8, 0.9]];
  loft(K, turn, m.clay, step.map(([z, k, q]) => ({ z: z * h, w: w * k, h: d * k, r: r * q })), { crease: 1.1 }).name = `${name}.body`;
  // Each wedge is a sunken triangle with a tail, darker than the face around it.
  const paint = new T.Color(m.clay.color).lerp(new T.Color('#1E140D'), 0.62);
  const marks = createQuadLayer(K, g, `${name}.print.0`, overlay('#FFFFFF'), 640);
  marks.begin();
  setTone(marks, paint);
  const fw = w * 0.74, fd = d * 0.74, pitch = fd / spec.lines;
  const y = h + 0.00012;
  for (let i = 0; i < spec.lines; i++) {
    const z = -fd / 2 + (i + 0.5) * pitch;
    for (let k = 0, x = -fw / 2; x < fw / 2 - spec.wedge; k++) {
      const key = i * 61 + k;
      const long = spec.wedge * (0.9 + 0.9 * hash01('long', key));
      const across = hash01('turn', key) > 0.42;
      const head = Math.min(spec.wedge * 0.72, pitch * 0.42);
      const add = (pts) => { pts.forEach(([px, pz], c) => { marks.corners[c * 3] = px; marks.corners[c * 3 + 1] = y; marks.corners[c * 3 + 2] = pz; }); marks.push(); };
      if (across) add([[x, z + head / 2], [x + long * 1.2, z + head * 0.06], [x + long * 1.2, z - head * 0.06], [x, z - head / 2]]);
      else add([[x + head * 0.44, z + pitch * 0.42], [x + head * 0.56, z + pitch * 0.42], [x + head, z - pitch * 0.34], [x, z - pitch * 0.34]]);
      x += (across ? long * 1.2 : head) + spec.wedge * (0.25 + 0.5 * hash01('space', key));
    }
  }
  marks.end();
  const pageNode = K.anchor(g, `${name}.page`, -w / 2, h, 0);
  tagProp(g, { id: name, key: Boolean(opts.key), held: Boolean(opts.held), com: 'measured', ...bodySpec(g, WRITTEN_VARIANTS[id]) });
  tagAnchors(g, {
    grips: { at: [0, h * 0.45, d * 0.1], y: [0, 0, 1], z: [0, -1, 0], radius: w / 2, length: Math.min(0.08, d * 0.8), hands: 1, role: 'support', handPose: 'cup_cradle', name: 'palm' },
  });
  return expose(g, {}, { page: pageNode }, {
    width: w, depth: d, thickness: h, face: [fw, fd],
    use: { viewingDistance: [0.25, 0.32, 0.4], hands: 1, posture: 'in one palm, turned to the light so the wedges throw shadows' },
  });
}

const WAX = { leaf: [0.149, 0.237, 0.0112], leaves: 5, rim: 0.013, recess: 0.0028 };

/**
 * Polyptych of wood leaves with sunken black wax, laced at the left edge. `setOpen(angle)` swings the
 * first leaf over; the facing pair is written on with the pointed end of a stylus, erased with the flat.
 */
export function createWaxTablets(K, parent, opts = {}) {
  const { leaf: [W, D, t], leaves, rim, recess } = WAX;
  const name = uid('WaxTablets', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const m = stock(K);
  const wood = m.oak;
  const pitch = t + 0.0002;
  const panel = (p, y, waxUp, waxDown) => {
    const core = t - (waxUp ? recess : 0) - (waxDown ? recess : 0);
    const y0 = y + (waxDown ? recess : 0);
    K.boxOn(p, wood, W / 2, y0, 0, W, core, D).name = `${name}.panel`;
    for (const [on, yb] of [[waxUp, y0 + core], [waxDown, y]]) {
      if (!on) continue;
      for (const s of [-1, 1]) {
        K.boxOn(p, wood, W / 2, yb, s * (D / 2 - rim / 2), W, recess, rim).name = `${name}.rim`;
        K.boxOn(p, wood, W / 2 + s * (W / 2 - rim / 2), yb, 0, rim, recess, D - 2 * rim).name = `${name}.rim`;
      }
      K.boxOn(p, m.waxBlack, W / 2, yb === y ? yb + recess * 0.35 : yb, 0, W - 2 * rim, recess * 0.65, D - 2 * rim).name = `${name}.wax`;
    }
  };
  for (let i = 0; i < leaves - 1; i++) panel(g, i * pitch, i === leaves - 2, false);
  const hingeY = (leaves - 1) * pitch;
  const cover = K.dynamic(g, `${name}.cover`, -0.0012, hingeY, 0);
  const shift = K.group(cover, 0.0012, 0, 0);
  panel(shift, 0, false, true);
  for (const z of [-D * 0.28, D * 0.28]) {
    const loop = K.ring(g, m.leather, -0.0012, (leaves * pitch) / 2, z, (leaves * pitch) / 2 - 0.0014, 0.0013, 20, 6);
    loop.rotation.set(0, 0, 0);
    loop.scale.set(0.34, 1, 1);
    loop.name = `${name}.thong`;
  }
  const max = PI;
  const pageNode = K.anchor(g, `${name}.page`, 0, hingeY - 0.0002 - recess * 0.35, 0);
  let angle = -1;
  function setOpen(a = 0) {
    const q = clamp(a, 0, max);
    if (q === angle) return;
    angle = q;
    cover.rotation.z = q;
  }
  setOpen(0);
  tagProp(g, { id: name, key: Boolean(opts.key), com: 'measured', ...bodySpec(g, WRITTEN_VARIANTS['book.wax_tablets']) });
  const leafMass = g.userData.nx.physics.mass / leaves;
  tagAnchors(g, {
    page: { node: pageNode, at: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1], leafWidth: W, leafHeight: D, grammage: leafMass / (W * D), stiffness: 40, openAngle: PI },
    // Looking along the hinge line toward the reader, the free edge comes up and over.
    hinge: { at: [-0.0012, hingeY, 0], x: [1, 0, 0], y: [0, 0, -1], z: [0, 1, 0], min: 0, max, width: W, mass: leafMass, inertia: (leafMass * W * W) / 3, friction: 0.02, name: 'cover' },
    grips: [
      { at: [W, hingeY / 2, 0], y: [0, 0, 1], z: [1, 0, 0], radius: hingeY / 2, length: 0.09, hands: 1, role: 'support', handPose: 'book_hold', name: 'foreEdge' },
      { node: cover, at: [W, t / 2, 0], y: [0, 0, 1], z: [1, 0, 0], radius: t / 2, length: 0.07, hands: 1, role: 'operate', handPose: 'book_hold', name: 'cover' },
    ],
  });
  setOpen(opts.open ?? 0);
  if (opts.open) refreshPropGeometry(g);
  const lines = Array.from({ length: 9 }, (_, i) => ({ x0: rim + 0.006, z: -D / 2 + rim + 0.022 + i * 0.0205, length: W - 2 * rim - 0.012 }));
  return expose(g, { setOpen }, { page: pageNode, pageRight: pageNode, cover, coverEdge: K.anchor(cover, `${name}.coverEdge`, W * 0.96, t / 2, 0) }, {
    pageWidth: W, pageDepth: D, waxDepth: recess * 0.65, field: [W - 2 * rim, D - 2 * rim], lines, maxOpen: max,
    use: { viewingDistance: [0.3, 0.38, 0.5], hands: 1, posture: 'on the knee or in the crook of the arm, stylus pressed into the wax' },
  });
}

// ── Index cards ──────────────────────────────────────────────────────────────

const CARDS = { size: [0.127, 0.076, 0.00022], count: 360, shown: 40, grammage: 0.17 };

/**
 * Oak card box. `setLid(angle)` opens it backward, `setBrowse(i)` tips the cards in front of number
 * `i` toward the reader and `setCard(height)` draws that card up by `height` metres.
 */
export function createIndexCardBox(K, parent, opts = {}) {
  const [cw, ch] = CARDS.size;
  const name = uid('IndexCardBox', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const m = stock(K);
  const wall = 0.008, w = cw + 0.008 + 2 * wall, d = 0.205, h = 0.066, lidH = 0.03;
  K.boxOn(g, m.oak, 0, 0, 0, w, 0.007, d).name = `${name}.floor`;
  for (const s of [-1, 1]) {
    K.boxOn(g, m.oak, s * (w / 2 - wall / 2), 0.007, 0, wall, h - 0.007, d).name = `${name}.wall`;
    K.boxOn(g, m.oak, 0, 0.007, s * (d / 2 - wall / 2), w - 2 * wall, h - 0.007, wall).name = `${name}.wall`;
  }
  K.box(g, m.brass, 0, 0.035, d / 2 + 0.0008, 0.052, 0.022, 0.0018).name = `${name}.label`;
  K.box(g, m.paper, 0, 0.035, d / 2 + 0.0018, 0.044, 0.014, 0.0008).name = `${name}.label`;
  const lid = K.dynamic(g, `${name}.lid`, 0, h, -d / 2);
  K.boxOn(lid, m.oak, 0, lidH - 0.007, d / 2, w, 0.007, d).name = `${name}.lidTop`;
  for (const s of [-1, 1]) {
    K.boxOn(lid, m.oak, s * (w / 2 - wall / 2), 0.0004, d / 2, wall, lidH - 0.0074, d).name = `${name}.lidWall`;
    K.boxOn(lid, m.oak, 0, 0.0004, d / 2 + s * (d / 2 - wall / 2), w - 2 * wall, lidH - 0.0074, wall).name = `${name}.lidWall`;
  }
  for (const s of [-1, 1]) K.rod(g, m.brass, [s * 0.045 - 0.014, h, -d / 2 - 0.0016], [s * 0.045 + 0.014, h, -d / 2 - 0.0016], 0.0022, 10).name = `${name}.hinge`;

  // Forty slabs stand for the cards; each leans on the one behind it.
  const slabs = [];
  const per = CARDS.count / CARDS.shown;
  const run = d - 2 * wall - 0.052;
  const zBack = -d / 2 + wall + 0.012;
  const stepZ = run / CARDS.shown;
  for (let i = 0; i < CARDS.shown; i++) {
    const o = K.dynamic(g, `${name}.cards.${i}`, 0, 0.0072, zBack + i * stepZ);
    const guide = i % 8 === 4;
    K.boxOn(o, guide ? m.clothBlue : m.white, 0, 0, 0, cw, ch, per * CARDS.size[2]).name = `${name}.${guide ? 'guide' : 'card'}`;
    if (guide) K.boxOn(o, m.clothBlue, (((i / 8) | 0) - 2) * 0.023, ch - 0.0005, 0, 0.022, 0.0095, 0.0009).name = `${name}.tab`;
    slabs.push(o);
  }
  const s = { browse: -1, card: 0 };
  function draw() {
    const pickAt = clamp(s.browse / per, 0, CARDS.shown - 1e-6);
    const at = Math.floor(pickAt);
    for (let i = 0; i < slabs.length; i++) {
      // Cards ahead of the gap lean forward, the rest lean back against the pile.
      const ahead = s.browse < 0 ? 0 : clamp(i - pickAt + 0.5, 0, 1);
      slabs[i].rotation.x = lerp(-0.13, 0.36, ahead);
      slabs[i].position.z = zBack + i * stepZ + ahead * 0.018;
      slabs[i].position.y = 0.0072 + (s.browse >= 0 && i === at ? s.card : 0);
    }
  }
  const api = {
    setLid(angle = 0) { lid.rotation.x = -clamp(angle, 0, 1.9); },
    setBrowse(i = -1) { if (s.browse !== i) { s.browse = i; draw(); } },
    setCard(height = 0) { const c = clamp(height, 0, ch); if (s.card !== c) { s.card = c; draw(); } },
    cardPoint(i, out = new T.Vector3()) {
      const o = slabs[Math.floor(clamp(i / per, 0, CARDS.shown - 1e-6))];
      o.updateWorldMatrix(true, false);
      return out.set(cw * 0.3, ch, 0).applyMatrix4(o.matrixWorld);
    },
  };
  draw();
  tagProp(g, { id: name, key: Boolean(opts.key), com: 'measured', ...bodySpec(g, WRITTEN_VARIANTS['book.index_card_box']) });
  const lidMass = 0.24;
  tagAnchors(g, {
    hinge: { at: [0, h, -d / 2], x: [0, 0, 1], y: [1, 0, 0], min: 0, max: 1.9, width: d, mass: lidMass, inertia: (lidMass * d * d) / 3, friction: 0.05, name: 'lid' },
    grips: [
      { at: [0, 0.03, 0], y: [0, 0, 1], z: [0, -1, 0], radius: w / 2, length: 0.09, hands: 2, role: 'support', handPose: 'cup_cradle', name: 'base' },
      { node: lid, at: [0, lidH / 2, d], y: [1, 0, 0], z: [0, 0, 1], radius: 0.012, length: 0.06, hands: 1, role: 'operate', handPose: 'book_hold', name: 'lid' },
    ],
  });
  api.setLid(opts.lid ?? 0);
  api.setBrowse(opts.browse ?? -1);
  if (opts.lid || opts.browse !== undefined) refreshPropGeometry(g);
  return expose(g, api, { lid }, {
    width: w, depth: d, height: h + lidH, cards: CARDS.count, cardSize: [cw, ch],
    use: { viewingDistance: [0.35, 0.45, 0.6], hands: 2, posture: 'one hand holds the place, the fingertips of the other walk the top edges' },
  });
}

export const WRITTEN_CATALOG = Object.freeze({
  createCodex, createCoilNotebook, createSheaf, createScroll, createNewspaper, createInscribedClay, createWaxTablets, createIndexCardBox,
});

/** Citations used by the written-media rows on top of the shared registry. */
export const WRITTEN_SOURCES = Object.freeze({
  MET322126: 'The Metropolitan Museum of Art, object 322126: cuneiform letter, 7th-4th century BCE (3.0 x 4.9 x 1.7 cm)',
  MET321994: 'The Metropolitan Museum of Art, object 321994: cuneiform tablet, about 157 BCE (10.2 x 8.9 x 3.6 cm)',
  MET473393: 'The Metropolitan Museum of Art, object 473393: set of wax tablets, Egypt, 500-700 (leaf 14.9 x 23.7 x 1.1 cm)',
  VAM1391971: 'Victoria and Albert Museum, item O1391971: book of hours, Paris, about 1405-15 (page 15 x 21 cm)',
  VAM1397689: 'Victoria and Albert Museum, item O1397689: printed folio, London, 1623 (height 33.4 cm, spine 5.5 cm)',
  VAM1827775: 'Victoria and Albert Museum, item O1827775: bound notebook, 1870-1912 (14 x 21 cm)',
  AMIATINUS: 'Encyclopaedia entry, Codex Amiatinus (49 x 34 x 18 cm, 34 kg, 1030 leaves; secondary source)',
  PRESS1455: 'Encyclopaedia entry, two-column Latin Bible printed in Mainz about 1455 (Bodleian copy, leaf 40 x 28.6 cm)',
  ISAIAH: 'Encyclopaedia entry, Isaiah Scroll (7.34 m of parchment in 17 sheets, 25.3-27 cm high)',
  PAPYRUS: 'Brooklyn Museum conservation notes, The Egyptian papyrus book (20 sheets to a roll, heights 20-41 cm)',
  UKBOOK: 'UK trade guide to standard book sizes (A and B format, demy, royal)',
  NEWSFORMAT: 'Encyclopaedia entry, Newspaper format (broadsheet spread 597 x 749 mm)',
  BULK: 'Print-production guide, spine width from grammage and bulk (uncoated 1.20-1.22 cm^3/g)',
});

const paperRow = ({ id, size, kg, lo = kg * 0.75, hi = kg * 1.3, factory, src, dimBasis = 'rec', massBasis = 'calc', massSrc, body, ...row }) => ({
  status: 'reconstruction', family: 'book', culture: ['european'], ...row, id, factory,
  options: factory === 'createCoilNotebook' || factory === 'createNewspaper' || factory === 'createWaxTablets' || factory === 'createIndexCardBox' ? undefined : { variant: id },
  dims: { w: size[0], d: size[1], h: size[2], basis: dimBasis, src: src[0] },
  mass: { value: kg, lo, hi, basis: massBasis, src: massSrc ?? src[0] },
  src,
  body,
});

const codexRow = ({ id, ...row }) => {
  const spec = CODICES[id];
  const rho = spec.grammage / spec.caliper;
  return paperRow({
    id, form: 'codex', factory: 'createCodex', size: codexSize(spec), kg: codexMass(spec).total, anchors: ['page', 'grips'], ...row,
    body: { mesh: { block: { density: rho }, casing: { material: spec.board.kg }, bands: { material: 'leather' }, label: { material: 'paper' }, clasp: { material: 'brass', fill: 0.4 } } },
  });
};
const rollSize = (spec) => { const r = rollRadius(spec.length, spec.winding, spec.core); return [2 * r, spec.height, 2 * r]; };
const scrollRow = ({ id, ...row }) => {
  const spec = SCROLLS[id];
  const r = rollRadius(spec.length, spec.winding, spec.core);
  // The hollow is not cut from the model, so the roll carries the sheet's mass over its full disc.
  const kg = spec.length * spec.height * spec.grammage;
  return paperRow({ id, form: 'scroll', factory: 'createScroll', size: rollSize(spec), kg, anchors: ['page', 'grips'], ...row, body: { mesh: { roll: { density: kg / (PI * r * r * spec.height) }, hollow: { mode: 'skip' }, lip: { mode: 'skip' }, open: { mode: 'skip' } } } });
};
const sheafRow = ({ id, ...row }) => {
  const spec = SHEAVES[id];
  const [w, h] = spec.leaf;
  const thick = spec.leaves * spec.caliper;
  return paperRow({
    id, form: 'loose', factory: 'createSheaf', size: [w, h, thick + spec.back], kg: spec.leaves * w * h * spec.grammage + sheafCover(spec), anchors: ['page', 'grips'], ...row,
    body: { mesh: { block: { density: spec.grammage / spec.caliper }, stray: { density: spec.grammage / spec.caliper }, turned: { mode: 'skip' }, backing: { material: 'cardboard' }, tape: { density: 330 } } },
  });
};
const cardMass = CARDS.count * CARDS.size[0] * CARDS.size[1] * CARDS.grammage;

/** Variant rows. Book masses are computed from leaves, grammage and boards, then checked against the model. */
export const WRITTEN_VARIANTS = defineVariants([
  paperRow({
    id: 'book.clay_letter', form: 'tablet', label: 'Palm-sized cuneiform letter', factory: 'createInscribedClay', eraStart: -700, eraEnd: -330, culture: ['babylonian', 'achaemenid'], style: 'pillow_cuneiform',
    size: CLAY['book.clay_letter'].size, kg: 0.039, src: ['MET322126'], materials: ['clay'], anchors: ['grips'], body: { mesh: { body: { material: 'clay' } } },
  }),
  paperRow({
    id: 'book.clay_tablet_large', form: 'tablet', label: 'Large cuneiform tablet', factory: 'createInscribedClay', eraStart: -300, eraEnd: -60, culture: ['seleucid', 'babylonian'], style: 'pillow_cuneiform',
    size: CLAY['book.clay_tablet_large'].size, kg: 0.55, src: ['MET321994'], materials: ['clay'], anchors: ['grips'], body: { mesh: { body: { material: 'clay' } } },
  }),
  paperRow({
    id: 'book.wax_tablets', form: 'tablet', label: 'Laced set of five wax tablets', factory: 'createWaxTablets', eraStart: -100, eraEnd: 800, culture: ['roman', 'coptic'], style: 'laced_polyptych',
    size: [0.16, WAX.leaf[1], 0.057], kg: 1.38, src: ['MET473393'], materials: ['oak', 'beeswax', 'leather'], anchors: ['page', 'grips', 'hinge'],
    body: { mesh: { panel: { material: 'oak' }, rim: { material: 'oak' }, wax: { material: 'beeswax' }, thong: { material: 'leather' } } },
  }),
  scrollRow({ id: 'book.papyrus_roll', label: 'Papyrus roll of twenty sheets', eraStart: -2500, eraEnd: 700, culture: ['egyptian', 'greek', 'roman'], style: 'unrollered_roll', src: ['PAPYRUS'], dimBasis: 'est', materials: ['papyrus'] }),
  scrollRow({ id: 'book.parchment_scroll', label: 'Stitched parchment scroll', eraStart: -200, eraEnd: 1500, culture: ['judean'], style: 'stitched_scroll', src: ['ISAIAH'], materials: ['parchment'] }),
  codexRow({ id: 'book.monumental_codex_700', label: 'Bench-sized parchment codex', eraStart: 680, eraEnd: 1100, culture: ['northumbrian', 'european'], style: 'monastic_folio', src: ['AMIATINUS'], materials: ['parchment', 'oak', 'leather'] }),
  codexRow({ id: 'book.book_of_hours_1410', label: 'Book of hours', eraStart: 1300, eraEnd: 1540, culture: ['french', 'flemish'], style: 'illuminated_small', src: ['VAM1391971', 'ASSUMED'], dimBasis: 'est', materials: ['parchment', 'oak', 'leather'] }),
  codexRow({ id: 'book.press_folio_1455', label: 'Two-column press folio', eraStart: 1454, eraEnd: 1520, culture: ['german'], style: 'incunable_folio', src: ['PRESS1455', 'ASSUMED'], dimBasis: 'est', materials: ['paper', 'oak', 'leather'] }),
  codexRow({ id: 'book.quarto_1600', label: 'Quarto in limp vellum', eraStart: 1550, eraEnd: 1700, culture: ['english', 'european'], style: 'limp_vellum', src: ['ASSUMED'], dimBasis: 'assumed', materials: ['paper', 'parchment'] }),
  codexRow({ id: 'book.printed_folio_1623', label: 'Calf-bound printed folio', eraStart: 1590, eraEnd: 1750, culture: ['english'], style: 'calf_folio', src: ['VAM1397689', 'ASSUMED'], dimBasis: 'est', materials: ['paper', 'cardboard', 'leather'] }),
  codexRow({ id: 'book.octavo_1720', label: 'Hand-press octavo in calf', eraStart: 1660, eraEnd: 1830, culture: ['european'], style: 'raised_band_octavo', src: ['ASSUMED'], dimBasis: 'assumed', materials: ['paper', 'cardboard', 'leather'] }),
  codexRow({ id: 'book.royal_hardback', label: 'Cloth-cased royal octavo', eraStart: 1900, eraEnd: null, culture: ['international'], style: 'cloth_case', src: ['UKBOOK', 'BULK'], dimBasis: 'spec', materials: ['paper', 'cardboard'] }),
  codexRow({ id: 'book.b_format_paperback', label: 'B-format paperback', eraStart: 1970, eraEnd: null, culture: ['british', 'international'], style: 'perfect_bound', src: ['UKBOOK', 'BULK'], dimBasis: 'spec', materials: ['paper', 'cardboard'] }),
  codexRow({ id: 'book.a_format_paperback', label: 'A-format pocket paperback', eraStart: 1935, eraEnd: null, culture: ['british', 'international'], style: 'pocket_paperback', src: ['UKBOOK', 'BULK'], dimBasis: 'spec', materials: ['paper', 'cardboard'] }),
  codexRow({ id: 'book.bound_notebook_1900', label: 'Bound ruled notebook', eraStart: 1870, eraEnd: null, culture: ['british', 'european'], style: 'ruled_casebound', src: ['VAM1827775', 'BULK'], materials: ['paper', 'cardboard', 'leather'] }),
  paperRow({
    id: 'book.coil_notebook', form: 'codex', label: 'Wire-bound notebook', factory: 'createCoilNotebook', eraStart: 1934, eraEnd: null, culture: ['international'], style: 'wire_bound',
    size: [0.219, 0.297, 0.0131], kg: COIL.leaves * COIL.leaf[0] * COIL.leaf[1] * COIL.grammage + coilCover(COIL), src: ['ASSUMED', 'BULK'], dimBasis: 'assumed', materials: ['paper', 'cardboard', 'steel'], anchors: ['page', 'grips'],
    body: { mesh: { block: { density: COIL.grammage / COIL.caliper }, cover: { material: 'cardboard' }, coil: { material: 'steel', fill: 0.35 } } },
  }),
  sheafRow({ id: 'book.legal_pad', label: 'Yellow legal pad', eraStart: 1888, eraEnd: null, culture: ['american'], style: 'canary_ruled', src: ['ASSUMED', 'BULK'], dimBasis: 'assumed', materials: ['paper', 'cardboard'] }),
  sheafRow({ id: 'book.manuscript_sheets', label: 'Loose manuscript sheets', eraStart: 1750, eraEnd: null, culture: ['european', 'international'], style: 'unbound', src: ['CARSON1952', 'ASSUMED'], dimBasis: 'assumed', materials: ['paper'] }),
  paperRow({
    id: 'book.broadsheet_newspaper', form: 'loose', label: 'Folded broadsheet of 48 pages', factory: 'createNewspaper', eraStart: 1800, eraEnd: null, culture: ['international'], style: 'broadsheet',
    size: [PAPER.leaf[0], PAPER.leaf[1] / 2, 2 * PAPER.leaves * PAPER.spacing + 0.0016], kg: PAPER.leaves * PAPER.leaf[0] * PAPER.leaf[1] * PAPER.grammage, src: ['NEWSFORMAT'], materials: ['paper'], anchors: ['page', 'grips'],
    body: { mesh: { sheet: { density: PAPER.grammage / PAPER.spacing } } },
  }),
  paperRow({
    id: 'book.index_card_box', label: 'Oak card-index box', factory: 'createIndexCardBox', eraStart: 1870, eraEnd: 1995, culture: ['international'], style: 'card_index',
    size: [0.151, 0.2095, 0.096], kg: 1.23, src: ['ASSUMED'], dimBasis: 'assumed', massSrc: 'ASSUMED', materials: ['oak', 'paper', 'brass'], anchors: ['grips', 'hinge'],
    body: { mesh: { card: { density: CARDS.grammage / CARDS.size[2] }, guide: { density: CARDS.grammage / CARDS.size[2] }, tab: { material: 'cardboard' }, label: { fill: 0.5 } } },
    note: `The cards alone weigh ${cardMass.toFixed(2)} kg`,
  }),
], { sources: WRITTEN_SOURCES });
