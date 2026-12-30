/** The long view from Karaköy. All coordinates are in metres on the level bank.
 * The plots are compressed to the straight quay. The 180 m post office frontage,
 * terrace profiles and clock tower follow Galataport İstanbul, pp. 10–11, 18.
 * https://fs.galataport.com/cdn/uploads/000004173_galataport-stanbul.pdf
 */
import { shipyard, paint, sides } from '../src/library/ship_geometry.js';
import { scatter } from '../src/library/arch/geometry.js';

const halfPi = Math.PI/2;
const ashlar=0xd6c7af, trim=0xefe6d2, iron=0x404b51, slate=0x4e5963;
const lead=0x78868e, bronze=0xa17943, zinc=0xbfcacc, wood=0x876748;
const panes=[0x46606a,0x566971,0x43535a,0x69838c,0x807769];
const foliage=[0x506436,0x758148,0x536b47,0x778855,0x486044,0x869454];
const pick=(list,...seed)=>list[Math.floor(list.length*scatter(...seed))];
const rectangle=(x,z,w,d)=>[[x-w/2,z-d/2],[x+w/2,z-d/2],[x+w/2,z+d/2],[x-w/2,z+d/2]];
const ring=(x,z,r,n)=>Array.from({length:n},(_,i)=>{
  const a=4*halfPi*i/n;
  return [x+r*Math.cos(a),z+r*Math.sin(a)];
});

// Only the water and the approach from the west see these window courses.
function windows(b,x,z,w,d,y,h,n,m,casings=false){
  for(const west of [false,true]){
    const count=west?m:n, step=(west?d:w)/count;
    for(let i=0;i<count;i++){
      const u=(i+.5-count/2)*step;
      const a=west?x-w/2:x+u, c=west?z+u:z+d/2, width=step*(casings ? .53 : .62);
      const face=(colour,offset,size,tall)=>b.box(colour,a-(west?offset:0),y,c+(west?0:offset),
        west?.13:size,tall,west?size:.13);
      if(casings)face(trim,.06,width+.31,h+.37);
      face(pick(panes,x,z,y,i),casings ? .15 : .05,width,h);
      if(casings)face(iron,.23,.098,h);
    }
  }
}

// Curved four-sided slate roofs with a raised, glazed lantern and a zinc cap.
function lantern(b,x,z,w,d,h){
  const eave=13.16;
  b.box(iron,x,12.05,z,w-.7,2.3,d-.7);
  windows(b,x,z,w-.7,d-.7,12.04,1.55,11,9);
  b.loft(slate,Array.from({length:7},(_,i)=>{
    const a=halfPi*i/6;
    return [eave+h*Math.sin(a),rectangle(x,z,w-.35*w*(1-Math.cos(a)),d-.42*d*(1-Math.cos(a)))];
  }));
  const y=eave+h;
  b.box(iron,x,y+.42,z,w*.64,.89,d*.57);
  b.box(zinc,x,y+.91,z,w*.7,.2,d*.63);
  b.loft(lead,[[y+.98,rectangle(x,z,w*.69,d*.62)],[y+2.7,rectangle(x,z,.6,.6)]]);
  b.post(iron,x,y+3.33,z,.092,1.47);
  for(const s of sides){
    let last;
    for(let i=0;i<=6;i++){
      const a=halfPi*i/6;
      const next=[x+s*w*(.325+.175*Math.cos(a)),eave+h*Math.sin(a),z+d*(.29+.21*Math.cos(a))];
      if(last)b.pipe(zinc,last,next,.16);
      last=next;
    }
  }
}

