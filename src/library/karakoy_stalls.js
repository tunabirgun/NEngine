/** Static quay stalls. The long serving face looks along +Z, pavement is y = 0. */
import * as T from '../core/three.js';
import { pi, tau } from '../core/math.js';
import { expose, seat, uid } from './common.js';
import { loft, plate } from './joinery.js';
import { createSheetAtlas } from './streetscape/atlas.js';
import { fitText } from './streetscape/lettering.js';
import { ellipse, move, rectPath, roundRect, stream } from './streetscape/raster.js';

const sides = [-1, 1];
const ivory = '#F7EFD8', green = '#17563E', cherry = '#AE1C22', gold = '#F4C764';
const iron = '#354349', alloy = '#ACB5B1', blue = '#337DB7';
const wrappers = ['#DB4226', '#F5B634', '#489570', '#CE3535', '#3F86AF', '#EC8424', '#855039'];

function stall(K, kind, opts) {
  for (const key of ['x', 'y', 'z', 'yaw']) {
    if (opts[key] !== undefined && !Number.isFinite(opts[key])) throw new RangeError(key + ' must be finite');
  }
  const root = K.anchor(null, uid(kind, opts.name));
  const atlas = createSheetAtlas(K, { width: kind === 'SimitCart' ? 1024 : 2048 });
  const glass = K.mat('#B5DCE1', .14, .12, { name: 'displayGlass', transparent: true, opacity: .16, depthWrite: false });
  const red = K.mat(cherry, .36, .14, { name: 'redEnamel' });
  const trim = K.mat('#E7B453', .32, .49, { name: 'giltTrim' });
  const cream = K.mat(ivory, .52, .08, { name: 'ivoryEnamel' });
  const metal = K.mat(alloy, .37, .54, { name: 'aluminium' });
  const round = (p, m, x, y, z, w, h, d, radius = .012) =>
    K.roundedBox(p, m, x, y, z, w, h, d, { radius, segments: 1 });
  function finish(parent, info) {
    atlas.finish(root);
    root.traverse(o => {
      if (o.material === glass) o.castShadow = false;
    });
    parent?.add(root);
    return expose(seat(root, opts), {}, {}, info);
  }
  return { K, root, atlas, glass, red, trim, cream, metal, round, finish };
}

// Sheet coordinates run downwards. Centre the actual outline, including Turkish dots.
function lettering(sheet, text, x, y, w, cap, ink, face = 'grotesque') {
  const line = fitText(face, text, w, { cap, tracking: .04 });
  let top = Infinity, bottom = -Infinity;
  for (const contour of line.contours) for (const [, v] of contour) {
    top = Math.min(top, v);
    bottom = Math.max(bottom, v);
  }
  sheet.text(move(line.contours, x - line.width / 2, y - (top + bottom) / 2), ink);
}

function sign(atlas, w, h, text, paper, ink, face = 'grotesque') {
  return atlas.face(w, h, s => {
    s.fill(rectPath(0, 0, w, h), paper);
    lettering(s, text, w / 2, h / 2, w * .94, h * (face === 'fatserif' ? .53 : .62), ink, face);
  }, { ppm: Math.min(850, 960 / w) });
}

// The binding follows the cut edge of the fabric, including the returns at each end.
function valance(c, p, w, count, paint, binding, depth) {
  const edge = [];
  for (let i = 0; i <= count * 8; i++) {
    const u = i / 8;
    edge.push([w * (u / count - .5), -.018 - depth * Math.sin(pi * (u % 1)) ** .72]);
  }
  plate(c.K, p, paint, [[-w / 2, 0], ...edge, [w / 2, 0]], -.008, .008);
  plate(c.K, p, binding, [...edge, ...edge.map(([x, y]) => [x, y - .009]).reverse()], -.009, .009);
}

