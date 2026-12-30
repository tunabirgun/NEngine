/** Movements share an absolute clock with the spoken lines. */
import { characters as C, library as L } from '../src/index.js';
import { hash01, wrapAngle } from '../src/core/math.js';
import { seatHipYRig } from '../src/characters/sitting_legs.js';
import { restaurantCatMotions } from '../src/characters/quay_cats.js';

export const conversation = Object.freeze([
  {key:'ask', at:2.2, duration:2.19, text:'Pardon, Kadıköy vapuru bu mu?'},
  {key:'reply', at:4.8, duration:1.72, text:'Evet, birazdan kalkar.'},
  {key:'order', at:9.53, duration:1.96, text:'Usta, iki simit alabilir miyim?'},
  {key:'simit', at:11.98, duration:1.63, text:'Buyur abla, daha sıcak.'},
  {key:'tea', at:16.6, duration:2.51, text:'Şu masaya otursak mı? Güneş alıyor.'},
  {key:'window', at:19.67, duration:1.87, text:'Olur, ben çayları söylerim.'},
  {key:'arrival', at:29.95, duration:2.11, text:'Önce inenlere yol verelim lütfen.'},
  {key:'catch', at:25.11, duration:2.49, text:'Hamsi var, istavrit var! Buyurun!'},
  {key:'cat', at:35.1, duration:2.44, text:'Bak hele, bizim sarı yine gelmiş.'},
  {key:'catreply', at:38.08, duration:2.25, text:'Ay, o her sabah burada.'},
  {key:'spot', at:43.65, duration:2.8, text:'Neredesin? Ben gazete bayisinin oradayım.'},
  {key:'find', at:47.61, duration:2.19, text:'Hah, gördüm seni! El salla.'},
  {key:'teaorder', at:52.39, duration:2.35, text:'İki çay rica etsem, biri açık.'},
  {key:'teareply', at:55.18, duration:1.17, text:'Hemen getiriyorum abi.'},
]);
// The continuous shot brings three more conversations within earshot.
export const promenadeConversation=Object.freeze([
  ...conversation.map(c=>c.key==='arrival'?{...c,at:29.78,duration:3.32,
    text:'Şöyle bi’ açılalım, inenler var. Buyurun, buyurun!'}:c),
  {key:'empty',at:13.34,duration:1.43,text:'Bak, şurası boş.'},
  {key:'sit',at:14.91,duration:1.94,text:'Gel, oturalım.'},
  {key:'look',at:22.47,duration:1.62,text:'Aa, bak! Yunus!'},
  {key:'again',at:24.01,duration:1.17,text:'Bir tane daha!'},
  {key:'water',at:49.62,duration:1.37,text:'Su da alalım mı?'},
  {key:'have',at:51.01,duration:1.17,text:'Var bende, var.'},
]);
const pi=Math.PI;
const palette=['#487785','#AD5639','#C59653','#607558','#63748F','#BAC1A9','#304656',
  '#B98A73','#733F4B','#725745','#D3B692','#56625B','#2F5062','#923842','#306855','#DEAA62','#48659C'];
const smooth=x=>x<=0?0:x>=1?1:x*x*(3-2*x);
const waiting=['standing_waiting','standing_observant','standing_relaxed_shift','standing_contemplative'];
const rests=['pockets','phone','behind_back',null,'crossed','phone','hips',null,'pockets','behind_back',null];
// The hinged plate in front of the gate stands 18 mm proud of the setts.
const plate=(x,z)=>Math.abs(x)<11.87&&z>-3.72&&z<0 ? .018 : 0;
// One glance or gesture inside each period, at an irregular moment. It is zero where periods meet.
function moment(seed,t,period,length){
  const u=t/period+hash01(seed,61), n=Math.floor(u), span=length*(.65+.5*hash01(seed,170+n));
  const dt=(u-n-.12-.45*hash01(seed,70+n))*period;
  return smooth(dt/.55)*smooth((span-dt)/.65);
}

// At the locked wide angle a shoe spans only a few pixels. Keep the rig and
// moving coat panels but share low-resolution solids across the crowd.
function crowdInstances(K,bank,actors){
  const T=K.T, batches=new Map(), size=new T.Vector3(), centre=new T.Vector3();
  const shapes={
    SphereGeometry:()=>new T.SphereGeometry(.5,9,6),
    CylinderGeometry:()=>new T.CylinderGeometry(.5,.5,1,9),
    BoxGeometry:()=>new T.BoxGeometry(),
  };
  for(const {f,lines} of actors){
    if(lines.length)continue;
    f.root.traverse(o=>{
      if(!o.isMesh)return;
      const g=o.geometry, local=new T.Matrix4();
      let key=g.type, geometry;
      if(key==='LatheGeometry'){
        const pts=g.parameters.points;
        key=JSON.stringify(pts);
        geometry=()=>new T.LatheGeometry(pts,9);
      }else{
        if(key==='ExtrudeGeometry'||o.name.endsWith('.mitt'))key='SphereGeometry';
        geometry=shapes[key];
        if(!geometry)return;
        g.computeBoundingBox();
        g.boundingBox.getCenter(centre);
        g.boundingBox.getSize(size);
        local.makeScale(size.x,size.y,size.z).setPosition(centre);
      }
      if(!batches.has(key))batches.set(key,{geometry:geometry(),parts:[]});
      batches.get(key).parts.push({o,local});
      o.visible=false;
    });
  }
  const fabric=K.mat('#FFFFFF',.82), inverse=new T.Matrix4(), world=new T.Matrix4();
  for(const batch of batches.values()){
    const mesh=new T.InstancedMesh(batch.geometry,fabric,batch.parts.length);
    mesh.name='Quay crowd';
    mesh.frustumCulled=false;
    mesh.castShadow=mesh.receiveShadow=mesh.userData.nxNoBake=true;
    mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
    batch.parts.forEach(({o},i)=>mesh.setColorAt(i,o.material.color));
    bank.add(mesh);
    batch.mesh=mesh;
  }
  return ()=>{
    inverse.copy(bank.matrixWorld).invert();
    for(const {mesh,parts} of batches.values()){
      for(let i=0;i<parts.length;i++){
        const {o,local}=parts[i];
        mesh.setMatrixAt(i,world.multiplyMatrices(inverse,o.matrixWorld).multiply(local));
      }
      mesh.instanceMatrix.needsUpdate=true;
    }
  };
}

