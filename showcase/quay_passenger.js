/** East of Merkez Han. Relative bays and landscaping follow Enea's ground
 * plan and seaward photographs. Quay lines are straightened for this cut.
 * https://www.enea.ch/wp-content/uploads/2025/02/Groundfloor-scaled.jpg
 * https://www.enea.ch/wp-content/uploads/2025/02/The-Peninsula-Istanbul-Terrace-2.jpg
 */
import { shipyard, paint } from '../src/library/ship_geometry.js';
import { scatter } from '../src/library/arch/geometry.js';
import { createSheetAtlas } from '../src/library/streetscape/atlas.js';
import { fitText } from '../src/library/streetscape/lettering.js';
import { move, rgb } from '../src/library/streetscape/raster.js';
import { ciniliHan } from './quay_tiles.js';
import { LONG_QUAY } from '../src/library/karakoy.js';

const stone=0xe6dfd3,cap=0xf3eee3,cream=0xfff6e3,iron=0x383a37,green=0x155143;
const teak=0x956748,slate=0x575a59,bronze=0x8d7957;
const around=[-1,1], centre=147.5;
const mix=(i,j)=>[0x374f32,0x4a6439,0x607543,0x71844c,0x809153][Math.floor(scatter(i,j,19)*5)];

function nameboard(a,g,s,x,y,z,w,h){
  const title=fitText('grotesque',s,w*.939,{cap:h*.667,tracking:.076});
  const face=a.face(w,h,p=>{
    const color=rgb('#F3EEE3');
    p.each(()=>color);
    p.text(move(title.contours,(w-title.width)/2,(h+title.cap)/2),'#282A2A');
  },{ppm:64});
  a.box(g,'#F3EEE3',x,y,z,w,h,.07,{faces:{pz:face}});
}

function cafe(b,x,y,z,r,color,occupy){
  b.post(teak,x,y+1.306,z,.042,2.612);
  const sq=(s)=>[[x-s,z-s],[x+s,z-s],[x+s,z+s],[x-s,z+s]];
  b.loft(color,[[y+2.236,sq(r)],[y+2.308,sq(r)],[y+2.65,sq(.146*r)]]);
  b.post(bronze,x,y+2.681,z,.058,.107);
  b.post(iron,x,y+.367,z,.069,.728);
  b.post(0xd4ba8e,x,y+.747,z,.527,.049);
  for(const d of around){
    const u=x+.839*d;
    occupy?.(u,y,z,-d*Math.PI/2);
    b.box(teak,u,y+.437,z,.405,.062,.461);
    for(const i of around)for(const j of around)b.box(iron,u+i*.164,y+.206,z+j*.176,.033,.412,.034);
    b.box(0x376456,u+d*.19,y+.663,z,.066,.459,.457);
    b.post(cream,x+d*.31,y+.786,z,.095,.027);
    b.post(0xac793c,x+d*.31,y+.853,z,.048,.114);
  }
}

function tree(b,x,z,h,seed,base=.08){
  const fork=h*.54;
  b.pipe(0x574439,[x,base,z],[x+.065,base+fork,z+.04],.085+.007*h);
  for(let j=0;j<6;j++){
    const r=h*(.143+.082*scatter(seed,j,13)), a=2.4*j+seed;
    const u=x+Math.cos(a)*h*.183,v=z+Math.sin(a)*h*.154;
    const y=base+h*(.588+.19*scatter(j,seed,82));
    b.pipe(0x624b38,[x+.044,base+fork*.71,z],[u,y,v],.045);
    b.ball(mix(j,seed),u,y,v,1.15*r,r,1.04*r,[.1,a,.02]);
  }
  b.ball(mix(seed,52),x,base+h*.831,z,h*.235,h*.18,h*.225);
}

function garden(b,x,z,w,d,seed,y=.077){
  b.box(0xb6ad98,x,y+.075,z,w,.15,d);
  b.box(0x62704a,x,y+.166,z,w-.16,.06,d-.16);
  for(let j=0;j<Math.ceil(w*d*.66);j++){
    const u=x+(w-1.14)*(scatter(seed,j,12)-.5),v=z+(d-1.02)*(scatter(seed,j,22)-.5);
    const r=.25+.5*scatter(j,seed,33);
    b.ball(mix(j+seed,37),u,y+.175+.48*r,v,r,r*.733,r*.843,[0,j,.04]);
    if(j%7===1)b.ball(j%3?0xb59289:0xe7d8ba,u+.111,y+.185+1.18*r,v,.118,.114,.144);
  }
}