function postOffice(b){
  const x=386, z=-23, w=180, d=32;
  b.box(ashlar,x,5.45,z,w,10.9,d);
  b.box(0xb9ae9a,x,.38,z,w+.25,.76,d+.27);
  for(const y of [5.13,10.14,10.87])b.box(trim,x,y,z,w+.66,.37,d+.75);
  for(const y of [2.71,7.77])windows(b,x,z,w,d,y,3.18,56,10,true);
  for(let i=0;i<=14;i++)b.box(trim,296+i*w/14,5.45,-6.72,.63,10.9,.55);
  // Lead valleys and the long glazed skylights between the two passenger halls.
  for(const s of sides){
    b.box(0x929f97,x,11.18,z+s*10.2,w-.9,.43,8.4,[-s*.088,0,0]);
    b.box(0x687b43,x,11.22,z+s*15.22,w-.8,.55,.87);
  }
  for(const [u,length] of [[312,28],[385,55],[458,31]]){
    b.box(0x78969f,u,11.45,z,length,1.2,12);
    for(let j=1;j<length;j+=2.7)b.box(iron,u-length/2+j,12.07,z,.17,.18,12.1);
  }
  for(const [u,width,depth,h] of [[341,28,22,5.85],[428,21,18,4.2]]){
    lantern(b,u,z,width,depth,h);
    b.box(ashlar,u,6.24,-6.43,10.4,12.48,1.5);
    b.box(trim,u,12.48,-6.39,10.75,.51,1.67);
    b.post(trim,u,11.74,-6.41,3.04,1.31,[halfPi,0,0]);
    b.post(ashlar,u,11.67,-6.32,2.56,1.35,[halfPi,0,0]);
    for(const s of sides)b.box(trim,u+s*4.71,6.35,-5.63,.64,12.7,.7);
    for(const y of [2.38,7.9]){
      b.box(iron,u,y,-5.64,5.88,4.76,.29);
      for(const s of sides)b.box(bronze,u+s*.98,y,-5.45,.19,4.76,.2);
    }
    b.box(trim,u,5.29,-5.52,8.93,.52,1.74);
  }
}

function parasol(b,x,y,z,c){
  b.box(wood,x,y+1.27,z,.1,2.54,.1);
  b.loft(c,[[y+2.4,ring(x,z,1.78,8)],[y+2.93,ring(x,z,.1,8)]]);
  b.box(wood,x,y+.7,z,1.22,.12,1.17);
  for(const s of sides)b.box(iron,x+s*.88,y+.39,z,.48,.78,.49);
}

function terrace(b,x,z,w,d,floors,frame,dining){
  for(let j=0;j<floors;j++){
    const y=4.86*j;
    const step=j===floors-1?3.2:0;
    const width=w-step, depth=d-step, face=z+d/2-step;
    b.box(paint.glass,x,y+2.39,z-step/2,width,4.78,depth);
    for(let k=0;k<=12;k++){
      const u=x+width*(k/12-.5);
      b.box(frame,u,y+2.33,face+.09,k%3 ? .13 : .37,4.65,.39);
      if(k<12)b.box(pick(panes,x,k,j),u+width/24,y+2.32,face+.04,width/12-.14,4.46,.1);
    }
    for(let k=0;k<=8;k++){
      const v=face-k*depth/8;
      b.box(frame,x-width/2,y+2.34,v,.42,4.68,k%2 ? .17 : .39);
      if(k<8)b.box(pick(panes,z,k,j),x-width/2-.06,y+2.32,v-depth/16,.15,4.46,depth/8-.21);
    }
    const reach=dining&&j===0?4.5:1;
    b.box(frame,x,y+4.53,z+(reach-step)/2,width+2,.66,depth+reach+1);
    if(j===0&&dining){
      b.box(0x74969b,x,5.37,face+4.86,w+1.84,1.06,.15);
      b.box(iron,x,5.9,face+4.86,w+1.9,.09,.18);
      for(let k=-3;k<=3;k++){
        const u=x+k*(w-4)/7;
        parasol(b,u,0,face+2.66,trim);
        if(k%3!==0)parasol(b,u,4.86,face+2.49,k%2?0xd1c2a5:0x848680);
      }
    }
  }
  const top=4.86*floors;
  b.box(0x8b9593,x,top+.06,z-1.6,w-1.92,.13,d-2.27);
  b.box(iron,x+w*.22,top+.89,z-3,8,1.78,5.45);
  for(let i=-1;i<=1;i++)b.box(zinc,x+w*.22+2.5*i,top+1.94,z-3,2.16,.36,4.95);
  b.box(0x61764b,x-w*.21,top+.5,z+d*.24,w*.37,.97,2.09);
}

