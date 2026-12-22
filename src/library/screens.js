/**
 * NEngine Screens & Displays Catalog (1:1 Metres)
 *
 *   createDisplay          tube sets, tube monitors, an oscilloscope, a terminal and flat panels
 *   createProjectionScreen cinema screen and folding home screen
 *   createDisplayFace      the lit face itself, reused by laptops, phones and tablets
 *   createScreenLight      opt-in bridge connecting tagged displays to NEngine's lighting system
 *   adaptScreenExposure    highlight-preserving dark-room reference-white calibration
 *   tagScreenEmitter       tags a display with a physical emitter bound to its live screen state
 *   screenEmitterOf        reads the primary tagged emitter descriptor from a display
 *
 * A display tags a `screen` anchor (peak luminance in cd/m^2, white point, curve, refresh) and
 * carries its lit face as the child mesh `<name>.screenFace`; shapes on it are `<name>.screenContent`.
 * State is physical and pure: every setter fixes one quantity, and the drawing depends only on the
 * current values, never on the order or number of calls.
 *
 *   setPower(on, since, warm)      seconds since the switch; `warm` is the level reached before "off"
 *   setPowerAt(t, onAt, offAt)     the same from absolute times
 *   setBrightness(cd)              white luminance, up to the display's own peak; starts at 200 or that peak
 *   setWhitePoint(x, y)            CIE 1931 chromaticity
 *   setReferenceWhite(cd)          luminance drawn at emissive 1, standing in for the eye's adaptation
 *   setContent(mode)               'blank' | 'text' | 'wave' | 'list' | 'message' | 'picture'
 *   setTime(t)                     cursor blink and picture drift
 *   setTyped(n)                    characters shown in text mode; Infinity shows the page
 *   setScroll(m)                   metres the content has moved up the screen, as a finger drags it
 *   setHighlight(i)                selected list row, or soft key `row * 10 + column`; -1 for none
 *   setWave(cycles, amplitude, phase, harmonic)   trace across the screen, amplitude in half heights
 *   screenPoint(u, v, out, lift)   world point of a screen coordinate; (0, 0) lower left, (1, 1) upper right
 *   screenCoords(world, out)       inverse: u, v and height above the glass in metres
 *   softKey(character, out)        screen coordinates `[u, v, index]` of a key in message mode
 *
 * `info.display` reports the live state: white and mean luminance, level, raster and colour.
 */

import * as T from '../core/three.js';
import { tagFurniture, tagProp } from '../validation/spatial_tags.js';
import { clamp, hash01, hexToLinear, lerp } from '../core/math.js';
import { tagEmitter } from '../core/emitter_tags.js';
import { createEmitterPool } from '../core/emitters.js';
import { createExposure, interreflectedLux, nitsToLumens } from '../core/photometry.js';
import { linearLuminance } from '../core/light_color.js';
import { composeLighting, MOODS } from '../core/lighting_rig.js';
import { EXTENDED_MOODS } from '../core/lighting_palettes.js';
import { illuminanceAt } from '../core/physical_lighting.js';
import { expose, seat, solidSpan, uid } from './common.js';
import { bodySpec } from './bodies.js';
import { tagAnchors } from './anchors.js';
import { defineVariants } from './physical.js';
import { createQuadLayer, faceplate, loft, markLive, ringLoft, roundedOutline, screenSurface } from './media_forms.js';

const PI = Math.PI;
const smooth = (u) => { const t = clamp(u, 0, 1); return t * t * (3 - 2 * t); };

// ── Photometry ───────────────────────────────────────────────────────────────

/** CIE 1931 chromaticities of display whites and phosphors. */
export const WHITE_POINTS = Object.freeze({
  cinema: Object.freeze([0.314, 0.351]),
  d65: Object.freeze([0.3127, 0.329]),
  d93: Object.freeze([0.2831, 0.2971]),
  p1: Object.freeze([0.218, 0.712]),
  p4: Object.freeze([0.27, 0.3]),
  p31: Object.freeze([0.245, 0.523]),
});

/** Linear sRGB of unit luminance for a chromaticity; colours outside the gamut lose saturation. */
export function whiteToLinear(x, y, out = [0, 0, 0]) {
  if (!(x > 0 && y > 0 && x + y <= 1)) throw new RangeError(`whiteToLinear: (${x}, ${y}) is not a chromaticity`);
  const X = x / y, Z = (1 - x - y) / y;
  const r = Math.max(0, 3.2406 * X - 1.5372 - 0.4986 * Z);
  const g = Math.max(0, -0.9689 * X + 1.8758 + 0.0415 * Z);
  const b = Math.max(0, 0.0557 * X - 0.204 + 1.057 * Z);
  const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  out[0] = r / l; out[1] = g / l; out[2] = b / l;
  return out;
}

/** Luminance (cd/m^2) drawn as emissive 1 in an ordinary lit room. */
export const REFERENCE_WHITE = 200;

/** Centre-to-corner depth of a tube face whose radius is `flatness` times 1.767 screen diagonals. */
export function tubeSagitta(diagonal, flatness = 1) {
  const r = 1.767 * diagonal * flatness;
  return r - Math.sqrt(r * r - (diagonal * diagonal) / 4);
}

// ── Power ────────────────────────────────────────────────────────────────────

/**
 * Switching behaviour by technology, in seconds. Tubes wait `delay` for the heater, brighten over
 * `rise` while the raster widens from `grow`, and on switching off collapse to a line and a dot
 * within `collapse`; the dot decays with time constant `fade`. Panels and shutters ramp over
 * `rise` from `first` and drop over `fall`.
 */
export const POWER_MODELS = Object.freeze({
  valve_tube: Object.freeze({ kind: 'tube', delay: 11, rise: 7, grow: 0.86, collapse: 0.55, fade: 1.6, peak: 5, basis: 'est', src: 'HEATER' }),
  transistor_tube: Object.freeze({ kind: 'tube', delay: 4, rise: 2.5, grow: 0.95, collapse: 0.22, fade: 0.5, peak: 4, basis: 'assumed', src: 'ASSUMED' }),
  blanked_tube: Object.freeze({ kind: 'tube', delay: 3, rise: 1.5, grow: 0.98, collapse: 0.12, fade: 0.09, peak: 3, basis: 'assumed', src: 'ASSUMED' }),
  plasma: Object.freeze({ kind: 'panel', delay: 1.2, rise: 0.4, first: 0.6, fall: 0.05, basis: 'assumed', src: 'ASSUMED' }),
  lamp_panel: Object.freeze({ kind: 'panel', delay: 0.5, rise: 20, first: 0.6, fall: 0.12, basis: 'assumed', src: 'ASSUMED' }),
  led_panel: Object.freeze({ kind: 'panel', delay: 0, rise: 0.12, first: 0, fall: 0.06, basis: 'assumed', src: 'ASSUMED' }),
  emissive_panel: Object.freeze({ kind: 'panel', delay: 0, rise: 0.02, first: 0, fall: 0.02, basis: 'assumed', src: 'ASSUMED' }),
  shutter: Object.freeze({ kind: 'panel', delay: 0, rise: 0.25, first: 0, fall: 0.25, basis: 'assumed', src: 'ASSUMED' }),
});

/**
 * Pure power state `{ level, scaleX, scaleY, dot }` at `since` seconds after switching. `level` is
 * the share of set luminance (above 1 while a tube squeezes its raster into a dot), the scales are
 * the raster's share of the face and `dot` tells a rectangle (0) from a spot (1).
 */
export function evalDisplayPower(model, on, since, warm = 1, out = { level: 0, scaleX: 1, scaleY: 1, dot: 0 }) {
  const m = typeof model === 'string' ? POWER_MODELS[model] : model;
  if (!m) throw new RangeError(`evalDisplayPower: unknown model "${model}"`);
  const t = Math.max(0, since);
  out.scaleX = 1; out.scaleY = 1; out.dot = 0;
  if (m.kind === 'tube') {
    if (on) {
      const a = clamp((t - m.delay) / m.rise, 0, 1);
      out.level = smooth(a);
      out.scaleX = out.scaleY = lerp(m.grow, 1, smooth(a * 1.5));
    } else {
      const c = t / m.collapse;
      const spot = 0.02;
      // Vertical scan dies first and leaves a line; the line then runs in from both ends.
      out.scaleY = lerp(1, spot, smooth(c / 0.5));
      out.scaleX = lerp(1, spot, smooth((c - 0.3) / 0.7));
      out.dot = smooth((c - 0.55) / 0.45);
      const squeeze = Math.min(m.peak, 1 / Math.sqrt(out.scaleX * out.scaleY));
      out.level = warm * squeeze * (c > 1 ? Math.exp(-(t - m.collapse) / m.fade) : 1);
      const shrink = c > 1 ? lerp(1, 0.45, smooth((t - m.collapse) / (3 * m.fade))) : 1;
      out.scaleX *= shrink; out.scaleY *= shrink;
    }
  } else if (on) {
    const a = clamp((t - m.delay) / m.rise, 0, 1);
    out.level = t < m.delay || t === 0 ? 0 : lerp(m.first, 1, smooth(a));
  } else {
    out.level = warm * (1 - clamp(t / m.fall, 0, 1));
  }
  if (out.level < 1e-3) out.level = 0;
  return out;
}

// ── Lit face ─────────────────────────────────────────────────────────────────

export const CONTENT_MODES = Object.freeze(['blank', 'text', 'wave', 'list', 'message', 'picture']);

/** Soft keyboard drawn in message mode: letter rows top to bottom, then the space row. */
export const SOFT_KEYS = Object.freeze(['qwertyuiop', 'asdfghjkl', 'zxcvbnm', ' ']);
const SOFT = Object.freeze({ rows: 4, columns: 10, share: 0.36 });

const STEPS = 6;
const QUADS = 720;
const LINES = 48;

// Words of an endless page as [first, last] character columns, the same for every display.
const PAGE = Object.freeze(Array.from({ length: LINES }, (_, i) => {
  if (i % 8 === 7) return [];
  const words = [];
  const end = i % 8 === 6 ? 0.4 : 0.8 + 0.2 * hash01('line', i);
  let at = 0;
  for (let k = 0; at < end; k++) {
    const len = 0.03 + 0.09 * hash01('word', i * 17 + k);
    if (at + len > end) break;
    words.push([at, at + len]);
    at += len + 0.018;
  }
  return words;
}));

// Repeatable variety for list rows and messages, looked up instead of hashed while drawing.
const VARIETY = Float64Array.from({ length: 256 }, (_, i) => hash01('row', i));
const vary = (i, salt) => VARIETY[(i * 5 + salt * 83) & 255];

/**
 * Adds a lit face to `node`, whose origin becomes the middle of the lit area with +Z toward the
 * viewer and +Y up the image. Returns its setters, its `screen` anchor fields and its meshes.
 */
