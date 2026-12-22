/**
 * Variant rows of the hung fixtures. Sizes and weights exclude the chain or rod above the
 * fixture, as museum records do. `rec` masses were weighed, `spec` published by the maker, `est`
 * and `calc` are derived here and stay marked as such.
 */

export const LIGHT_FIXTURE_SOURCES = Object.freeze({
  MET_2002_483_7: 'The Metropolitan Museum of Art, 2002.483.7, polycandelon with crosses, 500-700',
  MET_91_1_1539: 'The Metropolitan Museum of Art, 91.1.1539, mosque lamp, 14th century',
  MET_1974_214_1: 'The Metropolitan Museum of Art, 1974.214.1a-ii, leaded glass chandelier, ca. 1900-1910',
  VAM_5990_1857: 'Victoria and Albert Museum, 5990-1857, wrought-iron chandelier, 1450-1500 (dimensions and weight)',
  VAM_2398_1855: 'Victoria and Albert Museum, 2398-1855, latten chandelier, 1480-1520 (dimensions and weight without chain)',
  VAM_133_1897: 'Victoria and Albert Museum, 133:1 to 27-1897, brass chandelier, 1732 (dimensions, total and branch weights)',
  VAM_169_1907: 'Victoria and Albert Museum, 169-1907, brass church chandelier, 1690-1710 (739 kg, upper end of the type)',
  VAM_C_5_1931: 'Victoria and Albert Museum, C.5:1-1931, cut-glass chandelier, 1760-65 (width and weight)',
  VAM_M_38_1992: 'Victoria and Albert Museum, M.38-1992, copper leaf lamp, designed 1958 (dimensions)',
  VAM_CIRC_487_1970: 'Victoria and Albert Museum, CIRC.487-1970, press-moulded glass light fitting, 1930-1940',
  VAM_CIRC_380_1963: 'Victoria and Albert Museum, CIRC.380-1963, fluorescent light, 1963 (length)',
  MOTH_7_1996: 'Museum of the Home, London, 7/1996-1, gasolier, ca. 1845 (dimensions)',
  LOBMEYR_MET: 'J. & L. Lobmeyr, Met Auditorium series, product information (design 1963; diameter, height, lamps, weight)',
  AKARI_SIZES: 'Published sizes of the Akari spherical paper lanterns (diameters 0.45 to 1.20 m)',
  SLV_RING_90: 'SLV, Medo Ring 90, data sheet (diameter, height, weight, lumens, colour temperature)',
});

function row(key, { size, kg, band = null, src, basis = 'rec', form, body, more = [], ...rest }) {
  const [value, massBasis, massSrc = 'DESIGN'] = kg;
  const spread = band || (massBasis === 'rec' || massBasis === 'spec' ? [0.85, 1.15] : [0.6, 1.5]);
  return {
    id: `chandelier.${key}`, family: 'chandelier', ...(form ? { form } : {}), factory: 'createHangingLight', options: { variant: key }, status: 'original', src: [src, ...more],
    dims: { w: size[0], d: size[1], h: size[2], basis, src },
    mass: { value, lo: value * spread[0], hi: value * spread[1], basis: massBasis, src: massSrc },
    // Chain, hook, candles and flames stay out of the weight, as in the records.
    body: { ...body, mesh: { canopy: { mode: 'skip' }, line: { mode: 'skip' }, wax: { mode: 'skip' }, wick: { mode: 'skip' }, flame: { mode: 'skip' }, skin: { mode: 'skip' }, lamp: { mode: 'shell', material: 'sodaGlass', thickness: 0.0008 }, ...body.mesh } },
    ...rest,
  };
}

