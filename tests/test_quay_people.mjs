import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { core, library as L } from 'nengine';
import { conversation, quayPeople } from '../showcase/quay_people.js';

export function runQuayPeopleTests() {
  const fps=60, seconds=59, K=core.createAtelier(), root=K.group();
  const {anchors}=L.createKarakoyWaterfront(K,root,{slice:true}).userData;
  const {bank,terminal}=anchors, {deck}=terminal.userData.anchors;
  const crowd=quayPeople(K,anchors,fps,{slice:true}), {actors}=crowd;
  const floor=actors.filter(a=>a.role!=='Seated' && [bank,deck].includes(a.f.root.parent));
  const walkers=floor.filter(a=>a.path);
  assert.ok(floor.length>=240 && walkers.length>=80);
  assert.equal(crowd.pets.length,3);
  assert.deepEqual(actors.flatMap(a=>a.lines).sort((a,b)=>a-b),conversation.map((_,i)=>i));
  for(const a of walkers){
    const {startFrame,endFrame}=a.path;
    assert.ok(startFrame<endFrame && startFrame<seconds*fps);
    for(const [frame,sign] of [[startFrame,-1],[endFrame,1]]){
      const base=a.pose(frame/fps), idle=a.pose(frame/fps+sign*2);
      assert.deepEqual(idle.root,base.root);
      assert.deepEqual(idle.feet.map(f=>f.pos),base.feet.map(f=>f.pos));
    }
  }

  // Sample each picture at 24 fps and the moment halfway to the next one.
  const points=floor.map(a=>a.pose(0).root);
  let nearest=Infinity, east=0;
  for(let step=0;step<=seconds*48;step++){
    const t=step/48;
    for(let i=0;i<floor.length;i++){
      const a=floor[i];
      if(a.path && t>=a.path.startFrame/fps-.05 && t<=a.path.endFrame/fps+.05)points[i]=a.pose(t).root;
      const {x,z}=points[i];
      assert.ok(z<=0 ? x>=-54 && x<=80 && z>=-17.63 : Math.abs(x)<13.4 && z<80.6, a.f.name+' leaves the quay at '+t+' s');
      if(t>=27.52 && t<=35)assert.ok(x<10.5 || Math.abs(z-39.36)>1.8);
      for(let j=0;j<i;j++){
        const dx=x-points[j].x;
        if(Math.abs(dx)>1)continue;
        const dz=z-points[j].z, distance2=dx*dx+dz*dz;
        nearest=Math.min(nearest,distance2);
        if(distance2<.8**2)assert.fail(a.f.name+' and '+floor[j].f.name+' at '+t+' s');
      }
    }
    // The forecourt beside Merkez Han never empties or fills up.
    if(step%48===0){
      const n=points.filter(p=>p.x>53.5 && p.x<79 && p.z<0).length;
      assert.ok(n>=15 && n<=45, n+' people on the forecourt at '+t+' s');
      east=Math.max(east,n);
    }
  }

  const batches=bank.children.filter(o=>o.isInstancedMesh && o.name==='Quay crowd');
  assert.ok(batches.length && batches.length<60);
  function sample(t){
    crowd.update(t);
    return batches.map(o=>{
      assert.ok(o.instanceMatrix.array.every(Number.isFinite));
      return o.instanceMatrix.array.slice();
    });
  }
  const call=sample(44);
  assert.notDeepEqual(sample(0),call);
  sample(seconds);
  assert.deepEqual(sample(44),call);
  console.log('pass  quay crowd, '+floor.length+' pedestrians, '+walkers.length+
    ' walking, minimum centre spacing '+Math.sqrt(nearest).toFixed(3)+' m, up to '+east+' on the forecourt');
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)runQuayPeopleTests();
