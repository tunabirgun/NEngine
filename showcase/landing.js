/** A small, fictional Bosphorus stop. The town edge follows the quay. */
import { core, library as L, characters as C, kinematics as D } from '../src/index.js';

function waterfront(K, root) {
  const quay = K.group(root, 0, 1.45, -14);
  const rock = ['#928C7B','#666E6A','#797267','#535A56'].map(c=>K.mat(c,.91));
  const coping = K.mat('#D0BE9B',.83);
  const pavement = [K.m.travertine, coping, K.mat('#BBAE95', .88), K.mat('#B8A282', .83)];
  // A cut-stone threshold at the gangway, changing into a low revetment
  // where the public path bends back from the water.
  for (let i = -34; i <= 34; i++) {
    const edge = -.062 * Math.max(0,Math.abs(i)-12)**1.4;
    const x = 1.17*i;
    K.box(quay, K.m.ashlar, x, -1.52, edge-10.5, 1.17, 2.86, 21);
    for (let j = 0; j < 12; j++) {
      const tile = K.roundedBox(quay, pavement[(i*i + j*7 + 1)%4], x, -.05, edge-.33-j*.66,
        1.165, .10, .654, { radius: .007, segments: 1 });
      K.applyAssemblyUVs(tile, quay);
    }
    if (Math.abs(i) < 13) continue;
    for (let n=0; n<6; n++) {
      const r = .43 + .29*Math.sin(i*51.5+n*31)**2;
      const z = .3 + (n%3)*.76 + .43*Math.cos(3*i+n*33.2);
      const stone = K.egg(quay, rock[(i*i+n)%4], x + .56*Math.cos(n*23.8+i), edge*.01 - 1.07 - z*.21,
        edge+z, r*1.27, r*.8, r*1.09, 9);
      stone.rotation.set(Math.sin(n+i), i*1.1, .37*n);
    }
    K.roundedBox(quay, coping, x, -.036, edge, 1.16, .25, .49, { radius: .026 });
    if (i%3 === 0) {
      K.cylOn(quay, K.m.castIron, x,.045,edge-.18,.063,.88,14);
      K.egg(quay, K.m.brass, x,.941,edge-.18,.071);
      for(let h of [.82,.51]) K.pipe(quay, K.m.ironGall, [[x,h,edge-.18],[x+1.64,h-.17,edge-.18],[x+3.51,h,edge-.18]], .015);
    }
  }
  for (const x of [-17.5,-10.4,-3.72,3.68,10.46,17.73]) {
    L.createStreetLamp(K, quay, { x, z: -1.25, height: 3.28, glow: .12 });
  }
  for (const [x,z,height,kind] of [[-22,-5,7,'oak'],[-16,-3.1,6.2,'olive'],[-11.9,-4.6,8.7,'oak'],
    [-6,-2.7,5.4,'olive'],[4.3,-4.9,8.3,'oak'],[7.2,-4,6,'cypress'],[13.1,-2.7,6.2,'olive'],[17.3,-4,8,'oak']]) {
    L.createBotanicalTree(K,quay,{species:kind, x,z,height, spread:kind === 'cypress' ? .98 : height*.46,
      seed:Math.floor((x+24)*17),planter:false});
    K.cylOn(quay, K.m.sandstone, x, -.04, z, .78, .18, 32);
    K.cylOn(quay, K.m.walnut, x, .14, z, .66, .02, 32);
  }
  for (const x of [-14.1,-8.3,6.3,15.05]) L.createParkBench(K,quay,{x,z:-1.43});
  const plaster = ['#E1C489','#E0C0A9','#B57051','#A2AB9A','#DAD1B4'].map(c=>K.mat(c,.84));
  for (let i=-5; i<=5; i++) {
    const x = i*6.48, y = 6.74 + (i*i)%3 * 1.72, z = -7.24 - .35*Math.cos(i*13);
    K.box(quay,plaster[(i+6)%5],x,y/2-.12,z-3,6.46,y+.24,6);
    K.box(quay,K.m.terracotta,x,y,z-3,6.51,.22,6.68);
    K.box(quay,K.m.travertine,x,3.33,z,6.46,.20,.36);
    for (let floor=0; floor<Math.floor(y/3); floor++) for (const k of [-1,0,1]) {
      const u = x+1.94*k, v = floor*3.11+1.67;
      K.box(quay,K.m.walnut,u,v,z,1.36,2.17,.23);
      for (const sign of [-1,1]) K.box(quay,K.mat('#33484E',.23),u+sign*.302,v,z+.118,.53,1.96,.045);
      K.box(quay,K.m.travertine,u,v-1.09,z+.065,1.54,.132,.41);
    }
    const canvas = i%2 ? K.mat('#8B4433',.9) : K.mat('#3B655E',.86);
    K.box(quay,canvas,x,2.96,z+.62,5.69,.074,1.35).rotation.x=.29;
    K.box(quay,canvas,x,2.68,z+1.25,5.69,.232,.07);
  }
  K.bakeStaticGroup(quay);
}

