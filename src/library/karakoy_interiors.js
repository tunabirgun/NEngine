/** Street rooms behind the café windows. All positions are relative to the
 * shop threshold. The side counter leaves the entrance and central aisle open. */
import { scatter } from './arch/geometry.js';

export function roomDepth(id) {
  return id === 'eczane' ? 4.85 : id === 'afrodit' || id === 'odessa' ? 6.75 : 5.92;
}

const sides = [-1, 1];
const coffeeHouses = ['espresso', 'iskele', 'mare', 'mado', 'derya'];
const darkTimber = ['sinova', 'espresso', 'mare', 'iskele'];

function joinery({ K, g, m, w, id }, frame, white) {
  const door = 1.086, span = (w - .422 - door) / 2;
  const knee = id === 'sinova' || id === 'espresso' ? .185 : .48;
  for (const y of [2.39, 2.952]) K.box(g, frame, 0,y,.04,w-.228,.09,.14);
  K.boxOn(g, frame, 0,2.987,-.06,w-.3,.739,.24);
  K.boxOn(g,m.glass,0,2.42,-.036,w-.36,.491,.026);
  for (const s of sides) {
    const x = s * (door+span)/2;
    K.boxOn(g,frame,s*(w/2-.159),0,.027,.194,3.682,.191);
    K.boxOn(g,frame,s*door/2,0,-.031,.089,2.97,.162);
    K.boxOn(g,frame,x,0,-.038,span,knee,.14);
    K.boxOn(g,white ? m.ivory : m.umber,x,.054,.038,span-.184,knee-.09,.054);
    K.box(g,white ? K.m.steel : m.gold,x,knee,.084,span,.036,.163);
    K.boxOn(g,m.glass,x,knee+.012,-.059,span-.058,2.34-knee,.023);
    K.boxOn(g,frame,x,2.401,.012,.044,.56,.105);
    if (span > 1.6) K.boxOn(g,frame,x,knee,.01,.038,2.38-knee,.089);
  }
  const leaf=K.anchor(g,'recessedDoor',-.492,.043,-.127);
  leaf.rotation.y = white ? .04 : id === 'odessa' ? 1.46 : .84 + .47*scatter(w,7);
  for (const x of [0,.975]) K.boxOn(leaf,frame,x,0,0,.061,2.28,.072);
  K.boxOn(leaf,m.glass,.487,.086,0,.933,2.11,.025);
  for (const y of [.066,2.219]) K.box(leaf,frame,.487,y,0,.98,.12,.067);
  K.cylOn(leaf,m.gold,.876,.806,.105,.018,.64,9);
  for(const y of [.852,1.398]) K.box(leaf,m.gold,.876,y,.066,.033,.031,.091);
  K.box(g,K.m.travertine,0,.019,-.112,door,.038,.374);
}

function stock({ K, m, id, w }, group, span, pharmacy, coffee) {
  const n = Math.floor(span/.168);
  const colours = pharmacy ? [m.enamel,m.ivory,m.enamel,m.teal,m.sky] :
    [m.rose,m.tile,m.wood,m.teal,m.gold,m.leaf,m.ivory];
  for (let j=0; j<4; j++) {
    const y = .912+j*.409;
    K.box(group,K.m.oak,0,y,0,span,.05,.343);
    K.box(group,m.globe,0,y-.041,.115,span*.97,.015,.024);
    for(let i=0;i<n;i++){
      const u = span*((i+.5)/n-.5), k = scatter(i+j, w, 4);
      if(k<.083) continue;
      const h = (pharmacy ? .114 : .203)+.105*k, tint = colours[(i+2*j+Math.floor(w))%colours.length];
      if (pharmacy || coffee && j%2===1) {
        K.boxOn(group,tint,u,y+.026,.015,.134,h,.141);
        K.boxOn(group,pharmacy ? m.sky : m.sand,u,y+.052,.087,.099,.039,.006);
      } else if (coffee) {
        K.cylOn(group,m.ivory,u,y+.026,.02,.057,.153,10,.061);
        K.cylOn(group,m.gold,u,y+.179,.02,.062,.02,10);
      } else {
        K.lathe(group,tint,[[0,0],[.049,0],[.048,.61*h],[.021,.744*h],[.019,h],[0,h]],u,y+.026,.027,8);
        K.cylOn(group,m.ivory,u,y+.072,.027,.05,h*.301,8);
      }
    }
  }
  K.boxOn(group,K.m.walnut,0,.03,0,span,.849,.45);
  for(let i=1;i<5;i++) K.box(group,m.gold,span*(i/5-.5),.629,.23,.08,.022,.025);
}

