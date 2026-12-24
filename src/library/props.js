/**
 * NEngine Tactile Props Catalog (1:1 Metres)
 *
 * Every prop rests on local y = 0, tags its own footprint with `tagProp`, and exposes
 * seek-safe pure mechanical setters on `prop.userData.api` and named anchors on
 * `prop.userData.anchors`.
 *
 * Tactile kinematics hooks:
 * - `createEmberLantern`: coupled pendulum swing `setSwing(rx, rz)` around the bail grip
 *   anchor (`0.000 mm` hand-palm slip) plus bail rest hinge `setBail(angle)`
 * - `createManuscriptFolio`: Hong, Card, & Chen (2006) isometric conical page-curl mesh
 *   via `setPageTurn(progress)` / `setConicalPage(theta, rho, apexY)` / `setLeaf(angle)`
 */

import * as T from '../core/three.js';
import { tagProp } from '../validation/spatial_tags.js';
import { clamp, hash01 } from '../core/math.js';
import { createEmissiveControl, createEmitterState, paintGlow, tagEmitter } from '../core/emitter_tags.js';
import { evalConicalPageSchedule, evalConicalPagePoint } from '../kinematics/index.js';
import { uid, seat, expose, gripAnchor } from './common.js';
import { bodySpec } from './bodies.js';
import { tagAnchors } from './anchors.js';
import { SUSPENSION_DAMPING, compoundPendulum, defineVariants, designRow } from './physical.js';

export { placePropSafely, stackProp, resolveSurface } from './placement.js';
export * from './instruments.js';

const pi = Math.PI;
const tau = Math.PI * 2;

function begin(K, parent, prefix, opts) {
  const name = uid(prefix, opts.name);
  return { name, g: seat(K.anchor(parent, name), opts), m: K.m };
}

const lightSpec = (color, intensity, distance, decay = 1.6) => ({ color, intensity, distance, decay });

// ── Lighting practicals ──────────────────────────────────────────────────────

/**
 * Brass banker's lamp with an emerald-tinted glass trough shade and pull chain.
 */
export function createBankerLamp(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'BankerLamp', opts);
  const glass = m.lampGlass.clone();
  glass.name = 'lampGlass';
  K.lathe(
    g,
    m.brass,
    [
      [0, 0],
      [0.085, 0],
      [0.088, 0.008],
      [0.07, 0.02],
      [0.03, 0.028],
      [0.014, 0.04],
      [0, 0.04],
    ],
    0,
    0,
    0,
    28,
  ).name = `${name}.base`;
  K.cylOn(g, m.brass, 0, 0.035, -0.03, 0.008, 0.27, 12).name = `${name}.stem`;
  K.rod(g, m.brass, [0, 0.3, -0.03], [0, 0.3, 0.0], 0.007, 10).name = `${name}.neck`;
  K.rod(g, m.brass, [-0.13, 0.3, 0], [0.13, 0.3, 0], 0.006, 10).name = `${name}.yoke`;
  K.egg(g, glass, 0, 0.31, 0.005, 0.14, 0.05, 0.068, 20).name = `${name}.shade`;
  for (const sx of [-1, 1]) {
    K.cyl(g, m.brass, sx * 0.138, 0.31, 0.005, 0.014, 0.012, 12).rotation.z = pi / 2;
  }
  K.rod(g, m.gold, [0.06, 0.275, 0.04], [0.06, 0.2, 0.04], 0.0012, 6).name = `${name}.chain`;
  K.egg(g, m.gold, 0.06, 0.196, 0.04, 0.005, 0.007, 0.005, 8).name = `${name}.pull`;
  const light = K.anchor(g, `${name}.light`, 0, 0.262, 0.012);
  tagProp(g, { id: name, key: true, ...bodySpec(g, PROP_VARIANTS['lamp.banker']) });
  tagAnchors(g, {
    handle: {
      name: 'pullChain', at: [0.06, 0.196, 0.04], y: [0, 0, 1], z: [0, -1, 0], kind: 'chain', motion: 'pull',
      arm: 0, min: 0, max: 0.012, radius: 0.005, length: 0.014, handPose: 'writing_pinch',
    },
  });
  const look = lightSpec('#DFBA88', 1.7, 2.8);
  const state = createEmitterState((u) => {
    glass.emissiveIntensity = 0.3 * u;
  });
  // A 40 W class lamp under an opaque-topped trough: light leaves downward.
  tagEmitter(g, { source: 'tungsten', anchor: light, axis: [0, -1, 0], lumens: 420, state, look });
  return expose(
    g,
    {
      setGlow(u) {
        glass.emissiveIntensity = 0.3 * Math.max(0, u);
        state.set(u);
      },
    },
    { light },
    { light: look },
  );
}

/**
 * Tallow candle in a brass chamberstick. `setFlame(t)` is a pure flicker of scale and lean;
 * `lightGain(t)` is the light output matching that authored motion. An emitter pool instead
 * drives mesh and light together from the burner size.
 */
