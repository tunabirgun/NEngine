/**
 * Original vessels at full scale. Waterline amidships is (0,0,0), bow +Z,
 * starboard +X. Dimensions follow the Mein Schiff 6, Le Lapérouse and
 * ASD 2813 classes. Speeds are nominal passage references, in m/s.
 */
import { uid, seat, expose, markDynamic } from './common.js';
import { paint as p, plan, shipyard, sides } from './ship_geometry.js';

const knot = 1852 / 3600;
export const SHIPS = Object.freeze({
  ocean_cruise: Object.freeze({ length: 295.3, beam: 35.8, draft: 8.05, cruiseSpeed: 21.7 * knot }),
  expedition: Object.freeze({ length: 131.5, beam: 18, draft: 4.6, cruiseSpeed: 12.5 * knot }),
  harbour_tug: Object.freeze({ length: 27.59, beam: 12.93, draft: 6.15, cruiseSpeed: 12.7 * knot }),
});

const horizontal = [Math.PI / 2, 0, 0], transverse = [0, 0, Math.PI / 2];
const sideOn = [0, Math.PI / 2, 0];

// Long parallel midbody, elliptical transom shoulders, fine entrance. The
// underwater run shortens progressively to leave clearance for the screws.
function waterline(w, aft, fore, shoulder, run, full = false) {
  const side = [];
  for (let i = 0; i <= 12; i++) {
    const a = i * Math.PI / 24;
    side.push([w * (.53 + .47 * Math.sin(a)), aft + run * (1 - Math.cos(a))]);
  }
  for (let i = 0; i <= 30; i++) {
    const t = i / 30;
    const width = full ? .24 + .76 * Math.cos(t * Math.PI / 2) : 1 - .99 * t * t;
    const z = shoulder + (fore - shoulder) * (full ? Math.sin(t * Math.PI / 2) : t);
    side.push([w * width, z]);
  }
  return [...side, ...side.slice().reverse().map(([x, z]) => [-x, z])];
}

