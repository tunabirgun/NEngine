import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { createAtelier, THREE as T } from '../src/core/index.js';
import { createFigure, RIG } from '../src/characters/figures.js';
import { planFerryPassage } from '../src/characters/ferry_passage.js';
import { createIstanbulFerry } from '../src/library/istanbul_ferries.js';
import { createDoubleEndedFerry } from '../src/library/double_ended_ferry.js';
import { createFerryPier } from '../src/library/ferry_pier.js';

const near = (x, y, epsilon = 1e-6) => assert.ok(Math.abs(x - y) < epsilon, x + ' differs from ' + y);
const world = node => node.getWorldPosition(new T.Vector3());
const fps = 24, depart = 1, arrive = 8;

// Cast from the solved shoe across its contact patches. The strips on
// the ramp can pass between outsole vertices, so test the faces too.
function treadGap(leg, support) {
  support.updateWorldMatrix(true, true);
  const down = new T.Vector3(0, -1, 0).transformDirection(support.matrixWorld);
  const ray = new T.Raycaster(new T.Vector3(), down, 0, 0.1);
  let gap = Infinity;
  for (const x of [-0.028, 0, 0.028]) for (let i = -24; i <= 92; i++) {
    const z = i * 0.002;
    const rise = z > 0 && z < 0.068 ? 0.006 : 0.005 * Math.max(0, (z - 0.166) / 0.02) ** 2;
    const sole = z <= RIG.ball ? leg.end.localToWorld(new T.Vector3(x, rise - RIG.ankleY, z)) :
      leg.toePivot.localToWorld(new T.Vector3(x, rise, z - RIG.ball));
    ray.ray.origin.copy(sole).addScaledVector(down, -0.05);
    const hit = ray.intersectObject(support, true)[0];
    if (hit) gap = Math.min(gap, hit.distance - 0.05);
  }
  return gap;
}

