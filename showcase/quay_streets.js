/** Back streets visible from the western end of the waterfront, metres in
 * the bank frame. Mapped outlines follow the bend of Kemankeş Caddesi into
 * the straightened quay. Floor counts, colours, fittings and road widths are
 * estimates. Historic and infill heights follow the local four-to-six and
 * six-to-eight storey ranges in the Karaköy Palas appraisal, p. 24.
 * https://www.halkgyo.com.tr/content/dam/halkgyo/yatirimci-iliskileri/gayrimenkul-degerleme-raporlari/2016/istanbulKarakoyBinasiAralik2016.pdf#page=24
 */
import { emit, loft, profileX, scatter, slab, turned } from '../src/library/arch/geometry.js';
import { shipyard } from '../src/library/ship_geometry.js';
import { ROAD_TRANSPORT } from '../src/library/road_transport.js';
import { createSheetAtlas } from '../src/library/streetscape/atlas.js';
import { rectPath, shade } from '../src/library/streetscape/raster.js';

// Map data © OpenStreetMap contributors. The adapted footprints, works
// boundary and street lines are available under the Open Database License.
// https://www.openstreetmap.org/copyright
// https://opendatacommons.org/licenses/odbl/1-0/
// Local XZ pairs rounded to decimetres. Party walls share their endpoints.
const plots = [
  [[249.6,-53.1],[238.6,-53.5],[238.3,-46.9],[249.3,-46.9]],
  [[270.6,-57.7],[249.8,-57.7],[249.3,-46.9],[271,-46.9]],
  [[229.7,-49],[230,-60.2],[218.6,-60.4],[218.3,-49.3]],
  [[270.4,-65.1],[271,-46.9],[286.4,-46.9],[285.8,-63.4],[285.4,-65.6]],
  [[210.1,-49.5],[210.6,-64.6],[200.9,-64.3],[200.6,-50]],
  [[71.1,-70.3],[60.4,-67.7],[61.3,-63.9],[55.2,-62.7],[56.5,-56.5],[57.5,-53],[52.7,-51.7],[52.4,-46.9],[77,-46.9]],
  [[210.1,-49.5],[218.3,-49.3],[218.6,-64.6],[210.6,-64.6]],
  [[11.7,-66.4],[11.3,-64.5],[10.5,-62.6],[7.3,-61.4],[7.9,-59.1],[6.5,-57.4],[4.9,-56.6],[6.1,-52.2],[11,-46.9],[19.4,-46.9],[49.1,-50.6],[45.2,-71.2]], // Yeraltı Camii
  [[249.6,-53.1],[249.8,-57.7],[250.4,-62.8],[253,-63.4],[253.5,-66.7],[239.1,-67],[238.6,-53.5]],
  [[174.2,-69.3],[174.3,-55.1],[188.3,-55.2],[188.2,-69.3]],
  [[188.3,-55.2],[200.7,-55.2],[200.9,-68.6],[188.2,-69.3]], // TMMOB Mimarlar Odası Büyükkent Şubesi
  [[253.5,-66.7],[253.7,-73.8],[239.3,-74.3],[239.1,-67]],
  [[216.2,-70.3],[223,-70.1],[223.3,-67.4],[230.8,-65.3],[232.5,-80.1],[216.6,-80.8]],
  [[48.2,-98.5],[36.3,-95.7],[37.8,-86.2],[41.6,-70.7],[45.2,-71.2],[48.3,-54.9],[56.5,-56.5]],
  [[174.2,-69.3],[188.2,-69.3],[188.3,-81.4],[174.1,-82]],
  [[281,-96.9],[267.1,-97],[270.4,-65.1],[285.4,-65.6],[284.9,-71.8]],
  [[257.4,-96.1],[259.5,-67.2],[270.4,-65.1],[267.1,-97]],
  [[252.4,-97.6],[253.8,-75.6],[253.5,-66.7],[259.5,-67.2],[257.4,-96.1],[257.1,-97.8]],
  [[19.6,-95.6],[22.8,-77.1],[20.4,-76.8],[21.3,-67.9],[38.9,-70.4],[36.1,-85.7],[37.8,-86.2],[35.8,-98.1]],
  [[54.4,-72],[69.4,-75.2],[66.7,-85.1],[70.1,-86.4],[67.9,-94.7],[49.8,-90.9]], // Kemankeş Karamustafa Paşa Camii
  [[217,-88.3],[216.6,-80.8],[232.5,-80.1],[232.8,-87.7]],
  [[240.8,-82.2],[246.7,-82],[247.1,-93.5],[241.2,-93.7]],
  [[182.8,-81.7],[188.3,-81.4],[202.1,-81.1],[202.6,-98.4],[183.3,-99]],
  [[281.1,-101.6],[281,-96.9],[284.9,-71.8],[289.5,-74],[289.5,-99.8]],
  [[247,-99.6],[247.1,-93.5],[246.7,-82],[246.9,-76.4],[253.8,-75.6],[252.4,-97.6],[251.9,-99.6]],
  [[216.6,-80.8],[217.4,-97.9],[202.6,-98.4],[202.1,-81.1]],
  [[174.5,-99.3],[174.1,-82],[182.8,-81.7],[183.3,-99]],
  [[217,-88.3],[232.8,-87.7],[233.3,-99.4],[217.5,-99.3]],
  [[241.2,-93.7],[247.1,-93.5],[247,-99.6],[246.6,-102.1],[241.3,-102.1]],
  [[107.1,-95.8],[108.7,-100],[101.7,-102.5],[99.3,-96]],
  [[105.3,-106.1],[109.6,-104.8],[109.1,-96.5],[116.2,-96.4],[112.2,-111.1],[106,-110.8]],
  [[85.3,-100.6],[91.8,-100.2],[100.8,-104.1],[99.7,-109.6],[87.9,-110.1]],
  [[160.2,-100.9],[157.8,-110.1],[152.4,-110.1],[152.7,-100.7]],
  [[76.3,-102.1],[83.5,-100.7],[86,-110.8],[78.9,-112.7]],
  [[147.3,-102.2],[146.4,-108.4],[143.8,-108.1],[142.4,-118.5],[138.1,-118],[140.2,-101.3]],
  [[134.1,-99.9],[139.7,-101.3],[135,-119.4],[129.4,-117.9]],
  [[115.4,-117.4],[110,-115.8],[110.3,-112.5],[112.9,-112.2],[117.7,-95.8],[130,-97.2],[124.7,-119.4]],
  [[224.2,-107.9],[223.8,-115.3],[217.8,-115.8],[217.6,-108.1]],
  [[88.9,-110.7],[100.2,-110.3],[99.7,-114.5],[89.1,-114.4]],
  [[241.3,-120],[242.5,-108.9],[254.7,-108],[252.5,-119.9]],
  [[267.9,-107.9],[267.8,-121.4],[252.3,-121.6],[254.7,-108]],
  [[191.1,-125.3],[179.6,-126.1],[178.8,-107.3],[191.2,-107.7]],
  [[202.5,-123.1],[202.7,-107.6],[217.6,-108.1],[217.8,-115.8],[217.6,-123.6]],
  [[202.4,-124.6],[191.1,-125.3],[191.2,-107.7],[202.7,-107.6]],
  [[267.9,-107.9],[277.6,-107.9],[279.4,-125.7],[267.9,-125.7]],
  [[224.2,-107.9],[238.6,-108.7],[235.1,-130.3],[217.6,-129.6],[217.8,-115.8],[223.8,-115.3]],
  [[286.8,-108.2],[286.6,-128.2],[282.3,-128.8],[279.4,-125.7],[277.6,-107.9]],
  [[88.6,-116.1],[101.1,-115],[100.4,-126.6],[88.5,-125.6]],
  [[112.3,-119.6],[111,-125],[104.8,-123.4],[105.4,-117.6]],
  [[147.8,-128.9],[147.8,-114.1],[159.7,-114],[159.9,-128.8]],
  [[241.3,-120],[252.5,-119.9],[251.1,-130.6],[240.5,-130.3]],
  [[113.5,-120.6],[122.5,-123.9],[121.1,-128.1],[115.9,-126.2],[115.8,-125.1],[112.2,-123.8]],
  [[209.6,-129.4],[209.5,-123.4],[217.6,-123.6],[217.6,-129.6]],
  [[251.1,-138.2],[239.4,-137.9],[240.5,-130.3],[251.1,-130.6]],
  [[256.4,-130.6],[270.2,-130.5],[270.2,-138.1],[256.4,-138.2]],
  [[278.1,-130.5],[278.1,-138.1],[270.2,-138.1],[270.2,-130.5]],
  [[251.1,-138.2],[251.1,-130.6],[256.4,-130.6],[256.4,-138.2]],
  [[196.2,-130.2],[203.5,-130],[203.3,-133],[217.3,-134.1],[215.7,-155.9],[195.3,-154.6]],
  [[195.3,-154.6],[183.4,-153.8],[184,-130],[196.2,-130.2]],
  [[147.4,-153.7],[140.1,-152.8],[142.6,-133],[149.2,-133.7]],
  [[230.3,-135.3],[227.7,-157],[215.7,-155.9],[217.3,-134.1]],
  [[230.3,-135.3],[235.6,-135.9],[234.7,-142.1],[233,-157.6],[227.7,-157]],
  [[149.6,-155.4],[149.9,-135.8],[159.6,-136.3],[159.2,-155.6]],
  [[256.8,-151],[257.7,-143.1],[266.6,-143.4],[265.9,-151.6]],
  [[266.6,-143.4],[278.1,-144.2],[278.8,-148.6],[280.6,-148.9],[280.3,-152.5],[275,-152.3],[265.9,-151.6]],
  [[234.7,-142.1],[239.6,-142.6],[237.9,-158.1],[233,-157.6]],
  [[250.1,-142.8],[247.8,-159.2],[237.9,-158.1],[239.6,-142.6]],
  [[250.1,-142.8],[257.7,-143.1],[256.8,-151],[255.4,-160.1],[247.8,-159.2]],
  [[256.8,-151],[275,-152.3],[273.3,-162.9],[255.4,-160.1]],
  [[273.8,-159.6],[282.8,-161.5],[281,-169.9],[272.3,-168]],
  [[231.9,-165.5],[228.5,-182.6],[223.5,-182.6],[225.1,-165.3]],
  [[238,-166.7],[234.5,-183.8],[228.5,-182.6],[231.9,-165.5]],
  [[249.6,-169.1],[246.7,-184.1],[240.4,-183.1],[243.4,-167.9]],
  [[256.6,-170.6],[254.5,-185.4],[246.7,-184.1],[249.6,-169.1]],
  [[243.4,-167.9],[240,-184.8],[234.5,-183.8],[238,-166.7]],
  [[263.5,-172.4],[262.2,-185.8],[254.5,-185.4],[256.4,-171.8]],
  [[273,-174.3],[271.8,-185.8],[266.8,-185.5],[268.2,-173.6]],
  [[268.2,-173.6],[266.8,-185.5],[262.3,-185.1],[263.4,-172.9]],
  [[273,-175.4],[283.1,-176.5],[281.9,-188.2],[271.6,-187.2]],
  [[286.9,-179.5],[289.5,-181.5],[289.5,-189.8],[285.3,-188.2]],
  [[223.5,-182.6],[228.5,-182.6],[240,-184.8],[239.3,-190.6],[224,-187.8]],
  [[254.5,-185.4],[253,-192.3],[239.3,-190.6],[240,-184.8],[240.4,-183.1]],
  [[262.2,-185.8],[260.9,-193.4],[253,-192.3],[254.5,-185.4]],
  [[268.1,-187.1],[266.3,-196.3],[260.6,-195.2],[262.2,-185.8]],
  [[285.3,-188.2],[289.5,-189.8],[289.5,-202.4],[283.8,-202.3]],
  [[258.9,-201.2],[272.4,-203.9],[272.1,-208],[259.2,-208]],
];

