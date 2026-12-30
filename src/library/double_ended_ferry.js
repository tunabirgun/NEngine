/** ŞH-Küçüksu type. Metres from the waterline amidships, +Z bow, +X starboard. */
import { clamp, ease, lerp, pi } from '../core/math.js';
import { seat, uid } from './common.js';
import * as Three from '../core/three.js';
import { emit, loft, shell } from './arch/geometry.js';
import { dressShuttle } from './ferry_surfaces.js';
import { Sheet } from './streetscape/raster.js';
import { strokeCaps, strokeContours } from './streetscape/brush_lettering.js';
import { paint as p, plan, shipyard, sides } from './ship_geometry.js';

// The operator lists freeboard. Use the class drawing for design draught,
// the azimuth drives and the arrangement of the three passenger decks.
export const KUCUKSU = Object.freeze({
  variant: 'kucuksu', label: 'ŞH-Küçüksu', year: 2015, length: 41.2, beam: 10,
  draft: 1.85, deckHeight: 1.407, cruiseSpeed: 13 * 1852 / 3600,
  source: 'https://sehirhatlari.istanbul/tr/gemiler/sh-kucuksu-113',
  arrangement: 'https://www.arti.tc/pdf/6.pdf',
});

const half = KUCUKSU.length / 2, deck = KUCUKSU.deckHeight;
const upper = deck + 2.72, sun = upper + 2.73, roof = sun + 3.08;
const hinge = half - .14, rampLength = 2.44;
const oak = 0x997555, slat = 0x743f29, yellow = 0xf7ac1c, green = 0x175343;
const across = [0, 0, pi / 2], along = [pi / 2, 0, 0];
const sample = (n, a, b, fn) => Array.from({ length: n + 1 }, (_, i) => fn(lerp(a, b, i / n)));

// Long parallel waist with rounded shoulders and a flat landing at each end.
function breadth(z) {
  const t = clamp((Math.abs(z) - 9) / (hinge - 9));
  return KUCUKSU.beam / 2 - .08 - 1.35 * t ** 2 - .63 * t ** 14;
}

function outline(end, scale = 1) {
  const side = sample(80, -end, end, z => [scale * breadth(z), z]);
  return [...side, ...side.toReversed().map(([x, z]) => [-x, z])];
}

function hull(b) {
  // The bottom rises clear of the two steerable pods.
  b.loft(0x743b33, [
    [-KUCUKSU.draft, outline(7.9, .59)], [-1.66, outline(10.1, .8)],
    [-1.24, outline(12, .92)], [-.55, outline(14.2, .975)], [-.28, outline(18.6, .99)],
  ]);
  b.loft(green, [[-.28, outline(18.6, .99)], [.08, outline(19.95)], [.84, outline(hinge)]]);
  b.slab(p.white, .84, deck - .84, outline(hinge), p.trim);
  // The two saloons occupy the voids between these decks.
  b.slab(p.white, upper - .26, .26, outline(20.36), oak);
  for (const s of sides) {
    b.box(p.black, s * 4.944, .87, 0, .112, .2, 21.5);
    for (const e of sides) {
      for (let i = 0; i < 5; i++) {
        const z = 10.75 + i * 1.15;
        b.pipe(p.black, [s * (breadth(z) + .025), .87, e * z],
          [s * (breadth(z + 1.15) + .025), .87, e * (z + 1.15)], .084);
      }
    }
  }
}

