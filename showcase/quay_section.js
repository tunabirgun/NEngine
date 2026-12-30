/** A sawn section of stone and harbour. The three exposed water edges
 * use the sea's actual boundary vertices, including horizontal displacement. */
import * as T from '../src/core/three.js';
import { shipyard } from '../src/library/ship_geometry.js';
import { scatter } from '../src/library/arch/geometry.js';

import { quayGround, depthAtQuay, blockBase } from './quay_ground.js';
import { quayFish } from './quay_fish.js';
export { blockBase };
import { QUAY_SECTION, LONG_QUAY, OPEN_QUAY } from '../src/library/karakoy.js';
const {west,front}=QUAY_SECTION;
const {sin,cos}=Math;
export function waterForQuay({east}){
  const cx=(west+east)/2;
  return {x:cx,z:front/2,width:east-west,length:front,depth:depthAtQuay(cx,front/2),cell:.43,
    bathymetry:(x,z)=>depthAtQuay(x+cx,z+front/2)};
}
export const waterBox=waterForQuay(QUAY_SECTION);

function waterline(K,root,sea){
  const cx=sea.position.x;
  const {nx,nz}=sea.userData.info, rows=nx+1;
  const boundary=[];
  for(let j=0;j<nz;j++)boundary.push(j*rows);
  for(let i=0;i<=nx;i++)boundary.push(nz*rows+i);
  for(let j=nz-1;j>=0;j--)boundary.push(j*rows+nx);
  const geo=new T.BufferGeometry(), indices=[];
  const pos=new T.BufferAttribute(new Float32Array(boundary.length*6),3);
  const {position:surface,uv}=sea.children[0].geometry.attributes;
  for(let j=0;j<boundary.length;j++){
    const i=boundary[j], k=2*j;
    if(j)indices.push(k-2,k-1,k,k,k-1,k+1);
    const x=uv.getX(i)+cx,z=uv.getY(i)+front/2;
    pos.setXYZ(k+1,x,Math.max(blockBase+1.05,-depthAtQuay(x,z)-.036),z);
  }
  geo.setAttribute('position',pos);
  geo.setIndex(indices);
  const clock={value:0};
  // The section faces are an optical aid. Fade the real submerged geometry
  // with depth, retaining the dark upper layer and diffuse transition below.
  const skin=new T.ShaderMaterial({transparent:true,depthWrite:false,uniforms:{clock},
    vertexShader:`
      varying vec3 p;
      void main(){
        p=position;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
    fragmentShader:`
      varying vec3 p;
      uniform float clock;
      float hash(vec2 a){
        vec3 b=fract(a.xyx*vec3(.1212,.0973,.1059));
        b+=dot(b,b.yzx+21.56);
        return fract((b.x+b.y)*b.z);
      }
      float smoothField(vec2 v){
        vec2 i=floor(v),t=fract(v);
        t=t*t*(3.-2.*t);
        return mix(mix(hash(i),hash(i+vec2(1,0)),t.x),mix(hash(i+vec2(0,1)),hash(i+1.),t.x),t.y);
      }
      void main(){
        float z=max(0.,-p.y);
        float u=p.z-p.x;
        float t=.18*clock, s=u-.31*z+.33*sin(u*.41);
        float streak=smoothField(vec2(s*.27+t,z*.046-t*.2));
        float sun=pow(smoothField(vec2(s*.91-t,z*.083+t*.29)),3.);
        float fleck=smoothField(vec2(s*2.27+t*.43,z*.081-t*.28));
        float veil=smoothField(vec2(.127*u,.414*z+.16*sin(u*.16)));
        float transition=smoothstep(12.,24.,z+veil*1.3+sin(.24*u));
        vec3 body=mix(vec3(.003,.044,.063),vec3(.002,.012,.029),transition);
        vec3 light=vec3(.014,.166,.171)*exp(-.135*z);
        body+=light*(.62+streak*.52+sun*.62+fleck*.12);
        body*=.86+.27*veil;
        body+=vec3(.021,.121,.141)*exp(-z*3.)*(.35+fleck);
        gl_FragColor=vec4(body,.46+.35*smoothstep(0.,16.,z)+.096*transition);
      }`});
  const edge=new T.Mesh(geo,skin);
  edge.renderOrder=8;
  Object.assign(edge.userData,{nxOpen:'water',nxNoBake:true,nxDynamicVertices:true,nxNoCollide:true,nxShadowSet:true});
  edge.name='Water section';
  root.add(edge);
  return t=>{
    clock.value=t;
    boundary.forEach((i,j)=>{
      pos.setXYZ(2*j,surface.getX(i)+cx,surface.getY(i),surface.getZ(i)+front/2);
    });
    pos.needsUpdate=true;
    geo.computeBoundingSphere();
  };
}

// Moon jellies pulse slowly with the current. Hold their bell volume
// approximately constant as the margin tucks in on the power stroke.
function moonJellies(K,root){
  const veil=K.mat('#B1D7D5',.43,.02,{transparent:true,opacity:.51,depthWrite:false});
  const oral=K.mat('#94B8BE',.61,.01,{transparent:true,opacity:.6,depthWrite:false});
  const animals=[];
  for(let i=0;i<27;i++){
    const g=K.dynamic(root,'Aurelia');
    const cap=K.lathe(g,veil,[[0,-.014],[.047,-.02],[.111,-.06],[.134,-.089],
      [.143,-.084],[.135,-.049],[.103,-.019],[.061,-.006],[0,0]],0,0,0,14);
    cap.renderOrder=2;
    for (let j=0;j<4;j++){
      const a=j*Math.PI/2;
      K.egg(g,oral,.041*cos(a),-.081,.041*sin(a),.022,.073,.024,6).renderOrder=1;
    }
    animals.push({g,phase:6.28*scatter(i,28),radius:.47+.59*scatter(i,92),
      x:west+.96+5.56*scatter(i,71),y:-2.09-5.18*scatter(i,414),z:31+(i%3)*14+7.65*scatter(i,131)});
  }
  return t=>{
    for(const {g,phase,radius,x,y,z} of animals) {
      const u=t*(1.89+.159*phase)+phase, contraction=.5+.5*sin(u),w=1-.178*contraction**3;
      g.position.set(x+.48*sin(.176*t+phase),y+.31*cos(.372*t+phase)-.055*cos(u),z+.146*t+.56*sin(.215*t+phase));
      g.rotation.set(.236+.22*cos(.246*t+phase),phase,.193*sin(.342*t+phase));
      g.scale.set(radius*w,radius/(w*w),radius*w);
    }
  };
}

export function section(K,root,sea,openView=false) {
  const cut=K.anchor(root,'Section'), b=shipyard(K,cut);
  const west=openView?OPEN_QUAY.west:QUAY_SECTION.west;
  const east=openView?LONG_QUAY.east:2*sea.position.x-west, span=east-west;
  const extended=east>QUAY_SECTION.east+.01;
  quayGround(K,cut,east,openView);
  const fish=quayFish(K,root), jellies=moonJellies(K,root);
  // Tide stains along a battered quay, interrupted wherever the pontoon begins.
  for(const s of [-1,1]){
    const count=Math.floor(((s<0?-west:east)-13.8)/1.2);
    for(let i=0;i<count;i++) {
      const x=s*(14.4+i*1.2);
      if(extended&&x>LONG_QUAY.gardenWest)break;
      for(let j=0;j<7;j++) {
        const h=.414, y=1.23-j*.426;
        const day=[0xb59f81,0xb8aa94,0x837462,0x526254,0x45594a,0x41584e,0x425457];
        b.box(day[j],x,y,.039,1.185,h,.138+scatter(i,j)*.043);
      }
      if(i%4===1){
        b.ring(0x312e2b,x,.34,.34,.463);
        for(const d of [-1,1])b.pipe(0x544e47,[x+d*.242,1.38,.121],[x+d*.174,.757,.367],.031);
      }
    }
  }
  // An irregular stone berm hugs the wall. Leave the fairway and hulls clear.
  const rock=[0x839081,0x95917a,0x72725e,0x918579,0x536960,0x797765];
  for(let i=0;i<883;i++){
    const x=west+1+(span-2)*scatter(830,i);
    if(Math.abs(x)<14)continue;
    const face=extended&&x>LONG_QUAY.gardenWest ? LONG_QUAY.gardenFront : 0;
    const z=face+.46+Math.pow(scatter(i,7),1.36)*(x<0 && x>-28 ? 2.19 : 5.06);
    const r=.163+.681*scatter(1,i);
    const y=-depthAtQuay(x,z)+r*.34;
    b.ball(rock[i%6],x,y,z,r,r*.54,r*.75,[.14,i,.33*Math.cos(i)]);
  }
  // Stepped masonry at the waterline and a stone toe beneath the facing.
  const courses=[0x646a5c,0x596254,0x3e544f,0x414d49,0x495653,0x384542,0x314443];
  const coursesAlong=Math.round(104*span/(QUAY_SECTION.east-west));
  for(let i=0;i<coursesAlong;i++){
    const step=span/coursesAlong,x=west+(i+.5)*step;
    if(Math.abs(x)<13.85 || (extended&&x>LONG_QUAY.gardenWest))continue;
    for(let j=0;j<7;j++)b.box(courses[j],x,-1.68-j*.577,.025,step-.012,.565,.22+.13*scatter(i,j));
    for(let k=0;k<11;k++){
      const z=.49+scatter(i,k)*2.03;
      const r=.201+.442*scatter(i,k,41);
      b.box(rock[(i+k)%6],x+.223*sin(i*k),-3.27-.87*z-.36*scatter(i,k,33),z,
        r*1.8,r*1.32,r*1.69,[.36*sin(i+k),.613*k,.48*cos(i*1.2)]);
    }
    if(scatter(3,i)>.59)continue;
    for(let k=0;k<16;k++){
      const u=x+.72*(scatter(i,36,k)-.5),v=-.27-.71*scatter(i,1,k);
      b.box(k%3?0x232f34:0x484945,u,v,.16,.057,.091,.054,[.23,k,.73*sin(k)]);
    }
  }
  // Ropes, service ladders and the wet lower treads are visible through the surface.
  for(const x of [-31.73,17.21]){
    for(const s of [-1,1])K.pipe(cut,K.m.stainless,[[x+s*.32,1.43,-.32],
      [x+s*.32,1.86,-.31],[x+s*.32,1.89,.35],[x+s*.32,1.37,.396],[x+s*.32,-1.97,.396]],.036);
    for(let j=0;j<10;j++)b.pipe(0x969f99,[x-.33,1.189-j*.31,.398],[x+.33,1.189-j*.31,.398],.024);
  }
  // Loose blocks and patches of small cobble run out along the inclined apron.
  const rubble=[0x4c615d,0x3e5553,0x526864,0x3c5053,0x44615d];
  for(let i=0;i<500;i++){
    const z=3.06+Math.pow(scatter(i,26),1.41)*53.6;
    const x=west+.75+7.22*scatter(i,38);
    const r=.079+.373*scatter(36,i)**3*(1-z/71);
    const bottom=depthAtQuay(x,z);
    if(bottom>-blockBase-1.7)continue;
    b.box(rubble[i%5],x,-bottom+.16*r,z,1.55*r,.96*r,1.42*r,[.4*sin(i),i,.61*cos(i)]);
  }
  b.finish();
  K.applyShadowDefaults(cut);
  const face=openView?null:waterline(K,root,sea);
  return t=>{ face?.(t); fish.update(t); jellies(t); };
}

// Distant masses belong only to the street tour. They fill the horizon at
// ordinary eye height and do not alter the surveyed frontage or cast shadows.
export function horizon(K,root){
  const city=K.anchor(root,'Hillside'), b=shipyard(K,city);
  b.box(0xa79885,0,-1.611,-266.053,1230,6,496);
  for(const s of [-1,1])b.box(0xa59883,s*366,-1.603,-10,550,6,19.93);
  b.box(0x436e7a,0,-.87,356,1590,1,732);
  const plaster=[0xab9788,0xd8c5ae,0xcaa690,0xe7d2b3,0xa09b8c,0xc1bab0,0xc89c77];
  for (let row=0;row<13;row++){
    const z= -19-row*32;
    for(let j=-27;j<=27;j++){
      const x=j*18+4*scatter(row,j);
      if(!row && x>-64 && x<100)continue;
      const h=(10+11*scatter(row+4,j*2)+row*3.33)*(1-.216*Math.cos(x/54));
      const w=16+2.4*scatter(j,row), d=14+11*scatter(4*j,row);
      b.box(plaster[Math.floor(scatter(row,j+33)*7)%7],x,h/2,z-d/2,w,h,d);
      b.box(0xd3b795,x,h,z-d/2,w+.34,.342,d+.28);
      if(scatter(row,j*4)>.275){
        const ring=(a,u,v)=>[[x-a,z-d/2-u],[x+a,z-d/2-u],[x+a,z-d/2+u],[x-a,z-d/2+u]].map(([p,q])=>[p,q+v]);
        b.loft(j%2 ? 0xa5674b : 0x9a6859,[[h+.164,ring(w/2+.23,d/2+.21,0)],[h+2.785,ring(w*.219,.14,0)]]);
      }
      if(row<=3)for(let f=0;f<4;f++)for(let i=-2;i<=2;i++){
        b.box((i+f+j)%3?0x645f59:0x958578,x+3*i,h-2-f*3,z+.085,1.568,1.807,.19);
      }
      b.box(0x978a76,x+2.36,h+1.576,z-d*.629,1.315,3.302,1.19);
    }
  }
  b.post(0xb69c83,-112,61,-419,9,78);
  b.post(0x837465,-112,92,-419,10.37,3);
  K.cyl(city,K.mat('#52616A'),-112,109,-419,10.77,22,24,.29);
  b.finish();
  city.traverse(m=>{m.castShadow=false;m.receiveShadow=false;m.userData.nxShadowSet=true;});
}
