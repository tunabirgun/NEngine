/**
 * NEngine Signs (1:1 Metres)
 *
 * Shop, street and trade signs by period and place: body, lettering, emblem, mounting and wear.
 *
 *   createSign(K, wall, { variant: 'gilded_fascia', text: 'Ironmonger', years: 40, x, y, z, yaw })
 *
 * The origin is the centre of the sign on the wall plane and the sign faces local +Z; standing signs
 * have their origin on the ground. Sizes, colours, faces and wording are options, so a new culture is
 * a row of data (`registerSign`), often with its own face or emblem. Wording is the caller's: rows
 * carry a trade word, never a business.
 */

import { uid, expose } from '../common.js';
import { bodySpec } from '../bodies.js';
import { defineVariants, designRow } from '../physical.js';
import { tagProp } from '../../validation/spatial_tags.js';
import { createSheetAtlas } from './atlas.js';
import { evalAgeing } from './ageing.js';
import { missingGlyphs } from './lettering.js';
import { SIGN_BODIES as SHOP_BODIES } from './sign_bodies.js';
import { CRAFT_BODIES } from './sign_crafts.js';
import { missingStrokes } from './brush_lettering.js';
import { mountPoints } from './fixings.js';

/** Every builder of a sign, by key. */
export const SIGN_BODIES = Object.freeze({ ...SHOP_BODIES, ...CRAFT_BODIES });

const WOOD = { material: { 'sheet.matte': { material: 'pine' }, 'sheet.metal': { material: 'steel' } }, fallback: 'pine' };
const SHEET = { material: { 'sheet.matte': { material: 'steel', fill: 0.09 }, 'sheet.metal': { material: 'aluminium', fill: 0.4 } }, fallback: 'steel' };
const BOX = { material: { 'sheet.matte': { material: 'aluminium', fill: 0.055 }, 'sheet.metal': { material: 'aluminium', fill: 0.12 } }, fallback: 'aluminium' };
const SHUTTER = { material: { 'sheet.matte': { material: 'steel', fill: 0.05 }, 'sheet.metal': { material: 'steel', fill: 0.03 } }, fallback: 'steel' };
const STONE = { material: { 'sheet.matte': { material: 'limestone' }, 'sheet.metal': { material: 'steel' } }, fallback: 'limestone' };
const TILE = { material: { 'sheet.matte': { material: 'brick' }, 'sheet.metal': { material: 'steel' } }, fallback: 'brick' };