// Sweep vertical sections along the actual side curvature. The lower pane
// and the sheer stripe climb together while the upper pane has a level sill.
function galleries(K, root, b) {
  const enamel = K.mat('#f7f6ee', .43, .1), gold = K.mat('#f9a31c', .38, .15);
  const glass = K.mat('#254651', .155, .17, {
    name: 'ferry.saloonGlass', transparent: true, opacity: .37, depthWrite: false,
  });
  const seal = K.mat('#243538', .52, .24);
  const sheer = z => 1.83 + 1.93 * Math.sqrt(Math.max(0, 1 - (z / 14.5) ** 2));
  const crown = z => sun + .28 - 2.79 * (z / 16.3) ** 2;
  const stripe = z => Math.abs(z) <= 13.5 ? sheer(z)
    : 1.94 + (sheer(13.5) - 1.94) * ((16.3 - Math.abs(z)) / 2.8) ** 2;
  for (const s of sides) {
    function sweep(name, material, a, end, inner, outer, low, high) {
      const rings = sample(Math.ceil((end - a) * 4), 0, pi, angle => {
        const z = lerp(a, end, .5 - .5 * Math.cos(angle));
        const x = s * (breadth(z) + inner), u = s * (breadth(z) + outer);
        const y = low(z), v = high(z);
        return [[x, y, z], [u, y, z], [u, v, z], [x, v, z]];
      });
      emit(K, root, material, loft(rings), { name });
    }
    // Build each curved opening into the side plating. There is no opaque
    // cabin or shoulder behind the windows, even at the ends of the arch.
    for (const [floor, end, sill, top, panes, outer] of [
      [deck, 13.75, deck + .125, z => sheer(z) - .24, 20, () => upper - .26],
      [upper, 11.2, upper + .16, z => crown(z) - .95, 16, crown],
    ]) {
      const rounding = z => .127 * (1 - Math.sqrt(1 - clamp((Math.abs(z) - end + .32) / .32) ** 2));
      const lower = z => sill + rounding(z), higher = z => top(z) - rounding(z);
      sweep('windowSill', enamel, -end, end, -.18, .012, () => floor, lower);
      sweep('sweptLintel', enamel, -end, end, -.18, .012, higher, outer);
      for (const e of sides) {
        const a = e < 0 ? -16.3 : end, last = e < 0 ? -end : 16.3;
        sweep('sweptBulwark', enamel, a, last, -.18, .012, () => floor, outer);
      }
      sweep('panoramicGlass', glass, -end, end, -.043, .006, lower, higher);
      sweep('glazingBead', seal, -end, end, -.067, .026, lower, z => lower(z) + .041);
      sweep('glazingBead', seal, -end, end, -.067, .026, z => higher(z) - .047, higher);
      for (let i = 1; i < panes; i++) {
        const z = lerp(-end, end, i / panes);
        b.box(0x17272e, s * (breadth(z) - .035), (sill + top(z)) / 2, z, .145, top(z) - sill, .048);
        b.box(0x829193, s * (breadth(z) - .112), (sill + top(z)) / 2, z, .038, top(z) - sill, .036);
      }
    }
    sweep('shoulder', enamel, -10.25, 10.25, -.84, -.14, z => Math.min(sun - .295, crown(z) - .455),
      z => Math.max(sun - .235, crown(z) - .04));
    const band = z => .065 + .093 * ease(11, 16, Math.abs(z));
    sweep('sheerStripe', gold, -16.3, 16.3, -.028, .035, z => stripe(z) - band(z), z => stripe(z) + band(z));
    for (const e of sides) {
      // End bulkheads leave the ramp axis and both upper-deck side doors clear.
      const wing = breadth(16.3) - 1.72;
      b.box(p.white, s * (1.72 + wing/2), deck + 1.23, e * 16.22, wing, 2.46, .16);
      b.box(p.white, s * 1.136, upper + 1.24, e * 10.156, 2.272, 2.48, .188);
      b.box(p.white, s * 3.904, upper + 1.24, e * 10.156, .47, 2.48, .188);
      b.box(p.white, s * 2.97, upper + 2.35, e * 10.156, 1.405, .26, .188);
      K.box(root, glass, s * .86, deck + 1.29, e * 16.355, 1.525, 1.705, .035).name = 'slidingDoorGlass';
      const from = e > 0 ? 16.3 : -hinge, to = e > 0 ? hinge : -16.3;
      sweep('mooringSill', enamel, from, to, -.22, 0, () => deck, () => 2.11);
      sweep('endStripe', gold, from, to, -.03, .035, () => 1.782, () => 2.098);
      sweep('mooringLintel', enamel, from, to, -.22, 0, () => 3.27, () => upper - .22);
      sweep('cornerPost', enamel, e > 0 ? 19.35 : -hinge, e > 0 ? hinge : -19.35,
        -.25, 0, () => 2.11, () => 3.27);
    }
  }
}

