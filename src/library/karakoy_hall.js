/** Karaköy passenger hall. Metres above the pier deck, +Z out to sea. */
import { emit, loft, profileX, softBlock } from './arch/geometry.js';
import { createSheetAtlas } from './streetscape/atlas.js';
import { fitText } from './streetscape/lettering.js';
import { ellipse, move, rectPath, rgb, strokePath } from './streetscape/raster.js';

const sides = [-1, 1], halfPi = Math.PI / 2;
const navy = '#162B44', white = '#FAF9EA', teal = '#107D78', yellow = '#F6B422';
const soffit = 3.22;

function finishes(K) {
  return {
    enamel: K.mat('#EEECE0', .38, .19), steel: K.mat('#BAC1BF', .29, .56),
    rail: K.mat('#879498', .23, .69), trim: K.mat('#525E63', .39, .46),
    frame: K.mat('#293239', .41, .36), black: K.mat('#11181C', .54, .09),
    vinyl: K.mat('#262F33', .53, .04), ceiling: K.mat('#1C2225', .76, .1),
    blue: K.mat('#2C7882', .38, .16),
    glass: K.mat('#8BBDC7', .15, .07, { transparent: true, opacity: .27, depthWrite: false }),
    light: K.mat('#FFF9E9', .32, .06, { emissive: '#FFFAEB', emissiveIntensity: 1.4 }),
    green: K.mat('#65F399', .24, .1, { emissive: '#18FF66', emissiveIntensity: .9 }),
  };
}

function line(sheet, value, x, y, width, cap, ink, face = 'plate', keep = null) {
  const type = fitText(face, value, width, { cap, tracking: .036 });
  sheet.fill(move(type.contours, x - type.width / 2, y + type.cap / 2), ink, { keep });
}

function paper(sheet, colour) {
  const base = rgb(colour);
  return sheet.each(() => base);
}

function book(sheet, x, y, size) {
  for (const side of sides) {
    for (let i = 0; i < 3; i++) {
      const page = [[.02,.36],[.022,-.29],[.43,-.42],[.39,.23]];
      sheet.fill(move([page.map(([u,v]) => [side * (u + i * .065), v + i * .085])], x, y, size), teal);
    }
  }
}

// Four bays of printed glazing above the admission line.
function bookshop(K, hall, atlas, m) {
  const g = K.anchor(hall, 'bookshopTransom', 0, 4.4, 12);
  const print = atlas.face(8.8, 2.16, s => {
    paper(s, '#E7E9DD');
    line(s, 'İSTANBUL', 3.3, 1.09, 1.95, .26, navy, 'geometric');
    line(s, 'KİTAPÇISI', 5.5, 1.09, 1.95, .26, navy, 'geometric');
    for (const x of [1.1,7.7]) book(s, x, 1.08, .52);
    line(s, 'İSTANBUL', 3.3, .28, 1.2, .095, navy, 'roman');
    line(s, 'BÜYÜKŞEHİR BELEDİYESİ', 3.3, .43, 1.42, .054, navy);
    s.fill(rectPath(5, .14, 1, .39), navy);
    line(s, 'KÜLTÜR AŞ', 5.5, .34, .84, .115, white);
    for (const [i, label] of ['KİTAP','KAFE','HEDİYE'].entries())
      line(s, label, 1.26 + i * 2.2, 1.84, .92, .12, teal);
    book(s, .76, 1.83, .24);
    s.fill(ellipse(3.044,1.824,.077,.065),teal).fill(ellipse(3.044,1.824,.05,.037),'#E7E9DD');
    s.fill([[[2.81,1.76],[3.02,1.76],[2.99,1.902],[2.84,1.902]]], teal)
      .fill(rectPath(2.8,1.924,.24,.018),teal);
    for (const x of [5.02,5.157]) s.fill(rectPath(x,1.79,.109,.15),teal).fill(ellipse(x+.055,1.747,.054,.035),teal);
    line(s, 'KARAKÖY', 7.7, 1.84, 1.38, .115, navy, 'geometric');
  }, { ppm: 186 });
  atlas.box(g, navy, 0, 0, 0, 8.8, 2.16, .038, { faces: { nz: print } }).name = 'İSTANBUL KİTAPÇISI';
  for (const x of [-3.3,-1.1,1.1,3.3]) K.box(g, m.glass, x, 0, -.029, 2.18, 2.15, .012);
  for (const x of [-4.4,-2.2,0,2.2,4.4]) K.box(g, m.frame, x, 0, 0, .043, 2.2, .105);
  for (const y of [-1.078,-.395,.395,1.078]) K.box(g, m.frame, 0, y, -.012, 8.85, .041, .09);
}