// key: body, how it is held, finish, physical form, period, places, materials, defaults
const ROWS = {
  tin_board: ['tinSign', 'screwed', 'oil_paint_tin', 'board', [1850, null], ['european', 'levantine', 'american'], ['steel'], SHEET, 'Hand-painted tin sheet on battens', { text: 'Greengrocer', mark: 'apple', ground: '#CFC19C', ink: '#24452C', accent: '#8E3026', weight: 0.1 }],
  gilded_fascia: ['timberFascia', 'screwed', 'oil_paint_timber', 'board', [1820, 1950], ['english', 'french', 'ottoman'], ['pine'], WOOD, 'Moulded timber fascia with shaded gold letters', { text: 'IRONMONGER' }],
  raised_wood: ['woodLetters', 'screwed', 'oil_paint_timber', 'board', [1880, null], ['european', 'american'], ['pine'], WOOD, 'Letters sawn from wood on a board', { text: 'JOINER' }],
  metal_letters: ['metalLetters', 'screwed', 'cast_metal', 'board', [1920, null], ['european', 'american'], ['aluminium', 'steel'], SHEET, 'Metal letters on studs', { text: 'TAILOR' }],
  light_box: ['lightBox', 'screwed', 'acrylic', 'box', [1955, null], ['european', 'american', 'asian'], ['aluminium', 'acrylic'], BOX, 'Aluminium light box with acrylic panels', { text: 'Salon', face: 'script', cap: 0.24, sub: 'HAIR AND BEAUTY', subCap: 0.09, band: '#6B2E46', ink: '#7A1F3C', mark: 'comb', markSize: 0.5, markAt: 0.36, markSide: 'right' }],
  vinyl_banner: ['vinylBanner', 'screwed', 'vinyl_print', 'board', [1990, null], ['european', 'levantine', 'asian'], ['steel'], SHEET, 'Printed vinyl laced to a steel frame', { text: 'Market', sub: 'OPEN ALL DAY', subFace: 'grotesque', ground: '#C4962A', ground2: '#D5AF4C', ink: '#86201D', outline: '#EFE2C2', band: '#962420', subInk: '#F3E6C4' }],
  hanging_blade: ['bladeSign', 'bracket', 'oil_paint_timber', 'blade', [1600, null], ['english', 'german', 'french'], ['oak', 'wroughtIron'], WOOD, 'Painted board hung from an iron bracket', { text: 'KEYS', mark: 'key', ground: '#234E78', ink: '#F0E6C8', w: 0.6, h: 0.72 }],
  round_blade: ['bladeSign', 'bracket', 'oil_paint_timber', 'blade', [1700, null], ['english', 'german', 'levantine'], ['oak', 'wroughtIron'], WOOD, 'Round trade emblem on a bracket', { round: true, w: 0.6, h: 0.6, mark: 'teaGlass', ground: '#6E211D', ink: '#E2CD9C' }],
  guild_blade: ['bladeSign', 'bracket', 'oil_paint_timber', 'blade', [1500, null], ['german', 'austrian', 'alsatian'], ['oak', 'wroughtIron'], WOOD, 'Guild sign with blackletter under an emblem', { text: 'Bäckerei', face: 'blackletter', mark: 'pretzel', ground: '#5A3420', ink: '#E8CF92', w: 0.84, h: 0.72, cap: 0.13 }],
  vertical_strip: ['verticalStrip', 'screwed', 'oil_paint_tin', 'board', [1920, null], ['european', 'levantine', 'american'], ['steel'], SHEET, 'Narrow strip with the word running down', { text: 'BREAD' }],
  brass_plate: ['brassPlate', 'screwed', 'cast_metal', 'plate', [1750, null], ['english', 'european'], ['brass'], { material: { 'sheet.metal': { material: 'brass', fill: 0.3 }, 'sheet.matte': { material: 'brass', fill: 0.3 } }, fallback: 'brass' }, 'Engraved brass door plate', { text: 'Notary', sub: 'FIRST FLOOR' }],
  glass_gilding: ['glassLettering', 'adhered', 'gilding', 'painted', [1850, null], ['english', 'american', 'french'], ['sodaGlass'], WOOD, 'Lettering on the back of a pane', { lines: [{ text: 'Pharmacy', face: 'script', cap: 0.22, ink: '#E2C06A', rule: true }, { text: 'PRESCRIPTIONS', face: 'condensed', cap: 0.11, ink: '#E8E1CF' }] }],
  neon_tube: ['neonSign', 'screwed', 'acrylic', 'box', [1912, null], ['american', 'french', 'european'], ['steel', 'sodaGlass'], BOX, 'Bent glass tube on a dark tray', { text: 'CAFÉ' }],
  chalk_board: ['chalkBoard', 'standing', 'bare_timber', 'standing', [1850, null], ['european'], ['pine', 'slateStone'], WOOD, 'Folding slate with chalk prices', { text: 'Today', rows: [['Soup', '4'], ['Bread', '2'], ['Coffee', '3']] }],
  taped_notice: ['paperNotice', 'adhered', 'paper', 'painted', [1940, null], ['european'], ['paper'], WOOD, 'Sheet of paper held with tape', { lines: [{ text: 'TO LET', face: 'grotesque', cap: 0.055, wobble: 0, ink: '#8E211B' }, { text: 'ask next door', cap: 0.034 }] }],
  palimpsest: ['layeredSign', 'screwed', 'oil_paint_timber', 'board', [1900, null], ['european', 'levantine'], ['pine', 'steel'], WOOD, 'New plate over an older painted name', { old: { ground: '#345E58', ink: '#1C3632', face: 'slab', text: 'HABERDASHER' }, fresh: { w: 0.98, h: 0.29, x: 0.36, text: 'BARBER', face: 'fatserif', ink: '#8E2727', stripe: '#8E2727', ground: '#DDD6C2' } }],
  plastic_plate: ['vinylPlate', 'screwed', 'cut_vinyl', 'plate', [1970, null], ['european', 'american', 'asian'], ['acrylic'], { fallback: 'acrylic' }, 'Flat plastic board, the cheapest new sign', { text: 'FOR SALE', sub: 'BY OWNER' }],
  wall_advert: ['wallAdvert', 'adhered', 'masonry_paint', 'painted', [1850, 1970], ['european', 'american', 'mexican'], ['plaster'], WOOD, 'Advertisement painted on a wall', { lines: [{ text: 'COAL', face: 'slab', cap: 0.34, ink: '#5B2A22' }, { text: 'WOOD AND COKE', face: 'condensed', cap: 0.22, ink: '#33463F' }], ground: '#D8C48C' }],
  rotulo: ['wallAdvert', 'adhered', 'masonry_paint', 'painted', [1930, null], ['mexican', 'latin_american'], ['plaster'], WOOD, 'Sign-painter\'s wall lettering, bright and shaded', { w: 2.4, h: 1.2, lines: [{ text: 'Panadería', face: 'script', cap: 0.32, ink: '#9A2A3A' }, { text: 'PAN DULCE Y CAFÉ', face: 'condensed', cap: 0.2, ink: '#1E4F7A' }], ground: '#E6C34E' }],
  street_plate: ['streetPlate', 'screwed', 'enamel', 'plate', [1850, null], ['european'], ['steel'], SHEET, 'Enamelled street name plate', { text: 'MILL LANE' }],
  street_plate_french: ['streetPlate', 'screwed', 'enamel', 'plate', [1847, null], ['french'], ['steel'], SHEET, 'Blue French street plate with a green rim, kind of street first', { text: 'des Tanneurs', sub: 'RUE', kindFirst: true, ground: '#1D3F78', rim: '#3E7A5A', face: 'condensed', w: 0.7, h: 0.36 }],
  street_plate_banded: ['streetPlate', 'screwed', 'enamel', 'plate', [2000, null], ['turkish'], ['steel'], SHEET, 'Oxblood plate over a turquoise strip', { text: 'ÇINARLI', sub: 'SOKAĞI', ground: '#7A2A2E', foot: '#4FA7B4', ink: '#F4F0E6' }],
  name_tiles: ['glazedTiles', 'built_in', 'glazed_tile', 'plate', [1700, null], ['portuguese', 'spanish'], ['earthenware'], TILE, 'Name painted on glazed tiles', { text: 'Rua do Poço' }],
  mosaic_name: ['tileLettering', 'built_in', 'glazed_tile', 'plate', [1890, null], ['american', 'ottoman', 'european'], ['earthenware'], TILE, 'Name laid in small tiles', { text: 'BATHS' }],
  enamel_trade: ['enamelPlate', 'screwed', 'enamel', 'plate', [1880, 1970], ['english', 'french', 'german'], ['steel'], SHEET, 'Vitreous enamel trade plate', { text: 'WATCHES', mark: 'clock', markSize: 0.62, w: 0.96, h: 0.4 }],
  enamel_oval: ['enamelPlate', 'screwed', 'enamel', 'plate', [1880, 1970], ['french', 'german', 'czech'], ['steel'], SHEET, 'Oval enamel plate', { oval: true, text: 'Knihařství', face: 'script', cap: 0.09, w: 0.86, h: 0.5, ground: '#7A2A26' }],
  awning_text: ['valanceText', 'adhered', 'oil_paint_timber', 'painted', [1850, null], ['european', 'american'], ['cotton'], WOOD, 'Lettering on an awning valance', { text: 'BREAD · MILK', ground: '#2C6247' }],
  plank: ['plankSign', 'hung', 'bare_timber', 'board', [1700, null], ['european', 'levantine'], ['oak'], WOOD, 'Plank on a cord over a nail', { text: 'Antiques', cap: 0.09 }],
  hanging_board: ['hangingBoard', 'hung', 'bare_timber', 'board', [1650, null], ['japanese'], ['cedar'], WOOD, 'Upright board under an eave; pass a registered face for kanji or kana', { text: 'SOBA' }],
  cross_box: ['crossBox', 'bracket', 'acrylic', 'box', [1960, null], ['french', 'spanish', 'european'], ['aluminium', 'acrylic'], BOX, 'Plain cross-shaped light box', { text: '' }],
  barber_pole: ['barberPole', 'bracket', 'enamel', 'blade', [1800, null], ['english', 'american', 'european'], ['pine', 'steel'], { material: { 'sheet.matte': { material: 'pine' }, 'sheet.metal': { material: 'steel', fill: 0.12 } }, fallback: 'pine' }, 'Striped pole', { text: '' }],
  crate: ['crateBoard', 'standing', 'bare_timber', 'standing', [1900, null], ['european', 'levantine'], ['poplar'], WOOD, 'Slatted crate with a stencilled word', { text: 'LEMONS', mark: 'lemon' }],
  cut_vinyl: ['vinylWindow', 'adhered', 'cut_vinyl', 'painted', [1983, null], ['european', 'american', 'asian'], ['acrylic'], WOOD, 'Cut film in several styles on one pane', { lines: [{ text: 'HABERDASHER', face: 'fatserif', cap: 0.12, ink: '#D8D2C2' }, { text: 'buttons and thread', face: 'script', cap: 0.09, ink: '#E0B93A' }] }],
  painted_shutter: ['paintedShutter', 'built_in', 'oil_paint_tin', 'shutter', [1930, null], ['levantine', 'spanish', 'latin_american'], ['steel'], SHUTTER, 'Rolled-down shutter with the trade across its slats', { text: 'Upholsterer', panel: '#2B4F63' }],
  price_board: ['priceBoard', 'hung', 'oil_paint_tin', 'board', [1920, null], ['european', 'levantine'], ['steel'], SHEET, 'Board with loose number cards', { text: 'FISH', rows: [['Sardine', '12'], ['Mackerel', '15'], ['Hake', '26']] }],
  sticker_layers: ['stickerLayers', 'adhered', 'paper', 'painted', [1980, null], ['european', 'levantine', 'latin_american'], ['paper'], WOOD, 'Layers of trade stickers', { text: '' }],
  lintel: ['lintelInscription', 'built_in', 'carved_stone', 'stone', [-500, null], ['european', 'levantine'], ['limestone'], STONE, 'Cut inscription over a door', { text: 'MDCCCXII' }],
  brushed_tin: ['brushedTin', 'screwed', 'oil_paint_tin', 'board', [1880, null], ['european', 'levantine', 'american'], ['steel'], SHEET, 'Tin painted with a flat brush, picture beside the name', { picture: 'produce', lines: [{ text: 'GREENGROCER', hand: 'quick', shade: '#A9C9B2', shadeFrom: 0.36 }], side: [{ text: 'FRUIT', hand: 'quick', ink: '#1F5E37', size: 1.5 }, { text: 'VEGETABLES', hand: 'quick', ink: '#24507E' }] }],
  script_panel: ['brushedTin', 'screwed', 'oil_paint_tin', 'board', [1950, null], ['european', 'levantine'], ['steel'], SHEET, 'Workshop panel in two fields, joined script on the first', { h: 0.4, ground: '#EFE7D0', accent: '#1D2A33', arrow: '#E2AA2B', picture: 'compass', split: 0.62, ink: '#931A15', lines: [{ text: 'Corner Shop', hand: 'script', edge: '#F6EFD9', shade: '#1D2A33', shadeBy: [0.06, 0.055], rise: 0.08 }], side: [{ text: 'GROCERIES' }, { text: 'COLD CUTS', ink: '#B3231C' }] }],
  domed_enamel: ['domedEnamel', 'screwed', 'enamel', 'plate', [1900, 1975], ['european', 'levantine'], ['steel'], SHEET, 'Domed enamel plate with stencilled letters', { lines: [{ text: 'BREAD', hand: 'square', size: 2.4 }, { text: 'BAKED DAILY', hand: 'square', ink: '#F3C24A' }] }],
  ridged_glass: ['ridgedGlass', 'screwed', 'gilding', 'board', [1860, null], ['english', 'american', 'levantine'], ['sodaGlass', 'brass'], { material: { 'sheet.metal': { material: 'sodaGlass', fill: 0.35 }, 'sheet.matte': { material: 'steel' } }, fallback: 'sodaGlass' }, 'Black glass gilded from behind, letters with a ridge', { text: 'COFFEE', face: 'slabnarrow', sub: 'ROASTED HERE' }],
  film_panel: ['filmPanel', 'screwed', 'cut_vinyl', 'board', [1985, null], ['european', 'levantine', 'asian'], ['aluminium'], SHEET, 'Aluminium panel with letters cut from film', { picture: 'key', lines: [{ text: 'KEYS CUT' }], side: [{ text: 'WHILE YOU WAIT' }] }],
  shaped_blade: ['shapedBlade', 'bracket', 'oil_paint_tin', 'blade', [1700, null], ['english', 'german', 'levantine'], ['steel', 'wroughtIron'], SHEET, 'Board of any outline on an iron arm', { picture: 'teaGlass', lines: [{ text: 'TEA', hand: 'square', shade: '#B9C4C4', size: 1.6 }, { text: 'AND COFFEE', hand: 'square', ink: '#1C3A5E' }] }],
  district_plate: ['districtPlate', 'screwed', 'enamel', 'plate', [2000, null], ['turkish'], ['steel'], SHEET, 'City street plate with house numbers over a district band', { text: 'ÇINARLI', sub: 'SOKAĞI', numbers: ['1', '19'], foot: { over: 'YENİ MAHALLE', text: 'MERKEZ', ink: '#17383C' } }],
  house_number: ['houseNumber', 'screwed', 'enamel', 'plate', [1950, null], ['turkish', 'european'], ['steel'], { material: { 'sheet.matte': { material: 'steel', fill: 0.16 }, 'sheet.metal': { material: 'steel', fill: 0.3 } }, fallback: 'steel' }, 'Pressed house number', { text: '12', face: 'plate' }],
  hand_prices: ['handPrices', 'screwed', 'oil_paint_timber', 'board', [1900, null], ['european', 'levantine'], ['pine'], WOOD, 'Prices painted by the owner in a wooden frame', { rowHand: 'homemade', rows: [['TEA', '25'], ['COFFEE', '60'], ['BREAD RING', '30']] }],
  window_brush: ['windowBrush', 'adhered', 'oil_paint_timber', 'painted', [1850, null], ['european', 'levantine', 'american'], ['sodaGlass'], WOOD, 'Lettering brushed on a window', { lines: [{ text: 'Tailor', hand: 'script', size: 1.7 }, { text: 'ALTERATIONS', hand: 'square', ink: '#E2BE74' }] }],
  felt_card: ['feltCard', 'adhered', 'paper', 'painted', [1960, null], ['european', 'levantine'], ['paper'], WOOD, 'Card in felt pen, held with tape', { lines: [{ text: 'BACK AT', size: 0.8 }, { text: '14:30', ink: '#A2261D' }] }],
  tray_sign: ['traySign', 'hung', 'oil_paint_tin', 'board', [1900, null], ['levantine', 'european'], ['copper'], { material: { 'sheet.metal': { material: 'copper', fill: 0.12 } }, fallback: 'copper' }, 'Old tray hung by its rim', { lines: [{ text: 'OLD', size: 0.8 }, { text: 'THINGS' }, { text: 'BOUGHT', size: 0.8 }] }],
};

