/** The two shores of the transfer joint are independent. Buildings and
 * street furniture stay on land while the pontoon can heave and pitch. */
import { seat, uid, expose } from './common.js';
import { createKarakoyTerminal } from './karakoy_terminal.js';
import { buildKarakoyCafes } from './karakoy_cafes.js';
import { buildKarakoyEast } from './karakoy_east.js';
import { createQuayNewsstand, createSimitCart } from './karakoy_stalls.js';
import { createFlag } from './flags.js';
import { createParkBench } from './outdoor.js';
import { tagSurface } from '../validation/spatial_tags.js';
import { shipyard } from './ship_geometry.js';

const pi = Math.PI;
export const QUAY_SECTION=Object.freeze({west:-64.2,east:113.6,front:90,rear:-44.6});
// An additional half-length toward Galataport, with the original pier origin.
export const LONG_QUAY=Object.freeze({...QUAY_SECTION,
  east:QUAY_SECTION.east+.5*(QUAY_SECTION.east-QUAY_SECTION.west),
  gardenWest:96.6,gardenFront:9.4});
export const OPEN_QUAY=Object.freeze({...LONG_QUAY,west:-101});
function globeLamp(K,root,x,z) {
  const post=K.m.castIron;
  K.lathe(root,post,[[0,0],[.163,0],[.162,.131],[.122,.155],[.09,.69],[.103,.734],
    [.061,.82],[.051,2.86],[.073,2.91],[.072,3.02],[0,3.02]],x,0,z,14);
  for(const s of [-1,0,1]){
    K.pipe(root,post,[[x,2.61,z],[x+s*.186,2.713,z],[x+s*.371,2.772,z],[x+s*.386,2.945,z]],.028);
    K.cyl(root,post,x+s*.386,2.99,z,.092,.104,12);
    K.egg(root,K.m.gasGlow,x+s*.386,3.181,z,.185,.185,.185,16);
  }
}

function promenade(K,bank,slice,bounds) {
  const g=K.group(bank), b=shipyard(K,g);
  // The grey rectangular setts are staggered in alternate rows. Expansion
  // strips carry through the full walking lane toward the granite coping.
  const {west,east}=slice ? bounds : {west:-67,east:91};
  K.box(g,K.m.ashlar,(west+east)/2,-1.598,-9.54,east-west,3.125,19.08);
  const mix=[0xa99e8f,0xafa395,0xaba193,0xb1a89b,0xb3a99a,0xa89e93,0xafa999,0xa79e91,0xafa392];
  for(let i=0;i<72;i++)for(let j=Math.floor(west/.45);j<=Math.ceil(east/.45);j++){
    const x=(j+(i%2)*.5)*.45, z=-.13-i*.256;
    if(x-.223<west||x+.223>east)continue;
    const mark=i===11||i===50||j%14===0 && (i>11&&i<51);
    const tone=mark?0x655f56:mix[(Math.abs(Math.floor(Math.sin(i*671+j*183.07)*16310)))%mix.length];
    b.box(tone,x,-.028,z,.444,.055,.251);
  }
  for(let i=Math.ceil(west/1.2);i<=Math.floor(east/1.2);i++) {
    const x=1.2*i;
    if(Math.abs(x)<13.6||x-.6<west||x+.6>east)continue;
    if(slice && bounds.gardenWest!=null && x>bounds.gardenWest)continue;
    b.box(0xd0bd9f,x,.041,-.421,1.194,.093,.841);
    if(i%4===0){
      b.post(0x534740,x,.181,-.371,.085,.214);
      b.post(0x4b3b34,x,.293,-.371,.137,.055);
    }
  }
  for (const s of [-1,1]) {
    const x=s*14.36;
    K.pipe(g,K.mat('#E5A329',.5,.32),[[x,0,-.4],[x,1.66,-.4],[x,1.82,-.102],[x,1.63,.076]],.089);
    K.pipe(g,K.m.castIron,[[x,1.652,.057],[x,.824,.483],[x,.203,1.164],[s*13.591,.134,2.907]],.037);
    // The hose ends in a coupling on the junction box at the edge of the pontoon.
    K.rod(g,K.m.stainless,[s*13.6,.139,2.8],[s*13.584,.133,3],.052);
    b.box(0x6a7173,s*13.5,.14,3.12,.3,.26,.26);
    b.box(0xe5a329,s*13.5,.284,3.12,.33,.028,.29);
    for(let j=0;j<3;j++){
      const z=-.36-j*.164;
      for(let k=0;k<32;k++){
        const link=K.ring(g,K.m.castIron,s*(12.9+.149*k),.122+.024*(k%2),z,.084,.022,10,6);
        link.rotation.set(k%2?.23:pi/2,0,0);
        link.scale.x=1.24;
      }
    }
    for(let j=0;j<6;j++){
      const x=s*(13.21+1.92*j);
      b.post(0x6a7173,x,.919,-1.31,.027,1.84);
      b.box(0x90887a,x,.082,-1.31,.47,.164,.4);
      if(j===5)continue;
      for(let n=0;n<14;n++)b.box(0x898d8e,x+s*(.054+n*.139),.94,-1.31,.007,1.75,.008);
      for(let n=0;n<10;n++)b.box(0x85898a,x+s*.96,.097+n*.19,-1.31,1.92,.009,.008);
    }
  }
  const approach = bounds===OPEN_QUAY ? [-95.6,-88.7,-81.8,-74.9,-68] : [];
  // The front of a park bench is local +Z, toward the Bosphorus.
  for (const x of [...approach,-61.1,-54.2,-47.3,-28.2,26,32.9,39.8,46.7,53.6]) {
    if(x<west+1 || x>east-4)continue;
    globeLamp(K,g,x,-1.34);
    createParkBench(K,bank,{x:x+2.28,z:-1.82,width:2.45,yaw:0,materials:{wood:K.m.walnut,iron:K.m.castIron}});
  }
  const flags=[];
  for (const [i,variant] of ['turkish','ferry','municipal'].entries()){
    const x=-19.31-2.19*i, h=10.94-i*.66;
    K.cylOn(g,K.m.stainless,x,0,-.995,.062,h,14,.039);
    K.egg(g,K.m.brass,x,h,-.995,.086);
    flags.push(createFlag(K,bank,{variant,x,y:h-1.525,z:-.995,yaw:2.48,width:2.1,height:1.4,seed:23+i}));
  }
  for(const x of [-32,23,50]) {
    if(x>east-1)continue;
    b.post(0x696F75,x,4.24,-3.4,.072,8.48);
    for(const s of [-1,1]){
      b.box(0x4b5661,x+s*.335,8.476,-3.4,.583,.098,.427,[0,0,s*.207]);
    }
  }
  b.finish();
  K.applyShadowDefaults(g);
  K.bakeStaticGroup(g);
  return flags;
}

