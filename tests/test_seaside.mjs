import assert from 'node:assert/strict';
import { THREE as T } from 'nengine/core';
import { createScene, picture } from '../showcase/seaside.js';

const { director, sea, launch, fountain } = createScene();
const { heightAt } = sea.userData.api;
const hull = launch.getObjectByName('Morning Star.cockpitDeck');
const mesh = sea.getObjectByName('Harbour.surface');
const deck = hull.geometry.attributes.position;
assert.equal(director.totalFrames, 600);
assert.equal(director.shutterWindow(299, 1).end, 299);
assert.equal(director.shutterWindow(300, 1).start, 300);
assert.ok(picture.scattering && picture.ambientOcclusion && picture.colorGrade);
assert.equal(fountain.getObjectByName('stream').parent.scale.x, Math.sqrt(0.8));

const point = new T.Vector3();
const water = p => sea.position.y + heightAt(p.x - sea.position.x, p.z - sea.position.z);
function clearance() {
  let margin = Infinity;
  for (let i = 0; i < deck.count; i++) {
    if (deck.getY(i) < 0.259) continue;
    point.fromBufferAttribute(deck, i).applyMatrix4(hull.matrixWorld);
    margin = Math.min(margin, point.y - water(point));
  }
  for (let i = -23; i <= 14; i++) {
    for (let j = -4; j <= 4; j++) {
      point.set(j/10, 0.26, i/10).applyMatrix4(launch.matrixWorld);
      margin = Math.min(margin, point.y - water(point));
    }
  }
  return margin;
}
let minimum = Infinity, worstJump = 0, bottom = Infinity, top = -Infinity;
const previous = new T.Vector3();
for (let f = 0; f < director.totalFrames; f++) {
  director.evaluate(f);
  const draft = water(launch.position) - launch.position.y;
  assert.ok(draft > 0 && draft < 0.26, 'keel must stay in the water');
  const gap = clearance();
  minimum = Math.min(minimum, gap);
  assert.ok(Number.isFinite(gap) && gap > 0, 'flooded deck at ' + f);
  if (f > 0) worstJump = Math.max(worstJump, launch.position.distanceTo(previous));
  previous.copy(launch.position);
  bottom = Math.min(bottom, launch.position.y);
  top = Math.max(top, launch.position.y);
}
assert.ok(top-bottom > 0.04 && worstJump < 0.018);
launch.position.y -= 0.25;
launch.updateMatrixWorld(true);
assert.ok(clearance() < 0, 'must detect a submerged deck');

function state(f) {
  director.evaluate(f);
  return [launch.matrixWorld.toArray(), mesh.geometry.attributes.position.array.slice(),
    mesh.geometry.attributes.normal.array.slice(), fountain.parent.visible];
}
const port = state(95), boat = state(455);
assert.ok(port[3] && !boat[3]);
assert.notDeepEqual(port[0], boat[0]);
assert.notDeepEqual(port[1], boat[1]);
assert.deepEqual(state(95), port);
assert.deepEqual(state(455), boat);
console.log('PASS seaside, 600 frames, minimum cockpit clearance (m)', minimum, 'maximum jump (m)', worstJump);