// Recessed lobby, suspended gallery, escape stairs, reflecting roof and viewing deck.
// https://www.istanbulmodern.org/en/corporate/new-museum-building
function museum(b){
  const x=674, z=-30;
  b.box(paint.glass,x,2.44,z,59,4.88,30);
  b.box(0x6f8a93,x,7.15,z,70,4.8,34);
  b.box(zinc,x,5.01,z,71,.52,35);
  for(let j=-4;j<=4;j++)for(const side of sides){
    const u=x+j*10.5,v=z+15.7*side;
    b.box(iron,u,4.81,v,.47,9.62,.49);
    for(const s of sides)b.pipe(0x909fa0,[u,4.6,v],[u+2.15*s,9.6,v],.196);
  }
  for(let j=-10;j<=10;j++)b.box(iron,x+j*2.91,2.42,z+15.04,.19,4.84,.18);
  b.box(lead,x,9.55,z,94,.54,40);
  b.box(0xb8c8cd,x,13.02,z,94,6.8,40);
  for(const u of [-32,-17,14,31,40])b.box(0x6e858c,x+u,13,z+20.04,2.84,6.74,.15);
  for(let k=-9;k<=9;k++)b.box(zinc,x-47.08,13,z+2*k,.19,6.86,.29);
  for(let k=-12;k<=12;k++)b.box(iron,x+k*1.38,7.17,z+17.06,.18,4.16,.19);
  b.box(0x646b6b,x,5.13,z+18.82,35,.44,4.46);
  b.box(0x879c9c,x,5.85,z+20.98,35,1.2,.13);
  for(const v of [z-20.24,z+20.24]){
    const u=x+18;
    b.box(0x687678,u,8.16,v,7.25,16.32,.47);
    for(let i=0;i<4;i++){
      const y=i*4.12, s=i%2?1:-1;
      b.pipe(zinc,[u-3.41*s,y+.25,v+Math.sign(v-z)*.32],[u+3.41*s,y+4.12,v+Math.sign(v-z)*.32],.29);
      b.box(zinc,u,y+4.12,v,7.53,.32,1.55);
    }
  }
  b.box(0x7595a2,x,16.45,z,92.8,.11,38.7);
  b.box(0x71909c,x+14,17.66,z+1.5,10.1,2.52,10.8);
  b.box(zinc,x+14,19,z+1.5,20,.38,15.87);
  b.post(iron,x+17,21.92,z+5,.066,5.58);
}

function minaret(b,x,z,paired){
  const y=paired?48:36;
  b.box(ashlar,x,5.88,z,3.94,11.76,3.94);
  b.loft(trim,[[11.6,1.97],[14.7,1.29],[y,.93]].map(([h,r])=>[h,ring(x,z,r,16)]));
  for(const h of paired?[31.3,41]:[28.5]){
    b.loft(ashlar,[[h-2,ring(x,z,1.08,16)],[h,ring(x,z,2.12,16)]]);
    b.post(trim,x,h+.42,z,2.04,.84);
    b.post(lead,x,h+.88,z,2.12,.13);
  }
  b.post(ashlar,x,y,z,1.12,.52);
  b.loft(slate,[[y+.22,ring(x,z,1.34,16)],[y+9.8,ring(x,z,.12,16)]]);
  b.post(bronze,x,y+10.36,z,.145,1.22);
}

