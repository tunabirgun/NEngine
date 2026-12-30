import assert from 'node:assert/strict';
import { core, kinematics as D, library as L } from 'nengine';
import { createScene } from 'nengine/fleet';

const near = (a,b,eps=1e-6) => assert.ok(Math.abs(a-b)<eps, a+' vs '+b);
const K = core.createAtelier();
const root = K.group();
const ferry = L.createIstanbulFerry(K,root,{variant:'denizTaksi'});
const sea = {heightAt:(x,z,t)=>.079+.005*x+.012*z+.031*Math.sin(t)};
const trip = D.planVoyage(ferry,{cruiseSpeed:2.45,cruiseDuration:4,endX:0,endZ:1.5,curvature:.012,sea});
assert.throws(()=>D.planVoyage(ferry,{sea:{}}),TypeError);
assert.throws(()=>D.planVoyage(ferry,{segments:[{duration:1},{duration:2,fromSpeed:1}]}),RangeError);
assert.throws(()=>trip.apply(Infinity),RangeError);
const wake = L.createShipWake(K,root,trip,{lifetime:6});
const strip = wake.children[0];
assert.ok(!strip.visible);
const mid = trip.duration*.5;
function move(t) {
  const state=trip.apply(t);
  assert.deepEqual(state,trip.sample(t));
  wake.userData.api.update(t);
  assert.ok(strip.geometry.attributes.position.array.every(Number.isFinite));
  return state;
}
const first=move(mid);
assert.ok(first.rudder<0 && first.roll>0 && first.pitch<0 && first.propellerSpin>1);
assert.ok(strip.visible);
const foam=strip.geometry.attributes.position.array.slice();
const end=move(trip.duration);
near(end.speed,0);
near(end.x,0);
near(end.z,1.5);
assert.notEqual(move(trip.duration+1).y,end.y);
move(trip.duration+7);
assert.ok(!strip.visible);
move(0);
assert.deepEqual(move(mid),first);
assert.deepEqual(strip.geometry.attributes.position.array,foam);
const idle=D.planVoyage(ferry,{waterY:.24,segments:[{duration:3,fromSpeed:0}]});
near(idle.apply(1).y,.24);
assert.equal(idle.sample(2).propellerSpin,0);

const {worlds,director,frames}=createScene({width:1280,height:720,fps:30});
const names=new Set();
for(const [i,world] of worlds.entries()){
  for(const u of [0,.01,.25,.5,.75,.99,.5]){
    const result=director.evaluate(i*frames+Math.round(u*frames));
    assert.equal(result.world,world);
    assert.equal(result.pureCard,false);
    const camera=director.camera;
    assert.ok(result.camSpec.distance>camera.near && result.camSpec.distance<camera.far);
    if(world.wake) {
      names.add(world.name);
      near(result.camSpec.target[0],world.vessel.position.x);
      assert.ok(world.wake.children[0].visible);
      for(const z of [-.5,0,.5]){
        const ndc=world.vessel.localToWorld(K.V(0,1,z*world.plan.length)).project(camera);
        assert.ok(ndc.toArray().every(n=>Math.abs(n)<1),world.name+' '+u+' '+ndc.toArray());
      }
    } else if(world.bus) near(world.bus.position.x,result.camSpec.target[0]);
    else if(world.trips) near(result.camSpec.target[0],world.trips[world.name==='Taxi'?2:1].sample(result.ctx.tLocal).x);
    else if(world.pier){
      const tip=world.pier.userData.anchors.gangwayTip.getWorldPosition(K.V());
      const sill=world.vessel.userData.anchors.starboardLanding.getWorldPosition(K.V());
      assert.ok(tip.distanceTo(sill)<.002);
    }
  }
}
assert.equal(names.size,7);
console.log('pass  curved voyages, fading wakes, seven vessels, berth alignment and moving cameras');
