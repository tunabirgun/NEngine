/** Asian shore seen from Karaköy. Positions and relief in quay_relief.js
 * © OpenStreetMap contributors, ODbL 1.0, and Mapzen Terrain Tiles.
 * Unmeasured heights, street groups beyond the mapped strip and vegetation
 * are illustrative. Metres in the pier frame, water at y=0. */
import { hash2 } from '../src/core/math.js';
import { noise } from '../src/library/streetscape/raster.js';
import { shipyard } from '../src/library/ship_geometry.js';
import { inland, profiles, rooftops } from './quay_relief.js';

const plaster=[0xd8cec1,0xc3b9a7,0xe5d4b4,0xd4a388,0xdbc5ad,0xb2a49a,0xe0d5bf,
  0xc0b2a9,0xbfb8ab,0xe5dbcb,0xd6bb9c,0xd3d1bd,0xa5aea8,0xd3a296,0xb99877];
const tile=[0xa5573f,0xb36d50,0x844936,0x914f3f,0xb06a48,0x794436,0xa16048,0x915348];
const zinc=[0x746f6d,0x65717a,0xb1a59b,0x65605a,0x958776];
const pine=[0x284a38,0x304b33,0x455b39,0x42603e,0x3d573c,0x596943];
const broadleaf=[0x547035,0x667e46,0x516438,0x74834b,0x435f3c,0x819458,0x597638];
const mix=(a,b,t)=>a+(b-a)*t;
const pick=(colors,k,salt)=>colors[Math.floor(hash2(k,salt)*colors.length)];
const dx=.774, dz=.633;
const cross=(x,z)=>dz*x-dx*z;
// Continue round the headland towards Harem, past the right edge of the
// portrait frame. Generalised shoreline controls and N41E029 inland samples
// use the same spacing and canopy allowance as quay_relief.js.
const south=[
  [2393,2050,1,1,1,1,1,1,10,20,24,21,19,22,31,36,26,14,1,3,3,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1],
  [2444,1900,1,1,1,1,1,4,10,23,32,32,31,23,32,39,24,17,6,5,12,9,24,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1],
  [2480,1792,1,1,1,1,1,11,21,22,35,37,30,25,34,39,30,27,13,4,24,9,25,39,39,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1],
  [2562,1724,1,1,1,9,27,38,36,35,40,44,39,33,39,42,33,22,15,14,23,10,27,38,44,45,1,1,1,1,1,1,1,1,1,1,1,1,1,1],
  [2588,1662,1,1,12,20,34,45,46,42,36,44,40,36,35,39,32,25,15,16,23,11,22,39,43,47,43,1,1,1,1,1,1,1,1,1,1,1,1,1],
];
const coast=[...south,...profiles];
const chain=coast.map(([x,z])=>cross(x,z));

function interval(a,p){
  let i=0, j=a.length-1;
  while(j>i+1){
    const k=(i+j)>>1;
    if(a[k]>p)j=k;
    else i=k;
  }
  return i;
}

// A profile runs inland parallel to every other one. Project onto their
// common normal, then use the same diagonal as the visible relief triangles.
function ground(x,z) {
  const q=cross(x,z);
  if(q<chain[0]||q>chain.at(-1))return null;
  const i=interval(chain,q), a=coast[i], b=coast[i+1];
  const u=(q-chain[i])/(chain[i+1]-chain[i]);
  const d=(x-mix(a[0],b[0],u))/dx;
  if(d<0||d>inland.at(-1))return null;
  const j=interval(inland,d),v=(d-inland[j])/(inland[j+1]-inland[j]),k=j+2;
  const y=u>v ? (1-u)*a[k]+(u-v)*b[k]+v*b[k+1] : (1-v)*a[k]+(v-u)*a[k+1]+u*b[k+1];
  return {y,d,angle:-Math.atan2(b[1]-a[1],b[0]-a[0])};
}

// Pockets of woodland above Paşalimanı and toward the foot of the bridge.
// Elsewhere use the same field to break up roof clusters and place groves.
function green(x,z){
  const park=Math.exp(-(((x-4130)/453)**2+((z+111)/283)**2));
  const ridge=Math.exp(-(((x-5200)/352)**2+((z+498)/368)**2));
  return .64*noise(x/321,z/273,69)+.36*noise(x/127,z/89,33)+.51*park+.36*ridge;
}