export function createTallowCandle(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'TallowCandle', opts);
  const { height = 0.15 } = opts;
  K.lathe(
    g,
    m.brass,
    [
      [0, 0],
      [0.058, 0],
      [0.062, 0.012],
      [0.058, 0.016],
      [0.05, 0.008],
      [0.02, 0.008],
      [0.02, 0.035],
      [0.0145, 0.035],
      [0.0145, 0.012],
      [0, 0.012],
    ],
    0,
    0,
    0,
    24,
  ).name = `${name}.stick`;
  const loop = K.ring(g, m.brass, 0.073, 0.022, 0, 0.014, 0.003, 16);
  loop.rotation.set(0, 0, 0);
  loop.name = `${name}.loop`;
  K.cylOn(g, m.wax, 0, 0.012, 0, 0.0125, height - 0.012, 14).name = `${name}.candle`;
  K.cylOn(g, m.ink2, 0, height, 0, 0.0012, 0.007, 6).name = `${name}.wick`;
  const flame = K.dynamic(g, `${name}.flame`, 0, height + 0.006, 0);
  flame.userData.nxAnimated = true;
  K.egg(flame, m.ember, 0, 0.013, 0, 0.0058, 0.014, 0.0058, 10).name = `${name}.flameBody`;
  const light = K.anchor(g, `${name}.light`, 0, height + 0.03, 0);
  function setFlame(t) {
    flame.scale.set(1, 1 + 0.08 * Math.sin(tau * 3.1 * t) + 0.05 * Math.sin(tau * 7.3 * t + 1.3), 1);
    flame.rotation.z = 0.06 * Math.sin(tau * 1.7 * t + 0.4);
  }
  const lightGain = (t) =>
    1 + 0.7 * (0.08 * Math.sin(tau * 3.1 * t) + 0.05 * Math.sin(tau * 7.3 * t + 1.3));
  const burning = createEmissiveControl(flame.children[0]);
  function burn(f, level = 1, glow = null) {
    const u = Math.max(1e-3, level);
    burning.drive(f, Math.min(1, level), glow);
    flame.visible = level > 0;
    flame.scale.set(f.width * u, f.height * u, f.width * u);
    flame.rotation.set(f.leanX, 0, f.leanZ);
  }
  tagProp(g, { id: name, key: Boolean(opts.key), ...bodySpec(g, PROP_VARIANTS['lamp.chamberstick']) });
  tagAnchors(g, {
    ember: { at: [0, height, 0], y: [0, 0, 1], z: [0, 1, 0], radius: 0.0035, burnable: height - 0.035 },
    grips: {
      at: [0.079, 0.022, 0], y: [0, 1, 0], z: [1, 0, 0], radius: 0.012, length: 0.028, hands: 1, role: 'support',
      handPose: 'writing_pinch',
    },
  });
  const look = lightSpec('#E8A060', 0.9, 1.9);
  tagEmitter(g, { source: 'tallow_candle', anchor: light, look, drive: burn });
  return expose(g, { setFlame, lightGain }, { light, flame }, { light: look });
}

/**
 * Cast-iron gas lamp: floor-standing post by default, or wall bracket with `mount: 'bracket'`.
 */
export function createVictorianGasLamp(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'VictorianGasLamp', opts);
  const bracket = opts.mount === 'bracket';
  const head = K.anchor(g, `${name}.head`, 0, bracket ? 0.1 : 1.68, bracket ? 0.26 : 0);
  if (bracket) {
    const plate = K.cyl(g, m.castIron, 0, 0, 0.008, 0.06, 0.016, 16);
    plate.rotation.x = pi / 2;
    plate.name = `${name}.backplate`;
    K.pipe(
      g,
      m.castIron,
      [
        [0, 0, 0.012],
        [0, -0.03, 0.12],
        [0, 0.04, 0.22],
        [0, 0.1, 0.26],
      ],
      0.009,
      8,
    ).name = `${name}.arm`;
  } else {
    K.lathe(
      g,
      m.castIron,
      [
        [0, 0],
        [0.14, 0],
        [0.14, 0.03],
        [0.09, 0.06],
        [0.05, 0.2],
        [0.035, 0.3],
        [0.03, 1.6],
        [0.045, 1.64],
        [0.03, 1.68],
        [0, 1.68],
      ],
      0,
      0,
      0,
      20,
    ).name = `${name}.post`;
    K.rod(g, m.castIron, [-0.16, 1.56, 0], [0.16, 1.56, 0], 0.01, 8).name = `${name}.ladderBar`;
  }
  K.lathe(
    head,
    m.castIron,
    [
      [0, 0],
      [0.085, 0],
      [0.09, 0.012],
      [0.07, 0.03],
      [0, 0.03],
    ],
    0,
    0,
    0,
    16,
  ).name = `${name}.tray`;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      K.rod(head, m.castIron, [sx * 0.062, 0.03, sz * 0.062], [sx * 0.085, 0.3, sz * 0.085], 0.005, 6).name = `${name}.rib`;
    }
    K.box(head, m.clearGlass, sx * 0.0735, 0.165, 0, 0.003, 0.26, 0.12).name = `${name}.pane`;
    K.box(head, m.clearGlass, 0, 0.165, sx * 0.0735, 0.12, 0.26, 0.003).name = `${name}.pane`;
  }
  const mantle = K.cylOn(head, m.gasGlow, 0, 0.06, 0, 0.026, 0.13, 12);
  mantle.name = `${name}.mantle`;
  K.lathe(
    head,
    m.castIron,
    [
      [0, 0.3],
      [0.12, 0.3],
      [0.1, 0.32],
      [0.03, 0.39],
      [0.012, 0.42],
      [0, 0.43],
    ],
    0,
    0,
    0,
    16,
  ).name = `${name}.roof`;
  const light = K.anchor(head, `${name}.light`, 0, 0.14, 0);
  tagProp(g, { id: name, key: !bracket, mounted: bracket, ...bodySpec(g, PROP_VARIANTS[bracket ? 'lamp.gas_bracket' : 'lamp.gas_standard']) });
  const look = lightSpec('#DDB877', 2.3, 4.4);
  const glowing = createEmissiveControl(mantle);
  tagEmitter(g, { source: 'gas_mantle', anchor: light, look, state: createEmitterState(glowing.dim), drive: glowing.drive });
  return expose(g, {}, { light }, { light: look, height: bracket ? 0.53 : 2.11 });
}

/**
 * Hand lantern with an ember core, bail handle, and physical pendulum pivot at `anchors.grip`.
 *
 * - `setSwing(rx, rz)` swings the entire lantern body cleanly under the pinned hand grip
 *   (pair with `evalCoupledPendulum` for zero-slip acceleration-coupled carry swing).
 * - `setBail(angle)` lowers the wire bail about its cap ears when seated on a table
 *   (pair with `evalSettleMotion`).
 */
