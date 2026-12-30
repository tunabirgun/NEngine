/** Restaurant cats of the Karaköy shot. Pass a cat's name to check that one alone. */
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { createAtelier } from '../src/core/index.js';
import { createCat } from '../src/characters/pets.js';
import { restaurantCatMotions } from '../src/characters/quay_cats.js';
import { computeSceneSignature } from '../src/validation/physics_audit.js';

const seconds = 59;
const names = ['Tekir', 'Sarman', 'Kömür'];

function terrace() {
  const K = createAtelier(), bank = K.group(null, 0, 1.45, 0);
  const cats = ['tabby', 'ginger', 'tuxedo'].map((variant, i) => createCat(K, bank, { variant, name: names[i] }));
  return { K, bank, cats, motions: restaurantCatMotions(...cats, 60) };
}

/** Contacts and continuity. Returns where the tail tip was, seen from the cat. */
function contacts(cat, update) {
  const tail = [], strikes = [];
  let last = null;
  for (let step = 0; step <= seconds*60; step++) {
    const t = step/60;
    update(t);
    const feet = cat.state.feet, at = `${cat.name} at ${t.toFixed(2)} s`;
    assert.ok(feet.filter(f => f.planted).length >= 2, at);
    feet.forEach((f, i) => {
      assert.ok(f.residual < 1e-5, `overreach, ${at}`);
      assert.ok(f.soleY > -1e-6, `paw under the ground, ${at}`);
      if (!f.planted) return;
      assert.ok(f.soleY < 1e-6, `floating paw, ${at}`);
      if (last?.feet[i]) assert.ok(f.contact.distanceTo(last.feet[i]) < 1e-5, `sliding paw, ${at}`);
      else if (last) strikes.push({ t, i, x: f.contact.x, z: f.contact.z });
    });
    const joints = [cat.root, cat.pelvis, cat.head, ...cat.tail].map(j => cat.stagePoint(j));
    joints.forEach((p, i) => assert.ok(!last || p.distanceTo(last.joints[i]) < 0.02, `jump, ${at}`));
    last = { joints, feet: feet.map(f => f.planted && f.contact.clone()) };
    const tip = cat.tail[2].localToWorld(cat.head.position.clone().set(0, 0, -cat.dims.tailLen/3));
    tail.push(cat.root.worldToLocal(tip));
  }
  return { tail, strikes };
}

const travel = (tail, from, to) => {
  let sum = 0;
  for (let i = Math.round(from*60) + 1; i <= to*60; i++) sum += tail[i].distanceTo(tail[i - 1]);
  return sum/(to - from);
};
const restful = (tail, from, to) => {
  let still = 0;
  for (let i = Math.round(from*60) + 1; i <= to*60; i++) still += tail[i].distanceTo(tail[i - 1])*60 < 0.004;
  return still/((to - from)*60);
};

/** Signed gap between a forepaw and the drawn surface of the head. Negative is inside the fur. */
export function furGap(K, cat, update, foot) {
  const { index, attributes: { position } } = cat.root.getObjectByName(cat.name + '.mantle').geometry;
  const { Vector3, Triangle } = K.T, point = i => new Vector3().fromBufferAttribute(position, i);
  const around = (part, radius) => {
    const middle = cat.body.worldToLocal(part.getWorldPosition(new Vector3()));
    return new Set(Array.from({ length: position.count }, (_, i) => i).filter(i => point(i).distanceTo(middle) < radius));
  };
  // Seated with all paws down, the two parts are far from each other. The
  // muzzle reaches 1.45 head radii forward.
  update(0);
  const paw = around(cat.legs[foot].pawMesh, 0.8*cat.spec.pawLen), head = around(cat.head, 1.55*cat.spec.headR);
  assert.ok(paw.size > 60 && head.size > 200 && ![...paw].some(i => head.has(i)));
  const faces = [];
  for (let i = 0; i < index.count; i += 3) {
    const ids = [0, 1, 2].map(k => index.getX(i + k));
    if (ids.every(k => head.has(k))) faces.push(ids);
  }
  return () => {
    const skin = faces.map(ids => new Triangle(...ids.map(point))), near = new Vector3(), normal = new Vector3();
    return Math.min(...[...paw].map(i => {
      const p = point(i);
      let gap = Infinity, sign = 1;
      for (const face of skin) {
        const d = face.closestPointToPoint(p, near).distanceTo(p);
        if (d < gap) { gap = d; sign = p.sub(near).dot(face.getNormal(normal)) < 0 ? -1 : 1; p.add(near); }
      }
      return sign*gap;
    }));
  };
}

function washes(K, cat, update, side, licks, wipes) {
  const foot = side < 0 ? 2 : 3, gap = furGap(K, cat, update, foot);
  for (const t of [...licks, ...wipes]) {
    update(t);
    const at = `${cat.name} at ${t} s`;
    assert.ok(!cat.state.feet[foot].planted && cat.state.feet[5 - foot].planted, `wrong paw, ${at}`);
    const fur = gap();
    assert.ok(fur > -0.0055 && fur < 0.003, `paw ${(fur*1e3).toFixed(1)} mm from the fur, ${at}`);
    const x = side*cat.head.worldToLocal(cat.legs[foot].pawMesh.getWorldPosition(new K.T.Vector3())).x;
    assert.ok(wipes.includes(t) ? x > cat.spec.headR : x < 0.3*cat.spec.headR, `paw misses its place, ${at}`);
  }
}