const works = [[86.9,-46.1],[81.9,-89.7],[160.8,-95.1],[161.2,-45.2],[131.2,-46.3]];
const roads = [
  // Maliye Caddesi and Mumhane Caddesi
  [9.2, [166.4,-45.1],[167,-100.1],[168.6,-157.8],[169.5,-205]],
  [5.8, [74.8,-97.1],[97.8,-94.1],[134,-95.6],[169.1,-100.1],[172,-100.3],[238.6,-105.2],[241.7,-105],[280.5,-103.1],[286,-103.4]],
  // Gümrük Sokağı, Galata Şarap İskelesi Sokağı and Çelebiler Sokağı
  [4.5, [83.8,-46.2],[74.8,-97.1],[68.1,-112.3],[43.5,-133.5],[21.8,-151.4]],
  [4.7, [233.5,-46.3],[238.6,-105.2],[237.4,-133.6]],
  [3.2, [170.6,-128.3],[204.3,-125.1],[204.6,-130.7],[237.4,-133.6]],
  // Necatibey Caddesi
  [6.6, [-38.1,-172.8],[37.2,-162.9],[82.2,-156.3],[104.5,-154.8],[171,-158.2],[233.8,-163.9],[286.3,-173.2]],
];

const stucco = ['#CDC7BC','#DBB692','#C6BBA5','#D8CEBB','#AF9887','#C6C8BF','#B9AB98','#DDD7CA'];
const granite = '#A59A89', sill = '#E6DAC4', iron = '#414846';
const panes = ['#344449','#45545A','#55676A','#51514C','#6C726F','#6A7778','#3D494E'];
const fabric = ['#954637','#34594E','#37556B','#BC9054'];
const pick = (list, value) => list[Math.floor(value*list.length)];
const sides = [-1,1];
const ground = z => .095 + .018*(-z-45);

