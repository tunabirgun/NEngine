/** Frame n shows GRASP n + 1. Each still uses the fitted solid in the right wrist's coordinates. */
import { core, characters as C } from '../src/index.js';
import { buildArticulatedHand } from '../src/characters/hand_mesh.js';

const { THREE: T, DEG } = core;

function specimen(K, root, material, object) {
  const { kind, center, radius, half, axis, size } = object;
  if (kind === 'sphere') return K.egg(root, material, ...center, radius, radius, radius, 64);
  if (kind === 'cylinder') {
    const rod = K.cyl(root, material, ...center, radius, 2 * half, 64);
    rod.quaternion.setFromUnitVectors(K.V(0, 1, 0), K.V(...axis));
    return rod;
  }
  const plate = K.roundedBox(root, material, ...center, ...size, { radius: 0.00035, segments: 3 });
  plate.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(
    K.V(...axis), K.V(...object.across), K.V(...object.normal)));
  return plate;
}

// Sight lines in hand space, then a roll to let the wrist enter from below right.
// Look across the pads on pinches and along the palm on wraps. Pens need a
// side view so their axes stay legible between the thumb and index finger.
function view({ id, geometry, opposition }) {
  if (geometry === 'pen' && id !== 21) return [1, -0.24, 0.53, -22];
  if (geometry === 'disk') return [0.63, -0.83, 0.54, -25];
  if (geometry === 'sheet') return [0.95, -0.57, 0.29, -15];
  if (geometry === 'key') return [0.58, -0.43, 1, -20];
  if (id === 23) return [0.45, 0.85, 0.58, -22];
  if (opposition === 'pad') return [0.74, -1, 0.20, -18];
  return [0.56, -1, 0.58, -21];
}

function frameHand(K, hand, mesh, profile, aspect) {
  const [x, y, z, roll] = view(profile);
  const back = K.V(x, y, z).normalize();
  const up = K.V().crossVectors(back, K.V(0, 0, -1)).normalize();
  const right = K.V().crossVectors(up, back);
  const rotation = new T.Matrix4().makeBasis(right, up, back).transpose();
  rotation.premultiply(new T.Matrix4().makeRotationZ(roll * DEG));
  // Fit the projected skin and finite solid, excluding the sleeve. Use actual
  // vertices so the long diagonal tools do not leave oversized margins.
  const box = new T.Box3(), point = K.V(), transform = new T.Matrix4();
  for (const part of [hand.mitt, mesh]) {
    part.updateMatrix();
    transform.multiplyMatrices(rotation, part.matrix);
    const pos = part.geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) box.expandByPoint(point.fromBufferAttribute(pos, i).applyMatrix4(transform));
  }
  const span = box.getSize(K.V());
  const scale = 1.60 / Math.max(span.y, span.x / aspect);
  const offset = box.getCenter(K.V()).multiplyScalar(-scale);
  offset.x -= Math.min(0.11, (aspect - span.x * scale / 2) / 2);
  return { rotation, scale, offset };
}

export function createScene({ theme = 'night_study', width = 960, height = 720, fps = 60 } = {}) {
  const own = core.createTheme(theme, { id: 'grasp_gallery', outline: { opacity: 0 } });
  const K = core.createAtelier(own), root = K.group();
  root.name = 'grasp_gallery';
  const display = K.anchor(root, 'Wrist');
  display.userData.nxDynamic = true;
  const skin = K.mat('#CE936F', 0.72, 0);
  const ceramic = K.mat('#36A8AD', 0.35, 0.08);
  const hand = buildArticulatedHand(K, display, skin, -1, 'Right', C.resolveHandShape);
  const sleeve = K.cyl(display, K.mat('#43596C', 0.84, 0), 0, 0, -0.153, 0.051, 0.28, 48, 0.035);
  sleeve.rotation.x = Math.PI / 2;
  sleeve.scale.z = 0.73;
  const cuff = K.cyl(display, K.mat('#8099A9', 0.79, 0), 0, 0, -0.018, 0.037, 0.021, 48, 0.036);
  cuff.rotation.x = Math.PI / 2;
  cuff.scale.z = 0.73;
  const cases = C.GRASP_TYPES.map(profile => {
    const fit = C.fitGraspType(profile.id);
    const mesh = specimen(K, hand.root, ceramic, fit.object);
    mesh.name = profile.name;
    mesh.userData.nxNoBake = true;
    hand.setShape(fit.shape);
    return { fit, mesh, ...frameHand(K, hand, mesh, profile, width / height) };
  });
  const totalFrames = cases.length;
  function pose(frame) {
    const shot = cases[Math.max(0, Math.min(totalFrames - 1, Math.round(frame)))];
    for (const entry of cases) entry.mesh.visible = entry === shot;
    hand.setShape(shot.fit.shape);
    display.quaternion.setFromRotationMatrix(shot.rotation);
    display.position.copy(shot.offset);
    display.scale.setScalar(shot.scale);
    return shot.fit;
  }
  pose(0);
  K.applyShadowDefaults(root);
  const light = core.composeLighting('archivalDaylight', {
    hemi: { intensity: 1.30 }, key: { intensity: 3.1 }, fill: { intensity: 1.9 }, shadowSpan: 2.1,
  });
  const cam = { target: [0, 0, 0], halfHeight: 1, azimuth: 0, elevation: 0, distance: 8, near: 0.1, far: 20, ccMatte: 0 };
  const world = { name: root.name, root, update: ({ frame }) => pose(frame), lighting: () => light };
  const shots = [{ type: 'hold', start: 0, end: totalFrames, from: cam, to: cam }];
  const director = core.createDirector({
    theme: own, width, height, fps, worlds: [world], lighting: { softShadows: true },
    segments: [{ world: world.name, start: 0, end: totalFrames, shots }],
  });
  director.scene.background.set('#263342');
  return { director, root, hand, pose, fps, totalFrames, seconds: totalFrames / fps };
}

export default createScene;