// Kılıç Ali Paşa has a five-bay portico and a pair of half-domes.
// The taller Nusretiye silhouette has two double-balconied minarets.
// https://www.archnet.org/sites/1999
// https://next.archnet.org/sites/3482
function mosque(b,x,z,nusretiye){
  const y=nusretiye?23:17, r=nusretiye?8.6:6.7;
  const w=nusretiye?20:27, d=nusretiye?21:29;
  b.box(ashlar,x,y/2,z,w,y,d);
  for(const h of [1.5,8.4,y-.35])b.box(trim,x,h,z,w+.68,.58,d+.76);
  for(const h of [4.86,11.45])windows(b,x,z,w,d,h,3.96,7,7,true);
  if(nusretiye){
    for(const s of sides){
      minaret(b,x+14*s,z-7,true);
      b.box(ashlar,x+s*13.8,6,z-13.4,9.2,12,9);
      windows(b,x+s*13.8,z-13.4,9.2,9,9.18,3.29,4,3);
      b.box(lead,x+s*13.8,12.24,z-13.4,10.15,.55,10);
      for(const t of sides){
        const u=x+s*9.42,v=z+t*9.96;
        b.post(trim,u,y-4,v,1.44,14);
        b.post(ashlar,u,y+3.08,v,1.75,1.32);
        b.loft(lead,[[y+3.74,ring(u,v,1.87,12)],[y+7.25,ring(u,v,.09,12)]]);
      }
      b.box(trim,x+s*12.7,4,z,5.54,8,21);
      for(let k=-2;k<=2;k++)b.ball(lead,x+s*12.7,8,z+k*4.15,2,1.51,2);
    }
  }else{
    minaret(b,x-14.1,z-12.6,false);
    for(const s of sides)b.ball(lead,x,y,z+s*7.7,7.26,4.65,6.86);
    b.box(ashlar,x,5.06,z-17.35,27,10.12,6);
    for(let i=-2;i<=2;i++)b.ball(lead,x+i*5.33,10.12,z-17.35,2.56,2.13,2.59);
    b.box(lead,x,7.21,z-21.78,32.8,.54,5.62);
    for(let i=-3;i<=3;i++)b.post(trim,x+5*i,3.48,z-23.5,.32,6.96);
    b.box(ashlar,x-36,5.34,z+4,23,10.68,18);
    b.ball(lead,x-38,10.54,z+4,8.01,6.86,8.01);
    for(let i=-2;i<=2;i++)b.ball(zinc,x-38+i*1.86,17.3-.23*i*i,z+4,.37,.51,.37);
  }
  b.post(ashlar,x,y+1.89,z,r+.38,3.78);
  b.post(trim,x,y+3.9,z,r+.68,.36);
  for(let i=0;i<20;i++){
    const a=4*halfPi*i/20;
    b.box(iron,x+(r+.38)*Math.sin(a),y+1.91,z+(r+.38)*Math.cos(a),.96,2.73,.19,[0,a,0]);
  }
  const h=nusretiye?10.5:6.63;
  b.ball(lead,x,y+4,z,r,h,r);
  b.post(bronze,x,y+h+4.86,z,.19,2.02);
}

function clockTower(b,x,z){
  for(const [i,w] of [6.2,5.12,4.5,3.4].entries()){
    const y=i*4.05;
    b.box(ashlar,x,y+2,z,w,4,w);
    b.box(trim,x,y+.175,z,w+.88,.35,w+.88);
    for(const s of sides){
      for(const t of sides)b.post(trim,x+s*w*.48,y+2,z+t*w*.48,.235,4);
      if(i<3){
        b.box(iron,x,y+2.06,z+s*w/2,w*.323,2.6,.21);
        b.box(iron,x+s*w/2,y+2.06,z,.21,2.6,w*.323);
      }else{
        b.post(lead,x,y+2.01,z+s*w/2,1.23,.26,[halfPi,0,0]);
        b.post(trim,x,y+2.01,z+s*(w/2+.15),1,.09,[halfPi,0,0]);
        const v=z+s*(w/2+.22);
        b.pipe(iron,[x,y+2.01,v],[x-.46*s,y+2.31,v],.075);
        b.pipe(iron,[x,y+2.01,v],[x+.67*s,y+2.42,v],.056);
      }
    }
  }
  b.ball(ashlar,x,16.11,z,1.8,1.48,1.8);
  b.post(iron,x,21.21,z,.097,8.55);
}