export function createEmberLantern(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'EmberLantern', opts);
  const gripHeight = 0.352;
  const bailHingeY = 0.212;
  const core = m.ember.clone();
  core.name = 'emberCore';

  // Pendulum pivot sits at the bail top (0, gripHeight, 0) so `setSwing(rx, rz)` rotates the
  // lantern around the carrying palm without shifting `anchors.grip` by a single micron.
  const pendulum = K.dynamic(g, `${name}.pendulum`, 0, gripHeight, 0);
  pendulum.rotation.order = 'XZY';
  const body = K.anchor(pendulum, `${name}.body`, 0, -gripHeight, 0);

  K.lathe(
    body,
    m.bronzeDark,
    [
      [0, 0],
      [0.06, 0],
      [0.062, 0.012],
      [0.05, 0.022],
      [0, 0.022],
    ],
    0,
    0,
    0,
    20,
  ).name = `${name}.base`;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      K.rod(body, m.bronzeDark, [sx * 0.042, 0.02, sz * 0.042], [sx * 0.042, 0.2, sz * 0.042], 0.004, 6).name = `${name}.post`;
    }
    K.box(body, m.clearGlass, sx * 0.042, 0.11, 0, 0.003, 0.17, 0.076).name = `${name}.pane`;
    K.box(body, m.clearGlass, 0, 0.11, sx * 0.042, 0.076, 0.17, 0.003).name = `${name}.pane`;
  }
  K.cylOn(body, m.castIron, 0, 0.022, 0, 0.022, 0.018, 12).name = `${name}.cup`;
  K.egg(body, core, 0, 0.068, 0, 0.02, 0.028, 0.02, 12).name = `${name}.ember`;
  K.lathe(
    body,
    m.bronzeDark,
    [
      [0, 0.2],
      [0.066, 0.2],
      [0.06, 0.215],
      [0.03, 0.25],
      [0.014, 0.262],
      [0, 0.262],
    ],
    0,
    0,
    0,
    20,
  ).name = `${name}.cap`;

  // Wire bail hinged at the lantern cap ears so tabletop settle can drop the bail naturally.
  const bailPivot = K.dynamic(body, `${name}.bailPivot`, 0, bailHingeY, 0);
  K.pipe(
    bailPivot,
    m.bronzeDark,
    [
      [-0.056, 0, 0],
      [-0.052, 0.088, 0],
      [0, gripHeight - bailHingeY, 0],
      [0.052, 0.088, 0],
      [0.056, 0, 0],
    ],
    0.004,
    8,
  ).name = `${name}.bail`;

  const grip = gripAnchor(K, g, `${name}.grip`, 0, gripHeight, 0, 'handle_grip');
  const light = K.anchor(body, `${name}.light`, 0, 0.09, 0);

  const state = createEmitterState((u) => {
    core.emissiveIntensity = 0.85 * u;
  });
  function setEmber(u) {
    core.emissiveIntensity = 0.85 * Math.max(0, u);
    state.set(u);
  }
  function setSwing(rx = 0, rz = 0) {
    pendulum.rotation.set(clamp(rx, -0.68, 0.68), 0, clamp(rz, -0.68, 0.68));
  }
  function setBail(angle = 0) {
    bailPivot.rotation.x = clamp(angle, -1.45, 1.45);
  }

  tagProp(g, { id: name, key: true, held: Boolean(opts.held), ...bodySpec(g, PROP_VARIANTS['lamp.ember_lantern']) });
  const swing = compoundPendulum(g.userData.nx.physics, [0, gripHeight, 0]);
  tagAnchors(g, {
    grips: {
      node: grip, y: [1, 0, 0], z: [0, 1, 0], radius: 0.006, length: 0.08, hands: 1, role: 'support', handPose: 'handle_grip',
    },
    suspension: {
      at: [0, gripHeight, 0], y: [0, 1, 0], z: [0, 0, 1], length: swing.length, equivalentLength: swing.equivalentLength,
      rigid: true, zeta: SUSPENSION_DAMPING.hand.value, maxAngle: 0.68,
    },
    ember: { node: body, at: [0, 0.096, 0], y: [0, 0, 1], z: [0, 1, 0], radius: 0.02 },
  });
  const look = lightSpec('#D98A4E', 1.6, 2.6);
  tagEmitter(g, {
    source: 'beeswax_candle', anchor: light, state, look,
    drive: (f, level, glow) => glow && paintGlow(core, glow, f.gain * level),
  });
  return expose(
    g,
    { setEmber, setSwing, setBail },
    { grip, light, pendulum, bail: bailPivot },
    { light: look, gripHeight, pendulumLength: 0.26 },
  );
}

// ── Study and craft ─────────────────────────────────────────────────────────

/**
 * Open leather folio with two ruled leaves, growing ink strokes (`setInk`), and an
 * isometric conical page-curl sheet (`setPageTurn` / `setConicalPage` / `setLeaf`)
 * powered by Hong, Card, & Chen (2006) zero-stretch kinematics.
 */