function hull(b, spec, tug, large) {
  const w = spec.beam / 2, l = spec.length / 2, d = spec.draft;
  const deck = tug ? 2.25 : large ? 10 : 5.2;
  const tint = tug ? 0x1d5365 : large ? 0x173346 : 0x204954;
  const line = (width, aft, fore, shoulder, run) =>
    waterline(w * width, l * aft, l * fore, l * shoulder, l * run, tug);
  const sea = line(tug ? .91 : .994, -.972, tug ? .92 : .94, tug ? .48 : .55, .26);
  const rim = line(tug ? .94 : 1, tug ? -.964 : -1, tug ? .957 : .976, tug ? .5 : .635, tug ? .33 : .165);
  const keel = tug ? -3.1 : -d;
  b.loft(0x934234, [
    [keel, line(.42, -.55, .68, .32, .18)],
    [keel * .92, line(.72, -.625, .81, .34, .19)],
    [keel * .72, line(.89, -.68, .9, .4, .24)],
    [keel * .33, line(.91, tug ? -.88 : -.76, .92, .51, .25)],
    [0, sea],
  ]);
  if (!tug) b.ball(0x934234, 0, -d * .59, l * .907, w * .18, d * .305, l * .07);
  const stripe = tug ? .16 : .42;
  b.slab(p.black, 0, stripe, sea);
  b.loft(tint, [[stripe, sea], [deck, rim]], tug ? 0x69898a : p.teak);
  if (tug) {
    // A deep centre skeg and the two steerable nozzles define the aft draft.
    b.loft(0x934234, [[-d, plan(.19, -5, 1, .12)], [-2.9, plan(.35, -6.6, 7, .25)]]);
    return deck;
  }
  const bowHeight = large ? 4.95 : 2.78;
  const bow = waterline(w, -l, l, .635 * l, .165 * l);
  const cut = curve => curve.filter(([, z]) => z >= .635 * l);
  b.loft(tint, [[deck, cut(rim)], [deck + bowHeight, cut(bow)]], p.teak);
  b.rails(cut(bow), deck + bowHeight, 1.05, false);
  b.rails(rim.filter(([, z]) => z <= .635 * l), deck);
  const sill = deck + bowHeight;
  for (const s of sides) {
    // Locate the hawse and stockless anchor on the flared bow plating.
    const station = 12 + 24;
    const [x0, z0] = rim[station], [x1, z1] = bow[station];
    const xh = s * ((x0 + x1) / 2 + .065), zh = (z0 + z1) / 2, yh = deck + bowHeight * .5;
    const angle = Math.atan2(1.584 * w, .353 * l);
    const radius = large ? .79 : .46;
    b.ring(p.trim, xh, yh, zh, radius, [0, s * (Math.PI / 2 - angle), 0]);
    b.ball(p.black, xh, yh, zh, .32 * radius, radius, radius, [0, -s * angle, 0]);
    b.pipe(p.steel, [xh, yh, zh], [xh, yh - 2.4 * radius, zh], .29 * radius);
    for (const end of sides) {
      const dx = s * end * Math.sin(angle) * radius, dz = -end * Math.cos(angle) * radius;
      b.pipe(p.steel, [xh, yh - 2.4 * radius, zh],
        [xh + dx, yh - 1.95 * radius, zh + dz], .32 * radius);
    }
    for (let i = 0; i < 2; i++) {
      const z = l * (.76 + i * .077), x = s * w * .32;
      b.post(p.steel, x, sill + .37, z, .54, .74);
      b.post(p.black, x, sill + .75, z, .62, .09);
      b.post(p.steel, x, sill + .84, z, .29, .14);
    }
    // Recessed side lights along the parallel body, with a brass sheer stripe.
    b.box(p.brass, s * w * .9996, deck - .36, -.1 * l, .06, .16, 1.42 * l);
    for (let tier = 0; tier < (large ? 2 : 1); tier++) {
      const y = large ? 3.85 + 3.24 * tier : 2.86;
      for (let z = -.71 * l; z < l * .55; z += large ? 3.05 : 2.35) {
        if (tier && Math.abs(z) < l * .43) {
          b.box(p.sky, s * (w - .012), y, z, .15, 1.46, 2.21);
          b.box(p.shade, s * w, y - .76, z, .13, .075, 2.32);
        } else {
          b.post(p.trim, s * (w - .035), y, z, .41, .15, transverse);
          b.post(p.black, s * (w + .045), y, z, .325, .048, transverse);
        }
      }
    }
  }
  const mastZ = l * .919;
  b.post(p.white, 0, sill + 2.7, mastZ, .115, 5.4);
  b.box(p.white, 0, sill + 4, mastZ, 2.7, .1, .12);
  for (const s of sides) b.pipe(p.trim, [s * .76, sill, mastZ - 1.4], [0, sill + 4, mastZ], .04);
  return deck;
}

// Counter-rotating screws. The tug's steering axes carry its shrouded drives,
// while on the passenger ships each rudder turns about its forward stock.
function steeringGear(K, root, b, spec, tug, large) {
  const screws = [], rudders = [];
  const r = tug ? 1.5 : spec.draft * .304;
  const z = -spec.length * (tug ? .295 : .434), y = tug ? -4.45 : -spec.draft * .583;
  for (const s of sides) {
    const x = s * spec.beam * .228, side = s < 0 ? 'port' : 'starboard';
    const rudder = markDynamic(K.anchor(root, side + 'Rudder', x, y, tug ? z : z - r * 1.08));
    const screw = markDynamic(tug ? K.anchor(rudder, side + 'Propeller') :
      K.anchor(root, side + 'Propeller', x, y, z));
    rudders.push(rudder);
    screws.push(screw);
    const helm = shipyard(K, rudder), wheel = shipyard(K, screw);
    if (tug) {
      helm.post(p.steel, 0, 1.75, 0, .48, 3.5);
      helm.post(p.steel, 0, 0, .44, .45, 1.4, horizontal);
      for (let i = 0; i < 32; i++) {
        const a = i * Math.PI / 16;
        helm.box(0x934234, Math.cos(a) * 1.62, Math.sin(a) * 1.62, 0, .155, .33, 1.3, [0, 0, a]);
      }
    } else {
      b.post(p.steel, x, y, z + spec.length * .085, r * .145, spec.length * .17, horizontal);
      b.pipe(0x934234, [x, y, z + r], [x, .4, z + 2 * r], r * .18);
      b.post(0x934234, x, y / 2, rudder.position.z, .19 * r, -y + .7);
      helm.loft(0x934234, [[-r, plan(.09 * r, -r, .22 * r, .06 * r)],
        [r * 1.24, plan(.12 * r, -.8 * r, .34 * r, .08 * r)]]);
    }
    wheel.post(p.brass, 0, 0, 0, .24 * r, .6 * r, horizontal);
    wheel.ball(p.brass, 0, 0, -.3 * r, .235 * r, .21 * r, .21 * r);
    for (let i = 0; i < 5; i++) {
      const a = i * 2 * Math.PI / 5;
      wheel.ball(p.brass, .55 * r * Math.cos(a), .55 * r * Math.sin(a), 0,
        .45 * r, .225 * r, .048 * r, [s * .48, 0, a + s * .29, 'ZXY']);
    }
    helm.finish();
    wheel.finish();
  }
  return { screws, rudders };
}

