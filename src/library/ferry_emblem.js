/** Painted emblem used on the Karaköy entrance and on the liners.
 * https://sehirhatlari.istanbul/tr/gemiler/ms-baris-manco-eski-adi-inciburnu-131
 * https://sehirhatlari.istanbul/tr/gemiler/pasabahce-2110
 */
import { ellipse, rectPath } from './streetscape/raster.js';

export function crossedAnchors(sheet,cx,cy,size,paper='#F7F4E9'){
  const red='#CE2038';
  const disk=(x,y,r,c)=>sheet.fill(ellipse(cx+x*size,cy+y*size,r*size,r*size,60),c);
  const loop=(x,y,r)=>{disk(x,y,r,red);disk(x,y,r*.52,paper);};
  for(const side of [-1,1]){
    const point=([x,y])=>[cx+side*x*size,cy+y*size];
    const line=(p,w)=>sheet.line(p.map(point),w*size,red);
    line([[-.27,-.163],[.232,.405]],.053);
    line([[-.278,-.027],[-.135,-.153]],.045);
    loop(-.284,-.182,.058);
    line([[-.031,.205],[-.03,.288],[.018,.381],[.104,.424],[.219,.416],
      [.324,.357],[.385,.261],[.378,.164],[.335,.095]],.064);
    sheet.fill([[[-.113,.25],[-.008,.121],[.06,.291],[-.019,.236]].map(point)],red);
    sheet.fill([[[.413,.088],[.259,.02],[.281,.193],[.338,.117]].map(point)],red);
    line([[.225,.39],[.275,.462]],.05);
  }
  disk(0,-.306,.129,red);
  disk(0,-.342,.109,paper);
  sheet.fill([Array.from({length:10},(_,i)=>{
    const a=i*Math.PI/5, r=size*(i%2?.028:.071);
    return [cx+Math.sin(a)*r,cy-.431*size-Math.cos(a)*r];
  })],red);
}

export function funnelMark(sheet,x,y,size,paper='#F7F4E9'){
  const ochre='#EEA306';
  const band=(dy,h,w,color)=>sheet.fill(rectPath(x-size*w/2,y+size*dy,size*w,size*h),color);
  band(-.494,.075,.764,'#24282B');
  band(-.417,.085,.79,ochre);
  band(-.333,.67,.84,paper);
  crossedAnchors(sheet,x,y,.64,paper);
  band(.334,.106,.967,ochre);
  band(.442,.05,1.025,'#24282B');
}
