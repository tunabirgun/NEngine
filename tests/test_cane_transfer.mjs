/** The crook, ferrule and moving shaft all need clearance during the handoff. */
import assert from 'node:assert/strict';
import { ACTIVITIES, FIGURE_PROFILES, FPS, STANDARD_FIGURES } from './scenes/body_activity_scenes.js';
import { auditBodies } from '../src/validation/body_gate.js';
import { auditMotionEnvelope } from '../src/validation/index.js';
import { planTuckStick } from '../src/characters/stick_handling.js';

const tuck = ACTIVITIES.find(entry => entry.id === 'tuck_stick');

function verify(scene, plan, label) {
  const [figure] = scene.figures;
  const handoff = plan.events.find(e => e.type === 'transfer');
  assert.ok(handoff?.duration > 0 && handoff.support !== handoff.from);
  const { t, duration } = handoff;
  const { stick, hold, support, grip } = plan.info;
  // Both hands must agree on the position of the cane as the load changes sides.
  for (const [time, contacts] of [[0, [hold]], [t, [hold, support]], [t + duration / 2, [support]],
    [t + duration, [support, grip]], [plan.duration, [grip]]]) {
    plan.apply(time);
    for (const contact of contacts) {
      const anchor = stick.localToWorld(contact.at.clone());
      const grasp = figure.state.hands[contact.hand].grasp;
      assert.ok(grasp.distanceTo(anchor) < 0.001, label + ' lost the grip at ' + time);
      assert.ok(contact.fit.gaps.every(g => Math.abs(g) < 0.001), label + ' incomplete digit fit');
    }
  }

  const end = Math.ceil(plan.duration * FPS);
  const frames = Array.from({ length: end + 1 }, (_, i) => i);
  frames.push(t * FPS, (t + duration) * FPS);
  const evalFrame = f => plan.apply(f / FPS);
  const report = auditBodies({ ...scene, evalFrame, frames, fps: FPS, stage: 'exact', things: true });
  assert.ok(report.checked.frames >= end + 1 && report.checked.things > 0);
  assert.equal(report.checked.gapsSkipped, 0);
  assert.ok(report.checked.betweenFrames > 0);
  assert.deepEqual(report.violations, [], label + ' overlap');
  const motion = auditMotionEnvelope(figure, evalFrame, 0, end + 1, { fps: FPS, tier: 'everyday' });
  assert.deepEqual(motion.violations, [], label + ' motion');
}

for (const [profile, options] of Object.entries(FIGURE_PROFILES)) {
  for (const spec of STANDARD_FIGURES) {
    const scene = tuck.build(spec, options);
    verify(scene, scene.plan, profile + '/' + spec.key + '/right');
    const left = planTuckStick(scene.figures[0], scene.plan.base, { hand: 1, stick: scene.plan.info.stick, stay: 1.5 });
    verify(scene, left, profile + '/' + spec.key + '/left');
  }
}
console.log('PASS full cane pickup, transfer and tuck on either side across six profiles');
