import assert from 'node:assert/strict';
import { restaurantCatMotions } from '../src/characters/quay_cats.js';
import { core, characters as C } from 'nengine';

const K=core.createAtelier();
const V=core.THREE.Vector3;
function connected(mesh){
  const links=new Map(),edges=new Map();
  const faces=mesh.geometry.index.array;
  for(let i=0;i<faces.length;i+=3)for(let k=0;k<3;k++){
    const a=faces[i+k],b=faces[i+(k+1)%3];
    if(!links.has(a))links.set(a,[]);
    links.get(a).push(b);
    const id=a+','+b;
    assert.ok(!edges.has(id));
    edges.set(id,[a,b]);
  }
  for(const [a,b] of edges.values())assert.ok(edges.has(b+','+a),'open seam');
  const seen=new Set([faces[0]]);
  for(const i of seen)for(const j of links.get(i))seen.add(j);
  assert.equal(seen.size,links.size,'separate island');
  assert.equal(seen.size-edges.size/2+faces.length/3,2,'closed skin');
}
for(const variant of Object.keys(C.PET_SPECIES.cat.variants)){
  const cat=C.createCat(K,K.group(),{variant});
  const visible=[];
  cat.root.traverseVisible(o=>{if(o.isMesh)visible.push(o)});
  assert.equal(visible.length,1);
  const [coat]=visible;
  connected(coat);
  assert.ok(coat.material.vertexColors);
  assert.notEqual(coat.material.map,K.tex.woolTwill);
  const {position,color}=coat.geometry.attributes;
  const paint=color.array.slice(),pivot={x:0,y:0,z:0,yaw:0};
  const tip=()=>{
    const v=new V(),p=new V();
    for(const i of coat.userData.tailTip)v.add(p.fromBufferAttribute(position,i));
    return v.divideScalar(coat.userData.tailTip.length);
  };
  const seated=C.posePetSit(cat,pivot,1);
  cat.applyPose(seated);
  const resting=tip();
  seated.tail[2].yaw-=.54;
  seated.tail[2].pitch+=.36;
  cat.applyPose(seated);
  const raised=tip();
  assert.ok(raised.y>resting.y+.018 && Math.hypot(raised.x-resting.x,raised.z-resting.z)>.019);
  assert.ok(coat.geometry.boundingBox.min.y>=-1e-6);
  let first;
  for(const u of [1,.15,.5,.8,0,1]){
    cat.applyPose(C.posePetSit(cat,pivot,u,2.1));
    assert.ok(position.array.every(Number.isFinite));
    assert.ok(Math.abs(coat.geometry.boundingBox.min.y)<1e-6);
    assert.ok(K.signedVolume(coat.geometry)>0);
    assert.deepEqual(color.array,paint);
    if(u===1){
      if(first)assert.deepEqual(position.array,first);
      first=position.array.slice();
      const hip=new V(),shoulder=new V();
      cat.pelvis.getWorldPosition(hip);
      cat.thoracic.getWorldPosition(shoulder);
      const incline=Math.atan2(shoulder.y-hip.y,shoulder.z-hip.z)*180/Math.PI;
      // The stocky shorthair has shorter forelegs than the waterfront tabby.
      assert.ok(incline>=(variant==='british_shorthair'?35:42) && incline<60,variant);
      assert.ok(cat.legs[0].knee.x<0 && cat.legs[1].knee.x>0);
    }
  }
}
// Check both paws at the muzzle and the high point of a cheek wipe.
// A closed mesh alone cannot detect a foreleg folded back into the chest.
{
  const bank=K.group(),cats=['tabby','ginger','tuxedo'].map((variant,i)=>
    C.createCat(K,bank,{variant,name:['Tekir','Sarman','Kömür'][i]}));
  const motions=restaurantCatMotions(...cats,24);
  for(const [i,foot,t] of [[0,3,7.1],[0,3,8.6],[0,2,39],[0,2,41.2],[1,3,45.2],[1,3,47.4]]){
    motions[i](t);
    const cat=cats[i],{origin,knee,eff}=cat.legs[foot];
    const {position,normal}=cat.root.getObjectByName(cat.name+'.mantle').geometry.attributes;
    const sign=foot===2?-1:1;
    assert.ok(knee.y<origin.y && sign*knee.x>0,'elbow crossed the chest');
    // The middle of the radius needs outward-facing fur on every side.
    const axis=eff.clone().sub(knee).normalize();
    const x=new V(1,0,0).cross(axis).normalize(),y=axis.clone().cross(x);
    const ring=new Set(), p=new V(), n=new V();
    for(let j=0;j<position.count;j++){
      p.fromBufferAttribute(position,j).sub(knee);
      const d=p.dot(axis);
      if(d<.044||d>.077)continue;
      p.addScaledVector(axis,-d);
      if(p.length()<cat.spec.legRadius*.52||p.length()>cat.spec.legRadius*1.34)continue;
      if(n.fromBufferAttribute(normal,j).dot(p.normalize())>.6)
        ring.add(Math.floor(4+3.999*Math.atan2(p.dot(y),p.dot(x))/Math.PI));
    }
    assert.equal(ring.size,8,cat.name+' folded foreleg at '+t);
  }
}
console.log('PASS cat skin, seven variants, one closed surface, stable markings, seated paw placement and replay');