function clockTower(K,g){
  const tower=K.anchor(g,'Yolcu Salonu saat kulesi',centre+3.42,0,-34.18);
  const b=shipyard(K,tower);
  b.box(0x293639,0,24.51,0,3.71,15.84,3.71);
  for(let i=0;i<4;i++){
    const s=K.anchor(tower,'Saat',0,0,0);
    s.rotation.y=i*Math.PI/2;
    const f=shipyard(K,s);
    for(let k=0;k<5;k++)f.box(cap,(k-2)*.994,24.47,1.969,.234,16.42,.305);
    for(const h of [18.23,21.7,25.1,28.6,32.35])f.box(stone,0,h,1.935,4.197,.25,.234);
    f.box(iron,0,30.399,2.164,3.032,3.044,.128);
    f.box(cream,0,30.399,2.245,2.857,2.857,.066);
    for(let j=0;j<12;j++){
      const a=Math.PI*j/6;
      f.box(iron,1.22*Math.sin(a),30.399+1.22*Math.cos(a),2.301,.058,j%3?.212:.362,.079,[0,0,-a]);
    }
    for(const [angle,len] of [[-1.021,.796],[1.071,1.149]])
      f.pipe(iron,[0,30.399,2.386],[len*Math.sin(angle),30.399+len*Math.cos(angle),2.386],.064);
    for(const h of [32.93,33.38,36.21])f.box(iron,0,h,2.196,4.464,.05,.042);
    for(let j=-3;j<=3;j++){
      f.post(iron,.73*j,32.973,2.21,.026,.86);
      f.post(iron,.73*j,35.91,2.21,.025,.64);
    }
    f.finish();
  }
  for(const y of [32.53,35.504])b.box(cap,0,y,0,4.64,.221,4.64);
  for(const i of around)for(const j of around)b.box(cap,i*.803,34.016,j*.803,.454,2.874,.454);
  b.post(iron,0,39,0,.068,6.97);
  b.finish();
}

