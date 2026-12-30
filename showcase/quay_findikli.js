/** Fındıklı, from the art school to the foot of the Cihangir slope.
 * Generalised footprints © OpenStreetMap contributors, ODbL 1.0. See quay_relief.
 * Bay profiles, office spandrels and fins are interpretations of Susam Sokak,
 * Coşkun Sokak and Meclis-i Mebusan Caddesi. Floor counts fill gaps in the map. */
import { scatter } from '../src/library/arch/geometry.js';
import { europeanProfiles,findikli } from './quay_relief.js';

export const depths=[0,70,140,230,340,490,650,840,1100,1390,1800];
// Match the steep terraces across the first seam. Keep the quay return
// at Fındıklı steep without folding the inland triangle strip over itself.
export const contours=europeanProfiles.map(([x,z,...h],i)=>{
  if(!i)return [x,z,1.4,2,2,2,29,69,66,64,81,43,24];
  return [x===1122?1140:x,z,...h];
});
const mix=(a,b,t)=>a+(b-a)*t;
function grade(x,z){
  const i=Math.max(1,contours.findIndex(a=>a[0]>=x));
  const a=contours[i-1],b=contours[i],t=Math.max(0,(x-a[0])/(b[0]-a[0]));
  const d=Math.max(0,mix(a[1],b[1],t)-z);
  const j=Math.max(1,depths.findIndex(v=>v>=d));
  const v=(d-depths[j-1])/(depths[j]-depths[j-1]);
  // Same triangle diagonal as the terrain mesh.
  return t>v? a[j+1]*(1-t)+b[j+1]*(t-v)+b[j+2]*v :
    a[j+1]*(1-v)+a[j+2]*(v-t)+b[j+2]*t;
}

const render=[0xcec3ae,0xb7b5a7,0xe1cfae,0xada69a,0xb18d76,0xd9d1c5,
  0xdac5b4,0xcc9b85,0xa8aba3,0xbfb3a5,0xddd7c2,0xd7c7b8,0x9c8779];
const tile=[0xa55c40,0x995a45,0x764e41,0x86685c,0x934e39];
const glass=[0x4f5962,0x64716f,0x3d4b52,0x6a665e,0x475257];
const pine=[0x485939,0x657743,0x53673d,0x435b40,0x364e32];
function mosque(b,x,y,z,r,twin){
  const h=y+r*1.18;
  b.post(0xb3ab9a,x,h,z,r,.36*r);
  b.ball(0x65747b,x,h+.1*r,z,r*.936,.825*r,r*.936);
  for(const side of twin?[-1,1]:[1]){
    const u=x+side*r*.84,v=z-.74*r,top=h+r*1.6;
    b.post(0xc6b9a5,u,(top+y)*.5,v,.88,top-y);
    b.post(0xd3c7b3,u,top-3,v,1.57,.923);
    b.loft(0x566970,[[top,1.02],[top+6.2,.084]].map(([level,w])=>[level,
      Array.from({length:10},(_,i)=>[u+w*Math.cos(i*.62832),v+w*Math.sin(i*.62832)])]));
  }
}