function awning(c) {
  const { K, root, atlas, metal, round } = c;
  const p = K.anchor(root, 'retractableAwning');
  const cloth = K.mat(green, .9, 0, { name: 'greenCanvas' });
  const slope = Math.atan2(.33, 1.12);
  round(p, cloth, 0, 2.415, 1.63, 4.58, .03, Math.hypot(.33, 1.12)).rotation.x = slope;
  for (let i = -3; i <= 3; i++) {
    atlas.box(p, '#34694F', .57 * i, 2.43, 1.635, .013, .005, 1.16).rotation.x = slope;
  }
  K.rod(p, cloth, [-2.29, 2.588, 1.12], [2.29, 2.588, 1.12], .073, 20);
  K.rod(p, metal, [-2.31, 2.24, 2.18], [2.31, 2.24, 2.18], .032, 12);
  for (const side of sides) {
    const x = side * 2.17;
    K.rod(p, metal, [side * 2.26, 2.588, 1.12], [side * 2.314, 2.588, 1.12], .081, 16);
    round(p, metal, x, 2.25, 1.1, .081, .55, .087);
    for (let i = 0; i < 2; i++) {
      const z = 1.12 + i * .53, y = 2.255 - i * .058;
      const a = .214 - .086 * i, b = a - .086;
      for (const s of sides) {
        const u = x + s * .017;
        K.rod(p, metal, [u, y + s * a, z], [u, y - .058 - s * b, z + .53], .017, 8);
        K.rod(p, metal, [x - .038, y + s * a, z], [x + .038, y + s * a, z], .026);
      }
      const t = a / (a + b);
      atlas.rod(p, iron, [x - .041, y - t * .058, z + t * .53], [x + .041, y - t * .058, z + t * .53], .024);
    }
    K.rod(p, metal, [x, 2.09, 2.18], [x, 2.24, 2.18], .022);
  }
  const hem = K.anchor(p, 'awningSkirt', 0, 2.08, 2.207);
  const fascia = atlas.face(4.58, .18, s => {
    s.fill(rectPath(0, 0, s.w, s.h), green);
    for (const [x, text] of [[.79, 'BÜFE'], [2.29, 'GAZETE'], [3.79, 'BÜFE']]) {
      lettering(s, text, x, .09, 1.19, .108, ivory);
    }
  }, { ppm: 380 });
  atlas.box(hem, green, 0, .09, 0, 4.58, .18, .018, { faces: { pz: fascia } });
  valance(c, hem, 4.58, 16, cloth, c.cream, .058);
}

function kiosk(c) {
  const { K, root, atlas, metal, cream, glass, round } = c;
  const p = K.anchor(root, 'kiosk');
  round(p, metal, 0, .065, 0, 4.45, .13, 2.15, .025);
  atlas.box(p, '#C2B799', 0, 1.35, -1.024, 4.41, 2.48, .1);
  for (let i = -5; i <= 5; i++) {
    atlas.box(p, ivory, i * .397, 1.35, -1.076, .389, 2.46, .019);
  }
  for (const side of sides) {
    const x = 2.18 * side;
    for (const z of [-1.03, .22, 1.03]) round(p, metal, x, 1.36, z, .09, 2.53, .09);
    for (const [y, h] of [[.55, .85], [2.38, .46]]) round(p, cream, x, y, 0, .073, h, 2.06);
    K.box(p, glass, x, 1.56, 0, .012, 1.19, 2.06);
    for (const y of [.98, 2.15]) round(p, metal, x, y, 0, .086, .048, 2.06);
    for (let i = 0; i < 7; i++) atlas.box(p, '#A9A690', x + side * .04, .3 + i * .063, -.53, .012, .019, .65);
    round(p, metal, side * 1.06, 1.73, 1.03, .064, 1.56, .075);
  }
  round(p, cream, .54, .54, .83, 3.21, .88, .49, .026);
  for (let i = 0; i < 5; i++) atlas.box(p, '#DED6BD', -.72 + i * .63, .54, 1.081, .595, .725, .018);
  round(p, metal, .54, .97, .923, 3.23, .075, .727, .029);
  round(p, cream, 0, 2.403, 0, 4.44, .276, 2.14);
  round(p, metal, 0, 2.562, 0, 4.55, .074, 2.245, .028);
  round(p, cream, 0, 2.785, 0, 4.5, .39, 2.2, .041);
  round(p, metal, 0, 2.994, 0, 4.59, .083, 2.27, .035);
  for (let i = -6; i <= 6; i++) round(p, metal, i * .342, 3.04, 0, .042, .018, 2.19);
  const title = sign(atlas, 3.3, .305, 'GAZETE BAYİ', ivory, cherry);
  const end = sign(atlas, 1.56, .305, 'BÜFE', ivory, cherry);
  atlas.box(p, ivory, 0, 2.802, 0, 4.51, .305, 2.214, { faces: { pz: title, nz: title, px: end, nx: end } });
  awning(c);
}