// The paint between the diode centres stays faintly lit at a distance.
function display(atlas, destination, time) {
  return atlas.face(2.42, .36, s => {
    paper(s, '#0E090B');
    const dot = (u,v) => .44 + .56 * Math.min(1, Math.max(0, 1.32 - 4 * ((u * 72 % 1 - .5)**2 + (v * 72 % 1 - .5)**2)));
    const red = '#FF392C';
    if (time) {
      s.fill(strokePath([[.025,.025],[2.395,.025],[2.395,.335],[.025,.335]],.009,true), '#D42A21');
      s.fill(rectPath(.802,.026,.009,.308), '#D42A21');
      line(s, time, .414, .189, .665, .184, red, 'plate', dot);
    }
    line(s, destination, time ? 1.6 : 1.21, .188, time ? 1.45 : 2.28, .168, red, 'plate', dot);
  }, { ppm: 384 });
}

function suspended(K, hall, atlas, m, x, z, yaw, w, face, back, lit = false) {
  const g = K.anchor(hall, 'overheadBoard', x, 2.69, z);
  g.rotation.y = yaw;
  const h = w * face.h / face.w;
  for (const side of sides) K.cylOn(g, m.rail, side*w*.34, h/2, 0, .016, soffit + .018 - 2.69 - h/2, 8);
  K.box(g, m.frame, 0, 0, 0, w+.07, h+.065, .105);
  atlas.box(g, '#101517', 0, 0, .055, w, h, .008, { faces: { pz: face }, metal: lit });
  if (back) atlas.box(g, navy, 0, 0, -.055, w, h, .008, { faces: { nz: back } });
  return g;
}

function wayfinding(atlas, exit) {
  return atlas.face(1.84, .34, s => {
    paper(s, exit ? '#12604C' : navy);
    s.fill(rectPath(0,.315,s.w,.025), exit ? white : yellow);
    s.fill(strokePath([[.1,.161],[.183,.077],[.266,.161]],.026),white)
      .fill(rectPath(.17,.083,.026,.168),white);
    line(s, exit ? 'ÇIKIŞ' : 'VAPURLAR', .8, .155, .87, .123, white);
    line(s, exit ? 'Exit' : 'Ferries', 1.525, .155, .468, .095, white);
  }, { ppm: 240 });
}