export function findikliStreets(b){
  const lots=[];
  for(const [i,[x,z,w,d,rotation,levels,kind]] of findikli.entries()){
    const a=rotation/100,c=Math.cos(a),s=Math.sin(a);
    const place=(u,v)=>[x+c*u-s*v,z+s*u+c*v];
    const piece=(tone,u,h,v,width,height,depth)=>{
      const [px,pz]=place(u,v);
      b.box(tone,px,h,pz,width,height,depth,[0,-a,0]);
    };
    const rect=(u,v)=>[place(-u,-v),place(u,-v),place(u,v),place(-u,v)];
    const pads=rect(w*.5,d*.5).map(p=>grade(...p)),low=Math.min(...pads)-2;
    const y=Math.max(grade(x,z),Math.max(...pads)-3.16);
    const rnd=k=>scatter(i,k,71),school=kind===2,worship=kind===1;
    const storeys=levels||(school?4:Math.floor(3+4.73*rnd(2)));
    const pitch=school?3.96:2.94+.36*rnd(3);
    const roof=y+(worship?Math.min(w,d)*.53:storeys*pitch+.4);
    const office=!school&&!worship&&z>-295&&w>13&&rnd(6)>.43;
    const wall=school||worship?0xd8c9ae:office&&rnd(7)>.62?0x555555:render[Math.floor(rnd(131)*render.length)];
    const pane=glass[Math.floor(rnd(57)*glass.length)];
    piece(wall,0,(low+roof)/2,0,w,roof-low,d);
    piece(0xb0a18f,0,roof+.17,0,w+.43,.34,d+.43);
    lots.push([x,z,w/2,d/2,c,s]);
    if(worship){
      mosque(b,x,y,z,Math.min(w,d)*.455,x===1072);
      continue;
    }
    const bay=!office&&!school&&w>8&&rnd(87)>.55;
    for(const face of [-1,1]){
      const side=face===-1,span=side?d:w,edge=(side?w:d)*.5;
      const along=(tone,u,h,out,width,height,thickness)=>side
        ?piece(tone,-edge-out,h,u,thickness,height,width)
        :piece(tone,u,h,edge+out,width,height,thickness);
      const n=Math.max(2,Math.floor(span/(school?3.68:2.84+.64*rnd(9))));
      const step=span/n;
      if(bay)along(wall,0,roof-(storeys-1)*pitch/2,.427,step*.96,(storeys-1)*pitch,.88);
      for(let k=0;k<storeys;k++){
        const h=roof-(k+.52)*pitch;
        if(office){
          along(pane,0,h,.057,span-.82,1.94,.19);
          along(0x935939,0,h-1.09,.11,span-.65,.18,.23);
        }else{
          for(let l=0;l<n;l++){
            const u=(l+.5)*step-span*.5;
            const front=bay&&Math.abs(u)<step*.49?.885:.045;
            along(scatter(i,k,l)<.17?0x9a9488:pane,u,h,front,
              step*(school?.46:bay?.63:.57),pitch*(school?.65:.53),.13);
          }
          if(k&&rnd(23)>.64)along(0x978e7f,-span*.22,h-.92,.26,span*.37,.39,.76);
        }
      }
      if(office||school)for(let l=1;l<n;l++)
        along(school?0xe4d6be:0xb7afa0,l*step-span/2,(y+roof)*.5,.24,.34,roof-y,.49);
    }
    if(!office&&rnd(82)>.31){
      const ridge=w>d?rect(w*.29,.12):rect(.12,d*.27);
      b.loft(tile[Math.floor(rnd(88)*5)],[[roof+.32,rect(w*.5+.24,d*.5+.24)],[roof+1.66+1.15*rnd(22),ridge]]);
    }else if(w>6&&d>6)piece(0x918f86,-.153*w,roof+1.28,.18*d,3.78,2.02,3.86);
  }
  // Small groves fill the unbuilt, sloping parcels between streets.
  for(let i=0;i<1080;i++){
    const x=763+685*scatter(i,251),j=contours.findIndex(a=>a[0]>=x);
    const z=Math.min(contours[j][1],contours[j-1][1])-6-542*scatter(i,474);
    if(lots.some(([u,v,w,d,c,s])=>Math.abs((x-u)*c+(z-v)*s)<w+2.66&&Math.abs((z-v)*c-(x-u)*s)<d+2.66))continue;
    const y=grade(x,z),slim=scatter(i,82)>.77,r=slim?1.68:2.83+scatter(i,5)*2.76;
    b.post(0x554c40,x,y+1.13,z,.29,4.76);
    b.ball(pine[i%5],x,y+(slim?6.5:4),z,r,slim?6.27:r*.93,r*.84);
  }
}