export function createDisplayFace(K, node, name, spec) {
  const {
    w, h, corner = 0, curve = 'flat', sagitta = 0, luminance, white = WHITE_POINTS.d65, refreshHz = 60,
    power = 'led_panel', polarity = 'negative', reference = REFERENCE_WHITE, base = '#0B0C0D', gloss = 0.2,
    glass = { margin: 0.003, back: 0.006 }, black = 0.02, grid = [64, 20], rowPitch = h / 9, blinkHz = 1.875,
    inset = 0.05, content = 'text', use = Math.min(luminance, 200), adapt = 0.5, masked = false,
  } = spec;
  const surface = screenSurface(curve, sagitta, w, h);
  const curved = sagitta > 0;
  const lift = Math.min(0.0004, 0.002 * h);
  const rings = curved ? 8 : 1, sides = curved ? 9 : 0;

  if (glass) {
    const tint = K.mat(glass.tint ?? '#15181A', 0.14, 0, { name: 'screenGlass' });
    faceplate(K, node, tint, surface, {
      w: w + 2 * glass.margin, h: h + 2 * glass.margin, r: glass.r ?? corner + glass.margin, back: glass.back + sagitta, rings, steps: STEPS, sides,
    }).name = `${name}.faceplate`;
  }

  const litMaterial = new T.MeshStandardMaterial({ color: base, roughness: gloss, metalness: 0, emissive: '#FFFFFF', emissiveIntensity: 0, name: 'screenLit' });
  const outline = roundedOutline(w, h, corner, STEPS, 0, 0, sides);
  const n = outline.length;
  const index = [];
  const at = (k, i) => (k === 0 ? 0 : 1 + (k - 1) * n + (i % n));
  for (let k = 0; k < rings; k++) {
    for (let i = 0; i < n; i++) {
      if (k === 0) index.push(0, at(1, i), at(1, i + 1));
      else index.push(at(k, i), at(k + 1, i), at(k + 1, i + 1), at(k, i), at(k + 1, i + 1), at(k, i + 1));
    }
  }
  const geo = new T.BufferGeometry();
  const count = 1 + rings * n;
  geo.setAttribute('position', new T.BufferAttribute(new Float32Array(count * 3), 3));
  geo.setAttribute('normal', new T.BufferAttribute(new Float32Array(count * 3), 3));
  geo.setIndex(index);
  const face = markLive(K.mesh(node, geo, litMaterial), { open: 'screen' });
  face.name = `${name}.screenFace`;
  face.userData.nxNoShadow = true;
  // Round target for the collapsing raster, sharing the outline's angular order.
  const round = roundedOutline(1, 1, 0.5, STEPS, 0, 0, sides);

  const layer = createQuadLayer(K, node, `${name}.screenContent`, new T.MeshBasicMaterial({ vertexColors: true, name: 'screenShapes' }), QUADS);

  const rgb = [1, 1, 1];
  // Ping-ponged un-adapted peak-1 chromaticity buffers for the emitter descriptor: zero allocs,
  // and reference identity only changes when `setWhitePoint` actually shifts the colour.
  const emitRgb = [[1, 1, 1], [1, 1, 1]];
  let emitRgbIdx = 0;
  let onEmitSync = null;
  // Two quiet hues of unit luminance for displays that can show colour.
  const hue = (hex, wash) => {
    const c = hexToLinear(hex);
    const l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    return [0, 1, 2].map((i) => lerp(c[i] / l, 1, wash));
  };
  const cool = hue(K.palette.blue, 0.25);
  const warm = hue(K.palette.brass, 0.35);
  const colour = polarity !== 'mono';
  const s = {
    on: true, since: Infinity, warm: 1, brightness: use, reference, mode: content, time: 0, typed: Infinity,
    scroll: 0, highlight: -1, cycles: 3, amplitude: 0.55, phase: 0, harmonic: 0.25,
  };
  const live = { white: use, referenceWhite: reference, luminance: 0, mean: 0, level: 1, raster: 1, rasterWidth: w, rasterHeight: h, colour: rgb };
  const pw = { level: 0, scaleX: 1, scaleY: 1, dot: 0 };
  const clip = { x0: 0, y0: 0, x1: 0, y1: 0 };
  // Pieces short enough that their chords stay above the lit face behind them.
  const stripX = curved ? w / 14 : Infinity;
  const stripY = curve === 'sphere' ? h / 11 : Infinity;
  let gain = 0;
  let light = 0;
  let field = 0;
  let stack = 1;
  // The eye discounts part of a display's own white on screen; the room emitter keeps the true white point.
  const setWhite = (x, y) => {
    whiteToLinear(x, y, rgb);
    const nextIdx = emitRgbIdx ^ 1;
    const dst = emitRgb[nextIdx];
    const peak = Math.max(rgb[0], rgb[1], rgb[2], 1e-6);
    dst[0] = rgb[0] / peak; dst[1] = rgb[1] / peak; dst[2] = rgb[2] / peak;
    emitRgbIdx = nextIdx;
    for (let i = 0; i < 3; i++) rgb[i] = lerp(rgb[i], 1, adapt);
  };
  setWhite(white[0], white[1]);

  const { corners: vert, tone } = layer;
  // The front surface as in `screenSurface`, written out here because it runs once per corner.
  const round2 = Number.isFinite(surface.radius) ? surface.radius * surface.radius : 0;
  const both = curve === 'sphere' ? 1 : 0;
  // Fills corner `i` of the scratch quad. Later shapes of one picture lie a little nearer, so
  // overlaps never share a depth.
  function setCorner(i, x, y) {
    const px = x * pw.scaleX, py = y * pw.scaleY;
    vert[i] = px; vert[i + 1] = py;
    vert[i + 2] = (round2 ? Math.sqrt(Math.max(0, round2 - px * px - both * py * py)) - surface.radius : 0) + (1 + stack) * lift;
  }
  function setInk(level, tint) {
    const ink = tint && colour ? tint : rgb;
    const k = level * gain;
    tone[0] = k * ink[0]; tone[1] = k * ink[1]; tone[2] = k * ink[2];
  }
  // Axis-aligned shape at `level` of white, clipped to the content window.
  function rect(x0, y0, x1, y1, level, tint = null) {
    const a = Math.max(x0, clip.x0), b = Math.min(x1, clip.x1);
    const c = Math.max(y0, clip.y0), d = Math.min(y1, clip.y1);
    if (b - a < 1e-6 || d - c < 1e-6) return;
    setInk(level, tint);
    const nx = Math.max(1, Math.ceil((b - a) / stripX));
    const ny = Math.max(1, Math.ceil((d - c) / stripY));
    for (let j = 0; j < ny; j++) {
      const v0 = c + ((d - c) * j) / ny, v1 = c + ((d - c) * (j + 1)) / ny;
      for (let i = 0; i < nx; i++) {
        const u0 = a + ((b - a) * i) / nx, u1 = a + ((b - a) * (i + 1)) / nx;
        setCorner(0, u0, v0); setCorner(3, u1, v0); setCorner(6, u1, v1); setCorner(9, u0, v1);
        layer.push();
      }
    }
    light += (b - a) * (d - c) * (level - field);
  }

  function drawText(ink, dim) {
    const cols = grid[0], rows = grid[1];
    const width = clip.x1 - clip.x0;
    const pitch = (clip.y1 - clip.y0) / rows;
    let left = s.typed * (1 / cols);
    let x = 0, line = 0;
    const from = Math.max(0, Math.floor(s.scroll / pitch));
    // Characters are spent line by line, so the caret position follows from the count alone.
    if (Number.isFinite(s.typed)) {
      for (line = 0; line < 4096; line++) {
        const words = PAGE[line % LINES];
        const end = words.length ? words[words.length - 1][1] : 0;
        if (left <= end) { x = left; break; }
        left -= Math.max(end, 1 / cols);
      }
    } else line = Infinity;
    const roll = Number.isFinite(line) ? Math.max(0, line - rows + 1) * pitch : 0;
    const top = clip.y1 + s.scroll + roll;
    const first = from + Math.round(roll / pitch);
    for (let i = first; i <= first + rows; i++) {
      if (i > line) break;
      const y = top - i * pitch;
      const words = PAGE[i % LINES];
      for (let k = 0; k < words.length; k++) {
        const end = i === line ? Math.min(words[k][1], x) : words[k][1];
        if (end > words[k][0]) rect(clip.x0 + words[k][0] * width, y - 0.72 * pitch, clip.x0 + end * width, y - 0.3 * pitch, k === 0 && i % 8 === 0 ? ink : dim);
      }
    }
    if (Number.isFinite(line) && (s.time * blinkHz) % 1 < 0.5) {
      const y = top - line * pitch;
      const cx = clip.x0 + (x + 0.25 / cols) * width;
      rect(cx, y - 0.86 * pitch, cx + (0.85 / cols) * width, y - 0.16 * pitch, ink);
    }
  }

  function drawWave(ink) {
    const width = clip.x1 - clip.x0, height = clip.y1 - clip.y0;
    const hair = height * 0.0035;
    for (let i = 0; i <= 10; i++) { const x = clip.x0 + (width * i) / 10; rect(x - hair, clip.y0, x + hair, clip.y1, i === 5 ? 0.16 : 0.07); }
    for (let i = 0; i <= 8; i++) { const y = clip.y0 + (height * i) / 8; rect(clip.x0, y - hair, clip.x1, y + hair, i === 4 ? 0.16 : 0.07); }
    const segs = 120;
    const thick = height * 0.009;
    stack = 1.6;
    const mid = (clip.y0 + clip.y1) / 2;
    const swing = (s.amplitude * (height / 2 - thick)) / (1 + 0.6 * s.harmonic);
    const top = height / 2 - thick;
    setInk(ink, null);
    let y0 = 0;
    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      const a = 2 * PI * (s.cycles * u + s.phase);
      const y1 = clamp((Math.sin(a) + s.harmonic * Math.sin(3 * a)) * swing, -top, top);
      if (i > 0) {
        // Constant width across the trace: a steep segment needs more height.
        const t = thick * Math.min(6, Math.hypot(1, ((y1 - y0) * segs) / width));
        const x0 = clip.x0 + (u - 1 / segs) * width, x1 = clip.x0 + u * width;
        setCorner(0, x0, mid + y0 - t); setCorner(3, x1, mid + y1 - t); setCorner(6, x1, mid + y1 + t); setCorner(9, x0, mid + y0 + t);
        layer.push();
        light += (x1 - x0) * 2 * t * (ink - field);
      }
      y0 = y1;
    }
  }

  function drawList(ink, dim) {
    const x0 = clip.x0, x1 = clip.x1, width = x1 - x0;
    const full = clip.y1;
    const top = full - rowPitch * 1.15;
    // Rows pass under the title bar, so they are clipped to the window below it.
    clip.y1 = top;
    const first = Math.max(0, Math.floor(s.scroll / rowPitch));
    const last = Math.ceil((s.scroll + top - clip.y0) / rowPitch);
    for (let i = first; i <= last; i++) {
      const y = top - i * rowPitch + s.scroll;
      stack = 1;
      if (i === s.highlight) rect(x0 - 0.02 * width, y - rowPitch * 0.96, x1 + 0.02 * width, y - rowPitch * 0.04, polarity === 'positive' ? 0.62 : 0.14, cool);
      stack = 1.6;
      const chip = rowPitch * 0.5;
      rect(x0, y - rowPitch * 0.75, x0 + chip, y - rowPitch * 0.25, polarity === 'positive' ? 0.42 : 0.4, i % 3 === 0 ? cool : null);
      const bx = x0 + chip * 1.5;
      rect(bx, y - rowPitch * 0.44, bx + (x1 - bx) * (0.45 + 0.4 * vary(i, 1)), y - rowPitch * 0.27, ink);
      rect(bx, y - rowPitch * 0.72, bx + (x1 - bx) * (0.6 + 0.4 * vary(i, 2)), y - rowPitch * 0.6, dim);
    }
    clip.y1 = full;
    rect(x0, full - rowPitch * 0.62, x0 + width * 0.38, full - rowPitch * 0.32, ink);
  }

  const keyWidth = (row) => (row === 3 ? 5 : 1);
  const keyLeft = (row, col) => (row === 3 ? 2.5 : (SOFT.columns - SOFT_KEYS[row].length) / 2 + col);

  // Message bubbles above a soft keyboard; the typed line grows in the field between them.
  function drawMessage(ink, dim) {
    const x0 = clip.x0, width = clip.x1 - x0;
    const base = -h / 2 + 0.02 * h;
    const keysTop = base + SOFT.share * h;
    const pitch = w / SOFT.columns, high = (SOFT.share * h) / SOFT.rows;
    const cap = polarity === 'positive' ? 0.66 : 0.12;
    const full = clip.y1, low = clip.y0;
    clip.y0 = -h / 2;
    for (let row = 0; row < SOFT.rows; row++) {
      for (let col = 0; col < SOFT_KEYS[row].length; col++) {
        const kx = -w / 2 + keyLeft(row, col) * pitch, ky = keysTop - (row + 1) * high;
        rect(kx + 0.08 * pitch, ky + 0.1 * high, kx + (keyWidth(row) - 0.08) * pitch, ky + 0.9 * high, row * 10 + col === s.highlight ? 0.5 : cap, row * 10 + col === s.highlight ? cool : null);
      }
    }
    const field0 = keysTop + 0.25 * rowPitch;
    rect(x0, field0, x0 + width, field0 + 0.62 * rowPitch, polarity === 'positive' ? 0.92 : 0.07);
    stack = 1.6;
    const wide = 0.86 * width;
    const typed = Number.isFinite(s.typed) ? Math.min(wide, (s.typed % 26) * (wide / 26)) : wide * 0.6;
    rect(x0 + 0.04 * width, field0 + 0.24 * rowPitch, x0 + 0.04 * width + typed, field0 + 0.38 * rowPitch, ink);
    if ((s.time * blinkHz) % 1 < 0.5) rect(x0 + 0.055 * width + typed, field0 + 0.14 * rowPitch, x0 + 0.07 * width + typed, field0 + 0.48 * rowPitch, ink);
    clip.y0 = field0 + 0.9 * rowPitch;
    const sent = Number.isFinite(s.typed) ? Math.floor(s.typed / 26) : 0;
    for (let i = 0; i < 8; i++) {
      const y = clip.y0 + i * 1.12 * rowPitch - s.scroll;
      const n0 = sent + 7 - i;
      const mine = i < sent || vary(n0, 3) > 0.5;
      const long = width * (0.42 + 0.34 * vary(n0, 4));
      const left = mine ? x0 + width - long : x0;
      stack = 1;
      rect(left, y, left + long, y + 0.94 * rowPitch, polarity === 'positive' ? (mine ? 0.5 : 0.68) : mine ? 0.2 : 0.09, mine ? cool : null);
      stack = 1.6;
      rect(left + 0.05 * width, y + 0.56 * rowPitch, left + long - 0.05 * width, y + 0.7 * rowPitch, dim);
      rect(left + 0.05 * width, y + 0.24 * rowPitch, left + long * 0.66, y + 0.38 * rowPitch, dim);
    }
    clip.y1 = full; clip.y0 = low;
  }

  // A quiet landscape: ground, haze, one disc, two uprights.
  function drawPicture() {
    const x0 = clip.x0, y0 = clip.y0, width = clip.x1 - x0, height = clip.y1 - y0;
    const horizon = y0 + height * 0.34;
    if (colour) rect(x0, horizon, clip.x1, clip.y1, 0.2, cool);
    stack = 1.6;
    rect(x0, y0, clip.x1, horizon, 0.06);
    rect(x0, horizon, clip.x1, horizon + height * 0.08, 0.32, warm);
    stack = 2.2;
    const drift = 0.05 * Math.sin(s.time * 0.09);
    const cx = x0 + width * (0.35 + drift), cy = y0 + height * 0.65, r = height * 0.155;
    const slices = 24;
    setInk(0.92, warm);
    for (let i = 0; i < slices; i++) {
      const a = -PI / 2 + (PI * i) / slices, b = -PI / 2 + (PI * (i + 1)) / slices;
      const wa = r * Math.cos(a), wb = r * Math.cos(b), ya = cy + r * Math.sin(a), yb = cy + r * Math.sin(b);
      const parts = Math.max(1, Math.ceil((2 * r) / stripX));
      for (let j = 0; j < parts; j++) {
        const l = -1 + (2 * j) / parts, m = -1 + (2 * (j + 1)) / parts;
        setCorner(0, cx + l * wa, ya); setCorner(3, cx + m * wa, ya); setCorner(6, cx + m * wb, yb); setCorner(9, cx + l * wb, yb);
        layer.push();
      }
    }
    light += PI * r * r * (0.92 - field);
    const px = x0 + width * (0.72 - drift * 0.6);
    rect(px, horizon - height * 0.14, px + width * 0.045, horizon + height * 0.36, 0.015);
    rect(px + width * 0.07, horizon - height * 0.1, px + width * 0.1, horizon + height * 0.2, 0.015);
  }

  // Lit face for the current raster; most frames leave it alone.
  const raster = { x: NaN, y: NaN, dot: NaN };
  const rim = Float64Array.from(outline.flatMap(([x, y], i) => [x / w, y / h, round[i][0], round[i][1]]));
  function drawFace() {
    const pos = geo.attributes.position.array;
    const nor = geo.attributes.normal.array;
    pos[0] = 0; pos[1] = 0; pos[2] = lift;
    nor[0] = 0; nor[1] = 0; nor[2] = 1;
    const inv = round2 ? 1 / surface.radius : 0;
    for (let k = 1; k <= rings; k++) {
      for (let i = 0; i < n; i++) {
        const o = i * 4;
        const x = (rim[o] + (rim[o + 2] - rim[o]) * raster.dot) * raster.x * (k / rings);
        const y = (rim[o + 1] + (rim[o + 3] - rim[o + 1]) * raster.dot) * raster.y * (k / rings);
        const j = (1 + (k - 1) * n + i) * 3;
        pos[j] = x; pos[j + 1] = y;
        pos[j + 2] = (round2 ? Math.sqrt(Math.max(0, round2 - x * x - both * y * y)) - surface.radius : 0) + lift;
        const ny = both * y * inv;
        const len = Math.hypot(x * inv, ny, 1);
        nor[j] = (x * inv) / len; nor[j + 1] = ny / len; nor[j + 2] = 1 / len;
      }
    }
    geo.attributes.position.needsUpdate = true;
    geo.attributes.normal.needsUpdate = true;
  }

  function draw() {
    evalDisplayPower(power, s.on, s.since, s.warm, pw);
    const set = Math.min(s.brightness, luminance);
    gain = (set / s.reference) * pw.level;
    const lit = gain > 0;
    const plain = s.mode === 'blank' || pw.scaleY < 0.6;
    field = plain ? 1 : s.mode === 'picture' ? 0.2 : polarity === 'positive' ? 0.82 : black;
    if (polarity === 'negative' && s.mode === 'blank' && s.on) field = black;
    litMaterial.emissive.setRGB(rgb[0], rgb[1], rgb[2]);
    litMaterial.emissiveIntensity = lit ? field * gain : 0;

    // A spot is as wide as it is tall, whatever the raster's aspect.
    const spotX = lerp(w * pw.scaleX, Math.sqrt(w * h * pw.scaleX * pw.scaleY), pw.dot);
    const spotY = lerp(h * pw.scaleY, Math.sqrt(w * h * pw.scaleX * pw.scaleY), pw.dot);
    if (raster.x !== spotX || raster.y !== spotY || raster.dot !== pw.dot) {
      raster.x = spotX; raster.y = spotY; raster.dot = pw.dot;
      drawFace();
    }

    light = 0;
    stack = 1;
    layer.begin();
    if (lit && !plain) {
      const m = inset * Math.min(w, h) + 0.3 * corner;
      clip.x0 = -w / 2 + m; clip.x1 = w / 2 - m; clip.y0 = -h / 2 + m; clip.y1 = h / 2 - m;
      if (s.mode === 'picture') {
        // Behind a bezel the picture runs under the mask; elsewhere it keeps inside the corners.
        const edge = masked ? 0 : corner * 0.3;
        clip.x0 = -w / 2 + edge; clip.x1 = -clip.x0; clip.y0 = -h / 2 + edge; clip.y1 = -clip.y0;
      }
      const ink = polarity === 'positive' ? 0.05 : 1;
      const dim = polarity === 'positive' ? 0.24 : 0.62;
      if (s.mode === 'text') drawText(ink, dim);
      else if (s.mode === 'wave') drawWave(ink);
      else if (s.mode === 'list') drawList(ink, dim);
      else if (s.mode === 'message') drawMessage(ink, dim);
      else drawPicture();
    }
    layer.end();

    live.white = set;
    live.referenceWhite = s.reference;
    live.level = pw.level;
    live.luminance = set * pw.level;
    live.raster = Math.min(pw.scaleX, pw.scaleY);
    live.rasterWidth = spotX;
    live.rasterHeight = spotY;
    live.mean = set * pw.level * clamp((field * spotX * spotY + light) / (w * h), 0, 1);
    if (onEmitSync) onEmitSync();
  }

  const set = (key, value) => { if (s[key] !== value) { s[key] = value; draw(); } };
  const inverse = new T.Matrix4();

  const api = {
    setPower(on = true, since = Infinity, warm = 1) {
      if (s.on === Boolean(on) && s.since === since && s.warm === warm) return;
      s.on = Boolean(on); s.since = since; s.warm = warm;
      draw();
    },
    setPowerAt(t, onAt = -Infinity, offAt = Infinity) {
      if (t < offAt) return api.setPower(t >= onAt, t >= onAt ? t - onAt : Infinity, 0);
      return api.setPower(false, t - offAt, evalDisplayPower(power, offAt > onAt, offAt - onAt, 1, pw).level);
    },
    setBrightness(cd) { set('brightness', Math.max(0, cd)); },
    setReferenceWhite(cd) {
      if (!(cd > 0)) throw new RangeError('setReferenceWhite: luminance must be positive');
      set('reference', cd);
    },
    setWhitePoint(x, y) { setWhite(x, y); draw(); },
    setContent(mode) {
      if (!CONTENT_MODES.includes(mode)) throw new RangeError(`setContent: unknown mode "${mode}" (expected one of: ${CONTENT_MODES.join(', ')})`);
      set('mode', mode);
    },
    setTime(t) { set('time', t); },
    setTyped(characters = Infinity) { set('typed', Math.max(0, characters)); },
    setScroll(metres = 0) { set('scroll', metres); },
    setHighlight(row = -1) { set('highlight', row); },
    setWave(cycles = 3, amplitude = 0.55, phase = 0, harmonic = 0.25) {
      if (s.cycles === cycles && s.amplitude === amplitude && s.phase === phase && s.harmonic === harmonic) return;
      s.cycles = cycles; s.amplitude = amplitude; s.phase = phase; s.harmonic = harmonic;
      draw();
    },
    screenPoint(u, v, out = new T.Vector3(), above = 0) {
      const x = (u - 0.5) * w, y = (v - 0.5) * h;
      node.updateWorldMatrix(true, false);
      return out.set(x, y, surface.depth(x, y) + above).applyMatrix4(node.matrixWorld);
    },
    screenCoords(world, out = new T.Vector3()) {
      node.updateWorldMatrix(true, false);
      out.copy(world).applyMatrix4(inverse.copy(node.matrixWorld).invert());
      const height = out.z - surface.depth(out.x, out.y);
      return out.set(out.x / w + 0.5, out.y / h + 0.5, height);
    },
    softKey(character, out = [0, 0, 0]) {
      const c = String(character).toLowerCase();
      for (let row = 0; row < SOFT.rows; row++) {
        const col = SOFT_KEYS[row].indexOf(c);
        if (col < 0) continue;
        out[0] = (keyLeft(row, col) + keyWidth(row) / 2) / SOFT.columns;
        out[1] = 0.02 + SOFT.share * (1 - (row + 0.5) / SOFT.rows);
        out[2] = row * 10 + col;
        return out;
      }
      throw new RangeError(`softKey: no key for "${character}"`);
    },
  };
  draw();

  return {
    api,
    live,
    node,
    face,
    content: layer.mesh,
    surface,
    rowPitch,
    emitColor: () => emitRgb[emitRgbIdx],
    setEmitSync: (fn) => { onEmitSync = fn; if (fn) fn(); },
    anchor: {
      node, at: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1], width: w, height: h, curve, sagitta,
      luminance, whitePoint: [white[0], white[1]], refreshHz, ...(corner > 0 ? { cornerRadius: corner } : {}),
    },
  };
}

