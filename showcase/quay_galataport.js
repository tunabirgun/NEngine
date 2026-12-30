/** Eastern end of the hotel grounds, in the same quay frame as passengerQuay.
 * Planting, roof beds and terrace follow Enea's drawings. Bay widths and levels
 * are estimates for the straightened shoreline.
 * https://www.enea.ch/project/peninsula-istanbul/?lang=en
 * https://www.peninsula.com.cn/-/media/11---istanbul-property/events/fact-sheet/pit-pre-opening-mice-fact-sheet.pdf#page=4
 */
import { plan, shipyard } from '../src/library/ship_geometry.js';
import { archRing, emit, loft, plate, scatter, shell } from '../src/library/arch/geometry.js';
import { archCurve } from '../src/library/arch/rules.js';
import { createSheetAtlas } from '../src/library/streetscape/atlas.js';
import { fitText } from '../src/library/streetscape/lettering.js';
import { ellipse, move } from '../src/library/streetscape/raster.js';

const sides=[-1,1], west=202.5, east=290, sea=9.4;
const cream=0xf3eee3, stone=0xdbceb8, shade=0xbfb09a, frame=0x342d2c, iron=0x383a37;
const bronze=0x987555, brass=0xc8a678, zinc=0x696e79, green=0x155143, teak=0x956748;
const leaves=[0x405633,0x577040,0x74874a,0x8c965c,0x59795a,0x49613c];
const pick=(colors,...keys)=>colors[Math.floor(scatter(...keys)*colors.length)];

