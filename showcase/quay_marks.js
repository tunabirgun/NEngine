/** Hand-painted additions in the bank frame. The green screen and the
 * municipal boards follow the quay photograph. Artwork and tears are original.
 * Shutter reference https://agirlinistanbul.com/istanbul-street-art-graffiti-murals/
 */
import { createSheetAtlas } from '../src/library/streetscape/atlas.js';
import { ellipse, move, noise, rectPath, step, stream } from '../src/library/streetscape/raster.js';
import { fitText } from '../src/library/streetscape/lettering.js';

const ink='#282534',chalk='#EEEBD6',west=-Math.PI/2;

// Uneven strokes laid out in metres. Give the crossings their own keylines
// and leave faint, wider passes of overspray under the high-pressure strokes.
function curve(points){
  const path=[];
  for(let i=1;i<points.length;i++){
    const p=points[i-2]||points[i-1],q=points[i-1],r=points[i],s=points[i+1]||r;
    for(let j=0;j<6;j++){
      const t=j/6;
      path.push([0,1].map(k=>q[k]+t*.5*(r[k]-p[k]+t*(2*p[k]-5*q[k]+4*r[k]-s[k]+
        t*(3*(q[k]-r[k])-p[k]+s[k])))));
    }
  }
  path.push(points.at(-1));
  return path;
}
function fade(s,seed,amount){
  s.adjust((x,y,[r,g,b,a])=>{
    if(!a)return;
    const dust=noise(x*94,y*94,seed),wash=noise(8*x,y*1.68,seed+1);
    const pitting=step(.19,.43,dust*.67+wash*.33);
    const grey=(wash-.5)*23+(dust-.5)*18;
    return [r+grey,g+grey,b+grey,a*amount*pitting*(.81+.19*wash)];
  });
}

function outline(s){
  const random=stream(311),slate='#332A40',mint='#53CFBF',lime='#B9D442';
  const loops=[
    [[.21,1.61],[.47,.73],[.91,.61],[.73,1.11],[.65,1.44],[1.16,.99],[.99,1.75]],
    [[1.04,.92],[1.45,.61],[1.47,1.31],[1.82,1.51],[1.88,.85],[2.2,.67],[2.05,1.63]],
    [[2.02,.92],[2.5,.6],[2.89,.76],[2.6,1.12],[2.33,1.15],[2.5,1.58],[2.97,1.42]],
    [[3.02,1.69],[3.22,.77],[3.71,.61],[3.83,.91],[3.45,1.14],[3.85,1.62]],
    [[4.03,1.65],[4.18,1.02],[4.62,.73],[4.69,1.29],[4.41,1.61],[4.13,1.51]],
    [[5.29,.81],[4.96,.67],[4.78,.97],[5.26,1.39],[5.06,1.66],[4.72,1.58]],
  ].map(curve);
  const upper=[[.17,.77],[.48,.25],[.53,.62],[1.02,.11],[.96,.57],[1.54,.25],
    [1.35,.72],[1.91,.18],[2.01,.52],[2.48,.19],[2.7,.57],[3.26,.15],[3.19,.62],
    [3.82,.23],[3.75,.69],[4.35,.16],[4.29,.55],[4.89,.18],[4.59,.56],[5.28,.46]];
  for(const [w,c] of [[.18,'#20262D'],[.119,'#EFBEB0'],[.086,'#BF495D']])
    s.line(upper,w,c,{alpha:.92});
  for(const path of loops){
    s.line(path,.536,mint,{alpha:.11});
    s.line(path,.461,mint);
    s.line(move([path],.021,.064)[0],.378,slate);
  }
  for(const [i,path] of loops.entries()){
    const pale=i%2?'#ADCF51':'#C9D848';
    s.line(path,.307,slate);
    s.line(path,.241,pale);
    s.line(move([path],-.027,-.045)[0],.109,lime);
    s.line(move([path.slice(1,10)],-.061,-.051)[0],.035,chalk,{alpha:.91});
    const [u,v]=path.at(-1);
    s.line([[u,v],[u-.013,v+.13+random()*.19]],.012,pale,{alpha:.83});
  }
  for(let i=0;i<51;i++){
    const u=.16+5.21*random(),v=.11+1.95*random();
    s.fill(ellipse(u,v,.006+.018*random()),i%3?mint:chalk,{alpha:.74});
  }
  fade(s,810,.95);
}

