/**
 * Tables and desks made to pair with the seating catalog, from a floor table to a standing desk.
 * The main user edge is local +Z. `pairSeating` sets any seat at them with its knees clear.
 */

import { curve, mirrored } from './forms.js';
import { finishTable, startPiece, tableRest, timber, tubeFill } from './kit.js';

const PI = Math.PI;
const SIDES = [-1, 1];
const ROWS = {};
const mix = (a, b, u) => a + (b - a) * u;
const bump = (u, at, width) => Math.exp(-(((u - at) / width) ** 2));

const table = (id, row) => { ROWS[id] = { id: `table.${id}`, family: 'table', ...row }; return ROWS[id]; };

const KANG = table('kang', {
  form: 'low', label: 'Kang floor table', factory: 'createKangTable', eraStart: 1600, eraEnd: null, culture: ['chinese'], style: 'ming',
  status: 'original', dims: { w: 0.972, d: 0.692, h: 0.29, basis: 'rec', src: 'CMA1964228' }, materials: ['teak'],
  mass: { value: 19, lo: 12.5, hi: 29, basis: 'calc', src: 'DESIGN' }, src: ['CMA1964228'], body: timber('teak'),
  note: 'The recorded rosewood is not in the registry and is weighed as teak. Pairs with legless seats and platforms.',
});

/** Framed top on a drawn-in waist, cusped apron and short legs that turn in at the hoof. */
export function createKangTable(K, parent, opts = {}) {
  const p = startPiece(K, parent, 'KangTable', KANG, opts, { wood: 'mahogany' });
  const { wood } = p;
  p.slab('top', wood, 0, 0.268, 0, 0.972, 0.022, 0.692, 0.012);
  p.rbox('waist', wood, 0, 0.26, 0, 0.876, 0.02, 0.596, { radius: 0.003 });
  const apron = (w) => mirrored([[0.012, 0.242], [w * 0.16, 0.24], [w * 0.24, 0.246], [w * 0.31, 0.236], [w * 0.4, 0.23], [w * 0.46, 0.2], [w * 0.5, 0.17], [w * 0.5, 0.257]]);
  for (const sz of SIDES) p.board('apron', wood, apron(0.82), sz * 0.305, 0.022, [], 0.004);
  for (const sx of SIDES) {
    const g = p.fixedGroup('apronFrame', sx * 0.445, 0, 0);
    g.rotation.y = PI / 2;
    p.on(g).board('apron', wood, apron(0.54), 0, 0.022, [], 0.004);
    for (const sz of SIDES) {
      p.level('leg', wood, curve([[sx * 0.432, 0.257, sz * 0.292], [sx * 0.446, 0.2, sz * 0.306], [sx * 0.442, 0.11, sz * 0.302], [sx * 0.43, 0.045, sz * 0.29], [sx * 0.414, 0, sz * 0.274]], 16), {
        w: [0.056, 0.054, 0.042, 0.038, 0.052], t: [0.056, 0.054, 0.042, 0.038, 0.052], corner: 0.45, segments: 18,
      });
    }
  }
  const [hx, hz] = [0.486, 0.346];
  return finishTable(p, opts, {
    top: { y: 0.29, under: 0.23, rect: { minX: -hx, maxX: hx, minZ: -hz, maxZ: hz } }, edges: { maxZ: 'user_edge', minZ: 'user_edge', minX: 'free', maxX: 'free' },
    rest: [tableRest(0.8, 0.29, hz), tableRest(0.8, 0.29, hz, PI)],
  });
}

const GUIMARD = table('art_nouveau_desk', {
  form: 'desk', label: 'Art Nouveau desk', factory: 'createArtNouveauDesk', eraStart: 1895, eraEnd: 1910, culture: ['french'], style: 'art_nouveau',
  status: 'original', dims: { w: 2.565, d: 1.213, h: 0.73, basis: 'rec', src: 'MOMA3261' }, materials: ['ashWood'],
  mass: { value: 118, lo: 77, hi: 177, basis: 'calc', src: 'DESIGN' }, src: ['MOMA3261'], body: timber('ashWood', { bank: { fill: 0.22 }, pull: { material: 'bronze' } }),
  note: 'The recorded olive wood is not in the registry; both timbers are weighed as ash.',
});