/** Fields every display adds to `info`, for a controller that reads or drives the screen. */
export function displayInfo(display, extra = {}) {
  const { width, height, luminance, refreshHz } = display.anchor;
  return { display: display.live, screen: { width, height, luminance, refreshHz, rowPitch: display.rowPitch }, ...extra };
}

// ── Screen-to-lighting bridge ────────────────────────────────────────────────

const DEFAULT_SCREEN_BEAM = Object.freeze({ angle: 1.32, penumbra: 0.85 });

/**
 * Tags a display Object3D with a physical lighting emitter derived strictly from its `screen`
 * anchor (area, peak luminance, chromaticity, live power state and content brightness).
 * Updates synchronously with every display setter with zero per-frame allocations.
 */
export function tagScreenEmitter(owner, face, {
  source = 'flat_panel',
  years = null,
  beam = DEFAULT_SCREEN_BEAM,
  priority = 1,
  offset = null,
  gate = null,
  id = null,
  group = null,
  shadow = null,
} = {}) {
  const { width, height, luminance, sagitta } = face.anchor;
  const zOff = offset ?? Math.min(0.022, Math.max(0.006, (sagitta || 0) * 0.35 + 0.008));
  const lightAnchor = new T.Object3D();
  lightAnchor.name = `${owner.name}.screenLight`;
  lightAnchor.position.set(0, 0, zOff);
  face.node.add(lightAnchor);

  const peakLumens = nitsToLumens(luminance, width * height);
  let manualOn = true;
  let manualScale = 1;
  let rawLevel = 0;
  const state = {
    get on() { return manualOn && rawLevel > 1e-6; },
    set on(v) { manualOn = Boolean(v); },
    get level() { return clamp(rawLevel * manualScale, 0, 2); },
    set level(v) {
      const n = clamp(v, 0, 2);
      manualScale = rawLevel > 1e-6 ? n / rawLevel : n;
    },
  };
  const sync = () => {
    const gFactor = gate ? clamp(gate(), 0, 1) : 1;
    rawLevel = clamp((face.live.mean * gFactor) / luminance, 0, 2);
  };
  face.setEmitSync(sync);

  const spec = {
    ...(id ? { id } : {}),
    source,
    anchor: lightAnchor,
    axis: [0, 0, 1],
    lumens: peakLumens,
    count: 1,
    shape: 'rect',
    size: [width, height],
    beam: beam ? { angle: beam.angle, penumbra: beam.penumbra ?? 0.85 } : null,
    state,
    priority,
    group,
    shadow,
    years,
    get color() { return face.emitColor(); },
  };
  const emitter = tagEmitter(owner, spec);
  return { emitter, anchor: lightAnchor, sync };
}

