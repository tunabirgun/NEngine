/**
 * Acoustic string instruments in metres. The neck runs along +Y and the
 * soundboard faces +Z. By default the lowest point rests on the local floor.
 * For playing, supply held: true to pivot about the centre of the soundbox.
 * api.stringPoint(index, u, out) samples a zero-based string in group-local
 * coordinates from the bridge (u=0) to the far end of the wire (u=1).
 * api.boardDepth(y) gives the nominal fingerboard Z coordinate for local Y.
 * Override side, top, binding, board, wire or hardware via options.materials.
 */
import { THREE } from '../core/three.js';
import { tagProp } from '../validation/spatial_tags.js';
import { expose, seat, uid } from './common.js';

function finishInstrument(stage, group, options, strings, anchors, info, boardDepth) {
  const held = Boolean(options.held);
  const originY = held ? 0 : -new THREE.Box3().setFromObject(group, true).min.y;
  if (originY) {
    for (const child of group.children) child.position.y += originY;
  }
  if (stage) stage.add(group);
  seat(group, options);
  tagProp(group, { id: group.name, instrument: true, held, dynamic: held });

  // Sample the actual wire segment, including the taper between bridge and nut.
  function stringPoint(index, u, out) {
    if (!Number.isInteger(index) || index < 0 || index >= strings.length) {
      throw new RangeError('String index is out of range');
    }
    if (!Number.isFinite(u) || u < 0 || u > 1) {
      throw new RangeError('String position must lie in [0, 1]');
    }
    const { start, stop } = strings[index];
    out.lerpVectors(start, stop, u);
    out.y += originY;
    return out;
  }

  const api = { stringPoint, boardDepth: y => boardDepth(y - originY) };
  info.bridgeY += originY;
  info.nutY += originY;
  info.fingerboardEnd += originY;
  return expose(group, api, anchors, { ...info, originY, stringCount: strings.length });
}

function addString(K, parent, material, strings, start, stop, radius) {
  strings.push({ start: new THREE.Vector3(...start), stop: new THREE.Vector3(...stop) });
  K.rod(parent, material, start, stop, radius, 6).name = `String ${strings.length}`;
}

const bassEndpinLength = 0.706;
const bassBridge = -0.062;
const bassNut = 0.976;
const fingerboardEnd = 0.196;

// The back and ribs are one carved shell. Keep both waists concave around the bridge.
function bassOutline() {
  const side = [
    [0.054, 0.54, 0.098, 0.462, 0.166, 0.43],
    [0.243, 0.39, 0.247, 0.353, 0.247, 0.286],
    [0.246, 0.215, 0.199, 0.183, 0.212, 0.162],
    [0.164, 0.136, 0.163, -0.036, 0.22, -0.089],
    [0.217, -0.126, 0.325, -0.156, 0.325, -0.295],
    [0.325, -0.475, 0.195, -0.54, 0, -0.54],
  ];
  const shape = new THREE.Shape();
  shape.moveTo(0, 0.54);
  for (const segment of side) shape.bezierCurveTo(...segment);
  for (let i = side.length - 1; i >= 0; i--) {
    const [a, b, c, d] = side[i];
    const previous = side[i - 1];
    shape.bezierCurveTo(-c, d, -a, b, previous ? -previous[4] : 0, previous ? previous[5] : 0.54);
  }
  shape.closePath();
  return shape;
}

