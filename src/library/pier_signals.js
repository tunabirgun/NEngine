import { createEmitterState, tagEmitter } from '../core/emitter_tags.js';
import { expose } from './common.js';
import { bar, concat, emit } from './arch/geometry.js';

const tau = 2*Math.PI;
const sides = [-1, 1];

function gallery(K, g, material, radius, y, height, count, tube) {
  const stanchions = [];
  for (let i = 0; i < count; i++) {
    const a = tau*i/count, x = radius*Math.sin(a), z = radius*Math.cos(a);
    stanchions.push(bar([x,y,z], [x,y+height,z], tube, 8));
  }
  emit(K, g, material, concat(...stanchions), { name: 'stanchions' });
  for (const f of [0.46,1]) K.ring(g, material, 0, y+height*f, 0, radius, tube, count*3);
}

function tower(K, g, stripe) {
  const { travertine, wetSlate, steel, castIron, verdigris } = K.m;
  const white = K.mat('#E3E2D8', 0.82, 0.01, { name: 'limewash' });
  K.cyl(g, wetSlate, 0, -0.5, 0, 3.9, 3.2, 20, 3.05).name = 'caisson';
  for (let i = 0; i < 23; i++) {
    const a = tau*i/23;
    const rock = K.mesh(g, new K.T.DodecahedronGeometry(1), i%3 ? K.m.ashlar : wetSlate,
      3.64*Math.cos(a), 0.04+0.21*Math.sin(7*a), 3.64*Math.sin(a));
    rock.name = 'armourStone';
    rock.scale.set(0.91, 0.82+0.27*Math.sin(3*a), 0.89);
    rock.rotation.set(a*5, a*2, a);
    K.solid(rock);
  }
  K.cylOn(g, travertine, 0, 1.04, 0, 3.35, 0.45, 32);
  K.cylOn(g, wetSlate, 0, 1.49, 0, 1.6, 0.29, 32, 1.38);
  K.cylOn(g, white, 0, 1.78, 0, 1.31, 3.55, 32, 1.12).name = 'lowerTower';
  K.cylOn(g, stripe, 0, 5.33, 0, 1.12, 0.88, 32, 1.073).name = 'daymark';
  K.cylOn(g, white, 0, 6.21, 0, 1.073, 2.33, 32, 0.95);
  const door = K.group(g, 0, 1.49, 1.293);
  door.rotation.x = -0.054;
  K.roundedBox(door, castIron, 0, 1.09, 0, 1.045, 2.18, 0.17, { radius: 0.059, segments: 2 });
  K.box(door, stripe, 0, 1.058, 0.09, 0.86, 2.035, 0.054);
  K.egg(door, K.m.brass, 0.314, 1.007, 0.141, 0.042);
  for (const y of [4.48,7.31]) {
    const z = 1.31-(y-1.78)*0.054;
    K.cyl(g, K.m.slate, 0, y, z, 0.204, 0.12, 24).rotation.x = Math.PI/2;
    K.ring(g, steel, 0, y, z+0.06, 0.219, 0.036).rotation.x = 0;
  }
  for (const s of sides) K.rod(g, steel, [s*0.215,1.49,-1.45], [s*0.215,8.58,-1.116], 0.028);
  for (let i = 0; i < 24; i++) {
    const y = 1.78+i*0.29, z = -1.45+(y-1.49)*0.047;
    K.rod(g, steel, [-0.215,y,z], [0.215,y,z], 0.017, 8);
    if (i%5 === 0) for (const s of sides) K.rod(g, steel, [s*0.215,y,z], [s*0.215,y,z+0.31], 0.023);
  }
  K.cylOn(g, white, 0, 8.54, 0, 0.95, 0.48, 32, 1.68);
  K.cylOn(g, stripe, 0, 9.02, 0, 1.75, 0.15, 32);
  gallery(K, g, castIron, 1.626, 9.17, 0.98, 16, 0.026);
  K.cylOn(g, white, 0, 9.17, 0, 0.91, 0.67, 16);
  K.cylOn(g, castIron, 0, 9.84, 0, 0.967, 0.105, 16);
  for (let i = 0; i < 8; i++) {
    const a = tau*i/8;
    K.cylOn(g, castIron, 0.805*Math.cos(a), 9.945, 0.805*Math.sin(a), 0.039, 1.003, 8);
  }
  K.cyl(g, K.m.fresnelGlass, 0, 10.445, 0, 0.795, 1, 16);
  K.lathe(g, verdigris, [[0,10.94],[1.047,10.94],[1.047,11.035],[0.93,11.08],
    [0.72,11.34],[0.415,11.53],[0.128,11.602],[0.087,11.75],[0,11.75]], 0,0,0,32);
  K.cylOn(g, castIron, 0, 11.73, 0, 0.033, 0.89, 10, 0.013);
  K.egg(g, K.m.brass, 0, 11.793, 0, 0.095);
  return { gallery: K.anchor(g, 'gallery', 0, 9.17, 1.26) };
}