function shelving(c) {
  const { K, root, atlas, metal } = c;
  const range = stream(67);
  function shelves(x, z, w, rows, columns, yaw = 0, onCounter = false) {
    const p = atlas.anchor(root, 'stock', x, 0, z, yaw);
    const base = onCounter ? 1.0075 : .84, height = 2.235 - base;
    if (!onCounter) atlas.box(p, '#B6A78C', 0, .485, 0, w, .71, .27);
    atlas.box(p, '#65594B', 0, base + height / 2, -.131, w, height, .03);
    for (const s of sides) K.box(p, metal, s * (w / 2 - .012), base + height / 2, 0, .024, height, .26);
    const pitch = (w - .06) / columns;
    for (let j = 0; j < rows; j++) {
      const y = base + .0145 + j * (height / rows);
      atlas.box(p, ivory, 0, y, 0, w, .029, .28);
      for (let i = 0; i < columns; i++) {
        if (range() < .065) continue;
        const x = (i - (columns - 1) / 2) * pitch, k = Math.floor(i / 3) + j * 2;
        const h = (height / rows - .029) * (.71 + .076 * (k % 4));
        const tint = wrappers[k % wrappers.length];
        const z = range.range(.022, .061);
        atlas.box(p, tint, x, y + .0145 + h / 2, z, pitch * .9, h, .124);
        atlas.box(p, k % 2 ? ivory : gold, x, y + .67 * h, z + .063, pitch * .76, .029, .004);
        atlas.box(p, '#E8DAB8', x, y, .142, pitch * .55, .018, .007);
      }
    }
  }
  shelves(0, -.8, 4.17, 5, 28);
  shelves(1.61, .819, .98, 5, 8, 0, true);
  for (const s of sides) shelves(s * 1.987, -.051, 1.166, 4, 9, s * pi / 2);
}

