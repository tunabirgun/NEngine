/** Bosphorus traffic. Metres from the loaded waterline, bow along +Z. */
import { characters as C } from '../src/index.js';
import { seatHipYRig } from '../src/characters/sitting_legs.js';
import { expose } from '../src/library/common.js';
import { emit, loft } from '../src/library/arch/geometry.js';
import { paint as p, plan, shipyard, sides } from '../src/library/ship_geometry.js';

const knot = 1852 / 3600, across = [0, 0, Math.PI / 2], along = [Math.PI / 2, 0, 0];
const teak = 0xa85632, oak = 0x7c422b, brass = 0xc99b50;

// https://tacarboat.com/balikci-2/6-50-balikci-sandal/
// The builder quotes 1.20 m height and 8–10 knots. Draft is estimated.
const tacar = { length: 6.5, beam: 2, draft: 0.43, cruiseSpeed: 9 * knot };

function sandalHull(K, g, b) {
  const rail = K.mat('#493C35', 0.43), cream = K.mat('#F7F5ED', 0.38);
  const stations = [[-1,.49],[-.977,.614],[-.89,.742],[-.74,.849],[-.55,.93],
    [-.34,.983],[-.12,1],[.08,.991],[.25,.956],[.44,.872],[.62,.745],
    [.77,.557],[.88,.364],[.97,.129],[1,.016]];
  const rim = (scale, aft, fore, y, sheer = 0) => {
    const half = stations.map(([t, w]) => [scale*w,
      y + sheer*(t < 0 ? 0.089*t*t : 0.264*t*t*t), t*(t < 0 ? aft : fore)]);
    return [...half, ...half.toReversed().map(([x,h,z]) => [-x,h,z])];
  };
  const turn = rim(.836, 2.976, 2.724, .039);
  emit(K, g, K.mat('#A04437', .55), loft([
    rim(.084,2.31,2.02,-tacar.draft), rim(.56,2.66,2.27,-.192),
    rim(.807,2.95,2.68,-.041), turn,
  ]), { name: 'Antifouling' });
  const lip = rim(.976,3.214,3.213,.451,1);
  const inside = rim(.904,3.12,3.091,.451,1);
  // Continue down the inside of the gunwale, ending on the cockpit sole.
  emit(K, g, cream, loft([turn, rim(.954,3.165,3.08,.273,.56), lip, inside,
    rim(.769,2.929,2.628,.058)]), { name: 'GRP shell' });
  emit(K, g, rail, loft([lip,rim(1,3.25,3.25,.464,1),rim(1,3.25,3.25,.494,1),
    rim(.909,3.117,3.088,.494,1),inside], {loop:true}), { name: 'Rubbing strake' });
  emit(K, g, cream, loft([rim(.965,3.21,3.205,.494,1),rim(.933,3.19,3.19,.506,1),
    rim(.874,3.09,3.06,.506,1),rim(.896,3.099,3.082,.472,1)],{loop:true}), {name:'Gunwale'});
  // Half the clear width inside the shell at height y: sole and gunwale with the straight side between them.
  const within = (y, z) => {
    const width = (scale, end) => {
      const t = Math.min(1, Math.abs(z)/end)*(z > 0 ? 1 : -1);
      const i = Math.max(1, stations.findIndex(([c]) => t <= c)), [a, u] = stations[i-1], [c, v] = stations[i];
      return scale*(u + (v-u)*(t-a)/(c-a));
    };
    const low = width(.769, z > 0 ? 2.628 : 2.929), high = width(.904, z > 0 ? 3.091 : 3.12);
    return low + (high-low)*Math.min(1, Math.max(0, (y-.058)/.42)) - .004;
  };
  // A box across the boat, cut to the side it stands against.
  const fitted = (color, y, h, z, d, span, n = 1) => {
    const zs = Array.from({ length: n+1 }, (_, i) => z - d/2 + d*i/n);
    const outline = k => {
      const w = zs.map(q => [Math.min(span/2, within(k, q)), q]);
      return [...w, ...w.toReversed().map(([x, q]) => [-x, q])];
    };
    b.loft(color, [[y-h/2, outline(y-h/2)], [y+h/2, outline(y+h/2)]]);
  };
  for (const [z, span] of [[-2.81,1.35],[-1.84,1.77],[.54,1.82],[1.92,1.44]]) {
    fitted(p.white, .302, .478, z, .32, span-.1);
    fitted(p.white, .47, .071, z, .371, span);
    fitted(teak, .498, .031, z, .34, span-.06);
  }
  for (const s of sides) {
    b.pipe(p.steel, [s*.218,.673,2.786], [s*.077,.746,3.133], .022);
    b.post(s < 0 ? p.red : 0x357f60, s*.678,.585,2.014, .045,.082);
    b.post(p.steel, s*.529,.636,-3.087, .024,.118);
    b.box(p.steel, s*.529,.694,-3.087,.046,.028,.137);
  }
  fitted(p.white, .437, .432, 2.62, .33, .516, 5);
  b.post(p.steel, 0,.693,2.734,.061,.116);
  b.post(oak, 0,.755,2.734,.077,.024);
  b.post(p.steel, 0,.702,3.106,.058,.175,across);
}

