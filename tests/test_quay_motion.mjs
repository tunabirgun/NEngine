/** Feet, hands, props and crowd pattern on the Karaköy quay. */
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { core, library as L } from 'nengine';
import { quayPeople } from '../showcase/quay_people.js';
import { quayCorners } from '../showcase/quay_corners.js';

const cell=.05, west=-64, south=-45, columns=3600, rows=1000;

// Everything between shin and shoulder height, as a plan of 5 cm squares.
function propPlan(K,root,bank){
  const plan=new Uint8Array(columns*rows), T=K.T, v=new T.Vector3();
  const toBank=new T.Matrix4().copy(bank.matrixWorld).invert(), M=new T.Matrix4(), I=new T.Matrix4();
  const cut=(poly,y,sign)=>poly.flatMap((a,i)=>{
    const b=poly[(i+1)%poly.length], da=sign*(a.y-y), db=sign*(b.y-y);
    return [...(da>=0 ? [a] : []),...(da*db<0 ? [a.clone().lerp(b,da/(da-db))] : [])];
  });
  const mark=({x,z})=>{
    const i=Math.floor((x-west)/cell), j=Math.floor((z-south)/cell);
    if(i>=0&&i<columns&&j>=0&&j<rows)plan[j*columns+i]=1;
  };
  root.traverseVisible(o=>{
    if(!o.isMesh)return;
    const {index,attributes:{position}}=o.geometry;
    for(let k=0;k<(o.isInstancedMesh ? o.count : 1);k++){
      M.multiplyMatrices(toBank,o.matrixWorld);
      if(o.isInstancedMesh){o.getMatrixAt(k,I);M.multiply(I);}
      const pts=Array.from({length:position.count},(_,i)=>v.fromBufferAttribute(position,i).applyMatrix4(M).clone());
      for(let i=0;i<(index?.count??position.count);i+=3){
        const tri=[0,1,2].map(j=>pts[index ? index.getX(i+j) : i+j]);
        if(tri.every(p=>p.y<.14)||tri.every(p=>p.y>1.72)||tri.every(p=>p.z>5))continue;
        const poly=cut(cut(tri,.14,1),1.72,-1);
        for(let j=1;j+1<poly.length;j++){
          const [a,b,c]=[poly[0],poly[j],poly[j+1]];
          const n=Math.max(1,Math.ceil(Math.max(a.distanceTo(b),a.distanceTo(c))/.03));
          for(let u=0;u<=n;u++){
            const p=a.clone().lerp(b,u/n), q=a.clone().lerp(c,u/n), m=Math.max(1,Math.ceil(p.distanceTo(q)/.03));
            for(let w=0;w<=m;w++)mark(v.copy(p).lerp(q,w/m));
          }
        }
      }
    }
  });
  return (x,z,reach)=>{
    const n=Math.ceil(reach/cell), ci=Math.floor((x-west)/cell), cj=Math.floor((z-south)/cell);
    let gap=reach;
    for(let j=Math.max(0,cj-n);j<=Math.min(rows-1,cj+n);j++)for(let i=ci-n;i<=ci+n;i++)if(plan[j*columns+i])
      gap=Math.min(gap,Math.hypot(west+(i+.5)*cell-x,south+(j+.5)*cell-z));
    return gap;
  };
}

