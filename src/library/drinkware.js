/** Table service. All public dimensions and interaction frames are in metres. */
import { createFluidVesselVisual } from '../characters/drinking.js';
import { ease, tau } from '../core/math.js';
import { BEVERAGE_PRESETS, vesselInnerRadiusAt, vesselVolumeAtHeight } from '../kinematics/fluid_dynamics.js';
import { tagProp } from '../validation/spatial_tags.js';
import { tagAnchors } from './anchors.js';
import { bodySpec } from './bodies.js';
import { expose, gripAnchor, seat, uid } from './common.js';
import { finish, glass, patchGeometry, radiiAt, revolveGeometry, smoothProfile, sweepGeometry } from './vessels/forms.js';

// Workshop dimensions in mm, [radius, height] from the foot upwards.
// The interior is independently turned. A two-point bore gives a true
// frustum even if the outside has a rolled shoulder or a recessed foot.
const shapes = {
  demitasse: {
    preset: 'mug', fluid: 'espresso', glaze: 'porcelain_white', accent: 'cobalt',
    wall: [[19,0],[20,1],[20,4],[23,6],[25.5,10],[27,27],[28,45],[28.5,52]],
    bore: [[21,9],[25.5,52]], ear: [29,12,3.1],
    bands: [[11,15,'cobalt'],[42,46,'cobalt',2,10],[48,49.2,'gilt']],
  },
  teacup: {
    preset: 'mug', fluid: 'tea', glaze: 'celadon', accent: 'porcelain_white',
    wall: [[24,0],[25,1],[24,5],[26,7],[32,10],[37,17],[43,32],[47,48],[51,58],[51.6,61]],
    bore: [[28,11],[48.5,61]], ear: [34,16,3.5], reeds: [16,13,46,0.7],
    bands: [[49,54,'porcelain_white',1.6,8],[56,57.2,'gilt']],
  },
  stoneware: {
    preset: 'mug', fluid: 'coffee', glaze: 'enamel_green', accent: 'celadon',
    wall: [[34,0],[35,1],[35,4],[39,7],[40,11],[41,33],[41,68],[42,84],[42,92],[41.5,95]],
    bore: [[35.5,10],[37.5,95]], ear: [52,25,5.6], reeds: [20,14,66,0.85],
    bands: [[9,13,'slip_white'],[71,83,'celadon',3,10],[87,88.5,'ochre']],
  },
  teaGlass: {
    preset: 'tumbler', fluid: 'tea', tint: '#E6ECE5', accent: 'cobalt',
    wall: [[23,0],[24.5,1.5],[24,5],[26.5,10],[28,22],[26.5,33],[22,49],[21.5,57],[24,73],[29.5,87],[30,90]],
    floor: 8, thickness: 1.9, grip: [56,32], reeds: [12,7,33,0.4],
    bands: [[78,79.2,'gilt'],[83,85,'cobalt']],
  },
  latte: {
    preset: 'tumbler', fluid: 'latte', tint: '#CFDFD9', accent: 'turquoise',
    wall: [[28,0],[29.6,1.6],[30.2,9],[31.5,24],[36,72],[39.5,111],[40,116]],
    bore: [[26.8,11],[37.3,116]], grip: [59,74], reeds: [18,8,39,0.55],
    bands: [[12,13.4,'turquoise'],[103,104.2,'gilt']],
  },
  pitcher: {
    preset: 'pitcher', fluid: 'water', tint: '#A4D3C9', accent: 'turquoise',
    wall: [[43,0],[46,1],[49,5],[50,12],[50.3,35],[48,92],[45,151],[44,183],[44.5,196],[44,202]],
    bore: [[46,11],[40.5,202]], grip: [108,108], lip: [16,9], reeds: [16,14,78,1.1],
    bands: [[81,83,'turquoise'],[87,88.5,'gilt']],
  },
  waterCarafe: {
    preset: 'bottle', fluid: 'water', tint: '#A8D5DC', accent: 'turquoise',
    wall: [[38,0],[41,1.4],[44,6],[45,13],[45,51],[43,89],[37,128],[31,162],[29.5,187],
      [30,211],[32,222],[36,231],[37,236]],
    floor: 10, thickness: 2.8, grip: [168,78], lip: [10,7], reeds: [20,12,102,0.8],
    bands: [[193,198,'turquoise'],[201,202.4,'gilt']],
  },
  wineCarafe: {
    preset: 'bottle', fluid: 'wine', tint: '#D6B997', accent: 'gilt',
    wall: [[43,0],[46,1],[52,5],[60,16],[63,32],[61,49],[53,73],[39,98],[29,121],
      [25,147],[24,187],[24.5,221],[27,237],[31,249],[31.5,253]],
    floor: 10, thickness: 2.6, grip: [178,76], lip: [7,6.5], reeds: [12,8,78,0.9],
    bands: [[214,215.4,'gilt'],[219,223,'cobalt'],[226,227.4,'gilt']],
  },
};