// The class arrangement shows back-to-back banks with two longitudinal
// aisles. Keep the centre free near the lower landing at either end.
function saloons(K, root, b, anchors) {
  const cloth = [0x386475, 0x3b687a, 0x406c79, 0x30576c];
  const light = K.mat('#FFF0CE', .35, 0, { name: 'ferry.saloonStrip',
    emissive: '#FFDB9A', emissiveIntensity: 1.32 });
  function bank(x, y, z, count, pitch, facing, row) {
    const span = count * pitch;
    b.box(p.steel, x, y + .318, z, span - .1, .084, .263);
    for (const s of sides) {
      const leg = x + s * (span / 2 - .296);
      b.box(p.trim, leg, y + .15, z, .09, .3, .245);
      b.box(p.steel, leg, y + .027, z, .177, .054, .39);
    }
    for (let i = 0; i < count; i++) {
      const u = x + (i - (count - 1) / 2) * pitch;
      const tint = cloth[(row + i) % cloth.length];
      b.box(tint, u, y + .403, z, pitch - .026, .094, .468);
      b.box(tint, u, y + .716, z - facing * .244, pitch - .026, .62, .102, [-facing * .107, 0, 0]);
      b.box(0xb5c7c6, u, y + 1.023, z - facing * .276, pitch - .075, .064, .118);
      const seat = K.anchor(root, 'saloon.' + anchors.saloonSeats.length, u, y, z);
      seat.rotation.y = facing < 0 ? pi : 0;
      seat.userData.seatY = .45;
      anchors.saloonSeats.push(seat);
    }
    for (const s of sides) {
      const edge = x + s * (span / 2 - .027);
      b.box(p.steel, edge, y + .51, z + facing * .12, .045, .302, .06);
      b.box(slat, edge, y + .666, z - facing * .041, .063, .049, .423);
    }
  }
  for (const [floor, ceiling, rows] of [[deck, upper - .26, 5], [upper, sun - .25, 4]]) {
    const length = floor === deck ? 31.9 : 20.08;
    for (const s of sides) {
      const x = s * 1.806;
      b.box(0x807667, x, floor + .006, 0, .822, .012, length);
      for (const t of sides) b.box(0xc5b9a1, x + t * .426, floor + .006, 0, .027, .012, length);
      b.box(0x869295, x, ceiling - .042, 0, .326, .086, length);
      for (let j = -rows; j <= rows; j++) {
        K.box(root, light, x, ceiling - .092, 2.04 * j, .209, .03, 1.764).name = 'aisleLight';
      }
      for (let i = -2; i <= 2; i++) {
        const z = i * 4.08, h = ceiling - floor;
        b.post(0xb0b9b7, s * 2.209, floor + h/2, z, .061, h);
        b.post(0xceb985, s * 2.209, floor + 1, z, .067, .368);
      }
    }
    for (let j = -rows; j <= rows; j++) for (const facing of sides) {
      const z = j * 2.04 + facing * .337;
      for (const s of sides) bank(s * 3.39, floor, z, 4, .58, facing, j + rows);
      if (floor === upper || Math.abs(j) <= 3) bank(0, floor, z, 5, .56, facing, j + rows);
    }
  }
}

// Two lines of paint over the mooring ports, following each curved quarter.
function homePort(K, root) {
  const name = KUCUKSU.label.toLocaleUpperCase('tr');
  const sheet = new Sheet(3.1, .625, 260);
  sheet.each(() => [247, 246, 238]);
  for (const [text, cap, y] of [[name, .295, .382], ['İSTANBUL', .135, .585]]) {
    const line = strokeCaps(text, { cap, hand: 'square', dance: 0, s: .16 });
    sheet.fill(strokeContours(line, (sheet.w - line.width) / 2, y), '#19212b');
  }
  const map = new Three.DataTexture(new Uint8Array(sheet.data.buffer), sheet.W, sheet.H);
  Object.assign(map, { colorSpace: Three.SRGBColorSpace, magFilter: Three.LinearFilter,
    minFilter: Three.LinearMipmapLinearFilter, generateMipmaps: true, anisotropy: 4, needsUpdate: true });
  const material = K.mat('#FFFFFF', .43, .1, { name: 'ferry.lettering', map, unique: true });
  for (const side of sides) for (const end of sides) {
    const face = d => (u, v) => {
      const z = end * 17.933 - side * (u - .5) * sheet.w;
      return [side * (breadth(z) + d), 3.28 + v * sheet.h, z];
    };
    const panel = emit(K, root, material, shell(28, 1, face(-.018), face(.009)), { name: 'vesselName' });
    const { position, uv } = panel.geometry.attributes;
    for (let i = 0; i < position.count; i++) {
      uv.setXY(i, .5 - side * (position.getZ(i) - end * 17.933) / sheet.w, 1 - (position.getY(i) - 3.28) / sheet.h);
    }
  }
}