// Angular silver piece on the ribbed shop screen. The hooked corners, shadow
// cutouts and little handstyle underneath are drawn independently.
function silver(s){
  const purple='#77566D',ice='#AACAD1',dark='#313540';
  const strokes=[
    [[.18,.63],[.94,.21],[.57,.83],[1.31,.37],[.87,1.35],[.45,1.57],[.71,1.08],[.17,1.31],[.63,.56]],
    [[1.03,.89],[1.67,.18],[1.85,.32],[1.57,.75],[2.18,.42],[1.84,1.18],[1.32,1.45],[1.45,1.03],[1.01,1.34]],
    [[1.94,.83],[2.57,.26],[2.32,.83],[2.98,.24],[2.52,1.01],[2.81,1.39],[2.33,1.11],[2.03,1.47]],
    [[2.82,.75],[3.19,.28],[3.82,.16],[3.49,.56],[3.19,.66],[3.68,1.04],[2.85,1.4],[3.15,.97]],
    [[3.65,.84],[4.41,.18],[4.25,.71],[4.97,.36],[4.49,1.27],[4.03,1.47],[4.36,.97],[3.65,1.24],[4.03,.64]],
  ];
  for(const path of strokes){
    s.line(path,.309,purple,{alpha:.27});
    s.line(move([path],.063,.132)[0],.225,purple);
  }
  for(const path of strokes){
    s.line(path,.227,dark);
    s.line(path,.144,ice);
    s.line(move([path.slice(0,3)],-.017,-.046)[0],.032,chalk);
  }
  s.line(curve([[.34,1.64],[1.89,1.46],[3.78,1.56],[4.55,1.4]]),.049,dark);
  s.line([[4.29,1.39],[4.67,1.36],[4.4,1.57]],.048,dark);
  fade(s,276,.76);
}

function hand(s,tint,seed){
  const random=stream(seed),h=s.h,w=s.w;
  for(let i=0;i<5;i++){
    const u=(i+.54)*w/5.54, d=w/6;
    const stroke=[[u-.4*d,h*.71],[u+d*.61,h*(.09+.18*random())],[u+d*.31,.6*h],
      [u+d*(.48+.65*random()),h*(.31+.1*random())],[u+.74*d,h*(.65+.21*random())]];
    s.line(i%2?curve(stroke):stroke,.019+random()*.036,tint);
  }
  s.line(curve([[.04*w,.86*h],[w*.41,h*.78],[.96*w,.81*h],[.71*w,.91*h]]),.027,tint);
  s.line(curve([[.12*w,h*.31],[w*.23,h*.095],[.39*w,.14*h]]),.026,tint);
  fade(s,seed,.78);
}

function fish(s){
  const curveOf=curve([[.15,.76],[.53,.39],[1.19,.42],[1.6,.763],[1.99,.414],
    [1.832,.851],[1.963,1.241],[1.569,.984],[1.03,1.294],[.491,1.218],[.15,.927],[.15,.76]]);
  s.fill([curveOf],'#B8CCC3');
  s.line(curveOf,.092,'#203747');
  s.line(curve([[.585,.457],[.714,.787],[.68,1.052],[.548,1.198]]),.061,'#344455');
  s.line(curve([[.749,.919],[1.097,.611],[1.37,.845],[1.049,1.093],[.941,.931]]),.065,'#AC543F');
  s.fill(ellipse(.408,.734,.126),chalk);
  s.fill(ellipse(.376,.737,.073),'#1B2A32');
  s.line([[.219,.953],[.41,.941]],.033,ink);
  for(const [u,v,l] of [[.3,.409,.081],[.171,.247,.05],[.522,.214,.039]]){
    const path=ellipse(u,v,l)[0];
    s.line([...path,path[0]],.029,chalk);
  }
  fade(s,127,.789);
}

