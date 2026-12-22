/**
 * NEngine Architectural Kit of Parts (1:1 Metres, Y-up)
 *
 * Parametric structural parts across eras and cultures, reduced to the profile that makes each
 * recognisable. `arch_compose.js` assembles them into shells; this module is the part catalog.
 *
 * Factories take `(K, parent, opts)` and accept `name`, `x`, `y`, `z`, `yaw` and `material` (an
 * atelier material or a stock name). Parts run along local X, stand on y = 0 and face +Z. Walls
 * keep their inner face on z = 0 with the thickness behind it; floors walk on y = 0; vaults and
 * domes put their springing line there, roofs their wall plate. Each returns a group with
 *
 *   userData.info     dimensions, `variant` (row id), `setting { eraStart, eraEnd, culture, style }`
 *   userData.anchors  named points such as `top`, `crown`, `oculus`
 *   userData.arch     proportion records read by `auditArchitecture`
 *
 * `section: 'stage'` on vaults, domes, roofs and ceilings leaves out what stands between the
 * stage camera (+X, +Z, above) and the space, keeping ribs and rafters as the line of the cut.
 *
 * | Group    | Factory (`option`: values)                                                         |
 * |----------|------------------------------------------------------------------------------------|
 * | Supports | `createColumn`, `createColonnade` (`order`: keys of `COLUMN_ORDERS`)               |
 * | Spans    | `createEntablature`, `createPediment`, `createBeam`, `createArch` (`profile`: keys |
 * |          | of `ARCH_PROFILES`), `createArcade`, `createJoistCeiling`, `createFlatSlab`        |
 * | Vaults   | `createVault`, `createDome`, `createMuqarnas`                                      |
 * | Walls    | `createWallBay` (`type`: keys of `WALL_TYPES`), `createScreenBay`                  |
 * | Floors   | `createFloorBay` (`type`: keys of `FLOOR_TYPES`)                                   |
 * | Edges    | `createStylobate`, `createDais`, `createStair`, `createBalustrade`                 |
 * | Roofs    | `createTruss`, `createRoof` (`type`: keys of `ROOF_TYPES`)                         |
 * | Walks    | `createPortico`, `createCoveredWalk`, `createPergola`, `createEngawa`              |
 */

import { checkArch } from './arch/rules.js';
import {
  createArcade, createArch, createBeam, createColonnade, createColumn, createEntablature, createFlatSlab, createJoistCeiling, createPediment, createTruss,
} from './arch/structure.js';
import { createDome, createMuqarnas, createVault } from './arch/vaults.js';
import { createFloorBay, createScreenBay, createWallBay } from './arch/enclosure.js';
import {
  createBalustrade, createCoveredWalk, createDais, createEngawa, createPergola, createPortico, createRoof, createStair, createStylobate,
} from './arch/edges.js';

export {
  ARCH_SOURCES, COLUMN_ORDERS, INTERCOLUMNIATION, ARCH_PROFILES, STAIR_LIMITS, TATAMI, TATAMI_ROOMS, KAMOI, ARCH_RULE_CODES,
  columnSize, axialSpacing, shaftDiminution, archCurve, archResidual, stairPlan, tatamiLayout, tatamiFaults, checkArch, erasOverlap, eraIntersection,
} from './arch/rules.js';
export { ARCH_KIT_VARIANTS, ARCH_BODY } from './arch/variants.js';
export { archMaterial } from './arch/parts.js';
export { WALL_TYPES, FLOOR_TYPES } from './arch/enclosure.js';
export { ROOF_TYPES, RAIL_STYLES } from './arch/edges.js';
export {
  createColumn, createColonnade, createEntablature, createPediment, createBeam, createArch, createArcade, createTruss, createJoistCeiling, createFlatSlab,
  createVault, createDome, createMuqarnas, createWallBay, createScreenBay, createFloorBay, createStylobate, createDais, createStair, createBalustrade,
  createRoof, createPortico, createCoveredWalk, createPergola, createEngawa,
};

export const ARCH_KIT_CATALOG = Object.freeze({
  createColumn, createColonnade, createEntablature, createPediment, createBeam, createArch, createArcade, createTruss, createJoistCeiling, createFlatSlab,
  createVault, createDome, createMuqarnas, createWallBay, createScreenBay, createFloorBay, createStylobate, createDais, createStair, createBalustrade,
  createRoof, createPortico, createCoveredWalk, createPergola, createEngawa,
});

/**
 * Checks every proportion record under `root`: column slenderness and spacing, arch geometry,
 * rise and going, and mat modules. Returns `{ ok, violations, stats }` like the other audits.
 */
export function auditArchitecture(root) {
  const violations = [];
  const stats = {};
  root.traverse((o) => {
    if (!Array.isArray(o.userData.arch)) return;
    for (const record of o.userData.arch) {
      stats[record.kind] = (stats[record.kind] || 0) + 1;
      violations.push(...checkArch(record, o.name));
    }
  });
  return { ok: violations.length === 0, violations, stats };
}
