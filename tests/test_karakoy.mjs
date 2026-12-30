import assert from 'node:assert/strict';
import { core } from 'nengine';
import { postCamera,postViews,createScene } from 'nengine/karakoy';
import { auditManifolds } from '../src/validation/physics_audit.js';
import { QUAY_SECTION } from '../src/library/karakoy.js';
import { depthAtQuay,blockBase } from '../showcase/quay_ground.js';

const {THREE:T}=core;
assert.equal(postViews.length,6);
assert.throws(()=>postCamera(0,.75),RangeError);
assert.throws(()=>postCamera(7,.75),RangeError);
for(const [i,preset] of postViews.entries()){
  const spec=postCamera(i+1,.75);
  assert.equal(spec.azimuth,preset.azimuth);
  assert.ok(spec.distance>0 && spec.halfHeight>0);
  assert.ok(spec.target.every(Number.isFinite));
}

const {director,totalFrames,world,segments}=createScene({width:1080,height:1440,fps:24,shadows:false});
assert.equal(totalFrames,59*24);
assert.equal(segments.length,1);
assert.equal(segments[0].shots.length,1);
const camera=director.camera;
assert.ok(camera.isPerspectiveCamera);
const result=director.evaluate(0);
assert.deepEqual([result.camSpec.azimuth,result.camSpec.elevation,result.camSpec.distance],[-53,34,202]);
const projection=camera.projectionMatrix.clone(),pose=camera.matrixWorld.clone();
const {west,east,rear,front}=QUAY_SECTION;
const edges=[];
for(const x of [west,east])for(const z of [rear,front]){
  const sx=x===west ? -1 : 1, sz=z===front ? 1 : -1;
  edges.push([x+.095*sx,blockBase+.304,z+.095*sz],[x,z<0 ? 1.45 : 0,z]);
}
edges.push([105.43,27.583,-34.38],[-54,16,-17],[12.4,23,-31.9]);
const frame=new T.Box3().setFromPoints(edges.map(p=>new T.Vector3(...p).project(camera)));
assert.ok(Math.abs(frame.min.x+frame.max.x)<.003 && Math.abs(frame.min.y+frame.max.y)<.003);
assert.ok(frame.max.x<=.92 && frame.min.x>=-.92 && frame.max.x>.91 && frame.max.y<.58);

const {flags,terminal,bridge,cafes}=world.waterfront.userData.anchors;
const frontage=auditManifolds(cafes);
assert.ok(frontage.ok,JSON.stringify(frontage));
assert.equal(cafes.userData.rooms.length,11);
assert.equal(flags.length,5);
const {seats,gates,boards,west:port,east:starboard}=terminal.userData.anchors;
assert.deepEqual([seats.length,gates.length,boards.length],[220,6,5]);
assert.equal(starboard.position.x-port.position.x,27.6);
const {plan,length}=terminal.userData.info;
assert.equal(length,81);
assert.ok(Math.abs(plan.insideWidth*(plan.shopEnd-plan.shopStart)-151)<.1);
assert.ok(bridge.scale.z>=3.72);
const {sea,taxi}=world;
const {sampleAt,depthAt}=sea.userData.api;
for(const [z,reference] of [[0,5.1],[18,8.1],[38,17],[74,32],[90,35]]){
  const x=-sea.position.x, v=z-sea.position.z, depth=depthAt(x,v);
  assert.equal(depth,depthAtQuay(0,z));
  assert.ok(Math.abs(depth-reference)<.6);
  assert.ok(Math.abs(sampleAt(x,v,35).depth-depth)<1e-6);
}
assert.ok(depthAt(0,40)>-blockBase);
const route=[];
for(const f of [0,540,560,852,totalFrames-1,540]){
  director.evaluate(f);
  assert.ok(camera.projectionMatrix.equals(projection) && camera.matrixWorld.equals(pose));
  assert.ok(taxi.position.x>west+5 && taxi.position.x<east-5 && taxi.position.z<front-2);
  route.push(taxi.position.clone());
}
assert.ok(route[0].x-route[4].x>140);
assert.ok(route[1].equals(route[5]));
console.log('PASS Karaköy portrait, margins, locked shot, terminal, route and depth');
