/** Rıhtım Caddesi, after the promenade has been laid. Match the running
 * bond of karakoy.js. Placement of service cuts and repairs is illustrative.
 * All elevations are relative to the walking surface, in metres. */
import { hash2 } from '../src/core/math.js';
import { emit, slab } from '../src/library/arch/geometry.js';
import { createSheetAtlas } from '../src/library/streetscape/atlas.js';
import { createCover } from '../src/library/streetscape/road.js';
import { surfaceMaterial } from '../src/library/streetscape/surfaces.js';

const width=.45, pitch=.256;
const rowZ=i=>-.13-pitch*i;
const centre=(i,j)=>(j+.5*(i%2))*width;
const column=(x,i)=>Math.round(x/width-.5*(i%2));
const key=(i,j)=>1024*i+j;
const close=(a,b)=>Math.abs(a-b)<.00003;
const choose=(list,i,j)=>list[Math.floor(list.length*hash2(i,j,653))];

// Locate only the bank's own, unrotated sett and coping instances. Leave
// bollards, shop floors and furniture batches untouched.
function stones(bank){
  for(const group of bank.children)for(const mesh of group.children){
    if(!mesh.isInstancedMesh||mesh.geometry.type!=='BoxGeometry'||mesh.count<1000)continue;
    const a=mesh.instanceMatrix.array;
    if(!close(a[0],.444)||!close(a[5],.055)||!close(a[10],.251))continue;
    const setts=new Map(),cap=new Map();
    for(let k=0;k<mesh.count;k++){
      const n=k*16,x=a[n+12],z=a[n+14];
      if(x< -96||x>61)continue;
      if(close(a[n],.444)&&close(a[n+5],.055)&&close(a[n+10],.251)&&close(a[n+13],-.028)){
        const i=Math.round((-z-.13)/pitch),j=column(x,i);
        if(close(x,centre(i,j))&&close(z,rowZ(i)))setts.set(key(i,j),k);
      }else if(close(a[n],1.194)&&close(a[n+5],.093)&&close(z,-.421))cap.set(Math.round(x/1.2),k);
    }
    if(setts.size)return {mesh,setts,cap};
  }
  return null;
}

// A common metre projection keeps the exposed aggregate continuous over
// neighbouring cells of one pour. It is used on cut replacements only.
function finishes(K){
  const T=K.T, size=224,grain=new Uint8Array(size*size*4);
  const mix=surfaceMaterial('concrete',{tone:'#EEEEEA',seed:53,years:16});
  for(let j=0;j<size;j++)for(let i=0;i<size;i++){
    const c=mix(1.45*i/size,1.45*j/size),n=4*(j*size+i);
    const chip=hash2(i,j,28);
    const k=chip<.061 ? -43 : chip>.89 ? 19 : 0;
    for(let channel=0;channel<3;channel++)grain[n+channel]=Math.min(255,c[channel]+k);
    grain[n+3]=255;
  }
  const map=new T.DataTexture(grain,size,size);
  map.colorSpace=T.SRGBColorSpace;
  map.wrapS=map.wrapT=T.RepeatWrapping;
  map.repeat.set(1/1.45,1/1.45);
  map.magFilter=T.LinearFilter;
  map.minFilter=T.LinearMipmapLinearFilter;
  map.generateMipmaps=map.needsUpdate=true;
  const exposed=tone=>K.mat(tone,.86,0,{map,bumpMap:map,bumpScale:.002});
  return {
    granite:['#B9AB98','#A19887','#CABAAB','#938979','#BBB5AA'].map(exposed),
    coping:['#DFD3BA','#CEBFA8','#EBDEC3','#C9B8A1'].map(exposed),
    cement:['#9C998F','#A49E93','#8A8B83','#B9B3A8'].map(exposed),
    joint:K.mat('#645D54',.93),metal:K.mat('#373733',.51,.44),
    brick:['#AD7654','#975C45','#BB8962'].map(exposed),
  };
}

function piece(ctx,plan,y0,y1,mat,name){
  emit(ctx.K,ctx.g,mat,slab(plan,y0,y1),{name});
}

