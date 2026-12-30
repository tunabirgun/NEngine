import * as T from '../core/three.js';
import { clamp, lerp, pi } from '../core/math.js';
import { curve, filleted, shell, sweep } from './seating/forms.js';
import { Sheet, move, rgb } from './streetscape/raster.js';
import { fitText, upper } from './streetscape/lettering.js';

const sides = [-1, 1];
const rounded = (K, p, mat, x, y, z, w, h, d, radius = .02) =>
  K.roundedBox(p, mat, x, y, z, w, h, d, { radius, segments: 2 });

// Sample outline coverage once per LED. A small diffuse halo keeps the line
// legible when the pixel pitch falls below one screen pixel.
function display(w, h, route, destination) {
  const rows = 21, pitch = h / rows, cols = Math.round(w / pitch);
  const mask = new Sheet(cols, rows, 1);
  function set(text, x, width, cap) {
    const line = fitText('condensed', text, width - 4, { cap, tracking: .048 });
    mask.fill(move(line.contours, x + (width - line.width) / 2, (rows + line.cap) / 2 + .7), '#FFFFFF');
  }
  const split = destination ? Math.round(cols * .253) : cols;
  set(route, 0, split, 15.5);
  if (destination) set(destination, split, cols - split, 13.5);
  return new Sheet(cols, rows, 6).each((x, y) => {
    const r = Math.hypot(x % 1 - .5, y % 1 - .5);
    const value = mask.data[(Math.floor(y) * cols + Math.floor(x)) * 4 + 3] / 255;
    const lit = Math.min(1, value * 1.54) * (.22 + .78 * clamp((.55 - r) * 6));
    return [12 + 243 * lit, 16 + 160 * lit, 17 + 25 * lit];
  });
}

export function busLabels(c, opts) {
  const { K, spec, end, belt, width, compact, setback } = c;
  const route = upper(String(opts.route ?? spec.route), 'tr');
  const dest = upper(String(opts.destination ?? spec.destination), 'tr');
  const fleet = String(opts.fleet ?? spec.fleet);
  function ink(sheet, name, led = false) {
    const map = new T.DataTexture(new Uint8Array(sheet.data.buffer), sheet.W, sheet.H);
    map.flipY = true;
    map.colorSpace = T.SRGBColorSpace;
    map.generateMipmaps = true;
    map.minFilter = T.LinearMipmapLinearFilter;
    map.magFilter = T.LinearFilter;
    map.anisotropy = 4;
    map.needsUpdate = true;
    return K.mat('#FFFFFF', .43, .04, { name, map, alphaTest: .23,
      ...(led && { emissive: '#FFFFFF', emissiveMap: map, emissiveIntensity: .78 }) });
  }
  function print(text, w, h, paper, face = 'grotesque') {
    const sheet = new Sheet(w, h, 448 / w);
    if (paper) {
      const colour = rgb(paper);
      sheet.each(() => colour);
    }
    const line = fitText(face, text, w * .96, { cap: h * .658, tracking: .036 });
    sheet.fill(move(line.contours, (w - line.width) / 2, (h + line.cap) / 2 + .044 * h), '#182331');
    return ink(sheet, text);
  }
  const company = print('İETT', .42, .158), number = print(fleet, .36, .102, null, 'condensed');
  const panel = ink(display(1.93, .295, route, dest), route + ' ' + dest, true);
  const rear = ink(display(.51, .24, route), route, true);
  const plate = print('34 ' + (compact ? 'AB' : 'JB') + ' ' + fleet.replace(/\D/g, '').slice(-4), .52, .116, '#F4F4E8', 'plate');
  const checker = ink(new Sheet(2, 2, 8).each((x, y) =>
    Math.floor(x) === Math.floor(y) ? [255, 252, 219] : [0, 0, 0, 0]), 'chequer');
  checker.map.wrapS = T.RepeatWrapping;
  // Panels follow the compound curvature of the cowling and display housing.
  function decal(p, mat, n, point, repeat = 1) {
    const mesh = shell(K, p, mat, point, { nu: n, nv: 1, thickness: .002 });
    const uv = mesh.geometry.attributes.uv;
    for (let i = 0; i < uv.count; i++) {
      const j = i % ((n + 1) * 2);
      uv.setXY(i, j % (n + 1) / n * repeat, Math.floor(j / (n + 1)));
    }
    mesh.name = mat.name;
  }
  function endPanel(p, s) {
    const on = (mat, x, y, w, h, d) => decal(p, mat, Math.ceil(w * 10), (u, v) => {
      const a = x + s * (u - .5) * w, b = y + h * (v - .5);
      return [a, b, s * (end - setback(s, a, b) + d)];
    });
    if (s > 0) {
      on(panel, 0, 2.453, compact ? 1.75 : 1.93, .295, .024);
      on(company, 0, compact ? .793 : .789, .386, .153, .021);
      on(number, .498, .656, .29, .093, .021);
    } else {
      on(rear, 0, 2.459, .51, .24, .023);
      on(company, -.36, 1.015, .34, .128, .021);
      on(number, .38, 1.015, .325, .096, .021);
    }
    on(plate, 0, .364, .517, .119, .042);
  }
  function side(p, s, a, b) {
    const on = (mat, z, y, w, h, d, repeat = 1) => decal(p, mat, 1, (u, v) => {
      const level = y + h * (v - .5);
      return [s * (width(level) + d), level, z - s * (u - .5) * w];
    }, repeat);
    const span = b - a;
    if (span > .14) on(checker, (a + b) / 2, belt - .066, span - .01, .077, .017, span / .077);
    const z = spec.frontZ - 1.615;
    if (z > a && z < b) {
      on(company, z + .244, .775, .524, .194, .017);
      on(number, z - .317, .766, .391, .123, .017);
      if (s < 0) {
        K.box(p, c.m.seal, s * (width(2.398) + .009), 2.398, spec.frontZ - .47, .038, .264, 1.439);
        on(panel, spec.frontZ - .47, 2.398, 1.404, .219, .038);
      }
    }
  }
  return { endPanel, side };
}