function inside(x,z,plan) {
  let hit=false;
  for (let j=0,k=plan.length-1;j<plan.length;k=j++) {
    const [a,b]=plan[j], [c,d]=plan[k];
    if ((b>z)!==(d>z) && x<(c-a)*(z-b)/(d-b)+a) hit=!hit;
  }
  return hit;
}

// Glazing and the thin sections of frames share a mipmapped street atlas.
// Deep sills, balconies, cornices and rainwater pipes project from the wall.
function elevation(a,root,from,to,base,floors,pitch,colour,modern,seed) {
  const dx=to[0]-from[0], dz=to[1]-from[1], width=Math.hypot(dx,dz);
  const x=(from[0]+to[0])/2, z=(from[1]+to[1])/2;
  if (width<2.63 || x>288 || (dz<0 && dx<0)) return;
  // Leave the chimney breasts and party walls blind.
  if (plots.some(p=>inside(x-.43*dz/width,z+.43*dx/width,p))) return;
  const g=a.anchor(root,'Front',x,base,z,Math.atan2(-dz,dx));
  const height=4+(floors-1)*pitch;
  const bays=Math.max(1,Math.round(width/(modern?3.58:2.95))), step=width/bays;
  const trim=modern?'#AEB6B2':sill, frame=modern?'#667578':'#473E36';
  const blind=pick(fabric,scatter(seed,42));
  const light=modern?step*.84:Math.min(1.62,step*.57), tall=modern?1.77:2.15;
  const face=a.face(width,height,s=>{
    const rect=(x,y,w,h,c)=>s.fill(rectPath(x,height-y-h,w,h),c);
    rect(0,0,width,height,colour);
    rect(0,0,width,4,granite);
    for(let k=0;k<10;k++)rect(0,.392*k,width,.039,'#85796C');
    for(let j=0;j<bays;j++){
      const u=step*(j+.5);
      rect(u-step*.41,.09,step*.82,2.98,frame);
      rect(u-step*.37,.21,step*.74,2.67,pick(panes,scatter(seed,j)));
      rect(u-.063,.21,.126,2.67,'#9C8B74');
      rect(u-step*.38,2.32,step*.76,.082,sill);
      for(let k=0;k<floors-1;k++){
        const v=4+pitch*k+(pitch-tall)*.45;
        const left=u-light/2, q=scatter(j,k,seed,7);
        rect(left-.126,v-.105,light+.252,tall+.246,trim);
        if(!modern && k===floors-2){
          const arch=(w,c)=>s.fill([Array.from({length:15},(_,m)=>{
            const t=m*Math.PI/14;
            return [u+w*Math.cos(t),height-v-tall+.14-.57*w*Math.sin(t)];
          })],c);
          arch(light*.5+.124,trim);
          arch(light*.5,frame);
        }
        rect(left,v,light,tall,frame);
        rect(left+.104,v+.088,light-.208,tall-.21,pick(panes,q));
        if(q<.345)rect(left+.11,v+tall-.264-q*2.7,light-.22,.16+q*2.7,'#ACAA98');
        if(q>.73)rect(left+.113,v+.108,.3,tall-.274,'#959C92');
        const sash=modern?3:2;
        for(let n=1;n<sash;n++)rect(left+light*n/sash-.048,v,.096,tall,trim);
        rect(left,v+tall*.72,light,.092,trim);
        rect(left-.19,v-.12,light+.38,.148,trim);
        if(!modern)rect(left-.11,v-.24,light+.22,.095,shade(colour,-34));
      }
    }
  },{ppm:width>19?10:13});
  a.box(g,colour,0,height/2,.026,width,height,.07,{faces:{pz:face}});
  const ledge=(y,h,d,c)=>a.box(g,c,0,y,d/2,width+.078,h,d);
  ledge(3.92,.27,.32,trim);
  ledge(height-.164,.245,.35,trim);
  ledge(height-.402,.085,.197,granite);
  if(width>5.2){
    a.box(g,blind,0,3.165,.705,width-.39,.102,1.365).rotation.x=.263;
    a.box(g,blind,0,2.89,1.333,width-.36,.233,.082);
  }
  if(!modern)for(const sign of sides){
    const u=sign*(width/2-.176);
    a.box(g,trim,u,(height+4)/2,.083,.234,height-4,.192);
    a.cyl(g,'#675F55',u+.11*sign,height/2,.208,.056,height-.19,{segs:6});
  }
  const balcony=bays>2 && scatter(seed,9)>.42;
  for(let f=0;f<floors-1;f++){
    const floor=4+pitch*f;
    if(modern)ledge(floor+.13,.164,.162,trim);
    for(let k=0;k<bays;k++){
      const u=(k+.5)*step-width/2;
      a.box(g,trim,u,floor+(pitch-tall)*.45-.064,.169,light+.38,.134,.304);
      if(!balcony || k!==Math.floor((bays-1)/2) || f===floors-2)continue;
      const w=step*.91;
      a.box(g,trim,u,floor+.12,.53,w,.176,1.07);
      for(const v of [.316,1.088])a.box(g,iron,u,floor+v,1.01,w,.061,.052);
      for(let j=-4;j<=4;j++)a.box(g,iron,u+j*w/8,floor+.64,1.01,.042,.904,.044);
      for(const sign of sides)a.box(g,iron,u+sign*w/2,floor+1.088,.54,.045,.057,.96);
      if(scatter(seed,k,f)>.37){
        a.box(g,'#9B5741',u,floor+.364,.76,.937,.31,.343);
        a.box(g,'#4C633F',u,floor+.598,.76,1.067,.211,.42);
      }
    }
  }
}

