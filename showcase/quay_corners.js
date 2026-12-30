/** The two lanes off Rıhtım Caddesi. All heights are relative to the bank. */
import { createRoof } from '../src/library/arch/edges.js';
import { shipyard } from '../src/library/ship_geometry.js';
import { emit, scatter, shell } from '../src/library/arch/geometry.js';
import { quayWorks } from './quay_works.js';
import { QUAY_SECTION } from '../src/library/karakoy.js';
import { createSheetAtlas } from '../src/library/streetscape/atlas.js';
import { fitText } from '../src/library/streetscape/lettering.js';
import { move, rgb } from '../src/library/streetscape/raster.js';

const sides = [-1, 1], lime = '#E8DDC5', sage = '#426961', claret = '#93383C';
const slate = '#515F63', oak = '#584339', granite = '#A49B8B';

function sign(a, g, title, x, y, width, colour) {
  const line = fitText('roman', title, width-.32, { cap:.35, tracking:.045, limit:1 });
  const pz = a.face(width,.56, sheet => {
    const base = rgb(colour);
    sheet.each(() => base);
    sheet.text(move(line.contours,(width-line.width)/2,.28+line.cap/2), '#FFF2D3');
  }, { ppm:110 });
  a.box(g, oak, x,y,.166, width+.13,.67,.135);
  a.box(g, colour, x,y,.242, width,.56,.05, {faces:{pz}});
}

function canopy(a, g, x, width, colour, reach=1.62, drop=0) {
  const step = width/13;
  const run = Math.hypot(reach,.377);
  for (let i=-6;i<=6;i++) {
    const cloth = i%2 ? lime : colour, u = x+i*step;
    a.box(g,cloth,u,2.949-drop,.11+reach/2,step,.055,run).rotation.x = Math.atan2(.377,reach);
    a.box(g,cloth,u,2.68-drop,.11+reach,step,.195,.054);
  }
  for (const s of sides) {
    const u = x+s*(width/2-.12);
    a.rod(g,oak,[u,2.37-drop,.106],[u,2.738-drop,.08+reach],.026);
  }
}

function windowBay(a, g, x, floor, variant, balcony=false) {
  const { K } = a, sill = floor+(balcony ? .16 : .53), head = floor+2.81;
  const h = head-sill, y = sill+h/2;
  a.box(g,lime,x,y,.136,1.82,h+.23,.115);
  a.box(g,oak,x,y,.191,1.64,h,.09);
  a.box(g,variant%3 ? '#47565C' : '#817B6B',x,y,.235,1.49,h-.12,.045);
  for (const s of sides) {
    a.box(g,variant%2 ? '#D4BFA4' : '#9DABA0',x+s*.636,y,.266,.198,h-.165,.022);
    a.box(g,oak,x+s*.25,y,.284,.052,h,.062);
    if (variant%4===1) {
      a.box(g,sage,x+s*1.131,y,.168,.418,h,.125);
      for (let i=-3;i<=3;i++) a.box(g,'#65837A',x+s*1.131,y+i*.269,.245,.368,.093,.05);
    }
  }
  a.box(g,oak,x,head-.514,.28,1.57,.068,.07);
  a.box(g,lime,x,sill-.06,.239,1.973,.121,.32);
  if (!balcony) return;
  K.box(g,K.m.sandstone,x,sill-.105,.544,2.5,.18,.913);
  for (const s of sides) {
    K.rod(g,K.m.castIron,[x+s*.903,sill-.61,.106],[x+s*.903,sill-.177,.852],.043,6);
    a.box(g,slate,x+s*1.163,sill+.954,.567,.063,.067,.801);
  }
  for (let j=-6;j<=6;j++) a.box(g,slate,x+j*.194,sill+.48,.965,.037,.976,.038);
  for (const v of [.164,.956]) a.box(g,slate,x,sill+v,.965,2.396,.067,.066);
  a.box(g,'#A55E40',x+.35,sill+.113,.68,.98,.245,.362);
  for (let i=-2;i<=2;i++) {
    K.egg(g,K.m.foliage,x+.35+.193*i,sill+.291,.681,.162,.13,.16,6);
    a.box(g,claret,x+.37+.193*i,sill+.389,.702,.112,.094,.107);
  }
}