/** Returns the primary screen emitter descriptor tagged on a display, or `null`. */
export function screenEmitterOf(display) {
  const list = display?.userData?.emitters;
  if (!Array.isArray(list) || !list.length) return null;
  return list[0];
}

/**
 * Calibrates a display's `referenceWhite` from an NEngine `exposure` (`createExposure`) using a
 * highlight-preserving knee so a glowing CRT, monitor, laptop, or phone stays legible with full
 * tonal contrast in a dark room instead of washing out its picture against the display shoulder.
 * In bright daylight (`setWhite * exposure.scale <= kneeGain`), exact linear photometry applies.
 */
export function adaptScreenExposure(display, exposure, {
  kneeGain = 0.72,
  maxWhiteGain = 1.24,
  rolloff = 3.5,
} = {}) {
  const info = display?.userData?.info;
  const api = display?.userData?.api;
  if (!info?.display || !api?.setReferenceWhite) {
    throw new RangeError('adaptScreenExposure: target must be a display created by NEngine');
  }
  if (!(exposure?.scale > 0)) {
    throw new RangeError('adaptScreenExposure: exposure must come from createExposure');
  }
  const setWhite = Math.max(1e-3, info.display.white || info.screen?.luminance || REFERENCE_WHITE);
  const linearGain = setWhite * exposure.scale;
  const targetGain = linearGain <= kneeGain
    ? linearGain
    : kneeGain + (maxWhiteGain - kneeGain) * (1 - Math.exp(-(linearGain - kneeGain) / rolloff));
  const ref = setWhite / Math.max(1e-4, targetGain);
  api.setReferenceWhite(ref);
  return ref;
}

const DARK_SCREEN_MOOD = Object.freeze({
  label: 'Dark Screen Room',
  hemi: Object.freeze({ sky: Object.freeze([0, 0, 0]), ground: Object.freeze([0, 0, 0]), intensity: 0 }),
  key: Object.freeze({ color: Object.freeze([1, 1, 1]), intensity: 0, dir: Object.freeze([0, 1, 0]) }),
  fill: Object.freeze({ color: Object.freeze([1, 1, 1]), intensity: 0, dir: Object.freeze([0, 1, 0]) }),
  practical: Object.freeze({ color: Object.freeze([1, 1, 1]), intensity: 0, distance: 0, decay: 2 }),
  air: Object.freeze({ beam: 0.085, ribbon: 0.22 }),
});

const _meterPos = new T.Vector3();
const _meterPoint = (p, out) => {
  if (p?.isObject3D) {
    p.getWorldPosition(_meterPos);
    out[0] = _meterPos.x; out[1] = _meterPos.y; out[2] = _meterPos.z;
    return out;
  }
  out[0] = p[0]; out[1] = p[1]; out[2] = p[2];
  return out;
};

/**
 * Opt-in screen-to-lighting bridge connecting active displays (`createDisplay`, `createLaptop`,
 * `createHandheld`, `createProjectionScreen`) or a scene root to NEngine's lighting system
 * (`createEmitterPool`, `composeLighting`, `lighting_rig.js`).
 *
 * Frame-pure, seek-safe, and allocation-free in `update(t)` and `evaluate(t)`.
 */
export function createScreenLight(targets, opts = {}) {
  const fn = 'createScreenLight';
  const {
    exposure: expOpt = { keyLux: 8, biasStops: -0.25 },
    room = null,
    adaptExposure = true,
    exposureKnee = undefined,
    maxSpots = 2,
    maxPoints = 4,
    maxAreas = 0,
    white = null,
    adaptation = 0.75,
    constrained = false,
    theme = undefined,
    strength = 'restrained',
    flicker = true,
    softShadows = false,
  } = opts;

  const displays = [];
  const emitters = [];
  const seen = new Set();
  const collectOne = (node) => {
    if (!node?.isObject3D) throw new RangeError(`${fn}: each target must be an Object3D`);
    node.traverse((o) => {
      if (!o.userData?.nx?.anchors?.screen || !Array.isArray(o.userData?.emitters) || !o.userData.emitters.length) return;
      if (seen.has(o)) return;
      seen.add(o);
      displays.push(o);
      for (const e of o.userData.emitters) emitters.push(e);
    });
  };
  if (Array.isArray(targets)) {
    for (const t of targets) collectOne(t);
  } else {
    collectOne(targets);
  }
  if (!displays.length) throw new RangeError(`${fn}: no tagged screen displays found in targets`);

  const meterAt = expOpt && !expOpt.scale && (Array.isArray(expOpt.meterAt) || expOpt.meterAt?.isObject3D) ? expOpt.meterAt : null;
  let exposure = expOpt?.scale > 0
    ? expOpt
    : createExposure(meterAt ? { keyLux: 1 } : expOpt);

  const pool = createEmitterPool(emitters, {
    mode: 'physical',
    exposure,
    maxSpots,
    maxPoints,
    maxAreas,
    white,
    adaptation,
    constrained,
    theme,
    strength,
    flicker,
    softShadows,
  });

  // Pre-allocated state for zero-GC evaluation and exposure-cache tracking.
  const bounce = { lux: 0, color: [0, 0, 0] };
  const evaluated = { points: null, spots: null, areas: null, bounce };
  const lastWhite = new Float64Array(displays.length);
  lastWhite.fill(-1);
  let lastScale = -1;
  const meterScratch = [0, 0, 0];
  const hemiSky = [0, 0, 0];
  const hemiGround = [0, 0, 0];
  const bounceHemi = { sky: hemiSky, ground: hemiGround, intensity: 0 };

  function syncDisplays() {
    if (!adaptExposure) return;
    const scaleChanged = exposure.scale !== lastScale;
    lastScale = exposure.scale;
    for (let i = 0; i < displays.length; i++) {
      const wNow = displays[i].userData.info.display.white;
      if (!scaleChanged && lastWhite[i] === wNow) continue;
      lastWhite[i] = wNow;
      adaptScreenExposure(displays[i], exposure, exposureKnee);
    }
  }

  function evaluate(t = 0) {
    const slots = pool.evaluate(t);
    evaluated.points = slots.points;
    evaluated.spots = slots.spots;
    evaluated.areas = slots.areas ?? null;
    if (room && room.surfaceArea > 0 && pool.bounce.lumens > 0) {
      bounce.lux = interreflectedLux(pool.bounce.lumens, room.surfaceArea, room.reflectance ?? 0.35);
      const bc = pool.bounce.color;
      const peak = Math.max(bc[0], bc[1], bc[2], 1e-9);
      bounce.color[0] = bc[0] / peak;
      bounce.color[1] = bc[1] / peak;
      bounce.color[2] = bc[2] / peak;
    } else {
      bounce.lux = 0;
      bounce.color[0] = bounce.color[1] = bounce.color[2] = 0;
    }
    return evaluated;
  }

  function compose(t = 0, baseMood = null, extras = {}) {
    const base = baseMood === null
      ? DARK_SCREEN_MOOD
      : typeof baseMood === 'string'
        ? (MOODS[baseMood] ?? EXTENDED_MOODS[baseMood])
        : baseMood;
    if (!base) throw new RangeError(`${fn}: unknown mood "${String(baseMood)}"`);
    const slots = evaluate(t);
    let ambient = extras.hemi ?? null;
    if (room && bounce.lux > 0) {
      const e = (bounce.lux * exposure.scale) / Math.max(1e-6, linearLuminance(bounce.color));
      const baseHemi = extras.hemi ? { ...base.hemi, ...extras.hemi } : base.hemi;
      for (let c = 0; c < 3; c++) {
        hemiSky[c] = baseHemi.sky[c] * baseHemi.intensity + bounce.color[c] * e;
        hemiGround[c] = baseHemi.ground[c] * baseHemi.intensity + bounce.color[c] * e * 0.72;
      }
      const peak = Math.max(hemiSky[0], hemiSky[1], hemiSky[2], 1e-9);
      for (let c = 0; c < 3; c++) {
        hemiSky[c] /= peak;
        hemiGround[c] /= peak;
      }
      bounceHemi.intensity = peak;
      ambient = bounceHemi;
    }
    const extraPoints = extras.points;
    const extraSpots = extras.spots;
    const extraAreas = extras.areas;
    return composeLighting(base, {
      ...extras,
      ...(ambient ? { hemi: ambient } : {}),
      points: extraPoints ? [...slots.points, ...extraPoints] : slots.points,
      spots: extraSpots ? [...slots.spots, ...extraSpots] : slots.spots,
      ...(slots.areas || extraAreas ? { areas: extraAreas ? [...(slots.areas || []), ...extraAreas] : slots.areas } : {}),
    });
  }

  function measureLux(t, position, normal = null) {
    const pos = _meterPoint(position, meterScratch);
    return illuminanceAt(compose(t), pos, { exposureScale: exposure.scale, normal });
  }

  if (meterAt) {
    const metered = Math.max(0.25, measureLux(0, meterAt, expOpt.normal ?? null));
    const { meterAt: _m, normal: _n, ...rest } = expOpt;
    exposure = createExposure({ ...rest, keyLux: metered });
    pool.setExposure(exposure);
  }
  syncDisplays();

  return {
    displays,
    emitters,
    pool,
    get exposure() { return exposure; },
    syncExposure(next) {
      if (!(next?.scale > 0)) throw new RangeError(`${fn}: syncExposure needs an exposure from createExposure`);
      exposure = next;
      pool.setExposure(exposure);
      syncDisplays();
    },
    update(t = 0) {
      syncDisplays();
      pool.update(t);
    },
    evaluate,
    compose,
    illuminanceAt: measureLux,
  };
}

