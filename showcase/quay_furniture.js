/** The western café return and the approaches to the pier. Dimensions in
 * metres, bank-local. Ground locations follow the existing paving and planters.
 */
import { shipyard } from '../src/library/ship_geometry.js';
import { createSheetAtlas } from '../src/library/streetscape/atlas.js';
import { stream, move, rectPath } from '../src/library/streetscape/raster.js';
import { fitText } from '../src/library/streetscape/lettering.js';
import { drawEmblem } from '../src/library/streetscape/emblems.js';

const iron='#38433D',wood='#87563A',white='#EEE9D5',brass='#BD965B';
const sides=[-1,1],west=-Math.PI/2;

// A slatted folding steel chair, nominally 42 cm across when open.
// https://www.desertriver.com/wp-content/uploads/2021/06/Fermob-technical-booklet-2021-LR.pdf#page=74
function folded(a,g,z,paint){
  const chair=a.anchor(g,'Folded chair',z,0,.61);
  for(const s of sides){
    const x=s*.19;
    a.rod(chair,iron,[x,.008,.073],[x,.927,-.128],.013,{segs:7});
    a.rod(chair,iron,[x*.89,.008,-.062],[x*.89,.524,.023],.013,{segs:7});
    a.rod(chair,iron,[x*.85,.155,.044],[x*.85,.569,.002],.013,{segs:7});
    for(const d of [-.062,.073])a.box(chair,iron,x*(d<0?.89:1),.014,d,.033,.028,.036);
    a.rod(chair,brass,[x*.8,.39,-.01],[x*1.08,.39,-.01],.014,{segs:7});
  }
  for(let j=0;j<5;j++)a.box(chair,paint,0,.193+.076*j,.052-.008*j,.369,.065,.019).rotation.x=-.102;
  for(let j=0;j<2;j++)a.box(chair,paint,0,.786+.095*j,-.089-.02*j,.421,.081,.024).rotation.x=-.216;
  a.box(chair,iron,0,.099,.052,.378,.023,.02);
}

// Open moulded crate with hand holes and a partly returned set of empties.
// https://www.intech-world.com/dateien/pdfs/Katalog_TUERKISCH_2025_WEB.pdf?m=1758198897#page=24
function crate(a,g,u,y,z,paint,full){
  const c=a.anchor(g,'Returns',u,y,z);
  a.box(c,paint,0,.012,0,.399,.024,.299);
  for(const s of sides){
    for(const h of [.071,.134,.232]){
      a.box(c,paint,0,h,s*.142,.397,.028,.015);
      a.box(c,paint,s*.191,h,0,.016,.028,.284);
    }
    for(const x of [-.19,-.094,0,.094,.19]){
      const h=x?.225:.124;
      a.box(c,paint,x,h/2+.01,s*.141,.017,h,.017);
    }
    for(const v of [-.075,.075])a.box(c,paint,s*.19,.123,v,.017,.23,.017);
  }
  if(full)for(let j=-2;j<=2;j++)for(let i=-1;i<=1;i++){
    if((i*3+j)%4===0)continue;
    a.lathe(c,(i+j)%3?'#285A49':'#70472B',[[0,0],[.031,.002],[.031,.147],
      [.017,.174],[.014,.224],[.017,.226],[.017,.239],[.009,.239],[.009,.2],[0,.2]],
      j*.072,.024,i*.081,{segs:8});
  }
}

function service(a,root){
  const g=a.anchor(root,'Café service',-54.05,.034,-21,west);
  folded(a,g,-1.39,'#7F9A88');
  folded(a,g,-1.86,'#B25144');
  // Keep the folded frames, bottles and legs outside the projecting sill.
  crate(a,g,-2.331,0,.715,'#A33930',false);
  crate(a,g,-2.331,.246,.715,'#96332A',true);
  crate(a,g,-2.78,0,.681,'#3F6D60',true);
  const table=a.anchor(g,'Tea tray',-.63,0,.779);
  for(const i of sides)for(const j of sides)a.box(table,wood,i*.256,.388,j*.182,.038,.776,.038);
  a.box(table,wood,0,.769,0,.614,.054,.479);
  a.box(table,wood,0,.223,0,.528,.034,.386);
  a.lathe(table,brass,[[0,0],[.203,0],[.219,.028],[.214,.031],[.197,.008],[0,.008]],
    -.034,.796,0,{segs:20});
  for(const [x,z] of [[-.139,.059],[.047,.093],[-.057,-.091]]){
    a.cyl(table,white,x,.813,z,.077,.018,{segs:11,top:.079});
    a.lathe(table,'#823623',[[0,0],[.032,0],[.037,.027],[.025,.071],[.036,.102],[0,.102]],
      x,.822,z,{segs:10});
    a.cyl(table,brass,x,.925,z,.036,.004,{segs:10});
    a.rod(table,'#B0ADA2',[x-.035,.828,z+.041],[x+.076,.83,z+.065],.004,{segs:5});
  }
  const menu=a.anchor(root,'Tea menu',-54.755,.034,-18.625,-1.194);
  const panel=a.face(.528,.708,s=>{
    s.fill(rectPath(0,0,.528,.708),'#25413D');
    const text=fitText('casual','Çay',.389,{cap:.149});
    s.text(move(text.contours,(.528-text.width)/2,.201),white);
    s.line([[.068,.303],[.461,.29]],.011,'#C9A462');
    drawEmblem(s,'teaGlass',.264,.491,.241,{a:white,c:'#25413D'});
  },{ppm:292});
  for(const d of sides){
    const leaf=a.anchor(menu,'Menu face',0,.479,d*.116,d===1?0:Math.PI);
    leaf.rotation.x=-.22;
    a.box(leaf,wood,0,.05,0,.588,.769,.039,{faces:{pz:panel}});
    for(const i of sides){
      a.box(leaf,wood,.289*i,-.022,0,.042,.924,.054);
      a.box(leaf,wood,0,.05+i*.365,.009,.583,.042,.058);
    }
  }
  a.rod(menu,brass,[-.327,.927,0],[.327,.927,0],.023,{segs:8});
}

