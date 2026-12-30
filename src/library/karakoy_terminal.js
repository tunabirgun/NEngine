/** Modern floating terminal. The shore hinge is at (0, deckY, 0).
 * +X runs along Rıhtım towards the port authority. +Z points out to sea.
 * Only the pontoon and vertical envelope are published dimensions.
 */
import { seat, expose, uid } from './common.js';
import { board } from './seating/forms.js';
import { emit, loft } from './arch/geometry.js';
import { createSheetAtlas } from './streetscape/atlas.js';
import { funnelMark } from './ferry_emblem.js';
import { fitText } from './streetscape/lettering.js';
import { createRoofMetal } from './roof_metal.js';
import { buildKarakoyBookshop } from './karakoy_bookshop.js';
import { buildKarakoyHall } from './karakoy_hall.js';
import { tagSurface } from '../validation/spatial_tags.js';

// Plan estimates, independent of the published pontoon dimensions. The
// enclosed café spans 10.13 m between its partitions (151 m²). The terrace
// clear of the outer rails is about 15.6 by 5.77 m (90 m²).
export const KARAKOY_PLAN = Object.freeze({
  roofWidth:23.2,roofLength:72.6,roofCentre:40.5, wallAxis:7.55,
  insideWidth:14.9,shopStart:56.07,shopEnd:66.2,terraceEnd:72.026,terraceWidth:15.6,
});

export const KARAKOY_TERMINAL = Object.freeze({length:81, width:27.6, mouldedDepth:3.5, roofHeight:7.5,
  source:'https://sehirhatlari.istanbul/tr/iskeleler/karakoy-29'});
const sides = [-1,1], pi = Math.PI;
const graphite = '#30383D', gold = '#F3B239', ink = '#182C46', ivory = '#F7F2DF';

function materials(K) {
  const mat = (c,r=.64,m=.11) => K.mat(c,r,m);
  return { sill:mat('#54585C'), skirt:mat('#383C40'), post:mat('#BBBFBB',.38,.42),
    housing:mat(graphite), grid:mat('#222B32'), grey:mat('#838587'), silver:mat('#AFB3B1',.34,.47),
    trim:mat('#606B70',.35,.46), green:mat('#475534'), dark:mat('#262D30'), tyre:mat('#232527',.94,0),
    glass:K.mat('#385668',.18,.23,{transparent:true,opacity:.51,depthWrite:false}),
    light:K.mat('#F7EEDD',.32,.1,{emissive:'#FFF0C9',emissiveIntensity:.56}), ochre:mat(gold),
    cedar:['#904E37','#A56349','#A45B3E','#91513C','#9D583F'].map(c=>K.mat(c,.74,.02,{bumpMap:K.tex.oak,bumpScale:.011})),
    safety:mat('#D95329'), white:mat(ivory), deck:K.mat('#928D87',.93,.02,{bumpMap:K.tex.plaster,bumpScale:.026}) };
}

function sign(atlas, parent, x,y,z,w,h, label, yaw=pi, background=gold, colour=ink, sub='') {
  const g = atlas.anchor(parent,label,x,y,z,yaw);
  // Folded aluminium channel on a backplate. The smaller type and the
  // pressed emblems share the rail but stand proud of the enamel.
  const rim = '#657076', inset = '#B6BAB4';
  atlas.box(g,graphite,0,0,-.046,w-.012,h-.012,.122,{metal:true});
  atlas.box(g,background,0,0,.016,w-.022,h-.023,.029);
  for (const d of sides) {
    atlas.box(g,rim,0,d*(h/2-.008),.008,w,.016,.074,{metal:true});
    atlas.box(g,rim,d*(w/2-.008),0,.009,.016,h-.016,.074,{metal:true});
    for(const s of sides) atlas.rod(g,inset,[s*(w/2-.043),d*(h/2-.042),.031],
      [s*(w/2-.043),d*(h/2-.042),.043],.01,{segs:8});
  }
  function row(text,cap,mid,face,depth){
    const type=fitText(face,text,w-.146,{cap,tracking:.061});
    let top=Infinity,bottom=-Infinity;
    for(const path of type.contours)for(const [,v] of path){ top=Math.min(top,v); bottom=Math.max(bottom,v); }
    for(const glyph of type.glyphs) if(glyph.contours.length)
      atlas.cutOut(g,colour,glyph.contours,depth,{x:-type.width/2,y:mid+(top+bottom)/2,z:.031});
  }
  if (w < 1) {
    if(sub==='KİTAPÇISI'){
      for (const s of sides) for (const n of [2,1,0]){
        const icon=atlas.anchor(g,'book',s*(.074+.036*n),.206-.023*n,.044-n*.004);
        icon.rotation.z=s*.19;
        atlas.box(icon,n ? '#56A8A8' : ivory,0,0,0,.126,.191,.009);
      }
    } else if(label==='ŞEHİR') {
      const emblem=atlas.face(.25,.238,sheet=>{
        sheet.each(()=>[247,244,233]);
        funnelMark(sheet,.125,.119,.231);
      },{ppm:768});
      atlas.box(g,ivory,0,.181,.041,.25,.238,.016,{faces:{pz:emblem}});
    } else {
      for (let j=-3;j<=3;j++) {
        const len=h*(.261-.037*Math.abs(j));
        atlas.box(g,colour,.039*j,h*.146+len/2,.042,.022,len,.016);
      }
      atlas.box(g,colour,0,h*.124,.042,.282,.021,.016);
    }
    row(label,.125,sub ? -.032 : -.092,'plate',.012);
    if(sub)row(sub,.092,-.192,'plate',.009);
  } else {
    row(label,h*.52,sub ? .1 : 0,'grotesque',.026);
    if(sub)row(sub,.103,-.157,'plate',.013);
  }
}

