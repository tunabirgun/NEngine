/** Temporary enclosure outside Merkez Han, in the bank's coordinate frame.
 * Keep the return to the entrance open, but close the shore path up to the coping. */
import { fitText } from '../src/library/streetscape/lettering.js';
import { ellipse, move, rgb, rectPath } from '../src/library/streetscape/raster.js';
import { paint, shipyard } from '../src/library/ship_geometry.js';

const steel=0x667477, frame=0x618b9f, cream=0xede9da, ochre=0xe6ac3c;
const sides=[-1,1];

function office(b,x,floor,z,tint,hand){
  const y=.125+floor*2.698;
  const box=(c,u,v,w,...dims)=>b.box(c,x+hand*u,y+v,z+w,...dims);
  if(!floor)for(const i of sides)for(const j of sides)box(0x817868,2.83*i,-.059,1.23*j,.22,.132,.22);
  box(tint,0,1.348,0,5.98,2.54,2.68);
  for(const h of [.062,2.63]){
    box(frame,0,h,0,6.086,.124,2.754);
    box(0xd2d0c5,0,h+.056,0,5.953,.028,2.614);
  }
  for(const i of sides)for(const j of sides)box(frame,2.973*i,1.348,1.324*j,.119,2.597,.093);
  for(let i=-20;i<=20;i++){
    const u=.143*i;
    if(Math.abs(u+1.875)>.51 && Math.abs(u-.351)>.72 && Math.abs(u-1.97)>.64)
      box(0xc8c6bb,u,1.36,1.343,.024,2.389,.018);
    box(0xbabfba,u,2.693,0,.026,.023,2.598);
  }
  for(let j=-9;j<=9;j++)for(const s of sides)box(0xc0c5c1,s*2.997,1.346,.132*j,.021,2.545,.022);
  // Window reveals, a partly drawn blind and a fixed light in the steel door.
  for(const u of [.351,1.97]){
    box(cream,u,1.53,1.362,1.176,1.18,.049);
    box(paint.glass,u,1.53,1.394,1.044,1.054,.018);
    box(0x859398,u,1.982-.109*floor,1.414,1.057,.174+.218*floor,.014);
    box(cream,u,1.535,1.433,.052,1.11,.044);
    box(0xd6d9d1,u,.925,1.42,1.248,.058,.204);
  }
  box(steel,-1.875,1.192,1.362,.957,2.148,.06);
  box(0xdddcd2,-1.875,1.18,1.405,.867,2.07,.034);
  box(paint.glass,-1.875,1.731,1.438,.643,.597,.032);
  box(steel,-1.587,1.091,1.484,.156,.034,.063);
  if(floor){
    box(0xe6e2d4,-3.143,1.811,-.551,.264,.623,.832);
    box(0x8a928f,-3.28,1.811,-.551,.037,.514,.712);
    for(let j=-3;j<=3;j++)box(cream,-3.31,1.811+.071*j,-.551,.044,.024,.716);
    box(steel,-3.083,.868,-.859,.03,1.317,.04);
    box(steel,-3.034,.219,-.859,.133,.04,.04);
  }
  if(!floor)box(0x928c7f,-1.875,-.008,1.599,1.085,.242,.467);
}

function notice(a,g,x,y,z,width,height,bg,ink,rows,art=false){
  const pz=a.face(width,height,s=>{
    const color=rgb(bg);
    s.each(()=>color);
    const tall=height>1;
    if(tall){
      const mid=width/2;
      for(const h of [.085,height-.085])s.line([[.08,h],[width-.08,h]],.013,ink,{alpha:.55});
      if(art){
        // A small two-deck ferry drawn into the board, with a wake under its keel.
        s.fill([[[.42,1.346],[width-.41,1.346],[width-.68,1.532],[.644,1.532]]],ink);
        for(const [x,y,w,h] of [[.78,1.128,1.95,.188],[.97,.92,1.24,.18],[1.47,.695,.213,.224]]){
          s.fill(rectPath(x,y,w,h),ink);
          if(w>1)for(let i=0;i<Math.floor(w/.139);i++)s.fill(rectPath(x+.048+i*.139,y+.05,.079,.085),bg);
        }
        for(let j=0;j<3;j++)s.line(Array.from({length:49},(_,i)=>[.37+i*.057,1.638+j*.068+.023*Math.sin(i*.79)]),.018,ink);
        s.line([[2.368,.82],[2.474,.765],[2.601,.798]],.025,ink);
      }else{
        for(const i of [-1,0,1])s.fill(ellipse(mid+.095*i,.377-.057*(1-Math.abs(i)),.041),ink);
        s.line([[mid-.163,.477],[mid+.163,.477]],.022,ink);
      }
    }
    const line=art?.27:tall?.318:height;
    for(const [i,row] of rows.entries()){
      const t=fitText(tall?'grotesque':'condensed',row,width*.845,{cap:line*.66,tracking:.041});
      const cy=art?.414:tall?1.108:height/2;
      s.text(move(t.contours,(width-t.width)/2,cy+line*(i-(rows.length-1)/2)+t.cap/2),ink);
    }
  },{ppm:112});
  a.box(g,bg,x,y,z,width,height,.048,{faces:{pz}});
}