/** Asymmetric top sweeping round the sitter, on drawer banks and legs that grow like stems. */
export function createArtNouveauDesk(K, parent, opts = {}) {
  const p = startPiece(K, parent, 'ArtNouveauDesk', GUIMARD, opts, { wood: 'oak' });
  const { wood } = p;
  // Plan in (x, z): a wing reaches forward on the right, the left end stays shallow.
  const plan = curve([
    [-1.255, 0, -0.05], [-1.2, 0, 0.17], [-0.95, 0, 0.245], [-0.55, 0, 0.17], [-0.1, 0, 0.13], [0.35, 0, 0.2], [0.68, 0, 0.42], [0.9, 0, 0.59],
    [1.13, 0, 0.58], [1.27, 0, 0.36], [1.25, 0, -0.05], [1.12, 0, -0.44], [0.7, 0, -0.585], [0.1, 0, -0.56], [-0.5, 0, -0.52], [-1.0, 0, -0.44], [-1.22, 0, -0.28],
  ], 120, true).map(([x, , z]) => [x, z]);
  p.plan('top', wood, plan, 0.7, 0.73);
  p.plan('lip', wood, plan.map(([x, z]) => [x * 0.985, z * 0.97]), 0.682, 0.701);
  // Drawer banks with bowed faces.
  const bank = (x, z, w, d, yaw, rows) => {
    const g = p.fixedGroup('bankFrame', x, 0, z);
    g.rotation.y = yaw;
    const at = p.on(g);
    at.cushion('bank', wood, [0, 0.19, 0], [w, 0.495, d], { radius: 0.028, crown: 0, bend: ([a, b, c]) => [a * (1 - 0.1 * ((b - 0.44) / 0.25) ** 2 * (b < 0.44 ? 1 : 0)), b, c + 0.03 * (c > 0 ? 1 - (2 * a / w) ** 2 : 0)] });
    for (let i = 0; i < rows; i++) {
      const y = 0.235 + ((i + 0.5) * 0.43) / rows;
      const h = 0.43 / rows - 0.018;
      at.shell('drawer', wood, (u, v) => { const s = 2 * u - 1; return [s * (w * 0.43), y + (v - 0.5) * h, d / 2 + 0.006 + 0.03 * (1 - (s * 0.86) ** 2)]; }, { nu: 14, nv: 2, thickness: 0.012 });
      at.sweep('pull', p.m.bronzeDark, curve([[-0.055, y + 0.006, d / 2 + 0.042], [-0.025, y - 0.012, d / 2 + 0.058], [0.025, y - 0.006, d / 2 + 0.058], [0.055, y + 0.014, d / 2 + 0.042]], 12), { r: (u) => 0.0035 + 0.0035 * bump(u, 0.5, 0.3), segments: 10 });
    }
  };
  bank(-0.88, -0.12, 0.46, 0.56, 0, 3);
  bank(0.88, 0.02, 0.44, 0.7, -0.2, 3);
  // Stems: each foot rises, leans and melts into the underside.
  const stems = [
    [[-1.13, 0, 0.13], [-1.1, 0.2, 0.09], [-1.09, 0.45, 0.1], [-1.13, 0.69, 0.13]], [[-0.64, 0, 0.16], [-0.67, 0.2, 0.11], [-0.67, 0.45, 0.1], [-0.6, 0.69, 0.13]],
    [[-1.12, 0, -0.38], [-1.09, 0.25, -0.35], [-1.13, 0.69, -0.34]], [[-0.64, 0, -0.42], [-0.66, 0.25, -0.38], [-0.58, 0.69, -0.42]],
    [[1.17, 0, 0.46], [1.12, 0.2, 0.41], [1.11, 0.45, 0.4], [1.14, 0.69, 0.42]], [[0.72, 0, 0.41], [0.7, 0.2, 0.37], [0.69, 0.45, 0.36], [0.63, 0.69, 0.35]],
    [[1.12, 0, -0.42], [1.07, 0.25, -0.37], [1.1, 0.69, -0.36]], [[0.64, 0, -0.47], [0.67, 0.25, -0.41], [0.56, 0.69, -0.47]],
  ];
  for (const path of stems) p.level('leg', wood, curve(path, 20), { w: (u) => 0.058 - 0.026 * Math.sin(PI * Math.min(1, u * 1.15)) + 0.05 * Math.max(0, u - 0.8), t: (u) => 0.058 - 0.026 * Math.sin(PI * Math.min(1, u * 1.15)) + 0.05 * Math.max(0, u - 0.8), corner: 0.85, segments: 16 });
  // Whiplash stretcher ties the banks behind the knees.
  p.sweep('stretcher', wood, curve([[-0.67, 0.3, -0.36], [-0.4, 0.2, -0.4], [0, 0.26, -0.42], [0.4, 0.44, -0.41], [0.66, 0.36, -0.38]], 30), { w: (u) => 0.024 + 0.016 * Math.abs(2 * u - 1), t: 0.03, corner: 0.8, segments: 14 });
  p.sweep('stretcher', wood, curve([[-0.64, 0.6, -0.4], [-0.2, 0.655, -0.47], [0.3, 0.655, -0.48], [0.6, 0.62, -0.42]], 24), { w: 0.02, t: 0.05, corner: 0.5 });
  return finishTable(p, opts, {
    kind: 'desk', type: 'desk', top: { y: 0.73, under: 0.682, rect: { minX: -0.6, maxX: 0.56, minZ: -0.5, maxZ: 0.13 } }, edges: { maxZ: 'user_edge', minZ: 'free', minX: 'open_side', maxX: 'open_side' },
    rest: [tableRest(1, 0.73, 0.13)], info: { kneeWidth: 1.25 },
  });
}