export function roofEquipment(c, p, from, to, nose, tail) {
  const { K, m, compact, spec } = c;
  const z = lerp(from, to, nose ? .435 : .61), top = spec.height;
  const w = compact ? 1.398 : 1.656, d = compact ? 2.178 : 2.904;
  rounded(K, p, m.dark, 0, 2.885, z, w - .065, .09, d - .094, .042);
  rounded(K, p, m.roof, 0, (2.895 + top - .012) / 2, z, w, top - 2.907, d, .094);
  for (const s of sides) {
    const x = s * w * .236;
    K.cyl(p, m.seal, x, top - .012, z - .441, .303, .013, 30);
    K.ring(p, m.alloy, x, top - .009, z - .441, .287, .009, 32, 8);
    for (let i = -5; i <= 5; i++) {
      K.box(p, m.dark, x, top - .005, z - .441 + i * .05, 2 * Math.sqrt(.284 ** 2 - (i * .05) ** 2), .008, .019);
    }
    for (let i = 0; i < 7; i++) {
      K.box(p, m.alloy, x, top - .012, z + .133 + i * .079, w * .343, .009, .031);
    }
  }
  if (nose) {
    rounded(K, p, m.dark, 0, 2.904, to - 1.19, .792, .066, .703, .028);
    rounded(K, p, m.roof, 0, 2.944, to - 1.19, .744, .044, .657, .019);
  }
  if (tail) {
    rounded(K, p, m.roof, 0, 2.923, from + .741, 1.694, .142, .889, .064);
    for (let i = -4; i <= 4; i++) K.box(p, m.alloy, 0, 2.995, from + .741 + i * .074, 1.274, .009, .026);
  }
}