function bin(a,root,x){
  const g=a.anchor(root,'Quay litter basket',x,0,-1.45);
  a.cyl(g,iron,0,.054,0,.163,.108,{segs:16});
  a.lathe(g,'#292F2E',[[0,.091],[.156,.091],[.186,.618],[.171,.631],[.166,.606],
    [.147,.146],[0,.146]],0,0,0,{segs:16});
  for(let j=0;j<15;j++){
    const t=j*Math.PI*2/15;
    a.box(g,j%3?'#576A5C':'#49584F',.178*Math.sin(t),.361,.178*Math.cos(t),.061,.514,.025)
      .rotation.set(.057,t,0,'YXZ');
  }
  for(const h of [.147,.6])a.lathe(g,iron,[[.204,-.024],[.204,.024],
    [.164,.024],[.164,-.024],[.204,-.024]],0,h,0,{segs:18});
  for(const s of sides)a.box(g,iron,s*.186,.697,0,.023,.212,.035);
  a.lathe(g,iron,[[0,0],[.218,0],[.216,.029],[.154,.066],[0,.081]],0,.783,0,{segs:16});
}

function soil(b,x,z,seed,grille){
  const rand=stream(seed),pick=rand.pick;
  const loop=(u,v,r,t,turn)=>Array.from({length:6},(_,i)=>{
    const a=i*Math.PI/3,dx=r*Math.cos(a),dz=t*Math.sin(a);
    return [u+dx*Math.cos(turn)-dz*Math.sin(turn),v+dx*Math.sin(turn)+dz*Math.cos(turn)];
  });
  for(let j=0;j<63;j++){
    const u=x+rand.range(-.651,.651),v=z+rand.range(-.987,.987);
    const r=rand.range(.048,.149),t=r*rand.range(.42,.84),angle=rand()*6;
    b.loft(pick([0x584936,0x70583f,0x514537,0x5f4b3c,0x76624a]),
      [[.493,loop(u,v,r,t,angle)],[.502+.024*rand(),loop(u,v,r*.57,t*.67,angle)]]);
  }
  for(let j=0;j<38;j++){
    const u=rand.range(-.739,.739),v=rand.range(-1.074,1.074);
    if(Math.hypot(u,v)<(grille?.55:.231))continue;
    const r=rand.range(.034,.073),angle=rand()*6;
    b.loft(pick([0x9a8637,0x92954c,0x8c692d,0xab8d4d,0x676c34]),
      [[.497,loop(x+u,z+v,r,.021,angle)],[.51,loop(x+u,z+v,.84*r,.011,angle)]]);
    if(j%5)continue;
    for(let k=0;k<7;k++){
      const yaw=k*2.4,h=.047+rand()*.081;
      b.box(pick([0x73834d,0x5a682d,0x89934d]),x+u+.029*Math.sin(yaw),.487+h*.38,
        z+v+.029*Math.cos(yaw),.019,h,.008,[.51+rand()*.36,yaw,0,'YXZ']);
    }
  }
  if(grille)for(let i=0;i<24;i++){
    const t=i*Math.PI/12;
    b.box(0x514e43,x+.395*Math.sin(t),.534,z+.395*Math.cos(t),.021,.032,.275,[0,t,0]);
    for(const r of [.267,.518])b.box(0x45463c,x+r*Math.sin(t),.524,z+r*Math.cos(t),
      .266*r,.064,.021,[0,t,0]);
  }
}

export function quayFurniture(K,bank){
  const root=K.anchor(bank,'Promenade furniture');
  const a=createSheetAtlas(K,{width:512}),b=shipyard(K,root);
  service(a,root);
  for(const x of [-67.47,-60.56,-53.66,-27.69,26.54])bin(a,root,x);
  soil(b,-61.16,-6.69,11,true);
  soil(b,-60.38,-15.42,27,false);
  soil(b,-61.14,-28.68,19,true);
  soil(b,56.05,-15.08,6,false);
  b.finish();
  a.finish(root);
  return root;
}