function helm(K, g, b) {
  const z=-.842;
  b.box(oak,0,.378,z,.841,.622,1.04);
  for (let i=-2;i<=2;i++) b.box(i%2 ? teak : 0xb8683c, i*.176,.709,z,.169,.071,1.106);
  for (const s of sides) {
    b.box(teak,s*.43,.396,z,.032,.533,.964);
    for (let i=0;i<5;i++) b.box(oak,s*.448,.33+.05*i,z,.019,.028,.519);
  }
  b.box(teak,0,.805,-1.239,.566,.304,.202);
  b.post(p.steel,0,.932,-1.399,.037,.228,along);
  const wheel = K.ring(g,K.mat('#3E3731',.62),0,.932,-1.494,.18,.019,16,6);
  wheel.name='Helm';
  for(let i=0;i<3;i++){
    const a=2*Math.PI*i/3;
    b.pipe(p.steel,[0,.932,-1.494],[.18*Math.sin(a),.932+.18*Math.cos(a),-1.494],.011);
  }
  const crew=K.anchor(g,'Helmsman',0,.058,-1.87);
  const f=C.createFigure(K,crew,{name:'Skipper',height:1.73,upperBody:'articulated',
    armPosture:'relaxed',hands:'mitt',garments:'panels',proportions:'natural',
    hair:'cropped',hairColor:'#4F4B48',hat:'flatcap',coat:'waistcoat',
    coatMat:K.mat('#C95B28',.87),shirtMat:K.mat('#355463',.84),trouserMat:K.mat('#283947',.91)});
  const y=seatHipYRig(f,{top:.4555})*f.dims.scale-f.dims.seatDrop;
  const pose=C.poseSitStand(f,{seat:{x:0,y,z:0,yaw:0,floorY:0},footForward:.34,u:0});
  for(const [i,s] of sides.entries()){
    pose.hands[i].pos=[s*.164,.945,.376];
    pose.hands[i].shape={...pose.hands[i].shape,curl:.64};
  }
  f.applyPose(pose);
  return wheel;
}

function tackle(b) {
  for (const s of sides) {
    const z=s<0?-.22:.193;
    b.box(oak,s*.872,.39,z,.139,.136,.169);
    const butt=[s*.854,.349,z], grip=[s*.871,.821,z-.172];
    const tip=[s*.918,s<0?2.85:2.544,z-1.3];
    b.pipe(p.steel,butt,grip,.036);
    b.post(brass,s*.874,.762,z-.17,.057,.088,across);
    const joint=[s*.89,1.96,z-.69];
    b.pipe(p.navy,grip,joint,.021);
    b.pipe(p.black,joint,tip,.013);
    b.pipe(p.red,tip,[tip[0],tip[1]+.106,tip[2]-.072],.016);
  }
  b.box(0x39778b,0,.24,1.198,.606,.365,.47);
  b.box(p.white,0,.443,1.198,.64,.057,.492);
  b.box(p.steel,0,.372,1.443,.104,.116,.034);
  for(let j=0;j<3;j++)b.ring(0xc59957,.493,.088+j*.036,-.004,.125,along);
}