/** Three-quarter upright bass with a fixed endpin, sloping fingerboard and four strings. */
export function createUprightBass(K, stage, options = {}) {
  const name = uid('UprightBass', options.name);
  const parent = options.held ? K.dynamic(null, name) : K.anchor(null, name);
  const materials = options.materials ?? {};
  const strings = [];
  const maple = materials.side ?? K.m.walnut;
  const spruce = materials.top ?? K.m.oak;
  const edge = materials.binding ?? K.m.brass;
  const ebony = materials.board ?? K.m.recess;
  const wire = materials.wire ?? K.m.steel;
  const brass = materials.hardware ?? K.m.brass;
  const shell = bassOutline();
  K.carve(parent, maple, shell, 0.19, 0.005, 0, 0, -0.095).name = 'Body';
  K.carve(parent, edge, shell, 0.006, 0.003, 0, 0, 0.099);
  K.carve(parent, spruce, shell, 0.004, 0.002, 0, 0, 0.106).scale.set(0.98, 0.987, 1);

  const boardZ = y => 0.181 - 0.043 * (y - fingerboardEnd);
  const board = new THREE.Shape();
  board.moveTo(-0.046, fingerboardEnd);
  board.lineTo(-0.024, bassNut);
  board.lineTo(0.024, bassNut);
  board.lineTo(0.046, fingerboardEnd);
  board.closePath();
  const length = bassNut - 0.48;
  const neck = K.cyl(parent, maple, 0, 0.48 + length / 2, boardZ(0.48 + length / 2) - 0.037, 0.032, length, 22, 0.023);
  neck.rotation.x = -Math.atan(0.043);
  neck.name = 'Neck';
  const fingerboard = K.carve(parent, ebony, board, 0.018, 0.002, 0, 0, boardZ(0) - 0.021);
  fingerboard.rotation.x = -Math.atan(0.043);
  fingerboard.name = 'Fingerboard';
  K.egg(parent, maple, 0, 0.49, 0.113, 0.036, 0.078, 0.048);
  K.roundedBox(parent, ebony, 0, bassNut, boardZ(bassNut), 0.049, 0.009, 0.009);

  // Slotted pegbox and two cheeks of the volute.
  const scroll = K.group(parent, 0, bassNut, boardZ(bassNut) - 0.026);
  scroll.rotation.x = -0.29;
  K.roundedBox(scroll, maple, 0, 0.088, -0.012, 0.054, 0.19, 0.048);
  K.roundedBox(scroll, ebony, 0, 0.093, 0.012, 0.034, 0.138, 0.006);
  K.egg(scroll, maple, 0, 0.198, 0.001, 0.036, 0.045, 0.045);
  for (const side of [-1, 1]) {
    const spiral = [];
    for (let i = 0; i <= 24; i++) {
      const phase = Math.PI * i / 8;
      const radius = 0.037 - 0.0013 * i;
      spiral.push([side * 0.032, 0.198 + radius * Math.cos(phase), 0.001 + radius * Math.sin(phase)]);
    }
    K.pipe(scroll, edge, spiral, 0.005, 7, false, 32);
    for (let i = 0; i < 2; i++) {
      const y = 0.041 + 0.066 * i + (side > 0 ? 0.028 : 0);
      K.rod(scroll, brass, [-0.031, y, 0], [0.031, y, 0], 0.008);
      K.rod(scroll, brass, [side * 0.029, y, 0], [side * 0.057, y, -0.004], 0.004);
      K.egg(scroll, brass, side * 0.059, y, -0.004, 0.008, 0.016, 0.011);
    }
    const x = side * 0.128;
    const path = [
      [x + side * 0.015, 0.063, 0.115], [x - side * 0.002, 0.059, 0.115],
      [x - side * 0.003, 0.022, 0.115], [x, -0.038, 0.115], [x + side * 0.018, -0.092, 0.115],
      [x + side * 0.023, -0.122, 0.115], [x + side * 0.004, -0.129, 0.115],
    ];
    K.pipe(parent, ebony, path, 0.006, 7);
    for (const pt of [path[0], path.at(-1)]) {
      K.egg(parent, ebony, ...pt, 0.011, 0.011, 0.005);
    }
    K.rod(parent, ebony, [x - side * 0.014, -0.044, 0.115], [x + side * 0.014, -0.044, 0.115], 0.003);
  }

  const bridge = new THREE.Shape();
  bridge.moveTo(-0.072, 0);
  bridge.lineTo(-0.057, 0.058);
  bridge.quadraticCurveTo(0, 0.078, 0.057, 0.058);
  bridge.lineTo(0.072, 0);
  bridge.lineTo(0.044, 0);
  bridge.bezierCurveTo(0.043, 0.044, -0.043, 0.044, -0.044, 0);
  bridge.closePath();
  const saddle = K.carve(parent, edge, bridge, 0.012, 0.002, 0, bassBridge + 0.006, 0.112);
  saddle.rotation.x = Math.PI / 2;
  saddle.name = 'Bridge';
  K.roundedBox(parent, ebony, 0, bassBridge, 0.188, 0.117, 0.016, 0.027);
  const tail = new THREE.Shape();
  tail.moveTo(-0.053, -0.269);
  tail.quadraticCurveTo(0, -0.249, 0.053, -0.269);
  tail.lineTo(0.023, -0.477);
  tail.lineTo(-0.023, -0.477);
  tail.closePath();
  K.carve(parent, ebony, tail, 0.017, 0.004, 0, 0, 0.13);
  K.pipe(parent, ebony, [[-0.012, -0.47, 0.139], [0, -0.55, 0.103], [0, -0.55, 0]], 0.006);
  for (let i = 0; i < 4; i++) {
    const x = (i - 1.5) * 0.026;
    const start = [x, bassBridge, 0.202 - 0.003 * Math.abs(i - 1.5)];
    const stop = [x * 0.465, bassNut, boardZ(bassNut) + 0.005];
    K.rod(parent, wire, [x, -0.277, 0.152], start, 0.0012, 6);
    addString(K, parent, wire, strings, start, stop, 0.0012);
    K.rod(scroll, wire, [stop[0], 0, 0.031], [stop[0] * 0.77, 0.041 + i * 0.032, 0.013], 0.0012, 6);
  }
  K.cyl(parent, ebony, 0, -0.548, 0, 0.023, 0.034);
  K.rod(parent, wire, [0, -0.554, 0], [0, -bassEndpinLength + 0.006, 0], 0.007);
  K.egg(parent, ebony, 0, -bassEndpinLength + 0.009, 0, 0.013, 0.009, 0.013).name = 'Endpin';
  const endpin = K.anchor(parent, 'EndpinContact', 0, -bassEndpinLength, 0);
  return finishInstrument(stage, parent, options, strings, { fingerboard, bridge: saddle, endpin, scroll }, {
    bridgeY: bassBridge, nutY: bassNut, fingerboardEnd, endpinLength: bassEndpinLength,
  }, boardZ);
}

