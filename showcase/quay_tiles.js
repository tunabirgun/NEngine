/** Western part of Çinili Han. The east section cuts straight through the
 * building, so the cornices and the zinc roof continue to the cut plane. */
import { archRing, emit, loft, plate } from '../src/library/arch/geometry.js';
import { archCurve } from '../src/library/arch/rules.js';
import { createSheetAtlas } from '../src/library/streetscape/atlas.js';
import { fitText } from '../src/library/streetscape/lettering.js';
import { ellipse, move, rectPath } from '../src/library/streetscape/raster.js';

const sides = [-1,1], width = 19.3, depth = 22.97, inset = .59;
const ochre = '#E8B663', ivory = '#FFF0C9', blue = '#275366';

// A repeated ceramic field, with a cobalt and ivory palmette at each end.
// The horizontal frieze reuses the same panel turned along the string course.
function faience(a) {
  const w = .58, h = 3.24;
  const face = a.face(w,h,s => {
    s.each((u,v) => {
      const x = u*5/w, y = v*28/h;
      const k = Math.min(x%1,y%1) < .055 ? -24 : 8*Math.sin(71*Math.floor(x)+13*Math.floor(y));
      return [239+k,189+k,104+k];
    });
    for(const side of sides) {
      const x = w/2+side*.251;
      s.fill(rectPath(x-.012,0,.024,h),'#AC6F33');
      s.fill(rectPath(x-.004,0,.008,h),ivory);
    }
    for (const y of [.345,1.62,2.895]) {
      const r = y===1.62 ? .102 : .19;
      for(let i=0;i<8;i++){
        const t = i*Math.PI/4;
        const leaf = [[0,0],[-.28,-.59],[0,-1.23],[.28,-.59]];
        s.fill(move([leaf],w/2,y,r,t),i%2 ? ivory : blue);
      }
      s.fill(ellipse(w/2,y,.055,.055,10),'#A6572A');
      s.fill(ellipse(w/2,y,.027,.027,8),ivory);
    }
    for(const y of [.985,2.255]){
      s.line([[.29,y-.369],[.43,y],[.29,y+.369],[.15,y],[.29,y-.369]],.025,'#BE7834');
      s.fill(ellipse(.29,y,.055,.104,12),ivory);
    }
  },{ppm:152});
  return (g,x,y,z,span,high,cross=false) => {
    const panel=a.box(g,ochre,x,y,z,span,high,.059,{faces:{pz:face}});
    if(cross)panel.rotation.z=Math.PI/2;
    panel.name='glazedTiles';
  };
}

function balcony({K,m},g,x,y,w) {
  K.box(g,m.cream,x,y-.071,.279,w+.18,.142,.574);
  K.box(g,m.shade,x,y-.163,.233,w+.077,.057,.477);
  for(const s of sides){
    K.box(g,m.iron,x+s*w/2,y+.448,.5,.056,.929,.066);
    K.box(g,m.iron,x+s*w/2,y+.891,.301,.05,.057,.443);
    K.box(g,m.cream,x+s*w*.366,y-.255,.194,.182,.247,.331).rotation.x=.42;
  }
  for(const h of [.123,.733,.898])K.box(g,m.iron,x,y+h,.5,w+.07,.039,.053);
  const n=Math.ceil(w/.32);
  for(let i=0;i<n;i++){
    const u=x+w*((i+.5)/n-.5);
    K.box(g,m.iron,u,y+.456,.496,.026,.867,.029);
    for(const s of sides)K.box(g,m.iron,u+s*.067,y+.432,.501,.023,.624,.027).rotation.z=s*.214;
  }
}

