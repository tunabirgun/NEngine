/** Yellow-legged gulls. Local +Z points through the bill, +X along the wing. */
import * as T from '../src/core/three.js';
import { cos, sin, tau, ease, held, lerp } from '../src/core/math.js';

const white = 0xfffdf4, pearl = 0xc5d0d8, slate = 0x95a5b5, ink = 0x202734;

// Closed elliptical sections. Each row gives distance along the axis,
// centre height, horizontal offset, half-width, half-depth and dorsal colour.
function plumage(K, rows, side = 0) {
  const xyz = [], rgb = [], indices = [], n = 12;
  const colour = new T.Color();
  for (const [d, y, offset, w, h, tint = white] of rows) {
    const start = xyz.length / 3;
    for (let j = 0; j < n; j++) {
      const c = cos(tau*j/n), s = sin(tau*j/n);
      const u = offset + w*c, v = y + h*s;
      if (side) xyz.push(side*d, v, u);
      else xyz.push(u, v, d);
      colour.set(side && tint !== ink && (s < 0 || c < -.8) ? white : tint);
      rgb.push(colour.r, colour.g, colour.b);
      if (start) {
        const a = start+j, b = start+(j+1)%n;
        indices.push(a-n, b-n, a, b-n, b, a);
      }
    }
  }
  const end = xyz.length/3-n;
  for (let i = 1; i < n-1; i++) indices.push(0,i+1,i, end,end+i,end+i+1);
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(xyz, 3));
  geo.setAttribute('color', new T.Float32BufferAttribute(rgb, 3));
  geo.setIndex(indices);
  return K.ensureOutward(geo);
}

function body(K) {
  // From the fanned tail through the breast to the lifted crown.
  const parts = [plumage(K, [
    [-.32,.035,0,.083,.004], [-.29,.034,0,.092,.009], [-.18,.016,0,.057,.028],
    [-.09,.005,0,.083,.068], [.04,0,0,.092,.092], [.112,.012,0,.078,.085],
    [.161,.054,0,.055,.069], [.19,.081,0,.054,.055], [.226,.082,0,.046,.046],
    [.25,.078,0,.027,.024], [.255,.076,0,.01,.009],
  ]), plumage(K, [
    [.234,.076,0,.019,.015,0xffc335], [.284,.073,0,.012,.013,0xffb22a],
    [.301,.068,0,.008,.009,0xe88021], [.312,.062,0,.002,.003,0xeb9920],
  ])];
  for (const s of [-1,1]) parts.push(plumage(K, [
    [.208,.092,s*.049,.002,.002,ink], [.214,.092,s*.049,.006,.006,ink],
    [.22,.092,s*.049,.002,.002,ink],
  ]));
  const geo = T.mergeGeometries(parts, false);
  let start = 0;
  geo.userData.nxShells = parts.map(({index:{count}}) => {
    const shell = { start, count, solid:true };
    start += count;
    return shell;
  });
  return geo;
}

// Bank into the turn according to the signed lateral acceleration.
function orbit(bird, x, z, rx, rz, a, rate, height, climb) {
  const dx = -rx*sin(a)*rate, dz = rz*cos(a)*rate;
  const speed = Math.hypot(dx,dz);
  bird.position.set(x + rx*cos(a), height, z + rz*sin(a));
  bird.rotation.set(-Math.atan2(climb,speed), Math.atan2(dx,dz),
    Math.atan2(rx*rz*rate**3,9.81*speed), 'YXZ');
}

const drifters = [
  // centre XZ, heading and drift phase
  [-39.4,14,.6,8.1], [-36.3,43,-.9,10.8], [-39.7,56,2.3,13.5],
];

// Uniform cubic B-spline control points in metres, east, up and seaward.
// Cruise low past the bows, then climb above both masts for the return.
const flight = [
  [-48,16,50],[-50,12,68],[-36,10,79],[-15,11,78],
  [3,12,74],[21,10,79],[40,11,79],[56,16,65],
  [41,21,50],[25,22,35],[11,23,32],
  [-9,29,34],[-31,28,31],[-46,20,34],
];
const followers = [
  // lead time, lateral and vertical offset, individual phase
  [1.33,-.7,.5,2.7],[.81,3.5,-1.5,4.1],[.55,-4,2.5,1.6],
  [.21,.2,4.7,3.21],[.03,5.7,2.8,1.9],[-.14,-2.9,-1.8,5.8],
  [-.64,.6,-2.5,5.4],[-.91,4.8,1.8,2.15],[-1.33,-3.4,1.4,3.8],
];