const checks = {
  Tekir({ K, cats: [cat], motions: [update] }) {
    const { tail } = contacts(cat, update);
    assert.deepEqual([cat.root.position.x, cat.root.position.z], [-13.61, -13.638]);
    washes(K, cat, update, 1, [6.3, 7.4, 12.3], [8.6, 11.1, 13.7]);
    washes(K, cat, update, -1, [39, 43.7], [41.2, 45.3]);
    // Watching, the tail sweeps and rests. It is quieter during a wash.
    assert.ok(travel(tail, 18, 36) > 1.4*travel(tail, 6.2, 15.4));
    assert.ok(restful(tail, 0, 59) > 0.15 && restful(tail, 0, 59) < 0.9);
  },
  Sarman({ K, cats: [, cat], motions: [, update] }) {
    const { tail, strikes } = contacts(cat, update);
    const place = t => { update(t); return cat.root.position.toArray(); };
    const near = (a, b) => assert.ok(Math.hypot(a[0] - b[0], a[2] - b[1]) < 1e-6, String(a));
    for (const t of [0, 9, 18]) near(place(t), [-34.14, -12.39]);
    for (const t of [33.6, 35, 59]) near(place(t), [-28.05, -13.46]);
    assert.ok(Math.hypot(place(33)[0] + 28.05, place(33)[2] + 13.46) > 0.02);
    assert.ok(Math.abs(cat.root.rotation.y - Math.atan2(2.14, -0.24)) < 0.02);

    // Lateral sequence: each hind paw is followed by the forepaw of its own side.
    const steps = strikes.filter(s => s.t > 19.5 && s.t < 24.8);
    assert.ok(steps.length > 24);
    steps.slice(1).forEach((s, k) => assert.equal(s.i, { 0: 2, 2: 1, 1: 3, 3: 0 }[steps[k].i]));
    // A hind paw comes down just behind the print its forepaw has left.
    for (const s of steps.filter(s => s.i < 2 && s.t > 20.5)) {
      const prints = strikes.filter(q => q.i === s.i + 2 && q.t < s.t);
      assert.ok(Math.min(...prints.map(q => Math.hypot(q.x - s.x, q.z - s.z))) < 0.09);
    }
    // Heel off first, toes slightly raised for the landing.
    let peel = 0, land = 0;
    for (let t = 20; t < 24; t += 1/60) {
      update(t);
      for (const f of cat.state.feet) { peel = Math.max(peel, f.pitch); land = Math.min(land, f.pitch); }
    }
    assert.ok(peel > 0.2 && land < -0.05, `${peel} ${land}`);

    const nose = cat.head.getObjectByName('Sarman.nose');
    const height = t => { update(t); return cat.stagePoint(nose).y; };
    assert.ok(height(26.3) > 0.24);
    for (const t of [27.6, 28]) assert.ok(height(t) > 0.01 && height(t) < 0.04);
    assert.ok(cat.state.feet.every(f => f.planted));
    assert.ok(tail[31.5*60].y > 0.42 && tail[40*60].y < 0.12, 'tail up on the way to people, down when seated');
    washes(K, cat, update, 1, [45.2, 46.6, 51.4], [47.4, 49.84, 52.8]);
  },
  Kömür({ cats: [, , cat], motions: [, , update] }) {
    const { tail } = contacts(cat, update);
    update(12);
    const low = cat.state.headCenter.y;
    assert.ok(low < 0.085 && tail.every(p => p.y > -0.01 && p.y < 0.045), 'chin and tail rest on the ground');
    update(28.4);
    assert.ok(cat.state.headCenter.y > low + 0.02);
    assert.ok(travel(tail, 0, 59) > 0.0005 && restful(tail, 0, 59) > 0.6);
  },
};

export function runCatBehaviourTests(only = names) {
  const scene = terrace();
  assert.throws(() => restaurantCatMotions(...scene.cats, 0), RangeError);
  assert.equal(scene.motions.length, 3);
  for (const name of only) checks[name](scene);
  if (only.includes('Sarman')) {
    const cat = scene.cats[1], coat = cat.root.getObjectByName('Sarman.mantle');
    const ids = coat.userData.tailTip, point = new scene.K.T.Vector3();
    for (const fps of [24, 30, 60]) {
      const [, update] = restaurantCatMotions(...scene.cats, fps);
      const tip = t => {
        update(t);
        const centre = new scene.K.T.Vector3();
        for (const id of ids) centre.add(point.fromBufferAttribute(coat.geometry.attributes.position, id));
        return coat.localToWorld(centre.divideScalar(ids.length));
      };
      // Use the actual final ring, since the last bone pivot precedes the tip.
      for (const at of [18, 25.6, 28.6, 33.6]) {
        const seam = Math.round(fps*at)/fps;
        assert.ok(tip(seam-1e-6).distanceTo(tip(seam+1e-6)) < 1e-5,
          `tail tip discontinuity at ${at} s, ${fps} fps`);
      }
    }
  }
  const pose = t => scene.motions.forEach(update => update(t));
  for (const t of [7.3, 16.9, 22.41, 27.7, 31.03, 34.4, 47.4]) {
    pose(t);
    const signature = computeSceneSignature(scene.bank);
    pose(59);
    pose(3);
    pose(t);
    assert.equal(computeSceneSignature(scene.bank), signature, `seek to ${t} s`);
  }
  console.log(`pass  cat behaviour, ${only.join(', ')}: gait, contacts, washing, tails and seek parity`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCatBehaviourTests(process.argv[2] ? [process.argv[2].normalize('NFC')] : names);
}