export function quayWorks(a,parent){
  const g=a.K.anchor(parent,'Karaköy Meydanı'), b=shipyard(a.K,g);
  const blue='#313A69', ivory='#F0EFE6';
  // The panels face west towards the arriving pedestrians. Leave a clear
  // inland passage between the back of the temporary cabins and the han.
  const end=a.anchor(g,'Rıhtım geçişi',80.6,0,0,-Math.PI/2);
  for(let i=0;i<5;i++){
    const z=-11.32+1.78*i;
    b.box(0x66737a,80.615,1.161,z,.091,2.287,1.78);
    b.box(steel,80.574,1.188,z-.88,.047,2.345,.065);
    b.box(0x8b8679,80.611,.099,z,.363,.19,1.763);
  }
  notice(a,end,-10.43,1.25,.078,3.489,2.09,blue,ivory,['KARAKÖY MEYDANI','VE ZEMİN ALTI','OTOPARKI']);
  notice(a,end,-7.76,1.25,.078,1.73,2.09,ivory,blue,['İSTANBUL','BÜYÜKŞEHİR','BELEDİYESİ']);
  notice(a,end,-5.09,1.25,.078,3.489,2.09,blue,ivory,['KARAKÖY'],true);
  b.box(0xb4b8b7,80.585,2.365,-7.76,.184,.075,8.963);
  for(let i=0;i<9;i++){
    const x=81.46+1.72*i;
    b.box(i%3?0xa6b0ad:0xb6beba,x,1.054,-12.183,1.715,2.105,.063);
    b.box(steel,x-.85,1.099,-12.2,.077,2.186,.092);
    b.box(steel,x,2.13,-12.18,1.726,.068,.12);
  }
  // Welded gate down to the water. Mesh remains open to the view of the harbour.
  for(const z of [-3.32,-1.715,-.11]){
    b.box(0x8b8174,80.59,.166,z,.61,.174,.208);
    b.post(steel,80.59,1.062,z,.052,1.824);
  }
  for(const h of [.311,1.079,1.917])b.box(ochre,80.573,h,-1.714,.062,.079,3.25);
  for(let i=0;i<26;i++)b.post(steel,80.593,1.095,-3.236+i*.122,.012,1.603);
  notice(a,end,-1.693,1.338,.086,1.188,.469,'#9F4432',ivory,['GİRİLMEZ']);
  // The work area occupies only the western part of the frontage.
  office(b,85.06,0,-10.155,0xe3e1d5,1);
  office(b,85.06,1,-10.155,0xeae7dd,1);
  office(b,91.29,0,-10.155,0xc3c5bc,-1);
  b.box(steel,85.04,2.793,-8.235,6.042,.144,1.147);
  for(let i=0;i<=5;i++)b.post(steel,82.09+i*1.173,3.334,-7.725,.031,1.051);
  for(const h of [3.273,3.851])b.box(steel,85.021,h,-7.725,5.94,.051,.047);
  for(const x of [82.126,87.846])b.post(steel,x,1.375,-7.738,.048,2.75);
  for(let i=0;i<16;i++)b.box(0x959995,88.164+.264*i,2.775-.176*i,-8.176,.279,.068,1.077);
  for(const z of [-8.659,-7.691]){
    for(const i of [0,5,10,15])b.post(steel,88.164+i*.264,3.311-.176*i,z,.035,1.083);
    for(const dy of [-.097,1.049])b.pipe(steel,[88.031,2.868+dy,z],[92.264,.046+dy,z],.047);
  }
  for(let i=0;i<5;i++){
    const x=80.6+3.09*i;
    b.box(i===1?0x416f91:0xb9b5a8,x+1.545,.838,-2.398,3.089,1.664,.087);
    b.post(steel,x,.876,-2.418,.053,1.752);
  }
  for(let i=0;i<5;i++){
    const z=-11.22+i*1.96;
    b.box(0x939e9b,96.027,1.043,z,.092,2.071,1.974);
    b.post(steel,95.971,1.069,z-.97,.044,2.138);
  }
  // Folded blue tarp over the low stack, timber bearers, bound pipe stock and cones.
  for(let j=0;j<11;j++)b.box(j%3?0x225e8b:0x296b96,84.58,.848+.047*Math.cos(j*1.5),-4.62+j*.155,4.621,1.54,.171);
  for(const x of [82.79,84.53,86.28])b.box(0xc4b087,x,1.672,-3.842,.051,.028,1.756);
  for(const x of [89.26,93.11])b.box(0x85624b,x,.089,-4.46,.221,.178,1.704);
  for(let j=0;j<3;j++)for(let k=0;k<6-j;k++){
    const z=-5.061+.217*k+.108*j,h=.287+.19*j;
    b.pipe(0x758484,[88.52,h,z],[93.83,h,z],.106);
  }
  for(const [x,z] of [[81.47,-1.49],[82.55,-6.34],[93.47,-7.12]]){
    b.box(0x423e3c,x,.064,z,.391,.127,.391);
    a.cyl(g,'#C86936',x,.376,z,.174,.542,{segs:10,top:.033});
    a.cyl(g,ivory,x,.398,z,.113,.102,{segs:10,top:.089});
  }
  b.finish();
}