function service({ K, g, m, id, w }, side, coffee, pharmacy) {
  const x = side*(w/2 - .874), bar = K.anchor(g,'servingCounter',x,.031,-1.141);
  const width = Math.min(w/2-.63,1.718);
  const face = pharmacy ? m.enamel : coffee ? K.m.walnut : m.teal;
  K.boxOn(bar,face,0,0,0,width,.921,.671);
  for(let k=1;k<12;k++) K.box(bar,pharmacy?m.ivory:m.gold,width*(k/12-.5),.445,.337,.012,.827,.014);
  K.boxOn(bar,K.m.travertine,0,.921,0,width+.082,.066,.732);
  if(coffee && id !== 'mado' && id !== 'iskele'){
    const machine=K.anchor(bar,'espressoMachine',0,.987,0);
    K.roundedBox(machine,m.iron,0,.03,0,.583,.056,.418,{radius:.021});
    K.roundedBox(machine,K.m.stainless,0,.27,-.144,.555,.459,.12,{radius:.031});
    K.roundedBox(machine,id==='mare' ? m.tile : m.iron,0,.414,.019,.597,.221,.399,{radius:.045});
    for(const s of sides) {
      K.cylOn(machine,m.gold,s*.139,.253,.049,.054,.055,10);
      K.rod(machine,m.wood,[s*.139,.27,.075],[s*.191,.27,.283],.015,7);
      for(let j=0;j<3;j++) K.cylOn(machine,m.ivory,s*.129,.525+.057*j,0,.051,.06,10,.036);
    }
  } else if(!pharmacy) {
    const h = .457, caseW = width*.93;
    K.boxOn(bar,m.glass,0,.987,.299,caseW,h,.021);
    for(const y of [1.006,1.215,1.448]) K.box(bar,y>1.3?m.glass:K.m.steel,0,y,0,caseW,.023,.592);
    for(const d of sides) K.cylOn(bar,m.iron,d*caseW*.49,.987,.297,.017,h,7);
    for(let j=0;j<2;j++)for(let i=0;i<5;i++){
      const fill=(coffee?[m.pink,m.wood,m.ivory,m.saffron,m.leaf]:[m.leaf,m.tile,m.saffron,m.ivory,m.rose])[(i+j)%5];
      const u=caseW*(i-2)*.187;
      K.cylOn(bar,m.white,u,1.023+j*.211,.042,.082,.028,10,.091);
      K.egg(bar,fill,u,1.088+j*.211,.042,.074,.046,.069,9);
    }
  } else {
    K.box(bar,m.iron,0,1.183,0,.411,.312,.065).rotation.x=-.127;
    K.box(bar,m.slate,0,1.023,0,.168,.081,.22);
  }
  return x;
}

export function furnishShop(b, table) {
  const { K, g, m, w, id }=b;
  const coffee=coffeeHouses.includes(id), pharmacy=id==='eczane', walnut=darkTimber.includes(id);
  const depth=roomDepth(id), span=w-.374;
  const face=walnut ? K.m.walnut : pharmacy ? m.enamel : m.iron;
  const side=['iskele','odessa','derya','kilciksiz','espresso'].includes(id)?-1:1;
  joinery(b,face,pharmacy);
  K.boxOn(g,walnut?K.m.herringboneOak:K.m.travertine,0,0,-depth/2,span,.032,depth);
  K.boxOn(g,m.ivory,0,3.03,-depth/2,span,.68,depth);
  const palette=pharmacy ? '#CCDAD4' : coffee ? '#E2B787' : id==='afrodit' ? '#9DB9B4' : '#E0C9A3';
  const plaster=K.mat(palette,.88,0,{emissive:palette,emissiveIntensity:pharmacy ? .34 : .21});
  const warm=K.mat('#FFDBA6',.44,0,{emissive:pharmacy?'#E8FAF9':'#FFB969',emissiveIntensity:1.75});
  K.boxOn(g,plaster,0,0,-depth+.032,span,3.03,.071);
  for(const s of sides){
    K.boxOn(g,plaster,s*(span/2-.025),0,-depth/2,.05,3.03,depth);
    K.boxOn(g,walnut ? K.m.oak : pharmacy ? m.white : K.m.zellige,s*(span/2-.067),.032,-depth/2,.045,1.175,depth);
    K.box(g,m.gold,s*(span/2-.069),1.196,-depth/2,.062,.038,depth);
    for(let i=0;i<2;i++){
      const art=K.anchor(g,'wallPrint',s*(span/2-.098),1.942,-1.65-2.09*i);
      art.rotation.y=-s*Math.PI/2;
      K.box(art,K.m.walnut,0,0,0,.681,.855,.048);
      K.box(art,m.ivory,0,0,.025,.593,.758,.01);
      K.box(art,i ? m.teal : m.sky,0,0,.034,.48,.607,.01);
      K.egg(art,m.saffron,-.105,.122,.041,.087,.087,.008,10);
      for(let j=0;j<4;j++)K.box(art,j%2?m.white:m.rose,.02,-.098-.037*j,.041,.346,.018,.012);
    }
    for(let j=0;j<3;j++){
      const x=s*span*.263, z=-.672-j*(depth-1.66)/2, pen=2.04+.34*scatter(w,j,s);
      K.cylOn(g,m.iron,x,pen,z,.009,3.037-pen,7);
      K.cylOn(g,walnut ? m.gold : coffee ? m.tile : m.teal,x,pen,z,.169,.17,14,.047);
      K.egg(g,warm,x,pen-.041,z,.086,.089,.086,10);
    }
  }
  for(let j=0;j<4;j++)K.box(g,walnut ? m.wood : m.stone,0,2.995,-.36-j*(depth-.72)/3,span,.112,.122);
  stock(b,K.anchor(g,'pantry',0,0,-depth+.343),span-.227,pharmacy,coffee);
  const x=service(b, side, coffee, pharmacy);
  const tables=[];
  if(!pharmacy){
    const dining=K.anchor(g,'diningRoom',0,.032,0);
    for(const z of [-1.287,-3.711]) tables.push(table({...b,g:dining},-side*(w/2-.867),z,side*.041));
  }else{
    const shelf=K.anchor(g,'dispensary',-span/2+.356,0,-1.94);
    shelf.rotation.y=Math.PI/2;
    stock(b,shelf,2.87,true,false);
  }
  return { id, depth, width:w, centre:g.position.x, counter:x, tables };
}
