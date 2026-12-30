import { emit, plate, shell } from './arch/geometry.js';
import { createSheetAtlas } from './streetscape/atlas.js';
import { strokeCaps, strokeContours } from './streetscape/brush_lettering.js';
import { ellipse, move, rectPath, rgb, stream } from './streetscape/raster.js';

const sides = [-1, 1];
const halfPi = Math.PI / 2;

function ground(sheet, colour) {
  const base = rgb(colour);
  return sheet.each(() => base);
}

// Original jacket designs. A single twelve-triangle volume shows the cover,
// printed spine and cut edges whether shelved, stacked or stood on a ledge.
function editions(atlas) {
  const titles = ['İSTANBUL', 'HALİÇ', 'KARAKÖY', 'MODA', 'BEYOĞLU', 'SURLAR', 'VAPUR', 'GALATA',
    'ADALAR', 'BOĞAZİÇİ', 'KIYILAR', 'BALAT', 'KADIKÖY', 'FENER', 'KÖPRÜ', 'ÜSKÜDAR'];
  const inks = ['#C93228', '#1C6667', '#EBBC47', '#F3E8CB', '#354566', '#A44C38', '#225784', '#DF8342',
    '#8DBFBC', '#273439', '#E0C591', '#FAEFE4', '#672D39', '#D46536', '#48594C', '#F2D460'];
  const paper = '#F4E9D4', black = '#262129';
  const cut = (w, h) => atlas.face(w, h, sheet => {
    ground(sheet, paper);
    const rule = (v, t) => w > h ? rectPath(0, v, w, t) : rectPath(v, 0, t, h);
    for (let i = 1; i < 10; i++) sheet.fill(rule(i * 0.003, 0.0009), '#C9B598');
    for (const v of [0, 0.03]) sheet.fill(rule(v, 0.002), '#756657');
  }, { ppm: 650 });
  const edges = cut(0.16, 0.032), foreEdge = cut(0.032, 0.24);
  const list = titles.map((title, i) => {
    const colour = inks[i], ink = [2, 3, 7, 8, 10, 11, 15].includes(i) ? black : paper;
    const type = strokeCaps(title, { cap: 0.021, width: 0.132, dance: 0, s: 0.16 });
    const cover = atlas.face(0.16, 0.24, sheet => {
      ground(sheet, colour);
      const band = (x, y, w, h, c = ink) => sheet.fill(rectPath(x, y, w, h), c);
      const sun = inks[(i + 3) % inks.length];
      sheet.fill(ellipse(0.08, 0.126, 0.062), sun);
      if (i % 3 === 0) {
        // A ferry in profile, with its cabin windows cut out in the ground colour.
        sheet.fill([[[0.012, 0.143], [0.15, 0.143], [0.126, 0.16], [0.035, 0.16]]], ink);
        band(0.036, 0.121, 0.088, 0.02);
        band(0.07, 0.098, 0.015, 0.02);
        for (let k = 0; k < 7; k++) band(0.041 + k * 0.0115, 0.126, 0.008, 0.008, colour);
      } else if (i % 3 === 1) {
        band(0.057, 0.111, 0.046, 0.077);
        band(0.05, 0.103, 0.06, 0.008);
        sheet.fill([[[0.048, 0.099], [0.08, 0.046], [0.112, 0.099]]], ink);
        for (let k = 0; k < 3; k++) band(0.064 + k * 0.013, 0.119, 0.006, 0.017, colour);
      } else {
        for (let k = 0; k < 6; k++) {
          const y = 0.113 + k * 0.013;
          sheet.line([[0.012, y], [0.056, y - 0.019], [0.107, y], [0.15, y - 0.015]], 0.005, ink);
        }
      }
      band(0.015, 0.201, 0.13, 0.002);
      band(0.061, 0.216, 0.038, 0.006);
      sheet.fill(strokeContours(type, (0.16 - type.width) / 2, 0.038), ink);
    }, { ppm: 650 });
    const spine = atlas.face(0.032, 0.24, sheet => {
      ground(sheet, colour);
      sheet.fill(move(strokeContours(type), 0.009, 0.042, 0.76, halfPi), ink);
      sheet.fill(rectPath(0.003, 0.02, 0.026, 0.004), ink);
      sheet.fill(rectPath(0.01, 0.202, 0.012, 0.014), ink);
      sheet.fill(rectPath(0, 0.231, 0.032, 0.009), inks[(i + 5) % inks.length]);
    }, { ppm: 650 });
    return { colour, faces: { nx: spine, px: foreEdge, py: edges, ny: edges, pz: cover } };
  });
  // The scarlet shelves carry books wrapped in kraft paper, tied with a sprig.
  const parcel = atlas.face(0.16, 0.24, sheet => {
    ground(sheet, '#D3A567');
    sheet.fill(rectPath(0, 0, 0.045, 0.059), '#A3432E');
    for (const y of [0.111, 0.12]) sheet.line([[0, y], [0.16, 0.115]], 0.003, '#735136');
    sheet.line([[0.042, 0.2], [0.115, 0.054]], 0.003, '#49462B');
    for (const x of [0.063, 0.096]) sheet.line(ellipse(x, 0.114, 0.016, 0.013)[0], 0.003, '#795129');
    for (let i = 0; i < 6; i++) sheet.fill(ellipse(0.101 + i * 0.004, 0.07 - i * 0.007, 0.008), '#9C3224');
  }, { ppm: 500 });
  return { list, parcel: { colour: '#C6925F', faces: { pz: parcel } } };
}

