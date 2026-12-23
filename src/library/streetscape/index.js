/**
 * NEngine Streetscape: signs, lettering, street lamps, fixings and patched surfaces
 *
 * Import from `nengine/streetscape`. The lettering outlines make this a route of its own, so scenes
 * without a street do not load them.
 */

export { createSheetAtlas } from './atlas.js';
export { Sheet, contrastRatio } from './raster.js';
export { FACE_KEYS, registerFace, missingGlyphs, setText, fitText, upper, lower } from './lettering.js';
export { EMBLEM_KEYS, registerEmblem, drawEmblem, roundel } from './emblems.js';
export { FINISHES, evalAgeing } from './ageing.js';
export { BOARD_SHAPES } from './sign_crafts.js';
export { HAND_KEYS, registerHand, missingStrokes, strokeCaps, strokeScript, strokeLine, strokeContours, strokeWidths, strokeReach, sweepShade, brushStrokes } from './brush_lettering.js';
export { GOLD, paintRidged } from './ridge.js';
export { WEATHER_EFFECTS, registerWeather, weatherSheet, weatherOf } from './weathering.js';
export { PICTURE_KEYS, registerPicture, drawPicture } from './sign_pictures.js';
export { SIGN_BODIES, SIGN_VARIANTS, SIGN_KEYS, registerSign, createSign, signMatter } from './signs.js';
export { STREET_LAMP_VARIANTS, STREET_LAMP_KEYS, createPeriodStreetLamp, streetLampMatter } from './street_lamps.js';
export {
  FIXING_CATALOG, mountPoints, line, pullOf,
  screwEye, hookKnot, railKnot, crimpLoop, turnbuckle, pulley, cableClip, insulator, strapBuckle, clothesPeg, gland, wireNail, cableTie, screw, chain,
} from './fixings.js';
export { SURFACE_KEYS, surfaceMaterial, registerSurface } from './surfaces.js';
export { PATCH_CAUSES, LEVEL_CHANGE_MAX, registerCause, planPatch, paintPatch, applyPatches } from './patches.js';
export { crossingPaint, createCrossing, createCover, createStain, createMendedKerb, createTactileStrip } from './road.js';
export { createStepRepair, createNosing, createPaintedRiser, createCartRamp, createHandrail } from './stairs.js';
export { STONE_SOURCES, registerStone, stoneSpec, stoneKeys, stoneBelongs } from './stones.js';
export { LAYINGS } from './laying.js';
export { createPaving } from './paving.js';
export { GRATE_OPENING_MAX, KERB_UPSTAND, createKerb, createGully } from './kerbs.js';