// Close the open section through the mansard and continue the five stone
// courses around the east end. The previous elevation ends at x=202.4.
function tiledReturn(K,parent) {
  const g=K.anchor(parent,'Çinili Han east',202.4,0,-18.22), b=shipyard(K,g);
  const w=11.01,d=22.38;
  const ashlar=K.mat('#F2E7D3',.81), pane=K.mat('#354F5D',.146,.367);
  const atlas=createSheetAtlas(K,{width:512});
  const pattern=atlas.face(.58,3.24,s=>{
    s.each((u,v)=>{
      const x=u*5/.58,y=v*28/3.24;
      const k=Math.min(x%1,y%1)<.055 ? -24 : 8*Math.sin(71*Math.floor(x)+13*Math.floor(y));
      return [239+k,189+k,104+k];
    });
    for(const y of [.345,1.62,2.895]){
      for(let i=0;i<8;i++)s.fill(move([[[0,0],[-.28,-.59],[0,-1.23],[.28,-.59]]],
        .29,y,y===1.62 ? .102 : .19,i*Math.PI/4),i%2?'#FFF0C9':'#275366');
      s.fill(ellipse(.29,y,.063,.063,10),'#A6572A');
    }
  },{ppm:116});
  const logo=atlas.face(2.64,.245,s=>{
    s.each(()=>[20,83,70]);
    const line=fitText('roman','COLOMBO',2.34,{cap:.134,tracking:.138});
    s.text(move(line.contours,(2.64-line.width)/2,.19),'#FFF0C9');
  },{ppm:126});
  b.box(stone,w/2,10.152,-d/2,w,20.304,d);
  for(const [y,h,u,c] of [
    [0,.252,.151,shade],[3.776,.186,.21,shade],[3.962,.186,.292,cream],
    [7.786,.139,.181,shade],[7.925,.212,.312,cream],[8.137,.113,.358,shade],
    [12.047,.113,.237,cream],[15.921,.108,.255,shade],
    [19.936,.166,.242,cream],[20.102,.127,.381,shade],[20.229,.151,.432,cream]
  ])b.box(c,(w+u)/2,y+h/2,-d/2,w+u,h,d+2*u);
  const ring=(y,u)=>[[0,y,-u],[w-u,y,-u],[w-u,y,-d+u],[0,y,-d+u]];
  emit(K,g,K.mat('#696E79',.444,.361),loft([ring(20.327,-.358),ring(23.683,.76)]),{name:'mansard'});
  b.box(0x454955,(w-.681)/2,23.738,-d/2,w-.681,.124,d-1.362);
  b.finish();
  for(const [face,span,cols] of [[0,w,4],[1,d,7],[2,w,4]]) {
    const wall=K.anchor(g,['Faience','Garden elevation','Kemankeş'][face],face?w:0,0,face===2?-d:0);
    wall.rotation.y=face*Math.PI/2;
    const f=shipyard(K,wall), pitch=span/cols;
    for(let k=0;k<cols;k++){
      const x=pitch*(k+.5), narrow=face===0&&k===2;
      const width=narrow?1.073:Math.min(2.27,pitch-.636), r=width/2;
      const arch=archCurve('round',width,{segments:14}), spring=7.456-r;
      emit(K,wall,pane,plate([[-r,4.311],...arch.points.map(([u,v])=>[u,v+spring]),[r,4.311]],.092,.07),{x});
      emit(K,wall,ashlar,archRing(arch,.166,.181,{z:.159,count:7,joint:.013}),{x,y:spring});
      f.box(frame,x,5.885,.14,.056,3.14,.077);
      f.box(frame,x,spring,.142,width,.064,.072);
      f.box(cream,x,4.251,.175,width+.417,.134,.337);
      for(const s of sides)f.box(cream,x+s*(r+.082),(4.311+spring)/2,.157,.161,spring-4.311,.206);
      f.box(frame,x,1.888,.071,width+.135,3.587,.163);
      f.box(0x354a52,x,1.884,.155,width,3.441,.036);
      f.box(frame,x,1.884,.181,.062,3.475,.052);
      f.box(frame,x,2.979,.18,width,.079,.056);
      if(face===2){
        f.box(green,x,3.183,.766,2.64,.068,1.314,[.285,0,0]);
        atlas.box(wall,'#145346',x,2.713,1.401,2.64,.245,.056,{faces:{pz:logo}});
      }
      for(let j=0;j<3;j++){
        const y=8.307+j*3.876, balcony=!narrow&&(j===1||(!face&&!j));
        const sill=y+(balcony ? .183 : .474),h=y+3.404-sill;
        f.box(frame,x,sill+h/2,.105,width+.154,h,.166);
        f.box([0x304958,0x405667,0x384b53][(k+j)%3],x,sill+h/2,.186,width,h-.134,.041);
        for(const s of narrow?[0]:sides)f.box(frame,x+s*width*.207,sill+h/2,.215,.051,h,.069);
        f.box(frame,x,sill+h-.541,.214,width,.067,.082);
        f.box(cream,x,sill-.056,.159,width+.268,.125,.325);
        if(!face){
          const motif=atlas.box(wall,'#E8B663',x,y+3.701,.112,.32,width+.129,.062,{faces:{pz:pattern}});
          motif.rotation.z=Math.PI/2;
        }
        if(balcony){
          f.box(cream,x,sill-.071,.279,width+.345,.142,.574);
          for(const y of [.123,.872])f.box(iron,x,sill+y,.503,width+.192,.061,.059);
          for(let i=-5;i<=5;i++)f.box(iron,x+i*(width+.145)/10,sill+.435,.501,.044,.875,.052);
          for(const s of sides)f.box(iron,x+s*(r+.078),sill+.872,.314,.052,.061,.421);
        }
      }
      if(!narrow){
        f.box(zinc,x,21.667,-.314,width*.9+.244,2.524,1.015);
        f.box(frame,x,21.678,.205,width*.9+.101,2.263,.089);
        f.box(0x304958,x,21.678,.241,width*.9,2.114,.04);
        f.box(frame,x,21.678,.267,.061,2.146,.048);
        f.box(zinc,x,22.927,-.281,width*.9+.382,.118,1.138);
      }
    }
    for(let i=0;i<=cols;i++){
      const x=i*pitch;
      if((face===0&&i===0)||(face===2&&i===cols))continue;
      f.box(cream,x,4.046,.044,.38,7.424,.186);
      if(face===0){
        for(let j=0;j<3;j++)atlas.box(wall,'#E8B663',x,10.197+j*3.876,.153,.472,3.821,.059,{faces:{pz:pattern}});
      }else f.box(cream,x,14.07,.042,.339,11.624,.155);
    }
    for(let i=0;i<Math.round(span/.59);i++)f.box(0x454955,(i+.5)*.59,22.014,-.198,.031,3.431,.044,[-.322,0,0]);
    f.finish();
  }
  atlas.finish();
  K.applyShadowDefaults(g);
  K.bakeStaticGroup(g);
}