function float(K, g, stripe) {
  const { castIron, steel, porcelain } = K.m;
  K.cyl(g, castIron, 0,-0.725,0, 0.112, 0.94, 16);
  K.cyl(g, castIron, 0,-1.16,0, 0.31, 0.22, 16, 0.195);
  K.ring(g, steel, 0,-1.347,0, 0.103,0.032).rotation.x = 0;
  K.lathe(g, stripe, [[0,-0.42],[0.51,-0.42],[0.793,-0.145],[0.817,0.335],
    [0.743,0.414],[0.577,0.49],[0,0.49]], 0,0,0,32).name = 'float';
  K.ring(g, K.m.rubber, 0,0.141,0, 0.807,0.043,32);
  K.ring(g, stripe, 0,0.331,0, 0.807,0.031,32);
  K.cylOn(g, castIron, 0, 0.49, 0, 0.216, 0.045);
  for (const s of sides) {
    K.ring(g, steel, s*0.465,0.5,0, 0.078,0.023,16).rotation.x = 0;
    for (const end of sides) {
      K.rod(g, stripe, [s*0.32,0.46,end*0.32], [s*0.174,1.83,end*0.174], 0.039);
      K.rod(g, stripe, [s*0.306,0.575,end*0.306], [end*0.195,1.608,-s*0.195], 0.019);
    }
  }
  K.cylOn(g, stripe, 0, 1.72, 0, 0.396, 0.425, 20).name = 'daymark';
  K.cylOn(g, porcelain, 0, 1.917, 0, 0.398, 0.117, 20);
  K.cylOn(g, stripe, 0, 2.145, 0, 0.422, 0.056, 20);
  K.cylOn(g, steel, 0, 2.201, 0, 0.173, 0.179, 16);
  gallery(K, g, stripe, 0.386, 2.201, 0.347, 8, 0.012);
  K.cylOn(g, stripe, 0, 2.807, 0, 0.185, 0.075, 16, 0.106);
  return { mooring: K.anchor(g, 'mooring', 0, -1.347, 0) };
}

export function buildSignal(K, g, opts, buoy) {
  const { color = buoy ? '#F43319' : '#1DD680', phase = 0, period = buoy ? 3 : 4, lit = true } = opts;
  if (!Number.isFinite(period) || period <= 0 || !Number.isFinite(phase)) throw new RangeError('Expected positive period and finite phase');
  if (typeof lit !== 'boolean') throw new TypeError('Expected boolean lit');
  if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) throw new RangeError('Expected #RRGGBB signal color');
  const stripe = K.mat(K.blend(color, '#0C1821', 0.58), 0.48, 0.12, { name: 'signalEnamel' });
  const anchors = buoy ? float(K, g, stripe) : tower(K, g, stripe);
  const lanternY = buoy ? 2.6 : 10.4, radius = buoy ? 0.138 : 0.376;
  const lantern = K.dynamic(g, 'lantern', 0, lanternY, 0);
  const lens = K.mat(color, 0.24, 0.035, { name: 'signalLens', emissive: color, unique: true });
  const h = buoy ? 0.432 : 0.89;
  K.cyl(lantern, lens, 0,0,0, radius, h, 24).name = 'lens';
  for (let i = -3; i <= 3; i++) K.ring(lantern, lens, 0, i*h/8, 0, radius, radius*0.083);
  const state = createEmitterState(level => { lens.emissiveIntensity = 3.5*level; });
  state.on = lit;
  tagEmitter(g, { source: 'led_cool', anchor: lantern, color, state, lumens: buoy ? 440 : 5500,
    shape: 'sphere', size: [2*radius, h], shadow: false });
  function seek(seconds) {
    if (!Number.isFinite(seconds)) throw new RangeError('Expected finite seconds');
    const cycle = ((seconds % period)/period + (phase % period)/period + 2) % 1;
    // Flat crest at the cycle boundary and short, symmetric transitions at either edge.
    const t = Math.max(0, Math.min(1, (0.15-Math.min(cycle,1-cycle))/0.04));
    state.level = t*t*(3-2*t);
  }
  function setLit(on) {
    if (typeof on !== 'boolean') throw new TypeError('Expected boolean lit');
    state.on = on;
  }
  seek(0);
  return expose(g, { seek, setLit }, { ...anchors, lantern, waterline: K.anchor(g, 'waterline') },
    { color, period, phase, lanternY, radius: buoy ? 0.85 : 4.6 });
}
