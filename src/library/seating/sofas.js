/**
 * Sofas, benches, daybeds and chaises of the seating catalog.
 *
 * The long side runs along X. People sit side by side facing +Z; somebody lying down has the
 * head at -X and looks along +X, except on the Roman couch, whose headboard stands at +X under
 * the left elbow. `userData.anchors.places` holds one place per sitter.
 */

import { arc, curve, curveAt, evenly, filleted, mirrored, outline } from './forms.js';
import { armRest, armRests, backRest, metalwork, railGrip, startPiece, timber, tubeFill } from './kit.js';

const PI = Math.PI;
const SIDES = [-1, 1];
const Y = [0, 1, 0];
const Z = [0, 0, 1];
const LENGTHWISE = PI / 2;
const ROWS = {};
const mix = (a, b, u) => a + (b - a) * u;
const bump = (u, at, width) => Math.exp(-(((u - at) / width) ** 2));
/** Even X positions for `count` sitters over a clear width. */
const sitters = (count, width) => Array.from({ length: count }, (_, i) => ((i + 0.5) / count - 0.5) * width);

const sofa = (id, row) => { ROWS[id] = { id: `sofa.${id}`, family: 'sofa', ...row }; return ROWS[id]; };

// ── Antiquity to the Renaissance ─────────────────────────────────────────────

const COUCH = sofa('roman_couch', {
  form: 'platform', label: 'Roman couch (lectus)', factory: 'createRomanCouch', eraStart: -100, eraEnd: 200, culture: ['roman'], style: 'imperial',
  status: 'original', seatY: 0.538, dims: { w: 2.146, d: 0.762, h: 1.054, basis: 'rec', src: 'MET249232' }, materials: ['walnut', 'bone', 'wool'],
  mass: { value: 49, lo: 32, hi: 74, basis: 'calc', src: 'DESIGN' }, src: ['MET249232'],
  body: timber('walnut', { mattress: { density: 90 }, bolster: { density: 90 }, inlay: { material: 'bone' } }),
  note: 'Seat height assumed. A footstool, 0.235 m high in the measured set, was needed to climb on.',
});

/** Dining couch on stacked turned legs, its curved headboard under the reclining elbow. */
export function createRomanCouch(K, parent, opts = {}) {
  const p = startPiece(K, parent, 'RomanCouch', COUCH, opts, { wood: 'walnut', cover: 'umber' });
  const { wood } = p;
  const bone = K.swatch('ivory');
  const leg = [[0, 0], [0.026, 0], [0.032, 0.012], [0.02, 0.03], [0.024, 0.075], [0.052, 0.09], [0.052, 0.104], [0.022, 0.12], [0.036, 0.19], [0.022, 0.236], [0.06, 0.25], [0.06, 0.266], [0.026, 0.282], [0.046, 0.33], [0.03, 0.372], [0.044, 0.385], [0.044, 0.43], [0, 0.43]];
  for (const x of [-0.97, 0.94]) {
    for (const sz of SIDES) {
      p.lathe('leg', wood, leg, x, 0, sz * 0.3, 24);
      for (const y of [0.0975, 0.2585]) p.lathe('inlay', bone, [[0.05, -0.004], [0.0555, -0.004], [0.0555, 0.004], [0.05, 0.004], [0.05, -0.004]], x, y, sz * 0.3, 28);
    }
  }
  for (const sz of SIDES) {
    p.rbox('rail', wood, -0.01, 0.445, sz * 0.343, 2.1, 0.078, 0.052, { radius: 0.008 });
    for (let i = 0; i < 5; i++) p.rbox('inlay', bone, -0.79 + i * 0.39, 0.445, sz * 0.3695, 0.26, 0.026, 0.006, { radius: 0.002 });
  }
  for (const x of [-1.036, 1.016]) p.rbox('rail', wood, x, 0.445, 0, 0.05, 0.078, 0.66, { radius: 0.008 });
  p.rbox('deck', wood, -0.01, 0.462, 0, 2.02, 0.018, 0.64, { radius: 0.004 });
  p.cushion('mattress', p.cover, [-0.07, 0.471, 0], [1.88, 0.062, 0.69], { radius: 0.024, crown: 0.006, belly: 0.006 });
  // Fulcrum: two swept brackets carry a curved head panel.
  const swan = [[0.93, 0.47], [0.985, 0.6], [0.93, 0.76], [0.955, 0.92], [1.03, 1.0], [1.05, 0.965]];
  for (const sz of SIDES) {
    p.sweep('fulcrum', wood, curve(swan.map(([x, y]) => [x, y, sz * 0.335]), 34), { w: 0.036, t: (u) => 0.05 + 0.022 * bump(u, 0.2, 0.14), corner: 0.5, up: [1, 0, 0], cap: 0.012 });
    const boss = p.lathe('inlay', bone, [[0, 0], [0.032, 0], [0.026, 0.008], [0, 0.011]], 0.965, 0.6, sz * 0.353, 24);
    boss.rotation.x = sz * PI / 2;
  }
  p.shell('fulcrum', wood, (u, v) => { const [x, y] = curveAt(swan.slice(0, 5), mix(0.05, 1, v)); return [x, y, mix(-0.33, 0.33, u)]; }, { nu: 4, nv: 26, thickness: 0.018 });
  p.rod('fulcrum', wood, [1.03, 1.028, -0.352], [1.03, 1.028, 0.352], 0.026, 18);
  p.cushion('bolster', p.cover, [0.77, 0.528, 0], [0.24, 0.16, 0.62], { radius: 0.075, crown: 0.01 });
  return p.finish({
    seat: { y: 0.535, z: 0.13, width: 1.7, depth: 0.7, frontZ: 0.34, sink: 0.03 },
    sitters: [-0.62, 0.02],
    rest: [armRest([0.77, 0.7, 0.05], 0.2, 0.4, 'elbow')],
  });
}

const LUOHAN = sofa('luohan_bed', {
  form: 'platform', label: 'Luohan bed', factory: 'createLuohanBed', eraStart: 1550, eraEnd: 1800, culture: ['chinese'], style: 'ming',
  status: 'original', seatY: 0.48, dims: { w: 1.97, d: 0.8, h: 0.81, basis: 'rec', src: 'LIANGYI037', range: { w: [1.75, 2.2], d: [0.74, 1.3], h: [0.72, 0.9] } }, materials: ['teak', 'rattan'],
  mass: { value: 69, lo: 45, hi: 104, basis: 'calc', src: 'DESIGN' }, src: ['LIANGYI037', 'CHRISTIES6451848'],
  body: timber('teak', { mat: { material: 'rattan', fill: 0.5 } }),
  note: 'Huanghuali rosewood is not in the registry and is weighed as teak. Seat height assumed. A second recorded bed measures 2.17 by 1.27 by 0.80 m.',
});

/** Mat platform on inward-curling hoof legs, railed on three sides with single boards. */
export function createLuohanBed(K, parent, opts = {}) {
  const p = startPiece(K, parent, 'LuohanBed', LUOHAN, opts, { wood: 'mahogany', cover: 'parchment' });
  const { wood } = p;
  for (const sx of SIDES) {
    for (const sz of SIDES) {
      p.level('leg', wood, curve([[sx * 0.915, 0.43, sz * 0.33], [sx * 0.935, 0.34, sz * 0.35], [sx * 0.93, 0.2, sz * 0.345], [sx * 0.912, 0.09, sz * 0.327], [sx * 0.89, 0, sz * 0.305]], 20), {
        w: [0.11, 0.1, 0.078, 0.07, 0.092], t: [0.11, 0.1, 0.078, 0.07, 0.092], corner: 0.42, segments: 20,
      });
    }
  }
  // Apron with a cusped lower edge under a narrow waist.
  const cusp = (w, y0, y1) => mirrored([[0.02, y0 + 0.022], [w * 0.18, y0 + 0.02], [w * 0.3, y0 + 0.026], [w * 0.38, y0 + 0.004], [w * 0.5, y0 - 0.03], [w * 0.5, y1]].map(([x, y]) => [x, y])).slice();
  for (const sz of SIDES) p.board('apron', wood, cusp(1.8, 0.345, 0.42), sz * 0.368, 0.03, [], 0.004);
  for (const sx of SIDES) {
    const g = p.fixedGroup('apronFrame', sx * 0.95, 0, 0);
    g.rotation.y = PI / 2;
    p.on(g).board('apron', wood, cusp(0.66, 0.345, 0.42), 0, 0.03, [], 0.004);
  }
  p.rbox('waist', wood, 0, 0.428, 0, 1.87, 0.024, 0.7, { radius: 0.004 });
  for (const sz of SIDES) p.rbox('frame', wood, 0, 0.46, sz * 0.36, 1.97, 0.042, 0.08, { radius: 0.014 });
  for (const sx of SIDES) p.rbox('frame', wood, sx * 0.945, 0.46, 0, 0.08, 0.042, 0.66, { radius: 0.014 });
  p.cushion('mat', p.cover, [0, 0.462, 0], [1.82, 0.02, 0.65], { radius: 0.006, crown: -0.003 });
  p.board('rail', wood, mirrored([[0.94, 0.478], [0.94, 0.74], [0.925, 0.757], [0.56, 0.757], [0.545, 0.77], [0.54, 0.795], [0.525, 0.81]]), -0.366, 0.028, [], 0.007);
  for (const sx of SIDES) {
    const g = p.fixedGroup('railFrame', sx * 0.945, 0, 0);
    g.rotation.y = PI / 2;
    p.on(g).board('rail', wood, [[0.366, 0.478], [0.366, 0.757], [-0.16, 0.757], [-0.178, 0.744], [-0.183, 0.71], [-0.3, 0.71], [-0.318, 0.695], [-0.32, 0.478]], 0, 0.028, [], 0.007);
  }
  return p.finish({
    seat: { y: 0.48, z: 0.02, width: 1.8, depth: 0.7, frontZ: 0.4, backHeight: 0.81, armHeight: 0.71 },
    sitters: sitters(3, 1.8),
    rest: [backRest([0, 0.65, -0.35], 1.6, 0.26, 0), ...SIDES.map((sx) => armRest([sx * 0.945, 0.71, 0.24], 0.028, 0.1))],
  });
}

