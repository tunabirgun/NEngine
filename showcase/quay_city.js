/** Continuous Karaköy view. Metres, mean water level at y=0.
 * The pier sets the local axes. Preserve the original foreground alignment
 * through the hotel, then take the shoreline bend towards Salıpazarı.
 * https://www.openstreetmap.org/way/557993414
 * https://www.openstreetmap.org/way/558597595
 */
import * as T from '../src/core/three.js';
import { scatter } from '../src/library/arch/geometry.js';
import { shipyard } from '../src/library/ship_geometry.js';
import { createIstanbulFerry } from '../src/library/istanbul_ferries.js';
import { createShip } from '../src/library/ships.js';
import { createShipWake } from '../src/library/ship_wake.js';
import { planVoyage } from '../src/kinematics/voyage.js';
import { depthAtQuay } from './quay_ground.js';
import { asianShore } from './quay_uskudar.js';
import { cihangir } from './quay_cihangir.js';
import { findikliStreets, contours, depths } from './quay_findikli.js';
import { galataport } from './quay_galataport.js';
import { backStreets } from './quay_streets.js';
import { coaster, fishingBoat } from './quay_vessels.js';
import { quayFurniture } from './quay_furniture.js';
import { quayMarks } from './quay_marks.js';
import { quayRepairs } from './quay_repairs.js';
import { anglers } from './quay_anglers.js';
import { landmarks } from './quay_landmarks.js';
import { tophane } from './quay_tophane.js';

export function openCamera(aspect=.75){
  return {target:[-3,1,6.6],azimuth:-94,elevation:17,distance:89,near:4,far:15500,
    halfHeight:65*Math.max(1,.75/aspect),verticalCentre:-12.8,ccMatte:0};
}

const centreX=3240,centreZ=-70;
export const cityWater=Object.freeze({
  x:centreX,z:centreZ,width:6700,length:4880,depth:38,cell:.6,
  bathymetry:(u,v)=>depthAtQuay(u+centreX,v+centreZ),
});

// One continuous wave field. Sample finely around the vessels, and let
// spacing grow seaward as the projected size of each crest falls away.
export function distributeSeaGrid(sea){
  const {nx,nz,width,length}=sea.userData.info;
  const uv=sea.children[0].geometry.attributes.uv;
  const spread=(r,span,step)=>step*r+(span-step)*r**3;
  for(let j=0;j<=nz;j++)for(let i=0;i<=nx;i++){
    const u=i/nx,v=j/nz;
    const x=u<=.68 ? -110+242*u/.68 : 132+spread((u-.68)/.32,width-242,114);
    const z=v<.18 ? -spread(1-v/.18,length/2-centreZ,35) :
      v<=.78 ? 118*(v-.18)/.6 : 118+spread((v-.78)/.22,length/2+centreZ-118,44);
    uv.setXY(i+j*(nx+1),x-centreX,z-centreZ);
  }
  uv.needsUpdate=true;
  sea.userData.api.update(0);
}

