import { createMotorScooter } from '../src/library/vehicles.js';

// Karaköy east landing, October 2025. The pavement and the capstones
// are at different heights in the bank frame. Water is at y = -1.45.
export function anglers(K,bank) {
  const root=K.anchor(bank,'Shore tackle'), coping=.0875;
  const {rubber,stainless,castIron}=K.m;
  const white=K.mat('#EEEDE3',.54), blue=K.mat('#346797',.48);
  const orange=K.mat('#EE591C',.49), red=K.mat('#B33829',.4);
  const carbon=K.mat('#263337',.35,.28), nylon=K.mat('#879A8F',.43);

  createMotorScooter(K,root,{name:'Parked step-through',color:'#F4F2E9',
    x:16.02,z:-1.96,yaw:-1.37,steer:.21,kickstand:1});
  // The parked wheels and stand stay in this pose. Batch each rigid part.
  root.traverse(o=>{if(o.isMesh)o.userData.nxNoBake=false;});
  // 12303 TK R1 safety cone, 32 cm tall on a square 22 cm base.
  const cone=K.anchor(root,'Marker',17.32,0,-1.86);
  cone.rotation.y=.16;
  K.boxOn(cone,orange,0,0,0,.22,.015,.22);
  K.lathe(cone,orange,[[.097,.014],[.094,.029],[.023,.316],[.022,.32],
    [.017,.32],[.017,.312],[.089,.023],[.089,.014],[.097,.014]],0,0,0,20);
  K.lathe(cone,white,[[.066,.148],[.049,.216],[.047,.216],
    [.063,.148],[.066,.148]],0,0,0,20);

  // TBYK010 round 10 L pail, 274 mm across the lip and 242 mm high.
  function pail(x,z,yaw,body,lid) {
    const g=K.anchor(root,'Bait pail',x,coping,z);
    g.rotation.y=yaw;
    K.lathe(g,body,[[0,0],[.11,0],[.114,.005],[.132,.227],[.137,.23],
      [.137,.239],[.134,.242],[.128,.242],[.11,.007],[0,.007]],0,0,0,20);
    K.ring(g,body,0,.21,0,.131,.0035,20,5);
    for(const s of [-1,1])K.box(g,body,s*.131,.193,0,.017,.025,.023);
    K.pipe(g,stainless,[[-.139,.193,0],[-.12,.164,.071],[-.051,.133,.13],
      [0,.132,.131],[.051,.133,.13],[.12,.164,.071],[.139,.193,0]],.002,6,false,16);
    K.rod(g,body,[-.046,.132,.131],[.046,.132,.131],.006,8);
    if(lid)K.cylOn(g,lid,0,.239,0,.138,.009,20);
  }
  pail(24.48,-.31,1.35,white);
  pail(26.24,-.52,.7,white,blue);
  pail(35.63,-.42,-1.2,blue);
  pail(45.46,-.35,1.8,white);

  // Three-piece 4.20 m surf rods with eight guides (Symbios 900 Power).
  // A stand carries the butt and a fork under the grip, leaving the
  // reel handle clear. The local Y axis follows the blank toward the tip.
  function surfRod(x,yaw,pitch,trim,reach) {
    const g=K.anchor(root,'Surf rod',x,coping,-.63);
    g.rotation.y=yaw;
    const sy=Math.sin(pitch), cz=Math.cos(pitch), h=.24;
    K.boxOn(g,castIron,0,0,.212,.242,.033,.407);
    for(const [z,y] of [[0,h],[.46*cz,h+.46*sy]]){
      for(const s of [-1,1]){
        K.rod(g,stainless,[s*.101,.03,z+.03],[0,y-.027,z],.009,8);
        K.rod(g,rubber,[0,y-.027,z],[s*.032,y+.018,z],.008,8);
      }
    }
    const rod=K.group(g,0,h,0);
    rod.rotation.x=Math.PI/2-pitch;
    K.lathe(rod,carbon,[[0,0],[.016,0],[.011,1.4],[.007,2.8],
      [.002,4.2],[0,4.2]],0,0,0,10);
    K.cylOn(rod,rubber,0,0,0,.022,.52,10,.019);
    K.cylOn(rod,rubber,0,.708,0,.019,.162,10,.016);
    for(const [y,r] of [[.505,.021],[.71,.02],[1.4,.013],[2.8,.009],[4.02,.004]])
      K.cylOn(rod,trim,0,y,0,r,.032,10);
    K.rod(rod,carbon,[0,.62,0],[0,.583,.085],.011,8);
    K.egg(rod,carbon,0,.589,.092,.036,.051,.036,10);
    K.lathe(rod,stainless,[[0,0],[.043,0],[.043,.012],[.031,.02],[.031,.054],
      [.038,.055],[.038,.062],[0,.062]],0,.62,.092,14);
    K.cylOn(rod,trim,0,.639,.092,.034,.034,14);
    K.rod(rod,stainless,[-.032,.59,.092],[-.062,.537,.112],.006,8);
    K.rod(rod,rubber,[-.059,.537,.112],[-.096,.537,.112],.011,8);
    let last=[0,.682,.092];
    for(const [y,r] of [[1.26,.023],[1.98,.017],[2.59,.013],[3.09,.011],
      [3.49,.009],[3.8,.008],[4.04,.007],[4.2,.006]]){
      const z=2.6*r;
      K.rod(rod,stainless,[0,y-.021,0],[0,y,z-r],.002,6);
      K.ring(rod,carbon,0,y,z,r,.0016,10,5);
      K.rod(rod,nylon,last,[0,y,z],.0007,5);
      last=[0,y,z];
    }
    // Slight sag in the cast line down to the water. Keep a readable
    // thread diameter in the wide shot.
    const tip=[0,h+4.2*sy-last[2]*cz,4.2*cz+last[2]*sy];
    const mid=[0,(tip[1]-1.45-coping)/2-.18,tip[2]+reach/2];
    K.rod(g,nylon,tip,mid,.0007,5);
    K.rod(g,nylon,mid,[0,-1.45-coping,tip[2]+reach],.0007,5);
  }
  surfRod(25.55,.19,.64,red,8.3);
  surfRod(44.86,-.16,.83,blue,11.5);
  K.applyShadowDefaults(root);
  K.bakeStaticGroup(root);
  return root;
}
