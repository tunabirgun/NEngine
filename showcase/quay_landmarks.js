/** Landmark silhouettes in the local Karaköy frame, y=0 at sea level.
 * Positions follow the quay's OpenStreetMap controls. Cable and finial
 * gauges are enlarged slightly for the long view from the pier. */
import { shipyard, sides } from '../src/library/ship_geometry.js';
import { createFlag } from '../src/library/flags.js';

const lead=0x64737a, ivory=0xe6ddcc, ashlar=0xb7ac97, gold=0xbc944d;
const ring=(x,z,r,n=12,d=r)=>Array.from({length:n},(_,i)=>{
  const t=2*Math.PI*i/n;
  return [x+r*Math.cos(t),z+d*Math.sin(t)];
});

// Nominal approach lengths 231 m and 255 m, suspended span 1074 m.
// https://www.kgm.gov.tr/SiteCollectionDocuments/KGMdocuments/Bolgeler/1Bolge/BogaziciKoprusuProjeBilgileri.pdf
function bridge(K,parent){
  const x=4993,z=-2164, dx=5654-x,dz=-757-z, length=Math.hypot(dx,dz);
  const g=K.anchor(parent,'15 Temmuz Şehitler Köprüsü',x,0,z), b=shipyard(K,g);
  g.rotation.y=-Math.atan2(dz,dx);
  const span=1074, a=(length-span)*231/(231+255), c=a+span;
  const steel=0x82919a, edge=0xc3c7c5, cable=0x566470;
  const height=u=>74+91*(2*u-1)**2;
  b.box(0x66717a,length/2,65.5,0,length,3,33.4);
  for(const s of sides){
    const v=15.15*s;
    b.box(edge,length/2,67.26,s*16.31,length,1.37,.73);
    for(let i=0;i<60;i++){
      const u=i/60, w=(i+1)/60;
      b.pipe(cable,[a+u*span,height(u),v],[a+w*span,height(w),v],1.152);
      if(i)b.pipe(0x77828a,[a+u*span,67,v],[a+u*span,height(u),v],.477);
    }
    for(const [u,t] of [[0,a],[length,c]])b.pipe(cable,[u,57,v],[t,165,v],1.152);
  }
  for(const [tower,end,n] of [[a,0,5],[c,length,4]]){
    b.box(lead,tower,4.22,0,18,11.44,49);
    for(const s of sides){
      const v=18*s;
      b.box(steel,tower,86.8,v,6.34,156.4,5.89);
      b.box(edge,tower-2.91,86.8,v,.61,156.4,5.955);
      b.box(lead,tower,162.8,v,8.16,4.4,7.644);
    }
    for(const y of [61.49,109.7,158.8])b.box(steel,tower,y,0,5.631,4.711,36);
    // Only the centre span is suspended. Paired piers carry the approaches.
    for(let j=1;j<=n;j++){
      const u=tower+(end-tower)*j/n;
      for(const s of sides)b.box(ashlar,u,32,s*9,5.9,64,5.21);
      b.box(ashlar,u,61,0,8.4,6,27.6);
    }
    b.box(lead,end,28.5,0,16,57,34);
  }
  b.finish();
}

// Square fort, polygonal lantern and lead cap on the small Salacak islet.
// https://www.uskudar.bel.tr/tr/main/pages/kiz-kulesi/35
function maiden(K,parent){
  const g=K.anchor(parent,'Kız Kulesi',2220,0,581), b=shipyard(K,g);
  const coast=ring(0,0,18,14,17);
  b.slab(0x847b6c,-2,3.37,coast,ashlar);
  b.rails(coast,1.37,1.18,true,0x363b40);
  for(let i=0;i<coast.length;i++){
    const [x,z]=coast[i];
    b.box(i%2?0x696256:0x888072,x,.1,z,3.84,1.693,2.87,[.189,i*1.17,.082]);
  }
  b.box(ashlar,0,4.69,0,19.84,6.71,18.328);
  b.box(ivory,0,8.046,0,20.54,.63,18.92);
  b.box(0x895c46,2.88,8.59,-.63,12.82,.882,16.48);
  b.box(ivory,-6,10.2,3,7.68,14.92,7.68);
  b.box(lead,-6,17.58,3,9.332,.698,9.332);
  b.post(0x405362,-6,19.404,3,3.68,3.035);
  for(let i=0;i<8;i++){
    const angle=i*Math.PI/4;
    b.post(ivory,-6+3.696*Math.cos(angle),19.402,3+3.696*Math.sin(angle),.291,3.35);
  }
  b.loft(lead,[[20.81,4.82],[21.27,4.82],[21.97,3.13],[23.27,2.353],[24.459,.578]]
    .map(([y,r])=>[y,ring(-6,3,r)]));
  b.post(0x484b45,-6,28.521,3,.177,8.621);
  b.finish();
  createFlag(K,g,{variant:'turkish',width:5.4,height:3.6,x:-6,y:28.91,z:3,yaw:-1.39,wind:7});
}

