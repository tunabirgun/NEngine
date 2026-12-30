/** Karaköy cut, metres relative to still water. The contours are an
 * interpretation for the model. Never use this surface for navigation.
 * Galata Quay ground investigation, Karaköy site, pp. 3–4
 * https://www.geocasehistoriesjournal.org/issues/volume-6-1/the-multi-purpose-bottom-plug-for-the-galataport-project/pdf
 * Golden Horn bathymetry, fig. 1
 * https://dergipark.org.tr/en/download/article-file/103896
 */
import * as T from '../src/core/three.js';
import { QUAY_SECTION } from '../src/library/karakoy.js';
import { scatter } from '../src/library/arch/geometry.js';
import { shipyard } from '../src/library/ship_geometry.js';

const {west,rear,front}=QUAY_SECTION;
export const blockBase=-23.5;
const floor=blockBase+1.1;
const {sin,cos,exp}=Math;
const clamp=x=>Math.max(0,Math.min(1,x));
const blend=(u,v,t)=>u+(v-u)*clamp(t);

// Broad shelf, steep apron and a flatter outer channel. Distances, bends
// and small-scale variation are interpolated, not individual survey marks.
export function depthAtQuay(x,z){
  const d=Math.max(0,Math.min(front,z));
  const along=Math.tanh(x/49), q=d*(1+.123*along)+1.38*sin(x*.083)*clamp(d/12);
  const shelf=blend(5.1,8.1,q/18);
  const slope=blend(shelf,17,(q-18)/20);
  const apron=blend(slope,32,(q-38)/36);
  const basin=blend(apron,38,(q-74)/33);
  const shoulder=3.7*exp(-(((x+59)/14)**2+((d-83)/14)**2));
  return basin-shoulder+.21*sin(.34*d+x*.063)+.17*cos(.31*x-.087*d)+.062*sin(.78*d-.432*x);
}

const vertexShader=`
  varying vec3 p;
  void main(){
    p=position;
    gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);
  }`;
const grain=`
  float hash(vec2 x){
    vec3 p=fract(vec3(x.xyx)*vec3(.1031,.11369,.13787));
    p+=dot(p,p.yzx+19.19);
    return fract((p.x+p.y)*p.z);
  }
  float noise(vec2 p) {
    vec2 a=floor(p),b=fract(p);
    b=b*b*(3.-2.*b);
    return mix(mix(hash(a),hash(a+vec2(1,0)),b.x),mix(hash(a+vec2(0,1)),hash(a+1.),b.x),b.y);
  }
  float strata(vec2 p){
    return noise(p)*.55+noise(p*2.37)*.28+noise(p*5.03)*.17;
  }`;

function skin(parent,name,position,triangles,material) {
  const geo=new T.BufferGeometry();
  geo.setAttribute('position',new T.Float32BufferAttribute(position,3));
  geo.setIndex(triangles);
  const mesh=new T.Mesh(geo,material);
  mesh.name=name;
  Object.assign(mesh.userData,{nxOpen:'section',nxNoBake:true,nxNoCollide:true,nxShadowSet:true});
  parent.add(mesh);
  return mesh;
}