// Skylight and terrace reference, The Wings Hotel valuation, page 17.
// https://storage.fintables.com/media/uploads/kap-attachments/Karak%C3%B6y%20Bina%20Aral%C4%B1k%202024%20De%C4%9Ferleme%20Raporu.pdf#page=17
function rooftops(K,root,b,plan,y,modern,seed,hotel) {
  const n=plan.length;
  const x=plan.reduce((s,p)=>s+p[0],0)/n, z=plan.reduce((s,p)=>s+p[1],0)/n;
  const ring=(k,h)=>plan.map(([u,v])=>[x+(u-x)*k,h,z+(v-z)*k]);
  const attic=!modern && n===4 && scatter(seed,74)>.28;
  if(attic){
    const tile=pick(['#9F5741','#B86A4B','#A45537','#A35F4C'],scatter(seed,81));
    const size=i=>Math.hypot(plan[i+1][0]-plan[i][0],plan[i+1][1]-plan[i][1]);
    const r=ring(.94,y+.19), top=y+Math.min(size(0),size(1))*.231;
    const along=size(0)>size(1)?0:1;
    const u=plan[along],v=plan[along+1], w=Math.max(.08,Math.abs(size(0)-size(1))/2.34);
    const ridge=t=>[x+t*w*(v[0]-u[0])/size(along),top,z+t*w*(v[1]-u[1])/size(along)];
    const peak=r.map(([a,,c],j)=>{
      const [px,,pz]=ridge([1,2].includes((j-along+4)%4)?1:-1);
      return [px+(a-x)*.014,top,pz+(c-z)*.014];
    });
    emit(K,root,K.mat(tile,.93),loft([r,peak]),{name:'Hip roof'});
    b.pipe(0xbc7659,ridge(-1),ridge(1),.098);
    const [cx,,cz]=r[0];
    b.box(0x987060,x*.32+cx*.68,y+.99,z*.32+cz*.68,.664,2.26,.729);
    b.box(0xd0bca6,x*.32+cx*.68,y+2.17,z*.32+cz*.68,.845,.17,.879);
    return;
  }
  for(let j=0;j<n;j++){
    const [u,v]=plan[j], [p,q]=plan[(j+1)%n];
    const yaw=Math.atan2(v-q,p-u), length=Math.hypot(p-u,q-v);
    b.box(0xafa395,(p+u)/2,y+.39,(v+q)/2,length+.056,.639,.173,[0,yaw,0]);
    b.box(0xded1bd,(p+u)/2,y+.748,(v+q)/2,length+.098,.112,.214,[0,yaw,0]);
  }
  if(!inside(x,z,plan))return;
  if(hotel){
    b.box(0x627678,65,y+1.35,-55.8,10.5,2.7,8.2);
    for(let i=-3;i<=3;i++)b.box(0x363b3a,65+1.51*i,y+1.4,-51.68,.08,2.8,.105);
    for(const s of sides)b.box(0x91a5a5,65,y+3.19,-55.8+s*2.1,10.83,.203,4.45,[s*.205,0,0]);
    return;
  }
  const w=1.6+scatter(seed,4);
  b.box(0xbeb6aa,x,y+1.29,z,w,2.49,2.36);
  b.box(0x897e73,x,y+2.55,z,w+.25,.213,2.65);
  b.box(0x5f605e,x-w/2,y+1.2,z,.13,2.21,1.16);
  if(scatter(seed,9)>.44){
    b.post(0x747474,x,y+4.25,z,.045,3.69);
    for(let j=0;j<3;j++)b.box(0x777977,x,y+5.98-j*.324,z,1.77-j*.235,.041,.047,[0,.6,0]);
  }
  if(inside(x+2.2,z,plan)){
    b.box(0x999688,x+1.92,y+.58,z,.964,.91,1.76);
    for(let j=0;j<4;j++)b.box(0x555c5d,x+1.92,y+.33+.16*j,z+.885,.819,.071,.051);
  }
}