function shutter(a, g, x, width, colour) {
  a.box(g,oak,x,1.476,.113,width+.21,2.952,.161);
  a.box(g,colour,x,1.439,.2,width,2.76,.087);
  for (let i=0;i<16;i++) a.box(g,'#84958B',x,.218+i*.165,.249,width-.055,.04,.042);
  a.box(g,slate,x,.132,.252,width,.095,.098);
}

function cafeReturn(a, root) {
  const { K } = a;
  // Local +X runs seaward. Match the three storeys and the parapet of the Mado plot.
  const g = a.anchor(root,'Mado return',-54.05,0,-24.78,-Math.PI/2);
  const wall = K.mat('#DFC79F',.92,0,{bumpMap:K.tex.plaster,bumpScale:.026});
  K.boxOn(g,wall,0,0,.055,14.06,13.82,.11);
  K.boxOn(g,K.m.ashlar,0,0,.126,14.04,.53,.074);
  for (const [floor,y] of [3.95,7.24,10.53].entries()) {
    a.box(g,granite,0,y-.054,.147,14.06,.206,.13);
    a.box(g,lime,0,y+.051,.177,14.06,.077,.217);
    for (let j=-2;j<=2;j++) windowBay(a,g,2.71*j,y,j+2+floor*5,
      floor===1 ? Math.abs(j)===1 : floor===0 && j===1);
  }
  a.box(g,lime,0,13.804,.167,14.12,.216,.311);
  for (const s of sides) {
    K.cylOn(g,K.m.bronzeDark,s*6.832,0,.264,.067,13.78,8);
    for (let i=0;i<6;i++) a.box(g,slate,s*6.832,1+i*2.33,.163,.201,.087,.226);
  }
  shutter(a,g,-5.14,2.33,sage);
  a.box(g,oak,-2.452,1.872,.174,1.997,2.921,.171);
  for (const s of sides) {
    a.box(g,slate,-2.452+s*.429,2.258,.269,.726,1.684,.05);
    a.box(g,sage,-2.452+s*.429,.976,.27,.729,.72,.052);
    K.rod(g,K.m.castIron,[-2.452+s*.982,1.294,.277],[-2.452+s*.982,.885,1.426],.032,6);
    for (const [z,y] of [[.277,.446],[1.426,0]]) K.cylOn(g,K.m.castIron,-2.452+s*.982,y,z,.032,.877,6);
  }
  for (let i=0;i<3;i++) K.boxOn(g,K.m.sandstone,-2.452,0,.942-.169*i,2.139,.159*(i+1),1.489-.338*i);
  for (const x of [1.016,4.583]) {
    a.box(g,oak,x,1.619,.166,3.416,3.167,.176);
    for (let i=-1;i<=1;i++) {
      a.box(g,i ? '#39454A' : '#526266',x+i*1.082,1.699,.258,1.006,2.338,.053);
      a.box(g,'#967558',x+i*1.082,.329,.264,1.016,.338,.068);
    }
    a.box(g,lime,x,.489,.354,3.416,.097,.376);
    canopy(a,g,x,3.508,claret);
  }
  sign(a,g,'MADO',2.8,3.513,3.64,claret);
}