const mm = value => value / 1000;
const metric = pairs => pairs.map(([r, y]) => [mm(r), mm(y)]);
const up = [0, 1, 0];
const well = 0.0045;
const lipBevel = (outside, inside) => Math.min(0.001, (outside - inside) * 0.35);

function describe([id, shape]) {
  const { preset, fluid, wall, bore, ear, grip, lip, tint } = shape;
  const kind = lip ? 'carafe' : 'cup';
  const outer = smoothProfile(metric(wall), 0.003);
  const [rimOuterRadius, yMax] = outer.at(-1);
  const inner = bore ? metric(bore) : [
    [radiiAt(outer, mm(shape.floor))[0] - mm(shape.thickness), mm(shape.floor)],
    ...outer.filter(p => p[1] > mm(shape.floor) + 0.0008).map(([r, y]) => [r - mm(shape.thickness), y]),
  ];
  const [rBottom, yMin] = inner[0];
  const rTop = inner.at(-1)[0];
  const gripY = ear ? mm(ear[0] + ear[1] * Math.sin(0.70)) : mm(grip[0]);
  const profile = {
    rBottom, rTop, yMin, yMax, gripY, rimOuterRadius, baseOuterRadius: outer[0][0],
    inner: Object.freeze(inner.map(Object.freeze)),
    spoutRadius: lip ? mm(lip[1]) : 0.006,
    ...(lip && { spoutLocal: Object.freeze([lipBevel(rimOuterRadius, rTop) - rimOuterRadius - mm(lip[0]), yMax, 0]) }),
  };
  profile.capacityMl = vesselVolumeAtHeight(profile, yMax) * 1e6;
  shape.outer = outer;
  return [id, Object.freeze({ id, kind, preset, fluid, profile: Object.freeze(profile),
    height: yMax, capacityMl: profile.capacityMl, material: tint ? 'sodaGlass' : id === 'stoneware' ? 'stoneware' : 'porcelain' })];
}

export const DRINKWARE = Object.freeze(Object.fromEntries(Object.entries(shapes).map(describe)));

function part(K, owner, suffix, geometry, material) {
  const mesh = K.solid(K.mesh(owner, geometry, material));
  mesh.name = owner.name + '.' + suffix;
  if (material.transparent) {
    mesh.renderOrder = 6; // after the drink, its cap and transmitted tea light
    mesh.userData.nxNoOcclude = true;
  }
  return mesh;
}