// Local room boxes return under the lintels, leaving a clear sightline
// through the two-storey loggia. Layouts interpret the hotel's terrace bays.
function loggia(K,hall,b,x,y,h,i,light){
  const floor=y-h*.5,back=-4.31,accent=[0xa36343,0x334c4b,0xaf9370,0x5b706a][i%4];
  const pane=K.mat('#82AFBD',.21,.07,{transparent:true,opacity:.17+light*.084,depthWrite:false});
  K.box(hall,pane,x,y,-.779,3.85,h,.036).name='loggiaGlass';
  b.box(light<.35?0x997b5d:0x7c6b59,x,y,back,4.13,h,.16);
  b.box(0xb99b73,x,floor,-2.5,4.17,.12,3.62);
  b.box(0xb5a88f,x,y+h/2,-2.5,4.17,.13,3.64);
  b.box(0x966f4e,x+1.969,y,-2.55,.16,h,3.64);
  b.box(0xdecead,x-.23,floor+1.53,-4.192,1.784,1.04,.065);
  b.box(accent,x-.23,floor+1.53,-4.15,1.64,.924,.04);
  const u=x+(light-.5)*1.31;
  if(y<11){
    b.post(bronze,u,floor+.41,-2.016,.07,.72);
    b.post(cream,u,floor+.781,-2.016,.536,.078);
    for(const sign of around){
      const seat=u+.829*sign;
      b.box(slate,seat,floor+.245,-2.016,.364,.403,.418);
      b.box(accent,seat,floor+.48,-2.016,.529,.139,.556);
      b.box(accent,seat+sign*.239,floor+.714,-2.016,.084,.533,.564);
      b.post(cream,u+sign*.287,floor+.853,-2.03,.109,.067);
    }
    if(i%2)b.post(green,u,floor+.961,-2.016,.068,.298);
  }else{
    b.box(accent,x,floor+.326,-2.462,2.16,.54,.877);
    b.box(accent,x,floor+.68,-2.834,2.187,.67,.16);
    for(const side of around)b.box(side>0?bronze:cream,x+side*.676,floor+.753,-2.617,.526,.357,.178,[-.25,0,0]);
    b.post(teak,x,floor+.292,-1.47,.307,.468);
    b.post(cream,x,floor+.539,-1.47,.412,.049);
  }
  const drop=h-2.175+.21*light;
  b.post(bronze,u,y+(h-drop)/2,-1.926,.018,drop+.03);
  b.post(i%3===0?teak:bronze,u,floor+h-drop,-1.926,.276,.196);
  b.ball(cream,u,floor+h-drop-.1,-1.926,.155,.111,.155);
}
function passengerHall(a,g){
  const {K}=a, hall=K.anchor(g,'Karaköy Yolcu Salonu',centre,0,-11.52), b=shipyard(K,hall);
  b.box(stone,0,8.41,-16.85,53.34,16.82,25.08);
  b.box(cap,0,16.72,-14.65,54.38,.334,29.65);
  b.box(cap,0,15.97,-.119,54.17,1.704,.424);
  nameboard(a,hall,'THE PENINSULA',0,16.11,.138,11.36,1.231);
  b.box(0x394643,0,17.014,-14.663,52.85,.262,28.817);
  const width=54/13;
  // Deep window bays and projecting balconies over the dining loggia.
  for(let i=0;i<13;i++){
    const x=(i-6)*width;
    for(const v of [.14,4.024,10.934,15.134])b.box(0x504b45,x,v,-1.34,width-.056,.412,1.05);
    for(const [y,h] of [[2.039,3.576],[7.412,6.411],[13.114,3.557]]){
      const light=scatter(i,Math.round(10*y),123);
      loggia(K,hall,b,x,y,h,i,light);
      // Afternoon sky above the transom, drapes and shaded lower panes.
      b.box(light<.56?0x546e74:0x60787b,x,y+.408*h,-.734,width-.41,.147*h,.045);
      for(const side of around){
        const folds=1+Math.floor(scatter(i,side,Math.round(y))*4);
        for(let j=0;j<folds;j++)b.box(j%2?0x947f6a:0xafa692,x+side*(1.734-.146*j),y-.079*h,-.706,.154,.791*h,.059);
      }
      for(let k=-1;k<=1;k++)b.box(iron,x+k*.91,y,-.705,.067,h,.098);
      for(const side of around){
        b.box(iron,x,y+side*h*.302,-.715,width-.28,.076,.135);
        if(y>6&&y<10)b.box(bronze,x+side*1.364,y-1.486,-.672,.039,3.25,.07);
      }
    }
    b.box(cap,x,11.086,-.008,width-.124,.252,1.816);
    b.box(green,x,14.512,.206,width-.292,.142,2.127,[.347,0,0]);
    b.box(0x10483c,x,14.025,1.209,width-.304,.308,.082);
    b.box(iron,x,12.123,.865,width-.281,.078,.072);
    for(let k=-8;k<=8;k++)b.post(iron,x+k*.213,11.651,.853,.021,.943);
    for(const side of around)b.box(iron,x+side*1.836,12.123,.072,.063,.072,1.592);
    if(i%2===1){
      b.post(bronze,x,4.596,.917,.081,.778);
      b.post(cream,x,4.987,.917,.534,.062);
      for(const s of around){
        b.box(teak,x+s*.876,4.457,.917,.459,.496,.556);
        b.box(0xcaba9f,x+s*.876,4.733,.917,.468,.081,.558);
        b.box(teak,x+s*1.078,4.926,.917,.096,.512,.555);
      }
      if(i===1||i===9){
        b.post(teak,x,5.644,.917,.04,2.79);
        b.post(cream,x,6.776,.917,1.197,.136);
        b.post(cream,x,6.89,.917,.801,.096);
      }
    }
    if(i%2===0){
      b.box(0x9c8260,x,4.495,1.963,1.827,.477,.637);
      for(let j=-2;j<=2;j++)b.ball(mix(i,j),x+.31*j,4.843,1.977,.345,.398,.316);
    }
  }
  for(let j=0;j<=13;j++){
    const x=width*(j-6.5);
    b.box(cap,x,9.535,-.315,j===0||j===13?.645:.391,11.786,1.263);
    b.box(stone,x,1.977,-.31,.415,3.878,1.325);
  }
  b.box(stone,0,4.038,.901,54.5,.328,3.595);
  b.box(iron,0,5.243,2.62,54.43,.071,.082);
  for(let i=-30;i<=30;i++)b.post(iron,i*.9,4.686,2.62,.026,1.113);
  // Clear glass at the sides, stepped bookends and the upper steel pavilion.
  for(const d of around){
    b.box(cap,d*26.933,8.47,-14.669,.296,16.822,29.445);
    for(let i=0;i<7;i++){
      const z=-2.35-i*4.062;
      b.box(0xe1dccd,d*27.15,8.37,z,.32,16.719,3.877);
      for(let j=0;j<4;j++){
        const y=2.16+j*3.91;
        b.box(paint.glass,d*27.364,y,z,.135,2.728,2.561);
        b.box(iron,d*27.45,y,z,.075,2.734,.081);
        b.box(cap,d*27.488,y-1.423,z,.313,.14,2.94);
        b.box(iron,d*27.415,y+.67,z,.043,.082,2.562);
      }
    }
    b.box(0xaaa799,d*21.6,18.313,-20.826,7.71,2.67,8.709);
    b.box(cap,d*21.6,19.721,-20.826,7.896,.198,8.92);
  }
  for(const x of [-21.6,21.6]){
    for(let i=-6;i<=6;i++)b.box(0x756f69,x+i*.469,18.46,-16.417,.326,1.378,.123);
  }
  b.box(0x263d3e,0,18.534,-15.316,36.29,3.31,12.47);
  for(let i=-12;i<=12;i++)b.box(0x896d50,i*1.491,18.543,-9.038,.078,3.294,.116);
  b.box(iron,0,20.223,-15.34,36.921,.186,13.121);
  for(let i=-1;i<=1;i++){
    b.box(0x566f70,i*8.23,20.45,-16.4,7.893,.28,3.73);
    for(let j=-4;j<=4;j++)b.box(0x857f70,i*8.23+j*.872,20.61,-16.4,.064,.081,3.784);
  }
  for(let i=-5;i<=5;i++)cafe(b,i*4.119,17.15,-4.49,1.615,green);
  for(let i=-4;i<=4;i++)garden(b,i*5.82,-1.39,5.81,1.646,i+32,17.11);
  for(let i=-5;i<=5;i++)tree(b,4.331*i,-1.39,1.83+.683*scatter(i,91),53+i,17.2);
  // Kemankeş Caddesi. Set the entrance back between the shop windows.
  for(let j=-6;j<=6;j++){
    const x=j*width;
    const entrance=Math.abs(j)<=1;
    for(let k=0;k<4;k++){
      const y=2.075+3.904*k;
      b.box(k?0x47636b:paint.glass,x,y,-29.431,k?2.55:3.674,k?2.25:3.66,.206);
      b.box(iron,x,y,-29.566,.08,k?2.26:3.66,.074);
      b.box(iron,x,y+.698,-29.555,k?2.51:3.72,.085,.043);
    }
    b.box(entrance?bronze:green,x,3.935,-30.037,width-.041,.173,entrance?2.26:1.43,entrance?null:[-.245,0,0]);
    if(entrance)for(const u of around)b.post(bronze,x+1.969*u,1.929,-30.999,.064,3.857);
  }
  b.finish();
  clockTower(K,g);
}