// Single dome and corner minaret of Kemankeş Mustafa Paşa Camii.
// https://isamveri.org/pdfdrg/D099917/2004/2004_COBANOGLUAV.pdf#page=11
function dome(K,root,b,y) {
  const rock=K.mat('#D5C7AD',.85), zinc=K.mat('#69787C',.64,.16);
  const shell=(m,x,z,profile)=>emit(K,root,m,turned(profile,20,x,z),{y,name:'Kemankeş'});
  shell(zinc,60.5,-81.5,[[5.7,.09],[5.7,1.44],[5.42,1.58],[5.1,3.36],
    [4.25,4.9],[2.6,6.13],[.59,6.75],[.19,6.86]]);
  b.post(0xc59c57,60.5,y+7.41,-81.5,.089,1.4);
  const x=67.12,z=-90.23;
  shell(rock,x,z,[[1.28,0],[1.28,2],[.891,3],[.82,9.74],[1.41,10.55],
    [1.48,10.8],[1.42,11.63],[.747,11.64],[.70,16.1]]);
  shell(zinc,x,z,[[.876,16],[.04,22.19]]);
  b.post(0xb59458,x,y+22.47,z,.066,1.04);
}

function block(a,root,b,outline,seed) {
  const {K}=a;
  const hotel=outline===plots[5], mosque=outline===plots[19], vault=outline===plots[7];
  const modern=!hotel && !mosque && !vault && scatter(seed,29)<.31;
  const colour=mosque?sill:pick(stucco,scatter(seed,30));
  const floors=mosque?3:hotel?5:vault?4:(modern?6:4)+Math.floor(scatter(seed,31)*3);
  const pitch=(modern?2.96:3.36)+scatter(seed,27)*.319;
  const base=Math.min(...outline.map(p=>ground(p[1])));
  const top=base+4+(floors-1)*pitch;
  const x=outline.reduce((sum,p)=>sum+p[0],0)/outline.length;
  const z=outline.reduce((sum,p)=>sum+p[1],0)/outline.length;
  const plan=outline.map(([u,v])=>[u+.006*(x-u),v+.006*(z-v)]);
  emit(K,root,K.mat(colour,.86),slab(plan,base-.008,top),{name:'Masonry'});
  emit(K,root,K.mat('#A69B8C',.92),slab(plan,top,top+.19),{name:'Roof slab'});
  for(let j=0;j<plan.length;j++)
    elevation(a,root,plan[j],plan[(j+1)%plan.length],base,floors,pitch,colour,modern,seed+j*613);
  if(mosque)dome(K,root,b,top);
  else rooftops(K,root,b,plan,top,modern,seed,hotel);
}