// Weather on the exposed underside is heaviest beside the five stiffeners.
// https://commons.wikimedia.org/wiki/File:Bosphorus,_Istanbul_(P1100295).jpg
function rampSkin(K) {
  const face = new Sheet(4.04, rampLength, 78);
  face.each((x, y) => {
    const grain = Math.sin(x * 317 + y * 87) * Math.sin(y * 412 - x * 91);
    const run = Math.abs(x - .16 - .93 * Math.round((x - .16) / .93));
    const seam = Math.min(run, y, rampLength - y);
    const rust = clamp((.119 - seam + .035 * grain) * 6.1) * (.64 + .23 * Math.sin(3*x + 4*y));
    const dirt = 6 * grain + 4 * Math.sin(83*x + 2*y) - 28 * (1 - y / rampLength) ** 5;
    return [235 + dirt - 106*rust, 232 + dirt - 156*rust, 219 + dirt - 174*rust];
  });
  const map = new Three.DataTexture(new Uint8Array(face.data.buffer), face.W, face.H);
  Object.assign(map, { colorSpace: Three.SRGBColorSpace, generateMipmaps: true, anisotropy: 4,
    minFilter: Three.LinearMipmapLinearFilter, magFilter: Three.LinearFilter, needsUpdate: true });
  return K.mat('#ffffff', .76, .09, { name: 'ferry.rampEnamel', map, unique: true });
}

function landing(K, root, b, anchors, e, end, enamel) {
  // Clear passage between the raised door and the two sliding saloon doors.
  for (const s of sides) {
    b.box(p.white, s * 2.51, deck + 1.23, e * (hinge - .18), .89, 2.46, .36);
    b.box(yellow, s * 2.51, 1.94, e * (hinge + .008), .89, .316, .016);
    b.box(p.black, s * 2.57, deck + .06, e * (half - .13), .38, 1.24, .26);
    b.box(p.steel, s * 2.11, deck + 1.22, e * (hinge - .04), .08, 2.44, .12);
    b.box(p.steel, s * .86, deck + .22, e * 16.34, 1.716, .44, .08);
    b.box(p.steel, s * .86, deck + 2.235, e * 16.34, 1.716, .19, .08);
    b.box(p.white, s * .86, deck + 2.395, e * 16.29, 1.72, .13, .17);
    for (const t of sides) b.box(p.steel, s * (.86 + t * .81), deck + 1.29, e * 16.34, .101, 1.7, .08);
    b.box(p.steel, s * .103, deck + 1.08, e * 16.408, .143, .288, .134);
    b.post(p.white, s * .18, deck + 1.08, e * 16.45, .032, .55);
    for (const z of [17.1, 17.62]) {
      b.post(p.black, s * 2.93, deck + .45, e * z, .126, .9);
      b.post(p.steel, s * 2.93, deck + .92, e * z, .172, .06);
    }
    b.post(p.trim, s * 1.89, deck, e * hinge, .106, .32, across);
  }
  const pivot = K.dynamic(root, root.name + '.' + end + 'Ramp', 0, deck, e * hinge);
  anchors[end + 'Ramp'] = pivot;
  anchors[end + 'RampTip'] = K.anchor(pivot, end + 'RampTip', 0, 0, e * rampLength);
  const r = shipyard(K, pivot);
  const plate = K.box(pivot, enamel, 0, -.052, e * rampLength / 2, 4.04, .104, rampLength);
  const { position, uv } = plate.geometry.attributes;
  for (let i = 0; i < position.count; i++)
    uv.setXY(i, .5 + position.getX(i)/4.04, .5 + e*position.getZ(i)/rampLength);
  for (let i = -2; i <= 2; i++) {
    r.box(0xb8aa95, i*.93, -.12, e*1.21, .068, .032, 2.32);
    for (const h of [.21, 2.15]) r.box(0x87634c, i*.93, -.138, e*h, .086, .004, .092);
  }
  r.box(p.trim, 0, .006, e * rampLength / 2, 3.79, .012, rampLength);
  for (let i = 1; i < 15; i++) r.box(p.shade, 0, .017, e * i * rampLength / 15, 3.74, .012, .043);
  for (const s of sides) {
    r.box(yellow, s * 1.945, .012, e * rampLength / 2, .118, .024, rampLength);
    b.box(p.steel, s * 1.48, upper + .106, e * 20.31, .302, .255, .095, [.31*e,0,0]);
    b.box(0xe1d7be, s * 1.48, upper + .113, e * 20.368, .241, .158, .026, [.31*e,0,0]);
  }
  r.box(p.steel, 0, -.113, e * (rampLength - .067), 4, .026, .12);
  r.finish();
}