// ── Sets, monitors and panels ────────────────────────────────────────────────

function stock(K) {
  const { m, palette: P } = K;
  const named = (name, color, rough, metal = 0) => K.mat(color, rough, metal, { name });
  return {
    ...m,
    walnut: m.walnut,
    bakeliteBrown: named('setBakelite', '#3A2318', 0.26, 0.02),
    beige: named('setBeige', '#A79C86', 0.52),
    grey: named('setGrey', '#67635C', 0.5),
    charcoal: named('setCharcoal', '#2A2927', 0.46),
    black: named('setBlack', '#141413', 0.34),
    mask: named('setMask', '#1C1A17', 0.6),
    cream: named('setCream', '#B9AC90', 0.5),
    alloy: named('setAlloy', '#A6A49F', 0.34, 0.72),
    grille: K.mat(K.blend(P.brass, '#4A433A', 0.8), 0.95, 0, { name: 'setCloth' }),
    hammered: K.mat(K.blend(P.coal, P.blueShade, 0.4), 0.55, 0.1, { name: 'setEnamel' }),
    velvet: named('setVelvet', '#0C0B0B', 0.98),
  };
}

// Bezel ring whose inner wall slopes in to the lit area, with the face seated behind it.
function mountTube(K, g, name, spec, { cx = 0, cy, z, w, h, r = 0.02, depth = 0.02, slope = 0.012, material, lean = 0 }) {
  const holder = K.anchor(g, `${name}.front`, cx, cy, z);
  holder.rotation.x = -lean;
  const { lit } = spec;
  const gap = 0.002;
  const open = { w: lit.w + 2 * gap, h: lit.h + 2 * gap, r: (lit.corner ?? 0) + gap };
  const edge = Math.min(0.004, depth * 0.3);
  ringLoft(K, holder, material, [
    { z: 0, w, h, r },
    { z: depth - edge, w, h, r },
    { z: depth, w: w - 2 * edge, h: h - 2 * edge, r: Math.max(0.001, r - edge) },
    { z: depth, w: open.w + 2 * slope, h: open.h + 2 * slope, r: open.r + slope },
    { z: 0, ...open },
  ]).name = `${name}.bezel`;
  const node = K.anchor(holder, `${name}.screen`, 0, 0, (lit.sagitta ?? 0) + 0.0015);
  return createDisplayFace(K, node, name, { ...lit, masked: true, glass: { margin: 0.0015, back: 0.0025, tint: lit.tint } });
}

const knob = (K, g, material, name, x, y, z, r, d) => {
  const k = K.cyl(g, material, x, y, z + d / 2, r, d, 20, r * 0.86);
  k.rotation.x = PI / 2;
  k.name = `${name}.knob`;
  return k;
};

// Tapered housing of a tube set: full section behind the bezel, narrowing round the neck.
function tubeHousing(K, g, material, name, { w, h, r, zFront, zShoulder, zBack, cy, tail = 0.55, drop = 0 }) {
  const group = K.group(g, 0, cy, 0);
  loft(K, group, material, [
    { z: zBack, w: w * tail * 0.94, h: h * tail * 0.94, r: r * 0.7, cy: drop },
    { z: zBack + 0.012, w: w * tail, h: h * tail, r, cy: drop },
    { z: zShoulder, w: w * 0.985, h: h * 0.985, r },
    { z: zShoulder + 0.012, w, h, r },
    { z: zFront, w, h, r },
  ]).name = `${name}.housing`;
}