function columns(K, g, m) {
  for (const sign of sides) for (const z of [5.6,71.44]) for (const edge of [4.22,7.64]) {
    const x = sign*edge;
    K.cylOn(g,m.post,x,0,z,.235,4.97,24);
    K.cylOn(g,m.trim,x,0,z,.257,.09,24);
    K.cylOn(g,m.trim,x,4.9,z,.276,.079,24);
    for (const [dx,dz] of [[-1.2,0],[1.2,0],[0,-1.26],[0,1.26]]) {
      K.rod(g,m.post,[x,4.88,z],[x+dx,6.76,z+dz],.098,16);
    }
  }
  for(const s of sides) for(const z of [11.1,20.4,27.2,48.7,55.3,64.3]){
    K.cylOn(g,m.grey,s*8.03,0,z,.139,6.74,16);
    K.cylOn(g,m.trim,s*8.03,0,z,.166,.178,16);
  }
}

function canopy(K,g,m,seed) {
  const {roofWidth:width,roofLength:depth,roofCentre}=KARAKOY_PLAN;
  const roof=K.group(g,0,0,roofCentre);
  const zinc=createRoofMetal(K,{width,depth,seed,finish:'zinc'});
  const w=width/2,d=depth/2,ridge=.14, run=w-ridge, hip=d-run;
  const rim=(a,b,h)=>[[-a,h,-b],[a,h,-b],[a,h,b],[-a,h,b]];
  const cap=emit(K,roof,zinc,loft([rim(w,d,6.87),rim(w,d,6.96),rim(ridge,hip,7.5)]),{name:'zincHip'});
  const { position,uv }=cap.geometry.attributes;
  for(let i=0;i<position.count;i++) uv.setXY(i,position.getX(i)/width+.5,position.getZ(i)/depth+.5);
  K.box(roof,m.housing,0,6.8,0,width-.08,.23,depth-.19);
  K.roundedBox(roof,m.trim,0,6.785,0,width+.08,.287,depth+.1,{radius:.138,segments:5});
  const fold=K.mat('#78858B',.54,.25);
  // Folded drip edge and sleeve joints terminate each gutter run.
  for (const side of sides){
    K.rod(roof,fold,[side*w,6.841,-d],[side*w,6.841,d],.079,9);
    for(let bay=-9;bay<=9;bay++)
      K.box(roof,m.silver,side*w,6.844,bay*3.82,.177,.185,.071);
  }
  for(let i=-58;i<=58;i++){
    const z=i*.621, span=Math.min(run,d-Math.abs(z));
    for(const s of sides) K.rod(roof,fold,[s*(w-.02),6.977,z],[s*(w-span),6.977+span*.54/run,z],.022,6);
  }
  for(let i=-18;i<=18;i++){
    const x=i*.624, span=Math.min(run,w-Math.abs(x));
    for(const s of sides) K.rod(roof,fold,[x,6.977,s*(d-.02)],[x,6.977+span*.54/run,s*(d-span)],.022,6);
  }
  for(let i=-36;i<=36;i++) K.box(roof,m.grid,i*.315,6.658,0,.043,.066,depth-.39);
  for(let i=-17;i<=17;i++) K.box(roof,m.grid,0,6.646,i*2.06,width-.39,.089,.043);
  for(const s of sides) for(let i=-11;i<=11;i++)
    K.box(roof,m.light,s*(w-1.38),6.605,i*3.21,.084,.046,1.65);
  for(const s of sides) for(const u of sides)
    K.rod(roof,m.trim,[u*ridge,7.51,s*hip],[u*(w-.03),6.966,s*(d-.02)],.037);
  K.rod(roof,m.silver,[0,7.53,-hip],[0,7.53,hip],.092);
  K.box(roof,m.housing,0,7.43,-23.8,4.7,.41,3.1);
  for(const x of [-1.5,0,1.5]) {
    K.box(roof,m.grey,x,7.76,-23.81,1.41,.365,2.73);
    for(let j=-5;j<=5;j++) K.box(roof,m.trim,x,7.96,-23.81+j*.226,1.29,.04,.091);
  }
}

