/**
 * NEngine Physical Properties Registry (Pure Data & Mechanics, No Rendering Dependency)
 *
 * SI units and radians throughout: metres, kilograms, seconds, newtons, cd/m^2, kelvin.
 *
 *   1. `SOURCES`, `BASIS`, `LOAD_CASES` — Citation strings, provenance and elasticity test cases
 *   2. `MATERIALS`, `FRICTION`      — Density, gloss, refraction, elasticity, restitution, friction
 *   3. `FAMILY_BANDS`               — Plausible size, mass and bulk-density envelopes per family
 *   4. `*Part`, `composeBody`       — Mass, 3D centre of mass and inertia tensor from parts
 *   5. `tipAngle`, `loadedTip`      — Static and loaded overturning about a support polygon
 *   6. `compoundPendulum`, ...      — Suspended periods, amplitude-dependent air damping
 *   7. `CLOSER_SIZES`, ...          — Hinge inertia, closer moment, and force at the hand
 *   8. `defineVariants`, ...        — `family.variant` rows, their validator, and queries
 *
 * Provenance classes: `rec` recorded on an object or in a measurement, `spec` published by a
 * maker or a standard, `calc` derived from geometry or theory, `est` interpolated from similar
 * recorded objects, `assumed` a working value without a measured source.
 */

export const GRAVITY = 9.80665;
export const AIR_DENSITY = 1.204;

const PI = Math.PI;
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function assertPositive(value, label, fn) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${fn}: ${label} must be finite and positive (got ${value})`);
  }
  return value;
}

function assertFinite(value, label, fn) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${fn}: ${label} must be finite (got ${value})`);
  }
  return value;
}

function assertVec3(v, label, fn) {
  if (!Array.isArray(v) || v.length !== 3 || !v.every(Number.isFinite)) {
    throw new RangeError(`${fn}: ${label} must be three finite numbers`);
  }
  return v;
}

// ── 1. Provenance ────────────────────────────────────────────────────────────

export const BASIS = Object.freeze(['rec', 'spec', 'calc', 'est', 'assumed', 'judged']);
export const LOAD_CASES = Object.freeze([
  'elastic', 'compression', 'indentation', 'sitting person', 'finger press', 'walking foot',
]);

export const SOURCES = Object.freeze({
  ASSUMED: 'Working assumption without a measured source',
  DESIGN: 'Factory default dimensions; a composite period form, not a survey of one object',
  FPL2010: 'Forest Products Laboratory (2010), Wood Handbook, FPL-GTR-190',
  WOODDB: 'Meier, E., The Wood Database, average dried weight records',
  NISTX: 'NIST, X-Ray Mass Attenuation Coefficients, tables 1 and 2 (material densities)',
  ETBSOLID: 'The Engineering ToolBox, Solids: densities',
  ETBMETAL: 'The Engineering ToolBox, Metals and alloys: densities',
  ETBFRIC: 'The Engineering ToolBox, Friction: coefficients for common materials',
  ETBREFR: 'The Engineering ToolBox, Refractive index of common solids',
  ETBMOD: 'The Engineering ToolBox, Young\'s modulus - tensile and yield strength for common materials',
  ETBPOISSON: 'The Engineering ToolBox, Poisson\'s ratio for common materials',
  JOHNSON1985: 'Johnson, K. L. (1985), Contact Mechanics, Cambridge University Press',
  POPOV2010: 'Popov, V. L. (2010), Contact Mechanics and Friction, Springer',
  WANG2026: 'Wang, Y. et al. (2026), Shear wave elastography for assessing rectus femoris stiffness, Front. Bioeng. Biotechnol. 14:1768039',
  MECHELLI2023: 'Mechelli, F. et al. (2023), Clinical utility of ultrasound imaging for measuring anterior thigh thickness, Phys. Ther. 103',
  ISOGAI2022: 'Isogai, K. et al. (2022), Young\'s moduli of subcutaneous tissues and muscles under different loads at the gluteal region, J. Phys. Ther. Sci. 34:777',
  RYU2017: 'Ryu, J. & Jeong, W. K. (2017), Current status of musculoskeletal application of shear wave elastography, Ultrasonography 36(3):185',
  MAY2021: 'May, S., Locke, S. & Kingsley, M. (2021), Reliability of ultrasonographic measurement of muscle architecture of the gastrocnemius, PLoS ONE 16(9):e0258014',
  BREDA2020: 'Breda, S. J. et al. (2020), Patellar tendon stiffness measured with shear-wave elastography, Eur. Radiol. 30',
  ELKAYALI2025: 'El Kayali, M. K. D. et al. (2025), Local soft tissue thickness and alignment in total knee arthroplasty, Arthroplasty 7',
  REMUS2024: 'Remus, R. et al. (2024), Soft tissue material properties based on human abdominal in vivo macro-indenter measurements, Front. Bioeng. Biotechnol. 12:1384062',
  SPARTACUS2021: 'Spartacus, V. et al. (2021), In vivo soft tissue compressive properties of the human hand, PLoS ONE 16(12):e0261008',
  GOSSELIN2015: 'Gosselin, G. & Fagan, M. (2015), Foam pads properties and their effects on posturography, J. NeuroEngineering Rehabil. 12:76',
  GUAN2026: 'Guan, Y. et al. (2026), Enhanced comfort and biomechanical performance of seat cushions via double-layer foam design, Front. Bioeng. Biotechnol.',
  WILDE2004: 'Wilde, T. P. (2004), An Energy Based Model for the Compressive Behavior of Goose Down, M.S. thesis, Georgia Institute of Technology',
  NAUJOKAITYTE2007: 'Naujokaityte, L. & Strazdiene, E. (2007), The effect of finishing upon textile mechanical properties at low loading, Materials Science 13(3):249',
  SZATKOWSKI2025: 'Szatkowski, P. (2025), Chemical modifications of sheep wool fibers and mechanical properties, Materials 18(13):3056',
  MIHAI2022: 'Mihai, A. et al. (2022), Mechanical parameters of leather in relation to technological processing of footwear uppers, Materials 15(15):5107',
  RUBIN1985: 'Rubin, M. (1985), Optical properties of soda lime silica glasses',
  PBVALUES: 'Palmqvist, A., Physically Based: measured values for rendering materials',
  FACTBOOK2006: 'The Physics Factbook (2006), Coefficients of restitution',
  EN1022: 'EN 1022:2018, Furniture seating: determination of stability (load table)',
  EN1154: 'EN 1154:2003, Controlled door closing devices (power-size table)',
  ADA2010: 'US Access Board (2010), ADA Standards, sections 404, 902 and 903',
  ADM2016: 'Approved Document M corrigenda (2016), door opening forces, England',
  BIFMA2006: 'Openshaw, S. & Taylor, E. (2006), Ergonomics and Design (BIFMA guideline values)',
  NKBA: 'National Kitchen & Bath Association, Kitchen Planning Guidelines',
  VAM: 'Victoria and Albert Museum, collection records (dimensions and weights)',
  MET: 'The Metropolitan Museum of Art, collection records (dimensions and weights)',
  MOMA: 'The Museum of Modern Art, collection dataset (dimensions)',
  SMG: 'Science Museum Group, collection records (dimensions and weights)',
  CMA: 'The Cleveland Museum of Art, open access records (dimensions)',
  MAKERS: 'Makers\' published specification sheets for current products',
  SMPTE431: 'SMPTE 431-1 (2006), D-Cinema quality: screen luminance and chromaticity',
  FACEPLATE: 'US Patent 6,459,196 (2002), Cathode-ray tube (faceplate radius convention)',
  CARSON1952: 'Carson, F. T. & Worthington, V. (1952), Stiffness of paper, J. Res. NBS 49',
  JIA2015: 'Jia, P., Andreotti, B. & Claudin, P. (2015), Paper waves in the wind',
  ARORA2006: 'Arora, A. et al. (2006), Study of the damped pendulum',
  LEE2020: 'Lee, K.-R. & Ju, Y.-G. (2020), Resistance coefficients of pendulum motion',
  BAKER1974: 'Baker, R. R. (1974), Temperature distribution inside a burning cigarette, Nature 247',
  RICE1976: 'Rice, R. L. & Scherbak, M. (1976), Burn characteristics of cigars',
  NCI: 'US National Cancer Institute, Cigar smoking and cancer (tobacco mass per cigar)',
  BRADLEY2011: 'Bradley, S. M. & Hernandez, C. R. (2011), Geriatric assistive devices',
  VITRUVIUS: 'Vitruvius, The Ten Books on Architecture, trans. Morgan, M. H. (1914), books III to VI',
  JAANUS: 'JAANUS, Columbia University, "tatami" (mat sizes and thickness)',
  ADK2013: 'Approved Document K (2013), England, stair rise and going, as reproduced by Designing Buildings',
  AC_06690677PDF: "https://www.ias.ac.in/article/fulltext/pram/077/04/0669-0677",
  AC_STIFFNESSHTM: "https://environment.uwe.ac.uk/geocal/soilmech/basic/stiffness.htm",
  ALLSEALSINC_ASTMD1056QUICK: "https://www.allsealsinc.com/ASTM-D1056-Quick-Reference-Guide.html",
  APLUSBE_64: "https://aplusbe.eu/index.php/p/article/download/35/35/64",
  ARXIV_191206481: "https://arxiv.org/pdf/1912.06481",
  ATP_IT_FILES_GETBYID_17294: "https://www.atp.it/files/getbyid/17294",
  CO_INDEXHTML: "https://www.neg.co.jp/en/products/lx-premium/index.html",
  DERGIPARK_ORG_TR_TR_DOWNLOAD_ART: "https://dergipark.org.tr/tr/download/article-file/319763",
  DESIGNERDATA_ACRYLONITRILBU: "https://designerdata.nl/materials/plastics/thermo-plastics/acrylonitril-butadieen-styreen-general-purpose/",
  DESIGNERDATA_LOWDENSITYPOLY: "https://designerdata.nl/materials/plastics/thermo-plastics/low-density-polyethylene/",
  DESIGNERDATA_NATURALRUBBER: "https://designerdata.nl/materials/plastics/elastomers/natural-rubber/",
  DESIGNERDATA_NL_MATERIALS_PLASTI: "https://designerdata.nl/materials/plastics/elastomers/neoprene/",
  DESIGNERDATA_POLYAMIDE6: "https://designerdata.nl/materials/plastics/thermo-plastics/polyamide-6/",
  DESIGNERDATA_POLYCARBONATE: "https://designerdata.nl/materials/plastics/thermo-plastics/polycarbonate/",
  DESIGNERDATA_POLYMETHYLMETH: "https://designerdata.nl/materials/plastics/thermo-plastics/poly(methyl-methacrylate)/",
  DESIGNERDATA_POLYPROPYLENEC: "https://designerdata.nl/materials/plastics/thermo-plastics/polypropylene-(cop.)/",
  DESIGNERDATA_POLYVINYLCHLOR: "https://designerdata.nl/materials/plastics/thermo-plastics/polyvinyl-chloride-hard/",
  "DIVA-PORTAL_FULLTEXT01PDF": "https://www.diva-portal.org/smash/get/diva2:9223/FULLTEXT01.pdf",
  EDU_ART2012_HOSSAI: "https://faculty.kfupm.edu.sa/PET/menamul/Artecal_publeshed/confurence_pup/Art%2012_Hossain%20et%20al%202009_ICMSAO_41-44246.pdf",
  EN_WIKIPEDIA_ORG_WIKI_6061_ALUMI: "https://en.wikipedia.org/wiki/6061_aluminium_alloy",
  EN_WIKIPEDIA_ORG_WIKI_A36_STEEL: "https://en.wikipedia.org/wiki/A36_steel",
  EN_WIKIPEDIA_ORG_WIKI_EARTHENWAR: "https://en.wikipedia.org/wiki/Earthenware",
  EN_WIKIPEDIA_ORG_WIKI_FRACTURE_T: "https://en.wikipedia.org/wiki/Fracture_toughness",
  EN_WIKIPEDIA_ORG_WIKI_GRAY_IRON: "https://en.wikipedia.org/wiki/Gray_iron",
  EN_WIKIPEDIA_ORG_WIKI_POLYCARBON: "https://en.wikipedia.org/wiki/Polycarbonate",
  EN_WIKIPEDIA_ORG_WIKI_POLYETHYLE: "https://en.wikipedia.org/wiki/Polyethylene_terephthalate",
  EN_WIKIPEDIA_ORG_WIKI_PORCELAIN_: "https://en.wikipedia.org/wiki/Porcelain_tile",
  EN_WIKIPEDIA_ORG_WIKI_SAE_304_ST: "https://en.wikipedia.org/wiki/SAE_304_stainless_steel",
  EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T: "https://en.wikipedia.org/wiki/Ultimate_tensile_strength",
  EN_WIKIPEDIA_ORG_WIKI_WET_STRENG: "https://en.wikipedia.org/wiki/Wet_strength",
  ENGINEERINGTOOLBOX_COM_FRICTION_: "https://www.engineeringtoolbox.com/friction-coefficients-d_778.html",
  ENGINEERINGTOOLBOX_COM_YOUNG_MOD: "https://www.engineeringtoolbox.com/young-modulus-d_417.html",
  FULLER2015: "https://etheses.whiterose.ac.uk/id/eprint/9268/",
  INTRANS_IASTATE_EDU_WP_CONTENT_U: "https://www.intrans.iastate.edu/wp-content/uploads/2018/08/fpl_gtr190.pdf",
  JUDGED: "Everyday physical observation of material failure behavior or impact sound character",
  KASTLITE_COM_BLOGS_BLOG_PLASTIC_: "https://kastlite.com/blogs/blog/plastic-sheet-material-properties-complete-comparison-guide-astm-data",
  KTU_21906: "https://matsc.ktu.lt/index.php/MatSc/article/view/26340/21906",
  KUNSTSTOFF_PROFI_DE_EN_MATERIALS: "https://kunststoff-profi.de/en/materials/tensile-strength-table-plastics/",
  MDPI_COM_1996_1944_17_7_1650: "https://www.mdpi.com/1996-1944/17/7/1650",
  MDPI_COM_2076_3417_14_22_10263: "https://www.mdpi.com/2076-3417/14/22/10263",
  MDPI_COM_2227_9717_7_2_70: "https://www.mdpi.com/2227-9717/7/2/70",
  MDPI19994907_15_11_2017: "https://www.mdpi.com/1999-4907/15/11/2017",
  MDPI20711050_17_12_5550: "https://www.mdpi.com/2071-1050/17/12/5550",
  MDPI20734360_14_1_134: "https://www.mdpi.com/2073-4360/14/1/134",
  MDPI20755309_10_6_103: "https://www.mdpi.com/2075-5309/10/6/103",
  MDPI20763417_14_19_8612: "https://www.mdpi.com/2076-3417/14/19/8612",
  MDPI20763417_15_15_8609: "https://www.mdpi.com/2076-3417/15/15/8609",
  MDPI20794983_16_5_168: "https://www.mdpi.com/2079-4983/16/5/168",
  MDPI25716131_4_3_36: "https://www.mdpi.com/2571-6131/4/3/36",
  MDPI25719408_6_2_72: "https://www.mdpi.com/2571-9408/6/2/72",
  NCSU_BIORES_13_3_65: "https://bioresources.cnr.ncsu.edu/wp-content/uploads/2018/07/BioRes_13_3_6542_Li_ZWZ_Cushion_Stiffness_Wooden_Seat_Foundation_Sitting_Forces_13926.pdf",
  NIKKOEBONITE_COM_ENGLISH_SITE_LI: "https://www.nikkoebonite.com/english_site/list_of_characteristics_properties_of_ebonite.html",
  OPASTPUBLISHERS_STUDYOFTHEMECH: "https://www.opastpublishers.com/download.php?download=open-access-articles/study-of-the-mechanical-behavior-of-papyrus-fiberreinforced-composites.pdf&aid=10050",
  ORG_2845666: "https://dergipark.org.tr/tr/download/article-file/2845666",
  ORG_83513: "https://dergipark.org.tr/en/download/article-file/83513",
  PMC5007013: "https://pmc.ncbi.nlm.nih.gov/articles/PMC5007013/",
  PMC9907614: "https://pmc.ncbi.nlm.nih.gov/articles/PMC9907614/",
  PMID26989030: "https://pubmed.ncbi.nlm.nih.gov/26989030/",
  PMID8823672: "https://pubmed.ncbi.nlm.nih.gov/8823672/",
  PREMIERFELT_TECHNOLOGYHTML: "https://www.premierfelt.com/technology.html",
  PROCEEDINGS_CHALLENGINGGLASS_COM: "https://proceedings.challengingglass.com/index.php/cgc/article/download/76/76/687",
  ROCKMASS_STRENGTH_AND_D: "https://rockmass.net/files/strength_and_deform_values%20.pdf",
  RPWORLD_COM_D_FILE_P_2020_07_01_: "https://www.rpworld.com/d/file/p/2020/07-01/58c8a9bd66f0c0dcb3704745f7302a3d.pdf",
  SAIWEIGLASS_PHYSICALPROPER: "https://saiweiglass.com/blog/physical-properties-of-glass/",
  "SMOOTH-ON_TASK2": "https://www.smooth-on.com/products/task-2/",
  STONE_PHOENIX_COM_EN_KNOWLEDGE_B: "https://www.stone-phoenix.com/en/knowledge-base/astm-c97-water-absorption.html",
  SYONT_WORDPRESS_COM_WP_CONTENT_U: "https://syont.wordpress.com/wp-content/uploads/2007/05/damping-properties-of-materials.pdf",
  TEXTILESCHOOL_COM_129_COTTON_FIB: "https://www.textileschool.com/129/cotton-fibers-the-king-of-fibers/",
  TEXTILESCHOOL_COM_426_NATURAL_PR: "https://www.textileschool.com/426/natural-protein-insect-silk-cocoon-fibres/",
  TOPSOURCESTONE_COM_ASTM_C97_WATE: "https://topsourcestone.com/astm-c97-water-absorption-natural-stone/",
  USFELT_SAE_FELT_SPECS: "https://www.usfelt.com/sae_felt_specs.html",
  VITAFOAM_CM3037PDF: "http://www.vitafoam.rs/wp-content/uploads/CM3037.pdf",
  WIKIPEDIA_ELASTIC_PROPER: "https://en.wikipedia.org/wiki/Elastic_properties_of_the_elements_(data_page)",
  WIKIPEDIA_POLYVINYL_CHLO: "https://en.wikipedia.org/wiki/Polyvinyl_chloride",
  WIKIPEDIA_SHORE_DUROMETE: "https://en.wikipedia.org/wiki/Shore_durometer",
  WOOD_DATABASE_COM_GABOON_EBONY: "https://www.wood-database.com/gaboon-ebony/",
  WOOD_DATABASE_COM_PACIFIC_YEW: "https://www.wood-database.com/pacific-yew/",
});

/** Citation for a source key, looking in `extra` first; `null` when unknown. */
export function resolveSource(key, extra = null) {
  if (extra && Object.prototype.hasOwnProperty.call(extra, key)) return extra[key];
  return Object.prototype.hasOwnProperty.call(SOURCES, key) ? SOURCES[key] : null;
}

// A number with its spread, provenance class and source key.
const q = (value, lo, hi, basis, src) => ({ value, lo, hi, basis, src });
const ASSUME = (value, lo, hi) => q(value, lo, hi, 'assumed', 'ASSUMED');

// ── 2. Materials ─────────────────────────────────────────────────────────────

/** Fraction of light passed at normal incidence by a clear pane, both faces and all bounces. */
export function paneTransmission(ior) {
  assertPositive(ior, 'ior', 'paneTransmission');
  return (2 * ior) / (ior * ior + 1);
}

// Reserved `later` material fields (FIELDS.md, not stored until needed):
//   frictionCombine, restitutionCombine, viscosity, flammable, ignition, melting,
//   heatCapacity, conductivity, wear.
const mat = (family, density, roughness, restitution, optics = null, props = null) => ({
  family,
  density,
  roughness: { lo: roughness[0], hi: roughness[1], basis: 'assumed', src: 'ASSUMED' },
  restitution,
  ior: optics ? optics.ior : null,
  transmission: optics ? optics.transmission : null,
  state: props?.state ?? 'solid',
  fallback: props?.fallback ?? null,
  modulus: props?.modulus ?? null,
  poisson: props?.poisson ?? null,
  layerThickness: props?.layerThickness ?? null,
  maxStrain: props?.maxStrain ?? null,
  recovery: props?.recovery ?? null,
  markStays: props?.markStays ?? null,
  bendStiffness: props?.bendStiffness ?? null,
  areaMass: props?.areaMass ?? null,
  strength: props?.strength ?? null,
  strengthKind: props?.strengthKind ?? null,
  tensile: props?.tensile ?? null,
  toughness: props?.toughness ?? null,
  strainAtBreak: props?.strainAtBreak ?? null,
  failureMode: props?.failureMode ?? null,
  lossFactor: props?.lossFactor ?? null,
  soundFamily: props?.soundFamily ?? null,
  soundKeys: null,
  waterUptake: props?.waterUptake ?? null,
  wetFriction: props?.wetFriction ?? null,
  wetStrength: props?.wetStrength ?? null,
  soakTime: props?.soakTime ?? null,
  dryTime: null,
});