const STYLES = {
  // Tall wood column with a small screen near the top.
  column(K, g, name, spec, m) {
    const { w, d, h } = spec.size;
    K.boxOn(g, m.recess, 0, 0, 0, w - 0.05, 0.05, d - 0.05).name = `${name}.plinth`;
    K.roundedBox(g, m.walnut, 0, 0.05 + (h - 0.05) / 2, -0.012, w, h - 0.05, d - 0.024, { radius: 0.012 }).name = `${name}.case`;
    const zf = d / 2 - 0.024;
    K.box(g, m.grille, 0, 0.36, zf + 0.002, w - 0.14, 0.46, 0.006).name = `${name}.cloth`;
    for (const x of [-0.13, 0, 0.13]) K.box(g, m.walnut, x, 0.36, zf + 0.007, 0.012, 0.47, 0.012).name = `${name}.slat`;
    for (const x of [-0.06, 0.06]) knob(K, g, m.bakeliteBrown, name, x, 0.67, zf, 0.016, 0.016);
    return mountTube(K, g, name, spec, { cy: 0.87, z: zf, w: spec.lit.w + 0.09, h: spec.lit.h + 0.08, r: 0.03, depth: 0.018, slope: 0.018, material: m.cream });
  },
  // Broad cabinet on splayed legs, cloth grille under the tube.
  console(K, g, name, spec, m) {
    const { w, d, h } = spec.size;
    const leg = 0.21;
    const zf = d / 2 - 0.045;
    const zb = -d / 2;
    for (const x of [-1, 1]) for (const z of [zf - 0.05, -0.12]) {
      K.rod(g, m.walnut, [x * (w / 2 - 0.028), 0.0045, z + (z > 0 ? 0.028 : -0.028)], [x * (w / 2 - 0.06), leg + 0.01, z], 0.013, 12).name = `${name}.leg`;
      K.cylOn(g, m.brass, x * (w / 2 - 0.028), 0, z + (z > 0 ? 0.028 : -0.028), 0.014, 0.02, 12).name = `${name}.ferrule`;
    }
    const body = zf + 0.17;
    K.roundedBox(g, m.walnut, 0, leg + (h - leg) / 2, zf - body / 2, w, h - leg, body, { radius: 0.014 }).name = `${name}.case`;
    const back = K.group(g, 0, h - 0.31, 0);
    loft(K, back, m.bakeliteBrown, [
      { z: zb, w: 0.12, h: 0.12, r: 0.03 }, { z: zb + 0.1, w: 0.15, h: 0.15, r: 0.04 }, { z: zf - body + 0.004, w: w * 0.78, h: 0.38, r: 0.05 },
    ]).name = `${name}.neck`;
    const cy = h - 0.05 - spec.lit.h / 2 - 0.035;
    K.box(g, m.grille, 0, leg + 0.14, zf + 0.002, w - 0.07, 0.2, 0.006).name = `${name}.cloth`;
    K.box(g, m.brass, 0, leg + 0.247, zf + 0.004, w - 0.07, 0.005, 0.01).name = `${name}.trim`;
    for (const x of [-0.16, 0.16]) knob(K, g, m.cream, name, x, leg + 0.274, zf, 0.013, 0.016);
    return mountTube(K, g, name, spec, { cy, z: zf, w: w - 0.06, h: spec.lit.h + 0.066, r: 0.045, depth: 0.026, slope: 0.012, material: m.mask });
  },
  // One moulded shell with an arched crown.
  bakelite(K, g, name, spec, m) {
    const { w, d, h } = spec.size;
    const zf = d / 2 - 0.026;
    const arch = (sx, y0, y1, r) => {
      const out = [];
      const half = sx / 2;
      for (let i = 0; i <= 6; i++) { const a = (i / 6) * (PI / 2); out.push([half - r + r * Math.cos(a), y1 - r + r * Math.sin(a)]); }
      for (let i = 0; i <= 6; i++) { const a = PI / 2 + (i / 6) * (PI / 2); out.push([-half + r + r * Math.cos(a), y1 - r + r * Math.sin(a)]); }
      out.push([-half, y0], [half, y0]);
      return out;
    };
    loft(K, g, m.bakeliteBrown, [
      { z: -d / 2, outline: arch(w * 0.5, h * 0.22, h * 0.68, 0.07) },
      { z: -d / 2 + 0.03, outline: arch(w * 0.56, h * 0.16, h * 0.73, 0.08) },
      { z: -d / 2 + 0.16, outline: arch(w * 0.93, 0.012, h * 0.965, 0.12) },
      { z: zf - 0.03, outline: arch(w, 0.012, h, 0.13) },
      { z: zf - 0.008, outline: arch(w * 0.985, 0.014, h * 0.992, 0.126) },
      { z: zf, outline: arch(w * 0.95, 0.02, h * 0.975, 0.115) },
    ]).name = `${name}.case`;
    for (const x of [-1, 1]) K.boxOn(g, m.rubber, x * (w / 2 - 0.05), 0, 0.02, 0.036, 0.014, d * 0.6).name = `${name}.foot`;
    for (let i = 0; i < 4; i++) K.box(g, m.recess, 0, 0.052 + i * 0.0145, zf, 0.17, 0.006, 0.005).name = `${name}.louvre`;
    for (const x of [-0.145, 0.145]) knob(K, g, m.bakeliteBrown, name, x, 0.075, zf, 0.018, 0.018);
    return mountTube(K, g, name, spec, { cy: 0.225, z: zf - 0.002, w: spec.lit.w + 0.07, h: spec.lit.h + 0.06, r: 0.05, depth: 0.012, slope: 0.016, material: m.cream });
  },
  // Small carry-anywhere set: visor over the tube, wire handle, stub feet.
  visor(K, g, name, spec, m) {
    const { w, d, h } = spec.size;
    const zf = d / 2 - 0.042;
    const body = h - 0.034;
    tubeHousing(K, g, m.alloy, name, { w, h: body, r: 0.022, zFront: zf, zShoulder: -0.02, zBack: -d / 2, cy: 0.012 + body / 2, tail: 0.62 });
    for (const x of [-1, 1]) K.boxOn(g, m.rubber, x * (w / 2 - 0.03), 0, 0.01, 0.018, 0.016, d * 0.42).name = `${name}.foot`;
    const visor = K.group(g, 0, 0.012 + body / 2, zf);
    ringLoft(K, visor, m.black, [
      { z: 0, w: w - 0.004, h: body - 0.004, r: 0.02 }, { z: 0.034, w: w - 0.004, h: body - 0.004, r: 0.02 },
      { z: 0.034, w: w - 0.012, h: body - 0.012, r: 0.016 }, { z: 0, w: w - 0.012, h: body - 0.012, r: 0.016 },
    ]).name = `${name}.visor`;
    K.pipe(g, m.alloy, [[-w / 2 + 0.03, h - 0.026, -0.03], [-w / 2 + 0.036, h - 0.006, -0.03], [0, h - 0.004, -0.03], [w / 2 - 0.036, h - 0.006, -0.03], [w / 2 - 0.03, h - 0.026, -0.03]], 0.004, 8).name = `${name}.handle`;
    for (let i = 0; i < 3; i++) knob(K, g, m.alloy, name, w / 2 - 0.045 - i * 0.026, 0.03, zf, 0.007, 0.012);
    return mountTube(K, g, name, spec, { cy: 0.012 + body / 2 + 0.014, z: zf - 0.001, w: spec.lit.w + 0.018, h: spec.lit.h + 0.018, r: 0.024, depth: 0.012, slope: 0.005, material: m.mask });
  },
  // Plastic portable with a control strip beside the tube and a folded rod aerial.
  portable(K, g, name, spec, m) {
    const { w, d, h } = spec.size;
    const zf = d / 2 - 0.02;
    const body = h - 0.078;
    tubeHousing(K, g, m.charcoal, name, { w, h: body, r: 0.016, zFront: zf, zShoulder: 0.02, zBack: -d / 2, cy: 0.01 + body / 2, tail: 0.66, drop: -0.02 });
    for (const x of [-1, 1]) K.boxOn(g, m.rubber, x * (w / 2 - 0.05), 0, 0.03, 0.03, 0.014, d * 0.4).name = `${name}.foot`;
    const top = body + 0.01;
    for (const x of [-1, 1]) K.rod(g, m.charcoal, [x * 0.12, top - 0.02, 0.02], [x * 0.105, top + 0.056, 0.02], 0.009, 10).name = `${name}.post`;
    K.roundedBox(g, m.charcoal, 0, top + 0.056, 0.02, 0.24, 0.024, 0.034, { radius: 0.01 }).name = `${name}.handle`;
    K.rod(g, m.alloy, [-0.12, top + 0.004, -0.02], [0.13, top + 0.004, -0.02], 0.0032, 8).name = `${name}.aerial`;
    const strip = w / 2 - 0.034;
    K.box(g, m.alloy, strip, 0.01 + body / 2, zf + 0.003, 0.05, body - 0.04, 0.008).name = `${name}.strip`;
    knob(K, g, m.black, name, strip, body - 0.05, zf + 0.007, 0.017, 0.012);
    knob(K, g, m.black, name, strip, body - 0.098, zf + 0.007, 0.012, 0.012);
    for (let i = 0; i < 5; i++) K.box(g, m.recess, strip, 0.06 + i * 0.013, zf + 0.0075, 0.034, 0.005, 0.003).name = `${name}.louvre`;
    return mountTube(K, g, name, spec, { cx: -0.026, cy: 0.01 + body / 2, z: zf - 0.001, w: spec.lit.w + 0.028, h: spec.lit.h + 0.04, r: 0.018, depth: 0.017, slope: 0.008, material: m.black });
  },
  // Wedge-sided terminal: the face leans back above a broad base.
  wedge(K, g, name, spec, m) {
    const { w, d, h } = spec.size;
    const lean = 0.09;
    const zf = d / 2;
    const side = [[zf - 0.03, 0.012], [zf - 0.004, 0.03], [zf - 0.004 - h * lean, h - 0.02], [zf - 0.03 - h * lean, h], [-d / 2 + 0.1, h - 0.012], [-d / 2, h * 0.62], [-d / 2, 0.05], [-d / 2 + 0.03, 0.012]];
    const shape = new T.Shape();
    side.forEach(([z, y], i) => (i ? shape.lineTo(z, y) : shape.moveTo(z, y)));
    shape.closePath();
    const shell = K.group(g, w / 2 - 0.003, 0, 0);
    shell.rotation.y = -PI / 2;
    K.carve(shell, m.beige, shape, w - 0.006, 0.003).name = `${name}.case`;
    for (const x of [-1, 1]) K.boxOn(g, m.rubber, x * (w / 2 - 0.06), 0, 0, 0.03, 0.014, d * 0.6).name = `${name}.foot`;
    const cy = h * 0.52;
    const z = zf - 0.004 - (cy - 0.03) * lean * (h / (h - 0.05)) + 0.001;
    K.box(g, m.charcoal, w / 2 - 0.05, 0.045, zf - 0.004, 0.03, 0.008, 0.01).name = `${name}.badge`;
    return mountTube(K, g, name, spec, { cx: -0.045, cy, z, w: spec.lit.w + 0.075, h: spec.lit.h + 0.06, r: 0.03, depth: 0.008, slope: 0.022, material: m.charcoal, lean: Math.atan(lean) });
  },
  // Box monitor on its own chin of controls.
  monitor(K, g, name, spec, m) {
    const { w, d, h } = spec.size;
    const zf = d / 2 - 0.02;
    tubeHousing(K, g, m.beige, name, { w, h: h - 0.008, r: 0.012, zFront: zf, zShoulder: 0.05, zBack: -d / 2, cy: 0.008 + (h - 0.008) / 2, tail: 0.72, drop: 0.01 });
    for (const x of [-1, 1]) K.boxOn(g, m.rubber, x * (w / 2 - 0.05), 0, zf - 0.06, 0.03, 0.012, 0.05).name = `${name}.foot`;
    K.boxOn(g, m.rubber, 0, 0, -0.03, 0.12, 0.06, 0.05).name = `${name}.foot`;
    K.box(g, m.charcoal, 0.03, 0.033, zf + 0.001, w - 0.13, 0.022, 0.006).name = `${name}.door`;
    knob(K, g, m.charcoal, name, -w / 2 + 0.03, 0.033, zf, 0.009, 0.01);
    return mountTube(K, g, name, spec, { cy: h / 2 + 0.018, z: zf - 0.001, w: w - 0.02, h: spec.lit.h + 0.044, r: 0.016, depth: 0.021, slope: 0.012, material: m.charcoal });
  },
  // Desktop tube monitor on a tilt-and-swivel foot.
  swivel(K, g, name, spec, m) {
    const { w, d, h } = spec.size;
    const foot = 0.052;
    const zf = d / 2 - 0.018;
    const body = h - foot;
    K.lathe(g, m.beige, [[0, 0], [0.13, 0], [0.132, 0.008], [0.1, 0.02], [0.085, 0.034], [0, 0.034]], 0, 0, -0.01, 32).name = `${name}.base`;
    K.lathe(g, m.beige, [[0, 0.036], [0.08, 0.036], [0.095, foot + 0.02], [0, foot + 0.02]], 0, 0, -0.01, 32).name = `${name}.neckring`;
    tubeHousing(K, g, m.beige, name, { w, h: body, r: 0.016, zFront: zf, zShoulder: 0.06, zBack: -d / 2, cy: foot + body / 2, tail: 0.56, drop: 0.02 });
    for (let i = 0; i < 4; i++) K.box(g, m.grey, 0.06 + i * 0.028, foot + 0.022, zf + 0.002, 0.018, 0.007, 0.006).name = `${name}.button`;
    return mountTube(K, g, name, spec, { cy: foot + body / 2 + 0.016, z: zf - 0.001, w: spec.lit.w + 0.05, h: spec.lit.h + 0.045, r: 0.016, depth: 0.019, slope: 0.016, material: m.beige });
  },
  // Large living-room set with a speaker strip each side.
  cube(K, g, name, spec, m) {
    const { w, d, h } = spec.size;
    const zf = d / 2 - 0.024;
    tubeHousing(K, g, m.charcoal, name, { w, h: h - 0.012, r: 0.018, zFront: zf, zShoulder: 0.09, zBack: -d / 2, cy: 0.012 + (h - 0.012) / 2, tail: 0.56, drop: -0.05 });
    K.boxOn(g, m.black, 0, 0, 0.02, w * 0.8, 0.03, d * 0.7).name = `${name}.foot`;
    for (const x of [-1, 1]) K.box(g, m.black, x * (w / 2 - 0.022), h / 2 + 0.03, zf + 0.001, 0.022, h - 0.17, 0.008).name = `${name}.speaker`;
    for (let i = 0; i < 5; i++) K.box(g, m.grey, 0.07 + i * 0.034, 0.055, zf + 0.001, 0.022, 0.008, 0.006).name = `${name}.button`;
    return mountTube(K, g, name, spec, { cy: h / 2 + 0.034, z: zf - 0.001, w: spec.lit.w + 0.048, h: spec.lit.h + 0.052, r: 0.022, depth: 0.025, slope: 0.018, material: m.black });
  },
  // Steel instrument case, round tube upper left, knob field right and below.
  scope(K, g, name, spec, m) {
    const { w, d, h } = spec.size;
    const zf = d / 2 - 0.03;
    K.roundedBox(g, m.hammered, 0, 0.018 + (h - 0.036) / 2, zf - (d - 0.035) / 2, w, h - 0.036, d - 0.035, { radius: 0.008 }).name = `${name}.case`;
    for (const x of [-1, 1]) for (const z of [-0.2, 0.2]) K.cylOn(g, m.rubber, x * (w / 2 - 0.04), 0, z, 0.013, 0.02, 14).name = `${name}.foot`;
    K.pipe(g, m.black, [[0, h - 0.024, -0.1], [0, h - 0.004, -0.08], [0, h - 0.004, 0.08], [0, h - 0.024, 0.1]], 0.0045, 8).name = `${name}.handle`;
    K.box(g, m.alloy, 0, h / 2, zf + 0.001, w - 0.014, h - 0.05, 0.004).name = `${name}.panel`;
    K.box(g, m.charcoal, 0, 0.1, zf + 0.004, w - 0.05, 0.004, 0.004).name = `${name}.rule`;
    for (const y of [0.33, 0.27, 0.21]) for (const x of [0.085, 0.125]) knob(K, g, m.black, name, x, y, zf + 0.003, x > 0.1 ? 0.009 : 0.013, 0.018);
    for (const x of [-0.11, -0.055, 0, 0.055, 0.11]) knob(K, g, m.black, name, x, 0.062, zf + 0.003, 0.0125, 0.02);
    return mountTube(K, g, name, spec, { cx: -0.05, cy: h - 0.13, z: zf + 0.002, w: 0.156, h: 0.156, r: 0.078, depth: 0.022, slope: 0.008, material: m.black });
  },
  // Wall-hung or free-standing panel.
  panel(K, g, name, spec, m) {
    const { w, h, d } = spec.size;
    const head = spec.head;
    const y0 = h - head.h;
    const material = m[spec.skin ?? 'black'];
    const zf = spec.stand ? spec.stand.z ?? 0.02 : d / 2;
    const shell = K.group(g, 0, y0 + head.h / 2, 0);
    loft(K, shell, material, [
      { z: zf - head.d, w: head.w * (head.tail ?? 0.8), h: head.h * (head.tail ?? 0.8), r: 0.01 },
      { z: zf - head.d * 0.5, w: head.w * 0.985, h: head.h * 0.985, r: 0.008 },
      { z: zf - head.lip, w: head.w, h: head.h, r: head.r ?? 0.006 },
      { z: zf, w: head.w, h: head.h, r: head.r ?? 0.006 },
    ]).name = `${name}.shell`;
    if (spec.stand) {
      const s = spec.stand;
      K.roundedSlab(g, m[s.skin ?? spec.skin ?? 'black'], 0, 0, 0, s.w, s.t, d, s.r ?? 0.02).name = `${name}.base`;
      K.boxOn(g, m[s.skin ?? spec.skin ?? 'black'], 0, s.t, zf - head.d * 0.5 - s.post / 2, s.pillar, y0 - s.t + Math.min(0.12, head.h * 0.3), s.post).name = `${name}.pillar`;
    }
    const cy = y0 + (head.chin ?? 0) + (head.h - (head.chin ?? 0)) / 2;
    const node = K.anchor(g, `${name}.screen`, 0, cy, zf + 0.0012);
    return createDisplayFace(K, node, name, { ...spec.lit, glass: { margin: Math.max(0.0008, Math.min(head.w - spec.lit.w, head.h - spec.lit.h - (head.chin ?? 0)) / 2 - 0.0015), back: 0.001 } });
  },
};

const tube = (w, h, diagonal, over = {}) => ({
  w, h, corner: 0.022, curve: 'sphere', sagitta: tubeSagitta(diagonal, over.flatness ?? 1), luminance: 120, white: WHITE_POINTS.p4, refreshHz: 50,
  power: 'valve_tube', polarity: 'mono', content: 'picture', tint: '#2C312C', base: '#2C312C', gloss: 0.12, ...over,
});