// A continuous longitudinal cut. The two colours of the made ground
// distinguish the wet fill below sea level from the compacted upper courses.
function strata(root,east){
  const mat=new T.ShaderMaterial({side:T.DoubleSide,vertexShader,fragmentShader:`
    varying vec3 p;
    ${grain}
    void main(){
      float u=p.z+.78*p.x, depth=1.45-p.y;
      vec2 q=vec2(u,depth);
      float a=strata(q*vec2(.168,.611))-.5;
      float b=strata(q*vec2(.46,1.91))-.5;
      float sand=27.3+1.49*sin(.071*u)+1.07*sin(.18*u)+a*1.63;
      float rock=37.7+1.82*sin(.071*u)+1.48*cos(.149*u)+.073*(p.z+26.)+1.24*a;
      float channel=smoothstep(-3.,24.,p.z);
      float bed=depth-1.45;
      float layer=depth+.76*sin(.095*u)+.37*sin(.214*u)+.61*a;
      float lens=strata(vec2(u*.071,.74*layer))-.5;
      vec3 fill=mix(vec3(.183,.117,.078),vec3(.302,.202,.127),smoothstep(-.25,.33,lens+b*.31));
      fill*=1.-.22*smoothstep(1.,3.,depth)-.17*smoothstep(6.,25.,depth);
      vec3 wet=mix(vec3(.093,.079,.070),vec3(.191,.156,.11),.53+.93*lens);
      vec3 stone=mix(vec3(.042,.044,.049),vec3(.11,.10,.095),strata(vec2(u*.12,layer*.45-u*.26)));
      float fold=depth-.48*u+2.17*sin(.121*u)+.56*a+.23*b;
      float cleft=abs(fract(fold*.31+.56*strata(q*.076))-.5);
      float vein=abs(strata(vec2(.134*u,fold*.27))-.51);
      stone*=.76+.24*smoothstep(.0,.073,cleft)+.26*(1.-smoothstep(.0,.053,vein));
      vec3 s=mix(fill,wet,smoothstep(sand-.18,sand+.24,depth));
      s=mix(s,mix(vec3(.076,.069,.065),vec3(.039,.056,.06),clamp(bed/41.,0.,1.))*(1.+lens*.51),channel);
      s=mix(s,stone,smoothstep(rock-.23,rock+.29,depth));
      s*=1.+a*.37+b*.29+(noise(q*4.17)-.5)*.24;
      gl_FragColor=vec4(s,1.);
    }`});
  const pos=[],faces=[];
  function edge(x,z,xx,zz,n,sea=false){
    for(let i=0;i<=n;i++){
      const a=blend(x,xx,i/n),c=blend(z,zz,i/n),k=pos.length/3;
      const y=sea?Math.max(floor+.001,-depthAtQuay(a,c)):1.343;
      pos.push(a,y,c,a,floor,c);
      if(i)faces.push(k-2,k-1,k,k,k-1,k+1);
    }
  }
  for(const [x,d] of [[west,-1],[east,1]]){
    edge(x+d*.022,rear,x+d*.022,0,1);
    edge(x,0,x,front,320,true);
  }
  edge(west,rear-.014,east,rear-.014,1);
  edge(west,front,east,front,344,true);
  skin(root,'Fill, silty sand and greywacke',pos,faces,mat);
}

function seabed(root,east) {
  const pos=[],faces=[],nx=Math.round(136*(east-west)/(QUAY_SECTION.east-west)),nz=126;
  for(let j=0;j<=nz;j++)for(let i=0;i<=nx;i++){
    const x=blend(west,east,i/nx), z=j*front/nz;
    const k=pos.length/3;
    pos.push(x,Math.max(floor+.095,-depthAtQuay(x,z)),z);
    if(i&&j)faces.push(k-nx-2,k-1,k,k,k-nx-1,k-nx-2);
  }
  skin(root,'Channel floor',pos,faces,new T.ShaderMaterial({side:T.DoubleSide,vertexShader,fragmentShader:`
    varying vec3 p;
    ${grain}
    void main(){
      float light=exp(.079*p.y);
      float grit=.64+.36*strata(p.xz*.72)+.15*noise(p.xz*4.);
      vec3 bed=(vec3(.015,.028,.031)+vec3(.187,.202,.144)*light)*grit;
      gl_FragColor=vec4(mix(vec3(.002,.012,.029),bed,smoothstep(${floor.toFixed(2)},${(floor+4).toFixed(2)},p.y)),1.);
    }`}));
}