const ROUND = table('danish_round', {
  form: 'dining', label: 'Round dining table on steel legs', factory: 'createRoundTable', eraStart: 1952, eraEnd: null, culture: ['danish'], style: 'mid_century',
  status: 'original', dims: { w: 1.206, d: 1.206, h: 0.705, basis: 'rec', src: 'MOMA2520' }, materials: ['beech', 'steel'],
  mass: { value: 24, lo: 15.5, hi: 36, basis: 'calc', src: 'DESIGN' }, src: ['MOMA2520'],
  body: timber('beech', { leg: { material: 'steel', fill: tubeFill(0.026, 0.0015) }, brace: { material: 'steel', fill: 0.4 }, foot: { material: 'rubber' } }),
});

/** Thin disc on four slender tubes that lean out from a cross beneath it. */
export function createRoundTable(K, parent, opts = {}) {
  const p = startPiece(K, parent, 'RoundTable', ROUND, opts, { wood: 'oak', metal: 'chrome' });
  const disc = (r) => Array.from({ length: 72 }, (_, i) => [r * Math.cos((i / 72) * 2 * PI), r * Math.sin((i / 72) * 2 * PI)]);
  p.plan('top', p.wood, disc(0.603), 0.689, 0.705);
  p.lathe('top', p.wood, [[0, 0.681], [0.578, 0.681], [0.601, 0.69], [0, 0.69]], 0, 0, 0, 72);
  for (let i = 0; i < 4; i++) {
    const a = PI / 4 + (i * PI) / 2;
    const [c, s] = [Math.cos(a), Math.sin(a)];
    p.sweep('leg', p.metal, [[0.49 * c, 0.008, 0.49 * s], [0.4 * c, 0.675, 0.4 * s]], { r: (u) => mix(0.0095, 0.013, u), segments: 16 });
    p.cylOn('foot', p.m.rubber, 0.491 * c, 0, 0.491 * s, 0.0135, 0.014, 14);
    p.sweep('brace', p.metal, [[0.05 * c, 0.674, 0.05 * s], [0.405 * c, 0.674, 0.405 * s]], { w: 0.03, t: 0.013, corner: 0.4 });
  }
  p.cylOn('brace', p.metal, 0, 0.667, 0, 0.065, 0.014, 24);
  return finishTable(p, opts, {
    top: { y: 0.705, under: 0.681, circle: { radius: 0.603 } }, info: { round: true },
    rest: [0, 1, 2, 3].map((i) => tableRest(0.5, 0.705, 0.6, (i * PI) / 2)),
  });
}