// Wraparound windows flare out at the brow. Subdivide the straight runs
// independently of the corner arcs to maintain a consistent mullion pitch.
function lounge(b, y, h, w, aft, fore, r, flare = .24, roof = p.white, sill = p.white) {
  const base = plan(w, aft, fore, r);
  const lip = plan(w + flare, aft - flare, fore + flare, r + flare);
  const visor = plan(w + flare + .32, aft - flare - .32, fore + flare + .32, r + flare + .32);
  b.slab(sill, y, h * .24, base);
  b.loft(p.glass, [[y + h * .24, base], [y + h * .86, lip]]);
  b.slab(roof, y + h * .86, h * .14, visor);
  for (let i = 0; i < base.length; i++) {
    const j = (i + 1) % base.length;
    const n = Math.ceil(Math.hypot(base[i][0] - base[j][0], base[i][1] - base[j][1]) / 2.1);
    for (let k = 0; k < n; k++) {
      const point = (curve, level) => {
        const [x, z] = curve[i].map((a, axis) => a + (curve[j][axis] - a) * k / n);
        return [x, level, z];
      };
      b.pipe(p.shade, point(base, y + h * .24), point(lip, y + h * .86), .075);
    }
  }
}

function tenders(b, large, deck) {
  const scale = large ? 1 : .645, w = large ? 15.47 : 7.38;
  const stations = large ? [-98, -83, -68, -53, -38, -17, 16, 31, 46, 61, 76] : [-27, -16];
  for (const s of sides) for (const z of stations) {
    const x = s * w, y = deck + (large ? 1.19 : .77);
    const shape = (width, length, radius) =>
      plan(width * scale, z - length * scale, z + length * scale, radius * scale, radius * scale * 1.55, x);
    b.loft(p.orange, [[y, shape(1.18, 5, .86)], [y + 1.36 * scale, shape(2.15, 6.55, 1.84)]]);
    b.slab(p.black, y + 1.36 * scale, .15 * scale, shape(2.21, 6.63, 1.9));
    b.loft(0xff8530, [[y + 1.51 * scale, shape(2.1, 6.5, 1.82)],
      [y + 2.89 * scale, shape(1.65, 5.27, 1.4)]], p.white);
    for (let i = -4; i <= 4; i++) {
      b.box(p.navy, x + s * 1.89 * scale, y + 2.16 * scale, z + 1.06 * i * scale,
        .095 * scale, .66 * scale, .83 * scale, [0, 0, s * .315]);
    }
    for (const end of sides) {
      const a = z + end * 4.06 * scale, top = y + 3.59 * scale;
      b.pipe(p.white, [x - s * 2.4 * scale, deck, a], [x - s * 2.35 * scale, top, a], .15 * scale);
      b.pipe(p.white, [x - s * 2.35 * scale, top, a], [x, top, a], .15 * scale);
      b.pipe(p.steel, [x, top, a], [x, y + 2.89 * scale, a], .045 * scale);
    }
  }
}

