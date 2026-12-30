/** Karaköy, from Rıhtım Caddesi to the reading terrace. */
import { core, characters as C, library as L, kinematics as D } from '../src/index.js';
import { QUAY_SECTION, LONG_QUAY } from '../src/library/karakoy.js';
import { quayPeople } from './quay_people.js';
import { cityWater, cityscape, marineAir, distributeSeaGrid, openCamera } from './quay_city.js';
import { passengerQuay } from './quay_passenger.js';
import { quayCorners } from './quay_corners.js';
import { quayGulls } from './quay_gulls.js';
import { quayDolphins } from './quay_dolphins.js';
import { section, horizon, waterForQuay, waterBox, blockBase } from './quay_section.js';
import { installHarbourOptics } from '../src/library/harbour_optics.js';
export { conversation, promenadeConversation } from './quay_people.js';
import { person } from './landing.js';

export const picture = Object.freeze({
  theme:core.createTheme('night_study',{outline:{opacity:0}}),
  ambientOcclusion:{quality:'fine',strength:.39,contact:0},
  colorGrade:{preset:'amber',temperature:-.08,contrast:1.068,saturation:1.045},
});

// These views include a street-level 90° field of view and sightlines
// through the entrance. Use a perspective lens at every shot distance.
function perspective(director) {
  const ortho = director.camera;
  const lens = new core.THREE.PerspectiveCamera(50,director.aspect,.04,600);
  // Shift the frame down to include the geology. Keep the chosen eye
  // position and the deck sightline through every antialiasing sample.
  const project=lens.updateProjectionMatrix.bind(lens);
  let vertical=0;
  lens.updateProjectionMatrix=()=>{
    project();
    lens.projectionMatrix.elements[9]+=vertical;
    lens.projectionMatrixInverse.copy(lens.projectionMatrix).invert();
  };
  const evaluate = director.evaluate;
  director.camera = lens;
  director.evaluate = (...args)=>{
    const result=evaluate(...args), a=result.camSpec;
    lens.position.copy(ortho.position);
    lens.quaternion.copy(ortho.quaternion);
    lens.near=a.near??.04;
    lens.far=a.far??600;
    lens.fov=360/Math.PI*Math.atan(a.halfHeight/a.distance);
    vertical=(a.verticalCentre??0)/a.halfHeight;
    lens.userData.verticalShift=vertical;
    lens.updateProjectionMatrix();
    lens.updateMatrixWorld(true);
    return result;
  };
  director.evaluate(0);
}

// West is negative X. At -90° the lens looks along Rıhtım Caddesi.
export const postViews = Object.freeze([
  [-55,28,295],[-49,34,350],[-60,30,180],[-53,34,202],[-50,38,184],[-64,34,346],
].map(([azimuth,elevation,distance])=>Object.freeze({azimuth,elevation,distance})));

// Fit the finite model to the portrait canvas without clipping a near corner.
// In camera space the left and right supports can be at different depths.
// Moving the optical axis parallel to the image plane preserves the bearing.
export function postCamera(view,aspect){
  const preset=postViews[view-1];
  if(!Number.isInteger(view)||!preset)throw new RangeError('Expected a Karaköy view from 1 to 6');
  return fitQuay(preset,aspect,QUAY_SECTION);
}

function fitQuay({azimuth,elevation,distance,coverage=.918,focusFloor=-5.66},aspect,bounds){
  const {right,up,back}=core.cameraBasis(azimuth,elevation);
  const {west,east,front,rear}=bounds;
  const target=new core.THREE.Vector3((west+east)/2,0,(rear+front)/2);
  const corners=[];
  // Include the inset plinth and the wider, slightly higher walnut lip.
  for(const x of [west,east])for(const z of [front,rear]){
    const sx=x===west ? -1 : 1, sz=z===front ? 1 : -1;
    corners.push([x-.205*sx,blockBase,z-.205*sz],
      [x+.095*sx,blockBase+.304,z+.095*sz],[x+.16*sx,z>0?.2:1.46,z+.16*sz]);
  }
  // Rooflines, lamp posts and the highest foliage along the two cross streets.
  for(const [x,z,h] of [[-62,-7,6],[-61,-15,9],[-61,-42,10],[62,-40,10],[61,-8,9],
    [-54,-32,16],[-54,-17,16],[-46,-31.3,22],[-34,-32.7,22],[-46,-17,22],
    [-15,-17,22],[12.4,-31.9,23],[12.4,-17,23],[52,-31.64,18],[52,-17,18],
    [81,-41,26],[111,-41,25.1],[105.43,-34.38,27.583],[111,-17,26],[east,0,6],
    [-19,0,13],[54,0,5],[-61,0,5]])corners.push([x,h,z]);
  if(bounds===LONG_QUAY)corners.push([148.4,37.85,-36.72],[150.92,43.94,-34.18],
    [east,25.3,-41],[east,25.3,-17.6],[119.84,21.3,-41]);
  const local=corners.map(v=>new core.THREE.Vector3(...v).sub(target));
  const rays=(points,axis)=>points.map(p=>[p.dot(axis),distance/(distance-p.dot(back))]);
  function centre(axis,points){
    const projected=rays(points,axis);
    let lo=-120,hi=120;
    for(let i=0;i<38;i++){
      const t=(lo+hi)/2, ext=projected.map(([v,k])=>(v-t)*k);
      if(Math.max(...ext)+Math.min(...ext)>0)lo=t;
      else hi=t;
    }
    target.addScaledVector(axis,lo);
    return lo;
  }
  const horizontal=centre(right,local);
  const upper=local.map(p=>new core.THREE.Vector3(p.x,Math.max(focusFloor,p.y),p.z));
  const vertical=centre(up,upper);
  const w=Math.max(...rays(local,right).map(([v,k])=>Math.abs((v-horizontal)*k)));
  const heights=rays(local,up).map(([v,k])=>(v-vertical)*k);
  const high=Math.max(...heights),low=Math.min(...heights);
  return {target:target.toArray(),azimuth,elevation,verticalCentre:(high+low)/2,
    halfHeight:Math.max(w/aspect,(high-low)/2)/coverage,
    distance,near:5,far:600,ccMatte:0};
}