export function createManuscriptFolio(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'ManuscriptFolio', opts);
  const pageW = 0.212;
  const pageD = 0.296;
  const pageTop = 0.014;
  const lines = 7;

  K.roundedSlab(g, m.leather, 0, 0, 0, 0.46, 0.006, 0.32, 0.008).name = `${name}.cover`;
  for (const sx of [-1, 1]) {
    K.boxOn(g, m.ruledPaper, sx * 0.109, 0.006, 0, pageW, 0.008, pageD).name = `${name}.leaf`;
  }
  K.boxOn(g, m.recess, 0, 0.006, 0, 0.006, 0.006, pageD).name = `${name}.gutter`;

  const strokes = [];
  for (let i = 0; i < lines; i++) {
    const z = -0.1 + i * 0.0185;
    const stroke = K.dynamic(g, `${name}.stroke.${i}`, 0.022, pageTop, z);
    const bar = K.boxOn(stroke, m.ink2, 0.5, 0, 0, 1, 0.0006, 0.0022);
    bar.name = `${name}.ink`;
    bar.userData.nxNoCollide = true;
    bar.userData.nxAnimated = true;
    stroke.visible = false;
    strokes.push({ stroke, z, length: 0.168 * (0.72 + 0.28 * hash01(name, i)) });
  }

  function setInk(u) {
    for (let i = 0; i < lines; i++) {
      const part = clamp(u - i, 0, 1);
      strokes[i].stroke.visible = part > 1e-4;
      strokes[i].stroke.scale.x = Math.max(1e-4, part * strokes[i].length);
    }
  }

  // Subdivided parametric page sheet for isometric conical page deformation (0.000% stretch).
  const segU = 14;
  const segV = 10;
  const cols = segU + 1;
  const rows = segV + 1;
  const vertCount = cols * rows;
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const indices = [];

  for (let iv = 0; iv <= segV; iv++) {
    const v = iv / segV;
    for (let iu = 0; iu <= segU; iu++) {
      const u = iu / segU;
      const idx = iv * cols + iu;
      positions[idx * 3] = u * pageW;
      positions[idx * 3 + 1] = 0;
      positions[idx * 3 + 2] = pageD * 0.5 - v * pageD;
      uvs[idx * 2] = u;
      uvs[idx * 2 + 1] = v;
    }
  }
  for (let iv = 0; iv < segV; iv++) {
    for (let iu = 0; iu < segU; iu++) {
      const a = iv * cols + iu;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      indices.push(a, b, d, a, d, c);
    }
  }

  const pageGeo = new T.BufferGeometry();
  const posAttr = new T.Float32BufferAttribute(positions, 3);
  pageGeo.setAttribute('position', posAttr);
  pageGeo.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
  pageGeo.setIndex(indices);
  pageGeo.computeVertexNormals();

  const pageMat = m.ruledPaper.clone();
  pageMat.side = T.DoubleSide;
  pageMat.name = 'ruledPaperTurn';

  const leaf = K.dynamic(g, `${name}.turningLeaf`, 0, pageTop + 0.0012, 0);
  const sheet = K.mesh(leaf, pageGeo, pageMat, 0, 0, 0);
  sheet.name = `${name}.leafSheet`;
  sheet.userData.nxOpen = 'sheet';
  sheet.userData.nxNoCollide = true;
  sheet.userData.nxNoBake = true;
  sheet.userData.nxDynamicGeometry = true;
  sheet.userData.nxAnimated = true;
  sheet.frustumCulled = false;
  leaf.visible = false;

  const pageCorner = K.anchor(leaf, `${name}.pageCorner`, pageW * 0.92, 0, pageD * (0.5 - 0.86));
  const _ptOut = [0, 0, 0];
  const _schedOut = { theta: pi * 0.5, rho: 0, apexY: -pageD };
  const _pageDims = { width: pageW, height: pageD };
  let lastTheta = NaN;
  let lastRho = NaN;
  let lastApex = NaN;

  function setConicalPage(theta, rho, apexY) {
    const active = rho > 0.015 && rho < pi - 0.015;
    leaf.visible = active;
    if (theta === lastTheta && rho === lastRho && apexY === lastApex) return;
    lastTheta = theta;
    lastRho = rho;
    lastApex = apexY;

    // Keep `pageCorner` anchor synchronized to the exact conical corner at every progress in [0, 1],
    // even near flat rest (`!active`), without dirtying vertex buffers when the sheet is hidden.
    evalConicalPagePoint(0.92, 0.86, theta, rho, apexY, _pageDims, _ptOut);
    pageCorner.position.set(_ptOut[0], Math.max(0, _ptOut[2]), pageD * 0.5 - _ptOut[1]);

    if (!active) return;

    const arr = posAttr.array;
    for (let iv = 0; iv <= segV; iv++) {
      const v = iv / segV;
      for (let iu = 0; iu <= segU; iu++) {
        const u = iu / segU;
        evalConicalPagePoint(u, v, theta, rho, apexY, _pageDims, _ptOut);
        const k = (iv * cols + iu) * 3;
        arr[k] = _ptOut[0];
        arr[k + 1] = Math.max(0, _ptOut[2]);
        arr[k + 2] = pageD * 0.5 - _ptOut[1];
      }
    }
    posAttr.needsUpdate = true;
    pageGeo.computeVertexNormals();
    pageGeo.computeBoundingSphere();
  }

  function setPageTurn(progress) {
    const u = clamp(progress, 0, 1);
    evalConicalPageSchedule(u, pageD, null, _schedOut);
    setConicalPage(_schedOut.theta, _schedOut.rho, _schedOut.apexY);
  }

  function setLeaf(angle) {
    setPageTurn(clamp(angle / pi, 0, 1));
  }

  const page = K.anchor(g, `${name}.page`, 0.109, pageTop, 0);
  tagProp(g, { id: name, key: true, ...bodySpec(g, PROP_VARIANTS['book.manuscript_folio']) });
  tagAnchors(g, {
    page: {
      at: [0, pageTop, 0], y: [0, 1, 0], z: [0, 0, 1], leafWidth: pageW, leafHeight: pageD, grammage: 0.08,
      stiffness: 3.8e-4, openAngle: pi,
    },
  });
  return expose(
    g,
    { setInk, setLeaf, setPageTurn, setConicalPage },
    { page, turningLeaf: leaf, pageCorner },
    {
      pageTop,
      pageWidth: pageW,
      pageDepth: pageD,
      lines: strokes.map((s) => ({ x0: 0.022, z: s.z, length: s.length })),
    },
  );
}

/**
 * Fountain pen. Lies along local +X at rest; `anchors.nib` and `anchors.grip` drive writing IK.
 */
