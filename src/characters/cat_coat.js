/** Short directional fibres on a continuous skin. Pigment is stored in
 * rest coordinates so the markings move with the animal's spine. */
import * as T from '../core/three.js';
import { glide, hash2, lerp, tau } from '../core/math.js';

let grain;
export function catFur(color,roughness) {
  if(!grain){
    const w=192,h=256,data=new Uint8Array(w*h*4);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const i=4*(w*y+x);
      const fibre=(x+Math.round(1.7*Math.sin(tau*y/64+tau*x/w)))%w;
      const value=.54*hash2(fibre,Math.floor(y/8),71)+.31*hash2(fibre,Math.floor((y+3)%h/4),93)+.15*hash2(x,y,78);
      data[i]=data[i+1]=data[i+2]=Math.round(223+32*value);
      data[i+3]=255;
    }
    grain=new T.DataTexture(data,w,h);
    grain.wrapS=grain.wrapT=T.RepeatWrapping;
    grain.magFilter=T.LinearFilter;
    grain.minFilter=T.LinearMipmapLinearFilter;
    grain.generateMipmaps=grain.needsUpdate=true;
  }
  return new T.MeshPhysicalMaterial({color,map:grain,roughness,metalness:0,
    sheen:.29,sheenColor:new T.Color(color).lerp(new T.Color(0xfff4df),.28),sheenRoughness:.87});
}

// A single indexed surface. Leg openings share their boundary vertices
// with the trunk. The neck and tail continue the same rings at either end.
const N=32, last=48;
const vec=()=>new T.Vector3();
const profile=[
  // width, depth and centre offset in units of chest size
  [.25,.22,.09],[.55,.49,.015],[.675,.625,-.013],[.706,.651,-.03],
  [.68,.637,-.043],[.654,.656,-.057],[.648,.683,-.070],
  [.627,.659,-.06],[.541,.553,-.03]
];
const headForm=[
  // height, forward reach, width and depth of each section in head radii
  [-1.14,-.40,.89,.97],[-.94,-.28,.823,.887],[-.72,-.19,.797,.851],
  [-.53,-.056,.83,.937],[-.36,.032,.946,1.036],[-.21,.065,1,1.085],
  [-.05,.054,1.024,1.091],[.08,.009,1.036,1.05],[.22,-.021,1.011,1.012],
  [.38,-.05,.961,.934],[.52,-.066,.877,.864],[.65,-.083,.752,.741],
  [.758,-.084,.622,.622],[.85,-.078,.419,.434],[.902,-.076,.19,.207],
];

const ring=(j,m)=>(N*j+(m+N)%N);
function bridge(faces,a,b){
  for(let k=0;k<a.length;k++){
    const q=(k+1)%a.length;
    faces.push(a[k],a[q],b[k],a[q],b[q],b[k]);
  }
}
function cap(faces,ids){
  for(let i=1;i<ids.length-1;i++)faces.push(ids[0],ids[i],ids[i+1]);
}