// View studies along the longer quayside. Distances and framing are in metres.
export const coastViews=Object.freeze([
  [-54,29,258,0.86],
  [-61,21,244,0.87],
  [-66,31,255,0.86],
  [-74,30,227,0.88,3],
  [-80,21,238,0.872],
  [-86,31,252,0.86],
].map(([azimuth,elevation,distance,coverage,focusFloor])=>
  Object.freeze({azimuth,elevation,distance,coverage,focusFloor})));

export function coastCamera(view,aspect){
  if(!Number.isInteger(view)||!coastViews[view-1])throw new RangeError('Expected a coast view from 1 to 6');
  return fitQuay(coastViews[view-1],aspect,LONG_QUAY);
}

export function createScene({ width=3072,height=4096,fps=60,shadows=true,coastView=null,openView=false,slice=openView||coastView!=null||width<height,view=4 }={}) {
  const extended=openView||coastView!=null;
  if(openView&&coastView!=null)throw new RangeError('Choose either an open or a cutaway view');
  if(extended&&!slice)throw new RangeError('A coast view needs the cutaway');
  const camera=openView ? openCamera(width/height) : extended ? coastCamera(coastView,width/height) : null;
  const theme=picture.theme;
  const K=core.createAtelier(theme,{pbr:true});
  const root=K.group(),waterfront=L.createKarakoyWaterfront(K,root,{slice,extended,openView});
  const a=waterfront.userData.anchors;
  if(slice)quayCorners(K,a.bank,extended,openView);
  const garden=extended ? passengerQuay(K,a.bank) : null;
  const cats=C.createQuayCats(K,a.bank,{fps});
  const sea=L.createSeaSurface(K,root,{...(openView ? cityWater : extended ? waterForQuay(LONG_QUAY) : slice ? waterBox : {width:430,length:350,z:147,cell:1.51,depth:16}),
    colors:{deep:'#0E4451',shallow:'#124656'},wind:4.9,toward:141,roughness:.23,
    seed:57,swell:{height:.037,wavelength:8.16,toward:-23}});
  if(openView)distributeSeaGrid(sea);
  const gulls=quayGulls(K,root,sea);
  const dolphins=quayDolphins(K,root,sea,openView?-35:0);
  const edge=slice ? section(K,root,sea,openView) : null;
  const city=openView ? cityscape(K,root,a.bank,sea) : null;
  const optics=slice ? installHarbourOptics(sea,{resolution:Math.min(1792,Math.max(768,width)),reflection:.078,horizon:'#93B8C5',zenith:'#2E6B8B',extinction:[1.05,.54,.44]}) : null;
  if(!slice)horizon(K,root);
  const west=L.createIstanbulFerry(K,root,{variant:'barisManco',x:-20.56,z:35.23,yaw:0});
  const east=L.createDoubleEndedFerry(K,root,{x:36.7,z:39.36,yaw:-Math.PI/2,y:.043,ramp:0});
  east.userData.api.setRamp(1,'bow');
  const taxi=L.createIstanbulFerry(K,root,{variant:'denizTaksi'});
  const fixed={sea,segments:[{duration:60,fromSpeed:0}]};
  const berth=D.planVoyage(west,fixed);
  const voyage=D.planVoyage(taxi,slice
    ? {sea,startX:92,startZ:85.46,startYaw:-pi/2,segments:[{duration:60,fromSpeed:2.405}]}
    : {sea,startX:53,startZ:115,startYaw:-pi/2,segments:[{duration:60,fromSpeed:2.72}]});
  const wake=L.createShipWake(K,root,voyage,{lifetime:slice?3.15:15});
  const crossing=C.planFerryPassage(person(K,root,'Passenger',1.71,'#9E6440'),east,{
    side:'bow',direction:'disembark',approach:3.43,depart:27.52,arrive:34.42,inset:1.94,fps});
  const crowd=quayPeople(K,a,fps,{slice,west,east,openView,gardenSeats:garden?.gardenSeats});
  if(openView)marineAir(root);
  K.applyShadowDefaults(root);
  const mood=(span,inside)=>core.composeLighting('archivalDaylight',{
    key:{color:[1,.881,.738],intensity:slice ? 3.41 : 3.26,dir:slice ? [-.71,.898,-.32] : [-.43,.926,.637]},
    hemi:{sky:[.82,.886,1],ground:[.78,.67,.52],intensity:inside?2.61:1.54},
    fill:{color:slice ? [1,.948,.892] : [.82,.914,1],intensity:slice ? 1.53 : inside ? 1.06 : .72,dir:slice ? [-.55,.48,.798] : [-.18,.39,-.83]},
    shadowSpan:span,keyShadow:{intensity:inside ? .56 : .824,angularSize:.04},
  });
  const lights=[mood(extended?166:slice?111:86,false),mood(25,false),mood(12,true)];
  const world={root,name:'Karaköy',waterfront,west,east,taxi,sea,crossing,crowd,cats,optics,traffic:city?.routes,
    lighting:({tLocal:t})=>lights[slice?0:[0,1,1,1,1,2,2,1,2,2,1,1,1,0][Math.min(13,Math.floor(t/4))]],
    update({tLocal:t}) {
      waterfront.userData.api.update(t,{wind:4.95+.87*Math.sin(.93*t)});
      sea.userData.api.update(t);
      edge?.(t);
      city?.update(t);
      gulls(t);
      dolphins(t);
      berth.apply(t);
      west.userData.api.setFlagTime(t,5.2);
      voyage.apply(t);
      taxi.userData.api.setFlagTime(t,5.87);
      wake.userData.api.update(t);
      crossing.apply(t);
      crowd.update(t);
      cats.update(t);
    }};
  const views=slice ? [] : [
    [[-3,3,29],-39,32,38,118, -28,29,37],
    [[-29,5.18,-16.18],-38,6,6.12,14, -27,5,5.6],
    [[-13.3,4.85,-16.25],14,5,5.34,12.4,18,4,5.01],
    [[9.5,9.32,-18.4],-14,6,11.66,20.1,-8,5,11.12],
    [[.07,4.6,4.98],166,2,8.83,18.25,171,1,7.74],
    [[.03,3.55,11.96],180,0,2.645,6.2,183,1,2.41],
    [[-1.47,3.01,25.61],186,1.5,2.03,7.8,183,2,1.86],
    [[15.35,2.84,39.36],-6,16,3.65,9,-1,11,3.1],
    [[-2.1,6.41,61.38],136,1.1,2.16,4.7,140,1.8,1.98],
    [[.21,6.4,69],19,5,2.36,3.75,12,4,2.13],
    [[-27.45,2.31,-14.85],-24,4,1.82,5.47,-17,4,1.58],
    [[-12.3,2.92,-18.53],-8,1,1.73,5.15,4,2,1.56],
    [[-19.3,3.04,-3.39],122,6,3.78,9.7,119,5,3.45],
    [[.4,4.5,44.9],27,12,30.7,119,21,10,29.6],
  ];
  const F=Math.round((slice?59:4)*fps);
  const shots=views.map(([target,az,el,h,d,az2,el2,h2],i)=>{
    const v=(azimuth,elevation,halfHeight)=>({target:[...target],azimuth,elevation,
      halfHeight:halfHeight*(slice ? 1 : Math.max(1,1.74*height/width)),distance:d,near:.04,far:600,ccMatte:0});
    return {type:'glide',start:i*F,end:(i+1)*F,transition:'cut',from:v(az,el,h),to:v(az2,el2,h2)};
  });
  if(slice){
    const from=camera??postCamera(view,width/height);
    shots.push({type:'hold',motionSubjects:[taxi.name],start:0,end:F,from,to:{...from}});
  }
  const segments=[{world:world.name,start:0,end:F*shots.length,shots}];
  const director=core.createDirector({theme,width,height,fps,worlds:[world],segments,shadows,
    lighting:{softShadows:true,shadowMapSize:3072,shadowMapping:{stable:true,contactGap:.4}}});
  director.scene.background.set(slice?'#171413':'#B9D2DB');
  if(city)director.scene.fog=city.fog;
  if(!slice)director.scene.fog = new core.THREE.FogExp2('#C8D7D9',.00187);
  perspective(director);
  return {director,worlds:[world],world,segments,fps,totalFrames:segments[0].end};
}
const pi=Math.PI;
export default createScene;