function information(K, hall, atlas, m) {
  // Afternoon snapshot of the two inner-city lines via Eminönü.
  const routes = [['KADIKÖY',25],['EMİNÖNÜ',25],['ÜSKÜDAR',35]];
  const time = mins => (13 + Math.floor(mins/60)) + ':' + String(mins%60).padStart(2,'0');
  const boards = [], exit = wayfinding(atlas, true), ferries = wayfinding(atlas, false);
  K.boxOn(hall, m.frame, 0, 2.91, 12, 8.89, .39, .32);
  for (const x of [-4.41,-2.2,0,2.2,4.41]) K.box(hall, m.black, x, 3.105, 11.837, .016, .386, .012);
  for (const [i, [to, first]] of routes.entries()) {
    const face = display(atlas,to,time(first));
    const board = suspended(K,hall,atlas,m,(1-i)*3,11.855,Math.PI,2.42,face,null,true);
    board.name = to + ' ' + time(first);
    boards.push(board);
  }
  for (const side of sides) {
    const route = side > 0 ? 'EMİNÖNÜ - KADIKÖY' : 'EMİNÖNÜ - ÜSKÜDAR';
    const board = suspended(K,hall,atlas,m,side*6.61,37.5,-side*halfPi,3.5,display(atlas,route),null,true);
    board.name = route;
    boards.push(board);
  }
  for (const z of [17.4,28.2]) suspended(K,hall,atlas,m,0,z,Math.PI,2.13,ferries,exit);
  suspended(K,hall,atlas,m,0,47.4,0,2.13,exit,null);

  const stop = K.anchor(hall, 'timetable', -3.65, 0, 15.3);
  stop.rotation.y = -.34;
  const poster = atlas.face(1.12,1.35,s => {
    paper(s, white).fill(rectPath(0,0,s.w,.229),navy).fill(rectPath(0,.229,s.w,.026),yellow);
    line(s,'ŞEHİR HATLARI',.56,.064,.9,.042,white);
    line(s,'KARAKÖY',.56,.157,.94,.084,white,'geometric');
    line(s,'Kalkış saatleri  /  Departures',.56,.322,1,.056,navy);
    for (const [i, [to,first]] of routes.entries()) {
      const u = .21 + .35*i;
      line(s,to,u,.433,.3,.047,navy);
      for (let row=0; row<6; row++) {
        const v = .57 + row*.13;
        if (!(row % 2)) s.fill(rectPath(u-.174,v-.065,.348,.13),'#DCE6E8');
        line(s,time(first + (to === 'EMİNÖNÜ' ? 10 : 20)*row),u,v,.27,.064,navy);
      }
    }
  }, { ppm: 296 });
  for (const x of [-.526,.526]) {
    K.boxOn(stop,m.rail,x,0,0,.22,.035,.46);
    K.boxOn(stop,m.trim,x,.033,0,.072,.6,.072);
  }
  K.boxOn(stop,m.frame,0,.58,0,1.206,1.44,.115);
  atlas.box(stop,navy,0,1.3,-.06,1.12,1.35,.009,{ faces: { nz: poster } });
  return { boards, stop };
}

// The drum turns about an inclined axis. At rest one arm is horizontal
// across the lane and the other two hang below, fore and aft.
function tripod(K, g, m, side) {
  const origin = [side*.179,.824,0];
  K.rod(g,m.trim,[side*.092,.911,0],origin,.105,16);
  K.rod(g,m.rail,origin,[side*.2,.803,0],.094,16);
  for (let i=0; i<3; i++) {
    const a = i * Math.PI * 2 / 3, c = Math.cos(a);
    const point = r => [origin[0]+side*r*(1+c)/2, origin[1]+r*(c-1)/2, r*Math.sin(a)/Math.SQRT2];
    K.rod(g,m.rail,point(.065),point(.53),.0215,12);
    K.rod(g,m.steel,point(.062),point(.113),.028,12);
    K.rod(g,m.black,point(.526),point(.538),.0216,10);
  }
}

