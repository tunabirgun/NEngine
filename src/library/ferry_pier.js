/** Bosphorus landing. Local Y is measured from still water, +Z points out to the berth. */
import { expose, markDynamic, seat, uid } from './common.js';
import { tagAnchors } from './anchors.js';
import { tagSurface } from '../validation/spatial_tags.js';
import { bar, beam, blockOn, concat, emit } from './arch/geometry.js';
import { buildPavilion } from './pier_pavilion.js';
import { buildSignal } from './pier_signals.js';

const sides = [-1, 1];
const halfPi = Math.PI / 2;
const fenderZ = 0.35;
const gangwayWidth = 1.8;

function place(K, parent, kind, opts) {
  for (const key of ['x', 'y', 'z', 'yaw']) {
    if (opts[key] !== undefined && !Number.isFinite(opts[key])) throw new RangeError(key + ' must be finite');
  }
  if (opts.name !== undefined && typeof opts.name !== 'string') throw new TypeError('Expected a name string');
  return seat(K.anchor(parent, uid(kind, opts.name)), opts);
}

function quay(K, deck, deckY) {
  const { oak, walnut, castIron, rubber, steel, travertine, floorboard } = K.m;
  const piles = [], braces = [], joists = [], fenders = [], bollards = [];
  K.box(deck, floorboard, 0, -0.08, -7.12, 28, 0.16, 13.76).name = 'landingDeck';
  K.box(deck, walnut, 0, -0.275, -0.13, 28, 0.25, 0.26);
  K.box(deck, travertine, 0, -0.08, -0.12, 28, 0.16, 0.24).name = 'coping';
  for (let i = -4; i <= 4; i++) {
    const x = i*3.375;
    joists.push(blockOn(x, -0.43, -7.1, 0.32, 0.27, 13.68));
    for (const z of [-0.55,-4.85,-9.15,-13.45]) {
      piles.push(bar([x,-deckY-2,z], [x,-0.425,z], 0.218, 14));
      if (z === -0.55 || Math.abs(i) === 4) {
        K.cyl(deck, castIron, x, -0.54, z, 0.23, 0.113, 14);
        K.cyl(deck, K.m.wetSlate, x, -deckY, z, 0.224, 0.47, 14);
      }
      if (i < 4 && (z === -0.55 || z === -13.45)) {
        braces.push(beam([x,-0.45,z-0.2], [x+3.375,-deckY-0.37,z-0.2], 0.16, 0.2));
      }
    }
    if (!i) continue;
    const fender = K.anchor(deck, 'fender.' + i, x, 0, fenderZ-0.19);
    K.cylOn(fender, rubber, 0, -deckY-0.3, 0, 0.173, deckY+0.24, 20);
    for (const y of [-deckY,-0.5,-0.16]) K.cyl(fender, rubber, 0, y, 0, 0.19, 0.111, 20);
    K.cyl(fender, steel, 0, -0.062, 0, 0.133, 0.043, 16);
    K.box(fender, castIron, 0, -0.3, -0.17, 0.31, 0.21, 0.22);
    fenders.push(fender);
    if (Math.abs(i) === 2 || Math.abs(i) === 4) continue;
    const post = K.anchor(deck, 'mooring.' + i, x, 0, -0.51);
    K.roundedBox(post, castIron, 0, 0.032, 0, 0.54, 0.064, 0.43, { radius: 0.021, segments: 1 });
    K.lathe(post, castIron, [[0,0.06],[0.17,0.06],[0.137,0.104],[0.118,0.315],
      [0.217,0.355],[0.22,0.4],[0.183,0.434],[0,0.448]]);
    for (const s of sides) for (const end of sides) K.cyl(post, steel, s*0.212, 0.072, end*0.156, 0.023, 0.026, 6);
    bollards.push(K.anchor(post, 'bollard.' + i, 0, 0.258, 0));
  }
  emit(K, deck, walnut, concat(...piles), { name: 'piles' });
  emit(K, deck, oak, concat(...braces), { name: 'braces' });
  emit(K, deck, walnut, concat(...joists), { name: 'joists' });
  return { bollards, fenders };
}

