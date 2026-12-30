import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { createAtelier, THREE as T } from '../src/core/index.js';
import { createFigure, RIG } from '../src/characters/figures.js';
import { planFerrySeat } from '../src/characters/ferry_seating.js';
import { planVoyage } from '../src/kinematics/voyage.js';
import { createIstanbulFerry } from '../src/library/istanbul_ferries.js';
import { createDoubleEndedFerry } from '../src/library/double_ended_ferry.js';

function near(a, b, tolerance = 1e-6) {
  assert.ok(Math.abs(a - b) < tolerance, `${a} differs from ${b} by more than ${tolerance}`);
}

function checkBenches(ferry, figure) {
  const seats = ferry.userData.anchors.seats;
  const original = figure.root.parent;
  assert.ok(seats.length > 0);
  for (const [seat, anchor] of seats.entries()) {
    const plan = planFerrySeat(figure, ferry, { seat });
    assert.equal(plan.anchor, anchor);
    const p = plan.pose(3);
    const forward = new T.Vector3(0, 0, 1).applyQuaternion(anchor.quaternion);
    near(Math.sin(p.root.yaw), forward.x);
    near(Math.cos(p.root.yaw), forward.z);
    near(p.root.x, anchor.position.x);
    near(p.root.z, anchor.position.z);
    near(p.hips.dx, 0);
    near(p.hips.dz, 0);
    near(p.root.y + p.hips.dy, anchor.position.y + .102 * figure.scale, .002);
    for (const foot of p.feet) {
      const at = new T.Vector3(...foot.pos).sub(anchor.position);
      assert.ok(foot.planted && at.dot(forward) > .3 && at.y < -.43 && at.y > -.48);
    }
  }
  assert.equal(figure.root.parent, original);
}

// Probe from the solved joints and cloth vertices, independently of the planner's targets.
function checkContact(figure, ferry, anchor, riding) {
  ferry.updateWorldMatrix(true, true);
  const down = new T.Vector3(0, -1, 0).transformDirection(ferry.matrixWorld);
  const gap = world => {
    const ray = new T.Raycaster(world.addScaledVector(down, -.03), down, 0, .06);
    const hit = ray.intersectObjects(ferry.children, false)[0];
    assert.ok(hit, 'No surface under contact point');
    return hit.distance - .03;
  };
  for (const [i, leg] of figure.legs.entries()) {
    assert.ok(figure.state.feet[i].planted && figure.state.feet[i].residual < .0001);
    for (const z of [-RIG.heel, RIG.ball])
      near(gap(leg.end.localToWorld(new T.Vector3(0, -RIG.ankleY, z))), 0, .0005);
  }
  if (!riding) return;
  const local = node => anchor.worldToLocal(node.getWorldPosition(new T.Vector3()));
  const hip = local(figure.hips);
  near(hip.x, 0);
  near(hip.z, 0);
  const board = -gap(anchor.localToWorld(new T.Vector3(0, 0, .055)));
  near(hip.y - .102 * figure.scale, board, .0013);
  for (const leg of figure.legs) {
    const knee = local(leg.joint);
    assert.ok(knee.z > .33 && Math.abs(knee.y - hip.y) < .13, 'Expected a forward, seated thigh');
  }
  const trousers = figure.garments.parts.filter(o => o.name.endsWith('.trouser'));
  assert.equal(trousers.length, 2);
  for (const mesh of trousers) {
    const m = anchor.matrixWorld.clone().invert().multiply(mesh.matrixWorld);
    const v = new T.Vector3(), positions = mesh.geometry.attributes.position;
    let low = Infinity;
    for (let i = 0; i < positions.count; i++) {
      v.fromBufferAttribute(positions, i).applyMatrix4(m);
      if (Math.abs(v.z) < .21) low = Math.min(low, v.y);
    }
    assert.ok(low > board - .0001 && low < board + .004, 'Trouser contact with the slats');
  }
}