// A low bank of sunlit marine haze under finer wind-stretched clouds.
// Directional sampling keeps the sky continuous in the reflected camera.
function marineSky(root){
  const time={value:0};
  const sky=new T.Mesh(new T.SphereGeometry(13700,48,24),new T.ShaderMaterial({
    side:T.BackSide,depthWrite:false,uniforms:{seconds:time},
    vertexShader:`
      varying vec3 ray;
      void main(){
        ray=position;
        gl_Position=projectionMatrix*vec4(mat3(viewMatrix)*ray,1.);
        gl_Position.z=gl_Position.w*.999999;
        if(isOrthographic || cameraPosition.y<0.)gl_Position=vec4(0.,0.,2.,1.);
      }`,
    fragmentShader:`
      varying vec3 ray;
      uniform float seconds;
      float hash(vec2 p){
        vec3 h=fract(p.xyx*vec3(.1031,.11369,.13787));
        h+=dot(h,h.yzx+19.19);
        return fract((h.x+h.y)*h.z);
      }
      float noise(vec2 p){
        vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
        return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),
          mix(hash(i+vec2(0,1)),hash(i+1.),f.x),f.y);
      }
      float vapour(vec2 p){
        float s=0.,a=.53;
        for(int i=0;i<6;i++){
          s+=a*noise(p); a*=.488;
          p=mat2(1.78,1.08,-1.08,1.78)*p+vec2(12.2,-4.3);
        }
        return s;
      }
      void main(){
        vec3 r=normalize(ray);
        float h=max(.0,r.y);
        vec3 sky=mix(vec3(.78,.835,.855),vec3(.208,.478,.788),1.-exp(-14.*h));
        vec2 uv=r.xz/(h+.105)*vec2(.68,1.47)+vec2(-.0027,.0042)*seconds;
        float v=vapour(uv+vec2(8.2,21.4));
        float upper=vapour(uv*vec2(1.03,.56)+.34*v+3.7);
        float density=smoothstep(.47,.716,.66*v+.34*upper)*smoothstep(.0,.028,h);
        vec3 cloud=mix(vec3(.674,.757,.834),vec3(1.17,1.122,1.033),smoothstep(.47,.695,upper));
        gl_FragColor=vec4(mix(sky,cloud,.84*density),1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  }));
  sky.name='Bosphorus sky';
  sky.frustumCulled=false;
  sky.renderOrder=-500;
  Object.assign(sky.userData,{nxOpen:'sky',nxNoShadow:true,nxShadowSet:true,nxNoBake:true,nxNoCollide:true});
  root.add(sky);
  return t=>{time.value=t;};
}

// Salıpazarı to Kabataş, the Beşiktaş shore and the European bridge approach.
// Use sampled slopes and quiet roof silhouettes behind the port buildings.
function europeanShore(K,parent){
  const hills=K.anchor(parent,'Kabataş and Beşiktaş');
  const b=shipyard(K,hills);
  cihangir(K,hills);
  findikliStreets(b);
  const shade=[0x8a8b70,0x596849,0x6b7757,0x54673f,0x605f4e];
  const walls=[0xb7a58e,0xe0cbb0,0xb9b0a5,0xc0a380,0xdccfbf,0xc2b5a7];
  const section=depths;
  const points=[],faces=[],colors=[],tint=new T.Color(),stride=section.length;
  for(const [i,[x,z,...heights]] of contours.entries()){
    for(const [j,depth] of section.entries()){
      const y=heights[j],v=z-depth;
      points.push(x,y,v);
      tint.set(shade[Math.floor(scatter(j,i,13)*shade.length)]);
      colors.push(tint.r,tint.g,tint.b);
      const k=i*stride+j;
      if(i&&j)faces.push(k-stride-1,k-1,k,k-stride-1,k,k-stride);
      if(!i)continue;
      const [px,pz,...last]=contours[i-1];
      const yaw=-Math.atan2(z-pz,x-px);
      if(!j){
        const w=Math.hypot(x-px,z-pz);
        b.box(0x9a9588,(x+px)/2,-.9,(z+pz)/2,w+.5,4.72,2.2,[0,yaw,0]);
        if(px<1440)continue;
        for(let t=0;t<4;t++){
          const a=(t+.5)/4, u=x+(px-x)*a, bz=z+(pz-z)*a-24;
          if(i%5===3&&t>1)continue;
          const ht=10+11*scatter(i,t,63);
          b.box(walls[(i+t)%6],u,.5+ht/2,bz,.23*w,ht,21,[0,yaw,0]);
          for(let n=4;n<ht;n+=3.45)b.box(0x49555b,u+10.66*Math.sin(yaw),n,bz+10.66*Math.cos(yaw),
            .212*w,1.52,.19,[0,yaw,0]);
          b.box(0x927967,u,ht+.78,bz,.24*w,1.13,22,[0,yaw,0]);
        }
        continue;
      }
      if(j>7||px<1440)continue;
      const n=Math.max(1,Math.round((x-px)/19)), rows=Math.ceil((depth-section[j-1])/22);
      for(let l=0;l<n;l++)for(let r=0;r<rows;r++){
        const f=(l+.5)/n,t=(r+.5)/rows;
        const u=px+(x-px)*f, q=pz+(z-pz)*f-depth+t*(depth-section[j-1]);
        const top=(last[j]+(y-last[j])*f)*(1-t)+(last[j-1]+(heights[j-1]-last[j-1])*f)*t;
        const seed=313*i+23*j+5*l+r;
        if(scatter(seed,j,1)<.24){
          if(u<2150&&scatter(seed,j,4)<.44)b.ball(shade[seed%5],u,top+2,q,9,8,9);
          continue;
        }
        const h=10+3.2*Math.floor(5*scatter(seed,1,11));
        if(r%2===0)b.box(walls[seed%6],u,(top+h-4)*.5,q,11+9*scatter(seed,j,54),top+h+4,15+7*scatter(i,seed,67),[0,yaw,0]);
      }
    }
  }
  const geo=new T.BufferGeometry();
  geo.setAttribute('position',new T.Float32BufferAttribute(points,3));
  geo.setAttribute('color',new T.Float32BufferAttribute(colors,3));
  geo.setIndex(faces);geo.computeVertexNormals();
  const land=new T.Mesh(geo,new T.MeshStandardMaterial({side:T.DoubleSide,vertexColors:true,roughness:.96}));
  land.name='Beşiktaş relief';
  land.userData.nxOpen='terrain';
  hills.add(land);
  b.finish();
}

function farQuay(K,bank){
  const ground=K.anchor(bank,'Galataport');
  const b=shipyard(K,ground);
  const slab=(x0,x1,z0,z1,c)=>b.box(c,(x0+x1)/2,-4.004,(z0+z1)/2,x1-x0,8,z1-z0);
  slab(-101,-64.2,-44.6,-19.08,0xaca699);
  slab(-101,290,-211,-44.6,0xaca497);
  slab(202.5,290,-44.6,9.4,0xc7beac);
  for(let i=0;i<56;i++){
    const x=202.5+(i+.5)*87.5/56;
    b.box(0xbfaf98,x,-.486,9.408,1.55,1.03,.165);
    b.box(0x62634e,x,-1.456,9.408,1.55,.902,.174);
  }
  b.finish();
  galataport(K,ground);
  backStreets(K,ground);
  const point=K.anchor(ground,'Salıpazarı',290,0,9.4);
  point.rotation.y=-.014;
  const dock=K.anchor(point,'Paket Postanesi quay',-290,0,-9.4);
  const edge=shipyard(K,dock);
  edge.box(0xb5ac98,525,-4.01,-100.3,470,8,219.4);
  for(let j=0;j<116;j++)edge.box(j%3?0xa8967b:0xb29f86,292.025+4.05*j,-.804,9.38,4.046,1.58,.21);
  edge.finish();
  tophane(K,dock);
}

function traffic(K,world,sea){
  const routes=[],updates=[];
  const pass=(vessel,x,z,bearing,speed)=>{
    const voyage=planVoyage(vessel,{sea,startX:x,startZ:z,startYaw:bearing,segments:[{duration:60,fromSpeed:speed}]});
    const wake=createShipWake(K,world,voyage,{lifetime:16,strength:.83});
    routes.push({vessel,voyage});
    updates.push(t=>{
      voyage.apply(t);
      vessel.userData.api.setFlagTime?.(t,5.1);
      vessel.userData.api.setRadar?.(t*2.48);
      wake.userData.api.update(t);
    });
  };
  // Keep intercity traffic in the fairway and the small inshore craft
  // clear of the second ferry's bow, even when seeking to the last frame.
  pass(createIstanbulFerry(K,world,{variant:'pasabahce'}),791,285,-2.49,4.36);
  pass(createShip(K,world,{variant:'harbour_tug'}),431,47,1.02,2.23);
  pass(createIstanbulFerry(K,world,{variant:'denizTaksi'}),355,156,-2.12,3.15);
  pass(fishingBoat(K,world),146,93,-2.39,1.34);
  pass(coaster(K,world),1490,-221,.171,5.04);
  pass(createIstanbulFerry(K,world,{variant:'barisManco'}),1094,9,.322,5.72);
  return {routes,update(t){for(const update of updates)update(t);}};
}

// Add a low, gradually thinning haze layer to the far-scene fog. Apply
// the same extinction to every lit material, including reflected objects.
export function marineAir(root){
  const visited=new Set();
  root.traverse(o=>{
    if(!o.isMesh)return;
    for(const m of Array.isArray(o.material)?o.material:[o.material]){
      if(!m?.fog||m.isShaderMaterial||visited.has(m))continue;
      visited.add(m);
      const compile=m.onBeforeCompile, key=m.customProgramCacheKey();
      m.customProgramCacheKey=()=>key+'|quayAir';
      m.onBeforeCompile=function(shader,renderer){
        compile.call(this,shader,renderer);
        shader.fragmentShader=shader.fragmentShader.replace('#include <fog_fragment>',`
          #include <fog_fragment>
          #ifdef USE_FOG
            float pathInAir=max(0.,vFogDepth-64.);
            float mist=1.-exp(-.000414*pathInAir);
            gl_FragColor.rgb=mix(gl_FragColor.rgb,fogColor,mist);
          #endif`);
      };
    }
  });
}

export function cityscape(K,root,bank,sea){
  const sky=marineSky(root);
  farQuay(K,bank);
  const hills=K.anchor(root,'Boğaziçi');
  anglers(K,bank);
  quayRepairs(K,bank);
  quayMarks(K,bank);
  quayFurniture(K,bank);
  asianShore(K,hills);
  europeanShore(K,hills);
  landmarks(K,hills);
  hills.traverse(m=>{
    m.castShadow=m.receiveShadow=false;
    m.userData.nxShadowSet=m.userData.nxNoCollide=true;
  });
  const passage=traffic(K,root,sea);
  return {
    fog:new T.FogExp2('#afbecb',.000127),
    routes:passage.routes,
    update(t){sky(t);passage.update(t);},
  };
}