function cabins(b, large, deck) {
  const count = large ? 7 : 3, floor = large ? 3.07 : 2.98;
  const w = large ? 16.95 : 8.35, aft = large ? -139 : -52, fore = large ? 101 : 36;
  const y0 = deck + (large ? 6.11 : 3.98);
  lounge(b, deck, y0 - deck, large ? 12.48 : 5.48, aft + 1, fore - .5, large ? 6 : 3, .22, p.white, p.shade);
  tenders(b, large, deck);
  const radius = large ? 6.5 : 3.6;
  let back, front, width;
  for (let level = 0; level <= count; level++) {
    const y = y0 + level * floor;
    back = aft + level * (large ? 3.68 : 4.3);
    front = fore - level * (large ? 1.36 : 2.4);
    width = w - .18 * level;
    const shape = plan(width, back, front, radius, radius * 1.74);
    b.slab(p.white, y - .31, .31, shape, p.teak);
    if (level === count) {
      b.rails(shape, y, 1.12, true, p.teak);
      break;
    }
    const inset = large ? 1.95 : 1.56;
    const windows = plan(width - inset, back + 4.6, front - 2.55, radius - 1, radius * 1.58);
    b.slab(p.glass, y, floor - .31, windows);
    // Leave an open teak terrace and side returns at each end of the gallery.
    b.rails([...shape.slice(21), ...shape.slice(0, 7)], y, 1.08, false, p.teak);
    b.rails(shape.slice(7, 21), y, 1.08, false, p.teak);
    const start = back + radius, end = front - radius * 1.74;
    const bays = Math.floor((end - start) / (large ? 3.56 : 4.15));
    const pitch = (end - start) / bays;
    for (const s of sides) {
      b.box(p.teak, s * (width - .12), y + 1.08, (end + start) / 2, .134, .098, end - start);
      for (let i = 0; i < bays; i++) {
        const z = start + (i + .5) * pitch;
        const tint = [p.sky, 0x34677a, p.sky, 0x34677a, 0x34677a][(i * 3 + level) % 5];
        b.box(tint, s * (width - .13), y + .5, z, .075, 1, pitch - .075);
        const divider = i % 6 === 0 ? p.white : p.shade;
        b.box(divider, s * (width - inset / 2 - .06), y + 1.05, z - pitch / 2, inset - .04, 2.1, .094);
        b.box(p.white, s * (width - inset + .04), y + 1.37, z - pitch / 2, .21, 2.74, .29);
        b.box(p.trim, s * (width - inset + .06), y + 1.34, z + pitch * .17, .07, 2.68, .075);
        if ((level * 13 + i * 7) % 11 < 3) {
          b.box(0xc4beb0, s * (width - inset + .021), y + 1.29, z - pitch * .18, .036, 2.57, pitch * .48);
        }
      }
      // The outer deck edges step in above the ends of the promenade.
      if (!level) for (let z = start; z < end; z += 15) {
        b.pipe(p.white, [s * (w - .7), deck, z], [s * (w - 1.6), y - .3, z], .175);
      }
    }
    for (let x = -width + radius + .5; x < width - radius; x += 2.65) {
      b.box(p.white, x, y + (floor - .31) / 2, back + 4.57, .175, floor - .31, .17);
    }
  }
  return { y: y0 + count * floor, back, front, width };
}

function swimmingPool(b, y, z, w, length) {
  const basin = inset => plan(w - inset, z - length / 2 + inset, z + length / 2 - inset, w * .68 - inset);
  b.slab(p.white, y, .28, basin(0));
  b.slab(p.sea, y + .28, .035, basin(.37));
  b.slab(0x42bcc4, y + .315, .025, basin(.55));
  for (const s of sides) {
    for (const end of sides) {
      const a = z + end * (length / 2 - w * .72);
      for (const dz of [-.27, .27]) {
        b.pipe(p.trim, [s * w, y, a + dz], [s * w, y + 1.02, a + dz], .045);
        b.pipe(p.trim, [s * w, y + 1.02, a + dz], [s * (w - .77), y + 1.02, a + dz], .045);
        b.pipe(p.trim, [s * (w - .77), y + 1.02, a + dz], [s * (w - .77), y + .34, a + dz], .045);
      }
    }
  }
}

