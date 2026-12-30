/** Close studies of the landing crew, a crossing, a deck bench and an end ramp. */
import { core, library as L, characters as C, kinematics as D } from '../src/index.js';
import { buildLanding, person } from './landing.js';

export const picture = Object.freeze({
  ambientOcclusion: 'fine', colorGrade: { preset:'amber', temperature:-.07, saturation:1.04 },
});

function doubleEnd(K, fps) {
  const root = K.group();
  const sea = L.createSeaSurface(K,root,{width:106,length:98,cell:.5,depth:10});
  const ferry = L.createDoubleEndedFerry(K,root);
  const step = ferry.userData.anchors.bow;
  const deck = step.position.y;
  const quay = K.group(root,0,deck,step.position.z+2.44);
  K.box(quay,K.m.ashlar,0,-1.72,6,36,3.32,12);
  for (let i=-12;i<=12;i++) {
    K.box(quay,K.m.travertine,1.44*i,-.03,6,1.436,.06,12);
    K.box(quay,K.m.ochre ?? K.m.brass,1.44*i,.002,.21,1.436,.004,.134);
  }
  for (const s of [-1,1]) {
    K.cylOn(quay,K.m.castIron,s*3.3,0,.62,.129,.53);
    K.cylOn(quay,K.m.castIron,s*3.3,.53,.62,.219,.08);
  }
  const passenger = person(K,root,'Arrival',1.77,'#536962');
  ferry.userData.api.setRamp(1,'bow');
  const passage = C.planFerryPassage(passenger, ferry, {direction:'disembark',side:'bow',depart:1.95,
    arrive:8.3,approach:2.42,inset:1.74,fps});
  const seat = C.planFerrySeat(person(K,ferry,'OnDeck',1.68,'#AF613D'),ferry,{seat:32,sitAt:.4,riseAt:5.88});
  const voyage = D.planVoyage(ferry,{sea,segments:[{duration:22,fromSpeed:0}]});
  const light = core.composeLighting('archivalDaylight',{key:{dir:[.72,.86,.48],intensity:3.1},
    shadowSpan:10,hemi:{sky:[.84,.91,1],ground:[.69,.52,.42],intensity:1.41}});
  K.applyShadowDefaults(root);
  return {name:'Two ends',root,sea,vessel:ferry,passage,seat,lighting:()=>light,update({tLocal:t}){
    sea.userData.api.update(t);
    voyage.apply(t);
    const u = t-8;
    ferry.userData.api.setRamp(core.glide(0,1.76,u),'bow');
    seat.apply(t);
    passage.apply(u);
  }};
}

function lineWork(K, hitch) {
  const root=K.group();
  const worker=person(K,root,'Boatman',1.72,'#4F84A6',true);
  const work=(hitch ? C.planFerryHitch : C.planFerryCast)(K,worker);
  const sea=L.createSeaSurface(K,root,{width:45,length:45,depth:6,cell:.27,y:-1.21});
  K.box(root,K.m.floorboard,0,-.14,-2.5,8,.28,8.1);
  K.box(root,K.m.ironGall,0,-.21,1.585,8,.42,.084);
  for (const x of [-3.52,-2,2,3.52]) K.cylOn(root,K.m.walnut,x,-2,1.32,.165,1.86);
  const light=core.composeLighting('archivalDaylight',{shadowSpan:3,key:{dir:[.61,.91,.33],intensity:3.37}});
  K.applyShadowDefaults(root);
  return {root,name:hitch?'Cleat hitch':'Mooring eye',work,lighting:()=>light,update({tLocal:t}){
    sea.userData.api.update(t);
    work.apply(t);
  }};
}

export function createScene({ width=1440,height=810,fps=60,shadows=true }={}) {
  const theme = core.createTheme('night_study',{outline:{opacity:.04}});
  const K = core.createAtelier(theme,{pbr:true});
  const worlds = [buildLanding(K,fps,{service:true}),doubleEnd(K,fps),lineWork(K,false),lineWork(K,true)];
  const view = ([target,azimuth,elevation,h,distance]) => ({
    target,azimuth,elevation,halfHeight:h*Math.max(1,1.74*height/width),distance,near:.025,far:114,ccMatte:0,
  });
  const f = s=>Math.round(fps*s);
  const shot = (start,end,a,b)=>({type:'glide',transition:'cut',start:f(start),end:f(end),from:view(a),to:view(b)});
  const segments = [{world:worlds[0].name,start:0,end:f(23),shots:[
    shot(0,7.3,[[-5.8,2.29,-.52],18,13,1.22,2.07],[[-5.98,2.32,-.51],-12,15,1.12,2.04]),
    shot(7.3,14.8,[[-2.35,2.69,-2.11],-38,4,.771,2.22],[[-2.27,2.59,-2.13],-14,7,.939,2.44]),
    shot(14.8,23,[[0,2.25,-.72],92,8,2.22,9.61],[[0,2.28,1.57],85,11,2.07,8.64]),
  ]},{world:worlds[1].name,start:f(23),end:f(40),transition:'cut',shots:[
    shot(23,31,[[-1.59,5.05,18.71],39,14,1.16,4.25],[[-1.59,5.03,18.72],20,11,1.07,4.41]),
    shot(31,40,[[.1,2.97,20.24],43,12,2.51,13],[[.1,2.54,22.05],67,10,2.42,15]),
  ]},{world:worlds[2].name,start:f(40),end:f(46),transition:'cut',shots:[
    shot(40,46,[[0,.87,.63],47,19,1.33,5],[[0,.78,.73],61,21,1.14,5]),
  ]},{world:worlds[3].name,start:f(46),end:f(54),transition:'cut',shots:[
    shot(46,54,[[0,.94,.436],21,40,.438,2],[[0,1.012,.417],12,53,.383,2]),
  ]}];
  const director = core.createDirector({theme,width,height,fps,shadows,worlds,segments,lighting:{
    softShadows:true,shadowMapSize:2048,shadowMapping:{stable:true,contactGap:.42}}});
  director.scene.background.set('#BDCFD1');
  return {director,worlds,segments,totalFrames:f(54),fps};
}
export default createScene;