// Paste residue and torn paper reveal the paint in strips. The ferry and
// route line use a two-colour municipal print palette.
function broadside(s,seed,intact){
  const {w,h}=s,navy='#293862',cream='#E9E2D1';
  s.fill(rectPath(.016,.022,w-.032,h-.04),cream);
  s.fill(rectPath(.042,.053,w-.084,.53*h),navy);
  const title=fitText('grotesque','KARAKÖY',w*.757,{cap:.084,tracking:.032});
  s.text(move(title.contours,(w-title.width)/2,.189),cream);
  s.fill([[[.13,.398],[w-.116,.398],[w-.189,.474],[.201,.474]]],cream);
  s.fill(rectPath(.218,.325,w-.431,.072),cream);
  s.fill(rectPath(.312,.266,w-.621,.062),cream);
  for(let i=0;i<5;i++)s.fill(rectPath(.253+i*.065,.348,.03,.025),navy);
  for(const v of [.528,.556]){
    const path=Array.from({length:27},(_,i)=>[.13+(w-.26)*i/26,v+.009*Math.sin(i*.96)]);
    s.line(path,.012,cream);
  }
  s.line([[.109,.839],[.263,.839],[.433,.713],[w-.118,.713]],.023,'#9D5136');
  for(const [x,y] of [[.129,.839],[.263,.839],[.433,.713],[w-.146,.713]]){
    s.fill(ellipse(x,y,.032),navy);
    s.fill(ellipse(x,y,.016),cream);
  }
  s.adjust((x,y,[r,g,b,a])=>{
    if(!a)return;
    const edge=Math.min(x,w-x,y,h-y),grain=noise(x*104,y*104,seed);
    const rip=.165*noise(x*7,y*4,seed)+.041*grain;
    const strip=Math.abs((x+.25*y)-.245);
    const cut=intact?y-.89*x-.583+1.21*rip:Math.min(.28-Math.abs(y-.53),.19-strip)+rip-.052;
    const paper=Math.min(edge-.183*rip, .05-cut);
    if(paper<0)return [0,0,0,0];
    if(paper<.029)return [212+31*grain,204+26*grain,186+22*grain,a*.82];
    return [r,g,b,a*(.71+.21*grain)];
  });
}

// Wrap the UVs around the metal folds. The broad faces, projecting ribs and
// returns all carry the same paint, with the screw heads left exposed.
function folds(a,g,face,x,y,z,ribs,vertical=true){
  const {w,h}=face,points=[],uv=[],idx=[];
  const span=vertical?w:h,lo=(vertical?x:y)-span/2;
  const profile=[[lo,0]];
  for(const [mid,half,depth] of ribs){
    if(mid-half<=lo||mid+half>=lo+span)continue;
    profile.push([mid-half,0],[mid-half,depth],[mid+half,depth],[mid+half,0]);
  }
  profile.push([lo+span,0]);
  for(const [j,[u,depth]] of profile.entries()){
    const t=(u-lo)/span,k=2*j;
    for(const i of [0,1]){
      const s=vertical?t:i,v=vertical?i:t;
      points.push(x+(s-.5)*w,y+(v-.5)*h,z+depth+.002);
      uv.push(s,v);
    }
    if(j)idx.push(...(vertical?[k-2,k,k+1,k-2,k+1,k-1]:[k-2,k+1,k,k-2,k-1,k+1]));
  }
  const geo=new a.T.BufferGeometry();
  geo.setAttribute('position',new a.T.Float32BufferAttribute(points,3));
  geo.setAttribute('uv',new a.T.Float32BufferAttribute(uv,2));
  geo.setIndex(idx);
  // Hard breaks at the corners of the rolled metal.
  const flat=geo.toNonIndexed();
  flat.computeVertexNormals();
  a.piece(g,flat,[[0,idx.length,face,false]],'decal',0,0,0,false);
}