// Default size [w, d, h] in metres and mass in kilograms, measured from the default geometry of each row.
const MEASURED = {
  tin_board: [1.6, 0.06, 0.42, 9.76],
  gilded_fascia: [2.07, 0.141, 0.583, 22.7],
  raised_wood: [2, 0.089, 0.42, 12.9],
  metal_letters: [2, 0.108, 0.36, 20.4],
  light_box: [2.03, 0.191, 1.28, 29.6],
  vinyl_banner: [2.08, 0.09, 0.65, 10.4],
  hanging_blade: [0.05, 0.748, 0.84, 10.4],
  round_blade: [0.05, 0.748, 0.72, 8.29],
  guild_blade: [0.05, 0.988, 0.84, 13.5],
  vertical_strip: [0.32, 0.072, 1.6, 12.3],
  brass_plate: [0.46, 0.046, 0.3, 4.26],
  glass_gilding: [1, 0.001, 0.6, 0.314],
  neon_tube: [0.914, 0.119, 1.033, 3.45],
  chalk_board: [0.612, 0.408, 0.953, 4.65],
  taped_notice: [0.34, 0.001, 0.46, 0.102],
  palimpsest: [2.1, 0.083, 0.46, 14.5],
  plastic_plate: [1.2, 0.045, 0.34, 5.84],
  wall_advert: [2, 0.001, 1.4, 1.46],
  rotulo: [2.4, 0.001, 1.2, 1.51],
  street_plate: [0.62, 0.042, 0.27, 1.19],
  street_plate_french: [0.7, 0.042, 0.36, 1.79],
  street_plate_banded: [0.62, 0.042, 0.27, 1.19],
  name_tiles: [0.7, 0.012, 0.28, 4.47],
  mosaic_name: [1.7, 0.016, 0.44, 22.7],
  enamel_trade: [0.96, 0.048, 0.4, 3.81],
  enamel_oval: [0.86, 0.048, 0.5, 3.33],
  awning_text: [2, 0.001, 0.16, 0.167],
  plank: [0.7, 0.066, 0.422, 2.1],
  hanging_board: [0.52, 0.13, 1.524, 8.29],
  cross_box: [0.12, 0.788, 0.62, 3.97],
  barber_pole: [0.175, 0.257, 0.885, 6.98],
  crate: [0.56, 0.38, 0.3, 3.02],
  cut_vinyl: [1.1, 0.001, 1, 0.575],
  painted_shutter: [1.69, 0.17, 2.3, 43.7],
  price_board: [0.72, 0.066, 1.076, 9.53],
  sticker_layers: [0.7, 0.001, 0.9, 0.247],
  lintel: [1.4, 0.12, 0.375, 128],
  brushed_tin: [1.9, 0.0593, 0.38, 6.45],
  script_panel: [1.9, 0.0593, 0.4, 6.66],
  domed_enamel: [0.76, 0.048, 0.33, 1.62],
  ridged_glass: [1.24, 0.067, 0.35, 8.93],
  film_panel: [1.95, 0.052, 0.24, 4.71],
  shaped_blade: [0.05, 0.828, 0.68, 7.31],
  district_plate: [0.5, 0.0397, 0.22, 0.626],
  house_number: [0.19, 0.038, 0.14, 0.24],
  hand_prices: [0.54, 0.059, 0.46, 1.81],
  window_brush: [0.8, 0.001, 0.34, 0.0178],
  felt_card: [0.267, 0.0034, 0.188, 0.0392],
  tray_sign: [0.46, 0.0659, 0.517, 2.04],
};