function loungers(b, y, x, z, count, side) {
  for (let i = 0; i < count; i++) {
    const a = z + 1.22 * i;
    const fabric = i % 4 === 0 ? p.white : p.sea;
    b.box(p.teak, x, y + .32, a, 1.91, .14, .69);
    b.box(fabric, x - side * .27, y + .44, a, 1.34, .11, .63);
    b.box(fabric, x + side * .67, y + .66, a, .76, .12, .63, [0, 0, side * .61]);
    for (const s of sides) b.box(p.steel, x + s * .72, y + .13, a, .08, .28, .59);
  }
}

function radome(b, x, y, z, r) {
  b.post(p.shade, x, y + .44 * r, z, .47 * r, .88 * r);
  b.post(p.white, x, y + .81 * r, z, .75 * r, .16 * r);
  b.ball(p.white, x, y + r * 1.61, z, r, r, r);
}

function funnel(b, y, z, scale, color) {
  const shape = (shift, w, length) =>
    plan(w * scale, z + (shift - length) * scale, z + (shift + length) * scale, w * scale * .83);
  const foot = shape(0, 5.9, 9.6), shoulder = shape(-3, 4.2, 6.9), lip = shape(-4.1, 4.5, 7.2);
  b.loft(color, [[y, foot], [y + 10 * scale, shoulder]]);
  b.loft(p.brass, [[y + 10 * scale, shoulder], [y + 10.65 * scale, shape(-3.28, 4.28, 7)]]);
  b.loft(p.navy, [[y + 10.65 * scale, shape(-3.28, 4.28, 7)], [y + 13 * scale, lip]], p.black);
  for (const s of sides) for (const dz of [-3.85, 0, 3.85]) {
    const x = s * 1.77 * scale, a = z + (dz - 4.1) * scale;
    b.post(p.steel, x, y + 13.53 * scale, a, 1.34 * scale, 1.06 * scale);
    b.post(p.black, x, y + 14.07 * scale, a, 1.105 * scale, .04 * scale);
  }
  for (const s of sides) for (let i = 0; i < 6; i++) {
    b.box(p.navy, s * (5.51 - .19 * i) * scale, y + (2.3 + i * 1.11) * scale, z - scale * (1 + .34 * i),
      .17 * scale, .27 * scale, 6 * scale);
  }
}