function coldDrinks(c) {
  const { K, root, atlas, red, metal, glass, round } = c;
  const p = K.anchor(root, 'doubleCooler', -1.612, 0, .951);
  round(p, red, 0, 1.058, -.14, 1.005, 2.116, .54, .043);
  atlas.box(p, '#293B3E', 0, 1.04, .137, .937, 1.644, .018);
  const label = sign(atlas, .924, .165, 'SOĞUK İÇECEK', cherry, ivory, 'condensed');
  atlas.box(p, cherry, 0, 1.992, .232, .924, .165, .034, { faces: { pz: label } });
  for (const y of [.122, 1.994]) round(p, red, 0, y, .18, 1, .244, .127, .024);
  for (let i = 0; i < 6; i++) atlas.box(p, iron, 0, .055 + .024 * i, .245, .837, .012, .01);
  for (let j = 0; j < 6; j++) {
    const y = .258 + j * .264;
    atlas.box(p, ivory, 0, y, .19, .932, .022, .102);
    for (let i = 0; i < 10; i++) {
      const x = (i - 4.5) * .091;
      const tint = wrappers[(j + (i < 5 ? 0 : 2)) % wrappers.length];
      if (j < 3) {
        atlas.cyl(p, tint, x, y + .089, .191, .036, .157, { segs: 8 });
        atlas.cyl(p, tint, x, y + .19, .191, .036, .047, { top: .015, segs: 8 });
        atlas.cyl(p, ivory, x, y + .222, .191, .016, .019, { segs: 8 });
      } else {
        atlas.cyl(p, tint, x, y + .093, .191, .037, .165, { segs: 9 });
        atlas.cyl(p, alloy, x, y + .176, .191, .0375, .01, { segs: 9, metal: true });
      }
      atlas.cyl(p, j % 2 ? ivory : gold, x, y + .109, .191, .038, .039, { segs: 9 });
    }
  }
  for (const side of sides) {
    const x = side * .235;
    K.box(p, glass, x, 1.056, .251, .445, 1.636, .01);
    for (const u of sides) round(p, red, x + u * .221, 1.056, .25, .026, 1.65, .041);
    for (const y of [.247, 1.871]) round(p, red, x, y, .25, .472, .036, .043);
    round(p, metal, side * .046, 1.056, .29, .024, .38, .038);
    for (const y of [.89, 1.222]) round(p, metal, side * .046, y, .264, .022, .022, .055);
  }
}

function freezer(c) {
  const { K, atlas, root, red, glass, cream, round } = c;
  const p = K.anchor(root, 'iceCreamChest', 1.014, 0, 1.47);
  round(p, red, 0, .434, 0, .858, .758, .549, .055);
  round(p, cream, 0, .806, 0, .88, .09, .568, .037);
  atlas.box(p, '#557D83', 0, .855, 0, .805, .015, .495);
  for (const side of sides) {
    round(p, glass, side * .198, .872, 0, .396, .021, .49);
    round(p, cream, side * .33, .896, 0, .026, .03, .17);
    for (const z of sides) atlas.cyl(p, iron, side * .34, .034, z * .19, .038, .068);
  }
  const panel = atlas.face(.791, .607, s => {
    s.fill(rectPath(0, 0, s.w, s.h), cherry);
    s.fill([[[.27, .218], [.521, .218], [.395, .439]]], gold);
    for (const [x, y, color] of [[.33, .176, '#F49D85'], [.457, .176, '#7F3A27'], [.395, .117, ivory]]) {
      s.fill(ellipse(x, y, .084), color);
    }
    lettering(s, 'DONDURMA', .395, .517, .696, .08, ivory, 'slab');
  }, { ppm: 420 });
  atlas.box(p, cherry, 0, .428, .276, .791, .607, .011, { faces: { pz: panel } });
}

function water(c) {
  const { K, root, atlas, glass, round } = c;
  const p = K.anchor(root, 'bottledWater', .283, 0, 1.507);
  for (let j = 0; j < 3; j++) {
    const y = j * .262;
    round(p, glass, 0, y + .131, 0, .452, .262, .345, .04);
    atlas.box(p, '#95BED2', 0, y + .012, 0, .428, .024, .326);
    for (let n = 0; n < 3; n++) for (let i = 0; i < 4; i++) {
      const x = (i - 1.5) * .106, z = (n - 1) * .107;
      atlas.cyl(p, '#A8D9E5', x, y + .106, z, .048, .163, { segs: 8 });
      atlas.cyl(p, '#C2E6EA', x, y + .213, z, .048, .052, { top: .02, segs: 8 });
      atlas.cyl(p, blue, x, y + .25, z, .021, .022, { segs: 8 });
      atlas.cyl(p, blue, x, y + .106, z, .049, .04, { segs: 8 });
    }
  }
}