function acousticOutline(width, length) {
  const shape = new THREE.Shape();
  const shoulder = 0.43;
  const waist = 0.31;
  shape.moveTo(0, 0.5 * length);
  for (const side of [1, -1]) {
    const x = (fraction) => fraction * side * width;
    const y = (fraction) => fraction * side * length;
    if (side === 1) {
      shape.bezierCurveTo(x(0.28), y(0.53), x(shoulder), y(0.39), x(shoulder), y(0.22));
      shape.bezierCurveTo(x(shoulder), y(0.12), x(waist), y(0.08), x(waist), y(-0.03));
      shape.bezierCurveTo(x(waist), y(-0.12), x(0.51), y(-0.14), x(0.5), y(-0.3));
      shape.bezierCurveTo(x(0.5), y(-0.45), x(0.3), y(-0.5), 0, y(-0.5));
    } else {
      shape.bezierCurveTo(x(0.3), y(0.5), x(0.5), y(0.45), x(0.5), y(0.3));
      shape.bezierCurveTo(x(0.51), y(0.14), x(waist), y(0.12), x(waist), y(0.03));
      shape.bezierCurveTo(x(waist), y(-0.08), x(shoulder), y(-0.12), x(shoulder), y(-0.22));
      shape.bezierCurveTo(x(shoulder), y(-0.39), x(0.28), y(-0.53), 0, y(-0.5));
    }
  }
  shape.closePath();
  return shape;
}

/** Six-string parlor guitar, with a neck, soundhole, rosette and fourteen frets. */
export function createParlorGuitar(K, stage, options = {}) {
  const name = uid('ParlorGuitar', options.name);
  const parent = options.held ? K.dynamic(null, name) : K.anchor(null, name);
  const materials = options.materials ?? {};
  const strings = [];
  const mat = {
    side: materials.side ?? K.m.walnut,
    top: materials.top ?? K.m.oak,
    binding: materials.binding ?? K.m.brass,
    board: materials.board ?? K.m.recess,
    metal: materials.hardware ?? K.m.steel,
  };
  const width = 0.335;
  const length = 0.435;
  const depth = 0.077;
  const bodyZ = -depth / 2;
  const faceZ = depth / 2;
  K.carve(parent, mat.side, acousticOutline(width, length), depth, 0.005, 0, 0, bodyZ).name = 'Body';
  K.carve(parent, mat.binding, acousticOutline(width * 0.993, length * 0.996), 0.003, 0.0015, 0, 0, faceZ + 0.006);
  K.carve(parent, mat.top, acousticOutline(width * 0.971, length * 0.983), 0.003, 0.0015, 0, 0, faceZ + 0.011);

  const boardY = 0.315;
  const boardLength = 0.47;
  const headY = boardY + boardLength / 2 + 0.051;
  const bridgeY = -0.15;
  const bridgeZ = faceZ + 0.029;
  const boardZ = faceZ + 0.026;
  K.roundedBox(parent, mat.side, 0, boardY + 0.073, boardZ - 0.018, 0.038, boardLength, 0.027);
  const fingerboard = K.roundedBox(parent, mat.board, 0, boardY, boardZ, 0.047, boardLength, 0.014);
  fingerboard.name = 'Fingerboard';
  K.roundedBox(parent, mat.side, 0, headY, boardZ - 0.012, 0.071, 0.107, 0.033);
  const bridge = K.roundedBox(parent, mat.board, 0, bridgeY, bridgeZ - 0.011, 0.116, 0.024, 0.016);

  const hole = K.cyl(parent, mat.board, 0, 0.036, faceZ + 0.017, 0.049, 0.003, 32);
  hole.rotation.x = Math.PI / 2;
  const inlay = K.ring(parent, mat.binding, 0, 0.036, faceZ + 0.018, 0.055, 0.002, 32);
  inlay.rotation.x = 0;
  const nut = boardY + boardLength / 2;
  for (let fret = 1; fret <= 14; fret += 1) {
    const y = nut - (nut - bridgeY) * (1 - 2 ** (-fret / 12));
    K.box(parent, mat.metal, 0, y, boardZ + 0.008, 0.046, 0.002, 0.002);
  }
  const count = 6;
  for (let index = 0; index < count; index += 1) {
    const x = (index - (count - 1) / 2) * 0.0069;
    const tunerSide = index < count / 2 ? -1 : 1;
    const tunerY = headY + (index % (count / 2) - 1) * 0.028;
    addString(K, parent, materials.wire ?? mat.metal, strings,
      [x, bridgeY, bridgeZ + 0.001], [x * 0.82, tunerY, boardZ + 0.011], 0.00085);
    K.box(parent, mat.metal, tunerSide * 0.046, tunerY, boardZ - 0.012, 0.023, 0.013, 0.013);
  }

  return finishInstrument(stage, parent, options, strings, { fingerboard, bridge, soundhole: hole }, {
    nutY: nut, bridgeY, bridgeZ, boardZ, fingerboardEnd: boardY - boardLength / 2,
  }, () => boardZ);
}