const ACCESS = table('accessible', {
  form: 'dining', label: 'Accessible dining or work table', factory: 'createAccessibleTable', eraStart: 1991, eraEnd: null, culture: ['american'], style: 'universal',
  status: 'reconstruction', dims: { w: 1.4, d: 0.8, h: 0.76, basis: 'calc', src: 'DESIGN', range: { w: [0.9, 1.9], d: [0.7, 1], h: [0.71, 0.8] } }, materials: ['birch', 'steel', 'rubber'],
  mass: { value: 44, lo: 29, hi: 66, basis: 'calc', src: 'DESIGN' }, src: ['ADA2010', 'DESIGN'],
  body: timber('birch', { column: { material: 'steel', fill: 0.14 }, foot: { material: 'steel', fill: 0.2 }, beam: { material: 'steel', fill: 0.18 }, glide: { material: 'rubber' } }),
  note: 'The standard asks for a surface between 0.710 and 0.865 m with knee room beneath; the family band stops at 0.80 m.',
});

/** Plain slab on two set-back T legs, clear underneath from end to end. */
export function createAccessibleTable(K, parent, opts = {}) {
  const p = startPiece(K, parent, 'AccessibleTable', ACCESS, opts, { wood: 'oak', metal: 'castIron' });
  p.slab('top', p.wood, 0, 0.732, 0, 1.4, 0.028, 0.8, 0.05);
  for (const sx of SIDES) {
    p.sweep('foot', p.metal, [[sx * 0.56, 0.028, -0.36], [sx * 0.56, 0.028, 0.36]], { w: 0.07, t: 0.036, corner: 0.6, cap: 0.016 });
    for (const z of [-0.33, 0.33]) p.cylOn('glide', p.m.rubber, sx * 0.56, 0, z, 0.018, 0.012, 14);
    p.rbox('column', p.metal, sx * 0.56, 0.38, -0.1, 0.07, 0.68, 0.11, { radius: 0.018 });
    p.sweep('beam', p.metal, [[sx * 0.56, 0.718, -0.34], [sx * 0.56, 0.718, 0.3]], { w: 0.06, t: 0.028, corner: 0.4, cap: 0.008 });
  }
  p.rbox('beam', p.metal, 0, 0.66, -0.14, 1.06, 0.06, 0.03, { radius: 0.008 });
  return finishTable(p, opts, {
    top: { y: 0.76, under: 0.704, rect: { minX: -0.7, maxX: 0.7, minZ: -0.4, maxZ: 0.4 } }, edges: { maxZ: 'user_edge', minZ: 'free', minX: 'free', maxX: 'free' },
    rest: [tableRest(1.05, 0.76, 0.4)], info: { kneeWidth: 1.05 },
  });
}

// Seated counters of the planning guideline: height, knee depth and mass by tier. A foot rail
// belongs to the two tiers whose stools leave the feet off the floor.
const TIERS = Object.freeze({
  30: { top: 0.762, knee: 0.457, kg: 96, rail: false },
  36: { top: 0.914, knee: 0.381, kg: 105, rail: true },
  42: { top: 1.067, knee: 0.305, kg: 109, rail: true },
});
const DINER = 0.61;
const DINERS = 3;
const GABLE = 0.05;
const CARCASS = 0.36;
const COUNTERS = Object.fromEntries(Object.entries(TIERS).map(([tier, { top, knee, kg }]) => [tier, table(`counter_${tier}`, {
  form: 'bench', label: `Seated counter, ${tier} in`, factory: 'createSeatedCounter', options: { tier: Number(tier) }, eraStart: 1950, eraEnd: null, culture: ['american'], style: 'fitted',
  status: 'reconstruction', dims: { w: 1.97, d: Math.round((CARCASS + knee) * 1000) / 1000, h: top, basis: 'calc', src: 'NKBA' }, materials: ['beech', 'birch', 'steel'],
  mass: { value: kg, lo: Math.round(kg * 0.65), hi: Math.round(kg * 1.5), basis: 'calc', src: 'DESIGN' }, src: ['NKBA', 'DESIGN'],
  body: timber('beech', { top: { fill: 0.62 }, gable: { fill: 0.5 }, body: { material: 'birch', fill: 0.09 }, panel: { material: 'birch' }, plinth: { material: 'birch', fill: 0.12 }, rail: { material: 'steel', fill: 0.24 }, post: { material: 'steel', fill: 0.5 } }),
  note: `Height, ${knee} m of knee depth and ${DINER} m of clear width for each of three diners follow the guideline; the cabinet is designed around them.`,
})]));

