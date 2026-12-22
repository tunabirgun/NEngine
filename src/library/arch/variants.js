/**
 * Variant rows of the architectural kit: era, culture, style, sources, and the size and mass of
 * each part as its factory builds it by default. Rows marked "Unverified" in their note carry
 * working proportions for which no measured source was read.
 */

import { FAMILY_BANDS, defineVariants, designRow } from '../physical.js';
import { ARCH_SOURCES } from './rules.js';

/** Densities of the stock materials that the shared registry does not name (kg/m^3 or a key). */
export const ARCH_BODY = Object.freeze({
  material: Object.freeze({
    limewash: { material: 'plaster' }, statuary: { material: 'marble' }, terrazzoPale: { material: 'concrete' }, brickPlain: { material: 'brick' }, iron: { material: 'castIron' }, travertine: { material: 'limestone' }, mudBrick: { material: 'clay' }, earth: { material: 'clay' }, earthPlaster: { material: 'clay' }, greyTile: { material: 'earthenware' },
    tatami: { density: 230 }, tatamiTurned: { density: 230 }, shojiPaper: { material: 'paper' }, suit: { material: 'linen' }, slate: { material: 'slateStone' }, recess: { material: 'pine' },
    plastic: { density: 1400 }, clearGlass: { material: 'sodaGlass' }, nightGlass: { material: 'sodaGlass' }, chrome: { material: 'steel' },
  }),
  fallback: 'limestone',
});

// Parts are resized far more freely than objects, so each row spans its whole family band.
const part = (id, form, label, factory, options, [eraStart, eraEnd], culture, style, materials, size, kg, src, note) => {
  const family = id.split('.')[0];
  const band = FAMILY_BANDS[family].forms[form];
  return {
    ...designRow({ id, family, form, label, factory, options, eraStart, eraEnd, culture, style, materials, size, kg, range: { w: band.w, d: band.d, h: band.h } }),
    src: ['DESIGN', ...src], body: ARCH_BODY, ...(note ? { note } : {}),
  };
};