function lifeRing(K, deck, x, paint) {
  const ring = K.anchor(deck, 'lifeRing.' + x, x, 0.82, -0.931);
  for (const s of sides) {
    K.pipe(ring, K.m.steel, [[s*0.193,0.196,-0.14], [s*0.193,0.142,-0.075],
      [s*0.193,0.141,0.041], [s*0.193,0.18,0.088]], 0.014);
  }
  K.ring(ring, paint.orange, 0, 0, 0, 0.313, 0.078, 40, 10).rotation.x = 0;
  K.ring(ring, K.m.linen, 0, 0, 0, 0.427, 0.012, 40).rotation.x = 0;
  for (const s of sides) for (const end of sides) {
    const a = Math.atan2(s, end);
    const band = K.group(ring);
    band.rotation.z = a;
    K.cyl(band, paint.white, 0.311, 0, 0, 0.082, 0.11, 16).rotation.z = halfPi;
    K.rod(band, K.m.linen, [0.38,0,0], [0.43,0,0], 0.014);
  }
  return ring;
}

function rail(K, root, paint, length, spans) {
  const posts = [], uprights = [];
  const count = spans*8;
  for (let i = 0; i <= count; i++) {
    const x = length*i/count;
    if (i%8) uprights.push(bar([x,0.146,0], [x,0.99,0], 0.014, 6));
    else {
      posts.push(blockOn(x,0,0,0.075,1.085,0.075));
      K.egg(root, paint.blue, x, 1.107, 0, 0.061, 0.072, 0.061, 10);
    }
  }
  emit(K, root, paint.blue, concat(...posts), { name: 'railPosts' });
  emit(K, root, paint.white, concat(...uprights), { name: 'pickets' });
  for (const y of [0.15,0.87,1.015]) K.box(root, y === 1.015 ? paint.blue : paint.white,
    length/2, y, 0, length, 0.055, 0.056);
}

function boarding(K, deck, paint) {
  const gates = [], lifeRings = [];
  const start = 0.047, travel = 1.129, trackZ = -1.216;
  tagAnchors(deck, { slider: sides.map(s => ({
    name: 'gate.' + s, at: [s*start,0,trackZ], x: [s,0,0], y: [0,1,0], min: 0, max: travel, mass: 19,
  })) });
  for (const s of sides) {
    const front = K.group(deck, s*1.14, 0, -1.071);
    front.rotation.y = s === 1 ? 0 : Math.PI;
    rail(K, front, paint, 12.71, 7);
    const flank = K.group(deck, s*13.85, 0, -1.071);
    flank.rotation.y = halfPi;
    rail(K, flank, paint, 12.8, 7);
    lifeRings.push(lifeRing(K, deck, s*6.59, paint));
    const gate = K.dynamic(deck, 'gate.' + s, 0, 0, trackZ);
    gate.rotation.y = s === 1 ? 0 : Math.PI;
    rail(K, gate, paint, 1.085, 1);
    K.rod(gate, paint.blue, [0.014,0.16,0.032], [1.074,0.975,0.032], 0.023);
    K.pipe(gate, K.m.brass, [[0,0.729,0], [0,0.753,-s*0.087], [0,0.939,-s*0.087], [0,0.966,0]], 0.014);
    gates.push(gate);
  }
  function setGate(open) {
    checkGate(open);
    gates.forEach((gate, i) => { gate.position.x = sides[i]*(start + travel*open); });
  }
  return { setGate, gates, lifeRings };
}

function checkGate(open) {
  if (!Number.isFinite(open) || open < 0 || open > 1) throw new RangeError('Gate opening must be in [0, 1]');
}

function checkRamp(reach, height, deckY) {
  if (!Number.isFinite(reach) || reach < 0.45 || reach > 4) throw new RangeError('Gangway reach must be 0.45 to 4 m');
  if (!Number.isFinite(height) || Math.abs(height-deckY) > 1) throw new RangeError('Gangway rise must be within 1 m of the deck');
}