function crossing(K, variant, side, height, usePier) {
  const stage = K.group(), berth = K.group(stage, 3, 0.7, -5);
  stage.position.set(-7, 1, 4);
  stage.rotation.y = 0.56;
  berth.rotation.y = -0.87;
  const end = variant === 'kucuksu';
  const ferry = end ? createDoubleEndedFerry(K, berth) : createIstanbulFerry(K, berth, { variant });
  const { anchors, api, info } = ferry.userData;
  const landing = end ? anchors[side] : anchors[side + 'Landing'];
  const pier = usePier ? createFerryPier(K, berth, { deckY: variant === 'denizTaksi' ? 0.8 : 1.31 }) : null;
  const quay = pier?.userData.anchors;
  const deckY = info.deckHeight, shoreY = pier?.userData.info.deckY ?? deckY;
  const span = pier ? 2.1 : end ? Math.abs(anchors[side + 'RampTip'].position.z) : 0;
  ferry.rotation.y = { starboard: Math.PI / 2, port: -Math.PI / 2, bow: Math.PI, stern: 0 }[side];
  ferry.position.set(0, deckY, span).sub(landing.position.clone().applyQuaternion(ferry.quaternion));
  const open = f => end ? api.setRamp(f, side) : api.setGate(f, side);
  open(1);
  const person = createFigure(K, stage, { height, hands: 'articulated' });
  const soles = person.legs.map(leg => {
    const parts = [];
    leg.end.traverse(o => { if (o.isMesh && /Sole$/.test(o.name)) parts.push(o); });
    assert.equal(parts.length, 2);
    return parts;
  });
  stage.updateMatrixWorld(true);
  const inverse = berth.matrixWorld.clone().invert();
  const options = { pier, side, depart, arrive, fps };
  const make = extra => planFerryPassage(person, ferry, { ...options, ...extra });
  assert.throws(() => make({ direction: 'fly' }), RangeError);
  assert.throws(() => make({ side: end ? 'port' : 'bow' }), RangeError);
  assert.throws(() => make({ inset: 8 }), RangeError);
  assert.throws(() => make({ arrive: depart + 0.2 }), RangeError);
  assert.throws(() => make({ fps: NaN }), RangeError);
  if (pier) {
    ferry.position.x += 0.5;
    assert.throws(() => make(), /Align/);
    ferry.position.x -= 0.5;
  }

  for (const direction of ['board', 'disembark']) {
    ferry.position.y = 0;
    const p = make({ direction }), board = direction === 'board';
    const inset = variant === 'denizTaksi' ? 1.1 : 2.2;
    near(p.distance, 2.2 + span + inset);
    assert.throws(() => p.apply(Infinity), RangeError);
    open(0);
    assert.throws(() => p.apply(4), /ramp|gate/);
    open(1);
    if (pier) {
      pier.userData.api.setGate(0);
      assert.throws(() => p.apply(4), /gate/);
      pier.userData.api.setGate(1);
    }
    p.apply(0);
    stage.updateMatrixWorld(true);
    // The open leaves, rails and saloon doors must leave the full body a clear lane.
    for (const x of [-0.28, 0, 0.28]) for (const y of [0.46, 0.98, 1.55]) {
      const ray = new T.Raycaster(berth.localToWorld(K.V(x, deckY + y, -2.2)),
        K.V(0, 0, 1).transformDirection(berth.matrixWorld), 0, p.distance);
      assert.equal(ray.intersectObject(ferry, true).length, 0, variant + ' blocked passage');
    }
    const saved = new Map(), contacts = new Set(), held = [null, null];
    const point = K.V(), local = new T.Matrix4(), start = board ? -2.2 : span + inset;
    const goal = board ? span + inset : -2.2;
    let last, swings = 0, maxLift = 0, treads = 0;
    function sample(j, audit) {
      const t = j / fps;
      ferry.position.y = 0.042 * Math.sin(1.5 * t);
      const pose = p.apply(t);
      // Raycasting reads each baked mesh's world matrix directly.
      ferry.updateWorldMatrix(true, true);
      if (pier) {
        near(world(quay.gangwayTip).distanceTo(world(landing)), 0);
        near(world(quay.gangwayHinge).distanceTo(world(quay.deck)), 0);
      }
      const r = world(person.root).applyMatrix4(inverse);
      const state = [person.root, person.head, ...person.legs.map(l => l.end),
        ...person.arms.map(a => a.end)].map(o => o.matrixWorld.toArray());
      if (!audit) return state;
      if (last) {
        assert.ok(last.r.distanceTo(r) * fps < 2.25, 'root jump');
        for (const [i, f] of pose.feet.entries()) {
          const old = last.pose.feet[i];
          assert.ok(K.V(...f.anklePos).distanceTo(K.V(...old.anklePos)) * fps < 7.5, 'ankle jump');
          assert.ok(K.V(...f.pos).distanceTo(K.V(...old.pos)) * fps < 8, 'sole jump');
          if (old.planted && !f.planted) swings++;
        }
      }
      last = { r, pose };
      near(r.x, 0);
      const heading = K.V(0, 0, 1).transformDirection(person.root.matrixWorld).transformDirection(inverse);
      near(heading.z, board ? 1 : -1);
      assert.ok(pose.feet.some(f => f.planted), 'both feet airborne');
      if (t <= depart || t >= arrive) {
        near(r.z, t <= depart ? start : goal, 0.002);
        assert.ok(pose.feet.every(f => f.planted));
      }
      const y = deckY + ferry.position.y;
      const grade = pier ? (y - shoreY) / span : 0;
      for (const [i, f] of pose.feet.entries()) {
        assert.ok(person.state.feet[i].residual < 0.001, 'unreachable ankle');
        // Check the solved shoe vertices independently of the requested ankle.
        let bottom = Infinity;
        for (const mesh of soles[i]) {
          local.multiplyMatrices(inverse, mesh.matrixWorld);
          const pos = mesh.geometry.attributes.position;
          for (let k = 0; k < pos.count; k++) {
            point.fromBufferAttribute(pos, k).applyMatrix4(local);
            const floor = point.z < 0 ? shoreY : point.z >= span ? y :
              end ? y + 0.012 : shoreY + grade * point.z;
            bottom = Math.min(bottom, point.y - floor);
          }
        }
        assert.ok(bottom > -0.005, [variant, direction, j, i, bottom].join(' '));
        if (!f.planted) { held[i] = null; maxLift = Math.max(maxLift, bottom); continue; }
        const leg = person.legs[i];
        const rocker = f.rocker === 1 ? 'heel' : f.rocker === 4 ? 'toe' : 'ball';
        const contact = rocker === 'toe' ? leg.toePivot.localToWorld(K.V(0, 0, 0.073)) :
          leg.end.localToWorld(K.V(0, -RIG.ankleY, rocker === 'heel' ? -RIG.heel : RIG.ball));
        const z = contact.clone().applyMatrix4(inverse).z;
        const area = z < 0 ? 'shore' : z < span ? 'crossing' : 'deck';
        contacts.add(area);
        const support = area === 'shore' ? berth : area === 'deck' ? ferry :
          end ? anchors[side + 'Ramp'] : quay.gangwayHinge;
        const at = support.worldToLocal(contact.clone());
        if (pier && area === 'crossing') at.z *= span / quay.gangwayTip.position.z;
        const was = held[i];
        if (was && was.rocker === rocker && was.area === area) {
          assert.ok(Math.hypot(at.x - was.at.x, at.z - was.at.z) < 0.003, 'planted shoe slid');
        } else held[i] = { at, rocker, area };
        // A flat sole can bridge grip strips. Check its actual deck or
        // crossing mesh, including the taxi's camber and Küçüksu's ribs.
        if (area === 'shore') assert.ok(bottom < 0.005);
        else if (rocker === 'ball' && Math.abs(f.pitch + Math.atan(grade) * (board ? 1 : -1)) < 0.32) {
          if (area === 'crossing') {
            assert.ok(bottom < (end ? 0.016 : 0.012));
            if (f.rocker === 2 && !held[i].tested) {
              near(treadGap(leg, support), 0, 0.005);
              held[i].tested = true;
              treads++;
            }
          } else {
            const pos = point.copy(contact).applyMatrix4(inverse);
            const ray = new T.Raycaster(berth.localToWorld(K.V(pos.x, y + 0.1, pos.z)), K.V(0, -1, 0), 0, 0.2);
            const hit = ray.intersectObject(ferry, true)[0];
            assert.ok(hit);
            near(bottom, 0.1 - hit.distance, 0.006);
          }
        }
      }
      return state;
    }
    for (let j = 0; j <= 9 * fps; j++) saved.set(j, sample(j, true));
    assert.deepEqual(contacts, new Set(span ? ['shore', 'crossing', 'deck'] : ['shore', 'deck']));
    if (span) assert.ok(treads >= 2);
    assert.ok(swings >= 5 && maxLift > 0.025, 'expected alternating steps with toe clearance');
    assert.notDeepEqual(saved.get(0)[1], saved.get(12)[1], 'waiting pose frozen');
    ferry.add(person.root);
    for (const j of [160, 23, 106, 0, 216, 83, 106]) assert.deepEqual(sample(j, false), saved.get(j));
    assert.equal(person.root.parent, stage);
    // Once clear, the gate can close and the vessel can get under way.
    open(0);
    const t = board ? arrive + 1 : depart - 1;
    p.apply(t);
    const localFoot = ferry.worldToLocal(world(person.legs[0].end));
    ferry.position.z += 12;
    ferry.rotation.y += 0.4;
    ferry.rotation.z = 0.012;
    p.apply(t);
    near(ferry.worldToLocal(world(person.legs[0].end)).distanceTo(localFoot), 0, 0.0001);
    ferry.position.z -= 12;
    ferry.rotation.y -= 0.4;
    ferry.rotation.z = 0;
    open(1);
  }
}

export function runFerryPassageTests() {
  const K = createAtelier();
  crossing(K, 'pasabahce', 'starboard', 1.72, true);
  crossing(K, 'barisManco', 'port', 1.81, true);
  crossing(K, 'denizTaksi', 'port', 1.64, true);
  crossing(K, 'denizTaksi', 'starboard', 1.68, false);
  crossing(K, 'kucuksu', 'bow', 1.72, false);
  crossing(K, 'kucuksu', 'stern', 1.88, false);
  console.log('pass  ferry boarding and disembarking, moving supports and random seeks');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) runFerryPassageTests();