function admission(K, hall, atlas, m) {
  const barrier = K.anchor(hall,'admission',0,0,11.9);
  const reader = atlas.face(.177,.26,s => {
    paper(s,'#0F1922').fill(rectPath(.015,.016,.147,.075),'#23495D');
    line(s,'İstanbulkart',.0885,.052,.13,.015,white);
    for (const r of [.023,.036,.049]) {
      const wave = ellipse(.066,.17,r,r,14,-.85,.85)[0];
      s.fill(strokePath(wave,.004),white);
    }
    s.fill(ellipse(.069,.17,.006),white).fill(rectPath(.05,.232,.077,.005),'#7BEAA2');
  }, { ppm: 720 });
  const access = atlas.face(.148,.148,s => {
    paper(s,'#135BA4').fill(ellipse(.064,.032,.013),white);
    s.fill(strokePath([[.062,.052],[.069,.085],[.096,.085],[.112,.113],[.124,.108]],.011),white);
    s.fill(strokePath([[.066,.065],[.09,.065]],.009),white);
    s.fill(strokePath(ellipse(.061,.095,.031,.031,22,.25,4.36)[0],.009),white);
  }, { ppm: 640 });
  const gates = [];
  for (const side of sides) {
    for (let i=0; i<3; i++) {
      const g = K.anchor(barrier,'turnstile.'+gates.length,side*(1.81 + i*.855));
      gates.push(g);
      K.boxOn(g,m.trim,0,0,0,.254,.073,1.055);
      emit(K,g,m.steel,softBlock(-.117,.117,.061,1.028,-.515,.515,.018));
      K.box(g,m.trim,0,.49,-.517,.193,.767,.007);
      K.box(g,m.steel,0,.487,-.523,.18,.746,.007);
      for (const y of [.163,.648]) K.cyl(g,m.black,side*.046,y,-.528,.013,.008,10).rotation.x = halfPi;
      K.box(g,m.black,0,.933,-.52,.112,.097,.018);
      K.box(g,m.green,0,.933,-.531,.066,.007,.006);
      for (const d of sides) K.box(g,m.green,side*.018,.933+d*.014,-.531,.042,.008,.006).rotation.z = -side*d*.76;
      K.box(g,m.trim,0,1.031,0,.227,.021,.966);
      emit(K,g,m.black,profileX([[-.492,1.037],[-.482,1.068],[-.238,1.176],[-.2,1.169],[-.15,1.037]],.207));
      const pad = atlas.box(g,navy,0,1.127,-.361,.177,.26,.012,{ faces: { pz: reader } });
      pad.rotation.set(-1.155,Math.PI,0,'YXZ');
      tripod(K,g,m,side);
      if (i === 0) atlas.box(g,navy,0,.757,-.53,.148,.148,.009,{ faces: { nz: access } });
    }
    // The centre leaves are parked parallel to the direction of travel.
    const x = side*1.644;
    K.cylOn(barrier,m.rail,x,0,-.39,.034,1.05,14);
    K.boxOn(barrier,m.glass,x,.196,.389,.019,.798,1.56);
    for (const y of [.201,.998]) K.rod(barrier,m.rail,[x,y,-.39],[x,y,1.17],.018);
    K.cylOn(barrier,m.rail,x,.204,1.17,.017,.79,10);
    K.box(barrier,m.blue,x,.816,.39,.021,.043,1.54);
    // Outer handrail returns towards the entrance.
    for (const z of [-2.29,-.92,.55]) {
      K.cylOn(barrier,m.rail,side*4.355,0,z,.032,.943,12);
      K.cylOn(barrier,m.steel,side*4.355,0,z,.082,.024,14);
    }
    for (const y of [.529,.94]) K.rod(barrier,m.rail,[side*4.355,y,-2.29],[side*4.355,y,.55],.024,12);
    K.boxOn(barrier,m.glass,side*4.355,.16,-.87,.014,.743,2.81);
  }
  return gates;
}

// A shallow saddle in the pan, a bowed back and a rolled lip at the knees.
// Form one chair and reuse its geometry along all the four-place beams.
function chair(K, m) {
  const g = K.group();
  const rings = [-.258,-.242,0,.242,.258];
  const pan = [[-.205,.411],[-.196,.436],[.188,.455],[.228,.452],[.244,.438],[.242,.415],[.22,.4],[-.186,.399]];
  const back = [[-.213,.52],[-.176,.526],[-.183,.603],[-.303,.933],[-.324,.951],[-.351,.946],[-.365,.923],[-.238,.55]];
  for (const section of [pan,back]) {
    const pad = loft(rings.map(x => section.map(([z,y]) => {
      const edge = Math.abs(x) > .25, bow = (x/.258)**2;
      if (section === pan) return [x, y + .012*bow - (edge && y>.43 ? .009 : 0), edge ? z*.95 : z];
      return [x, edge ? .732 + (y-.732)*.94 : y, z + .022*bow];
    })));
    emit(K,g,m.vinyl,pad,{ crease: .94 });
  }
  const shell = [[.208,.387],[.208,.403],[-.166,.408],[-.2,.44],[-.349,.924],[-.369,.929],[-.22,.428],[-.184,.39]];
  emit(K,g,m.enamel,profileX(shell,.515));
  K.box(g,m.enamel,0,.37,0,.166,.057,.17);
  return g;
}