/**
 * Counter for three stools; `tier` is 30, 36 or 42. A thick top oversails a panelled cabinet on a
 * recessed toe kick and comes down to the floor at both ends, which also carries the overhang.
 */
export function createSeatedCounter(K, parent, opts = {}) {
  const { tier = 36 } = opts;
  if (!Object.prototype.hasOwnProperty.call(TIERS, tier)) throw new RangeError(`SeatedCounter: tier must be one of ${Object.keys(TIERS).join(', ')} (got ${tier})`);
  const { top, knee, rail } = TIERS[tier];
  const p = startPiece(K, parent, 'SeatedCounter', COUNTERS[tier], opts, { wood: 'walnut', cover: 'bookSlate', metal: 'brass' });
  const d = CARCASS + knee;
  const [back, edge] = [-d / 2, d / 2];
  const slab = 0.064;
  const clear = DINERS * DINER;
  const gx = clear / 2 + GABLE / 2;
  const under = top - slab;
  p.rbox('top', p.wood, 0, top - slab / 2, 0, 1.97, slab, d, { radius: 0.007 });
  for (const sx of SIDES) {
    // Gable notched at the floor for the kick, front and back.
    p.board('gable', p.wood, [[back + 0.055, 0], [edge - 0.075, 0], [edge - 0.075, 0.09], [edge - 0.02, 0.09], [edge - 0.02, under], [back + 0.02, under], [back + 0.02, 0.09], [back + 0.055, 0.09]], 0, GABLE, [], 0.004).rotation.y = -PI / 2;
    p.group.children[p.group.children.length - 1].position.x = sx * gx;
  }
  const front = back + CARCASS;
  p.rbox('body', p.cover, 0, (0.1 + under) / 2, back + 0.02 + (CARCASS - 0.02) / 2, clear, under - 0.1, CARCASS - 0.02, { radius: 0.003 });
  p.rbox('plinth', p.m.coal, 0, 0.051, back + 0.075 + (CARCASS - 0.15) / 2, clear, 0.102, CARCASS - 0.15, { radius: 0.003 });
  // One framed panel per diner: raised stiles and rails round a sunk field.
  const [y0, y1] = [0.1, under];
  for (const [y, h] of [[y0 + 0.035, 0.07], [y1 - 0.035, 0.07]]) p.rbox('panel', p.cover, 0, y, front + 0.006, clear, h, 0.018, { radius: 0.003 });
  for (let i = 0; i <= DINERS; i++) p.rbox('panel', p.cover, Math.max(-clear / 2 + 0.032, Math.min(clear / 2 - 0.032, (i - DINERS / 2) * DINER)), (y0 + y1) / 2, front + 0.006, i % DINERS ? 0.075 : 0.064, y1 - y0, 0.018, { radius: 0.003 });
  if (rail) {
    // Rail on turned brackets, a comfortable shin's length below the stool.
    const [ry, rz] = [0.2, front + 0.135];
    p.sweep('rail', p.metal, [[-clear / 2, ry, rz], [clear / 2, ry, rz]], { r: 0.019, segments: 18 });
    for (const x of [-0.72, 0, 0.72]) {
      p.sweep('post', p.metal, curve([[x, ry + 0.035, front], [x, ry + 0.03, front + 0.07], [x, ry, rz]], 10), { r: (u) => 0.0135 - 0.0035 * Math.sin(PI * u), segments: 12 });
      const rose = p.lathe('post', p.metal, [[0, 0], [0.034, 0], [0.032, 0.006], [0.016, 0.012], [0, 0.012]], x, ry + 0.035, front + 0.012, 22);
      rose.rotation.x = PI / 2;
      p.ring('post', p.metal, x, ry, rz, 0.021, 0.0055, 22).rotation.set(0, PI / 2, 0);
    }
    for (const sx of SIDES) p.cyl('post', p.metal, sx * (clear / 2 - 0.006), ry, rz, 0.032, 0.012, 22).rotation.z = PI / 2;
  }
  return finishTable(p, opts, {
    kind: 'counter', type: 'counter', top: { y: top, under, rect: { minX: -0.985, maxX: 0.985, minZ: back, maxZ: edge } }, edges: { maxZ: 'user_edge', minZ: opts.backEdge || 'free', minX: 'free', maxX: 'free' },
    rest: [tableRest(1.7, top, edge)], info: { tier, kneeDepth: knee, diners: DINERS, footRailY: rail ? 0.219 : null, footRailZ: rail ? front + 0.135 : null },
  });
}