export const ARCH_KIT_VARIANTS = defineVariants([
  part('column.greek_doric', 'stone', 'Greek Doric column', 'createColumn', { order: 'doric' }, [-600, -30], ['greek'], 'doric', ['marble', 'limestone'], [0.557, 0.557, 3.6], 1620, ['VITRUVIUS', 'STOA_ATTALOS'], 'Seven diameters is the treatise ratio; early temples are stouter'),
  part('column.greek_ionic', 'stone', 'Ionic column on an Attic base', 'createColumn', { order: 'ionic' }, [-560, 400], ['greek', 'roman'], 'ionic', ['marble'], [0.552, 0.552, 3.6], 1090, ['VITRUVIUS']),
  part('column.corinthian', 'stone', 'Corinthian column', 'createColumn', { order: 'corinthian' }, [-420, 500], ['greek', 'roman'], 'corinthian', ['marble'], [0.542, 0.542, 3.603], 926, ['VITRUVIUS']),
  part('column.tuscan', 'stone', 'Tuscan column', 'createColumn', { order: 'tuscan' }, [-500, null], ['etruscan', 'roman', 'western_european'], 'tuscan', ['limestone'], [0.699, 0.699, 3.6], 1830, ['VITRUVIUS']),
  part('column.papyrus_bud', 'stone', 'Bundled papyrus column with closed bud', 'createColumn', { order: 'papyrus_bud' }, [-2450, -30], ['egyptian'], 'papyriform', ['sandstone'], [0.933, 0.933, 3.6], 2700, ['KARNAK'], 'Unverified ratio, read from rounded published heights'),
  part('column.papyrus_bell', 'stone', 'Papyrus column with open bell capital', 'createColumn', { order: 'papyrus_bell' }, [-1400, -30], ['egyptian'], 'papyriform', ['sandstone'], [0.935, 0.935, 3.6], 2370, ['KARNAK'], 'Unverified ratio, read from rounded published heights'),
  part('column.persian', 'stone', 'Achaemenid column with double-bull capital', 'createColumn', { order: 'persian' }, [-550, -330], ['persian'], 'achaemenid', ['limestone'], [0.837, 0.595, 3.689], 882, ['PERSIAN_COLUMN'], 'Unverified proportions'),
  part('column.byzantine', 'stone', 'Byzantine column with basket capital and impost', 'createColumn', { order: 'byzantine' }, [450, 1450], ['byzantine'], 'byzantine', ['marble', 'limestone'], [0.767, 0.767, 3.6], 1950, ['HAGIA_SOPHIA'], 'Unverified proportions'),
  part('column.nasrid', 'stone', 'Slender marble column with ringed neck', 'createColumn', { order: 'nasrid', height: 2.2 }, [1230, 1500], ['islamic', 'andalusi'], 'nasrid', ['marble'], [0.352, 0.352, 2.2], 213, ['LIONS_COURT'], 'Unverified proportions'),
  part('column.romanesque_pier', 'pier', 'Round pier with cushion capital', 'createColumn', { order: 'romanesque' }, [950, 1200], ['western_european'], 'romanesque', ['limestone'], [1.096, 1.096, 3.6], 6070, ['FONTENAY'], 'Unverified proportions'),
  part('column.colonnette', 'pier', 'Cloister colonnette with cushion capital', 'createColumn', { order: 'colonnette', height: 2.4 }, [1000, 1300], ['western_european'], 'romanesque', ['limestone'], [0.431, 0.431, 2.4], 573, ['FONTENAY'], 'Unverified proportions'),
  part('column.gothic_pier', 'pier', 'Clustered pier of eight shafts', 'createColumn', { order: 'gothic' }, [1140, 1540], ['western_european'], 'gothic', ['limestone'], [0.731, 0.731, 3.6], 2530, ['AMIENS'], 'Unverified proportions'),
  part('column.timber_bracket', 'timber', 'Timber post with bracket set', 'createColumn', { order: 'timber' }, [600, null], ['chinese', 'japanese', 'korean'], 'dougong', ['cypress', 'limestone'], [1.318, 1.273, 3.6], 302, ['SIHEYUAN'], 'Unverified proportions'),
  part('column.cast_iron', 'iron', 'Cast-iron column', 'createColumn', { order: 'cast_iron' }, [1790, 1910], ['british', 'western_european', 'american'], 'industrial', ['castIron'], [0.378, 0.378, 3.6], 712, ['CRYSTAL_PALACE'], 'Solid in the model; period castings were hollow'),
  part('column.pilotis', 'concrete', 'Plain concrete pilotis', 'createColumn', { order: 'pilotis' }, [1914, null], ['international'], 'modernist', ['concrete'], [0.4, 0.4, 3.6], 1040, ['BARBICAN'], 'Unverified proportions'),
  part('column.mushroom', 'concrete', 'Mushroom column with drop panel', 'createColumn', { order: 'mushroom' }, [1908, null], ['swiss', 'american', 'international'], 'modernist', ['concrete'], [2.16, 2.16, 3.6], 3490, ['ASSUMED'], 'Unverified proportions'),
  part('column.cruciform', 'iron', 'Cruciform chromed column', 'createColumn', { order: 'cruciform' }, [1929, null], ['german', 'international'], 'modernist', ['steel'], [0.2, 0.2, 3.6], 495, ['BARCELONA'], 'Unverified proportions'),

  part('span.doric_entablature', 'lintel', 'Doric entablature with triglyphs', 'createEntablature', { style: 'doric' }, [-600, 200], ['greek', 'roman'], 'doric', ['marble', 'limestone'], [6.395, 0.84, 0.795], 6890, ['VITRUVIUS']),
  part('span.ionic_entablature', 'lintel', 'Ionic entablature with fasciae and dentils', 'createEntablature', { style: 'ionic' }, [-560, 500], ['greek', 'roman'], 'ionic', ['marble'], [6.47, 0.92, 0.695], 6060, ['VITRUVIUS']),
  part('span.tuscan_entablature', 'lintel', 'Plain Tuscan entablature', 'createEntablature', { style: 'tuscan' }, [-300, null], ['roman', 'western_european'], 'tuscan', ['limestone'], [6.376, 0.82, 0.63], 5480, ['VITRUVIUS']),
  part('span.egyptian_cornice', 'lintel', 'Architrave with torus and cavetto cornice', 'createEntablature', { style: 'egyptian', diameter: 0.7 }, [-2600, -30], ['egyptian'], 'papyriform', ['sandstone'], [6.447, 1.064, 0.938], 9230, ['KARNAK'], 'Unverified proportions'),
  part('span.pediment', 'lintel', 'Gabled pediment', 'createPediment', {}, [-600, 500], ['greek', 'roman'], 'classical', ['marble'], [5.32, 0.82, 1.073], 3650, ['VITRUVIUS']),
  part('span.stone_lintel', 'lintel', 'Stone lintel', 'createBeam', { kind: 'stone', length: 2.4 }, [-3300, null], ['generic'], 'trabeated', ['limestone'], [2.4, 0.42, 0.46], 1270, ['ASSUMED']),
  part('span.timber_beam', 'timber', 'Squared timber beam', 'createBeam', { kind: 'timber' }, [-3000, null], ['generic'], 'trabeated', ['oak'], [3, 0.22, 0.28], 129, ['ASSUMED']),
  part('span.steel_beam', 'iron', 'Rolled I beam', 'createBeam', { kind: 'steel' }, [1850, null], ['international'], 'industrial', ['wroughtIron', 'steel'], [3, 0.18, 0.3], 371, ['ASSUMED']),
  part('span.round_arch', 'arch', 'Round arch of wedge stones', 'createArch', { profile: 'round' }, [-400, null], ['roman', 'western_european'], 'classical', ['limestone'], [2.61, 0.49, 2.903], 2030, ['GEOMETRY']),
  part('span.segmental_arch', 'arch', 'Segmental arch', 'createArch', { profile: 'segmental' }, [-400, null], ['roman', 'western_european'], 'classical', ['limestone'], [2.835, 0.49, 2.263], 2160, ['GEOMETRY']),
  part('span.pointed_arch', 'arch', 'Equilateral pointed arch', 'createArch', { profile: 'equilateral' }, [1140, 1540], ['western_european'], 'gothic', ['limestone'], [2.61, 0.49, 3.623], 2220, ['GEOMETRY']),
  part('span.lancet_arch', 'arch', 'Lancet arch', 'createArch', { profile: 'lancet', span: 1.4 }, [1180, 1300], ['western_european'], 'gothic', ['limestone'], [2.01, 0.49, 3.606], 2080, ['GEOMETRY']),
  part('span.drop_arch', 'arch', 'Drop pointed arch', 'createArch', { profile: 'drop' }, [750, 1540], ['islamic', 'western_european'], 'pointed', ['limestone'], [2.61, 0.49, 3.298], 2080, ['GEOMETRY']),
  part('span.horseshoe_arch', 'arch', 'Horseshoe arch', 'createArch', { profile: 'horseshoe' }, [700, 1500], ['islamic', 'andalusi', 'visigothic'], 'moorish', ['limestone'], [2.693, 0.49, 3.384], 2320, ['GEOMETRY']),
  part('span.ogee_arch', 'arch', 'Ogee arch', 'createArch', { profile: 'ogee' }, [1300, 1550], ['western_european', 'venetian'], 'late_gothic', ['limestone'], [2.61, 0.49, 3.617], 2130, ['GEOMETRY']),
  part('span.tudor_arch', 'arch', 'Tudor four-centred arch', 'createArch', { profile: 'tudor' }, [1450, 1620], ['english'], 'tudor', ['limestone'], [2.61, 0.49, 2.429], 1730, ['GEOMETRY']),
  part('span.keel_arch', 'arch', 'Four-centred keel arch', 'createArch', { profile: 'keel' }, [830, 1750], ['persian', 'central_asian', 'ottoman'], 'timurid', ['limestone'], [2.61, 0.49, 2.875], 1890, ['GEOMETRY']),
  part('span.roman_arcade', 'arcade', 'Roman pier arcade', 'createArcade', { style: 'roman' }, [-100, 400], ['roman'], 'classical', ['limestone'], [7.876, 0.52, 3.862], 17700, ['VITRUVIUS'], 'Unverified proportions'),
  part('span.renaissance_arcade', 'arcade', 'Renaissance arcade on Corinthian columns', 'createArcade', { style: 'renaissance' }, [1420, 1620], ['italian'], 'renaissance', ['limestone'], [7.59, 0.52, 3.995], 11500, ['VITRUVIUS'], 'Unverified bay proportions'),
  part('span.romanesque_arcade', 'arcade', 'Romanesque arcade', 'createArcade', { style: 'romanesque' }, [950, 1200], ['western_european'], 'romanesque', ['limestone'], [7.93, 0.73, 3.827], 18100, ['FONTENAY'], 'Unverified proportions'),
  part('span.gothic_arcade', 'arcade', 'Gothic arcade', 'createArcade', { style: 'gothic' }, [1140, 1540], ['western_european'], 'gothic', ['limestone'], [7.718, 0.52, 4.642], 17600, ['AMIENS'], 'Unverified proportions'),
  part('span.nasrid_arcade', 'arcade', 'Nasrid arcade on slender marble columns', 'createArcade', { style: 'nasrid', pitch: 1.5, springY: 2, depth: 0.32 }, [1230, 1500], ['islamic', 'andalusi'], 'nasrid', ['plaster', 'marble'], [4.856, 0.42, 3.48], 2860, ['LIONS_COURT'], 'Unverified proportions'),
  part('span.ottoman_arcade', 'arcade', 'Ottoman portico arcade', 'createArcade', { style: 'ottoman' }, [1450, 1750], ['ottoman'], 'ottoman', ['limestone', 'marble'], [7.615, 0.52, 3.992], 11900, ['SULEYMANIYE'], 'Unverified proportions'),
  part('span.persian_arcade', 'arcade', 'Persian brick arcade of keel arches', 'createArcade', { style: 'persian', springY: 1.9 }, [1000, 1750], ['persian', 'central_asian'], 'safavid', ['brick'], [7.876, 0.52, 3.37], 11500, ['IWAN'], 'Unverified proportions'),
  part('span.joist_ceiling', 'timber', 'Exposed joist ceiling', 'createJoistCeiling', {}, [1100, null], ['western_european'], 'vernacular', ['oak'], [5, 4, 0.485], 1400, ['ASSUMED']),
  part('span.flat_slab', 'slab', 'Reinforced flat slab', 'createFlatSlab', {}, [1908, null], ['international'], 'modernist', ['concrete'], [5, 4, 0.26], 11800, ['ASSUMED']),
  part('span.coffered_slab', 'slab', 'Coffered concrete slab', 'createFlatSlab', { coffers: 1.25, thickness: 0.5 }, [1925, null], ['international'], 'brutalist', ['concrete'], [5, 4, 0.5], 16400, ['BARBICAN'], 'Unverified dimensions'),
  part('span.portico', 'porch', 'Temple front', 'createPortico', {}, [-560, 400], ['greek', 'roman'], 'ionic', ['marble', 'limestone'], [4.224, 1.667, 5.206], 16100, ['VITRUVIUS']),
  part('span.loggia', 'porch', 'Vaulted Renaissance loggia', 'createCoveredWalk', { style: 'loggia' }, [1420, 1620], ['italian'], 'renaissance', ['limestone', 'plaster'], [8.845, 2.99, 4.567], 23300, ['VITRUVIUS'], 'Unverified bay proportions'),

  part('vault.barrel', 'shell', 'Barrel vault with transverse bands', 'createVault', { type: 'barrel' }, [-200, null], ['roman', 'western_european', 'persian'], 'classical', ['limestone', 'plaster'], [4, 3.88, 2.1], 6790, ['GEOMETRY']),
  part('vault.groin', 'shell', 'Groin vault', 'createVault', { type: 'groin' }, [-100, null], ['roman', 'western_european'], 'classical', ['limestone', 'plaster'], [4.28, 3.88, 2.143], 5300, ['GEOMETRY']),
  part('vault.rib_bay', 'shell', 'Quadripartite rib vault', 'createVault', { type: 'rib' }, [1140, 1540], ['western_european'], 'gothic', ['limestone', 'plaster'], [4.28, 3.88, 2.842], 7260, ['AMIENS', 'GEOMETRY']),
  part('vault.fan_bay', 'shell', 'Fan vault bay', 'createVault', { type: 'fan' }, [1350, 1540], ['english'], 'perpendicular', ['limestone'], [4.048, 3.648, 1.797], 11100, ['GEOMETRY'], 'Reduced to conoids, main ribs and hoops'),
  part('vault.pendentive_dome', 'dome', 'Dome on pendentives with a window ring', 'createDome', { type: 'pendentive' }, [530, null], ['byzantine', 'ottoman', 'western_european'], 'byzantine', ['limestone', 'plaster'], [4.54, 4.54, 4.95], 16000, ['HAGIA_SOPHIA', 'GEOMETRY']),
  part('vault.squinch_dome', 'dome', 'Dome on squinches', 'createDome', { type: 'squinch' }, [220, 1700], ['persian', 'islamic', 'armenian'], 'sasanian', ['limestone', 'plaster'], [4.44, 4.44, 3.328], 12200, ['GEOMETRY']),
  part('vault.coffered_dome', 'dome', 'Coffered dome with open eye', 'createDome', { type: 'coffered' }, [118, null], ['roman', 'western_european'], 'classical', ['concrete', 'limestone'], [4.74, 4.74, 2.435], 23700, ['PANTHEON']),
  part('vault.muqarnas', 'shell', 'Muqarnas hood in corbelled tiers', 'createMuqarnas', {}, [1050, 1800], ['islamic', 'persian', 'ottoman', 'andalusi'], 'muqarnas', ['plaster'], [3.032, 1.516, 1.489], 3720, ['IWAN'], 'Reduced to stepped concave cells'),

  part('wall.ashlar', 'masonry', 'Coursed ashlar wall', 'createWallBay', { type: 'ashlar' }, [-2600, null], ['generic'], 'ashlar', ['limestone'], [3.6, 0.4, 3], 12100, ['ASSUMED']),
  part('wall.rammed_earth', 'masonry', 'Rammed-earth wall in lifts', 'createWallBay', { type: 'rammed_earth' }, [-4000, null], ['chinese', 'islamic', 'generic'], 'vernacular', ['clay'], [3.6, 0.447, 3], 9220, ['ASSUMED']),
  part('wall.mud_brick', 'masonry', 'Battered mud-brick wall with toron', 'createWallBay', { type: 'mud_brick' }, [-7000, null], ['mesopotamian', 'west_african', 'egyptian'], 'vernacular', ['clay', 'oak'], [3.6, 0.892, 3.174], 11800, ['ASSUMED']),
  part('wall.half_timber', 'frame', 'Half-timbered wall with braces', 'createWallBay', { type: 'half_timber' }, [1200, 1700], ['western_european'], 'vernacular', ['oak', 'plaster'], [3.6, 0.2, 3], 2640, ['ASSUMED']),
  part('wall.plaster_dado', 'masonry', 'Plastered wall with panelled dado', 'createWallBay', { type: 'plaster_dado' }, [1650, null], ['western_european', 'american'], 'georgian', ['plaster', 'walnut'], [3.6, 0.21, 3], 2130, ['ASSUMED']),
  part('wall.panelled', 'masonry', 'Panelled salon wall', 'createWallBay', { type: 'panelled', height: 3.6 }, [1690, 1800], ['french', 'western_european'], 'rococo', ['plaster', 'oak'], [3.6, 0.3, 3.6], 3010, ['VARENGEVILLE']),
  part('wall.post_plaster', 'frame', 'Plaster wall between exposed posts', 'createWallBay', { type: 'post_plaster', height: 2.42 }, [1300, null], ['japanese'], 'shoin', ['clay', 'cypress'], [3.6, 0.16, 2.42], 1850, ['JAANUS_KYOMA'], 'Unverified member sizes'),
  part('wall.brick_pier', 'masonry', 'Brick pier and panel wall', 'createWallBay', { type: 'brick_pier', height: 4 }, [1780, 1930], ['british', 'western_european', 'american'], 'industrial', ['brick', 'limestone'], [3.66, 0.49, 4], 11100, ['ASSUMED']),
  part('wall.board_concrete', 'masonry', 'Board-marked concrete wall', 'createWallBay', { type: 'board_concrete' }, [1930, null], ['international'], 'brutalist', ['concrete'], [3.6, 0.302, 3], 7460, ['BARBICAN']),
  part('wall.iron_glass', 'frame', 'Cast-iron and glass bay', 'createWallBay', { type: 'iron_glass', width: 4.88, height: 4 }, [1845, 1914], ['british', 'western_european'], 'industrial', ['castIron', 'sodaGlass'], [4.979, 0.218, 4], 4020, ['CRYSTAL_PALACE']),
  part('wall.curtain_wall', 'frame', 'Metal and glass curtain wall', 'createWallBay', { type: 'curtain_wall' }, [1950, null], ['american', 'international'], 'modernist', ['steel', 'sodaGlass'], [3.598, 0.15, 3], 1630, ['EAMES']),
  part('wall.shoji', 'screen', 'Shoji bay on the mat module', 'createScreenBay', { type: 'shoji' }, [1400, null], ['japanese'], 'shoin', ['cypress', 'paper'], [3.755, 0.128, 2.42], 168, ['JAANUS_KAMOI', 'JAANUS_KYOMA'], 'Clear height under the lintel is unverified'),
  part('wall.fusuma', 'screen', 'Fusuma bay on the mat module', 'createScreenBay', { type: 'fusuma' }, [1300, null], ['japanese'], 'shoin', ['cypress', 'paper', 'ebony'], [3.755, 0.128, 2.42], 271, ['JAANUS_KAMOI', 'JAANUS_KYOMA'], 'Clear height under the lintel is unverified'),
  part('wall.mashrabiya', 'screen', 'Projecting bobbin-lattice window bay', 'createScreenBay', { type: 'mashrabiya' }, [1200, 1900], ['egyptian', 'islamic', 'ottoman'], 'mamluk', ['walnut'], [1.7, 0.48, 2.2], 216, ['ASSUMED'], 'Unverified dimensions'),

  part('floor.flagstone', 'paving', 'Coursed stone flags', 'createFloorBay', { type: 'flagstone' }, [-2600, null], ['generic'], 'paving', ['limestone'], [3.6, 3.6, 0.06], 1270, ['ASSUMED']),
  part('floor.mosaic', 'paving', 'Banded mosaic in large tesserae', 'createFloorBay', { type: 'mosaic' }, [-400, 600], ['greek', 'roman', 'byzantine'], 'mosaic', ['marble', 'slateStone', 'earthenware'], [3.6, 3.6, 0.05], 800, ['ASSUMED'], 'Tesserae enlarged about ten times'),
  part('floor.boards', 'boards', 'Timber floorboards', 'createFloorBay', { type: 'boards' }, [1100, null], ['western_european', 'generic'], 'vernacular', ['oak'], [3.6, 3.6, 0.05], 456, ['ASSUMED']),
  part('floor.tatami', 'boards', 'Tatami in an auspicious arrangement', 'createFloorBay', { type: 'tatami', mats: 8 }, [1400, null], ['japanese'], 'shoin', ['cotton', 'linen'], [3.64, 3.64, 0.051], 350, ['JAANUS', 'WASHITSU']),
  part('floor.brick_herringbone', 'paving', 'Herringbone brick', 'createFloorBay', { type: 'herringbone' }, [-200, null], ['roman', 'persian', 'western_european'], 'paving', ['brick'], [3.6, 3.6, 0.06], 897, ['ASSUMED']),
  part('floor.terrazzo', 'paving', 'Terrazzo with brass strips', 'createFloorBay', { type: 'terrazzo' }, [1900, null], ['italian', 'american', 'international'], 'modernist', ['concrete', 'brass'], [3.6, 3.6, 0.05], 793, ['ASSUMED']),
  part('floor.raised_access', 'paving', 'Raised access floor tiles', 'createFloorBay', { type: 'raised_access' }, [1960, null], ['american', 'international'], 'high_tech', ['steel', 'polypropylene'], [3.6, 3.6, 0.051], 756, ['RAISED_FLOOR'], 'Pedestals and void are not modelled'),
  part('floor.compacted_earth', 'paving', 'Compacted earth with embedded stones', 'createFloorBay', { type: 'earth' }, [-9000, null], ['generic'], 'vernacular', ['clay', 'limestone'], [3.6, 3.6, 0.065], 997, ['ASSUMED']),
  part('floor.raked_gravel', 'paving', 'Raked gravel', 'createFloorBay', { type: 'raked_gravel' }, [1450, null], ['japanese'], 'karesansui', ['granite'], [3.6, 3.6, 0.06], 755, ['ASSUMED'], 'Ridge spacing unverified'),
  part('floor.engawa', 'deck', 'Engawa veranda with eaves', 'createEngawa', {}, [1300, null], ['japanese'], 'shoin', ['cypress', 'limestone'], [3.88, 1.59, 3.286], 401, ['JAANUS_KYOMA'], 'Deck height unverified'),

  part('stair.stylobate', 'platform', 'Stepped crepidoma', 'createStylobate', {}, [-600, 500], ['greek', 'roman'], 'classical', ['limestone', 'marble'], [7.836, 4.84, 0.697], 53400, ['VITRUVIUS']),
  part('stair.dais', 'platform', 'Low dais with nosing', 'createDais', {}, [-2600, null], ['generic'], 'platform', ['oak', 'limestone'], [3, 1.8, 0.18], 675, ['ASSUMED']),
  part('stair.straight', 'flight', 'Straight stone flight', 'createStair', { type: 'straight' }, [-3000, null], ['generic'], 'flight', ['limestone'], [1.124, 3.072, 1.6], 6530, ['ADK2013'], 'Rise and going follow the modern general-access class'),
  part('stair.winder', 'flight', 'Quarter-turn stair with winders', 'createStair', { type: 'winder', width: 1, height: 2.2, material: 'oak' }, [1500, null], ['western_european'], 'winder', ['oak'], [2.051, 2.309, 3.28], 2860, ['ADK2013'], 'Going checked on the walking line'),

  part('rail.classical', 'stone', 'Turned stone balustrade', 'createBalustrade', { style: 'classical' }, [1450, null], ['italian', 'western_european'], 'renaissance', ['limestone'], [2.4, 0.29, 0.92], 870, ['ASSUMED']),
  part('rail.gothic', 'stone', 'Pierced Gothic parapet', 'createBalustrade', { style: 'gothic' }, [1200, 1540], ['western_european'], 'gothic', ['limestone'], [2.4, 0.24, 0.98], 616, ['ASSUMED']),
  part('rail.iron', 'light', 'Iron bar railing', 'createBalustrade', { style: 'iron' }, [1700, null], ['western_european', 'american'], 'georgian', ['castIron', 'wroughtIron'], [2.408, 0.048, 1.07], 121, ['ASSUMED']),
  part('rail.japanese', 'light', 'Timber railing with upswept ends', 'createBalustrade', { style: 'japanese' }, [700, null], ['japanese', 'chinese'], 'shoin', ['cypress'], [2.75, 0.09, 0.715], 23.6, ['ASSUMED'], 'Unverified dimensions'),
  part('rail.glass', 'light', 'Frameless glass balustrade', 'createBalustrade', { style: 'glass' }, [1970, null], ['international'], 'high_tech', ['sodaGlass', 'steel'], [2.4, 0.07, 1.083], 269, ['ASSUMED']),

  part('roof.king_post_truss', 'timber', 'King-post truss', 'createTruss', { type: 'king_post' }, [-200, null], ['roman', 'western_european'], 'carpentry', ['oak'], [6, 0.212, 2.041], 529, ['ASSUMED']),
  part('roof.hammerbeam_truss', 'timber', 'Hammerbeam truss', 'createTruss', { type: 'hammerbeam', size: 0.24 }, [1290, 1600], ['english'], 'perpendicular', ['oak'], [6.228, 0.281, 6.334], 1230, ['ASSUMED']),
  part('roof.gable', 'covered', 'Tiled gable roof with rafters', 'createRoof', { type: 'gable' }, [-700, null], ['western_european', 'greek', 'roman'], 'vernacular', ['earthenware', 'oak'], [5.3, 4.801, 2.216], 3820, ['ASSUMED']),
  part('roof.lean_to', 'covered', 'Lean-to roof with rafters', 'createRoof', { type: 'lean_to' }, [-2000, null], ['generic'], 'vernacular', ['earthenware', 'oak'], [5.2, 4.35, 1.573], 3230, ['ASSUMED']),
  part('roof.hipped', 'covered', 'Hipped roof with jack rafters', 'createRoof', { type: 'hipped' }, [-200, null], ['western_european'], 'vernacular', ['slateStone', 'oak'], [5.959, 4.959, 1.898], 4400, ['ASSUMED']),
  part('roof.curved_eave', 'covered', 'East Asian roof with upswept eaves', 'createRoof', { type: 'curved_eave' }, [600, null], ['chinese', 'japanese', 'korean'], 'dougong', ['earthenware', 'cypress'], [7.277, 6.277, 2.719], 10200, ['SIHEYUAN'], 'Curvature unverified'),
  part('roof.flat_parapet', 'covered', 'Flat roof behind a parapet', 'createRoof', { type: 'flat_parapet' }, [1870, null], ['american', 'international'], 'modernist', ['brick', 'limestone'], [5.08, 4.08, 1.2], 16500, ['ASSUMED']),
  part('roof.sawtooth', 'iron', 'Saw-tooth roof with north lights', 'createRoof', { type: 'sawtooth', width: 7.2, depth: 5 }, [1850, 1960], ['british', 'american', 'western_european'], 'industrial', ['castIron', 'sodaGlass', 'slateStone'], [7.297, 5, 1.438], 12100, ['SAWTOOTH']),
  part('roof.train_shed', 'iron', 'Glazed iron train-shed bay', 'createRoof', { type: 'train_shed', width: 9, depth: 5 }, [1850, 1914], ['british', 'western_european'], 'industrial', ['wroughtIron', 'sodaGlass'], [10.028, 5.018, 5.529], 9870, ['ST_PANCRAS']),
  part('roof.cloister_walk', 'covered', 'Cloister walk with paired shafts', 'createCoveredWalk', { style: 'cloister' }, [1050, 1300], ['western_european'], 'romanesque', ['limestone', 'oak', 'earthenware'], [5.33, 2.703, 4.29], 10900, ['FONTENAY'], 'Unverified bay proportions'),
  part('roof.pergola', 'timber', 'Garden pergola on stone posts', 'createPergola', {}, [-200, null], ['roman', 'italian', 'western_european'], 'garden', ['oak', 'limestone'], [6.54, 2.9, 2.815], 4760, ['ASSUMED']),
], { sources: ARCH_SOURCES });