const CASSAPANCA = sofa('cassapanca', {
  form: 'frame', label: 'Cassapanca chest-bench', factory: 'createCassapanca', eraStart: 1500, eraEnd: 1600, culture: ['italian'], style: 'renaissance',
  status: 'original', seatY: 0.461, dims: { w: 2.911, d: 0.953, h: 1.124, basis: 'rec', src: 'MET191949' }, materials: ['walnut'],
  mass: { value: 187, lo: 122, hi: 220, basis: 'calc', src: 'DESIGN' }, src: ['MET191949'],
  body: timber('walnut', { chest: { fill: 0.12 }, step: { fill: 0.14 }, plinth: { fill: 0.2 }, arm: { fill: 0.5 } }),
  note: 'Seat height assumed. The hinged lid is modelled shut.',
});

/** A marriage chest grown into a throne for four: stepped plinth, panelled chest, tall back. */
export function createCassapanca(K, parent, opts = {}) {
  const p = startPiece(K, parent, 'Cassapanca', CASSAPANCA, opts, { wood: 'walnut' });
  const { wood } = p;
  p.rbox('step', wood, 0, 0.055, 0, 2.911, 0.11, 0.953, { radius: 0.01 });
  p.rbox('chest', wood, 0, 0.27, -0.07, 2.62, 0.33, 0.66, { radius: 0.006 });
  p.rbox('plinth', wood, 0, 0.128, -0.07, 2.7, 0.036, 0.7, { radius: 0.014 });
  p.rbox('lid', wood, 0, 0.448, -0.05, 2.5, 0.026, 0.64, { radius: 0.01 });
  for (let i = 0; i < 4; i++) {
    const x = (i - 1.5) * 0.625;
    p.rbox('panel', wood, x, 0.28, 0.262, 0.55, 0.2, 0.014, { radius: 0.005 });
    p.board('panel', wood, outline([[x + 0.2, 0.28], [x, 0.345], [x - 0.2, 0.28], [x, 0.215]], 40), 0.272, 0.014, [], 0.005);
    p.rbox('panel', wood, x, 0.735, -0.327, 0.53, 0.38, 0.018, { radius: 0.006 });
    p.rbox('panel', wood, x, 0.735, -0.319, 0.4, 0.25, 0.018, { radius: 0.008 });
  }
  p.rbox('back', wood, 0, 0.74, -0.352, 2.56, 0.6, 0.036, { radius: 0.004 });
  for (let i = 0; i < 5; i++) p.rbox('back', wood, (i - 2) * 0.625, 0.735, -0.328, 0.07, 0.54, 0.03, { radius: 0.006 });
  p.rbox('moulding', wood, 0, 1.032, -0.345, 2.66, 0.04, 0.09, { radius: 0.012 });
  p.board('crest', wood, mirrored([[1.3, 1.05], [1.24, 1.07], [0.95, 1.074], [0.6, 1.08], [0.34, 1.11], [0.16, 1.124]]), -0.352, 0.03, [], 0.008);
  for (const sx of SIDES) {
    const g = p.fixedGroup('armFrame', sx * 1.29, 0, 0);
    g.rotation.y = -PI / 2;
    // Arm board in (z, y), with a scroll rolling over its front edge.
    p.on(g).board('arm', wood, curve([[-0.36, 0.11, 0], [-0.36, 0.86, 0], [-0.3, 0.87, 0], [-0.14, 0.77, 0], [0.06, 0.725, 0], [0.2, 0.7, 0], [0.27, 0.62, 0], [0.22, 0.52, 0], [0.24, 0.4, 0], [0.28, 0.25, 0], [0.28, 0.11, 0]], 60).map(([z, y]) => [z, y]), 0, 0.085, [], 0.01);
    p.cyl('arm', wood, sx * 1.29, 0.668, 0.215, 0.05, 0.105, 24).rotation.z = PI / 2;
  }
  return p.finish({
    seat: { y: 0.461, z: -0.16, width: 2.49, depth: 0.6, frontZ: 0.27, footing: 0.11, backHeight: 1.124, armHeight: 0.72 },
    sitters: sitters(4, 2.45),
    rest: [backRest([-0.31, 0.735, -0.31], 2.4, 0.5, 0), ...armRests([1.29, 0.72, 0.1], 0.08, 0.2)],
  });
}

const BENCH = sofa('backed_bench', {
  form: 'frame', label: 'Plain backed bench', factory: 'createBackedBench', eraStart: 1500, eraEnd: 1650, culture: ['italian'], style: 'renaissance',
  status: 'original', seatY: 0.45, dims: { w: 2.438, d: 0.432, h: 0.914, basis: 'rec', src: 'MET471224' }, materials: ['walnut'],
  mass: { value: 42, lo: 27, hi: 63, basis: 'calc', src: 'DESIGN' }, src: ['MET471224'], body: timber('walnut'), note: 'Seat height assumed.',
});

/** Three shaped trestle boards, one plank to sit on and one to lean against. */
export function createBackedBench(K, parent, opts = {}) {
  const p = startPiece(K, parent, 'BackedBench', BENCH, opts, { wood: 'walnut' });
  const { wood } = p;
  for (const x of [-1.03, 0, 1.03]) {
    const g = p.fixedGroup('trestleFrame', x, 0, 0);
    g.rotation.y = -PI / 2;
    const at = p.on(g);
    // Vase-shaped support in (z, y) on a bracket foot.
    at.board('trestle', wood, curve([[-0.196, 0], [-0.196, 0.05], [-0.13, 0.1], [-0.09, 0.19], [-0.13, 0.3], [-0.165, 0.38], [-0.165, 0.412], [0.175, 0.412], [0.175, 0.38], [0.13, 0.3], [0.09, 0.19], [0.13, 0.1], [0.196, 0.05], [0.196, 0]].map(([z, y]) => [z, y, 0]), 70).map(([z, y]) => [z, Math.max(0, y)]), 0, 0.042, [], 0.005);
    p.sweep('stile', wood, [[x, 0.3, -0.158], [x, 0.45, -0.168], [x, 0.85, -0.196]], { w: 0.062, t: 0.028, up: Z, corner: 0.3 });
  }
  p.rbox('seat', wood, 0, 0.432, 0.008, 2.438, 0.036, 0.376, { radius: 0.01 });
  p.rbox('stretcher', wood, 0, 0.16, 0, 2.06, 0.075, 0.026, { radius: 0.006 });
  const back = p.fixedGroup('backFrame', 0, 0.79, -0.178);
  back.rotation.x = -0.075;
  p.on(back).board('back', wood, mirrored([[1.2, -0.12], [1.219, -0.1], [1.219, 0.06], [1.2, 0.08], ...curve([[1.15, 0.083, 0], [0.7, 0.086, 0], [0.4, 0.104, 0], [0.18, 0.122, 0], [0.04, 0.124, 0]], 24).map(([x, y]) => [x, y])]), 0, 0.026, [], 0.006);
  return p.finish({
    seat: { y: 0.45, z: -0.015, width: 2.4, depth: 0.37, frontZ: 0.196, backPitch: 0.075, backHeight: 0.914 },
    sitters: sitters(4, 2.36),
    rest: [backRest([0, 0.79, -0.165], 2.3, 0.2, 0.075)],
    grips: [railGrip([0, 0.905, -0.186], 0.014, 0.16)],
  });
}

const SETTLE = sofa('panelled_settle', {
  form: 'frame', label: 'Panelled oak settle', factory: 'createPanelledSettle', eraStart: 1600, eraEnd: 1700, culture: ['english'], style: 'jacobean',
  status: 'original', seatY: 0.46, dims: { w: 1.01, d: 0.51, h: 1.255, basis: 'rec', src: 'VAM_O113390' }, materials: ['oak'],
  mass: { value: 49, lo: 32, hi: 74, basis: 'calc', src: 'DESIGN' }, src: ['VAM_O113390'], body: timber('oak', { chest: { fill: 0.1 } }), note: 'Seat height assumed.',
});

/** Draught-proof box seat for two under a tall framed and panelled back. */
export function createPanelledSettle(K, parent, opts = {}) {
  const p = startPiece(K, parent, 'PanelledSettle', SETTLE, opts, { wood: 'oak' });
  const { wood } = p;
  for (const sx of SIDES) {
    p.rbox('stile', wood, sx * 0.468, 0.61, -0.215, 0.062, 1.22, 0.056, { radius: 0.006 });
    p.turned('post', wood, [sx * 0.468, 0.44, 0.212], [sx * 0.468, 0.73, 0.212], [[0.029, 0], [0.029, 0.06], [0.018, 0.12], [0.029, 0.4], [0.017, 0.66], [0.027, 0.76], [0.027, 1]], 16);
    p.rbox('stile', wood, sx * 0.468, 0.225, 0.212, 0.062, 0.45, 0.056, { radius: 0.006 });
    p.sweep('arm', wood, curve([[sx * 0.468, 0.775, -0.2], [sx * 0.468, 0.75, 0.0], [sx * 0.468, 0.742, 0.16], [sx * 0.468, 0.715, 0.242]], 14), { w: 0.068, t: 0.034, corner: 0.5, cap: 0.01 });
    p.rbox('panel', wood, sx * 0.468, 0.26, 0, 0.026, 0.33, 0.38, { radius: 0.004 });
  }
  p.rbox('chest', wood, 0, 0.255, 0, 0.88, 0.35, 0.4, { radius: 0.004 });
  p.rbox('seat', wood, 0, 0.447, 0.018, 0.9, 0.026, 0.46, { radius: 0.008 });
  for (const [y, h] of [[0.075, 0.05], [0.41, 0.045]]) p.rbox('rail', wood, 0, y, 0.215, 0.88, h, 0.044, { radius: 0.005 });
  p.rbox('stile', wood, 0, 0.24, 0.215, 0.05, 0.3, 0.044, { radius: 0.005 });
  for (const sx of SIDES) p.board('panel', wood, [[sx * 0.225 - 0.13, 0.24], [sx * 0.225, 0.33], [sx * 0.225 + 0.13, 0.24], [sx * 0.225, 0.15]], 0.206, 0.02, [], 0.005);
  // Back: two tiers of two fielded panels under a carved cresting.
  p.rbox('back', wood, 0, 0.84, -0.224, 0.88, 0.74, 0.012, { radius: 0.003 });
  for (const [y, h] of [[0.5, 0.06], [0.815, 0.046], [1.165, 0.075]]) p.rbox('rail', wood, 0, y, -0.213, 0.88, h, 0.038, { radius: 0.005 });
  p.rbox('stile', wood, 0, 0.83, -0.213, 0.05, 0.62, 0.036, { radius: 0.005 });
  for (const sx of SIDES) for (const [y, h] of [[0.66, 0.19], [0.985, 0.21]]) p.rbox('panel', wood, sx * 0.222, y, -0.214, 0.29, h, 0.016, { radius: 0.007 });
  p.board('crest', wood, mirrored([[0.505, 1.2], [0.505, 1.222], [0.44, 1.228], [0.3, 1.226], [0.16, 1.245], [0.05, 1.255]]), -0.213, 0.046, [], 0.006);
  return p.finish({
    seat: { y: 0.46, z: -0.055, width: 0.88, depth: 0.45, frontZ: 0.248, backHeight: 1.255, armHeight: 0.76 },
    sitters: sitters(2, 0.88),
    rest: [backRest([0, 0.75, -0.19], 0.8, 0.5, 0), ...armRests([0.468, 0.762, 0.05], 0.066, 0.24)],
  });
}