function bench(K, root, b, anchors, x, y, z, e, width) {
  for (const s of sides) {
    const u = x + s * (width / 2 - .08);
    for (const t of sides) b.post(p.white, u, y + .21, z + t * .175, .031, .42);
    b.box(p.white, u, y + .4, z, .053, .05, .51);
    b.pipe(p.white, [u, y + .39, z - e * .19], [u, y + .94, z - e * .29], .031);
    b.box(p.white, u, y + .65, z, .057, .042, .49);
    b.box(0x98563a, u, y + .682, z, .069, .029, .475);
    b.box(p.steel, u, y + .024, z, .089, .058, .424);
    b.post(p.white, u, y + .54, z + e * .17, .022, .22);
  }
  for (let i = 0; i < 4; i++) {
    b.box(slat, x, y + .448, z + (i - 1.5) * .117, width, .047, .106);
    b.box(slat, x, y + .568 + i * .113, z - e * (.205 + i * .021), width, .1, .045, [-e * .18, 0, 0]);
  }
  const seat = K.anchor(root, 'bench' + anchors.seats.length, x, y + .472, z);
  seat.rotation.y = e < 0 ? pi : 0;
  anchors.seats.push(seat);
}

function terraces(K, root, b, anchors) {
  b.slab(p.white, sun - .25, .25, plan(4.24, -10.32, 10.32, .52), oak);
  for (const e of sides) {
    const z = e * 13.19;
    const rail = sample(8, 16, 19.69, t => [breadth(t) - .27, e * t]);
    b.rails([...rail, ...rail.toReversed().map(([x, v]) => [-x, v])], upper, 1, false, p.steel);
    for (const t of [16.28, 17.39, 18.5]) {
      for (const s of sides) bench(K, root, b, anchors, s * 1.59, upper, e * t, e, 2.83);
    }
    // The projecting wings leave a stairwell open down to the end terrace.
    for (const s of sides) {
      const x = s * 2.88;
      const wing = plan(1.36, Math.min(e * 9.69, z), Math.max(e * 9.69, z), .73, .73, x);
      b.slab(p.white, sun - .51, .507, wing, oak);
      b.slab(yellow, sun - .158, .094, wing.map(([u, v]) => [x + (u - x) * 1.016, v + e * .018]));
      b.box(p.white, s * 2.97, upper + 1.11, e * 10.32, 1.4, 2.22, .14);
      b.box(p.glass, s * 2.97, upper + 1.34, e * 10.405, 1.02, 1.45, .045);
      // Louvered ventilation cabinets under the projecting observation deck.
      const u = s * 3.98;
      b.box(0xd9d6ca, u, upper + 1.16, e * 10.39, .619, 1.97, .37);
      b.box(0x525f62, u, upper + 1.27, e * 10.58, .518, 1.38, .036);
      for (let i = -6; i <= 6; i++)
        b.box(p.shade, u, upper + 1.27 + i*.103, e * 10.614, .535, .035, .072, [.29*e,0,0]);
      b.box(p.white, u, upper + 1.27, e * 10.638, .037, 1.42, .046);
      b.box(p.steel, s*2.39, upper + 1.067, e * 10.445, .064, .314, .119);
      b.box(0x193139, s*3.88, upper + 2.006, e*12.21, .194, .438, .175);
      b.post(s < 0 ? p.red : 0x177b65, s*3.88, upper+2.017, e*12.308, .071, .055, along);
      b.rails([[s * 4.04, e * 9.9], [s * 3.91, e * 12.21], [s * 3.42, e * 12.67],
        [s * 1.88, e * 12.67], [s * 1.56, e * 12.21], [s * 1.56, e * 10.32]], sun, .99, false, p.steel);
      for (const t of [5.32, 6.24, 7.16, 8.08, 9, 9.92, 10.84, 11.76]) {
        bench(K, root, b, anchors, s * 2.86, sun, e * t, e, 2.04);
      }
      for (const t of [1, 2.1, 3.2]) bench(K, root, b, anchors, s * 3.43, sun, e * t, e, 1);
    }
    const steps = 16, run = 4.24, tread = run / steps, rise = (sun - upper) / steps;
    b.box(p.white, 0, (sun + upper) / 2 - .08, e * (10.32 + run / 2), 3.08,
      .155, Math.hypot(run, sun - upper), [e * Math.atan2(rise, tread), 0, 0]);
    for (let i = 0; i < steps; i++) {
      const v = e * (10.32 + (i + .5) * tread), y = sun - i * rise;
      b.box(p.white, 0, y - rise / 2, v, 3.04, rise, tread);
      b.box(p.shade, 0, y + .009, v, 3, .018, tread - .01);
      b.box(p.trim, 0, y + .021, v + e * .099, 2.99, .009, .04);
    }
    for (const x of [-1.47, 0, 1.47]) {
      for (const i of [0, 5, 10, 15]) b.post(p.white, x, sun - i * rise + .49, e * (10.32 + i * tread), .034, .98);
      b.pipe(p.steel, [x, sun + .98, e * 10.32], [x, upper + .98, e * 14.56], .043);
      b.pipe(p.trim, [x, sun + .551, e * 10.32], [x, upper + .551, e * 14.56], .021);
      b.post(p.steel, x, upper + .493, e * 14.56, .034, .986);
      if (x) {
        b.box(p.white, x, (sun+upper)/2 + .184, e*12.44, .102, .48,
          Math.hypot(run, sun - upper), [e*Math.atan2(rise,tread),0,0]);
      }
      if (x) b.pipe(p.white, [x, sun - .1, e * 10.32], [x, upper - .1, e * 14.56], .115);
    }
  }
  for (const s of sides) {
    b.rails([[s * 4.04, -9.9], [s * 4.04, 9.9]], sun, .99, false, p.steel);
    b.box(yellow, s * 4.243, sun - .113, 0, .022, .098, 19.7);
  }
}