// Both vessels share an inboard shaft, a four-bladed screw and a spade rudder.
function steering(K, g, b, spec, shaftZ, shaftY, r) {
  const screw=K.dynamic(g,'Propeller',0,shaftY,shaftZ);
  const rudder=K.dynamic(g,'Rudder',0,shaftY,shaftZ-1.05*r);
  b.post(p.steel,0,shaftY,shaftZ+1.56*r,.143*r,3.21*r,along);
  const prop=shipyard(K,screw), helm=shipyard(K,rudder);
  prop.post(brass,0,0,0,.204*r,.541*r,along);
  for(const s of sides) {
    prop.ball(brass,0,s*.544*r,0,.211*r,.455*r,.065*r,[0,.41,0]);
    prop.ball(brass,s*.544*r,0,0,.455*r,.211*r,.065*r,[-.41,0,0]);
  }
  helm.box(0x893728,0,0,0,.189*r,1.958*r,1.21*r);
  helm.post(p.steel,0,-shaftY/2,0,.11*r,-shaftY);
  prop.finish();
  helm.finish();
  b.finish();
  K.applyShadowDefaults(g);
  return expose(g,{
    setPropellerSpin(a){screw.rotation.z=a;},
    setRudder(a){rudder.rotation.y=a;},
  },{screw,rudder},spec);
}

export function fishingBoat(K,root){
  const g=K.dynamic(root,'Balıkçı sandalı'), b=shipyard(K,g);
  sandalHull(K,g,b);
  const wheel=helm(K,g,b);
  tackle(b);
  const boat=steering(K,g,b,tacar,-2.636,-.261,.15);
  boat.userData.anchors.helm=wheel;
  return boat;
}

// https://medialibrary.damen.com/m/5daa7d1fb5a95347/original/specification-combi-freighter-3850.pdf
// Loaded to the design draft. The listed speed is for the lighter trial condition.
const freighter={length:89.7,beam:12.5,draft:5.48,cruiseSpeed:11.8*knot};
const blue=0x173956, red=0xac322d, oxide=0x79322c, rail=0xe4e4da;
const weatherDeck=7-freighter.draft;

// A transom stern, parallel hold and round shoulders leading into the stem.
function shipLine(width,aft,stem,shoulder){
  const half=[];
  for(let j=0;j<=8;j++){
    const a=j*Math.PI/16;
    half.push([width*(.645+.355*Math.sin(a)),aft+5.9*(1-Math.cos(a))]);
  }
  for(let j=0;j<=16;j++){
    const a=j*Math.PI/32;
    half.push([width*(.012+.988*Math.cos(a)),shoulder+(stem-shoulder)*Math.sin(a)]);
  }
  return [...half,...half.toReversed().map(([x,z])=>[-x,z])];
}

