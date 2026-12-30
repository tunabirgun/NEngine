/** Horse mackerel along the exposed faces of the harbour. Local +Z is forward. */
import * as T from '../src/core/three.js';
import { cos, sin, tau, hash2 } from '../src/core/math.js';
import { QUAY_SECTION } from '../src/library/karakoy.js';

function mackerel(K) {
  const parts = [], tint = new T.Color();
  // Sections in millimetres from tail to snout. Fins taper to a thin edge.
  function loft(rows, colour, offset = 0) {
    const xyz = [], rgb = [], faces = [], n = colour ? 6 : 10;
    for (const [z,y,w,h] of rows) {
      const start = xyz.length/3;
      for (let i = 0; i < n; i++) {
        const a = tau*i/n, level = sin(a);
        xyz.push(offset + w*cos(a), y + h*level, z);
        tint.set(colour ?? (level > .8 ? 0x1b4656 : level > .4 ? 0x538389 :
          level < -.4 ? 0xfffdf2 : 0xc8e1ed));
        rgb.push(tint.r,tint.g,tint.b);
        if (start) {
          const p = start+i, q = start+(i+1)%n;
          faces.push(p-n,q-n,p, q-n,q,p);
        }
      }
    }
    const end = xyz.length/3-n;
    for (let i = 1; i < n-1; i++) faces.push(0,i+1,i, end,end+i,end+i+1);
    const geo = new T.BufferGeometry();
    geo.setAttribute('position',new T.Float32BufferAttribute(xyz,3));
    geo.setAttribute('color',new T.Float32BufferAttribute(rgb,3));
    geo.setIndex(faces);
    parts.push(K.ensureOutward(geo));
  }
  loft([[-71,1,2,3],[-59,1,3,4],[-40,1,5,8],[-13,0,9,15],[20,0,12,20],
    [48,0,12,21],[68,1,10,17],[87,0,7,10],[100,-2,2,2]]);
  for (const s of [-1,1]) {
    loft([[-100,21*s,1,1],[-86,12*s,1.4,5],[-74,4*s,1.8,5],[-65,1,2,3]],0xb7ad76);
    loft([[72,4,1,1],[77,4,2.5,5],[82,4,1,1]],0x132735,s*8);
    loft([[-46,7*s,1,1],[-30,12*s,1.5,5],[6,15*s,2,7],[13,15*s,1,1]],0x829e9c);
  }
  loft([[13,17,1,1],[23,24,1.5,8],[41,17,2,3]],0x466869);
  const geo = T.mergeGeometries(parts,false);
  let start = 0;
  geo.userData.nxShells = parts.map(({index:{count}}) => {
    const shell = { start,count,solid:true };
    start += count;
    return shell;
  });
  geo.scale(.001,.001,.001);

  // Sine and cosine components let each instance sample the travelling
  // bend at its own phase. The front stays steady as the tail sweeps.
  const {position} = geo.attributes;
  geo.morphAttributes.position = [0,tau/4].map(phase => {
    const bent = position.clone();
    for (let i = 0; i < bent.count; i++) {
      const u = (.1-position.getZ(i))/.2;
      bent.setX(i,position.getX(i)+.021*u*u*sin(phase-4.3*u));
    }
    return bent;
  });
  geo.morphAttributes.normal = geo.morphAttributes.position.map(bent => {
    const shape = new T.BufferGeometry();
    shape.setAttribute('position',bent);
    shape.setIndex(geo.index);
    shape.computeVertexNormals();
    return shape.attributes.normal;
  });
  return geo;
}

// Each school follows a pair of long passes with semicircular turns.
// Offsets along the path stagger the moment each fish enters the bend.
const routes = [
  // centre on face, depth, length of straight, speed, initial distance, fish
  [23, 4.2, 15, .54, 5, 58],
  [47, 8.1, 17, .67, 27, 78],
  [73, 5.2, 16, .61, 15, 64],
  [26, 9.4, 21, .58, 9, 40, true],
];

function school(count, seed) {
  const fish = [];
  for (let j = 0; fish.length < count; j++) {
    const sample = k => 2*hash2(j,k,seed)-1;
    const u = sample(0), v = sample(1), w = sample(2);
    if (u*u+v*v+w*w > 1) continue;
    const lead = 2.9*u, lane = .34*v, lift = .87*w;
    // The inside lane shortens the longitudinal spacing in a turn.
    if (fish.some(f => (.55*(lead-f.lead))**2+(lift-f.lift)**2+
      (lane-f.lane)**2 < .25**2)) continue;
    fish.push({lead,lane,lift,phase:sample(3)*2,scale:.90+.10*sample(4)});
  }
  return fish;
}

export function quayFish(K, parent) {
  const root = K.dynamic(parent,'Horse mackerel');
  const schools = routes.map(([centre,depth,run,speed,start,count,south],i) =>
    ({centre,depth,run,speed,start,south,fish:school(count,57+i)}));
  const count = schools.reduce((n,s) => n+s.fish.length,0);
  const material = K.mat('#ffffff',.29,.32,{vertexColors:true});
  const mesh = new T.InstancedMesh(mackerel(K),material,count);
  mesh.name = 'Mackerel shoals';
  mesh.userData.nxNoBake = true;
  mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
  root.add(mesh);
  const body = K.group(), tint = new T.Color(), weights = [0,0];
  const stroke = {morphTargetInfluences:weights};
  const radius = .86;
  function update(t) {
    let i = 0;
    for (const {centre,depth,run,speed,start,south,fish} of schools) {
      const half = run + Math.PI*radius;
      const travel = start + speed*t + .19*sin(.68*t+start);
      for (const {lead,lane,lift,phase,scale} of fish) {
        const distance = (travel+lead)%(2*half);
        const sign = distance < half ? 1 : -1, d = distance%half;
        const angle = Math.max(0,d-run)/radius;
        const r = radius+lane;
        const along = centre + sign*(Math.min(d,run)-run/2+r*sin(angle));
        const cross = -sign*r*cos(angle);
        const swell = .26*t+start-.32*lead;
        const rise = .68*sin(swell)+.17*sin(.52*t+start);
        const climb = .68*.26*cos(swell)+.17*.52*cos(.52*t+start);
        const y = -depth+lift+rise;
        if (south) body.position.set(along,y,QUAY_SECTION.front-2.5-cross);
        else body.position.set(QUAY_SECTION.west+2.16+cross,y,along);
        const yaw = angle + (sign < 0 ? Math.PI : 0) + (south ? Math.PI/2 : 0);
        const beat = tau*(2.5+1.5*speed)*t + 1.3*lead + phase + .55*sin(.68*t+start);
        const roll = .25*sin(1.9*t-.9*lead+phase) - .26*sin(angle);
        body.rotation.set(-Math.atan2(climb,speed),yaw+.045*sin(beat),roll,'YXZ');
        body.scale.setScalar(scale);
        body.updateMatrix();
        mesh.setMatrixAt(i,body.matrix);
        mesh.setColorAt(i,tint.setScalar(.87+.48*(roll+.35)**2));
        weights[0] = cos(beat);
        weights[1] = sin(beat);
        mesh.setMorphAt(i++,stroke);
      }
    }
    mesh.instanceMatrix.needsUpdate = mesh.instanceColor.needsUpdate = true;
    mesh.morphTexture.needsUpdate = true;
    mesh.computeBoundingSphere();
  }
  update(0);
  mesh.instanceColor.setUsage(T.DynamicDrawUsage);
  return {root,update,mesh};
}