export function quayMarks(K,bank){
  const root=K.anchor(bank,'Quay paint and paper'),a=createSheetAtlas(K,{width:1024});
  // West face of the green screen on the inland side of the enclosure.
  const green=a.anchor(root,'Forecourt screen',68.19,0,-19.83,west);
  a.decal(green,1.65,.97,s=>hand(s,'#DAB97E',61),
    {x:-1.89,y:1.263,z:.073,ppm:131}).rotation.y=.012;
  const shutterRails=Array.from({length:16},(_,j)=>[.218+j*.165,.02,.0265]);
  const mado=a.anchor(root,'Return shutter',-54.05,0,-29.92,west);
  folds(a,mado,a.face(2.171,1.743,fish,{ppm:151}),0,1.42,.2435,shutterRails,false);
  const tea=a.anchor(root,'Tea room shutter',60.667,0,-20.94);
  folds(a,tea,a.face(1.863,.96,s=>hand(s,chalk,9),{ppm:127}),0,1.463,.2435,shutterRails,false);

  // Screened frontage at Rıhtım Caddesi. Stay off the paired door leaves.
  const han=a.anchor(root,'Corrugated screens',3.9,0,-17.63);
  const ribs=Array.from({length:112},(_,i)=>[
    (Math.floor(i/7)-7.5)*1.06+(i%7-3)*.133,.017,.0235]);
  const foil=a.face(5.17,1.813,s=>{
    silver(s);
    for(let i=1;i<5;i++)s.fill(rectPath(i*1.06-.073,0,.016,s.h),null,{mode:'cut'});
  },{ppm:124});
  folds(a,han,foil,-4.77,1.203,.134,ribs);
  for(const [x,seed] of [[-.53,57],[.53,87]]){
    folds(a,han,a.face(.8,1.128,s=>broadside(s,seed,seed===57),{ppm:180}),x,1.393,.134,ribs);
  }
  folds(a,han,a.face(1.885,.813,s=>hand(s,ink,74),{ppm:121}),6.36,1.221,.134,ribs);

  // The photographed charcoal return is left of the blue noticeboards.
  // It ends at z=-14.64, leaving the route inland of the works open.
  const end=a.anchor(root,'Municipal panels',80.6,0,0,west);
  const piece=a.face(5.55,2.13,outline,{ppm:94});
  for(const [i,u] of [-14.04,-12.84].entries()){
    a.box(end,'#414444',u,1.161,-.015,1.197,2.287,.091);
    a.box(end,'#898376',u,.099,-.011,1.192,.19,.363);
    const geo=new K.T.PlaneGeometry(1.185,2.066),uv=geo.attributes.uv;
    for(let j=0;j<uv.count;j++)uv.setX(j,(i+uv.getX(j))*.5);
    a.piece(end,geo,[[0,4,piece,false]],'decal',u,1.245,.034,false);
  }
  for(const u of [-14.61,-13.44])a.box(end,'#525A58',u,1.188,.027,.046,2.345,.047);
  a.box(end,'#848782',-13.44,2.365,.015,2.397,.075,.184);
  // Torn lower corners of the municipal hoarding. No paint over the type.
  for(const [i,u] of [-11.819,-8.974,-8.397,-5.84,-3.827].entries()){
    a.decal(end,.455,.262,s=>{
      const seed=57+7*i;
      s.adjust((x,y)=>{
        const v=s.h-y,rip=.096*noise(x*18,y*8,seed)+.028*noise(x*105,y*102,seed);
        const edge=rip+.087*Math.sin(8*x+seed)-v;
        if(edge<0)return;
        return edge<.014?[240,231,212,.95]:[113,119,120,.75];
      });
    },{x:u,y:.339,z:.102,ppm:144});
  }
  const sea=a.anchor(root,'Low works fence',0,0,-2.3545);
  a.decal(sea,2.413,.837,s=>hand(s,'#714842',31),{x:82.134,y:.891,ppm:132});
  a.decal(sea,.8,1.128,s=>broadside(s,45,false),{x:86.105,y:.879,ppm:155});
  a.finish(root);
  return root;
}