const interval = 2.4;
function course([lead,side,lift,phase]) {
  // Vary the offsets along and across the route on each of the two passes.
  const path = [];
  const n = flight.length;
  for (let j = 0; j < 2*n; j++) {
    const [x,y,z] = flight[j%n];
    const [x0,,z0] = flight[(j+n-1)%n], [x1,,z1] = flight[(j+1)%n];
    const dx = x1-x0, dz = z1-z0, length = Math.hypot(dx,dz);
    const shift = side + 2.2*sin(1.36*j+phase);
    const forward = 2.6*cos(.83*j+phase);
    path.push(new T.Vector3(x+(shift*dz+forward*dx)/length,
      y+lift+1.9*sin(1.19*j+phase),z+(forward*dz-shift*dx)/length));
  }
  return {path,lead,phase};
}

// Derivatives of the same spline steer the bill and bank the wings.
function fly(bird,{path,lead},t,v,a) {
  const u = (t+lead)/interval + path.length;
  const i = Math.floor(u), s = u-i, q = 1-s;
  const p0 = path[(i-1)%path.length], p1 = path[i%path.length];
  const p2 = path[(i+1)%path.length], p3 = path[(i+2)%path.length];
  bird.position.copy(p0).multiplyScalar(q**3).addScaledVector(p1,4-6*s*s+3*s**3)
    .addScaledVector(p2,4-6*q*q+3*q**3).addScaledVector(p3,s**3).multiplyScalar(1/6);
  v.copy(p0).multiplyScalar(-q*q).addScaledVector(p1,3*s*s-4*s)
    .addScaledVector(p2,4*q-3*q*q).addScaledVector(p3,s*s).multiplyScalar(.5/interval);
  a.copy(p0).multiplyScalar(q).addScaledVector(p1,3*s-2)
    .addScaledVector(p2,3*q-2).addScaledVector(p3,s).multiplyScalar(1/interval**2);
  const speed = Math.hypot(v.x,v.z);
  bird.rotation.set(-Math.atan2(v.y,speed),Math.atan2(v.x,v.z),
    Math.atan2(v.x*a.z-v.z*a.x,9.81*speed),'YXZ');
}

