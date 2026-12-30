import assert from 'node:assert/strict';
import {createAtelier,THREE as T} from '../src/core/index.js';
import { createSeaSurface } from '../src/library/sea_surface.js';
import { auditManifolds } from '../src/validation/physics_audit.js';
import { waterBox } from '../showcase/quay_section.js';
import { quayDolphins } from '../showcase/quay_dolphins.js';
const K=createAtelier(), root=K.group();
const sea=createSeaSurface(K,null,{...waterBox,wind:4.9,toward:141,seed:57,swell:{height:.037,wavelength:8.16,toward:-23}});
const update=quayDolphins(K,root,sea);
const [a,b,spray]=root.children[0].children;

const crossing=[0,0], above=[false,false], peak=[-1,-1], prior=[null,null];
let wetFrames=0,minGap=Infinity;
for(let f=0;f<=59*60;f++){
  const t=f/60;
  update(t);
  for(const [i,body] of [a,b].entries()){
    const {x,y,z}=body.position;
    if(!body.visible){
      assert.ok(!above[i]);
      continue;
    }
    const water=sea.userData.api.heightAt(x-sea.position.x,z-sea.position.z,t);
    assert.ok(x>-61 && x< -34 && z>30 && z<78,'outside the unoccupied lane');
    if(prior[i]){
      const delta=body.position.clone().sub(prior[i]);
      assert.ok(delta.length()*60<9 && delta.z>0);
      const tangent=new T.Vector3(0,0,1).applyQuaternion(body.quaternion);
      assert.ok(delta.angleTo(tangent)<.02);
    }
    prior[i]=body.position.clone();
    if(y>water && !above[i])crossing[i]++;
    above[i]=y>water;
    peak[i]=Math.max(y,peak[i]);
  }
  if(a.visible && b.visible)minGap=Math.min(minGap,a.position.distanceTo(b.position));
  if(spray.visible){
    wetFrames++;
    assert.ok(t>21.7 && t<26.4 && spray.count>0);
  }
}
assert.deepEqual(crossing,[1,1]);
assert.ok(peak[0]>1 && peak[1]>.6 && peak[0]>peak[1]);
assert.ok(minGap>4 && wetFrames>180);
function state(t) {
  update(t);
  return [a.position.toArray(),b.position.toArray(),...a.morphTargetInfluences,
    ...b.morphTargetInfluences,spray.instanceMatrix.array.slice(0,spray.count*16)];
}
const splash=state(22.934);
state(57);state(21.2);
assert.deepEqual(state(22.934),splash);
assert.ok(auditManifolds(root).ok);
console.log('PASS two single jumps, pose, separation, water crossings, foam and deterministic playback');