// Bronze bands wrap the rounded corners. The lowermost bank
// of windows opens vertically from the ballroom onto the paved terrace.
function ballroom(b) {
  const front=-10.87, rear=-40.44, mid=247;
  const band=(y,h,e,colour)=>b.slab(colour,y,h,plan(25.7+e,rear-e,front+e,1.62+e,1.62+e,mid));
  band(0,17.21,0,0x304750);
  for(const y of [0,6.72,10.26,13.8,17.34]){
    band(y,.269,.266,bronze);
    band(y+.257,.098,.325,brass);
    if(y>0)band(y-.134,.137,.337,0x43392f);
  }
  for(const s of sides){
    const z=s>0?front:rear;
    for(let i=-8;i<=8;i++){
      const x=mid+i*2.826;
      for(const [level,base,h] of [[0,.34,6.22],[1,7.07,3.04],[2,10.61,3.04],[3,14.15,3.04]]){
        const y=base+h/2, shade=pick([0x263e44,0x334f55,0x46616a,0x456266,0x40595c],i,level,s);
        b.box(shade,x,y,z+s*.048,2.79,h,.11);
        b.box(0x6a8185,x,base+h*.864,z+s*.113,2.658,h*.213,.046);
        if(level||Math.abs(i)>5){
          const w=.256+scatter(i,s,level)*.514;
          b.box(i%2?0xc8b69f:0xa59580,x-1.281+w/2,base+h*.385,z+s*.119,w,h*.753,.056);
        }
        b.box(0x584739,x,y,z+s*.155,.054,h,.115);
        b.box(0x554438,x,base+.753*h,z+s*.161,2.824,.076,.11);
      }
    }
    for(let i=0;i<18;i++){
      const x=mid+(i-8.5)*2.826;
      b.box(bronze,x,8.701,z+s*.116,.188,17.338,.317);
      b.box(brass,x,8.701,z+s*.27,.052,17.338,.061);
    }
    // End elevations have a screened service core between two glazed bays.
    const end=mid+s*25.765;
    for(let i=-4;i<=4;i++){
      const v=(front+rear)/2+i*2.833;
      b.box(bronze,end,8.67,v,.263,17.34,.197);
      if(Math.abs(i)<2)for(let j=1;j<12;j++)b.box(0x896f56,end,8.67,v+j*.236,.166,17.21,.09);
      else for(const y of [5.18,9.32,12.91,16.45])b.box(0x798782,end,y,v,.093,.075,2.833);
    }
  }
  // Raised roof garden with twin service houses and rows of herb beds.
  band(17.69,.197,.053,0x968a78);
  for(const s of sides){
    const x=mid+s*20.36;
    b.box(0x817368,x,19.202,-25.11,9.34,2.666,10.866);
    b.box(0xb9afa2,x,20.586,-25.11,9.62,.168,11.111);
    for(let i=-7;i<=7;i++)b.box(0x574e46,x+i*.551,19.21,-19.634,.276,1.784,.106);
    b.box(0x4a6033,mid,18.24,-25.67+s*13.821,49.625,.977,.611);
    b.box(0x506936,mid+s*24.89,18.24,-25.67,.535,.977,27.63);
  }
  for(let j=-2;j<=2;j++)for(let i=-14;i<=14;i++){
    if(i===0 || Math.abs(i)>9&&Math.abs(j)<2)continue;
    const x=mid+i*1.642,z=-25.57+j*4.008;
    b.box(0x86775c,x,18.047,z,1.116,.359,2.33);
    for(const s of sides)b.box(pick(leaves,j,i,s),x+.258*s,18.291,z,.395,.31,2.203);
  }
  for(let i=-5;i<=5;i++)b.box(teak,mid+i*4.051,19.174,-12.71,.111,2.598,.112);
  for(const z of [-11.668,-12.71,-13.724])b.box(teak,mid,20.475,z,40.75,.151,.142);
  for(let i=-57;i<=57;i++)b.box(0xb59469,mid+i*.353,20.588,-12.71,.132,.109,2.289);
  for(let i=-8;i<=8;i++)tree(b,mid+2.762*i,-37.30,2.812+.74*scatter(i,818),i+74,17.89);
}