export function createFountainPen(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'FountainPen', opts);
  const r = 0.0058;
  const length = 0.138;
  const axis = K.anchor(g, `${name}.axis`, -length / 2, r + 0.0003, 0);
  axis.rotation.z = -pi / 2;
  K.lathe(
    axis,
    m.gold,
    [
      [0, 0],
      [0.0012, 0.002],
      [0.003, 0.016],
      [0, 0.016],
    ],
    0,
    0,
    0,
    10,
  ).name = `${name}.nib`;
  K.cylOn(axis, m.ink2, 0, 0.016, 0, 0.0045, 0.024, 12).name = `${name}.section`;
  K.cylOn(axis, m.ink2, 0, 0.04, 0, r, 0.085, 14).name = `${name}.barrel`;
  K.cylOn(axis, m.gold, 0, 0.058, 0, r + 0.0003, 0.004, 14).name = `${name}.band`;
  K.lathe(
    axis,
    m.ink2,
    [
      [0, 0.125],
      [r, 0.125],
      [0.005, 0.134],
      [0, 0.138],
    ],
    0,
    0,
    0,
    12,
  ).name = `${name}.end`;
  const nib = K.anchor(axis, `${name}.nibTip`, 0, 0, 0);
  const grip = gripAnchor(K, axis, `${name}.grip`, 0, 0.034, 0, 'writing_pinch');
  tagProp(g, { id: name, held: Boolean(opts.held), ...bodySpec(g, PROP_VARIANTS['device.fountain_pen']) });
  tagAnchors(g, {
    grips: {
      node: grip, y: [0, 1, 0], z: [0, 0, 1], radius: 0.005, length: 0.04, hands: 1, role: 'operate', handPose: 'writing_pinch',
    },
  });
  return expose(g, {}, { nib, grip, axis }, { length, gripAlong: 0.034 });
}

/**
 * Desk typewriter with sliding carriage and three key rows.
 */
export function createTypewriter(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'Typewriter', opts);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      K.cylOn(g, m.ink2, sx * 0.13, 0, sz * 0.12, 0.012, 0.008, 10).name = `${name}.foot`;
    }
  }
  K.boxOn(g, m.castIron, 0, 0.008, 0, 0.32, 0.07, 0.3).name = `${name}.body`;
  K.boxOn(g, m.castIron, 0, 0.078, -0.08, 0.3, 0.05, 0.13).name = `${name}.housing`;
  K.boxOn(g, m.gold, 0, 0.128, -0.02, 0.2, 0.004, 0.006).name = `${name}.badge`;

  const rows = [
    [0.03, 0.098],
    [0.066, 0.089],
    [0.102, 0.08],
  ];
  for (const [z, y] of rows) {
    for (let i = 0; i < 10; i++) {
      const x = -0.126 + i * 0.028;
      K.cylOn(g, m.steel, x, 0.078, z, 0.0022, y - 0.078, 6).name = `${name}.stem`;
      K.cylOn(g, m.ink, x, y, z, 0.0085, 0.004, 12).name = `${name}.key`;
    }
  }
  K.boxOn(g, m.ink, 0, 0.079, 0.134, 0.16, 0.006, 0.014).name = `${name}.spaceBar`;

  const carriage = K.dynamic(g, `${name}.carriage`, 0, 0, 0);
  const platen = K.cyl(carriage, m.ink2, 0, 0.152, -0.09, 0.021, 0.31, 16);
  platen.rotation.z = pi / 2;
  platen.name = `${name}.platen`;
  for (const sx of [-1, 1]) {
    K.cyl(carriage, m.steel, sx * 0.168, 0.152, -0.09, 0.016, 0.022, 14).rotation.z = pi / 2;
  }
  const sheet = K.box(carriage, m.ruledPaper, 0, 0.245, -0.118, 0.21, 0.17, 0.003);
  sheet.rotation.x = -0.2;
  sheet.name = `${name}.sheet`;
  K.rod(carriage, m.steel, [-0.15, 0.176, -0.068], [0.15, 0.176, -0.068], 0.003, 6).name = `${name}.bail`;

  function setCarriage(u) {
    carriage.position.x = 0.055 * (1 - 2 * clamp(u, 0, 1));
  }

  const homeL = K.anchor(g, `${name}.homeL`, -0.07, 0.093, 0.066);
  const homeR = K.anchor(g, `${name}.homeR`, 0.07, 0.093, 0.066);
  tagProp(g, { id: name, key: true, instrument: true, ...bodySpec(g, PROP_VARIANTS['device.typewriter']) });
  // Three rows fall 18 mm over 72 mm toward the typist, so the key plane tilts with them.
  const slope = Math.atan2(rows[0][1] - rows[2][1], rows[2][0] - rows[0][0]);
  tagAnchors(g, {
    keyPlane: {
      at: [0, rows[1][1] + 0.004, rows[1][0]], y: [0, Math.cos(slope), Math.sin(slope)], z: [0, -Math.sin(slope), Math.cos(slope)],
      rowPitch: 0.036, keyPitch: 0.028, rows: rows.length, columns: 10, travel: 0.012,
    },
  });
  return expose(g, { setCarriage }, { homeL, homeR, carriage }, { keyTopY: 0.093, rowPitch: 0.036 });
}

/**
 * Porcelain cup nested on its saucer (declared nested stack). `anchors.steam` serves curl-noise steam.
 */