function hillside(K,city,b){
  const T=K.T,vertices=[],indices=[],colours=[],c=new T.Color(),n=inland.length;
  const earth=new T.Color(0x95876c),grass=new T.Color(0x68774b),woods=new T.Color(0x314e37);
  for(const [i,a] of coast.entries()){
    for(const [j,d] of inland.entries()){
      const x=a[0]+d*dx,z=a[1]+d*dz,k=i*n+j;
      vertices.push(x,a[j+2],z);
      c.copy(grass).lerp(woods,Math.min(1,green(x,z))).lerp(earth,j===0 ? .69 : .16);
      c.multiplyScalar(.84+.32*hash2(i-south.length,j,119));
      colours.push(c.r,c.g,c.b);
      if(i&&j)indices.push(k-n-1,k-1,k,k-n-1,k,k-n);
    }
    if(!i)continue;
    const [x,z]=coast[i-1],w=Math.hypot(a[0]-x,a[1]-z);
    const yaw=-Math.atan2(a[1]-z,a[0]-x), rot=[0,yaw,0];
    const u=(a[0]+x)/2,v=(a[1]+z)/2;
    b.box(0x716d60,u,-1.474,v,w+.43,5.02,2.616,rot);
    b.box(0xb4a78e,u,1.033,v,w+.074,.526,2.886,rot);
    if(x>2690&&x<3620)b.box(0xbcb19e,u+3.73*Math.sin(yaw),1.066,v+3.73*Math.cos(yaw),w+.39,.414,5.067,rot);
  }
  const geo=new T.BufferGeometry();
  geo.setAttribute('position',new T.Float32BufferAttribute(vertices,3));
  geo.setAttribute('color',new T.Float32BufferAttribute(colours,3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  const land=new T.Mesh(geo,new T.MeshStandardMaterial({side:T.DoubleSide,vertexColors:true,roughness:.95}));
  land.name='Çamlıca relief';
  land.userData.nxOpen='terrain';
  city.add(land);
}

// The repeated unit is one window, with variation in width, curtains,
// reflections and shutters. Each elevation cuts its own rectangle from it.
function joinery(T){
  const pitch=32,n=16,size=pitch*n, data=new Uint8Array(size*size*4);
  for(let j=0;j<size;j++)for(let i=0;i<size;i++){
    const u=i%pitch,v=j%pitch,x=(i-u)/pitch,y=(j-v)/pitch;
    const wide=hash2(x,Math.floor(y/3),32)>.55;
    const r=wide ? 11:8, dark=hash2(x,y,92), p=Math.abs(u-16);
    let a=249-8*hash2(x,y,73), blue=0;
    if(v>=6&&v<25&&p<=r){
      a=99+dark*57;blue=24;
      if(v>21)a*=.77;
      if((u<12&&dark>.6)||(u>19&&dark<.24)){a+=65;blue=4;}
      if(!p||v===20)a=191;
      if(p===r||v===24){a=76;blue=8;}
    } else if(v===5&&p<=r+1)a=197;
    else if(v===4&&p<=r+1)a=153;
    const at=4*(j*size+i);
    data[at]=a;data[at+1]=a+blue*.61;data[at+2]=a+blue;data[at+3]=255;
  }
  const map=new T.DataTexture(data,size,size);
  map.colorSpace=T.SRGBColorSpace;
  map.magFilter=T.LinearFilter;map.minFilter=T.LinearMipmapLinearFilter;
  map.wrapS=map.wrapT=T.RepeatWrapping;
  map.generateMipmaps=map.needsUpdate=true;
  return map;
}

// Retain a closed shell per house while sending all elevations in one draw.
function masonry(T,city){
  const p=[],t=[],uv=[],indices=[],solids=[],c=new T.Color();
  function wall(x,z,w,d,base,top,angle,tint,k){
    const sn=Math.sin(angle),cs=Math.cos(angle);
    const corners=[[-w,-d],[w,-d],[w,d],[-w,d]].map(([u,v])=>[x+(cs*u+sn*v)/2,z+(cs*v-sn*u)/2]);
    c.set(tint);
    const first=p.length/3, offset=indices.length;
    const nx=Math.max(2,Math.round(w/(2.66+hash2(k,31))));
    const nz=Math.max(2,Math.round(d/(2.66+hash2(k,21))));
    const rows=(top-base)/(3.02+.429*hash2(k,92));
    for(let j=0;j<4;j++){
      const [x0,z0]=corners[j], [x1,z1]=corners[(j+1)%4];
      const i=p.length/3, left=(k+3*j)%16/16,right=left+(j%2?nz:nx)/16,high=(k%11)/16;
      p.push(x0,base,z0,x0,top,z0,x1,top,z1,x1,base,z1);
      uv.push(left,high-rows/16,left,high,right,high,right,high-rows/16);
      for(let v=0;v<4;v++)t.push(c.r,c.g,c.b);
      indices.push(i,i+1,i+2,i,i+2,i+3);
    }
    indices.push(first,first+4,first+8,first,first+8,first+12,
      first+1,first+9,first+5,first+1,first+13,first+9);
    solids.push({start:offset,count:36,solid:true});
  }
  function finish(){
    const geometry=new T.BufferGeometry();
    for(const [name,list,size] of [['position',p,3],['color',t,3],['uv',uv,2]])
      geometry.setAttribute(name,new T.Float32BufferAttribute(list,size));
    geometry.setIndex(indices);
    geometry.userData.nxShells=solids;
    geometry.computeVertexNormals();
    const mesh=new T.Mesh(geometry,new T.MeshStandardMaterial({map:joinery(T),vertexColors:true,roughness:.83}));
    mesh.name='Üsküdar façades';
    city.add(mesh);
  }
  return {wall,finish};
}

function canopies(T,city){
  const balls=[],tops=[[],[],[],[]];
  function batch(name,geometry,list,roughness){
    if(!list.length)return;
    const mesh=new T.InstancedMesh(geometry,new T.MeshStandardMaterial({roughness}),list.length);
    const matrix=new T.Matrix4(), c=new T.Color();
    for(const [i,[x,y,z,w,h,d,yaw,tint]] of list.entries()){
      matrix.makeRotationY(yaw).scale(new T.Vector3(w,h,d)).setPosition(x,y,z);
      mesh.setMatrixAt(i,matrix);mesh.setColorAt(i,c.set(tint));
    }
    mesh.name=name;
    city.add(mesh);
  }
  return {
    crown:(...args)=>balls.push(args),
    roof:(kind,...args)=>tops[kind].push(args),
    finish(){
      batch('Cypresses and groves',new T.IcosahedronGeometry(1,0),balls,.98);
      // Hipped, gabled and shallow pavilion roofs. Keep a small ridge face
      // instead of coinciding vertices at the crest.
      for(const [i,[u,v]] of [[1,1],[.604,.064],[.991,.05],[.094,.116]].entries()){
        const geo=new T.BoxGeometry();
        const p=geo.attributes.position;
        for(let j=0;j<p.count;j++)if(p.getY(j)>0)p.setXYZ(j,p.getX(j)*u,.5,p.getZ(j)*v);
        geo.computeVertexNormals();
        batch(['Flat roofs','Hip roofs','Gables','Pavilions'][i],geo,tops[i],.84);
      }
    },
  };
}

// Modest setback for the waterfront road. The major mosques, the bridge
// towers and their courtyards already have purpose-built silhouettes.
function reserved(x,z){
  return Math.hypot(x-3344,z-184)<28||Math.hypot(x-2953,z-204)<17||
    Math.hypot(x-7151,z-2279)<42||Math.hypot(x-8042,z-396)<117||
    (x>5470&&x<5720&&z< -733&&Math.abs(x-5654-(z+757)*661/1407)<38);
}

// Keep space between neighbouring roofs and leave the planted clearings
// open. Coordinates and recorded heights take precedence over infill.
function plots(){
  const cells=new Map(), key=(a,b)=>a*1024+b;
  return (x,z,r,extra=0)=>{
    const a=Math.floor(x/32),b=Math.floor(z/32);
    for(let i=a-1;i<=a+1;i++)for(let j=b-1;j<=b+1;j++){
      const near=cells.get(key(i,j));
      if(near)for(const [u,v,d] of near)if((x-u)**2+(z-v)**2<(r+d+extra)**2)return false;
    }
    const id=key(a,b);
    if(!cells.has(id))cells.set(id,[]);
    cells.get(id).push([x,z,r]);
    return true;
  };
}

// The open stone promenade, viewing terraces and landing are separate
// from the blocks climbing inland. Keep the trees between street groups.
// https://icraat.ibb.gov.tr/proje-detay/uskudar-salacak-sahili-cevre-duzenlemesi-acilisi/e3f1186c-31fc-4d4d-92b9-16a56a27b743
// https://muze.gov.tr/muze-detay?DistId=MRK&SectionId=KZK02
function salacak(b,house,grove) {
  for(let i=1;i<coast.length&&coast[i][1]>540;i++){
    const [x,z]=coast[i-1],[u,v]=coast[i];
    const length=Math.hypot(u-x,v-z),yaw=-Math.atan2(v-z,u-x);
    const sn=Math.sin(yaw),cs=Math.cos(yaw);
    const ledge=(at,offset,y,w,h,d,color)=>{
      b.box(color,mix(x,u,at)+offset*sn,y,mix(z,v,at)+offset*cs,w,h,d,[0,yaw,0]);
    };
    ledge(.5,4.866,.469,length+.61,1.608,8.226,0xc6bda8);
    ledge(.5,13.674,.611,length+.4,1.37,9.421,0x857e70);
    if(z===642){
      ledge(.37,-8.1,.582,7.94,1.628,18.521,0xa6987c);
      ledge(.37,-17.33,.334,26.25,1.814,6.071,0x827462);
      ledge(.37,3.878,2.927,14.765,3.321,6.338,0xc9b693);
      ledge(.37,3.878,4.641,16.227,.621,7.831,0x4c6460);
    }
    if(z===1268||z===941||z===1662){
      ledge(.41,-2.83,.638,28.18,1.579,8.949,0xab9e87);
      ledge(.41,-3.41,1.654,24.35,.593,4.083,0xe2d3bc);
    }
    if(z<642||z>1900)continue;
    const n=Math.round(length/18);
    for(let j=0;j<n;j++){
      const f=(j+.5)/n;
      if(z>1310||z<864||hash2(i,j,123)>.47)
        ledge(f,-1.483,.085,length/n+.827,1.142+hash2(i,j,71),3.142+hash2(j,i,19)*3.134,
          pick(zinc,i,j));
      // Taller plane trees break up the apartment façades on the shore road.
      grove(mix(x,u,f)+sn*21.7,mix(z,v,f)+cs*21.7,62100+i*61+j,4.5+hash2(i,j,57)*3.4,true);
    }

    // The mapped footprints thin out south of the tower. Fill the gap with
    // short runs along the contours, varying their setbacks at each turn.
    for(let j=0;j<8;j++){
      const id=1000*i+100*j;
      const at=hash2(i,j,981),depth=47+j*44+hash2(j,i,57)*16;
      const a=mix(x,u,at)+depth*dx,c=mix(z,v,at)+depth*dz;
      const park=hash2(i,j,19)<.28||noise(a/152,c/94,131)>.688;
      const angle=yaw+(hash2(i,j,75)-.5)*.652;
      const count=2+Math.floor(hash2(j,i,36)*3);
      for(let k=0;k<count;k++){
        const seed=280000+id+k,along=(k-(count-1)/2)*23.472;
        const px=a+along*Math.cos(angle),pz=c-along*Math.sin(angle);
        if(!park&&hash2(seed,1)>.083){
          const w=14+hash2(seed,24)*8,d=13+hash2(seed,72)*9;
          const floors=2+Math.floor(hash2(seed,41)*(j<2 ? 3 : 4));
          house(px,pz,w,d,seed,3.14*floors,true,angle);
        }else{
          for(let q=0;q<4;q++){
            const t=q*2.4+i;
            grove(px+9*Math.cos(t),pz+9*Math.sin(t),seed*7+q,6.821+hash2(q,seed,8)*6.359);
          }
        }
      }
    }
  }
}

export function asianShore(K,parent){
  const T=K.T,city=K.anchor(parent,'Üsküdar'), b=shipyard(K,city);
  const mass=masonry(T,city), planting=canopies(T,city), clear=plots();
  hillside(K,city,b);

  function house(x,z,w,d,k,measured,extra,street){
    const g=ground(x,z);
    if(!g||g.d<.487*Math.hypot(w,d)+6||reserved(x,z))return;
    if(!clear(x,z,.411*Math.min(w,d),extra ? 5 : 0))return;
    // Coherent angles across a block, changing at the bend of a street.
    const bearing=g.angle+.177*(noise(x/170,z/108,62)-.5);
    const inlandAngle=Math.round((noise(x/116,z/83,526)-.5)*10)*Math.PI/17;
    const yaw=(street??(g.d<76?bearing:inlandAngle))+.081*(hash2(k,517)-.5);
    const sn=Math.sin(yaw),cs=Math.cos(yaw);
    let low=g.y,high=g.y;
    for(const u of [-w/2,w/2])for(const v of [-d/2,d/2]){
      const c=ground(x+cs*u+sn*v,z+cs*v-sn*u);
      if(!c)return;
      low=Math.min(low,c.y);high=Math.max(high,c.y);
    }
    const density=noise(x/233,z/146,219), north=x>4470;
    const floors=1+Math.round(1.22*density+(north ? 2.13 : 3.64)*hash2(k,18)+(extra ? 1.25 : .43));
    const height=measured || (floors+.14)*3.08;
    const top=Math.max(high+2.47,g.y+height);
    const tint=pick(plaster,k,69);
    mass.wall(x,z,w,d,Math.max(-1,low-1.53),top,yaw,tint,k);
    const p=hash2(k,15), flat=p<(north ? .16 : .27)||height>26||d*w>860;
    const style=flat?0:p<.708?1:p<.902?2:3;
    const lift=flat ? .511 : Math.min(4.751,Math.min(w,d)*(.132+.154*hash2(k,701)));
    const turn=d>w&&style!==3;
    planting.roof(style,x,top+lift/2-.111,z,(turn?d:w)+.745,lift,(turn?w:d)+.745,
      yaw+(turn?Math.PI/2:0),pick(flat?zinc:tile,k,61));

    // Distant trim vanishes first. Give closer houses stone eaves and
    // projecting balconies facing the water, in groups of two or three.
    if(extra||g.d>800)return;
    const rot=[0,yaw,0];
    const box=(tone,u,y,v,a,h,c)=>b.box(tone,x+u*cs+v*sn,y,z+v*cs-u*sn,a,h,c,rot);
    if(flat&&w>8)box(shade(k),w*.185,top+1.333,0,w*.317,2.063,d*.368);
    else if(p>.58)box(0xa8826b,-w*.14,top+lift*.62,d*.136,.888,lift*1.81,1.132);
    if(g.d<346)box(0xe5d6bf,0,top-.182,0,w+.645,.413,d+.666);
    if(height<10||g.d>464||hash2(k,26)>.53)return;
    const across=Math.abs(cs)<Math.abs(sn), count=Math.min(3,Math.floor((top-high)/3.26));
    const broad=(across?w:d)*(.32+.313*hash2(k,53));
    const sign=across?-Math.sign(sn):-Math.sign(cs);
    const shift=(hash2(k,71)-.5)*broad*.88;
    for(let j=0;j<count;j++){
      const y=top-3.034-j*3.263;
      if(across)box(0xe1d2bc,shift,y,sign*(d/2+.47),broad,.607,1.413);
      else box(0xe1d2bc,sign*(w/2+.47),y,shift,1.413,.607,broad);
    }
  }

  for(const [k,[x,z,y,w,d,h]] of rooftops.entries()){
    const site=ground(x,z);
    if(!site)continue;
    // Keep the pockets of terraced housing behind the ferry stops. The
    // measured envelopes are axis-aligned bounds, so trim before rotating.
    const factor=.731+.169*hash2(k,128);
    const pitched=site.d<99 && y<7;
    house(x,z,w*factor,d*factor,k,h,false,pitched?site.angle:undefined);
  }

  salacak(b,house,grove);

  // Offset groups of buildings on contour streets beyond the mapped blocks.
  // Scatter each street inside a terrain cell, never on the sample vertices.
  for(let i=1;i<profiles.length;i++)for(let j=7;j<inland.length-1;j++){
    const a=profiles[i-1],v=profiles[i],seed=i*131+j;
    const point=(l,salt)=>{
      const t=hash2(seed,l,salt),r=mix(inland[j],inland[j+1],hash2(l,seed,salt+1));
      return [mix(a[0],v[0],t)+r*dx,mix(a[1],v[1],t)+r*dz];
    };
    for(let p=0;p<2;p++){
      const [x,z]=point(p,22);
      if(green(x,z)>.657||hash2(seed,p,18)<(inland[j]>4400 ? .535 : .268))continue;
      const yaw=(noise(x/450,z/377,36)-.5)*2.724;
      const count=2+Math.floor(4.53*hash2(i,j,63+p));
      for(let q=0;q<count;q++){
        const k=10000+seed*12+p*6+q, w=12.6+hash2(k,33)*15.3;
        const u=(q-(count-1)/2)*27.77,v=15*(hash2(k,83)-.5);
        house(x+u*Math.cos(yaw)+v*Math.sin(yaw),z-u*Math.sin(yaw)+v*Math.cos(yaw),
          w,11.44+hash2(k,87)*13,k,0,true,yaw);
      }
    }
  }

  function grove(x,z,k,r,road=false){
    const site=ground(x,z);
    if(!site||site.d<r+2||reserved(x,z))return;
    if(!clear(x,z,.621*r))return;
    const narrow=hash2(k,358)<(road ? .142 : .211);
    const tall=road ? 1.31 : 0;
    const ry=r*(narrow ? 1.8 : .91),rx=r*(narrow ? .39 : 1);
    const y=site.y+tall+ry*.724;
    if(road)b.box(0x625043,x,site.y+tall*.65,z,.369,tall*1.73,.369);
    planting.crown(x,y,z,rx,ry,rx*.934,hash2(k,38)*6,pick(narrow?pine:broadleaf,k,172));
  }

  for(let i=1;i<profiles.length;i++){
    const a=profiles[i-1],b=profiles[i];
    const along=Math.hypot(b[0]-a[0],b[1]-a[1]);
    const n=Math.round(along/10);
    for(let q=0;q<n;q++){
      if(hash2(i,q,98)<.312)continue;
      const t=(q+.273+hash2(i,q,64)*.428)/n,r=8.32+4*hash2(q,i,97);
      grove(mix(a[0],b[0],t)+r*dx,mix(a[1],b[1],t)+r*dz,i*51+q,2.44+hash2(i,q,67)*2.062,true);
    }
    for(let j=0;j<inland.length-1;j++){
      const seed=i*372+j,t=hash2(seed,712),d=mix(inland[j],inland[j+1],hash2(seed,62));
      const x=mix(a[0],b[0],t)+dx*d,z=mix(a[1],b[1],t)+dz*d;
      const lush=green(x,z);
      if(lush<.53||hash2(seed,56)<.252)continue;
      const n=Math.min(12,3+Math.floor(10*(lush-.48)));
      for(let q=0;q<n;q++){
        const angle=q*2.4+seed,r=Math.sqrt(q)*10;
        grove(x+r*Math.cos(angle),z+r*Math.sin(angle),seed*13+q,
          (d>360 ? 7.58:3.929)*(1+hash2(q,seed,89)));
      }
    }
  }

  mass.finish();
  planting.finish();
  b.finish();
  city.traverse(o=>{
    if(!o.isMesh)return;
    o.castShadow=o.receiveShadow=false;
    Object.assign(o.userData,{nxShadowSet:true,nxNoShadow:true,nxNoBake:true,nxNoCollide:true});
  });
  return city;
}

function shade(k){
  return pick([0xb6ad9f,0xa8826b,0xc6bbac,0x958573],k,84);
}