function newspapers(c) {
  const { K, root, atlas, metal } = c;
  const p = K.anchor(root, 'newspaperRack', -.516, 0, 1.476);
  const covers = ['GÜN', 'HABER', 'SPOR', 'AKŞAM'].map((title, i) =>
    atlas.face(.222, .306, s => {
      const ink = '#273339', tint = [cherry, '#225E92', '#186B50', '#B12923'][i];
      s.fill(rectPath(0, 0, s.w, s.h), '#F3EBD9');
      s.fill(rectPath(.007, .007, .208, .05), tint);
      lettering(s, title, .111, .032, .197, .029, ivory, i % 2 ? 'condensed' : 'slab');
      s.fill(rectPath(.008, .064, .205, .011), ink);
      s.fill(rectPath(.008, .082, .16, .008), ink);
      const u = i % 2 ? .008 : .08;
      s.fill(rectPath(u, .099, .134, .086), '#96BCC8');
      s.fill(ellipse(u + .104, .116, .011), gold);
      for (let k = 0; k < 7; k++) {
        const h = .013 + .034 * Math.abs(Math.sin(k + i));
        s.fill(rectPath(u + .019 * k, .185 - h, .02, h), k % 2 ? tint : '#53666C');
      }
      for (let row = 0; row < 26; row++) for (let col = 0; col < 3; col++) {
        if (row < 12 && (i % 2 ? col < 2 : col > 0)) continue;
        s.fill(rectPath(.008 + col * .07, .1 + row * .0075, row % 5 ? .061 : .041, .003), ink);
      }
    }, { ppm: 800 }));
  for (const s of sides) {
    for (const z of [.156, -.154]) atlas.cyl(p, iron, s * .492, .009, z, .022, .018);
    K.rod(p, metal, [s * .492, .012, .156], [s * .492, .91, -.115], .015);
    K.rod(p, metal, [s * .492, .012, -.154], [s * .492, .682, -.051], .015);
  }
  for (let j = 0; j < 3; j++) {
    const y = .075 + j * .259, z = .136 - j * .08;
    atlas.box(p, iron, 0, y, z, 1.005, .022, .128, { metal: true });
    for (let i = 0; i < 4; i++) {
      atlas.box(p, '#DFD6BD', (i - 1.5) * .242, y + .157, z - .022, .222, .306, .038,
        { faces: { pz: covers[(i + j) % 4] } }).rotation.x = -.28;
    }
    K.rod(p, metal, [-.504, y + .072, z + .04], [.504, y + .072, z + .04], .008, 7);
    for (const s of sides) K.rod(p, metal, [s * .49, y, z + .04], [s * .49, y + .072, z + .04], .009, 7);
  }
}