/** Build data per variant: overall size, housing style and lit face. */
const SETS = {
  'screen.column_1949': { style: 'column', floor: true, size: { w: 0.525, d: 0.267, h: 1.105 }, lit: tube(0.254, 0.191, 0.318, { corner: 0.034, luminance: 100 }) },
  'screen.bakelite_1950': { style: 'bakelite', size: { w: 0.41, d: 0.42, h: 0.39 }, lit: tube(0.225, 0.17, 0.282, { corner: 0.036, luminance: 100 }) },
  'screen.console_1955': { style: 'console', floor: true, size: { w: 0.51, d: 0.57, h: 0.885 }, lit: tube(0.345, 0.27, 0.432, { corner: 0.045 }) },
  'screen.oscilloscope_1960': {
    style: 'scope', size: { w: 0.325, d: 0.61, h: 0.42 },
    lit: tube(0.114, 0.114, 0.114, { corner: 0.057, luminance: 60, white: WHITE_POINTS.p31, adapt: 0.12, refreshHz: 60, content: 'wave', curve: 'flat', sagitta: 0, tint: '#1B231F', base: '#1B231F', inset: 0.08, reference: 90 }),
  },
  'screen.transistor_portable_1960': { style: 'visor', size: { w: 0.21, d: 0.25, h: 0.22 }, lit: tube(0.162, 0.122, 0.203, { corner: 0.018, refreshHz: 60, power: 'transistor_tube' }) },
  'screen.portable_1980': {
    style: 'portable', size: { w: 0.336, d: 0.4, h: 0.397 },
    lit: tube(0.243, 0.182, 0.304, { corner: 0.012, curve: 'cylinder', sagitta: 0.0143, luminance: 200, white: WHITE_POINTS.d93, refreshHz: 60, power: 'transistor_tube', polarity: 'colour' }),
  },
  'screen.video_terminal_1978': {
    style: 'wedge', size: { w: 0.457, d: 0.362, h: 0.368 },
    lit: tube(0.24, 0.18, 0.3, { corner: 0.018, luminance: 110, refreshHz: 60, power: 'transistor_tube', content: 'text', grid: [80, 16], inset: 0.09 }),
  },
  'screen.composite_monitor_1984': {
    style: 'monitor', size: { w: 0.363, d: 0.399, h: 0.317 },
    lit: tube(0.265, 0.199, 0.33, { corner: 0.016, luminance: 160, white: WHITE_POINTS.d93, refreshHz: 60, power: 'transistor_tube', polarity: 'colour', content: 'text', grid: [40, 12], inset: 0.13 }),
  },
  'screen.tube_television_1996': {
    style: 'cube', size: { w: 0.66, d: 0.521, h: 0.603 },
    lit: tube(0.549, 0.411, 0.686, { corner: 0.02, flatness: 1.5, luminance: 300, white: WHITE_POINTS.d65, refreshHz: 60, power: 'blanked_tube', polarity: 'colour' }),
  },
  'screen.tube_monitor_1999': {
    style: 'swivel', size: { w: 0.41, d: 0.42, h: 0.402 },
    lit: tube(0.325, 0.244, 0.406, { corner: 0.01, flatness: 1.6, luminance: 110, white: WHITE_POINTS.d93, refreshHz: 85, power: 'blanked_tube', polarity: 'positive', content: 'text', grid: [90, 20] }),
  },
  'screen.plasma_2008': {
    style: 'panel', wall: true, size: { w: 1.233, d: 0.093, h: 0.723 }, head: { w: 1.233, h: 0.723, d: 0.093, lip: 0.02, tail: 0.86, r: 0.008 },
    lit: { w: 1.106, h: 0.622, luminance: 200, power: 'plasma', polarity: 'colour', content: 'picture' },
  },
  'screen.lcd_monitor_2010': {
    style: 'panel', size: { w: 0.569, d: 0.21, h: 0.433 }, head: { w: 0.569, h: 0.342, d: 0.05, lip: 0.016, tail: 0.6, chin: 0.012 },
    stand: { w: 0.26, t: 0.014, pillar: 0.07, post: 0.03, r: 0.09, z: 0.03 },
    lit: { w: 0.531, h: 0.299, luminance: 250, power: 'lamp_panel', polarity: 'positive', content: 'text', grid: [96, 20] },
  },
  'screen.thin_panel_2024': {
    style: 'panel', skin: 'charcoal', size: { w: 1.441, d: 0.235, h: 0.878 }, head: { w: 1.441, h: 0.826, d: 0.045, lip: 0.006, tail: 0.6, r: 0.003 },
    stand: { w: 0.47, t: 0.01, pillar: 0.34, post: 0.026, r: 0.012, z: 0.022, skin: 'charcoal' },
    lit: { w: 1.4288, h: 0.8037, luminance: 800, refreshHz: 120, power: 'emissive_panel', polarity: 'colour', content: 'picture', black: 0 },
  },
};

/**
 * Television set, monitor, terminal head or oscilloscope. Floor-standing sets are furniture, the
 * rest are props; wall panels are mounted at their own bottom edge.
 */