function front(K,g,m,atlas) {
  for(const s of sides){
    // Two shorter cabinets flank the original clear entrance. Retain full
    // door, mullion and grip sizes while narrowing the cladding and fascia.
    const x=6.01*s;
    K.box(g,m.housing,x,3.306,6.07,3.068,6.59,.18);
    K.box(g,m.dark,4.48*s,3.28,9.04,.133,6.56,6.19);
    for(let j=0;j<32;j++){
      const y=.118+j*.203;
      if(y>3.4)for(const d of sides)K.box(g,m.cedar[(j*j+2)%5],x+d*1.065,y,5.954,.908,.195,.083);
      else K.box(g,m.cedar[(j+1)%5],x,y,5.954,3.034,.197,.083);
      if(y>2.3)K.box(g,m.cedar[(j+2)%5],s*4.391,y,9.11,.074,.199,6.119);
    }
    for(let i=0;i<35;i++)K.box(g,m.trim,x,3.53+.084*i,5.923,1.14,.043,.113).rotation.x=.26;
    for(const f of sides){
      K.box(g,m.housing,x+f*1.283,3.62,5.831,.414,.145,.29);
      K.box(g,m.light,x+f*1.283,3.574,5.682,.326,.082,.025);
    }
    sign(atlas,g,x,3.015,5.805,1.94,.672,'KARAKÖY İSKELESİ',pi,gold,ink,'KARAKÖY PIER');
    sign(atlas,g,x+1.256,3.015,5.806,.564,.672,'ŞEHİR',pi,ivory,'#72453A','HATLARI');
    sign(atlas,g,x-1.256,3.015,5.806,.564,.672,'İSTANBUL',pi,'#2C4272',ivory,'BÜYÜKŞEHİR');
    sign(atlas,g,s*7.137,1.98,5.806,.693,.729,'İSTANBUL',pi,'#2B4878',ivory,'KİTAPÇISI');
    K.box(g,m.trim,x,1.282,5.839,1.478,2.564,.213);
    for(const d of sides){
      K.box(g,m.grid,x+d*.344,1.279,5.717,.646,2.422,.04);
      K.box(g,s>0?m.glass:K.mat('#528697'),x+d*.344,1.518,5.681,.594,1.796,.041);
      K.box(g,m.silver,x+d*.344,1.055,5.648,.348,.039,.051);
    }
    K.box(g,m.white,s*4.899,1.45,5.845,.658,1.157,.086);
    for(let j=0;j<8;j++) K.box(g,j%3?m.trim:m.ochre,s*4.899,1.89-j*.113,5.79,.545,.025,.023);
  }
  K.box(g,m.silver,0,6.295,5.951,9.07,.068,.088);
}