export function quayPeople(K,anchors,fps,{slice=false,west,east,gardenSeats=[],openView=false}={}) {
  const {bank,terminal,cafes}=anchors, {deck,upper,seats,shop}=terminal.userData.anchors;
  const actors=[], pets=[];
  const cues=openView?promenadeConversation:conversation;
  const mat=hex=>K.mat(hex,.86);
  function figure(parent,role,opts={}){
    const i=actors.length, {lines=[],staff=false}=opts;
    const pick=(list,k=1)=>list[(i*k+Math.floor(i/7))%list.length];
    const hat=opts.hat??(staff?null:i%11===6?'beret':i%9===1?'flatcap':null);
    const f=C.createFigure(K,parent,{name:role+'.'+i,armPosture:'relaxed',proportions:'natural',
      height:opts.height??pick([1.66,1.78,1.71,1.62,1.84,1.72,1.59,1.76,1.88,1.54,1.69],3),
      upperBody:'articulated', hands:lines.length?'articulated':'mitt',
      garments:!slice&&lines.length?'continuous':'panels',
      hair:opts.hair??(hat?'cropped':pick(['bun','swept','short','cropped','long','short','bald'],3)),
      hairColor:opts.grey?'#AAA699':pick(['#503931','#2B211D','#A19A89','#6B422E','#423229','#231E1B'],5),
      coat:staff?'shirt':role==='Seated'?'cardigan':pick(['jacket','cardigan','shirt','waistcoat','overcoat','cardigan','shirt','cardigan','dress','jacket','shirt'],5),
      glasses:!hat&&i%8===2,
      hat, apron:opts.apron??staff, trunkShape:pick(['average','broad','slender','average','slender'],2),
      shirtMat:mat(opts.shirt??(staff?'#EBDEBF':palette[(i*7+4)%palette.length])),coatMat:mat(opts.coat??pick([...palette,'#DACAB6','#304354','#3A3735','#6F8586','#E2D4C0','#404253','#5B5045'],5)),
      trouserMat:mat(pick(['#393F4C','#5F5147','#3E5152','#474240','#283C55','#797668'],5)),
      skin:pick(['#B88968','#D8AE89','#C6A082','#E1BDA0','#986948','#C58F68','#835538'],5)});
    if(!staff&&i%5===2){
      const wool=mat(pick(['#CC8239','#964641','#42605F','#CFB795']));
      K.egg(f.thoracic,wool,0,.334,0,.121,.054,.117,11).rotation.z=.12;
      K.box(f.thoracic,wool,-.048,.219,.112,.085,.253,.025).rotation.set(-.2,.18,-.12);
    }
    if(!staff&&role!=='Seated'&&!lines.length&&i%4===1){
      const leather=mat(pick(['#54372E','#8B492B','#244A52'])), trim=mat('#342E29');
      K.roundedBox(f.thoracic,leather,0,.087,-.181,.274,.354,.153,{radius:.047,segments:1});
      K.box(f.thoracic,trim,0,.045,-.264,.228,.125,.029);
      for(const s of [-1,1])K.pipe(f.thoracic,trim,[[s*.1,.2,-.155],[s*.128,.306,-.045],
        [s*.132,.303,.051],[s*.129,.186,.113],[s*.138,.03,.082],[s*.13,-.03,-.143]],.014,6);
    }
    const actor={f,role,seed:i,lines,pose:null};
    actors.push(actor);
    return actor;
  }
  // One accent per line. Time is a fraction of that line. The remaining
  // values are gaze yaw, chin pitch, hand side, reach, lift and lateral arc.
  const accents=[
    [.55,-.29,-.05,0,.213,.257,-.075], // look past the other passenger
    [.26,.31,.086,1,.262,.203,.032],
    [.48,.031,.067,0,.204,.23,.008],
    [.74,-.129,.131,1,.253,.284,.012],
    [.61,-.39,-.028],
    [.23,.085,.099],
    [.47,-.41,.023,0,.294,.49,-.092], // let the passengers off
    [.64,.46,-.09,1,.231,.381,.116], // call out across the pavement
    [.57,.345,.431,1,.162,.118,.057], // look down towards Sarman
    [.36,-.46,.322,0,.112,.181,-.017],
    [.56,.55,-.04],
    [.32,-.2,-.046],
    [.38,.53,-.038],
    [.27,-.29,.063,1,.19,.237,.06],
    [.57,.39,.066,1,.24,.33,.07],[.49,-.11,.155],
    [.37,-.53,.079,0,.313,.393,.039],[.58,.41,.092],
    [.28,.21,.104],[.62,-.31,.091,1,.18,.16,.052],
  ];
  function speech(a,p,t){
    for(const n of a.lines){
      const cue=cues[n],dt=t-cue.at;
      const [beat,yaw,pitch,side,reach,lift,arc]=accents[n];
      const u=dt/cue.duration, w=smooth((dt+.36)/.61)*smooth((cue.duration+.35-dt)/.55);
      if(!w)continue;
      const accent=Math.exp(-((u-beat)**2)/.032);
      const turn=smooth((u+.12)/.59);
      p.head.pitch+=w*(pitch+.088*accent-.025*Math.sin(u*6.28));
      p.head.yaw+=w*yaw*(n===7||n===10?2*turn-1:turn);
      p.head.roll+=w*accent*(n===9||n===11?.112:n%2?.047:-.047);
      if(side==null)continue;
      const hand=p.hands[side], scale=w*a.f.scale*(.64+.36*accent);
      const angle=p.root.yaw, dx=scale*arc*(2*turn-1);
      hand.pos[0]+=scale*reach*Math.sin(angle)+dx*Math.cos(angle);
      hand.pos[1]+=scale*lift;
      hand.pos[2]+=scale*reach*Math.cos(angle)-dx*Math.sin(angle);
    }
    return p;
  }
  // People find their pockets, fold their arms or read a phone for part of the
  // time. The arms keep following the sway of the body underneath.
  function hold(a,base,on,off){
    const {f,seed}=a, style=rests[Math.floor(hash01(seed,31)*rests.length)];
    if(!slice||!style||off-on<6)return p=>p;
    a.holding=style;
    if(style==='phone'){
      const i=seed%2, h=f.scale;
      if(!f.hands[i].phone)f.hands[i].phone=K.box(f.hands[i].root,mat('#22272D'),0,-.031,.068,.069,.011,.143);
      return (p,t)=>{
        const w=smooth((t-on)/1.4)*smooth((off-t)/1.2), hand=p.hands[i];
        const to=C.rootPoint(p.root,(i?.07:-.07)*h,1.13*h,.3*h);
        for(let k=0;k<3;k++)hand.pos[k]+=w*(to[k]-hand.pos[k]);
        hand.roll+=w*(-3.2-hand.roll);
        p.head.pitch+=.37*w;
        p.head.yaw*=1-.8*w;
        return p;
      };
    }
    const plan=C.planArmsAtRest(f,base,{style,seed,leadSide:'auto',hold:off-on-4.1});
    return (p,t)=>{
      const rest=plan.pose(t-on).hands;
      for(const [i,hand] of rest.entries())for(let k=0;k<3;k++)hand.pos[k]+=p.hands[i].pos[k]-base.hands[i].pos[k];
      p.hands=rest;
      return p;
    };
  }
  function stand(parent,x,z,yaw,opts={}){
    const a=figure(parent,opts.lines?'Speaker':opts.role??'Traveller',opts), {f,seed}=a;
    const rest=f.restPose({x,y:opts.at??(parent===bank ? plate(x,z) : 0),z,yaw});
    const preset=opts.profile??(a.lines.length?'conversation_listener':waiting[seed%4]);
    const on=hash01(seed,37)<.55 ? -9 : 3+31*hash01(seed,38);
    const busy=a.lines.length||opts.staff||opts.free ? p=>p : hold(a,rest,on,on+17+60*hash01(seed,39));
    a.pose=t=>{
      const pose=busy(C.poseStandingIdle(f,rest,t,{preset,amp:.74,dwell:6+seed%9,seed}),t);
      if(parent===deck&&x>10&&z>15&&!a.lines.length){
        const dt=t-conversation[6].at-(seed%5)*.31;
        const turn=Math.atan2(11.86-x,39.36-z)-yaw;
        pose.head.yaw+=Math.max(-.58,Math.min(.58,turn))*smooth(dt+.4)*smooth((6-dt)/1.8);
      }
      return speech(a,pose,t);
    };
    return a;
  }
  // Each leg is [waypoints, pace, start, end yaw]. Between legs the walker stands
  // on the last footholds, occupied, until the weight shifts for the next step.
  function walk(parent,waypoints,pace,start=0,endYaw=null,startYaw=null,opts={}){
    const a=figure(parent,'Walker',opts), {f,seed}=a;
    const manner=slice ? {seed,age:opts.age??19+Math.floor(54*hash01(seed,43)),energy:.25+.6*hash01(seed,47)} : null;
    const idle={preset:waiting[seed%4],seed,dwell:7+seed%6,amp:.78};
    let yaw=startYaw;
    const legs=[[waypoints,pace,start,endYaw,opts.arrive],...(opts.then??[])].map(([way,speed,at,turn,end])=>{
      const path=C.planWalk(f,{waypoints:way,startFrame:Math.round(fps*at),fps,pace:speed,manner,
        ...(end ? {endFrame:Math.round(fps*end)} : {}),
        startYaw:yaw,endYaw:turn,cruise:.09,settleSeconds:.4,lift:.056+.004*(seed%5)});
      // The moored deck and bank share a datum. Set each landing before
      // sampling the swing so a shoe straddling the lip clears it, too.
      if((parent===deck||parent===bank) && path.gait){
        const height=(x,z,yaw)=>{
          const dx=Math.sin(yaw)*f.scale, dz=Math.cos(yaw)*f.scale;
          return Math.max(plate(x,z),plate(x-C.RIG.heel*dx,z-C.RIG.heel*dz),
            plate(x+C.RIG.toe*dx,z+C.RIG.toe*dz));
        };
        for(const list of path.gait.holds)for(const h of list)h.y=height(h.x,h.z,h.yaw);
        for(const {pos,yaw} of path.footholds)pos[1]=height(pos[0],pos[2],yaw);
      }
      const to=path.endPose();
      yaw=to.root.yaw;
      // Arms hang differently in a turn on the spot and in a stride. Ease over each seam.
      const seams=path.segments.slice(1).map(({startFrame:n})=>{
        const p=path.pose(n).hands, q=path.pose(n+.001).hands;
        return {at:n/fps,gap:p.map((hand,i)=>hand.pos.map((v,k)=>v-q[i].pos[k]))};
      });
      return {path,to,seams,from:path.startPose(),arrive:path.endFrame/fps,
        departure:{at:path.startFrame/fps,foot:path.footholds[0].foot}};
    });
    const last=legs[legs.length-1];
    a.path=legs.length>1 ? {...legs[0].path,endFrame:last.path.endFrame,endPose:last.path.endPose} : last.path;
    legs.forEach((leg,i)=>{
      const on=leg.arrive+.9+2*hash01(seed,51), off=legs[i+1] ? legs[i+1].departure.at-1.2 : 99;
      leg.busy=on<60 ? hold(a,legs[i+1]?.from??leg.to,on,off) : p=>p;
    });
    a.pose=t=>{
      let k=legs.length-1;
      while(k>=0&&t<legs[k].departure.at)k--;
      const leg=legs[k], next=legs[k+1];
      if(leg&&t<=leg.arrive){
        const p=leg.path.pose(t*fps);
        for(const {at,gap} of leg.seams)if(t>at){
          const w=1-smooth((t-at)/.55);
          for(let i=0;i<2;i++)for(let k=0;k<3;k++)p.hands[i].pos[k]+=w*gap[i][k];
        }
        const look=Math.sin(t*.84+seed*2.37);
        p.head.yaw+=.27*look**5*smooth(t-leg.departure.at)*smooth(leg.arrive-t);
        return p;
      }
      const base=next?.from??leg.to;
      const rest=C.poseStandingIdle(f,base,t,{...idle,departure:next?.departure});
      if(!leg)return rest;
      const p=leg.busy(rest,t);
      return t>leg.arrive+.6 ? p : C.blendPose(leg.to,p,smooth((t-leg.arrive)/.6));
    };
    return a;
  }
  function sit(parent,top,backwards=false,opts={}){
    const frame=parent.name.startsWith('seat.') ? K.anchor(parent,'floorLevel',0,-top,0) : parent;
    const a=figure(frame,'Seated',opts), {f,seed}=a;
    const y=seatHipYRig(f,{top})*f.dims.scale-f.dims.seatDrop;
    const base=C.poseSitStand(f,{seat:{x:0,y,z:0,yaw:backwards?pi:0,floorY:0},
      footForward:.352*f.dims.scale,u:0});
    base.garmentLag=null;
    const preset=a.lines.length?'seated_listener_nod':
      ['seated_listener_nod','seated_reader','seated_solitude','seated_window_gaze'][seed%4];
    a.pose=t=>speech(a,C.poseIdle(f,base,preset,t,{amp:.63,wristLock:true,seed}),t);
  }
  stand(bank,1.65,-4.17,1.41,{lines:[0],hair:'bun',height:1.66});
  stand(bank,2.64,-4.1,-1.24,{lines:[1],hair:'short',height:1.78});
  stand(bank,-17.38,-3.83,.16,{lines:[2],hair:'long',height:1.71});
  stand(bank,-17.26,-2.055,pi,{lines:[3],staff:true,hair:'cropped',height:1.62});
  stand(bank,-24.18,-2.28,-2.1,{staff:true,role:'Vendor'});
  stand(deck,10.94,36.93,.51,{lines:[6],hair:'cropped',height:1.8,staff:true,apron:false,shirt:'#F1A637'});
  stand(bank,-27.38,-14.67,.34,{lines:[7],hair:'short',staff:true,height:1.76});
  stand(bank,-28.66,-12.65,2.13,{lines:[8],hair:'bun',height:1.6});
  stand(bank,-27.78,-12.29,-2.31,{lines:[9],hair:'long',height:1.67});
  const caller=stand(bank,-41.93,-4.41,-1.81,{lines:[10,11],hair:'long',height:1.68});
  const phone=L.createHandheld(K,bank,{variant:'slab_phone_2024'});
  const {at}=conversation[10], last=conversation[11];
  const plan=C.planPhoneUse({phone,mode:'call',standing:true,callHold:last.at+last.duration-at+1.2});
  const listen=caller.pose;
  caller.pose=t=>C.posePhone(caller.f,listen(t),{plan,t:Math.min(plan.duration,Math.max(0,t-at+plan.callTiming.tAtEar+.5))});
  stand(bank,-19.34,-15.48,-1.98,{lines:[13],staff:true,hair:'short',height:1.78});
  // Kiosk browsers, friends at the rail, and customers at each cart.
  for(const [x,z,yaw] of [
    [-51.89,-4.12,1.52],[-50.88,-4.22,-1.1],[-48.34,-1.56,-.27],
    [-39.42,-4.78,.14],[-38.47,-4.89,-.46],[-37.07,-5.02,-.4],
    [-34.23,-1.43,-.45],[-33.38,-1.78,.21],[-29.85,-3.68,1.78],
    [-25.42,-3.85,-.05],[-21.38,-5.37,1.69],[-20.4,-5.58,-1.35],
    [-15.92,-4.31,-.74],[-12.28,-3.41,.17],[-11.38,-3.54,-.89],
    [-6.3,-4.84,1.13],[-5.33,-4.58,-1.57],[-.59,-14.39,.37],[.37,-14.79,-.11],
    [16.52,-5.75,.44],[17.18,-4.94,-2.32],[18.41,-3.08,.39],
    [23.92,-2.29,.74],[24.79,-2.05,-1.22],[29.81,-3.53,-1.33],
    [35.68,-13.29,1.99],[36.59,-13.74,-.81],[37.52,-1.37,-.34],
    [43.2,-4.96,.34],[43.98,-4.36,-2],[48.18,-12.53,2.91],
  ])stand(bank,x,z,yaw);
  for(const bench of bank.children.filter(o=>o.userData.anchors?.seatAnchors)){
    const x=bench.position.x;
    if(x<-52||x>49.5||Math.abs(x+25.92)<1)continue;
    const {seatY}=bench.userData.info;
    for(const offset of (x>30&&x<40?[.11]:[-.56,.46])){
      sit(K.anchor(bench,'Resting',offset,0,.043),seatY);
    }
  }
  // Two-way flow with loose pairs, latecomers and stops at the shops.
  if(slice){
    // Nobody shares a lane, a pace or a finishing line. Routes were relaxed offline
    // against each other and the street furniture, so nothing is solved per frame.
    // Each row is [start, pace, first yaw, last yaw, knots, companion's side, onward leg].
    const curve=knots=>new K.T.CatmullRomCurve3(knots.map(([x,z])=>new K.T.Vector3(x,0,z)));
    const route=(knots,side=0)=>{
      const c=curve(knots), n=Math.max(2,Math.round(c.getLength()/1.6));
      return c.getSpacedPoints(n).map((p,i)=>{
        const d=c.getTangentAt(i/n);
        return [p.x-side*d.z,p.z+side*d.x];
      });
    };
    for(const [i,[at,pace,faces,yaw,knots,side=0,then]] of [
      [-4.4,1.41,null,.8,[[-25.17,-9.13],[-28.71,-8.87],[-32.26,-8.71],[-35.85,-9.23],[-39.44,-9.67],[-42.98,-9.4],[-46.49,-8.8],[-49.98,-7.85]]],
      [7.8,1.16,-.06,null,[[-46.39,-5.09],[-42.79,-7.63],[-39.14,-8.54],[-35.47,-9.09],[-31.8,-9.63],[-28.13,-10.09],[-24.42,-9.5],[-20.71,-9.01],[-17,-8.57],[-13.31,-8.3],[-9.61,-8.18],[-5.93,-8.41],[-2.25,-8.69],[1.43,-8.97],[5.11,-9.11],[8.79,-9.24],[12.48,-9.37],[16.16,-9.51],[19.85,-9.64]]],
      [-4.4,1,null,-.32,[[74,-8.49],[71,-7.2],[68.03,-5.89],[65.2,-4.27]],.88],
      [21.62,1.45,.35,1.51,[[-51.34,-6.18],[-47.92,-7.26],[-44.46,-7.91],[-40.98,-8.4],[-37.49,-8.73],[-33.91,-8.16],[-30.29,-7.18],[-26.74,-6.92],[-23.25,-7.23],[-19.79,-7.96],[-16.31,-8.45],[-12.82,-8.78],[-9.38,-9.67],[-5.93,-10.43]]],
      [-4.4,1.44,null,-2.84,[[-31.1,-8.48],[-34.56,-8.94],[-38.02,-9.39],[-41.51,-9.59],[-44.95,-10.24],[-48.27,-11.73]]],
      [-4.4,1.41,null,.49,[[14.82,-8.88],[18.39,-8.78],[21.96,-8.68],[25.53,-8.57],[29.1,-8.6],[32.69,-8.98],[36.28,-9.62],[39.87,-10.26],[43.45,-10.64],[47,-9.98],[50.55,-9.13],[54.09,-7.91]],0,[38.15,1.27,null,[[54.09,-7.91],[57.74,-9.32],[61.37,-9.68],[65,-10.3],[68.62,-10.21],[72.24,-10.13],[75.86,-10.05],[79.48,-9.98],[83.1,-9.9]]]],
      [-4.4,1.19,null,.2,[[49.23,-12.11],[45.51,-11.29],[41.72,-10.81],[37.91,-10.42],[34.06,-10.2],[30.26,-9.8],[26.44,-9.41],[22.78,-8.37],[19.53,-5.45]]],
      [-5.38,1.14,null,2.95,[[-26.09,-9.77],[-29.58,-9.75],[-33.07,-9.74],[-36.57,-9.82],[-40.06,-9.99],[-43.55,-10.33],[-47.05,-10.87]]],
      [-7.6,1.31,null,null,[[-51.11,-6.28],[-47.46,-6.34],[-43.81,-6.41],[-40.17,-6.53],[-36.52,-6.77],[-32.87,-6.85],[-29.22,-6.79],[-25.58,-7.34],[-21.95,-8.08],[-18.31,-8.8],[-14.68,-9.58],[-11.03,-9.43],[-7.37,-9.18],[-3.72,-9.02],[-.07,-9],[3.58,-8.8],[7.24,-8.34],[10.9,-7.73],[14.55,-7.47],[18.2,-7.21],[21.86,-6.99],[25.5,-7.16],[29.14,-7.84],[32.78,-8.57],[36.41,-9.28],[40.05,-9.69],[43.7,-9.75],[47.35,-9.82],[51,-9.88]]],
      [-4.4,1.38,null,-.94,[[78.67,-11.94],[75.04,-11.4],[71.41,-10.87],[67.78,-10.36],[64.12,-10.01],[60.46,-9.69],[56.86,-8.98],[53.32,-7.83],[49.86,-6.13]],0,[31.88,1.34,null,[[49.86,-6.13],[46.55,-8.05],[43.18,-9.4],[39.77,-10.31],[36.31,-10.87],[32.84,-11.35],[29.36,-11.74],[25.89,-12.17],[22.4,-12.48],[18.9,-12.69],[15.42,-13.08]]]],
      [-5.02,1.19,null,2.95,[[47.41,-9.38],[43.91,-9.51],[40.41,-9.64],[36.91,-9.77],[33.41,-9.9],[29.9,-9.87],[26.39,-9.81],[22.9,-10.23],[19.42,-10.92]]],
      [-4.4,1.33,null,.52,[[18.31,-9.11],[15.26,-8.21],[12.16,-7.46],[8.99,-6.96],[6.1,-5.5]]],
      [-7.6,1.08,null,null,[[52.92,-10.47],[49.38,-10.47],[45.84,-10.97],[42.3,-11.63],[38.76,-12.33],[35.21,-12.21],[31.67,-12.2],[28.13,-12.22],[24.59,-12.28],[21.04,-12.06],[17.5,-11.66],[13.96,-11.21],[10.42,-10.89],[6.87,-10.48],[3.33,-10.06],[-.21,-9.9],[-3.75,-10.33],[-7.29,-10.75],[-10.83,-10.92],[-14.38,-11.27],[-17.92,-11.27],[-21.46,-11.28]]],
      [22.55,1.31,-.64,-2.78,[[45.93,-5.31],[49.19,-7.14],[52.57,-8.51],[56.12,-9.28],[59.76,-9.68],[63.42,-10.01],[67.09,-10.32],[70.42,-11.85]]],
      [-7.6,1.32,null,null,[[-20.22,-8.41],[-16.66,-8.35],[-13.1,-8.03],[-9.55,-7.52],[-5.99,-7.1],[-2.44,-6.65],[1.13,-7.05],[4.71,-7.61],[8.27,-7.44],[11.83,-7.19],[15.39,-7.35],[18.96,-7.63],[22.53,-7.92],[26.1,-8.2],[29.67,-8.49],[33.24,-8.92],[36.82,-9.48],[40.38,-9.29],[43.93,-8.67],[47.48,-8.25],[51.04,-7.83],[54.59,-7.36],[58.14,-6.59],[61.7,-6.39],[65.26,-6.32],[68.83,-6.25]]],
      [-4.4,1.24,null,.3,[[75.86,-11.01],[72.83,-9.34],[69.94,-7.4],[67.31,-4.99]]],
      [32.89,1.47,-2.79,-.27,[[75.51,-9.79],[71.88,-8.8],[68.34,-7.57],[64.88,-6.1]]],
      [-4.94,1.19,null,-.74,[[-4.02,-12.47],[-.82,-11.57],[2.38,-10.66],[5.58,-9.74],[8.45,-7.69],[11.14,-4.97]]],
      [-7.6,1.26,null,null,[[-3.78,-9.72],[-.24,-9.64],[3.3,-9.55],[6.83,-9.16],[10.33,-7.79],[13.86,-7.3],[17.39,-6.85],[20.94,-6.92],[24.49,-7.52],[28.04,-8.01],[31.59,-8.28],[35.15,-8.83],[38.71,-9.64],[42.25,-9.6],[45.79,-9.52],[49.32,-9.43],[52.87,-9.4],[56.41,-9.55],[59.95,-9.68],[63.5,-10.05],[67.05,-10.13],[70.58,-9.86],[74.12,-9.78],[77.66,-9.69],[81.2,-9.6],[84.74,-9.52],[88.27,-9.43]]],
      [-4.92,1.13,null,-.3,[[-11.48,-8.37],[-8.07,-8.22],[-4.65,-8.87],[-1.11,-9.86],[2.5,-10.01],[6,-9.04],[9.37,-7.96],[12.78,-7.93],[16.28,-7.61],[19.79,-6.97],[23.24,-5.55]],.94],
      [-7.6,1.31,null,null,[[49.64,-12.55],[46.07,-12.65],[42.49,-12.55],[38.92,-12.55],[35.33,-12],[31.74,-11.33],[28.15,-10.74],[24.56,-10.17],[20.98,-10.14],[17.41,-10.24],[13.84,-10.36],[10.28,-10.77],[6.69,-10.46],[3.11,-10.22],[-.46,-10.18],[-4.03,-10.28],[-7.6,-10.38],[-11.18,-10.48],[-14.75,-10.57],[-18.31,-10.78],[-21.9,-10.43],[-25.48,-10.31],[-29.05,-10.29],[-32.62,-10.27],[-36.2,-10.36],[-39.77,-10.46],[-43.34,-10.56]]],
      [-5.24,1.14,null,-.7,[[13.4,-8.33],[9.96,-7.87],[6.3,-8.51],[2.76,-8.07],[-.82,-8.44],[-4.39,-8.62],[-8.14,-9.47],[-11.7,-8.69],[-15.23,-8.19],[-18.7,-7.15]],-.92],
      [3.29,1.31,3.27,.4,[[-18.07,-12.13],[-14.6,-11.29],[-11.08,-10.95],[-7.56,-10.54],[-4.08,-9.81],[-.6,-9.09],[2.89,-8.46],[6.41,-8.1],[9.93,-7.74],[13.47,-7.58],[17.02,-7.6],[20.58,-7.61],[24.14,-7.62],[27.7,-7.72],[31.26,-7.69],[34.77,-7.26],[38.23,-6.37],[41.76,-6.08],[45.28,-5.72],[48.79,-5.36],[52.31,-5.01],[55.83,-4.65]]],
      [-7.6,1.3,null,null,[[-22.56,-8.57],[-18.96,-8.57],[-15.36,-8.57],[-11.76,-8.64],[-8.15,-8.95],[-4.55,-9.27],[-.95,-9.45],[2.65,-8.96],[6.25,-8.42],[9.85,-7.81],[13.45,-7.72],[17.06,-7.72],[20.66,-7.93],[24.26,-8.25],[27.86,-8.56],[31.46,-8.98],[35.06,-9.35],[38.67,-9.51],[42.27,-8.68],[45.87,-8.62],[49.47,-8.87],[53.07,-9.18],[56.67,-9.5],[60.27,-9.66],[63.88,-10.16],[67.48,-10.27],[71.08,-10.27],[74.68,-10.27],[78.28,-10.27]]],
      [24.4,1.2,2.48,null,[[49.01,-11.53],[45.33,-11.86],[41.66,-12.22],[37.99,-12.49],[34.33,-12.21],[30.66,-12.12],[26.99,-12.18],[23.32,-12.31],[19.66,-12.23],[16,-12.15],[12.33,-12.07],[8.67,-11.99],[5,-11.91],[1.34,-11.83]]],
      [-4.32,1.22,null,-1.54,[[58.53,-7.94],[61.92,-7.94],[65.32,-7.52],[68.72,-6.92],[72.12,-5.89],[75.52,-6.07],[78.91,-6.76]]],
      [8.17,1.15,2.29,.58,[[-7.06,-11.15],[-10.59,-9.68],[-14.09,-8.48],[-17.61,-8.02],[-21.3,-8.44],[-25.02,-8.01],[-28.54,-6.88],[-32.13,-7.23],[-35.83,-7.61],[-39.52,-7.85],[-43.2,-7.91],[-46.86,-7.97]],-.92],
      [38.86,1.07,1.57,null,[[-50.94,-10.41],[-47.26,-9.85],[-43.54,-9.38],[-39.85,-8.63],[-36.17,-7.89],[-32.51,-7.15],[-28.83,-6.73],[-25.12,-6.38],[-21.4,-6.03]],.87],
      [-4.4,1.16,null,-.06,[[14.2,-7.59],[18.19,-6.55],[22.27,-5.73],[26.24,-4.47]],.91],
      [-7.6,1.27,null,null,[[-7.81,-9.33],[-4.2,-9.33],[-.59,-9.34],[3.02,-9.34],[6.63,-8.56],[10.25,-7.73],[13.86,-7.52],[17.47,-7.53],[21.08,-7.59],[24.69,-7.95],[28.3,-8.32],[31.91,-8.7],[35.52,-9.14],[39.13,-9.67],[42.74,-9.69],[46.35,-9.7],[49.96,-9.7],[53.57,-9.71],[57.18,-9.72],[60.8,-9.66],[64.41,-10.22],[68.02,-10.24],[71.63,-10.25],[75.24,-10.26],[78.85,-10.27]]],
      [-7.6,1.31,null,null,[[-31.79,-7.45],[-28.19,-7.5],[-24.59,-7.7],[-20.99,-7.76],[-17.39,-7.81],[-13.78,-7.86],[-10.18,-7.92],[-6.57,-7.31],[-2.97,-7.69],[.62,-8.12],[4.22,-8.53],[7.83,-8.01],[11.43,-7.89],[15.03,-8.33],[18.63,-8.39],[22.23,-8.44],[25.84,-8.51],[29.43,-8.84],[33.03,-9.06],[36.63,-9.48],[40.23,-9.71],[43.83,-9.76],[47.43,-9.81],[51.04,-9.87],[54.64,-9.92]]],
      [-4.4,1.11,null,2.34,[[-49.42,-6.56],[-45.9,-7.12],[-42.26,-6.99],[-38.62,-6.89],[-35.01,-6.95],[-31.37,-6.83],[-27.8,-7.12],[-24.56,-9.07],[-21.15,-10.17],[-17.86,-11.89]]],
      [-4.4,1.09,null,-3.02,[[40.09,-7.92],[43.59,-8.38],[47.09,-8.84],[50.57,-9.43],[54.04,-10.08],[57.64,-9.78],[61.22,-9.62],[64.7,-10.2],[68.23,-10.45],[71.67,-11.33],[75.07,-12.52]]],
      [-5.28,1.07,null,1.44,[[30.72,-3.47],[34.12,-4.02],[37.63,-4.45],[40.91,-6.29],[44.06,-8.1],[47.3,-8.99],[50.71,-9.03],[54.24,-8.91],[57.8,-9.2],[61.13,-10.75]],-.92],
      [30.22,1.15,-.48,-.43,[[62.76,-10.72],[66.1,-10.17],[69.36,-9.42],[72.67,-8.79],[75.51,-6.85],[78.45,-5.18]]],
      [36.53,1.28,2.3,null,[[-28.74,-11.03],[-25.17,-10.62],[-21.59,-10.22],[-18.07,-9.39],[-14.5,-8.95],[-10.92,-8.56],[-7.34,-8.21],[-3.77,-7.79],[-.2,-7.37],[3.38,-6.94],[6.95,-6.52]]],
      [6.75,1.22,-.02,-.6,[[20.98,-6.84],[17.27,-8.46],[13.55,-9.62],[9.84,-10.75],[6.13,-10.39],[2.43,-10.14],[-1.28,-9.98],[-4.99,-9.94],[-8.7,-9.86],[-12.41,-9.83],[-16.11,-9.46],[-19.82,-8.73],[-23.53,-7.98],[-27.23,-6.7]]],
      [-7.6,1.18,null,null,[[68.2,-9.36],[64.62,-9.39],[61.04,-9.64],[57.46,-9.92],[53.87,-9.31],[50.28,-8.28],[46.69,-8.23],[43.11,-8.45],[39.54,-9.36],[35.97,-10.47],[32.39,-11.32],[28.81,-11.79],[25.23,-12.23],[21.65,-12.05],[18.06,-11.76],[14.47,-11.25],[10.89,-10.85],[7.3,-10.02],[3.71,-10.15],[.13,-10.19],[-3.45,-10.22],[-7.03,-10.25]]],
      [-7.6,1.16,null,null,[[55.97,-10.43],[52.28,-10.42],[48.6,-10.41],[44.91,-10.39],[41.23,-10.38],[37.54,-10.41],[33.85,-10.95],[30.17,-11.37],[26.48,-12.12],[22.79,-12.12],[19.11,-11.94],[15.43,-11.39],[11.74,-10.98],[8.06,-10.18],[4.38,-9.4],[.7,-8.73],[-2.98,-7.67],[-6.67,-7.18],[-10.35,-7.46],[-14.04,-7.68],[-17.72,-7.67],[-21.41,-7.66]]],
      [-7.6,1.37,null,null,[[-54.35,-8.38],[-50.72,-8.46],[-47.09,-8.55],[-43.45,-8.63],[-39.82,-8.58],[-36.17,-8.15],[-32.52,-7.51],[-28.87,-6.86],[-25.26,-7.84],[-21.66,-9.2],[-18.02,-9.17],[-14.38,-8.87],[-10.74,-8.57],[-7.1,-8.27],[-3.45,-7.97],[.19,-7.67],[3.82,-7.55],[7.46,-7.63],[11.08,-7.94],[14.71,-8.4],[18.34,-8.49],[21.97,-8.57],[25.61,-8.66],[29.24,-8.75]]],
      [-4.4,1.14,null,2.91,[[34.05,-4.51],[37.43,-5.15],[40.77,-6.13],[44.04,-7.27],[47.35,-8.27],[50.51,-9.52],[53.94,-9.32],[57.58,-9.17],[60.84,-10.9],[64.06,-12.15]],-.93],
      [27.84,1.2,2.38,null,[[5.69,-11.73],[1.96,-9.39],[-1.94,-9.45],[-5.72,-9.64],[-9.49,-9.89],[-13.23,-10.1],[-16.94,-9.82],[-20.68,-9.56],[-24.42,-9.31],[-28.16,-9.07],[-31.9,-8.83],[-35.64,-8.58]],.91],
      [-4.4,1.39,null,-.45,[[48.04,-12.85],[44.49,-11.98],[40.93,-11.11],[37.39,-10.2],[33.94,-8.92],[30.46,-7.74],[26.93,-6.75],[23.82,-4.06]]],
      [-4.4,1.29,null,2.7,[[-53.43,-8.5],[-49.34,-9.35],[-45.26,-10.2],[-41.24,-11.38]],0,[23.9,1.35,null,[[-41.24,-11.38],[-37.72,-10.51],[-34.15,-10.02],[-30.55,-10.03],[-26.93,-10.31],[-23.3,-10.66],[-19.76,-10.03],[-16.21,-9.39],[-12.64,-8.98],[-9.07,-8.56],[-5.5,-8.27],[-1.92,-7.99],[1.66,-7.7],[5.23,-7.42],[8.81,-7.13]]]],
      [-4.66,1.07,null,-.56,[[62.22,-5.65],[58.79,-5.47],[55.33,-6.13],[51.96,-6.33],[48.57,-6.52],[45.24,-6.66],[41.98,-5.9],[38.58,-4.73],[35.06,-5.19]],.92],
      [-5.07,1.13,null,3.77,[[-5.59,-9.51],[-9.37,-9.59],[-13.15,-9.66],[-16.93,-9.32],[-20.72,-9.07],[-24.51,-8.74],[-28.26,-10.04],[-32.03,-10.55],[-35.79,-11.82]]],
      [-7.6,1.12,null,null,[[-38.73,-7.42],[-35.17,-7.47],[-31.59,-7.29],[-28.11,-6.89],[-24.6,-7.99],[-21.06,-8.01],[-17.6,-9.14],[-13.98,-10.5],[-10.27,-10.25],[-6.65,-8.97],[-3.16,-7.97],[.32,-7.89],[3.87,-8.01],[7.44,-7.85],[10.96,-7.74],[14.5,-8.03],[18.01,-8.11],[21.51,-8.89],[25.08,-9.76],[28.68,-10.03],[32.24,-10.07],[35.79,-10.12],[39.34,-10.17]],.92],
      [37.65,1.2,-.43,null,[[77.02,-7.66],[73.3,-8.78],[69.55,-8.68],[65.79,-8.31],[62.06,-9.01],[58.34,-9.79],[54.59,-9.9],[50.85,-10.01],[47.1,-10.12],[43.35,-10.23]]],
      [-7.6,1.19,null,null,[[-35.84,-11],[-32.16,-10.84],[-28.51,-10.11],[-24.83,-10.02],[-21.14,-10.18],[-17.45,-10.21],[-13.76,-10.41],[-10.08,-10.31],[-6.42,-9.63],[-2.77,-8.98],[.9,-8.52],[4.57,-8.35],[8.24,-7.94],[11.92,-7.78],[15.61,-8.02],[19.3,-8.25],[22.99,-8.18],[26.66,-8.02],[30.34,-7.85],[34.02,-7.69],[37.69,-7.53],[41.37,-7.36],[45.05,-7.2]]],
      [16.27,1.21,-.57,.63,[[5.59,-6.61],[9.17,-6.97],[12.75,-7.34],[16.33,-7.38],[19.91,-7.37],[23.49,-7.36],[27.07,-7.68],[30.65,-7.84],[34.23,-7.41],[37.81,-6.51],[41.39,-6.5],[44.97,-6.49],[48.55,-6.48]]],
      [-7.6,1.26,null,null,[[63.69,-9.86],[60.12,-9.9],[56.56,-9.99],[53,-10.23],[49.43,-10.37],[45.87,-10.95],[42.32,-11.57],[38.76,-12.35],[35.2,-12.24],[31.63,-12.26],[28.07,-12.3],[24.5,-12.29],[20.94,-12.07],[17.37,-11.62],[13.8,-11.16],[10.23,-10.84],[6.66,-10.16],[3.08,-9.49],[-.48,-9.74],[-4.04,-10.14],[-7.6,-10.48],[-11.16,-10.52],[-14.73,-10.56],[-18.29,-10.6],[-21.86,-10.64]]],
      [-4.4,1.03,null,3.05,[[9.58,-7.86],[13.11,-8.69],[16.64,-9.52],[20.17,-10.35],[23.69,-11.18]]],
      [9.73,1.24,.41,null,[[44.44,-5.53],[40.94,-8.67],[37.32,-9.81],[33.65,-10.14],[29.97,-10.25],[26.27,-10.09],[22.58,-9.93],[18.89,-9.87],[15.22,-10.18],[11.57,-10.72],[7.87,-10.56],[4.17,-10.37],[.46,-9.91],[-3.21,-10.15],[-6.88,-10.36],[-10.56,-10.57],[-14.23,-10.78],[-17.91,-10.99],[-21.58,-11.2]]],
      [-4.4,1.27,null,-.38,[[40.17,-7.41],[43.81,-6.78],[47.44,-6.11],[51.03,-5.17],[54.55,-3.89]]],
      [26.39,1.15,3.14,null,[[13.93,-11.41],[10.19,-10.86],[6.45,-10.4],[2.7,-10.19],[-1.06,-10.01],[-4.83,-10.15],[-8.59,-9.99],[-12.35,-9.92],[-16.1,-9.72],[-19.86,-9.51],[-23.61,-9.31],[-27.36,-9.1]]],
      [28.91,1.25,-2.76,-1.57,[[-49.47,-10.85],[-45.99,-9.61],[-42.37,-9.34],[-38.78,-8.86],[-35.2,-8.34],[-31.58,-8.12]]],
      [-4.53,1.22,null,.55,[[8.46,-9.35],[4.98,-8.72],[1.5,-8.1],[-2.06,-7.92],[-5.6,-7.65],[-9.09,-7.07],[-12.6,-6.61]]],
      [-4.4,1.06,null,.95,[[-40.47,-8.77],[-36.76,-8.12],[-33.05,-7.47],[-29.33,-6.83],[-25.47,-7.01],[-21.73,-6.55]],0,[27.29,1.12,null,[[-21.73,-6.55],[-18.31,-8.26],[-14.84,-8.38],[-11.37,-8.5],[-7.9,-8.62],[-4.43,-8.73],[-.96,-8.85],[2.5,-9.14],[5.99,-8.89],[9.46,-9],[12.93,-9.12],[16.4,-9.23],[19.87,-9.35]]]],
      [-4.4,1.07,null,-.26,[[11.42,-9.19],[14.85,-8.93],[18.28,-8.67],[21.72,-8.4],[25.16,-8.3],[28.61,-8.17],[32.04,-7.87],[35.44,-7.23],[38.81,-6.17],[42.17,-4.92]]],
      [-7.6,1.38,null,null,[[45.68,-9.78],[42.09,-9.76],[38.51,-9.74],[34.93,-9.72],[31.35,-9.7],[27.77,-9.68],[24.18,-9.84],[20.6,-10.18],[17.02,-10.37],[13.44,-9.93],[9.85,-10.75],[6.27,-10.43],[2.69,-10.06],[-.89,-9.96],[-4.47,-9.93],[-8.06,-9.91],[-11.64,-9.89],[-15.22,-9.55],[-18.8,-8.89],[-22.38,-9.23],[-25.97,-9.92],[-29.55,-10.28],[-33.13,-10.26],[-36.71,-10.24],[-40.3,-10.22],[-43.88,-10.2]]],
      [-4.91,1.19,null,.54,[[-35.01,-7.44],[-31.26,-7.22],[-27.52,-6.82],[-23.73,-7.18],[-19.96,-7.37],[-16.19,-7.55],[-12.41,-7.71],[-8.68,-7.3],[-4.99,-5.99]]],
      [-4.4,1.28,null,3.07,[[-2.09,-8.68],[-6.19,-9.2],[-10.21,-10.39],[-14.12,-12.36]]],
      [-7.6,1.22,null,null,[[74.75,-10.16],[71.22,-10.2],[67.69,-10.26],[64.17,-11.41],[60.65,-12.31],[57.13,-13.02],[53.59,-11.98],[50.05,-10.7],[46.51,-9.96],[42.98,-9.64],[39.45,-9.77],[35.93,-10.12],[32.4,-9.9],[28.87,-9.77],[25.34,-9.76],[21.81,-9.79],[18.28,-9.93],[14.75,-10.31],[11.23,-10.77],[7.7,-10.7],[4.17,-10.38],[.64,-10],[-2.89,-10.01],[-6.42,-10.04],[-9.95,-10.07],[-13.48,-10.11]]],
      [-4.4,1.05,null,3.01,[[-46.49,-6.34],[-43.34,-7.18],[-40.19,-8.03],[-37.08,-8.84],[-34.18,-10.36],[-31.3,-12.15]],.88],
      [-7.6,1.47,null,null,[[-57.5,-7.11],[-53.85,-7.07],[-50.19,-7.03],[-46.54,-6.79],[-42.88,-6.41],[-39.23,-6.5],[-35.57,-6.77],[-31.91,-6.74],[-28.26,-6.88],[-24.59,-7.96],[-20.92,-8.95],[-17.26,-9.33],[-13.61,-9.2],[-9.95,-9.16],[-6.3,-8.99],[-2.65,-8.63],[1.01,-8.35],[4.66,-8.25],[8.31,-7.89],[11.97,-7.76],[15.63,-7.85],[19.28,-7.93],[22.94,-8.03],[26.6,-7.99],[30.25,-7.95],[33.91,-7.91],[37.56,-7.87],[41.22,-7.84]]],
      [-4.4,1.47,null,-.24,[[66.4,-12.21],[63.13,-11.11],[59.87,-10],[56.77,-8.38],[53.81,-6.37],[50.7,-4.8]]],
      [-7.6,1.35,null,null,[[-35.62,-6.34],[-31.99,-6.31],[-28.35,-6.46],[-24.71,-7.03],[-21.07,-7.09],[-17.43,-7.32],[-13.79,-7.63],[-10.16,-7.77],[-6.52,-7.24],[-2.89,-7.18],[.75,-7.15],[4.38,-7.08],[8.02,-6.8],[11.66,-6.86],[15.3,-7.21],[18.93,-7.52],[22.57,-7.83],[26.21,-8.35],[29.85,-8.95],[33.49,-9.27],[37.13,-9.58],[40.77,-9.67],[44.41,-9.64],[48.04,-9.61],[51.68,-9.58],[55.31,-9.55],[58.95,-9.52]]],
      [-4.4,1.34,null,2.92,[[-43.59,-9.82],[-39.87,-10.26],[-36.15,-10.69],[-32.34,-10.42],[-28.53,-10.07],[-24.78,-10.23],[-21.02,-10.36],[-17.29,-10.74],[-13.55,-10.99],[-9.76,-10.81],[-5.96,-10.6],[-2.23,-10.9],[1.51,-11.24]],0,[41.17,1.44,null,[[1.51,-11.24],[5.1,-9.26],[8.72,-7.55],[12.49,-7.02],[16.29,-6.84],[20.07,-6.48],[23.84,-6.03],[27.62,-5.59],[31.39,-5.14]]]],
      [-4.4,1.18,null,.51,[[17.86,-11.01],[14.42,-10.4],[10.79,-10.8],[7.26,-10.71],[3.67,-10.93],[.07,-11.16],[-3.25,-9.9],[-6.54,-8.44],[-9.71,-6.38]]],
      [-4.62,1.28,null,3.84,[[12.8,-6.7],[16.24,-7.24],[19.69,-7.78],[23.17,-8.09],[26.67,-8.28],[30.14,-8.69],[33.58,-9.21],[37.01,-9.86],[40.41,-10.71],[43.91,-10.88]]],
      [-7.6,1.22,null,null,[[35.56,-9.74],[31.95,-9.7],[28.33,-9.66],[24.72,-9.66],[21.11,-9.4],[17.49,-9.6],[13.87,-9.94],[10.24,-10.78],[6.63,-10.57],[3.02,-10.33],[-.59,-9.9],[-4.21,-9.98],[-7.83,-10.45],[-11.45,-10.46],[-15.06,-10.37],[-18.67,-9.98],[-22.29,-9.58],[-25.9,-9.84],[-29.53,-10.31],[-33.14,-10.27],[-36.76,-10.23],[-40.37,-10.19],[-43.99,-10.15],[-47.6,-10.11],[-51.22,-10.07]]],
    ].entries()){
      const onward=then ? {then:[[route(then[3]),then[1],then[0],then[2]]]} : {};
      const lead=walk(bank,route(knots),pace,at,yaw,faces,onward);
      if(!side)continue;
      const young=i%4===1, end=lead.path.endFrame/fps;
      const mate=walk(bank,route(knots,side),pace,at+.07,yaw&&yaw+.5*Math.sign(side),faces,
        {...(young ? {height:1.21+.13*hash01(i,3),hair:'bun',coat:'#CA6047',age:16} : {}),arrive:end+.12});
      // The two talk as they go, turning to each other at irregular moments.
      for(const [a,s] of [[lead,Math.sign(side)],[mate,-Math.sign(side)]]){
        const pose=a.pose;
        a.pose=t=>{
          const p=pose(t), w=moment(a.seed,t,8.3+a.seed%4,2.6);
          p.head.yaw-=.62*s*w;
          return p;
        };
      }
    }
  } else {
    walk(bank,[[-51.64,-7.38],[-25.83,-7.17],[3,-7.34],[24,-7.01]],1.24,-2.2);
    walk(bank,[[-52.1,-8.37],[-26,-8.12],[2.81,-8.27],[23.68,-8.08]],1.25,-2.45);
    walk(bank,[[-31.44,-7.2],[-9,-7.18],[11,-7.29],[33,-7.08],[36,-5.01]],1.38,-.8,.07);
    walk(bank,[[-13.47,-8.32],[3,-8.11],[26,-8.32],[47.37,-8.18]],1.1,-4.3,-.15);
    walk(bank,[[2.36,-7.26],[24,-7.34],[38,-7.1],[41,-4.28]],1.19,-3.5,-.45);
    walk(bank,[[48.73,-9.41],[23,-9.62],[-1,-9.41],[-29,-9.27]],1.36,-.8);
    walk(bank,[[48.43,-10.46],[22.78,-10.68],[-1.61,-10.49],[-29.5,-10.36]],1.35,-1.15);
    walk(bank,[[34.16,-9.52],[8,-9.3],[-20,-9.64],[-42.17,-9.55]],1.49,-1.89);
    walk(bank,[[11.37,-10.91],[-21,-10.64],[-43,-10.89],[-47,-12.68]],1.16,-2.61,pi);
    walk(bank,[[-12.35,-9.58],[-24,-9.44],[-42,-9.36],[-48,-7.63]],1.13,-.47,.67);
  }
  walk(bank,[[-46.65,-4.04],[-43.73,-5.46],[-39.34,-5.83]],.99,7.84,.08,.34);
  walk(bank,[[-33.2,-5.45],[-28,-5.19],[-25.67,-4.96]],.944,2.15,.13);
  walk(bank,[[-23.92,-3.64],[-22,-3.23],[-18.56,-3.81]],.89,22.5,1.46);
  walk(bank,[[39.1,-3.28],[33.4,-4.77],[29.2,-4.64],[28.59,-3.53]],1.16,14.44,.32,-.22);
  walk(bank,[[45.7,-12.48],[29.34,-12.22],[14.61,-12.61],[9.42,-14.69]],1.05,18.31,pi);
  walk(bank,[[25.33,-13.61],[21.53,-13.19],[12.03,-13.46],[7.28,-15.05]],1.2,1.8,pi);

  if(slice){
    // The voice on the phone is spotted by the newsstand and answers with a wave.
    const friend=walk(bank,[[-53,-7.94],[-48.7,-6.52],[-43.02,-4.68]],1.14,46.4,1.33);
    const approach=friend.pose;
    friend.pose=t=>{
      const p=approach(t), w=smooth((t-49.3)/.5)*smooth((52-t)/.6), h=friend.f.scale;
      const to=C.rootPoint(p.root,(.3+.1*Math.sin(11*t))*h,1.66*h,.17*h), {pos}=p.hands[1];
      for(let k=0;k<3;k++)pos[k]+=w*(to[k]-pos[k]);
      return p;
    };
    // Friends stand in uneven rings and pass the word around. Heads follow the
    // speaker, whose free hand moves with the talk.
    for(const [x,z,n,r,turn] of [
      [-49.15,-5.33,2,.6,5.12],[-44.39,-3.44,2,.58,3.2],[-35.43,-4.5,3,.64,1],
      [-31.71,-3.82,2,.56,1.18],[-23.67,-5.35,2,.55,5.22],[-15.22,-5.52,3,.67,4.79],
      [-12.1,-5.07,2,.6,3.04],[-8.16,-5.67,2,.55,1.12],[-5.81,-1.94,2,.54,.8],[4.2,-5.26,3,.72,1.45],
      [6.78,-2.11,2,.52,2.77],[13.12,-5.04,4,.87,4.26],[20.51,-3.71,2,.56,5.03],
      [27.82,-5.32,3,.69,4.16],[32.85,-3.23,2,.6,2.21],[43.14,-3.16,2,.5,1.3],
      [47.86,-4.18,3,.69,5.11],[-51.29,-12.2,2,.61,1.28],[-44.39,-12.22,3,.66,3.97],
      [-38.76,-12.45,2,.6,.68],[-25.81,-12.53,4,.84,1.88],[-20.35,-12.24,2,.61,5.48],
      [-10.76,-12.54,2,.56,4.73],[-3.98,-12.37,3,.66,3.67],[2.58,-13.39,2,.53,5.89],
      [8.43,-12.6,3,.69,.23],[18.95,-14.44,2,.5,4.65],[31.89,-14.98,3,.63,3.68],
      [42.42,-14.53,2,.59,4.27],[-28.6,-8.53,3,.67,2.38],[10.45,-9.28,2,.49,5.79],
      [38.44,-8.01,2,.57,4.34],[57.08,-11.54,2,.57,3.08],[62.19,-6.23,2,.59,2.17],
      [67.3,-11.98,3,.63,4.87],[72.47,-7.29,2,.52,2.94],[76.4,-11.36,2,.54,4.47],
      [70.25,-4.89,2,.58,.28],[59.25,-8.02,2,.61,1.35],
    ]){
      const key=actors.length, beat=2.6+2.7*hash01(key,5), lead=hash01(key,6);
      const ring=Array.from({length:n},(_,i)=>{
        const u=turn+i*2*pi/n+.36*(hash01(key,20+i)-.5), d=r*(.94+.14*hash01(key,40+i));
        return [x+d*Math.sin(u),z+d*Math.cos(u),u+pi+.4*(hash01(key,60+i)-.5)];
      });
      const speaker=k=>Math.floor(hash01(key,900+k)*n);
      ring.forEach(([px,pz,yaw],i)=>{
        const child=n>2&&i===2&&key%3===0;
        const a=stand(bank,px,pz,yaw,{profile:i?'conversation_listener':'conversation_speaker',free:i%3!==1,
          ...(child ? {height:1.23+.1*lead,hair:'cropped',coat:'#B17642'} : {})});
        const toward=k=>{
          const s=speaker(k), [qx,qz]=ring[s===i ? (i+1)%n : s];
          return Math.max(-.72,Math.min(.72,wrapAngle(Math.atan2(qx-px,qz-pz)-yaw)));
        };
        const quiet=a.pose, side=a.seed%2, h=a.f.scale;
        a.pose=t=>{
          const p=quiet(t), u=t/beat+lead, k=Math.floor(u), e=smooth((u-k)*beat/1.05);
          p.head.yaw+=.8*(toward(k-1)*(1-e)+toward(k)*e);
          const w=(speaker(k)===i ? e : 0)+(speaker(k-1)===i ? 1-e : 0);
          p.head.pitch+=.05*w*Math.sin(t*3.1+a.seed);
          if(!w||a.holding)return p;
          const hand=p.hands[side], reach=w*h*(.15+.05*Math.sin(3.7*t+a.seed));
          hand.pos[0]+=reach*Math.sin(yaw);
          hand.pos[1]+=w*h*(.21+.075*Math.sin(5.3*t+a.seed)*Math.sin(1.9*t));
          hand.pos[2]+=reach*Math.cos(yaw);
          return p;
        };
      });
    }
    for(const [x,z,yaw] of [
      [-40.46,-4.89,.07],[-36.24,-5.71,-.65],[-27.45,-3.89,1.59],[-25.07,-5.98,.54],
      [-22.62,-4.39,-1.18],[-18.82,-5.1,.34],[-16.92,-5.1,.25],[-13.85,-3.39,.67],[-7.41,-2.33,.86],
      [-4.37,-3.62,.81],[-1.43,-5.55,.09],[3.46,-2.45,.2],[7.85,-3.21,-.6],[15.08,-3.46,-.41],
      [22.59,-2.24,.26],[36.2,-3.16,.37],[45.82,-2.8,-.38],[-48.52,-13.1,-2.84],[-34.23,-13.15,-2.35],
      [-23.19,-12.94,2.65],[-16.28,-12.75,3.03],[-7.18,-12.39,-3],[5.62,-13.58,2.92],
      [12.74,-12.15,-2.56],[24.77,-11.25,2.55],[37.75,-11.5,-2.4],[55.43,-5.07,.61],
      [65.15,-9.28,-.58],[74.35,-4.69,.08],[78.39,-8.85,-2.15],
    ])stand(bank,x,z,yaw);
  }

  // Leave the central aisle open. Groups queue at the outer turnstiles.
  for(const [x,z,yaw] of [
    [-6.24,4.81,-.04],[3.37,5.06,.37],[2.95,5.94,2.16],
    [-2.28,10.37,.09],[-2.44,9.26,.12],[-2.29,8.16,.06],[-2.36,7.13,.04],
    [-3.31,10.31,.06],[-3.44,9.2,.14],[2.98,10.48,-.16],[3.14,9.29,.13],
    [-11.98,1.64,.75],[-10.97,1.81,-1.28],[5.59,2.49,2.44],[6.33,1.67,-.65],
    [-12.23,17.4,-1.7],[-11.49,16.54,-.66],[-11.91,22.34,-1.14],
    [-11.46,31.79,-1.52],[-11.54,33.04,-1.91],[-11.36,34.26,-1.4],
    [-12.29,42.52,-.91],[-11.43,43.03,-1.95],[-11.96,54.88,-.91],
    [-11.07,55.57,-1.85],[-11.46,65.73,-1.04],[-6.64,76.05,-.74],[-7.67,76.18,1.24],
    [11.61,21.02,.95],[11.73,28.62,1.45],[11.45,46,.78],[11.92,46.96,2.97],
    [11.32,57.23,.98],[11.16,58.31,2.15],[6.42,73.36,.34],[5.47,73.62,1.64],
  ])stand(deck,x,z,yaw);
  // The apron connects to the terminal on either side of the ticket offices.
  walk(deck,[[-8.44,-4.7],[-8.83,1.53],[-9.32,8],[-9.65,23],[-9.43,48.3]],1.12,1.78,-1.56);
  walk(deck,[[-9.59,-5.12],[-9.89,1.42],[-10.44,8],[-10.59,23],[-10.47,47.8]],1.14,2.17,-1.42);
  walk(deck,[[-8.76,63.33],[-8.72,27.64],[-8.83,9.42]],1.21,-2.83);
  walk(deck,[[-10.43,70.71],[-10.12,61.12],[-10.33,51.91]],1.09,22.29,-1.73);
  walk(deck,[[-11.34,10.39],[-11.52,14.45]],.9,33.54,-1.37,-1.6);
  walk(deck,[[-3.35,-5.99],[-3.54,-.02],[-3.23,5.06],[-3.39,8.09]],1.27,8.43);
  walk(deck,[[-2.34,-5.62],[-2.58,.89],[-2.36,6.08]],1.16,8.91);
  walk(deck,[[.77,-5.2],[.6,6.5],[.6,24],[.63,53.21]],1.18,3.12);
  walk(deck,[[-.63,48.7],[-.61,13.1],[-.78,-4.94]],1.27,-1.74);
  walk(deck,[[2.21,.65],[2.21,3.94],[1.82,7.13],[2.11,9.88]],1.05,18.21);
  walk(deck,[[8.62,-5.8],[8.94,3.53],[9.28,18.61],[9.13,33.69]],1.2,6.37,1.21);
  walk(deck,[[9.86,-5.56],[10.11,2.93],[10.27,18.89],[10.22,33.14]],1.23,7.03,1.4);
  walk(deck,[[11.67,-4.13],[11.46,4.64],[11.49,19.78]],1.09,20.95,1.81);
  walk(deck,[[9.08,67.63],[9.19,52.41],[9.39,44.94]],1.32,-1.95,1.76);
  walk(deck,[[10.28,48.84],[10.26,64.22],[9.27,72.88],[3.04,77.84]],1.1,22.87);
  walk(deck,[[-2.06,77.36],[-3.82,76.75],[-8.94,72.39],[-9.88,68.08]],1.04,39.07,-1.82);
  stand(upper,.15,62.1,.82);
  stand(upper,-.932,60.91,-1.92);
  for(const room of cafes.userData.rooms) {
    stand(cafes,room.centre+room.counter,-1.926,-Math.sign(room.counter)*.161,
      {at:.032,staff:room.id!=='eczane',role:'Shopkeeper',profile:'standing_atelier_watch'});
    if(['afrodit','odessa','mare','iskele','espresso'].includes(room.id)){
      const chairs=room.tables[0].children.filter(c=>c.name==='cafeChair');
      sit(chairs[0],.47,true);
      if(room.id==='iskele'||room.id==='afrodit')sit(chairs[1],.47,true);
    }
  }
  const patio=cafes.getObjectsByProperty('name','cafeChair').filter(c=>c.parent.parent.name!=='diningRoom');
  const teaTable=patio.find(c=>c.parent.parent.name==='derya'&&c.parent.position.x>0).parent;
  const [woman,man]=teaTable.children.filter(c=>c.name==='cafeChair');
  sit(woman,.47,true,{lines:[4],height:1.58,hair:'bun',grey:true});
  sit(man,.47,true,{lines:[5,12],height:1.73,hair:'cropped',hat:'flatcap',grey:true});
  for(const i of [0,1,5,7,8,13,14,15,20,23,24,27,29,31,33,35,36,39,43,44,45,48,49]){
    if(patio[i]&&patio[i].parent!==teaTable)sit(patio[i],.47,true);
  }
  {
    for (const i of [4,5,7,16,17,22,38,40,45,61,79,89,94,106,112,115,116,121,126,137,141,156,184,188,203])sit(seats[i],.446);
    const chairs=shop.getObjectsByProperty('name','terraceChair');
    for(const i of [0,1,5,8,13,14,20,21])sit(chairs[i],.443);
  }
  const tabby=C.createCat(K,bank,{variant:'tabby',name:'Tekir'});
  const ginger=C.createCat(K,bank,{variant:'ginger',name:'Sarman'});
  const black=C.createCat(K,bank,{variant:'tuxedo',name:'Kömür'});
  pets.push(...restaurantCatMotions(tabby,ginger,black,fps));
  if(slice){
    const lane=K.anchor(bank,'Kemankeş Caddesi',0,.029,0);
    for(const [x,z,yaw] of [[-47,-34.58,1.14],[-46,-34.49,-1.31],[-39,-39.27,2.8],
      [-30.21,-39.24,2.96],[-20,-34.77,1.33],[-18.94,-34.58,-1.6],[-7.49,-34.3,.24],
      [12.46,-39.31,3.12],[20.6,-34.84,.06],[27.4,-39.12,1.69],[28.32,-39.41,-.72],
      [42.6,-34.67,.26],[43.77,-34.63,-.5]])stand(lane,x,z,yaw);
    // These two part from the kerb to pass the tree court.
    walk(lane,[[-51,-36.35],[-8,-36.61],[4,-36.58],[28,-36.57]],1.24,-2);
    walk(lane,[[-50.7,-35.45],[-8,-35.76],[4,-35.7],[27.76,-35.66]],1.245,-1.6);
    walk(lane,[[-18,-36.22],[15,-36.34],[48,-36.1]],1.32,1.3);
    walk(lane,[[50,-37.35],[22,-37.56],[-27,-37.4]],1.41,-.8);
    walk(lane,[[22,-38.47],[-9,-38.38],[-50,-38.29]],1.25,-3);
    walk(lane,[[1,-37.57],[-22,-37.38],[-45,-37.41]],1.03,8.5);
  }
  for(const [ship,places] of [[west,[3,6,8,10,12,13,26,27,29,31,34]],
    [east,[1,2,6,7,9,12,14,18,21,22,24,28,30,34,36,37,40,41,44,46,47,50,52,53]]]){
    if(!ship)continue;
    for(const seat of places){
      const a=figure(ship,'Seated',{height:1.63+.035*(seat%6)});
      a.pose=C.planFerrySeat(a.f,ship,{seat,sitAt:-4,riseAt:65}).pose;
    }
  }
  if(gardenSeats.length){
    // In the near lane two friends come down from the bakery. The waiter
    // takes the shorter route back from the rail, outside their path.
    for(const [x,z,yaw] of [[-62.78,-3.87,1.23],[-61.78,-3.58,-1.84],[-62.35,-5.07,.473],
      [-60.87,-10.74,.19],[-60.54,-9.65,-2.59],[-62.75,-13.28,-1.55],
      [-55.14,-8.53,-1.43],[-56.15,-8.13,1.779],[-55.98,-9.16,.83],
      [-56.12,-2.86,1.89],[-55.35,-3.59,-.78]])stand(bank,x,z,yaw);
    const bench=bank.children.find(o=>o.userData.anchors?.seatAnchors&&o.position.x<-57&&o.position.x>-61);
    if(bench)for(const offset of [-.59,.46])sit(K.anchor(bench,'Resting',offset,0,.043),bench.userData.info.seatY);
    const passage=K.anchor(bank,'Bakery lane',0,.034,0);
    for(const [x,z,yaw] of [[-61.46,-35.11,1.41],[-60.37,-34.9,-1.62],
      [-56.31,-31.52,.61],[-55.55,-30.71,-2.63]])stand(passage,x,z,yaw);
    walk(passage,[[-58.72,-35.03],[-58.81,-28.71],[-59.11,-24.28],[-58.68,-19.61]],1.06,3.11,.33);
    walk(passage,[[-57.65,-35.09],[-57.89,-28.76],[-58.16,-24.19],[-57.6,-19.38]],1.088,3.48,-1.25);
    walk(bank,[[-58.43,-16.46],[-58.82,-12.61],[-58.13,-6.51],[-57.65,-3.97]],.94,16.46,.49);
    walk(bank,[[-56.32,-4.46],[-57.08,-6.41],[-57.72,-11.64],[-56.19,-15.81]],1.21,4.19,2.41,{staff:true,shirt:'#f3e6d3'});
    // Private terraces beyond the fence have their own paths and seating.
    for(const chair of gardenSeats)sit(chair,.468);
    const path=K.anchor(bank,'Garden walk',0,.086,0);
    walk(path,[[121.37,-.74],[131.17,-.84],[153.4,-.63],[173.49,-.76]],1.017,3.98,.692);
    for(const [x,z,yaw] of [[146.78,5.925,.816],[147.91,6.41,-2.227],[148.63,-4.844,-1.832],
      [115.58,-8.09,1.54],[116.63,-7.92,-1.71],[178.219,-7.831,-.422],[177.151,-7.335,2.021]])
      stand(path,x,z,yaw,{free:true});
  }
  if(openView){
    // Pairs at the bench, the water and the shops. All work on the
    // same clock as the voices and the two staggered dolphin arcs.
    stand(bank,-65.72,-5.35,-1.97,{lines:[14],hair:'bun'});
    stand(bank,-66.65,-5.64,.93,{lines:[15],grey:true,hair:'short'});
    stand(bank,-70.81,-3.35,.79,{lines:[16],hair:'long'});
    stand(bank,-70.04,-3.13,.27,{lines:[17],hair:'swept'});
    stand(bank,-65.93,-10.91,.32,{lines:[18],hair:'short'});
    stand(bank,-65.17,-10.62,-.82,{lines:[19],hair:'cropped'});
    // The promenade continues under the camera towards Galata Bridge.
    // Keep through traffic clear of the tree courts and the bench backs.
    const near=bank.children.filter(o=>o.userData.anchors?.seatAnchors&&o.position.x<-64);
    for(const b of near)if(b.position.x>-78)
      for(const offset of (b.position.x<-70?[.28]:[-.57,.48]))
        sit(K.anchor(b,'Resting',offset,0,.043),b.userData.info.seatY);
    for(const [x,z,yaw] of [[-68.81,-1.25,.17],[-71.17,-12.75,2.8],[-70.58,-13.66,-.75]])stand(bank,x,z,yaw);
    walk(bank,[[-89.45,-6.74],[-75.26,-6.93],[-67.82,-6.73],[-64.82,-6.62]],1.13,1.6,1.38);
    walk(bank,[[-89.56,-7.64],[-75.37,-7.84],[-67.96,-7.72],[-64.98,-7.58]],1.137,1.68,-.62);
    walk(bank,[[-63.54,-9.11],[-74.4,-9.25],[-88.61,-8.73]],1.24,7.6);
    walk(bank,[[-64.06,-4.69],[-68.86,-4.36],[-77.91,-4.77],[-92.11,-5.15]],1.07,26.33);
    walk(bank,[[-94.31,-8.74],[-76.57,-8.98],[-64.61,-9.02]],1.21,29.66,-.17);
    for(const x of [25.02,44.33])stand(bank,x,-.48,.177,{at:.0875,free:true,role:'Angler',hat:'flatcap'});
  }
  // Vary the occupied rows. A few travelling companions sit one place in.
  // Floor frames are children of the moving ships, not the land or water.
  for(const ship of [west,east]){
    if(!ship)continue;
    const berths=ship.userData.anchors.saloonSeats;
    for(const [i,frame] of berths.entries()){
      const {x,y,z}=frame.position;
      const window=ship===west?frame.userData.window:Math.abs(x)>4;
      const near=ship===west?x<0:x>0;
      const probability=window?(near?.64:.21):(near&&y>3?.062:.013);
      if(hash01(1823+i,ship===west?82:77)>probability)continue;
      if(ship===east&&Math.abs(z)>9.7)continue;
      sit(frame,frame.userData.seatY,false,{height:1.61+hash01(493,i)*.218,grey:i%7===0});
    }
  }
  if(west){
    for(const index of [0,1,2,4,5,7,9,15,17,28,30,33]){
      const a=figure(west,'Seated',{height:1.58+hash01(index,31)*.21});
      a.pose=C.planFerrySeat(a.f,west,{seat:index,sitAt:-4,riseAt:65}).pose;
    }
    const top=west.userData.info.deckHeight+2.842+2.946;
    stand(west,-.86,7.08,.128,{at:top,role:'Officer',staff:true,apron:false,shirt:'#E7EBE7',free:true});
    const aft=west.getObjectsByProperty('name','counterSeat');
    for(const frame of aft)sit(frame,.452);
    stand(west,-2.06,-29.85,-2.21,{at:top-2.946,role:'Passenger',free:true});
    stand(west,-1.04,-29.82,-2.92,{at:top-2.946,role:'Passenger',free:true});
    for(const [x,z,yaw] of [[-4.84,-23.67,-1.42],[-3.12,-20.6,.27],[-3.25,-19.62,3.01],
      [3.52,-22.64,-1.56],[2.61,-22.97,.92],[2.21,-17.87,.28],[-3.44,-11.65,1.23]])
      stand(west,x,z,yaw,{at:top,role:'Passenger',free:true});
  }
  if(east)for(const index of [0,3,5,8,10,13,16,19,20,23,25,27,29,31,33,35,38,39,42,45,48,49,51,54,55]){
    const a=figure(east,'Seated',{height:1.54+hash01(index,73)*.263});
    a.pose=C.planFerrySeat(a.f,east,{seat:index,sitAt:-4,riseAt:65}).pose;
  }
  if(openView)for(const room of cafes.userData.rooms){
    if(!room.tables.length)continue;
    const seats=room.tables[1].children.filter(c=>c.name==='cafeChair');
    if(room.id!=='sinova')sit(seats[0],.47,true);
    if(['mado','derya','odessa'].includes(room.id))sit(seats[1],.47,true);
  }
  const instances=slice?crowdInstances(K,bank,actors):null;
  return {actors,pets,cues,update(t){
    for(const a of actors){
      if(instances)a.f.root.parent.updateWorldMatrix(true,false);
      a.f.applyPose(a.pose(t));
    }
    instances?.();
    for(const apply of pets)apply(t);
  }};
}