// ── The upholstered room ─────────────────────────────────────────────────────

const SETTEE = sofa('camelback_settee', {
  form: 'upholstered', label: 'Camel-back settee', factory: 'createCamelbackSettee', eraStart: 1735, eraEnd: 1800, culture: ['american', 'english'], style: 'georgian',
  status: 'original', seatY: 0.49, dims: { w: 1.575, d: 0.667, h: 1.162, basis: 'rec', src: 'MET7386' }, materials: ['walnut', 'wool', 'polyurethaneFoam'],
  mass: { value: 40, lo: 21, hi: 58, basis: 'est', src: 'UPHOLSTERED_BULK' }, src: ['MET7386', 'VAM_O60670'],
  body: timber('walnut', { back: { density: 165 }, arm: { density: 150 }, deck: { density: 140 }, cushion: { density: 80 } }),
  note: 'Seat and arm heights follow an English settee of about 1740; horsehair stuffing is weighed by bulk density.',
});

/** Serpentine back rising to a hump, arms rolling outward, cabriole legs in front. */
export function createCamelbackSettee(K, parent, opts = {}) {
  const p = startPiece(K, parent, 'CamelbackSettee', SETTEE, opts, { wood: 'mahogany', cover: 'accent.shaded' });
  const { wood, cover } = p;
  for (const x of [-0.68, 0, 0.68]) {
    p.level('leg', wood, curve([[x, 0.32, 0.27], [x * 1.012, 0.265, 0.288], [x * 1.006, 0.17, 0.276], [x * 0.99, 0.08, 0.266], [x, 0.03, 0.28]], 20), { w: [0.062, 0.066, 0.042, 0.03, 0.04], t: [0.062, 0.066, 0.042, 0.03, 0.044], corner: 0.75, segments: 18 });
    p.egg('leg', wood, x, 0.024, 0.284, 0.034, 0.024, 0.038, 16);
  }
  for (const x of [-0.66, 0, 0.66]) p.level('leg', wood, [[x, 0, -0.318], [x, 0.16, -0.285], [x, 0.32, -0.27]], { w: 0.038, t: 0.038, corner: 0.35 });
  p.cushion('deck', cover, [0, 0.3, 0.005], [1.43, 0.115, 0.61], { radius: 0.02, crown: 0 });
  p.cushion('cushion', cover, [0, 0.41, 0.03], [1.27, 0.08, 0.56], { radius: 0.032, crown: 0.014, belly: 0.006 });
  const top = (x) => 0.965 + 0.19 * bump(x, 0, 0.3) + 0.035 * bump(Math.abs(x), 0.74, 0.14);
  p.shell('back', cover, (u, v) => {
    const s = 2 * u - 1;
    const x = 0.74 * s;
    const y = mix(0.33, top(x), v);
    return [x * (1 - 0.035 * (1 - v)), y, -0.232 - 0.13 * (y - 0.4) - 0.05 * Math.max(0, v - 0.8) ** 2];
  }, { nu: 48, nv: 16, thickness: (u, v) => 0.085 * Math.max(0.16, (1 - Math.abs(2 * u - 1) ** 14) ** 0.5 * (1 - Math.max(0, 2 * v - 1) ** 12) ** 0.5) });
  for (const sx of SIDES) {
    // Arm: upright pad under an outward roll that drops toward the front.
    p.shell('arm', cover, (u, v) => [sx * (0.672 + 0.03 * v * v), mix(0.33, 0.7, v) - 0.03 * u * v, mix(-0.22, 0.262, u)], { nu: 12, nv: 8, thickness: 0.062 });
    p.sweep('arm', cover, curve([[sx * 0.716, 0.735, -0.285], [sx * 0.718, 0.715, -0.05], [sx * 0.722, 0.678, 0.2], [sx * 0.722, 0.668, 0.29]], 16), { r: (u) => 0.05 + 0.008 * u, segments: 20, cap: 0.018 });
    p.level('arm', cover, curve([[sx * 0.7, 0.33, 0.268], [sx * 0.7, 0.5, 0.262], [sx * 0.712, 0.655, 0.27]], 12), { w: [0.075, 0.06, 0.09], t: 0.036, corner: 0.7 });
  }
  return p.finish({
    seat: { y: 0.497, z: -0.04, width: 1.27, depth: 0.52, frontZ: 0.31, backPitch: 0.13, backHeight: 1.162, armHeight: 0.76, sink: 0.03 },
    sitters: sitters(2, 1.27),
    rest: [backRest([0, 0.78, -0.23], 1.2, 0.4, 0.13), ...armRests([0.718, 0.764, 0.0], 0.09, 0.34)],
  });
}

const CANED = sofa('caned_daybed', {
  form: 'platform', label: 'Caned daybed', factory: 'createCanedDaybed', eraStart: 1660, eraEnd: 1750, culture: ['english'], style: 'baroque',
  status: 'original', seatY: 0.417, dims: { w: 1.95, d: 0.75, h: 1, basis: 'rec', src: 'VAM_O49426' }, materials: ['beech', 'rattan'],
  mass: { value: 25, lo: 16.5, hi: 38, basis: 'calc', src: 'DESIGN' }, src: ['VAM_O49426'],
  body: timber('beech', { cane: { material: 'rattan', fill: 0.4 }, bolster: { density: 80 } }),
  note: 'The recorded length is approximate. Seat height assumed.',
});

/** A chair pulled out to three times its length: eight turned legs and one raked back. */
export function createCanedDaybed(K, parent, opts = {}) {
  const p = startPiece(K, parent, 'CanedDaybed', CANED, opts, { wood: 'ebony', cover: 'linen' });
  const { wood } = p;
  const xs = [-0.79, -0.23, 0.35, 0.93];
  const turn = [[0.023, 0], [0.029, 0.04], [0.019, 0.1], [0.03, 0.3], [0.018, 0.42], [0.03, 0.46], [0.03, 0.56], [0.018, 0.6], [0.03, 0.82], [0.03, 1]];
  for (const x of xs) {
    for (const sz of SIDES) p.turned('leg', wood, [x, 0, sz * 0.335], [x, 0.41, sz * 0.335], turn, 14);
    p.sweep('stretcher', wood, [[x, 0.205, -0.335], [x, 0.205, 0.335]], { r: (u) => 0.013 + 0.01 * bump(u, 0.5, 0.12), segments: 12 });
  }
  for (const sz of SIDES) {
    p.rbox('rail', wood, 0.07, 0.395, sz * 0.342, 1.79, 0.06, 0.062, { radius: 0.01 });
    for (let i = 0; i < 3; i++) p.sweep('stretcher', wood, [[xs[i], 0.13, sz * 0.335], [xs[i + 1], 0.13, sz * 0.335]], { r: (u) => 0.013 + 0.01 * bump(u, 0.5, 0.09), segments: 12 });
  }
  for (const x of [-0.79, 0.94]) p.rbox('rail', wood, x, 0.395, 0, 0.062, 0.06, 0.66, { radius: 0.01 });
  p.shell('cane', p.cover, (u, v) => [mix(-0.78, 0.93, u), 0.42 - 0.008 * (1 - (2 * v - 1) ** 2), mix(-0.325, 0.325, v)], { nu: 4, nv: 8, thickness: 0.006 });
  // Raked head end, a chair back seen from the foot.
  const lean = (y) => -0.8 - 0.3 * (y - 0.4);
  for (const sz of SIDES) p.sweep('stile', wood, [[lean(0.36), 0.36, sz * 0.318], [lean(0.95), 0.95, sz * 0.318]], { w: 0.042, t: 0.034, corner: 0.5, up: [1, 0, 0] });
  const head = p.fixedGroup('headFrame', lean(0.4), 0.4, 0);
  head.rotation.set(0, PI / 2, 0);
  const tilt = p.fixedGroup('headTilt', 0, 0, 0, head);
  tilt.rotation.x = -Math.atan(0.3);
  const at = p.on(tilt);
  at.board('crest', wood, mirrored(curve([[0.34, 0.545, 0], [0.352, 0.575, 0], [0.3, 0.6, 0], [0.2, 0.592, 0], [0.1, 0.618, 0], [0.02, 0.625, 0]], 26).map(([x, y]) => [x, y])), 0, 0.03, [], 0.006);
  at.rbox('stile', wood, 0, 0.13, 0, 0.6, 0.04, 0.026, { radius: 0.006 });
  at.rbox('cane', p.cover, 0, 0.35, 0, 0.42, 0.4, 0.006, { radius: 0.002 });
  for (const sx of SIDES) at.rbox('stile', wood, sx * 0.225, 0.345, 0, 0.034, 0.42, 0.026, { radius: 0.006 });
  p.cushion('bolster', K.m.velvet, [-0.66, 0.42, 0], [0.19, 0.15, 0.58], { radius: 0.07, crown: 0.006 });
  return p.finish({
    seat: { y: 0.415, z: 0.14, x: 0.1, width: 1.6, depth: 0.66, frontZ: 0.368 },
    sitters: [-0.2, 0.45],
    recline: { x: -0.42, z: 0, yaw: LENGTHWISE, width: 0.62, depth: 1.3, backPitch: Math.atan(0.3), backHeight: 1 },
    rest: [{ kind: 'back', at: [lean(0.75) + 0.02, 0.75, 0], y: [Math.cos(0.29), Math.sin(0.29), 0], z: [Math.sin(0.29), -Math.cos(0.29), 0], width: 0.4, depth: 0.36 }],
  });
}