function stock(atlas) {
  const { list, parcel } = editions(atlas);
  const random = stream(732);
  function book(g, title, x, y, z, w, h, t) {
    const volume = atlas.box(g, title.colour, x, y, z, w, h, t, title);
    volume.name = 'book';
    return volume;
  }
  function row(g, x, y, width) {
    let left = x - width / 2, remaining = 0, title, height, thickness;
    while (left < x + width / 2) {
      if (remaining-- <= 0) {
        remaining = random() < 0.35 ? Math.floor(random.range(2, 8)) : 0;
        title = random.pick(list);
        height = random.range(0.192, 0.275);
        thickness = random.range(0.018, 0.046);
      }
      if (left + thickness > x + width / 2) break;
      const w = height * 0.69;
      const z = 0.278 - w / 2 + random.range(-0.019, 0.009);
      book(g, title, left + thickness / 2, y + height / 2, z, w, height, thickness).rotation.y = halfPi;
      left += thickness + 0.0015;
    }
  }
  function stack(g, x, y, z, count, yaw = 0) {
    const title = random.pick(list), w = random.range(0.147, 0.196), t = random.range(0.015, 0.033);
    for (let i = 0; i < count; i++) {
      const b = book(g, title, x + random.range(-0.004, 0.004), y + (i + 0.5) * t, z, w, w * 1.42, t);
      b.rotation.set(-halfPi, yaw + random.range(-0.035, 0.035), 0, 'YXZ');
    }
  }
  function display(g, x, y, z, wrapped, yaw = 0) {
    const tilt = -0.24, h = 0.258, t = 0.032;
    const centre = y + (h * Math.cos(tilt) - t * Math.sin(tilt)) / 2;
    book(g, wrapped ? parcel : list[0], x, centre, z, 0.184, h, t).rotation.set(tilt, yaw, 0, 'YXZ');
  }
  return { row, stack, display, random };
}

function plaque(atlas, g, text, x, y, z, width, height) {
  const dark = '#252122';
  const face = atlas.face(width, height, sheet => {
    const line = strokeCaps(text, { cap: height * 0.43, width: width * 0.9, dance: 0 });
    ground(sheet, dark).fill(strokeContours(line, (width - line.width) / 2, height * 0.72), '#FDE9C5');
  }, { ppm: 320 });
  atlas.box(g, dark, x, y, z, width, height, 0.012, { faces: { pz: face } });
}

function cases({ K, m, books, atlas }, g, start, end, count, red = false) {
  const timber = red ? m.red : K.m.ebony, pitch = (end - start) / count;
  K.boxOn(g, timber, (start + end) / 2, 0, 0.015, end - start, 2.44, 0.03);
  K.boxOn(g, timber, (start + end) / 2, 0, 0.157, end - start, 0.13, 0.254);
  for (let i = 0; i <= count; i++) {
    const x = start + i * pitch;
    K.boxOn(g, timber, x, 0, 0.176, 0.036, 2.44, 0.308);
    if (i === count) break;
    const cx = x + pitch / 2;
    for (let j = 0; j <= 7; j++) {
      const y = 0.16 + j * 0.325;
      K.box(g, timber, cx, y - 0.015, 0.178, pitch - 0.036, 0.03, 0.304);
      if (j === 7) break;
      if (red) {
        K.box(g, m.red, cx, y + 0.013, 0.316, pitch - 0.036, 0.026, 0.024);
        K.box(g, m.red, cx, y + 0.076, 0.212, pitch - 0.045, 0.152, 0.034);
        for (let k = -1; k <= 1; k++) books.display(g, cx + k * pitch * 0.29, y, 0.25, true);
      } else books.row(g, cx, y, pitch - 0.065);
    }
    if (!red) {
      const label = ['İBB YAYINLARI', 'YENİ ÇIKANLAR', 'ÇOK SATANLAR', 'EDEBİYAT'][i % 4];
      plaque(atlas, g, label, cx, 2.39, 0.337, pitch - 0.05, 0.09);
    }
  }
}