function passenger(b, deck, large) {
  const { y, back, front, width } = cabins(b, large, deck);
  const bridgeHeight = large ? 4.32 : 3.37, z = front - (large ? 8 : 5);
  const bridgeWidth = large ? 16.94 : 8;
  // Lookouts at either wing with signal lights outboard of the bridge glass.
  lounge(b, y, bridgeHeight, bridgeWidth, z - (large ? 12 : 6), front, large ? 6 : 3.7, .56);
  const roof = y + bridgeHeight;
  for (const s of sides) {
    const x = s * (bridgeWidth + .52);
    b.box(s === 1 ? 0x21a55c : p.red, x, roof - .35, z, .38, .27, 1.02);
    b.pipe(p.white, [s * (width - 2), y - 2.1, z], [x, y + .36, z], .21);
    b.post(p.white, s * bridgeWidth * .51, roof + 1.8, z + 2, .053, 3.6);
  }
  const fly = plan(bridgeWidth * .71, z - 4.2, z + 2.7, 2);
  b.slab(p.white, roof, .36, fly, p.teak);
  b.rails(fly, roof + .36);
  for (const s of sides) {
    b.box(p.shade, s * 2.36, roof + .88, z + 1.66, 2.8, 1.04, .84);
    b.box(p.black, s * 2.36, roof + 1.43, z + 1.66, 2.35, .09, .65, [-.18, 0, 0]);
  }

  if (large) {
    // Open lido between two raised promenade galleries, with a lap pool,
    // whirlpools, and an aft plunge pool on the sunset terrace.
    swimmingPool(b, y, 18, 4.95, 25);
    swimmingPool(b, y, back + 10, 4.26, 11);
    for (const s of sides) {
      for (const a of [-1, 37]) {
        b.post(p.white, s * 5, y + .41, a, 2.51, .82);
        b.post(0x42bcc4, s * 5, y + .84, a, 2.11, .045);
      }
      loungers(b, y, s * 7.25, 5, 22, s);
      loungers(b, y, s * 10.1, 5, 22, s);
      loungers(b, y, s * 7.1, back + 4.2, 11, s);
      for (let a = -10; a <= 51; a += 4) {
        b.pipe(p.white, [s * 14, y, a], [s * 12.75, y + 3.15, a], .15);
        b.pipe(p.white, [s * 14, y, a], [s * 15, y + 3.15, a], .12);
      }
      const gallery = plan(1.73, -12, 52, 1.2, 1.2, s * 13.75);
      b.slab(p.white, y + 3.15, .34, gallery, p.teak);
      b.rails(gallery, y + 3.49);
      loungers(b, y + 3.49, s * 13.75, 1, 29, s);
      radome(b, s * 8.8, y + 3.78, 58, 2.58);
      radome(b, s * 8, y + 4, -76, 2.23);
    }
    lounge(b, y, 3.78, 13.75, 46, 71.5, 5);
    lounge(b, y, 4, 13.62, -91, -9, 6.1);
    lounge(b, y + 4, 3.24, 10.9, -67, -25, 5.6);
    funnel(b, y + 7.24, -48, 1, 0x197079);
    radome(b, 0, y + 4, -17, 3.22);
    for (const s of sides) {
      // Ribbed skylights flanking the machinery casing.
      for (let i = 0; i < 9; i++) {
        b.box(p.sky, s * 8.49, y + 7.53, -57 + 3 * i, 3.67, .21, 2.79, [0, 0, -s * .095]);
      }
      for (let i = 0; i < 7; i++) {
        b.box(p.shade, s * 6.2, y + 4.56, -85 + i * .92, 7.8, 1.14, .58);
      }
    }
  } else {
    // Lower, long-range expedition profile with a dark stack, rescue RIBs,
    // a slewing recovery crane and a small pool overlooking the stern.
    swimmingPool(b, y, back + 6.1, 2.64, 7.8);
    for (const s of sides) {
      loungers(b, y, s * 4.83, back + 2.3, 7, s);
      radome(b, s * 3.9, y + 2.9, 10.9, 1.47);
      for (const a of [-20, -12, -4]) {
        const x = s * 4.38;
        b.slab(p.black, y + .12, .47, plan(1.28, a - 2.9, a + 2.9, 1.13, 1.6, x));
        b.slab(p.trim, y + .59, .035, plan(.9, a - 2.49, a + 2.41, .74, 1.25, x));
        for (const dz of [-1, .12, 1.24]) b.box(p.black, x, y + .7, a + dz, 2.05, .18, .29);
        b.box(p.steel, x, y + .69, a - 2.84, .64, .91, .57);
      }
    }
    b.post(p.white, 0, y + 1.52, -23, .58, 3.04);
    b.pipe(p.gold, [0, y + 2.85, -23], [0, y + 4.51, -17], .27);
    b.pipe(p.steel, [0, y + 1.45, -23], [0, y + 3.77, -19.4], .143);
    b.pipe(p.black, [0, y + 4.51, -17], [0, y + 2.12, -17], .026);
    b.ring(p.gold, 0, y + 1.96, -17, .16);
    lounge(b, y, 2.9, 6.84, .35, 17.6, 3.15, .16, p.white, p.navy);
    funnel(b, y + 2.9, 5.75, .475, p.red);
  }
  return { bridge: [0, roof + .36, z], deck: [0, y, back + (large ? 2.2 : 1.1)], mast: [0, roof + .36, z - 2.5] };
}