function cornerShop(a, root, x, z, upper) {
  const { K } = a, h = upper ? 6.85 : 3.83;
  const g = K.anchor(root,upper ? 'Bakery' : 'Tea room',x,0,z);
  const colour = upper ? sage : '#415F71';
  const plaster = K.mat(upper ? '#CA9C81' : '#D5C7A8',.93,0,{bumpMap:K.tex.plaster,bumpScale:.022});
  K.boxOn(g,plaster,0,0,-2.28,5.96,h,4.56);
  K.boxOn(g,K.m.ashlar,0,0,-2.28,6.033,.422,4.616);
  for (const y of upper ? [3.61,h] : [h]) {
    a.box(g,oak,0,y-.146,-2.28,6.167,.132,4.767);
    a.box(g,lime,0,y-.038,-2.28,6.343,.132,4.843);
  }
  createRoof(K,g,{type:'hipped',width:5.96,depth:4.56,z:-2.28,y:h,
    pitch:.366,eave:.337,cover:K.mat(upper ? '#A3543C' : '#99573E'),wood:K.mat('#BE7953')});
  K.boxOn(g,K.m.ashlar,1.33,h,-3.398,.583,1.451,.679);
  a.box(g,lime,1.33,h+1.433,-3.398,.718,.143,.815);
  const flank = a.anchor(g,'Shop side',-2.87,0,-2.28,-Math.PI/2);
  const front = K.anchor(g,'Shop front',0,0,-.11);
  const rear = a.anchor(g,'Lane entrance',0,0,-4.45,Math.PI);
  for (const u of [-1.083,1.083]) windowBay(a,flank,u,0,2);
  if (upper) {
    for (const u of [-1.083,1.083]) windowBay(a,flank,u,3.61,3);
    for (const u of [-1.43,1.43]) {
      windowBay(a,front,u,3.61,1);
      windowBay(a,rear,u,3.61,u>0 ? 3 : 1,u>0);
    }
  }
  shutter(a,front,1.647,2.107,colour);
  a.box(g,oak,-1.156,1.468,.083,3.173,2.936,.174);
  for (let i=-1;i<=1;i++) a.box(g,i ? '#384447' : '#716A55',-1.156+i,1.667,.189,.915,2.191,.057);
  a.box(g,colour,-1.639,.453,.326,2,.69,.41);
  a.box(g,lime,-1.639,.834,.378,2.109,.089,.544);
  canopy(a,front,-1.16,3.265,colour,1.62,.251);
  const title = upper ? 'FIRIN' : 'ÇAY';
  sign(a,front,title,-1.16,3.246,2.734,colour);
  windowBay(a,rear,-1.48,0,1);
  a.box(rear,oak,1.22,1.426,.147,2.122,2.852,.09);
  for (const s of sides) {
    const u = 1.22+s*.456;
    a.box(rear,colour,u,1.403,.194,.874,2.492,.09);
    a.box(rear,'#454B4D',u,1.755,.245,.695,1.493,.038);
    a.box(rear,oak,u,2.04,.27,.696,.071,.049);
    a.box(rear,oak,1.22+s*1.016,1.433,.256,.151,2.865,.357);
    a.box(rear,'#C49A5C',1.22+s*.102,1.074,.288,.045,.337,.069);
  }
  K.boxOn(rear,K.m.sandstone,1.22,0,.409,2.283,.186,.63);
  canopy(a,rear,1.22,2.476,upper ? claret : colour,upper ? .908 : 1.62,.251);
  sign(a,rear,title,1.22,3.242,2.286,colour);
  K.cylOn(rear,K.m.bronzeDark,2.808,.034,.202,.063,h-.094,8);
  for (let i=0;i<h-1;i+=2) a.box(rear,slate,2.808,i+.57,.155,.169,.076,.172);
}

function teaTable(a, root, x, z, yaw) {
  const g = a.anchor(root,'Tea table',x,.034,z,yaw);
  a.cyl(g,slate,0,.038,0,.242,.076,{segs:8,top:.095});
  a.cyl(g,slate,0,.387,0,.048,.658,{segs:6});
  a.cyl(g,oak,0,.731,0,.364,.053,{segs:12});
  for (const s of sides) {
    const chair = a.anchor(g,'Bentwood chair',0,0,s*.648,s<0 ? Math.PI+.118 : -.105);
    for (const d of sides) {
      a.box(chair,oak,d*.186,.415,.192,.039,.83,.039);
      a.box(chair,oak,d*.186,.224,-.17,.039,.448,.039);
    }
    a.box(chair,sage,0,.437,0,.442,.051,.427);
    a.box(chair,sage,0,.768,.196,.425,.112,.042);
    a.cyl(g,lime,.078*s,.765,.173*s,.087,.019,{segs:8});
    a.cyl(g,claret,.078*s,.822,.173*s,.035,.107,{segs:6,top:.043});
  }
}