export function runQuayMotionTests() {
  const fps=60, seconds=59, K=core.createAtelier(), root=K.group();
  const {anchors}=L.createKarakoyWaterfront(K,root,{slice:true}).userData, {bank,terminal}=anchors;
  quayCorners(K,bank);
  root.updateMatrixWorld(true);
  const gapTo=propPlan(K,root,bank);
  // Merkez Han. Check the actual baked geometry along the entire seaward
  // closure and the pedestrian bypass between the cabins and the entrance.
  for(let z=-12.1;z<-.04;z+=.1)
    assert.ok(gapTo(80.6,z,.45)<.16,'open stretch of worksite fencing at '+z);
  // Turn inland past the last tree tub before the hotel terrace.
  for(let x=78;x<98;x+=.25){
    const z=-13-Math.min(2.45,Math.max(0,x-92.5)*.75);
    assert.ok(gapTo(x,z,.45)>.38,'obstructed inland route at '+x);
  }
  const {actors,pets}=quayPeople(K,anchors,fps,{slice:true});
  const street=actors.filter(a=>a.role!=='Seated' && (a.f.root.parent===bank ||
    a.f.root.parent===terminal.userData.anchors.deck || a.f.root.parent.name.startsWith('Kemankeş')));
  const walkers=street.filter(a=>a.path);

  // Each crossing takes the height from the steel apron, including the
  // first and last partially supported steps. The pose and plan must agree.
  let crossings=0;
  for(const a of walkers) {
    if(a.f.root.parent!==terminal.userData.anchors.deck)continue;
    const {footholds,windows}=a.path;
    const onPlate=footholds.filter(({pos:[x,,z]})=>Math.abs(x)<11.87&&z> -3.72&&z<0);
    if(!onPlate.length)continue;
    crossings++;
    for(const hold of onPlate){
      assert.equal(hold.pos[1],.018);
      const strike=windows[footholds.indexOf(hold)][1];
      const foot=a.pose((strike+1)/fps).feet[hold.foot];
      assert.ok(Math.abs(foot.pos[1]-.018)<1e-6);
    }
  }
  assert.equal(crossings,9);

  // Furniture. Only vendors and their customers stand close to a counter.
  let tightest=9;
  for(const a of street){
    const room=a.lines.length||a.role==='Vendor' ? .27 : .33;
    for(let t=0;t<=seconds;t+=a.path ? .25 : seconds+1){
      const {x,z}=a.pose(t).root;
      if(z>4.5)continue;
      const gap=gapTo(x,z,.6);
      tightest=Math.min(tightest,gap);
      assert.ok(gap>=room,a.f.name+' is '+gap.toFixed(2)+' m from a prop at '+t+' s, x '+x.toFixed(2)+', z '+z.toFixed(2));
    }
  }

  // Nobody walks over a cat, and no cat strolls through a pair of shoes.
  const cats=['Tekir','Sarman','Kömür'].map(name=>bank.children.find(o=>o.name.includes(name)));
  let whiskers=9;
  for(let t=0;t<=seconds;t+=.25){
    for(const apply of pets)apply(t);
    for(const a of street){
      const {x,z}=a.pose(t).root;
      for(const cat of cats)whiskers=Math.min(whiskers,Math.hypot(cat.position.x-x,cat.position.z-z));
    }
    assert.ok(whiskers>.6,'someone stands '+whiskers.toFixed(2)+' m from a cat at '+t+' s');
  }

  // A planted shoe stays where it is. Bodies and hands never jump, neither from one
  // picture to the next nor halfway between. Look closely at every start and stop,
  // and for half a second out of every four elsewhere.
  let slip=0, handStep=0;
  for(const [n,a] of street.entries()){
    const seams=a.path ? [a.path.startFrame/fps,a.path.endFrame/fps] : [];
    let last=null;
    for(let i=0;i<=seconds*48;i++){
      const t=i/48;
      if((t+n*.37)%4>.5 && !seams.some(s=>Math.abs(t-s)<1.5)){last=null;continue;}
      const p=a.pose(t);
      assert.ok(p.feet.some(f=>f.planted),a.f.name+' has no foot on the ground at '+t+' s');
      if(last){
        assert.ok(Math.hypot(p.root.x-last.root.x,p.root.z-last.root.z)<2.1/48,a.f.name+' jumps at '+t+' s');
        assert.ok(Math.abs(p.head.yaw-last.head.yaw)<.09,a.f.name+' snaps the head at '+t+' s');
        p.feet.forEach((f,k)=>{
          const g=last.feet[k];
          if(f.planted&&g.planted)slip=Math.max(slip,Math.hypot(f.pos[0]-g.pos[0],f.pos[1]-g.pos[1],f.pos[2]-g.pos[2]));
        });
        p.hands.forEach((h,k)=>{
          const d=Math.hypot(...h.pos.map((v,m)=>v-last.hands[k].pos[m]));
          handStep=Math.max(handStep,d);
          assert.ok(d<.085,a.f.name+' throws a hand '+d.toFixed(3)+' m at '+t+' s');
        });
      }
      last=p;
    }
  }
  assert.ok(slip<.004,'a planted shoe slides '+slip.toFixed(4)+' m');

  // No lanes and no rows: stops, headings, paces and paths all differ.
  const strolling=walkers.filter(a=>a.f.root.parent===bank);
  const rest=strolling.filter(a=>a.path.endFrame<seconds*fps).map(a=>a.pose(seconds).root).sort((a,b)=>a.x-b.x);
  const gaps=rest.slice(1).map((p,i)=>p.x-rest[i].x), mean=gaps.reduce((a,b)=>a+b,0)/gaps.length;
  const spread=Math.sqrt(gaps.reduce((a,b)=>a+(b-mean)**2,0)/gaps.length)/mean;
  assert.ok(spread>.6,'finishing places are evenly spaced');
  const drift=strolling.map(a=>{
    const [t0,t1]=[Math.max(0,a.path.startFrame/fps),Math.min(seconds,a.path.endFrame/fps)];
    const pts=Array.from({length:40},(_,i)=>a.pose(t0+(t1-t0)*i/39).root), [p,q]=[pts[0],pts[39]], d=Math.hypot(q.x-p.x,q.z-p.z)||1;
    return Math.max(...pts.map(r=>Math.abs((r.x-p.x)*(q.z-p.z)-(r.z-p.z)*(q.x-p.x))/d));
  });
  assert.ok(drift.filter(d=>d>.25).length>.6*drift.length,'most routes are straight lines');
  const active=[2,15,30,45,57].map(t=>walkers.filter(a=>{
    const p=a.pose(t).root, q=a.pose(t+.5).root;return Math.hypot(p.x-q.x,p.z-q.z)>.2;}).length);
  assert.ok(Math.min(...active)>=35,'too few people walking: '+active);
  console.log('pass  quay motion, nearest prop '+tightest.toFixed(2)+' m, nearest cat '+whiskers.toFixed(2)+' m, slip '+(1000*slip).toFixed(1)+' mm, fastest hand '+
    (48*handStep).toFixed(1)+' m/s, stop spacing varies by '+Math.round(100*spread)+'%, walking at once '+active.join('/'));
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)runQuayMotionTests();