function shopWalls(c, shop) {
  const { K, m, books, atlas } = c;
  const rear = K.anchor(shop, 'partition', 0, 0, 56.07);
  K.box(rear, m.wood, 0, 2.75, 0, 2.6, 0.5, 0.14);
  plaque(atlas, rear, 'İSTANBUL KİTAPÇISI', 0, 2.664, 0.077, 2.46, 0.235);
  for (const s of sides) {
    K.box(rear, m.wood, s * 4.4, 1.5, 0, 6.2, 3, 0.14);
    const wall = K.group(rear, s * 4.4, 0, 0.07);
    cases(c, wall, -1.93, 1.93, 4);
    cases(c, wall, -2.97, -1.978, 1, true);
    cases(c, wall, 1.978, 2.97, 1, true);

    // Local +Z faces the shop on both sides. Keep the shell's round reveals
    // exposed, with a low sill and three copies of the featured edition.
    const side = K.anchor(shop, 'windowCases', 7.48 * s, 0, 61.225);
    side.rotation.y = -s * halfPi;
    for (const mid of [-3.85, 0, 3.85]) cases(c, side, mid - 0.825, mid + 0.825, 2);
    for (const x of [-1.925, 1.925]) {
      const hole = ellipse(0, 1.53, 0.996, 0.996, 64);
      const lining = plate(rectPath(-1.08, 0.34, 2.16, 2.22)[0], 0.035, 0.024, hole);
      emit(K, side, K.m.ebony, lining, { name: 'windowLining', x });
      K.boxOn(side, K.m.ebony, x, 0, 0.177, 2.16, 0.36, 0.354);
      for (const d of sides) K.box(side, m.red, x + d * 0.54, 0.187, 0.359, 1.073, 0.292, 0.019);
      for (let j = -1; j <= 1; j++) {
        const lift = j ? 0 : 0.028;
        if (lift) K.boxOn(side, m.wood, x, 0.36, 0.184, 0.215, lift, 0.207);
        K.boxOn(side, K.m.ebony, x + j * 0.484, 0.36 + lift, 0.143, 0.105, 0.136, 0.04);
        books.display(side, x + j * 0.484, 0.36 + lift, 0.18, false, -j * 0.18);
      }
    }
  }
}

function islands({ K, m, books }, shop) {
  for (const s of sides) {
    const island = K.anchor(shop, 'newEditions', s * 2.19, 0, 61.2);
    K.boxOn(island, K.m.ebony, 0, 0, 0, 1.23, 0.096, 6.06);
    K.boxOn(island, K.m.mahogany, 0, 0.096, 0, 1.338, 0.674, 6.2);
    for (const d of sides) {
      for (let j = -5; j <= 5; j++) {
        K.box(island, m.wood, d * 0.682, 0.433, j * 0.563, 0.028, 0.667, 0.557);
      }
      for (let j = -1; j <= 1; j++)
        K.box(island, m.wood, j * 0.461, 0.433, d * 3.114, 0.456, 0.667, 0.03);
    }
    K.roundedSlab(island, m.wood, 0, 0.77, 0, 1.454, 0.051, 6.32, 0.028);
    for (let i = 0; i < 6; i++) for (let j = -9; j <= 9; j++) {
      const copies = Math.floor(books.random.range(1, 6));
      books.stack(island, (i - 2.5) * 0.231, 0.821, j * 0.327, copies, j < 0 ? Math.PI : 0);
    }

    const rack = K.anchor(shop, 'lowShelves', s * 5.06, 0, 61.2);
    for (const d of sides) for (const z of [-2.33, 0, 2.33])
      K.boxOn(rack, m.black, d * 0.411, 0, z, 0.029, 0.851, 0.031);
    for (const y of [0.125, 0.489, 0.853]) {
      K.box(rack, m.black, 0, y - 0.025, 0, 0.82, 0.027, 4.708);
      K.box(rack, m.wood, 0, y - 0.009, 0, 0.791, 0.018, 4.696);
      for (let i = -1; i <= 1; i++) for (let j = 0; j < 14; j++)
        books.stack(rack, 0.242 * i, y, (j - 6.5) * 0.326, Math.floor(books.random.range(2, 6)));
    }
  }
}