const CHAISE = sofa('chaise_longue', {
  form: 'upholstered', label: 'Chaise longue', factory: 'createChaiseLongue', eraStart: 1740, eraEnd: 1790, culture: ['french'], style: 'louis_xv',
  status: 'original', seatY: 0.451, dims: { w: 1.75, d: 0.785, h: 0.93, basis: 'rec', src: 'VAM_O129663' }, materials: ['beech', 'silk', 'polyurethaneFoam'],
  mass: { value: 35, lo: 20, hi: 46, basis: 'est', src: 'UPHOLSTERED_BULK' }, src: ['VAM_O129663'],
  body: timber('beech', { wrap: { density: 130 }, deck: { density: 120 }, cushion: { density: 70 }, bolster: { density: 70 } }),
  note: 'The recorded length is approximate. Seat height assumed.',
});

/** A winged armchair whose seat runs on to an open, rounded foot. */
export function createChaiseLongue(K, parent, opts = {}) {
  const p = startPiece(K, parent, 'ChaiseLongue', CHAISE, opts, { wood: 'oak', cover: 'slate' });
  const { wood, cover } = p;
  // Plan runs from one side round the head to the other.
  const plan = evenly(filleted([[0.02, 0, 0.338], [-0.82, 0, 0.338], [-0.82, 0, -0.338], [0.02, 0, -0.338]], 0.3, { steps: 14 }), 64);
  const last = plan.length - 1;
  const top = (u) => { const k = Math.abs(2 * u - 1); return 0.905 - 0.33 * (1 - Math.cos(PI * Math.min(1, Math.max(0, (k - 0.22) / 0.74)))) / 2; };
  const lean = (y, x) => (x < -0.5 ? -0.12 * (y - 0.4) * Math.min(1, (-0.5 - x) / 0.3) : 0);
  p.sweep('wrap', cover, plan.map(([x, , z], i) => [x + lean(0.6, x), (top(i / last) + 0.36) / 2, z]), { w: 0.07, t: (u) => top(u) - 0.36, corner: 0.95, cap: 0.03, segments: 28 });
  // Carved show-wood follows the crest and drops into the arm fronts.
  const crest = plan.map(([x, , z], i) => [x + lean(0.6, x), top(i / last) + 0.012, z]);
  const post = (z) => [[0.046, 0.35, z], [0.05, 0.46, z], [0.036, 0.548, z]];
  p.sweep('crest', wood, curve([...post(0.338), ...crest.filter(([x], i) => x < -0.04 && i % 3 === 0), ...post(-0.338).reverse()], 130), { w: 0.046, t: 0.036, corner: 0.8, cap: 0.01 });
  const foot = evenly(filleted([[-0.86, 0, 0.352], [0.86, 0, 0.352], [0.86, 0, -0.352], [-0.86, 0, -0.352]], [0.3, 0.34, 0.34, 0.3], { closed: true, steps: 12 }), 90, true);
  p.sweep('rail', wood, foot.map(([x, , z]) => [x, 0.32, z]), { w: 0.046, t: 0.062, corner: 0.5, closed: true });
  p.plan('deck', cover, foot.map(([x, , z]) => [x * 0.985, z * 0.97]), 0.3, 0.355);
  const round = ([x, y, z]) => {
    const e = Math.max(0, (Math.abs(x - 0.03) - 0.46) / 0.36);
    return [x, y, z * Math.sqrt(Math.max(0.03, 1 - Math.min(1, e) ** 2.2))];
  };
  p.cushion('cushion', cover, [0.03, 0.352, 0], [1.62, 0.085, 0.63], { radius: 0.034, crown: 0.016, belly: 0.004, detail: 9, bend: round });
  p.cushion('bolster', cover, [-0.62, 0.43, 0], [0.15, 0.3, 0.5], { radius: 0.066, crown: 0.01, bend: ([x, y, z]) => [x - 0.28 * (y - 0.43), y, z] });
  for (const [x, z] of [[-0.7, 0.32], [-0.7, -0.32], [0.05, 0.34], [0.05, -0.34], [0.66, 0.27], [0.66, -0.27]]) {
    const o = Math.sign(x) || 1;
    p.level('leg', wood, curve([[x, 0.305, z], [x + o * 0.014, 0.24, z * 1.05], [x + o * 0.004, 0.12, z * 1.01], [x + o * 0.012, 0.012, z * 1.07], [x + o * 0.018, 0, z * 1.09]], 16), { w: [0.056, 0.05, 0.028, 0.03, 0.036], t: [0.056, 0.05, 0.028, 0.03, 0.036], corner: 0.8, segments: 16 });
  }
  return p.finish({
    seat: { y: 0.45, x: -0.38, z: 0, yaw: LENGTHWISE, width: 0.6, depth: 1.2, frontZ: 0.3, backPitch: 0.25, backHeight: 0.93, armHeight: 0.6, sink: 0.03 },
    sitters: [[-0.38, 0, LENGTHWISE]],
    rest: [{ kind: 'back', at: [-0.55, 0.62, 0], y: [Math.cos(0.27), Math.sin(0.27), 0], z: [Math.sin(0.27), -Math.cos(0.27), 0], width: 0.48, depth: 0.28 }],
  });
}

const GRECIAN = sofa('grecian_couch', {
  form: 'upholstered', label: 'Grecian couch', factory: 'createGrecianCouch', eraStart: 1805, eraEnd: 1845, culture: ['american', 'english'], style: 'regency',
  status: 'original', seatY: 0.443, dims: { w: 1.88, d: 0.622, h: 0.978, basis: 'rec', src: 'MET7604' }, materials: ['mahogany', 'wool', 'brass'],
  mass: { value: 37, lo: 24, hi: 56, basis: 'calc', src: 'DESIGN' }, src: ['MET7604'],
  body: timber('mahogany', { pad: { density: 130 }, bolster: { density: 80 }, cap: { material: 'brass', fill: 0.3 }, boss: { material: 'brass', fill: 0.25 } }),
  note: 'Seat height assumed.',
});

/** One line scrolls up at the head, runs along the seat and curls over again at the foot. */
export function createGrecianCouch(K, parent, opts = {}) {
  const p = startPiece(K, parent, 'GrecianCouch', GRECIAN, opts, { wood: 'mahogany', cover: 'ochre' });
  const { wood } = p;
  const spiral = (cx, cy, r0, a0, a1, n) => Array.from({ length: n + 1 }, (_, i) => { const u = i / n; const r = r0 * (1 - 0.62 * u); const a = mix(a0, a1, u); return [cx + r * Math.cos(a), cy + r * Math.sin(a)]; });
  const head = spiral(-0.862, 0.892, 0.078, 0.1, 1.75 * PI, 16).reverse();
  const tail = spiral(0.86, 0.672, 0.066, PI - 0.1, -0.75 * PI, 16);
  const spineOf = [...head, [-0.79, 0.8], [-0.775, 0.66], [-0.72, 0.5], [-0.58, 0.385], [-0.3, 0.352], [0, 0.35], [0.3, 0.352], [0.56, 0.375], [0.69, 0.44], [0.765, 0.55], [0.79, 0.62], ...tail];
  const line = curve(spineOf.map(([x, y]) => [x, y, 0]), 120);
  for (const sz of SIDES) p.sweep('frame', wood, line.map(([x, y]) => [x, y, sz * 0.284]), { w: 0.052, t: (u) => 0.034 + 0.034 * bump(u, 0.5, 0.26), corner: 0.45, cap: 0.006, segments: 16, up: [0, 1, 0.0001] });
  // Upholstery fills the frame between the scrolls.
  const inner = [[-0.8, 0.952], [-0.752, 0.86], [-0.735, 0.68], [-0.675, 0.52], [-0.54, 0.425], [-0.28, 0.4], [0.02, 0.4], [0.3, 0.402], [0.52, 0.42], [0.645, 0.48], [0.722, 0.58], [0.765, 0.68], [0.82, 0.728]];
  p.shell('pad', p.cover, (u, v) => { const [x, y] = curveAt(inner, v); const s = 2 * u - 1; return [x, y + 0.012 * (1 - s ** 4), s * 0.262]; }, { nu: 14, nv: 60, thickness: (u) => 0.06 * Math.max(0.35, (1 - Math.abs(2 * u - 1) ** 8) ** 0.5) });
  p.rbox('seatRail', wood, 0, 0.352, 0, 1.2, 0.03, 0.54, { radius: 0.006 });
  // Low back that slides down from the head.
  p.board('back', wood, curve([[-0.745, 0.42, 0], [-0.77, 0.72, 0], [-0.76, 0.8, 0], [-0.64, 0.79, 0], [-0.46, 0.71, 0], [-0.22, 0.66, 0], [0.02, 0.655, 0], [0.16, 0.62, 0], [0.2, 0.55, 0], [0.24, 0.42, 0]], 70).map(([x, y]) => [x, y]), -0.29, 0.034, [], 0.006);
  p.board('pad', p.cover, curve([[-0.7, 0.44, 0], [-0.715, 0.7, 0], [-0.62, 0.72, 0], [-0.45, 0.65, 0], [-0.22, 0.605, 0], [0.02, 0.6, 0], [0.12, 0.56, 0], [0.17, 0.44, 0]], 60).map(([x, y]) => [x, y]), -0.27, 0.045, [], 0.012);
  p.cyl('bolster', p.cover, -0.575, 0.525, 0, 0.078, 0.5, 28).rotation.x = PI / 2;
  for (const sz of SIDES) {
    const cap = p.lathe('boss', p.m.brass, [[0, 0], [0.036, 0], [0.03, 0.007], [0.012, 0.011], [0, 0.016]], -0.575, 0.525, sz * 0.25, 24);
    cap.rotation.x = sz * PI / 2;
    for (const [x, y, r] of [[-0.862, 0.892, 0.026], [0.86, 0.672, 0.022]]) {
      const eye = p.lathe('boss', p.m.brass, [[0, 0], [r, 0], [r * 0.8, 0.006], [0, 0.009]], x, y, sz * 0.308, 20);
      eye.rotation.x = sz * PI / 2;
    }
    for (const [x, o] of [[-0.56, -1], [0.56, 1]]) {
      p.level('leg', wood, curve([[x, 0.37, sz * 0.272], [x + o * 0.03, 0.24, sz * 0.272], [x + o * 0.1, 0.11, sz * 0.272], [x + o * 0.2, 0.05, sz * 0.272]], 16), { w: 0.046, t: 0.046, up: [0, 0, 1], corner: 0.4 });
      p.level('leg', wood, [[x + o * 0.2, 0.058, sz * 0.272], [x + o * 0.215, 0.03, sz * 0.272]], { w: 0.075, t: 0.05, corner: 0.5 });
      p.egg('cap', p.m.brass, x + o * 0.222, 0.026, sz * 0.272, 0.036, 0.026, 0.03, 16);
    }
  }
  return p.finish({
    seat: { y: 0.44, x: 0, z: 0.05, width: 1.1, depth: 0.52, frontZ: 0.262, backHeight: 0.66, sink: 0.02 },
    sitters: [-0.2, 0.32],
    recline: { x: -0.38, z: 0, yaw: LENGTHWISE, width: 0.5, depth: 1.1, backPitch: 0.35, backHeight: 0.97 },
    rest: [backRest([-0.25, 0.54, -0.25], 0.7, 0.14, 0)],
  });
}