export function busInterior(c, p, from, to, axles, stops, nose, tail) {
  const { K, m, half, end, radius, compact, spec } = c;
  const lo = from - (tail ? .12 : 0), hi = to + (nose ? .108 : 0);
  K.box(p, m.dark, 0, .266, (lo + hi) / 2, 1.16, .109, hi - lo);
  let start = lo;
  for (const z of [...axles, hi + radius]) {
    const stop = z - radius;
    for (const s of sides) K.box(p, m.dark, s * ((half + .504) / 2), .275, (start + stop) / 2, half - .575, .09, stop - start);
    start = z + radius;
  }
  for (const s of sides) {
    K.rod(p, m.rail, [s * .55, 2.25, from], [s * .55, 2.25, to], .016);
    for (let z = from + .43; z < to - (nose ? 1.39 : .32); z += .786) {
      if (s < 0 && stops.some(([a,d]) => Math.abs(z + .142 - a) < d / 2 + .377)) continue;
      if (tail && s > 0 && z < from + .66) continue;
      const overArch = axles.some(a => Math.abs(z + .142 - a) < radius + .28);
      const y = overArch ? spec.wheelRadius + radius + .097 : .784;
      const x = s * (half - .343);
      rounded(K, p, m.fabric, x, y + .316, z, .441, .644, .102, .041).rotation.x = -.115;
      rounded(K, p, m.seat, x, y, z + .192, .451, .098, .441, .04);
      if (overArch) K.box(p, m.dark, s * (half - .296), y - .067, z + .12, .489, .06, .159);
      else K.box(p, m.dark, x, (.32 + y) / 2, z + .12, .109, y - .32, .15);
    }
  }
  for (const [z,d] of stops) for (const sign of sides) {
    const a = z + sign * (d / 2 + .072);
    sweep(K, p, m.rail, filleted([[-.764,.322,a],[-.764,1.641,a],[-.55,1.896,a],[-.55,2.25,a]], .091),
      { r: .019, segments: 8 });
  }
  if (tail) {
    rounded(K, p, m.dark, .72, 1.274, from + .251, .731, 2.04, .68, .055);
    rounded(K, p, m.dark, 0, .701, from + .131, 2.163, .876, .541, .077);
  }
  if (nose) {
    const z = end - .702;
    rounded(K, p, m.dark, .158, .969, end - .366, 1.68, .164, .244, .064);
    rounded(K, p, m.seat, .638, 1.089, z + .167, .735, .146, .245, .061);
    rounded(K, p, m.fabric, .635, 1.334, z - .606, .54, .909, .143, .065).rotation.x = -.119;
    rounded(K, p, m.fabric, .635, .872, z - .417, .539, .134, .546, .061);
    K.rod(p, m.dark, [.635, .32, z - .469], [.635, .866, z - .469], .106);
    K.rod(p, m.dark, [.635, .777, z + .169], [.635, 1.197, z], .041);
    const column = K.group(p, .635, 1.197, z);
    column.rotation.x = 1.229;
    const wheel = c.steering = K.dynamic(column, 'steeringWheel');
    K.ring(wheel, m.dark, 0, 0, 0, .21, .017, 24, 8).rotation.x = 0;
    K.box(wheel, m.dark, 0, 0, 0, .405, .051, .026);
    K.cyl(wheel, m.seal, 0, 0, 0, .064, .064, 16).rotation.x = pi / 2;
    const rail = compact ? -.698 : -.567;
    sweep(K, p, m.rail, filleted([[rail,.32,z],[rail,1.301,z],[-.22,1.301,z],[-.22,.32,z]], .151),
      { r: .021, segments: 10 });
  }
}

function cabDetails(c, p) {
  const { K, half, m, end, compact, setback } = c;
  for (const s of sides) {
    const x = s * (half + (s < 0 ? .269 : .211)), z = end - (s < 0 ? .167 : .302);
    const bracket = [[s * (half - .101), 2.482, end - .392], [s * (half + .061), 2.556, end - .368],
      [x, 2.542, z], [x, 2.163, z]];
    sweep(K, p, m.seal, filleted(bracket, .082), { r: .033, segments: 10 });
    const mirror = K.group(p, x, 1.982, z);
    mirror.rotation.y = s * (s < 0 ? .657 : .319);
    rounded(K, mirror, m.seal, 0, 0, 0, .231, .472, .135, .062);
    rounded(K, mirror, m.alloy, 0, .057, -.069, .194, .307, .012);
    rounded(K, mirror, m.chrome, 0, -.161, -.068, .189, .092, .015);
    K.egg(mirror, m.amber, 0, .008, .065, .083, .015, .009, 10);
    const a = s * .707, b = s * .46, base = compact ? 1.02 : 1.067;
    const at = (x, y, d) => [x, y, end - setback(1, x, y) + d];
    K.egg(p, m.seal, ...at(a, base, .017), .038, .038, .028);
    sweep(K, p, m.dark, curve([at(a, base, .024), at(s * .587, base + .079, .027),
      at(b, base + .122, .025)], 8), { r: .013, segments: 8 });
    sweep(K, p, m.seal, curve([at(b - .394, base + .135, .018), at(b, base + .121, .018),
      at(b + .394, base + .106, .018)], 10),
      { w: .014, t: .024, segments: 8 });
  }
}