function tree(a, root, leaves, x, z, height, radius, seed, seat) {
  const { K } = a, g = K.anchor(root,'Tree court',x,0,z);
  K.boxOn(g,K.m.ashlar,0,0,0,1.89,.398,2.54);
  a.box(g,lime,0,.414,0,1.981,.114,2.629);
  a.box(g,'#635242',0,.473,0,1.612,.05,2.291);
  if (seat) {
    for (const s of sides) a.box(g,slate,seat*1.098,.232,s*.796,.579,.451,.116);
    for (let j=0;j<4;j++) K.box(g,K.m.walnut,seat*(.962+j*.139),.469,0,.126,.07,2.232);
  }
  const fork = height*.39, lean = (scatter(seed,0)-.5)*.52;
  K.cylOn(g,K.m.bark,0,.479,0,.194,fork-.43,8,.136);
  K.rod(g,K.m.bark,[0,fork,0],[lean,height*.77,.114],.104,7);
  // Stagger overlapping leaf clusters around each fork, keeping gaps between the limbs.
  for (let i=0;i<10;i++) {
    const angle = seed+i*2.4, t = i/9, reach = radius*(.64-.52*t);
    const u = Math.cos(angle)*reach+lean*t, v = Math.sin(angle)*reach;
    const y = height*(.587+.305*t+.052*scatter(seed,i));
    K.rod(g,K.m.bark,[lean*t*.61,fork+t*height*.23,.07*t],[u,y,v],.073-.032*t,6);
    for (let j=0;j<4;j++) {
      const b = angle+j*2.095, r = radius*(j ? .224 : .427), d = j ? r*1.43 : 0;
      const dy = r*(scatter(seed,i,j)-.39), tone = Math.min(3,Math.floor(2*t)+(dy>0 ? 1 : 0));
      const shape = new K.T.SphereGeometry(1,6,j ? 4 : 6);
      shape.scale(r,r*.861,r*.939);
      const tuft = K.solid(K.mesh(g,shape,leaves[tone],u+d*Math.cos(b),y+dy,v+d*Math.sin(b)));
      tuft.rotation.set(.21*i,b,.29*j);
    }
  }
}

function lane(a, root, west, extended=false) {
  const { west:left,east:right,rear } = QUAY_SECTION;
  const lo = west ? left+.31 : 52.16, hi = west ? -54.1 : right-.31;
  const columns = Math.ceil((hi-lo)/.94);
  const width = (hi-lo)/columns, depth = (-18.44-rear-.3)/31;
  const mix = ['#B6A998','#B3A696','#AA9F8E','#B2AA9D','#BBB09E'];
  // The darker gutter forks into a cross lane behind the last building.
  for (let j=0;j<31;j++) for (let i=0;i<columns;i++) {
    const x = lo+(i+.5)*width, z = -18.44-(j+.5)*depth;
    const gutter = (west ? i===4 : i===2||i===23) || (j===18 && (west ? i>4 : i>2));
    const tone = mix[Math.floor(scatter(i,j)*mix.length)];
    a.box(root,gutter ? '#91897D' : tone,x,.017,z,width-.018,.034,depth-.015);
  }
  const edge = west ? lo+.235 : hi-.235;
  const back = rear+.652;
  for (let j=0;j<8;j++) {
    const span = (hi-lo-.64)/8, x = lo+.32+span*(j+.5);
    a.box(root,granite,x,.201,back,span-.013,.402,.403);
    a.box(root,lime,x,.436,back,span-.01,.087,.461);
  }
  if(extended)return;
  for (const [start,end] of [[-1.14,-9.82],[-10.21,-18.05],[-18.44,-31.67],[-32.09,-43.79]]) {
    const span = start-end, count = Math.ceil(span/1.641);
    for (let i=0;i<=count;i++) {
      const z = start-i*span/count, pier = !i || i===count;
      if (i<count) a.box(root,granite,edge,.101,z-span/(2*count),.431,.202,span/count-.018);
      if (pier) {
        a.box(root,granite,edge,.536,z,.352,1.072,.35);
        a.box(root,lime,edge,1.089,z,.442,.137,.436);
      } else a.box(root,slate,edge,.632,z,.079,.937,.079);
    }
    for (const y of [.47,.74,1.047]) a.box(root,slate,edge,y,(start+end)/2,.069,.066,span);
  }
}