const DIVAN = sofa('ottoman_divan', {
  form: 'platform', label: 'Ottoman divan', factory: 'createOttomanDivan', eraStart: 1600, eraEnd: 1920, culture: ['ottoman', 'turkish'], style: 'ottoman',
  status: 'reconstruction', seatY: 0.352, dims: { w: 2.3, d: 0.9, h: 0.76, basis: 'est', src: 'VAM_O49426' }, materials: ['walnut', 'wool', 'cotton'],
  mass: { value: 77, lo: 50, hi: 116, basis: 'calc', src: 'DESIGN' }, src: ['VAM_O49426', 'DESIGN'],
  body: timber('walnut', { deck: { fill: 0.5 }, plinth: { fill: 0.16 }, carcass: { fill: 0.07 }, mattress: { density: 90 }, cushion: { density: 70 }, bolster: { density: 85 }, piping: { density: 300 }, band: { density: 250 } }),
  note: 'Uncertain: no measured divan was found. Built from daybed proportions with the seat at 0.30 to 0.40 m; stands against a wall in use.',
});

/**
 * Low timber platform along a wall, its front framed in shallow arched panels, under a piped
 * mattress whose woven border hangs over the edge; heavy cushions lean on the wall and a
 * gathered bolster closes each end.
 */
export function createOttomanDivan(K, parent, opts = {}) {
  const p = startPiece(K, parent, 'OttomanDivan', DIVAN, opts, { wood: 'walnut', cover: 'bookOxblood' });
  const { wood, cover } = p;
  const ochre = K.swatch('ochre', { roughness: 0.9 });
  const pale = K.swatch('parchment', { roughness: 0.9 });
  const [hw, front, back] = [1.15, 0.45, -0.45];

  // Platform: plinth set back, framed front, oversailing seat board.
  p.rbox('plinth', wood, 0, 0.022, -0.015, 2.24, 0.044, 0.84, { radius: 0.004 });
  p.rbox('carcass', wood, 0, 0.12, -0.035, 2.25, 0.16, 0.78, { radius: 0.004 });
  p.rbox('deck', wood, 0, 0.211, 0, 2 * hw, 0.026, front - back, { radius: 0.009 });
  const bays = 6;
  const bay = 2.25 / bays;
  const face = 0.396;
  p.rbox('frame', wood, 0, 0.058, face, 2.25, 0.028, 0.026, { radius: 0.004 });
  for (let i = 0; i <= bays; i++) p.rbox('frame', wood, Math.max(-1.108, Math.min(1.108, (i - bays / 2) * bay)), 0.125, face, 0.034, 0.15, 0.026, { radius: 0.004 });
  // Each bay is a rail cut to a flat four-centred arch.
  for (let i = 0; i < bays; i++) {
    const c = (i - (bays - 1) / 2) * bay;
    const w = bay / 2 - 0.012;
    const arch = curve([[-w, 0.13, 0], [-w * 0.8, 0.158, 0], [-w * 0.4, 0.174, 0], [0, 0.186, 0], [w * 0.4, 0.174, 0], [w * 0.8, 0.158, 0], [w, 0.13, 0]], 24).map(([x, y]) => [c + x, y]);
    p.board('frame', wood, [[c - w, 0.199], ...arch, [c + w, 0.199]], face, 0.022, [], 0.003);
  }

  // Mattress: slightly hollowed where people sit, crisp at its piped edges.
  const [mw, mh, md] = [2.26, 0.128, 0.885];
  const seats = [-0.58, 0, 0.58];
  const sag = (x, z) => 0.012 * seats.reduce((v, c) => v + bump(x, c, 0.2), 0) * bump(z, 0.06, 0.26);
  const lie = ([x, y, z]) => [x, y - sag(x, z) * Math.max(0, (y - 0.224) / mh), z];
  p.cushion('mattress', cover, [0, 0.224, 0.003], [mw, mh, md], { radius: 0.02, crown: 0.012, belly: 0.007, detail: 4, bend: lie });
  const edge = (y) => filleted([[mw / 2, y, md / 2], [mw / 2, y, -md / 2], [-mw / 2, y, -md / 2], [-mw / 2, y, md / 2]], 0.022, { closed: true, steps: 4 }).map(([x, , z]) => [x, y, z + 0.003]);
  for (const y of [0.224 + 0.008, 0.224 + mh - 0.006]) p.sweep('piping', ochre, edge(y), { r: 0.0065, segments: 8, closed: true });

  // Woven border: one cloth over the front edge, with two pale guard stripes and a cut fringe.
  const drop = (v) => curveAt([[0.17, 0.3685], [0.33, 0.3665], [0.425, 0.3585], [0.4585, 0.334], [0.462, 0.27], [0.4615, 0.2]], v);
  const cloth = (from, to, lift) => (u, v) => { const [z, y] = drop(mix(from, to, v)); const x = mix(-0.72, 0.72, u); const k = Math.min(1, v * 3 + from * 3); return [x, y - sag(x, z) * (y > 0.35 ? 1 : 0) + (y > 0.35 ? lift : 0), z + (y > 0.35 ? 0 : lift) + 0.0015 * Math.sin(x * 21) * k * (y < 0.33 ? 1 : 0)]; };
  p.shell('band', ochre, cloth(0, 1, 0), { nu: 48, nv: 26, thickness: 0.004 });
  for (const [a, b] of [[0.08, 0.13], [0.46, 0.5], [0.86, 0.9]]) p.shell('band', pale, cloth(a, b, 0.0032), { nu: 48, nv: 3, thickness: 0.003 });
  for (const [a, b] of [[0.2, 0.38], [0.6, 0.78]]) p.shell('band', cover, cloth(a, b, 0.0032), { nu: 48, nv: 8, thickness: 0.003 });
  for (let i = 0; i < 48; i++) { const x = -0.705 + (i * 1.41) / 47; p.sweep('band', pale, [[x, 0.204, 0.4612], [x + 0.002 * Math.sin(i * 2.1), 0.176, 0.4618]], { r: (u) => 0.0042 + 0.0014 * u, segments: 6 }); }

  // Back cushions: stuffed hard, slumped a little on their feet, ears pulled out by the seams.
  const [cw, ch, cd] = [0.558, 0.41, 0.17];
  for (let i = 0; i < 4; i++) {
    const sway = [0.012, -0.008, 0.006, -0.014][i];
    const g = p.fixedGroup('cushionFrame', (i - 1.5) * 0.548, 0.35, -0.305);
    g.rotation.set(-0.2, 0, sway);
    const at = p.on(g);
    const stuffed = ([x, y, z]) => {
      const [a, b] = [(2 * x) / cw, (2 * y) / ch - 1];
      const full = Math.max(0, 1 - a ** 4) * Math.max(0, 1 - b ** 4);
      const slump = 1 + 0.16 * Math.max(0, -b) - 0.12 * Math.max(0, b);
      const pinch = 1 - 0.45 * Math.max(Math.abs(a), Math.abs(b)) ** 7;
      return [x * (1 - 0.035 * (1 - b * b)) , y - 0.018 * (1 - a * a) * Math.max(0, b), z * slump * pinch * (0.82 + 0.3 * full)];
    };
    at.cushion('cushion', i % 2 ? K.m.bookOlive : cover, [0, 0, 0], [cw, ch, cd], { radius: 0.05, crown: 0, detail: 3, bend: stuffed });
    // A woven stripe down each side of the face.
    for (const sx of SIDES) {
      for (const [x0, x1, m] of [[0.165, 0.215, ochre], [0.176, 0.182, pale], [0.198, 0.204, pale]]) {
        const lift = m === ochre ? 0.0022 : 0.0042;
        at.shell('band', m, (u, v) => { const x = sx * mix(x0, x1, u); const y = mix(0.035, ch - 0.035, v); const q = stuffed([x, y, cd / 2]); return [q[0], q[1], q[2] + lift]; }, { nu: 2, nv: 14, thickness: 0.003 });
      }
    }
  }
  // End bolsters lie heavy: flat underneath, gathered to a button at each end.
  for (const sx of SIDES) {
    const [bx, r, half] = [sx * 1.015, 0.098, 0.285];
    p.loft('bolster', K.m.bookOlive, (u, v) => {
      const t = 2 * u - 1;
      const z = half * Math.sign(t) * (1 - (1 - Math.abs(t)) ** 1.7);
      const e = Math.max(0, (Math.abs(z) - 0.225) / 0.06);
      const k = Math.sqrt(Math.max(0.02, 1 - e * e));
      const a = v * 2 * PI;
      const gather = 1 - 0.05 * Math.min(1, e * 1.4) * (0.5 + 0.5 * Math.cos(a * 12));
      const y = r * k * gather * Math.sin(a);
      return [bx + r * k * gather * Math.cos(a) * (1.06 + 0.1 * Math.max(0, -Math.sin(a))), Math.max(-0.068, y) + 0.418, 0.085 + z];
    }, { nu: 30, nv: 48 });
    for (const sz of SIDES) {
      const knob = p.lathe('piping', ochre, [[0, 0], [0.016, 0], [0.013, 0.007], [0, 0.01]], bx, 0.42, 0.085 + sz * (half + 0.0005), 16);
      knob.rotation.x = sz * PI / 2;
      p.sweep('band', ochre, Array.from({ length: 40 }, (_, i) => { const a = (i / 40) * 2 * PI; return [bx + (r + 0.0005) * Math.cos(a) * (1.06 + 0.1 * Math.max(0, -Math.sin(a))), Math.max(-0.0675, r * 1.004 * Math.sin(a)) + 0.418, 0.085 + sz * 0.17]; }), { w: 0.03, t: 0.0035, corner: 0.4, closed: true, up: [0, 0, 1], segments: 8 });
    }
  }
  return p.finish({
    seat: { y: 0.352, z: -0.06, width: 1.78, depth: 0.68, frontZ: 0.46, backPitch: 0.2, backHeight: 0.75, armHeight: 0.515, sink: 0.04 },
    sitters: seats,
    rest: [backRest([0.02, 0.56, -0.24], 2.14, 0.3, 0.2), ...SIDES.map((sx) => armRest([sx * 1.015, 0.516, 0.085], 0.12, 0.36, 'elbow'))],
  });
}