function checkRide(K, stage, ferry, index, height) {
  const figure = createFigure(K, stage, { height, hands: 'articulated', upperBody: 'articulated',
    armPosture: 'relaxed', proportions: 'natural', garments: 'continuous' });
  const voyage = planVoyage(ferry, { curvature: .004, segments: [{ duration: 10, fromSpeed: 4 }],
    sea: { heightAt: (x, z, t) => .12 * Math.sin(.18 * x + .055 * z - 1.5 * t) } });
  voyage.apply(1);
  const seat = ferry.userData.anchors.seats[index];
  const plan = planFerrySeat(figure, ferry, { seat, sitAt: .5, sitDuration: 1.5, riseAt: 7, riseDuration: 2 });
  assert.equal(plan.seatIndex, index);
  assert.equal(plan.seatedAt, 2);
  assert.equal(plan.end, 9);
  assert.deepEqual(plan.pose(-2), plan.pose(.5));
  assert.deepEqual(plan.pose(12), plan.pose(9));
  assert.throws(() => plan.apply(NaN), RangeError);
  assert.equal(figure.root.parent, stage);
  const start = plan.pose(.5), rest = plan.pose(2);
  assert.ok(start.hips.dy - rest.hips.dy > .25);
  assert.ok(plan.pose(1.4).spine.pitch > .45);
  assert.ok(plan.pose(7.6).spine.pitch > .45);
  near(plan.pose(7.6).hips.dy, rest.hips.dy);
  assert.notEqual(plan.pose(3).chestLift, plan.pose(5).chestLift);
  assert.notEqual(plan.pose(3).head.yaw, plan.pose(5).head.yaw);
  for (let i = 0; i <= 180; i++) {
    const t = i / 20, p = plan.pose(t);
    assert.deepEqual(p.feet.map(f => f.pos), start.feet.map(f => f.pos));
    assert.ok(p.hips.dy >= rest.hips.dy - 1e-8);
    if (t >= 2 && t <= 7) {
      near(p.hips.dy, rest.hips.dy);
      near(p.hips.dz, 0);
      assert.ok(Math.abs(p.head.yaw) < .3 && Math.abs(p.spine.pitch) < .13);
      assert.deepEqual(p.hands.map(h => h.pos), rest.hands.map(h => h.pos));
    }
  }
  function sample(t) {
    voyage.apply(t);
    const p = plan.apply(t);
    assert.equal(figure.root.parent, ferry);
    assert.deepEqual(p, plan.pose(t));
    assert.ok(figure.state.hands.every(h => h.residual < .001));
    checkContact(figure, ferry, seat, t >= 2 && t <= 7);
    if (t <= .5 || t >= 9) {
      const h = figure.stagePoint(figure.hips);
      near(h.x, plan.standPoint[0]);
      near(h.y, plan.standPoint[1] + figure.dims.hipRest);
      near(h.z, plan.standPoint[2]);
    }
    return [figure.hips, figure.head, ...figure.legs.map(l => l.end), ...figure.arms.map(a => a.end)]
      .map(o => o.matrixWorld.toArray());
  }
  const times = [0, .5, 1.25, 1.6, 2, 3, 5, 7, 7.6, 8.3, 9];
  const frames = times.map(sample);
  assert.notDeepEqual(frames[5][0], frames[6][0]);
  for (const i of [10, 2, 5, 0, 8, 3, 6, 1, 9, 4, 7]) assert.deepEqual(sample(times[i]), frames[i]);
}

export function runFerrySeatingTests() {
  const K = createAtelier('night_study'), stage = new T.Group();
  stage.position.set(5, .4, -2);
  stage.rotation.y = -.67;
  const figure = createFigure(K, stage, { garments: 'panels' });
  const classic = createIstanbulFerry(K, stage, { variant: 'pasabahce' });
  const modern = createIstanbulFerry(K, stage, { variant: 'barisManco' });
  const shuttle = createDoubleEndedFerry(K, stage);
  for (const ferry of [classic, modern, shuttle]) checkBenches(ferry, figure);
  checkRide(K, stage, classic, 1, 1.56);
  checkRide(K, stage, modern, 18, 1.72);
  checkRide(K, stage, shuttle, 41, 1.88);

  const seats = classic.userData.anchors.seats;
  const plan = options => planFerrySeat(figure, classic, options);
  for (const seat of [-1, seats.length, .5, NaN, '1', null, modern.userData.anchors.seats[0], classic.userData.anchors.deck])
    assert.throws(() => plan({ seat }), RangeError);
  for (const options of [{ sitAt: NaN }, { sitDuration: 0 }, { riseAt: 1 }, { riseAt: Infinity }, { riseDuration: -1 }])
    assert.throws(() => plan(options), RangeError);
  assert.throws(() => planFerrySeat(figure, createIstanbulFerry(K, stage, { variant: 'denizTaksi' })), TypeError);
  const small = createFigure(K, stage, { height: 1, garments: 'panels' });
  assert.throws(() => planFerrySeat(small, classic), /reach the deck/);
  const before = plan({ sitAt: -3, riseAt: 8 });
  assert.deepEqual(before.pose(before.end), before.pose(20));
  near(before.pose(0).hips.dz, 0);
  classic.scale.y = 1.1;
  assert.throws(() => plan(), RangeError);
  classic.scale.y = 1;
  const yaw = seats[0].rotation.y;
  seats[0].rotation.y += Math.PI;
  assert.throws(() => plan(), RangeError);
  assert.throws(() => before.apply(2), RangeError);
  seats[0].rotation.y = yaw;
  assert.equal(figure.root.parent, stage);
  console.log('pass  ferry bench contact, moving deck, sit, ride, rise and seek');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) runFerrySeatingTests();