function winch(b, y, z, scale) {
  const h = y + .87 * scale;
  b.box(p.steel, 0, y + .11, z, 3.82 * scale, .22, 1.86 * scale);
  b.post(p.black, 0, h, z, .54 * scale, 3.44 * scale, transverse);
  for (let i = -11; i <= 11; i++) {
    b.post(i % 2 ? 0xab9166 : 0xd1bd91, i * .117 * scale, h, z, .625 * scale, .11 * scale, transverse);
  }
  for (const s of sides) {
    b.post(p.gold, s * 1.41 * scale, h, z, .82 * scale, .129 * scale, transverse);
    b.box(p.shade, s * 1.64 * scale, h - .18, z, .29 * scale, 1.37 * scale, 1.14 * scale);
    b.post(p.steel, s * 1.85 * scale, h, z, .32 * scale, .38 * scale, transverse);
  }
}

function workboat(b, y) {
  const perimeter = waterline(5.91, -13.25, 13.13, 6.65, 4.6, true);
  // D-section rubbing strake and a second course of roped bow fenders.
  b.slab(p.navy, y, .72, perimeter);
  b.slab(0x537574, y + .72, .055, waterline(5.65, -12.96, 12.87, 6.5, 4.6, true));
  for (let i = 0; i < perimeter.length; i++) {
    const [x, z] = perimeter[i], [u, v] = perimeter[(i + 1) % perimeter.length];
    b.pipe(p.black, [x, y + .22, z], [u, y + .22, v], .54);
    if (z >= 6.65 && v >= 6.65) {
      b.pipe(p.black, [x, y + .95, z], [u, y + .95, v], .55);
      if (i % 3 === 0) {
        const angle = Math.atan2(v - z, u - x);
        b.pipe(p.gold, [x, y + 1.5, z], [x + .55 * Math.sin(angle), y + .86, z - .55 * Math.cos(angle)], .065);
      }
    }
  }
  const floor = y + .775;
  for (const s of sides) {
    b.rails([[s * 5.36, -9.4], [s * 5.36, 6.48]], floor);
    for (let z = -8; z <= 5; z += 2.6) {
      b.ring(p.black, s * 6.09, y - .71, z, .59, sideOn);
      for (const end of sides) b.pipe(p.trim, [s * 5.78, y + .58, z + end * .36], [s * 6.12, y - .28, z + end * .32], .039);
    }
    for (const z of [-10.32, 8.88]) {
      for (const a of [-.38, .38]) {
        b.post(p.black, s * 3.59, floor + .48, z + a, .19, .96);
        b.post(p.gold, s * 3.59, floor + .97, z + a, .25, .08);
      }
    }
  }
  winch(b, floor, 7.31, 1.12);
  winch(b, floor, -6.78, 1);
  for (const z of [-11.28, 10.92]) {
    for (const s of sides) b.post(p.shade, s * .99, floor + .76, z, .26, 1.52);
    b.post(p.steel, 0, floor + 1.41, z, .19, 2.47, transverse);
  }
  const roof = floor + 2.66;
  b.slab(p.white, floor, 2.46, plan(3.43, -3.66, 4.76, 1.06));
  b.slab(p.gold, roof - .2, .2, plan(3.81, -4, 5.1, 1.23), p.trim);
  b.rails(plan(3.74, -3.93, 5, 1.18), roof, .94);
  lounge(b, roof, 3.11, 2.52, -.99, 3.47, 1.05, .65, p.red);
  for (const s of sides) {
    for (let i = 0; i < 4; i++) {
      b.box(p.navy, s * 3.43, floor + 1.63, .3 + i * .95, .072, .77, .65);
      b.box(p.sky, s * 3.48, floor + 1.63, .3 + i * .95, .062, .62, .49);
    }
    b.box(p.shade, s * 3.44, floor + 1.09, -1.14, .12, 2.16, 1.1);
    b.post(p.glass, s * 3.52, floor + 1.59, -1.14, .25, .064, transverse);
    b.ring(p.orange, s * 3.8, roof + .52, 2.64, .39, sideOn);
    b.post(p.gold, s * 2.47, roof + 1.81, -2.58, .41, 3.62);
    b.post(p.black, s * 2.47, roof + 3.81, -2.58, .42, .46);
    b.post(p.steel, s * 2.47, roof + 4.11, -2.58, .33, .27);
    b.box(s > 0 ? 0x268453 : p.red, s * 3.19, roof + 2.91, 1.1, .66, .29, .54);
    b.pipe(p.white, [s * .41, floor, -3.79], [s * .41, roof + .85, -3.79], .049);
  }
  for (let i = 0; i <= 10; i++) b.box(p.steel, 0, floor + .28 + .29 * i, -3.79, .84, .063, .09);
  return { bridge: [0, roof + 3.11, 2.5], deck: [0, floor, -9.21], mast: [0, roof + 3.11, .68] };
}