const CHARPAI = sofa('charpai', {
  form: 'platform', label: 'Charpai', factory: 'createCharpai', eraStart: 1700, eraEnd: null, culture: ['south_asian', 'indian'], style: 'lacquered',
  status: 'original', seatY: 0.41, dims: { w: 1.8, d: 1.8, h: 0.6, basis: 'est', src: 'VAM_O129900', range: { w: [1.6, 2.1], d: [0.95, 1.95], h: [0.48, 0.68] } }, materials: ['teak', 'cotton'],
  mass: { value: 43, lo: 28, hi: 65, basis: 'calc', src: 'DESIGN' }, src: ['VAM_O451400', 'VAM_O129900'],
  body: timber('teak', { web: { density: 420 }, cord: { density: 420 }, bolster: { density: 90 }, quilt: { density: 90 } }),
  note: 'Legs 0.44 m high and 0.142 m thick are recorded; the made-up size of 1.80 by 1.80 by 0.60 m is a museum estimate.',
});

/** String bed on four fat lacquered legs, laced tight along its foot. */
export function createCharpai(K, parent, opts = {}) {
  const p = startPiece(K, parent, 'Charpai', CHARPAI, opts, { wood: 'ember.shaded', cover: 'parchment' });
  const { wood } = p;
  const leg = [[0, 0], [0.036, 0], [0.046, 0.02], [0.03, 0.05], [0.052, 0.09], [0.071, 0.17], [0.058, 0.23], [0.034, 0.262], [0.05, 0.285], [0.05, 0.3], [0.056, 0.31], [0.056, 0.405], [0.046, 0.415], [0.03, 0.425], [0.012, 0.44], [0, 0.44]];
  const [x, z] = [0.829, 0.829];
  const dark = p.m.walnut;
  for (const sx of SIDES) {
    for (const sz of SIDES) {
      p.lathe('leg', wood, leg, sx * x, 0, sz * z, 28);
      for (const y of [0.09, 0.28]) p.lathe('leg', K.swatch('ochre', { roughness: 0.4 }), [[0.03, -0.006], [0.0545, -0.006], [0.0545, 0.006], [0.03, 0.006], [0.03, -0.006]], sx * x, y, sz * z, 28);
    }
    p.rod('pole', dark, [sx * x, 0.355, -z], [sx * x, 0.355, z], 0.026, 16);
    p.rod('pole', dark, [-x, 0.372, sx * z], [x, 0.372, sx * z], 0.026, 16);
  }
  // Web stops short of the foot pole; lacing pulls it taut.
  p.shell('web', p.cover, (u, v) => { const [a, b] = [2 * u - 1, 2 * v - 1]; return [mix(-0.828, 0.63, u), 0.392 - 0.03 * (1 - a * a) * (1 - b * b), 0.815 * b]; }, { nu: 16, nv: 16, thickness: 0.018 });
  p.rod('cord', p.cover, [0.63, 0.392, -0.79], [0.63, 0.392, 0.79], 0.014, 12);
  for (let i = 0; i < 13; i++) {
    const a = -0.74 + (i * 1.48) / 13;
    p.rod('cord', p.cover, [0.63, 0.394, a], [0.829, 0.38, a + 0.057], 0.0055, 8);
    p.rod('cord', p.cover, [0.829, 0.38, a + 0.057], [0.63, 0.394, a + 0.114], 0.0055, 8);
  }
  p.cushion('quilt', K.swatch('slate', { roughness: 0.9 }), [-0.36, 0.392, 0], [0.62, 0.032, 1.46], { radius: 0.014, crown: 0.004 });
  p.cushion('bolster', K.swatch('umber', { roughness: 0.9 }), [-0.6, 0.425, 0], [0.2, 0.172, 1.0], { radius: 0.082, crown: 0.004 });
  return p.finish({
    seat: { y: 0.375, x: 0.2, z: 0.6, width: 1.2, depth: 1.5, frontZ: 0.855, sink: 0.05 },
    sitters: [-0.08, 0.44],
    recline: { x: -0.2, z: 0, yaw: LENGTHWISE, width: 0.7, depth: 1.3 },
  });
}

// ── Garden, church and the modern interior ───────────────────────────────────

const IRON = sofa('iron_garden_bench', {
  form: 'frame', label: 'Cast-iron garden bench', factory: 'createIronGardenBench', eraStart: 1845, eraEnd: 1910, culture: ['english'], style: 'victorian',
  status: 'original', seatY: 0.443, dims: { w: 1.928, d: 0.58, h: 0.87, basis: 'rec', src: 'VAM_O373910' }, materials: ['castIron', 'oak'],
  mass: { value: 78, lo: 51, hi: 117, basis: 'calc', src: 'DESIGN' }, src: ['VAM_O373910', 'VAM_O59296'],
  body: metalwork('castIron', { slat: { material: 'oak' } }),
  note: 'Uncertain depth: only the 0.405 m seat is recorded; 0.58 m over the splayed feet is assumed. A recorded cast-iron chair averages 118 kg per cubic metre.',
});

/** Fern fronds cast in iron arch along the back and curl into the ends; oak slats to sit on. */
export function createIronGardenBench(K, parent, opts = {}) {
  const p = startPiece(K, parent, 'IronGardenBench', IRON, opts, { wood: 'oak', metal: 'castIron' });
  const iron = p.metal;
  const lean = (y) => -0.185 - 0.2 * Math.max(0, y - 0.43);
  for (const x of [-0.93, 0, 0.93]) {
    const end = x !== 0;
    p.sweep('casting', iron, curve([[x, 0.012, -0.258], [x, 0.14, -0.215], [x, 0.3, -0.175], [x, 0.43, -0.185], [x, 0.63, lean(0.63)], [x, 0.84, lean(0.84)]], 24), { w: 0.034, t: 0.022, corner: 0.6, up: Z, cap: 0.008 });
    p.sweep('casting', iron, curve([[x, 0.012, 0.266], [x, 0.1, 0.225], [x, 0.24, 0.195], [x, 0.36, 0.215], [x, 0.418, 0.185]], 20), { w: 0.034, t: 0.024, corner: 0.6, up: Z, cap: 0.008 });
    p.sweep('casting', iron, [[x, 0.409, -0.19], ...Array.from({ length: 5 }, (_, i) => [x, 0.405 + 0.004 * Math.abs(i - 1.6), -0.148 + i * 0.084]), [x, 0.4146, 0.2]], { w: 0.03, t: 0.026, corner: 0.6 });
    for (const z of [-0.258, 0.266]) p.lathe('casting', iron, [[0, 0], [0.028, 0], [0.024, 0.012], [0.012, 0.024], [0, 0.026]], x, 0, z, 16);
    if (!end) continue;
    // End frond: the arm springs from the back and rolls under at the front.
    p.sweep('casting', iron, curve([[x, 0.64, -0.225], [x, 0.675, -0.05], [x, 0.655, 0.13], [x, 0.585, 0.205], [x, 0.525, 0.165], [x, 0.545, 0.12], [x, 0.578, 0.135]], 34), { w: 0.036, t: 0.017, corner: 0.6, up: [0, 1, 0.001], cap: 0.006 });
    for (let i = 0; i < 4; i++) {
      const z = -0.14 + i * 0.08;
      p.sweep('leaf', iron, curve([[x, 0.415, z - 0.03], [x, 0.53, z - 0.025], [x, 0.655 - 0.01 * i * (i > 2 ? 2 : 0), z + 0.03]], 10), { w: (u) => 0.012 + 0.012 * bump(u, 0.55, 0.3), t: (u) => 0.012 + 0.026 * bump(u, 0.55, 0.28), corner: 0.8, up: Z });
    }
  }
  p.sweep('casting', iron, [[-0.95, 0.47, lean(0.47)], [0.95, 0.47, lean(0.47)]], { w: 0.02, t: 0.024, corner: 0.6 });
  // Seven interlaced arches with a frond in each.
  const n = 7;
  const w = 1.86 / n;
  for (let i = 0; i < n; i++) {
    const c = (i - (n - 1) / 2) * w;
    p.sweep('casting', iron, curve([[c - w * 0.5, 0.475, lean(0.475)], [c - w * 0.47, 0.66, lean(0.66)], [c - w * 0.26, 0.815, lean(0.815)], [c, 0.86, lean(0.86)], [c + w * 0.26, 0.815, lean(0.815)], [c + w * 0.47, 0.66, lean(0.66)], [c + w * 0.5, 0.475, lean(0.475)]], 30), { w: 0.016, t: 0.02, corner: 0.7, up: Z });
    p.sweep('leaf', iron, [[c, 0.475, lean(0.475)], [c, 0.65, lean(0.65)], [c, 0.8, lean(0.8)]], { w: (u) => 0.012 + 0.02 * bump(u, 0.55, 0.28), t: 0.012, corner: 0.8, up: Z });
    for (const sx of SIDES) {
      for (const [y0, y1, reach] of [[0.5, 0.63, 0.32], [0.6, 0.735, 0.24]]) {
        p.sweep('leaf', iron, curve([[c, y0, lean(y0)], [c + sx * w * reach * 0.55, mix(y0, y1, 0.6), lean(mix(y0, y1, 0.6))], [c + sx * w * reach, y1, lean(y1)]], 8), { w: (u) => 0.009 + 0.024 * bump(u, 0.6, 0.3), t: 0.011, corner: 0.8, up: Z });
      }
    }
  }
  for (let i = 0; i < 5; i++) p.rbox('slat', p.wood, 0, 0.429 + 0.004 * Math.abs(i - 1.6), -0.148 + i * 0.084, 1.9, 0.024, 0.066, { radius: 0.008 });
  return p.finish({
    seat: { y: 0.443, z: 0.02, width: 1.8, depth: 0.405, frontZ: 0.222, backPitch: 0.2, backHeight: 0.87, armHeight: 0.68 },
    sitters: sitters(3, 1.74),
    rest: [...armRests([0.93, 0.68, -0.03], 0.034, 0.18)],
  });
}