function shell(K, group, shape, profile, material) {
  const { outer, reeds, bands, lip } = shape;
  const { yMax, yMin, inner, rimOuterRadius, rTop } = profile;
  const foot = outer[0][0], recess = foot - 0.004;
  const bevel = lipBevel(rimOuterRadius, rTop);
  const path = [[0,0.002], [recess - 0.001,0.002], [recess,0.001], [recess,0], [foot,0,foot,1],
    ...outer.slice(1).filter(p => p[1] < yMax - bevel),
    [rimOuterRadius, yMax - bevel], [rimOuterRadius - 0.2 * bevel, yMax - bevel * 0.25],
    [rimOuterRadius - bevel, yMax], [rTop, yMax]];
  const lastOuter = path.length - 2;
  if (lip && inner.length === 2) {
    for (let i = 1; i <= 8; i++) {
      const y = yMax - 0.028 * i / 8;
      path.push([vesselInnerRadiusAt(profile, y), y]);
    }
  }
  path.push(...inner.slice(0, -1).reverse(), [0,yMin]);
  // Draw the entire lip out into a tongue. The bore stays circular below
  // the pour channel and only the outside receives the moulded ribbing.
  function warp(p, row, theta) {
    const y = p[1];
    if (reeds && row <= lastOuter) {
      const [count, low, high, depth] = reeds;
      const t = (y - mm(low)) / mm(high - low);
      if (t > 0 && t < 1) {
        const ridge = mm(depth) * Math.sin(Math.PI * t) ** 2 * (0.5 + 0.5 * Math.cos(count * theta));
        p[0] += ridge * Math.sin(theta);
        p[2] += ridge * Math.cos(theta);
      }
    }
    if (lip) {
      const channel = ease(yMax - 0.028, yMax, y) * Math.max(0, -Math.sin(theta)) ** 20;
      p[0] -= mm(lip[0]) * channel;
    }
  }
  part(K, group, 'body', revolveGeometry(K, path, { segs: 96, warp }), material);
  for (const [i, [low, high, key, drop = 0, count = 0]] of bands.entries()) {
    const band = patchGeometry(K, outer, {
      lower: u => mm(low - drop * Math.cos(tau * count * u)), upper: mm(high),
      lift: 0.00028, sink: 0.00036, warp: (p, _, th) => warp(p, 0, th),
    });
    part(K, group, 'inlay' + i, band, finish(K, key));
  }
}

function handle(K, group, shape, profile, material) {
  const { outer, ear, grip, preset } = shape;
  if (ear) {
    const [y, radius, tube] = ear.map(mm);
    const x = radiiAt(outer, y)[0] + radius + tube - 0.0018;
    const loop = K.ring(group, finish(K, shape.accent), x, y, 0, radius, tube, 48, 14);
    loop.rotation.x = 0;
    loop.name = group.name + '.handle';
    // Two flared roots join the ear to the bowl, following the local wall
    // normal so the collars also sit flush on the steeply flared teacup.
    for (const side of [-1, 1]) {
      const h = y + side * radius * Math.SQRT1_2;
      const wall = radiiAt(outer, h)[0];
      const slope = (radiiAt(outer, h + tube)[0] - radiiAt(outer, h - tube)[0]) / (2 * tube);
      const root = sweepGeometry(K, [
        [wall - 0.001, h + slope * 0.001, 0],
        [wall + 0.001, h - slope * 0.001, 0],
        [x - radius * Math.SQRT1_2, h, 0],
      ], { width: u => tube * (2.75 - 1.25 * u), thick: u => tube * (2.2 - 0.8 * u), radial: 14 });
      part(K, group, side > 0 ? 'upperRoot' : 'lowerRoot', root, material);
    }
    return { x: x + radius * Math.cos(0.70), radius: tube, length: radius * 2 };
  }
  if (preset === 'pitcher') {
    const x = 0.101, radius = 0.011;
    const points = [[43,183],[62,186],[86,181],[99,167],[101,152],[101,108],
      [101,64],[99,48],[87,34],[67,30],[49,33]].map(([a,b]) => [mm(a),mm(b),0]);
    const bar = sweepGeometry(K, points, {
      width: u => 2 * radius * (1 + 0.26 * Math.abs(2 * u - 1) ** 6),
      thick: u => 2 * radius * (1 - 0.45 * Math.abs(2 * u - 1) ** 4), radial: 16,
    });
    part(K, group, 'handle', bar, material);
    return { x, radius, length: mm(grip[1]) };
  }
  return { x: 0, radius: radiiAt(outer, profile.gripY)[0], length: mm(grip[1]) };
}

function tag(owner, material, opts) {
  tagProp(owner, { id: owner.name, com: 'measured', ...bodySpec(owner, { body: { fallback: material } }), ...opts });
}

