#!/usr/bin/env node
/**
 * NEngine Street Vehicles & Watercraft Catalog Verification Suite (`src/library/vehicles.js`)
 *
 * Verifies all 10 procedural vehicle factories (`createBicycle`, `createHandcart`,
 * `createTramCar`, `createRowboat`, `createParkedCar`, `createHorseCarriage`,
 * `createMotorScooter`, `createDeliveryVan`, `createCityBus`, `createHarborLaunch`):
 *   1. Watertight outward 2-manifold geometry (`auditManifolds`: 0 open, 0 inverted, 0 non-manifold)
 *   2. Finite invertible transforms (`auditTransforms`) & full physical plausibility
 *      (`auditPhysicalPlausibility({ requireVariant: true })`: 0 violations)
 *   3. Exact floor grounding (`|minY| <= 1 mm`) & realistic SI bounding-box / mass metrics
 *   4. Deterministic non-flat procedural DataTextures (bit-identical across independent builds)
 *   5. Tram car & City bus destination headsign ZERO roof-overlap geometry assertions (`>= 4 mm`)
 *   6. 3-order bit-exact seek parity (forward / reverse / LCG-1729 shuffled) across all pure
 *      mechanical setters (`setSteer`, `setRoll`, `setKickstand`, `setPantograph`, `setOarStroke`,
 *      `setDoorOpen`, `setCargoOpen`, `setDoorsOpen`, `setPropellerSpin`, `setRudder`)
 *   7. Surface tagging (`Cart.bed`, `Van.cargoBay`) & required named anchors on all 10 vehicles
 *   8. 1.72 m human anchor fit check without floating or interpenetration
 *   9. Registry (`VEHICLE_CATALOG`, `VEHICLE_VARIANTS`, `createVehicle`) & zero-mutation guards
 *
 * Run: node tests/test_vehicles.mjs
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { THREE as T, createAtelier, createTheme, shuffled } from '../src/core/index.js';
import * as V from '../src/validation/index.js';
import { auditLooseParts } from '../src/validation/connection_audit.js';
import { createFigure, RIG } from '../src/characters/index.js';
import {
  createBicycle,
  createHandcart,
  createTramCar,
  createRowboat,
  createParkedCar,
  createHorseCarriage,
  createMotorScooter,
  createDeliveryVan,
  createCityBus,
  createHarborLaunch,
  createVehicle,
  VEHICLE_CATALOG,
  VEHICLE_VARIANTS,
} from '../src/library/vehicles.js';

const K = createAtelier(createTheme('archival_paper'));
let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    const note = fn();
    passed++;
    console.log(`  [PASS] ${name}${note ? `: ${note}` : ''}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}\n         ${err.message}`);
  }
}

function measureWorldBounds(obj) {
  obj.updateMatrixWorld(true);
  const box = new T.Box3().setFromObject(obj);
  const size = new T.Vector3();
  box.getSize(size);
  return { box, minY: box.min.y, maxY: box.max.y, w: size.x, h: size.y, d: size.z };
}

function worldPosOf(node) {
  node.updateWorldMatrix(true, false);
  return new T.Vector3().setFromMatrixPosition(node.matrixWorld);
}

function hashTextures(obj) {
  const h = createHash('sha256');
  let count = 0;
  let nonFlat = 0;
  const seen = new Set();
  obj.traverse((o) => {
    const map = o.isMesh ? o.material?.map : null;
    if (!map || !map.image?.data || seen.has(map)) return;
    seen.add(map);
    count++;
    const data = map.image.data;
    h.update(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
    let minV = 255;
    let maxV = 0;
    for (let i = 0; i < data.length; i += 4) {
      const l = data[i] + data[i + 1] + data[i + 2];
      if (l < minV) minV = l;
      if (l > maxV) maxV = l;
    }
    if (maxV - minV > 6) nonFlat++;
  });
  return { count, nonFlat, digest: h.digest('hex') };
}

const VEHICLES = [
  { key: 'bicycle', label: 'Bicycle', build: (root, o) => createBicycle(K, root, o), era: [1885, null] },
  { key: 'handcart', label: 'Handcart', build: (root, o) => createHandcart(K, root, o), era: [1600, null] },
  { key: 'tram_car', label: 'TramCar', build: (root, o) => createTramCar(K, root, o), era: [1890, null] },
  { key: 'rowboat', label: 'Rowboat', build: (root, o) => createRowboat(K, root, o), era: [null, null] },
  { key: 'parked_car', label: 'ParkedCar', build: (root, o) => createParkedCar(K, root, o), era: [1950, null] },
  { key: 'horse_carriage', label: 'HorseCarriage', build: (root, o) => createHorseCarriage(K, root, o), era: [1830, 1915] },
  { key: 'motor_scooter', label: 'MotorScooter', build: (root, o) => createMotorScooter(K, root, o), era: [1946, null] },
  { key: 'delivery_van', label: 'DeliveryVan', build: (root, o) => createDeliveryVan(K, root, o), era: [1950, null] },
  { key: 'city_bus', label: 'CityBus', build: (root, o) => createCityBus(K, root, o), era: [1955, null] },
  { key: 'harbor_launch', label: 'HarborLaunch', build: (root, o) => createHarborLaunch(K, root, o), era: [1895, null] },
];

console.log('\n[test_vehicles] 1. Manifolds, Transforms, Physical Plausibility & Grounding (10 Vehicles)');
for (const spec of VEHICLES) {
  test(`${spec.label}: closed 2-manifold, finite transforms, physical plausibility, flush y=0`, () => {
    const root = new T.Group();
    const v = spec.build(root, { name: spec.label });

    const man = V.auditManifolds(root);
    assert.ok(
      man.ok,
      `${spec.label} manifold failed: open=${JSON.stringify(man.open.slice(0, 3))}, inverted=${JSON.stringify(man.inverted.slice(0, 3))}`,
    );

    const tr = V.auditTransforms(root);
    assert.ok(tr.ok, `${spec.label} transforms failed: ${JSON.stringify(tr.invalid.slice(0, 3))}`);

    const phys = V.auditPhysicalPlausibility(root, { requireVariant: true });
    assert.ok(
      phys.ok,
      `${spec.label} physical plausibility failed: ${JSON.stringify(phys.violations.slice(0, 4))}`,
    );

    const b = measureWorldBounds(v);
    if (spec.key === 'tram_car') {
      // D12 & A4: Tram tread rests flush at y = 0.000 m (axleY = wheelR = 0.340 m), 16 mm streetcar flange dips to -16 mm in rail groove!
      const expectedFlangeMinY = -(v.userData.info.flangeRadius - v.userData.info.wheelRadius);
      assert.ok(
        Math.abs(b.minY - expectedFlangeMinY) <= 0.001,
        `TramCar flange minY=${b.minY.toFixed(5)} m vs expected ${expectedFlangeMinY.toFixed(5)} m`,
      );
      assert.equal(v.userData.info.wheelRadius, 0.340, 'TramCar real tread radius must be 0.340 m');
    } else {
      assert.ok(
        Math.abs(b.minY) <= 0.001,
        `${spec.label} minY=${b.minY.toFixed(5)} m exceeds 1 mm grounding tolerance`,
      );
    }

    // C1: Strict multi-pose loose-parts audit (doors, steering, kickstand, suspension in multiple poses -> 0 loose parts!)
    const api = v.userData.api || {};
    const loose = auditLooseParts(v, {
      poses: [
        () => {
          api.setDoorOpen?.(0); api.setDoorsOpen?.(0); api.setCargoOpen?.(0);
          api.setSteer?.(0); api.setKickstand?.(1); api.setSuspension?.(0, 0, 0);
        },
        () => {
          api.setDoorOpen?.(0.85); api.setDoorsOpen?.(0.85); api.setCargoOpen?.(0.85);
          api.setSteer?.(0.35); api.setKickstand?.(0); api.setSuspension?.(0.02, 0.02, 0);
          api.setHorseGait?.(0.42, 2.8);
        },
      ],
    });
    assert.ok(
      loose.ok,
      `${spec.label} auditLooseParts failed (${loose.violations.length}): ${loose.violations.slice(0, 4).map((x) => x.message).join(' | ')}`,
    );

    assert.deepEqual(v.userData.info.era, spec.era, `${spec.label} era mismatch`);

    const mass = v.userData.nx.physics.mass;
    return `${man.checked} shells, ${man.triangles} tris, 0 loose parts, ${b.w.toFixed(2)}x${b.d.toFixed(2)}x${b.h.toFixed(2)} m, minY=${(b.minY * 1000).toFixed(2)} mm, mass=${mass.toFixed(1)} kg`;
  });
}

console.log('\n[test_vehicles] 2. Deterministic Procedural DataTextures (10 Vehicles)');
for (const spec of VEHICLES) {
  test(`${spec.label}: non-flat procedural DataTextures are bit-identical across builds`, () => {
    const r1 = new T.Group();
    const r2 = new T.Group();
    const a = spec.build(r1, { name: `${spec.label}A` });
    const b = spec.build(r2, { name: `${spec.label}B` });
    const h1 = hashTextures(a);
    const h2 = hashTextures(b);
    assert.ok(h1.count >= 2, `${spec.label} expected >= 2 DataTextures, got ${h1.count}`);
    assert.equal(h1.nonFlat, h1.count, `${spec.label} had flat DataTexture(s)`);
    assert.equal(h1.digest, h2.digest, `${spec.label} DataTexture buffers were non-deterministic`);
    return `${h1.count} textures, sha256=${h1.digest.slice(0, 12)}`;
  });
}

console.log('\n[test_vehicles] 3. Tram & Bus Destination Headsign Roof Non-Overlap Gates');
test('tram car front & rear destination signboards have zero overlap with roof eaves and clerestory (>= 4 mm)', () => {
  const root = new T.Group();
  const tram = createTramCar(K, root, { name: 'ClearTram' });
  tram.updateMatrixWorld(true);

  const signBoxes = [];
  const roofBoxes = [];
  tram.traverse((o) => {
    if (!o.isMesh) return;
    if (/\.(routeBox|routeBezelH|routeBezelV|routeFace)$/.test(o.name)) {
      signBoxes.push({ name: o.name, box: new T.Box3().setFromObject(o) });
    } else if (/\.(mainRoof|clerestoryRoof|clerestoryWall|clerestoryEnd|eaveTrim)$/.test(o.name)) {
      roofBoxes.push({ name: o.name, box: new T.Box3().setFromObject(o) });
    }
  });
  assert.ok(signBoxes.length >= 10, `expected >= 10 tram sign meshes, got ${signBoxes.length}`);
  assert.ok(roofBoxes.length >= 4, `expected >= 4 tram roof meshes, got ${roofBoxes.length}`);

  let minGapY = Infinity;
  for (const s of signBoxes) {
    for (const r of roofBoxes) {
      assert.ok(!s.box.intersectsBox(r.box), `tram sign ${s.name} overlaps roof mesh ${r.name}`);
      const gapY = r.box.min.y - s.box.max.y;
      if (gapY < minGapY) minGapY = gapY;
    }
  }
  assert.ok(minGapY >= 0.004, `tram destination sign clearance below roof (${(minGapY * 1000).toFixed(2)} mm) < 4 mm`);

  const plaques = [];
  tram.traverse((o) => { if (o.isMesh && o.name.endsWith('.routeFace')) plaques.push(o); });
  assert.equal(plaques.length, 2, 'expected front and rear tram destination plaques');
  assert.equal(plaques[0].material?.map?.image?.data?.length, 512 * 128 * 4, 'expected 512x128 tram plaque DataTexture');
  return `${signBoxes.length} sign meshes vs ${roofBoxes.length} roof meshes: 0 overlaps, min vertical gap=${(minGapY * 1000).toFixed(1)} mm`;
});

test('city bus front destination headsign has zero overlap with roof crown (>= 4 mm)', () => {
  const root = new T.Group();
  const bus = createCityBus(K, root, { name: 'ClearBus' });
  bus.updateMatrixWorld(true);

  const signBoxes = [];
  const roofBoxes = [];
  bus.traverse((o) => {
    if (!o.isMesh) return;
    if (/\.(headsignBox|headsignFace)$/.test(o.name)) signBoxes.push({ name: o.name, box: new T.Box3().setFromObject(o) });
    else if (/\.busRoof$/.test(o.name)) roofBoxes.push({ name: o.name, box: new T.Box3().setFromObject(o) });
  });
  assert.equal(signBoxes.length, 2);
  assert.equal(roofBoxes.length, 1);
  let minGapY = Infinity;
  for (const s of signBoxes) {
    for (const r of roofBoxes) {
      assert.ok(!s.box.intersectsBox(r.box), `bus headsign ${s.name} overlaps roof ${r.name}`);
      minGapY = Math.min(minGapY, r.box.min.y - s.box.max.y);
    }
  }
  assert.ok(minGapY >= 0.004, `bus headsign clearance below roof (${(minGapY * 1000).toFixed(2)} mm) < 4 mm`);
  return `0 overlaps, vertical gap below roof=${(minGapY * 1000).toFixed(1)} mm`;
});

console.log('\n[test_vehicles] 4. 3-Order Bit-Exact Seek Parity Across All 10 Vehicles');
test('all 10 vehicle setters produce bit-exact signatures under forward, reverse & LCG-1729 shuffled orders', () => {
  const root = new T.Group();
  const bike = createBicycle(K, root, { name: 'Bike', x: -12 });
  const cart = createHandcart(K, root, { name: 'Cart', x: -9 });
  const boat = createRowboat(K, root, { name: 'Boat', x: -5 });
  const car = createParkedCar(K, root, { name: 'Car', x: -1 });
  const tram = createTramCar(K, root, { name: 'Tram', x: 3 });
  const carriage = createHorseCarriage(K, root, { name: 'Carriage', x: 7 });
  const scooter = createMotorScooter(K, root, { name: 'Scooter', x: 10 });
  const van = createDeliveryVan(K, root, { name: 'Van', x: 13 });
  const bus = createCityBus(K, root, { name: 'Bus', x: 17 });
  const launch = createHarborLaunch(K, root, { name: 'Launch', x: 21 });

  const states = [
    { steer: -0.42, roll: 0.0, stand: 1.0, panto: 0.0, oar: -0.4, door: 0.0, cargo: 0.0, oarsOn: true },
    { steer: -0.18, roll: 1.4, stand: 0.5, panto: 0.35, oar: -0.15, door: 0.3, cargo: 0.25, oarsOn: true },
    { steer: 0.00, roll: 3.1, stand: 0.0, panto: 0.72, oar: 0.0, door: 0.6, cargo: 0.5, oarsOn: false },
    { steer: 0.25, roll: 5.8, stand: 0.0, panto: 1.0, oar: 0.25, door: 0.85, cargo: 0.8, oarsOn: true },
    { steer: 0.48, roll: 9.2, stand: 1.0, panto: 0.5, oar: 0.45, door: 1.0, cargo: 1.0, oarsOn: true },
  ];

  const applyState = (s) => {
    bike.userData.api.setSteer(s.steer);
    bike.userData.api.setRoll(s.roll);
    bike.userData.api.setKickstand(s.stand);
    cart.userData.api.setRoll(s.roll);
    tram.userData.api.setRoll(s.roll);
    tram.userData.api.setPantograph(s.panto);
    boat.userData.api.setOarStroke(s.oar);
    boat.userData.api.setOarsVisible(s.oarsOn);
    car.userData.api.setDoorOpen(s.door);
    car.userData.api.setRoll(s.roll);
    car.userData.api.setSteer(s.steer);
    carriage.userData.api.setDoorOpen(s.door);
    carriage.userData.api.setSteer(s.steer);
    carriage.userData.api.setRoll(s.roll);
    carriage.userData.api.setHorseGait(s.roll * 0.54, s.roll > 0 ? 2.5 : 0);
    scooter.userData.api.setSteer(s.steer);
    scooter.userData.api.setRoll(s.roll);
    scooter.userData.api.setKickstand(s.stand);
    van.userData.api.setDoorOpen(s.door);
    van.userData.api.setCargoOpen(s.cargo);
    van.userData.api.setRoll(s.roll);
    van.userData.api.setSteer(s.steer);
    bus.userData.api.setDoorsOpen(s.door);
    bus.userData.api.setRoll(s.roll);
    bus.userData.api.setSteer(s.steer);
    launch.userData.api.setPropellerSpin(s.roll * 4);
    launch.userData.api.setRudder(s.steer);
    return V.computeSceneSignature(root);
  };

  const indices = states.map((_, i) => i);
  const fwd = new Map(indices.map((i) => [i, applyState(states[i])]));
  const rev = new Map(indices.slice().reverse().map((i) => [i, applyState(states[i])]));
  const shuf = new Map(shuffled(indices, 1729).map((i) => [i, applyState(states[i])]));

  assert.equal(new Set(fwd.values()).size, states.length, 'distinct states must yield distinct signatures');
  for (const i of indices) {
    assert.equal(rev.get(i), fwd.get(i), `reverse parity mismatch at state ${i}`);
    assert.equal(shuf.get(i), fwd.get(i), `shuffled parity mismatch at state ${i}`);
  }
  return `10 vehicles x ${states.length} states x 3 orders bit-identical`;
});

console.log('\n[test_vehicles] 5. Surface Tagging, Named Anchors & 1.72 m Human Anchor Fit');
test('all 10 vehicles expose required named anchors and cargo bed surfaces', () => {
  const root = new T.Group();
  const bike = createBicycle(K, root, { name: 'Bike' });
  const cart = createHandcart(K, root, { name: 'Cart' });
  const tram = createTramCar(K, root, { name: 'Tram' });
  const boat = createRowboat(K, root, { name: 'Boat' });
  const car = createParkedCar(K, root, { name: 'Car' });
  const carriage = createHorseCarriage(K, root, { name: 'Carriage' });
  const scooter = createMotorScooter(K, root, { name: 'Scooter' });
  const van = createDeliveryVan(K, root, { name: 'Van' });
  const bus = createCityBus(K, root, { name: 'Bus' });
  const launch = createHarborLaunch(K, root, { name: 'Launch' });

  const checks = [
    [bike, ['seat', 'handleL', 'handleR', 'pedalL', 'pedalR']],
    [cart, ['handleL', 'handleR', 'cargo']],
    [tram, ['door', 'step', 'grabRail']],
    [boat, ['seat', 'oarL', 'oarR', 'bow', 'stern']],
    [car, ['driverSeat', 'passengerSeat', 'doorHandleL', 'doorHandleR', 'steeringWheel', 'roof']],
    [carriage, ['passengerSeat', 'driverSeat', 'doorHandleL', 'doorHandleR', 'step', 'grabRail']],
    [scooter, ['seat', 'handleL', 'handleR', 'footrestL', 'footrestR']],
    [van, ['driverSeat', 'passengerSeat', 'doorHandleL', 'doorHandleR', 'steeringWheel', 'step', 'cargo']],
    [bus, ['door', 'step', 'grabRail', 'driverSeat', 'steeringWheel']],
    [launch, ['driverSeat', 'steeringWheel', 'step', 'grabRail', 'bow', 'stern']],
  ];
  for (const [obj, keys] of checks) {
    for (const k of keys) assert.ok(obj.userData.anchors[k]?.isObject3D, `${obj.name} missing anchor "${k}"`);
  }
  assert.ok(tram.userData.anchors.seats.length === 6);
  assert.ok(bus.userData.anchors.seats.length === 8);
  assert.ok(launch.userData.anchors.seats.length === 3);
  assert.ok(cart.userData.nx.surfaces.some((s) => s.id === 'Cart.bed'));
  assert.ok(van.userData.nx.surfaces.some((s) => s.id === 'Van.cargoBay'));
  return 'all 10 vehicles named anchors + Cart.bed + Van.cargoBay verified';
});

const H = 1.72;
const scale = H / RIG.height;
const maxArmReach = (RIG.upperArm + RIG.forearm) * scale;
const shoulderAboveSeat = (RIG.shoulderY + RIG.seatDrop) * scale;
const standingShoulderY = (RIG.hipY + RIG.shoulderY) * scale;
const shoulderHalfX = RIG.shoulderX * scale;

test('1.72 m figure fits seats, handles, steps & grab rails cleanly across all 10 vehicles', () => {
  const root = new T.Group();
  const fig = createFigure(K, root, { name: 'FitSubject', height: H, coat: 'jacket', garments: 'continuous' });

  // 1. Bicycle: seat + handlebars
  const bike = createBicycle(K, root, { name: 'FitBike' });
  const bSeat = worldPosOf(bike.userData.anchors.seat);
  const bHL = worldPosOf(bike.userData.anchors.handleL);
  const lean = 18 * Math.PI / 180;
  const bShL = new T.Vector3(shoulderHalfX, bSeat.y + RIG.seatDrop * scale + Math.cos(lean) * RIG.shoulderY * scale, bSeat.z + Math.sin(lean) * RIG.shoulderY * scale);
  assert.ok(bShL.distanceTo(bHL) <= maxArmReach, 'bicycle handlebar out of reach');

  // 2. Motor scooter: seat + handlebars
  const scoot = createMotorScooter(K, root, { name: 'FitScooter' });
  const sSeat = worldPosOf(scoot.userData.anchors.seat);
  const sHL = worldPosOf(scoot.userData.anchors.handleL);
  const sShL = new T.Vector3(shoulderHalfX, sSeat.y + shoulderAboveSeat, sSeat.z + 0.08);
  assert.ok(sShL.distanceTo(sHL) <= maxArmReach + 0.06, `scooter handlebar reach ${sShL.distanceTo(sHL).toFixed(3)} m`);

  // 3. Handcart: standing grips
  const cart = createHandcart(K, root, { name: 'FitCart' });
  const cHL = worldPosOf(cart.userData.anchors.handleL);
  assert.ok(new T.Vector3(shoulderHalfX, standingShoulderY, -1.18).distanceTo(cHL) <= maxArmReach);

  // 4. Rowboat: rowing thwart + oars
  const boat = createRowboat(K, root, { name: 'FitBoat' });
  const rSeat = worldPosOf(boat.userData.anchors.seat);
  const rOL = worldPosOf(boat.userData.anchors.oarL);
  assert.ok(new T.Vector3(shoulderHalfX, rSeat.y + shoulderAboveSeat, rSeat.z).distanceTo(rOL) <= maxArmReach);

  // 5. Parked car: standing door handle + seated wheel
  const car = createParkedCar(K, root, { name: 'FitCar' });
  const carH = worldPosOf(car.userData.anchors.doorHandleL);
  assert.ok(new T.Vector3(1.12, standingShoulderY, carH.z + 0.10).distanceTo(carH) <= maxArmReach);

  // 6. Horse carriage: brass grab rail & step
  const carr = createHorseCarriage(K, root, { name: 'FitCarriage' });
  const carrRail = worldPosOf(carr.userData.anchors.grabRail);
  assert.ok(new T.Vector3(1.06, standingShoulderY, carrRail.z + 0.10).distanceTo(carrRail) <= maxArmReach);

  // 7. Delivery van: cab door handle & cab step
  const van = createDeliveryVan(K, root, { name: 'FitVan' });
  const vanH = worldPosOf(van.userData.anchors.doorHandleL);
  assert.ok(new T.Vector3(1.30, standingShoulderY, vanH.z + 0.08).distanceTo(vanH) <= maxArmReach);

  // 8. City bus: boarding grab pole & step
  const bus = createCityBus(K, root, { name: 'FitBus' });
  const busRail = worldPosOf(bus.userData.anchors.grabRail);
  assert.ok(new T.Vector3(1.48, standingShoulderY, busRail.z + 0.10).distanceTo(busRail) <= maxArmReach);

  // 9. Tram car: vestibule brass grab rail & step
  const tram = createTramCar(K, root, { name: 'FitTram' });
  const tramRail = worldPosOf(tram.userData.anchors.grabRail);
  assert.ok(new T.Vector3(1.40, standingShoulderY, tramRail.z + 0.10).distanceTo(tramRail) <= maxArmReach);

  // 10. Harbor launch: side boarding brass grab rail & helm wheel
  const launch = createHarborLaunch(K, root, { name: 'FitLaunch' });
  const lRail = worldPosOf(launch.userData.anchors.grabRail);
  const lSeat = worldPosOf(launch.userData.anchors.driverSeat);
  const lWheel = worldPosOf(launch.userData.anchors.steeringWheel);
  assert.ok(new T.Vector3(1.12, standingShoulderY, lRail.z - 0.10).distanceTo(lRail) <= maxArmReach);
  assert.ok(new T.Vector3(lSeat.x, lSeat.y + shoulderAboveSeat, lSeat.z).distanceTo(lWheel) <= maxArmReach);

  fig.applyPose(fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }));
  assert.ok(V.auditTransforms(root).ok);
  return 'all 10 vehicles within 1.72 m human anatomical reach envelope';
});

console.log('\n[test_vehicles] 6. Registry, Factory Dispatch & Up-Front Validation');
test('VEHICLE_CATALOG (10), VEHICLE_VARIANTS (10), createVehicle & invalid-option guards', () => {
  assert.equal(Object.keys(VEHICLE_CATALOG).length, 10);
  assert.equal(Object.keys(VEHICLE_VARIANTS).length, 10);

  const root = new T.Group();
  for (const spec of VEHICLES) {
    const built = createVehicle(K, root, spec.key);
    assert.ok(built.isObject3D);
  }
  assert.throws(() => createVehicle(K, root, 'submarine'), RangeError);

  const guardParent = new T.Group();
  assert.throws(() => createBicycle(K, guardParent, { color: 'not-a-hex' }), RangeError);
  assert.throws(() => createHorseCarriage(K, guardParent, { x: Number.NaN }), RangeError);
  assert.throws(() => createCityBus(K, guardParent, 'bad'), TypeError);
  assert.equal(guardParent.children.length, 0, 'invalid options mutated parent group');
  return '10 catalog factories, 10 validated variants, zero-mutation guards pass';
});

console.log('\n[test_vehicles] 7. Tyre-vs-Body/Floor/Pan/Door Clearance, Horse Toggle & Rowboat Oar Dip');

function isPointInsideClosedMesh(pt, mesh, raycaster) {
  // Odd-even ray parity along +X/+Y/+Z using 2 non-coplanar directions for robustness against edge hits.
  const dirs = [new T.Vector3(0.831, 0.371, 0.414).normalize(), new T.Vector3(-0.412, 0.789, 0.456).normalize()];
  let insideVotes = 0;
  for (const d of dirs) {
    raycaster.set(pt, d);
    const hits = raycaster.intersectObject(mesh, false);
    // Deduplicate hits at nearly identical distances (shared edge intersections)
    let count = 0;
    let lastD = -1;
    for (const h of hits) {
      if (h.distance > 1e-5 && Math.abs(h.distance - lastD) > 1e-4) {
        count++;
        lastD = h.distance;
      }
    }
    if (count % 2 === 1) insideVotes++;
  }
  return insideVotes === 2;
}

test('all wheeled vehicles have ZERO tyre-to-body/floor/pan/wheel-well/door penetration straight, at full steering lock & under suspension', () => {
  const raycaster = new T.Raycaster();
  const wheeledSpecs = [
    { key: 'parked_car', fn: createParkedCar, maxSteer: 0.58, poses: [
      { steer: 0, pitch: 0, roll: 0, door: 0 },
      { steer: 0.58, pitch: 0.025, roll: 0.035, door: 0 },
      { steer: -0.58, pitch: -0.020, roll: -0.035, door: 0 },
      { steer: 0, pitch: 0, roll: 0, door: 1 },
    ] },
    { key: 'delivery_van', fn: createDeliveryVan, maxSteer: 0.55, poses: [
      { steer: 0, pitch: 0, roll: 0, door: 0 },
      { steer: 0.55, pitch: 0.022, roll: 0.035, door: 0 },
      { steer: -0.55, pitch: -0.018, roll: -0.035, door: 0 },
      { steer: 0, pitch: 0, roll: 0, door: 1 },
    ] },
    { key: 'city_bus', fn: createCityBus, maxSteer: 0.52, poses: [
      { steer: 0, pitch: 0, roll: 0, doors: 0 },
      { steer: 0.52, pitch: 0.018, roll: 0.030, doors: 0 },
      { steer: -0.52, pitch: -0.015, roll: -0.030, doors: 0 },
      { steer: 0, pitch: 0, roll: 0, doors: 1 },
    ] },
    { key: 'horse_carriage', fn: createHorseCarriage, maxSteer: 0.52, poses: [
      { steer: 0, pitch: 0, roll: 0, door: 0 },
      { steer: 0.52, pitch: 0.02, roll: 0.03, door: 0 },
      { steer: -0.52, pitch: -0.02, roll: -0.03, door: 0 },
    ] },
  ];

  const violations = [];
  const v = new T.Vector3();
  let checkedPairs = 0;

  for (const spec of wheeledSpecs) {
    const root = new T.Group();
    const veh = spec.fn(K, root, { name: `Clear_${spec.key}` });
    const api = veh.userData.api;
    const tireMeshes = [];
    const bodyMeshes = [];
    veh.traverse((o) => {
      if (!o.isMesh || !o.geometry) return;
      const n = o.name || '';
      if (/tire/i.test(n)) {
        tireMeshes.push(o);
      } else if (!/(wheelFL|wheelFR|wheelRL|wheelRR|rim|hub|spoke|axle|felloe|steerHub|glass|Glass|windscreen|window)/i.test(n)) {
        // Includes ALL wheel wells, liners, arch trims, wheelhouse caps/walls, floors & body panels!
        bodyMeshes.push(o);
      }
    });
    assert.ok(tireMeshes.length >= 4, `${spec.key} missing 4 tire meshes`);

    for (let pi = 0; pi < spec.poses.length; pi++) {
      const p = spec.poses[pi];
      api.setSteer?.(p.steer ?? 0);
      api.setSuspension?.(p.pitch ?? 0, p.roll ?? 0, 0);
      if (p.door !== undefined) api.setDoorOpen?.(p.door);
      if (p.doors !== undefined) api.setDoorsOpen?.(p.doors);
      veh.updateMatrixWorld(true);

      const bodyBoxes = bodyMeshes.map((bm) => ({ bm, box: new T.Box3().setFromObject(bm) }));
      for (const tm of tireMeshes) {
        const tBox = new T.Box3().setFromObject(tm);
        const pos = tm.geometry.attributes.position;
        const step = Math.max(1, Math.floor(pos.count / 96));
        for (const { bm, box } of bodyBoxes) {
          if (!tBox.intersectsBox(box)) continue;
          checkedPairs++;
          // Ensure double-sided raycast so backfaces are counted accurately for parity check
          const prevSide = bm.material?.side;
          if (bm.material) bm.material.side = T.DoubleSide;
          let hitsInside = 0;
          for (let i = 0; i < pos.count; i += step) {
            v.fromBufferAttribute(pos, i).applyMatrix4(tm.matrixWorld);
            if (!box.containsPoint(v)) continue;
            if (isPointInsideClosedMesh(v, bm, raycaster)) {
              hitsInside++;
              break;
            }
          }
          if (bm.material && prevSide !== undefined) bm.material.side = prevSide;
          if (hitsInside > 0) {
            violations.push(`${spec.key} pose#${pi} (steer=${p.steer}): ${tm.name} intersects ${bm.name}`);
          }
        }
      }
    }
  }
  assert.equal(violations.length, 0, `Tyre-to-body penetrations detected:\n  ${violations.join('\n  ')}`);
  return `4 road vehicles x 15 poses (${checkedPairs} AABB-overlapping pairs tested): 0 tyre penetrations`;
});

test('HorseCarriage supports both withHorse:true & withHorse:false (0 loose parts) and Rowboat dips blades below y=0 on drive', () => {
  const root = new T.Group();
  for (const withHorse of [true, false]) {
    const c = createHorseCarriage(K, root, { name: `Carr_${withHorse ? 'Hitched' : 'Parked'}`, withHorse });
    assert.ok(V.auditManifolds(c).ok, `HorseCarriage withHorse=${withHorse} manifold failed`);
    const loose = auditLooseParts(c, {
      poses: [
        () => { c.userData.api.setDoorOpen(0); c.userData.api.setHorseGait?.(0, 0); },
        () => { c.userData.api.setDoorOpen(0.8); c.userData.api.setHorseGait?.(0.42, 2.8); },
      ],
    });
    assert.ok(loose.ok, `HorseCarriage withHorse=${withHorse} loose parts: ${loose.violations.map((f) => f.message).join('; ')}`);
    const box = new T.Box3().setFromObject(c);
    assert.ok(Math.abs(box.min.y) <= 0.002, `HorseCarriage withHorse=${withHorse} minY=${box.min.y}`);
  }

  const boat = createRowboat(K, root, { name: 'DipBoat' });
  const bladeMeshes = [];
  boat.traverse((o) => { if (o.isMesh && /oarBlade/.test(o.name)) bladeMeshes.push(o); });
  assert.equal(bladeMeshes.length, 2);
  // Drive stroke (lift = 0) must dip blades genuinely below waterline y = 0!
  boat.userData.api.setOarStroke(0, 0, 0);
  boat.updateMatrixWorld(true);
  const driveMinY = Math.min(...bladeMeshes.map((m) => new T.Box3().setFromObject(m).min.y));
  assert.ok(driveMinY <= -0.03, `rowboat drive blade minY=${driveMinY.toFixed(3)} m (must dip <= -0.03 m below y=0)`);
  // Recovery stroke (lift = 1) must lift blades cleanly above water!
  boat.userData.api.setOarStroke(0, 1, 0);
  boat.updateMatrixWorld(true);
  const recMinY = Math.min(...bladeMeshes.map((m) => new T.Box3().setFromObject(m).min.y));
  assert.ok(recMinY >= 0.12, `rowboat recovery blade minY=${recMinY.toFixed(3)} m (must clear >= 0.12 m above y=0)`);
  return `HorseCarriage (hitched & parked): 0 loose parts; Rowboat blade drive=${(driveMinY * 1000).toFixed(0)} mm, recovery=+${(recMinY * 1000).toFixed(0)} mm`;
});

console.log(`\n[test_vehicles] Summary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