function wheelhouse(K, root, b, anchors) {
  const foot = plan(1.89, -3.54, 3.54, .64);
  const brow = plan(2.39, -4.25, 4.25, .96);
  b.slab(p.white, sun, .77, foot);
  b.loft(p.glass, [[sun + .77, foot], [roof - .26, brow]]);
  b.slab(p.black, roof - .26, .09, brow);
  b.slab(yellow, roof - .17, .17, plan(2.47, -4.32, 4.32, .97), p.white);
  for (const s of sides) {
    for (const i of [-2, -1, 0, 1, 2]) {
      b.pipe(p.black, [s * 1.9, sun + .77, i * 1.39], [s * 2.4, roof - .23, i * 1.6], .045);
    }
    b.box(p.white, s * 2.15, sun + 1.82, 0, .138, 2.18, .93, [0, 0, -s * .233]);
    b.box(p.trim, s * 2.224, sun + 1.8, 0, .072, 1.69, .79, [0, 0, -s * .233]);
    b.box(p.glass, s * 2.309, sun + 2, 0, .05, .94, .61, [0, 0, -s * .233]);
    b.ring(p.orange, s * 1.25, sun + .52, s * 3.62, .32);
    // Paired searchlights on swivelling yokes, clear of the radar sweep.
    const lamp = s * 1.56;
    b.post(p.steel, lamp, roof + .102, .98, .171, .204);
    for (const t of sides) {
      b.box(p.trim, lamp + t * .184, roof + .294, .98, .041, .323, .082);
      b.pipe(p.steel, [s*.096,roof+1.19,0], [s*1.27,roof+.01,t*1.51], .013);
    }
    b.post(0xc5b18c, lamp, roof + .442, .98, .174, .322, along);
    b.post(p.black, lamp, roof + .442, .98+s*.169, .145, .023, along);
    b.post(0x415967, lamp, roof + .442, .98+s*.184, .118, .021, along);
    // The horn bracket straddles the foot of the mast.
    b.pipe(p.white, [s*.938,roof,-.14], [s*.565,roof+.609,-.14], .056);
    b.post(p.white, s*.524, roof+.707, -.14, .084, .271, along);
    b.post(p.trim, s*.524, roof+.707, .011, .126, .064, along);
    b.post(p.steel, s*.524, roof+.707, .046, .088, .018, along);
    for (const t of sides) {
      b.pipe(p.white, [s * 1.703, sun + .77, t * 3.353], [s * 2.109, roof - .24, t * 3.969], .094);
      b.pipe(p.black, [s * .59, sun + .77, t * 3.547], [s * .64, roof - .24, t * 4.258], .049);
      b.box(p.shade, s*.919, roof-.334, t*4.252, 1.56, .095, .098);
      b.pipe(p.black, [s*.978,roof-.343,t*4.311], [s*.61,sun+1.31,t*3.793], .021);
      b.pipe(p.steel, [s*.61,sun+1.31,t*3.793], [s*.24,sun+1.966,t*4.016], .025);
      for (let i = 0; i < 4; i++) {
        const a = .185 + i*.175;
        b.pipe(p.steel, [s*(1.706+.406*a), sun+.77+2.07*a, t*(3.36+.616*a)],
          [s*(1.834+.406*a), sun+.77+2.07*a, t*(3.45+.616*a)], .024);
      }
      b.post(p.white, s * 1.68, roof + .14, t * 3.23, .143, .28);
      b.ball(p.white, s * 1.68, roof + .31, t * 3.23, .193, .173, .193);
    }
    b.post(p.black, s * 2.18, roof + .062, .5, .151, .124);
    b.post(s > 0 ? 0x149065 : p.red, s * 2.18, roof + .208, .5, .107, .174);
    b.post(p.steel, s * 1.27, roof + .86, -2.75, .023, 1.72);
    b.post(p.white, s * 1.18, roof + .23, 1.86, .105, .46);
    b.ball(p.white, s * 1.18, roof + .55, 1.86, .296, .304, .296);
    // Short exhaust stacks, louvred heat shields and dark outlet lips.
    b.post(p.white, s * .88, roof + .35, -.94, .275, .7);
    for (let i = 0; i < 4; i++) b.post(p.trim, s * .88, roof + .29 + .102 * i, -.94, .289, .049);
    b.post(p.black, s * .88, roof + .77, -.94, .22, .18);
  }
  b.box(p.white, 0, roof+.586, -.14, 1.293, .118, .477);
  b.loft(yellow, [[roof+.644, plan(.43, -.334, .15, .12)], [roof+.93, plan(.36,-.29,.125,.09)]]);
  b.loft(yellow, [[roof+1.78, plan(.222, -.208, .184, .086)], [roof+3.27, plan(.119, -.16, .16, .06)]]);
  b.post(p.black, 0, roof + 3.41, 0, .135, .31);
  b.post(0xffe7bb, 0, roof + 3.457, 0, .141, .116);
  for (const s of sides) {
    b.pipe(yellow, [s*.306,roof+.83,0], [s*.242,roof+1.997,0], .106);
    b.pipe(yellow, [0, roof + 1.835, 0], [s * .87, roof + 2.18, 0], .078);
    b.post(p.steel, s * .86, roof + 1.8, 0, .033, 1.44);
    for (const h of [1.25, 1.82, 2.39]) {
      b.pipe(p.white, [s*.28,roof+h-.201,0], [s*.86,roof+h-.152,0], .033);
      b.post(h === 1.82 ? p.white : 0xb6222b, s * .86, roof + h, 0, .095, .315);
      for (const d of [-.15,0,.15]) b.post(p.black, s*.86, roof+h+d, 0, .122, .045);
    }
  }
  b.post(p.white, 0, roof + .372, 2.93, .19, .744);
  anchors.radar = K.dynamic(root, 'radar', 0, roof + .74, 2.93);
  const radar = shipyard(K, anchors.radar);
  radar.box(p.white, 0, .08, 0, 2.44, .16, .21);
  radar.box(p.trim, 0, .08, .109, 2.34, .079, .01);
  radar.finish();
  anchors.mast = K.anchor(root, 'mast', 0, roof + 3.565, 0);
}