function makeSaucer(K, parent, name, opts, shape, profile) {
  const saucer = seat(K.dynamic(parent, name + '.saucer'), opts);
  const r = profile.rimOuterRadius + 0.029;
  const seatR = profile.baseOuterRadius + 0.005;
  const path = [[0,0.002], [seatR-0.009,0.002], [seatR-0.007,0], [seatR-0.003,0],
    [seatR,0.001], [r-0.015,0.006], [r-0.002,0.010], [r,0.012], [r-0.001,0.0135],
    [r-0.005,0.0135], [r-0.016,0.010], [seatR+0.004,0.006], [seatR,well], [0,well]];
  part(K, saucer, 'dish', revolveGeometry(K, path, { segs: 80 }), finish(K, 'porcelain_white'));
  K.ring(saucer, finish(K, shape.accent), 0, 0.0135, 0, r - 0.004, 0.00065, 80).name = name + '.saucer.edge';
  tag(saucer, 'porcelain', { stackTop: { y: well, radius: seatR, kind: 'nested' } });
  return expose(saucer, {}, {}, { saucerRadius: r, saucerWell: well, saucerHeight: 0.01415 });
}

function create(K, parent, kind, opts) {
  const variant = opts.variant ?? (kind === 'cup' ? 'stoneware' : 'pitcher');
  const row = DRINKWARE[variant];
  if (row?.kind !== kind) throw new RangeError('Unknown ' + kind + ' variant "' + variant + '"');
  const { preset, profile, capacityMl } = row;
  const { fluid = row.fluid, volumeMl = 0.7 * capacityMl } = opts;
  if (!Object.hasOwn(BEVERAGE_PRESETS, fluid)) throw new RangeError('Unknown beverage "' + fluid + '"');
  if (!Number.isFinite(volumeMl)) throw new RangeError('volumeMl must be finite');
  const shape = shapes[variant];
  const name = uid(kind === 'cup' ? 'Cup' : 'Carafe', opts.name);
  const saucer = kind === 'cup' && opts.saucer ? makeSaucer(K, parent, name, opts, shape, profile) : null;
  const group = seat(K.dynamic(parent, name), opts);
  if (saucer) group.position.y += well;
  const material = shape.tint ? glass(K, { tint: shape.tint, body: 0.095, name: 'service.' + variant }) : finish(K, shape.glaze);
  shell(K, group, shape, profile, material);
  const { x, radius, length } = handle(K, group, shape, profile, material);
  const handPose = x ? 'handle_grip' : 'cup_cradle';
  const grip = gripAnchor(K, group, name + '.grip', x, profile.gripY, 0, handPose);
  const rim = K.anchor(group, name + '.rim', 0, profile.yMax, 0);
  const spout = profile.spoutLocal && K.anchor(group, name + '.spout', ...profile.spoutLocal);
  tag(group, row.material, { held: opts.held, ...(saucer && { stackParentId: saucer.name, stackKind: 'nested' }) });
  tagAnchors(group, {
    grips: { node: grip, y: up, z: x ? [1,0,0] : [0,0,1], radius, length, hands: 1,
      role: x ? 'operate' : 'support', handPose, gripShape: x ? 'bar' : 'cylinder' },
    vessel: { node: rim, y: up, z: spout ? [-1,0,0] : [0,0,-1], radius: profile.rTop,
      depth: profile.yMax - profile.yMin, capacity: capacityMl * 1e-6,
      profile: profile.inner.map(([r, y]) => [r, y - profile.yMax]) },
  });
  const fluidVisual = createFluidVesselVisual(K, group, { profile, fluid, volumeMl, name: name + '.liquid', segments: 64 });
  group.userData.liquid = fluidVisual.mesh;
  function setVolumeMl(value) {
    if (!Number.isFinite(value)) throw new RangeError('volumeMl must be finite');
    const state = fluidVisual.setState({ volumeMl: value });
    fluidVisual.initialVolumeMl = state.volumeMl;
    return state;
  }
  return expose(group, {
    variant, preset, profile, capacityMl, fluid, fluidVisual, saucer, setVolumeMl,
    setState: fluidVisual.setState, getState: fluidVisual.getState,
  }, { grip, rim, ...(spout && { spout }) }, {
    variant, rimY: profile.yMax, rimRadius: profile.rimOuterRadius,
    bodyRadius: Math.max(...shape.outer.map(p => p[0])), restY: saucer ? well : 0,
  });
}

/** Cup at table height. With saucer:true a separate sibling supports the foot. */
export function createCup(K, parent, opts = {}) {
  return create(K, parent, 'cup', opts);
}

/** Carafe with its pouring lip along local -X and any handle along +X. */
export function createCarafe(K, parent, opts = {}) {
  return create(K, parent, 'carafe', opts);
}
