/** One brief porpoising pass through the clear water west of the vapur.
 * Local +Z points through the rostrum. Distances are in metres.
 * Exit, flight and return follow the phases in Weihs, 2004, figure 7.
 * https://pmc.ncbi.nlm.nih.gov/articles/PMC416558/
 */
import * as T from '../src/core/three.js';
import { cos, sin, tau, ease, hash2 } from '../src/core/math.js';

const gravity=9.81;
const paths=[
  {apex:22.5,x:-46.9,z:52.6,yaw:.42,speed:6.18,rise:1.04,size:1},
  {apex:23.34,x:-49.8,z:54.7,yaw:.37,speed:5.78,rise:.73,size:.916},
];

// Elliptical stations for the torso and the swept, tapering appendages.
// Keep a distinct leading edge on the dorsal fin and a notch between flukes.
function dolphinSkin(K) {
  const parts=[], tint=new T.Color();
  function loft(rows,axis,side=1,colour=null) {
    const xyz=[],rgb=[],faces=[],n=axis==='z'?20:12;
    for(const [d,a,b,w,h] of rows) {
      const base=xyz.length/3;
      for(let j=0;j<n;j++){
        const s=sin(tau*j/n),u=a+w*cos(tau*j/n),v=b+h*s;
        if(axis==='z')xyz.push(side*u,v,d);
        if(axis==='y')xyz.push(u,d,v);
        if(axis==='x')xyz.push(side*d,u,v);
        tint.set(colour??(s>.45?0x365464:s>.07?0x537484:s>-.42?0x819da6:s>-.72?0xb5c6c4:0xe1e0ce));
        rgb.push(tint.r,tint.g,tint.b);
        if(base){
          const p=base+j,q=base+(j+1)%n;
          faces.push(p-n,q-n,p, q-n,q,p);
        }
      }
    }
    const end=xyz.length/3-n;
    for(let i=1;i<n-1;i++)faces.push(0,i+1,i,end,end+i,end+i+1);
    const geo=new T.BufferGeometry();
    geo.setAttribute('position',new T.Float32BufferAttribute(xyz,3));
    geo.setAttribute('color',new T.Float32BufferAttribute(rgb,3));
    geo.setIndex(faces);
    parts.push(K.ensureOutward(geo));
  }
  loft([[-1.33,0,-.047,.04,.024],[-1.22,0,-.044,.055,.055],[-1.05,0,-.04,.064,.098],
    [-.86,0,-.026,.094,.129],[-.66,0,-.01,.13,.17],[-.41,0,.004,.176,.219],
    [-.2,0,.012,.208,.25],[.03,0,.013,.231,.261],[.27,0,.009,.237,.256],
    [.49,0,.006,.218,.229],[.67,0,.009,.18,.19],[.78,0,.008,.145,.158],
    [.86,0,-.014,.119,.116],[.903,0,-.045,.103,.079],[.924,0,-.065,.089,.054],
    [1.032,0,-.068,.076,.046],[1.111,0,-.067,.055,.037],[1.14,0,-.064,.021,.02]],'z');
  loft([[.18,0,-.163,.058,.244],[.266,0,-.166,.055,.187],[.35,0,-.184,.041,.122],
    [.43,0,-.236,.026,.081],[.509,0,-.323,.011,.036],[.526,0,-.361,.004,.009]],'y',1,0x345362);
  for(const s of [-1,1]){
    loft([[.001,-.042,-1.277,.036,.079],[.079,-.046,-1.307,.04,.139],
      [.18,-.057,-1.336,.039,.135],[.276,-.074,-1.383,.029,.103],
      [.385,-.077,-1.483,.014,.046],[.424,-.063,-1.548,.005,.008]],'x',s,0x44606b);
    loft([[.142,-.107,.397,.066,.118],[.225,-.144,.325,.056,.119],
      [.301,-.201,.23,.042,.093],[.371,-.265,.114,.026,.064],
      [.423,-.296,.009,.009,.018]],'x',s,0x4a6978);
    loft([[.68,.177,-.033,.006,.008],[.7,.17,-.032,.011,.016],
      [.719,.165,-.032,.005,.008]],'z',s,0x12282c);
  }
  const geo=T.mergeGeometries(parts,false);
  let start=0;
  geo.userData.nxShells=parts.map(({index:{count}})=>{
    const part={start,count,solid:true};
    start+=count;
    return part;
  });
  // Two quadrature shapes for the travelling tailbeat, plus the dorsal
  // arch in the air. Flukes flex vertically, with lag behind the peduncle.
  const {position}=geo.attributes;
  geo.morphAttributes.position=[0,tau/4,null].map(phase=>{
    const bent=position.clone();
    for(let j=0;j<position.count;j++){
      const z=position.getZ(j),y=position.getY(j);
      const u=Math.max(0,-z/1.55);
      const offset=phase===null?-.112*z*z:.302*u*u*sin(phase-3.45*u);
      bent.setY(j,y+offset);
      bent.setZ(j,z+(phase===null ? -.008*z*z*z : 0));
    }
    return bent;
  });
  geo.morphAttributes.normal=geo.morphAttributes.position.map(shape=>{
    const other=new T.BufferGeometry();
    other.setAttribute('position',shape);
    other.setIndex(geo.index);
    other.computeVertexNormals();
    return other.attributes.normal;
  });
  return geo;
}