export function createCoffeeCupAndSaucer(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'CoffeeSaucer', opts);
  const well = 0.006;
  K.lathe(
    g,
    m.porcelain,
    [
      [0, 0],
      [0.04, 0],
      [0.075, 0.012],
      [0.076, 0.016],
      [0.072, 0.016],
      [0.04, well],
      [0, well],
    ],
    0,
    0,
    0,
    28,
  ).name = `${name}.saucer`;

  const cupName = `${name}.cup`;
  const cup = K.dynamic(g, cupName, 0, well, 0);
  K.turnHollow(
    cup,
    m.porcelain,
    [
      [0, 0],
      [0.022, 0],
      [0.024, 0.004],
      [0.036, 0.03],
      [0.04, 0.06],
      [0.041, 0.064],
    ],
    [
      [0.038, 0.064],
      [0.037, 0.06],
      [0.033, 0.03],
      [0.02, 0.008],
      [0, 0.008],
    ],
    0,
    0,
    0,
    28,
  ).name = `${cupName}.body`;
  const handle = K.ring(cup, m.porcelain, 0.052, 0.034, 0, 0.016, 0.0035, 18);
  handle.rotation.set(0, 0, 0);
  handle.name = `${cupName}.handle`;
  K.cylOn(cup, m.coffee, 0, 0.05, 0, 0.0335, 0.002, 20).name = `${cupName}.coffee`;

  const grip = gripAnchor(K, cup, `${cupName}.grip`, 0.058, 0.046, 0, 'cup_cradle');
  const steam = K.anchor(cup, `${cupName}.steam`, 0, 0.07, 0);
  const rim = K.anchor(cup, `${cupName}.rim`, 0, 0.064, 0.039);
  tagProp(cup, {
    id: cupName,
    key: true,
    stackParentId: name,
    stackKind: 'nested',
    ...bodySpec(cup, PROP_VARIANTS['vessel.coffee_cup']),
  });
  tagAnchors(cup, {
    grips: {
      node: grip, y: [0, 1, 0], z: [1, 0, 0], radius: 0.01, length: 0.03, hands: 1, role: 'operate', handPose: 'cup_cradle',
    },
    vessel: {
      at: [0, 0.064, 0], y: [0, 1, 0], z: [0, 0, 1], radius: 0.038, depth: 0.056,
      profile: [[0.02, -0.056], [0.033, -0.034], [0.037, -0.004], [0.038, 0]],
    },
  });
  expose(cup, {}, { grip, steam, rim }, { rimY: 0.064, rimRadius: 0.041, bodyRadius: 0.038, restY: well });
  tagProp(g, {
    id: name,
    stackTop: { y: well, radius: 0.035, kind: 'nested' },
    ...bodySpec(g, PROP_VARIANTS['vessel.saucer']),
  });
  return expose(g, {}, { cup, grip, steam }, { cupId: cupName });
}

// Fore-edge hold: palm on the edge opposite the spine, gripping along its height.
const bookGrip = (w, t, d) => ({
  at: [w / 2, t / 2, 0], y: [0, 0, 1], z: [1, 0, 0], radius: t / 2, length: d, hands: 1, role: 'support', handPose: 'book_hold',
});

function bookBody(K, g, name, material, w, t, d) {
  const board = 0.003;
  K.boxOn(g, material, 0, 0, 0, w, board, d).name = `${name}.boardLower`;
  K.boxOn(g, material, 0, t - board, 0, w, board, d).name = `${name}.boardUpper`;
  K.boxOn(g, material, -w / 2 + 0.002, board, 0, 0.004, t - 2 * board, d).name = `${name}.spine`;
  K.boxOn(g, K.m.pages, 0.0005, board, 0, w - 0.011, t - 2 * board, d - 0.008).name = `${name}.pages`;
}

/**
 * Staggered stack of closed books with declared per-book stack relationships and anti-coplanar yaws.
 */
export function createBookStack(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'BookStack', opts);
  const { count = 3 } = opts;
  const sizes = [
    [0.24, 0.036, 0.17],
    [0.21, 0.03, 0.15],
    [0.18, 0.026, 0.125],
    [0.16, 0.022, 0.11],
  ];
  const cloth = [m.bookOxblood, m.bookSlate, m.bookOlive, m.leather];
  const yaws = [0, 0.122, -0.105, 0.14];
  const shifts = [
    [0, 0],
    [0.008, -0.006],
    [-0.006, 0.008],
    [0.004, 0.004],
  ];
  const rect = (w, d) => ({ minX: -w / 2, maxX: w / 2, minZ: -d / 2, maxZ: d / 2 });
  const books = [g];
  let y = sizes[0][1];
  let below = name;

  for (let i = 1; i < Math.min(count, sizes.length); i++) {
    const [w, t, d] = sizes[i];
    const id = `${name}.book.${i}`;
    const b = K.anchor(g, id, shifts[i][0], y, shifts[i][1]);
    b.rotation.y = yaws[i];
    bookBody(K, b, id, cloth[i], w, t, d);
    tagProp(b, {
      id,
      stackParentId: below,
      stackKind: 'book',
      stackTop: { y: t, rect: rect(w, d), kind: 'book' },
      ...bodySpec(b, PROP_VARIANTS['book.cloth_octavo']),
    });
    tagAnchors(b, { grips: bookGrip(w, t, d) });
    books.push(b);
    below = id;
    y += t;
  }
  bookBody(K, g, name, cloth[0], ...sizes[0]);
  tagProp(g, {
    id: name,
    key: Boolean(opts.key),
    stackTop: { y: sizes[0][1], rect: rect(sizes[0][0], sizes[0][2]), kind: 'book' },
    ...bodySpec(g, PROP_VARIANTS['book.cloth_octavo']),
  });
  tagAnchors(g, { grips: bookGrip(...sizes[0]) });
  return expose(g, {}, { top: books[books.length - 1] }, { height: y, books: books.length });
}

/**
 * Upright shelf row of books with deterministic volume widths, heights, and depths.
 */
export function createBookRow(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'BookRow', opts);
  const { count = 7, maxHeight = 0.27 } = opts;
  const cloth = [m.bookOxblood, m.bookSlate, m.bookOlive, m.leather, m.walnut];
  const specs = [];
  let total = 0;

  for (let i = 0; i < count; i++) {
    const t = 0.024 + 0.022 * hash01(name, i * 3 + 1);
    specs.push({
      t,
      h: Math.min(maxHeight, 0.19 + 0.075 * hash01(name, i * 3 + 2)),
      d: 0.145 + 0.03 * hash01(name, i * 3 + 3),
    });
    total += t;
  }

  let x = -total / 2;
  specs.forEach((b, i) => {
    const cx = x + b.t / 2;
    const z = -0.0875 + b.d / 2;
    K.boxOn(g, cloth[i % cloth.length], cx, 0, z, b.t - 0.0012, b.h, b.d).name = `${name}.volume`;
    K.boxOn(g, m.gold, cx, b.h * 0.72, z + b.d / 2 + 0.0004, b.t - 0.008, 0.004, 0.0012).name = `${name}.tooling`;
    x += b.t;
  });

  tagProp(g, { id: name, shelfRow: opts.shelfRow || null, ...bodySpec(g, PROP_VARIANTS['book.shelf_row']) });
  return expose(g, {}, {}, { width: total, depth: 0.175 });
}