export const LIGHT_ROWS = [
  row('polycandelon', {
    label: 'Polycandelon, eight glass oil lamps in a pierced disc', eraStart: 500, eraEnd: 900, culture: ['byzantine'], style: 'byzantine', region: 'mediterranean', form: 'pendant',
    size: [0.265, 0.265, 0.33], kg: [1.05, 'calc'], src: 'MET_2002_483_7', materials: ['bronze', 'sodaGlass'],
    body: { mesh: { plate: { material: 'bronze' }, stay: { material: 'bronze' }, lamp: { material: 'sodaGlass' }, oil: { density: 915 } }, fallback: 'bronze' },
    note: 'The record measures the metal with its chain (0.355 m); the glass lamps are lost and are restored here.',
  }),
  row('iron_ring', {
    label: 'Wrought-iron candle ring with leaf cresting', eraStart: 1400, eraEnd: 1600, culture: ['german'], style: 'gothic', region: 'germany', form: 'metal',
    size: [0.46, 0.496, 0.974], kg: [10.72, 'rec', 'VAM_5990_1857'], src: 'VAM_5990_1857', materials: ['wroughtIron'], body: { fallback: 'wroughtIron' },
  }),
  row('cross_beam', {
    label: 'Timber cross with iron candle cups', eraStart: 1000, eraEnd: 1650, culture: ['english', 'north_european'], style: 'medieval', region: 'northern_europe', form: 'metal', basis: 'assumed',
    size: [1.12, 1.12, 0.65], kg: [14.8, 'calc'], src: 'ASSUMED', status: 'reconstruction', materials: ['oak', 'wroughtIron'],
    body: { mesh: { beam: { material: 'oak' }, strap: { material: 'wroughtIron', fill: 0.25 } }, fallback: 'wroughtIron' },
    note: 'No measured example was found; size and section are working assumptions.',
  }),
  row('latten_branch', {
    label: 'Two-tier latten branch chandelier', eraStart: 1450, eraEnd: 1550, culture: ['german', 'flemish'], style: 'gothic', region: 'germany', form: 'metal',
    size: [0.8, 0.86, 0.981], kg: [19.78, 'rec', 'VAM_2398_1855'], src: 'VAM_2398_1855', materials: ['brass'], body: { mesh: { stem: { material: 'brass', fill: 0.5 } }, fallback: 'brass' },
  }),
  row('brass_ball', {
    label: 'Ball-stem brass chandelier of the Dutch type, two tiers of twelve', eraStart: 1640, eraEnd: 1780, culture: ['dutch', 'english'], style: 'baroque', region: 'low_countries', form: 'metal',
    size: [1.3, 1.3, 1.28], kg: [57.58, 'rec', 'VAM_133_1897'], src: 'VAM_133_1897', more: ['VAM_169_1907'], materials: ['brass'],
    body: { mesh: { stem: { material: 'brass', fill: 0.364 }, globe: { material: 'brass', fill: 0.035 } }, fallback: 'brass' },
    note: 'Dimensions and weights of a weighed English example of the Dutch form; church versions reach 2.6 m and 739 kg.',
  }),
  row('cut_crystal', {
    label: 'Cut-glass chandelier with drops and bead swags', eraStart: 1755, eraEnd: 1830, culture: ['english'], style: 'rococo', region: 'england', form: 'glass',
    size: [1.47, 1.47, 1.56], kg: [68, 'rec', 'VAM_C_5_1931'], src: 'VAM_C_5_1931', materials: ['leadGlass', 'steel'],
    body: { mesh: { rod: { material: 'steel' }, stem: { material: 'leadGlass', fill: 0.73 }, arm: { material: 'leadGlass' }, pan: { material: 'leadGlass' }, pear: { material: 'leadGlass' }, swag: { material: 'leadGlass' }, drop: { material: 'leadGlass' } }, fallback: 'leadGlass' },
    note: 'Width and weight are recorded; the height and the number of arms are read from the photograph.',
  }),
  row('mosque_lamp', {
    label: 'Enamelled glass mosque lamp on chains', eraStart: 1250, eraEnd: 1500, culture: ['mamluk'], style: 'mamluk', region: 'egypt', form: 'pendant',
    size: [0.24, 0.224, 0.768], kg: [2.3, 'calc'], src: 'MET_91_1_1539', materials: ['sodaGlass', 'brass'],
    body: { mesh: { glass: { material: 'sodaGlass' }, enamel: { mode: 'skip' }, loop: { material: 'sodaGlass' }, stay: { material: 'brass' }, oil: { material: 'copper' } }, fallback: 'sodaGlass' },
    note: 'The lamp itself is 0.318 m high; the rest of the height is its three chains.',
  }),
  row('gasolier', {
    label: 'Five-arm gasolier with open burners and globes', eraStart: 1840, eraEnd: 1900, culture: ['english'], style: 'victorian', region: 'england', form: 'metal',
    size: [0.84, 0.82, 0.87], kg: [10.9, 'calc'], src: 'MOTH_7_1996', materials: ['brass', 'sodaGlass'],
    body: { mesh: { stem: { material: 'brass', fill: 0.22 }, collar: { material: 'brass', fill: 0.25 }, branch: { material: 'brass', fill: 0.45 }, burner: { material: 'brass', fill: 0.4 }, globe: { material: 'sodaGlass' } }, fallback: 'brass' },
    note: 'Hangs on its rigid supply pipe, so it is not free to swing far; arms are tubes.',
  }),
  row('leaded_bowl', {
    label: 'Inverted dome of leaded opalescent glass', eraStart: 1895, eraEnd: 1915, culture: ['american'], style: 'art_nouveau', region: 'new_york', form: 'glass',
    size: [0.521, 0.521, 0.486], kg: [6.8, 'calc'], src: 'MET_1974_214_1', materials: ['sodaGlass', 'lead', 'bronze'],
    body: { mesh: { glass: { material: 'sodaGlass', fill: 0.93 }, came: { material: 'lead' }, stay: { material: 'bronze', fill: 0.6 } }, fallback: 'bronze' },
  }),
  row('deco_tiers', {
    label: 'Stepped octagonal pendant in frosted glass and chrome', eraStart: 1925, eraEnd: 1940, culture: ['french', 'american'], style: 'art_deco', region: 'france', form: 'glass', basis: 'assumed',
    size: [0.424, 0.424, 0.4], kg: [7.9, 'calc'], src: 'ASSUMED', more: ['VAM_CIRC_487_1970'], status: 'reconstruction', materials: ['sodaGlass', 'steel'],
    body: { mesh: { glass: { material: 'sodaGlass' }, cap: { material: 'steel', fill: 0.12 }, fin: { material: 'steel' } }, fallback: 'steel' },
    note: 'A composite of the type; the cited pressed-glass fitting has no recorded size.',
  }),
  row('layered_leaf', {
    label: 'Tiered copper-leaf pendant with a hidden source', eraStart: 1958, eraEnd: null, culture: ['danish'], style: 'mid_century', region: 'denmark', form: 'pendant',
    size: [0.84, 0.84, 0.6], kg: [20.3, 'calc'], src: 'VAM_M_38_1992', materials: ['copper', 'steel'],
    body: { mesh: { leaf: { material: 'copper', fill: 0.6 }, frame: { material: 'steel', fill: 0.4 } }, fallback: 'copper' },
  }),
  row('sputnik', {
    label: 'Starburst of brass rods, lamps and crystal clusters', eraStart: 1957, eraEnd: null, culture: ['austrian', 'american'], style: 'mid_century', region: 'vienna', form: 'metal',
    size: [1.0, 1.0, 0.55], kg: [17, 'spec', 'LOBMEYR_MET'], basis: 'spec', src: 'LOBMEYR_MET', materials: ['brass', 'leadGlass'],
    body: { mesh: { core: { material: 'brass', fill: 0.62 }, ray: { material: 'brass' }, star: { material: 'leadGlass' } }, fallback: 'brass' },
  }),
  row('paper_lantern', {
    label: 'Ribbed paper sphere', eraStart: 1951, eraEnd: null, culture: ['japanese'], style: 'mid_century', region: 'gifu', form: 'paper',
    size: [0.75, 0.75, 0.72], kg: [1.1, 'est'], band: [0.55, 1.7], basis: 'spec', src: 'AKARI_SIZES', materials: ['paper', 'bamboo', 'wroughtIron'],
    body: { mesh: { paper: { material: 'paper', fill: 0.35 }, wire: { material: 'wroughtIron' } }, fallback: 'paper' },
    note: 'Mass is an estimate: a retailer figure of 1.2 kg could not be checked. Paper and bamboo ribs are lumped.',
  }),
  row('enamel_pendant', {
    label: 'Industrial enamelled-steel pendant', eraStart: 1910, eraEnd: null, culture: ['european', 'american'], style: 'industrial', region: 'europe', form: 'pendant', basis: 'assumed',
    size: [0.412, 0.412, 0.31], kg: [3.3, 'calc'], src: 'ASSUMED', status: 'reconstruction', materials: ['steel', 'castIron', 'porcelain'],
    body: { mesh: { dome: { material: 'steel' }, lining: { mode: 'skip' }, fitting: { material: 'castIron', fill: 0.3 } }, fallback: 'steel' },
    note: 'Common factory pattern; no measured example was opened.',
  }),
  row('batten', {
    label: 'Fluorescent batten with angled reflector', eraStart: 1940, eraEnd: null, culture: ['british', 'american'], style: 'industrial', region: 'britain',
    size: [1.37, 0.197, 0.11], kg: [3.9, 'calc'], src: 'VAM_CIRC_380_1963', materials: ['steel', 'sodaGlass'],
    body: { mesh: { spine: { material: 'steel', fill: 0.085 }, wing: { material: 'steel', fill: 0.25 }, holder: { material: 'polycarbonate' } }, fallback: 'steel' },
    note: 'Only the length is recorded; section and weight, with its ballast, are assumed.',
  }),
  row('led_ring', {
    label: 'Thin LED ring on wires', eraStart: 2012, eraEnd: null, culture: ['international'], style: 'contemporary', region: 'germany', form: 'ring',
    size: [0.9, 0.9, 0.08], kg: [8.49, 'spec', 'SLV_RING_90'], basis: 'spec', src: 'SLV_RING_90', materials: ['aluminium', 'acrylic'],
    body: { mesh: { ring: { material: 'aluminium', fill: 0.38 }, diffuser: { material: 'acrylic' } }, fallback: 'aluminium' },
  }),
];
