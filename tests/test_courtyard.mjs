import assert from 'node:assert/strict';
import { core, library as L, validation as V } from 'nengine';

const T = core.THREE;
const near = (a, b, eps = 1e-5) => assert.ok(Math.abs(a - b) < eps, a + ' differs from ' + b);
function blocked(root, min, max) {
  root.updateWorldMatrix(true, true);
  const local = root.matrixWorld.clone().invert();
  let hit = false;
  root.traverseVisible(mesh => {
    if (!mesh.isMesh || hit) return;
    hit = V.createTriangleBoxProbe(mesh.geometry)(local.clone().multiply(mesh.matrixWorld), min, max);
  });
  return hit;
}

for (const [theme, yaw, pbr] of [['night_study', 0, false], ['archival_paper', 0.4, true], ['night_study', -1.1, true]]) {
  const K = core.createAtelier(theme, { pbr });
  for (const row of Object.values(L.COURTYARD_VARIANTS)) {
    assert.equal(L.COURTYARD_CATALOG[row.factory], L[row.factory]);
    const stage = K.group(), spot = K.group(stage, 1.3, 0, -0.8);
    spot.rotation.y = yaw;
    const g = L[row.factory](K, spot);
    const { anchors, api, info } = g.userData;
    assert.equal(info.variant, row.id);
    assert.equal(info.setting.style, row.style);
    const body = L.measureBody(g, row.body);
    assert.deepEqual(body.unresolved, []);
    near(body.bounds.min[1], 0);
    near(body.mass / row.mass.value, 1, 0.01);
    for (const [i, size] of [row.dims.w, row.dims.h, row.dims.d].entries()) {
      near(body.bounds.max[i] - body.bounds.min[i], size);
    }
    assert.ok(V.auditManifolds(g).ok && V.auditTransforms(g).ok);
    assert.ok(L.auditArchitecture(g).ok);
    const report = V.auditPhysicalPlausibility(stage);
    assert.deepEqual(report.violations, []);
    g.traverse(o => {
      if (!o.isMesh) return;
      assert.ok(o.geometry.attributes.uv.array.every(Number.isFinite));
    });
    if (row.id === 'span.courtyard_arcade') {
      assert.equal(anchors.passages.length, 2);
      for (const { position: { x } } of anchors.passages) {
        assert.ok(!blocked(g, K.V(x-1.10,0.01,-0.55), K.V(x+1.10,2.06,0.55)));
        assert.ok(blocked(g, K.V(x-0.05,3.1,-0.55), K.V(x+0.05,3.34,0.55)));
      }
      const surface = g.getObjectByName('voussoirs').geometry.attributes;
      for (let i = 0; i < surface.position.count; i++) {
        if (surface.normal.getZ(i) < 0.999) continue;
        near(surface.uv.getX(i), surface.position.getX(i));
        near(surface.uv.getY(i), surface.position.getY(i));
      }
    } else if (row.id === 'wall.timber_shopfront') {
      const a = K.V(-0.34,0.06,-0.64), b = K.V(0.34,2.08,0.70);
      assert.ok(blocked(g, a, b));
      api.setOpen(Math.PI/2);
      assert.ok(!blocked(g, a, b));
      near(anchors.leaf.rotation.y, -Math.PI/2);
      api.setOpen(0);
      assert.ok(blocked(g, a, b));
      assert.equal(L.operationOf(g).type, 'hinged');
    } else {
      const jet = g.getObjectByName('water');
      assert.equal(jet.visible, false);
      api.setFlow(0.25);
      near(jet.scale.x, 0.5);
      near(anchors.wheel.rotation.y, Math.PI/8);
      assert.throws(() => api.setFlow(NaN), RangeError);
      assert.throws(() => api.setFlow(1.001), RangeError);
      api.setFlow(1);
      const stream = g.getObjectByName('stream');
      near(stream.position.y + stream.geometry.parameters.height/2, 0);
      near(anchors.outlet.position.y - stream.geometry.parameters.height, 0.485);
      assert.ok(!blocked(g, K.V(0.13,0.58,0.31), K.V(0.2,0.78,0.50)));
      assert.ok(blocked(g, K.V(0.13,0.425,0.31), K.V(0.2,0.49,0.50)));
      api.setFlow(0);
      assert.equal(jet.visible, false);
      near(anchors.wheel.rotation.y, 0);
    }
  }
}

const K = core.createAtelier(), parent = K.group();
for (const bays of [0, 1.5, 7, Infinity]) assert.throws(() => L.createCourtyardArcade(K, parent, { bays }), RangeError);
assert.equal(parent.children.length, 0);
for (const bays of [1, 3, 6]) {
  const g = L.createCourtyardArcade(K, parent, { bays });
  assert.equal(g.userData.anchors.passages.length, bays);
  assert.deepEqual(V.auditPhysicalPlausibility(g).violations, []);
}
console.log('PASS courtyard architecture, physical bodies, portals and flow');