function coaming(b){
  const {length,beam,draft}=freighter;
  const deck=weatherDeck, end=length/2, half=beam/2;
  const water=shipLine(half,-44.12,43.99,30.28);
  const rim=shipLine(half,-end,44.37,31.58);
  b.loft(oxide,[
    [-draft,shipLine(4.59,-35.3,39.92,26.1)],
    [-draft+.33,shipLine(5.64,-36.54,40.77,27.3)],
    [-draft+1.43,shipLine(6.12,-37.79,42.67,28.56)],
    [-1.42,shipLine(6.225,-42.8,43.66,29.76)],[.042,water],
  ]);
  b.ball(oxide,0,-3.38,41.22,1.66,1.64,3.33);
  b.loft(blue,[[.042,water],[deck,rim]],0x6c7470);
  const fore=a=>a.filter(([,z])=>z>=31.58);
  const focsle=fore(shipLine(half,-end,end,31.58));
  b.loft(blue,[[deck,fore(rim)],[deck+1.68,focsle]],oxide);
  const stern=rim.filter(([,z])=>z<=31.58).map(([x,z])=>[x,Math.min(z,-31.12)]);
  b.slab(blue,deck,1.64,stern,0x71807b);
  // Separate hatch panels, with their coaming stays and an aft travelling gantry.
  const run=62.5, width=10.1, centre=1.54, n=10;
  b.box(oxide,0,deck+1.11,centre,width+.28,2.22,run);
  for(let i=0;i<n;i++){
    const z=centre+((i+.5)/n-.5)*run;
    b.box(i%2 ? 0xac3936 : 0xb6423b,0,deck+2.43,z,width+.62,.47,run/n-.079);
    for(const s of sides)b.box(red,s*5.22,deck+2.681,z,.16,.054,run/n-.105);
  }
  for(const s of sides){
    for(let j=0;j<=44;j++){
      const z=centre+(j/44-.5)*(run-.2);
      b.box(red,s*5.38,deck+1.14,z,.39,2.26,.23);
      b.box(0xcd4a41,s*5.58,deck+1.14,z,.082,2.26,.32);
    }
    b.box(p.steel,s*5.76,deck+.083,centre,.14,.158,run);
    b.box(red,s*5.67,deck+2.57,-28.53,.53,5.13,.86);
    b.box(oxide,s*5.67,deck+.27,-28.53,.74,.55,2.28);
    for(const d of sides)b.pipe(red,[s*5.67,deck+2.17,-28.53],[s*5.67,deck+.4,-28.53+d*.91],.13);
  }
  b.box(red,0,deck+4.87,-28.53,12.17,.71,1.26);
  b.box(0xd55c48,0,deck+5.29,-28.53,12.23,.16,1.35);
  b.box(red,-4.74,deck+5.78,-28.53,1.31,1.09,1.02);
  b.box(p.glass,-4.74,deck+5.85,-27.99,1.13,.66,.095);
}

function foredeck(b){
  const deck=weatherDeck+1.68, w=freighter.beam/2;
  // Bulwarks around an open working deck and the forward winch.
  const line=shipLine(w-.136,-44,44.68,31.58).filter(([,z])=>z>=31.58);
  const inner=line.map(([x,z])=>[x*.956,31.58+(z-31.58)*.979]);
  for(let j=1;j<line.length;j++){
    const a=line[j-1], c=line[j], u=inner[j-1], v=inner[j];
    b.slab(rail,deck,1.09,[a,c,v,u]);
  }
  for(const s of sides){
    b.box(rail,s*2.37,deck+1.8,35.04,.86,3.65,1.72);
    b.box(rail,s*2.56,deck+3.87,35.04,.95,1.22,1.78,[0,0,-s*.35]);
    b.box(0xaab5b4,s*2.74,deck+4.43,35.04,.98,.166,1.84);
    b.post(oxide,s*3.65,deck+.58,36.2,.31,1.16);
    b.post(p.black,s*3.65,deck+1.19,36.2,.39,.14);
    b.post(p.steel,s*1.25,deck+.54,39.42,.486,.73,across);
    b.post(oxide,s*1.57,deck+.54,39.42,.65,.16,across);
    b.pipe(p.black,[s*1.18,deck+.62,39.64],[s*1.63,deck+.071,42.3],.084);
    // Hawse and flukes on the flared shell.
    const z=39.44, x=s*4.94;
    b.ball(p.black,x,deck-1.27,z,.217,.51,.59,[0,-s*.33,0]);
    b.pipe(p.steel,[x,deck-1.21,z],[x+s*.13,deck-2.42,z],.134);
    for(const d of sides)b.pipe(p.steel,[x+s*.13,deck-2.42,z],[x-s*d*.19,deck-1.98,z+d*.53],.146);
  }
  b.box(rail,0,deck+1.09,35.04,4.44,1.54,1.63);
  b.box(oxide,0,deck+.24,39.43,2.65,.46,1.17);
  b.post(p.steel,0,deck+.57,39.43,.172,4.58,across);
  b.post(rail,0,deck+7.66,35.04,.142,12.44);
  for(let i=0;i<4;i++)b.box(rail,0,deck+5.8+i*2.37,35.04,1.07,.136,.37);
  b.post(rail,.546,deck+8.78,35.04,.055,10.18);
  b.box(rail,0,deck+13.72,35.04,1.37,.16,.36);
  b.post(p.black,0,deck+14.04,35.04,.11,.512);
}