// Use the fleet's measured envelopes, track and axle offsets in the parked row.
// Here the glazing forms a single tapered shell above the belt line.
function parked(b,x,z,seed) {
  const taxi=seed%8===2, van=seed%7===4&&!taxi;
  const spec=taxi?ROAD_TRANSPORT.istanbul_taxi:van?ROAD_TRANSPORT.dolmus:ROAD_TRANSPORT.city_hatch;
  const {length,width,height,frontZ,rearZ,wheelRadius,trackWidth,tyreWidth}=spec;
  const paint=taxi?0xf4b52c:pick([0xedece4,0x6e8389,0x3f4855,0xe3e0d6,0xa34942],scatter(seed,81));
  const y=ground(z)+.026, belt=height*(van?.54:.62);
  const ring=(a,d)=>[[x-a,z-d],[x+a,z-d],[x+a,z+d],[x-a,z+d]];
  b.loft(paint,[[y+.192,ring(width*.459,length*.475)],[y+belt,ring(width/2,length/2)]]);
  b.loft(0x354348,[[y+belt,ring(width*.49,length*(van?.46:.39))],
    [y+height-.092,ring(width*.433,length*(van?.418:.245))]]);
  b.box(paint,x,y+height-.047,z,width*.88,.094,length*(van?.849:.50));
  if(taxi)b.box(0xffd073,x,y+height+.094,z,.648,.188,.203);
  for(const s of sides){
    for(const d of [frontZ,rearZ]){
      b.post(0x282d32,x+s*trackWidth*.5,y+wheelRadius,z+d,wheelRadius,tyreWidth,[0,0,Math.PI/2]);
      b.post(0xb2ada3,x+s*(trackWidth+tyreWidth)*.5,y+wheelRadius,z+d,wheelRadius*.568,.047,[0,0,Math.PI/2]);
    }
    for(const e of sides)b.box(e===1?0xe6e8df:0x994339,x+s*width*.37,y+belt-.137,z+e*length*.494,.29,.177,.066);
  }
}