function chipRack(c) {
  const { K, root, atlas, red } = c;
  const p = K.anchor(root, 'chipRack', 1.835, 0, 1.482);
  const bags = wrappers.slice(0, 4).map((colour, i) => atlas.face(.145, .211, s => {
    s.fill(rectPath(0, 0, s.w, s.h), colour);
    for (const y of [.009, .202]) s.fill(rectPath(0, y, s.w, .004), gold);
    s.fill(ellipse(.072, .081, .061, .036), '#8B2023');
    lettering(s, 'CİPS', .072, .081, .097, .026, ivory, 'slab');
    for (let k = 0; k < 3; k++) s.fill(ellipse(.047 + .025 * k, .147 + .012 * Math.sin(i + k), .024, .017), k % 2 ? ivory : gold);
  }, { ppm: 640 }));
  for (const s of sides) {
    for (const z of [-.157, .157]) K.cyl(p, red, s * .326, .833, z, .012, 1.666, 8);
    K.rod(p, red, [s * .326, 1.658, -.157], [s * .326, 1.658, .157], .012, 8);
  }
  for (let j = 0; j < 6; j++) {
    const y = .074 + j * .264;
    atlas.box(p, cherry, 0, y, 0, .657, .017, .335, { metal: true });
    for (const z of [-.157, .157]) K.rod(p, red, [-.326, y + .059, z], [.326, y + .059, z], .008, 7);
    for (const s of sides) K.rod(p, red, [s * .326, y + .059, -.157], [s * .326, y + .059, .157], .008, 7);
    for (let i = 0; i < 4; i++) {
      const k = (j + (i >> 1)) % bags.length;
      // Pinch the heat seals and let the foil bow out around the contents.
      const geo = new T.BoxGeometry(.145, .211, .094, 2, 4, 1);
      const pos = geo.attributes.position;
      for (let v = 0; v < pos.count; v++) {
        const x = pos.getX(v), y = pos.getY(v), z = pos.getZ(v);
        const puff = (1 - (y / .1055) ** 2) * (1 - .37 * (x / .0725) ** 2);
        pos.setZ(v, z * (.1 + .9 * puff));
      }
      geo.computeVertexNormals();
      const swatch = atlas.swatch(wrappers[k]);
      const ranges = [];
      let first = 0;
      for (const [face, n] of [10, 10, 6, 6, 15, 15].entries()) {
        ranges.push([first, n, face === 4 ? bags[k] : swatch, face !== 4]);
        first += n;
      }
      const bag = atlas.piece(p, geo, ranges, 'matte', (i - 1.5) * .154, y + .11, .086);
      bag.rotation.set(-.26, .08 * Math.cos(i + j), .034 * Math.sin(j * 3 + i));
    }
  }
}

function candy(c) {
  const { K, root, atlas, metal, red } = c;
  const p = K.anchor(root, 'candySpinner', .813, 1.0075, 1.105);
  K.cyl(p, red, 0, .021, 0, .132, .042, 16, .106);
  K.cyl(p, metal, 0, .384, 0, .016, .69);
  for (let j = 0; j < 4; j++) {
    const y = .074 + j * .159;
    K.cyl(p, metal, 0, y, 0, .137, .013, 16);
    for (let i = 0; i < 9; i++) {
      const a = tau * i / 9 + j * .21, x = Math.sin(a), z = Math.cos(a);
      atlas.box(p, wrappers[(i + j) % 7], .099 * x, y + .068, .099 * z, .059, .123, .028).rotation.y = a;
      atlas.box(p, ivory, .115 * x, y + .079, .115 * z, .05, .028, .006).rotation.y = a;
    }
    K.ring(p, red, 0, y + .028, 0, .127, .005, 16, 5);
    for (const s of sides) K.cyl(p, red, s * .127, y + .014, 0, .005, .028, 6);
  }
  K.egg(p, red, 0, .737, 0, .033, .033, .033, 8);
}

/** 4.45 × 2.15 m kiosk body, with a 1.12 m projecting awning. */
export function createQuayNewsstand(K, parent, opts = {}) {
  const c = stall(K, 'QuayNewsstand', opts);
  kiosk(c);
  shelving(c);
  coldDrinks(c);
  freezer(c);
  newspapers(c);
  chipRack(c);
  water(c);
  candy(c);
  return c.finish(parent, { width: 4.45, depth: 2.15, counterY: 1.0075, awningReach: 1.12 });
}