// A step in the sea wall carries the pool, dining terrace and garden.
// The rail turns back to the works fence at the end of the public walk.
function gardenWall(b){
  const {east,gardenWest:x0,gardenFront:z}=LONG_QUAY;
  const w=east-x0, x=(east+x0)/2;
  b.box(0x555849,x,-4.174,z/2,w,8.393,z);
  for(let i=0;i<68;i++){
    const u=x0+(i+.5)*w/68;
    for(const [y,h,c] of [[-.39,.88,i%3?0xc7b9a5:0xb6aa97],[-1.028,.418,0x8f8372],[-1.519,.557,0x4c5c49],[-2.786,1.973,0x334443]])
      b.box(c,u,y,z,w/68-.012,h,.153);
    b.post(iron,u,.616,z-.7,.024,1.088);
    b.box(cap,u,.063,z-.267,w/68-.013,.094,.783);
  }
  for(const h of [.192,1.164]){
    b.box(slate,x,h,z-.69,w,.045,.046);
    b.box(slate,x0+.164,h,(z-.69)*.5,.043,.047,z-.69);
  }
  for(let i=0;i<=6;i++)b.post(iron,x0+.164,.616,i*(z-.69)/6,.028,1.094);
  for(const x of [119.4,175.7]){
    for(const s of around){
      const u=x+s*.327;
      b.pipe(iron,[u,-2.913,z+.34],[u,.453,z+.34],.037);
      b.pipe(iron,[u,.453,z+.34],[u,.453,z-.189],.037);
      b.post(iron,u,.263,z-.189,.037,.38);
    }
    for(let i=0;i<10;i++)b.box(bronze,x,.027-i*.288,z+.34,.682,.052,.134);
  }
}