// Sourced elasticity, confirmed strength/damping/water records, and judged observations (SI units).
const mod = (value, lo, hi, loadCase, basis, src) => ({ value, lo, hi, loadCase, basis, src });
const obs = (value, basis, src) => ({ value, basis, src });
const TISSUE_RHO = q(1040, 950, 1060, 'rec', 'NISTX');

// Elasticity, bending, confirmed strength/damping/water, and judged observations per MATERIALS key.
const MATERIAL_SOFT_PROPS = {
  oak: { modulus: mod(12200000000, 10000000000, 13700000000, "elastic", "rec", "WOODDB"), poisson: q(0.37, 0.37, 0.37, "est", "WOODDB"), recovery: q(0.01, 0.01, 0.01, "est", "WOODDB"), markStays: 1, strength: q(105000000, 105000000, 105000000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"), strengthKind: "bending", toughness: q(410000, 410000, 410000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"), failureMode: obs("splinters", "judged", "JUDGED"), lossFactor: q(0.01, 0.01, 0.01, "rec", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily: obs("clack", "judged", "JUDGED"), wetFriction: q(0.53, 0.53, 0.53, "calc", "ENGINEERINGTOOLBOX_COM_FRICTION_"), wetStrength: q(0.54, 0.54, 0.54, "calc", "INTRANS_IASTATE_EDU_WP_CONTENT_U") },
  walnut: { modulus: mod(11600000000, 10500000000, 12500000000, "elastic", "rec", "WOODDB"), poisson: q(0.495, 0.495, 0.495, "est", "WOODDB"), recovery: q(0.01, 0.01, 0.01, "est", "WOODDB"), markStays: 1, strength: q(101000000, 101000000, 101000000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"), strengthKind: "bending", failureMode: obs("splinters", "judged", "JUDGED"), soundFamily: obs("clack", "judged", "JUDGED"), wetStrength: q(0.65, 0.65, 0.65, "calc", "INTRANS_IASTATE_EDU_WP_CONTENT_U") },
  beech: { modulus: mod(14300000000, 11900000000, 15500000000, "elastic", "rec", "WOODDB"), poisson: q(0.4, 0.4, 0.4, "est", "WOODDB"), recovery: q(0.01, 0.01, 0.01, "est", "WOODDB"), markStays: 1, strength: q(103000000, 103000000, 103000000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"), strengthKind: "bending", failureMode: obs("splinters", "judged", "JUDGED"), soundFamily: obs("clack", "judged", "JUDGED"), wetStrength: q(0.57, 0.57, 0.57, "calc", "INTRANS_IASTATE_EDU_WP_CONTENT_U") },
  maple: { modulus: mod(12600000000, 11300000000, 13900000000, "elastic", "rec", "FPL2010"), poisson: q(0.35, 0.35, 0.35, "est", "FPL2010"), recovery: q(0.01, 0.01, 0.01, "est", "FPL2010"), strength: q(109000000, 109000000, 109000000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"), strengthKind: "bending", toughness: q(480000, 480000, 480000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"), failureMode: obs("splinters", "judged", "JUDGED"), soundFamily: obs("clack", "judged", "JUDGED"), wetStrength: q(0.6, 0.6, 0.6, "calc", "INTRANS_IASTATE_EDU_WP_CONTENT_U") },
  birch: { modulus: mod(13900000000, 12500000000, 15300000000, "elastic", "rec", "FPL2010"), poisson: q(0.35, 0.35, 0.35, "est", "FPL2010"), recovery: q(0.01, 0.01, 0.01, "est", "FPL2010"), strength: q(114000000, 114000000, 114000000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"), strengthKind: "bending", failureMode: obs("splinters", "judged", "JUDGED"), soundFamily: obs("clack", "judged", "JUDGED"), wetStrength: q(0.5, 0.5, 0.5, "calc", "INTRANS_IASTATE_EDU_WP_CONTENT_U") },
  cherry: { modulus: mod(10300000000, 9270000000, 11300000000, "elastic", "rec", "FPL2010"), poisson: q(0.35, 0.35, 0.35, "est", "FPL2010"), recovery: q(0.01, 0.01, 0.01, "est", "FPL2010"), strength: q(85000000, 85000000, 85000000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"), strengthKind: "bending", failureMode: obs("splinters", "judged", "JUDGED"), soundFamily: obs("clack", "judged", "JUDGED"), wetStrength: q(0.65, 0.65, 0.65, "calc", "INTRANS_IASTATE_EDU_WP_CONTENT_U") },
  ashWood: { modulus: mod(12000000000, 10800000000, 13200000000, "elastic", "rec", "FPL2010"), poisson: q(0.35, 0.35, 0.35, "est", "FPL2010"), recovery: q(0.01, 0.01, 0.01, "est", "FPL2010"), strength: q(103000000, 103000000, 103000000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"), strengthKind: "bending", failureMode: obs("splinters", "judged", "JUDGED"), soundFamily: obs("clack", "judged", "JUDGED"), wetStrength: q(0.64, 0.64, 0.64, "calc", "INTRANS_IASTATE_EDU_WP_CONTENT_U") },
  elm: { modulus: mod(9200000000, 8280000000, 10100000000, "elastic", "rec", "FPL2010"), poisson: q(0.35, 0.35, 0.35, "est", "FPL2010"), recovery: q(0.01, 0.01, 0.01, "est", "FPL2010"), strength: q(81000000, 81000000, 81000000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"), strengthKind: "bending", failureMode: obs("splinters", "judged", "JUDGED"), soundFamily: obs("clack", "judged", "JUDGED"), wetStrength: q(0.62, 0.62, 0.62, "calc", "INTRANS_IASTATE_EDU_WP_CONTENT_U") },
  mahogany: { modulus: mod(10300000000, 9270000000, 11300000000, "elastic", "rec", "FPL2010"), poisson: q(0.35, 0.35, 0.35, "est", "FPL2010"), recovery: q(0.01, 0.01, 0.01, "est", "FPL2010"), strength: q(79300000, 79300000, 79300000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"), strengthKind: "bending", failureMode: obs("splinters", "judged", "JUDGED"), soundFamily: obs("clack", "judged", "JUDGED"), wetStrength: q(0.78, 0.78, 0.78, "calc", "INTRANS_IASTATE_EDU_WP_CONTENT_U") },
  teak: { modulus: mod(12300000000, 10700000000, 13000000000, "elastic", "rec", "WOODDB"), poisson: q(0.38, 0.38, 0.38, "est", "WOODDB"), recovery: q(0.01, 0.01, 0.01, "est", "WOODDB"), markStays: 1, strength: q(100700000, 100700000, 100700000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"), strengthKind: "bending", failureMode: obs("splinters", "judged", "JUDGED"), soundFamily: obs("clack", "judged", "JUDGED"), wetStrength: q(0.79, 0.79, 0.79, "calc", "INTRANS_IASTATE_EDU_WP_CONTENT_U") },
  yew: { modulus: mod(9310000000, 8380000000, 10200000000, "elastic", "rec", "WOODDB"), poisson: q(0.35, 0.35, 0.35, "est", "WOODDB"), recovery: q(0.01, 0.01, 0.01, "est", "WOODDB"), strength: q(104800000, 104800000, 104800000, "rec", "WOOD_DATABASE_COM_PACIFIC_YEW"), strengthKind: "bending", failureMode: obs("splinters", "judged", "JUDGED"), soundFamily: obs("clack", "judged", "JUDGED") },
  ebony: { modulus: mod(16900000000, 15200000000, 18600000000, "elastic", "rec", "WOODDB"), poisson: q(0.35, 0.35, 0.35, "est", "WOODDB"), recovery: q(0.01, 0.01, 0.01, "est", "WOODDB"), strength: q(158100000, 158100000, 158100000, "rec", "WOOD_DATABASE_COM_GABOON_EBONY"), strengthKind: "bending", failureMode: obs("splinters", "judged", "JUDGED"), soundFamily: obs("clack", "judged", "JUDGED") },
  briar: { fallback: "ebony", failureMode: obs("splinters", "judged", "JUDGED"), soundFamily: obs("clack", "judged", "JUDGED") },
  poplar: { modulus: mod(10900000000, 9810000000, 12000000000, "elastic", "rec", "FPL2010"), poisson: q(0.35, 0.35, 0.35, "est", "FPL2010"), recovery: q(0.01, 0.01, 0.01, "est", "FPL2010"), strength: q(70000000, 70000000, 70000000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"), strengthKind: "bending", toughness: q(520000, 520000, 520000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"), failureMode: obs("splinters", "judged", "JUDGED"), soundFamily: obs("clack", "judged", "JUDGED"), wetStrength: q(0.59, 0.59, 0.59, "calc", "INTRANS_IASTATE_EDU_WP_CONTENT_U") },
  pine: { modulus: mod(10100000000, 8550000000, 13600000000, "elastic", "rec", "WOODDB"), poisson: q(0.33, 0.33, 0.33, "est", "WOODDB"), recovery: q(0.01, 0.01, 0.01, "est", "WOODDB"), markStays: 1, strength: q(59000000, 59000000, 59000000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"), strengthKind: "bending", toughness: q(250000, 250000, 250000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"), failureMode: obs("splinters", "judged", "JUDGED"), soundFamily: obs("clack", "judged", "JUDGED"), wetStrength: q(0.58, 0.58, 0.58, "calc", "INTRANS_IASTATE_EDU_WP_CONTENT_U") },
  spruce: { modulus: mod(10800000000, 9720000000, 11900000000, "elastic", "rec", "FPL2010"), poisson: q(0.35, 0.35, 0.35, "est", "FPL2010"), recovery: q(0.01, 0.01, 0.01, "est", "FPL2010"), strength: q(70000000, 70000000, 70000000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"), strengthKind: "bending", toughness: q(420000, 420000, 420000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"), failureMode: obs("splinters", "judged", "JUDGED"), soundFamily: obs("clack", "judged", "JUDGED"), wetStrength: q(0.56, 0.56, 0.56, "calc", "INTRANS_IASTATE_EDU_WP_CONTENT_U") },
  cedar: { modulus: mod(7700000000, 6930000000, 8470000000, "elastic", "rec", "FPL2010"), poisson: q(0.35, 0.35, 0.35, "est", "FPL2010"), recovery: q(0.01, 0.01, 0.01, "est", "FPL2010"), strength: q(51700000, 51700000, 51700000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"), strengthKind: "bending", failureMode: obs("splinters", "judged", "JUDGED"), soundFamily: obs("clack", "judged", "JUDGED"), wetStrength: q(0.69, 0.69, 0.69, "calc", "INTRANS_IASTATE_EDU_WP_CONTENT_U") },
  cypress: { modulus: mod(9900000000, 8910000000, 10900000000, "elastic", "rec", "FPL2010"), poisson: q(0.35, 0.35, 0.35, "est", "FPL2010"), recovery: q(0.01, 0.01, 0.01, "est", "FPL2010"), strength: q(73000000, 73000000, 73000000, "rec", "INTRANS_IASTATE_EDU_WP_CONTENT_U"), strengthKind: "bending", failureMode: obs("splinters", "judged", "JUDGED"), soundFamily: obs("clack", "judged", "JUDGED"), wetStrength: q(0.63, 0.63, 0.63, "calc", "INTRANS_IASTATE_EDU_WP_CONTENT_U") },
  bamboo: { modulus: mod(18000000000, 11800000000, 30800000000, "elastic", "rec", "MDPI19994907_15_11_2017"), poisson: q(0.34, 0.34, 0.34, "est", "MDPI19994907_15_11_2017"), recovery: q(0.01, 0.01, 0.01, "est", "MDPI19994907_15_11_2017"), markStays: 1, strength: q(290900000, 160200000, 378800000, "rec", "MDPI19994907_15_11_2017"), strengthKind: "tensile", tensile: q(290900000, 160200000, 378800000, "rec", "MDPI19994907_15_11_2017"), failureMode: obs("splinters", "judged", "JUDGED"), soundFamily: obs("clack", "judged", "JUDGED") },
  rattan: { fallback: "bamboo", failureMode: obs("splinters", "judged", "JUDGED"), soundFamily: obs("clack", "judged", "JUDGED") },
  cork: { modulus: mod(15000000, 8600000, 27000000, "compression", "rec", "MDPI20734360_14_1_134"), poisson: q(0, 0, 0, "est", "MDPI20734360_14_1_134"), layerThickness: q(0.02, 0.02, 0.02, "est", "MDPI20734360_14_1_134"), maxStrain: q(0.7, 0.7, 0.7, "est", "MDPI20734360_14_1_134"), recovery: q(2, 2, 2, "est", "MDPI20734360_14_1_134"), markStays: 0, strength: q(800000, 600000, 1000000, "rec", "MDPI20734360_14_1_134"), strengthKind: "compressive", failureMode: obs("crumbles", "judged", "JUDGED"), lossFactor: q(0.15, 0.15, 0.15, "calc", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily: obs("thud", "judged", "JUDGED") },
  castIron: { modulus: mod(130000000000, 100000000000, 140000000000, "elastic", "rec", "ETBMOD"), poisson: q(0.21, 0.21, 0.21, "est", "ETBMOD"), recovery: q(0.002, 0.002, 0.002, "est", "ETBMOD"), markStays: 1, strength: q(200000000, 140000000, 200000000, "rec", ["EN_WIKIPEDIA_ORG_WIKI_GRAY_IRON", "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"]), strengthKind: "tensile", tensile: q(200000000, 140000000, 200000000, "rec", ["EN_WIKIPEDIA_ORG_WIKI_GRAY_IRON", "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"]), failureMode: obs("shatters", "judged", "JUDGED"), soundFamily: obs("clack", "judged", "JUDGED"), wetFriction: q(0.5, 0.5, 0.5, "calc", "ENGINEERINGTOOLBOX_COM_FRICTION_") },
  wroughtIron: { modulus: mod(200000000000, 190000000000, 211000000000, "elastic", "rec", "WIKIPEDIA_ELASTIC_PROPER"), poisson: q(0.29, 0.29, 0.29, "est", "WIKIPEDIA_ELASTIC_PROPER"), recovery: q(0.002, 0.002, 0.002, "est", "WIKIPEDIA_ELASTIC_PROPER"), markStays: 1, strength: q(350000000, 350000000, 350000000, "rec", "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"), strengthKind: "tensile", tensile: q(350000000, 350000000, 350000000, "rec", "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"), failureMode: obs("bends", "judged", "JUDGED"), lossFactor: q(0.0004, 0.0004, 0.0004, "calc", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily: obs("ring", "judged", "JUDGED") },
  steel: { modulus: mod(200000000000, 190000000000, 210000000000, "elastic", "rec", "ETBMOD"), poisson: q(0.3, 0.3, 0.3, "est", "ETBMOD"), recovery: q(0.002, 0.002, 0.002, "est", "ETBMOD"), markStays: 1, strength: q(475000000, 400000000, 550000000, "calc", "EN_WIKIPEDIA_ORG_WIKI_A36_STEEL"), strengthKind: "tensile", tensile: q(475000000, 400000000, 550000000, "calc", "EN_WIKIPEDIA_ORG_WIKI_A36_STEEL"), toughness: q(50000000, 50000000, 50000000, "rec", "EN_WIKIPEDIA_ORG_WIKI_FRACTURE_T"), failureMode: obs("bends", "judged", "JUDGED"), lossFactor: q(0.00016, 0.00016, 0.00016, "calc", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily: obs("ring", "judged", "JUDGED") },
  stainlessSteel: { modulus: mod(193000000000, 180000000000, 200000000000, "elastic", "rec", "ETBMOD"), poisson: q(0.31, 0.31, 0.31, "est", "ETBMOD"), recovery: q(0.002, 0.002, 0.002, "est", "ETBMOD"), markStays: 1, strength: q(620000000, 210000000, 1050000000, "rec", ["EN_WIKIPEDIA_ORG_WIKI_SAE_304_ST", "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"]), strengthKind: "tensile", tensile: q(620000000, 210000000, 1050000000, "rec", ["EN_WIKIPEDIA_ORG_WIKI_SAE_304_ST", "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"]), strainAtBreak: q(0.7, 0.7, 0.7, "rec", "EN_WIKIPEDIA_ORG_WIKI_SAE_304_ST"), failureMode: obs("bends", "judged", "JUDGED"), soundFamily: obs("ring", "judged", "JUDGED") },
  brass: { modulus: mod(106000000000, 100000000000, 125000000000, "elastic", "rec", "ETBMOD"), poisson: q(0.33, 0.33, 0.33, "est", "ETBMOD"), recovery: q(0.002, 0.002, 0.002, "est", "ETBMOD"), markStays: 1, strength: q(375000000, 250000000, 500000000, "calc", ["ENGINEERINGTOOLBOX_COM_YOUNG_MOD", "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"]), strengthKind: "tensile", tensile: q(375000000, 250000000, 500000000, "calc", ["ENGINEERINGTOOLBOX_COM_YOUNG_MOD", "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"]), failureMode: obs("bends", "judged", "JUDGED"), lossFactor: q(0.0006, 0.0006, 0.0006, "calc", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily: obs("ring", "judged", "JUDGED") },
  bronze: { modulus: mod(112000000000, 96000000000, 120000000000, "elastic", "rec", "ETBMOD"), poisson: q(0.34, 0.34, 0.34, "est", "ETBMOD"), recovery: q(0.002, 0.002, 0.002, "est", "ETBMOD"), markStays: 1, failureMode: obs("bends", "judged", "JUDGED"), soundFamily: obs("ring", "judged", "JUDGED") },
  copper: { modulus: mod(117000000000, 110000000000, 130000000000, "elastic", "rec", "ETBMOD"), poisson: q(0.34, 0.34, 0.34, "est", "ETBMOD"), recovery: q(0.002, 0.002, 0.002, "est", "ETBMOD"), markStays: 1, strength: q(220000000, 210000000, 220000000, "rec", ["EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T", "ENGINEERINGTOOLBOX_COM_YOUNG_MOD"]), strengthKind: "tensile", tensile: q(220000000, 210000000, 220000000, "rec", ["EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T", "ENGINEERINGTOOLBOX_COM_YOUNG_MOD"]), failureMode: obs("bends", "judged", "JUDGED"), lossFactor: q(0.002, 0.002, 0.002, "rec", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily: obs("ring", "judged", "JUDGED") },
  aluminium: { modulus: mod(69500000000, 68000000000, 72000000000, "elastic", "rec", "ETBMOD"), poisson: q(0.34, 0.34, 0.34, "est", "ETBMOD"), recovery: q(0.002, 0.002, 0.002, "est", "ETBMOD"), markStays: 1, strength: q(207000000, 110000000, 290000000, "calc", ["ENGINEERINGTOOLBOX_COM_YOUNG_MOD", "EN_WIKIPEDIA_ORG_WIKI_6061_ALUMI"]), strengthKind: "tensile", tensile: q(207000000, 110000000, 290000000, "calc", ["ENGINEERINGTOOLBOX_COM_YOUNG_MOD", "EN_WIKIPEDIA_ORG_WIKI_6061_ALUMI"]), toughness: q(21000000, 21000000, 21000000, "calc", "EN_WIKIPEDIA_ORG_WIKI_FRACTURE_T"), strainAtBreak: q(0.185, 0.185, 0.185, "calc", "EN_WIKIPEDIA_ORG_WIKI_6061_ALUMI"), failureMode: obs("bends", "judged", "JUDGED"), lossFactor: q(0.0001, 0.0001, 0.0001, "rec", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily: obs("ring", "judged", "JUDGED") },
  silver: { modulus: mod(83000000000, 72000000000, 83000000000, "elastic", "rec", "WIKIPEDIA_ELASTIC_PROPER"), poisson: q(0.37, 0.37, 0.37, "est", "WIKIPEDIA_ELASTIC_PROPER"), recovery: q(0.002, 0.002, 0.002, "est", "WIKIPEDIA_ELASTIC_PROPER"), markStays: 1, strength: q(170000000, 170000000, 170000000, "rec", "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"), strengthKind: "tensile", tensile: q(170000000, 170000000, 170000000, "rec", "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"), failureMode: obs("bends", "judged", "JUDGED"), lossFactor: q(0.0004, 0.0004, 0.0004, "rec", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily: obs("ring", "judged", "JUDGED") },
  gold: { modulus: mod(78000000000, 74000000000, 79000000000, "elastic", "rec", "WIKIPEDIA_ELASTIC_PROPER"), poisson: q(0.44, 0.44, 0.44, "est", "WIKIPEDIA_ELASTIC_PROPER"), recovery: q(0.002, 0.002, 0.002, "est", "WIKIPEDIA_ELASTIC_PROPER"), markStays: 1, strength: q(100000000, 100000000, 100000000, "rec", "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"), strengthKind: "tensile", tensile: q(100000000, 100000000, 100000000, "rec", "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"), failureMode: obs("bends", "judged", "JUDGED"), lossFactor: q(0.0003, 0.0003, 0.0003, "rec", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily: obs("ring", "judged", "JUDGED") },
  lead: { modulus: mod(14000000000, 13000000000, 16000000000, "elastic", "rec", "WIKIPEDIA_ELASTIC_PROPER"), poisson: q(0.44, 0.44, 0.44, "est", "WIKIPEDIA_ELASTIC_PROPER"), recovery: q(0.005, 0.005, 0.005, "est", "WIKIPEDIA_ELASTIC_PROPER"), markStays: 1, strength: q(12000000, 12000000, 12000000, "rec", "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"), strengthKind: "tensile", tensile: q(12000000, 12000000, 12000000, "rec", "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"), failureMode: obs("dents", "judged", "JUDGED"), lossFactor: q(0.02, 0.02, 0.02, "rec", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily: obs("thud", "judged", "JUDGED") },
  zinc: { modulus: mod(83000000000, 74700000000, 91300000000, "elastic", "rec", "ETBMOD"), poisson: q(0.25, 0.25, 0.25, "est", "ETBMOD"), recovery: q(0.01, 0.01, 0.01, "est", "ETBMOD"), strength: q(300000000, 200000000, 400000000, "calc", "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"), strengthKind: "tensile", tensile: q(300000000, 200000000, 400000000, "calc", "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"), failureMode: obs("bends", "judged", "JUDGED"), lossFactor: q(0.0003, 0.0003, 0.0003, "rec", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily: obs("ring", "judged", "JUDGED") },
  marble: { modulus: mod(63000000000, 50000000000, 71000000000, "elastic", "rec", "ROCKMASS_STRENGTH_AND_D"), poisson: q(0.25, 0.25, 0.25, "est", "ROCKMASS_STRENGTH_AND_D"), recovery: q(0.005, 0.005, 0.005, "est", "ROCKMASS_STRENGTH_AND_D"), markStays: 0, strength: q(133000000, 66000000, 133000000, "rec", "ROCKMASS_STRENGTH_AND_D"), strengthKind: "compressive", failureMode: obs("shatters", "judged", "JUDGED"), soundFamily: obs("clack", "judged", "JUDGED"), waterUptake: q(0.002, 0.002, 0.002, "rec", "TOPSOURCESTONE_COM_ASTM_C97_WATE") },
  granite: { modulus: mod(50000000000, 42000000000, 70000000000, "elastic", "rec", "ROCKMASS_STRENGTH_AND_D"), poisson: q(0.25, 0.25, 0.25, "est", "ROCKMASS_STRENGTH_AND_D"), recovery: q(0.005, 0.005, 0.005, "est", "ROCKMASS_STRENGTH_AND_D"), markStays: 0, strength: q(154000000, 154000000, 169000000, "rec", "ROCKMASS_STRENGTH_AND_D"), strengthKind: "compressive", failureMode: obs("shatters", "judged", "JUDGED"), soundFamily: obs("clack", "judged", "JUDGED"), waterUptake: q(0.0021, 0.0021, 0.0021, "rec", "STONE_PHOENIX_COM_EN_KNOWLEDGE_B") },
  limestone: { modulus: mod(47000000000, 20000000000, 71000000000, "elastic", "rec", "ROCKMASS_STRENGTH_AND_D"), poisson: q(0.25, 0.25, 0.25, "est", "ROCKMASS_STRENGTH_AND_D"), recovery: q(0.005, 0.005, 0.005, "est", "ROCKMASS_STRENGTH_AND_D"), markStays: 1, strength: q(107000000, 74000000, 107000000, "rec", "ROCKMASS_STRENGTH_AND_D"), strengthKind: "compressive", failureMode: obs("crumbles", "judged", "JUDGED"), soundFamily: obs("clack", "judged", "JUDGED") },
  sandstone: { modulus: mod(28000000000, 10000000000, 50000000000, "elastic", "rec", "ROCKMASS_STRENGTH_AND_D"), poisson: q(0.2, 0.2, 0.2, "est", "ROCKMASS_STRENGTH_AND_D"), recovery: q(0.005, 0.005, 0.005, "est", "ROCKMASS_STRENGTH_AND_D"), markStays: 1, strength: q(109000000, 109000000, 147000000, "rec", "ROCKMASS_STRENGTH_AND_D"), strengthKind: "compressive", toughness: q(340000, 340000, 340000, "calc", "MDPI_COM_2227_9717_7_2_70"), failureMode: obs("crumbles", "judged", "JUDGED"), soundFamily: obs("clack", "judged", "JUDGED"), wetStrength: q(0.71, 0.71, 0.71, "calc", "MDPI_COM_2227_9717_7_2_70") },
  slateStone: { modulus: mod(30000000000, 10000000000, 60000000000, "elastic", "est", "MDPI20763417_15_15_8609"), poisson: q(0.26, 0.26, 0.26, "est", "MDPI20763417_15_15_8609"), recovery: q(0.005, 0.005, 0.005, "est", "MDPI20763417_15_15_8609"), markStays: 0, strength: q(50400000, 21200000, 50400000, "rec", "MDPI20763417_15_15_8609"), strengthKind: "compressive", failureMode: obs("shatters", "judged", "JUDGED"), soundFamily: obs("clack", "judged", "JUDGED"), waterUptake: q(0.008, 0.008, 0.008, "calc", "TOPSOURCESTONE_COM_ASTM_C97_WATE") },
  alabaster: { fallback: "marble", failureMode: obs("crumbles", "judged", "JUDGED"), soundFamily: obs("clack", "judged", "JUDGED") },
  brick: { modulus: mod(15000000000, 9800000000, 25000000000, "elastic", "rec", "MDPI20755309_10_6_103"), poisson: q(0.2, 0.2, 0.2, "est", "MDPI20755309_10_6_103"), recovery: q(0.005, 0.005, 0.005, "est", "MDPI20755309_10_6_103"), markStays: 1, strength: q(14500000, 14500000, 14500000, "rec", "MDPI20755309_10_6_103"), strengthKind: "compressive", failureMode: obs("crumbles", "judged", "JUDGED"), lossFactor: q(0.015, 0.015, 0.015, "calc", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily: obs("clack", "judged", "JUDGED") },
  concrete: { modulus: mod(25000000000, 17000000000, 30000000000, "elastic", "rec", "ETBMOD"), poisson: q(0.18, 0.18, 0.18, "est", "ETBMOD"), recovery: q(0.005, 0.005, 0.005, "est", "ETBMOD"), markStays: 0, strength: q(30000000, 20000000, 40000000, "calc", ["APLUSBE_64", "ENGINEERINGTOOLBOX_COM_YOUNG_MOD"]), strengthKind: "compressive", toughness: q(800000, 800000, 800000, "calc", "EN_WIKIPEDIA_ORG_WIKI_FRACTURE_T"), failureMode: obs("crumbles", "judged", "JUDGED"), lossFactor: q(0.006, 0.006, 0.006, "calc", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily: obs("clack", "judged", "JUDGED"), wetFriction: q(0.83, 0.83, 0.83, "calc", "ENGINEERINGTOOLBOX_COM_FRICTION_") },
  plaster: { modulus: mod(2650000000, 1200000000, 4000000000, "elastic", "rec", "MDPI20763417_14_19_8612"), poisson: q(0.2, 0.2, 0.2, "est", "MDPI20763417_14_19_8612"), layerThickness: q(0.0125, 0.0125, 0.0125, "est", "MDPI20763417_14_19_8612"), recovery: q(0.005, 0.005, 0.005, "est", "MDPI20763417_14_19_8612"), markStays: 1, strength: q(3300000, 3300000, 3300000, "rec", "MDPI20763417_14_19_8612"), strengthKind: "compressive", failureMode: obs("crumbles", "judged", "JUDGED"), lossFactor: q(0.035, 0.035, 0.035, "calc", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily: obs("thud", "judged", "JUDGED") },
  porcelain: { modulus: mod(70000000000, 57000000000, 90000000000, "elastic", "rec", "MDPI25716131_4_3_36"), poisson: q(0.22, 0.22, 0.22, "est", "MDPI25716131_4_3_36"), recovery: q(0.005, 0.005, 0.005, "est", "MDPI25716131_4_3_36"), markStays: 0, strength: q(83000000, 83000000, 83000000, "rec", "MDPI25716131_4_3_36"), strengthKind: "bending", failureMode: obs("shatters", "judged", "JUDGED"), soundFamily: obs("ring", "judged", "JUDGED"), waterUptake: q(0.005, 0.005, 0.005, "rec", "EN_WIKIPEDIA_ORG_WIKI_PORCELAIN_") },
  stoneware: { modulus: mod(63000000000, 57000000000, 69000000000, "elastic", "rec", "MDPI25716131_4_3_36"), poisson: q(0.22, 0.22, 0.22, "est", "MDPI25716131_4_3_36"), recovery: q(0.01, 0.01, 0.01, "est", "MDPI25716131_4_3_36"), failureMode: obs("shatters", "judged", "JUDGED"), soundFamily: obs("click", "judged", "JUDGED") },
  earthenware: { modulus: mod(24000000000, 14200000000, 40000000000, "elastic", "rec", "ORG_83513"), poisson: q(0.22, 0.22, 0.22, "est", "ORG_83513"), recovery: q(0.005, 0.005, 0.005, "est", "ORG_83513"), markStays: 0, failureMode: obs("shatters", "judged", "JUDGED"), soundFamily: obs("click", "judged", "JUDGED"), waterUptake: q(0.065, 0.065, 0.065, "calc", "EN_WIKIPEDIA_ORG_WIKI_EARTHENWAR") },
  fritware: { fallback: "earthenware", failureMode: obs("shatters", "judged", "JUDGED"), soundFamily: obs("click", "judged", "JUDGED") },
  clay: { modulus: mod(1500000, 200000, 5000000, "finger press", "rec", "AC_STIFFNESSHTM"), poisson: q(0.41, 0.41, 0.41, "est", "AC_STIFFNESSHTM"), maxStrain: q(0.8, 0.8, 0.8, "est", "AC_STIFFNESSHTM"), markStays: 1, failureMode: obs("dents", "judged", "JUDGED"), soundFamily: obs("thud", "judged", "JUDGED") },
  meerschaum: { fallback: "earthenware", strength: q(590000, 590000, 590000, "rec", "DERGIPARK_ORG_TR_TR_DOWNLOAD_ART"), strengthKind: "compressive", failureMode: obs("crumbles", "judged", "JUDGED"), soundFamily: obs("clack", "judged", "JUDGED"), waterUptake: q(0.425, 0.425, 0.425, "calc", "DERGIPARK_ORG_TR_TR_DOWNLOAD_ART") },
  sodaGlass: { modulus: mod(71000000000, 50000000000, 75000000000, "elastic", "rec", "SAIWEIGLASS_PHYSICALPROPER"), poisson: q(0.22, 0.22, 0.22, "est", "SAIWEIGLASS_PHYSICALPROPER"), recovery: q(0.005, 0.005, 0.005, "est", "SAIWEIGLASS_PHYSICALPROPER"), markStays: 0, strength: q(58000000, 35000000, 100000000, "rec", "PROCEEDINGS_CHALLENGINGGLASS_COM"), strengthKind: "bending", toughness: q(750000, 750000, 750000, "calc", "EN_WIKIPEDIA_ORG_WIKI_FRACTURE_T"), failureMode: obs("shatters", "judged", "JUDGED"), lossFactor: q(0.0013, 0.0013, 0.0013, "calc", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily: obs("ring", "judged", "JUDGED") },
  leadGlass: { modulus: mod(63000000000, 56000000000, 65000000000, "elastic", "spec", "CO_INDEXHTML"), poisson: q(0.24, 0.24, 0.24, "est", "CO_INDEXHTML"), recovery: q(0.005, 0.005, 0.005, "est", "CO_INDEXHTML"), markStays: 0, failureMode: obs("shatters", "judged", "JUDGED"), soundFamily: obs("ring", "judged", "JUDGED") },
  borosilicateGlass: { modulus: mod(70000000000, 50000000000, 90000000000, "elastic", "rec", "ETBMOD"), poisson: q(0.22, 0.22, 0.22, "est", "ETBMOD"), recovery: q(0.01, 0.01, 0.01, "est", "ETBMOD"), failureMode: obs("shatters", "judged", "JUDGED"), soundFamily: obs("ring", "judged", "JUDGED") },
  leather: { modulus: mod(45000000, 15000000, 72000000, "elastic", "rec", "MIHAI2022"), poisson: q(0.495, 0.495, 0.495, "est", "MIHAI2022"), layerThickness: q(0.0013, 0.0013, 0.0013, "est", "MIHAI2022"), maxStrain: q(0.12, 0.12, 0.12, "est", "MIHAI2022"), recovery: q(0.5, 0.5, 0.5, "est", "MIHAI2022"), markStays: 0.5, bendStiffness: q(0.00006, 0.00006, 0.00006, "rec", "MIHAI2022"), areaMass: q(1.1, 1.1, 1.1, "rec", "MIHAI2022"), strength: q(25390000, 25390000, 25390000, "rec", "MDPI_COM_2076_3417_14_22_10263"), strengthKind: "tensile", tensile: q(25390000, 25390000, 25390000, "rec", "MDPI_COM_2076_3417_14_22_10263"), strainAtBreak: q(0.798, 0.798, 0.798, "rec", "MDPI_COM_2076_3417_14_22_10263"), failureMode: obs("tears", "judged", "JUDGED"), soundFamily: obs("slap", "judged", "JUDGED") },
  parchment: { modulus: mod(1200000000, 300000000, 2500000000, "elastic", "est", "MDPI25719408_6_2_72"), poisson: q(0.35, 0.35, 0.35, "est", "MDPI25719408_6_2_72"), layerThickness: q(0.0002, 0.0002, 0.0002, "est", "MDPI25719408_6_2_72"), recovery: q(0.2, 0.2, 0.2, "est", "MDPI25719408_6_2_72"), markStays: 0.5, bendStiffness: q(0.0008, 0.0008, 0.0008, "calc", "MDPI25719408_6_2_72"), areaMass: q(0.22, 0.22, 0.22, "calc", "MDPI25719408_6_2_72"), failureMode: obs("tears", "judged", "JUDGED"), soundFamily: obs("crackle", "judged", "JUDGED") },
  wool: { modulus: mod(35000, 18000, 60000, "compression", "calc", "AC_06690677PDF"), poisson: q(0.25, 0.25, 0.25, "est", "AC_06690677PDF"), layerThickness: q(0.00065, 0.00065, 0.00065, "est", "AC_06690677PDF"), maxStrain: q(0.5, 0.5, 0.5, "est", "AC_06690677PDF"), recovery: q(0.2, 0.2, 0.2, "est", "AC_06690677PDF"), markStays: 0, bendStiffness: q(0.0000067, 0.0000067, 0.0000067, "rec", "AC_06690677PDF"), areaMass: q(0.162, 0.162, 0.162, "rec", "AC_06690677PDF"), strainAtBreak: q(0.325, 0.325, 0.325, "calc", "TEXTILESCHOOL_COM_129_COTTON_FIB"), failureMode: obs("tears", "judged", "JUDGED"), soundFamily: obs("rustle", "judged", "JUDGED") },
  felt: { modulus: mod(140000, 40000, 350000, "compression", "spec", "PREMIERFELT_TECHNOLOGYHTML"), poisson: q(0.1, 0.1, 0.1, "est", "PREMIERFELT_TECHNOLOGYHTML"), layerThickness: q(0.025, 0.025, 0.025, "est", "PREMIERFELT_TECHNOLOGYHTML"), maxStrain: q(0.45, 0.45, 0.45, "est", "PREMIERFELT_TECHNOLOGYHTML"), recovery: q(0.2, 0.2, 0.2, "est", "PREMIERFELT_TECHNOLOGYHTML"), markStays: 0, strength: q(1380000, 520000, 1550000, "spec", "USFELT_SAE_FELT_SPECS"), strengthKind: "tensile", tensile: q(1380000, 520000, 1550000, "spec", "USFELT_SAE_FELT_SPECS"), failureMode: obs("tears", "judged", "JUDGED"), lossFactor: q(0.06, 0.06, 0.06, "rec", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily: obs("thud", "judged", "JUDGED") },
  linen: { modulus: mod(22000, 10800, 55000, "compression", "calc", "KTU_21906"), poisson: q(0.2, 0.2, 0.2, "est", "KTU_21906"), layerThickness: q(0.00049, 0.00049, 0.00049, "est", "KTU_21906"), maxStrain: q(0.45, 0.45, 0.45, "est", "KTU_21906"), recovery: q(0.6, 0.6, 0.6, "est", "KTU_21906"), markStays: 1, bendStiffness: q(0.0000195, 0.0000195, 0.0000195, "rec", "KTU_21906"), areaMass: q(0.165, 0.165, 0.165, "rec", "KTU_21906"), strainAtBreak: q(0.022, 0.022, 0.022, "calc", "TEXTILESCHOOL_COM_129_COTTON_FIB"), failureMode: obs("tears", "judged", "JUDGED"), soundFamily: obs("rustle", "judged", "JUDGED"), waterUptake: q(1.9, 1.9, 1.9, "calc", "MDPI_COM_1996_1944_17_7_1650"), soakTime: q(4.2, 4.2, 4.2, "rec", "MDPI_COM_1996_1944_17_7_1650") },
  cotton: { modulus: mod(20000, 7600, 50000, "compression", "calc", "ORG_2845666"), poisson: q(0.25, 0.25, 0.25, "est", "ORG_2845666"), layerThickness: q(0.00035, 0.00035, 0.00035, "est", "ORG_2845666"), maxStrain: q(0.45, 0.45, 0.45, "est", "ORG_2845666"), recovery: q(0.3, 0.3, 0.3, "est", "ORG_2845666"), markStays: 0.5, bendStiffness: q(0.000011, 0.000011, 0.000011, "est", "ORG_2845666"), areaMass: q(0.12, 0.12, 0.12, "est", "ORG_2845666"), strainAtBreak: q(0.07, 0.07, 0.07, "calc", "TEXTILESCHOOL_COM_129_COTTON_FIB"), failureMode: obs("tears", "judged", "JUDGED"), soundFamily: obs("rustle", "judged", "JUDGED"), wetStrength: q(1.17, 1.17, 1.17, "calc", "TEXTILESCHOOL_COM_129_COTTON_FIB") },
  silk: { modulus: mod(25000, 10000, 60000, "compression", "est", "MDPI20711050_17_12_5550"), poisson: q(0.25, 0.25, 0.25, "est", "MDPI20711050_17_12_5550"), layerThickness: q(0.00018, 0.00018, 0.00018, "est", "MDPI20711050_17_12_5550"), maxStrain: q(0.35, 0.35, 0.35, "est", "MDPI20711050_17_12_5550"), recovery: q(0.2, 0.2, 0.2, "est", "MDPI20711050_17_12_5550"), markStays: 0, bendStiffness: q(0.000002, 0.000002, 0.000002, "est", "MDPI20711050_17_12_5550"), areaMass: q(0.084, 0.084, 0.084, "est", "MDPI20711050_17_12_5550"), strength: q(500000000, 500000000, 500000000, "rec", "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"), strengthKind: "tensile", tensile: q(500000000, 500000000, 500000000, "rec", "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"), failureMode: obs("tears", "judged", "JUDGED"), soundFamily: obs("rustle", "judged", "JUDGED"), wetStrength: q(0.8, 0.8, 0.8, "rec", "TEXTILESCHOOL_COM_426_NATURAL_PR") },
  velvet: { modulus: mod(34000, 18000, 65000, "compression", "calc", "ORG_2845666"), poisson: q(0.2, 0.2, 0.2, "est", "ORG_2845666"), layerThickness: q(0.0015, 0.0015, 0.0015, "est", "ORG_2845666"), maxStrain: q(0.45, 0.45, 0.45, "est", "ORG_2845666"), recovery: q(0.3, 0.3, 0.3, "est", "ORG_2845666"), markStays: 0.5, failureMode: obs("tears", "judged", "JUDGED"), soundFamily: obs("rustle", "judged", "JUDGED") },
  paper: { modulus: mod(50000000, 15000000, 150000000, "compression", "rec", "DIVA-PORTAL_FULLTEXT01PDF"), poisson: q(0.01, 0.01, 0.01, "est", "DIVA-PORTAL_FULLTEXT01PDF"), layerThickness: q(0.0001, 0.0001, 0.0001, "est", "DIVA-PORTAL_FULLTEXT01PDF"), maxStrain: q(0.3, 0.3, 0.3, "est", "DIVA-PORTAL_FULLTEXT01PDF"), recovery: q(0.1, 0.1, 0.1, "est", "DIVA-PORTAL_FULLTEXT01PDF"), markStays: 1, bendStiffness: q(0.00029, 0.00029, 0.00029, "calc", "DIVA-PORTAL_FULLTEXT01PDF"), areaMass: q(0.08, 0.08, 0.08, "calc", "DIVA-PORTAL_FULLTEXT01PDF"), strength: q(30000000, 15000000, 80000000, "calc", "APLUSBE_64"), strengthKind: "tensile", tensile: q(30000000, 15000000, 80000000, "calc", "APLUSBE_64"), strainAtBreak: q(0.02, 0.02, 0.02, "calc", "APLUSBE_64"), failureMode: obs("tears", "judged", "JUDGED"), soundFamily: obs("rustle", "judged", "JUDGED"), wetStrength: q(0.1, 0.1, 0.1, "rec", "EN_WIKIPEDIA_ORG_WIKI_WET_STRENG") },
  cardboard: { modulus: mod(3500000000, 1600000000, 6000000000, "elastic", "rec", "APLUSBE_64"), poisson: q(0.25, 0.25, 0.25, "est", "APLUSBE_64"), layerThickness: q(0.001, 0.001, 0.001, "est", "APLUSBE_64"), recovery: q(0.05, 0.05, 0.05, "est", "APLUSBE_64"), markStays: 1, bendStiffness: q(0.29, 0.29, 0.29, "calc", "APLUSBE_64"), areaMass: q(0.7, 0.7, 0.7, "calc", "APLUSBE_64"), strength: q(27100000, 13500000, 27100000, "rec", "APLUSBE_64"), strengthKind: "tensile", tensile: q(27100000, 13500000, 27100000, "rec", "APLUSBE_64"), failureMode: obs("tears", "judged", "JUDGED"), soundFamily: obs("thud", "judged", "JUDGED") },
  papyrus: { modulus: mod(149000000, 100000000, 500000000, "elastic", "rec", "OPASTPUBLISHERS_STUDYOFTHEMECH"), poisson: q(0.25, 0.25, 0.25, "est", "OPASTPUBLISHERS_STUDYOFTHEMECH"), layerThickness: q(0.00035, 0.00035, 0.00035, "est", "OPASTPUBLISHERS_STUDYOFTHEMECH"), recovery: q(0.1, 0.1, 0.1, "est", "OPASTPUBLISHERS_STUDYOFTHEMECH"), markStays: 1, bendStiffness: q(0.00053, 0.00053, 0.00053, "calc", "OPASTPUBLISHERS_STUDYOFTHEMECH"), areaMass: q(0.21, 0.21, 0.21, "calc", "OPASTPUBLISHERS_STUDYOFTHEMECH"), failureMode: obs("tears", "judged", "JUDGED"), soundFamily: obs("crackle", "judged", "JUDGED") },
  acrylic: { modulus: mod(3200000000, 2400000000, 3400000000, "elastic", "spec", "DESIGNERDATA_POLYMETHYLMETH"), poisson: q(0.37, 0.37, 0.37, "est", "DESIGNERDATA_POLYMETHYLMETH"), maxStrain: q(0.02, 0.02, 0.02, "est", "DESIGNERDATA_POLYMETHYLMETH"), recovery: q(0.02, 0.02, 0.02, "est", "DESIGNERDATA_POLYMETHYLMETH"), markStays: 0, strength: q(59000000, 48000000, 70000000, "spec", "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), strengthKind: "tensile", tensile: q(59000000, 48000000, 70000000, "spec", "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), toughness: q(1150000, 1150000, 1150000, "calc", "EN_WIKIPEDIA_ORG_WIKI_FRACTURE_T"), strainAtBreak: q(0.055, 0.055, 0.055, "spec", "ATP_IT_FILES_GETBYID_17294"), failureMode: obs("shatters", "judged", "JUDGED"), lossFactor: q(0.03, 0.03, 0.03, "calc", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily: obs("click", "judged", "JUDGED"), waterUptake: q(0.003, 0.003, 0.003, "spec", "KASTLITE_COM_BLOGS_BLOG_PLASTIC_") },
  polycarbonate: { modulus: mod(2400000000, 2200000000, 2600000000, "elastic", "spec", "DESIGNERDATA_POLYCARBONATE"), poisson: q(0.37, 0.37, 0.37, "est", "DESIGNERDATA_POLYCARBONATE"), maxStrain: q(0.04, 0.04, 0.04, "est", "DESIGNERDATA_POLYCARBONATE"), recovery: q(0.02, 0.02, 0.02, "est", "DESIGNERDATA_POLYCARBONATE"), markStays: 0.5, strength: q(65000000, 55000000, 75000000, "spec", "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), strengthKind: "tensile", tensile: q(65000000, 55000000, 75000000, "spec", "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), strainAtBreak: q(1.15, 1.15, 1.15, "calc", "EN_WIKIPEDIA_ORG_WIKI_POLYCARBON"), failureMode: obs("bends", "judged", "JUDGED"), soundFamily: obs("click", "judged", "JUDGED"), waterUptake: q(0.0015, 0.0015, 0.0015, "spec", "KASTLITE_COM_BLOGS_BLOG_PLASTIC_") },
  pet: { modulus: mod(2700000000, 2000000000, 3500000000, "elastic", "spec", "ETBMOD"), poisson: q(0.38, 0.38, 0.38, "est", "ETBMOD"), maxStrain: q(0.04, 0.04, 0.04, "est", "ETBMOD"), recovery: q(0.02, 0.02, 0.02, "est", "ETBMOD"), markStays: 0.5, strength: q(65000000, 55000000, 75000000, "calc", "EN_WIKIPEDIA_ORG_WIKI_POLYETHYLE"), strengthKind: "tensile", tensile: q(65000000, 55000000, 75000000, "calc", "EN_WIKIPEDIA_ORG_WIKI_POLYETHYLE"), failureMode: obs("bends", "judged", "JUDGED"), soundFamily: obs("click", "judged", "JUDGED"), waterUptake: q(0.0016, 0.0016, 0.0016, "rec", "EN_WIKIPEDIA_ORG_WIKI_POLYETHYLE") },
  polypropylene: { modulus: mod(1500000000, 1050000000, 2000000000, "elastic", "spec", "DESIGNERDATA_POLYPROPYLENEC"), poisson: q(0.41, 0.41, 0.41, "est", "DESIGNERDATA_POLYPROPYLENEC"), maxStrain: q(0.05, 0.05, 0.05, "est", "DESIGNERDATA_POLYPROPYLENEC"), recovery: q(0.05, 0.05, 0.05, "est", "DESIGNERDATA_POLYPROPYLENEC"), markStays: 0.5, strength: q(35000000, 30000000, 40000000, "spec", "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), strengthKind: "tensile", tensile: q(35000000, 30000000, 40000000, "spec", "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), strainAtBreak: q(0.5, 0.5, 0.5, "spec", "DESIGNERDATA_POLYPROPYLENEC"), failureMode: obs("bends", "judged", "JUDGED"), soundFamily: obs("clack", "judged", "JUDGED"), waterUptake: q(0.0001, 0.0001, 0.0001, "spec", "RPWORLD_COM_D_FILE_P_2020_07_01_") },
  polyethylene: { modulus: mod(175000000, 110000000, 450000000, "elastic", "spec", "DESIGNERDATA_LOWDENSITYPOLY"), poisson: q(0.42, 0.42, 0.42, "est", "DESIGNERDATA_LOWDENSITYPOLY"), maxStrain: q(0.08, 0.08, 0.08, "est", "DESIGNERDATA_LOWDENSITYPOLY"), recovery: q(0.1, 0.1, 0.1, "est", "DESIGNERDATA_LOWDENSITYPOLY"), markStays: 0.5, strength: q(30000000, 8000000, 38000000, "spec", "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), strengthKind: "tensile", tensile: q(30000000, 8000000, 38000000, "spec", "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), failureMode: obs("bends", "judged", "JUDGED"), soundFamily: obs("clack", "judged", "JUDGED"), waterUptake: q(0.0001, 0.0001, 0.0001, "spec", "RPWORLD_COM_D_FILE_P_2020_07_01_") },
  polystyrene: { modulus: mod(3250000000, 3000000000, 3500000000, "elastic", "rec", "ETBMOD"), poisson: q(0.35, 0.35, 0.35, "est", "ETBMOD"), recovery: q(0.01, 0.01, 0.01, "est", "ETBMOD"), strength: q(50000000, 40000000, 60000000, "spec", "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), strengthKind: "tensile", tensile: q(50000000, 40000000, 60000000, "spec", "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), toughness: q(900000, 900000, 900000, "calc", "EN_WIKIPEDIA_ORG_WIKI_FRACTURE_T"), failureMode: obs("shatters", "judged", "JUDGED"), soundFamily: obs("click", "judged", "JUDGED") },
  abs: { modulus: mod(2400000000, 1400000000, 3100000000, "elastic", "spec", "DESIGNERDATA_ACRYLONITRILBU"), poisson: q(0.37, 0.37, 0.37, "est", "DESIGNERDATA_ACRYLONITRILBU"), maxStrain: q(0.03, 0.03, 0.03, "est", "DESIGNERDATA_ACRYLONITRILBU"), recovery: q(0.02, 0.02, 0.02, "est", "DESIGNERDATA_ACRYLONITRILBU"), markStays: 0.5, strength: q(43000000, 41000000, 45000000, "spec", "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), strengthKind: "tensile", tensile: q(43000000, 41000000, 45000000, "spec", "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), strainAtBreak: q(0.25, 0.25, 0.25, "spec", "DESIGNERDATA_ACRYLONITRILBU"), failureMode: obs("bends", "judged", "JUDGED"), soundFamily: obs("click", "judged", "JUDGED"), waterUptake: q(0.003, 0.003, 0.003, "spec", "KASTLITE_COM_BLOGS_BLOG_PLASTIC_") },
  pvc: { modulus: mod(3300000000, 2400000000, 4100000000, "elastic", "spec", "DESIGNERDATA_POLYVINYLCHLOR"), poisson: q(0.38, 0.38, 0.38, "est", "DESIGNERDATA_POLYVINYLCHLOR"), maxStrain: q(0.03, 0.03, 0.03, "est", "DESIGNERDATA_POLYVINYLCHLOR"), recovery: q(0.02, 0.02, 0.02, "est", "DESIGNERDATA_POLYVINYLCHLOR"), markStays: 0.5, strength: q(52000000, 45000000, 60000000, "spec", "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), strengthKind: "tensile", tensile: q(52000000, 45000000, 60000000, "spec", "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), strainAtBreak: q(0.3, 0.3, 0.3, "calc", "WIKIPEDIA_POLYVINYL_CHLO"), failureMode: obs("bends", "judged", "JUDGED"), soundFamily: obs("click", "judged", "JUDGED"), waterUptake: q(0.0005, 0.0005, 0.0005, "spec", "KASTLITE_COM_BLOGS_BLOG_PLASTIC_") },
  nylon: { modulus: mod(2500000000, 1200000000, 3500000000, "elastic", "spec", "DESIGNERDATA_POLYAMIDE6"), poisson: q(0.39, 0.39, 0.39, "est", "DESIGNERDATA_POLYAMIDE6"), maxStrain: q(0.05, 0.05, 0.05, "est", "DESIGNERDATA_POLYAMIDE6"), recovery: q(0.03, 0.03, 0.03, "est", "DESIGNERDATA_POLYAMIDE6"), markStays: 0.5, strength: q(85000000, 70000000, 90000000, "spec", "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), strengthKind: "tensile", tensile: q(85000000, 70000000, 90000000, "spec", "KUNSTSTOFF_PROFI_DE_EN_MATERIALS"), failureMode: obs("bends", "judged", "JUDGED"), soundFamily: obs("click", "judged", "JUDGED"), waterUptake: q(0.09, 0.09, 0.09, "spec", "RPWORLD_COM_D_FILE_P_2020_07_01_") },
  bakelite: { fallback: "ebonite", failureMode: obs("shatters", "judged", "JUDGED"), soundFamily: obs("click", "judged", "JUDGED") },
  ebonite: { modulus: mod(2500000000, 1500000000, 3500000000, "elastic", "est", "SMOOTH-ON_TASK2"), poisson: q(0.38, 0.38, 0.38, "est", "SMOOTH-ON_TASK2"), maxStrain: q(0.04, 0.04, 0.04, "est", "SMOOTH-ON_TASK2"), recovery: q(0.02, 0.02, 0.02, "est", "SMOOTH-ON_TASK2"), markStays: 0.5, strength: q(63700000, 58800000, 68600000, "calc", "NIKKOEBONITE_COM_ENGLISH_SITE_LI"), strengthKind: "tensile", tensile: q(63700000, 58800000, 68600000, "calc", "NIKKOEBONITE_COM_ENGLISH_SITE_LI"), failureMode: obs("shatters", "judged", "JUDGED"), soundFamily: obs("click", "judged", "JUDGED") },
  celluloid: { fallback: "abs", strength: q(50000000, 50000000, 50000000, "rec", "ENGINEERINGTOOLBOX_COM_YOUNG_MOD"), strengthKind: "tensile", tensile: q(50000000, 50000000, 50000000, "rec", "ENGINEERINGTOOLBOX_COM_YOUNG_MOD"), failureMode: obs("shatters", "judged", "JUDGED"), soundFamily: obs("click", "judged", "JUDGED") },
  polyurethaneFoam: { modulus: mod(11000, 8000, 22000, "compression", "calc", "VITAFOAM_CM3037PDF"), poisson: q(0.2, 0.2, 0.2, "est", "VITAFOAM_CM3037PDF"), layerThickness: q(0.1, 0.1, 0.1, "est", "VITAFOAM_CM3037PDF"), maxStrain: q(0.7, 0.7, 0.7, "est", "VITAFOAM_CM3037PDF"), recovery: q(0.3, 0.3, 0.3, "est", "VITAFOAM_CM3037PDF"), markStays: 0, failureMode: obs("tears", "judged", "JUDGED"), soundFamily: obs("silent", "judged", "JUDGED") },
  down: { modulus: mod(1000, 150, 3500, "compression", "est", "FULLER2015"), poisson: q(0.05, 0.05, 0.05, "est", "FULLER2015"), layerThickness: q(0.14, 0.14, 0.14, "est", "FULLER2015"), maxStrain: q(0.88, 0.88, 0.88, "est", "FULLER2015"), markStays: 1 },
  upholstery: { modulus: mod(8200, 5050, 13900, "sitting person", "est", "NCSU_BIORES_13_3_65"), poisson: q(0.2, 0.2, 0.2, "est", "NCSU_BIORES_13_3_65"), layerThickness: q(0.16, 0.16, 0.16, "est", "NCSU_BIORES_13_3_65"), maxStrain: q(0.68, 0.68, 0.68, "est", "NCSU_BIORES_13_3_65"), recovery: q(0.25, 0.25, 0.25, "est", "NCSU_BIORES_13_3_65"), markStays: 0 },
  rubber: { modulus: mod(2460000, 2000000, 3400000, "elastic", "calc", "WIKIPEDIA_SHORE_DUROMETE"), poisson: q(0.49, 0.49, 0.49, "est", "WIKIPEDIA_SHORE_DUROMETE"), maxStrain: q(0.4, 0.4, 0.4, "est", "WIKIPEDIA_SHORE_DUROMETE"), recovery: q(0.05, 0.05, 0.05, "est", "WIKIPEDIA_SHORE_DUROMETE"), markStays: 0, strength: q(16000000, 8500000, 16700000, "rec", ["DESIGNERDATA_NATURALRUBBER", "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T", "DESIGNERDATA_NL_MATERIALS_PLASTI"]), strengthKind: "tensile", tensile: q(16000000, 8500000, 16700000, "rec", ["DESIGNERDATA_NATURALRUBBER", "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T", "DESIGNERDATA_NL_MATERIALS_PLASTI"]), strainAtBreak: q(5.1, 5.1, 5.1, "spec", "DESIGNERDATA_NL_MATERIALS_PLASTI"), failureMode: obs("stretches", "judged", "JUDGED"), lossFactor: q(0.1, 0.1, 0.1, "calc", "SYONT_WORDPRESS_COM_WP_CONTENT_U"), soundFamily: obs("thud", "judged", "JUDGED") },
  rubberFoam: { modulus: mod(180000, 60000, 360000, "compression", "calc", "ALLSEALSINC_ASTMD1056QUICK"), poisson: q(0.2, 0.2, 0.2, "est", "ALLSEALSINC_ASTMD1056QUICK"), layerThickness: q(0.006, 0.006, 0.006, "est", "ALLSEALSINC_ASTMD1056QUICK"), maxStrain: q(0.65, 0.65, 0.65, "est", "ALLSEALSINC_ASTMD1056QUICK"), recovery: q(0.15, 0.15, 0.15, "est", "ALLSEALSINC_ASTMD1056QUICK"), markStays: 0, failureMode: obs("tears", "judged", "JUDGED"), soundFamily: obs("thud", "judged", "JUDGED") },
  paraffin: { modulus: mod(55700000, 6400000, 150000000, "indentation", "rec", "EDU_ART2012_HOSSAI"), poisson: q(0.38, 0.38, 0.38, "est", "EDU_ART2012_HOSSAI"), maxStrain: q(0.2, 0.2, 0.2, "est", "EDU_ART2012_HOSSAI"), markStays: 1, strength: q(658000, 658000, 658000, "rec", "EDU_ART2012_HOSSAI"), strengthKind: "compressive", failureMode: obs("dents", "judged", "JUDGED"), soundFamily: obs("thud", "judged", "JUDGED") },
  beeswax: { modulus: mod(39000000, 20000000, 255000000, "indentation", "rec", "EDU_ART2012_HOSSAI"), poisson: q(0.4, 0.4, 0.4, "est", "EDU_ART2012_HOSSAI"), maxStrain: q(0.2, 0.2, 0.2, "est", "EDU_ART2012_HOSSAI"), markStays: 1, strength: q(527000, 527000, 527000, "rec", "EDU_ART2012_HOSSAI"), strengthKind: "compressive", failureMode: obs("dents", "judged", "JUDGED"), soundFamily: obs("thud", "judged", "JUDGED") },
  tallow: { fallback: "beeswax", failureMode: obs("dents", "judged", "JUDGED"), soundFamily: obs("thud", "judged", "JUDGED") },
  ivory: { modulus: mod(12500000000, 10000000000, 15000000000, "elastic", "rec", "ARXIV_191206481"), poisson: q(0.3, 0.3, 0.3, "est", "ARXIV_191206481"), recovery: q(0.01, 0.01, 0.01, "est", "ARXIV_191206481"), markStays: 1, failureMode: obs("splinters", "judged", "JUDGED"), soundFamily: obs("click", "judged", "JUDGED"), waterUptake: q(0.28, 0.28, 0.28, "rec", "ARXIV_191206481") },
  bone: { modulus: mod(18000000000, 10000000000, 30000000000, "elastic", "rec", "MDPI20794983_16_5_168"), poisson: q(0.3, 0.3, 0.3, "est", "MDPI20794983_16_5_168"), maxStrain: q(0.02, 0.02, 0.02, "est", "MDPI20794983_16_5_168"), recovery: q(0.01, 0.01, 0.01, "est", "MDPI20794983_16_5_168"), markStays: 0, strength: q(130000000, 130000000, 130000000, "rec", "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"), strengthKind: "tensile", tensile: q(130000000, 130000000, 130000000, "rec", "EN_WIKIPEDIA_ORG_WIKI_ULTIMATE_T"), failureMode: obs("splinters", "judged", "JUDGED"), soundFamily: obs("click", "judged", "JUDGED") },
  amberResin: { fallback: "acrylic", failureMode: obs("shatters", "judged", "JUDGED"), soundFamily: obs("click", "judged", "JUDGED") },
  charcoal: { fallback: "balsa", failureMode: obs("crumbles", "judged", "JUDGED"), soundFamily: obs("crunch", "judged", "JUDGED") },
  tobacco: { state: "loose", failureMode: obs("crumbles", "judged", "JUDGED"), soundFamily: obs("rustle", "judged", "JUDGED") },
  thigh: { modulus: mod(14000, 8500, 45000, "indentation", "calc", "PMC5007013"), poisson: q(0.49, 0.49, 0.49, "est", "PMC5007013"), layerThickness: q(0.045, 0.045, 0.045, "est", "PMC5007013"), maxStrain: q(0.45, 0.45, 0.45, "est", "PMC5007013"), recovery: q(2, 2, 2, "est", "PMC5007013"), markStays: 0 },
  buttock: { modulus: mod(10000, 8000, 35000, "sitting person", "calc", "ISOGAI2022"), poisson: q(0.49, 0.49, 0.49, "est", "ISOGAI2022"), layerThickness: q(0.05, 0.05, 0.05, "est", "ISOGAI2022"), maxStrain: q(0.7, 0.7, 0.7, "est", "ISOGAI2022"), recovery: q(5, 5, 5, "est", "ISOGAI2022"), markStays: 0 },
  calf: { modulus: mod(19400, 11000, 50000, "indentation", "calc", "PMID8823672"), poisson: q(0.49, 0.49, 0.49, "est", "PMID8823672"), layerThickness: q(0.04, 0.04, 0.04, "est", "PMID8823672"), maxStrain: q(0.45, 0.45, 0.45, "est", "PMID8823672"), recovery: q(2, 2, 2, "est", "PMID8823672"), markStays: 0 },
  knee: { modulus: mod(50000, 35000, 180000, "indentation", "est", "PMID26989030"), poisson: q(0.48, 0.48, 0.48, "est", "PMID26989030"), layerThickness: q(0.009, 0.009, 0.009, "est", "PMID26989030"), maxStrain: q(0.4, 0.4, 0.4, "est", "PMID26989030"), recovery: q(1, 1, 1, "est", "PMID26989030"), markStays: 0 },
  shin: { modulus: mod(60000, 40000, 200000, "indentation", "est", "PMC9907614"), poisson: q(0.48, 0.48, 0.48, "est", "PMC9907614"), layerThickness: q(0.005, 0.005, 0.005, "est", "PMC9907614"), maxStrain: q(0.35, 0.35, 0.35, "est", "PMC9907614"), recovery: q(0.5, 0.5, 0.5, "est", "PMC9907614"), markStays: 0 },
  belly: { modulus: mod(10000, 7500, 18000, "indentation", "calc", "REMUS2024"), poisson: q(0.49, 0.49, 0.49, "est", "REMUS2024"), layerThickness: q(0.055, 0.055, 0.055, "est", "REMUS2024"), maxStrain: q(0.65, 0.65, 0.65, "est", "REMUS2024"), recovery: q(1.5, 1.5, 1.5, "est", "REMUS2024"), markStays: 0 },
  palm: { modulus: mod(81500, 39000, 171000, "compression", "calc", "SPARTACUS2021"), poisson: q(0.48, 0.48, 0.48, "est", "SPARTACUS2021"), layerThickness: q(0.008, 0.008, 0.008, "est", "SPARTACUS2021"), maxStrain: q(0.45, 0.45, 0.45, "est", "SPARTACUS2021"), recovery: q(1, 1, 1, "est", "SPARTACUS2021"), markStays: 0 },
};

// Handbook specific gravities are oven-dry mass over volume at 12% moisture, hence the 1.12.
const fpl = (sg) => q(Math.round(sg * 1120), Math.round(sg * 1010), Math.round(sg * 1230), 'calc', 'FPL2010');
const dried = (rho, lo = rho * 0.9, hi = rho * 1.1) => q(rho, Math.round(lo), Math.round(hi), 'rec', 'WOODDB');
const listed = (lo, hi, src = 'ETBSOLID', value = (lo + hi) / 2) => q(value, lo, hi, 'rec', src);
const nist = (rho) => q(rho, rho * 0.99, rho * 1.01, 'rec', 'NISTX');
const clear = (ior, lo, hi, src) => ({
  ior: q(ior, lo, hi, 'rec', src),
  transmission: q(paneTransmission(ior), paneTransmission(hi), paneTransmission(lo), 'calc', src),
});

const E_WOOD = q(0.6, 0.4, 0.65, 'rec', 'FACTBOOK2006');
const E_STEEL = q(0.6, 0.4, 0.8, 'rec', 'FACTBOOK2006');
const E_GLASS = q(0.66, 0.5, 0.9, 'rec', 'FACTBOOK2006');
const E_PLASTIC = q(0.69, 0.4, 0.8, 'rec', 'FACTBOOK2006');
const E_RUBBER = q(0.83, 0.6, 0.85, 'rec', 'FACTBOOK2006');
const E_SOFT_METAL = ASSUME(0.4, 0.2, 0.6);
const E_STONE = ASSUME(0.5, 0.3, 0.7);
const E_CERAMIC = ASSUME(0.5, 0.3, 0.7);
const E_DEAD = ASSUME(0.1, 0, 0.25);

export const MATERIALS = deepFreeze({
  // Woods at about 12% moisture
  oak: mat('wood', q(706, 675, 762, 'calc', 'FPL2010'), [0.45, 0.65], E_WOOD, null, MATERIAL_SOFT_PROPS.oak),
  walnut: mat('wood', fpl(0.55), [0.35, 0.6], E_WOOD, null, MATERIAL_SOFT_PROPS.walnut),
  beech: mat('wood', dried(710), [0.4, 0.6], E_WOOD, null, MATERIAL_SOFT_PROPS.beech),
  maple: mat('wood', fpl(0.63), [0.35, 0.55], E_WOOD, null, MATERIAL_SOFT_PROPS.maple),
  birch: mat('wood', fpl(0.62), [0.4, 0.6], E_WOOD, null, MATERIAL_SOFT_PROPS.birch),
  cherry: mat('wood', fpl(0.5), [0.35, 0.55], E_WOOD, null, MATERIAL_SOFT_PROPS.cherry),
  ashWood: mat('wood', dried(680), [0.45, 0.7], E_WOOD, null, MATERIAL_SOFT_PROPS.ashWood),
  elm: mat('wood', fpl(0.5), [0.5, 0.7], E_WOOD, null, MATERIAL_SOFT_PROPS.elm),
  mahogany: mat('wood', dried(590), [0.3, 0.55], E_WOOD, null, MATERIAL_SOFT_PROPS.mahogany),
  teak: mat('wood', dried(655), [0.45, 0.7], E_WOOD, null, MATERIAL_SOFT_PROPS.teak),
  yew: mat('wood', dried(675), [0.4, 0.6], E_WOOD, null, MATERIAL_SOFT_PROPS.yew),
  ebony: mat('wood', dried(955), [0.2, 0.4], E_WOOD, null, MATERIAL_SOFT_PROPS.ebony),
  briar: mat('wood', dried(910), [0.2, 0.45], E_WOOD, null, MATERIAL_SOFT_PROPS.briar),
  poplar: mat('wood', fpl(0.42), [0.5, 0.75], E_WOOD, null, MATERIAL_SOFT_PROPS.poplar),
  pine: mat('wood', fpl(0.35), [0.55, 0.75], E_WOOD, null, MATERIAL_SOFT_PROPS.pine),
  spruce: mat('wood', fpl(0.4), [0.5, 0.75], E_WOOD, null, MATERIAL_SOFT_PROPS.spruce),
  cedar: mat('wood', fpl(0.32), [0.55, 0.8], E_WOOD, null, MATERIAL_SOFT_PROPS.cedar),
  cypress: mat('wood', fpl(0.46), [0.5, 0.75], E_WOOD, null, MATERIAL_SOFT_PROPS.cypress),
  bamboo: mat('wood', q(675, 500, 850, 'rec', 'WOODDB'), [0.35, 0.55], E_WOOD, null, MATERIAL_SOFT_PROPS.bamboo),
  rattan: mat('wood', ASSUME(500, 350, 700), [0.55, 0.8], E_DEAD, null, MATERIAL_SOFT_PROPS.rattan),
  cork: mat('wood', listed(200, 250), [0.85, 0.95], ASSUME(0.6, 0.5, 0.7), null, MATERIAL_SOFT_PROPS.cork),
  // Metals
  castIron: mat('metal', listed(6800, 7800, 'ETBMETAL', 7200), [0.5, 0.8], E_STEEL, null, MATERIAL_SOFT_PROPS.castIron),
  wroughtIron: mat('metal', q(7750, 7600, 7870, 'rec', 'ETBMETAL'), [0.45, 0.8], E_STEEL, null, MATERIAL_SOFT_PROPS.wroughtIron),
  steel: mat('metal', q(7850, 7750, 7900, 'rec', 'ETBMETAL'), [0.2, 0.5], E_STEEL, null, MATERIAL_SOFT_PROPS.steel),
  stainlessSteel: mat('metal', listed(7480, 8000, 'ETBMETAL', 7900), [0.15, 0.45], E_STEEL, null, MATERIAL_SOFT_PROPS.stainlessSteel),
  brass: mat('metal', listed(8400, 8730, 'ETBMETAL', 8530), [0.15, 0.4], E_SOFT_METAL, null, MATERIAL_SOFT_PROPS.brass),
  bronze: mat('metal', listed(7400, 8900, 'ETBMETAL', 8600), [0.25, 0.55], E_SOFT_METAL, null, MATERIAL_SOFT_PROPS.bronze),
  copper: mat('metal', nist(8960), [0.2, 0.5], E_SOFT_METAL, null, MATERIAL_SOFT_PROPS.copper),
  aluminium: mat('metal', nist(2699), [0.2, 0.45], E_SOFT_METAL, null, MATERIAL_SOFT_PROPS.aluminium),
  silver: mat('metal', nist(10500), [0.05, 0.25], E_SOFT_METAL, null, MATERIAL_SOFT_PROPS.silver),
  gold: mat('metal', nist(19320), [0.05, 0.25], E_SOFT_METAL, null, MATERIAL_SOFT_PROPS.gold),
  lead: mat('metal', nist(11350), [0.5, 0.8], E_DEAD, null, MATERIAL_SOFT_PROPS.lead),
  zinc: mat('metal', nist(7133), [0.35, 0.6], E_SOFT_METAL, null, MATERIAL_SOFT_PROPS.zinc),
  // Stone and masonry
  marble: mat('stone', listed(2600, 2800), [0.1, 0.45], E_STONE, null, MATERIAL_SOFT_PROPS.marble),
  granite: mat('stone', listed(2600, 2800), [0.1, 0.5], E_STONE, null, MATERIAL_SOFT_PROPS.granite),
  limestone: mat('stone', listed(2700, 2800), [0.6, 0.9], E_STONE, null, MATERIAL_SOFT_PROPS.limestone),
  sandstone: mat('stone', listed(2100, 2400), [0.75, 0.95], E_STONE, null, MATERIAL_SOFT_PROPS.sandstone),
  slateStone: mat('stone', listed(2600, 3300, 'ETBSOLID', 2800), [0.5, 0.8], E_STONE, null, MATERIAL_SOFT_PROPS.slateStone),
  alabaster: mat('stone', listed(2700, 2800), [0.2, 0.5], E_STONE, null, MATERIAL_SOFT_PROPS.alabaster),
  brick: mat('stone', listed(1400, 2400, 'ETBSOLID', 1900), [0.8, 0.95], E_STONE, null, MATERIAL_SOFT_PROPS.brick),
  concrete: mat('stone', listed(2000, 2400, 'ETBSOLID', 2300), [0.7, 0.95], E_STONE, null, MATERIAL_SOFT_PROPS.concrete),
  plaster: mat('stone', ASSUME(1200, 800, 1700), [0.85, 0.95], E_DEAD, null, MATERIAL_SOFT_PROPS.plaster),
  // Ceramic
  porcelain: mat('ceramic', listed(2300, 2500), [0.05, 0.3], E_CERAMIC, null, MATERIAL_SOFT_PROPS.porcelain),
  stoneware: mat('ceramic', ASSUME(2200, 2000, 2400), [0.3, 0.8], E_CERAMIC, null, MATERIAL_SOFT_PROPS.stoneware),
  earthenware: mat('ceramic', q(1900, 1700, 2200, 'est', 'ETBSOLID'), [0.7, 0.95], E_CERAMIC, null, MATERIAL_SOFT_PROPS.earthenware),
  fritware: mat('ceramic', ASSUME(2100, 1900, 2300), [0.1, 0.4], E_CERAMIC, null, MATERIAL_SOFT_PROPS.fritware),
  clay: mat('ceramic', listed(1800, 2600, 'ETBSOLID', 1900), [0.8, 0.95], E_DEAD, null, MATERIAL_SOFT_PROPS.clay),
  meerschaum: mat('ceramic', listed(1000, 1300), [0.3, 0.6], E_CERAMIC, null, MATERIAL_SOFT_PROPS.meerschaum),
  // Glass
  sodaGlass: mat('glass', q(2500, 2400, 2800, 'rec', 'ETBSOLID'), [0, 0.05], E_GLASS, clear(1.52, 1.51, 1.53, 'RUBIN1985'), MATERIAL_SOFT_PROPS.sodaGlass),
  leadGlass: mat('glass', q(3100, 2900, 5900, 'rec', 'ETBSOLID'), [0, 0.03], E_GLASS, clear(1.62, 1.57, 1.75, 'ETBREFR'), MATERIAL_SOFT_PROPS.leadGlass),
  borosilicateGlass: mat('glass', nist(2230), [0, 0.05], E_GLASS, { ...clear(1.47, 1.46, 1.48, 'ASSUMED'), ior: ASSUME(1.47, 1.46, 1.48) }, MATERIAL_SOFT_PROPS.borosilicateGlass),
  // Leather and textile
  leather: mat('leather', q(860, 800, 1000, 'rec', 'ETBSOLID'), [0.4, 0.75], E_DEAD, null, MATERIAL_SOFT_PROPS.leather),
  parchment: mat('leather', ASSUME(1100, 900, 1300), [0.6, 0.85], E_DEAD, null, MATERIAL_SOFT_PROPS.parchment),
  wool: mat('textile', q(320, 80, 450, 'rec', 'SZATKOWSKI2025'), [0.85, 1], E_DEAD, null, MATERIAL_SOFT_PROPS.wool),
  felt: mat('textile', ASSUME(250, 150, 400), [0.9, 1], E_DEAD, null, MATERIAL_SOFT_PROPS.felt),
  linen: mat('textile', ASSUME(450, 250, 700), [0.8, 0.95], E_DEAD, null, MATERIAL_SOFT_PROPS.linen),
  cotton: mat('textile', ASSUME(400, 200, 700), [0.8, 0.95], E_DEAD, null, MATERIAL_SOFT_PROPS.cotton),
  silk: mat('textile', ASSUME(400, 200, 700), [0.35, 0.7], E_DEAD, null, MATERIAL_SOFT_PROPS.silk),
  velvet: mat('textile', ASSUME(250, 150, 400), [0.85, 1], E_DEAD, null, MATERIAL_SOFT_PROPS.velvet),
  // Paper
  paper: mat('paper', listed(700, 1150, 'ETBSOLID', 800), [0.75, 0.95], E_DEAD, null, MATERIAL_SOFT_PROPS.paper),
  cardboard: mat('paper', q(700, 600, 850, 'rec', 'ETBSOLID'), [0.8, 0.95], E_DEAD, null, MATERIAL_SOFT_PROPS.cardboard),
  papyrus: mat('paper', ASSUME(600, 400, 800), [0.8, 0.95], E_DEAD, null, MATERIAL_SOFT_PROPS.papyrus),
  // Plastics
  acrylic: mat('plastic', nist(1190), [0, 0.2], E_PLASTIC, clear(1.49, 1.48, 1.5, 'ETBREFR'), MATERIAL_SOFT_PROPS.acrylic),
  polycarbonate: mat('plastic', q(1200, 1180, 1220, 'rec', 'PBVALUES'), [0, 0.3], E_PLASTIC, clear(1.585, 1.58, 1.59, 'PBVALUES'), MATERIAL_SOFT_PROPS.polycarbonate),
  pet: mat('plastic', nist(1380), [0.1, 0.5], E_PLASTIC, clear(1.575, 1.57, 1.58, 'PBVALUES'), MATERIAL_SOFT_PROPS.pet),
  polypropylene: mat('plastic', q(900, 890, 920, 'rec', 'PBVALUES'), [0.3, 0.6], E_PLASTIC, null, MATERIAL_SOFT_PROPS.polypropylene),
  polyethylene: mat('plastic', nist(930), [0.35, 0.65], E_PLASTIC, null, MATERIAL_SOFT_PROPS.polyethylene),
  polystyrene: mat('plastic', nist(1060), [0.2, 0.5], E_PLASTIC, null, MATERIAL_SOFT_PROPS.polystyrene),
  abs: mat('plastic', q(1060, 1030, 1080, 'rec', 'ETBSOLID'), [0.25, 0.55], E_PLASTIC, null, MATERIAL_SOFT_PROPS.abs),
  pvc: mat('plastic', listed(1390, 1420), [0.3, 0.6], E_PLASTIC, null, MATERIAL_SOFT_PROPS.pvc),
  nylon: mat('plastic', listed(1120, 1170), [0.3, 0.6], E_PLASTIC, null, MATERIAL_SOFT_PROPS.nylon),
  bakelite: mat('plastic', q(1360, 1300, 1450, 'rec', 'ETBSOLID'), [0.15, 0.4], E_PLASTIC, null, MATERIAL_SOFT_PROPS.bakelite),
  ebonite: mat('plastic', q(1150, 1100, 1250, 'rec', 'ETBSOLID'), [0.1, 0.35], E_PLASTIC, null, MATERIAL_SOFT_PROPS.ebonite),
  celluloid: mat('plastic', q(1400, 1350, 1450, 'rec', 'ETBSOLID'), [0.1, 0.35], E_PLASTIC, null, MATERIAL_SOFT_PROPS.celluloid),
  polyurethaneFoam: mat('foam', q(30, 20, 60, 'rec', 'ETBSOLID'), [0.9, 1], E_DEAD, null, MATERIAL_SOFT_PROPS.polyurethaneFoam),
  down: mat('fill', q(20, 5, 45, 'est', 'WILDE2004'), [0.95, 1], E_DEAD, null, MATERIAL_SOFT_PROPS.down),
  upholstery: mat('upholstery', q(45, 25, 80, 'rec', 'GOSSELIN2015'), [0.85, 1], E_DEAD, null, MATERIAL_SOFT_PROPS.upholstery),
  // Rubber
  rubber: mat('rubber', q(1100, 920, 1200, 'rec', 'ETBSOLID'), [0.75, 0.95], E_RUBBER, null, MATERIAL_SOFT_PROPS.rubber),
  rubberFoam: mat('foam', listed(60, 250, 'ETBSOLID', 120), [0.9, 1], E_DEAD, null, MATERIAL_SOFT_PROPS.rubberFoam),
  // Wax and animal materials
  paraffin: mat('wax', q(900, 880, 930, 'rec', 'ETBSOLID'), [0.35, 0.6], E_DEAD, null, MATERIAL_SOFT_PROPS.paraffin),
  beeswax: mat('wax', q(960, 950, 970, 'rec', 'ETBSOLID'), [0.35, 0.6], E_DEAD, null, MATERIAL_SOFT_PROPS.beeswax),
  tallow: mat('wax', listed(900, 970, 'ETBSOLID', 950), [0.4, 0.65], E_DEAD, null, MATERIAL_SOFT_PROPS.tallow),
  ivory: mat('bone', listed(1800, 1900), [0.25, 0.45], ASSUME(0.6, 0.4, 0.8), null, MATERIAL_SOFT_PROPS.ivory),
  bone: mat('bone', listed(1700, 2000), [0.5, 0.9], ASSUME(0.5, 0.3, 0.7), null, MATERIAL_SOFT_PROPS.bone),
  amberResin: mat('bone', listed(1060, 1100), [0.05, 0.25], ASSUME(0.5, 0.3, 0.7), null, MATERIAL_SOFT_PROPS.amberResin),
  charcoal: mat('fuel', listed(300, 600, 'ETBSOLID', 400), [0.85, 0.98], E_DEAD, null, MATERIAL_SOFT_PROPS.charcoal),
  tobacco: mat('fuel', q(280, 200, 360, 'est', 'NCI'), [0.75, 0.95], E_DEAD, null, MATERIAL_SOFT_PROPS.tobacco),
  // Soft tissues at rest (effective mechanical values for drawing; no medical claims)
  thigh: mat('tissue', TISSUE_RHO, [0.55, 0.8], E_DEAD, null, MATERIAL_SOFT_PROPS.thigh),
  buttock: mat('tissue', TISSUE_RHO, [0.55, 0.8], E_DEAD, null, MATERIAL_SOFT_PROPS.buttock),
  calf: mat('tissue', TISSUE_RHO, [0.55, 0.8], E_DEAD, null, MATERIAL_SOFT_PROPS.calf),
  knee: mat('tissue', TISSUE_RHO, [0.55, 0.8], E_DEAD, null, MATERIAL_SOFT_PROPS.knee),
  shin: mat('tissue', TISSUE_RHO, [0.55, 0.8], E_DEAD, null, MATERIAL_SOFT_PROPS.shin),
  belly: mat('tissue', TISSUE_RHO, [0.55, 0.8], E_DEAD, null, MATERIAL_SOFT_PROPS.belly),
  palm: mat('tissue', TISSUE_RHO, [0.55, 0.8], E_DEAD, null, MATERIAL_SOFT_PROPS.palm),
});

/**
 * Registry key of each physically meaningful atelier material name. Colour-ladder and emitter
 * names (`coal`, `ash`, `ink`, `slate`, `amber`, `ember`, ...) carry no substance and are absent
 * here and from `MATERIALS`, so a part painted with one needs an explicit body rule.
 */
export const MATERIAL_ALIASES = Object.freeze({
  herringboneOak: 'oak', verdigris: 'copper', travertine: 'limestone',
  terracotta: 'earthenware', zellige: 'earthenware', flutedGlass: 'sodaGlass',
  floorboard: 'oak', wainscot: 'walnut', bark: 'oak', ashlar: 'limestone', tile: 'earthenware',
  terrazzo: 'concrete', slateBoard: 'slateStone', wetSlate: 'slateStone', plinthSlab: 'limestone',
  stainless: 'stainlessSteel', chrome: 'steel', bronzeDark: 'bronze', gold: 'brass',
  woolTwill: 'wool', ruledPaper: 'paper', ruledPaperTurn: 'paper', pages: 'paper',
  bookOxblood: 'cardboard', bookSlate: 'cardboard', bookOlive: 'cardboard', wax: 'beeswax',
  lampGlass: 'sodaGlass', nightGlass: 'sodaGlass', nightGlassFrost: 'sodaGlass',
  fresnelGlass: 'sodaGlass', clearGlass: 'sodaGlass', mirror: 'sodaGlass', opticalGlass: 'sodaGlass',
  crystalGlass: 'leadGlass', plastic: 'polypropylene', plasticGloss: 'abs',
});

/** Registry key for an atelier material name or registry key; `null` when it has no physics. */
export function materialKeyOf(name) {
  if (Object.prototype.hasOwnProperty.call(MATERIALS, name)) return name;
  return Object.prototype.hasOwnProperty.call(MATERIAL_ALIASES, name) ? MATERIAL_ALIASES[name] : null;
}

export function getMaterial(name) {
  const key = materialKeyOf(name);
  if (!key) throw new RangeError(`getMaterial: unknown material "${name}"`);
  return MATERIALS[key];
}

const listedMu = (muS, muK = null) => ({ muS, muK });
const fr = (value, lo = value * 0.8, hi = value * 1.2) => q(value, lo, hi, 'rec', 'ETBFRIC');

/**
 * Dry sliding pairs keyed by `a|b` in alphabetical order. Keys are materials or families.
 * Values depend on finish and speed; the spread is part of the datum.
 */
export const FRICTION = deepFreeze({
  'oak|oak': listedMu(fr(0.62, 0.54, 0.62), fr(0.48, 0.32, 0.48)),
  'wood|wood': listedMu(fr(0.38, 0.25, 0.5), q(0.35, 0.3, 0.5, 'rec', 'FPL2010')),
  'metal|wood': listedMu(fr(0.4, 0.2, 0.6), q(0.35, 0.3, 0.5, 'rec', 'FPL2010')),
  'stone|wood': listedMu(fr(0.3, 0.2, 0.4)),
  'concrete|wood': listedMu(fr(0.62)),
  'brick|wood': listedMu(fr(0.6)),
  'castIron|oak': listedMu(fr(0.49)),
  'leather|wood': listedMu(fr(0.35, 0.3, 0.4)),
  'leather|metal': listedMu(fr(0.5, 0.4, 0.6), fr(0.5, 0.3, 0.56)),
  'ceramic|wood': listedMu(ASSUME(0.35, 0.25, 0.5), ASSUME(0.3, 0.2, 0.4)),
  'glass|wood': listedMu(ASSUME(0.35, 0.2, 0.5), ASSUME(0.3, 0.2, 0.4)),
  'paper|wood': listedMu(ASSUME(0.4, 0.25, 0.6), ASSUME(0.35, 0.2, 0.5)),
  'textile|wood': listedMu(ASSUME(0.4, 0.25, 0.6), ASSUME(0.35, 0.2, 0.5)),
  'plastic|wood': listedMu(ASSUME(0.35, 0.2, 0.5), ASSUME(0.3, 0.2, 0.4)),
  'rubber|wood': listedMu(ASSUME(0.75, 0.5, 0.95), ASSUME(0.65, 0.4, 0.85)),
  'concrete|rubber': listedMu(fr(0.72, 0.6, 0.85)),
  'cardboard|rubber': listedMu(fr(0.65, 0.5, 0.8)),
  'rubber|rubber': listedMu(fr(1.16)),
  'glass|glass': listedMu(fr(0.95, 0.9, 1), fr(0.4)),
  'glass|metal': listedMu(fr(0.6, 0.5, 0.7)),
  'steel|steel': listedMu(fr(0.65, 0.5, 0.8), fr(0.42)),
  'brass|steel': listedMu(fr(0.51), fr(0.44)),
  'aluminium|steel': listedMu(fr(0.61), fr(0.47)),
  'bronze|castIron': listedMu(fr(0.22)),
  'acrylic|acrylic': listedMu(fr(0.8)),
  'acrylic|steel': listedMu(fr(0.45, 0.4, 0.5)),
  'polystyrene|polystyrene': listedMu(fr(0.5)),
  'polystyrene|steel': listedMu(fr(0.33, 0.3, 0.35)),
  'nylon|nylon': listedMu(fr(0.2, 0.15, 0.25)),
  'nylon|steel': listedMu(fr(0.4)),
  'castIron|paper': listedMu(fr(0.2)),
  default: listedMu(ASSUME(0.4, 0.2, 0.7), ASSUME(0.3, 0.15, 0.6)),
});

const pairKey = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** Most specific friction record for two materials: exact pair, then family pair, then default. */
export function frictionBetween(a, b) {
  const ka = materialKeyOf(a);
  const kb = materialKeyOf(b);
  if (!ka || !kb) throw new RangeError(`frictionBetween: unknown material "${ka ? b : a}"`);
  const fa = MATERIALS[ka].family;
  const fb = MATERIALS[kb].family;
  return (
    FRICTION[pairKey(ka, kb)] ||
    FRICTION[pairKey(ka, fb)] ||
    FRICTION[pairKey(fa, kb)] ||
    FRICTION[pairKey(fa, fb)] ||
    FRICTION.default
  );
}

// ── 3. Family Plausibility Bands ─────────────────────────────────────────────

const band = (w, d, h, mass, bulk, src, extra = {}) => ({
  w, d, h, mass, bulk, seatY: null, basis: 'est', src, ...extra,
});

/**
 * Envelopes around recorded and published objects. `w`, `d`, `h` are bounding-box metres,
 * `mass` is kilograms, `bulk` is mass over bounding-box volume (kg/m^3). A `form` narrows its
 * family: bulk density separates forms far better than mass alone, so an error in density,
 * scale or units almost always leaves its form band even when the mass looks reasonable.
 */
export const FAMILY_BANDS = deepFreeze({
  chair: {
    label: 'Chairs and stools',
    overall: band([0.25, 1.15], [0.22, 1.2], [0.25, 1.5], [0.8, 55], [8, 450], ['MET', 'VAM', 'MAKERS'], { seatY: [0, 0.9] }),
    forms: {
      frame: band([0.35, 0.85], [0.3, 0.95], [0.5, 1.5], [1.2, 18], [10, 70], ['MET', 'VAM', 'MAKERS'], { seatY: [0.24, 0.53] }),
      stool: band([0.25, 0.7], [0.22, 0.7], [0.25, 0.72], [0.8, 16], [15, 330], ['MET', 'VAM'], { seatY: [0.25, 0.72] }),
      bar_stool: band([0.28, 0.65], [0.28, 0.65], [0.6, 1.2], [2, 22], [10, 160], ['VAM', 'NKBA'], { seatY: [0.58, 0.88] }),
      upholstered: band([0.55, 1.15], [0.6, 1.2], [0.55, 1.2], [8, 55], [20, 85], ['VAM', 'MAKERS'], { seatY: [0.32, 0.52] }),
      metal: band([0.4, 0.95], [0.4, 0.95], [0.6, 1.15], [3, 40], [15, 140], ['VAM', 'MAKERS'], { seatY: [0.32, 0.53] }),
      floor: band([0.28, 0.7], [0.35, 0.8], [0.25, 0.7], [0.8, 9], [10, 90], ['MAKERS'], { seatY: [0, 0.14] }),
    },
  },
  sofa: {
    label: 'Sofas, benches, daybeds',
    overall: band([0.9, 3.4], [0.35, 2.1], [0.35, 1.5], [10, 260], [10, 220], ['MET', 'VAM', 'MAKERS'], { seatY: [0.2, 0.55] }),
    forms: {
      upholstered: band([1.1, 3.4], [0.6, 1.3], [0.5, 1.2], [15, 160], [13, 75], ['MAKERS'], { seatY: [0.32, 0.52] }),
      frame: band([0.9, 3.3], [0.35, 1.35], [0.6, 1.5], [12, 220], [10, 180], ['MET', 'VAM'], { seatY: [0.35, 0.55] }),
      platform: band([1.5, 2.4], [0.6, 2.1], [0.2, 1.2], [15, 220], [15, 180], ['MET', 'VAM'], { seatY: [0.2, 0.55] }),
    },
  },
  table: {
    label: 'Tables and desks',
    overall: band([0.35, 4.5], [0.3, 2], [0.2, 1.3], [2, 320], [8, 260], ['ADA2010', 'NKBA', 'MOMA']),
    forms: {
      dining: band([0.6, 4.5], [0.55, 1.8], [0.68, 0.8], [8, 200], [8, 160], ['MOMA', 'ADA2010']),
      desk: band([0.7, 2.7], [0.45, 1.3], [0.68, 0.9], [12, 260], [15, 220], ['MOMA', 'BIFMA2006']),
      bench: band([0.8, 3], [0.45, 1], [0.75, 1.3], [15, 320], [20, 260], ['BIFMA2006']),
      low: band([0.35, 1.6], [0.3, 1.2], [0.2, 0.55], [2, 80], [15, 260], ['CMA']),
    },
  },
  vessel: {
    label: 'Vases and vessels',
    overall: band([0.02, 0.8], [0.02, 0.8], [0.015, 1.3], [0.01, 60], [15, 1900], ['MET', 'VAM']),
    forms: {
      ceramic: band([0.03, 0.8], [0.03, 0.8], [0.03, 1.3], [0.05, 60], [40, 1200], ['MET', 'VAM']),
      glass: band([0.02, 0.6], [0.02, 0.6], [0.03, 0.9], [0.03, 20], [40, 1100], ['MET', 'VAM']),
      metal: band([0.03, 0.8], [0.03, 0.8], [0.015, 1.2], [0.05, 60], [40, 1900], ['VAM']),
      filled: band([0.05, 0.13], [0.05, 0.13], [0.15, 0.42], [0.4, 3.2], [500, 1500], ['ASSUMED']),
      cup: band([0.05, 0.2], [0.05, 0.2], [0.015, 0.16], [0.03, 0.8], [90, 1300], ['VAM']),
    },
  },
  chandelier: {
    label: 'Chandeliers and hanging lights',
    overall: band([0.12, 4], [0.05, 4], [0.05, 5], [0.2, 1000], [1.5, 260], ['VAM', 'MET', 'MAKERS']),
    forms: {
      metal: band([0.3, 3], [0.3, 3], [0.2, 3.5], [2, 900], [15, 110], ['VAM']),
      glass: band([0.3, 3], [0.3, 3], [0.3, 4], [4, 900], [15, 170], ['VAM', 'MAKERS']),
      paper: band([0.2, 1.5], [0.2, 1.5], [0.2, 2.5], [0.2, 6], [1.5, 20], ['MAKERS']),
      ring: band([0.3, 3], [0.3, 3], [0.03, 0.4], [1, 60], [20, 260], ['MAKERS']),
      pendant: band([0.12, 0.9], [0.12, 0.9], [0.15, 3], [0.4, 25], [3, 200], ['VAM', 'MOMA']),
    },
  },
  screen: {
    label: 'Screens and displays',
    overall: band([0.05, 30], [0.005, 1], [0.08, 21], [0.08, 3000], [0.5, 2600], ['SMG', 'VAM', 'MAKERS']),
    forms: {
      projection: band([1, 30], [0.005, 1], [0.6, 21], [3, 3000], [0.5, 400], ['SMPTE431']),
      crt_console: band([0.4, 1.3], [0.25, 0.85], [0.6, 1.25], [20, 110], [90, 270], ['SMG']),
      crt_table: band([0.15, 0.95], [0.18, 0.75], [0.15, 0.8], [2.5, 95], [140, 330], ['SMG', 'MAKERS']),
      flat: band([0.3, 2.6], [0.008, 0.16], [0.2, 1.5], [2, 90], [200, 700], ['MAKERS']),
      laptop: band([0.22, 0.45], [0.18, 0.4], [0.01, 0.08], [0.8, 5], [500, 2000], ['MAKERS']),
      handheld: band([0.05, 0.3], [0.005, 0.03], [0.09, 0.36], [0.08, 1.2], [900, 2600], ['MAKERS']),
    },
  },
  book: {
    label: 'Books and written media',
    overall: band([0.02, 25], [0.0001, 0.9], [0.0001, 0.6], [0.003, 45], [60, 2300], ['MET', 'VAM']),
    forms: {
      tablet: band([0.02, 0.35], [0.01, 0.4], [0.01, 0.4], [0.02, 9], [500, 2300], ['MET', 'SMG']),
      codex: band([0.05, 0.6], [0.004, 0.65], [0.004, 0.65], [0.03, 45], [350, 1300], ['MET', 'VAM']),
      open: band([0.1, 1.2], [0.1, 0.9], [0.002, 0.3], [0.03, 25], [200, 1300], ['MET', 'VAM']),
      row: band([0.03, 3], [0.08, 0.6], [0.1, 0.65], [0.2, 120], [250, 1200], ['ASSUMED']),
      scroll: band([0.05, 25], [0.01, 0.6], [0.0005, 0.6], [0.02, 6], [60, 1300], ['MET']),
      loose: band([0.05, 0.9], [0.0001, 0.8], [0.0001, 0.6], [0.003, 3], [60, 1200], ['CARSON1952']),
    },
  },
  door: {
    label: 'Doors',
    overall: band([0.45, 5], [0.015, 3.2], [1.4, 5], [6, 4000], [15, 8900], ['MET', 'VAM', 'ADA2010']),
    forms: {
      leaf: band([0.45, 1.7], [0.015, 0.25], [1.4, 3.6], [6, 260], [100, 1100], ['MET', 'VAM']),
      framed: band([0.55, 3], [0.03, 0.6], [1.5, 4.2], [15, 500], [60, 900], ['MET', 'VAM']),
      glass: band([0.6, 1.4], [0.008, 0.12], [1.9, 3], [25, 160], [200, 2600], ['MAKERS']),
      paper: band([0.45, 1.1], [0.015, 0.06], [1.4, 2.6], [2, 14], [40, 400], ['ASSUMED']),
      bronze: band([0.6, 5], [0.02, 0.4], [1.8, 5], [150, 4000], [500, 8900], ['VAM']),
      revolving: band([1.6, 3.2], [1.6, 3.2], [2.1, 3.4], [250, 2500], [15, 160], ['MAKERS']),
    },
  },
  window: {
    label: 'Windows',
    overall: band([0.2, 14], [0.004, 3], [0.25, 20], [1, 30000], [8, 2900], ['MET', 'VAM']),
    forms: {
      casement: band([0.25, 1.6], [0.02, 0.35], [0.3, 2.6], [2, 120], [40, 900], ['MET', 'VAM']),
      sash: band([0.45, 1.8], [0.05, 0.35], [0.7, 3.2], [12, 220], [50, 800], ['ASSUMED']),
      leaded: band([0.2, 3], [0.005, 0.12], [0.3, 6], [1, 400], [100, 2700], ['VAM', 'MET']),
      lattice: band([0.2, 3], [0.01, 0.6], [0.2, 3], [1, 200], [30, 700], ['MET']),
      stone: band([0.3, 14], [0.04, 0.8], [0.4, 20], [20, 30000], [200, 2800], ['MET']),
      glazed: band([0.4, 6], [0.004, 0.3], [0.4, 6], [5, 1500], [60, 2600], ['ASSUMED']),
    },
  },
  smoking: {
    label: 'Smoking articles and accessories',
    overall: band([0.006, 0.75], [0.005, 0.3], [0.005, 0.3], [0.0005, 3], [15, 9000], ['SMG', 'VAM']),
    forms: {
      cigar: band([0.07, 0.24], [0.008, 0.026], [0.008, 0.026], [0.001, 0.025], [130, 420], ['NCI', 'RICE1976']),
      cigarette: band([0.065, 0.125], [0.005, 0.01], [0.005, 0.01], [0.0005, 0.0015], [120, 420], ['ASSUMED']),
      pipe: band([0.08, 0.6], [0.015, 0.09], [0.02, 0.2], [0.01, 0.5], [25, 700], ['SMG', 'VAM']),
      ashtray: band([0.06, 0.3], [0.06, 0.3], [0.012, 0.16], [0.05, 3], [60, 5500], ['SMG', 'MOMA']),
      lighter: band([0.02, 0.12], [0.008, 0.08], [0.03, 0.12], [0.01, 0.4], [300, 4500], ['SMG']),
      small: band([0.02, 0.3], [0.005, 0.12], [0.005, 0.12], [0.001, 0.5], [30, 9000], ['VAM', 'SMG']),
    },
  },
  stick: {
    label: 'Staffs, walking sticks, canes',
    overall: band([0.012, 0.5], [0.012, 0.3], [0.7, 3.8], [0.1, 6], [2, 1100], ['SMG', 'VAM', 'MET']),
    forms: {
      cane: band([0.015, 0.22], [0.012, 0.12], [0.7, 1.25], [0.1, 1], [4, 900], ['SMG', 'VAM', 'BRADLEY2011']),
      staff: band([0.02, 0.35], [0.02, 0.15], [1.3, 3.8], [0.35, 3.2], [4, 1000], ['MET']),
      crosier: band([0.05, 0.3], [0.02, 0.15], [1.1, 2.2], [0.8, 6], [15, 700], ['VAM', 'MET']),
    },
  },

  sign: {
    label: 'Shop, street and trade signs',
    overall: band([0.03, 8], [0.001, 2], [0.08, 6], [0.01, 900], [3, 9000], ['ASSUMED']),
    forms: {
      board: band([0.15, 8], [0.01, 0.4], [0.15, 3], [0.8, 120], [15, 1600], ['ASSUMED']),
      blade: band([0.03, 0.4], [0.2, 1.6], [0.3, 2], [1, 60], [15, 900], ['ASSUMED']),
      box: band([0.08, 6], [0.05, 1.2], [0.3, 2], [1, 160], [15, 900], ['ASSUMED']),
      plate: band([0.12, 3], [0.005, 0.06], [0.08, 1.2], [0.15, 60], [120, 9000], ['ASSUMED']),
      painted: band([0.1, 12], [0.0005, 0.05], [0.05, 8], [0.01, 5], [3, 9000], ['ASSUMED']),
      standing: band([0.3, 1.4], [0.15, 1], [0.15, 1.8], [0.6, 40], [12, 700], ['ASSUMED']),
      shutter: band([0.7, 5], [0.05, 0.6], [1.4, 4], [12, 300], [25, 900], ['ASSUMED']),
      stone: band([0.3, 4], [0.03, 0.6], [0.15, 1.2], [8, 900], [900, 2900], ['ASSUMED']),
    },
  },
  streetlamp: {
    label: 'Street lamps',
    overall: band([0.1, 40], [0.1, 40], [0.2, 14], [0.8, 1500], [0.05, 2600], ['ASSUMED']),
    forms: {
      post: band([0.2, 5], [0.2, 5], [1.8, 14], [20, 1500], [3, 900], ['ASSUMED']),
      bracket: band([0.1, 1.2], [0.2, 3.5], [0.3, 2.2], [1.5, 90], [3, 600], ['ASSUMED']),
      strung: band([0.2, 40], [0.2, 40], [0.2, 6], [0.8, 80], [0.05, 400], ['ASSUMED']),
      stone: band([0.3, 1.2], [0.3, 1.2], [0.8, 3.2], [60, 1500], [300, 2600], ['ASSUMED']),
    },
  },

  // Support families for the engine's general furniture, lights, devices and instruments
  storage: {
    label: 'Cases, cabinets and shelving',
    overall: band([0.4, 4], [0.12, 0.8], [0.4, 2.8], [6, 450], [20, 320], ['VAM', 'ASSUMED']),
    forms: {},
  },
  stand: {
    label: 'Lecterns, pedestals and stands',
    overall: band([0.25, 1.1], [0.25, 1.1], [0.4, 2.3], [3, 900], [4, 2900], ['ASSUMED']),
    forms: {
      frame: band([0.25, 1.1], [0.25, 1.1], [0.8, 2.3], [3, 70], [4, 320], ['ASSUMED']),
      stone: band([0.25, 1.1], [0.25, 1.1], [0.4, 1.8], [40, 900], [400, 2900], ['ASSUMED']),
    },
  },
  lamp: {
    label: 'Portable and standing lights',
    overall: band([0.05, 0.7], [0.05, 0.7], [0.08, 2.6], [0.1, 90], [8, 1500], ['ASSUMED']),
    forms: {
      table: band([0.05, 0.6], [0.05, 0.6], [0.08, 0.9], [0.1, 9], [15, 1500], ['ASSUMED']),
      floor: band([0.18, 0.7], [0.18, 0.7], [1, 2.6], [3, 90], [8, 420], ['ASSUMED']),
      hand: band([0.06, 0.35], [0.06, 0.35], [0.15, 0.6], [0.3, 5], [40, 700], ['ASSUMED']),
      wall: band([0.08, 0.5], [0.1, 0.6], [0.15, 1], [0.5, 15], [15, 500], ['ASSUMED']),
    },
  },
  device: {
    label: 'Writing, trading and communication devices',
    overall: band([0.02, 1.2], [0.005, 0.9], [0.005, 1.8], [0.008, 220], [80, 5500], ['SMG', 'ASSUMED']),
    forms: {
      pen: band([0.09, 0.2], [0.006, 0.02], [0.006, 0.02], [0.008, 0.06], [400, 3500], ['ASSUMED']),
      desktop: band([0.12, 0.6], [0.12, 0.5], [0.06, 0.6], [0.6, 40], [100, 1200], ['SMG']),
      cabinet: band([0.4, 1.2], [0.35, 0.9], [0.8, 1.8], [40, 220], [90, 420], ['ASSUMED']),
      pocket: band([0.03, 0.12], [0.03, 0.25], [0.005, 0.04], [0.03, 0.3], [250, 5500], ['ASSUMED']),
    },
  },
  decor: {
    label: 'Framed works and hangings',
    overall: band([0.1, 12], [0.002, 12], [0.004, 5], [0.1, 1500], [15, 900], ['ASSUMED']),
    forms: {},
  },
  instrument: {
    label: 'Mechanical and precision instruments',
    overall: band([0.05, 2.2], [0.04, 1.2], [0.03, 2.4], [0.1, 260], [8, 3000], ['ASSUMED']),
    forms: {},
  },

  // Building elements. Mass follows size here, so bulk density is what tells the forms apart.
  column: {
    label: 'Columns, piers and posts',
    overall: band([0.08, 6], [0.08, 6], [1.4, 24], [40, 700000], [35, 4000], ['VITRUVIUS', 'ASSUMED']),
    forms: {
      stone: band([0.2, 6], [0.2, 6], [1.4, 24], [80, 700000], [400, 1750], ['VITRUVIUS']),
      pier: band([0.35, 3.5], [0.35, 3.5], [1.4, 16], [250, 300000], [1100, 1700], ['ASSUMED']),
      timber: band([0.5, 4], [0.5, 4], [1.8, 10], [40, 9000], [35, 120], ['ASSUMED']),
      iron: band([0.08, 1.2], [0.08, 1.2], [1.8, 12], [60, 15000], [1100, 4000], ['ASSUMED']),
      concrete: band([0.18, 6], [0.18, 6], [1.8, 14], [150, 150000], [150, 2200], ['ASSUMED']),
    },
  },
  span: {
    label: 'Lintels, arches, arcades, slabs and porches',
    overall: band([0.8, 20], [0.08, 12], [0.12, 14], [8, 250000], [120, 3000], ['VITRUVIUS', 'ASSUMED']),
    forms: {
      lintel: band([0.8, 14], [0.1, 2.4], [0.14, 2.6], [40, 90000], [650, 2900], ['VITRUVIUS']),
      timber: band([0.8, 12], [0.08, 9], [0.12, 1.2], [8, 14000], [120, 800], ['ASSUMED']),
      iron: band([0.8, 14], [0.08, 0.6], [0.12, 1], [30, 14000], [1600, 3000], ['ASSUMED']),
      arch: band([0.9, 8], [0.18, 1.6], [0.9, 12], [120, 80000], [350, 950], ['ASSUMED']),
      arcade: band([2, 20], [0.25, 1.8], [2, 10], [900, 250000], [200, 1450], ['ASSUMED']),
      slab: band([1.5, 14], [1.5, 12], [0.12, 0.9], [900, 250000], [1300, 2450], ['ASSUMED']),
      porch: band([1, 18], [1, 5], [2.4, 14], [1500, 200000], [150, 700], ['VITRUVIUS']),
    },
  },
  vault: {
    label: 'Vaults and domes',
    overall: band([1, 14], [0.5, 14], [0.4, 14], [250, 500000], [75, 800], ['ASSUMED']),
    forms: {
      shell: band([1, 10], [0.5, 10], [0.4, 8], [250, 120000], [75, 800], ['ASSUMED']),
      dome: band([1.6, 14], [1.6, 14], [1, 14], [1500, 500000], [90, 700], ['ASSUMED']),
    },
  },
  wall: {
    label: 'Walls, framed bays and screens',
    overall: band([0.6, 12], [0.03, 1.4], [1.2, 9], [25, 120000], [80, 3000], ['ASSUMED']),
    forms: {
      masonry: band([0.8, 12], [0.12, 1.4], [1.6, 9], [250, 120000], [650, 3000], ['ASSUMED']),
      frame: band([0.8, 12], [0.1, 0.45], [1.6, 9], [250, 30000], [650, 1800], ['ASSUMED']),
      screen: band([0.6, 8], [0.03, 0.9], [1.2, 4], [25, 1400], [80, 300], ['ASSUMED']),
    },
  },
  floor: {
    label: 'Floor finishes and verandas',
    overall: band([0.8, 14], [0.8, 14], [0.015, 4.5], [30, 30000], [10, 2300], ['JAANUS', 'ASSUMED']),
    forms: {
      paving: band([0.8, 14], [0.8, 14], [0.03, 0.12], [60, 30000], [850, 2300], ['ASSUMED']),
      boards: band([0.8, 14], [0.8, 14], [0.015, 0.09], [30, 8000], [400, 820], ['JAANUS', 'ASSUMED']),
      deck: band([0.9, 12], [0.8, 3], [0.3, 4.5], [60, 2500], [10, 45], ['ASSUMED']),
    },
  },
  stair: {
    label: 'Stairs and platforms',
    overall: band([0.6, 20], [0.5, 14], [0.08, 6], [40, 600000], [150, 2500], ['ADK2013', 'VITRUVIUS']),
    forms: {
      platform: band([0.8, 20], [0.5, 14], [0.08, 1.8], [40, 600000], [500, 2500], ['VITRUVIUS']),
      flight: band([0.6, 6], [0.9, 10], [0.4, 6], [250, 120000], [150, 1500], ['ADK2013']),
    },
  },
  rail: {
    label: 'Balustrades and railings',
    overall: band([0.5, 12], [0.03, 0.5], [0.5, 1.4], [5, 6000], [80, 2100], ['ASSUMED']),
    forms: {
      stone: band([0.5, 12], [0.14, 0.5], [0.6, 1.4], [120, 6000], [900, 2100], ['ASSUMED']),
      light: band([0.5, 12], [0.03, 0.16], [0.5, 1.4], [5, 2200], [80, 1700], ['ASSUMED']),
    },
  },
  roof: {
    label: 'Roofs and trusses',
    overall: band([1.8, 40], [0.08, 20], [0.4, 16], [80, 200000], [25, 1100], ['ASSUMED']),
    forms: {
      timber: band([1.8, 16], [0.08, 6], [0.8, 14], [80, 20000], [50, 300], ['ASSUMED']),
      covered: band([1.8, 18], [1.8, 14], [0.6, 8], [600, 120000], [35, 1000], ['ASSUMED']),
      iron: band([1.8, 40], [1.2, 20], [0.4, 16], [600, 200000], [25, 1100], ['ASSUMED']),
    },
  },
});

/** Band of a family, or of one of its forms. Throws on unknown names. */
export function familyBand(family, form = null) {
  const entry = Object.prototype.hasOwnProperty.call(FAMILY_BANDS, family) ? FAMILY_BANDS[family] : null;
  if (!entry) throw new RangeError(`familyBand: unknown family "${family}"`);
  if (form == null) return entry.overall;
  if (!Object.prototype.hasOwnProperty.call(entry.forms, form)) {
    throw new RangeError(`familyBand: family "${family}" has no form "${form}" (expected one of: ${Object.keys(entry.forms).join(', ') || 'none'})`);
  }
  return entry.forms[form];
}

export const inBand = (value, range, slack = 0) =>
  value >= range[0] * (1 - slack) - 1e-12 && value <= range[1] * (1 + slack) + 1e-12;

// ── 4. Bodies from Parts ─────────────────────────────────────────────────────

/**
 * A body is `{ mass, com, inertia, volume }`. `com` is `[x, y, z]`; `inertia` holds the
 * symmetric tensor about the centre of mass as `[Ixx, Iyy, Izz, Ixy, Ixz, Iyz]`, with the
 * off-diagonal entries carrying the tensor's own sign (`Ixy = -integral of x y dm`).
 */
const makeBody = (mass, com, inertia, volume) => ({ mass, com, inertia, volume });

export function densityOf(material) {
  if (typeof material === 'number') return assertPositive(material, 'density', 'densityOf');
  return getMaterial(material).density.value;
}

// Rotates a diagonal inertia by the XYZ Euler angles used across the engine.
function rotatedDiagonal(ix, iy, iz, rotation) {
  if (!rotation || (rotation[0] === 0 && rotation[1] === 0 && rotation[2] === 0)) return [ix, iy, iz, 0, 0, 0];
  const [a, b, c] = assertVec3(rotation, 'rotation', 'part');
  const ca = Math.cos(a), sa = Math.sin(a);
  const cb = Math.cos(b), sb = Math.sin(b);
  const cc = Math.cos(c), sc = Math.sin(c);
  const r = [
    [cb * cc, -cb * sc, sb],
    [ca * sc + sa * sb * cc, ca * cc - sa * sb * sc, -sa * cb],
    [sa * sc - ca * sb * cc, sa * cc + ca * sb * sc, ca * cb],
  ];
  const at = (i, j) => r[i][0] * ix * r[j][0] + r[i][1] * iy * r[j][1] + r[i][2] * iz * r[j][2];
  return [at(0, 0), at(1, 1), at(2, 2), at(0, 1), at(0, 2), at(1, 2)];
}

/** Solid or part-filled box. `fill` scales the density of hollow carcasses. */
export function boxPart({ material, size, at = [0, 0, 0], rotation = null, fill = 1 }) {
  const [w, h, d] = assertVec3(size, 'size', 'boxPart').map((v) => assertPositive(v, 'size', 'boxPart'));
  const volume = w * h * d;
  const mass = densityOf(material) * assertPositive(fill, 'fill', 'boxPart') * volume;
  const k = mass / 12;
  return makeBody(mass, assertVec3(at, 'at', 'boxPart').slice(), rotatedDiagonal(k * (h * h + d * d), k * (w * w + d * d), k * (w * w + h * h), rotation), volume);
}

/** Solid cylinder or tube along local +Y. */
export function cylinderPart({ material, radius, innerRadius = 0, length, at = [0, 0, 0], rotation = null, fill = 1 }) {
  assertPositive(radius, 'radius', 'cylinderPart');
  assertPositive(length, 'length', 'cylinderPart');
  if (!(innerRadius >= 0 && innerRadius < radius)) throw new RangeError('cylinderPart: innerRadius must lie in [0, radius)');
  const q2 = radius * radius + innerRadius * innerRadius;
  const volume = PI * (radius * radius - innerRadius * innerRadius) * length;
  const mass = densityOf(material) * assertPositive(fill, 'fill', 'cylinderPart') * volume;
  const side = (mass * (3 * q2 + length * length)) / 12;
  return makeBody(mass, assertVec3(at, 'at', 'cylinderPart').slice(), rotatedDiagonal(side, (mass * q2) / 2, side, rotation), volume);
}

export function ellipsoidPart({ material, radii, at = [0, 0, 0], rotation = null, fill = 1 }) {
  const [a, b, c] = assertVec3(radii, 'radii', 'ellipsoidPart').map((v) => assertPositive(v, 'radii', 'ellipsoidPart'));
  const volume = (4 / 3) * PI * a * b * c;
  const mass = densityOf(material) * assertPositive(fill, 'fill', 'ellipsoidPart') * volume;
  const k = mass / 5;
  return makeBody(mass, assertVec3(at, 'at', 'ellipsoidPart').slice(), rotatedDiagonal(k * (b * b + c * c), k * (a * a + c * c), k * (a * a + b * b), rotation), volume);
}

// Second moments [xx, yy, zz, xy, xz, yz] about the origin into a body about its centre of mass.
function bodyFromMoments(mass, sx, sy, sz, m, volume) {
  const cx = sx / mass, cy = sy / mass, cz = sz / mass;
  const xx = m[0] - mass * cx * cx, yy = m[1] - mass * cy * cy, zz = m[2] - mass * cz * cz;
  const xy = m[3] - mass * cx * cy, xz = m[4] - mass * cx * cz, yz = m[5] - mass * cy * cz;
  return makeBody(mass, [cx, cy, cz], [yy + zz, xx + zz, xx + yy, -xy, -xz, -yz], volume);
}

/**
 * Body enclosed by a closed, outward-wound triangle soup `[x, y, z, ...]`, integrated over
 * signed tetrahedra (Mirtich, B. (1996), Polyhedral mass properties).
 */
export function solidMeshPart(tris, material, fill = 1) {
  let v6 = 0, sx = 0, sy = 0, sz = 0;
  const m = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i + 8 < tris.length; i += 9) {
    const ax = tris[i], ay = tris[i + 1], az = tris[i + 2];
    const bx = tris[i + 3], by = tris[i + 4], bz = tris[i + 5];
    const cx = tris[i + 6], cy = tris[i + 7], cz = tris[i + 8];
    const det = ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
    const ex = ax + bx + cx, ey = ay + by + cy, ez = az + bz + cz;
    v6 += det;
    sx += det * ex; sy += det * ey; sz += det * ez;
    m[0] += det * (ax * ax + bx * bx + cx * cx + ex * ex);
    m[1] += det * (ay * ay + by * by + cy * cy + ey * ey);
    m[2] += det * (az * az + bz * bz + cz * cz + ez * ez);
    m[3] += det * (ax * ay + bx * by + cx * cy + ex * ey);
    m[4] += det * (ax * az + bx * bz + cx * cz + ex * ez);
    m[5] += det * (ay * az + by * bz + cy * cz + ey * ez);
  }
  const volume = v6 / 6;
  if (!(volume > 0)) throw new RangeError(`solidMeshPart: mesh must be closed and wound outward (signed volume ${volume})`);
  const rho = densityOf(material) * assertPositive(fill, 'fill', 'solidMeshPart');
  for (let k = 0; k < 6; k++) m[k] *= rho / 120;
  return bodyFromMoments(rho * volume, (rho * sx) / 24, (rho * sy) / 24, (rho * sz) / 24, m, volume);
}

/** Thin shell of constant `thickness` laid on a triangle soup. Valid for thickness far below size. */
export function shellMeshPart(tris, material, thickness) {
  assertPositive(thickness, 'thickness', 'shellMeshPart');
  let area = 0, sx = 0, sy = 0, sz = 0;
  const m = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i + 8 < tris.length; i += 9) {
    const ax = tris[i], ay = tris[i + 1], az = tris[i + 2];
    const bx = tris[i + 3], by = tris[i + 4], bz = tris[i + 5];
    const cx = tris[i + 6], cy = tris[i + 7], cz = tris[i + 8];
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const a = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
    const ex = ax + bx + cx, ey = ay + by + cy, ez = az + bz + cz;
    area += a;
    sx += (a * ex) / 3; sy += (a * ey) / 3; sz += (a * ez) / 3;
    m[0] += (a * (ax * ax + bx * bx + cx * cx + ex * ex)) / 12;
    m[1] += (a * (ay * ay + by * by + cy * cy + ey * ey)) / 12;
    m[2] += (a * (az * az + bz * bz + cz * cz + ez * ez)) / 12;
    m[3] += (a * (ax * ay + bx * by + cx * cy + ex * ey)) / 12;
    m[4] += (a * (ax * az + bx * bz + cx * cz + ex * ez)) / 12;
    m[5] += (a * (ay * az + by * bz + cy * cz + ey * ez)) / 12;
  }
  if (!(area > 0)) throw new RangeError('shellMeshPart: mesh has no surface area');
  const k = densityOf(material) * thickness;
  for (let i = 0; i < 6; i++) m[i] *= k;
  return bodyFromMoments(k * area, k * sx, k * sy, k * sz, m, area * thickness);
}

/** Combines bodies into one by the parallel-axis theorem. */
export function composeBody(parts) {
  if (!Array.isArray(parts) || parts.length === 0) throw new RangeError('composeBody: at least one part is required');
  let mass = 0, volume = 0;
  const com = [0, 0, 0];
  for (const p of parts) {
    assertPositive(p.mass, 'part mass', 'composeBody');
    mass += p.mass;
    volume += p.volume || 0;
    for (let k = 0; k < 3; k++) com[k] += p.mass * p.com[k];
  }
  for (let k = 0; k < 3; k++) com[k] /= mass;
  const inertia = [0, 0, 0, 0, 0, 0];
  for (const p of parts) {
    const x = p.com[0] - com[0], y = p.com[1] - com[1], z = p.com[2] - com[2];
    inertia[0] += p.inertia[0] + p.mass * (y * y + z * z);
    inertia[1] += p.inertia[1] + p.mass * (x * x + z * z);
    inertia[2] += p.inertia[2] + p.mass * (x * x + y * y);
    inertia[3] += p.inertia[3] - p.mass * x * y;
    inertia[4] += p.inertia[4] - p.mass * x * z;
    inertia[5] += p.inertia[5] - p.mass * y * z;
  }
  return makeBody(mass, com, inertia, volume);
}

/** Moment of inertia (kg m^2) about the line through `point` along `axis`. */
export function inertiaAboutAxis(body, point, axis) {
  const n = Math.hypot(axis[0], axis[1], axis[2]);
  assertPositive(n, 'axis length', 'inertiaAboutAxis');
  const x = axis[0] / n, y = axis[1] / n, z = axis[2] / n;
  const I = body.inertia;
  const about = I[0] * x * x + I[1] * y * y + I[2] * z * z + 2 * (I[3] * x * y + I[4] * x * z + I[5] * y * z);
  const dx = body.com[0] - point[0], dy = body.com[1] - point[1], dz = body.com[2] - point[2];
  const along = dx * x + dy * y + dz * z;
  return about + body.mass * (dx * dx + dy * dy + dz * dz - along * along);
}

/**
 * Liquid standing in a vessel of revolution about local +Y. `profile` lists inner
 * `[radius, y]` points from the floor up; `fill` in [0, 1] is the filled share of capacity.
 */
export function liquidPart(profile, fill, density = 998) {
  const segments = 48;
  if (!Array.isArray(profile) || profile.length < 2) throw new RangeError('liquidPart: profile needs at least two [radius, y] points');
  const y0 = profile[0][1];
  const y1 = profile[profile.length - 1][1];
  assertPositive(y1 - y0, 'profile height', 'liquidPart');
  const radiusAt = (y) => {
    for (let i = 1; i < profile.length; i++) {
      if (y <= profile[i][1]) {
        const [ra, ya] = profile[i - 1];
        const [rb, yb] = profile[i];
        return yb === ya ? rb : ra + ((rb - ra) * (y - ya)) / (yb - ya);
      }
    }
    return profile[profile.length - 1][0];
  };
  const dy = (y1 - y0) / segments;
  const slice = [];
  let capacity = 0;
  for (let i = 0; i < segments; i++) {
    const r = radiusAt(y0 + (i + 0.5) * dy);
    slice.push(PI * r * r * dy);
    capacity += slice[i];
  }
  let left = clamp01(assertFinite(fill, 'fill', 'liquidPart')) * capacity;
  const parts = [];
  let level = y0;
  for (let i = 0; i < segments && left > 1e-15; i++) {
    const share = Math.min(1, left / slice[i]);
    if (slice[i] > 1e-15) {
      const r = radiusAt(y0 + (i + 0.5) * dy);
      parts.push(cylinderPart({ material: density, radius: Math.max(r, 1e-6), length: dy * share, at: [0, y0 + (i + share / 2) * dy, 0] }));
    }
    level = y0 + (i + share) * dy;
    left -= slice[i] * share;
  }
  return { capacity, level, body: parts.length ? composeBody(parts) : null };
}

// ── 5. Overturning ───────────────────────────────────────────────────────────

function hullSign(hull) {
  let area = 0;
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area >= 0 ? 1 : -1;
}

/**
 * Static tip angle of a body on the convex support polygon `hull` (`[[x, z], ...]`) at height
 * `supportY`. Returns the smallest angle in radians over all edges; negative when the centre of
 * mass already projects outside. `direction` is the outward horizontal way it falls.
 */
export function tipAngle(body, hull, supportY = 0) {
  if (!Array.isArray(hull) || hull.length < 3) return { angle: 0, inset: 0, edge: -1, height: body.com[1] - supportY, direction: [0, 0] };
  const s = hullSign(hull);
  const height = Math.max(1e-9, body.com[1] - supportY);
  let inset = Infinity;
  let edge = -1;
  let direction = [0, 0];
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const len = Math.hypot(dx, dz);
    if (len < 1e-9) continue;
    const d = (s * (dx * (body.com[2] - a[1]) - dz * (body.com[0] - a[0]))) / len;
    if (d < inset) {
      inset = d;
      edge = i;
      direction = [(s * dz) / len, (-s * dx) / len];
    }
  }
  return { angle: Math.atan2(inset, height), inset, edge, height, direction };
}

/**
 * Moment balance about every support edge under extra `loads` `[{ point, force }]` (newtons,
 * +Y up). `margin` is restoring minus overturning moment in newton metres on the worst edge;
 * the body stays put while it is positive.
 */
export function loadedTip(body, hull, loads = [], supportY = 0) {
  const s = hullSign(hull);
  let worst = { margin: Infinity, restoring: 0, overturning: 0, edge: -1, direction: [0, 0] };
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const dx = b[0] - a[0], dz = b[1] - a[1];
    const len = Math.hypot(dx, dz);
    if (len < 1e-9) continue;
    const ox = (s * dz) / len, oz = (-s * dx) / len;
    const inset = (x, z) => -((x - a[0]) * ox + (z - a[1]) * oz);
    let restoring = body.mass * GRAVITY * inset(body.com[0], body.com[2]);
    let overturning = 0;
    for (const load of loads) {
      const down = -load.force[1] * inset(load.point[0], load.point[2]);
      const push = (load.force[0] * ox + load.force[2] * oz) * (load.point[1] - supportY);
      if (down >= 0) restoring += down; else overturning -= down;
      if (push >= 0) overturning += push; else restoring -= push;
    }
    const margin = restoring - overturning;
    if (margin < worst.margin) worst = { margin, restoring, overturning, edge: i, direction: [ox, oz] };
  }
  return { ...worst, stable: worst.margin > 0 };
}

/** Horizontal rear load of the seating standard for a back of height `backY` above the floor. */
export const rearSeatLoad = (backY) => (backY >= 0.72 ? 80 : 0.2857 * (1000 - backY * 1000));

/**
 * Overturning load cases for a non-swivel seat facing +Z (EN 1022 load table). The seat load sits
 * 60 mm inside the front or side edge for forward and sideways cases and at `loadZ` for the rear.
 */
export function seatLoadCases({ seatY, seatWidth, seatFrontZ, backY = null, loadZ = 0 }) {
  const side = Math.max(0, seatWidth / 2 - 0.06);
  const cases = [
    { name: 'forward', loads: [{ point: [0, seatY, seatFrontZ - 0.06], force: [0, -600, 20] }] },
    { name: 'left', loads: [{ point: [-side, seatY, loadZ], force: [-20, -600, 0] }] },
    { name: 'right', loads: [{ point: [side, seatY, loadZ], force: [20, -600, 0] }] },
  ];
  if (backY != null) {
    cases.push({
      name: 'rear',
      loads: [
        { point: [0, seatY, loadZ], force: [0, -600, 0] },
        { point: [0, backY, loadZ], force: [0, 0, -rearSeatLoad(backY)] },
      ],
    });
  }
  return cases;
}

// ── 6. Pendulums and Damping ─────────────────────────────────────────────────

export const pendulumPeriod = (length) => 2 * PI * Math.sqrt(assertPositive(length, 'length', 'pendulumPeriod') / GRAVITY);

/**
 * Small-angle period of a body hung from `pivot` and swinging about the horizontal `axis`.
 * `length` is the pivot-to-centre distance, `equivalentLength` the matching simple pendulum.
 */
export function compoundPendulum(body, pivot, axis = [1, 0, 0]) {
  const inertia = inertiaAboutAxis(body, pivot, axis);
  const n = Math.hypot(axis[0], axis[1], axis[2]);
  const d = [body.com[0] - pivot[0], body.com[1] - pivot[1], body.com[2] - pivot[2]];
  const along = (d[0] * axis[0] + d[1] * axis[1] + d[2] * axis[2]) / n;
  const length = Math.sqrt(Math.max(0, d[0] * d[0] + d[1] * d[1] + d[2] * d[2] - along * along));
  assertPositive(length, 'pivot-to-centre distance', 'compoundPendulum');
  const equivalentLength = inertia / (body.mass * length);
  const period = pendulumPeriod(equivalentLength);
  return { period, omega: (2 * PI) / period, length, equivalentLength, inertia };
}

/**
 * Damping ratio that air drag alone gives a swing of peak angle `amplitude`. Drag grows with
 * speed squared, so the ratio is proportional to amplitude; `dragArea` is drag coefficient
 * times frontal area (m^2).
 */
export function airDampingRatio({ mass, length, dragArea, amplitude }) {
  const c = (AIR_DENSITY * assertFinite(dragArea, 'dragArea', 'airDampingRatio') * length) / (2 * assertPositive(mass, 'mass', 'airDampingRatio'));
  return (4 / (3 * PI)) * c * Math.abs(amplitude);
}

/**
 * Damping-ratio envelopes for suspended objects: air drag at the low end, hook and cable
 * friction at the high end. Metal and crystal fixtures are nearly undamped and swing for
 * minutes; the hand-carry value belongs to a held lantern, whose carrier absorbs the swing.
 */
export const SUSPENSION_DAMPING = deepFreeze({
  metal: ASSUME(0.004, 0.0002, 0.012),
  glass: ASSUME(0.005, 0.0004, 0.015),
  paper: ASSUME(0.02, 0.005, 0.04),
  cord: ASSUME(0.012, 0.002, 0.03),
  hand: ASSUME(0.28, 0.15, 0.45),
});

/** Peak angle after time `t` under linear damping `zeta` plus the quadratic air term `airK`. */
export function swingAmplitude(t, { amplitude, omega, zeta = 0, airK = 0 }) {
  const linear = Math.exp(-zeta * omega * t);
  const spent = zeta * omega > 1e-12 ? (1 - linear) / (zeta * omega) : t;
  return (amplitude * linear) / (1 + airK * amplitude * spent);
}

/** Free swing angle at time `t` from rest at `amplitude`; a pure function of its arguments. */
export function swingAngle(t, { amplitude, omega, zeta = 0, airK = 0, phase = 0 }) {
  if (t <= 0) return amplitude * Math.cos(phase);
  const wd = omega * Math.sqrt(Math.max(0, 1 - zeta * zeta));
  return swingAmplitude(t, { amplitude, omega, zeta, airK }) * Math.cos(wd * t + phase);
}

// ── 7. Hinges, Closers and Hand Forces ───────────────────────────────────────

/** Door closer sizes: largest leaf width (m) and mass (kg), closing and opening moments (N m). */
export const CLOSER_SIZES = deepFreeze([
  { size: 1, leafWidth: 0.75, leafMass: 20, closing: [9, 13], opening: 26, src: 'EN1154' },
  { size: 2, leafWidth: 0.85, leafMass: 40, closing: [13, 18], opening: 36, src: 'EN1154' },
  { size: 3, leafWidth: 0.95, leafMass: 60, closing: [18, 26], opening: 47, src: 'EN1154' },
  { size: 4, leafWidth: 1.1, leafMass: 80, closing: [26, 37], opening: 62, src: 'EN1154' },
  { size: 5, leafWidth: 1.25, leafMass: 100, closing: [37, 54], opening: 83, src: 'EN1154' },
  { size: 6, leafWidth: 1.4, leafMass: 120, closing: [54, 87], opening: 134, src: 'EN1154' },
  { size: 7, leafWidth: 1.6, leafMass: 160, closing: [87, 140], opening: 215, src: 'EN1154' },
]);

/** Access limits on the force needed at the handle (N). */
export const OPENING_FORCE_LIMITS = deepFreeze({
  interior: q(22.2, 0, 22.2, 'spec', 'ADA2010'),
  first30Degrees: q(30, 0, 30, 'spec', 'ADM2016'),
  from30To60Degrees: q(22.5, 0, 22.5, 'spec', 'ADM2016'),
});

/** Smallest closer that covers both the width and the mass of a leaf; `null` beyond size 7. */
export function closerFor(leafWidth, leafMass) {
  for (const c of CLOSER_SIZES) if (leafWidth <= c.leafWidth + 1e-9 && leafMass <= c.leafMass + 1e-9) return c;
  return null;
}

/** Force (N) at a hand `arm` metres from the hinge line that balances `moment` (N m). */
export const handleForce = (moment, arm) => assertFinite(moment, 'moment', 'handleForce') / assertPositive(arm, 'arm', 'handleForce');

/**
 * Shortest rest-to-rest time (s) to swing `inertia` through `angle` when the hand can supply
 * `moment` in either direction: accelerate for half the angle, then brake for the other half.
 */
export function swingDuration({ inertia, angle, moment, resisting = 0 }) {
  assertPositive(inertia, 'inertia', 'swingDuration');
  const speedUp = assertPositive(moment - resisting, 'net moment', 'swingDuration') / inertia;
  const slowDown = (moment + resisting) / inertia;
  const peak = Math.sqrt((2 * Math.abs(angle) * speedUp * slowDown) / (speedUp + slowDown));
  return peak / speedUp + peak / slowDown;
}

// ── 8. Variants ──────────────────────────────────────────────────────────────

/** Interaction frames an object can declare through `tagAnchors` (see `anchors.js`). */
export const ANCHOR_KINDS = Object.freeze([
  'grips', 'handle', 'hinge', 'slider', 'revolve', 'seat', 'rest', 'screen', 'keyPlane', 'page',
  'mouthpiece', 'ember', 'ash', 'suspension', 'ferrule', 'vessel',
]);

const OPENS = 'hinge|slider|revolve';

// Frames each family owes a character. `a|b` accepts either. Forms override their family.
const FAMILY_ANCHORS = deepFreeze({
  chair: { overall: ['seat'] },
  sofa: { overall: ['seat'] },
  table: { overall: ['rest'] },
  vessel: { overall: ['vessel'], filled: ['grips'] },
  chandelier: { overall: ['suspension'] },
  screen: { overall: ['screen'], laptop: ['screen', 'keyPlane', 'hinge'], handheld: ['screen', 'grips'] },
  book: { overall: ['grips'], open: ['page'], row: [] },
  door: { overall: [OPENS, 'handle'], revolving: ['revolve'] },
  window: { overall: [], casement: ['hinge', 'handle'], sash: ['slider', 'handle'] },
  smoking: {
    overall: [], cigar: ['mouthpiece', 'ember', 'grips'], cigarette: ['mouthpiece', 'ember', 'grips'],
    pipe: ['mouthpiece', 'ember', 'grips'], lighter: ['grips', 'ember'],
  },
  stick: { overall: ['grips', 'ferrule'] },
  lamp: { overall: [], hand: ['grips', 'suspension'] },
});

/** Frame names a variant row must expose: its own `anchors` list, or its form's or family's. */
export function requiredAnchors(row) {
  if (row.anchors) return row.anchors;
  const entry = own(FAMILY_ANCHORS, row.family) ? FAMILY_ANCHORS[row.family] : null;
  if (!entry) return [];
  return row.form != null && own(entry, row.form) ? entry[row.form] : entry.overall;
}

/**
 * Row for a factory whose size and mass come from its own default geometry: `size` is
 * `[w, d, h]` and `kg` the mass measured from its meshes, held within a factor of about 1.4.
 */
export function designRow({ size, kg, range, ...row }) {
  return {
    status: 'reconstruction',
    src: ['DESIGN'],
    ...row,
    dims: { w: size[0], d: size[1], h: size[2], basis: 'calc', src: 'DESIGN', ...(range ? { range } : {}) },
    mass: { value: kg, lo: kg * 0.7, hi: kg * 1.4, basis: 'calc', src: 'DESIGN' },
  };
}

export const VARIANT_STATUS = Object.freeze(['original', 'revival', 'replica', 'reconstruction', 'speculative']);
export const BODY_MODES = Object.freeze(['solid', 'shell', 'skip']);

const ID_RE = /^[a-z][a-z0-9]*\.[a-z][a-z0-9_]*$/;
const SLUG_RE = /^[a-z][a-z0-9_]*$/;
const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);
const isRange = (r) => Array.isArray(r) && r.length === 2 && r.every(isNumber) && r[0] > 0 && r[0] <= r[1];
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

function checkBodyRule(rule, where, errors) {
  if (!rule || typeof rule !== 'object') { errors.push(`${where} must be an object`); return; }
  const mode = rule.mode ?? 'solid';
  if (!BODY_MODES.includes(mode)) errors.push(`${where}.mode "${mode}" is unknown`);
  if (rule.material !== undefined && typeof rule.material !== 'number' && !materialKeyOf(rule.material)) errors.push(`${where}.material "${rule.material}" is not in the registry`);
  if (rule.density !== undefined && !(rule.density > 0)) errors.push(`${where}.density must be positive`);
  if (rule.fill !== undefined && !(rule.fill > 0 && rule.fill <= 1)) errors.push(`${where}.fill must lie in (0, 1]`);
  if (mode === 'shell' && !(rule.thickness > 0)) errors.push(`${where}.thickness is required for a shell`);
}

/**
 * Checks one variant row and returns `{ ok, errors }`. Required fields:
 * `id` (`family.variant`), `family`, `label`, `eraStart`, `eraEnd` (signed years, `null` when
 * still made), `culture[]`, `style`, `status`, `dims { w, d, h, basis, src }`, `materials[]`,
 * `mass { value, lo, hi, basis, src }`, `src[]`. Optional: `form`, `region`, `seatY`,
 * `dims.range`, `factory`, `options`, `anchors` (replaces the family's required frames),
 * `body` (mesh rules for `measureBody`), `tipMin` (radians), `note`.
 */
export function validateVariant(row, { sources = null } = {}) {
  const errors = [];
  const fail = (m) => { errors.push(m); };
  if (!row || typeof row !== 'object') return { ok: false, errors: ['row must be an object'] };
  const knownSource = (key) => typeof key === 'string' && resolveSource(key, sources) !== null;

  if (typeof row.id !== 'string' || !ID_RE.test(row.id)) fail(`id "${row.id}" must read family.variant in lower case`);
  else if (row.id.split('.')[0] !== row.family) fail(`id "${row.id}" does not start with family "${row.family}"`);
  const family = own(FAMILY_BANDS, row.family) ? FAMILY_BANDS[row.family] : null;
  if (!family) fail(`family "${row.family}" is unknown`);
  if (row.form != null && family && !own(family.forms, row.form)) fail(`form "${row.form}" is not defined for ${row.family}`);
  if (typeof row.label !== 'string' || !row.label.trim()) fail('label is required');

  if (!Number.isInteger(row.eraStart) || row.eraStart === 0) fail('eraStart must be a signed year; there is no year 0');
  if (row.eraEnd !== null && (!Number.isInteger(row.eraEnd) || row.eraEnd === 0)) fail('eraEnd must be a signed year or null');
  if (Number.isInteger(row.eraStart) && Number.isInteger(row.eraEnd) && row.eraEnd < row.eraStart) fail('eraEnd precedes eraStart');
  if (!Array.isArray(row.culture) || !row.culture.length || !row.culture.every((c) => SLUG_RE.test(c))) fail('culture must list at least one lower-case slug');
  if (typeof row.style !== 'string' || !SLUG_RE.test(row.style)) fail('style must be a lower-case slug');
  if (!VARIANT_STATUS.includes(row.status)) fail(`status "${row.status}" must be one of ${VARIANT_STATUS.join(', ')}`);

  const dims = row.dims || {};
  const dimsOk = ['w', 'd', 'h'].every((k) => isNumber(dims[k]) && dims[k] > 0);
  if (!dimsOk) fail('dims needs positive w, d and h in metres');
  if (!BASIS.includes(dims.basis)) fail(`dims.basis "${dims.basis}" is unknown`);
  if (!knownSource(dims.src)) fail(`dims.src "${dims.src}" does not resolve`);
  if (dims.range !== undefined) {
    for (const k of Object.keys(dims.range)) {
      if (!['w', 'd', 'h'].includes(k) || !isRange(dims.range[k])) fail(`dims.range.${k} must be an ordered positive pair`);
      else if (dimsOk && !inBand(dims[k], dims.range[k], 1e-6)) fail(`dims.${k} lies outside dims.range.${k}`);
    }
  }

  const mass = row.mass || {};
  const massOk = ['value', 'lo', 'hi'].every((k) => isNumber(mass[k]) && mass[k] > 0) && mass.lo <= mass.value && mass.value <= mass.hi;
  if (!massOk) fail('mass needs positive lo <= value <= hi in kilograms');
  if (!BASIS.includes(mass.basis)) fail(`mass.basis "${mass.basis}" is unknown`);
  if (!knownSource(mass.src)) fail(`mass.src "${mass.src}" does not resolve`);

  if (!Array.isArray(row.materials) || !row.materials.length) fail('materials must list at least one registry key');
  else for (const m of row.materials) if (!own(MATERIALS, m)) fail(`material "${m}" is not in the registry`);
  if (!Array.isArray(row.src) || !row.src.length) fail('src must list at least one source key');
  else for (const s of row.src) if (!knownSource(s)) fail(`source "${s}" does not resolve`);

  if (row.seatY !== undefined && !(isNumber(row.seatY) && row.seatY >= 0)) fail('seatY must be a height in metres');
  if (row.tipMin !== undefined && !(isNumber(row.tipMin) && row.tipMin >= 0)) fail('tipMin must be an angle in radians');
  if (row.factory !== undefined && !/^create[A-Z]\w*$/.test(row.factory)) fail(`factory "${row.factory}" must name a create* function`);
  if (row.anchors !== undefined && !(Array.isArray(row.anchors) && row.anchors.every((a) => typeof a === 'string' && a.split('|').every((k) => ANCHOR_KINDS.includes(k))))) {
    fail(`anchors must list frame names from ${ANCHOR_KINDS.join(', ')}`);
  }
  if (row.body !== undefined) {
    if (row.body.fallback !== undefined && !materialKeyOf(row.body.fallback)) fail(`body.fallback "${row.body.fallback}" is not in the registry`);
    for (const group of ['mesh', 'material']) {
      for (const [name, rule] of Object.entries(row.body[group] || {})) checkBodyRule(rule, `body.${group}.${name || '(unnamed)'}`, errors);
    }
  }

  if (family && dimsOk && massOk && (row.form == null || own(family.forms, row.form))) {
    const b = familyBand(row.family, row.form ?? null);
    for (const k of ['w', 'd', 'h']) if (!inBand(dims[k], b[k])) fail(`dims.${k} ${dims[k]} m is outside the ${row.family}${row.form ? `.${row.form}` : ''} band [${b[k].join(', ')}]`);
    if (!inBand(mass.value, b.mass)) fail(`mass ${mass.value} kg is outside the band [${b.mass.join(', ')}]`);
    const bulk = mass.value / (dims.w * dims.d * dims.h);
    if (!inBand(bulk, b.bulk)) fail(`bulk density ${bulk.toFixed(1)} kg/m^3 is outside the band [${b.bulk.join(', ')}]`);
    if (row.seatY !== undefined && b.seatY && !inBand(row.seatY, b.seatY)) fail(`seatY ${row.seatY} m is outside the band [${b.seatY.join(', ')}]`);
  }
  return { ok: errors.length === 0, errors };
}

/**
 * Validates, keys by id and deep-freezes a catalog's variant rows. Catalog modules export the
 * result as `*_VARIANTS`; extra citations go in `sources` and should be exported alongside.
 */
export function defineVariants(rows, { sources = null } = {}) {
  const table = {};
  const problems = [];
  for (const row of rows) {
    const { ok, errors } = validateVariant(row, { sources });
    if (!ok) problems.push(`${row?.id}: ${errors.join('; ')}`);
    else if (own(table, row.id)) problems.push(`${row.id}: duplicate id`);
    else table[row.id] = row;
  }
  if (problems.length) throw new RangeError(`defineVariants: ${problems.join(' | ')}`);
  return deepFreeze(table);
}

/** Merges every `*_VARIANTS` export found in the given modules. Throws on a duplicate id. */
export function collectVariants(...modules) {
  const out = {};
  for (const mod of modules) {
    for (const name of Object.keys(mod).sort()) {
      if (!name.endsWith('_VARIANTS')) continue;
      for (const [id, row] of Object.entries(mod[name])) {
        if (own(out, id) && out[id] !== row) throw new RangeError(`collectVariants: duplicate id "${id}"`);
        out[id] = row;
      }
    }
  }
  return out;
}

/**
 * Rows matching every given filter, sorted by id. `era` is a year or `[from, to]` and matches
 * rows whose span overlaps it; `family`, `form`, `culture`, `style` and `status` take one value
 * or a list.
 */
export function queryVariants(table, { family, form, era, culture, style, status, factory } = {}) {
  const any = (want) => (want === undefined ? null : Array.isArray(want) ? want : [want]);
  const families = any(family), forms = any(form), cultures = any(culture);
  const styles = any(style), statuses = any(status), factories = any(factory);
  const span = era === undefined ? null : Array.isArray(era) ? era : [era, era];
  if (span && !(isNumber(span[0]) && isNumber(span[1]) && span[0] <= span[1])) throw new RangeError('queryVariants: era must be a year or an ordered pair');
  return Object.values(table)
    .filter((v) =>
      (!families || families.includes(v.family)) &&
      (!forms || forms.includes(v.form ?? null)) &&
      (!styles || styles.includes(v.style)) &&
      (!statuses || statuses.includes(v.status)) &&
      (!factories || factories.includes(v.factory)) &&
      (!cultures || cultures.some((c) => v.culture.includes(c))) &&
      (!span || (v.eraStart <= span[1] && (v.eraEnd === null || v.eraEnd >= span[0]))))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export const variantsByFamily = (table, family) => queryVariants(table, { family });
export const variantsByEra = (table, from, to = from) => queryVariants(table, { era: [from, to] });
export const variantsByCulture = (table, culture) => queryVariants(table, { culture });
export const variantsByStyle = (table, style) => queryVariants(table, { style });