function ceiling({ K, m }, shop) {
  const ceiling = K.anchor(shop, 'waveCeiling');
  // Profile runs across the room. Shadow gaps separate successive bays.
  for (let i = 0; i < 5; i++) {
    const face = (h, start = 0, depth = 1.89) => (u, v) => {
      const x = (u - 0.5) * 14.76;
      return [x, h + 0.138 * Math.cos(x * Math.PI / 3), 56.23 + i * 1.982 + start + v * depth];
    };
    emit(K, ceiling, m.white, shell(72, 1, face(2.78), face(2.845)), { name: 'acousticRaft' });
    if (i < 4) {
      const seam = h => face(h, 1.887, 0.098);
      emit(K, ceiling, m.black, shell(72, 1, seam(2.81), seam(2.83)), { name: 'ceilingReveal' });
    }
  }
  for (const s of sides) {
    for (const x of [s * 1.56, s * 5.15]) {
      K.box(ceiling, m.white, x, 2.616, 61.18, 0.045, 0.043, 9.26);
      for (let j = -3; j <= 3; j++) {
        const z = 61.18 + j * 1.409;
        K.cyl(ceiling, m.white, x, 2.75, z, 0.009, 0.49, 6);
        const lamp = K.group(ceiling, x, 2.524, z);
        lamp.rotation.z = s * (j % 2 ? 0.56 : -0.41);
        K.cyl(lamp, m.white, 0, 0, 0, 0.074, 0.134, 12);
        K.cyl(lamp, m.lit, 0, -0.068, 0, 0.059, 0.005, 12);
      }
    }
    for (const z of [58.64, 61.2, 63.76]) {
      for (const d of sides) K.cyl(ceiling, m.black, 2.19 * s + d * 0.75, 2.728, z, 0.0045, 0.54, 5);
      K.box(ceiling, m.white, s * 2.19, 2.451, z, 1.96, 0.061, 0.107);
      K.box(ceiling, m.lit, s * 2.19, 2.417, z, 1.91, 0.008, 0.086);
    }
  }
}

function frontage({ K, m }, shop) {
  const wall = K.anchor(shop, 'terraceFront', 0, 0, 66.2);
  const start = 1.333, pitch = (7.487 - start) / 5;
  K.box(wall, m.bronze, 0, 2.958, 0, 15.02, 0.084, 0.134);
  K.box(wall, m.bronze, 0, 2.443, 0, 15.02, 0.078, 0.148);
  K.box(wall, m.glass, 0, 2.699, 0, 2.6, 0.434, 0.022);
  K.box(wall, m.bronze, 0, 2.39, -0.097, 5.6, 0.095, 0.117);
  for (const s of sides) {
    for (let j = 0; j <= 5; j++) {
      const post = start + pitch * j;
      K.boxOn(wall, m.bronze, s * post, 0, 0, 0.066, 2.916, 0.117);
      if (j === 5) break;
      const x = s * (post + pitch / 2);
      K.boxOn(wall, m.bronze, x, 0, 0, pitch - 0.066, 0.09, 0.124);
      K.boxOn(wall, m.glass, x, 0.09, 0, pitch - 0.066, 2.314, 0.022);
      K.boxOn(wall, m.glass, x, 2.482, 0, pitch - 0.066, 0.434, 0.022);
    }
    // Sliding leaves parked on the shop side, with no threshold across the route.
    const door = K.anchor(wall, 'slidingLeaf', s * 1.989, 0, -0.113);
    K.boxOn(door, m.glass, 0, 0.108, 0, 1.225, 2.189, 0.018);
    for (const d of sides) {
      K.boxOn(door, m.bronze, d * 0.641, 0.014, 0, 0.057, 2.334, 0.061);
      const x = -s * 0.532;
      K.cyl(door, m.steel, x, 1.054, 0.069 * d, 0.014, 0.648, 9);
      for (const y of [0.811, 1.297]) K.rod(door, m.steel, [x, y, 0], [x, y, 0.069 * d], 0.011, 7);
    }
    K.boxOn(door, m.bronze, 0, 0.014, 0, 1.225, 0.094, 0.061);
    K.boxOn(door, m.bronze, 0, 2.297, 0, 1.225, 0.051, 0.061);
  }
}