function streetLevel(K,root,b){
  // The grade is an estimate over the low coastal strip. Copernicus GLO-90
  // resolves the inland rise but individual kerbs are below its resolution.
  // https://open-meteo.com/en/docs/elevation-api
  const hill=[[-210,0],[-45,0],[-45,ground(-45)],[-210,ground(-210)]];
  emit(K,root,K.mat('#B6AA98',.94),profileX(hill,355,112.5),{name:'Back streets'});
  for(const [width,...line] of roads)for(let j=1;j<line.length;j++){
    const [x,z]=line[j-1],[u,v]=line[j],len=Math.hypot(x-u,z-v);
    const yaw=Math.atan2(u-x,v-z),slope=Math.atan2(ground(z)-ground(v),len);
    b.box(0x777674,(x+u)/2,ground((z+v)/2)-.029,(z+v)/2,width,.118,
      Math.hypot(len,ground(z)-ground(v)),[slope,yaw,0,'YXZ']);
  }
  for(const [i,z] of [-51,-57,-64,-73,-80,-86,-92,-111,-118,-130,-141,-151].entries()){
    const x=171.1+Math.max(0,-z-100)*.024;
    parked(b,x,z,i);
  }
  for(const [i,z] of [-51,-62,-74,-87,-104,-119,-137,-148].entries()){
    const x=161.83+Math.max(0,-z-77)*.024, y=ground(z);
    b.post(0x656560,x,y+3.25,z,.081,6.5);
    b.box(0x726f63,x+.64,y+6.52,z,1.44,.083,.103);
    b.box(0xc4bfad,x+1.37,y+6.465,z,.817,.162,.46);
    if(i%3===0)continue;
    const tx=x-.277,tz=z-3.2;
    b.post(0x645142,tx,ground(tz)+2.33,tz,.186,4.66);
    for(let k=0;k<4;k++){
      const a=k*2.4, foliage=K.mat(k%2?'#637044':'#57683F',.92);
      K.egg(root,foliage,tx+1.12*Math.cos(a),y+5.1+.427*k,tz+Math.sin(a),1.82,2.04,1.72,7);
    }
  }
  // Keep the former car park open between Kemankeş, Mumhane and Maliye.
  // https://istanbul.ekremimamoglu.com/ilce/beyoglu
  for(let j=0;j<works.length;j++){
    const [x,z]=works[j],[u,v]=works[(j+1)%works.length],len=Math.hypot(u-x,v-z);
    const yaw=Math.atan2(z-v,u-x), count=Math.ceil(len/2.5);
    for(let k=0;k<count;k++){
      const t=(k+.5)/count, px=x+(u-x)*t,pz=z+(v-z)*t;
      b.box(k%4?0x9ca8a7:0x637884,px,ground(pz)+1.024,pz,len/count-.02,2.09,.096,[0,yaw,0]);
    }
  }
  for(let i=0;i<4;i++){
    const x=142.6+i*3.48, z=-56.1;
    b.box(0xd8d7ce,x,ground(z)+1.36,z,2.68,2.72,5.98);
    b.box(0x52748b,x,ground(z)+2.764,z,2.77,.134,6.09);
    b.box(0x6e8083,x,ground(z)+1.69,z+3,1.372,1.18,.057);
  }
}

export function backStreets(K,bank){
  const root=K.anchor(bank,'Kemankeş and Mumhane'), a=createSheetAtlas(K), b=shipyard(K,root);
  streetLevel(K,root,b);
  plots.forEach((p,i)=>block(a,root,b,p,i));
  a.finish(root);
  b.finish();
  return root;
}
