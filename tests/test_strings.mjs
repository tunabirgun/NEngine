import assert from 'node:assert/strict';
import { createAtelier, THREE } from 'nengine/core';
import { createParlorGuitar, createUprightBass } from 'nengine/library';

const cases = [
  { x: 0, y: 0, z: 0, yaw: 0, held: false },
  { x: -0.4, y: 0.3, z: 0.7, yaw: 0.65, held: false },
  { x: 0.5, y: 1.1, z: -0.9, yaw: -0.28, held: true },
];

for (const [factory, count] of [[createUprightBass, 4], [createParlorGuitar, 6]]) {
  for (const placement of cases) {
    const K = createAtelier();
    const scene = new THREE.Group();
    scene.position.set(2, 0.38, -1);
    scene.rotation.y = 0.35;
    scene.updateMatrixWorld(true);
    const materials = { wire: K.m.gold };
    const item = factory(K, scene, { ...placement, materials });
    const { info, api, anchors, nx } = item.userData;
    assert.equal(item.parent, scene);
    assert.equal(nx.prop.held, placement.held);
    assert.equal(nx.prop.instrument, true);
    assert.equal(info.stringCount, count);
    assert.equal(anchors.fingerboard, item.getObjectByName('Fingerboard'));
    assert.ok(anchors.bridge.isMesh);
    assert.ok(info.nutY > info.fingerboardEnd && info.fingerboardEnd > info.bridgeY);
    if (placement.held) {
      assert.equal(info.originY, 0);
      assert.ok(item.userData.nxDynamic);
      item.rotation.x = -0.18;
      item.rotation.z = 0.31;
    } else {
      const bounds = new THREE.Box3().setFromObject(item, true);
      assert.ok(Math.abs(bounds.min.y - scene.position.y - placement.y) < 1e-6);
      assert.ok(Math.abs(nx.prop.localMinY) < 1e-6);
    }
    if (count === 4) {
      assert.ok(Math.abs(anchors.endpin.position.y + info.endpinLength - info.originY) < 1e-9);
      assert.ok(api.boardDepth(info.nutY) < api.boardDepth(info.fingerboardEnd));
      assert.ok(Math.abs(info.nutY - info.bridgeY - 1.038) < 1e-9);
    } else {
      assert.equal(api.boardDepth(info.nutY), info.boardZ);
    }

    item.updateWorldMatrix(true, true);
    const point = new THREE.Vector3();
    for (let i = 0; i < count; i++) {
      const wire = item.getObjectByName(`String ${i + 1}`);
      assert.equal(wire.material, materials.wire);
      wire.geometry.computeBoundingBox();
      const { min, max } = wire.geometry.boundingBox;
      for (const u of [1, 0, 0.5, 0.1, 1]) {
        assert.equal(api.stringPoint(i, u, point), point);
        const geometryPoint = new THREE.Vector3(0, min.y + u * (max.y - min.y), 0);
        assert.ok(item.localToWorld(point).distanceTo(wire.localToWorld(geometryPoint)) < 1e-6);
      }
    }
    assert.throws(() => api.stringPoint(count, 0, point), RangeError);
    assert.throws(() => api.stringPoint(-1, 0, point), RangeError);
    assert.throws(() => api.stringPoint(0, 1.1, point), RangeError);
  }
}

console.log('Acoustic instruments passed floor, placement, articulation and string contact checks.');