export function catBody(K,body,spec,materials,pattern,name,rig) {
  const {pelvis,lumbar,head,tail,legs,ears}=rig;
  const geo=new T.BufferGeometry(),rgb=[],uv=[],index=[],trunk=[];
  const tint=new T.Color(),cream=new T.Color(0xf6e7d4);
  const primary=materials.primary.color,accent=materials.secondary.color;
  const stripe=spec.variant==='ginger'?new T.Color(0x9d4a1d):accent;
  const tabby=pattern==='tabby', van=pattern==='van', plush=spec.fur==='plush';
  const fur=spec.fur==='silky'||spec.fur==='brush';
  function vertex(m,n,v){
    const i=rgb.length/3;
    uv.push(m/n,v);
    tint.multiplyScalar(.962+.066*hash2(m,i,53));
    rgb.push(tint.r,tint.g,tint.b);
    return i;
  }
  const sockets=legs.map((_,i)=>({
    start:i<2?3:36,angle:i%2?25:(i<2?12:15),along:i<2?18:11,span:i<2?11:8,
  }));
  for(let j=0;j<=last;j++){
    const k=Math.min(7,Math.floor(j/6)),f=j/6-k;
    const [rx,ry,cy]=profile[k].map((b,i)=>{
      const a=profile[Math.max(k-1,0)][i],c=profile[k+1][i],d=profile[Math.min(k+2,8)][i];
      return b+.5*f*(c-a+f*(2*a-5*b+4*c-d+f*(3*(b-c)+d-a)));
    });
    const u=lerp(-.192,1.025,j/last);
    const row=[];
    for(let m=0;m<N;m++){
      const s=Math.sin(m*tau/N), c=Math.cos(m*tau/N);
      const x=c*rx*lerp(spec.pelvisW,spec.chestW,glide(.15,.85,u));
      const y=(cy+s*ry)*spec.chestDepth+(spec.shoulderH-spec.hipH)*glide(.38,1,u);
      row.push({x,y,z:u*spec.bodyLen});
      tint.copy(primary);
      if(tabby){
        const arc=u*33+2.23*s+.65*c+.94*Math.sin(13*u+1.8*c)+.59*Math.sin(5*s-11*u);
        const band=glide(.02,.962,Math.cos(arc));
        tint.lerp(stripe,Math.max(.54*glide(.72,.987,s),.93*band*glide(-.86,-.21,s)));
        tint.lerp(cream,.82*glide(-.3,-.91,s)*(.52+.48*glide(.54,.96,u)));
      }else if(pattern==='tuxedo')tint.lerp(accent,glide(-.56,-.97,s)*glide(.52,.98,u));
      vertex(m,N,j/last);
      if(j && !sockets.some(h=>j>h.start && j<=h.start+h.along && (m+N-h.angle)%N<h.span)){
        const a=ring(j-1,m),b=ring(j-1,m+1),p=ring(j,m),q=ring(j,m+1);
        index.push(a,b,p,b,q,p);
      }
    }
    trunk.push({row,bend:glide(.02,.755,u),breath:glide(.32,.87,u)});
  }

  function extend(rim,rows,pigment) {
    const sections=[];
    for(let j=1;j<=rows;j++){
      const ids=rim.map((_,i)=>{
        tint.copy(primary);
        pigment(j,i,j/rows,i*tau/rim.length);
        return vertex(i,rim.length,j/rows);
      });
      bridge(index,rim,ids);
      rim=ids;
      sections.push(ids);
    }
    cap(index,rim);
    return sections;
  }
  const crown=extend(Array.from({length:N},(_,m)=>ring(last,m)),headForm.length,
    (j,i,u,a)=>{
      const [y,,w]=headForm[j-1], x=w*Math.cos(a), s=Math.sin(a);
      if(tabby){
        const stripes=glide(.06,.94,Math.cos(19*x+1.2*y+1.6*s));
        tint.lerp(stripe,.81*stripes*glide(.26,.85,y+.37*s)+
          .55*glide(.98,.1,Math.abs(x))*glide(.2,.9,s)*glide(.19,-.6,y));
        tint.lerp(cream,.87*glide(-.21,-.82,s)*glide(.05,-.39,y));
      }else if(van)tint.lerp(accent,glide(.045,.236,Math.abs(x+.06))*glide(.04,.42,y+.26*s));
      else if(pattern==='tuxedo')tint.lerp(accent,glide(-.4,-.94,s)*glide(.08,-.65,y));
    });
  // The pinnae rise directly from the crown. Each tip follows its own
  // articulated ear control, with the attachment smoothly fading to zero.
  const tips=crown.map((_,j)=>Array.from({length:N},(_,m)=>{
    const [y,z,w,d]=headForm[j];
    const x=w*Math.cos(m*tau/N);
    const reach=Math.hypot((Math.abs(x)-.61)/.384,(z-d*Math.sin(m*tau/N)+.1)/.346);
    return {side:x<0?-1:1,weight:glide(.12,.64,y)*Math.max(0,1-reach)};
  }));
  const brush=extend(Array.from({length:N},(_,m)=>ring(0,-m)),38,
    (j,i,u,a)=>{
      if(tabby||van){
        if(van)tint.copy(accent);
        tint.lerp(van?darkRed:stripe,Math.max(.96*glide(.03,.91,Math.cos(12*tau*u*.5+.58*Math.sin(a))),glide(.89,.945,u)));
      }
    });
  const limbs=sockets.map(({start,angle,along,span},i)=>{
    const rim=[];
    for(let k=0;k<span;k++)rim.push(ring(start,angle+k));
    for(let k=0;k<along;k++)rim.push(ring(start+k,angle+span));
    for(let k=span;k>0;k--)rim.push(ring(start+along,angle+k));
    for(let k=along;k>0;k--)rim.push(ring(start+k,angle));
    const sections=extend(rim,20,(j,m,u,a)=>{
      if(tabby){
        const mark=glide(.1,.9,Math.cos(22*u+1.16*Math.sin(a)+.2*i));
        tint.lerp(stripe,.76*mark*glide(.94,.52,u));
        tint.lerp(cream,.35*glide(.74,.96,u));
      }else if(pattern==='tuxedo')tint.lerp(accent,glide(.66,.9,u));
    });
    // Continue the actual edge colour onto the leg before the leg rings
    // take over, including the asymmetry of the stripes on the back.
    for(let row=0;row<5;row++)for(let m=0;m<rim.length;m++)for(let c=0;c<3;c++){
      const i=3*sections[row][m]+c;
      rgb[i]=lerp(rgb[3*rim[m]+c],rgb[i],glide(-1,5,row));
    }
    // A smooth parameter along the perimeter keeps the front of the
    // branch facing the toes, including at the four socket corners.
    const angles=rim.map((_,k)=>{
      const t=k/(span+along);
      return (t<1 ? (k<span?k/span:1+(k-span)/along) :
        (k<2*span+along?2+(k-span-along)/span:3+(k-2*span-along)/along))*tau/4-3*tau/8;
    });
    return {rim,sections,angles};
  });
  const pos=new T.BufferAttribute(new Float32Array(rgb.length),3);
  pos.setUsage(T.DynamicDrawUsage);
  geo.setAttribute('position',pos);
  geo.setAttribute('color',new T.Float32BufferAttribute(rgb,3));
  geo.setAttribute('uv',new T.Float32BufferAttribute(uv,2));
  geo.setIndex(index);
  // Round the shared edges at the roots of the limbs. A fixed number of
  // relaxation passes from the freshly posed coordinates keeps seeks exact.
  const links=Array.from({length:pos.count},()=>new Set());
  for(let i=0;i<index.length;i+=3)for(let k=0;k<3;k++){
    const a=index[i+k],b=index[i+(k+1)%3];
    links[a].add(b);
    links[b].add(a);
  }
  const smooth=new Set();
  for(const limb of limbs){
    for(const i of limb.rim)smooth.add(i);
    for(const row of limb.sections.slice(0,15))for(const i of row)smooth.add(i);
  }
  for(const row of crown.slice(0,5))for(const i of row)smooth.add(i);
  for(let i=0;i<N;i++)smooth.add(ring(last,i));
  for(const i of [...smooth])for(const j of links[i])smooth.add(j);
  const adjacency=Array.from(smooth,i=>[3*i,...Array.from(links[i],j=>j*3)]);
  const buffer=new Float32Array(pos.array.length);
  const coat=materials.primary.clone();
  coat.color.set(0xffffff);
  coat.vertexColors=true;
  const mesh=K.mesh(body,geo,coat);
  mesh.name=name+'.mantle';
  mesh.userData.nxDynamicVertices=true;
  mesh.userData.tailTip=brush[brush.length-1];
  const v=vec(),base=vec(),joint=vec(),axis=vec(),side=vec(),vertical=vec();
  const inverse=new T.Matrix4(),local=new T.Matrix4();
  const tailPath=Array.from({length:4},vec);
  const tailCurve=new T.CatmullRomCurve3(tailPath,false,'catmullrom',.455);
  const pad=vec(),a=vec(),b=vec(),wrist=vec(),forearm=vec(),across=vec();
  const update=(expand,settled,chord)=>{
    inverse.copy(body.matrixWorld).invert();
    const hinge=lumbar.position.z;
    for(let j=0;j<=last;j++){
      const {row,bend,breath}=trunk[j];
      const high=1+expand*breath,wide=high+.263*settled*(1-.94*breath);
      for(let m=0;m<N;m++){
        const p=row[m],x=p.x*wide,y=p.y*high*(1+.216*settled),z=p.z*chord;
        v.set(x,y,z-hinge).applyQuaternion(lumbar.quaternion);
        v.set(lerp(x,v.x,bend),lerp(y,v.y,bend),lerp(z,v.z+hinge,bend));
        v.applyQuaternion(pelvis.quaternion).add(pelvis.position);
        pos.setXYZ(ring(j,m),v.x,Math.max(.001,v.y),v.z);
      }
    }
    // Turn the throat into the underside of the head. Ease the lowest
    // rings back into the chest so a sideways look never opens a seam.
    local.multiplyMatrices(inverse,head.matrixWorld);
    for(let j=0;j<crown.length;j++){
      const [y,z,w,d]=headForm[j],r=spec.headR*(plush?1.14:1.12);
      for(let m=0;m<N;m++){
        const angle=m*tau/N,s=Math.sin(angle),c=Math.cos(angle);
        const snout=.145*glide(-.71,-1,s)*glide(.49,.09,Math.abs(y+.25));
        v.set(r*w*c,r*y,r*(z-s*d+snout));
        const tip=tips[j][m];
        if(tip.weight>0) {
          base.set(tip.side*.21,1,.037).applyQuaternion(ears[tip.side>0?1:0].quaternion);
          v.addScaledVector(base,spec.earH*tip.weight);
        }
        v.applyMatrix4(local);
        base.fromBufferAttribute(pos,ring(last,m));
        v.lerp(base,1-glide(-2,3.8,j));
        pos.setXYZ(crown[j][m],v.x,Math.max(.001,v.y),v.z);
      }
    }
    // Parallel transport keeps the rings normal to a curling tail.
    for(let j=0;j<3;j++)tailPath[j].setFromMatrixPosition(tail[j].matrixWorld).applyMatrix4(inverse);
    tailPath[3].set(0,0,-spec.tailLen/3).applyMatrix4(tail[2].matrixWorld).applyMatrix4(inverse);
    // A seated tail rests on the pavement until the tip is lifted.
    // Retain the heading of each joint and its length as the tip flicks.
    let lift=0;
    const length=spec.tailLen/3;
    for(let k=1;k<4;k++){
      const ht=spec.tailRadius*(fur ? 1.03 : 1.13-.103*k)+.0016;
      const rest=k===1 ? 1.11+(spec.fur ? .063 : -.048) : k===2 ? .02 : .015;
      const up=tail[k-1].rotation.x-rest;
      lift+=length*Math.sin(Math.max(0,up-.035));
      a.set(0,0,-1).transformDirection(tail[k-1].matrixWorld).transformDirection(inverse);
      const prev=tailPath[k-1],p=tailPath[k];
      p.y=lerp(p.y,ht+lift,settled);
      const span=Math.sqrt(Math.max(0,length*length-(p.y-prev.y)**2));
      const scale=span/Math.max(1e-6,Math.hypot(a.x,a.z));
      p.x=prev.x+a.x*scale;
      p.z=prev.z+a.z*scale;
    }
    side.set(1,0,0).applyQuaternion(pelvis.quaternion);
    for(let j=0;j<brush.length;j++){
      const u=(j+1)/brush.length;
      tailCurve.getPoint(u,joint);
      tailCurve.getPoint(Math.max(0,u-.011),a);
      tailCurve.getPoint(Math.min(1,u+.011),b);
      axis.subVectors(a,b).normalize();
      vertical.crossVectors(axis,side).normalize();
      side.crossVectors(vertical,axis).normalize();
      const width=spec.tailRadius*(fur ? .72+.36*Math.sin(Math.PI*u):1.18-.36*u)*(1-.83*glide(.95,1,u));
      joint.y=Math.max(width+.001,joint.y);
      for(let m=0;m<N;m++){
        const angle=-m*tau/N;
        v.copy(joint).addScaledVector(side,width*Math.cos(angle)).addScaledVector(vertical,width*Math.sin(angle));
        base.fromBufferAttribute(pos,ring(0,-m));
        v.lerp(base,1-glide(-1,3,j));
        pos.setXYZ(brush[j][m],v.x,Math.max(.0005,v.y),v.z);
      }
    }
    for(let i=0;i<4;i++){
      const {origin,knee,hock,eff,end}=legs[i],{sections,rim,angles}=limbs[i];
      const fore=i>=2,low=fore?0:glide(.162,.077,origin.y);
      const r=spec.legRadius;
      const fold=fore?glide(.31,.86,eff.y/spec.shoulderH):0;
      if(fold){
        a.subVectors(knee,origin).normalize();
        b.subVectors(eff,knee).normalize();
        wrist.set(0,0,1).applyQuaternion(end.quaternion);
        side.set(1,0,0);
        across.copy(side).applyQuaternion(end.quaternion);
      }
      for(let j=0;j<20;j++){
        const toe=j>=16;
        let rx,rz;
        if(!toe){
          const t=(j+1)/16;
          const bend=fore ? .47:.32;
          if(t<bend)joint.lerpVectors(origin,knee,t/bend);
          else if(!fore&&t<.73)joint.lerpVectors(knee,hock,(t-bend)/(.73-bend));
          else joint.lerpVectors(fore?knee:hock,eff,(t-(fore?bend:.73))/(fore?1-bend:.27));
          const top=fore?1.55:2.11;
          rx=r*lerp(top,.848,glide(.04,fore ? .76:.72,t));
          rz=rx*(1+(fore ? .31:.65)*(1-glide(.26,.76,t)));
          if(!fore){
            const f=glide(0,1,t);
            base.lerpVectors(origin,eff,f);
            base.x-=(i===0?-1:1)*.001;
            base.y=lerp(.141,.005,f)*spec.chestDepth/.108;
            base.z=lerp(origin.z+.034,eff.z-.019,f)+.014*Math.sin(Math.PI*f);
            joint.lerp(base,low);
            const mound=Math.sqrt(Math.max(0,1-(2*f-1)**2));
            rx=lerp(rx,.02+.026*mound,low);
            rz=lerp(rz,.05+.046*mound,low);
          }
          const offset=.49*spec.pawH*glide(.74,1,t);
          if(fold){
            // Sweep the coat around the bent elbow. Horizontal rings would
            // turn inside out as soon as the paw rises above the joint.
            const turn=glide(bend-.17,bend+.17,t);
            axis.lerpVectors(a,b,turn).normalize();
            axis.lerp(wrist,glide(.81,1.043,t)).normalize();
            const curl=.024*Math.sin(Math.PI*turn);
            joint.addScaledVector(b,curl).addScaledVector(a,-curl);
            // Unwind the transported section into the paw's own frame.
            if(t>.63){
              const turnToPad=Math.atan2(vertical.dot(across),side.dot(across));
              side.applyAxisAngle(axis,turnToPad*glide(.625,1,t));
            }
            vertical.crossVectors(axis,side).normalize();
            side.crossVectors(vertical,axis).normalize();
            joint.addScaledVector(b,-offset*fold);
          }
          joint.y+=offset*(1-fold);
        }
        for(let m=0;m<rim.length;m++){
          const c=Math.cos(angles[m]),s=Math.sin(angles[m]);
          if(toe){
            const step=j-16, w=[1.03,1.14,1.05,.79][step];
            pad.set(spec.pawR*w*c,spec.pawH*[.21,-.34,-.79,-1][step],
              spec.pawLen*(.20+.694*w*s)).applyQuaternion(end.quaternion).add(eff);
            v.copy(pad);
            if(fold){
              // A curled paw leads with the toes. Turn the last sections
              // progressively from the standing pad to a rounded toe cap.
              const width=[1.04,1.08,.88,.45][step];
              forearm.set(spec.pawR*width*c,spec.pawH*(1.04*width*s-.39),
                spec.pawLen*[-.017,.313,.63,.852][step]).applyQuaternion(end.quaternion).add(eff);
              v.lerp(forearm,fold);
            }
          }else{
            v.set(joint.x+rx*c,Math.max(.0004,joint.y-low*.024*(1-s*s)),joint.z+rz*s);
            if(fold){
              forearm.copy(joint).addScaledVector(side,rx*c).addScaledVector(vertical,rz*s);
              v.lerp(forearm,fold);
            }
            base.fromBufferAttribute(pos,rim[m]);
            v.lerp(base,1-glide(-2,4+3*low,j));
          }
          pos.setXYZ(sections[j][m],v.x,Math.max(0,v.y),v.z);
        }
      }
    }
    const data=pos.array;
    for(let step=0;step<8;step++){
      buffer.set(data);
      for(let n=0;n<adjacency.length;n++){
        const neighbours=adjacency[n],i=neighbours[0];
        for(let c=0;c<3;c++){
          let sum=0;
          for(let q=1;q<neighbours.length;q++)sum+=buffer[neighbours[q]+c];
          data[i+c]=lerp(buffer[i+c],sum/(neighbours.length-1),.59);
        }
      }
    }
    pos.needsUpdate=true;
    geo.computeVertexNormals();
    geo.computeBoundingBox();
    geo.computeBoundingSphere();
  };
  return update;
}
const darkRed=new T.Color(0x854326);