function thruster(K, root, b, anchors, e, end) {
  const pod = K.dynamic(root, end + 'Rudder', 0, -1.18, e * 15.59);
  const screw = K.dynamic(pod, end + 'Propeller', 0, 0, e * .54);
  anchors.rudders.push(pod);
  anchors.propellers.push(screw);
  b.post(green, 0, -.424, e * 15.59, .45, .4);
  const leg = shipyard(K, pod);
  leg.post(p.steel, 0, .36, 0, .231, .76);
  leg.post(p.black, 0, 0, 0, .23, .834, along);
  leg.finish();
  const prop = shipyard(K, screw);
  prop.post(p.brass, 0, 0, 0, .142, .31, along);
  for (let i = 0; i < 4; i++) {
    const a = i * pi / 2;
    prop.ball(p.brass, -.346 * Math.sin(a), .346 * Math.cos(a), 0,
      .138, .294, .043, [0, e * .54, a, 'ZXY']);
  }
  prop.finish();
}

function finite(value) {
  if (!Number.isFinite(value)) throw new RangeError('Expected a finite ferry coordinate or control value');
  return value;
}

/** setRamp(0) stows both ramps vertically. setRamp(1, 'bow' | 'stern')
 * lowers just that ramp to deck level. All angles and fractions are absolute. */