function optics(c, p, s) {
  const { K, m, end, compact, bend, setback } = c;
  const front = s > 0;
  // The smoked lamp surrounds and polished inner reflectors share a sloped
  // outer edge. Each pair of projectors faces slightly outwards.
  for (const side of sides) {
    const at = (x, y, d) => [side * x, y, s * (end - setback(s, x, y) + d)];
    const pod = (mat, inset, offset) => {
      shell(K, p, mat, (u, v) => {
        const h = lerp(inset, 1 - inset, v), t = lerp(inset, 1 - inset, u);
        const x = lerp((compact ? .645 : .727) + (compact ? .047 : .083) * h, compact ? .967 : 1.063, t);
        const y = (compact ? .442 : .49) + (compact ? .034 : -.008) * t +
          (compact ? .147 + .146 * t : .16 + .032 * t) * h + (bend ? .012 : 0);
        return at(x, y, offset + .007 * Math.sin(pi * t));
      }, { nu: 8, nv: 3, thickness: .013 });
    };
    const lens = (x, y, r, mat) => {
      const unit = K.group(p, ...at(x, y, .037));
      unit.rotation.y = (front ? 0 : pi) + side * s * .191;
      K.cyl(unit, m.seal, 0, 0, 0, r + .011, .027, 20).rotation.x = pi / 2;
      K.ring(unit, m.chrome, 0, 0, .015, r + .002, .0055, 20, 6).rotation.x = 0;
      K.egg(unit, mat, 0, 0, .016, r, r, r * .31, 14);
    };
    if (front) {
      pod(m.seal, 0, .016);
      pod(m.alloy, .048, .026);
      if (compact) {
        lens(.743, .544, .057, m.white);
        lens(.889, .551, .049, m.white);
        lens(.889, .671, .043, m.amber);
      } else {
        const y = bend ? .583 : .571;
        lens(.845, y, .054, m.white);
        lens(.971, y, .052, m.chrome);
        lens(1.048, y + .038, .022, m.amber);
      }
      lens(compact ? .826 : .943, .345, .043, m.white);
    } else {
      const x = compact ? .932 : 1.016;
      const light = K.group(p, ...at(x, .795, .008));
      light.rotation.y = -side * .139;
      rounded(K, light, m.seal, 0, 0, 0, .172, .692, .078, .035);
      for (const [y, mat] of [[.233,m.red],[.072,m.amber],[-.093,m.brake],[-.243,m.white]]) {
        rounded(K, light, mat, 0, y, -.046, .132, .133, .034, .014);
        K.egg(light, mat, 0, y, -.064, .052, .051, .011, 12);
      }
    }
    K.egg(p, front ? m.amber : m.red, ...at(.923, 2.695, .017), .071, .024, .021, 12);
  }
}

export function busEnds(c, p, s) {
  const { K, m, compact, bend, belt, eave, face, end, setback, sill } = c;
  const front = s > 0;
  const lower = t => {
    const a = Math.abs(t);
    if (!front) return belt + .021 * a ** 2;
    const drop = compact ? .252 : bend ? .296 : .261;
    return belt - drop * (1 - .146 * a ** 2 - .854 * clamp((a - .73) / .27) ** 2);
  };
  const band = (mat, y0, y1, offset, thickness, nv = 2, t0 = -1, t1 = 1) => {
    return shell(K, p, mat, (u,v) => {
      const t = lerp(t0, t1, u);
      const y = lerp(typeof y0 === 'function' ? y0(t) : y0, typeof y1 === 'function' ? y1(t) : y1, v);
      return face(s, t, y, typeof offset === 'function' ? offset(t, v) : offset);
    }, { nu: Math.max(4, Math.ceil(24 * (t1 - t0))), nv, thickness });
  };
  band(m.paint, sill, lower, 0, .027, 10).name = 'bodyPanel';
  band(m.paint, sill, .465, (t,v) => .0057 + (1 - t * t) * (.0083 + .014 * Math.sin(pi * v)), .019, 6);
  band(m.seal, .455, .468, .017, .007, 1);
  band(m.dark, sill - .005, sill + .042, .024, .018);
  band(m.seal, t => lower(t) - .012, t => lower(t) + .071, .002, .026, 3);
  band(m.glass, t => lower(t) + .059, 2.333, 0, .015, 12).name = front ? 'windscreen' : 'rearGlass';
  band(m.seal, 2.295, eave, .002, .028, 5);
  for (const side of sides) {
    const pillar = (mat, a, b, offset) =>
      band(mat, t => lower(t) - .008, eave, offset, .022, 14, a * side, b * side);
    pillar(m.seal, .795, .921, .008);
    if (front && !compact) pillar(m.roof, .815, .887, .024);
    if (!front) pillar(m.paint, .769, .893, .024);
    if (front) {
      const path = [[.628,.463], [.724,.575], [.873,.774], [1.005,lower(.74)]];
      sweep(K, p, m.seam, curve(path.map(([x,y]) => [side * x, y, end - setback(s,x,y) + .014]), 12),
        { r: .005, segments: 8 });
    }
  }
  if (front) {
    cabDetails(c, p);
    // Thin chrome rim around the central intake.
    band(m.dark, .489, .551, .016, .012, 2, -.355, .355);
    band(m.chrome, .537, .552, .024, .009, 1, -.353, .353);
    K.egg(p, m.alloy, 0, .555, end - .019, .086, .086, .018);
    K.egg(p, m.seal, 0, .555, end - .008, .068, .068, .008);
  } else {
    band(m.seal, .526, .88, .015, .018, 3, -.55, .55);
    for (let i = 0; i < 8; i++) {
      const h = .548 + i * .042;
      band(m.dark, h, h + .013, .029, .016, 1, -.546, .546);
    }
    band(m.brake, 2.579, 2.614, .021, .009, 1, -.189, .189);
  }
  optics(c, p, s);
  c.labels.endPanel(p, s);
}
