import assert from 'node:assert/strict';
import { createAtelier, THREE as T } from '../src/core/index.js';
import { createSeaSurface } from '../src/library/sea_surface.js';
import { auditManifolds } from '../src/validation/physics_audit.js';
import { quayGulls } from '../showcase/quay_gulls.js';
import { waterBox } from '../showcase/quay_section.js';

const K = createAtelier(), root = K.group();
const sea = createSeaSurface(K, null, {
  ...waterBox, wind:4.6, toward:128, seed:57, swell:{height:.037,wavelength:8.16,toward:-23},
});
const update = quayGulls(K,root,sea);
const parts = root.getObjectByName('Quay gulls').children;
const [bodies,arm,tip] = parts;
const takeoff = 4, first = takeoff+1;
const flock = bodies.count-first;
assert.ok(auditManifolds(root).ok);
assert.equal(parts.length,5);
assert.ok(flock >= 7 && flock <= 10);
for (const part of parts) {
  assert.ok(part.isInstancedMesh && part.count === bodies.count);
  part.geometry.computeBoundingBox();
}

const m = new T.Matrix4(), box = new T.Box3(), bounds = new T.Box3();
const positions = Array.from({length:bodies.count}, () => new T.Vector3());
const point = new T.Vector3(), span = new T.Vector3();
const up = new T.Vector3(), forward = new T.Vector3(), step = new T.Vector3();
const glide = new Uint32Array(flock), flap = new Uint32Array(flock);
// Allow for the moored ships' masts and heave, and the entire taxi run.
const envelopes = [
  new T.Box3(new T.Vector3(-29,0,1),new T.Vector3(-12,22,69)),
  new T.Box3(new T.Vector3(12,0,32),new T.Vector3(59,16,47)),
  new T.Box3(new T.Vector3(-64,0,81),new T.Vector3(113,5,89)),
];
const water = (p,t) => sea.position.y + sea.userData.api.heightAt(p.x-sea.position.x,p.z-sea.position.z,t);
let rest = 0, airborne = 0, closest = Infinity, fastest = 0;
let minAngle = Infinity, maxAngle = -Infinity, mixed = 0;
for (let f = 0; f <= 59*60; f++) {
  const t = f/60;
  update(t);
  let gliding = 0, flapping = 0;
  for (const [i,p] of positions.entries()) {
    bodies.getMatrixAt(i,m);
    point.setFromMatrixPosition(m);
    if (f) fastest = Math.max(fastest,point.distanceTo(p));
    if (i === 0) {
      const a = .55*t+2.1;
      assert.ok(Math.abs(point.x-(-43.5+9.2*Math.cos(a))) < 1e-5);
      assert.ok(Math.abs(point.z-(35+19*Math.sin(a))) < 1e-5);
      assert.ok(Math.abs(point.y-(10.8+2.1*Math.sin(.79*a+2.1))) < .012);
    }
    if (i >= first) {
      if (f) {
        step.subVectors(point,p);
        assert.ok(step.length()*60 > 3);
        assert.ok(forward.setFromMatrixColumn(m,2).angleTo(step) < .13);
      }
      up.setFromMatrixColumn(m,1).normalize();
      arm.getMatrixAt(i,m);
      const stroke = span.setFromMatrixColumn(m,0).normalize().dot(up);
      if (Math.abs(stroke+Math.sin(.16)) < .001) { glide[i-first]++; gliding++; }
      if (Math.abs(stroke+Math.sin(.16)) > .3) { flap[i-first]++; flapping++; }
    }
    p.copy(point);
    for (let j = 0; j < i; j++) closest = Math.min(closest,p.distanceTo(positions[j]));
    bounds.makeEmpty();
    for (const part of parts) {
      part.getMatrixAt(i,m);
      assert.ok(m.determinant() > 0);
      bounds.union(box.copy(part.geometry.boundingBox).applyMatrix4(m));
      if (i === takeoff && part !== bodies && (Math.abs(t-13) < 2 || Math.abs(t-55) < 2)) {
        const vertices = part.geometry.attributes.position;
        for (let j = 0; j < vertices.count; j++) {
          point.fromBufferAttribute(vertices,j).applyMatrix4(m);
          assert.ok(point.y > water(point,t),'wing hits the surface at ' + t);
        }
      }
    }
    const {min,max} = bounds;
    assert.ok(min.x >= -62 && max.x <= 60 && min.z >= 0 && max.z <= 90);
    if (i >= first) {
      assert.ok(min.y > 5 && max.y < 34 && min.z > 20);
      for (const ship of envelopes) assert.ok(!bounds.intersectsBox(ship));
    } else {
      assert.ok(min.x >= -55 && max.x <= -32 && min.z >= 5 && max.z <= 68);
    }
    if (i > 0 && i <= takeoff && (i < takeoff || t <= 13 || t >= 55)) {
      assert.ok(Math.abs(p.y-water(p,t)-.046) < 1e-5);
      assert.ok(min.x >= -53 && max.x <= -33 && min.z >= 7 && max.z <= 66);
      if (i === takeoff && (t < 12 || t > 56)) {
        assert.ok(bounds.getSize(span).length() < 1);
        rest++;
      }
    }
    if (i === takeoff && t > 16 && t < 52 && p.y > 3) airborne++;
  }
  if (gliding && flapping) mixed++;
  for (let i = first; i < bodies.count; i++) {
    let nearest = Infinity;
    for (let j = first; j < bodies.count; j++) if (i !== j) {
      const distance = positions[i].distanceTo(positions[j]);
      assert.ok(distance < 28);
      nearest = Math.min(nearest,distance);
    }
    assert.ok(nearest < 12);
  }
  arm.getMatrixAt(0,m);
  const inner = span.setFromMatrixColumn(m,0);
  tip.getMatrixAt(0,m);
  const angle = inner.angleTo(point.setFromMatrixColumn(m,0));
  minAngle = Math.min(minAngle,angle);
  maxAngle = Math.max(maxAngle,angle);
}
assert.ok(rest >= 14*60 && airborne >= 35*60);
assert.ok(glide.every(n => n > 20*60) && flap.every(n => n > 5*60));
assert.ok(mixed > 30*60,'strokes interrupt each glide independently');
assert.ok(maxAngle-minAngle > .45, 'wrist flexes independently of the shoulder');
assert.ok(closest > 1.6 && fastest < .21);

function snapshot(t) {
  update(t);
  return parts.map(mesh => mesh.instanceMatrix.array.slice());
}
const landing = snapshot(54.26), departure = snapshot(13.42);
snapshot(0);
assert.deepEqual(snapshot(13.42),departure);
assert.deepEqual(snapshot(54.26),landing);
console.log('PASS quay gulls, 59 s at 60 fps, minimum separation (m)',closest,'maximum step (m)',fastest);
