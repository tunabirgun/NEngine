/**
 * NEngine Seating & Tables Catalog
 *
 * Twenty-four chairs and stools, seventeen sofas, benches and daybeds, and eight tables, from the
 * New Kingdom to the present. Most follow a measured object or a maker's sheet; the rest are
 * marked `reconstruction`, and the `src` and `note` of each variant row say what is recorded and
 * what is assumed. Every piece is built from a few sculptural forms and carries a mass and centre
 * of mass measured from its own meshes, contract anchors, and one place per sitter.
 *
 *   createKlismos(K, stage, { wood: 'ebony', cover: 'slate', scale: 1.05, x: 1.2, yaw: 0.4 })
 *   createSeating(K, stage, 'sofa.chesterfield', { cover: 'umber.shaded' })
 *
 * To seat a figure, take one of `userData.anchors.places`:
 *   seat = seatSpecOf(figure, place); poseSitStand(figure, { seat, u, footForward: stanceFor(figure, place) })
 *
 * Options common to every piece: `name`, `x`, `y`, `z`, `yaw`, `scale` (within `scaleRange(row)`), `fixed`
 * (build moving parts so that batching can merge them), and the finishes `wood`, `metal` and
 * `cover` (`SEATING_FINISHES` or a theme swatch). A finish changes the look, never the mass.
 *
 * Moving pieces expose pure setters in `userData.api`: `setFold(u)`, `setSwivel(angle)`,
 * `setRoll(distance, heading)`, `setRock(angle)` and `setRecline(angle)`.
 */

import { defineVariants, queryVariants } from './physical.js';
import { CHAIR_FACTORIES, CHAIR_ROWS } from './seating/chairs.js';
import { SOFA_FACTORIES, SOFA_ROWS } from './seating/sofas.js';
import { TABLE_FACTORIES, TABLE_ROWS } from './seating/tables.js';
import { SEATING_SOURCES } from './seating/sources.js';

export {
  createEgyptianFoldingStool, createLionLegChair, createKlismos, createIronCurule, createHorseshoeFoldingChair, createSavonarola,
  createGlastonbury, createWindsor, createChippendale, createAsesedwa, createMilkingStool, createShakerChair, createLadderRocker,
  createBentwoodChair, createTubChair, createStrapTubeChair, createPavilionChair, createShellLounge, createShellOttoman,
  createSCantilever, createZaisu, createTaskChair, createKnottedChair, createLoopBarStool,
} from './seating/chairs.js';

export {
  createRomanCouch, createLuohanBed, createCassapanca, createBackedBench, createPanelledSettle, createCamelbackSettee, createCanedDaybed,
  createChaiseLongue, createGrecianCouch, createOttomanDivan, createCharpai, createIronGardenBench, createChurchPew, createTubeChaise,
  createSteelDaybed, createChesterfield, createFoamWedge,
} from './seating/sofas.js';

export {
  createKangTable, createArtNouveauDesk, createRoundTable, createAccessibleTable, createSeatedCounter, createStandingDesk,
} from './seating/tables.js';

export {
  FLOOR_LAP_CLEARANCE, TABLE_REACH, SCALE_LIMITS, scaleRange, PLACE_WIDTH_MIN, FIGURE_WIDTH, SEATING_FINISHES, SIT_DEPTH, pairSeating, stanceFor, rockingMotion, rockAngle, withSitter, auditSeatPlaces,
} from './seating/kit.js';

export { SEATING_SOURCES };

export const SEATING_CATALOG = Object.freeze({ ...CHAIR_FACTORIES, ...SOFA_FACTORIES, ...TABLE_FACTORIES });

/** Variant rows by id. Their citations live in `SEATING_SOURCES`. */
export const SEATING_VARIANTS = defineVariants([...CHAIR_ROWS, ...SOFA_ROWS, ...TABLE_ROWS], { sources: SEATING_SOURCES });

/** Rows matching `queryVariants` filters: `family`, `form`, `era`, `culture`, `style`, `status`. */
export const querySeating = (filters = {}) => queryVariants(SEATING_VARIANTS, filters);

/** Builds the piece a variant row describes, such as `'chair.klismos'`. */
export function createSeating(K, parent, id, opts = {}) {
  if (!Object.prototype.hasOwnProperty.call(SEATING_VARIANTS, id)) throw new RangeError(`createSeating: unknown variant "${id}"`);
  const row = SEATING_VARIANTS[id];
  return SEATING_CATALOG[row.factory](K, parent, { ...row.options, ...opts });
}