// A split is two stones on the same mortar bed. The complementary edges
// wander together and a small spall has been lost at the mouth of the joint.
function fracture(ctx,x,z,w,d,top,material,seed){
  const a=w/2,b=d/2;
  const edge=[[-a,-b],[a,-b],[a,b],[-a,b]];
  const turn=hash2(seed,1)<.5 ? -1:1, side=hash2(seed,2)<.5 ? -1:1;
  const place=pts=>pts.map(([u,v])=>[x+u*turn,z+v*side]);
  const drop=top-.0048;
  piece(ctx,place(edge),w>1 ? .064 : -.022,drop,ctx.m.joint,'mortarBed');
  if(hash2(seed,3)<.49){
    const path=[[-.5,-1],[-.07,-.35],[-.18,-.1],[.29,.38],[.24,.55],[.68,1]];
    const crack=direction=>path.map(([u,v],i)=>[
      a*u+direction*(.005+hash2(seed,i+15)*.004+(i===5 ? .014 : 0)),b*v]);
    piece(ctx,place([edge[0],...crack(-1),edge[3]]),drop,top,material,'splitSett');
    piece(ctx,place([edge[1],edge[2],...crack(1).reverse()]),drop,top-.0021,material,'splitSett');
  }else{
    const u=a*(.12+.41*hash2(seed,7)),v=b*(-.23+.58*hash2(seed,8));
    const lip=[[a,v],[.867*a,v+.112*b],[.753*a,.51*b],[u,.738*b],[u-.093*a,b]];
    piece(ctx,place([edge[0],edge[1],...lip,edge[3]]),drop,top,material,'chippedCorner');
    const fill=hash2(seed,9)>.43 ? material : choose(ctx.m.cement,seed,7);
    piece(ctx,place([...lip.map(([p,q],i)=>[p+(i===0?0:.009),q+(i===4?0:.008)]),edge[2]]),
      drop,top-.0034,fill,'cornerMakeup');
  }
}

function take(ctx,i,j){
  const id=ctx.setts.get(key(i,j));
  if(id==null||ctx.lower.has(id))return false;
  ctx.lower.set(id,-.022);
  return true;
}

// A utility cut follows the nearest whole row. Return the jogs at the ends
// where half-bonded stones were lifted. Newer cuts have a smoother edge.
function pour(ctx,x,row,columns,rows,seed,cover=null){
  const left=[],right=[],cells=[];
  for(let i=row;i<row+rows;i++){
    const j=column(x-(columns-1)*width/2,i),u=centre(i,j)-.222;
    for(let n=0;n<columns;n++){
      const id=ctx.setts.get(key(i,j+n));
      if(id==null||ctx.lower.has(id))return;
      cells.push(id);
    }
    const a=rowZ(i)+pitch/2,b=a-pitch, v=u+width*columns-.006;
    left.push([u,a],[u+.038*hash2(seed,i),a-.07],[u-.012,(a+b)/2],[u,b]);
    right.push([v,a],[v-.031*hash2(i,seed),a-.146],[v,b]);
  }
  for(const id of cells)ctx.lower.set(id,-.022);
  const z=(rowZ(row)+rowZ(row+rows-1))/2;
  const outline=[...left,...right.reverse()];
  const {K,g,m,atlas}=ctx;
  const holes=[];
  if(cover){
    const round=cover==='rings'||cover==='waffle', size=round ? .678 : .517;
    // Offset the circular cut by half a facet to keep its extrema clear
    // of the straight joints of the neighbouring stone rows.
    const rim=r=>round ? Array.from({length:32},(_,i)=>[x+r*Math.cos((i+.5)*Math.PI/16),z+r*Math.sin((i+.5)*Math.PI/16)]) :
      [[x-r,z-r],[x+r,z-r],[x+r,z+r],[x-r,z+r]];
    const cut=rim(size/2+.038);
    holes.push(cut);
    piece(ctx,cut,-.022,-.008,m.metal,'ironSeat');
    emit(K,g,m.metal,slab(cut,-.008,.0013,[rim(size/2+.004)]),{name:'ironRim'});
    const ground=atlas.ground(g,x,-.006,z,{name:'inspectionCover'});
    createCover(atlas,ground,{kind:cover,size,seed,turn:round?seed*.49:0,tone:'#69665C'});
  }
  emit(K,g,choose(m.cement,seed,12),slab(outline,-.022,cover?-.0008:.0003,holes),{name:'reinstatement'});
}