const STAND = table('standing_desk', {
  form: 'bench', label: 'Height-adjustable standing desk', factory: 'createStandingDesk', eraStart: 1970, eraEnd: null, culture: ['european', 'american'], style: 'office',
  status: 'reconstruction', dims: { w: 1.5, d: 0.75, h: 1.05, basis: 'calc', src: 'DESIGN', range: { w: [1.1, 1.9], d: [0.6, 0.9], h: [0.75, 1.13] } }, materials: ['birch', 'steel', 'rubber'],
  mass: { value: 42, lo: 27, hi: 63, basis: 'calc', src: 'DESIGN' }, src: ['BIFMA2006', 'DESIGN'],
  body: timber('birch', { column: { material: 'steel', fill: 0.16 }, foot: { material: 'steel', fill: 0.22 }, beam: { material: 'steel', fill: 0.18 }, glide: { material: 'rubber' }, box: { density: 700 } }),
  note: 'Cited range for standing work is 0.71 to 1.09 m: precision work high, heavy work low. The family band starts at 0.75 m.',
});

/** Two telescoping columns on long feet; `topY` sets the working height. */
export function createStandingDesk(K, parent, opts = {}) {
  const { topY = 1.05 } = opts;
  if (!(topY >= 0.75 && topY <= 1.09)) throw new RangeError(`StandingDesk: topY must lie within 0.75 to 1.09 m (got ${topY})`);
  const p = startPiece(K, parent, 'StandingDesk', STAND, opts, { wood: 'oak', metal: 'castIron' });
  p.slab('top', p.wood, 0, topY - 0.026, 0, 1.5, 0.026, 0.75, 0.04);
  const under = topY - 0.026;
  for (const sx of SIDES) {
    p.sweep('foot', p.metal, [[sx * 0.54, 0.026, -0.34], [sx * 0.54, 0.026, 0.34]], { w: 0.075, t: 0.032, corner: 0.6, cap: 0.014 });
    for (const z of [-0.31, 0.31]) p.cylOn('glide', p.m.rubber, sx * 0.54, 0, z, 0.02, 0.012, 14);
    p.rbox('column', p.metal, sx * 0.54, 0.335, -0.02, 0.078, 0.6, 0.058, { radius: 0.012 });
    p.rbox('column', p.m.steel, sx * 0.54, (0.6 + under - 0.02) / 2, -0.02, 0.062, under - 0.02 - 0.6 + 0.04, 0.044, { radius: 0.009 });
    p.sweep('beam', p.metal, [[sx * 0.54, under - 0.016, -0.3], [sx * 0.54, under - 0.016, 0.3]], { w: 0.05, t: 0.032, corner: 0.3 });
  }
  p.rbox('beam', p.metal, 0, under - 0.028, -0.02, 1.02, 0.042, 0.07, { radius: 0.006 });
  p.rbox('box', p.m.plasticGloss, 0.62, under - 0.008, 0.335, 0.1, 0.018, 0.05, { radius: 0.004 });
  return finishTable(p, opts, {
    kind: 'desk', type: 'desk', top: { y: topY, under: under - 0.049, rect: { minX: -0.75, maxX: 0.75, minZ: -0.375, maxZ: 0.375 } }, edges: { maxZ: 'user_edge', minZ: 'free', minX: 'free', maxX: 'free' },
    rest: [tableRest(1.3, topY, 0.375)], info: { kneeWidth: 0.98 },
  });
}

export const TABLE_FACTORIES = Object.freeze({ createKangTable, createArtNouveauDesk, createRoundTable, createAccessibleTable, createSeatedCounter, createStandingDesk });

export const TABLE_ROWS = Object.freeze(Object.values(ROWS));