function tree(b,x,z,h,seed,base=.087){
  const dx=.137*Math.sin(seed),dz=.113*Math.cos(seed);
  b.pipe(0x594435,[x,base,z],[x+dx,base+.603*h,z+dz],.041+.013*h);
  for(let i=0;i<6;i++){
    const theta=i*2.4+seed, r=h*(.147+.076*scatter(i,seed,59));
    const u=x+dx+Math.sin(theta)*h*.164, v=z+dz+Math.cos(theta)*h*.163;
    const y=base+h*(.54+.245*scatter(i,seed,61));
    b.pipe(0x664b39,[x+dx*.68,base+.38*h,z+dz*.68],[u,y,v],.011*h);
    const c=seed%9===0?pick([0xb9797f,0xb68785,0xd49c95,0x798554],i,seed):pick(leaves,i,seed);
    b.ball(c,u,y,v,r,.978*r,r*1.27,[0,theta,.217]);
  }
  b.ball(pick(leaves,seed,34),x+dx,base+h*.818,z+dz,.216*h,.205*h,.227*h);
}

function bed(b,x,z,w,d,seed){
  b.box(0xaa9475,x,.212,z,w,.368,d);
  b.box(0x58703b,x,.416,z,w-.145,.119,d-.145);
  const n=Math.ceil(w*d*.463);
  for(let j=0;j<n;j++){
    const u=x+(w-1.08)*(scatter(seed,j,5)-.5),v=z+(d-1.072)*(scatter(seed,j,8)-.5);
    const r=.326+.398*scatter(j,seed,13);
    b.ball(pick(leaves,j,seed),u,.454+.337*r,v,r,.825*r,r*.92,[0,j,0]);
    if(j%7===0)b.ball(j%2?0xc19ba9:0xe4d5bc,u+.123,.511+1.115*r,v,.178,.143,.168);
  }
}

function pergola(b,x,z,span,run){
  for(const s of sides){
    b.box(0x72503a,x,2.823,z+s*run/2,span+.174,.346,.174);
    b.box(0x72503a,x+s*span/2,2.823,z,.174,.346,run+.125);
    const n=Math.ceil(run/3.68);
    for(let j=0;j<=n;j++)b.box(teak,x+s*span/2,1.428,z+run*(j/n-.5),.159,2.855,.159);
  }
  const n=Math.ceil(run/.263);
  for(let i=0;i<n;i++){
    const u=z+run*((i+.5)/n-.5);
    b.box(teak,x,3.037,u,span+.207,.134,.128);
    if(run>5)for(const s of sides){
      const tint=pick([0x798155,0x66733d,0x93859d,0xc2a3c7],s,i,188);
      b.ball(tint,x+s*span*.411,3.143,u,.826,.282,.448,[0,i,.17]);
    }
  }
}

// The event terrace uses inverted fabric parasols, supported from below
// by branching arms. The square rim and the dished centre read from above.
function parasol(K,g,b,linen,x,z) {
  const r=3.461;
  const surface=offset=>(u,v)=>{
    const a=2*u-1,c=2*v-1,q=Math.max(Math.abs(a),Math.abs(c));
    return [r*a,2.475+1.58*Math.sqrt(q)+.278*a*a*c*c+offset,r*c];
  };
  emit(K,g,linen,shell(8,8,surface(0),surface(.066)),{x,z,name:'Medina'});
  b.post(0x846844,x,1.378,z,.116,2.554);
  b.post(brass,x,.309,z,.26,.421);
  for(const i of sides)for(const j of sides){
    b.pipe(bronze,[x,2.116,z],[x+i*2.451,3.826,z+j*2.451],.043);
    b.pipe(brass,[x+i*2.451,3.826,z+j*2.451],[x+i*r,4.333,z+j*r],.029);
  }
}