// Short runs of older brick or replacement granite are confined to the
// damaged units. A narrow mortar border remains between the replacements.
function reset(ctx,x,row,span,rows,seed,brick=false){
  for(let i=row;i<row+rows;i++){
    const first=column(x-(span-1)*width/2,i);
    for(let k=0;k<span;k++){
      const j=first+k,n=seed+i*29+k;
      if(rows>1&&(k===0||k===span-1)&&hash2(n,i,22)<.31)continue;
      if(!take(ctx,i,j))continue;
      const u=centre(i,j),v=rowZ(i),top=-.0024+.004*hash2(n,j,59);
      const clay=brick&&hash2(k,n,101)<.76;
      const mat=choose(clay?ctx.m.brick:ctx.m.granite,n,i);
      if(clay){
        fracture(ctx,u-.111,v,.213,.244,top,mat,n);
        ctx.K.box(ctx.g,choose(ctx.m.brick,j,n),u+.111,(top-.022)/2,v,.212,.022+top,.244);
      }else if(hash2(n,56)<.56)fracture(ctx,u,v,.442,.248,top,mat,n);
      else ctx.K.box(ctx.g,mat,u,(top-.022)/2,v,.441,.022+top,.248);
    }
  }
}

export function quayRepairs(K,bank){
  const name='Rıhtım stone repairs';
  const prior=bank.getObjectByName(name);
  if(prior)return prior;
  const grid=stones(bank);
  if(!grid)return null;
  const g=K.anchor(bank,name), m=finishes(K), atlas=createSheetAtlas(K,{width:1024});
  const ctx={...grid,K,g,m,atlas,lower:new Map()};
  // Service pits are offset from the lamp bases, benches and newsstand.
  for(const [x,i,kind] of [
    [-88.24,19,'rings'],[-72.82,38,'plate'],[-65.44,6,'grate'],[-58.12,16,'rings'],
    [-52.08,46,'plate'],[-47.34,6,'grate'],[-41.96,25,'waffle'],[-31.09,44,'rings'],
    [-23.78,25,'plate'],[-7.35,42,'rings'],[13.65,25,'grate'],[32.69,15,'waffle'],[49.91,38,'rings'],
  ])pour(ctx,x,i,3,4,i+Math.round(x*17),kind);
  // Narrow utility trenches and irregular stone-width fills at the thresholds.
  for(const [x,i,w,n] of [
    [-79.35,43,2,7],[-67.24,25,5,2],[-62.48,46,2,7],[-58.14,20,1,6],
    [-53.86,11,4,2],[-49.85,27,2,6],[-44.68,51,4,2],[-40.53,55,2,3],[-38.22,18,1,7],
    [-34.23,7,3,3],[-25.78,48,2,5],[-15.08,21,4,2],[2.34,31,1,9],
    [14.29,43,3,3],[29.29,36,4,2],[44.16,16,1,7],[55.39,29,3,2],
  ])pour(ctx,x,i,w,n,i*19+Math.round(x));
  for(const [x,i,w,n,clay] of [
    [-86.3,7,4,2],[-76.2,24,3,2],[-71.2,8,3,3],[-67.4,49,4,2,true],[-65.4,10,2,2],
    [-61.6,31,3,3],[-59.8,5,2,2],[-57.8,51,6,2],[-55.9,40,3,2,true],[-54.1,57,3,2],
    [-54.9,14,3,3],[-53.5,26,2,2],[-51.4,5,3,2],[-49.9,33,3,2],[-48.5,49,5,2],[-48.17,56,2,1],
    [-46,17,3,2,true],[-43.2,5,2,2],[-40.2,38,4,3],[-38.6,49,3,2],
    [-36.9,25,3,2],[-33.5,13,2,3],[-32.02,55,3,2],[-30.2,36,3,2],[-24.4,15,4,2],[-17,44,3,2,true],
    [-8.2,27,3,2],[3.8,51,4,2],[9.83,21,3,3],[19.5,47,4,2],[29.47,26,3,2],
    [31.5,5,4,1],[39.1,43,4,2],[45.19,21,2,4],[56.2,13,4,2],
  ])reset(ctx,x,i,w,n,i*41+Math.round(x),clay);
  for(const [j,id] of grid.cap){
    if(Math.abs(j)<13||hash2(j,17)>(j< -23 ? .46 : .19))continue;
    ctx.lower.set(id,.064);
    fracture(ctx,j*1.2,-.421,1.192,.838,.086,choose(m.coping,j,77),j+300);
  }
  atlas.finish();
  K.applyShadowDefaults(g);
  K.bakeStaticGroup(g);
  // Recess each original block to the bedding joint only once its cut
  // surface is ready. Keep the bottom, horizontal placement and instance ID.
  const {instanceMatrix}=grid.mesh;
  for(const [index,top] of ctx.lower){
    const i=16*index,a=instanceMatrix.array,bottom=a[i+13]-.5*a[i+5];
    a[i+5]=top-bottom;
    a[i+13]=(top+bottom)/2;
  }
  instanceMatrix.needsUpdate=true;
  g.userData.mendedStones=ctx.lower.size;
  return g;
}