function balustrade({ K, m }, terrace) {
  const edge = 7.8, front = 72.026, rear = 66.256;
  function run(x, z, width, yaw) {
    const rail = K.anchor(terrace, 'glassRail', x, 0, z);
    rail.rotation.y = yaw;
    const count = Math.ceil(width / 1.34), pitch = width / count;
    K.boxOn(rail, m.bronze, 0, 0, 0, width, 0.103, 0.098);
    K.boxOn(rail, m.steel, 0, 0.103, 0, width, 0.018, 0.084);
    K.box(rail, m.steel, 0, 1.103, 0, width, 0.043, 0.058);
    for (let j = 0; j < count; j++) {
      const cx = (j + 0.5) * pitch - width / 2;
      K.boxOn(rail, m.glass, cx, 0.121, 0, pitch - 0.012, 0.961, 0.023);
      K.boxOn(rail, m.edge, cx + pitch / 2 - 0.007, 0.121, 0, 0.004, 0.961, 0.024);
    }
  }
  run(0, front, edge * 2 + 0.058, 0);
  for (const s of sides) {
    run(s * edge, (front + rear) / 2, front - rear - 0.058, halfPi);
    run(s * (edge + 7.48) / 2, rear, edge - 7.48 + 0.058, 0);
  }
}

function chair({ K, m }, table, angle, distance) {
  const seat = K.anchor(table, 'terraceChair', -Math.sin(angle) * distance, 0, -Math.cos(angle) * distance);
  seat.rotation.y = angle;
  K.roundedSlab(seat, m.black, 0, 0.399, 0, 0.449, 0.023, 0.433, 0.061);
  K.roundedSlab(seat, m.cushion, 0, 0.422, 0, 0.439, 0.043, 0.421, 0.055);
  for (const s of sides) {
    const x = s * 0.226;
    for (const z of [-0.227, 0.215]) K.cylOn(seat, m.black, x, 0, z, 0.015, 0.017, 7);
    K.rod(seat, m.black, [x, 0.003, -0.227], [x, 0.442, -0.164], 0.013, 7);
    K.pipe(seat, m.black, [[x, 0.003, 0.215], [x, 0.416, 0.177], [x, 0.603, 0.149],
      [x, 0.642, 0.118], [x, 0.642, -0.127], [x, 0.621, -0.191]], 0.012, 6, false, 11);
    K.rod(seat, m.black, [x, 0.411, -0.164], [x, 0.815, -0.216], 0.012, 7);
  }
  // The fabric cups the sitter between the two bent rails.
  const back = offset => (u, v) => {
    const bow = 4 * u * (1 - u);
    return [0.452 * (u - 0.5), 0.484 + 0.328 * v + 0.012 * bow, -0.174 - 0.042 * v - 0.05 * bow + offset];
  };
  emit(K, seat, m.mesh, shell(8, 1, back(-0.002), back(0.002)), { name: 'wovenBack' });
  for (const v of [0, 1]) {
    const curve = Array.from({ length: 5 }, (_, j) => back(0)(j / 4, v));
    K.pipe(seat, m.black, curve, 0.011, 6, false, 6);
  }
}

// A static, low-resolution version of the tea glass profile in drinkware.js.
function tea({ K, m }, table, x, z) {
  const g = K.anchor(table, 'teaGlass', x, 0.76, z);
  K.lathe(g, m.white, [[0, 0], [0.038, 0], [0.064, 0.011], [0.064, 0.015],
    [0.036, 0.005], [0, 0.005]], 0, 0, 0, 16);
  K.lathe(g, m.glass, [[0, 0], [0.024, 0], [0.028, 0.022], [0.0215, 0.057], [0.03, 0.09],
    [0.028, 0.09], [0.0195, 0.057], [0.026, 0.022], [0.023, 0.008], [0, 0.008]], 0, 0.005, 0, 14);
  K.lathe(g, m.tea, [[0, 0.008], [0.023, 0.008], [0.026, 0.022], [0.0195, 0.057],
    [0.0236, 0.073], [0, 0.073]], 0, 0.005, 0, 14);
  K.rod(g, m.steel, [-0.044, 0.016, -0.039], [-0.044, 0.016, 0.064], 0.0028, 6);
  K.egg(g, m.steel, -0.044, 0.016, -0.039, 0.009, 0.002, 0.015, 8);
}