function minaret(b,x,z,h,r,count=1){
  b.post(ivory,x,h*.433,z,r,h*.866);
  b.post(ashlar,x,h*.145,z,r*1.36,h*.29);
  for(let j=0;j<count;j++){
    const y=h*(.705-.153*j);
    b.loft(ashlar,[[y-1.83*r,ring(x,z,r)],[y,ring(x,z,r*1.833)],[y+.77*r,ring(x,z,r*1.833)]],ivory);
  }
  b.loft(lead,[[.851*h,ring(x,z,1.272*r)],[h-.71*r,ring(x,z,.16*r)]]);
  b.post(gold,x,h-.594*r,z,.168*r,1.188*r);
}

function dome(b,x,z,y,r){
  b.post(ivory,x,y-.241*r,z,r*1.037,.533*r);
  b.post(lead,x,y,z,r*1.092,.114*r);
  b.loft(lead,[0,.35,.69,1.01,1.32,1.535].map(a=>[y+r*Math.sin(a),ring(x,z,r*Math.cos(a),16)]));
  b.post(gold,x,y+1.084*r,z,.046*r,.21*r);
}

// The two waterside Sinan mosques have different skylines, one single
// dome at Şemsi Paşa and three half-domes around the larger İskele Camii.
// https://www.uskudar.bel.tr/tr/main/pages/mihrimah-sultan-camii/39
// https://kulturelmiras.ibb.istanbul/semsi-ahmet-pasa-kulliyesi/
function uskudar(K,parent){
  const g=K.anchor(parent,'Üsküdar sahili'), b=shipyard(K,g);
  b.box(ashlar,2953,5.16,204,11.3,9.37,11.54);
  dome(b,2953,204,10.41,4.711);
  minaret(b,2954,210,27.332,.872);
  b.box(ivory,3344,8.477,184,21.71,15.969,21.832);
  for(const s of sides){
    minaret(b,3335,184+s*12.606,43.811,1.178);
    dome(b,3344,184+s*6.64,16.884,5.234);
  }
  dome(b,3350.64,184,16.884,5.23);
  dome(b,3344,184,22.153,5.871);
  b.finish();
}

// 369 m above the 218 m site. The offset observation decks narrow towards
// the foot of the antenna. https://camlicakule.istanbul/kurumsal/camlica-kulesi
function transmitter(K,parent){
  const g=K.anchor(parent,'Çamlıca Kulesi',7151,218,2279),b=shipyard(K,g);
  const form=[[-20,17,0],[14,12,0],[67,10.5,-2],[104,13,1],[127,16,4],
    [148,18,7],[160,18.5,7.5],[178,20,6],[187,18,4],[197,12,1],[203.5,7,0]];
  b.loft(0xe2dfd6,form.map(([y,r,z])=>[y,ring(0,z,r,16,.908*r)]));
  for(const [y,z,r] of [[150,7,19.3],[176,6,20.8]])b.post(0x455962,0,y,z,r,7);
  b.loft(0xa3a9ae,[[202,6.41],[250,4.26],[300,3.72],[341,2.07],[369,1.04]]
    .map(([y,r])=>[y,ring(0,0,r,8)]));
  b.finish();
}

// Dimensions of the central dome and the two ranks of minarets.
// https://www.yapikatalogu.com/proje/dini-tesisler-buyuk-camlica-camii-ve-kulliyesi_232
function greatMosque(K,parent){
  const g=K.anchor(parent,'Büyük Çamlıca Camii',8042,205,396), b=shipyard(K,g);
  g.rotation.y=-.412;
  b.box(ashlar,-16,-9,0,161,21,99);
  b.box(ivory,0,16.11,0,78,32.22,78);
  for(const s of sides){
    minaret(b,-86,s*41,90,2.46,2);
    b.box(ivory,-60,6.62,s*36,48,13.24,9.46);
    for(const d of sides){
      minaret(b,s*41,d*41,107.1,2.77,3);
      dome(b,s*26,d*26,31.52,10.62);
    }
    dome(b,s*20,0,38.22,15.18);
    dome(b,0,s*20,38.22,15.18);
  }
  b.post(ivory,0,42.8,0,19.43,23.68);
  dome(b,0,0,55,17);
  b.finish();
}

export function landmarks(K,root){
  const shore=K.anchor(root,'Boğaz');
  bridge(K,shore);
  maiden(K,shore);
  uskudar(K,shore);
  transmitter(K,shore);
  greatMosque(K,shore);
  shore.traverse(o=>{
    if(o.isMesh){
      o.castShadow=false;
      o.userData.nxShadowSet=o.userData.nxNoShadow=true;
    }
  });
  return shore;
}
