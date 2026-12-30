/** A hand can cross the entire chest between two of the activity suite's samples. */
import assert from 'node:assert/strict';
import { core, characters as C, library as L, validation as V } from 'nengine';
import { FIGURE_PROFILES, FPS, STANDARD_FIGURES } from './scenes/body_activity_scenes.js';

const K = core.createAtelier();
let frames = 0;
for (const hinge of ['left', 'right']) {
  for (const [profile, options] of Object.entries(FIGURE_PROFILES)) {
    for (const spec of STANDARD_FIGURES) {
      const label = [hinge, profile, spec.key].join(' ');
      const root = K.group();
      const figure = C.createFigure(K, root, { ...spec, ...options, name: 'Walker' });
      const door = L.createDoor(K, root, { variant: 'flush_lever', hinge, name: 'Door' });
      root.updateMatrixWorld(true);
      const plan = C.planDoorPassage(figure, door, { side: 'pull', after: 'leave' });
      const evalFrame = f => C.applyInteraction(figure, plan, f, FPS);
      const end = plan.frames(FPS) + 1;
      const { take, release, touch, hold, start } = plan.events;
      assert.ok(touch < release && release < take && take - release < 0.48 && take < hold, label);
      evalFrame((start + release) * FPS / 2);
      const pitch = (figure.pose.spine.pitch + figure.pose.hips.pitch) * 180 / Math.PI;
      assert.ok(pitch < 10, label + ' midpoint trunk pitch ' + pitch + '°');
      evalFrame((take - 0.3) * FPS);
      const saved = C.clonePoseFull(figure.pose);
      const elbows = figure.state.hands.map(h => h.elbow.toArray());
      assert.ok(saved.hands.some(h => h.elbowSpread > 0.5), label);
      figure.applyPose(saved);
      assert.deepEqual(figure.state.hands.map(h => h.elbow.toArray()), elbows, label);
      // Keep self contact independent of the intended hand contacts with the
      // lever and door. The interaction audit checks those and the leaf sweep.
      const report = V.auditBodies({ root, figures: [figure], evalFrame,
        fps: FPS, start: 0, end, stage: 'exact', things: false });
      assert.equal(report.checked.frames, end, label);
      assert.ok(report.ok, label + ' ' + report.violations[0]?.message);
      // Check the whole mitt against the hardware through approach, pull and release.
      if (profile === 'default') {
        const hardware = V.auditBodies({ root, figures: [figure], evalFrame, fps: FPS,
          start: Math.floor((touch - 0.3) * FPS), end: Math.ceil((release + 0.7) * FPS),
          stage: 'exact', things: true });
        assert.ok(hardware.ok, label + ' ' + hardware.violations[0]?.message);
      }
      const interaction = V.auditInteraction(figure, door, plan, { apply: evalFrame,
        contactPoint: C.contactPoint, fps: FPS });
      assert.ok(interaction.ok, label + ' ' + interaction.violations[0]?.message);
      const motion = V.auditMotionEnvelope(figure, evalFrame, 0, end - 1, { fps: FPS, tier: 'everyday' });
      assert.ok(motion.ok, label + ' ' + JSON.stringify(motion.violations[0]));
      frames += end;
    }
  }
}
console.log('Lever handoff, body clearance and arm motion passed across ' + frames + ' frames.');