// The original landing line is interpretive. Timber piles and a remnant
// stone revetment recall the documented pre-reclamation waterfront.
// https://istanbulansiklopedisi.org/handle/rek/11487
function remains(K,root,east){
  const stone=[0x9a7f66,0x796856,0x907860,0xb59b79,0x736356,0x8f7966];
  for(const [x,d] of [[west,-1],[east,1]]){
    const frame=K.anchor(root,'Reclaimed shore',x,0,0);
    const b=shipyard(K,frame);
    const face=.065*d;
    for(let j=0;j<7;j++){
      for(let k=0;k<3+(j>4?1:0);k++){
        const u=-.55-1.095*k-.077*j;
        b.box(stone[(3*j+k)%6],face,-.26-.874*j,u,.19,.83,1.059,[.028*sin(k*2+j),0,0]);
      }
    }
    // Short returns of foundation masonry under the buildings.
    for(const [z,h] of [[-42.2,3],[-32.4,5],[-23.79,3],[-18.8,6]]) {
      for(let j=0;j<h;j++) for(let i=-1;i<=1;i++){
        b.box(stone[(j+3*i+6)%6],face,1.004-.637*j,z+i*(.68+.091*j),.192,.601,.647+.091*j);
      }
    }
    for(let i=0;i<8;i++){
      const z=-35.4+i*2.41+.52*scatter(64,i),h=5.2+4.64*scatter(i,457);
      b.pipe(0x433128,[face,-1.74-.41*sin(i),z],[face,-h-2,z+.45*cos(i)],.176+.06*scatter(i,7));
    }
    for(const y of [-2.37,-2.917])b.pipe(0x513f32,[d*.174,y,-35.67],[d*.174,y+.39,-17.79],.193);
    // Hand-laid blocks become more irregular toward the rubble toe.
    for (let i=0;i<530;i++){
      const z=-.55-43.35*scatter(i,69), y=-1.8-(Math.abs(floor)-2.45)*scatter(i,82);
      const f=1+sin(z*.44+y*.36)*.25;
      const size=(.13+.55*scatter(i,4)**3)*f;
      const shade=[0x6c5644,0x755949,0x695444,0x655448,0x726150,0x8d7256];
      b.box(shade[i%6],d*.042,y,z,.092,size*.57,size,[scatter(i,8)*1.8,0,0]);
    }
    b.finish();
  }
}

// A tapered chain catenary and concrete sinker are illustrative fittings.
// Earlier pontoons here used heavy chain and blocks. The present anchor
// layout below the waterline has not been surveyed for this model.
function moorings(b) {
  for(const d of [-1,1]){
    const path=u=>{
      const x=d*(11.7+31*u),z=78.52+8.5*u;
      const bottom=depthAtQuay(d*42.7,87.02);
      return [x,-1.61-(bottom-2.58)*(1-(1-u)**1.56),z];
    };
    const [x,y,z]=path(1);
    if(y-1.46>floor){
      b.box(0x536563,x,y-.61,z,2.62,1.7,2.21);
      b.ring(0x475753,x,y+.214,z,.336,[0,1.07,0]);
    }
    let last=path(0),n=0;
    for(let i=1;i<=460;i++){
      const p=path(i/460),v=p.map((a,k)=>a-last[k]);
      if(p[1]<floor-.12)break;
      if(Math.hypot(...v)<.179)continue;
      const axis=new T.Vector3(...v).normalize();
      const q=new T.Quaternion().setFromUnitVectors(new T.Vector3(1,0,0),axis);
      if(n++%2)q.premultiply(new T.Quaternion().setFromAxisAngle(axis,Math.PI/2));
      b.ring(0x465957,...p,.128,q);
      last=p;
    }
  }
}

export function quayGround(K,root,east=QUAY_SECTION.east,openView=false){
  const width=east-west;
  const cz=(front+rear)/2, length=front-rear, x=(west+east)/2;
  if(!openView){
    K.box(root,K.m.walnut,x,floor-.396,cz,width+.19,.8,length+.19);
    K.box(root,K.m.brass,x,floor-.042,cz,width+.24,.087,length+.24);
    K.box(root,K.mat('#342B24'),x,blockBase+.169,cz,width-.41,.338,length-.41);
  }
  K.box(root,K.m.ashlar,x,-3.137,rear/2,width,2.955,-rear);
  K.box(root,K.m.sandstone,x,-.128,(rear-19.08)/2,width,3.034,-rear-19.08);
  K.box(root,K.m.travertine,x,1.412,(rear-18.42)/2,width,.073,-rear-18.42);
  if(!openView)strata(root,east);
  seabed(root,east);
  if(!openView)remains(K,root,east);
  const b=shipyard(K,root);
  moorings(b);
  b.finish();
}
