import { assertClothesDraped } from '../characters/clothing.js';
import { piecesOf, pieceGap } from './connection_audit.js';
import { withChecked } from './proof.js';
import { createSurfaceClearanceProbe } from './surface_clearance.js';
import { isStageShown } from './audit_input.js';

const garmentPart = m => m.userData.nxGarment ||
  /\.(arm|pelvis|torsoUpper|torsoLower|collar|collarBand|lapel|coatFront\w*Mesh|tail\w*Mesh)$/.test(m.name);
const packPart = m => /\.(strap|buckle|backPad|body|sidePocket|trim)$/.test(m.name);

// Cache geometry and index correspondence during each continuous wear
// interval. A fresh probe is needed after a cut or a change of wearer.
export function watchStraps(figure, prop, clearance = 0.001) {
  const straps = [], garments = [];
  prop.traverse(m => { if (m.isMesh && packPart(m) && isStageShown(m)) straps.push(m); });
  figure.root.traverse(m => { if (m.isMesh && garmentPart(m) && isStageShown(m)) garments.push(m); });
  return createSurfaceClearanceProbe(straps.flatMap((b, i) => garments.map(a => ({
    a, b, clearance, id: b.name + '.' + i + '/' + a.name,
  }))));
}

/**
 * Inspect a worn backpack after applying the pose. Measure actual triangles
 * on both walls of each garment, including sleeve caps and trim. The gap
 * search stops at 20 mm because the straps should sit closer than that.
 */
export function auditStrapClearance({ figure, prop, minimum = 0.001 } = {}) {
  if (!figure?.root || prop?.userData?.info?.kind !== 'backpack')
    throw new TypeError('Expected a figure and worn backpack');
  if (!Number.isFinite(minimum) || minimum < 0 || minimum >= 0.020)
    throw new RangeError('Expected clearance between 0 and 20 mm');
  assertClothesDraped(figure, 'auditStrapClearance');
  const clothes = piecesOf(figure.root, {
    split: false,
    skip: m => !garmentPart(m),
  });
  const parts = piecesOf(prop, { split: false, skip: m => !packPart(m) });
  const violations = [], gaps = [];
  const checked = { straps: 0, buckles: 0, pads: 0, garments: clothes.length, pairs: 0 };
  for (const part of parts) {
    const name = part.mesh.name;
    const strap = name.endsWith('.strap');
    if (strap) checked.straps++;
    if (name.endsWith('.buckle')) checked.buckles++;
    if (name.endsWith('.backPad')) checked.pads++;
    let nearest = null, gap = 0.020;
    for (const cloth of clothes) {
      const d = pieceGap(part, cloth, { far: gap });
      if (d < gap) { gap = d; nearest = cloth.mesh.name; }
      checked.pairs++;
    }
    gaps.push({ part: name, garment: nearest, gap });
    if (!Number.isFinite(gap) || gap === 0 || gap < minimum) {
      violations.push({ code: 'STRAP_CLEARANCE', id: name, garment: nearest, measured: gap, required: minimum,
        message: `${name} is too close to or crosses ${nearest}` });
    } else if (strap && gap >= 0.020) {
      violations.push({ code: 'STRAP_FLOAT', id: name, measured: gap, required: 0.020,
        message: `${name} has no support from the garment` });
    }
  }
  if (checked.straps !== 2 || checked.buckles !== 2 || checked.pads !== 3)
    violations.push({ code: 'STRAP_MISSING', id: prop.name, message: 'Expected two straps, two buckles and three back pads' });
  return withChecked({ violations, gaps }, checked, { name: 'auditStrapClearance' });
}