function cheeks(K,g,m,atlas) {
  for(const s of sides){
    const wall=K.group(g,s*KARAKOY_PLAN.wallAxis,0,0);
    wall.rotation.y=s*pi/2;
    const slab=(material,a,b,y,h,depth=.17,lift=0)=>K.box(wall,material,-s*(a+b)/2,y,(lift),b-a,h,depth);
    // Steel gate bays alternate with banded opaque sections. No hidden
    // wall crosses the actual passenger openings.
    for(const [a,b] of [[6,19.6],[55.4,66.2]]){
      slab(m.housing,a,b,1.62,3.24);
      for(let i=0;i<16;i++)slab(m.cedar[(i+2)%5],a,b,.101+.201*i,.194,.068,.108);
      const zs=a===6?[9.88,13.91]:[59.3,63.15];
      const holes=zs.map(z=>Array.from({length:48},(_,j)=>[-s*z+.87*Math.cos(j*pi/24),5.07+.87*Math.sin(j*pi/24)]));
      board(K,wall,m.cedar[1],[[-s*a,3.54],[-s*b,3.54],[-s*b,6.64],[-s*a,6.64]],0,.157,holes);
      for(const z of zs){
        const x=-s*z;
        board(K,wall,m.grey,[[x-1.13,3.95],[x+1.13,3.95],[x+1.13,6.19],[x-1.13,6.19]],.097,.08,
          [holes[zs.indexOf(z)]]);
        K.cyl(wall,m.glass,x,5.07,0,.868,.044,48).rotation.x=pi/2;
        K.ring(wall,m.silver,x,5.07,.143,.87,.047,56,8).rotation.x=0;
        K.ring(wall,m.trim,x,5.07,.131,.942,.021,56,8).rotation.x=0;
      }
      for (const z of [a+.04,b-.04]) slab(m.trim,z-.085,z+.085,3.29,6.54,.265);
    }
    slab(m.trim,19.6,55.4,4.99,2.962);
    for(let i=0;i<26;i++)slab(m.silver,19.6,55.4,3.707+i*.109,.046,.146,.153).rotation.x=.31;
    for(let i=0;i<=23;i++) {
      const z=19.6+i*35.8/23;
      slab(m.post,z-.024,z+.024,5.028,2.92,.285,.119);
    }
    const bays=[22.8,30.15,37.5,44.85,52.2];
    let last=19.6;
    for (const z of [...bays,56.89]){
      const a=last,b=z-1.49;
      if(b>a+.001){
        for(let i=0;i<8;i++)slab(i%2?m.sill:m.grey,a,b,.2+.404*i,.403,.21);
        for(const u of [a+.121,b-.121])slab(m.trim,u-.089,u+.089,1.613,3.226,.294);
        if(b-a>2.7) {
          const x=-s*(a+b)/2;
          K.ring(wall,m.safety,x,1.443,.217,.303,.066,36,9).rotation.x=0;
          for(let i=0;i<4;i++)K.rod(wall,m.white,[x+.3*Math.sin(i*pi/2-.107),1.443+.3*Math.cos(i*pi/2-.107),.217],
            [x+.3*Math.sin(i*pi/2+.107),1.443+.3*Math.cos(i*pi/2+.107),.217],.068,9);
        }
      }
      if (z<55.4) {
        slab(m.grid,z-1.49,z+1.49,2.883,.723,.27);
        for(const d of sides){
          const u=z+1.336*d;
          slab(m.glass,u-.144,u+.144,1.271,2.455,.053);
          slab(m.silver,u-.025,u+.025,1.241,2.482,.098);
        }
        for(let i=0;i<3;i++) slab(i===1?m.light:m.trim,z-.758,z+.758,2.742+i*.091,.032,.025,.154);
      }
      last=z+1.49;
    }
    slab(m.sill,6,66.2,3.38,.38,.49,.055);
    sign(atlas,wall,-s*37.5,3.411,.359,4.64,.594,'KARAKÖY',0);
    for (const d of sides) sign(atlas,wall,-s*37.5+2.733*d,3.411,.359,.821,.594,'İSTANBUL',0,d>0?ink:ivory,d>0?ivory:ink);
  }
}

function stairs(K,g,m) {
  // A full-size flight behind the east cabinet. The slab is cut away
  // for the stair, leaving a level connection to the upper landing.
  for(let j=0;j<21;j++){
    const y=(j+1)*3.54/21;
    K.boxOn(g,m.grey,5.97,0,11.134+j*.282,1.946,y,.282);
    K.box(g,m.silver,5.97,y,11.023+j*.282,1.958,.014,.054);
    if(j%4===0)for(const d of sides) K.cylOn(g,m.trim,5.97+d*.934,y,11.134+j*.282,.023,.94);
  }
  for(const d of sides) K.rod(g,m.silver,[5.97+d*.934,1.1,11.11],[5.97+d*.934,4.49,16.82],.041);
  K.box(g,m.housing,0,3.414,36.509,15.1,.252,39.01);
  K.box(g,m.housing,-1.315,3.414,14.506,12.47,.252,5);
  K.box(g,m.housing,7.291,3.414,14.506,.518,.252,5);
  K.box(g,m.housing,0,3.414,61.105,15.1,.252,10.19);
  K.box(g,m.housing,0,3.414,69.155,15.81,.252,5.92);
}