/**
 * Incised clay tablet.
 */
export function createClayTablet(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'ClayTablet', opts);
  K.roundedSlab(g, m.clay, 0, 0, 0, 0.13, 0.022, 0.095, 0.02).name = `${name}.slab`;
  for (let i = 0; i < 5; i++) {
    const row = K.boxOn(
      g,
      m.coal,
      (hash01(name, i) - 0.5) * 0.008,
      0.022,
      -0.03 + i * 0.015,
      0.088 + 0.012 * hash01(name, i + 9),
      0.0012,
      0.0035,
    );
    row.name = `${name}.row`;
  }
  tagProp(g, { id: name, key: Boolean(opts.key), ...bodySpec(g, PROP_VARIANTS['book.clay_tablet']) });
  return expose(g, {}, {}, { thickness: 0.0232 });
}

/**
 * Open-faced gold pocket watch with chain. `setTime(hours)` sets the hands purely.
 */
export function createPocketWatch(K, parent, opts = {}) {
  const { name, g, m } = begin(K, parent, 'PocketWatch', opts);
  K.lathe(
    g,
    m.gold,
    [
      [0, 0],
      [0.022, 0],
      [0.026, 0.004],
      [0.026, 0.009],
      [0.023, 0.012],
      [0, 0.012],
    ],
    0,
    0,
    0,
    28,
  ).name = `${name}.case`;
  K.cylOn(g, m.porcelain, 0, 0.012, 0, 0.0215, 0.0012, 28).name = `${name}.dial`;
  for (let i = 0; i < 12; i++) {
    const a = (i * tau) / 12;
    K.boxOn(g, m.ink2, Math.sin(a) * 0.018, 0.0132, -Math.cos(a) * 0.018, 0.001, 0.0004, 0.003).rotation.y = -a;
  }
  const hour = K.dynamic(g, `${name}.hour`, 0, 0.0138, 0);
  const minute = K.dynamic(g, `${name}.minute`, 0, 0.0146, 0);
  K.boxOn(hour, m.ink2, 0, 0, -0.0055, 0.0018, 0.0006, 0.011).name = `${name}.hourHand`;
  K.boxOn(minute, m.ink2, 0, 0, -0.008, 0.0012, 0.0006, 0.016).name = `${name}.minuteHand`;
  const crown = K.cyl(g, m.gold, 0, 0.006, -0.03, 0.004, 0.008, 10);
  crown.rotation.x = pi / 2;
  K.ring(g, m.gold, 0, 0.006, -0.041, 0.007, 0.0014, 16).name = `${name}.bow`;
  K.pipe(
    g,
    m.gold,
    [
      [0, 0.0016, -0.048],
      [0.02, 0.0016, -0.07],
      [0.05, 0.0016, -0.06],
      [0.07, 0.0016, -0.085],
    ],
    0.0013,
    6,
  ).name = `${name}.chain`;

  function setTime(hours) {
    hour.rotation.y = -tau * (hours / 12);
    minute.rotation.y = -tau * (hours - Math.floor(hours));
  }
  setTime(opts.hours ?? 10.17);
  tagProp(g, { id: name, key: Boolean(opts.key), ...bodySpec(g, PROP_VARIANTS['device.pocket_watch']) });
  return expose(g, { setTime }, { hour, minute }, {});
}

export const PROP_CATALOG = Object.freeze({
  createBankerLamp,
  createTallowCandle,
  createVictorianGasLamp,
  createEmberLantern,
  createManuscriptFolio,
  createFountainPen,
  createTypewriter,
  createCoffeeCupAndSaucer,
  createBookStack,
  createBookRow,
  createClayTablet,
  createPocketWatch,
});