const PEW = sofa('church_pew', {
  form: 'frame', label: 'Church pew', factory: 'createChurchPew', eraStart: 1840, eraEnd: 1910, culture: ['english'], style: 'gothic_revival',
  status: 'original', seatY: 0.44, dims: { w: 2.73, d: 0.508, h: 0.838, basis: 'rec', src: 'VAM_O371991' }, materials: ['oak'],
  mass: { value: 73, lo: 47, hi: 110, basis: 'calc', src: 'DESIGN' }, src: ['VAM_O371991'], body: timber('oak'),
  note: 'Seat height assumed. Pews were fixed to the floor; this one also stands free.',
});

/** Long bench between shaped ends, with a ledge behind for the next row's books. */
export function createChurchPew(K, parent, opts = {}) {
  const p = startPiece(K, parent, 'ChurchPew', PEW, opts, { wood: 'oak' });
  const { wood } = p;
  for (const sx of SIDES) {
    const g = p.fixedGroup('endFrame', sx * 1.338, 0, 0);
    g.rotation.y = -PI / 2;
    const at = p.on(g);
    // End board in (z, y): square foot, hollowed knee, shouldered elbow and a pointed head.
    const profile = curve([[0.225, 0.075], [0.21, 0.2], [0.16, 0.34], [0.175, 0.45], [0.205, 0.56], [0.17, 0.625], [0.08, 0.64], [-0.03, 0.68], [-0.09, 0.765], [-0.15, 0.838]].map(([z, y]) => [z, y, 0]), 50).map(([z, y]) => [z, y]);
    at.board('end', wood, [[0.248, 0], [0.248, 0.075], ...profile, [-0.2, 0.838], [-0.23, 0.8], [-0.23, 0.075], [-0.244, 0.075], [-0.244, 0]], 0, 0.054, [], 0.008);
    at.board('end', wood, outline(Array.from({ length: 16 }, (_, i) => { const a = (i / 16) * 2 * PI; const r = 0.058 + 0.014 * Math.cos(4 * a); return [0.02 + r * Math.cos(a), 0.4 + r * Math.sin(a)]; }), 64), sx * 0.0295, 0.012, [], 0.004);
  }
  p.rbox('seat', wood, 0, 0.424, 0.0, 2.64, 0.032, 0.37, { radius: 0.01 });
  p.rbox('support', wood, 0, 0.21, 0.02, 0.04, 0.4, 0.28, { radius: 0.004 });
  const back = p.fixedGroup('backFrame', 0, 0.42, -0.172);
  back.rotation.x = -0.1;
  const at = p.on(back);
  at.rbox('back', wood, 0, 0.17, 0, 2.64, 0.36, 0.018, { radius: 0.003 });
  at.rbox('rail', wood, 0, 0.372, 0, 2.64, 0.052, 0.036, { radius: 0.01 });
  for (let i = -2; i <= 2; i++) at.rbox('rail', wood, i * 0.528, 0.17, 0.006, 0.05, 0.36, 0.022, { radius: 0.004 });
  p.rbox('ledge', wood, 0, 0.732, -0.246, 2.6, 0.02, 0.066, { radius: 0.004 });
  p.rbox('rail', wood, 0, 0.1, -0.15, 2.64, 0.12, 0.026, { radius: 0.004 });
  return p.finish({
    seat: { y: 0.44, z: -0.035, width: 2.62, depth: 0.37, frontZ: 0.185, backPitch: 0.1, backHeight: 0.838, armHeight: 0.64 },
    sitters: sitters(4, 2.62),
    rest: [backRest([0.26, 0.62, -0.18], 2.5, 0.3, 0.1), ...armRests([1.338, 0.64, 0.09], 0.05, 0.12)],
  });
}

const TUBE = sofa('tube_chaise', {
  label: 'Tubular-steel reclining chaise', factory: 'createTubeChaise', eraStart: 1928, eraEnd: null, culture: ['french'], style: 'international',
  status: 'original', seatY: 0.386, dims: { w: 1.584, d: 0.584, h: 0.67, basis: 'rec', src: 'MOMA2796' }, materials: ['steel', 'leather', 'polyurethaneFoam'],
  mass: { value: 27, lo: 17.5, hi: 41, basis: 'calc', src: 'DESIGN' }, src: ['MOMA2796'],
  body: metalwork('steel', { tube: { material: 'steel', fill: tubeFill(0.024, 0.0025) }, mattress: { density: 160 }, roll: { density: 140 }, pad: { material: 'rubber' }, base: { material: 'steel', fill: 0.32 } }),
  note: 'Seat height read at the hip fold and assumed.',
});

/** Body-shaped frame on a tubular arc that slides over a black base to any recline. */
export function createTubeChaise(K, parent, opts = {}) {
  const p = startPiece(K, parent, 'TubeChaise', TUBE, opts, { metal: 'chrome', cover: 'leather' });
  const R = 0.93;
  const centre = [0, 1.196];
  const arcY = (x) => centre[1] - Math.sqrt(R * R - x * x);
  // Base: two crossbars on splayed legs, tied by one low beam.
  const dark = p.m.castIron;
  for (const sx of SIDES) {
    const x = sx * 0.36;
    p.sweep('base', dark, [[x, arcY(x) - 0.036, -0.282], [x, arcY(x) - 0.036, 0.282]], { w: 0.05, t: 0.028, corner: 0.8, cap: 0.01 });
    for (const sz of SIDES) {
      p.level('base', dark, curve([[x, arcY(x) - 0.03, sz * 0.21], [x + sx * 0.012, 0.16, sz * 0.225], [x + sx * 0.05, 0, sz * 0.262]], 12), { w: [0.06, 0.044, 0.03], t: [0.04, 0.032, 0.026], corner: 0.8 });
      p.cyl('pad', p.m.rubber, x, arcY(x) - 0.016, sz * 0.235, 0.019, 0.05, 16).rotation.x = PI / 2;
    }
    p.sweep('base', dark, [[x, 0.2, -0.22], [x, 0.2, 0.22]], { w: 0.044, t: 0.024, corner: 0.8 });
  }
  p.sweep('base', dark, [[-0.37, 0.2, 0], [0.37, 0.2, 0]], { w: 0.05, t: 0.026, corner: 0.8 });
  // Everything above turns about the centre of the arc.
  const tilt = p.moving('recliner', centre[0], centre[1], 0);
  const at = p.on(tilt);
  const rel = (list, z) => list.map(([x, y]) => [x - centre[0], y - centre[1], z]);
  const contour = [[-0.785, 0.612], [-0.45, 0.465], [-0.17, 0.352], [-0.1, 0.338], [-0.02, 0.36], [0.29, 0.545], [0.36, 0.566], [0.43, 0.548], [0.78, 0.394]];
  const line = curve(contour.map(([x, y]) => [x, y, 0]), 60).map(([x, y]) => [x, y]);
  for (const sz of SIDES) {
    // The arc runs until it meets the body frame at the shoulders and the calves.
    at.sweep('tube', p.metal, arc([0, 0, sz * 0.249], [0, -1, 0], [1, 0, 0], R, -Math.asin(0.69 / R), Math.asin(0.592 / R), 44), { r: 0.012, segments: 14 });
    at.sweep('tube', p.metal, rel(line, sz * 0.265), { r: 0.0095, segments: 12 });
  }
  for (const [x, y] of [[-0.785, 0.612], [0.78, 0.394], [-0.1, 0.328], [0.36, 0.556], [-0.688, 0.566], [0.592, 0.474]]) at.sweep('tube', p.metal, rel([[x, y], [x, y]], 0).map(([a, b], i) => [a, b, i ? 0.27 : -0.27]), { r: 0.0095, segments: 12 });
  at.shell('mattress', p.cover, (u, v) => { const [x, y] = line[Math.min(60, Math.round(v * 60))]; return [x - centre[0], y - centre[1] + 0.028, mix(-0.246, 0.246, u)]; }, { nu: 6, nv: 60, thickness: (u) => 0.04 * Math.max(0.55, (1 - Math.abs(2 * u - 1) ** 10) ** 0.5) });
  at.cushion('roll', p.m.rubber, [-0.625 - centre[0], 0.573 - centre[1], 0], [0.16, 0.088, 0.44], { radius: 0.042, crown: 0.004, bend: ([x, y, z]) => [x, y - 0.44 * (x + 0.625), z] });
  const piece = p.finish({
    seat: { node: tilt, y: 0.385, x: -0.1, z: 0, yaw: LENGTHWISE, width: 0.49, depth: 0.5, frontZ: 0.25, pitch: 0.53, backPitch: 1.16, sink: 0.01 },
    sitters: [[-0.1, 0, LENGTHWISE]],
    rest: [
      { kind: 'back', node: tilt, at: [-0.35, 0.47, 0], y: [Math.sin(0.4), Math.cos(0.4), 0], z: [Math.cos(0.4), -Math.sin(0.4), 0], width: 0.49, depth: 0.6 },
      { kind: 'head', node: tilt, at: [-0.625, 0.675, 0], y: [Math.sin(0.41), Math.cos(0.41), 0], z: [Math.cos(0.41), -Math.sin(0.41), 0], width: 0.4, depth: 0.12 },
      { kind: 'foot', node: tilt, at: [0.6, 0.49, 0], y: [Math.sin(0.41), Math.cos(0.41), 0], z: [Math.cos(0.41), -Math.sin(0.41), 0], width: 0.45, depth: 0.3 },
    ],
    // Positive angles lift the feet and lay the head back.
    api: { setRecline: (angle) => { tilt.rotation.z = Math.max(-0.2, Math.min(0.24, angle)); } },
    anchors: { recliner: tilt },
    info: { reclineRange: [-0.2, 0.24] },
  });
  return piece;
}

const STEEL = sofa('steel_daybed', {
  form: 'platform', label: 'Tufted steel-legged daybed', factory: 'createSteelDaybed', eraStart: 1930, eraEnd: null, culture: ['german'], style: 'international',
  status: 'original', seatY: 0.39, dims: { w: 1.98, d: 0.99, h: 0.635, basis: 'spec', src: 'DWRCOUCH' }, materials: ['stainlessSteel', 'mahogany', 'leather', 'polyurethaneFoam'],
  mass: { value: 38.1, lo: 27, hi: 52, basis: 'spec', src: 'DWRCOUCH' }, src: ['DWRCOUCH', 'MOMA3521'],
  body: timber('mahogany', { pad: { density: 100 }, bolster: { density: 65 }, leg: { material: 'stainlessSteel', fill: 0.3 }, strap: { material: 'leather' } }),
  note: 'The museum example, without its bolster, is 0.286 m high.',
});