// Kemankeş Caddesi. Suspended fabric panels are closed curved gores with
// a small dip between ribs. The gaps expose the shaded shop thresholds.
function umbrellaWalk(a, root) {
  const { K } = a, b = shipyard(K, root);
  const cloth = ['#BD5142','#E79047','#EECD6D','#77A16E','#419798','#456FA5','#766090','#CD7978']
    .map(c => K.mat(c,.88,0,{bumpMap:K.tex.linen,bumpScale:.002}));
  const gores = cloth.map((_,j)=>{
    const face = h => (u,v) => {
      const theta = (j+u)*Math.PI/4, r = .015 + .661*v;
      return [r*Math.cos(theta), h-.302*v*v+.048*v*Math.sin(Math.PI*u), r*Math.sin(theta)];
    };
    return shell(3,4,face(-.012),face(0));
  });
  for (let i=0;i<20;i++) {
    const x=-49.8+2.19*i, y=5.26+.18*Math.cos(i*.91);
    for(const z of [-34.28,-39.9]) {
      if(i%4===0 || i===19) b.post(0x505557,x,y/2,z,.053,y);
      if(i<19) b.pipe(0x4c4844,[x,y,z],[x+2.19,5.26+.18*Math.cos((i+1)*.91),z],.017);
    }
    b.pipe(0x4c4844,[x,y,-34.28],[x,y,-39.9],.013);
    for(let k=0;k<3;k++) {
      if(scatter(i,k,2)<.085)continue;
      const z=-35.26-k*1.87+.31*(scatter(i,k)-.5);
      const drop=.19+.61*scatter(i,45,k);
      const g=K.group(root,x,y-drop,z);
      g.rotation.set(.14*Math.sin(i+k),i*.63+k,.16*Math.cos(i*.8-k));
      b.pipe(0x514741,[x,y,z],[x,y-drop,z],.011);
      for(let j=0;j<8;j++)emit(K,g,cloth[(j+2*i+k)%8],gores[j]);
      K.pipe(g,K.m.castIron,[[0,.038,0],[0,-.798,0],[.038,-.868,0],[.106,-.867,0],[.143,-.799,0]],.018,6);
    }
  }
  const tones=[0xa09991,0xa8a29c,0xb0a99f,0x958f89,0xada69e];
  for(let j=0;j<43;j++)for(let i=0;i<176;i++) {
    const x=-53.82+(i+.5*(j%2))*.6;
    b.box(j===23?0x746d63:tones[Math.floor(scatter(i,7,j)*5)],x,.014,-44.28+j*.36,.592,.029,.352);
  }
  for(let x=-51;x<52;x+=8.3)for(let j=0;j<8;j++)b.box(0x504d4b,x+j*.082,.033,-36,.039,.014,.296);
  b.finish();
}

// The opposite side of the lane is a shallow row of kiosks and shop bays.
// Change the parapet, awning reach and roof surface at the party walls.
function marketRow(a, root) {
  const { K } = a;
  const lots = [
    [-53,-46.2,'ÇANTA',sage,4.36],[-46.2,-35.8,'',slate,5.34],
    [-35.8,-27.3,'ZAİM KUNDURA',claret,4.82],[-27.3,-20.2,'',oak,4.09],
    [-20.2,-9.6,'KAHVE',sage,5.58],[-5.1,3.8,'',claret,4.38],
    [3.8,12.7,'KİTAP',slate,4.89],[19.4,29.2,'',sage,4.18],
    [29.2,37.8,'ÇAY EVİ',claret,5.1],[41,51.5,'',slate,4.69],
  ];
  for (const [i,[lo,hi,title,colour,h]] of lots.entries()) {
    const depth=3.22+.5*scatter(i,2), w=hi-lo-.03;
    const g=K.anchor(root,'Kemankeş shop',(lo+hi)/2,0,-44.11+depth);
    const wall=['#B8987D','#D7C5A4','#C9BCAD','#C99D8F'][i%4];
    a.box(g,wall,0,h/2,-depth/2,w,h,depth);
    const rear=a.anchor(g,'Rear joinery',0,0,-depth+.09,Math.PI);
    for(const s of sides)windowBay(a,rear,s*w*.257,.39,i+(s>0?1:0));
    a.box(rear,granite,0,.27,.122,w,.54,.127);
    for(const s of sides) {
      a.box(g,lime,s*(w/2-.113),h/2,.088,.226,h,.19);
      a.box(rear,lime,s*(w/2-.12),h/2,.145,.219,h,.144);
    }
    if (i%3===1) {
      createRoof(K,g,{type:'hipped',width:w,depth,z:-depth/2,y:h,pitch:.354,eave:.073,
        cover:K.m.terracotta,wood:K.mat('#C17E5B')});
    } else {
      a.box(g,granite,0,h,-depth/2,w,.17,depth+.14);
      for(const s of sides) {
        a.box(g,lime,s*(w/2-.081),h+.184,-depth/2,.151,.364,depth);
        a.box(g,lime,0,h+.193,-depth/2+s*(depth/2-.065),w,.363,.161);
      }
      const u=w*(i%2?-.226:.233);
      a.box(g,wall,u,h+.42,-1.65,1.72,.84,1.343);
      a.box(g,lime,u,h+.847,-1.65,1.886,.121,1.502);
      for(let j=-3;j<=3;j++)a.box(g,slate,u+.18*j,h+.45,-.953,.073,.431,.056);
    }
    for(const z of [.09,-depth])a.box(g,lime,0,h-.1,z,w,.19,.259);
    for(const s of sides) {
      const x=s*(w-.43)/4, span=(w-.68)/2;
      if(!title && s===-1) { shutter(a,g,x,span,colour);continue; }
      a.box(g,oak,x,1.546,.082,span,3.091,.159);
      for(let j=-1;j<=1;j++) {
        const u=x+j*span*.313;
        a.box(g,j?'#607072':'#877863',u,1.73,.172,span*.295,2.394,.049);
        if(j===0)continue;
        for(let k=0;k<3;k++) {
          const y=.723+k*.524;
          a.box(g,oak,u,y,.288,span*.301,.052,.189);
          for(const d of sides)a.box(g,d===1?colour:lime,u+d*.195,y+.149,.264,.232,.246,.123);
        }
      }
      canopy(a,g,x,span,colour,1.193,.137);
    }
    if(title)sign(a,g,title,0,3.477,w-.72,colour);
  }
}