function seating(K, hall, m) {
  const place = chair(K,m), seats = [];
  const foot = [[-.268,.012],[.25,.012],[.24,.032],[.111,.056],[.082,.091],[.056,.255],
    [.088,.306],[.092,.345],[-.118,.345],[-.074,.25],[-.12,.074],[-.16,.044],[-.257,.034]];
  const end = [[.19,.382],[.18,.408],[-.155,.411],[-.2,.452],[-.35,.938],[-.376,.937],
    [-.234,.435],[-.172,.377],[-.082,.321],[.051,.322],[.12,.373]];
  function bench(x, z, side) {
    const g = K.anchor(hall,'seatBeam.'+seats.length,x,0,z);
    g.rotation.y = side*halfPi;
    K.box(g,m.trim,0,.339,0,2.257,.085,.094);
    for (const d of sides) {
      const leg = d*.76, arm = d*1.115;
      emit(K,g,m.enamel,profileX(foot,.102,leg));
      K.boxOn(g,m.trim,leg,0,-.009,.092,.015,.485);
      emit(K,g,m.enamel,profileX(end,.046,arm));
      K.pipe(g,m.enamel,[[arm,.672,-.277],[arm,.668,-.172],[arm,.649,.132],
        [arm,.633,.169],[arm,.579,.166],[arm,.395,.088]],.018,8,false,10);
      K.cyl(g,m.rail,d*1.14,.364,0,.023,.012,10).rotation.z = halfPi;
    }
    for (let i=0; i<4; i++) {
      const x = (i-1.5)*.548;
      const unit = place.clone();
      unit.position.x = x;
      g.add(unit);
      seats.push(K.anchor(g,'seat.'+seats.length,x,.446,0));
    }
  }
  for (const side of sides) {
    for (const z of [21.55,24.2,26.85,29.5,32.15,34.8,40.2,42.85,45.5,48.15,50.8,53.45]) {
      for (const facing of sides) bench(side*2.41 + facing*.39,z,facing);
    }
    for (const z of [24.2,50.65,61.15]) bench(side*6.86,z,-side);
  }
  bench(-6.86,16.8,1);
  return seats;
}

function fittings(K, hall, m) {
  for (const side of sides) {
    for (const z of [21.2,27.9,47.5,55.9,64.3]) {
      const post = K.anchor(hall,'hallColumn',side*4.93,0,z);
      K.cylOn(post,m.enamel,0,0,0,.178,soffit,24);
      K.cylOn(post,m.rail,0,0,0,.197,.147,24);
      K.cylOn(post,m.trim,0,.145,0,.184,.016,24);
      K.cylOn(post,m.steel,0,soffit-.11,0,.19,.128,24,.251);
    }
    for (const z of [20.62,28.41,55.33,64.89]) {
      const bin = K.anchor(hall,'bin',side*4.93,0,z);
      K.cylOn(bin,m.trim,0,0,0,.181,.056,20);
      K.cylOn(bin,m.blue,0,.055,0,.182,.613,24,.208);
      K.lathe(bin,m.steel,[[.209,.64],[.218,.649],[.218,.705],[.19,.73],
        [.125,.73],[.115,.711],[.115,.661],[.209,.64]],0,0,0,24);
      K.cylOn(bin,m.black,0,.668,0,.118,.014,24);
      for (const y of [.1,.58]) K.cylOn(bin,m.rail,0,y,0,.19+.042*y,.017,24);
    }
  }
}