const extra = {};
const specs = Object.fromEntries(Object.entries(ROWS).map(([key, [body, mount, finish, form, era, culture, materials, matter, label, defaults]]) => [key, { body, mount, finish, form, era, culture, materials, matter, label, defaults }]));
const variantRow = (key, s, m) => designRow({ id: `sign.${key}`, family: 'sign', form: s.form, label: s.label, eraStart: s.era[0], eraEnd: s.era[1], culture: s.culture, style: s.style ?? 'vernacular', materials: s.materials, factory: 'createSign', options: { variant: key }, body: s.matter, size: m.slice(0, 3), kg: m[3], range: { w: [m[0] * 0.4, m[0] * 2.5], d: [m[1] * 0.5, m[1] * 2.5], h: [m[2] * 0.4, m[2] * 2.5] }, note: 'A composite period form; dates mark when the way of making it was in general use and are working assumptions.' });

export const SIGN_VARIANTS = defineVariants(Object.keys(specs).filter((k) => MEASURED[k]).map((k) => variantRow(k, specs[k], MEASURED[k])));
export const SIGN_KEYS = Object.freeze(Object.keys(specs));

/**
 * Adds a sign: `{ body, mount, finish, form, era, culture, materials, matter, label, defaults, measured }`. body is a key of
 * `SIGN_BODIES` or a builder of the same shape. measured is `[w, d, h, kg]` at default size. Returns its variant row.
 */