function deckhouse(K,g,b){
  const deck=weatherDeck+1.64;
  b.box(rail,0,deck+.52,-39.07,10.93,1.04,10.81);
  b.box(p.white,0,deck+3.19,-36.32,9.39,4.38,8.68);
  for(let j=0;j<=2;j++){
    b.box(rail,0,deck+1.05+j*2.21,-36.3,10.54,.23,9.24);
    if(j===2)break;
    for(const s of sides){
      for(let k=-2;k<=2;k++)b.box(p.navy,s*4.7,deck+2.22+j*2.21,-36.35+k*1.44,.087,.771,.898);
      for(let k=-3;k<=3;k++)b.box(p.glass,k*1.22,deck+2.22+j*2.21,-36.32+s*4.37,.726,.788,.089);
    }
  }
  for(const s of sides){
    b.box(p.white,s*3.29,deck+5.53,-40.33,1.35,3.67,1.87);
    b.box(p.black,s*3.29,deck+7.68,-40.33,1.39,.66,1.89);
    b.post(p.steel,s*3.29,deck+8.33,-40.33,.379,.751);
    b.box(p.white,s*4.88,deck+5.92,-35.38,1.75,.99,4.3);
    b.post(s<0?p.red:0x287b50,s*5.68,deck+6.47,-33.45,.111,.276);
    for(let i=0;i<4;i++)b.post(p.black,s*5.39,deck-.759,-36.47-i*1.66,.186,.318,across);
  }
  const cabin=(r,d)=>plan(r,-38.6-d,-32.93+d,1.16);
  b.slab(p.white,deck+5.43,1.25,cabin(4.64,.09));
  b.loft(p.glass,[[deck+6.68,cabin(4.65,.11)],[deck+8.15,cabin(4.96,.42)]]);
  for(const s of sides){
    for(let i=-3;i<=3;i++)b.pipe(rail,[i*1.14,deck+6.63,-35.765+s*2.98],
      [i*1.19,deck+8.18,-35.765+s*3.29],.102);
    for(let i=-2;i<=2;i++)b.pipe(rail,[s*4.68,deck+6.64,-35.765+i*.926],
      [s*4.99,deck+8.17,-35.765+i*.959],.094);
  }
  b.slab(0xd45b32,deck+8.15,.46,cabin(5.28,.68),rail);
  b.post(rail,0,deck+11.9,-36.81,.178,6.68);
  for(const s of sides){
    b.pipe(rail,[s*1.62,deck+8.59,-36.81],[0,deck+13.3,-36.81],.099);
    b.post(rail,s*2.51,deck+10.17,-37.69,.052,3.27);
    b.ball(rail,s*2.51,deck+11.84,-37.69,.248,.286,.248);
  }
  b.box(rail,0,deck+13.29,-36.81,3.8,.161,.198);
  b.post(p.steel,0,deck+16.61,-36.81,.063,3.03);
  const radar=K.dynamic(g,'Radar',0,deck+15.28,-36.81);
  const bar=shipyard(K,radar);
  bar.box(p.white,0,0,0,2.742,.214,.209);
  bar.finish();
  b.box(p.steel,0,deck+1.4,-42.62,4.18,.722,1.37);
  b.loft(p.orange,[[deck+1.76,plan(.65,-2.04,2.04,.4)],[deck+2.47,plan(.987,-2.4,2.4,.85)]]
    .map(([y,path])=>[y,path.map(([x,z])=>[z,-42.64-x])]),oxide);
  return radar;
}

export function coaster(K,root){
  const g=K.dynamic(root,'Combi Freighter 3850'), b=shipyard(K,g);
  coaming(b);
  foredeck(b);
  const radar=deckhouse(K,g,b);
  const ship=steering(K,g,b,freighter,-40.28,-3.89,1.3);
  ship.userData.api.setRadar=a=>{radar.rotation.y=a;};
  ship.userData.anchors.radar=radar;
  return ship;
}