function ceiling(K, hall, m) {
  const g = K.anchor(hall,'suspendedCeiling',0,soffit,0);
  const start = 12.06, step = .6, end = start + 90*step, stair = start + 14*step;
  // Black acoustic panels in a narrow exposed metal grid. Shorten the
  // eastern runs over the stairwell, including the fittings and the trim.
  K.boxOn(g,m.ceiling,-1.395,.015,(start+stair)/2,12.09,.034,stair-start);
  K.boxOn(g,m.ceiling,0,.015,(stair+end)/2,14.88,.034,end-stair);
  for (let i=0; i<=90; i++) {
    const short = i<14;
    K.boxOn(g,m.trim,short ? -1.395 : 0,.003,start+i*step,short ? 12.09 : 14.88,.016,.014);
  }
  for (let i=-12; i<=12; i++) {
    const from = i>7 ? stair : start;
    K.boxOn(g,m.trim,i*.59,0,(from+end)/2,.019,.018,end-from);
  }
  // Glazed windbreak separates the waiting area from the end lobby.
  // A clear central pair of leaves retains a view to the water.
  for (const s of sides) {
    for (let i=0;i<5;i++){
      const x=s*(1.34+1.214*(i+.5));
      K.box(hall,m.glass,x,1.601,55.12,1.188,3.18,.042);
      K.box(hall,m.frame,x-s*.601,1.609,55.12,.054,3.218,.079);
      for (const y of [.092,1.025,2.48]) K.box(hall,m.trim,x,y,55.12,1.217,.067,.074);
    }
  }
  K.box(hall,m.frame,0,2.49,55.12,2.69,.115,.102);
  K.box(hall,m.glass,0,2.875,55.12,2.64,.651,.042);
  K.boxOn(g,m.frame,4.638,0,(start+stair)/2,.04,.038,stair-start);
  for (const side of sides) {
    for (const lane of [3.5,10.5]) {
      const x = side*lane*.59;
      for (let row=2; row<89; row+=6) {
        if (side>0 && lane>7 && row<14) continue;
        const z = start + (row+1.5)*step;
        K.box(g,m.frame,x,-.002,z,.143,.028,1.8);
        K.box(g,m.light,x,-.014,z,.083,.012,1.751);
        for (const d of sides) K.box(g,m.rail,x+d*.056,-.015,z,.013,.022,1.777);
      }
    }
    for (let row=7; row<90; row+=12) {
      const x = side*5.5*.59, z = start + (row+.5)*step;
      K.box(g,m.trim,x,.002,z,.563,.032,.551);
      K.box(g,m.black,x,-.015,z,.492,.012,.494);
      for (let j=-4; j<=4; j++)
        K.box(g,m.trim,x,-.024,z+j*.051,.473,.025,.015).rotation.x = .54;
      K.cyl(g,m.enamel,side*.885,-.002,z,.087,.035,16);
      K.cyl(g,m.trim,side*.885,-.03,z,.053,.025,16,.073);
    }
    for (const z of [12.55,36.3,38.7]) {
      const x = side*(z<14 ? 3.91 : 7.13);
      K.cyl(g,m.trim,x,-.039,z,.109,.115,16);
      K.lathe(g,m.black,[[0,-.155],[.046,-.142],[.082,-.113],[.09,-.093],[0,-.093]],x,0,z,16);
    }
  }
}

/** Returns the baked hall group with placement nodes under userData.anchors. */
export function buildKarakoyHall(K, deck) {
  const hall = K.anchor(deck,'KarakoyHall');
  const m = finishes(K), atlas = createSheetAtlas(K);
  // The same atlas serves the printed glass and the independently lit LEDs.
  for (const mat of [atlas.mats.matte, atlas.mats.metal]) {
    mat.emissiveMap = mat.map;
    mat.emissive.set(0xffffff);
    mat.emissiveIntensity = mat === atlas.mats.metal ? 1.65 : .19;
    mat.roughness = mat === atlas.mats.metal ? .39 : .26;
    mat.metalness = .08;
  }
  bookshop(K,hall,atlas,m);
  const { boards, stop } = information(K,hall,atlas,m);
  const gates = admission(K,hall,atlas,m);
  const seats = seating(K,hall,m);
  fittings(K,hall,m);
  ceiling(K,hall,m);
  hall.userData.anchors = { gates, seats, boards, timetable: stop };
  atlas.finish();
  K.applyShadowDefaults(hall);
  K.bakeStaticGroup(hall);
  return hall;
}