function pergola(b,x,z,span){
  const oak=0x765039;
  b.box(0xb4987e,x,.093,z,span+.17,.106,3.344);
  for(const d of around){
    b.box(oak,x,2.863,z+d*1.448,span+.135,.246,.174);
    b.box(oak,x+d*span*.5,2.859,z,.175,.244,3.01);
    for(const side of around)b.box(oak,x+side*span/2,1.469,z+d*1.448,.149,2.797,.154);
  }
  const count=Math.ceil(span/.22);
  for(let i=0;i<count;i++)b.box(teak,x+span*((i+.5)/count-.5),2.999,z,.118,.143,3.169);
  for(const d of around){
    b.box(oak,x,.346,z+d*1.004,span-.439,.433,.509);
    b.box(cream,x,.599,z+d*1.004,span-.431,.129,.523);
    b.box(0xd4caaf,x,.814,z+d*1.218,span-.434,.443,.098);
  }
  b.box(teak,x,.469,z,span*.7,.176,.686);
  for(const s of around)b.box(iron,x+s*span*.253,.262,z,.074,.262,.53);
}

function poolDeck(b){
  // Fine transverse teak planks, inset water, pale coping and two ladder rails.
  for(let j=0;j<57;j++)b.box(j%4?0xad8865:0xb9916e,108.6,.077,.229+j*.146,23.52,.102,.141);
  b.box(cream,108.62,.132,5.241,21.27,.06,5.606);
  b.box(0x689ea5,108.62,.166,5.241,20.57,.016,4.999);
  for(let j=0;j<122;j++)b.box(j%4?0x99c3c0:0xb9d7cb,98.7+19.8*scatter(j,24),.176,
    2.91+4.64*scatter(j,34),.077+.45*scatter(j,82),.007,.027,[0,.2*Math.sin(j),0]);
  for(const x of [98.96,118.17])for(const side of around){
    const u=x+side*.288;
    b.post(slate,u,.456,2.317,.033,.611);
    b.post(slate,u,.463,3.062,.033,.599);
    b.pipe(slate,[u,.757,2.317],[u,.757,3.062],.034);
  }
  for(let i=0;i<8;i++){
    const x=98.62+i*2.78;
    b.post(teak,x,1.415,-.51,.043,2.79);
    b.post(cream,x,2.582,-.51,1.211,.122);
    b.post(cream,x,2.694,-.51,.851,.112);
    for(const s of around){
      const u=x+s*.542;
      b.box(teak,u,.312,.518,.766,.162,1.986);
      b.box(cream,u,.443,.876,.744,.142,1.251);
      b.box(stone,u,.632,-.079,.739,.135,.821,[.527,0,0]);
      if((i+s)%3===0)b.box(green,u,.531,1.19,.703,.049,.284);
    }
  }
}

function gardenPassage(b,x,w){
  // Glazed link and remnant street frontage between the historic buildings.
  b.box(0x254042,x,1.972,-27.38,w,3.883,3.93);
  b.box(slate,x,3.974,-27.38,w,.206,4.406);
  for(let j=-3;j<=3;j++){
    b.box(0x718687,x+j*1.05,4.093,-27.38,.994,.059,3.926);
    b.box(bronze,x+j*1.05,1.951,-25.388,.057,3.87,.093);
  }
  for(const z of [-20.62,-33.35,-38.52]){
    for(const s of around)garden(b,x+s*w*.297,z,w*.332,4.988,z+s+x);
    tree(b,x+.27*w,z,5.8+scatter(z,x)*1.91,Math.floor(x+z));
  }
  b.box(iron,x,1.705,-40.461,w,.147,.142);
  for(let j=0;j<36;j++)b.box(iron,x+((j+.5)/36-.5)*w,.896,-40.46,.041,1.747,.054);
}

