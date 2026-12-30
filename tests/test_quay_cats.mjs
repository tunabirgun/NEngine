import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { createAtelier } from '../src/core/index.js';
import { createQuayCats } from '../src/characters/quay_cats.js';
import { auditManifolds, auditTransforms, computeSceneSignature } from '../src/validation/physics_audit.js';

export function runQuayCatTests() {
  const K = createAtelier(), bank = K.group(null, 0, 1.45, 0);
  assert.throws(() => createQuayCats(K, bank, { fps: 0 }), RangeError);
  assert.equal(bank.children.length, 0);
  const { cats, update } = createQuayCats(K, bank);
  const [angora, van, british] = cats;
  assert.deepEqual(cats.map(c => c.variant), ['turkish_angora', 'turkish_van', 'british_shorthair']);
  assert.ok(angora.dims.tailLen > van.dims.tailLen && van.dims.tailLen > british.dims.tailLen);
  assert.ok(british.dims.chestW > van.dims.chestW && van.dims.chestW > angora.dims.chestW);
  assert.ok(cats.every(c => c.dims.headR < 0.055 && c.dims.shoulderH < 0.28));
  for (const part of ['skull', 'tailSeg0', 'tailSeg1', 'tailSeg2']) {
    const colors = van.root.getObjectByName(van.name + '.' + part).geometry.attributes.color;
    assert.ok(new Set(colors.array).size > 3);
  }
  const audit = auditManifolds(bank);
  assert.ok(audit.ok, JSON.stringify(audit));
  assert.ok(auditTransforms(bank).ok);
  assert.throws(() => update(NaN), RangeError);

  const previous = new Map(), box = new K.T.Box3();
  const posts = [-48, -43.2, -38.4, -33.6, -28.8].map(x =>
    new K.T.Vector3(x, bank.position.y + 0.293, -0.371));
  for (let frame = 0; frame <= 3600; frame++) {
    update(frame/60);
    for (const cat of cats) {
      const floor = cat === british ? 0 : 0.0875;
      assert.equal(cat.pose.root.y, floor);
      assert.ok(cat.state.feet.filter(f => f.planted).length >= 2);
      for (const f of cat.state.feet) {
        assert.ok(f.residual < 1e-5 && f.soleY >= floor - 1e-5);
        if (f.planted) {
          assert.ok(Math.abs(f.soleWorldY - floor - bank.position.y) < 1e-5);
          if (previous.get(f)) assert.ok(f.contact.distanceTo(previous.get(f)) < 1e-5);
          if (cat !== british) assert.ok(f.contact.z < -0.02 && f.contact.z > -0.82);
        }
        previous.set(f, f.planted ? f.contact.clone() : null);
      }
      for (const joint of [cat.root, cat.pelvis, cat.head, ...cat.tail]) {
        const pos = cat.stagePoint(joint);
        if (previous.has(joint)) assert.ok(pos.distanceTo(previous.get(joint)) < 0.02, joint.name);
        previous.set(joint, pos);
      }
      box.setFromObject(cat.root, true);
      assert.ok(Math.abs(box.min.y - bank.position.y - floor) < 1e-5, cat.name + ' at frame ' + frame);
      if (cat === british) {
        assert.ok(box.min.z > -17.3 && box.max.z < -15.8);
      } else {
        assert.ok(box.min.z > -0.842);
        for (const post of posts) assert.ok(box.distanceToPoint(post) > 0.137);
      }
    }
  }

  update(2);
  assert.ok(angora.state.headCenter.y < 0.28);
  update(5);
  assert.ok(angora.root.position.x < -46 && british.state.feet[2].soleY > 0.13);
  const gaze = van.head.rotation.y;
  update(15);
  assert.ok(van.head.rotation.y - gaze > 0.5);
  update(28);
  assert.ok(angora.root.position.x > -41 && angora.pose.body.dy < -0.13);
  assert.ok(british.state.feet[3].soleY > 0.13 && british.state.feet[2].planted);
  const nose = british.head.getObjectByName(british.name + '.nose');
  const pad = box.setFromObject(british.legs[3].pawMesh, true);
  assert.ok(pad.distanceToPoint(nose.getWorldPosition(new K.T.Vector3())) < 0.015);

  for (const t of [1.33, 8.123, 18.91, 29.7, 44.01, 58.5]) {
    update(t);
    const signature = computeSceneSignature(bank);
    update(0);
    update(59);
    update(t);
    assert.equal(computeSceneSignature(bank), signature);
  }
  console.log('pass  quay cats, 3 breeds, 3601 poses per cat, planted feet, clearance and seek parity');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) runQuayCatTests();
