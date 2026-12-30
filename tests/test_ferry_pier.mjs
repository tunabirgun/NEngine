import assert from 'node:assert/strict';
import { createAtelier } from '../src/core/atelier.js';
import { validateEmitter } from '../src/core/emitter_tags.js';
import { createFerryPier, createChannelBuoy, createHarbourBeacon } from '../src/library/ferry_pier.js';
import { auditManifolds, auditTransforms } from '../src/validation/physics_audit.js';
import { createTriangleBoxProbe } from '../src/validation/geometry.js';

const near = (a, b) => assert.ok(Math.abs(a-b) < 1e-5, a + ' differs from ' + b);
function checkGeometry(group) {
  const { open, inverted } = auditManifolds(group);
  assert.deepEqual(open, []);
  assert.deepEqual(inverted, []);
  assert.deepEqual(auditTransforms(group).invalid, []);
  group.traverse(o => {
    if (o.isMesh) assert.ok(o.geometry.attributes.uv.array.every(Number.isFinite));
    for (const source of o.userData.emitters ?? []) assert.deepEqual(validateEmitter(source), []);
  });
}

function blocked(pier, min, max) {
  pier.updateWorldMatrix(true, true);
  const inverse = pier.matrixWorld.clone().invert();
  let hit = false;
  pier.traverseVisible(mesh => {
    if (!hit && mesh.isMesh) {
      hit = createTriangleBoxProbe(mesh.geometry)(inverse.clone().multiply(mesh.matrixWorld), min, max);
    }
  });
  return hit;
}

for (const pbr of [false,true]) {
  const K = createAtelier('night_study', { pbr }), stage = K.group();
  for (const opts of [{ open: -1 }, { deckY: NaN }, { reach: 0 }, { height: 5 }, { yaw: Infinity }]) {
    assert.throws(() => createFerryPier(K, stage, opts), RangeError);
  }
  assert.throws(() => createChannelBuoy(K, stage, { color: 'red' }), RangeError);
  assert.throws(() => createHarbourBeacon(K, stage, { period: 0 }), RangeError);
  assert.equal(stage.children.length, 0);
  const pier = createFerryPier(K, stage, pbr ? { deckY: 1.8, reach: 1.3, height: 2.16 } : {});
  const { api, anchors, info } = pier.userData;
  const { deckY } = info;
  const bounds = new K.T.Box3().setFromObject(pier, true);
  near(bounds.min.x, -14);
  near(bounds.max.x, 14);
  near(bounds.min.z, -14);
  // When pitched up, the side stringer's lower corner extends past the top edge.
  near(bounds.max.z, pbr ? 1.3 + 0.103*0.36/Math.hypot(1.3,0.36) : 2);
  near(anchors.gangwayTip.getWorldPosition(K.V()).z, pbr ? 1.3 : 2);
  near(new K.T.Box3().setFromObject(pier.getObjectByName('landingDeck')).max.y, deckY);
  for (const fender of anchors.fenders) near(new K.T.Box3().setFromObject(fender,true).max.z, info.fenderZ);
  assert.equal(anchors.bollards.length, 4);
  assert.equal(anchors.fenders.length, 8);
  assert.equal(anchors.seats.length, 6);
  assert.equal(anchors.lifeRings.length, 2);
  assert.equal(anchors.deck.userData.nx.anchors.slider.length, 2);
  const stock = new Set();
  pier.traverse(o => { if (o.isMesh) stock.add(o.material); });
  for (const name of ['flutedGlass','zellige','travertine','herringboneOak','terracotta','verdigris']) {
    assert.ok(stock.has(K.m[name]), name);
  }
  stage.position.set(1.6, 2.3, -4.5);
  stage.rotation.y = -1.1;
  pier.position.set(-3, 0.3, 2);
  pier.rotation.y = 0.42;
  checkGeometry(pier);
  const min = K.V(-0.78,deckY+0.024,-14), max = K.V(0.78,deckY+2.15,0);
  assert.equal(blocked(pier, min, max), false);
  api.setGate(0);
  assert.equal(blocked(pier, min, max), true);
  api.setGate(1);
  assert.equal(blocked(pier, min, max), false);
  api.setClock(195);
  near(anchors.clock.getObjectByName('minuteHand').rotation.z, -Math.PI/2);
  for (const [reach,rise] of [[1.5,0.36],[4,-0.5],[0.45,0],[1.5,0.36]]) {
    api.setGangway(reach,deckY+rise);
    const local = (o, point = K.V()) => pier.worldToLocal(o.localToWorld(point));
    const bed = pier.getObjectByName('rampBed');
    const { height,depth,width } = bed.geometry.parameters;
    near(width, info.gangwayWidth);
    for (const end of [0,1]) {
      const target = K.V(0, deckY+rise*end, reach*end);
      near(local(end ? anchors.gangwayTip : anchors.gangwayHinge).distanceTo(target), 0);
      near(local(bed,K.V(0,height/2,depth*(end-0.5))).distanceTo(target), 0);
    }
  }
  assert.throws(() => api.setGangway(2,Infinity), RangeError);
  assert.throws(() => api.setGate(1.01), RangeError);
  assert.throws(() => api.setClock(NaN), RangeError);
  for (const factory of [createHarbourBeacon, createChannelBuoy]) {
    const g = factory(K, stage, { x: 8, z: 6, yaw: 1, period: 4, phase: 1 });
    const { api, anchors, emitters, info } = g.userData;
    const lens = g.getObjectByName('lens').material;
    const other = factory(K, null, { lit: false });
    const otherLens = other.getObjectByName('lens').material;
    assert.notEqual(lens, otherLens);
    near(anchors.lantern.position.y, info.lanternY);
    near(anchors.waterline.position.y, 0);
    assert.equal(emitters[0].anchor, anchors.lantern);
    checkGeometry(g);
    for (const [t, level] of [[-1,1],[1,0],[3,1],[11,1],[1,0],[-1,1]]) {
      api.seek(t);
      near(emitters[0].state.level, level);
      near(lens.emissiveIntensity, level*3.5);
      near(otherLens.emissiveIntensity, 0);
    }
    api.setLit(false);
    api.seek(3);
    near(lens.emissiveIntensity, 0);
    api.setLit(true);
    near(lens.emissiveIntensity, 3.5);
    assert.throws(() => api.seek(NaN), RangeError);
  }
}
console.log('PASS ferry pier geometry, boarding clearance, ramp travel and navigation lights');