export function person(K, root, name, height, colour, crew = false) {
  const cloth = hex => K.mat(hex,.87);
  return C.createFigure(K, root, { name, height, upperBody:'articulated', hands:'articulated',
    armPosture:'relaxed', garments:'continuous', coat:crew ? 'waistcoat' : 'shirt',
    coatMat:cloth('#AF4734'), shirtMat:cloth(colour), trouserMat:cloth(crew ? '#283747' : '#50473F'),
    hair:height < 1.7 ? 'bun' : 'short', hairColor:'#48382E' });
}

export function buildLanding(K, fps, { service = false } = {}) {
  const root = K.group();
  const sea = L.createSeaSurface(K,root,{width:115,length:105,depth:9,cell:.42,colors:{deep:'#164A58'}});
  const pier = L.createFerryPier(K, root, {open:1, reach:2.27});
  const buoy = L.createChannelBuoy(K,root,{ x:-23.7,z:4.2 });
  const beacon = L.createHarbourBeacon(K,root,{ x:39,z:28 });
  const vessel = L.createIstanbulFerry(K,root,{variant:'barisManco',yaw:Math.PI/2});
  const step = vessel.userData.anchors.starboardLanding;
  vessel.position.set(-step.position.z,0,step.position.x+2.27);
  const plan = D.planVoyage(vessel,{sea,segments:[{duration:42,fromSpeed:0}]});
  waterfront(K,root);
  const deck = pier.userData.anchors.deck;
  for (const s of [-1,1]) {
    for (const [x,z,h] of [[10.44,-6.45,2.53],[11.16,-6.83,1.58],[9.39,-10.24,2.17],[9.83,-10.75,1.3]]) {
      L.createPottedBotanical(K,deck,{x:s*x,z,scale:h,kind:h>2?'olive':'fern',seed:Math.round(440+x*5*s)});
    }
    L.createStreetLamp(K, deck, {x:12.96*s,z:-3.64, height:3.12,glow:.25});
    L.createParkBench(K, deck, { x:12.99*s, z:-7.66, yaw:-s*Math.PI/2, width:2.14 });
  }
  const passenger = person(K, root, 'Traveller',1.67,'#A54C3D');
  const depart = service ? 15.28 : -.95;
  const passage = C.planFerryPassage(passenger,vessel,{pier,depart,arrive:depart+6.9,approach:3.54,inset:1.92,fps});
  const worker = person(K, root, 'Dispatcher',1.74,'#5387A6',true);
  const dispatch = C.planFerryDispatch(K,worker,{x:-2.31,y:1.45,z:-2.17,yaw:.18});
  const deckhand = person(K, root,'Lines',1.77,'#517E9E',true);
  const lines = C.planFerryLines(K,deckhand,{x:-6.08,y:1.45,z:-.785,
    lead:pier.userData.anchors.bollards.find(a=>Math.abs(a.parent.position.x+3.375)<.01)});
  const seated = person(K, vessel,'Commuter',1.72,'#B1894D');
  const ride = C.planFerrySeat(seated,vessel,{seat:18,sitAt:-3,riseAt:50});
  const queue = [[-10.38,-3.78,.95,1.76,'#A8774C'],[-9.46,-3.47,-1.46,1.63,'#60715A'],
    [3.35,-2.74,-1.38,1.82,'#536681'],[10.47,-7.22,2.13,1.65,'#9B6044']].map(([x,z,yaw,h,c],i)=>{
    const f = person(K,root,'Waiting'+i,h,c);
    return [f, f.restPose({x,y:1.45,z,yaw},{posture:'standing'})];
  });
  K.applyShadowDefaults(root);
  const light = core.composeLighting('archivalDaylight', {
    key:{color:[1,.9,.76], intensity:3.17, dir:[-.58,.81,.76]},
    hemi:{sky:[.8,.91,1],ground:[.74,.62,.5],intensity:1.5},
    shadowSpan:service ? 7 : 20,keyShadow:{angularSize:.06,intensity:.83}});
  return {name:'Timber landing',root,sea,plan,vessel,pier,passage,lines,dispatch,ride,lighting:()=>light,
    views:[[[-6,3.14,-5],-69,19,8.68], [[-5,3.45,-5],-77,16,8.17]],
    update({tLocal:t}) {
      sea.userData.api.update(t);
      plan.apply(t);
      vessel.userData.api.setFlagTime?.(t, 4.3);
      const open = service ? core.glide(11.56,14.32,t) : 1;
      pier.userData.api.setGate(open);
      vessel.userData.api.setGate(open,'starboard');
      passage.apply(t);
      lines.apply(service ? t : t+1.65);
      dispatch.apply(service ? t-7.35 : t+3.15);
      ride.apply(t);
      queue.forEach(([f,base],i)=>f.applyPose(C.poseIdle(f,base,'standing_waiting',t+i*.49,{amp:.7})));
      buoy.position.y = sea.userData.api.heightAt(buoy.position.x,buoy.position.z,t);
      buoy.userData.api.seek(t);
      beacon.userData.api.seek(t);
      pier.userData.api.setClock(515+t/60);
    }};
}