function runningGear(c) {
  const { K, root, atlas, red, trim, metal, round } = c;
  for (const x of [-.392, .392]) {
    const p = K.anchor(root, 'axle', x, .23, 0);
    K.rod(p, metal, [0, 0, -.407], [0, 0, .407], .018, 10);
    for (const s of sides) {
      const z = s * .37;
      for (const u of sides) K.rod(p, red, [0, 0, s * .264], [u * .128, .234, s * .264], .017, 8);
      K.ring(p, K.m.rubber, 0, 0, z, .207, .023, 28, 8).rotation.x = 0;
      K.ring(p, metal, 0, 0, z, .186, .012, 28, 6).rotation.x = 0;
      K.rod(p, red, [0, 0, z - .035], [0, 0, z + .035], .037, 12);
      K.rod(p, trim, [0, 0, z + s * .033], [0, 0, z + s * .046], .025, 10);
      for (let i = 0; i < 16; i++) {
        const a = i * tau / 16;
        atlas.rod(p, alloy, [.022 * Math.cos(a + .56), .022 * Math.sin(a + .56), z + (i % 2 ? .02 : -.02)],
          [.186 * Math.cos(a), .186 * Math.sin(a), z], .0036, { segs: 5 });
      }
    }
  }
  for (const s of sides) {
    round(root, red, 0, .459, s * .264, 1.18, .046, .064);
    const z = s * .255;
    K.pipe(root, red, [[.492, .768, z], [.632, .77, z], [.766, .896, z], [.836, .907, z]], .019, 8, false, 9);
    K.rod(root, K.m.walnut, [.807, .907, z], [1.008, .907, z], .025, 12);
    for (const x of [.815, 1.003]) K.rod(root, trim, [x - .006, .907, z], [x + .006, .907, z], .027, 12);
  }
}

function cartCase(c) {
  const { K, root, atlas, red, trim, glass, round } = c;
  round(root, red, 0, .645, 0, 1.17, .354, .641, .026);
  const panel = atlas.face(1.104, .248, s => {
    s.fill(rectPath(0, 0, s.w, s.h), '#941920');
    s.fill(roundRect(.009, .009, 1.086, .23, .047), gold);
    s.fill(roundRect(.017, .017, 1.07, .214, .041), '#941920');
    lettering(s, 'TAZE SİMİT', .552, .124, .784, .107, ivory, 'slab');
    for (const side of sides) {
      const x = .552 + side * .457;
      s.fill([[[x, .064], [x + .031, .124], [x, .184], [x - .031, .124]]], gold);
      s.fill(ellipse(x, .124, .012), cherry);
    }
  }, { ppm: 740 });
  atlas.box(root, cherry, 0, .637, 0, 1.104, .248, .649, { faces: { pz: panel, nz: panel } });
  for (const y of [.488, .789]) round(root, trim, 0, y, 0, 1.184, .018, .653);
  for (const s of sides) {
    round(root, K.m.walnut, s * .586, .634, 0, .015, .246, .56);
    round(root, red, s * .594, .634, 0, .014, .201, .511);
    for (const u of sides) {
      const x = s * .561, z = u * .306;
      round(root, red, x, 1.31, z, .046, .956, .046);
      for (const y of [.914, 1.341, 1.581]) K.cyl(root, trim, x, y, z, .034, .03, 10);
      K.rod(root, trim, [x, 1.46, z], [x - .184 * s, 1.665, z], .012, 8);
    }
    K.box(root, glass, s * .561, 1.122, 0, .011, .478, .58);
    K.box(root, glass, 0, 1.122, s * .307, 1.084, .478, .011);
    round(root, K.m.walnut, 0, 1.139, s * .312, 1.094, .022, .022);
    round(root, red, 0, 1.672, s * .306, 1.158, .036, .042);
  }
  round(root, K.m.walnut, 0, .829, 0, 1.231, .055, .729, .019);
  round(root, K.m.oak, 0, .871, 0, 1.153, .029, .629);
  round(root, K.m.oak, 0, 1.135, 0, 1.105, .023, .602);
  round(root, red, 0, 1.38, 0, 1.193, .059, .698, .025);
  round(root, trim, 0, 1.413, 0, 1.175, .012, .679);
}