function openings(ctx,g,x,w,k) {
  const {K,m,front,street,tile}=ctx;
  const wide=w>1.8, glass=m.glass[k%3];
  const base=street ? .087 : .326;
  // Tall street showcases, then the arched piano nobile.
  K.boxOn(g,m.frame,x,base,.061,w+.143,3.67-base,.149);
  K.boxOn(g,glass,x,base+.083,.136,w,3.49-base,.038);
  K.box(g,m.frame,x,2.968,.171,w,.086,.062);
  K.boxOn(g,m.frame,x,base,.169,.061,3.57-base,.063);
  if(street) {
    const reach=1.261,drop=.369;
    K.box(g,m.green,x,3.183,.135+reach/2,w+.341,.068,Math.hypot(reach,drop)).rotation.x=Math.atan2(drop,reach);
    K.box(g,m.green,x,2.713,1.401,w+.341,.236,.056);
    for(const s of sides)K.rod(g,m.iron,[x+s*w/2,2.51,.149],[x+s*w/2,2.972,.974],.022,6);
    const line=fitText('roman','COLOMBO',w-.17,{cap:.134,tracking:.138});
    ctx.atlas.cutOut(g,ivory,line.contours,.009,{x:x-line.width/2,y:2.713-line.cap/2,z:1.428}).name='COLOMBO';
  }
  const foot=4.311, arc=archCurve('round',w,{segments:16}), spring=7.456-arc.rise;
  emit(K,g,glass,plate([[-w/2,foot],...arc.points.map(([u,v])=>[u,spring+v]),[w/2,foot]],.094,.07),{x});
  emit(K,g,m.cream,archRing(arc,.166,.181,{z:.159,count:wide?9:5,joint:.013}),{x,y:spring});
  emit(K,g,m.frame,archRing(arc,.043,.073,{z:.137}),{x,y:spring});
  for(const s of sides){
    K.boxOn(g,m.cream,x+s*(w/2+.082),foot,.149,.166,spring-foot,.191);
    K.boxOn(g,m.frame,x+s*(w/2-.017),foot,.142,.074,spring-foot,.073);
    K.box(g,m.cream,x+s*(w/2+.083),spring,.171,.231,.103,.238);
    if(wide)K.boxOn(g,m.frame,x+s*w*.243,foot,.139,.048,spring-foot,.091);
  }
  K.box(g,m.frame,x,spring,.136,w,.068,.073);
  K.boxOn(g,m.frame,x,foot,.139,.054,7.452-foot,.092);
  K.box(g,m.cream,x,foot-.052,.17,w+.49,.121,.346);

  for(let j=0;j<3;j++){
    const y=8.307+3.876*j;
    const rail=wide&&(j===1 || (front&&j===0&&k>=3));
    const sill=y+(rail ? .183 : .474),h=y+3.404-sill;
    K.boxOn(g,m.frame,x,sill,.105,w+.154,h,.166);
    K.boxOn(g,m.glass[(k+2*j)%3],x,sill+.062,.184,w,h-.134,.041);
    for(const side of wide ? [-1,1]:[0])K.boxOn(g,m.frame,x+side*w*.207,sill,.214,.049,h,.076);
    K.box(g,m.frame,x,sill+h-.541,.215,w,.061,.083);
    K.box(g,m.cream,x,sill-.061,.165,w+.278,.127,.32);
    if(rail)balcony(ctx,g,x,sill,w+.188);
    if(front)tile(g,x,y+3.714,.125,.354,w+.123,true);
  }
}