export function createDisplay(K, parent, opts = {}) {
  const { variant = 'tube_television_1996' } = opts;
  const id = variant.includes('.') ? variant : `screen.${variant}`;
  const spec = SETS[id];
  if (!spec) throw new RangeError(`createDisplay: unknown variant "${variant}" (expected one of: ${Object.keys(SETS).join(', ')})`);
  const name = uid('Display', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const face = STYLES[spec.style](K, g, name, spec, stock(K));
  const row = SCREEN_VARIANTS[id];
  if (spec.floor) {
    const { w, d, h } = spec.size;
    tagFurniture(g, {
      id: name, kind: 'television', com: 'measured', ...bodySpec(g, row),
      solids: spec.style === 'console'
        ? [solidSpan('cabinet', -w / 2, w / 2, 0.21, h, -d / 2, d / 2), solidSpan('legs', -w / 2 + 0.014, w / 2 - 0.014, 0, 0.21, -0.165, d / 2 - 0.05)]
        : [solidSpan('cabinet', -w / 2, w / 2, 0, h, -d / 2, d / 2)],
    });
  } else {
    tagProp(g, { id: name, key: Boolean(opts.key), mounted: Boolean(spec.wall), instrument: spec.style === 'scope', com: 'measured', ...bodySpec(g, row) });
  }
  tagAnchors(g, { screen: face.anchor });
  const emitSource = (spec.lit.white === WHITE_POINTS.p31 || spec.lit.white === WHITE_POINTS.p1)
    ? 'crt_green'
    : spec.style === 'panel'
      ? 'flat_panel'
      : 'crt_screen';
  const emit = tagScreenEmitter(g, face, { source: emitSource, years: [row.eraStart, row.eraEnd] });
  if (opts.content) face.api.setContent(opts.content);
  return expose(g, face.api, { screen: face.node, screenFace: face.face, screenLight: emit.anchor }, displayInfo(face, { ...spec.size }));
}

// ── Projection ───────────────────────────────────────────────────────────────

const PROJECTION = {
  'screen.cinema_scope': {
    size: { w: 12.7, d: 0.14, h: 5.72 },
    lit: { w: 12, h: 5.02, luminance: 48, white: WHITE_POINTS.cinema, refreshHz: 48, power: 'shutter', polarity: 'colour', content: 'picture', adapt: 0.8, reference: 60, base: '#C9C5BC', gloss: 0.95, black: 0.004, glass: null },
  },
  'screen.home_projection_1955': {
    size: { w: 1.37, d: 0.7, h: 1.9 },
    lit: { w: 1.27, h: 0.95, luminance: 30, white: WHITE_POINTS.cinema, refreshHz: 48, power: 'shutter', polarity: 'colour', content: 'picture', adapt: 0.8, reference: 50, base: '#C9C5BC', gloss: 0.9, black: 0.01, glass: null },
  },
};

/** Reflective screen; its face glows with the projected picture and is matt white when dark. */
export function createProjectionScreen(K, parent, opts = {}) {
  const { variant = 'cinema_scope' } = opts;
  const id = variant.includes('.') ? variant : `screen.${variant}`;
  const spec = PROJECTION[id];
  if (!spec) throw new RangeError(`createProjectionScreen: unknown variant "${variant}" (expected one of: ${Object.keys(PROJECTION).join(', ')})`);
  const name = uid('ProjectionScreen', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const m = stock(K);
  const { w, d, h } = spec.size;
  const { lit } = spec;
  const row = SCREEN_VARIANTS[id];
  let node;
  if (id === 'screen.cinema_scope') {
    const cy = h / 2;
    const frame = K.group(g, 0, cy, 0);
    ringLoft(K, frame, m.velvet, [
      { z: -d / 2, w, h, r: 0.02 }, { z: d / 2 - 0.02, w, h, r: 0.02 }, { z: d / 2, w: w - 0.04, h: h - 0.04, r: 0.01 },
      { z: d / 2, w: lit.w + 0.02, h: lit.h + 0.02, r: 0 }, { z: -d / 2, w: lit.w - 0.02, h: lit.h - 0.02, r: 0 },
    ]).name = `${name}.masking`;
    K.box(frame, K.mat('#C9C5BC', 0.95, 0, { name: 'screenSheet' }), 0, 0, -d / 2 + 0.03, lit.w + 0.004, lit.h + 0.004, 0.004).name = `${name}.sheet`;
    node = K.anchor(frame, `${name}.screen`, 0, 0, -d / 2 + 0.0328);
  } else {
    const top = h - 0.02;
    const bottom = top - lit.h - 0.05;
    K.cylOn(g, m.alloy, 0, 0.12, -0.05, 0.012, h - 0.12, 14).name = `${name}.post`;
    for (let i = 0; i < 3; i++) {
      const a = PI / 2 + (i * 2 * PI) / 3;
      K.rod(g, m.alloy, [0, 0.36, -0.05], [Math.cos(a) * 0.46, 0.0085, -0.05 + Math.sin(a) * 0.46], 0.008, 10).name = `${name}.leg`;
    }
    K.roundedBox(g, m.hammered, 0, bottom - 0.03, -0.02, w, 0.062, 0.062, { radius: 0.02 }).name = `${name}.case`;
    K.rod(g, m.alloy, [-lit.w / 2 - 0.03, top, -0.02], [lit.w / 2 + 0.03, top, -0.02], 0.008, 10).name = `${name}.rail`;
    K.box(g, m.velvet, 0, bottom + (top - bottom) / 2, -0.021, lit.w + 0.05, top - bottom, 0.0012).name = `${name}.border`;
    K.box(g, K.mat('#C9C5BC', 0.95, 0, { name: 'screenSheet' }), 0, bottom + 0.025 + lit.h / 2, -0.0198, lit.w, lit.h, 0.0012).name = `${name}.sheet`;
    node = K.anchor(g, `${name}.screen`, 0, bottom + 0.025 + lit.h / 2, -0.0188);
  }
  const face = createDisplayFace(K, node, name, lit);
  if (id === 'screen.cinema_scope') tagProp(g, { id: name, mounted: true, com: 'measured', ...bodySpec(g, row) });
  else {
    tagFurniture(g, {
      id: name, kind: 'projectionScreen', com: 'measured', ...bodySpec(g, row),
      solids: [solidSpan('stand', -0.41, 0.41, 0, 0.36, -0.29, 0.42), solidSpan('sheet', -w / 2, w / 2, h - lit.h - 0.15, h, -0.064, 0.012)],
    });
  }
  tagAnchors(g, { screen: face.anchor });
  const emit = tagScreenEmitter(g, face, { source: 'projection_screen', years: [row.eraStart, row.eraEnd] });
  if (opts.content) face.api.setContent(opts.content);
  return expose(g, face.api, { screen: face.node, screenFace: face.face, screenLight: emit.anchor }, displayInfo(face, { ...spec.size }));
}

export const SCREENS_CATALOG = Object.freeze({ createDisplay, createProjectionScreen });

/** Citations used by the screen rows on top of the shared registry. */
export const SCREEN_SOURCES = Object.freeze({
  VAM371996: 'Victoria and Albert Museum, item O371996: tall console television receiver, 1949 (dimensions)',
  SMG241620: 'Science Museum Group, object co241620: moulded table television receiver, 1950-54 (dimensions, 15.1 kg)',
  SMG34497: 'Science Museum Group, object co34497: 17-inch console television receiver, 1955 (dimensions, 60 kg)',
  SMG34691: 'Science Museum Group, object co34691: laboratory oscilloscope, 1950s (18.25 kg)',
  SMG8413355: 'Science Museum Group, object co8413355: laboratory oscilloscope (dimensions)',
  SMG8067402: 'Science Museum Group, object co8067402: 8-inch transistor portable television, 1960-61 (dimensions, 3 kg)',
  CRTDB: 'Enthusiast cathode-ray tube database, single model entries (dimensions and weights, not checked against makers\' sheets)',
  TERMINAL1978: 'Maker\'s technical manual for a 24 by 80 character video terminal (1978), chapter 1',
  TUBEMAKER1961: 'Tube maker\'s technical publication TPM-1508A (October 1961), Phosphors for Cathode-Ray Tubes: chromaticity tables',
  PANEL2008: 'Maker\'s specification sheet for a 50-inch plasma panel (2008)',
  PANEL2010: 'Maker\'s specification page for a 24-inch desktop liquid-crystal monitor (569 x 210 x 433 mm, 4 kg, 250 cd/m^2)',
  PANEL2024: 'Maker\'s specification page for a 65-inch emissive television panel (2024)',
  CINEMAGUIDE: 'Cinema trade guide to theatre screen sizes (10-15 m by 4-6 m)',
  HEATER: 'Electronics-repair newsgroup notes: a tube heater nears full emission in about 11 s and the high voltage bleeds off over a few seconds',
});

const setRow = ({ id, kg, lo = kg * 0.85, hi = kg * 1.15, massBasis, massSrc, sizeBasis, src, density, body, note, ...row }) => {
  const size = (SETS[id] || PROJECTION[id]).size;
  return {
    status: 'reconstruction', family: 'screen', ...row, id,
    factory: SETS[id] ? 'createDisplay' : 'createProjectionScreen', options: { variant: id },
    dims: { w: size.w, d: size.d, h: size.h, basis: sizeBasis, src: src[0] },
    mass: { value: kg, lo, hi, basis: massBasis, src: massSrc ?? src[0] },
    src,
    body: { fallback: 'abs', ...body, mesh: { faceplate: { material: 'leadGlass' }, screenFace: { mode: 'skip' }, screenContent: { mode: 'skip' }, ...(body?.mesh || {}) } },
    ...(note ? { note } : {}),
  };
};

/**
 * Variant rows. The tube, chassis and transformer inside a set are not modelled; the density given
 * to its housing is the average that reproduces the recorded mass.
 */
export const SCREEN_VARIANTS = defineVariants([
  setRow({
    id: 'screen.cinema_scope', form: 'projection', label: 'Cinema screen with black masking, 2.39:1', eraStart: 1953, eraEnd: null, culture: ['international'], style: 'scope_masked',
    kg: 150, lo: 80, hi: 260, massBasis: 'est', massSrc: 'ASSUMED', sizeBasis: 'est', src: ['CINEMAGUIDE', 'SMPTE431'], materials: ['pvc', 'velvet', 'aluminium'],
    body: { mesh: { masking: { density: 69 }, sheet: { density: 125 } } },
  }),
  setRow({
    id: 'screen.home_projection_1955', form: 'projection', label: 'Folding home-movie screen on a tripod', eraStart: 1935, eraEnd: 1985, culture: ['american', 'european'], style: 'tripod_roller',
    kg: 5.9, lo: 4, hi: 9, massBasis: 'assumed', massSrc: 'ASSUMED', sizeBasis: 'assumed', src: ['ASSUMED'], materials: ['steel', 'aluminium', 'cotton'],
    body: { mesh: { post: { material: 'steel', fill: 0.25 }, leg: { material: 'steel', fill: 0.3 }, rail: { material: 'steel', fill: 0.3 }, case: { material: 'aluminium', fill: 0.16 }, border: { density: 300 }, sheet: { density: 300 } } },
  }),
  setRow({
    id: 'screen.column_1949', form: 'crt_console', label: 'Tall console set, small screen high in a wood column', eraStart: 1946, eraEnd: 1952, culture: ['british'], style: 'walnut_column',
    kg: 28, lo: 20, hi: 40, massBasis: 'est', massSrc: 'SMG', sizeBasis: 'rec', src: ['VAM371996', 'TUBEMAKER1961'], materials: ['walnut', 'sodaGlass', 'linen', 'bakelite'], tipMin: 0.15,
    body: { mesh: { case: { density: 164 }, plinth: { material: 'pine' }, cloth: { material: 'linen' }, slat: { material: 'walnut' }, bezel: { material: 'bakelite' }, knob: { material: 'bakelite' } } },
  }),
  setRow({
    id: 'screen.bakelite_1950', form: 'crt_table', label: 'Moulded table set with a bulging tube', eraStart: 1950, eraEnd: 1954, culture: ['british'], style: 'moulded_shell',
    kg: 15.1, massBasis: 'rec', sizeBasis: 'rec', src: ['SMG241620', 'TUBEMAKER1961'], materials: ['bakelite', 'leadGlass', 'rubber'],
    body: { mesh: { case: { density: 278 }, bezel: { material: 'bakelite' }, knob: { material: 'bakelite' }, louvre: { material: 'bakelite' }, foot: { material: 'rubber' } } },
  }),
  setRow({
    id: 'screen.console_1955', form: 'crt_console', label: 'Seventeen-inch console set on splayed legs', eraStart: 1953, eraEnd: 1962, culture: ['british'], style: 'splayed_leg',
    kg: 60, massBasis: 'rec', sizeBasis: 'rec', src: ['SMG34497', 'TUBEMAKER1961'], materials: ['walnut', 'leadGlass', 'bakelite', 'linen', 'brass'],
    body: { mesh: { case: { density: 355 }, neck: { density: 380 }, cloth: { material: 'linen' }, trim: { material: 'brass' }, bezel: { material: 'bakelite' }, knob: { material: 'bakelite' }, leg: { material: 'beech' }, ferrule: { material: 'brass', fill: 0.3 } } },
  }),
  setRow({
    id: 'screen.oscilloscope_1960', form: 'crt_table', label: 'Laboratory oscilloscope with a round tube', eraStart: 1958, eraEnd: 1972, culture: ['british', 'american'], style: 'knob_field',
    kg: 18.25, hi: 30, massBasis: 'rec', massSrc: 'SMG34691', sizeBasis: 'rec', src: ['SMG8413355', 'SMG34691', 'TUBEMAKER1961'], materials: ['steel', 'aluminium', 'leadGlass', 'bakelite'],
    body: { mesh: { case: { density: 227 }, panel: { material: 'aluminium' }, rule: { material: 'aluminium' }, knob: { material: 'bakelite' }, bezel: { material: 'bakelite' }, foot: { material: 'rubber' }, handle: { material: 'leather' } } },
    note: 'Size and mass come from two different recorded instruments',
  }),
  setRow({
    id: 'screen.transistor_portable_1960', form: 'crt_table', label: 'First-generation transistor portable with a visor', eraStart: 1960, eraEnd: 1965, culture: ['japanese'], style: 'visor_portable',
    kg: 3, massBasis: 'rec', sizeBasis: 'rec', src: ['SMG8067402'], materials: ['aluminium', 'leadGlass', 'abs'],
    body: { mesh: { housing: { density: 318 }, visor: { material: 'abs' }, handle: { material: 'aluminium' }, foot: { material: 'rubber' }, knob: { material: 'aluminium' } } },
  }),
  setRow({
    id: 'screen.portable_1980', form: 'crt_table', label: 'Twelve-inch colour portable with a side strip', eraStart: 1974, eraEnd: 1986, culture: ['japanese'], style: 'side_strip',
    kg: 12.5, massBasis: 'spec', sizeBasis: 'spec', src: ['CRTDB'], materials: ['abs', 'leadGlass', 'aluminium'],
    body: { mesh: { housing: { density: 316 }, strip: { material: 'aluminium', fill: 0.3 }, aerial: { material: 'brass', fill: 0.4 }, foot: { material: 'rubber' } } },
  }),
  setRow({
    id: 'screen.video_terminal_1978', form: 'crt_table', label: 'Character terminal with a leaning face', eraStart: 1975, eraEnd: 1986, culture: ['american'], style: 'wedge_terminal',
    kg: 13.6, massBasis: 'spec', sizeBasis: 'spec', src: ['TERMINAL1978', 'TUBEMAKER1961'], materials: ['abs', 'leadGlass'],
    body: { mesh: { case: { density: 212 }, foot: { material: 'rubber' } } },
  }),
  setRow({
    id: 'screen.composite_monitor_1984', form: 'crt_table', label: 'Thirteen-inch colour monitor for a home computer', eraStart: 1982, eraEnd: 1990, culture: ['japanese', 'american'], style: 'box_monitor',
    kg: 11.6, massBasis: 'spec', sizeBasis: 'spec', src: ['CRTDB'], materials: ['abs', 'leadGlass'],
    body: { mesh: { housing: { density: 231 }, foot: { material: 'rubber' } } },
  }),
  setRow({
    id: 'screen.tube_television_1996', form: 'crt_table', label: 'Twenty-seven-inch living-room tube set', eraStart: 1988, eraEnd: 2005, culture: ['international'], style: 'black_cube',
    kg: 40.7, massBasis: 'spec', sizeBasis: 'spec', src: ['CRTDB'], materials: ['abs', 'leadGlass'],
    body: { mesh: { housing: { density: 141 } } },
  }),
  setRow({
    id: 'screen.tube_monitor_1999', form: 'crt_table', label: 'Seventeen-inch tube monitor on a swivel foot', eraStart: 1995, eraEnd: 2006, culture: ['international'], style: 'swivel_foot',
    kg: 15.4, massBasis: 'spec', sizeBasis: 'spec', src: ['CRTDB'], materials: ['abs', 'leadGlass'],
    body: { mesh: { housing: { density: 232 } } },
  }),
  setRow({
    id: 'screen.plasma_2008', form: 'flat', label: 'Fifty-inch plasma panel, wall hung', eraStart: 2000, eraEnd: 2014, culture: ['international'], style: 'deep_panel',
    kg: 33.6, massBasis: 'spec', sizeBasis: 'spec', src: ['PANEL2008'], materials: ['sodaGlass', 'aluminium', 'steel'],
    body: { mesh: { shell: { density: 411 }, faceplate: { material: 'sodaGlass' } } },
  }),
  setRow({
    id: 'screen.lcd_monitor_2010', label: 'Twenty-four-inch desktop liquid-crystal monitor', eraStart: 2006, eraEnd: 2018, culture: ['international'], style: 'desk_panel',
    kg: 4, massBasis: 'spec', sizeBasis: 'spec', src: ['PANEL2010'], materials: ['abs', 'sodaGlass', 'steel'],
    body: { mesh: { shell: { density: 335 }, base: { density: 900 }, pillar: { density: 700 }, faceplate: { material: 'sodaGlass' } } },
  }),
  setRow({
    id: 'screen.thin_panel_2024', label: 'Sixty-five-inch emissive panel on a low stand', eraStart: 2018, eraEnd: null, culture: ['international'], style: 'thin_panel',
    kg: 18.5, massBasis: 'spec', sizeBasis: 'est', src: ['PANEL2024'], materials: ['sodaGlass', 'aluminium', 'steel'],
    body: { mesh: { shell: { density: 322 }, base: { density: 1000 }, pillar: { density: 300 }, faceplate: { material: 'sodaGlass' } } },
    note: 'Panel size and both masses are published; the depth of the stand is estimated',
  }),
], { sources: SCREEN_SOURCES });