function table(b,x,z,seed){
  b.post(iron,x,.469,z,.085,.752);
  b.post(0xd6b990,x,.842,z,.648,.073);
  for(let i=0;i<4;i++){
    const a=i*Math.PI/2+.23*scatter(seed,i),s=Math.sin(a),c=Math.cos(a);
    b.box(teak,x+s*.926,.321,z+c*.926,.39,.476,.361,[0,a,0]);
    b.box(cream,x+s*.926,.571,z+c*.926,.454,.092,.427,[0,a,0]);
    b.box(seed%4===0?green:0xc4b392,x+s*1.124,.763,z+c*1.124,.453,.54,.076,[0,a,0]);
    b.post(cream,x+.441*s,.891,z+.441*c,.127,.033);
  }
  b.post(brass,x,.981,z,.094,.216);
  b.ball(seed%2?0xedefcc:0xc77965,x,1.146,z,.124,.124,.121);
}

function terrace(K,g,b){
  const fabric=K.mat('#F4EBD6',.849,0,{bumpMap:K.tex.linen,bumpScale:.009});
  // Limestone flags end either side of the through walk.
  for(const s of sides){
    const z=-.743+s*4.916;
    for(let i=0;i<22;i++)for(let j=0;j<5;j++) {
      const c=pick([0xcbbda7,0xd1c3ab,0xcebea5,0xd5cab6],i,j,s);
      b.box(c,247+(i-10.5)*1.474,.053,z+(j-2)*1.629,1.461,.081,1.618);
    }
    for(let i=0;i<4;i++){
      const x=247+(i-1.5)*7.847;
      parasol(K,g,b,fabric,x,z);
      for(const u of sides)for(const v of sides)table(b,x+1.827*u,z+1.672*v,27*i+u+v*3+s);
    }
  }
  // Open timber rooms flank the terrace on the garden side.
  for(const s of sides) {
    const x=247+s*20.7;
    pergola(b,x,-5.752,4.322,3.598);
    for(const d of sides){
      b.box(teak,x,.279,-5.752+d*1.135,3.446,.465,.701);
      b.box(cream,x,.562,-5.752+d*1.135,3.448,.155,.713);
      b.box(0xcfc6a4,x,.832,-5.752+d*1.426,3.452,.481,.106);
      bed(b,x+d*3.382,-5.92,1.911,7.215,37+s+d);
      tree(b,x+d*3.38,-4.35,4.851+.56*scatter(s,d),59+s+d);
    }
    b.box(teak,x,.433,-5.752,2.354,.166,.698);
    for(const k of sides)b.box(iron,x+k*.872,.188,-5.752,.113,.36,.482);
  }
}