function elevation(ctx,g,span,bays) {
  const {K,m,front,tile}=ctx;
  const panelEdges=[.112];
  for(const [k,[x,w]] of bays.entries()){
    const [next,d]=bays[k+1]??[span-.105,0];
    if(k===0)panelEdges.push(x-w/2-.133);
    panelEdges.push(x+w/2+.133,next-d/2-.133);
    openings(ctx,g,x,w,k);
    if(w>1.8) {
      // Flat-faced dormers set into the steep rolled-metal roof.
      const dWidth=w*.901;
      K.box(g,m.zinc,x,21.667,-.314,dWidth+.244,2.524,1.015);
      K.box(g,m.frame,x,21.678,.205,dWidth+.101,2.263,.089);
      K.box(g,m.glass[(k+1)%3],x,21.678,.241,dWidth,2.114,.04);
      K.box(g,m.frame,x,21.668,.267,.061,2.146,.048);
      K.box(g,m.frame,x,22.254,.267,dWidth,.058,.069);
      K.box(g,m.zinc,x,22.927,-.281,dWidth+.382,.118,1.138);
    }
  }
  for(let k=0;k<panelEdges.length;k+=2){
    const a=panelEdges[k], b=panelEdges[k+1], w=b-a, x=(a+b)/2;
    if(w<.12)continue;
    K.boxOn(g,m.cream,x,.282,.069,w+.162,7.414,.145);
    if(front){
      for(let j=0;j<3;j++)tile(g,x,10.197+j*3.876,.153,w+.062,3.821);
      for(const s of sides)K.boxOn(g,m.cream,x+s*(w/2+.043),8.236,.133,.052,11.644,.108);
    }else{
      K.boxOn(g,m.cream,x,8.24,.073,w*.762,11.642,.167);
    }
    if(w>.583){
      K.boxOn(g,m.shade,x,7.501,.154,.292,.431,.297);
      K.boxOn(g,m.cream,x,7.584,.193,.21,.309,.275);
    }
  }
  const ribs=Math.round(span/.592);
  for(let i=0;i<ribs;i++)K.box(g,m.rib,(i+.5)*span/ribs,22.014,-.198,.031,3.431,.044).rotation.x=-.322;
  for(let j=0;j<16;j++){
    // Shallow rustication remains visible on the stone piers.
    for(let k=0;k<panelEdges.length;k+=2){
      const a=panelEdges[k], b=panelEdges[k+1];
      if(b-a>.132)K.box(g,m.shade,(a+b)/2,.481+j*.458,.146,b-a+.149,.02,.018);
    }
  }
}

export function ciniliHan(K,parent) {
  const root=K.anchor(parent,'Çinili Han',183.1,0,-17.63);
  const atlas=createSheetAtlas(K), tile=faience(atlas);
  const m={
    cream:K.mat('#F2E7D3',.81), shade:K.mat('#BFB09A',.86), stone:K.mat('#DBCEB8',.91),
    frame:K.mat('#342D2C',.42,.17), iron:K.m.castIron, green:K.mat('#145346',.87),
    glass:['#304958','#405667','#384B53'].map(c=>K.mat(c,.146,.367)),
    zinc:K.mat('#696E79',.444,.361), rib:K.mat('#454955',.504,.39),
  };
  const span=width-inset, side=depth-inset;
  K.boxOn(root,m.stone,inset+span/2,0,-inset-side/2,span,20.304,side);
  const sea=K.anchor(root,'Rıhtım',inset,0,-inset);
  const west=K.anchor(root,'Garden return',inset,0,-depth);
  west.rotation.y=-Math.PI/2;
  const street=K.anchor(root,'Kemankeş',width,0,-depth);
  street.rotation.y=Math.PI;
  const ctx={K,m,atlas,tile};
  elevation({...ctx,front:true},sea,span,[[1.94,2.316],[4.483,1.058],[7.03,2.316],[10.639,2.529],[14.029,2.529],[17.226,2.429]]);
  const row=(len,n)=>Array.from({length:n},(_,i)=>[(i+.5)*len/n,2.152]);
  elevation(ctx,west,side,row(side,7));
  elevation({...ctx,street:true},street,span,row(span,6));
  for(const [y,h,d,mat] of [
    [0,.252,.151,m.shade],[3.776,.186,.21,m.shade],[3.962,.186,.292,m.cream],
    [7.786,.139,.181,m.shade],[7.925,.212,.312,m.cream],[8.137,.113,.358,m.shade],
    [12.047,.113,.237,m.cream],[15.921,.108,.255,m.shade],
    [19.936,.166,.242,m.cream],[20.102,.127,.381,m.shade],[20.229,.151,.432,m.cream]
  ])K.boxOn(root,mat,width-(span+d)/2,y,-inset-side/2,span+d,h,side+2*d);
  const ring=(y,u)=>[[inset+u,y,-inset-u],[width,y,-inset-u],[width,y,-depth+u],[inset+u,y,-depth+u]];
  emit(K,root,m.zinc,loft([ring(20.327,-.358),ring(23.683,.76)]),{name:'mansard'});
  K.boxOn(root,m.rib,width-(span-.681)/2,23.676,-inset-side/2,span-.681,.124,side-1.362);
  atlas.finish();
  K.applyShadowDefaults(root);
  K.bakeStaticGroup(root);
  return root;
}