// The paved forecourt at the turn from Rıhtım into Kemankeş. The screen
// and planting enclose the hotel garden, leaving the public edge open.
function forecourt(a,root,leaves){
  const { K }=a;
  const g=K.anchor(root,'Merkez Han forecourt'), b=shipyard(K,g);
  const stones=[0xb8b2a4,0xa9a497,0xc8bcab,0xc5bdac,0xb3aea3];
  for(let j=0;j<60;j++)for(let i=0;i<57;i++){
    const x=52.4+i*.523, z=-.255-j*.3;
    if(x>80.3&&z< -14)continue;
    const band=(i+j%5)%12===0;
    b.box(band?0x99958d:stones[Math.floor(scatter(i,j,32)*5)],x,-.009,z,.518,.029,.296);
  }
  for(let i=0;i<13;i++) {
    const z=-19.83-i*1.893,x=74.72-.108*(z+19);
    b.post(0x3f3c39,x,.441,z,.125,.879);
    b.post(0x927858,x,.892,z,.128,.043);
    b.box(0x354e46,68.19,1.23,z,.144,2.46,1.9,[0,.012,0]);
    b.box(0x545146,68.03,1.24,z+.892,.22,2.48,.128);
  }
  for(let i=0;i<7;i++){
    b.box(0x365245,66.93-i*1.697,1.234,-18.91,1.7,2.47,.145);
    b.box(0x574d40,67.76-i*1.697,1.24,-18.84,.115,2.49,.185);
  }
  for (const x of [78.1,91.4,104.7]){
    b.post(0x4a4038,x,2.4,-1.451,.078,4.8);
    b.post(0x7e705c,x,4.766,-1.451,.27,.141);
    K.egg(g,K.m.gasGlow,x,4.59,-1.45,.14,.142,.14,8);
  }
  for (const x of [81.84,90.96,102.74,109.62]){
    const z=-14.29;
    a.cyl(g,granite,x,.521,z,.409,1.026,{segs:14,top:.624});
    K.cylOn(g,K.m.bark,x,.953,z,.069,1.264,8);
    for(let j=0;j<7;j++)K.egg(g,leaves[j%3],x+.315*Math.cos(j*2.4),1.907+.12*j,z+.378*Math.sin(j*2.4),.536,.535,.46,8);
  }
  quayWorks(a,g);
  K.boxOn(g,K.m.ashlar,104.29,0,-8.192,16.5,.535,10.23);
  a.box(g,oak,104.29,.592,-8.192,16.5,.13,10.23);
  for(let i=6;i<14;i++){
    const x=84.73+i*2.062;
    a.box(g,oak,x,1.592,-3.149,2.024,2.112,.197);
    for(let j=-5;j<=5;j++)a.box(g,'#835E49',x+.18*j,1.61,-3.003,.084,2.106,.151);
    a.box(g,slate,x,.316,-2.657,2.021,.632,.749);
    for(let j=-3;j<=3;j++){
      const h=.51+.45*scatter(i,j,11);
      K.egg(g,leaves[Math.floor(4*scatter(i,j,26))],x+j*.283,.578+h,-2.776+.107*scatter(i,j),.34,h,.324,7);
    }
  }
  for(const [x,z,r] of [[98.32,-8.23,1.74],[102.44,-8.61,1.944],[106.87,-8.09,2.061],[110.51,-8,1.26]]){
    K.cylOn(g,K.m.walnut,x,.654,z,.057,2.999,10);
    K.cyl(g,K.m.linen??K.mat(lime),x,3.47,z,r,.682,10,.079);
    for(let j=0;j<10;j++){
      const angle=j*Math.PI/5;
      b.pipe(0x9c876b,[x,3.8,z],[x+r*Math.sin(angle),3.125,z+r*Math.cos(angle)],.018);
    }
    K.cylOn(g,K.m.walnut,x,.654,z,.12,.694,10);
    K.cyl(g,K.m.walnut,x,1.382,z,.692,.084,20);
    for(const d of sides){
      const chair=a.anchor(g,'Cafe chair',x+d*.997,.656,z+.17*d,-d*1.747);
      a.box(chair,lime,0,.435,0,.477,.079,.461);
      for(const u of sides)for(const v of sides)a.box(chair,oak,.197*u,v<0?.442:.211,.197*v,.038,v<0?.883:.42,.038);
      for(const h of [.69,.823])a.box(chair,sage,0,h,-.2,.467,.109,.042);
      if(d===1||x<101){
        a.cyl(g,lime,x+d*.46,1.432,z,.089,.021,{segs:12});
        a.cyl(g,'#B28350',x+d*.46,1.489,z,.037,.095,{segs:12,top:.052});
      }
    }
  }
  for(const spec of [[66.2,-24,7.09,2.61,31,0],[62.7,-30.16,6.07,2.45,38,0],
    [66.2,-37.46,5.4,2.17,50,0],[77.1,-40.14,6.33,2.31,32,0]])tree(a,g,leaves,...spec);
  b.finish();
}