function gangway(K, deck, paint, deckY) {
  const hinge = K.dynamic(deck, 'gangwayHinge');
  const bed = K.group(hinge);
  const tip = K.anchor(hinge, 'gangwayTip');
  const rails = K.dynamic(deck, 'gangwayRails');
  const posts = [], tubes = [];
  K.box(bed, K.m.steel, 0, -0.051, 0.5, gangwayWidth, 0.102, 1).name = 'rampBed';
  K.rod(deck, K.m.bronzeDark, [-0.985,-0.063,0], [0.985,-0.063,0], 0.062, 16);
  for (const z of [0.03,0.97]) K.box(bed, paint.orange, 0, 0.003, z, 1.64, 0.006, 0.05);
  const ribs = Array.from({length: 15}, (_, i) => blockOn(0,0,(i+1)/16,1.63,0.007,0.009));
  emit(K, bed, K.m.rubber, concat(...ribs), { name: 'antiSlip' });
  for (const s of sides) {
    const x = s*0.863;
    K.box(bed, paint.blue, x, -0.013, 0.5, 0.074, 0.18, 1);
    for (const t of [0.06,0.5,0.94]) {
      const post = K.group(rails, x, 0, 0);
      K.cylOn(post, K.m.stainless, 0, 0, 0, 0.028, 1.025, 10);
      K.cylOn(post, paint.blue, 0, 0, 0, 0.048, 0.148, 10);
      posts.push({ post, t });
    }
    for (const y of [0.53,1.025]) {
      const tube = K.cyl(rails, y === 0.53 ? K.m.stainless : paint.blue, 0,0,0, 0.028, 1, 12);
      tubes.push({ tube, x, y });
    }
  }
  // Only the bed telescopes. Uprights stay plumb and the rails meet them at constant heights.
  function setGangway(reach, height = deckY) {
    checkRamp(reach, height, deckY);
    const rise = height-deckY, length = Math.hypot(reach, rise);
    hinge.rotation.x = -Math.atan2(rise, reach);
    bed.scale.z = length;
    tip.position.z = length;
    for (const {post,t} of posts) post.position.set(post.position.x, t*rise, t*reach);
    for (const {tube,x,y} of tubes) K.span(tube, K.V(x,y+0.06*rise,0.06*reach), K.V(x,y+0.94*rise,0.94*reach));
  }
  return { setGangway, gangwayHinge: hinge, gangwayTip: tip };
}

/** A 28 × 14 m landing with a 1.8 m gangway. Reach and tip height use pier-local metres. */
export function createFerryPier(K, parent, opts = {}) {
  const { deckY = 1.45, reach = 2, height = deckY, open = 1 } = opts;
  if (!Number.isFinite(deckY) || deckY < 0.8 || deckY > 3) throw new RangeError('Deck height must be 0.8 to 3 m');
  checkGate(open);
  checkRamp(reach, height, deckY);
  const g = place(K, parent, 'FerryPier', opts);
  const deck = K.anchor(g, 'deck', 0, deckY, 0);
  const pine = K.m.pine;
  const paint = {
    white: K.mat('#EAE9DC', 0.56, 0.025, { name: 'whiteEnamel' }),
    blue: K.mat('#214770', 0.43, 0.09, { name: 'pierBlue' }),
    orange: K.mat('#ED5021', 0.54, 0.02, { name: 'rescueOrange' }),
    boards: K.mat('#E0DFCF', 0.74, 0, { name: 'paintedPine',
      ...(pine.normalMap ? { normalMap: pine.normalMap, roughnessMap: pine.roughnessMap }
        : { bumpMap: pine.map, bumpScale: 0.002 }) }),
    transom: K.mat('#509E9F', 0.24, 0, { name: 'seaGlass', transparent: true, opacity: 0.68,
      depthWrite: false, normalMap: K.m.flutedGlass.normalMap }),
  };
  const { bollards, fenders } = quay(K, deck, deckY);
  const { hall, benches, clock, setClock } = buildPavilion(K, deck, paint);
  const { setGate, gates, lifeRings } = boarding(K, deck, paint);
  const { setGangway, gangwayHinge, gangwayTip } = gangway(K, deck, paint, deckY);
  setGate(open);
  setGangway(reach, height);
  tagSurface(g, { id: g.name + '.deck', type: 'floor', topY: deckY, rect: { minX: -14, maxX: 14, minZ: -14, maxZ: 0 } });
  return expose(g, { setGangway, setGate, setClock }, {
    deck, hall, clock, benches, gates, bollards, fenders, lifeRings, gangwayHinge, gangwayTip,
    boarding: K.anchor(deck, 'boarding', 0, 0, -1.22), entrance: K.anchor(deck, 'entrance', 0, 0, -12),
    seats: benches.flatMap(b => b.userData.anchors.seatAnchors),
  }, { width: 28, depth: 14, deckY, gangwayWidth, fenderZ });
}

/** Round breakwater light, green by default. seek(t) takes absolute seconds. */
export function createHarbourBeacon(K, parent, opts = {}) {
  const g = buildSignal(K, place(K, null, 'HarbourBeacon', opts), opts, false);
  parent?.add(g);
  return g;
}

/** Floating channel mark. Water motion belongs to its parent, independent of the flash clock. */
export function createChannelBuoy(K, parent, opts = {}) {
  const g = markDynamic(buildSignal(K, place(K, null, 'ChannelBuoy', opts), opts, true));
  parent?.add(g);
  return g;
}