export function createKarakoyWaterfront(K,parent,opts={}) {
  const {deckY=1.45,seed=155,slice=false}=opts;
  if(!Number.isFinite(deckY)||!Number.isSafeInteger(seed))throw new RangeError('Invalid deck or seed');
  const root=seat(K.anchor(parent,uid('KarakoyWaterfront',opts.name)),opts);
  const bank=K.anchor(root,'Rıhtım Caddesi',0,deckY,0);
  const terrace=K.anchor(bank,'Frontage',0,0,-17.63);
  const cafes=buildKarakoyCafes(K,terrace), offices=buildKarakoyEast(K,terrace,{slice});
  const terminal=createKarakoyTerminal(K,root,{deckY,seed});
  const bounds=slice&&opts.openView ? OPEN_QUAY : slice&&opts.extended ? LONG_QUAY : QUAY_SECTION;
  const flags=[...promenade(K,bank,slice,bounds), ...offices.userData.flags];
  const kiosk=createQuayNewsstand(K,bank,{x:-38.98,z:-2.14,yaw:pi});
  const carts=[-25.31,-17.219].map(x=>createSimitCart(K,bank,{x,z:-2.869,yaw:pi}));
  const bridge=K.dynamic(bank,'apron',0,.025,-3.72);
  K.box(bridge,K.mat('#565052',.8,.224),0,-.046,0,23.746,.078,1);
  for(const x of [-11.79,-7.873,-3.94,0,3.94,7.873,11.79])K.box(bridge,K.m.stainless,x,-.005,0,.039,.012,1);
  K.applyShadowDefaults(bridge);
  function update(t,{wind=6,heave=0,pitch=0}={}){
    if(![t,wind,heave,pitch].every(Number.isFinite)||wind<0||Math.abs(heave)>.25||Math.abs(pitch)>.01)
      throw new RangeError('Invalid time, wind or pontoon travel');
    flags.forEach(f=>f.userData.api.update(t,{wind,yaw:2.48+.138*Math.sin(t*.66)}));
    terminal.rotation.x=pitch;
    terminal.position.y=deckY+heave-deckY*Math.cos(pitch);
    terminal.position.z=-deckY*Math.sin(pitch);
    bridge.rotation.x=-Math.atan2(heave,3.72);
    bridge.scale.z=Math.hypot(3.72,heave);
  }
  // Put the pivot at the shore end of the hinged plate.
  for(const mesh of bridge.children)mesh.position.z=.5;
  update(0);
  tagSurface(root,{id:root.name+'.quay',type:'floor',topY:deckY,rect:{minX:slice ? bounds.west : -64,maxX:slice ? bounds.east : 88,minZ:-17.63,maxZ:0}});
  return expose(root,{update},{bank,terminal,cafes,offices,flags,kiosk,carts,bridge},{deckY,seed,slice});
}