function pontoon(K,g,m,atlas) {
  K.roundedBox(g,m.skirt,0,-1.8,40.5,27.6,3.4,81,{radius:.22,segments:3});
  const floor=K.box(g,m.deck,0,-.056,40.5,27.58,.112,80.98);
  K.applyAssemblyUVs(floor,g);
  for(let j=1;j<27;j++)K.box(g,m.sill,0,.0004,3*j,27.2,.001,.014);
  for(let i=-4;i<=4;i++)K.box(g,m.sill,i*3.02,.0004,40.5,.014,.001,80.89);
  K.box(g,m.green,0,-1.365,40.5,27.62,.147,80.91);
  K.box(g,m.sill,0,3.346,72.079,15.84,.374,.21);
  sign(atlas,g,0,3.385,72.239,4.56,.615,'KARAKÖY',0);
  for (const s of sides){
    K.box(g,m.trim,s*13.66,-.089,40.5,.218,.181,80.94);
    for(let i=0;i<10;i++){
      const z=6.7+i*7.35;
      K.box(g,m.white,s*11.3,.006,z,4.42,.009,.077);
      K.box(g,m.ochre,s*13.32,.006,z+.143,.103,.01,6.92);
      const x=s*12.962;
      K.cylOn(g,m.dark,x,0,z,.14,.394,14);
      K.cylOn(g,m.dark,x,.394,z,.201,.083,16);
      K.box(g,m.trim,x,.023,z,.59,.046,.455);
    }
    for(let i=0;i<6;i++){
      const x=s*(1.103+i*2.212);
      K.ring(g,m.tyre,x,-.855,81,.789,.253,28,8).rotation.x=0;
    }
    for(let i=0;i<4;i++)K.ring(g,m.tyre,s*13.77,-.723,79.71-i*1.621,.585,.198,24,8).rotation.set(0,pi/2,0);
    for(const z of [6.5,25,50,71]){
      const x=s*12.418;
      K.cylOn(g,m.ochre,x,0,z,.066,3.43,12);
      K.rod(g,m.ochre,[x,3.12,z],[x+s*.615,3.618,z],.055);
      K.box(g,m.grid,x+s*.64,3.65,z,.51,.105,.32);
      K.box(g,m.light,x+s*.64,3.59,z,.478,.034,.294);
    }
    for(let j=0;j<44;j++)K.cylOn(g,m.dark,s*12.725,0,j*.232,.022,1.28,8);
    for(const h of [.103,1.24])K.box(g,m.dark,s*12.725,h,5,.06,.051,10.063);
    K.box(g,m.glass,s*4.323,1.545,66.1,6.334,3.09,.088);
    for(let j=0;j<6;j++)K.box(g,m.trim,s*(1.14+j*1.26),1.554,66.13,.096,3.11,.16);
  }
}

export function createKarakoyTerminal(K,parent,opts={}) {
  const {deckY=1.45,seed=155}=opts;
  if(!Number.isFinite(deckY)||!Number.isSafeInteger(seed))throw new RangeError('Expected a finite deck level and integer seed');
  const root=seat(K.anchor(parent,uid('KarakoyTerminal',opts.name)),opts);
  const deck=K.anchor(root,'passengerDeck',0,deckY,0), upper=K.anchor(deck,'upperDeck',0,3.54,0);
  const structure=K.group(deck), atlas=createSheetAtlas(K), m=materials(K);
  pontoon(K,structure,m,atlas);
  front(K,structure,m,atlas);
  columns(K,structure,m);
  stairs(K,structure,m);
  cheeks(K,structure,m,atlas);
  canopy(K,structure,m,seed);
  atlas.finish();
  K.applyShadowDefaults(structure);
  K.bakeStaticGroup(structure);
  const hall=buildKarakoyHall(K,deck);
  const shop=buildKarakoyBookshop(K,upper);
  const west=K.anchor(deck,'westLanding',-13.8,0,37.5), east=K.anchor(deck,'eastLanding',13.8,0,37.5);
  const entrance=K.anchor(deck,'entrance',0,0,6);
  tagSurface(root,{id:root.name+'.deck',type:'floor',topY:deckY,rect:{minX:-13.8,maxX:13.8,minZ:0,maxZ:81}});
  return expose(root,{}, {deck,upper,west,east,entrance,hall,shop,...hall.userData.anchors}, {...KARAKOY_TERMINAL,plan:KARAKOY_PLAN,deckY});
}
