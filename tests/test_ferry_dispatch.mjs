import assert from 'node:assert/strict';
import { core, characters as C } from 'nengine';
import { createBodyFrames, evalBodyFrames, skullClearance } from '../src/characters/prop_choreography.js';
import { auditManifolds } from '../src/validation/physics_audit.js';

const K = core.createAtelier();
for (const height of [1.56,1.72,1.88]) for (const hand of [0,1]) {
  const stage = K.group();
  const worker = C.createFigure(K,stage,{height,hands:'articulated',upperBody:'articulated',armPosture:'relaxed'});
  const action = C.planFerryDispatch(K,worker,{hand,x:1.17,y:1.32,z:-.94,yaw:.36});
  assert.ok(auditManifolds(action.radio).ok);
  assert.throws(()=>action.apply(NaN),RangeError);
  const frames = createBodyFrames(), pt = K.V(), pos = K.V();
  function check(t) {
    const pose = action.apply(t);
    stage.updateMatrixWorld(true);
    evalBodyFrames(worker,pose,frames);
    action.mic.getWorldPosition(pt);
    if (t>=1.63 && t<=3.14) {
      assert.ok(action.led.material.emissiveIntensity>2);
      assert.ok(pt.distanceTo(frames.mouth)>.05 && pt.distanceTo(frames.mouth)<.147);
    } else if (t>3.23 || t<1.56) assert.equal(action.led.material.emissiveIntensity,0);
    for(let j=0; j<=14; j++) {
      pos.set(j>7 ? -.014 : 0, -.064+j*.021,0).applyMatrix4(action.radio.matrixWorld);
      assert.ok(skullClearance(worker,frames,pos)>(j>7?.01:.028),'radio clears face and hair');
    }
    return action.radio.matrixWorld.toArray();
  }
  const before=check(2.67);
  let last = null;
  for (let i=0;i<=174;i++) {
    check(i/24);
    if (last) assert.ok(pt.distanceTo(last)<.086,'no jump between frames');
    last = pt.clone();
  }
  check(0);
  assert.deepEqual(check(2.67),before);
}
console.log('pass  radio position, transmit lamp, head clearance and replay on both hands');