export function quayGulls(K, root, sea) {
  const flock = K.dynamic(root, 'Quay gulls');
  const feathers = K.mat('#ffffff', .74, 0, { vertexColors:true });
  const courses = followers.map(course);
  const velocity = new T.Vector3(), acceleration = new T.Vector3();
  const count = courses.length + drifters.length + 2;
  function batch(name, geo) {
    const mesh = new T.InstancedMesh(geo, feathers, count);
    mesh.name = name;
    mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
    mesh.userData.nxNoBake = true;
    flock.add(mesh);
    return mesh;
  }
  const bodies = batch('Gull bodies', body(K));
  const wings = [-1,1].map(s => ({
    s,
    arm:batch('Gull secondaries ' + s, plumage(K, [
      [-.025,0,0,.062,.016,pearl], [.059,.01,-.012,.1,.03,slate],
      [.185,.012,-.006,.102,.022,pearl], [.284,.001,.017,.082,.017,pearl],
      [.313,-.005,.023,.061,.011,pearl],
    ],s)),
    hand:batch('Gull primaries ' + s, plumage(K, [
      [-.019,0,.02,.069,.014,pearl], [.047,.005,.019,.082,.016,pearl],
      [.161,.007,-.008,.068,.013,slate], [.235,.003,-.048,.054,.008,ink],
      [.32,-.01,-.114,.029,.006,ink], [.35,-.013,-.139,.016,.004,white],
      [.383,-.018,-.174,.003,.002,ink],
    ],s)),
  }));

  // Reuse one detached, jointed skeleton for every instance.
  const bird = K.group(), shoulder = K.group(bird), wrist = K.group(shoulder);
  function pose(i, t, spread, power, flare = 0) {
    const phase = tau*(3.24+.26*cos(1.71*i))*t + i*2.39 + .38*sin(1.1*t+i);
    const stroke = power*sin(phase);
    const recovery = power*ease(-.34,.84,cos(phase));
    const fold = 1-spread;
    bird.scale.setScalar(.94+.058*cos(i*2.3));
    bird.position.y += .011*stroke;
    bird.updateWorldMatrix(false,false);
    bodies.setMatrixAt(i,bird.matrixWorld);
    for (const {s,arm,hand} of wings) {
      shoulder.position.set(s*(.047+.006*fold),.042+.023*fold,.041);
      shoulder.scale.set(1-.47*fold,1,1-.53*fold);
      shoulder.rotation.set(-.06,s*1.52*fold,s*(.16*spread+.61*stroke+.38*flare),'YZX');
      wrist.position.set(s*.293,0,0);
      wrist.rotation.set(.15*power*cos(phase),s*(.29*recovery-.11*fold),
        s*(-.29*spread+.34*power*sin(phase-.8)),'YZX');
      shoulder.updateMatrixWorld();
      arm.setMatrixAt(i,shoulder.matrixWorld);
      hand.setMatrixAt(i,wrist.matrixWorld);
    }
  }

  // Follow a water parcel, including its horizontal excursion and local slope.
  const wave = {}, { particleAt } = sea.userData.api;
  function afloat(x, z, yaw, t, air = 0) {
    const p = sea.position;
    particleAt(x-p.x,z-p.z,t,wave);
    const [u,v,w] = wave.position, [dx,dz] = wave.slope;
    const pitch = -Math.atan(dx*sin(yaw)+dz*cos(yaw));
    const roll = Math.atan(dx*cos(yaw)-dz*sin(yaw));
    bird.position.set(lerp(p.x+u,x,air),lerp(p.y+v+.046,bird.position.y,air),lerp(p.z+w,z,air));
    bird.rotation.set(lerp(pitch,bird.rotation.x,air),yaw,lerp(roll,bird.rotation.z,air),'YXZ');
  }

  // Integrate a two-second acceleration ramp so the departure and return
  // meet the drift at zero relative speed after three complete circuits.
  const depart = 13, land = 55, run = land-depart-2;
  const ramp = u => u < 0 ? 0 : u < 2 ? u*u/4 : u-1;
  function update(t) {
    let i = 0;
    // The cat on the coping follows this western orbit.
    const track = .55*t+2.1, lift = .79*track+2.1;
    orbit(bird,-43.5,35,9.2,19,track,.55,10.8+2.1*sin(lift),2.1*.79*.55*cos(lift));
    pose(i++,t,1,ease(.08,.84,sin(1.13*t+2.1)+.26*cos(lift)));
    for (const [x,z,yaw,phase] of drifters) {
      const a = t*.093 + phase;
      afloat(x+.87*cos(a),z+1.61*sin(a),yaw+.44*sin(.31*t+i),t);
      pose(i++,t,0,0);
    }
    const air = held(depart,land,3,t), spread = held(depart-.9,land+.9,.9,t);
    const rate = 3*tau/run, a = rate*(ramp(t-depart)-ramp(t-depart-run));
    orbit(bird,-43.7+.46*sin(.16*t),29+.74*cos(.18*t),7.7,18,a,rate,
      4.34+.7*sin(a),.7*rate*cos(a));
    if (air < 1) afloat(bird.position.x,bird.position.z,bird.rotation.y,t,air);
    const beat = Math.max(1-held(depart+3,land-3,2,t),ease(.1,.89,cos(1.42*t)));
    // Lift the tips clear of the chop before the first full downstroke.
    pose(i++,t,spread,beat*ease(.015,.14,air),spread*(1-ease(0,.24,air)));
    for (const route of courses) {
      fly(bird,route,t,velocity,acceleration);
      // Short bursts interrupt the glide more often on a climb.
      const pulse = sin((1.47+.21*cos(i))*t + 2.3*route.phase + .52*sin(.87*t+i));
      pose(i++,t,1,ease(.24,.82,pulse+.19*velocity.y));
    }
    for (const mesh of flock.children) {
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingSphere();
    }
  }
  update(0);
  return update;
}