/** Quilted leather slab on a timber frame and four steel posts, with one loose bolster. */
export function createSteelDaybed(K, parent, opts = {}) {
  const p = startPiece(K, parent, 'SteelDaybed', STEEL, opts, { wood: 'mahogany', cover: 'leather' });
  for (const sx of SIDES) {
    p.rbox('frame', p.wood, sx * 0.957, 0.25, 0, 0.05, 0.068, 0.94, { radius: 0.006 });
    p.rbox('frame', p.wood, 0, 0.25, sx * 0.457, 1.87, 0.068, 0.05, { radius: 0.006 });
    for (const sz of SIDES) p.cylOn('leg', p.m.chrome, sx * 0.85, 0, sz * 0.448, 0.0185, 0.24, 18);
  }
  for (let i = 0; i < 5; i++) p.sweep('strap', p.m.rubber, [[(i - 2) * 0.35, 0.279, -0.45], [(i - 2) * 0.35, 0.279, 0.45]], { w: 0.05, t: 0.004, corner: 0.5 });
  p.cushion('pad', p.cover, [0, 0.283, 0], [1.98, 0.107, 0.985], { radius: 0.03, crown: 0.003, belly: 0.003, tuft: { nx: 12, nz: 6, depth: 0.025 } });
  p.cyl('bolster', p.cover, -0.83, 0.503, 0, 0.115, 0.86, 32).rotation.x = PI / 2;
  for (const sz of SIDES) {
    const end = p.lathe('bolster', p.cover, [[0, 0], [0.115, 0], [0.1, 0.012], [0, 0.018]], -0.83, 0.503, sz * 0.43, 32);
    end.rotation.x = sz * PI / 2;
    p.ring('strap', p.cover, -0.83, 0.503, sz * 0.26, 0.115, 0.005, 32).rotation.x = 0;
  }
  return p.finish({
    seat: { y: 0.385, x: 0.14, z: 0.2, width: 1.6, depth: 0.95, frontZ: 0.49, sink: 0.03 },
    sitters: [-0.38, 0.18, 0.72],
    recline: { x: -0.42, z: 0, yaw: LENGTHWISE, width: 0.8, depth: 1.4 },
    rest: [armRest([-0.83, 0.618, 0.1], 0.1, 0.6, 'elbow')],
  });
}

const CHESTERFIELD = sofa('chesterfield', {
  form: 'upholstered', label: 'Chesterfield sofa', factory: 'createChesterfield', eraStart: 1840, eraEnd: null, culture: ['british'], style: 'club',
  status: 'original', seatY: 0.44, dims: { w: 1.94, d: 0.93, h: 0.7, basis: 'spec', src: 'HABITATCHESTERFIELD' }, materials: ['leather', 'beech', 'polyurethaneFoam'],
  mass: { value: 60, lo: 44, hi: 80, basis: 'spec', src: 'HABITATCHESTERFIELD' }, src: ['HABITATCHESTERFIELD'],
  body: timber('beech', { wrap: { density: 100 }, roll: { density: 80 }, quilting: { density: 70 }, deck: { density: 95 }, cushion: { density: 45 }, button: { density: 300 }, facing: { density: 200 } }),
});

/** Arms and back at one height under a continuous roll, buttoned deep in diamonds. */
export function createChesterfield(K, parent, opts = {}) {
  const p = startPiece(K, parent, 'Chesterfield', CHESTERFIELD, opts, { wood: 'ebony', cover: 'leather' });
  const { cover } = p;
  const [ax, bz, r, y] = [0.876, -0.372, 0.092, 0.606];
  const plan = filleted([[ax, 0, 0.45], [ax, 0, bz], [-ax, 0, bz], [-ax, 0, 0.45]], 0.06, { steps: 6 });
  p.sweep('roll', cover, plan.map(([x, , z]) => [x, y, z]), { r, segments: 24, cap: 0.012 });
  p.sweep('wrap', cover, plan.map(([x, , z]) => [x, 0.335, z]), { w: 0.125, t: 0.45, corner: 0.25, cap: 0.012 });
  for (const sx of SIDES) {
    const eye = p.lathe('facing', cover, [[0, 0], [0.078, 0], [0.072, 0.008], [0, 0.01]], sx * ax, y, 0.449, 32);
    eye.rotation.x = PI / 2;
    p.ring('facing', cover, sx * ax, y, 0.454, 0.079, 0.0055, 40).rotation.x = 0;
  }
  p.rbox('deck', cover, 0, 0.21, 0.065, 1.64, 0.2, 0.77, { radius: 0.022 });
  for (let i = -1; i <= 1; i++) p.cushion('cushion', cover, [i * 0.485, 0.305, 0.1], [0.479, 0.128, 0.72], { radius: 0.036, crown: 0.012, belly: 0.004 });
  // Quilted linings: a tufted slab stood on edge against the back and each arm.
  const quilt = (g, width, nx, tall) => {
    const at = p.on(g);
    at.cushion('quilting', cover, [0, -0.03, 0], [width, 0.075, tall], { radius: 0.024, crown: 0.004, tuft: { nx, nz: 3, depth: 0.03, diamond: true } });
    for (let i = 0; i <= nx; i++) for (let k = 1; k < 3; k++) if ((i + k) % 2 === 0 && i > 0 && i < nx) at.egg('button', cover, (i / nx - 0.5) * width, 0.0225, (k / 3 - 0.5) * tall, 0.0095, 0.006, 0.0095, 10);
  };
  const back = p.fixedGroup('quiltFrame', 0, 0.525, bz + 0.062);
  back.rotation.x = PI / 2 - 0.1;
  quilt(back, 1.56, 14, 0.25);
  for (const sx of SIDES) {
    const g = p.fixedGroup('quiltFrame', sx * (ax - 0.062), 0.525, 0.075);
    g.rotation.set(0, -sx * PI / 2, 0);
    const inner = p.fixedGroup('quiltTilt', 0, 0, 0, g);
    inner.rotation.x = PI / 2 - 0.06;
    quilt(inner, 0.74, 6, 0.25);
    for (const z of [0.39, -0.38]) p.lathe('foot', p.wood, [[0, 0], [0.022, 0], [0.034, 0.03], [0.026, 0.055], [0.036, 0.075], [0.036, 0.115], [0, 0.115]], sx * 0.8, 0, z, 18);
  }
  return p.finish({
    seat: { y: 0.442, z: -0.11, width: 1.44, depth: 0.59, frontZ: 0.46, backPitch: 0.1, backHeight: 0.7, armHeight: 0.698, sink: 0.045 },
    sitters: sitters(3, 1.446),
    rest: [backRest([0.05, 0.56, -0.27], 1.4, 0.2, 0.1), ...armRests([ax, 0.698, 0.1], 0.12, 0.6)],
  });
}

const WEDGE = sofa('foam_wedge', {
  form: 'upholstered', label: 'Folded-foam sofa', factory: 'createFoamWedge', eraStart: 1973, eraEnd: null, culture: ['french'], style: 'pop',
  status: 'original', seatY: 0.38, dims: { w: 1.74, d: 1.02, h: 0.7, basis: 'spec', src: 'DWRTOGO' }, materials: ['polyurethaneFoam', 'wool'],
  mass: { value: 21.1, lo: 16, hi: 30, basis: 'spec', src: 'DWRTOGO' }, src: ['DWRTOGO', 'LIGNEROSETTOGO'],
  body: { fallback: 'polyurethaneFoam', mesh: { body: { density: 27.6 }, button: { density: 200 } } },
  note: 'A wider model is published at 1.98 m and 30.0 kg.',
});

/** Foam all through, folded once like a tube of paint and pleated at the crease. */
export function createFoamWedge(K, parent, opts = {}) {
  const p = startPiece(K, parent, 'FoamWedge', WEDGE, opts, { cover: 'umber' });
  // Side view in (z, y) from the front toe up, over the seat fold and round the back.
  const profile = [[0.44, 0.02], [0.485, 0.13], [0.478, 0.26], [0.4, 0.36], [0.26, 0.392], [0.1, 0.385], [-0.02, 0.365], [-0.085, 0.4], [-0.135, 0.52], [-0.21, 0.64], [-0.32, 0.688], [-0.43, 0.63], [-0.5, 0.45], [-0.5, 0.24], [-0.46, 0.06], [-0.38, 0.004], [0, 0.004], [0.36, 0.004]];
  const pleats = 26;
  p.loft('body', p.cover, (u, v) => {
    const [z, y] = curveAt(profile, v, true);
    const [z1, y1] = curveAt(profile, v + 0.002, true);
    const [z0, y0] = curveAt(profile, v - 0.002, true);
    const n = Math.hypot(z1 - z0, y1 - y0);
    // Ends draw in over their last centimetres like a filled sack.
    const s = 2 * u - 1;
    const x = 0.87 * Math.sign(s) * (1 - (1 - Math.abs(s)) ** 1.9);
    const e = Math.max(0, (Math.abs(x) - 0.775) / 0.095);
    const full = 1 - 0.15 * (1 - Math.sqrt(Math.max(0, 1 - e * e)));
    // Pleats run the full width, deepest in the fold.
    const pleat = 0.02 * (y > 0.03 ? 1 : 0) * (0.5 + 0.5 * bump(z, -0.05, 0.3)) * (1 - Math.sqrt(Math.abs(Math.sin(PI * v * pleats))));
    const py = y + ((z1 - z0) / n) * pleat;
    const pz = z - ((y1 - y0) / n) * pleat;
    return [x, Math.max(0, mix(0.2, py, full)), mix(-0.05, pz, full)];
  }, { nu: 44, nv: 260 });
  return p.finish({
    seat: { y: 0.385, z: 0.08, width: 1.5, depth: 0.55, frontZ: 0.48, backPitch: 0.35, backHeight: 0.69, sink: 0.07 },
    sitters: sitters(2, 1.5),
    rest: [backRest([0, 0.55, -0.12], 1.5, 0.24, 0.6)],
  });
}

export const SOFA_FACTORIES = Object.freeze({
  createRomanCouch, createLuohanBed, createCassapanca, createBackedBench, createPanelledSettle, createCamelbackSettee, createCanedDaybed,
  createChaiseLongue, createGrecianCouch, createOttomanDivan, createCharpai, createIronGardenBench, createChurchPew, createTubeChaise,
  createSteelDaybed, createChesterfield, createFoamWedge,
});

export const SOFA_ROWS = Object.freeze(Object.values(ROWS));