function cafe(c, terrace) {
  const { K, m, books } = c;
  const random = stream(283);
  for (const s of sides) {
    for (const [x, z, count] of [[2.29, 67.72, 3], [4.48, 67.57, 2], [6.61, 67.73, 3],
      [2.64, 70.46, 2], [5.87, 70.39, 2]]) {
      const table = K.anchor(terrace, 'cafeTable', x * s, 0, z);
      table.rotation.y = random.range(-0.19, 0.19);
      K.cylOn(table, m.black, 0, 0, 0, 0.256, 0.021, 22, 0.245);
      K.cylOn(table, m.black, 0, 0.021, 0, 0.078, 0.054, 14, 0.043);
      K.cylOn(table, m.black, 0, 0.075, 0, 0.042, 0.62, 14);
      K.cylOn(table, m.black, 0, 0.695, 0, 0.148, 0.024, 16);
      K.cylOn(table, K.m.ebony, 0, 0.719, 0, 0.392, 0.033, 32);
      K.cylOn(table, m.top, 0, 0.752, 0, 0.39, 0.008, 32);
      const angles = count === 3 ? [0, 2.12, -2.12] : [-halfPi, halfPi];
      for (const angle of angles) chair(c, table, angle + random.range(-0.113, 0.113), random.range(0.61, 0.72));
      if (random() < 0.34) books.stack(table, 0.098, 0.76, -0.107, 1, random.range(-1, 1));
      if (count === 3 || z > 70) tea(c, table, -0.183, 0.087);
    }
  }
}

function finishes(K) {
  const paint = (name, colour, roughness = 0.48, metalness = 0.04, extra) =>
    K.mat(colour, roughness, metalness, { name: 'bookshop.' + name, ...extra });
  // One repeat per 7 mm. Mips retain the average weave density at a distance.
  const T = K.T, thread = new Uint8Array(8 * 8 * 4);
  for (let i = 0; i < 64; i++) thread.fill(i % 8 < 2 || i < 16 ? 255 : 0, 4 * i, 4 * i + 4);
  const weave = new T.DataTexture(thread, 8, 8);
  weave.repeat.set(144, 144);
  Object.assign(weave, { wrapS: T.RepeatWrapping, wrapT: T.RepeatWrapping,
    minFilter: T.LinearMipmapLinearFilter, magFilter: T.LinearFilter, generateMipmaps: true, needsUpdate: true });
  return {
    mesh: paint('weave', '#17191A', 0.63, 0.14, { transparent: true, alphaMap: weave, depthWrite: false, unique: true }),
    wood: paint('wood', '#FFB976', 0.44, 0.01, { map: K.m.pine.map }),
    bronze: paint('bronze', '#443830', 0.33, 0.57),
    steel: paint('steel', '#A2A19B', 0.32, 0.68),
    red: paint('lacquer', '#BC1823', 0.36),
    black: paint('enamel', '#1E2023', 0.4, 0.37),
    white: paint('ivory', '#F6F2E8', 0.72),
    lit: paint('diffuser', '#FFF4DC', 0.45, 0, { emissive: '#FFDE9C', emissiveIntensity: 0.76 }),
    glass: paint('glass', '#AADADA', 0.16, 0.19, { transparent: true, opacity: 0.127, depthWrite: false }),
    edge: paint('glassEdge', '#528077', 0.28, 0.2, { transparent: true, opacity: 0.49, depthWrite: false }),
    cushion: paint('canvas', '#C6AC91', 0.88),
    top: paint('laminate', '#A6907B', 0.36),
    tea: paint('tea', '#8F3518', 0.16, 0),
  };
}

/** Upper floor in terminal coordinates. The parent supplies the deck, columns and shell. */
export function buildKarakoyBookshop(K, upper) {
  const root = K.anchor(upper, 'KarakoyBookshop');
  const shop = K.anchor(root, 'bookshop');
  const terrace = K.anchor(root, 'readingTerrace');
  const atlas = createSheetAtlas(K, { width: 1024 });
  const c = { K, atlas, m: finishes(K), books: stock(atlas) };
  shopWalls(c, shop);
  islands(c, shop);
  ceiling(c, shop);
  frontage(c, shop);
  balustrade(c, terrace);
  cafe(c, terrace);
  atlas.finish();
  K.applyShadowDefaults(root);
  K.bakeStaticGroup(shop);
  K.bakeStaticGroup(terrace);
  return root;
}