function waterfrontGardens(K,parent,occupy){
  const b=shipyard(K,K.anchor(parent,'Rıhtım bahçesi'));
  gardenWall(b);
  const {east,gardenWest,gardenFront}=LONG_QUAY;
  const mid=(east+gardenWest)/2;
  b.box(0xcac1ab,mid,.041,(gardenFront-1.63)/2,east-gardenWest,.061,gardenFront+1.63);
  b.box(0x746c63,mid,.065,-.743,east-gardenWest,.041,1.659);
  b.box(0x81796e,centre,.083,-.364,3.778,.036,17.411);
  poolDeck(b);
  gardenPassage(b,115.64,9.06);
  gardenPassage(b,178.94,8.46);
  for(const [i,x] of [115.56,123.16,131.91,140.31,154.61,163.19,171.36,179.96,188.48,197.27].entries()){
    garden(b,x,-4.445,6.544,4.387,i+3);
    for(const side of around){
      b.box(0x526337,x+.13*side,.349,-4.45+side*1.971,6.347,.576,.392);
      for(let j=-7;j<=7;j++){
        const r=.149+.178*scatter(i,j,side);
        b.ball(mix(j+side,27),x+j*.419,.548,-4.45+side*1.971,.276,r,.26);
      }
    }
    tree(b,x-1.613,-4.96,4.713+scatter(17,i)*3.147,i+34);
    tree(b,x+1.713,-3.736,3.282+scatter(31,i)*2.525,i+93);
    b.post(iron,x+3.466,1.562,-1.94,.058,3.125);
    b.post(cream,x+3.466,3.223,-1.94,.136,.268);
    b.post(iron,x+3.466,3.379,-1.94,.264,.068);
    if(i===0||i>=7){
      garden(b,x,-11.787,5.831,6.268,i+81);
      tree(b,x+.87,-11.913,6.476,i+52);
    }
  }
  for(const [i,x] of [124.42,132,139.7,155.53,163.17,170.91].entries()){
    cafe(b,x,.083,1.982,1.487,green,i===4?null:occupy);
    if(i%3===0)pergola(b,x,5.851,3.917);
    else cafe(b,x+.522,.081,6.125,1.825,green,i===1||i===4?occupy:null);
    const u=x+(i<3?-3.366:3.366);
    garden(b,u,4.19,2.434,7.241,i+111);
    tree(b,u,2.84,4.746+scatter(i,21),94+i);
  }
  for(const x of [143.344,151.656,177.981,185.104]){
    garden(b,x,4.19,3.31,7.579,x);
    tree(b,x,4.712,5.042,x);
  }
  for(const x of [181.424,194.915])cafe(b,x,x>190?.142:.073,5.93,1.418,green);
  b.box(0x738652,194.822,.108,4.327,14.764,.068,7.885);
  pergola(b,190.17,3.06,3.33);
  // Kemankeş kerb, service access, pavement joints and black cast posts.
  const length=east-111.16, x=east-length/2;
  b.box(0x797871,x,.009,-43.686,length,.023,1.814);
  for(let j=0;j<64;j++){
    const u=111.16+length*(j+.5)/64;
    b.box(j%3?0xc2b8a9:0xb7ab9c,u,.04,-41.964,length/64-.014,.085,1.663);
    if(j%3===1){
      b.post(iron,u,.461,-42.546,.082,.781);
      b.post(bronze,u,.797,-42.546,.083,.046);
    }
  }
  b.finish();
}

export function passengerQuay(K,bank){
  const g=K.anchor(bank,'Kemankeş waterfront');
  const a=createSheetAtlas(K);
  passengerHall(a,g);
  ciniliHan(K,g);
  const seats=[];
  waterfrontGardens(K,g,(...seat)=>seats.push(seat));
  a.finish();
  const leaves=K.mat('#FFFFFF',.946,0,{bumpMap:K.tex.foliage,bumpScale:.044});
  g.traverse(o=>{
    if(o.isInstancedMesh && o.name.endsWith('.dome'))o.material=leaves;
  });
  K.applyShadowDefaults(g);
  K.bakeStaticGroup(g);
  const gardenSeats=seats.map(([x,y,z,yaw])=>{
    const chair=K.anchor(g,'Garden chair',x,y,z);
    chair.rotation.y=yaw;
    return chair;
  });
  return {root:g,gardenSeats};
}