export function quayCorners(K, bank, extended=false, openView=false) {
  const root = K.anchor(bank,'Quay corners'), a = createSheetAtlas(K,{width:1536});
  umbrellaWalk(a,root);
  marketRow(a,root);
  lane(a,root,true,openView);
  lane(a,root,false,extended);
  cafeReturn(a,root);
  cornerShop(a,root,-58.71,-37.44,true);
  cornerShop(a,root,59.02,-20.83,false);
  for (const set of [[-55.89,-19.96,.16],[-56.27,-23.29,-.33],[56.48,-27.93,1.33],[60.86,-27.24,1.002]])
    teaTable(a,root,...set);
  for (const [x,z] of [[-62.53,-21.16],[-62.61,-36.62],[54.04,-22.7],[61.53,-34.52]]) {
    a.cyl(root,slate,x,.248,z,.143,.496,{segs:8,top:.109});
    a.cyl(root,slate,x,1.725,z,.074,2.632,{segs:8,top:.051});
    a.cyl(root,oak,x,3.042,z,.092,.17,{segs:8,top:.197});
    K.egg(root,K.m.gasGlow,x,3.311,z,.204,.248,.204,8);
    a.cyl(root,slate,x,3.537,z,.259,.147,{segs:8,top:.055});
  }
  const leaves = ['#43583C','#586C46','#728151','#87905A'].map(c =>
    K.mat(c,.93,0,{bumpMap:K.tex.foliage,bumpScale:.044}));
  for (const spec of [
    [15.97,-41.31,6.37,2.41,31,1],[35.18,-33.86,6.69,2.12,3,-1],
    [24.77,-33.91,7.23,2.26,5,-1],[-1.42,-33.95,5.21,1.87,18,1],
    [-61.16,-6.69,4.53,1.82,11,1],[-60.38,-15.42,7.46,2.59,27,1],
    [-61.14,-28.68,6.05,1.99,19,1],[-56.67,-33.91,4.27,1.67,7,0],
    [56.05,-15.08,5.67,2.03,6,1],
    [59.18,-29.88,7.33,2.57,18,-1],[56.13,-37.51,8.04,2.82,4,1],
    [60.17,-40.96,5.89,1.89,21,0],
  ]) tree(a,root,leaves,...spec);
  for(const x of [4.57,7.63,12.2,17.63,20.7,28.83,31.1,40.1,42.47,48.66])
    teaTable(a,root,x,-33.74,1.46+.26*scatter(x,2));
  forecourt(a,root,leaves);
  a.finish();
  K.applyShadowDefaults(root);
  K.bakeStaticGroup(root);
  return root;
}