/** Variant rows of the prop factories. Flames, ink strokes and drinks have no body. */
export const PROP_VARIANTS = defineVariants([
  designRow({
    id: 'lamp.banker', family: 'lamp', form: 'table', label: 'Brass banker\'s lamp',
    factory: 'createBankerLamp', anchors: ['handle'], eraStart: 1909, eraEnd: null, culture: ['american'], style: 'bankers',
    size: [0.288, 0.176, 0.36], kg: 6, materials: ['brass', 'sodaGlass'],
    body: { mesh: { shade: { mode: 'shell', thickness: 0.004 } } },
  }),
  designRow({
    id: 'lamp.chamberstick', family: 'lamp', form: 'table', label: 'Tallow candle in a chamberstick',
    factory: 'createTallowCandle', anchors: ['ember', 'grips'], eraStart: 1600, eraEnd: 1900, culture: ['european'], style: 'chamberstick',
    size: [0.152, 0.124, 0.183], range: { w: [0.14, 0.16], d: [0.11, 0.13], h: [0.08, 0.34] }, kg: 1.15, materials: ['brass', 'tallow'],
    body: { mesh: { candle: { material: 'tallow' }, wick: { mode: 'skip' }, flameBody: { mode: 'skip' } } },
  }),
  designRow({
    id: 'lamp.gas_standard', family: 'lamp', form: 'floor', label: 'Standing gas lamp',
    factory: 'createVictorianGasLamp', eraStart: 1885, eraEnd: 1915, culture: ['british'], style: 'victorian',
    size: [0.32, 0.28, 2.11], kg: 35, materials: ['castIron', 'sodaGlass'],
    body: {
      mesh: {
        post: { mode: 'shell', thickness: 0.008 }, tray: { mode: 'shell', thickness: 0.004 },
        roof: { mode: 'shell', thickness: 0.003 }, mantle: { mode: 'skip' },
      },
    },
  }),
  designRow({
    id: 'lamp.gas_bracket', family: 'lamp', form: 'wall', label: 'Wall-bracket gas lamp',
    factory: 'createVictorianGasLamp', options: { mount: 'bracket' }, eraStart: 1885, eraEnd: 1915, culture: ['british'], style: 'victorian',
    size: [0.24, 0.38, 0.59], kg: 7, materials: ['castIron', 'sodaGlass'],
    body: {
      mesh: {
        tray: { mode: 'shell', thickness: 0.004 }, roof: { mode: 'shell', thickness: 0.003 }, mantle: { mode: 'skip' },
      },
    },
  }),
  designRow({
    id: 'lamp.ember_lantern', family: 'lamp', form: 'hand', label: 'Hand lantern with an ember',
    factory: 'createEmberLantern', eraStart: 1700, eraEnd: 1900, culture: ['european'], style: 'glazed_box',
    size: [0.132, 0.132, 0.355], kg: 1.7, materials: ['bronze', 'sodaGlass', 'castIron', 'charcoal'],
    body: {
      mesh: {
        base: { mode: 'shell', thickness: 0.0015 }, cap: { mode: 'shell', thickness: 0.0012 },
        ember: { material: 'charcoal' },
      },
    },
  }),
  designRow({
    id: 'book.manuscript_folio', family: 'book', form: 'open', label: 'Open leather folio',
    factory: 'createManuscriptFolio', eraStart: 1600, eraEnd: null, culture: ['european'], style: 'folio',
    size: [0.46, 0.32, 0.014], kg: 1.6, materials: ['leather', 'paper', 'linen'],
    body: { mesh: { gutter: { material: 'linen' }, ink: { mode: 'skip' } } },
  }),
  designRow({
    id: 'device.fountain_pen', family: 'device', form: 'pen', label: 'Fountain pen',
    factory: 'createFountainPen', anchors: ['grips'], eraStart: 1884, eraEnd: null, culture: ['american', 'european'], style: 'capless',
    size: [0.138, 0.012, 0.012], kg: 0.012, materials: ['ebonite', 'brass'],
    body: {
      mesh: {
        section: { material: 'ebonite', fill: 0.6 }, barrel: { material: 'ebonite', fill: 0.6 },
        end: { material: 'ebonite', fill: 0.6 }, band: { fill: 0.1 },
      },
    },
  }),
  designRow({
    id: 'device.typewriter', family: 'device', form: 'desktop', label: 'Desk typewriter',
    factory: 'createTypewriter', anchors: ['keyPlane'], eraStart: 1895, eraEnd: 1960, culture: ['american', 'european'], style: 'frontstrike',
    size: [0.358, 0.3, 0.329], kg: 9.5, materials: ['castIron', 'steel', 'bakelite', 'rubber', 'brass', 'paper'],
    body: {
      mesh: {
        body: { fill: 0.13 }, housing: { fill: 0.15 }, foot: { material: 'rubber' }, platen: { material: 'rubber' },
        key: { material: 'bakelite' }, spaceBar: { material: 'bakelite' },
      },
    },
  }),
  designRow({
    id: 'vessel.coffee_cup', family: 'vessel', form: 'cup', label: 'Porcelain coffee cup',
    factory: 'createCoffeeCupAndSaucer', anchors: ['vessel', 'grips'], eraStart: 1750, eraEnd: null, culture: ['european'], style: 'handled',
    size: [0.113, 0.082, 0.064], kg: 0.14, materials: ['porcelain'],
    body: { mesh: { coffee: { mode: 'skip' } } },
  }),
  designRow({
    id: 'vessel.saucer', family: 'vessel', form: 'cup', label: 'Porcelain saucer',
    factory: 'createCoffeeCupAndSaucer', anchors: [], eraStart: 1750, eraEnd: null, culture: ['european'], style: 'plain',
    size: [0.152, 0.152, 0.016], kg: 0.235, materials: ['porcelain'],
  }),
  designRow({
    id: 'book.cloth_octavo', family: 'book', form: 'codex', label: 'Cloth-bound volume lying flat',
    factory: 'createBookStack', eraStart: 1830, eraEnd: null, culture: ['european'], style: 'cloth_case',
    size: [0.24, 0.17, 0.036], range: { w: [0.15, 0.25], d: [0.1, 0.18], h: [0.02, 0.04] }, kg: 1.08, materials: ['cardboard', 'paper'],
  }),
  designRow({
    id: 'book.shelf_row', family: 'book', form: 'row', label: 'Shelf row of bound volumes',
    factory: 'createBookRow', eraStart: 1830, eraEnd: null, culture: ['european'], style: 'mixed_binding',
    size: [0.24, 0.175, 0.25], range: { w: [0.03, 1.4], d: [0.14, 0.19], h: [0.18, 0.3] }, kg: 6.6, materials: ['paper', 'cardboard', 'leather'],
    body: { mesh: { volume: { density: 760 }, tooling: { fill: 0.1 } } },
  }),
  designRow({
    id: 'book.clay_tablet', family: 'book', form: 'tablet', label: 'Incised clay tablet',
    factory: 'createClayTablet', anchors: [], eraStart: -2100, eraEnd: 75, culture: ['mesopotamian'], style: 'cuneiform',
    size: [0.13, 0.095, 0.023], kg: 0.5, materials: ['clay'],
    body: { mesh: { row: { mode: 'skip' } } },
  }),
  designRow({
    id: 'device.pocket_watch', family: 'device', form: 'pocket', label: 'Open-faced pocket watch',
    factory: 'createPocketWatch', eraStart: 1750, eraEnd: 1930, culture: ['european'], style: 'open_face',
    size: [0.097, 0.112, 0.015], kg: 0.18, materials: ['brass', 'porcelain'],
    body: { mesh: { case: { fill: 0.35 } }, material: { ink2: { mode: 'skip' } } },
  }),
]);