function electronics(K, root, b, [x, y, z], scale) {
  const h = 10 * scale;
  const foot = plan(1.4 * scale, z - scale, z + scale, .49 * scale);
  const tip = plan(.22 * scale, z - 1.3 * scale, z - .78 * scale, .16 * scale);
  b.loft(p.white, [[y, foot], [y + h, tip]]);
  for (const s of sides) {
    b.pipe(p.trim, [x + s * 2.75 * scale, y, z], [x, y + h * .73, z - .74 * scale], .052);
    b.post(p.white, s * 2.79 * scale, y + h * .87, z - .78 * scale, .048, .28 * h);
    b.post(p.red, s * 2.79 * scale, y + h * 1.014, z - .78 * scale, .09, .2);
  }
  b.box(p.white, x, y + .73 * h, z - .78 * scale, 6.25 * scale, .17, .31);
  b.post(p.steel, 0, y + 1.03 * h, z - scale, .19 * scale, .06 * h);
  const radar = markDynamic(K.anchor(root, 'radar', x, y + h * 1.06, z - scale));
  const bar = shipyard(K, radar);
  bar.box(p.white, 0, .25 * scale, 0, 5.42 * scale, .5 * scale, .43 * scale);
  bar.box(p.trim, 0, .25 * scale, .22 * scale, 5.1 * scale, .27 * scale, .055 * scale);
  bar.finish();
  return radar;
}

function radians(value) {
  if (!Number.isFinite(value)) throw new RangeError('Ship angles must be finite radians');
  return value;
}

export function createShip(K, parent, options = {}) {
  const { variant = 'ocean_cruise' } = options;
  if (!Object.hasOwn(SHIPS, variant)) throw new RangeError('Unknown ship variant: ' + variant);
  const spec = SHIPS[variant], large = variant === 'ocean_cruise', tug = variant === 'harbour_tug';
  const root = markDynamic(seat(K.anchor(parent, uid('Ship', options.name)), options));
  const b = shipyard(K, root);
  const deck = hull(b, spec, tug, large);
  const { screws, rudders } = steeringGear(K, root, b, spec, tug, large);
  const levels = tug ? workboat(b, deck) : passenger(b, deck, large);
  const radar = electronics(K, root, b, levels.mast, tug ? .58 : large ? 1.12 : .83);
  b.finish();

  const rail = spec.beam / 2 - (tug ? 1.6 : .86);
  const main = tug ? deck + .775 : deck;
  const anchors = {
    bow: K.anchor(root, 'bow', 0, main + (tug ? 0 : large ? 4.95 : 2.78), spec.length * .44),
    stern: K.anchor(root, 'stern', 0, main, -spec.length * (tug ? .45 : .475)),
    port: K.anchor(root, 'port', -rail, main, 0),
    starboard: K.anchor(root, 'starboard', rail, main, 0),
    deck: K.anchor(root, 'deck', ...levels.deck),
    bridge: K.anchor(root, 'bridge', ...levels.bridge),
    radar, propellerPort: screws[0], propellerStarboard: screws[1],
    rudderPort: rudders[0], rudderStarboard: rudders[1],
  };
  return expose(root, {
    setPropellerSpin(angle) {
      screws[0].rotation.z = radians(angle);
      screws[1].rotation.z = -angle;
    },
    setRudder(angle) {
      rudders[0].rotation.y = rudders[1].rotation.y = radians(angle);
    },
    setRadar(angle) { radar.rotation.y = radians(angle); },
  }, anchors, { variant, ...spec });
}