function simit(c) {
  const { K, root, atlas } = c;
  const bread = K.anchor(root, 'sesameRings');
  const random = stream(287);
  const crust = atlas.face(.49, .125, s => {
    // Two twisted ropes brown more strongly on the ridges than along the join.
    s.each((x, y) => {
      const ridge = Math.cos(tau * (10 * x / s.w + 2 * y / s.h));
      const toast = 21 * ridge + random.range(-13, 13);
      return [186 + toast, 86 + toast, 29 + .55 * toast];
    });
    for (let i = 0; i < 680; i++) {
      const x = random() * s.w, y = random() * s.h, a = random() * pi;
      s.fill(move(ellipse(0, 0, .00275, .00136, 6), x, y, 1, a), i % 3 ? '#FFE1A2' : '#EFB867');
    }
  }, { ppm: 940 });
  const torus = new T.TorusGeometry(.077, .021, 7, 24);
  const { position, uv } = torus.attributes;
  for (let i = 0; i < position.count; i++) {
    const a = tau * uv.getX(i), b = tau * uv.getY(i);
    const r = .021 + .0021 * Math.cos(10 * a + 2 * b);
    const d = .077 + .0017 * Math.cos(3 * a) + r * Math.cos(b);
    position.setXYZ(i, d * Math.cos(a), d * Math.sin(a), r * Math.sin(b));
  }
  torus.computeVertexNormals();
  function ring(x, y, z, tilt) {
    const geo = torus.clone();
    const o = atlas.piece(bread, geo, [[0, position.count, crust, false]], 'matte', x, y, z);
    o.rotation.set(tilt, 0, random() * tau);
  }
  for (let i = 0; i < 5; i++) {
    const x = (i - 2) * .211;
    for (let j = 0; j < [3, 2, 4, 3, 2][i]; j++) {
      ring(x + random.range(-.004, .004), .908 + j * .044, .149 + random.range(-.005, .005), pi / 2);
    }
    ring(x, .908, -.109, pi / 2);
    ring(x, 1.242, .135, -.276);
  }
  K.rod(bread, c.trim, [-.562, 1.252, .105], [.562, 1.252, .105], .009, 8);
}

function cartRoof(c) {
  const { K, root, atlas, trim, round } = c;
  const p = K.anchor(root, 'canopy');
  const cloth = K.mat('#BF2225', .83, .01, { name: 'redCanvas' });
  const levels = [[1.779, 1.56, 1.025], [1.809, 1.56, 1.025], [1.862, 1.22, .741],
    [1.94, .817, .364], [2.023, .483, .087]];
  loft(K, p, cloth, levels.map(([y, w, d]) => ({ y, points: roundRect(-w / 2, -d / 2, w, d, .035, 3)[0] })),
    { round: true });
  round(p, trim, 0, 2.024, 0, .497, .023, .087);
  for (const s of sides) {
    K.egg(p, trim, s * .211, 2.055, 0, .022, .034, .022, 9);
    for (const u of sides) {
      K.pipe(p, trim, levels.slice(1).map(([y, w, d]) => [s * (w / 2 - .011), y, u * (d / 2 - .011)]), .008, 6, false, 9);
    }
  }
  for (const [w, z, yaw, count] of [[1.56, .501, 0, 10], [1.01, .768, pi / 2, 7]]) {
    const label = sign(atlas, w, .133, 'SİMİT', '#BF2225', ivory, 'fatserif');
    for (const s of sides) {
      const hem = atlas.anchor(p, 'scallopedHem', s * z * Math.sin(yaw), 1.649, s * z * Math.cos(yaw), yaw + (s < 0 ? pi : 0));
      atlas.box(hem, '#BF2225', 0, .0665, 0, w, .133, .019, { faces: { pz: label } });
      round(hem, trim, 0, .133, .005, w, .017, .026);
      valance(c, hem, w, count, cloth, trim, .049);
    }
  }
}

/** 1.20 × 0.70 m pushcart with its handles on the +X end. */
export function createSimitCart(K, parent, opts = {}) {
  const c = stall(K, 'SimitCart', opts);
  runningGear(c);
  cartCase(c);
  simit(c);
  cartRoof(c);
  return c.finish(parent, { width: 1.2, depth: .7, counterY: .8855, canopyWidth: 1.56 });
}