export function registerSign(key, spec) {
  if (Object.hasOwn(specs, key) || Object.hasOwn(extra, key)) throw new RangeError(`registerSign: "${key}" exists already`);
  const table = defineVariants([variantRow(key, { matter: WOOD, ...spec }, spec.measured)]);
  evalAgeing(spec.finish, { years: 1 });
  if (typeof spec.body !== 'function' && !Object.hasOwn(SIGN_BODIES, spec.body)) throw new RangeError(`registerSign: "${key}" names an unknown body`);
  extra[key] = { matter: WOOD, ...spec, row: table[`sign.${key}`] };
  return extra[key].row;
}

/** Mass rules of a variant, for measuring a sign that is not built by `createSign`. */
export const signMatter = (key) => (specs[key] ?? extra[key])?.matter ?? null;

/** Every text of a sign as [face, text, hand]. */
const textsOf = (o) => [[o.face, o.text, o.hand], [o.subFace, o.sub], ...[...(o.lines ?? []), ...(o.side ?? [])].map((l) => [l.face, l.text, l.hand]), ...[o.old, o.fresh].flatMap((q) => (q ? textsOf(q) : [])), ...(o.rows ?? []).flat().map((t) => [o.rowFace, t, o.rowHand]), ...(o.numbers ?? []).map((t) => [o.face, t]), [null, o.foot?.over], [null, o.foot?.text]].filter(([, t]) => t);