function passage(path,t){
  const u=t-path.apex, a=Math.abs(u), boundary=.59;
  // Gravity during flight, then a tangent-matched recovery to level swimming.
  const submerged=Math.max(0,a-boundary), b=Math.min(a,boundary);
  const recover=Math.exp(-submerged/.89);
  const y=path.rise-gravity*(.5*b*b+b*.89*(1-recover));
  const climb=-Math.sign(u)*gravity*b*recover;
  const run=path.speed*u;
  return {x:path.x+run*sin(path.yaw),z:path.z+run*cos(path.yaw),y,climb};
}

// Follow the moving wave surface when seeding the takeoff and entry plumes.
// The wake stays behind the swimmer. No looping sprite or persistent ring.
function spray(K,root,water){
  const particles=[];
  for(const [i,path] of paths.entries())for(const sign of [-1,1]){
    let t=path.apex+sign*Math.sqrt(2*path.rise/gravity);
    for(let j=0;j<4;j++){
      const p=passage(path,t);
      t+=(water(p.x,p.z,t)-p.y)/p.climb;
    }
    const point=passage(path,t), dx=sin(path.yaw), dz=cos(path.yaw);
    for(let j=0;j<202;j++){
      const r=k=>hash2(j,k,3521+i*16+sign);
      const foam=j<126, delay=(r(0)-.5)*.366, side=(j%2?1:-1)*(.26+r(1));
      const speed=foam ? .18+1.36*r(2) : .68+1.47*r(2);
      const up=(sign===1?3.1:2.15)*(.39+.78*r(3));
      particles.push({at:t+delay,x:point.x+dx*delay*path.speed,z:point.z+dz*delay*path.speed,
        vx:dz*side*speed+dx*speed*.62,vz:-dx*side*speed+dz*speed*.62,up,foam,
        radius:(foam ? .1 : .041)*(.31+.91*r(4)),life:foam ? .68+1.6*r(5) : 2*up/gravity});
    }
  }
  const material=K.mat('#B3D4D1',.58,0,{transparent:true,opacity:.54,depthWrite:false});
  const beads=new T.InstancedMesh(new T.SphereGeometry(1,7,5),material,particles.length);
  beads.name='Porpoising foam';
  Object.assign(beads.userData,{nxNoBake:true,nxShadowSet:true,nxNoCollide:true});
  beads.instanceMatrix.setUsage(T.DynamicDrawUsage);
  root.add(beads);
  const pose=new T.Object3D();
  return t=>{
    let n=0;
    for(const p of particles){
      const age=t-p.at;
      if(age<=0||age>=p.life)continue;
      const u=age/p.life,run=p.foam?Math.log1p(age*2)/2:age;
      const x=p.x+run*p.vx,z=p.z+run*p.vz;
      const lift=p.foam ? .014 : age*(p.up-.5*gravity*age);
      pose.position.set(x,water(x,z,p.foam?t:p.at)+lift,z);
      const size=p.radius*ease(0,.07,u)*(1-ease(.18,1,u));
      pose.scale.set(size,p.foam ? .25*size : size*1.41,size*1.4);
      pose.updateMatrix();
      beads.setMatrixAt(n++,pose.matrix);
    }
    beads.count=n;
    beads.visible=n>0;
    if(n){
      beads.instanceMatrix.needsUpdate=true;
      beads.computeBoundingSphere();
    }
  };
}

export function quayDolphins(K,parent,sea,offsetZ=0){
  const root=K.dynamic(parent,'Bosphorus dolphins');
  root.position.z=offsetZ;
  const water=(x,z,t)=>sea.position.y+sea.userData.api.heightAt(x-sea.position.x,z+offsetZ-sea.position.z,t);
  const skin=dolphinSkin(K), coat=K.mat('#ffffff',.27,0,{vertexColors:true});
  const pod=paths.map((path,i)=>{
    const body=K.mesh(root,skin,coat);
    body.name='Dolphin '+(i+1);
    body.scale.setScalar(path.size);
    body.userData.nxNoBake=true;
    return body;
  });
  const bubbles=spray(K,root,water);
  function update(t){
    for(const [i,path] of paths.entries()){
      const body=pod[i],u=t-path.apex;
      // Beyond this window the pass is hidden in deep water.
      body.visible=Math.abs(u)<2.76;
      if(!body.visible)continue;
      const {x,y,z,climb}=passage(path,t);
      const phase=tau*(1.84+.17*i)*u+.64*i;
      const beat=ease(.31,.72,Math.abs(u));
      body.position.set(x,y,z);
      body.rotation.set(-Math.atan2(climb,path.speed),path.yaw,.085*sin(2.75*u+i),'YXZ');
      const w=body.morphTargetInfluences;
      w[0]=beat*cos(phase);
      w[1]=beat*sin(phase);
      w[2]=1-beat;
    }
    bubbles(t);
  }
  update(0);
  return update;
}
