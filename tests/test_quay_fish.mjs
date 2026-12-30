import assert from 'node:assert/strict';
import { createAtelier, THREE as T } from '../src/core/index.js';
import { auditManifolds } from '../src/validation/physics_audit.js';
import { QUAY_SECTION } from '../src/library/karakoy.js';
import { depthAtQuay } from '../showcase/quay_ground.js';
import { quayFish } from '../showcase/quay_fish.js';

const K = createAtelier();
const {root,mesh,update} = quayFish(K,K.group());
assert.ok(auditManifolds(root).ok);
assert.ok(mesh.isInstancedMesh && mesh.material.isMeshStandardMaterial && !mesh.material.transparent);
assert.equal(mesh.geometry.morphAttributes.position.length,2);
mesh.geometry.computeBoundingBox();
const length = mesh.geometry.boundingBox.getSize(new T.Vector3()).z;
const previous = Array.from({length:mesh.count}, () => new T.Vector3());
const point = new T.Vector3(), direction = new T.Vector3(), step = new T.Vector3();
const matrix = new T.Matrix4();
let nearest = Infinity, fastest = 0, slowest = Infinity;
for (let frame = 0; frame <= 59*24; frame++) {
  update(frame/24);
  let south = 0;
  for (const [i,last] of previous.entries()) {
    mesh.getMatrixAt(i,matrix);
    point.setFromMatrixPosition(matrix);
    direction.setFromMatrixColumn(matrix,2);
    const size = length*direction.length();
    assert.ok(.16 <= size && size <= .201 && matrix.determinant() > 0);
    const {x,y,z} = point;
    if (x > 0) {
      south++;
      assert.ok(z > QUAY_SECTION.front-3.9 && z < QUAY_SECTION.front-1.1 && x > 12.1 && x < 39.9 && y < -4 && y > -13);
    } else {
      assert.ok(x > -63.6 && x < -60.1 && z > 12.1 && z < 84.9 && y < -2.1 && y > -10);
    }
    assert.ok(y > -depthAtQuay(x,z)+.11);
    if (frame) {
      step.subVectors(point,last);
      assert.ok(direction.dot(step) > 0);
      fastest = Math.max(fastest,24*step.length());
      slowest = Math.min(slowest,24*step.length());
    }
    for (let j = 0; j < i; j++) nearest = Math.min(nearest,point.distanceToSquared(previous[j]));
    last.copy(point);
  }
  assert.ok(south >= 24 && mesh.count-south >= 100);
}
assert.ok(nearest > .20**2 && fastest < 1.3 && slowest > .1);
function snapshot(t) {
  update(t);
  return [mesh.instanceMatrix.array.slice(),mesh.instanceColor.array.slice(),
    mesh.morphTexture.image.data.slice()];
}
const pass = snapshot(22.12), turn = snapshot(52.71);
assert.notDeepEqual(pass[1],turn[1]);
assert.notDeepEqual(pass[2],turn[2]);
assert.deepEqual(snapshot(22.12),pass);
assert.deepEqual(snapshot(52.71),turn);
console.log('PASS quay shoals',mesh.count,'fish, minimum separation (m)',Math.sqrt(nearest));