export function createDoubleEndedFerry(K, parent, opts = {}) {
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) throw new TypeError('Expected ferry options');
  const { name, variant = 'kucuksu', propellerSpin = 0, rudder = 0, ramp = 0 } = opts;
  if (variant !== KUCUKSU.variant) throw new RangeError('Unknown double-ended ferry variant');
  if (name !== undefined && typeof name !== 'string') throw new TypeError('Expected a ferry name');
  for (const k of ['x', 'y', 'z', 'yaw']) if (opts[k] !== undefined) finite(opts[k]);
  [propellerSpin, rudder, ramp].forEach(finite);
  const root = K.dynamic(null, uid('DoubleEndedFerry', name)), b = shipyard(K, root);
  const anchors = {
    deck: K.anchor(root, 'deck', 0, deck, 17.4),
    bridge: K.anchor(root, 'bridge', 0, sun, 2.83),
    port: K.anchor(root, 'port', -3.08, upper, 15.43),
    starboard: K.anchor(root, 'starboard', 3.08, upper, 15.43),
    keel: K.anchor(root, 'keel', 0, -KUCUKSU.draft, 0),
    seats: [], saloonSeats: [], propellers: [], rudders: [],
  };
  hull(b);
  galleries(K, root, b);
  saloons(K, root, b, anchors);
  homePort(K, root);
  terraces(K, root, b, anchors);
  wheelhouse(K, root, b, anchors);
  const rampEnamel = rampSkin(K);
  for (const e of [1, -1]) {
    const end = e === 1 ? 'bow' : 'stern';
    anchors[end] = K.anchor(root, end, 0, deck, e * hinge);
    landing(K, root, b, anchors, e, end, rampEnamel);
    thruster(K, root, b, anchors, e, end);
  }
  anchors.ramps = [anchors.bowRamp, anchors.sternRamp];
  b.finish();
  dressShuttle(K,root.getObjectByName(root.name+'.plating'),oak,roof);
  K.bakeStaticGroup(root);
  const api = {
    setPropellerSpin(rad) {
      anchors.propellers[0].rotation.z = finite(rad);
      anchors.propellers[1].rotation.z = -rad;
    },
    setRudder(rad) {
      const angle = clamp(finite(rad), -.61, .61);
      anchors.rudders[0].rotation.y = -angle;
      anchors.rudders[1].rotation.y = angle;
    },
    setRadar(rad) { anchors.radar.rotation.y = finite(rad); },
    setRamp(fraction, end = 'both') {
      if (!['bow', 'stern', 'both'].includes(end)) throw new RangeError('Unknown ramp end');
      const angle = (1 - clamp(finite(fraction))) * pi / 2;
      if (end !== 'stern') anchors.bowRamp.rotation.x = -angle;
      if (end !== 'bow') anchors.sternRamp.rotation.x = angle;
    },
  };
  api.setPropellerSpin(propellerSpin);
  api.setRudder(rudder);
  api.setRamp(ramp);
  Object.assign(root.userData, { anchors, api, info: KUCUKSU });
  seat(root, opts);
  if (parent) parent.add(root);
  return root;
}