function promenade(b){
  const span=east-west,mid=(west+east)/2;
  b.box(0xcac1ab,mid,.036,-.467,span,.072,19.734);
  b.box(0x746c63,mid,.065,-.743,span,.041,1.659);
  for(const side of sides)b.box(0x998d7c,mid,.076,-.743+side*.845,span,.044,.089);
  const n=52;
  for(let i=0;i<n;i++){
    const x=west+span*(i+.5)/n;
    b.box(cream,x,.063,sea-.267,span/n-.013,.094,.783);
    b.post(iron,x,.616,sea-.7,.024,1.088);
    if(i%7===1){
      b.post(iron,x,.195,sea-.355,.122,.178);
      b.post(iron,x,.298,sea-.355,.173,.065);
    }
  }
  for(const y of [.192,1.164])b.box(0x575a59,mid,y,sea-.69,span,.045,.046);
  for(const x of [211.95,222.37,230.14,263.86,275.72,288.33]){
    b.post(iron,x,1.64,-1.869,.054,3.19);
    b.post(0xfce1aa,x,3.313,-1.869,.148,.286);
    b.post(iron,x,3.482,-1.869,.274,.075);
  }
  for(const x of [226.216,267.784,275.433,284.8]){
    for(const s of sides)b.box(iron,x+s*1.178,.293,5.538,.144,.46,.532);
    for(let j=-1;j<=1;j++)b.box(teak,x,.524,5.538+j*.187,2.719,.077,.168);
    b.box(teak,x,.798,5.247,2.72,.372,.091,[-.127,0,0]);
  }
  // Continue the lawn at Çinili Han and keep the paved axis through the garden.
  b.box(0x738652,209.201,.108,4.327,13.402,.068,7.885);
  for(const [i,x] of [206.15,214.18,218.86].entries()){
    bed(b,x,-4.445, i===2?2.77:6.547,4.387,i+19);
    tree(b,x-.421,-4.849,5.52+i*.618,41+i);
    bed(b,x,-12.423,i===2?2.789:5.833,6.274,i+34);
    tree(b,x+.127,-12.721,5.81+i*.329,78+i);
  }
  bed(b,218.371,4.217,3.361,7.365,70);
  tree(b,218.371,4.519,4.794,112);
  // Stepping stones through the planted link between the old and new wings.
  b.box(0x31454a,217.432,1.935,-27.45,8.041,3.87,4.256);
  b.box(0x62797a,217.432,3.937,-27.45,8.168,.193,4.386);
  for(let j=-3;j<=3;j++)b.box(bronze,217.432+j*1.103,1.935,-25.263,.074,3.87,.158);
  for(const s of sides) {
    bed(b,217.4+s*1.957,-20.694,2.277,6.393,61+s);
    bed(b,217.4+s*1.957,-35.219,2.277,9.796,131+s);
    tree(b,217.4+s*1.918,-36.17,5.911,127+s);
  }
  for(const x of [275.322,285.819]){
    bed(b,x,-5.816,5.337,7.282,Math.round(x));
    tree(b,x,-6.254,6.28,Math.round(x));
    bed(b,x,-24.861,3.041,26.353,Math.round(x)+7);
    for(let j=0;j<5;j++)tree(b,x,-14.283-j*5.016,4.82+.766*scatter(j,x),Math.round(x)+j);
  }
  pergola(b,280.613,-24.715,3.947,22.416);
  b.box(0xa19383,280.613,.052,-21.042,4.569,.104,39.021);
  for(let i=0;i<47;i++)b.box(i%3?0xc4bcb1:0xb6aca4,280.613,.103,-2.067-i*.821,4.521,.036,.799);
  // Rear pavement and the bronze-collared bollards along Kemankeş.
  b.box(0x797871,mid,.01025,-43.686,span,.0205,1.814);
  for(let j=0;j<60;j++){
    const x=west+span*(j+.5)/60;
    b.box(j%3?0xc2b8a9:0xb7ab9c,x,.04125,-41.964,span/60-.014,.0825,1.663);
    if(j%3===1){
      b.post(iron,x,.461,-42.546,.082,.781);
      b.post(brass,x,.797,-42.546,.083,.046);
    }
  }
}

export function galataport(K,bank){
  const root=K.anchor(bank,'Yalı Ballroom and gardens');
  tiledReturn(K,root);
  const g=K.anchor(root,'Herb garden and promenade'), b=shipyard(K,g);
  ballroom(b);
  promenade(b);
  terrace(K,g,b);
  b.finish();
  // Keep the same leaf palette as the adjoining garden. At this distance a
  // low-poly crown is enough to break the tree silhouette and cast shade.
  const crowns=g.children.find(o=>o.isInstancedMesh&&o.name.endsWith('.dome'));
  crowns.geometry=new K.T.IcosahedronGeometry(1,1);
  crowns.material=K.mat('#FFFFFF',.946,0,{bumpMap:K.tex.foliage,bumpScale:.044});
  K.applyShadowDefaults(g);
  K.bakeStaticGroup(g);
  return root;
}