/**
 * Builds a sign. Beside the options of its body:
 *
 *   variant              key of `SIGN_KEYS` or of a registered sign
 *   years, sun, rain, salt   exposure since it was made; see `evalAgeing` (default 12, 1, 1, 0)
 *   atlas                a sheet atlas shared by a street; finish it yourself. Without one the sign owns its texture
 *
 * `userData.nx.sign` holds text, mount, finish, wear and `contrast`, the measured WCAG ratio of the lettering
 * against its worn ground, and `margin`, the least distance in metres from the lettering, accents and cedillas
 * included, to the edge of its field or to its next line. `fields` holds the corners of the lettering in the
 * frame of the sign, `[upper left, upper right, lower left]`, one per painted face. All are set once the atlas is finished.
 */
export function createSign(K, parent, opts = {}) {
  const { variant = 'tin_board', atlas: shared = null, years = 12, sun = 1, rain = 1, salt = 0, ...rest } = opts;
  const spec = specs[variant] ?? extra[variant];
  if (!spec) throw new RangeError(`createSign: unknown variant "${variant}" (expected ${SIGN_KEYS.join(', ')})`);
  const o = { ...spec.defaults, ...rest }, name = uid('Sign', opts.name);
  for (const [face, text, hand] of textsOf(o)) if (face || hand) { const lost = face ? missingGlyphs(face, text) : missingStrokes(hand, text); if (lost.length) throw new RangeError(`createSign ${name}: ${face ? 'face' : 'hand'} "${face ?? hand}" cannot set ${lost.map((c) => `"${c}"`).join(', ')}`); }
  const wear = evalAgeing(spec.finish, { years, sun, rain, salt }), wide = Object.hasOwn(CRAFT_BODIES, spec.body) && (o.w ?? MEASURED[variant]?.[0] ?? 2) > 1.5;
  const atlas = shared ?? createSheetAtlas(K, { width: wide ? 2048 : 1024 }); // brush marks need finer pixels than an outline face
  const info = { variant, text: textsOf(o).map(([, t]) => t).join(' / '), mount: spec.mount, finish: spec.finish, years, wear, contrast: null, margin: null, fields: [] };
  atlas.owner = { note: (c, m = null) => { info.contrast = info.contrast === null ? c : Math.min(info.contrast, c); if (m !== null) info.margin = info.margin === null ? m : Math.min(info.margin, m); }, field: (corners) => info.fields.push(corners), root: null };
  const body = typeof spec.body === 'function' ? spec.body : SIGN_BODIES[spec.body];
  const g = body(atlas, parent, { age: wear.age, rain: wear.rain, seed: 1, ...o, wear, name });
  atlas.owner.root = g;
  atlas.owner = null;
  const nx = g.userData.nx || (g.userData.nx = {});
  if (spec.form !== 'painted') { const row = spec.row ?? SIGN_VARIANTS[`sign.${variant}`]; tagProp(g, { id: name, mounted: spec.mount !== 'standing', ...(row ? bodySpec(g, row) : {}) }); }
  info.mounts = ['screwed', 'bracket', 'hung'].includes(spec.mount) ? mountPoints(g).filter((m) => m.normal[2] > 0.99 && m.at[2] < 0.08).map((m) => ({ at: [m.at[0], m.at[1], 0], normal: [0, 0, 1] })) : [];
  info.era = spec.era;
  g.userData.nx = Object.assign(g.userData.nx ?? nx, { sign: info });
  if (!shared) atlas.finish(g);
  return expose(g, {}, {}, { variant, years });
}