// Fill the uphill edge in irregular blocks, leaving the park open behind the museum.
function kemankes(b){
  const plaster=[0xcfa47e,0xcca686,0xd3d0c0,0xbda891,0xe0c9ad,0xa8b7b2,0xd9c3a1];
  for(const [start,end,z] of [[295,470,-62],[294,461,-99],[296,501,-137]]){
    let x=start;
    while(x+13<end){
      const w=Math.min(end-x,12+11*scatter(x,z)), d=16+6*scatter(z,x);
      const levels=4+Math.floor(scatter(x,3)*4), y=3.49*levels, u=x+w/2;
      b.box(pick(plaster,x,z),u,y/2,z,w-.21,y,d);
      for(let i=0;i<levels;i++)windows(b,u,z,w-.21,d,i*3.49+1.83,2.06,Math.floor(w/3),5);
      b.box(trim,u,y,z,w+.34,.48,d+.62);
      if(scatter(x,1)<.7){
        b.loft(pick([0x935846,0xb36a48,0xa76c58,0x765e52],x,z),
          [[y+.23,rectangle(u,z,w+.28,d+.6)],[y+3.3,rectangle(u,z,w*.53,.42)]]);
        b.box(ashlar,u+w*.22,y+2.6,z-2.64,1.3,3.25,1.06);
      }else{
        b.box(0x878884,u,y+.32,z,w-.38,.2,d-.23);
        b.box(0xb3aca1,u+w*.21,y+1.63,z-2,4.74,2.8,5.13);
      }
      x+=w+(scatter(x,4)<.21?5:1.04);
    }
  }
}

function promenade(b){
  b.box(0xc7bdab,525,.029,1.25,469.9,.058,16.15);
  for(const v of [1.53,5.26,8.83])b.box(0x9f907e,525,.073,v,469.9,.036,.17);
  for(let i=0;i<47;i++){
    const x=295+10*i;
    b.box(0xaaa08e,x,.067,1.25,.09,.019,16.15);
    b.box(iron,x,.36,8.48,.84,.62,.61);
    if(i%2===0){
      b.box(iron,x,2.44,1.82,.16,4.81,.16);
      b.box(iron,x,4.81,2.09,.29,.23,.76);
      b.box(trim,x,4.67,2.25,.24,.14,.44);
    }
  }
  for(let i=0;i<8;i++)parasol(b,309+21*i,.06,-2.86,0xddd5c4);
}

function park(K,root){
  const g=K.anchor(root,'Tophane Parkı'), b=shipyard(K,g);
  function tree(x,z,h){
    const r=h*.275;
    b.box(wood,x,.29*h,z,r*.22,.58*h,r*.23);
    b.ball(pick(foliage,x,z),x,h*.7,z,r,.33*h,.94*r);
    for(const s of sides)b.ball(pick(foliage,x+s,z),x+s*r*.54,h*(.53+.18*scatter(x,z,s)),
      z+s*r*.3,.7*r,.21*h,.71*r);
  }
  for(const [x,z,w,d] of [[641,-68,43,25],[694,-68,48,25],[647,-115,55,52],
    [690,-114,20,54],[501,-120,19,55],[547,-90,53,9],[598,-117,15,55]]){
    b.box(0x95a264,x,.05,z,w,.1,d);
    for(let j=0;j<Math.ceil(w*d/82);j++){
      const u=x+(w-5)*(scatter(x,j,0)-.5),v=z+(d-5)*(scatter(x,j,1)-.5);
      tree(u,v,6+9.1*scatter(u,v));
    }
  }
  for(let i=0;i<31;i++){
    const x=298+i*14.97;
    b.box(ashlar,x,.41,.08,4.16,.78,1.98);
    b.box(0x697d42,x,.95,.08,3.91,.48,1.78);
    if(i%3!==2)tree(x,.08,4.68+scatter(x)*2.81);
  }
  b.finish();
  const crowns=g.children.find(o=>o.name.endsWith('.dome'));
  crowns.geometry=new K.T.DodecahedronGeometry(1);
  crowns.material=K.mat('#ffffff',.95);
}

export function tophane(K,bank){
  const root=K.anchor(bank,'Tophane');
  const b=shipyard(K,root);
  postOffice(b);
  kemankes(b);
  promenade(b);
  for(const [x,w,frame] of [[502,38,0xcfc5b0],[549,39,0xe4e0d1],[595,37,0xb5a38c]]){
    terrace(b,x,-21,w,25,3,frame,true);
    terrace(b,x,-59,w-4,29,4,frame,false);
  }
  museum(b);
  mosque(b,562,-121,false);
  mosque(b,735,-121,true);
  clockTower(b,742,-61);
  b.finish();
  park(K,root);
  K.applyShadowDefaults(root);
  return root;
}
